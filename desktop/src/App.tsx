import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Hash, Minus, Pin, PinOff, Radar } from "lucide-react";
import {
  fetchNotes,
  fetchRadarState,
  focusAntigravity,
  hideFloatingWindow,
  saveLocalNote,
  setAlwaysOnTop,
  subscribeRadarState,
  syncNoteToAntigravity,
} from "./api";
import { TaskRow } from "./components/TaskRow";
import type { NotesMap, RadarClientState, SanitizedTaskNode } from "./types";

const INITIAL_STATE: RadarClientState = {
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

/* ---------- small helpers ---------- */

function usePersistentState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* ignore */
    }
  }, [key, value]);
  return [value, setValue] as const;
}

const Num: React.FC<{ value: number }> = ({ value }) => (
  <span key={value} className="num-roll tabular-nums">
    {value}
  </span>
);

function isActive(t: SanitizedTaskNode) {
  return (
    t.needsApproval ||
    t.hasSubagentApproval ||
    t.status === "running" ||
    t.status === "needs_approval" ||
    t.status === "cancelling" ||
    t.activeSubagentCount > 0
  );
}

function rank(t: SanitizedTaskNode) {
  if (t.needsApproval || t.hasSubagentApproval) return 0;
  if (t.status === "running" || t.activeSubagentCount > 0) return 1;
  if (t.status === "cancelling") return 2;
  if (t.status === "error") return 3;
  return 4;
}

const byRecent = (a: SanitizedTaskNode, b: SanitizedTaskNode) =>
  Date.parse(b.updatedAt) - Date.parse(a.updatedAt);

/* ---------- app ---------- */

