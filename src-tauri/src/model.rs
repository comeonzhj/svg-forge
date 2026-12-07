use futures_util::StreamExt;
use serde_json::json;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

pub struct ModelFile {
    pub name: &'static str,
    pub size: u64,
}

pub const MODEL_FILES: &[ModelFile] = &[
    ModelFile { name: "config.json", size: 2_898 },
    ModelFile { name: "configuration.json", size: 76 },
    ModelFile { name: "configuration_deepseek_v2.py", size: 10_646 },
    ModelFile { name: "conversation.py", size: 9_253 },
    ModelFile { name: "deepencoder.py", size: 38_008 },
    ModelFile { name: "modeling_deepseekv2.py", size: 82_954 },
    ModelFile { name: "modeling_unlimitedsvg.py", size: 40_143 },
    ModelFile { name: "processor_config.json", size: 460 },
    ModelFile { name: "special_tokens_map.json", size: 801 },
    ModelFile { name: "tokenizer.json", size: 10_350_376 },
    ModelFile { name: "tokenizer_config.json", size: 760_325 },
    ModelFile { name: "model.safetensors.index.json", size: 257_611 },
    ModelFile { name: "model-00001-of-000001.safetensors", size: 6_672_547_088 },
];

pub fn total_bytes() -> u64 {
    MODEL_FILES.iter().map(|f| f.size).sum()
}

fn url(mirror: &str, file: &str) -> String {
    if mirror == "hf-mirror" {
        format!("https://hf-mirror.com/baidu/Unlimited-SVG/resolve/main/{file}")
    } else {
        format!(
            "https://www.modelscope.cn/api/v1/models/baidu/Unlimited-SVG/repo?Revision=master&FilePath={file}"
        )
    }
}

fn emit(app: Option<&AppHandle>, payload: serde_json::Value) {
    if let Some(app) = app {
        let _ = app.emit("setup:progress", payload);
    }
}

/// Downloads the weights with resume support. Returns the model directory.
pub async fn download_model(
    app: AppHandle,
    mirror: String,
    dest: PathBuf,
    cancel: Arc<AtomicBool>,
    base_percent: f64,
    span_percent: f64,
) -> Result<(), String> {
    download_files(Some(&app), &mirror, dest, MODEL_FILES, cancel, base_percent, span_percent).await
}

/// Shared implementation, also exercised by examples/download_smoke.rs.
pub async fn download_files(
    app: Option<&AppHandle>,
    mirror: &str,
    dest: PathBuf,
    files: &[ModelFile],
    cancel: Arc<AtomicBool>,
    base_percent: f64,
    span_percent: f64,
) -> Result<(), String> {
    std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    // No total request timeout: a 6.7 GB stream over a slow link runs for hours.
    // Idle stalls are caught per-read by the retry loop instead.
    let client = reqwest::Client::builder()
        .user_agent("SVG-Forge/0.1 (+https://github.com/comeonzhj/svg-forge)")
        .connect_timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;

    let total: u64 = files.iter().map(|f| f.size).sum();
    let mut completed: u64 = files
        .iter()
        .filter(|f| dest.join(f.name).exists())
        .map(|f| f.size)
        .sum();

    for file in files {
        let final_path = dest.join(file.name);
        if final_path.exists() {
            continue;
        }
        let part_path = dest.join(format!("{}.part", file.name));
        let mut have = std::fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
        if have > file.size {
            let _ = std::fs::remove_file(&part_path);
            have = 0;
        }

        let mut attempt = 0;
        loop {
            if cancel.load(Ordering::SeqCst) {
                return Err("cancelled".into());
            }
            attempt += 1;
            if attempt > 4 {
                return Err(format!("download failed after retries: {}", file.name));
            }
            let mut request = client.get(url(&mirror, file.name));
            if have > 0 {
                request = request.header(reqwest::header::RANGE, format!("bytes={}-", have));
            }
            let response = match request.send().await {
                Ok(r) => r,
                Err(err) => {
                    emit(app, json!({"stage":"model","log":format!("{}: {}", file.name, err),"percent": base_percent + span_percent * (completed as f64 / total as f64)}));
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    continue;
                }
            };
            if !response.status().is_success() {
                emit(app, json!({"stage":"model","log":format!("{}: HTTP {}", file.name, response.status())}));
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                continue;
            }
            let resumed = response.status() == reqwest::StatusCode::PARTIAL_CONTENT;
            if !resumed {
                have = 0;
            }
            let mut out = match tokio::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&part_path)
                .await
            {
                Ok(f) => f,
                Err(err) => return Err(format!("cannot open {}: {err}", part_path.display())),
            };
            if have == 0 {
                // truncate stale bytes when the server ignored the range
                drop(out);
                out = tokio::fs::File::create(&part_path).await.map_err(|e| e.to_string())?;
            }

            let mut stream = response.bytes_stream();
            let mut last_emit = std::time::Instant::now();
            let mut failed = false;
            while let Some(chunk) = stream.next().await {
                if cancel.load(Ordering::SeqCst) {
                    return Err("cancelled".into());
                }
                match chunk {
                    Ok(bytes) => {
                        use tokio::io::AsyncWriteExt;
                        if let Err(err) = out.write_all(&bytes).await {
                            return Err(format!("write failed: {err}"));
                        }
                        have += bytes.len() as u64;
                        if last_emit.elapsed().as_millis() > 200 {
                            last_emit = std::time::Instant::now();
                            let overall = completed as f64 + have as f64;
                            emit(
                                app,
                                json!({
                                    "stage": "model",
                                    "file": file.name,
                                    "filePercent": (have as f64 / file.size as f64 * 100.0).min(100.0),
                                    "percent": base_percent + span_percent * (overall / total as f64),
                                    "bytes": overall as u64,
                                    "total": total,
                                    "label": "Downloading model weights",
                                }),
                            );
                        }
                    }
                    Err(err) => {
                        emit(app, json!({"stage":"model","log":format!("{} interrupted: {}", file.name, err)}));
                        failed = true;
                        break;
                    }
                }
            }
            use tokio::io::AsyncWriteExt;
            let _ = out.flush().await;
            drop(out);
            if failed {
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                continue;
            }
            if file.size > 0 && have < file.size {
                // short read: keep the partial file and retry with a range request
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                continue;
            }
            tokio::fs::rename(&part_path, &final_path)
                .await
                .map_err(|e| e.to_string())?;
            completed += file.size;
            break;
        }
    }

    emit(
        app,
        json!({"stage":"model","percent": base_percent + span_percent, "label":"Model ready"}),
    );
    Ok(())
}
