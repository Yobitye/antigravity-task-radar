export type TaskStatus =
  | "running"
  | "needs_approval"
  | "completed"
  | "cancelling"
  | "error";

export type ApprovalKind = "none" | "interactive" | "artifact_review";

export interface SanitizedTaskNode {
  conversationId: string;
  parentId: string | null;
  rootId: string;
  isSubagent: boolean;
  antigravityTitle: string | null;
  neutralLabel: string;
  status: TaskStatus;
  needsApproval: boolean;
  hasSubagentApproval: boolean;
  approvalKind: ApprovalKind;
  activeSubagentCount: number;
  totalSubagentCount: number;
  createdAt: string;
  updatedAt: string;
  subagents: SanitizedTaskNode[];
}

export interface SnapshotSummary {
  runningCount: number;
  needsApprovalCount: number;
  completedCount: number;
  errorCount: number;
  totalRootCount: number;
}

export interface RadarClientState {
  bridgeOnline: boolean;
  bridgeConnectedToAntigravity: boolean;
  serverTime: string | null;
  summary: SnapshotSummary;
  tasks: SanitizedTaskNode[];
}

export interface NoteRecord {
  note: string;
  updatedAt: string;
  syncedTitle: string | null;
}

export type NotesMap = Record<string, NoteRecord>;

export interface SyncTitleResponse {
  ok: boolean;
  conversationId: string;
  syncedTitle?: string;
  error?: string;
}
