//! The native menu bar.
//!
//! Shortcuts are chosen so none is taken from the notebook (⌘K palette, ⌘S save, ⌘/Ctrl+Enter
//! run, Shift+Enter, the CodeMirror editing keys such as ⌘Z, ⌘D, ⌘F, ⌘/, ⌘[ and ⌘]):
//!
//! | item            | macOS | Linux / Windows |
//! |-----------------|-------|-----------------|
//! | Settings…       | ⌘,    | Ctrl+,          |
//! | New Project…    | ⇧⌘N   | Ctrl+Shift+N    |
//! | Open Project…   | ⌘O    | Ctrl+O          |
//! | Close Window    | ⌘W    | Ctrl+W          |
//! | Quit            | ⌘Q    | Ctrl+Q          |
//!
//! On macOS the Edit menu has Cut, Copy, Paste and Select All (without them the web view
//! gets no clipboard shortcuts), but no Undo/Redo items: ⌘Z and ⇧⌘Z go straight to the
//! notebook editor's own history. Linux and Windows web views handle editing keys
//! themselves, so they get no Edit menu (its accelerators would take the keys away).

use std::path::PathBuf;

use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Wry};

use crate::recent::RecentEntry;

pub const NEW_PROJECT: &str = "new-project";
pub const OPEN_PROJECT: &str = "open-project";
pub const CLEAR_RECENT: &str = "clear-recent";
pub const CLOSE_WINDOW: &str = "close-window";
pub const SETTINGS: &str = "settings";
pub const QUIT: &str = "quit";
pub const SHOW_LOGS: &str = "show-logs";
pub const WEBSITE: &str = "website";
pub const RECENT_PREFIX: &str = "recent:";
pub const WEBSITE_URL: &str = "https://github.com/beamaia/ekara-workbench";

pub struct MenuHandles {
    pub recent: Submenu<Wry>,
}

fn about(app: &AppHandle) -> tauri::Result<PredefinedMenuItem<Wry>> {
    let pkg = app.package_info();
    PredefinedMenuItem::about(
        app,
        Some("About Ekara"),
        Some(AboutMetadata {
            name: Some("Ekara".into()),
            version: Some(pkg.version.to_string()),
            short_version: Some(pkg.version.to_string()),
            comments: Some("Local-first notebooks and agents for data and ML work.".into()),
            license: Some("Apache-2.0".into()),
            website: Some(WEBSITE_URL.into()),
            website_label: Some("Ekara on GitHub".into()),
            copyright: Some("Apache-2.0. Bundles uv (MIT / Apache-2.0).".into()),
            ..Default::default()
        }),
    )
}

