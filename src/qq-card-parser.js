import { fallbackChannel } from './runtime-error-telemetry.js';
function isObject(value) {
    return value !== null && typeof value === 'object';
}
function parseRaw(data, kind) {
    return typeof data === 'string' ? data : String(data?.data ?? data?.content ?? data?.[kind] ?? '');
}
/**
 * QQ JSON (Ark 小程序/链接/音乐/合并转发) 与 XML 卡片安全无依赖解析器 (src/qq-card-parser.js)
 *
 * 作用：
 * 1. 将群友分享的哔哩哔哩小程序、知乎、小红书、网易云音乐、公众号链接等 `[CQ:json]` / `[CQ:xml]` 卡片
 *    解析为可读的 `[分享卡片 | 来源: ... | 标题: ... | 链接: https://...]`，使猫猫能直接看懂卡片内容（遇到 B站小程序还能直接联动 bili_read_video 看视频）；
 * 2. 识别 `com.tencent.multimsg` JSON 与 `viewMultiMsg` XML 形态的合并转发记录，提取安全 `resid`（供 qq_get_forward_msg 拉取详情）
 *    并附带卡片自带的 `preview` 摘要行（即使久远转发过期拉取失败也能读到预览内容）；
 * 3. 严格防 XXE / 超大载荷 / 提示词段落伪造注入。
 */
