import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

// ── 轻量级 RFC 6455 WebSocket 连接封装（同时支持客户端掩码发送与服务端无掩码发送） ─

export class Rfc6455Connection extends EventEmitter {
  constructor(socket, { isServer = false, head = null, maxPayloadBytes = 32 * 1024 * 1024 } = {}) {
    super();
    this.socket = socket;
    this.isServer = isServer;
    this.maxPayloadBytes = maxPayloadBytes;
    this.readyState = 1; // OPEN
    this._buffer = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
    this._partialFrame = null;
    this._fragments = [];
    this._fragmentOpcode = 0;
    this._fragmentBytes = 0;
    this._closeSent = false;
    this._closeEmitted = false;
    this.lastInboundAt = Date.now();

    socket.setNoDelay?.(true);
    socket.setKeepAlive?.(true, 15_000);
    socket.on('data', (chunk) => {
      this.lastInboundAt = Date.now();
      this._onData(chunk);
    });
    socket.on('error', (err) => {
      if (this._closeSent && (err?.code === 'ECONNRESET' || err?.code === 'EPIPE')) return;
      if (this.listenerCount('error') > 0) this.emit('error', err);
    });
    socket.on('close', () => {
      this.readyState = 3;
      this._buffer = Buffer.alloc(0);
      this._partialFrame = null;
      this._fragments = [];
      this._fragmentOpcode = 0;
      this._fragmentBytes = 0;
      this._emitCloseOnce({ code: this._closeCode ?? 1006, reason: this._closeReason ?? '' });
    });
    socket.on('end', () => {
      try { socket.end(); } catch {}
    });

    if (this._buffer.length > 0) {
      setImmediate(() => this._drainFrames());
    }
  }

  _emitCloseOnce(info) {
    if (this._closeEmitted) return;
    this._closeEmitted = true;
    this.emit('close', info);
  }

  send(data) {
    if (this.readyState !== 1) throw new Error('OneBot WebSocket 未处于打开状态');
    const payload = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
    const opcode = typeof data === 'string' ? 0x01 : 0x02;
    this._writeFrame(opcode, payload);
  }

  ping(payload = Buffer.alloc(0)) {
    if (this.readyState !== 1) return;
    try { this._writeFrame(0x09, Buffer.from(payload)); } catch {}
  }

  close(code = 1000, reason = '') {
    if (this.readyState === 3) return;
    this._closeCode = code;
    this._closeReason = String(reason || '');
    if (!this._closeSent && !this.socket.destroyed) {
      this._closeSent = true;
      const reasonBuf = Buffer.from(this._closeReason.slice(0, 120), 'utf8');
      const body = Buffer.alloc(2 + reasonBuf.length);
      body.writeUInt16BE(code, 0);
      reasonBuf.copy(body, 2);
      try { this._writeFrame(0x08, body); } catch {}
    }
    this.readyState = 2; // CLOSING
    const timer = setTimeout(() => {
      try { this.socket.destroy(); } catch {}
    }, 1000);
    timer.unref?.();
    try { this.socket.end(); } catch {}
  }

  _writeFrame(opcode, payload) {
    const maskBit = this.isServer ? 0 : 0x80;
    const len = payload.length;
    let headerLen = 2;
    if (len >= 126 && len <= 65535) headerLen += 2;
    else if (len > 65535) headerLen += 8;
    const maskKey = this.isServer ? null : crypto.randomBytes(4);
    const frame = Buffer.allocUnsafe(headerLen + (maskKey ? 4 : 0) + len);
    frame[0] = 0x80 | (opcode & 0x0f);
    let offset = 2;
    if (len < 126) {
      frame[1] = maskBit | len;
    } else if (len <= 65535) {
      frame[1] = maskBit | 126;
      frame.writeUInt16BE(len, 2);
      offset = 4;
    } else {
      frame[1] = maskBit | 127;
      frame.writeBigUInt64BE(BigInt(len), 2);
      offset = 10;
    }
    if (maskKey) {
      maskKey.copy(frame, offset);
      offset += 4;
      for (let i = 0; i < len; i += 1) {
        frame[offset + i] = payload[i] ^ maskKey[i & 3];
      }
    } else {
      payload.copy(frame, offset);
    }
    this.socket.write(frame);
  }

