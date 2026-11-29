/**
 * Runtime constants & strict redaction helpers shared with plugin/bridge/protocol.mjs.
 */

export const PROTOCOL_VERSION = 1;
export const BRIDGE_DESCRIPTOR_FILENAME = "bridge.json";
export const PLUGIN_DIR_NAME = "antigravity-task-radar";
export const PLUGIN_VERSION = "0.1.0";

/**
 * Tools that deterministically block waiting for direct human interaction.
 */
export const INTERACTIVE_WAIT_TOOLS = new Set([
  "ask_question",
  "ask_permission",
]);

/**
 * Classify a PreToolUse hook payload into a deterministic, content-free signal.
 * Raw arguments, prompts, file contents, and commands are NEVER returned.
 */
export function classifyToolApprovalSignal(toolCall) {
  const name = String(toolCall?.name || "").toLowerCase();
  const args = toolCall?.args && typeof toolCall.args === "object" ? toolCall.args : {};

  if (!name) return "none";

  if (INTERACTIVE_WAIT_TOOLS.has(name)) {
    return "interactive";
  }

  const artifactMeta = args.ArtifactMetadata || args.artifactMetadata;
  if (artifactMeta && artifactMeta.RequestFeedback === true) {
    return "artifact_feedback";
  }

  return "none";
}

/**
 * Produce a neutral fallback label from a conversation UUID (zero AI content).
 */
export function makeNeutralLabel(conversationId) {
  const clean = String(conversationId || "").replace(/[^a-zA-Z0-9]/g, "");
  const suffix = (clean.slice(0, 4) || "0000").toUpperCase();
  return `Task #${suffix}`;
}

export const ALLOWED_TASK_NODE_KEYS = new Set([
  "conversationId",
  "parentId",
  "rootId",
  "isSubagent",
  "antigravityTitle",
  "neutralLabel",
  "status",
  "needsApproval",
  "hasSubagentApproval",
  "approvalKind",
  "activeSubagentCount",
  "totalSubagentCount",
  "createdAt",
  "updatedAt",
  "subagents",
]);

export function assertSanitizedTaskNode(node) {
  if (!node || typeof node !== "object") {
    throw new Error("SanitizedTaskNode must be an object");
  }
  for (const key of Object.keys(node)) {
    if (!ALLOWED_TASK_NODE_KEYS.has(key)) {
      throw new Error(`Compliance violation: disallowed key "${key}" in SanitizedTaskNode`);
    }
  }
  if (Array.isArray(node.subagents)) {
    for (const child of node.subagents) {
      assertSanitizedTaskNode(child);
    }
  }
}
