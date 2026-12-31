//! The managed Python runtime: a real virtual environment in the app data folder
//! (`~/Library/Application Support/Ekara/runtime/venv` on macOS), created on first launch by
//! the bundled `uv`, which also downloads a standalone Python if needed. The bundled
//! `ekara-core` wheel is installed into it, and the notebook kernels run from it, so users can
//! `%pip install` packages into it like any other environment.
//!
//! Layout of `runtime/`:
//! - `venv/`            the environment (`bin/python`, `bin/pip`, ...)
//! - `python/`          Python installations uv downloaded for it
//! - `cache/`           uv's package cache
//! - `ekara-runtime.json` which wheel (by SHA-256) is installed; a different bundled wheel
//!   (an app update) reinstalls `ekara-core` into the same environment, keeping user packages.

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const PYTHON_REQUEST: &str = "3.12";
pub const MARKER_FILE: &str = "ekara-runtime.json";
pub const SETUP_STEPS: u8 = 3;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum RuntimeStatus {
    Checking,
    Installing {
        step: u8,
        total: u8,
        title: String,
        detail: String,
    },
    Ready {
        python: String,
        python_version: String,
        ekara_version: String,
        managed: bool,
    },
    Failed {
        message: String,
        log_path: String,
    },
}

#[derive(Debug, Clone)]
pub struct Bundled {
    pub uv: PathBuf,
    pub wheel: PathBuf,
    /// `constraints.txt` next to the wheel (versions from core/uv.lock), if bundled.
    pub constraints: Option<PathBuf>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Marker {
    pub wheel: String,
    #[serde(alias = "wheel_sha256")]
    pub bundle_sha256: String,
    pub python_version: String,
    pub ekara_version: String,
}

#[derive(Debug, Clone)]
pub struct Ready {
    pub python: PathBuf,
    pub bin_dir: PathBuf,
    pub python_version: String,
    pub ekara_version: String,
}

pub fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

pub fn venv_bin(venv: &Path) -> PathBuf {
    if cfg!(windows) {
        venv.join("Scripts")
    } else {
        venv.join("bin")
    }
}

pub fn venv_python(venv: &Path) -> PathBuf {
    venv_bin(venv).join(exe("python"))
}

/// The single `ekara_core-*.whl` in `dir`.
pub fn find_wheel(dir: &Path) -> Result<PathBuf, String> {
    let mut wheels: Vec<PathBuf> = fs::read_dir(dir)
        .map_err(|e| format!("no bundled wheel folder {}: {e}", dir.display()))?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("ekara_core-") && n.ends_with(".whl"))
        })
        .collect();
    wheels.sort();
    match wheels.len() {
        0 => Err(format!("no ekara_core wheel in {}", dir.display())),
        1 => Ok(wheels.remove(0)),
        _ => Err(format!(
            "more than one ekara_core wheel in {}",
            dir.display()
        )),
    }
}

/// The bundled uv and wheel: from the app's resources, or from `EKARA_DESKTOP_UV` and
/// `EKARA_DESKTOP_WHEEL` (a file or a folder holding one wheel) when set.
pub fn locate_bundled(resource_dir: Option<&Path>) -> Result<Bundled, String> {
    let env_path = |v: &str| {
        std::env::var_os(v)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
    };
    let uv = match env_path("EKARA_DESKTOP_UV") {
        Some(p) => p,
        None => resource_dir
            .ok_or("no resource folder")?
            .join("bin")
            .join(exe("uv")),
    };
    if !uv.is_file() {
        return Err(format!("the bundled uv is missing: {}", uv.display()));
    }
    let wheel = match env_path("EKARA_DESKTOP_WHEEL") {
        Some(p) if p.is_dir() => find_wheel(&p)?,
        Some(p) => p,
        None => find_wheel(&resource_dir.ok_or("no resource folder")?.join("wheels"))?,
    };
    if !wheel.is_file() {
        return Err(format!("the bundled wheel is missing: {}", wheel.display()));
    }
    let constraints = wheel
        .parent()
        .map(|d| d.join("constraints.txt"))
        .filter(|p| p.is_file());
    Ok(Bundled {
        uv,
        wheel,
        constraints,
    })
}

pub fn sha256_file(path: &Path) -> std::io::Result<String> {
    let mut f = fs::File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

pub fn read_marker(root: &Path) -> Option<Marker> {
    let text = fs::read_to_string(root.join(MARKER_FILE)).ok()?;
    serde_json::from_str(&text).ok()
}

/// What to do with the environment at `root` for a wheel with hash `sha`.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Plan {
    /// Up to date: start the core right away.
    Reuse,
    /// The environment exists but holds another ekara-core: reinstall it (app update).
    Upgrade,
    /// No usable environment: create it.
    Create,
}

