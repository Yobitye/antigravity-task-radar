/**
 * Strict, content-free protocol shared between the official Antigravity
 * companion plugin bridge and the standalone Tauri desktop monitor app.
 *
 * COMPLIANCE & MINIMALISM INVARIANT:
 * No AI outputs, prompts, thoughts, diffs, tool arguments, or transcript
 * contents may ever appear in any type defined here.
 */

export type TaskStatus =
  | "running"
  | "needs_approval"
  | "completed"
  | "cancelling"
  | "error";

export type ApprovalKind = "none" | "interactive" | "artifact_review";

export interface SanitizedTaskNode {
  /** Official Antigravity conversation UUID */
  conversationId: string;
  /** Parent conversation UUID if this node is a subagent, else null */
  parentId: string | null;
  /** Root conversation UUID */
  rootId: string;
  /** True when spawned as a child subagent */
  isSubagent: boolean;
  /**
   * Explicit conversation title from Antigravity annotations (never state.summary
   * or AI output text). Null if unset.
   */
  antigravityTitle: string | null;
  /** Short neutral fallback label derived solely from conversationId */
  neutralLabel: string;
  /** Unified task status */
  status: TaskStatus;
  /** True when this task itself requires human confirmation (orange-yellow dot) */
  needsApproval: boolean;
  /** True when any descendant subagent requires human confirmation (bubble-up dot) */
  hasSubagentApproval: boolean;
  /** High-level non-sensitive approval signal source */
  approvalKind: ApprovalKind;
  /** Number of currently running descendant subagents */
  activeSubagentCount: number;
  /** Total known descendant subagents */
  totalSubagentCount: number;
  /** RFC 3339 timestamps */
  createdAt: string;
  updatedAt: string;
  /** Nested direct subagents */
  subagents: SanitizedTaskNode[];
}

export interface RadarSnapshot {
  type: "snapshot";
  protocolVersion: 1;
  bridgeConnectedToAntigravity: boolean;
  serverTime: string;
  summary: {
    runningCount: number;
    needsApprovalCount: number;
    completedCount: number;
    errorCount: number;
    totalRootCount: number;
  };
  tasks: SanitizedTaskNode[];
}

export interface BridgeDescriptor {
  protocolVersion: 1;
  host: "127.0.0.1";
  port: number;
  token: string;
  pid: number;
  startedAt: string;
  pluginVersion: string;
}

export interface HookEventEnvelope {
  conversationId: string;
  hookEventName:
    | "SessionStart"
    | "PreInvocation"
    | "PostInvocation"
    | "PreToolUse"
    | "PostToolUse"
    | "Stop";
  timestamp: string;
  workspaceHash?: string;
  /** Present only for PreToolUse / PostToolUse */
  toolCallId?: string;
  /** Present only for PreToolUse; strictly deterministic classification, never raw args */
  approvalSignal?: "none" | "interactive" | "artifact_feedback";
  isSubagentSpawn?: boolean;
  /** Present for Stop (and PostToolUse hasError) */
  terminationReason?: string;
  fullyIdle?: boolean;
  hasError?: boolean;
}

export interface SyncTitleRequest {
  title: string;
}

export interface SyncTitleResponse {
  ok: boolean;
  conversationId: string;
  syncedTitle?: string;
  error?: string;
}

export const PROTOCOL_VERSION = 1 as const;
export const BRIDGE_DESCRIPTOR_FILENAME = "bridge.json";
export const PLUGIN_DIR_NAME = "antigravity-task-radar";
