use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// auto | local | endpoint | space
    pub backend: String,
    /// modelscope | hf-mirror
    pub mirror: String,
    /// zh | en
    pub language: String,
    /// auto | cuda | mps | cpu
    pub device: String,
    /// auto | 1024 | 2048
    pub resolution: String,
    pub endpoint_base: String,
    pub endpoint_model: String,
    pub endpoint_key: String,
    pub space_url: String,
    pub hf_token: String,
    pub max_tokens: u32,
    pub temperature: f32,
    pub auto_continue: bool,
    pub setup_complete: bool,
    /// cpu | cuda
    pub torch_variant: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            backend: "auto".into(),
            mirror: "modelscope".into(),
            language: "zh".into(),
            device: "auto".into(),
            resolution: "auto".into(),
            endpoint_base: "http://127.0.0.1:10000/v1".into(),
            endpoint_model: "Unlimited-SVG".into(),
            endpoint_key: String::new(),
            space_url: "https://akhaliq-unlimited-svg-zerogpu.hf.space".into(),
            hf_token: String::new(),
            max_tokens: 8192,
            temperature: 0.0,
            auto_continue: true,
            setup_complete: false,
            torch_variant: "cpu".into(),
        }
    }
}

impl Settings {
    pub fn load(path: &Path) -> Self {
        std::fs::read_to_string(path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let raw = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        std::fs::write(path, raw).map_err(|e| e.to_string())
    }
}
