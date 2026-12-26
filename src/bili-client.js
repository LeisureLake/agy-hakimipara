/**
 * AGY哈基米控制台 —— 原生 Bilibili 连接与交互客户端 (src/bili-client.js)
 *
 * 核心设计原则：
 * 1. 零外部新增依赖，纯 Node.js 原生 crypto / fs / zlib 实现二维码扫码登录、Cookie 导入、WBI 签名与风控熔断保护；
 * 2. 凭据严格隔离保存在 DATA_DIR/state/bili-credentials.json（0o600 权限），任何状态接口绝不回显 SESSDATA / bili_jct 明文；
 * 3. 内置 300ms 串行请求节流与 HTTP 412 / -412 指数退避熔断，保护用户账号安全；
 * 4. 私信发送强制校验白名单 UID（主人 UID + allowMids），公开评论默认关闭且受每日配额硬限制。
 */

import { cachePictures, selectComments, dynamicSummary } from './bili-media.js';
import { sniffImage } from './media-normalize.js';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderQrDataUrl } from './bili-qr.js';
import { resolveDataDir } from './runtime-paths.js';
import { probeFfmpegExecutable } from './voice-core.js';
import { prepareNativeVideoFile } from './native-media.js';
import {
  BiliAuthError,
  BILI_NATIVE_TARGET_MAX_BYTES,
  DEFAULT_BILI_CONFIG,
  parseRoamShareTargets,
  isTimeInWindow,
  normalizeBiliMemberBindings,
  findBiliMemberBindingByMid,
  findBiliMemberBindingByGroupUser,
  buildBoundGroupMemberBiliMemoryBlock,
  normalizeBiliConfig,
  parseBiliCookieInput,
  signWbi,
  parseVideoIdentifier,
  parseExactJson,
  detectFfmpegBinary,
  PASSPORT_ORIGIN,
  API_ORIGIN,
  VC_ORIGIN,
  QR_TTL_MS,
  QR_POLL_INTERVAL_MS,
  NAV_TTL_MS,
  META_CACHE_TTL_MS,
  BILI_WATCH_NOTE_TTL_MS,
  BILI_VIDEO_FILE_TTL_MS,
  BILI_VIDEO_CACHE_MAX_ENTRIES,
  BILI_VIDEO_CACHE_MAX_BYTES,
  BILI_WATCH_NOTE_MAX_CHARS,
  BILI_GROUP_FULL_MAX_DURATION_SEC,
  BILI_OWNER_FULL_MAX_DURATION_SEC,
  BILI_GROUP_HEAD_TAIL_SEGMENT_SEC,
  BILI_OWNER_HEAD_TAIL_SEGMENT_SEC,
  BILI_NATIVE_RAW_DOWNLOAD_MAX_BYTES,
  BILI_NATIVE_OWNER_RAW_MAX_BYTES,
  BILI_NATIVE_CACHE_FILE_RE,
  THROTTLE_GAP_MS,
  BAN_CODES,
  DEFAULT_UA,
  BV_RE,
  SAFE_MID_RE,
  atomicWriteBinaryFile,
  isValidMp4Buffer,
  atomicWriteSecretJson,
  readJsonSafe,
  readResponseExactJson,
  formatSec,
  normalizeDmRow,
  IMAGE_MIME_MAP,
  IMAGE_SHORT_TYPE,
  SAFE_BILI_MEDIA_HOST_RE,
  runFfmpegArgs,
} from './bili/helpers-and-wbi.js';
export {
  BiliAuthError,
  BILI_NATIVE_TARGET_MAX_BYTES,
  DEFAULT_BILI_CONFIG,
  parseRoamShareTargets,
  isTimeInWindow,
  normalizeBiliMemberBindings,
  findBiliMemberBindingByMid,
  findBiliMemberBindingByGroupUser,
  buildBoundGroupMemberBiliMemoryBlock,
  normalizeBiliConfig,
  parseBiliCookieInput,
  signWbi,
  parseVideoIdentifier,
  parseExactJson,
  detectFfmpegBinary,
};
export function createBiliClient({
  dataDir = '',
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  throttleGapMs = THROTTLE_GAP_MS,
  ffmpegPath = '',
  getFfmpegPath = null,
  getExtraRoots = null,
} = {}) {
  const resolveLiveFfmpeg = () => detectFfmpegBinary(
    typeof getFfmpegPath === 'function' ? getFfmpegPath() : ffmpegPath,
    { extraRoots: typeof getExtraRoots === 'function' ? getExtraRoots() : [] },
  );
  const getStateDir = () => path.join(dataDir ? path.resolve(dataDir) : resolveDataDir(), 'state');
  const credFile = () => path.join(getStateDir(), 'bili-credentials.json');
  const buvidFile = () => path.join(getStateDir(), 'bili-buvid.json');
  const devIdFile = () => path.join(getStateDir(), 'bili-dev-id');
  const cursorFile = () => path.join(getStateDir(), 'bili-cursors.json');
  const quotaFile = () => path.join(getStateDir(), 'bili-quota.json');
  const picCacheFile = () => path.join(getStateDir(), 'bili-pic-uploads.json');
  const roamFile = () => path.join(getStateDir(), 'bili-roam.json');
  const videoCacheFile = () => path.join(getStateDir(), 'bili-video-cache.json');
  const mediaCacheDir = () => path.join(getStateDir(), 'media-cache');

  let qrSession = null;
  let nextQrStartAt = 0;
  let navCache = { at: 0, mid: '', data: null };
  const metaCache = new Map();
  let banState = { until: 0, streak: 0, why: '' };
  let lastReqAt = 0;
  let reqChain = Promise.resolve();
  let writeTail = Promise.resolve();

  function throttle() {
    if (throttleGapMs <= 0) return Promise.resolve();
    const step = reqChain.then(async () => {
      const elapsed = now() - lastReqAt;
      if (elapsed < throttleGapMs) {
        await new Promise((r) => setTimeout(r, throttleGapMs - elapsed));
      }
      lastReqAt = now();
    });
    reqChain = step.catch(() => {});
    return step;
  }

  function loadStoredCred() {
    const raw = readJsonSafe(credFile(), null);
    if (!raw || typeof raw !== 'object') return null;
    try {
      const parsed = parseBiliCookieInput(raw);
      return {
        ...parsed,
        mid: SAFE_MID_RE.test(String(raw.mid ?? '')) ? String(raw.mid) : (parsed.dedeUserId || ''),
        uname: String(raw.uname ?? '').slice(0, 120),
        face: String(raw.face ?? '').slice(0, 500),
        level: Number(raw.level) || 0,
        savedAt: String(raw.savedAt ?? ''),
      };
    } catch {
      return null;
    }
  }

  function getStableDevId() {
    const fp = devIdFile();
    try {
      const v = fs.readFileSync(fp, 'utf8').trim();
      if (/^WEB-[0-9A-F-]{20,}$/i.test(v)) return v;
    } catch {}
    const generated = `WEB-${crypto.randomUUID().toUpperCase()}`;
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
    return generated;
  }

  async function ensureBuvidBundle(existingB3 = '') {
    const trimmed = String(existingB3 || '').trim();
    const cached = readJsonSafe(buvidFile(), null);
    if (trimmed) {
      return {
        buvid3: trimmed,
        buvid4: (cached && typeof cached.buvid4 === 'string') ? cached.buvid4 : '',
        bNut: (cached && cached.bNut) ? String(cached.bNut) : String(Math.floor(now() / 1000)),
      };
    }
    if (cached && typeof cached.buvid3 === 'string' && cached.buvid3) {
      return {
        buvid3: cached.buvid3,
        buvid4: typeof cached.buvid4 === 'string' ? cached.buvid4 : '',
        bNut: cached.bNut ? String(cached.bNut) : String(Math.floor(now() / 1000)),
      };
    }
    try {
      await throttle();
      const res = await fetchImpl(`${API_ORIGIN}/x/frontend/finger/spi`, {
        headers: { 'user-agent': DEFAULT_UA, referer: 'https://www.bilibili.com/' },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) return { buvid3: '', buvid4: '', bNut: '' };
      const j = await readResponseExactJson(res);
      const b3 = String(j?.data?.b_3 ?? '').trim();
      const b4 = String(j?.data?.b_4 ?? '').trim();
      const bNut = String(Math.floor(now() / 1000));
      if (j?.code === 0 && b3) {
        atomicWriteSecretJson(buvidFile(), { buvid3: b3, buvid4: b4, bNut, at: new Date(now()).toISOString() });
        return { buvid3: b3, buvid4: b4, bNut };
      }
    } catch {}
    return { buvid3: '', buvid4: '', bNut: '' };
  }

  async function ensureBuvid(existing = '') {
    const b = await ensureBuvidBundle(existing);
    return b.buvid3;
  }

  async function buildHeaders(cred, referer = 'https://www.bilibili.com/') {
    const headers = {
      'user-agent': DEFAULT_UA,
      referer,
    };
    const bundle = await ensureBuvidBundle(cred?.buvid3 || '');
    const parts = [];
    if (cred && cred.sessdata) {
      parts.push(`SESSDATA=${cred.sessdata}`, `bili_jct=${cred.bili_jct}`);
      const accountId = cred.mid || cred.dedeUserId;
      if (SAFE_MID_RE.test(String(accountId))) parts.push(`DedeUserID=${accountId}`);
    }
    if (bundle.buvid3) parts.push(`buvid3=${bundle.buvid3}`);
    if (bundle.buvid4) parts.push(`buvid4=${bundle.buvid4}`);
    if (bundle.bNut) parts.push(`b_nut=${bundle.bNut}`);
    if (parts.length > 0) {
      headers.cookie = parts.join('; ');
    }
    return headers;
  }

  function recordBan(why) {
    banState.streak += 1;
    const mins = Math.min(30, 5 * (2 ** (banState.streak - 1)));
    banState.until = now() + mins * 60_000;
    banState.why = why;
    return mins;
  }

  function assertNotBanned() {
    if (banState.until > now()) {
      const leftMin = Math.max(1, Math.ceil((banState.until - now()) / 60_000));
      throw new Error(`B站风控退避保护中（${banState.why}），约 ${leftMin} 分钟后自动恢复`);
    }
  }

  function handleBiliWriteOrPollFailure(res, json, actionLabel) {
    if (res && (res.status === 412 || res.status === 429)) {
      const mins = recordBan(`HTTP ${res.status}`);
      throw new Error(`${actionLabel}触发 B 站限流（HTTP ${res.status}），已自动熔断保护 ${mins} 分钟`);
    }
    const code = Number(json?.code);
    if (BAN_CODES.has(code)) {
      const mins = recordBan(`code=${code}`);
      throw new Error(`${actionLabel}受风控限制：${json?.message || `code=${code}`}（已自动退避 ${mins} 分钟）`);
    }
  }

  async function apiGetJson(urlStr, { cred = loadStoredCred(), referer = 'https://www.bilibili.com/', useCache = false, signal } = {}) {
    if (banState.until > now()) {
      const leftMin = Math.max(1, Math.ceil((banState.until - now()) / 60_000));
      return { code: -412, message: `B站风控退避保护中（${banState.why}），约 ${leftMin} 分钟后自动恢复` };
    }
    if (useCache) {
      const hit = metaCache.get(urlStr);
      if (hit && now() - hit.at < META_CACHE_TTL_MS) {
        return hit.data;
      }
    }
    await throttle();
    const headers = await buildHeaders(cred, referer);
    const res = await fetchImpl(urlStr, {
      headers,
      signal: signal || AbortSignal.timeout(20_000),
    });
    if (res.status === 412 || res.status === 429) {
      try { await res.body?.cancel?.(); } catch {}
      const mins = recordBan(`HTTP ${res.status}`);
      return { code: -412, message: `触发 B 站限流（HTTP ${res.status}），已自动熔断保护 ${mins} 分钟` };
    }
    if (!res.ok) {
      try { await res.body?.cancel?.(); } catch {}
      return { code: -1, message: `HTTP ${res.status}` };
    }
    const text = await res.text();
    let json;
    try {
      json = parseExactJson(text);
    } catch {
      return { code: -1, message: 'B站返回非 JSON 响应' };
    }
    if (BAN_CODES.has(Number(json?.code))) {
      const mins = recordBan(`code=${json.code}`);
      return { ...json, message: `${json.message || '风控限制'}（已自动退避 ${mins} 分钟）` };
    }
    if (Number(json?.code) === 0) {
      banState.streak = 0;
      if (useCache) {
        metaCache.set(urlStr, { at: now(), data: json });
        if (metaCache.size > 200) {
          const firstKey = metaCache.keys().next().value;
          if (firstKey) metaCache.delete(firstKey);
        }
      }
    }
    return json;
  }

  async function getNav({ cred = loadStoredCred(), force = false, signal } = {}) {
    const credMidKey = cred ? `${cred.sessdata.slice(0, 12)}` : 'anon';
    if (!force && navCache.data && navCache.mid === credMidKey && now() - navCache.at < NAV_TTL_MS) {
      return navCache.data;
    }
    const j = await apiGetJson(`${API_ORIGIN}/x/web-interface/nav`, { cred, signal });
    if (j?.code === 0 || j?.code === -101 || j?.data?.wbi_img) {
      navCache = { at: now(), mid: credMidKey, data: j };
    }
    return j;
  }

  function clearStateCacheOnAccountChange() {
    navCache = { at: 0, mid: '', data: null };
    metaCache.clear();
    try { if (fs.existsSync(cursorFile())) fs.unlinkSync(cursorFile()); } catch {}
  }

  async function verifyAndPersistCredentials(rawInput, { signal } = {}) {
    const task = writeTail.then(async () => {
      const prevMid = loadStoredCred()?.mid || '';
      const parsed = parseBiliCookieInput(rawInput);
      const nav = await getNav({ cred: parsed, force: true, signal });
      const d = nav?.data;
      if (nav?.code !== 0 || d?.isLogin !== true || !SAFE_MID_RE.test(String(d?.mid ?? ''))) {
        throw new BiliAuthError('B站登录态校验未通过（Cookie 可能已失效或不完整），原有登录态保持不变。');
      }
      const nextMid = String(d.mid);
      if (prevMid && prevMid !== nextMid) {
        clearStateCacheOnAccountChange();
      }
      const buvid3 = await ensureBuvid(parsed.buvid3);
      const account = {
        mid: nextMid,
        uname: String(d.uname ?? '').slice(0, 120),
        face: String(d.face ?? '').replace(/^http:\/\//i, 'https://').slice(0, 500),
        level: Number(d.level_info?.current_level ?? 0) || 0,
        money: Number(d.money ?? 0) || 0,
        vipLabel: String(d.vip_label?.text ?? ''),
      };
      atomicWriteSecretJson(credFile(), {
        sessdata: parsed.sessdata,
        bili_jct: parsed.bili_jct,
        buvid3,
        mid: account.mid,
        uname: account.uname,
        face: account.face,
        level: account.level,
        savedAt: new Date(now()).toISOString(),
      });
      navCache = { at: now(), mid: parsed.sessdata.slice(0, 12), data: nav };
      return account;
    });
    writeTail = task.catch(() => {});
    return task;
  }

  // ── 扫码登录流程 ───────────────────────────────────────────────────────────
  function formatQrState(s) {
    return {
      id: s.id,
      status: s.status,
      expiresAt: s.expiresAt,
      ...(s.status === 'waiting' || s.status === 'scanned' ? { image: s.image } : {}),
      ...(s.account ? { account: s.account } : {}),
      ...(s.error ? { error: s.error } : {}),
    };
  }

  async function qrStart() {
    if (now() < nextQrStartAt) {
      throw new BiliAuthError('二维码生成过于频繁，请稍等 2 秒再试。');
    }
    nextQrStartAt = now() + QR_POLL_INTERVAL_MS;
    qrCancel();

    const session = {
      id: crypto.randomUUID(),
      status: 'waiting',
      controller: new AbortController(),
      expiresAt: now() + QR_TTL_MS,
      nextPollAt: now() + QR_POLL_INTERVAL_MS,
      key: '',
      image: '',
      account: null,
      error: '',
      inFlight: null,
    };
    qrSession = session;

    try {
      await throttle();
      const res = await fetchImpl(`${PASSPORT_ORIGIN}/x/passport-login/web/qrcode/generate`, {
        redirect: 'error',
        headers: { 'user-agent': DEFAULT_UA, referer: `${PASSPORT_ORIGIN}/login` },
        signal: AbortSignal.any([AbortSignal.timeout(15_000), session.controller.signal]),
      });
      if (!res.ok) throw new BiliAuthError(`请求二维码失败（HTTP ${res.status}）`);
      const body = await res.json();
      if (body?.code !== 0 || !body?.data?.url || !body?.data?.qrcode_key) {
        throw new BiliAuthError(body?.message || '二维码接口返回无效数据');
      }
      const qrUrl = new URL(String(body.data.url));
      if (![PASSPORT_ORIGIN, 'https://account.bilibili.com'].includes(qrUrl.origin) || qrUrl.username || qrUrl.password) {
        throw new BiliAuthError('二维码链接安全校验未通过');
      }
      const qrKey = String(body.data.qrcode_key);
      if (!/^[A-Za-z0-9_-]{8,256}$/.test(qrKey)) {
        throw new BiliAuthError('二维码密钥格式异常');
      }
      session.key = qrKey;
      session.image = renderQrDataUrl(qrUrl.href, { width: 232, margin: 2 });
      return formatQrState(session);
    } catch (err) {
      session.status = session.controller.signal.aborted ? 'cancelled' : 'error';
      session.error = err instanceof BiliAuthError ? err.message : `二维码生成失败：${err?.message || err}`;
      throw err instanceof BiliAuthError ? err : new BiliAuthError(session.error);
    }
  }

  async function qrPoll(id) {
    const s = qrSession;
    if (!s || (id && s.id !== id)) {
      throw new BiliAuthError('当前扫码会话已失效，请重新点击生成二维码。');
    }
    if (['success', 'expired', 'cancelled', 'error'].includes(s.status)) {
      return formatQrState(s);
    }
    if (now() >= s.expiresAt) {
      s.status = 'expired';
      s.controller.abort();
      s.key = '';
      s.image = '';
      return formatQrState(s);
    }
    if (s.inFlight) return s.inFlight;
    if (now() < s.nextPollAt) return formatQrState(s);

    s.nextPollAt = now() + QR_POLL_INTERVAL_MS;
    s.inFlight = (async () => {
      try {
        const pollUrl = new URL('/x/passport-login/web/qrcode/poll', PASSPORT_ORIGIN);
        pollUrl.searchParams.set('qrcode_key', s.key);
        const res = await fetchImpl(pollUrl.href, {
          redirect: 'error',
          headers: { 'user-agent': DEFAULT_UA, referer: `${PASSPORT_ORIGIN}/login` },
          signal: AbortSignal.any([AbortSignal.timeout(15_000), s.controller.signal]),
        });
        if (!res.ok) throw new BiliAuthError(`扫码轮询失败（HTTP ${res.status}）`);
        const body = await res.json();
        if (body?.code !== 0) throw new BiliAuthError(body?.message || '扫码状态异常');

        const statusCode = Number(body?.data?.code);
        if (statusCode === 86101) {
          s.status = 'waiting';
        } else if (statusCode === 86090) {
          s.status = 'scanned';
        } else if (statusCode === 86038) {
          s.status = 'expired';
          s.key = '';
          s.image = '';
        } else if (statusCode === 0) {
          const cookieMap = {};
          const hasGetSetCookie = typeof res.headers?.getSetCookie === 'function';
          const setCookies = hasGetSetCookie
            ? res.headers.getSetCookie()
            : (res.headers?.get?.('set-cookie') ? [res.headers.get('set-cookie')] : []);
          for (const item of setCookies) {
            const segments = hasGetSetCookie ? [String(item)] : String(item).split(/,(?=\s*(?:SESSDATA|bili_jct|buvid3|DedeUserID)=)/);
            for (const seg of segments) {
              const pair = seg.split(';', 1)[0];
              const eq = pair.indexOf('=');
              if (eq <= 0) continue;
              const k = pair.slice(0, eq).trim();
              const v = pair.slice(eq + 1).trim();
              if (['SESSDATA', 'bili_jct', 'buvid3', 'DedeUserID'].includes(k)) {
                cookieMap[k] = v;
              }
            }
          }
          // 兼容部分环境下 body.data.url 查询串中也携带 SESSDATA / bili_jct
          if ((!cookieMap.SESSDATA || !cookieMap.bili_jct) && typeof body?.data?.url === 'string') {
            try {
              const u = new URL(body.data.url);
              if (!cookieMap.SESSDATA && u.searchParams.get('SESSDATA')) cookieMap.SESSDATA = u.searchParams.get('SESSDATA');
              if (!cookieMap.bili_jct && u.searchParams.get('bili_jct')) cookieMap.bili_jct = u.searchParams.get('bili_jct');
              if (!cookieMap.DedeUserID && u.searchParams.get('DedeUserID')) cookieMap.DedeUserID = u.searchParams.get('DedeUserID');
            } catch {}
          }
          s.account = await verifyAndPersistCredentials(
            {
              sessdata: cookieMap.SESSDATA,
              bili_jct: cookieMap.bili_jct,
              buvid3: cookieMap.buvid3,
              dedeUserId: cookieMap.DedeUserID,
            },
            { signal: s.controller.signal },
          );
          s.status = 'success';
          s.key = '';
          s.image = '';
        } else {
          throw new BiliAuthError(`未知扫码状态码：${statusCode}`);
        }
      } catch (err) {
        if (!['success', 'expired', 'cancelled'].includes(s.status)) {
          s.status = s.controller.signal.aborted ? 'cancelled' : 'error';
          s.error = err instanceof BiliAuthError ? err.message : `扫码验证失败：${err?.message || err}`;
          s.key = '';
          s.image = '';
        }
      } finally {
        s.inFlight = null;
      }
      return formatQrState(s);
    })();

    return s.inFlight;
  }

  function qrCancel(id = '') {
    const s = qrSession;
    if (!s || (id && s.id !== id)) return { status: 'cancelled' };
    if (!['success', 'expired', 'cancelled', 'error'].includes(s.status)) {
      s.status = 'cancelled';
    }
    try { s.controller.abort(); } catch {}
    s.key = '';
    s.image = '';
    return formatQrState(s);
  }

  async function loginWithCookie(input) {
    qrCancel();
    return verifyAndPersistCredentials(input);
  }

  function logout() {
    qrCancel();
    clearStateCacheOnAccountChange();
    try {
      if (fs.existsSync(credFile())) fs.unlinkSync(credFile());
    } catch {}
    return { ok: true };
  }

  // ── 状态与互关体检 ─────────────────────────────────────────────────────────
  function getTodayQuota(dailyLimit = 10) {
    const today = new Date(now()).toLocaleDateString('sv-SE');
    const q = readJsonSafe(quotaFile(), { date: today, comments: 0 });
    const used = q?.date === today ? (Number(q.comments) || 0) : 0;
    return {
      date: today,
      commentsUsed: used,
      commentsLimit: dailyLimit,
    };
  }

  function incrementCommentQuota() {
    const today = new Date(now()).toLocaleDateString('sv-SE');
    const q = readJsonSafe(quotaFile(), { date: today, comments: 0 });
    const used = q?.date === today ? (Number(q.comments) || 0) : 0;
    atomicWriteSecretJson(quotaFile(), { date: today, comments: used + 1, updatedAt: new Date(now()).toISOString() });
  }

  function getCommentQuotaStatus(dailyLimit = 10) {
    const quota = getTodayQuota(dailyLimit);
    const limit = Math.max(0, Number(quota.commentsLimit) || 0);
    const used = Math.max(0, Number(quota.commentsUsed) || 0);
    return {
      date: quota.date,
      used,
      limit,
      remaining: Math.max(0, limit - used),
    };
  }

  function hasCommentedVideo(bvid) {
    const clean = String(bvid || '').trim();
    if (!clean) return false;
    const store = readJsonSafe(roamFile(), { commentedBvids: [] });
    return Array.isArray(store?.commentedBvids) && store.commentedBvids.includes(clean);
  }

  function markCommentedVideo(bvid) {
    const clean = String(bvid || '').trim();
    if (!clean) return;
    const todayStr = new Date(now()).toLocaleDateString('sv-SE');
    const store = readJsonSafe(roamFile(), { date: todayStr, count: 0, seenBvids: [], commentedBvids: [] }) || {};
    const prevList = Array.isArray(store.commentedBvids) ? store.commentedBvids : [];
    const nextCommented = [...prevList.filter((id) => id && id !== clean), clean].slice(-500);
    atomicWriteSecretJson(roamFile(), {
      date: store.date || todayStr,
      count: Number(store.count) || 0,
      ...(store.lastRoamAt ? { lastRoamAt: store.lastRoamAt } : {}),
      ...(store.lastBvid ? { lastBvid: store.lastBvid } : {}),
      seenBvids: Array.isArray(store.seenBvids) ? store.seenBvids : [],
      commentedBvids: nextCommented,
    });
  }

  async function checkRelation(targetMid) {
    const mid = String(targetMid || '').trim();
    if (!SAFE_MID_RE.test(mid)) return null;
    const cred = loadStoredCred();
    if (!cred) return null;
    const j = await apiGetJson(`${API_ORIGIN}/x/relation?fid=${mid}`, { cred });
    if (j?.code !== 0) {
      return { ok: false, mid, error: j?.message || `code=${j?.code}` };
    }
    const attr = Number(j.data?.attribute ?? 0);
    return {
      ok: true,
      mid,
      attribute: attr,
      mutual: attr === 6,
      following: attr === 2 || attr === 6,
      label: attr === 6 ? '已互关（可自由收发私信）' : attr === 2 ? '已单向关注对方（建议对方回关以免私信受限）' : '尚未关注',
    };
  }

  async function getStatus({ verifyOnline = false, ownerMid = '', dailyCommentLimit = 10 } = {}) {
    const cred = loadStoredCred();
    const banLeftMin = banState.until > now() ? Math.ceil((banState.until - now()) / 60_000) : 0;
    const quota = getTodayQuota(dailyCommentLimit);
    const resolvedFfmpeg = resolveLiveFfmpeg();
    const todayStr = new Date(now()).toLocaleDateString('sv-SE');
    const roamStore = readJsonSafe(roamFile(), { date: todayStr, count: 0, seenBvids: [] }) || {};
    const roamUsedToday = roamStore.date === todayStr ? (Number(roamStore.count) || 0) : 0;
    const capabilities = {
      ffmpegAvailable: Boolean(resolvedFfmpeg),
      roamUsedToday,
      seenVideosCount: Array.isArray(roamStore.seenBvids) ? roamStore.seenBvids.length : 0,
    };

    if (!cred) {
      return {
        loggedIn: false,
        credentials: { present: false, hasSess: false, hasJct: false, hasBuvid: false },
        account: null,
        relation: null,
        ban: { active: banLeftMin > 0, minutesLeft: banLeftMin, why: banState.why || '' },
        quota,
        capabilities,
      };
    }

    let account = {
      mid: cred.mid || '',
      uname: cred.uname || '',
      face: cred.face || '',
      level: cred.level || 0,
      savedAt: cred.savedAt || '',
    };
    const cached = navCache.mid === cred.sessdata.slice(0, 12) && now() - navCache.at < NAV_TTL_MS ? navCache.data : null;
    let onlineValid = false;
    let expired = false;
    let onlineError = '';

    if (verifyOnline || cached || !account.mid || !account.uname) {
      const nav = verifyOnline || !cached
        ? await getNav({ cred, force: verifyOnline }).catch(() => null) : cached;
      onlineValid = nav?.code === 0 && nav?.data?.isLogin === true;
      expired = nav?.code === -101 || (nav?.code === 0 && nav?.data?.isLogin === false);
      if (nav?.code === 0 && nav?.data?.isLogin) {
        account = {
          mid: String(nav.data.mid),
          uname: String(nav.data.uname ?? ''),
          face: String(nav.data.face ?? '').replace(/^http:\/\//i, 'https://'),
          level: Number(nav.data.level_info?.current_level ?? account.level ?? 0) || 0,
          money: Number(nav.data.money ?? 0) || 0,
          vipLabel: String(nav.data.vip_label?.text ?? ''),
          savedAt: cred.savedAt || '',
        };
      } else if (expired) {
        onlineError = 'B站 Cookie 已过期，请重新扫码登录';
      } else {
        onlineError = '暂时无法验证 B 站登录状态，请稍后重试';
        if (navCache.mid === cred.sessdata.slice(0, 12)) navCache.data = null;
      }
    }

    let relation = null;
    if (verifyOnline && onlineValid && SAFE_MID_RE.test(String(ownerMid || '').trim()) && String(ownerMid).trim() !== account.mid) {
      relation = await checkRelation(ownerMid);
    }

    return {
      loggedIn: onlineValid && Boolean(account.mid),
      expired,
      onlineValid,
      onlineError,
      credentials: {
        present: true,
        hasSess: Boolean(cred.sessdata),
        hasJct: Boolean(cred.bili_jct),
        hasBuvid: Boolean(cred.buvid3),
      },
      account,
      relation,
      ban: { active: banLeftMin > 0, minutesLeft: banLeftMin, why: banState.why || '' },
      quota,
      capabilities,
    };
  }

  // ── 安全下载受限体积媒体流 & FFmpeg 3×3 九宫格雪碧图提取 ─────────────────
  async function fetchSafeBiliBytes(rawUrl, { referer = 'https://www.bilibili.com/', maxBytes = 20 * 1024 * 1024, rangeBytes = 0, timeoutMs = 25_000 } = {}) {
    const targetUrl = String(rawUrl || '').startsWith('//') ? `https:${rawUrl}` : String(rawUrl || '');
    const u = new URL(targetUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      throw new Error('不支持的媒体协议');
    }
    if (!SAFE_BILI_MEDIA_HOST_RE.test(u.hostname)) {
      throw new Error(`安全拦截：非 B 站官方媒体域名 (${u.hostname})`);
    }
    let currentUrl = u;
    let res = null;
    for (let hop = 0; hop < 4; hop += 1) {
      if (currentUrl.protocol !== 'https:' && currentUrl.protocol !== 'http:') {
        throw new Error('不支持的媒体协议');
      }
      if (!SAFE_BILI_MEDIA_HOST_RE.test(currentUrl.hostname)) {
        throw new Error(`安全拦截：非 B 站官方媒体域名 (${currentUrl.hostname})`);
      }
      currentUrl.protocol = 'https:';
      const headers = {
        'user-agent': DEFAULT_UA,
        referer,
        ...(rangeBytes > 0 ? { range: `bytes=0-${rangeBytes - 1}` } : {}),
      };
      await throttle();
      res = await fetchImpl(currentUrl.href, {
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(Math.max(10_000, Number(timeoutMs) || 25_000)),
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers?.get?.('location') || '';
        try { await res.body?.cancel?.(); } catch {}
        if (!loc) throw new Error(`媒体重定向缺少 Location (HTTP ${res.status})`);
        let nextUrl;
        try {
          nextUrl = new URL(loc, currentUrl.href);
        } catch {
          throw new Error('媒体重定向地址无效');
        }
        currentUrl = nextUrl;
        if (hop === 3) throw new Error('媒体重定向次数过多');
        continue;
      }
      break;
    }
    if (!res || (!res.ok && res.status !== 206)) {
      try { await res?.body?.cancel?.(); } catch {}
      throw new Error(`媒体拉取失败 HTTP ${res?.status ?? 'unknown'}`);
    }
    const contentType = String(res.headers?.get?.('content-type') || '');
    if (!res.body || typeof res.body.getReader !== 'function') {
      const ab = await res.arrayBuffer();
      const buf = Buffer.from(ab);
      return { buffer: buf.length > maxBytes ? buf.subarray(0, maxBytes) : buf, contentType };
    }
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        if (total + buf.length >= maxBytes) {
          chunks.push(buf.subarray(0, maxBytes - total));
          total = maxBytes;
          break;
        }
        chunks.push(buf);
        total += buf.length;
      }
    } finally {
      try { await reader.cancel(); } catch {}
    }
    return { buffer: Buffer.concat(chunks), contentType };
  }

  async function fetchSampledVideoBuffer({
    bvid,
    cid,
    cred,
    wbiImg,
    referer,
    maxBytes = 18 * 1024 * 1024,
    qn = 16,
    highQuality = 0,
  }) {
    const playQuery = signWbi(
      { bvid, cid, qn, fnval: 1, fourk: 0, platform: 'html5', high_quality: highQuality },
      wbiImg,
      now(),
    );
    const playRes = await apiGetJson(`${API_ORIGIN}/x/player/wbi/playurl?${playQuery}`, { cred, referer });
    const durlObj = playRes?.data?.durl?.[0] || null;
    const rawCandidates = durlObj
      ? [durlObj.url, ...(Array.isArray(durlObj.backup_url) ? durlObj.backup_url : [])]
          .map((x) => String(x || '').trim())
          .filter(Boolean)
      : [];
    // 优先选择主干云镜像节点（如 upos-*），将慢速易超时的省市 PCDN (*.mcdn.*) 排在后面作兜底
    const streamUrls = [...new Set(rawCandidates)].sort((a, b) => {
      const aMcdn = /\.mcdn\./i.test(a) ? 1 : 0;
      const bMcdn = /\.mcdn\./i.test(b) ? 1 : 0;
      return aMcdn - bMcdn;
    });
    if (playRes?.code !== 0 || streamUrls.length === 0) return Buffer.alloc(0);
    for (const candidateUrl of streamUrls.slice(0, 3)) {
      try {
        const fetched = await fetchSafeBiliBytes(candidateUrl, {
          referer,
          maxBytes,
          rangeBytes: maxBytes,
        });
        if (fetched.buffer.length > 16 * 1024) return fetched.buffer;
      } catch {}
    }
    return Buffer.alloc(0);
  }

  async function buildVideoVisual({ bvid, cid, durationSec, coverUrl, cred, wbiImg, referer, mode = 'grid' }) {
    const resolvedFfmpeg = resolveLiveFfmpeg();
    let prefetchedMp4 = null;
    if (mode === 'native' && bvid && cid && wbiImg) {
      try {
        prefetchedMp4 = await fetchSampledVideoBuffer({
          bvid,
          cid,
          cred,
          wbiImg,
          referer,
          maxBytes: 64 * 1024 * 1024,
          qn: 64,
          highQuality: 1,
        });
        if (prefetchedMp4.length > 16 * 1024) {
          const cacheDir = path.join(getStateDir(), 'media-cache');
          const prep = await prepareNativeVideoFile({
            buffer: prefetchedMp4,
            cacheDir,
            maxSeconds: 180,
            maxBytes: BILI_NATIVE_TARGET_MAX_BYTES,
            maxHeight: 720,
            fps: 12,
            ffmpegPath: resolvedFfmpeg,
          });
          if (prep.ok && prep.filePath) {
            return {
              mode: 'native',
              filePath: prep.filePath,
              mimeType: prep.mimeType,
              bytes: prep.bytes,
              transcoded: Boolean(prep.transcoded),
              fromCache: Boolean(prep.fromCache),
              note: prep.transcoded
                ? `已落盘受控原生视频（≤180s / ≤720p / ${Math.round((prep.bytes || 0) / 1024)}KB），请调用 read_file 原生观看连续画面与音轨`
                : `已落盘原视频（${Math.round((prep.bytes || 0) / 1024)}KB），请调用 read_file 原生观看连续画面与音轨`,
            };
          }
        }
      } catch {}
      // 原生落盘失败时平滑降级为 3×3 九宫格或封面
      mode = 'grid';
    }
    if (mode === 'grid' && resolvedFfmpeg && bvid && cid && wbiImg) {
      let tmpDir = '';
      try {
        const mp4Buf = prefetchedMp4 && prefetchedMp4.length > 16 * 1024
          ? prefetchedMp4
          : await fetchSampledVideoBuffer({ bvid, cid, cred, wbiImg, referer });
        if (mp4Buf.length > 16 * 1024) {
            tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-bili-grid-'));
            const inMp4 = path.join(tmpDir, 'sample.mp4');
            const outJpg = path.join(tmpDir, 'grid.jpg');
            fs.writeFileSync(inMp4, mp4Buf);
            const effDur = Math.max(9, Math.min(Number(durationSec) || 45, 360));
            const stepSec = Math.max(1, Math.floor(effDur / 9));
            const vf = `select='isnan(prev_selected_t)+gte(t-prev_selected_t,${stepSec})',scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2,tile=3x3`;
            await runFfmpegArgs(resolvedFfmpeg, [
              '-hide_banner',
              '-loglevel', 'error',
              '-y',
              '-i', inMp4,
              '-vf', vf,
              '-frames:v', '1',
              '-q:v', '5',
              outJpg,
            ]);
            if (fs.existsSync(outJpg)) {
              const jpgBuf = fs.readFileSync(outJpg);
              if (jpgBuf.length > 0 && jpgBuf.length <= 2 * 1024 * 1024) {
                return {
                  mode: 'grid-3x3',
                  mimeType: 'image/jpeg',
                  bytes: jpgBuf.length,
                  base64: jpgBuf.toString('base64'),
                  note: `FFmpeg 3×3 九宫格画面抽帧（步长约 ${stepSec}s）`,
                };
              }
            }
        }
      } catch {
        // 抽帧异常时平滑回退到封面图，不影响视频阅读主流程
      } finally {
        if (tmpDir) {
          try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
        }
      }
    }

    if (coverUrl) {
      try {
        const { buffer: covBuf, contentType } = await fetchSafeBiliBytes(coverUrl, {
          referer,
          maxBytes: 3 * 1024 * 1024,
        });
        if (covBuf.length > 0) {
          const mime = contentType.includes('png')
            ? 'image/png'
            : contentType.includes('webp')
              ? 'image/webp'
              : 'image/jpeg';
          return {
            mode: 'cover',
            mimeType: mime,
            bytes: covBuf.length,
            base64: covBuf.toString('base64'),
            note: resolvedFfmpeg ? '视频封面图' : '视频封面图（未检测到 ffmpeg，自动使用封面省流模式）',
          };
        }
      } catch {}
    }
    return null;
  }

  function sortBiliStreamUrls(rawUrls = []) {
    return [...new Set(rawUrls.map((x) => String(x || '').trim()).filter(Boolean))].sort((a, b) => {
      const aMcdn = /\.mcdn\./i.test(a) ? 1 : 0;
      const bMcdn = /\.mcdn\./i.test(b) ? 1 : 0;
      return aMcdn - bMcdn;
    });
  }

  function sanitizeSafeBiliStreamUrl(rawUrl) {
    const targetUrl = String(rawUrl || '').startsWith('//') ? `https:${rawUrl}` : String(rawUrl || '');
    try {
      const u = new URL(targetUrl);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
      if (!SAFE_BILI_MEDIA_HOST_RE.test(u.hostname)) return '';
      u.protocol = 'https:';
      return u.href;
    } catch {
      return '';
    }
  }

  function buildBiliCacheFileName(cacheKey, clipMode = 'full') {
    const suffix = clipMode && clipMode !== 'full' ? `:${clipMode}` : '';
    const hash = crypto.createHash('sha1').update(`bili:${String(cacheKey)}${suffix}`).digest('hex').slice(0, 16);
    return `bili_${hash}.mp4`;
  }

  function loadAndPruneVideoCache({
    noteTtlMs = BILI_WATCH_NOTE_TTL_MS,
    fileTtlMs = BILI_VIDEO_FILE_TTL_MS,
  } = {}) {
    const raw = readJsonSafe(videoCacheFile(), null);
    const rawEntries = (raw && typeof raw === 'object' && raw.entries && typeof raw.entries === 'object')
      ? raw.entries
      : {};
    const curNow = now();
    const activeList = [];
    let dirty = false;

    const unlinkCachedMp4 = (fp) => {
      if (fp && BILI_NATIVE_CACHE_FILE_RE.test(path.basename(fp))) {
        try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch {}
      }
    };

    for (const [key, item] of Object.entries(rawEntries)) {
      if (!item || typeof item !== 'object') {
        dirty = true;
        continue;
      }
      const noteExp = Number(item.noteExpiresAt || item.expiresAt)
        || ((Number(item.lastWatchedAt || item.createdAt) || 0) + noteTtlMs);
      if (!noteExp || noteExp <= curNow) {
        dirty = true;
        unlinkCachedMp4(item.filePath);
        continue;
      }
      const nextItem = {
        ...item,
        clipMode: ['head-tail-5m', 'head-tail-15m'].includes(item.clipMode) ? item.clipMode : 'full',
        noteExpiresAt: noteExp,
        expiresAt: noteExp,
      };
      if (nextItem.filePath) {
        const fileExp = Number(nextItem.fileExpiresAt)
          || ((Number(nextItem.fileCreatedAt || nextItem.createdAt) || 0) + fileTtlMs);
        if (!fileExp || fileExp <= curNow || !fs.existsSync(nextItem.filePath)) {
          dirty = true;
          unlinkCachedMp4(nextItem.filePath);
          nextItem.filePath = '';
          nextItem.bytes = 0;
          nextItem.fileExpiresAt = 0;
        } else {
          nextItem.fileExpiresAt = fileExp;
        }
      }
      activeList.push([key, nextItem]);
    }

    activeList.sort((a, b) => (Number(b[1].lastWatchedAt || b[1].createdAt || 0) - Number(a[1].lastWatchedAt || a[1].createdAt || 0)));

    const keptEntries = {};
    const keptNames = new Set();
    let totalBytes = 0;
    let keptCount = 0;
    for (const [key, item] of activeList) {
      if (keptCount >= BILI_VIDEO_CACHE_MAX_ENTRIES) {
        dirty = true;
        unlinkCachedMp4(item.filePath);
        continue;
      }
      const fileSize = item.filePath ? (Number(item.bytes) || 0) : 0;
      if (item.filePath && fileSize > 0 && totalBytes + fileSize > BILI_VIDEO_CACHE_MAX_BYTES) {
        dirty = true;
        unlinkCachedMp4(item.filePath);
        item.filePath = '';
        item.bytes = 0;
        item.fileExpiresAt = 0;
      }
      keptEntries[key] = item;
      if (item.filePath) {
        keptNames.add(path.basename(item.filePath).toLowerCase());
        totalBytes += fileSize;
      }
      keptCount += 1;
    }

    const dir = mediaCacheDir();
    if (fs.existsSync(dir)) {
      try {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          if (!ent.isFile() || !BILI_NATIVE_CACHE_FILE_RE.test(ent.name)) continue;
          if (!keptNames.has(ent.name.toLowerCase())) {
            const orphanPath = path.join(dir, ent.name);
            try {
              const st = fs.statSync(orphanPath);
              if (curNow - st.mtimeMs > 60_000) fs.unlinkSync(orphanPath);
            } catch {}
          }
        }
      } catch {}
    }

    if (dirty) {
      try {
        atomicWriteSecretJson(videoCacheFile(), { version: 2, entries: keptEntries });
      } catch {}
    }
    return { entries: keptEntries };
  }

  function saveVideoCache(cacheObj) {
    atomicWriteSecretJson(videoCacheFile(), {
      version: 2,
      entries: cacheObj?.entries && typeof cacheObj.entries === 'object' ? cacheObj.entries : {},
    });
  }

  function findVideoCacheEntry(entries, { bvid = '', aid = '', page = 1 } = {}) {
    const p = Math.max(1, Number(page) || 1);
    const candidates = [];
    if (bvid) candidates.push(`${bvid}:p${p}`);
    if (aid) candidates.push(`av${aid}:p${p}`);
    for (const k of candidates) {
      if (entries[k]) return { key: k, entry: entries[k] };
    }
    for (const [k, item] of Object.entries(entries)) {
      if (!item || typeof item !== 'object') continue;
      if (Number(item.page || 1) !== p) continue;
      if ((bvid && String(item.bvid || '').toLowerCase() === String(bvid).toLowerCase())
        || (aid && String(item.aid || '') === String(aid))) {
        return { key: k, entry: item };
      }
    }
    return { key: candidates[0] || '', entry: null };
  }

  async function saveVideoWatchNote(rawInput, {
    page = 0,
    note = '',
    title = '',
    sessionKey = '',
    noteCacheTtlMs = BILI_WATCH_NOTE_TTL_MS,
    fileCacheTtlMs = BILI_VIDEO_FILE_TTL_MS,
  } = {}) {
    const cleanNote = String(note || '').replace(/\r\n/g, '\n').trim().slice(0, BILI_WATCH_NOTE_MAX_CHARS);
    if (!cleanNote) {
      throw new Error('看片笔记内容不能为空');
    }
    const resolvedText = await resolveShortUrlIfNeeded(rawInput);
    const idObj = parseVideoIdentifier(resolvedText);
    if (!idObj) {
      throw new Error('未识别到有效的 B 站 BV 号或 av 号（示例：BV1xx411c7mD）');
    }
    const activePageNum = Number(page) > 0 ? Number(page) : (idObj.page || 1);
    const noteTtl = Math.max(60_000, Number(noteCacheTtlMs) || BILI_WATCH_NOTE_TTL_MS);
    const fileTtl = Math.max(60_000, Number(fileCacheTtlMs) || BILI_VIDEO_FILE_TTL_MS);
    const cacheObj = loadAndPruneVideoCache({ noteTtlMs: noteTtl, fileTtlMs: fileTtl });
    const found = findVideoCacheEntry(cacheObj.entries, {
      bvid: idObj.bvid || '',
      aid: idObj.aid || '',
      page: activePageNum,
    });
    const curNow = now();
    const noteExpiresAt = curNow + noteTtl;
    const prev = found.entry;
    const cacheKey = found.key || `${idObj.bvid || `av${idObj.aid}`}:p${activePageNum}`;
    const nextEntry = {
      ...(prev || {}),
      key: cacheKey,
      bvid: prev?.bvid || idObj.bvid || '',
      aid: prev?.aid || idObj.aid || '',
      page: activePageNum,
      clipMode: ['head-tail-5m', 'head-tail-15m'].includes(prev?.clipMode) ? prev.clipMode : 'full',
      title: String(prev?.title || title || ''),
      createdAt: Number(prev?.createdAt) || curNow,
      lastWatchedAt: Number(prev?.lastWatchedAt) || curNow,
      watchCount: Math.max(1, Number(prev?.watchCount) || 1),
      watchNote: cleanNote,
      noteUpdatedAt: curNow,
      noteExpiresAt,
      expiresAt: noteExpiresAt,
      watchedBySessions: {
        ...(prev?.watchedBySessions || {}),
        ...(sessionKey ? { [String(sessionKey)]: curNow } : {}),
      },
    };
    cacheObj.entries[cacheKey] = nextEntry;
    saveVideoCache(cacheObj);
    return {
      ok: true,
      key: cacheKey,
      bvid: nextEntry.bvid,
      aid: nextEntry.aid,
      page: activePageNum,
      clipMode: nextEntry.clipMode,
      title: nextEntry.title,
      watchNote: cleanNote,
      noteUpdatedAt: new Date(curNow).toISOString(),
      noteExpiresAt: new Date(noteExpiresAt).toISOString(),
      fileCached: Boolean(nextEntry.filePath && Number(nextEntry.fileExpiresAt) > curNow && fs.existsSync(nextEntry.filePath)),
      ...(nextEntry.fileExpiresAt > curNow ? { fileExpiresAt: new Date(Number(nextEntry.fileExpiresAt)).toISOString() } : {}),
    };
  }

  async function requestPlayUrl({ bvid, aid, cid, params = {}, cred, wbiImg, referer }) {
    const base = {
      ...(bvid ? { bvid } : { avid: aid }),
      cid,
      ...params,
    };
    const urlStr = wbiImg
      ? `${API_ORIGIN}/x/player/wbi/playurl?${signWbi(base, wbiImg, now())}`
      : `${API_ORIGIN}/x/player/playurl?${new URLSearchParams(base).toString()}`;
    return apiGetJson(urlStr, { cred, referer });
  }

  function clipModeRank(mode) {
    if (mode === 'full') return 3;
    if (mode === 'head-tail-15m') return 2;
    if (mode === 'head-tail-5m') return 1;
    return 0;
  }

  async function encodeHeadTailClip({
    ffmpegBin,
    inputSpec,
    httpHeaders = '',
    tailStartSec,
    segmentSec = BILI_GROUP_HEAD_TAIL_SEGMENT_SEC,
    outPath,
  }) {
    const inputArgs = (ss) => [
      ...(httpHeaders ? ['-headers', httpHeaders] : []),
      '-ss', String(Math.max(0, Math.floor(ss))),
      '-t', String(segmentSec),
      '-i', inputSpec,
    ];
    const isLongTotal = segmentSec > 300;
    const attempts = isLongTotal
      ? [
          { height: 360, fps: 6, crf: 32, audioBr: '40k', withAudio: true },
          { height: 360, fps: 4, crf: 35, audioBr: '32k', withAudio: true },
          { height: 270, fps: 3, crf: 37, audioBr: '24k', withAudio: true },
          { height: 360, fps: 5, crf: 33, audioBr: '', withAudio: false },
          { height: 270, fps: 3, crf: 37, audioBr: '', withAudio: false },
        ]
      : [
          { height: 480, fps: 8, crf: 30, audioBr: '48k', withAudio: true },
          { height: 360, fps: 6, crf: 33, audioBr: '40k', withAudio: true },
          { height: 270, fps: 4, crf: 37, audioBr: '24k', withAudio: true },
          { height: 480, fps: 8, crf: 30, audioBr: '', withAudio: false },
          { height: 270, fps: 3, crf: 37, audioBr: '', withAudio: false },
        ];
    const encTimeoutMs = isLongTotal ? 180_000 : 120_000;
    for (const cfg of attempts) {
      const filterComplex = cfg.withAudio
        ? `[0:v]scale=-2:'min(${cfg.height},ih)',fps=${cfg.fps},setpts=PTS-STARTPTS[v0];[0:a]asetpts=PTS-STARTPTS[a0];[1:v]scale=-2:'min(${cfg.height},ih)',fps=${cfg.fps},setpts=PTS-STARTPTS[v1];[1:a]asetpts=PTS-STARTPTS[a1];[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]`
        : `[0:v]scale=-2:'min(${cfg.height},ih)',fps=${cfg.fps},setpts=PTS-STARTPTS[v0];[1:v]scale=-2:'min(${cfg.height},ih)',fps=${cfg.fps},setpts=PTS-STARTPTS[v1];[v0][v1]concat=n=2:v=1:a=0[v]`;
      const args = [
        '-hide_banner', '-loglevel', 'error', '-y',
        ...inputArgs(0),
        ...inputArgs(tailStartSec),
        '-filter_complex', filterComplex,
        '-map', '[v]',
        ...(cfg.withAudio ? ['-map', '[a]'] : []),
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', String(cfg.crf),
        '-pix_fmt', 'yuv420p',
        ...(cfg.withAudio ? ['-c:a', 'aac', '-ac', '1', '-b:a', cfg.audioBr] : ['-an']),
        '-movflags', '+faststart',
        outPath,
      ];
      try {
        await runFfmpegArgs(ffmpegBin, args, encTimeoutMs);
        if (fs.existsSync(outPath)) {
          const buf = fs.readFileSync(outPath);
          if (isValidMp4Buffer(buf) && buf.length <= BILI_NATIVE_TARGET_MAX_BYTES) {
            return { ok: true, buffer: buf };
          }
        }
      } catch {}
    }
    return { ok: false, buffer: null };
  }

  async function downloadBiliNativeVideo({
    bvid,
    aid,
    cid,
    durationSec,
    cred,
    wbiImg,
    referer,
    cacheKey,
    isOwner = false,
    groupFullMaxSec = BILI_GROUP_FULL_MAX_DURATION_SEC,
    ownerFullMaxSec = BILI_OWNER_FULL_MAX_DURATION_SEC,
    groupHeadTailSec = BILI_GROUP_HEAD_TAIL_SEGMENT_SEC,
    ownerHeadTailSec = BILI_OWNER_HEAD_TAIL_SEGMENT_SEC,
  }) {
    const fullLimitSec = isOwner ? ownerFullMaxSec : groupFullMaxSec;
    const needHeadTail = durationSec > fullLimitSec;
    const clipMode = needHeadTail ? (isOwner ? 'head-tail-15m' : 'head-tail-5m') : 'full';
    const segSec = Math.max(
      1,
      Number(isOwner ? ownerHeadTailSec : groupHeadTailSec)
        || (isOwner ? BILI_OWNER_HEAD_TAIL_SEGMENT_SEC : BILI_GROUP_HEAD_TAIL_SEGMENT_SEC),
    );
    const tailStartSec = needHeadTail
      ? Math.max(segSec, Math.floor(durationSec - segSec))
      : 0;
    const rawMaxBytes = isOwner ? BILI_NATIVE_OWNER_RAW_MAX_BYTES : BILI_NATIVE_RAW_DOWNLOAD_MAX_BYTES;
    const resolvedFfmpeg = resolveLiveFfmpeg();

    if (needHeadTail && !resolvedFfmpeg) {
      return {
        ok: false,
        clipMode,
        reason: `视频时长 ${formatSec(durationSec)} 超过${isOwner ? '主人 30 分钟' : '群友 10 分钟'}完整点播上限，需 FFmpeg 截取头尾各 ${isOwner ? '15' : '5'} 分钟，但未检测到 ffmpeg`,
      };
    }

    let rawMp4 = null;
    let sourceTag = '';
    let remoteStreamCandidate = '';

    const progressiveQns = durationSec > 600
      ? [32, 16, 64]
      : [64, 32, 16];
    for (const qn of progressiveQns) {
      try {
        const playRes = await requestPlayUrl({
          bvid,
          aid,
          cid,
          cred,
          wbiImg,
          referer,
          params: { qn, fnval: 1, fourk: 0, platform: 'html5', high_quality: qn >= 32 ? 1 : 0 },
        });
        if (playRes?.code !== 0 || playRes?.data?.is_preview) continue;
        const durlObj = Array.isArray(playRes?.data?.durl) && playRes.data.durl.length === 1
          ? playRes.data.durl[0]
          : null;
        if (!durlObj) continue;
        const streamUrls = sortBiliStreamUrls([
          durlObj.url,
          ...(Array.isArray(durlObj.backup_url) ? durlObj.backup_url : []),
        ]);
        if (!remoteStreamCandidate) {
          for (const u of streamUrls) {
            const safeU = sanitizeSafeBiliStreamUrl(u);
            if (safeU) {
              remoteStreamCandidate = safeU;
              break;
            }
          }
        }
        if (Number(durlObj.size) > rawMaxBytes) continue;
        for (const candidateUrl of streamUrls.slice(0, 3)) {
          try {
            const fetched = await fetchSafeBiliBytes(candidateUrl, {
              referer,
              maxBytes: rawMaxBytes + 1,
              timeoutMs: 60_000,
            });
            if (fetched.buffer.length <= rawMaxBytes && isValidMp4Buffer(fetched.buffer)) {
              rawMp4 = fetched.buffer;
              sourceTag = `progressive-qn${qn}`; 
              break;
            }
          } catch {}
        }
        if (rawMp4) break;
      } catch {}
    }

    if (!rawMp4 && needHeadTail && resolvedFfmpeg && remoteStreamCandidate) {
      let tmpDir = '';
      try {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-bili-ht-'));
        const outPath = path.join(tmpDir, 'head_tail.mp4');
        const httpHeaders = `Referer: ${referer}\r\nUser-Agent: ${DEFAULT_UA}\r\n`;
        const ht = await encodeHeadTailClip({
          ffmpegBin: resolvedFfmpeg,
          inputSpec: remoteStreamCandidate,
          httpHeaders,
          tailStartSec,
          segmentSec: segSec,
          outPath,
        });
        if (ht.ok && ht.buffer) {
          const filePath = path.resolve(mediaCacheDir(), buildBiliCacheFileName(cacheKey, clipMode));
          atomicWriteBinaryFile(filePath, ht.buffer);
          return {
            ok: true,
            filePath,
            mimeType: 'video/mp4',
            bytes: ht.buffer.length,
            transcoded: true,
            source: isOwner ? 'remote-head-tail-15m' : 'remote-head-tail-5m',
            clipMode,
            fullLimitSec,
            headSec: segSec,
            tailStartSec,
            tailSec: Math.min(segSec, Math.max(0, durationSec - tailStartSec)),
          };
        }
      } catch {
      } finally {
        if (tmpDir) {
          try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
        }
      }
    }

    if (!rawMp4 && resolvedFfmpeg) {
      let tmpDir = '';
      try {
        const dashRes = await requestPlayUrl({
          bvid,
          aid,
          cid,
          cred,
          wbiImg,
          referer,
          params: { qn: durationSec > 600 ? 32 : 64, fnval: 16, fourk: 0 },
        });
        const dash = dashRes?.code === 0 && !dashRes?.data?.is_preview ? dashRes?.data?.dash : null;
        const videos = Array.isArray(dash?.video) ? dash.video : [];
        const audios = Array.isArray(dash?.audio) ? dash.audio : [];
        const estBytes = (t) => Number(t?.size) || Math.round(((Number(t?.bandwidth) || 0) * Math.max(10, durationSec || 60)) / 8);
        const maxH = durationSec > 600 ? 480 : 720;
        const targetH = durationSec > 600 ? 480 : 720;
        const videoTrackCap = Math.max(45 * 1024 * 1024, rawMaxBytes - 20 * 1024 * 1024);
        const pickVideo = videos
          .filter((v) => (!v.height || Number(v.height) <= maxH) && estBytes(v) <= videoTrackCap)
          .sort((a, b) => {
            const aAvc = /^avc/i.test(String(a.codecs || '')) ? 0 : 1;
            const bAvc = /^avc/i.test(String(b.codecs || '')) ? 0 : 1;
            if (aAvc !== bAvc) return aAvc - bAvc;
            return Math.abs((Number(a.height) || 0) - targetH) - Math.abs((Number(b.height) || 0) - targetH)
              || estBytes(a) - estBytes(b);
          })[0] || videos.sort((a, b) => estBytes(a) - estBytes(b))[0];
        const pickAudio = audios
          .filter((a) => estBytes(a) <= 20 * 1024 * 1024)
          .sort((a, b) => (Number(a.bandwidth) || 0) - (Number(b.bandwidth) || 0))[0] || null;

        const downloadTrack = async (track, maxBytes) => {
          if (!track) return null;
          const urls = sortBiliStreamUrls([
            track.baseUrl || track.base_url || track.url,
            ...(Array.isArray(track.backupUrl) ? track.backupUrl : []),
            ...(Array.isArray(track.backup_url) ? track.backup_url : []),
          ]);
          for (const u of urls.slice(0, 3)) {
            try {
              const fetched = await fetchSafeBiliBytes(u, { referer, maxBytes: maxBytes + 1, timeoutMs: 60_000 });
              if (fetched.buffer.length <= maxBytes && isValidMp4Buffer(fetched.buffer)) {
                return fetched.buffer;
              }
            } catch {}
          }
          return null;
        };

        if (pickVideo) {
          const [vBuf, aBuf] = await Promise.all([
            downloadTrack(pickVideo, videoTrackCap),
            pickAudio ? downloadTrack(pickAudio, 20 * 1024 * 1024) : Promise.resolve(null),
          ]);
          if (vBuf) {
            tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-bili-mux-'));
            const vPath = path.join(tmpDir, 'v.m4s');
            const outPath = path.join(tmpDir, 'mux.mp4');
            fs.writeFileSync(vPath, vBuf);
            const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', vPath];
            if (aBuf) {
              const aPath = path.join(tmpDir, 'a.m4s');
              fs.writeFileSync(aPath, aBuf);
              args.push('-i', aPath);
            }
            args.push('-c', 'copy', '-movflags', '+faststart', outPath);
            await runFfmpegArgs(resolvedFfmpeg, args, 45_000);
            if (fs.existsSync(outPath)) {
              const muxBuf = fs.readFileSync(outPath);
              if (isValidMp4Buffer(muxBuf)) {
                rawMp4 = muxBuf;
                sourceTag = aBuf ? 'dash-mux' : 'dash-video-only';
              }
            }
          }
        }
      } catch {
      } finally {
        if (tmpDir) {
          try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
        }
      }
    }

    if (!rawMp4) {
      return {
        ok: false,
        clipMode,
        reason: '未能拉取可播放的 B 站视频流（可能是大会员/版权受限或节点超时）',
      };
    }

    let finalBuf = rawMp4;
    let transcoded = false;

    if (needHeadTail) {
      let tmpDir = '';
      try {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-bili-ht-'));
        const inPath = path.join(tmpDir, 'in.mp4');
        const outPath = path.join(tmpDir, 'head_tail.mp4');
        fs.writeFileSync(inPath, finalBuf);
        const ht = await encodeHeadTailClip({
          ffmpegBin: resolvedFfmpeg,
          inputSpec: inPath,
          tailStartSec,
          segmentSec: segSec,
          outPath,
        });
        if (!ht.ok || !ht.buffer) {
          return {
            ok: false,
            clipMode,
            reason: `超长视频头尾各 ${isOwner ? '15' : '5'} 分钟拼接失败，已自动降级为字幕/热评/画面预览模式`,
          };
        }
        finalBuf = ht.buffer;
        transcoded = true;
      } catch (err) {
        return { ok: false, clipMode, reason: `头尾截取拼接失败：${err?.message || err}` };
      } finally {
        if (tmpDir) {
          try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
        }
      }
    } else if (finalBuf.length > BILI_NATIVE_TARGET_MAX_BYTES) {
      if (!resolvedFfmpeg) {
        return {
          ok: false,
          clipMode,
          reason: `视频体积 (${Math.round(finalBuf.length / 1024 / 1024)}MB) 超过原生直看上限 (${Math.round(BILI_NATIVE_TARGET_MAX_BYTES / 1024 / 1024)}MB) 且未检测到 ffmpeg 压缩`,
        };
      }
      let tmpDir = '';
      try {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-bili-cmp-'));
        const inPath = path.join(tmpDir, 'in.mp4');
        const outPath = path.join(tmpDir, 'out.mp4');
        fs.writeFileSync(inPath, finalBuf);
        const passes = durationSec > 900
          ? [
              { height: 360, fps: 6, crf: 32, audioBr: '40k' },
              { height: 360, fps: 4, crf: 35, audioBr: '32k' },
              { height: 270, fps: 3, crf: 37, audioBr: '24k' },
            ]
          : [
              { height: 480, fps: 8, crf: 30, audioBr: '48k' },
              { height: 360, fps: 6, crf: 34, audioBr: '40k' },
              { height: 270, fps: 4, crf: 37, audioBr: '24k' },
            ];
        let compressed = null;
        for (const p of passes) {
          await runFfmpegArgs(resolvedFfmpeg, [
            '-hide_banner',
            '-loglevel', 'error',
            '-y',
            '-i', inPath,
            '-vf', `scale=-2:'min(${p.height},ih)',fps=${p.fps}`,
            '-c:v', 'libx264',
            '-preset', 'veryfast',
            '-crf', String(p.crf),
            '-pix_fmt', 'yuv420p',
            '-c:a', 'aac',
            '-ac', '1',
            '-b:a', p.audioBr,
            '-movflags', '+faststart',
            outPath,
          ], 120_000);
          if (fs.existsSync(outPath)) {
            const cmpBuf = fs.readFileSync(outPath);
            if (isValidMp4Buffer(cmpBuf) && cmpBuf.length <= BILI_NATIVE_TARGET_MAX_BYTES) {
              compressed = cmpBuf;
              break;
            }
          }
        }
        if (!compressed) {
          return {
            ok: false,
            clipMode,
            reason: '视频压缩后仍超出 14MB 体积上限，已自动降级为字幕/热评/画面预览模式',
          };
        }
        finalBuf = compressed;
        transcoded = true;
      } catch (err) {
        return { ok: false, clipMode, reason: `本地视频压缩失败：${err?.message || err}` };
      } finally {
        if (tmpDir) {
          try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
        }
      }
    }

    const filePath = path.resolve(mediaCacheDir(), buildBiliCacheFileName(cacheKey, clipMode));
    atomicWriteBinaryFile(filePath, finalBuf);
    return {
      ok: true,
      filePath,
      mimeType: 'video/mp4',
      bytes: finalBuf.length,
      transcoded,
      source: sourceTag,
      clipMode,
      fullLimitSec,
      ...(needHeadTail
        ? {
            headSec: segSec,
            tailStartSec,
            tailSec: Math.min(segSec, Math.max(0, durationSec - tailStartSec)),
          }
        : {}),
    };
  }

  // ── 视频阅读（元信息 + WBI 字幕 + 热评 + 1天视频 / 3天看片笔记缓存） ─────────
  async function resolveShortUrlIfNeeded(rawInput) {
    let text = String(rawInput || '').trim();
    for (let hop = 0; hop < 3; hop += 1) {
      const m = text.match(/https?:\/\/(?:b23\.tv|bili2233\.cn)\/[A-Za-z0-9_-]+/i);
      if (!m) return text;
      try {
        await throttle();
        const res = await fetchImpl(m[0], {
          method: 'GET',
          redirect: 'manual',
          headers: { 'user-agent': DEFAULT_UA },
          signal: AbortSignal.timeout(10_000),
        });
        const loc = res.headers?.get?.('location') || '';
        if (!loc) return text;
        const u = new URL(loc, m[0]);
        const host = u.hostname.toLowerCase();
        if (host === 'bilibili.com' || host.endsWith('.bilibili.com')) {
          return u.href;
        }
        if (host === 'b23.tv' || host === 'bili2233.cn') {
          text = u.href;
          continue;
        }
        return text;
      } catch {
        return text;
      }
    }
    return text;
  }

  const cacheDmPictures = messages => cachePictures(getStateDir(), [...messages].reverse());
  const pageSize = n => Math.max(1, Math.min(30, Math.floor(Number(n) || 10)));

  async function readComments(type, oid, { limit, query, picturesOnly, cacheImages, cred, referer } = {}) {
    if (![1, 11, 12, 17].includes(Number(type)) || !/^[1-9]\d{0,23}$/.test(oid)) throw new Error('动态评论类型或 ID 无效');
    const wanted = pageSize(limit);
    // /x/v2/reply accepts at most 20 per page. Keep ps stable across pages.
    const ps = query || picturesOnly ? 20 : Math.min(20, wanted);
    const url = API_ORIGIN + '/x/v2/reply?type=' + Number(type) + '&oid=' + oid + '&sort=2&ps=' + ps;
    const res = await apiGetJson(url + '&pn=1', { cred, referer });
    if (res?.code !== 0 || !res.data) throw new Error('B 站评论读取失败');
    const options = { query, picturesOnly, limit: wanted };
    let commentsPartial = false;
    let comments = selectComments(res.data, options);
    const rows = res.data.replies || [];
    const total = res.data.page?.count;
    if (comments.length < wanted && rows.length === ps && (total == null || Number(total) > ps)) {
      const next = await apiGetJson(url + '&pn=2', { cred, referer }).catch(() => null);
      if (next?.code === 0 && next.data) {
        // Share the ID set across pinned and repeated replies on both pages.
        comments = selectComments({ ...res.data, replies: rows.concat(next.data.replies || []) }, options);
      } else {
        commentsPartial = true;
      }
    }
    const pics = comments.flatMap(c => c.pictures || []);
    if (cacheImages) await cachePictures(getStateDir(), pics);
    return { comments, ...(commentsPartial && { commentsPartial: true }), ...(pics.some(p => p.localImagePath) && { commentImageHint: '用 read_file(Path=localImagePath) 查看缓存的评论配图' }) };
  }

  async function getUserDynamics(mid, { limit, cacheImages } = {}) {
    if (!/^[1-9]\d{0,19}$/.test(mid)) throw new Error('B 站 UID 无效');
    const cred = loadStoredCred();
    const nav = await getNav({ cred });
    if (!nav?.data?.wbi_img) throw new Error('无法获取 B 站动态 WBI 签名密钥');
    const query = signWbi({ host_mid: mid, features: 'itemOpusStyle' }, nav.data.wbi_img, now());
    const res = await apiGetJson(API_ORIGIN + '/x/polymer/web-dynamic/v1/feed/space?' + query,
      { cred, referer: 'https://space.bilibili.com/' + mid + '/dynamic' });
    if (res?.code !== 0 || !Array.isArray(res.data?.items)) throw new Error('B 站动态读取失败');
    const dynamics = res.data.items.slice(0, pageSize(limit)).map(dynamicSummary);
    if (cacheImages) await cachePictures(getStateDir(), dynamics.flatMap(d => d.pictures));
    return { dynamics };
  }

  async function readVideo(rawInput, {
    page = 0,
    includeSubtitles = true,
    includeComments = true,
    visual = 'none',
    maxSubtitleLines = 120,
    maxComments = 10, commentQuery, picturesOnly, cacheImages,
    forceRewatch = false,
    isOwner = false,
    sessionKey = '',
    videoCacheTtlMs = 0,
    noteCacheTtlMs = BILI_WATCH_NOTE_TTL_MS,
    fileCacheTtlMs = BILI_VIDEO_FILE_TTL_MS,
    groupFullMaxSec = BILI_GROUP_FULL_MAX_DURATION_SEC,
    ownerFullMaxSec = BILI_OWNER_FULL_MAX_DURATION_SEC,
    groupHeadTailSec = BILI_GROUP_HEAD_TAIL_SEGMENT_SEC,
    ownerHeadTailSec = BILI_OWNER_HEAD_TAIL_SEGMENT_SEC,
  } = {}) {
    const resolvedText = await resolveShortUrlIfNeeded(rawInput);
    const idObj = parseVideoIdentifier(resolvedText);
    if (!idObj) {
      throw new Error('未识别到有效的 B 站 BV 号或 av 号（示例：BV1xx411c7mD）');
    }

    const cred = loadStoredCred();
    const nav = await getNav({ cred });
    const wbiImg = nav?.data?.wbi_img;

    const viewParams = idObj.bvid ? { bvid: idObj.bvid } : { aid: idObj.aid };
    const viewUrl = wbiImg
      ? `${API_ORIGIN}/x/web-interface/wbi/view?${signWbi(viewParams, wbiImg, now())}`
      : `${API_ORIGIN}/x/web-interface/view?${new URLSearchParams(viewParams).toString()}`;

    const viewRes = await apiGetJson(viewUrl, { cred, useCache: true });
    if (viewRes?.code !== 0 || !viewRes?.data) {
      throw new Error(`读取视频信息失败：${viewRes?.message || `code=${viewRes?.code}`}`);
    }

    const d = viewRes.data;
    const bvid = String(d.bvid || idObj.bvid || '');
    const aid = String(d.aid || idObj.aid || '');
    const desiredPage = Number(page) > 0 ? Number(page) : (idObj.page || 1);
    const pagesArr = Array.isArray(d.pages) ? d.pages : [];
    const matchedPageObj = pagesArr.find((p) => Number(p.page) === desiredPage) || pagesArr[0] || null;
    const cid = String(matchedPageObj?.cid || d.cid || '');
    const activePageNum = Number(matchedPageObj?.page || 1);
    const referer = bvid ? `https://www.bilibili.com/video/${bvid}/` : 'https://www.bilibili.com/';
    const coverUrl = String(d.pic ?? '').replace(/^http:\/\//i, 'https://');

    const summary = {
      ok: true,
      bvid,
      aid,
      cid,
      page: activePageNum,
      partTitle: matchedPageObj?.part ? String(matchedPageObj.part) : '',
      url: bvid
        ? `https://www.bilibili.com/video/${bvid}${activePageNum > 1 ? `?p=${activePageNum}` : ''}`
        : `https://www.bilibili.com/video/av${aid}`,
      coverUrl,
      title: String(d.title ?? ''),
      desc: String(d.desc ?? '').slice(0, 1500),
      durationSec: Number(matchedPageObj?.duration ?? d.duration ?? 0) || 0,
      durationText: formatSec(matchedPageObj?.duration ?? d.duration),
      pubdate: d.pubdate ? new Date(Number(d.pubdate) * 1000).toLocaleString('zh-CN', { hour12: false }) : '',
      owner: {
        mid: String(d.owner?.mid ?? ''),
        name: String(d.owner?.name ?? ''),
      },
      stat: {
        view: Number(d.stat?.view ?? 0),
        danmaku: Number(d.stat?.danmaku ?? 0),
        reply: Number(d.stat?.reply ?? 0),
        like: Number(d.stat?.like ?? 0),
        coin: Number(d.stat?.coin ?? 0),
        favorite: Number(d.stat?.favorite ?? 0),
        share: Number(d.stat?.share ?? 0),
      },
      pages: pagesArr
        .slice(0, 20)
        .map((p) => ({ page: p.page, cid: String(p.cid), part: String(p.part ?? ''), duration: p.duration })),
      subtitle: null,
      comments: [],
    };

    if (includeSubtitles && cid && wbiImg) {
      try {
        const pUrl = `${API_ORIGIN}/x/player/wbi/v2?${signWbi({ bvid, cid }, wbiImg, now())}`;
        const pRes = await apiGetJson(pUrl, { cred, referer });
        let tracks = Array.isArray(pRes?.data?.subtitle?.subtitles) ? pRes.data.subtitle.subtitles : [];
        if (!tracks.length && aid && activePageNum === 1) {
          const ext = encodeURIComponent(JSON.stringify({ video_type: 1 }));
          const p2 = await apiGetJson(
            `${API_ORIGIN}/x/v2/subtitle/web/view?oid=${encodeURIComponent(aid)}&pid=${encodeURIComponent(aid)}&context_ext=${ext}&type=1&cur_production_type=0&preferred_language=ai-zh&playlist_switch=0`,
            { cred, referer },
          );
          if (Array.isArray(p2?.data?.subtitle?.subtitles) && p2.data.subtitle.subtitles.length > 0) {
            tracks = p2.data.subtitle.subtitles;
          }
        }
        const picked = tracks.find((t) => /^zh/i.test(String(t.lan)))
          || tracks.find((t) => /ai-zh/i.test(String(t.lan)))
          || tracks[0];
        if (picked && picked.subtitle_url) {
          const subUrl = String(picked.subtitle_url).startsWith('http')
            ? String(picked.subtitle_url)
            : `https:${picked.subtitle_url}`;
          const parsedSubUrl = new URL(subUrl);
          if (parsedSubUrl.hostname.endsWith('.hdslb.com') || parsedSubUrl.hostname.endsWith('.bilibili.com')) {
            await throttle();
            const subResp = await fetchImpl(parsedSubUrl.href, {
              headers: { 'user-agent': DEFAULT_UA, referer },
              signal: AbortSignal.timeout(15_000),
            });
            if (subResp.ok) {
              const subJson = await subResp.json().catch(() => null);
              const bodyArr = Array.isArray(subJson?.body) ? subJson.body : [];
              if (bodyArr.length > 0) {
                const limitLines = Math.min(400, Math.max(10, Number(maxSubtitleLines) || 120));
                summary.subtitle = {
                  lan: String(picked.lan || ''),
                  lanDoc: String(picked.lan_doc || ''),
                  totalLines: bodyArr.length,
                  truncated: bodyArr.length > limitLines,
                  lines: bodyArr.slice(0, limitLines).map((item) => `[${formatSec(item.from)}] ${String(item.content ?? '').trim()}`),
                };
              }
            }
          }
        }
      } catch {}
    }

    if (includeComments && aid) {
      try {
        Object.assign(summary, await readComments(1, aid, {
          limit: maxComments, query: commentQuery, picturesOnly, cacheImages, cred, referer,
        }));
      } catch {}
    }

    const normVisual = String(visual || 'none').toLowerCase();
    const noteTtl = Math.max(60_000, Number(videoCacheTtlMs || noteCacheTtlMs) || BILI_WATCH_NOTE_TTL_MS);
    const fileTtl = Math.max(60_000, Number(fileCacheTtlMs) || BILI_VIDEO_FILE_TTL_MS);
    const fullLimitSec = isOwner ? ownerFullMaxSec : groupFullMaxSec;
    const requestedClipMode = summary.durationSec > fullLimitSec
      ? (isOwner ? 'head-tail-15m' : 'head-tail-5m')
      : 'full';
    const cacheObj = loadAndPruneVideoCache({ noteTtlMs: noteTtl, fileTtlMs: fileTtl });
    const foundCache = findVideoCacheEntry(cacheObj.entries, { bvid, aid, page: activePageNum });
    const cacheKey = foundCache.key || `${bvid || `av${aid}`}:p${activePageNum}`;
    const existing = foundCache.entry;
    const curNow = now();
    const isFreshWatched = Boolean(existing && Number(existing.noteExpiresAt || existing.expiresAt) > curNow && Number(existing.watchCount || 0) >= 1);
    const cacheSatisfiesClip = Boolean(
      isFreshWatched
      && clipModeRank(existing.clipMode || 'full') >= clipModeRank(requestedClipMode),
    );
    let existingFileSize = 0;
    if (existing?.filePath && Number(existing.fileExpiresAt) > curNow && fs.existsSync(existing.filePath)) {
      try { existingFileSize = fs.statSync(existing.filePath).size; } catch { existingFileSize = 0; }
    }
    const hasFreshFile = Boolean(
      existing
      && existingFileSize > 0
      && existingFileSize <= BILI_NATIVE_TARGET_MAX_BYTES
      && clipModeRank(existing.clipMode || 'full') >= clipModeRank(requestedClipMode),
    );
    if (isFreshWatched && existing?.watchNote) {
      summary.watchNote = String(existing.watchNote);
    }

    if (normVisual === 'native') {
      if (cacheSatisfiesClip && !forceRewatch) {
        const noteExp = Number(existing.noteExpiresAt || existing.expiresAt);
        const fileExp = hasFreshFile ? Number(existing.fileExpiresAt) : 0;
        summary.video = {
          ok: true,
          mode: 'cached-watched',
          clipMode: existing.clipMode || 'full',
          alreadyWatched: true,
          cached: true,
          fileCached: hasFreshFile,
          watchCount: Number(existing.watchCount) || 1,
          watchedAt: new Date(Number(existing.lastWatchedAt || existing.createdAt || curNow)).toISOString(),
          noteExpiresAt: new Date(noteExp).toISOString(),
          expiresAt: new Date(noteExp).toISOString(),
          ...(fileExp ? { fileExpiresAt: new Date(fileExp).toISOString() } : {}),
          bytes: hasFreshFile ? (Number(existing.bytes) || 0) : 0,
          watchNote: String(existing.watchNote || ''),
          noteUpdatedAt: existing.noteUpdatedAt ? new Date(Number(existing.noteUpdatedAt)).toISOString() : '',
          note: existing.watchNote
            ? '命中3天看片笔记缓存：该视频近期已看过，直接参考 watchNote 看片笔记与下方元信息/热评互动即可，无需重复调用 read_file 观看'
            : '命中3天观看记录缓存：该视频近期已看过，无需重复调用 read_file 观看；仅当明确要求重看画面细节时传 forceRewatch=true',
        };
        summary.visual = null;
      } else if (cacheSatisfiesClip && forceRewatch && hasFreshFile) {
        const st = fs.statSync(existing.filePath);
        const nextNoteExp = curNow + noteTtl;
        existing.watchCount = (Number(existing.watchCount) || 1) + 1;
        existing.lastWatchedAt = curNow;
        existing.noteExpiresAt = nextNoteExp;
        existing.expiresAt = nextNoteExp;
        if (sessionKey) {
          existing.watchedBySessions = { ...(existing.watchedBySessions || {}), [String(sessionKey)]: curNow };
        }
        saveVideoCache(cacheObj);
        summary.video = {
          ok: true,
          mode: 'native',
          clipMode: existing.clipMode || 'full',
          filePath: existing.filePath,
          mimeType: 'video/mp4',
          bytes: st.size,
          cached: true,
          fileCached: true,
          alreadyWatched: true,
          rewatching: true,
          watchCount: existing.watchCount,
          watchNote: String(existing.watchNote || ''),
          fileExpiresAt: new Date(Number(existing.fileExpiresAt)).toISOString(),
          noteExpiresAt: new Date(nextNoteExp).toISOString(),
          expiresAt: new Date(nextNoteExp).toISOString(),
          note: '命中1天本地视频缓存（免重复下载），可直接调用 read_file 原生重看',
        };
        summary.visual = null;
      } else {
        const dl = await downloadBiliNativeVideo({
          bvid,
          aid,
          cid,
          durationSec: summary.durationSec,
          cred,
          wbiImg,
          referer,
          cacheKey,
          isOwner,
          groupFullMaxSec,
          ownerFullMaxSec,
          groupHeadTailSec,
          ownerHeadTailSec,
        });
        if (dl.ok && dl.filePath) {
          const noteExpiresAt = curNow + noteTtl;
          const fileExpiresAt = curNow + fileTtl;
          const nextWatchCount = (Number(existing?.watchCount) || 0) + 1;
          const prevFilePath = existing?.filePath && existing.filePath !== dl.filePath ? existing.filePath : '';
          if (prevFilePath && BILI_NATIVE_CACHE_FILE_RE.test(path.basename(prevFilePath))) {
            try { if (fs.existsSync(prevFilePath)) fs.unlinkSync(prevFilePath); } catch {}
          }
          cacheObj.entries[cacheKey] = {
            key: cacheKey,
            bvid,
            aid,
            cid,
            page: activePageNum,
            clipMode: dl.clipMode || requestedClipMode,
            title: summary.title,
            ownerName: summary.owner.name,
            durationSec: summary.durationSec,
            filePath: dl.filePath,
            mimeType: dl.mimeType,
            bytes: dl.bytes,
            source: dl.source,
            transcoded: Boolean(dl.transcoded),
            createdAt: Number(existing?.createdAt) || curNow,
            fileCreatedAt: curNow,
            fileExpiresAt,
            lastWatchedAt: curNow,
            noteExpiresAt,
            expiresAt: noteExpiresAt,
            watchCount: nextWatchCount,
            watchNote: String(existing?.watchNote || ''),
            noteUpdatedAt: Number(existing?.noteUpdatedAt) || 0,
            watchedBySessions: {
              ...(existing?.watchedBySessions || {}),
              ...(sessionKey ? { [String(sessionKey)]: curNow } : {}),
            },
          };
          saveVideoCache(cacheObj);
          const isHeadTail = dl.clipMode === 'head-tail-5m' || dl.clipMode === 'head-tail-15m';
          const segMinLabel = dl.clipMode === 'head-tail-15m' ? '15' : '5';
          const clipDesc = isHeadTail
            ? `原片 ${summary.durationText} 超出${isOwner ? '主人 30 分钟' : '群友 10 分钟'}完整点播上限，已自动拼接头 ${segMinLabel} 分钟（00:00–${formatSec(dl.headSec)}）与尾 ${segMinLabel} 分钟（${formatSec(dl.tailStartSec)}–${summary.durationText}）`
            : `完整视频 ${summary.durationText}（未裁切）`;
          summary.video = {
            ok: true,
            mode: 'native',
            clipMode: dl.clipMode || requestedClipMode,
            fullLimitSec: dl.fullLimitSec || fullLimitSec,
            ...(isHeadTail
              ? { headSec: dl.headSec, tailStartSec: dl.tailStartSec, tailSec: dl.tailSec }
              : {}),
            filePath: dl.filePath,
            mimeType: dl.mimeType,
            bytes: dl.bytes,
            cached: false,
            fileCached: true,
            alreadyWatched: Boolean(isFreshWatched),
            ...(isFreshWatched && forceRewatch ? { rewatching: true } : {}),
            transcoded: Boolean(dl.transcoded),
            source: dl.source,
            watchNote: String(existing?.watchNote || ''),
            fileExpiresAt: new Date(fileExpiresAt).toISOString(),
            noteExpiresAt: new Date(noteExpiresAt).toISOString(),
            expiresAt: new Date(noteExpiresAt).toISOString(),
            note: `${clipDesc}已解析到本地（视频缓存1天），请调用 read_file 原生观看画面与声音，并在看完后保存3天看片笔记以免重复观看`,
          };
          summary.visual = null;
        } else {
          summary.video = {
            ok: false,
            mode: 'fallback',
            clipMode: dl.clipMode || requestedClipMode,
            reason: dl.reason || '未能拉取本地视频流，已自动降级为画面预览模式',
          };
          summary.visual = await buildVideoVisual({
            bvid,
            cid,
            durationSec: summary.durationSec,
            coverUrl,
            cred,
            wbiImg,
            referer,
            mode: summary.subtitle ? 'cover' : 'grid',
          });
        }
      }
    } else if (normVisual === 'grid' || (normVisual === 'auto' && !summary.subtitle)) {
      summary.visual = await buildVideoVisual({
        bvid,
        cid,
        durationSec: summary.durationSec,
        coverUrl,
        cred,
        wbiImg,
        referer,
        mode: 'grid',
      });
    } else if (normVisual === 'cover' || (normVisual === 'auto' && summary.subtitle)) {
      summary.visual = await buildVideoVisual({
        bvid,
        cid,
        durationSec: summary.durationSec,
        coverUrl,
        cred,
        wbiImg,
        referer,
        mode: 'cover',
      });
    } else {
      summary.visual = null;
    }

    return summary;
  }

  async function searchVideos(keyword, { page = 1, limit = 10 } = {}) {
    const kw = String(keyword || '').trim();
    if (!kw) throw new Error('搜索关键词不能为空');
    const cred = loadStoredCred();
    const nav = await getNav({ cred });
    if (!nav?.data?.wbi_img) {
      throw new Error(`无法获取 B 站 WBI 签名密钥：${nav?.message || '请先在控制台扫码登录 B 站账号'}`);
    }
    const pn = Math.max(1, Math.round(Number(page) || 1));
    const ps = Math.min(25, Math.max(1, Math.round(Number(limit) || 10)));
    const q = signWbi({ search_type: 'video', keyword: kw.slice(0, 80), page: pn, page_size: ps }, nav.data.wbi_img, now());
    const res = await apiGetJson(`${API_ORIGIN}/x/web-interface/wbi/search/type?${q}`, {
      cred,
      referer: 'https://search.bilibili.com/',
    });
    if (res?.code !== 0) {
      throw new Error(`搜索失败：${res?.message || `code=${res?.code}`}`);
    }
    const list = Array.isArray(res?.data?.result) ? res.data.result : [];
    return {
      ok: true,
      keyword: kw,
      page: pn,
      items: list.slice(0, ps).map((row) => ({
        bvid: String(row.bvid ?? ''),
        aid: String(row.aid ?? ''),
        title: String(row.title ?? '').replace(/<[^>]+>/g, '').trim(),
        author: String(row.author ?? ''),
        mid: String(row.mid ?? ''),
        play: Number(row.play ?? 0),
        danmaku: Number(row.video_review ?? row.danmaku ?? 0),
        duration: String(row.duration ?? ''),
        description: String(row.description ?? '').slice(0, 200),
        url: row.bvid ? `https://www.bilibili.com/video/${row.bvid}` : '',
      })),
    };
  }

  // ── 收件箱（回复我的 / @我的）与私信读写 ───────────────────────────────────
  async function resolveCommentTextFromThread({ cred, businessId, oid, root, parent, mid }) {
    if (!oid || !mid) return '';
    const replyType = [11, 17].includes(Number(businessId)) ? Number(businessId) : 1;
    const threadRoot = root && String(root) !== '0' ? String(root) : String(parent || '');
    if (!threadRoot) return '';
    const url = `${API_ORIGIN}/x/v2/reply/reply?type=${replyType}&oid=${encodeURIComponent(oid)}&root=${encodeURIComponent(threadRoot)}&ps=20&pn=1`;
    const res = await apiGetJson(url, { cred });
    if (res?.code !== 0 || !res?.data) return '';
    const list = [];
    if (res.data.root) list.push(res.data.root);
    if (Array.isArray(res.data.replies)) list.push(...res.data.replies);
    const byUser = list.filter((r) => String(r?.mid ?? r?.member?.mid ?? '') === String(mid));
    if (!byUser.length) return '';
    const exactHit = parent
      ? (byUser.find((r) => String(r?.rpid_str ?? r?.rpid ?? '') === String(parent))
        || [...byUser].reverse().find((r) => String(r?.parent_str ?? r?.parent ?? '') === String(parent)))
      : null;
    const picked = exactHit || byUser[byUser.length - 1];
    return String(picked?.content?.message ?? '').trim().slice(0, 400);
  }

  async function getInbox({ kind = 'all', limit = 15 } = {}) {
    const cred = loadStoredCred();
    if (!cred) throw new BiliAuthError('尚未连接 B 站账号，请先在控制台「B站接入」页扫码登录');
    const kinds = kind === 'reply' ? ['reply'] : kind === 'at' ? ['at'] : ['reply', 'at'];
    const items = [];
    for (const k of kinds) {
      const res = await apiGetJson(`${API_ORIGIN}/x/msgfeed/${k}?platform=web&build=0&mobi_app=web`, { cred });
      if (res?.code !== 0) {
        throw new Error(`读取收件箱(${k})失败：${res?.message || `code=${res?.code}`}`);
      }
      const arr = Array.isArray(res?.data?.items) ? res.data.items : [];
      for (const it of arr) {
        const uri = String(it.item?.native_uri || it.item?.uri || '');
        let rootId = String(it.item?.root_id ?? '');
        if ((!rootId || rootId === '0') && k === 'at' && uri.includes('?')) {
          try {
            rootId = String(new URLSearchParams(uri.split('?')[1]).get('comment_root_id') || '');
          } catch {}
        }
        const oid = String(it.item?.subject_id ?? '');
        const parent = String(it.item?.source_id ?? '');
        const mid = String(it.user?.mid ?? '');
        const businessId = Number(it.item?.business_id ?? 1);
        let content = String(it.item?.source_content ?? '').trim().slice(0, 400);
        if (!content && oid && mid) {
          try {
            content = await resolveCommentTextFromThread({ cred, businessId, oid, root: rootId, parent, mid });
          } catch {}
        }
        items.push({
          kind: k,
          id: String(it.id ?? ''),
          ts: Number(it.reply_time ?? it.at_time ?? 0),
          timeText: (it.reply_time || it.at_time)
            ? new Date(Number(it.reply_time || it.at_time) * 1000).toLocaleString('zh-CN', { hour12: false })
            : '',
          mid,
          uname: String(it.user?.nickname ?? ''),
          content: content || '（请回读原帖评论楼层查看详情）',
          targetTitle: String(it.item?.title ?? '').trim().slice(0, 160),
          businessId,
          oid,
          root: rootId,
          parent,
          bvid: BV_RE.exec(uri)?.[1] || '',
          uri: String(it.item?.uri ?? ''),
        });
      }
    }
    items.sort((a, b) => b.ts - a.ts);
    const maxItems = Math.min(40, Math.max(1, Number(limit) || 15));
    return { ok: true, count: Math.min(items.length, maxItems), items: items.slice(0, maxItems) };
  }

  async function getDmHistory(talkerMid, { limit = 20 } = {}) {
    const mid = String(talkerMid || '').trim();
    if (!SAFE_MID_RE.test(mid)) throw new Error('对方 B 站 UID 格式无效');
    const cred = loadStoredCred();
    if (!cred) throw new BiliAuthError('尚未连接 B 站账号，请先在控制台「B站接入」页扫码登录');
    const nav = await getNav({ cred });
    if (!nav?.data?.wbi_img) {
      throw new Error(`无法获取私信签名密钥：${nav?.message || '登录态可能已失效'}`);
    }
    assertNotBanned();
    const size = Math.min(50, Math.max(5, Number(limit) || 20));
    const q = signWbi({ talker_id: mid, session_type: 1, size, begin_seqno: 0 }, nav.data.wbi_img, now());
    const headers = await buildHeaders(cred, 'https://message.bilibili.com/');
    await throttle();
    const res = await fetchImpl(`${VC_ORIGIN}/svr_sync/v1/svr_sync/fetch_session_msgs?${q}`, {
      headers,
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 412 || res.status === 429) {
      try { await res.body?.cancel?.(); } catch {}
      handleBiliWriteOrPollFailure(res, null, '读取私信');
    }
    if (!res.ok) {
      try { await res.body?.cancel?.(); } catch {}
      throw new Error(`读取私信失败（HTTP ${res.status}）`);
    }
    const body = await readResponseExactJson(res);
    handleBiliWriteOrPollFailure(res, body, '读取私信');
    if (body?.code !== 0) {
      throw new Error(`读取私信失败：${body?.message || `code=${body?.code}`}`);
    }
    banState.streak = 0;
    const rawList = Array.isArray(body?.data?.messages) ? body.data.messages : [];
    const normalized = rawList.map(normalizeDmRow);
    const withdrawnSet = new Set(normalized.filter((r) => r.type === 5 && r.withdrawnKey).map((r) => r.withdrawnKey));
    const visible = normalized
      .filter((r) => r.type !== 5 && !withdrawnSet.has(r.key))
      .sort((a, b) => a.ts - b.ts);
    return {
      ok: true,
      talkerMid: mid,
      selfMid: String(nav.data?.mid || cred.mid || ''),
      messages: visible.slice(-size),
    };
  }

  async function uploadImage(filePath) {
    const remote = Buffer.isBuffer(filePath);
    const abs = remote ? '' : path.resolve(String(filePath || '').trim());
    if (!remote && (!fs.existsSync(abs) || !fs.statSync(abs).isFile())) {
      throw new Error(`图片文件不存在：${abs}`);
    }
    const ext = remote ? '.' + sniffImage(filePath)?.format : path.extname(abs).toLowerCase();
    if (!IMAGE_MIME_MAP[ext]) {
      throw new Error('仅支持上传 PNG / JPG / GIF / WEBP 图片');
    }
    const buf = remote ? filePath : fs.readFileSync(abs);
    if (!buf.length || buf.length > 15 * 1024 * 1024) {
      throw new Error('图片文件为空或超过 15MB 限制');
    }
    const cred = loadStoredCred();
    if (!cred) throw new BiliAuthError('尚未连接 B 站账号');

    const sha = crypto.createHash('sha256').update(cred.sessdata.slice(0, 16)).update('\0').update(buf).digest('hex');
    const cache = readJsonSafe(picCacheFile(), {}) || {};
    const hit = cache[sha];
    if (hit && hit.at && now() - hit.at < 24 * 3600 * 1000 && hit.image_url) {
      return hit;
    }

    assertNotBanned();
    const headers = await buildHeaders(cred, 'https://t.bilibili.com/');
    const fd = new FormData();
    fd.append('csrf', cred.bili_jct);
    fd.append('file_up', new Blob([buf], { type: IMAGE_MIME_MAP[ext] }), remote ? 'sticker' + ext : path.basename(abs));
    fd.append('category', 'daily');
    fd.append('biz', 'new_dyn');

    await throttle();
    const res = await fetchImpl(`${API_ORIGIN}/x/dynamic/feed/draw/upload_bfs`, {
      method: 'POST',
      headers,
      body: fd,
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 412 || res.status === 429) {
      try { await res.body?.cancel?.(); } catch {}
      handleBiliWriteOrPollFailure(res, null, '上传图片至 B 站');
    }
    const j = await readResponseExactJson(res).catch(() => ({}));
    handleBiliWriteOrPollFailure(res, j, '上传图片至 B 站');
    if (!res.ok || j?.code !== 0 || !j?.data?.image_url) {
      throw new Error(`上传图片至 B 站失败：${j?.message || `HTTP ${res.status} code=${j?.code}`}`);
    }
    banState.streak = 0;
    const imgUrl = String(j.data.image_url).replace(/^http:\/\//i, 'https://');
    const record = {
      at: now(),
      image_url: imgUrl,
      image_width: Number(j.data.image_width) || 240,
      image_height: Number(j.data.image_height) || 240,
      img_size: Number(j.data.img_size) || Math.ceil(buf.length / 1024),
      bytes: buf.length,
      imageType: IMAGE_SHORT_TYPE[ext] || 'png',
    };
    cache[sha] = record;
    const keys = Object.keys(cache);
    if (keys.length > 100) {
      for (const k of keys.slice(0, keys.length - 100)) delete cache[k];
    }
    atomicWriteSecretJson(picCacheFile(), cache);
    return record;
  }

  async function sendDm({ toMid, text = '', imagePath = '', allowedMids = null } = {}) {
    const receiver = String(toMid || '').trim();
    if (!SAFE_MID_RE.test(receiver)) {
      throw new Error('收信人 B 站 UID 格式无效');
    }
    if (Array.isArray(allowedMids)) {
      const allowSet = new Set(allowedMids.map((x) => String(x || '').trim()).filter(Boolean));
      if (!allowSet.has(receiver)) {
        throw new Error(`安全白名单拦截：目标 UID (${receiver}) 不在已授权的 B 站私信白名单内`);
      }
    }

    const msgText = String(text || '').trim();
    const imgPath = Buffer.isBuffer(imagePath) ? imagePath : String(imagePath || '').trim();
    if (!msgText && !imgPath) {
      throw new Error('私信文字与图片不能同时为空');
    }
    if (msgText.length > 500) {
      throw new Error(`私信单条不能超过 500 字（当前 ${msgText.length} 字）`);
    }

    const cred = loadStoredCred();
    if (!cred) throw new BiliAuthError('尚未连接 B 站账号，请先扫码登录');
    const nav = await getNav({ cred });
    const senderMid = String(nav?.data?.mid || cred.mid || '');
    if (!SAFE_MID_RE.test(senderMid)) {
      throw new BiliAuthError('B站登录态已失效，请重新扫码登录');
    }
    if (senderMid === receiver) {
      throw new Error('B站不支持给当前登录账号自己发送私信，请填写你自己的另一个主人 UID');
    }

    const headers = {
      ...(await buildHeaders(cred, 'https://message.bilibili.com/')),
      origin: 'https://message.bilibili.com',
      'content-type': 'application/x-www-form-urlencoded',
    };
    const devId = getStableDevId();
    const receipts = [];

    const postSingleMsg = async (msgType, contentJson) => {
      const form = new URLSearchParams();
      form.set('msg[sender_uid]', senderMid);
      form.set('msg[receiver_id]', receiver);
      form.set('msg[receiver_type]', '1');
      form.set('msg[msg_type]', String(msgType));
      form.set('msg[msg_status]', '0');
      form.set('msg[timestamp]', String(Math.floor(now() / 1000)));
      form.set('msg[dev_id]', devId);
      form.set('msg[new_face_version]', '1');
      form.set('msg[content]', contentJson);
      form.set('csrf', cred.bili_jct);
      form.set('csrf_token', cred.bili_jct);

      assertNotBanned();
      await throttle();
      const res = await fetchImpl(`${VC_ORIGIN}/web_im/v1/web_im/send_msg`, {
        method: 'POST',
        headers,
        body: form.toString(),
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status === 412 || res.status === 429) {
        try { await res.body?.cancel?.(); } catch {}
        handleBiliWriteOrPollFailure(res, null, 'B站私信发送');
      }
      const j = await readResponseExactJson(res).catch(() => ({}));
      handleBiliWriteOrPollFailure(res, j, 'B站私信发送');
      if (!res.ok || j?.code !== 0) {
        throw new Error(`B站私信发送失败：${j?.message || `HTTP ${res.status} code=${j?.code}`}`);
      }
      banState.streak = 0;
      return String(j?.data?.msg_key ?? j?.data?.msg_seqno ?? 'ok');
    };

    if (msgText) {
      receipts.push(await postSingleMsg(1, JSON.stringify({ content: msgText })));
    }
    if (imgPath) {
      const pic = await uploadImage(imgPath);
      receipts.push(
        await postSingleMsg(
          2,
          JSON.stringify({
            url: pic.image_url,
            width: pic.image_width,
            height: pic.image_height,
            imageType: pic.imageType,
            original: 1,
            size: pic.bytes,
          }),
        ),
      );
    }

    return {
      ok: true,
      senderMid,
      toMid: receiver,
      receipts,
    };
  }

  async function sendComment({
    bvid = '',
    oid = '',
    type = 1,
    root = '',
    parent = '',
    message = '',
    imagePath = '',
    dailyLimit = 10,
  } = {}) {
    const msg = String(message || '').trim();
    if (!msg) throw new Error('评论内容不能为空');
    if (msg.length > 1000) throw new Error(`评论长度不能超过 1000 字（当前 ${msg.length} 字）`);

    const quota = getTodayQuota(dailyLimit);
    if (dailyLimit <= 0 || quota.commentsUsed >= dailyLimit) {
      throw new Error(`已达今日 B 站评论发送上限（${quota.commentsUsed}/${dailyLimit}），已拦截发送`);
    }

    const cred = loadStoredCred();
    if (!cred) throw new BiliAuthError('尚未连接 B 站账号，请先扫码登录');
    const nav = await getNav({ cred });
    if (!nav?.data?.isLogin || !nav?.data?.wbi_img) {
      throw new BiliAuthError('B站登录态已失效，请重新扫码登录');
    }

    let resolvedOid = String(oid || '').trim();
    let resolvedBvid = String(bvid || '').trim();
    if (!resolvedOid && resolvedBvid) {
      const v = await readVideo(resolvedBvid, { includeSubtitles: false, includeComments: false });
      resolvedOid = v.aid;
      resolvedBvid = v.bvid;
    }
    if (!resolvedOid) {
      throw new Error('缺少目标视频 BV 号或评论区 oid');
    }

    let resolvedRoot = String(root || '').trim();
    const resolvedParent = String(parent || '').trim();
    if (resolvedParent && (!resolvedRoot || resolvedRoot === '0')) {
      resolvedRoot = resolvedParent;
    }
    const isTopLevelVideoComment = !resolvedRoot && !resolvedParent && Boolean(resolvedBvid);
    if (isTopLevelVideoComment && hasCommentedVideo(resolvedBvid)) {
      throw new Error(`已对该视频 (${resolvedBvid}) 发表过一级评论，已跳过重复评论`);
    }

    const params = {
      type: String(type || 1),
      oid: resolvedOid,
      message: msg,
      plat: '1',
      csrf: cred.bili_jct,
    };
    if (resolvedRoot) params.root = resolvedRoot;
    if (resolvedParent) params.parent = resolvedParent;

    const imgPath = Buffer.isBuffer(imagePath) ? imagePath : String(imagePath || '').trim();
    if (imgPath) {
      const pic = await uploadImage(imgPath);
      params.pictures = JSON.stringify([
        {
          img_src: pic.image_url,
          img_width: pic.image_width,
          img_height: pic.image_height,
          img_size: pic.img_size,
        },
      ]);
    }

    const signedQuery = signWbi(params, nav.data.wbi_img, now());
    const wRidMatch = signedQuery.match(/(?:^|&)w_rid=([^&]+)/);
    const wtsMatch = signedQuery.match(/(?:^|&)wts=([^&]+)/);
    const postUrl = wRidMatch && wtsMatch
      ? `${API_ORIGIN}/x/v2/reply/add?w_rid=${wRidMatch[1]}&wts=${wtsMatch[1]}`
      : `${API_ORIGIN}/x/v2/reply/add`;

    const referer = resolvedBvid ? `https://www.bilibili.com/video/${resolvedBvid}/` : 'https://www.bilibili.com/';
    const headers = {
      ...(await buildHeaders(cred, referer)),
      origin: 'https://www.bilibili.com',
      'content-type': 'application/x-www-form-urlencoded',
    };

    assertNotBanned();
    await throttle();
    const res = await fetchImpl(postUrl, {
      method: 'POST',
      headers,
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 412 || res.status === 429) {
      try { await res.body?.cancel?.(); } catch {}
      handleBiliWriteOrPollFailure(res, null, 'B站评论发送');
    }
    const j = await readResponseExactJson(res).catch(() => ({}));
    handleBiliWriteOrPollFailure(res, j, 'B站评论发送');
    if (!res.ok || j?.code !== 0) {
      throw new Error(`评论发送失败：${j?.message || `HTTP ${res.status} code=${j?.code}`}`);
    }
    banState.streak = 0;
    const rpid = String(j?.data?.rpid_str ?? j?.data?.rpid ?? '');
    incrementCommentQuota();
    if (isTopLevelVideoComment) {
      markCommentedVideo(resolvedBvid);
    }
    return {
      ok: true,
      rpid,
      oid: resolvedOid,
      bvid: resolvedBvid,
      url: resolvedBvid && rpid ? `https://www.bilibili.com/video/${resolvedBvid}/#reply${rpid}` : '',
    };
  }

  // ── 后台增量轮询（带游标基线防历史重放） ───────────────────────────────────
  async function pollNewEvents(biliCfg = {}) {
    const cfg = normalizeBiliConfig(biliCfg);
    if (!cfg.enabled) return { dms: [], mentions: [] };
    const cred = loadStoredCred();
    if (!cred || banState.until > now()) return { dms: [], mentions: [] };

    const cursors = readJsonSafe(cursorFile(), { dm: {}, inbox: { initialized: false, lastTs: 0, seenIds: [] } }) || {
      dm: {},
      inbox: { initialized: false, lastTs: 0, seenIds: [] },
    };
    cursors.dm = cursors.dm && typeof cursors.dm === 'object' ? cursors.dm : {};
    cursors.inbox = cursors.inbox && typeof cursors.inbox === 'object'
      ? cursors.inbox
      : { initialized: false, lastTs: 0, seenIds: [] };

    let dirty = false;
    const newDms = [];
    const newMentions = [];

    if (cfg.listenDm) {
      const watchMids = [...new Set([cfg.ownerMid, ...cfg.allowMids].filter((x) => SAFE_MID_RE.test(x)))];
      for (const mid of watchMids) {
        if (cred.mid && mid === cred.mid) continue;
        try {
          const hist = await getDmHistory(mid, { limit: 20 });
          const incoming = hist.messages.filter((m) => m.sender === mid);
          const cur = cursors.dm[mid];
          if (!cur || typeof cur.lastTs !== 'number') {
            // 首次为该 UID 建立静默游标基线：严格以服务端现有消息的最大时间戳为准（空会话设为 0），
            // 防止用户本机时钟快于 B 站服务器时钟时漏掉开启监听后刚收到的新消息！
            const maxTs = incoming.reduce((acc, m) => Math.max(acc, m.ts), 0);
            cursors.dm[mid] = {
              lastTs: maxTs,
              seenKeys: incoming.slice(-30).map((m) => m.key),
            };
            dirty = true;
            continue;
          }
          const seenSet = new Set(Array.isArray(cur.seenKeys) ? cur.seenKeys : []);
          const fresh = incoming.filter((m) => m.ts > cur.lastTs || (m.ts === cur.lastTs && !seenSet.has(m.key)));
          if (fresh.length > 0) {
            for (const m of fresh) {
              newDms.push({ talkerMid: mid, ...m });
              seenSet.add(m.key);
              if (m.ts > cur.lastTs) cur.lastTs = m.ts;
            }
            cur.seenKeys = [...seenSet].slice(-50);
            dirty = true;
          }
        } catch {}
      }
    }

    if (cfg.listenMentions) {
      try {
        const allowSet = new Set([cfg.ownerMid, ...cfg.allowMids].filter(Boolean));
        if (allowSet.size > 0) {
          const inbox = await getInbox({ kind: 'all', limit: 15 });
          const selfMid = cred.mid || '';
          const relevant = inbox.items.filter((it) => it.mid && it.mid !== selfMid && allowSet.has(it.mid));
          if (!cursors.inbox.initialized) {
            const maxTs = relevant.reduce((acc, it) => Math.max(acc, it.ts), 0);
            cursors.inbox = {
              initialized: true,
              lastTs: maxTs,
              seenIds: relevant.slice(0, 30).map((it) => `${it.kind}:${it.id}`),
            };
            dirty = true;
          } else {
            const seenSet = new Set(Array.isArray(cursors.inbox.seenIds) ? cursors.inbox.seenIds : []);
            const fresh = relevant
              .filter((it) => {
                const uidKey = `${it.kind}:${it.id}`;
                return it.ts > cursors.inbox.lastTs || (it.ts === cursors.inbox.lastTs && !seenSet.has(uidKey));
              })
              .reverse();
            if (fresh.length > 0) {
              for (const it of fresh) {
                newMentions.push(it);
                seenSet.add(`${it.kind}:${it.id}`);
                if (it.ts > cursors.inbox.lastTs) cursors.inbox.lastTs = it.ts;
              }
              cursors.inbox.seenIds = [...seenSet].slice(-80);
              dirty = true;
            }
          }
        }
      } catch {}
    }

    if (dirty) {
      try { atomicWriteSecretJson(cursorFile(), cursors); } catch {}
    }

    return { dms: newDms, mentions: newMentions };
  }

  /**
   * 0-Token 本地静默选题器：
   * 仅在作息时间窗内且未超日配额时搜索候选，过滤黑名单与历史已读视频后，
   * 预先提取好字幕 + 热评 + 九宫格雪碧图，最后一次性交付给上层唤醒大模型（绝不空转烧 Token，绝不自动点赞）。
   */
  async function runSilentRoamPick(biliCfg = {}, { force = false } = {}) {
    const cfg = normalizeBiliConfig(biliCfg);
    if (!force && !cfg.roamEnabled) {
      return { triggered: false, reason: 'roam_disabled' };
    }
    const nowDate = new Date(now());
    const todayStr = nowDate.toLocaleDateString('sv-SE');
    if (!force && !isTimeInWindow(cfg.roamWindow, nowDate)) {
      return { triggered: false, reason: 'outside_window' };
    }

    const store = readJsonSafe(roamFile(), { date: todayStr, count: 0, seenBvids: [] }) || {
      date: todayStr,
      count: 0,
      seenBvids: [],
    };
    const usedToday = store.date === todayStr ? (Number(store.count) || 0) : 0;
    if (!force && cfg.roamDailyMax > 0 && usedToday >= cfg.roamDailyMax) {
      return { triggered: false, reason: 'daily_quota_reached' };
    }
    if (banState.until > now()) {
      return { triggered: false, reason: 'ban_cooldown' };
    }

    const keywords = cfg.roamKeywords.length > 0 ? [...cfg.roamKeywords] : ['哈基米'];
    for (let i = keywords.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [keywords[i], keywords[j]] = [keywords[j], keywords[i]];
    }
    const seenSet = new Set(Array.isArray(store.seenBvids) ? store.seenBvids : []);
    const blackLower = cfg.roamBlacklist.map((w) => w.toLowerCase());
    let pickedKw = keywords[0];
    let candidates = [];
    const kwTryList = keywords.slice(0, Math.min(2, keywords.length));
    for (const kw of kwTryList) {
      pickedKw = kw;
      for (let page = 1; page <= 3; page += 1) {
        const searchRes = await searchVideos(kw, { page, limit: 25 });
        const items = Array.isArray(searchRes?.items) ? searchRes.items : [];
        candidates = items.filter((item) => {
          if (!item.bvid || seenSet.has(item.bvid)) return false;
          const hay = `${item.title} ${item.description || ''}`.toLowerCase();
          if (blackLower.some((bw) => bw && hay.includes(bw))) return false;
          return true;
        });
        if (candidates.length > 0 || items.length < 15) break;
      }
      if (candidates.length > 0) break;
    }

    if (candidates.length === 0) {
      return { triggered: false, reason: 'no_fresh_candidates', keyword: pickedKw };
    }

    const chosen = candidates[0];
    const detail = await readVideo(chosen.bvid, {
      visual: 'auto',
      maxSubtitleLines: 90,
      maxComments: 8,
    });

    const nextSeen = [...seenSet, chosen.bvid].slice(-600);
    atomicWriteSecretJson(roamFile(), {
      date: todayStr,
      count: usedToday + 1,
      lastRoamAt: nowDate.toISOString(),
      lastBvid: chosen.bvid,
      seenBvids: nextSeen,
      commentedBvids: Array.isArray(store.commentedBvids) ? store.commentedBvids : [],
    });

    return {
      triggered: true,
      keyword: pickedKw,
      video: detail,
      roamUsedToday: usedToday + 1,
    };
  }

  return {
    qrStart,
    qrPoll,
    qrCancel,
    loginWithCookie,
    logout,
    getStatus,
    checkRelation,
    readVideo, getUserDynamics, readComments, cacheDmPictures,
    searchVideos,
    getInbox,
    getDmHistory,
    uploadImage,
    sendDm,
    sendComment,
    hasCommentedVideo,
    getCommentQuotaStatus,
    pollNewEvents,
    runSilentRoamPick,
    fetchSafeBiliBytes,
    saveVideoWatchNote,
    getVideoCache: (opts) => loadAndPruneVideoCache(opts),
  };
}
