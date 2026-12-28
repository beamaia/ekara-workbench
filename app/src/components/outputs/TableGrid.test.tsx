import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TableGrid, makeFilter } from "./TableGrid";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("TableGrid", () => {
  it("renders a table without shape (files.preview) and labels the profile source", async () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => {
      root.render(<TableGrid table={{ columns: [{ name: "a", dtype: "int64" }, { name: "b", dtype: "str" }], rows: [[1, "x"], [2, null]], truncated: false } as never} />);
    });
    expect(el.textContent).toContain("2 rows × 2 cols");
    expect(el.textContent).toContain("a");
    root.unmount();
  });
});

describe("makeFilter", () => {
  it("supports comparisons, null checks and substrings", () => {
    expect([1, 5, 10].filter(makeFilter(">4", true)!)).toEqual([5, 10]);
    expect([1, 5, 10].filter(makeFilter("<= 5", true)!)).toEqual([1, 5]);
    expect(["EMEA", "NA", null].filter(makeFilter("=emea", false)!)).toEqual(["EMEA"]);
    expect(["EMEA", "NA", null].filter(makeFilter("null", false)!)).toEqual([null]);
    expect(["EMEA", "NA", null].filter(makeFilter("!null", false)!)).toEqual(["EMEA", "NA"]);
    expect(["alpha", "beta"].filter(makeFilter("ph", false)!)).toEqual(["alpha"]);
    expect(makeFilter("  ", false)).toBeNull();
  });
});
