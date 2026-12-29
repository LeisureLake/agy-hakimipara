import { fallbackChannel } from '../runtime-error-telemetry.js';
import { checkLoopbackRequest, verifyAgentRouteAuth } from './route-guards.js';
/**
 * 网易云音乐「一起听」与高潮试听 HTTP 路由模块 (src/routes/ncm-together.js)
 */
import path from 'node:path';
import { normalizeNcmConfig } from '../ncm-together.js';
import { renderQrDataUrl } from '../bili-qr.js';
import { safeFetchBuffer } from '../safe-fetch.js';
import { mimeFromBuffer } from '../v5/media-formats.js';
export function createNcmTogetherRoutes(ctx) {
    function refreshMcpCatalog() {
        const refresh = ctx.refreshClientLsOnebotMcp ||
            ((opts) => import('../client-ls-runner.js').then((m) => m.refreshClientLsOnebotMcp?.(opts)));
        void Promise.resolve()
            .then(() => refresh({ log: ctx.log }))
            .catch((cause) => fallbackChannel.publish('routes.ncm-together:fallback:refreshMcpCatalog.then', cause));
    }
    return async function handleNcmTogetherRoute(req, res, url, { readBody, sendJson, isLoopback }) {
        if (!url.pathname.startsWith('/api/ncm/'))
            return false;
        const mgr = ctx.domains?.media?.ncmTogether ?? ctx.ncmTogether;
        if (!mgr) {
            sendJson({ ok: false, error: '网易云一起听模块未初始化' }, 503);
            return true;
        }
        const isAgentRequest = Boolean(req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined);
        if (isAgentRequest && !url.pathname.startsWith('/api/ncm/agent/')) {
            sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
            return true;
        }
        // ── 控制台接口 ──────────────────────────────────────────────────────────
        const input = { ctx, req, res, url, readBody, sendJson, mgr, refreshMcpCatalog, isLoopback };
        if (req.method === 'GET' && url.pathname === '/api/ncm/cover')
            return getNcmCover(input);
        if (req.method === 'GET' && url.pathname === '/api/ncm/status') {
            const snap = await mgr.getStatusSnapshot();
            sendJson(snap);
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/ncm/config')
            return postNcmConfig(input);
        if (req.method === 'POST' && url.pathname === '/api/ncm/qr/create')
            return postNcmQrCreate(input);
        if (req.method === 'POST' && url.pathname === '/api/ncm/qr/check')
            return postNcmQrCheck(input);
        if (req.method === 'POST' && url.pathname === '/api/ncm/logout') {
            const r = mgr.logoutAccount();
            refreshMcpCatalog();
            const snap = await mgr.getStatusSnapshot();
            sendJson({ ...r, status: snap });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/ncm/room/join') {
            const body = await readBody();
            const r = await mgr.createOrJoinRoom({ input: body?.input || '' });
            const snap = await mgr.getStatusSnapshot();
            sendJson({ ...r, status: snap });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/ncm/room/leave') {
            const r = await mgr.leaveRoom('控制台手动退出');
            const snap = await mgr.getStatusSnapshot();
            sendJson({ ...r, status: snap });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/ncm/queue')
            return postNcmQueue(input);
        if (req.method === 'POST' && url.pathname === '/api/ncm/link/preview')
            return postNcmLinkPreview(input);
        if (req.method === 'POST' && url.pathname === '/api/ncm/logs/clear') {
            mgr.clearLogs();
            const snap = await mgr.getStatusSnapshot();
            sendJson({ ok: true, status: snap });
            return true;
        }
        // ── 模型代理接口（MCP 工具调用；支持可选 x-agent-token，与 douyin_status 一致） ──
        if (url.pathname.startsWith('/api/ncm/agent/'))
            return handleNcmAgent(input);
        return false;
    };
}
async function getNcmCover({ url, res, ctx }) {
    const rawUrl = String(url.searchParams.get('url') || '').trim();
    let parsed;
    try {
        parsed = new URL(rawUrl);
    }
    catch {
        res.writeHead(400, { 'X-Content-Type-Options': 'nosniff' });
        res.end();
        return true;
    }
    if (!/^https?:$/.test(parsed.protocol) ||
        parsed.username ||
        parsed.password ||
        !/\.music\.126\.net$/i.test(parsed.hostname)) {
        res.writeHead(403, { 'X-Content-Type-Options': 'nosniff' });
        res.end('forbidden');
        return true;
    }
    try {
        const fetchCover = typeof ctx.safeFetchBuffer === 'function' ? ctx.safeFetchBuffer : safeFetchBuffer;
        const fetched = await fetchCover(parsed.toString(), 4 * 1024 * 1024, {
            requireImage: true,
            allowPorts: [80, 443],
            allowHostname: (host) => /\.music\.126\.net$/i.test(String(host || '')),
        });
        const buf = fetched?.buffer;
        if (!Buffer.isBuffer(buf) || buf.length === 0) {
            res.writeHead(404, { 'X-Content-Type-Options': 'nosniff' });
            res.end();
            return true;
        }
        const ct = mimeFromBuffer(buf) || 'image/jpeg';
        res.writeHead(200, {
            'Content-Type': ct,
            'Cache-Control': 'public, max-age=86400',
            'X-Content-Type-Options': 'nosniff',
        });
        res.end(buf);
    }
    catch (err) {
        const msg = String(err?.message ?? err ?? '');
        if (/域名不在允许列表|内网|保留地址|端口 .* 不在允许列表|凭据/.test(msg)) {
            res.writeHead(403, { 'X-Content-Type-Options': 'nosniff' });
            res.end('forbidden');
        }
        else if (/HTTP\s+4\d\d|HTTP\s+5\d\d/.test(msg)) {
            res.writeHead(404, { 'X-Content-Type-Options': 'nosniff' });
            res.end();
        }
        else if (/超过限制|过大|maxBytes/i.test(msg)) {
            res.writeHead(413, { 'X-Content-Type-Options': 'nosniff' });
            res.end();
        }
        else {
            res.writeHead(400, { 'X-Content-Type-Options': 'nosniff' });
            res.end();
        }
    }
    return true;
}
async function postNcmConfig({ readBody, ctx, mgr, sendJson, refreshMcpCatalog }) {
    const body = await readBody();
    const wasEnabled = ctx.cfg.ncm?.enabled !== false;
    const nextCfg = normalizeNcmConfig(body, ctx.cfg.ncm);
    const configFile = path.join(ctx.ROOT, 'config.json');
    const file = ctx.readConfigObject(configFile);
    file.ncm = nextCfg;
    ctx.atomicWriteJson(configFile, file);
    ctx.cfg.ncm = nextCfg;
    mgr.syncProcessHook();
    if (wasEnabled !== nextCfg.enabled)
        refreshMcpCatalog();
    ctx.log(`控制台：已更新网易云接入配置 (enabled=${nextCfg.enabled}, hook=${nextCfg.processHookEnabled}, autoStop=${nextCfg.autoStopOnClientExit})`);
    const snap = await mgr.getStatusSnapshot();
    sendJson({ ok: true, config: nextCfg, status: snap });
    return true;
}
async function postNcmQrCreate({ mgr, sendJson }) {
    try {
        const r = await mgr.createQrLogin();
        const image = r?.qrUrl ? renderQrDataUrl(r.qrUrl, { scale: 6, margin: 3 }) : '';
        sendJson({ ...r, image });
    }
    catch (err) {
        sendJson({
            ok: false,
            error: err?.message ?? String(err),
        }, 500);
    }
    return true;
}
async function postNcmQrCheck({ readBody, mgr, sendJson, refreshMcpCatalog }) {
    const body = await readBody();
    try {
        const r = await mgr.checkQrLogin(String(body?.unikey || ''));
        if (r?.loggedIn)
            refreshMcpCatalog();
        sendJson(r);
    }
    catch (err) {
        sendJson({
            ok: false,
            error: err?.message ?? String(err),
        }, 500);
    }
    return true;
}
async function postNcmQueue({ readBody, mgr, sendJson }) {
    const body = await readBody();
    try {
        const r = await mgr.controlQueue({
            action: body?.action || 'add',
            songId: body?.songId || '',
            query: body?.query || '',
            playMode: body?.playMode || '',
        });
        const snap = await mgr.getStatusSnapshot();
        sendJson({ ...r, status: snap });
    }
    catch (err) {
        sendJson({
            ok: false,
            error: err?.message ?? String(err),
        }, Number(err?.statusCode) >= 400
            ? Number(err.statusCode)
            : 400);
    }
    return true;
}
async function postNcmLinkPreview({ readBody, mgr, sendJson, ctx }) {
    const body = await readBody();
    try {
        const info = await mgr.resolveLinkFromText(String(body?.text || ''));
        if (!info || !info.songId) {
            sendJson({ ok: false, error: '未识别到有效的网易云歌曲链接' }, 400);
            return true;
        }
        const prep = await mgr.prepareTrackForListening(info.songId, {
            ffmpegPath: ctx.cfg.socialV2?.voice?.ffmpegPath || '',
            clipSec: body?.clipSec,
        });
        sendJson(prep);
    }
    catch (err) {
        sendJson({
            ok: false,
            error: err?.message ?? String(err),
        }, 500);
    }
    return true;
}
function authorizeNcm({ ctx, req, isLoopback }, key) {
    // The desktop MCP legitimately uses x-agent-call without a session token,
    // but a client-ls conversation may use that same process. Verify the
    // desktop credential (including the active non-owner turn guard), never
    // treat an unbound agent as the owner merely because CLI mode is active.
    const hasToken = req.headers['x-agent-token'] !== undefined;
    const hasResolver = typeof ctx.resolveAgentTokenIdentity === 'function';
    const desktopOwner = !hasToken &&
        req.headers['x-agent-call'] !== undefined &&
        checkLoopbackRequest(req, isLoopback) &&
        typeof ctx.verifyDesktopOwnerCall === 'function' &&
        ctx.verifyDesktopOwnerCall(req);
    const ncmAuth = desktopOwner
        ? { ok: true, canonicalKey: key }
        : hasResolver && !hasToken && req.headers['x-agent-call'] !== undefined
            ? { ok: false, error: '请提供当前会话 key/token 或经验证的桌面身份', status: 403 }
            : verifyAgentRouteAuth(req, ctx, { key });
    return { desktopOwner, hasToken, hasResolver, ncmAuth };
}
async function handleNcmAgent(input) {
    const { ctx, req, url, sendJson, readBody } = input;
    if (ctx.cfg.ncm?.enabled === false) {
        sendJson({ ok: false, error: '网易云一起听已关闭' }, 403);
        return true;
    }
    const body = req.method === 'POST' ? await readBody() : {};
    let key = String(body?.key || url.searchParams.get('key') || '').trim();
    const hdrTok = String(req.headers['x-agent-token'] || '').trim();
    if (req.headers['x-agent-token'] !== undefined && !key) {
        const resolved = hdrTok && typeof ctx.resolveAgentTokenIdentity === 'function'
            ? ctx.resolveAgentTokenIdentity(hdrTok)
            : null;
        if (resolved?.key) {
            key = String(resolved.key).trim();
        }
        else {
            sendJson({ ok: false, error: 'agent token 无效或缺少绑定会话 key' }, 403);
            return true;
        }
    }
    const { ncmAuth, desktopOwner, hasToken, hasResolver } = authorizeNcm(input, key);
    if (!ncmAuth.ok) {
        sendJson({ ok: false, error: ncmAuth.error }, ncmAuth.status || 403);
        return true;
    }
    if (desktopOwner && key && !ctx.isOwnerChatSessionKey?.(key)) {
        sendJson({ ok: false, error: '桌面调用不得使用非主人会话 key' }, 403);
        return true;
    }
    const checkIdentity = hasToken && hasResolver;
    const ident = checkIdentity ? ctx.resolveAgentTokenIdentity(hdrTok) : null;
    if (checkIdentity && !ident?.valid) {
        sendJson({ ok: false, error: '会话令牌无效或已过期' }, 403);
        return true;
    }
    const isOwner = !hasResolver ||
        desktopOwner ||
        ident?.kind === 'qq-owner' ||
        ident?.kind === 'bili-owner-dm' ||
        (!hasToken && ctx.isConsoleAdminRequest?.(req));
    // A group or friend's session may look up an explicitly identified song,
    // but not access the owner's current room/account or alter global state.
    const publicLookup = (url.pathname === '/api/ncm/agent/queue' &&
        String(body?.action || '')
            .trim()
            .toLowerCase() === 'search') ||
        (url.pathname === '/api/ncm/agent/lyrics' && String(body?.songId || '').trim()) ||
        (url.pathname === '/api/ncm/agent/analyze' &&
            String(body?.action || 'prepare').trim() === 'prepare' &&
            String(body?.songId || body?.url || '').trim());
    if (!isOwner && !publicLookup) {
        sendJson({ ok: false, error: '网易云房间与全局状态仅主人私聊或经验证的桌面端可用' }, 403);
        return true;
    }
    return dispatchNcmAgent(input, body, isOwner);
}
async function dispatchNcmAgent({ ctx, req, url, mgr, sendJson }, body, isOwner) {
    try {
        if (req.method === 'POST' && url.pathname === '/api/ncm/agent/room-join') {
            const r = await mgr.createOrJoinRoom({ input: body?.input || '' });
            sendJson(r);
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/ncm/agent/room-status') {
            const snap = await mgr.getStatusSnapshot();
            sendJson({
                ok: true,
                loggedIn: snap.loggedIn,
                accountNickname: snap.account?.nickname || '',
                room: snap.room,
                lyrics: snap.lyrics,
                clientRunning: snap.clientRunning,
                localTrack: snap.localTrack,
            });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/ncm/agent/queue') {
            const r = await mgr.controlQueue({
                action: body?.action || 'add',
                songId: body?.songId || '',
                query: body?.query || '',
                playMode: body?.playMode || '',
            });
            sendJson(r);
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/ncm/agent/lyrics') {
            const songId = String(body?.songId || mgr.getState()?.room?.songId || '').trim();
            if (!songId) {
                sendJson({ ok: false, error: '当前没有播放中的歌曲，也未提供 songId' }, 400);
                return true;
            }
            const pos = body?.positionSec !== undefined
                ? Number(body.positionSec)
                : isOwner
                    ? mgr.getCurrentPositionSec()
                    : 0;
            const win = await mgr.getLyricsWindowAt(songId, pos);
            sendJson({ ok: true, songId, positionSec: pos, ...win });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/ncm/agent/analyze') {
            const action = String(body?.action || 'prepare').trim();
            if (action === 'save_card') {
                const r = mgr.saveSongCard(body?.songId, body?.card || body);
                sendJson(r);
                return true;
            }
            let songId = String(body?.songId || '').trim();
            if (!songId && body?.url) {
                const parsed = await mgr.resolveLinkFromText(String(body.url));
                songId = parsed?.songId || '';
            }
            if (!songId && isOwner)
                songId = String(mgr.getState()?.room?.songId || '').trim();
            if (!songId) {
                sendJson({ ok: false, error: '请提供 songId 或网易云歌曲链接' }, 400);
                return true;
            }
            const prep = await mgr.prepareTrackForListening(songId, {
                ffmpegPath: ctx.cfg.socialV2?.voice?.ffmpegPath || '',
                clipSec: body?.clipSec,
            });
            sendJson(prep);
            return true;
        }
    }
    catch (err) {
        sendJson({
            ok: false,
            error: err?.message ?? String(err),
        }, Number(err?.statusCode) >= 400
            ? Number(err.statusCode)
            : 400);
        return true;
    }
    return false;
}
