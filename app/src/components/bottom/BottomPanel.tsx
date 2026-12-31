import { useEffect, useMemo, useState } from "react";
import { useApp, selectToday, errorText, type BottomTab } from "../../store/app";
import type { ContextBlock, UsageRecord, UsageSummary, Actor } from "../../rpc/types";
import { Icon } from "../common/Icon";
import { Avatar, MenuButton, Select, copyText } from "../common/bits";
import { Files } from "../shell/LeftColumn";
import { clockTime, formatDuration, formatTokens, formatUsd, shortId, formatDateTime, listTime } from "../../lib/format";
import { API_EQ_NOTE, groupTokens, isApiEquivalent, sumUsage, usageCsv } from "../../lib/usage";
import { limitName } from "../../lib/claudeCode";
import { buildRunLog, type LogKind } from "../../lib/runlog";

type ActorFilter = "all" | "user" | "agent" | "external";
type Row = { key: string; ts: string; actor: Actor; kind: LogKind; title: string; detail: string; status: string; onClick?: () => void };

export function RunLog({ initialKinds }: { initialKinds?: { run: boolean; tool: boolean; file: boolean; profile: boolean } } = {}) {
  const runs = useApp((s) => s.runs);
  const turns = useApp((s) => s.turns);
  const order = useApp((s) => s.turnOrder);
  const files = useApp((s) => s.files);
  const nbs = useApp((s) => s.notebooks);
  const openDrawer = useApp((s) => s.openDrawer);
  const settingsModel = useApp((s) => s.settings?.model ?? "");
  const [actor, setActor] = useState<ActorFilter>("all");
  const [kinds, setKinds] = useState(initialKinds ?? { run: true, tool: true, file: false, profile: false });
  const cellIndex = useMemo(() => {
    const m: Record<string, string> = {};
    // Keyed by notebook and cell: an imported .py shares cell ids with its .ipynb (DA-rc-03).
    for (const n of Object.values(nbs)) n.cells.forEach((c, i) => (m[`${n.path}\u0000${c.id}`] = `${n.path} · cell ${i + 1}`));
    return m;
  }, [nbs]);
  const items = useMemo<Row[]>(() => {
    return buildRunLog(runs, turns, order, files, settingsModel)
      .filter((i) => (i.kind === "run" ? (i.run!.kind === "profile" ? kinds.profile : kinds.run) : kinds[i.kind]) && (actor === "all" || i.actor.kind === actor || (actor === "agent" && i.actor.kind === "reviewer")))
      .slice(0, 400)
      .map((i): Row => {
        if (i.kind === "run") {
          const r = i.run!;
          // Each run names its own notebook; a cell id alone is ambiguous after an import.
          const where = (r.notebook && cellIndex[`${r.notebook}\u0000${r.cell_id}`]) ?? (r.notebook ?? "");
          return { ...i, title: `${r.kind === "profile" ? "profiled" : "ran"} ${r.cell_id}`, detail: `${where} · ${formatDuration(r.duration_s)}${r.error_name ? ` · ${r.error_name}` : ""}`, status: r.truncated && r.status === "ok" ? "ok · truncated" : r.status, onClick: () => openDrawer({ kind: "run", run_id: r.run_id }) };
        }
        if (i.kind === "tool") return { ...i, detail: i.tool!.result_summary ?? "" };
        const f = i.file!;
        return { ...i, detail: f.run_id ? `during run ${shortId(f.run_id, 10)}` : f.turn_id ? `turn ${shortId(f.turn_id, 10)}` : "", onClick: f.op === "delete" ? undefined : () => openDrawer({ kind: "file", path: f.path, abs_path: f.abs_path }) };
      });
  }, [runs, turns, order, files, kinds, actor, cellIndex, openDrawer, settingsModel]);
  return (
    <div className="bp-body">
      <div className="bp-tools" hidden={runs.length === 0 && order.length === 0 && files.length === 0}>
        <div className="chips" role="radiogroup" aria-label="Actor">
          {(["all", "user", "agent", "external"] as ActorFilter[]).map((a) => (
            <button key={a} type="button" role="radio" aria-checked={actor === a} className={`chip${actor === a ? " on" : ""}`} onClick={() => setActor(a)}>{a === "user" ? "you" : a}</button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        {/* One row of filters: kinds live behind "Show" (DES-r1-02). */}
        <MenuButton className="btn ghost sm" align="right" label="Show kinds of entries" testId="runlog-show"
          items={() => (["run", "tool", "file", "profile"] as const).map((k) => ({ label: k === "run" ? "Cell runs" : k === "tool" ? "Agent tool calls" : k === "file" ? "File events" : "Profile runs", checked: kinds[k], onSelect: () => setKinds((cur) => ({ ...cur, [k]: !cur[k] })) }))}>
          Show{Object.values(kinds).filter(Boolean).length !== 2 ? ` (${Object.values(kinds).filter(Boolean).length})` : ""} <Icon name="chevronDown" size={11} />
        </MenuButton>
      </div>
      <div className="timeline" data-testid="run-log">
        {items.length === 0 && <div className="empty">Nothing yet. Cell runs, agent tool calls and file events appear here.</div>}
        {items.map((i) => (
          <button key={i.key} type="button" className={`tl-item tl-${i.kind}`} data-testid={`log-${i.kind}`} onClick={i.onClick} disabled={!i.onClick}>
            <span className="tl-time num" title={formatDateTime(i.ts)}>{clockTime(i.ts)}</span>
            <Avatar actor={i.actor} />
            <span className="tl-kind"><Icon name={i.kind === "run" ? "code" : i.kind === "tool" ? "zap" : "file"} size={11} /></span>
            <span className="tl-title mono">{i.title}</span>
            <span className="tl-detail">{i.detail}</span>
            <span className={`tl-status st-${i.status.split(" ")[0]}${i.status.includes("truncated") ? " trunc" : ""}`}>{i.status}</span>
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
        <Select className="sm" value={turnId ?? ""} onChange={(e) => setSel(e.target.value)} aria-label="Turn" disabled={!mine.length} style={{ maxWidth: 260 }}>
          {mine.length === 0 && <option value="">No turns yet</option>}
          {mine.map((id) => <option key={id} value={id}>{clockTime(turns[id].startedAt)} · {turns[id].message ? turns[id].message.slice(0, 40) : "(continuation)"}</option>)}
        </Select>
        <span style={{ flex: 1 }} />
        {data && <span className="hint num">{formatTokens(total)} tokens in {data.context.length} blocks{u && u.input ? ` · reported input ${formatTokens(u.input + u.cache_read)}` : ""}</span>}
        {/* The note is a tooltip next to the total, not four lines over the blocks (DES-r2-07). */}
        {data?.note && <span className="icon-btn sm ctx-note-i" role="note" tabIndex={0} title={data.note} aria-label={data.note} data-testid="context-note"><Icon name="info" size={12} /></span>}
      </div>
      <div className="ctx-list" data-testid="context-inspector">
        {!turnId && <div className="empty"><strong>See what the model saw</strong><span>After a turn, every block sent to the model is listed here with its token count.</span></div>}
        {status === "streaming" && <div className="empty">Turn in progress…</div>}
        {err && <div className="empty"><Icon name="alert" size={18} /><span>{err}</span></div>}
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

export function UsagePanel() {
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
    const tok = new Map<string, number>();
    for (const r of sum.records) {
      const d = r.ts.slice(0, 10);
      tok.set(d, (tok.get(d) ?? 0) + (r.tokens.input ?? 0) + (r.tokens.cache_read ?? 0) + (r.tokens.output ?? 0));
    }
    const out: { day: string; usd: number; tokens: number }[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
      out.push({ day: d, usd: m.get(d) ?? 0, tokens: tok.get(d) ?? 0 });
    }
    return out;
  }, [sum, days]);
  // With no spend, chart tokens instead of 14 empty bars (DES-r1-18).
  const noSpend = byDay.every((d) => d.usd === 0);
  const dayVal = (d: { usd: number; tokens: number }) => (noSpend ? d.tokens : d.usd);
  const maxDay = Math.max(...byDay.map(dayVal), 0.0001);
  const tokens = sum ? sumUsage(sum.records) : null;
  const unpriced = sum?.records.filter((r) => r.cost.source === "unpriced").length ?? 0;
  // v0.8 (08b): Claude Code on the user's plan reports an API-equivalent cost; Ekara bills none of it.
  // v0.8: the core sums records Ekara doesn't bill in api_equivalent_usd; older cores: add them up here.
  const apiEq = sum?.api_equivalent_usd ?? tokens?.apiEquivalentUsd ?? 0;
  const hasCc = apiEq > 0 || !!sum?.records.some(isApiEquivalent);
  const ccLimits = useApp((s) => s.usageLimits["claude-code"]);
  const ccOn = useApp((s) => !!s.providers?.find((p) => p.id === "claude-code")?.available);
  return (
    <div className="bp-body usage" data-testid="usage-panel">
      <div className="bp-tools">
        <div className="usage-kpis">
          <div className="kpi"><span className="kpi-v num" data-testid="usage-today">{formatUsd(today)}</span><span className="kpi-l">today{settings?.budget.per_day_usd ? ` of ${formatUsd(settings.budget.per_day_usd)}` : ""}</span></div>
          <div className="kpi"><span className="kpi-v num">{formatUsd(sum?.total_usd ?? 0)}</span><span className="kpi-l">last {days} days</span></div>
          <div className="kpi"><span className="kpi-v num">{formatTokens(tokens ? tokens.input + tokens.cache_read + tokens.output : 0)}</span><span className="kpi-l">tokens</span></div>
          {hasCc && (
            <div className="kpi kpi-apieq" data-testid="usage-api-equivalent" title="What Claude Code reports these turns would cost at API prices. Your Claude Code plan covers them; Ekara bills nothing.">
              <span className="kpi-v num">{formatUsd(apiEq)}</span><span className="kpi-l">API-equivalent ({API_EQ_NOTE})</span>
            </div>
          )}
        </div>
        <span style={{ flex: 1 }} />
        {/* One CSV action (DES-r1-18): writes the project's usage CSV and downloads the rows shown. */}
        <button type="button" className="btn sm" data-testid="export-csv" title="Export usage as CSV (saved under .ekara and downloaded)" onClick={() => {
          if (sum) {
            const url = URL.createObjectURL(new Blob([usageCsv(sum.records)], { type: "text/csv" }));
            const a = document.createElement("a");
            a.href = url; a.download = `ekara-usage-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }
          void call("usage.export_csv").then((r) => toast(`Exported to ${r.path}`, "ok"), (e) => toast(`Export failed: ${errorText(e)}`, "error"));
        }}><Icon name="download" size={12} /> CSV</button>
        <Select className="sm" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Range">
          <option value={7}>7 days</option><option value={14}>14 days</option><option value={30}>30 days</option><option value={90}>90 days</option>
        </Select>
      </div>
      {err && <div className="empty">{err}</div>}
      {(ccOn || hasCc) && (
        <div className="usage-limits" data-testid="usage-limits">
          <span className="ul-k"><Icon name="terminal" size={12} /> Claude Code plan limits</span>
          {ccLimits?.reported && ccLimits.windows?.length ? ccLimits.windows.map((w) => (
            <span key={w.name} className="ul-w" data-testid="usage-limit-window" title={w.resets_at ? `resets ${formatDateTime(w.resets_at)}` : undefined}>
              {limitName(w.name)} <b className="num">{w.used_pct === null || w.used_pct === undefined ? "—" : `${Math.round(w.used_pct)}%`}</b>{w.resets_at ? <span className="hint"> · resets {listTime(w.resets_at)}</span> : null}
            </span>
          )) : <span className="hint" data-testid="usage-limits-none">not reported{ccLimits?.note && ccLimits.note !== "not reported" ? ` · ${ccLimits.note}` : ""}</span>}
        </div>
      )}
      {sum && (
        <div className="usage-grid">
          <div className="usage-card">
            <h4>{noSpend ? "Tokens by day" : "Spend by day"}</h4>
            <div className="vbars" role="img" aria-label={noSpend ? "Tokens by day" : "Spend by day"}>
              {byDay.map((d) => (
                <div key={d.day} className={`vbar${dayVal(d) === 0 ? " zero" : ""}`} title={`${d.day}: ${noSpend ? `${formatTokens(d.tokens)} tokens` : formatUsd(d.usd)}`}>
                  <span className="vbar-fill" style={{ height: `${(dayVal(d) / maxDay) * 100}%` }} />
                </div>
              ))}
            </div>
            <div className="vbar-axis hint num"><span>{byDay[0]?.day.slice(5)}</span>{noSpend && <span className="vbar-note">No spend: local or free models.</span>}<span>today</span></div>
          </div>
          <div className="usage-card">
            <h4>By model</h4>
            <Bars rows={sum.by_model.map((m) => ({ k: m.model, v: m.usd, title: `${m.model}: ${m.model.startsWith("claude-code/") ? `${formatUsd(m.api_equivalent_usd ?? sumUsage(sum.records.filter((r) => `${r.provider}/${r.model}` === m.model)).apiEquivalentUsd)} API-equivalent, ${API_EQ_NOTE}` : formatUsd(m.usd)}${groupTokens(m.tokens) ? ` · ${formatTokens(groupTokens(m.tokens))} tokens${m.calls ? ` · ${m.calls} calls` : ""}` : ""}` })).sort((a, b) => b.v - a.v)} label="Spend by model" value="" fmt={(v) => formatUsd(v)} />
            <h4 style={{ marginTop: 10 }}>By feature</h4>
            <Bars rows={sum.by_feature.map((m) => ({ k: m.feature, v: m.usd })).sort((a, b) => b.v - a.v)} label="Spend by feature" value="" fmt={(v) => formatUsd(v)} />
          </div>
        </div>
      )}
      {sum && (
        <div className="usage-card records">
          <div className="records-head">
            <h4>Records <span className="hint">({sum.records.length})</span></h4>
            <span className="hint">“estimated” = tokens × list price from prices.toml; “reported” = provider’s own figure{hasCc ? ` · “API-eq.” = Claude Code’s API-price figure, ${API_EQ_NOTE}` : ""}{unpriced ? ` · ${unpriced} unpriced (tokens only)` : ""}</span>
          </div>
          <div className="records-scroll" tabIndex={0} role="region" aria-label="Usage records">
            <table className="rec-table">
              <thead><tr><th>when</th><th>call</th><th className="r" title="tokens: input · cache read · output">tokens<span className="th-sub">in · cache · out</span></th><th className="r">cost</th></tr></thead>
              <tbody>
                {sum.records.slice(0, 300).map((r, i) => (
                  <tr key={i}>
                    <td className="num nowrap" title={formatDateTime(r.ts)}>{listTime(r.ts)}</td>
                    <td className="rec-call"><span className="rec-feature">{r.feature}</span><span className="mono rec-model" title={`${r.provider}/${r.model}`}>{r.provider}/{r.model}</span></td>
                    <td className="r num nowrap" title={`input ${r.tokens.input ?? "—"} · cache read ${r.tokens.cache_read ?? "—"} · output ${r.tokens.output ?? "—"}`}><span className="tok-full">{formatTokens(r.tokens.input)} · {formatTokens(r.tokens.cache_read)} · {formatTokens(r.tokens.output)}</span><span className="tok-sum">{formatTokens((r.tokens.input ?? 0) + (r.tokens.cache_read ?? 0) + (r.tokens.output ?? 0))}</span></td>
                    <td className="r num nowrap" title={isApiEquivalent(r) ? `API-equivalent, ${API_EQ_NOTE}` : undefined}>{r.cost.source === "unpriced" ? "—" : formatUsd(r.cost.usd)} <span className={`src src-${r.cost.source}`}>{isApiEquivalent(r) ? "API-eq." : r.cost.source === "computed" ? "est." : r.cost.source}</span></td>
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
    { id: "files", label: "Files" },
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
      {open && (tab === "runlog" ? <RunLog /> : tab === "context" ? <ContextInspector /> : tab === "usage" ? <UsagePanel /> : <div className="bp-body bp-files"><Files /></div>)}
    </>
  );
}
