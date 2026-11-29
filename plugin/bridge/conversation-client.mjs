import http from "node:http";

/**
 * Official Google Antigravity ConversationService client (Connect HTTP+JSON).
 *
 * Strictly uses official ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN
 * provided by Antigravity's runtime environment. Immediately discards
 * state.summary and all content fields so zero AI output ever enters memory.
 */

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

/**
 * Validate and normalize an Antigravity LS loopback address ("host:port").
 * Rejects non-loopback hosts so CSRF credentials can never leave localhost.
 */
export function normalizeLoopbackAddress(raw) {
  if (typeof raw !== "string") return "";
  let candidate = raw.trim();
  if (!candidate) return "";

  if (/^https:\/\//i.test(candidate)) {
    return "";
  }
  if (/^http:\/\//i.test(candidate)) {
    candidate = candidate.slice("http://".length);
  }
  // Strip any accidental trailing slash/path
  candidate = candidate.replace(/\/+$/, "");
  if (candidate.includes("/")) return "";

  let parsed;
  try {
    parsed = new URL(`http://${candidate}`);
  } catch {
    return "";
  }

  const hostname = parsed.hostname.toLowerCase();
  const bareHost = hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
  const portNum = Number(parsed.port);
  if (!LOOPBACK_HOSTS.has(bareHost) || !Number.isInteger(portNum) || portNum <= 0 || portNum > 65535) {
    return "";
  }
  const formattedHost = bareHost === "::1" ? "[::1]" : bareHost;
  return `${formattedHost}:${portNum}`;
}

function parseHostPort(normalizedAddr) {
  const parsed = new URL(`http://${normalizedAddr}`);
  const host = parsed.hostname.startsWith("[") && parsed.hostname.endsWith("]")
    ? parsed.hostname.slice(1, -1)
    : parsed.hostname;
  return { hostname: host, port: Number(parsed.port) };
}

export class ConversationServiceClient {
  constructor(options = {}) {
    this.address = normalizeLoopbackAddress(options.address || process.env.ANTIGRAVITY_LS_ADDRESS || "");
    this.csrfToken = String(options.csrfToken || process.env.ANTIGRAVITY_CSRF_TOKEN || "").trim();
    this.fetchImpl = options.fetchImpl || null;
    this.timeoutMs = options.timeoutMs ?? 2500;
  }

  hasCredentials() {
    return Boolean(this.address && this.csrfToken);
  }

  /**
   * Update credentials strictly in memory (never written to disk).
   * Returns true if credentials actually changed.
   */
  updateCredentials(address, csrfToken) {
    const normalized = normalizeLoopbackAddress(address);
    const cleanToken = typeof csrfToken === "string" ? csrfToken.trim() : "";
    if (!normalized || !cleanToken) {
      return false;
    }
    const changed = normalized !== this.address || cleanToken !== this.csrfToken;
    this.address = normalized;
    this.csrfToken = cleanToken;
    return changed;
  }

  async _callViaNodeHttp(method, body) {
    const { hostname, port } = parseHostPort(this.address);
    const bodyBuf = Buffer.from(JSON.stringify(body), "utf8");

    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname,
          port,
          path: `/product.v1.ConversationService/${method}`,
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "x-antigravity-csrf-token": this.csrfToken,
            "Content-Length": bodyBuf.length,
          },
          timeout: this.timeoutMs,
        },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let parsed = null;
            try {
              parsed = text ? JSON.parse(text) : {};
            } catch {
              parsed = null;
            }
            const status = res.statusCode || 0;
            if (status < 200 || status >= 300) {
              const err = new Error(`ConversationService.${method} failed with HTTP ${status}`);
              err.status = status;
              err.connectCode = parsed?.code ? String(parsed.code) : undefined;
              reject(err);
              return;
            }
            if (parsed === null) {
              reject(new Error(`ConversationService.${method} returned invalid JSON`));
              return;
            }
            resolve(parsed);
          });
          res.on("error", reject);
        }
      );

      req.once("timeout", () => {
        const err = new Error(`ConversationService.${method} timed out`);
        err.code = "ETIMEDOUT";
        req.destroy(err);
      });
      req.once("error", reject);
      req.end(bodyBuf);
    });
  }

  async _call(method, body) {
    if (!this.hasCredentials()) {
      throw new Error("Antigravity ConversationService credentials not yet available");
    }

    if (!this.fetchImpl) {
      return this._callViaNodeHttp(method, body);
    }

    const url = `http://${this.address}/product.v1.ConversationService/${method}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Connect-Protocol-Version": "1",
          "x-antigravity-csrf-token": this.csrfToken,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        const err = new Error(`ConversationService.${method} failed with HTTP ${res.status}`);
        err.status = res.status;
        try {
          const errBody = await res.json();
          if (errBody?.code) err.connectCode = String(errBody.code);
        } catch {
          // Ignore non-JSON error body
        }
        throw err;
      }
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Redact a raw Conversation protojson object to strictly safe metadata only.
   * Deliberately drops state.summary and any non-status fields.
   */
  static redactConversation(raw) {
    const conv = raw && typeof raw === "object" && !raw.id && raw.conversation ? raw.conversation : raw;
    if (!conv || typeof conv !== "object" || !conv.id) return null;
    const id = String(conv.id);
    const meta = conv.metadata || {};
    const ann = conv.annotations || {};
    const st = conv.state || {};
    const title = typeof ann.title === "string" && ann.title.trim() ? ann.title.trim() : null;
    const archived = Boolean(ann.archived);
    const parentId =
      typeof meta.parentConversationId === "string" && meta.parentConversationId.trim()
        ? meta.parentConversationId.trim()
        : null;
    const rootId =
      typeof meta.rootConversationId === "string" && meta.rootConversationId.trim()
        ? meta.rootConversationId.trim()
        : parentId || id;
    return {
      conversationId: id,
      parentId,
      rootId,
      isSubagent: Boolean(parentId && parentId !== id),
      antigravityTitle: title,
      archived,
      runState: String(st.runState || "RUN_STATE_IDLE"),
      createdAt: String(meta.createTime || st.updateTime || new Date().toISOString()),
      updatedAt: String(st.updateTime || meta.createTime || new Date().toISOString()),
    };
  }

  async listConversations({ pageSize = 50, pageToken, parentConversationId, includeArchived = false } = {}) {
    const payload = { pageSize, includeArchived };
    if (pageToken) {
      payload.pageToken = pageToken;
    }
    if (parentConversationId !== undefined) {
      payload.parentConversationId = parentConversationId;
    }
    const data = await this._call("ListConversations", payload);
    const rawList = Array.isArray(data?.conversations) ? data.conversations : [];
    return rawList
      .map((item) => ConversationServiceClient.redactConversation(item))
      .filter(Boolean);
  }

  async getConversation(conversationId) {
    if (!conversationId) return null;
    const data = await this._call("GetConversation", { conversationId });
    return ConversationServiceClient.redactConversation(data);
  }

  async updateConversationTitle(conversationId, title) {
    if (!conversationId) {
      throw new Error("conversationId is required");
    }
    const cleanTitle = Array.from(String(title || "").trim())
      .slice(0, 120)
      .join("");
    if (!cleanTitle) {
      throw new Error("title must not be empty");
    }
    const data = await this._call("UpdateConversation", {
      conversationId,
      annotations: { title: cleanTitle },
    });
    return ConversationServiceClient.redactConversation(data);
  }
}
