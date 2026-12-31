import { describe, expect, it } from "vitest";
import { FakeBackend, ccProvider, type CcScenario } from "../rpc/fake";
import { RpcClient } from "../rpc/client";
import { useApp, selectToday } from "./app";
import { pendingPermission } from "./reducers";
import { CC_DISCLOSURE, ccState, deniedNotebookWrite, displayToolName, outsideProject } from "../lib/claudeCode";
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
