import { evaluateScopedMcpAccess } from '../v5/turn-access-policy.js';
import { requestSnapshot } from '../v5/routes-sessions-and-live-services.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { getContextGuard, postContextGuardCompact, getPending, postLiveAbort, postSessionReset, } from '../v5/session-controls.js';
import { detectSystemProxy, proxyAwareFetch } from '../system-proxy.js';
import { normalizeContextGuardConfig, resolveEffectiveContextGuard } from '../agy-client.js';
import { parsePlatformKey, validateRouteSessionTarget } from '../platform-key.js';
import { BING_CN_UA, shouldTranslateThinkingText, translateChunkViaClients5, translateChunkViaGoogleApis, translateChunkViaEdgeMs, translateChunkViaYoudaoCn, translateChunkViaMyMemory, runSingleProviderTranslate, } from '../v5/live-translation.js';
import { createModelState, getEngineModel } from '../v5/session-catalog.js';
import { saveSessionModel, postEngineModel, postEngineEffort } from '../v5/session-model-settings.js';
const host = globalThis;
/**
 * 会话映射、上下文护栏、模型/思考强度管理与实时围观 HTTP 路由模块 (src/routes/sessions-and-live.js)
 */
const LIVE_TRANSLATE_CACHE_MAX = 200;
let bingCnSessionCache = null; // { ig, iid, key, token, cookie, expiresAt }
async function fetchBingCnTranslatorSession(fetchFn, { force = false } = {}) {
    const now = Date.now();
    if (!force && bingCnSessionCache && bingCnSessionCache.expiresAt > now) {
        return bingCnSessionCache;
    }
    const page = await fetchFn('https://cn.bing.com/translator', {
        headers: { 'user-agent': BING_CN_UA },
        signal: AbortSignal.timeout(4500),
    });
    if (!page?.ok)
        throw new Error(`bing-cn page HTTP ${page?.status || 'err'}`);
    const html = await page.text();
    const ig = html.match(/IG:"([^"]+)"/)?.[1] || '';
    const params = html.match(/params_AbusePreventionHelper\s*=\s*\[(\d+),"([^"]+)"/) ||
        html.match(/params_RichTranslateHelper\s*=\s*\[(\d+),"([^"]+)"/);
    const iid = html.match(/data-iid="(translator\.\d+)"/)?.[1] || 'translator.5028';
    const rawSetCookie = typeof page.headers?.getSetCookie === 'function' ? page.headers.getSetCookie() : [];
    const cookie = Array.isArray(rawSetCookie)
        ? rawSetCookie
            .map((c) => String(c).split(';')[0])
            .filter(Boolean)
            .join('; ')
        : '';
    if (!ig || !params)
        throw new Error('bing-cn missing token');
    bingCnSessionCache = {
        ig,
        iid,
        key: params[1],
        token: params[2],
        cookie,
        expiresAt: now + 5 * 60_000,
    };
    return bingCnSessionCache;
}
async function translateChunkViaBingCn(chunk, fetchFn) {
    const directFn = fetchFn === proxyAwareFetch ? fetch : fetchFn;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const sess = await fetchBingCnTranslatorSession(directFn, { force: attempt > 0 });
        const url = `https://cn.bing.com/ttranslatev3?isVertical=1&IG=${encodeURIComponent(sess.ig)}&IID=${encodeURIComponent(sess.iid)}.1`;
        const headers = {
            'content-type': 'application/x-www-form-urlencoded',
            'user-agent': BING_CN_UA,
            referer: 'https://cn.bing.com/translator',
            origin: 'https://cn.bing.com',
            ...(sess.cookie ? { cookie: sess.cookie } : {}),
        };
        const res = await directFn(url, {
            method: 'POST',
            headers,
            body: new URLSearchParams({
                fromLang: 'en',
                text: String(chunk || ''),
                to: 'zh-Hans',
                token: sess.token,
                key: sess.key,
            }),
            signal: AbortSignal.timeout(4500),
        });
        if ((res?.status === 401 || res?.status === 403) && attempt === 0) {
            bingCnSessionCache = null;
            continue;
        }
        if (!res?.ok)
            throw new Error(`bing-cn HTTP ${res?.status || 'err'}`);
        const data = await res.json();
        const translated = String(data?.[0]?.translations?.[0]?.text || '').trim();
        if (!translated)
            throw new Error('bing-cn empty translation');
        return translated;
    }
    throw new Error('bing-cn auth retry failed');
}
export async function translateThinkingMultiProvider(text, fetchFn = proxyAwareFetch) {
    const pClients5 = { name: 'clients5', maxChunk: 1200, fn: translateChunkViaClients5 };
    const pGoogleApis = { name: 'googleapis', maxChunk: 1200, fn: translateChunkViaGoogleApis };
    const pEdgeMs = { name: 'edge-ms', maxChunk: 2400, fn: translateChunkViaEdgeMs };
    const pYoudaoCn = { name: 'youdao-cn', maxChunk: 900, fn: translateChunkViaYoudaoCn };
    const pBingCn = { name: 'bing-cn', maxChunk: 900, fn: translateChunkViaBingCn };
    const pMyMemory = { name: 'mymemory', maxChunk: 480, fn: translateChunkViaMyMemory };
    if (fetchFn === proxyAwareFetch) {
        const hasSystemProxy = Boolean(detectSystemProxy()?.proxyUrl);
        const tier1 = hasSystemProxy ? [pClients5, pGoogleApis] : [pClients5, pGoogleApis, pBingCn];
        try {
            return await Promise.any(tier1.map((p) => runSingleProviderTranslate(p, text, fetchFn)));
        }
        catch (cause) {
            fallbackChannel.publish('routes.sessions-and-live:fallback:translateThinkingMultiProvider.any', cause);
        }
        const tier2 = hasSystemProxy ? [pBingCn, pMyMemory] : [pMyMemory];
        try {
            return await Promise.any(tier2.map((p) => runSingleProviderTranslate(p, text, fetchFn)));
        }
        catch (cause) {
            fallbackChannel.publish('routes.sessions-and-live:fallback:translateThinkingMultiProvider.any', cause);
        }
        return { ok: false, text, provider: '' };
    }
    const sequentialProviders = [pClients5, pGoogleApis, pEdgeMs, pBingCn, pYoudaoCn, pMyMemory];
    for (const p of sequentialProviders) {
        try {
            return await runSingleProviderTranslate(p, text, fetchFn);
        }
        catch (cause) {
            fallbackChannel.publish('routes.sessions-and-live:fallback:translateThinkingMultiProvider.runSingleProviderTranslate', cause);
        }
    }
    return { ok: false, text, provider: '' };
}
function reserveLiveStreamSlot() {
    if (!host.__catActiveLiveSseStreams) {
        host.__catActiveLiveSseStreams = new Set();
    }
    const activeStreams = host.__catActiveLiveSseStreams;
    while (activeStreams.size >= 2) {
        const oldest = activeStreams.values().next().value;
        if (!oldest)
            break;
        activeStreams.delete(oldest);
        try {
            oldest.evict();
        }
        catch (cause) {
            fallbackChannel.publish('routes.sessions-and-live:fallback:reserveLiveStreamSlot.evict', cause);
        }
    }
    return activeStreams;
}
function sendLiveStreamHeaders(res) {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'X-Frame-Options': 'DENY',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
    });
    res.flushHeaders?.();
}
function sessionGroupIds(sessions) {
    return Object.keys(sessions)
        .map((k) => parsePlatformKey(k))
        .filter((p) => p && p.kind === 'group' && (!p.explicit || p.platform === 'qq'))
        .map((p) => p.id);
}
/**
 * 创建会话查看、上下文换新护栏、引擎模型管理、实时围观与重置路由处理器。
 * @param {object} ctx - 共享桥接上下文（可变状态一律通过属性读取，不在外层闭包缓存快照）
 */
