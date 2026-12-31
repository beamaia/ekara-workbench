/* Review round 5 fixes (docs/v1/reports/fix-r5.md): exact Undo, the newest thread, plan state, citations, files. */
import { beforeEach, describe, expect, it } from "vitest";
import { FakeBackend } from "../rpc/fake";
import { RpcClient } from "../rpc/client";
import { useApp } from "./app";
import { buildFileIndex, planFromEvent, type PlanData } from "./reducers";
import { citationSummary, segmentAnswer } from "../lib/citations";
import { renderAnswer } from "../lib/markdown";
import { missingInputs, sectionRun } from "../components/chat/PlanView";
import { commandModeAllowed } from "../components/notebook/keys";
import { loadPlanDraft } from "../lib/planDrafts";
import type { Cell, PlanEvent } from "../rpc/types";

const wait = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

async function booted() {
  const be = new FakeBackend();
  const c = new RpcClient(be.factory());
  c.connect();
  useApp.getState().init(c);
  await useApp.getState().boot();
  await wait(() => !!useApp.getState().notebooks["analysis.py"]);
  return be;
}

beforeEach(() => localStorage.clear());

describe("Undo restores exactly (CV-r5 M2, MLE-r5 M3, DA-r5 M1; contract v0.7.1 cells.restore)", () => {
  it("section delete then Undo brings back the same ids and run states", async () => {
    const be = await booted();
    const nb = () => useApp.getState().notebooks["analysis.py"];
    const ids = nb().cells.map((c) => c.id);
    const states = ids.map((id) => nb().states[id]);
    expect(states.filter((s) => s === "ok").length).toBeGreaterThan(1);
    await useApp.getState().deleteSection(ids[0]);
    await wait(() => nb().cells.length === 0);
    const toast = useApp.getState().toasts.find((t) => t.text.startsWith("Section deleted"));
    toast!.action!.run();
    await wait(() => nb().cells.length === ids.length);
    expect(nb().cells.map((c) => c.id)).toEqual(ids);
    expect(ids.map((id) => nb().states[id])).toEqual(states);
    expect(be.log.some((x) => x.method === "cells.restore")).toBe(true);
    expect(be.log.some((x) => x.method === "cells.insert_many")).toBe(false);
  });

  it("single-cell Undo keeps the cell's id and state too", async () => {
    await booted();
    const nb = () => useApp.getState().notebooks["analysis.py"];
    const cell = nb().cells[1];
    const state = nb().states[cell.id];
    await useApp.getState().deleteCell(cell.id);
    await wait(() => !nb().cells.some((c) => c.id === cell.id));
    useApp.getState().toasts.find((t) => t.text === "Cell deleted")!.action!.run();
    await wait(() => nb().cells.some((c) => c.id === cell.id));
    expect(nb().cells[1].id).toBe(cell.id);
    expect(nb().states[cell.id]).toBe(state);
  });
});

const PLAN: PlanEvent = {
  turn_id: "t1", plan_id: "pl1", path: "a.py", title: "Explore", after: null,
  sections: [
    { section_key: "s1", heading: "## Load and check", purpose: "", cells: [{ kind: "python", source: "df = load()" }], defines: ["df"], uses: [] },
    { section_key: "s2", heading: "## Explore", purpose: "", cells: [{ kind: "python", source: "df.describe()" }], defines: [], uses: ["df"] },
    { section_key: "s3", heading: "## Summarise", purpose: "", cells: [{ kind: "python", source: "len(df)" }], defines: [], uses: ["df"] },
  ],
};

