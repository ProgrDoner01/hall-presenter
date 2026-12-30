#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod media;
mod storage;
mod updater;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{
    Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_dialog::DialogExt;

// WebView2 windows sharing a profile must use identical browser arguments.
#[cfg(any(windows, test))]
const WINDOW_BROWSER_ARGS: &str = "--autoplay-policy=no-user-gesture-required";

struct AppState {
    data: PathBuf,
    session: Mutex<Value>,
    target: Mutex<Option<Monitor>>,
    present: Mutex<bool>,
    awake: Mutex<Option<std::process::Child>>,
    keep_awake: AtomicBool,
}
#[derive(Clone, Debug, Serialize, PartialEq)]
struct Monitor {
    index: usize,
    name: String,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
}
fn monitors(app: &tauri::AppHandle) -> Vec<Monitor> {
    app.available_monitors()
        .unwrap_or_default()
        .into_iter()
        .enumerate()
        .map(|(i, m)| Monitor {
            index: i,
            name: m
                .name()
                .cloned()
                .unwrap_or_else(|| format!("Screen {}", i + 1)),
            x: m.position().x,
            y: m.position().y,
            width: m.size().width,
            height: m.size().height,
            scale: m.scale_factor(),
        })
        .collect()
}
#[tauri::command]
fn get_monitors(app: tauri::AppHandle) -> Vec<Monitor> {
    monitors(&app)
}
#[tauri::command]
async fn bootstrap(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let mut v = state.session.lock().unwrap().clone();
    let data = state.data.clone();
    v = tauri::async_runtime::spawn_blocking(move || {
        if media::refresh_documents(&mut v, &data.join("cache")) {
            storage::save(&data, &v)?;
        }
        Ok::<_, String>(v)
    })
    .await
    .map_err(|e| e.to_string())??;
    *state.session.lock().unwrap() = v.clone();
    v["monitors"] = json!(monitors(&app));
    v["dependencies"] = json!({"libreoffice":media::executable("libreoffice").is_some(),
      "pdftoppm":media::executable("pdftoppm").is_some(),"ffmpeg":media::executable("ffmpeg").is_some()});
    Ok(v)
}
#[tauri::command]
fn load_session(state: State<AppState>) -> Value {
    state.session.lock().unwrap().clone()
}
#[tauri::command]
fn save_session(session: Value, state: State<AppState>) -> Result<(), String> {
    storage::validate(&session)?;
    let mut stored = state.session.lock().unwrap();
    storage::save(&state.data, &session)?;
    *stored = session;
    Ok(())
}
#[tauri::command]
async fn choose_files(app: tauri::AppHandle) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .blocking_pick_files()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|p| p.into_path().ok())
            .map(|p| p.to_string_lossy().into_owned())
            .collect()
    })
    .await
    .unwrap_or_default()
}
#[tauri::command]
async fn choose_logo(app: tauri::AppHandle) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter("Images", &["jpg", "jpeg", "png", "webp", "gif"])
            .blocking_pick_file()
            .and_then(|p| p.into_path().ok())
            .map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .ok()
    .flatten()
}
#[tauri::command]
async fn import_files(
    paths: Vec<String>,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<media::MediaItem>, String> {
    let cache = state.data.join("cache");
    let session = state.session.lock().unwrap().clone();
    let quality = session["settings"]["quality"].as_u64().unwrap_or(2560) as u32;
    let converter = session["settings"]["converter"]
        .as_str()
        .unwrap_or("auto")
        .to_string();
    let options = serde_json::from_value::<media::Options>(session["settings"]["defaults"].clone())
        .unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let total=paths.len(); let mut items=vec![];
        for (i,p) in paths.iter().enumerate() {
            let _=app.emit_to("main","import-progress",json!({"index":i,"total":total,"name":PathBuf::from(p).file_name().unwrap_or_default().to_string_lossy()}));
            items.push(media::prepare_with_converter(p,&cache,quality,options.clone(),&converter));
        }
        items
    }).await.map_err(|e|e.to_string())
}
#[tauri::command]
async fn export_playlist(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let session = state.session.lock().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .set_file_name("Hall playlist.hallplaylist")
            .add_filter("Hall playlist", &["hallplaylist"])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let p = file.into_path().map_err(|_| "Choose a local file.")?;
        fs::write(
            &p,
            serde_json::to_vec_pretty(&session).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        Ok(Some(p.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn import_playlist(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<Value>, String> {
    let cache = state.data.join("cache");
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("Hall playlist", &["hallplaylist", "json"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let p = file.into_path().map_err(|_| "Choose a local file.")?;
        let bytes = fs::read(p).map_err(|e| e.to_string())?;
        if bytes.len() > 20_000_000 {
            return Err("Playlist file is too large.".into());
        }
        let mut session: Value =
            serde_json::from_slice(&bytes).map_err(|e| format!("Broken playlist: {e}"))?;
        storage::validate(&session)?;
        // Cache paths are local; re-prepare missing pages when importing on another PC.
        for item in session["items"].as_array_mut().unwrap() {
            let missing = item["pages"].as_array().is_none_or(|p| {
                p.is_empty()
                    || p.iter()
                        .any(|v| !PathBuf::from(v.as_str().unwrap_or("")).is_file())
            });
            if missing {
                let id = item["id"].clone();
                let o = serde_json::from_value(item["options"].clone()).unwrap_or_default();
                let mut new = serde_json::to_value(media::prepare_with_converter(
                    item["path"].as_str().unwrap_or(""),
                    &cache,
                    2560,
                    o,
                    "auto",
                ))
                .unwrap();
                new["id"] = id;
                *item = new;
            }
        }
        media::refresh_documents(&mut session, &cache);
        Ok(Some(session))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
fn clear_cache(state: State<AppState>) -> Result<(), String> {
    // Preserve all pages referenced by the current session; clear only unused cached files.
    let session = state.session.lock().unwrap();
    let used: Vec<PathBuf> = session["items"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|i| i["pages"].as_array().cloned().unwrap_or_default())
        .filter_map(|v| v.as_str().map(PathBuf::from))
        .collect();
    let dir = state.data.join("cache");
    if let Ok(converters) = fs::read_dir(dir) {
        for converter in converters.flatten() {
            if let Ok(entries) = fs::read_dir(converter.path()) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_dir() && !used.iter().any(|u| u.starts_with(&p)) {
                        fs::remove_dir_all(p).map_err(|e| e.to_string())?;
                    }
                }
            }
        }
    }
    Ok(())
}
fn place_hall(app: &tauri::AppHandle, m: &Monitor) -> Result<(), String> {
    let hall = if let Some(w) = app.get_webview_window("hall") {
        w
    } else {
        let builder =
            WebviewWindowBuilder::new(app, "hall", WebviewUrl::App("index.html?hall=1".into()))
                .title("Hall Presenter — Hall")
                .decorations(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .focused(false)
                .visible(false)
                .background_color(tauri::window::Color(0, 0, 0, 255))
                .inner_size(m.width as f64 / m.scale, m.height as f64 / m.scale);
        #[cfg(windows)]
        let builder = builder.additional_browser_args(WINDOW_BROWSER_ARGS);
        builder.build().map_err(|e| e.to_string())?
    };
    hall.set_fullscreen(false).map_err(|e| e.to_string())?;
    hall.set_position(PhysicalPosition::new(m.x, m.y))
        .map_err(|e| e.to_string())?;
    hall.set_size(PhysicalSize::new(m.width, m.height))
        .map_err(|e| e.to_string())?;
    hall.set_always_on_top(true).map_err(|e| e.to_string())?;
    hall.set_skip_taskbar(true).map_err(|e| e.to_string())?;
    hall.set_fullscreen(true).map_err(|e| e.to_string())?;
    hall.show().map_err(|e| e.to_string())?;
    // Never steal the operator's keyboard focus.
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.set_focus();
    }
    Ok(())
}
#[tauri::command]
async fn hall_window(
    monitor: usize,
    open: bool,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if !open {
        *state.target.lock().unwrap() = None;
        if let Some(w) = app.get_webview_window("hall") {
            let _ = w.close();
        }
        return Ok(());
    }
    let ms = monitors(&app);
    let m = ms
        .into_iter()
        .find(|m| m.index == monitor)
        .ok_or("That screen is not connected.")?;
    // Explicit diagnostic mode lets the Windows single-display CI exercise the
    // real hall command/builder. Normal operation still forbids the control screen.
    let diagnostic_same_screen = std::env::args().any(|a| a == "--diagnostic-allow-control-screen");
    if !diagnostic_same_screen {
        if let Some(main) = app.get_webview_window("main") {
            if let Ok(Some(control)) = main.current_monitor() {
                if m.x == control.position().x && m.y == control.position().y {
                    return Err("This is the control screen. Connect an extended second screen, then choose it here.".into());
                }
            }
        }
    }
    // Windows WebView creation waits on the UI loop: this command must remain
    // async, and no application mutex may be held while building or placing it.
    place_hall(&app, &m)?;
    *state.target.lock().unwrap() = Some(m);
    *state.present.lock().unwrap() = true;
    Ok(())
}
#[tauri::command]
async fn identify_screens(app: tauri::AppHandle) -> Result<(), String> {
    for m in monitors(&app) {
        let label = format!("identify-{}", m.index);
        if app.get_webview_window(&label).is_some() {
            continue;
        }
        let number = m.index + 1;
        // A bundled number page avoids data-URL/CSP rewriting differences on WebView2.
        let builder = WebviewWindowBuilder::new(
            &app,
            &label,
            WebviewUrl::App(format!("identify.html?number={number}").into()),
        )
        .title(format!("Screen {number}"))
        .decorations(false)
        .always_on_top(true)
        .position((m.x as f64 / m.scale) + 40.0, (m.y as f64 / m.scale) + 40.0)
        .inner_size(240.0, 160.0);
        #[cfg(windows)]
        let builder = builder.additional_browser_args(WINDOW_BROWSER_ARGS);
        let w = builder.build().map_err(|e| e.to_string())?;
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(4));
            let _ = w.close();
        });
    }
    Ok(())
}
#[tauri::command]
fn media_error(message: String, app: tauri::AppHandle) {
    let _ = app.emit_to("main", "operator-error", message);
}
#[tauri::command]
fn set_awake(enabled: bool, state: State<AppState>) {
    state.keep_awake.store(enabled, Ordering::Relaxed);
    let mut slot = state.awake.lock().unwrap();
    if let Some(mut child) = slot.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    #[cfg(target_os = "linux")]
    {
        if enabled {
            *slot = std::process::Command::new("systemd-inhibit")
                .args([
                    "--what=idle:sleep",
                    "--who=Hall Presenter",
                    "--why=Presentation in progress",
                    "--mode=block",
                    "sleep",
                    "infinity",
                ])
                .spawn()
                .ok();
            let _ = std::process::Command::new("xset")
                .args(["s", "off"])
                .status();
            let _ = std::process::Command::new("xset").args(["-dpms"]).status();
        } else {
            let _ = std::process::Command::new("xset")
                .args(["s", "on"])
                .status();
            let _ = std::process::Command::new("xset").args(["+dpms"]).status();
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = enabled;
}
fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).is_some_and(|a| a == "--diagnostics") {
        println!(
            "{}",
            json!({"version":env!("CARGO_PKG_VERSION"),"os":std::env::consts::OS,"architecture":std::env::consts::ARCH,
          "libreoffice":media::executable("libreoffice"),"pdfinfo":media::executable("pdfinfo"),
          "pdftoppm":media::executable("pdftoppm"),"ffmpeg":media::executable("ffmpeg"),"ffprobe":media::executable("ffprobe")})
        );
        return;
    }
    if args.get(1).is_some_and(|a| a == "--check-media") {
        let cache = std::env::var_os("HALL_TEST_CACHE")
            .map(PathBuf::from)
            .unwrap_or_else(|| std::env::temp_dir().join("hall-presenter-check"));
        let quality = std::env::var("HALL_QUALITY")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(1280);
        let items: Vec<_> = args
            .iter()
            .skip(2)
            .map(|p| {
                media::prepare_with_converter(p, &cache, quality, media::Options::default(), "auto")
            })
            .collect();
        let failed = items.iter().any(|i| i.error.is_some());
        println!("{}", serde_json::to_string_pretty(&items).unwrap());
        std::process::exit(if failed { 1 } else { 0 });
    }
    // Conservative WebKit path on old integrated graphics; operator can override explicitly.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data = app.path().app_data_dir()?;
            fs::create_dir_all(&data)?;
            let session = storage::load(&data);
            let _ = fs::remove_dir_all(data.join("updates"));
            app.manage(updater::Updater::default());
            app.manage(AppState {
                data,
                session: Mutex::new(session),
                target: Mutex::new(None),
                present: Mutex::new(false),
                awake: Mutex::new(None),
                keep_awake: AtomicBool::new(false),
            });
            let handle = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(2));
                let state = handle.state::<AppState>();
                #[cfg(windows)]
                unsafe {
                    use windows_sys::Win32::System::Power::{
                        SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED,
                        ES_SYSTEM_REQUIRED,
                    };
                    let flags = if state.keep_awake.load(Ordering::Relaxed) {
                        ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED
                    } else {
                        ES_CONTINUOUS
                    };
                    SetThreadExecutionState(flags);
                }
                let target = state.target.lock().unwrap().clone();
                let Some(target) = target else { continue };
                let all = monitors(&handle);
                let found = all.iter().find(|m| same_display(m, &target));
                let was = *state.present.lock().unwrap();
                if found.is_none() && was {
                    // Hide BEFORE a disconnected output can expose hall content on operator's screen.
                    if let Some(w) = handle.get_webview_window("hall") {
                        let _ = w.hide();
                    }
                    let _ = handle.emit_to("main", "hall-disconnected", true);
                    *state.present.lock().unwrap() = false;
                } else if let Some(m) = found {
                    let reconnect = state.session.lock().unwrap()["settings"]["reconnect"] != false;
                    if !was && reconnect && place_hall(&handle, m).is_ok() {
                        let _ = handle.emit_to("main", "hall-reconnected", true);
                        *state.present.lock().unwrap() = true;
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            updater::updater_activity,
            updater::updater_status,
            updater::updater_check,
            updater::updater_install,
            bootstrap,
            load_session,
            save_session,
            choose_files,
            choose_logo,
            import_files,
            export_playlist,
            import_playlist,
            clear_cache,
            hall_window,
            identify_screens,
            get_monitors,
            media_error,
            set_awake
        ])
        .on_window_event(|w, e| {
            if w.label() == "main" && matches!(e, tauri::WindowEvent::Destroyed) {
                let state = w.state::<AppState>();
                set_awake(false, state);
                let _ = updater::install_on_close(w.app_handle());
                w.app_handle().exit(0);
            }
        })
        .run(tauri::generate_context!())
        .expect("Could not start Hall Presenter");
}
fn same_display(a: &Monitor, b: &Monitor) -> bool {
    // Name plus physical position avoids treating the remaining laptop display as the hall.
    a.name == b.name && a.x == b.x && a.y == b.y
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_windows_share_main_webview2_browser_arguments() {
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(
            config["app"]["windows"][0]["additionalBrowserArgs"],
            WINDOW_BROWSER_ARGS
        );
    }
    #[test]
    fn unplug_replug_identity_does_not_use_shifted_index() {
        let hall = Monitor {
            index: 1,
            name: "HDMI-1".into(),
            x: 1920,
            y: 0,
            width: 1920,
            height: 1080,
            scale: 1.0,
        };
        let mut returned = hall.clone();
        returned.index = 0;
        assert!(same_display(&hall, &returned));
        returned.name = "eDP-1".into();
        returned.x = 0;
        assert!(!same_display(&hall, &returned));
    }
}
