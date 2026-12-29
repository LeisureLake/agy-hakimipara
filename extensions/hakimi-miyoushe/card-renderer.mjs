import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

let renderQueue = Promise.resolve();
const imgCache = new Map(); // url -> { dataUrl, at }
const MAX_IMG_CACHE = 240;
const IMG_TTL_MS = 6 * 3600_000;
const MAX_IMG_BYTES = 512 * 1024;
const ALLOWED_IMG_HOST_RE = /(?:^|\.)(?:mihoyo\.com|hoyolab\.com|hoyoverse\.com|yuanshen\.com|bhsr\.com|bh3\.com|juequling\.com|miyoushe\.com)$/i;

function enqueueRender(fn) {
  const next = renderQueue.then(fn, fn);
  renderQueue = next.catch(() => {});
  return next;
}

export function findBrowserExecutable(preferredPath = '') {
  const explicit = String(preferredPath || '').trim();
  if (explicit && fs.existsSync(explicit)) return explicit;

  const fixedCandidates = process.platform === 'win32'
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
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
        ]
      : [
          '/usr/bin/google-chrome',
          '/usr/bin/google-chrome-stable',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/usr/bin/microsoft-edge',
        ];

  for (const p of fixedCandidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch {}
  }

  const names = process.platform === 'win32'
    ? ['chrome.exe', 'msedge.exe', 'chromium.exe']
    : ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'];
  const envPath = String(process.env.PATH || '');
  for (const dir of envPath.split(path.delimiter)) {
    const clean = dir.trim();
    if (!clean) continue;
    for (const name of names) {
      const full = path.join(clean, name);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      } catch {}
    }
  }
  return '';
}

export async function inlineOfficialImage(rawUrl, { enabled = true, timeoutMs = 4000 } = {}) {
  if (!enabled) return '';
  const url = String(rawUrl || '').trim();
  if (!url || !/^https:\/\//i.test(url)) return '';
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return '';
  }
  if (!ALLOWED_IMG_HOST_RE.test(parsed.hostname)) return '';

  const hit = imgCache.get(url);
  if (hit && Date.now() - hit.at < IMG_TTL_MS) return hit.dataUrl;

  try {
    const resp = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Referer: 'https://www.miyoushe.com/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
    });
    if (!resp.ok) return '';
    const ct = String(resp.headers.get('content-type') || 'image/png').split(';')[0].trim().toLowerCase();
    if (!ct.startsWith('image/')) return '';
    const ab = await resp.arrayBuffer();
    if (!ab.byteLength || ab.byteLength > MAX_IMG_BYTES) return '';
    const dataUrl = `data:${ct};base64,${Buffer.from(ab).toString('base64')}`;
    if (imgCache.size >= MAX_IMG_CACHE) {
      const oldest = imgCache.keys().next().value;
      if (oldest) imgCache.delete(oldest);
    }
    imgCache.set(url, { dataUrl, at: Date.now() });
    return dataUrl;
  } catch {
    return '';
  }
}

export async function inlineOfficialImageBatch(urls, { enabled = true, maxItems = 24, concurrency = 6 } = {}) {
  const out = new Map();
  if (!enabled) return out;
  const unique = [...new Set((urls || []).map((u) => String(u || '').trim()).filter(Boolean))].slice(0, maxItems);
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, unique.length) }, async () => {
    while (idx < unique.length) {
      const cur = unique[idx++];
      const dataUrl = await inlineOfficialImage(cur, { enabled });
      if (dataUrl) out.set(cur, dataUrl);
    }
  });
  await Promise.all(workers);
  return out;
}

function connectCdp(wsUrl, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    if (typeof globalThis.WebSocket !== 'function') {
      reject(new Error('当前 Node 运行时缺少内置 WebSocket'));
      return;
    }
    const ws = new globalThis.WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    const eventWaiters = new Map();
    const openTimer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error('CDP WebSocket 连接超时'));
    }, timeoutMs);

    const cleanup = (err) => {
      for (const [, p] of pending) {
        clearTimeout(p.timer);
        p.reject(err);
      }
      pending.clear();
      for (const [, list] of eventWaiters) {
        for (const w of list) {
          clearTimeout(w.timer);
          w.reject(err);
        }
      }
      eventWaiters.clear();
    };

    ws.addEventListener('open', () => {
      clearTimeout(openTimer);
      resolve({
        send(method, params = {}, cmdTimeoutMs = 10_000) {
          return new Promise((res, rej) => {
            const id = nextId++;
            const timer = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`CDP ${method} 超时`));
            }, cmdTimeoutMs);
            pending.set(id, { resolve: res, reject: rej, timer });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        waitForEvent(eventName, waitTimeoutMs = 10_000) {
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const arr = eventWaiters.get(eventName) || [];
              eventWaiters.set(eventName, arr.filter((x) => x.resolve !== res));
              rej(new Error(`等待 CDP 事件 ${eventName} 超时`));
            }, waitTimeoutMs);
            const arr = eventWaiters.get(eventName) || [];
            arr.push({ resolve: res, reject: rej, timer });
            eventWaiters.set(eventName, arr);
          });
        },
        close() {
          try { ws.close(); } catch {}
        },
      });
    });

    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      } catch {
        return;
      }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.resolve(msg.result || {});
      } else if (msg.method && eventWaiters.has(msg.method)) {
        const list = eventWaiters.get(msg.method) || [];
        eventWaiters.delete(msg.method);
        for (const w of list) {
          clearTimeout(w.timer);
          w.resolve(msg.params || {});
        }
      }
    });

    ws.addEventListener('error', () => {
      clearTimeout(openTimer);
      const err = new Error('CDP WebSocket 异常断开');
      cleanup(err);
      reject(err);
    });
    ws.addEventListener('close', () => cleanup(new Error('CDP WebSocket 已关闭')));
  });
}