describe("plan card state (CV-r5 minors 2 and 3, DA-r5 minors 1 and 8, MLE-r5 minor 5)", () => {
  it("keeps 'edited' and the inserted cells from the core's record across a reload", () => {
    const pl = planFromEvent(PLAN, undefined, "partially_accepted", ["s1", "s2"], {
      accepted_section_cells: { s1: ["h1", "c1"], s2: ["h2", "c2"] },
      edits: [{ section_key: "s2", index: 0 }],
    });
    expect(pl.edited).toEqual({ s2: [0] });
    expect(pl.sectionCells.s2).toEqual(["h2", "c2"]);
  });

  it("an accepted section the run never reached reads as not run, not as done", () => {
    const cells: Cell[] = [
      { id: "h2", kind: "markdown", source: "## Explore", meta: {} }, { id: "c2", kind: "python", source: "x", meta: {} },
      { id: "h3", kind: "markdown", source: "## Summarise", meta: {} }, { id: "c3", kind: "python", source: "y", meta: {} },
    ];
    expect(sectionRun(["h2", "c2"], cells, { h2: "ok", c2: "error" })).toMatchObject({ tone: "error" });
    expect(sectionRun(["h3", "c3"], cells, { h3: "ok", c3: "never_run" })).toEqual({ tone: "never_run", text: "not run" });
    expect(sectionRun(["h3", "c3"], cells, { h3: "ok", c3: "ok" })).toMatchObject({ tone: "ok" });
  });

  it("warns when a kept section uses a name only a left-out section defines", () => {
    const pl = { ...planFromEvent(PLAN), skipped: ["s1"] } as PlanData;
    expect(missingInputs(pl)).toEqual({ s2: [{ name: "df", from: "Load and check" }], s3: [{ name: "df", from: "Load and check" }] });
    expect(missingInputs(planFromEvent(PLAN))).toEqual({});
  });

  it("choices on a pending plan survive a reload (localStorage per plan)", async () => {
    await booted();
    const before = new Set(Object.keys(useApp.getState().plans));
    await useApp.getState().sendMessage("make a plan for orders, step by step");
    await wait(() => Object.keys(useApp.getState().plans).some((k) => !before.has(k)));
    const id = Object.keys(useApp.getState().plans).find((k) => !before.has(k))!;
    useApp.getState().editPlanCell(id, "s2", 0, "orders.describe().T");
    useApp.getState().selectPlanSection(id, "s3", false);
    expect(loadPlanDraft(id)).toMatchObject({ skipped: ["s3"], drafts: { s2: ["orders.describe().T", expect.any(String)] } });
    // A fresh client (a reload) rebuilds the plan from turn history and picks the choices up.
    const pl = planFromEvent({ ...useApp.getState().plans[id], sections: useApp.getState().plans[id].sections }, undefined, "pending");
    expect(pl.skipped).toEqual(["s3"]);
    expect(pl.drafts.s2[0]).toBe("orders.describe().T");
    await useApp.getState().rejectPlan(id);
    expect(loadPlanDraft(id)).toBeNull();
  });
});

describe("citations (DA-r5 minor 2, CV-r5 minor 3)", () => {
  const ref = { marker: "⟦run:r9⟧", run_id: "r9", figure: "", valid: true, run_status: "error" };
  it("a reference to a failed run is a neutral chip and is not counted as invalid", () => {
    expect(citationSummary([ref], [])).toBe("1 failed-run reference");
    expect(citationSummary([{ marker: "⟦run:r1⟧", run_id: "r1", figure: "5", valid: true }, ref], [])).toBe("1 number cited · 1 failed-run reference");
    expect(segmentAnswer("Explore failed ⟦run:r9⟧.", [ref])[1]).toMatchObject({ type: "cite", valid: true, runStatus: "error" });
    const html = renderAnswer("Explore failed ⟦run:r9⟧.", { citations: [ref], uncited: [], verified: true });
    expect(html).toContain("ek-cite is-ref");
    expect(html).not.toContain("is-invalid");
  });
});

describe("files and keys", () => {
  it("the collapsed index shows a file's current size (DA-r5 minor 4, CV-r5 minor 4, MLE-r5 minor 3)", () => {
    const idx = buildFileIndex([{ file_event_id: "f1", ts: "2026-12-30T10:00:00Z", op: "create", path: "train.py", abs_path: "/p/train.py", size: 16, current_size: 2417, actor: { kind: "user" } }]);
    expect(idx["train.py"].size).toBe(2417);
  });

  it("command mode never acts with focus in the chat column or a plan card (MLE-r5-02)", () => {
    document.body.innerHTML = `<div class="nb"><div data-cell-id="c1"><button id="incell">x</button></div>
      <div class="plan proposal ghost"><button id="inghost">x</button></div></div>
      <div class="col-right"><div class="plan proposal card"><button id="incard">x</button></div></div>`;
    expect(commandModeAllowed(document.getElementById("incell"))).toBe(true);
    expect(commandModeAllowed(document.getElementById("inghost"))).toBe(false);
    expect(commandModeAllowed(document.getElementById("incard"))).toBe(false);
  });
});
