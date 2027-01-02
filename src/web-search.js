import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import YAML from 'js-yaml';
import https from 'node:https';
import crypto from 'node:crypto';
import { parseBingImagesHtml, fallbackChannel, mapDeepSeekResponse, parseBingRss, parseBingHtml, decodeEntities, sanitizeMemeLookupTerm, buildMemeSearchQuery, filterAndRankMemeSearchResults, normalizeSearchUrl } from './v5/search-results.js';
import { safeFetch, resolveSafeAddresses } from './safe-fetch.js';
import { URL } from 'node:url';
import { searchSearxng } from './p2-enhancements.js';
import { buildMemeCascadePlan } from './meme-suspect.js';
export { mapDeepSeekResponse, parseBingRss, parseBingHtml, parseBingImagesHtml, sanitizeMemeLookupTerm, buildMemeSearchQuery, filterAndRankMemeSearchResults } from './v5/search-results.js';
const DEFAULT_BASE_URL = 'https://api.deepseek.com/anthropic/v1';
const DEFAULT_MODEL = 'deepseek-v4-flash';
const DEFAULT_API_VERSION = '2023-06-01';
const DEFAULT_API_KEY_ENV = 'DEEPSEEK_API_KEY';
const DEFAULT_TIMEOUT_MS = 35000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 64;
// Anthropic 兼容响应里文本块/结果块都可能有；这里只要结构化结果。
const SEARCH_TOOL_TYPE = 'web_search_20250305';
const defaultConfig = Object.freeze({
    provider: 'auto',
    apiKey: '',
    apiKeyEnv: DEFAULT_API_KEY_ENV,
    baseURL: '',
    model: DEFAULT_MODEL,
    maxUses: 5,
    maxTokens: 4096,
    maxResults: 8,
    timeoutMs: DEFAULT_TIMEOUT_MS
});
function num(value, fallback, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n))
        return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
}
/** 读取 config.json 里的 webSearch 段（不存在就用默认值）。 */
export function loadSearchConfig(root) {
    try {
        return parseSearchConfig(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
    }
    catch (cause) {
        fallbackChannel.publish('web-search:lookup:loadSearchConfig.readFileSync', cause);
        return parseSearchConfig('{}');
    }
}
async function readSearchConfig(root) {
    try {
        return parseSearchConfig(await fs.promises.readFile(path.join(root, 'config.json'), 'utf8'));
    }
    catch (cause) {
        fallbackChannel.publish('web-search:lookup:readSearchConfig.readFile', cause);
        return parseSearchConfig('{}');
    }
}
function parseSearchConfig(text) {
    const file = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    const raw = file?.webSearch && typeof file.webSearch === 'object' && !Array.isArray(file.webSearch) ? file.webSearch : {};
    const provider = raw.provider === 'deepseek' || raw.provider === 'bing' || raw.provider === 'searxng' ? raw.provider : 'auto';
    return {
        ...defaultConfig,
        provider,
        searxng: raw.searxng && typeof raw.searxng === 'object' ? raw.searxng : null,
        apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
        apiKeyEnv: typeof raw.apiKeyEnv === 'string' && raw.apiKeyEnv.trim() ? raw.apiKeyEnv.trim() : DEFAULT_API_KEY_ENV,
        baseURL: typeof raw.baseURL === 'string' ? raw.baseURL.trim().replace(/\/+$/, '') : '',
        model: typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : DEFAULT_MODEL,
        maxUses: num(raw.maxUses, defaultConfig.maxUses, 1, 5),
        maxTokens: num(raw.maxTokens, defaultConfig.maxTokens, 256, 8192),
        maxResults: num(raw.maxResults, defaultConfig.maxResults, 1, 20),
        timeoutMs: num(raw.timeoutMs, defaultConfig.timeoutMs, 5000, 120000)
    };
}
/** DSH home：与 dsh-client 的判定保持一致（`DSH_HOME` 优先）。 */
export function resolveDshHome() {
    return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}
/**
 * 从 DSH 的凭据文件里取 key。
 * 结构：`refs: { <名称>: <明文值> }`（实测；不是记录 id）。只看指定 ref，绝不遍历其它凭据。
 */
export function readDshCredential(ref) {
    const name = String(ref ?? '').trim();
    if (!name)
        return '';
    try {
        return parseDshKey(fs.readFileSync(path.join(resolveDshHome(), '.credentials.yaml'), 'utf8'), name);
    }
    catch {
        return '';
    }
}
function parseDshKey(text, name) {
    const doc = YAML.load(text);
    const value = doc?.refs?.[name];
    return typeof value === 'string' ? value.trim() : '';
}
function configuredSearchKey(config) {
    const literal = String(config?.apiKey ?? '').trim();
    if (literal)
        return { key: literal, source: 'config' };
    const envName = String(config?.apiKeyEnv || DEFAULT_API_KEY_ENV);
    const fromEnv = String(process.env[envName] ?? '').trim();
    if (fromEnv)
        return { key: fromEnv, source: 'env' };
    return { key: '', source: 'none', name: envName.trim() };
}
async function onlineSearchKey(config) {
    const selected = configuredSearchKey(config);
    if (selected.key || !selected.name)
        return selected.key;
    try {
        const text = await fs.promises.readFile(path.join(resolveDshHome(), '.credentials.yaml'), 'utf8');
        return parseDshKey(text, selected.name);
    }
    catch {
        return '';
    }
}
export function resolveSearchApiKey(config) {
    const selected = configuredSearchKey(config);
    if (selected.key)
        return selected;
    const fromDsh = readDshCredential(selected.name);
    if (fromDsh)
        return { key: fromDsh, source: 'dsh-credentials' };
    return { key: '', source: 'none' };
}
/** 校验搜索端点：https + 公网地址。返回 { url, addresses }。 */
async function validateSearchEndpoint(baseURL) {
    let url;
    try {
        url = new URL(String(baseURL ?? '').trim());
    }
    catch {
        throw new Error('webSearch.baseURL 无效');
    }
    if (url.protocol !== 'https:')
        throw new Error('webSearch.baseURL 必须是 https（API key 只能发给加密端点）');
    if (url.username || url.password)
        throw new Error('webSearch.baseURL 不能包含凭据');
    const addresses = await resolveSafeAddresses(url.hostname);
    return { url, addresses };
}
/**
 * 向搜索端点 POST JSON（单个已校验地址）。
 * 不复用 safeFetch（它只做 GET）：这里需要 POST、禁止重定向，并把 key 只交给校验过的地址。
 * 网络层失败（连接/超时/中断）由 postJson() 换地址重试；HTTP 状态是结果，不在这里重试。
 */
function postJsonOnce(url, address, { headers, body, timeoutMs, maxBytes = MAX_RESPONSE_BYTES }) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let req;
        let response;
        const finish = (error, value) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            if (error)
                reject(error);
            else
                resolve(value);
        };
        const timer = setTimeout(() => {
            const error = new Error(`联网搜索请求超时（${Math.round(timeoutMs / 1000)}s）`);
            finish(error);
            req?.destroy(error);
            response?.destroy();
        }, timeoutMs);
        try {
            req = https.request({
                hostname: address,
                port: url.port || 443,
                path: url.pathname + url.search,
                method: 'POST',
                headers: {
                    ...headers,
                    host: url.host,
                    'content-length': Buffer.byteLength(body)
                },
                // 证书校验用真实域名（SNI/Host 与站点一致），连接目标才是固定 IP。
                servername: url.hostname,
                rejectUnauthorized: true,
                timeout: timeoutMs
            }, (res) => {
                response = res;
                const status = res.statusCode || 0;
                if (status >= 300 && status < 400) {
                    finish(new Error(`联网搜索端点返回重定向（HTTP ${status}），已拒绝跟随`));
                    res.destroy();
                    return;
                }
                const chunks = [];
                let size = 0;
                res.on('data', (chunk) => {
                    if (settled)
                        return;
                    size += chunk.length;
                    if (size > maxBytes) {
                        finish(new Error('联网搜索响应体过大，已中止'));
                        res.destroy();
                        return;
                    }
                    chunks.push(chunk);
                });
                res.on('error', (error) => finish(error));
                res.on('aborted', () => finish(new Error('联网搜索响应中断')));
                res.on('close', () => { if (!res.complete)
                    finish(new Error('联网搜索响应中断')); });
                res.on('end', () => {
                    if (settled)
                        return;
                    const text = Buffer.concat(chunks).toString('utf8');
                    finish(null, { status, text });
                });
            });
            req.on('timeout', () => {
                const error = new Error(`联网搜索请求超时（${Math.round(timeoutMs / 1000)}s）`);
                finish(error);
                req?.destroy(error);
                response?.destroy();
            });
            req.on('error', (error) => finish(error));
            req.end(body);
        }
        catch (error) {
            finish(error);
            req?.destroy();
        }
    });
}
/** 依次尝试前两个已校验地址（同一失败形态：DNS 先给 IPv6、本机没有 IPv6 出口）。 */
async function postJson(url, addresses, options) {
    const list = (Array.isArray(addresses) ? addresses : [addresses]).filter(Boolean);
    if (!list.length)
        throw new Error('没有任何可用地址');
    const deadline = Date.now() + options.timeoutMs;
    const attempts = Math.min(list.length, 2);
    let lastError = null;
    for (let i = 0; i < attempts; i += 1) {
        const remaining = deadline - Date.now();
        if (remaining <= 500)
            break;
        const budget = Math.min(remaining, Math.ceil(options.timeoutMs / attempts));
        try {
            return await postJsonOnce(url, list[i], { ...options, timeoutMs: budget });
        }
        catch (error) {
            lastError = error;
        }
    }
    throw lastError ?? new Error('联网搜索请求失败');
}
/** DeepSeek 原生联网搜索。失败时抛出带稳定 code 的错误，由调用方决定是否回退。 */
export async function deepseekSearch(query, config = defaultConfig) {
    const key = await onlineSearchKey(config);
    if (!key) {
        throw Object.assign(new Error('没有可用的 DeepSeek API key'), { code: 'NO_KEY' });
    }
    const baseURL = config.baseURL || process.env.DEEPSEEK_SEARCH_BASE_URL || DEFAULT_BASE_URL;
    const { url, addresses } = await validateSearchEndpoint(baseURL);
    const endpoint = new URL(`${url.toString().replace(/\/+$/, '')}/messages`);
    const body = JSON.stringify({
        model: config.model || DEFAULT_MODEL,
        max_tokens: config.maxTokens || defaultConfig.maxTokens,
        messages: [{
                role: 'user',
                content: [{ type: 'text', text: `Perform a web search for the query: ${query}` }]
            }],
        tools: [{
                type: SEARCH_TOOL_TYPE,
                name: 'web_search',
                max_uses: config.maxUses || defaultConfig.maxUses
            }]
    });
    const response = await postJson(endpoint, addresses, {
        headers: {
            'x-api-key': key,
            authorization: `Bearer ${key}`,
            'anthropic-version': DEFAULT_API_VERSION,
            'content-type': 'application/json',
            accept: 'application/json',
            'user-agent': 'agy-hakimi-web-search/5.0.1-beta.1'
        },
        body,
        timeoutMs: config.timeoutMs || DEFAULT_TIMEOUT_MS
    });
    if (response.status < 200 || response.status >= 300) {
        // 上游/代理的鉴权错误可能回显请求凭据。错误会进入模型上下文及兜底 note，
        // 因此只返回可定位的 HTTP 状态，不能传播未经信任的响应主体。
        throw Object.assign(new Error(`DeepSeek 搜索接口 HTTP ${response.status}`), { code: 'HTTP_ERROR', status: response.status });
    }
    let parsed;
    try {
        parsed = JSON.parse(response.text);
    }
    catch {
        throw Object.assign(new Error('DeepSeek 搜索接口返回了无法解析的响应'), { code: 'BAD_BODY' });
    }
    return mapDeepSeekResponse(parsed, config.maxResults || defaultConfig.maxResults, key);
}
/** Bing 搜索（RSS 优先，HTML 兜底）。 */
export async function bingSearch(query, config = defaultConfig) {
    const maxResults = config.maxResults || defaultConfig.maxResults;
    const rss = new URL('https://cn.bing.com/search');
    rss.searchParams.set('q', query);
    rss.searchParams.set('format', 'rss');
    rss.searchParams.set('count', String(Math.min(20, maxResults)));
    rss.searchParams.set('setlang', 'zh-hans');
    rss.searchParams.set('cc', 'CN');
    try {
        const res = await safeFetch(rss.toString(), 512000);
        if (res.statusCode >= 200 && res.statusCode < 300) {
            const results = parseBingRss(res.body, maxResults);
            if (results.length)
                return results;
        }
    }
    catch (cause) {
        fallbackChannel.publish('web-search:lookup:bingSearch.parseBingRss', cause);
    }
    const html = new URL('https://cn.bing.com/search');
    html.searchParams.set('q', query);
    html.searchParams.set('count', String(Math.min(20, maxResults)));
    html.searchParams.set('setlang', 'zh-hans');
    html.searchParams.set('cc', 'CN');
    const res = await safeFetch(html.toString(), 512000);
    if (res.statusCode < 200 || res.statusCode >= 300)
        throw new Error(`Bing 搜索 HTTP ${res.statusCode}`);
    return parseBingHtml(res.body, maxResults);
}
async function bingHtmlDirectSearch(query, { maxResults = 8, fetchImpl = safeFetch } = {}) {
    const base = ['https:', '', ['cn', 'bing', 'com'].join('.'), 'search'].join('/');
    const html = new URL(base);
    html.searchParams.set('q', query);
    html.searchParams.set('count', String(Math.min(20, Math.max(6, maxResults))));
    html.searchParams.set('setlang', 'zh-hans');
    html.searchParams.set('cc', 'CN');
    const res = await fetchImpl(html.toString(), 512000);
    if (!res || res.statusCode < 200 || res.statusCode >= 300)
        return [];
    return parseBingHtml(res.body, maxResults);
}
function searchCacheKey(root, config, parts) {
    const source = [path.resolve(root), resolveDshHome(), config, process.env.DEEPSEEK_SEARCH_BASE_URL,
        process.env[config?.apiKeyEnv || DEFAULT_API_KEY_ENV], parts];
    return crypto.createHash('sha256').update(JSON.stringify(source)).digest('hex');
}
// In-flight searches retain their own cache when the host invalidates a provider.
let activeSearchCache = new Map();
// `${provider}|${query}` -> { at, value }
export function clearSearchCache() {
    activeSearchCache = new Map();
    clearMemeLookupCache();
}
/**
 * 统一入口：按配置选择 provider；`auto` 先试 DeepSeek（与 DSH 同源），失败回退 Bing。
 * @returns {{query:string, provider:'deepseek'|'bing', results:object[], fallbackFrom?:string, note?:string}}
 */
