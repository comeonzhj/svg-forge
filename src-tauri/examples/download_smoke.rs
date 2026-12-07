// Smoke test for the model downloader: real HTTP, real resume, small files.
// cargo run --example download_smoke -- <mirror> <dest-dir>
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use svg_forge_lib::model::{download_files, ModelFile};

static FILES: &[ModelFile] = &[
    ModelFile { name: "config.json", size: 2_898 },
    ModelFile { name: "configuration.json", size: 76 },
    ModelFile { name: "modeling_unlimitedsvg.py", size: 40_143 },
    ModelFile { name: "tokenizer.json", size: 10_350_376 },
];

#[tokio::main]
async fn main() {
    let mirror = std::env::args().nth(1).unwrap_or_else(|| "modelscope".into());
    let dest = PathBuf::from(
        std::env::args()
            .nth(2)
            .unwrap_or_else(|| "/tmp/svgforge-dl-test".into()),
    );
    std::fs::create_dir_all(&dest).unwrap();

    // pre-seed a partial file so the resume path is exercised
    let part = dest.join("tokenizer.json.part");
    if !part.exists() {
        std::fs::write(&part, vec![0u8; 4096]).unwrap();
    }

    let started = std::time::Instant::now();
    match download_files(None, &mirror, dest.clone(), FILES, Arc::new(AtomicBool::new(false)), 0.0, 100.0).await {
        Ok(()) => {
            println!("ok in {:?}", started.elapsed());
            for f in FILES {
                let path = dest.join(f.name);
                let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                println!("{} {} bytes (expected {})", f.name, size, f.size);
                assert_eq!(size, f.size, "size mismatch for {}", f.name);
            }
            println!("resume + download verified");
        }
        Err(err) => {
            eprintln!("FAILED: {err}");
            std::process::exit(1);
        }
    }
}
