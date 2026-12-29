import { describe, expect, it } from "vitest";
import { appendOutput, attachUserMessage, buildFileIndex, mergeFileEvents, mergeFileIndex, emptyData, ghostAnchors, notebookFromView, reduce, restoreTurn, type Data } from "./reducers";
import type { NotebookView, RunSummary } from "../rpc/types";

const view: NotebookView = {
  path: "a.py", revision: 3,
  cells: [{ id: "c1", kind: "python", source: "x=1", meta: {} }, { id: "c2", kind: "python", source: "print(x)", meta: {} }],
  states: { c1: "ok", c2: "never_run" }, outputs: { c1: [{ output_type: "stream", name: "stdout", text: "old\n" }] }, last_runs: {},
};
const base = (): Data => ({ ...emptyData(), notebooks: { "a.py": notebookFromView(view) } });
const run: RunSummary = { run_id: "r1", cell_id: "c2", status: "ok", started_at: "2026-12-28T00:00:00Z", duration_s: 0.2, actor: { kind: "user" } };

describe("appendOutput", () => {
  it("merges consecutive stream chunks of the same name", () => {
    let o = appendOutput([], { output_type: "stream", name: "stdout", text: "a" });
    o = appendOutput(o, { output_type: "stream", name: "stdout", text: ["b", "c"] });
    o = appendOutput(o, { output_type: "stream", name: "stderr", text: "e" });
    expect(o).toEqual([{ output_type: "stream", name: "stdout", text: "abc" }, { output_type: "stream", name: "stderr", text: "e" }]);
  });
});

describe("cell lifecycle", () => {
  it("queued → started (clears outputs) → output → finished (authoritative)", () => {
    let d = base();
    d = reduce(d, "cell.queued", { path: "a.py", id: "c2" });
    expect(d.notebooks["a.py"].states.c2).toBe("queued");
    d = reduce(d, "cell.started", { path: "a.py", id: "c2", run_id: "r1" });
    expect(d.notebooks["a.py"].states.c2).toBe("running");
    expect(d.notebooks["a.py"].currentRun.c2).toBe("r1");
    d = reduce(d, "cell.output", { path: "a.py", id: "c2", output: { output_type: "stream", name: "stdout", text: "1" } });
    d = reduce(d, "cell.output", { path: "a.py", id: "c2", output: { output_type: "stream", name: "stdout", text: "\n" } });
    expect(d.notebooks["a.py"].outputs.c2).toEqual([{ output_type: "stream", name: "stdout", text: "1\n" }]);
    d = reduce(d, "cell.finished", { path: "a.py", id: "c2", run, outputs: [{ output_type: "stream", name: "stdout", text: "1\n" }] });
    expect(d.notebooks["a.py"].states.c2).toBe("ok");
    expect(d.notebooks["a.py"].lastRuns.c2.run_id).toBe("r1");
    expect(d.notebooks["a.py"].currentRun.c2).toBeUndefined();
    expect(d.runs[0].run_id).toBe("r1");
  });

  it("marks a failed run as error and applies cell.states", () => {
    let d = reduce(base(), "cell.finished", { path: "a.py", id: "c2", run: { ...run, status: "error", error_name: "NameError" }, outputs: [] });
    expect(d.notebooks["a.py"].states.c2).toBe("error");
    d = reduce(d, "cell.states", { path: "a.py", states: { c1: "stale" } });
    expect(d.notebooks["a.py"].states).toMatchObject({ c1: "stale", c2: "error" });
  });

  it("ignores events for notebooks that are not open", () => {
    const d = base();
    expect(reduce(d, "cell.started", { path: "other.py", id: "x" })).toBe(d);
  });

  it("notebook.changed replaces cells, keeps outputs of surviving cells, ignores stale revisions", () => {
    let d = reduce(base(), "notebook.changed", { path: "a.py", revision: 4, reason: "agent", cells: [view.cells[0], { id: "c9", kind: "sql", source: "select 1", meta: {} }] });
    const nb = d.notebooks["a.py"];
    expect(nb.cells.map((c) => c.id)).toEqual(["c1", "c9"]);
    expect(nb.outputs.c1).toBeDefined();
    expect(nb.states.c9).toBe("never_run");
    d = reduce(d, "notebook.changed", { path: "a.py", revision: 2, reason: "external", cells: [] });
    expect(d.notebooks["a.py"].cells).toHaveLength(2);
  });

  it("tracks kernel status", () => {
    expect(reduce(base(), "kernel.status", { path: "a.py", status: "busy" }).notebooks["a.py"].kernel).toBe("busy");
  });
});

