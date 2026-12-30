#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, WindowEvent,
};

struct TrayState {
    tray: Mutex<Option<tauri::tray::TrayIcon>>,
}

#[tauri::command]
fn set_tray_tip(text: String, tray: tauri::State<TrayState>) {
    if let Some(t) = tray.tray.lock().unwrap().as_ref() {
        let _ = t.set_tooltip(Some(text.as_str()));
    }
}

#[tauri::command]
fn set_bar_always_on_top(on: bool, app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("bar") {
        let _ = w.set_always_on_top(on);
    }
}

#[tauri::command]
fn start_bar_drag(app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("bar") {
        let _ = w.start_dragging();
    }
}

#[tauri::command]
fn show_main_window(app: tauri::AppHandle) {
    show_main(&app);
}

#[tauri::command]
fn bar_set_pos(x: f64, y: f64, app: tauri::AppHandle) {
    // Reject absurd coordinates (e.g. -32000 parked/minimized position) so a
    // bad saved position can never push the bar off-screen permanently.
    if !(-10000.0..200000.0).contains(&x) || !(-10000.0..200000.0).contains(&y) {
        return;
    }
    if let Some(w) = app.get_webview_window("bar") {
        let _ = w.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(x, y)));
    }
}

#[tauri::command]
fn bar_get_pos(app: tauri::AppHandle) -> Option<serde_json::Value> {
    let w = app.get_webview_window("bar")?;
    if w.is_minimized().unwrap_or(false) {
        return None;
    }
    let p = w.outer_position().ok()?;
    let sf = w.scale_factor().unwrap_or(1.0);
    Some(serde_json::json!({"x": p.x as f64 / sf, "y": p.y as f64 / sf}))
}

#[tauri::command]
fn bar_preset(p: String, app: tauri::AppHandle) {
    let (Some(w), Ok(Some(mon))) = (app.get_webview_window("bar"), app.primary_monitor())
    else {
        return;
    };
    let sf = mon.scale_factor();
    let sw = mon.size().width as f64 / sf;
    let sh = mon.size().height as f64 / sf;
    let sz = w.outer_size().ok();
    let (bw, bh) = sz
        .map(|s| (s.width as f64 / sf, s.height as f64 / sf))
        .unwrap_or((460.0, 48.0));
    let (hx, vy) = match p.as_str() {
        "tl" => (12.0, 12.0),
        "tc" => ((sw - bw) / 2.0, 12.0),
        "tr" => (sw - bw - 12.0, 12.0),
        "bl" => (12.0, sh - bh - 56.0),
        "bc" => ((sw - bw) / 2.0, sh - bh - 56.0),
        "br" => (sw - bw - 12.0, sh - bh - 56.0),
        _ => return,
    };
    let _ = w.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(hx, vy)));
}

#[tauri::command]
fn bar_set_visible(on: bool, app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("bar") {
        if on {
            let _ = w.unminimize();
            let _ = w.show();
        } else {
            let _ = w.hide();
        }
    }
}

#[tauri::command]
fn bar_toggle(app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("bar") {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
        } else {
            let _ = w.show();
        }
    }
}

#[tauri::command]
fn bar_is_visible(app: tauri::AppHandle) -> bool {
    app.get_webview_window("bar")
        .map(|w| w.is_visible().unwrap_or(false))
        .unwrap_or(false)
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn bar_size(width: f64, height: f64, app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("bar") {
        let _ = w.set_size(tauri::Size::Logical(tauri::LogicalSize::new(width, height)));
    }
}

// ---------- auto file-backup folder ----------

const BK_PREFIX: &str = "npcal-auto-";

fn bk_cfg_file(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|d| d.join("backup_dir.txt"))
}

fn bk_dir(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    let f = bk_cfg_file(app)?;
    let s = std::fs::read_to_string(f).ok()?;
    let s = s.trim();
    if s.is_empty() {
        None
    } else {
        Some(std::path::PathBuf::from(s))
    }
}

#[tauri::command]
fn backup_dir(app: tauri::AppHandle) -> Option<String> {
    bk_dir(&app).map(|p| p.display().to_string())
}

#[tauri::command]
fn pick_backup_dir(window: tauri::WebviewWindow, app: tauri::AppHandle) -> Option<String> {
    let dir = rfd::FileDialog::new()
        .set_parent(&window)
        .pick_folder()?;
    if !dir.is_dir() {
        return None;
    }
    if let Some(f) = bk_cfg_file(&app) {
        if let Some(parent) = f.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&f, dir.display().to_string());
    }
    Some(dir.display().to_string())
}

#[tauri::command]
fn clear_backup_dir(app: tauri::AppHandle) -> bool {
    if let Some(f) = bk_cfg_file(&app) {
        let _ = std::fs::remove_file(f);
    }
    true
}

