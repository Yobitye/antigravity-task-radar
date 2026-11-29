#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ConversationServiceClient } from "./conversation-client.mjs";
import {
  getBridgeDescriptorPaths,
  removeDescriptorIfOwned,
  writeDescriptorAtomically,
} from "./descriptor.mjs";
import { startZeroToolMcpStdio } from "./mcp-stdio.mjs";
import { PLUGIN_VERSION, PROTOCOL_VERSION } from "./protocol.mjs";
import { RadarStateEngine } from "./state-engine.mjs";
import { acceptWebSocket } from "./ws-lite.mjs";

function parseBoundedInt(raw, fallback, min, max = Number.MAX_SAFE_INTEGER) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < min || num > max) {
    return fallback;
  }
  return num;
}

export function parseArgs(argv) {
  const opts = {
    mode: "standalone",
    dataDir: process.env.PLUGIN_DATA || process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || "",
    port: parseBoundedInt(process.env.RADAR_BRIDGE_PORT, 0, 0, 65535),
    pollIntervalMs: parseBoundedInt(process.env.RADAR_POLL_INTERVAL_MS, 2000, 500, 600_000),
  };
  for (const arg of argv) {
    if (arg.startsWith("--mode=")) opts.mode = arg.slice("--mode=".length);
    else if (arg.startsWith("--data-dir=")) opts.dataDir = arg.slice("--data-dir=".length);
    else if (arg.startsWith("--port=")) {
      opts.port = parseBoundedInt(arg.slice("--port=".length), opts.port, 0, 65535);
    }
  }
  return opts;
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        fail(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", fail);
  });
}

function constantTimeTokenMatch(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isAllowedWsOrigin(origin) {
  if (!origin) return true; // Native Rust / CLI clients send no Origin header
  const lower = String(origin).toLowerCase();
  return (
    lower.startsWith("http://127.0.0.1") ||
    lower.startsWith("http://localhost") ||
    lower.startsWith("tauri://") ||
    lower.startsWith("https://tauri.localhost")
  );
}

async function runWithConcurrency(items, limit, worker) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      await worker(item);
    }
  });
  await Promise.all(workers);
}

