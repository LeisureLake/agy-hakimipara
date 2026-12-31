import { isRecord, DEFAULT_QZONE_CONFIG, cleanShortText, normalizeQzoneUinList, normalizeQzoneActiveHours, parseQzoneJsonp, isAllowedQzoneImagePath } from './qzone-content.js';
import path from 'node:path';
import os from 'node:os';
import { createQzoneLedger } from './qzone-ledger.js';
import { createQzoneBrowseHistory } from '../qzone-browse-history.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import { evaluateReplyGuard } from './reply-output-guard.js';
import { SENSITIVE_RE } from '../sensitive.js';
const clampInt = (v, def, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
};
function normalizeBrowseSettings(src, base) {
    return {
        autoBrowseEnabled: src.autoBrowseEnabled !== undefined ? src.autoBrowseEnabled === true : base.autoBrowseEnabled === true,
        friendFilterMode: ['all', 'whitelist', 'blacklist'].includes(String(src.friendFilterMode ?? base.friendFilterMode ?? 'all')
            .trim()
            .toLowerCase())
            ? String(src.friendFilterMode ?? base.friendFilterMode ?? 'all')
                .trim()
                .toLowerCase()
            : 'all',
        friendWhitelist: src.friendWhitelist !== undefined
            ? normalizeQzoneUinList(src.friendWhitelist)
            : normalizeQzoneUinList(base.friendWhitelist),
        friendBlacklist: src.friendBlacklist !== undefined
            ? normalizeQzoneUinList(src.friendBlacklist)
            : normalizeQzoneUinList(base.friendBlacklist),
        browseActiveHours: normalizeQzoneActiveHours(src.browseActiveHours ?? base.browseActiveHours, DEFAULT_QZONE_CONFIG.browseActiveHours),
        browseMinIntervalMin: (() => {
            return clampInt(src.browseMinIntervalMin ?? base.browseMinIntervalMin, DEFAULT_QZONE_CONFIG.browseMinIntervalMin, 5, 720);
        })(),
        browseMaxIntervalMin: (() => {
            const minV = clampInt(src.browseMinIntervalMin ?? base.browseMinIntervalMin, DEFAULT_QZONE_CONFIG.browseMinIntervalMin, 5, 720);
            return Math.max(minV, clampInt(src.browseMaxIntervalMin ?? base.browseMaxIntervalMin, DEFAULT_QZONE_CONFIG.browseMaxIntervalMin, 5, 1440));
        })(),
        browseBatchSize: clampInt(src.browseBatchSize ?? base.browseBatchSize, DEFAULT_QZONE_CONFIG.browseBatchSize, 1, 15),
        interactStrategy: ['like_only', 'like_and_comment'].includes(String(src.interactStrategy ?? base.interactStrategy ?? 'like_and_comment')
            .trim()
            .toLowerCase())
            ? String(src.interactStrategy ?? base.interactStrategy ?? 'like_and_comment')
                .trim()
                .toLowerCase()
            : 'like_and_comment',
        fallbackLikeOnAuxError: src.fallbackLikeOnAuxError !== undefined
            ? src.fallbackLikeOnAuxError === true
            : base.fallbackLikeOnAuxError === true,
        commentProbability: (() => {
            const rawP = Number(src.commentProbability ?? base.commentProbability ?? DEFAULT_QZONE_CONFIG.commentProbability);
            return Number.isFinite(rawP)
                ? Math.min(1, Math.max(0, Math.round(rawP * 100) / 100))
                : DEFAULT_QZONE_CONFIG.commentProbability;
        })(),
        recordSightingsToSharedMemory: src.recordSightingsToSharedMemory !== undefined
            ? src.recordSightingsToSharedMemory !== false
            : base.recordSightingsToSharedMemory !== false,
        replyToCommentsEnabled: src.replyToCommentsEnabled !== undefined
            ? src.replyToCommentsEnabled === true
            : base.replyToCommentsEnabled === true,
        maxRepliesPerFeed: clampInt(src.maxRepliesPerFeed ?? base.maxRepliesPerFeed, DEFAULT_QZONE_CONFIG.maxRepliesPerFeed, 1, 5),
    };
}
function publicMaterialOption(value) {
    return typeof value === 'boolean' ? { postPublic: value } : {};
}
function mediaPolicy(src, base) {
    return {
        ...((src.postAgent ?? base.postAgent) === true ? { postAgent: true } : {}),
        ...((src.postNativeImage ?? base.postNativeImage) === true ? { postNativeImage: true } : {}),
        ...((src.postGalleryFallback === undefined ? base.postGalleryFallback : src.postGalleryFallback) === true
            ? { postGalleryFallback: true } : {}),
        ...((src.postSchedule ?? base.postSchedule) === false ? { postSchedule: false } : {}),
        ...publicMaterialOption(src.postPublic ?? base.postPublic),
        ...((src.browseVision ?? base.browseVision) === true ? { browseVision: true } : {}),
        ...((src.browseMain ?? base.browseMain) === true ? { browseMain: true } : {}),
    };
}
export function normalizeQzoneConfig(raw = {}, prev = DEFAULT_QZONE_CONFIG) {
    const src = isRecord(raw) ? raw : {};
    const base = isRecord(prev) ? prev : DEFAULT_QZONE_CONFIG;
    const rawMode = String(src.cookieMode ?? base.cookieMode ?? 'onebot')
        .trim()
        .toLowerCase();
    const cookieMode = ['onebot', 'manual', 'webhook'].includes(rawMode) ? rawMode : 'onebot';
    let manualCookie = String(base.manualCookie || '');
    if (typeof src.manualCookie === 'string') {
        const trimmed = src.manualCookie.trim();
        if (trimmed !== '******') {
            manualCookie = trimmed.replace(/[\r\n]+/g, ' ').slice(0, 4096);
        }
    }
    let webhookUrl = String(src.webhookUrl ?? base.webhookUrl ?? '')
        .trim()
        .slice(0, 500);
    if (webhookUrl) {
        try {
            const u = new URL(webhookUrl);
            if (u.protocol !== 'http:' && u.protocol !== 'https:')
                webhookUrl = '';
        }
        catch {
            webhookUrl = '';
        }
    }
    return {
        enabled: src.enabled !== undefined ? src.enabled === true : base.enabled === true,
        cookieMode,
        manualCookie,
        webhookUrl,
        dailyPostLimit: clampInt(src.dailyPostLimit ?? base.dailyPostLimit, DEFAULT_QZONE_CONFIG.dailyPostLimit, 1, 20),
        minPostIntervalMin: clampInt(src.minPostIntervalMin ?? base.minPostIntervalMin, DEFAULT_QZONE_CONFIG.minPostIntervalMin, 0, 1440),
        dailyInteractLimit: clampInt(src.dailyInteractLimit ?? base.dailyInteractLimit, DEFAULT_QZONE_CONFIG.dailyInteractLimit, 1, 100),
        allowAutoSchedulePost: src.allowAutoSchedulePost !== undefined
            ? src.allowAutoSchedulePost === true
            : base.allowAutoSchedulePost === true,
        ...mediaPolicy(src, base),
        autoPostHour: clampInt(src.autoPostHour ?? base.autoPostHour, DEFAULT_QZONE_CONFIG.autoPostHour, 0, 23),
        linkStudioSelfie: src.linkStudioSelfie !== undefined ? src.linkStudioSelfie !== false : base.linkStudioSelfie !== false,
        postImageMode: (() => {
            const allowed = new Set(['dynamic', 'gallery', 'selfie', 'none']);
            const rawVal = String(src.postImageMode ?? '')
                .trim()
                .toLowerCase();
            if (allowed.has(rawVal))
                return rawVal;
            if (src.linkStudioSelfie === false && !rawVal)
                return 'none';
            const baseVal = String(base.postImageMode ?? '')
                .trim()
                .toLowerCase();
            return allowed.has(baseVal) ? baseVal : DEFAULT_QZONE_CONFIG.postImageMode;
        })(),
        ...normalizeBrowseSettings(src, base),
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
    if (!str)
        return 0;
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
            if (eq <= 0)
                continue;
            const k = part.slice(0, eq).trim();
            const v = part.slice(eq + 1).trim();
            if (k && v)
                map.set(k, v);
        }
    }
    const pSkey = map.get('p_skey') || '';
    const skey = map.get('skey') || '';
    const rawUin = map.get('p_uin') || map.get('uin') || String(fallbackUin || '').trim();
    const uin = String(rawUin || '')
        .replace(/^[oO]0*/, '')
        .replace(/\D/g, '');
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
    if (!map.has('uin'))
        map.set('uin', `o${uin}`);
    if (pSkey && !map.has('p_uin'))
        map.set('p_uin', `o${uin}`);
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
function formatStatus({ getSelfUserId, getLedgerSummary }, cfg, creds, nowMs) {
    return {
        config: maskQzoneConfig(cfg),
        mcpToolActive: Boolean(cfg.enabled),
        credential: creds
            ? {
                ready: Boolean(creds.ok),
                uin: creds.uin || '',
                mode: creds.mode || cfg.cookieMode,
                source: creds.source || '',
                hasPskey: Boolean(creds.hasPskey),
            }
            : {
                ready: Boolean(cfg.cookieMode === 'webhook' && cfg.webhookUrl),
                uin: String(getSelfUserId() || '').replace(/\D/g, ''),
                mode: cfg.cookieMode,
                source: 'unchecked',
                hasPskey: false,
            },
        ledger: getLedgerSummary(nowMs),
    };
}
function createAccountContext(deps) {
    const { getConfig, getBot, getSelfUserId, rememberProtectedCredential } = deps;
    const { rootDir, stateDir, effectiveStateDir } = deps;
    const { hasKnownTokenFragment, log, getHistorySecrets } = deps;
    let cachedCreds = null;
    let cachedCredsAt = 0;
    const browseHistory = stateDir || rootDir
        ? createQzoneBrowseHistory({
            stateDir: effectiveStateDir,
            ...(hasKnownTokenFragment ? { hasKnownTokenFragment } : {}),
            log,
            getSecrets() {
                const value = getConfig();
                const cfg = isRecord(value) ? value : {};
                const manual = typeof cfg.manualCookie === 'string' ? parseQzoneCookieString(cfg.manualCookie).tokens : [];
                return [
                    ...(getHistorySecrets?.() || []).filter((s) => typeof s === 'string'),
                    ...manual,
                    ...(cachedCreds?.tokens || []),
                    String(cfg.webhookUrl || ''),
                ];
            },
        })
        : null;
    function invalidateCookieCache() {
        cachedCreds = null;
        cachedCredsAt = 0;
    }
    function protectTokens(tokens = []) {
        if (typeof rememberProtectedCredential !== 'function')
            return;
        for (const tok of tokens) {
            if (typeof tok === 'string' && tok.length >= 10) {
                try {
                    rememberProtectedCredential(tok);
                }
                catch (cause) {
                    fallbackChannel.publish('qzone-client:fallback:protectTokens.rememberProtectedCredential', cause);
                }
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
            return {
                ok: true,
                mode: 'webhook',
                webhookUrl: cfg.webhookUrl,
                uin: String(getSelfUserId() || '').replace(/\D/g, ''),
            };
        }
        const now = Date.now();
        if (!forceRefresh &&
            cachedCreds &&
            cachedCreds.ok &&
            cachedCreds.mode === cfg.cookieMode &&
            now - cachedCredsAt < 10 * 60_000) {
            return cachedCreds;
        }
        const fallbackUin = String(getSelfUserId() || '').replace(/\D/g, '');
        if (cfg.cookieMode === 'manual') {
            const parsed = parseQzoneCookieString(cfg.manualCookie, fallbackUin);
            if (!parsed.ok) {
                return {
                    ok: false,
                    mode: 'manual',
                    error: '手动填写的 QQ 空间 Cookie 缺少有效的 uin 或 p_skey/skey',
                };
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
                    if (!isRecord(res))
                        continue;
                    const rawCookies = String(res.cookies || (isRecord(res.data) && res.data.cookies) || '').trim();
                    if (rawCookies) {
                        const parsed = parseQzoneCookieString(rawCookies, fallbackUin);
                        if (parsed.ok) {
                            protectTokens(parsed.tokens);
                            cachedCreds = { ...parsed, mode: 'onebot', source: `onebot:${domain}` };
                            cachedCredsAt = now;
                            return cachedCreds;
                        }
                    }
                }
                catch (err) {
                    onebotErr = String(err instanceof Error ? err.message : String(err)).slice(0, 140);
                }
            }
        }
        else {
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
    async function getStatusSnapshot({ verifyCookie = false } = {}, nowMs = Date.now()) {
        const cfg = normalizeQzoneConfig(getConfig());
        const creds = verifyCookie
            ? await resolveCredentials({ forceRefresh: false })
            : cachedCreds && cachedCreds.ok
                ? cachedCreds
                : null;
        return formatStatus(deps, cfg, creds, nowMs);
    }
    return { resolveCredentials, invalidateCookieCache, getStatusSnapshot, browseHistory };
}
export function createQzoneServices({ rootDir = '', codeRoot = '', stateDir = '', getConfig = () => DEFAULT_QZONE_CONFIG, getBot = () => null, getSelfUserId = () => '', fetchImpl = fetch, hasKnownTokenFragment = null, rememberProtectedCredential = null, getHistorySecrets, atomicWriteJson = null, log = () => { }, } = {}) {
    const effectiveStateDir = stateDir || (rootDir ? path.join(rootDir, 'state') : os.tmpdir());
    const storePath = path.join(effectiveStateDir, 'qzone-state.json');
    const account = createAccountContext({
        getConfig,
        getBot,
        getSelfUserId,
        rememberProtectedCredential,
        getLedgerSummary: (now) => ledger.getLedgerSummary(now),
        rootDir,
        stateDir,
        effectiveStateDir,
        hasKnownTokenFragment,
        log,
        getHistorySecrets,
    });
    const ledger = createQzoneLedger({ storePath, atomicWriteJson, getSelfUserId, log });
    const { invalidateCookieCache } = account;
    const { buildQzoneHeaders, uploadSingleImageToQzone, validateOutboundQzoneText, callWebhookGateway } = createGatewayRequest({ rootDir, codeRoot, fetchImpl, hasKnownTokenFragment });
    const QZONE_PROXY_BASE = 'https://user.qzone.qq.com/proxy/domain';
    async function postQzoneForm(cgiPath, creds, formObj, requireAck = false) {
        const targetUrl = `${QZONE_PROXY_BASE}/${cgiPath}?g_tk=${creds.gtk}`;
        const resp = await fetchImpl(targetUrl, {
            method: 'POST',
            headers: {
                ...buildQzoneHeaders(creds),
                'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            },
            body: new URLSearchParams(formObj).toString(),
            signal: AbortSignal.timeout(15_000),
        });
        const parsed = parseQzoneJsonp(await resp.text());
        const code = Number(parsed?.code ?? 0);
        const paused = code === -10001 || /验证|频繁|安全/.test(String(parsed?.message || ''));
        if (requireAck &&
            !paused &&
            (resp.status === 408 ||
                resp.status >= 500 ||
                (resp.ok && (parsed?.code == null || !Number.isFinite(code))))) {
            throw new Error('QQ 空间未确认互动结果');
        }
        if (code === -3000)
            invalidateCookieCache();
        return { ok: Boolean(resp.ok && code === 0 && !(requireAck && paused)), code, parsed, paused };
    }
    return {
        rootDir,
        codeRoot,
        getConfig,
        fetchImpl,
        log,
        normalizeQzoneConfig,
        QZONE_PROXY_BASE,
        ...ledger,
        ...account,
        buildQzoneHeaders,
        uploadSingleImageToQzone,
        validateOutboundQzoneText,
        callWebhookGateway,
        postQzoneForm,
    };
}
function createGatewayRequest({ rootDir, codeRoot, fetchImpl, hasKnownTokenFragment, }) {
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
        const buf = await fs.promises.readFile(path.resolve(filePath));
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
        if (!cleaned)
            return { ok: false, text: '', error: '内容不能为空' };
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
        if (requireAck &&
            (resp.status === 408 || resp.status >= 500 || (resp.ok && typeof json?.ok !== 'boolean'))) {
            throw new Error('Webhook 未确认互动结果');
        }
        if (!resp.ok || json?.ok === false) {
            return {
                ok: false,
                error: cleanShortText(json?.error || json?.message || `Webhook HTTP ${resp.status}`, 160),
            };
        }
        return { ok: true, ...(json && typeof json === 'object' ? json : {}) };
    }
    return { buildQzoneHeaders, uploadSingleImageToQzone, validateOutboundQzoneText, callWebhookGateway };
}
