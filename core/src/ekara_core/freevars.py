"""Free variables of a notebook cell (T1): the names a cell really reads from outside.

A name counts as a use only if
- it is read at module level in the cell before the cell itself binds it, or
- it is read inside a nested scope (function, lambda, class body, comprehension)
  without being bound in that scope, and the cell has not bound it before the
  statement that creates the scope.

So loop variables, `with … as f`, `except E as e`, comprehension targets, lambda and
function parameters and locals, and `x = 1; print(x)` are not uses. Evaluation order
inside a statement follows Python: the right side of an assignment before its targets,
a `for` loop's iterable before its target, a comprehension's first iterable in the
enclosing scope.

Branches are treated as if they all run: a name bound in an `if` body counts as bound
for the statements after it. That can miss a dependency only in code that reads a name
which one branch binds and the other does not.
"""

from __future__ import annotations

import ast

_COMPREHENSIONS = (ast.ListComp, ast.SetComp, ast.GeneratorExp, ast.DictComp)
_FUNCS = (ast.FunctionDef, ast.AsyncFunctionDef)


def _target_names(node: ast.AST) -> set[str]:
    return {n.id for n in ast.walk(node) if isinstance(n, ast.Name)} | {
        n.name for n in ast.walk(node)
        if isinstance(n, (ast.MatchAs, ast.MatchStar)) and n.name
    } | {n.rest for n in ast.walk(node) if isinstance(n, ast.MatchMapping) and n.rest}


def _arg_names(args: ast.arguments) -> set[str]:
    names = {a.arg for a in args.posonlyargs + args.args + args.kwonlyargs}
    if args.vararg:
        names.add(args.vararg.arg)
    if args.kwarg:
        names.add(args.kwarg.arg)
    return names


class _Scope:
    """Free names of a nested scope (function body, lambda, class body, comprehension).

    Python decides locality per scope: a name bound anywhere in a function is local to
    all of it. So free = (names read in the scope or free in its children) - (names
    bound in the scope)."""

    def __init__(self) -> None:
        self.bound: set[str] = set()
        self.loads: set[str] = set()
        self.globals: set[str] = set()

    def free(self) -> set[str]:
        return (self.loads - self.bound) | (self.loads & self.globals)


def _scope_free(node: ast.AST) -> set[str]:
    """Free names of one nested-scope node."""
    scope = _Scope()
    if isinstance(node, ast.Lambda):
        scope.bound |= _arg_names(node.args)
        _collect(node.body, scope)
    elif isinstance(node, _FUNCS):
        scope.bound |= _arg_names(node.args)
        for stmt in node.body:
            _collect(stmt, scope)
    elif isinstance(node, ast.ClassDef):
        for stmt in node.body:
            _collect(stmt, scope)
    elif isinstance(node, _COMPREHENSIONS):
        for i, gen in enumerate(node.generators):
            if i > 0:
                _collect(gen.iter, scope)
            scope.bound |= _target_names(gen.target)
            for cond in gen.ifs:
                _collect(cond, scope)
        if isinstance(node, ast.DictComp):
            _collect(node.key, scope)
            _collect(node.value, scope)
        else:
            _collect(node.elt, scope)
    return scope.free()


def _scope_defaults(node: ast.AST) -> list[ast.AST]:
    """Parts of a nested-scope node evaluated in the enclosing scope."""
    if isinstance(node, (ast.Lambda, *_FUNCS)):
        args = node.args
        out: list[ast.AST] = [*args.defaults, *[d for d in args.kw_defaults if d is not None]]
        if isinstance(node, _FUNCS):
            out += node.decorator_list
            out += [a.annotation for a in args.posonlyargs + args.args + args.kwonlyargs if a.annotation]
            if node.returns:
                out.append(node.returns)
        return out
    if isinstance(node, ast.ClassDef):
        return [*node.decorator_list, *node.bases, *[k.value for k in node.keywords]]
    if isinstance(node, _COMPREHENSIONS):
        return [node.generators[0].iter]
    return []


def _collect(node: ast.AST, scope: _Scope) -> None:
    """Unordered collection of bound and read names inside a nested scope."""
    if isinstance(node, (ast.Lambda, *_FUNCS, ast.ClassDef, *_COMPREHENSIONS)):
        for part in _scope_defaults(node):
            _collect(part, scope)
        if isinstance(node, (*_FUNCS, ast.ClassDef)):
            scope.bound.add(node.name)
        scope.loads |= _scope_free(node)
        return
    if isinstance(node, (ast.Global, ast.Nonlocal)):
        scope.globals |= set(node.names)
        return
    if isinstance(node, ast.Name):
        if isinstance(node.ctx, ast.Store):
            scope.bound.add(node.id)
        else:
            scope.loads.add(node.id)
        return
    if isinstance(node, (ast.Import, ast.ImportFrom)):
        for alias in node.names:
            scope.bound.add(alias.asname or alias.name.split(".")[0])
        return
    if isinstance(node, ast.ExceptHandler) and node.name:
        scope.bound.add(node.name)
    if isinstance(node, (ast.MatchAs, ast.MatchStar)) and node.name:
        scope.bound.add(node.name)
    if isinstance(node, ast.MatchMapping) and node.rest:
        scope.bound.add(node.rest)
    if isinstance(node, ast.AugAssign) and isinstance(node.target, ast.Name):
        scope.loads.add(node.target.id)
    for child in ast.iter_child_nodes(node):
        _collect(child, scope)


