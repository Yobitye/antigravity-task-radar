/**
 * Strict, content-free protocol & redaction helpers bundled inside the plugin.
 *
 * COMPLIANCE & MINIMALISM INVARIANT:
 * No AI output text, prompts, thoughts, commands, diffs, or raw tool arguments
 * may ever leave the hook or bridge.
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
 * Classify a PreToolUse hook payload into a strictly content-free,
 * deterministic approval signal (zero timer guessing on auto-approved tools).
 * Raw arguments are evaluated in-memory and immediately discarded.
 *
 * @returns {"none" | "interactive" | "artifact_feedback"}
 */
export function classifyToolApprovalSignal(toolCall) {
  const name = String(toolCall?.name || "").toLowerCase();
  const args = toolCall?.args && typeof toolCall.args === "object" ? toolCall.args : {};

  if (!name) return "none";

  // Deterministic interactive tools that block until the user answers/decides
  if (INTERACTIVE_WAIT_TOOLS.has(name)) {
    return "interactive";
  }

  // Artifacts requesting explicit user review ("Proceed" button shown at turn end)
  const artifactMeta = args.ArtifactMetadata || args.artifactMetadata;
  if (artifactMeta && artifactMeta.RequestFeedback === true) {
    return "artifact_feedback";
  }

  return "none";
}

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
