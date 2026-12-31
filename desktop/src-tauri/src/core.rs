//! Starting, watching and stopping one Ekara core (`ekara serve`) per project.
//!
//! The core is started as
//! `python -m ekara_core.cli serve --project DIR --port 0 --no-browser --ready --exit-on-stdin-close`:
//!
//! - `--port 0`: the OS picks a free port on 127.0.0.1 (the core never binds anything else);
//! - the token is a fresh random value per start, passed in `EKARA_TOKEN` (not on the command
//!   line, where other local users could read it with `ps`);
//! - `--ready`: the core prints `EKARA_READY {"port":..,"url":..,"pid":..}` once it accepts
//!   connections, so the window loads the UI with no polling;
//! - `--exit-on-stdin-close`: the core shuts down cleanly (kernels included) when its stdin
//!   closes. We close it to stop the core, and the OS closes it if the app dies, so a crashed
//!   or killed app leaves no core behind. Kernels exit with their core (ipykernel's parent
//!   poller), so none are orphaned either.

use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use rand::RngCore;
use serde::Deserialize;
use url::Url;

pub const READY_PREFIX: &str = "EKARA_READY ";
pub const LOOPBACK: &str = "127.0.0.1";

/// 32 random bytes as 64 lowercase hex characters: URL-safe, fresh per core start.
pub fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct ReadyInfo {
    pub port: u16,
    pub url: String,
    #[serde(default)]
    pub pid: Option<u32>,
}

/// The core's readiness line, if `line` is one. Anything that is not a loopback HTTP
/// endpoint on a real port is refused: the window must never load a page from elsewhere.
pub fn parse_ready_line(line: &str) -> Option<ReadyInfo> {
    let rest = line.trim_end().strip_prefix(READY_PREFIX)?;
    let info: ReadyInfo = serde_json::from_str(rest).ok()?;
    if info.port == 0 {
        return None;
    }
    let url = Url::parse(&info.url).ok()?;
    if url.scheme() != "http" || url.host_str() != Some(LOOPBACK) || url.port() != Some(info.port) {
        return None;
    }
    Some(info)
}

/// The UI address for a window: always 127.0.0.1, with the token the UI reads (and then
/// strips from the address bar and keeps in session storage).
pub fn ui_url(port: u16, token: &str) -> Url {
    let mut url = Url::parse(&format!("http://{LOOPBACK}:{port}/")).expect("valid url");
    url.query_pairs_mut().append_pair("token", token);
    url
}

/// Whether `url` belongs to the core at `port` (the only remote page a window may show).
pub fn is_core_url(url: &Url, port: u16) -> bool {
    url.scheme() == "http" && url.host_str() == Some(LOOPBACK) && url.port() == Some(port)
}

/// `line` with every occurrence of `token` replaced by `<token>`.
pub fn redact(line: &str, token: &str) -> String {
    if token.is_empty() {
        line.to_string()
    } else {
        line.replace(token, "<token>")
    }
}

/// The last `max_lines` lines of a log file, for error screens.
pub fn log_tail(path: &Path, max_lines: usize) -> String {
    let Ok(mut f) = File::open(path) else {
        return String::new();
    };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(16 * 1024);
    let _ = f.seek(SeekFrom::Start(start));
    let mut buf = String::new();
    let _ = f.read_to_string(&mut buf);
    let lines: Vec<&str> = buf.lines().collect();
    lines[lines.len().saturating_sub(max_lines)..].join("\n")
}

#[derive(Debug, Clone)]
pub struct CoreSpec {
    pub python: PathBuf,
    pub project: PathBuf,
    pub log_path: PathBuf,
    /// Folders put first on PATH (the managed environment's `bin`), so `!pip` and
    /// `!python` in a cell use the same environment as the kernel.
    pub path_prefix: Vec<PathBuf>,
    pub env: Vec<(String, String)>,
}

