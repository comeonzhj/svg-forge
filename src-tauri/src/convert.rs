use crate::paths::AppPaths;
use crate::settings::Settings;
use crate::AppState;
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

const PROMPT: &str = "<image> SVG:";
const MAX_ROUNDS: u32 = 4;

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ConvertRequest {
    pub id: u64,
    pub image_b64: String,
    pub mime: String,
    pub max_tokens: u32,
    pub temperature: f32,
    pub auto_continue: bool,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Backend {
    Local,
    Endpoint,
    Space,
}

pub fn resolve_backend(settings: &Settings, paths: &AppPaths) -> Backend {
    match settings.backend.as_str() {
        "local" => Backend::Local,
        "endpoint" => Backend::Endpoint,
        "space" => Backend::Space,
        _ => {
            if !(paths.venv_ready() && paths.model_ready()) {
                return Backend::Space;
            }
            // On macOS automatic mode prefers the hosted Space: local Apple
            // silicon inference is correct on CPU but far too slow for an
            // interactive app, and Metal output is still experimental.
            if cfg!(target_os = "macos") && settings.device == "auto" {
                Backend::Space
            } else {
                Backend::Local
            }
        }
    }
}

fn emit(app: &AppHandle, event: &str, payload: Value) {
    let _ = app.emit(event, payload);
}

/// Pulls the outermost <svg>…</svg> block out of a raw model response.
pub fn extract_svg(raw: &str) -> Option<String> {
    let start = raw.find("<svg")?;
    let end = raw.rfind("</svg>")?;
    if end < start {
        return None;
    }
    Some(raw[start..end + 6].to_string())
}

pub async fn run(app: AppHandle, req: ConvertRequest) {
    let state = app.state::<AppState>();
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut slot = state.cancel.lock().unwrap();
        *slot = Some(cancel.clone());
    }
    let settings = state.settings.lock().unwrap().clone();
    let paths = state.paths.clone();
    let engine = state.engine.clone();
    let backend = resolve_backend(&settings, &paths);

    emit(&app, "convert:start", json!({
        "id": req.id,
        "backend": match backend { Backend::Local => "local", Backend::Endpoint => "endpoint", _ => "space" },
    }));

    let started = std::time::Instant::now();
    let mut accumulated = String::new();
    let mut total_tokens = 0u32;
    let mut round = 0u32;

    loop {
        round += 1;
        let partial = accumulated.clone();
        let outcome = match backend {
            Backend::Local => gen_local(&app, &engine, &paths, &settings, &req, &partial, &cancel).await,
            Backend::Endpoint => gen_endpoint(&app, &settings, &req, &partial, &cancel).await,
            Backend::Space => gen_space(&app, &settings, &req, &partial, &cancel).await,
        };

        match outcome {
            Ok(text) => {
                accumulated.push_str(&text);
                total_tokens += text.chars().count() as u32;
                if extract_svg(&accumulated).is_some() {
                    break;
                }
            }
            Err(err) => {
                if err == "cancelled" {
                    emit(&app, "convert:error", json!({"id": req.id, "message": "Cancelled", "cancelled": true}));
                } else if !accumulated.trim().is_empty() {
                    // keep what we have: a partial drawing beats losing the take
                    break;
                } else {
                    emit(&app, "convert:error", json!({"id": req.id, "message": err}));
                }
                return;
            }
        }

        if !req.auto_continue || round >= MAX_ROUNDS || accumulated.trim().is_empty() {
            break;
        }
        emit(&app, "convert:round", json!({
            "id": req.id,
            "round": round + 1,
            "message": "Continuing the drawing…",
        }));
    }

    let svg = extract_svg(&accumulated);
    let incomplete = svg.is_none();
    emit(&app, "convert:done", json!({
        "id": req.id,
        "svg": svg,
        "raw": accumulated,
        "tokens": total_tokens,
        "rounds": round,
        "ms": started.elapsed().as_millis() as u64,
        "incomplete": incomplete,
    }));
}

