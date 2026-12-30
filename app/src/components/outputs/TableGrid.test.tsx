import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TableGrid, filterProblem, gridFormatter, makeFilter, toSliceFilter } from "./TableGrid";
import { FakeBackend } from "../../rpc/fake";
import { RpcClient } from "../../rpc/client";
import { useApp } from "../../store/app";
import type { TableData } from "../../rpc/types";
import { MIME_TABLE } from "../../rpc/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no layout; give the virtualizer a viewport.
Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get() { return 400; } });
Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return 900; } });

const wait = async (cond: () => boolean, ms = 2000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }
};

async function mount(node: React.ReactNode) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(node));
  return { el, unmount: () => root.unmount() };
}

async function ordersCell(be: FakeBackend) {
  const c = new RpcClient(be.factory());
  c.connect();
  useApp.setState({ client: c });
  const view = await c.call("notebook.open", { path: "analysis.py" });
  const cell = view.cells[1];
  const table = (view.outputs[cell.id].find((o) => "data" in o && o.data[MIME_TABLE]) as { data: Record<string, unknown> }).data[MIME_TABLE] as TableData;
  return { cell, table, c };
}

describe("TableGrid", () => {
  it("renders a table without shape (files.preview)", async () => {
    const { el, unmount } = await mount(<TableGrid table={{ columns: [{ name: "a", dtype: "int64" }, { name: "b", dtype: "str" }], rows: [[1, "x"], [2, null]], truncated: false } as never} />);
    expect(el.textContent).toContain("2 rows × 2 cols");
    unmount();
  });

  it("sorts over the full frame through data.slice and says so (MLE-r1-01, DA-r1-04)", async () => {
    const be = new FakeBackend();
    const { cell, table } = await ordersCell(be);
    const sentMax = Math.max(...table.rows.map((r) => r[3] as number));
    const { el, unmount } = await mount(<TableGrid table={table} source={{ path: "analysis.py", cell_id: cell.id }} />);
    expect(el.querySelector("[data-testid=table-grid]")!.getAttribute("data-mode")).toBe("server");
    const amount = [...el.querySelectorAll<HTMLButtonElement>(".gh-name")].find((b) => b.textContent?.includes("amount"))!;
    await act(async () => amount.click()); // asc
    await act(async () => amount.click()); // desc
    await wait(() => !!el.querySelector("[data-testid=grid-badge]")?.textContent?.includes("sorted over"));
    expect(el.querySelector("[data-testid=grid-badge]")!.textContent).toContain("sorted over 5,000 rows");
    // jsdom does no layout, so read the page the grid asked for instead of the rendered rows.
    const page = await be.methods["data.slice"]({ path: "analysis.py", cell_id: cell.id, offset: 0, limit: 1, sort: [{ col: "amount", desc: true }] });
    const top = page.rows[0][3] as number;
    const slice = be.log.filter((x) => x.method === "data.slice");
    expect(slice.length).toBeGreaterThan(0);
    expect(slice.at(-1)!.params).toMatchObject({ sort: [{ col: "amount", desc: true }], offset: 0 });
    expect(top).toBeGreaterThanOrEqual(sentMax);
    // T3: the sorted page carries the original index labels (in the fake, order_id = 100000 + index).
    expect(page.index?.[0]).toBe((page.rows[0][0] as number) - 100000);
    expect(page.index?.[0]).not.toBe(0);
    unmount();
  });

  it("filters over the full frame with a match count", async () => {
    const be = new FakeBackend();
    const { cell, table } = await ordersCell(be);
    const { el, unmount } = await mount(<TableGrid table={table} source={{ path: "analysis.py", cell_id: cell.id }} />);
    await act(async () => el.querySelector<HTMLButtonElement>("[aria-label='Filter rows']")!.click());
    const input = el.querySelector<HTMLInputElement>("[aria-label='Filter amount']")!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(input, ">300");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await wait(() => !!el.querySelector("[data-testid=grid-badge]")?.textContent?.includes("match"));
    expect(be.log.filter((x) => x.method === "data.slice").at(-1)!.params).toMatchObject({ filter: [{ col: "amount", op: "gt", value: 300 }] });
    unmount();
  });

  it("falls back to the rows shown, labelled, when the core has no data.slice", async () => {
    const be = new FakeBackend();
    delete (be.methods as Record<string, unknown>)["data.slice"];
    const { cell, table } = await ordersCell(be);
    const { el, unmount } = await mount(<TableGrid table={table} source={{ path: "analysis.py", cell_id: cell.id }} />);
    const amount = [...el.querySelectorAll<HTMLButtonElement>(".gh-name")].find((b) => b.textContent?.includes("amount"))!;
    await act(async () => amount.click());
    await wait(() => el.querySelector("[data-testid=table-grid]")!.getAttribute("data-mode") === "partial");
    expect(el.querySelector("[data-testid=grid-badge]")!.textContent).toContain("only the 500 rows shown, not all 5,000");
    unmount();
  });
});