export function createSessionsAndLiveRoutes(ctx) {
    const models = createModelState(ctx);
    const liveTranslateCache = new Map(); // origText -> { text, provider } (LRU max 200)
    return async function handleSessionsAndLiveRoutes(req, res, url, { readBody, sendJson }) {
        const snapshot = requestSnapshot(ctx);
        const request = { ...snapshot, ...models, req, res, url, readBody, sendJson, liveTranslateCache };
        const { state, isAgyBackend, api, withTimeout, DSH_CONTROL_TIMEOUT_MS, log } = snapshot;
        if (req.method === 'GET' && (url.pathname === '/api/engine/model' || url.pathname === '/api/dsh/model')) {
            return getEngineModel(request);
        }
        if (req.method === 'POST' && (url.pathname === '/api/engine/model' || url.pathname === '/api/dsh/model'))
            return postEngineModel(request);
        if (req.method === 'POST' &&
            (url.pathname === '/api/engine/effort' || url.pathname === '/api/dsh/effort'))
            return postEngineEffort(request);
        if (req.method === 'POST' && url.pathname === '/api/engine/session-model') {
            return saveSessionModel(request);
        }
        const active = matchLiveStatus(request) ?? matchLiveStream(request) ?? matchLiveInjection(request);
        if (active)
            return active;
        if (req.method === 'POST' && url.pathname === '/api/live/translate')
            return postLiveTranslate({ readBody, sendJson, liveTranslateCache, ctx });
        if (req.method === 'POST' && url.pathname === '/api/live/abort')
            return postLiveAbort({
                readBody,
                sendJson,
                ctx,
                state,
                isAgyBackend,
                api,
                withTimeout,
                DSH_CONTROL_TIMEOUT_MS,
                log,
            });
        // ── 后台控制端引导：向指定会话的 DSH agent 投递提醒 ──────────────────
        if (req.method === 'POST' && url.pathname === '/api/console/notify-ai') {
            return notifyAgent(request);
        }
        // ── 重置单个会话映射 ──────────────────────────────────────────────────
        if (req.method === 'POST' && url.pathname === '/api/session/reset')
            return postSessionReset({
                readBody,
                ctx,
                state,
                sendJson,
                withTimeout,
                api,
                DSH_CONTROL_TIMEOUT_MS,
                log,
            });
        return handleSessionList(request);
    };
}
async function handleSessionList(request) {
    const { req, url, ctx, state, isAgyBackend, api, cfg, sendJson, readBody, ROOT, readConfigObject, atomicWriteJson, log, appendActivity, } = request;
    // ── 会话查看与 AstrBot 式上下文定量换新护栏 ─────────────────────────────
    if (req.method === 'GET' && url.pathname === '/api/sessions') {
        let contacts = { friendMap: new Map(), groupMap: new Map() };
        try {
            contacts = await ctx.getMemContactsCached();
            const missingGids = sessionGroupIds(state.sessions);
            await ctx.ensureMissingGroupNames(missingGids);
        }
        catch (cause) {
            fallbackChannel.publish('routes.sessions-and-live:fallback:handleSessionsAndLiveRoutes.getMemContactsCached', cause);
        }
        const overviewCacheRef = { profiles: null };
        const list = [];
        const seenSessionIds = new Set();
        for (const [key, sessionId] of displaySessions(ctx, state.sessions)) {
            seenSessionIds.add(sessionId);
            const ctxStats = isAgyBackend && typeof api.getSessionContextStats === 'function'
                ? api.getSessionContextStats(sessionId)
                : null;
            list.push({
                key,
                sessionId,
                owner: liveKey(ctx, key) === `qq:private:${String(cfg.ownerQQ ?? '')}`,
                ...ctx.resolveSessionDisplayMeta(key, contacts, overviewCacheRef),
                ...(ctxStats ? { context: ctxStats } : {}),
            });
        }
        if (isAgyBackend && typeof api.getLiveStatus === 'function') {
            const liveSessions = api.getLiveStatus()?.sessions ?? [];
            for (const ls of liveSessions) {
                const sid = String(ls?.sessionId || '');
                if (!sid || seenSessionIds.has(sid) || !sid.startsWith('bili-'))
                    continue;
                const ctxStats = typeof api.getSessionContextStats === 'function' ? api.getSessionContextStats(sid) : null;
                list.push({
                    key: sid,
                    sessionId: sid,
                    owner: false,
                    bili: true,
                    ...(ctxStats ? { context: ctxStats } : {}),
                });
            }
        }
        const contextGuard = isAgyBackend && typeof api.getContextGuard === 'function'
            ? api.getContextGuard()
            : normalizeContextGuardConfig(cfg.agy?.contextGuard);
        for (const row of list) {
            if (!row.context)
                continue;
            const effective = resolveEffectiveContextGuard(contextGuard, row.key);
            row.effectiveContextGuard = {
                enabled: effective.enabled,
                maxContextTokens: effective.maxContextTokens,
                maxTurnsPerConv: effective.maxTurnsPerConv,
            };
        }
        sendJson({ sessions: list, contextGuard });
        return true;
    }
    if (url.pathname === '/api/context-guard' && (req.method === 'GET' || req.method === 'POST'))
        return getContextGuard({
            req,
            sendJson,
            isAgyBackend,
            api,
            cfg,
            readBody,
            ROOT,
            readConfigObject,
            atomicWriteJson,
            log,
        });
    if (req.method === 'POST' && url.pathname === '/api/context-guard/compact')
        return postContextGuardCompact({
            req,
            sendJson,
            isAgyBackend,
            api,
            readBody,
            state,
            cfg,
            log,
            appendActivity,
            ctx,
        });
    // ── 挂起审批 / 提问 ───────────────────────────────────────────────────
    if (req.method === 'GET' && url.pathname === '/api/pending')
        return getPending({ ctx, sendJson });
    return false;
}
function displaySessions(ctx, sessions) {
    const result = new Map();
    for (const [source, id] of Object.entries(sessions)) {
        const key = liveKey(ctx, source);
        if (source === key || !result.has(key))
            result.set(key, id);
    }
    return result;
}
function liveKey(ctx, key) {
    if (!/^(?:group|private):/.test(key))
        return key;
    const resolved = ctx.resolveSessionPlatform?.(key);
    return resolved?.ok && resolved.key ? resolved.key : key;
}
function matchLiveStatus(request) {
    const { req, url } = request;
    if (req.method === 'GET' && url.pathname === '/api/live/status') {
        return runLiveStatus(request);
    }
    return undefined;
}
async function runLiveStatus(request) {
    const { url, isAgyBackend, api, ctx, state, sendJson, cfg } = request;
    const key = String(url.searchParams.get('key') ?? '').trim();
    const rawLimit = Number(url.searchParams.get('limit'));
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(500, Math.round(rawLimit)) : 150;
    const rawStatus = isAgyBackend
        ? api.getLiveStatus()
        : { backend: 'dsh', activeTurns: ctx.collectors.size, sessions: [] };
    const history = isAgyBackend ? api.getLiveHistory({ key, limit, resolveKey: k => liveKey(ctx, k) }) : [];
    let contacts = ctx.memContactsCache;
    try {
        ctx.seedContactsCacheFromDisk();
        contacts = await Promise.race([
            ctx.getMemContactsCached(),
            new Promise((resolve) => setTimeout(() => resolve(ctx.memContactsCache), 600)),
        ]);
        const missingGids = sessionGroupIds(state.sessions);
        await Promise.race([
            ctx.ensureMissingGroupNames(missingGids),
            new Promise((resolve) => setTimeout(resolve, 600)),
        ]);
    }
    catch (cause) {
        fallbackChannel.publish('routes.sessions-and-live:fallback:handleSessionsAndLiveRoutes.seedContactsCacheFromDisk', cause);
    }
    const { status, sessionNames } = ctx.buildLiveSessionDisplayPayload(rawStatus, history, contacts);
    sendJson({ ok: true, backend: cfg.backend, status, history, sessionNames });
    return true;
}
function matchLiveStream(request) {
    const { req, url } = request;
    if (req.method === 'GET' && url.pathname === '/api/live/stream') {
        return runLiveStream(request);
    }
    return undefined;
}
async function runLiveStream(request) {
    const { url, sendJson, req, res, isAgyBackend, api, ctx } = request;
    if (url.searchParams.get('v') !== '2') {
        sendJson({ ok: false, error: 'legacy_stream_retired' }, 401);
        return true;
    }
    const key = String(url.searchParams.get('key') ?? '').trim();
    const rawLimit = Number(url.searchParams.get('limit'));
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(500, Math.round(rawLimit)) : 150;
    const activeStreams = reserveLiveStreamSlot();
    req.socket?.setTimeout?.(0);
    res.setTimeout?.(0);
    let closed = false;
    let unsubscribe = null;
    let pingTimer = null;
    let streamRecord = null;
    const cleanup = () => {
        if (closed)
            return;
        closed = true;
        if (streamRecord)
            activeStreams.delete(streamRecord);
        if (pingTimer) {
            clearInterval(pingTimer);
            pingTimer = null;
        }
        if (unsubscribe) {
            try {
                unsubscribe();
            }
            catch (cause) {
                fallbackChannel.publish('routes.sessions-and-live:fallback:cleanup.unsubscribe', cause);
            }
            unsubscribe = null;
        }
    };
    req.on('close', cleanup);
    req.on('aborted', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
    streamRecord = {
        openedAt: Date.now(),
        evict: () => {
            cleanup();
            try {
                res.end();
            }
            catch (cause) {
                fallbackChannel.publish('routes.sessions-and-live:cleanup:evict.end', cause);
            }
        },
    };
    activeStreams.add(streamRecord);
    sendLiveStreamHeaders(res);
    const rawInitStatus = isAgyBackend
        ? api.getLiveStatus()
        : { backend: 'dsh', activeTurns: ctx.collectors.size, sessions: [] };
    const initHistory = isAgyBackend ? api.getLiveHistory({ key, limit, resolveKey: k => liveKey(ctx, k) }) : [];
    let initContacts = ctx.memContactsCache;
    try {
        ctx.seedContactsCacheFromDisk();
        initContacts = await Promise.race([
            ctx.getMemContactsCached(),
            new Promise((resolve) => setTimeout(() => resolve(ctx.memContactsCache), 600)),
        ]);
    }
    catch (cause) {
        fallbackChannel.publish('routes.sessions-and-live:fallback:handleSessionsAndLiveRoutes.seedContactsCacheFromDisk', cause);
    }
    if (closed || res.writableEnded || res.destroyed) {
        cleanup();
        return true;
    }
    const { status: enrichedInitStatus, sessionNames } = ctx.buildLiveSessionDisplayPayload(rawInitStatus, initHistory, initContacts);
    const initPayload = { status: enrichedInitStatus, history: initHistory, sessionNames };
    res.write(`event: init\ndata: ${JSON.stringify(initPayload)}\n\n`);
    if (isAgyBackend && typeof api.subscribeLive === 'function') {
        unsubscribe = api.subscribeLive((entry) => {
            if (closed || res.writableEnded || res.destroyed) {
                cleanup();
                return;
            }
            if (key && entry?.key && liveKey(ctx, entry.key) !== liveKey(ctx, key))
                return;
            try {
                res.write(`event: live\ndata: ${JSON.stringify(entry?.key ? { ...entry, key: liveKey(ctx, entry.key) } : entry)}\n\n`);
            }
            catch {
                cleanup();
            }
        });
    }
    pingTimer = setInterval(() => {
        if (closed || res.writableEnded || res.destroyed) {
            cleanup();
            return;
        }
        try {
            res.write(': ping\n\n');
        }
        catch {
            cleanup();
        }
    }, 15_000);
    return true;
}
function consoleReplyMode(ctx, target, group) {
    if (ctx.currentMode !== 'reserved2')
        return 'legacy';
    const opts = ctx.cfg.socialV2?.fastPath;
    const external = ['gemini-api', 'openai-compat'].includes(ctx.cfg.agy?.backendMode ?? '');
    if (group && (opts?.enabled !== false || external))
        return 'tags';
    const key = ctx.canonicalV2Key?.(target) || target;
    const lease = ctx.activeTurnReadOnlyLeases?.get?.(key);
    const access = evaluateScopedMcpAccess({
        boundKey: key, requestedKey: key, toolName: 'qq_send_message',
        scopedReadOnlyMcp: opts?.scopedReadOnlyMcp ?? 'auto',
        denyWritesWithoutLease: opts?.denyWritesWithoutLease !== false,
        turnPolicy: lease && lease.expiresAt > Date.now() ? lease : null,
    });
    return access.allowed ? 'tools' : 'quiet';
}
function consoleSendGuide(mode, key, header, ctx) {
    const bound = ctx.isCliProcessIdentityBound?.() && !header.includes('【会话令牌】');
    const readGuide = bound ? '若需调用本会话只读工具，参数 key="' + key + '"，可省略 token。' : '';
    if (mode === 'tags')
        return readGuide + '如确需在本群发言，仅输出 <cat-reply>独立正文</cat-reply>，否则输出 <cat-silent/>。由宿主核验并投递一次，不调用发送工具。';
    if (mode === 'quiet')
        return '当前仅供内部参考，保持静默，不调用任何发送工具。';
    if (mode === 'legacy')
        return '如果不需要发言，请不要输出会对外发送的内容。';
    const token = bound ? '，可省略 token' : '并带上会话令牌';
    return '文本不会自动发出。确需发言时仅调用一次 qq_send_message 或 qq_reply，参数 key="' + key + '"' + token + '。';
}
function markSilentNotice(ctx, sessionId) {
    const id = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    const queue = ctx.social.silentTurns;
    queue.set(sessionId, [...(queue.get(sessionId) ?? []), { id, ts: Date.now() }]);
    return () => {
        const next = (queue.get(sessionId) ?? []).filter((x) => x.id !== id);
        if (next.length)
            queue.set(sessionId, next);
        else
            queue.delete(sessionId);
    };
}
function matchLiveInjection(request) {
    const { req, url } = request;
    if (req.method === 'POST' && url.pathname === '/api/live/inject') {
        return runLiveInjection(request);
    }
    return undefined;
}
async function runLiveInjection(request) {
    const { readBody, sendJson, ctx, log, appendActivity, cfg, currentMode, state } = request;
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const textInput = String(body.text ?? '').trim();
    if (!key || !textInput) {
        sendJson({ ok: false, error: 'key 和 text 不能为空' }, 400);
        return true;
    }
    if (textInput.length > 4000) {
        sendJson({ ok: false, error: '指令过长（上限 4000 字）' }, 400);
        return true;
    }
    const logCommand = (session) => {
        const preview = `共 ${textInput.length} 字`;
        log(`控制台实时围观插话 (${session}): ${preview}`);
        appendActivity(`${session} 管理员控制台指令：${preview}`);
    };
    const biliKeyMatch = /^(bili-dm|bili-inbox):(\d{1,20})$/.exec(key);
    if (biliKeyMatch) {
        if (!ctx.dshReady) {
            sendJson({ ok: false, error: '推理引擎当前不可用，请稍后再试' }, 503, { safeError: true });
            return true;
        }
        const promptText = `【管理员控制台指令】\n${textInput}\n\n（以上为管理员从网页控制台向当前 B 站会话 ${key} 下发的实时指令，请立即响应执行；如需发送 B 站私信请调用 bili_send_dm。）`;
        ctx.extensionManager?.interruptReplyDelivery?.();
        await ctx.dispatchBiliWakePrompt(key, promptText, {
            fromAdmin: true,
            promptPreview: `[管理员插话] ${textInput}`,
        });
        logCommand(key);
        sendJson({ ok: true, key });
        return true;
    }
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    const { kind, id, platform } = target;
    const targetKey = target.key || key;
    if (!ctx.modeAllowed(targetKey, kind, id, cfg, currentMode, platform)) {
        sendJson({ ok: false, error: `该会话不在当前模式（${currentMode}）允许范围内` }, 403);
        return true;
    }
    if (!state.sessions[targetKey] && !state.sessions[key] && !ctx.allowed(kind, id, cfg, platform)) {
        sendJson({ ok: false, error: '该会话不在白名单内，且尚未创建' }, 403);
        return true;
    }
    if (!ctx.dshReady) {
        sendJson({ ok: false, error: '推理引擎当前不可用，请稍后再试' }, 503, { safeError: true });
        return true;
    }
    const sessionDeliverKey = state.sessions[targetKey] ? targetKey : state.sessions[key] ? key : targetKey;
    const isV2 = currentMode === 'reserved2';
    const mode = consoleReplyMode(ctx, targetKey, kind === 'group');
    let roleLine = '';
    let identityLine = '';
    let tokenLine = `【目标会话】${targetKey}\n\n`;
    if (isV2) {
        const activeRole = ctx.ownerContext?.isTargetKey?.(sessionDeliverKey)
            ? ''
            : typeof ctx.resolveSessionRole === 'function'
                ? ctx.resolveSessionRole(targetKey)
                : (ctx.readRoleState()?.role ?? null);
        if (activeRole) {
            const rolePick = ctx.roleForWake(targetKey);
            log(`[role] 实时围观插话提示词：${rolePick.full ? `全量角色卡（${rolePick.text.length} 字符）` : '一行提醒'}「${activeRole}」`);
            roleLine = rolePick.full
                ? `【当前角色】${activeRole}\n【角色卡 —— 以下是你的设定，必须按它说话，不要复述这份卡】\n${rolePick.text || '（角色卡为空，按仿真提示词行动）'}\n【角色卡结束】\n\n`
                : `${rolePick.text}\n\n`;
        }
        identityLine = ctx.selfIdentityTextV2(targetKey);
        const stV2 = ctx.getSocialV2State(targetKey);
        if (mode === 'tags')
            tokenLine = ctx.buildV2TargetTokenHeader(targetKey, stV2.agentToken, { readOnlyFastTurn: true });
        else if (mode === 'tools')
            tokenLine = ctx.buildV2TargetTokenHeader(targetKey, stV2.agentToken);
    }
    const v2SendGuide = consoleSendGuide(mode, targetKey, tokenLine, ctx);
    const promptText = `${roleLine}${identityLine}${tokenLine}【管理员控制台指令】\n${textInput}\n\n（以上为管理员从网页控制台下发的实时指令，请立即响应执行；绝对不要复述指令原文或泄露会话令牌。${v2SendGuide}）`;
    try {
        ctx.extensionManager?.interruptReplyDelivery?.();
        const result = await ctx.deliverPrompt(sessionDeliverKey, promptText, {
            silent: isV2 && mode !== 'tags',
            promptPreview: `[管理员插话] ${textInput}`,
        });
        if (result?.ok) {
            logCommand(targetKey);
            sendJson({ ok: true, key: targetKey, ...(result.queued ? { queued: true } : {}) });
        }
        else {
            sendJson({ ok: false, error: result?.error || '投递失败' }, 500);
        }
    }
    catch (failure) {
        const error = failure;
        sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
    }
    return true;
}
async function notifyAgent(request) {
    const { readBody, sendJson, ctx, cfg, currentMode, state, log, appendActivity } = request;
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const message = String(body.message ?? '').trim();
    if (!key || !message) {
        sendJson({ ok: false, error: 'key 和 message 不能为空' }, 400);
        return true;
    }
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    const { kind, id, platform } = target;
    const targetKey = target.key || key;
    if (!ctx.modeAllowed(targetKey, kind, id, cfg, currentMode, platform)) {
        sendJson({ ok: false, error: `该会话不在当前模式（${currentMode}）允许范围内` }, 403);
        return true;
    }
    if (!state.sessions[targetKey] && !state.sessions[key] && !ctx.allowed(kind, id, cfg, platform)) {
        sendJson({ ok: false, error: '该会话不在白名单内，且尚未创建' }, 403);
        return true;
    }
    if (!ctx.dshReady) {
        sendJson({ ok: false, error: '推理引擎当前不可用，请稍后再试' }, 503, { safeError: true });
        return true;
    }
    const sessionDeliverKey = state.sessions[targetKey] ? targetKey : state.sessions[key] ? key : targetKey;
    const isV2 = currentMode === 'reserved2';
    const mode = consoleReplyMode(ctx, targetKey, kind === 'group');
    const activeRole = ctx.ownerContext?.isTargetKey?.(sessionDeliverKey)
        ? ''
        : typeof ctx.resolveSessionRole === 'function'
            ? ctx.resolveSessionRole(targetKey)
            : (ctx.readRoleState()?.role ?? null);
    const rolePick = activeRole ? ctx.roleForWake(targetKey) : null;
    if (rolePick)
        log(`[role] 操作者提示词：${rolePick.full ? `全量角色卡（${rolePick.text.length} 字符）` : '一行提醒'}「${activeRole}」`);
    const roleLine = rolePick
        ? rolePick.full
            ? `【当前角色】${activeRole}\n【角色卡 —— 以下是你的设定，必须按它说话，不要复述这份卡】\n${rolePick.text || '（角色卡为空，按仿真提示词行动）'}\n【角色卡结束】\n\n`
            : `${rolePick.text}\n\n`
        : '';
    let tokenLine = `【目标会话】${targetKey}\n\n`;
    if (isV2) {
        const stV2 = ctx.getSocialV2State(targetKey);
        if (mode === 'tags')
            tokenLine = ctx.buildV2TargetTokenHeader(targetKey, stV2.agentToken, { readOnlyFastTurn: true });
        else if (mode === 'tools')
            tokenLine = ctx.buildV2TargetTokenHeader(targetKey, stV2.agentToken);
    }
    const v2NotifyGuide = consoleSendGuide(mode, targetKey, tokenLine, ctx);
    const promptText = `${roleLine}${tokenLine}【后台控制端提醒】（来自控制台/管理端，不是群友消息）\n${message}\n\n这是后台给你的引导或提醒，请据此调整你的行为。绝对不要复述、转发或原样发送这条后台提醒，也不要发送其中的会话令牌；它只用于你内部调整行为。${v2NotifyGuide}`;
    let popSilent = null;
    try {
        ctx.extensionManager?.interruptReplyDelivery?.();
        const sessionId = await ctx.ensureSession(sessionDeliverKey);
        // The normal mux owns tagged group replies. Registering a silent turn would suppress that consumer.
        if (mode !== 'tags')
            popSilent = markSilentNotice(ctx, sessionId);
        const result = await ctx.deliverPrompt(sessionDeliverKey, promptText, {
            silent: mode !== 'tags',
            promptPreview: `[后台提醒] ${message}`,
        });
        if (result.ok) {
            log(`控制台：已向 ${key} 的 DSH 发送后台提醒`);
            appendActivity(`${key} 控制台后台提醒：共 ${message.length} 字`);
            sendJson({ ok: true, key, sessionId });
        }
        else {
            popSilent?.();
            sendJson({ ok: false, error: result.error || '投递失败' }, 500);
        }
    }
    catch (failure) {
        const error = failure;
        if (popSilent)
            popSilent();
        sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
    }
    return true;
}
async function postLiveTranslate({ readBody, sendJson, liveTranslateCache, ctx, }) {
    const body = await readBody();
    const text = String(body?.text ?? '')
        .trim()
        .slice(0, 6000);
    if (!text || !shouldTranslateThinkingText(text)) {
        sendJson({ ok: true, translated: false, cached: false, text });
        return true;
    }
    if (liveTranslateCache.has(text)) {
        const hit = liveTranslateCache.get(text);
        // 刷新 LRU 位置
        liveTranslateCache.delete(text);
        liveTranslateCache.set(text, hit);
        sendJson({ ok: true, translated: true, cached: true, text: hit.text, provider: hit.provider });
        return true;
    }
    const fetchFn = typeof ctx.fetchImpl === 'function' ? ctx.fetchImpl : proxyAwareFetch;
    const result = await translateThinkingMultiProvider(text, fetchFn);
    if (result.ok && result.text) {
        liveTranslateCache.set(text, { text: result.text, provider: result.provider });
        while (liveTranslateCache.size > LIVE_TRANSLATE_CACHE_MAX) {
            const oldest = liveTranslateCache.keys().next().value;
            if (oldest === undefined)
                break;
            liveTranslateCache.delete(oldest);
        }
        sendJson({
            ok: true,
            translated: true,
            cached: false,
            text: result.text,
            provider: result.provider,
        });
        return true;
    }
    sendJson({ ok: true, translated: false, cached: false, text, fallback: true });
    return true;
}
export { shouldTranslateThinkingText };
