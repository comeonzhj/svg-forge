mod b64;
mod convert;
mod engine;
pub mod model;
mod paths;
mod settings;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};

use engine::EngineHandle;
use paths::AppPaths;
use settings::Settings;

pub struct AppState {
    pub paths: AppPaths,
    pub settings: Mutex<Settings>,
    pub engine: Arc<EngineHandle>,
    pub cancel: Mutex<Option<Arc<AtomicBool>>>,
    pub setup_cancel: Mutex<Option<Arc<AtomicBool>>>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct EngineStatus {
    venv_ready: bool,
    model_ready: bool,
    alive: bool,
    device: Option<String>,
    data_dir: String,
    model_bytes: u64,
    backend: String,
}

fn dir_size(path: &std::path::Path) -> u64 {
    std::fs::read_dir(path)
        .map(|entries| {
            entries
                .filter_map(|e| e.ok())
                .filter_map(|e| e.metadata().ok())
                .filter(|m| m.is_file())
                .map(|m| m.len())
                .sum()
        })
        .unwrap_or(0)
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> Settings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
fn save_settings(state: State<'_, AppState>, settings: Settings) -> Result<(), String> {
    let (device_changed, resolution_changed) = {
        let current = state.settings.lock().unwrap();
        (
            current.device != settings.device,
            current.resolution != settings.resolution,
        )
    };
    settings.save(&state.paths.settings_file)?;
    *state.settings.lock().unwrap() = settings;
    if device_changed || resolution_changed {
        // the sidecar bakes device/resolution in at spawn time
        let engine = state.engine.clone();
        tauri::async_runtime::spawn(async move { engine.stop().await });
    }
    Ok(())
}

#[tauri::command]
async fn engine_status(app: AppHandle, state: State<'_, AppState>) -> Result<EngineStatus, String> {
    let settings = state.settings.lock().unwrap().clone();
    let alive = state.engine.is_alive().await;
    let ready = state.engine.ready_info();
    let backend = match convert::resolve_backend(&settings, &state.paths) {
        convert::Backend::Local => "local",
        convert::Backend::Endpoint => "endpoint",
        convert::Backend::Space => "space",
    };
    let _ = app;
    Ok(EngineStatus {
        venv_ready: state.paths.venv_ready(),
        model_ready: state.paths.model_ready(),
        alive,
        device: ready.and_then(|r| r.get("device").and_then(|d| d.as_str()).map(|s| s.to_string())),
        data_dir: state.paths.data.to_string_lossy().to_string(),
        model_bytes: dir_size(&state.paths.model),
        backend: backend.to_string(),
    })
}

#[tauri::command]
async fn start_setup(
    app: AppHandle,
    state: State<'_, AppState>,
    mirror: String,
    torch_variant: String,
    skip_model: bool,
) -> Result<(), String> {
    {
        let slot = state.setup_cancel.lock().unwrap();
        if let Some(token) = slot.as_ref() {
            if !token.load(Ordering::SeqCst) {
                return Err("Setup is already running".into());
            }
        }
    }
    let cancel = Arc::new(AtomicBool::new(false));
    *state.setup_cancel.lock().unwrap() = Some(cancel.clone());
    let paths = state.paths.clone();
    let state_settings = app.state::<AppState>();
    let _ = state_settings;
    let engine = app.clone();
    let opts = engine::SetupOptions {
        mirror,
        torch_variant,
        skip_model,
    };
    tauri::async_runtime::spawn(async move {
        let result = engine::run_setup(engine.clone(), paths, opts, cancel.clone()).await;
        match result {
            Ok(()) => {
                let state = engine.state::<AppState>();
                {
                    let mut settings = state.settings.lock().unwrap();
                    settings.setup_complete = true;
                    let _ = settings.save(&state.paths.settings_file);
                }
                let _ = engine.emit("setup:finished", serde_json::json!({"ok": true}));
            }
            Err(err) => {
                let cancelled = cancel.load(Ordering::SeqCst);
                let _ = engine.emit(
                    "setup:finished",
                    serde_json::json!({"ok": false, "cancelled": cancelled, "message": err}),
                );
            }
        }
    });
    Ok(())
}

#[tauri::command]
fn cancel_setup(state: State<'_, AppState>) -> Result<(), String> {
    if let Some(token) = state.setup_cancel.lock().unwrap().as_ref() {
        token.store(true, Ordering::SeqCst);
    }
    Ok(())
}

#[tauri::command]
async fn stop_engine(state: State<'_, AppState>) -> Result<(), String> {
    state.engine.stop().await;
    Ok(())
}

#[tauri::command]
fn convert(app: AppHandle, request: convert::ConvertRequest) {
    tauri::async_runtime::spawn(async move {
        convert::run(app, request).await;
    });
}

#[tauri::command]
fn cancel_convert(state: State<'_, AppState>) -> Result<(), String> {
    if let Some(token) = state.cancel.lock().unwrap().as_ref() {
        token.store(true, Ordering::SeqCst);
    }
    Ok(())
}

#[tauri::command]
fn read_clipboard_image() -> Result<Option<String>, String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    let image = match clipboard.get_image() {
        Ok(image) => image,
        Err(arboard::Error::ContentNotAvailable) => return Ok(None),
        Err(err) => return Err(err.to_string()),
    };
    let buffer = image::RgbaImage::from_raw(
        image.width as u32,
        image.height as u32,
        image.bytes.into_owned(),
    )
    .ok_or("clipboard image is malformed")?;
    let mut png = Vec::new();
    buffer
        .write_to(
            &mut std::io::Cursor::new(&mut png),
            image::ImageFormat::Png,
        )
        .map_err(|e| e.to_string())?;
    Ok(Some(format!("data:image/png;base64,{}", b64::encode(&png))))
}

#[tauri::command]
fn read_image_file(path: String) -> Result<serde_json::Value, String> {
    let file = std::path::Path::new(&path);
    let dynamic = image::open(file).map_err(|e| format!("cannot read image: {e}"))?;
    let rgba = dynamic.to_rgba8();
    let (width, height) = (rgba.width(), rgba.height());
    let mut png = Vec::new();
    rgba.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    let name = file
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "image".into());
    Ok(serde_json::json!({
        "name": name,
        "width": width,
        "height": height,
        "dataUrl": format!("data:image/png;base64,{}", b64::encode(&png)),
    }))
}

