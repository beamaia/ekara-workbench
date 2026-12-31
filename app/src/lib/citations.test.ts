import { describe, expect, it } from "vitest";
import { citationSummary, newCursor, segmentAnswer } from "./citations";
import { renderAnswer } from "./markdown";

const cite = (run_id: string, valid: boolean, figure = "4.1%") => ({ marker: `⟦run:${run_id}⟧`, run_id, figure, valid, reason: valid ? undefined : "figure not in output" });

describe("segmentAnswer", () => {
  it("turns markers into citation segments with the core's verdict", () => {
    const segs = segmentAnswer("Churn is 4.1% ⟦run:r1a2b⟧ and 3 regions ⟦run:r9⟧.", [cite("r1a2b", true), cite("r9", false, "3")]);
    expect(segs).toEqual([
      { type: "text", text: "Churn is 4.1% " },
      { type: "cite", run_id: "r1a2b", marker: "⟦run:r1a2b⟧", valid: true, reason: undefined, figure: "4.1%" },
      { type: "text", text: " and 3 regions " },
      { type: "cite", run_id: "r9", marker: "⟦run:r9⟧", valid: false, reason: "figure not in output", figure: "3" },
      { type: "text", text: "." },
    ]);
  });

  it("marks a marker the core did not verify as invalid", () => {
    const [, c] = segmentAnswer("x ⟦run:zz⟧", []);
    expect(c).toMatchObject({ type: "cite", run_id: "zz", valid: false });
  });

  it("highlights uncited figures as whole tokens only", () => {
    const segs = segmentAnswer("About 17% refunded; 170 orders; 17%.", [], ["17%"]);
    expect(segs.filter((s) => s.type === "uncited")).toHaveLength(2);
    expect(segs.map((s) => ("text" in s ? s.text : "")).join("")).toBe("About 17% refunded; 170 orders; 17%.");
  });

  it("does not highlight a figure inside a citation marker, nor the figure its valid chip verifies", () => {
    const segs = segmentAnswer("Total 12 ⟦run:r12⟧", [cite("r12", true, "12")], ["12"]);
    expect(segs.find((s) => s.type === "cite")).toBeTruthy();
    expect(segs.filter((s) => s.type === "uncited")).toHaveLength(0);
    const bad = segmentAnswer("Total 12 ⟦run:r12⟧", [cite("r12", false, "12")], ["12"]);
    expect(bad.filter((s) => s.type === "uncited")).toHaveLength(1);
  });

  it("handles text with no markers", () => {
    expect(segmentAnswer("plain")).toEqual([{ type: "text", text: "plain" }]);
  });
});

describe("one run cited for a right and a wrong number (DA-r6 M1, MLE-r6-02)", () => {
  const right = { marker: "⟦run:aa11⟧", run_id: "aa11", figure: "1001", valid: true };
  const wrong = { marker: "⟦run:aa11⟧", run_id: "aa11", figure: "999", valid: false, reason: "figure not found in the run's output" };
  const chips = (html: string) => [...html.matchAll(/class="ek-cite (is-\w+)"[^>]*title="([^"]*)"/g)].map((m) => [m[1], m[2]]);

  it("gives each chip its own verdict, in order", () => {
    const segs = segmentAnswer("over 1001 test rows ⟦run:aa11⟧. True negatives: 999 ⟦run:aa11⟧", [right, wrong], ["999"]);
    const cites = segs.filter((s) => s.type === "cite");
    expect(cites.map((c) => [c.valid, c.figure])).toEqual([[true, "1001"], [false, "999"]]);
    // the wrong figure keeps its amber mark; the right one has none
    expect(segs.filter((s) => s.type === "uncited").map((s) => s.text)).toEqual(["999"]);
  });

  it("and in the other order: the right figure is not shown as invalid", () => {
    const segs = segmentAnswer("True negatives: 999 ⟦run:aa11⟧, over 1001 rows ⟦run:aa11⟧", [wrong, right]);
    expect(segs.filter((s) => s.type === "cite").map((c) => c.valid)).toEqual([false, true]);
  });

  it("keeps the order across markdown pieces (bold, list items, paragraphs)", () => {
    const html = renderAnswer("- **Rows**: 1001 ⟦run:aa11⟧\n- *Negatives*: 999 ⟦run:aa11⟧\n\nAgain 1001 ⟦run:aa11⟧", {
      citations: [right, wrong, right], uncited: ["999"], verified: true });
    expect(chips(html).map((c) => c[0])).toEqual(["is-valid", "is-invalid", "is-valid"]);
    expect(chips(html)[1][1]).toContain("Not verified: figure not found");
    expect(chips(html)[1][1]).not.toContain("1001");
  });

  it("counts a marker shown in code, so later chips keep their own verdicts", () => {
    const ref = { marker: "⟦run:aa11⟧", run_id: "aa11", figure: "", valid: true };
    const html = renderAnswer("Cite as `⟦run:aa11⟧`. Rows: 999 ⟦run:aa11⟧", { citations: [ref, wrong], uncited: [], verified: true });
    expect(chips(html).map((c) => c[0])).toEqual(["is-invalid"]);
  });

  it("a marker with no citation of its own is not verified, never another marker's verdict", () => {
    const segs = segmentAnswer("1001 ⟦run:aa11⟧ and 999 ⟦run:aa11⟧", [right]);
    expect(segs.filter((s) => s.type === "cite").map((c) => [c.valid, c.reason])).toEqual([[true, undefined], [false, "not verified by the core"]]);
  });

  it("a figure a valid chip verifies is not marked uncited where the same string is uncited elsewhere", () => {
    const segs = segmentAnswer("Total 42 ⟦run:aa11⟧; elsewhere 42 again.", [{ ...right, figure: "42" }], ["42"]);
    expect(segs.filter((s) => s.type === "uncited")).toHaveLength(1);
    expect(segs.map((s) => ("text" in s ? s.text : "")).join("")).toBe("Total 42 ; elsewhere 42 again.");
  });

  it("one cursor carries across calls", () => {
    const cur = newCursor();
    expect(segmentAnswer("1001 ⟦run:aa11⟧", [right, wrong], [], true, cur)[1]).toMatchObject({ valid: true });
    expect(segmentAnswer("999 ⟦run:aa11⟧", [right, wrong], [], true, cur)[1]).toMatchObject({ valid: false });
  });
});

describe("renderAnswer", () => {
  it("renders chips inside markdown, green for valid and amber for invalid", () => {
    const html = renderAnswer("**Churn** is 4.1% ⟦run:r1⟧, maybe 5% ⟦run:r2⟧", { citations: [cite("r1", true), cite("r2", false, "5%")], uncited: [], verified: true });
    expect(html).toContain("<strong>Churn</strong>");
    expect(html).toMatch(/class="ek-cite is-valid" data-run="r1"/);
    expect(html).toMatch(/class="ek-cite is-invalid" data-run="r2"/);
  });

  it("escapes HTML in answers (no raw HTML from the model)", () => {
    const html = renderAnswer("<img src=x onerror=alert(1)> ok", { citations: [], uncited: [], verified: true });
    expect(html).not.toContain("<img");
  });

  it("renders math with KaTeX", () => {
    expect(renderAnswer("$x^2$", { citations: [], uncited: [], verified: true })).toContain("katex");
  });
});

describe("citationSummary", () => {
  it("counts cited, invalid and uncited", () => {
    expect(citationSummary([cite("a", true), cite("b", false)], ["3%"])).toBe("1 number cited · 1 invalid · 1 uncited");
    expect(citationSummary([], [])).toBe("");
  });
});