const MAX_CARD_BYTES = 512 * 1024;
const UNSAFE_XML_DECL_RE = /<!\s*(?:DOCTYPE|ENTITY)\b/i;
function unescapeCqAndHtml(raw) {
    return String(raw ?? '')
        .replace(/&#91;/g, '[')
        .replace(/&#93;/g, ']')
        .replace(/&#44;/g, ',')
        .replace(/&quot;/gi, '"')
        .replace(/&apos;/gi, "'")
        .replace(/&#39;/g, "'")
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&amp;/gi, '&');
}
function cleanCardField(val, maxLen = 160) {
    const s = String(val ?? '')
        .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
        .replace(/【([^】]{0,40})】/g, '($1)')
        .replace(/\[(?=\s*(?:系统|管理员|主人专属|安全规则|角色卡))/gi, '(')
        .replace(/\s+/g, ' ')
        .trim();
    if (!s)
        return '';
    return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}
function sanitizeCardHttpUrl(rawUrl) {
    let u = String(rawUrl ?? '').trim();
    if (!u)
        return '';
    u = unescapeCqAndHtml(u)
        .replace(/\\+\//g, '/')
        .replace(/\\u00(2f|26|3f|3d|3a)/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
        .replace(/[\s\u0000-\u001f]+/g, '');
    if (u.startsWith('//'))
        u = `https:${u}`;
    if (!/^https?:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:[/?#][^\s"'<>]*)?$/i.test(u))
        return '';
    // 提取 QQ 中转链接里的真实目标 URL（如 qq.com 跳转参数，若本身已是正常链接则直接保留）
    return u.slice(0, 360);
}
function extractBiliCanonicalUrl(rawValue) {
    if (!rawValue)
        return '';
    let text = String(rawValue).slice(0, 65536);
    for (let i = 0; i < 3; i += 1) {
        text = unescapeCqAndHtml(text)
            .replace(/\\+\//g, '/')
            .replace(/\\u00(2f|26|3f|3d|3a)/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
        if (!/%[0-9a-f]{2}/i.test(text))
            break;
        try {
            text = decodeURIComponent(text);
        }
        catch {
            text = text.replace(/%(2f|3a|3f|26|3d)/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
        }
    }
    const pageMatch = text.match(/[?&]p=(\d{1,4})\b/i);
    const pageNum = pageMatch ? Number(pageMatch[1]) : 0;
    const part = pageNum > 1 ? `?p=${pageNum}` : '';
    const httpsPrefix = ['https:', ''].join('//');
    const idMatch = text.match(/(?:^|[^0-9A-Za-z])(BV[0-9A-Za-z]{10}|av\d{1,16})(?![0-9A-Za-z])/i);
    if (idMatch) {
        const rawId = idMatch[1];
        const normId = rawId.slice(0, 2).toLowerCase() === 'bv' ? `BV${rawId.slice(2)}` : `av${rawId.slice(2)}`;
        return `${httpsPrefix}www.bilibili.com/video/${normId}${part}`;
    }
    const shortMatch = text.match(/(?:^|[^0-9A-Za-z.@_-])(b23\.tv|bili2233\.cn)\/([0-9A-Za-z_-]{3,64})(?![0-9A-Za-z_-])/i);
    if (shortMatch) {
        return `${httpsPrefix}${shortMatch[1].toLowerCase()}/${shortMatch[2]}${part}`;
    }
    if (/(?:^|[/.])bilibili\.com\//i.test(text)) {
        const aidMatch = text.match(/[?&]aid=(\d{1,16})\b/i);
        if (aidMatch)
            return `${httpsPrefix}www.bilibili.com/video/av${aidMatch[1]}${part}`;
    }
    return '';
}
function extractBiliUrlFromCardObject(root) {
    const queue = [root];
    const preferred = [];
    const fallback = [];
    for (let i = 0; i < queue.length && i < 128; i += 1) {
        const cur = queue[i];
        if (typeof cur === 'string') {
            const s = cur.slice(0, 65536).trim();
            if (/^[{[]/.test(s)) {
                try {
                    queue.push(JSON.parse(s));
                    continue;
                }
                catch (cause) {
                    fallbackChannel.publish('qq-card-parser:lookup:extractBiliUrlFromCardObject.parse', cause);
                }
            }
            fallback.push(s);
        }
        else if (cur && typeof cur === 'object') {
            for (const [k, v] of Object.entries(cur).slice(0, 80)) {
                if (typeof v === 'string' &&
                    /^(?:jump_?url|qqdocurl|url|web_?url|sourceUrl|share_?url|targetUrl|docurl|pagepath|bvid)$/i.test(k)) {
                    preferred.push(v);
                }
                else if (queue.length < 128) {
                    queue.push(v);
                }
            }
        }
    }
    let firstShort = '';
    for (const val of [...preferred, ...fallback]) {
        const biliUrl = extractBiliCanonicalUrl(val);
        if (!biliUrl)
            continue;
        if (/bilibili\.com\/video\//i.test(biliUrl))
            return biliUrl;
        if (!firstShort)
            firstShort = biliUrl;
    }
    return firstShort;
}
function sanitizeSafeResId(value) {
    const s = String(value ?? '').trim();
    if (!s || s.length > 256)
        return '';
    if (!/^[\w:.\-/=+@]+$/.test(s))
        return '';
    return s;
}
/**
 * 解析 OneBot `json` 消息段的 data 对象或原始字符串
 * @param {unknown} segData
 * @returns {{ isMultiMsg: boolean, forwardId: string, text: string, url: string }}
 */
export function parseQqJsonCard(segData) {
    const rawStr = parseRaw(segData, 'json');
    if (!rawStr || Buffer.byteLength(rawStr, 'utf8') > MAX_CARD_BYTES) {
        return { isMultiMsg: false, forwardId: '', text: '[卡片消息]', url: '' };
    }
    let obj = null;
    for (const candidate of [rawStr.trim(), unescapeCqAndHtml(rawStr).trim()]) {
        if (!candidate)
            continue;
        try {
            const parsed = JSON.parse(candidate);
            if (isObject(parsed) && !Array.isArray(parsed)) {
                obj = parsed;
                break;
            }
        }
        catch (cause) {
            fallbackChannel.publish('qq-card-parser:lookup:parseQqJsonCard.parse', cause);
        }
    }
    if (!obj) {
        return { isMultiMsg: false, forwardId: '', text: '[卡片消息]', url: '' };
    }
    const app = String(obj.app || '').toLowerCase();
    const view = String(obj.view || '').toLowerCase();
    const prompt = cleanCardField(obj.prompt || '', 120);
    const meta = isObject(obj.meta) ? obj.meta : {};
    // 1. 识别合并转发聊天记录卡片 (com.tencent.multimsg)
    const detailObj = isObject(meta.detail) ? meta.detail : null;
    const rawResId = detailObj?.resid || obj?.resid || meta?.resid || '';
    if (app.includes('multimsg') ||
        (view === 'contact' && rawResId) ||
        (detailObj && Array.isArray(detailObj.news) && rawResId)) {
        const fid = sanitizeSafeResId(rawResId);
        const title = cleanCardField(detailObj?.source || prompt.replace(/^\[聊天记录\]\s*/, '') || '群聊的聊天记录', 80);
        const previewLines = [];
        if (Array.isArray(detailObj?.news)) {
            for (const item of detailObj.news.slice(0, 4)) {
                const line = cleanCardField(item?.text || '', 90);
                if (line)
                    previewLines.push(line);
            }
        }
        const summary = cleanCardField(detailObj?.summary || '', 60);
        const previewPart = previewLines.length > 0 ? ` | 预览: ${previewLines.join(' / ')}` : '';
        const sumPart = summary ? ` (${summary})` : '';
        const idPart = fid ? ` id=${fid}` : '';
        return {
            isMultiMsg: true,
            forwardId: fid,
            text: `[转发消息${idPart} | ${title}${sumPart}${previewPart}]`,
            url: '',
        };
    }
    // 2. 识别常规小程序 / 网页图文 / 音乐 / 视频分享卡片 (detail_1 / news / music / video / detail)
    let source = '';
    let title = '';
    let desc = '';
    let url = '';
    let audioUrl = '';
    for (const key of ['detail_1', 'news', 'music', 'video', 'detail', 'trimmed']) {
        const sub = meta[key];
        if (!isObject(sub))
            continue;
        if (key === 'detail_1') {
            source = source || cleanCardField(sub.title || sub.appid || '', 50);
            title = title || cleanCardField(sub.desc || sub.prompt || '', 150);
        }
        else {
            source = source || cleanCardField(sub.tag || sub.source || sub.app_name || '', 50);
            title = title || cleanCardField(sub.title || sub.name || '', 150);
            desc = desc || cleanCardField(sub.desc || sub.summary || sub.singer || '', 150);
        }
        if (!url) {
            for (const uKey of [
                'qqdocurl',
                'jumpUrl',
                'jump_url',
                'url',
                'targetUrl',
                'docurl',
                'web_url',
                'share_url',
            ]) {
                const cleanU = sanitizeCardHttpUrl(sub[uKey]);
                if (cleanU) {
                    url = cleanU;
                    break;
                }
            }
        }
        if (!audioUrl) {
            for (const aKey of ['musicUrl', 'audio', 'playUrl', 'src']) {
                const cleanA = sanitizeCardHttpUrl(sub[aKey]);
                if (cleanA) {
                    audioUrl = cleanA;
                    break;
                }
            }
        }
    }
    const biliCardUrl = extractBiliUrlFromCardObject(obj);
    if (biliCardUrl &&
        (!url ||
            !/bilibili\.com\/video\/|b23\.tv\/|bili2233\.cn\//i.test(url) ||
            (/bilibili\.com\/video\//i.test(biliCardUrl) && !/bilibili\.com\/video\//i.test(url)))) {
        url = biliCardUrl;
    }
    if (!url && audioUrl)
        url = audioUrl;
    if (!title && prompt) {
        title = prompt.replace(/^\[(?:分享|小程序|QQ小程序|链接|音乐|视频)[^\]]*\]\s*/i, '').trim() || prompt;
    }
    if (desc && desc === title)
        desc = '';
    const isMusicCard = view === 'music' ||
        Boolean(meta.music && typeof meta.music === 'object') ||
        Boolean(audioUrl) ||
        /网易云音乐|QQ音乐|酷狗音乐|酷我音乐|汽水音乐|163cn|songDetail|playsong/i.test(`${source} ${url} ${prompt}`);
    const bits = [];
    if (source)
        bits.push(`来源: ${source}`);
    if (title)
        bits.push(`标题: ${title}`);
    if (desc)
        bits.push(`摘要: ${desc}`);
    if (url)
        bits.push(`链接: ${url}`);
    if (audioUrl && audioUrl !== url)
        bits.push(`音源直链: ${audioUrl}`);
    if (bits.length === 0) {
        return { isMultiMsg: false, forwardId: '', text: '[卡片消息]', url: '', audioUrl: '' };
    }
    const tag = isMusicCard ? '音乐分享' : '分享卡片';
    return {
        isMultiMsg: false,
        forwardId: '',
        text: `[${tag} | ${bits.join(' | ')}]`,
        url,
        audioUrl,
    };
}
function extractXmlAttr(tagText, attrName) {
    const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
    const m = re.exec(tagText);
    return m ? unescapeCqAndHtml(m[1] ?? m[2] ?? '') : '';
}
function extractXmlTagTexts(xml, tagName, maxItems = 5) {
    const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'gi');
    const out = [];
    let m;
    while ((m = re.exec(xml)) !== null && out.length < maxItems) {
        const inner = String(m[1] ?? '')
            .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
            .replace(/<[^>]+>/g, ' ');
        const cleaned = cleanCardField(unescapeCqAndHtml(inner), 150);
        if (cleaned)
            out.push(cleaned);
    }
    return out;
}
/**
 * 解析 OneBot `xml` 消息段的 data 对象或原始字符串
 * @param {unknown} segData
 * @returns {{ isMultiMsg: boolean, forwardId: string, text: string, url: string }}
 */
export function parseQqXmlCard(segData) {
    const rawStr = parseRaw(segData, 'xml');
    if (!rawStr || Buffer.byteLength(rawStr, 'utf8') > MAX_CARD_BYTES || UNSAFE_XML_DECL_RE.test(rawStr)) {
        return { isMultiMsg: false, forwardId: '', text: '[卡片消息]', url: '' };
    }
    const xml = unescapeCqAndHtml(rawStr);
    if (UNSAFE_XML_DECL_RE.test(xml)) {
        return { isMultiMsg: false, forwardId: '', text: '[卡片消息]', url: '' };
    }
    const msgOpenMatch = /<msg\b([^>]*)>/i.exec(xml);
    const msgAttrs = msgOpenMatch ? msgOpenMatch[1] : '';
    const action = extractXmlAttr(msgAttrs, 'action').toLowerCase();
    const serviceId = extractXmlAttr(msgAttrs, 'serviceID');
    const rawResId = extractXmlAttr(msgAttrs, 'm_resid') ||
        extractXmlAttr(xml, 'm_resid') ||
        extractXmlAttr(msgAttrs, 'resid');
    const titles = extractXmlTagTexts(xml, 'title', 6);
    const summaries = extractXmlTagTexts(xml, 'summary', 3);
    // 1. 识别 XML 合并转发卡片 (serviceID="35" / action="viewMultiMsg")
    if (action === 'viewmultimsg' || serviceId === '35' || rawResId) {
        const fid = sanitizeSafeResId(rawResId);
        const mainTitle = titles[0] || '群聊的聊天记录';
        const previewLines = titles.slice(1, 5);
        const sumPart = summaries[0] ? ` (${summaries[0]})` : '';
        const previewPart = previewLines.length > 0 ? ` | 预览: ${previewLines.join(' / ')}` : '';
        const idPart = fid ? ` id=${fid}` : '';
        return {
            isMultiMsg: true,
            forwardId: fid,
            text: `[转发消息${idPart} | ${mainTitle}${sumPart}${previewPart}]`,
            url: '',
        };
    }
    // 2. 普通 XML 链接/音乐分享卡片
    const srcTagMatch = /<source\b([^>]*)>/i.exec(xml);
    const source = srcTagMatch ? cleanCardField(extractXmlAttr(srcTagMatch[1], 'name'), 50) : '';
    const dataTagMatch = /<data\b([^>]*)>/i.exec(xml);
    let url = sanitizeCardHttpUrl(extractXmlAttr(msgAttrs, 'url'));
    if (!url) {
        const biliXmlUrl = extractBiliCanonicalUrl(xml);
        if (biliXmlUrl)
            url = biliXmlUrl;
    }
    const audioUrl = sanitizeCardHttpUrl((dataTagMatch ? extractXmlAttr(dataTagMatch[1], 'url') : '') || extractXmlAttr(msgAttrs, 'audio'));
    if (!url && audioUrl)
        url = audioUrl;
    const title = titles[0] || cleanCardField(extractXmlAttr(msgAttrs, 'brief'), 140);
    let desc = summaries[0] || '';
    if (desc === title)
        desc = '';
    const isMusicXml = serviceId === '2' ||
        Boolean(audioUrl) ||
        /网易云音乐|QQ音乐|酷狗音乐|酷我音乐|163cn|songDetail|playsong/i.test(`${source} ${url}`);
    const bits = [];
    if (source)
        bits.push(`来源: ${source}`);
    if (title)
        bits.push(`标题: ${title}`);
    if (desc)
        bits.push(`摘要: ${desc}`);
    if (url)
        bits.push(`链接: ${url}`);
    if (audioUrl && audioUrl !== url)
        bits.push(`音源直链: ${audioUrl}`);
    if (bits.length === 0) {
        return { isMultiMsg: false, forwardId: '', text: '[卡片消息]', url: '', audioUrl: '' };
    }
    const tag = isMusicXml ? '音乐分享' : '分享卡片';
    return {
        isMultiMsg: false,
        forwardId: '',
        text: `[${tag} | ${bits.join(' | ')}]`,
        url,
        audioUrl,
    };
}
export function parseQqMusicSegment(segData) {
    const d = segData && typeof segData === 'object' ? segData : {};
    const mType = String(d.type ?? '')
        .trim()
        .toLowerCase();
    const rawId = String(d.id ?? '').trim();
    const neHost = ['music', '163', 'com'].join('.');
    const qqHost = ['y', 'qq', 'com'].join('.');
    const iQqHost = ['i', 'y', 'qq', 'com'].join('.');
    let source = '';
    let url = sanitizeCardHttpUrl(d.url || d.jumpUrl || '');
    const audioUrl = sanitizeCardHttpUrl(d.audio || d.musicUrl || '');
    const title = cleanCardField(d.title || '', 140);
    const desc = cleanCardField(d.content || d.singer || d.desc || '', 140);
    if (mType === '163' || mType === 'netease') {
        source = '网易云音乐';
        if (!url && /^\d{1,20}$/.test(rawId)) {
            url = `https://${neHost}/#/song?id=${rawId}`;
        }
    }
    else if (mType === 'qq') {
        source = 'QQ音乐';
        if (!url && /^[0-9A-Za-z]{4,24}$/.test(rawId)) {
            url = /^\d+$/.test(rawId)
                ? `https://${iQqHost}/v8/playsong.html?songid=${rawId}`
                : `https://${qqHost}/n/ryqq/songDetail/${rawId}`;
        }
    }
    else if (mType) {
        source = cleanCardField(d.subtype || mType, 30);
    }
    const bits = [];
    if (source)
        bits.push(`来源: ${source}`);
    if (title)
        bits.push(`标题: ${title}`);
    if (desc && desc !== title)
        bits.push(`摘要: ${desc}`);
    if (url)
        bits.push(`链接: ${url}`);
    else if (/^[0-9A-Za-z]{1,24}$/.test(rawId))
        bits.push(`歌曲ID: ${mType || 'music'}:${rawId}`);
    if (audioUrl && audioUrl !== url)
        bits.push(`音源直链: ${audioUrl}`);
    if (bits.length === 0) {
        return { text: '[音乐分享]', url: '', audioUrl: '' };
    }
    return {
        text: `[音乐分享 | ${bits.join(' | ')}]`,
        url: url || audioUrl,
        audioUrl,
    };
}
