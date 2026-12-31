// The welcome window: open a folder, a recent project, or create a project folder.
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const mac = navigator.platform.toUpperCase().includes("MAC");
const $ = (id) => document.getElementById(id);

$("kbd-open").textContent = mac ? "⌘O" : "Ctrl+O";
$("kbd-new").textContent = mac ? "⇧⌘N" : "Ctrl+Shift+N";
$("open-folder").addEventListener("click", () => invoke("open_folder_dialog"));
$("new-project").addEventListener("click", () => invoke("new_project_dialog"));
$("runtime-repair").addEventListener("click", () => invoke("repair_runtime"));

function renderRecent(list) {
  const ul = $("recent");
  ul.replaceChildren();
  $("recent-empty").hidden = list.length > 0;
  list.forEach((p, i) => {
    const li = document.createElement("li");
    li.className = "recent-item" + (p.exists ? "" : " missing");
    li.tabIndex = 0;
    li.dataset.path = p.path;
    li.title = p.exists ? p.path : `${p.path} (not found)`;
    const text = document.createElement("div");
    text.style.minWidth = "0";
    const name = document.createElement("div");
    name.className = "recent-name";
    name.textContent = p.name;
    const path = document.createElement("div");
    path.className = "recent-path mono faint";
    path.textContent = p.exists ? p.parent : `${p.parent} · not found`;
    text.append(name, path);
    const x = document.createElement("button");
    x.className = "recent-x";
    x.title = "Remove from recent projects";
    x.setAttribute("aria-label", `Remove ${p.name} from recent projects`);
    x.textContent = "×";
    x.addEventListener("click", (e) => { e.stopPropagation(); invoke("remove_recent", { path: p.path }); });
    li.append(text, x);
    const open = () => { if (p.exists) invoke("open_recent", { path: p.path }).catch((err) => alert(err)); };
    li.addEventListener("click", open);
    li.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); open(); }
      else if (e.key === "ArrowDown") { e.preventDefault(); li.nextElementSibling?.focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); li.previousElementSibling?.focus(); }
      else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); invoke("remove_recent", { path: p.path }); }
    });
    ul.append(li);
    if (i === 0) li.focus();
  });
}

function renderRuntime(s) {
  const dot = $("runtime-dot"), title = $("runtime-title"), detail = $("runtime-detail"), bar = $("runtime-bar");
  $("runtime-actions").hidden = s.state !== "failed";
  bar.hidden = !(s.state === "installing" || s.state === "checking");
  dot.className = "dot " + ({ ready: "ok", failed: "err" }[s.state] ?? "busy");
  detail.title = "";
  if (s.state === "checking") { title.textContent = "Checking the Python environment…"; detail.textContent = ""; }
  else if (s.state === "installing") {
    title.textContent = `First-time setup ${s.step}/${s.total}: ${s.title}…`;
    detail.textContent = s.detail || "This takes a minute or two, once.";
    detail.title = s.detail;
  } else if (s.state === "ready") {
    title.textContent = s.managed ? "Python environment ready" : "Using a development Python";
    detail.textContent = `Python ${s.python_version} · ekara-core ${s.ekara_version}`;
    detail.title = s.python;
  } else if (s.state === "failed") {
    title.textContent = "Python environment setup failed";
    detail.textContent = s.message;
    detail.title = `${s.message}\nLog: ${s.log_path}`;
  }
}

invoke("welcome_state").then((st) => {
  $("version").textContent = `v${st.version}`;
  $("log-dir").textContent = `logs: ${st.log_dir}`;
  renderRecent(st.recent);
  renderRuntime(st.runtime);
});
listen("runtime-status", (e) => renderRuntime(e.payload));
listen("recent-changed", (e) => renderRecent(e.payload));