async function renderHtmlOnce(html, { width = 820, browserPath = '', timeoutMs = 20_000 } = {}) {
  const started = Date.now();
  const browser = findBrowserExecutable(browserPath);
  if (!browser) {
    throw new Error('未找到本机 Chrome 或 Edge 无头浏览器');
  }

  const runId = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const tmpBase = path.join(os.tmpdir(), `miyoushe-card-${runId}`);
  const userDataDir = path.join(tmpBase, 'profile');
  const htmlFile = path.join(tmpBase, 'card.html');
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
    ], {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });

    const activePortFile = path.join(userDataDir, 'DevToolsActivePort');
    const browserWsUrl = await new Promise((resolve, reject) => {
      let stderrBuf = '';
      let done = false;
      const finish = (val, isErr = false) => {
        if (done) return;
        done = true;
        clearInterval(pollTimer);
        clearTimeout(timer);
        if (isErr) reject(val);
        else resolve(val);
      };
      const pollTimer = setInterval(() => {
        try {
          if (fs.existsSync(activePortFile)) {
            const raw = fs.readFileSync(activePortFile, 'utf8').trim().split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
            if (raw.length >= 2 && /^\d+$/.test(raw[0]) && raw[1].startsWith('/')) {
              finish(`ws://127.0.0.1:${raw[0]}${raw[1]}`);
            }
          }
        } catch {}
      }, 60);
      const timer = setTimeout(() => {
        finish(new Error(`无头浏览器启动超时 (${stderrBuf.slice(-120)})`), true);
      }, Math.min(10_000, timeoutMs));

      proc.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString('utf8');
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) finish(m[1]);
      });
      proc.on('error', (err) => finish(new Error(`启动浏览器失败: ${err?.message ?? err}`), true));
      proc.on('exit', (code) => {
        if (code && code !== 0) finish(new Error(`无头浏览器异常退出 code=${code}`), true);
      });
    });

    const parsedWs = new URL(browserWsUrl);
    browserCdp = await connectCdp(browserWsUrl, 6000);
    const listResp = await fetch(`http://${parsedWs.host}/json/list`, { signal: AbortSignal.timeout(5000) });
    if (!listResp.ok) throw new Error(`读取页面列表失败 HTTP ${listResp.status}`);
    const targets = await listResp.json();
    const pageTarget = Array.isArray(targets)
      ? targets.find((t) => t?.type === 'page' && t?.webSocketDebuggerUrl)
      : null;
    if (!pageTarget?.webSocketDebuggerUrl) throw new Error('未找到可用浏览器页面');

    cdp = await connectCdp(pageTarget.webSocketDebuggerUrl, 6000);
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: 120,
      deviceScaleFactor: 2,
      mobile: false,
    });

    const loadPromise = cdp.waitForEvent('Page.loadEventFired', Math.max(5000, timeoutMs - 4000));
    await cdp.send('Page.navigate', { url: pathToFileURL(htmlFile).href });
    await loadPromise;

    const evalRes = await cdp.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        try { if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 1500))]); } catch {}
        const imgs = Array.from(document.images || []);
        await Promise.race([
          Promise.all(imgs.map(img => img.complete ? Promise.resolve() : new Promise(r => { img.onload = r; img.onerror = r; }))),
          new Promise(r => setTimeout(r, 2000))
        ]);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const rectH = document.body ? document.body.getBoundingClientRect().height : 0;
        const h = Math.ceil(Math.max(
          rectH,
          document.body ? document.body.scrollHeight : 0,
          240
        ));
        return Math.min(16000, Math.max(240, h));
      })()`,
    }, 8000);

    const measuredHeight = Number(evalRes?.result?.value) || 800;
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: measuredHeight,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await cdp.send('Runtime.evaluate', {
      awaitPromise: true,
      expression: 'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))',
    }, 3000);

    const shot = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      fromSurface: true,
    }, 10_000);

    if (!shot?.data) throw new Error('浏览器未返回 PNG 数据');
    const buffer = Buffer.from(shot.data, 'base64');
    return {
      base64: shot.data,
      buffer,
      width,
      height: measuredHeight,
      ms: Date.now() - started,
      browser,
    };
  } finally {
    try { cdp?.close(); } catch {}
    if (browserCdp) {
      try { await browserCdp.send('Browser.close', {}, 2000); } catch {}
      try { browserCdp.close(); } catch {}
    }
    if (proc && !proc.killed) {
      try { proc.kill('SIGTERM'); } catch {}
      setTimeout(() => { try { if (!proc.killed) proc.kill('SIGKILL'); } catch {} }, 600).unref?.();
    }
    setTimeout(() => {
      try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch {}
    }, 1000).unref?.();
  }
}

export function renderHtmlCard(html, opts = {}) {
  return enqueueRender(() => renderHtmlOnce(html, opts));
}
