import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CloudUpload,
  Pencil,
} from "lucide-react";
import type { NotesMap, SanitizedTaskNode } from "../types";

interface TaskRowProps {
  task: SanitizedTaskNode;
  notes: NotesMap;
  nowMs: number;
  depth?: number;
  index?: number;
  subagentIndex?: number;
  strictNeutralMode: boolean;
  onFocusAntigravity: () => void;
  onSaveNote: (conversationId: string, note: string) => Promise<void>;
  onSyncNote: (conversationId: string, title: string) => Promise<void>;
}

function formatRelativeTime(iso: string, nowMs: number): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 15) return "刚刚";
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  return `${Math.floor(diffHr / 24)} 天前`;
}

type Tone = "amber" | "blue" | "red" | "muted";

function statusMeta(task: SanitizedTaskNode): { label: string; tone: Tone } {
  switch (task.status) {
    case "needs_approval":
      return task.approvalKind === "artifact_review"
        ? { label: "方案待确认", tone: "amber" }
        : { label: "等待审批", tone: "amber" };
    case "running":
      return { label: "运行中", tone: "blue" };
    case "cancelling":
      return { label: "正在取消", tone: "muted" };
    case "error":
      return { label: "异常终止", tone: "red" };
    default:
      if (task.hasSubagentApproval) return { label: "子任务待确认", tone: "amber" };
      if (task.activeSubagentCount > 0) return { label: "子任务运行中", tone: "blue" };
      return { label: "已完成", tone: "muted" };
  }
}

const TONE_CLASS: Record<Tone, string> = {
  amber: "text-amber-ink font-medium",
  blue: "text-sys-blue",
  red: "text-sys-red",
  muted: "text-label-3",
};

const StatusGlyph: React.FC<{ task: SanitizedTaskNode; attention: boolean }> = ({
  task,
  attention,
}) => {
  if (attention) return <span className="approval-dot" aria-hidden />;
  if (task.status === "running" || task.activeSubagentCount > 0)
    return <span className="spinner" aria-hidden />;
  if (task.status === "cancelling")
    return (
      <span
        className="block w-3 h-3 rounded-full border-[1.5px] border-dashed border-label-3"
        aria-hidden
      />
    );
  if (task.status === "error")
    return <CircleAlert className="w-[15px] h-[15px] text-sys-red" strokeWidth={2.2} aria-hidden />;
  return <CircleCheck className="w-[15px] h-[15px] text-sys-green" strokeWidth={2.2} aria-hidden />;
};

