use std::process::Command;

/// Bring the Google Antigravity 2.0 desktop window to the foreground cleanly
/// using OS-standard window activation commands.
pub fn focus_antigravity_app() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // Combine AppleScript activate (switches Spaces & brings active window forward)
        // with `open -b` (unminimizes/reopens if hidden or minimized).
        let osa_ok = Command::new("osascript")
            .args([
                "-e",
                r#"tell application id "com.google.antigravity" to activate"#,
            ])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);

        let open_ok = Command::new("open")
            .args(["-b", "com.google.antigravity"])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);

        if osa_ok || open_ok {
            return Ok(());
        }

        // Fallback: activate by application name
        let fallback = Command::new("open")
            .args(["-a", "Antigravity"])
            .status()
            .map_err(|e| format!("无法唤起 Antigravity: {e}"))?;

        if fallback.success() {
            Ok(())
        } else {
            Err("未检测到正在运行或已安装的 Antigravity 应用".to_string())
        }
    }

    #[cfg(target_os = "windows")]
    {
        // Activate existing Antigravity window via standard Windows Shell COM AppActivate
        let ps_script = r#"
$wshell = New-Object -ComObject WScript.Shell
$proc = Get-Process | Where-Object { $_.ProcessName -match 'Antigravity' -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if ($proc) {
  [void]$wshell.AppActivate($proc.Id)
  exit 0
}
exit 1
"#;
        let status = Command::new("powershell")
            .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", ps_script])
            .status()
            .map_err(|e| format!("无法唤起 Antigravity 窗口: {e}"))?;

        if status.success() {
            Ok(())
        } else {
            Err("未找到运行中的 Antigravity 窗口".to_string())
        }
    }

    #[cfg(target_os = "linux")]
    {
        if let Ok(s) = Command::new("wmctrl").args(["-a", "Antigravity"]).status() {
            if s.success() {
                return Ok(());
            }
        }
        if let Ok(s) = Command::new("xdotool")
            .args(["search", "--name", "Antigravity", "windowactivate"])
            .status()
        {
            if s.success() {
                return Ok(());
            }
        }
        Err("请安装 wmctrl 或 xdotool，或手动切换到 Antigravity 窗口".to_string())
    }
}
