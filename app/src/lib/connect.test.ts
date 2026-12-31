import { afterEach, describe, expect, it } from "vitest";
import { API_PROVIDERS, ERROR_WORDS, ccDetected, familyOf, formatSize, markConnectSeen, reviewerOptions, shouldOfferConnect } from "./connect";
import { FakeBackend } from "../rpc/fake";
import { RpcClient } from "../rpc/client";
import { useApp } from "../store/app";
import type { ConnectionErrorKind, OllamaStatus, Settings } from "../rpc/types";

const settings = (model: string, keys: string[] = []): Settings => ({
  model, local_only: false, theme: "dark", budget: {}, auto_run_accepted: false,
  providers: Object.fromEntries(["anthropic", "openai", "gemini", "openrouter", "deepseek", "ollama"].map((p) => [p, { configured: keys.includes(p) }])),
});
const store = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};
const ollama: OllamaStatus = { running: true, base_url: "http://localhost:11434", models: [{ name: "qwen3-coder:14b", size: 9.1e9 }, { name: "llama3.2:3b", size: 2e9 }] };

describe("connect: when the screen opens by itself", () => {
  it("opens once per project while the agent is the demo model", () => {
    const local = store(), session = store();
    expect(shouldOfferConnect(settings("mock/ekara-mock"), "/p", "", local, session)).toBe(true);
    markConnectSeen("/p", local);
    expect(shouldOfferConnect(settings("mock/ekara-mock"), "/p", "", local, session)).toBe(false);
    expect(shouldOfferConnect(settings("mock/ekara-mock"), "/other", "", local, session)).toBe(true);
  });
  it("stays closed once a real model is chosen, without settings, or with ?onboarding=0 (kept for the tab)", () => {
    const local = store(), session = store();
    expect(shouldOfferConnect(settings("anthropic/claude-opus-5-5"), "/p", "", local, session)).toBe(false);
    expect(shouldOfferConnect(settings("claude-code/default"), "/p", "", local, session)).toBe(false);
    expect(shouldOfferConnect(null, "/p", "", local, session)).toBe(false);
    expect(shouldOfferConnect(settings("mock/ekara-mock"), "/p", "?token=x&onboarding=0", local, session)).toBe(false);
    expect(shouldOfferConnect(settings("mock/ekara-mock"), "/p", "", local, session)).toBe(false);
  });
});

describe("connect: model families and reviewers (TR-10)", () => {
  it("names families like the core's review.family()", () => {
    expect(familyOf("claude-code/default")).toBe("anthropic");
    expect(familyOf("anthropic/claude-opus-5-5")).toBe("anthropic");
    expect(familyOf("openrouter/anthropic/claude-opus-5-5")).toBe("anthropic");
    expect(familyOf("openrouter/google/gemini-4-neon")).toBe("google");
    expect(familyOf("gemini/gemini-4-neon")).toBe("google");
    expect(familyOf("openai/gpt-5.1")).toBe("openai");
    expect(familyOf("ollama/qwen3-coder:14b")).toBe("qwen");
    expect(familyOf("ollama/llama3.2:3b")).toBe("meta");
    expect(familyOf("deepseek/deepseek-chat")).toBe("deepseek");
    expect(familyOf("mock/ekara-mock")).toBe("mock");
  });
  it("recommends a connected model of another family first, local ones after, the demo reviewer last", () => {
    const opts = reviewerOptions("claude-code/default", settings("claude-code/default", ["anthropic", "gemini", "deepseek"]), ollama);
    expect(opts.map((o) => o.model)).toEqual(["gemini/gemini-4-neon", "deepseek/deepseek-chat", "ollama/qwen3-coder:14b", "ollama/llama3.2:3b", "mock/ekara-mock"]);
  });
  it("leaves out the agent's own model and its family; with nothing else connected, only the demo reviewer", () => {
    expect(reviewerOptions("anthropic/claude-opus-5-5", settings("anthropic/claude-opus-5-5", ["anthropic"]), null).map((o) => o.model)).toEqual(["mock/ekara-mock"]);
    expect(reviewerOptions("ollama/llama3.2:3b", settings("x"), ollama).map((o) => o.model)).toEqual(["ollama/qwen3-coder:14b", "mock/ekara-mock"]);
  });
});

