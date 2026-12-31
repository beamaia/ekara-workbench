import { useEffect, useRef, useState } from "react";
import { useApp, selectToday, resolvedTheme } from "../../store/app";

const systemTheme = () => (typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
import { Icon } from "../common/Icon";
import { MenuButton, type MenuItem } from "../common/bits";
import { formatUsd } from "../../lib/format";
import { isFakeMode } from "../../rpc";
import { CC_LABEL, CC_MODELS, ccAlias, ccModelId, ccState, ccStatus, isClaudeCodeModel } from "../../lib/claudeCode";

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
  const rightOpen = useApp((s) => s.rightOpen);
  const toggleColumn = useApp((s) => s.toggleColumn);
  const resolved = resolvedTheme(theme);
  const dayBudget = settings?.budget.per_day_usd;
  const overBudget = dayBudget ? today >= dayBudget * 0.8 : false;

  const providers = useApp((s) => s.providers);
  const modelItems = (): MenuItem[] => {
    const choices: { id: string; note: string }[] = [...MODEL_CHOICES];
    if (settings && !isClaudeCodeModel(settings.model) && !choices.some((c) => c.id === settings.model)) choices.unshift({ id: settings.model, note: "current" });
    // v0.8 (08b): the user's own Claude Code, with the CLI's default model or the opus / sonnet aliases.
    const cc = ccStatus(providers);
    const st = ccState(cc, providers !== null);
    const ccBlocked = !!settings?.local_only;
    const ccOff = ccBlocked || !cc?.available;
    const aliases = cc?.models?.length ? cc.models.map((alias) => ({ alias, note: alias === "default" ? "the CLI's default model" : "alias" })) : CC_MODELS;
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
      { label: CC_LABEL, heading: true, icon: "terminal", hint: ccBlocked ? "local-only" : st.text, testId: "model-cc-heading" },
      ...aliases.map((c): MenuItem => ({
        label: c.alias,
        indent: true,
        icon: settings?.model === ccModelId(c.alias) ? "check" : undefined,
        hint: c.note,
        disabled: ccOff,
        testId: `model-cc-${c.alias}`,
        onSelect: () => void updateSettings({ model: ccModelId(c.alias) }),
      })),
      ...(ccOff && !ccBlocked ? [{ label: "Set up Claude Code…", icon: "gear", onSelect: () => setSettingsOpen(true), testId: "model-cc-setup" } as MenuItem] : []),
      { separator: true, label: "" },
      { label: "Connect a model…", icon: "spark", hint: "test a key or local model", onSelect: () => useApp.getState().setConnectOpen("menu"), testId: "model-connect" },
      { label: "Models and keys…", icon: "gear", onSelect: () => setSettingsOpen(true) },
    ];
  };

  const isMac = typeof navigator !== "undefined" && navigator.platform.includes("Mac");
  return (
    <header className="titlebar">
      <span className="brand-mark" aria-hidden>e</span>
      <span className="brand-name" data-testid="project-name" title={hello?.project.root}>{hello?.project.name ?? "Ekara"}</span>
      {isFakeMode() && <span className="fake-badge" title="In-memory fake backend (?fake=1). Nothing is executed.">fake backend</span>}
      <NotebookTabs />
      {conn !== "open" && (
        <span className={`conn-banner${conn === "closed" || conn === "unauthorized" ? " closed" : ""}`} role="status">
          <Icon name={conn === "closed" || conn === "unauthorized" ? "alert" : "restart"} size={12} className={conn === "closed" || conn === "unauthorized" ? undefined : "spin"} />
          {conn === "connecting" ? "connecting…" : conn === "reconnecting" ? "reconnecting…" : conn === "unauthorized" ? "token rejected" : "disconnected"}
        </span>
      )}
      {/* ⌘K: search, run, ask: the command palette */}
      <button type="button" className="cmdk" onClick={() => setPalette(true)} title="Command palette: commands, notebooks, run, ask" data-testid="open-palette">
        <Icon name="search" size={13} />
        <span className="cmdk-text">Search, run, ask…</span>
        <span className="kbd">{isMac ? "⌘" : "Ctrl"} K</span>
      </button>
      <div className="tb-status">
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
        {settings?.local_only && (
          <span className="pill s-ok" title="Local-only: remote providers are removed, so no remote call is possible"><Icon name="lock" size={11} /> local-only</span>
        )}
        <MenuButton items={modelItems} className="model-btn" title="Model for the agent" align="right" label={`${settings?.model ?? "model"}: agent model`}>
          {settings && isClaudeCodeModel(settings.model) && <Icon name="terminal" size={12} />}
          <span className="model-name" data-testid="model-name" title={settings && isClaudeCodeModel(settings.model) ? `${CC_LABEL}, ${ccAlias(settings.model)}` : undefined}>{settings?.model ?? "…"}</span>
          <Icon name="chevronDown" size={11} />
        </MenuButton>
        <button type="button" className="spend" onClick={() => setBottomTab("usage")} title={`Model spend today in this project${dayBudget ? ` (budget ${formatUsd(dayBudget)}/day)` : ""}. Click for details.`} data-testid="today-spend">
          <strong className={overBudget ? "over" : undefined}>{formatUsd(today)}</strong><span className="spend-l"> today</span>
        </button>
      </div>
      <div className="theme-seg" role="radiogroup" aria-label="Theme" data-testid="theme-toggle" data-resolved={resolved}>
        {(["system", "light", "dark"] as const).map((t) => (
          <button key={t} type="button" role="radio" aria-checked={theme === t} className={`theme-btn${theme === t ? " on" : ""}`} data-testid={`theme-${t}`}
            title={t === "system" ? `Follow the system (now ${systemTheme()})` : `${t[0].toUpperCase()}${t.slice(1)} theme`} aria-label={t === "system" ? "Follow system theme" : `${t} theme`}
            onClick={() => setTheme(t)}>
            <Icon name={t === "system" ? "monitor" : t === "light" ? "sun" : "moon"} size={12} />
          </button>
        ))}
      </div>
      <button type="button" className={`icon-btn${rightOpen ? "" : " off"}`} title={rightOpen ? "Hide the agent column" : "Show the agent column"} aria-pressed={rightOpen} aria-label="Toggle chat column" onClick={() => toggleColumn("right")}><Icon name="panel" /></button>
    </header>
  );
}

