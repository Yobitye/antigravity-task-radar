use crate::models::{NoteRecord, NotesMap};
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

fn notes_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建应用数据目录: {e}"))?;
    Ok(dir.join("notes.json"))
}

pub fn load_notes(app: &AppHandle) -> NotesMap {
    let Ok(path) = notes_file_path(app) else {
        return NotesMap::new();
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return NotesMap::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_notes(app: &AppHandle, notes: &NotesMap) -> Result<(), String> {
    let path = notes_file_path(app)?;
    let tmp = path.with_extension("json.tmp");
    let body = serde_json::to_string_pretty(notes)
        .map_err(|e| format!("序列化本地备注失败: {e}"))?;
    fs::write(&tmp, &body).map_err(|e| format!("写入临时备注文件失败: {e}"))?;

    #[cfg(target_os = "windows")]
    {
        if fs::rename(&tmp, &path).is_err() {
            let _ = fs::remove_file(&path);
            if let Err(e) = fs::rename(&tmp, &path) {
                let _ = fs::remove_file(&tmp);
                return Err(format!("保存本地备注失败: {e}"));
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Err(e) = fs::rename(&tmp, &path) {
            let _ = fs::remove_file(&tmp);
            return Err(format!("保存本地备注失败: {e}"));
        }
    }

    Ok(())
}

pub fn now_epoch_secs_str() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    format!("{secs}")
}

pub fn upsert_local_note(
    app: &AppHandle,
    notes: &mut NotesMap,
    conversation_id: String,
    note: String,
) -> Result<NotesMap, String> {
    let trimmed = note.trim().to_string();
    if trimmed.is_empty() {
        notes.remove(&conversation_id);
    } else {
        let prev_synced = notes
            .get(&conversation_id)
            .and_then(|r| r.synced_title.clone());
        notes.insert(
            conversation_id,
            NoteRecord {
                note: trimmed,
                updated_at: now_epoch_secs_str(),
                synced_title: prev_synced,
            },
        );
    }
    save_notes(app, notes)?;
    Ok(notes.clone())
}

pub fn mark_note_synced(
    app: &AppHandle,
    notes: &mut NotesMap,
    conversation_id: &str,
    synced_title: String,
) -> Result<NotesMap, String> {
    if let Some(record) = notes.get_mut(conversation_id) {
        record.synced_title = Some(synced_title);
        record.updated_at = now_epoch_secs_str();
        save_notes(app, notes)?;
    }
    Ok(notes.clone())
}
