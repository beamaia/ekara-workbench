/*
 * "Connect a model" (contract v0.8.1). One calm screen with a card per way to run the agent: the user's own Claude
 * Code, the Claude API, other API providers, a local Ollama, or the demo agent. Each card says what it needs, what
 * it costs and where it stands, and has one primary action. A key is tested with one real 1-token call
 * (providers.test) before the agent uses it; the result is a plain ✓ or the provider's error in plain words.
 * After success, an optional step picks a reviewer from another model family (TR-10).
 *
 * Keys are write-only: the field is cleared once the key is stored and is never filled from the core.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useApp, errorText } from "../../store/app";
import type { ConnectionTest } from "../../rpc/types";
import { containEvents, useOverlay } from "../common/overlay";
import { Icon, type IconName } from "../common/Icon";
import { withCode } from "../chat/SettingsDialog";
import { CC_DISCLOSURE, CC_ID, CC_LABEL, ccState, ccStatus } from "../../lib/claudeCode";
import { API_PROVIDERS, ERROR_WORDS, OLLAMA_INSTALL_URL, ccDetected, familyOf, formatSize, reviewerOptions, type ApiProvider } from "../../lib/connect";

type Target = "agent" | "reviewer";
type Done = (model: string, test: ConnectionTest) => Promise<void>;

/** The outcome of a test, in words: ✓ with the latency, or what went wrong, what to do, and the provider's text. */
function TestResult({ r, id }: { r: ConnectionTest; id: string }) {
  if (r.ok)
    return <p className="cx-ok" role="status" data-testid={`connect-ok-${id}`}><Icon name="check" size={13} /> Connected to <span className="mono">{r.model}</span>{r.latency_ms > 0 ? <span className="hint"> · answered in {r.latency_ms} ms</span> : null}</p>;
  const e = r.error ?? { kind: "other" as const, message: "unknown error" };
  const w = ERROR_WORDS[e.kind] ?? ERROR_WORDS.other;
  return (
    <div className="cx-err" role="alert" data-testid={`connect-error-${id}`} data-kind={e.kind}>
      <b><Icon name="alert" size={13} /> {w.title}</b>
      <span>{w.fix}</span>
      <span className="cx-said"><span className="hint">{id === "claude-code" ? "Claude Code said:" : "The provider said:"}</span> <span className="mono">{withCode(e.message)}</span></span>
    </div>
  );
}

function Card({ id, icon, title, tag, status, needs, cost, children, featured }: {
  id: string; icon: IconName; title: string; tag?: ReactNode; status?: ReactNode; needs: ReactNode; cost: ReactNode; children: ReactNode; featured?: boolean;
}) {
  return (
    <section className={`cx-card${featured ? " featured" : ""}`} data-testid={`connect-card-${id}`} aria-labelledby={`cx-${id}-t`}>
      <div className="cx-head">
        <span className="cx-icon" aria-hidden><Icon name={icon} size={16} /></span>
        <h3 id={`cx-${id}-t`}>{title}</h3>
        {tag}
        <span style={{ flex: 1 }} />
        {status}
      </div>
      <dl className="cx-facts">
        <dt>Needs</dt><dd>{needs}</dd>
        <dt>Costs</dt><dd>{cost}</dd>
      </dl>
      {children}
    </section>
  );
}

function Pill({ tone, children, testId }: { tone: "ok" | "warn" | "off" | "error"; children: ReactNode; testId?: string }) {
  const cls = tone === "ok" ? "s-ok" : tone === "warn" ? "s-stale" : tone === "error" ? "s-error" : "s-never_run";
  return <span className={`pill ${cls}`} data-testid={testId}>{tone === "ok" && <Icon name="check" size={10} />} {children}</span>;
}

