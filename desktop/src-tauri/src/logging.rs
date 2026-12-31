//! A small file logger: one `desktop.log` for the app, one log per project core.
//! Each file is cut back to empty when it grows past `MAX_BYTES` at open time.

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_BYTES: u64 = 5 * 1024 * 1024;

static APP_LOG: OnceLock<Mutex<Option<File>>> = OnceLock::new();

/// Opens `path` for appending, creating its folder; truncates it first if too big.
pub fn open_log(path: &Path) -> std::io::Result<File> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let too_big = fs::metadata(path)
        .map(|m| m.len() > MAX_BYTES)
        .unwrap_or(false);
    let mut opts = OpenOptions::new();
    opts.create(true)
        .append(!too_big)
        .write(true)
        .truncate(too_big);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600); // logs name local paths: owner only
    }
    opts.open(path)
}

pub fn app_log_path() -> PathBuf {
    crate::paths::log_dir().join("desktop.log")
}

pub fn init() {
    let file = open_log(&app_log_path()).ok();
    let _ = APP_LOG.set(Mutex::new(file));
}

pub fn timestamp() -> String {
    let d = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    // UTC, second precision, without a date-time dependency.
    let secs = d.as_secs();
    let (days, rem) = (secs / 86_400, secs % 86_400);
    let (y, m, dd) = civil_from_days(days as i64);
    format!(
        "{y:04}-{m:02}-{dd:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

// Howard Hinnant's days-to-civil algorithm.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

pub fn log(level: &str, msg: &str) {
    let line = format!("{} {level} {msg}\n", timestamp());
    if cfg!(debug_assertions) || std::env::var_os("EKARA_DESKTOP_LOG_STDERR").is_some() {
        eprint!("{line}");
    }
    if let Some(lock) = APP_LOG.get() {
        if let Ok(mut guard) = lock.lock() {
            if let Some(f) = guard.as_mut() {
                let _ = f.write_all(line.as_bytes());
                let _ = f.flush();
            }
        }
    }
}

#[macro_export]
macro_rules! info {
    ($($arg:tt)*) => { $crate::logging::log("INFO", &format!($($arg)*)) };
}

#[macro_export]
macro_rules! warn {
    ($($arg:tt)*) => { $crate::logging::log("WARN", &format!($($arg)*)) };
}

#[macro_export]
macro_rules! error {
    ($($arg:tt)*) => { $crate::logging::log("ERROR", &format!($($arg)*)) };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_dates() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(20_819), (2027, 1, 1));
        assert_eq!(civil_from_days(19_782), (2024, 2, 29));
    }

    #[test]
    fn big_logs_are_truncated_on_open() {
        let dir = std::env::temp_dir().join(format!("ekara-log-test-{}", std::process::id()));
        let path = dir.join("x.log");
        fs::create_dir_all(&dir).unwrap();
        fs::write(&path, vec![b'a'; (MAX_BYTES + 1) as usize]).unwrap();
        let mut f = open_log(&path).unwrap();
        f.write_all(b"new\n").unwrap();
        drop(f);
        assert_eq!(fs::read(&path).unwrap(), b"new\n");
        let mut f = open_log(&path).unwrap();
        f.write_all(b"more\n").unwrap();
        drop(f);
        assert_eq!(fs::read(&path).unwrap(), b"new\nmore\n");
        let _ = fs::remove_dir_all(dir);
    }
}
