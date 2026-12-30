import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { getBeijingParts } from '../agy-daily-schedule.js';
import { normalizeCompanionConfig } from '../companion-state.js';
import { STYLE_STATUS, normalizeGroupStyleConfig } from '../group-style.js';
export async function postSocialState({ readBody, sendJson, ctx, log, }) {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    const phase = body.phase;
    if (phase === 'active') {
        ctx.enterActive(key);
        log(`控制台：手动将 ${key} 设为活跃`);
        sendJson({ ok: true, key, phase: 'active' });
    }
    else if (phase === 'idle') {
        ctx.leaveActive(key);
        log(`控制台：手动将 ${key} 设为观望`);
        sendJson({ ok: true, key, phase: 'idle' });
    }
    else {
        sendJson({ ok: false, error: 'phase 必须是 active 或 idle' }, 400);
    }
    return true;
}
export async function getSocial({ ctx, sendJson, cfg, }) {
    const stats = {};
    for (const [k, e] of ctx.social.pendingSummaries.entries())
        stats[k] = e.items.length;
    const states = {};
    const keys = new Set([...ctx.social.states.keys(), ...ctx.social.recentMessages.keys()]);
    for (const k of keys) {
        const st = ctx.social.states.get(k);
        states[k] = { phase: st?.phase ?? 'idle' };
    }
    sendJson({ config: cfg.social, pendingSummaries: stats, states });
    return true;
}
export async function postSocial({ readBody, ROOT, readConfigObject, atomicWriteJson, cfg, log, sendJson, }) {
    const body = await readBody();
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    const prevSocial = file.social && typeof file.social === 'object' && !Array.isArray(file.social) ? file.social : {};
    const numKeys = [
        'activeCheckMinMs',
        'activeCheckMaxMs',
        'activeReplyDelayMinMs',
        'activeReplyDelayMaxMs',
        'activeDurationMinMs',
        'activeDurationMaxMs',
        'idleWindowMs',
        'idleRetryWaitMs',
        'proactiveIdleThresholdMs',
        'proactiveCheckMinMs',
        'proactiveCheckMaxMs',
        'maxReplyChars',
        'burstIntervalMinMs',
        'burstIntervalMaxMs',
        'longGapMinMs',
        'longGapMaxMs',
    ];
    const probKeys = [
        'triggerProbability',
        'idleRetryProbability',
        'proactiveProbability',
        'skipProbability',
        'surrenderProbability',
        'longGapProbability',
    ];
    const boolKeys = ['enabled', 'activeDurationEnabled', 'proactiveEnabled', 'burstEnabled'];
    const allowedKeys = new Set([...numKeys, ...probKeys, ...boolKeys, 'contextWindow', 'mustReplyKeywords']);
    const merged = {};
    for (const [k, v] of Object.entries(prevSocial)) {
        if (allowedKeys.has(k))
            merged[k] = v;
    }
    if (body && typeof body === 'object' && !Array.isArray(body)) {
        for (const k of numKeys) {
            if (body[k] !== undefined) {
                const n = Number(body[k]);
                if (Number.isFinite(n) && n >= 0)
                    merged[k] = n;
            }
            else if (merged[k] !== undefined) {
                const n = Number(merged[k]);
                if (Number.isFinite(n) && n >= 0)
                    merged[k] = n;
                else
                    delete merged[k];
            }
        }
        for (const k of probKeys) {
            const srcVal = body[k] !== undefined ? body[k] : merged[k];
            if (srcVal !== undefined) {
                const n = Number(srcVal);
                if (Number.isFinite(n))
                    merged[k] = Math.min(1, Math.max(0, n));
                else if (prevSocial[k] !== undefined && Number.isFinite(Number(prevSocial[k]))) {
                    merged[k] = Math.min(1, Math.max(0, Number(prevSocial[k])));
                }
                else {
                    delete merged[k];
                }
            }
        }
        const rawWin = body.contextWindow !== undefined ? body.contextWindow : merged.contextWindow;
        if (rawWin !== undefined) {
            const n = Number(rawWin);
            if (Number.isFinite(n)) {
                merged.contextWindow = Math.min(100, Math.max(1, Math.round(n)));
            }
            else if (prevSocial.contextWindow !== undefined && Number.isFinite(Number(prevSocial.contextWindow))) {
                merged.contextWindow = Math.min(100, Math.max(1, Math.round(Number(prevSocial.contextWindow))));
            }
            else {
                delete merged.contextWindow;
            }
        }
        for (const k of boolKeys) {
            if (body[k] !== undefined)
                merged[k] = Boolean(body[k]);
            else if (merged[k] !== undefined)
                merged[k] = Boolean(merged[k]);
        }
        if (Array.isArray(body.mustReplyKeywords)) {
            merged.mustReplyKeywords = body.mustReplyKeywords.map(String);
        }
    }
    for (const [minK, maxK] of [
        ['activeCheckMinMs', 'activeCheckMaxMs'],
        ['activeReplyDelayMinMs', 'activeReplyDelayMaxMs'],
        ['activeDurationMinMs', 'activeDurationMaxMs'],
        ['proactiveCheckMinMs', 'proactiveCheckMaxMs'],
        ['burstIntervalMinMs', 'burstIntervalMaxMs'],
        ['longGapMinMs', 'longGapMaxMs'],
    ]) {
        if (merged[minK] !== undefined && merged[maxK] !== undefined && Number(merged[minK]) > Number(merged[maxK])) {
            [merged[minK], merged[maxK]] = [merged[maxK], merged[minK]];
        }
    }
    file.social = merged;
    atomicWriteJson(configFile, file);
    cfg.social = { ...cfg.social, ...merged };
    log('控制台：社交配置已更新');
    sendJson({ ok: true, config: cfg.social });
    return true;
}
export async function postWorkspaceReset({ ctx, unwrap, withTimeout, api, DSH_CONTROL_TIMEOUT_MS, STATE_DIR, log, sendJson, }) {
    ctx.sessionEpoch += 1;
    let archivedCount = 0;
    let stoppedCount = 0;
    try {
        const list = unwrap(await withTimeout(api.sessions.list({}), DSH_CONTROL_TIMEOUT_MS, 'sessions.list'), 'session.list');
        const stateDir = path.resolve(STATE_DIR);
        const statePrefix = path.normalize(stateDir + path.sep);
        const normPath = (p) => path.normalize(String(p ?? '').replace(/\//g, path.sep));
        const isUnderState = (cwd) => process.platform === 'win32'
            ? cwd.toLowerCase().startsWith(statePrefix.toLowerCase())
            : cwd.startsWith(statePrefix);
        for (const item of list.items ?? []) {
            if (item.origin === 'subagent' || item.parentSessionId)
                continue;
            const cwd = normPath(item.cwd);
            if (isUnderState(cwd)) {
                try {
                    await withTimeout(api.stopSessionWork(item.sessionId), DSH_CONTROL_TIMEOUT_MS, 'stopSessionWork');
                    stoppedCount += 1;
                }
                catch (failure) {
                    const error = failure;
                    log(`⚠️ 停止旧会话失败 ${item.sessionId}：${error?.message ?? error}；请在 DSH 检查旧任务`);
                }
                try {
                    await withTimeout(api.workspace.archiveSession({ sessionId: item.sessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession');
                    archivedCount += 1;
                }
                catch (cause) {
                    fallbackChannel.publish('routes.console-admin:fallback:handleConsoleAdminRoutes.withTimeout', cause);
                }
            }
        }
    }
    catch (cause) {
        fallbackChannel.publish('routes.console-admin:cleanup:handleConsoleAdminRoutes.stopSessionWork', cause);
    }
    for (const entry of ctx.pending.values()) {
        clearTimeout(entry.timer);
        ctx.cancelPendingEntry(entry).catch((cause) => fallbackChannel.publish('v5.workspace-settings:notify:postWorkspaceReset.cancelPendingEntry', cause));
    }
    ctx.pending.clear();
    ctx.queued.clear();
    ctx.queuedHintAt.clear();
    ctx.sessionPromises.clear();
    ctx.drainAllPromptQueues('工作区已清空');
    ctx.social.states.clear();
    ctx.social.recentMessages.clear();
    ctx.messageMediaStore.clear();
    ctx.seenForwardIds.clear();
    ctx.social.pendingSummaries.clear();
    ctx.social.silentContext.clear();
    ctx.social.silentTurns.clear();
    ctx.social.exitingSessions.clear();
    ctx.slangWindows.clear();
    ctx.slangExtractionCooldowns.clear();
    ctx.slangSubmitTimes.clear();
    ctx.cancelAllSocialTimers();
    ctx.clearAllSocialV2Timers();
    ctx.socialV2.conversations.clear();
    ctx.CONVERSATION_TOKENS.clear();
    ctx.KNOWN_AGENT_TOKENS.clear();
    ctx.saveSocialV2State();
    ctx.state.sessions = {};
    ctx.state.sessionPolicies = {};
    ctx.reverse.clear();
    ctx.collectors.clear();
    ctx.sendToolSucceededSessions.clear();
    ctx.pendingSendToolCalls.clear();
    ctx.v2TurnStartAt.clear();
    ctx.toolCallNames.clear();
    ctx.saveState();
    try {
        await fs.promises.writeFile(ctx.ACTIVITY_LOG, '');
    }
    catch {
        const error = '已清空会话映射，但活动日志清空失败，请检查文件权限';
        log(error);
        sendJson({ ok: false, partial: true, archivedCount, stoppedCount, error }, 500);
        return true;
    }
    log(`控制台：已清空 QQ 聊天工作区（停止 ${stoppedCount} 个、归档 ${archivedCount} 个会话，映射与活动日志已清空）`);
    sendJson({ ok: true, archivedCount, stoppedCount });
    return true;
}
export async function postCompanionConfig({ readBody, cfg, ROOT, readConfigObject, atomicWriteJson, log, ctx, sendJson, }) {
    const body = await readBody();
    const incoming = body && typeof body.config === 'object' && body.config ? body.config : body;
    const nextComp = normalizeCompanionConfig({ ...cfg.companion, ...incoming });
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    file.companion = nextComp;
    atomicWriteJson(configFile, file);
    cfg.companion = nextComp;
    log?.(`控制台：已保存心情与日程配置 (mood=${nextComp.moodEnabled}, schedule=${nextComp.scheduleEnabled}, inject=${nextComp.injectPrompt}, halfLife=${nextComp.moodHalfLifeHours}h)`);
    const snap = ctx.companionState?.getSnapshot?.() || { config: nextComp };
    sendJson({ ok: true, ...snap });
    return true;
}
export async function postCompanionMood({ ctx, sendJson, readBody, }) {
    const cs = ctx.companionState;
    if (!cs) {
        sendJson({ ok: false, error: '心情与日程引擎尚未初始化' }, 503);
        return true;
    }
    const body = await readBody();
    const preset = String(body?.preset || '')
        .trim()
        .toLowerCase();
    let snap;
    if (preset === 'happy') {
        snap = cs.setMood({ valence: 62, arousal: 72, reason: '管理员调节：兴高采烈' });
    }
    else if (preset === 'calm') {
        snap = cs.setMood({ valence: 12, arousal: 48, reason: '管理员调节：平静自然' });
    }
    else if (preset === 'sleepy') {
        snap = cs.setMood({ valence: 8, arousal: 20, reason: '管理员调节：犯困打盹' });
    }
    else if (preset === 'annoyed') {
        snap = cs.setMood({ valence: -35, arousal: 66, reason: '管理员调节：有点烦躁' });
    }
    else {
        snap = cs.setMood({
            valence: body?.valence,
            arousal: body?.arousal,
            reason: String(body?.reason || '管理员手动调节').slice(0, 80),
        });
    }
    sendJson({ ok: true, ...snap });
    return true;
}
export async function postCompanionScheduleRegenerate({ ctx, sendJson, log, }) {
    const cs = ctx.companionState;
    if (!cs) {
        sendJson({ ok: false, error: '心情与日程引擎尚未初始化' }, 503);
        return true;
    }
    const snap = cs.regenerateSchedule();
    log?.(`控制台：已重新生成今日生活日程 (${snap.schedule?.dateStr || ''})`);
    sendJson({ ok: true, ...snap });
    return true;
}
export async function handleAgySchedule({ req, sendJson, ctx, url, readBody, log, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const sch = ctx.agyDailySchedule;
    const cancelled = () => req.aborted || !!req.socket?.destroyed;
    if (!sch) {
        sendJson({ ok: false, error: 'AGY 每日日程引擎尚未初始化' }, 503);
        return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/agy-schedule/status') {
        const nowSlot = sch.getCurrentSlot();
        const tmrDate = getBeijingParts(Date.now(), 1).dateStr;
        const tomorrow = sch.getDay(tmrDate);
        const cfgObj = sch.getConfig();
        sendJson({
            ok: true,
            config: cfgObj,
            today: nowSlot.day,
            tomorrow,
            currentSlot: nowSlot.current,
            timeStr: nowSlot.timeStr,
            recentDays: sch
                .listRecentDays(7)
                .map((d) => ({ date: d.date, weekday: d.weekday, dayTypeName: d.dayTypeName })),
        });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/agy-schedule/config') {
        const body = await readBody();
        const incoming = typeof body?.config === 'object' && body.config ? body.config : body;
        let next;
        try {
            next = await sch.updateConfig.async(incoming || {}, cancelled);
        }
        catch (cause) {
            fallbackChannel.publish('workspace-settings:schedule-update-failed', cause);
            sendJson({ ok: false, error: '日程配置未保存，请检查原文件和写入权限后重试。' }, 409, { safeError: true });
            return true;
        }
        log?.(`控制台：已更新 AGY 每日日程配置 (enabled=${next.enabled}, linkImageStudio=${next.linkImageStudio}, generateHour=${next.generateHour})`);
        sendJson({ ok: true, config: next });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/agy-schedule/generate') {
        try {
            const body = await readBody();
            const dayArg = String(body?.day || 'today')
                .trim()
                .toLowerCase();
            const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(dayArg)
                ? dayArg
                : getBeijingParts(Date.now(), dayArg === 'tomorrow' ? 1 : 0).dateStr;
            const generated = await sch.generateDay({
                dateStr,
                specialRequest: String(body?.specialRequest || '').trim(),
                dayTypeId: String(body?.dayTypeId || '').trim(),
                force: true,
            }, cancelled);
            sendJson({ ok: true, date: dateStr, day: generated });
        }
        catch (caught) {
            const err = caught;
            sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/agy-schedule/save-day') {
        try {
            const body = await readBody();
            const saved = await sch.saveDay.async(body?.date, body || {}, undefined, cancelled);
            log?.(`控制台：已保存 ${saved.date} 手动编辑日程`);
            sendJson({ ok: true, day: saved });
        }
        catch (caught) {
            const err = caught;
            sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
        }
        return true;
    }
    sendJson({ ok: false, error: '未知的日程管理接口' }, 404);
    return true;
}
export async function getGroupStyles({ ctx, sendJson, url, cfg, }) {
    const gm = ctx.groupStyleManager;
    if (!gm) {
        sendJson({ ok: false, error: '群风格学习引擎尚未初始化' }, 503);
        return true;
    }
    const scope = String(url.searchParams.get('scope') ?? '').trim();
    const status = String(url.searchParams.get('status') ?? '').trim();
    const candidates = typeof ctx.getBiliShareCandidates === 'function'
        ? ctx.getBiliShareCandidates().filter((c) => c.kind === 'group')
        : (Array.isArray(cfg.allow?.groups) ? cfg.allow.groups : []).map((g) => ({
            key: `group:${g}`,
            kind: 'group',
            id: String(g),
            displayName: String(g),
            label: `QQ群 · group:${g}`,
        }));
    sendJson({
        ok: true,
        config: normalizeGroupStyleConfig(cfg.groupStyle),
        stats: gm.getStats(),
        items: gm.list({ scope, status }),
        groups: candidates,
    });
    return true;
}
export async function postGroupStylesConfig({ readBody, cfg, ROOT, readConfigObject, atomicWriteJson, log, sendJson, ctx, }) {
    const body = await readBody();
    const incoming = body && typeof body.config === 'object' && body.config ? body.config : body;
    const nextGs = normalizeGroupStyleConfig({ ...cfg.groupStyle, ...incoming });
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    file.groupStyle = nextGs;
    atomicWriteJson(configFile, file);
    cfg.groupStyle = nextGs;
    log?.(`控制台：已保存按群风格学习配置 (enabled=${nextGs.enabled})`);
    sendJson({ ok: true, config: nextGs, stats: ctx.groupStyleManager?.getStats?.() });
    return true;
}
export async function postGroupStylesLearn({ ctx, sendJson, readBody, }) {
    const gm = ctx.groupStyleManager;
    if (!gm) {
        sendJson({ ok: false, error: '群风格学习引擎尚未初始化' }, 503);
        return true;
    }
    const body = await readBody();
    const scope = String(body?.scope || '').trim();
    const messages = typeof ctx.getGroupRecentMessagesForStyle === 'function' ? ctx.getGroupRecentMessagesForStyle(scope) : [];
    const roleName = typeof ctx.getRoleName === 'function' ? ctx.getRoleName(scope) : '哈基米';
    const res = await gm.learnFromMessages({
        scope,
        messages,
        chatJsonFn: ctx.learnStyleChatJsonFn,
        roleName,
    });
    sendJson({
        ...res,
        stats: gm.getStats(),
        items: gm.list({ scope }),
    }, res.ok ? 200 : 400);
    return true;
}
export async function postGroupStylesAdd({ ctx, sendJson, readBody, }) {
    const gm = ctx.groupStyleManager;
    if (!gm) {
        sendJson({ ok: false, error: '群风格学习引擎尚未初始化' }, 503);
        return true;
    }
    const body = await readBody();
    const res = gm.addManual({
        scope: body?.scope,
        situation: body?.situation,
        expression: body?.expression,
        sample: body?.sample,
        autoApprove: body?.autoApprove === true,
    });
    sendJson({ ...res, stats: gm.getStats() }, res.ok ? 200 : 400);
    return true;
}
export async function postGroupStylesReview({ ctx, sendJson, readBody, }) {
    const gm = ctx.groupStyleManager;
    if (!gm) {
        sendJson({ ok: false, error: '群风格学习引擎尚未初始化' }, 503);
        return true;
    }
    const body = await readBody();
    const id = String(body?.id || '').trim();
    const action = String(body?.action || '')
        .trim()
        .toLowerCase();
    let res;
    if (action === 'approve')
        res = gm.setStatus(id, STYLE_STATUS.APPROVED);
    else if (action === 'reject')
        res = gm.setStatus(id, STYLE_STATUS.REJECTED);
    else if (action === 'pending')
        res = gm.setStatus(id, STYLE_STATUS.PENDING);
    else if (action === 'delete')
        res = gm.remove(id);
    else
        res = { ok: false, error: `未知审核动作: ${action}` };
    sendJson({ ...res, stats: gm.getStats() }, res.ok ? 200 : 400);
    return true;
}
