mod bridge;
mod focus;
mod models;
mod notes;
mod tray;

use models::{NotesMap, RadarClientState, SyncTitleResponse};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State, WebviewWindow, WindowEvent};
use tokio::sync::RwLock;

struct AppState {
    radar: Arc<RwLock<RadarClientState>>,
    notes: Mutex<NotesMap>,
}

#[tauri::command]
async fn get_radar_state(state: State<'_, AppState>) -> Result<RadarClientState, String> {
    Ok(state.radar.read().await.clone())
}

#[tauri::command]
fn get_notes(state: State<'_, AppState>) -> Result<NotesMap, String> {
    let guard = state
        .notes
        .lock()
        .map_err(|_| "读取备注锁异常".to_string())?;
    Ok(guard.clone())
}

#[tauri::command]
fn save_note(
    app: AppHandle,
    state: State<'_, AppState>,
    conversation_id: String,
    note: String,
) -> Result<NotesMap, String> {
    let mut guard = state
        .notes
        .lock()
        .map_err(|_| "写入备注锁异常".to_string())?;
    notes::upsert_local_note(&app, &mut guard, conversation_id, note)
}

#[tauri::command]
async fn sync_note_to_antigravity(
    app: AppHandle,
    state: State<'_, AppState>,
    conversation_id: String,
    title: String,
) -> Result<SyncTitleResponse, String> {
    let resp = bridge::sync_title_via_bridge(&conversation_id, &title).await?;
    if resp.ok {
        let synced = resp.synced_title.clone().unwrap_or(title);
        if let Ok(mut guard) = state.notes.lock() {
            let _ = notes::mark_note_synced(&app, &mut guard, &conversation_id, synced);
        }
    }
    Ok(resp)
}

#[tauri::command]
async fn focus_antigravity() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(focus::focus_antigravity_app)
        .await
        .map_err(|e| format!("唤起 Antigravity 线程异常: {e}"))?
}

#[tauri::command]
fn set_always_on_top(window: WebviewWindow, always_on_top: bool) -> Result<(), String> {
    window
        .set_always_on_top(always_on_top)
        .map_err(|e| format!("设置窗口置顶失败: {e}"))
}

#[tauri::command]
fn hide_window(window: WebviewWindow) -> Result<(), String> {
    window.hide().map_err(|e| format!("隐藏窗口失败: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let initial_notes = notes::load_notes(app.handle());
            let shared_radar = Arc::new(RwLock::new(RadarClientState::default()));

            app.manage(AppState {
                radar: shared_radar.clone(),
                notes: Mutex::new(initial_notes),
            });

            tray::setup_tray(app.handle())?;
            bridge::spawn_bridge_watcher(app.handle().clone(), shared_radar);
            Ok(())
        })
        .on_window_event(|window, event| {
            // Keep monitoring alive in system tray when user closes the floating HUD
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_radar_state,
            get_notes,
            save_note,
            sync_note_to_antigravity,
            focus_antigravity,
            set_always_on_top,
            hide_window
        ])
        .run(tauri::generate_context!())
        .expect("error while running Antigravity Task Radar");
}
