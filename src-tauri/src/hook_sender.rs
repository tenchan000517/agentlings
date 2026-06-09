use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

const HOST: &str = "127.0.0.1";
const PORT: u16 = 19876;

fn peek_log_path() -> Option<std::path::PathBuf> {
    let home = dirs::home_dir()?;
    Some(home.join(".agentlings").join("state").join("hook-peek.jsonl"))
}

/// Append the latest hook payload to ~/.agentlings/state/hook-peek.jsonl,
/// keeping at most the most recent 200 lines so the file doesn't grow forever.
fn peek_append(buf: &[u8]) {
    let Some(path) = peek_log_path() else { return };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = f.write_all(buf);
        if !buf.ends_with(b"\n") {
            let _ = f.write_all(b"\n");
        }
    }
    // Trim if too long
    if let Ok(text) = std::fs::read_to_string(&path) {
        let lines: Vec<&str> = text.lines().collect();
        if lines.len() > 200 {
            let kept = &lines[lines.len() - 200..];
            let _ = std::fs::write(&path, kept.join("\n") + "\n");
        }
    }
}

/// Hook sender mode: read JSON from stdin, send to pet widget via TCP, then exit.
pub fn run_hook_sender() {
    let mut buf = Vec::new();
    if std::io::stdin().read_to_end(&mut buf).is_err() || buf.is_empty() {
        return;
    }

    // Validate JSON
    if serde_json::from_slice::<serde_json::Value>(&buf).is_err() {
        return;
    }

    // Debug peek log (best-effort, never fails the hook)
    peek_append(&buf);

    // Send to pet widget
    if let Ok(mut stream) = TcpStream::connect_timeout(
        &format!("{HOST}:{PORT}").parse().unwrap(),
        Duration::from_secs(1),
    ) {
        let _ = std::io::Write::write_all(&mut stream, &buf);
    }
}
