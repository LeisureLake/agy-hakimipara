/**
 * 社交媒体外链视频提取与安全下载引擎 (src/social-video-extractor.js)
 *
 * 目标：无需预装 yt-dlp，纯 Node.js 原生支持解析微博（含 t.cn 短链、weibo.com/tv/show/1034:...、
 * video.weibo.com、weibo.com/<uid>/<bid>、m.weibo.cn/detail/<id> 及访客 SUB 自动换取）、
 * 小红书（xiaohongshu.com / xhslink.com）、抖音分享链（v.douyin.com / iesdouyin.com）、
 * B 站（bilibili.com / b23.tv）、X/Twitter 及通用 og:video / 直链 MP4，并在本机装有 yt-dlp 时自动作为兜底。
 *
 * 安全红线：
 * - 每一跳 URL 与最终视频 CDN 流均强制通过 isPrivateIp + DNS 全记录校验并绑定已验证公网 IP（防 SSRF / DNS Rebinding）；
 * - 严格限制元数据（2 MB）与视频文件（默认 48 MB）最大字节数与总超时；
 * - 严格校验视频容器魔数（MP4/MOV ftyp/moov、WebM/MKV、FLV、MPEG-TS），拒绝把 HTML 登录页当视频发出；
 * - 非 MP4 容器在本机存在 ffmpeg 时自动转封装为 faststart MP4，缓存在 STATE_DIR/media-cache/extracted-videos/。
 */
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { isPrivateIp, resolveSafeAddresses } from './safe-fetch.js';
import { detectSystemProxy, proxyAwareFetch, shouldBypassProxy } from './system-proxy.js';
import { resolveFfmpeg } from './voice-core.js';

const dnsLookup = dns.promises.lookup;

const PC_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

export const DEFAULT_MAX_EXTRACT_VIDEO_BYTES = 48 * 1024 * 1024;
const MAX_META_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECT_HOPS = 6;
const CACHE_TTL_MS = 6 * 3600_000;
const CACHE_MAX_FILES = 12;

export const SOCIAL_VIDEO_LINK_RE = /https?:\/\/(?:[\w-]+\.)?(?:weibo\.com|weibo\.cn|t\.cn|sinaurl\.cn|xiaohongshu\.com|xhslink\.com|douyin\.com|iesdouyin\.com|bilibili\.com|b23\.tv|x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)\/[^\s"'<>，。！？）】\]]+/i;
const ANY_HTTP_URL_RE = /https?:\/\/[^\s"'<>，。！？）】\]]+/i;
const DIRECT_VIDEO_CMD_RE = /^(?:\/|\.|。|#|!|！)\s*(?:提取视频|解析视频|扒视频|转视频|搬视频)(?:\s+([\s\S]*))?$/i;

let cachedWeiboGuestCookie = { cookie: '', expiresAt: 0 };

export function parseDirectVideoExtractCommand(plainText = '', quotedText = '') {
  const raw = String(plainText ?? '').trim();
  const m = DIRECT_VIDEO_CMD_RE.exec(raw);
  if (!m) return null;
  const argText = String(m[1] ?? '').trim();
  const url = extractFirstVideoCandidateUrl(argText) || extractFirstVideoCandidateUrl(quotedText);
  return { matched: true, url };
}

export function extractFirstVideoCandidateUrl(text = '') {
  const s = String(text ?? '');
  if (!s) return '';
  const socialHit = SOCIAL_VIDEO_LINK_RE.exec(s);
  if (socialHit) return cleanTrailingUrlPunct(socialHit[0]);
  const anyHit = ANY_HTTP_URL_RE.exec(s);
  return anyHit ? cleanTrailingUrlPunct(anyHit[0]) : '';
}

function cleanTrailingUrlPunct(rawUrl) {
  return String(rawUrl ?? '').trim().replace(/[.,;:!?，。；：！？、"'`)\]）》】]+$/g, '');
}

function normalizeHttpsUrl(raw, base = '') {
  let s = String(raw ?? '').trim();
  if (!s) return '';
  s = s.replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/&amp;/g, '&');
  if (s.startsWith('//')) s = 'https:' + s;
  try {
    return base ? new URL(s, base).toString() : new URL(s).toString();
  } catch {
    return '';
  }
}

function createSsrfBlockedError(message) {
  const err = new Error(message);
  err.code = 'SSRF_BLOCKED';
  return err;
}

export function isSsrfBlockedError(err) {
  return Boolean(err && (err.code === 'SSRF_BLOCKED' || /安全拦截/.test(String(err.message || ''))));
}

export async function validatePublicTargetUrl(urlString, { lookupFn = dnsLookup, dohResolveFn = null } = {}) {
  let url;
  try {
    url = new URL(String(urlString ?? '').trim());
  } catch {
    throw new Error('无效的视频链接 URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw createSsrfBlockedError(`安全拦截：仅支持 http/https 链接，拒绝协议：${url.protocol}`);
  }
  if (url.username || url.password) {
    throw createSsrfBlockedError('安全拦截：拒绝包含账号密码字段的 URL');
  }
  if (url.port && url.port !== '80' && url.port !== '443') {
    throw createSsrfBlockedError(`安全拦截：拒绝非标准端口 (${url.port})`);
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw createSsrfBlockedError(`安全拦截：禁止访问内网或本地主机 (${url.hostname})`);
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw createSsrfBlockedError(`安全拦截：禁止访问私有或保留 IP (${host})`);
    }
    return { url, pinnedIp: host, family: net.isIP(host) };
  }
  // 默认生产路径复用 safe-fetch 的 resolveSafeAddresses（自动识别 Clash/Mihomo 198.18.0.0/15 Fake-IP 并走 DoH 回退）
  if (lookupFn === dnsLookup && typeof dohResolveFn !== 'function') {
    let safeIps;
    try {
      safeIps = await resolveSafeAddresses(host);
    } catch (err) {
      const msg = String(err?.message ?? err);
      if (/(?:禁止访问|阻止|保留地址|内网)/.test(msg) && !msg.startsWith('安全拦截')) {
        throw createSsrfBlockedError(`安全拦截：${msg}`);
      }
      throw err;
    }
    if (!Array.isArray(safeIps) || safeIps.length === 0) {
      throw new Error(`域名解析无结果：${host}`);
    }
    const pinnedIp = safeIps[0];
    return {
      url,
      pinnedIp,
      family: net.isIP(pinnedIp) || 4,
    };
  }
  let records = await lookupFn(host, { all: true, verbatim: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`域名解析无结果：${host}`);
  }
  if (records.some((r) => /^198\.(?:18|19)\./.test(String(r?.address || ''))) && typeof dohResolveFn === 'function') {
    const dohRecords = await dohResolveFn(host);
    if (Array.isArray(dohRecords) && dohRecords.length > 0) {
      records = dohRecords;
    }
  }
  for (const rec of records) {
    if (!rec?.address || isPrivateIp(rec.address)) {
      throw createSsrfBlockedError(`安全拦截：域名 ${host} 解析到了内网或保留地址`);
    }
  }
  const ipv4Rec = records.find((r) => net.isIP(r.address) === 4) || records[0];
  return {
    url,
    pinnedIp: ipv4Rec.address,
    family: net.isIP(ipv4Rec.address) || 4,
  };
}

function lowLevelPinnedRequest(url, pinnedIp, family, {
  method = 'GET',
  headers = {},
  body = null,
  maxBytes = MAX_META_BYTES,
  timeoutMs = 15_000,
} = {}) {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === 'https:';
    const lib = isHttps ? https : http;
    const reqHeaders = {
      'User-Agent': PC_UA,
      Accept: '*/*',
      'Accept-Encoding': 'identity',
      ...headers,
    };
    const bodyBuf = body == null ? null : (Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8'));
    if (bodyBuf && !reqHeaders['Content-Length'] && !reqHeaders['content-length']) {
      reqHeaders['Content-Length'] = String(bodyBuf.length);
    }

    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(val);
    };

    const req = lib.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method,
      headers: reqHeaders,
      servername: net.isIP(url.hostname) ? undefined : url.hostname,
      lookup: (_hostname, opts, cb) => {
        if (opts && opts.all) {
          cb(null, [{ address: pinnedIp, family }]);
        } else {
          cb(null, pinnedIp, family);
        }
      },
    }, (res) => {
      const statusCode = Number(res.statusCode) || 0;
      const resHeaders = res.headers || {};
      if ([301, 302, 303, 307, 308].includes(statusCode) && resHeaders.location) {
        res.resume();
        done(null, { statusCode, headers: resHeaders, redirect: String(resHeaders.location), buffer: Buffer.alloc(0) });
        return;
      }
      const contentLength = Number(resHeaders['content-length']);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        res.destroy();
        const sizeErr = new Error(`视频或响应体积 (${(contentLength / 1024 / 1024).toFixed(1)}MB) 超过上限 (${(maxBytes / 1024 / 1024).toFixed(0)}MB)`);
        sizeErr.code = 'VIDEO_TOO_LARGE';
        done(sizeErr);
        return;
      }
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          res.destroy();
          const sizeErr = new Error(`视频流体积超过上限 (${(maxBytes / 1024 / 1024).toFixed(0)}MB)`);
          sizeErr.code = 'VIDEO_TOO_LARGE';
          done(sizeErr);
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        done(null, {
          statusCode,
          headers: resHeaders,
          redirect: '',
          buffer: Buffer.concat(chunks, total),
        });
      });
      res.on('error', (err) => done(err));
    });

    const timer = setTimeout(() => {
      req.destroy();
      done(new Error(`网络请求超时 (${timeoutMs}ms): ${url.hostname}`));
    }, timeoutMs);

    req.on('error', (err) => done(err));
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