async fn gen_local(
    app: &AppHandle,
    engine: &crate::engine::EngineHandle,
    paths: &AppPaths,
    settings: &Settings,
    req: &ConvertRequest,
    partial: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<String, String> {
    let mut rx = engine.ensure(app, paths, settings).await?;
    let id = req.id;
    engine
        .send(&json!({
            "id": id,
            "image_b64": req.image_b64,
            "max_tokens": req.max_tokens,
            "temperature": req.temperature,
            "partial_svg": partial,
        }))
        .await?;

    let mut produced = String::new();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(7200);
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            return Err("Local generation timed out".into());
        }
        match tokio::time::timeout(std::time::Duration::from_secs(30), rx.recv()).await {
            Ok(Ok(value)) => {
                if value.get("id").and_then(|v| v.as_u64()) != Some(id) {
                    continue;
                }
                match value.get("type").and_then(|t| t.as_str()).unwrap_or("") {
                    "delta" => {
                        let text = value.get("text").and_then(|t| t.as_str()).unwrap_or("");
                        if !text.is_empty() {
                            produced.push_str(text);
                            emit(app, "convert:delta", json!({
                                "id": id,
                                "text": text,
                                "tokens": value.get("tokens"),
                            }));
                        }
                    }
                    "done" => return Ok(produced),
                    "error" => {
                        let message = value
                            .get("message")
                            .and_then(|m| m.as_str())
                            .unwrap_or("Local engine error")
                            .to_string();
                        return Err(message);
                    }
                    _ => {}
                }
            }
            Ok(Err(tokio::sync::broadcast::error::RecvError::Lagged(_))) => continue,
            Ok(Err(_)) => return Err("Local engine stopped".into()),
            Err(_) => {
                if cancel.load(Ordering::SeqCst) {
                    return Err("cancelled".into());
                }
            }
        }
    }
}

async fn gen_endpoint(
    app: &AppHandle,
    settings: &Settings,
    req: &ConvertRequest,
    partial: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<String, String> {
    let base = settings.endpoint_base.trim_end_matches('/').to_string();
    let url = if base.ends_with("/v1") {
        format!("{base}/chat/completions")
    } else {
        format!("{base}/v1/chat/completions")
    };
    let prompt = if partial.is_empty() {
        PROMPT.to_string()
    } else {
        format!("{PROMPT}{partial}")
    };
    let body = json!({
        "model": settings.endpoint_model,
        "messages": [{
            "role": "user",
            "content": [
                {"type": "image_url", "image_url": {"url": format!("data:{};base64,{}", req.mime, req.image_b64)}},
                {"type": "text", "text": prompt},
            ]
        }],
        "temperature": req.temperature,
        "top_p": 1.0,
        "max_tokens": req.max_tokens.min(30000),
        "stream": true,
        "extra_body": {"top_k": 0, "repetition_penalty": 1},
    });

    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let mut request = client.post(&url).json(&body);
    if !settings.endpoint_key.is_empty() {
        request = request.bearer_auth(&settings.endpoint_key);
    }
    let response = request
        .send()
        .await
        .map_err(|e| format!("Cannot reach {url}: {e}"))?;
    if !response.status().is_success() {
        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        return Err(format!("Endpoint error {status}: {}", text.chars().take(400).collect::<String>()));
    }

    let mut produced = String::new();
    let mut stream = response.bytes_stream();
    let mut buffer = String::new();
    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        let chunk = chunk.map_err(|e| e.to_string())?;
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(pos) = buffer.find('\n') {
            let line = buffer[..pos].trim().to_string();
            buffer.drain(..=pos);
            let Some(data) = line.strip_prefix("data:") else { continue };
            let data = data.trim();
            if data.is_empty() || data == "[DONE]" {
                continue;
            }
            let Ok(value) = serde_json::from_str::<Value>(data) else { continue };
            if let Some(text) = value
                .get("choices")
                .and_then(|c| c.get(0))
                .and_then(|c| c.get("delta"))
                .and_then(|d| d.get("content"))
                .and_then(|t| t.as_str())
            {
                if !text.is_empty() {
                    produced.push_str(text);
                    emit(app, "convert:delta", json!({"id": req.id, "text": text}));
                }
            }
        }
    }
    Ok(produced)
}

