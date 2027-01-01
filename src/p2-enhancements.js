// @ts-check
/**
 * P2 可选增强套件 (src/p2-enhancements.js)
 *
 * 覆盖提案 16 / 17 / 18 / 19 / 20（全部遵循默认保守/按需启用原则）：
 * - 16: B 站纯分享自动回传调度器（默认群/私聊均关，两级去重、失败清去重、每会话串行+全局并发限流）；
 * - 17: 自建 SearXNG 聚合搜索 + 不截坏 JSON 的整条舍弃格式化器；
 * - 18: 按图查出处（SauceNAO / Trace.moe / Ascii2D / Lens）双授权门禁与两阶段引擎调度；
 * - 19: 多语音频与配对译文校验器（拒绝 CQ 码/控制标签/双竖线，校验双权限）；
 * - 20: 按「已启用工具 ∩ 当轮授权 ∩ 会话可见资源」交集生成提示能力集，并支持短点歌表达识别。
 */
import { SENSITIVE_RE } from './sensitive.js';
// ── 16. B 站纯分享自动回传调度器 ─────────────────────────────────────────────
export const DEFAULT_BILI_AUTO_SHARE_CONFIG = Object.freeze({
    group: false,
    private: false,
    maxSeconds: 600,
    preferredMiB: 15,
    maxMiB: 50,
    cooldownSec: 30,
    dedupeSec: 600,
    concurrency: 2,
    queuePerChat: 2,
    maxActiveChats: 4,
    verifyDelivery: true,
    recallExpired: false,
});
export function normalizeBiliAutoShareConfig(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const clamp = (v, def, min, max) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : def;
    };
    return {
        group: src.group === true,
        private: src.private === true,
        maxSeconds: clamp(src.maxSeconds, 600, 30, 1800),
        preferredMiB: clamp(src.preferredMiB, 15, 5, 100),
        maxMiB: clamp(src.maxMiB, 50, 10, 200),
        cooldownSec: clamp(src.cooldownSec, 30, 5, 600),
        dedupeSec: clamp(src.dedupeSec, 600, 30, 3600),
        concurrency: clamp(src.concurrency, 2, 1, 4),
        queuePerChat: clamp(src.queuePerChat, 2, 0, 5),
        maxActiveChats: clamp(src.maxActiveChats, 4, 1, 16),
        verifyDelivery: src.verifyDelivery !== false,
        recallExpired: src.recallExpired === true,
    };
}
export function createBiliAutoShareQueue(rawCfg = {}) {
    const cfg = normalizeBiliAutoShareConfig(rawCfg);
    const dedupeMap = new Map();
    const cooldownByChat = new Map();
    const activeCountByChat = new Map();
    let globalActive = 0;
    function pruneDedupe(nowMs) {
        const ttl = cfg.dedupeSec * 1000;
        for (const [k, ts] of dedupeMap.entries()) {
            if (nowMs - ts > ttl)
                dedupeMap.delete(k);
        }
    }
    function tryAcquire({ key, isGroup, rawUrl = '', bvid = '', page = 1, nowMs = Date.now(), } = {}) {
        if (isGroup ? !cfg.group : !cfg.private)
            return { accepted: false, reason: 'disabled' };
        const chatKey = String(key || '').trim();
        if (!chatKey)
            return { accepted: false, reason: 'missing_key' };
        pruneDedupe(nowMs);
        const lastCd = cooldownByChat.get(chatKey) || 0;
        if (lastCd > 0 && nowMs - lastCd < cfg.cooldownSec * 1000) {
            return { accepted: false, reason: 'cooldown' };
        }
        const urlKey = rawUrl ? `${chatKey}|url|${String(rawUrl).trim()}` : '';
        const bvKey = bvid ? `${chatKey}|bv|${String(bvid).trim()}|p${Math.max(1, Number(page) || 1)}` : '';
        if ((urlKey && dedupeMap.has(urlKey)) || (bvKey && dedupeMap.has(bvKey))) {
            return { accepted: false, reason: 'duplicate' };
        }
        const chatActive = activeCountByChat.get(chatKey) || 0;
        if (chatActive >= 1 + cfg.queuePerChat) {
            return { accepted: false, reason: 'chat_queue_full' };
        }
        if (globalActive >= cfg.concurrency) {
            return { accepted: false, reason: 'global_concurrency_full' };
        }
        if (!activeCountByChat.has(chatKey) && activeCountByChat.size >= cfg.maxActiveChats) {
            return { accepted: false, reason: 'max_active_chats' };
        }
        if (urlKey)
            dedupeMap.set(urlKey, nowMs);
        if (bvKey)
            dedupeMap.set(bvKey, nowMs);
        cooldownByChat.set(chatKey, nowMs);
        activeCountByChat.set(chatKey, chatActive + 1);
        globalActive += 1;
        return {
            accepted: true,
            release({ failed = false } = {}) {
                globalActive = Math.max(0, globalActive - 1);
                const cur = (activeCountByChat.get(chatKey) || 1) - 1;
                if (cur <= 0)
                    activeCountByChat.delete(chatKey);
                else
                    activeCountByChat.set(chatKey, cur);
                if (failed) {
                    if (urlKey)
                        dedupeMap.delete(urlKey);
                    if (bvKey)
                        dedupeMap.delete(bvKey);
                }
            },
        };
    }
    return { config: cfg, tryAcquire };
}
// ── 17. 自建 SearXNG 搜索与不截坏 JSON 的整条舍弃格式化器 ────────────────────
function canonicalizeResultUrl(raw) {
    try {
        const u = new URL(String(raw || '').trim());
        if (u.protocol !== 'http:' && u.protocol !== 'https:')
            return '';
        if (u.username || u.password)
            return '';
        u.hash = '';
        return u.toString();
    }
    catch {
        return '';
    }
}
export async function searchSearxng({ baseUrl = '', query = '', limit = 8, pageno = 1, timeRange = '', timeoutMs = 15_000, maxResponseKiB = 512, fetchImpl = globalThis.fetch, } = {}) {
    const cleanBase = String(baseUrl || '')
        .trim()
        .replace(/\/+$/, '');
    const q = String(query || '').trim();
    if (!cleanBase || !q)
        return { ok: false, error: 'missing_base_url_or_query', items: [] };
    const cap = Math.max(1, Math.min(20, Math.round(Number(limit) || 8)));
    const page = Math.max(1, Math.min(10, Math.round(Number(pageno) || 1)));
    const url = new URL(`${cleanBase}/search`);
    url.searchParams.set('q', q);
    url.searchParams.set('format', 'json');
    url.searchParams.set('pageno', String(page));
    if (['day', 'week', 'month', 'year'].includes(String(timeRange || '').toLowerCase())) {
        url.searchParams.set('time_range', String(timeRange).toLowerCase());
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), Math.max(1000, Number(timeoutMs) || 15_000));
    try {
        const res = await fetchImpl(url.toString(), {
            method: 'GET',
            redirect: 'error',
            signal: ac.signal,
            headers: { Accept: 'application/json' },
        });
        if (!res.ok)
            return { ok: false, error: `http_${res.status}`, items: [] };
        const text = await res.text();
        const maxBytes = Math.max(32, Number(maxResponseKiB) || 512) * 1024;
        if (Buffer.byteLength(text, 'utf8') > maxBytes) {
            return { ok: false, error: 'response_too_large', items: [] };
        }
        const parsed = JSON.parse(text);
        const seen = new Set();
        const items = [];
        for (const r of Array.isArray(parsed?.results) ? parsed.results : []) {
            const cleanUrl = canonicalizeResultUrl(r?.url);
            if (!cleanUrl || seen.has(cleanUrl) || SENSITIVE_RE.test(cleanUrl))
                continue;
            seen.add(cleanUrl);
            items.push({
                title: String(r?.title || '')
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 140),
                url: cleanUrl,
                snippet: String(r?.content || r?.snippet || '')
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 260),
                engine: String(r?.engine || '')
                    .trim()
                    .slice(0, 32),
                publishedDate: String(r?.publishedDate || '')
                    .trim()
                    .slice(0, 32),
            });
            if (items.length >= cap)
                break;
        }
        return { ok: true, items, provider: 'searxng', pageno: page };
    }
    catch (err) {
        return {
            ok: false,
            error: err && typeof err === 'object' && 'message' in err && err.message
                ? String(err.message)
                : String(err),
            items: [],
        };
    }
    finally {
        clearTimeout(timer);
    }
}
/**
 * 保证输出始终为合法 JSON 的整条舍弃截断器 (17)：装不下的结果整条丢弃并标记 truncated=true。
 */
