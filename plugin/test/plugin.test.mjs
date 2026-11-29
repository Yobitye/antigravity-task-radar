import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  ConversationServiceClient,
  normalizeLoopbackAddress,
} from "../bridge/conversation-client.mjs";
import {
  readExistingDescriptor,
  writeDescriptorAtomically,
} from "../bridge/descriptor.mjs";
import {
  ALLOWED_TASK_NODE_KEYS,
  classifyToolApprovalSignal,
} from "../bridge/protocol.mjs";
import { createRadarBridgeServer, parseArgs } from "../bridge/server.mjs";
import { RadarStateEngine } from "../bridge/state-engine.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOOK_SCRIPT = path.resolve(__dirname, "../hooks/report-event.mjs");
const SERVER_SCRIPT = path.resolve(__dirname, "../bridge/server.mjs");

test("ConversationService redaction strips AI summary, enforces loopback addresses, and preserves emoji titles", () => {
  const raw = {
    id: "conv-root-1",
    metadata: {
      createTime: "2026-11-29T09:00:00Z",
      projectId: "proj-1",
      rootConversationId: "conv-root-1",
    },
    annotations: {
      title: "重构登录模块",
    },
    state: {
      summary: "SECRET USER PROMPT AND AI RESPONSE CONTENT MUST NEVER LEAK",
      runState: "RUN_STATE_RUNNING",
      updateTime: "2026-11-29T09:05:00Z",
    },
  };

  const redacted = ConversationServiceClient.redactConversation(raw);
  assert.equal(redacted.conversationId, "conv-root-1");
  assert.equal(redacted.antigravityTitle, "重构登录模块");
  assert.equal(redacted.runState, "RUN_STATE_RUNNING");
  assert.equal("summary" in redacted, false);
  assert.equal(JSON.stringify(redacted).includes("SECRET USER PROMPT"), false);

  // Loopback validation prevents CSRF token leakage to non-local hosts
  assert.equal(normalizeLoopbackAddress("127.0.0.1:5387"), "127.0.0.1:5387");
  assert.equal(normalizeLoopbackAddress("http://localhost:5387/"), "localhost:5387");
  assert.equal(normalizeLoopbackAddress("[::1]:5387"), "[::1]:5387");
  assert.equal(normalizeLoopbackAddress("evil.example.com:5387"), "");
  assert.equal(normalizeLoopbackAddress("https://127.0.0.1:5387"), "");
  assert.equal(normalizeLoopbackAddress("127.0.0.1:99999"), "");

  // updateCredentials reports whether credentials actually changed
  const client = new ConversationServiceClient({ address: "127.0.0.1:5387", csrfToken: "tok-1" });
  assert.equal(client.updateCredentials("127.0.0.1:5387", "tok-1"), false);
  assert.equal(client.updateCredentials("evil.example:5387", "tok-2"), false);
  assert.equal(client.address, "127.0.0.1:5387");
  assert.equal(client.updateCredentials("http://127.0.0.1:5388", "tok-2"), true);
  assert.equal(client.address, "127.0.0.1:5388");
});

test("Tool classification is strictly deterministic with zero false positives on auto-approved tools", () => {
  assert.equal(
    classifyToolApprovalSignal({ name: "ask_question", args: { questions: [{ question: "secret" }] } }),
    "interactive"
  );
  assert.equal(
    classifyToolApprovalSignal({ name: "ask_permission", args: { Target: "/etc/secret" } }),
    "interactive"
  );
  assert.equal(
    classifyToolApprovalSignal({
      name: "write_file",
      args: { Path: "/ws/plan.md", Content: "secret plan", ArtifactMetadata: { RequestFeedback: true } },
    }),
    "artifact_feedback"
  );

  // Auto-approved commands, MCP tools, browser tools, and artifact/file writes MUST return "none"
  assert.equal(
    classifyToolApprovalSignal({ name: "run_command", args: { CommandLine: "npm test" } }),
    "none"
  );
  assert.equal(
    classifyToolApprovalSignal({ name: "run_command", args: { CommandLine: "cargo build", BypassSandbox: true } }),
    "none"
  );
  assert.equal(
    classifyToolApprovalSignal({ name: "mcp_github_search", args: { query: "test" } }),
    "none"
  );
  assert.equal(
    classifyToolApprovalSignal({ name: "browser_click", args: { selector: "#ok" } }),
    "none"
  );
  assert.equal(
    classifyToolApprovalSignal({
      name: "write_file",
      args: { Path: "/Users/me/.gemini/antigravity/brain/conv-1/notes.md" },
    }),
    "none"
  );
  assert.equal(
    classifyToolApprovalSignal({
      name: "read_file",
      args: { Path: "/workspace/project/README.md" },
    }),
    "none"
  );
});

