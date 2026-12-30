import { useEffect, useState } from "react";
import { getClient } from "./rpc";
import { applyTheme, useApp } from "./store/app";
import { TitleBar } from "./components/shell/TitleBar";
import { Splitter, usePersistedSize } from "./components/shell/Splitter";
import { LeftColumn } from "./components/shell/LeftColumn";
import { NotebookPane } from "./components/notebook/NotebookPane";
import { ChatPanel } from "./components/chat/ChatPanel";
import { BottomPanel } from "./components/bottom/BottomPanel";
import { Drawers } from "./components/shell/Drawers";
import { CommandPalette } from "./components/notebook/CommandPalette";
import { SettingsDialog } from "./components/chat/SettingsDialog";
import { ImportDialog } from "./components/shell/ImportDialog";
import { Toasts } from "./components/shell/Toasts";
import { useGlobalKeys } from "./components/notebook/keys";
import { Icon } from "./components/common/Icon";
import { ErrorBoundary } from "./components/common/ErrorBoundary";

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
  const bottomOpen = useApp((s) => s.bottomOpen);
  const key = hello?.project.root ?? "default";
  // Defaults follow the window when nothing is persisted (DES-r1-01, DES-r1-02).
  const vw = useViewportWidth();
  const clamp = (lo: number, v: number, hi: number) => Math.round(Math.max(lo, Math.min(hi, v)));
  const leftDefault = clamp(200, vw * 0.18, 260);
  const rightDefault = clamp(340, vw * 0.28, 420);
  const bottomDefault = clamp(180, (typeof window !== "undefined" ? window.innerHeight : 900) * 0.26, 240);
  const [left, setLeft] = usePersistedSize(`ekara.size.left.${key}`, leftDefault);
  const [right, setRight] = usePersistedSize(`ekara.size.right.${key}`, rightDefault);
  const [bottom, setBottom] = usePersistedSize(`ekara.size.bottom.${key}`, bottomDefault);
  const narrow = vw < 1180;
  const toggleColumn = useApp((s) => s.toggleColumn);
  const importOpen = useApp((s) => s.importOpen);
  const leftOpen = useApp((s) => s.leftOpen);
  const overlay = narrow && leftOpen;
  useEffect(() => {
    if (!overlay) return;
    const panel = document.querySelector<HTMLElement>(".col-left");
    const toggle = () => document.querySelector<HTMLElement>('[aria-label="Toggle files column"]');
    panel?.querySelector<HTMLElement>("button, input, select, [tabindex]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // A dialog or menu opened from the panel handles its own Escape first.
      if (document.querySelector(".overlay, .menu, .drawer-wrap")) return;
      e.preventDefault();
      toggleColumn("left");
      setTimeout(() => toggle()?.focus(), 0);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overlay, toggleColumn]);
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
      <div className={`columns${narrow ? " narrow" : ""}`}>
        {leftOpen && (
          <>
            {/* Below 1180 px the files column opens over the notebook instead of squeezing it. */}
            {narrow && <button type="button" className="left-scrim" aria-label="Close the files column" onClick={() => toggleColumn("left")} />}
            {/* Overlay mode has its own width (DES-r2-02) and behaves as a modal panel: Escape closes it
                and focus goes back to the title-bar toggle (DES-r2-03). */}
            <div className="col col-left" style={narrow ? undefined : { width: left }}
              {...(narrow ? { role: "dialog", "aria-modal": true, "aria-label": "Notebooks and files" } : {})}>
              <ErrorBoundary label="The files column"><LeftColumn /></ErrorBoundary>
            </div>
            {!narrow && <Splitter size={left} onChange={setLeft} min={180} max={520} label="Resize files column" onReset={() => setLeft(leftDefault)} />}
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
      <Drawers />
      {paletteOpen && <CommandPalette />}
      {settingsOpen && <SettingsDialog />}
      {importOpen && <ImportDialog />}
      <Toasts />
    </div>
  );
}
