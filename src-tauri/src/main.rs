// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "macos")]
mod audio;
mod cli;
mod commands;
mod constants;
mod errors;
mod helpers;
mod injector;
mod ipc;
mod native;
mod query;
mod samp;
mod validation;
#[cfg(windows)]
mod wine;
#[cfg(windows)]
mod wine_overlay;

// Upstream's Wine support is for the Windows launcher running under Wine on
// Linux. The macOS launcher runs natively (the game runs under CrossOver), so
// ipc.rs gets the same calls as no-ops here.
#[cfg(not(windows))]
mod wine {
    pub fn is_wine() -> bool { false }
    pub fn browser_args() -> Option<String> { None }
}
#[cfg(not(windows))]
mod wine_overlay {
    use tauri::Window;
    pub fn inject_hook(_app: &tauri::AppHandle, _game_pid: i32) {}
    pub fn attach(_window: &Window, _game_pid: i32) {}
    pub fn close(window: &Window) { let _ = window.close(); }
    pub fn reopen(_window: &Window) -> bool { false }
}

#[path = "deeplink/lib.rs"]
#[cfg(target_os = "windows")]
mod deeplink;

use std::env;
use std::process::exit;
use std::sync::Mutex;

use cli::CliArgs;
use constants::*;
use errors::{LauncherError, Result};
use gumdrop::Options;
use injector::run_samp;
use log::{error, info, LevelFilter};
use std::fs;
use tauri::api::path::app_data_dir;
use tauri::Manager;

static URI_SCHEME_VALUE: Mutex<String> = Mutex::new(String::new());
static NO_OMP_FLAG: Mutex<bool> = Mutex::new(false);

#[tauri::command]
async fn get_uri_scheme_value() -> String {
    URI_SCHEME_VALUE.lock().unwrap().clone()
}

#[tokio::main]
async fn main() {
    // let mut f =
    //     std::fs::File::open("D:\\Projects\\open.mp\\Launcher-tauri\\omp-launcher\\omp-client.dll")
    //         .unwrap();
    // let mut contents = Vec::<u8>::new();
    // f.read_to_end(&mut contents).unwrap();
    // let digest = md5::compute(contents.as_slice());
    // println!("{:x}", digest);

    #[cfg(windows)]
    {
        deeplink::prepare(DEEPLINK_IDENTIFIER);
    }

    // Windows logs next to the executable, falling back to local app data. On
    // macOS the executable sits inside the signed .app bundle, so the log goes
    // straight to local app data instead.
    #[cfg(windows)]
    {
        let exe_log_result = env::current_exe().and_then(|exe| {
            simple_logging::log_to_file(exe.with_file_name(LOG_FILE_NAME), LevelFilter::Info)
        });

        if let Err(exe_log_error) = exe_log_result {
            let local_log_result = dirs_next::data_local_dir()
                .ok_or_else(|| {
                    std::io::Error::new(std::io::ErrorKind::NotFound, "Local app data unavailable")
                })
                .and_then(|data_dir| {
                    let log_dir = data_dir.join(DATA_DIR_NAME);
                    fs::create_dir_all(&log_dir)?;
                    simple_logging::log_to_file(log_dir.join(LOG_FILE_NAME), LevelFilter::Info)
                });

            match local_log_result {
                Ok(()) => log::warn!(
                    "Failed to create log next to executable: {}; using local app data",
                    exe_log_error
                ),
                Err(local_log_error) => {
                    eprintln!(
                        "Failed to initialize logging: {}; local app data fallback failed: {}",
                        exe_log_error, local_log_error
                    );
                    simple_logging::log_to_stderr(LevelFilter::Info);
                }
            }
        }
    }

    #[cfg(not(windows))]
    {
        let log_path = dirs_next::data_local_dir()
            .map(|p| p.join(DATA_DIR_NAME))
            .and_then(|dir| {
                fs::create_dir_all(&dir).ok()?;
                Some(dir.join(LOG_FILE_NAME))
            })
            .unwrap_or_else(|| std::env::temp_dir().join(LOG_FILE_NAME));

        if let Err(e) = simple_logging::log_to_file(&log_path, LevelFilter::Info) {
            eprintln!("Failed to initialize logging at {:?}: {}", log_path, e);
        }
    }
    // Startup timing: the log's timestamps count from here.
    info!("[startup] launcher started");

    #[cfg(windows)]
    if let Err(error) = samp::get_model_cache_folder() {
        log::warn!("Could not initialize SA-MP model cache folder: {}", error);
    }

    #[cfg(windows)]
    {
        #[cfg(not(debug_assertions))]
        {
            use windows::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
            let _ = unsafe { AttachConsole(ATTACH_PARENT_PROCESS) };
        }
    }

    if let Err(e) = handle_cli_args().await {
        error!("CLI error: {}", e);
        exit(1);
    }

    #[cfg(windows)]
    {
        #[cfg(not(debug_assertions))]
        {
            use windows::Win32::System::Console::FreeConsole;
            let _ = unsafe { FreeConsole() };
        }
    }

    if let Err(e) = run_tauri_app().await {
        let message = e.to_string();
        #[cfg(windows)]
        wine::show_webview_startup_error(&message);
        error!("Failed to run Tauri app: {}", message);
        exit(1);
    }
}