export function formatBoundedSearchJson(items = [], maxChars = 6000) {
    const cap = Math.max(200, Math.round(Number(maxChars) || 6000));
    const kept = [];
    let truncated = false;
    for (const item of Array.isArray(items) ? items : []) {
        const candidate = JSON.stringify({ results: [...kept, item], truncated: true });
        if (candidate.length > cap) {
            truncated = true;
            break;
        }
        kept.push(item);
    }
    return JSON.stringify({ results: kept, truncated });
}
// ── 18. 按图查出处授权校验与配置 ─────────────────────────────────────────────
export function normalizeReverseImageSearchConfig(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const allowed = Array.isArray(src.allowedEngines)
        ? src.allowedEngines
            .map((e) => String(e || '')
            .trim()
            .toLowerCase())
            .filter((e) => ['saucenao', 'trace_moe', 'ascii2d', 'lens', 'google_vision'].includes(e))
        : ['saucenao', 'trace_moe'];
    return {
        enabled: src.enabled === true,
        allowedEngines: allowed.length > 0 ? allowed : ['saucenao', 'trace_moe'],
        allowPublicUpload: src.allowPublicUpload === true,
        thresholds: {
            saucenao: Math.max(30, Math.min(99, Number(src.thresholds?.saucenao) || 60)),
            trace_moe: Math.max(50, Math.min(99, Number(src.thresholds?.trace_moe) || 90)),
        },
        maxResultsPerEngine: Math.max(1, Math.min(10, Math.round(Number(src.maxResultsPerEngine) || 3))),
        timeoutMs: Math.max(2000, Math.min(30_000, Math.round(Number(src.timeoutMs) || 15_000))),
    };
}
export function evaluateReverseImageSearchAccess({ config = {}, engines = [], } = {}) {
    const cfg = normalizeReverseImageSearchConfig(config);
    if (!cfg.enabled)
        return { allowed: false, reason: 'reverse_image_search_disabled', effectiveEngines: [] };
    const requested = Array.isArray(engines) && engines.length > 0
        ? engines.map((e) => String(e || '')
            .trim()
            .toLowerCase())
        : cfg.allowedEngines;
    const effectiveEngines = requested.filter((e) => {
        if (!cfg.allowedEngines.includes(e))
            return false;
        if (!cfg.allowPublicUpload)
            return false;
        return true;
    });
    if (effectiveEngines.length === 0) {
        return { allowed: false, reason: 'no_authorized_engine', effectiveEngines: [] };
    }
    return { allowed: true, reason: 'ok', effectiveEngines };
}
// ── 19. 多语音频与配对译文校验器 ─────────────────────────────────────────────
export function validateVoiceCaptionPair({ text = '', translation = '', hasVoicePerm = true, hasTextPerm = true, maxChars = 240, } = {}) {
    if (!hasVoicePerm)
        return { ok: false, reason: 'voice_permission_denied' };
    const cleanVoice = String(text || '').trim();
    if (!cleanVoice)
        return { ok: false, reason: 'empty_voice_text' };
    const cleanTrans = String(translation || '').trim();
    if (!cleanTrans)
        return { ok: true, voiceText: cleanVoice, translationText: '' };
    if (!hasTextPerm)
        return { ok: false, reason: 'text_permission_denied_for_caption' };
    if (/\[CQ:[^\]]+\]|<\/?(?:cat-reply|cat-silent|lookup)\b|\|\|/i.test(cleanTrans)) {
        return { ok: false, reason: 'invalid_caption_markup' };
    }
    if (SENSITIVE_RE.test(cleanTrans))
        return { ok: false, reason: 'sensitive_caption_blocked' };
    const limit = Math.max(20, Math.round(Number(maxChars) || 240));
    if (Array.from(cleanTrans).length > limit) {
        return { ok: false, reason: `caption_too_long:${limit}` };
    }
    return { ok: true, voiceText: cleanVoice, translationText: cleanTrans };
}
// ── 20. 按可用能力交集生成提示 + 短点歌表达识别 ──────────────────────────────
export function resolveEffectiveTurnCapabilities({ enabledTools = {}, turnPolicy = null, visibleResources = {}, } = {}) {
    const allowedCats = Array.isArray(turnPolicy?.allowedCategories)
        ? new Set(turnPolicy.allowedCategories)
        : null;
    const actionGated = Boolean(turnPolicy?.enforceActionGate);
    const canAction = (toolFlag, category) => Boolean(toolFlag) && (!actionGated || Boolean(allowedCats && allowedCats.has(category)));
    const stickerCount = Math.max(0, Number(visibleResources?.stickerCount) || 0);
    const refImageCount = Math.max(0, Number(visibleResources?.refImageCount) || 0);
    return {
        canSendSticker: canAction(enabledTools.sendSticker, 'sticker') && stickerCount > 0,
        canSendVoice: canAction(enabledTools.sendVoice, 'voice'),
        canGenerateImage: canAction(enabledTools.generateImage, 'imageGen'),
        canUseRefImages: canAction(enabledTools.generateImage, 'imageGen') && refImageCount > 0,
        canShareMusic: canAction(enabledTools.music, 'music'),
        canPoke: canAction(enabledTools.sendPoke, 'poke'),
    };
}
const SHORT_MUSIC_REQUEST_RE = /(?:^|[\s，,。！？!?])(?:想听|听一?[首曲个]|来一?[首曲]|放一?[首曲]|点一?[首曲]|播一?[首曲])\s*(?:《[^》]{1,36}》|[^\s，,。！？!?]{2,24})/;
const NON_MUSIC_SHORT_EXCLUDE_RE = /不想听|别放|不要放|听你说|听故事|听语音|听声音|听八卦|听你唱/;
export function isShortMusicRequest(text = '') {
    const s = String(text || '').trim();
    if (!s || s.length > 60)
        return false;
    if (NON_MUSIC_SHORT_EXCLUDE_RE.test(s))
        return false;
    return SHORT_MUSIC_REQUEST_RE.test(s);
}
