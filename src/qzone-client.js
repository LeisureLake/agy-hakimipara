/**
 * QQ 空间（Qzone）说说发布、动态读取与互动客户端 (src/qzone-client.js)
 *
 * 设计要点：
 * - 物理级分组热插拔：默认 enabled=false（0 MCP 工具、0 Schema 开销）；开启后仅暴露单聚合工具 `qq_qzone`
 * - 多凭据通道：优先复用 OneBot v11 `get_cookies({ domain: "qzone.qq.com" })` 自动换算 `g_tk`，支持手动 Cookie 与外部 Webhook 网关兜底
 * - 纵深安全护栏：出站正文 `evaluateReplyGuard` + `SENSITIVE_RE`、配图白名单 `realpath` 校验、私聊记忆物理隔离、`state/qzone-state.json` 频控账本。
 */

import fs from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { SENSITIVE_RE } from './sensitive.js';
import { createQzoneBrowseHistory, safeQzoneImageUrl } from './qzone-browse-history.js';
import { evaluateReplyGuard } from './v2-hybrid-speedup.js';
import { getBeijingDateParts } from './douyin-watch.js';

export const DEFAULT_QZONE_CONFIG = Object.freeze({
  enabled: false,
  cookieMode: 'onebot', // 'onebot' | 'manual' | 'webhook'
  manualCookie: '',
  webhookUrl: '',
  dailyPostLimit: 3,
  minPostIntervalMin: 30,
  dailyInteractLimit: 20,
  allowAutoSchedulePost: false,
  autoPostHour: 20,
  linkStudioSelfie: true,
  postImageMode: 'dynamic', // 'dynamic' | 'gallery' | 'selfie' | 'none'
  autoBrowseEnabled: false,
  friendFilterMode: 'all', // 'all' | 'whitelist' | 'blacklist'
  friendWhitelist: Object.freeze([]),
  friendBlacklist: Object.freeze([]),
  browseActiveHours: '09:00-23:00',
  browseMinIntervalMin: 30,
  browseMaxIntervalMin: 90,
  browseBatchSize: 5,
  interactStrategy: 'like_and_comment', // 'like_only' | 'like_and_comment'
  fallbackLikeOnAuxError: false,
  commentProbability: 0.35,
  recordSightingsToSharedMemory: true,
  replyToCommentsEnabled: false,
  maxRepliesPerFeed: 2,
});

const ALLOWED_IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;
const MAX_QZONE_IMAGE_BYTES = 8 * 1024 * 1024;
const PRODUCT_BRAIN_DIRS = ['antigravity-cli', 'antigravity', 'antigravity-ide'];

function cleanShortText(val, max = 200) {
  return String(val ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, max);
}

export function normalizeQzoneUinList(raw) {
  const parts = Array.isArray(raw)
    ? raw
    : String(raw ?? '').split(/[\s,，;；|\n\r]+/);
  const out = [];
  for (const item of parts) {
    const uin = String(item ?? '').trim().replace(/^[oO]0*/, '');
    if (/^[1-9]\d{4,12}$/.test(uin) && !out.includes(uin)) {
      out.push(uin);
      if (out.length >= 500) break;
    }
  }
  return out;
}

export function normalizeQzoneActiveHours(raw, fallback = '09:00-23:00') {
  const s = String(raw ?? '').trim();
  const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) return fallback;
  const h1 = Number(m[1]);
  const m1 = Number(m[2]);
  const h2 = Number(m[3]);
  const m2 = Number(m[4]);
  if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) return fallback;
  return `${String(h1).padStart(2, '0')}:${String(m1).padStart(2, '0')}-${String(h2).padStart(2, '0')}:${String(m2).padStart(2, '0')}`;
}

export function isWithinQzoneActiveHours(windowStr = '09:00-23:00', nowMs = Date.now()) {
  const norm = normalizeQzoneActiveHours(windowStr, '');
  if (!norm) return true;
  const [startPart, endPart] = norm.split('-');
  const [sh, sm] = startPart.split(':').map(Number);
  const [eh, em] = endPart.split(':').map(Number);
  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;
  if (startMin === endMin) return true;
  const parts = getBeijingDateParts(nowMs);
  const curMin = (Number(parts.hour) || 0) * 60 + (Number(parts.minute ?? new Date(nowMs + 8 * 3600_000).getUTCMinutes()) || 0);
  return startMin < endMin
    ? (curMin >= startMin && curMin < endMin)
    : (curMin >= startMin || curMin < endMin);
}

export function isQzoneFriendAllowed(uin, cfg = DEFAULT_QZONE_CONFIG, selfUin = '') {
  const cleanUin = String(uin ?? '').replace(/\D/g, '');
  if (!/^[1-9]\d{4,12}$/.test(cleanUin)) return false;
  const cleanSelf = String(selfUin ?? '').replace(/\D/g, '');
  if (cleanSelf && cleanUin === cleanSelf) return false;
  const mode = String(cfg?.friendFilterMode || 'all').toLowerCase();
  if (mode === 'whitelist') {
    const wl = Array.isArray(cfg?.friendWhitelist) ? cfg.friendWhitelist : normalizeQzoneUinList(cfg?.friendWhitelist);
    return wl.includes(cleanUin);
  }
  if (mode === 'blacklist') {
    const bl = Array.isArray(cfg?.friendBlacklist) ? cfg.friendBlacklist : normalizeQzoneUinList(cfg?.friendBlacklist);
    return !bl.includes(cleanUin);
  }
  return true;
}

function decodeHtmlEntities(str = '') {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\\x([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function stripHtmlTagsToPlain(html = '') {
  return cleanShortText(
    decodeHtmlEntities(
      String(html || '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<[^>]+>/g, ' '),
    ),
    360,
  );
}

function readJsQuotedLiteral(src, openQuoteIdx) {
  const quote = src[openQuoteIdx];
  let out = '';
  let i = openQuoteIdx + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      const next = src[i + 1];
      if (next === 'x' && /^[0-9a-fA-F]{2}$/.test(src.slice(i + 2, i + 4))) {
        out += String.fromCharCode(parseInt(src.slice(i + 2, i + 4), 16));
        i += 4;
      } else if (next === 'u' && src[i + 2] === '{') {
        const closeBrace = src.indexOf('}', i + 3);
        const hex = closeBrace > i + 3 ? src.slice(i + 3, closeBrace) : '';
        if (/^[0-9a-fA-F]{1,6}$/.test(hex)) {
          out += String.fromCodePoint(parseInt(hex, 16));
          i = closeBrace + 1;
        } else {
          out += 'u';
          i += 2;
        }
      } else if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(src.slice(i + 2, i + 6))) {
        out += String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16));
        i += 6;
      } else if (next === 'n') { out += '\n'; i += 2; }
      else if (next === 'r') { out += '\r'; i += 2; }
      else if (next === 't') { out += '\t'; i += 2; }
      else if (next === 'b') { out += '\b'; i += 2; }
      else if (next === 'f') { out += '\f'; i += 2; }
      else if (next === '0') { out += '\0'; i += 2; }
      else { out += next ?? ''; i += 2; }
    } else if (ch === quote) {
      return { value: out, end: i + 1 };
    } else {
      out += ch;
      i += 1;
    }
  }
  return { value: out, end: i };
}

function skipBalancedJsComposite(src, openIdx) {
  const openCh = src[openIdx];
  const closeCh = openCh === '{' ? '}' : ']';
  let depth = 0;
  let i = openIdx;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\'' || ch === '"') {
      i = readJsQuotedLiteral(src, i).end;
      continue;
    }
    if (ch === '{' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ']') {
      depth -= 1;
      if (depth <= 0 && ch === closeCh) return i + 1;
    }
    i += 1;
  }
  return i;
}

function parseFeeds3JsObject(src, openBraceIdx) {
  const item = {};
  let i = openBraceIdx + 1;
  const skipWsAndCommas = () => {
    while (i < src.length && /[\s,]/.test(src[i])) i += 1;
  };
  while (i < src.length) {
    skipWsAndCommas();
    if (i >= src.length || src[i] === '}') { i += 1; break; }
    let key = '';
    if (src[i] === '\'' || src[i] === '"') {
      const kLit = readJsQuotedLiteral(src, i);
      key = kLit.value;
      i = kLit.end;
    } else {
      const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i));
      if (!m) { i += 1; continue; }
      key = m[0];
      i += m[0].length;
    }
    while (i < src.length && /\s/.test(src[i])) i += 1;
    if (src[i] !== ':') continue;
    i += 1;
    while (i < src.length && /\s/.test(src[i])) i += 1;
    if (i >= src.length) break;
    const vCh = src[i];
    if (vCh === '\'' || vCh === '"') {
      const vLit = readJsQuotedLiteral(src, i);
      item[key] = vLit.value;
      i = vLit.end;
    } else if (vCh === '{' || vCh === '[') {
      i = skipBalancedJsComposite(src, i);
    } else {
      const start = i;
      while (i < src.length && src[i] !== ',' && src[i] !== '}') i += 1;
      const rawPrim = src.slice(start, i).trim();
      if (rawPrim === 'true') item[key] = true;
      else if (rawPrim === 'false') item[key] = false;
      else if (rawPrim === 'null' || rawPrim === 'undefined') item[key] = '';
      else item[key] = rawPrim;
    }
  }
  return { item, end: i };
}

