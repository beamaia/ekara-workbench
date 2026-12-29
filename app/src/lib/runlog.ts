import type { Actor, FileEvent, RunSummary } from "../rpc/types";
import type { TurnData } from "../store/reducers";

export type LogKind = "run" | "tool" | "file";
export interface LogItem {
  key: string; // unique across the whole log
  ts: string;
  actor: Actor;
  kind: LogKind;
  title: string;
  status: string;
  run?: RunSummary;
  tool?: { turn_id: string; tool_call_id: string; result_summary?: string };
  file?: FileEvent;
}

/**
 * One timeline of runs, tool calls and file events (TR-03), each item once, newest first.
 * Tool calls are keyed by turn and call id: the mock reuses ids like "mock_tool_1" in every turn,
 * and history (agent.threads) and live events describe the same call (DA-r2-02).
 */
export function buildRunLog(runs: RunSummary[], turns: Record<string, TurnData>, turnOrder: string[], files: FileEvent[], fallbackModel = ""): LogItem[] {
  const seen = new Map<string, LogItem>();
  const put = (i: LogItem) => {
    const prev = seen.get(i.key);
    // Keep the earliest timestamp and the latest status for the same item.
    seen.set(i.key, prev ? { ...i, ts: prev.ts < i.ts ? prev.ts : i.ts } : i);
  };
  for (const r of runs) put({ key: `run:${r.run_id}`, ts: r.started_at, actor: r.actor, kind: "run", title: r.cell_id, status: r.status, run: r });
  for (const id of new Set(turnOrder)) {
    const t = turns[id];
    if (!t) continue;
    const modelId = t.usage[0] ? `${t.usage[0].provider}/${t.usage[0].model}` : fallbackModel;
    const [provider, ...rest] = modelId.split("/");
    for (const tc of Object.values(t.tools))
      put({ key: `tool:${t.turn_id}:${tc.tool_call_id}`, ts: tc.ts || t.startedAt, actor: { kind: "agent", provider, model: rest.join("/") }, kind: "tool", title: tc.name, status: tc.status, tool: { turn_id: t.turn_id, tool_call_id: tc.tool_call_id, result_summary: tc.result_summary } });
  }
  for (const f of files) put({ key: `file:${f.file_event_id}`, ts: f.ts, actor: f.actor, kind: "file", title: `${f.op} ${f.path}`, status: f.op, file: f });
  return [...seen.values()].sort((a, b) => (Date.parse(b.ts) || 0) - (Date.parse(a.ts) || 0));
}
