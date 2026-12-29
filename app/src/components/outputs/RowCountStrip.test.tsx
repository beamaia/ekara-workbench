import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { RowCountStrip } from "./RowCountStrip";
import type { RowCountData } from "../../rpc/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function text(data: RowCountData) {
  const el = document.createElement("div");
  const root = createRoot(el);
  await act(async () => root.render(<RowCountStrip data={data} />));
  const t = el.textContent ?? "";
  const warn = !!el.querySelector("[data-testid=fanout]");
  root.unmount();
  return { t, warn };
}

describe("RowCountStrip (v0.2)", () => {
  it("compares a join to its left input and names the new frame (DA-r1-01)", async () => {
    const { t, warn } = await text({
      inputs: [{ name: "orders", rows: 5000 }],
      outputs: [{ name: "customers", rows: 201, from: [] }, { name: "joined", rows: 5028, from: ["orders", "customers"], change: 28 }],
      new_nulls: {},
      fanout: { output: "joined", left: "orders", factor: 1.0056, key: ["customer_id"], duplicated_keys: 3 },
    });
    expect(t).toContain("customers 201 rows (new)");
    expect(t).toContain("orders (+ customers) 5,000 → joined 5,028 rows (+28, +0.6%)");
    expect(t).toContain("fan-out 1.006× joining orders on customer_id: 3 duplicated keys");
    expect(warn).toBe(true);
  });
  it("shows no fan-out for a reshape the core didn't flag (CV-r1-05)", async () => {
    const { t, warn } = await text({ inputs: [{ name: "cm", rows: 3 }], outputs: [{ name: "cmlong", rows: 9, from: ["cm"], change: 6 }], new_nulls: {} });
    expect(t).toContain("cm 3 → cmlong 9 rows (+6, +200.0%)");
    expect(warn).toBe(false);
  });
  it("uses v0.4 base for the primary input of a join (DA-r3-01)", async () => {
    const { t } = await text({ inputs: [{ name: "customers", rows: 201 }, { name: "orders", rows: 5000 }], outputs: [{ name: "joined", rows: 5028, from: ["orders", "customers"], base: "orders", change: 28 }], new_nulls: {} });
    expect(t).toContain("orders (+ customers) 5,000 → joined 5,028 rows (+28, +0.6%)");
  });
  it("an aggregate reads as groups, with no loss percentage (DA-r3-02)", async () => {
    const { t, warn } = await text({ inputs: [{ name: "joined", rows: 12000 }], outputs: [{ name: "by_region", rows: 9, from: ["joined"], change: -11991, kind: "aggregate" }], new_nulls: {} });
    expect(t).toContain("joined aggregated 12,000 rows → by_region 9 groups");
    expect(t).not.toContain("%");
    expect(t).not.toContain("−11,991");
    expect(warn).toBe(false);
  });
  it("keeps the v0 shape readable", async () => {
    const { t, warn } = await text({ inputs: [{ name: "a", rows: 10 }], outputs: [{ name: "b", rows: 4 }], new_nulls: { x: 2 } });
    expect(t).toContain("a 10 → b 4 rows");
    expect(t).toContain("new nulls: x 2");
    expect(warn).toBe(false);
  });
});
