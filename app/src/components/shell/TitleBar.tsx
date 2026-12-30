import { useApp, selectToday, resolvedTheme } from "../../store/app";

const systemTheme = () => (typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
import { Icon } from "../common/Icon";
import { MenuButton, type MenuItem } from "../common/bits";
import { formatUsd } from "../../lib/format";
import { isFakeMode } from "../../rpc";

export const MODEL_CHOICES = [
  { id: "mock/ekara-mock", note: "deterministic, offline" },
  { id: "anthropic/claude-opus-5-5", note: "Anthropic" },
  { id: "anthropic/claude-haiku-5-5", note: "Anthropic, fast" },
  { id: "openrouter/google/gemini-4-neon", note: "OpenRouter" },
  { id: "ollama/qwen3-coder:14b", note: "local" },
];

const REMOTE = (provider: string) => provider !== "ollama" && provider !== "mock";

export function TitleBar() {
  const hello = useApp((s) => s.hello);
  const settings = useApp((s) => s.settings);
  const conn = useApp((s) => s.conn);
  const kernel = useApp((s) => (s.activePath ? s.notebooks[s.activePath]?.kernel : undefined));
  const activePath = useApp((s) => s.activePath);
  const kernelLost = useApp((s) => (s.activePath ? !!s.kernelLost[s.activePath] : false));
  const dismissKernelLost = useApp((s) => s.dismissKernelLost);
  const today = useApp(selectToday);
  const theme = useApp((s) => s.theme);
  const setTheme = useApp((s) => s.setTheme);
  const updateSettings = useApp((s) => s.updateSettings);
  const setBottomTab = useApp((s) => s.setBottomTab);
  const setSettingsOpen = useApp((s) => s.setSettingsOpen);
  const setPalette = useApp((s) => s.setPalette);
  const leftOpen = useApp((s) => s.leftOpen);
  const rightOpen = useApp((s) => s.rightOpen);
  const toggleColumn = useApp((s) => s.toggleColumn);
  const resolved = resolvedTheme(theme);
  const dayBudget = settings?.budget.per_day_usd;
  const overBudget = dayBudget ? today >= dayBudget * 0.8 : false;

  const modelItems = (): MenuItem[] => {
    const choices = [...MODEL_CHOICES];
    if (settings && !choices.some((c) => c.id === settings.model)) choices.unshift({ id: settings.model, note: "current" });
    return [
      ...choices.map((c): MenuItem => {
        const provider = c.id.split("/")[0];
        const blocked = !!settings?.local_only && REMOTE(provider);
        const needsKey = provider !== "mock" && provider !== "ollama" && !settings?.providers[provider]?.configured;
        return {
          label: c.id,
          icon: settings?.model === c.id ? "check" : undefined,
          hint: blocked ? "local-only" : needsKey ? "needs key" : c.note,
          disabled: blocked,
          onSelect: () => void updateSettings({ model: c.id }),
        };
      }),
      { separator: true, label: "" },
      { label: "Models and keys…", icon: "gear", onSelect: () => setSettingsOpen(true) },
    ];
  };

  return (
    <header className="titlebar">
      <div className="brand">
        <span className="brand-mark" aria-hidden>E</span>
        <span className="brand-name" data-testid="project-name">{hello?.project.name ?? "Ekara"}</span>
        {hello && <span className="brand-path" title={hello.project.root}>{hello.project.root}</span>}
      </div>
      {isFakeMode() && <span className="fake-badge" title="In-memory fake backend (?fake=1). Nothing is executed.">fake backend</span>}
      <span className="tb-sep" />
      {/* Kernel death has one standing signal: this status (DES-r1-12). After the automatic restart it
          says variables were lost until dismissed, Run all or Restart. */}
      {activePath && (kernelLost && kernel !== "dead" ? (
        <button type="button" className="kernel-status k-lost" data-testid="kernel-status" data-lost
          title="The kernel died and restarted. Variables from before are gone; run the cells you need again (Run all rebuilds state). Click to dismiss."
          onClick={() => dismissKernelLost(activePath)}>
          <span className="kdot" />kernel restarted · variables lost
        </button>
      ) : (
        <span className={`kernel-status k-${kernel ?? "idle"}`} data-testid="kernel-status" title={`Python kernel for ${activePath}`}>
          <span className="kdot" />
          kernel {kernel === "dead" ? "died" : kernel ?? "idle"}
        </span>
      ))}
      {conn !== "open" && (
        <span className={`conn-banner${conn === "closed" || conn === "unauthorized" ? " closed" : ""}`} role="status">
          <Icon name={conn === "closed" || conn === "unauthorized" ? "alert" : "restart"} size={12} className={conn === "closed" || conn === "unauthorized" ? undefined : "spin"} />
          {conn === "connecting" ? "connecting…" : conn === "reconnecting" ? "reconnecting…" : conn === "unauthorized" ? "token rejected" : "disconnected"}
        </span>
      )}
      <span className="tb-spacer" />
      <div className="tb-group">
        <button type="button" className="btn ghost sm" onClick={() => setPalette(true)} title="Command palette">
          <Icon name="search" size={13} /> Commands <span className="kbd">{navigator.platform.includes("Mac") ? "⌘" : "Ctrl"} K</span>
        </button>
        {settings?.local_only && (
          <span className="pill s-ok" title="Local-only: remote providers are removed, so no remote call is possible"><Icon name="lock" size={11} /> local-only</span>
        )}
        <MenuButton items={modelItems} className="btn model-btn" title="Model for the agent" align="right" label={`${settings?.model ?? "model"}: agent model`}>
          <Icon name="spark" size={13} />
          <span className="model-name" data-testid="model-name">{settings?.model ?? "…"}</span>
          <Icon name="chevronDown" size={12} />
        </MenuButton>
        <button type="button" className="spend" onClick={() => setBottomTab("usage")} title={`Model spend today in this project${dayBudget ? ` (budget ${formatUsd(dayBudget)}/day)` : ""}. Click for details.`} data-testid="today-spend">
          <strong style={overBudget ? { color: "var(--ek-stale)" } : undefined}>{formatUsd(today)}</strong> today
        </button>
        <span className="tb-sep" />
        <button type="button" className={`icon-btn${leftOpen ? "" : " off"}`} title={leftOpen ? "Hide notebooks and files" : "Show notebooks and files"} aria-pressed={leftOpen} aria-label="Toggle files column" onClick={() => toggleColumn("left")}><Icon name="sidebar" /></button>
        <button type="button" className={`icon-btn${rightOpen ? "" : " off"}`} title={rightOpen ? "Hide chat and inspector" : "Show chat and inspector"} aria-pressed={rightOpen} aria-label="Toggle chat column" onClick={() => toggleColumn("right")}><Icon name="panel" /></button>
        <div className="theme-seg" role="radiogroup" aria-label="Theme" data-testid="theme-toggle" data-resolved={resolved}>
          {(["system", "light", "dark"] as const).map((t) => (
            <button key={t} type="button" role="radio" aria-checked={theme === t} className={`theme-btn${theme === t ? " on" : ""}`} data-testid={`theme-${t}`}
              title={t === "system" ? `Follow the system (now ${systemTheme()})` : `${t[0].toUpperCase()}${t.slice(1)} theme`} aria-label={t === "system" ? "Follow system theme" : `${t} theme`}
              onClick={() => setTheme(t)}>
              <Icon name={t === "system" ? "monitor" : t === "light" ? "sun" : "moon"} size={13} />
            </button>
          ))}
        </div>
        <button type="button" className="icon-btn" title="Settings" aria-label="Settings" onClick={() => setSettingsOpen(true)} data-testid="open-settings">
          <Icon name="gear" />
        </button>
      </div>
    </header>
  );
}