export async function ssrfSafeRequest(rawUrl, {
  method = 'GET',
  headers = {},
  body = null,
  maxBytes = MAX_META_BYTES,
  timeoutMs = 15_000,
  followRedirects = true,
  fetchFn = null,
  lookupFn = dnsLookup,
} = {}) {
  let currentUrlStr = String(rawUrl ?? '').trim();
  let curMethod = method;
  let curBody = body;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    const { url, pinnedIp, family } = await validatePublicTargetUrl(currentUrlStr, { lookupFn });

    // 若外层注入了测试用 fetchFn，在通过完整 SSRF/DNS 校验后委托给 fetchFn
    if (typeof fetchFn === 'function') {
      const r = await fetchFn(url.toString(), { method: curMethod, headers, body: curBody, maxBytes, timeoutMs });
      if (followRedirects && [301, 302, 303, 307, 308].includes(Number(r?.statusCode)) && r?.headers?.location) {
        const nextUrl = new URL(String(r.headers.location), url);
        if (nextUrl.hostname === 'passport.weibo.com' && nextUrl.searchParams.get('url')) {
          const { url: unwrappedValid } = await validatePublicTargetUrl(nextUrl.searchParams.get('url'), { lookupFn });
          return {
            finalUrl: unwrappedValid.toString(),
            statusCode: 200,
            headers: r?.headers || {},
            buffer: Buffer.alloc(0),
            unwrappedVisitorRedirect: true,
          };
        }
        currentUrlStr = nextUrl.toString();
        if (r.statusCode === 303 || ((r.statusCode === 301 || r.statusCode === 302) && curMethod === 'POST')) {
          curMethod = 'GET';
          curBody = null;
        }
        continue;
      }
      const buf = Buffer.isBuffer(r?.buffer) ? r.buffer : Buffer.from(String(r?.body ?? ''), 'utf8');
      if (buf.length > maxBytes) {
        const sizeErr = new Error(`响应体积超过上限 (${(maxBytes / 1024 / 1024).toFixed(0)}MB)`);
        sizeErr.code = 'VIDEO_TOO_LARGE';
        throw sizeErr;
      }
      return {
        finalUrl: r?.finalUrl || url.toString(),
        statusCode: Number(r?.statusCode) || 200,
        headers: r?.headers || {},
        buffer: buf,
      };
    }

    let res;
    try {
      res = await lowLevelPinnedRequest(url, pinnedIp, family, {
        method: curMethod,
        headers,
        body: curBody,
        maxBytes,
        timeoutMs,
      });
    } catch (directErr) {
      if (directErr?.code === 'VIDEO_TOO_LARGE') throw directErr;
      const proxyInfo = detectSystemProxy();
      if (proxyInfo?.proxyUrl && !shouldBypassProxy(url, proxyInfo.noProxy)) {
        const ac = new AbortController();
        const pt = setTimeout(() => ac.abort(), timeoutMs);
        try {
          const pr = await proxyAwareFetch(url.toString(), {
            method: curMethod,
            headers: { 'User-Agent': PC_UA, ...headers },
            body: curBody ?? undefined,
            redirect: 'manual',
            signal: ac.signal,
          });
          const loc = pr.headers?.get?.('location') || '';
          if ([301, 302, 303, 307, 308].includes(pr.status) && loc) {
            try { await pr.body?.cancel?.(); } catch {}
            res = { statusCode: pr.status, headers: { location: loc }, redirect: loc, buffer: Buffer.alloc(0) };
          } else {
            const cl = Number(pr.headers?.get?.('content-length'));
            if (Number.isFinite(cl) && cl > maxBytes) {
              ac.abort();
              try { await pr.body?.cancel?.(); } catch {}
              const sizeErr = new Error(`视频或响应体积 (${(cl / 1024 / 1024).toFixed(1)}MB) 超过上限 (${(maxBytes / 1024 / 1024).toFixed(0)}MB)`);
              sizeErr.code = 'VIDEO_TOO_LARGE';
              throw sizeErr;
            }
            let buf;
            if (pr.body && typeof pr.body.getReader === 'function') {
              const reader = pr.body.getReader();
              const chunks = [];
              let total = 0;
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value || value.byteLength === 0) continue;
                total += value.byteLength;
                if (total > maxBytes) {
                  ac.abort();
                  try { await reader.cancel(); } catch {}
                  const sizeErr = new Error(`视频流体积超过上限 (${(maxBytes / 1024 / 1024).toFixed(0)}MB)`);
                  sizeErr.code = 'VIDEO_TOO_LARGE';
                  throw sizeErr;
                }
                chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
              }
              buf = Buffer.concat(chunks, total);
            } else {
              const ab = await pr.arrayBuffer();
              if (ab.byteLength > maxBytes) {
                const sizeErr = new Error(`视频流体积超过上限 (${(maxBytes / 1024 / 1024).toFixed(0)}MB)`);
                sizeErr.code = 'VIDEO_TOO_LARGE';
                throw sizeErr;
              }
              buf = Buffer.from(ab);
            }
            res = {
              statusCode: pr.status,
              headers: Object.fromEntries(pr.headers.entries()),
              redirect: '',
              buffer: buf,
            };
          }
        } finally {
          clearTimeout(pt);
        }
      } else {
        throw directErr;
      }
    }

    if (followRedirects && [301, 302, 303, 307, 308].includes(res.statusCode) && res.redirect) {
      const nextUrl = new URL(res.redirect, url);
      // 微博桌面端未登录重定向到 passport.weibo.com/visitor/visitor?...&url=<原始微博地址> 时直接解出原地址并强制过公网校验
      if (nextUrl.hostname === 'passport.weibo.com' && nextUrl.searchParams.get('url')) {
        const { url: unwrappedValid } = await validatePublicTargetUrl(nextUrl.searchParams.get('url'), { lookupFn });
        return {
          finalUrl: unwrappedValid.toString(),
          statusCode: 200,
          headers: res.headers,
          buffer: Buffer.alloc(0),
          unwrappedVisitorRedirect: true,
        };
      }
      currentUrlStr = nextUrl.toString();
      if (res.statusCode === 303 || ((res.statusCode === 301 || res.statusCode === 302) && curMethod === 'POST')) {
        curMethod = 'GET';
        curBody = null;
      }
      continue;
    }

    return {
      finalUrl: url.toString(),
      statusCode: res.statusCode,
      headers: res.headers,
      buffer: res.buffer,
    };
  }
  throw new Error('链接重定向次数过多，已中止解析');
}

