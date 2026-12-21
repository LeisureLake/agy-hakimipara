/**
 * 小黑盒（Heybox）社区核心客户端 (src/heybox-client.js)
 *
 * 移植自 lumingfei004/dph-heybox (MIT)，适配 AGY哈基米控制台（agy-hakimipara）：
 * - Web 端 hkey / _rnd 请求签名
 * - 扫码登录与手动 Cookie 凭据管理（严格单一来源不混用账号，mode: 0o600 原子落盘，永不回显）
 * - 串行限速（500ms）+ 全任务总超时预算（deadlineMs）+ 401/403/429/验证码熔断
 * - 严格配额硬门控（0 = 禁止操作，并发状态锁，请求失败自动回滚配额）
 * - 内容喜好合并后统一屏蔽词过滤 + 0-Token 共享记忆联动 + 主人 ID 识别与白名单私信
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { qrcode as createQrCode } from './vendor/qrcode.js';

export const HEYBOX_API_BASE = 'https://api.xiaoheihe.cn';
export const HEYBOX_WEB_BASE = 'https://www.xiaoheihe.cn';

export const ALPHABET = 'AB45STUVWZEFGJ6CH01D237IXYPQRKLMN89';
export const HMAC_SALT = 'Z7mFG4tQp9Ws2LxB8H';

export const BASE_PARAMS = Object.freeze({
  os_type: 'web',
  app: 'heybox',
  client_type: 'web',
  version: '999.0.4',
  web_version: '3.0',
  x_client_type: 'web',
  x_app: 'heybox_website',
  x_os_type: 'Windows',
  device_info: 'Chrome',
  device_id: '2c2fef8385ccef915e3b3caf94e3aa06',
});

const AUTH_STATUS = new Set(['relogin', 'not_login', 'need_login', 'login_required', 'need_google_check']);
const CAPTCHA_STATUS = new Set(['show_captcha', 'need_captcha']);

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const dbl = (v) => ((v << 1) ^ (v & 128 ? 27 : 0)) & 255;
const three = (v) => dbl(v) ^ v;
const nine = (v) => three(dbl(v));
const eleven = (v) => nine(three(dbl(v)));
const thirteen = (v) => eleven(v) ^ nine(v) ^ three(v);

function mix4(a, b, c, d) {
  return [
    thirteen(a) ^ eleven(b) ^ nine(c) ^ three(d),
    three(a) ^ thirteen(b) ^ eleven(c) ^ nine(d),
    nine(a) ^ three(b) ^ thirteen(c) ^ eleven(d),
    eleven(a) ^ nine(b) ^ three(c) ^ thirteen(d),
  ];
}

function mapChars(value, alphabet) {
  let out = '';
  for (const ch of value) out += alphabet[ch.charCodeAt(0) % alphabet.length];
  return out;
}

export function computeHkey(reqPath, timestamp, nonce) {
  const norm = '/' + String(reqPath).split('/').filter(Boolean).join('/') + '/';
  const comps = [
    mapChars(String(timestamp), ALPHABET.slice(0, -2)),
    mapChars(norm, ALPHABET),
    mapChars(nonce, ALPHABET),
  ];
  const max = Math.max(...comps.map((c) => c.length));
  let interleaved = '';
  for (let k = 0; k < max; k += 1) {
    for (const c of comps) if (k < c.length) interleaved += c[k];
  }
  const digest = md5(interleaved.slice(0, 20));
  const tail = [...digest.slice(-6)].map((c) => c.charCodeAt(0));
  const mixed = [...mix4(tail[0], tail[1], tail[2], tail[3]), tail[4], tail[5]];
  const checksum = String(mixed.reduce((a, b) => a + b, 0) % 100).padStart(2, '0');
  const prefix = mapChars(digest.slice(0, 5), ALPHABET.slice(0, -4));
  return prefix + checksum;
}

export function makeNonce(timestamp = Math.floor(Date.now() / 1000)) {
  return md5(`${timestamp}${Date.now()}${Math.random()}`).toUpperCase();
}

export function rndSignature(nonce, time) {
  const message = `${HMAC_SALT}${nonce}${time}:${nonce}`;
  return '15:' + crypto.createHmac('sha256', HMAC_SALT).update(message).digest('hex');
}

export function signParams(reqPath, { timestamp, nonce, workshop = false } = {}) {
  const t = timestamp ?? Math.floor(Date.now() / 1000);
  const n = nonce ?? makeNonce(t);
  const out = { hkey: computeHkey(reqPath, t, n), _time: t, nonce: n };
  if (workshop) out._rnd = rndSignature(n, t);
  return out;
}

export class HeyboxError extends Error {
  constructor(message, code = 'api', extra = {}) {
    super(message);
    this.name = 'HeyboxError';
    this.code = code;
    this.extra = extra;
  }
}

export function parseCookieString(raw) {
  const out = {};
  if (!raw) return out;
  if (typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (k && v != null) out[String(k).trim()] = String(v).trim();
    }
  } else {
    for (const pair of String(raw).split(';')) {
      const idx = pair.indexOf('=');
      if (idx <= 0) continue;
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      if (name) out[name] = value;
    }
  }
  if (out.user_pkey && !out.pkey) out.pkey = out.user_pkey;
  if (out.pkey && !out.user_pkey) out.user_pkey = out.pkey;
  if (out.user_heybox_id && !out.heybox_id) out.heybox_id = out.user_heybox_id;
  if (out.heybox_id && !out.user_heybox_id) out.user_heybox_id = out.heybox_id;
  return out;
}

export function mergeSetCookies(cookies, setCookies) {
  for (const raw of setCookies || []) {
    const first = String(raw).split(';')[0];
    const idx = first.indexOf('=');
    if (idx <= 0) continue;
    const name = first.slice(0, idx).trim();
    const value = first.slice(idx + 1).trim();
    if (name) cookies[name] = value;
  }
  return cookies;
}

export function extractHeyboxLinkId(input) {
  const s = String(input ?? '').trim();
  if (!s) return '';
  // 纯数字旧版 link_id（如 197123602）或手机 App 分享的新版十六进制/字母数字 link_id（如 0a7c73026a01）
  if (/^\d{4,20}$/.test(s) || /^(?=.*\d)[a-f0-9]{8,24}$/i.test(s)) return s;
  const m1 = s.match(/\/link\/([a-z0-9_-]{4,32})/i);
  if (m1) return m1[1];
  const m2 = s.match(/[?&]link_id=([a-z0-9_-]{4,32})/i);
  if (m2) return m2[1];
  return '';
}

function beijingDateStr(date = new Date()) {
  const utcMs = date.getTime() + 8 * 3600 * 1000;
  return new Date(utcMs).toISOString().slice(0, 10);
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/** 严格解析每日限额：<= 0 视为 0（禁止操作，绝不取消上限） */
export function parseStrictDailyLimit(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n;
}

