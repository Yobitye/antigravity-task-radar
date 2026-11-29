import type { NotesMap, RadarClientState, SanitizedTaskNode } from "./types";

/** Browser-only preview data. Activated with `?demo` when not running inside Tauri. */
export const isDemoMode = () =>
  typeof window !== "undefined" && new URLSearchParams(window.location.search).has("demo");

const ago = (sec: number) => new Date(Date.now() - sec * 1000).toISOString();

function node(p: Partial<SanitizedTaskNode> & { conversationId: string }): SanitizedTaskNode {
  return {
    parentId: null,
    rootId: p.conversationId,
    isSubagent: false,
    antigravityTitle: null,
    neutralLabel: `Task #${p.conversationId.slice(0, 4).toUpperCase()}`,
    status: "completed",
    needsApproval: false,
    hasSubagentApproval: false,
    approvalKind: "none",
    activeSubagentCount: 0,
    totalSubagentCount: 0,
    createdAt: ago(3600),
    updatedAt: ago(60),
    subagents: [],
    ...p,
  };
}

export function demoRadarState(): RadarClientState {
  const tasks: SanitizedTaskNode[] = [
    node({
      conversationId: "a1f3",
      antigravityTitle: "重构 Task Radar 界面",
      status: "completed",
      hasSubagentApproval: true,
      activeSubagentCount: 2,
      totalSubagentCount: 3,
      updatedAt: ago(8),
      subagents: [
        node({ conversationId: "s1", isSubagent: true, status: "needs_approval", needsApproval: true, approvalKind: "interactive", updatedAt: ago(8) }),
        node({ conversationId: "s2", isSubagent: true, status: "running", updatedAt: ago(20) }),
        node({ conversationId: "s3", isSubagent: true, status: "completed", updatedAt: ago(240) }),
      ],
    }),
    node({
      conversationId: "b7c2",
      antigravityTitle: "迁移数据库到 Postgres 17",
      status: "needs_approval",
      needsApproval: true,
      approvalKind: "artifact_review",
      updatedAt: ago(42),
    }),
    node({ conversationId: "c9d0", antigravityTitle: "修复登录页 Safari 兼容问题", status: "running", updatedAt: ago(5) }),
    node({ conversationId: "d4e8", antigravityTitle: "整理周报素材", status: "completed", updatedAt: ago(900) }),
    node({ conversationId: "e2a6", antigravityTitle: "部署 staging 环境", status: "error", updatedAt: ago(1800) }),
    node({ conversationId: "f5b1", status: "completed", updatedAt: ago(7200) }),
  ];
  return {
    bridgeOnline: true,
    bridgeConnectedToAntigravity: true,
    serverTime: new Date().toISOString(),
    summary: { runningCount: 3, needsApprovalCount: 2, completedCount: 3, errorCount: 1, totalRootCount: tasks.length },
    tasks,
  };
}

export function demoNotes(): NotesMap {
  return {
    d4e8: { note: "周五前交", updatedAt: ago(800), syncedTitle: null },
  };
}
