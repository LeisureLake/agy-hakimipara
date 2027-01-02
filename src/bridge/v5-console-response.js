import { fallbackChannel } from '../runtime-error-telemetry.js';
import { isAllowedDockerBridgeHostHeader, isWhaleProtocolPath } from '../whale-wechat-adapter.js';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
export function boundPortOf(server) {
  const addr = server?.address();
  return addr && typeof addr !== 'string' ? addr.port : undefined;
}
const STATIC_ASSET_GZIP_CACHE = new Map();
const MAX_STATIC_GZIP_ENTRIES = 64;
const STATIC_ASSET_STAT_TTL_MS = 1500;
const CONSOLE_INDEX_PAYLOAD_CACHE = new Map();
const MAX_CONSOLE_INDEX_CACHE_ENTRIES = 8;
export function getCachedConsoleIndexPayload(htmlString, cacheKey = '') {
  const htmlStr = String(htmlString ?? '');
  const contentHash = crypto.createHash('sha1').update(htmlStr, 'utf8').digest('hex').slice(0, 16);
  const fullKey = `${cacheKey}|${contentHash}`;
  const hit = CONSOLE_INDEX_PAYLOAD_CACHE.get(fullKey);
  if (hit) return hit;
  const raw = Buffer.from(htmlStr, 'utf8');
  const gz = raw.length >= 1024 ? zlib.gzipSync(raw, { level: 6 }) : null;
  let br = null;
  if (raw.length >= 1024 && typeof zlib.brotliCompressSync === 'function') {
    try {
      br = zlib.brotliCompressSync(raw, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
      });
    } catch (cause) {
      fallbackChannel.publish('bridge.console-server-runtime:fallback:getCachedConsoleIndexPayload.brotliCompressSync', cause);
    }
  }
  const entry = {
    etag: `W/"${contentHash}"`,
    hash: contentHash,
    raw,
    gz,
    br,
  };
  if (CONSOLE_INDEX_PAYLOAD_CACHE.size >= MAX_CONSOLE_INDEX_CACHE_ENTRIES) {
    const oldest = CONSOLE_INDEX_PAYLOAD_CACHE.keys().next().value;
    if (oldest !== undefined) CONSOLE_INDEX_PAYLOAD_CACHE.delete(oldest);
  }
  CONSOLE_INDEX_PAYLOAD_CACHE.set(fullKey, entry);
  return entry;
}
export function ifNoneMatchHit(ifNoneMatchHeader, entry) {
  if (!ifNoneMatchHeader || !entry?.hash) return false;
  const raw = String(ifNoneMatchHeader).trim();
  if (!raw) return false;
  if (raw === '*') return true;
  return raw.split(',').some((part) => {
    const clean = part.trim().replace(/^W\//i, '').replace(/^"|"$/g, '');
    return clean === entry.hash;
  });
}
export function selectPrecompressedConsolePayload(req, entry) {
  const acceptEnc = String(req?.headers?.['accept-encoding'] || '');
  if (entry?.br && /\bbr\b/i.test(acceptEnc) && !/\bbr\s*;\s*q=0(?:\.0+)?\b/i.test(acceptEnc)) {
    return { body: entry.br, encoding: 'br' };
  }
  if (entry?.gz && /\bgzip\b/i.test(acceptEnc) && !/\bgzip\s*;\s*q=0(?:\.0+)?\b/i.test(acceptEnc)) {
    return { body: entry.gz, encoding: 'gzip' };
  }
  return { body: entry.raw, encoding: '' };
}
export function negotiateGzipPayload(req, rawPayload, minBytes = 1024) {
  const buf = Buffer.isBuffer(rawPayload) ? rawPayload : Buffer.from(String(rawPayload ?? ''), 'utf8');
  const acceptEnc = String(req?.headers?.['accept-encoding'] || '');
  if (buf.length < minBytes || !/\bgzip\b/i.test(acceptEnc)) {
    return { body: buf, gzipped: false };
  }
  return { body: zlib.gzipSync(buf, { level: 1 }), gzipped: true };
}
export function negotiateGzipPayloadAsync(req, rawPayload, minBytes = 1024) {
  const buf = Buffer.isBuffer(rawPayload) ? rawPayload : Buffer.from(String(rawPayload ?? ''), 'utf8');
  const acceptEnc = String(req?.headers?.['accept-encoding'] || '');
  if (buf.length < minBytes || !/\bgzip\b/i.test(acceptEnc)) {
    return Promise.resolve({ body: buf, gzipped: false });
  }
  return new Promise((resolve) => {
    zlib.gzip(buf, { level: 1 }, (err, compressed) => {
      if (err || !compressed) resolve({ body: buf, gzipped: false });
      else resolve({ body: compressed, gzipped: true });
    });
  });
}
export function readStaticAssetWithGzipCache(absPath, { nowMs = Date.now(), statTtlMs = STATIC_ASSET_STAT_TTL_MS } = {}) {
  const cached = STATIC_ASSET_GZIP_CACHE.get(absPath);
  if (cached && statTtlMs > 0 && nowMs - cached.checkedAt < statTtlMs) {
    return cached;
  }
  const st = fs.statSync(absPath);
  const sig = st.mtimeMs + ':' + st.size;
  if (cached && cached.sig === sig) {
    cached.checkedAt = nowMs;
    return cached;
  }
  const raw = fs.readFileSync(absPath);
  const gz = raw.length >= 1024 ? zlib.gzipSync(raw, { level: 6 }) : null;
  return rememberAsset(absPath, { sig, raw, gz, checkedAt: nowMs });
}
function rememberAsset(absPath, entry) {
  if (STATIC_ASSET_GZIP_CACHE.size >= MAX_STATIC_GZIP_ENTRIES) {
    const oldest = STATIC_ASSET_GZIP_CACHE.keys().next().value;
    if (oldest) STATIC_ASSET_GZIP_CACHE.delete(oldest);
  }
  STATIC_ASSET_GZIP_CACHE.set(absPath, entry);
  return entry;
}
const compressAsset = promisify(zlib.gzip);
const pendingAssets = new Map();
// Keep the synchronous public API for local callers. HTTP requests coalesce
// cold reads and compression, and failed requests never poison the cache.
async function readHttpAsset(absPath) {
  const now = Date.now();
  const cached = STATIC_ASSET_GZIP_CACHE.get(absPath);
  if (cached && now - cached.checkedAt < STATIC_ASSET_STAT_TTL_MS) return cached;
  const pending = pendingAssets.get(absPath);
  if (pending) return pending;
  const load = async () => {
    const st = await fs.promises.stat(absPath);
    const sig = st.mtimeMs + ':' + st.size;
    if (cached?.sig === sig) {
      cached.checkedAt = now;
      return cached;
    }
    const raw = await fs.promises.readFile(absPath);
    const gz = raw.length >= 1024 ? await compressAsset(raw, { level: 6 }) : null;
    const entry = { sig, raw, gz, checkedAt: now };
    if (STATIC_ASSET_GZIP_CACHE.get(absPath) === cached) rememberAsset(absPath, entry);
    return entry;
  };
  const job = load();
  pendingAssets.set(absPath, job);
  try {
    return await job;
  } finally {
    pendingAssets.delete(absPath);
  }
}
function createConsoleBodyReader(req, res, url, markConnectionClose) {
  return (opts = undefined) =>
    new Promise((resolve, reject) => {
      const customLimit = typeof opts === 'number' ? opts : opts?.maxBytes;
      const MAX_BODY_BYTES =
        customLimit !== undefined && Number.isFinite(customLimit) && customLimit > 0
          ? customLimit
          : url.pathname === '/api/ui-prefs/bg'
            ? 14_000_000
            : 1_000_000;
      const maxLabel = MAX_BODY_BYTES >= 10_000_000 ? `${Math.round(MAX_BODY_BYTES / 1_000_000)}MB` : '1MB';
      const chunks = [];
      let total = 0;
      let settled = false;
      let bodyTimer = null;
      const fail = (status, message) => {
        if (settled) return;
        settled = true;
        if (bodyTimer) clearTimeout(bodyTimer);
        const err = new Error(message);
        err.statusCode = status;
        reject(err);
      };
      const done = (val) => {
        if (settled) return;
        settled = true;
        if (bodyTimer) clearTimeout(bodyTimer);
        resolve(val);
      };
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
        try {
          if (typeof markConnectionClose === 'function') markConnectionClose(res);
          else res.setHeader('Connection', 'close');
        } catch (cause) {
          fallbackChannel.publish('bridge.console-server-runtime:fallback:readBody.markConnectionClose', cause);
        }
        try {
          req.destroy?.();
        } catch (cause) {
          fallbackChannel.publish('bridge.console-server-runtime:cleanup:readBody.destroy', cause);
        }
        fail(413, `请求体过大（超过 ${maxLabel}）`);
        return;
      }
      bodyTimer = setTimeout(() => fail(400, '请求体读取超时'), 30000);
      req.on('data', (c) => {
        if (settled) return;
        const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
        total += buf.length;
        if (total > MAX_BODY_BYTES) {
          try {
            if (typeof markConnectionClose === 'function') markConnectionClose(res);
            else res.setHeader('Connection', 'close');
          } catch (cause) {
            fallbackChannel.publish('bridge.console-server-runtime:fallback:readBody.markConnectionClose', cause);
          }
          try {
            req.pause();
          } catch (cause) {
            fallbackChannel.publish('bridge.console-server-runtime:fallback:readBody.pause', cause);
          }
          try {
            req.destroy?.();
          } catch (cause) {
            fallbackChannel.publish('bridge.console-server-runtime:cleanup:readBody.destroy', cause);
          }
          fail(413, `请求体过大（超过 ${maxLabel}）`);
          return;
        }
        chunks.push(buf);
      });
      req.on('end', () => {
        if (settled) return;
        const data = Buffer.concat(chunks).toString('utf8');
        if (!data.trim()) {
          done({});
          return;
        }
        let parsed;
        try {
          parsed = JSON.parse(data);
        } catch {
          fail(400, '请求体必须是合法 JSON');
          return;
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          fail(400, '请求体必须是 JSON 对象');
          return;
        }
        done(parsed);
      });
      req.on('error', () => fail(400, '请求体读取失败'));
      req.on('aborted', () => fail(400, '请求体读取中断'));
    });
}
function openResponse(input, ports) {
  const { req, res } = input;
  const { port, guardResponseAlive, log, maskTtsConfig, markConnectionClose } = ports;
  let url;
  try {
    url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
  } catch {
    res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', Connection: 'close' });
    res.end(JSON.stringify({ ok: false, error: '无效的请求地址' }));
    return;
  }
  const isSidecarReq = Boolean(req.__isSidecarPort);
  const remoteAddr = String(req.socket?.remoteAddress || '')
    .trim()
    .toLowerCase();
  const isLoopback = isSidecarReq || remoteAddr === '127.0.0.1' || remoteAddr === '::1' || remoteAddr === '::ffff:127.0.0.1';
  const SECURITY_HEADERS = isSidecarReq
    ? {
        'cache-control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'self' data: blob:; img-src 'self' data: blob: https: http:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'self' plugin: vscode-webview: file: http://127.0.0.1:* http://localhost:*;",
      }
    : {
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy':
          "default-src 'self' data: blob:; img-src 'self' data: blob: https: http:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'",
        'cache-control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      };
  const sendJson = (obj, status = 200, { safeError = false } = {}) => {
    if (typeof guardResponseAlive === 'function') {
      if (!guardResponseAlive(res)) return;
    } else if (res.headersSent || res.writableEnded || res.destroyed) {
      return;
    }
    if (status >= 500 && obj?.ok === false && !safeError) {
      log(`控制台请求失败 ${req.method} ${url.pathname}:`, obj.error);
      obj = {
        ok: false,
        error: '操作失败，请查看本机 state/bridge.log 排查。',
        ...(obj.status ? { status: obj.status } : {}),
      };
    }
    const redactTtsSecrets = (k, v) =>
      k === 'tts' &&
      v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      typeof maskTtsConfig === 'function' &&
      ('fishApiKey' in v ||
        'dashscopeApiKey' in v ||
        'doubaoApiKey' in v ||
        'geminiApiKey' in v ||
        'googlecloudApiKey' in v ||
        'breezeApiKey' in v ||
        'openaiApiKey' in v)
        ? maskTtsConfig(v)
        : v;
    const jsonText = JSON.stringify(obj, redactTtsSecrets, 2);
    if (Buffer.byteLength(jsonText, 'utf8') >= 16384 && /\bgzip\b/i.test(String(req?.headers?.['accept-encoding'] || ''))) {
      void negotiateGzipPayloadAsync(req, jsonText, 1536).then(({ body: outBuf, gzipped }) => {
        if (res.headersSent || res.writableEnded || res.destroyed) return;
        res.writeHead(status, {
          'content-type': 'application/json; charset=utf-8',
          vary: 'Accept-Encoding',
          ...(gzipped ? { 'content-encoding': 'gzip' } : {}),
          ...SECURITY_HEADERS,
        });
        res.end(outBuf);
      });
      return;
    }
    const { body: outBuf, gzipped } = negotiateGzipPayload(req, jsonText, 1536);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      vary: 'Accept-Encoding',
      ...(gzipped ? { 'content-encoding': 'gzip' } : {}),
      ...SECURITY_HEADERS,
    });
    res.end(outBuf);
  };
  const readBody = createConsoleBodyReader(req, res, url, markConnectionClose);
  return { ...ports, req, res, url, isSidecarReq, SECURITY_HEADERS, sendJson, readBody, isLoopback };
}
function matchesLoopbackHost(host, port) {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;
}
export function openRequest(input, server, ports) {
  const result = openResponse(input, ports);
  if (!result) return;
  const { req, port, isSidecarReq, whaleWechatAdapter, url, getCfg, sendJson, res, SECURITY_HEADERS } = result;
  const hostHeader = String(req.headers.host ?? '').trim();
  const boundBridgePort = boundPortOf(server) ?? port;
  const boundPort = isSidecarReq ? (req.socket?.localPort ?? boundBridgePort) : boundBridgePort;
  const normalizedHost = hostHeader.toLowerCase();
  const isWhaleReq = Boolean(whaleWechatAdapter && isWhaleProtocolPath(url.pathname));
  const hostAllowed =
    matchesLoopbackHost(normalizedHost, boundPort) ||
    (isSidecarReq && /^agy-hakimipara--cat_studio(?:-\d+)?$/i.test(hostHeader)) ||
    (isWhaleReq && getCfg()?.wechat?.whaleWebhook?.allowDockerHost !== false && isAllowedDockerBridgeHostHeader(hostHeader, boundPort));
  if (!hostAllowed) {
    sendJson({ ok: false, error: `Host 头不被允许（${hostHeader || '缺失'}）：控制台只接受本机回环访问` }, 403);
    return;
  }
  const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  const isWallpaperWebSiteReq =
    (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') &&
    /^\/api\/ui-prefs\/wallpaper\/web-site\/[0-9a-f]{48}(?:\/|$)/i.test(url.pathname);
  const isTrustedPluginOrigin = /^(?:plugin:\/\/agy-hakimipara(?:--|$|[/:])|vscode-webview:\/\/[a-z0-9._-]+$)/i.test(reqOrigin);
  const isSelfLocalOrigin = (() => {
    if (!reqOrigin || reqOrigin === 'null') return false;
    try {
      const u = new URL(reqOrigin);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      const h = u.hostname.toLowerCase();
      if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(h)) return false;
      const op = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
      return op === Number(boundPort) || op === Number(boundBridgePort);
    } catch {
      return false;
    }
  })();
  if (reqOrigin && !isTrustedPluginOrigin && !isSelfLocalOrigin && !(isWallpaperWebSiteReq && reqOrigin === 'null')) {
    sendJson({ ok: false, error: 'Origin 不被允许：拒绝跨域访问本机控制台' }, 403);
    return;
  }
  if (req.method === 'OPTIONS') {
    if (isWallpaperWebSiteReq) {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, HEAD, OPTIONS',
        'access-control-allow-headers': 'Range, Content-Type',
        'x-content-type-options': 'nosniff',
      });
      res.end();
      return;
    }
    if (isSidecarReq || isTrustedPluginOrigin || isSelfLocalOrigin) {
      const optHeaders = {
        ...(reqOrigin ? { 'access-control-allow-origin': reqOrigin, vary: 'Origin' } : {}),
        'access-control-allow-methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
        'access-control-allow-headers': 'Content-Type, X-Sidecar-Token, X-Console-Token, Cache-Control',
        ...(isTrustedPluginOrigin ? { 'access-control-allow-private-network': 'true' } : {}),
        ...SECURITY_HEADERS,
      };
      res.writeHead(204, optHeaders);
      res.end();
      return;
    }
  }
  if (reqOrigin && (isTrustedPluginOrigin || (isSidecarReq && isSelfLocalOrigin))) {
    res.setHeader('access-control-allow-origin', reqOrigin);
    res.setHeader('vary', 'Origin');
    if (isTrustedPluginOrigin) res.setHeader('access-control-allow-private-network', 'true');
  }
  return { ...result, isWallpaperWebSiteReq, isTrustedPluginOrigin, boundPort, boundBridgePort, isWhaleReq };
}
async function serveDeveloperGuide({ res, SECURITY_HEADERS, CODE_ROOT }) {
  try {
    const asset = await readHttpAsset(path.join(CODE_ROOT, 'public', 'views', 'hakimipara-ai.md'));
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'content-type': 'text/markdown; charset=utf-8',
      'content-disposition': 'attachment; filename="HakimiPara-AI.md"',
      'cache-control': 'no-cache',
    });
    res.end(asset.raw);
  } catch {
    res.writeHead(404, SECURITY_HEADERS);
    res.end();
  }
  return true;
}
export async function serveStatic(input) {
  if (input.req.method === 'GET' && input.url.pathname === '/views/hakimipara-ai.md') return serveDeveloperGuide(input);
  return serveConsoleFiles(input);
}
async function serveConsoleFiles({ req, url, isSidecarReq, res, SECURITY_HEADERS, CODE_ROOT }) {
  if (req.method === 'GET' && url.pathname === '/preload.js' && isSidecarReq) {
    const preloadShim = `(function(){var p=new URLSearchParams(window.location.search);var tok=p.get('token')||'';var cid=p.get('conversationId')||'';if(!window.sidecar){window.sidecar={conversationId:cid,fetch:function(u,o){var init=Object.assign({},o||{});var h=new Headers(init.headers||{});if(tok&&!h.has('X-Sidecar-Token'))h.set('X-Sidecar-Token',tok);if(init.body&&typeof init.body==='string'&&!h.has('Content-Type'))h.set('Content-Type','application/json');init.headers=h;return window.fetch(u,init);}};}})();`;
    res.writeHead(200, {
      'content-type': 'application/javascript; charset=utf-8',
      ...SECURITY_HEADERS,
    });
    res.end(preloadShim);
    return true;
  }
  if (req.method === 'GET' && (url.pathname === '/favicon.ico' || url.pathname === '/apple-touch-icon.png')) {
    res.writeHead(204, SECURITY_HEADERS);
    res.end();
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/author-avatar.jpg') {
    try {
      const buf = await fs.promises.readFile(path.join(CODE_ROOT, 'assets', 'author-avatar.jpg'));
      res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-cache' });
      res.end(buf);
    } catch {
      res.writeHead(404);
      res.end();
    }
    return true;
  }
  if (req.method === 'GET' && (url.pathname === '/feedback-qq-qr.jpg' || url.pathname === '/feedback-qq-qr-light.jpg')) {
    try {
      const assetFile = url.pathname === '/feedback-qq-qr-light.jpg' ? 'feedback-qq-group-qr-light.jpg' : 'feedback-qq-group-qr.jpg';
      const buf = await fs.promises.readFile(path.join(CODE_ROOT, 'assets', assetFile));
      res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-cache' });
      res.end(buf);
    } catch {
      res.writeHead(404);
      res.end();
    }
    return true;
  }
  if (req.method === 'GET' && url.pathname.startsWith('/styles/')) {
    const fileName = url.pathname.slice(8);
    if (!/^[a-z0-9-]+\.css$/i.test(fileName)) {
      res.writeHead(404, SECURITY_HEADERS);
      res.end();
      return true;
    }
    try {
      const asset = await readHttpAsset(path.join(CODE_ROOT, 'public', 'styles', fileName));
      const useGz = Boolean(asset.gz && /\bgzip\b/i.test(String(req.headers['accept-encoding'] || '')));
      const cacheControl = url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache';
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'content-type': 'text/css; charset=utf-8',
        'cache-control': cacheControl,
        vary: 'Accept-Encoding',
        ...(useGz ? { 'content-encoding': 'gzip' } : {}),
      });
      res.end(useGz ? asset.gz : asset.raw);
    } catch {
      res.writeHead(404, SECURITY_HEADERS);
      res.end();
    }
    return true;
  }
  if (req.method === 'GET' && url.pathname.startsWith('/views/')) {
    const fileName = url.pathname.slice(7);
    if (!/^[a-z0-9-]+\.js$/i.test(fileName)) {
      res.writeHead(404, SECURITY_HEADERS);
      res.end();
      return true;
    }
    try {
      const asset = await readHttpAsset(path.join(CODE_ROOT, 'public', 'views', fileName));
      const useGz = Boolean(asset.gz && /\bgzip\b/i.test(String(req.headers['accept-encoding'] || '')));
      const cacheControl = url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache';
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'content-type': 'application/javascript; charset=utf-8',
        'cache-control': cacheControl,
        vary: 'Accept-Encoding',
        ...(useGz ? { 'content-encoding': 'gzip' } : {}),
      });
      res.end(useGz ? asset.gz : asset.raw);
    } catch {
      res.writeHead(404, SECURITY_HEADERS);
      res.end();
    }
    return true;
  }
  return false;
}
export async function serveAvatar({ url, isVirtualSystemFriend, sendJson, res, isBlockedAvatarUid, qqAvatarCache, proxyAwareFetch }) {
  const uid = String(url.searchParams.get('uid') ?? '').trim();
  const asJson = url.searchParams.get('format') === 'json';
  if (!/^\d{5,12}$/.test(uid) || isVirtualSystemFriend({ user_id: uid })) {
    if (asJson) sendJson({ ok: false, error: '无效 QQ 号' }, 404);
    else {
      res.writeHead(404);
      res.end();
    }
    return;
  }
  const sendAvatarHit = (buf, ct) => {
    if (asJson) {
      sendJson({ ok: true, dataUri: `data:${ct};base64,${buf.toString('base64')}` });
      return;
    }
    res.writeHead(200, {
      'content-type': ct,
      'cache-control': 'public, max-age=21600',
      'x-content-type-options': 'nosniff',
    });
    res.end(buf);
  };
  if (typeof isBlockedAvatarUid === 'function' && isBlockedAvatarUid(uid)) {
    if (asJson) sendJson({ ok: false, error: '系统虚拟设备不支持拉取头像' }, 404);
    else {
      res.writeHead(404);
      res.end();
    }
    return;
  }
  const now = Date.now();
  const cached = qqAvatarCache.get(uid);
  if (cached && now - cached.at < 6 * 3600_000) {
    sendAvatarHit(cached.buf, cached.ct);
    return;
  }
  try {
    const upstream = await proxyAwareFetch(`https://q1.qlogo.cn/g?b=qq&nk=${uid}&s=100`, {
      signal: AbortSignal.timeout(5000),
    });
    const ct = String(upstream.headers.get('content-type') || 'image/jpeg')
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (!upstream.ok || !ct.startsWith('image/')) {
      await upstream.body?.cancel?.().catch(() => {});
      if (asJson) sendJson({ ok: false, error: '头像拉取失败' }, 404);
      else {
        res.writeHead(404);
        res.end();
      }
      return;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (!buf.length || buf.length > 256 * 1024) {
      if (asJson) sendJson({ ok: false, error: '头像大小异常' }, 404);
      else {
        res.writeHead(404);
        res.end();
      }
      return;
    }
    if (qqAvatarCache.size >= 256) {
      qqAvatarCache.delete(qqAvatarCache.keys().next().value);
    }
    qqAvatarCache.set(uid, { buf, ct, at: now });
    sendAvatarHit(buf, ct);
  } catch {
    if (asJson) sendJson({ ok: false, error: '头像拉取超时' }, 404);
    else {
      res.writeHead(404);
      res.end();
    }
  }
  return;
}
