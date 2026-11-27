//! Native shell: overlay window, tray menu, save file I/O.
//! Knows nothing about the game or theme — the frontend pushes all labels.

use std::{fs, path::PathBuf, sync::Mutex, thread, time::Duration};
use tauri::{
    image::Image,
    menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, State, Wry,
};

const STAT_LINES: usize = 5;

struct Tray {
    menu: Menu<Wry>,
    stats: Vec<MenuItem<Wry>>,
    refill: MenuItem<Wry>,
    toss: MenuItem<Wry>,
    wake: MenuItem<Wry>,
    update: MenuItem<Wry>,
    quit: MenuItem<Wry>,
}

fn save_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // Dev builds (`tauri dev`) keep their own save so they never touch the installed app's pet.
    let name = if cfg!(debug_assertions) { "save-dev.json" } else { "save.json" };
    Ok(dir.join(name))
}

#[tauri::command]
fn load_save(app: AppHandle) -> Result<Option<String>, String> {
    Ok(fs::read_to_string(save_path(&app)?).ok())
}

#[tauri::command]
fn write_save(app: AppHandle, json: String) -> Result<(), String> {
    let path = save_path(&app)?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| e.to_string())?;
    fs::rename(tmp, path).map_err(|e| e.to_string())
}

#[tauri::command]
fn update_tray(
    tray: State<Mutex<Tray>>,
    lines: Vec<String>,
    refill: String,
    refill_enabled: bool,
    toss: String,
    wake: String,
    wake_enabled: bool,
    update: String,
    update_enabled: bool,
    quit: String,
) -> Result<(), String> {
    // Menu labels treat '&' as a mnemonic marker; escape so theme text shows verbatim.
    let esc = |s: &str| s.replace('&', "&&");
    let t = tray.lock().unwrap();
    for (item, text) in t.stats.iter().zip(lines.iter()) {
        item.set_text(esc(text)).map_err(|e| e.to_string())?;
    }
    t.refill.set_text(esc(&refill)).map_err(|e| e.to_string())?;
    t.refill
        .set_enabled(refill_enabled)
        .map_err(|e| e.to_string())?;
    t.toss.set_text(esc(&toss)).map_err(|e| e.to_string())?;
    t.wake.set_text(esc(&wake)).map_err(|e| e.to_string())?;
    t.wake
        .set_enabled(wake_enabled)
        .map_err(|e| e.to_string())?;
    t.update.set_text(esc(&update)).map_err(|e| e.to_string())?;
    t.update
        .set_enabled(update_enabled)
        .map_err(|e| e.to_string())?;
    t.quit.set_text(esc(&quit)).map_err(|e| e.to_string())
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

fn setup_tray(app: &tauri::App) -> tauri::Result<Tray> {
    let stats = (0..STAT_LINES)
        .map(|i| MenuItem::with_id(app, format!("stat{i}"), "…", false, None::<&str>))
        .collect::<tauri::Result<Vec<_>>>()?;
    let refill = MenuItem::with_id(app, "refill", "Refill", true, None::<&str>)?;
    let toss = MenuItem::with_id(app, "toss", "Toss", true, None::<&str>)?;
    let wake = MenuItem::with_id(app, "wake", "Wake up", false, None::<&str>)?;
    let update = MenuItem::with_id(app, "update", "Check for Updates…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let dev = if cfg!(debug_assertions) { Some(dev_menu(app)?) } else { None };

    let mut items: Vec<&dyn IsMenuItem<Wry>> =
        stats.iter().map(|s| s as &dyn IsMenuItem<Wry>).collect();
    items.extend([&sep as &dyn IsMenuItem<Wry>, &refill, &toss, &wake]);
    if let Some(dev) = &dev {
        items.push(dev);
    }
    items.extend([&sep2 as &dyn IsMenuItem<Wry>, &update]);
    items.push(&quit);
    let menu = Menu::with_items(app, &items)?;

    TrayIconBuilder::with_id("main")
        .icon(Image::from_bytes(include_bytes!("../icons/tray.png"))?)
        .icon_as_template(true)
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "refill" => {
                let _ = app.emit("tray-refill", ());
            }
            "toss" => {
                let _ = app.emit("tray-toss", ());
            }
            "wake" => {
                let _ = app.emit("tray-wake", ());
            }
            "update" => {
                let _ = app.emit("tray-update", ());
            }
            id if id.starts_with("dev:") => {
                let _ = app.emit("dev", &id["dev:".len()..]);
            }
            "quit" => {
                // Frontend saves then calls quit_app; exit anyway if it doesn't answer.
                let _ = app.emit("tray-quit", ());
                let app = app.clone();
                thread::spawn(move || {
                    thread::sleep(Duration::from_millis(1500));
                    app.exit(0);
                });
            }
            _ => {}
        })
        .build(app)?;

    Ok(Tray {
        menu,
        stats,
        refill,
        toss,
        wake,
        update,
        quit,
    })
}

/// Debug builds only: a "Dev" submenu whose items are sent to the frontend as `dev` events
/// (payload = the part after "dev:"), to replay animations while tuning them.
fn dev_menu(app: &tauri::App) -> tauri::Result<Submenu<Wry>> {
    let item = |id: &str, label: &str| MenuItem::with_id(app, format!("dev:{id}"), label, true, None::<&str>);
    let intro = item("intro", "Replay entry screen")?;
    let drop_in = item("dropIn", "Replay portal drop-in")?;
    let snooze = item("snooze", "Snooze for 10 seconds")?;
    let away = item("away", "Show \"while you were away\"")?;
    let say = item("say", "Say next line")?;
    let sep = PredefinedMenuItem::separator(app)?;
    let reload = item("reload", "Reload")?;
    Submenu::with_items(app, "Dev", true, &[&intro, &drop_in, &snooze, &away, &say, &sep, &reload])
}

/// Dev-only (PET_DEV_POPUP_MENU=1): pops the tray menu under the tray icon after a few
/// seconds so screenshots can capture it without a real click.
fn dev_popup_menu(app: AppHandle, menu: Menu<Wry>) {
    thread::spawn(move || {
        thread::sleep(Duration::from_secs(4));
        let app2 = app.clone();
        let _ = app.run_on_main_thread(move || {
            let win = app2.get_webview_window("main").unwrap();
            let x = app2
                .tray_by_id("main")
                .and_then(|t| t.rect().ok().flatten())
                .map(|r| {
                    r.position
                        .to_logical::<f64>(win.scale_factor().unwrap_or(1.0))
                        .x
                })
                .unwrap_or(0.0);
            let _ = win.popup_menu_at(&menu, tauri::LogicalPosition::new(x, 0.0));
        });
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory); // no Dock icon

            let win = app.get_webview_window("main").expect("main window");
            if let Some(monitor) = win.primary_monitor()? {
                let area = monitor.work_area(); // screen minus menu bar & Dock
                win.set_position(area.position)?;
                win.set_size(area.size)?;
            }
            win.set_visible_on_all_workspaces(true)?;
            win.set_ignore_cursor_events(true)?;
            win.show()?;

            let tray = setup_tray(app)?;
            if std::env::var("PET_DEV_POPUP_MENU").is_ok() {
                dev_popup_menu(app.handle().clone(), tray.menu.clone());
            }
            app.manage(Mutex::new(tray));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            load_save,
            write_save,
            update_tray,
            quit_app
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