export const TaskRow: React.FC<TaskRowProps> = ({
  task,
  notes,
  nowMs,
  depth = 0,
  index = 0,
  subagentIndex,
  strictNeutralMode,
  onFocusAntigravity,
  onSaveNote,
  onSyncNote,
}) => {
  const hasChildren = task.subagents.length > 0;
  const shouldAutoExpand =
    hasChildren || task.activeSubagentCount > 0 || task.hasSubagentApproval;

  const [expanded, setExpanded] = useState(shouldAutoExpand);
  const userToggledRef = useRef(false);
  const prevSubApprovalRef = useRef(task.hasSubagentApproval);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [syncing, setSyncing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const committingRef = useRef(false);

  // Auto-expand when subagents appear later or when a subagent newly needs approval
  useEffect(() => {
    const newlyNeedsSubApproval = task.hasSubagentApproval && !prevSubApprovalRef.current;
    prevSubApprovalRef.current = task.hasSubagentApproval;
    if (newlyNeedsSubApproval) setExpanded(true);
    else if (shouldAutoExpand && !userToggledRef.current) setExpanded(true);
  }, [shouldAutoExpand, task.hasSubagentApproval]);

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  const noteRecord = notes[task.conversationId];
  const localNote = noteRecord?.note?.trim() || "";
  const isSynced =
    Boolean(localNote) &&
    (task.antigravityTitle !== null
      ? task.antigravityTitle === localNote
      : noteRecord?.syncedTitle === localNote);

  // Amber attention: own approval, or a hidden subagent approval bubbling up while collapsed
  const attention = task.needsApproval || (!expanded && task.hasSubagentApproval);

  const isSub = depth > 0 || task.isSubagent;
  const paddedSubIndex =
    subagentIndex !== undefined ? String(subagentIndex).padStart(2, "0") : null;

  const primaryLabel = localNote
    ? localNote
    : !strictNeutralMode && task.antigravityTitle
      ? task.antigravityTitle
      : isSub
        ? paddedSubIndex
          ? `子智能体 ${paddedSubIndex}`
          : `子智能体 ${task.neutralLabel.replace("Task ", "")}`
        : task.neutralLabel;

  const meta = statusMeta(task);
  const isDone = meta.tone === "muted" && task.status === "completed";

  const startEdit = (e: React.MouseEvent) => {
    e.stopPropagation();
    committingRef.current = false;
    setDraft(localNote);
    setEditing(true);
  };

  const cancelEdit = () => {
    committingRef.current = true;
    setEditing(false);
  };

  const commitEdit = async () => {
    if (committingRef.current) return;
    committingRef.current = true;
    setEditing(false);
    const trimmed = draft.trim();
    if (trimmed !== localNote) await onSaveNote(task.conversationId, trimmed);
  };

  const handleSync = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!localNote || syncing || isSynced) return;
    setSyncing(true);
    try {
      await onSyncNote(task.conversationId, localNote);
    } finally {
      setSyncing(false);
    }
  };

  const toggleExpanded = (e: React.MouseEvent) => {
    e.stopPropagation();
    userToggledRef.current = true;
    setExpanded((v) => !v);
  };

  return (
    <div className="row">
      <div
        role="button"
        tabIndex={0}
        data-attention={attention}
        onClick={() => {
          if (!editing) onFocusAntigravity();
        }}
        onKeyDown={(e) => {
          if (!editing && e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            onFocusAntigravity();
          }
        }}
        title={attention ? "需要你确认 · 点击切到 Antigravity" : "点击切到 Antigravity"}
        className={[
          "row-main row-enter flex items-center gap-2.5",
          depth > 0 ? "pl-2 pr-1.5 py-[7px]" : "pl-2.5 pr-1.5 py-2",
        ].join(" ")}
        style={{ animationDelay: `${Math.min(index, 8) * 35}ms` }}
      >
        <div className="flex-shrink-0 grid place-items-center w-4 h-4">
          <StatusGlyph task={task} attention={attention} />
        </div>

        <div className="min-w-0 flex-1">
          {editing ? (
            <input
              ref={inputRef}
              type="text"
              value={draft}
              maxLength={60}
              aria-label="任务备注"
              placeholder="写个备注，回车保存"
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => void commitEdit()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void commitEdit();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelEdit();
                }
              }}
              className="note-input"
            />
          ) : (
            <>
              <div className="flex items-center gap-1 min-w-0">
                <span
                  className={[
                    "truncate leading-[18px]",
                    depth > 0 ? "text-[12.5px]" : "text-[13px] font-medium",
                    isDone ? "text-label-2" : "text-label",
                  ].join(" ")}
                >
                  {primaryLabel}
                </span>
                {localNote && (
                  <Pencil
                    className="flex-shrink-0 w-[11px] h-[11px] text-label-3"
                    strokeWidth={2.2}
                    aria-label="本地备注"
                  />
                )}
              </div>

              <div className="flex items-center gap-1.5 mt-px text-[11px] leading-4 text-label-3 tabular-nums">
                <span className={TONE_CLASS[meta.tone]}>{meta.label}</span>
                <span aria-hidden>·</span>
                <span>{formatRelativeTime(task.updatedAt, nowMs)}</span>
                {hasChildren && (
                  <button
                    type="button"
                    onClick={toggleExpanded}
                    aria-expanded={expanded}
                    className="inline-flex items-center gap-0.5 -my-0.5 px-1 py-0.5 rounded-[5px] text-label-2 hover:text-label hover:bg-fill-hover transition-colors"
                  >
                    <span>
                      {task.activeSubagentCount > 0
                        ? `${task.activeSubagentCount}/${task.totalSubagentCount} 子智能体`
                        : `${task.totalSubagentCount} 子智能体`}
                    </span>
                    <ChevronRight
                      className="chevron w-3 h-3"
                      data-open={expanded}
                      strokeWidth={2.4}
                    />
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        {!editing && (
          <div className="flex-shrink-0 flex items-center gap-0.5">
            {localNote && (
              <button
                type="button"
                onClick={handleSync}
                disabled={syncing}
                aria-label={isSynced ? "已同步到 Antigravity 标题" : "同步备注到 Antigravity 标题"}
                title={isSynced ? "已同步到 Antigravity 标题" : "同步备注到 Antigravity 标题"}
                className={["mini-btn", isSynced ? "!text-sys-green" : "reveal"].join(" ")}
              >
                {isSynced ? (
                  <Check className="w-3.5 h-3.5" strokeWidth={2.4} />
                ) : (
                  <CloudUpload
                    className={["w-3.5 h-3.5", syncing ? "animate-pulse" : ""].join(" ")}
                  />
                )}
              </button>
            )}

            <button
              type="button"
              onClick={startEdit}
              aria-label={localNote ? "修改备注" : "添加备注"}
              title={localNote ? "修改备注" : "添加备注"}
              className="mini-btn reveal"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>

            {attention && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onFocusAntigravity();
                }}
                aria-label="去 Antigravity 确认"
                className="pill-amber ml-0.5"
              >
                确认
                <ChevronRight className="w-3 h-3" strokeWidth={2.6} />
              </button>
            )}
          </div>
        )}
      </div>

      {hasChildren && (
        <div className="disclosure" data-open={expanded}>
          <div>
            <div className="relative ml-[17px] pl-2 pt-0.5 pb-1 space-y-px before:content-[''] before:absolute before:left-0 before:top-1 before:bottom-3 before:w-px before:bg-separator">
              {task.subagents.map((child, idx) => (
                <TaskRow
                  key={child.conversationId}
                  task={child}
                  notes={notes}
                  nowMs={nowMs}
                  depth={depth + 1}
                  index={idx}
                  subagentIndex={idx + 1}
                  strictNeutralMode={strictNeutralMode}
                  onFocusAntigravity={onFocusAntigravity}
                  onSaveNote={onSaveNote}
                  onSyncNote={onSyncNote}
                />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