async fn handle_cli_args() -> Result<()> {
    let raw_args: Vec<String> = env::args().collect();
    let parse_result = CliArgs::parse_args_default::<String>(&raw_args[1..]);

    match parse_result {
        Ok(args) => {
            args.validate()?;

            if args.no_omp {
                if let Ok(mut flag) = NO_OMP_FLAG.lock() {
                    *flag = true;
                }
            }

            if args.help {
                CliArgs::print_help_and_exit(&raw_args[0]);
            }

            if args.has_game_launch_args() {
                let gamepath = args.gamepath.as_ref().unwrap();
                let password = args.get_password();

                let omp_client_path = format!(
                    "{}/{}/omp/{}",
                    dirs_next::data_local_dir()
                        .ok_or(LauncherError::InternalError(
                            "Failed to get data directory".to_string()
                        ))?
                        .to_str()
                        .ok_or(LauncherError::InternalError(
                            "Invalid data directory path".to_string()
                        ))?,
                    DATA_DIR_NAME,
                    OMP_CLIENT_DLL
                );

                let omp_path = if args.no_omp {
                    ""
                } else {
                    &omp_client_path
                };

                // resolve hostname to ipv4 so the game does not truncate hyphenated hosts
                let host = args.host.as_ref().unwrap();
                let resolved_host =
                    helpers::resolve_hostname_to_ipv4(host).unwrap_or_else(|e| {
                        info!("Failed to resolve hostname '{}', using raw value: {}", host, e);
                        host.clone()
                    });

                run_samp(
                    args.name.as_ref().unwrap(),
                    &resolved_host,
                    args.port.unwrap(),
                    gamepath,
                    &format!("{}/{}", gamepath, SAMP_DLL),
                    omp_path,
                    &password,
                    "",
                    None,
                    false,
                    false,
                    true,
                    true,
                )
                .await
                .map_err(|e| LauncherError::InternalError(e.to_string()))?;

                info!("Successfully launched game from command line");
                exit(0);
            }
        }
        Err(e) => {
            if raw_args.len() > 1
                && (raw_args[1].contains("omp://") || raw_args[1].contains("samp://"))
            {
                if let Ok(mut uri_scheme_value) = URI_SCHEME_VALUE.lock() {
                    *uri_scheme_value = raw_args[1].clone();
                }
            } else {
                info!("Invalid CLI arguments: {}", e);
            }
        }
    }

    Ok(())
}

