import { imageArchive, mediaSettings, stickerQuality } from '../generated-image-archive.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { normalizeOwnerSendLimits } from '../send-limits.js';
import { imageLimitDefaults, validImageLimit } from '../image-send-limits.js';
import { createSocialV2RouteHelpers, isPlainObj, isValidSocialV2ActivePreset, resolveMatchingSocialPreset, } from './session-presets.js';
import path from 'node:path';
import { normalizeAffectionConfig } from '../affection-system.js';
import { syncLiveFfmpegPathFromDisk } from '../voice-core.js';
import { normalizeTrpgConfig } from '../trpg-dice.js';
import { normalizeTabletopConfig } from '../tabletop-games.js';
import { normalizeFactCheckConfig } from '../fact-check.js';
import { normalizeMaxConcurrentTurns } from '../agy-client.js';
import { normalizeGroupWelcomeConfig, normalizeLongForwardConfig, normalizeRepeatChainConfig, normalizeSmartChimeConfig, } from '../group-enhancements.js';
import { maskTtsConfig, normalizeTtsConfig } from '../v5/tts-core.js';
import { normalizeDisabledPacks, normalizeStickerSendProbability } from '../sticker-lib.js';
import { DEFAULT_KAOMOJI_CONFIG, normalizeKaomojiConfig } from '../kaomoji-lib.js';
import { DEFAULT_QQ_FACE_CONFIG, normalizeQqFaceConfig } from '../qq-faces.js';
import { DEFAULT_LONG_MESSAGE_FOLD_CONFIG, normalizeLongMessageFoldConfig } from '../qq-model-view.js';
import { DEFAULT_OWNER_PROACTIVE_SCHEDULE, normalizeOwnerProactiveSchedule } from '../owner-proactive.js';
import { normalizeFriendProactiveConfigs } from '../friend-proactive.js';
import { DEFAULT_MUSIC_CONFIG, normalizeMusicConfig } from '../music-client.js';
import { normalizeIdentityLinks } from '../identity-links.js';
import { normalizeLinkedGroupsConfigList } from '../memory/linked-groups.js';
function hourlyWakeUsage(ctx) {
    const nowMs = Date.now();
    let usedMax = 0;
    let usedTotal = 0;
    let activeSessions = 0;
    const convs = ctx.socialV2?.conversations;
    if (convs && typeof convs.values === 'function') {
        for (const st of convs.values()) {
            if (!st || !Array.isArray(st.wakeTimes))
                continue;
            const cnt = st.wakeTimes.filter((t) => nowMs - Number(t) < 3_600_000).length;
            if (cnt > 0) {
                activeSessions += 1;
                usedTotal += cnt;
                if (cnt > usedMax)
                    usedMax = cnt;
            }
        }
    }
    return {
        usedMax,
        usedTotal,
        activeSessions,
        limit: Number(ctx.cfg.socialV2?.wake?.maxWakePerHour) || 0,
    };
}
async function archiveAdmin(ctx, req, url, sendJson) {
    const status = req.method === 'GET' && url.pathname === '/api/socialV2/generated-image-archive/status';
    const prune = req.method === 'POST' && url.pathname === '/api/socialV2/generated-image-archive/prune';
    if (status || prune) {
        const archive = imageArchive(ctx.cfg);
        if (req.headers['x-agent-token'] !== undefined || req.headers['x-agent-call'] !== undefined)
            sendJson({ ok: false, error: '仅限控制台管理员' }, 403);
        else if (!archive)
            sendJson({ ok: false, error: '归档未启动' }, 503);
        else
            try {
                const result = await (prune ? archive.prune() : archive.scan());
                sendJson({ ok: true, ...(prune ? result : result.stats) });
            }
            catch {
                sendJson({ ok: false, error: '归档访问失败' }, 500);
            }
        return true;
    }
    return false;
}
export async function handleSocialSettings(ctx, req, url, { readBody, sendJson }) {
    if (await archiveAdmin(ctx, req, url, sendJson))
        return true;
    const helpers = createSocialV2RouteHelpers(ctx);
    const { resolveNormalizedCustomPresets, mergeBaseSocialV2 } = helpers;
    if (req.method === 'GET' && url.pathname === '/api/socialV2/config') {
        syncLiveFfmpegPathFromDisk(ctx.cfg, ctx.ROOT);
        const maxConcurrentTurns = normalizeMaxConcurrentTurns(ctx.cfg.agy?.maxConcurrentTurns, 2);
        const wakeHourly = hourlyWakeUsage(ctx);
        const slang = {
            enabled: ctx.cfg.slang?.enabled === true,
            autoExtract: ctx.cfg.slang?.autoExtract === true,
            autoResearch: ctx.cfg.slang?.autoResearch === true,
        };
        const maskV2 = (v2) => {
            if (!isPlainObj(v2))
                return v2;
            if (!isPlainObj(v2.voice) || !isPlainObj(v2.voice.tts))
                return v2;
            return {
                ...v2,
                voice: {
                    ...v2.voice,
                    tts: maskTtsConfig(v2.voice.tts),
                },
            };
        };
        const outConfig = maskV2({
            ...(ctx.cfg.socialV2 ?? {}),
            customPresets: resolveNormalizedCustomPresets(ctx.cfg.socialV2),
        });
        sendJson({ ok: true, config: outConfig, maxConcurrentTurns, slang, wakeHourly });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/config') {
        const body = await readBody();
        const configFile = path.join(ctx.ROOT, 'config.json');
        const file = ctx.readConfigObject(configFile);
        // current 必须是「当前**生效**的 socialV2」，而不是文件里恰好写着的那一份。
        //
        // config.json 里没有 socialV2 段（或该段不是普通对象）时，旧写法 current={} 会让下面所有
        // `current.xxx ?? 默认` 的兜底全部落空，并把只剩本次提交字段的段落盘。最危险的一处是工具开关
        // 归一化：`typeof merged.tools[k] !== 'boolean'` 时写的是 `current.tools?.[k] !== false` ——
        // current 为空 → undefined !== false → true，于是**一次控制台保存就把默认关闭的
        // setStickerRemark / sendVoice 静默打开**（它们默认 false 是有意的：一个是风险操作，
        // 一个是需要先准备语音库的强表达）。cfg.socialV2 是「文件 + 默认值」深度合并后的运行时配置，
        // 用它兜底才和真正生效的设置一致（也就不会再出现"文件里没有 → 保存一次就变了"）。
        const fileV2 = isPlainObj(file.socialV2) ? file.socialV2 : undefined;
        const current = mergeBaseSocialV2(ctx.cfg.socialV2, fileV2);
        const merged = { ...current, ...body };
        delete merged.forceSyncSessions;
        delete merged.maxConcurrentTurns;
        const patch = { ctx, sendJson, body, current, merged, helpers };
        if (rejectInvalidToolsOrVoice(patch))
            return true;
        normalizeWakeSettings(patch);
        if (rejectInvalidDeliverySettings(patch))
            return true;
        normalizeExpressionSettings(patch);
        if (body.media !== undefined)
            merged.media = mediaSettings(current.media, body.media);
        normalizeChatSettings(patch);
        normalizePresetAndMemory(patch);
        return saveSocialPatch(patch, file, configFile);
    }
    return false;
}
function rejectInvalidToolsOrVoice({ body, current, merged, ctx, sendJson, helpers }) {
    const { SOCIAL_V2_SUB_OBJECTS } = helpers; // 子对象必须是非 null 对象；null/数组/基本类型会覆盖默认值导致工具开关被绕过，这里直接保留当前值。
    for (const sub of SOCIAL_V2_SUB_OBJECTS) {
        if (body[sub] !== undefined && !isPlainObj(body[sub])) {
            merged[sub] = current[sub] ?? {};
        }
    }
    if (isPlainObj(body.factCheck)) {
        merged.factCheck = normalizeFactCheckConfig(body.factCheck, current.factCheck);
    }
    if (isPlainObj(body.trpg)) {
        merged.trpg = normalizeTrpgConfig(body.trpg, current.trpg);
    }
    if (isPlainObj(body.tabletop)) {
        merged.tabletop = normalizeTabletopConfig(body.tabletop, current.tabletop);
    }
    if (isPlainObj(body.affection)) {
        merged.affection = normalizeAffectionConfig(body.affection, current.affection);
        ctx.sqliteMemory?.setAffectionConfig?.(merged.affection);
    }
    // 可执行文件位置只接受本机配置/环境变量，HTTP 配置接口不能更换运行的程序。
    if (isPlainObj(body.voice)) {
        if (Object.prototype.hasOwnProperty.call(body.voice, 'ffmpegPath')) {
            sendJson({ ok: false, error: 'ffmpegPath 只能在本机 config.json 或 FFMPEG_PATH 中配置' }, 400);
            return true;
        }
        const currentVoice = isPlainObj(current.voice) ? current.voice : {};
        const nextTts = isPlainObj(body.voice.tts)
            ? normalizeTtsConfig(body.voice.tts, currentVoice.tts ?? {})
            : currentVoice.tts;
        merged.voice = {
            ...currentVoice,
            ...body.voice,
            ffmpegPath: currentVoice.ffmpegPath ?? '',
            ...(nextTts !== undefined ? { tts: nextTts } : {}),
        };
    }
    if (merged.autoReplyCheckMs !== undefined) {
        const n = Number(merged.autoReplyCheckMs);
        merged.autoReplyCheckMs = Number.isFinite(n)
            ? Math.max(1000, Math.round(n))
            : (current.autoReplyCheckMs ?? 30000);
    }
    // tools：只接受布尔开关（setStickerRemark 与 sendVoice 默认必须为 false）
    const defaultOffTools = new Set(['setStickerRemark', 'sendVoice']);
    const toolFlags = [
        'getPrompt',
        'getUnread',
        'getRecent',
        'socialState',
        'sendGroup',
        'sendPrivate',
        'reply',
        'sendBurst',
        'sendMessage',
        'waitMessages',
        'feedback',
        'getMyRecent',
        'getMessageDetail',
        'getActiveMembers',
        'setWakeConfig',
        'markRead',
        'memory',
        'slangQuery',
        'slangSubmit',
        'getImages',
        'getForwardMsg',
        'sendPoke',
        'reactEmoji',
        'recallMessage',
        'listStickers',
        'getStickerImage',
        'sendSticker',
        'setStickerRemark',
        'stickerNote',
        'collectSticker',
        'getSelfImage',
        'sendSelfImage',
        'sendGeneratedImage',
        'sendWebImage',
        'sendExtractedVideo',
        'sendVoice',
        'trpgDice',
        'reminders',
        'music',
    ];
    if (isPlainObj(body.tools)) {
        merged.tools = { ...(current.tools ?? {}), ...body.tools };
        for (const k of toolFlags) {
            if (typeof merged.tools[k] !== 'boolean') {
                merged.tools[k] =
                    current.tools?.[k] !== undefined ? current.tools[k] !== false : !defaultOffTools.has(k);
            }
        }
    }
    return false;
}
function normalizeWakeSettings({ body, current, merged, ctx, helpers }) {
    const { normalizeSessionHintOverridesMap, normalizeSessionWakeOverridesMap } = helpers; // wake：数值与字符串数组归一化
    if (isPlainObj(body.wake)) {
        merged.wake = { ...(current.wake ?? {}), ...body.wake };
        for (const k of [
            'sleepMinMs',
            'sleepMaxMs',
            'recommendedSleepMinMs',
            'recommendedSleepMaxMs',
            'recommendedProbability',
            'batchWindowMs',
            'directBatchWindowMs',
            'messageMergeWaitMs',
            'privateMessageMergeWaitMs',
            'messageMergeMaxWaitMs',
            'maxWakePerMinute',
            'maxWakePerHour',
            'noActionLimit',
            'maxWakeConfigReminders',
            'preSleepWaitMs',
        ]) {
            if (merged.wake[k] !== undefined) {
                const n = Number(merged.wake[k]);
                merged.wake[k] = Number.isFinite(n) ? n : (current.wake?.[k] ?? 0);
                // 毫秒/次数类字段统一非负取整；概率字段单独 clamp。
                if (k !== 'recommendedProbability')
                    merged.wake[k] = Math.max(0, Math.round(Number(merged.wake[k])));
            }
        }
        if (merged.wake.messageMergeEnabled !== undefined)
            merged.wake.messageMergeEnabled = merged.wake.messageMergeEnabled !== false;
        if (merged.wake.messageMergeWaitMs !== undefined) {
            merged.wake.messageMergeWaitMs = Math.min(30000, Math.max(500, Number(merged.wake.messageMergeWaitMs) || 2000));
        }
        if (merged.wake.privateMessageMergeWaitMs !== undefined) {
            merged.wake.privateMessageMergeWaitMs = Math.min(30000, Math.max(200, Number(merged.wake.privateMessageMergeWaitMs) || 600));
        }
        if (merged.wake.messageMergeMaxWaitMs !== undefined) {
            const waitFloor = Math.max(1000, Number(merged.wake.messageMergeWaitMs ?? current.wake?.messageMergeWaitMs) || 2000);
            merged.wake.messageMergeMaxWaitMs = Math.min(60000, Math.max(waitFloor, Number(merged.wake.messageMergeMaxWaitMs) || 10000));
        }
        if (merged.wake.recommendedProbability !== undefined)
            merged.wake.recommendedProbability = Math.min(1, Math.max(0, Number(merged.wake.recommendedProbability) || 0));
        if (merged.wake.preSleepWaitEnabled !== undefined)
            merged.wake.preSleepWaitEnabled = merged.wake.preSleepWaitEnabled === true;
        if (merged.wake.lockAgentWakeOverride !== undefined)
            merged.wake.lockAgentWakeOverride = merged.wake.lockAgentWakeOverride !== false;
        if (merged.wake.participationHintEnabled !== undefined)
            merged.wake.participationHintEnabled = merged.wake.participationHintEnabled !== false;
        if (merged.wake.proactiveHintEnabled !== undefined)
            merged.wake.proactiveHintEnabled = merged.wake.proactiveHintEnabled !== false;
        if (merged.wake.chineseThinkingEnabled !== undefined)
            merged.wake.chineseThinkingEnabled = merged.wake.chineseThinkingEnabled !== false;
        if (merged.wake.promptProfile !== undefined) {
            const pp = String(merged.wake.promptProfile || '')
                .trim()
                .toLowerCase()
                .replace(/-/g, '_');
            merged.wake.promptProfile = ['standard', 'on_demand', 'thin_shell'].includes(pp) ? pp : 'standard';
        }
        merged.wake.sessionHintOverrides = normalizeSessionHintOverridesMap(body.wake.sessionHintOverrides !== undefined
            ? body.wake.sessionHintOverrides
            : (current.wake?.sessionHintOverrides ?? ctx.cfg.socialV2?.wake?.sessionHintOverrides));
        merged.wake.sessionWakeOverrides = normalizeSessionWakeOverridesMap(body.wake.sessionWakeOverrides !== undefined
            ? body.wake.sessionWakeOverrides
            : (current.wake?.sessionWakeOverrides ?? ctx.cfg.socialV2?.wake?.sessionWakeOverrides));
        if (merged.wake.recommendedDefaultInfinite !== undefined)
            merged.wake.recommendedDefaultInfinite = merged.wake.recommendedDefaultInfinite === true;
        if (merged.wake.recommendedPoke !== undefined)
            merged.wake.recommendedPoke = merged.wake.recommendedPoke === true;
        if (merged.wake.recommendedKeywords !== undefined) {
            merged.wake.recommendedKeywords = (Array.isArray(merged.wake.recommendedKeywords)
                ? merged.wake.recommendedKeywords
                : String(merged.wake.recommendedKeywords).split(/[,，\s]+/))
                .map(String)
                .filter(Boolean);
        }
        if (merged.wake.defaultMode !== 'active')
            merged.wake.defaultMode = 'diving';
        if (merged.wake.recommendedHint !== undefined)
            merged.wake.recommendedHint = String(merged.wake.recommendedHint ?? '');
    }
}
function rejectInvalidDeliverySettings({ body, current, merged, sendJson }) {
    // send：数值归一化
    if (isPlainObj(body.send)) {
        merged.send = { ...(current.send ?? {}), ...body.send };
        if ('ownerPrivateOverride' in body.send)
            merged.send.ownerPrivateOverride = normalizeOwnerSendLimits(body.send.ownerPrivateOverride);
        for (const k of [
            'burstMaxMessages',
            'burstIntervalMinMs',
            'burstIntervalMaxMs',
            'longGapProbability',
            'longGapMinMs',
            'longGapMaxMs',
            'maxSendPerMinute',
            'maxSendPerHour',
            'maxMessageChars',
            'maxGapMs',
            'gapBaseMs',
            'gapPerCharMs',
            'stickerGapMs',
        ]) {
            if (merged.send[k] !== undefined) {
                const n = Number(merged.send[k]);
                merged.send[k] = Number.isFinite(n) ? n : (current.send?.[k] ?? 0);
                // 次数/毫秒/字符数统一非负取整；概率字段单独 clamp。
                if (k !== 'longGapProbability')
                    merged.send[k] = Math.max(0, Math.round(Number(merged.send[k])));
            }
        }
        for (const [key, fallback] of Object.entries(imageLimitDefaults)) {
            if (!Object.hasOwn(body.send, key))
                continue;
            const value = body.send[key];
            if (!validImageLimit(value) && !(fallback === null && value === null)) {
                sendJson({ ok: false, error: key + ' 必须为非负整数，主人私聊可留空继承' }, 400);
                return true;
            }
        }
        if (merged.send.longGapProbability !== undefined)
            merged.send.longGapProbability = Math.min(1, Math.max(0, Number(merged.send.longGapProbability) || 0));
        if (merged.send.stickerGapMs !== undefined)
            merged.send.stickerGapMs = Math.min(3000, Math.max(0, Number(merged.send.stickerGapMs) || 0));
        if (merged.send.fastReturnAfterFirst !== undefined)
            merged.send.fastReturnAfterFirst = merged.send.fastReturnAfterFirst !== false;
        if (merged.send.burstEnabled !== undefined)
            merged.send.burstEnabled = merged.send.burstEnabled === true;
        if (merged.send.recommendedHint !== undefined)
            merged.send.recommendedHint = String(merged.send.recommendedHint ?? '');
    }
    // wait：数值归一化
    if (isPlainObj(body.wait)) {
        merged.wait = { ...(current.wait ?? {}), ...body.wait };
        for (const k of ['defaultMs', 'minMs', 'maxMs', 'defaultQuietMs', 'minQuietAfterNewMs']) {
            if (merged.wait[k] !== undefined) {
                const n = Number(merged.wait[k]);
                merged.wait[k] = Number.isFinite(n) ? Math.max(0, Math.round(n)) : (current.wait?.[k] ?? 5000);
            }
        }
    }
    // proactive：主动机会参数
    if (isPlainObj(body.proactive)) {
        merged.proactive = { ...(current.proactive ?? {}), ...body.proactive };
        for (const k of ['checkIntervalMinMs', 'checkIntervalMaxMs', 'idleThresholdMs', 'probability']) {
            if (merged.proactive[k] !== undefined) {
                const n = Number(merged.proactive[k]);
                const parsed = Number.isFinite(n) ? n : Number(current.proactive?.[k] ?? 0);
                merged.proactive[k] = k === 'probability'
                    ? Math.min(1, Math.max(0, parsed || 0))
                    : Math.max(0, Math.round(parsed));
            }
        }
        if (merged.proactive.enabled !== undefined)
            merged.proactive.enabled = merged.proactive.enabled === true;
        if (merged.proactive.ownerPrivateEnabled !== undefined)
            merged.proactive.ownerPrivateEnabled = merged.proactive.ownerPrivateEnabled === true;
        if (merged.proactive.friendPrivateEnabled !== undefined)
            merged.proactive.friendPrivateEnabled = merged.proactive.friendPrivateEnabled === true;
        if (body.proactive.ownerSchedule !== undefined) {
            merged.proactive.ownerSchedule = normalizeOwnerProactiveSchedule(body.proactive.ownerSchedule, current.proactive?.ownerSchedule ?? DEFAULT_OWNER_PROACTIVE_SCHEDULE);
        }
        if (body.proactive.friendPrivateConfigs !== undefined) {
            merged.proactive.friendPrivateConfigs = normalizeFriendProactiveConfigs(body.proactive.friendPrivateConfigs);
        }
        else {
            merged.proactive.friendPrivateConfigs = normalizeFriendProactiveConfigs(current.proactive?.friendPrivateConfigs ?? {});
        }
    }
    return false;
}
function normalizeExpressionSettings({ body, current, merged }) {
    // sticker：表情包体系参数归一化
    if (isPlainObj(body.sticker)) {
        merged.sticker = { ...(current.sticker ?? {}), ...body.sticker };
        if (merged.sticker.enabled !== undefined)
            merged.sticker.enabled = merged.sticker.enabled === true;
        for (const k of ['syncTtlMs', 'maxListCount', 'promptMaxStickers']) {
            if (merged.sticker[k] !== undefined) {
                const n = Number(merged.sticker[k]);
                merged.sticker[k] = Number.isFinite(n) ? Math.max(0, Math.round(n)) : (current.sticker?.[k] ?? 0);
            }
        }
        if (merged.sticker.maxListCount !== undefined)
            merged.sticker.maxListCount = Math.min(500, Math.max(1, merged.sticker.maxListCount));
        if (merged.sticker.promptMaxStickers !== undefined)
            merged.sticker.promptMaxStickers = Math.min(30, Math.max(1, merged.sticker.promptMaxStickers));
        if (merged.sticker.includeInPrompt !== undefined)
            merged.sticker.includeInPrompt = merged.sticker.includeInPrompt === true;
        if (merged.sticker.includeBuiltinStickers !== undefined)
            merged.sticker.includeBuiltinStickers = merged.sticker.includeBuiltinStickers === true;
        if (merged.sticker.disabledPacks !== undefined)
            merged.sticker.disabledPacks = normalizeDisabledPacks(merged.sticker.disabledPacks);
        if (merged.sticker.sendProbability !== undefined) {
            merged.sticker.sendProbability = normalizeStickerSendProbability(merged.sticker.sendProbability, current.sticker?.sendProbability ?? 1);
        }
        if (isPlainObj(body.sticker.collect)) {
            merged.sticker.collect = { ...(current.sticker?.collect ?? {}), ...body.sticker.collect, ...stickerQuality(current.sticker?.collect, body.sticker.collect) };
            if (merged.sticker.collect.enabled !== undefined)
                merged.sticker.collect.enabled = merged.sticker.collect.enabled === true;
            if (merged.sticker.collect.shareAcrossGroups !== undefined)
                merged.sticker.collect.shareAcrossGroups = merged.sticker.collect.shareAcrossGroups === true;
            for (const k of ['maxPerMinute', 'maxPerHour', 'maxRemarkChars']) {
                if (merged.sticker.collect[k] !== undefined) {
                    const n = Number(merged.sticker.collect[k]);
                    merged.sticker.collect[k] = Number.isFinite(n)
                        ? Math.max(0, Math.round(n))
                        : (current.sticker?.collect?.[k] ?? 0);
                }
            }
        }
        else if (body.sticker.collect !== undefined) {
            merged.sticker.collect = current.sticker?.collect ?? {};
        }
    }
    // kaomoji：颜文字开关与发送频率归一化
    if (isPlainObj(body.kaomoji)) {
        merged.kaomoji = normalizeKaomojiConfig(body.kaomoji, current.kaomoji ?? DEFAULT_KAOMOJI_CONFIG);
    }
    if (isPlainObj(body.qqFace)) {
        merged.qqFace = normalizeQqFaceConfig({
            ...(current.qqFace ?? DEFAULT_QQ_FACE_CONFIG),
            ...body.qqFace,
        });
    }
    if (isPlainObj(body.music)) {
        merged.music = normalizeMusicConfig({
            ...(current.music ?? DEFAULT_MUSIC_CONFIG),
            ...body.music,
        });
    }
    // feedback：数值/布尔归一化
    if (isPlainObj(body.feedback)) {
        merged.feedback = { ...(current.feedback ?? {}), ...body.feedback };
        if (merged.feedback.maxLength !== undefined) {
            const n = Number(merged.feedback.maxLength);
            merged.feedback.maxLength = Number.isFinite(n)
                ? Math.max(1, Math.round(n))
                : (current.feedback?.maxLength ?? 500);
        }
        if (merged.feedback.notifyOwnerOnError !== undefined)
            merged.feedback.notifyOwnerOnError = merged.feedback.notifyOwnerOnError === true;
    }
}
function normalizeChatSettings({ body, current, merged, ctx }) {
    // context：数值归一化
    if (isPlainObj(body.context)) {
        merged.context = { ...(current.context ?? {}), ...body.context };
        for (const k of ['recentLimit', 'unreadLimit', 'contextWindow']) {
            if (merged.context[k] !== undefined) {
                const n = Number(merged.context[k]);
                merged.context[k] = Number.isFinite(n) ? Math.max(1, Math.round(n)) : (current.context?.[k] ?? 20);
            }
        }
        for (const [name, fallback, min, max] of [
            ['wakeMessageLimit', 12, 1, 100],
            ['wakeRecentLimit', 4, 0, 20],
            ['wakeMaxChars', 6000, 500, 20000],
        ]) {
            const n = Number(merged.context[name] ?? fallback);
            merged.context[name] = Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
        }
        if (merged.context.inlineWakeMessages !== undefined)
            merged.context.inlineWakeMessages = merged.context.inlineWakeMessages === true;
        if (isPlainObj(body.context.longMessageFold)) {
            merged.context.longMessageFold = normalizeLongMessageFoldConfig({
                ...(isPlainObj(current.context?.longMessageFold)
                    ? current.context.longMessageFold
                    : DEFAULT_LONG_MESSAGE_FOLD_CONFIG),
                ...body.context.longMessageFold,
            });
        }
        else if (current.context?.longMessageFold !== undefined) {
            merged.context.longMessageFold = normalizeLongMessageFoldConfig(current.context.longMessageFold);
        }
    }
    if (isPlainObj(body.repeatChain)) {
        merged.repeatChain = normalizeRepeatChainConfig({
            ...(current.repeatChain ?? {}),
            ...body.repeatChain,
        });
    }
    if (isPlainObj(body.longForward)) {
        merged.longForward = normalizeLongForwardConfig({
            ...(current.longForward ?? {}),
            ...body.longForward,
        });
    }
    if (isPlainObj(body.groupWelcome)) {
        merged.groupWelcome = normalizeGroupWelcomeConfig({
            ...(current.groupWelcome ?? {}),
            ...body.groupWelcome,
        });
    }
    if (isPlainObj(body.silenceJudge)) {
        merged.silenceJudge = ctx.silenceJudge.updateConfig({
            ...(current.silenceJudge ?? {}),
            ...body.silenceJudge,
        });
    }
    if (isPlainObj(body.smartChime)) {
        merged.smartChime = normalizeSmartChimeConfig(body.smartChime, current.smartChime);
    }
}
function normalizePresetAndMemory({ body, current, merged, ctx, helpers }) {
    const { resolveNormalizedCustomPresets } = helpers;
    if (merged.enabled !== undefined)
        merged.enabled = merged.enabled === true;
    if (merged.provideRecommendations !== undefined)
        merged.provideRecommendations = merged.provideRecommendations === true;
    if (merged.agentPreset !== undefined)
        merged.agentPreset = String(merged.agentPreset ?? '');
    if (body.customPreset === undefined) {
        merged.customPreset = current.customPreset ?? ctx.cfg.socialV2?.customPreset ?? null;
    }
    if (body.customPresets === undefined) {
        merged.customPresets = resolveNormalizedCustomPresets(current, ctx.cfg.socialV2);
    }
    const effectiveMaxConcurrentTurns = body.maxConcurrentTurns !== undefined
        ? normalizeMaxConcurrentTurns(body.maxConcurrentTurns, 2)
        : normalizeMaxConcurrentTurns(ctx.cfg.agy?.maxConcurrentTurns, 2);
    if (body.activePreset !== undefined) {
        const nextPreset = String(body.activePreset || '').trim();
        if (nextPreset === '') {
            merged.activePreset = resolveMatchingSocialPreset(merged, {
                ...(ctx.cfg.slang ? { slang: ctx.cfg.slang } : {}),
                maxConcurrentTurns: effectiveMaxConcurrentTurns,
            });
        }
        else {
            merged.activePreset = isValidSocialV2ActivePreset(nextPreset) ? nextPreset : '';
        }
    }
    else {
        merged.activePreset = current.activePreset ?? ctx.cfg.socialV2?.activePreset ?? '';
    }
    merged.identityLinks = normalizeIdentityLinks(body.identityLinks !== undefined
        ? body.identityLinks
        : (current.identityLinks ?? ctx.cfg.socialV2?.identityLinks));
    if (body.identityLinks !== undefined) {
        ctx.sqliteMemory?.mergeAllUsersAffectionNow?.();
    }
    if (isPlainObj(body.memoryV2)) {
        const prevMem = isPlainObj(current.memoryV2) ? current.memoryV2 : {};
        merged.memoryV2 = { ...prevMem, ...body.memoryV2 };
        if (merged.memoryV2.enabled !== undefined)
            merged.memoryV2.enabled = merged.memoryV2.enabled !== false;
        if (Object.prototype.hasOwnProperty.call(body.memoryV2, 'linkedGroups')) {
            merged.memoryV2.linkedGroups = normalizeLinkedGroupsConfigList(body.memoryV2.linkedGroups);
        }
        else if (Array.isArray(prevMem.linkedGroups)) {
            merged.memoryV2.linkedGroups = normalizeLinkedGroupsConfigList(prevMem.linkedGroups);
        }
    }
    if (isPlainObj(body.fastPath)) {
        const prevFp = isPlainObj(current.fastPath) ? current.fastPath : {};
        merged.fastPath = { ...prevFp, ...body.fastPath };
        // 此项默认关闭，不能用其他提速项的“除 false 外都开启”规则。
        merged.fastPath.directAtTurbo = merged.fastPath.directAtTurbo === true;
        for (const bk of [
            'enabled',
            'lazyToolGuides',
            'asyncVisionBackfill',
            'clientLsSlimMcp',
            'streamFirstBubble',
            'streamSentenceSplit',
            'compactGroupLifePrompt',
            'promptDiet',
            'debouncePrewarm',
            'voiceQueueOverlap',
            'punctFastDebounce',
            'streamClosedShort',
            'adaptiveQuestions',
            'adaptiveMerge',
            'smartMergeCadence',
            'dynamicPromptBudget',
            'workerOffload',
            'deltaSnapshot',
            'shortChatSkipRemoteEmbed',
            'streamDeferredActions',
            'emptyPromiseGuard',
            'inlineExternalLookup',
            'localMediaFileUri',
        ]) {
            if (merged.fastPath[bk] !== undefined)
                merged.fastPath[bk] = merged.fastPath[bk] !== false;
        }
        merged.fastPath.simpleQuestionCompact = merged.fastPath.simpleQuestionCompact === true;
        const quickModelRe = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
        for (const qk of ['openaiQuickModel', 'geminiQuickModel']) {
            if (merged.fastPath[qk] !== undefined) {
                const val = String(merged.fastPath[qk] ?? '').trim();
                merged.fastPath[qk] = val && quickModelRe.test(val) ? val : '';
            }
        }
    }
}
function saveSocialPatch({ ctx, body, sendJson, merged, current, helpers }, file, configFile) {
    const { stripCustomTuningFromSessionWakeOverrides, syncRuntimeWakeAndProactiveV2 } = helpers;
    if (body.forceSyncSessions === 'all') {
        merged.wake = {
            ...(isPlainObj(current.wake) ? current.wake : {}),
            ...(isPlainObj(merged.wake) ? merged.wake : {}),
        };
        merged.wake.sessionWakeOverrides = stripCustomTuningFromSessionWakeOverrides(merged.wake.sessionWakeOverrides ??
            current.wake?.sessionWakeOverrides ??
            ctx.cfg.socialV2?.wake?.sessionWakeOverrides);
    }
    file.socialV2 = merged;
    if (body.maxConcurrentTurns !== undefined) {
        const nextMax = normalizeMaxConcurrentTurns(body.maxConcurrentTurns, 2);
        file.agy = {
            ...(file.agy && typeof file.agy === 'object' ? file.agy : {}),
            maxConcurrentTurns: nextMax,
        };
        if (ctx.cfg.agy && typeof ctx.cfg.agy === 'object')
            ctx.cfg.agy.maxConcurrentTurns = nextMax;
        ctx.api?.setMaxConcurrentTurns?.(nextMax);
    }
    ctx.atomicWriteJson(configFile, file);
    ctx.cfg.socialV2 = { ...(ctx.cfg.socialV2 ?? {}), ...merged };
    const timingOnly = isPlainObj(body.fastPath) &&
        Object.keys(body.fastPath).every((k) => k === 'directAtTurbo' || k === 'simpleQuestionCompact');
    if (body.tools !== undefined ||
        (body.fastPath !== undefined && !timingOnly) ||
        body.wake?.preSleepWaitEnabled !== undefined ||
        body.trpg !== undefined) {
        import('../client-ls-runner.js')
            .then((m) => m.refreshClientLsOnebotMcp?.({ log: ctx.log }))
            .catch((cause) => fallbackChannel.publish('v5.social-settings:write:saveSocialPatch.then', cause));
    }
    // 仅当“会影响默认唤醒配置”的字段变化时，才同步到仍使用默认配置的现有会话。
    // 避免只改发送/等待/工具开关时，意外重置正在等待的潜水/唤醒计划。
    const WAKE_DEFAULT_KEYS = [
        'defaultMode',
        'recommendedDefaultInfinite',
        'recommendedSleepMinMs',
        'recommendedSleepMaxMs',
        'recommendedProbability',
        'recommendedKeywords',
        'recommendedAtMention',
        'recommendedNameMention',
        'recommendedQuestion',
        'recommendedPoke',
        'sleepMinMs',
        'sleepMaxMs',
        'batchWindowMs',
    ];
    const wakeDefaultChanged = !!body.wake &&
        typeof body.wake === 'object' &&
        WAKE_DEFAULT_KEYS.some((k) => Object.prototype.hasOwnProperty.call(body.wake, k));
    const forceSyncAll = body.forceSyncSessions === 'all';
    const forceSyncedCount = syncRuntimeWakeAndProactiveV2({
        forceSync: body.forceSyncSessions === true || forceSyncAll,
        resetAdminOverrides: forceSyncAll,
        wakeDefaultChanged,
        mergedProactive: merged.proactive,
    });
    ctx.log(`控制台：二代仿真配置已更新${forceSyncedCount ? `（已强制同步 ${forceSyncedCount} 个存量会话唤醒策略）` : ''}`);
    const maxConcurrentTurns = normalizeMaxConcurrentTurns(ctx.cfg.agy?.maxConcurrentTurns, 2);
    if (isPlainObj(body.proactive) &&
        (body.proactive.ownerSchedule !== undefined || body.proactive.ownerPrivateEnabled !== undefined)) {
        ctx.scheduleOwnerProactiveV2?.('', { reschedule: true });
    }
    if (isPlainObj(body.proactive) &&
        (body.proactive.friendPrivateEnabled !== undefined || body.proactive.friendPrivateConfigs !== undefined)) {
        const friendMap = ctx.cfg.socialV2?.proactive?.friendPrivateConfigs || {};
        for (const k of Object.keys(friendMap)) {
            ctx.cancelProactiveCheckV2?.(k);
        }
        ctx.syncProactiveTimersV2?.();
    }
    const maskedPostConfig = isPlainObj(ctx.cfg.socialV2) &&
        isPlainObj(ctx.cfg.socialV2.voice) &&
        isPlainObj(ctx.cfg.socialV2.voice.tts)
        ? {
            ...ctx.cfg.socialV2,
            voice: { ...ctx.cfg.socialV2.voice, tts: maskTtsConfig(ctx.cfg.socialV2.voice.tts) },
        }
        : ctx.cfg.socialV2;
    sendJson({ ok: true, config: maskedPostConfig, maxConcurrentTurns, forceSyncedCount });
    return true;
}
