#!/usr/bin/env node
/**
 * Antigravity 客户端永不退出型无状态 Sidecar 代理守护壳 (sidecars/cat_studio/main.mjs)
 *
 * 核心稳定性设计：
 * 1. 本进程在 `ANTIGRAVITY_SIDECAR_WEB_PORT` 上常驻运行轻量级无状态 HTTP/SSE 反向代理，
 *    自身不争抢 `bridge.lock`、不退出进程，保证客户端分配的 `plugin://` 网关端口在整个生命周期恒定不变；
 * 2. 在后台自动监控并托管真正的桥接服务子进程 (`src/bridge.js`, 默认监听 `127.0.0.1:3120`)：
 *    若桥接已被 MCP App 或外部命令行启动则直接复用；若未启动则自动拉起并在异常退出时自动守护重启；
 * 3. 即使后台桥接热更新重启，前端面板与客户端网关的连接也不断开，彻底根除 `ERR_CONNECTION_REFUSED`。
 */

import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CODE_ROOT, ensureRuntimeInitialized, resolveDataDir } from '../../src/runtime-paths.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
ensureRuntimeInitialized(resolveDataDir());

// 若用户直接将源码克隆至 plugins/agy-hakimipara 而未手动运行 npm install，在后台异步自动补装生产依赖
if (!fs.existsSync(path.join(CODE_ROOT, 'node_modules', '@modelcontextprotocol', 'sdk')) && fs.existsSync(path.join(CODE_ROOT, 'package.json'))) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const installer = spawn(npmCmd, ['install', '--omit=dev', '--no-audit', '--no-fund'], {
    cwd: CODE_ROOT,
    stdio: 'ignore',
    windowsHide: true,
  });
  installer.on('error', () => {});
  installer.unref?.();
}

const sidecarPortRaw = parseInt(
  process.env.ANTIGRAVITY_SIDECAR_WEB_PORT
    || process.env.ANTIGRAVITY_SIDECAR_PORT
    || process.env.PORT
    || '',
  10,
);
const sidecarPort = Number.isFinite(sidecarPortRaw) && sidecarPortRaw > 0 ? sidecarPortRaw : 0;
const sidecarToken = String(
  process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN
    || process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN
    || process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN
    || '',
).trim();

// 若未分配 Sidecar Web 端口（例如用户手动直接运行 node sidecars/cat_studio/main.mjs），直接进程内运行桥接
if (!sidecarPort) {
  await import('../../src/bridge.js');
} else {
  startImmortalSidecarProxy();
}

function readBridgePort() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(resolveDataDir(), 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
    const p = Number(cfg?.consolePort);
    if (Number.isInteger(p) && p > 0) return p;
  } catch {}
  return 3120;
}

function readConsoleToken() {
  const curDir = resolveDataDir();
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(curDir, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
    const explicit = String(cfg?.consoleToken || '').trim();
    if (/^[A-Za-z0-9_-]{16,128}$/.test(explicit)) return explicit;
  } catch {}
  try {
    return fs.readFileSync(path.join(curDir, 'state', 'console-token'), 'utf8').trim();
  } catch {
    return '';
  }
}

function isTcpPortOpen(port, timeoutMs = 350) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch {}
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.on('connect', () => finish(true));
    sock.on('timeout', () => finish(false));
    sock.on('error', () => finish(false));
  });
}

