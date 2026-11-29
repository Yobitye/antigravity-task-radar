import { PLUGIN_VERSION } from "./protocol.mjs";

/**
 * Minimal, zero-tool MCP JSON-RPC 2.0 stdio transport.
 *
 * Exposes ZERO tools to the LLM (zero context token overhead) while allowing
 * Antigravity 2.0 to cleanly start, supervise, and shut down the radar bridge
 * whenever the user enables or disables the plugin in Customizations.
 *
 * Supports both newline-delimited JSON-RPC (standard MCP stdio spec) and
 * Content-Length framing transparently.
 */
export function startZeroToolMcpStdio(onShutdown) {
  let rawBuffer = "";
  let useContentLength = false;
  let shutdownTriggered = false;

  const triggerShutdown = () => {
    if (shutdownTriggered) return;
    shutdownTriggered = true;
    if (typeof onShutdown === "function") {
      onShutdown();
    }
  };

  const writeResponse = (msg) => {
    const json = JSON.stringify(msg);
    try {
      if (useContentLength) {
        const len = Buffer.byteLength(json, "utf8");
        process.stdout.write(`Content-Length: ${len}\r\n\r\n${json}`);
      } else {
        process.stdout.write(`${json}\n`);
      }
    } catch {
      triggerShutdown();
    }
  };

  const handleMessage = (msg) => {
    if (!msg || typeof msg !== "object") return;
    const { id, method, params } = msg;

    // Notifications (no id) require no response
    if (id === undefined || id === null) {
      return;
    }

    switch (method) {
      case "initialize": {
        const protocolVersion =
          typeof params?.protocolVersion === "string"
            ? params.protocolVersion
            : "2024-11-05";
        writeResponse({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: {},
            },
            serverInfo: {
              name: "antigravity-task-radar-bridge",
              version: PLUGIN_VERSION,
            },
          },
        });
        break;
      }
      case "ping": {
        writeResponse({ jsonrpc: "2.0", id, result: {} });
        break;
      }
      case "tools/list": {
        // Deliberately zero tools -> zero prompt bloat for every conversation
        writeResponse({ jsonrpc: "2.0", id, result: { tools: [] } });
        break;
      }
      case "resources/list": {
        writeResponse({ jsonrpc: "2.0", id, result: { resources: [] } });
        break;
      }
      case "prompts/list": {
        writeResponse({ jsonrpc: "2.0", id, result: { prompts: [] } });
        break;
      }
      default: {
        writeResponse({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32601,
            message: `Method not found: ${method}`,
          },
        });
        break;
      }
    }
  };

  const drainBuffer = () => {
    while (rawBuffer.length > 0) {
      // Trim leading CRLF/newlines before detecting Content-Length framing
      rawBuffer = rawBuffer.replace(/^(?:\r?\n)+/, "");
      if (rawBuffer.length === 0) return;

      // Detect HTTP/LSP-style header block (e.g., Content-Length / Content-Type)
      if (/^(?:Content-Length|Content-Type):/i.test(rawBuffer)) {
        useContentLength = true;
        const headerEnd = rawBuffer.indexOf("\r\n\r\n");
        if (headerEnd === -1) return;
        const header = rawBuffer.slice(0, headerEnd);
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match) {
          rawBuffer = rawBuffer.slice(headerEnd + 4);
          continue;
        }
        const contentLen = Number(match[1]);
        const bodyStart = headerEnd + 4;
        const remainingBuf = Buffer.from(rawBuffer.slice(bodyStart), "utf8");
        if (remainingBuf.length < contentLen) return;
        const bodyStr = remainingBuf.subarray(0, contentLen).toString("utf8");
        rawBuffer = remainingBuf.subarray(contentLen).toString("utf8");
        try {
          handleMessage(JSON.parse(bodyStr));
        } catch {
          // Ignore malformed frame
        }
        continue;
      }

      // Standard newline-delimited JSON-RPC
      const nl = rawBuffer.indexOf("\n");
      if (nl === -1) return;
      const line = rawBuffer.slice(0, nl).trim();
      rawBuffer = rawBuffer.slice(nl + 1);
      if (!line) continue;
      try {
        handleMessage(JSON.parse(line));
      } catch {
        // Ignore malformed line
      }
    }
  };

  process.stdout.on("error", () => {
    triggerShutdown();
  });

  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    rawBuffer += chunk;
    drainBuffer();
  });

  process.stdin.on("end", triggerShutdown);
  process.stdin.on("close", triggerShutdown);
  process.stdin.on("error", triggerShutdown);
}
