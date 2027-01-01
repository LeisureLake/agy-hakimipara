/**
 * QQ 空间（Qzone）物理级分组热插拔管理与智能体代理路由 (src/routes/qzone.js)
 *
 * - POST /api/qzone/agent/action : 供按需物理暴露的单工具 `qq_qzone` 调用（强制校验物理总开关、会话身份与 `postQzone` 动作权限）
 * - GET  /api/qzone/status       : 控制台读取脱敏配置、凭据就绪状态与今日配额账本
 * - POST /api/qzone/config       : 保存配置并在物理总开关切换时自动触发 `RefreshMcpServers` 热插拔
 * - POST /api/qzone/test-cookie  : 一键检测 OneBot / 手动空间 Cookie 连通性与 `g_tk`
 * - POST /api/qzone/action       : 控制台手动测试读取动态、发说说、删说说或触发一次日常自主说说
 * - GET /api/qzone/browse-history 与 /detail、POST /clear：控制台查看和清空独立巡检历史
 * - POST /api/qzone/clear-pause  : 解除风控熔断暂停
 */
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { updateConfigSection } from '../v5/atomic-json-writer.js';
import { refreshClientLsOnebotMcp } from '../client-ls-runner.js';
import { maskQzoneConfig, normalizeQzoneConfig } from '../qzone-client.js';
import { safeFetchBuffer, looksLikeImageBuffer } from '../safe-fetch.js';
import { mimeFromBuffer } from '../v5/media-formats.js';
const PHOTO_LIMIT = 1024 * 1024;
const photoId = (src) => createHash('sha256').update(src).digest('hex');
import { allowPhotoHost, qzoneCliOnly } from '../v5/qzone-media.js';
// 详情返回后，重新脱敏可能让配图下标变化。只按标识核对仍可见的 URL，不接受客户端指定地址。
async function historyPhoto(history, params, fetchImage) {
    const runId = params.get('runId');
    const item = params.get('item');
    const imageId = params.get('imageId');
    if (!runId || !item || !imageId || !/^(?:\d|1\d)$/.test(item) || !/^[a-f0-9]{64}$/.test(imageId))
        return null;
    const generation = history.generation;
    const src = history.detail(runId)?.items[Number(item)]?.imageUrls.find((url) => photoId(url) === imageId);
    if (!src)
        return null;
    const url = new URL(src);
    if (url.protocol !== 'https:' || url.port || !allowPhotoHost(url.hostname))
        return null;
    const { buffer } = await fetchImage(src, PHOTO_LIMIT, {
        requireImage: true,
        httpsOnly: true,
        allowPorts: [443],
        allowHostname: allowPhotoHost,
        directOnly: true,
        followRedirects: false,
        signal: AbortSignal.timeout(8000),
    });
    if (generation !== history.generation ||
        !history.detail(runId)?.items[Number(item)]?.imageUrls.includes(src) ||
        !Buffer.isBuffer(buffer) ||
        buffer.length > PHOTO_LIMIT ||
        !looksLikeImageBuffer(buffer))
        return null;
    return `data:${mimeFromBuffer(buffer)};base64,${buffer.toString('base64')}`;
}
// Use the bridge's resolved path only. No request-supplied path, CLI launch or credential probe.
async function qzoneEngineStatus(ctx) {
    const agy = (ctx.getCfg?.() ?? ctx.cfg)?.agy;
    if (!qzoneCliOnly(agy))
        return { cliOnly: false, cliMedia: true };
    const file = agy.binaryPath;
    const root = ctx.ROOT || '';
    const cliMedia = isAbsolute(root) && typeof file === 'string' && isAbsolute(file)
        && await stat(root).then(info => info.isDirectory(), () => false)
        && await stat(file).then(info => info.isFile(), () => false);
    return { cliOnly: true, cliMedia };
}
export function createQzoneRoutes(ctx) {
    // 只保留手动请求与历史轮次的短期关联，不保留动态、模型输出或整份互动结果。
    const receipts = new Map();
    return async function handleQzoneRoutes(req, _res, url, { readBody, sendJson }) {
        if (!url?.pathname?.startsWith('/api/qzone/')) {
            return false;
        }
        const qzoneClient = ctx?.qzoneClient;
        if (!qzoneClient) {
            sendJson({ ok: false, error: 'QQ 空间客户端尚未初始化' }, 503, { safeError: true });
            return true;
        }
        const liveCfg = typeof ctx.getCfg === 'function' ? ctx.getCfg() : ctx.cfg || {};
        const qCfg = normalizeQzoneConfig(liveCfg?.qzone);
        function publicResult(action, out) {
            if (!out || !['auto_browse_now', 'list_friend_feeds', 'friend_feeds'].includes(action))
                return out;
            return qzoneClient.browseHistory?.redactResult?.(out) ?? out;
        }
        // ── 1. 智能体 / MCP 代理接口 (/api/qzone/agent/action) ───────────────────
        const input = {
            ctx,
            req,
            url,
            readBody,
            sendJson,
            qCfg,
            qzoneClient,
            receipts,
            publicResult,
        };
        if (req.method === 'POST' && url.pathname === '/api/qzone/agent/action')
            return postQzoneAgentAction(input);
        // ── 2. 以下管理端接口严禁智能体越权访问 ─────────────────────────────────
        if (req.headers['x-agent-call'] !== undefined || req.headers['x-agent-token'] !== undefined) {
            sendJson({ ok: false, error: 'QQ 空间管理接口仅控制台管理员可用' }, 403, { safeError: true });
            return true;
        }
        const historyPath = '/api/qzone/browse-history';
        if (url.pathname === historyPath || url.pathname.startsWith(historyPath + '/')) {
            _res?.setHeader?.('Cache-Control', 'no-store');
            const history = qzoneClient.browseHistory;
            if (!history) {
                sendJson({ ok: false, error: '空间浏览历史尚未初始化' }, 503, { safeError: true });
                return true;
            }
            try {
                if (req.method === 'GET' && url.pathname === historyPath) {
                    const { searchParams } = url;
                    const browse = ctx.runAutonomousQzoneBrowse || qzoneClient.runAutonomousBrowse;
                    const requestId = searchParams.get('requestId');
                    const listing = history.list({
                        limit: searchParams.get('limit') ?? 15,
                        includeRaw: searchParams.get('includeRaw') === '1',
                        summaryOnly: searchParams.get('summaryOnly') === '1',
                    });
                    sendJson({
                        ok: true,
                        running: Boolean(browse?.isRunning?.()),
                        ...listing,
                        ...(requestId ? { receipt: receipts.get(requestId) ?? null } : {}),
                    });
                }
                else if (req.method === 'GET' && url.pathname === historyPath + '/detail') {
                    const runId = url.searchParams.get('runId');
                    const run = runId && history.detail(runId);
                    if (run) {
                        const items = run.items.map((item) => ({ ...item, imageIds: item.imageUrls.map(photoId) }));
                        sendJson({ ok: true, run: { ...run, items } });
                    }
                    else
                        sendJson({ ok: false, error: runId ? '记录已清空或过期' : '缺少轮次 ID' }, runId ? 404 : 400, {
                            safeError: true,
                        });
                }
                else if (req.method === 'GET' && url.pathname === historyPath + '/image') {
                    const image = await historyPhoto(history, url.searchParams, ctx.safeFetchBuffer || safeFetchBuffer).catch(() => null);
                    if (image)
                        sendJson({ ok: true, image });
                    else
                        sendJson({ ok: false, error: '配图不可用' }, 404, { safeError: true });
                }
                else if (req.method === 'POST' && url.pathname === historyPath + '/clear') {
                    history.clear();
                    receipts.clear();
                    sendJson({ ok: true });
                }
                else {
                    sendJson({ ok: false, error: '不支持的历史操作' }, 405, { safeError: true });
                }
            }
            catch {
                sendJson({ ok: false, error: '空间浏览历史读写失败' }, 500, { safeError: true });
            }
            return true;
        }
        if (req.method === 'GET' && url.pathname === '/api/qzone/status') {
            const verify = url.searchParams.get('verify') === '1';
            const snap = await qzoneClient.getStatusSnapshot({ verifyCookie: verify });
            sendJson({ ok: true, ...snap, ...await qzoneEngineStatus(ctx) });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/qzone/config')
            return postQzoneConfig(input);
        if (req.method === 'POST' && url.pathname === '/api/qzone/test-cookie')
            return postQzoneTestCookie(input);
        if (req.method === 'POST' && url.pathname === '/api/qzone/clear-pause') {
            const out = qzoneClient.clearLedgerPause();
            sendJson(out);
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/qzone/action')
            return postQzoneAction(input);
        return false;
    };
}
async function postQzoneAgentAction({ qCfg, sendJson, readBody, req, ctx, qzoneClient, publicResult, }) {
    if (!qCfg.enabled) {
        sendJson({ ok: false, error: '物理关闭拦截：QQ 空间功能总开关已在控制台关闭' }, 403, {
            safeError: true,
        });
        return true;
    }
    const body = await readBody();
    const action = String(body?.action || 'status')
        .trim()
        .toLowerCase();
    const rawTok = req.headers['x-agent-token'] !== undefined
        ? String(req.headers['x-agent-token'] || '').trim()
        : body?.token
            ? String(body.token).trim()
            : null;
    let callerKind = 'console';
    let sessionKey = '';
    let groupId = '';
    if (rawTok !== null) {
        if (typeof ctx.resolveAgentTokenIdentity !== 'function') {
            sendJson({ ok: false, error: '未授权：会话令牌解析不可用' }, 403, { safeError: true });
            return true;
        }
        const ident = ctx.resolveAgentTokenIdentity(rawTok);
        const allowedSession = Boolean(ident?.valid &&
            (ident.kind === 'qq-owner' || ident.kind === 'qq-other' || ident.kind === 'bili-owner-dm'));
        if (!ident || !allowedSession) {
            sendJson({ ok: false, error: '未授权：当前会话令牌无权访问 QQ 空间工具' }, 403, {
                safeError: true,
            });
            return true;
        }
        callerKind = ident.kind;
        sessionKey = String(ident.key || '');
        const gm = /^(?:qq:)?group:(\d+)$/i.exec(sessionKey);
        if (gm)
            groupId = gm[1];
    }
    else if (req.headers['x-agent-call'] !== undefined) {
        const okDesktop = Boolean(typeof ctx.verifyDesktopOwnerCall === 'function' && ctx.verifyDesktopOwnerCall(req));
        if (!okDesktop) {
            sendJson({ ok: false, error: '未授权：桌面直连调用校验未通过' }, 403, { safeError: true });
            return true;
        }
        callerKind = 'desktop-owner';
    }
    const isOwnerCaller = callerKind === 'qq-owner' ||
        callerKind === 'bili-owner-dm' ||
        callerKind === 'desktop-owner' ||
        callerKind === 'console';
    const actorRole = isOwnerCaller ? 'owner' : 'autonomous';
    const isPublishAction = action === 'publish' || action === 'post';
    if (ctx.botPermissions && typeof ctx.botPermissions.evaluate === 'function') {
        const isWriteAction = ['publish', 'post', 'like', 'comment', 'delete'].includes(action);
        if (isWriteAction || !isOwnerCaller) {
            const perm = ctx.botPermissions.evaluate({
                action: 'postQzone',
                actorRole,
                groupId,
                sessionKey,
            });
            if (!perm.allowed) {
                sendJson({ ok: false, error: perm.reason || '动作权限矩阵已禁止当前会话执行 QQ 空间操作' }, 403, {
                    safeError: true,
                });
                return true;
            }
        }
    }
    else if (!isOwnerCaller) {
        sendJson({ ok: false, error: '安全限制：非主人会话默认禁止操作 QQ 空间' }, 403, {
            safeError: true,
        });
        return true;
    }
    let publishBody = body;
    if (isPublishAction && typeof ctx.resolveDynamicQzoneImages === 'function') {
        const hasExplicitImgs = Array.isArray(body.imagePaths) && body.imagePaths.length > 0;
        const explicitPrompt = String(body.imagePrompt || '').trim();
        if (!hasExplicitImgs && (explicitPrompt || ['dynamic', 'gallery', 'selfie'].includes(qCfg.postImageMode))) {
            const dynImgs = await ctx
                .resolveDynamicQzoneImages({
                qCfg,
                content: String(body.content || ''),
                imagePrompt: explicitPrompt,
                forceDynamic: Boolean(explicitPrompt),
            })
                .catch(() => []);
            if (dynImgs.length > 0)
                publishBody = { ...body, imagePaths: dynImgs };
        }
    }
    const out = await qzoneClient.executeAction({
        ...publishBody,
        action,
        actorRole,
        isAutonomous: !isOwnerCaller,
    });
    if (out?.ok && isPublishAction) {
        ctx.appendActivity?.(`QQ 空间发布说说：${String(out.content || '').slice(0, 40)}`);
    }
    sendJson(publicResult(action, out), out?.ok ? 200 : out?.statusCode || 400, { safeError: true });
    return true;
}
async function postQzoneConfig({ readBody, ctx, qzoneClient, sendJson }) {
    const body = await readBody();
    const incoming = body && typeof body.config === 'object' && body.config ? body.config : body;
    const { previous: prev, next } = updateConfigSection(ctx, 'qzone', normalizeQzoneConfig, base => normalizeQzoneConfig(incoming, normalizeQzoneConfig(base)));
    if (prev.cookieMode !== next.cookieMode || prev.manualCookie !== next.manualCookie) {
        qzoneClient.invalidateCookieCache();
    }
    ctx.syncQzoneAutoScheduler?.();
    let mcpRefresh = null;
    if (prev.enabled !== next.enabled) {
        ctx.appendActivity?.(next.enabled
            ? '控制台已开启 QQ 空间热插拔模块（已动态挂载单工具 qq_qzone）'
            : '控制台已物理关闭 QQ 空间模块（已卸载 qq_qzone，0 Schema 占用）');
        mcpRefresh = await refreshClientLsOnebotMcp({
            fetchImpl: ctx.fetchImpl || fetch,
            log: ctx.log || (() => { }),
        }).catch(() => ({ ok: false }));
    }
    const snap = await qzoneClient.getStatusSnapshot({ verifyCookie: false });
    sendJson({
        ok: true,
        ...snap,
        ...await qzoneEngineStatus(ctx),
        config: maskQzoneConfig(next),
        mcpRefreshed: Boolean(mcpRefresh?.ok),
    });
    return true;
}
async function postQzoneTestCookie({ qzoneClient, sendJson, qCfg }) {
    const creds = await qzoneClient.resolveCredentials({ forceRefresh: true });
    sendJson({
        ok: Boolean(creds?.ok),
        uin: creds?.uin || '',
        mode: creds?.mode || qCfg.cookieMode,
        source: creds?.source || '',
        hasPskey: Boolean(creds?.hasPskey),
        ...(creds?.ok ? {} : { error: creds?.error || '获取空间 Cookie 失败' }),
    }, creds?.ok ? 200 : 400, { safeError: true });
    return true;
}
async function postQzoneAction({ readBody, ctx, sendJson, qzoneClient, receipts, publicResult }) {
    const body = await readBody();
    const action = String(body?.action || '')
        .trim()
        .toLowerCase();
    if (action === 'auto_post_now') {
        if (typeof ctx.runAutonomousQzonePost !== 'function') {
            sendJson({ ok: false, error: '日常日程联动自主说说执行器未就绪' }, 400, { safeError: true });
            return true;
        }
        const out = await ctx.runAutonomousQzonePost({ force: true });
        sendJson(out, out?.ok ? 200 : 400, { safeError: true });
        return true;
    }
    if (action === 'auto_browse_now') {
        const browseFn = ctx.runAutonomousQzoneBrowse || qzoneClient.runAutonomousBrowse;
        if (typeof browseFn !== 'function') {
            sendJson({ ok: false, error: '自主刷空间互动执行器未就绪' }, 400, { safeError: true });
            return true;
        }
        const id = body.requestId;
        if (id !== undefined && (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id))) {
            sendJson({ ok: false, skipped: true, error: '试刷请求标识无效' }, 400, { safeError: true });
            return true;
        }
        // Sidecar 断线直连时会重放同一请求。复用首次回执，不重复执行或误报为其他巡检。
        if (id && receipts.has(id)) {
            const receipt = receipts.get(id);
            sendJson({ ok: true, receipt: { ...receipt } }, receipt.running ? 202 : 200);
            return true;
        }
        if (id && browseFn.isRunning?.()) {
            sendJson({ ok: false, skipped: true, statusCode: 409, error: '已有巡检正在进行，本次未启动' }, 409, {
                safeError: true,
            });
            return true;
        }
        const receipt = { running: true, historyRunId: null };
        if (id) {
            if (receipts.size >= 30)
                receipts.delete(receipts.keys().next().value);
            receipts.set(id, receipt);
        }
        try {
            const out = await browseFn({
                force: true,
                onHistorySaved(runId) {
                    receipt.historyRunId = runId;
                },
            });
            receipt.historyRunId ??= out?.historyRunId || null;
            sendJson(publicResult(action, out), out?.ok ? 200 : out?.statusCode || 400, {
                safeError: true,
            });
        }
        finally {
            receipt.running = false;
        }
        return true;
    }
    const out = await qzoneClient.executeAction({
        ...body,
        action,
        actorRole: 'owner',
        isAutonomous: false,
    });
    if (out?.ok && action === 'publish') {
        ctx.appendActivity?.(`控制台手动发空间说说：${String(out.content || '').slice(0, 40)}`);
    }
    sendJson(publicResult(action, out), out?.ok ? 200 : out?.statusCode || 400, { safeError: true });
    return true;
}
