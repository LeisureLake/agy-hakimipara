import { fallbackChannel } from '../runtime-error-telemetry.js';
import { DispatchNotice, chooseRemoteTaskSession, cleanRoutingText, normalizeSessionKeyForRouting, normalizeTaskIdToken, selectReusableCandidates, } from '../remote-task-routing.js';
import { normalizeRemoteTaskConfig, isGroupSessionKey, isPrivateSessionKeyLocal, parseRemoteTaskCommand, normalizeAgyKeywordToCommand, } from '../remote-task/command-and-prompt.js';
import {} from './remote-runner-context.js';
function formatTaskPhaseLabel(task) {
    if (!task)
        return '未知';
    if (task.status === 'completed')
        return '已完成';
    if (task.status === 'failed')
        return '失败';
    if (task.status === 'interrupted')
        return '已中断';
    if (task.status === 'cancelled')
        return '已取消';
    if (task.phase === 'waiting_owner_decision')
        return '等待管理员拍板';
    if (task.phase === 'waiting_approval')
        return '等待桌面端权限确认';
    if (task.phase === 'queued')
        return '排队等待续接';
    if (task.phase === 'starting')
        return '启动中';
    return '执行中';
}
async function startMultiturn(input, { sessionKey, normSessionKey, incomingChannel, userId, mtCmd }, existingMt, pfx) {
    const { getMultiturnRunningTask, cancelTask, resolveConfiguredModel, multiturnSessions, schedulePersist, sendDirectIm, dispatchTask, syncMultiturnAfterDispatch, buildMultiturnReuseTarget, } = input;
    if (mtCmd.action === 'new') {
        const prevRunningMt = existingMt ? getMultiturnRunningTask(existingMt) : null;
        if (prevRunningMt) {
            await cancelTask(prevRunningMt.taskId, sessionKey);
        }
        const nextMt = {
            active: true,
            paused: false,
            taskId: '',
            rootTaskId: '',
            conversationId: '',
            model: mtCmd.modelOverride || existingMt?.model || resolveConfiguredModel(),
            userId: String(userId ?? ''),
            updatedAt: Date.now(),
        };
        multiturnSessions.set(normSessionKey, nextMt);
        schedulePersist(true);
        if (!mtCmd.taskText) {
            await sendDirectIm(sessionKey, '🆕 已轮换为全新连续任务会话，下一条追问将自动新建 Antigravity 会话。');
            return { handled: true };
        }
        const dispatched = dispatchTask({
            originKey: sessionKey,
            platform: incomingChannel === 'wechat' ? 'wechat' : 'qq',
            userId,
            taskText: mtCmd.taskText,
            modelOverride: mtCmd.modelOverride,
            initialTaintReasons: [],
            reuseTarget: null,
            routingReason: 'multiturn_rotate_new',
        });
        syncMultiturnAfterDispatch(normSessionKey, dispatched, userId);
        return { handled: true };
    }
    // mtCmd.action === 'mt'
    if (!mtCmd.taskText) {
        const stateText = existingMt?.active
            ? `当前连续模式：${existingMt.paused ? '已挂起/后台' : '前台活跃'}（${existingMt.taskId || '待首轮'}）`
            : '当前未开启连续多轮模式';
        await sendDirectIm(sessionKey, [
            `AGY 连续多轮远程任务（${stateText}）：`,
            `• ${pfx} [--pro|--flash] <任务>：开启或继续连续多轮任务`,
            `• ${pfx}-pause：切回日常聊天（运行中不中断，转后台完成后通知）`,
            `• ${pfx}-continue [追问]：接回后台/挂起会话`,
            `• ${pfx}-cancel：仅中断当前轮次（保留会话）`,
            `• ${pfx}-new [任务]：轮换为全新会话`,
            `• ${pfx}-end：结束连续任务并恢复日常聊天`,
            `• ${pfx}-status：查看连续会话状态`,
        ].join('\n'));
        return { handled: true };
    }
    let mt = existingMt;
    if (!mt || !mt.active) {
        mt = {
            active: true,
            paused: false,
            taskId: '',
            rootTaskId: '',
            conversationId: '',
            model: mtCmd.modelOverride || resolveConfiguredModel(),
            userId: String(userId ?? ''),
            updatedAt: Date.now(),
        };
        multiturnSessions.set(normSessionKey, mt);
    }
    else {
        mt.paused = false;
        mt.updatedAt = Date.now();
        if (mtCmd.modelOverride)
            mt.model = mtCmd.modelOverride;
    }
    const reuseTarget = buildMultiturnReuseTarget(mt);
    const dispatched = dispatchTask({
        originKey: sessionKey,
        platform: incomingChannel === 'wechat' ? 'wechat' : 'qq',
        userId,
        taskText: mtCmd.taskText,
        modelOverride: mtCmd.modelOverride,
        initialTaintReasons: [],
        reuseTarget,
        routingReason: reuseTarget ? 'multiturn_followup' : 'multiturn_start',
    });
    syncMultiturnAfterDispatch(normSessionKey, dispatched, userId);
    return { handled: true };
}
async function handleMultiturn(input, request) {
    const { mtCmd, sessionKey, normSessionKey, incomingChannel, userId } = request;
    const { multiturnSessions, sendDirectIm, getMultiturnRunningTask, resolveConfiguredModel, schedulePersist, cancelTask, buildMultiturnReuseTarget, dispatchTask, syncMultiturnAfterDispatch, } = input;
    const pfx = incomingChannel === 'wechat' ? '#mt' : '/mt';
    const existingMt = multiturnSessions.get(normSessionKey);
    if (mtCmd.action === 'status') {
        if (!existingMt || !existingMt.active) {
            await sendDirectIm(sessionKey, `当前会话未开启连续多轮模式。发送 ${pfx} <任务内容> 即可开启。`);
            return { handled: true };
        }
        const runningMt = getMultiturnRunningTask(existingMt);
        const stateLabel = existingMt.paused
            ? runningMt
                ? `后台运行中 (${runningMt.taskId})`
                : '已挂起（保留会话，前台日常聊天）'
            : runningMt
                ? `前台运行中 (${runningMt.taskId})`
                : '前台待命（私聊可直接发消息追问）';
        await sendDirectIm(sessionKey, `连续多轮任务状态：${stateLabel}\n• 绑定任务：${existingMt.taskId || '待首轮创建'} | 模型：${existingMt.model || resolveConfiguredModel()}\n• 指令：${pfx}-pause 切后台 | ${pfx}-continue [追问] 接回 | ${pfx}-cancel 中断本轮 | ${pfx}-end 结束`);
        return { handled: true };
    }
    if (mtCmd.action === 'pause') {
        if (!existingMt || !existingMt.active) {
            await sendDirectIm(sessionKey, '当前没有活跃的连续多轮任务可挂起。');
            return { handled: true };
        }
        existingMt.paused = true;
        existingMt.updatedAt = Date.now();
        schedulePersist(true);
        const runningMt = getMultiturnRunningTask(existingMt);
        await sendDirectIm(sessionKey, runningMt
            ? `⏸ 已切回日常聊天，当前任务 [${runningMt.taskId}] 继续在后台运行（完成后自动通知）；随时发 ${pfx}-continue 接回。`
            : `⏸ 已挂起连续任务（保留会话上下文），随时发 ${pfx}-continue [追问] 接回。`);
        return { handled: true };
    }
    if (mtCmd.action === 'cancel') {
        if (!existingMt || !existingMt.active) {
            await sendDirectIm(sessionKey, '当前没有活跃的连续多轮任务。');
            return { handled: true };
        }
        const runningMt = getMultiturnRunningTask(existingMt);
        const cancelled = runningMt ? await cancelTask(runningMt.taskId, sessionKey) : null;
        await sendDirectIm(sessionKey, cancelled
            ? `🛑 已中断本轮任务 [${cancelled.taskId}]（连续会话与${existingMt.paused ? '挂起' : '前台'}状态已保留）。`
            : '当前连续会话没有正在运行的轮次。');
        return { handled: true };
    }
    if (mtCmd.action === 'end') {
        if (!existingMt || !existingMt.active) {
            await sendDirectIm(sessionKey, '当前没有活跃的连续多轮任务。');
            return { handled: true };
        }
        const runningMt = getMultiturnRunningTask(existingMt);
        if (runningMt)
            await cancelTask(runningMt.taskId, sessionKey);
        multiturnSessions.delete(normSessionKey);
        schedulePersist(true);
        await sendDirectIm(sessionKey, '✅ 已结束连续多轮任务会话，已恢复正常日常聊天。');
        return { handled: true };
    }
    if (mtCmd.action === 'continue') {
        if (!existingMt || !existingMt.active) {
            await sendDirectIm(sessionKey, `当前没有已挂起或后台运行中的连续任务，请先发送 ${pfx} <任务内容> 开启。`);
            return { handled: true };
        }
        existingMt.paused = false;
        existingMt.updatedAt = Date.now();
        if (mtCmd.modelOverride)
            existingMt.model = mtCmd.modelOverride;
        schedulePersist(true);
        if (!mtCmd.taskText) {
            const runningMt = getMultiturnRunningTask(existingMt);
            await sendDirectIm(sessionKey, runningMt
                ? `▶️ 已接回连续任务前台（[${runningMt.taskId}] 仍在运行中，可直接发追问排队）。`
                : `▶️ 已接回连续任务前台（绑定 ${existingMt.taskId || '当前会话'}），${isGroupSessionKey(sessionKey) ? `发送 ${pfx} <追问>` : '直接发消息'}即可继续。`);
            return { handled: true };
        }
        const reuseTarget = buildMultiturnReuseTarget(existingMt);
        const dispatched = dispatchTask({
            originKey: sessionKey,
            platform: incomingChannel === 'wechat' ? 'wechat' : 'qq',
            userId,
            taskText: mtCmd.taskText,
            modelOverride: mtCmd.modelOverride || '',
            initialTaintReasons: [],
            reuseTarget,
            routingReason: reuseTarget ? 'multiturn_continue' : 'multiturn_new',
        });
        syncMultiturnAfterDispatch(normSessionKey, dispatched, userId);
        return { handled: true };
    }
    return startMultiturn(input, request, existingMt, pfx);
}
async function dispatchRequest(input, { parsed, incomingChannel, sessionKey, forwardIds, raw, quotedNonOwner, hasMedia, cfg, userId }) {
    const { sendDirectIm, recentTaskIds, tasksById, semanticAux, routeSessionFn, log, resolveRemoteBackendMode, inspectDesktopInputFn, homeDir, dispatchTask, } = input;
    const prefixCmd = incomingChannel === 'wechat' ? '#agy' : '/agy';
    if (!parsed.taskText) {
        const prefixHint = incomingChannel === 'wechat' ? '#agy <任务内容>' : '/agy <任务内容>（或 #agy <任务内容>）';
        await sendDirectIm(sessionKey, `用法：${prefixHint}（智能续接/新建），可选 ${prefixCmd} 新建 <任务>、${prefixCmd} 继续 T编号 [补充]、${prefixCmd} 状态，以及 --pro / --flash / --flash_lite`);
        return { handled: true };
    }
    const initialTaintReasons = [];
    if (Array.isArray(forwardIds) && forwardIds.length > 0)
        initialTaintReasons.push('forwarded_message');
    if (/\[合并转发/.test(raw))
        initialTaintReasons.push('forwarded_message');
    if (quotedNonOwner)
        initialTaintReasons.push('untrusted_quote');
    if (hasMedia)
        initialTaintReasons.push('inline_media');
    const rtCfg = normalizeRemoteTaskConfig(cfg?.remoteTask);
    const allTaskRecords = recentTaskIds.map((id) => tasksById.get(id)).filter((t) => t !== undefined);
    const reuseCandidates = parsed.fresh
        ? []
        : selectReusableCandidates(allTaskRecords, {
            originKey: sessionKey,
            userId: String(userId),
            refTaskId: parsed.refTaskId || '',
            maxAgeMs: rtCfg.sessionReuseMaxAgeMs,
        });
    let routeDecision = { action: 'new', chosen: null, reason: 'default_new' };
    try {
        routeDecision = await chooseRemoteTaskSession({
            op: parsed,
            candidates: reuseCandidates,
            smartRouting: rtCfg.smartRouting,
            semanticAux: cfg?.semanticAux?.enabled ? semanticAux : null,
            routerFn: routeSessionFn,
            routerTimeoutMs: rtCfg.routerTimeoutMs,
            maxAgeMs: rtCfg.sessionReuseMaxAgeMs,
            commandPrefix: prefixCmd,
            log,
        });
    }
    catch (routeErr) {
        if (routeErr instanceof DispatchNotice) {
            await sendDirectIm(sessionKey, routeErr.message);
            return { handled: true };
        }
        log(`[remote-task] 派工路由异常，已回退新建会话: ${routeErr?.message ?? routeErr}`);
    }
    const chosenTarget = routeDecision.action === 'resume' ? routeDecision.chosen : null;
    if (chosenTarget?.conversationId && resolveRemoteBackendMode() !== 'agy-cli' && typeof inspectDesktopInputFn === 'function') {
        let hasDesktopInput = false;
        try {
            hasDesktopInput = Boolean(await inspectDesktopInputFn(chosenTarget.conversationId, homeDir));
        }
        catch (cause) {
            fallbackChannel.publish('remote-task-runner:fallback:tryHandleIncomingMessage.inspectDesktopInputFn', cause);
        }
        if (hasDesktopInput) {
            if (isGroupSessionKey(sessionKey)) {
                await sendDirectIm(sessionKey, `⚠️ 会话 ${chosenTarget.rootTaskId} 已有桌面端人工输入，为避免将桌面隐私内容带回群聊，请在桌面端继续，或使用 ${prefixCmd} 新建 <任务内容>。`);
                return { handled: true };
            }
            if (!parsed.refTaskId) {
                await sendDirectIm(sessionKey, `⚠️ 会话 ${chosenTarget.rootTaskId} 已有桌面端人工输入，如需继续复用该会话，请明确发送 ${prefixCmd} 继续 ${chosenTarget.taskId} <补充要求>，或用 ${prefixCmd} 新建 <任务内容>。`);
                return { handled: true };
            }
        }
    }
    dispatchTask({
        originKey: sessionKey,
        platform: incomingChannel,
        userId,
        taskText: parsed.taskText,
        modelOverride: parsed.modelOverride,
        initialTaintReasons,
        reuseTarget: chosenTarget,
        routingReason: routeDecision.reason,
    });
    return { handled: true };
}
async function handleExisting(input, { sessionKey, incomingChannel, userId, parsed }) {
    const { sendDirectIm, pruneOldTasks, tasksById, pendingDecisionsById, standbyPool, recentTaskIds, cancelTask, tryResolvePendingDecision } = input;
    if (parsed.kind === 'help') {
        const prefixHint = incomingChannel === 'wechat' ? '#agy' : '/agy';
        const helpMsg = [
            `${prefixHint} <任务内容> · 智能判断续接原会话或新建（省 token 缓存）`,
            `${prefixHint} 新建 <任务内容> · 强制另开新会话`,
            `${prefixHint} 继续 T2 [补充要求] · 指定续派到 T2 所在会话（也支持 ${prefixHint} T2）`,
            `${prefixHint} 状态 [T编号] · 查看运行与近期可续派任务编号`,
            `${prefixHint} 取消 [T编号] · 中止运行/排队中的任务`,
            `${incomingChannel === 'wechat' ? '#mt' : '/mt'} <任务内容> · 开启连续多轮模式（支持 -pause 切后台 / -continue 接回 / -end 结束）`,
            '可选模型前缀：--pro / --flash / --flash_lite',
        ].join('\n');
        await sendDirectIm(sessionKey, helpMsg);
        return { handled: true };
    }
    if (parsed.kind === 'status') {
        pruneOldTasks();
        const normKey = normalizeSessionKeyForRouting(sessionKey);
        const filterTid = parsed.taskId ? normalizeTaskIdToken(parsed.taskId) : '';
        const running = [...tasksById.values()].filter((t) => t.status === 'running');
        const pendingCnt = pendingDecisionsById.size;
        const poolModels = [...standbyPool.keys()];
        const header = running.length > 0
            ? `运行中任务 (${running.length})：${running.map((t) => `${t.taskId}[${t.phase === 'queued' ? '排队·' : ''}${t.model}${t.taintReasons.size ? '·污染保护' : ''}]`).join('、')}；待拍板：${pendingCnt}；预热池：${poolModels.join(',') || '按需预热'}`
            : `当前无运行中远程任务；待拍板：${pendingCnt}；预热池：${poolModels.join(',') || '就绪/待预热'}`;
        const sessionTasks = recentTaskIds
            .map((id) => tasksById.get(id))
            .filter((t) => !!t && normalizeSessionKeyForRouting(t.originKey) === normKey)
            .filter((t) => !filterTid || t.taskId === filterTid || t.rootTaskId === filterTid)
            .reverse()
            .slice(0, 6);
        const lines = [header];
        if (sessionTasks.length > 0) {
            lines.push('本会话近期任务（可用 /agy 继续 T编号 续派）：');
            for (const t of sessionTasks) {
                const chain = t.parentTaskId ? `续接 ${t.parentTaskId}` : '新会话';
                const titlePreview = cleanRoutingText(t.subject || t.taskText, 36);
                lines.push(`- ${t.taskId} · ${formatTaskPhaseLabel(t)} · ${t.model} · ${chain} · ${titlePreview}`);
            }
        }
        else if (filterTid) {
            lines.push(`本会话未找到任务 ${filterTid}。`);
        }
        await sendDirectIm(sessionKey, lines.join('\n'));
        return { handled: true };
    }
    if (parsed.kind === 'cancel') {
        const cancelled = await cancelTask(parsed.taskId, sessionKey);
        await sendDirectIm(sessionKey, cancelled ? `🛑 已中止远程任务 [${cancelled.taskId}]。` : '当前没有匹配的可取消运行中任务。');
        return { handled: true };
    }
    if (parsed.kind === 'answer') {
        if (!parsed.answer) {
            await sendDirectIm(sessionKey, '请在 #答（或 /答）后附上你的决定，例如：#答 1 或 #答 同意执行');
            return { handled: true };
        }
        const resolved = tryResolvePendingDecision({
            sessionKey,
            decisionId: parsed.decisionId,
            answerText: parsed.answer,
            userId,
        });
        if (!resolved) {
            await sendDirectIm(sessionKey, '当前会话没有正在等待拍板的远程任务。');
            return { handled: true };
        }
        void sendDirectIm(sessionKey, `👌 已收到决定 [${resolved.decisionId}]，任务 [${resolved.taskId}] 继续执行~`);
        return { handled: true };
    }
    return { handled: false };
}
async function privateFollowup(input, { sessionKey, normSessionKey, incomingChannel, userId }, activeMt, raw) {
    const { getMultiturnRunningTask, cancelTask, multiturnSessions, sendDirectIm, buildMultiturnReuseTarget, dispatchTask, syncMultiturnAfterDispatch, } = input;
    if (/^(?:结束|结束任务|退出连续任务|退出多轮)[吧了啊！!。.~～]*$/i.test(raw)) {
        const runningMt = getMultiturnRunningTask(activeMt);
        if (runningMt)
            await cancelTask(runningMt.taskId, sessionKey);
        multiturnSessions.delete(normSessionKey);
        await sendDirectIm(sessionKey, '✅ 已结束连续多轮任务会话，已恢复正常日常聊天。');
        return { handled: true };
    }
    const reuseTarget = buildMultiturnReuseTarget(activeMt);
    const dispatched = dispatchTask({
        originKey: sessionKey,
        platform: incomingChannel === 'wechat' ? 'wechat' : 'qq',
        userId,
        taskText: raw,
        modelOverride: '',
        initialTaintReasons: [],
        reuseTarget,
        routingReason: reuseTarget ? 'multiturn_private_followup' : 'multiturn_private_start',
    });
    syncMultiturnAfterDispatch(normSessionKey, dispatched, userId);
    return { handled: true };
}
export function createInbox(input) {
    const { getCfg, isEnabled, isAuthorizedAdmin, parseMultiturnCommand, hasPendingDecision, sendDirectIm, resolveTaskIdByQuotedMessage, multiturnSessions, tryResolvePendingDecision, } = input;
    async function tryHandleIncomingMessage({ key, kind, incomingChannel = 'qq', userId, plainContent, isOwner = false, forwardIds = [], quotedNonOwner = false, quotedMessageId = null, hasMedia = false, cfg = getCfg(), }) {
        if (!isEnabled())
            return { handled: false };
        const sessionKey = String(key ?? '').trim();
        const raw = String(plainContent ?? '').trim();
        if (!sessionKey || !raw)
            return { handled: false };
        let effectiveRaw = raw;
        let parsed = parseRemoteTaskCommand(effectiveRaw);
        const adminOk = isAuthorizedAdmin({
            userId,
            isOwner,
            channel: incomingChannel,
            cfg,
        });
        const normSessionKey = normalizeSessionKeyForRouting(sessionKey);
        // 连续多轮对话桥指令（/mt、/mt-pause、/mt-continue、/mt-cancel、/mt-end、/mt-new、/mt-status）
        let mtCmd = !parsed ? parseMultiturnCommand(effectiveRaw) : null;
        // 免斜杠 AGY 关键词直通（如「AGY 查一下日志」「让AGY把测试跑一下」「AGY 暂停/接回/状态/取消」）
        const rtKeywordEnabled = normalizeRemoteTaskConfig(cfg?.remoteTask).allowKeywordTrigger;
        if (!parsed && !mtCmd && adminOk && rtKeywordEnabled && !hasPendingDecision(sessionKey)) {
            const rewritten = normalizeAgyKeywordToCommand(effectiveRaw);
            if (rewritten) {
                effectiveRaw = rewritten;
                mtCmd = parseMultiturnCommand(rewritten);
                if (!mtCmd)
                    parsed = parseRemoteTaskCommand(rewritten);
            }
        }
        const conversation = { sessionKey, normSessionKey, incomingChannel, userId };
        if (mtCmd) {
            if (!adminOk) {
                await sendDirectIm(sessionKey, '为了安全，仅管理员可使用连续多轮远程任务哦~');
                return { handled: true };
            }
            return handleMultiturn(input, { ...conversation, mtCmd });
        }
        // 引用远程任务气泡免前缀直接续派 / 追补排队 / 取消（不抢占挂起拍板和斜杠命令）
        if (!parsed && adminOk && !raw.startsWith('/') && !hasPendingDecision(sessionKey) && quotedMessageId) {
            const quotedTid = resolveTaskIdByQuotedMessage(quotedMessageId);
            if (quotedTid) {
                if (/^(?:取消|停止|停掉|别跑了|中止|算了别跑了|cancel|stop)[吧了啊！!。.~～]*$/i.test(raw)) {
                    parsed = { kind: 'cancel', taskId: quotedTid, isSlash: false };
                }
                else {
                    parsed = {
                        kind: 'dispatch',
                        taskText: raw,
                        modelOverride: '',
                        fresh: false,
                        refTaskId: quotedTid,
                        isSlash: false,
                    };
                }
            }
        }
        // 私聊连续多轮前台活跃态：免前缀自动追问并静默拦截日常猫猫回复（群聊与挂起态绝不劫持）
        if (!parsed && adminOk && !isGroupSessionKey(sessionKey) && !raw.startsWith('/') && !hasPendingDecision(sessionKey)) {
            const activeMt = multiturnSessions.get(normSessionKey);
            if (activeMt && activeMt.active && !activeMt.paused) {
                return privateFollowup(input, conversation, activeMt, raw);
            }
        }
        if (parsed) {
            if (!adminOk) {
                if (parsed.kind === 'dispatch') {
                    await sendDirectIm(sessionKey, '为了安全，仅管理员可调用远程反重力任务哦~');
                    return { handled: true };
                }
                return { handled: false };
            }
            if (parsed.kind === 'dispatch')
                return dispatchRequest(input, { ...conversation, parsed, forwardIds, raw, quotedNonOwner, hasMedia, cfg });
            if (['help', 'status', 'cancel', 'answer'].includes(parsed.kind))
                return handleExisting(input, { ...conversation, parsed });
        }
        // 私聊免前缀秒级拍板：管理员在私聊直接回复数字或文字（且不是其他斜杠命令）即可 0ms 唤醒挂起 Promise
        const isPriv = kind === 'private' || isPrivateSessionKeyLocal(sessionKey);
        if (isPriv && adminOk && !raw.startsWith('/') && hasPendingDecision(sessionKey)) {
            const resolved = tryResolvePendingDecision({
                sessionKey,
                answerText: raw,
                userId,
            });
            if (resolved) {
                void sendDirectIm(sessionKey, `👌 已收到决定 [${resolved.decisionId}]，任务 [${resolved.taskId}] 继续执行~`);
                return { handled: true };
            }
        }
        return { handled: false };
    }
    return tryHandleIncomingMessage;
}
export { formatTaskPhaseLabel };
