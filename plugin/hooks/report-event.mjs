#!/usr/bin/env node
/**
 * Ultra-fast, fail-open Antigravity Lifecycle Hook reporter.
 *
 * STRICT COMPLIANCE & MINIMALISM INVARIANTS:
 * 1. Never modifies, blocks, or auto-approves Antigravity tool execution.
 *    Always returns official passthrough JSON on stdout and exits 0.
 * 2. Strips all AI text, prompts, thoughts, commands, file paths, and tool
 *    arguments BEFORE transmitting anything over loopback.
 * 3. Uses direct node:http loopback requests (proxy-immune) and fails open
 *    silently within 600ms if the local bridge is not running.
 */

import crypto from "node:crypto";
import http from "node:http";
import { readExistingDescriptor } from "../bridge/descriptor.mjs";
import { classifyToolApprovalSignal } from "../bridge/protocol.mjs";

const hookEventArg = process.argv[2] || "";

function passthroughResponse(eventName) {
  // Official Antigravity contract:
  // - PreToolUse requires "decision": "allow" delegates cleanly to native policy
  // - Stop requires "decision": any non-"continue" value permits normal stop
  // - All other events expect {}
  if (eventName === "PreToolUse" || eventName === "Stop") {
    return '{"decision":"allow"}\n';
  }
  return "{}\n";
}

function readStdin(timeoutMs = 1500) {
  return new Promise((resolve) => {
    const chunks = [];
    let settled = false;

    const cleanup = () => {
      process.stdin.off("data", onData);
      process.stdin.off("end", done);
      process.stdin.off("error", done);
    };

    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      resolve(Buffer.concat(chunks).toString("utf8"));
    };

    const onData = (c) => chunks.push(c);

    const timer = setTimeout(done, timeoutMs);
    process.stdin.on("data", onData);
    process.stdin.on("end", done);
    process.stdin.on("error", done);
  });
}

function postLoopbackJson(port, headers, payload, timeoutMs = 600) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };

    const bodyBuf = Buffer.from(JSON.stringify(payload), "utf8");
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/internal/hook-event",
        method: "POST",
        agent: false,
        headers: {
          ...headers,
          "Content-Length": bodyBuf.length,
          Connection: "close",
        },
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        res.once("end", finish);
        res.once("error", finish);
      }
    );

    req.once("timeout", () => {
      req.destroy();
      finish();
    });
    req.once("error", finish);
    req.end(bodyBuf);
  });
}

async function main() {
  let effectiveEvent = hookEventArg;
  try {
    const raw = (await readStdin()).trim();
    if (raw) {
      const input = JSON.parse(raw);
      effectiveEvent = String(input.hookEventName || hookEventArg || "");
      const conversationId = String(input.conversationId || "").trim();

      if (conversationId && effectiveEvent) {
        const found = readExistingDescriptor(process.env.PLUGIN_DATA || "");
        if (found?.descriptor) {
          const { port, token } = found.descriptor;

          // Build strictly redacted envelope (ZERO AI content, ZERO raw args, ZERO raw paths)
          const wsFirst =
            Array.isArray(input.workspacePaths) && typeof input.workspacePaths[0] === "string"
              ? input.workspacePaths[0]
              : "";
          const workspaceHash = wsFirst
            ? crypto.createHash("sha256").update(wsFirst).digest("hex").slice(0, 12)
            : undefined;

          const envelope = {
            conversationId,
            hookEventName: effectiveEvent,
            timestamp: new Date().toISOString(),
            workspaceHash,
          };

          if (effectiveEvent === "PreToolUse" || effectiveEvent === "PostToolUse") {
            const toolCall = input.toolCall || {};
            const toolName = String(toolCall.name || "").toLowerCase();
            envelope.toolCallId = toolCall.id
              ? String(toolCall.id)
              : input.stepIdx !== undefined
                ? `step:${input.stepIdx}`
                : "latest";

            if (effectiveEvent === "PreToolUse") {
              envelope.approvalSignal = classifyToolApprovalSignal(toolCall);
              if (toolName === "invoke_subagent") {
                envelope.isSubagentSpawn = true;
              }
            } else {
              envelope.hasError = Boolean(input.error);
            }
          }

          if (effectiveEvent === "Stop") {
            envelope.terminationReason = String(input.terminationReason || "");
            // Proto3 JSON omits false booleans, so missing fullyIdle decodes to false
            envelope.fullyIdle = Boolean(input.fullyIdle);
            envelope.hasError = Boolean(input.error);
          }

          const headers = {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          };

          // Forward official runtime LS coordinates strictly in-memory over loopback
          // if Antigravity injected them into the hook environment.
          if (process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN) {
            headers["x-radar-ls-address"] = process.env.ANTIGRAVITY_LS_ADDRESS;
            headers["x-radar-ls-csrf"] = process.env.ANTIGRAVITY_CSRF_TOKEN;
          }

          await postLoopbackJson(port, headers, envelope, 600);
        }
      }
    }
  } catch {
    // Fail-open unconditionally
  }

  return passthroughResponse(effectiveEvent);
}

main()
  .catch(() => passthroughResponse(hookEventArg))
  .then((output) => {
    const exitTimer = setTimeout(() => process.exit(0), 200);
    exitTimer.unref?.();
    process.stdout.write(output, () => {
      clearTimeout(exitTimer);
      process.exit(0);
    });
  });
