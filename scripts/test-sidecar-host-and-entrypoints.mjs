import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';

import {
  createSidecarRequestHandler,
  isAllowedSidecarHost,
  isAllowedSidecarOrigin,
} from '../sidecars/cat_studio/main.mjs';

function makeMockRes() {
  const res = new EventEmitter();
  res.statusCode = 0;
  res.headers = {};
  res.body = '';
  res.headersSent = false;
  res.writableFinished = false;
  res.writeHead = (code, headers = {}) => {
    res.statusCode = code;
    res.headersSent = true;
    for (const [k, v] of Object.entries(headers)) {
      res.headers[k.toLowerCase()] = v;
    }
    return res;
  };
  res.write = (chunk) => {
    res.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? '');
    return true;
  };
  res.end = (chunk) => {
    if (chunk !== undefined) res.write(chunk);
    res.writableFinished = true;
    res.emit('finish');
    res.emit('close');
    return res;
  };
  return res;
}

test('isAllowedSidecarHost accepts Antigravity sidecar pseudo-hosts and loopback, rejects external hosts', () => {
  assert.equal(isAllowedSidecarHost('agy-hakimipara', 57630), true);
  assert.equal(isAllowedSidecarHost('agy-hakimipara--cat_studio:57630', 57630), true);
  assert.equal(isAllowedSidecarHost('agy-hakimipara--cat_studio-57630', 57630), true);
  assert.equal(isAllowedSidecarHost('agy-hakimipara.cat_studio', 57630), true);
  assert.equal(isAllowedSidecarHost('cat_studio.agy-hakimipara.local:57630', 57630), true);
  assert.equal(isAllowedSidecarHost('127.0.0.1', 57630), true);
  assert.equal(isAllowedSidecarHost('localhost:57630', 57630), true);
  assert.equal(isAllowedSidecarHost('[::1]:57630', 57630), true);

  assert.equal(isAllowedSidecarHost('evil-rebind.com:4100', 4100), false);
  assert.equal(isAllowedSidecarHost('192.168.1.2:4100', 4100), false);
  assert.equal(isAllowedSidecarHost('agy-hakimipara.evil.com', 4100), false);
  assert.equal(isAllowedSidecarHost('127.0.0.1:123456', 4100), false);
  assert.equal(isAllowedSidecarHost('', 4100), false);
});

test('isAllowedSidecarOrigin accepts sidecar://, plugin://, and vscode-webview:// origins and rejects external origins', () => {
  assert.equal(isAllowedSidecarOrigin('sidecar://agy-hakimipara/cat_studio/', 57630, 3120), true);
  assert.equal(isAllowedSidecarOrigin('plugin://agy-hakimipara--cat_studio-57630', 57630, 3120), true);
  assert.equal(isAllowedSidecarOrigin('vscode-webview://abc123', 57630, 3120), true);
  assert.equal(isAllowedSidecarOrigin('', 57630, 3120), true);

  assert.equal(isAllowedSidecarOrigin('https://evil.example', 57630, 3120), false);
  assert.equal(isAllowedSidecarOrigin('null', 57630, 3120), false);
  assert.equal(isAllowedSidecarOrigin('sidecar://other-plugin/view', 57630, 3120), false);
});

test('createSidecarRequestHandler accepts Antigravity sidecar Host/Origin and blocks evil Host', async () => {
  const handler = createSidecarRequestHandler({
    sidecarPort: 57630,
    sidecarToken: 'tok-sidecar-test',
    codeRoot: process.cwd(),
    readBridgePortFn: () => 3120,
    readConsoleTokenFn: () => 'tok-bridge-test',
    ensureBackendAliveFn: async () => 3120,
  });

  // OPTIONS preflight with sidecar:// origin and plugin Host
  const reqOpt = Object.assign(new EventEmitter(), {
    method: 'OPTIONS',
    url: '/api/status',
    headers: {
      host: 'agy-hakimipara',
      origin: 'sidecar://agy-hakimipara',
    },
  });
  const resOpt = makeMockRes();
  await handler(reqOpt, resOpt);
  assert.equal(resOpt.statusCode, 204);
  assert.equal(resOpt.headers['access-control-allow-private-network'], 'true');
  assert.equal(resOpt.headers['access-control-allow-origin'], 'sidecar://agy-hakimipara');

  // GET / with sidecar:// origin and plugin Host returns 200 and allows sidecar: in CSP
  const reqGet = Object.assign(new EventEmitter(), {
    method: 'GET',
    url: '/',
    headers: {
      host: 'agy-hakimipara',
      origin: 'sidecar://agy-hakimipara',
    },
  });
  const resGet = makeMockRes();
  await handler(reqGet, resGet);
  assert.equal(resGet.statusCode, 200);
  assert.match(resGet.headers['content-security-policy'] || '', /\bsidecar:/);

  // Evil Host must be rejected with 403
  const reqEvil = Object.assign(new EventEmitter(), {
    method: 'GET',
    url: '/',
    headers: {
      host: 'evil-rebind.com:4100',
    },
  });
  const resEvil = makeMockRes();
  const prevWarn = console.warn;
  const warned = [];
  console.warn = (...args) => warned.push(args.join(' '));
  try {
    await handler(reqEvil, resEvil);
  } finally {
    console.warn = prevWarn;
  }
  assert.equal(resEvil.statusCode, 403);
  assert.ok(warned.some((line) => line.includes('evil-rebind.com:4100')));
});

test('mcp-console-app.js keeps only global entrypoint to avoid duplicate aux_pane menu entries', async () => {
  const { createConsoleMcpServer } = await import('../src/mcp-console-app.js');
  const srv = createConsoleMcpServer();
  const tool = srv?._registeredTools?.open_qq_cat_console || srv?.server?._registeredTools?.open_qq_cat_console;
  const entrypoints = tool?._meta?.ui?.entrypoints || tool?.annotations?.ui?.entrypoints || [];
  if (Array.isArray(entrypoints) && entrypoints.length > 0) {
    assert.ok(entrypoints.some((e) => e?.type === 'global'));
    assert.ok(!entrypoints.some((e) => e?.type === 'aux_pane'));
  } else {
    // 兼容 SDK 内部字段差异：通过真实 listTools 或直接核查 JSON 序列化不含 aux_pane
    const raw = JSON.stringify(srv?._registeredTools?.open_qq_cat_console || {});
    assert.ok(raw.includes('global'));
    assert.ok(!raw.includes('aux_pane'));
  }
});
