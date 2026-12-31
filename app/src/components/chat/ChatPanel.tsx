import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../../store/app";
import type { TurnData } from "../../store/reducers";
import { renderAnswer, renderMarkdown } from "../../lib/markdown";
import { citationSummary } from "../../lib/citations";
import { sumUsage } from "../../lib/usage";
import { formatTokens, formatUsd, clockTime } from "../../lib/format";
import { extractPins, insertMention, mentionAt, mentionOptions, type MentionOption } from "../../lib/mentions";
import type { Estimate, Output } from "../../rpc/types";
import { imageOf } from "../outputs/OutputArea";
import { Icon, type IconName } from "../common/Icon";
import { MenuButton } from "../common/bits";
import { ProposalView } from "./ProposalView";
import { PlanView } from "./PlanView";
import { ContextMeter } from "./ContextMeter";
import { ReviewBadge } from "./ReviewBadge";
import { API_EQ_NOTE } from "../../lib/usage";
import { CC_ID, CC_LABEL, deniedNotebookWrite, displayToolName, shortPath, toolPath } from "../../lib/claudeCode";
import type { PermissionData } from "../../store/reducers";

/**
 * A human summary of a tool call's arguments (DES-r1-15). Raw JSON stays in the expanded detail.
 * Known tools get a phrase; others show short scalar arguments only.
 */
export function toolSummary(_name: string, input: unknown): string {
  const a = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const cells = Array.isArray(a.cells) ? (a.cells as { kind?: string }[]) : undefined;
  if (cells) {
    const kinds = [...new Set(cells.map((c) => c.kind ?? "python"))];
    return `${cells.length} ${kinds.length === 1 ? kinds[0] : "mixed"} ${cells.length === 1 ? "cell" : "cells"}`;
  }
  if (typeof a.cell_id === "string") return a.cell_id;
  if (typeof a.path === "string") return a.path;
  // Claude Code tools (v0.8): Read/Write/Edit take file_path, Bash a command, Grep/Glob a pattern.
  if (typeof a.file_path === "string") return a.file_path;
  if (typeof a.notebook_path === "string") return a.notebook_path;
  if (typeof a.command === "string") return a.command.length > 48 ? a.command.slice(0, 48) + "…" : a.command;
  if (typeof a.pattern === "string") return a.pattern;
  if (typeof a.url === "string") return a.url; // WebFetch
  if (typeof a.plan === "string") { const first = a.plan.split("\n").find((l) => l.trim()) ?? ""; return first.length > 48 ? first.slice(0, 48) + "…" : first; } // ExitPlanMode
  if (typeof a.query === "string") return a.query.length > 40 ? a.query.slice(0, 40) + "…" : a.query;
  const scalars = Object.entries(a).filter(([, v]) => typeof v === "string" || typeof v === "number" || typeof v === "boolean");
  const out = scalars.map(([k, v]) => `${k} ${v}`).join(" · ");
  return out.length > 48 ? out.slice(0, 48) + "…" : out;
}

function ToolRow({ t, steered, root }: { t: TurnData["tools"][string]; steered?: "proposal" | "plan" | "pending"; root?: string }) {
  const [open, setOpen] = useState(false);
  const raw = toolSummary(t.name, t.input);
  const input = root ? shortPath(raw, root) : raw;
  const denied = t.permission?.decision === "denied";
  const target = toolPath(t.input);
  return (
    <div className={`tool-row ts-${t.status}${denied ? " denied" : ""}`} data-testid="tool-call" data-tool={t.name}>
      <button type="button" className="tool-line" onClick={() => setOpen(!open)} aria-expanded={open}>
        {t.status === "running" ? <Icon name="restart" size={12} className="spin" /> : denied ? <Icon name="shield" size={12} /> : t.status === "error" ? <Icon name="alert" size={12} /> : <Icon name="check" size={12} />}
        <span className="tool-name mono">{displayToolName(t.name)}</span>
        <span className="tool-in">{input}</span>
        {denied ? <span className="tool-out tool-denied" title={t.permission?.reason}>denied{t.permission?.by === "user" ? " by you" : t.permission?.by === "timeout" ? " (no answer)" : t.permission?.by === "interrupt" ? " (stopped)" : ""}</span> : t.result_summary && <span className="tool-out">→ {t.result_summary}</span>}
      </button>
      {steered && (
        // 08b: a direct notebook write is refused and the model is steered to a proposal, so it gets reviewed and cited.
        <div className="tool-note" data-testid="steered-note" role="note">
          <Icon name="shield" size={11} />
          <span>Direct write to <span className="mono">{target ? shortPath(target, root) : "the notebook"}</span> denied
            {steered === "pending" ? <>; Ekara asks for a proposal instead</> : <> → proposed instead{steered === "plan" ? " (as a plan)" : ""}</>}</span>
        </div>
      )}
      {open && <pre className="code-block tool-detail">{JSON.stringify({ input: t.input, status: t.status, result: t.result_summary, ...(t.permission ? { permission: t.permission } : {}) }, null, 2)}</pre>}
    </div>
  );
}

