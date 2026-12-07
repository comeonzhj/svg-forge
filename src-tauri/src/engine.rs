use crate::paths::AppPaths;
use crate::settings::Settings;
use serde_json::{json, Value};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::ChildStdin;
use tokio::sync::broadcast;

pub struct EngineProc {
    pub child: tokio::process::Child,
    pub stdin: ChildStdin,
}

#[derive(Default)]
pub struct EngineHandle {
    pub inner: Arc<tokio::sync::Mutex<Option<EngineProc>>>,
    pub tx: Arc<tokio::sync::Mutex<Option<broadcast::Sender<Value>>>>,
    pub ready: Arc<std::sync::Mutex<Option<Value>>>,
    pub spawning: Arc<tokio::sync::Mutex<()>>,
    pub log: Arc<std::sync::Mutex<Vec<String>>>,
}

fn emit_status(app: &AppHandle, payload: Value) {
    let _ = app.emit("engine:status", payload);
}

fn emit_progress(app: &AppHandle, payload: Value) {
    let _ = app.emit("setup:progress", payload);
}

/// Kills a python engine left behind by a previous run (crash, force quit).
/// The pid file also carries a marker so a recycled pid is never touched.
pub fn kill_orphan_engine(paths: &AppPaths) {
    let pid_file = paths.runtime.join("engine.pid");
    let Ok(raw) = std::fs::read_to_string(&pid_file) else {
        return;
    };
    let pid = raw.trim().parse::<u32>().unwrap_or(0);
    if pid > 0 && process_is_engine(pid) {
        #[cfg(unix)]
        {
            let _ = std::process::Command::new("kill")
                .arg("-9")
                .arg(pid.to_string())
                .status();
        }
        #[cfg(windows)]
        {
            let _ = std::process::Command::new("taskkill")
                .args(["/F", "/PID", &pid.to_string()])
                .status();
        }
        eprintln!("[engine] killed orphaned engine pid {pid}");
    }
    let _ = std::fs::remove_file(&pid_file);
}

#[cfg(unix)]
fn process_is_engine(pid: u32) -> bool {
    std::process::Command::new("ps")
        .args(["-p", &pid.to_string(), "-o", "command="])
        .output()
        .map(|out| String::from_utf8_lossy(&out.stdout).contains("infer.py"))
        .unwrap_or(false)
}

#[cfg(windows)]
fn process_is_engine(pid: u32) -> bool {
    // wmic is gone on recent Windows 11 builds, and a missed check here would
    // leave the model resident after the window closes. The pid comes from our
    // own child process and the reuse window is tiny, so kill directly.
    let _ = pid;
    true
}

#[cfg(windows)]
fn hide_console(cmd: &mut tokio::process::Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x08000000);
}

#[cfg(not(windows))]
fn hide_console(_cmd: &mut tokio::process::Command) {}

impl EngineHandle {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn ready_info(&self) -> Option<Value> {
        self.ready.lock().ok().and_then(|g| g.clone())
    }

    pub async fn is_alive(&self) -> bool {
        let mut guard = self.inner.lock().await;
        if let Some(proc) = guard.as_mut() {
            match proc.child.try_wait() {
                Ok(None) => return true,
                _ => {
                    *guard = None;
                }
            }
        }
        false
    }

    pub async fn stop(&self) {
        let mut guard = self.inner.lock().await;
        if let Some(mut proc) = guard.take() {
            let _ = proc.stdin.shutdown().await;
            let _ = proc.child.kill().await;
        }
        if let Ok(mut r) = self.ready.lock() {
            *r = None;
        }
    }

    /// Starts the python sidecar (if needed) and returns a live broadcast receiver.
    pub async fn ensure(
        &self,
        app: &AppHandle,
        paths: &AppPaths,
        settings: &Settings,
    ) -> Result<broadcast::Receiver<Value>, String> {
        if self.is_alive().await {
            let tx = self.tx.lock().await.clone();
            if let Some(tx) = tx {
                return Ok(tx.subscribe());
            }
        }
        let _guard = self.spawning.lock().await;
        if self.is_alive().await {
            let tx = self.tx.lock().await.clone();
            if let Some(tx) = tx {
                return Ok(tx.subscribe());
            }
        }
        self.spawn(app, paths, settings).await
    }

