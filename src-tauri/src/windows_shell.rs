use std::{ffi::OsStr, fs, os::windows::ffi::OsStrExt, path::{Path, PathBuf}, ptr};

#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteW(hwnd: isize, verb: *const u16, file: *const u16, params: *const u16,
                     directory: *const u16, show: i32) -> isize;
}
#[link(name = "user32")]
extern "system" { fn LockWorkStation() -> i32; }

pub fn apps() -> Vec<PathBuf> {
    fn scan(dir: &Path, apps: &mut Vec<PathBuf>) {
        let Ok(entries) = fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                scan(&path, apps);
            } else if kind.is_file() && path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("lnk")) {
                apps.push(path);
            }
        }
    }
    let mut apps = Vec::new();
    for root in ["APPDATA", "ProgramData"].into_iter().filter_map(std::env::var_os) {
        scan(&PathBuf::from(root).join(r"Microsoft\Windows\Start Menu\Programs"), &mut apps);
    }
    apps.sort_by_cached_key(|p| p.file_stem().unwrap_or_default().to_string_lossy().to_lowercase());
    apps
}

pub fn run(kind: &str, target: &str) -> Result<(), String> {
    let item = match kind {
        "lock" => return if unsafe { LockWorkStation() } != 0 { Ok(()) }
                         else { Err(std::io::Error::last_os_error().to_string()) },
        "screenshot" => "ms-screenclip:",
        "url" if target.starts_with("https://") || target.starts_with("http://") => target,
        "app" if apps().iter().any(|p| p == Path::new(target)) => target,
        _ => return Err("Unknown shortcut or missing Start Menu entry".into()),
    };
    if item.contains('\0') { return Err("Invalid shortcut".into()); }
    let wide: Vec<u16> = OsStr::new(item).encode_wide().chain(Some(0)).collect();
    let result = unsafe { ShellExecuteW(0, ptr::null(), wide.as_ptr(), ptr::null(), ptr::null(), 1) };
    if result > 32 { Ok(()) } else { Err(format!("Windows could not open the shortcut ({result})")) }
}

/// Read the current output level. This meter exposes amplitude without recording any samples.
pub fn output_active() -> bool {
    use windows::Win32::{
        Media::Audio::{eMultimedia, eRender, Endpoints::IAudioMeterInformation, IMMDeviceEnumerator, MMDeviceEnumerator},
        System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED},
    };
    unsafe {
        let init = CoInitializeEx(None, COINIT_MULTITHREADED);
        let peak = (|| -> windows::core::Result<f32> {
            let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let device = devices.GetDefaultAudioEndpoint(eRender, eMultimedia)?;
            let meter: IAudioMeterInformation = device.Activate(CLSCTX_ALL, None)?;
            meter.GetPeakValue()
        })();
        if init.is_ok() { CoUninitialize(); }
        peak.unwrap_or_default() > 0.0001
    }
}