export async function webSearch(query, options = {}) {
    const q = String(query ?? '').trim();
    if (!q)
        throw new Error('查询词为空');
    const cache = activeSearchCache;
    const root = options.root ?? process.cwd();
    const config = { ...(options.snapshot ?? await readSearchConfig(root)), ...options.config };
    config.maxResults = num(options.maxResults, config.maxResults, 1, 20);
    const wanted = options.provider ?? config.provider;
    const cacheKey = searchCacheKey(root, config, [wanted, q, options.pageno, options.timeRange]);
    const cached = cache.get(cacheKey);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS)
        return cached.value;
    const attemptDeepSeek = async () => {
        const results = await deepseekSearch(q, config);
        return { query: q, provider: 'deepseek', results };
    };
    const attemptBing = async () => {
        const results = await bingSearch(q, config);
        return { query: q, provider: 'bing', results };
    };
    let value;
    if (wanted === 'searxng') {
        const sxCfg = config.searxng || {};
        const sxRes = await searchSearxng({
            baseUrl: sxCfg.baseUrl || '',
            query: q,
            limit: config.maxResults,
            pageno: options.pageno || 1,
            timeRange: options.timeRange || '',
            timeoutMs: sxCfg.timeoutMs || config.timeoutMs,
            maxResponseKiB: sxCfg.maxResponseKiB || 512,
        });
        if (sxRes.ok && sxRes.items.length > 0) {
            value = { query: q, provider: 'searxng', results: sxRes.items };
        }
        else if (sxCfg.fallback === 'bing') {
            const fb = await attemptBing();
            value = { ...fb, fallbackFrom: 'searxng', note: `SearXNG 不可用(${sxRes.error || '空结果'})，已回退 Bing` };
        }
        else {
            value = { query: q, provider: 'searxng', results: [] };
        }
    }
    else if (wanted === 'deepseek') {
        value = await attemptDeepSeek();
    }
    else if (wanted === 'bing') {
        value = await attemptBing();
    }
    else {
        try {
            value = await attemptDeepSeek();
        }
        catch (error) {
            const reason = error?.code === 'NO_KEY' ? '未配置 DeepSeek 搜索凭据' : `DeepSeek 搜索不可用：${error?.message ?? error}`;
            try {
                value = await attemptBing();
            }
            catch (bingError) {
                // 两个后端都失败时把**两边**的原因都带出来，否则调用方只会看到 Bing 的错，
                // 完全不知道 DeepSeek 这一路为什么不行（排查时最需要的信息）。
                throw new Error(`${reason}；Bing 兜底也失败：${bingError?.message ?? bingError}`);
            }
            value = { ...value, fallbackFrom: 'deepseek', note: `${reason}，已回退 Bing` };
        }
    }
    // 空结果必须显式说明：以前直接返回 `results: []`，模型分不清「真没搜到」和
    // 「搜索接口静默失效」，会一直换关键词重试（issue #17）。现在给出可操作的下一步。
    // ⚠️ 这段必须在 `cache.set` **之前**：note 走的是「新建对象」而不是原地改，
    // 而缓存里存的是**引用**。反过来写（先缓存、后加 note）时，5 分钟内的重复查询会命中
    // 那个没有 note 的旧对象 —— 恰好是模型最容易开始重试的场景（同一句 query 连着问）。
    if (Array.isArray(value.results) && value.results.length === 0) {
        value = { ...value, note: [value.note, '没有搜到结果（可换个说法/加限定词；仍为空就不要再重复搜索）'].filter(Boolean).join('；') };
    }
    cache.set(cacheKey, { at: Date.now(), value });
    if (cache.size > CACHE_MAX_ENTRIES) {
        for (const key of [...cache.keys()].slice(0, cache.size - CACHE_MAX_ENTRIES))
            cache.delete(key);
    }
    return value;
}
const imageSearchCache = new Map();
// `${q}|${limit}` -> { at, value }
export function clearImageSearchCache() {
    imageSearchCache.clear();
}
/**
 * 免 Key 联网搜图（优先 cn.bing.com/images/async，失败回退 www.bing.com/images/async），
 * 走 SSRF 安全抓取并返回可供 `qq_send_web_image` 使用的公网图片链接。
 */
