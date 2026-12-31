import { useEffect, useRef, useState } from "react";
import { useOverlay } from "./components/common/overlay";
import { getClient } from "./rpc";
import { applyTheme, useApp } from "./store/app";
import { TitleBar } from "./components/shell/TitleBar";
import { Splitter, usePersistedSize } from "./components/shell/Splitter";
import { Rail, Flyout } from "./components/shell/Rail";
import { NotebookPane } from "./components/notebook/NotebookPane";
import { ChatPanel } from "./components/chat/ChatPanel";
import { BottomPanel } from "./components/bottom/BottomPanel";
import { Drawers } from "./components/shell/Drawers";
import { CommandPalette } from "./components/notebook/CommandPalette";
import { SettingsDialog } from "./components/chat/SettingsDialog";
import { ImportDialog } from "./components/shell/ImportDialog";
import { TemplatePicker } from "./components/notebook/TemplatePicker";
import { PermissionPrompts } from "./components/chat/PermissionPrompt";
import { ConnectModel } from "./components/shell/ConnectModel";
import { Toasts } from "./components/shell/Toasts";
import { useGlobalKeys } from "./components/notebook/keys";
import { Icon } from "./components/common/Icon";
import { ErrorBoundary } from "./components/common/ErrorBoundary";

const FLYOUT_LABEL = { files: "Notebooks and files", outline: "Outline", activity: "Activity", runlog: "Run log", usage: "Usage" } as const;

function useViewportWidth(): number {
  const [w, setW] = useState(() => (typeof window !== "undefined" ? window.innerWidth : 1440));
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return w;
}