async fn run_tauri_app() -> Result<()> {
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();

    // Single-instance: a second launch focuses the existing window instead of
    // opening another copy. Must be the first plugin registered.
    #[cfg(target_os = "macos")]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(
            |app, _argv, _cwd| {
                if let Some(window) = app.get_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            },
        ));
    }

    let builder_result = builder
        .plugin(tauri_plugin_upload::init())
        .setup(setup_tauri_app)
        .invoke_handler(tauri::generate_handler![
            get_uri_scheme_value,
            commands::inject,
            commands::get_gtasa_path_from_samp,
            commands::get_gtasa_path_for_bottle,
            commands::get_model_cache_folder,
            commands::set_model_cache_folder,
            commands::get_nickname_from_samp,
            commands::get_samp_favorite_list,
            commands::rerun_as_admin,
            commands::resolve_hostname,
            commands::is_process_alive,
            commands::is_wine,
            commands::log_info,
            commands::log_warn,
            commands::log_error,
            commands::request_documents_access,
            commands::get_checksum_of_files,
            commands::kill_game,
            commands::is_game_running,
            commands::focus_game_window,
            commands::get_macos_health,
            commands::list_bottles,
            commands::extract_7z,
            commands::copy_files_to_gtasa,
            commands::prepare_macos_samp_files,
            commands::uninstall_macos_samp_files,
            commands::open_in_finder,
            commands::get_crossover_icon,
            commands::identify_game_exe,
            commands::clear_samp_user_cache,
            commands::set_traffic_lights,
            commands::realign_traffic_lights,
            native::get_native_game,
            native::plan_game_launch,
            native::take_native_fallback_notice,
            native::launch_native,
            query::query_server,
            ipc::send_message_to_game
        ])
        .run(tauri_context());

    match builder_result {
        Ok(_) => Ok(()),
        Err(e) => Err(LauncherError::InternalError(format!(
            "Tauri initialization failed: {}",
            e
        ))),
    }
}

fn tauri_context() -> tauri::Context<tauri::utils::assets::EmbeddedAssets> {
    #[allow(unused_mut)]
    let mut context = tauri::generate_context!();

    #[cfg(windows)]
    if wine::is_wine() {
        let args = wine::browser_args();
        for window in &mut context.config_mut().tauri.windows {
            window.additional_browser_args = args.clone();
            // Wine cannot show the transparent window before the page draws,
            // so it would flash white. The frontend shows it once it is sized.
            window.visible = false;
        }
    }

    context
}

fn setup_tauri_app(app: &mut tauri::App) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle();

    if let Some(main_window) = app.get_window("main") {
        // Min size must be LOGICAL, not physical: PhysicalSize(1000,700) on a
        // 2x Retina display is only 500x350 points, letting the user shrink the
        // window until the settings tab bar clips. LogicalSize pins the real
        // on-screen minimum regardless of scale factor.
        main_window.set_min_size(Some(tauri::LogicalSize::new(
            WINDOW_MIN_WIDTH,
            WINDOW_MIN_HEIGHT,
        )))?;

        #[cfg(windows)]
        wine::round_window_corners(&main_window);

        // The window opens straight into the launcher at its configured size
        // (no splash), so the traffic lights are shown from the start, nudged
        // onto the title row before the first frame.
        #[cfg(target_os = "macos")]
        commands::set_traffic_lights_visible(&main_window, true);
        // Always open centred (otherwise macOS may restore an old position).
        // Nothing resizes the window at start any more, so this is final.
        let _ = main_window.center();
        // Under Wine the window starts hidden and the frontend shows it once it
        // is sized (see tauri_context), so don't show it early there.
        #[cfg(windows)]
        let show_now = !wine::is_wine();
        #[cfg(not(windows))]
        let show_now = true;
        if show_now {
            let _ = main_window.show();
            let _ = main_window.set_focus();
            info!("[startup] window shown");
        }
    }

    #[cfg(target_os = "macos")]
    app.set_activation_policy(tauri::ActivationPolicy::Regular);

    let config = handle.config();
    if let Some(path) = app_data_dir(&config) {
        fs::create_dir_all(&path).map_err(|e| {
            error!("Failed to create app data directory: {}", e);
            e
        })?;
    }

    #[cfg(windows)]
    setup_deeplinks(handle.clone())?;

    ipc::init_ipc(handle);
    Ok(())
}

#[cfg(windows)]
fn setup_deeplinks(
    handle: tauri::AppHandle,
) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let handle_omp = handle.clone();
    let handle_samp = handle.clone();

    deeplink::register(DEEPLINK_SCHEME_OMP, move |request| {
        info!("Received OMP deeplink: {}", request);
        if let Ok(mut uri_value) = URI_SCHEME_VALUE.lock() {
            *uri_value = request.clone();
        }
        let _ = handle_omp.emit_all("scheme-request-received", &request);
    })?;

    deeplink::register(DEEPLINK_SCHEME_SAMP, move |request| {
        info!("Received SAMP deeplink: {}", request);
        if let Ok(mut uri_value) = URI_SCHEME_VALUE.lock() {
            *uri_value = request.clone();
        }
        let _ = handle_samp.emit_all("scheme-request-received", &request);
    })?;

    Ok(())
}