/** Paste a key, store it, test it; on ✓ the caller uses the model. Also re-tests a key that is already saved. */
function KeyConnect({ p, onDone, compact }: { p: ApiProvider; onDone: Done; compact?: boolean }) {
  const call = useApp((s) => s.call);
  const configured = useApp((s) => !!s.settings?.providers[p.id]?.configured);
  const [key, setKey] = useState("");
  const [model, setModel] = useState(p.model);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ConnectionTest | null>(null);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy || (!key.trim() && !configured)) return;
    setBusy(true);
    setResult(null);
    try {
      if (key.trim()) {
        await call("agent.set_key", { provider: p.id, key: key.trim() });
        setKey(""); // write-only: never kept or shown again
        useApp.setState((s) => (s.settings ? { settings: { ...s.settings, providers: { ...s.settings.providers, [p.id]: { ...s.settings.providers[p.id], configured: true } } } } : {}));
      }
      const r = await call("providers.test", { provider: p.id, model: model.trim() || undefined });
      setResult(r);
      if (r.ok) await onDone(`${p.id}/${r.model}`, r);
    } catch (err) {
      setResult({ ok: false, model: model.trim(), latency_ms: 0, error: { kind: "other", message: errorText(err) } });
    } finally {
      setBusy(false);
    }
  };
  const label = key.trim() ? "Save and test" : configured ? "Test and use" : "Save and test";
  return (
    <form className={`cx-form${compact ? " compact" : ""}`} onSubmit={(e) => void submit(e)} data-testid={`connect-form-${p.id}`}>
      <div className="cx-fields">
        <label className="field">API key
          <input className="input mono" type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)}
            placeholder={configured ? "saved (hidden) · paste to replace" : p.keyHint} data-testid={`connect-key-${p.id}`} />
        </label>
        <label className="field cx-model">Model
          <input className="input mono" value={model} onChange={(e) => setModel(e.target.value)} spellCheck={false} data-testid={`connect-model-${p.id}`} />
        </label>
      </div>
      <div className="cx-actions">
        <a className="cx-link" href={p.keyUrl} target="_blank" rel="noreferrer noopener">Get a key from {p.keyPlace} <Icon name="external" size={11} /></a>
        <span style={{ flex: 1 }} />
        <button type="submit" className="btn primary" disabled={busy || (!key.trim() && !configured)} data-testid={`connect-test-${p.id}`}>
          {busy ? <><Icon name="restart" size={12} className="spin" /> Testing…</> : label}
        </button>
      </div>
      {result && <TestResult r={result} id={p.id} />}
    </form>
  );
}

function keyStatus(configured: boolean) {
  return configured ? <Pill tone="ok">key saved</Pill> : <Pill tone="off">no key</Pill>;
}