pub fn plan(root: &Path, sha: &str) -> Plan {
    let python_ok = venv_python(&root.join("venv")).is_file();
    match (python_ok, read_marker(root)) {
        (true, Some(m)) if m.bundle_sha256 == sha => Plan::Reuse,
        (true, Some(_)) => Plan::Upgrade,
        _ => Plan::Create,
    }
}

fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(c);
    }
    out
}

fn uv_command(uv: &Path, root: &Path) -> Command {
    let mut cmd = Command::new(uv);
    cmd.env("UV_PYTHON_INSTALL_DIR", root.join("python"))
        .env("UV_CACHE_DIR", root.join("cache"))
        .env("UV_PYTHON_INSTALL_BIN", "0")
        .env("UV_NO_PROGRESS", "1")
        .env_remove("VIRTUAL_ENV")
        .env_remove("UV_PYTHON")
        .env_remove("PYTHONPATH")
        .env_remove("PYTHONHOME")
        .arg("--color")
        .arg("never");
    no_window(&mut cmd);
    cmd
}

pub fn no_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let _ = cmd;
}

/// Runs `cmd`, appending its output to `log` and passing each output line to `on_line`.
fn run_logged(mut cmd: Command, log: &mut fs::File, on_line: &dyn Fn(&str)) -> Result<(), String> {
    let _ = writeln!(log, "$ {cmd:?}");
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("cannot run {:?}: {e}", cmd.get_program()))?;
    let stdout = child.stdout.take().expect("piped");
    let out_thread = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = BufReader::new(stdout).read_to_string(&mut s);
        s
    });
    let mut last = String::new();
    for line in BufReader::new(child.stderr.take().expect("piped")).lines() {
        let Ok(line) = line else { break };
        let line = strip_ansi(&line);
        let _ = writeln!(log, "{line}");
        if !line.trim().is_empty() {
            on_line(line.trim());
            last = line.trim().to_string();
        }
    }
    let out = out_thread.join().unwrap_or_default();
    if !out.is_empty() {
        let _ = write!(log, "{out}");
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let _ = writeln!(log, "-> {status}");
    if status.success() {
        Ok(())
    } else {
        Err(if last.is_empty() {
            format!("exit status {status}")
        } else {
            last
        })
    }
}

fn check_env(python: &Path, log: &mut fs::File) -> Result<(String, String), String> {
    let mut cmd = Command::new(python);
    cmd.args([
        "-c",
        "import sys, importlib.metadata as m, ekara_core, ipykernel, jupyter_client; \
         print(sys.version.split()[0]); print(m.version('ekara-core'))",
    ]);
    cmd.env_remove("PYTHONPATH").env_remove("PYTHONHOME");
    no_window(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| format!("cannot run {}: {e}", python.display()))?;
    let _ = log.write_all(&out.stdout);
    let _ = log.write_all(&out.stderr);
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(err
            .lines()
            .last()
            .unwrap_or("the environment check failed")
            .to_string());
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut lines = text.lines();
    let py = lines.next().unwrap_or("").trim().to_string();
    let ek = lines.next().unwrap_or("").trim().to_string();
    Ok((py, ek))
}