pub fn build(app: &AppHandle, recent: &[RecentEntry]) -> tauri::Result<(Menu<Wry>, MenuHandles)> {
    let settings = MenuItem::with_id(app, SETTINGS, "Settings…", true, Some("CmdOrCtrl+,"))?;
    let new_project = MenuItem::with_id(
        app,
        NEW_PROJECT,
        "New Project…",
        true,
        Some("CmdOrCtrl+Shift+N"),
    )?;
    let open_project = MenuItem::with_id(
        app,
        OPEN_PROJECT,
        "Open Project…",
        true,
        Some("CmdOrCtrl+O"),
    )?;
    let recent_menu = Submenu::with_id(app, "recent", "Open Recent", true)?;
    fill_recent(app, &recent_menu, recent)?;
    let close = MenuItem::with_id(app, CLOSE_WINDOW, "Close Window", true, Some("CmdOrCtrl+W"))?;
    let quit = MenuItem::with_id(app, QUIT, "Quit Ekara", true, Some("CmdOrCtrl+Q"))?;
    let sep = || PredefinedMenuItem::separator(app);
    let show_logs = MenuItem::with_id(app, SHOW_LOGS, "Show Logs", true, None::<&str>)?;
    let website = MenuItem::with_id(app, WEBSITE, "Ekara on GitHub", true, None::<&str>)?;

    let menu = Menu::new(app)?;
    #[cfg(target_os = "macos")]
    {
        let app_menu = Submenu::with_items(
            app,
            "Ekara",
            true,
            &[
                &about(app)?,
                &sep()?,
                &settings,
                &sep()?,
                &PredefinedMenuItem::services(app, None)?,
                &sep()?,
                &PredefinedMenuItem::hide(app, None)?,
                &PredefinedMenuItem::hide_others(app, None)?,
                &PredefinedMenuItem::show_all(app, None)?,
                &sep()?,
                &quit,
            ],
        )?;
        let file = Submenu::with_items(
            app,
            "File",
            true,
            &[&new_project, &open_project, &recent_menu, &sep()?, &close],
        )?;
        let edit = Submenu::with_items(
            app,
            "Edit",
            true,
            &[
                &PredefinedMenuItem::cut(app, None)?,
                &PredefinedMenuItem::copy(app, None)?,
                &PredefinedMenuItem::paste(app, None)?,
                &PredefinedMenuItem::select_all(app, None)?,
            ],
        )?;
        let view = Submenu::with_items(
            app,
            "View",
            true,
            &[&PredefinedMenuItem::fullscreen(app, None)?],
        )?;
        let window = Submenu::with_items(
            app,
            "Window",
            true,
            &[
                &PredefinedMenuItem::minimize(app, None)?,
                &PredefinedMenuItem::maximize(app, None)?,
            ],
        )?;
        let help = Submenu::with_items(app, "Help", true, &[&website, &show_logs])?;
        menu.append_items(&[&app_menu, &file, &edit, &view, &window, &help])?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let file = Submenu::with_items(
            app,
            "File",
            true,
            &[
                &new_project,
                &open_project,
                &recent_menu,
                &sep()?,
                &settings,
                &sep()?,
                &close,
                &quit,
            ],
        )?;
        let help = Submenu::with_items(
            app,
            "Help",
            true,
            &[&website, &show_logs, &sep()?, &about(app)?],
        )?;
        menu.append_items(&[&file, &help])?;
    }
    Ok((
        menu,
        MenuHandles {
            recent: recent_menu,
        },
    ))
}

/// Replaces the items of the Open Recent submenu.
pub fn fill_recent(
    app: &AppHandle,
    submenu: &Submenu<Wry>,
    recent: &[RecentEntry],
) -> tauri::Result<()> {
    for item in submenu.items()? {
        submenu.remove(&item)?;
    }
    if recent.is_empty() {
        submenu.append(&MenuItem::with_id(
            app,
            "recent-none",
            "No Recent Projects",
            false,
            None::<&str>,
        )?)?;
        return Ok(());
    }
    for (i, e) in recent.iter().enumerate() {
        let label = format!(
            "{}  —  {}",
            e.name,
            e.path
                .parent()
                .map(|p| p.display().to_string())
                .unwrap_or_default()
        );
        submenu.append(&MenuItem::with_id(
            app,
            format!("{RECENT_PREFIX}{i}"),
            label,
            true,
            None::<&str>,
        )?)?;
    }
    submenu.append(&PredefinedMenuItem::separator(app)?)?;
    submenu.append(&MenuItem::with_id(
        app,
        CLEAR_RECENT,
        "Clear Recent",
        true,
        None::<&str>,
    )?)?;
    Ok(())
}

/// The recent entry a `recent:N` menu id points at.
pub fn recent_index(id: &str) -> Option<usize> {
    id.strip_prefix(RECENT_PREFIX)?.parse().ok()
}

pub fn recent_path(recent: &[RecentEntry], id: &str) -> Option<PathBuf> {
    recent.get(recent_index(id)?).map(|e| e.path.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recent_ids() {
        assert_eq!(recent_index("recent:3"), Some(3));
        assert_eq!(recent_index("recent:x"), None);
        assert_eq!(recent_index("open-project"), None);
    }
}
