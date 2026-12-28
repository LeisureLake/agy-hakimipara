import { fallbackChannel } from '../runtime-error-telemetry.js';
import { parseOptionalFiniteNumber } from '../routes/social-v2-route-helpers.js';
import path from 'node:path';
import { DEFAULT_OWNER_PROACTIVE_SCHEDULE, normalizeOwnerProactiveSchedule } from '../owner-proactive.js';
export async function applyOwnerAction({ readBody, ctx, sendJson, }) {
    const body = await readBody();
    const action = String(body?.action || '').trim();
    let result = { ok: false, error: `未知操作: ${action}` };
    if (action === 'reschedule') {
        const delayMs = ctx.scheduleOwnerProactiveV2?.('', { reschedule: true }) ?? 0;
        result = { ok: true, action, delayMs };
    }
    else if (action === 'run_check_now') {
        result = ctx.runOwnerProactiveCheckNowV2?.('', {
            force: false,
            ignoreCooldown: body?.ignoreCooldown === true,
        }) ?? { ok: false, error: '未就绪' };
    }
    else if (action === 'force_trigger') {
        result = ctx.runOwnerProactiveCheckNowV2?.('', { force: true, ignoreCooldown: true }) ?? {
            ok: false,
            error: '未就绪',
        };
    }
    else if (action === 'enter_sleep') {
        result = ctx.enterOwnerSleepModeV2?.('', '控制台手动开启休眠', {
            alarmDelayMin: body?.alarmDelayMin,
            targetTime: body?.targetTime,
            tier: body?.tier,
            title: body?.title,
        }) ?? { ok: false, error: '未就绪' };
    }
    else if (action === 'cancel_sleep') {
        result = ctx.cancelOwnerSleepModeV2?.('', '控制台手动取消休眠') ?? { ok: false, error: '未就绪' };
    }
    else if (action === 'wake_reset') {
        result = ctx.wakeResetOwnerProactiveV2?.('', '控制台手动解除休眠/重置状态') ?? {
            ok: false,
            error: '未就绪',
        };
    }
    else if (action === 'create_alarm') {
        result = ctx.createOwnerEventAlarmV2?.('', {
            title: body?.title,
            tier: body?.tier,
            delayMin: body?.delayMin,
            targetTime: body?.targetTime,
            kind: body?.kind,
        }) ?? { ok: false, error: '未就绪' };
    }
    else if (action === 'cancel_alarm') {
        result = ctx.cancelOwnerEventAlarmV2?.('', String(body?.alarmId || ''), '控制台手动结束') ?? {
            ok: false,
            error: '未就绪',
        };
    }
    else if (action === 'adjust_slot') {
        result = ctx.adjustOwnerSlotByBotV2?.('', {
            slotIndex: body?.slotIndex,
            tier: body?.tier,
            name: body?.name,
            reason: body?.reason,
        }) ?? { ok: false, error: '未就绪' };
    }
    else if (action === 'clear_logs') {
        result = ctx.clearOwnerProactiveLogsV2?.('') ?? { ok: false, error: '未就绪' };
    }
    else if (action === 'reset_default_schedule') {
        const configFile = path.join(ctx.ROOT, 'config.json');
        const file = ctx.readConfigObject(configFile);
        const fileV2 = file.socialV2 && typeof file.socialV2 === 'object' && !Array.isArray(file.socialV2) ? file.socialV2 : {};
        const defSched = normalizeOwnerProactiveSchedule(DEFAULT_OWNER_PROACTIVE_SCHEDULE);
        file.socialV2 = {
            ...fileV2,
            proactive: {
                ...(fileV2.proactive ?? ctx.cfg.socialV2?.proactive ?? {}),
                ownerSchedule: defSched,
            },
        };
        ctx.atomicWriteJson(configFile, file);
        if (!ctx.cfg.socialV2 || typeof ctx.cfg.socialV2 !== 'object')
            ctx.cfg.socialV2 = {};
        if (!ctx.cfg.socialV2.proactive || typeof ctx.cfg.socialV2.proactive !== 'object')
            ctx.cfg.socialV2.proactive = {};
        ctx.cfg.socialV2.proactive.ownerSchedule = defSched;
        ctx.scheduleOwnerProactiveV2?.('', { reschedule: true });
        result = { ok: true, action, schedule: defSched };
    }
    const status = typeof ctx.getOwnerProactiveStatusV2 === 'function' ? ctx.getOwnerProactiveStatusV2() : null;
    sendJson({ ...result, status });
    return true;
}
export async function controlOwnerAgent({ readBody, canonicalSessionKey, sendJson, req, ctx, }) {
    const body = await readBody();
    const key = canonicalSessionKey(body?.key);
    if (!key) {
        sendJson({ ok: false, error: 'key 格式无效' }, 400);
        return true;
    }
    if (!req.headers['x-agent-token'] || !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    const isOwnerChat = typeof ctx.isOwnerChatSessionKey === 'function'
        ? Boolean(ctx.isOwnerChatSessionKey(key))
        : Boolean(typeof ctx.isOwnerQqSessionKey === 'function' ? ctx.isOwnerQqSessionKey(key) : false);
    if (!isOwnerChat) {
        sendJson({ ok: false, error: '该工具仅限管理员私聊会话调用' }, 403);
        return true;
    }
    const action = String(body?.action || '').trim();
    let result = { ok: false, error: `未知 action: ${action}` };
    if (action === 'status') {
        result = { ok: true };
    }
    else if (action === 'enter_sleep') {
        result = ctx.enterOwnerSleepModeV2?.(key, body?.reason ? `模型开启休眠（${String(body.reason).slice(0, 60)}）` : '模型判断进入休眠', {
            alarmDelayMin: body?.alarmDelayMin,
            targetTime: body?.targetTime,
            tier: body?.tier,
            title: body?.title,
        }) ?? { ok: false, error: '未就绪' };
    }
    else if (action === 'cancel_sleep') {
        result = ctx.cancelOwnerSleepModeV2?.(key, body?.reason ? `模型取消休眠（${String(body.reason).slice(0, 60)}）` : '模型判断取消休眠') ?? { ok: false, error: '未就绪' };
    }
    else if (action === 'create_alarm') {
        result = ctx.createOwnerEventAlarmV2?.(key, {
            title: body?.title,
            tier: body?.tier,
            delayMin: body?.delayMin,
            targetTime: body?.targetTime,
            kind: body?.kind,
        }) ?? { ok: false, error: '未就绪' };
    }
    else if (action === 'cancel_alarm') {
        result = ctx.cancelOwnerEventAlarmV2?.(key, String(body?.alarmId || ''), body?.reason || '模型确认已完成/取消') ?? { ok: false, error: '未就绪' };
    }
    else if (action === 'adjust_slot') {
        result = ctx.adjustOwnerSlotByBotV2?.(key, {
            slotIndex: body?.slotIndex,
            tier: body?.tier,
            name: body?.name,
            reason: body?.reason,
        }) ?? { ok: false, error: '未就绪' };
    }
    const status = typeof ctx.getOwnerProactiveStatusV2 === 'function' ? ctx.getOwnerProactiveStatusV2() : null;
    sendJson({
        ...result,
        summary: status
            ? {
                isSleeping: status.isSleeping,
                currentSlot: status.currentSlot,
                activeAlarms: (status.eventAlarms || []).map((a) => ({
                    id: a.id,
                    tier: a.tier,
                    title: a.title,
                    nextFireAt: a.nextFireAt,
                    nagCount: a.nagCount,
                    maxNagCount: a.maxNagCount,
                })),
            }
            : null,
    });
    return true;
}
export async function postSocialV2Activity({ readBody, ctx, sendJson, }) {
    const body = await readBody();
    const paused = body.paused === true;
    ctx.socialV2.paused = paused;
    if (paused) {
        ctx.clearAllSocialV2Timers();
        ctx.log('控制台：二代 AI 已暂停（唤醒/等待任务已停止）');
    }
    else {
        ctx.log('控制台：二代 AI 已恢复');
        for (const key of ctx.socialV2.conversations.keys()) {
            ctx.setupSleepTimerV2(key);
        }
        ctx.syncProactiveTimersV2?.();
    }
    ctx.saveSocialV2State();
    sendJson({ ok: true, paused: ctx.socialV2.paused });
    return true;
}
export async function postSocialV2Reset({ ctx, sendJson, }) {
    ctx.sessionEpoch++;
    ctx.sessionPromises.clear();
    ctx.clearAllSocialV2Timers();
    ctx.drainAllPromptQueues('二代状态已重置');
    for (const key of [...ctx.socialV2.conversations.keys()]) {
        const sid = ctx.state.sessions[key];
        if (sid) {
            delete ctx.state.sessions[key];
            // 与 retireSession / session-reset / workspace-reset 一致：先让 DSH 停下这个会话的活。
            // 少了这一步，DSH 会继续跑完在途/排队的 turn（token 照烧、副作用照做），
            // 而桥接这边已经把所有映射删掉 —— 输出被静默丢弃，agentToken 也已轮换（它的 MCP 发送全部 403）。
            ctx.stopRetiredSessionWork(sid, key);
            ctx.sessionModels.delete(sid);
            ctx.modelAppliedSessions.delete(sid);
            ctx.reverse.delete(sid);
            ctx.forgetDeliveryCursor(sid);
            ctx.collectors.delete(sid);
            ctx.v2TurnStartAt.delete(sid);
            ctx.turnLeaseNoted.delete(sid);
            ctx.toolCallNames.delete(sid);
            ctx.pendingSendToolCalls.delete(sid);
            ctx.sendToolSucceededSessions.delete(sid);
            // 订阅也要退掉，否则它会在每次重连时被重新 follow 并重发整份快照。
            ctx.api.events.forget?.(sid);
        }
        delete ctx.state.sessionPolicies[key];
        ctx.forgetAgentToken(key);
        ctx.ownerContext?.resetSession?.(key);
        ctx.socialV2.conversations.delete(key);
        ctx.seenForwardIds.delete(key);
    }
    ctx.saveState();
    ctx.pendingWakeKeys.clear();
    ctx.clearAllPendingWakeLeases();
    ctx.wakeConfigUpdatedKeys.clear();
    ctx.markReadCalledKeys.clear();
    ctx.wakeConfigMissCount.clear();
    ctx.socialV2.paused = false;
    try {
        ctx.atomicWriteJson(ctx.SOCIAL_V2_FILE, { conversations: {} });
    }
    catch (errorValue) {
        const error = errorValue;
        ctx.log('重置二代状态：写空状态文件失败:', error?.message ?? error);
    }
    ctx.log('控制台：二代 AI 状态已重置（会话、定时器、唤醒配置已清空，工具日志保留）');
    sendJson({ ok: true });
    return true;
}
export async function postSocialV2AffectionAdjust({ readBody, ctx, sendJson, req, resolveAffectionTargetFromSession, }) {
    const body = await readBody();
    const key = String(body?.key ?? '').trim();
    if (ctx.ownerContext?.isTargetKey?.(key)) {
        sendJson({ ok: false, error: '主人私聊已使用 外部角色，禁止本地记忆或好感度双写' }, 403);
        return true;
    }
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
        return true;
    }
    if (!req.headers['x-agent-token']) {
        sendJson({ ok: false, error: '必须携带会话 agent token' }, 403);
        return true;
    }
    const rawDelta = Number(body?.delta);
    if (!Number.isFinite(rawDelta)) {
        sendJson({ ok: false, error: 'delta 必须为数字' }, 400);
        return true;
    }
    const st = ctx.getSocialV2State(key);
    const tgt = resolveAffectionTargetFromSession(st, key, {
        target: body?.target ?? '',
        prevReadThroughSeq: Number.isSafeInteger(st.lastReadThroughSeq) ? st.lastReadThroughSeq : 0,
        reasonText: [body?.reason, body?.emotionLabel, body?.milestone].filter(Boolean).join(' '),
    });
    if (!tgt.userId && !tgt.nickname) {
        const errMsg = tgt.ambiguous
            ? `当前群聊近期有多位成员发言（${(tgt.candidateNames || []).join('、')}），请传入 target（对方昵称或 QQ 号）以防好感度加错对象`
            : '未能定位要调整好感度的目标成员，请提供 target 昵称或 QQ 号';
        sendJson({ ok: false, error: errMsg, ...(tgt.ambiguous ? { candidates: tgt.candidateNames } : {}) }, 400);
        return true;
    }
    const resAff = ctx.sqliteMemory?.applyAffectionDelta?.({
        groupId: tgt.groupId,
        userId: tgt.userId,
        nickname: tgt.nickname,
        delta: rawDelta,
        trustDelta: parseOptionalFiniteNumber(body?.trustDelta),
        intimacyDelta: parseOptionalFiniteNumber(body?.intimacyDelta),
        emotionTag: String(body?.emotionTag || '')
            .trim()
            .slice(0, 32),
        emotionLabel: String(body?.emotionLabel || '')
            .trim()
            .slice(0, 40),
        milestone: String(body?.milestone || '')
            .trim()
            .slice(0, 60),
        reason: String(body?.reason || '对话互动好感调整').slice(0, 100),
        isFriendlyBanter: Boolean(body?.isFriendlyBanter),
        source: 'llm_tool',
    });
    if (!resAff) {
        sendJson({ ok: false, error: '好感度存储未初始化' }, 503);
        return true;
    }
    st.lastAffectionEvalAt = Date.now();
    try {
        const ad = Number(resAff.appliedDelta) || 0;
        if (ad > 0)
            ctx.companionState?.nudgeMood?.({
                dValence: Math.min(10, ad * 2),
                dArousal: 2,
                reason: `${resAff.nickname || '群友'}互动升温`,
                source: 'qq_tool',
            });
        else if (ad < 0 && !body?.isFriendlyBanter)
            ctx.companionState?.nudgeMood?.({
                dValence: Math.max(-14, ad * 2.5),
                dArousal: 4,
                reason: `${resAff.nickname || '群友'}互动降好感`,
                source: 'qq_tool',
            });
    }
    catch (cause) {
        fallbackChannel.publish('routes.social-v2-wake-and-wait:fallback:handleSocialV2WakeAndWaitRoutes.nudgeMood', cause);
    }
    sendJson({
        ok: Boolean(resAff.ok || resAff.locked || resAff.skipped),
        target: resAff.nickname || resAff.userId || '',
        locked: Boolean(resAff.locked),
        skipped: Boolean(resAff.skipped),
        beforeScore: resAff.beforeScore,
        afterScore: resAff.afterScore,
        afterTrust: resAff.trust,
        afterIntimacy: resAff.intimacy,
        appliedDelta: resAff.appliedDelta ?? 0,
        stage: resAff.stage?.label || resAff.afterStage?.label || '',
        damped: Boolean(resAff.damped),
        damperNote: resAff.damperNote || '',
        reason: resAff.reason || '',
    });
    return true;
}
