use base64::Engine;

pub fn encode(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

pub fn decode(input: &str) -> Result<Vec<u8>, String> {
    let trimmed = input
        .split_once(";base64,")
        .map(|(_, rest)| rest)
        .unwrap_or(input);
    base64::engine::general_purpose::STANDARD
        .decode(trimmed.trim())
        .map_err(|e| format!("invalid base64 image: {e}"))
}
