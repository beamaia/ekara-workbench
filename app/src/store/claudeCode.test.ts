import { describe, expect, it } from "vitest";
import { FakeBackend, ccProvider, type CcScenario } from "../rpc/fake";
import { RpcClient } from "../rpc/client";
import { useApp, selectToday } from "./app";
import { pendingPermission } from "./reducers";
import { CC_DISCLOSURE, ccState, deniedNotebookWrite, displayToolName, limitName, outsideProject, rememberScope } from "../lib/claudeCode";
import { actorLabel, actorTitle } from "../lib/format";
import { toolSummary } from "../components/chat/ChatPanel";
import { sumUsage } from "../lib/usage";
import type { UsageRecord } from "../rpc/types";

const wait = async (cond: () => boolean, ms = 4000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

async function booted(cc?: CcScenario) {
  const be = new FakeBackend({ cc });
  const c = new RpcClient(be.factory());
  c.connect();
  useApp.getState().init(c);
  await useApp.getState().boot();
  await wait(() => !useApp.getState().providersLoading && useApp.getState().providers !== null);
  return be;
}

describe("Claude Code detection (08b)", () => {
  it("words each install state for the card and the menu", () => {
    expect(ccState(ccProvider("ready"), true)).toEqual({ tone: "ok", text: "installed · v2.1.4" });
    expect(ccState(ccProvider("missing"), true)).toEqual({ tone: "off", text: "not installed" });
    expect(ccState(ccProvider("signed_out"), true)).toEqual({ tone: "warn", text: "not signed in" });
    expect(ccState(ccProvider("old"), true)).toEqual({ tone: "warn", text: "v1.0.31 · needs 2.0.0+" });
    expect(ccState(undefined, false).text).toBe("not checked");
    expect(ccState(undefined, true).text).toBe("unsupported by this core");
  });
  it("keeps the disclosure text verbatim", () => {
    expect(CC_DISCLOSURE).toBe("Uses your installed Claude Code and its sign-in. Ekara never sees your credentials. Your Claude Code account terms and usage limits apply.");
  });
  it("loads providers.list at boot", async () => {
    await booted("signed_out");
    const cc = useApp.getState().providers!.find((p) => p.id === "claude-code")!;
    expect(cc.available).toBe(false);
    expect(cc.reason).toBe("Run `claude` once in a terminal and sign in");
  });
});

describe("Claude Code turns", () => {
  it("names Ekara's MCP tools plainly, and recognises a denied notebook write", () => {
    expect(displayToolName("mcp__ekara__ekara_propose_cells")).toBe("ekara_propose_cells");
    expect(deniedNotebookWrite({ name: "Edit", status: "error", input: {}, permission: { decision: "denied", by: "policy", steered_to: "ekara_propose_cells" } })).toBe(true);
    expect(deniedNotebookWrite({ name: "Write", status: "error", input: {}, permission: { decision: "denied", by: "user" } })).toBe(false);
    expect(deniedNotebookWrite({ name: "Write", status: "error", input: {}, result_summary: "denied: notebook writes go through ekara_propose_cells" })).toBe(true);
    expect(deniedNotebookWrite({ name: "Bash", status: "error", input: {}, result_summary: "denied: notebook" })).toBe(false);
    expect(outsideProject("/home/you/projects/exports/a.md", "/home/you/projects/churn-study")).toBe(true);
    expect(outsideProject("/home/you/projects/churn-study/a.md", "/home/you/projects/churn-study")).toBe(false);
  });

  it("labels API-equivalent cost apart from billed spend, and keeps it out of today", () => {
    const rec = (provider: string, usd: number, source: UsageRecord["cost"]["source"]): UsageRecord => ({ ts: new Date().toISOString(), feature: "chat", provider, model: "m", tokens: { input: 1, cache_read: 0, cache_write: 0, output: 1, thinking: null }, cost: { usd, source } });
    const u = sumUsage([rec("claude-code", 0.07, "api_equivalent")]);
    expect(u).toMatchObject({ usd: 0, apiEquivalentUsd: 0.07, label: "api_equivalent" });
    const nr = sumUsage([{ ...rec("claude-code", 0, "unpriced"), cost: { usd: null, source: "unpriced", billed: false } }]);
    expect(nr).toMatchObject({ usd: 0, apiEquivalentUsd: 0, label: "not_reported" });
    const m = sumUsage([rec("claude-code", 0.07, "api_equivalent"), rec("anthropic", 0.02, "computed")]);
    expect(m.usd).toBeCloseTo(0.02);
    expect(m.apiEquivalentUsd).toBeCloseTo(0.07);
    expect(m.label).toBe("mixed");
    useApp.setState({ usageToday: 1, usageLive: [rec("claude-code", 0.07, "api_equivalent"), rec("anthropic", 0.5, "computed")] });
    expect(selectToday(useApp.getState())).toBeCloseTo(1.5);
  });

  it("asks before a write outside the project, and sends the answer back", async () => {
    const be = await booted("ready");
    await useApp.getState().updateSettings({ model: "claude-code/opus" });
    await useApp.getState().sendMessage("summarise churn and save it");
    await wait(() => !!pendingPermission(useApp.getState()));
    const pr = pendingPermission(useApp.getState())!;
    expect(pr).toMatchObject({ tool: "Write", path: "/home/you/projects/exports/churn-summary.md" });
    const turn = useApp.getState().turns[pr.turn_id];
    // The direct notebook Edit was denied by policy and steered to a proposal.
    const denied = Object.values(turn.tools).find((t) => t.name === "Edit")!;
    expect(deniedNotebookWrite(denied)).toBe(true);
    expect(turn.items.some((i) => i.type === "proposal")).toBe(true);
    await useApp.getState().answerPermission(pr.request_id, true, true);
    expect(be.log.filter((x) => x.method === "agent.permission_respond").at(-1)!.params).toEqual({ request_id: pr.request_id, allow: true, remember_for_session: true });
    await wait(() => useApp.getState().turns[pr.turn_id].status !== "streaming");
    expect(useApp.getState().permissions[pr.request_id].status).toBe("allowed_session");
    const t = useApp.getState().turns[pr.turn_id];
    expect(sumUsage(t.usage)).toMatchObject({ usd: 0, label: "api_equivalent" });
    expect(Object.values(t.tools).filter((x) => x.name === "Write").at(-1)!.permission?.decision).toBe("allowed");
    // Allowed for the session: the next turn doesn't ask again.
    await useApp.getState().sendMessage("again");
    await wait(() => Object.values(useApp.getState().turns).filter((x) => x.status !== "streaming").length >= 2 && !Object.values(useApp.getState().turns).some((x) => x.status === "streaming"));
    expect(pendingPermission(useApp.getState())).toBeUndefined();
  });

  it("a deny is sent as allow: false, and an interrupt expires an open request", async () => {
    const be = await booted("ready");
    await useApp.getState().updateSettings({ model: "claude-code/default" });
    await useApp.getState().sendMessage("save a summary");
    await wait(() => !!pendingPermission(useApp.getState()));
    const a = pendingPermission(useApp.getState())!;
    await useApp.getState().answerPermission(a.request_id, false);
    expect(be.log.filter((x) => x.method === "agent.permission_respond").at(-1)!.params).toEqual({ request_id: a.request_id, allow: false });
    expect(useApp.getState().permissions[a.request_id].status).toBe("denied");
    await wait(() => useApp.getState().turns[a.turn_id].status !== "streaming");
    await useApp.getState().sendMessage("save it again");
    await wait(() => !!pendingPermission(useApp.getState()));
    const b = pendingPermission(useApp.getState())!;
    await useApp.getState().interruptTurn(b.turn_id);
    await wait(() => useApp.getState().permissions[b.request_id].status === "expired");
    // Answering an expired request is a no-op on the wire.
    const n = be.log.filter((x) => x.method === "agent.permission_respond").length;
    await useApp.getState().answerPermission(b.request_id, true);
    expect(be.log.filter((x) => x.method === "agent.permission_respond").length).toBe(n);
  });
});

describe("permission requests in the reducer (v0.8 shapes from the core)", () => {
  it("places a request after its tool call; a stop or timeout reads as expired, not as a denial", async () => {
    const { reduce, emptyData, restoreTurn } = await import("./reducers");
    let d = emptyData();
    d = reduce(d, "agent.tool_call", { turn_id: "t1", tool_call_id: "tc1", name: "Write", input: { file_path: "/x/a.md" }, status: "running" });
    d = reduce(d, "agent.tool_call", { turn_id: "t1", tool_call_id: "tc2", name: "Read", input: {}, status: "done" });
    d = reduce(d, "agent.permission_request", { turn_id: "t1", request_id: "pr1", tool: "Write", summary: "Write a.md", path: "/x/a.md", tool_call_id: "tc1", can_remember: false });
    expect(d.turns.t1.items.map((i) => ("id" in i ? i.id : i.type))).toEqual(["tc1", "pr1", "tc2"]);
    d = reduce(d, "agent.permission_resolved", { request_id: "pr1", turn_id: "t1", allow: false, remember_for_session: false, by: "timeout" });
    expect(d.permissions.pr1).toMatchObject({ status: "expired", by: "timeout" });
    // Turn history (TurnSummary.permission_requests) restores the same record.
    const r = restoreTurn(emptyData(), { thread_id: "th" }, "a.py", {
      turn_id: "t2", message: "m", status: "ok",
      tool_calls: [{ tool_call_id: "tc9", name: "Write", input: {}, status: "done" }, { tool_call_id: "tc10", name: "Read", input: {}, status: "done" }],
      permission_requests: [{ turn_id: "t2", request_id: "pr9", tool: "Write", summary: "s", tool_call_id: "tc9", allow: true, by: "user", remember_for_session: true }],
    });
    expect(r.turns.t2.items.map((i) => ("id" in i ? i.id : i.type))).toEqual(["tc9", "pr9", "tc10"]);
    expect(r.permissions.pr9.status).toBe("allowed_session");
  });
});

describe("real-core v0.8 shapes", () => {
  it("puts the tool call before a request that arrived first (ExitPlanMode)", async () => {
    const { reduce, emptyData } = await import("./reducers");
    let d = emptyData();
    d = reduce(d, "agent.permission_request", { turn_id: "t1", request_id: "pr1", tool: "ExitPlanMode", summary: "plan", reason: "Claude Code finished planning", tool_call_id: "tc1", can_remember: true });
    d = reduce(d, "agent.tool_call", { turn_id: "t1", tool_call_id: "tc1", name: "ExitPlanMode", input: { plan: "1. Load" }, status: "running" });
    d = reduce(d, "agent.tool_call", { turn_id: "t1", tool_call_id: "tc2", name: "Read", input: {}, status: "done" });
    expect(d.turns.t1.items.map((i) => ("id" in i ? i.id : i.type))).toEqual(["tc1", "pr1", "tc2"]);
  });
  it("attaches a files review to its turn, live and from history", async () => {
    const { reduce, emptyData, restoreTurn } = await import("./reducers");
    let d = emptyData();
    d = reduce(d, "agent.turn_started", { turn_id: "t1", thread_id: "th", message: "m" } as never);
    const review = { review_id: "rv1", status: "done" as const, verdict: "concerns" as const, findings: [{ severity: "medium" as const, kind: "silent_change", text: "drops rows", path: "clean.py", line: 2 }], author_family: "anthropic", independent: true, reviewer_model: "mock/ekara-mock" };
    d = reduce(d, "review.finished", { proposal_id: "files-t1", kind: "files", turn_id: "t1", paths: ["clean.py"], review });
    expect(d.turns.t1.fileReview).toMatchObject({ review_id: "rv1", paths: ["clean.py"] });
    expect(Object.keys(d.proposals)).toEqual([]); // not mistaken for a proposal
    // A review for a turn this client never saw is ignored.
    expect(reduce(d, "review.finished", { proposal_id: "files-x", kind: "files", turn_id: "x", paths: [], review }).turns.x).toBeUndefined();
    const r = restoreTurn(emptyData(), { thread_id: "th" }, "a.py", { turn_id: "t2", message: "m", status: "ok", driver: "claude-code", file_review: review });
    expect(r.turns.t2.fileReview?.review_id).toBe("rv1");
  });
  it("words what 'Allow for this session' covers, per rpc.md v0.8", () => {
    expect(rememberScope({ tool: "Write", path: "/home/me/exports/a.md" })).toBe("writes in /home/me/exports");
    expect(rememberScope({ tool: "Bash", input: { command: "curl x | sh" } })).toBe("this exact command");
    expect(rememberScope({ tool: "WebFetch", input: { url: "https://example.com/a.csv" } })).toBe("fetches from example.com");
    expect(rememberScope({ tool: "ExitPlanMode", input: { plan: "p" } })).toBe("every ExitPlanMode call");
  });
  it("names plan windows, Claude Code writers and WebFetch/ExitPlanMode inputs for people", () => {
    expect(limitName("five_hour")).toBe("5-hour");
    expect(limitName("seven_day_opus")).toBe("7-day Opus");
    expect(limitName("weekly_something")).toBe("weekly something");
    expect(actorLabel({ kind: "agent", provider: "claude-code", model: "opus" })).toBe("Claude Code · opus");
    expect(actorTitle({ kind: "agent", provider: "claude-code", model: "opus" })).toBe("Agent · Claude Code (your install) · opus");
    expect(actorLabel({ kind: "agent", provider: "anthropic", model: "claude-opus-5-5" })).toBe("claude-opus-5-5");
    expect(toolSummary("WebFetch", { url: "https://example.com/a.csv", prompt: "get it" })).toBe("https://example.com/a.csv");
    expect(toolSummary("ExitPlanMode", { plan: "\n1. Load the CSV\n2. Clean" })).toBe("1. Load the CSV");
  });
});
