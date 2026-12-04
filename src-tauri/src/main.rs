#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! ForgeAgent desktop shell.
//!
//! The shell is deliberately thin: it spawns the ForgeAgent core server
//! (a Bun-compiled sidecar binary) on a random localhost port with a
//! per-launch token, waits for the server's "listening at …" stdout
//! line, then opens the main window at that URL with the token in the
//! query string (the UI stores it and sends it as a header from then
//! on). All product logic lives in the server; closing the app kills
//! the sidecar.

use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

struct SidecarState(Mutex<Option<CommandChild>>);

/// Per-launch API token. It only gates the localhost API against other
/// local processes for this run, so a time+pid mix is sufficient.
fn make_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut x = nanos ^ ((std::process::id() as u128) << 64) ^ 0x9E37_79B9_7F4A_7C15;
    let mut out = String::with_capacity(48);
    for _ in 0..3 {
        x = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = x;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^= z >> 31;
        out.push_str(&format!("{:016x}", z as u64));
    }
    out
}

/// Extracts the port from the server's stdout line:
/// "ForgeAgent server 1.0.0 listening at http://127.0.0.1:51234 …"
fn parse_listening_port(text: &str) -> Option<u16> {
    let marker = "listening at http://";
    let start = text.find(marker)? + marker.len();
    let rest = &text[start..];
    let colon = rest.find(':')?;
    let after = &rest[colon + 1..];
    let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse::<u16>().ok()
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(SidecarState(Mutex::new(None)))
        .setup(|app| {
            let handle = app.handle().clone();
            let token = make_token();
            let (mut rx, child) = app
                .shell()
                .sidecar("forgeagent-server")
                .expect("forgeagent-server sidecar is not configured")
                .args(["--port", "0", "--token", token.as_str()])
                .spawn()
                .expect("failed to spawn the forgeagent-server sidecar");
            if let Some(state) = handle.try_state::<SidecarState>() {
                *state.0.lock().expect("sidecar state poisoned") = Some(child);
            }
            tauri::async_runtime::spawn(async move {
                let mut buf = String::new();
                while let Some(event) = rx.recv().await {
                    match event {
                        CommandEvent::Stdout(bytes) => {
                            buf.push_str(&String::from_utf8_lossy(&bytes));
                            if let Some(port) = parse_listening_port(&buf) {
                                let url = format!("http://127.0.0.1:{port}/?token={token}");
                                let h = handle.clone();
                                let _ = handle.run_on_main_thread(move || {
                                    if let Ok(parsed) = url.parse() {
                                        let _ = WebviewWindowBuilder::new(
                                            &h,
                                            "main",
                                            WebviewUrl::External(parsed),
                                        )
                                        .title("ForgeAgent")
                                        // Custom integrated title bar
                                        // (OpenCode-style): no native
                                        // decorations — the app's own
                                        // top strip carries the drag
                                        // region and window controls.
                                        .decorations(false)
                                        .inner_size(1280.0, 820.0)
                                        .min_inner_size(900.0, 600.0)
                                        .build();
                                    }
                                });
                                break;
                            }
                        }
                        CommandEvent::Terminated(_) => break,
                        _ => {}
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building ForgeAgent")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                if let Some(state) = app.try_state::<SidecarState>() {
                    if let Ok(mut guard) = state.0.lock() {
                        if let Some(child) = guard.take() {
                            let _ = child.kill();
                        }
                    }
                }
            }
        });
}