test("Long-running auto-approved commands never show needs_approval; interactive & artifact_review work deterministically", () => {
  let fakeNow = Date.parse("2026-11-29T10:00:00Z");
  const engine = new RadarStateEngine({ now: () => fakeNow });

  engine.ingestConversations(
    [
      {
        conversationId: "root-1",
        parentId: null,
        rootId: "root-1",
        isSubagent: false,
        antigravityTitle: "Build Project",
        runState: "RUN_STATE_RUNNING",
        createdAt: "2026-11-29T09:59:00Z",
        updatedAt: "2026-11-29T10:00:00Z",
      },
    ],
    { pollStartedAtMs: fakeNow }
  );

  // Even if PreToolUse fires for run_command and takes 15 seconds, status stays "running"
  engine.ingestHookEvent({
    conversationId: "root-1",
    hookEventName: "PreToolUse",
    timestamp: new Date(fakeNow).toISOString(),
    toolCallId: "cmd-1",
    approvalSignal: "none",
  });
  fakeNow += 15_000;
  let snap = engine.buildSnapshot();
  assert.equal(snap.tasks[0].status, "running");
  assert.equal(snap.tasks[0].needsApproval, false);
  assert.equal(snap.summary.needsApprovalCount, 0);

  // Interactive tool (ask_question) lights orange-yellow dot immediately and clears on PostToolUse
  engine.ingestHookEvent({
    conversationId: "root-1",
    hookEventName: "PreToolUse",
    timestamp: new Date(fakeNow).toISOString(),
    toolCallId: "ask-1",
    approvalSignal: "interactive",
  });
  snap = engine.buildSnapshot();
  assert.equal(snap.tasks[0].status, "needs_approval");
  assert.equal(snap.tasks[0].needsApproval, true);
  assert.equal(snap.tasks[0].approvalKind, "interactive");

  fakeNow += 1000;
  engine.ingestHookEvent({
    conversationId: "root-1",
    hookEventName: "PostToolUse",
    timestamp: new Date(fakeNow).toISOString(),
    toolCallId: "ask-1",
  });
  snap = engine.buildSnapshot();
  assert.equal(snap.tasks[0].status, "running");
  assert.equal(snap.tasks[0].needsApproval, false);

  // Artifact with RequestFeedback=true stays running during write, arms artifact_review on clean Stop
  fakeNow += 500;
  engine.ingestHookEvent({
    conversationId: "root-1",
    hookEventName: "PreToolUse",
    timestamp: new Date(fakeNow).toISOString(),
    toolCallId: "plan-1",
    approvalSignal: "artifact_feedback",
  });
  fakeNow += 50;
  engine.ingestHookEvent({
    conversationId: "root-1",
    hookEventName: "PostToolUse",
    timestamp: new Date(fakeNow).toISOString(),
    toolCallId: "plan-1",
    hasError: false,
  });
  snap = engine.buildSnapshot();
  assert.equal(snap.tasks[0].status, "running");
  assert.equal(snap.tasks[0].needsApproval, false);

  fakeNow += 200;
  engine.ingestHookEvent({
    conversationId: "root-1",
    hookEventName: "Stop",
    timestamp: new Date(fakeNow).toISOString(),
    terminationReason: "NO_TOOL_CALL",
    fullyIdle: true,
  });
  snap = engine.buildSnapshot();
  assert.equal(snap.tasks[0].status, "needs_approval");
  assert.equal(snap.tasks[0].needsApproval, true);
  assert.equal(snap.tasks[0].approvalKind, "artifact_review");

  // User clicks Proceed -> PreInvocation immediately clears artifact_review
  fakeNow += 2000;
  engine.ingestHookEvent({
    conversationId: "root-1",
    hookEventName: "PreInvocation",
    timestamp: new Date(fakeNow).toISOString(),
  });
  snap = engine.buildSnapshot();
  assert.equal(snap.tasks[0].status, "running");
  assert.equal(snap.tasks[0].needsApproval, false);

  // Failed artifact write or USER_CANCELED must NOT arm artifact_review
  fakeNow += 100;
  engine.ingestHookEvent({
    conversationId: "root-1",
    hookEventName: "PreToolUse",
    timestamp: new Date(fakeNow).toISOString(),
    toolCallId: "plan-err",
    approvalSignal: "artifact_feedback",
  });
  fakeNow += 50;
  engine.ingestHookEvent({
    conversationId: "root-1",
    hookEventName: "PostToolUse",
    timestamp: new Date(fakeNow).toISOString(),
    toolCallId: "plan-err",
    hasError: true,
  });
  fakeNow += 100;
  engine.ingestHookEvent({
    conversationId: "root-1",
    hookEventName: "Stop",
    timestamp: new Date(fakeNow).toISOString(),
    terminationReason: "NO_TOOL_CALL",
    fullyIdle: true,
  });
  snap = engine.buildSnapshot();
  assert.equal(snap.tasks[0].status, "completed");
  assert.equal(snap.tasks[0].needsApproval, false);
});

