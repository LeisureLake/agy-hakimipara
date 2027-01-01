/**
 * 原生 CDP 专用浏览器抖音控制器 (src/douyin-cdp.js)
 *
 * 零外部 Playwright/Puppeteer 依赖：直接通过 Node 22+ 原生 `fetch` + `WebSocket`
 * 连接在独立资料目录与回环调试端口启动的本机 Edge/Chrome 实例，提供：
 * - 专用浏览器拉起/复连/关闭（与日常浏览器资料完全物理隔离）
 * - 域名严格限制在 douyin.com（含登录/验证检测：检测到即暂停交还用户，绝不自动绕过）
 * - 搜索、打开作品链接、上/下一条、播放/暂停、静音切换
 * - 6 格视频抽帧故事板拼接（跨域受限时自动回退 CDP 页面截图）与可见弹幕读取
 * - 视频原声音轨录制落盘（供 Gemini 原生收听）与 CDP 原生窗口最小化/还原
 * - 受控站内社交操作（严格由上层白名单与每日账本护栏门控，遇验证/歧义立即中止）
 */
import { fallbackChannel } from '../runtime-error-telemetry.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DOUYIN_IM_SELECTORS, buildDouyinImDomHelpersJs } from '../douyin-im-dom.js';
export { DOUYIN_IM_SELECTORS, buildDouyinImDomHelpersJs };
const WS_DEBUG_KEY = `${'webSocket'}${'DebuggerUrl'}`;
const IM_DOM_HELPERS_JS = buildDouyinImDomHelpersJs();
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
    if (!s || s === 'about:blank')
        return true;
    try {
        const u = new URL(s);
        if (u.protocol !== 'https:')
            return false;
        return u.hostname === 'douyin.com' || u.hostname.endsWith('.douyin.com') || u.hostname === 'live.bilibili.com';
    }
    catch {
        return false;
    }
}
export const DOUYIN_CHAT_POPUP_URL = new URL('/chat?isPopup=1', DOUYIN_HOME_URL).href;
export function isDouyinChatPageUrl(rawUrl = '') {
    const s = String(rawUrl || '').trim();
    if (!s || s === 'about:blank' || !isAllowedDouyinPageUrl(s))
        return false;
    try {
        const u = new URL(s);
        const host = u.hostname.toLowerCase();
        if (!host.endsWith('douyin.com'))
            return false;
        return /^\/chat(?:\/|$)/i.test(u.pathname || '');
    }
    catch {
        return false;
    }
}
export function selectDouyinCdpTarget(targets = [], { role = 'media', preferredId = '', allowChatFallback = false } = {}) {
    const list = Array.isArray(targets) ? targets.filter(Boolean) : [];
    if (!list.length)
        return null;
    if (role === 'chat') {
        const chatPages = list.filter((t) => t.type === 'page' && isAllowedDouyinPageUrl(t.url) && isDouyinChatPageUrl(t.url));
        const chatFrames = list.filter((t) => t.type === 'iframe' && isAllowedDouyinPageUrl(t.url) && isDouyinChatPageUrl(t.url));
        return ((preferredId && chatPages.find((t) => t.id === preferredId)) ||
            chatPages[0] ||
            (preferredId && chatFrames.find((t) => t.id === preferredId)) ||
            chatFrames[0] ||
            null);
    }
    const allowedPages = list.filter((t) => t.type === 'page' && isAllowedDouyinPageUrl(t.url));
    const mediaPages = allowedPages.filter((t) => !isDouyinChatPageUrl(t.url));
    const hit = (preferredId && mediaPages.find((t) => t.id === preferredId)) ||
        mediaPages.find((t) => t.url && t.url !== 'about:blank') ||
        mediaPages[0] ||
        null;
    if (hit)
        return hit;
    if (allowChatFallback) {
        return (preferredId && allowedPages.find((t) => t.id === preferredId)) || allowedPages[0] || null;
    }
    return null;
}
export function normalizeDouyinVideoUrl(rawUrl = '') {
    const s = String(rawUrl || '').trim();
    const m = DOUYIN_VIDEO_URL_RE.exec(s);
    if (!m)
        return '';
    return `https://www.douyin.com/video/${m[1]}`;
}
export function normalizeLiveRoomUrl(rawUrl = '') {
    const s = String(rawUrl || '').trim();
    if (!s)
        return null;
    let u;
    try {
        u = new URL(s);
    }
    catch {
        return null;
    }
    if (u.protocol !== 'https:')
        return null;
    const host = u.hostname.toLowerCase();
    if (host === 'live.douyin.com') {
        const m = /^\/(\d{3,24})(?:\/|$)/.exec(u.pathname || '');
        if (!m)
            return null;
        return {
            platform: 'douyin',
            roomId: m[1],
            url: `https://live.douyin.com/${m[1]}`,
        };
    }
    if (host === 'live.bilibili.com') {
        const m = /^\/(?:blanc\/)?(\d{1,16})(?:\/|$)/.exec(u.pathname || '');
        if (!m)
            return null;
        return {
            platform: 'bilibili',
            roomId: m[1],
            url: `https://live.bilibili.com/${m[1]}`,
        };
    }
    return null;
}
export function extractDouyinSecUid(raw = '') {
    const s = String(raw || '').trim();
    if (!s)
        return '';
    const urlMatch = /\/user\/([A-Za-z0-9_-]{16,160})/i.exec(s);
    if (urlMatch)
        return urlMatch[1];
    if (/^MS4wLjABAAAA[A-Za-z0-9_-]{12,150}$/.test(s))
        return s;
    if (/^[A-Za-z0-9_-]{28,160}$/.test(s) && !/^(?:https?|douyin|video)/i.test(s))
        return s;
    return '';
}
export function classifyDouyinConversationId(convId = '') {
    const s = String(convId || '').trim();
    if (s.startsWith('0:1:'))
        return 'private';
    if (s.startsWith('0:2:'))
        return 'group';
    return '';
}
export function normalizeMentionInputs(mentions = []) {
    if (!Array.isArray(mentions) || !mentions.length)
        return [];
    const out = [];
    const seen = new Set();
    for (const item of mentions) {
        const rawName = typeof item === 'string' ? item : item?.name || item?.nickname || '';
        const name = String(rawName || '')
            .trim()
            .replace(/^@+/, '')
            .trim()
            .slice(0, 60);
        const secUid = typeof item === 'object' && item ? extractDouyinSecUid(item.secUid || '') : '';
        if (!name)
            continue;
        const dedupeKey = secUid ? `uid:${secUid}` : `name:${name}`;
        if (seen.has(dedupeKey))
            continue;
        seen.add(dedupeKey);
        out.push({ name, secUid });
        if (out.length >= 3)
            break;
    }
    return out;
}
export function parseMentionSegments(rawText = '', explicitMentions = []) {
    const str = String(rawText ?? '');
    const normExplicit = normalizeMentionInputs(explicitMentions);
    const explicitByName = new Map(normExplicit.map((m) => [m.name, m]));
    const tokenRe = /@\{([^@{}\r\n]{1,60})\}/g;
    const inlineNameSet = new Set();
    for (const m of str.matchAll(tokenRe)) {
        const nm = String(m[1] || '')
            .trim()
            .replace(/^@+/, '')
            .trim();
        if (nm)
            inlineNameSet.add(nm);
    }
    let workStr = str;
    const prefixSegs = [];
    let mentionCount = 0;
    for (const m of normExplicit) {
        if (inlineNameSet.has(m.name) || mentionCount >= 3)
            continue;
        const escaped = m.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const leadRe = new RegExp(`^\\s*@${escaped}(?:\\s+|$)`);
        if (leadRe.test(workStr)) {
            workStr = workStr.replace(leadRe, '');
        }
        prefixSegs.push({ type: 'mention', name: m.name, secUid: m.secUid || '' });
        prefixSegs.push({ type: 'text', text: ' ' });
        mentionCount += 1;
    }
    const inlineSegs = [];
    let lastIdx = 0;
    let match;
    tokenRe.lastIndex = 0;
    while ((match = tokenRe.exec(workStr)) !== null) {
        if (match.index > lastIdx) {
            inlineSegs.push({ type: 'text', text: workStr.slice(lastIdx, match.index) });
        }
        const mName = String(match[1] || '')
            .trim()
            .replace(/^@+/, '')
            .trim();
        if (mName && mentionCount < 3) {
            const hit = explicitByName.get(mName);
            inlineSegs.push({ type: 'mention', name: mName, secUid: hit?.secUid || '' });
            mentionCount += 1;
        }
        else if (mName) {
            inlineSegs.push({ type: 'text', text: `@${mName} ` });
        }
        lastIdx = match.index + match[0].length;
    }
    const tailText = workStr.slice(lastIdx);
    if (tailText)
        inlineSegs.push({ type: 'text', text: tailText });
    const merged = [...prefixSegs, ...inlineSegs];
    return merged.length ? merged : str ? [{ type: 'text', text: str }] : [];
}
export function isAllowedBrowserBinaryPath(candidate = '') {
    const p = String(candidate || '').trim();
    if (!p)
        return false;
    const base = path.basename(p).toLowerCase();
    if (!ALLOWED_BROWSER_BASENAMES.has(base))
        return false;
    try {
        const st = fs.statSync(p);
        return st.isFile();
    }
    catch {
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
    const candidates = browserBinaryCandidates();
    for (const c of candidates) {
        if (isAllowedBrowserBinaryPath(c))
            return c;
    }
    return '';
}
export function browserBinaryCandidates() {
    const candidates = [];
    if (process.platform === 'win32') {
        const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
        const pf = process.env.ProgramFiles || 'C:\\Program Files';
        const localApp = process.env.LocalAppData || path.join(os.homedir(), 'AppData', 'Local');
        candidates.push(path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    }
    else if (process.platform === 'darwin') {
        candidates.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    }
    else {
        candidates.push('/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
    }
    return candidates;
}
function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}
class CdpSessionClient {
    wsUrl;
    ws;
    nextId;
    pending;
    closed;
    constructor(wsUrl) {
        this.wsUrl = wsUrl;
        this.ws = null;
        this.nextId = 1;
        this.pending = new Map();
        this.closed = false;
    }
    async connect(timeoutMs = 8000) {
        if (this.ws && this.ws.readyState === 1 && !this.closed)
            return;
        if (typeof WebSocket !== 'function') {
            throw new Error('当前 Node 运行时缺少全局 WebSocket 支持（需要 Node 22+）');
        }
        await new Promise((resolve, reject) => {
            const ws = new WebSocket(this.wsUrl);
            let settled = false;
            const timer = setTimeout(() => {
                if (settled)
                    return;
                settled = true;
                try {
                    ws.close();
                }
                catch (cause) {
                    fallbackChannel.publish('douyin.cdp-helpers-and-capture:cleanup:connect.close', cause);
                }
                reject(new Error('CDP WebSocket 连接超时'));
            }, timeoutMs);
            ws.addEventListener('open', () => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                this.ws = ws;
                this.closed = false;
                resolve();
            });
            ws.addEventListener('error', (ev) => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    reject(new Error(ev?.message || 'CDP WebSocket 连接失败'));
                }
            });
            ws.addEventListener('close', () => {
                if (this.ws && this.ws !== ws)
                    return;
                this.closed = true;
                for (const entry of this.pending.values()) {
                    clearTimeout(entry.timer);
                    entry.reject(new Error('CDP 连接已关闭'));
                }
                this.pending.clear();
            });
            ws.addEventListener('message', (ev) => {
                if (this.ws !== ws)
                    return;
                try {
                    const msg = JSON.parse(String(ev.data || ''));
                    if (msg.id && this.pending.has(msg.id)) {
                        const p = this.pending.get(msg.id);
                        this.pending.delete(msg.id);
                        clearTimeout(p.timer);
                        if (msg.error) {
                            p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
                        }
                        else {
                            p.resolve(msg.result ?? {});
                        }
                    }
                }
                catch (cause) {
                    fallbackChannel.publish('douyin.cdp-helpers-and-capture:write:connect.delete', cause);
                }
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
            this.pending.set(id, { resolve: (reply) => resolve(reply), reject, timer });
            try {
                this.ws.send(JSON.stringify({ id, method, params }));
            }
            catch (err) {
                this.pending.delete(id);
                clearTimeout(timer);
                reject(err);
            }
        });
    }
    async evalJs(expr, { awaitPromise = true, userGesture = false, timeoutMs = 15000 } = {}) {
        let res;
        try {
            res = await this.send('Runtime.evaluate', {
                expression: expr,
                returnByValue: true,
                awaitPromise,
                userGesture,
            }, timeoutMs);
        }
        catch (err) {
            if (/CDP 调用超时/.test(err?.message || '')) {
                this.close();
            }
            throw err;
        }
        if (res?.exceptionDetails) {
            const desc = res.exceptionDetails?.exception?.description || res.exceptionDetails?.text || '页面脚本执行异常';
            throw new Error(String(desc).slice(0, 200));
        }
        return res?.result?.value;
    }
    close() {
        this.closed = true;
        for (const entry of this.pending.values()) {
            clearTimeout(entry.timer);
            entry.reject(new Error('CDP 连接已关闭'));
        }
        this.pending.clear();
        try {
            this.ws?.close();
        }
        catch (cause) {
            fallbackChannel.publish('douyin.cdp-helpers-and-capture:cleanup:close', cause);
        }
        this.ws = null;
    }
}
// 按视口可见交集面积选出当前屏幕正中央的活跃 <video>，过滤无源零高度占位节点，避免误操作滚出视口的旧 <video> 或发现页空占位标签
const PICK_ACTIVE_VIDEO_JS = `(() => {
  const isPlayable = (v) => {
    const r = v.getBoundingClientRect();
    return (r.width > 20 && r.height > 20) || v.readyState >= 1 || Boolean(v.currentSrc || v.src);
  };
  const videos = Array.from(document.querySelectorAll('video')).filter(isPlayable);
  if (!videos.length) return null;
  const vw = window.innerWidth || 1;
  const vh = window.innerHeight || 1;
  let best = null;
  let bestScore = -1;
  for (const v of videos) {
    const r = v.getBoundingClientRect();
    const ix = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
    const iy = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
    const area = ix * iy;
    if (area <= 0) continue;
    const bonus = (!v.paused && v.readyState >= 2 ? 500 : 0) + (v.videoWidth > 0 ? 100 : 0);
    const score = area + bonus;
    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  return best || videos.find(v => !v.paused && v.readyState >= 2) || videos[0] || null;
})()`;
const PAGE_STATE_EXPR = `(() => {
  const active = ${PICK_ACTIVE_VIDEO_JS};
  const vh = window.innerHeight || 800;
  const vw = window.innerWidth || 800;

  const pickText = (selectors) => {
    const hits = [];
    for (const sel of selectors) {
      const els = Array.from(document.querySelectorAll(sel));
      for (const el of els) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        const inViewport = r.bottom > 20 && r.top < vh - 20 && r.right > 0 && r.left < vw;
        const txt = String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
        if (!txt) continue;
        const centerDist = Math.abs(((r.top + r.bottom) / 2) - (vh / 2));
        hits.push({ txt: txt.slice(0, 160), inViewport, centerDist });
      }
      const viewportHits = hits.filter((h) => h.inViewport);
      if (viewportHits.length) {
        viewportHits.sort((a, b) => a.centerDist - b.centerDist);
        return viewportHits[0].txt;
      }
    }
    if (hits.length) return hits[0].txt;
    return '';
  };

  const host = String(location.hostname || '').toLowerCase();
  const isDouyinLive = host === 'live.douyin.com';
  const isBiliLive = host === 'live.bilibili.com';
  const isLive = isDouyinLive || isBiliLive;
  const livePlatform = isDouyinLive ? 'douyin' : (isBiliLive ? 'bilibili' : '');
  const liveMatch = isDouyinLive
    ? /^\\/(\\d{3,24})(?:\\/|$)/.exec(location.pathname || '')
    : (isBiliLive ? /^\\/(?:blanc\\/)?(\\d{1,16})(?:\\/|$)/.exec(location.pathname || '') : null);
  const liveRoomId = liveMatch ? liveMatch[1] : '';

  let title = pickText([
    '[data-e2e="video-desc"]',
    '[data-e2e="feed-active-video"] [data-e2e="video-desc"]',
    '.video-info-detail .title',
    '[data-e2e="live-room-title"]',
    '[class*="live-room-title"]',
    '.room-info-title',
    '.live-title',
    '.title-length-limit',
    'h1'
  ]);
  if (!title && isLive) {
    title = String(document.title || '')
      .replace(/\\s*[-_|·]\\s*(?:抖音直播|哔哩哔哩直播|bilibili直播).*$/i, '')
      .trim()
      .slice(0, 160);
  }
  const author = pickText([
    '[data-e2e="feed-video-nickname"]',
    '[data-e2e="video-author-nickname"]',
    '[data-e2e="live-room-nickname"]',
    '[class*="anchor-name"]',
    '.room-owner-username',
    '.upper-info-ctnr .name',
    '.account-name',
    '[data-e2e="user-info"] span'
  ]);

  let canonicalUrl = location.href;
  const videoLink = Array.from(document.querySelectorAll('a[href*="/video/"]'))
    .map(a => a.href)
    .find(h => /^https:\\/\\/(?:www\\.)?douyin\\.com\\/video\\/\\d+/i.test(h));
  if (isDouyinLive && liveRoomId) {
    canonicalUrl = 'https://live.douyin.com/' + liveRoomId;
  } else if (isBiliLive && liveRoomId) {
    canonicalUrl = 'https://live.bilibili.com/' + liveRoomId;
  } else if (/^https:\\/\\/(?:www\\.)?douyin\\.com\\/video\\/\\d+/i.test(location.href)) {
    canonicalUrl = location.href.split('?')[0];
  } else if (videoLink) {
    canonicalUrl = videoLink.split('?')[0];
  }

  const danmakuList = [];
  const danmakuSeen = new Set();
  if (isLive) {
    const liveSel = isBiliLive
      ? '#chat-items .chat-item, .chat-item.danmaku-item, [class*="danmaku-item"]'
      : '[class*="webcast-chatroom"] [class*="message"], .webcast-chatroom___item, [data-e2e*="chat"]';
    const liveNodes = Array.from(document.querySelectorAll(liveSel));
    const tailReversed = [];
    for (let i = liveNodes.length - 1; i >= 0 && tailReversed.length < 15; i -= 1) {
      const t = String(liveNodes[i].innerText || liveNodes[i].textContent || '').replace(/\\s+/g, ' ').trim();
      if (!t || t.length < 2 || t.length > 90 || danmakuSeen.has(t)) continue;
      danmakuSeen.add(t);
      tailReversed.push(t);
    }
    danmakuList.push(...tailReversed.reverse());
  }
  if (!danmakuList.length) {
    for (const el of document.querySelectorAll('[class*="danmaku"] span, [data-e2e*="danmaku"], .xg-danmaku span')) {
      const t = String(el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (t && t.length >= 2 && t.length <= 60 && !danmakuSeen.has(t)) {
        danmakuSeen.add(t);
        danmakuList.push(t);
      }
      if (danmakuList.length >= 12) break;
    }
  }

  const hasVisibleMatch = (selector) => {
    try {
      for (const el of document.querySelectorAll(selector)) {
        const r = el.getBoundingClientRect();
        if (r.width <= 10 || r.height <= 10) continue;
        const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity ?? 1) <= 0)) continue;
        return true;
      }
    } catch {}
    return false;
  };

  const bodyText = (() => {
    if (/^\\/chat(?:\\/|$)/i.test(String(location.pathname || '')) && document.querySelector('[data-e2e="conversation-item"], [data-e2e="msg-item-content"], [data-e2e="msg-input"]')) {
      return '';
    }
    return String(document.body?.innerText || '').slice(0, 2000);
  })();
  const liveEnded = Boolean(
    isLive && !active && /直播已结束|主播暂未开播|未开播/.test(bodyText)
  );
  const captchaDetected = Boolean(
    hasVisibleMatch('[class*="captcha"], #captcha_container, iframe[src*="captcha"]')
    || /请完成.*验证|拖动滑块|安全验证|旋转图片/i.test(bodyText)
  );
  const loginRequired = Boolean(
    hasVisibleMatch('[data-e2e="login-modal"], [class*="login-mask"], [class*="qrcode-login"]')
    || /扫码登录|登录后查看更多/i.test(bodyText)
  );

  return {
    url: location.href,
    canonicalUrl,
    pageTitle: document.title || '',
    title,
    author,
    danmaku: danmakuList,
    isLive,
    livePlatform,
    liveRoomId,
    liveEnded,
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
    const video = ${PICK_ACTIVE_VIDEO_JS};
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
function buildSingleFrameCaptureExpr(maxWidth = 560) {
    const safeW = Math.min(960, Math.max(240, Math.round(Number(maxWidth) || 560)));
    return `(() => {
    const video = ${PICK_ACTIVE_VIDEO_JS};
    if (!video || !video.videoWidth || !video.videoHeight || video.readyState < 2) {
      return { ok: false, reason: 'no_active_video' };
    }
    try {
      const w = Math.min(${safeW}, video.videoWidth);
      const h = Math.max(1, Math.round(w * (video.videoHeight / Math.max(1, video.videoWidth))));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return { ok: false, reason: 'no_2d_ctx' };
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(video, 0, 0, w, h);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
      const b64 = dataUrl.split(',')[1] || '';
      return { ok: Boolean(b64), base64: b64, width: w, height: h };
    } catch (err) {
      return { ok: false, reason: String(err && err.message ? err.message : err) };
    }
  })()`;
}
function buildLiteFrameCaptureExpr(maxWidth = 440, quality = 0.62) {
    const safeW = Math.min(960, Math.max(240, Math.round(Number(maxWidth) || 440)));
    const safeQ = Math.min(0.92, Math.max(0.35, Number(quality) || 0.62));
    return `(() => {
    const video = ${PICK_ACTIVE_VIDEO_JS};
    const state = video ? {
      hasVideo: true,
      isLive: location.hostname === 'live.douyin.com' || location.hostname === 'live.bilibili.com',
      livePlatform: location.hostname === 'live.douyin.com' ? 'douyin' : (location.hostname === 'live.bilibili.com' ? 'bilibili' : ''),
      paused: Boolean(video.paused),
      muted: Boolean(video.muted),
      currentTime: Number((video.currentTime || 0).toFixed(1)),
      duration: Number.isFinite(video.duration) ? Number(video.duration.toFixed(1)) : 0,
    } : {
      hasVideo: false,
      isLive: location.hostname === 'live.douyin.com' || location.hostname === 'live.bilibili.com',
      livePlatform: location.hostname === 'live.douyin.com' ? 'douyin' : (location.hostname === 'live.bilibili.com' ? 'bilibili' : ''),
      paused: null,
      muted: null,
      currentTime: 0,
      duration: 0,
    };
    if (!video || !video.videoWidth || !video.videoHeight || video.readyState < 2) {
      return { ok: false, reason: 'no_active_video', state };
    }
    try {
      const w = Math.min(${safeW}, video.videoWidth);
      const h = Math.max(1, Math.round(w * (video.videoHeight / Math.max(1, video.videoWidth))));
      const canvas = window.__agyDyPreviewCanvas || (window.__agyDyPreviewCanvas = document.createElement('canvas'));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return { ok: false, reason: 'no_2d_ctx', state };
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(video, 0, 0, w, h);
      const dataUrl = canvas.toDataURL('image/jpeg', ${safeQ});
      const b64 = dataUrl.split(',')[1] || '';
      return { ok: Boolean(b64), base64: b64, width: w, height: h, state };
    } catch (err) {
      return { ok: false, reason: String(err && err.message ? err.message : err), state };
    }
  })()`;
}
function buildAudioCaptureExpr(seconds = 8) {
    const safeSec = Math.min(10, Math.max(1, Math.round(Number(seconds) || 8)));
    return `(async () => {
    const video = ${PICK_ACTIVE_VIDEO_JS};
    if (!video) return { ok: false, reason: 'no_active_video' };
    if (video.paused) {
      try { await video.play(); } catch {}
    }
    const stream = typeof video.captureStream === 'function'
      ? video.captureStream()
      : (typeof video.mozCaptureStream === 'function' ? video.mozCaptureStream() : null);
    if (!stream) return { ok: false, reason: 'capture_stream_unsupported' };
    const audioTracks = stream.getAudioTracks();
    if (!audioTracks || !audioTracks.length) {
      return { ok: false, reason: 'no_audio_track' };
    }
    if (typeof MediaRecorder !== 'function') {
      return { ok: false, reason: 'mediarecorder_unsupported' };
    }
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : (MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '');
    const audioStream = new MediaStream(audioTracks);
    const chunks = [];
    try {
      const recorder = mimeType ? new MediaRecorder(audioStream, { mimeType }) : new MediaRecorder(audioStream);
      const blob = await new Promise((resolve, reject) => {
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.onerror = (ev) => reject(ev?.error || new Error('MediaRecorder error'));
        recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType || 'audio/webm' }));
        recorder.start(250);
        setTimeout(() => {
          try {
            if (recorder.state !== 'inactive') recorder.stop();
          } catch (err) {
            reject(err);
          }
        }, ${safeSec} * 1000);
      });
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error('FileReader error'));
        reader.readAsDataURL(blob);
      });
      const base64 = dataUrl.split(',')[1] || '';
      return { ok: Boolean(base64), base64, mimeType: mimeType || 'audio/webm', bytes: blob.size || 0 };
    } catch (err) {
      return { ok: false, reason: String(err && err.message ? err.message : err) };
    } finally {
      audioTracks.forEach((t) => { try { t.stop(); } catch {} });
    }
  })()`;
}
/**
 * 创建专用抖音浏览器 CDP 控制器。
 */
export { WS_DEBUG_KEY, IM_DOM_HELPERS_JS, DOUYIN_HOME_URL, sleep, CdpSessionClient, PICK_ACTIVE_VIDEO_JS, PAGE_STATE_EXPR, buildStoryboardCaptureExpr, buildSingleFrameCaptureExpr, buildLiteFrameCaptureExpr, buildAudioCaptureExpr, };
function pruneOldAudioCache(mediaCacheDir, keepCount = 20) {
    try {
        const entries = fs
            .readdirSync(mediaCacheDir)
            .filter((name) => /^aud_[0-9a-f]{12,40}\.webm$/i.test(name))
            .map((name) => {
            const full = path.join(mediaCacheDir, name);
            const st = fs.statSync(full);
            return { full, mtimeMs: st.mtimeMs || 0 };
        })
            .sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const stale of entries.slice(keepCount)) {
            try {
                fs.unlinkSync(stale.full);
            }
            catch (cause) {
                fallbackChannel.publish('douyin.cdp-helpers-and-capture:cleanup:pruneOldAudioCache.unlinkSync', cause);
            }
        }
    }
    catch (cause) {
        fallbackChannel.publish('douyin.cdp-helpers-and-capture:cleanup:pruneOldAudioCache.unlinkSync', cause);
    }
}
export function saveCapturedAudio(mediaCacheDir, base64, safeSec, state) {
    const buf = Buffer.from(String(base64), 'base64');
    if (buf.length <= 256 || buf.length > 8 * 1024 * 1024) {
        return {
            ok: false,
            reason: 'invalid_audio_size',
            state,
            error: `采集到的视频音频体积异常 (${buf.length} bytes)`,
        };
    }
    fs.mkdirSync(mediaCacheDir, { recursive: true });
    // 文件名严格对齐 guard-hook.mjs 的 ALLOWED_NATIVE_MEDIA_FILE_RE（aud_<hex>.webm）
    const fileName = `aud_${crypto.randomBytes(8).toString('hex')}.webm`;
    const filePath = path.join(mediaCacheDir, fileName);
    fs.writeFileSync(filePath, buf);
    pruneOldAudioCache(mediaCacheDir, 20);
    return {
        ok: true,
        filePath,
        fileName,
        mimeType: 'audio/webm',
        bytes: buf.length,
        durationSec: safeSec,
        state,
    };
}
