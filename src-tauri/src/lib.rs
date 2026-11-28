//! Native shell: overlay window, tray menu, save file I/O.
//! Knows nothing about the game or theme — the frontend pushes all labels.

use hmac::{Hmac, Mac};
use sha2::Sha256;
use std::{fs, path::PathBuf, process::Command, sync::Mutex, thread, time::Duration};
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

// ---- signed saves: the file is {"save": "<game json>", "sig": "<hex HMAC-SHA256 of it>"} -------
// Stops casual editing of the save (e.g. bumping coins). The key is baked in at build time (build.rs).
type HmacSha256 = Hmac<Sha256>;
const SAVE_KEY_A: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/save_key_a.bin"));
const SAVE_KEY_B: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/save_key_b.bin"));

fn save_mac() -> HmacSha256 {
    let key: Vec<u8> = SAVE_KEY_A.iter().zip(SAVE_KEY_B).map(|(a, b)| a ^ b).collect();
    HmacSha256::new_from_slice(&key).expect("any key length works")
}

/// What `load_save` found. status: "none" (no save), "ok" (signature checks out), "unsigned" (plain
/// JSON from before signing existed), "tampered" (bad or missing signature). `json` is the game state
/// whenever it could be read, even if tampered, so the game can keep harmless parts (pet position…).
fn loaded(status: &str, json: Option<String>) -> serde_json::Value {
    serde_json::json!({ "status": status, "json": json })
}

/// Sign game JSON into the save-file text.
fn sign_save(json: &str) -> String {
    let mut mac = save_mac();
    mac.update(json.as_bytes());
    serde_json::json!({ "save": json, "sig": hex::encode(mac.finalize().into_bytes()) }).to_string()
}

/// Check save-file text: {status, json} as described on `loaded`.
fn check_save(text: &str) -> serde_json::Value {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return loaded("tampered", None);
    };
    match (value.get("save").and_then(|v| v.as_str()), value.get("sig").and_then(|v| v.as_str())) {
        (Some(save), Some(sig)) => {
            let mut mac = save_mac();
            mac.update(save.as_bytes());
            let ok = hex::decode(sig).map(|s| mac.verify_slice(&s).is_ok()).unwrap_or(false); // constant-time compare
            loaded(if ok { "ok" } else { "tampered" }, Some(save.to_string()))
        }
        _ if value.get("saveVersion").is_some() => loaded("unsigned", Some(text.to_string())),
        _ => loaded("tampered", None),
    }
}

#[tauri::command]
fn load_save(app: AppHandle) -> Result<serde_json::Value, String> {
    match fs::read_to_string(save_path(&app)?) {
        Ok(text) => Ok(check_save(&text)),
        Err(_) => Ok(loaded("none", None)),
    }
}

#[tauri::command]
fn write_save(app: AppHandle, json: String) -> Result<(), String> {
    let path = save_path(&app)?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, sign_save(&json)).map_err(|e| e.to_string())?;
    fs::rename(tmp, path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod save_tests {
    use super::*;

    #[test]
    fn signed_save_round_trips() {
        let json = r#"{"saveVersion":5,"currency":12}"#;
        let r = check_save(&sign_save(json));
        assert_eq!(r["status"], "ok");
        assert_eq!(r["json"], json);
    }

    #[test]
    fn edited_save_is_caught() {
        let file = sign_save(r#"{"saveVersion":5,"currency":12}"#).replace("12", "999999");
        let r = check_save(&file);
        assert_eq!(r["status"], "tampered");
        assert!(r["json"].as_str().unwrap().contains("999999")); // still readable, to keep harmless parts
    }

    #[test]
    fn plain_and_garbage_files() {
        assert_eq!(check_save(r#"{"saveVersion":4,"currency":3}"#)["status"], "unsigned");
        assert_eq!(check_save("not json")["status"], "tampered");
        assert_eq!(check_save(r#"{"save":"{}","sig":"zz"}"#)["status"], "tampered");
    }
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

// ---- pie-menu shortcuts: launch an app or website, lock the screen, screenshot to the clipboard ----

/// Installed apps ({name, path}), sorted by name: the usual app folders plus one level of subfolders
/// (Utilities, vendor folders like "Microsoft Office").
#[tauri::command]
fn list_apps() -> Vec<serde_json::Value> {
    let home = std::env::var("HOME").unwrap_or_default();
    let roots = [
        "/Applications".to_string(),
        "/System/Applications".to_string(),
        format!("{home}/Applications"),
    ];
    let mut apps: Vec<(String, String)> = Vec::new();
    fn scan(dir: &std::path::Path, depth: u8, apps: &mut Vec<(String, String)>) {
        let Ok(entries) = fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().is_some_and(|e| e == "app") {
                let name = path.file_stem().unwrap_or_default().to_string_lossy().to_string();
                apps.push((name, path.to_string_lossy().to_string()));
            } else if depth > 0 && path.is_dir() {
                scan(&path, depth - 1, apps);
            }
        }
    }
    for root in &roots {
        scan(std::path::Path::new(root), 1, &mut apps);
    }
    apps.sort_by_key(|(name, _)| name.to_lowercase());
    apps.dedup_by(|a, b| a.0 == b.0); // same app in two places: keep the first
    apps.into_iter()
        .map(|(name, path)| serde_json::json!({ "name": name, "path": path }))
        .collect()
}

/// Finder icons for files/apps, as base64 PNGs (96 px; "" where it failed), in the same order.
/// One JXA run draws them all, so a whole list costs one process (~10 ms per icon).
#[tauri::command]
async fn app_icons(paths: Vec<String>) -> Result<Vec<String>, String> {
    const SCRIPT: &str = r#"
ObjC.import('AppKit');
function run(argv) {
  var size = 96, out = [], ws = $.NSWorkspace.sharedWorkspace;
  for (var i = 0; i < argv.length; i++) {
    try {
      var img = ws.iconForFile(argv[i]);
      var rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, size, size, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0);
      $.NSGraphicsContext.saveGraphicsState;
      $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep));
      img.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, size, size), $.NSZeroRect, $.NSCompositingOperationCopy, 1);
      $.NSGraphicsContext.restoreGraphicsState;
      out.push(rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $()).base64EncodedStringWithOptions(0).js);
    } catch (e) { out.push(""); }
  }
  return out.join("\n");
}"#;
    if paths.is_empty() {
        return Ok(vec![]);
    }
    let out = Command::new("osascript")
        .args(["-l", "JavaScript", "-e", SCRIPT])
        .args(&paths)
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).to_string());
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut icons: Vec<String> = text.trim_end_matches('\n').split('\n').map(str::to_string).collect();
    icons.resize(paths.len(), String::new());
    Ok(icons)
}