const PERMISSION_STATE: Record<PermissionData["status"], string> = {
  pending: "waiting for you", answering: "sending…", allowed: "allowed once", allowed_session: "allowed for this session", denied: "denied", expired: "expired",
};

/** The record of a permission request in the turn; the question itself is the modal prompt (PermissionPrompt). */
function PermissionRow({ pr, root }: { pr: PermissionData; root?: string }) {
  const tone = pr.status === "denied" ? "s-error" : pr.status === "allowed" || pr.status === "allowed_session" ? "s-ok" : pr.status === "expired" ? "s-never_run" : "s-stale";
  return (
    <div className={`perm-row ps-${pr.status}`} data-testid="permission-row" data-status={pr.status}>
      <Icon name="shield" size={12} />
      <span className="tool-name mono">{displayToolName(pr.tool)}</span>
      <span className="perm-sum">{pr.path ? <span className="mono" title={pr.path}>{shortPath(pr.path, root)}</span> : pr.summary}</span>
      <span className={`pill ${tone}`}>{pr.status === "expired" && pr.by === "timeout" ? "no answer in time" : pr.status === "expired" && pr.by === "interrupt" ? "turn stopped" : PERMISSION_STATE[pr.status]}</span>
    </div>
  );
}

/**
 * v0.8: when a Claude Code turn changed project files (not scratch), the core reviews those edits like a proposal.
 * The edits are already on disk (the Files panel can restore them), so this is a second opinion, not a gate.
 */
function FileReview({ r, root }: { r: NonNullable<TurnData["fileReview"]>; root?: string }) {
  const paths = r.paths ?? [];
  return (
    <div className="file-review" data-testid="file-review">
      <div className="file-review-head">
        <Icon name="file" size={12} />
        <span>{paths.length === 1 ? "1 file" : `${paths.length} files`} changed by this turn</span>
        {paths.length > 0 && <span className="file-review-paths mono">{paths.map((p) => shortPath(p, root)).join(", ")}</span>}
      </div>
      <ReviewBadge review={r} />
    </div>
  );
}

