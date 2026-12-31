import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "katex/dist/katex.min.css";
import "./theme/fonts.css";
import "./theme/tokens.css";
import "./theme/base.css";
import "./theme/layout.css";
import "./theme/notebook.css";
import "./theme/outputs.css";
import "./theme/chat.css";
import "./theme/panels.css";
import { App } from "./App";
import { installDesktopBridge } from "./lib/desktop";
import { useApp } from "./store/app";

// The desktop app's Settings menu item (desktop/src-tauri/src/lib.rs).
installDesktopBridge(window, { openSettings: () => useApp.getState().setSettingsOpen(true) });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