function normalizeTimeHHMM(raw, fallback) {
  const s = String(raw || '').trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : fallback;
}

export function normalizeHeyboxConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let targets = [];
  if (Array.isArray(src.dailyTaskShareTargets)) {
    targets = src.dailyTaskShareTargets.map((s) => String(s || '').trim()).filter(Boolean);
  } else if (typeof src.dailyTaskShareTargets === 'string') {
    targets = src.dailyTaskShareTargets.split(/[\n,，]+/).map((s) => s.trim()).filter(Boolean);
  }
  let allowIds = [];
  if (Array.isArray(src.allowHeyboxIds)) {
    allowIds = src.allowHeyboxIds.map((s) => String(s || '').trim()).filter((s) => /^\d{3,20}$/.test(s));
  } else if (typeof src.allowHeyboxIds === 'string') {
    allowIds = src.allowHeyboxIds.split(/[\n,，\s]+/).map((s) => s.trim()).filter((s) => /^\d{3,20}$/.test(s));
  }
  const ownerRaw = String(src.ownerHeyboxId || '').trim();
  const ownerHeyboxId = /^\d{3,20}$/.test(ownerRaw) ? ownerRaw : '';
  return {
    enabled: src.enabled !== false,
    ownerHeyboxId,
    ownerName: String(src.ownerName || '主人').trim().slice(0, 24) || '主人',
    allowHeyboxIds: [...new Set(allowIds)].slice(0, 20),
    allowSendDm: src.allowSendDm !== false,
    allowLike: src.allowLike === true,
    allowComment: src.allowComment === true,
    allowPost: src.allowPost === true,
    allowPostImages: src.allowPostImages === true,
    allowCollectSticker: src.allowCollectSticker !== false,
    allowShare: src.allowShare !== false,
    shareToHeyboxOwner: src.shareToHeyboxOwner === true,
    syncToSharedMemory: src.syncToSharedMemory !== false,
    dailyLikeLimit: clampInt(src.dailyLikeLimit, 0, 50, 15),
    dailyCommentLimit: clampInt(src.dailyCommentLimit, 0, 20, 5),
    dailyPostLimit: clampInt(src.dailyPostLimit, 0, 10, 2),
    dailyTaskEnabled: src.dailyTaskEnabled === true,
    dailyTaskWindowStart: normalizeTimeHHMM(src.dailyTaskWindowStart, '20:00'),
    dailyTaskWindowEnd: normalizeTimeHHMM(src.dailyTaskWindowEnd, '23:30'),
    dailyTaskReadCount: clampInt(src.dailyTaskReadCount, 1, 6, 3),
    dailyTaskAutoLikeCount: clampInt(src.dailyTaskAutoLikeCount, 0, 10, 3),
    dailyTaskFocusKeywords: String(src.dailyTaskFocusKeywords || '').trim().slice(0, 200),
    dailyTaskBlockKeywords: String(src.dailyTaskBlockKeywords ?? '引战, 节奏, 广告, 标题党').trim().slice(0, 200),
    dailyTaskShareTargets: [...new Set(targets)].slice(0, 8),
    cdpPort: clampInt(src.cdpPort, 1024, 65535, 9323),
    cdpBrowserPath: String(src.cdpBrowserPath || '').trim().slice(0, 300),
  };
}

function extractBlocksText(value) {
  if (typeof value === 'string') {
    try {
      const blocks = JSON.parse(value);
      if (Array.isArray(blocks)) {
        return blocks
          .filter((b) => b && (b.type === 'text' || b.type === 'html' || typeof b.text === 'string'))
          .map((b) => {
            const raw = String(b.text || '');
            return b.type === 'html' ? raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : raw.trim();
          })
          .filter(Boolean)
          .join('\n');
      }
    } catch {}
    return value;
  }
  return '';
}

