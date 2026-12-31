// A project window before the Ekara UI loads (runtime setup, core start-up) and when its core failed.
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);
let logPath = "";

let errorKind = "core";
$("restart").addEventListener("click", () => {
  if (errorKind === "runtime") { showBusy("Preparing the Python environment…", ""); invoke("repair_runtime"); }
  else { showBusy("Restarting the Ekara core…", ""); invoke("restart_core"); }
});
$("repair").addEventListener("click", () => { showBusy("Rebuilding the Python environment…", ""); invoke("repair_runtime"); });
$("show-log").addEventListener("click", () => logPath && invoke("reveal_log", { path: logPath }));
$("close").addEventListener("click", () => invoke("close_window"));

function showBusy(text, detail) {
  $("busy").hidden = false;
  $("error").hidden = true;
  $("busy-text").textContent = text;
  $("busy-detail").textContent = detail;
}

function render(v) {
  if (!v) return;
  document.title = `${v.name} — Ekara`;
  $("title").textContent = v.name;
  $("path").textContent = v.path;
  if (v.phase === "runtime") {
    const r = v.runtime;
    if (r.state === "installing") showBusy(`First-time setup ${r.step}/${r.total}: ${r.title}…`, r.detail || "This takes a minute or two, once.");
    else showBusy("Preparing the Python environment…", "");
  } else if (v.phase === "starting") {
    showBusy("Starting the Ekara core…", "");
  } else if (v.phase === "ready") {
    showBusy("Loading…", "");
  } else if (v.phase === "error") {
    $("busy").hidden = true;
    $("error").hidden = false;
    $("error-message").textContent = v.message;
    $("error-detail").textContent = v.detail || "(the log is empty)";
    $("error-detail").scrollTop = $("error-detail").scrollHeight;
    $("error-log").textContent = v.log_path;
    logPath = v.log_path;
    errorKind = v.kind;
    // A core that will not start may have a damaged environment: offer a rebuild too.
    $("repair").hidden = v.kind === "runtime";
    $("restart").textContent = v.kind === "runtime" ? "Try again" : "Restart";
    $("restart").focus();
  }
}

let last = null;
listen("project-status", (e) => { last = e.payload; render(last); });
listen("runtime-status", (e) => { if (last && last.phase === "runtime") { last.runtime = e.payload; render(last); } });
invoke("project_status").then((v) => { last = v; render(v); });
