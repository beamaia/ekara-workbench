import { describe, expect, it } from "vitest";
import { bodyWithoutHeading, deriveSections, headingOf, hiddenCells, moveTarget, sectionOfCell, stateSummary } from "./sections";
import type { Cell } from "../rpc/types";

const md = (id: string, source: string): Cell => ({ id, kind: "markdown", source, meta: {} });
const py = (id: string, source = "x"): Cell => ({ id, kind: "python", source, meta: {} });

describe("sections (spec 15, NB-13)", () => {
  const cells = [py("p0"), md("h1", "# Study"), py("a"), md("h2", "## Load"), py("b"), py("c"), md("h3", "## Model"), py("d", "# not a heading\nfit()"), md("h4", "# Appendix"), md("m", "plain text")];
  const secs = deriveSections(cells, { a: "ok", b: "ok", c: "stale", d: "error" });
  it("derives levels, nesting and the preamble", () => {
    expect(secs.map((s) => s.id)).toEqual(["preamble", "h1", "h2", "h3", "h4"]);
    const byId = Object.fromEntries(secs.map((s) => [s.id, s]));
    expect(byId.preamble.cell_ids).toEqual(["p0"]);
    expect(byId.h1.cell_ids).toEqual(["h1", "a", "h2", "b", "c", "h3", "d"]);
    expect(byId.h1.own_cell_ids).toEqual(["h1", "a"]);
    expect(byId.h1.children).toEqual(["h2", "h3"]);
    expect(byId.h2.parent).toBe("h1");
    expect(byId.h4.cell_ids).toEqual(["h4", "m"]);
    expect(byId.h1.states).toEqual({ ok: 2, stale: 1, error: 1, never_run: 0, running: 0 });
  });
  it("a heading inside a code cell doesn't count; only the first non-blank line does", () => {
    expect(headingOf(py("x", "# hi"))).toBeNull();
    expect(headingOf(md("x", "\n\n## Load *data*\nmore"))).toEqual({ level: 2, title: "Load data" });
    expect(headingOf(md("x", "text\n# later"))).toBeNull();
    expect(headingOf(md("x", "#### too deep"))).toBeNull();
    expect(bodyWithoutHeading("# T\n\nbody")).toBe("body");
  });
  it("summaries, collapse, the current section and move targets", () => {
    const byId = Object.fromEntries(secs.map((s) => [s.id, s]));
    expect(stateSummary(byId.h2.states)).toBe("1 stale · 1 ok");
    expect([...hiddenCells(secs, new Set(["h1"]))]).toEqual(["a", "h2", "b", "c", "h3", "d"]);
    expect(sectionOfCell(secs, "c")?.id).toBe("h2");
    expect(sectionOfCell(secs, "p0")).toBeUndefined();
    expect(moveTarget(cells, secs, byId.h3, -1)).toBe("a");
    expect(moveTarget(cells, secs, byId.h2, 1)).toBe("d");
    expect(moveTarget(cells, secs, byId.h2, -1)).toBeUndefined();
    expect(moveTarget(cells, secs, byId.h4, -1)).toBe("p0");
  });
});
