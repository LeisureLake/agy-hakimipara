function musicFormat(value) {
    return value === 'card' || value === 'link' ? value : 'auto';
}
/**
 * 网易云音乐 & QQ 音乐控制台管理与 Agent 听歌/点歌内部路由 (src/routes/music.js)
 */
import path from 'node:path';
import { DEFAULT_MUSIC_CONFIG, normalizeMusicConfig } from '../music-client.js';
import { stripHiddenProactiveTags } from '../owner-proactive.js';
import { parsePlatformKey, validateRouteSessionTarget } from '../platform-key.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { evaluateReplyGuard } from '../v5/reply-output-guard.js';
import { checkLoopbackRequest, evaluateAgentPostBodyScope, isPlainObj, verifyAgentRouteAuth, } from './route-guards.js';
export function createMusicRoutes(ctx) {
    return async function handleMusicRoutes(req, _res, url, { sendJson, readBody, isLoopback }) {
        if (!url.pathname.startsWith('/api/music/'))
            return false;
        const isAgentRequest = Boolean(req?.headers?.['x-agent-token'] || req?.headers?.['x-agent-call'] !== undefined);
        if (isAgentRequest && !url.pathname.startsWith('/api/music/agent/')) {
            sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
            return true;
        }
        const mediaDomain = ctx.domains?.media || ctx;
        const musicClient = mediaDomain.musicClient ?? ctx.musicClient;
        if (!musicClient) {
            sendJson({ ok: false, error: '音乐客户端尚未初始化' }, 503);
            return true;
        }
        const loopbackOk = checkLoopbackRequest(req, isLoopback);
        // ── Agent 内部只读/交互端点（由 mcp-onebot-safe.js 调用） ─────────────────
        const input = { ctx, req, url, sendJson, readBody, musicClient, loopbackOk };
        if (req.method === 'GET' && url.pathname === '/api/music/agent/listen')
            return getMusicAgentListen(input);
        if (req.method === 'GET' && url.pathname === '/api/music/agent/search')
            return getMusicAgentSearch(input);
        if (req.method === 'POST' && url.pathname === '/api/music/agent/share')
            return postMusicAgentShare(input);
        // ── 控制台管理端点 ────────────────────────────────────────────────────────
        if (req.method === 'GET' && url.pathname === '/api/music/status') {
            const musicCfg = normalizeMusicConfig(ctx.cfg.socialV2?.music ?? DEFAULT_MUSIC_CONFIG);
            sendJson({
                ok: true,
                enabled: ctx.cfg.socialV2?.tools?.music !== false,
                config: musicCfg,
                credentials: musicClient.getMaskedCredentialStatus(),
            });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/music/config')
            return postMusicConfig(input);
        if (req.method === 'POST' && url.pathname === '/api/music/test')
            return postMusicTest(input);
        return false;
    };
}
async function getMusicAgentListen({ loopbackOk, sendJson, ctx, req, url, musicClient }) {
    if (!loopbackOk) {
        sendJson({ ok: false, error: '仅限本机内部调用' }, 403);
        return true;
    }
    if (!ctx.v2ToolEnabled('music')) {
        sendJson({ ok: false, error: '控制台已关闭音乐听歌与点歌功能' }, 403);
        return true;
    }
    const listenAuth = verifyAgentRouteAuth(req, ctx, { key: url.searchParams.get('key') || '' });
    if (!listenAuth.ok) {
        sendJson({ ok: false, error: listenAuth.error }, listenAuth.status || 403);
        return true;
    }
    const target = String(url.searchParams.get('target') || '').trim();
    const audioUrl = String(url.searchParams.get('audioUrl') || '').trim();
    const rawStart = url.searchParams.get('startSec');
    const startSec = rawStart !== null && rawStart !== '' ? Number(rawStart) : undefined;
    const musicCfg = normalizeMusicConfig(ctx.cfg.socialV2?.music ?? DEFAULT_MUSIC_CONFIG);
    const rawClip = url.searchParams.get('clipSec');
    const requestedClip = rawClip ? Number(rawClip) : NaN;
    const clipSec = Number.isFinite(requestedClip) ? requestedClip : musicCfg.defaultClipSec;
    const includeCover = url.searchParams.get('cover') !== '0' && musicCfg.includeCover;
    const includeComments = url.searchParams.get('comments') !== '0' && musicCfg.includeComments;
    const maxLyricLines = Math.min(600, Math.max(20, Number(url.searchParams.get('maxLyricLines')) || 300));
    try {
        const data = await musicClient.listenMusic(target, {
            audioUrl,
            startSec,
            clipSec,
            includeCover,
            includeComments,
            maxLyricLines,
            preferPlatform: musicCfg.preferPlatform,
        });
        ctx.log(`[music] 已解析听歌: [${data.song.platformName}] 《${data.song.title}》 - ${data.song.artists} (音轨: ${data.audio.status})`);
        ctx.appendActivity(`[听歌:${data.song.platformName}] 《${data.song.title}》 - ${data.song.artists}`);
        sendJson(data);
    }
    catch (error) {
        sendJson({
            ok: false,
            error: error?.message ?? String(error),
        }, 400);
    }
    return true;
}
async function getMusicAgentSearch({ loopbackOk, sendJson, ctx, req, url, musicClient }) {
    if (!loopbackOk) {
        sendJson({ ok: false, error: '仅限本机内部调用' }, 403);
        return true;
    }
    if (!ctx.v2ToolEnabled('music')) {
        sendJson({ ok: false, error: '控制台已关闭音乐听歌与点歌功能' }, 403);
        return true;
    }
    const searchAuth = verifyAgentRouteAuth(req, ctx, { key: url.searchParams.get('key') || '' });
    if (!searchAuth.ok) {
        sendJson({ ok: false, error: searchAuth.error }, searchAuth.status || 403);
        return true;
    }
    const query = String(url.searchParams.get('query') || '').trim();
    const musicCfg = normalizeMusicConfig(ctx.cfg.socialV2?.music ?? DEFAULT_MUSIC_CONFIG);
    const platform = String(url.searchParams.get('platform') || musicCfg.preferPlatform || 'auto').trim();
    const limit = Math.min(12, Math.max(1, Number(url.searchParams.get('limit')) || 6));
    try {
        const data = await musicClient.searchMusic(query, { platform, limit });
        sendJson(data);
    }
    catch (error) {
        sendJson({
            ok: false,
            error: error?.message ?? String(error),
        }, 400);
    }
    return true;
}
async function postMusicAgentShare({ loopbackOk, sendJson, ctx, readBody, req }) {
    if (!loopbackOk) {
        sendJson({ ok: false, error: '仅限本机内部调用' }, 403);
        return true;
    }
    if (!ctx.v2ToolEnabled('music')) {
        sendJson({ ok: false, error: '控制台已关闭音乐听歌与点歌功能' }, 403);
        return true;
    }
    const body = await readBody();
    const rawKey = String(body?.key ?? '').trim();
    const key = typeof ctx.canonicalV2Key === 'function' ? ctx.canonicalV2Key(rawKey) || rawKey : rawKey;
    // Note: body.platform is the music service ('auto' | 'netease' | 'qq'), not the IM channel namespace.
    const targetCheck = validateRouteSessionTarget(key, undefined, ctx);
    if (!targetCheck.ok) {
        sendJson({ ok: false, error: targetCheck.error }, targetCheck.status || 400);
        return true;
    }
    const resolvedKey = targetCheck.key;
    const bodyScope = evaluateAgentPostBodyScope(req, resolvedKey, ctx);
    if (!req.headers['x-agent-token'] || !bodyScope.allowed) {
        sendJson({ ok: false, error: bodyScope.error || 'agent token 无效或已过期' }, bodyScope.status || 403);
        return true;
    }
    const parsed = parsePlatformKey(resolvedKey);
    if (!parsed || !ctx.allowed(parsed.kind, parsed.id, ctx.cfg, parsed.platform)) {
        sendJson({ ok: false, error: '目标会话不在白名单允许范围内' }, 403);
        return true;
    }
    if (parsed.kind === 'group') {
        const pText = ctx.botPermissions.evaluate({
            action: 'sendText',
            actorRole: 'autonomous',
            groupId: String(parsed.id),
            sessionKey: resolvedKey,
            commit: true,
        });
        if (!pText.allowed) {
            sendJson({ ok: false, error: pText.reason }, 403);
            return true;
        }
    }
    const targetInput = String(body?.target || body?.query || '').trim();
    if (!targetInput) {
        sendJson({ ok: false, error: 'target（歌曲名关键词、链接或歌曲 ID）不能为空' }, 400);
        return true;
    }
    let rawComment = typeof body?.comment === 'string' ? body.comment.trim() : '';
    if (/\[sleep\]/i.test(rawComment)) {
        ctx.onOwnerRawSleepTagV2?.(resolvedKey);
    }
    rawComment = stripHiddenProactiveTags(rawComment).slice(0, 240);
    if (rawComment) {
        const commentGuard = evaluateReplyGuard(rawComment, {
            shouldAudit: ctx.shouldAuditKey ? ctx.shouldAuditKey(resolvedKey) : true,
            hasKnownTokenFragment: ctx.hasKnownTokenFragment,
        });
        if (!commentGuard.allowed || SENSITIVE_RE.test(rawComment)) {
            sendJson({
                ok: false,
                error: `附言含敏感信息或违规标记（${commentGuard.reason || 'sensitive_pattern'}），已拒绝发送`,
            }, 403);
            return true;
        }
    }
    const musicCfg = normalizeMusicConfig(ctx.cfg.socialV2?.music ?? DEFAULT_MUSIC_CONFIG);
    const platform = String(body?.platform || musicCfg.preferPlatform || 'auto').trim();
    try {
        const result = await ctx.shareMusicCardV2(resolvedKey, targetInput, {
            platform,
            format: musicFormat(body?.format),
            comment: rawComment,
            throughSeq: body?.throughSeq,
            hasAgentToken: true,
        });
        sendJson(result);
    }
    catch (error) {
        sendJson({
            ok: false,
            error: error?.message ?? String(error),
        }, 500);
    }
    return true;
}
async function postMusicConfig({ readBody, musicClient, ctx, sendJson }) {
    const body = await readBody();
    if (body?.neteaseCookie !== undefined || body?.qqMusicCookie !== undefined) {
        musicClient.saveCredentials({
            ...(body.neteaseCookie !== undefined ? { neteaseCookie: String(body.neteaseCookie || '') } : {}),
            ...(body.qqMusicCookie !== undefined ? { qqMusicCookie: String(body.qqMusicCookie || '') } : {}),
        });
    }
    const configFile = path.join(ctx.ROOT, 'config.json');
    const file = ctx.readConfigObject(configFile);
    const fileV2 = isPlainObj(file.socialV2) ? file.socialV2 : {};
    const nextMusicCfg = normalizeMusicConfig({
        ...(ctx.cfg.socialV2?.music ?? DEFAULT_MUSIC_CONFIG),
        ...(isPlainObj(fileV2.music) ? fileV2.music : {}),
        ...(isPlainObj(body?.config) ? body.config : {}),
    });
    const nextTools = {
        ...(isPlainObj(ctx.cfg.socialV2?.tools) ? ctx.cfg.socialV2.tools : {}),
        ...(isPlainObj(fileV2.tools) ? fileV2.tools : {}),
    };
    if (typeof body?.enabled === 'boolean') {
        nextTools.music = body.enabled;
    }
    file.socialV2 = {
        ...fileV2,
        tools: nextTools,
        music: nextMusicCfg,
    };
    ctx.atomicWriteJson(configFile, file);
    if (!isPlainObj(ctx.cfg.socialV2))
        ctx.cfg.socialV2 = {};
    ctx.cfg.socialV2.tools = { ...(ctx.cfg.socialV2.tools ?? {}), music: nextTools.music !== false };
    ctx.cfg.socialV2.music = nextMusicCfg;
    sendJson({
        ok: true,
        enabled: ctx.cfg.socialV2.tools.music !== false,
        config: nextMusicCfg,
        credentials: musicClient.getMaskedCredentialStatus(),
    });
    return true;
}
async function postMusicTest({ readBody, sendJson, ctx, musicClient }) {
    const body = await readBody();
    const target = String(body?.target || '').trim();
    if (!target) {
        sendJson({ ok: false, error: '请输入要测试的音乐链接、歌曲 ID 或搜索关键词' }, 400);
        return true;
    }
    try {
        const musicCfg = normalizeMusicConfig(ctx.cfg.socialV2?.music ?? DEFAULT_MUSIC_CONFIG);
        const data = await musicClient.listenMusic(target, {
            clipSec: musicCfg.defaultClipSec,
            includeCover: false,
            includeComments: true,
            maxLyricLines: 40,
            preferPlatform: musicCfg.preferPlatform,
        });
        sendJson({
            ok: true,
            song: data.song,
            audio: {
                available: data.audio.available,
                status: data.audio.status,
                sourceKind: data.audio.sourceKind,
                isTrialClip: data.audio.isTrialClip,
                fullTrack: Boolean(data.audio.fullTrack),
                bytes: data.audio.bytes,
                startSec: data.audio.startSec,
                clipSec: data.audio.clipSec,
                requestedClipSec: data.audio.requestedClipSec,
                note: data.audio.note,
            },
            lyricsPreview: data.lyrics?.lines?.slice(0, 8) || [],
            hasTranslation: Boolean(data.lyrics?.hasTranslation),
            hotCommentsCount: data.hotComments?.length || 0,
        });
    }
    catch (error) {
        sendJson({
            ok: false,
            error: error?.message ?? String(error),
        }, 400);
    }
    return true;
}