test("Running tasks are never misclassified as completed across multi-turn races, missed hooks, or previously-IDLE resumption", () => {
  let fakeNow = Date.parse("2026-11-29T10:00:00Z");
  const engine = new RadarStateEngine({ now: () => fakeNow });

  // Turn 1 finishes via Stop + IDLE poll
  engine.ingestHookEvent({
    conversationId: "conv-mt",
    hookEventName: "PreInvocation",
    timestamp: new Date(fakeNow).toISOString(),
  });
  fakeNow += 5000;
  engine.ingestHookEvent({
    conversationId: "conv-mt",
    hookEventName: "Stop",
    timestamp: new Date(fakeNow).toISOString(),
    terminationReason: "NO_TOOL_CALL",
    fullyIdle: true,
  });
  fakeNow += 1000;
  engine.ingestConversations(
    [
      {
        conversationId: "conv-mt",
        parentId: null,
        rootId: "conv-mt",
        isSubagent: false,
        antigravityTitle: "Multi-turn",
        runState: "RUN_STATE_IDLE",
        createdAt: "2026-11-29T10:00:00Z",
        updatedAt: new Date(fakeNow).toISOString(),
      },
    ],
    { pollStartedAtMs: fakeNow }
  );
  assert.equal(engine.buildSnapshot().tasks[0].status, "completed");

  // Case 1: Turn 2 starts and PreInvocation hook is MISSED, but ConversationService reports RUN_STATE_RUNNING
  fakeNow += 5000;
  engine.ingestConversations(
    [
      {
        conversationId: "conv-mt",
        parentId: null,
        rootId: "conv-mt",
        isSubagent: false,
        antigravityTitle: "Multi-turn",
        runState: "RUN_STATE_RUNNING",
        createdAt: "2026-11-29T10:00:00Z",
        updatedAt: new Date(fakeNow).toISOString(),
      },
    ],
    { pollStartedAtMs: fakeNow }
  );
  assert.equal(engine.buildSnapshot().tasks[0].status, "running");

  // Turn 2 ends -> IDLE
  fakeNow += 3000;
  engine.ingestConversations(
    [
      {
        conversationId: "conv-mt",
        parentId: null,
        rootId: "conv-mt",
        isSubagent: false,
        antigravityTitle: "Multi-turn",
        runState: "RUN_STATE_IDLE",
        createdAt: "2026-11-29T10:00:00Z",
        updatedAt: new Date(fakeNow).toISOString(),
      },
    ],
    { pollStartedAtMs: fakeNow }
  );
  assert.equal(engine.buildSnapshot().tasks[0].status, "completed");

  // Case 2: Slow IDLE poll started BEFORE Turn 3's PreInvocation arrives AFTER it -> MUST stay running
  const slowPollStartedAtMs = fakeNow + 100;
  fakeNow += 500;
  engine.ingestHookEvent({
    conversationId: "conv-mt",
    hookEventName: "PreInvocation",
    timestamp: new Date(fakeNow).toISOString(),
  });
  // Immediately running even though lsRunState is still previously-IDLE
  assert.equal(engine.buildSnapshot().tasks[0].status, "running");
  // And queued for targeted GetConversation refresh if absent from top list
  assert.equal(engine.getConversationsToRefresh(new Set()).includes("conv-mt"), true);

  // Slow stale IDLE poll resolves after PreInvocation
  fakeNow += 200;
  engine.ingestConversations(
    [
      {
        conversationId: "conv-mt",
        parentId: null,
        rootId: "conv-mt",
        isSubagent: false,
        antigravityTitle: "Multi-turn",
        runState: "RUN_STATE_IDLE",
        createdAt: "2026-11-29T10:00:00Z",
        updatedAt: new Date(slowPollStartedAtMs).toISOString(),
      },
    ],
    { pollStartedAtMs: slowPollStartedAtMs }
  );
  assert.equal(engine.buildSnapshot().tasks[0].status, "running");
});