function isSafePublicImageUrl(raw) {
  const s = String(raw || '').trim();
  if (!/^https?:\/\//i.test(s)) return false;
  try {
    const u = new URL(s);
    const host = u.hostname.toLowerCase();
    if (!host || host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.startsWith('10.') || host.startsWith('192.168.') || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function extractPostAndCommentImages(link, comments = []) {
  const out = [];
  const seen = new Set();
  const pushImg = (url, from, author = '') => {
    const clean = String(url || '').trim();
    if (!clean || seen.has(clean) || !isSafePublicImageUrl(clean)) return;
    seen.add(clean);
    out.push({ index: out.length, url: clean, from, ...(author ? { author } : {}) });
  };

  // 1. 解析 JSON blocks 中的 img / image 块与 html 块里的 <img data-original / src>
  if (typeof link?.text === 'string') {
    try {
      const blocks = JSON.parse(link.text);
      if (Array.isArray(blocks)) {
        for (const b of blocks) {
          if (!b || typeof b !== 'object') continue;
          if ((b.type === 'img' || b.type === 'image') && b.url) {
            pushImg(b.url, 'post');
          } else if (typeof b.text === 'string' && b.text.includes('<img')) {
            const re = /<img[^>]+?(?:data-original|src)=["']([^"']+)["']/gi;
            let m;
            while ((m = re.exec(b.text)) !== null) {
              pushImg(m[1], 'post');
            }
          }
        }
      }
    } catch {}
  }

  // 2. link.imgs / link.thumb
  if (Array.isArray(link?.imgs)) {
    for (const img of link.imgs) {
      pushImg(typeof img === 'string' ? img : (img?.url || img?.src || ''), 'post');
    }
  }
  if (link?.thumb && !out.length) pushImg(link.thumb, 'post');

  // 3. 热门评论里的配图/表情包
  for (const c of comments) {
    const author = String(c?.user?.username ?? c?.user?.nickname ?? '');
    if (Array.isArray(c?.imgs)) {
      for (const img of c.imgs) {
        pushImg(typeof img === 'string' ? img : (img?.url || img?.src || ''), 'comment', author);
      }
    }
    if (c?.img) {
      pushImg(typeof c.img === 'string' ? c.img : (c.img?.url || ''), 'comment', author);
    }
  }

  return out.slice(0, 20);
}

function findCommentsRecursive(value, depth = 0) {
  if (!value || depth > 4) return null;
  if (Array.isArray(value)) {
    if (value.length && value.every((v) => v && typeof v === 'object' && ('commentid' in v || 'comment_id' in v))) {
      return value;
    }
    for (const v of value) {
      const r = findCommentsRecursive(v, depth + 1);
      if (r) return r;
    }
    return null;
  }
  if (typeof value === 'object') {
    for (const k of ['comments', 'comment_list', 'list', 'data']) {
      if (value[k]) {
        const r = findCommentsRecursive(value[k], depth + 1);
        if (r) return r;
      }
    }
    for (const v of Object.values(value)) {
      const r = findCommentsRecursive(v, depth + 1);
      if (r) return r;
    }
  }
  return null;
}

function atomicWriteJson(filePath, obj) {
  if (!filePath) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const payload = JSON.stringify(obj, null, 2) + '\n';
  try {
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(tmpPath, 0o600); } catch {}
    fs.renameSync(tmpPath, filePath);
    try { fs.chmodSync(filePath, 0o600); } catch {}
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

export function renderQrSvg(text) {
  try {
    const qr = createQrCode(0, 'M');
    qr.addData(String(text || ''));
    qr.make();
    return qr.createSvgTag({ cellSize: 5, margin: 3 });
  } catch {
    return '';
  }
}

export function renderQrDataUrl(text) {
  const svg = renderQrSvg(text);
  if (!svg) return '';
  return 'data:image/svg+xml;base64,' + Buffer.from(svg, 'utf8').toString('base64');
}

export class HeyboxService {
  constructor({ stateDir = '', fetchImpl = fetch, interval = 500, timeout = 10000 } = {}) {
    const home = process.env.USERPROFILE || os.homedir();
    this.legacyDir = path.join(home, '.heybox-ai');
    this.legacyCredFile = path.join(this.legacyDir, 'credentials.json');
    this.stateDir = stateDir || '';
    this.stateCredFile = stateDir ? path.join(stateDir, 'heybox-credentials.json') : '';
    this.stateRuntimeFile = stateDir ? path.join(stateDir, 'heybox-state.json') : path.join(this.legacyDir, 'heybox-state.json');
    this.fetchImpl = fetchImpl;
    this.interval = interval;
    this.timeout = timeout;
    this.lastAt = 0;
    this.queue = Promise.resolve();
    this.stateQueue = Promise.resolve();
    this.qrSessions = new Map();
  }

  #readRuntimeState() {
    const today = beijingDateStr();
    const blank = {
      date: today,
      quota: { likes: 0, comments: 0, posts: 0, reads: 0, shares: 0 },
      lastDailyTaskDate: '',
      lastDailyTaskAt: '',
      lastReport: '',
      lastError: '',
      history: [],
    };
    try {
      if (!this.stateRuntimeFile || !fs.existsSync(this.stateRuntimeFile)) return blank;
      const parsed = JSON.parse(fs.readFileSync(this.stateRuntimeFile, 'utf8').replace(/^\uFEFF/, ''));
      const sameDay = parsed?.date === today;
      return {
        date: today,
        quota: sameDay && parsed?.quota ? { ...blank.quota, ...parsed.quota } : { ...blank.quota },
        lastDailyTaskDate: String(parsed?.lastDailyTaskDate || ''),
        lastDailyTaskAt: String(parsed?.lastDailyTaskAt || ''),
        lastReport: String(parsed?.lastReport || ''),
        lastError: String(parsed?.lastError || ''),
        history: Array.isArray(parsed?.history) ? parsed.history.slice(0, 15) : [],
      };
    } catch {
      return blank;
    }
  }

  #withStateLock(fn) {
    const run = this.stateQueue.then(() => {
      const st = this.#readRuntimeState();
      const res = fn(st);
      if (res && res.__save) {
        atomicWriteJson(this.stateRuntimeFile, st);
        return res.value;
      }
      return res;
    });
    this.stateQueue = run.catch(() => {});
    return run;
  }

  getQuotaSnapshot(cfg = {}) {
    const norm = normalizeHeyboxConfig(cfg);
    const st = this.#readRuntimeState();
    return {
      date: st.date,
      likesUsed: st.quota.likes,
      likesLimit: norm.dailyLikeLimit,
      commentsUsed: st.quota.comments,
      commentsLimit: norm.dailyCommentLimit,
      postsUsed: st.quota.posts,
      postsLimit: norm.dailyPostLimit,
      readsUsed: st.quota.reads,
      sharesUsed: st.quota.shares,
      lastDailyTaskDate: st.lastDailyTaskDate,
      lastDailyTaskAt: st.lastDailyTaskAt,
      lastReport: st.lastReport,
      lastError: st.lastError,
      history: st.history,
    };
  }

  #bumpQuota(field, delta = 1) {
    return this.#withStateLock((st) => {
      st.quota[field] = Math.max(0, Number(st.quota[field] || 0) + delta);
      return { __save: true, value: st };
    });
  }

  async reserveExternalQuota(field, limit, label) {
    return this.#reserveQuota(field, limit, label);
  }

  async rollbackExternalQuota(field) {
    return this.#rollbackQuota(field);
  }

  async #reserveQuota(field, limit, label) {
    const strictLimit = parseStrictDailyLimit(limit, 0);
    if (strictLimit <= 0) {
      throw new HeyboxError(`今日小黑盒${label}限额为 0（已禁止该操作），请在控制台设为 >= 1`, 'quota');
    }
    return this.#withStateLock((st) => {
      const used = Number(st.quota[field] || 0);
      if (used >= strictLimit) {
        throw new HeyboxError(`今日小黑盒${label}已达上限 (${used}/${strictLimit})`, 'quota');
      }
      st.quota[field] = used + 1;
      return { __save: true, value: st.quota[field] };
    });
  }

  async #rollbackQuota(field) {
    try {
      await this.#bumpQuota(field, -1);
    } catch {}
  }

  /** 严格单一凭据来源：优先读哈基米 state/heybox-credentials.json，绝不把两个不同账号的字段混在一起 */
  loadCredentialRecord() {
    const readFile = (fp) => {
      if (!fp || !fs.existsSync(fp)) return null;
      try {
        const parsed = JSON.parse(fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, ''));
        const cookies = parseCookieString(parsed?.cookies);
        if (cookies.pkey || cookies.user_pkey) {
          return { source: String(parsed?.source || 'saved'), cookies };
        }
      } catch {}
      return null;
    };
    return readFile(this.stateCredFile) || readFile(this.legacyCredFile) || { source: 'none', cookies: {} };
  }

  loadCookies() {
    return this.loadCredentialRecord().cookies;
  }

  /** 切换账号/导入 Cookie 时完全替换旧凭据，避免不同账号字段混用 */
  saveCookies(input, { source = 'manual-cookie' } = {}) {
    const fresh = parseCookieString(input);
    const record = { source, cookies: fresh, savedAt: new Date().toISOString() };
    if (this.stateCredFile) atomicWriteJson(this.stateCredFile, record);
    if (this.legacyCredFile) {
      try { atomicWriteJson(this.legacyCredFile, record); } catch {}
    }
    return fresh;
  }

  clearCookies() {
    const errors = [];
    for (const f of [this.stateCredFile, this.legacyCredFile]) {
      try {
        if (f && fs.existsSync(f)) fs.unlinkSync(f);
      } catch (err) {
        errors.push(`${path.basename(f)}: ${err?.message ?? err}`);
      }
    }
    return { ok: errors.length === 0, errors };
  }

  hasLogin(cookies = this.loadCookies()) {
    return Boolean(cookies.pkey || cookies.user_pkey);
  }

  hasBrowserToken(cookies = this.loadCookies()) {
    return Boolean(cookies.x_xhh_tokenid);
  }

  heyboxId(cookies = this.loadCookies()) {
    return String(cookies.heybox_id || cookies.user_heybox_id || '');
  }

  async #enqueue(fn, deadlineMs = 0) {
    const run = this.queue.then(async () => {
      if (deadlineMs > 0 && Date.now() >= deadlineMs - 200) {
        throw new HeyboxError('本次小黑盒任务已超出总时间预算，已停止后续请求', 'timeout');
      }
      const wait = this.interval - (Date.now() - this.lastAt);
      if (wait > 0) {
        if (deadlineMs > 0 && Date.now() + wait >= deadlineMs - 200) {
          throw new HeyboxError('本次小黑盒任务剩余时间不足，已停止后续请求', 'timeout');
        }
        await new Promise((r) => setTimeout(r, wait));
      }
      this.lastAt = Date.now();
      return fn();
    });
    this.queue = run.catch(() => {});
    return run;
  }

  async request({
    path: reqPath,
    params = {},
    method = 'GET',
    body,
    workshop = false,
    signed = true,
    captureCookies = false,
    cookiesOverride = null,
    skipThrottle = false,
    deadlineMs = 0,
  } = {}) {
    if (!reqPath || !reqPath.startsWith('/')) {
      throw new HeyboxError('path 必须以 / 开头', 'input');
    }
    const cookies = cookiesOverride ?? this.loadCookies();
    if (method !== 'GET' && !this.hasLogin(cookies)) {
      throw new HeyboxError('小黑盒写操作需要登录，请先扫码登录或导入 Cookie', 'auth');
    }

    const exec = async () => {
      const query = { ...BASE_PARAMS, ...params };
      if (signed) Object.assign(query, signParams(reqPath, { workshop }));

      const url = new URL(HEYBOX_API_BASE + reqPath);
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined || v === null) continue;
        url.searchParams.set(k, String(v));
      }

      const headers = {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
        accept: 'application/json, text/plain, */*',
        referer: HEYBOX_WEB_BASE + '/',
        origin: HEYBOX_WEB_BASE,
      };
      const cookieStr = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
      if (cookieStr) headers.cookie = cookieStr;

      let payload;
      if (body !== undefined) {
        headers['content-type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
        const form = new URLSearchParams();
        for (const [k, v] of Object.entries(body)) {
          if (v !== undefined && v !== null) form.set(k, String(v));
        }
        payload = form.toString();
      }

      let effectiveTimeout = this.timeout;
      if (deadlineMs > 0) {
        const remain = deadlineMs - Date.now();
        if (remain < 400) throw new HeyboxError('本次小黑盒任务已超出总时间预算', 'timeout');
        effectiveTimeout = Math.min(effectiveTimeout, remain);
      }

      let res;
      try {
        res = await this.fetchImpl(url, {
          method,
          headers,
          body: payload,
          signal: AbortSignal.timeout(effectiveTimeout),
        });
      } catch (err) {
        throw new HeyboxError(`小黑盒网络请求失败：${err?.message ?? err}`, 'network');
      }

      if (res.status === 401 || res.status === 403) {
        throw new HeyboxError('小黑盒返回 401/403：登录态可能失效，请重新扫码登录', 'auth');
      }
      if (res.status === 429) {
        throw new HeyboxError('小黑盒限流（429）：已停止请求', 'rate_limit');
      }

      let data;
      try {
        data = await res.json();
      } catch {
        throw new HeyboxError(`小黑盒响应不是 JSON（HTTP ${res.status}）`, 'protocol');
      }

      const setCookies = typeof res.headers?.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
      const wrap = (value) => (captureCookies ? { data: value, setCookies } : value);

      if (!res.ok) {
        throw new HeyboxError(`小黑盒 HTTP ${res.status}：${data?.msg ?? data?.message ?? '未知错误'}`, 'http', { status: res.status });
      }

      const status = data?.status;
      if (status === 'ok') return wrap(data);
      if (AUTH_STATUS.has(status)) {
        throw new HeyboxError(`小黑盒登录态失效（${status}）：请重新登录`, 'auth');
      }
      if (CAPTCHA_STATUS.has(status)) {
        throw new HeyboxError(`小黑盒触发验证码（${status}）：请到网页完成验证后重试`, 'captcha');
      }
      throw new HeyboxError(`小黑盒接口拒绝（${status ?? 'no-status'}）：${data?.msg ?? ''}`.trim(), 'api', { payload: data });
    };

    return skipThrottle ? exec() : this.#enqueue(exec, deadlineMs);
  }

  async getStatus({ verifyOnline = false, verify = undefined, cfg = {} } = {}) {
    if (verify !== undefined && !verifyOnline) verifyOnline = Boolean(verify);
    const rec = this.loadCredentialRecord();
    const cookies = rec.cookies;
    const loggedIn = this.hasLogin(cookies);
    const hasBrowserToken = this.hasBrowserToken(cookies);
    const id = this.heyboxId(cookies);
    const quota = this.getQuotaSnapshot(cfg);
    if (!loggedIn) {
      return { loggedIn: false, source: 'none', hasBrowserToken, account: null, quota };
    }
    if (!verifyOnline) {
      return { loggedIn: true, source: rec.source, hasBrowserToken, account: { heyboxId: id, username: '', avatar: '' }, quota };
    }
    try {
      const data = await this.request({ path: '/account/restore_login', cookiesOverride: cookies });
      const r = data.result ?? {};
      const profile = r.profile ?? {};
      const detail = r.account_detail ?? {};
      const resolvedId = String(profile.heybox_id ?? detail.userid ?? r.heybox_id ?? id ?? '');
      const username = String(profile.username ?? profile.nickname ?? detail.nickname ?? '');
      const avatar = String(profile.avater ?? profile.avatar ?? detail.avater ?? detail.avatar ?? '');
      return {
        loggedIn: Boolean(resolvedId),
        source: rec.source,
        hasBrowserToken,
        account: resolvedId ? { heyboxId: resolvedId, username, avatar } : null,
        quota,
      };
    } catch (err) {
      return { loggedIn: false, source: rec.source, hasBrowserToken, account: null, quota, error: err?.message ?? String(err) };
    }
  }

  async qrStart() {
    const data = await this.request({
      path: '/account/get_qrcode_url/',
      params: { app: 'web' },
      cookiesOverride: {},
      skipThrottle: true,
    });
    const qrUrl = data.result?.qr_url;
    if (!qrUrl) throw new HeyboxError('小黑盒接口没有返回二维码地址', 'protocol');
    const token = new URL(qrUrl).searchParams.get('qr') || '';
    if (!token) throw new HeyboxError('二维码地址里没有 qr token', 'protocol');
    const expire = Number(data.result?.expire ?? 120);
    const sessionId = crypto.randomUUID();
    this.qrSessions.set(sessionId, { token, cookies: {}, createdAt: Date.now(), expire });
    const now = Date.now();
    for (const [k, v] of this.qrSessions.entries()) {
      if (now - v.createdAt > 10 * 60 * 1000) this.qrSessions.delete(k);
    }
    return {
      id: sessionId,
      token,
      qrUrl,
      expire,
      qrDataUrl: renderQrDataUrl(qrUrl),
      svg: renderQrSvg(qrUrl),
    };
  }

  async qrPoll(idOrToken) {
    const sess = this.qrSessions.get(idOrToken);
    const token = sess ? sess.token : String(idOrToken || '').trim();
    if (!token) throw new HeyboxError('缺少扫码 token/id', 'input');
    const sessionCookies = sess ? sess.cookies : {};
    const { data, setCookies } = await this.request({
      path: '/account/qr_state/',
      params: { app: 'web', qr: token },
      cookiesOverride: sessionCookies,
      captureCookies: true,
      skipThrottle: true,
    });
    const cookies = mergeSetCookies({ ...sessionCookies }, setCookies);
    if (sess) sess.cookies = cookies;
    const result = data.result ?? {};
    const state = String(result.error ?? '');
    if (state === 'ok') {
      if (result.pkey) cookies.pkey = String(result.pkey);
      if (result.user_pkey) cookies.user_pkey = String(result.user_pkey);
      const profile = result.profile ?? {};
      const detail = result.account_detail ?? {};
      const heyboxId = String(profile.heybox_id ?? detail.userid ?? result.heybox_id ?? '');
      const username = String(profile.username ?? profile.nickname ?? detail.nickname ?? '');
      const extra = heyboxId ? { heybox_id: heyboxId, user_heybox_id: heyboxId } : {};
      const merged = this.saveCookies({ ...cookies, ...extra }, { source: 'qr-login' });
      if (sess) this.qrSessions.delete(idOrToken);

      const verify = await this.getStatus({ verifyOnline: true });
      return {
        status: 'success',
        state: 'ok',
        verified: verify.loggedIn,
        account: verify.account || { heyboxId, username },
        hasPkey: Boolean(merged.pkey || merged.user_pkey),
      };
    }
    return { status: state || 'wait', state: state || 'wait' };
  }

  async getFeed({ offset = 0, limit = 15, deadlineMs = 0, cookiesOverride = null } = {}) {
    const safeLimit = Math.max(1, Math.min(30, Number(limit) || 15));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const data = await this.request({
      path: '/bbs/app/feeds',
      params: { offset: safeOffset, limit: safeLimit, pull: '0', dw: '604' },
      cookiesOverride,
      deadlineMs,
    });
    const rawItems = data.result?.links ?? [];
    const items = rawItems.slice(0, safeLimit).map((it) => {
      const id = String(it.linkid ?? it.link_id ?? '');
      return {
        linkId: id,
        title: String(it.title ?? it.description ?? '（无标题）').replace(/\s+/g, ' ').trim().slice(0, 100),
        author: String(it.user?.username ?? it.user?.nickname ?? ''),
        likes: Number(it.link_award_num ?? it.up ?? it.link_like_count ?? 0),
        comments: Number(it.comment_num ?? it.comment_count ?? 0),
        topics: Array.isArray(it.topics) ? it.topics.map((t) => String(t?.name || '')).filter(Boolean).slice(0, 5) : [],
        url: id ? `${HEYBOX_WEB_BASE}/app/bbs/link/${id}` : '',
      };
    });
    return { ok: true, offset: safeOffset, count: items.length, items, posts: items };
  }

  async getPostDetail(target, { includeComments = true, maxComments = 12, cfg = null, deadlineMs = 0, cookiesOverride = null } = {}) {
    const linkId = extractHeyboxLinkId(target);
    if (!linkId) {
      throw new HeyboxError('请提供有效的小黑盒帖子 link_id 或 xiaoheihe.cn 帖子链接', 'input');
    }
    const normCfg = cfg ? normalizeHeyboxConfig(cfg) : null;
    const ownerId = normCfg?.ownerHeyboxId || '';
    const safeMaxComments = Math.max(0, Math.min(30, Number(maxComments) || 12));
    const data = await this.request({
      path: '/bbs/app/link/tree',
      params: {
        link_id: linkId,
        page: 1,
        is_first: 1,
        index: 1,
        owner_only: 0,
        offset: 0,
        limit: Math.max(10, safeMaxComments),
        sort_filter: 'hot',
      },
      cookiesOverride,
      deadlineMs,
    });
    const result = data.result ?? {};
    const link = result.link ?? result;
    const user = link.user ?? {};
    const authorId = String(user.userid ?? user.heybox_id ?? link.userid ?? '');
    const bodyText = (extractBlocksText(link.text) || String(link.description ?? '')).trim().slice(0, 4000);
    const topics = Array.isArray(link.topics) ? link.topics.map((t) => String(t?.name || '')).filter(Boolean) : [];
    let comments = [];
    let rawCommentsForImgs = [];
    if (includeComments && safeMaxComments > 0) {
      rawCommentsForImgs = (findCommentsRecursive(result) ?? []).slice(0, safeMaxComments);
      comments = rawCommentsForImgs.map((c) => {
        const cid = String(c.user?.userid ?? c.user?.heybox_id ?? '');
        const cImgs = [];
        if (Array.isArray(c?.imgs)) {
          for (const im of c.imgs) {
            const u = typeof im === 'string' ? im : (im?.url || im?.src || '');
            if (isSafePublicImageUrl(u)) cImgs.push(u);
          }
        }
        if (c?.img) {
          const u = typeof c.img === 'string' ? c.img : (c.img?.url || '');
          if (isSafePublicImageUrl(u) && !cImgs.includes(u)) cImgs.push(u);
        }
        return {
          commentId: String(c.commentid ?? c.comment_id ?? ''),
          author: String(c.user?.username ?? c.user?.nickname ?? '匿名'),
          authorId: cid,
          isOwner: Boolean(ownerId && cid && cid === ownerId),
          likes: Number(c.up ?? c.like_num ?? c.comment_like_count ?? 0),
          text: String(c.text ?? c.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 300),
          ...(cImgs.length ? { images: cImgs } : {}),
        };
      });
    }
    const images = extractPostAndCommentImages(link, rawCommentsForImgs);
    await this.#bumpQuota('reads', 1);
    return {
      ok: true,
      linkId,
      url: `${HEYBOX_WEB_BASE}/app/bbs/link/${linkId}`,
      title: String(link.title ?? '（无标题）').trim(),
      author: String(user.username ?? user.nickname ?? '未知'),
      authorId,
      isOwnerAuthor: Boolean(ownerId && authorId && authorId === ownerId),
      ...(ownerId ? { ownerHeyboxId: ownerId, ownerName: normCfg.ownerName } : {}),
      likes: Number(link.link_like_count ?? link.like_num ?? link.link_award_num ?? 0),
      commentCount: Number(link.comment_num ?? link.comment_count ?? comments.length),
      topics,
      text: bodyText || '（无正文）',
      images,
      comments,
    };
  }

  async searchPosts(keyword, { offset = 0, limit = 12, deadlineMs = 0, cookiesOverride = null } = {}) {
    const q = String(keyword || '').trim();
    if (!q) throw new HeyboxError('请提供搜索关键词', 'input');
    const safeLimit = Math.max(3, Math.min(25, Number(limit) || 12));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const data = await this.request({
      path: '/bbs/app/api/general/search/v1',
      params: { q, search_type: 'link', offset: safeOffset, limit: safeLimit },
      cookiesOverride,
      deadlineMs,
    });
    const rawItems = data.result?.items ?? [];
    const items = rawItems
      .map((it) => it.info ?? it)
      .filter((info) => info && (info.linkid ?? info.link_id))
      .slice(0, safeLimit)
      .map((info) => {
        const id = String(info.linkid ?? info.link_id ?? '');
        const topics = Array.isArray(info.topics) ? info.topics.map((t) => String(t?.name || '')).filter(Boolean) : [];
        return {
          linkId: id,
          title: String(info.title ?? info.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 100),
          topics,
          author: String(info.user?.username ?? info.user?.nickname ?? ''),
          likes: Number(info.link_award_num ?? info.up ?? 0),
          comments: Number(info.comment_num ?? 0),
          url: id ? `${HEYBOX_WEB_BASE}/app/bbs/link/${id}` : '',
        };
      });
    return { ok: true, keyword: q, count: items.length, items, posts: items };
  }

  async getGames({ query = '', offset = 0, limit = 15, deadlineMs = 0, cookiesOverride = null } = {}) {
    const q = String(query || '').trim();
    const safeLimit = Math.max(1, Math.min(30, Number(limit) || 15));
    const safeOffset = Math.max(0, Number(offset) || 0);
    let rawGames = [];
    if (q) {
      const data = await this.request({
        path: '/game/search/',
        params: { q, offset: safeOffset, limit: safeLimit },
        cookiesOverride,
        deadlineMs,
      });
      rawGames = data.result?.games ?? [];
    } else {
      const uid = this.heyboxId();
      if (!uid) {
        throw new HeyboxError('未检测到小黑盒账号 heybox_id，请先扫码登录小黑盒', 'auth');
      }
      const data = await this.request({
        path: '/account/game_list/',
        params: { userid: uid, offset: safeOffset, limit: safeLimit, sort: 'time' },
        deadlineMs,
      });
      rawGames = data.result?.game_list ?? [];
    }
    const games = rawGames.slice(0, safeLimit).map((g) => ({
      appid: String(g.appid ?? g.steam_appid ?? ''),
      name: String(g.name ?? g.game_name ?? ''),
      score: g.score ?? g.comment_score ?? g.user_score ?? null,
      followNum: g.follow_num ?? null,
    }));
    return { ok: true, mode: q ? 'search' : 'library', query: q || undefined, count: games.length, games };
  }

  async likePost(target, { undo = false, cfg = null, deadlineMs = 0 } = {}) {
    const linkId = extractHeyboxLinkId(target);
    if (!linkId) {
      throw new HeyboxError('请提供有效的小黑盒帖子 link_id 或链接', 'input');
    }
    let reserved = false;
    if (cfg) {
      const norm = normalizeHeyboxConfig(cfg);
      if (!norm.allowLike) throw new HeyboxError('控制台已关闭「允许小黑盒点赞」开关', 'forbidden');
      if (!undo) {
        await this.#reserveQuota('likes', norm.dailyLikeLimit, '点赞');
        reserved = true;
      }
    }
    try {
      const body = { link_id: linkId, award_type: undo ? '0' : '1' };
      const data = await this.request({
        path: '/bbs/app/profile/award/link',
        method: 'POST',
        body,
        workshop: true,
        deadlineMs,
      });
      const r = data?.result && typeof data.result === 'object' ? data.result : {};
      return {
        ok: true,
        linkId,
        action: undo ? 'unlike' : 'like',
        likeCount: r.link_like_count ?? r.like_num ?? null,
      };
    } catch (err) {
      if (reserved) await this.#rollbackQuota('likes');
      throw err;
    }
  }

  async commentPost(target, { text = '', rootId = '-1', replyId = '-1', cfg = null, deadlineMs = 0 } = {}) {
    const linkId = extractHeyboxLinkId(target);
    const content = String(text || '').trim();
    if (!linkId || !content) {
      throw new HeyboxError('发表评论需要提供有效的 link_id 与评论内容 text', 'input');
    }
    let reserved = false;
    if (cfg) {
      const norm = normalizeHeyboxConfig(cfg);
      if (!norm.allowComment) throw new HeyboxError('控制台未开启「允许发表小黑盒公开评论」开关（默认关闭防误发）', 'forbidden');
      await this.#reserveQuota('comments', norm.dailyCommentLimit, '评论');
      reserved = true;
    }
    const form = {
      link_id: linkId,
      text: content.slice(0, 500),
      root_id: String(rootId || '-1'),
      reply_id: String(replyId || '-1'),
      is_cy: '0',
    };
    try {
      const data = await this.request({
        path: '/bbs/app/comment/create',
        method: 'POST',
        body: form,
        workshop: true,
        deadlineMs,
      });
      const commentId = String(data.commentid ?? data.result?.commentid ?? '');
      return {
        ok: true,
        linkId,
        commentId,
        url: `${HEYBOX_WEB_BASE}/app/bbs/link/${linkId}`,
      };
    } catch (err) {
      if (reserved) await this.#rollbackQuota('comments');
      if (String(err?.message || '').includes('评论功能暂不可用')) {
        throw new HeyboxError('小黑盒评论需要浏览器会话 Cookie（含 x_xhh_tokenid），请在面板「手动粘贴浏览器 Cookie」中补充导入', 'auth');
      }
      throw err;
    }
  }

  async createPost({ title = '', text = '', images = [], tag = '11', draft = false, cfg = null, deadlineMs = 0 } = {}) {
    const cleanTitle = String(title || '').trim().slice(0, 80);
    const cleanText = String(text || '').trim().slice(0, 4000);
    const rawImgs = Array.isArray(images)
      ? images
      : (typeof images === 'string' && images.trim() ? [images.trim()] : []);
    const validImgs = [...new Set(rawImgs.map((u) => String(u || '').trim()).filter(isSafePublicImageUrl))].slice(0, 9);

    if (!cleanTitle || (!cleanText && !validImgs.length)) {
      throw new HeyboxError('发帖需要提供标题 title 与正文 text（或配图）', 'input');
    }
    let reserved = false;
    if (cfg) {
      const norm = normalizeHeyboxConfig(cfg);
      if (!norm.allowPost) throw new HeyboxError('控制台未开启「允许发表小黑盒帖子」开关（默认关闭防误发）', 'forbidden');
      if (validImgs.length > 0 && !norm.allowPostImages) {
        throw new HeyboxError('控制台未开启「发帖允许附带配图」开关，请在小黑盒面板开启后再附带图片', 'forbidden');
      }
      if (!draft) {
        await this.#reserveQuota('posts', norm.dailyPostLimit, '发帖');
        reserved = true;
      }
    }
    const blocks = [];
    if (cleanText) blocks.push({ type: 'text', text: cleanText });
    for (const imgUrl of validImgs) {
      blocks.push({ type: 'img', url: imgUrl });
    }
    const form = {
      title: cleanTitle,
      text: JSON.stringify(blocks),
      post_type: '1',
      link_tag: String(tag || '11'),
      draft: draft ? '1' : '0',
      view_limit: '1',
      original: '1',
      words_count: String(cleanText.length),
      ...(validImgs.length ? { imgs: JSON.stringify(validImgs), thumb: validImgs[0] } : {}),
    };
    try {
      const data = await this.request({
        path: '/bbs/app/api/link/post',
        method: 'POST',
        body: form,
        workshop: true,
        deadlineMs,
      });
      const linkId = String(data.link_id ?? data.result?.link_id ?? '');
      return {
        ok: true,
        draft: Boolean(draft),
        imageCount: validImgs.length,
        linkId,
        url: linkId ? `${HEYBOX_WEB_BASE}/app/bbs/link/${linkId}` : '',
      };
    } catch (err) {
      if (reserved) await this.#rollbackQuota('posts');
      if (String(err?.message || '').includes('发布功能暂不可用')) {
        throw new HeyboxError('小黑盒发帖需要浏览器完整 Cookie（含 x_xhh_tokenid），当前是纯扫码态。请在面板「手动粘贴浏览器 Cookie」中补充导入后再试', 'auth');
      }
      throw err;
    }
  }

  async sendDmToOwner({ toUserId = '', text = '', target = '', cfg = null, deadlineMs = 0 } = {}) {
    const norm = normalizeHeyboxConfig(cfg || {});
    if (!norm.allowSendDm) {
      throw new HeyboxError('控制台已关闭「允许在小黑盒私信/分享给主人」开关', 'forbidden');
    }
    const allowedSet = new Set([norm.ownerHeyboxId, ...norm.allowHeyboxIds].filter(Boolean));
    const resolvedTo = String(toUserId || norm.ownerHeyboxId || '').trim();
    if (!resolvedTo) {
      throw new HeyboxError('尚未在控制台设置「主人小黑盒 ID (ownerHeyboxId)」', 'input');
    }
    if (!allowedSet.has(resolvedTo)) {
      throw new HeyboxError(`目标小黑盒 ID (${resolvedTo}) 不在主人或白名单内，已拦截防误发`, 'forbidden');
    }
    const selfId = this.heyboxId();
    if (selfId && selfId === resolvedTo) {
      throw new HeyboxError('目标小黑盒 ID 与当前登录账号相同（小黑盒不支持自己给自己发私信）', 'input');
    }
    const linkId = target ? extractHeyboxLinkId(target) : '';
    const linkUrl = linkId ? `${HEYBOX_WEB_BASE}/app/bbs/link/${linkId}` : '';
    const finalMsg = [String(text || '').trim(), linkUrl].filter(Boolean).join('\n').slice(0, 500);
    if (!finalMsg) {
      throw new HeyboxError('私信内容与分享帖子不能同时为空', 'input');
    }

    let sent = false;
    let lastErr = '';
    const attempts = [
      { path: '/bbs/app/chat/send', body: { to_userid: resolvedTo, text: finalMsg, msg_type: '1' } },
      { path: '/chat/send/', body: { to_userid: resolvedTo, content: finalMsg } },
    ];
    for (const att of attempts) {
      try {
        await this.request({ path: att.path, method: 'POST', body: att.body, workshop: true, deadlineMs });
        sent = true;
        break;
      } catch (err) {
        lastErr = String(err?.message || err);
        if (err?.code === 'auth' || err?.code === 'captcha' || err?.code === 'rate_limit') break;
      }
    }
    if (!sent) {
      throw new HeyboxError(`小黑盒站内私信发送未成功（${lastErr || '接口受限'}）`, 'api');
    }
    return {
      ok: true,
      toUserId: resolvedTo,
      ownerName: norm.ownerName,
      linkId: linkId || undefined,
      message: finalMsg,
    };
  }

  async sharePost(target, { cfg = null, deadlineMs = 0 } = {}) {
    const linkId = extractHeyboxLinkId(target);
    if (!linkId) {
      throw new HeyboxError('请提供有效的小黑盒帖子 link_id 或链接', 'input');
    }
    if (cfg) {
      const norm = normalizeHeyboxConfig(cfg);
      if (!norm.allowShare) throw new HeyboxError('控制台已关闭「允许小黑盒分享」开关', 'forbidden');
    }
    let clickOk = false;
    try {
      await this.request({
        path: '/bbs/app/link/share/click',
        params: { link_id: linkId, index: 1 },
        deadlineMs,
      });
      clickOk = true;
    } catch {}
    await this.#bumpQuota('shares', 1);
    return {
      ok: true,
      linkId,
      url: `${HEYBOX_WEB_BASE}/app/bbs/link/${linkId}`,
      clickOk,
    };
  }

  /**
   * 按内容喜好逛小黑盒：合并搜索与首页候选后统一过滤屏蔽词 + 全任务总超时预算 + 0-Token 共享记忆同步
   */
  async runDailyAnalysisTask(rawCfg = {}, { pushMessage = null, writeMemory = null } = {}) {
    const cfg = normalizeHeyboxConfig(rawCfg);
    if (!this.hasLogin()) {
      throw new HeyboxError('尚未登录小黑盒账号，请先扫码登录', 'auth');
    }
    const deadlineMs = Date.now() + 28_000;

    const blockWords = cfg.dailyTaskBlockKeywords
      .split(/[,，、\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    const rawCandidates = [];
    const seen = new Set();
    const pushCand = (it, source) => {
      if (!it?.linkId || seen.has(it.linkId)) return;
      seen.add(it.linkId);
      rawCandidates.push({ ...it, source });
    };

    const keywords = cfg.dailyTaskFocusKeywords
      .split(/[,，、\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 4);

    for (const kw of keywords) {
      if (Date.now() >= deadlineMs - 4000) break;
      try {
        const sr = await this.searchPosts(kw, { limit: 6, deadlineMs });
        for (const it of sr.items || []) pushCand(it, `喜好:${kw}`);
      } catch {}
    }

    if (Date.now() < deadlineMs - 4000) {
      const feedRes = await this.getFeed({ offset: 0, limit: 20, deadlineMs });
      for (const it of feedRes.items || []) pushCand(it, '首页推荐');
    }

    // 合并全部候选后统一过滤屏蔽词，再精读与点赞，杜绝误赞屏蔽内容
    const filtered = rawCandidates.filter((it) => {
      if (!blockWords.length) return true;
      const hay = `${it?.title || ''} ${(it?.topics || []).join(' ')}`.toLowerCase();
      return !blockWords.some((w) => hay.includes(w));
    });

    const picked = filtered.slice(0, Math.max(cfg.dailyTaskReadCount, 1));
    const analyzed = [];
    let likedCount = 0;

    for (const item of picked) {
      if (Date.now() >= deadlineMs - 2000) break;
      try {
        const detail = await this.getPostDetail(item.linkId, { includeComments: true, maxComments: 4, cfg, deadlineMs });
        let liked = false;
        if (cfg.allowLike && likedCount < cfg.dailyTaskAutoLikeCount && parseStrictDailyLimit(cfg.dailyLikeLimit, 0) > 0) {
          try {
            await this.likePost(item.linkId, { undo: false, cfg, deadlineMs });
            liked = true;
            likedCount += 1;
          } catch {}
        }
        const topComment = detail.comments?.[0];
        analyzed.push({
          linkId: detail.linkId,
          title: detail.title,
          author: detail.author,
          likes: detail.likes,
          commentCount: detail.commentCount,
          topics: detail.topics.slice(0, 3),
          snippet: detail.text.replace(/\s+/g, ' ').slice(0, 120),
          topComment: topComment ? `${topComment.author}: ${topComment.text.slice(0, 80)}` : '',
          liked,
          url: detail.url,
          source: item.source,
        });
      } catch {}
    }

    let memorySaved = 0;
    if (cfg.syncToSharedMemory && typeof writeMemory === 'function' && analyzed.length > 0) {
      const titles = analyzed.slice(0, 3).map((a) => `《${a.title.slice(0, 28)}》`).join('、');
      const memText = `[小黑盒逛贴 ${beijingDateStr()}] 刷到关注社区热帖：${titles}（已精读 ${analyzed.length} 篇）`;
      try {
        await writeMemory(memText);
        memorySaved = 1;
      } catch {}
    }

    const today = beijingDateStr();
    const lines = [
      `🎮 小黑盒内容喜好逛贴简报（${today}）`,
      `• 本次已精读 ${analyzed.length} 篇（已统一过滤屏蔽词） · 点赞 ${likedCount} 篇${memorySaved ? ' · 已同步共享记忆' : ''}`,
      '',
    ];
    analyzed.forEach((a, idx) => {
      lines.push(`${idx + 1}. 【${a.title}】(${a.source} · 赞 ${a.likes} · 评 ${a.commentCount}${a.liked ? ' · 已赞' : ''})`);
      if (a.snippet) lines.push(`   摘要：${a.snippet}${a.snippet.length >= 120 ? '…' : ''}`);
      if (a.topComment) lines.push(`   热评：${a.topComment}`);
      lines.push(`   链接：${a.url}`);
    });
    const report = lines.join('\n');

    const delivered = [];
    if (cfg.allowShare && typeof pushMessage === 'function' && cfg.dailyTaskShareTargets.length > 0) {
      for (const target of cfg.dailyTaskShareTargets) {
        try {
          await pushMessage(target, report);
          delivered.push(target);
          await this.#bumpQuota('shares', 1);
        } catch {}
      }
    }
    if (cfg.allowShare && cfg.shareToHeyboxOwner && cfg.allowSendDm && cfg.ownerHeyboxId && analyzed.length > 0) {
      try {
        const first = analyzed[0];
        await this.sendDmToOwner({
          toUserId: cfg.ownerHeyboxId,
          text: `${cfg.ownerName}，今天逛小黑盒看到这篇挺有意思：【${first.title}】`,
          target: first.linkId,
          cfg,
          deadlineMs,
        });
        delivered.push(`heybox-dm:${cfg.ownerHeyboxId}`);
      } catch {}
    }

    await this.#withStateLock((st) => {
      st.lastDailyTaskDate = today;
      st.lastDailyTaskAt = new Date().toISOString();
      st.lastReport = report;
      st.lastError = '';
      st.history.unshift({
        at: st.lastDailyTaskAt,
        date: today,
        readCount: analyzed.length,
        likedCount,
        memorySaved,
        delivered,
        titles: analyzed.map((a) => a.title),
      });
      st.history = st.history.slice(0, 15);
      return { __save: true, value: st };
    });

    return {
      ok: true,
      date: today,
      readCount: analyzed.length,
      likedCount,
      memorySaved,
      delivered,
      analyzed,
      report,
      quota: this.getQuotaSnapshot(cfg),
    };
  }

  async startQrLogin() {
    return this.qrStart();
  }

  async pollQrLogin(idOrToken) {
    return this.qrPoll(idOrToken);
  }

  logout() {
    return this.clearCookies();
  }

  async searchGames(query, opts = {}) {
    return this.getGames({ ...opts, query });
  }

  async getMyGames(opts = {}) {
    return this.getGames({ ...opts, query: '' });
  }

  async runDailyTask(rawCfg = {}, opts = {}) {
    return this.runDailyAnalysisTask(rawCfg, opts);
  }
}