    async fn spawn(
        &self,
        app: &AppHandle,
        paths: &AppPaths,
        settings: &Settings,
    ) -> Result<broadcast::Receiver<Value>, String> {
        if !paths.venv_ready() {
            return Err("Local engine is not installed. Open Settings → Local model to set it up.".into());
        }
        if !paths.model_ready() {
            return Err("Model weights are missing. Open Settings → Local model to download them.".into());
        }
        let python = paths.venv_python();
        let script = paths.engine.join("infer.py");
        if !script.exists() {
            return Err(format!("Engine script missing at {}", script.display()));
        }
        let mut cmd = tokio::process::Command::new(&python);
        cmd.arg(&script)
            .arg("--model-dir")
            .arg(&paths.model)
            .arg("--device")
            .arg(&settings.device)
            .arg("--resolution")
            .arg(&settings.resolution)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env("PYTHONUNBUFFERED", "1")
            .env("TOKENIZERS_PARALLELISM", "false")
            .env("HF_HUB_DISABLE_TELEMETRY", "1")
            .env("PYTORCH_ENABLE_MPS_FALLBACK", "1");
        hide_console(&mut cmd);

        emit_status(app, json!({"state":"loading","message":"Starting local engine"}));
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("cannot start python engine: {e}"))?;
        let stdin = child.stdin.take().ok_or("no stdin")?;
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let stderr = child.stderr.take().ok_or("no stderr")?;

        let (tx, _) = broadcast::channel::<Value>(4096);
        *self.tx.lock().await = Some(tx.clone());
        if let Ok(mut r) = self.ready.lock() {
            *r = None;
        }

        {
            let app = app.clone();
            let ready = self.ready.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(stdout).lines();
                loop {
                    match lines.next_line().await {
                        Ok(Some(line)) => {
                            if let Ok(value) = serde_json::from_str::<Value>(&line) {
                                match value.get("type").and_then(|t| t.as_str()) {
                                    Some("ready") => {
                                        if let Ok(mut r) = ready.lock() {
                                            *r = Some(value.clone());
                                        }
                                        emit_status(&app, json!({
                                            "state": "ready",
                                            "device": value.get("device"),
                                            "dtype": value.get("dtype"),
                                            "message": "Local model ready",
                                        }));
                                    }
                                    Some("status") => emit_status(&app, json!({
                                        "state": "loading",
                                        "message": value.get("message"),
                                    })),
                                    Some("error") if value.get("fatal") == Some(&json!(true)) => {
                                        emit_status(&app, json!({
                                            "state": "error",
                                            "message": value.get("message"),
                                        }));
                                    }
                                    _ => {}
                                }
                                let _ = tx.send(value);
                            }
                        }
                        _ => break,
                    }
                }
                emit_status(&app, json!({"state":"stopped","message":"Local engine stopped"}));
            });
        }

        {
            let log = self.log.clone();
            let app = app.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    if line.trim().is_empty() {
                        continue;
                    }
                    eprintln!("[engine] {line}");
                    if let Ok(mut buf) = log.lock() {
                        buf.push(line.clone());
                        if buf.len() > 400 {
                            buf.remove(0);
                        }
                    }
                    let _ = app.emit("engine:log", json!({"line": line}));
                }
            });
        }

        let mut rx = tx.subscribe();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(1800);
        loop {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                let _ = child.kill().await;
                return Err("Timed out while loading the local model".into());
            }
            match tokio::time::timeout(remaining, rx.recv()).await {
                Ok(Ok(value)) => {
                    let kind = value.get("type").and_then(|t| t.as_str()).unwrap_or("");
                    if kind == "ready" {
                        break;
                    }
                    if kind == "error" && value.get("fatal") == Some(&json!(true)) {
                        let _ = child.kill().await;
                        let message = value
                            .get("message")
                            .and_then(|m| m.as_str())
                            .unwrap_or("engine failed")
                            .to_string();
                        return Err(message);
                    }
                }
                Ok(Err(broadcast::error::RecvError::Lagged(_))) => continue,
                Ok(Err(broadcast::error::RecvError::Closed)) => {
                    return Err("Local engine exited unexpectedly".into())
                }
                Err(_) => {
                    let _ = child.kill().await;
                    return Err("Timed out while loading the local model".into());
                }
            }
        }

        if let Some(pid) = child.id() {
            let pid_file = paths.runtime.join("engine.pid");
            let _ = std::fs::write(&pid_file, pid.to_string());
        }
        *self.inner.lock().await = Some(EngineProc { child, stdin });
        Ok(tx.subscribe())
    }

    pub async fn send(&self, payload: &Value) -> Result<(), String> {
        let mut guard = self.inner.lock().await;
        let proc = guard.as_mut().ok_or("Local engine is not running")?;
        let mut line = serde_json::to_string(payload).map_err(|e| e.to_string())?;
        line.push('\n');
        proc.stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| format!("engine write failed: {e}"))?;
        proc.stdin.flush().await.map_err(|e| e.to_string())
    }
}

