use crate::models::{BridgeDescriptor, RadarClientState, RadarSnapshot, SyncTitleResponse};
use crate::tray::update_tray_status;
use futures_util::{SinkExt, StreamExt};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::sync::RwLock;
use tokio_tungstenite::{
    connect_async,
    tungstenite::{client::IntoClientRequest, http::HeaderValue, Message},
};

pub const RADAR_EVENT_NAME: &str = "radar-state";

const WS_READ_TIMEOUT: Duration = Duration::from_secs(45);
const DESCRIPTOR_POLL_INTERVAL: Duration = Duration::from_secs(2);

static LOOPBACK_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn loopback_http_client() -> Result<&'static reqwest::Client, String> {
    if let Some(client) = LOOPBACK_HTTP_CLIENT.get() {
        return Ok(client);
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {e}"))?;
    let _ = LOOPBACK_HTTP_CLIENT.set(client);
    Ok(LOOPBACK_HTTP_CLIENT.get().expect("client initialized"))
}

fn encode_path_segment(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

/// Locate our own app-owned descriptor file written by the official companion plugin.
pub fn descriptor_path() -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("RADAR_BRIDGE_DIR") {
        if !custom.trim().is_empty() {
            return Some(PathBuf::from(custom).join("bridge.json"));
        }
    }

    #[cfg(target_os = "windows")]
    {
        dirs::data_local_dir().map(|d| d.join("antigravity-task-radar").join("bridge.json"))
    }

    #[cfg(not(target_os = "windows"))]
    {
        dirs::home_dir().map(|h| h.join(".antigravity-task-radar").join("bridge.json"))
    }
}

pub fn read_bridge_descriptor() -> Option<BridgeDescriptor> {
    let path = descriptor_path()?;
    let raw = fs::read_to_string(path).ok()?;
    let desc: BridgeDescriptor = serde_json::from_str(&raw).ok()?;
    if desc.host != "127.0.0.1" || desc.port == 0 || desc.token.len() < 16 {
        return None;
    }
    Some(desc)
}

async fn publish_state(
    app: &AppHandle,
    shared_state: &Arc<RwLock<RadarClientState>>,
    next: RadarClientState,
) {
    let online = next.bridge_online;
    let approval_count = next.summary.needs_approval_count;
    let running_count = next.summary.running_count;
    {
        let mut guard = shared_state.write().await;
        *guard = next.clone();
    }
    update_tray_status(app, online, approval_count, running_count);
    let _ = app.emit(RADAR_EVENT_NAME, &next);
}

fn build_ws_request(
    desc: &BridgeDescriptor,
) -> Option<tokio_tungstenite::tungstenite::handshake::client::Request> {
    let ws_url = format!("ws://{}:{}/ws", desc.host, desc.port);
    let mut req = ws_url.into_client_request().ok()?;
    let header_val = HeaderValue::from_str(&format!("Bearer {}", desc.token)).ok()?;
    req.headers_mut().insert("Authorization", header_val);
    Some(req)
}

/// Persistent loopback WebSocket worker connecting to the official companion plugin bridge.
/// Watches bridge.json for port/token/pid changes so it never stays pinned to an orphaned bridge.
pub fn spawn_bridge_watcher(app: AppHandle, shared_state: Arc<RwLock<RadarClientState>>) {
    tauri::async_runtime::spawn(async move {
        loop {
            let Some(desc) = read_bridge_descriptor() else {
                let was_online = shared_state.read().await.bridge_online;
                if was_online {
                    publish_state(&app, &shared_state, RadarClientState::default()).await;
                }
                tokio::time::sleep(Duration::from_millis(1200)).await;
                continue;
            };

            let Some(ws_req) = build_ws_request(&desc) else {
                tokio::time::sleep(Duration::from_millis(1500)).await;
                continue;
            };

            match connect_async(ws_req).await {
                Ok((mut ws_stream, _)) => {
                    let mut descriptor_changed = false;
                    let mut desc_ticker = tokio::time::interval(DESCRIPTOR_POLL_INTERVAL);
                    desc_ticker.tick().await; // consume immediate first tick

                    loop {
                        tokio::select! {
                            frame_res = tokio::time::timeout(WS_READ_TIMEOUT, ws_stream.next()) => {
                                match frame_res {
                                    Ok(Some(Ok(Message::Text(text)))) => {
                                        if let Ok(snapshot) =
                                            serde_json::from_str::<RadarSnapshot>(text.as_str())
                                        {
                                            let next = RadarClientState {
                                                bridge_online: true,
                                                bridge_connected_to_antigravity: snapshot
                                                    .bridge_connected_to_antigravity,
                                                server_time: Some(snapshot.server_time),
                                                summary: snapshot.summary,
                                                tasks: snapshot.tasks,
                                            };
                                            publish_state(&app, &shared_state, next).await;
                                        }
                                    }
                                    Ok(Some(Ok(Message::Ping(_)))) => {
                                        // Flush auto-queued Pong promptly so server liveness stays fresh
                                        if ws_stream.flush().await.is_err() {
                                            break;
                                        }
                                    }
                                    Ok(Some(Ok(Message::Pong(_)))) => {}
                                    Ok(Some(Ok(Message::Close(_))))
                                    | Ok(Some(Err(_)))
                                    | Ok(None)
                                    | Err(_) => break,
                                    _ => {}
                                }
                            }
                            _ = desc_ticker.tick() => {
                                if let Some(latest) = read_bridge_descriptor() {
                                    if latest != desc {
                                        descriptor_changed = true;
                                        let _ = ws_stream.close(None).await;
                                        break;
                                    }
                                }
                            }
                        }
                    }

                    if descriptor_changed {
                        // Switch immediately to the new bridge without flashing offline UI
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    } else {
                        publish_state(&app, &shared_state, RadarClientState::default()).await;
                        tokio::time::sleep(Duration::from_millis(1000)).await;
                    }
                }
                Err(_) => {
                    let was_online = shared_state.read().await.bridge_online;
                    if was_online {
                        publish_state(&app, &shared_state, RadarClientState::default()).await;
                    }
                    tokio::time::sleep(Duration::from_millis(1500)).await;
                }
            }
        }
    });
}

/// Optional explicit one-click sync of a local note to Antigravity conversation title.
pub async fn sync_title_via_bridge(
    conversation_id: &str,
    title: &str,
) -> Result<SyncTitleResponse, String> {
    let desc = read_bridge_descriptor()
        .ok_or_else(|| "配套插件桥接服务未连接，请确认 Antigravity 2.0 已运行并启用插件".to_string())?;

    let client = loopback_http_client()?;
    let encoded_id = encode_path_segment(conversation_id);
    let url = format!(
        "http://{}:{}/api/tasks/{}/sync-title",
        desc.host, desc.port, encoded_id
    );

    let res = client
        .post(url)
        .header("Authorization", format!("Bearer {}", desc.token))
        .json(&serde_json::json!({ "title": title }))
        .send()
        .await
        .map_err(|e| format!("请求同步接口失败: {e}"))?;

    let status = res.status();
    let body_text = res
        .text()
        .await
        .map_err(|e| format!("读取同步响应失败: {e}"))?;

    if let Ok(payload) = serde_json::from_str::<SyncTitleResponse>(&body_text) {
        if payload.ok {
            return Ok(payload);
        }
        return Err(payload
            .error
            .unwrap_or_else(|| format!("同步到 Antigravity 标题失败 (HTTP {})", status.as_u16())));
    }

    if !status.is_success() {
        return Err(format!("同步接口返回异常状态 HTTP {}", status.as_u16()));
    }

    Err("解析同步结果失败".to_string())
}
