use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SanitizedTaskNode {
    pub conversation_id: String,
    pub parent_id: Option<String>,
    pub root_id: String,
    pub is_subagent: bool,
    pub antigravity_title: Option<String>,
    pub neutral_label: String,
    pub status: String,
    pub needs_approval: bool,
    pub has_subagent_approval: bool,
    pub approval_kind: String,
    pub active_subagent_count: u32,
    pub total_subagent_count: u32,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub subagents: Vec<SanitizedTaskNode>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotSummary {
    pub running_count: u32,
    pub needs_approval_count: u32,
    pub completed_count: u32,
    #[serde(default)]
    pub error_count: u32,
    pub total_root_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RadarSnapshot {
    #[serde(rename = "type")]
    pub kind: String,
    pub protocol_version: u32,
    pub bridge_connected_to_antigravity: bool,
    pub server_time: String,
    pub summary: SnapshotSummary,
    #[serde(default)]
    pub tasks: Vec<SanitizedTaskNode>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RadarClientState {
    pub bridge_online: bool,
    pub bridge_connected_to_antigravity: bool,
    pub server_time: Option<String>,
    pub summary: SnapshotSummary,
    pub tasks: Vec<SanitizedTaskNode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeDescriptor {
    pub host: String,
    pub port: u16,
    pub token: String,
    #[serde(default)]
    pub pid: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteRecord {
    pub note: String,
    pub updated_at: String,
    pub synced_title: Option<String>,
}

pub type NotesMap = HashMap<String, NoteRecord>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTitleResponse {
    pub ok: bool,
    pub conversation_id: String,
    pub synced_title: Option<String>,
    pub error: Option<String>,
}
