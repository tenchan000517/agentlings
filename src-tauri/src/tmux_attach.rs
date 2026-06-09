// Handle a pet click: (1) open/focus VS Code at the session's cwd, and
// (2) return the `tmux attach -t <name>` command so the user can pick the
// session up from any terminal.
//
// (1) uses plain `code <cwd>` — NEVER `-r`/`--reuse-window`. `-r` replaces the
//     contents of the last active window, forcing a reload that kills the
//     integrated terminal (and the Claude session running in it). Plain `code`
//     focuses an existing window for that folder, or opens a new one, and never
//     touches any other window. It's spawned fire-and-forget so the click stays
//     snappy (VS Code's CLI is slow; we don't block the toast on it).
//
// (2) The user runs each worker session inside a named tmux session whose pane
//     cwd matches the cwd from the hook. We look it up by listing panes and
//     matching pane_current_path. tmux allows multiple clients per session, so
//     attaching from a new terminal simply continues the live session.

#[cfg(windows)]
use std::os::windows::process::CommandExt;

fn shell_quote_single(s: &str) -> String {
    // POSIX single-quote escape: ' -> '\''
    s.replace('\'', r"'\''")
}

/// Open / focus VS Code at `cwd`. Fire-and-forget; never blocks.
fn open_vscode(cwd: &str) {
    let bash_cmd = format!("code '{}'", shell_quote_single(cwd));
    let mut cmd = std::process::Command::new("wsl.exe");
    cmd.args(["-e", "bash", "-lc", &bash_cmd]);
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW to avoid a console flash on each click
        cmd.creation_flags(0x08000000);
    }
    let _ = cmd.spawn();
}

/// Find the tmux session whose pane cwd matches `cwd`; return its attach command.
fn tmux_attach_command(cwd: &str) -> Result<String, String> {
    // `|` is a safe delimiter: it never appears in these session names or paths.
    let bash_cmd = "tmux list-panes -a -F '#{session_name}|#{pane_current_path}' 2>/dev/null";
    let mut cmd = std::process::Command::new("wsl.exe");
    cmd.args(["-e", "bash", "-lc", bash_cmd]);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000);
    }

    let output = cmd.output().map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&output.stdout);

    for line in text.lines() {
        if let Some((name, path)) = line.split_once('|') {
            if path.trim().trim_end_matches('/') == cwd {
                return Ok(format!("tmux attach -t {}", name.trim()));
            }
        }
    }

    Err(format!("no tmux session for {cwd}"))
}

#[tauri::command]
pub fn open_session(cwd: String) -> Result<String, String> {
    let cwd_norm = cwd.trim().replace('\\', "/");
    let cwd_norm = cwd_norm.trim_end_matches('/');
    if cwd_norm.is_empty() {
        return Err("empty cwd".to_string());
    }

    // 1. Bring up the editor (non-blocking).
    open_vscode(cwd_norm);

    // 2. Resolve the tmux attach command (fast — returned for the toast).
    tmux_attach_command(cwd_norm)
}

/// Restore (un-minimize) and bring forward every open VS Code window at once.
/// Returns how many VS Code windows were found. Windows-only via PowerShell +
/// user32; on non-Windows it's a no-op returning 0.
#[tauri::command]
pub fn focus_all_vscode() -> Result<u32, String> {
    #[cfg(windows)]
    {
        let ps = r#"Add-Type -Name U -Namespace W -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int n); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);'; $w=Get-Process Code -ErrorAction SilentlyContinue | Where-Object {$_.MainWindowHandle -ne 0}; $w | ForEach-Object { [W.U]::ShowWindowAsync($_.MainWindowHandle,9) | Out-Null; [W.U]::SetForegroundWindow($_.MainWindowHandle) | Out-Null }; ($w | Measure-Object).Count"#;
        let mut cmd = std::process::Command::new("powershell.exe");
        cmd.args(["-NoProfile", "-NonInteractive", "-Command", ps]);
        cmd.creation_flags(0x08000000);
        let output = cmd.output().map_err(|e| e.to_string())?;
        let text = String::from_utf8_lossy(&output.stdout);
        let count = text
            .lines()
            .filter_map(|l| l.trim().parse::<u32>().ok())
            .last()
            .unwrap_or(0);
        Ok(count)
    }
    #[cfg(not(windows))]
    {
        Ok(0)
    }
}

/// Return the cwd (pane_current_path) of every live tmux pane, normalized
/// (forward slashes, no trailing slash). Used for lazy session-liveness checks:
/// a pet whose cwd is no longer in this set has had its tmux session closed.
#[tauri::command]
pub fn live_session_cwds() -> Result<Vec<String>, String> {
    let bash_cmd = "tmux list-panes -a -F '#{pane_current_path}' 2>/dev/null";
    let mut cmd = std::process::Command::new("wsl.exe");
    cmd.args(["-e", "bash", "-lc", bash_cmd]);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000);
    }

    let output = cmd.output().map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&output.stdout);

    let cwds = text
        .lines()
        .map(|l| l.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .collect();
    Ok(cwds)
}