function Footer({ t }: { t: TurnData }) {
  const setContextTurn = useApp((s) => s.setContextTurn);
  const setBottomTab = useApp((s) => s.setBottomTab);
  const u = sumUsage(t.usage);
  const cites = citationSummary(t.citations, t.uncited);
  const label = u.label === "estimated" ? "estimated" : u.label === "none" || u.label === "api_equivalent" || u.label === "not_reported" ? "" : u.label;
  const apiEq = u.apiEquivalentUsd > 0 || u.label === "api_equivalent";
  const billed = u.label !== "api_equivalent" && u.label !== "not_reported";
  return (
    // Two fixed rows (DES-r1-15): [status · citations · tokens · cost | context] then the model.
    <div className="turn-foot" data-testid="turn-footer">
      <span className="foot-main">
        {t.status !== "ok" && t.status !== "streaming" && <span className={`pill ${t.status === "interrupted" ? "s-stale" : "s-error"}`}>{t.status}</span>}
        {cites && <span className={t.uncited.length || t.citations.some((c) => !c.valid) ? "foot-warn" : "foot-ok"}>{cites}</span>}
        {t.usage.length > 0 && (
          <span className="foot-usage num" title={`input ${u.input} · cache read ${u.cache_read} · cache write ${u.cache_write} · output ${u.output}${u.thinking ? ` (thinking ${u.thinking})` : ""}${u.partial ? " · some counts not reported" : ""}`}>
            {formatTokens(u.input)} in · {formatTokens(u.cache_read)} cached · {formatTokens(u.output)} out
            {billed && <> · <span className="foot-cost"><b>{u.label === "unpriced" ? "unpriced" : formatUsd(u.usd)}</b>{label && u.label !== "unpriced" ? ` ${label === "estimated" ? "est." : label}` : ""}</span></>}
            {u.label === "not_reported" && <span className="foot-apieq"> · cost not reported by Claude Code</span>}
            {apiEq && <span className="foot-apieq" data-testid="api-equivalent"> · API-equivalent <b>{formatUsd(u.apiEquivalentUsd)}</b> ({API_EQ_NOTE})</span>}
          </span>
        )}
      </span>
      <button type="button" className="link-btn foot-ctx" onClick={() => { setContextTurn(t.turn_id); setBottomTab("context"); }} title="See exactly what the model received for this turn">context</button>
      {u.models.length > 0 && <span className="foot-model"><span className="tag mono">{u.models.join(", ")}</span></span>}
    </div>
  );
}

/**
 * True when the agent read a cell whose outputs hold images (CV-r2-06, CV-r3-02). Decided from the cell's
 * outputs in the notebook, not from the tool's summary text, which only mentions images when they were sent.
 */