async fn gen_space(
    app: &AppHandle,
    settings: &Settings,
    req: &ConvertRequest,
    partial: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<String, String> {
    let base = settings.space_url.trim_end_matches('/').to_string();
    let client = reqwest::Client::builder()
        .user_agent("SVG-Forge/0.1")
        .connect_timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;

    let bytes = crate::b64::decode(&req.image_b64)?;
    let mut upload = client
        .post(format!("{base}/upload"))
        .header("Content-Type", "application/octet-stream")
        .body(bytes);
    if !settings.hf_token.is_empty() {
        upload = upload.bearer_auth(&settings.hf_token);
    }
    let uploaded = upload.send().await.map_err(|e| format!("Cannot reach the Space: {e}"))?;
    if !uploaded.status().is_success() {
        let status = uploaded.status();
        let text = uploaded.text().await.unwrap_or_default();
        return Err(format!("Space upload failed ({status}): {}", text.chars().take(300).collect::<String>()));
    }
    let uploaded: Value = uploaded.json().await.map_err(|e| e.to_string())?;
    let path = uploaded
        .get("path")
        .and_then(|p| p.as_str())
        .ok_or("Space did not return an upload path")?
        .to_string();

    // The hosted Space sizes its ZeroGPU window from max_tokens and rejects
    // anything that would ask for more than ~90 s of A100 time; 2048 tokens is
    // the largest request it accepts. Longer drawings resume via continuation.
    let call = json!({
        "data": [path, req.temperature, req.max_tokens.min(2048), partial, null]
    });
    let mut request = client.post(format!("{base}/gradio_api/call/generate")).json(&call);
    if !settings.hf_token.is_empty() {
        request = request.bearer_auth(&settings.hf_token);
    }
    let response = request.send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        return Err(format!("Space call failed ({status}): {}", text.chars().take(300).collect::<String>()));
    }
    let payload: Value = response.json().await.map_err(|e| e.to_string())?;
    let event_id = payload
        .get("event_id")
        .and_then(|e| e.as_str())
        .ok_or("Space did not return an event id")?
        .to_string();

    let mut request = client.get(format!("{base}/gradio_api/call/generate/{event_id}"));
    if !settings.hf_token.is_empty() {
        request = request.bearer_auth(&settings.hf_token);
    }
    let response = request.send().await.map_err(|e| e.to_string())?;
    let mut produced = String::new();
    let mut stream = response.bytes_stream();
    let mut buffer = String::new();
    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        let chunk = chunk.map_err(|e| e.to_string())?;
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(pos) = buffer.find('\n') {
            let line = buffer[..pos].trim().to_string();
            buffer.drain(..=pos);
            let Some(data) = line.strip_prefix("data:") else { continue };
            let data = data.trim();
            if data.is_empty() || data == "null" {
                continue;
            }
            let Ok(arr) = serde_json::from_str::<Value>(data) else { continue };
            let Some(first) = arr.get(0) else { continue };
            let inner = match first {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            let Ok(event) = serde_json::from_str::<Value>(&inner) else { continue };
            if let Some(err) = event.get("error").and_then(|e| e.as_str()) {
                return Err(err.to_string());
            }
            if let Some(add) = event.get("add").and_then(|a| a.as_str()) {
                if !add.is_empty() {
                    produced.push_str(add);
                    emit(app, "convert:delta", json!({"id": req.id, "text": add, "tokens": event.get("tokens")}));
                }
            }
        }
    }
    Ok(produced)
}
