/*
 * v0.8 (docs 08 and 08b): the Claude Code driver. Ekara drives the user's own installed `claude` CLI with its own
 * sign-in; it never reads, stores or proxies Claude credentials. Shared text and helpers for the UI.
 *
 * Branding (08b): it's labelled "Claude Code (your install)" and nothing in Ekara imitates Claude Code's own UI
 * (no logo, no ASCII art, no vendor colours): it's one provider among the others, in Ekara's own style.
 */
import type { ProviderStatus, ToolCallEvent } from "../rpc/types";

export const CC_ID = "claude-code";
export const CC_LABEL = "Claude Code (your install)";
/** 08b, verbatim. */
export const CC_DISCLOSURE = "Uses your installed Claude Code and its sign-in. Ekara never sees your credentials. Your Claude Code account terms and usage limits apply.";
export const CC_SIGN_IN_HINT = "Run `claude` once in a terminal and sign in";

/** The model sub-choices: the CLI's default model, or the `opus` / `sonnet` aliases (08b). */
export const CC_MODELS = [
  { alias: "default", note: "the CLI's default model" },
  { alias: "opus", note: "alias" },
  { alias: "sonnet", note: "alias" },
] as const;

export const ccModelId = (alias: string) => `${CC_ID}/${alias}`;
export const isClaudeCodeModel = (model: string | undefined) => !!model && model.split("/")[0] === CC_ID;
export const ccAlias = (model: string) => model.split("/").slice(1).join("/") || "default";

export function ccStatus(list: ProviderStatus[] | null): ProviderStatus | undefined {
  return list?.find((p) => p.id === CC_ID);
}

/** Short state for pills and menu hints. */
export function ccState(p: ProviderStatus | undefined, loaded: boolean): { tone: "ok" | "warn" | "off"; text: string } {
  if (!loaded) return { tone: "off", text: "not checked" };
  if (!p) return { tone: "off", text: "unsupported by this core" };
  if (p.available) return { tone: "ok", text: p.version ? `installed · v${p.version}` : "installed" };
  if (!p.cli_path && !p.version) return { tone: "off", text: "not installed" };
  if (p.reason && /sign/i.test(p.reason)) return { tone: "warn", text: "not signed in" };
  if (p.min_version && p.version) return { tone: "warn", text: `v${p.version} · needs ${p.min_version}+` };
  return { tone: "warn", text: "not available" };
}

/** Ekara's MCP tools reach Claude Code as `mcp__ekara__<name>`; the run log shows the plain name. */
export function displayToolName(name: string): string {
  return name.replace(/^mcp__ekara__/, "");
}

export const NOTEBOOK_WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

/** The file a Claude Code tool call targets, if any. */
export function toolPath(input: unknown): string | undefined {
  const a = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const v = a.file_path ?? a.notebook_path ?? a.path;
  return typeof v === "string" ? v : undefined;
}

/**
 * A direct notebook write Ekara denied (08b): Write/Edit/MultiEdit/NotebookEdit on an Ekara notebook is refused
 * through can_use_tool and the model is steered to `ekara_propose_cells` / `ekara_propose_plan`.
 */
export function deniedNotebookWrite(tc: Pick<ToolCallEvent, "name" | "status" | "result_summary" | "permission" | "input">): boolean {
  if (!NOTEBOOK_WRITE_TOOLS.has(tc.name)) return false;
  if (tc.permission) return tc.permission.decision === "denied" && (!!tc.permission.steered_to || /notebook|propos/i.test(tc.permission.reason ?? ""));
  return tc.status === "error" && /denied/i.test(tc.result_summary ?? "") && /notebook|propos/i.test(tc.result_summary ?? "");
}

/** A path shown relative to the project when it's inside it; the full path otherwise. */
export function shortPath(path: string, root: string | undefined): string {
  if (!root) return path;
  const r = root.endsWith("/") ? root : `${root}/`;
  return path.startsWith(r) ? path.slice(r.length) : path;
}

export function outsideProject(path: string | undefined, root: string | undefined): boolean {
  if (!path || !root || !path.startsWith("/")) return false;
  const r = root.endsWith("/") ? root : `${root}/`;
  return !(path === root || path.startsWith(r));
}