export function sniffVideoContainer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return null;
  // ISO BMFF / MP4 / MOV: bytes 4..7 in ['ftyp', 'moov', 'mdat', 'wide', 'free']
  const boxType = buf.toString('ascii', 4, 8);
  if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(boxType)) {
    const brand = boxType === 'ftyp' ? buf.toString('ascii', 8, 12).toLowerCase() : '';
    if (brand === 'qt  ') return { format: 'mov', ext: '.mov', needsRemux: true };
    return { format: 'mp4', ext: '.mp4', needsRemux: false };
  }
  // WebM / Matroska EBML: 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { format: 'webm', ext: '.webm', needsRemux: true };
  }
  // FLV: 'FLV'
  if (buf[0] === 0x46 && buf[1] === 0x4c && buf[2] === 0x56 && buf[3] === 0x01) {
    return { format: 'flv', ext: '.flv', needsRemux: true };
  }
  // MPEG-TS: 0x47 at 0 and 188
  if (buf.length >= 189 && buf[0] === 0x47 && buf[188] === 0x47) {
    return { format: 'ts', ext: '.ts', needsRemux: true };
  }
  return null;
}

function stripHtmlTags(html = '') {
  return String(html ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

// ── 微博视频提取器（支持访客 SUB 凭证、1034 fid、微博正文 bid/mid、转发视频与混排视频） ──

async function ensureWeiboGuestSubCookie(reqOpts) {
  const now = Date.now();
  if (cachedWeiboGuestCookie.cookie && cachedWeiboGuestCookie.expiresAt > now) {
    return cachedWeiboGuestCookie.cookie;
  }
  try {
    const fp = JSON.stringify({
      os: '1',
      browser: 'Chrome131,0,0,0',
      fonts: 'undefined',
      screenInfo: '1920*1080*24',
      plugins: '',
    });
    const body = new URLSearchParams({ cb: 'gen_callback', fp }).toString();
    const r1 = await ssrfSafeRequest('https://passport.weibo.com/visitor/genvisitor', {
      ...reqOpts,
      method: 'POST',
      headers: {
        'User-Agent': PC_UA,
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: 'https://passport.weibo.com/visitor/visitor?entry=miniblog&a=enter',
      },
      body,
      maxBytes: 64 * 1024,
      timeoutMs: 10_000,
    });
    const m1 = /gen_callback\(([\s\S]+)\)/.exec(r1.buffer.toString('utf8'));
    const tid = m1 ? JSON.parse(m1[1])?.data?.tid : '';
    if (!tid) return '';
    const incUrl = `https://passport.weibo.com/visitor/visitor?a=incarnate&t=${encodeURIComponent(tid)}&w=2&c=095&gc=&cb=cross_domain&from=weibo`;
    const r2 = await ssrfSafeRequest(incUrl, {
      ...reqOpts,
      method: 'GET',
      headers: { 'User-Agent': PC_UA, Referer: 'https://passport.weibo.com/' },
      maxBytes: 64 * 1024,
      timeoutMs: 10_000,
    });
    const rawSetCookie = r2.headers?.['set-cookie'];
    const cookieArr = Array.isArray(rawSetCookie) ? rawSetCookie : (rawSetCookie ? [String(rawSetCookie)] : []);
    const subParts = [];
    for (const c of cookieArr) {
      const m = /\b(SUBP?)=([^;\s]+)/.exec(c);
      if (m && m[2] && m[2] !== 'deleted') subParts.push(`${m[1]}=${m[2]}`);
    }
    if (subParts.length === 0) {
      const m2 = /cross_domain\(([\s\S]+)\)/.exec(r2.buffer.toString('utf8'));
      const d2 = m2 ? JSON.parse(m2[1])?.data : null;
      if (d2?.sub) subParts.push(`SUB=${d2.sub}`);
      if (d2?.subp) subParts.push(`SUBP=${d2.subp}`);
    }
    const cookieStr = subParts.join('; ');
    if (cookieStr) {
      cachedWeiboGuestCookie = { cookie: cookieStr, expiresAt: now + 25 * 60_000 };
    }
    return cookieStr;
  } catch (err) {
    if (isSsrfBlockedError(err)) throw err;
    return '';
  }
}

export function parseWeiboUrlIdentifiers(urlStr = '') {
  let u;
  try { u = new URL(urlStr); } catch { return { fid: '', statusId: '' }; }
  const embedded = u.searchParams.get('url') || u.searchParams.get('u') || '';
  if (embedded && /^https?:\/\//i.test(embedded) && embedded !== urlStr) {
    const inner = parseWeiboUrlIdentifiers(embedded);
    if (inner.fid || inner.statusId) return inner;
  }
  const full = `${u.pathname}${u.search}`;
  const fidMatch = /(\d{4}:[0-9a-zA-Z]{10,40})/.exec(decodeURIComponent(full));
  if (fidMatch) return { fid: fidMatch[1], statusId: '' };

  // m.weibo.cn/detail/<id> | m.weibo.cn/status/<id> | weibo.com/detail/<id>
  const detailMatch = /\/(?:detail|status|statuses)\/([0-9A-Za-z]{6,24})/.exec(u.pathname);
  if (detailMatch) return { fid: '', statusId: detailMatch[1] };

  // weibo.com/<uid>/<bid> 或 weibo.cn/<uid>/<bid>
  const userBidMatch = /^\/(?:\d+|u\/\d+)\/([0-9A-Za-z]{6,24})(?:\/|$)/.exec(u.pathname);
  if (userBidMatch && !['profile', 'home', 'fans', 'follow'].includes(userBidMatch[1].toLowerCase())) {
    return { fid: '', statusId: userBidMatch[1] };
  }
  return { fid: '', statusId: '' };
}

function collectWeiboCandidateStreamsFromMediaInfo(mediaInfo = {}, pageInfo = {}) {
  if (!mediaInfo || typeof mediaInfo !== 'object') return [];
  const rawCandidates = [];
  const pushUrl = (u, qualityRank = 50, label = '') => {
    const clean = normalizeHttpsUrl(u);
    if (!clean || !/^https?:\/\//i.test(clean)) return;
    if (/\.m3u8(?:\?|$)/i.test(clean)) return; // 优先直链渐进式 MP4
    rawCandidates.push({ url: clean, rank: qualityRank, label });
  };

  // playback_list (包含带码率/分辨率的渐进式 video/mp4 列表)
  if (Array.isArray(mediaInfo.playback_list)) {
    for (const item of mediaInfo.playback_list) {
      const pi = item?.play_info || item;
      const mime = String(pi?.mime || '').toLowerCase();
      if (mime && !mime.includes('mp4')) continue;
      const qDesc = String(pi?.quality_desc || pi?.quality_label || '');
      const rank = /720/.test(qDesc) ? 100
        : (/1080/.test(qDesc) ? 95
          : (/480|标清|高清/.test(qDesc) ? 85 : (/360|流畅/.test(qDesc) ? 70 : 80)));
      pushUrl(pi?.url, rank, qDesc);
    }
  }

  // 标准字段（优先 720p -> hd -> 1080p -> sd，兼顾画质与 QQ 体积限制）
  pushUrl(mediaInfo.mp4_720p_mp4, 99, '720P');
  pushUrl(mediaInfo.mp4_hd_url, 94, 'HD');
  pushUrl(mediaInfo.stream_url_hd, 92, 'HD');
  pushUrl(pageInfo?.urls?.mp4_720p_mp4, 98, '720P');
  pushUrl(pageInfo?.urls?.mp4_hd_mp4, 91, 'HD');
  pushUrl(mediaInfo.mp4_1080p_mp4, 89, '1080P');
  pushUrl(mediaInfo.hevc_mp4_hd, 82, 'HEVC-HD');
  pushUrl(mediaInfo.mp4_sd_url, 78, 'SD');
  pushUrl(pageInfo?.urls?.mp4_ld_mp4, 74, 'LD');
  pushUrl(mediaInfo.stream_url, 72, 'SD');

  rawCandidates.sort((a, b) => b.rank - a.rank);
  const seen = new Set();
  const deduped = [];
  for (const c of rawCandidates) {
    if (seen.has(c.url)) continue;
    seen.add(c.url);
    deduped.push(c.url);
  }
  return deduped;
}

function extractWeiboStreamsFromStatusObject(statusObj) {
  if (!statusObj || typeof statusObj !== 'object') return null;
  const targets = [statusObj, statusObj.retweeted_status].filter((x) => x && typeof x === 'object');
  for (const st of targets) {
    const author = String(st.user?.screen_name || '').trim();
    const title = stripHtmlTags(st.raw_text || st.text || st.page_info?.content2 || st.page_info?.page_title || '').slice(0, 120);
    const pi = st.page_info;
    if (pi && typeof pi === 'object') {
      const urls = collectWeiboCandidateStreamsFromMediaInfo(pi.media_info || {}, pi);
      const durationSec = Number(pi.media_info?.duration) || 0;
      if (urls.length > 0) {
        return { urls, title, author, durationSec, fid: '' };
      }
      const oid = String(pi.object_id || '').trim();
      if (/^\d{4}:[0-9a-zA-Z]+$/.test(oid)) {
        return { urls: [], title, author, durationSec, fid: oid };
      }
    }
    // 图文+视频混排微博 (mix_media_info.items)
    const mixItems = st.mix_media_info?.items;
    if (Array.isArray(mixItems)) {
      for (const item of mixItems) {
        const mi = item?.data?.media_info;
        const urls = collectWeiboCandidateStreamsFromMediaInfo(mi || {}, item?.data || {});
        if (urls.length > 0) {
          return { urls, title, author, durationSec: Number(mi?.duration) || 0, fid: '' };
        }
        const oid = String(item?.data?.object_id || item?.id || '').trim();
        if (/^\d{4}:[0-9a-zA-Z]+$/.test(oid)) {
          return { urls: [], title, author, durationSec: 0, fid: oid };
        }
      }
    }
    // LivePhoto 实况动图视频
    if (Array.isArray(st.pics)) {
      const liveUrls = st.pics.map((p) => normalizeHttpsUrl(p?.videoSrc)).filter(Boolean);
      if (liveUrls.length > 0) {
        return { urls: liveUrls, title, author, durationSec: 0, fid: '' };
      }
    }
    if (st.pic_infos && typeof st.pic_infos === 'object') {
      const liveUrls = Object.values(st.pic_infos).map((p) => normalizeHttpsUrl(p?.video)).filter(Boolean);
      if (liveUrls.length > 0) {
        return { urls: liveUrls, title, author, durationSec: 0, fid: '' };
      }
    }
  }
  return null;
}

async function resolveWeiboByFid(fid, reqOpts) {
  const guestCookie = await ensureWeiboGuestSubCookie(reqOpts);
  const pagePath = `/tv/show/${fid}`;
  const apiUrl = `https://weibo.com/tv/api/component?page=${encodeURIComponent(pagePath)}`;
  const formBody = new URLSearchParams({
    data: JSON.stringify({ Component_Play_Playinfo: { oid: fid } }),
  }).toString();
  const r = await ssrfSafeRequest(apiUrl, {
    ...reqOpts,
    method: 'POST',
    headers: {
      'User-Agent': PC_UA,
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: `https://weibo.com/tv/show/${fid}`,
      Origin: 'https://weibo.com',
      'X-Requested-With': 'XMLHttpRequest',
      ...(guestCookie ? { Cookie: guestCookie } : {}),
    },
    body: formBody,
  });
  const parsed = JSON.parse(r.buffer.toString('utf8'));
  const info = parsed?.data?.Component_Play_Playinfo;
  if (!info || typeof info !== 'object') return null;

  const candidateEntries = [];
  if (info.urls && typeof info.urls === 'object') {
    for (const [label, rawU] of Object.entries(info.urls)) {
      const clean = normalizeHttpsUrl(rawU);
      if (!clean || /\.m3u8(?:\?|$)/i.test(clean)) continue;
      const rank = /720/.test(label) ? 100
        : (/1080/.test(label) ? 95
          : (/480|高清|标清/.test(label) ? 85 : 75));
      candidateEntries.push({ url: clean, rank });
    }
  }
  if (info.stream_url) {
    const clean = normalizeHttpsUrl(info.stream_url);
    if (clean && !/\.m3u8(?:\?|$)/i.test(clean)) candidateEntries.push({ url: clean, rank: 70 });
  }
  candidateEntries.sort((a, b) => b.rank - a.rank);
  const urls = [...new Set(candidateEntries.map((x) => x.url))];
  if (urls.length === 0) return null;
  return {
    platform: 'weibo',
    urls,
    referer: 'https://weibo.com/',
    title: stripHtmlTags(info.title || info.text || '').slice(0, 120),
    author: String(info.author || info.nickname || '').trim(),
    durationSec: Number(info.duration_time || info.duration) || 0,
  };
}

async function resolveWeiboVideo(initialUrl, reqOpts) {
  let workingUrl = initialUrl;
  const host = new URL(initialUrl).hostname.toLowerCase();
  if (host === 't.cn' || host === 'sinaurl.cn' || !parseWeiboUrlIdentifiers(workingUrl).fid && !parseWeiboUrlIdentifiers(workingUrl).statusId) {
    const headRes = await ssrfSafeRequest(initialUrl, {
      ...reqOpts,
      headers: { 'User-Agent': MOBILE_UA },
      maxBytes: 512 * 1024,
    });
    if (headRes.finalUrl) workingUrl = headRes.finalUrl;
    if (!parseWeiboUrlIdentifiers(workingUrl).fid && !parseWeiboUrlIdentifiers(workingUrl).statusId && headRes.buffer?.length > 0) {
      const interstitial = headRes.buffer.toString('utf8');
      const jumpM = /content=["']\d+\s*;\s*url=([^"'>\s]+)["']/i.exec(interstitial)
        || /location\.(?:replace|assign)\(\s*["']([^"']+)["']\s*\)/i.exec(interstitial)
        || /location\.href\s*=\s*["']([^"']+)["']/i.exec(interstitial);
      if (jumpM && jumpM[1]) {
        const jumped = normalizeHttpsUrl(jumpM[1], workingUrl);
        if (jumped) workingUrl = jumped;
      }
    }
  }

  let { fid, statusId } = parseWeiboUrlIdentifiers(workingUrl);

  if (statusId) {
    // 路径 1: m.weibo.cn/statuses/show?id=<statusId>
    let found = null;
    try {
      const mRes = await ssrfSafeRequest(`https://m.weibo.cn/statuses/show?id=${encodeURIComponent(statusId)}`, {
        ...reqOpts,
        headers: {
          'User-Agent': MOBILE_UA,
          Accept: 'application/json, text/plain, */*',
          Referer: `https://m.weibo.cn/detail/${encodeURIComponent(statusId)}`,
          'MWeibo-Pwa': '1',
          'X-Requested-With': 'XMLHttpRequest',
        },
      });
      const mj = JSON.parse(mRes.buffer.toString('utf8'));
      found = extractWeiboStreamsFromStatusObject(mj?.data);
    } catch (subErr) { if (isSsrfBlockedError(subErr)) throw subErr; }

    // 路径 2: m.weibo.cn/detail/<statusId> 内嵌 $render_data
    if (!found || (found.urls.length === 0 && !found.fid)) {
      try {
        const htmlRes = await ssrfSafeRequest(`https://m.weibo.cn/detail/${encodeURIComponent(statusId)}`, {
          ...reqOpts,
          headers: { 'User-Agent': MOBILE_UA },
        });
        const html = htmlRes.buffer.toString('utf8');
        const rm = /\$render_data\s*=\s*(\[[\s\S]*?\])\[0\]\s*\|\|\s*\{\};/.exec(html);
        if (rm) {
          const arr = JSON.parse(rm[1]);
          found = extractWeiboStreamsFromStatusObject(arr?.[0]?.status) || found;
        }
        if (!found) {
          const fidInHtml = /(\d{4}:[0-9a-zA-Z]{10,40})/.exec(html);
          if (fidInHtml) fid = fidInHtml[1];
        }
      } catch (subErr) { if (isSsrfBlockedError(subErr)) throw subErr; }
    }

    // 路径 3: 桌面端 weibo.com/ajax/statuses/show?id=<statusId> + 访客 SUB Cookie
    if (!found || (found.urls.length === 0 && !found.fid)) {
      try {
        const guestCookie = await ensureWeiboGuestSubCookie(reqOpts);
        const pcRes = await ssrfSafeRequest(`https://weibo.com/ajax/statuses/show?id=${encodeURIComponent(statusId)}`, {
          ...reqOpts,
          headers: {
            'User-Agent': PC_UA,
            Accept: 'application/json, text/plain, */*',
            Referer: 'https://weibo.com/',
            'X-Requested-With': 'XMLHttpRequest',
            ...(guestCookie ? { Cookie: guestCookie } : {}),
          },
        });
        const pj = JSON.parse(pcRes.buffer.toString('utf8'));
        found = extractWeiboStreamsFromStatusObject(pj) || found;
      } catch (subErr) { if (isSsrfBlockedError(subErr)) throw subErr; }
    }

    if (found?.urls?.length > 0) {
      return {
        platform: 'weibo',
        urls: found.urls,
        referer: 'https://weibo.com/',
        title: found.title,
        author: found.author,
        durationSec: found.durationSec,
      };
    }
    if (found?.fid) fid = found.fid;
  }

  if (fid) {
    const byFid = await resolveWeiboByFid(fid, reqOpts);
    if (byFid) return byFid;
  }

  throw new Error('未能从该微博链接中解析出公开可播放的视频流（可能该微博不含视频、仅好友可见或需登录权限）');
}

// ── 小红书 / 抖音分享 / B站 / Twitter(X) / 通用 og:video 解析器 ──

async function resolveXiaohongshuVideo(initialUrl, reqOpts) {
  const pageRes = await ssrfSafeRequest(initialUrl, {
    ...reqOpts,
    headers: { 'User-Agent': PC_UA, Referer: 'https://www.xiaohongshu.com/' },
  });
  const html = pageRes.buffer.toString('utf8');
  const urls = [];
  for (const m of html.matchAll(/<meta[^>]+(?:name|property)=["']og:video(?::secure_url)?["'][^>]+content=["']([^"']+)["']/gi)) {
    const u = normalizeHttpsUrl(m[1]);
    if (u) urls.push(u);
  }
  for (const m of html.matchAll(/"masterUrl"\s*:\s*"([^"]+)"/g)) {
    const u = normalizeHttpsUrl(m[1]);
    if (u) urls.push(u);
  }
  const titleM = /<meta[^>]+(?:name|property)=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html);
  const dedup = [...new Set(urls.filter((u) => !/\.m3u8(?:\?|$)/i.test(u)))];
  if (dedup.length === 0) throw new Error('未能从小红书链接中提取到公开视频流（可能为纯图文笔记或链接已失效）');
  return {
    platform: 'xiaohongshu',
    urls: dedup,
    referer: 'https://www.xiaohongshu.com/',
    title: stripHtmlTags(titleM ? titleM[1] : '').slice(0, 120),
    author: '',
    durationSec: 0,
  };
}

async function resolveDouyinShareVideo(initialUrl, reqOpts) {
  let targetUrl = initialUrl;
  let idMatch = /\/video\/(\d{10,24})/.exec(targetUrl) || /[?&]modal_id=(\d{10,24})/.exec(targetUrl);
  if (!idMatch) {
    const r = await ssrfSafeRequest(initialUrl, { ...reqOpts, headers: { 'User-Agent': MOBILE_UA } });
    targetUrl = r.finalUrl || initialUrl;
    idMatch = /\/video\/(\d{10,24})/.exec(targetUrl) || /[?&]modal_id=(\d{10,24})/.exec(targetUrl);
  }
  if (!idMatch) throw new Error('未能从抖音链接中识别出视频作品 ID');
  const videoId = idMatch[1];
  const shareRes = await ssrfSafeRequest(`https://www.iesdouyin.com/share/video/${videoId}/`, {
    ...reqOpts,
    headers: { 'User-Agent': MOBILE_UA, Referer: 'https://www.douyin.com/' },
  });
  const html = shareRes.buffer.toString('utf8');
  const routerM = /window\._ROUTER_DATA\s*=\s*(\{[\s\S]*?\})\s*<\/script>/i.exec(html);
  const urls = [];
  let title = '';
  let author = '';
  if (routerM) {
    const rj = JSON.parse(routerM[1]);
    const loader = rj?.loaderData || {};
    for (const val of Object.values(loader)) {
      const item = val?.videoInfoRes?.item_list?.[0];
      if (!item) continue;
      title = String(item.desc || '').trim().slice(0, 120);
      author = String(item.author?.nickname || '').trim();
      const rawList = item.video?.play_addr?.url_list || [];
      for (const rawU of rawList) {
        const noWm = normalizeHttpsUrl(String(rawU).replace('/playwm/', '/play/'));
        if (noWm) urls.push(noWm);
      }
    }
  }
  if (urls.length === 0) throw new Error('未能从抖音分享页提取到无水印 MP4 视频地址');
  return {
    platform: 'douyin',
    urls: [...new Set(urls)],
    referer: 'https://www.douyin.com/',
    title,
    author,
    durationSec: 0,
  };
}

async function resolveBilibiliVideo(initialUrl, reqOpts, { page = 0, maxDurationSec = 0 } = {}) {
  let workingUrl = initialUrl;
  if (/b23\.tv/i.test(new URL(initialUrl).hostname)) {
    const r = await ssrfSafeRequest(initialUrl, { ...reqOpts, headers: { 'User-Agent': PC_UA } });
    workingUrl = r.finalUrl || initialUrl;
  }
  const bvMatch = /(BV[0-9A-Za-z]{10})/.exec(workingUrl);
  const avMatch = /(?:\/av|[?&]aid=)(\d+)/i.exec(workingUrl);
  if (!bvMatch && !avMatch) throw new Error('未能从 B 站链接中识别出 BV 号或 av 号');
  const urlPageMatch = /[?&]p=(\d{1,4})\b/i.exec(workingUrl) || /[?&]p=(\d{1,4})\b/i.exec(initialUrl);
  const targetPage = Number(page) > 0
    ? Math.max(1, Math.round(Number(page)))
    : (urlPageMatch ? Math.max(1, Number(urlPageMatch[1]) || 1) : 1);
  const query = bvMatch ? `bvid=${bvMatch[1]}` : `aid=${avMatch[1]}`;
  const viewRes = await ssrfSafeRequest(`https://api.bilibili.com/x/web-interface/view?${query}`, {
    ...reqOpts,
    headers: { 'User-Agent': PC_UA, Referer: 'https://www.bilibili.com/' },
  });
  const vj = JSON.parse(viewRes.buffer.toString('utf8'));
  const vdata = vj?.data;
  if (!vdata?.cid) throw new Error(`B 站稿件信息获取失败：${vj?.message || '未知错误'}`);
  const bvid = vdata.bvid || (bvMatch ? bvMatch[1] : '');
  const pages = Array.isArray(vdata.pages) ? vdata.pages : [];
  const pageEntry = pages.find((pg) => Number(pg?.page) === targetPage) || null;
  if (targetPage > 1 && pages.length > 0 && !pageEntry) {
    throw new Error(`B 站视频不存在第 P${targetPage} 分集`);
  }
  const selectedCid = pageEntry?.cid || vdata.cid;
  const selectedDuration = Number(pageEntry?.duration) || Number(vdata.duration) || 0;
  const metaTitle = String(vdata.title || '').trim().slice(0, 120);
  const metaAuthor = String(vdata.owner?.name || '').trim();
  const attachMeta = (err) => {
    if (err && typeof err === 'object') {
      err.durationSec = selectedDuration;
      err.title = metaTitle;
      err.author = metaAuthor;
    }
    return err;
  };
  if (maxDurationSec > 0 && selectedDuration > maxDurationSec) {
    const durErr = new Error(`视频时长 (${selectedDuration}s) 超过搬运上限 (${maxDurationSec}s)`);
    durErr.code = 'VIDEO_TOO_LONG';
    throw attachMeta(durErr);
  }
  const playUrl = `https://api.bilibili.com/x/player/playurl?${bvid ? `bvid=${bvid}` : `avid=${vdata.aid}`}&cid=${selectedCid}&qn=64&fnval=1&platform=html5&high_quality=1`;
  let playRes;
  try {
    playRes = await ssrfSafeRequest(playUrl, {
      ...reqOpts,
      headers: { 'User-Agent': PC_UA, Referer: `https://www.bilibili.com/video/${bvid || ('av' + vdata.aid)}${targetPage > 1 ? `?p=${targetPage}` : ''}` },
    });
  } catch (err) {
    if (isSsrfBlockedError(err)) throw err;
    throw attachMeta(err);
  }
  let pj;
  try {
    pj = JSON.parse(playRes.buffer.toString('utf8'));
  } catch (err) {
    throw attachMeta(err);
  }
  const durl = pj?.data?.durl?.[0];
  const urls = [durl?.url, ...(Array.isArray(durl?.backup_url) ? durl.backup_url : [])]
    .map((u) => normalizeHttpsUrl(u))
    .filter(Boolean);
  if (urls.length === 0) throw attachMeta(new Error('未能获取 B 站单文件 MP4 视频流'));
  return {
    platform: 'bilibili',
    urls,
    referer: 'https://www.bilibili.com/',
    title: metaTitle,
    author: metaAuthor,
    durationSec: selectedDuration,
  };
}

async function resolveTwitterVideo(initialUrl, reqOpts) {
  const m = /\/status\/(\d{10,25})/.exec(initialUrl);
  if (!m) throw new Error('未能从 X/Twitter 链接中识别出推文 status ID');
  const statusId = m[1];
  const apiRes = await ssrfSafeRequest(`https://api.fxtwitter.com/status/${statusId}`, {
    ...reqOpts,
    headers: { 'User-Agent': PC_UA, Accept: 'application/json' },
  });
  const tj = JSON.parse(apiRes.buffer.toString('utf8'));
  const tweet = tj?.tweet;
  const videos = tweet?.media?.videos || [];
  const urls = [];
  for (const v of videos) {
    if (Array.isArray(v?.variants)) {
      const mp4s = v.variants
        .filter((x) => String(x?.content_type || '').includes('mp4') && x?.url)
        .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
      for (const item of mp4s) urls.push(normalizeHttpsUrl(item.url));
    }
    if (v?.url) urls.push(normalizeHttpsUrl(v.url));
  }
  const dedup = [...new Set(urls.filter(Boolean))];
  if (dedup.length === 0) throw new Error('该推文不包含可提取的视频');
  return {
    platform: 'twitter',
    urls: dedup,
    referer: 'https://x.com/',
    title: String(tweet?.text || '').replace(/\s+/g, ' ').trim().slice(0, 120),
    author: String(tweet?.author?.name || tweet?.author?.screen_name || '').trim(),
    durationSec: Number(videos[0]?.duration) || 0,
  };
}

async function resolveGenericHtmlOrDirectVideo(initialUrl, reqOpts, maxVideoBytes) {
  if (/\.(?:mp4|m4v|mov|webm)(?:[?#]|$)/i.test(initialUrl)) {
    return {
      platform: 'direct',
      urls: [initialUrl],
      referer: new URL(initialUrl).origin + '/',
      title: '',
      author: '',
      durationSec: 0,
    };
  }
  const res = await ssrfSafeRequest(initialUrl, {
    ...reqOpts,
    maxBytes: Math.min(maxVideoBytes, 12 * 1024 * 1024),
    timeoutMs: 25_000,
  });
  const sniff = sniffVideoContainer(res.buffer);
  if (sniff) {
    return {
      platform: 'direct',
      directBuffer: res.buffer,
      referer: new URL(res.finalUrl || initialUrl).origin + '/',
      title: '',
      author: '',
      durationSec: 0,
    };
  }
  const html = res.buffer.toString('utf8');
  const urls = [];
  for (const m of html.matchAll(/<meta[^>]+(?:property|name)=["']og:video(?::secure_url|:url)?["'][^>]+content=["']([^"']+)["']/gi)) {
    const u = normalizeHttpsUrl(m[1], res.finalUrl || initialUrl);
    if (u && !/\.m3u8(?:\?|$)/i.test(u)) urls.push(u);
  }
  for (const m of html.matchAll(/<video[^>]+src=["']([^"']+\.(?:mp4|m4v|mov)(?:\?[^"']*)?)["']/gi)) {
    const u = normalizeHttpsUrl(m[1], res.finalUrl || initialUrl);
    if (u) urls.push(u);
  }
  const titleM = /<meta[^>]+(?:property|name)=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html)
    || /<title[^>]*>([^<]+)<\/title>/i.exec(html);
  const dedup = [...new Set(urls)];
  if (dedup.length === 0) return null;
  return {
    platform: 'web',
    urls: dedup,
    referer: new URL(res.finalUrl || initialUrl).origin + '/',
    title: stripHtmlTags(titleM ? titleM[1] : '').slice(0, 120),
    author: '',
    durationSec: 0,
  };
}

function tryRunYtDlpFallback(validUrlStr, outFilePath, maxVideoBytes, { maxDurationSec = 0, timeoutMs = 75_000 } = {}) {
  return new Promise((resolve) => {
    const maxMb = Math.max(5, Math.floor(maxVideoBytes / (1024 * 1024)));
    const args = [
      '--no-playlist',
      '--no-exec',
      '--no-warnings',
      '--max-filesize', `${maxMb}M`,
    ];
    if (Number(maxDurationSec) > 0) {
      args.push('--match-filter', `duration <= ${Math.round(Number(maxDurationSec))}`);
    }
    args.push('-f', 'b[ext=mp4]/b', '-o', outFilePath, validUrlStr);
    execFile(
      'yt-dlp',
      args,
      { timeout: Math.max(2000, Math.round(Number(timeoutMs) || 75_000)), windowsHide: true },
      (err) => {
        if (err || !fs.existsSync(outFilePath)) {
          resolve(false);
          return;
        }
        resolve(true);
      },
    );
  });
}

function remuxToFastStartMp4(inputPath, outputPath, ffmpegPath = 'ffmpeg') {
  return new Promise((resolve) => {
    execFile(
      ffmpegPath || 'ffmpeg',
      [
        '-y',
        '-i', inputPath,
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '26',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-movflags', '+faststart',
        outputPath,
      ],
      { timeout: 60_000, windowsHide: true },
      (err) => {
        resolve(!err && fs.existsSync(outputPath) && fs.statSync(outputPath).size > 256);
      },
    );
  });
}

function pruneExtractedVideoCache(cacheDir, now = Date.now()) {
  try {
    if (!fs.existsSync(cacheDir)) return;
    const files = fs.readdirSync(cacheDir)
      .map((name) => {
        const fp = path.join(cacheDir, name);
        try {
          const st = fs.statSync(fp);
          return st.isFile() ? { fp, mtimeMs: st.mtimeMs } : null;
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (let i = 0; i < files.length; i += 1) {
      if (i >= CACHE_MAX_FILES || (now - files[i].mtimeMs) > CACHE_TTL_MS) {
        try { fs.unlinkSync(files[i].fp); } catch {}
      }
    }
  } catch {}
}

export async function extractVideoFromSocialUrl(rawInputUrl, {
  stateDir = '',
  maxVideoBytes = DEFAULT_MAX_EXTRACT_VIDEO_BYTES,
  maxDurationSec = 0,
  page = 0,
  deadlineAt = 0,
  ffmpegPath = '',
  fetchFn = null,
  lookupFn = dnsLookup,
  allowYtDlpFallback = true,
} = {}) {
  const effMaxDurationSec = Math.max(0, Math.round(Number(maxDurationSec) || 0));
  const effPage = Number(page) > 0 ? Math.max(1, Math.round(Number(page))) : 0;
  const effDeadlineAt = Number(deadlineAt) > 0 ? Number(deadlineAt) : 0;
  const remainingTimeoutMs = (defaultMs) => {
    if (!effDeadlineAt) return defaultMs;
    const rem = effDeadlineAt - Date.now();
    if (rem < 2000) {
      const err = new Error('视频提取超出本轮端到端时间预算');
      err.code = 'DEADLINE_EXCEEDED';
      throw err;
    }
    return Math.max(2000, Math.min(defaultMs, rem));
  };
  const candidateUrl = extractFirstVideoCandidateUrl(rawInputUrl) || String(rawInputUrl ?? '').trim();
  if (!candidateUrl) throw new Error('未提供有效的 http(s) 视频链接');

  // 首跳强制 SSRF 公网校验
  const { url: parsedInitial } = await validatePublicTargetUrl(candidateUrl, { lookupFn });
  const cleanUrl = parsedInitial.toString();

  const cacheDir = stateDir
    ? path.resolve(stateDir, 'media-cache', 'extracted-videos')
    : path.resolve(process.cwd(), 'state', 'media-cache', 'extracted-videos');
  fs.mkdirSync(cacheDir, { recursive: true });
  pruneExtractedVideoCache(cacheDir);

  const cacheKeyInput = (effPage > 1 && !/[?&]p=\d+/i.test(cleanUrl)) ? `${cleanUrl}#p=${effPage}` : cleanUrl;
  const cacheHash = crypto.createHash('sha256').update(cacheKeyInput).digest('hex').slice(0, 20);
  const finalMp4Path = path.join(cacheDir, `ext_${cacheHash}.mp4`);
  const metaCachePath = path.join(cacheDir, `ext_${cacheHash}.json`);

  {
    let cachedMeta = {};
    try {
      if (fs.existsSync(metaCachePath)) {
        cachedMeta = JSON.parse(fs.readFileSync(metaCachePath, 'utf8')) || {};
      }
    } catch (subErr) { if (isSsrfBlockedError(subErr)) throw subErr; }
    const cachedExt = typeof cachedMeta.ext === 'string' && /^\.[a-z0-9]{2,5}$/i.test(cachedMeta.ext)
      ? cachedMeta.ext
      : '.mp4';
    const cachedCandidatePath = fs.existsSync(path.join(cacheDir, `ext_${cacheHash}${cachedExt}`))
      ? path.join(cacheDir, `ext_${cacheHash}${cachedExt}`)
      : finalMp4Path;
    if (fs.existsSync(cachedCandidatePath)) {
      try {
        const st = fs.statSync(cachedCandidatePath);
        if (st.isFile() && st.size > 256 && st.size <= maxVideoBytes && (Date.now() - st.mtimeMs) < CACHE_TTL_MS) {
          const cachedDur = Number(cachedMeta.durationSec) || 0;
          if (effMaxDurationSec > 0 && cachedDur > effMaxDurationSec) {
            const durErr = new Error(`视频时长 (${cachedDur}s) 超过搬运上限 (${effMaxDurationSec}s)`);
            durErr.code = 'VIDEO_TOO_LONG';
            durErr.durationSec = cachedDur;
            durErr.title = cachedMeta.title || '';
            durErr.author = cachedMeta.author || '';
            throw durErr;
          }
          return {
            ok: true,
            cached: true,
            filePath: cachedCandidatePath,
            ext: path.extname(cachedCandidatePath) || '.mp4',
            container: cachedMeta.container || (path.extname(cachedCandidatePath).slice(1) || 'mp4'),
            sizeBytes: st.size,
            platform: cachedMeta.platform || 'cache',
            title: cachedMeta.title || '',
            author: cachedMeta.author || '',
            durationSec: cachedDur,
            sourceUrl: cleanUrl,
          };
        }
      } catch (subErr) {
        if (isSsrfBlockedError(subErr) || subErr?.code === 'VIDEO_TOO_LONG') throw subErr;
      }
    }
  }

  const reqOpts = { fetchFn, lookupFn, maxBytes: MAX_META_BYTES, timeoutMs: remainingTimeoutMs(16_000) };
  const host = parsedInitial.hostname.toLowerCase();

  let resolved = null;
  let lastResolveErr = null;
  try {
    if (/(?:^|\.)(?:weibo\.com|weibo\.cn|t\.cn|sinaurl\.cn)$/i.test(host)) {
      resolved = await resolveWeiboVideo(cleanUrl, reqOpts);
    } else if (/(?:^|\.)(?:xiaohongshu\.com|xhslink\.com)$/i.test(host)) {
      resolved = await resolveXiaohongshuVideo(cleanUrl, reqOpts);
    } else if (/(?:^|\.)(?:douyin\.com|iesdouyin\.com)$/i.test(host)) {
      resolved = await resolveDouyinShareVideo(cleanUrl, reqOpts);
    } else if (/(?:^|\.)(?:bilibili\.com|b23\.tv)$/i.test(host)) {
      resolved = await resolveBilibiliVideo(cleanUrl, reqOpts, { page: effPage, maxDurationSec: effMaxDurationSec });
    } else if (/(?:^|\.)(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)$/i.test(host)) {
      resolved = await resolveTwitterVideo(cleanUrl, reqOpts);
    } else {
      resolved = await resolveGenericHtmlOrDirectVideo(cleanUrl, reqOpts, maxVideoBytes);
    }
  } catch (err) {
    if (isSsrfBlockedError(err) || err?.code === 'VIDEO_TOO_LONG' || err?.code === 'DEADLINE_EXCEEDED') throw err;
    lastResolveErr = err;
  }

  const resolvedDur = Number(resolved?.durationSec) || Number(lastResolveErr?.durationSec) || 0;
  if (effMaxDurationSec > 0 && resolvedDur > effMaxDurationSec) {
    const durErr = new Error(`视频时长 (${resolvedDur}s) 超过搬运上限 (${effMaxDurationSec}s)`);
    durErr.code = 'VIDEO_TOO_LONG';
    durErr.durationSec = resolvedDur;
    durErr.title = resolved?.title || lastResolveErr?.title || '';
    durErr.author = resolved?.author || lastResolveErr?.author || '';
    throw durErr;
  }

  let videoBuf = resolved?.directBuffer || null;
  let dlErr = null;

  if (!videoBuf && Array.isArray(resolved?.urls) && resolved.urls.length > 0) {
    for (const streamUrl of resolved.urls) {
      try {
        const dl = await ssrfSafeRequest(streamUrl, {
          fetchFn,
          lookupFn,
          headers: {
            'User-Agent': PC_UA,
            ...(resolved.referer ? { Referer: resolved.referer } : {}),
          },
          maxBytes: maxVideoBytes,
          timeoutMs: remainingTimeoutMs(60_000),
        });
        if (dl.statusCode >= 200 && dl.statusCode < 300 && sniffVideoContainer(dl.buffer)) {
          videoBuf = dl.buffer;
          break;
        }
        dlErr = new Error(`视频流返回非视频内容 (HTTP ${dl.statusCode})`);
      } catch (err) {
        if (isSsrfBlockedError(err) || err?.code === 'DEADLINE_EXCEEDED') throw err;
        dlErr = err;
        // 若高清档超出体积上限，继续尝试下一个较低分辨率候选流
        continue;
      }
    }
  }

  // 本机装有 yt-dlp 时的可选兜底（不强依赖；SSRF 拦截和超限拦截严禁穿透到此分支）
  if (!videoBuf && allowYtDlpFallback && !fetchFn && !isSsrfBlockedError(lastResolveErr) && !isSsrfBlockedError(dlErr)) {
    const ytTimeoutMs = remainingTimeoutMs(75_000);
    const tmpYtPath = path.join(cacheDir, `yt_${cacheHash}_${process.pid}.mp4`);
    try {
      const ok = await tryRunYtDlpFallback(cleanUrl, tmpYtPath, maxVideoBytes, {
        maxDurationSec: effMaxDurationSec,
        timeoutMs: ytTimeoutMs,
      });
      if (ok && fs.existsSync(tmpYtPath)) {
        const st = fs.statSync(tmpYtPath);
        if (st.size > 0 && st.size <= maxVideoBytes) {
          const buf = fs.readFileSync(tmpYtPath);
          if (sniffVideoContainer(buf)) {
            videoBuf = buf;
            if (!resolved) {
              resolved = {
                platform: 'yt-dlp',
                title: lastResolveErr?.title || '',
                author: lastResolveErr?.author || '',
                durationSec: Number(lastResolveErr?.durationSec) || 0,
              };
            }
          }
        }
      }
    } finally {
      try { if (fs.existsSync(tmpYtPath)) fs.unlinkSync(tmpYtPath); } catch {}
    }
  }

  if (!videoBuf) {
    throw dlErr || lastResolveErr || new Error('未能从该链接提取到有效视频流（站点可能需要登录或不含公开 MP4 视频）');
  }

  const container = sniffVideoContainer(videoBuf);
  if (!container) {
    throw new Error('提取到的内容不是有效的视频文件（已被站点防盗链或登录页拦截）');
  }

  const explicitMissingFfmpeg = Boolean(
    ffmpegPath
    && (ffmpegPath.includes('/') || ffmpegPath.includes('\\'))
    && !fs.existsSync(ffmpegPath),
  );
  const resolvedFfmpegBin = explicitMissingFfmpeg
    ? null
    : resolveFfmpeg({ ffmpegPath: ffmpegPath || process.env.FFMPEG_PATH || null });

  let outputFilePath = finalMp4Path;
  let outputExt = '.mp4';
  let outputFormat = 'mp4';

  const tmpRawPath = path.join(cacheDir, `raw_${cacheHash}_${process.pid}${container.ext}`);
  fs.writeFileSync(tmpRawPath, videoBuf);
  try {
    if (container.needsRemux) {
      const remuxed = resolvedFfmpegBin
        ? await remuxToFastStartMp4(tmpRawPath, finalMp4Path, resolvedFfmpegBin)
        : false;
      if (!remuxed) {
        outputExt = container.ext;
        outputFormat = container.format;
        outputFilePath = path.join(cacheDir, `ext_${cacheHash}${container.ext}`);
        fs.renameSync(tmpRawPath, outputFilePath);
      }
    } else {
      fs.renameSync(tmpRawPath, finalMp4Path);
    }
  } finally {
    try { if (fs.existsSync(tmpRawPath)) fs.unlinkSync(tmpRawPath); } catch {}
  }

  const finalStat = fs.statSync(outputFilePath);
  const meta = {
    platform: resolved?.platform || 'web',
    title: resolved?.title || '',
    author: resolved?.author || '',
    durationSec: Number(resolved?.durationSec) || 0,
    ext: outputExt,
    container: outputFormat,
    sourceUrl: cleanUrl,
    savedAt: Date.now(),
  };
  try { fs.writeFileSync(metaCachePath, JSON.stringify(meta), 'utf8'); } catch {}

  return {
    ok: true,
    cached: false,
    filePath: outputFilePath,
    ext: outputExt,
    container: outputFormat,
    sizeBytes: finalStat.size,
    platform: meta.platform,
    title: meta.title,
    author: meta.author,
    durationSec: meta.durationSec,
    sourceUrl: cleanUrl,
  };
}