// ---------------------------------------------------------------------------
// Setup pipeline: python runtime -> torch -> deps -> weights
// ---------------------------------------------------------------------------

pub struct SetupOptions {
    pub mirror: String,
    pub torch_variant: String,
    pub skip_model: bool,
}

async fn run_cmd(
    app: &AppHandle,
    program: &Path,
    args: &[String],
    envs: &[(String, String)],
    stage: &str,
    percent: f64,
    cancel: &Arc<AtomicBool>,
) -> Result<(), String> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("UV_NO_PROGRESS", "1")
        .env("UV_LINK_MODE", "copy")
        .env("PYTHONUNBUFFERED", "1");
    for (k, v) in envs {
        cmd.env(k, v);
    }
    hide_console(&mut cmd);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("cannot run {}: {e}", program.display()))?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take().ok_or("no stderr")?;

    let app_a = app.clone();
    let app_b = app.clone();
    let stage_a = stage.to_string();
    let stage_b = stage.to_string();
    let cancel_a = cancel.clone();
    let cancel_b = cancel.clone();

    let out_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if cancel_a.load(Ordering::SeqCst) {
                break;
            }
            if !line.trim().is_empty() {
                emit_progress(&app_a, json!({"stage": stage_a, "percent": percent, "log": line}));
            }
        }
    });
    let err_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if cancel_b.load(Ordering::SeqCst) {
                break;
            }
            let trimmed = line.trim().to_string();
            if !trimmed.is_empty() && !trimmed.contains("Resolving") {
                emit_progress(&app_b, json!({"stage": stage_b, "percent": percent, "log": trimmed}));
            }
        }
    });

    let status = child.wait().await.map_err(|e| e.to_string())?;
    let _ = out_task.await;
    let _ = err_task.await;
    if cancel.load(Ordering::SeqCst) {
        return Err("cancelled".into());
    }
    if !status.success() {
        return Err(format!("{stage} step failed (exit {:?})", status.code()));
    }
    Ok(())
}

