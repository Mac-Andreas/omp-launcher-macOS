//! The native game: "GTA San Andreas.app" as MacAndreas builds it, a native
//! Apple-silicon recompile of GTA San Andreas 1.0. Settings > General > Game
//! picks it (the default) or the game in a CrossOver bottle.
//!
//! The contract with MacAndreas, which implements the game's side:
//! - The app can join servers when its `Contents/Resources/MacAndreas/
//!   build.stamp` has the line `multiplayer=1`.
//! - The SA-MP/open.mp client files (samp.dll, omp-client.dll and SA-MP's
//!   shared files) go into `~/Library/Application Support/MacAndreas/
//!   multiplayer/<version>/`, and `.../multiplayer/current` holds the version,
//!   then on line two the client: `samp` or `omp`.
//! - The launcher runs `open -n -a "<path>/GTA San Andreas.app" --args -c -h
//!   <ip> -p <port> -n <nickname> [-z <password>] [-debug]`, the SA-MP
//!   client's own command line.
//!
//! Until the app says `multiplayer=1` (or when there's no app), a join with
//! Native plays through CrossOver as before; the frontend says so once per
//! launcher session (take_native_fallback_notice).

// (Windows builds keep the module for its commands; the launch is macOS's.)
#![cfg_attr(target_os = "windows", allow(dead_code))]

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

pub const APP_NAME: &str = "GTA San Andreas.app";
const STAMP_PATH: &str = "Contents/Resources/MacAndreas/build.stamp";
/// Look for the native app at this path instead (for testing the launcher with
/// a stand-in app). Unset: /Applications, then ~/Applications.
const APP_OVERRIDE_ENV: &str = "OMP_LAUNCHER_NATIVE_APP";

/// What MacAndreas wrote in the app's build.stamp (key=value lines).
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct Stamp {
    /// MacAndreas's version ("macandreas=").
    pub macandreas: String,
    /// MacAndreas's build number ("built_with=").
    pub built_with: String,
    /// When the app was made, ISO 8601 UTC ("made=").
    pub made: String,
    pub commit: String,
    /// "multiplayer=1": the game can join servers.
    pub multiplayer: bool,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct NativeGame {
    pub found: bool,
    /// Where the app is (empty when not found).
    pub path: String,
    /// None: the app has no build.stamp, so MacAndreas didn't make it.
    pub stamp: Option<Stamp>,
    /// The app can join servers (its stamp says multiplayer=1).
    pub multiplayer: bool,
}

pub fn parse_stamp(text: &str) -> Stamp {
    let mut stamp = Stamp::default();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else { continue };
        let value = value.trim().to_string();
        match key.trim() {
            "macandreas" => stamp.macandreas = value,
            "built_with" => stamp.built_with = value,
            "made" => stamp.made = value,
            "commit" => stamp.commit = value,
            "multiplayer" => stamp.multiplayer = value == "1",
            _ => {}
        }
    }
    stamp
}

/// The native game at `app`, if there is one.
pub fn inspect(app: &Path) -> NativeGame {
    if !app.join("Contents/Info.plist").is_file() {
        return NativeGame::default();
    }
    let stamp = std::fs::read_to_string(app.join(STAMP_PATH))
        .ok()
        .map(|text| parse_stamp(&text));
    NativeGame {
        found: true,
        path: app.to_string_lossy().to_string(),
        multiplayer: stamp.as_ref().map_or(false, |s| s.multiplayer),
        stamp,
    }
}

/// Where the native app may be, in the order they're tried.
fn app_candidates() -> Vec<PathBuf> {
    if let Some(p) = std::env::var_os(APP_OVERRIDE_ENV).filter(|p| !p.is_empty()) {
        return vec![PathBuf::from(p)];
    }
    let mut list = vec![Path::new("/Applications").join(APP_NAME)];
    if let Some(home) = dirs_next::home_dir() {
        list.push(home.join("Applications").join(APP_NAME));
    }
    list
}

pub fn find() -> NativeGame {
    app_candidates()
        .iter()
        .map(|p| inspect(p))
        .find(|g| g.found)
        .unwrap_or_default()
}

