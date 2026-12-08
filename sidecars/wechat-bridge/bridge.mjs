#!/usr/bin/env node
/**
 * AGY哈基米控制台 · 跨平台微信本地 OneBot v11 零依赖桥接服务 (sidecars/wechat-bridge/bridge.mjs)
 *
 * - 核心协议与反向 WebSocket：纯 Node.js 原生标准库实现，免 Python / 免 pip / 免外部依赖
 * - Windows 驱动：调用系统内置 PowerShell + .NET UIAutomationClient + 独立窗零焦点后台 PostMessage
 * - macOS 驱动：调用系统内置 osascript + Accessibility / System Events
 * - 严格只走操作系统公开辅助接口，不注入、不 Hook、不读进程内存、不解密本地库
 */

import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WIN_UIA_SCRIPT = path.join(__dirname, 'win-uia.ps1');
const MAC_AX_SCRIPT = path.join(__dirname, 'mac-ax.applescript');
const BRIDGE_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8'));
    if (pkg?.version) return String(pkg.version);
  } catch {}
  return '2.3.0';
})();
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const GROUP_ID_BASE = 700_000_001;
const FRIEND_ID_BASE = 800_000_001;
const CQ_RE = /\[CQ:([a-zA-Z0-9_]+)(?:,([^\]]*))?\]/g;

function execFileAsync(bin, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { windowsHide: true, maxBuffer: 4 * 1024 * 1024, ...options }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || err.message || err).trim();
        reject(new Error(msg));
        return;
      }
      resolve(String(stdout || ''));
    });
  });
}

function decodeCqText(s = '') {
  return String(s)
    .replaceAll('&amp;', '&')
    .replaceAll('&#91;', '[')
    .replaceAll('&#93;', ']')
    .replaceAll('&#44;', ',');
}

export function parseOneBotMessage(message, tempDir = os.tmpdir()) {
  const texts = [];
  const images = [];

  const materializeImage = (refRaw) => {
    const ref = String(refRaw || '').trim();
    if (!ref) return;
    if (ref.startsWith('base64://')) {
      const b64 = ref.slice('base64://'.length).trim();
      if (!b64) return;
      const buf = Buffer.from(b64, 'base64');
      if (!buf.length) return;
      let ext = '.png';
      if (buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) ext = '.jpg';
      else if (buf.subarray(0, 4).toString('ascii') === 'GIF8') ext = '.gif';
      else if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') ext = '.webp';
      fs.mkdirSync(tempDir, { recursive: true });
      const hash = crypto.createHash('md5').update(buf).digest('hex').slice(0, 12);
      const fp = path.join(tempDir, `wx_img_${hash}${ext}`);
      fs.writeFileSync(fp, buf);
      images.push(fp);
      return;
    }
    if (ref.startsWith('file://')) {
      try {
        const u = new URL(ref);
        let local = decodeURIComponent(u.pathname || '');
        if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(local)) local = local.slice(1);
        if (local && fs.existsSync(local) && fs.statSync(local).isFile()) {
          images.push(path.resolve(local));
        }
      } catch {}
      return;
    }
    try {
      if (fs.existsSync(ref) && fs.statSync(ref).isFile()) {
        images.push(path.resolve(ref));
      }
    } catch {}
  };

  if (Array.isArray(message)) {
    for (const seg of message) {
      if (!seg || typeof seg !== 'object') continue;
      const segType = String(seg.type || '').trim().toLowerCase();
      const data = seg.data && typeof seg.data === 'object' ? seg.data : {};
      if (segType === 'text') {
        const t = String(data.text || '');
        if (t) texts.push(t);
      } else if (segType === 'at') {
        const target = String(data.name || data.qq || '').trim();
        if (target === 'all') texts.push('@所有人 ');
        else if (target) texts.push(`@${target} `);
      } else if (segType === 'image' || segType === 'sticker') {
        materializeImage(data.file || data.url || '');
      } else if (segType === 'record') {
        const fallback = String(data.text || '').trim();
        if (fallback) texts.push(fallback);
      }
    }
    return { text: texts.join('').trim(), images };
  }

  const raw = String(message || '');
  let pos = 0;
  for (const m of raw.matchAll(CQ_RE)) {
    if (m.index > pos) texts.push(decodeCqText(raw.slice(pos, m.index)));
    const cqType = String(m[1] || '').toLowerCase();
    const paramsRaw = String(m[2] || '');
    const kv = {};
    for (const part of paramsRaw.split(',')) {
      const idx = part.indexOf('=');
      if (idx > 0) {
        kv[part.slice(0, idx).trim()] = decodeCqText(part.slice(idx + 1));
      }
    }
    if (cqType === 'image') {
      materializeImage(kv.file || kv.url || '');
    } else if (cqType === 'at') {
      const qq = kv.qq || '';
      if (qq === 'all') texts.push('@所有人 ');
      else if (qq) texts.push(`@${kv.name || qq} `);
    }
    pos = m.index + m[0].length;
  }
  if (pos < raw.length) texts.push(decodeCqText(raw.slice(pos)));
  return { text: texts.join('').trim(), images };
}