export function extractFeeds3JsItems(rawText = '') {
  const src = String(rawText || '');
  if (!src) return [];
  const arrRe = /(?:^|[{,\s])["']?(?:data|feeds|msglist)["']?\s*:\s*\[/g;
  let match;
  while ((match = arrRe.exec(src)) !== null) {
    const openBracket = match.index + match[0].length - 1;
    const items = [];
    let i = openBracket + 1;
    while (i < src.length) {
      while (i < src.length && /[\s,]/.test(src[i])) i += 1;
      if (i >= src.length || src[i] === ']') break;
      if (src[i] === '{') {
        const parsedObj = parseFeeds3JsObject(src, i);
        if (parsedObj.item && Object.keys(parsedObj.item).length > 0) items.push(parsedObj.item);
        i = Math.max(i + 1, parsedObj.end);
      } else if (src[i] === '\'' || src[i] === '"') {
        i = readJsQuotedLiteral(src, i).end;
      } else if (src[i] === '[') {
        i = skipBalancedJsComposite(src, i);
      } else {
        while (i < src.length && src[i] !== ',' && src[i] !== ']') i += 1;
      }
    }
    if (items.length > 0) return items;
  }
  return [];
}

function isQzoneStaticOrAdImageUrl(urlStr = '') {
  const lower = String(urlStr || '').trim().toLowerCase();
  if (/qlogo\d*\.(?:store\.qq\.com|cn)|pgdt\.gtimg\.cn|gdtimg\.com/i.test(lower)) return true;
  if (/qzonestyle\.gtimg\.cn\/(?:qzone(?:_v\d+)?|ac|aoi|v6|qz-act)\//i.test(lower)) return true;
  return false;
}

function isRealQzoneFeedImageUrl(urlStr = '') {
  const lower = String(urlStr || '').trim().toLowerCase();
  if (!/^https?:\/\//.test(lower)) return false;
  return !isQzoneStaticOrAdImageUrl(lower);
}

function feedImages(raw, htmlChunk = '') {
  const pictures = (Array.isArray(raw.pics) && raw.pics.length ? raw.pics : (Array.isArray(raw.pic) ? raw.pic : []))
    .filter((pic) => {
      const candidates = typeof pic === 'string'
        ? [pic]
        : [pic?.url2, pic?.url3, pic?.smallurl, pic?.url].filter((u) => typeof u === 'string' && u.trim());
      if (!candidates.length) return true;
      return !candidates.every(isQzoneStaticOrAdImageUrl);
    });
  const urls = new Set();
  function add(value) {
    if (urls.size >= 9 || typeof value !== 'string' || !isRealQzoneFeedImageUrl(value)) return false;
    const url = safeQzoneImageUrl(decodeHtmlEntities(value));
    if (url) urls.add(url);
    return Boolean(url);
  }
  for (const pic of pictures) {
    if (urls.size >= 9) break;
    if (typeof pic === 'string') add(pic);
    else [pic?.url2, pic?.url3, pic?.smallurl, pic?.url].some(add);
  }
  const useHtml = !urls.size;
  const inHtml = new Set();
  for (const m of htmlChunk.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    if (/\bclass=["'][^"']*\b(?:avatar|user-avatar|qzone-emoticon|ui-icon)\b/i.test(tag)) continue;
    const candidate = (/\b(?:data-src|orgsrc|delay-src)=["'](https?:\/\/[^"']+)["']/i.exec(tag)?.[1])
      || (/\bsrc=["'](https?:\/\/[^"']+)["']/i.exec(tag)?.[1])
      || '';
    if (candidate && isRealQzoneFeedImageUrl(candidate)) {
      inHtml.add(candidate);
      if (useHtml) add(candidate);
    }
  }
  return { imageCount: pictures.length || inHtml.size, imageUrls: [...urls] };
}

export function parseQzoneFriendFeedsPayload(rawOrParsed, selfUin = '') {
  const parsed = typeof rawOrParsed === 'string' ? parseQzoneJsonp(rawOrParsed) : rawOrParsed;
  const cleanSelf = String(selfUin || '').replace(/\D/g, '');
  const out = [];
  const seen = new Set();

  const pushItem = (raw) => {
    if (!raw || typeof raw !== 'object') return;
    const htmlChunk = typeof raw.html === 'string' ? raw.html : '';
    const appid = String(raw.appid ?? (/\bdata-appid=["']?(\d+)/i.exec(htmlChunk)?.[1] ?? '')).trim();
    if (appid && appid !== '311') return;
    const uin = String(
      raw.uin || raw.opuin || raw.friend_uin
      || (/(?:data-uin|opuin)=["']?(\d{5,13})/i.exec(htmlChunk)?.[1] ?? ''),
    ).replace(/\D/g, '');
    const rawTid = String(
      raw.tid || raw.key || raw.cellid || raw.curlikekey
      || (/(?:data-tid|data-fkey|data-key)=["']?([A-Za-z0-9_-]{4,80})/i.exec(htmlChunk)?.[1] ?? ''),
    ).trim();
    const tid = rawTid.includes('/mood/') ? rawTid.split('/mood/').pop().split(/[/?&#]/)[0] : rawTid;
    if (!/^[1-9]\d{4,12}$/.test(uin) || !/^[A-Za-z0-9_-]{4,80}$/.test(tid)) return;
    if (cleanSelf && uin === cleanSelf) return;
    const dedupKey = `${uin}:${tid}`;
    if (seen.has(dedupKey)) return;
    const nickname = cleanShortText(
      raw.nickname || raw.nick || raw.name
      || (/(?:data-nick=["']([^"']+)["']|class=["'][^"']*\bf-nick\b[^"']*["'][^>]*>([\s\S]*?)<\/)/i.exec(htmlChunk)?.slice(1).find(Boolean)?.replace(/<[^>]+>/g, ' ') ?? ''),
      40,
    );
    let content = cleanShortText(raw.content || raw.summary || raw.con || '', 360);
    if (!content && htmlChunk) {
      const infoMatch = /<div\b[^>]*class=["'][^"']*\bf-info\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(htmlChunk)
        || /<div\b[^>]*class=["'][^"']*\btxt-box-title\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(htmlChunk);
      content = infoMatch ? stripHtmlTagsToPlain(infoMatch[1]) : '';
    }
    const { imageCount, imageUrls } = feedImages(raw, htmlChunk);
    const createdTime = Number(raw.createdTime ?? raw.created_time ?? raw.abstime ?? 0) || 0;
    const createTimeText = cleanShortText(raw.createTimeText || raw.createTime || raw.feedstime || '', 32);
    if (!content && imageCount === 0) return;
    const likeTag = /<a\b[^>]*class=["'][^"']*\bqz_like_btn_v3\b[^"']*["'][^>]*>/i.exec(htmlChunk)?.[0] || '';
    const isLikeAttr = /\bdata-islike=["']?([01])\b/i.exec(likeTag)?.[1] ?? '';
    const alreadyLiked = raw.alreadyLiked === true || Number(raw.isliked) === 1 || isLikeAttr === '1';
    const validQzoneKeyUrl = (u) => (/^https?:\/\/user\.qzone\.qq\.com\//i.test(String(u || '').trim()) ? String(u).trim() : '');
    const unikey = validQzoneKeyUrl(raw.unikey || (/\bdata-unikey=["']([^"']+)["']/i.exec(likeTag)?.[1] ?? ''));
    const curkey = validQzoneKeyUrl(raw.curkey || raw.curlikekey || (/\bdata-curkey=["']([^"']+)["']/i.exec(likeTag)?.[1] ?? ''));
    seen.add(dedupKey);
    out.push({
      tid,
      uin,
      nickname: decodeHtmlEntities(nickname),
      content,
      createdTime,
      createTimeText,
      imageCount,
      imageUrls,
      alreadyLiked,
      ...(unikey ? { unikey } : {}),
      ...(curkey ? { curkey } : {}),
    });
  };

  let candidates = Array.isArray(parsed?.data?.data)
    ? parsed.data.data
    : (Array.isArray(parsed?.data?.feeds)
      ? parsed.data.feeds
      : (Array.isArray(parsed?.data)
        ? parsed.data
        : (Array.isArray(parsed?.feeds)
          ? parsed.feeds
          : (Array.isArray(parsed?.msglist) ? parsed.msglist : []))));
  if (candidates.length === 0 && typeof rawOrParsed === 'string' && /(?:data|feeds|msglist)["']?\s*:\s*\[/.test(rawOrParsed)) {
    candidates = extractFeeds3JsItems(rawOrParsed);
  }
  for (const item of candidates) pushItem(item);

  const rawHtml = typeof rawOrParsed === 'string'
    ? rawOrParsed
    : (typeof parsed?.data?.html === 'string' ? parsed.data.html : (typeof parsed?.html === 'string' ? parsed.html : ''));
  if (out.length === 0 && rawHtml) {
    const decodedRawHtml = /\\x3c/i.test(rawHtml)
      ? rawHtml.replace(/\\x([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      : rawHtml;
    const blockRe = /<(?:li|div|i)\b[^>]*?(?:data-uin|name=["']feed_data["'])[^>]*>[\s\S]*?(?=<(?:li|div|i)\b[^>]*?(?:data-uin|name=["']feed_data["'])|$)/gi;
    for (const m of decodedRawHtml.matchAll(blockRe)) {
      pushItem({ html: m[0] });
    }
  }
  return out;
}

export function normalizeQzoneConfig(raw = {}, prev = DEFAULT_QZONE_CONFIG) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = prev && typeof prev === 'object' ? prev : DEFAULT_QZONE_CONFIG;
  const clampInt = (v, def, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
  };
  const rawMode = String(src.cookieMode ?? base.cookieMode ?? 'onebot').trim().toLowerCase();
  const cookieMode = ['onebot', 'manual', 'webhook'].includes(rawMode) ? rawMode : 'onebot';

  let manualCookie = base.manualCookie || '';
  if (typeof src.manualCookie === 'string') {
    const trimmed = src.manualCookie.trim();
    if (trimmed !== '******') {
      manualCookie = trimmed.replace(/[\r\n]+/g, ' ').slice(0, 4096);
    }
  }

  let webhookUrl = String(src.webhookUrl ?? base.webhookUrl ?? '').trim().slice(0, 500);
  if (webhookUrl) {
    try {
      const u = new URL(webhookUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') webhookUrl = '';
    } catch {
      webhookUrl = '';
    }
  }

  return {
    enabled: src.enabled !== undefined ? src.enabled === true : (base.enabled === true),
    cookieMode,
    manualCookie,
    webhookUrl,
    dailyPostLimit: clampInt(src.dailyPostLimit ?? base.dailyPostLimit, DEFAULT_QZONE_CONFIG.dailyPostLimit, 1, 20),
    minPostIntervalMin: clampInt(src.minPostIntervalMin ?? base.minPostIntervalMin, DEFAULT_QZONE_CONFIG.minPostIntervalMin, 0, 1440),
    dailyInteractLimit: clampInt(src.dailyInteractLimit ?? base.dailyInteractLimit, DEFAULT_QZONE_CONFIG.dailyInteractLimit, 1, 100),
    allowAutoSchedulePost: src.allowAutoSchedulePost !== undefined
      ? src.allowAutoSchedulePost === true
      : (base.allowAutoSchedulePost === true),
    autoPostHour: clampInt(src.autoPostHour ?? base.autoPostHour, DEFAULT_QZONE_CONFIG.autoPostHour, 0, 23),
    linkStudioSelfie: src.linkStudioSelfie !== undefined
      ? src.linkStudioSelfie !== false
      : (base.linkStudioSelfie !== false),
    postImageMode: (() => {
      const allowed = new Set(['dynamic', 'gallery', 'selfie', 'none']);
      const rawVal = String(src.postImageMode ?? '').trim().toLowerCase();
      if (allowed.has(rawVal)) return rawVal;
      if (src.linkStudioSelfie === false && !rawVal) return 'none';
      const baseVal = String(base.postImageMode ?? '').trim().toLowerCase();
      return allowed.has(baseVal) ? baseVal : DEFAULT_QZONE_CONFIG.postImageMode;
    })(),
    autoBrowseEnabled: src.autoBrowseEnabled !== undefined
      ? src.autoBrowseEnabled === true
      : (base.autoBrowseEnabled === true),
    friendFilterMode: ['all', 'whitelist', 'blacklist'].includes(String(src.friendFilterMode ?? base.friendFilterMode ?? 'all').trim().toLowerCase())
      ? String(src.friendFilterMode ?? base.friendFilterMode ?? 'all').trim().toLowerCase()
      : 'all',
    friendWhitelist: src.friendWhitelist !== undefined
      ? normalizeQzoneUinList(src.friendWhitelist)
      : normalizeQzoneUinList(base.friendWhitelist),
    friendBlacklist: src.friendBlacklist !== undefined
      ? normalizeQzoneUinList(src.friendBlacklist)
      : normalizeQzoneUinList(base.friendBlacklist),
    browseActiveHours: normalizeQzoneActiveHours(
      src.browseActiveHours ?? base.browseActiveHours,
      DEFAULT_QZONE_CONFIG.browseActiveHours,
    ),
    browseMinIntervalMin: (() => {
      return clampInt(src.browseMinIntervalMin ?? base.browseMinIntervalMin, DEFAULT_QZONE_CONFIG.browseMinIntervalMin, 5, 720);
    })(),
    browseMaxIntervalMin: (() => {
      const minV = clampInt(src.browseMinIntervalMin ?? base.browseMinIntervalMin, DEFAULT_QZONE_CONFIG.browseMinIntervalMin, 5, 720);
      return Math.max(minV, clampInt(src.browseMaxIntervalMin ?? base.browseMaxIntervalMin, DEFAULT_QZONE_CONFIG.browseMaxIntervalMin, 5, 1440));
    })(),
    browseBatchSize: clampInt(src.browseBatchSize ?? base.browseBatchSize, DEFAULT_QZONE_CONFIG.browseBatchSize, 1, 15),
    interactStrategy: ['like_only', 'like_and_comment'].includes(String(src.interactStrategy ?? base.interactStrategy ?? 'like_and_comment').trim().toLowerCase())
      ? String(src.interactStrategy ?? base.interactStrategy ?? 'like_and_comment').trim().toLowerCase()
      : 'like_and_comment',
    fallbackLikeOnAuxError: src.fallbackLikeOnAuxError !== undefined
      ? src.fallbackLikeOnAuxError === true
      : base.fallbackLikeOnAuxError === true,
    commentProbability: (() => {
      const rawP = Number(src.commentProbability ?? base.commentProbability ?? DEFAULT_QZONE_CONFIG.commentProbability);
      return Number.isFinite(rawP) ? Math.min(1, Math.max(0, Math.round(rawP * 100) / 100)) : DEFAULT_QZONE_CONFIG.commentProbability;
    })(),
    recordSightingsToSharedMemory: src.recordSightingsToSharedMemory !== undefined
      ? src.recordSightingsToSharedMemory !== false
      : (base.recordSightingsToSharedMemory !== false),
    replyToCommentsEnabled: src.replyToCommentsEnabled !== undefined
      ? src.replyToCommentsEnabled === true
      : (base.replyToCommentsEnabled === true),
    maxRepliesPerFeed: clampInt(src.maxRepliesPerFeed ?? base.maxRepliesPerFeed, DEFAULT_QZONE_CONFIG.maxRepliesPerFeed, 1, 5),
  };
}

export function maskQzoneConfig(cfg = DEFAULT_QZONE_CONFIG) {
  const norm = normalizeQzoneConfig(cfg);
  return {
    ...norm,
    hasManualCookie: Boolean(norm.manualCookie),
    manualCookie: norm.manualCookie ? '******' : '',
  };
}

export function computeQzoneGtk(skeyOrPskey = '') {
  const str = String(skeyOrPskey || '').trim();
  if (!str) return 0;
  let hash = 5381;
  for (let i = 0; i < str.length; i += 1) {
    hash += (hash << 5) + str.charCodeAt(i);
  }
  return hash & 0x7fffffff;
}

export function parseQzoneCookieString(cookieStr = '', fallbackUin = '') {
  const raw = String(cookieStr || '').trim();
  const map = new Map();
  if (raw) {
    for (const part of raw.split(';')) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const k = part.slice(0, eq).trim();
      const v = part.slice(eq + 1).trim();
      if (k && v) map.set(k, v);
    }
  }
  const pSkey = map.get('p_skey') || '';
  const skey = map.get('skey') || '';
  const rawUin = map.get('p_uin') || map.get('uin') || String(fallbackUin || '').trim();
  const uin = String(rawUin || '').replace(/^[oO]0*/, '').replace(/\D/g, '');
  const signToken = pSkey || skey;
  const gtk = signToken ? computeQzoneGtk(signToken) : 0;

  if (!uin || !/^[1-9]\d{4,12}$/.test(uin) || !signToken || !gtk) {
    return {
      ok: false,
      uin: uin || '',
      gtk: 0,
      hasPskey: Boolean(pSkey),
      hasSkey: Boolean(skey),
      cookieHeader: '',
      tokens: [pSkey, skey].filter(Boolean),
    };
  }

  if (!map.has('uin')) map.set('uin', `o${uin}`);
  if (pSkey && !map.has('p_uin')) map.set('p_uin', `o${uin}`);
  const cookieHeader = [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');

  return {
    ok: true,
    uin,
    gtk,
    hasPskey: Boolean(pSkey),
    hasSkey: Boolean(skey),
    cookieHeader,
    tokens: [pSkey, skey].filter((t) => t && t.length >= 8),
  };
}

export function parseQzoneJsonp(rawBody = '') {
  const trimmed = String(rawBody ?? '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try { return JSON.parse(trimmed); } catch {}
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try { return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)); } catch {}
  }
  return null;
}

function isWithinDir(baseDir, targetPath) {
  if (!baseDir || !targetPath) return false;
  const rel = path.relative(baseDir, targetPath);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function isAllowedQzoneImagePath(rawPath, { rootDir = '', codeRoot = '' } = {}) {
  if (typeof rawPath !== 'string') return false;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0')) return false;
  const resolved = path.resolve(trimmed);
  if (!ALLOWED_IMAGE_EXT_RE.test(resolved)) return false;

  const allowedRoots = [];
  const pushRoot = (p) => {
    if (!p) return;
    const abs = path.resolve(p);
    allowedRoots.push(abs);
    try { if (fs.existsSync(abs)) allowedRoots.push(fs.realpathSync(abs)); } catch {}
  };

  if (rootDir) {
    pushRoot(path.join(rootDir, 'state', 'ref-images'));
    pushRoot(path.join(rootDir, 'state', 'media-cache'));
    pushRoot(path.join(rootDir, 'assets'));
    pushRoot(path.join(rootDir, 'cat-workspace'));
  }
  if (codeRoot) {
    pushRoot(path.join(codeRoot, 'assets'));
    pushRoot(path.join(codeRoot, 'cat-workspace'));
  }
  const home = os.homedir();
  for (const prod of PRODUCT_BRAIN_DIRS) {
    pushRoot(path.join(home, '.gemini', prod, 'brain'));
  }

  const uniqueRoots = [...new Set(allowedRoots)];
  const checkCandidate = (cand) => (
    ALLOWED_IMAGE_EXT_RE.test(cand) && uniqueRoots.some((base) => isWithinDir(base, cand))
  );

  if (!checkCandidate(resolved)) return false;
  try {
    const st = fs.statSync(resolved);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_QZONE_IMAGE_BYTES) return false;
    const real = fs.realpathSync(resolved);
    return checkCandidate(real);
  } catch {
    return false;
  }
}

export function filterPublicSafeMemoriesForQzone(facts = [], { hasKnownTokenFragment = null } = {}) {
  if (!Array.isArray(facts) || facts.length === 0) return [];
  const safe = [];
  for (const item of facts) {
    if (!item || typeof item !== 'object') continue;
    if (item.no_inject || item.noInject) continue;
    const vis = String(item.visibility || '').trim().toLowerCase();
    if (vis === 'owner' || vis === 'private' || vis === 'dm') continue;
    const scope = String(item.scope || '').trim().toLowerCase();
    if (scope.includes('private:') || scope.startsWith('dm') || scope.startsWith('bili-dm:') || scope.includes('owner')) {
      continue;
    }
    const source = String(item.source || '').trim().toLowerCase();
    if (source.includes('dm') || source.includes('private') || source.includes('owner')) continue;

    const content = cleanShortText(item.content || item.summary || '', 160);
    if (!content) continue;
    const guard = evaluateReplyGuard(content, { shouldAudit: true, hasKnownTokenFragment });
    if (!guard.allowed || SENSITIVE_RE.test(content)) continue;
    safe.push({ category: cleanShortText(item.category || '日常', 16), content });
  }
  return safe;
}

export function createQzoneClient({
  rootDir = '',
  codeRoot = '',
  stateDir = '',
  getConfig = () => DEFAULT_QZONE_CONFIG,
  getBot = () => null,
  getSelfUserId = () => '',
  fetchImpl = fetch,
  hasKnownTokenFragment = null,
  rememberProtectedCredential = null,
  getHistorySecrets,
  atomicWriteJson = null,
  log = () => {},
} = {}) {
  const effectiveStateDir = stateDir || (rootDir ? path.join(rootDir, 'state') : os.tmpdir());
  const storePath = path.join(effectiveStateDir, 'qzone-state.json');
  const pendingLimit = 400;

  let cachedCreds = null;
  let cachedCredsAt = 0;
  const browseHistory = stateDir || rootDir ? createQzoneBrowseHistory({
    stateDir: effectiveStateDir, hasKnownTokenFragment, log,
    getSecrets() {
      const cfg = getConfig() || {};
      const manual = cfg.manualCookie ? parseQzoneCookieString(cfg.manualCookie).tokens : [];
      return [...(getHistorySecrets?.() || []), ...manual, ...(cachedCreds?.tokens || []), cfg.webhookUrl];
    },
  }) : null;

  function createEmptyLedger(dateStr = getBeijingDateParts().dateStr) {
    return {
      dateStr,
      posts: 0,
      lastPostAt: 0,
      interactions: 0,
      browsedCount: 0,
      lastBrowseAt: 0,
      seenTids: [],
      pendingBrowse: [],
      browseComments: [],
      selfPublishedTids: [],
      trackedFeeds: [],
      repliedCommentIds: [],
      autoPostedDates: [],
      pausedReason: '',
      records: [],
    };
  }

  let state = { ledger: createEmptyLedger() };

  function normalizeTrackedFeeds(rawList) {
    if (!Array.isArray(rawList)) return [];
    const out = [];
    const seen = new Set();
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const tid = String(item.tid || '').trim();
      const hostUin = String(item.hostUin || '').replace(/\D/g, '');
      if (!tid || !hostUin) continue;
      const key = `${hostUin}:${tid}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        tid,
        hostUin,
        contentPreview: cleanShortText(item.contentPreview || '', 120),
        myComment: cleanShortText(item.myComment || '', 120),
        isSelfFeed: Boolean(item.isSelfFeed),
        replyCount: Math.max(0, Math.round(Number(item.replyCount) || 0)),
        trackedAt: Math.max(0, Number(item.trackedAt) || Date.now()),
      });
    }
    return out.slice(-15);
  }

  function normalizeBrowseKeys(keys) {
    if (!Array.isArray(keys)) return [];
    return [...new Set(keys.filter(k => typeof k === 'string' && k.length > 0 && k.length <= 160))].slice(-pendingLimit);
  }

  function normalizeLedger(raw) {
    const def = createEmptyLedger();
    if (!raw || typeof raw !== 'object') return def;
    return {
      dateStr: String(raw.dateStr || def.dateStr),
      posts: Math.max(0, Math.round(Number(raw.posts) || 0)),
      lastPostAt: Math.max(0, Number(raw.lastPostAt) || 0),
      interactions: Math.max(0, Math.round(Number(raw.interactions) || 0)),
      browsedCount: Math.max(0, Math.round(Number(raw.browsedCount) || 0)),
      lastBrowseAt: Math.max(0, Number(raw.lastBrowseAt) || 0),
      seenTids: Array.isArray(raw.seenTids)
        ? raw.seenTids.map((x) => String(x || '').trim()).filter(Boolean).slice(-400)
        : [],
      pendingBrowse: normalizeBrowseKeys(raw.pendingBrowse),
      browseComments: normalizeBrowseKeys(raw.browseComments),
      selfPublishedTids: Array.isArray(raw.selfPublishedTids)
        ? raw.selfPublishedTids.map((x) => String(x || '').trim()).filter(Boolean).slice(-200)
        : [],
      trackedFeeds: normalizeTrackedFeeds(raw.trackedFeeds),
      repliedCommentIds: Array.isArray(raw.repliedCommentIds)
        ? [...new Set(raw.repliedCommentIds.map((x) => String(x || '').trim()).filter(Boolean))].slice(-300)
        : [],
      autoPostedDates: Array.isArray(raw.autoPostedDates)
        ? raw.autoPostedDates.map((x) => String(x || '').trim()).filter(Boolean).slice(-30)
        : [],
      pausedReason: cleanShortText(raw.pausedReason, 200),
      records: Array.isArray(raw.records) ? raw.records.slice(0, 50) : [],
    };
  }

  function loadState() {
    try {
      if (fs.existsSync(storePath)) {
        const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          state = { ledger: normalizeLedger(parsed.ledger ?? parsed) };
        }
      }
    } catch {}
  }

  function saveState() {
    try {
      fs.mkdirSync(path.dirname(storePath), { recursive: true });
      if (typeof atomicWriteJson === 'function') {
        if (atomicWriteJson(storePath, state, { allowInPlace: false }) === false) return false;
      } else {
        const tmp = `${storePath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
        fs.renameSync(tmp, storePath);
      }
      return true;
    } catch { return false; }
  }

  loadState();

  function ensureLedgerToday(nowMs = Date.now()) {
    const { dateStr } = getBeijingDateParts(nowMs);
    if (!state.ledger || typeof state.ledger !== 'object') {
      state.ledger = createEmptyLedger(dateStr);
    }
    if (state.ledger.dateStr !== dateStr) {
      state.ledger = {
        ...createEmptyLedger(dateStr),
        lastPostAt: state.ledger.lastPostAt || 0,
        lastBrowseAt: state.ledger.lastBrowseAt || 0,
        seenTids: Array.isArray(state.ledger.seenTids) ? state.ledger.seenTids.slice(-400) : [],
        pendingBrowse: state.ledger.pendingBrowse,
        browseComments: state.ledger.browseComments,
        selfPublishedTids: Array.isArray(state.ledger.selfPublishedTids) ? state.ledger.selfPublishedTids.slice(-200) : [],
        trackedFeeds: normalizeTrackedFeeds(state.ledger.trackedFeeds),
        repliedCommentIds: Array.isArray(state.ledger.repliedCommentIds) ? state.ledger.repliedCommentIds.slice(-300) : [],
        autoPostedDates: Array.isArray(state.ledger.autoPostedDates) ? state.ledger.autoPostedDates.slice(-30) : [],
        pausedReason: cleanShortText(state.ledger.pausedReason, 200),
        records: Array.isArray(state.ledger.records) ? state.ledger.records.slice(0, 50) : [],
      };
      saveState();
    }
    return state.ledger;
  }

  function pushLedgerRecord(entry, nowMs = Date.now()) {
    const ledger = ensureLedgerToday(nowMs);
    ledger.records.unshift({ ts: nowMs, ...entry });
    if (ledger.records.length > 50) ledger.records = ledger.records.slice(0, 50);
  }

  function makeSeenFeedKey(tid, uin = '') {
    const cleanTid = String(tid ?? '').trim();
    const cleanUin = String(uin ?? '').replace(/\D/g, '');
    if (!cleanTid) return '';
    return cleanUin ? `${cleanUin}:${cleanTid}` : cleanTid;
  }

  function hasSeenFeed(tid, uin = '', nowMs = Date.now()) {
    const l = ensureLedgerToday(nowMs);
    const key = makeSeenFeedKey(tid, uin);
    const bare = String(tid ?? '').trim();
    if (!bare) return true;
    return l.seenTids.includes(key) || l.seenTids.includes(bare);
  }

  function markFeedSeen(tid, uin = '', nowMs = Date.now()) {
    const l = ensureLedgerToday(nowMs);
    const key = makeSeenFeedKey(tid, uin);
    if (!key) return;
    if (!l.seenTids.includes(key)) {
      l.seenTids.push(key);
      if (l.seenTids.length > 400) l.seenTids = l.seenTids.slice(-400);
    }
    l.browsedCount += 1;
    l.lastBrowseAt = nowMs;
    saveState();
  }

  function trackFeedForReplies({ tid = '', hostUin = '', contentPreview = '', myComment = '', isSelfFeed = false } = {}, nowMs = Date.now()) {
    const l = ensureLedgerToday(nowMs);
    const cleanTid = String(tid || '').trim();
    const cleanHost = String(hostUin || '').replace(/\D/g, '');
    if (!cleanTid || !cleanHost) return;
    if (!Array.isArray(l.trackedFeeds)) l.trackedFeeds = [];
    const cutoff = nowMs - 48 * 3600_000;
    l.trackedFeeds = l.trackedFeeds.filter((x) => x && (Number(x.trackedAt) || 0) >= cutoff);
    const idx = l.trackedFeeds.findIndex((x) => x.tid === cleanTid && x.hostUin === cleanHost);
    if (idx >= 0) {
      if (contentPreview) l.trackedFeeds[idx].contentPreview = cleanShortText(contentPreview, 120);
      if (myComment) l.trackedFeeds[idx].myComment = cleanShortText(myComment, 120);
      if (isSelfFeed) l.trackedFeeds[idx].isSelfFeed = true;
      l.trackedFeeds[idx].trackedAt = nowMs;
    } else {
      l.trackedFeeds.push({
        tid: cleanTid,
        hostUin: cleanHost,
        contentPreview: cleanShortText(contentPreview, 120),
        myComment: cleanShortText(myComment, 120),
        isSelfFeed: Boolean(isSelfFeed),
        replyCount: 0,
        trackedAt: nowMs,
      });
      if (l.trackedFeeds.length > 15) l.trackedFeeds = l.trackedFeeds.slice(-15);
    }
    saveState();
  }

  function getTrackedFeeds(nowMs = Date.now()) {
    const l = ensureLedgerToday(nowMs);
    const cutoff = nowMs - 48 * 3600_000;
    return (Array.isArray(l.trackedFeeds) ? l.trackedFeeds : []).filter((x) => x && (Number(x.trackedAt) || 0) >= cutoff);
  }

  function hasFeedInteraction(type, tid, uin, nowMs = Date.now(), self = getSelfUserId()) {
    const ledger = ensureLedgerToday(nowMs);
    if (type === 'comment' && ledger.browseComments.includes(browseKey(type, tid, uin, self))) return true;
    if (ledger.records.some(r => r?.type === type && r.tid === tid && r.targetUin === uin)) return true;
    // 发送一级评论后先保存跟踪记录，再写互动流水。即使中途重启也不能再次评论。
    return type === 'comment' && getTrackedFeeds(nowMs).some(
      r => !r.isSelfFeed && r.tid === tid && r.hostUin === uin && !!r.myComment,
    );
  }

  function browseKey(type, tid, uin, self, replyId = '') {
    const key = `${String(self).replace(/\D/g, '') || '-'}:${type}:${makeSeenFeedKey(tid, uin)}`;
    // 楼中楼可能共用父评论 ID。使用触发回复的那条评论做区分，不落盘评论原文。
    return replyId ? createHash('sha256').update(JSON.stringify([key, replyId])).digest('hex') : key;
  }

  function hasBrowseReply(tid, uin, replyId, self, nowMs) {
    const key = browseKey('comment', tid, uin, self, replyId);
    const ledger = ensureLedgerToday(nowMs);
    return ledger.pendingBrowse.includes(key) || ledger.browseComments.includes(key);
  }

  function hasUnconfirmedBrowse(feed, self, nowMs) {
    const ledger = ensureLedgerToday(nowMs);
    for (const type of ['like', 'comment']) {
      const key = browseKey(type, feed.tid, feed.uin, self);
      const index = ledger.pendingBrowse.indexOf(key);
      if (index < 0) continue;
      if (!(type === 'like' && feed.alreadyLiked) && !hasFeedInteraction(type, feed.tid, feed.uin, nowMs, self)) return true;
      ledger.pendingBrowse.splice(index, 1);
      saveState();
    }
    return false;
  }

  // 仅自主巡检需要写前保护。若上游已接收但回包或本地进程中断，
  // 保留待确认标记，不能把「结果未知」当作「发送失败」再次自动提交。
  function guardBrowseSend(type, send) {
    return async (args = {}, nowMs = Date.now(), { browseAs, replyId } = {}) => {
      if (!browseAs) return send(args, nowMs);
      const { pendingBrowse: pending, browseComments } = ensureLedgerToday(nowMs);
      const key = browseKey(type, args.tid, args.targetUin, browseAs, replyId);
      if (type === 'comment' && browseComments.includes(key)) return { ok: false, reason: 'already_commented' };
      const blocked = { ok: false, uncertain: true, reason: 'unconfirmed_browse' };
      if (pending.includes(key)) return blocked;
      if (key.length > 160 || pending.length >= pendingLimit) {
        log('[qzone-browse] 无法记录待确认互动，已停止本次发送');
        return blocked;
      }
      pending.push(key);
      if (!saveState()) {
        pending.pop();
        log('[qzone-browse] 互动账本写入失败，已停止本次发送');
        return blocked;
      }
      let result;
      try {
        result = await send(args, nowMs, true);
      } catch {
        log(`[qzone-browse] ${type} 结果未确认，暂停对此动态的自动重发`);
        return blocked;
      }
      // 成功的流水已保存，或上游明确拒绝。中途崩溃时可由流水核销标记。
      // 点赞可能多轮被拒，保留独立评论回执，避免普通流水和短期跟踪过期后重复评论。
      if (result.ok && type === 'comment') {
        browseComments.push(key);
        if (browseComments.length > pendingLimit) browseComments.shift();
      }
      const index = pending.indexOf(key);
      if (index >= 0) pending.splice(index, 1);
      saveState();
      return result;
    };
  }

  function hasRepliedComment(commentId, nowMs = Date.now()) {
    const cleanCid = String(commentId || '').trim();
    if (!cleanCid) return true;
    const l = ensureLedgerToday(nowMs);
    return Array.isArray(l.repliedCommentIds) && l.repliedCommentIds.includes(cleanCid);
  }

  function markCommentReplied(commentId, tid = '', hostUin = '', incrementFeedCount = false, nowMs = Date.now()) {
    const cleanCid = String(commentId || '').trim();
    const l = ensureLedgerToday(nowMs);
    if (!Array.isArray(l.repliedCommentIds)) l.repliedCommentIds = [];
    if (cleanCid && !l.repliedCommentIds.includes(cleanCid)) {
      l.repliedCommentIds.push(cleanCid);
      if (l.repliedCommentIds.length > 300) l.repliedCommentIds = l.repliedCommentIds.slice(-300);
    }
    if (incrementFeedCount && tid && hostUin && Array.isArray(l.trackedFeeds)) {
      const hit = l.trackedFeeds.find((x) => x.tid === String(tid).trim() && x.hostUin === String(hostUin).replace(/\D/g, ''));
      if (hit) hit.replyCount = (Number(hit.replyCount) || 0) + 1;
    }
    saveState();
  }

  function getLedgerSummary(nowMs = Date.now()) {
    const l = ensureLedgerToday(nowMs);
    return {
      dateStr: l.dateStr,
      posts: l.posts,
      lastPostAt: l.lastPostAt,
      interactions: l.interactions,
      browsedCount: l.browsedCount,
      lastBrowseAt: l.lastBrowseAt,
      seenCount: l.seenTids.length,
      selfPublishedCount: l.selfPublishedTids.length,
      autoPostedToday: l.autoPostedDates.includes(l.dateStr),
      pausedReason: l.pausedReason,
      records: l.records.slice(0, 15),
    };
  }

  function clearLedgerPause(nowMs = Date.now()) {
    const l = ensureLedgerToday(nowMs);
    l.pausedReason = '';
    saveState();
    return { ok: true, ledger: getLedgerSummary(nowMs) };
  }

  function invalidateCookieCache() {
    cachedCreds = null;
    cachedCredsAt = 0;
  }

  function protectTokens(tokens = []) {
    if (typeof rememberProtectedCredential !== 'function') return;
    for (const tok of tokens) {
      if (typeof tok === 'string' && tok.length >= 10) {
        try { rememberProtectedCredential(tok); } catch {}
      }
    }
  }

  async function resolveCredentials({ forceRefresh = false } = {}) {
    const cfg = normalizeQzoneConfig(getConfig());
    if (cfg.manualCookie) {
      const parsedManual = parseQzoneCookieString(cfg.manualCookie, getSelfUserId());
      protectTokens(parsedManual.tokens);
    }
    if (cfg.cookieMode === 'webhook') {
      if (!cfg.webhookUrl) {
        return { ok: false, mode: 'webhook', error: '已选择 Webhook 网关模式，但尚未填写 webhookUrl' };
      }
      return { ok: true, mode: 'webhook', webhookUrl: cfg.webhookUrl, uin: String(getSelfUserId() || '').replace(/\D/g, '') };
    }

    const now = Date.now();
    if (!forceRefresh && cachedCreds && cachedCreds.ok && cachedCreds.mode === cfg.cookieMode && now - cachedCredsAt < 10 * 60_000) {
      return cachedCreds;
    }

    const fallbackUin = String(getSelfUserId() || '').replace(/\D/g, '');
    if (cfg.cookieMode === 'manual') {
      const parsed = parseQzoneCookieString(cfg.manualCookie, fallbackUin);
      if (!parsed.ok) {
        return { ok: false, mode: 'manual', error: '手动填写的 QQ 空间 Cookie 缺少有效的 uin 或 p_skey/skey' };
      }
      protectTokens(parsed.tokens);
      cachedCreds = { ...parsed, mode: 'manual', source: 'manual_config' };
      cachedCredsAt = now;
      return cachedCreds;
    }

    const bot = typeof getBot === 'function' ? getBot() : null;
    let onebotErr = '';
    if (bot && typeof bot.call === 'function') {
      for (const domain of ['qzone.qq.com', 'user.qzone.qq.com']) {
        try {
          const res = await bot.call('get_cookies', { domain }, { timeoutMs: 8000 });
          const rawCookies = String(res?.cookies || res?.data?.cookies || '').trim();
          if (rawCookies) {
            const parsed = parseQzoneCookieString(rawCookies, fallbackUin);
            if (parsed.ok) {
              protectTokens(parsed.tokens);
              cachedCreds = { ...parsed, mode: 'onebot', source: `onebot:${domain}` };
              cachedCredsAt = now;
              return cachedCreds;
            }
          }
        } catch (err) {
          onebotErr = String(err?.message ?? err).slice(0, 140);
        }
      }
    } else {
      onebotErr = 'OneBot 尚未连接';
    }

    if (cfg.manualCookie) {
      const parsedFallback = parseQzoneCookieString(cfg.manualCookie, fallbackUin);
      if (parsedFallback.ok) {
        protectTokens(parsedFallback.tokens);
        cachedCreds = { ...parsedFallback, mode: 'onebot', source: 'manual_fallback' };
        cachedCredsAt = now;
        return cachedCreds;
      }
    }

    return {
      ok: false,
      mode: 'onebot',
      error: `无法从 OneBot 获取 qzone.qq.com Cookie（${onebotErr || '返回缺少 p_skey'}）；可在控制台切换为手动 Cookie 或检查 NapCat/LLOneBot 登录状态`,
    };
  }

  function buildQzoneHeaders(creds) {
    return {
      Cookie: creds.cookieHeader,
      Referer: `https://user.qzone.qq.com/${creds.uin}/main`,
      Origin: 'https://user.qzone.qq.com',
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    };
  }

  async function uploadSingleImageToQzone(filePath, creds) {
    if (!isAllowedQzoneImagePath(filePath, { rootDir, codeRoot })) {
      throw new Error('安全拦截：配图路径不在允许的生图工作室/媒体缓存白名单目录内');
    }
    const buf = fs.readFileSync(path.resolve(filePath));
    const base64 = buf.toString('base64');
    const form = new URLSearchParams({
      filename: 'filename',
      uin: creds.uin,
      skey: '',
      zzpaneluin: creds.uin,
      zzpanelkey: '',
      p_uin: creds.uin,
      p_skey: '',
      qzonetoken: '',
      uploadtype: '1',
      albumtype: '7',
      exttype: '0',
      refer: 'shuoshuo',
      output_type: 'jsonhtml',
      charset: 'utf-8',
      output_charset: 'utf-8',
      upload_hd: '1',
      hd_width: '2048',
      hd_height: '10000',
      hd_quality: '96',
      backUrls: 'http://upbak.photo.qzone.qq.com/cgi-bin/upload/cgi_upload_image,http://119.147.64.75/cgi-bin/upload/cgi_upload_image',
      url: `https://up.qzone.qq.com/cgi-bin/upload/cgi_upload_image?g_tk=${creds.gtk}`,
      base64: '1',
      picfile: base64,
    });

    const resp = await fetchImpl(`https://up.qzone.qq.com/cgi-bin/upload/cgi_upload_image?g_tk=${creds.gtk}`, {
      method: 'POST',
      headers: {
        ...buildQzoneHeaders(creds),
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(25_000),
    });
    const text = await resp.text();
    const parsed = parseQzoneJsonp(text);
    const data = parsed?.data;
    if (!resp.ok || !data || (!data.url && !data.lloc)) {
      const msg = cleanShortText(parsed?.error?.msg || parsed?.msg || `HTTP ${resp.status}`, 120);
      throw new Error(`上传空间配图失败：${msg}`);
    }
    const rawUrl = String(data.url || '');
    const boMatch = /[?&]bo=([^&]+)/.exec(rawUrl);
    const bo = boMatch ? boMatch[1] : '';
    const richval = `,${data.albumid || ''},${data.lloc || ''},${data.sloc || data.lloc || ''},${data.type || 1},${data.height || 0},${data.width || 0},,${data.height || 0},${data.width || 0}`;
    return { richval, bo, url: rawUrl };
  }

  function validateOutboundQzoneText(rawText, maxLen = 800) {
    const cleaned = String(rawText ?? '')
      .replace(/\r\n/g, '\n')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, '')
      .trim()
      .slice(0, maxLen);
    if (!cleaned) return { ok: false, text: '', error: '内容不能为空' };
    const guard = evaluateReplyGuard(cleaned, { shouldAudit: true, hasKnownTokenFragment });
    if (!guard.allowed || SENSITIVE_RE.test(cleaned)) {
      return {
        ok: false,
        text: '',
        reason: 'sensitive_content',
        error: `内容命中出站防泄露守卫（${guard.reason || 'sensitive_pattern'}），已拦截发布`,
      };
    }
    return { ok: true, text: cleaned };
  }

  async function callWebhookGateway(webhookUrl, payload, requireAck = false) {
    const resp = await fetchImpl(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(25_000),
    });
    const json = await resp.json().catch(() => null);
    if (requireAck && (resp.status === 408 || resp.status >= 500 || (resp.ok && typeof json?.ok !== 'boolean'))) {
      throw new Error('Webhook 未确认互动结果');
    }
    if (!resp.ok || json?.ok === false) {
      return { ok: false, error: cleanShortText(json?.error || json?.message || `Webhook HTTP ${resp.status}`, 160) };
    }
    return { ok: true, ...(json && typeof json === 'object' ? json : {}) };
  }

  async function listFeeds({ targetUin = '', count = 10 } = {}, nowMs = Date.now()) {
    const cfg = normalizeQzoneConfig(getConfig());
    if (!cfg.enabled) {
      return { ok: false, statusCode: 403, reason: 'disabled', error: '物理关闭拦截：QQ 空间功能总开关当前处于关闭状态' };
    }
    const creds = await resolveCredentials();
    if (!creds.ok) return { ok: false, statusCode: 400, reason: 'auth_unavailable', error: creds.error };
    const safeCount = Math.min(20, Math.max(1, Math.round(Number(count) || 10)));
    const hostUin = String(targetUin || creds.uin || '').replace(/\D/g, '') || creds.uin;
    if (!hostUin || !/^[1-9]\d{4,12}$/.test(hostUin)) {
      return { ok: false, statusCode: 400, reason: 'invalid_uin', error: '无效的目标 QQ 号' };
    }

    if (creds.mode === 'webhook') {
      const wh = await callWebhookGateway(creds.webhookUrl, { action: 'list_feeds', targetUin: hostUin, count: safeCount });
      if (!wh.ok) return { ok: false, statusCode: 502, reason: 'webhook_failed', error: wh.error };
      return { ok: true, targetUin: hostUin, feeds: Array.isArray(wh.feeds) ? wh.feeds.slice(0, safeCount) : [], ledger: getLedgerSummary(nowMs) };
    }

    const qs = new URLSearchParams({
      uin: hostUin,
      ftype: '0',
      sort: '0',
      pos: '0',
      num: String(safeCount),
      replynum: '5',
      g_tk: String(creds.gtk),
      callback: '_preloadCallback',
      code_version: '1',
      format: 'json',
      need_private_comment: '1',
    });
    const url = `https://user.qzone.qq.com/proxy/domain/taotao.qq.com/cgi-bin/emotion_cgi_msglist_v6?${qs.toString()}`;
    const resp = await fetchImpl(url, { method: 'GET', headers: buildQzoneHeaders(creds), signal: AbortSignal.timeout(15_000) });
    const parsed = parseQzoneJsonp(await resp.text());
    const code = Number(parsed?.code ?? parsed?.subcode ?? 0);
    if (!resp.ok || (code !== 0 && !Array.isArray(parsed?.msglist))) {
      if (code === -3000) invalidateCookieCache();
      return {
        ok: false,
        statusCode: 400,
        reason: code === -3000 ? 'cookie_expired' : 'qzone_api_error',
        error: cleanShortText(parsed?.message || `读取空间动态失败 (code=${code})`, 160),
      };
    }

    const rawList = Array.isArray(parsed?.msglist) ? parsed.msglist : [];
    const feeds = rawList.slice(0, safeCount).map((item) => ({
      tid: String(item?.tid || ''),
      uin: String(item?.uin || hostUin),
      nickname: cleanShortText(item?.name || '', 40),
      content: cleanShortText(item?.content || '', 360),
      createdTime: Number(item?.created_time) || 0,
      createTimeText: cleanShortText(item?.createTime || '', 32),
      ...feedImages(item || {}),
      commentCount: Math.max(0, Number(item?.cmtnum) || 0),
      comments: (Array.isArray(item?.commentlist) ? item.commentlist : []).slice(0, 5).map((c) => ({
        uin: String(c?.uin || ''),
        nickname: cleanShortText(c?.name || '', 32),
        content: cleanShortText(c?.content || '', 160),
      })),
    }));

    return { ok: true, targetUin: hostUin, count: feeds.length, feeds, ledger: getLedgerSummary(nowMs) };
  }

  async function listFriendFeeds({ count = 10, targetUins = [], applyFilter = false } = {}, nowMs = Date.now()) {
    const cfg = normalizeQzoneConfig(getConfig());
    const ledger = ensureLedgerToday(nowMs);
    if (!cfg.enabled) {
      return { ok: false, statusCode: 403, reason: 'disabled', error: '物理关闭拦截：QQ 空间功能总开关当前处于关闭状态' };
    }
    const creds = await resolveCredentials();
    if (!creds.ok) return { ok: false, statusCode: 400, reason: 'auth_unavailable', error: creds.error };
    const safeCount = Math.min(20, Math.max(1, Math.round(Number(count) || 10)));
    const explicitUins = normalizeQzoneUinList(targetUins);

    let feeds = [];
    let source = 'feeds3_html_more';
    if (creds.mode === 'webhook') {
      const wh = await callWebhookGateway(creds.webhookUrl, { action: 'list_friend_feeds', count: safeCount, targetUins: explicitUins });
      if (!wh.ok) return { ok: false, statusCode: 502, reason: 'webhook_failed', error: wh.error };
      feeds = parseQzoneFriendFeedsPayload({ feeds: Array.isArray(wh.feeds) ? wh.feeds : [] }, creds.uin);
      source = 'webhook';
    } else {
      const qs = new URLSearchParams({
        uin: creds.uin,
        scope: '0',
        view: '1',
        daylist: '',
        uinlist: '',
        gid: '',
        flag: '1',
        filter: 'all',
        applist: 'all',
        refresh: '0',
        aisortEndTime: '0',
        aisortOffset: '0',
        getAisort: '0',
        aisortBeginTime: '0',
        pagenum: '1',
        externparam: '',
        firstGetGroup: '0',
        icServerTime: '0',
        mixnocache: '0',
        scene: '0',
        begintime: '0',
        count: String(safeCount),
        dayspac: '0',
        sidomain: 'qzonestyle.gtimg.cn',
        useutf8: '1',
        outputhtmlfeed: '1',
        rd: String(Math.random()),
        g_tk: String(creds.gtk),
        format: 'json',
      });
      const plazaUrl = `https://user.qzone.qq.com/proxy/domain/ic2.qzone.qq.com/cgi-bin/feeds/feeds3_html_more?${qs.toString()}`;
      try {
        const resp = await fetchImpl(plazaUrl, { method: 'GET', headers: buildQzoneHeaders(creds), signal: AbortSignal.timeout(15_000) });
        const rawText = await resp.text();
        const parsed = parseQzoneJsonp(rawText);
        const fallbackCodeMatch = !parsed ? /["']?(?:code|subcode)["']?\s*:\s*(-?\d+)/.exec(rawText) : null;
        const code = Number(parsed?.code ?? parsed?.subcode ?? (fallbackCodeMatch ? fallbackCodeMatch[1] : 0));
        const rawMsg = String(parsed?.message ?? (/["']?message["']?\s*:\s*["']([^"'\\]*(?:\\.[^"'\\]*)*)["']/.exec(rawText)?.[1] || ''));
        if (code === -3000) invalidateCookieCache();
        if (code === -10001 || /验证|频繁|安全/.test(rawMsg)) {
          ledger.pausedReason = cleanShortText(rawMsg || '读取好友动态触发风控或验证码，已自动熔断暂停', 200);
          saveState();
          return {
            ok: false,
            statusCode: 409,
            paused: true,
            reason: 'circuit_breaker',
            error: `QQ 空间已熔断暂停：${ledger.pausedReason}`,
            ledger: getLedgerSummary(nowMs),
          };
        }
        if (resp.ok && code === 0) {
          feeds = parseQzoneFriendFeedsPayload(parsed || rawText, creds.uin);
          if (feeds.length === 0 && rawText.length > 2000) {
            log(`[qzone] feeds3_html_more 返回 ${rawText.length}B 但解析出 0 条动态，请检查接口结构变化`);
          }
        } else if (!explicitUins.length && !cfg.friendWhitelist.length) {
          return {
            ok: false,
            statusCode: 400,
            reason: code === -3000 ? 'cookie_expired' : 'qzone_api_error',
            error: cleanShortText(rawMsg || `读取好友动态流失败 (HTTP ${resp.status}, code=${code})`, 160),
          };
        }
      } catch (err) {
        if (!explicitUins.length && !cfg.friendWhitelist.length) {
          return { ok: false, statusCode: 502, reason: 'network_error', error: cleanShortText(err?.message ?? err, 160) };
        }
      }

      if (feeds.length === 0) {
        const fallbackTargets = (explicitUins.length > 0 ? explicitUins : cfg.friendWhitelist)
          .filter((u) => u !== creds.uin)
          .slice(0, 4);
        if (fallbackTargets.length > 0) {
          source = 'msglist_fallback';
          const merged = [];
          for (const u of fallbackTargets) {
            const sub = await listFeeds({ targetUin: u, count: Math.min(5, safeCount) }, nowMs);
            if (sub?.ok && Array.isArray(sub.feeds)) {
              for (const f of sub.feeds) {
                if (f?.tid && String(f.uin || u) !== creds.uin) merged.push({ ...f, uin: String(f.uin || u) });
              }
            }
          }
          merged.sort((a, b) => (Number(b.createdTime) || 0) - (Number(a.createdTime) || 0));
          feeds = merged;
        }
      }
    }

    if (applyFilter) {
      feeds = feeds.filter((f) => isQzoneFriendAllowed(f.uin, cfg, creds.uin));
    }
    const sliced = feeds.slice(0, safeCount).map((f) => ({
      ...f,
      seen: hasSeenFeed(f.tid, f.uin, nowMs),
    }));
    return { ok: true, selfUin: creds.uin, source, count: sliced.length, feeds: sliced, ledger: getLedgerSummary(nowMs) };
  }

  async function publishEmotion({
    content = '',
    imagePaths = [],
    isAutonomous = false,
    markAutoDate = false,
  } = {}, nowMs = Date.now()) {
    const cfg = normalizeQzoneConfig(getConfig());
    const ledger = ensureLedgerToday(nowMs);
    if (!cfg.enabled) {
      return { ok: false, statusCode: 403, reason: 'disabled', error: '物理关闭拦截：QQ 空间功能总开关当前处于关闭状态' };
    }
    if (ledger.pausedReason) {
      return { ok: false, statusCode: 409, paused: true, reason: 'circuit_breaker', error: `QQ 空间外发已熔断暂停：${ledger.pausedReason}` };
    }
    if (ledger.posts >= cfg.dailyPostLimit) {
      return {
        ok: false,
        statusCode: 429,
        reason: 'daily_limit',
        error: `今日发布空间说说已达配额上限 (${ledger.posts}/${cfg.dailyPostLimit})`,
        ledger: getLedgerSummary(nowMs),
      };
    }
    if (cfg.minPostIntervalMin > 0 && ledger.lastPostAt > 0) {
      const elapsedMin = (nowMs - ledger.lastPostAt) / 60_000;
      if (elapsedMin < cfg.minPostIntervalMin) {
        const waitMin = Math.max(1, Math.ceil(cfg.minPostIntervalMin - elapsedMin));
        return {
          ok: false,
          statusCode: 429,
          reason: 'cooldown',
          error: `说说发布间隔冷却中，请等待约 ${waitMin} 分钟后再发`,
          ledger: getLedgerSummary(nowMs),
        };
      }
    }

    const textCheck = validateOutboundQzoneText(content, 800);
    if (!textCheck.ok) {
      return { ok: false, statusCode: 400, reason: textCheck.reason || 'invalid_content', error: textCheck.error };
    }

    const cleanImages = (Array.isArray(imagePaths) ? imagePaths : [])
      .map((p) => String(p || '').trim())
      .filter(Boolean)
      .slice(0, 9);
    for (const imgPath of cleanImages) {
      if (!isAllowedQzoneImagePath(imgPath, { rootDir, codeRoot })) {
        return {
          ok: false,
          statusCode: 403,
          reason: 'forbidden_image_path',
          error: '安全边界拒绝：空间配图仅允许使用 AGY 生图工作室、会话媒体缓存或内置素材目录中的图片',
        };
      }
    }

    const creds = await resolveCredentials();
    if (!creds.ok) return { ok: false, statusCode: 400, reason: 'auth_unavailable', error: creds.error };

    let tid = '';
    if (creds.mode === 'webhook') {
      const wh = await callWebhookGateway(creds.webhookUrl, { action: 'publish', content: textCheck.text, imagePaths: cleanImages });
      if (!wh.ok) return { ok: false, statusCode: 502, reason: 'webhook_failed', error: wh.error };
      tid = String(wh.tid || `wh_${nowMs}`);
    } else {
      const uploaded = [];
      for (const imgPath of cleanImages) uploaded.push(await uploadSingleImageToQzone(imgPath, creds));

      const form = new URLSearchParams({
        syn_tweet_verson: '1',
        paramstr: '1',
        pic_template: uploaded.length > 1 ? `tpl-${uploaded.length}-1` : '',
        richtype: uploaded.length > 0 ? '1' : '',
        richval: uploaded.length > 0 ? uploaded.map((u) => u.richval).join('\t') : '',
        special_url: '',
        subrichtype: uploaded.length > 0 ? '1' : '',
        con: textCheck.text,
        feedversion: '1',
        ver: '1',
        ugc_right: '1',
        to_sign: '0',
        hostuin: creds.uin,
        code_version: '1',
        format: 'json',
        qzreferrer: `https://user.qzone.qq.com/${creds.uin}`,
      });
      if (uploaded.length > 0) {
        const bos = uploaded.map((u) => u.bo).filter(Boolean);
        if (bos.length > 0) {
          const joinedBo = bos.join(',');
          form.set('pic_bo', `${joinedBo}\t${joinedBo}`);
        }
      }

      const pubUrl = `https://user.qzone.qq.com/proxy/domain/taotao.qzone.qq.com/cgi-bin/emotion_cgi_publish_v6?&g_tk=${creds.gtk}`;
      const resp = await fetchImpl(pubUrl, {
        method: 'POST',
        headers: { ...buildQzoneHeaders(creds), 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: form.toString(),
        signal: AbortSignal.timeout(20_000),
      });
      const parsed = parseQzoneJsonp(await resp.text());
      const code = Number(parsed?.code ?? parsed?.subcode ?? -1);
      tid = String(parsed?.tid || parsed?.t1_tid || '').trim();
      if (!resp.ok || (code !== 0 && !tid)) {
        if (code === -3000) invalidateCookieCache();
        if (code === -10001 || /验证|频繁|安全/.test(String(parsed?.message || ''))) {
          ledger.pausedReason = cleanShortText(parsed?.message || '空间接口触发风控或验证码，已自动熔断暂停', 200);
          saveState();
        }
        return {
          ok: false,
          statusCode: ledger.pausedReason ? 409 : 400,
          paused: Boolean(ledger.pausedReason),
          reason: code === -3000 ? 'cookie_expired' : 'publish_failed',
          error: cleanShortText(parsed?.message || `发布说说失败 (code=${code})`, 160),
          ledger: getLedgerSummary(nowMs),
        };
      }
    }

    ledger.posts += 1;
    ledger.lastPostAt = nowMs;
    if (tid) {
      ledger.selfPublishedTids.push(tid);
      if (ledger.selfPublishedTids.length > 200) ledger.selfPublishedTids = ledger.selfPublishedTids.slice(-200);
      trackFeedForReplies({ tid, hostUin: creds.uin, contentPreview: textCheck.text, isSelfFeed: true }, nowMs);
    }
    if (markAutoDate && !ledger.autoPostedDates.includes(ledger.dateStr)) {
      ledger.autoPostedDates.push(ledger.dateStr);
      if (ledger.autoPostedDates.length > 30) ledger.autoPostedDates = ledger.autoPostedDates.slice(-30);
    }
    pushLedgerRecord({
      type: isAutonomous ? 'auto_publish' : 'publish',
      tid,
      imageCount: cleanImages.length,
      preview: textCheck.text.slice(0, 60),
    }, nowMs);
    saveState();
    log(`[qzone] 已发布说说 tid=${tid || 'ok'} (images=${cleanImages.length}, auto=${Boolean(isAutonomous)})`);

    return { ok: true, tid, uin: creds.uin, imageCount: cleanImages.length, content: textCheck.text, ledger: getLedgerSummary(nowMs) };
  }

  const QZONE_PROXY_BASE = 'https://user.qzone.qq.com/proxy/domain';

  async function postQzoneForm(cgiPath, creds, formObj, requireAck = false) {
    const targetUrl = `${QZONE_PROXY_BASE}/${cgiPath}?g_tk=${creds.gtk}`;
    const resp = await fetchImpl(targetUrl, {
      method: 'POST',
      headers: { ...buildQzoneHeaders(creds), 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: new URLSearchParams(formObj).toString(),
      signal: AbortSignal.timeout(15_000),
    });
    const parsed = parseQzoneJsonp(await resp.text());
    const code = Number(parsed?.code ?? 0);
    const paused = code === -10001 || /验证|频繁|安全/.test(String(parsed?.message || ''));
    if (requireAck && !paused && (resp.status === 408 || resp.status >= 500
      || (resp.ok && (parsed?.code == null || !Number.isFinite(code))))) {
      throw new Error('QQ 空间未确认互动结果');
    }
    if (code === -3000) invalidateCookieCache();
    return { ok: Boolean(resp.ok && code === 0 && !(requireAck && paused)), code, parsed, paused };
  }

  async function likeFeed({ tid = '', targetUin = '', unikey = '', curkey = '' } = {}, nowMs = Date.now(), requireAck = false) {
    const cfg = normalizeQzoneConfig(getConfig());
    const ledger = ensureLedgerToday(nowMs);
    if (!cfg.enabled) return { ok: false, statusCode: 403, reason: 'disabled', error: '物理关闭拦截：QQ 空间总开关已关闭' };
    if (ledger.pausedReason) return { ok: false, statusCode: 409, paused: true, reason: 'circuit_breaker', error: `空间外发已熔断：${ledger.pausedReason}` };
    const cleanTid = String(tid || '').trim();
    if (!/^[A-Za-z0-9_-]{4,80}$/.test(cleanTid)) return { ok: false, statusCode: 400, reason: 'invalid_tid', error: '请提供合法的说说 tid' };
    if (ledger.interactions >= cfg.dailyInteractLimit) return { ok: false, statusCode: 429, reason: 'daily_limit', error: `今日空间互动已达上限 (${ledger.interactions}/${cfg.dailyInteractLimit})` };
    const creds = await resolveCredentials();
    if (!creds.ok) return { ok: false, statusCode: 400, reason: 'auth_unavailable', error: creds.error };
    const hostUin = String(targetUin || creds.uin || '').replace(/\D/g, '') || creds.uin;
    if (creds.mode === 'webhook') {
      const wh = await callWebhookGateway(creds.webhookUrl, { action: 'like', tid: cleanTid, targetUin: hostUin }, requireAck);
      if (!wh.ok) return { ok: false, statusCode: 502, reason: 'webhook_failed', error: wh.error };
    } else {
      const defaultMoodRef = `${['ht', 'tp:', '/', '/user.qzone.qq.com'].join('')}/${hostUin}/mood/${cleanTid}`;
      const validKeyUrl = (u) => (/^https?:\/\/user\.qzone\.qq\.com\//i.test(String(u || '').trim()) ? String(u).trim() : '');
      const effUnikey = validKeyUrl(unikey) || validKeyUrl(curkey) || defaultMoodRef;
      const effCurkey = validKeyUrl(curkey) || effUnikey;
      const qzRef = buildQzoneHeaders(creds).Referer.replace(/\/main$/, '');
      const r = await postQzoneForm('w.qzone.qq.com/cgi-bin/likes/internal_dolike_app', creds, {
        qzreferrer: qzRef, opuin: creds.uin, unikey: effUnikey, curkey: effCurkey,
        from: '1', appid: '311', typeid: '0', abstime: String(Math.floor(nowMs / 1000)), fid: cleanTid, active: '0', fupdate: '1',
      }, requireAck);
      if (!r.ok) {
        if (r.paused) {
          ledger.pausedReason = cleanShortText(r.parsed?.message || '空间点赞触发风控或验证码，已自动熔断暂停', 200);
          saveState();
        }
        return { ok: false, statusCode: ledger.pausedReason ? 409 : 400, paused: Boolean(ledger.pausedReason), reason: 'like_failed', error: cleanShortText(r.parsed?.message || `空间点赞失败 (code=${r.code})`, 140) };
      }
    }
    ledger.interactions += 1;
    pushLedgerRecord({ type: 'like', tid: cleanTid, targetUin: hostUin }, nowMs);
    saveState();
    return { ok: true, tid: cleanTid, targetUin: hostUin, ledger: getLedgerSummary(nowMs) };
  }

  async function listFeedComments({ tid = '', targetUin = '' } = {}, nowMs = Date.now()) {
    const cfg = normalizeQzoneConfig(getConfig());
    if (!cfg.enabled) return { ok: false, statusCode: 403, reason: 'disabled', error: '物理关闭拦截：QQ 空间总开关已关闭', comments: [] };
    const cleanTid = String(tid || '').trim();
    if (!/^[A-Za-z0-9_-]{4,80}$/.test(cleanTid)) return { ok: false, statusCode: 400, reason: 'invalid_tid', error: '请提供合法的说说 tid', comments: [] };
    const creds = await resolveCredentials();
    if (!creds.ok) return { ok: false, statusCode: 400, reason: 'auth_unavailable', error: creds.error, comments: [] };
    const hostUin = String(targetUin || creds.uin || '').replace(/\D/g, '') || creds.uin;
    if (creds.mode === 'webhook') {
      const wh = await callWebhookGateway(creds.webhookUrl, { action: 'list_comments', tid: cleanTid, targetUin: hostUin });
      if (!wh.ok) return { ok: false, statusCode: 502, reason: 'webhook_failed', error: wh.error, comments: [] };
      const rawList = Array.isArray(wh.data?.comments) ? wh.data.comments : [];
      return { ok: true, tid: cleanTid, targetUin: hostUin, comments: rawList };
    }
    const qs = new URLSearchParams({
      uin: hostUin, tid: cleanTid, t1_source: '1', ftype: '0', sort: '0', pos: '0', num: '20',
      code_version: '1', format: 'json', g_tk: String(creds.gtk),
    });
    const url = `${QZONE_PROXY_BASE}/taotao.qzone.qq.com/cgi-bin/emotion_cgi_msgdetail_v6?${qs.toString()}`;
    try {
      const resp = await fetchImpl(url, { method: 'GET', headers: buildQzoneHeaders(creds), signal: AbortSignal.timeout(12_000) });
      const text = await resp.text();
      const parsed = parseQzoneJsonp(text);
      if (!resp.ok) {
        const code = Number(parsed?.code ?? parsed?.subcode ?? 0);
        if (code === -3000) invalidateCookieCache();
        return {
          ok: false,
          statusCode: resp.status,
          reason: code === -3000 ? 'cookie_expired' : 'fetch_comments_failed',
          error: cleanShortText(parsed?.message || `读取说说评论失败 (HTTP ${resp.status})`, 140),
          comments: [],
        };
      }
      if (!parsed || typeof parsed !== 'object') {
        return {
          ok: false,
          statusCode: 502,
          reason: 'fetch_comments_failed',
          error: '读取说说评论失败：上游响应无法解析',
          comments: [],
        };
      }
      const code = Number(parsed.code ?? parsed.subcode ?? 0);
      if (code !== 0 && !Array.isArray(parsed.commentlist)) {
        if (code === -3000) invalidateCookieCache();
        return {
          ok: false,
          statusCode: 400,
          reason: code === -3000 ? 'cookie_expired' : 'fetch_comments_failed',
          error: cleanShortText(parsed.message || `读取说说评论失败 (code=${code})`, 140),
          comments: [],
        };
      }
      const rawComments = Array.isArray(parsed.commentlist) ? parsed.commentlist : [];
      const comments = [];
      for (const c of rawComments) {
        if (!c || typeof c !== 'object') continue;
        const cid = String(c.tid ?? c.commentid ?? c.id ?? '').trim();
        const uin = String(c.uin ?? '').replace(/\D/g, '');
        if (!cid || !uin) continue;
        const content = cleanShortText(stripHtmlTagsToPlain(c.content || ''), 240);
        comments.push({
          commentId: cid,
          uin,
          nickname: cleanShortText(c.name || c.nickname || uin, 40),
          content,
          replyToUin: '',
          createdAt: Number(c.create_time || c.createTime || 0) * 1000 || nowMs,
        });
        const subs = Array.isArray(c.list_3) ? c.list_3 : [];
        for (let si = 0; si < subs.length; si += 1) {
          const sub = subs[si];
          if (!sub || typeof sub !== 'object') continue;
          const subUin = String(sub.uin ?? '').replace(/\D/g, '');
          const subCid = String(sub.tid ?? sub.id ?? `${cid}_sub_${si}_${subUin}`).trim();
          const subContent = cleanShortText(stripHtmlTagsToPlain(sub.content || ''), 240);
          const replyMatch = /@\{uin:(\d+)/.exec(String(sub.content || ''));
          comments.push({
            commentId: subCid,
            parentCommentId: cid,
            uin: subUin,
            nickname: cleanShortText(sub.name || sub.nickname || subUin, 40),
            content: subContent,
            replyToUin: replyMatch ? replyMatch[1] : uin,
            createdAt: Number(sub.create_time || sub.createTime || 0) * 1000 || nowMs,
          });
        }
      }
      return { ok: true, tid: cleanTid, targetUin: hostUin, comments };
    } catch (err) {
      return { ok: false, statusCode: 502, reason: 'fetch_comments_failed', error: String(err?.message ?? err).slice(0, 140), comments: [] };
    }
  }

  async function commentFeed({ tid = '', targetUin = '', content = '', commentId = '', replyUin = '', feedContentPreview = '' } = {}, nowMs = Date.now(), requireAck = false) {
    const cfg = normalizeQzoneConfig(getConfig());
    const ledger = ensureLedgerToday(nowMs);
    if (!cfg.enabled) return { ok: false, statusCode: 403, reason: 'disabled', error: '物理关闭拦截：QQ 空间总开关已关闭' };
    if (ledger.pausedReason) return { ok: false, statusCode: 409, paused: true, reason: 'circuit_breaker', error: `空间外发已熔断：${ledger.pausedReason}` };
    const cleanTid = String(tid || '').trim();
    if (!/^[A-Za-z0-9_-]{4,80}$/.test(cleanTid)) return { ok: false, statusCode: 400, reason: 'invalid_tid', error: '请提供合法的说说 tid' };
    const textCheck = validateOutboundQzoneText(content, 240);
    if (!textCheck.ok) return { ok: false, statusCode: 400, reason: textCheck.reason || 'invalid_content', error: textCheck.error };
    if (ledger.interactions >= cfg.dailyInteractLimit) return { ok: false, statusCode: 429, reason: 'daily_limit', error: `今日空间互动已达上限 (${ledger.interactions}/${cfg.dailyInteractLimit})` };
    const creds = await resolveCredentials();
    if (!creds.ok) return { ok: false, statusCode: 400, reason: 'auth_unavailable', error: creds.error };
    const hostUin = String(targetUin || creds.uin || '').replace(/\D/g, '') || creds.uin;
    const cleanCommentId = String(commentId || '').trim().slice(0, 64);
    const cleanReplyUin = String(replyUin || '').replace(/\D/g, '');
    const isReply = Boolean(cleanCommentId);
    if (creds.mode === 'webhook') {
      const wh = await callWebhookGateway(creds.webhookUrl, {
        action: isReply ? 'reply_comment' : 'comment',
        tid: cleanTid,
        targetUin: hostUin,
        content: textCheck.text,
        ...(isReply ? { commentId: cleanCommentId, replyUin: cleanReplyUin } : {}),
      }, requireAck);
      if (!wh.ok) return { ok: false, statusCode: 502, reason: 'webhook_failed', error: wh.error };
    } else {
      const cgiPath = isReply
        ? 'taotao.qzone.qq.com/cgi-bin/emotion_cgi_re_feeds'
        : 'taotao.qzone.qq.com/cgi-bin/emotion_cgi_re_feeds';
      const formPayload = {
        topicId: `${hostUin}_${cleanTid}__1`, feedsType: '100', inCharset: 'utf-8', outCharset: 'utf-8',
        plat: 'qzone', source: 'ic', hostUin, isSignIn: '', platformid: '52', uin: creds.uin,
        format: 'json', ref: 'feeds', content: textCheck.text, richval: '', richtype: '', private: '0', paramstr: '1',
        qzreferrer: `https://user.qzone.qq.com/${creds.uin}`,
        ...(isReply ? { commentid: cleanCommentId, ...(cleanReplyUin ? { replyuin: cleanReplyUin } : {}) } : {}),
      };
      const r = await postQzoneForm(cgiPath, creds, formPayload, requireAck);
      if (!r.ok) {
        if (r.paused) {
          ledger.pausedReason = cleanShortText(r.parsed?.message || '空间评论触发风控或验证码，已自动熔断暂停', 200);
          saveState();
        }
        return { ok: false, statusCode: ledger.pausedReason ? 409 : 400, paused: Boolean(ledger.pausedReason), reason: 'comment_failed', error: cleanShortText(r.parsed?.message || `空间评论失败 (code=${r.code})`, 140) };
      }
    }
    ledger.interactions += 1;
    if (isReply) {
      markCommentReplied(cleanCommentId, cleanTid, hostUin, true, nowMs);
    } else {
      trackFeedForReplies({
        tid: cleanTid,
        hostUin,
        contentPreview: feedContentPreview,
        myComment: textCheck.text,
        isSelfFeed: hostUin === creds.uin,
      }, nowMs);
    }
    pushLedgerRecord({
      type: isReply ? 'reply_comment' : 'comment',
      tid: cleanTid,
      targetUin: hostUin,
      ...(isReply ? { commentId: cleanCommentId, replyUin: cleanReplyUin } : {}),
      preview: textCheck.text.slice(0, 50),
    }, nowMs);
    saveState();
    return {
      ok: true,
      tid: cleanTid,
      targetUin: hostUin,
      ...(isReply ? { commentId: cleanCommentId, replyUin: cleanReplyUin } : {}),
      content: textCheck.text,
      ledger: getLedgerSummary(nowMs),
    };
  }

  async function removeFeed({ tid = '', actorRole = 'owner' } = {}, nowMs = Date.now()) {
    const cfg = normalizeQzoneConfig(getConfig());
    const ledger = ensureLedgerToday(nowMs);
    if (!cfg.enabled) return { ok: false, statusCode: 403, reason: 'disabled', error: '物理关闭拦截：QQ 空间总开关已关闭' };
    const cleanTid = String(tid || '').trim();
    if (!/^[A-Za-z0-9_-]{4,80}$/.test(cleanTid)) return { ok: false, statusCode: 400, reason: 'invalid_tid', error: '请提供合法的说说 tid' };
    if (actorRole !== 'owner' && !ledger.selfPublishedTids.includes(cleanTid)) {
      return { ok: false, statusCode: 403, reason: 'not_self_published', error: '安全限制：非主人调用仅允许撤回近期由哈基米发布的说说' };
    }
    const creds = await resolveCredentials();
    if (!creds.ok) return { ok: false, statusCode: 400, reason: 'auth_unavailable', error: creds.error };
    if (creds.mode === 'webhook') {
      const wh = await callWebhookGateway(creds.webhookUrl, { action: 'delete', tid: cleanTid });
      if (!wh.ok) return { ok: false, statusCode: 502, reason: 'webhook_failed', error: wh.error };
    } else {
      const qzRef = buildQzoneHeaders(creds).Referer.replace(/\/main$/, '');
      const cgi = ['taotao.qzone.qq.com', 'cgi-bin', 'emotion_cgi_delete_v6'].join('/');
      const r = await postQzoneForm(cgi, creds, {
        hostuin: creds.uin, tid: cleanTid, t1_source: '1', code_version: '1', format: 'json', qzreferrer: qzRef,
      });
      if (!r.ok) return { ok: false, statusCode: 400, reason: 'delete_failed', error: cleanShortText(r.parsed?.message || `撤回说说失败 (code=${r.code})`, 140) };
    }
    ledger.selfPublishedTids = ledger.selfPublishedTids.filter((x) => x !== cleanTid);
    pushLedgerRecord({ type: 'delete', tid: cleanTid }, nowMs);
    saveState();
    return { ok: true, tid: cleanTid, ledger: getLedgerSummary(nowMs) };
  }

  async function getStatusSnapshot({ verifyCookie = false } = {}, nowMs = Date.now()) {
    const cfg = normalizeQzoneConfig(getConfig());
    const creds = verifyCookie
      ? await resolveCredentials({ forceRefresh: false })
      : (cachedCreds && cachedCreds.ok ? cachedCreds : null);
    return {
      config: maskQzoneConfig(cfg),
      mcpToolActive: Boolean(cfg.enabled),
      credential: creds
        ? { ready: Boolean(creds.ok), uin: creds.uin || '', mode: creds.mode || cfg.cookieMode, source: creds.source || '', hasPskey: Boolean(creds.hasPskey) }
        : { ready: Boolean(cfg.cookieMode === 'webhook' && cfg.webhookUrl), uin: String(getSelfUserId() || '').replace(/\D/g, ''), mode: cfg.cookieMode, source: 'unchecked', hasPskey: false },
      ledger: getLedgerSummary(nowMs),
    };
  }

  async function executeAction(payload = {}, nowMs = Date.now()) {
    const act = String(payload?.action || 'status').trim().toLowerCase();
    if (act === 'status') {
      const snap = await getStatusSnapshot({ verifyCookie: true }, nowMs);
      return { ok: true, ...snap };
    }
    if (act === 'list_feeds' || act === 'feeds') return listFeeds(payload, nowMs);
    if (act === 'list_friend_feeds' || act === 'friend_feeds') return listFriendFeeds(payload, nowMs);
    if (act === 'publish' || act === 'post') return publishEmotion(payload, nowMs);
    if (act === 'like') return likeFeed(payload, nowMs);
    if (act === 'comment' || act === 'reply_comment') return commentFeed(payload, nowMs);
    if (act === 'list_comments') return listFeedComments(payload, nowMs);
    if (act === 'delete' || act === 'remove') return removeFeed(payload, nowMs);
    return { ok: false, statusCode: 400, reason: 'unknown_action', error: `不支持的 qq_qzone action: ${act}` };
  }

  return {
    resolveCredentials,
    browseHistory,
    invalidateCookieCache,
    getLedgerSummary,
    clearLedgerPause,
    getStatusSnapshot,
    hasSeenFeed,
    hasFeedInteraction,
    hasUnconfirmedBrowse,
    hasBrowseReply,
    markFeedSeen,
    trackFeedForReplies,
    getTrackedFeeds,
    hasRepliedComment,
    markCommentReplied,
    validateOutboundQzoneText,
    listFeeds,
    listFriendFeeds,
    listFeedComments,
    publishEmotion,
    likeFeed: guardBrowseSend('like', likeFeed),
    commentFeed: guardBrowseSend('comment', commentFeed),
    deleteFeed: removeFeed,
    executeAction,
  };
}