/// Why a join with Native goes through CrossOver instead.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Fallback {
    /// There's no GTA San Andreas.app.
    NoApp,
    /// The app is there but can't join servers (no multiplayer=1).
    NoMultiplayer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Route {
    Native,
    Crossover,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LaunchPlan {
    pub route: Route,
    /// Set when Native was chosen but the join plays through CrossOver.
    pub fallback: Option<Fallback>,
    pub app: String,
}

/// Which game a server join uses. `game` is Settings > General > Game:
/// "crossover", or anything else for Native (the default).
pub fn decide(game: &str, native: &NativeGame) -> LaunchPlan {
    let app = native.path.clone();
    if game == "crossover" {
        return LaunchPlan { route: Route::Crossover, fallback: None, app };
    }
    let fallback = if !native.found {
        Some(Fallback::NoApp)
    } else if !native.multiplayer {
        Some(Fallback::NoMultiplayer)
    } else {
        None
    };
    LaunchPlan {
        route: if fallback.is_some() { Route::Crossover } else { Route::Native },
        fallback,
        app,
    }
}

/// The native game's command line for a join: the SA-MP client's.
pub fn join_args(name: &str, ip: &str, port: i32, password: &str, debug: bool) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-c".into(),
        "-h".into(),
        ip.to_string(),
        "-p".into(),
        port.to_string(),
        "-n".into(),
        name.to_string(),
    ];
    if !password.is_empty() {
        args.push("-z".into());
        args.push(password.to_string());
    }
    if debug {
        args.push("-debug".into());
    }
    args
}

/// `open`'s arguments that start the app at `app` with `args`.
pub fn open_args(app: &Path, args: &[String]) -> Vec<String> {
    let mut list: Vec<String> = vec![
        "-n".into(),
        "-a".into(),
        app.to_string_lossy().to_string(),
        "--args".into(),
    ];
    list.extend(args.iter().cloned());
    list
}

/// ~/Library/Application Support/MacAndreas/multiplayer
pub fn multiplayer_dir() -> Option<PathBuf> {
    dirs_next::home_dir().map(|h| h.join("Library/Application Support/MacAndreas/multiplayer"))
}

/// A version is one folder name: "0.3.7-R5", "0.3.DL", "custom".
fn valid_version(version: &str) -> bool {
    !version.is_empty()
        && version != "."
        && version != ".."
        && version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
}

/// Put the client files where the native game reads them: SA-MP's shared files
/// and the DLLs into <base>/<version>/ (the same code that places them in the
/// bottle's game folder), then <base>/current. Returns the version folder.
#[cfg(not(target_os = "windows"))]
pub fn stage_client_files(
    base: &Path,
    version: &str,
    dll: &str,
    omp_file: &str,
    shared: &str,
) -> std::result::Result<PathBuf, String> {
    if !valid_version(version) {
        return Err(format!("Not a SA-MP version folder name: {:?}", version));
    }
    let dir = base.join(version);
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create {}: {}", dir.display(), e))?;
    if !shared.is_empty() && Path::new(shared).is_dir() {
        crate::helpers::copy_files(shared, &dir).map_err(|e| e.to_string())?;
    }
    crate::injector::prepare_client_files(&dir, dll, omp_file, true).map_err(String::from)?;
    let client = if omp_file.is_empty() { "samp" } else { "omp" };
    let current = base.join("current");
    std::fs::write(&current, format!("{}\n{}\n", version, client))
        .map_err(|e| format!("Failed to write {}: {}", current.display(), e))?;
    log::info!(
        "[native] staged {} ({}) in {}",
        version,
        client,
        dir.display()
    );
    Ok(dir)
}

static FALLBACK_NOTICE_SHOWN: AtomicBool = AtomicBool::new(false);

// Async: finding the app reads the disk, which mustn't hold up the window.
#[tauri::command]
pub async fn get_native_game() -> NativeGame {
    find()
}

#[tauri::command]
pub async fn plan_game_launch(game: String) -> LaunchPlan {
    // Windows has no native app and no CrossOver: its usual launch, no notice.
    #[cfg(target_os = "windows")]
    let plan = LaunchPlan { route: Route::Crossover, fallback: None, app: String::new() };
    #[cfg(not(target_os = "windows"))]
    let plan = decide(&game, &find());
    log::info!("[native] game={} -> {:?}", game, plan);
    plan
}

/// True the first time in this launcher session (the frontend then shows
/// "The native game can't join servers yet: playing through CrossOver").
#[tauri::command]
pub fn take_native_fallback_notice() -> bool {
    !FALLBACK_NOTICE_SHOWN.swap(true, Ordering::SeqCst)
}