export class WeChatIdMap {
  constructor(stateFile) {
    this.path = path.resolve(stateFile);
    this.nextGroup = GROUP_ID_BASE;
    this.nextFriend = FRIEND_ID_BASE;
    this.byKey = new Map();
    this.byId = new Map();
    this._load();
  }

  _load() {
    if (!fs.existsSync(this.path)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.path, 'utf8'));
      if (!raw || typeof raw !== 'object') return;
      this.nextGroup = Math.max(GROUP_ID_BASE, Number(raw.nextGroupId) || GROUP_ID_BASE);
      this.nextFriend = Math.max(FRIEND_ID_BASE, Number(raw.nextFriendId) || FRIEND_ID_BASE);
      const entries = raw.entries && typeof raw.entries === 'object' ? raw.entries : {};
      for (const [k, item] of Object.entries(entries)) {
        if (!item || typeof item !== 'object') continue;
        const numId = Number(item.id);
        if (!Number.isSafeInteger(numId)) continue;
        const isGroup = Boolean(item.is_group);
        const rec = {
          id: numId,
          key: String(item.key || k),
          scopedKey: String(k),
          name: String(item.name || item.key || k),
          is_group: isGroup,
        };
        this.byKey.set(String(k), rec);
        this.byId.set(numId, rec);
        if (isGroup && numId >= this.nextGroup) this.nextGroup = numId + 1;
        if (!isGroup && numId >= this.nextFriend) this.nextFriend = numId + 1;
      }
    } catch {}
  }

  _save() {
    fs.mkdirSync(path.dirname(this.path), { recursive: true });
    const entries = {};
    for (const [k, v] of this.byKey.entries()) entries[k] = v;
    const payload = {
      nextGroupId: this.nextGroup,
      nextFriendId: this.nextFriend,
      entries,
    };
    const tmp = `${this.path}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, this.path);
  }

  toNumeric(wxKey, displayName = '', { isGroup = false } = {}) {
    const cleanKey = String(wxKey || '').trim();
    if (!cleanKey) throw new Error('wxKey 不能为空');
    const prefix = isGroup ? 'g:' : 'p:';
    const scopedKey = (cleanKey.startsWith('g:') || cleanKey.startsWith('p:')) ? cleanKey : `${prefix}${cleanKey}`;
    const cleanName = String(displayName || cleanKey).trim() || cleanKey;

    const existing = this.byKey.get(scopedKey);
    if (existing) {
      if (cleanName && existing.name !== cleanName) {
        existing.name = cleanName;
        this._save();
      }
      return existing.id;
    }

    const numId = isGroup ? this.nextGroup++ : this.nextFriend++;
    const rec = { id: numId, key: cleanKey, scopedKey, name: cleanName, is_group: Boolean(isGroup) };
    this.byKey.set(scopedKey, rec);
    this.byId.set(numId, rec);
    this._save();
    return numId;
  }

  fromNumeric(numId) {
    const n = Number(numId);
    if (!Number.isSafeInteger(n)) return null;
    const rec = this.byId.get(n);
    return rec ? { ...rec } : null;
  }

  listGroups() {
    const out = [];
    for (const rec of this.byKey.values()) {
      if (rec.is_group) {
        out.push({
          group_id: rec.id,
          group_name: rec.name || rec.key,
          member_count: 0,
          max_member_count: 500,
        });
      }
    }
    return out;
  }

  listFriends() {
    const out = [];
    for (const rec of this.byKey.values()) {
      if (!rec.is_group) {
        const name = rec.name || rec.key;
        out.push({ user_id: rec.id, nickname: name, remark: name });
      }
    }
    return out;
  }
}

class OneBotReverseWsClient {
  constructor(wsUrl, { authSecret = '', selfId = '990000001', heartbeatMs = 15000, onAction, onConnect, log } = {}) {
    this.wsUrl = String(wsUrl || '').trim();
    this._wsAuth = String(authSecret || '').trim();
    this.selfId = String(selfId || '990000001').trim() || '990000001';
    this.heartbeatMs = Math.max(3000, Number(heartbeatMs) || 15000);
    this.onAction = onAction;
    this.onConnect = onConnect;
    this.log = log || ((m) => console.log(m));

    this._stopped = false;
    this._sock = null;
    this._connected = false;
    this._hbTimer = null;
    this._reconnectTimer = null;
    this._backoffMs = 1000;
    this._rxBuf = Buffer.alloc(0);
    this._fragChunks = [];
  }

  get connected() {
    return this._connected && Boolean(this._sock) && !this._sock.destroyed;
  }

  start() {
    this._stopped = false;
    this._connect();
  }

  stop() {
    this._stopped = true;
    clearTimeout(this._reconnectTimer);
    clearInterval(this._hbTimer);
    this._connected = false;
    if (this._sock) {
      try { this._sock.destroy(); } catch {}
      this._sock = null;
    }
  }

  sendJson(obj) {
    if (!this.connected) return false;
    const payload = Buffer.from(JSON.stringify(obj), 'utf8');
    return this._sendFrame(0x1, payload);
  }

  _sendFrame(opcode, payload) {
    if (!this._sock || this._sock.destroyed) return false;
    const mask = crypto.randomBytes(4);
    const len = payload.length;
    let head;
    if (len < 126) {
      head = Buffer.alloc(2);
      head[0] = 0x80 | (opcode & 0x0f);
      head[1] = 0x80 | len;
    } else if (len < 65536) {
      head = Buffer.alloc(4);
      head[0] = 0x80 | (opcode & 0x0f);
      head[1] = 0x80 | 126;
      head.writeUInt16BE(len, 2);
    } else {
      head = Buffer.alloc(10);
      head[0] = 0x80 | (opcode & 0x0f);
      head[1] = 0x80 | 127;
      head.writeBigUInt64BE(BigInt(len), 2);
    }
    const masked = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i += 1) {
      masked[i] = payload[i] ^ mask[i & 3];
    }
    try {
      this._sock.write(Buffer.concat([head, mask, masked]));
      return true;
    } catch {
      return false;
    }
  }

  _scheduleReconnect() {
    if (this._stopped) return;
    clearTimeout(this._reconnectTimer);
    const wait = this._backoffMs;
    this._backoffMs = Math.min(15000, Math.round(this._backoffMs * 1.5));
    this._reconnectTimer = setTimeout(() => {
      if (!this._stopped) this._connect();
    }, wait);
  }

  _connect() {
    if (this._stopped) return;
    let parsed;
    try {
      parsed = new URL(this.wsUrl);
    } catch (err) {
      this.log(`[wechat-bridge] 无效 WS 地址: ${err.message}`);
      return;
    }
    const isTls = parsed.protocol === 'wss:';
    const host = parsed.hostname || '127.0.0.1';
    const port = Number(parsed.port) || (isTls ? 443 : 80);
    const reqPath = `${parsed.pathname || '/'}${parsed.search || ''}`;
    const wsKey = crypto.randomBytes(16).toString('base64');

    const sock = isTls
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });

    this._sock = sock;
    this._connected = false;
    this._rxBuf = Buffer.alloc(0);
    this._fragChunks = [];
    let handshaked = false;

    const cleanup = (reason) => {
      clearInterval(this._hbTimer);
      this._hbTimer = null;
      const wasConn = this._connected;
      this._connected = false;
      if (this._sock === sock) this._sock = null;
      try { sock.destroy(); } catch {}
      if (!this._stopped) {
        if (wasConn || reason) {
          this.log(`[wechat-bridge] 反向 WebSocket 断开，准备重连: ${reason || 'closed'}`);
        }
        this._scheduleReconnect();
      }
    };

    sock.on('connect', () => {
      const headers = [
        `GET ${reqPath} HTTP/1.1`,
        `Host: ${host}:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${wsKey}`,
        'Sec-WebSocket-Version: 13',
        `X-Self-ID: ${this.selfId}`,
        'X-Client-Role: Universal',
      ];
      if (this._wsAuth) headers.push(`Authorization: Bearer ${this._wsAuth}`);
      sock.write(`${headers.join('\r\n')}\r\n\r\n`);
    });

    sock.on('data', (chunk) => {
      this._rxBuf = Buffer.concat([this._rxBuf, chunk]);
      if (!handshaked) {
        const sep = this._rxBuf.indexOf('\r\n\r\n');
        if (sep === -1) {
          if (this._rxBuf.length > 32768) cleanup('handshake header too large');
          return;
        }
        const headText = this._rxBuf.subarray(0, sep).toString('latin1');
        this._rxBuf = this._rxBuf.subarray(sep + 4);
        const lines = headText.split('\r\n');
        if (!lines[0]?.includes(' 101 ')) {
          cleanup(`handshake rejected: ${lines[0] || 'unknown'}`);
          return;
        }
        const hdrs = {};
        for (const line of lines.slice(1)) {
          const i = line.indexOf(':');
          if (i > 0) hdrs[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
        }
        const expected = crypto.createHash('sha1').update(`${wsKey}${WS_GUID}`).digest('base64');
        if (hdrs['sec-websocket-accept'] !== expected) {
          cleanup('Sec-WebSocket-Accept mismatch');
          return;
        }
        handshaked = true;
        this._connected = true;
        this._backoffMs = 1000;
        this.log(`[wechat-bridge] 已连接 OneBot 反向 WebSocket: ${this.wsUrl}`);
        this.sendJson({
          time: Math.floor(Date.now() / 1000),
          self_id: /^\d+$/.test(this.selfId) ? Number(this.selfId) : 990000001,
          post_type: 'meta_event',
          meta_event_type: 'lifecycle',
          sub_type: 'connect',
        });
        this._hbTimer = setInterval(() => {
          this.sendJson({
            time: Math.floor(Date.now() / 1000),
            self_id: /^\d+$/.test(this.selfId) ? Number(this.selfId) : 990000001,
            post_type: 'meta_event',
            meta_event_type: 'heartbeat',
            status: { online: true, good: true },
            interval: this.heartbeatMs,
          });
        }, this.heartbeatMs);
        this.onConnect?.();
      }
      this._drainFrames(cleanup);
    });

    sock.on('error', (err) => cleanup(err?.message || 'socket error'));
    sock.on('close', () => cleanup('socket closed'));
  }

  _drainFrames(cleanup) {
    while (this._rxBuf.length >= 2) {
      const b1 = this._rxBuf[0];
      const b2 = this._rxBuf[1];
      const fin = Boolean(b1 & 0x80);
      const opcode = b1 & 0x0f;
      const masked = Boolean(b2 & 0x80);
      let len = b2 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this._rxBuf.length < 4) return;
        len = this._rxBuf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this._rxBuf.length < 10) return;
        len = Number(this._rxBuf.readBigUInt64BE(2));
        offset = 10;
      }
      const need = offset + (masked ? 4 : 0) + len;
      if (this._rxBuf.length < need) return;
      let payload = this._rxBuf.subarray(offset + (masked ? 4 : 0), need);
      if (masked) {
        const m = this._rxBuf.subarray(offset, offset + 4);
        const out = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i += 1) out[i] = payload[i] ^ m[i & 3];
        payload = out;
      }
      this._rxBuf = this._rxBuf.subarray(need);

      if (opcode === 0x8) {
        cleanup('remote closed');
        return;
      }
      if (opcode === 0x9) {
        this._sendFrame(0xA, payload);
        continue;
      }
      if (opcode === 0xA) continue;
      if (opcode === 0x1 || opcode === 0x0) {
        this._fragChunks.push(payload);
        if (fin) {
          const text = Buffer.concat(this._fragChunks).toString('utf8');
          this._fragChunks = [];
          void this._dispatchText(text);
        }
      }
    }
  }

  async _dispatchText(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object' || !msg.action) return;
    const echo = msg.echo;
    try {
      const data = this.onAction ? await this.onAction(msg) : {};
      this.sendJson({ status: 'ok', retcode: 0, data, echo });
    } catch (err) {
      this.sendJson({
        status: 'failed',
        retcode: 1400,
        data: null,
        message: err?.message ?? String(err),
        wording: err?.message ?? String(err),
        echo,
      });
    }
  }
}

export async function checkNativeEnvironment(mode = 'auto') {
  const effective = mode === 'auto'
    ? (process.platform === 'win32' ? 'win' : (process.platform === 'darwin' ? 'mac' : 'unsupported'))
    : mode;

  if (effective === 'win' && process.platform === 'win32') {
    try {
      const out = await execFileAsync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', WIN_UIA_SCRIPT, '-Action', 'check',
      ], { timeout: 15000 });
      const parsed = JSON.parse(out.trim());
      return { nodeVersion: process.versions.node, mode: 'win', ...parsed };
    } catch (err) {
      return {
        ok: true,
        platform: process.platform,
        nodeVersion: process.versions.node,
        mode: 'win',
        nativeEngine: 'dotnet-uia',
        nativeReady: false,
        wechatRunning: false,
        wechatProcess: '',
        error: err?.message ?? String(err),
      };
    }
  }

  if (effective === 'mac' && process.platform === 'darwin') {
    try {
      const out = await execFileAsync('osascript', [MAC_AX_SCRIPT, 'check'], { timeout: 5000 });
      const parsed = JSON.parse(out.trim());
      return { nodeVersion: process.versions.node, mode: 'mac', ...parsed };
    } catch (err) {
      return {
        ok: true,
        platform: process.platform,
        nodeVersion: process.versions.node,
        mode: 'mac',
        nativeEngine: 'macos-ax',
        nativeReady: false,
        wechatRunning: false,
        wechatProcess: 'WeChat.app',
        error: err?.message ?? String(err),
      };
    }
  }

  return {
    ok: true,
    platform: process.platform,
    nodeVersion: process.versions.node,
    mode: effective,
    nativeEngine: effective === 'mock' ? 'mock' : 'none',
    nativeReady: effective === 'mock',
    wechatRunning: false,
    wechatProcess: '',
    note: '微信桌面本地桥仅支持 Windows (.NET UIA) 与 macOS (Accessibility)',
  };
}

class WinUiaDriver {
  constructor({ selfName = '我', watchCsv = '' } = {}) {
    this.selfName = selfName;
    this.watchCsv = watchCsv;
    this.primed = false;
    this.seenHashes = new Set();
    this.seenQueue = [];
    this.lastSessionRaw = new Map();
    this.recentSent = [];
    this.busy = false;
  }

  seedKnownChats() { return []; }

  _remember(fp) {
    if (this.seenHashes.has(fp)) return false;
    if (this.seenQueue.length >= 800) {
      const oldest = this.seenQueue.shift();
      this.seenHashes.delete(oldest);
    }
    this.seenQueue.push(fp);
    this.seenHashes.add(fp);
    return true;
  }

  _isSelfSent(chatName, txt) {
    const now = Date.now();
    const clean = String(txt || '').trim();
    if (!clean) return false;
    this.recentSent = this.recentSent.filter((x) => now - x.ts <= 15000);
    return this.recentSent.some((x) => x.chatName === chatName && x.text === clean);
  }

  async pollIncoming() {
    if (this.busy) return [];
    this.busy = true;
    try {
      const args = [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', WIN_UIA_SCRIPT, '-Action', 'poll',
      ];
      if (this.watchCsv) args.push('-WatchCsv', this.watchCsv);
      const rawOut = await execFileAsync('powershell.exe', args, { timeout: 6000 });
      const parsed = JSON.parse(rawOut.trim() || '[]');
      const rows = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === 'object' ? [parsed] : []);
      if (rows.length === 0) return [];

      const incoming = [];
      for (const item of rows) {
        if (!item || !item.chatName || !item.text) continue;
        if (item.source === 'session') {
          const prev = this.lastSessionRaw.get(item.chatName);
          this.lastSessionRaw.set(item.chatName, item.rawSummary || item.text);
          if (!this.primed || prev === undefined || prev === (item.rawSummary || item.text)) continue;
        }
        if (item.senderName === this.selfName || this._isSelfSent(item.chatName, item.text)) continue;
        const fp = crypto.createHash('sha1').update(`${item.source}:${item.chatName}:${item.senderName}:${item.text}`).digest('hex');
        if (!this.primed) {
          this._remember(fp);
          continue;
        }
        if (this._remember(fp)) {
          incoming.push({
            chatKey: item.chatKey || item.chatName,
            chatName: item.chatName,
            isGroup: Boolean(item.isGroup),
            senderId: item.senderName,
            senderName: item.senderName,
            text: item.text,
            ts: Math.floor(Date.now() / 1000),
          });
        }
      }
      if (!this.primed) {
        this.primed = true;
        return [];
      }
      return incoming;
    } catch {
      return [];
    } finally {
      this.busy = false;
    }
  }

  async sendMessage(chatName, text, images = []) {
    if (text) this.recentSent.push({ ts: Date.now(), chatName, text: String(text).trim() });
    const args = [
      '-STA', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', WIN_UIA_SCRIPT, '-Action', 'send',
      '-ChatName', chatName,
    ];
    if (text) args.push('-TextBase64', Buffer.from(String(text), 'utf8').toString('base64'));
    if (images.length > 0) args.push('-ImagesJsonBase64', Buffer.from(JSON.stringify(images), 'utf8').toString('base64'));
    const out = await execFileAsync('powershell.exe', args, { timeout: 12000 });
    const res = JSON.parse(out.trim() || '{}');
    if (!res.ok) throw new Error(res.error || `微信发送失败: ${chatName}`);
    return { message_id: Date.now(), channel: res.channel || 'uia' };
  }
}

class MacAxDriver {
  constructor({ selfName = '我' } = {}) {
    this.selfName = selfName;
    this.primed = false;
    this.seenHashes = new Set();
    this.recentSent = [];
    this.busy = false;
  }

  seedKnownChats() { return []; }

  async pollIncoming() {
    if (this.busy) return [];
    this.busy = true;
    try {
      const rawOut = await execFileAsync('osascript', [MAC_AX_SCRIPT, 'poll'], { timeout: 5000 });
      const data = JSON.parse(rawOut.trim() || '[]');
      if (!data || !data.window || !Array.isArray(data.items)) return [];
      const incoming = [];
      for (const txt of data.items.slice(-5)) {
        const clean = String(txt || '').trim();
        if (!clean) continue;
        if (this.recentSent.some((x) => Date.now() - x.ts <= 15000 && x.text === clean)) continue;
        const fp = crypto.createHash('sha1').update(`${data.window}:${clean}`).digest('hex');
        if (!this.primed) {
          this.seenHashes.add(fp);
          continue;
        }
        if (!this.seenHashes.has(fp)) {
          this.seenHashes.add(fp);
          incoming.push({
            chatKey: data.window,
            chatName: data.window,
            isGroup: false,
            senderId: data.window,
            senderName: data.window,
            text: clean,
            ts: Math.floor(Date.now() / 1000),
          });
        }
      }
      if (!this.primed) {
        this.primed = true;
        return [];
      }
      return incoming;
    } catch {
      return [];
    } finally {
      this.busy = false;
    }
  }

  async sendMessage(chatName, text) {
    if (!text) return { message_id: Date.now() };
    this.recentSent.push({ ts: Date.now(), text: String(text).trim() });
    await execFileAsync('osascript', [MAC_AX_SCRIPT, 'send', chatName, String(text)], { timeout: 10000 });
    return { message_id: Date.now(), channel: 'macos-ax' };
  }
}

class MockWeChatDriver {
  constructor() {
    this.queue = [{
      chatKey: 'wx_group_demo',
      chatName: '测试微信群',
      isGroup: true,
      senderId: 'wxid_alice',
      senderName: 'Alice',
      text: '哈基米在微信吗',
      ts: Math.floor(Date.now() / 1000),
    }];
    this.seq = 10000;
  }

  seedKnownChats() {
    return [
      ['wx_group_demo', '测试微信群', true],
      ['wxid_alice', 'Alice', false],
    ];
  }

  async pollIncoming() {
    const out = this.queue.splice(0, this.queue.length);
    return out;
  }

  async sendMessage(chatName, text, images = [], { isGroup = false } = {}) {
    this.seq += 1;
    const rec = { message_id: this.seq, chatName, text, images, isGroup, ts: Math.floor(Date.now() / 1000) };
    console.log(JSON.stringify({ mock_sent: rec }));
    return { message_id: this.seq };
  }
}

class WeChatOneBotBridge {
  constructor({ wsUrl, authSecret = '', stateDir, driver, selfId = '990000001', selfName = '微信哈基米', pollMs = 800 }) {
    this.stateDir = path.resolve(stateDir);
    fs.mkdirSync(this.stateDir, { recursive: true });
    this.tempDir = path.join(os.tmpdir(), 'hakimi-wechat-bridge');
    this.idMap = new WeChatIdMap(path.join(this.stateDir, 'wechat-id-map.json'));
    this.driver = driver;
    this.selfId = String(selfId || '990000001').trim() || '990000001';
    this.selfName = String(selfName || '微信哈基米').trim() || '微信哈基米';
    this.pollMs = Math.max(250, Number(pollMs) || 800);
    this.msgSeq = 1000;
    this._pollTimer = null;

    for (const [k, name, isGroup] of (this.driver.seedKnownChats?.() || [])) {
      this.idMap.toNumeric(k, name, { isGroup });
    }

    this.ws = new OneBotReverseWsClient(wsUrl, {
      authSecret,
      selfId: this.selfId,
      onAction: (req) => this.handleAction(req),
      onConnect: () => { void this.flushOnce(); },
    });
  }

  async handleAction(req) {
    const action = String(req.action || '').trim();
    const params = req.params && typeof req.params === 'object' ? req.params : {};

    if (action === 'get_login_info') {
      return {
        user_id: /^\d+$/.test(this.selfId) ? Number(this.selfId) : 990000001,
        nickname: this.selfName,
      };
    }
    if (action === 'get_status') return { online: true, good: true };
    if (action === 'get_version_info') {
      return { app_name: 'hakimi-wechat-bridge', app_version: BRIDGE_VERSION, protocol_version: 'v11' };
    }
    if (action === 'get_group_list') return this.idMap.listGroups();
    if (action === 'get_friend_list') return this.idMap.listFriends();
    if (action === 'get_group_info') {
      const rec = this.idMap.fromNumeric(params.group_id);
      return {
        group_id: Number(params.group_id) || 0,
        group_name: String(rec?.name || params.group_id || ''),
        member_count: 0,
        max_member_count: 500,
      };
    }
    if (action === 'get_stranger_info') {
      const rec = this.idMap.fromNumeric(params.user_id);
      return {
        user_id: Number(params.user_id) || 0,
        nickname: String(rec?.name || params.user_id || ''),
      };
    }
    if (action === 'get_group_member_list') return [];

    if (action === 'send_group_msg' || action === 'send_private_msg' || action === 'send_msg') {
      const msgType = String(params.message_type || '').toLowerCase();
      const isGroup = action === 'send_group_msg' || (action === 'send_msg' && (msgType === 'group' || Boolean(params.group_id)));
      const targetId = isGroup ? params.group_id : params.user_id;
      const rec = this.idMap.fromNumeric(targetId);
      if (!rec) {
        throw new Error(`未找到数字 ID ${targetId} 对应的微信会话（需先收到该会话消息建立映射）`);
      }
      const { text, images } = parseOneBotMessage(params.message, this.tempDir);
      if (!text && !images.length) return { message_id: ++this.msgSeq };
      const res = await this.driver.sendMessage(rec.name || rec.key, text, images, { isGroup });
      return { message_id: Number(res?.message_id) || (++this.msgSeq) };
    }

    throw new Error(`微信本地桥暂不支持 OneBot 动作: ${action}`);
  }

  async flushOnce() {
    if (!this.ws.connected) return;
    let list = [];
    try {
      list = await this.driver.pollIncoming();
    } catch {
      return;
    }
    const selfNum = /^\d+$/.test(this.selfId) ? Number(this.selfId) : 990000001;
    for (const m of list) {
      const chatNum = this.idMap.toNumeric(m.chatKey, m.chatName, { isGroup: m.isGroup });
      const senderNum = this.idMap.toNumeric(m.senderId || m.senderName, m.senderName, { isGroup: false });
      const payload = {
        time: Number(m.ts) || Math.floor(Date.now() / 1000),
        self_id: selfNum,
        post_type: 'message',
        message_type: m.isGroup ? 'group' : 'private',
        sub_type: m.isGroup ? 'normal' : 'friend',
        message_id: ++this.msgSeq,
        user_id: senderNum,
        message: [{ type: 'text', data: { text: m.text } }],
        raw_message: m.text,
        font: 0,
        sender: {
          user_id: senderNum,
          nickname: m.senderName,
          card: m.isGroup ? m.senderName : '',
        },
        ...(m.isGroup ? { group_id: chatNum, group_name: m.chatName } : {}),
      };
      this.ws.sendJson(payload);
    }
  }

  start() {
    this.ws.start();
    this._pollTimer = setInterval(() => { void this.flushOnce(); }, this.pollMs);
  }

  stop() {
    clearInterval(this._pollTimer);
    this._pollTimer = null;
    this.ws.stop();
  }
}

function parseCliArgs(argv) {
  const envVal = (k) => String(process.env[k] || '');
  const out = {
    wsUrl: envVal('ONEBOT_WS_URL') || 'ws://127.0.0.1:3120/onebot/v11/ws',
    wsCred: envVal('ONEBOT_ACCESS_TOKEN'),
    configFile: '',
    stateDir: path.join(os.homedir(), '.gemini', 'hakimi-wechat-bridge'),
    mode: 'auto',
    pollMs: 800,
    selfId: '990000001',
    selfName: '微信哈基米',
    watch: '',
    checkEnv: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check-env') out.checkEnv = true;
    else if (a === '--ws-url') out.wsUrl = argv[++i] || out.wsUrl;
    else if (a === '--token') out.wsCred = argv[++i] || '';
    else if (a === '--config-file') out.configFile = argv[++i] || '';
    else if (a === '--state-dir') out.stateDir = argv[++i] || out.stateDir;
    else if (a === '--mode') out.mode = argv[++i] || 'auto';
    else if (a === '--poll-ms') out.pollMs = Number(argv[++i]) || 800;
    else if (a === '--self-id') out.selfId = argv[++i] || '990000001';
    else if (a === '--self-name') out.selfName = argv[++i] || '微信哈基米';
    else if (a === '--watch') out.watch = argv[++i] || '';
  }
  return out;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.checkEnv) {
    const envObj = await checkNativeEnvironment(args.mode);
    console.log(JSON.stringify(envObj));
    return;
  }

  let secretVal = String(args.wsCred || '').trim();
  if (!secretVal && args.configFile) {
    try {
      const parsed = JSON.parse(fs.readFileSync(args.configFile, 'utf8'));
      const ob = parsed?.onebot;
      if (ob && typeof ob === 'object') {
        secretVal = String(ob.accessToken || ob.token || '').trim();
      }
    } catch {}
  }

  const effectiveMode = args.mode === 'auto'
    ? (process.platform === 'win32' ? 'win' : (process.platform === 'darwin' ? 'mac' : 'unsupported'))
    : args.mode;

  let driver;
  if (effectiveMode === 'mock') {
    driver = new MockWeChatDriver();
  } else if (effectiveMode === 'win') {
    if (process.platform !== 'win32') {
      console.error('[wechat-bridge] win 模式仅支持 Windows 平台');
      process.exit(1);
    }
    driver = new WinUiaDriver({ selfName: args.selfName, watchCsv: args.watch });
  } else if (effectiveMode === 'mac') {
    if (process.platform !== 'darwin') {
      console.error('[wechat-bridge] mac 模式仅支持 macOS 平台');
      process.exit(1);
    }
    driver = new MacAxDriver({ selfName: args.selfName });
  } else {
    console.error(`[wechat-bridge] 当前系统 (${process.platform}) 不支持微信桌面桥接（仅支持 Windows 与 macOS）`);
    process.exit(1);
  }

  const bridge = new WeChatOneBotBridge({
    wsUrl: args.wsUrl,
    authSecret: secretVal,
    stateDir: args.stateDir,
    driver,
    selfId: args.selfId,
    selfName: args.selfName,
    pollMs: args.pollMs,
  });

  bridge.start();
  const shutdown = () => {
    bridge.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
