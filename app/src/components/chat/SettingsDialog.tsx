import { useState } from "react";
import { useApp, type ThemePref } from "../../store/app";
import { Dialog } from "../common/bits";
import { Icon } from "../common/Icon";
import { MODEL_CHOICES } from "../shell/TitleBar";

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
        <datalist id="ek-models">{MODEL_CHOICES.map((m) => <option key={m.id} value={m.id}>{m.note}</option>)}</datalist>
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