export function readImages(t: TurnData, outputsOf: (cellId: string) => Output[] | undefined): boolean {
  return Object.values(t.tools).some((tc) => {
    if (tc.name !== "cell_read_output") return false;
    const note = (tc as { images_note?: string }).images_note ?? "";
    if (/cannot see images|can't see images/i.test(`${note} ${tc.result_summary ?? ""}`)) return true;
    const id = (tc.input as { cell_id?: string } | undefined)?.cell_id;
    return !!id && (outputsOf(id) ?? []).some((o, i) => !!imageOf(o, i));
  });
}

/** Whether the provider is sent images (rpc.md v0.3: Anthropic always; OpenAI-compatible unless deepseek/ollama or vision: false; mock never). */
export function providerSeesImages(provider: string | undefined, providers: Record<string, { vision?: boolean }> = {}): boolean {
  if (!provider || provider === "mock") return false;
  if (provider === "anthropic") return true;
  return providers[provider]?.vision ?? !(provider === "deepseek" || provider === "ollama");
}

const Turn = memo(function Turn({ t, isLast }: { t: TurnData; isLast: boolean }) {
  // v0.4: the core says per tool call whether the model saw the images it read; older cores: infer it.
  const imageCalls = Object.values(t.tools).filter((tc) => tc.images && tc.images.count > 0);
  const unseen = imageCalls.find((tc) => tc.images!.seen === false);
  const visionOk = useApp((s) => providerSeesImages(t.usage[0] ? t.usage[0].provider : s.settings?.model.split("/")[0], s.settings?.providers));
  const sawImages = useApp((s) => readImages(t, (id) => {
    for (const n of Object.values(s.notebooks)) if (n.outputs[id]) return n.outputs[id];
    return undefined;
  }));
  const proposals = useApp((s) => s.proposals);
  const plans = useApp((s) => s.plans);
  const permissions = useApp((s) => s.permissions);
  const root = useApp((s) => s.hello?.project.root);
  const openDrawer = useApp((s) => s.openDrawer);
  const autoRun = useApp((s) => s.settings?.auto_run_accepted);
  const send = useApp((s) => s.sendMessage);
  const interruptTurn = useApp((s) => s.interruptTurn);
  const finished = t.status !== "streaming";
  // v0.8: the turn ran on the user's own Claude Code (its usage records, or the model picked when it started).
  const viaCc = useApp((s) => (t.usage[0] ? t.usage[0].provider === CC_ID : !finished && s.settings?.model.startsWith(`${CC_ID}/`)));
  // While streaming, show streamed text items in order; when finished, show the final answer (with chips) in place of the text.
  const answerHtml = useMemo(() => (finished && t.answer ? renderAnswer(t.answer, { citations: t.citations, uncited: t.uncited, verified: true }) : ""), [finished, t.answer, t.citations, t.uncited]);
  const hasAccepted = t.items.some((i) => i.type === "proposal" && proposals[i.id]?.status === "accepted" && !proposals[i.id]?.ranOnAccept);
  const onClick = (e: React.MouseEvent) => {
    const chip = (e.target as HTMLElement).closest<HTMLElement>(".ek-cite");
    if (chip?.dataset.run) openDrawer({ kind: "run", run_id: chip.dataset.run });
  };
  let lastTextIdx = -1;
  t.items.forEach((it, i) => { if (it.type === "text") lastTextIdx = i; });
  return (
    <div className="turn" data-testid="turn" data-turn-id={t.turn_id} data-status={t.status}>
      {t.message ? (
        <div className="msg-user">
          <div className="msg-meta"><b>you</b><span aria-hidden>·</span><span>{clockTime(t.startedAt)}</span></div>
          <div className="msg-user-text">{t.message}</div>
          {t.pins.length > 0 && <div className="pins">{t.pins.map((p) => <span key={p} className="pin mono" title="Pinned into the context">@{p}</span>)}</div>}
        </div>
      ) : (
        <div className="msg-cont hint"><Icon name="zap" size={11} /> Continued after accepted cells ran</div>
      )}
      <div className="msg-agent" onClick={onClick}>
        <div className="msg-meta"><b>agent</b>{viaCc && <span className="via-cc" data-testid="via-cc"><Icon name="terminal" size={11} /> via {CC_LABEL}</span>}{!finished && <span className="typing" role="status" aria-label="working"><i /><i /><i /></span>}</div>
        {t.items.map((it, i) => {
          if (it.type === "tool") {
            const tc = t.tools[it.id];
            if (!tc) return null;
            // 08b: a denied notebook write, and what the model did next (a proposal or plan later in the turn).
            const next = deniedNotebookWrite(tc) ? t.items.slice(i + 1).find((x) => x.type === "proposal" || x.type === "plan") : undefined;
            const steered = deniedNotebookWrite(tc) ? (next ? (next.type as "proposal" | "plan") : "pending") : undefined;
            return <ToolRow key={it.id} t={tc} steered={steered} root={root} />;
          }
          if (it.type === "permission") return permissions[it.id] ? <PermissionRow key={it.id} pr={permissions[it.id]} root={root} /> : null;
          if (it.type === "proposal") return proposals[it.id] ? <ProposalView key={it.id} p={proposals[it.id]} variant="card" /> : null;
          if (it.type === "plan") return plans[it.id] ? <PlanView key={it.id} pl={plans[it.id]} variant="card" /> : null;
          if (finished && t.answer) return i === lastTextIdx ? <div key={i} className="prose answer" data-testid="answer" dangerouslySetInnerHTML={{ __html: answerHtml }} /> : null;
          return <div key={i} className="prose answer streaming" dangerouslySetInnerHTML={{ __html: renderMarkdown(it.text) }} />;
        })}
        {finished && t.answer && lastTextIdx === -1 && <div className="prose answer" data-testid="answer" dangerouslySetInnerHTML={{ __html: answerHtml }} />}
        {(imageCalls.length ? !!unseen : sawImages && !visionOk) && (
          <div className="turn-note" data-testid="no-vision" role="note"><Icon name="eye" size={12} /> {unseen?.images?.note ?? "This model can't see images; it got their size and type only."} Pick a vision-capable model in Settings to ask about pictures.</div>
        )}
        {t.fileReview && <FileReview r={t.fileReview} root={root} />}
        {finished && t.error && <div className="turn-error"><Icon name="alert" size={13} /> {t.error}</div>}
        {!finished && (
          <button type="button" className="btn ghost sm stop-btn" onClick={() => void interruptTurn(t.turn_id)}><Icon name="stop" size={9} /> Stop</button>
        )}
        {finished && <Footer t={t} />}
        {finished && isLast && hasAccepted && !autoRun && (
          <button type="button" className="btn sm continue-btn" data-testid="continue" onClick={() => void send("continue")}>
            <Icon name="zap" size={12} /> Continue with the results
          </button>
        )}
      </div>
    </div>
  );
});

/** Debounced agent.estimate for the draft (CX-03 / UC-07). */
const EMPTY: never[] = [];

function useEstimate(draft: string): Estimate | null {
  const call = useApp((s) => s.call);
  const path = useApp((s) => s.activePath);
  const thread = useApp((s) => (s.activePath ? s.activeThread[s.activePath] : undefined));
  const [est, setEst] = useState<Estimate | null>(null);
  useEffect(() => {
    if (!path || !draft.trim()) { setEst(null); return; }
    let live = true;
    const t = setTimeout(() => {
      const pins = extractPins(draft);
      call("agent.estimate", { path, message: draft, pins: pins.length ? pins : undefined, thread_id: thread }).then((r) => live && setEst(r), () => live && setEst(null));
    }, 450);
    return () => { live = false; clearTimeout(t); };
  }, [draft, path, thread, call]);
  return est;
}

function Composer() {
  const draft = useApp((s) => s.composerDraft);
  const setDraft = useApp((s) => s.setComposerDraft);
  const send = useApp((s) => s.sendMessage);
  const nb = useApp((s) => (s.activePath ? s.notebooks[s.activePath] : undefined));
  const streaming = useApp((s) => s.turnOrder.some((id) => s.turns[id].status === "streaming" && s.turns[id].path === s.activePath));
  const settings = useApp((s) => s.settings);
  const ref = useRef<HTMLTextAreaElement>(null);
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const [sending, setSending] = useState(false);
  const estimate = useEstimate(draft);
  const options: MentionOption[] = useMemo(
    () => (mention && nb ? mentionOptions(nb.cells, (id) => (nb.outputs[id]?.length ?? 0) > 0, mention.query) : []),
    [mention, nb],
  );
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = Math.min(180, Math.max(40, el.scrollHeight)) + "px";
  }, [draft]);
  useEffect(() => {
    if (draft && document.activeElement !== ref.current && draft.startsWith("@")) {
      ref.current?.focus();
      ref.current?.setSelectionRange(draft.length, draft.length);
    }
  }, [draft]);
  const pick = (o: MentionOption) => {
    const el = ref.current!;
    const r = insertMention(draft, mention!.start, el.selectionStart, o.value);
    setDraft(r.text);
    setMention(null);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(r.caret, r.caret); });
  };
  const submit = async () => {
    if (!draft.trim() || sending) return;
    setSending(true);
    try {
      await send(draft);
      setDraft("");
    } catch {
      /* toast shown by the store; keep the draft */
    } finally {
      setSending(false);
    }
  };
  const provider = settings?.model.split("/")[0] ?? "";
  // Claude Code needs no key: it uses the CLI's own sign-in (08b). It needs the CLI to be installed and signed in.
  const cc = useApp((s) => s.providers?.find((p) => p.id === CC_ID));
  const ccNotReady = provider === CC_ID && !!cc && !cc.available;
  const needsKey = provider && provider !== "mock" && provider !== "ollama" && provider !== CC_ID && !settings?.providers[provider]?.configured;
  return (
    <div className="composer">
      {mention && options.length > 0 && (
        <div className="mention-pop" role="listbox" aria-label="Mention a cell or output">
          {options.map((o, i) => (
            <button key={o.value} type="button" role="option" aria-selected={i === active} className={`mention-opt${i === active ? " active" : ""}`}
              onMouseDown={(e) => { e.preventDefault(); pick(o); }} onMouseEnter={() => setActive(i)}>
              <span className="mono">{o.label}</span><span className="hint">{o.detail}</span>
            </button>
          ))}
        </div>
      )}
      {needsKey && <div className="composer-warn"><Icon name="alert" size={12} /><span>No key for <b>{provider}</b>. Add one in settings, or pick the mock model.</span></div>}
      {ccNotReady && <div className="composer-warn" data-testid="cc-not-ready"><Icon name="alert" size={12} /><span>{CC_LABEL} isn&rsquo;t ready: {cc?.reason ?? "check Settings"}</span></div>}
      <div className="composer-box">
        <textarea
          ref={ref}
          className="composer-input"
          data-testid="composer"
          rows={1}
          value={draft}
          disabled={!nb}
          placeholder={nb ? "Ask about your data. @ to pin a cell or output." : "Open a notebook to chat"}
          aria-label="Message the agent"
          onChange={(e) => {
            setDraft(e.target.value);
            const m = mentionAt(e.target.value, e.target.selectionStart);
            setMention(m);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (mention && options.length) {
              if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => (a + 1) % options.length); return; }
              if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => (a - 1 + options.length) % options.length); return; }
              if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(options[active]); return; }
              if (e.key === "Escape") { e.preventDefault(); setMention(null); return; }
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); }
          }}
          onBlur={() => setTimeout(() => setMention(null), 100)}
        />
        <button type="button" className="btn primary send-btn" data-testid="send" disabled={!draft.trim() || !nb || sending} onClick={() => void submit()} aria-label="Send">
          <Icon name="send" size={14} />
        </button>
      </div>
      {/* One line (DES-r1-16): key hints while empty; the estimate takes their place once there is text. */}
      <div className="composer-hint hint">
        {streaming ? <span>agent working…</span> : estimate && draft.trim() ? null : <span><kbd>↵</kbd> send · <kbd>⇧</kbd><kbd>↵</kbd> newline · <kbd>@</kbd> pin</span>}
        {estimate && !streaming && draft.trim() !== "" && (
          <span className="estimate num" data-testid="estimate" title={`Pre-send estimate for ${estimate.model}: ${estimate.blocks.map((b) => `${b.label} ${b.tokens}`).join(" · ")}. About 4 characters per token; input of the first request only.`}>
            ≈ {formatTokens(estimate.tokens)} tokens · {estimate.usd === null ? "unpriced" : `${formatUsd(estimate.usd)} est.`}
          </span>
        )}
        <span style={{ flex: 1 }} />
        {settings?.budget.per_turn_usd !== undefined && <span title="Per-turn budget">limit {formatUsd(settings.budget.per_turn_usd)}/turn</span>}
      </div>
    </div>
  );
}

