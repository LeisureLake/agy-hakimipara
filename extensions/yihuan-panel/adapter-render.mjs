import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

let renderQueue = Promise.resolve();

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

function connectCdp(wsUrl, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    if (typeof globalThis.WebSocket !== 'function') {
      reject(new Error('当前 Node 运行时缺少内置 WebSocket，无法驱动无头浏览器'));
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

    const cleanupPending = (err) => {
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
      cleanupPending(err);
      reject(err);
    });

    ws.addEventListener('close', () => {
      cleanupPending(new Error('CDP WebSocket 已关闭'));
    });
  });
}

async function renderHtmlOnce(html, { width = 720, browserPath = '', timeoutMs = 20_000 } = {}) {
  const started = Date.now();
  const browser = findBrowserExecutable(browserPath);
  if (!browser) {
    throw new Error('未找到本机 Chrome 或 Edge 无头浏览器，请在插件设置中填写 browserPath');
  }

  const runId = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const tmpBase = path.join(os.tmpdir(), `yihuan-render-${runId}`);
  const userDataDir = path.join(tmpBase, 'profile');
  const htmlFile = path.join(tmpBase, 'card.html');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(htmlFile, String(html || ''), 'utf8');

  let proc = null;
  let browserCdp = null;
  let cdp = null;

  try {
    const args = [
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
    ];

    proc = spawn(browser, args, {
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
        finish(new Error(`无头浏览器启动超时 (${stderrBuf.slice(-160)})`), true);
      }, Math.min(10_000, timeoutMs));

      proc.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString('utf8');
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) finish(m[1]);
      });
      proc.on('error', (err) => {
        finish(new Error(`启动无头浏览器失败: ${err?.message ?? err}`), true);
      });
      proc.on('exit', (code) => {
        // Windows 下 chrome.exe 启动器会先以 code=0 退出并把端口写入 DevToolsActivePort，不能把 code=0 当失败
        if (code && code !== 0) {
          finish(new Error(`无头浏览器异常退出 code=${code}`), true);
        }
      });
    });

    const parsedWs = new URL(browserWsUrl);
    browserCdp = await connectCdp(browserWsUrl, 6000);
    const listResp = await fetch(`http://${parsedWs.host}/json/list`, { signal: AbortSignal.timeout(5000) });
    if (!listResp.ok) throw new Error(`读取浏览器页面列表失败 HTTP ${listResp.status}`);
    const targets = await listResp.json();
    const pageTarget = Array.isArray(targets)
      ? targets.find((t) => t?.type === 'page' && t?.webSocketDebuggerUrl)
      : null;
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error('未找到可用的无头浏览器页面会话');
    }

    cdp = await connectCdp(pageTarget.webSocketDebuggerUrl, 6000);
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: 900,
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
          new Promise(r => setTimeout(r, 2500))
        ]);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const h = Math.ceil(Math.max(
          document.documentElement ? document.documentElement.scrollHeight : 0,
          document.body ? document.body.scrollHeight : 0,
          200
        ));
        return Math.min(16000, Math.max(200, h));
      })()`,
    }, 8000);

    const measuredHeight = Number(evalRes?.result?.value) || 1000;
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: measuredHeight,
      deviceScaleFactor: 2,
      mobile: false,
    });

    const shot = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      fromSurface: true,
    }, 10_000);

    if (!shot?.data) throw new Error('浏览器未返回有效 PNG 截图数据');
    const buffer = Buffer.from(shot.data, 'base64');
    return {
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
      setTimeout(() => {
        try { if (!proc.killed) proc.kill('SIGKILL'); } catch {}
      }, 600).unref?.();
    }
    setTimeout(() => {
      try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch {}
    }, 1000).unref?.();
  }
}

export function renderHtmlToPng(html, opts = {}) {
  return enqueueRender(() => renderHtmlOnce(html, opts));
}