export const App: React.FC = () => {
  const [radar, setRadar] = useState<RadarClientState>(INITIAL_STATE);
  const [notes, setNotes] = useState<NotesMap>({});
  const [pinned, setPinned] = usePersistentState("radar.pinned", true);
  const [strictNeutralMode, setStrictNeutralMode] = usePersistentState("radar.neutral", false);
  const [doneCollapsed, setDoneCollapsed] = usePersistentState("radar.doneCollapsed", false);
  const [toast, setToast] = useState<{ msg: string; leaving: boolean } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [scrolled, setScrolled] = useState(false);
  const toastTimers = useRef<number[]>([]);

  const showToast = (msg: string) => {
    toastTimers.current.forEach((t) => window.clearTimeout(t));
    setToast({ msg, leaving: false });
    toastTimers.current = [
      window.setTimeout(() => setToast((t) => (t ? { ...t, leaving: true } : t)), 2000),
      window.setTimeout(() => setToast(null), 2200),
    ];
  };

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => {
      window.clearInterval(timer);
      toastTimers.current.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  // Re-apply a persisted "unpinned" preference on launch
  useEffect(() => {
    if (!pinned) void setAlwaysOnTop(false).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let active = true;
    let receivedLiveEvent = false;
    let unlisten: (() => void) | null = null;

    // Subscribe first so initial fetchRadarState() can never clobber a newer live push
    void subscribeRadarState((next) => {
      receivedLiveEvent = true;
      if (active) {
        setRadar(next);
        setNowMs(Date.now());
      }
    })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});

    void fetchRadarState()
      .then((s) => {
        if (active && !receivedLiveEvent) {
          setRadar(s);
          setNowMs(Date.now());
        }
      })
      .catch(() => {});

    void fetchNotes()
      .then((n) => {
        if (active) setNotes(n);
      })
      .catch(() => {});

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, []);

  const { activeTasks, endedTasks } = useMemo(() => {
    const a: SanitizedTaskNode[] = [];
    const e: SanitizedTaskNode[] = [];
    for (const t of radar.tasks) (isActive(t) ? a : e).push(t);
    a.sort((x, y) => rank(x) - rank(y) || byRecent(x, y));
    e.sort(byRecent);
    return { activeTasks: a, endedTasks: e };
  }, [radar.tasks]);

  const handleTogglePin = async () => {
    const next = !pinned;
    setPinned(next);
    try {
      await setAlwaysOnTop(next);
    } catch {
      setPinned(!next);
    }
  };

  const handleFocus = async () => {
    try {
      await focusAntigravity();
    } catch (err) {
      showToast(String(err));
    }
  };

  const handleSaveNote = async (conversationId: string, note: string) => {
    try {
      const updated = await saveLocalNote(conversationId, note);
      setNotes(updated);
      showToast(note ? "备注已保存到本地" : "已清除备注");
    } catch (err) {
      showToast(String(err));
    }
  };

  const handleSyncNote = async (conversationId: string, title: string) => {
    try {
      const res = await syncNoteToAntigravity(conversationId, title);
      if (res.ok) {
        setNotes(await fetchNotes());
        showToast("已同步到 Antigravity 标题");
      } else {
        showToast(res.error || "同步失败");
      }
    } catch (err) {
      showToast(String(err));
    }
  };

  const { summary } = radar;
  const approvals = summary.needsApprovalCount;
  const online = radar.bridgeOnline;

  const rowProps = {
    notes,
    nowMs,
    strictNeutralMode,
    onFocusAntigravity: () => void handleFocus(),
    onSaveNote: handleSaveNote,
    onSyncNote: handleSyncNote,
  };

  return (
    <div className="shell flex flex-col">
      {/* ---------- Title bar ---------- */}
      <header
        data-tauri-drag-region
        className={[
          "relative z-20 flex items-center gap-2.5 pl-3.5 pr-2 h-[52px] flex-shrink-0",
          "border-b transition-colors duration-200",
          scrolled ? "border-separator" : "border-transparent",
        ].join(" ")}
      >
        <div
          className="app-mark grid place-items-center flex-shrink-0"
          data-live={online && (summary.runningCount > 0 || approvals > 0)}
          data-attention={approvals > 0}
          aria-hidden
        >
          <Radar className="relative w-[14px] h-[14px] text-white/90" strokeWidth={2.2} />
        </div>

        <div data-tauri-drag-region className="min-w-0 flex-1">
          <div data-tauri-drag-region className="text-[13px] font-semibold leading-4 tracking-[-0.01em]">
            Task Radar
          </div>
          <div
            data-tauri-drag-region
            className="flex items-center gap-1.5 mt-0.5 text-[11px] leading-[14px] text-label-2 whitespace-nowrap overflow-hidden"
            title={
              !online
                ? "未连接到配套插件"
                : radar.bridgeConnectedToAntigravity
                  ? "已通过官方 Hooks + ConversationService 实时同步"
                  : "已通过官方 Hooks 实时监控"
            }
          >
            <span
              className={[
                "w-1.5 h-1.5 rounded-full flex-shrink-0 transition-colors duration-300",
                online ? "bg-sys-green" : "bg-label-3",
              ].join(" ")}
            />
            {strictNeutralMode && (
              <button
                type="button"
                onClick={() => setStrictNeutralMode(false)}
                title="点击关闭编号模式，恢复显示标题"
                className="flex-shrink-0 px-1.5 rounded-[4px] text-[10.5px] font-medium leading-[14px] text-sys-blue bg-[color-mix(in_srgb,var(--blue)_14%,transparent)] hover:bg-[color-mix(in_srgb,var(--blue)_22%,transparent)] transition-colors"
              >
                编号模式
              </button>
            )}
            {online ? (
              <span className="truncate">
                <Num value={summary.runningCount} /> 运行中
                <span className="mx-1 text-label-3">·</span>
                <Num value={summary.completedCount} /> 已完成
                {summary.errorCount > 0 && (
                  <>
                    <span className="mx-1 text-label-3">·</span>
                    <span className="text-sys-red">
                      <Num value={summary.errorCount} /> 异常
                    </span>
                  </>
                )}
              </span>
            ) : (
              <span>未连接</span>
            )}
          </div>
        </div>

        <div className="flex items-center">
          <button
            type="button"
            onClick={() => setStrictNeutralMode((v) => !v)}
            aria-pressed={strictNeutralMode}
            data-accent
            aria-label="编号模式"
            title={strictNeutralMode ? "编号模式已开：未备注任务只显示编号" : "编号模式：隐藏未备注任务的标题"}
            className="icon-btn"
          >
            <Hash className="w-[15px] h-[15px]" strokeWidth={2} />
          </button>
          <button
            type="button"
            onClick={() => void handleTogglePin()}
            aria-pressed={pinned}
            aria-label="窗口置顶"
            title={pinned ? "取消置顶" : "置顶窗口"}
            className="icon-btn"
          >
            {pinned ? (
              <Pin className="w-[15px] h-[15px]" strokeWidth={2} />
            ) : (
              <PinOff className="w-[15px] h-[15px]" strokeWidth={2} />
            )}
          </button>
          <button
            type="button"
            onClick={() => void hideFloatingWindow()}
            aria-label="收起到菜单栏"
            title="收起到菜单栏"
            className="icon-btn"
          >
            <Minus className="w-[15px] h-[15px]" strokeWidth={2} />
          </button>
        </div>
      </header>

      {/* ---------- Approval banner ---------- */}
      {online && approvals > 0 && (
        <div className="px-2 pb-1.5 flex-shrink-0">
          <button
            type="button"
            onClick={() => void handleFocus()}
            className="banner w-full flex items-center gap-2.5 h-9 pl-3 pr-2 rounded-[10px] bg-[var(--amber-wash)] hover:bg-[var(--amber-wash-hover)] active:scale-[0.985] transition-[background-color,transform] duration-150 shadow-[inset_0_0_0_0.5px_rgba(245,158,11,0.35)]"
          >
            <span className="approval-dot flex-shrink-0" aria-hidden />
            <span className="flex-1 text-left text-[12.5px] font-medium text-amber-ink">
              <Num value={approvals} /> 项等待你确认
            </span>
            <span className="inline-flex items-center text-[11px] font-medium text-amber-ink/80">
              前往 Antigravity
              <ChevronRight className="w-3.5 h-3.5" strokeWidth={2.4} />
            </span>
          </button>
        </div>
      )}

      {/* ---------- List ---------- */}
      <main
        className="scroll-area flex-1 overflow-y-auto px-1.5 pb-2"
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 2)}
      >
        {!online ? (
          <EmptyState
            visual={<div className="radar-hero" />}
            title="等待连接 Antigravity"
            body={
              <>
                打开 Antigravity 2.0，在 Customizations › Installed 里启用
                <span className="text-label"> Task Radar </span>插件。
              </>
            }
            action={
              <button type="button" onClick={() => void handleFocus()} className="push-btn">
                打开 Antigravity
              </button>
            }
          />
        ) : radar.tasks.length === 0 ? (
          <EmptyState
            visual={
              <div className="w-[60px] h-[60px] rounded-full grid place-items-center bg-fill shadow-[inset_0_0_0_0.5px_var(--separator)]">
                <Radar className="w-6 h-6 text-label-3" strokeWidth={1.8} />
              </div>
            }
            title="暂时没有任务"
            body="在 Antigravity 里开始一个任务，它会出现在这里。"
          />
        ) : (
          <>
            {activeTasks.length > 0 && (
              <section>
                <SectionHeader label="进行中" count={activeTasks.length} />
                <div className="space-y-px">
                  {activeTasks.map((task, i) => (
                    <TaskRow key={task.conversationId} task={task} index={i} {...rowProps} />
                  ))}
                </div>
              </section>
            )}

            {endedTasks.length > 0 && (
              <section className={activeTasks.length > 0 ? "mt-2" : ""}>
                <SectionHeader
                  label="已结束"
                  count={endedTasks.length}
                  collapsible
                  open={!doneCollapsed}
                  onToggle={() => setDoneCollapsed((v) => !v)}
                />
                <div className="disclosure" data-open={!doneCollapsed}>
                  <div>
                    <div className="space-y-px">
                      {endedTasks.map((task, i) => (
                        <TaskRow key={task.conversationId} task={task} index={i} {...rowProps} />
                      ))}
                    </div>
                  </div>
                </div>
              </section>
            )}
          </>
        )}
      </main>

      {/* ---------- Toast ---------- */}
      {toast && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-30 flex justify-center px-4">
          <div
            role="status"
            data-leaving={toast.leaving}
            className="toast max-w-full truncate px-3.5 h-8 leading-8 rounded-full text-[12px] font-medium text-label"
          >
            {toast.msg}
          </div>
        </div>
      )}
    </div>
  );
};