function ClaudeCodeCard({ onDone }: { onDone: Done }) {
  const providers = useApp((s) => s.providers);
  const loading = useApp((s) => s.providersLoading);
  const reload = useApp((s) => s.loadProviders);
  const localOnly = useApp((s) => !!s.settings?.local_only);
  const call = useApp((s) => s.call);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ConnectionTest | null>(null);
  const cc = ccStatus(providers);
  const st = ccState(cc, providers !== null);
  const use = async () => {
    setBusy(true);
    try {
      const r = await call("providers.test", { provider: CC_ID });
      setResult(r);
      if (r.ok) await onDone(`${CC_ID}/default`, r);
    } catch (err) {
      setResult({ ok: false, model: "default", latency_ms: 0, error: { kind: "other", message: errorText(err) } });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card id="claude-code" icon="terminal" title={CC_LABEL} featured={!!cc?.available}
      status={<Pill tone={st.tone} testId="connect-status-claude-code">{st.text}</Pill>}
      needs="Claude Code 2.0 or newer on this computer, signed in to your Claude account"
      cost="Your Claude plan. Ekara bills nothing; Usage shows the API-equivalent figure">
      <p className="provider-disclosure" data-testid="connect-cc-disclosure">{CC_DISCLOSURE}</p>
      {cc?.reason && !cc.available && <p className="provider-reason" role="note" data-testid="connect-cc-reason"><Icon name="info" size={12} /> {withCode(cc.reason)}</p>}
      {localOnly && <p className="provider-reason" role="note"><Icon name="info" size={12} /> Off while Local-only is on.</p>}
      <div className="cx-actions">
        <button type="button" className="btn ghost sm" disabled={loading} onClick={() => void reload(true)} data-testid="connect-cc-recheck">
          <Icon name="restart" size={11} className={loading ? "spin" : undefined} /> Check again
        </button>
        <span className="hint">Pick opus or sonnet later in the model menu.</span>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn primary" disabled={busy || !cc?.available || localOnly} onClick={() => void use()} data-testid="connect-cc-use">
          {busy ? <Icon name="restart" size={12} className="spin" /> : <Icon name="terminal" size={12} />} Use Claude Code
        </button>
      </div>
      {result && !result.ok && <TestResult r={result} id="claude-code" />}
    </Card>
  );
}

function OllamaCard({ onDone }: { onDone: Done }) {
  const ollama = useApp((s) => s.ollama);
  const loading = useApp((s) => s.ollamaLoading);
  const load = useApp((s) => s.loadOllama);
  const call = useApp((s) => s.call);
  const [pick, setPick] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ConnectionTest | null>(null);
  useEffect(() => { void useApp.getState().loadOllama(); }, []);
  const models = ollama?.running ? ollama.models : [];
  const chosen = pick && models.some((m) => m.name === pick) ? pick : models[0]?.name;
  const use = async () => {
    if (!chosen) return;
    setBusy(true);
    setResult(null);
    try {
      const r = await call("providers.test", { provider: "ollama", model: chosen });
      setResult(r);
      if (r.ok) await onDone(`ollama/${r.model}`, r);
    } catch (err) {
      setResult({ ok: false, model: chosen, latency_ms: 0, error: { kind: "other", message: errorText(err) } });
    } finally {
      setBusy(false);
    }
  };
  const status = loading && !ollama ? <Pill tone="off">checking…</Pill>
    : ollama?.running ? <Pill tone={models.length ? "ok" : "warn"} testId="connect-status-ollama">{models.length ? `running · ${models.length} model${models.length === 1 ? "" : "s"}` : "running · no models"}</Pill>
    : <Pill tone="off" testId="connect-status-ollama">not running</Pill>;
  return (
    <Card id="ollama" icon="monitor" title="Local model (Ollama)" tag={<span className="cx-tag" data-testid="connect-ollama-tag">free · private · weaker</span>} status={status}
      needs={<>Ollama running on this computer with a model pulled. A 14B model wants about 10 GB of memory</>}
      cost="Free. It runs on your CPU or GPU: slower than hosted models, and weaker at long agent tasks">
      {ollama?.running && models.length > 0 ? (
        <div className="cx-models" role="radiogroup" aria-label="Installed Ollama models">
          {models.map((m) => (
            <label key={m.name} className={`cx-model-opt${chosen === m.name ? " on" : ""}`} data-testid="ollama-model">
              <input type="radio" name="cx-ollama" checked={chosen === m.name} onChange={() => setPick(m.name)} />
              <span className="mono">{m.name}</span>
              <span className="hint">{[m.parameter_size, formatSize(m.size)].filter(Boolean).join(" · ")}</span>
            </label>
          ))}
        </div>
      ) : (
        <p className="provider-reason" role="note" data-testid="connect-ollama-reason"><Icon name="info" size={12} />
          <span>{ollama?.reason ? withCode(ollama.reason) : loading ? "Looking for Ollama on this computer…" : "This core can't look for Ollama."}{ollama && !ollama.running && <> Install it, start it, then check again.</>}</span>
        </p>
      )}
      <div className="cx-actions">
        <button type="button" className="btn ghost sm" disabled={loading} onClick={() => void load()} data-testid="connect-ollama-recheck">
          <Icon name="restart" size={11} className={loading ? "spin" : undefined} /> Check again
        </button>
        {!ollama?.running && <a className="cx-link" href={OLLAMA_INSTALL_URL} target="_blank" rel="noreferrer noopener" data-testid="connect-ollama-install">Install Ollama <Icon name="external" size={11} /></a>}
        <span style={{ flex: 1 }} />
        <button type="button" className="btn primary" disabled={busy || !chosen} onClick={() => void use()} data-testid="connect-ollama-use">
          {busy ? <><Icon name="restart" size={12} className="spin" /> Testing…</> : chosen ? <>Use {chosen}</> : "Use a local model"}
        </button>
      </div>
      {result && <TestResult r={result} id="ollama" />}
    </Card>
  );
}

function OtherProviders({ onDone, exclude }: { onDone: Done; exclude?: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const settings = useApp((s) => s.settings);
  const others = API_PROVIDERS.slice(1).filter((p) => p.id !== exclude);
  return (
    <section className="cx-card" data-testid="connect-card-others" aria-labelledby="cx-others-t">
      <div className="cx-head">
        <span className="cx-icon" aria-hidden><Icon name="layers" size={16} /></span>
        <h3 id="cx-others-t">Other providers</h3>
        <span className="hint">Same flow: paste a key, test it, use it.</span>
      </div>
      <ul className="cx-list">
        {others.map((p) => {
          const on = open === p.id;
          return (
            <li key={p.id} className={on ? "open" : ""}>
              <button type="button" className="cx-row" aria-expanded={on} aria-controls={`cx-${p.id}-body`} onClick={() => setOpen(on ? null : p.id)} data-testid={`connect-other-${p.id}`}>
                <Icon name={on ? "minus" : "plus"} size={12} />
                <span className="cx-row-name">{p.label}</span>
                <span className="cx-row-cost hint">{p.cost}</span>
                {keyStatus(!!settings?.providers[p.id]?.configured)}
              </button>
              {on && <div id={`cx-${p.id}-body`} className="cx-row-body"><KeyConnect p={p} onDone={onDone} compact /></div>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ReviewerStep({ agent, test, onAdd, onClose }: { agent: string; test: ConnectionTest; onAdd(): void; onClose(): void }) {
  const settings = useApp((s) => s.settings);
  const ollama = useApp((s) => s.ollama);
  const update = useApp((s) => s.updateSettings);
  const call = useApp((s) => s.call);
  const toast = useApp((s) => s.toast);
  const options = reviewerOptions(agent, settings, ollama);
  const independent = options.filter((o) => o.family !== "mock");
  const [pick, setPick] = useState(options[0].model);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ConnectionTest | null>(null);
  const use = async () => {
    setBusy(true);
    setResult(null);
    try {
      const [provider, ...rest] = pick.split("/");
      const r = await call("providers.test", { provider, model: rest.join("/") });
      if (!r.ok) { setResult(r); return; }
      await update({ review_model: `${provider}/${r.model}` });
      toast(`Agent: ${agent} · reviewer: ${provider}/${r.model}`, "ok");
      onClose();
    } catch (err) {
      setResult({ ok: false, model: pick, latency_ms: 0, error: { kind: "other", message: errorText(err) } });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="cx-step" data-testid="reviewer-step">
      <p className="cx-done" role="status"><Icon name="check" size={14} /> The agent now uses <span className="mono">{agent}</span>{test.latency_ms > 0 ? <span className="hint"> · answered in {test.latency_ms} ms</span> : null}</p>
      <section className="cx-card" aria-labelledby="cx-rev-t">
        <div className="cx-head">
          <span className="cx-icon" aria-hidden><Icon name="eye" size={16} /></span>
          <h3 id="cx-rev-t">Also pick a reviewer model <span className="hint">(optional)</span></h3>
        </div>
        <p className="cx-p">A second model reviews every proposal for silent changes, leakage and bugs before you accept it. It is only <b>independent</b> when it comes from a different model family than the agent ({familyOf(agent)}).</p>
        <div className="cx-models" role="radiogroup" aria-label="Reviewer model">
          {options.map((o, i) => (
            <label key={o.model} className={`cx-model-opt${pick === o.model ? " on" : ""}`} data-testid="reviewer-option" data-model={o.model}>
              <input type="radio" name="cx-reviewer" checked={pick === o.model} onChange={() => setPick(o.model)} />
              <span>{o.label}</span><span className="mono hint">{o.model}</span>
              <span className="hint">{o.family === "mock" ? o.note : `${o.family} · ${o.note}`}</span>
              {i === 0 && o.family !== "mock" && <span className="cx-tag" data-testid="reviewer-recommended">recommended</span>}
            </label>
          ))}
        </div>
        {independent.length === 0 && (
          <p className="provider-reason" role="note" data-testid="reviewer-none"><Icon name="info" size={12} />
            <span>No model from another family is connected yet. Add a key for one (Gemini, OpenAI, DeepSeek…) or run a local Ollama model for an independent review. The demo reviewer only runs fixed checks.</span>
          </p>
        )}
        <div className="cx-actions">
          <button type="button" className="btn ghost sm" onClick={onAdd} data-testid="reviewer-add"><Icon name="plus" size={11} /> Connect another provider</button>
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose} data-testid="reviewer-skip">Skip</button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void use()} data-testid="reviewer-use">
            {busy ? <><Icon name="restart" size={12} className="spin" /> Testing…</> : "Use as reviewer"}
          </button>
        </div>
        {result && <TestResult r={result} id="reviewer" />}
      </section>
    </div>
  );
}

export function ConnectModel() {
  const why = useApp((s) => s.connectOpen);
  const setOpen = useApp((s) => s.setConnectOpen);
  const update = useApp((s) => s.updateSettings);
  const providers = useApp((s) => s.providers);
  const settings = useApp((s) => s.settings);
  const ref = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<Target>("agent");
  const [done, setDone] = useState<{ model: string; test: ConnectionTest } | null>(null);
  const close = () => setOpen(null);
  useOverlay(ref, close, { initial: ".cx-card .btn.primary:not(:disabled), .cx-card input" });
  useEffect(() => { void useApp.getState().loadProviders(true); }, []);
  const onDone: Done = async (model, test) => {
    if (target === "reviewer") {
      await update({ review_model: model });
      useApp.getState().toast(`Reviewer: ${model}`, "ok");
      close();
      return;
    }
    await update({ model });
    setDone({ model, test });
  };
  // Focus the next step's first control when it changes.
  useEffect(() => {
    const t = setTimeout(() => ref.current?.querySelector<HTMLElement>(done ? '[data-testid="reviewer-use"]' : ".cx-card .btn.primary:not(:disabled), .cx-card input")?.focus(), 0);
    return () => clearTimeout(t);
  }, [done, target]);
  const cc = ccStatus(providers);
  const ccFirst = ccDetected(cc);
  const claudeApi = API_PROVIDERS[0];
  const reviewing = target === "reviewer";
  const onStep = !!done && !reviewing;
  const ccCard = !reviewing && <ClaudeCodeCard onDone={onDone} />;
  const apiCard = (
    <Card id={claudeApi.id} icon="spark" title={claudeApi.label} featured={!ccFirst}
      status={<span data-testid={`connect-status-${claudeApi.id}`}>{keyStatus(!!settings?.providers[claudeApi.id]?.configured)}</span>}
      needs={<>An API key from <a className="cx-link" href={claudeApi.keyUrl} target="_blank" rel="noreferrer noopener">the Claude Console</a></>}
      cost={claudeApi.cost}>
      <KeyConnect p={claudeApi} onDone={onDone} />
    </Card>
  );
  return createPortal(
    <div className="overlay cx-overlay" {...containEvents}>
      <div className="cx" ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="cx-title" aria-describedby="cx-sub" data-testid="connect" data-why={why ?? ""}>
        <header className="cx-top">
          <div>
            <h2 id="cx-title">{reviewing ? "Connect a reviewer model" : done ? "Connected" : "Connect a model"}</h2>
            <p id="cx-sub" className="hint">{reviewing ? "Pick a model from another family so its review is independent." : done ? "One more optional step." : "Ekara's agent needs a model to think with. Pick one way; you can change it any time from the model menu or Settings."}</p>
          </div>
          <span style={{ flex: 1 }} />
          <button type="button" className="icon-btn dialog-close" onClick={close} aria-label="Close" data-testid="connect-close"><Icon name="x" /></button>
        </header>
        <div className="cx-body">
          {onStep ? (
            <ReviewerStep agent={done.model} test={done.test} onClose={close} onAdd={() => setTarget("reviewer")} />
          ) : (
            <>
              {ccFirst && ccCard}
              {apiCard}
              <OtherProviders onDone={onDone} />
              <OllamaCard onDone={onDone} />
              {!ccFirst && ccCard}
              {!reviewing && (
                <div className="cx-demo" data-testid="connect-card-demo">
                  <Icon name="zap" size={13} />
                  <span><b>No key yet?</b> <span className="hint">The demo agent answers from a script: offline, free, and not a real model.</span></span>
                  <span style={{ flex: 1 }} />
                  <button type="button" className="btn ghost sm" data-testid="connect-demo" onClick={() => { void update({ model: "mock/ekara-mock" }); close(); }}>Try the demo agent</button>
                </div>
              )}
            </>
          )}
        </div>
        {!onStep && (
          <footer className="cx-foot">
            <span className="hint"><Icon name="lock" size={11} /> Keys are stored outside the project (OS keychain) and are never shown again.</span>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn" onClick={close} data-testid="connect-later">{why === "first-run" ? "Not now" : "Close"}</button>
          </footer>
        )}
      </div>
    </div>,
    document.body,
  );
}
