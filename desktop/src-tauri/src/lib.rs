//! Ekara desktop: a Tauri shell that runs one Ekara core per project window.
//!
//! - A welcome window opens a folder, a recent project or a new project folder.
//! - Each project gets its own window and its own core (`ekara serve`) on a free 127.0.0.1
//!   port with a fresh token (see `core.rs`). Opening a project that is already open
//!   focuses its window.
//! - The core runs from a managed Python environment that the bundled `uv` creates on first
//!   launch (see `runtime.rs`), so kernels run in a real environment users can `pip install`
//!   into.
//! - Closing a window or quitting stops its core cleanly, kernels included; a core that
//!   crashes shows an error screen with Restart and the log path.

#[macro_use]
pub mod logging;
pub mod core;
pub mod menu;
pub mod paths;
pub mod recent;
pub mod runtime;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::menu::MenuEvent;
use tauri::webview::PageLoadEvent;
use tauri::{
    AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use url::Url;

use crate::core::{CoreProcess, CoreSpec, ExitInfo};
use crate::recent::RecentEntry;
use crate::runtime::RuntimeStatus;

pub const WELCOME: &str = "welcome";
pub const PROJECT_PREFIX: &str = "project-";
const CORE_START_TIMEOUT: Duration = Duration::from_secs(180);
const CORE_STOP_GRACE: Duration = Duration::from_secs(10);

/// Asks the Ekara UI to open its settings dialog (app/src/lib/desktop.ts listens).
const OPEN_SETTINGS_JS: &str =
    "window.dispatchEvent(new CustomEvent('ekara:desktop', { detail: { action: 'open-settings' } }));";

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "phase", rename_all = "kebab-case")]
pub enum Phase {
    /// Waiting for the managed Python environment (first launch, or an update).
    Runtime,
    Starting,
    Ready,
    Error {
        /// "runtime" (the environment could not be set up) or "core" (start failure, crash).
        kind: String,
        message: String,
        detail: String,
        log_path: String,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct ProjectView {
    pub name: String,
    pub path: String,
    #[serde(flatten)]
    pub phase: Phase,
    pub runtime: RuntimeStatus,
}

struct Project {
    path: PathBuf,
    name: String,
    phase: Phase,
    core: Option<Arc<CoreProcess>>,
    generation: u64,
    /// The core's port, read by the navigation guard (0: no core page allowed).
    port: Arc<AtomicU16>,
    /// The window's own start page (project.html), for the error screen.
    home: Option<Url>,
}

struct RuntimeCell {
    status: Mutex<RuntimeStatus>,
    ready: Mutex<Option<Result<runtime::Ready, String>>>,
    cv: Condvar,
    running: AtomicBool,
}

pub struct AppState {
    runtime: RuntimeCell,
    projects: Mutex<HashMap<String, Project>>,
    stoppers: Mutex<Vec<JoinHandle<()>>>,
    recent: Mutex<Vec<RecentEntry>>,
    recent_menu: Mutex<Option<menu::MenuHandles>>,
    quitting: AtomicBool,
    /// Set when the last project window closed, so the welcome window comes back instead of
    /// the app exiting.
    want_welcome: AtomicBool,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// A stable window label per project folder.
pub fn project_label(path: &Path) -> String {
    let digest = Sha256::digest(path.to_string_lossy().as_bytes());
    let hex: String = digest.iter().take(8).map(|b| format!("{b:02x}")).collect();
    format!("{PROJECT_PREFIX}{hex}")
}

fn core_log_path(label: &str, name: &str) -> PathBuf {
    let safe: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(40)
        .collect();
    let hash = &label[PROJECT_PREFIX.len()..PROJECT_PREFIX.len() + 8];
    paths::log_dir().join(format!("core-{safe}-{hash}.log"))
}

fn runtime_log_path() -> PathBuf {
    paths::log_dir().join("runtime-setup.log")
}

// ---- runtime -------------------------------------------------------------------------

fn set_runtime_status(app: &AppHandle, status: RuntimeStatus) {
    let state = app.state::<AppState>();
    *state.runtime.status.lock().unwrap() = status.clone();
    let _ = app.emit("runtime-status", status);
}

/// Prepares the Python environment in the background (once; again after a repair).
fn start_runtime_worker(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.runtime.running.swap(true, Ordering::SeqCst) {
        return;
    }
    *state.runtime.ready.lock().unwrap() = None;
    let app = app.clone();
    thread::spawn(move || {
        set_runtime_status(&app, RuntimeStatus::Checking);
        let result = prepare_runtime(&app);
        let state = app.state::<AppState>();
        match &result {
            Ok(r) => {
                info!(
                    "runtime ready: {} (Python {}, ekara-core {})",
                    r.python.display(),
                    r.python_version,
                    r.ekara_version
                );
                set_runtime_status(
                    &app,
                    RuntimeStatus::Ready {
                        python: r.python.display().to_string(),
                        python_version: r.python_version.clone(),
                        ekara_version: r.ekara_version.clone(),
                        managed: std::env::var_os("EKARA_DESKTOP_PYTHON").is_none(),
                    },
                );
            }
            Err(e) => {
                error!("runtime setup failed: {e}");
                set_runtime_status(
                    &app,
                    RuntimeStatus::Failed {
                        message: e.clone(),
                        log_path: runtime_log_path().display().to_string(),
                    },
                );
            }
        }
        *state.runtime.ready.lock().unwrap() = Some(result);
        state.runtime.running.store(false, Ordering::SeqCst);
        state.runtime.cv.notify_all();
    });
}

fn prepare_runtime(app: &AppHandle) -> Result<runtime::Ready, String> {
    // Developer mode: use an existing interpreter that has ekara-core (e.g. core/.venv).
    if let Some(py) = std::env::var_os("EKARA_DESKTOP_PYTHON").filter(|v| !v.is_empty()) {
        let python = PathBuf::from(py);
        let bin_dir = python.parent().map(Path::to_path_buf).unwrap_or_default();
        return Ok(runtime::Ready {
            python,
            bin_dir,
            python_version: "external".into(),
            ekara_version: "development".into(),
        });
    }
    let resources = app.path().resource_dir().ok();
    let bundled = runtime::locate_bundled(resources.as_deref())?;
    info!(
        "bundled uv {}, wheel {}",
        bundled.uv.display(),
        bundled.wheel.display()
    );
    let app2 = app.clone();
    runtime::ensure(
        &bundled,
        &paths::runtime_dir(),
        &runtime_log_path(),
        &move |s| set_runtime_status(&app2, s),
    )
}

fn wait_runtime(app: &AppHandle) -> Result<runtime::Ready, String> {
    let state = app.state::<AppState>();
    let mut ready = state.runtime.ready.lock().unwrap();
    loop {
        if let Some(r) = ready.as_ref() {
            return r.clone();
        }
        ready = state.runtime.cv.wait(ready).unwrap();
    }
}

// ---- project windows -----------------------------------------------------------------

fn project_view(app: &AppHandle, label: &str) -> Option<ProjectView> {
    let state = app.state::<AppState>();
    let runtime = state.runtime.status.lock().unwrap().clone();
    let projects = state.projects.lock().unwrap();
    let p = projects.get(label)?;
    Some(ProjectView {
        name: p.name.clone(),
        path: p.path.display().to_string(),
        phase: p.phase.clone(),
        runtime,
    })
}

fn set_phase(app: &AppHandle, label: &str, generation: u64, phase: Phase) -> bool {
    {
        let state = app.state::<AppState>();
        let mut projects = state.projects.lock().unwrap();
        match projects.get_mut(label) {
            Some(p) if p.generation == generation => p.phase = phase,
            _ => return false,
        }
    }
    if let Some(view) = project_view(app, label) {
        let _ = app.emit_to(label, "project-status", view);
    }
    true
}

fn is_allowed_local(url: &Url) -> bool {
    matches!(url.scheme(), "tauri" | "asset")
        || (matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost"))
}

fn build_project_window(
    app: &AppHandle,
    label: &str,
    name: &str,
    port: Arc<AtomicU16>,
) -> tauri::Result<WebviewWindow> {
    let opener_app = app.clone();
    let new_window_app = app.clone();
    WebviewWindowBuilder::new(app, label, WebviewUrl::App("project.html".into()))
        .title(format!("{name} — Ekara"))
        .inner_size(1440.0, 900.0)
        .min_inner_size(820.0, 560.0)
        .background_color(tauri::window::Color(10, 11, 14, 255))
        .on_navigation(move |url| {
            let p = port.load(Ordering::SeqCst);
            if is_allowed_local(url) || (p != 0 && core::is_core_url(url, p)) {
                return true;
            }
            // Links to the web open in the browser; the window only ever shows its own core.
            if matches!(url.scheme(), "http" | "https" | "mailto") {
                let _ = opener_app.opener().open_url(url.as_str(), None::<&str>);
            }
            warn!("blocked navigation to {url}");
            false
        })
        .on_new_window(move |url, _features| {
            // "Open in new tab" and links in HTML outputs: the system browser, never a new
            // app window.
            if matches!(url.scheme(), "http" | "https" | "mailto") {
                let _ = new_window_app.opener().open_url(url.as_str(), None::<&str>);
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .on_download(|_webview, event| {
            match event {
                tauri::webview::DownloadEvent::Requested { url, destination } => {
                    let name = download_name(&url, destination);
                    let dir = dirs::download_dir()
                        .or_else(dirs::home_dir)
                        .unwrap_or_else(std::env::temp_dir);
                    *destination = unique_path(&dir, &name);
                    info!("download {url} -> {}", destination.display());
                }
                tauri::webview::DownloadEvent::Finished { url, success, .. } => {
                    info!("download {url} finished (success: {success})");
                }
                _ => {}
            }
            true
        })
        .build()
}

/// A file name for a download: the one the page suggested, else the URL's last segment.
fn download_name(url: &Url, suggested: &Path) -> String {
    let pick = suggested
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .or_else(|| {
            url.path_segments()
                .and_then(|mut s| s.next_back())
                .map(str::to_string)
        })
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "download".into());
    // Never a path: only the last component, without separators.
    pick.replace(['/', '\\'], "_")
}

/// `dir/name`, or `dir/stem (2).ext` and so on if that exists already.
fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let ext = p
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    (2..1000)
        .map(|i| dir.join(format!("{stem} ({i}){ext}")))
        .find(|c| !c.exists())
        .unwrap_or(first)
}

/// Opens `path` (a folder) in its own window, or focuses the window that has it open.
pub fn open_project(app: &AppHandle, path: &Path) -> Result<(), String> {
    let path = path
        .canonicalize()
        .map_err(|e| format!("cannot open {}: {e}", path.display()))?;
    if !path.is_dir() {
        return Err(format!("not a folder: {}", path.display()));
    }
    let label = project_label(&path);
    remember_recent(app, &path);
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    let name = recent::project_name(&path);
    let port = Arc::new(AtomicU16::new(0));
    {
        let state = app.state::<AppState>();
        state.projects.lock().unwrap().insert(
            label.clone(),
            Project {
                path: path.clone(),
                name: name.clone(),
                phase: Phase::Runtime,
                core: None,
                generation: 0,
                port: Arc::clone(&port),
                home: None,
            },
        );
    }
    let window = build_project_window(app, &label, &name, port).map_err(|e| e.to_string())?;
    if let Ok(home) = window.url() {
        if let Some(p) = app
            .state::<AppState>()
            .projects
            .lock()
            .unwrap()
            .get_mut(&label)
        {
            p.home = Some(home);
        }
    }
    info!("opened project {} in window {label}", path.display());
    if let Some(w) = app.get_webview_window(WELCOME) {
        let _ = w.close();
    }
    spawn_core_start(app, &label);
    Ok(())
}

fn spawn_core_start(app: &AppHandle, label: &str) {
    let generation = {
        let state = app.state::<AppState>();
        let mut projects = state.projects.lock().unwrap();
        let Some(p) = projects.get_mut(label) else {
            return;
        };
        p.generation += 1;
        p.generation
    };
    let app = app.clone();
    let label = label.to_string();
    thread::spawn(move || start_core(&app, &label, generation));
}

fn start_core(app: &AppHandle, label: &str, generation: u64) {
    let runtime_ready = matches!(
        *app.state::<AppState>().runtime.status.lock().unwrap(),
        RuntimeStatus::Ready { .. }
    );
    set_phase(
        app,
        label,
        generation,
        if runtime_ready {
            Phase::Starting
        } else {
            Phase::Runtime
        },
    );
    let ready = match wait_runtime(app) {
        Ok(r) => r,
        Err(e) => {
            set_phase(
                app,
                label,
                generation,
                Phase::Error {
                    kind: "runtime".into(),
                    message: "Ekara could not set up its Python environment.".into(),
                    detail: format!("{e}\n\n{}", core::log_tail(&runtime_log_path(), 12)),
                    log_path: runtime_log_path().display().to_string(),
                },
            );
            return;
        }
    };
    if !set_phase(app, label, generation, Phase::Starting) {
        return; // window closed meanwhile
    }
    let (path, name) = {
        let state = app.state::<AppState>();
        let projects = state.projects.lock().unwrap();
        let Some(p) = projects.get(label) else { return };
        (p.path.clone(), p.name.clone())
    };
    let log_path = core_log_path(label, &name);
    let mut env = vec![];
    if let Some(prefix) = ready.bin_dir.parent() {
        // Kernels start from this environment's own "python3" kernelspec, not from one a
        // user-wide Jupyter install may have registered under the same name.
        env.push((
            "JUPYTER_PATH".to_string(),
            prefix.join("share").join("jupyter").display().to_string(),
        ));
    }
    let spec = CoreSpec {
        python: ready.python.clone(),
        project: path.clone(),
        log_path: log_path.clone(),
        path_prefix: vec![ready.bin_dir.clone()],
        env,
    };
    info!(
        "starting core for {} (log {})",
        path.display(),
        log_path.display()
    );
    let exit_app = app.clone();
    let exit_label = label.to_string();
    let on_exit =
        Box::new(move |exit: ExitInfo| on_core_exit(&exit_app, &exit_label, generation, exit));
    match CoreProcess::start(&spec, CORE_START_TIMEOUT, on_exit) {
        Ok(core) => {
            let core = Arc::new(core);
            let state = app.state::<AppState>();
            let mut projects = state.projects.lock().unwrap();
            let current = projects
                .get_mut(label)
                .filter(|p| p.generation == generation);
            let Some(p) = current else {
                drop(projects);
                info!("window {label} went away during startup; stopping its core");
                stop_in_background(app, core);
                return;
            };
            if core.has_exited() {
                return; // on_core_exit reports it
            }
            info!(
                "core for {} ready on 127.0.0.1:{} (pid {})",
                path.display(),
                core.port,
                core.pid
            );
            p.port.store(core.port, Ordering::SeqCst);
            p.core = Some(Arc::clone(&core));
            drop(projects);
            set_phase(app, label, generation, Phase::Ready);
            if let Some(w) = app.get_webview_window(label) {
                if let Err(e) = w.navigate(core::ui_url(core.port, &core.token)) {
                    error!("cannot load the UI in {label}: {e}");
                }
            }
        }
        Err(e) => {
            error!("core for {} failed to start: {e}", path.display());
            set_phase(
                app,
                label,
                generation,
                Phase::Error {
                    kind: "core".into(),
                    message: format!("The Ekara core did not start: {e}"),
                    detail: core::log_tail(&log_path, 20),
                    log_path: log_path.display().to_string(),
                },
            );
        }
    }
}

fn on_core_exit(app: &AppHandle, label: &str, generation: u64, exit: ExitInfo) {
    if exit.expected || app.state::<AppState>().quitting.load(Ordering::SeqCst) {
        return;
    }
    let (log_path, home) = {
        let state = app.state::<AppState>();
        let mut projects = state.projects.lock().unwrap();
        let Some(p) = projects
            .get_mut(label)
            .filter(|p| p.generation == generation)
        else {
            return;
        };
        p.core = None;
        p.port.store(0, Ordering::SeqCst);
        (core_log_path(label, &p.name), p.home.clone())
    };
    error!(
        "core for window {label} stopped unexpectedly ({})",
        describe_exit(&exit)
    );
    set_phase(
        app,
        label,
        generation,
        Phase::Error {
            kind: "core".into(),
            message: format!(
                "The Ekara core stopped unexpectedly ({}). Edits made since the last autosave may be lost; the notebook files on disk are intact.",
                describe_exit(&exit)
            ),
            detail: core::log_tail(&log_path, 20),
            log_path: log_path.display().to_string(),
        },
    );
    if let (Some(w), Some(home)) = (app.get_webview_window(label), home) {
        let _ = w.navigate(home);
    }
}

fn describe_exit(exit: &ExitInfo) -> String {
    match (exit.code, exit.signal) {
        (Some(c), _) => format!("exit code {c}"),
        (None, Some(9)) => "killed by signal 9".into(),
        (None, Some(s)) => format!("ended by signal {s}"),
        (None, None) => "unknown exit status".into(),
    }
}

fn stop_in_background(app: &AppHandle, core: Arc<CoreProcess>) {
    let handle = thread::spawn(move || {
        let pid = core.pid;
        let status = core.stop(CORE_STOP_GRACE);
        info!("core {pid} stopped: {status:?}");
    });
    app.state::<AppState>()
        .stoppers
        .lock()
        .unwrap()
        .push(handle);
}

fn on_project_window_destroyed(app: &AppHandle, label: &str) {
    let state = app.state::<AppState>();
    let removed = state.projects.lock().unwrap().remove(label);
    if let Some(p) = removed {
        info!("window {label} closed ({})", p.path.display());
        if let Some(core) = p.core {
            stop_in_background(app, core);
        }
    }
    let any_project = !state.projects.lock().unwrap().is_empty();
    if !any_project && !state.quitting.load(Ordering::SeqCst) {
        state.want_welcome.store(true, Ordering::SeqCst);
        let app = app.clone();
        thread::spawn(move || {
            show_welcome(&app);
        });
    }
}

/// Stops every core and waits for them (quit).
fn shutdown_all(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.quitting.store(true, Ordering::SeqCst);
    let cores: Vec<Arc<CoreProcess>> = state
        .projects
        .lock()
        .unwrap()
        .values_mut()
        .filter_map(|p| {
            p.port.store(0, Ordering::SeqCst);
            p.core.take()
        })
        .collect();
    for core in cores {
        stop_in_background(app, core);
    }
    let handles: Vec<JoinHandle<()>> = std::mem::take(&mut *state.stoppers.lock().unwrap());
    for h in handles {
        let _ = h.join();
    }
}

fn quit(app: &AppHandle) {
    info!("quit requested");
    let state = app.state::<AppState>();
    if state.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    for w in app.webview_windows().values() {
        let _ = w.hide();
    }
    let app = app.clone();
    thread::spawn(move || {
        shutdown_all(&app);
        info!("all cores stopped; exiting");
        app.exit(0);
    });
}

// ---- welcome window and project pickers ----------------------------------------------

fn show_welcome(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(WELCOME) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let built = WebviewWindowBuilder::new(app, WELCOME, WebviewUrl::App("index.html".into()))
        .title("Welcome to Ekara")
        .inner_size(760.0, 480.0)
        .resizable(false)
        .maximizable(false)
        .center()
        .background_color(tauri::window::Color(10, 11, 14, 255))
        .on_navigation(is_allowed_local)
        .build();
    if let Err(e) = built {
        error!("cannot open the welcome window: {e}");
    }
}

fn remember_recent(app: &AppHandle, path: &Path) {
    let state = app.state::<AppState>();
    let list = {
        let mut recent = state.recent.lock().unwrap();
        *recent = recent::touch(&recent, path, now_secs());
        recent.clone()
    };
    recent::save(&paths::recent_file(), &list);
    refresh_recent(app, &list);
}

fn refresh_recent(app: &AppHandle, list: &[RecentEntry]) {
    if let Some(h) = app.state::<AppState>().recent_menu.lock().unwrap().as_ref() {
        let _ = menu::fill_recent(app, &h.recent, list);
    }
    let _ = app.emit_to(WELCOME, "recent-changed", recent::view(list));
}

fn report_error(app: &AppHandle, title: &str, err: &str) {
    error!("{title}: {err}");
    app.dialog()
        .message(err.to_string())
        .title(title.to_string())
        .kind(tauri_plugin_dialog::MessageDialogKind::Error)
        .show(|_| {});
}

fn pick_and_open(app: &AppHandle) {
    let app2 = app.clone();
    app.dialog()
        .file()
        .set_title("Open a project folder")
        .pick_folder(move |picked| {
            if let Some(fp) = picked {
                match fp.into_path() {
                    Ok(p) => {
                        if let Err(e) = open_project(&app2, &p) {
                            report_error(&app2, "Could not open the project", &e);
                        }
                    }
                    Err(e) => report_error(&app2, "Could not open the project", &e.to_string()),
                }
            }
        });
}

fn pick_and_create(app: &AppHandle) {
    let app2 = app.clone();
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Create a project folder")
        .set_file_name("my-analysis");
    if let Some(docs) = dirs::document_dir().or_else(dirs::home_dir) {
        dialog = dialog.set_directory(docs);
    }
    dialog.save_file(move |picked| {
        let Some(fp) = picked else { return };
        let result = fp.into_path().map_err(|e| e.to_string()).and_then(|p| {
            if p.exists() && !p.is_dir() {
                return Err(format!("{} exists and is not a folder", p.display()));
            }
            std::fs::create_dir_all(&p)
                .map_err(|e| format!("cannot create {}: {e}", p.display()))?;
            info!("created project folder {}", p.display());
            open_project(&app2, &p)
        });
        if let Err(e) = result {
            report_error(&app2, "Could not create the project", &e);
        }
    });
}

fn focused_project_window(app: &AppHandle) -> Option<WebviewWindow> {
    let windows = app.webview_windows();
    windows
        .values()
        .find(|w| w.label().starts_with(PROJECT_PREFIX) && w.is_focused().unwrap_or(false))
        .or_else(|| {
            windows
                .values()
                .find(|w| w.label().starts_with(PROJECT_PREFIX))
        })
        .cloned()
}

fn on_menu(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();
    match id {
        menu::OPEN_PROJECT => pick_and_open(app),
        menu::NEW_PROJECT => pick_and_create(app),
        menu::QUIT => quit(app),
        menu::CLOSE_WINDOW => {
            let windows = app.webview_windows();
            if let Some(w) = windows.values().find(|w| w.is_focused().unwrap_or(false)) {
                let _ = w.close();
            }
        }
        menu::SETTINGS => {
            match focused_project_window(app) {
                Some(w) => {
                    let _ = w.set_focus();
                    let ready = app
                        .state::<AppState>()
                        .projects
                        .lock()
                        .unwrap()
                        .get(w.label())
                        .is_some_and(|p| p.phase == Phase::Ready);
                    if ready {
                        let _ = w.eval(OPEN_SETTINGS_JS);
                    }
                }
                None => {
                    app.dialog()
                    .message("Settings (models, keys, budgets) are per project: open a project first.")
                    .title("Settings")
                    .show(|_| {});
                }
            }
        }
        menu::CLEAR_RECENT => {
            let state = app.state::<AppState>();
            state.recent.lock().unwrap().clear();
            recent::save(&paths::recent_file(), &[]);
            refresh_recent(app, &[]);
        }
        menu::SHOW_LOGS => {
            let dir = paths::log_dir();
            let _ = std::fs::create_dir_all(&dir);
            let _ = app
                .opener()
                .open_path(dir.display().to_string(), None::<&str>);
        }
        menu::WEBSITE => {
            let _ = app.opener().open_url(menu::WEBSITE_URL, None::<&str>);
        }
        other => {
            let path = {
                let recent = app.state::<AppState>().recent.lock().unwrap().clone();
                menu::recent_path(&recent, other)
            };
            if let Some(p) = path {
                if let Err(e) = open_project(app, &p) {
                    report_error(app, "Could not open the project", &e);
                }
            }
        }
    }
}

// ---- commands (welcome and project pages only; the core's own page has no IPC) --------

#[derive(Serialize)]
struct WelcomeState {
    version: String,
    recent: Vec<recent::RecentView>,
    runtime: RuntimeStatus,
    log_dir: String,
}

#[tauri::command]
fn welcome_state(app: AppHandle) -> WelcomeState {
    let state = app.state::<AppState>();
    let recent = recent::view(&state.recent.lock().unwrap());
    let runtime = state.runtime.status.lock().unwrap().clone();
    WelcomeState {
        version: app.package_info().version.to_string(),
        recent,
        runtime,
        log_dir: paths::log_dir().display().to_string(),
    }
}

#[tauri::command]
fn open_folder_dialog(app: AppHandle) {
    pick_and_open(&app);
}

#[tauri::command]
fn new_project_dialog(app: AppHandle) {
    pick_and_create(&app);
}

#[tauri::command]
fn open_recent(app: AppHandle, path: String) -> Result<(), String> {
    open_project(&app, Path::new(&path))
}

#[tauri::command]
fn remove_recent(app: AppHandle, path: String) {
    let state = app.state::<AppState>();
    let list = {
        let mut recent = state.recent.lock().unwrap();
        *recent = recent::remove(&recent, Path::new(&path));
        recent.clone()
    };
    recent::save(&paths::recent_file(), &list);
    refresh_recent(&app, &list);
}

#[tauri::command]
fn project_status(app: AppHandle, window: WebviewWindow) -> Option<ProjectView> {
    project_view(&app, window.label())
}

#[tauri::command]
fn restart_core(app: AppHandle, window: WebviewWindow) {
    let label = window.label().to_string();
    let old = {
        let state = app.state::<AppState>();
        let mut projects = state.projects.lock().unwrap();
        projects.get_mut(&label).and_then(|p| {
            p.port.store(0, Ordering::SeqCst);
            p.core.take()
        })
    };
    info!("restart requested for {label}");
    let app2 = app.clone();
    thread::spawn(move || {
        if let Some(core) = old {
            core.stop(CORE_STOP_GRACE);
        }
        spawn_core_start(&app2, &label);
    });
}

#[tauri::command]
fn repair_runtime(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    if app
        .state::<AppState>()
        .runtime
        .running
        .load(Ordering::SeqCst)
    {
        return Ok(());
    }
    if std::env::var_os("EKARA_DESKTOP_PYTHON").is_none() {
        runtime::reset(&paths::runtime_dir())?;
    }
    info!("runtime repair requested");
    start_runtime_worker(&app);
    if window.label().starts_with(PROJECT_PREFIX) {
        spawn_core_start(&app, window.label());
    }
    Ok(())
}

#[tauri::command]
fn reveal_log(app: AppHandle, path: String) {
    let p = PathBuf::from(&path);
    // Only files in our own log folder.
    if p.starts_with(paths::log_dir()) {
        let _ = app.opener().reveal_item_in_dir(&p);
    }
}

#[tauri::command]
fn close_window(window: WebviewWindow) {
    let _ = window.close();
}

// ---- app ------------------------------------------------------------------------------

fn initial_projects(args: &[String]) -> Vec<PathBuf> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .collect()
}

pub fn run() {
    logging::init();
    info!(
        "Ekara desktop {} starting; logs in {}",
        env!("CARGO_PKG_VERSION"),
        paths::log_dir().display()
    );

    let recent_list = recent::load(&paths::recent_file());
    let state = AppState {
        runtime: RuntimeCell {
            status: Mutex::new(RuntimeStatus::Checking),
            ready: Mutex::new(None),
            cv: Condvar::new(),
            running: AtomicBool::new(false),
        },
        projects: Mutex::new(HashMap::new()),
        stoppers: Mutex::new(Vec::new()),
        recent: Mutex::new(recent_list),
        recent_menu: Mutex::new(None),
        quitting: AtomicBool::new(false),
        want_welcome: AtomicBool::new(false),
    };

    let mut builder = tauri::Builder::default();
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        // A second launch (Linux, Windows) hands its folder arguments to this instance.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let folders = initial_projects(&args);
            if folders.is_empty() {
                let has_window = app.webview_windows().values().next().cloned();
                match has_window {
                    Some(w) => {
                        let _ = w.unminimize();
                        let _ = w.set_focus();
                    }
                    None => show_welcome(app),
                }
            }
            for f in folders {
                if let Err(e) = open_project(app, &f) {
                    report_error(app, "Could not open the project", &e);
                }
            }
        }));
    }
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            welcome_state,
            open_folder_dialog,
            new_project_dialog,
            open_recent,
            remove_recent,
            project_status,
            restart_core,
            repair_runtime,
            reveal_log,
            close_window
        ])
        .on_menu_event(on_menu)
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                if window.label().starts_with(PROJECT_PREFIX) {
                    on_project_window_destroyed(window.app_handle(), window.label());
                }
            }
        })
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Finished {
                let url = payload.url();
                if url.scheme() == "http" && url.host_str() == Some(core::LOOPBACK) {
                    info!("{} loaded the Ekara UI", webview.label());
                }
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let recent_list = app.state::<AppState>().recent.lock().unwrap().clone();
            let (m, handles) = menu::build(&handle, &recent_list)?;
            app.set_menu(m)?;
            *app.state::<AppState>().recent_menu.lock().unwrap() = Some(handles);
            start_runtime_worker(&handle);
            let args: Vec<String> = std::env::args().collect();
            let folders = initial_projects(&args);
            if folders.is_empty() {
                show_welcome(&handle);
            }
            for f in folders {
                if let Err(e) = open_project(&handle, &f) {
                    error!("cannot open {}: {e}", f.display());
                    show_welcome(&handle);
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the Ekara desktop app");

    app.run(|app, event| match event {
        RunEvent::ExitRequested { code, api, .. } => {
            let state = app.state::<AppState>();
            if code.is_none() && !state.quitting.load(Ordering::SeqCst) {
                // The last window closed. After a project window, the welcome window comes
                // back; on macOS the app stays running (Dock icon) either way.
                if state.want_welcome.swap(false, Ordering::SeqCst) || cfg!(target_os = "macos") {
                    api.prevent_exit();
                    return;
                }
            }
            state.quitting.store(true, Ordering::SeqCst);
        }
        RunEvent::Exit => {
            shutdown_all(app);
            info!("exit");
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            if !has_visible_windows {
                show_welcome(app);
            }
        }
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        RunEvent::Opened { urls } => {
            // Folders dropped on the Dock icon.
            for u in urls {
                if let Ok(p) = u.to_file_path() {
                    if p.is_dir() {
                        let _ = open_project(app, &p);
                    }
                }
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_are_stable_and_distinct() {
        let a = project_label(Path::new("/Users/me/analysis"));
        assert_eq!(a, project_label(Path::new("/Users/me/analysis")));
        assert_ne!(a, project_label(Path::new("/Users/me/analysis2")));
        assert!(a.starts_with(PROJECT_PREFIX) && a.len() == PROJECT_PREFIX.len() + 16);
        assert!(a.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
    }

    #[test]
    fn core_logs_are_named_after_the_project() {
        let label = project_label(Path::new("/x/My Analysis"));
        let p = core_log_path(&label, "My Analysis");
        let name = p.file_name().unwrap().to_string_lossy().into_owned();
        assert!(
            name.starts_with("core-My_Analysis-") && name.ends_with(".log"),
            "{name}"
        );
    }

    #[test]
    fn only_app_pages_count_as_local() {
        for ok in [
            "tauri://localhost/index.html",
            "http://tauri.localhost/project.html",
        ] {
            assert!(is_allowed_local(&Url::parse(ok).unwrap()), "{ok}");
        }
        for bad in [
            "http://127.0.0.1:5000/",
            "https://example.com/",
            "file:///etc/passwd",
        ] {
            assert!(!is_allowed_local(&Url::parse(bad).unwrap()), "{bad}");
        }
    }

    #[test]
    fn downloads_get_a_plain_unique_name() {
        let url = Url::parse("http://127.0.0.1:5000/raw/reports/q1.csv?token=x").unwrap();
        assert_eq!(download_name(&url, Path::new("")), "q1.csv");
        assert_eq!(download_name(&url, Path::new("/tmp/fig.png")), "fig.png");
        let dir = std::env::temp_dir().join(format!("ekara-dl-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(unique_path(&dir, "a.csv"), dir.join("a.csv"));
        std::fs::write(dir.join("a.csv"), "x").unwrap();
        assert_eq!(unique_path(&dir, "a.csv"), dir.join("a (2).csv"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn exits_are_described() {
        let e = |code, signal| ExitInfo {
            code,
            signal,
            expected: false,
        };
        assert_eq!(describe_exit(&e(Some(1), None)), "exit code 1");
        assert_eq!(describe_exit(&e(None, Some(9))), "killed by signal 9");
        assert_eq!(describe_exit(&e(None, Some(11))), "ended by signal 11");
    }

    #[test]
    fn folder_arguments_are_projects() {
        let dir = std::env::temp_dir();
        let args = vec![
            "ekara".into(),
            "--flag".into(),
            dir.display().to_string(),
            "/no/such/dir".into(),
        ];
        assert_eq!(initial_projects(&args), vec![dir]);
    }
}
