import { useEffect } from "react";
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
import { Toasts } from "./components/shell/Toasts";
import { useGlobalKeys } from "./components/notebook/keys";
import { Icon } from "./components/common/Icon";
import { ErrorBoundary } from "./components/common/ErrorBoundary";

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
  const [left, setLeft] = usePersistedSize(`ekara.size.left.${key}`, 260);
  const [right, setRight] = usePersistedSize(`ekara.size.right.${key}`, 420);
  const [bottom, setBottom] = usePersistedSize(`ekara.size.bottom.${key}`, 300);
  const leftOpen = useApp((s) => s.leftOpen);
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
      <div className="columns">
        {leftOpen && (
          <>
            <div className="col col-left" style={{ width: left }}>
              <ErrorBoundary label="The files column"><LeftColumn /></ErrorBoundary>
            </div>
            <Splitter size={left} onChange={setLeft} min={180} max={520} label="Resize files column" onReset={() => setLeft(260)} />
          </>
        )}
        <main className="col col-center" aria-label="Notebook">
          <ErrorBoundary label="The notebook"><NotebookPane /></ErrorBoundary>
        </main>
        {rightOpen && <Splitter size={right} onChange={setRight} min={320} max={820} invert label="Resize chat column" onReset={() => setRight(420)} />}
        <div className={`col col-right${rightOpen ? "" : " collapsed"}`} style={{ width: right }}>
          <div className="right-split" hidden={bottomMax}>
            <ErrorBoundary label="The chat"><ChatPanel /></ErrorBoundary>
          </div>
          {bottomOpen && !bottomMax && <Splitter direction="h" size={bottom} onChange={setBottom} min={140} max={720} invert label="Resize bottom panel" onReset={() => setBottom(300)} />}
          <div className={`bottom-panel${bottomOpen ? "" : " collapsed"}${bottomMax ? " max" : ""}`} style={bottomMax ? undefined : { height: bottom }}>
            <ErrorBoundary label="The inspector"><BottomPanel /></ErrorBoundary>
          </div>
        </div>
      </div>
      <Drawers />
      {paletteOpen && <CommandPalette />}
      {settingsOpen && <SettingsDialog />}
      <Toasts />
    </div>
  );
}
