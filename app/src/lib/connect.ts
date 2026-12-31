/**
 * The "Connect a model" screen (contract v0.8.1): which options there are, what each needs and costs, how a
 * connection-test error reads in plain words, when the screen opens on its own, and which reviewer to suggest.
 */
import type { ConnectionErrorKind, OllamaStatus, ProviderStatus, Settings } from "../rpc/types";
import { CC_ID } from "./claudeCode";

export interface ApiProvider {
  id: string;
  label: string;
  /** model family for TR-10 (a reviewer from another family is independent) */
  family: string;
  model: string;
  keyUrl: string;
  keyPlace: string;
  keyHint: string;
  cost: string;
}

/** The Claude API first, then the rest in the compact list. Suggested models match the core's DEFAULT_MODELS. */
export const API_PROVIDERS: ApiProvider[] = [
  { id: "anthropic", label: "Claude API", family: "anthropic", model: "claude-opus-5-5", keyUrl: "https://console.anthropic.com/settings/keys", keyPlace: "the Claude Console", keyHint: "sk-ant-…",
    cost: "Pay per token, billed by Anthropic. Opus 5.5 is $4 in / $20 out per million tokens; a typical turn is a few cents." },
  { id: "gemini", label: "Gemini", family: "google", model: "gemini-4-neon", keyUrl: "https://aistudio.google.com/apikey", keyPlace: "Google AI Studio", keyHint: "AIza…",
    cost: "Pay per token, billed by Google; AI Studio has a free tier with low limits." },
  { id: "openai", label: "OpenAI", family: "openai", model: "gpt-5.1", keyUrl: "https://platform.openai.com/api-keys", keyPlace: "the OpenAI platform", keyHint: "sk-…",
    cost: "Pay per token, billed by OpenAI." },
  { id: "openrouter", label: "OpenRouter", family: "openrouter", model: "google/gemini-4-neon", keyUrl: "https://openrouter.ai/keys", keyPlace: "OpenRouter", keyHint: "sk-or-…",
    cost: "Pay per token through OpenRouter: one key, many vendors' models." },
  { id: "deepseek", label: "DeepSeek", family: "deepseek", model: "deepseek-chat", keyUrl: "https://platform.deepseek.com/api_keys", keyPlace: "the DeepSeek platform", keyHint: "sk-…",
    cost: "Pay per token, billed by DeepSeek; among the cheapest hosted models." },
];

export const OLLAMA_INSTALL_URL = "https://ollama.com/download";

/** A connection-test error kind in plain words: what happened, and what to do about it. */
export const ERROR_WORDS: Record<ConnectionErrorKind, { title: string; fix: string }> = {
  auth: { title: "The key was refused", fix: "Check that you pasted the whole key and that it is still active." },
  network: { title: "Couldn't reach the provider", fix: "Check your internet connection or proxy, then test again." },
  model: { title: "That model isn't available", fix: "Check the model name, or try another one your key can use." },
  quota: { title: "Out of credit, or rate limited", fix: "Add credit or raise the limit on the provider's billing page, or wait a minute and test again." },
  other: { title: "The provider returned an error", fix: "Its message is below; test again, or try another option." },
};

/** Mirrors the core's review.family(): a model's family, for picking an independent reviewer (TR-10). */
export function familyOf(model: string): string {
  const [provider, ...rest] = model.split("/");
  const name = rest.join("/");
  if (provider === CC_ID) return "anthropic";
  if (provider === "openrouter" && name.includes("/")) {
    const vendor = name.split("/")[0].toLowerCase();
    const mapped: Record<string, string> = { anthropic: "anthropic", openai: "openai", google: "google", deepseek: "deepseek", mistralai: "mistral", qwen: "qwen", "meta-llama": "meta", "x-ai": "xai" };
    if (mapped[vendor]) return mapped[vendor];
  }
  const low = name.toLowerCase().split("/").pop() ?? "";
  const prefixes: [string, string][] = [["claude", "anthropic"], ["gpt", "openai"], ["o1", "openai"], ["o3", "openai"], ["o4", "openai"], ["codex", "openai"], ["gemini", "google"], ["gemma", "google"],
    ["deepseek", "deepseek"], ["mistral", "mistral"], ["codestral", "mistral"], ["devstral", "mistral"], ["qwen", "qwen"], ["llama", "meta"], ["phi", "microsoft"], ["grok", "xai"], ["kimi", "moonshot"], ["glm", "zhipu"]];
  for (const [p, f] of prefixes) if (low.startsWith(p)) return f;
  return ({ anthropic: "anthropic", openai: "openai", gemini: "google", deepseek: "deepseek", mock: "mock" } as Record<string, string>)[provider] ?? provider;
}

export interface ReviewerOption { model: string; label: string; family: string; note: string }

/**
 * Reviewers the user can pick right now, in a different family from the agent's first (TR-10): providers with a
 * saved key, local Ollama models, and the rule-based demo reviewer last. Claude Code can't review (rpc.md v0.8).
 */
export function reviewerOptions(agentModel: string, settings: Settings | null, ollama: OllamaStatus | null): ReviewerOption[] {
  const fam = familyOf(agentModel);
  const out: ReviewerOption[] = [];
  for (const p of API_PROVIDERS) {
    if (!settings?.providers[p.id]?.configured) continue;
    const model = `${p.id}/${p.model}`;
    if (model === agentModel) continue;
    out.push({ model, label: p.label, family: familyOf(model), note: "key saved" });
  }
  for (const m of ollama?.running ? ollama.models : []) {
    const model = `ollama/${m.name}`;
    if (model !== agentModel) out.push({ model, label: `Ollama · ${m.name}`, family: familyOf(model), note: "local, free" });
  }
  const independent = out.filter((o) => o.family !== fam).sort((a, b) => Number(a.model.startsWith("ollama/")) - Number(b.model.startsWith("ollama/")));
  return [...independent, { model: "mock/ekara-mock", label: "Demo reviewer", family: "mock", note: "rule-based checks, offline" }];
}

const SEEN = (root: string) => `ekara.connect.seen.${root}`;

/**
 * The screen opens on its own the first time a project opens while the agent is still the demo model. `?onboarding=0`
 * (kept for the tab in sessionStorage) turns that off, for demos and the e2e suite.
 */
export function shouldOfferConnect(settings: Settings | null, root: string | undefined, search = typeof location !== "undefined" ? location.search : "", local: Pick<Storage, "getItem"> | null = typeof localStorage !== "undefined" ? localStorage : null, session: Pick<Storage, "getItem" | "setItem"> | null = typeof sessionStorage !== "undefined" ? sessionStorage : null): boolean {
  if (!settings || !root) return false;
  if (new URLSearchParams(search).get("onboarding") === "0") session?.setItem("ekara.onboarding", "0");
  if (session?.getItem("ekara.onboarding") === "0") return false;
  if (!settings.model.startsWith("mock/")) return false;
  return local?.getItem(SEEN(root)) !== "1";
}

export function markConnectSeen(root: string | undefined, local: Pick<Storage, "setItem"> | null = typeof localStorage !== "undefined" ? localStorage : null) {
  if (root) local?.setItem(SEEN(root), "1");
}

/** Claude Code goes first when the CLI is there at all (even if it needs a sign-in or an update). */
export function ccDetected(cc: ProviderStatus | undefined): boolean {
  return !!cc && (cc.available || !!cc.cli_path || !!cc.version);
}

export function formatSize(bytes: number | null | undefined): string {
  if (!bytes) return "";
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
}