/// Lock the screen right away (like Ctrl-Cmd-Q). Uses the login framework's SACLockScreenImmediate,
/// which needs no Accessibility permission; falls back to sleeping the display.
#[cfg(target_os = "macos")]
fn lock_screen() -> Result<(), String> {
    use std::ffi::{c_char, c_int, c_void, CStr};
    extern "C" {
        fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    }
    const LOGIN: &CStr = c"/System/Library/PrivateFrameworks/login.framework/Versions/Current/login";
    unsafe {
        let lib = dlopen(LOGIN.as_ptr(), 1 /* RTLD_LAZY */);
        if !lib.is_null() {
            let sym = dlsym(lib, c"SACLockScreenImmediate".as_ptr());
            if !sym.is_null() {
                let lock: extern "C" fn() -> c_int = std::mem::transmute(sym);
                lock();
                return Ok(());
            }
        }
    }
    Command::new("pmset").arg("displaysleepnow").spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(not(target_os = "macos"))]
fn lock_screen() -> Result<(), String> {
    Err("not supported on this platform".into())
}

/// Run a pie-menu shortcut. kind: "app" (target = .app path), "url" (http/https only), "lock",
/// "screenshot" (pick an area, copied to the clipboard, like Ctrl-Shift-Cmd-4).
#[tauri::command]
fn run_shortcut(kind: String, target: Option<String>) -> Result<(), String> {
    let target = target.unwrap_or_default();
    let spawned = match kind.as_str() {
        "app" if target.ends_with(".app") && std::path::Path::new(&target).exists() => {
            Command::new("open").arg("-a").arg(&target).spawn()
        }
        "url" if target.starts_with("https://") || target.starts_with("http://") => {
            Command::new("open").arg(&target).spawn()
        }
        "lock" => return lock_screen(),
        "screenshot" => Command::new("screencapture").args(["-i", "-c"]).spawn(),
        _ => return Err(format!("can't run {kind} shortcut: {target}")),
    };
    spawned.map(|_| ()).map_err(|e| e.to_string())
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
    let coins = item("coins", "+100 coins")?;
    let sep = PredefinedMenuItem::separator(app)?;
    let reload = item("reload", "Reload")?;
    Submenu::with_items(app, "Dev", true, &[&intro, &drop_in, &snooze, &away, &say, &coins, &sep, &reload])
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
            list_apps,
            app_icons,
            run_shortcut,
            quit_app
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(all(test, target_os = "macos"))]
mod shortcut_tests {
    use super::*;

    #[test]
    fn finds_apps_and_their_icons() {
        let apps = list_apps();
        let calc = apps.iter().find(|a| a["name"] == "Calculator").expect("Calculator is listed");
        let path = calc["path"].as_str().unwrap().to_string();
        let icons = tauri::async_runtime::block_on(app_icons(vec![path, "/nope.app".into()])).unwrap();
        assert_eq!(icons.len(), 2);
        assert!(icons[0].len() > 1000, "a real PNG");
    }

    #[test]
    fn refuses_odd_targets() {
        assert!(run_shortcut("url".into(), Some("file:///etc/passwd".into())).is_err());
        assert!(run_shortcut("app".into(), Some("/bin/sh".into())).is_err());
        assert!(run_shortcut("rm".into(), None).is_err());
    }
}
