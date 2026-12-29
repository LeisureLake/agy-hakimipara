import { reserveGroupImageQuotaSync } from '../v5/routes-social-v2-wechat-file-services.js';
export { reserveGroupImageQuotaSync } from '../v5/routes-social-v2-wechat-file-services.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { recordReplySuccess } from '../reply-completion.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SENSITIVE_RE } from '../sensitive.js';
import { evaluateReplyGuard } from '../v5/reply-output-guard.js';
import { validateRouteSessionTarget } from '../platform-key.js';
import { runDigestForward } from '../v5/bili-digest-route.js';
import { shouldRollbackImageQuota } from '../v5/image-quota-policy.js';
export { shouldRollbackImageQuota, reserveImagegenGuardOrReject } from '../v5/image-quota-policy.js';
export { handleExtractAndSendVideoRoute } from '../v5/social-video-route.js';
export { biliDigestTasks, pruneBiliDigestTasks } from '../v5/bili-digest-route.js';
function authorizeWechatFile(ctx, req, body, sendJson) {
    const key = String(body?.key ?? '').trim();
    const rawFilePath = String(body?.filePath ?? body?.path ?? '').trim();
    const caption = typeof body?.caption === 'string' ? body.caption.trim().slice(0, 300) : '';
    if (!key || !rawFilePath) {
        sendJson({ ok: false, error: 'key 和 filePath 不能为空' }, 400);
        return true;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
        return true;
    }
    const token = String(req.headers['x-agent-token'] ?? body?.token ?? '').trim();
    if (!token) {
        sendJson({ ok: false, error: 'reserved2 模式发送文件必须携带 agent token' }, 403);
        return true;
    }
    if (!ctx.agentTokenOk(key, token)) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (!ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (!ctx.v2ToolEnabled('sendGeneratedImage')) {
        sendJson({ ok: false, error: '工具未启用：本地文件/图片发送已关闭' }, 403);
        return true;
    }
    if (ctx.socialV2.paused) {
        sendJson({ ok: false, error: '二代 AI 已暂停，不能发送文件' }, 403);
        return true;
    }
    const target = validateRouteSessionTarget(key, body?.platform ?? body?.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    const { kind, id, platform } = target;
    const canonicalKey = target.key || key;
    if (platform !== 'wechat') {
        sendJson({ ok: false, error: 'wechat_send_file 仅支持微信会话（wechat:group:* 或 wechat:private:*）' }, 400);
        return true;
    }
    return { key, canonicalKey, rawFilePath, caption, id, kind, platform };
}
async function resolveWechatFile(ctx, canonicalKey, rawFilePath, sendJson) {
    if (rawFilePath.includes('\0')) {
        sendJson({ ok: false, error: '非法文件路径' }, 400);
        return true;
    }
    if (/^file:\/\//i.test(rawFilePath)) {
        try {
            const u = new URL(rawFilePath);
            let p = decodeURIComponent(u.pathname || '');
            if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(p))
                p = p.slice(1);
            rawFilePath = p;
        }
        catch {
            sendJson({ ok: false, error: '无效的 file:// 地址' }, 400);
            return true;
        }
    }
    const candidateHomes = [os.homedir()];
    const activeBotHome = String(ctx.cfg?.agy?.botAgyHome || process.env.BOT_AGY_HOME || '').trim();
    if (activeBotHome)
        candidateHomes.push(path.resolve(ctx.ROOT, activeBotHome));
    const expandRoot = async (raw) => {
        const real = await fs.promises.realpath(raw).catch(() => raw);
        return real === raw ? [raw] : [raw, real];
    };
    const brainDirs = [...new Set(candidateHomes)].flatMap((home) => ['antigravity', 'antigravity-cli', 'antigravity-ide'].map((dir) => path.resolve(home, '.gemini', dir, 'brain')));
    const [brain, catWsRoots, mediaCacheRoots] = await Promise.all([
        Promise.all(brainDirs.map(expandRoot)),
        expandRoot(path.resolve(ctx.ROOT, 'cat-workspace')),
        expandRoot(path.resolve(ctx.STATE_DIR, 'media-cache')),
    ]);
    const brainRoots = brain.flat();
    const isInside = (base, tgt) => {
        const rel = path.relative(base, tgt);
        return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
    };
    const isAllowedFile = (tgt) => catWsRoots.some((r) => isInside(r, tgt)) ||
        mediaCacheRoots.some((r) => isInside(r, tgt)) ||
        (brainRoots.some((r) => isInside(r, tgt)) && !tgt.split(/[\\/]+/).includes('.system_generated'));
    const cleanedRelPath = String(rawFilePath).replace(/^(?:\.[\\/]+)?cat-workspace[\\/]+/i, '');
    const resolvedPath = path.isAbsolute(rawFilePath)
        ? path.resolve(rawFilePath)
        : path.resolve(catWsRoots[0], cleanedRelPath);
    const realPath = isAllowedFile(resolvedPath) ? await fs.promises.realpath(resolvedPath).catch(() => '') : '';
    if (!realPath) {
        sendJson({
            ok: false,
            error: '拒绝发送：文件不存在或不在受控工作区目录（cat-workspace / brain / media-cache）内',
        }, 403);
        return true;
    }
    if (!isAllowedFile(realPath)) {
        sendJson({ ok: false, error: '拒绝发送：文件真实路径超出受控安全目录' }, 403);
        return true;
    }
    const baseName = path.basename(realPath);
    if (/\.(?:env|pem|key|pfx|p12|sqlite|sqlite3|db|wal|shm)$/i.test(baseName) ||
        /(?:^|[._-])(?:token|secret|credential|password|config\.json|sessions\.json|console-token)/i.test(baseName)) {
        sendJson({ ok: false, error: '安全护栏拦截：禁止发送疑似包含凭据、配置或状态数据库的文件' }, 403);
        return true;
    }
    const stFile = await fs.promises.stat(realPath);
    if (!stFile.isFile() || stFile.size <= 0) {
        sendJson({ ok: false, error: '目标不是有效的非空文件' }, 400);
        return true;
    }
    if (stFile.size > 25 * 1024 * 1024) {
        sendJson({ ok: false, error: '文件体积超过 25MB 上限' }, 413);
        return true;
    }
    if (/\.(?:txt|md|json|ya?ml|csv|log|js|mjs|cjs|ts|py|html?|xml|ini|toml|sh|bat|ps1)$/i.test(baseName) &&
        stFile.size <= 512 * 1024) {
        const txtSample = await fs.promises.readFile(realPath, 'utf8');
        const fileGuard = evaluateReplyGuard(txtSample, {
            shouldAudit: ctx.shouldAuditKey ? ctx.shouldAuditKey(canonicalKey) : true,
            hasKnownTokenFragment: ctx.hasKnownTokenFragment,
        });
        if (!fileGuard.allowed || SENSITIVE_RE.test(txtSample)) {
            sendJson({
                ok: false,
                error: `安全审计拦截：待发送文本文件包含疑似敏感凭据（${fileGuard.reason || 'sensitive_pattern'}）`,
            }, 403);
            return true;
        }
    }
    return { baseName, realPath };
}
export async function handleWechatSendFileRoute(ctx, req, url, { readBody, sendJson, reserveGroupImageQuotaSync }) {
    if (req.method !== 'POST' || url.pathname !== '/api/socialV2/wechat-send-file')
        return false;
    const body = await readBody();
    const session = authorizeWechatFile(ctx, req, body, sendJson);
    if (session === true)
        return true;
    const { key, canonicalKey, rawFilePath, caption, id, kind, platform } = session;
    const canDeliver = (targetKey) => {
        if (targetKey !== canonicalKey) {
            sendJson({ ok: false, error: '读取文件期间目标会话已变化，请重试' }, 403);
            return false;
        }
        if (!ctx.whaleWechatAdapter?.isTransportReady?.()) {
            sendJson({ ok: false, error: '微信 4.x 外部桥当前未在线，无法投递本地文件' }, 503);
            return false;
        }
        if (!ctx.modeAllowed(canonicalKey, kind, id, ctx.cfg, ctx.currentMode, platform)) {
            sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
            return false;
        }
        if (ctx.shouldBlockSilentReply(canonicalKey)) {
            sendJson({ ok: false, error: '静默模式已开启，当前不允许发送文件' }, 403);
            return false;
        }
        return ctx.whaleWechatAdapter;
    };
    if (!canDeliver(canonicalKey))
        return true;
    const file = await resolveWechatFile(ctx, canonicalKey, rawFilePath, sendJson);
    if (file === true)
        return true;
    const refreshed = authorizeWechatFile(ctx, req, body, sendJson);
    const adapter = refreshed !== true && canDeliver(refreshed.canonicalKey);
    if (!adapter)
        return true;
    const { baseName, realPath } = file;
    if (caption) {
        const capGuard = evaluateReplyGuard(caption, {
            shouldAudit: ctx.shouldAuditKey ? ctx.shouldAuditKey(canonicalKey) : true,
            hasKnownTokenFragment: ctx.hasKnownTokenFragment,
        });
        if (!capGuard.allowed || SENSITIVE_RE.test(caption)) {
            sendJson({
                ok: false,
                error: `安全审计拦截：配文包含疑似敏感内容（${capGuard.reason || 'sensitive_pattern'}）`,
            }, 403);
            return true;
        }
    }
    const fileReserve = reserveGroupImageQuotaSync(ctx, kind, id, canonicalKey, false);
    if (!fileReserve.allowed) {
        sendJson({ ok: false, error: fileReserve.reason }, 403);
        return true;
    }
    try {
        const displayFileName = String(body?.fileName || baseName)
            .replace(/[\\/:*?"<>|\r\n]+/g, '_')
            .trim()
            .slice(0, 96) || baseName;
        const queuedFile = await adapter.enqueueFileSend(canonicalKey, realPath, {
            fileName: displayFileName,
        });
        if (caption) {
            adapter.enqueueAsyncTextMessage(canonicalKey, caption);
        }
        const st = ctx.getSocialV2State(canonicalKey);
        const now = Date.now();
        const recentText = `[文件:${displayFileName}]${caption ? ' ' + caption.slice(0, 120) : ''}`;
        st.recentMessages.push({
            messageId: queuedFile.actionId,
            sender: '我',
            text: recentText,
            plain: recentText,
            quoteTargetIsSelf: false,
            isOwner: false,
            ownerLabel: '',
            isSelf: true,
            media: [],
            hasMedia: false,
            forwardIds: [],
            hasForward: false,
            time: now,
        });
        const rLim = Number(ctx.cfg.socialV2?.context?.recentLimit) || 100;
        if (st.recentMessages.length > rLim)
            st.recentMessages.splice(0, st.recentMessages.length - rLim);
        recordReplySuccess(st, now);
        const sid = ctx.state?.sessions?.[canonicalKey] || ctx.state?.sessions?.[key];
        if (sid)
            ctx.sendToolSucceededSessions?.add(sid);
        let autoMarkedRead = false;
        let markedCount = 0;
        if (body?.throughSeq !== undefined &&
            body?.throughSeq !== null &&
            String(body.throughSeq).trim() !== '') {
            try {
                const reqSeq = ctx.requestedReadThroughSeqV2(st, body, true);
                markedCount = ctx.acknowledgeMessagesV2(st, reqSeq);
                const canAutoFinish = !(ctx.isSleepingConfigV2(st.wakeConfig) && ctx.preSleepWaitBlockedV2(st, canonicalKey));
                if (canAutoFinish) {
                    if (!st.wakeConfig.infinite && !st.wakeConfig.sleepUntil)
                        st.wakeConfig.infinite = true;
                    ctx.ensureWakeableV2(st, { key: canonicalKey });
                    st.wakeConfig.confirmedAt = now;
                    st.wakeConfig.confirmedBy = 'wechat_send_file_through_seq';
                    ctx.cancelReplyCheckV2(canonicalKey);
                    ctx.markReadCalledKeys.add(canonicalKey);
                    autoMarkedRead = true;
                }
            }
            catch (cause) {
                fallbackChannel.publish('routes.social-v2-wechat-file:cleanup:handleWechatSendFileRoute.cancelReplyCheckV2', cause);
            }
        }
        ctx.saveSocialV2State({ key: canonicalKey });
        ctx.log(`[whale-wechat] 已入队发送微信文件 ${canonicalKey}: ${displayFileName} (${Math.round(queuedFile.bytes / 1024)}KB)`);
        ctx.appendActivity(`${canonicalKey} [reserved2] 发送微信文件：${displayFileName}`);
        sendJson({
            ok: true,
            key: canonicalKey,
            actionId: queuedFile.actionId,
            fileName: displayFileName,
            bytes: queuedFile.bytes,
            ...(caption ? { captionSent: true } : {}),
            ...(autoMarkedRead
                ? { markedRead: true, markedCount, unreadCount: st.unread.length, turnCompleted: true }
                : {}),
        });
    }
    catch (errValue) {
        const err = errValue;
        if (fileReserve.committed) {
            ctx.botPermissions.releaseImageQuota?.({
                groupId: String(id),
                sessionKey: canonicalKey,
                reservation: fileReserve.reservation,
            });
        }
        sendJson({ ok: false, error: `发送微信文件失败：${err?.message ?? err}` }, err?.statusCode || 500);
    }
    return true;
}
export async function handleSendBiliDigestForwardRoute(ctx, req, url, { readBody, sendJson, reserveGroupImageQuotaSync: routeReserveQuota = reserveGroupImageQuotaSync, }) {
    if (req.method !== 'POST' || url.pathname !== '/api/socialV2/send-bili-digest-forward')
        return false;
    const body = await readBody();
    return runDigestForward({ ctx, req, body, routeReserveQuota, sendJson, shouldRollbackImageQuota });
}