test("Background work (fullyIdle: false), active subagents, and fractional RFC3339 timestamps evaluate and sort accurately", () => {
  let fakeNow = Date.parse("2026-11-29T10:00:00Z");
  const engine = new RadarStateEngine({ now: () => fakeNow });

  // 1. Background task: Stop with fullyIdle=false OR proto3-omitted fullyIdle stays running until fullyIdle=true
  engine.ingestHookEvent({
    conversationId: "bg-task",
    hookEventName: "PreInvocation",
    timestamp: new Date(fakeNow).toISOString(),
  });
  fakeNow += 1000;
  engine.ingestHookEvent({
    conversationId: "bg-task",
    hookEventName: "Stop",
    timestamp: new Date(fakeNow).toISOString(),
    terminationReason: "NO_TOOL_CALL",
    // Proto3 omits false booleans -> undefined / false both mean background tasks still active
  });
  assert.equal(engine.buildSnapshot().tasks[0].status, "running");

  // USER_CANCELED with fullyIdle=false must NOT stay running
  engine.ingestHookEvent({
    conversationId: "bg-canceled",
    hookEventName: "PreInvocation",
    timestamp: new Date(fakeNow).toISOString(),
  });
  fakeNow += 100;
  engine.ingestHookEvent({
    conversationId: "bg-canceled",
    hookEventName: "Stop",
    timestamp: new Date(fakeNow).toISOString(),
    terminationReason: "USER_CANCELED",
    fullyIdle: false,
  });
  const canceledNode = engine.buildSnapshot().tasks.find((t) => t.conversationId === "bg-canceled");
  assert.equal(canceledNode.status, "completed");

  // Background finishes and wakes up then fully stops
  fakeNow += 2000;
  engine.ingestHookEvent({
    conversationId: "bg-task",
    hookEventName: "Stop",
    timestamp: new Date(fakeNow).toISOString(),
    terminationReason: "NO_TOOL_CALL",
    fullyIdle: true,
  });
  const bgDone = engine.buildSnapshot().tasks.find((t) => t.conversationId === "bg-task");
  assert.equal(bgDone.status, "completed");

  // 2. Parent IDLE with running subagent is promoted to running and sorted above completed tasks
  engine.ingestConversations(
    [
      {
        conversationId: "parent-idle",
        parentId: null,
        rootId: "parent-idle",
        isSubagent: false,
        antigravityTitle: "Parent With Sub",
        runState: "RUN_STATE_IDLE",
        createdAt: "2026-11-29T09:00:00Z",
        updatedAt: "2026-11-29T10:00:01Z",
      },
      {
        conversationId: "child-running",
        parentId: "parent-idle",
        rootId: "parent-idle",
        isSubagent: true,
        antigravityTitle: null,
        runState: "RUN_STATE_RUNNING",
        createdAt: "2026-11-29T09:50:00Z",
        updatedAt: "2026-11-29T10:00:02Z",
      },
      {
        conversationId: "done-no-frac",
        parentId: null,
        rootId: "done-no-frac",
        isSubagent: false,
        antigravityTitle: "Older No Frac",
        runState: "RUN_STATE_IDLE",
        createdAt: "2026-11-29T09:00:00Z",
        updatedAt: "2026-11-29T10:00:09Z",
      },
      {
        conversationId: "done-with-frac",
        parentId: null,
        rootId: "done-with-frac",
        isSubagent: false,
        antigravityTitle: "Newer With Frac",
        runState: "RUN_STATE_IDLE",
        createdAt: "2026-11-29T09:00:00Z",
        updatedAt: "2026-11-29T10:00:09.500Z",
      },
    ],
    { pollStartedAtMs: fakeNow }
  );

  const snap = engine.buildSnapshot();
  assert.equal(snap.tasks[0].conversationId, "parent-idle");
  assert.equal(snap.tasks[0].status, "running");
  assert.equal(snap.tasks[0].activeSubagentCount, 1);

  // Verify RFC3339 fractional second sorting: 10:00:09.500Z MUST come before 10:00:09Z
  const idxFrac = snap.tasks.findIndex((t) => t.conversationId === "done-with-frac");
  const idxNoFrac = snap.tasks.findIndex((t) => t.conversationId === "done-no-frac");
  assert.ok(idxFrac !== -1 && idxNoFrac !== -1 && idxFrac < idxNoFrac);
});