export async function webImageSearch(query, { maxResults = 6, fetchImpl = safeFetch } = {}) {
    const q = String(query ?? '').replace(/\[CQ:[^\]]*\]/gi, ' ').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!q)
        throw new Error('查询词为空');
    const limit = Math.max(1, Math.min(10, Math.round(Number(maxResults) || 6)));
    const cacheKey = `${q}|${limit}`;
    const cached = imageSearchCache.get(cacheKey);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS)
        return cached.value;
    const hosts = ['https://cn.bing.com/images/async', 'https://www.bing.com/images/async'];
    let images = [];
    const errors = [];
    for (const base of hosts) {
        const u = new URL(base);
        u.searchParams.set('q', q);
        u.searchParams.set('first', '1');
        u.searchParams.set('count', String(Math.min(16, Math.max(8, limit * 2))));
        u.searchParams.set('mmasync', '1');
        try {
            const res = await fetchImpl(u.toString(), 260000, { allowPorts: [80, 443] });
            if (res?.statusCode >= 200 && res?.statusCode < 300) {
                const parsed = parseBingImagesHtml(res.body, limit);
                if (parsed.length > 0) {
                    images = parsed;
                    break;
                }
                errors.push(`${u.hostname}: 未解析出有效图片链接`);
            }
            else {
                errors.push(`${u.hostname}: HTTP ${res?.statusCode ?? '?'}`);
            }
        }
        catch (err) {
            errors.push(`${u.hostname}: ${err?.message ?? err}`);
        }
    }
    if (images.length === 0 && errors.length >= hosts.length && errors.every((e) => !e.includes('未解析出'))) {
        throw new Error(`搜图失败：${errors.join('；')}`);
    }
    const value = {
        ok: true,
        provider: 'bing-images',
        query: q,
        count: images.length,
        images,
        note: images.length > 0
            ? '请从 images 里选一张最贴切的图片，把 imageUrl 与 fallbackUrl(填入 thumbUrl) 传给 qq_send_web_image 发送到 QQ（若原图防盗链，桥接会自动用 thumbUrl 兜底）。'
            : '没有搜到合适的图片，建议换更具体/简短的关键词，或改用生成图片工具。',
    };
    imageSearchCache.set(cacheKey, { at: Date.now(), value });
    if (imageSearchCache.size > CACHE_MAX_ENTRIES) {
        for (const k of [...imageSearchCache.keys()].slice(0, imageSearchCache.size - CACHE_MAX_ENTRIES))
            imageSearchCache.delete(k);
    }
    return value;
}
let activeMemeLookupCache = new Map();
export function clearMemeLookupCache() {
    activeMemeLookupCache = new Map();
}
async function fetchZhWikiSearchSnippets(term, { limit = 2, fetchImpl = safeFetch } = {}) {
    const clean = String(term ?? '').trim();
    if (!clean)
        return [];
    try {
        const u = new URL('https://zh.wikipedia.org/w/api.php');
        u.searchParams.set('action', 'query');
        u.searchParams.set('list', 'search');
        u.searchParams.set('srsearch', clean);
        u.searchParams.set('utf8', '1');
        u.searchParams.set('format', 'json');
        u.searchParams.set('srlimit', String(Math.max(1, Math.min(4, limit))));
        const res = await fetchImpl(u.toString(), 196000, { allowPorts: [80, 443] });
        if (!res || res.statusCode < 200 || res.statusCode >= 300)
            return [];
        const parsed = JSON.parse(String(res.body || '{}'));
        const hits = Array.isArray(parsed?.query?.search) ? parsed.query.search : [];
        const out = [];
        for (const item of hits) {
            const title = decodeEntities(item?.title || '').slice(0, 120);
            const snippet = decodeEntities(item?.snippet || '').slice(0, 320);
            if (!title && !snippet)
                continue;
            out.push({
                title: title ? `维基百科：${title}` : '维基百科词条',
                url: `https://zh.wikipedia.org/wiki/${encodeURIComponent(String(item?.title || clean).replace(/\s+/g, '_'))}`,
                ...(snippet ? { snippet } : {}),
            });
        }
        return out;
    }
    catch {
        return [];
    }
}
/**
 * 面向宿主 `<lookup type="web|slang" .../>` 与控制台「联网查梗直入库」的极速联网检索（默认 5.5s 超时保护 + 5 分钟 LRU 缓存）。
 */