export function App() {
  const init = useApp((s) => s.init);
  const boot = useApp((s) => s.boot);
  const theme = useApp((s) => s.theme);
  const hello = useApp((s) => s.hello);
  const bootError = useApp((s) => s.bootError);
  const conn = useApp((s) => s.conn);
  const paletteOpen = useApp((s) => s.paletteOpen);
  const settingsOpen = useApp((s) => s.settingsOpen);
  const connectOpen = useApp((s) => s.connectOpen);
  const bottomOpen = useApp((s) => s.bottomOpen);
  const key = hello?.project.root ?? "default";
  // Defaults follow the window when nothing is persisted (DES-r1-01, DES-r1-02).
  const vw = useViewportWidth();
  const clamp = (lo: number, v: number, hi: number) => Math.round(Math.max(lo, Math.min(hi, v)));
  const leftDefault = clamp(260, vw * 0.2, 300);
  const rightDefault = clamp(340, vw * 0.28, 400);
  const bottomDefault = clamp(180, (typeof window !== "undefined" ? window.innerHeight : 900) * 0.26, 240);
  const [left, setLeft] = usePersistedSize(`ekara.size.left.${key}`, leftDefault);
  const [right, setRight] = usePersistedSize(`ekara.size.right.${key}`, rightDefault);
  const [bottom, setBottom] = usePersistedSize(`ekara.size.bottom.${key}`, bottomDefault);
  const narrow = vw < 1180;
  const importOpen = useApp((s) => s.importOpen);
  const templatePicker = useApp((s) => s.templatePicker);
  const leftOpen = useApp((s) => s.leftOpen);
  const leftView = useApp((s) => s.leftView);
  const leftPinned = useApp((s) => s.leftPinned);
  const openLeft = useApp((s) => s.openLeft);
  // The rail's flyout (Night shift): pinned on a wide window it docks beside the notebook; otherwise it floats.
  // Below 1180 px it is a modal panel with a scrim: focus stays in it (DES-r2-03, CV-rc-01). On a wide window an
  // unpinned flyout floats without a scrim and closes on Escape or a click outside.
  const docked = leftOpen && leftPinned && !narrow;
  const floating = leftOpen && !docked;
  const overlay = narrow && leftOpen;
  const leftRef = useRef<HTMLDivElement>(null);
  const railBtn = () => (typeof document !== "undefined" ? document.querySelector<HTMLElement>(`[data-testid="rail-${useApp.getState().leftView}"]`) : null);
  useOverlay(leftRef, () => openLeft(useApp.getState().leftView), { open: floating, trap: overlay, focus: overlay, restore: railBtn() });
  useEffect(() => {
    if (!floating || overlay) return;
    const down = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (leftRef.current?.contains(t) || t.closest(".rail, .menu, .overlay, .drawer-wrap, .toasts")) return;
      openLeft(useApp.getState().leftView);
    };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [floating, overlay, openLeft]);
  const rightOpen = useApp((s) => s.rightOpen);
  const bottomMax = useApp((s) => s.bottomMax);

  useEffect(() => {
    const client = getClient();
    const off = init(client);
    void boot();
    return off;
  }, [init, boot]);

  useEffect(() => {
    applyTheme(theme);
    if (theme !== "system") return;
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const on = () => applyTheme("system");
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [theme]);

  useGlobalKeys();

  if (!hello) {
    return (
      <div className="boot">
        <div className="boot-card">
          <span className="brand-mark" style={{ width: 36, height: 36, fontSize: 18, borderRadius: 9 }}>E</span>
          {conn === "unauthorized" ? (
            <>
              <strong>This page has no valid access token</strong>
              <span className="hint">Ekara only accepts the link that <code>ekara serve</code> printed (it ends in <code>?token=…</code>). Open that link again, or restart the server for a new one.</span>
            </>
          ) : bootError ? (
            <>
              <strong>Could not reach the Ekara core</strong>
              <span className="hint">{bootError}</span>
              <span className="hint">Start it with <code>ekara serve --project DIR</code> and open the link it prints (it carries the access token).</span>
              <button className="btn" onClick={() => void boot()}><Icon name="restart" size={14} /> Retry</button>
            </>
          ) : (
            <span className="hint">{conn === "reconnecting" ? "Waiting for the Ekara core…" : "Connecting to the Ekara core…"}</span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <TitleBar />
      <div className="shell">
      <Rail />
      <div className={`columns${narrow ? " narrow" : ""}`}>
        {leftOpen && (
          <>
            {/* Below 1180 px the flyout opens over the notebook with a scrim instead of squeezing it. */}
            {narrow && <button type="button" className="left-scrim" aria-label="Close the panel" onClick={() => openLeft(leftView)} />}
            <div className={`col col-left flyout v-${leftView}${docked ? " docked" : " floating"}`} ref={leftRef} style={docked ? { width: left } : undefined}
              {...(narrow ? { role: "dialog", "aria-modal": true, "aria-label": FLYOUT_LABEL[leftView] } : { role: "region", "aria-label": FLYOUT_LABEL[leftView] })}>
              <Flyout narrow={narrow} />
            </div>
            {docked && <Splitter size={left} onChange={setLeft} min={220} max={520} label="Resize side panel" onReset={() => setLeft(leftDefault)} />}
          </>
        )}
        <main className="col col-center" aria-label="Notebook" inert={overlay || undefined}>
          <ErrorBoundary label="The notebook"><NotebookPane /></ErrorBoundary>
        </main>
        {rightOpen && <Splitter size={right} onChange={setRight} min={320} max={820} invert label="Resize chat column" onReset={() => setRight(rightDefault)} />}
        <div className={`col col-right${rightOpen ? "" : " collapsed"}`} style={{ width: right }} inert={overlay || undefined}>
          <div className="right-split" hidden={bottomMax}>
            <ErrorBoundary label="The chat"><ChatPanel /></ErrorBoundary>
          </div>
          {bottomOpen && !bottomMax && <Splitter direction="h" size={bottom} onChange={setBottom} min={140} max={720} invert label="Resize bottom panel" onReset={() => setBottom(bottomDefault)} />}
          <div className={`bottom-panel${bottomOpen ? "" : " collapsed"}${bottomMax ? " max" : ""}`} style={bottomMax ? undefined : { height: bottom }}>
            <ErrorBoundary label="The inspector"><BottomPanel /></ErrorBoundary>
          </div>
        </div>
      </div>
      </div>
      <Drawers />
      {paletteOpen && <CommandPalette />}
      {settingsOpen && <SettingsDialog />}
      {connectOpen && <ConnectModel />}
      {importOpen && <ImportDialog />}
      {templatePicker && <TemplatePicker />}
      {/* v0.8: Claude Code permission requests; last, so it sits on top of any other overlay */}
      <PermissionPrompts />
      <Toasts />
    </div>
  );
}
