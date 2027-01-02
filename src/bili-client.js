import { fallbackChannel } from './runtime-error-telemetry.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { renderQrDataUrl } from './bili-qr.js';
import { resolveDataDir } from './runtime-paths.js';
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
  QR_TTL_MS,
  QR_POLL_INTERVAL_MS,
  NAV_TTL_MS,
  META_CACHE_TTL_MS,
  THROTTLE_GAP_MS,
  BAN_CODES,
  DEFAULT_UA,
  SAFE_MID_RE,
  atomicWriteSecretJson,
  readJsonSafe,
  readResponseExactJson,
} from './bili/helpers-and-wbi.js';
import { discardResponse, createBiliMedia } from './v5/bili-media.js';
import { createCommentQuota, createBiliActivity } from './v5/bili-activity.js';
import { createBiliInbox } from './v5/bili-inbox.js';
import { createVideoReader, createReadTools } from './v5/bili-video-reader.js';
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
function createOptions({
  dataDir = '',
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  throttleGapMs = THROTTLE_GAP_MS,
  ffmpegPath = '',
  getFfmpegPath = null,
  getExtraRoots = null,
} = {}) {
  const resolveLiveFfmpeg = () =>
    detectFfmpegBinary(typeof getFfmpegPath === 'function' ? getFfmpegPath() : ffmpegPath, {
      extraRoots: typeof getExtraRoots === 'function' ? getExtraRoots() : [],
    });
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
  return {
    now,
    fetchImpl,
    throttleGapMs,
    resolveLiveFfmpeg,
    getStateDir,
    credFile,
    buvidFile,
    devIdFile,
    cursorFile,
    quotaFile,
    picCacheFile,
    roamFile,
    videoCacheFile,
    mediaCacheDir,
  };
}
function createThrottle({ now, throttleGapMs }) {
  let lastReqAt = 0;
  let reqChain = Promise.resolve();
  function throttle() {
    if (throttleGapMs <= 0) return Promise.resolve();
    const step = reqChain.then(async () => {
      const elapsed = now() - lastReqAt;
      if (elapsed < throttleGapMs) {
        await new Promise((r) => setTimeout(r, throttleGapMs - elapsed));
      }
      lastReqAt = now();
    });
    reqChain = step.catch((cause) => fallbackChannel.publish('bili-client:fallback:throttle', cause));
    return step;
  }
  return throttle;
}
function createStorage({ now, fetchImpl, credFile, devIdFile, buvidFile }, throttle) {
  function loadStoredCred() {
    const raw = readJsonSafe(credFile(), null);
    if (!raw || typeof raw !== 'object') return null;
    try {
      const parsed = parseBiliCookieInput(raw);
      return {
        ...parsed,
        mid: SAFE_MID_RE.test(String(raw.mid ?? '')) ? String(raw.mid) : parsed.dedeUserId || '',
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
    } catch (cause) {
      fallbackChannel.publish('bili-client:lookup:getStableDevId.readFileSync', cause);
    }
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
        buvid4: cached && typeof cached.buvid4 === 'string' ? cached.buvid4 : '',
        bNut: cached && cached.bNut ? String(cached.bNut) : String(Math.floor(now() / 1000)),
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
      if (!res.ok) {
        await res.body?.cancel?.().catch(() => {});
        return { buvid3: '', buvid4: '', bNut: '' };
      }
      const j = await readResponseExactJson(res);
      const b3 = String(j?.data?.b_3 ?? '').trim();
      const b4 = String(j?.data?.b_4 ?? '').trim();
      const bNut = String(Math.floor(now() / 1000));
      if (j?.code === 0 && b3) {
        atomicWriteSecretJson(buvidFile(), {
          buvid3: b3,
          buvid4: b4,
          bNut,
          at: new Date(now()).toISOString(),
        });
        return { buvid3: b3, buvid4: b4, bNut };
      }
    } catch (cause) {
      fallbackChannel.publish('bili-client:write:ensureBuvidBundle.atomicWriteSecretJson', cause);
    }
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
  return { loadStoredCred, getStableDevId, ensureBuvid, buildHeaders };
}
function createApi({ now, fetchImpl }, throttle, { loadStoredCred, buildHeaders }) {
  const metaCache = new Map();
  let banState = { until: 0, streak: 0, why: '' };
  function recordBan(why) {
    banState.streak += 1;
    const mins = Math.min(30, 5 * 2 ** (banState.streak - 1));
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
      return {
        code: -412,
        message: `B站风控退避保护中（${banState.why}），约 ${leftMin} 分钟后自动恢复`,
      };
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
      await discardResponse(res);
      const mins = recordBan(`HTTP ${res.status}`);
      return { code: -412, message: `触发 B 站限流（HTTP ${res.status}），已自动熔断保护 ${mins} 分钟` };
    }
    if (!res.ok) {
      await discardResponse(res);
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
  return { banState, metaCache, apiGetJson, assertNotBanned, handleBiliWriteOrPollFailure };
}
function createNetwork(options) {
  const throttle = createThrottle(options);
  const storage = createStorage(options, throttle);
  const api = createApi(options, throttle, storage);
  return { ...options, ...storage, ...api, throttle };
}
function createAccount({ loadStoredCred, now, apiGetJson, metaCache, cursorFile, ensureBuvid, credFile }) {
  let navCache = { at: 0, mid: '', data: null };
  let writeTail = Promise.resolve();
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
    try {
      fs.unlinkSync(cursorFile());
    } catch (cause) {
      if (cause.code === 'ENOENT') return;
      fallbackChannel.publish('bili-client:cleanup:clearStateCacheOnAccountChange.unlinkSync', cause);
    }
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
        face: String(d.face ?? '')
          .replace(/^http:\/\//i, 'https://')
          .slice(0, 500),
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
    writeTail = task.catch((cause) => fallbackChannel.publish('bili-client:write:verifyAndPersistCredentials', cause));
    return task;
  }
  return {
    getNav,
    clearStateCacheOnAccountChange,
    verifyAndPersistCredentials,
    get navCache() {
      return navCache;
    },
  };
}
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
function createQrPoller({ now, fetchImpl }, { verifyAndPersistCredentials }, activeSession) {
  async function qrPoll(id) {
    const s = activeSession();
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
          const setCookies = hasGetSetCookie ? res.headers.getSetCookie() : res.headers?.get?.('set-cookie') ? [res.headers.get('set-cookie')] : [];
          for (const item of setCookies) {
            const segments = hasGetSetCookie ? [String(item)] : String(item).split(/,(?=\s*(?:SESSDATA|bili_jct|buvid3|DedeUserID)=)/);
            for (const seg of segments) {
              const pair = seg.split(';', 1)[0] ?? '';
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
            } catch (cause) {
              fallbackChannel.publish('bili-client:lookup:qrPoll.URL', cause);
            }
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
          s.error = err instanceof BiliAuthError ? err.message : `扫码验证失败：${err instanceof Error ? err.message : err}`;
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
  return qrPoll;
}
function createLogin(network, account) {
  const { now, throttle, fetchImpl, credFile } = network;
  const { verifyAndPersistCredentials, clearStateCacheOnAccountChange } = account;
  let qrSession = null;
  let nextQrStartAt = 0;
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
      session.error = err instanceof BiliAuthError ? err.message : `二维码生成失败：${err instanceof Error ? err.message : err}`;
      throw err instanceof BiliAuthError ? err : new BiliAuthError(session.error);
    }
  }
  function qrCancel(id = '') {
    const s = qrSession;
    if (!s || (id && s.id !== id)) return { status: 'cancelled' };
    if (!['success', 'expired', 'cancelled', 'error'].includes(s.status)) {
      s.status = 'cancelled';
    }
    try {
      s.controller.abort();
    } catch (cause) {
      fallbackChannel.publish('bili-client:cleanup:qrCancel.abort', cause);
    }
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
      fs.unlinkSync(credFile());
    } catch (cause) {
      if (cause.code !== 'ENOENT') {
        fallbackChannel.publish('bili-client:cleanup:logout.unlinkSync', cause);
      }
    }
    return { ok: true };
  }
  const qrPoll = createQrPoller(network, account, () => qrSession);
  return { qrStart, qrPoll, qrCancel, loginWithCookie, logout };
}
function createStatus({ loadStoredCred, apiGetJson, banState, now, resolveLiveFfmpeg, roamFile }, navigation, getTodayQuota) {
  const { getNav } = navigation;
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
    const roamUsedToday = roamStore.date === todayStr ? Number(roamStore.count) || 0 : 0;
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
    const cached = navigation.navCache.mid === cred.sessdata.slice(0, 12) && now() - navigation.navCache.at < NAV_TTL_MS ? navigation.navCache.data : null;
    let onlineValid = false;
    let expired = false;
    let onlineError = '';
    if (verifyOnline || cached || !account.mid || !account.uname) {
      const nav = verifyOnline || !cached ? await getNav({ cred, force: verifyOnline }).catch(() => null) : cached;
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
        if (navigation.navCache.mid === cred.sessdata.slice(0, 12)) navigation.navCache.data = null;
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
  return { getStatus, checkRelation };
}
function createClientServices(options) {
  const network = createNetwork(createOptions(options));
  const account = createAccount(network);
  const { getNav } = account;
  const login = createLogin(network, account);
  const quota = createCommentQuota(network.now, network.quotaFile, network.roamFile);
  const status = createStatus(network, account, quota.getTodayQuota);
  const {
    throttle,
    fetchImpl,
    getStateDir,
    apiGetJson,
    loadStoredCred,
    now,
    buildHeaders,
    resolveLiveFfmpeg,
    videoCacheFile,
    mediaCacheDir,
    banState,
    assertNotBanned,
    handleBiliWriteOrPollFailure,
    picCacheFile,
    getStableDevId,
    cursorFile,
    roamFile,
  } = network;
  const reads = createReadTools({
    throttle,
    fetchImpl,
    getStateDir,
    apiGetJson,
    loadStoredCred,
    now,
    getNav,
  });
  const media = createBiliMedia({
    now,
    fetchImpl,
    throttle,
    getStateDir,
    apiGetJson,
    resolveLiveFfmpeg,
    videoCacheFile,
    mediaCacheDir,
    resolveShortUrlIfNeeded: reads.resolveShortUrlIfNeeded,
  });
  const inbox = createBiliInbox({
    now,
    loadStoredCred,
    apiGetJson,
    getNav,
    fetchImpl,
    banState,
    throttle,
    buildHeaders,
    assertNotBanned,
    handleBiliWriteOrPollFailure,
    picCacheFile,
    getStableDevId,
  });
  const services = {
    ...quota,
    ...reads,
    ...media,
    ...inbox,
    getNav,
    now,
    loadStoredCred,
    throttle,
    fetchImpl,
    apiGetJson,
    resolveLiveFfmpeg,
    mediaCacheDir,
    cursorFile,
    roamFile,
    banState,
    assertNotBanned,
    handleBiliWriteOrPollFailure,
    buildHeaders,
  };
  return { services, login, status };
}
export function createBiliClient(options = {}) {
  const { services, login, status } = createClientServices(options);
  const { qrStart, qrPoll, qrCancel, loginWithCookie, logout } = login;
  const { getStatus, checkRelation } = status;
  const {
    getUserDynamics,
    readComments,
    cacheDmPictures,
    searchVideos,
    getInbox,
    getDmHistory,
    uploadImage,
    sendDm,
    hasCommentedVideo,
    getCommentQuotaStatus,
    fetchSafeBiliBytes,
    saveVideoWatchNote,
    loadAndPruneVideoCache,
  } = services;
  const readVideo = createVideoReader(services);
  const { sendComment, pollNewEvents, runSilentRoamPick } = createBiliActivity(services, readVideo);
  return {
    qrStart,
    qrPoll,
    qrCancel,
    loginWithCookie,
    logout,
    getStatus,
    checkRelation,
    readVideo,
    getUserDynamics,
    readComments,
    cacheDmPictures,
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
    getVideoCache: loadAndPruneVideoCache,
  };
}
