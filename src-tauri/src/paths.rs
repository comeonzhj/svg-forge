use std::path::PathBuf;
use tauri::{AppHandle, Manager};

pub const MODEL_REPO: &str = "baidu/Unlimited-SVG";

#[derive(Clone, Debug)]
pub struct AppPaths {
    pub data: PathBuf,
    pub model: PathBuf,
    pub runtime: PathBuf,
    pub venv: PathBuf,
    pub python_install: PathBuf,
    pub uv_cache: PathBuf,
    pub engine: PathBuf,
    pub uv_bin: PathBuf,
    pub settings_file: PathBuf,
}

impl AppPaths {
    pub fn new(app: &AppHandle) -> Result<Self, String> {
        let data = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("no app data dir: {e}"))?;
        let runtime = data.join("runtime");
        let venv = runtime.join("venv");

        let engine = {
            let mut found = None;
            if let Ok(res) = app.path().resource_dir() {
                let candidate = res.join("engine");
                if candidate.join("infer.py").exists() {
                    found = Some(candidate);
                }
            }
            found.unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("engine"))
        };

        Ok(Self {
            model: data.join("models").join("Unlimited-SVG"),
            python_install: runtime.join("python"),
            uv_cache: runtime.join("uv-cache"),
            settings_file: data.join("settings.json"),
            uv_bin: find_uv(),
            data,
            runtime,
            venv,
            engine,
        })
    }

    pub fn venv_python(&self) -> PathBuf {
        if cfg!(windows) {
            self.venv.join("Scripts").join("python.exe")
        } else {
            self.venv.join("bin").join("python")
        }
    }

    pub fn venv_ready(&self) -> bool {
        self.venv_python().exists()
    }

    pub fn model_ready(&self) -> bool {
        self.model.join("model-00001-of-000001.safetensors").exists()
            && self.model.join("modeling_unlimitedsvg.py").exists()
            && self.model.join("tokenizer.json").exists()
    }
}

fn find_uv() -> PathBuf {
    if let Ok(explicit) = std::env::var("SVG_FORGE_UV") {
        if !explicit.is_empty() {
            return PathBuf::from(explicit);
        }
    }
    let exe_name = if cfg!(windows) { "uv.exe" } else { "uv" };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join(exe_name);
            if candidate.exists() {
                return candidate;
            }
            // macOS .app layout keeps bundled binaries in Contents/MacOS
            let alt = dir.join("uv");
            if alt.exists() {
                return alt;
            }
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(format!("uv-{}", target_triple()));
    if dev.exists() {
        return dev;
    }
    PathBuf::from(exe_name)
}

pub fn target_triple() -> &'static str {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "aarch64-apple-darwin"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "x86_64-apple-darwin"
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        "x86_64-pc-windows-msvc"
    }
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    {
        "aarch64-pc-windows-msvc"
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        "x86_64-unknown-linux-gnu"
    }
    #[cfg(not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "aarch64"),
        all(target_os = "linux", target_arch = "x86_64"),
    )))]
    {
        "unknown"
    }
}
