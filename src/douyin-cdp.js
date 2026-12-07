/**
 * 原生 CDP 专用浏览器抖音控制器 (src/douyin-cdp.js)
 *
 * 零外部 Playwright/Puppeteer 依赖：直接通过 Node 22+ 原生 `fetch` + `WebSocket`
 * 连接在独立资料目录与回环调试端口启动的本机 Edge/Chrome 实例，提供：
 * - 专用浏览器拉起/复连/关闭（与日常浏览器资料完全物理隔离）
 * - 域名严格限制在 douyin.com（含登录/验证检测：检测到即暂停交还用户，绝不自动绕过）
 * - 搜索、打开作品链接、上/下一条、播放/暂停、静音切换
 * - 6 格视频抽帧故事板拼接（跨域受限时自动回退 CDP 页面截图）与可见弹幕读取
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ALLOWED_BROWSER_BASENAMES = new Set([
  'msedge.exe',
  'chrome.exe',
  'chromium.exe',
  'msedge',
  'microsoft-edge',
  'google-chrome',
  'chromium',
  'microsoft edge',
  'google chrome',
]);

const DOUYIN_HOME_URL = 'https://www.douyin.com/?recommend=1';
const DOUYIN_VIDEO_URL_RE = /^https:\/\/(?:www\.)?douyin\.com\/video\/(\d+)(?:[/?#].*)?$/i;

export function isAllowedDouyinPageUrl(rawUrl = '') {
  const s = String(rawUrl || '').trim();
  if (!s || s === 'about:blank') return true;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return false;
    return u.hostname === 'douyin.com' || u.hostname.endsWith('.douyin.com');
  } catch {
    return false;
  }
}

export function normalizeDouyinVideoUrl(rawUrl = '') {
  const s = String(rawUrl || '').trim();
  const m = DOUYIN_VIDEO_URL_RE.exec(s);
  if (!m) return '';
  return `https://www.douyin.com/video/${m[1]}`;
}

export function isAllowedBrowserBinaryPath(candidate = '') {
  const p = String(candidate || '').trim();
  if (!p) return false;
  const base = path.basename(p).toLowerCase();
  if (!ALLOWED_BROWSER_BASENAMES.has(base)) return false;
  try {
    const st = fs.statSync(p);
    return st.isFile();
  } catch {
    return false;
  }
}

/**
 * 探测本机可用的 Edge / Chrome 浏览器路径（仅返回白名单二进制文件）。
 */
export function detectSystemBrowserBinary(preferredPath = '') {
  if (preferredPath && isAllowedBrowserBinaryPath(preferredPath)) {
    return path.resolve(preferredPath);
  }
  const candidates = [];
  if (process.platform === 'win32') {
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const localApp = process.env.LocalAppData || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    );
  } else {
    candidates.push(
      '/usr/bin/microsoft-edge',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    );
  }
  for (const c of candidates) {
    if (isAllowedBrowserBinaryPath(c)) return c;
  }
  return '';
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

class CdpSessionClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
  }

  async connect(timeoutMs = 8000) {
    if (this.ws && this.ws.readyState === 1 && !this.closed) return;
    if (typeof WebSocket !== 'function') {
      throw new Error('当前 Node 运行时缺少全局 WebSocket 支持（需要 Node 22+）');
    }
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch {}
        reject(new Error('CDP WebSocket 连接超时'));
      }, timeoutMs);

      ws.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.ws = ws;
        this.closed = false;
        resolve();
      });
      ws.addEventListener('error', (ev) => {
        if (settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(ev?.message || 'CDP WebSocket 连接失败'));
        }
      });
      ws.addEventListener('close', () => {
        this.closed = true;
        for (const entry of this.pending.values()) {
          clearTimeout(entry.timer);
          entry.reject(new Error('CDP 连接已关闭'));
        }
        this.pending.clear();
      });
      ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data || ''));
          if (msg.id && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.error) {
              p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            } else {
              p.resolve(msg.result ?? {});
            }
          }
        } catch {}
      });
    });
  }

  send(method, params = {}, timeoutMs = 15000) {
    if (!this.ws || this.ws.readyState !== 1 || this.closed) {
      return Promise.reject(new Error('CDP 会话未连接'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 调用超时: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  async evalJs(expr, { awaitPromise = true, timeoutMs = 15000 } = {}) {
    const res = await this.send('Runtime.evaluate', {
      expression: expr,
      returnByValue: true,
      awaitPromise,
    }, timeoutMs);
    if (res?.exceptionDetails) {
      const desc = res.exceptionDetails?.exception?.description || res.exceptionDetails?.text || '页面脚本执行异常';
      throw new Error(String(desc).slice(0, 200));
    }
    return res?.result?.value;
  }

  close() {
    this.closed = true;
    try { this.ws?.close(); } catch {}
    this.ws = null;
  }
}

const PAGE_STATE_EXPR = `(() => {
  const videos = Array.from(document.querySelectorAll('video'));
  let active = videos.find(v => !v.paused && v.readyState >= 2) || videos.find(v => {
    const r = v.getBoundingClientRect();
    return r.width > 80 && r.height > 80 && r.top < window.innerHeight && r.bottom > 0;
  }) || videos[0] || null;

  const pickText = (selectors) => {
    for (const sel of selectors) {
      const els = Array.from(document.querySelectorAll(sel));
      for (const el of els) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        const txt = String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
        if (txt) return txt.slice(0, 160);
      }
    }
    return '';
  };

  const title = pickText([
    '[data-e2e="video-desc"]',
    '[data-e2e="feed-active-video"] [data-e2e="video-desc"]',
    '.video-info-detail .title',
    'h1'
  ]);
  const author = pickText([
    '[data-e2e="feed-video-nickname"]',
    '[data-e2e="video-author-nickname"]',
    '.account-name',
    '[data-e2e="user-info"] span'
  ]);

  let canonicalUrl = location.href;
  const videoLink = Array.from(document.querySelectorAll('a[href*="/video/"]'))
    .map(a => a.href)
    .find(h => /^https:\\/\\/(?:www\\.)?douyin\\.com\\/video\\/\\d+/i.test(h));
  if (/^https:\\/\\/(?:www\\.)?douyin\\.com\\/video\\/\\d+/i.test(location.href)) {
    canonicalUrl = location.href.split('?')[0];
  } else if (videoLink) {
    canonicalUrl = videoLink.split('?')[0];
  }

  const danmakuSet = new Set();
  for (const el of document.querySelectorAll('[class*="danmaku"] span, [data-e2e*="danmaku"], .xg-danmaku span')) {
    const t = String(el.textContent || '').replace(/\\s+/g, ' ').trim();
    if (t && t.length >= 2 && t.length <= 60) danmakuSet.add(t);
    if (danmakuSet.size >= 12) break;
  }

  const bodyText = String(document.body?.innerText || '').slice(0, 2000);
  const captchaDetected = Boolean(
    document.querySelector('[class*="captcha"], #captcha_container, iframe[src*="captcha"]')
    || /请完成.*验证|拖动滑块|安全验证|旋转图片/i.test(bodyText)
  );
  const loginRequired = Boolean(
    document.querySelector('[data-e2e="login-modal"], [class*="login-mask"], [class*="qrcode-login"]')
    || /扫码登录|登录后查看更多/i.test(bodyText)
  );

  return {
    url: location.href,
    canonicalUrl,
    pageTitle: document.title || '',
    title,
    author,
    danmaku: Array.from(danmakuSet),
    hasVideo: Boolean(active),
    paused: active ? Boolean(active.paused) : null,
    muted: active ? Boolean(active.muted) : null,
    currentTime: active ? Number((active.currentTime || 0).toFixed(1)) : 0,
    duration: active && Number.isFinite(active.duration) ? Number(active.duration.toFixed(1)) : 0,
    captchaDetected,
    loginRequired,
  };
})()`;

function buildStoryboardCaptureExpr(seconds = 3, frames = 6) {
  const safeSec = Math.min(12, Math.max(1, Number(seconds) || 3));
  const safeFrames = Math.min(8, Math.max(1, Math.round(Number(frames) || 6)));
  return `(async () => {
    const videos = Array.from(document.querySelectorAll('video'));
    const video = videos.find(v => !v.paused && v.readyState >= 2) || videos.find(v => {
      const r = v.getBoundingClientRect();
      return r.width > 80 && r.height > 80 && r.top < window.innerHeight && r.bottom > 0;
    }) || videos[0] || null;
    if (!video || !video.videoWidth || !video.videoHeight) {
      return { ok: false, reason: 'no_active_video' };
    }
    const cols = ${safeFrames} <= 2 ? ${safeFrames} : (${safeFrames} <= 4 ? 2 : 3);
    const rows = Math.ceil(${safeFrames} / cols);
    const cellW = Math.min(320, Math.max(180, Math.round(video.videoWidth * (240 / Math.max(1, video.videoHeight)))));
    const cellH = Math.round(cellW * (video.videoHeight / Math.max(1, video.videoWidth)));
    const board = document.createElement('canvas');
    board.width = cols * cellW;
    board.height = rows * cellH;
    const ctx = board.getContext('2d');
    if (!ctx) return { ok: false, reason: 'no_2d_ctx' };
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, board.width, board.height);

    const intervalMs = ${safeFrames} > 1 ? Math.round((${safeSec} * 1000) / (${safeFrames} - 1)) : 0;
    let captured = 0;
    try {
      for (let i = 0; i < ${safeFrames}; i += 1) {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const x = col * cellW;
        const y = row * cellH;
        ctx.drawImage(video, x, y, cellW, cellH);
        const secLabel = (video.currentTime || 0).toFixed(1) + 's';
        ctx.fillStyle = 'rgba(15,23,42,0.72)';
        ctx.fillRect(x + 4, y + 4, 48, 18);
        ctx.fillStyle = '#f8fafc';
        ctx.font = '12px sans-serif';
        ctx.fillText(secLabel, x + 8, y + 17);
        captured += 1;
        if (i + 1 < ${safeFrames} && intervalMs > 0) {
          await new Promise((r) => setTimeout(r, intervalMs));
        }
      }
      const dataUrl = board.toDataURL('image/jpeg', 0.72);
      const b64 = dataUrl.split(',')[1] || '';
      return { ok: Boolean(b64), base64: b64, frameCount: captured, width: board.width, height: board.height };
    } catch (err) {
      return { ok: false, reason: String(err && err.message ? err.message : err) };
    }
  })()`;
}

/**
 * 创建专用抖音浏览器 CDP 控制器。
 */
export function createDouyinCdpController({
  stateDir = '',
  getConfig = () => ({}),
  fetchImpl = fetch,
  log = () => {},
} = {}) {
  const profileDir = path.join(stateDir || os.tmpdir(), 'douyin-browser-profile');
  let session = null;
  let lastPageId = '';
  let lastSearchResults = [];
  let launchedBySelf = false;
  let lastError = '';

  function getDebugPort() {
    const p = Number(getConfig()?.debugPort);
    return Number.isInteger(p) && p >= 1024 && p <= 65535 ? p : 9322;
  }

  function baseHttpUrl() {
    return `http://127.0.0.1:${getDebugPort()}`;
  }

  async function probeCdpVersion(timeoutMs = 1200) {
    try {
      const res = await fetchImpl(`${baseHttpUrl()}/json/version`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res || !res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  async function listTargets() {
    const res = await fetchImpl(`${baseHttpUrl()}/json/list`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!res || !res.ok) return [];
    const json = await res.json();
    return Array.isArray(json) ? json : [];
  }

  async function ensureBrowserReady({ openHome = true, pauseOnOpen = true, mute = false } = {}) {
    let ver = await probeCdpVersion(1000);
    if (!ver) {
      const cfg = getConfig() || {};
      const browserBin = detectSystemBrowserBinary(cfg.browserPath || '');
      if (!browserBin) {
        const msg = '未在本机找到 Microsoft Edge 或 Google Chrome，请在设置中指定浏览器可执行文件路径';
        lastError = msg;
        throw new Error(msg);
      }
      fs.mkdirSync(profileDir, { recursive: true });
      const port = getDebugPort();
      const args = [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-features=msEdgeTranslateUI',
      ];
      if (mute || cfg.muteOnLaunch) args.push('--mute-audio');
      if (openHome) args.push(DOUYIN_HOME_URL);

      const child = spawn(browserBin, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.unref();
      launchedBySelf = true;

      for (let i = 0; i < 30; i += 1) {
        await sleep(500);
        ver = await probeCdpVersion(800);
        if (ver) break;
      }
      if (!ver) {
        const msg = `专用浏览器启动后端口 127.0.0.1:${port} 未就绪，请检查调试端口是否被占用`;
        lastError = msg;
        throw new Error(msg);
      }
      log(`[douyin-cdp] 已启动专用浏览器 (${path.basename(browserBin)}, port=${port})`);
    }

    let targets = await listTargets();
    let target = targets.find((t) => t.id === lastPageId && t.type === 'page' && isAllowedDouyinPageUrl(t.url))
      || targets.find((t) => t.type === 'page' && t.url && t.url !== 'about:blank' && isAllowedDouyinPageUrl(t.url))
      || targets.find((t) => t.type === 'page' && isAllowedDouyinPageUrl(t.url));

    if (!target) {
      const newRes = await fetchImpl(`${baseHttpUrl()}/json/new?${encodeURIComponent(DOUYIN_HOME_URL)}`, {
        method: 'PUT',
        signal: AbortSignal.timeout(5000),
      }).catch(() => null);
      if (newRes && newRes.ok) {
        target = await newRes.json().catch(() => null);
      }
      if (!target) {
        targets = await listTargets();
        target = targets.find((t) => t.type === 'page' && isAllowedDouyinPageUrl(t.url));
      }
    }
    if (!target || !target.webSocketDebuggerUrl) {
      throw new Error('专用浏览器未找到可用的抖音标签页（非 douyin.com 标签已被安全隔离）');
    }

    if (!session || session.wsUrl !== target.webSocketDebuggerUrl || session.closed) {
      if (session) session.close();
      session = new CdpSessionClient(target.webSocketDebuggerUrl);
      await session.connect();
      await session.send('Page.enable').catch(() => {});
      await session.send('Runtime.enable').catch(() => {});
    }
    lastPageId = target.id;
    lastError = '';

    if (openHome && (!target.url || target.url === 'about:blank')) {
      await session.send('Page.navigate', { url: DOUYIN_HOME_URL });
      await sleep(1800);
    }
    if (pauseOnOpen) {
      await session.evalJs('document.querySelectorAll("video").forEach(v => { try { v.pause(); } catch {} }); true;').catch(() => {});
    }
    return { ok: true, port: getDebugPort(), browser: ver.Browser || '', targetUrl: target.url || DOUYIN_HOME_URL };
  }

  async function ensureConnectedPage() {
    if (session && !session.closed) return session;
    await ensureBrowserReady({ openHome: true, pauseOnOpen: false });
    return session;
  }

  async function getPageState() {
    const s = await ensureConnectedPage();
    const state = await s.evalJs(PAGE_STATE_EXPR);
    return {
      ok: true,
      ...(state && typeof state === 'object' ? state : {}),
      lastSearchCount: lastSearchResults.length,
    };
  }

  async function navigateAndWait(targetUrl) {
    if (!isAllowedDouyinPageUrl(targetUrl)) {
      throw new Error('安全拦截：专用浏览器仅允许访问 douyin.com 域名');
    }
    const s = await ensureConnectedPage();
    await s.send('Page.navigate', { url: targetUrl });
    await sleep(2200);
    return getPageState();
  }

  async function search(query) {
    const q = String(query ?? '').trim().slice(0, 120);
    if (!q) throw new Error('搜索关键词不能为空');
    const url = `https://www.douyin.com/search/${encodeURIComponent(q)}?type=video`;
    const s = await ensureConnectedPage();
    await s.send('Page.navigate', { url });
    await sleep(2800);
    const items = await s.evalJs(`(() => {
      const anchors = Array.from(document.querySelectorAll('a[href*="/video/"]'));
      const seen = new Set();
      const out = [];
      for (const a of anchors) {
        const m = /^https:\\/\\/(?:www\\.)?douyin\\.com\\/video\\/(\\d+)/i.exec(a.href || '');
        if (!m) continue;
        const cleanUrl = 'https://www.douyin.com/video/' + m[1];
        if (seen.has(cleanUrl)) continue;
        seen.add(cleanUrl);
        const card = a.closest('li, [class*="search"], [data-e2e*="scroll"]') || a.parentElement;
        const text = String((card && card.innerText) || a.innerText || '').replace(/\\s+/g, ' ').trim();
        out.push({
          index: out.length,
          videoId: m[1],
          url: cleanUrl,
          title: text.slice(0, 140) || ('抖音视频 ' + m[1]),
        });
        if (out.length >= 10) break;
      }
      return out;
    })()`);
    lastSearchResults = Array.isArray(items) ? items : [];
    const state = await getPageState().catch(() => ({ url }));
    return {
      ok: true,
      query: q,
      count: lastSearchResults.length,
      results: lastSearchResults,
      state,
    };
  }

  async function openVideo({ index, url } = {}) {
    let targetUrl = '';
    if (url !== undefined && String(url).trim()) {
      targetUrl = normalizeDouyinVideoUrl(url);
      if (!targetUrl) {
        throw new Error('仅支持打开 https://www.douyin.com/video/<数字ID> 公开作品链接');
      }
    } else if (index !== undefined && Number.isInteger(Number(index))) {
      const hit = lastSearchResults[Number(index)];
      if (!hit || !hit.url) {
        throw new Error(`搜索结果中不存在 index=${index}（当前缓存 ${lastSearchResults.length} 条，请先执行搜索）`);
      }
      targetUrl = hit.url;
    } else {
      throw new Error('请提供搜索结果 index 或公开视频 url');
    }
    return navigateAndWait(targetUrl);
  }

  async function pressKey(key, code, keyCode) {
    const s = await ensureConnectedPage();
    await s.evalJs('window.focus(); document.body && document.body.click && (document.activeElement === document.body || true); true;').catch(() => {});
    await s.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
    await s.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
    await sleep(1200);
    return getPageState();
  }

  async function nextVideo() {
    return pressKey('ArrowDown', 'ArrowDown', 40);
  }

  async function previousVideo() {
    return pressKey('ArrowUp', 'ArrowUp', 38);
  }

  async function pause() {
    const s = await ensureConnectedPage();
    await s.evalJs('document.querySelectorAll("video").forEach(v => { try { v.pause(); } catch {} }); true;');
    return getPageState();
  }

  async function play() {
    const s = await ensureConnectedPage();
    await s.evalJs('(() => { const v = document.querySelector("video"); if (v) { v.play().catch(() => {}); } return true; })()');
    await sleep(400);
    return getPageState();
  }

  async function setMuted(muted = true) {
    const s = await ensureConnectedPage();
    const flag = Boolean(muted);
    await s.evalJs(`document.querySelectorAll("video").forEach(v => { v.muted = ${flag ? 'true' : 'false'}; }); true;`);
    return getPageState();
  }

  async function observeVideo({ seconds = 3, frames = 6 } = {}) {
    const s = await ensureConnectedPage();
    const state = await getPageState();
    let cap = null;
    try {
      cap = await s.evalJs(buildStoryboardCaptureExpr(seconds, frames), { timeoutMs: 25000 });
    } catch {}
    let storyboardBase64 = cap?.ok && cap.base64 ? cap.base64 : '';
    let frameCount = cap?.ok ? Number(cap.frameCount) || 1 : 0;
    let fallbackScreenshot = false;

    if (!storyboardBase64) {
      const shot = await s.send('Page.captureScreenshot', { format: 'jpeg', quality: 72 }, 15000);
      storyboardBase64 = String(shot?.data || '');
      frameCount = 1;
      fallbackScreenshot = true;
    }

    return {
      ok: true,
      state,
      storyboardBase64,
      mimeType: 'image/jpeg',
      frameCount,
      fallbackScreenshot,
    };
  }

  async function getRuntimeStatus() {
    const ver = await probeCdpVersion(600);
    const connected = Boolean(ver);
    let state = null;
    if (connected) {
      try {
        const targets = await listTargets();
        const target = targets.find((t) => t.type === 'page' && isAllowedDouyinPageUrl(t.url));
        if (target && target.webSocketDebuggerUrl) {
          if (!session || session.wsUrl !== target.webSocketDebuggerUrl || session.closed) {
            if (session) session.close();
            session = new CdpSessionClient(target.webSocketDebuggerUrl);
            await session.connect(3000);
            lastPageId = target.id;
          }
          state = await session.evalJs(PAGE_STATE_EXPR, { timeoutMs: 3000 }).catch(() => null);
        }
      } catch {}
    } else if (session) {
      session.close();
      session = null;
    }
    const browserBin = detectSystemBrowserBinary(getConfig()?.browserPath || '');
    return {
      connected,
      launchedBySelf,
      debugPort: getDebugPort(),
      browserAvailable: Boolean(browserBin),
      browserName: browserBin ? path.basename(browserBin) : '',
      profileDir,
      lastError,
      state,
    };
  }

  async function closeBrowser() {
    try {
      if (session && !session.closed) {
        await session.send('Browser.close', {}, 3000).catch(() => {});
      } else {
        const ver = await probeCdpVersion(800);
        if (ver?.webSocketDebuggerUrl) {
          const tmp = new CdpSessionClient(ver.webSocketDebuggerUrl);
          await tmp.connect(3000);
          await tmp.send('Browser.close', {}, 3000).catch(() => {});
          tmp.close();
        }
      }
    } catch {}
    if (session) {
      session.close();
      session = null;
    }
    launchedBySelf = false;
    return { ok: true };
  }

  return {
    ensureBrowserReady,
    getRuntimeStatus,
    getPageState,
    search,
    openVideo,
    nextVideo,
    previousVideo,
    pause,
    play,
    setMuted,
    observeVideo,
    closeBrowser,
  };
}