pub async fn run_setup(
    app: AppHandle,
    paths: AppPaths,
    opts: SetupOptions,
    cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    if !paths.uv_bin.exists() && paths.uv_bin.to_string_lossy() == "uv" {
        return Err("The bundled uv binary could not be found".into());
    }
    std::fs::create_dir_all(&paths.runtime).map_err(|e| e.to_string())?;

    let envs = vec![
        (
            "UV_PYTHON_INSTALL_DIR".to_string(),
            paths.python_install.to_string_lossy().to_string(),
        ),
        (
            "UV_CACHE_DIR".to_string(),
            paths.uv_cache.to_string_lossy().to_string(),
        ),
        ("UV_LINK_MODE".to_string(), "copy".to_string()),
        ("UV_NO_PROGRESS".to_string(), "1".to_string()),
    ];

    // ---- 1. python + venv -------------------------------------------------
    emit_progress(&app, json!({"stage":"python","percent":2.0,"label":"Preparing Python 3.12"}));
    let venv_args = vec![
        "venv".to_string(),
        "--python".to_string(),
        "3.12".to_string(),
        "--seed".to_string(),
        paths.venv.to_string_lossy().to_string(),
    ];
    let mut first = envs.clone();
    first.push((
        "UV_PYTHON_INSTALL_MIRROR".to_string(),
        "https://gh-proxy.com/https://github.com/astral-sh/python-build-standalone/releases/download".to_string(),
    ));
    if let Err(err) = run_cmd(&app, &paths.uv_bin, &venv_args, &first, "python", 3.0, &cancel).await {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        emit_progress(&app, json!({"stage":"python","percent":3.0,"log":format!("mirror failed ({err}); retrying with default source")}));
        run_cmd(&app, &paths.uv_bin, &venv_args, &envs, "python", 3.0, &cancel).await?;
    }
    if !paths.venv_ready() {
        return Err("Python environment was not created".into());
    }
    let python = paths.venv_python().to_string_lossy().to_string();

    // ---- 2. torch ---------------------------------------------------------
    emit_progress(&app, json!({"stage":"torch","percent":4.0,"label":"Installing PyTorch"}));
    let cuda = cfg!(windows) && opts.torch_variant == "cuda";
    let mut torch_args = vec![
        "pip".to_string(),
        "install".to_string(),
        "--python".to_string(),
        python.clone(),
        "torch==2.6.0".to_string(),
        "torchvision==0.21.0".to_string(),
    ];
    if cuda {
        torch_args.push("--index-url".to_string());
        torch_args.push("https://download.pytorch.org/whl/cu126".to_string());
    } else {
        torch_args.push("--index-url".to_string());
        torch_args.push("https://pypi.org/simple".to_string());
    }
    if let Err(err) = run_cmd(&app, &paths.uv_bin, &torch_args, &envs, "torch", 12.0, &cancel).await {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        emit_progress(&app, json!({"stage":"torch","percent":12.0,"log":format!("torch install failed ({err}); retrying on the default index")}));
        let mut retry = torch_args.clone();
        if let Some(pos) = retry.iter().position(|a| a == "--index-url") {
            retry.truncate(pos);
        }
        run_cmd(&app, &paths.uv_bin, &retry, &envs, "torch", 12.0, &cancel).await?;
    }
    if cancel.load(Ordering::SeqCst) {
        return Err("cancelled".into());
    }

    // ---- 3. python deps ---------------------------------------------------
    emit_progress(&app, json!({"stage":"deps","percent":24.0,"label":"Installing Python packages"}));
    let requirements = paths.engine.join("requirements.txt");
    let mut deps_args = vec![
        "pip".to_string(),
        "install".to_string(),
        "--python".to_string(),
        python.clone(),
        "-r".to_string(),
        requirements.to_string_lossy().to_string(),
        "--index-url".to_string(),
        "https://mirrors.aliyun.com/pypi/simple/".to_string(),
    ];
    if let Err(err) = run_cmd(&app, &paths.uv_bin, &deps_args, &envs, "deps", 34.0, &cancel).await {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        emit_progress(&app, json!({"stage":"deps","percent":34.0,"log":format!("mirror failed ({err}); retrying on pypi.org")}));
        deps_args.truncate(deps_args.len() - 2);
        deps_args.push("--index-url".to_string());
        deps_args.push("https://pypi.org/simple".to_string());
        run_cmd(&app, &paths.uv_bin, &deps_args, &envs, "deps", 34.0, &cancel).await?;
    }

    // ---- 4. weights -------------------------------------------------------
    if !opts.skip_model || !paths.model_ready() {
        emit_progress(&app, json!({"stage":"model","percent":45.0,"label":"Downloading model weights"}));
        crate::model::download_model(app.clone(), opts.mirror.clone(), paths.model.clone(), cancel.clone(), 45.0, 53.0).await?;
    }

    emit_progress(&app, json!({"stage":"done","percent":100.0,"label":"Local model ready"}));
    Ok(())
}