/** One tab per open notebook, the selected one raised; "+" makes a new notebook (Night shift). */
function NotebookTabs() {
  const hello = useApp((s) => s.hello);
  const list = useApp((s) => s.notebookList);
  const active = useApp((s) => s.activePath);
  const tabs = useApp((s) => s.openTabs);
  const addTab = useApp((s) => s.addTab);
  const closeTab = useApp((s) => s.closeTab);
  const open = useApp((s) => s.openNotebook);
  const create = useApp((s) => s.createNotebook);
  const nbs = useApp((s) => s.notebooks);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  // Restore this project's tabs once, then keep the active notebook in the strip.
  useEffect(() => {
    if (!hello) return;
    try {
      const saved = JSON.parse(localStorage.getItem(`ekara.tabs.${hello.project.root}`) ?? "[]") as string[];
      const keep = saved.filter((p) => list.includes(p));
      if (keep.length) useApp.setState((s) => ({ openTabs: [...new Set([...keep, ...s.openTabs])] }));
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hello]);
  useEffect(() => { if (active) addTab(active); }, [active, addTab]);
  const shown = tabs.filter((p) => list.includes(p) || p === active);
  const strip = useRef<HTMLElement>(null);
  // MLE-r5 minor 2: the open notebook's tab is always in view when the strip is too narrow for every tab.
  useEffect(() => { strip.current?.querySelector<HTMLElement>(".nb-tab.on")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [active, shown.length]);
  return (
    <nav className="nb-tabs" aria-label="Open notebooks" ref={strip}>
      {shown.map((p) => {
        const name = p.split("/").pop() ?? p;
        const dead = nbs[p]?.kernel === "dead";
        const busy = nbs[p]?.kernel === "busy";
        return (
          <span key={p} className={`nb-tab${p === active ? " on" : ""}`}>
            <button type="button" aria-current={p === active ? "page" : undefined} className="nb-tab-btn" title={p} data-testid="nb-tab" onClick={() => void open(p)}>
              {busy && <span className="kdot-sm busy" aria-hidden />}{dead && <span className="kdot-sm dead" aria-hidden />}
              <span className="nb-tab-name">{name}</span>{/\.ipynb$/i.test(p) && <span className="nb-tab-ro" title="read-only">ro</span>}
            </button>
            <button type="button" className="nb-tab-x" aria-label={`Close ${name}`} title={`Close ${name}`} onClick={() => closeTab(p)}><Icon name="x" size={11} /></button>
          </span>
        );
      })}
      {adding ? (
        <form className="nb-tab-new" onSubmit={(e) => { e.preventDefault(); void create(name).then(() => { setAdding(false); setName(""); }); }}>
          <input className="input sm" autoFocus placeholder="analysis.py" value={name} onChange={(e) => setName(e.target.value)} aria-label="New notebook path" data-testid="new-notebook-input"
            onKeyDown={(e) => e.key === "Escape" && (setAdding(false), setName(""))} onBlur={() => !name && setAdding(false)} />
        </form>
      ) : (
        <button type="button" className="icon-btn sm nb-tab-add" title="New notebook" aria-label="New notebook" data-testid="new-notebook" onClick={() => setAdding(true)}><Icon name="plus" size={13} /></button>
      )}
    </nav>
  );
}
