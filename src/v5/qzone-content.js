import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SENSITIVE_RE } from '../sensitive.js';
import { safeQzoneImageUrl } from '../qzone-browse-history.js';
import { evaluateReplyGuard } from './reply-output-guard.js';
import { getBeijingDateParts } from '../douyin-watch.js';
export function isRecord(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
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
export function cleanShortText(val, max = 200) {
    return String(val ?? '')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ')
        .trim()
        .slice(0, max);
}
export function normalizeQzoneUinList(raw) {
    const parts = Array.isArray(raw) ? raw : String(raw ?? '').split(/[\s,，;；|\n\r]+/);
    const out = [];
    for (const item of parts) {
        const uin = String(item ?? '')
            .trim()
            .replace(/^[oO]0*/, '');
        if (/^[1-9]\d{4,12}$/.test(uin) && !out.includes(uin)) {
            out.push(uin);
            if (out.length >= 500)
                break;
        }
    }
    return out;
}
export function normalizeQzoneActiveHours(raw, fallback = '09:00-23:00') {
    const s = String(raw ?? '').trim();
    const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(s);
    if (!m)
        return fallback;
    const h1 = Number(m[1]);
    const m1 = Number(m[2]);
    const h2 = Number(m[3]);
    const m2 = Number(m[4]);
    if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59)
        return fallback;
    return `${String(h1).padStart(2, '0')}:${String(m1).padStart(2, '0')}-${String(h2).padStart(2, '0')}:${String(m2).padStart(2, '0')}`;
}
export function isWithinQzoneActiveHours(windowStr = '09:00-23:00', nowMs = Date.now()) {
    const norm = normalizeQzoneActiveHours(windowStr, '');
    if (!norm)
        return true;
    const [startPart, endPart] = norm.split('-');
    const [sh, sm] = startPart.split(':').map(Number);
    const [eh, em] = endPart.split(':').map(Number);
    const startMin = sh * 60 + sm;
    const endMin = eh * 60 + em;
    if (startMin === endMin)
        return true;
    const parts = getBeijingDateParts(nowMs);
    const curMin = (Number(parts.hour) || 0) * 60 +
        (Number(parts.minute ?? new Date(nowMs + 8 * 3600_000).getUTCMinutes()) || 0);
    return startMin < endMin ? curMin >= startMin && curMin < endMin : curMin >= startMin || curMin < endMin;
}
export function isQzoneFriendAllowed(uin, cfg = DEFAULT_QZONE_CONFIG, selfUin = '') {
    const cleanUin = String(uin ?? '').replace(/\D/g, '');
    if (!/^[1-9]\d{4,12}$/.test(cleanUin))
        return false;
    const cleanSelf = String(selfUin ?? '').replace(/\D/g, '');
    if (cleanSelf && cleanUin === cleanSelf)
        return false;
    const mode = String(cfg?.friendFilterMode || 'all').toLowerCase();
    if (mode === 'whitelist') {
        const wl = Array.isArray(cfg?.friendWhitelist)
            ? cfg.friendWhitelist
            : normalizeQzoneUinList(cfg?.friendWhitelist);
        return wl.includes(cleanUin);
    }
    if (mode === 'blacklist') {
        const bl = Array.isArray(cfg?.friendBlacklist)
            ? cfg.friendBlacklist
            : normalizeQzoneUinList(cfg?.friendBlacklist);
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
export function stripHtmlTagsToPlain(html = '') {
    return cleanShortText(decodeHtmlEntities(String(html || '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<[^>]+>/g, ' ')), 360);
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
            }
            else if (next === 'u' && src[i + 2] === '{') {
                const closeBrace = src.indexOf('}', i + 3);
                const hex = closeBrace > i + 3 ? src.slice(i + 3, closeBrace) : '';
                if (/^[0-9a-fA-F]{1,6}$/.test(hex)) {
                    out += String.fromCodePoint(parseInt(hex, 16));
                    i = closeBrace + 1;
                }
                else {
                    out += 'u';
                    i += 2;
                }
            }
            else if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(src.slice(i + 2, i + 6))) {
                out += String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16));
                i += 6;
            }
            else if (next === 'n') {
                out += '\n';
                i += 2;
            }
            else if (next === 'r') {
                out += '\r';
                i += 2;
            }
            else if (next === 't') {
                out += '\t';
                i += 2;
            }
            else if (next === 'b') {
                out += '\b';
                i += 2;
            }
            else if (next === 'f') {
                out += '\f';
                i += 2;
            }
            else if (next === '0') {
                out += '\0';
                i += 2;
            }
            else {
                out += next ?? '';
                i += 2;
            }
        }
        else if (ch === quote) {
            return { value: out, end: i + 1 };
        }
        else {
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
        if (ch === "'" || ch === '"') {
            i = readJsQuotedLiteral(src, i).end;
            continue;
        }
        if (ch === '{' || ch === '[')
            depth += 1;
        else if (ch === '}' || ch === ']') {
            depth -= 1;
            if (depth <= 0 && ch === closeCh)
                return i + 1;
        }
        i += 1;
    }
    return i;
}
function parseFeeds3JsObject(src, openBraceIdx) {
    const item = {};
    let i = openBraceIdx + 1;
    const skipWsAndCommas = () => {
        while (i < src.length && /[\s,]/.test(src[i]))
            i += 1;
    };
    while (i < src.length) {
        skipWsAndCommas();
        if (i >= src.length || src[i] === '}') {
            i += 1;
            break;
        }
        let key = '';
        if (src[i] === "'" || src[i] === '"') {
            const kLit = readJsQuotedLiteral(src, i);
            key = kLit.value;
            i = kLit.end;
        }
        else {
            const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i));
            if (!m) {
                i += 1;
                continue;
            }
            key = m[0];
            i += m[0].length;
        }
        while (i < src.length && /\s/.test(src[i]))
            i += 1;
        if (src[i] !== ':')
            continue;
        i += 1;
        while (i < src.length && /\s/.test(src[i]))
            i += 1;
        if (i >= src.length)
            break;
        const vCh = src[i];
        if (vCh === "'" || vCh === '"') {
            const vLit = readJsQuotedLiteral(src, i);
            item[key] = vLit.value;
            i = vLit.end;
        }
        else if (vCh === '{' || vCh === '[') {
            i = skipBalancedJsComposite(src, i);
        }
        else {
            const start = i;
            while (i < src.length && src[i] !== ',' && src[i] !== '}')
                i += 1;
            const rawPrim = src.slice(start, i).trim();
            if (rawPrim === 'true')
                item[key] = true;
            else if (rawPrim === 'false')
                item[key] = false;
            else if (rawPrim === 'null' || rawPrim === 'undefined')
                item[key] = '';
            else
                item[key] = rawPrim;
        }
    }
    return { item, end: i };
}
export function extractFeeds3JsItems(rawText = '') {
    const src = String(rawText || '');
    if (!src)
        return [];
    const arrRe = /(?:^|[{,\s])["']?(?:data|feeds|msglist)["']?\s*:\s*\[/g;
    let match;
    while ((match = arrRe.exec(src)) !== null) {
        const openBracket = match.index + match[0].length - 1;
        const items = [];
        let i = openBracket + 1;
        while (i < src.length) {
            while (i < src.length && /[\s,]/.test(src[i]))
                i += 1;
            if (i >= src.length || src[i] === ']')
                break;
            if (src[i] === '{') {
                const parsedObj = parseFeeds3JsObject(src, i);
                if (parsedObj.item && Object.keys(parsedObj.item).length > 0)
                    items.push(parsedObj.item);
                i = Math.max(i + 1, parsedObj.end);
            }
            else if (src[i] === "'" || src[i] === '"') {
                i = readJsQuotedLiteral(src, i).end;
            }
            else if (src[i] === '[') {
                i = skipBalancedJsComposite(src, i);
            }
            else {
                while (i < src.length && src[i] !== ',' && src[i] !== ']')
                    i += 1;
            }
        }
        if (items.length > 0)
            return items;
    }
    return [];
}
const staticImage = /qlogo\d*\.(?:store\.qq\.com|cn)|pgdt\.gtimg\.cn|gdtimg\.com|qzonestyle\.gtimg\.cn\/(?:qzone(?:_v\d+)?|ac|aoi|v6|qz-act)\//i;
function isRealQzoneFeedImageUrl(urlStr = '') {
    return /^https?:\/\//i.test(urlStr.trim()) && !staticImage.test(urlStr);
}
function pictureVariants(pic) {
    const variants = typeof pic === 'string' ? [pic] : [pic?.url2, pic?.url3, pic?.smallurl, pic?.url];
    const urls = variants.filter((url) => typeof url === 'string' && !!url.trim());
    // Keep metadata-only pictures. Reject an asset only if all resolutions are placeholders.
    return urls.length && urls.every(url => staticImage.test(url)) ? null : urls;
}
export function feedImages(raw, htmlChunk = '') {
    const pictures = Array.isArray(raw.pics) && raw.pics.length ? raw.pics : Array.isArray(raw.pic) ? raw.pic : [];
    const urls = new Set();
    function add(value) {
        if (urls.size >= 9 || typeof value !== 'string' || !isRealQzoneFeedImageUrl(value))
            return false;
        const url = safeQzoneImageUrl(decodeHtmlEntities(value));
        if (url)
            urls.add(url);
        return Boolean(url);
    }
    let pictureCount = 0;
    for (const pic of pictures) {
        const candidates = pictureVariants(pic);
        if (!candidates)
            continue;
        pictureCount++;
        if (urls.size < 9)
            candidates.some(add);
    }
    const useHtml = !urls.size;
    const inHtml = new Set();
    for (const m of htmlChunk.matchAll(/<img\b[^>]*>/gi)) {
        const tag = m[0];
        if (/\bclass=["'][^"']*\b(?:avatar|user-avatar|qzone-emoticon|ui-icon)\b/i.test(tag))
            continue;
        const candidate = /\b(?:data-src|orgsrc|delay-src)=["'](https?:\/\/[^"']+)["']/i.exec(tag)?.[1] ||
            /\bsrc=["'](https?:\/\/[^"']+)["']/i.exec(tag)?.[1] ||
            '';
        if (candidate && isRealQzoneFeedImageUrl(candidate)) {
            inHtml.add(candidate);
            if (useHtml)
                add(candidate);
        }
    }
    return { imageCount: pictureCount || inHtml.size, imageUrls: [...urls] };
}
function parseFeedCommentsPreview(raw, htmlChunk) {
    const list = [];
    const seen = new Set();
    const pushComment = (nick, text) => {
        const cleanText = cleanShortText(decodeHtmlEntities(String(text || '').replace(/<[^>]+>/g, ' ')), 72);
        if (!cleanText) return;
        const cleanNick = cleanShortText(decodeHtmlEntities(String(nick || '').replace(/<[^>]+>/g, ' ')), 24) || '好友';
        const key = `${cleanNick}:${cleanText}`;
        if (seen.has(key)) return;
        seen.add(key);
        list.push({ nickname: cleanNick, content: cleanText });
    };
    const arr = Array.isArray(raw?.comments) ? raw.comments : Array.isArray(raw?.commentlist) ? raw.commentlist : [];
    for (const c of arr) {
        if (list.length >= 5) break;
        if (c && typeof c === 'object') pushComment(c.nickname || c.name || c.uin, c.content || c.text);
    }
    if (!list.length && htmlChunk) {
        const itemRe = /<li\b[^>]*class=["'][^"']*\bcomments-item\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;
        let m;
        while ((m = itemRe.exec(htmlChunk)) !== null && list.length < 5) {
            const block = m[1] || '';
            const nick = /class=["'][^"']*\bnickname\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i.exec(block)?.[1] ||
                /data-nick=["']([^"']+)["']/i.exec(block)?.[1] || '';
            const contentMatch = /class=["'][^"']*\bcomments-content\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(block);
            let body = contentMatch ? contentMatch[1] : block;
            if (nick) body = body.replace(new RegExp(nick.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*[:：]?', 'i'), '');
            pushComment(nick, body);
        }
    }
    return list;
}
export function parseQzoneFriendFeedsPayload(rawOrParsed, selfUin = '') {
    const parsed = typeof rawOrParsed === 'string'
        ? parseQzoneJsonp(rawOrParsed)
        : isRecord(rawOrParsed)
            ? rawOrParsed
            : null;
    const cleanSelf = String(selfUin || '').replace(/\D/g, '');
    const out = [];
    const seen = new Set();
    const validQzoneKeyUrl = (value) => {
        const url = String(value || '').trim();
        return /^https?:\/\/user\.qzone\.qq\.com\//i.test(url) ? url : '';
    };
    const pushItem = (raw) => {
        if (!raw || typeof raw !== 'object')
            return;
        const htmlChunk = typeof raw.html === 'string' ? raw.html : '';
        const appid = String(raw.appid ?? /\bdata-appid=["']?(\d+)/i.exec(htmlChunk)?.[1] ?? '').trim();
        if (appid && appid !== '311')
            return;
        const uin = String(raw.uin ||
            raw.opuin ||
            raw.friend_uin ||
            (/(?:data-uin|opuin)=["']?(\d{5,13})/i.exec(htmlChunk)?.[1] ?? '')).replace(/\D/g, '');
        const rawTid = String(raw.tid ||
            raw.key ||
            raw.cellid ||
            raw.curlikekey ||
            (/(?:data-tid|data-fkey|data-key)=["']?([A-Za-z0-9_-]{4,80})/i.exec(htmlChunk)?.[1] ?? '')).trim();
        const tid = rawTid.includes('/mood/')
            ? rawTid
                .split('/mood/')
                .pop()
                .split(/[/?&#]/)[0]
            : rawTid;
        if (!/^[1-9]\d{4,12}$/.test(uin) || !/^[A-Za-z0-9_-]{4,80}$/.test(tid))
            return;
        if (cleanSelf && uin === cleanSelf)
            return;
        const dedupKey = `${uin}:${tid}`;
        if (seen.has(dedupKey))
            return;
        const nickname = cleanShortText(raw.nickname ||
            raw.nick ||
            raw.name ||
            (/(?:data-nick=["']([^"']+)["']|class=["'][^"']*\bf-nick\b[^"']*["'][^>]*>([\s\S]*?)<\/)/i
                .exec(htmlChunk)
                ?.slice(1)
                .find(Boolean)
                ?.replace(/<[^>]+>/g, ' ') ??
                ''), 40);
        let content = cleanShortText(raw.content || raw.summary || raw.con || '', 360);
        if (!content && htmlChunk) {
            const infoMatch = /<div\b[^>]*class=["'][^"']*\bf-info\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(htmlChunk) ||
                /<div\b[^>]*class=["'][^"']*\btxt-box-title\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(htmlChunk);
            content = infoMatch ? stripHtmlTagsToPlain(infoMatch[1]) : '';
        }
        const { imageCount, imageUrls } = feedImages(raw, htmlChunk);
        const comments = parseFeedCommentsPreview(raw, htmlChunk);
        const createdTime = Number(raw.createdTime ?? raw.created_time ?? raw.abstime ?? 0) || 0;
        const createTimeText = cleanShortText(raw.createTimeText || raw.createTime || raw.feedstime || '', 32);
        if (!content && imageCount === 0)
            return;
        const parseLikeDetails = () => {
            const likeTag = /<a\b[^>]*class=["'][^"']*\bqz_like_btn_v3\b[^"']*["'][^>]*>/i.exec(htmlChunk)?.[0] || '';
            const isLikeAttr = /\bdata-islike=["']?([01])\b/i.exec(likeTag)?.[1] ?? '';
            const alreadyLiked = raw.alreadyLiked === true || Number(raw.isliked) === 1 || isLikeAttr === '1';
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
                ...(comments.length ? { comments } : {}),
                alreadyLiked,
                ...(unikey ? { unikey } : {}),
                ...(curkey ? { curkey } : {}),
            });
        };
        parseLikeDetails();
    };
    let candidates = Array.isArray(parsed?.data?.data)
        ? parsed.data.data
        : Array.isArray(parsed?.data?.feeds)
            ? parsed.data.feeds
            : Array.isArray(parsed?.data)
                ? parsed.data
                : Array.isArray(parsed?.feeds)
                    ? parsed.feeds
                    : Array.isArray(parsed?.msglist)
                        ? parsed.msglist
                        : [];
    if (candidates.length === 0 &&
        typeof rawOrParsed === 'string' &&
        /(?:data|feeds|msglist)["']?\s*:\s*\[/.test(rawOrParsed)) {
        candidates = extractFeeds3JsItems(rawOrParsed);
    }
    for (const item of candidates)
        pushItem(item);
    const rawHtml = typeof rawOrParsed === 'string'
        ? rawOrParsed
        : typeof parsed?.data?.html === 'string'
            ? parsed.data.html
            : typeof parsed?.html === 'string'
                ? parsed.html
                : '';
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
export function parseQzoneJsonp(rawBody = '') {
    const trimmed = String(rawBody ?? '').trim();
    if (!trimmed)
        return null;
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
            return JSON.parse(trimmed);
        }
        catch (cause) {
            fallbackChannel.publish('qzone-client:lookup:parseQzoneJsonp.parse', cause);
        }
    }
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
        try {
            return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
        }
        catch (cause) {
            fallbackChannel.publish('qzone-client:lookup:parseQzoneJsonp.parse', cause);
        }
    }
    return null;
}
function isWithinDir(baseDir, targetPath) {
    if (!baseDir || !targetPath)
        return false;
    const rel = path.relative(baseDir, targetPath);
    return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}
export function isAllowedQzoneImagePath(rawPath, { rootDir = '', codeRoot = '' } = {}) {
    if (typeof rawPath !== 'string')
        return false;
    const trimmed = rawPath.trim();
    if (!trimmed || trimmed.includes('\0'))
        return false;
    const resolved = path.resolve(trimmed);
    if (!ALLOWED_IMAGE_EXT_RE.test(resolved))
        return false;
    const allowedRoots = [];
    const pushRoot = (p) => {
        if (!p)
            return;
        const abs = path.resolve(p);
        allowedRoots.push(abs);
        try {
            allowedRoots.push(fs.realpathSync(abs));
        }
        catch (cause) {
            if (cause?.code === 'ENOENT')
                return;
            fallbackChannel.publish('qzone-client:lookup:pushRoot.realpathSync', cause);
        }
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
    const checkCandidate = (cand) => ALLOWED_IMAGE_EXT_RE.test(cand) && uniqueRoots.some((base) => isWithinDir(base, cand));
    if (!checkCandidate(resolved))
        return false;
    try {
        const st = fs.statSync(resolved);
        if (!st.isFile() || st.size <= 0 || st.size > MAX_QZONE_IMAGE_BYTES)
            return false;
        const real = fs.realpathSync(resolved);
        return checkCandidate(real);
    }
    catch {
        return false;
    }
}
export function filterPublicSafeMemoriesForQzone(facts = [], { hasKnownTokenFragment = null } = {}) {
    if (!Array.isArray(facts) || facts.length === 0)
        return [];
    const safe = [];
    for (const item of facts) {
        if (!item || typeof item !== 'object')
            continue;
        if (item.no_inject || item.noInject)
            continue;
        const vis = String(item.visibility || '')
            .trim()
            .toLowerCase();
        if (vis === 'owner' || vis === 'private' || vis === 'dm')
            continue;
        const scope = String(item.scope || '')
            .trim()
            .toLowerCase();
        if (scope.includes('private:') ||
            scope.startsWith('dm') ||
            scope.startsWith('bili-dm:') ||
            scope.includes('owner')) {
            continue;
        }
        const source = String(item.source || '')
            .trim()
            .toLowerCase();
        if (source.includes('dm') || source.includes('private') || source.includes('owner'))
            continue;
        const content = cleanShortText(item.content || item.summary || '', 160);
        if (!content)
            continue;
        const guard = evaluateReplyGuard(content, { shouldAudit: true, hasKnownTokenFragment });
        if (!guard.allowed || SENSITIVE_RE.test(content))
            continue;
        safe.push({ category: cleanShortText(item.category || '日常', 16), content });
    }
    return safe;
}
