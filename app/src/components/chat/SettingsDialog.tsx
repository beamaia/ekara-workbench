import { useEffect, useState } from "react";
import { useApp, type ThemePref } from "../../store/app";
import { Dialog } from "../common/bits";
import { Icon } from "../common/Icon";
import { MODEL_CHOICES } from "../shell/TitleBar";
import { CC_DISCLOSURE, CC_LABEL, CC_MODELS, ccAlias, ccModelId, ccState, ccStatus, isClaudeCodeModel } from "../../lib/claudeCode";

/** Inline `code` in core-provided text (the sign-in reason quotes `claude`). */
export function withCode(text: string) {
  return text.split(/(`[^`]+`)/).map((part, i) => (part.startsWith("`") && part.endsWith("`") ? <code key={i}>{part.slice(1, -1)}</code> : part));
}

/**
 * v0.8 (08b): the user's own Claude Code. Ekara shows what the CLI reports and never handles sign-in: there is no
 * login button here on purpose. Choosing it fills the agent model field; Save applies it like any other model.
 */
function ClaudeCodeCard({ model, setModel, localOnly }: { model: string; setModel(m: string): void; localOnly: boolean }) {
  const providers = useApp((s) => s.providers);
  const loading = useApp((s) => s.providersLoading);
  const reload = useApp((s) => s.loadProviders);
  // Detection runs again when Settings opens: the user may have just installed or signed in to the CLI.
  useEffect(() => { void useApp.getState().loadProviders(true); }, []);
  const cc = ccStatus(providers);
  const st = ccState(cc, providers !== null);
  const using = isClaudeCodeModel(model);
  const aliases = cc?.models?.length ? cc.models : CC_MODELS.map((m) => m.alias);
  const usable = !!cc?.available && !localOnly;
  return (
    <div className={`provider-card${using ? " in-use" : ""}`} data-testid="cc-card">
      <div className="provider-head">
        <span className="provider-icon" aria-hidden><Icon name="terminal" size={15} /></span>
        <span className="provider-name">{CC_LABEL}</span>
        <span className={`pill ${st.tone === "ok" ? "s-ok" : st.tone === "warn" ? "s-stale" : "s-never_run"}`} data-testid="cc-status">
          {st.tone === "ok" && <Icon name="check" size={10} />} {st.text}
        </span>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn ghost sm" disabled={loading} onClick={() => void reload(true)} data-testid="cc-recheck" title="Run the detection again (claude --version and its sign-in status)">
          <Icon name="restart" size={11} className={loading ? "spin" : undefined} /> Check again
        </button>
      </div>
      <p className="provider-disclosure" data-testid="cc-disclosure">{CC_DISCLOSURE}</p>
      {cc?.reason && !cc.available && <p className="provider-reason" role="note" data-testid="cc-reason"><Icon name="info" size={12} /> {withCode(cc.reason)}</p>}
      {cc?.available && cc.auth === "unknown" && <p className="provider-reason" role="note" data-testid="cc-auth-unknown"><Icon name="info" size={12} /> {withCode("This Claude Code can't report whether it's signed in. If a turn fails, run `claude` once in a terminal and sign in.")}</p>}
      {providers === null && !loading && <p className="provider-reason" role="note"><Icon name="info" size={12} /> This core doesn&rsquo;t report providers yet (contract v0.8).</p>}
      {(cc?.cli_path || cc?.version) && (
        <dl className="provider-facts">
          {cc.cli_path && <><dt>CLI</dt><dd className="mono" data-testid="cc-path">{cc.cli_path}</dd></>}
          {cc.version && <><dt>Version</dt><dd className="mono">{cc.version}{cc.min_version ? <span className="hint"> · minimum {cc.min_version}</span> : null}</dd></>}
        </dl>
      )}
      <div className="provider-use">
        <span className="hint" id="cc-model-l">Model</span>
        <div className="seg seg-sm" role="radiogroup" aria-labelledby="cc-model-l">
          {aliases.map((a) => {
            const on = using && ccAlias(model) === a;
            return (
              <button key={a} type="button" role="radio" aria-checked={on} className={`seg-btn${on ? " on" : ""}`} disabled={!usable} data-testid={`cc-model-${a}`}
                onClick={() => setModel(ccModelId(a))}>{a}</button>
            );
          })}
        </div>
        <span className="hint">{localOnly ? "Off while Local-only is on." : !cc?.available ? "Available once the CLI is installed and signed in." : using ? "Used for the agent after Save." : "Pick one to use it for the agent."}</span>
      </div>
      <PermissionMode />
    </div>
  );
}

/**
 * v0.8: `claude_code.permission_mode`. "plan" starts Claude Code in its plan mode: it reads and plans, and asks
 * (ExitPlanMode) before changing anything. Applied right away, like the checkboxes above; cores before v0.8 omit it.
 */
function PermissionMode() {
  const cc = useApp((s) => s.settings?.claude_code);
  const update = useApp((s) => s.updateSettings);
  if (!cc) return null;
  const modes = [
    { id: "default", label: "Ask when needed", hint: "Reads and project edits go ahead; notebook edits become proposals; writes outside the project, network and unknown tools ask you." },
    { id: "plan", label: "Plan first", hint: "Claude Code reads and plans, then asks you before it changes anything." },
  ] as const;
  const cur = modes.find((m) => m.id === cc.permission_mode) ?? modes[0];
  return (
    <div className="provider-use">
      <span className="hint" id="cc-mode-l">Permissions</span>
      <div className="seg seg-sm" role="radiogroup" aria-labelledby="cc-mode-l" aria-describedby="cc-mode-hint">
        {modes.map((m) => (
          <button key={m.id} type="button" role="radio" aria-checked={cur.id === m.id} className={`seg-btn${cur.id === m.id ? " on" : ""}`} data-testid={`cc-mode-${m.id}`}
            onClick={() => void update({ claude_code: { ...cc, permission_mode: m.id } })}>{m.label}</button>
        ))}
      </div>
      <span className="hint" id="cc-mode-hint">{cur.hint}</span>
    </div>
  );
}

const KEY_PROVIDERS = [
  { id: "anthropic", label: "Anthropic" },
  { id: "openai", label: "OpenAI" },
  { id: "openrouter", label: "OpenRouter" },
  { id: "deepseek", label: "DeepSeek" },
  { id: "gemini", label: "Gemini (OpenAI endpoint)" },
];

function KeyField({ id, label, configured, vision }: { id: string; label: string; configured: boolean; vision?: boolean }) {
  const setKey = useApp((s) => s.setKey);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="key-row">
      <span className="key-name">{label}{vision && <span className="vision-tag" title="The agent can read image outputs with this provider's vision models">vision</span>}</span>
      {configured ? <span className="pill s-ok"><Icon name="check" size={10} /> configured</span> : <span className="pill s-never_run">not set</span>}
      <input className="input sm" type="password" autoComplete="off" spellCheck={false} placeholder={configured ? "replace key" : "paste key"} aria-label={`${label} API key`}
        value={value} onChange={(e) => setValue(e.target.value)} />
      <button type="button" className="btn sm" disabled={!value.trim() || busy}
        onClick={async () => { setBusy(true); await setKey(id, value.trim()); setValue(""); setBusy(false); }}>Save</button>
    </div>
  );
}

export function SettingsDialog() {
  const settings = useApp((s) => s.settings);
  const update = useApp((s) => s.updateSettings);
  const close = () => useApp.getState().setSettingsOpen(false);
  const theme = useApp((s) => s.theme);
  const setTheme = useApp((s) => s.setTheme);
  const [model, setModel] = useState(settings?.model ?? "");
  const [review, setReview] = useState(settings?.review_model ?? "");
  const [turnBudget, setTurnBudget] = useState(settings?.budget.per_turn_usd?.toString() ?? "");
  const [dayBudget, setDayBudget] = useState(settings?.budget.per_day_usd?.toString() ?? "");
  const [ollamaUrl, setOllamaUrl] = useState(settings?.providers.ollama?.base_url ?? "");
  if (!settings) return null;
  const num = (s: string) => (s.trim() === "" ? undefined : Math.max(0, Number(s)));
  const save = async () => {
    await update({
      model: model.trim() || settings.model,
      review_model: review.trim() || undefined,
      budget: { per_turn_usd: num(turnBudget), per_day_usd: num(dayBudget) },
      ...(ollamaUrl !== (settings.providers.ollama?.base_url ?? "") ? { providers: { ...settings.providers, ollama: { ...settings.providers.ollama, configured: settings.providers.ollama?.configured ?? false, base_url: ollamaUrl || undefined } } } : {}),
    });
    close();
  };
  return (
    <Dialog title="Settings" onClose={close} width={600}
      footer={<><button type="button" className="btn" onClick={close}>Cancel</button><button type="button" className="btn primary" onClick={() => void save()} data-testid="settings-save">Save</button></>}>
      <section className="settings-sec">
        <h3>Model</h3>
        <label className="field">Agent model
          <span className="select-wrap combo"><input className="input mono" list="ek-models" value={model} onChange={(e) => setModel(e.target.value)} aria-describedby="model-hint" /></span>
        </label>
        <datalist id="ek-models">{[...MODEL_CHOICES, ...CC_MODELS.map((m) => ({ id: ccModelId(m.alias), note: `${CC_LABEL}, ${m.note}` }))].map((m) => <option key={m.id} value={m.id}>{m.note}</option>)}</datalist>
        <div className="settings-connect">
          <button type="button" className="btn sm" onClick={() => useApp.getState().setConnectOpen("settings")} data-testid="settings-connect"><Icon name="spark" size={12} /> Change model…</button>
          <span className="hint">Connect Claude Code, an API key or a local model, with a connection test.</span>
        </div>
        <span className="hint" id="model-hint"><code>provider/model</code>, e.g. <code>anthropic/claude-opus-5-5</code>, <code>openrouter/…</code>, <code>ollama/qwen3-coder:14b</code>. <code>mock/ekara-mock</code> works offline.</span>
        <label className="field">Review model (optional, used for cross-model review)
          <span className="select-wrap combo"><input className="input mono" list="ek-models" value={review} onChange={(e) => setReview(e.target.value)} placeholder="none" /></span>
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.local_only} onChange={(e) => void update({ local_only: e.target.checked })} />
          <span><b>Local-only</b><br /><span className="hint">Removes every remote provider, so a remote call is impossible. Only local models (Ollama) and the mock work.</span></span>
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.auto_run_accepted} onChange={(e) => void update({ auto_run_accepted: e.target.checked })} />
          <span><b>Run accepted cells by default</b><br /><span className="hint">Makes “Accept &amp; run” the primary action on proposals: the cells run and the agent continues with the results. When off, “Accept” (add without running) is primary.</span></span>
        </label>
      </section>
      <section className="settings-sec">
        <h3>Your Claude Code</h3>
        <ClaudeCodeCard model={model} setModel={setModel} localOnly={settings.local_only} />
      </section>
      <section className="settings-sec">
        <h3>API keys</h3>
        <span className="hint">Keys are stored outside the project (OS keychain) and never shown again. Fields are write-only.</span>
        {KEY_PROVIDERS.map((p) => <KeyField key={p.id} id={p.id} label={p.label} configured={!!settings.providers[p.id]?.configured} vision={settings.providers[p.id]?.vision} />)}
        <label className="field">Ollama URL
          <input className="input mono sm" value={ollamaUrl} onChange={(e) => setOllamaUrl(e.target.value)} placeholder="http://127.0.0.1:11434" />
        </label>
      </section>
      <section className="settings-sec">
        <h3>Budgets</h3>
        <div className="settings-row">
          <label className="field">Ask before a turn above (USD)
            <input className="input num" type="number" min="0" step="0.05" value={turnBudget} onChange={(e) => setTurnBudget(e.target.value)} placeholder="no limit" />
          </label>
          <label className="field">Daily limit (USD), warn at 80%
            <input className="input num" type="number" min="0" step="0.5" value={dayBudget} onChange={(e) => setDayBudget(e.target.value)} placeholder="no limit" />
          </label>
        </div>
      </section>
      <section className="settings-sec">
        <h3>Appearance</h3>
        <div className="seg" role="radiogroup" aria-label="Theme">
          {(["system", "light", "dark"] as ThemePref[]).map((t) => (
            <button key={t} type="button" role="radio" aria-checked={theme === t} className={`seg-btn${theme === t ? " on" : ""}`} onClick={() => setTheme(t)}>
              <Icon name={t === "dark" ? "moon" : "sun"} size={13} /> {t === "system" ? "Follow system" : t[0].toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
      </section>
    </Dialog>
  );
}
