use std::fs;
use std::path::PathBuf;

fn usage_json_path() -> Option<PathBuf> {
    let home = dirs::home_dir()?;
    Some(home.join(".agentlings").join("state").join("usage.json"))
}

#[tauri::command]
pub fn read_usage_json() -> Result<Option<String>, String> {
    let Some(path) = usage_json_path() else {
        return Ok(None);
    };
    if !path.is_file() {
        return Ok(None);
    }
    fs::read_to_string(&path)
        .map(Some)
        .map_err(|e| format!("Read error: {e}"))
}
