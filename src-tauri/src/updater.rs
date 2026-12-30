//! Whole-setup updates. Only the official stable GitHub release is accepted.
use crate::AppState;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::Manager;

#[derive(Default)]
pub struct Updater {
    busy: AtomicBool,
    active: AtomicBool,
    status: Mutex<String>,
    ready: Mutex<Option<(PathBuf, String)>>,
}
fn enabled(app: &tauri::AppHandle) -> bool {
    app.state::<AppState>().session.lock().unwrap()["settings"]["autoUpdate"] != false
}
fn showing(app: &tauri::AppHandle) -> bool {
    if app.state::<Updater>().active.load(Ordering::SeqCst) {
        return true;
    }
    app.get_webview_window("hall").is_some()
        && app.state::<AppState>().session.lock().unwrap()["live"]["itemId"]
            .as_str()
            .is_some()
}
fn version(s: &str) -> Option<Vec<u32>> {
    let v: Vec<_> = s
        .split('.')
        .map(str::parse::<u32>)
        .collect::<Result<_, _>>()
        .ok()?;
    (v.len() == 3).then_some(v)
}
fn hash(path: &std::path::Path) -> Result<String, String> {
    let mut f = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    let mut b = [0; 65536];
    loop {
        let n = f.read(&mut b).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        h.update(&b[..n]);
    }
    Ok(format!("{:x}", h.finalize()))
}
#[tauri::command]
pub fn updater_activity(app: tauri::AppHandle, active: bool) {
    app.state::<Updater>()
        .active
        .store(active, Ordering::SeqCst);
}
#[tauri::command]
pub fn updater_status(app: tauri::AppHandle) -> Value {
    let u = app.state::<Updater>();
    json!({"version":env!("CARGO_PKG_VERSION"),"state":if !enabled(&app) {"off".to_string()} else {u.status.lock().unwrap().clone()}, "ready":u.ready.lock().unwrap().is_some()})
}
#[tauri::command]
pub fn updater_check(app: tauri::AppHandle) {
    if !cfg!(windows) || !enabled(&app) || showing(&app) {
        return;
    }
    let u = app.state::<Updater>();
    if u.ready.lock().unwrap().is_some() || u.busy.swap(true, Ordering::SeqCst) {
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        let result = download(&handle);
        let u = handle.state::<Updater>();
        if result.is_err() {
            *u.status.lock().unwrap() = "idle".into();
        }
        u.busy.store(false, Ordering::SeqCst);
    });
}
fn download(app: &tauri::AppHandle) -> Result<(), String> {
    let u = app.state::<Updater>();
    *u.status.lock().unwrap() = "checking".into();
    let run = || -> Result<(), String> {
        let client = reqwest::blocking::Client::builder()
            .https_only(true)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(7200))
            .user_agent("Hall-Presenter-Updater")
            .build()
            .map_err(|e| e.to_string())?;
        let release: Value = client
            .get("https://api.github.com/repos/ProgrDoner01/hall-presenter/releases/latest")
            .send()
            .and_then(|r| r.error_for_status())
            .map_err(|e| e.to_string())?
            .json()
            .map_err(|e| e.to_string())?;
        if release["prerelease"] != false || release["draft"] != false {
            return Err("Not stable".into());
        }
        for asset in release["assets"].as_array().ok_or("No assets")? {
            let name = asset["name"].as_str().unwrap_or("");
            let Some(v) = name
                .strip_prefix("Hall-Presenter-")
                .and_then(|n| n.strip_suffix("-x64-setup.exe"))
                .and_then(version)
            else {
                continue;
            };
            if v <= version(env!("CARGO_PKG_VERSION")).unwrap() {
                continue;
            }
            let source = asset["browser_download_url"].as_str().ok_or("No URL")?;
            if !source
                .starts_with("https://github.com/ProgrDoner01/hall-presenter/releases/download/")
                || !source.ends_with(&format!("/{name}"))
            {
                return Err("Wrong source".into());
            }
            let digest = asset["digest"]
                .as_str()
                .and_then(|d| d.strip_prefix("sha256:"))
                .ok_or("Missing digest")?;
            if digest.len() != 64 || !digest.bytes().all(|c| c.is_ascii_hexdigit()) {
                return Err("Invalid digest".into());
            }
            let size = asset["size"]
                .as_u64()
                .filter(|s| *s > 0 && *s < 2_000_000_000)
                .ok_or("Invalid size")?;
            let dir = app.state::<AppState>().data.join("updates");
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let partial = dir.join("download.part");
            let path = dir.join(name);
            *u.status.lock().unwrap() = "downloading".into();
            let transfer = || -> Result<(), String> {
                let mut response = client
                    .get(source)
                    .send()
                    .and_then(|r| r.error_for_status())
                    .map_err(|e| e.to_string())?;
                let mut file = fs::File::create(&partial).map_err(|e| e.to_string())?;
                let mut total = 0u64;
                let mut buffer = [0; 65536];
                loop {
                    if !enabled(app) || showing(app) {
                        return Err("Paused for show".into());
                    }
                    let n = response.read(&mut buffer).map_err(|e| e.to_string())?;
                    if n == 0 {
                        break;
                    }
                    total += n as u64;
                    if total > size {
                        return Err("Size mismatch".into());
                    }
                    file.write_all(&buffer[..n]).map_err(|e| e.to_string())?;
                }
                file.sync_all().map_err(|e| e.to_string())?;
                drop(file);
                if total != size || !hash(&partial)?.eq_ignore_ascii_case(digest) {
                    return Err("Digest mismatch".into());
                }
                fs::rename(&partial, &path).map_err(|e| e.to_string())?;
                Ok(())
            };
            let result = transfer();
            let _ = fs::remove_file(&partial);
            result?;
            *u.ready.lock().unwrap() = Some((path, digest.into()));
            *u.status.lock().unwrap() = "ready".into();
            return Ok(());
        }
        *u.status.lock().unwrap() = "idle".into();
        Ok(())
    };
    run()
}
pub fn install_on_close(app: &tauri::AppHandle) -> Result<(), String> {
    if !cfg!(windows) || !enabled(app) {
        return Ok(());
    }
    let u = app.state::<Updater>();
    let ready = u.ready.lock().unwrap().clone();
    let Some((path, digest)) = ready else {
        return Ok(());
    };
    if !hash(&path)?.eq_ignore_ascii_case(&digest) {
        return Err("Update verification failed".into());
    }
    // Wait until this process has released the installed executable, then run NSIS.
    // Never delete the existing installation first. NSIS retains app-data/settings.
    let escaped = path.to_string_lossy().replace('\'', "''");
    let script = format!("Wait-Process -Id {} -ErrorAction SilentlyContinue; Start-Process -FilePath '{}' -ArgumentList '/S' -Wait", std::process::id(), escaped);
    let mut command = std::process::Command::new("powershell.exe");
    command.args([
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-Command",
        &script,
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command.spawn().map_err(|e| e.to_string())?;
    *u.ready.lock().unwrap() = None;
    Ok(())
}
#[tauri::command]
pub fn updater_install(app: tauri::AppHandle) -> Result<(), String> {
    if showing(&app) {
        return Err("End the show before updating.".into());
    }
    install_on_close(&app)?;
    app.exit(0);
    Ok(())
}
