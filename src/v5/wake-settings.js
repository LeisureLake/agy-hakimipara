import path from 'node:path';
import { isPrivateSessionKey } from '../platform-key.js';
export async function postSocialV2SessionHints({ readBody, canonicalSessionKey, sendJson, parseTriStateHintValue, ctx, normalizeSessionHintOverridesMap, resolveEffectiveSessionHints, }) {
    const body = await readBody();
    const canonical = canonicalSessionKey(body?.key);
    if (!canonical) {
        sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400);
        return true;
    }
    const pParsed = parseTriStateHintValue(body?.participationHintEnabled);
    const rParsed = parseTriStateHintValue(body?.proactiveHintEnabled);
    if (pParsed.invalid || rParsed.invalid) {
        sendJson({ ok: false, error: '开关值仅支持 true / false / null / "inherit"' }, 400);
        return true;
    }
    const configFile = path.join(ctx.ROOT, 'config.json');
    const file = ctx.readConfigObject(configFile);
    const fileV2 = file.socialV2 && typeof file.socialV2 === 'object' && !Array.isArray(file.socialV2) ? file.socialV2 : {};
    const currentWake = fileV2.wake && typeof fileV2.wake === 'object' && !Array.isArray(fileV2.wake)
        ? fileV2.wake
        : ctx.cfg.socialV2?.wake && typeof ctx.cfg.socialV2.wake === 'object'
            ? ctx.cfg.socialV2.wake
            : {};
    const baseOverrides = normalizeSessionHintOverridesMap(currentWake.sessionHintOverrides ?? ctx.cfg.socialV2?.wake?.sessionHintOverrides);
    const nextEntry = { ...(baseOverrides[canonical] ?? {}) };
    if (pParsed.provided) {
        if (pParsed.value === null)
            delete nextEntry.participationHintEnabled;
        else
            nextEntry.participationHintEnabled = pParsed.value;
    }
    if (rParsed.provided) {
        if (rParsed.value === null)
            delete nextEntry.proactiveHintEnabled;
        else
            nextEntry.proactiveHintEnabled = rParsed.value;
    }
    if (Object.keys(nextEntry).length)
        baseOverrides[canonical] = nextEntry;
    else
        delete baseOverrides[canonical];
    const nextWake = { ...currentWake, sessionHintOverrides: baseOverrides };
    file.socialV2 = { ...fileV2, wake: nextWake };
    ctx.atomicWriteJson(configFile, file);
    if (!ctx.cfg.socialV2 || typeof ctx.cfg.socialV2 !== 'object')
        ctx.cfg.socialV2 = {};
    ctx.cfg.socialV2.wake = { ...(ctx.cfg.socialV2.wake ?? {}), sessionHintOverrides: baseOverrides };
    const resolved = resolveEffectiveSessionHints(canonical);
    ctx.log(`控制台：已更新会话提示开关 ${canonical}（参与度=${resolved.participationHintEnabled ? '开' : '关'}，积极性=${resolved.proactiveHintEnabled ? '开' : '关'}）`);
    sendJson({
        ok: true,
        key: canonical,
        effective: {
            participationHintEnabled: resolved.participationHintEnabled,
            proactiveHintEnabled: resolved.proactiveHintEnabled,
        },
        override: resolved.override,
        global: resolved.global,
        overrides: baseOverrides,
    });
    return true;
}
export async function postSocialV2SessionWake({ readBody, canonicalSessionKey, sendJson, VALID_SESSION_WAKE_PRESETS, ctx, normalizeSessionWakeOverridesMap, }) {
    const body = await readBody();
    const canonical = canonicalSessionKey(body?.key);
    if (!canonical) {
        sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400);
        return true;
    }
    const rawPreset = body?.preset;
    const nextPreset = rawPreset === null || rawPreset === undefined || rawPreset === '' || rawPreset === 'inherit'
        ? ''
        : String(rawPreset).trim();
    if (nextPreset && !VALID_SESSION_WAKE_PRESETS.has(nextPreset)) {
        sendJson({ ok: false, error: `无效的活跃度预设: ${nextPreset}` }, 400);
        return true;
    }
    const configFile = path.join(ctx.ROOT, 'config.json');
    const file = ctx.readConfigObject(configFile);
    const fileV2 = file.socialV2 && typeof file.socialV2 === 'object' && !Array.isArray(file.socialV2) ? file.socialV2 : {};
    const currentWake = fileV2.wake && typeof fileV2.wake === 'object' && !Array.isArray(fileV2.wake)
        ? fileV2.wake
        : ctx.cfg.socialV2?.wake && typeof ctx.cfg.socialV2.wake === 'object'
            ? ctx.cfg.socialV2.wake
            : {};
    const baseOverrides = normalizeSessionWakeOverridesMap(currentWake.sessionWakeOverrides ?? ctx.cfg.socialV2?.wake?.sessionWakeOverrides);
    const prevEntry = baseOverrides[canonical] && typeof baseOverrides[canonical] === 'object'
        ? { ...baseOverrides[canonical] }
        : {};
    delete prevEntry.probability;
    if (nextPreset)
        prevEntry.preset = nextPreset;
    else
        delete prevEntry.preset;
    if (Object.keys(prevEntry).length > 0)
        baseOverrides[canonical] = prevEntry;
    else
        delete baseOverrides[canonical];
    const nextWake = { ...currentWake, sessionWakeOverrides: baseOverrides };
    file.socialV2 = { ...fileV2, wake: nextWake };
    ctx.atomicWriteJson(configFile, file);
    if (!ctx.cfg.socialV2 || typeof ctx.cfg.socialV2 !== 'object')
        ctx.cfg.socialV2 = {};
    ctx.cfg.socialV2.wake = { ...(ctx.cfg.socialV2.wake ?? {}), sessionWakeOverrides: baseOverrides };
    ctx.applySessionWakeOverrideNowV2?.(canonical);
    ctx.log(`控制台：已更新会话 ${canonical} 活跃度预设 -> ${nextPreset || '跟随全局'}`);
    sendJson({
        ok: true,
        key: canonical,
        preset: nextPreset,
        overrides: baseOverrides,
    });
    return true;
}
export async function postSocialV2WakeConfig({ readBody, sendJson, req, ctx, canonicalSessionKey, normalizeSessionWakeOverridesMap, persistSessionWakeCustomTuning, }) {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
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
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('setWakeConfig')) {
        sendJson({ ok: false, error: '工具未启用：qq_set_wake_config' }, 403);
        return true;
    }
    const st = ctx.getSocialV2State(key);
    const throughSeq = ctx.requestedReadThroughSeqV2(st, body, !!req.headers['x-agent-token']);
    // Preserve the deployed behavior: with markRead disabled, update wake configuration only.
    const acknowledgeOnClose = throughSeq !== null && ctx.v2ToolEnabled('markRead');
    const patch = parseWakePatch({ ctx, req, sendJson, body, st, key });
    if (!patch)
        return true;
    const { input, next } = patch; // 私聊不适用“指定成员发言醒来”：清除以免误导/脏数据（私聊仍按原有逻辑每次消息都唤醒）。
    if (isPrivateSessionKey(key)) {
        next.triggers.speakerIds = [];
    }
    // 防止 AI 永眠：无限期潜水必须至少有一个可触发条件；
    // 若旧调用方传了 infinite: false 且未传触发条件，则自动保留 atMention 防止拒绝报错。
    {
        const tr = next.triggers ?? {};
        let hasTrigger = tr.atMention ||
            tr.nameMention ||
            tr.poke ||
            (Array.isArray(tr.keywords) && tr.keywords.length > 0) ||
            tr.question ||
            tr.anyMessage ||
            Number(tr.probability) > 0 ||
            (Array.isArray(tr.speakerIds) && tr.speakerIds.length > 0);
        if (!hasTrigger && input.infinite === false) {
            next.triggers.atMention = true;
            hasTrigger = true;
        }
        if (!hasTrigger) {
            sendJson({
                ok: false,
                error: '无限期潜水必须至少保留一个唤醒条件（@/名字/拍一拍/关键词/提问/anyMessage/概率>0），否则 AI 可能永眠',
            }, 400);
            return true;
        }
    }
    // 沉睡前强制观察窗口：除非对方明确结束、或已经安静/等待足够时间，否则不允许 AI 聊两句就设置潜水。
    if (ctx.isSleepingConfigV2(next) && ctx.preSleepWaitBlockedV2(st, key)) {
        const preSleepMs = Math.max(0, Number(ctx.cfg.socialV2?.wake?.preSleepWaitMs) || 300000);
        const lastIncoming = st.lastIncomingAt;
        const remaining = Math.max(0, preSleepMs - (lastIncoming ? Date.now() - lastIncoming : 0));
        const remainMin = Math.ceil(remaining / 60000);
        sendJson({
            ok: false,
            error: `还不能立刻设置潜水/下一次唤醒：还需等待约 ${remainMin} 分钟无新消息，或调用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成一次沉睡前观察。如果等待期间有人发新消息，请先查看返回的 newMessages；判断不需要你参与就可以直接设置并沉睡，若你参与了则需下次再等观察窗口。`,
            preSleepWaitMs: preSleepMs,
            preSleepWaitRemainingMs: remaining,
        }, 400);
        return true;
    }
    const activeWakeOverride = typeof ctx.resolveSessionWakeOverrideV2 === 'function'
        ? ctx.resolveSessionWakeOverrideV2(key)
        : (() => {
            const ck = canonicalSessionKey(key) || key;
            const ovMap = normalizeSessionWakeOverridesMap(ctx.cfg?.socialV2?.wake?.sessionWakeOverrides);
            return ovMap[ck] || null;
        })();
    if (req.headers['x-agent-token'] && activeWakeOverride) {
        const markedCount = acknowledgeOnClose ? ctx.acknowledgeMessagesV2(st, throughSeq) : 0;
        st.lastActionAt = Date.now();
        st.preSleepWaitSatisfiedAt = 0;
        st.preSleepWaitObservedAt = 0;
        st.preSleepWaitAccumMs = 0;
        ctx.saveSocialV2State();
        ctx.wakeConfigUpdatedKeys.add(key);
        ctx.wakeConfigMissCount.delete(key);
        sendJson({
            ok: true,
            key,
            lockedBySessionPreset: activeWakeOverride.preset,
            wakeConfig: st.wakeConfig,
            markedRead: markedCount,
            note: `当前群已由管理员锁定分群预设（${activeWakeOverride.preset}），已保留原触发条件并完成标已读收尾`,
        });
        return true;
    }
    return commitWakePatch({ ctx, req, sendJson, persistSessionWakeCustomTuning }, key, st, patch, acknowledgeOnClose ? throughSeq : null);
}
const WAKE_CONFIG_FIELDS = [
    'mode',
    'infinite',
    'sleepUntil',
    'sleepMs',
    'triggers',
    'batchWindowMs',
    'maxWakePerHour',
];
function parseWakePatch({ ctx, req, sendJson, body, st, key, }) {
    const input = body.config && typeof body.config === 'object' && !Array.isArray(body.config) ? body.config : {};
    const current = st.wakeConfig;
    const inputTriggers = input.triggers && typeof input.triggers === 'object' && !Array.isArray(input.triggers)
        ? input.triggers
        : {};
    const unknownFields = [
        ...Object.keys(input)
            .filter((name) => !WAKE_CONFIG_FIELDS.includes(name))
            .map((name) => `config.${name}`),
        ...Object.keys(inputTriggers)
            .filter((name) => !ctx.WAKE_TRIGGER_KEYS.includes(name))
            .map((name) => `triggers.${name}`),
    ];
    if (unknownFields.length) {
        sendJson({ ok: false, error: `未知唤醒配置字段：${unknownFields.join('、')}` }, 400);
        return null;
    }
    if (input.mode !== undefined && !['diving', 'active'].includes(input.mode)) {
        sendJson({ ok: false, error: 'mode 必须是 diving（潜水）或 active（活跃）' }, 400);
        return null;
    }
    if (input.triggers !== undefined &&
        (!input.triggers || typeof input.triggers !== 'object' || Array.isArray(input.triggers))) {
        sendJson({ ok: false, error: 'triggers 必须是对象' }, 400);
        return null;
    }
    if (inputTriggers.keywords !== undefined &&
        typeof inputTriggers.keywords !== 'string' &&
        !Array.isArray(inputTriggers.keywords)) {
        sendJson({ ok: false, error: 'keywords 必须是字符串或关键词数组，未修改原配置' }, 400);
        return null;
    }
    const normalizeTriggerBool = (name, fallback) => {
        if (name in inputTriggers)
            return inputTriggers[name] === true;
        return fallback;
    };
    const rawKeywords = inputTriggers.keywords;
    const nextKeywords = rawKeywords !== undefined
        ? (typeof rawKeywords === 'string' ? rawKeywords.split(/[,，、\s]+/) : rawKeywords)
            .map((k) => String(k ?? '').trim())
            .filter(Boolean)
            .slice(0, 50)
            .map((k) => k.slice(0, 100))
        : Array.isArray(current.triggers.keywords)
            ? current.triggers.keywords.slice(0, 50).map((k) => String(k).slice(0, 100))
            : [];
    const next = {
        ...current,
        mode: input.mode === 'active' ? 'active' : input.mode === 'diving' ? 'diving' : current.mode,
        infinite: typeof input.infinite === 'boolean' ? input.infinite : current.infinite,
        sleepUntil: current.sleepUntil,
        triggers: {
            // 只带已知字段（见 WAKE_TRIGGER_KEYS 的说明）；未知键一律丢弃。
            ...ctx.pickWakeTriggersV2(inputTriggers, current.triggers),
            atMention: normalizeTriggerBool('atMention', current.triggers.atMention === true),
            nameMention: normalizeTriggerBool('nameMention', current.triggers.nameMention === true),
            question: normalizeTriggerBool('question', current.triggers.question === true),
            anyMessage: normalizeTriggerBool('anyMessage', current.triggers.anyMessage === true),
            poke: normalizeTriggerBool('poke', current.triggers.poke === true),
            keywords: nextKeywords,
        },
        // 全局 wake.batchWindowMs 是唯一权威值：AI 不显式传该字段时跟随全局，
        // 不再沿用会话里的旧值（否则旧值会被永久钉死，改全局配置也不生效）。
        batchWindowMs: Number.isFinite(Number(input.batchWindowMs)) && Number(input.batchWindowMs) >= 1000
            ? Math.min(3600000, Math.round(Number(input.batchWindowMs)))
            : Number(ctx.cfg.socialV2?.wake?.batchWindowMs) >= 1000
                ? Math.min(3600000, Math.round(Number(ctx.cfg.socialV2?.wake?.batchWindowMs)))
                : current.batchWindowMs,
    };
    // 从 active 切回 diving 时，若 AI 没显式保留 anyMessage，则清除，避免“潜水=每条都唤醒”的语义矛盾。
    const applyDivingSettings = () => {
        if (next.mode === 'diving' && !('anyMessage' in inputTriggers)) {
            next.triggers.anyMessage = false;
        }
        if (next.mode === 'active') {
            next.infinite = true;
            next.sleepUntil = null;
            next.triggers.anyMessage = true;
        }
        // 单群独立每小时常规唤醒上限（仅控制台管理员请求可写；0 表示跟随全局，AI 调用无权自行抬高或取消单群限频）
        if (!req.headers['x-agent-token'] && 'maxWakePerHour' in input) {
            const rawH = input.maxWakePerHour;
            if (rawH === null || rawH === '' || Number(rawH) <= 0) {
                next.maxWakePerHour = 0;
            }
            else if (Number.isFinite(Number(rawH))) {
                next.maxWakePerHour = Math.min(200, Math.max(1, Math.round(Number(rawH))));
            }
        }
        else if (Number(current.maxWakePerHour) > 0) {
            next.maxWakePerHour = Math.min(200, Math.round(Number(current.maxWakePerHour)));
        }
        else {
            const persistedMaxHour = Number(ctx.resolveSessionWakeCustomV2?.(key)?.maxWakePerHour) || 0;
            if (persistedMaxHour > 0) {
                next.maxWakePerHour = Math.min(200, Math.round(persistedMaxHour));
            }
        }
        // 控制台档位锁定：禁止智能体在群聊里自己切回 active / anyMessage=true 或擅自调高随机概率导致 100% 参团刷屏。
        if (req.headers['x-agent-token'] &&
            ctx.cfg.socialV2?.wake?.lockAgentWakeOverride !== false &&
            !isPrivateSessionKey(key)) {
            if (next.mode === 'active')
                next.mode = 'diving';
            next.triggers.anyMessage = false;
            const recProb = Math.min(1, Math.max(0, Number(ctx.cfg.socialV2?.wake?.recommendedProbability ?? 0.05) || 0));
            const curProb = Math.min(1, Math.max(0, Number(current.triggers?.probability) || 0));
            const capProb = current.confirmedBy === 'set_wake_config_admin' ? curProb : Math.max(curProb, recProb);
            if (Number(next.triggers.probability) > capProb)
                next.triggers.probability = capProb;
        }
        // 已移除有限定时潜水闹钟：无论调用方是否传 infinite: false / sleepMs / sleepUntil，
        // 一律收敛为无限潜水 + 条件触发，彻底杜绝无人说话时每 5 分钟定时空转烧额度。
        next.infinite = true;
        next.sleepUntil = null;
        // 归一化概率
        if (next.triggers.probability !== undefined) {
            next.triggers.probability = Math.min(1, Math.max(0, Number(next.triggers.probability) || 0));
        }
        // 归一化拍一拍触发（只接受布尔，防脏字符串被当成 true）
        if (input.triggers && typeof input.triggers === 'object' && 'poke' in input.triggers) {
            next.triggers.poke = input.triggers.poke === true;
        }
        // 归一化“指定成员”触发：只保留正整数 QQ 号，去重，限制数量；
        // null/undefined/非法值统一清空，避免“null”被当成有效唤醒条件绕过防永眠。
        next.triggers.speakerIds = ctx.normalizeSpeakerIdsV2(next.triggers.speakerIds);
        return { input, inputTriggers, next };
    };
    return applyDivingSettings();
}
function commitWakePatch({ ctx, req, sendJson, persistSessionWakeCustomTuning, }, key, st, { input, next, inputTriggers }, throughSeq) {
    const markedCount = throughSeq !== null ? ctx.acknowledgeMessagesV2(st, throughSeq) : 0;
    if (!req.headers['x-agent-token']) {
        const customPatch = {};
        if ('maxWakePerHour' in input)
            customPatch.maxWakePerHour = next.maxWakePerHour || 0;
        if ('probability' in inputTriggers)
            customPatch.probability = next.triggers.probability;
        if (Object.keys(customPatch).length > 0)
            persistSessionWakeCustomTuning(key, customPatch);
    }
    st.wakeConfig = next;
    st.wakeConfig.lastWakeAt = st.wakeConfig.lastWakeAt || 0;
    st.wakeConfig.wakeCount = st.wakeConfig.wakeCount || 0;
    st.wakeConfig.noActionCount = 0;
    st.wakeConfig.confirmedAt = Date.now();
    st.wakeConfig.confirmedBy = req.headers['x-agent-token'] ? 'set_wake_config' : 'set_wake_config_admin';
    st.lastActionAt = Date.now();
    // 已成功设置下一次唤醒：本轮沉睡前观察标记作废，下次想再睡需重新走 5 分钟观察。
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    ctx.saveSocialV2State();
    ctx.wakeConfigUpdatedKeys.add(key);
    ctx.wakeConfigMissCount.delete(key);
    if (st.pendingWakeTimer) {
        clearTimeout(st.pendingWakeTimer);
        st.pendingWakeTimer = null;
    }
    st.pendingWakeFirstAt = 0;
    st.pendingWakeDeadlineAt = 0;
    st.pendingWakeImmediateDeadlineAt = 0;
    st.pendingWakeReason = null;
    st.pendingDirectSender = '';
    ctx.cancelReplyCheckV2(key); // AI 已主动设置新的唤醒配置，取消回复检查
    ctx.setupSleepTimerV2(key);
    ctx.log(`[reserved2] 更新唤醒配置 ${key}: mode=${next.mode} infinite=${next.infinite} sleepUntil=${next.sleepUntil ?? 'null'}`);
    sendJson({
        ok: true,
        key,
        markedCount,
        unreadCount: st.unread.length,
        readThroughSeq: ctx.readThroughSeqV2(st),
        wakeConfig: next,
        wakeSafety: ctx.computeWakeSafetyV2(next),
    });
    return true;
}
export async function postSocialV2WakeQuotaReset({ readBody, ctx, sendJson, }) {
    const body = await readBody();
    const key = String(body?.key ?? '').trim();
    let st = ctx.socialV2.conversations.get(key);
    if (!st && typeof ctx.canonicalV2Key === 'function') {
        const ck = String(ctx.canonicalV2Key(key) || '').trim();
        if (ck)
            st = ctx.socialV2.conversations.get(ck);
    }
    if (!st) {
        sendJson({ ok: true, key, alreadyZero: true });
        return true;
    }
    st.wakeTimes = [];
    if (st.rateLimitRetryTimer) {
        clearTimeout(st.rateLimitRetryTimer);
        st.rateLimitRetryTimer = null;
    }
    ctx.saveSocialV2State();
    ctx.log(`[reserved2] 控制台已清零 ${key} 本小时唤醒频率计数`);
    sendJson({ ok: true, key });
    return true;
}
