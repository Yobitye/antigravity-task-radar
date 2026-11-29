#!/usr/bin/env node
/**
 * Installs the official Antigravity Task Radar companion plugin into
 * ~/.gemini/config/plugins/antigravity-task-radar/.
 *
 * Strictly compliant: NEVER modifies ~/.gemini/config/config.json.
 * Antigravity automatically discovers plugins in ~/.gemini/config/plugins/.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const srcPluginDir = path.join(repoRoot, "plugin");
const targetPluginDir = path.join(os.homedir(), ".gemini", "config", "plugins", "antigravity-task-radar");
const nodeBin = process.execPath;

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === "test" || entry.name === ".DS_Store") continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDir(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

fs.rmSync(targetPluginDir, { recursive: true, force: true });
copyDir(srcPluginDir, targetPluginDir);

// Pin absolute Node binary path in installed manifests so GUI-launched Antigravity
// always finds Node regardless of minimal login shell PATH.
const hooksPath = path.join(targetPluginDir, "hooks.json");
const hooksJson = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
const hookGroup = hooksJson["antigravity-task-radar"];
const rewriteCmd = (cmd) =>
  typeof cmd === "string" && cmd.startsWith("node ")
    ? `"${nodeBin}" ${cmd.slice(5)}`
    : cmd;

for (const key of ["SessionStart", "PreInvocation", "PostInvocation", "Stop"]) {
  if (Array.isArray(hookGroup[key])) {
    for (const h of hookGroup[key]) {
      h.command = rewriteCmd(h.command);
    }
  }
}
for (const key of ["PreToolUse", "PostToolUse"]) {
  if (Array.isArray(hookGroup[key])) {
    for (const group of hookGroup[key]) {
      if (Array.isArray(group.hooks)) {
        for (const h of group.hooks) {
          h.command = rewriteCmd(h.command);
        }
      }
    }
  }
}
fs.writeFileSync(hooksPath, JSON.stringify(hooksJson, null, 2) + "\n", "utf8");

const sidecarPath = path.join(targetPluginDir, "sidecars", "bridge", "sidecar.json");
const sidecarJson = JSON.parse(fs.readFileSync(sidecarPath, "utf8"));
if (sidecarJson.command === "node") {
  sidecarJson.command = nodeBin;
}
fs.writeFileSync(sidecarPath, JSON.stringify(sidecarJson, null, 2) + "\n", "utf8");

console.log(`Installed official plugin to: ${targetPluginDir}`);
console.log(`Pinned Node runtime: ${nodeBin}`);