class _ModuleUses:
    """Module-level reads before binds, in execution order."""

    def __init__(self) -> None:
        self.bound: set[str] = set()
        self.uses: set[str] = set()

    def read(self, name: str) -> None:
        if name not in self.bound:
            self.uses.add(name)

    def bind(self, names: set[str]) -> None:
        self.bound |= names

    def expr(self, node: ast.AST | None) -> None:
        """Visit an expression (or any node) in evaluation order."""
        if node is None:
            return
        if isinstance(node, (ast.Lambda, *_COMPREHENSIONS)):
            for part in _scope_defaults(node):
                self.expr(part)
            for name in _scope_free(node):
                self.read(name)
            return
        if isinstance(node, ast.NamedExpr):
            self.expr(node.value)
            self.bind(_target_names(node.target))
            return
        if isinstance(node, ast.Name):
            if isinstance(node.ctx, ast.Store):
                self.bind({node.id})
            else:  # Load and Del both need the name to exist
                self.read(node.id)
            return
        for child in ast.iter_child_nodes(node):
            self.expr(child)

    def target(self, node: ast.AST) -> None:
        """An assignment target: subscripts and attributes read their base."""
        if isinstance(node, ast.Name):
            self.bind({node.id})
        elif isinstance(node, (ast.Tuple, ast.List)):
            for elt in node.elts:
                self.target(elt)
        elif isinstance(node, ast.Starred):
            self.target(node.value)
        else:  # x[i] = …, x.a = … read x (and i)
            self.expr(node)

    def body(self, stmts: list[ast.stmt]) -> None:
        for s in stmts:
            self.stmt(s)

    def stmt(self, s: ast.stmt) -> None:
        if isinstance(s, ast.Assign):
            self.expr(s.value)
            for t in s.targets:
                self.target(t)
        elif isinstance(s, ast.AnnAssign):
            self.expr(s.annotation)
            self.expr(s.value)
            if s.value is not None or not isinstance(s.target, ast.Name):
                self.target(s.target)
        elif isinstance(s, ast.AugAssign):
            if isinstance(s.target, ast.Name):
                self.read(s.target.id)
            self.expr(s.value)
            self.target(s.target)
        elif isinstance(s, (ast.For, ast.AsyncFor)):
            self.expr(s.iter)
            self.target(s.target)
            self.body(s.body)
            self.body(s.orelse)
        elif isinstance(s, (ast.While, ast.If)):
            self.expr(s.test)
            self.body(s.body)
            self.body(s.orelse)
        elif isinstance(s, (ast.With, ast.AsyncWith)):
            for item in s.items:
                self.expr(item.context_expr)
                if item.optional_vars is not None:
                    self.target(item.optional_vars)
            self.body(s.body)
        elif isinstance(s, (ast.Try, getattr(ast, "TryStar", ast.Try))):
            self.body(s.body)
            for h in s.handlers:
                self.expr(h.type)
                if h.name:
                    self.bind({h.name})
                self.body(h.body)
            self.body(s.orelse)
            self.body(s.finalbody)
        elif isinstance(s, ast.Match):
            self.expr(s.subject)
            for case in s.cases:
                for n in ast.walk(case.pattern):  # value patterns read names
                    if isinstance(n, ast.MatchValue):
                        self.expr(n.value)
                    elif isinstance(n, ast.MatchClass):
                        self.expr(n.cls)
                self.bind(_target_names(case.pattern))
                self.expr(case.guard)
                self.body(case.body)
        elif isinstance(s, (*_FUNCS, ast.ClassDef)):
            for part in _scope_defaults(s):
                self.expr(part)
            if isinstance(s, ast.ClassDef):  # the class body runs now
                for name in _scope_free(s):
                    self.read(name)
            else:  # a function body runs later; its free names are inputs all the same
                for name in _scope_free(s) - {s.name}:
                    self.read(name)
            self.bind({s.name})
        elif isinstance(s, (ast.Import, ast.ImportFrom)):
            self.bind({a.asname or a.name.split(".")[0] for a in s.names if a.name != "*"})
        elif isinstance(s, ast.Delete):
            for t in s.targets:
                self.expr(t)
        elif isinstance(s, (ast.Global, ast.Nonlocal)):
            return
        else:  # Expr, Return, Raise, Assert, …
            self.expr(s)


def free_variables(tree: ast.Module) -> set[str]:
    """Names the module reads from outside (see the module docstring)."""
    m = _ModuleUses()
    m.body(tree.body)
    return m.uses