describe("agent turns", () => {
  it("builds a turn from events that arrive before agent.send resolves", () => {
    let d = reduce(base(), "agent.delta", { turn_id: "t1", text: "Hel" });
    d = reduce(d, "agent.delta", { turn_id: "t1", text: "lo" });
    d = reduce(d, "agent.tool_call", { turn_id: "t1", tool_call_id: "k1", name: "notebook_read", input: {}, status: "running" });
    d = reduce(d, "agent.tool_call", { turn_id: "t1", tool_call_id: "k1", name: "notebook_read", input: {}, status: "done", result_summary: "2 cells" });
    d = reduce(d, "agent.proposal", { turn_id: "t1", proposal_id: "p1", cells: [{ kind: "python", source: "df.describe()", after: "c1" }], rationale: "why" });
    d = reduce(d, "agent.delta", { turn_id: "t1", text: " again" });
    d = attachUserMessage(d, "t1", { thread_id: "th1", path: "a.py", message: "hi", pins: [] });
    const t = d.turns.t1;
    expect(t.message).toBe("hi");
    expect(t.items).toEqual([{ type: "text", text: "Hello" }, { type: "tool", id: "k1" }, { type: "proposal", id: "p1" }, { type: "text", text: " again" }]);
    expect(t.tools.k1.status).toBe("done");
    expect(d.turnOrder).toEqual(["t1"]);
    expect(d.proposals.p1.status).toBe("pending");
    expect(ghostAnchors(d, "a.py", view.cells)).toEqual({ c1: [d.proposals.p1] });
  });

  it("finishes a turn with citations and usage", () => {
    const d = reduce(base(), "agent.turn_finished", { turn_id: "t2", answer: "4 ⟦run:r1⟧", citations: [{ marker: "⟦run:r1⟧", run_id: "r1", figure: "4", valid: true }], uncited: [], status: "ok",
      usage: [{ ts: "", feature: "chat", provider: "mock", model: "ekara-mock", tokens: { input: 100, cache_read: 0, cache_write: 0, output: 20, thinking: null }, cost: { usd: 0, source: "computed" } }] });
    expect(d.turns.t2.status).toBe("ok");
    expect(d.turns.t2.citations[0].valid).toBe(true);
    expect(d.turns.t2.usage).toHaveLength(1);
  });
});

describe("v0.1 events", () => {
  it("agent.turn_started announces continuation turns with their thread and path", () => {
    const d = reduce(base(), "agent.turn_started", { turn_id: "t9", thread_id: "th1", path: "a.py", kind: "continuation", message: "", continuation_of: "t1" });
    expect(d.turns.t9).toMatchObject({ thread_id: "th1", path: "a.py", message: "", status: "streaming" });
  });
  it("proposal.updated syncs status from another client", () => {
    let d = reduce(base(), "agent.proposal", { turn_id: "t1", proposal_id: "p1", cells: [{ kind: "python", source: "x" }], rationale: "" });
    d = reduce(d, "proposal.updated", { proposal_id: "p1", status: "accepted", cell_ids: ["c5"] });
    expect(d.proposals.p1).toMatchObject({ status: "accepted", acceptedCellIds: ["c5"] });
    expect(reduce(d, "proposal.updated", { proposal_id: "nope", status: "rejected" })).toBe(d);
  });
  it("review.finished attaches the review to its proposal", () => {
    let d = reduce(base(), "agent.proposal", { turn_id: "t1", proposal_id: "p1", cells: [{ kind: "python", source: "x" }], rationale: "", review: { review_id: "rv1", status: "pending", author_family: "mock", independent: false } });
    expect(d.proposals.p1.review?.status).toBe("pending");
    d = reduce(d, "review.finished", { proposal_id: "p1", review: { review_id: "rv1", status: "done", verdict: "concerns", findings: [{ severity: "high", kind: "silent_change", text: "drops rows" }], reviewer_model: "openrouter/google/gemini-4-neon", reviewer_family: "google", author_family: "anthropic", independent: true } });
    expect(d.proposals.p1.review).toMatchObject({ status: "done", verdict: "concerns", independent: true });
  });
  it("restores a turn from agent.threads history", () => {
    const d = restoreTurn(base(), { thread_id: "th1" }, "a.py", {
      turn_id: "t5", kind: "user", message: "q", status: "ok", answer: "4 ⟦run:r1⟧", started_at: "2026-12-28T00:00:00Z",
      citations: [{ marker: "⟦run:r1⟧", run_id: "r1", figure: "4", valid: true }], uncited: [],
      tool_calls: [{ tool_call_id: "k1", name: "notebook_read", input: {}, status: "done", result_summary: "ok" }],
      proposals: [{ turn_id: "t5", proposal_id: "p9", cells: [{ kind: "python", source: "df" }], rationale: "r", status: "accepted" }],
    });
    expect(d.turns.t5.items).toEqual([{ type: "tool", id: "k1" }, { type: "proposal", id: "p9" }, { type: "text", text: "4 ⟦run:r1⟧" }]);
    expect(d.proposals.p9.status).toBe("accepted");
    expect(d.turnOrder).toContain("t5");
  });
});