function safeTokenEq(expected, provided) {
  const a = Buffer.from(String(expected || ''), 'utf8');
  const b = Buffer.from(String(provided || ''), 'utf8');
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function startImmortalSidecarProxy() {
  let managedChild = null;
  let shuttingDown = false;
  let bootPromise = null;

  const ensureBackendAlive = async () => {
    const port = readBridgePort();
    if (await isTcpPortOpen(port)) return port;
    if (shuttingDown) return port;
    if (bootPromise) return bootPromise;

    bootPromise = (async () => {
      try {
        if (!managedChild || managedChild.exitCode !== null) {
          const curDir = resolveDataDir();
          const bridgeScript = path.join(CODE_ROOT, 'src', 'bridge.js');
          managedChild = spawn(process.execPath, [bridgeScript], {
            cwd: curDir,
            env: {
              ...process.env,
              QQ_CAT_DATA_DIR: curDir,
              QQ_CAT_SIDECAR_MODE: '1',
            },
            stdio: ['ignore', 'inherit', 'inherit'],
            windowsHide: true,
          });
          managedChild.on('exit', () => {
            managedChild = null;
          });
        }
        for (let i = 0; i < 30; i += 1) {
          await new Promise((r) => setTimeout(r, 150));
          if (await isTcpPortOpen(port)) return port;
        }
        return port;
      } finally {
        bootPromise = null;
      }
    })();

    return bootPromise;
  };

  // 启动时立即确保桥接后端就绪，并每 5 秒后台巡检自愈
  void ensureBackendAlive();
  const watchdog = setInterval(() => {
    if (!shuttingDown) void ensureBackendAlive();
  }, 5000);
  watchdog.unref?.();

  const PRELOAD_SHIM = `(function(){var p=new URLSearchParams(window.location.search);var b=window.__CAT_SIDECAR__||{};var tok=p.get('token')||b.sidecarToken||'';var cid=p.get('conversationId')||'';if(!window.sidecar){window.sidecar={conversationId:cid,fetch:function(u,o){var init=Object.assign({},o||{});var h=new Headers(init.headers||{});if(tok)h.set('X-Sidecar-Token',tok);if(b.consoleToken&&!h.has('X-Console-Token'))h.set('X-Console-Token',b.consoleToken);if(init.body&&typeof init.body==='string'&&!h.has('Content-Type'))h.set('Content-Type','application/json');init.headers=h;return window.fetch(u,init);}};}})();`;

  const proxyServer = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', `http://127.0.0.1:${sidecarPort}`);
    const pathname = urlObj.pathname;
    const reqOrigin = typeof req.headers.origin === 'string' && req.headers.origin ? req.headers.origin : '*';

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': reqOrigin,
        vary: 'Origin',
        'access-control-allow-methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
        'access-control-allow-headers': 'Content-Type, X-Sidecar-Token, X-Console-Token, Cache-Control',
        'access-control-allow-private-network': 'true',
        'cache-control': 'no-store',
      });
      res.end();
      return;
    }

    if (req.method === 'GET' && pathname === '/preload.js') {
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' });
      res.end(PRELOAD_SHIM);
      return;
    }

    if (req.method === 'GET' && (pathname === '/favicon.ico' || pathname === '/apple-touch-icon.png')) {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && pathname === '/author-avatar.jpg') {
      try {
        const buf = fs.readFileSync(path.join(CODE_ROOT, 'assets', 'author-avatar.jpg'));
        res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=86400' });
        res.end(buf);
      } catch {
        res.writeHead(404);
        res.end();
      }
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/views/')) {
      const fileName = pathname.slice(7);
      if (!/^[a-z0-9-]+\.js$/i.test(fileName)) {
        res.writeHead(404);
        res.end();
        return;
      }
      try {
        const jsBuf = fs.readFileSync(path.join(CODE_ROOT, 'public', 'views', fileName));
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' });
        res.end(jsBuf);
      } catch {
        res.writeHead(404);
        res.end();
      }
      return;
    }

    // 校验宿主 Sidecar Token（GET 静态首页允许加载并由服务端注入令牌，API 调用核验 X-Sidecar-Token / query token / X-Console-Token）
    const bridgePort = await ensureBackendAlive();
    const consoleToken = readConsoleToken();
    const providedSidecarTok = String(
      req.headers['x-sidecar-token']
      ?? urlObj.searchParams.get('sidecarToken')
      ?? urlObj.searchParams.get('token')
      ?? ''
    ).trim();
    const providedConsoleTok = String(req.headers['x-console-token'] ?? '').trim();

    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      try {
        let html = fs.readFileSync(path.join(CODE_ROOT, 'public', 'console.html'), 'utf8');
        const bootPayload = JSON.stringify({
          embedded: true,
          consoleToken,
          sidecarToken: sidecarToken || '',
          bridgePort,
        }).replace(/</g, '\\u003c');
        const bootScript = `<script src="/preload.js"></script>\n<script>window.__CAT_SIDECAR__=${bootPayload};</script>`;
        html = html.replace('<head>', () => `<head>\n${bootScript}`);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(html);
      } catch (err) {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Failed to load console.html: ' + (err?.message || err));
      }
      return;
    }

    const isPublicAvatarImg = req.method === 'GET' && pathname === '/api/memory-v2/avatar' && urlObj.searchParams.get('format') !== 'json';
    if (sidecarToken && !isPublicAvatarImg) {
      const authPass = safeTokenEq(sidecarToken, providedSidecarTok)
        || (consoleToken && safeTokenEq(consoleToken, providedConsoleTok));
      if (!authPass) {
        res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: '未授权的 Sidecar 请求' }));
        return;
      }
    }

    // 转发请求到本地常驻桥接 127.0.0.1:<bridgePort>
    const fwdHeaders = { ...req.headers };
    fwdHeaders.host = `127.0.0.1:${bridgePort}`;
    delete fwdHeaders.origin;
    if (consoleToken) fwdHeaders['x-console-token'] = consoleToken;

    const upReq = http.request(
      {
        hostname: '127.0.0.1',
        port: bridgePort,
        path: `${pathname}${urlObj.search}`,
        method: req.method,
        headers: fwdHeaders,
        agent: false,
      },
      (upRes) => {
        const outHeaders = { ...upRes.headers };
        delete outHeaders['x-frame-options'];
        delete outHeaders['content-security-policy'];
        outHeaders['access-control-allow-origin'] = reqOrigin;
        res.writeHead(upRes.statusCode || 200, outHeaders);
        upRes.pipe(res);
        res.on('close', () => {
          if (!res.writableFinished) {
            try { upRes.destroy(); } catch {}
            try { upReq.destroy(); } catch {}
          }
        });
      },
    );

    const abortUpstream = () => {
      try { upReq.destroy(); } catch {}
    };
    req.on('aborted', abortUpstream);
    res.on('close', () => {
      if (!res.writableFinished) abortUpstream();
    });

    upReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: `桥接后端启动中，请稍候自动恢复 (${err?.message || err})` }));
      } else {
        try { res.end(); } catch {}
      }
    });

    req.pipe(upReq);
  });

  proxyServer.listen(sidecarPort, '127.0.0.1', () => {
    console.log(`[cat_studio] Antigravity 客户端常驻内嵌代理已启动：http://127.0.0.1:${sidecarPort} -> 127.0.0.1:${readBridgePort()}`);
  });

  const cleanup = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(watchdog);
    if (managedChild && managedChild.exitCode === null) {
      try { managedChild.kill('SIGTERM'); } catch {}
    }
    try { proxyServer.close(() => process.exit(0)); } catch { process.exit(0); }
    setTimeout(() => process.exit(0), 800).unref?.();
  };

  process.once('SIGINT', cleanup);
  process.once('SIGTERM', cleanup);
}