#[derive(Debug, Clone, Copy)]
pub struct ExitInfo {
    pub code: Option<i32>,
    /// The signal that ended the core (Unix), e.g. 9 when it was killed.
    pub signal: Option<i32>,
    /// True when we asked the core to stop (window closed, quit, restart).
    pub expected: bool,
}

pub type OnExit = Box<dyn FnOnce(ExitInfo) + Send + 'static>;

pub struct CoreProcess {
    pub port: u16,
    pub token: String,
    pub pid: u32,
    pub log_path: PathBuf,
    child: Arc<Mutex<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    stopping: Arc<AtomicBool>,
    exited: Arc<AtomicBool>,
    /// Set by the reader thread once it has logged the exit and run `on_exit`.
    reader_done: Arc<(Mutex<bool>, Condvar)>,
}

enum ReaderEvent {
    Ready(ReadyInfo),
    Exited(Option<i32>),
}

fn command(spec: &CoreSpec, token: &str) -> Command {
    let mut cmd = Command::new(&spec.python);
    cmd.args(["-m", "ekara_core.cli", "serve", "--project"])
        .arg(&spec.project)
        .args([
            "--port",
            "0",
            "--no-browser",
            "--ready",
            "--exit-on-stdin-close",
        ])
        .current_dir(&spec.project)
        .env("EKARA_TOKEN", token)
        .env("PYTHONUNBUFFERED", "1")
        // A stray PYTHONPATH/PYTHONHOME from a terminal must not leak into the managed env.
        .env_remove("PYTHONPATH")
        .env_remove("PYTHONHOME")
        .env_remove("VIRTUAL_ENV");
    if !spec.path_prefix.is_empty() {
        let mut parts: Vec<PathBuf> = spec.path_prefix.clone();
        if let Some(old) = std::env::var_os("PATH") {
            parts.extend(std::env::split_paths(&old));
        }
        #[cfg(target_os = "macos")]
        {
            // Apps started from Finder get a minimal PATH; add the usual tool folders.
            for extra in ["/opt/homebrew/bin", "/usr/local/bin"] {
                let p = PathBuf::from(extra);
                if !parts.contains(&p) {
                    parts.push(p);
                }
            }
        }
        if let Ok(joined) = std::env::join_paths(parts) {
            cmd.env("PATH", joined);
        }
    }
    for (k, v) in &spec.env {
        cmd.env(k, v);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Its own process group: a Ctrl-C in the terminal that started the app (dev) does
        // not reach the core directly; we stop it ourselves.
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

impl CoreProcess {
    /// Starts the core and waits until it is ready (or fails, or `timeout` passes).
    /// `on_exit` runs once, from a background thread, when a core that became ready exits.
    pub fn start(spec: &CoreSpec, timeout: Duration, on_exit: OnExit) -> Result<Self, String> {
        let token = generate_token();
        let mut log = crate::logging::open_log(&spec.log_path)
            .map_err(|e| format!("cannot open log {}: {e}", spec.log_path.display()))?;
        let _ = writeln!(
            log,
            "\n=== {} starting core: {} serve --project {}",
            crate::logging::timestamp(),
            spec.python.display(),
            spec.project.display()
        );
        let stderr_log = log.try_clone().map_err(|e| e.to_string())?;
        let mut child = command(spec, &token)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::from(stderr_log))
            .spawn()
            .map_err(|e| format!("cannot start {}: {e}", spec.python.display()))?;
        let pid = child.id();
        let stdout = child.stdout.take().expect("piped stdout");
        let stdin = child.stdin.take();
        let child = Arc::new(Mutex::new(child));
        let stopping = Arc::new(AtomicBool::new(false));
        let exited = Arc::new(AtomicBool::new(false));
        let reader_done = Arc::new((Mutex::new(false), Condvar::new()));

        let (tx, rx) = mpsc::channel::<ReaderEvent>();
        {
            let child = Arc::clone(&child);
            let stopping = Arc::clone(&stopping);
            let exited = Arc::clone(&exited);
            let log_token = token.clone();
            let reader_done = Arc::clone(&reader_done);
            thread::Builder::new()
                .name(format!("core-{pid}"))
                .spawn(move || {
                    let mut ready_seen = false;
                    for line in BufReader::new(stdout).lines() {
                        let Ok(line) = line else { break };
                        if !ready_seen {
                            if let Some(info) = parse_ready_line(&line) {
                                ready_seen = true;
                                let _ = tx.send(ReaderEvent::Ready(info));
                            }
                        }
                        // The core prints its URL with the token; keep the token out of the log.
                        let _ = writeln!(log, "{}", redact(&line, &log_token));
                    }
                    // stdout closed: the core is exiting.
                    let status = wait_exit(&child, None);
                    let code = status.and_then(|s| s.code());
                    let signal = status.and_then(exit_signal);
                    exited.store(true, Ordering::SeqCst);
                    let expected = stopping.load(Ordering::SeqCst);
                    let _ = writeln!(
                        log,
                        "=== {} core exited (code {:?}{})",
                        crate::logging::timestamp(),
                        code,
                        if expected { ", requested" } else { "" }
                    );
                    let _ = log.flush();
                    if ready_seen {
                        on_exit(ExitInfo {
                            code,
                            signal,
                            expected,
                        });
                    } else {
                        let _ = tx.send(ReaderEvent::Exited(code));
                    }
                    let (done, cv) = &*reader_done;
                    *done.lock().unwrap() = true;
                    cv.notify_all();
                })
                .map_err(|e| e.to_string())?;
        }

        let core = CoreProcess {
            port: 0,
            token,
            pid,
            log_path: spec.log_path.clone(),
            child,
            stdin: Mutex::new(stdin),
            stopping,
            exited,
            reader_done,
        };
        match rx.recv_timeout(timeout) {
            Ok(ReaderEvent::Ready(info)) => {
                // On Windows a venv's python.exe is a launcher with the real interpreter
                // as its child, so the pids differ there by design.
                if cfg!(unix) && info.pid.is_some_and(|p| p != pid) {
                    core.stop(Duration::from_secs(5));
                    return Err(format!(
                        "readiness line from another process (pid {:?})",
                        info.pid
                    ));
                }
                Ok(CoreProcess {
                    port: info.port,
                    ..core
                })
            }
            Ok(ReaderEvent::Exited(code)) => Err(format!(
                "the core exited during startup (exit code {})",
                code.map_or("unknown".into(), |c| c.to_string())
            )),
            Err(_) => {
                core.stop(Duration::from_secs(5));
                Err(format!(
                    "the core did not start within {} s",
                    timeout.as_secs()
                ))
            }
        }
    }

    pub fn has_exited(&self) -> bool {
        self.exited.load(Ordering::SeqCst)
    }

    /// Stops the core: closes its stdin (it then shuts down its kernels and exits), waits
    /// up to `grace`, then SIGTERM, then kill. Safe to call more than once.
    pub fn stop(&self, grace: Duration) -> Option<ExitStatus> {
        let status = self.stop_process(grace);
        // Let the reader thread log the exit before the caller (maybe the app exiting) goes on.
        let (done, cv) = &*self.reader_done;
        let guard = done.lock().unwrap();
        let _ = cv.wait_timeout_while(guard, Duration::from_secs(3), |d| !*d);
        status
    }

    fn stop_process(&self, grace: Duration) -> Option<ExitStatus> {
        self.stopping.store(true, Ordering::SeqCst);
        drop(self.stdin.lock().ok().and_then(|mut s| s.take()));
        if let Some(status) = wait_exit(&self.child, Some(grace)) {
            return Some(status);
        }
        crate::warn!(
            "core {} did not exit within {:?}; terminating",
            self.pid,
            grace
        );
        #[cfg(unix)]
        unsafe {
            libc::kill(self.pid as libc::pid_t, libc::SIGTERM);
        }
        if let Some(status) = wait_exit(&self.child, Some(Duration::from_secs(3))) {
            return Some(status);
        }
        crate::warn!("core {} still running; killing", self.pid);
        if let Ok(mut c) = self.child.lock() {
            let _ = c.kill();
        }
        wait_exit(&self.child, Some(Duration::from_secs(3)))
    }
}

#[cfg(unix)]
fn exit_signal(status: ExitStatus) -> Option<i32> {
    use std::os::unix::process::ExitStatusExt;
    status.signal()
}

#[cfg(not(unix))]
fn exit_signal(_status: ExitStatus) -> Option<i32> {
    None
}

/// Polls the child until it exits (`limit` None: forever). Never holds the lock while sleeping.
fn wait_exit(child: &Arc<Mutex<Child>>, limit: Option<Duration>) -> Option<ExitStatus> {
    let start = Instant::now();
    loop {
        if let Ok(mut c) = child.lock() {
            match c.try_wait() {
                Ok(Some(status)) => return Some(status),
                Ok(None) => {}
                Err(_) => return None,
            }
        }
        if limit.is_some_and(|l| start.elapsed() >= l) {
            return None;
        }
        thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn tokens_are_long_url_safe_and_fresh() {
        let tokens: HashSet<String> = (0..200).map(|_| generate_token()).collect();
        assert_eq!(tokens.len(), 200);
        for t in &tokens {
            assert_eq!(t.len(), 64);
            assert!(t
                .chars()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        }
    }

    #[test]
    fn ready_line_is_parsed() {
        let line =
            "EKARA_READY {\"port\": 51234, \"url\": \"http://127.0.0.1:51234/\", \"pid\": 77}\n";
        assert_eq!(
            parse_ready_line(line),
            Some(ReadyInfo {
                port: 51234,
                url: "http://127.0.0.1:51234/".into(),
                pid: Some(77)
            })
        );
    }

    #[test]
    fn other_lines_are_not_ready_lines() {
        for line in [
            "",
            "{\"port\": 51234, \"token\": \"x\"}",
            "Ekara is serving /tmp/p",
            "EKARA_READY not json",
            "EKARA_READY {\"port\": 0, \"url\": \"http://127.0.0.1:0/\"}",
            "  EKARA_READY {\"port\": 5, \"url\": \"http://127.0.0.1:5/\"}",
        ] {
            assert_eq!(parse_ready_line(line), None, "{line}");
        }
    }

    #[test]
    fn ready_line_must_point_at_loopback_on_its_own_port() {
        for url in [
            "http://0.0.0.0:51234/",
            "http://192.168.1.4:51234/",
            "http://localhost.evil.example:51234/",
            "http://127.0.0.1:9999/",
            "https://127.0.0.1:51234/",
            "file:///etc/passwd",
        ] {
            let line = format!("EKARA_READY {{\"port\": 51234, \"url\": \"{url}\"}}");
            assert_eq!(parse_ready_line(&line), None, "{url}");
        }
    }

    #[test]
    fn ui_url_carries_the_token_on_loopback() {
        let token = generate_token();
        let url = ui_url(40000, &token);
        assert_eq!(
            url.as_str(),
            format!("http://127.0.0.1:40000/?token={token}")
        );
        assert!(is_core_url(&url, 40000));
        assert!(!is_core_url(&url, 40001));
        assert!(!is_core_url(
            &Url::parse("http://localhost:40000/").unwrap(),
            40000
        ));
        assert!(!is_core_url(
            &Url::parse("https://example.com/").unwrap(),
            40000
        ));
    }

    #[test]
    fn log_tail_returns_the_last_lines() {
        let dir = std::env::temp_dir().join(format!("ekara-tail-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("core.log");
        std::fs::write(&p, "a\nb\nc\nd\n").unwrap();
        assert_eq!(log_tail(&p, 2), "c\nd");
        assert_eq!(log_tail(&dir.join("missing.log"), 2), "");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A fake core (a shell script) exercising start, readiness, stop via stdin close,
    /// and crash reporting. Unix only: it needs /bin/sh.
    #[cfg(unix)]
    fn fake_core(dir: &Path, body: &str) -> CoreSpec {
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir_all(dir).unwrap();
        let script = dir.join("python");
        std::fs::write(&script, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        CoreSpec {
            python: script,
            project: dir.to_path_buf(),
            log_path: dir.join("core.log"),
            path_prefix: vec![],
            env: vec![],
        }
    }

    #[cfg(unix)]
    #[test]
    fn fake_core_starts_and_stops_when_stdin_closes() {
        let dir = std::env::temp_dir().join(format!("ekara-fake-ok-{}", std::process::id()));
        // Saves the token it was given, prints it (to the log) and a ready line, waits for EOF.
        let spec = fake_core(
            &dir,
            "printf %s \"$EKARA_TOKEN\" > token.txt\necho \"token=$EKARA_TOKEN args=$*\"\necho \"EKARA_READY {\\\"port\\\": 4567, \\\"url\\\": \\\"http://127.0.0.1:4567/\\\", \\\"pid\\\": $$}\"\ncat >/dev/null\nexit 0",
        );
        let (tx, rx) = mpsc::channel();
        let core = CoreProcess::start(
            &spec,
            Duration::from_secs(10),
            Box::new(move |e| {
                tx.send(e).unwrap();
            }),
        )
        .unwrap();
        assert_eq!(core.port, 4567);
        let status = core.stop(Duration::from_secs(5)).expect("exited");
        assert!(status.success());
        // stop() returns after the exit was reported and logged.
        let exit = rx.try_recv().expect("on_exit ran before stop() returned");
        assert!(exit.expected);
        let log = std::fs::read_to_string(&spec.log_path).unwrap();
        assert!(
            log.contains("core exited (code Some(0), requested)"),
            "{log}"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("token.txt")).unwrap(),
            core.token
        );
        assert!(log.contains("token=<token>"), "{log}");
        assert!(
            !log.contains(&core.token),
            "the token must not reach the log: {log}"
        );
        assert!(
            log.contains("--port 0 --no-browser --ready --exit-on-stdin-close"),
            "{log}"
        );
        assert!(!log.contains(&format!("args=serve --project {} --token", dir.display())));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[cfg(unix)]
    #[test]
    fn fake_core_crash_is_reported_as_unexpected() {
        let dir = std::env::temp_dir().join(format!("ekara-fake-crash-{}", std::process::id()));
        let spec = fake_core(
            &dir,
            "echo \"EKARA_READY {\\\"port\\\": 4568, \\\"url\\\": \\\"http://127.0.0.1:4568/\\\"}\"\nsleep 0.3\necho boom >&2\nexit 3",
        );
        let (tx, rx) = mpsc::channel();
        let core = CoreProcess::start(
            &spec,
            Duration::from_secs(10),
            Box::new(move |e| {
                tx.send(e).unwrap();
            }),
        )
        .unwrap();
        let exit = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(exit.code, Some(3));
        assert_eq!(exit.signal, None);
        assert!(!exit.expected);
        assert!(core.has_exited());
        assert!(log_tail(&spec.log_path, 5).contains("boom"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[cfg(unix)]
    #[test]
    fn startup_failure_and_timeout_are_errors() {
        let dir = std::env::temp_dir().join(format!("ekara-fake-fail-{}", std::process::id()));
        let spec = fake_core(&dir, "echo 'ModuleNotFoundError: ekara_core' >&2\nexit 1");
        let err = CoreProcess::start(&spec, Duration::from_secs(10), Box::new(|_| {}))
            .err()
            .unwrap();
        assert!(err.contains("exit code 1"), "{err}");
        let spec = fake_core(&dir, "cat >/dev/null");
        let t = Instant::now();
        let err = CoreProcess::start(&spec, Duration::from_millis(500), Box::new(|_| {}))
            .err()
            .unwrap();
        assert!(err.contains("did not start"), "{err}");
        assert!(t.elapsed() < Duration::from_secs(5));
        let _ = std::fs::remove_dir_all(dir);
    }
}