/* ---------- pieces ---------- */

const SectionHeader: React.FC<{
  label: string;
  count: number;
  collapsible?: boolean;
  open?: boolean;
  onToggle?: () => void;
}> = ({ label, count, collapsible, open, onToggle }) => {
  const content = (
    <>
      <span>{label}</span>
      <span className="text-label-3 font-normal">
        <Num value={count} />
      </span>
      {collapsible && (
        <ChevronRight
          className="chevron ml-auto w-3.5 h-3.5 text-label-3"
          data-open={open}
          strokeWidth={2.4}
        />
      )}
    </>
  );
  const cls =
    "glass-bar sticky top-0 z-10 flex w-full items-center gap-1.5 h-7 px-2.5 rounded-[8px] text-[11px] font-semibold text-label-2";
  return collapsible ? (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className={`${cls} hover:text-label transition-colors`}
    >
      {content}
    </button>
  ) : (
    <div className={cls}>{content}</div>
  );
};

const EmptyState: React.FC<{
  visual: React.ReactNode;
  title: string;
  body: React.ReactNode;
  action?: React.ReactNode;
}> = ({ visual, title, body, action }) => (
  <div className="row-enter h-full flex flex-col items-center justify-center text-center px-8 pb-6">
    {visual}
    <p className="mt-4 text-[13px] font-semibold text-label">{title}</p>
    <p className="mt-1 text-[12px] leading-[18px] text-label-2">{body}</p>
    {action && <div className="mt-4">{action}</div>}
  </div>
);
