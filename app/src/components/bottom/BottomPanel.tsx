import { useEffect, useMemo, useState } from "react";
import { useApp, selectToday, errorText, type BottomTab } from "../../store/app";
import type { ContextBlock, UsageRecord, UsageSummary, Actor } from "../../rpc/types";
import { Icon } from "../common/Icon";
import { Avatar, copyText } from "../common/bits";
import { clockTime, formatDuration, formatTokens, formatUsd, relativeTime, shortId } from "../../lib/format";
import { groupTokens, sumUsage, usageCsv } from "../../lib/usage";

type ActorFilter = "all" | "user" | "agent" | "external";
type LogItem = { ts: string; actor: Actor; kind: "run" | "tool" | "file"; key: string; title: string; detail: string; status: string; onClick?: () => void };

function RunLog() {
  const runs = useApp((s) => s.runs);
  const turns = useApp((s) => s.turns);
  const order = useApp((s) => s.turnOrder);
  const files = useApp((s) => s.files);
  const nbs = useApp((s) => s.notebooks);
  const openDrawer = useApp((s) => s.openDrawer);
  const settingsModel = useApp((s) => s.settings?.model ?? "");
  const [actor, setActor] = useState<ActorFilter>("all");
  const [kinds, setKinds] = useState({ run: true, tool: true, file: false, profile: false });
  const cellIndex = useMemo(() => {
    const m: Record<string, string> = {};
    for (const n of Object.values(nbs)) n.cells.forEach((c, i) => (m[c.id] = `${n.path} · cell ${i + 1}`));
    return m;
  }, [nbs]);
  const items = useMemo<LogItem[]>(() => {
    const out: LogItem[] = [];
    for (const r of runs)
      if (r.kind !== "profile" || kinds.profile) out.push({ ts: r.started_at, actor: r.actor, kind: "run", key: r.run_id, title: `${r.kind === "profile" ? "profiled" : "ran"} ${r.cell_id}`, detail: `${cellIndex[r.cell_id] ?? ""} · ${formatDuration(r.duration_s)}${r.error_name ? ` · ${r.error_name}` : ""}`, status: r.status, onClick: () => openDrawer({ kind: "run", run_id: r.run_id }) });
    for (const id of order) {
      const t = turns[id];
      for (const tc of Object.values(t.tools)) {
        const [provider, ...rest] = (t.usage[0] ? `${t.usage[0].provider}/${t.usage[0].model}` : settingsModel).split("/");
        out.push({ ts: tc.ts, actor: { kind: "agent", provider, model: rest.join("/") }, kind: "tool", key: tc.tool_call_id, title: tc.name, detail: tc.result_summary ?? "", status: tc.status });
      }
    }
    for (const f of files) out.push({ ts: f.ts, actor: f.actor, kind: "file", key: f.file_event_id, title: `${f.op} ${f.path}`, detail: f.run_id ? `during run ${shortId(f.run_id, 10)}` : f.turn_id ? `turn ${shortId(f.turn_id, 10)}` : "", status: f.op, onClick: f.op === "delete" ? undefined : () => openDrawer({ kind: "file", path: f.path, abs_path: f.abs_path }) });
    return out.filter((i) => kinds[i.kind as "run" | "tool" | "file"] && (actor === "all" || i.actor.kind === actor)).sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, 400);
  }, [runs, turns, order, files, kinds, actor, cellIndex, openDrawer, settingsModel]);
  return (
    <div className="bp-body">
      <div className="bp-tools">
        <div className="chips" role="radiogroup" aria-label="Actor">
          {(["all", "user", "agent", "external"] as ActorFilter[]).map((a) => (
            <button key={a} type="button" role="radio" aria-checked={actor === a} className={`chip${actor === a ? " on" : ""}`} onClick={() => setActor(a)}>{a === "user" ? "you" : a}</button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        {(["run", "tool", "file", "profile"] as const).map((k) => (
          <label key={k} className="mini-check"><input type="checkbox" checked={kinds[k]} onChange={(e) => setKinds({ ...kinds, [k]: e.target.checked })} />{k === "run" ? "runs" : k === "tool" ? "tools" : k === "file" ? "files" : "profiles"}</label>
        ))}
      </div>
      <div className="timeline" data-testid="run-log">
        {items.length === 0 && <div className="empty">Nothing yet. Cell runs, agent tool calls and file events appear here.</div>}
        {items.map((i) => (
          <button key={i.kind + i.key} type="button" className={`tl-item tl-${i.kind}`} onClick={i.onClick} disabled={!i.onClick}>
            <span className="tl-time num" title={new Date(i.ts).toLocaleString()}>{clockTime(i.ts)}</span>
            <Avatar actor={i.actor} />
            <span className="tl-kind"><Icon name={i.kind === "run" ? "play" : i.kind === "tool" ? "zap" : "file"} size={11} /></span>
            <span className="tl-title mono">{i.title}</span>
            <span className="tl-detail">{i.detail}</span>
            <span className={`tl-status st-${i.status}`}>{i.status}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function ContextInspector() {
  const call = useApp((s) => s.call);
  const path = useApp((s) => s.activePath);
  const turns = useApp((s) => s.turns);
  const order = useApp((s) => s.turnOrder);
  const sel = useApp((s) => s.contextTurn);
  const setSel = useApp((s) => s.setContextTurn);
  const mine = order.filter((id) => turns[id].path === path || !turns[id].path).reverse();
  const turnId = sel && turns[sel] ? sel : mine[0];
  const status = turnId ? turns[turnId]?.status : undefined;
  const [data, setData] = useState<{ context: ContextBlock[]; request_payload: unknown; usage: UsageRecord[]; note?: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const [showPayload, setShowPayload] = useState(false);
  useEffect(() => {
    setData(null); setErr(null); setOpen({});
    if (!turnId || status === "streaming") return;
    call("turn.get", { turn_id: turnId }).then((r) => setData(r), (e) => setErr(errorText(e)));
  }, [turnId, status, call]);
  const total = data?.context.reduce((a, b) => a + b.tokens, 0) ?? 0;
  const u = data ? sumUsage(data.usage) : null;
  return (
    <div className="bp-body">
      <div className="bp-tools">
        <select className="select sm" value={turnId ?? ""} onChange={(e) => setSel(e.target.value)} aria-label="Turn" disabled={!mine.length} style={{ maxWidth: 260 }}>
          {mine.length === 0 && <option value="">No turns yet</option>}
          {mine.map((id) => <option key={id} value={id}>{clockTime(turns[id].startedAt)} · {turns[id].message ? turns[id].message.slice(0, 40) : "(continuation)"}</option>)}
        </select>
        <span style={{ flex: 1 }} />
        {data && <span className="hint num">{formatTokens(total)} tokens in {data.context.length} blocks{u && u.input ? ` · reported input ${formatTokens(u.input + u.cache_read)}` : ""}</span>}
      </div>
      <div className="ctx-list" data-testid="context-inspector">
        {!turnId && <div className="empty"><strong>See what the model saw</strong><span>After a turn, every block sent to the model is listed here with its token count.</span></div>}
        {status === "streaming" && <div className="empty">Turn in progress…</div>}
        {err && <div className="empty"><Icon name="alert" size={18} /><span>{err}</span></div>}
        {data?.note && <div className="ctx-note hint" data-testid="context-note"><Icon name="info" size={12} /> {data.note}</div>}
        {data?.context.map((b, i) => (
          <div key={i} className={`ctx-block ck-${b.kind}`}>
            <button type="button" className="ctx-head" onClick={() => setOpen({ ...open, [i]: !open[i] })} aria-expanded={!!open[i]}>
              <Icon name={open[i] ? "chevronDown" : "chevronRight"} size={12} />
              <span className="ctx-label">{b.label}</span>
              <span className="tag">{b.kind}</span>
              <span className="ctx-bar" aria-hidden><span style={{ width: `${total ? Math.max(1.5, (b.tokens / total) * 100) : 0}%` }} /></span>
              <span className="ctx-tokens num">{formatTokens(b.tokens)}</span>
            </button>
            {open[i] && (
              <div className="ctx-text">
                <pre className="code-block">{b.text}</pre>
                <button type="button" className="btn ghost sm" onClick={() => void copyText(b.text)}><Icon name="copy" size={12} /> Copy</button>
              </div>
            )}
          </div>
        ))}
        {data && (
          <div className="ctx-block">
            <button type="button" className="ctx-head" onClick={() => setShowPayload(!showPayload)} aria-expanded={showPayload}>
              <Icon name={showPayload ? "chevronDown" : "chevronRight"} size={12} />
              <span className="ctx-label">Exact request payload</span>
              <span className="hint">as sent to the provider (keys are in headers, never here)</span>
            </button>
            {showPayload && <pre className="code-block ctx-text">{JSON.stringify(data.request_payload, null, 2)}</pre>}
          </div>
        )}
      </div>
    </div>
  );
}

function Bars({ rows, label, value, fmt }: { rows: { k: string; v: number; title?: string }[]; label: string; value: string; fmt: (v: number) => string }) {
  const max = Math.max(...rows.map((r) => r.v), 0);
  return (
    <div className="hbars" aria-label={label}>
      {rows.length === 0 && <span className="hint">No data</span>}
      {rows.map((r) => (
        <div key={r.k} className="hbar" title={r.title ?? `${r.k}: ${fmt(r.v)}`}>
          <span className="hbar-k mono">{r.k}</span>
          <span className="hbar-track"><span style={{ width: `${max ? (r.v / max) * 100 : 0}%` }} /></span>
          <span className="hbar-v num">{fmt(r.v)}</span>
        </div>
      ))}
      <span className="sr-only">{value}</span>
    </div>
  );
}

function UsagePanel() {
  const refresh = useApp((s) => s.call);
  const today = useApp(selectToday);
  const live = useApp((s) => s.usageLive.length);
  const call = useApp((s) => s.call);
  const toast = useApp((s) => s.toast);
  const settings = useApp((s) => s.settings);
  const [days, setDays] = useState(14);
  const [sum, setSum] = useState<UsageSummary | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let liveFlag = true;
    const t = setTimeout(() => refresh("usage.summary", { days }).then((s) => liveFlag && setSum(s), (e) => liveFlag && setErr(errorText(e))), live ? 300 : 0);
    return () => { liveFlag = false; clearTimeout(t); };
  }, [days, live, refresh]);
  const byDay = useMemo(() => {
    if (!sum) return [];
    const m = new Map(sum.by_day.map((d) => [d.day, d.usd]));
    const out: { day: string; usd: number }[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
      out.push({ day: d, usd: m.get(d) ?? 0 });
    }
    return out;
  }, [sum, days]);
  const maxDay = Math.max(...byDay.map((d) => d.usd), 0.0001);
  const tokens = sum ? sumUsage(sum.records) : null;
  const unpriced = sum?.records.filter((r) => r.cost.source === "unpriced").length ?? 0;
  return (
    <div className="bp-body usage" data-testid="usage-panel">
      <div className="bp-tools">
        <div className="usage-kpis">
          <div className="kpi"><span className="kpi-v num" data-testid="usage-today">{formatUsd(today)}</span><span className="kpi-l">today{settings?.budget.per_day_usd ? ` of ${formatUsd(settings.budget.per_day_usd)}` : ""}</span></div>
          <div className="kpi"><span className="kpi-v num">{formatUsd(sum?.total_usd ?? 0)}</span><span className="kpi-l">last {days} days</span></div>
          <div className="kpi"><span className="kpi-v num">{formatTokens(tokens ? tokens.input + tokens.cache_read + tokens.output : 0)}</span><span className="kpi-l">tokens</span></div>
        </div>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn sm" data-testid="export-csv-top" onClick={() => void call("usage.export_csv").then((r) => toast(`Exported to ${r.path}`, "ok"), (e) => toast(`Export failed: ${errorText(e)}`, "error"))}><Icon name="download" size={12} /> CSV</button>
        <select className="select sm" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Range">
          <option value={7}>7 days</option><option value={14}>14 days</option><option value={30}>30 days</option><option value={90}>90 days</option>
        </select>
      </div>
      {err && <div className="empty">{err}</div>}
      {sum && (
        <div className="usage-grid">
          <div className="usage-card">
            <h4>Spend by day</h4>
            <div className="vbars" role="img" aria-label="Spend by day">
              {byDay.map((d) => (
                <div key={d.day} className="vbar" title={`${d.day}: ${formatUsd(d.usd)}`}>
                  <span className="vbar-fill" style={{ height: `${(d.usd / maxDay) * 100}%` }} />
                </div>
              ))}
            </div>
            <div className="vbar-axis hint num"><span>{byDay[0]?.day.slice(5)}</span>{byDay.every((d) => d.usd === 0) && <span>no spend in this range{tokens && tokens.input + tokens.output > 0 ? " (free or local models)" : ""}</span>}<span>today</span></div>
          </div>
          <div className="usage-card">
            <h4>By model</h4>
            <Bars rows={sum.by_model.map((m) => ({ k: m.model, v: m.usd, title: `${m.model}: ${formatUsd(m.usd)}${groupTokens(m.tokens) ? ` · ${formatTokens(groupTokens(m.tokens))} tokens${m.calls ? ` · ${m.calls} calls` : ""}` : ""}` })).sort((a, b) => b.v - a.v)} label="Spend by model" value="" fmt={(v) => formatUsd(v)} />
            <h4 style={{ marginTop: 10 }}>By feature</h4>
            <Bars rows={sum.by_feature.map((m) => ({ k: m.feature, v: m.usd })).sort((a, b) => b.v - a.v)} label="Spend by feature" value="" fmt={(v) => formatUsd(v)} />
          </div>
        </div>
      )}
      {sum && (
        <div className="usage-card records">
          <div className="records-head">
            <h4>Records <span className="hint">({sum.records.length})</span></h4>
            <span className="hint">“estimated” = tokens × list price from prices.toml; “reported” = provider’s own figure{unpriced ? ` · ${unpriced} unpriced (tokens only)` : ""}</span>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn sm" data-testid="export-csv" onClick={() => void call("usage.export_csv").then((r) => toast(`Exported to ${r.path}`, "ok"), (e) => toast(`Export failed: ${errorText(e)}`, "error"))}><Icon name="download" size={12} /> Export CSV</button>
            <button type="button" className="btn ghost sm" title="Download these rows as CSV in the browser" onClick={() => {
              const url = URL.createObjectURL(new Blob([usageCsv(sum.records)], { type: "text/csv" }));
              const a = document.createElement("a");
              a.href = url; a.download = `ekara-usage-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}>Download</button>
          </div>
          <div className="records-scroll" tabIndex={0} role="region" aria-label="Usage records">
            <table className="rec-table">
              <thead><tr><th>time</th><th>feature</th><th>model</th><th className="r">in</th><th className="r">cached</th><th className="r">out</th><th className="r">cost</th><th>source</th></tr></thead>
              <tbody>
                {sum.records.slice(0, 300).map((r, i) => (
                  <tr key={i}>
                    <td className="num" title={r.ts}>{relativeTime(r.ts)}</td>
                    <td>{r.feature}</td>
                    <td className="mono">{r.provider}/{r.model}</td>
                    <td className="r num">{formatTokens(r.tokens.input)}</td>
                    <td className="r num">{formatTokens(r.tokens.cache_read)}</td>
                    <td className="r num">{formatTokens(r.tokens.output)}</td>
                    <td className="r num">{r.cost.source === "unpriced" ? "—" : formatUsd(r.cost.usd)}</td>
                    <td><span className={`src src-${r.cost.source}`}>{r.cost.source === "computed" ? "estimated" : r.cost.source}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {sum.records.length === 0 && <div className="empty">No model calls in this range.</div>}
          </div>
        </div>
      )}
    </div>
  );
}

export function BottomPanel() {
  const tab = useApp((s) => s.bottomTab);
  const setTab = useApp((s) => s.setBottomTab);
  const open = useApp((s) => s.bottomOpen);
  const toggle = useApp((s) => s.toggleBottom);
  const bottomMax = useApp((s) => s.bottomMax);
  const toggleMax = useApp((s) => s.toggleBottomMax);
  const runs = useApp((s) => s.runs.filter((r) => r.kind !== "profile").length);
  const tabs: { id: BottomTab; label: string; count?: number }[] = [
    { id: "runlog", label: "Run log", count: runs || undefined },
    { id: "context", label: "Context" },
    { id: "usage", label: "Usage" },
  ];
  return (
    <>
      <div className="tabs">
        <div role="tablist" aria-label="Inspector" className="tablist">
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id && open} className="tab" data-testid={`tab-${t.id}`} onClick={() => (tab === t.id && open ? toggle() : setTab(t.id))}>
            {t.label}{t.count ? <span className="count">{t.count}</span> : null}
          </button>
        ))}
        </div>
        <span style={{ flex: 1 }} />
        <button type="button" className={`icon-btn sm${bottomMax ? " active" : ""}`} style={{ alignSelf: "center" }} onClick={toggleMax} aria-pressed={bottomMax}
          title={bottomMax ? "Restore the chat above" : "Use the whole column for this panel"} aria-label={bottomMax ? "Restore panel size" : "Maximize panel"} data-testid="bottom-max">
          <Icon name={bottomMax ? "chevronDown" : "arrowUp"} size={13} />
        </button>
        <button type="button" className="icon-btn sm" style={{ alignSelf: "center" }} onClick={toggle} title={open ? "Collapse panel" : "Expand panel"} aria-label={open ? "Collapse panel" : "Expand panel"}>
          <Icon name={open ? "chevronDown" : "chevronUp"} size={13} />
        </button>
      </div>
      {open && (tab === "runlog" ? <RunLog /> : tab === "context" ? <ContextInspector /> : <UsagePanel />)}
    </>
  );
}