#[tauri::command]
fn write_backup(
    filename: String,
    content: String,
    keep: usize,
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    let name_ok = filename.starts_with(BK_PREFIX)
        && filename.ends_with(".json")
        && filename.len() <= 80
        && !filename
            .chars()
            .any(|c| c == '/' || c == '\\' || c == ':' || c.is_control());
    if !name_ok {
        return Err("invalid backup filename".into());
    }
    let dir = bk_dir(&app).ok_or("no backup folder chosen")?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(&filename);
    std::fs::write(&path, content.as_bytes()).map_err(|e| e.to_string())?;

    // Prune only our own auto-backup files; anything else in the folder is left alone.
    let mut autos: Vec<String> = std::fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with(BK_PREFIX) && n.ends_with(".json"))
        .collect();
    autos.sort();
    for old in autos.iter().take(autos.len().saturating_sub(keep.max(1))) {
        let _ = std::fs::remove_file(dir.join(old));
    }
    Ok(serde_json::json!({"ok": true, "path": path.display().to_string()}))
}

fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

// Windows login autostart is opt-in; no registry write happens during setup.
#[cfg(windows)]
fn autostart_enabled() -> bool {
    std::process::Command::new("reg")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            "/v",
            "NepaliCalendar",
        ])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[cfg(not(windows))]
fn autostart_enabled() -> bool {
    false
}

#[tauri::command]
fn autostart_status() -> serde_json::Value {
    serde_json::json!({"supported": cfg!(windows), "enabled": autostart_enabled()})
}

#[tauri::command]
fn set_autostart(enabled: bool) -> Result<bool, String> {
    #[cfg(windows)]
    {
        if !enabled && !autostart_enabled() {
            return Ok(false);
        }
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let command = format!("\"{}\" --hidden", exe.display());
        let output = if enabled {
            std::process::Command::new("reg")
                .args([
                    "add",
                    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                    "/v",
                    "NepaliCalendar",
                    "/t",
                    "REG_SZ",
                    "/d",
                    &command,
                    "/f",
                ])
                .output()
        } else {
            std::process::Command::new("reg")
                .args([
                    "delete",
                    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                    "/v",
                    "NepaliCalendar",
                    "/f",
                ])
                .output()
        }
        .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
        }
        return Ok(autostart_enabled());
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Err("Windows login autostart is not supported on this platform".into())
    }
}

fn main() {
    let start_hidden = std::env::args().any(|a| a == "--hidden");

    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            set_tray_tip,
            autostart_status,
            set_autostart,
            set_bar_always_on_top,
            start_bar_drag,
            show_main_window,
            bar_set_pos,
            bar_get_pos,
            bar_preset,
            bar_set_visible,
            bar_toggle,
            bar_is_visible,
            bar_size,
            quit_app,
            backup_dir,
            pick_backup_dir,
            clear_backup_dir,
            write_backup
        ])
        .manage(TrayState {
            tray: Mutex::new(None),
        })
        .setup(move |app| {
            let show = MenuItem::with_id(app, "show", "Show Nepali Calendar", true, None::<&str>)?;
            let bar = MenuItem::with_id(app, "bar", "Show / hide date bar", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &bar, &quit])?;

            let tray_icon =
                tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png"))
                    .expect("tray icon");
            let tray = TrayIconBuilder::new()
                .icon(tray_icon)
                .menu(&menu)
                .tooltip("Nepali Calendar")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, ev| match ev.id.as_ref() {
                    "show" => show_main(app),
                    "bar" => {
                        if let Some(w) = app.get_webview_window("bar") {
                            if w.is_visible().unwrap_or(false) {
                                let _ = w.hide();
                            } else {
                                let _ = w.show();
                            }
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = ev
                    {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            app.state::<TrayState>().tray.lock().unwrap().replace(tray);

            // Default the floating bar to the bottom-right corner, just above the taskbar.
            if let Some(b) = app.get_webview_window("bar") {
                if let Ok(Some(mon)) = app.primary_monitor() {
                    let sf = mon.scale_factor();
                    let pos = tauri::Position::Logical(tauri::LogicalPosition::new(
                        (mon.size().width as f64 / sf) - 460.0 - 12.0,
                        (mon.size().height as f64 / sf) - 48.0 - 64.0,
                    ));
                    let _ = b.set_position(pos);
                }
            }

            let win = app.get_webview_window("main").expect("main window");
            if start_hidden {
                let _ = win.hide();
                if let Some(b) = app.get_webview_window("bar") {
                    let _ = b.hide();
                }
            }
            // Minimize button -> hide to tray instead of taskbar.
            let win2 = win.clone();
            win.on_window_event(move |event| {
                if let WindowEvent::Resized(size) = event {
                    if size.width == 0 && size.height == 0 {
                        let _ = win2.hide();
                    }
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
