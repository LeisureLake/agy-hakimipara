import { fallbackChannel } from '../runtime-error-telemetry.js';
import { recordReplySuccess } from '../reply-completion.js';
import { sessionSendConfig } from '../send-limits.js';
import { truncateText } from '../md-to-plain.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { evaluateReplyGuard } from './reply-output-guard.js';
import { extractAndStripHakimiScoreBlocks, resolveTurnComposerOwnerContext } from './turn-rollover.js';
import { validateRouteSessionTarget } from '../platform-key.js';
export async function handleSocialComposition(ctx, req, url, { readBody, sendJson }) {
    if (req.method === 'POST' && url.pathname === '/api/socialV2/compose-music') {
        const prepared = await prepareComposition(ctx, req, readBody, sendJson);
        if (!prepared)
            return true;
        const { body, key, canonicalKey, kind, id, st, actRes, rawReplyText } = prepared;
        const inner = actRes.result && typeof actRes.result === 'object'
            ? actRes.result
            : { ok: true, code: 'ok' };
        if (inner.ok === false) {
            const httpCode = inner.code === 'forbidden_not_owner' ? 403 : inner.code === 'engine_not_ready' ? 503 : 400;
            sendJson({ ...inner, key: canonicalKey }, httpCode);
            return true;
        }
        let replySent = false;
        if (rawReplyText && !ctx.shouldBlockSilentReply?.(canonicalKey)) {
            const permOk = kind !== 'group' || !ctx.botPermissions
                ? true
                : Boolean(ctx.botPermissions.evaluate({
                    action: 'sendText',
                    actorRole: 'autonomous',
                    groupId: String(id),
                    sessionKey: canonicalKey,
                    commit: true,
                })?.allowed);
            if (permOk && typeof ctx.sendMessagesV2 === 'function') {
                const cleanBubble = truncateText(rawReplyText, Math.max(80, Number(sessionSendConfig(ctx.cfg, canonicalKey, ctx.isOwnerChatSessionKey).maxMessageChars) ||
                    500));
                const sent = await ctx.sendMessagesV2(canonicalKey, [cleanBubble], [400]);
                ctx.recordSentMessagesV2?.(canonicalKey, sent);
                replySent = Array.isArray(sent) && sent.length > 0;
            }
        }
        let markedRead = false;
        let markedCount = 0;
        const doneTs = Date.now();
        if (st) {
            recordReplySuccess(st, doneTs);
        }
        const composeSid = ctx.state?.sessions?.[canonicalKey] || ctx.state?.sessions?.[key];
        if (composeSid) {
            (ctx.sendToolSucceededSessions ?? ctx.getSendToolSucceededSessions?.())?.add?.(composeSid);
        }
        if (body?.throughSeq !== undefined &&
            body?.throughSeq !== null &&
            st &&
            typeof ctx.acknowledgeMessagesV2 === 'function') {
            try {
                const reqSeq = typeof ctx.requestedReadThroughSeqV2 === 'function'
                    ? ctx.requestedReadThroughSeqV2(st, { throughSeq: body.throughSeq }, true)
                    : Number(body.throughSeq);
                if (reqSeq !== null && Number.isFinite(reqSeq) && reqSeq > 0) {
                    markedCount = ctx.acknowledgeMessagesV2(st, reqSeq);
                    ctx.cancelReplyCheckV2?.(canonicalKey);
                    ctx.getMarkReadCalledKeys?.()?.add(canonicalKey);
                    markedRead = true;
                }
            }
            catch (cause) {
                fallbackChannel.publish('v5.social-composition:cleanup:handleSocialComposition.cancelReplyCheckV2', cause);
            }
        }
        ctx.saveSocialV2State?.({ key: canonicalKey });
        ctx.appendActivity?.(`${canonicalKey} [AI编曲工坊] 《${inner.title || '新曲目'}》 (${inner.code || 'ok'})`);
        sendJson({
            ...inner,
            ok: true,
            key: canonicalKey,
            replySent,
            markedRead,
            markedCount,
        });
        return true;
    }
    return false;
}
async function prepareComposition(ctx, req, readBody, sendJson) {
    const body = await readBody();
    const key = String(body?.key ?? '').trim();
    if (!key) {
        sendJson({ ok: false, code: 'missing_key', error: 'key 不能为空' }, 400);
        return null;
    }
    const headerTok = req.headers['x-agent-token'] !== undefined ? String(req.headers['x-agent-token'] || '').trim() : '';
    const effectiveTok = headerTok || String(body?.token ?? '').trim();
    if (!effectiveTok) {
        sendJson({ ok: false, code: 'missing_token', error: 'reserved2 模式必须携带会话令牌 token' }, 403);
        return null;
    }
    if (!ctx.agentTokenOk(key, effectiveTok)) {
        sendJson({ ok: false, code: 'invalid_token', error: 'agent token 无效' }, 403);
        return null;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, code: 'wrong_mode', error: '该接口仅 reserved2 模式可用' }, 403);
        return null;
    }
    const denySession = () => {
        sendJson({ ok: false, code: 'session_not_allowed', error: '目标不在当前模式允许范围内' }, 403);
        return null;
    };
    if (!ctx.v2SessionAllowed(key)) {
        return denySession();
    }
    if (!ctx.v2ToolEnabled('composeMusic')) {
        sendJson({ ok: false, code: 'tool_disabled', error: '工具未启用：qq_compose_music' }, 403);
        return null;
    }
    const target = validateRouteSessionTarget(key, body?.platform ?? body?.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, code: 'invalid_target', error: target.error }, target.status);
        return null;
    }
    const { kind, id, platform } = target;
    const canonicalKey = target.key || key;
    if (!ctx.modeAllowed(canonicalKey, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        return denySession();
    }
    if (!ctx.extensionManager || typeof ctx.extensionManager.runAction !== 'function') {
        sendJson({ ok: false, code: 'extension_unavailable', error: '扩展管理器未初始化，无法调用 AI 编曲工坊' }, 503);
        return null;
    }
    const st = ctx.getSocialV2State(canonicalKey);
    const isOwnerPrivate = typeof ctx.isOwnerChatSessionKey === 'function'
        ? Boolean(ctx.isOwnerChatSessionKey(canonicalKey))
        : kind === 'private' &&
            String(ctx.cfg?.ownerQQ || '').trim() !== '' &&
            String(id) === String(ctx.cfg.ownerQQ).trim();
    const liveTurnOwner = st?.lastWakeOwnerCtx && Date.now() - (Number(st.lastWakeOwnerCtx.at) || 0) < 15 * 60_000
        ? st.lastWakeOwnerCtx
        : resolveTurnComposerOwnerContext({
            st,
            cfg: ctx.cfg,
            key: canonicalKey,
            isOwnerSession: isOwnerPrivate,
        });
    const rawReplyText = typeof body?.replyText === 'string'
        ? extractAndStripHakimiScoreBlocks(body.replyText).cleanText.trim()
        : '';
    if (rawReplyText) {
        const guard = evaluateReplyGuard(rawReplyText, {
            shouldAudit: ctx.shouldAuditKey ? ctx.shouldAuditKey(canonicalKey) : true,
            hasKnownTokenFragment: ctx.hasKnownTokenFragment,
        });
        if (!guard.allowed || SENSITIVE_RE.test(rawReplyText)) {
            sendJson({
                ok: false,
                code: 'reply_blocked',
                error: `安全审计拦截：附带回复包含疑似敏感内容（${guard.reason || 'sensitive_pattern'}）`,
            }, 403);
            return null;
        }
    }
    const actRes = await ctx.extensionManager.runAction('fluidsynth-composer', 'composeScore', {
        score: body?.score,
        sessionKey: canonicalKey,
        isOwner: Boolean(liveTurnOwner?.isOwner),
        callerUserId: String(liveTurnOwner?.triggerUserId || ''),
        waitRender: body?.waitRender !== false,
    });
    if (!actRes?.ok) {
        const status = actRes?.status || 400;
        sendJson({
            ok: false,
            code: status === 404
                ? 'composer_not_installed'
                : status === 403
                    ? 'composer_disabled'
                    : 'composer_action_error',
            error: actRes?.error || '调用 AI 编曲工坊失败，请确认已在扩展市场安装并启用 fluidsynth-composer',
        }, status);
        return null;
    }
    return { body, key, canonicalKey, kind, id, st, actRes, rawReplyText };
}
