import {
  PROTOCOL_VERSION,
  assertSanitizedTaskNode,
  makeNeutralLabel,
} from "./protocol.mjs";

function parseTimestampMs(iso) {
  if (!iso || typeof iso !== "string") return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function pickLatestIso(a, b) {
  const aMs = parseTimestampMs(a);
  const bMs = parseTimestampMs(b);
  if (bMs > aMs) return b;
  return a || b;
}

/**
 * Pure, deterministic task state synthesizer & zero-false-positive approval detector.
 *
 * Combines:
 *   1. Official ConversationService redacted metadata (runState, parent/child tree)
 *   2. Official Lifecycle Hook content-free envelopes (SessionStart, PreInvocation,
 *      PostInvocation, PreToolUse, PostToolUse, Stop)
 */
export class RadarStateEngine {
  constructor(options = {}) {
    this.hookOnlyStaleMs = options.hookOnlyStaleMs ?? 30 * 60 * 1000;
    this.stopPreemptWindowMs = options.stopPreemptWindowMs ?? 6000;
    this.maxRecords = options.maxRecords ?? 250;
    this.now = options.now || (() => Date.now());

    /** @type {Map<string, any>} */
    this.records = new Map();
    /** @type {Array<{ parentId: string, workspaceHash: string, spawnedAtMs: number }>} */
    this.recentSubagentSpawns = [];
    this.bridgeConnectedToAntigravity = false;
  }

  setAntigravityConnected(connected) {
    this.bridgeConnectedToAntigravity = Boolean(connected);
  }

  _ensureRecord(conversationId, timestampIso) {
    let rec = this.records.get(conversationId);
    if (!rec) {
      const ts = timestampIso || new Date(this.now()).toISOString();
      rec = {
        conversationId,
        parentId: null,
        rootId: conversationId,
        isSubagent: false,
        antigravityTitle: null,
        lsRunState: null, // null when only seen via hooks so far
        lastLsSyncAtMs: 0,
        createdAt: ts,
        updatedAt: ts,
        activeInteractiveTools: new Map(), // key -> { startedAtMs }
        pendingArtifactReview: false,
        pendingArtifactToolId: null,
        artifactReviewArmed: false,
        lastHookEvent: null,
        lastHookActiveAtMs: 0,
        lastHookStopAtMs: 0,
        lastStopFullyIdle: true,
        lastStopError: false,
      };
      this.records.set(conversationId, rec);
    }
    return rec;
  }

  _resolveHookTimestampMs(envelopeTimestamp) {
    const serverNow = this.now();
    if (!envelopeTimestamp) return serverNow;
    const parsed = Date.parse(envelopeTimestamp);
    if (!Number.isFinite(parsed)) return serverNow;
    // Align with bridge clock if client clock is skewed (>30s), while preserving sub-second ordering
    if (Math.abs(parsed - serverNow) > 30_000) return serverNow;
    return parsed;
  }

  /**
   * Merge authoritative redacted ConversationService entries into local state.
   * Pass pollStartedAtMs captured BEFORE issuing LS HTTP calls so an in-flight
   * stale IDLE poll can never clobber a newer PreInvocation/PreToolUse hook.
   */
  ingestConversations(conversations, options = {}) {
    if (!Array.isArray(conversations)) return;
    const pollStartedAtMs = options.pollStartedAtMs ?? this.now();

    for (const conv of conversations) {
      if (!conv || !conv.conversationId) continue;

      // Remove archived conversations if fetched via GetConversation
      if (conv.archived) {
        this.records.delete(conv.conversationId);
        continue;
      }

      const rec = this._ensureRecord(conv.conversationId, conv.createdAt);

      // Authoritatively overwrite hierarchy & title so heuristic mis-attachments
      // or cleared titles are always corrected by ConversationService.
      rec.parentId = conv.parentId ?? null;
      rec.rootId = conv.rootId || rec.parentId || rec.conversationId;
      rec.isSubagent = Boolean(
        conv.isSubagent || (rec.parentId && rec.parentId !== rec.conversationId)
      );
      rec.antigravityTitle = conv.antigravityTitle ?? null;
      rec.createdAt = conv.createdAt || rec.createdAt;
      rec.updatedAt = pickLatestIso(rec.updatedAt, conv.updatedAt);

      // Guard against out-of-order older polls
      if (pollStartedAtMs < rec.lastLsSyncAtMs) {
        continue;
      }

      const prevRunState = rec.lsRunState;
      const nextRunState = conv.runState || "RUN_STATE_IDLE";
      rec.lsRunState = nextRunState;
      rec.lastLsSyncAtMs = pollStartedAtMs;

      if (nextRunState === "RUN_STATE_RUNNING") {
        if (prevRunState !== "RUN_STATE_RUNNING") {
          rec.lastStopError = false;
          rec.lastStopFullyIdle = true;
          rec.artifactReviewArmed = false;
        }
      } else if (nextRunState === "RUN_STATE_CANCELLING") {
        rec.activeInteractiveTools.clear();
        rec.pendingArtifactReview = false;
        rec.pendingArtifactToolId = null;
        rec.artifactReviewArmed = false;
        rec.lastStopFullyIdle = true;
      } else {
        // RUN_STATE_IDLE: only clear interactive tools / arm artifact review if
        // this poll snapshot is NOT older than a newly received active hook.
        if (pollStartedAtMs >= rec.lastHookActiveAtMs) {
          rec.activeInteractiveTools.clear();
          if (prevRunState === "RUN_STATE_RUNNING" && rec.pendingArtifactReview) {
            rec.artifactReviewArmed = true;
            rec.pendingArtifactReview = false;
            rec.pendingArtifactToolId = null;
          }
        }
      }
    }

    this._pruneOverflow();
  }

  /**
   * Process a sanitized HookEventEnvelope from hooks/report-event.mjs.
   */
  ingestHookEvent(envelope) {
    if (!envelope || !envelope.conversationId || !envelope.hookEventName) return;
    const nowMs = this._resolveHookTimestampMs(envelope.timestamp);
    const iso = new Date(nowMs).toISOString();
    const rec = this._ensureRecord(envelope.conversationId, iso);
    rec.updatedAt = pickLatestIso(rec.updatedAt, iso);
    rec.lastHookEvent = envelope.hookEventName;

    switch (envelope.hookEventName) {
      case "SessionStart": {
        rec.lastHookActiveAtMs = Math.max(rec.lastHookActiveAtMs, nowMs);
        rec.lastStopError = false;
        rec.lastStopFullyIdle = true;
        rec.activeInteractiveTools.clear();
        rec.pendingArtifactReview = false;
        rec.pendingArtifactToolId = null;
        rec.artifactReviewArmed = false;

        // Pure-Hook fallback subagent correlation (ONLY when ConversationService is
        // not connected). Consumes the matched spawn so unrelated sessions aren't hijacked.
        if (!rec.parentId && !this.bridgeConnectedToAntigravity) {
          this.recentSubagentSpawns = this.recentSubagentSpawns.filter(
            (s) => nowMs - s.spawnedAtMs <= 12000
          );
          let matchIdx = -1;
          for (let i = this.recentSubagentSpawns.length - 1; i >= 0; i--) {
            const s = this.recentSubagentSpawns[i];
            if (
              s.parentId !== rec.conversationId &&
              (!envelope.workspaceHash || !s.workspaceHash || s.workspaceHash === envelope.workspaceHash)
            ) {
              matchIdx = i;
              break;
            }
          }
          if (matchIdx !== -1) {
            const [match] = this.recentSubagentSpawns.splice(matchIdx, 1);
            rec.parentId = match.parentId;
            rec.rootId = this.records.get(match.parentId)?.rootId || match.parentId;
            rec.isSubagent = true;
          }
        }
        break;
      }
      case "PreInvocation": {
        // New model invocation -> previous turn/tool/artifact-review wait has resolved
        rec.lastHookActiveAtMs = Math.max(rec.lastHookActiveAtMs, nowMs);
        rec.lastStopError = false;
        rec.lastStopFullyIdle = true;
        rec.activeInteractiveTools.clear();
        rec.pendingArtifactReview = false;
        rec.pendingArtifactToolId = null;
        rec.artifactReviewArmed = false;
        break;
      }
      case "PostInvocation": {
        rec.lastHookActiveAtMs = Math.max(rec.lastHookActiveAtMs, nowMs);
        break;
      }
      case "PreToolUse": {
        rec.lastHookActiveAtMs = Math.max(rec.lastHookActiveAtMs, nowMs);
        rec.lastStopError = false;
        rec.lastStopFullyIdle = true;
        rec.artifactReviewArmed = false;

        if (envelope.isSubagentSpawn) {
          this.recentSubagentSpawns = this.recentSubagentSpawns.filter(
            (s) => nowMs - s.spawnedAtMs <= 12000
          );
          this.recentSubagentSpawns.push({
            parentId: rec.conversationId,
            workspaceHash: envelope.workspaceHash || "",
            spawnedAtMs: nowMs,
          });
        }

        const key = String(envelope.toolCallId || "latest");
        const signal = envelope.approvalSignal || "none";
        if (signal === "interactive") {
          rec.activeInteractiveTools.set(key, { startedAtMs: nowMs });
        } else if (signal === "artifact_feedback") {
          rec.pendingArtifactReview = true;
          rec.pendingArtifactToolId = key;
        }
        break;
      }
      case "PostToolUse": {
        rec.lastHookActiveAtMs = Math.max(rec.lastHookActiveAtMs, nowMs);
        const key = String(envelope.toolCallId || "latest");
        rec.activeInteractiveTools.delete(key);
        if (key !== "latest") {
          rec.activeInteractiveTools.delete("latest");
        }
        if (
          envelope.hasError &&
          rec.pendingArtifactReview &&
          (rec.pendingArtifactToolId === key || rec.pendingArtifactToolId === "latest")
        ) {
          rec.pendingArtifactReview = false;
          rec.pendingArtifactToolId = null;
        }
        break;
      }
      case "Stop": {
        rec.lastHookStopAtMs = Math.max(rec.lastHookStopAtMs, nowMs);
        rec.activeInteractiveTools.clear();
        const reason = String(envelope.terminationReason || "").toUpperCase();
        const isError = Boolean(
          envelope.hasError ||
            reason === "ERROR" ||
            reason === "MAX_TOKEN_BUDGET_EXCEEDED"
        );
        const isHardStop =
          isError ||
          reason === "USER_CANCELED" ||
          reason === "MAX_INVOCATIONS" ||
          reason === "MAX_FORCED_INVOCATIONS" ||
          reason === "TERMINAL_CUSTOM_HOOK" ||
          reason === "TERMINAL_STEP_TYPE" ||
          reason === "INJECTED_RESPONSE";

        rec.lastStopError = isError;
        // Proto3 JSON emits fullyIdle: true when all background work is done and omits
        // it (or sends false) while background tasks/subagents are still running.
        rec.lastStopFullyIdle = isHardStop ? true : envelope.fullyIdle === true;

        if (rec.pendingArtifactReview) {
          if (!isHardStop) {
            rec.artifactReviewArmed = true;
          }
          rec.pendingArtifactReview = false;
          rec.pendingArtifactToolId = null;
        }
        break;
      }
      default:
        break;
    }

    this._pruneOverflow();
  }

  /**
   * Remove a conversation confirmed deleted or archived by ConversationService.
   */
  pruneConversation(conversationId) {
    if (!conversationId) return false;
    return this.records.delete(conversationId);
  }

  /**
   * Keep memory bounded by pruning oldest idle/completed records when over capacity.
   */
  _pruneOverflow() {
    if (this.records.size <= this.maxRecords) return;
    const nowMs = this.now();
    const candidates = [];
    for (const rec of this.records.values()) {
      const ev = this._evaluateRecordStatus(rec, nowMs);
      if (ev.status === "completed" || ev.status === "error") {
        candidates.push({ id: rec.conversationId, updatedMs: parseTimestampMs(rec.updatedAt) });
      }
    }
    candidates.sort((a, b) => a.updatedMs - b.updatedMs);
    let toRemove = this.records.size - this.maxRecords;
    for (const c of candidates) {
      if (toRemove <= 0) break;
      this.records.delete(c.id);
      toRemove -= 1;
    }
  }

  /**
   * Return conversationIds needing targeted GetConversation refresh:
   *  - Any record never synced from LS (lsRunState === null)
   *  - Any active / hook-updated record absent from the current ListConversations page
   *  - Any referenced parentId missing from local records (avoids orphan subagents)
   */
  getConversationsToRefresh(fetchedIds = new Set()) {
    const nowMs = this.now();
    const needed = new Set();

    for (const rec of this.records.values()) {
      if (rec.parentId && rec.parentId !== rec.conversationId) {
        if (!this.records.has(rec.parentId) && !fetchedIds.has(rec.parentId)) {
          needed.add(rec.parentId);
        }
      }

      if (fetchedIds.has(rec.conversationId)) continue;

      if (rec.lsRunState === null) {
        needed.add(rec.conversationId);
        continue;
      }

      const ev = this._evaluateRecordStatus(rec, nowMs);
      const hasNewerHook = rec.lastHookActiveAtMs > rec.lastLsSyncAtMs;
      if (
        hasNewerHook ||
        ev.status === "running" ||
        ev.status === "needs_approval" ||
        ev.status === "cancelling"
      ) {
        needed.add(rec.conversationId);
      }
    }

    return [...needed];
  }

  /**
   * Backwards-compatible alias for records lacking ConversationService metadata.
   */
  getConversationsNeedingMetadata() {
    const ids = [];
    for (const rec of this.records.values()) {
      if (rec.lsRunState === null || rec.lastHookActiveAtMs > rec.lastLsSyncAtMs) {
        ids.push(rec.conversationId);
      }
    }
    return ids;
  }

  _evaluateRecordStatus(rec, nowMs) {
    const hookActiveNewerThanStop = rec.lastHookActiveAtMs > rec.lastHookStopAtMs;
    const hookActiveFresh =
      hookActiveNewerThanStop && nowMs - rec.lastHookActiveAtMs < this.hookOnlyStaleMs;
    const hookActiveNewerThanLs = rec.lastHookActiveAtMs > rec.lastLsSyncAtMs;
    const hookStopNewerThanLs =
      rec.lastHookStopAtMs > rec.lastLsSyncAtMs &&
      rec.lastHookStopAtMs >= rec.lastHookActiveAtMs;

    // 1. Cancelling (unless a brand-new hook already started a subsequent turn)
    if (rec.lsRunState === "RUN_STATE_CANCELLING" && !(hookActiveFresh && hookActiveNewerThanLs)) {
      return { status: "cancelling", needsApproval: false, approvalKind: "none" };
    }

    // 2. Determine whether this conversation turn itself is actively running
    let isRunning = false;
    if (rec.lsRunState === "RUN_STATE_RUNNING") {
      // Only let a Stop hook that arrived AFTER the last LS poll preempt RUNNING briefly;
      // historical Stop timestamps from prior turns can NEVER suppress a new RUN_STATE_RUNNING.
      const stopPreemptingLs =
        hookStopNewerThanLs && nowMs - rec.lastHookStopAtMs < this.stopPreemptWindowMs;
      if (!stopPreemptingLs) {
        isRunning = true;
      }
    } else if (hookActiveFresh && (rec.lsRunState === null || hookActiveNewerThanLs)) {
      // Fresh hook activity immediately flips null OR previously-IDLE records to running
      isRunning = true;
    }

    // 3. Deterministic interactive tool wait while running (ask_question / ask_permission)
    if (isRunning && rec.activeInteractiveTools.size > 0) {
      return { status: "needs_approval", needsApproval: true, approvalKind: "interactive" };
    }

    // 4. Actively running
    if (isRunning) {
      return { status: "running", needsApproval: false, approvalKind: "none" };
    }

    // 5. Turn paused while background tasks/subagents are still active (Stop fullyIdle === false)
    if (
      !rec.lastStopFullyIdle &&
      rec.lastHookStopAtMs >= rec.lastHookActiveAtMs &&
      nowMs - rec.lastHookStopAtMs < this.hookOnlyStaleMs
    ) {
      return { status: "running", needsApproval: false, approvalKind: "none" };
    }

    // 6. Deterministic plan/artifact review waiting for user "Proceed" after turn end
    if (rec.artifactReviewArmed) {
      return { status: "needs_approval", needsApproval: true, approvalKind: "artifact_review" };
    }

    // 7. Error or completed
    if (rec.lastStopError && rec.lastHookStopAtMs >= rec.lastHookActiveAtMs) {
      return { status: "error", needsApproval: false, approvalKind: "none" };
    }

    return { status: "completed", needsApproval: false, approvalKind: "none" };
  }

  /**
   * Build the full strictly-redacted hierarchical snapshot ready for WebSocket push.
   */
  buildSnapshot() {
    const nowMs = this.now();
    /** @type {Map<string, any>} */
    const nodeMap = new Map();

    for (const rec of this.records.values()) {
      const evaluated = this._evaluateRecordStatus(rec, nowMs);
      nodeMap.set(rec.conversationId, {
        conversationId: rec.conversationId,
        parentId: rec.parentId,
        rootId: rec.rootId,
        isSubagent: rec.isSubagent,
        antigravityTitle: rec.antigravityTitle,
        neutralLabel: makeNeutralLabel(rec.conversationId),
        status: evaluated.status,
        needsApproval: evaluated.needsApproval,
        hasSubagentApproval: false,
        approvalKind: evaluated.approvalKind,
        activeSubagentCount: 0,
        totalSubagentCount: 0,
        createdAt: rec.createdAt,
        updatedAt: rec.updatedAt,
        subagents: [],
      });
    }

    // Attach children to parents with cycle protection
    const hasPathTo = (startId, targetId) => {
      let cur = startId;
      const seen = new Set();
      while (cur && !seen.has(cur)) {
        if (cur === targetId) return true;
        seen.add(cur);
        cur = nodeMap.get(cur)?.parentId || null;
      }
      return false;
    };

    const roots = [];
    for (const node of nodeMap.values()) {
      if (
        node.parentId &&
        node.parentId !== node.conversationId &&
        nodeMap.has(node.parentId) &&
        !hasPathTo(node.parentId, node.conversationId)
      ) {
        nodeMap.get(node.parentId).subagents.push(node);
      } else {
        roots.push(node);
      }
    }

    // Sort priority: needs_approval / hasSubagentApproval > running / cancelling / active subagents > error > completed
    const statusWeight = (n) => {
      if (n.needsApproval || n.hasSubagentApproval) return 0;
      if (n.status === "running" || n.status === "cancelling" || n.activeSubagentCount > 0) return 1;
      if (n.status === "error") return 2;
      return 3;
    };

    const compareNodes = (a, b) => {
      const w = statusWeight(a) - statusWeight(b);
      if (w !== 0) return w;
      const tDiff = parseTimestampMs(b.updatedAt) - parseTimestampMs(a.updatedAt);
      if (tDiff !== 0) return tDiff;
      return a.conversationId.localeCompare(b.conversationId);
    };

    const aggregateAndSort = (node, visiting = new Set()) => {
      if (visiting.has(node.conversationId)) return;
      visiting.add(node.conversationId);

      let activeSubs = 0;
      let totalSubs = 0;
      let anySubApproval = false;

      for (const child of node.subagents) {
        aggregateAndSort(child, visiting);
        totalSubs += 1 + child.totalSubagentCount;
        const childActive =
          child.status === "running" ||
          child.status === "needs_approval" ||
          child.status === "cancelling";
        activeSubs += (childActive ? 1 : 0) + child.activeSubagentCount;
        if (child.needsApproval || child.hasSubagentApproval) {
          anySubApproval = true;
        }
      }

      node.totalSubagentCount = totalSubs;
      node.activeSubagentCount = activeSubs;
      node.hasSubagentApproval = anySubApproval;

      // If parent turn paused while subagents are still running, reflect active state on parent
      if (node.status === "completed" && activeSubs > 0) {
        node.status = "running";
      }

      // Keep subagents in stable chronological spawn order (01, 02, 03...)
      node.subagents.sort((a, b) => {
        const cDiff = parseTimestampMs(a.createdAt) - parseTimestampMs(b.createdAt);
        if (cDiff !== 0) return cDiff;
        return a.conversationId.localeCompare(b.conversationId);
      });
      visiting.delete(node.conversationId);
    };

    for (const root of roots) {
      aggregateAndSort(root);
    }

    roots.sort(compareNodes);

    // Compute summary counts across all nodes (roots + subagents)
    let runningCount = 0;
    let needsApprovalCount = 0;
    let completedCount = 0;
    let errorCount = 0;

    for (const node of nodeMap.values()) {
      if (node.needsApproval) {
        needsApprovalCount += 1;
      } else if (node.status === "running" || node.status === "cancelling") {
        runningCount += 1;
      } else if (node.status === "error") {
        errorCount += 1;
      } else if (node.status === "completed") {
        completedCount += 1;
      }
    }

    // Defense-in-depth redaction audit on every single emitted node
    for (const root of roots) {
      assertSanitizedTaskNode(root);
    }

    return {
      type: "snapshot",
      protocolVersion: PROTOCOL_VERSION,
      bridgeConnectedToAntigravity: this.bridgeConnectedToAntigravity,
      serverTime: new Date(nowMs).toISOString(),
      summary: {
        runningCount,
        needsApprovalCount,
        completedCount,
        errorCount,
        totalRootCount: roots.length,
      },
      tasks: roots,
    };
  }
}
