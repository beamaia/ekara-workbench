import { describe, expect, it } from "vitest";
import { citationSummary, segmentAnswer } from "./citations";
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

  it("does not highlight a figure inside a citation marker", () => {
    const segs = segmentAnswer("Total 12 ⟦run:r12⟧", [cite("r12", true, "12")], ["12"]);
    expect(segs.find((s) => s.type === "cite")).toBeTruthy();
    expect(segs.filter((s) => s.type === "uncited")).toHaveLength(1);
  });

  it("handles text with no markers", () => {
    expect(segmentAnswer("plain")).toEqual([{ type: "text", text: "plain" }]);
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
    expect(citationSummary([cite("a", true), cite("b", false)], ["3%"])).toBe("1 figure cited · 1 invalid · 1 uncited");
    expect(citationSummary([], [])).toBe("");
  });
});
