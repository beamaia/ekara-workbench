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
import "./theme/connect.css";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