describe("filters", () => {
  it("client filters support comparisons, null checks and substrings", () => {
    expect([1, 5, 10].filter(makeFilter(">4", true)!)).toEqual([5, 10]);
    expect([1, 5, 10].filter(makeFilter("<= 5", true)!)).toEqual([1, 5]);
    expect(["EMEA", "NA", null].filter(makeFilter("=emea", false)!)).toEqual(["EMEA"]);
    expect(["EMEA", "NA", null].filter(makeFilter("null", false)!)).toEqual([null]);
    expect(["alpha", "beta"].filter(makeFilter("ph", false)!)).toEqual(["alpha"]);
    expect(makeFilter("  ", false)).toBeNull();
  });
  it("translates expressions into data.slice filters", () => {
    expect(toSliceFilter("a", ">5")).toEqual({ col: "a", op: "gt", value: 5 });
    expect(toSliceFilter("a", "=EMEA")).toEqual({ col: "a", op: "eq", value: "EMEA" });
    expect(toSliceFilter("a", "!=3")).toEqual({ col: "a", op: "ne", value: 3 });
    expect(toSliceFilter("a", "null")).toEqual({ col: "a", op: "isnull" });
    expect(toSliceFilter("a", "!null")).toEqual({ col: "a", op: "notnull" });
    expect(toSliceFilter("a", "fr")).toEqual({ col: "a", op: "contains", value: "fr" });
    expect(toSliceFilter("a", ">=5")).toBe("invalid");
    expect(toSliceFilter("a", " ")).toBeNull();
  });
});

describe("filterProblem (MLE-r2-07, DA-r2-06)", () => {
  it("explains unusable filters instead of matching nothing", () => {
    expect(filterProblem("abc", true, true)).toContain("not a number");
    expect(filterProblem(">abc", true, true)).toContain("not a number");
    expect(filterProblem(">", true, true)).toContain("needs a value");
    expect(filterProblem(">=5", true, true)).toContain("use > or <");
    expect(filterProblem(">=5", true, false)).toBeNull();
    expect(filterProblem("fr", false, true)).toBeNull();
    expect(filterProblem("null", true, true)).toBeNull();
    expect(toSliceFilter("f0", "abc", true)).toBe("invalid");
  });
});

import { pngHasAlpha } from "./OutputArea";
describe("pngHasAlpha (DES-r1-04)", () => {
  // 1x1 PNG headers: colour type 6 (RGBA) and 2 (RGB).
  const rgba = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const rgb = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
  it("reads the IHDR colour type", () => {
    expect(pngHasAlpha(rgba)).toBe(true);
    expect(pngHasAlpha(rgb)).toBe(false);
    expect(pngHasAlpha("not base64!")).toBe(false);
  });
});

describe("text index: values are never rounded (DA-rc-01)", () => {
  const texts = (t: TableData) => { const f = gridFormatter(t.columns, t.rows); return t.rows.map((r) => f.cell(r[1], 1)); };
  it("shows 236,473.74 under a country index, and full figures for large sums", () => {
    const table: TableData = {
      shape: [3, 2],
      columns: [{ name: "country", dtype: "object", index: true }, { name: "amount", dtype: "float64" }],
      rows: [["DE", 236473.74], ["FR", 258146.84], ["IT", 1234567.89]],
      truncated: false,
    };
    expect(gridFormatter(table.columns, table.rows).summary).toBe(false);
    expect(texts(table)).toEqual(["236,473.74", "258,146.84", "1,234,567.89"]);
  });
  it("keeps the compact style for a real describe() frame, without dropping integer digits", () => {
    const table: TableData = {
      shape: [4, 2],
      columns: [{ name: "index", dtype: "object", index: true }, { name: "order_id", dtype: "float64" }],
      rows: [["count", 4800], ["mean", 102400.5], ["min", 100001], ["max", 104800]],
      truncated: false,
    };
    expect(gridFormatter(table.columns, table.rows).summary).toBe(true);
    expect(texts(table)).toEqual(["4,800", "102,401", "100,001", "104,800"]);
  });
});
