import { fallbackChannel } from '../runtime-error-telemetry.js';
import { URL } from 'node:url';
export { fallbackChannel };
export function normalizeSearchUrl(raw) {
    const s = String(raw ?? '').trim();
    if (!/^https?:\/\//i.test(s))
        return '';
    // DeepSeek 的结果 URL 会带 `#1` 这类"第几条"的锚点（不是页面真实片段），去掉更干净；
    // 但真实的 `#section` 也可能有意义，所以只去纯数字锚点。
    const cleaned = s.replace(/#\d+$/, '');
    try {
        const url = new URL(cleaned);
        if (!['http:', 'https:'].includes(url.protocol))
            return '';
        if (url.username || url.password)
            return '';
        return url.toString();
    }
    catch {
        return '';
    }
}
/** 把 Anthropic Messages 响应映射成统一结果（参照 dsh-web-search-deepseek 的实现）。 */
export function mapDeepSeekResponse(response, maxResults = 8, apiKey = '') {
    // 只清理会进入结果的数据字段，不能修改 type 等协议字段；短 key 也可能出现在工具类型里。
    const redact = (value) => {
        const text = String(value ?? '');
        return apiKey ? text.replaceAll(apiKey, '[REDACTED]') : text;
    };
    const blocks = Array.isArray(response?.content) ? response.content : [];
    const resultBlocks = blocks.filter((block) => block?.type === 'web_search_tool_result');
    if (!resultBlocks.length) {
        throw Object.assign(new Error('DeepSeek 没有返回 web_search_tool_result（可能未触发联网搜索）'), {
            code: 'NO_RESULT_BLOCK',
        });
    }
    const snippets = new Map();
    for (const block of blocks) {
        if (block?.type !== 'text')
            continue;
        for (const cite of block.citations ?? []) {
            const url = normalizeSearchUrl(cite?.url);
            if (!url || snippets.has(url))
                continue;
            const text = redact(cite?.cited_text).trim();
            if (text)
                snippets.set(url, text);
        }
    }
    const seen = new Set();
    const results = [];
    for (const block of resultBlocks) {
        for (const item of block?.content ?? []) {
            if (item?.type !== 'web_search_result')
                continue;
            const url = normalizeSearchUrl(item.url);
            if (!url || seen.has(url))
                continue;
            seen.add(url);
            const title = redact(item.title).trim().slice(0, 200);
            const snippet = String(snippets.get(url) ?? '')
                .trim()
                .slice(0, 500);
            results.push({
                title,
                url: redact(url),
                ...(snippet ? { snippet } : {}),
                ...(item.page_age ? { publishedAt: redact(item.page_age).slice(0, 40) } : {}),
            });
            if (results.length >= maxResults)
                return results;
        }
    }
    return results;
}
export function decodeEntities(text) {
    return String(text ?? '')
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
        const code = Number.parseInt(hex, 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
        .replace(/&#(\d+);/g, (_, dec) => {
        const code = Number(dec);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}
function pickTag(block, tag) {
    const match = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
    return match ? decodeEntities(match[1]) : '';
}
/** Bing 的 RSS 结果（比 HTML 页面稳定：没有 JS、结构固定）。 */
export function parseBingRss(xml, maxResults = 8) {
    const results = [];
    const seen = new Set();
    for (const match of String(xml ?? '').matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
        const block = match[1];
        const url = normalizeSearchUrl(pickTag(block, 'link'));
        if (!url || seen.has(url))
            continue;
        const title = pickTag(block, 'title').slice(0, 200);
        const snippet = pickTag(block, 'description').slice(0, 500);
        seen.add(url);
        results.push({ title: title || url, url, ...(snippet ? { snippet } : {}) });
        if (results.length >= maxResults)
            break;
    }
    return results;
}
/** Bing 的 HTML 结果页（RSS 不可用时的兜底，保持旧实现的解析口径）。 */
export function parseBingHtml(html, maxResults = 8) {
    const results = [];
    const seen = new Set();
    const blocks = String(html ?? '')
        .split('<li class="b_algo"')
        .slice(1);
    for (const block of blocks) {
        const hrefMatch = block.match(/<a[^>]+href="(https?:\/\/[^"]+)"/i);
        if (!hrefMatch)
            continue;
        const url = normalizeSearchUrl(decodeEntities(hrefMatch[1]));
        if (!url || seen.has(url))
            continue;
        const titleMatch = block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
        const title = titleMatch ? decodeEntities(titleMatch[1]).slice(0, 200) : '';
        const snippetMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
        const snippet = snippetMatch ? decodeEntities(snippetMatch[1]).slice(0, 500) : '';
        seen.add(url);
        results.push({ title: title || url, url, ...(snippet ? { snippet } : {}) });
        if (results.length >= maxResults)
            break;
    }
    return results;
}
function decodeHtmlAttrs(str) {
    return String(str ?? '')
        .replace(/&quot;/gi, '"')
        .replace(/&#34;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/&apos;/gi, "'")
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>');
}
/**
 * 解析 Bing Images 异步接口 HTML 片段中的图片元数据列表。
 */
export function parseBingImagesHtml(html, maxResults = 6) {
    const raw = String(html ?? '');
    const limit = Math.max(1, Math.min(20, Math.round(Number(maxResults) || 6)));
    const seenUrls = new Set();
    const out = [];
    const matches = raw.matchAll(/m="([^"]+)"/g);
    for (const m of matches) {
        if (out.length >= limit)
            break;
        const jsonStr = decodeHtmlAttrs(m[1]);
        if (!jsonStr.includes('"murl"'))
            continue;
        let obj;
        try {
            obj = JSON.parse(jsonStr);
        }
        catch {
            continue;
        }
        const imageUrl = typeof obj?.murl === 'string' ? obj.murl.trim() : '';
        if (!/^https?:\/\//i.test(imageUrl) || seenUrls.has(imageUrl))
            continue;
        seenUrls.add(imageUrl);
        const thumbUrl = typeof obj?.turl === 'string' && /^https?:\/\//i.test(obj.turl.trim()) ? obj.turl.trim() : '';
        const sourceUrl = typeof obj?.purl === 'string' && /^https?:\/\//i.test(obj.purl.trim()) ? obj.purl.trim() : '';
        const title = decodeHtmlAttrs(typeof obj?.t === 'string' ? obj.t : '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 120);
        out.push({
            title,
            imageUrl,
            ...(thumbUrl ? { thumbUrl } : {}),
            ...(sourceUrl ? { sourceUrl } : {}),
            ...(Number(obj?.mw) > 0 && Number(obj?.mh) > 0
                ? { width: Number(obj.mw), height: Number(obj.mh) }
                : {}),
        });
    }
    return out;
}
/**
 * 清洗待联网查梗/快查的查询词：剔除 CQ 码、B站/QQ 装扮表情标签（如 `[夏川玥玥收藏集_晕了]`、`[妮莉安表情包_哭哭]`）与控制字符。
 */
export function sanitizeMemeLookupTerm(rawQuery) {
    let q = String(rawQuery ?? '')
        .replace(/\[CQ:[^\]]*\]/gi, ' ')
        .replace(/\[[^\[\]\n]{1,24}(?:收藏集|表情包|装扮|动态表情)_[^\[\]\n]{1,16}\]/g, ' ')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (q.length > 80)
        q = q.slice(0, 80).trim();
    return q;
}
const MEME_QUERY_INTENT_RE = /(?:什么梗|啥梗|啥意思|什么意思|出自|出处|来源|黑话|空耳|谐音|百科|表情包)/i;
const MEME_SUFFIX_TOKEN_RE = /^(?:是什么梗|啥梗|什么梗|是什么意思|啥意思|什么意思|意思|出自哪里|出自哪|出自|出处|来源|百科|黑话|是什么|啥)$/i;
const DEFAULT_PERSONA_FILLERS = new Set(['哈基米', '基米', '猫猫', '小猫', '本猫', '本喵']);
const DICT_NOISE_HOST_TEST_RE = /(?:^|\.)(?:zdic|5156edu|guoxuedashi|cidianwang|hydcd|dict|xingzuo|qiming)\./i;
const BAIDU_HANYU_HOST_RE = /^hanyu\.baidu\./i;
const SINGLE_CHAR_OR_SURNAME_NOISE_RE = /(?:[“"「『]?[\u4e00-\u9fa5][”"」』]?字的(?:解释|意思|读音|拼音|笔画|部首|五笔|释义)|新华字典|康熙字典|说文解字|汉典|汉字释义|组词造句|基本字义|百家姓|[\u4e00-\u9fa5]姓(?:起源|来源|氏族|历史|宗祠|起名|的名人))/i;
const MEME_SIGNAL_RE = /(?:梗|表情包|嗷呜|二次元|空耳|谐音|黑话|弹幕|鬼畜|名场面|切片|直播|台词|圣经|定型文|接梗|玩梗|破防|红温|抽象|整活|无畏契约|瓦罗兰特|出自|出处|什么意思|网络用语|流行语|B站|哔哩哔哩|贴吧|萌娘|小鸡词典|小红书|抖音|知乎)/i;
const HIGH_SIGNAL_MEME_HOST_RE = /(?:^|\.)(?:bilibili|moegirl|jikipedia|zhihu|xiaohongshu|douyin|acfun|nga|weibo)\.|^tieba\.baidu\./i;
/**
 * 构造防拆词、去自称污染的查梗检索词：
 * - 例如模型误输出 `"老吴 哈基米 是什么梗"` 时，自动剥离独立空格混入的机器人自称 `"哈基米"`，提取核心词 `"老吴"` 加双引号防单字拆分；
 * - 若用户本来就搜 `"哈基米"` 或 `"哈基米叮咚鸡南北绿豆"`（无其他独立候选词），完整保留不误剥离。
 */
export function buildMemeSearchQuery(rawCleanTerm, { mode = 'slang', selfNames = [] } = {}) {
    const cleanTerm = sanitizeMemeLookupTerm(rawCleanTerm);
    if (!cleanTerm)
        return { searchQuery: '', coreTerm: '', isMemeQuery: false };
    const normMode = mode === 'web' ? 'web' : 'slang';
    const isMemeQuery = normMode === 'slang' || MEME_QUERY_INTENT_RE.test(cleanTerm);
    if (!isMemeQuery) {
        return { searchQuery: cleanTerm, coreTerm: cleanTerm, isMemeQuery: false };
    }
    const fillerSet = new Set(DEFAULT_PERSONA_FILLERS);
    for (const name of Array.isArray(selfNames) ? selfNames : []) {
        const n = String(name || '')
            .trim()
            .toLowerCase();
        if (n.length >= 2)
            fillerSet.add(n);
    }
    const rawTokens = cleanTerm
        .split(/\s+/)
        .map((t) => t.trim())
        .filter(Boolean);
    const contentTokens = rawTokens.filter((t) => !MEME_SUFFIX_TOKEN_RE.test(t.replace(/[?？!！。，,~～]+$/g, '')));
    const strippedTrailing = contentTokens
        .map((t) => t.length > 3 ? t.replace(/(?:是什么梗|啥梗|是什么意思|啥意思|什么意思)[?？!！]*$/i, '').trim() : t)
        .filter(Boolean);
    const nonFiller = strippedTrailing.filter((t) => !fillerSet.has(t.replace(/^["'“”「」]+|["'“”「」]+$/g, '').toLowerCase()));
    const chosenTokens = nonFiller.length > 0 ? nonFiller : strippedTrailing.length > 0 ? strippedTrailing : rawTokens;
    let rawCore = chosenTokens
        .join(' ')
        .replace(/^["'“”「」]+|["'“”「」]+$/g, '')
        .trim() || cleanTerm;
    const parenAbbrevM = /^([\u4e00-\u9fa5]{2,12})\s*[(（]\s*[A-Za-z][A-Za-z0-9]{2,10}\s*[)）]$/.exec(rawCore);
    if (parenAbbrevM) {
        rawCore = parenAbbrevM[1];
    }
    const shouldQuoteCore = !rawCore.includes(' ') && !rawCore.includes('"') && rawCore.length >= 2 && rawCore.length <= 7;
    const formattedCore = shouldQuoteCore ? `"${rawCore}"` : rawCore;
    const searchQuery = shouldQuoteCore
        ? `${formattedCore} 是什么梗 表情包 意思`
        : MEME_QUERY_INTENT_RE.test(rawCore)
            ? rawCore
            : `${formattedCore} 是什么梗 意思`;
    return {
        searchQuery,
        coreTerm: rawCore,
        isMemeQuery: true,
    };
}
/**
 * 过滤单字字典释义、百家姓起名网等与网络热梗无关的 SEO 噪音，并按核心词完整命中与社区信源重排。
 */
export function filterAndRankMemeSearchResults(items, { coreTerm = '', isMemeQuery = true } = {}) {
    const list = Array.isArray(items) ? items : [];
    const bareCore = String(coreTerm || '')
        .replace(/^["'“”「」]+|["'“”「」]+$/g, '')
        .trim();
    if (!isMemeQuery || !bareCore)
        return list;
    const lowerCore = bareCore.toLowerCase();
    const scored = [];
    for (let idx = 0; idx < list.length; idx += 1) {
        const item = list[idx];
        if (!item || typeof item !== 'object')
            continue;
        const title = String(item.title ?? '').trim();
        const snippet = String(item.snippet ?? item.description ?? '').trim();
        const combined = `${title} ${snippet}`;
        if (!combined.trim())
            continue;
        let hostname = '';
        if (item.url) {
            try {
                hostname = new URL(String(item.url)).hostname.toLowerCase();
            }
            catch (cause) {
                fallbackChannel.publish('web-search:lookup:filterAndRankMemeSearchResults.URL', cause);
            }
        }
        const isDictHost = Boolean(hostname && (DICT_NOISE_HOST_TEST_RE.test(hostname) || BAIDU_HANYU_HOST_RE.test(hostname)));
        const isCharOrSurnameDef = SINGLE_CHAR_OR_SURNAME_NOISE_RE.test(combined);
        const hasMemeSignal = MEME_SIGNAL_RE.test(combined);
        const hasFullCore = bareCore.length >= 2 ? combined.toLowerCase().includes(lowerCore) : true;
        if (isDictHost && !hasMemeSignal)
            continue;
        if (isCharOrSurnameDef && (!hasFullCore || !hasMemeSignal))
            continue;
        let score = 0;
        if (hasFullCore)
            score += 4;
        else
            score -= 3;
        if (hasMemeSignal)
            score += 3;
        if (hostname && HIGH_SIGNAL_MEME_HOST_RE.test(hostname))
            score += 2;
        scored.push({ item, score, idx });
    }
    scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
    return scored.map((x) => x.item);
}
