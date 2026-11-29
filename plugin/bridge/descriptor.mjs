import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BRIDGE_DESCRIPTOR_FILENAME } from "./protocol.mjs";

/**
 * Canonical app-owned descriptor directory shared ONLY between our official
 * companion plugin and our standalone desktop app. Never touches Antigravity
 * config or internal directories.
 */
export function getSharedBridgeDir() {
  if (process.env.RADAR_BRIDGE_DIR) {
    return process.env.RADAR_BRIDGE_DIR;
  }
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "antigravity-task-radar");
  }
  return path.join(os.homedir(), ".antigravity-task-radar");
}

export function getBridgeDescriptorPaths(pluginDataDir = "") {
  const paths = [path.join(getSharedBridgeDir(), BRIDGE_DESCRIPTOR_FILENAME)];
  if (pluginDataDir && pluginDataDir.trim()) {
    const p = path.join(pluginDataDir.trim(), BRIDGE_DESCRIPTOR_FILENAME);
    if (!paths.includes(p)) {
      paths.push(p);
    }
  }
  return paths;
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === "EPERM");
  }
}

export function writeDescriptorAtomically(filePath, descriptor) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  const payload = JSON.stringify(descriptor, null, 2) + "\n";

  try {
    fs.writeFileSync(tmpPath, payload, { mode: 0o600, encoding: "utf8" });

    let renamed = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        renamed = true;
        break;
      } catch (err) {
        if (
          process.platform === "win32" &&
          err &&
          (err.code === "EPERM" || err.code === "EACCES" || err.code === "EBUSY")
        ) {
          continue;
        }
        throw err;
      }
    }

    if (!renamed) {
      fs.writeFileSync(filePath, payload, { mode: 0o600, encoding: "utf8" });
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore temp cleanup failure
      }
    }
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup failure
    }
    throw err;
  }

  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Ignore on filesystems that don't support POSIX chmod (e.g. Windows)
  }
}

export function readExistingDescriptor(pluginDataDir = "") {
  for (const filePath of getBridgeDescriptorPaths(pluginDataDir)) {
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        parsed.host === "127.0.0.1" &&
        typeof parsed.port === "number" &&
        Number.isInteger(parsed.port) &&
        parsed.port > 0 &&
        parsed.port <= 65535 &&
        typeof parsed.token === "string" &&
        parsed.token.length >= 16
      ) {
        // Skip stale descriptor left behind by a crashed/killed process
        if (typeof parsed.pid === "number" && !isPidAlive(parsed.pid)) {
          continue;
        }
        return { filePath, descriptor: parsed };
      }
    } catch {
      // Try next location
    }
  }
  return null;
}

export function removeDescriptorIfOwned(filePath, pid) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && parsed.pid === pid) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Already removed or not owned by this process
  }
}