#[tauri::command]
fn save_svg(path: String, content: String) -> Result<String, String> {
    let target = std::path::PathBuf::from(&path);
    if let Some(parent) = target.parent() {
        if !parent.exists() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }
    std::fs::write(&target, content).map_err(|e| e.to_string())?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
fn reveal_path(app: AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .reveal_item_in_dir(std::path::Path::new(&path))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_model_dir(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    std::fs::create_dir_all(&state.paths.model).ok();
    app.opener()
        .open_path(state.paths.model.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            let paths = AppPaths::new(app.handle()).map_err(|e| e.to_string())?;
            std::fs::create_dir_all(&paths.data).ok();
            engine::kill_orphan_engine(&paths);
            let settings = Settings::load(&paths.settings_file);
            app.manage(AppState {
                paths,
                settings: Mutex::new(settings),
                engine: Arc::new(EngineHandle::new()),
                cancel: Mutex::new(None),
                setup_cancel: Mutex::new(None),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            engine_status,
            start_setup,
            cancel_setup,
            stop_engine,
            convert,
            cancel_convert,
            read_clipboard_image,
            read_image_file,
            save_svg,
            reveal_path,
            open_model_dir,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            // Never leave a 7 GB python process behind when the window closes.
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app_handle.try_state::<AppState>() {
                    engine::kill_orphan_engine(&state.paths);
                }
            }
        });
}