/// Makes sure the managed environment at `root` exists and holds the bundled wheel.
/// Reports progress through `progress`; the uv output goes to `log_path`.
pub fn ensure(
    bundled: &Bundled,
    root: &Path,
    log_path: &Path,
    progress: &dyn Fn(RuntimeStatus),
) -> Result<Ready, String> {
    let venv = root.join("venv");
    let python = venv_python(&venv);
    let mut sha = sha256_file(&bundled.wheel).map_err(|e| format!("cannot read the wheel: {e}"))?;
    if let Some(c) = &bundled.constraints {
        // New pinned versions count as an update too.
        let c = sha256_file(c).map_err(|e| format!("cannot read the constraints: {e}"))?;
        sha = format!("{sha}+{c}");
    }
    let plan = plan(root, &sha);
    if plan == Plan::Reuse {
        let m = read_marker(root).expect("marker checked by plan");
        return Ok(Ready {
            python,
            bin_dir: venv_bin(&venv),
            python_version: m.python_version,
            ekara_version: m.ekara_version,
        });
    }
    fs::create_dir_all(root).map_err(|e| format!("cannot create {}: {e}", root.display()))?;
    let mut log = crate::logging::open_log(log_path).map_err(|e| e.to_string())?;
    let _ = writeln!(
        log,
        "\n=== {} runtime setup ({plan:?}) in {}",
        crate::logging::timestamp(),
        root.display()
    );
    let step = |n: u8, title: &str, detail: &str| {
        progress(RuntimeStatus::Installing {
            step: n,
            total: SETUP_STEPS,
            title: title.to_string(),
            detail: detail.to_string(),
        })
    };

    if plan == Plan::Create {
        let title = format!("Getting Python {PYTHON_REQUEST}");
        step(1, &title, "");
        let _ = fs::remove_file(root.join(MARKER_FILE));
        if venv.exists() {
            fs::remove_dir_all(&venv)
                .map_err(|e| format!("cannot remove the old environment: {e}"))?;
        }
        let make = |preference: &str| {
            let mut cmd = uv_command(&bundled.uv, root);
            cmd.args([
                "venv",
                "--seed",
                "--python",
                PYTHON_REQUEST,
                "--python-preference",
                preference,
            ])
            .arg(&venv);
            cmd
        };
        // A Python of our own first (it cannot be removed under us by a system upgrade);
        // any suitable installed Python if that download is not possible.
        let on_line = |l: &str| step(1, &title, l);
        if let Err(e) = run_logged(make("only-managed"), &mut log, &on_line) {
            let _ = writeln!(
                log,
                "managed Python failed ({e}); trying an installed Python"
            );
            let _ = fs::remove_dir_all(&venv);
            run_logged(make("managed"), &mut log, &on_line)
                .map_err(|e| format!("could not create the Python environment: {e}"))?;
        }
    }

    let title = "Installing Ekara and its packages";
    step(2, title, "");
    let mut cmd = uv_command(&bundled.uv, root);
    cmd.args(["pip", "install", "--python"])
        .arg(&python)
        .args(["--reinstall-package", "ekara-core"]);
    if let Some(c) = &bundled.constraints {
        // The tested versions (core/uv.lock); packages the user added later are not pinned.
        cmd.arg("--constraints").arg(c);
    }
    cmd.arg(&bundled.wheel);
    run_logged(cmd, &mut log, &|l| step(2, title, l)).map_err(|e| {
        format!("could not install Ekara into the environment (the first launch needs an internet connection): {e}")
    })?;

    step(3, "Checking the environment", "");
    let (python_version, ekara_version) = check_env(&python, &mut log)?;
    let marker = Marker {
        wheel: bundled
            .wheel
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        bundle_sha256: sha,
        python_version: python_version.clone(),
        ekara_version: ekara_version.clone(),
    };
    fs::write(
        root.join(MARKER_FILE),
        serde_json::to_string_pretty(&marker).expect("serializable"),
    )
    .map_err(|e| format!("cannot write {MARKER_FILE}: {e}"))?;
    let _ = writeln!(
        log,
        "=== runtime ready: Python {python_version}, ekara-core {ekara_version}"
    );
    Ok(Ready {
        python,
        bin_dir: venv_bin(&venv),
        python_version,
        ekara_version,
    })
}

/// Deletes the environment (not the downloaded Pythons or the cache) so `ensure` rebuilds it.
pub fn reset(root: &Path) -> Result<(), String> {
    let _ = fs::remove_file(root.join(MARKER_FILE));
    let venv = root.join("venv");
    if venv.exists() {
        fs::remove_dir_all(&venv).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("ekara-rt-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn plan_follows_the_marker_and_the_wheel_hash() {
        let root = tmp("plan");
        assert_eq!(plan(&root, "abc"), Plan::Create);
        let py = venv_python(&root.join("venv"));
        fs::create_dir_all(py.parent().unwrap()).unwrap();
        fs::write(&py, "").unwrap();
        assert_eq!(
            plan(&root, "abc"),
            Plan::Create,
            "no marker: not known to be complete"
        );
        let m = Marker {
            wheel: "ekara_core-0.1.0-py3-none-any.whl".into(),
            bundle_sha256: "abc".into(),
            python_version: "3.12.13".into(),
            ekara_version: "0.1.0".into(),
        };
        fs::write(root.join(MARKER_FILE), serde_json::to_string(&m).unwrap()).unwrap();
        assert_eq!(read_marker(&root), Some(m));
        assert_eq!(plan(&root, "abc"), Plan::Reuse);
        assert_eq!(plan(&root, "def"), Plan::Upgrade);
        reset(&root).unwrap();
        assert_eq!(plan(&root, "abc"), Plan::Create);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn wheel_lookup_wants_exactly_one() {
        let d = tmp("wheels");
        assert!(find_wheel(&d).is_err());
        fs::write(d.join("ekara_core-0.1.0-py3-none-any.whl"), "x").unwrap();
        fs::write(d.join("README.md"), "x").unwrap();
        assert_eq!(
            find_wheel(&d).unwrap(),
            d.join("ekara_core-0.1.0-py3-none-any.whl")
        );
        fs::write(d.join("ekara_core-0.2.0-py3-none-any.whl"), "x").unwrap();
        assert!(find_wheel(&d).is_err());
        let _ = fs::remove_dir_all(d);
    }

    #[test]
    fn sha256_matches_a_known_value() {
        let d = tmp("sha");
        let f = d.join("x");
        fs::write(&f, "abc").unwrap();
        assert_eq!(
            sha256_file(&f).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let _ = fs::remove_dir_all(d);
    }

    #[test]
    fn ansi_is_stripped() {
        assert_eq!(
            strip_ansi("\x1b[1mResolved\x1b[0m 80 packages"),
            "Resolved 80 packages"
        );
    }
}
