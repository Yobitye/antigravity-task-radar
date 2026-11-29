import crypto from "node:crypto";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/**
 * Minimal, dependency-free RFC 6455 WebSocket server helper for loopback IPC.
 */
export function acceptWebSocket(req, socket, head = Buffer.alloc(0)) {
  const key = req.headers["sec-websocket-key"];
  const upgrade = String(req.headers.upgrade || "").toLowerCase();
  if (!key || typeof key !== "string" || upgrade !== "websocket") {
    socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
    socket.destroy();
    return null;
  }

  socket.setNoDelay?.(true);

  const accept = crypto
    .createHash("sha1")
    .update(key.trim() + WS_GUID)
    .digest("base64");

  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "\r\n",
    ].join("\r\n")
  );

  let closed = false;
  let notifiedClose = false;
  let lastActivityAtMs = Date.now();
  let buffer = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);

  const notifyClose = () => {
    if (notifiedClose) return;
    notifiedClose = true;
    if (typeof client.onClose === "function") {
      client.onClose();
    }
  };

  const handleDone = () => {
    closed = true;
    notifyClose();
  };

  const safeWrite = (frame) => {
    if (!client.isOpen()) return false;
    try {
      socket.write(frame);
      return true;
    } catch {
      handleDone();
      try {
        socket.destroy();
      } catch {
        // Ignore destroy failure
      }
      return false;
    }
  };

  const client = {
    socket,
    isOpen: () => !closed && !socket.destroyed && socket.writable,
    isStale: (maxIdleMs) => Date.now() - lastActivityAtMs > maxIdleMs,
    sendText(text) {
      const payload = Buffer.from(String(text), "utf8");
      safeWrite(encodeFrame(0x1, payload));
    },
    sendPing() {
      safeWrite(encodeFrame(0x9, Buffer.alloc(0)));
    },
    close(code = 1000) {
      if (closed) {
        notifyClose();
        return;
      }
      closed = true;
      try {
        const body = Buffer.alloc(2);
        body.writeUInt16BE(code, 0);
        socket.end(encodeFrame(0x8, body));
      } catch {
        socket.destroy();
      }
      notifyClose();
    },
    onClose: null,
  };

  const processBuffer = () => {
    while (buffer.length >= 2) {
      const first = buffer[0];
      const second = buffer[1];
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let payloadLen = second & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return;
        const bigLen = buffer.readBigUInt64BE(2);
        if (bigLen > 1024n * 1024n) {
          client.close(1009);
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (buffer.length < offset + maskLen + payloadLen) return;

      const maskKey = masked ? buffer.subarray(offset, offset + 4) : null;
      const dataStart = offset + maskLen;
      const payload = Buffer.from(buffer.subarray(dataStart, dataStart + payloadLen));
      buffer = buffer.subarray(dataStart + payloadLen);

      if (maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i % 4];
        }
      }

      lastActivityAtMs = Date.now();

      if (opcode === 0x8) {
        // Close frame -> close and invoke onClose immediately
        client.close(1000);
        return;
      } else if (opcode === 0x9) {
        // Ping -> reply with Pong
        safeWrite(encodeFrame(0xa, payload));
      } else if (opcode === 0xa) {
        // Pong received -> liveness already refreshed via lastActivityAtMs
      }
    }
  };

  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    processBuffer();
  });

  socket.on("close", handleDone);
  socket.on("end", handleDone);
  socket.on("error", handleDone);

  if (buffer.length > 0) {
    processBuffer();
  }

  return client;
}

function encodeFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}
