/**
 * 无头浏览器高清长图渲染与本机 OneBot 发图模块
 * - 临时目录严格隔离在插件专属 dataDir/.render-tmp 内，渲染结束自动回收；
 * - 仅允许连接本机 loopback (127.0.0.1 / localhost) CDP 与 OneBot HTTP。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function isLoopbackHttpUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

export function findBrowserExecutable(customPath = '') {
  const manual = String(customPath || '').trim();
  if (manual && fs.existsSync(manual)) return manual;
  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : [
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/microsoft-edge',
          ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      continue;
    }
  }
  return '';
}

function connectCdp(wsUrl, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    const listeners = new Map();
    let settled = false;

    const cleanup = (err) => {
      for (const [, item] of pending) {
        clearTimeout(item.timer);
        item.reject(err);
      }
      pending.clear();
    };

    const openTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch { /* ignore */ }
      reject(new Error('CDP 连接超时'));
    }, timeoutMs);

    ws.addEventListener('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(openTimer);
      resolve({
        send(method, params = {}, ms = 8000) {
          return new Promise((res, rej) => {
            const id = nextId++;
            const timer = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`CDP ${method} 超时`));
            }, ms);
            pending.set(id, { resolve: res, reject: rej, timer });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        waitForEvent(name, ms = 8000) {
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const arr = listeners.get(name) || [];
              listeners.set(name, arr.filter((fn) => fn !== handler));
              rej(new Error(`等待 ${name} 超时`));
            }, ms);
            const handler = (params) => {
              clearTimeout(timer);
              res(params);
            };
            const arr = listeners.get(name) || [];
            arr.push(handler);
            listeners.set(name, arr);
          });
        },
        close() {
          try { ws.close(); } catch { /* ignore */ }
        },
      });
    });

    ws.addEventListener('message', (ev) => {
      let msg = null;
      try { msg = JSON.parse(String(ev.data || '')); } catch { return; }
      if (msg && typeof msg.id === 'number' && pending.has(msg.id)) {
        const item = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(item.timer);
        if (msg.error) item.reject(new Error(msg.error.message || 'CDP 错误'));
        else item.resolve(msg.result);
      } else if (msg && msg.method && listeners.has(msg.method)) {
        const arr = listeners.get(msg.method) || [];
        listeners.delete(msg.method);
        for (const fn of arr) fn(msg.params);
      }
    });

    ws.addEventListener('error', () => {
      clearTimeout(openTimer);
      const err = new Error('CDP 连接异常');
      cleanup(err);
      if (!settled) { settled = true; reject(err); }
    });
    ws.addEventListener('close', () => cleanup(new Error('CDP 已关闭')));
  });
}