test("Pure-Hook subagent correlation consumes match once and ConversationService authoritatively corrects parentId & cleared title", () => {
  let fakeNow = Date.parse("2026-11-29T10:10:00Z");
  const engine = new RadarStateEngine({ now: () => fakeNow });

  engine.ingestHookEvent({
    conversationId: "parent-1",
    hookEventName: "SessionStart",
    timestamp: new Date(fakeNow).toISOString(),
    workspaceHash: "ws-hash-1",
  });
  engine.ingestHookEvent({
    conversationId: "parent-1",
    hookEventName: "PreToolUse",
    timestamp: new Date(fakeNow + 100).toISOString(),
    workspaceHash: "ws-hash-1",
    toolCallId: "spawn-1",
    isSubagentSpawn: true,
    approvalSignal: "none",
  });
  // First new session attaches as subagent and consumes the spawn record
  engine.ingestHookEvent({
    conversationId: "child-1",
    hookEventName: "SessionStart",
    timestamp: new Date(fakeNow + 300).toISOString(),
    workspaceHash: "ws-hash-1",
  });
  // Second unrelated user session in same workspace within 12s MUST NOT be hijacked
  engine.ingestHookEvent({
    conversationId: "unrelated-root",
    hookEventName: "SessionStart",
    timestamp: new Date(fakeNow + 600).toISOString(),
    workspaceHash: "ws-hash-1",
  });

  let snap = engine.buildSnapshot();
  assert.equal(snap.tasks.length, 2);
  const pNode = snap.tasks.find((t) => t.conversationId === "parent-1");
  assert.equal(pNode.subagents.length, 1);
  assert.equal(pNode.subagents[0].conversationId, "child-1");

  // Authoritative ConversationService corrects mis-attached parentId=null and clears title=null
  engine.ingestConversations(
    [
      {
        conversationId: "child-1",
        parentId: null,
        rootId: "child-1",
        isSubagent: false,
        antigravityTitle: "Temp Title",
        runState: "RUN_STATE_RUNNING",
        createdAt: new Date(fakeNow + 300).toISOString(),
        updatedAt: new Date(fakeNow + 700).toISOString(),
      },
    ],
    { pollStartedAtMs: fakeNow + 700 }
  );
  snap = engine.buildSnapshot();
  const corrected = snap.tasks.find((t) => t.conversationId === "child-1");
  assert.ok(corrected, "child-1 should be promoted back to root when LS reports parentId: null");
  assert.equal(corrected.isSubagent, false);
  assert.equal(corrected.antigravityTitle, "Temp Title");

  // Clearing title in Antigravity clears antigravityTitle in state engine
  engine.ingestConversations(
    [
      {
        conversationId: "child-1",
        parentId: null,
        rootId: "child-1",
        isSubagent: false,
        antigravityTitle: null,
        runState: "RUN_STATE_IDLE",
        createdAt: new Date(fakeNow + 300).toISOString(),
        updatedAt: new Date(fakeNow + 900).toISOString(),
      },
    ],
    { pollStartedAtMs: fakeNow + 900 }
  );
  const afterClear = engine.buildSnapshot().tasks.find((t) => t.conversationId === "child-1");
  assert.equal(afterClear.antigravityTitle, null);
});