export function ChatPanel() {
  const headModel = useApp((s) => s.settings?.model);
  const ctxRecordsHead = useApp((s) => {
    const th = s.activePath ? s.activeThread[s.activePath] : undefined;
    if (!th) return EMPTY;
    const t = [...s.turnOrder].reverse().map((id) => s.turns[id]).find((x) => x.thread_id === th && x.usage.length);
    return t?.usage ?? EMPTY;
  });

  const path = useApp((s) => s.activePath);
  const turns = useApp((s) => s.turns);
  const order = useApp((s) => s.turnOrder);
  const activeThread = useApp((s) => (s.activePath ? s.activeThread[s.activePath] : undefined));
  const newThread = useApp((s) => s.newThread);
  const setDraft = useApp((s) => s.setComposerDraft);
  const scroller = useRef<HTMLDivElement>(null);
  const threads = useMemo(() => {
    const m = new Map<string, { id: string; title: string; n: number }>();
    for (const id of order) {
      const t = turns[id];
      if (t.path !== path || !t.thread_id) continue;
      const th = m.get(t.thread_id) ?? { id: t.thread_id, title: t.message || "Thread", n: 0 };
      th.n++;
      m.set(t.thread_id, th);
    }
    return [...m.values()];
  }, [order, turns, path]);
  const shown = order.map((id) => turns[id]).filter((t) => t.path === path && activeThread && t.thread_id === activeThread);
  const lastSig = shown.length ? `${shown.length}:${shown[shown.length - 1].items.length}:${shown[shown.length - 1].status}:${JSON.stringify(shown[shown.length - 1].items.at(-1))?.length}` : "";
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 160 || shown.at(-1)?.status === "streaming") el.scrollTop = el.scrollHeight;
  }, [lastSig, shown]);
  // DES-r3-10, DA-r5 M3: when a thread's history first renders (after a reload) or the thread changes, open at
  // its end, so the latest answer is in view; a pending plan card is brought fully into view instead.
  const snapped = useRef("");
  const snapKey = shown.length ? `${path}|${activeThread}` : "";
  useEffect(() => {
    if (!snapKey || snapped.current === snapKey) return;
    snapped.current = snapKey;
    const snap = () => {
      const el = scroller.current;
      if (!el) return;
      el.scrollTop = el.scrollHeight;
      const cards = el.querySelectorAll<HTMLElement>('[data-testid="plan-card"][data-status="pending"]');
      const card = cards[cards.length - 1];
      if (card) {
        const top = card.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
        el.scrollTop = card.offsetHeight > el.clientHeight ? top - 8 : Math.min(el.scrollTop, top + card.offsetHeight - el.clientHeight + 8);
      }
    };
    // Twice: code previews and charts lay out a frame later.
    requestAnimationFrame(() => { snap(); setTimeout(snap, 150); });
  }, [snapKey]);
  return (
    <section className="chat" aria-label="Chat">
      <div className="panel-head">
        <span className="panel-title chat-title"><Icon name="spark" size={13} /> Agent</span>
        {threads.length > 0 ? (
          <MenuButton className="btn ghost sm thread-btn" align="left" menuClassName="wrap thread-menu" testId="thread-picker"
            title={activeThread ? threads.find((t) => t.id === activeThread)?.title : "New thread"}
            label={`${activeThread ? threads.find((t) => t.id === activeThread)?.title ?? "Thread" : "New thread"}: choose thread`}
            items={() => [
              ...threads.map((t) => ({ label: `${t.title} (${t.n} turn${t.n === 1 ? "" : "s"})`, icon: (t.id === activeThread ? "check" : undefined) as IconName | undefined, onSelect: () => useApp.setState((s) => ({ activeThread: { ...s.activeThread, [path!]: t.id } })) })),
              { separator: true, label: "" },
              { label: "New thread", icon: "plus" as IconName, onSelect: newThread },
            ]}>
            <span className="thread-title">{activeThread ? threads.find((t) => t.id === activeThread)?.title : "New thread"}</span>
            <Icon name="chevronDown" size={12} />
          </MenuButton>
        ) : (
          <span className="panel-sub">{path ? `on ${path}` : ""}</span>
        )}
        <span style={{ flex: 1 }} />
        <ContextMeter records={ctxRecordsHead} model={headModel} compact />
        <button type="button" className="icon-btn sm" title="New thread" aria-label="New thread" onClick={newThread} disabled={!activeThread}><Icon name="plus" size={14} /></button>
      </div>
      <div className="chat-scroll" ref={scroller}>
        {shown.length === 0 ? (
          <div className="chat-empty">
            <div className="chat-empty-mark"><Icon name="spark" size={20} /></div>
            <strong>Ask about your data</strong>
            <p>The agent reads the notebook, <b>proposes</b> cells, runs only what you accept, and cites the run behind every number it states.</p>
            {path ? (
              <div className="chat-suggest">
                {["What does this data look like?", "Summarise the monthly churn", "Why did this cell fail?"].map((q) => (
                  <button key={q} type="button" className="btn sm" onClick={() => setDraft(q)}>{q}</button>
                ))}
              </div>
            ) : <p className="hint">Create a notebook to start asking about your data.</p>}
          </div>
        ) : (
          shown.map((t, i) => <Turn key={t.turn_id} t={t} isLast={i === shown.length - 1} />)
        )}
      </div>
      <Composer />
    </section>
  );
}
