use crate::{errors::LauncherError, helpers, injector, samp};
use log::{error, info, warn};
use md5::compute;
use sevenz_rust::decompress_file;
use std::fs::File;
use std::io::Read;
use std::path::Path;

#[tauri::command]
pub async fn inject(
    app_handle: tauri::AppHandle,
    name: &str,
    ip: &str,
    port: i32,
    exe: &str,
    dll: &str,
    omp_file: &str,
    password: &str,
    custom_game_exe: &str,
    debug: bool,
    debug_detailed: bool,
    text_fix: bool,
    windowed_mode: bool,
) -> std::result::Result<(), String> {
    let actual_omp_file = if *crate::NO_OMP_FLAG.lock().unwrap() {
        ""
    } else {
        omp_file
    };

    #[cfg(not(target_os = "windows"))]
    let injector_path = app_handle
        .path_resolver()
        .app_local_data_dir()
        .map(|d| d.join("injector.exe"));

    #[cfg(target_os = "windows")]
    let injector_path: Option<std::path::PathBuf> = {
        let _ = &app_handle; // (only the Wine injector's path needs it)
        None
    };
    crate::ipc::ensure_listening();

    match injector::run_samp(
        name,
        ip,
        port,
        exe,
        dll,
        actual_omp_file,
        password,
        custom_game_exe,
        injector_path.as_deref(),
        debug,
        debug_detailed,
        text_fix,
        windowed_mode,
    )
    .await
    {
        Ok(_) => Ok(()),
        Err(e) => {
            log::warn!("{}", e);
            match e {
                LauncherError::AccessDenied(_) => {
                    return Err("need_admin".to_string());
                }
                _ => return Err(e.to_string()),
            }
        }
    }
}

#[tauri::command]
pub fn get_gtasa_path_from_samp() -> String {
    samp::get_gtasa_path()
}

// Commands that scan the bottles or read files are async: Tauri runs those off
// the main thread, so they never hold up the window (at startup or later).
#[tauri::command]
pub async fn get_gtasa_path_for_bottle(bottle_name: String, custom_game_exe: Option<String>) -> String {
    samp::get_gtasa_path_for_bottle(&bottle_name, custom_game_exe.as_deref().unwrap_or(""))
}

/// Which GTA San Andreas the game folder's exe is (1.0 US, or one that needs a
/// downgrade). Hashes the exe the first time it's seen (async: off the main
/// thread), then answers from a cache until the exe changes.
#[tauri::command]
pub async fn identify_game_exe(
    game_path: String,
    custom_game_exe: Option<String>,
) -> samp::GameExeEdition {
    samp::identify_game_exe(&game_path, custom_game_exe.as_deref().unwrap_or(""))
}

#[tauri::command]
pub fn get_model_cache_folder() -> std::result::Result<String, String> {
    samp::get_model_cache_folder()
}

#[tauri::command]
pub fn set_model_cache_folder(folder: String) -> std::result::Result<String, String> {
    samp::set_model_cache_folder(folder)
}

#[tauri::command]
pub fn get_nickname_from_samp() -> String {
    samp::get_nickname()
}

#[tauri::command]
pub fn rerun_as_admin() -> std::result::Result<String, String> {
    let exe_path = std::env::current_exe()
        .map_err(|_| "Failed to get current executable path".to_string())?
        .into_os_string()
        .into_string()
        .map_err(|_| "Failed to convert path to string".to_string())?;

    runas::Command::new(exe_path)
        .arg("")
        .status()
        .map_err(|_| "Failed to restart as administrator".to_string())?;

    Ok("SUCCESS".to_string())
}

#[tauri::command]
pub fn get_samp_favorite_list() -> String {
    samp::get_samp_favorite_list()
}

#[tauri::command]
pub fn resolve_hostname(hostname: String) -> std::result::Result<String, String> {
    helpers::resolve_hostname_to_ipv4(&hostname)
}