  _onData(chunk) {
    if (this.readyState >= 3) {
      this._buffer = Buffer.alloc(0);
      this._partialFrame = null;
      return;
    }
    // 帧头已完整时按实际到达的大小增长，避免每个 TCP 块都复制整个前缀，
    // 也不因单独收到一个大帧头就预分配整个载荷。
    const part = this._partialFrame;
    if (part) {
      const take = Math.min(chunk.length, part.total - part.used);
      if (part.used + take > part.buf.length) {
        const capacity = Math.min(part.total, Math.max(part.used + take, part.buf.length * 2, 4096));
        const grown = Buffer.allocUnsafe(capacity);
        part.buf.copy(grown, 0, 0, part.used);
        part.buf = grown;
      }
      chunk.copy(part.buf, part.used, 0, take);
      part.used += take;
      if (part.used < part.total) return;
      this._partialFrame = null;
      this._buffer = part.buf;
      this._drainFrames();
      if (take === chunk.length || this.readyState >= 3) return;
      chunk = chunk.subarray(take);
    }
    this._buffer = this._buffer.length === 0 ? chunk : Buffer.concat([this._buffer, chunk]);
    this._drainFrames();
  }

  _drainFrames() {
    while (this.readyState < 3 && this._buffer.length >= 2) {
      const b0 = this._buffer[0];
      const b1 = this._buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this._buffer.length < 4) return;
        payloadLen = this._buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this._buffer.length < 10) return;
        const bigLen = this._buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(this.maxPayloadBytes)) {
          this.emit('error', new Error('OneBot WebSocket 单帧体积超过安全上限'));
          this.socket.destroy();
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > this.maxPayloadBytes) {
        this.emit('error', new Error('OneBot WebSocket 载荷超过上限'));
        this.socket.destroy();
        return;
      }

      const maskBytes = masked ? 4 : 0;
      const totalFrameLen = offset + maskBytes + payloadLen;
      if (this._buffer.length < totalFrameLen) {
        this._partialFrame = { buf: this._buffer, used: this._buffer.length, total: totalFrameLen };
        this._buffer = Buffer.alloc(0);
        return;
      }

      let payload = this._buffer.subarray(offset + maskBytes, totalFrameLen);
      if (masked) {
        const mask = this._buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i += 1) {
          unmasked[i] = payload[i] ^ mask[i & 3];
        }
        payload = unmasked;
      } else {
        payload = Buffer.from(payload);
      }
      this._buffer = this._buffer.subarray(totalFrameLen);

      if (opcode === 0x08) {
        // Close
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
        this._closeCode = code;
        this._closeReason = reason;
        if (!this._closeSent && !this.socket.destroyed) {
          this._closeSent = true;
          try { this._writeFrame(0x08, payload.subarray(0, Math.min(payload.length, 125))); } catch {}
        }
        this.readyState = 3;
        this._buffer = Buffer.alloc(0);
        this._fragments = [];
        this._fragmentOpcode = 0;
        this._fragmentBytes = 0;
        const destroyTimer = setTimeout(() => {
          try { this.socket.destroy(); } catch {}
        }, 1000);
        destroyTimer.unref?.();
        try { this.socket.end(); } catch {}
        this._emitCloseOnce({ code, reason });
        return;
      }

      if (this.readyState !== 1) {
        continue;
      }

      if (opcode === 0x09) {
        // Ping -> Pong
        if (!this._closeSent && !this.socket.destroyed) {
          try { this._writeFrame(0x0a, payload.subarray(0, Math.min(payload.length, 125))); } catch {}
        }
        this.emit('ping', payload);
        continue;
      }

      if (opcode === 0x0a) {
        this.emit('pong', payload);
        continue;
      }

      if (opcode === 0x00) {
        // Continuation
        if (this._fragmentOpcode === 0) continue;
        this._fragmentBytes += payload.length;
        if (this._fragmentBytes > this.maxPayloadBytes) {
          this.emit('error', new Error('OneBot WebSocket 分片累计体积超过上限'));
          this.socket.destroy();
          return;
        }
        this._fragments.push(payload);
        if (fin) {
          const full = Buffer.concat(this._fragments);
          const doneOp = this._fragmentOpcode;
          this._fragments = [];
          this._fragmentOpcode = 0;
          this._fragmentBytes = 0;
          this._emitPayload(doneOp, full);
        }
        continue;
      }

      if (opcode === 0x01 || opcode === 0x02) {
        if (fin) {
          this._emitPayload(opcode, payload);
        } else {
          this._fragmentOpcode = opcode;
          this._fragments = [payload];
          this._fragmentBytes = payload.length;
        }
      }
    }
  }

  _emitPayload(opcode, buf) {
    if (opcode === 0x01) {
      this.emit('message', buf.toString('utf8'));
    } else {
      this.emit('message', buf);
    }
  }
}
