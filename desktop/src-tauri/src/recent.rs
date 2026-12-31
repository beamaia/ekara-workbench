//! Recently opened project folders (`recent.json` in the data folder), newest first.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const MAX_RECENT: usize = 12;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RecentEntry {
    pub path: PathBuf,
    pub name: String,
    #[serde(default)]
    pub opened_at: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecentView {
    pub path: String,
    pub name: String,
    pub parent: String,
    pub exists: bool,
}

pub fn project_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}

pub fn load(file: &Path) -> Vec<RecentEntry> {
    fs::read_to_string(file)
        .ok()
        .and_then(|t| serde_json::from_str::<Vec<RecentEntry>>(&t).ok())
        .unwrap_or_default()
}

pub fn save(file: &Path, list: &[RecentEntry]) {
    if let Some(dir) = file.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let tmp = file.with_extension("json.tmp");
    if fs::write(&tmp, serde_json::to_string_pretty(list).unwrap_or_default()).is_ok() {
        let _ = fs::rename(&tmp, file);
    }
}

/// `path` moved to the front (added if new), the list capped at MAX_RECENT.
pub fn touch(list: &[RecentEntry], path: &Path, now: u64) -> Vec<RecentEntry> {
    let mut out = vec![RecentEntry {
        path: path.to_path_buf(),
        name: project_name(path),
        opened_at: now,
    }];
    out.extend(list.iter().filter(|e| e.path != path).cloned());
    out.truncate(MAX_RECENT);
    out
}

pub fn remove(list: &[RecentEntry], path: &Path) -> Vec<RecentEntry> {
    list.iter().filter(|e| e.path != path).cloned().collect()
}

pub fn view(list: &[RecentEntry]) -> Vec<RecentView> {
    let home = dirs::home_dir();
    list.iter()
        .map(|e| {
            let parent =
                e.path.parent().map(
                    |p| match home.as_ref().and_then(|h| p.strip_prefix(h).ok()) {
                        Some(rel) if rel.as_os_str().is_empty() => "~".to_string(),
                        Some(rel) => format!("~/{}", rel.display()),
                        None => p.display().to_string(),
                    },
                );
            RecentView {
                path: e.path.display().to_string(),
                name: e.name.clone(),
                parent: parent.unwrap_or_default(),
                exists: e.path.is_dir(),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn touch_moves_to_front_without_duplicates_and_caps() {
        let mut list = vec![];
        for i in 0..20 {
            list = touch(&list, Path::new(&format!("/p/{i}")), i);
        }
        assert_eq!(list.len(), MAX_RECENT);
        assert_eq!(list[0].path, PathBuf::from("/p/19"));
        list = touch(&list, Path::new("/p/15"), 99);
        assert_eq!(list[0].path, PathBuf::from("/p/15"));
        assert_eq!(
            list.iter().filter(|e| e.path == Path::new("/p/15")).count(),
            1
        );
        assert_eq!(list[0].name, "15");
        let list = remove(&list, Path::new("/p/15"));
        assert!(list.iter().all(|e| e.path != Path::new("/p/15")));
    }

    #[test]
    fn save_and_load_round_trip_and_bad_files_are_empty() {
        let d = std::env::temp_dir().join(format!("ekara-recent-{}", std::process::id()));
        let f = d.join("recent.json");
        let list = touch(&[], Path::new("/x/analysis"), 1);
        save(&f, &list);
        assert_eq!(load(&f), list);
        fs::write(&f, "not json").unwrap();
        assert!(load(&f).is_empty());
        let _ = fs::remove_dir_all(d);
    }
}
