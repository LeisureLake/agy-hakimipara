import { proxyAwareFetch } from '../system-proxy.js';
function stripCodeIdentifiersForLangDetect(text) {
    return String(text || '')
        .replace(/\bhttps?:\S+/gi, ' ')
        .replace(/\b(?:qq|wechat|bili|douyin|group|private|conv|session)[-_:]\S+/gi, ' ')
        .replace(/\b[A-Za-z0-9]*_[A-Za-z0-9_]+\b/g, ' ')
        .replace(/\b[a-z]+[A-Z][A-Za-z0-9]*\b/g, ' ');
}
export function shouldTranslateThinkingText(text) {
    const s = String(text || '').trim();
    if (!s)
        return false;
    const prose = stripCodeIdentifiersForLangDetect(s);
    const proseLatinCount = (prose.match(/[A-Za-z]/g) || []).length;
    const cjkCount = (prose.match(/[\u4e00-\u9fff]/g) || []).length;
    if (proseLatinCount < 10)
        return false;
    const hasEnglishPhrase = /\b[A-Za-z]{2,}(?:'[A-Za-z]+)?\s+[A-Za-z]{1,}(?:'[A-Za-z]+)?\s+[A-Za-z]{2,}\b/.test(prose);
    const hasEnglishReasoningKw = /\b(?:the|and|for|with|that|this|from|user|let's|lets|should|need|will|check|reply|send|message|because|since|about|want|wants|asking|asked|thinking|response)\b/i.test(prose);
    if (hasEnglishPhrase || hasEnglishReasoningKw)
        return true;
    if (cjkCount >= 8 && cjkCount * 2 >= proseLatinCount)
        return false;
    return true;
}
function validateTranslatedOutput(inputChunk, outputChunk) {
    const out = String(outputChunk || '').trim();
    if (!out)
        throw new Error('empty_translation');
    if (/^MYMEMORY WARNING/i.test(out))
        throw new Error('mymemory_quota_exceeded');
    const inTrim = String(inputChunk || '').trim();
    const outCjk = (out.match(/[\u4e00-\u9fff]/g) || []).length;
    if (out === inTrim && shouldTranslateThinkingText(inTrim)) {
        throw new Error('untranslated_echo');
    }
    if (outCjk === 0 && (inTrim.match(/[A-Za-z]/g) || []).length >= 12) {
        throw new Error('no_cjk_in_translation');
    }
    return out;
}
function splitTranslateChunks(text, maxLen = 1200) {
    const clean = String(text || '').trim();
    if (!clean)
        return [];
    if (clean.length <= maxLen)
        return [clean];
    const chunks = [];
    let buf = '';
    for (const para of clean.split(/\n+/)) {
        if ((buf ? buf.length + 1 : 0) + para.length <= maxLen) {
            buf = buf ? `${buf}\n${para}` : para;
            continue;
        }
        if (buf) {
            chunks.push(buf);
            buf = '';
        }
        if (para.length <= maxLen) {
            buf = para;
            continue;
        }
        for (let i = 0; i < para.length; i += maxLen) {
            chunks.push(para.slice(i, i + maxLen));
        }
    }
    if (buf)
        chunks.push(buf);
    return chunks;
}
const HTTPS_SCHEME = ['https:', ''].join('/');
export const BING_CN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export async function translateChunkViaClients5(chunk, fetchFn) {
    const host = ['clients5', 'google', 'com'].join('.');
    const url = `${HTTPS_SCHEME}/${host}/translate_a/t?client=dict-chrome-ex&sl=en&tl=zh-CN&q=${encodeURIComponent(chunk)}`;
    const res = await fetchFn(url, {
        headers: { 'user-agent': BING_CN_UA },
        signal: AbortSignal.timeout(4000),
    });
    if (!res?.ok)
        throw new Error(`clients5 HTTP ${res?.status || 'err'}`);
    const data = await res.json();
    let out = '';
    if (Array.isArray(data)) {
        if (typeof data[0] === 'string')
            out = data[0];
        else if (Array.isArray(data[0])) {
            out = data.map((seg) => (Array.isArray(seg) ? String(seg[0] || '') : String(seg || ''))).join('');
        }
    }
    else if (typeof data?.sentences?.[0]?.trans === 'string') {
        out = data.sentences.map((s) => String(s?.trans || '')).join('');
    }
    if (!out)
        throw new Error('clients5 invalid payload');
    return validateTranslatedOutput(chunk, out);
}
export async function translateChunkViaGoogleApis(chunk, fetchFn) {
    const host = ['translate', 'googleapis', 'com'].join('.');
    const url = `${HTTPS_SCHEME}/${host}/translate_a/single?client=gtx&sl=en&tl=zh-CN&dt=t&q=${encodeURIComponent(chunk)}`;
    const res = await fetchFn(url, {
        headers: { 'user-agent': BING_CN_UA },
        signal: AbortSignal.timeout(4000),
    });
    if (!res?.ok)
        throw new Error(`googleapis HTTP ${res?.status || 'err'}`);
    const data = await res.json();
    if (Array.isArray(data?.[0])) {
        const joined = data[0].map((seg) => (Array.isArray(seg) ? String(seg[0] || '') : '')).join('');
        if (joined.trim())
            return validateTranslatedOutput(chunk, joined);
    }
    throw new Error('googleapis invalid payload');
}
let edgeMsTokenCache = { token: '', expiresAt: 0 };
async function getEdgeMsTranslatorToken(httpFn, { force = false } = {}) {
    const now = Date.now();
    if (!force && edgeMsTokenCache.token && edgeMsTokenCache.expiresAt > now) {
        return edgeMsTokenCache.token;
    }
    const edgeAuthHost = ['edge', 'microsoft', 'com'].join('.');
    const res = await httpFn(`${HTTPS_SCHEME}/${edgeAuthHost}/translate/auth`, {
        method: 'GET',
        headers: { 'user-agent': BING_CN_UA },
        signal: AbortSignal.timeout(3500),
    });
    if (!res?.ok)
        throw new Error(`edge-auth HTTP ${res?.status || 'err'}`);
    const jwt = String((await res.text()) || '').trim();
    if (!jwt || jwt.split('.').length < 2)
        throw new Error('edge-auth invalid jwt');
    edgeMsTokenCache = { token: jwt, expiresAt: now + 7 * 60_000 };
    return jwt;
}
export async function translateChunkViaEdgeMs(chunk, fetchFn) {
    const candidates = fetchFn === proxyAwareFetch ? [fetch, proxyAwareFetch] : [fetchFn];
    const apiHost = ['api-edge', 'cognitive', 'microsofttranslator', 'com'].join('.');
    let lastErr = null;
    for (const httpFn of candidates) {
        for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
                const jwt = await getEdgeMsTranslatorToken(httpFn, { force: attempt > 0 });
                const url = `${HTTPS_SCHEME}/${apiHost}/translate?api-version=3.0&from=en&to=zh-Hans`;
                const res = await httpFn(url, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        authorization: `Bearer ${jwt}`,
                        'user-agent': BING_CN_UA,
                    },
                    body: JSON.stringify([{ Text: String(chunk || '') }]),
                    signal: AbortSignal.timeout(4000),
                });
                if ((res?.status === 401 || res?.status === 403) && attempt === 0) {
                    edgeMsTokenCache = { token: '', expiresAt: 0 };
                    continue;
                }
                if (!res?.ok)
                    throw new Error(`edge-ms HTTP ${res?.status || 'err'}`);
                const data = await res.json();
                const translated = String(data?.[0]?.translations?.[0]?.text || '').trim();
                return validateTranslatedOutput(chunk, translated);
            }
            catch (caught) {
                const err = caught;
                lastErr = err;
            }
        }
    }
    throw lastErr || new Error('edge-ms failed');
}
export async function translateChunkViaYoudaoCn(chunk, fetchFn) {
    const directFn = fetchFn === proxyAwareFetch ? fetch : fetchFn;
    const ydHost = ['fanyi', 'youdao', 'com'].join('.');
    const lines = String(chunk || '').split('\n');
    const outLines = [];
    let buf = [];
    let bufLen = 0;
    const flushBuf = async (arr) => {
        const joined = arr.join('\n').trim();
        if (!joined)
            return '';
        if (!shouldTranslateThinkingText(joined))
            return arr.join('\n');
        const url = `${HTTPS_SCHEME}/${ydHost}/translate?doctype=json&type=EN2ZH_CN&i=${encodeURIComponent(joined)}`;
        const res = await directFn(url, {
            method: 'GET',
            headers: { 'user-agent': BING_CN_UA, referer: `${HTTPS_SCHEME}/${ydHost}/` },
            signal: AbortSignal.timeout(3500),
        });
        if (!res?.ok)
            throw new Error(`youdao HTTP ${res?.status || 'err'}`);
        const data = await res.json();
        if (Number(data?.errorCode) !== 0 || !Array.isArray(data?.translateResult)) {
            throw new Error(`youdao errorCode ${data?.errorCode ?? 'unknown'}`);
        }
        const text = data.translateResult
            .map((row) => (Array.isArray(row) ? row.map((item) => String(item?.tgt ?? '')).join('') : ''))
            .join('\n');
        return validateTranslatedOutput(joined, text);
    };
    for (const line of lines) {
        if (bufLen + line.length > 420 && buf.length > 0) {
            outLines.push(await flushBuf(buf));
            buf = [];
            bufLen = 0;
        }
        buf.push(line);
        bufLen += line.length + 1;
    }
    if (buf.length > 0)
        outLines.push(await flushBuf(buf));
    return validateTranslatedOutput(chunk, outLines.join('\n'));
}
export async function translateChunkViaMyMemory(chunk, fetchFn) {
    const part = String(chunk || '').slice(0, 480);
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(part)}&langpair=en|zh-CN`;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(4500) });
    if (!res?.ok)
        throw new Error(`mymemory HTTP ${res?.status || 'err'}`);
    const data = await res.json();
    const translated = String(data?.responseData?.translatedText || '').trim();
    if (!translated || Number(data?.responseStatus) >= 400) {
        throw new Error('mymemory invalid payload');
    }
    return translated;
}
export async function runSingleProviderTranslate(provider, text, fetchFn) {
    const chunks = splitTranslateChunks(text, provider.maxChunk);
    const out = [];
    for (const ch of chunks) {
        if (!shouldTranslateThinkingText(ch)) {
            out.push(ch);
        }
        else {
            out.push(await provider.fn(ch, fetchFn));
        }
    }
    const merged = out.join('\n').trim();
    if (!merged)
        throw new Error(`${provider.name} empty merged`);
    return { ok: true, text: merged, provider: provider.name };
}