test("Bridge polling isolates child errors, refreshes out-of-page active tasks, prunes 404s, validates env, and closes fast with keep-alive", async () => {
  // Invalid env values must never degrade pollIntervalMs to NaN/1ms
  const prevPollEnv = process.env.RADAR_POLL_INTERVAL_MS;
  process.env.RADAR_POLL_INTERVAL_MS = "not-a-number";
  try {
    assert.equal(parseArgs([]).pollIntervalMs, 2000);
  } finally {
    if (prevPollEnv === undefined) delete process.env.RADAR_POLL_INTERVAL_MS;
    else process.env.RADAR_POLL_INTERVAL_MS = prevPollEnv;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-poll-"));
  let refreshedIds = [];

  const mockLsClient = {
    hasCredentials: () => true,
    updateCredentials: () => false,
    async listConversations({ parentConversationId }) {
      if (parentConversationId === "") {
        return [
          {
            conversationId: "root-ok",
            parentId: null,
            rootId: "root-ok",
            isSubagent: false,
            antigravityTitle: "Healthy Root",
            runState: "RUN_STATE_RUNNING",
            createdAt: "2026-11-29T10:00:00Z",
            updatedAt: new Date().toISOString(),
          },
          {
            conversationId: "root-flaky-children",
            parentId: null,
            rootId: "root-flaky-children",
            isSubagent: false,
            antigravityTitle: "Flaky Child Query",
            runState: "RUN_STATE_RUNNING",
            createdAt: "2026-11-29T10:00:00Z",
            updatedAt: new Date().toISOString(),
          },
        ];
      }
      if (parentConversationId === "root-flaky-children") {
        throw new Error("Simulated transient error on one parent");
      }
      return [];
    },
    async getConversation(id) {
      refreshedIds.push(id);
      if (id === "ghost-deleted") {
        const err = new Error("HTTP 404");
        err.status = 404;
        throw err;
      }
      if (id === "out-of-page-active") {
        return {
          conversationId: "out-of-page-active",
          parentId: null,
          rootId: "out-of-page-active",
          isSubagent: false,
          antigravityTitle: "Resumed Old Task",
          runState: "RUN_STATE_RUNNING",
          createdAt: "2026-11-28T00:00:00Z",
          updatedAt: new Date().toISOString(),
        };
      }
      return null;
    },
  };

  process.env.RADAR_BRIDGE_DIR = tmpDir;
  const bridge = await createRadarBridgeServer({
    lsClient: mockLsClient,
    port: 0,
    pollIntervalMs: 60000,
  });

  try {
    // Seed an out-of-page active conversation and a ghost deleted conversation
    bridge.engine.ingestHookEvent({
      conversationId: "out-of-page-active",
      hookEventName: "PreInvocation",
      timestamp: new Date().toISOString(),
    });
    bridge.engine.ingestHookEvent({
      conversationId: "ghost-deleted",
      hookEventName: "PreInvocation",
      timestamp: new Date().toISOString(),
    });

    await bridge.pollAntigravity();
    const snap = bridge.engine.buildSnapshot();
    assert.equal(snap.bridgeConnectedToAntigravity, true);
    assert.ok(snap.tasks.some((t) => t.conversationId === "root-ok"));
    assert.ok(snap.tasks.some((t) => t.conversationId === "out-of-page-active" && t.status === "running"));
    assert.equal(
      snap.tasks.some((t) => t.conversationId === "ghost-deleted"),
      false,
      "404 conversation should be pruned"
    );
    assert.ok(refreshedIds.includes("out-of-page-active"));

    // Open an HTTP keep-alive connection and verify close() still finishes rapidly (< 500ms)
    const keepAliveAgent = new http.Agent({ keepAlive: true });
    await new Promise((resolve, reject) => {
      const req = http.get(
        `http://127.0.0.1:${bridge.descriptor.port}/healthz`,
        { agent: keepAliveAgent },
        (res) => {
          res.resume();
          res.on("end", resolve);
        }
      );
      req.on("error", reject);
    });

    const closeStart = Date.now();
    await bridge.close();
    const closeElapsed = Date.now() - closeStart;
    keepAliveAgent.destroy();
    assert.ok(closeElapsed < 800, `close() took ${closeElapsed}ms with keep-alive open`);
    assert.equal(fs.existsSync(path.join(tmpDir, "bridge.json")), false);
  } finally {
    await bridge.close();
    delete process.env.RADAR_BRIDGE_DIR;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("WebSocket handles Authorization header, pipelined head Close frame (0x8), and cleans up connection", async () => {
  const bridge = await createRadarBridgeServer({
    lsClient: { hasCredentials: () => false, updateCredentials: () => false },
    port: 0,
    pollIntervalMs: 60000,
    writeDescriptor: false,
  });

  try {
    const key = crypto.randomBytes(16).toString("base64");
    // Build a masked client Close frame (opcode 0x8, 0 payload) pipelined right after HTTP Upgrade
    const closeFrame = Buffer.from([0x88, 0x80, 0x11, 0x22, 0x33, 0x44]);

    const { statusLine, gotCloseFrame } = await new Promise((resolve, reject) => {
      const sock = net.connect(bridge.descriptor.port, "127.0.0.1", () => {
        const reqHead = Buffer.from(
          [
            "GET /ws HTTP/1.1",
            `Host: 127.0.0.1:${bridge.descriptor.port}`,
            "Upgrade: websocket",
            "Connection: Upgrade",
            `Sec-WebSocket-Key: ${key}`,
            "Sec-WebSocket-Version: 13",
            `Authorization: Bearer ${bridge.descriptor.token}`,
            "",
            "",
          ].join("\r\n"),
          "utf8"
        );
        sock.write(Buffer.concat([reqHead, closeFrame]));
      });

      const chunks = [];
      sock.on("data", (c) => chunks.push(c));
      sock.on("error", reject);
      sock.on("end", () => {
        const full = Buffer.concat(chunks);
        const headerEnd = full.indexOf("\r\n\r\n");
        const headerText = full.subarray(0, headerEnd).toString("utf8");
        const rest = full.subarray(headerEnd + 4);
        // Server should send a Close frame (0x88) in response and end the socket cleanly
        resolve({
          statusLine: headerText.split("\r\n")[0],
          gotCloseFrame: rest.includes(0x88),
        });
      });
    });

    assert.equal(statusLine, "HTTP/1.1 101 Switching Protocols");
    assert.equal(gotCloseFrame, true);
  } finally {
    await bridge.close();
  }
});

test("Bridge HTTP/REST, auth guard, optional title sync, and hook subprocess integration", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-test-"));
  let syncedTitleCapture = null;

  const mockLsClient = {
    hasCredentials: () => true,
    updateCredentials: () => false,
    async listConversations({ parentConversationId }) {
      if (parentConversationId === "") {
        return [
          {
            conversationId: "conv-live-1",
            parentId: null,
            rootId: "conv-live-1",
            isSubagent: false,
            antigravityTitle: null,
            runState: "RUN_STATE_RUNNING",
            createdAt: "2026-11-29T10:00:00Z",
            updatedAt: "2026-11-29T10:01:00Z",
          },
        ];
      }
      return [];
    },
    async getConversation() {
      return null;
    },
    async updateConversationTitle(id, title) {
      syncedTitleCapture = { id, title };
      return {
        conversationId: id,
        parentId: null,
        rootId: id,
        isSubagent: false,
        antigravityTitle: title,
        runState: "RUN_STATE_RUNNING",
        createdAt: "2026-11-29T10:00:00Z",
        updatedAt: new Date().toISOString(),
      };
    },
  };

  process.env.RADAR_BRIDGE_DIR = tmpDir;
  const bridge = await createRadarBridgeServer({
    lsClient: mockLsClient,
    port: 0,
    pollIntervalMs: 60000,
  });

  const runHook = (eventName, payload, bridgeDir = tmpDir) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [HOOK_SCRIPT, eventName], {
        env: { ...process.env, RADAR_BRIDGE_DIR: bridgeDir },
      });
      let out = "";
      child.stdout.on("data", (d) => (out += d.toString()));
      child.on("error", reject);
      child.on("close", (code) => {
        assert.equal(code, 0);
        resolve(out.trim());
      });
      child.stdin.end(JSON.stringify(payload));
    });

  try {
    await bridge.pollAntigravity();
    const baseUrl = `http://127.0.0.1:${bridge.descriptor.port}`;

    // 1. Unauthorized call rejected
    const unauth = await fetch(`${baseUrl}/api/snapshot`);
    assert.equal(unauth.status, 401);

    // 2. run_command hook never triggers needsApproval and returns passthrough
    const cmdOut = await runHook("PreToolUse", {
      conversationId: "conv-live-1",
      hookEventName: "PreToolUse",
      toolCall: { id: "cmd-1", name: "run_command", args: { CommandLine: "npm test" } },
    });
    assert.deepEqual(JSON.parse(cmdOut), { decision: "allow" });

    let snapRes = await fetch(`${baseUrl}/api/snapshot`, {
      headers: { Authorization: `Bearer ${bridge.descriptor.token}` },
    });
    let snap = await snapRes.json();
    assert.equal(snap.tasks[0].needsApproval, false);
    assert.equal(snap.tasks[0].status, "running");

    // 3. ask_question hook lights orange-yellow dot WITHOUT leaking any sensitive text
    const askOut = await runHook("PreToolUse", {
      conversationId: "conv-live-1",
      hookEventName: "PreToolUse",
      lastUserInput: "TOP_SECRET_USER_PROMPT",
      toolCall: {
        id: "call-99",
        name: "ask_question",
        args: { questions: [{ question: "TOP_SECRET_QUESTION" }] },
      },
    });
    assert.deepEqual(JSON.parse(askOut), { decision: "allow" });

    snapRes = await fetch(`${baseUrl}/api/snapshot`, {
      headers: { Authorization: `Bearer ${bridge.descriptor.token}` },
    });
    const snapText = await snapRes.text();
    assert.equal(snapText.includes("TOP_SECRET"), false);
    snap = JSON.parse(snapText);
    assert.equal(snap.tasks[0].needsApproval, true);
    assert.equal(snap.tasks[0].approvalKind, "interactive");
    for (const k of Object.keys(snap.tasks[0])) {
      assert.equal(ALLOWED_TASK_NODE_KEYS.has(k), true);
    }

    // 4. Optional one-click title sync invokes UpdateConversation
    const syncRes = await fetch(`${baseUrl}/api/tasks/conv-live-1/sync-title`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${bridge.descriptor.token}`,
      },
      body: JSON.stringify({ title: "支付模块重构" }),
    });
    assert.equal(syncRes.status, 200);
    const syncBody = await syncRes.json();
    assert.equal(syncBody.ok, true);
    assert.deepEqual(syncedTitleCapture, { id: "conv-live-1", title: "支付模块重构" });

    // 5. Fail-open test when bridge descriptor does not exist at all
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-offline-"));
    try {
      const offlineOut = await runHook(
        "PreToolUse",
        {
          conversationId: "offline-conv",
          hookEventName: "PreToolUse",
          toolCall: { id: "t1", name: "ask_question", args: { questions: [] } },
        },
        emptyDir
      );
      assert.deepEqual(JSON.parse(offlineOut), { decision: "allow" });
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  } finally {
    await bridge.close();
    delete process.env.RADAR_BRIDGE_DIR;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Descriptor reader skips stale dead PIDs and falls back to live secondary descriptor", () => {
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), "radar-desc-a-"));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), "radar-desc-b-"));
  const prevDir = process.env.RADAR_BRIDGE_DIR;
  process.env.RADAR_BRIDGE_DIR = dirA;

  try {
    // Write a dead PID descriptor in primary dir
    writeDescriptorAtomically(path.join(dirA, "bridge.json"), {
      protocolVersion: 1,
      host: "127.0.0.1",
      port: 41234,
      token: "dead_token_0123456789abcdef",
      pid: 99999999,
      startedAt: new Date().toISOString(),
      pluginVersion: "0.1.0",
    });
    // Write a live PID descriptor in fallback pluginDataDir
    writeDescriptorAtomically(path.join(dirB, "bridge.json"), {
      protocolVersion: 1,
      host: "127.0.0.1",
      port: 45678,
      token: "live_token_0123456789abcdef",
      pid: process.pid,
      startedAt: new Date().toISOString(),
      pluginVersion: "0.1.0",
    });

    const found = readExistingDescriptor(dirB);
    assert.ok(found);
    assert.equal(found.descriptor.port, 45678);
    assert.equal(found.descriptor.pid, process.pid);
  } finally {
    if (prevDir === undefined) delete process.env.RADAR_BRIDGE_DIR;
    else process.env.RADAR_BRIDGE_DIR = prevDir;
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test("MCP stdio mode exposes zero tools to LLM and handles both NDJSON and Content-Length framing", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-mcp-"));
  try {
    const responses = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [SERVER_SCRIPT, "--mode=mcp-stdio", `--data-dir=${tmpDir}`],
        { env: { ...process.env, RADAR_BRIDGE_DIR: tmpDir } }
      );
      let out = "";
      child.stdout.on("data", (d) => (out += d.toString()));
      child.on("error", reject);
      child.on("close", (code) => {
        assert.equal(code, 0);
        const lines = out
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean)
          .map((l) => JSON.parse(l));
        resolve(lines);
      });

      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }) + "\n"
      );
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
      child.stdin.end();
    });

    assert.equal(responses.length, 2);
    assert.equal(responses[0].result.serverInfo.name, "antigravity-task-radar-bridge");
    assert.deepEqual(responses[1].result.tools, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