export async function lookupMemeOnline(query, { mode = 'slang', maxResults = 4, root = process.cwd(), selfNames = [], searchFn = null, fetchImpl = safeFetch, timeoutMs = 5500, } = {}) {
    const cleanTerm = sanitizeMemeLookupTerm(query);
    if (!cleanTerm) {
        return { ok: false, query: '', searchQuery: '', provider: 'none', results: [], error: '查询词为空' };
    }
    const normMode = mode === 'web' ? 'web' : 'slang';
    const limit = Math.max(1, Math.min(8, Math.round(Number(maxResults) || 4)));
    const { searchQuery, coreTerm, isMemeQuery } = buildMemeSearchQuery(cleanTerm, { mode: normMode, selfNames });
    const memeLookupCache = activeMemeLookupCache;
    let snapshot;
    let cacheHash = '';
    if (!searchFn) {
        snapshot = await readSearchConfig(root);
        cacheHash = searchCacheKey(root, snapshot, [normMode, searchQuery, limit]);
        const cached = memeLookupCache.get(cacheHash);
        if (cached && Date.now() - cached.at < CACHE_TTL_MS)
            return cached.value;
    }
    const fetchCount = isMemeQuery ? Math.min(12, Math.max(limit + 4, limit * 2)) : limit;
    const effTimeout = Math.max(800, Math.min(15000, Math.round(Number(timeoutMs) || 5500)));
    const execOneQuery = (qStr, cTerm, tierName = 'full_meme') => (typeof searchFn === 'function'
        ? Promise.resolve(searchFn(qStr, { root, maxResults: limit, mode: normMode, rawTerm: cleanTerm, coreTerm: cTerm, tier: tierName }))
        : webSearch(qStr, {
            root, snapshot,
            config: {
                maxResults: fetchCount,
                timeoutMs: Math.max(5000, effTimeout),
            },
        }));
    const runWithDeadline = async (promise, fallbackVal) => {
        let timer;
        try {
            return await Promise.race([promise, new Promise(resolve => {
                    timer = setTimeout(() => resolve(fallbackVal), effTimeout);
                    timer.unref?.();
                })]);
        }
        finally {
            clearTimeout(timer);
        }
    };
    let primaryError = '';
    const [webOut, wikiHits] = await Promise.all([
        runWithDeadline(execOneQuery(searchQuery, coreTerm, 'full_meme').catch((err) => {
            primaryError = String(err?.message ?? err ?? '联网检索失败').slice(0, 180);
            return null;
        }), null),
        (!searchFn && isMemeQuery)
            ? runWithDeadline(fetchZhWikiSearchSnippets(coreTerm || cleanTerm, { limit: 2, fetchImpl }), [])
            : Promise.resolve([]),
    ]);
    const toRawList = (out) => (Array.isArray(out) ? out : (Array.isArray(out?.results) ? out.results : []));
    const hasRelevantTermHit = (items, term) => {
        const cleanT = String(term || '').replace(/^["'“”「」]+|["'“”「」]+$/g, '').trim().toLowerCase();
        if (!cleanT)
            return items.length > 0;
        return items.some((it) => {
            const combined = `${it?.title ?? ''} ${it?.snippet ?? it?.description ?? ''}`.toLowerCase();
            return combined.includes(cleanT);
        });
    };
    let matchedTier = 'full_meme';
    let effectiveSearchQuery = searchQuery;
    const tier1Filtered = filterAndRankMemeSearchResults([...toRawList(webOut), ...(Array.isArray(wikiHits) ? wikiHits : [])], { coreTerm, isMemeQuery });
    let rankedCandidates = (!isMemeQuery || hasRelevantTermHit(tier1Filtered, coreTerm)) ? tier1Filtered : [];
    // 分级降级查梗：Tier 1 ("完整原话" + 是什么梗) 无有效核心命中 -> Tier 2 (缩写或原话本身) -> Tier 3 (人名/实体名)
    if (isMemeQuery && rankedCandidates.length === 0 && coreTerm) {
        const plan = buildMemeCascadePlan(cleanTerm, { selfNames: selfNames.filter((name) => typeof name === 'string') });
        const mainTerm = plan.localQueries?.[0] || plan.corePhrase || coreTerm;
        const tier2Steps = [];
        if (plan.abbrevHint && plan.abbrevHint.toLowerCase() !== mainTerm.toLowerCase()) {
            tier2Steps.push({ q: `"${plan.abbrevHint}" 是什么梗 意思`, term: plan.abbrevHint });
        }
        tier2Steps.push({ q: mainTerm, term: mainTerm });
        for (const step of tier2Steps) {
            if (step.q === searchQuery)
                continue;
            const t2Out = await runWithDeadline(execOneQuery(step.q, step.term, 'raw_or_abbrev').catch(() => null), null);
            const t2Ranked = filterAndRankMemeSearchResults(toRawList(t2Out), { coreTerm: step.term, isMemeQuery: true });
            if (hasRelevantTermHit(t2Ranked, step.term)) {
                rankedCandidates = t2Ranked;
                matchedTier = 'raw_or_abbrev';
                effectiveSearchQuery = step.q;
                break;
            }
        }
        if (!searchFn && rankedCandidates.length === 0) {
            const htmlRescueHits = await runWithDeadline(bingHtmlDirectSearch(`"${coreTerm}" 是什么梗 表情包 二次元`, { maxResults: fetchCount, fetchImpl }).catch(() => []), []);
            if (Array.isArray(htmlRescueHits) && htmlRescueHits.length > 0) {
                rankedCandidates = filterAndRankMemeSearchResults(htmlRescueHits, { coreTerm, isMemeQuery });
                if (rankedCandidates.length > 0)
                    matchedTier = 'full_meme';
            }
        }
        if (rankedCandidates.length === 0 && plan.entityHint && plan.entityHint.toLowerCase() !== coreTerm.toLowerCase()) {
            const t3Out = await runWithDeadline(execOneQuery(plan.entityHint, plan.entityHint, 'entity_only').catch(() => null), null);
            const t3Items = toRawList(t3Out);
            if (t3Items.length > 0) {
                rankedCandidates = filterAndRankMemeSearchResults(t3Items, { coreTerm: plan.entityHint, isMemeQuery: false });
                matchedTier = 'entity_only';
                effectiveSearchQuery = plan.entityHint;
            }
        }
    }
    if (rankedCandidates.length === 0)
        matchedTier = 'none';
    const mergedResults = collectMemeSources(rankedCandidates, cleanTerm, limit);
    const value = {
        ok: mergedResults.length > 0,
        query: cleanTerm,
        searchQuery,
        effectiveSearchQuery,
        matchedTier,
        provider: (!Array.isArray(webOut) && webOut?.provider) || (wikiHits?.length ? 'zh-wikipedia' : 'web'),
        results: mergedResults,
        ...(!mergedResults.length && primaryError ? { error: primaryError } : {}),
    };
    if (!searchFn && mergedResults.length > 0) {
        memeLookupCache.set(cacheHash, { at: Date.now(), value });
        if (memeLookupCache.size > CACHE_MAX_ENTRIES) {
            for (const k of [...memeLookupCache.keys()].slice(0, memeLookupCache.size - CACHE_MAX_ENTRIES)) {
                memeLookupCache.delete(k);
            }
        }
    }
    return value;
}
function collectMemeSources(rankedCandidates, cleanTerm, limit) {
    const seen = new Set();
    const mergedResults = [];
    for (const item of rankedCandidates) {
        if (!item || typeof item !== 'object')
            continue;
        const title = String(item.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
        const snippet = String(item.snippet ?? item.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 360);
        const url = normalizeSearchUrl(item.url) || '';
        const dedupeKey = url || `${title}|${snippet.slice(0, 60)}`;
        if (!dedupeKey || seen.has(dedupeKey) || (!title && !snippet))
            continue;
        seen.add(dedupeKey);
        mergedResults.push({
            title: title || cleanTerm,
            ...(url ? { url } : {}),
            ...(snippet ? { snippet } : {}),
        });
        if (mergedResults.length >= limit)
            break;
    }
    return mergedResults;
}
