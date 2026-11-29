import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { NotesMap, RadarClientState, SyncTitleResponse } from "./types";
import { demoNotes, demoRadarState, isDemoMode } from "./demo";

const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function fetchRadarState(): Promise<RadarClientState> {
  if (!isTauriRuntime()) {
    if (isDemoMode()) return demoRadarState();
    return {
      bridgeOnline: false,
      bridgeConnectedToAntigravity: false,
      serverTime: null,
      summary: {
        runningCount: 0,
        needsApprovalCount: 0,
        completedCount: 0,
        errorCount: 0,
        totalRootCount: 0,
      },
      tasks: [],
    };
  }
  return invoke<RadarClientState>("get_radar_state");
}

export async function subscribeRadarState(
  onUpdate: (state: RadarClientState) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<RadarClientState>("radar-state", (event) => {
    onUpdate(event.payload);
  });
}

export async function fetchNotes(): Promise<NotesMap> {
  if (!isTauriRuntime()) return isDemoMode() ? demoNotes() : {};
  return invoke<NotesMap>("get_notes");
}

export async function saveLocalNote(
  conversationId: string,
  note: string
): Promise<NotesMap> {
  if (!isTauriRuntime()) return {};
  return invoke<NotesMap>("save_note", { conversationId, note });
}

export async function syncNoteToAntigravity(
  conversationId: string,
  title: string
): Promise<SyncTitleResponse> {
  if (!isTauriRuntime()) {
    return { ok: false, conversationId, error: "Not in Tauri runtime" };
  }
  return invoke<SyncTitleResponse>("sync_note_to_antigravity", {
    conversationId,
    title,
  });
}

export async function focusAntigravity(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("focus_antigravity");
}

export async function setAlwaysOnTop(alwaysOnTop: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("set_always_on_top", { alwaysOnTop });
}

export async function hideFloatingWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("hide_window");
}
