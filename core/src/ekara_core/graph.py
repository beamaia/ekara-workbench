"""Cell dependency graph and input hashes, used to decide which cells are stale."""

import ast
import hashlib
import re
from dataclasses import dataclass
from typing import Any

from ekara_core.notebook.model import Cell, FormatError, Notebook
from ekara_core.sql import sql_result_name

_IDENT = re.compile(r"\b[A-Za-z_]\w*\b")
_SCOPES = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda,
           ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)


# IPython's cell transformer: None until first use, False if IPython is unavailable.
_transformer: Any = None


def _to_python(src: str) -> str:
    """Turn IPython syntax (`%magic`, `!cmd`, `x?`) into plain Python, as the kernel
    does, so a cell that uses it still yields its names. Falls back to `src`."""
    global _transformer
    if _transformer is None:
        try:
            from IPython.core.inputtransformer2 import TransformerManager

            _transformer = TransformerManager()
        except ImportError:  # no IPython: parse the raw source
            _transformer = False
    if _transformer is False:
        return src
    try:
        return _transformer.transform_cell(src)
    except Exception:  # noqa: BLE001 - it can fail on malformed input; parse raw
        return src


def _parse(cell: Cell) -> ast.Module | None:
    try:
        return ast.parse(_to_python(cell.source))
    except (SyntaxError, ValueError):
        return None


def defined_names(cell: Cell) -> set[str]:
    if cell.kind == "sql":
        try:
            return {sql_result_name(cell)}
        except FormatError:
            return set()
    if cell.kind != "python":
        return set()
    tree = _parse(cell)
    if tree is None:
        return set()
    names: set[str] = set()

    def visit(node: ast.AST) -> None:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            names.add(node.name)
            return
        if isinstance(node, _SCOPES):
            return
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            names.add(node.id)
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            for alias in node.names:
                names.add(alias.asname or alias.name.split(".")[0])
        elif isinstance(node, ast.ExceptHandler) and node.name:
            names.add(node.name)
        for child in ast.iter_child_nodes(node):
            visit(child)

    visit(tree)
    return names


def used_names(cell: Cell, known: set[str]) -> set[str]:
    if cell.kind == "sql":
        return set(_IDENT.findall(cell.source)) & known
    if cell.kind != "python":
        return set()
    tree = _parse(cell)
    if tree is None:
        return set()
    loaded = {n.id for n in ast.walk(tree) if isinstance(n, ast.Name) and isinstance(n.ctx, (ast.Load, ast.Del))}
    loaded |= {
        n.target.id for n in ast.walk(tree) if isinstance(n, ast.AugAssign) and isinstance(n.target, ast.Name)
    }
    return loaded & known


@dataclass(frozen=True)
class CellGraph:
    upstream_direct: dict[str, frozenset[str]]

    def upstream(self, cell_id: str) -> set[str]:
        seen: set[str] = set()
        stack = list(self.upstream_direct.get(cell_id, ()))
        while stack:
            cid = stack.pop()
            if cid not in seen:
                seen.add(cid)
                stack.extend(self.upstream_direct.get(cid, ()))
        return seen

    def downstream(self, cell_id: str) -> set[str]:
        children: dict[str, set[str]] = {}
        for cid, ups in self.upstream_direct.items():
            for u in ups:
                children.setdefault(u, set()).add(cid)
        seen: set[str] = set()
        stack = list(children.get(cell_id, ()))
        while stack:
            cid = stack.pop()
            if cid not in seen:
                seen.add(cid)
                stack.extend(children.get(cid, ()))
        return seen


def build_graph(nb: Notebook) -> CellGraph:
    defs = [defined_names(c) for c in nb.cells]
    known = set().union(*defs) if defs else set()
    latest: dict[str, str] = {}
    upstream: dict[str, frozenset[str]] = {}
    for cell, defined in zip(nb.cells, defs):
        used = used_names(cell, known)
        upstream[cell.id] = frozenset(latest[n] for n in used if n in latest)
        for n in defined:
            latest[n] = cell.id
    return CellGraph(upstream)


def code_hash(cell: Cell) -> str:
    text = cell.kind + "\0" + cell.source
    if cell.kind == "sql":
        # The result name is part of what the cell does: renaming it makes it stale.
        text += "\0" + cell.meta.get("as", "")
    return hashlib.sha256(text.encode()).hexdigest()


def input_hashes(nb: Notebook, graph: CellGraph) -> dict[str, str]:
    h: dict[str, str] = {}
    for cell in nb.cells:
        ups = "".join(h[u] for u in sorted(graph.upstream_direct[cell.id]))
        h[cell.id] = hashlib.sha256((code_hash(cell) + ups).encode()).hexdigest()
    return h


def _stmt_loads(node: ast.AST) -> set[str]:
    loads = {n.id for n in ast.walk(node) if isinstance(n, ast.Name) and isinstance(n.ctx, (ast.Load, ast.Del))}
    loads |= {
        n.target.id for n in ast.walk(node) if isinstance(n, ast.AugAssign) and isinstance(n.target, ast.Name)
    }
    return loads


def reads_before_writes(cell: Cell, known: set[str]) -> set[str]:
    """Names in `known` that the cell reads before (or without) assigning them itself:
    its real inputs. `df = df.dropna()` reads `df`; `x = load(); show(x)` does not read
    `x`. Statement-level order; a SQL cell reads the frames its query names."""
    if cell.kind == "sql":
        try:
            own = {sql_result_name(cell)}
        except FormatError:
            own = set()
        return used_names(cell, known) - own
    if cell.kind != "python":
        return set()
    tree = _parse(cell)
    if tree is None:
        return set()
    assigned: set[str] = set()
    reads: set[str] = set()
    for stmt in tree.body:
        reads |= (_stmt_loads(stmt) & known) - assigned
        assigned |= defined_names(Cell(id="_", kind="python", source=ast.unparse(stmt)))
    return reads


def forward_uses(nb: Notebook) -> dict[str, list[tuple[str, str, int]]]:
    """Cells that read a name no earlier cell defines but a later one does:
    `{cell_id: [(name, defining_cell_id, defining_index)]}` (DA-r1-03)."""
    defs = [defined_names(c) for c in nb.cells]
    known = set().union(*defs) if defs else set()
    out: dict[str, list[tuple[str, str, int]]] = {}
    for i, cell in enumerate(nb.cells):
        if cell.kind == "markdown":
            continue
        earlier = set().union(*defs[:i]) if i else set()
        for name in sorted(reads_before_writes(cell, known) - earlier):
            for j in range(i + 1, len(nb.cells)):
                if name in defs[j]:
                    out.setdefault(cell.id, []).append((name, nb.cells[j].id, j))
                    break
    return out


def cell_warnings(nb: Notebook) -> dict[str, list[str]]:
    return {
        cid: [f"uses '{name}', which is defined below in cell {dcid} (cell {j + 1})"
              for name, dcid, j in uses]
        for cid, uses in forward_uses(nb).items()
    }
