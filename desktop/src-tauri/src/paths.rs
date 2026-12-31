//! Where the desktop app keeps its files.
//!
//! - data (managed runtime, recent projects): `~/Library/Application Support/Ekara` on
//!   macOS, `%LOCALAPPDATA%\Ekara` on Windows, `$XDG_DATA_HOME/Ekara` (`~/.local/share/Ekara`)
//!   on Linux;
//! - logs: `~/Library/Logs/Ekara` on macOS, `%LOCALAPPDATA%\Ekara\logs` on Windows,
//!   `$XDG_STATE_HOME/Ekara/logs` (`~/.local/state/Ekara/logs`) on Linux.
//!
//! `EKARA_DESKTOP_DATA_DIR` and `EKARA_DESKTOP_LOG_DIR` override them (tests, portable use).

use std::path::PathBuf;

pub const APP_DIR: &str = "Ekara";

fn from_env(var: &str) -> Option<PathBuf> {
    std::env::var_os(var)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

pub fn data_dir() -> PathBuf {
    if let Some(p) = from_env("EKARA_DESKTOP_DATA_DIR") {
        return p;
    }
    dirs::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join(APP_DIR)
}

pub fn log_dir() -> PathBuf {
    if let Some(p) = from_env("EKARA_DESKTOP_LOG_DIR") {
        return p;
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = dirs::home_dir() {
            return home.join("Library").join("Logs").join(APP_DIR);
        }
    }
    #[cfg(target_os = "linux")]
    {
        if let Some(state) = dirs::state_dir() {
            return state.join(APP_DIR).join("logs");
        }
    }
    data_dir().join("logs")
}

/// The managed Python environment and everything uv needs for it.
pub fn runtime_dir() -> PathBuf {
    data_dir().join("runtime")
}

pub fn recent_file() -> PathBuf {
    data_dir().join("recent.json")
}
