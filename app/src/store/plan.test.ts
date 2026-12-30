import { describe, expect, it } from "vitest";
import { FakeBackend } from "../rpc/fake";
import { RpcClient } from "../rpc/client";
import { useApp } from "./app";
import { planSelection } from "./reducers";

const wait = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

async function planned() {
  const be = new FakeBackend();
  const c = new RpcClient(be.factory());
  c.connect();
  useApp.getState().init(c);
  await useApp.getState().boot();
  const before = new Set(Object.keys(useApp.getState().plans));
  await useApp.getState().sendMessage("make a plan for orders, step by step");
  const fresh = () => Object.keys(useApp.getState().plans).filter((k) => !before.has(k));
  await wait(() => fresh().length > 0);
  const id = fresh()[0];
  return { be, id, pl: () => useApp.getState().plans[id] };
}

describe("plan selection (AG-09, contract v0.7: a plan is accepted once)", () => {
  it("starts with everything selected, and leaving out the last cell leaves out the section", async () => {
    const { id, pl } = await planned();
    expect(planSelection(pl())).toEqual({ section_keys: ["s1", "s2", "s3"], cell_indexes: {}, partial: false });
    useApp.getState().selectPlanCell(id, "s2", 1, false);
    expect(planSelection(pl())).toMatchObject({ section_keys: ["s1", "s2", "s3"], cell_indexes: { s2: [0] }, partial: true });
    useApp.getState().selectPlanCell(id, "s2", 0, false);
    expect(pl().skipped).toEqual(["s2"]);
    expect(planSelection(pl()).section_keys).toEqual(["s1", "s3"]);
    // Turning one cell back on keeps that cell only.
    useApp.getState().selectPlanCell(id, "s2", 1, true);
    expect(planSelection(pl())).toMatchObject({ section_keys: ["s1", "s2", "s3"], cell_indexes: { s2: [1] } });
    useApp.getState().selectPlanSection(id, "s2", true);
    expect(planSelection(pl()).partial).toBe(false);
  });

  it("sends the whole selection in one plan.accept, with edits of kept cells only", async () => {
    const { be, id, pl } = await planned();
    useApp.getState().editPlanCell(id, "s2", 0, "orders.describe().T");
    useApp.getState().editPlanCell(id, "s2", 1, "orders.isna().mean()");
    useApp.getState().selectPlanCell(id, "s2", 1, false);
    useApp.getState().selectPlanSection(id, "s3", false);
    await useApp.getState().acceptPlan(id, { run: false });
    const calls = be.log.filter((x) => x.method === "plan.accept");
    expect(calls).toHaveLength(1);
    expect(calls[0].params).toEqual({ plan_id: id, section_keys: ["s1", "s2"], cell_indexes: { s2: [0] }, edits: { s2: [{ index: 0, source: "orders.describe().T" }] }, run: false });
    await wait(() => pl().status === "partially_accepted");
    expect(pl().accepted).toEqual(["s1", "s2"]);
    const src = useApp.getState().notebooks["analysis.py"].cells.map((c) => c.source);
    expect(src).toContain("orders.describe().T");
    expect(src).not.toContain("orders.isna().mean()");
    expect(src).not.toContain("## Summarise");
    // Once accepted, the selection is frozen and a second accept is not sent.
    useApp.getState().selectPlanSection(id, "s3", true);
    expect(pl().skipped).toEqual(["s3"]);
    await useApp.getState().acceptPlan(id, { run: false });
    expect(be.log.filter((x) => x.method === "plan.accept")).toHaveLength(1);
  });

  it("does not send an empty selection", async () => {
    const { be, id } = await planned();
    for (const k of ["s1", "s2", "s3"]) useApp.getState().selectPlanSection(id, k, false);
    await useApp.getState().acceptPlan(id, { run: true });
    expect(be.log.filter((x) => x.method === "plan.accept")).toHaveLength(0);
  });
});