export async function renderHtmlToPng(html, { width = 760, browserPath = '', workDir = '', timeoutMs = 18000 } = {}) {
  const browser = findBrowserExecutable(browserPath);
  if (!browser) throw new Error('未检测到本机 Chrome / Edge 浏览器');
  const baseRoot = workDir || path.join(process.cwd(), '.render-tmp');
  const runId = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const tmpBase = path.join(baseRoot, `recap-${runId}`);
  const userDataDir = path.join(tmpBase, 'profile');
  const htmlFile = path.join(tmpBase, 'poster.html');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(htmlFile, String(html || ''), 'utf8');

  let proc = null;
  let browserCdp = null;
  let cdp = null;
  try {
    proc = spawn(browser, [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-default-apps',
      '--no-first-run',
      '--hide-scrollbars',
      '--mute-audio',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });

    const activePortFile = path.join(userDataDir, 'DevToolsActivePort');
    const browserWsUrl = await new Promise((resolve, reject) => {
      let stderrBuf = '';
      let done = false;
      const finish = (v, isErr = false) => {
        if (done) return;
        done = true;
        clearInterval(poll);
        clearTimeout(timer);
        if (isErr) reject(v);
        else resolve(v);
      };
      const poll = setInterval(() => {
        try {
          if (fs.existsSync(activePortFile)) {
            const lines = fs.readFileSync(activePortFile, 'utf8').trim().split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
            if (lines.length >= 2 && /^\d+$/.test(lines[0]) && lines[1].startsWith('/')) {
              finish(`ws://127.0.0.1:${lines[0]}${lines[1]}`);
            }
          }
        } catch { /* wait */ }
      }, 60);
      const timer = setTimeout(() => finish(new Error(`浏览器启动超时`), true), Math.min(10000, timeoutMs));
      proc.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString('utf8');
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) finish(m[1]);
      });
      proc.on('error', (err) => finish(err, true));
      proc.on('exit', (code) => { if (code && code !== 0) finish(new Error(`浏览器退出 code=${code}`), true); });
    });

    const parsedWs = new URL(browserWsUrl);
    browserCdp = await connectCdp(browserWsUrl, 6000);
    const listResp = await fetch(`http://${parsedWs.host}/json/list`, { signal: AbortSignal.timeout(5000) });
    if (!listResp.ok) throw new Error(`页面列表读取失败 HTTP ${listResp.status}`);
    const targets = await listResp.json();
    const pageTarget = Array.isArray(targets) ? targets.find((t) => t?.type === 'page' && t?.webSocketDebuggerUrl) : null;
    if (!pageTarget?.webSocketDebuggerUrl) throw new Error('未找到无头页面会话');

    cdp = await connectCdp(pageTarget.webSocketDebuggerUrl, 6000);
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 2, mobile: false });
    const loadPromise = cdp.waitForEvent('Page.loadEventFired', 8000);
    await cdp.send('Page.navigate', { url: pathToFileURL(htmlFile).href });
    await loadPromise;

    const evalRes = await cdp.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        try { if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 1200))]); } catch {}
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const h = Math.ceil(Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0, 320));
        return Math.min(12000, Math.max(320, h));
      })()`,
    }, 6000);
    const height = Number(evalRes?.result?.value) || 1200;
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, fromSurface: true }, 10000);
    if (!shot?.data) throw new Error('未获取到 PNG 截图数据');
    return { buffer: Buffer.from(shot.data, 'base64'), width, height };
  } finally {
    try { cdp?.close(); } catch { /* ignore */ }
    if (browserCdp) {
      try { await browserCdp.send('Browser.close', {}, 1500); } catch { /* ignore */ }
      try { browserCdp.close(); } catch { /* ignore */ }
    }
    if (proc && !proc.killed) {
      try { proc.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => { try { if (!proc.killed) proc.kill('SIGKILL'); } catch { /* ignore */ } }, 500).unref?.();
    }
    setTimeout(() => { try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch { /* ignore */ } }, 900).unref?.();
  }
}

export async function sendOneBotGroupImage({ onebotHttpUrl, accessToken = '', groupId, buffer }) {
  if (!isLoopbackHttpUrl(onebotHttpUrl) || !groupId || !buffer?.length) return false;
  const endpoint = `${String(onebotHttpUrl).replace(/\/+$/, '')}/send_group_msg`;
  const headers = { 'Content-Type': 'application/json' };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const body = {
    group_id: Number(groupId),
    message: [{ type: 'image', data: { file: `base64://${buffer.toString('base64')}` } }],
  };
  const resp = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  if (!resp.ok) return false;
  const json = await resp.json().catch(() => null);
  return !json || json.retcode === 0 || json.status === 'ok';
}

export async function sendOneBotGroupText({ onebotHttpUrl, accessToken = '', groupId, text }) {
  if (!isLoopbackHttpUrl(onebotHttpUrl) || !groupId || !text) return false;
  const endpoint = `${String(onebotHttpUrl).replace(/\/+$/, '')}/send_group_msg`;
  const headers = { 'Content-Type': 'application/json' };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ group_id: Number(groupId), message: String(text) }),
    signal: AbortSignal.timeout(8000),
  });
  return resp.ok;
}