describe("connect: words", () => {
  it("has a title and a fix for every error kind, and a key page and cost for every provider", () => {
    for (const k of ["auth", "network", "model", "quota", "other"] as ConnectionErrorKind[]) {
      expect(ERROR_WORDS[k].title.length).toBeGreaterThan(5);
      expect(ERROR_WORDS[k].fix.length).toBeGreaterThan(10);
    }
    expect(API_PROVIDERS[0].id).toBe("anthropic");
    expect(API_PROVIDERS[0].keyUrl).toContain("console.anthropic.com");
    for (const p of API_PROVIDERS) {
      expect(p.keyUrl).toMatch(/^https:\/\//);
      expect(p.cost).toMatch(/\S/);
      expect(p.model).toMatch(/\S/);
    }
  });
  it("puts Claude Code first only when the CLI is there", () => {
    expect(ccDetected(undefined)).toBe(false);
    expect(ccDetected({ id: "claude-code", available: false } as never)).toBe(false);
    expect(ccDetected({ id: "claude-code", available: false, cli_path: "/usr/bin/claude" } as never)).toBe(true);
    expect(ccDetected({ id: "claude-code", available: true } as never)).toBe(true);
  });
  it("formats model sizes", () => {
    expect(formatSize(9.1e9)).toBe("9.1 GB");
    expect(formatSize(450e6)).toBe("450 MB");
    expect(formatSize(undefined)).toBe("");
  });
});

describe("connect: store and fake backend", () => {
  afterEach(() => useApp.getState().setConnectOpen(null));
  async function booted() {
    const c = new RpcClient(new FakeBackend().factory());
    c.connect();
    useApp.getState().init(c);
    await useApp.getState().boot();
    return useApp.getState();
  }
  it("closing marks the project seen; opening closes Settings", async () => {
    const s = await booted();
    s.setSettingsOpen(true);
    s.setConnectOpen("menu");
    expect(useApp.getState().settingsOpen).toBe(false);
    expect(useApp.getState().connectOpen).toBe("menu");
    s.setConnectOpen(null);
    expect(localStorage.getItem(`ekara.connect.seen.${useApp.getState().hello!.project.root}`)).toBe("1");
  });
  it("providers.test: a stored key is tested; errors come back by kind; keys are never returned", async () => {
    const s = await booted();
    expect((await s.call("providers.test", { provider: "anthropic" })).error?.kind).toBe("auth");
    for (const [key, kind] of [["sk-bad", "auth"], ["sk-quota", "quota"], ["sk-offline", "network"], ["sk-nomodel", "model"]] as const) {
      await s.call("agent.set_key", { provider: "anthropic", key });
      const r = await s.call("providers.test", { provider: "anthropic" });
      expect(r.ok).toBe(false);
      expect(r.error?.kind).toBe(kind);
      expect(JSON.stringify(r)).not.toContain(key);
    }
    await s.call("agent.set_key", { provider: "anthropic", key: "sk-ant-good" });
    const ok = await s.call("providers.test", { provider: "anthropic" });
    expect(ok).toMatchObject({ ok: true, model: "claude-opus-5-5" });
    expect(JSON.stringify(ok)).not.toContain("sk-ant-good");
  });
  it("loadOllama keeps what the core found", async () => {
    const s = await booted();
    await s.loadOllama();
    expect(useApp.getState().ollama?.running).toBe(true);
    expect(useApp.getState().ollama?.models.map((m) => m.name)).toContain("qwen3-coder:14b");
    expect(useApp.getState().ollamaLoading).toBe(false);
  });
});