export async function createRadarBridgeServer(customOptions = {}) {
  const opts = {
    ...parseArgs([]),
    ...customOptions,
  };
  opts.port = parseBoundedInt(opts.port, 0, 0, 65535);
  opts.pollIntervalMs = parseBoundedInt(opts.pollIntervalMs, 2000, 500, 600_000);

  const token = customOptions.token || crypto.randomBytes(32).toString("hex");
  const lsClient =
    customOptions.lsClient ||
    new ConversationServiceClient({
      address: process.env.ANTIGRAVITY_LS_ADDRESS,
      csrfToken: process.env.ANTIGRAVITY_CSRF_TOKEN,
    });

  const engine = new RadarStateEngine({
    now: customOptions.now,
    hookOnlyStaleMs: customOptions.hookOnlyStaleMs,
    stopPreemptWindowMs: customOptions.stopPreemptWindowMs,
  });

  /** @type {Set<ReturnType<typeof acceptWebSocket>>} */
  const wsClients = new Set();
  let lastBroadcastFingerprint = "";
  let pollPromise = null;
  let shuttingDown = false;

  const broadcastSnapshot = (force = false) => {
    const snapshot = engine.buildSnapshot();
    const { serverTime: _ignoreTime, ...stablePart } = snapshot;
    const fingerprint = JSON.stringify(stablePart);
    if (!force && fingerprint === lastBroadcastFingerprint) {
      return snapshot;
    }
    lastBroadcastFingerprint = fingerprint;
    const serialized = JSON.stringify(snapshot);
    for (const client of wsClients) {
      if (client.isOpen()) {
        client.sendText(serialized);
      } else {
        wsClients.delete(client);
      }
    }
    return snapshot;
  };

  /**
   * Reconcile top-level conversations + child subagent trees via official
   * ConversationService (strictly redacted; zero AI output).
   */
  const pollAntigravity = async () => {
    if (shuttingDown) return;
    if (pollPromise) return pollPromise;
    if (!lsClient.hasCredentials()) {
      engine.setAntigravityConnected(false);
      broadcastSnapshot();
      return;
    }

    pollPromise = (async () => {
      // Capture poll start time BEFORE any LS HTTP requests so slow IDLE
      // responses cannot overwrite newer Hook events that arrive mid-poll.
      const pollStartedAtMs = engine.now();

      try {
        const roots = await lsClient.listConversations({
          pageSize: 50,
          parentConversationId: "",
          includeArchived: false,
        });

        const allFetched = [...roots];
        const fetchedIds = new Set(roots.map((c) => c.conversationId));
        const twentyFourHoursAgo = pollStartedAtMs - 24 * 60 * 60 * 1000;

        // Discover subagents with bounded concurrency and per-node error isolation
        // so one failing/deleted conversation never aborts the entire poll cycle.
        const fetchChildren = async (parentId, depth) => {
          if (depth > 3 || shuttingDown) return;
          let children = [];
          try {
            children = await lsClient.listConversations({
              pageSize: 50,
              parentConversationId: parentId,
              includeArchived: false,
            });
          } catch {
            return;
          }

          const nextParents = [];
          for (const child of children) {
            if (!fetchedIds.has(child.conversationId)) {
              allFetched.push(child);
              fetchedIds.add(child.conversationId);
            }
            const childUpdated = Date.parse(child.updatedAt) || 0;
            if (
              child.runState === "RUN_STATE_RUNNING" ||
              child.runState === "RUN_STATE_CANCELLING" ||
              childUpdated >= twentyFourHoursAgo
            ) {
              nextParents.push(child.conversationId);
            }
          }

          if (nextParents.length > 0 && depth < 3) {
            await runWithConcurrency(nextParents, 4, (id) => fetchChildren(id, depth + 1));
          }
        };

        const rootsToExpand = roots
          .filter((root, idx) => {
            const updated = Date.parse(root.updatedAt) || 0;
            return (
              idx < 15 ||
              root.runState === "RUN_STATE_RUNNING" ||
              root.runState === "RUN_STATE_CANCELLING" ||
              updated >= twentyFourHoursAgo
            );
          })
          .map((root) => root.conversationId);

        await runWithConcurrency(rootsToExpand, 4, (rootId) => fetchChildren(rootId, 1));

        // Targeted refresh for hook-seen, active, or missing-parent conversations
        // that fell outside the top-50 root page or 2-hour expansion window.
        const refreshIds = engine.getConversationsToRefresh(fetchedIds);
        await runWithConcurrency(refreshIds, 4, async (id) => {
          if (fetchedIds.has(id) || shuttingDown) return;
          try {
            const single = await lsClient.getConversation(id);
            if (single) {
              allFetched.push(single);
              fetchedIds.add(single.conversationId);
            }
          } catch (err) {
            if (err && (err.status === 404 || err.connectCode === "not_found")) {
              engine.pruneConversation(id);
            }
          }
        });

        engine.setAntigravityConnected(true);
        engine.ingestConversations(allFetched, { pollStartedAtMs });
        broadcastSnapshot();
      } catch {
        engine.setAntigravityConnected(false);
        broadcastSnapshot();
      } finally {
        pollPromise = null;
      }
    })();

    return pollPromise;
  };

  const isAuthorized = (req, urlObj) => {
    const authHeader = String(req.headers.authorization || "");
    if (authHeader.startsWith("Bearer ")) {
      if (constantTimeTokenMatch(authHeader.slice(7).trim(), token)) {
        return true;
      }
    }
    const queryToken = urlObj.searchParams.get("token");
    if (queryToken && constantTimeTokenMatch(queryToken, token)) {
      return true;
    }
    return false;
  };

  const server = http.createServer(async (req, res) => {
    let urlObj;
    try {
      urlObj = new URL(req.url || "/", "http://127.0.0.1");
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Bad request URL" }));
      return;
    }

    // Local health check (no sensitive data)
    if (req.method === "GET" && urlObj.pathname === "/healthz") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, protocolVersion: PROTOCOL_VERSION }));
      return;
    }

    if (!isAuthorized(req, urlObj)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    // Internal sanitized hook event ingestion from hooks/report-event.mjs
    if (req.method === "POST" && urlObj.pathname === "/internal/hook-event") {
      try {
        // Optional in-memory credential refresh delivered strictly by official Antigravity hook env
        const lsAddr = req.headers["x-radar-ls-address"];
        const lsCsrf = req.headers["x-radar-ls-csrf"];
        let credentialsChanged = false;
        if (typeof lsAddr === "string" && typeof lsCsrf === "string" && lsAddr && lsCsrf) {
          credentialsChanged = Boolean(lsClient.updateCredentials(lsAddr, lsCsrf));
        }

        const body = await readJsonBody(req);
        const envelope = {
          conversationId: String(body.conversationId || ""),
          hookEventName: String(body.hookEventName || ""),
          timestamp: String(body.timestamp || new Date().toISOString()),
          workspaceHash: body.workspaceHash ? String(body.workspaceHash) : undefined,
          isSubagentSpawn: typeof body.isSubagentSpawn === "boolean" ? body.isSubagentSpawn : undefined,
          toolCallId: body.toolCallId ? String(body.toolCallId) : undefined,
          approvalSignal: body.approvalSignal ? String(body.approvalSignal) : undefined,
          terminationReason: body.terminationReason ? String(body.terminationReason) : undefined,
          fullyIdle: typeof body.fullyIdle === "boolean" ? body.fullyIdle : undefined,
          hasError: typeof body.hasError === "boolean" ? body.hasError : undefined,
        };

        engine.ingestHookEvent(envelope);
        broadcastSnapshot();

        // Trigger immediate async sync if credentials just updated or conversation lacks metadata
        if (
          lsClient.hasCredentials() &&
          (credentialsChanged || engine.getConversationsNeedingMetadata().length > 0)
        ) {
          void pollAntigravity();
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    // Current sanitized snapshot (REST fallback / initial sync)
    if (req.method === "GET" && urlObj.pathname === "/api/snapshot") {
      const snapshot = engine.buildSnapshot();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(snapshot));
      return;
    }

    // Optional explicit one-click sync of custom note -> Antigravity conversation title
    const syncMatch = /^\/api\/tasks\/([^/]+)\/sync-title$/.exec(urlObj.pathname);
    if (req.method === "POST" && syncMatch) {
      let conversationId;
      try {
        conversationId = decodeURIComponent(syncMatch[1]);
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, conversationId: "", error: "Invalid conversationId encoding" }));
        return;
      }

      try {
        const body = await readJsonBody(req);
        const title = String(body.title || "").trim();
        if (!title) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, conversationId, error: "Title must not be empty" }));
          return;
        }
        if (!lsClient.hasCredentials()) {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: false,
              conversationId,
              error: "当前以纯官方 Hooks 模式运行，备注已保存在本地（标题写回需启用 ConversationService 会话凭证）",
            })
          );
          return;
        }
        const pollStartedAtMs = engine.now();
        const updated = await lsClient.updateConversationTitle(conversationId, title);
        if (updated) {
          engine.ingestConversations([updated], { pollStartedAtMs });
          broadcastSnapshot(true);
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            conversationId,
            syncedTitle: updated?.antigravityTitle || title,
          })
        );
      } catch (err) {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, conversationId, error: err.message }));
      }
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });

  server.on("upgrade", (req, socket, head) => {
    let urlObj;
    try {
      urlObj = new URL(req.url || "/", "http://127.0.0.1");
    } catch {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }

    if (
      urlObj.pathname !== "/ws" ||
      !isAuthorized(req, urlObj) ||
      !isAllowedWsOrigin(req.headers.origin)
    ) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    const client = acceptWebSocket(req, socket, head);
    if (!client) return;
    wsClients.add(client);
    client.onClose = () => wsClients.delete(client);
    // Immediately push current sanitized snapshot to the newly connected client
    client.sendText(JSON.stringify(engine.buildSnapshot()));
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  server.on("error", (err) => {
    process.stderr.write(`[task-radar] bridge server error: ${err.message}\n`);
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : opts.port;

  const descriptor = {
    protocolVersion: PROTOCOL_VERSION,
    host: "127.0.0.1",
    port: actualPort,
    token,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    pluginVersion: PLUGIN_VERSION,
  };

  const descriptorPaths =
    customOptions.writeDescriptor === false ? [] : getBridgeDescriptorPaths(opts.dataDir);
  for (const filePath of descriptorPaths) {
    try {
      writeDescriptorAtomically(filePath, descriptor);
    } catch (err) {
      process.stderr.write(`[task-radar] failed writing descriptor ${filePath}: ${err.message}\n`);
    }
  }

  // Periodic polling against official ConversationService
  const pollTimer = setInterval(() => {
    void pollAntigravity();
  }, opts.pollIntervalMs);
  pollTimer.unref?.();

  // Low-frequency staleness sweep (for hook-only/background timeout expiry)
  const sweepTimer = setInterval(() => {
    broadcastSnapshot();
  }, 30_000);
  sweepTimer.unref?.();

  // WebSocket keepalive ping & half-open dead socket cleanup
  const pingTimer = setInterval(() => {
    for (const client of wsClients) {
      if (!client.isOpen() || client.isStale(45_000)) {
        client.close(1001);
        wsClients.delete(client);
      } else {
        client.sendPing();
      }
    }
  }, 15_000);
  pingTimer.unref?.();

  // Initial poll immediately on boot
  void pollAntigravity();

  const close = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(pollTimer);
    clearInterval(sweepTimer);
    clearInterval(pingTimer);
    for (const client of wsClients) {
      client.close(1001);
    }
    wsClients.clear();
    for (const filePath of descriptorPaths) {
      removeDescriptorIfOwned(filePath, process.pid);
    }
    // Force-close idle HTTP keep-alive connections so shutdown never hangs until SIGKILL
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    await new Promise((resolve) => {
      const safetyTimer = setTimeout(resolve, 1000);
      safetyTimer.unref?.();
      server.close(() => {
        clearTimeout(safetyTimer);
        resolve();
      });
    });
  };

  return { server, descriptor, engine, lsClient, pollAntigravity, close };
}

function isDirectEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    const resolvedArg = fs.realpathSync(path.resolve(process.argv[1]));
    const resolvedSelf = fs.realpathSync(new URL(import.meta.url));
    return pathToFileURL(resolvedArg).href === pathToFileURL(resolvedSelf).href;
  } catch {
    return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  }
}

if (isDirectEntrypoint()) {
  const opts = parseArgs(process.argv.slice(2));
  createRadarBridgeServer(opts)
    .then((bridge) => {
      let exiting = false;
      const shutdown = async () => {
        if (exiting) return;
        exiting = true;
        await bridge.close();
        process.exit(0);
      };

      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);

      if (opts.mode === "mcp-stdio") {
        startZeroToolMcpStdio(shutdown);
      } else {
        process.stderr.write(
          `[task-radar] bridge listening on 127.0.0.1:${bridge.descriptor.port} (mode=${opts.mode})\n`
        );
      }
    })
    .catch((err) => {
      process.stderr.write(`[task-radar] bridge fatal error: ${err.stack || err.message}\n`);
      process.exit(1);
    });
}