#[tauri::command]
pub fn is_wine() -> bool {
    #[cfg(windows)]
    return crate::wine::is_wine();
    #[cfg(not(windows))]
    false
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub fn is_process_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

    unsafe {
        let handle: HANDLE = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle != 0 {
            CloseHandle(handle);
            true
        } else {
            false
        }
    }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub fn is_process_alive(pid: u32) -> bool {
    use sysinfo::{Pid, System};

    let mut sys = System::new();
    sys.refresh_processes();
    sys.process(Pid::from_u32(pid)).is_some()
}

/// Kill every running GTA SA instance. Used by the launch overlay's Cancel
/// button and to enforce a single game at a time. Returns how many.
#[tauri::command]
pub fn kill_game() -> u32 {
    crate::injector::cancel_launches();
    helpers::kill_game_processes()
}

/// True if a GTA SA process is currently alive (native or under Wine). The
/// frontend polls this after a launch to confirm the game came up, instead of
/// relying on a fixed timeout.
#[tauri::command]
pub fn is_game_running() -> bool {
    use sysinfo::System;
    let mut sys = System::new();
    sys.refresh_processes();
    sys.processes().values().any(|p| helpers::is_game_process(p))
}

/// Bring the running game to the front, behind which the launcher drops back.
/// Wine turns the game process into a regular macOS app once it shows its
/// window; until then there is nothing to raise, so this returns false and the
/// caller retries. Not async: Tauri v1 runs sync commands on the main thread,
/// which AppKit's activation calls need.
#[tauri::command]
pub fn focus_game_window() -> bool {
    #[cfg(target_os = "macos")]
    {
        use objc::runtime::{Object, BOOL, NO};
        use objc::{class, msg_send, sel, sel_impl};
        use sysinfo::System;

        // NSApplicationActivationPolicyRegular / NSApplicationActivateAllWindows.
        const POLICY_REGULAR: i64 = 0;
        const ACTIVATE_ALL_WINDOWS: u64 = 1;

        let mut sys = System::new();
        sys.refresh_processes();
        for (pid, process) in sys.processes() {
            if !helpers::is_game_process(process) {
                continue;
            }
            unsafe {
                let app: *mut Object = msg_send![
                    class!(NSRunningApplication),
                    runningApplicationWithProcessIdentifier: pid.as_u32() as i32
                ];
                if app.is_null() {
                    continue;
                }
                let policy: i64 = msg_send![app, activationPolicy];
                if policy != POLICY_REGULAR {
                    continue;
                }
                // macOS 14+ only lets an app take focus that the active app
                // (the launcher) yields to it.
                let ns_app: *mut Object = msg_send![class!(NSApplication), sharedApplication];
                let can_yield: BOOL =
                    msg_send![ns_app, respondsToSelector: sel!(yieldActivationToApplication:)];
                if can_yield != NO {
                    let _: () = msg_send![ns_app, yieldActivationToApplication: app];
                }
                let _: BOOL = msg_send![app, activateWithOptions: ACTIVATE_ALL_WINDOWS];
                return true;
            }
        }
        false
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

#[derive(serde::Serialize)]
pub struct MacosHealth {
    /// CrossOver is installed and its launch tool is available.
    crossover: bool,
    /// A GTA SA executable was found (auto-detected or via the SA-MP key).
    game_exe: bool,
    /// The Rockstar Games Launcher bottle is present.
    rockstar_launcher: bool,
    /// The detected game directory (empty if none).
    game_path: String,
    /// Name of the CrossOver bottle that was matched (empty if none).
    bottle: String,
}

/// List the CrossOver bottle names (folders under .../CrossOver/Bottles).
#[tauri::command]
pub async fn list_bottles() -> Vec<String> {
    use std::path::PathBuf;
    let mut names = Vec::new();
    if let Ok(home) = std::env::var("HOME") {
        let bottles =
            PathBuf::from(&home).join("Library/Application Support/CrossOver/Bottles");
        if let Ok(entries) = std::fs::read_dir(&bottles) {
            for e in entries.flatten() {
                if e.path().is_dir() {
                    if let Some(name) = e.file_name().to_str() {
                        if !name.starts_with('.') {
                            names.push(name.to_string());
                        }
                    }
                }
            }
        }
    }
    names.sort();
    names
}

/// Health/status check for the macOS setup, surfaced in Settings.
/// `bottle_name` overrides the bottle to look in; empty = auto-scan all.
/// `custom_game_exe` (Settings → Advanced) is the exe name to look for first.
#[tauri::command]
pub async fn get_macos_health(bottle_name: String, custom_game_exe: Option<String>) -> MacosHealth {
    use std::path::PathBuf;
    let custom_game_exe = custom_game_exe.unwrap_or_default();

    let crossover = Path::new("/Applications/CrossOver.app").is_dir()
        && Path::new(
            "/Applications/CrossOver.app/Contents/SharedSupport/CrossOver/bin/cxstart",
        )
        .exists();

    // The Rockstar Games Launcher lives inside a CrossOver bottle. Use the
    // user-provided bottle name if set, otherwise find the bottle that has it.
    let mut rockstar_launcher = false;
    let mut bottle = String::new();
    let mut game_path = String::new();
    if let Ok(home) = std::env::var("HOME") {
        let bottles =
            PathBuf::from(&home).join("Library/Application Support/CrossOver/Bottles");
        let has_rgl =
            |b: &Path| b.join("drive_c/Program Files/Rockstar Games/Launcher").is_dir();

        if !bottle_name.is_empty() {
            let b = bottles.join(&bottle_name);
            if b.is_dir() {
                bottle = bottle_name.clone();
                rockstar_launcher = has_rgl(&b);
                game_path = samp::get_gtasa_path_for_bottle(&bottle_name, &custom_game_exe);
            }
        } else if let Ok(entries) = std::fs::read_dir(&bottles) {
            game_path = samp::get_gtasa_path_for_bottle("", &custom_game_exe);
            for e in entries.flatten() {
                let entry_path = e.path();
                if !game_path.is_empty() && Path::new(&game_path).starts_with(&entry_path) {
                    bottle = e.file_name().to_string_lossy().to_string();
                    rockstar_launcher = has_rgl(&entry_path);
                    break;
                }
            }
            // No bottle has the game in a known folder: take the one with the
            // Rockstar Games Launcher, and look for the game in it too.
            if bottle.is_empty() {
                if let Ok(entries) = std::fs::read_dir(&bottles) {
                    for e in entries.flatten() {
                        if has_rgl(&e.path()) {
                            bottle = e.file_name().to_string_lossy().to_string();
                            rockstar_launcher = true;
                            game_path = samp::get_gtasa_path_for_bottle(&bottle, &custom_game_exe);
                            break;
                        }
                    }
                }
            }
        }
    }
    let game_exe = !game_path.is_empty();

    MacosHealth {
        crossover,
        game_exe,
        rockstar_launcher,
        game_path,
        bottle,
    }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn prepare_macos_samp_files(
    gtasa_dir: String,
    dll: String,
    omp_file: String,
    custom_game_exe: String,
) -> std::result::Result<(), String> {
    use std::path::PathBuf;

    let game_dir = PathBuf::from(&gtasa_dir);
    if samp::game_exe_in(&game_dir, &custom_game_exe).is_none() {
        return Err(format!("game_not_found: {}", game_dir.display()));
    }

    injector::prepare_client_files(&game_dir, &dll, &omp_file, true).map_err(String::from)
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn prepare_macos_samp_files(
    _gtasa_dir: String,
    _dll: String,
    _omp_file: String,
    _custom_game_exe: String,
) -> std::result::Result<(), String> {
    Ok(())
}

/// Remove every launcher-placed SA-MP/open.mp file from the game folder and
/// restore it to plain GTA: San Andreas. `files` is the list of game-dir
/// relative paths the frontend installed (samp.dll, omp-client.dll, the
/// shared SA-MP files, ...).
#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn uninstall_macos_samp_files(
    gtasa_dir: String,
    files: Vec<String>,
) -> std::result::Result<(), String> {
    use crate::constants::OMP_WINE_INJECTOR_EXE;
    use std::path::PathBuf;

    let game_dir = PathBuf::from(&gtasa_dir);
    if !game_dir.is_dir() {
        return Err(format!("game_not_found: {}", gtasa_dir));
    }

    for rel in &files {
        let p = game_dir.join(rel);
        if p.is_file() {
            if let Err(e) = std::fs::remove_file(&p) {
                return Err(format!("Failed to remove {}: {}", p.display(), e));
            }
            info!("[uninstall] removed {}", p.display());
        }
    }

    let _ = std::fs::remove_file(game_dir.join(OMP_WINE_INJECTOR_EXE));

    // If debug mode left the vorbisFile.dll proxy in place, restore the genuine
    // DLL so the folder is fully reverted.
    let real = game_dir.join("vorbisFile.dll");
    let backup = game_dir.join("vorbisFile_o.dll");
    if backup.is_file() {
        let _ = std::fs::remove_file(&real);
        if std::fs::rename(&backup, &real).is_ok() {
            info!("[uninstall] restored genuine vorbisFile.dll");
        }
    }

    // Revert the SA-MP client registry key the launcher added before launch.
    // Best effort: a missing CrossOver / bottle must not fail the uninstall.
    revert_samp_registry(&game_dir);

    Ok(())
}

/// Delete SA-MP / open.mp files from the GTA:SA User Files directory:
/// omp.cfg, samp.log, chatlog.txt, SAMP/ and omp/ folders.
/// Also wipes <game_dir>/omp-logs/ (debug mode artifacts) when provided.
/// GTA:SA save files and other unrelated files are not touched.
#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn clear_samp_user_cache(
    user_files_dir: String,
    game_dir: Option<String>,
) -> std::result::Result<(), String> {
    use std::path::PathBuf;

    let dir = PathBuf::from(&user_files_dir);
    if !dir.is_dir() {
        return Err(format!("user_files_not_found: {}", user_files_dir));
    }

    for f in ["omp.cfg", "samp.log", "chatlog.txt"] {
        let p = dir.join(f);
        if p.is_file() {
            if let Err(e) = std::fs::remove_file(&p) {
                return Err(format!("Failed to remove {}: {}", p.display(), e));
            }
            info!("[cache] removed {}", p.display());
        }
    }

    for d in ["SAMP", "omp"] {
        let p = dir.join(d);
        if p.is_dir() {
            if let Err(e) = std::fs::remove_dir_all(&p) {
                return Err(format!("Failed to remove {}: {}", p.display(), e));
            }
            info!("[cache] removed dir {}", p.display());
        }
    }

    if let Some(gd) = game_dir {
        let logs = PathBuf::from(&gd).join("omp-logs");
        if logs.is_dir() {
            if let Err(e) = std::fs::remove_dir_all(&logs) {
                return Err(format!("Failed to remove {}: {}", logs.display(), e));
            }
            info!("[cache] removed dir {}", logs.display());
        }
    }

    Ok(())
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn clear_samp_user_cache(
    _user_files_dir: String,
    _game_dir: Option<String>,
) -> std::result::Result<(), String> {
    Ok(())
}

/// Find the Wine bottle for a game dir (nearest drive_c ancestor) and delete
/// the SA-MP client registry key the launcher added.
#[cfg(not(target_os = "windows"))]
fn revert_samp_registry(game_dir: &Path) {
    use std::process::{Command, Stdio};

    let cxstart = Path::new(crate::constants::CROSSOVER_CXSTART);
    if !cxstart.is_file() {
        return;
    }

    let mut cur = game_dir;
    let bottle = loop {
        match cur.parent() {
            Some(parent) if parent.join("drive_c").is_dir() => {
                break parent.file_name().map(|s| s.to_string_lossy().to_string());
            }
            Some(parent) => cur = parent,
            None => break None,
        }
    };
    let Some(bottle) = bottle else { return };

    let _ = Command::new(cxstart)
        .arg("--bottle")
        .arg(&bottle)
        .args(["reg", "delete", "HKCU\\Software\\SAMP", "/f"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    info!("[uninstall] removed SA-MP registry key in bottle '{}'", bottle);
}

/// Reveal a file or folder in Finder (macOS `open`).
#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub fn open_in_finder(path: String) -> std::result::Result<(), String> {
    use std::path::PathBuf;

    if !PathBuf::from(&path).exists() {
        return Err(format!("path_not_found: {}", path));
    }
    std::process::Command::new("open")
        .arg(&path)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to open '{}': {}", path, e))
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub fn open_in_finder(path: String) -> std::result::Result<(), String> {
    std::process::Command::new("explorer")
        .arg(&path)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to open '{}': {}", path, e))
}

/// CrossOver's own app icon as a small PNG data URL, for the CrossOver tab in
/// Settings. Read from the app (Info.plist's CFBundleIconFile, in
/// Contents/Resources) and converted with sips the first time; the PNG is kept
/// in the launcher's cache folder (named by the .icns's size and date, so a
/// CrossOver update makes a new one) and in memory, so later calls only read
/// it. None when CrossOver isn't installed: the tab then draws its own icon.
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn get_crossover_icon() -> Option<String> {
    use crate::constants::DATA_DIR_NAME;
    static ICON: once_cell::sync::Lazy<std::sync::Mutex<Option<String>>> =
        once_cell::sync::Lazy::new(Default::default);
    if let Some(icon) = ICON.lock().unwrap().clone() {
        return Some(icon);
    }

    let app = Path::new("/Applications/CrossOver.app/Contents");
    let plist = app.join("Info.plist");
    if !plist.is_file() {
        return None;
    }
    let name = std::process::Command::new("/usr/libexec/PlistBuddy")
        .args(["-c", "Print :CFBundleIconFile"])
        .arg(&plist)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())?;
    let file = if name.ends_with(".icns") {
        name
    } else {
        format!("{}.icns", name)
    };
    let icns = app.join("Resources").join(file);
    let meta = std::fs::metadata(&icns).ok()?;
    let stamp = meta
        .modified()
        .ok()
        .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let cache_dir = dirs_next::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join(DATA_DIR_NAME);
    let png = cache_dir.join(format!("crossover-icon-{}-{}.png", meta.len(), stamp));

    if !png.is_file() {
        let _ = std::fs::create_dir_all(&cache_dir);
        // 64 px: the tab draws it at 20 points, so 2x and some to spare.
        let converted = std::process::Command::new("/usr/bin/sips")
            .args(["-s", "format", "png", "-Z", "64"])
            .arg(&icns)
            .arg("--out")
            .arg(&png)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !converted {
            let _ = std::fs::remove_file(&png);
            return None;
        }
    }
    let bytes = std::fs::read(&png).ok()?;
    let icon = format!("data:image/png;base64,{}", base64(&bytes));
    *ICON.lock().unwrap() = Some(icon.clone());
    Some(icon)
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn get_crossover_icon() -> Option<String> {
    None
}

// Standard base64 with padding (for the data URL above).
#[cfg(target_os = "macos")]
fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

#[cfg(all(test, target_os = "macos"))]
mod base64_tests {
    #[test]
    fn matches_the_standard_encoding() {
        assert_eq!(super::base64(b""), "");
        assert_eq!(super::base64(b"f"), "Zg==");
        assert_eq!(super::base64(b"fo"), "Zm8=");
        assert_eq!(super::base64(b"foo"), "Zm9v");
        assert_eq!(super::base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(super::base64(&[0xff, 0xfe, 0xfd, 0x00]), "//79AA==");
    }
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn uninstall_macos_samp_files(
    _gtasa_dir: String,
    _files: Vec<String>,
) -> std::result::Result<(), String> {
    Ok(())
}

#[tauri::command]
pub async fn get_checksum_of_files(list: Vec<String>) -> std::result::Result<Vec<String>, String> {
    let mut result = Vec::new();

    for file in list {
        let mut f =
            File::open(&file).map_err(|e| format!("Failed to open file '{}': {}", file, e))?;

        let mut contents = Vec::new();
        f.read_to_end(&mut contents)
            .map_err(|e| format!("Failed to read file '{}': {}", file, e))?;

        let digest = compute(&contents);
        let checksum_entry = format!("{}|{:x}", file, digest);
        result.push(checksum_entry);
    }

    Ok(result)
}

#[tauri::command]
pub async fn extract_7z(path: String, output_path: String) -> std::result::Result<(), String> {
    decompress_file(&path, &output_path)
        .map_err(|e| format!("Failed to extract archive '{}': {}", path, e))
}

#[tauri::command]
pub async fn copy_files_to_gtasa(
    src: String,
    gtasa_dir: String,
) -> std::result::Result<(), String> {
    match helpers::copy_files(&src, &gtasa_dir) {
        Ok(_) => Ok(()),
        Err(e) => {
            log::warn!("{}", e);
            match e {
                LauncherError::AccessDenied(_) => {
                    return Err("need_admin".to_string());
                }
                _ => return Err(e.to_string()),
            }
        }
    }
}

/// Probe ~/Documents to trigger the macOS TCC permission dialog at startup,
/// before the game launcher needs it (clear_samp_user_cache accesses that dir).
#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn request_documents_access() {
    if let Ok(home) = std::env::var("HOME") {
        let docs = std::path::Path::new(&home).join("Documents");
        let _ = std::fs::read_dir(&docs);
    }
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn request_documents_access() {}

#[tauri::command]
pub fn log_info(msg: &str) -> () {
    info!("Frontend info: {}", msg);
}

#[tauri::command]
pub fn log_warn(msg: &str) -> () {
    warn!("Frontend warning: {}", msg);
}

#[tauri::command]
pub fn log_error(msg: &str) -> () {
    error!("Frontend error: {}", msg);
}

// Native macOS traffic-light control. We never toggle `decorations` at
// runtime — that drops the `titleBarStyle: Overlay` style and leaves a
// doubled titlebar — so visibility and position are driven through AppKit.
#[cfg(target_os = "macos")]
mod traffic_lights {
    use objc::runtime::Object;
    use objc::{msg_send, sel, sel_impl};
    use once_cell::sync::Lazy;
    use std::sync::Mutex;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct NSPoint {
        x: f64,
        y: f64,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct NSSize {
        width: f64,
        height: f64,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct NSRect {
        origin: NSPoint,
        size: NSSize,
    }

    // Default (un-nudged) y of each button, captured the first time we touch
    // them. AppKit resets the buttons to this on every titlebar relayout, so
    // we always recompute the target from the stored default — never relative
    // to the current (possibly already-nudged) position.
    static DEFAULT_Y: Lazy<Mutex<Option<[f64; 3]>>> = Lazy::new(|| Mutex::new(None));

    // Push the lights down so they sit on the launcher's logo/title row
    // instead of hugging the window's top edge.
    const VERTICAL_OFFSET: f64 = 7.0;

    pub fn set_visible(window: &tauri::Window, visible: bool) {
        let ns_window = match window.ns_window() {
            Ok(ptr) if !ptr.is_null() => ptr as *mut Object,
            _ => return,
        };
        unsafe {
            for button in 0u64..3 {
                let handle: *mut Object = msg_send![ns_window, standardWindowButton: button];
                if !handle.is_null() {
                    let _: () = msg_send![handle, setHidden: !visible];
                }
            }
        }
        if visible {
            reposition(ns_window);
        }
    }

    // Re-apply the vertical nudge. Called after AppKit relayouts (resize) put
    // the buttons back at their defaults.
    pub fn reapply_offset(window: &tauri::Window) {
        if let Ok(ptr) = window.ns_window() {
            if !ptr.is_null() {
                reposition(ptr as *mut Object);
            }
        }
    }

    fn reposition(ns_window: *mut Object) {
        unsafe {
            let mut buttons: [*mut Object; 3] = [std::ptr::null_mut(); 3];
            let mut origins: [NSPoint; 3] = [NSPoint { x: 0.0, y: 0.0 }; 3];
            for i in 0..3 {
                let handle: *mut Object = msg_send![ns_window, standardWindowButton: i as u64];
                if handle.is_null() {
                    return;
                }
                buttons[i] = handle;
                let frame: NSRect = msg_send![handle, frame];
                origins[i] = frame.origin;
            }

            let mut guard = match DEFAULT_Y.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            // Only treat the current y as the default when it has not already
            // been nudged — guards against capturing a shifted value.
            if guard.is_none() {
                *guard = Some([origins[0].y, origins[1].y, origins[2].y]);
            }
            let defaults = guard.unwrap();

            for i in 0..3 {
                let target = NSPoint {
                    x: origins[i].x,
                    y: defaults[i] - VERTICAL_OFFSET,
                };
                let _: () = msg_send![buttons[i], setFrameOrigin: target];
            }
        }
    }
}

/// Show or hide the native macOS traffic lights, and (when shown) nudge them
/// down onto the launcher's logo/title row. Shown from the first frame
/// (setup_tauri_app); the frontend shows them again after a webview reload.
#[cfg(target_os = "macos")]
pub fn set_traffic_lights_visible(window: &tauri::Window, visible: bool) {
    traffic_lights::set_visible(window, visible);
}

#[tauri::command]
pub fn set_traffic_lights(window: tauri::Window, visible: bool) {
    #[cfg(target_os = "macos")]
    set_traffic_lights_visible(&window, visible);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, visible);
    }
}

/// Re-apply the traffic-light vertical offset after a window resize — AppKit
/// snaps the buttons back to their defaults on every titlebar relayout.
#[tauri::command]
pub fn realign_traffic_lights(window: tauri::Window) {
    #[cfg(target_os = "macos")]
    traffic_lights::reapply_offset(&window);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
    }
}