describe("file index (collapsed files)", () => {
  const ev = (id: string, op: "create" | "modify" | "move" | "delete", path: string, extra = {}) => ({ file_event_id: id, ts: `2026-12-28T00:00:0${id}Z`, op, path, abs_path: "/p/" + path, actor: { kind: "user" as const }, ...extra });
  it("counts events per path and keeps the latest", () => {
    const idx = buildFileIndex([ev("3", "modify", "m.json"), ev("2", "modify", "m.json"), ev("1", "create", "m.json")]);
    expect(idx["m.json"]).toMatchObject({ op: "modify", count: 3, first_ts: "2026-12-28T00:00:01Z" });
  });
  it("uses server counts and marks the source of a move", () => {
    let idx = buildFileIndex([ev("2", "modify", "m.json", { count: 40, first_ts: "x" }), ev("1", "create", "a.bin")]);
    expect(idx["m.json"].count).toBe(40);
    let d = { ...base(), fileIndex: idx };
    d = reduce(d, "file.changed", { event: ev("4", "move", "models/a.bin", { src: "a.bin" }) });
    expect(d.fileIndex["a.bin"].movedTo).toBe("models/a.bin");
    expect(d.fileIndex["models/a.bin"].op).toBe("move");
    idx = d.fileIndex;
    expect(Object.keys(idx)).toHaveLength(3);
  });
});

describe("boot file lists race live events", () => {
  const ev = (id: string, path: string, ts: string) => ({ file_event_id: id, ts, op: "create" as const, path, abs_path: "/p/" + path, actor: { kind: "user" as const } });
  it("keeps live events that arrived before the fetched list", () => {
    const live = buildFileIndex([ev("9", "ck/e11.bin", "2026-12-29T00:00:09Z"), ev("8", "ck/e10.bin", "2026-12-29T00:00:08Z")]);
    const fetched = buildFileIndex([ev("2", "ck/e01.bin", "2026-12-29T00:00:02Z"), ev("1", "ck/e00.bin", "2026-12-29T00:00:01Z")]);
    expect(Object.keys(mergeFileIndex(fetched, live)).sort()).toEqual(["ck/e00.bin", "ck/e01.bin", "ck/e10.bin", "ck/e11.bin"]);
    expect(mergeFileEvents([ev("2", "a", "2026-12-29T00:00:02Z")], [ev("9", "b", "2026-12-29T00:00:09Z"), ev("2", "a", "2026-12-29T00:00:02Z")]).map((e) => e.file_event_id)).toEqual(["9", "2"]);
  });
});

describe("files and usage", () => {
  it("prepends file events once", () => {
    const ev = { file_event_id: "f1", ts: "", op: "create" as const, path: "x.csv", abs_path: "/p/x.csv", actor: { kind: "user" as const } };
    let d = reduce(base(), "file.changed", { event: ev });
    d = reduce(d, "file.changed", { event: ev });
    expect(d.files).toHaveLength(1);
  });
});