/// Join a server with the native game: stage the client files, then start the
/// app with the SA-MP command line. Fails when the app can't join servers.
#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn launch_native(
    name: String,
    ip: String,
    port: i32,
    password: String,
    debug: bool,
    version: String,
    dll: String,
    omp_file: String,
    shared: String,
) -> std::result::Result<(), String> {
    let native = find();
    if !native.found {
        return Err(format!("{} wasn't found: build it with MacAndreas.", APP_NAME));
    }
    if !native.multiplayer {
        return Err("The native game can't join servers yet.".to_string());
    }
    let omp_file = if *crate::NO_OMP_FLAG.lock().unwrap() {
        String::new()
    } else {
        omp_file
    };
    let base = multiplayer_dir().ok_or("No home folder")?;
    stage_client_files(&base, &version, &dll, &omp_file, &shared)?;

    // One game at a time, as with CrossOver: an instance already running
    // would take the start over (the app brings it to the front instead).
    let killed = crate::helpers::kill_game_processes();
    if killed > 0 {
        log::info!("[native] closed {} running game(s) first", killed);
        std::thread::sleep(std::time::Duration::from_millis(1200));
    }

    let args = open_args(
        Path::new(&native.path),
        &join_args(&name, &ip, port, &password, debug),
    );
    log::info!(
        "[native] open {}",
        args.iter()
            .map(|a| if a == &password && !password.is_empty() { "<password>" } else { a.as_str() })
            .collect::<Vec<_>>()
            .join(" ")
    );
    let status = std::process::Command::new("open")
        .args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map_err(|e| format!("Failed to start {}: {}", native.path, e))?;
    if !status.success() {
        return Err(format!("Failed to start {} ({})", native.path, status));
    }
    Ok(())
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn launch_native(
    _name: String,
    _ip: String,
    _port: i32,
    _password: String,
    _debug: bool,
    _version: String,
    _dll: String,
    _omp_file: String,
    _shared: String,
) -> std::result::Result<(), String> {
    Err("The native game is macOS only.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "omp-native-test-{}-{}",
            name,
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_app(root: &Path, stamp: Option<&str>) -> PathBuf {
        let app = root.join(APP_NAME);
        std::fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        std::fs::write(app.join("Contents/Info.plist"), "<plist/>").unwrap();
        if let Some(text) = stamp {
            let dir = app.join("Contents/Resources/MacAndreas");
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("build.stamp"), text).unwrap();
        }
        app
    }

    const STAMP: &str = "# GTA San Andreas.app as MacAndreas made it (scripts/stamp-app.sh).\n\
        format=1\nmade=2026-12-02T09:30:00Z\nmacandreas=0.3.0\nbuilt_with=53\nkit=\n\
        commit=abc123\nsources=00\ngtasa=11\nscript=22\nsig=33\n";

    #[test]
    fn reads_the_stamp() {
        let s = parse_stamp(STAMP);
        assert_eq!(s.macandreas, "0.3.0");
        assert_eq!(s.built_with, "53");
        assert_eq!(s.made, "2026-12-02T09:30:00Z");
        assert_eq!(s.commit, "abc123");
        assert!(!s.multiplayer);
        assert!(parse_stamp(&format!("{STAMP}multiplayer=1\n")).multiplayer);
        assert!(!parse_stamp(&format!("{STAMP}multiplayer=0\n")).multiplayer);
    }

    #[test]
    fn finds_apps_with_and_without_a_stamp() {
        let root = scratch("inspect");
        assert!(!inspect(&root.join(APP_NAME)).found);

        let app = make_app(&root, None);
        let g = inspect(&app);
        assert!(g.found && g.stamp.is_none() && !g.multiplayer);
        assert_eq!(g.path, app.to_string_lossy());

        let root2 = scratch("inspect-stamped");
        let g = inspect(&make_app(&root2, Some(STAMP)));
        assert!(g.found && !g.multiplayer);
        assert_eq!(g.stamp.unwrap().macandreas, "0.3.0");

        let root3 = scratch("inspect-mp");
        let g = inspect(&make_app(&root3, Some(&format!("{STAMP}multiplayer=1\n"))));
        assert!(g.found && g.multiplayer);
        for r in [root, root2, root3] {
            let _ = std::fs::remove_dir_all(r);
        }
    }

    #[test]
    fn decides_the_route() {
        let none = NativeGame::default();
        let solo = NativeGame {
            found: true,
            path: "/Applications/GTA San Andreas.app".into(),
            stamp: None,
            multiplayer: false,
        };
        let mp = NativeGame { multiplayer: true, ..solo.clone() };

        // CrossOver chosen: always CrossOver, never a fallback notice.
        for g in [&none, &solo, &mp] {
            let p = decide("crossover", g);
            assert_eq!((p.route, p.fallback), (Route::Crossover, None));
        }
        // Native (the default, also for an unknown/empty value).
        for game in ["native", "", "something"] {
            assert_eq!(
                (decide(game, &none).route, decide(game, &none).fallback),
                (Route::Crossover, Some(Fallback::NoApp))
            );
            assert_eq!(
                (decide(game, &solo).route, decide(game, &solo).fallback),
                (Route::Crossover, Some(Fallback::NoMultiplayer))
            );
            assert_eq!(
                (decide(game, &mp).route, decide(game, &mp).fallback),
                (Route::Native, None)
            );
        }
        assert_eq!(decide("native", &mp).app, "/Applications/GTA San Andreas.app");
    }

    #[test]
    fn builds_the_command_line() {
        assert_eq!(
            join_args("CJ", "1.2.3.4", 7777, "", false),
            ["-c", "-h", "1.2.3.4", "-p", "7777", "-n", "CJ"]
        );
        assert_eq!(
            join_args("CJ", "1.2.3.4", 7777, "pw x", true),
            ["-c", "-h", "1.2.3.4", "-p", "7777", "-n", "CJ", "-z", "pw x", "-debug"]
        );
        let app = Path::new("/Applications/GTA San Andreas.app");
        assert_eq!(
            open_args(app, &join_args("CJ", "1.2.3.4", 7777, "", true)),
            [
                "-n", "-a", "/Applications/GTA San Andreas.app", "--args",
                "-c", "-h", "1.2.3.4", "-p", "7777", "-n", "CJ", "-debug"
            ]
        );
    }

    #[test]
    fn only_folder_names_are_versions() {
        for ok in ["0.3.7-R5", "0.3.7-R3-1", "0.3.DL", "custom"] {
            assert!(valid_version(ok), "{ok}");
        }
        for bad in ["", ".", "..", "../x", "a/b", "0.3.7 R5"] {
            assert!(!valid_version(bad), "{bad}");
        }
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn stages_the_client_files() {
        let root = scratch("stage");
        let src = root.join("src");
        let shared = src.join("shared");
        std::fs::create_dir_all(shared.join("SAMP")).unwrap();
        std::fs::write(shared.join("samp.saa"), b"saa").unwrap();
        std::fs::write(shared.join("SAMP/blanktex.txd"), b"txd").unwrap();
        std::fs::write(src.join("samp.dll"), b"samp").unwrap();
        std::fs::write(src.join("omp-client.dll"), b"omp").unwrap();
        let base = root.join("multiplayer");
        let s = |p: &Path| p.to_string_lossy().to_string();

        let dir = stage_client_files(
            &base,
            "0.3.7-R5",
            &s(&src.join("samp.dll")),
            &s(&src.join("omp-client.dll")),
            &s(&shared),
        )
        .unwrap();
        assert_eq!(dir, base.join("0.3.7-R5"));
        assert_eq!(std::fs::read(dir.join("samp.dll")).unwrap(), b"samp");
        assert_eq!(std::fs::read(dir.join("omp-client.dll")).unwrap(), b"omp");
        assert_eq!(std::fs::read(dir.join("samp.saa")).unwrap(), b"saa");
        assert_eq!(std::fs::read(dir.join("SAMP/blanktex.txd")).unwrap(), b"txd");
        assert_eq!(std::fs::read_to_string(base.join("current")).unwrap(), "0.3.7-R5\nomp\n");

        // Without open.mp's client (--no-omp): SA-MP alone, said so in current.
        stage_client_files(&base, "0.3.DL", &s(&src.join("samp.dll")), "", &s(&shared)).unwrap();
        assert!(!base.join("0.3.DL/omp-client.dll").exists());
        assert_eq!(std::fs::read_to_string(base.join("current")).unwrap(), "0.3.DL\nsamp\n");

        assert!(stage_client_files(&base, "../x", "", "", "").is_err());
        let _ = std::fs::remove_dir_all(root);
    }
}
