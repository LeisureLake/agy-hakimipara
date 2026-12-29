export const ONLINE_TIMEOUT_MS = 2300;
const ZDIC_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
function decodeHtmlEntities(str) {
    return String(str ?? '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#0*39;|&apos;/gi, "'")
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
        const code = parseInt(hex, 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
        .replace(/&#(\d+);/g, (_, dec) => {
        const code = parseInt(dec, 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}
function stripTags(html) {
    return decodeHtmlEntities(String(html ?? '').replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
}
function cleanZdicExample(raw) {
    let s = stripTags(raw);
    if (!s)
        return '';
    s = s.replace(/^(?:例如|如|示例|例句)\s*[:：]\s*/, '');
    s = s.replace(/^如\s*[:：]\s*/, '');
    if (s.startsWith('「') && s.endsWith('」')) {
        s = s.slice(1, -1).trim();
    }
    return s;
}
export function parseZdicHtml(word, html) {
    if (!html || !html.includes('class="dict-section__char"')) {
        return null;
    }
    const pinyin = stripTags(html.match(/class="meta-pinyin"[^>]*>([^<]+)/)?.[1] || '');
    const gyjsSection = html.match(/<section[^>]*id="gyjs"[\s\S]*?<\/section>/)?.[0] || '';
    const cyjsSection = html.match(/<section[^>]*data-section="成语"[\s\S]*?<\/section>/)?.[0] || '';
    let explanation = '';
    if (cyjsSection) {
        const cyExp = cyjsSection.match(/idiom-entry__label">解释<\/span>\s*<span[^>]*class="idiom-entry__text"[^>]*>([\s\S]*?)<\/span>/);
        if (cyExp)
            explanation = stripTags(cyExp[1]);
    }
    let details;
    const detailedSection = () => (details ??= html.match(/<section[^>]*id="xxjs"[\s\S]*?<\/section>/)?.[0] || '');
    if (!explanation) {
        const xxExp = detailedSection().match(/class="xxjs-item__def"[^>]*>([\s\S]*?)<\/div>/);
        if (xxExp)
            explanation = stripTags(xxExp[1]);
    }
    if (!explanation && gyjsSection) {
        const gyExp = gyjsSection.match(/class="gy-sense__def"[^>]*>([\s\S]*?)<\/p>/);
        if (gyExp)
            explanation = stripTags(gyExp[1]);
    }
    let derivation = '';
    if (cyjsSection) {
        const cyDer = cyjsSection.match(/idiom-entry__cit-line[\s\S]*?class="idiom-entry__text"[^>]*>([\s\S]*?)<\/span>/);
        if (cyDer)
            derivation = stripTags(cyDer[1]);
    }
    let example = '';
    let exampleIsClassical = false;
    if (gyjsSection) {
        const gyAlso = gyjsSection.match(/class="xxjs-also__text"[^>]*>([\s\S]*?)<\/span>\s*<\/div>/);
        if (gyAlso)
            example = cleanZdicExample(gyAlso[1]);
        if (!example) {
            const gyInlineQuote = gyjsSection.match(/如\s*[:：]\s*<span[^>]*class="jbjs-quote"[^>]*>([\s\S]*?)<\/span>/);
            if (gyInlineQuote)
                example = cleanZdicExample(gyInlineQuote[1]);
        }
    }
    if (!example) {
        const xxAlso = detailedSection().match(/class="xxjs-also__text"[^>]*>([\s\S]*?)<\/(?:span|div)>/);
        if (xxAlso)
            example = cleanZdicExample(xxAlso[1]);
    }
    if (!example && cyjsSection) {
        const cyEx = cyjsSection.match(/idiom-entry__exam-line[\s\S]*?class="idiom-entry__text"[^>]*>([\s\S]*?)<\/span>/);
        if (cyEx) {
            example = cleanZdicExample(cyEx[1]);
            exampleIsClassical = Boolean(example && /[◎★《》]/.test(example));
        }
    }
    if (explanation && example && explanation.includes('如：')) {
        const trimmedExp = explanation.replace(/\s*如\s*[:：]\s*「[^」]*」.*$/, '').trim();
        if (trimmedExp)
            explanation = trimmedExp;
    }
    if (!pinyin && !explanation)
        return null;
    return {
        word,
        pinyin,
        explanation,
        derivation,
        example,
        source: 'zdic',
        exampleIsClassical,
    };
}
const ONLINE_CACHE_MAX = 500;
const ONLINE_CACHE_HIT_TTL_MS = 10 * 60_000;
const ONLINE_CACHE_MISS_TTL_MS = 2 * 60_000;
const onlineLookupCache = new Map();
export function clearIdiomOnlineCache() {
    onlineLookupCache.clear();
}
export async function lookupIdiomOnline(word, { timeoutMs = ONLINE_TIMEOUT_MS, fetchImpl = fetch, useCache } = {}) {
    if (typeof fetchImpl !== 'function')
        return null;
    const cleanWord = String(word ?? '').trim();
    // 严格仅允许 2~12 字纯汉字词条请求汉典，彻底阻断路径注入与无效外部请求
    if (!cleanWord || !/^[\u4e00-\u9fff]{2,12}$/.test(cleanWord))
        return null;
    const cacheEnabled = useCache !== undefined ? Boolean(useCache) : fetchImpl === fetch;
    const now = Date.now();
    if (cacheEnabled && onlineLookupCache.has(cleanWord)) {
        const cached = onlineLookupCache.get(cleanWord);
        if (cached && cached.expiresAt > now) {
            // LRU 刷新最近访问顺序
            onlineLookupCache.delete(cleanWord);
            onlineLookupCache.set(cleanWord, cached);
            return cached.value ? { ...cached.value } : null;
        }
        onlineLookupCache.delete(cleanWord);
    }
    const writeCache = (val) => {
        if (!cacheEnabled)
            return;
        const writeNow = Date.now();
        if (onlineLookupCache.has(cleanWord)) {
            onlineLookupCache.delete(cleanWord);
        }
        else if (onlineLookupCache.size >= ONLINE_CACHE_MAX) {
            for (const [k, v] of onlineLookupCache.entries()) {
                if (!v || v.expiresAt <= writeNow)
                    onlineLookupCache.delete(k);
            }
            while (onlineLookupCache.size >= ONLINE_CACHE_MAX) {
                const oldestKey = onlineLookupCache.keys().next().value;
                if (oldestKey === undefined)
                    break;
                onlineLookupCache.delete(oldestKey);
            }
        }
        onlineLookupCache.set(cleanWord, {
            value: val ? { ...val } : null,
            expiresAt: writeNow + (val ? ONLINE_CACHE_HIT_TTL_MS : ONLINE_CACHE_MISS_TTL_MS),
        });
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const url = `https://www.zdic.net/hans/${encodeURIComponent(cleanWord)}`;
        const res = await fetchImpl(url, {
            method: 'GET',
            headers: {
                'user-agent': ZDIC_UA,
                accept: 'text/html,application/xhtml+xml',
                'accept-language': 'zh-CN,zh;q=0.9',
            },
            signal: controller.signal,
        });
        if (!res.ok) {
            writeCache(null);
            return null;
        }
        const html = await res.text();
        const parsed = parseZdicHtml(cleanWord, html);
        writeCache(parsed);
        return parsed;
    }
    catch {
        return null;
    }
    finally {
        clearTimeout(timer);
    }
}
