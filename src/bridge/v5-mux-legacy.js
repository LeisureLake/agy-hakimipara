import { releaseWake, registerWake } from '../v5/wake-ownership.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { mdToPlain } from '../md-to-plain.js';
import { parsePlatformKey, isPrivateSessionKey } from '../platform-key.js';
import { computeTurnReadOnlyLeaseMs } from '../v5/turn-access-policy.js';
import { evaluateReplyGuard, sanitizeInterceptPreview, notifyInterceptedReply } from '../v5/reply-output-guard.js';
import { sanitizeMemeLookupTerm } from '../web-search.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { errorMessage } from './v5-mux-contracts.js';
const HARD_PROOF_OR_CODE_RE = /(?:证明|推导|微积分|矩阵|定理|方程|复杂度|源码|编译|报错|stack\s*trace|function\s*\(|```|\$\$|\\frac|\\int|\\sum)/i;
function inspectFallback(ports, { key, activeRoamTurn = null, hadExplicitMarkRead, hadExplicitWakeConfig }, plain, { socialV2 }) {
    const { isInternalSummaryOutput, v2SessionAllowed, v2ToolEnabled, getSocialV2State, isTimerWakeReason, shouldAuditKey, hasKnownTokenFragment, log, appendActivity, } = ports;
    const cleanedText = plain.replace(/^\[abuse\|gpt\]\s*/i, '').trim();
    const looksInternal = isInternalSummaryOutput(cleanedText);
    const looksRoamSkip = /^(?:好的[，,。！!]?\s*)?(?:这条|这个视频|先)?(?:先)?(?:不发|不分享|不说|不回|跳过|略过|保持潜水|继续潜水|先潜水)|(?:先不发了|继续潜水|保持潜水)[。！!~～]*$/i.test(cleanedText);
    const mentionsRoamVideo = Boolean(activeRoamTurn &&
        cleanedText &&
        !looksInternal &&
        !looksRoamSkip &&
        ((activeRoamTurn.bvid && cleanedText.toLowerCase().includes(String(activeRoamTurn.bvid).toLowerCase())) ||
            /https?:\/\/(?:www\.)?bilibili\.com\/video\/BV[0-9A-Za-z]+/i.test(cleanedText) ||
            /https?:\/\/b23\.tv\/[0-9A-Za-z]+/i.test(cleanedText)));
    const canForwardRoamFallback = Boolean(mentionsRoamVideo &&
        !socialV2?.paused &&
        (typeof v2SessionAllowed !== 'function' || v2SessionAllowed(key)) &&
        (typeof v2ToolEnabled !== 'function' || v2ToolEnabled('sendMessage')));
    const pst = isPrivateSessionKey(key) ? getSocialV2State(key) : null;
    const canForwardPrivateFallback = Boolean(!canForwardRoamFallback &&
        isPrivateSessionKey(key) &&
        !hadExplicitMarkRead &&
        !hadExplicitWakeConfig &&
        !isTimerWakeReason(pst?.lastWakeReason) &&
        Array.isArray(pst?.unread) &&
        pst.unread.length > 0 &&
        cleanedText &&
        !looksInternal);
    if (!canForwardRoamFallback && !canForwardPrivateFallback) {
        const hasSensitiveInternal = shouldAuditKey(key) && (hasKnownTokenFragment(plain) || SENSITIVE_RE.test(plain));
        if (hasSensitiveInternal) {
            log(`[reserved2] AI 内部输出（不自动转发，已脱敏）(${key})`);
            appendActivity(`${key} [reserved2] AI 内部输出（不自动转发，已脱敏）`);
        }
        else {
            log(`[reserved2] AI 内部输出（不自动转发）(${key}): ${plain.slice(0, 80)}`);
            appendActivity(`${key} [reserved2] AI 内部输出：${plain.slice(0, 80)}${plain.length > 80 ? '…' : ''}`);
        }
        return;
    }
    return { canForwardRoamFallback, cleanedText, pst };
}
async function forwardFallback(ports, event, plain, context) {
    const candidate = inspectFallback(ports, event, plain, context);
    if (!candidate)
        return;
    const { key } = event;
    const { cfg } = context;
    const { canForwardRoamFallback, cleanedText, pst } = candidate;
    const { shouldBlockSilentReply, log, appendActivity, botPermissions, hasKnownTokenFragment, shouldAuditKey, redactSensitiveText, sendToQQ, interceptOwnerCooldowns, getSocialV2State, lastSendSucceeded, ownerContext, recordSentMessagesV2, saveSocialV2State, readThroughSeqV2, acknowledgeMessagesV2, } = ports;
    if (shouldBlockSilentReply(key)) {
        log(`静默模式，拦截在途回复 (${key})`);
        appendActivity(`${key} 静默模式，拦截在途回复`);
        return;
    }
    const parsedFb = parsePlatformKey(key);
    if (canForwardRoamFallback && parsedFb?.kind === 'group' && botPermissions && typeof botPermissions.evaluate === 'function') {
        const permRes = botPermissions.evaluate({
            action: 'sendText',
            actorRole: 'autonomous',
            groupId: String(parsedFb.id),
            sessionKey: key,
            commit: true,
        });
        if (!permRes?.allowed) {
            log(`[reserved2] [bili-roam] 兜底转发被群权限/限频策略拦截 (${key})`);
            return;
        }
    }
    const cleanedPrivate = cleanedText;
    const hasKnownToken = hasKnownTokenFragment(cleanedPrivate);
    const replyGuardCheck = evaluateReplyGuard(cleanedPrivate, {
        shouldAudit: shouldAuditKey(key),
        hasKnownTokenFragment,
    });
    if (!replyGuardCheck.allowed || (shouldAuditKey(key) && (SENSITIVE_RE.test(cleanedPrivate) || hasKnownToken))) {
        const blockReason = replyGuardCheck.reason || `疑似包含敏感信息${hasKnownToken ? '（含会话令牌）' : ''}`;
        const safePrev = sanitizeInterceptPreview(cleanedPrivate, {
            redactSensitiveText,
            hasKnownTokenFragment,
        });
        log(`⚠️ 回复被安全策略拦截 (${key})，${blockReason}`);
        appendActivity(`${key} agent 回复被拦截（${blockReason}）${safePrev ? `｜摘要：${safePrev}` : ''}`);
        await notifyInterceptedReply({
            key,
            rawText: cleanedPrivate,
            reason: blockReason,
            cfg,
            sendToQQ,
            redactSensitiveText,
            hasKnownTokenFragment,
            cooldownMap: interceptOwnerCooldowns,
            sendSessionNotice: true,
            log,
        });
        return;
    }
    if (canForwardRoamFallback) {
        const stRoam = getSocialV2State(key);
        log(`[reserved2] [bili-roam] 模型裸文本分享未包标签，已自动兜底转发 (${key}) ${cleanedPrivate.length} 字`);
        appendActivity(`${key} [bili-roam] 兜底分享：${cleanedPrivate.slice(0, 80)}${cleanedPrivate.length > 80 ? '…' : ''}`);
        const receipt = await sendToQQ(key, cleanedPrivate, { ai: true });
        if (typeof receipt === 'boolean' ? receipt : lastSendSucceeded(key)) {
            ownerContext?.recordDeliveredText?.(key, [cleanedPrivate]);
            recordSentMessagesV2(key, [cleanedPrivate]);
            if (stRoam) {
                const nowRoam = Date.now();
                stRoam.lastAiReplyAt = nowRoam;
                stRoam.lastActionAt = nowRoam;
                if (stRoam.wakeConfig)
                    stRoam.wakeConfig.noActionCount = 0;
                saveSocialV2State({ key });
            }
        }
        return;
    }
    if (!pst)
        return;
    const snapSeq = readThroughSeqV2(pst);
    log(`[reserved2] 私聊未调发送工具，自动兜底转发文本回复 (${key}) ${cleanedPrivate.length} 字`);
    appendActivity(`${key} [reserved2] 私聊兜底回复：${cleanedPrivate.slice(0, 80)}${cleanedPrivate.length > 80 ? '…' : ''}`);
    const receipt = await sendToQQ(key, cleanedPrivate, { ai: true });
    if (typeof receipt === 'boolean' ? receipt : lastSendSucceeded(key)) {
        ownerContext?.recordDeliveredText?.(key, [cleanedPrivate]);
        acknowledgeMessagesV2(pst, snapSeq);
        recordSentMessagesV2(key, [cleanedPrivate]);
        saveSocialV2State({ key });
    }
    return;
}
async function deliverLegacyReply(ports, { key, isFarewell }, plain, { cfg, resetExitingFarewell }) {
    const { shouldBlockSilentReply, log, appendActivity, hasKnownTokenFragment, shouldAuditKey, redactSensitiveText, sendToQQ, interceptOwnerCooldowns, isSocialEnabled, planSocialTimeline, sendBurstToQQ, ownerContext, lastSendSucceeded, socialState, } = ports;
    if (shouldBlockSilentReply(key)) {
        log(`静默模式，拦截在途回复 (${key})`);
        appendActivity(`${key} 静默模式，拦截在途回复`);
        resetExitingFarewell(`社交模式：${key} 静默模式下退场回合被拦截，回到观望`);
        return;
    }
    const hasKnownToken = hasKnownTokenFragment(plain);
    const replyGuardCheck = evaluateReplyGuard(plain, {
        shouldAudit: shouldAuditKey(key),
        hasKnownTokenFragment,
    });
    if (!replyGuardCheck.allowed || (shouldAuditKey(key) && (SENSITIVE_RE.test(plain) || hasKnownToken))) {
        const blockReason = replyGuardCheck.reason || `疑似包含敏感信息${hasKnownToken ? '（含会话令牌）' : ''}`;
        const safePrev = sanitizeInterceptPreview(plain, { redactSensitiveText, hasKnownTokenFragment });
        log(`⚠️ 回复被安全策略拦截 (${key})，${blockReason}`);
        appendActivity(`${key} agent 回复被拦截（${blockReason}）${safePrev ? `｜摘要：${safePrev}` : ''}`);
        await notifyInterceptedReply({
            key,
            rawText: plain,
            reason: blockReason,
            cfg,
            sendToQQ,
            redactSensitiveText,
            hasKnownTokenFragment,
            cooldownMap: interceptOwnerCooldowns,
            sendSessionNotice: true,
            log,
        });
        resetExitingFarewell(`社交模式：${key} 退场发言被拦截，回到观望`);
        return;
    }
    async function sendOne(message) {
        const receipt = await sendToQQ(key, message, { ai: true });
        const delivered = typeof receipt === 'boolean' ? receipt : lastSendSucceeded(key);
        if (!delivered)
            throw new Error('QQ 单条回复未送达，保留交付游标');
        ownerContext?.recordDeliveredText?.(key, [message]);
    }
    if (isSocialEnabled()) {
        const timeline = planSocialTimeline(plain, cfg.social);
        const messages = timeline.main;
        log(`agent 回复 (${key}) ${plain.length} 字 → ${messages.length} 条`);
        appendActivity(`${key} agent 回复：${messages[0].slice(0, 80)}${messages.length > 1 ? '（分' + messages.length + '条）' : ''}${messages[0].length > 80 ? '…' : ''}`);
        let completed = true;
        if (messages.length > 1) {
            const delivered = await sendBurstToQQ(key, messages, cfg.social);
            completed = delivered?.length === messages.length;
            if (delivered?.length)
                ownerContext?.recordDeliveredText?.(key, delivered);
        }
        else {
            await sendOne(messages[0]);
        }
        const st = socialState(key);
        if (isFarewell) {
            st.phase = 'idle';
            st.activeDeadlineAt = 0;
            st.activeExitAt = 0;
            log(`社交模式：${key} 退场发言完成，进入观望`);
        }
        else if (st.phase === 'exiting') {
            log(`社交模式：${key} 退场期间旧回复完成，保持退场状态`);
        }
        else if (completed) {
            st.lastActiveMessageAt = Date.now();
            st.lastAiReplyAt = Date.now();
            log(`社交模式：发言完成，刷新活跃时间 (${key})`);
        }
        else {
            log(`社交模式：${key} 本轮发言未送达（QQ 发送失败），不刷新活跃时间`);
        }
    }
    else {
        log(`agent 回复 (${key}) ${plain.length} 字`);
        appendActivity(`${key} agent 回复：${plain.slice(0, 80)}${plain.length > 80 ? '…' : ''}`);
        await sendOne(plain);
    }
}
async function recoverThinkingGuard(ports, { key, sendToolSucceeded }, { cfg, socialV2 }) {
    const { runAsyncHostLookupForSession } = ports;
    const { getSocialV2State, canonicalV2Key, shouldBlockSilentReply, v2SessionAllowed, hostLookupUsedKeys, appendActivity, pendingWakeKeys, armPendingWakeLease, activeTurnReadOnlyLeases, log, deliverPrompt, disarmPendingWakeLease, resetThinkingGuardWakeConfig, sendToQQ, recordSentMessagesV2, } = ports;
    const stRescue = key ? getSocialV2State(key) : null;
    const lastHumanMsg = stRescue
        ? [...(Array.isArray(stRescue.unread) ? stRescue.unread : []), ...(Array.isArray(stRescue.recentMessages) ? stRescue.recentMessages : [])]
            .filter((m) => m && !m.isSelf)
            .at(-1)
        : null;
    const rawLastText = String(lastHumanMsg?.plain || lastHumanMsg?.text || '').trim();
    const cleanMemeQuery = sanitizeMemeLookupTerm(rawLastText);
    const isCasualShortMsg = Boolean(cleanMemeQuery.length >= 2 && cleanMemeQuery.length <= 90 && !HARD_PROOF_OR_CODE_RE.test(rawLastText));
    const canonRescueKey = key ? canonicalV2Key(key) || key : '';
    if (isCasualShortMsg &&
        canonRescueKey &&
        cfg.slang?.onlineLookup !== false &&
        !sendToolSucceeded &&
        !shouldBlockSilentReply(key) &&
        !socialV2.paused &&
        v2SessionAllowed(key) &&
        !hostLookupUsedKeys.has(canonRescueKey)) {
        hostLookupUsedKeys.add(canonRescueKey);
        appendActivity(`${key} 🔍 防长思考自动转联网查梗救援：${cleanMemeQuery.slice(0, 36)}`);
        try {
            const lkp = await runAsyncHostLookupForSession(key, { lookupType: 'slang', query: cleanMemeQuery }, stRescue);
            const rescuePrompt = [
                `【防卡死极速接梗救援】上一轮你在内部思考拆解「${cleanMemeQuery}」耗时过长已被宿主中断。严禁在 thinking 中反复拆字硬猜！宿主已自动为你检索该词条/梗的背景：`,
                lkp.continuationPrompt,
                '请勿长考（思考控制在 2 句以内），若看懂了梗就自然俏皮接一句，若仍不确定也可坦率装傻或反问群友是什么新梗（绝不要说“CPU烧了”或“硬核证明”）！',
            ].join('\n\n');
            const ownsWake = registerWake(pendingWakeKeys, key, armPendingWakeLease);
            const prevLease = activeTurnReadOnlyLeases.get(canonRescueKey);
            if (prevLease) {
                activeTurnReadOnlyLeases.set(canonRescueKey, {
                    ...prevLease,
                    expiresAt: Date.now() + computeTurnReadOnlyLeaseMs(cfg),
                });
            }
            log(`[reserved2] 🚀 触发防长思考联网查梗救援 (${key}, query="${cleanMemeQuery}", hits=${lkp.hitCount})`);
            void deliverPrompt(key, rescuePrompt, {
                beforeDispatch: ownsWake,
                silent: true,
                promptPreview: `[thinking-guard-meme-rescue] ${cleanMemeQuery.slice(0, 36)}`,
            }).catch((rescueErr) => {
                if (!releaseWake(pendingWakeKeys, key, disarmPendingWakeLease, ownsWake))
                    return;
                resetThinkingGuardWakeConfig(key);
                log(`[reserved2] 防长思考联网查梗救援投递失败 (${key}): ${rescueErr?.message ?? rescueErr}`);
            });
            return true;
        }
        catch (rescueLookupErr) {
            log(`[reserved2] 防长思考联网查梗异常 (${key}): ${errorMessage(rescueLookupErr) ?? rescueLookupErr}`);
        }
    }
    appendActivity(`${key} 🛡️ 防长思考熔断：思考过长已中止，自动脱身`);
    resetThinkingGuardWakeConfig(key);
    if (!sendToolSucceeded && !shouldBlockSilentReply(key) && !socialV2.paused) {
        const bailoutMsg = isCasualShortMsg
            ? '喵？这串暗号有点超纲了，快给本猫科普一下是什么新梗～'
            : '差点被这道难题把 CPU 想冒烟了…这种硬核证明还是交给人类科学家吧，本猫不推了！';
        await sendToQQ(key, bailoutMsg, { ai: true }).catch((cause) => fallbackChannel.publish('bridge.v5-mux-legacy:notify:recoverThinkingGuard.sendToQQ', cause));
        recordSentMessagesV2(key, [bailoutMsg]);
    }
    return false;
}
export async function handleLegacyOrFallbackTurnEnd(services, event) {
    const ports = services.lifecycle;
    const { key, ended, isFarewell, sendToolSucceeded, fastEnvelopeHandled, fastEnvelopeMatched } = event;
    const { clearPendingRoamCover } = ports;
    const { getCfg, getCurrentMode, getSocialV2, socialState, log, isSilentMarker, SILENT_MARKER, isSocialEnabled, reportTurnFailure, shouldBlockSilentReply, appendActivity, sendToQQ, } = ports;
    const cfg = getCfg();
    const currentMode = getCurrentMode();
    const socialV2 = getSocialV2();
    const resetExitingFarewell = (msg) => {
        if (!isFarewell)
            return;
        const st = socialState(key);
        if (st.phase === 'exiting') {
            st.phase = 'idle';
            st.activeDeadlineAt = 0;
            st.activeExitAt = 0;
            if (msg)
                log(msg);
        }
    };
    const context = { cfg, socialV2, resetExitingFarewell };
    const replyText = ended.text.trim();
    if (ended.reason.kind === 'completed' && replyText) {
        const plain = mdToPlain(ended.text);
        if (!plain.trim()) {
            log(`agent 回复为空（仅格式/空白）(${key})`);
            resetExitingFarewell(`社交模式：${key} 空退场回合，回到观望`);
            return;
        }
        if (isSilentMarker(plain)) {
            log(`社交模式：AI 选择静默（${SILENT_MARKER}）(${key})`);
            resetExitingFarewell(`社交模式：${key} 退场选择静默，回到观望`);
            return;
        }
        if (sendToolSucceeded) {
            const hasExplicitCatReply = /<cat-reply\b[^>]*>[\s\S]*?<\/cat-reply>/i.test(String(ended.text || ''));
            if (!hasExplicitCatReply) {
                log(`工具已发送消息，跳过自动转发 (${key})`);
                resetExitingFarewell(`社交模式：${key} 工具发送后退场完成，回到观望`);
                return;
            }
        }
        if (fastEnvelopeHandled || fastEnvelopeMatched) {
            return;
        }
        if (!isSocialEnabled() && currentMode === 'reserved2') {
            return forwardFallback(services.fallback, event, plain, context);
        }
        return deliverLegacyReply(services.reply, event, plain, context);
    }
    else if (ended.reason.kind === 'error') {
        clearPendingRoamCover(key);
        const errorMessage = String(ended.reason?.message || ended.reason?.error?.message || '');
        const isThinkingGuard = Boolean(ended.reason?.thinkingGuardTripped || ended.reason?.error?.thinkingGuardTripped) ||
            /单步思考超过防卡死上限/.test(errorMessage);
        const isToolStall = Boolean(ended.reason?.toolStallTripped || ended.reason?.error?.toolStallTripped);
        if (isToolStall) {
            const detail = ended.reason?.error || { message: ended.reason?.message || '客户端工具调用超时' };
            await reportTurnFailure(key, 'error', detail, !sendToolSucceeded);
        }
        else if (isThinkingGuard) {
            log(`🛡️ 触发防长思考熔断 (${key})：${errorMessage}`);
            if (currentMode === 'reserved2') {
                if (await recoverThinkingGuard(services.recovery, event, context))
                    return;
            }
            else if (!sendToolSucceeded && !shouldBlockSilentReply(key)) {
                appendActivity(`${key} 🛡️ 防长思考熔断：思考过长已中止，自动脱身`);
                await sendToQQ(key, '差点把脑子想冒烟了，这道硬核证明本猫不硬推啦～', { ai: true }).catch((cause) => fallbackChannel.publish('bridge.v5-mux-legacy:notify:handleLegacyOrFallbackTurnEnd.sendToQQ', cause));
            }
        }
        else {
            await reportTurnFailure(key, 'error', ended.reason.error);
        }
        resetExitingFarewell(`社交模式：${key} 退场发言出错，回到观望`);
    }
    else if (ended.reason.kind === 'aborted') {
        await reportTurnFailure(key, 'aborted');
        resetExitingFarewell(`社交模式：${key} 退场发言中止，回到观望`);
    }
    else if (!replyText) {
        log(`回合完成但无文本 (${key})`);
        resetExitingFarewell(`社交模式：${key} 退场回合无文本，回到观望`);
    }
}
