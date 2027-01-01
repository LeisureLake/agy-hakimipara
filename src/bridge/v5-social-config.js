import { imageLimitDefaults } from '../image-send-limits.js';
import { normalizeFfmpegPathInput } from '../voice-core.js';
import { DEFAULT_GROUP_WELCOME_CONFIG, DEFAULT_LONG_FORWARD_CONFIG, DEFAULT_REPEAT_CHAIN_CONFIG, DEFAULT_SMART_CHIME_CONFIG, normalizeSmartChimeConfig, } from '../group-enhancements.js';
import { DEFAULT_AFFECTION_CONFIG, normalizeAffectionConfig } from '../affection-system.js';
import { DEFAULT_MUSIC_CONFIG, normalizeMusicConfig } from '../music-client.js';
import { DEFAULT_OWNER_PROACTIVE_SCHEDULE, normalizeOwnerProactiveSchedule } from '../owner-proactive.js';
import { normalizeFriendProactiveConfigs } from '../friend-proactive.js';
import { normalizeMessageMergeConfig } from '../message-merge.js';
import { normalizeTtsConfig } from '../v5/tts-core.js';
import { normalizeTrpgConfig } from '../trpg-dice.js';
import { normalizeTabletopConfig } from '../tabletop-games.js';
import { normalizeFactCheckConfig } from '../fact-check.js';
import { normalizeIdiomAnalyzerConfig } from '../idiom-analyzer.js';
import { normalizeIdentityLinks } from '../identity-links.js';
import { normalizeDisabledPacks, normalizeStickerSendProbability } from '../sticker-lib.js';
import { DEFAULT_KAOMOJI_CONFIG, normalizeKaomojiConfig } from '../kaomoji-lib.js';
function initialDeliveryDefaults() {
    return {
        enabled: true,
        autoReplyCheckMs: 30000,
        agentPreset: 'qq-chat-v2',
        provideRecommendations: true,
        activePreset: '',
        customPreset: null,
        customPresets: [],
        tools: {
            getPrompt: true,
            getUnread: true,
            getRecent: true,
            socialState: true,
            sendGroup: true,
            sendPrivate: true,
            reply: true,
            sendBurst: true,
            sendMessage: true,
            waitMessages: true,
            feedback: true,
            getMyRecent: true,
            getMessageDetail: true,
            getActiveMembers: true,
            setWakeConfig: true,
            markRead: true,
            memory: true,
            getImages: true,
            getForwardMsg: true,
            sendPoke: true,
            reactEmoji: true,
            recallMessage: true,
            listStickers: true,
            getStickerImage: true,
            sendSticker: true,
            setStickerRemark: false,
            stickerNote: true,
            collectSticker: true,
            getSelfImage: true,
            sendSelfImage: true,
            sendGeneratedImage: true,
            sendWebImage: true,
            sendExtractedVideo: true,
            trpgDice: true,
            reminders: true,
            music: true,
        },
        music: { ...DEFAULT_MUSIC_CONFIG },
        wake: {
            defaultMode: 'diving',
            preSleepWaitEnabled: false,
            preSleepWaitMs: 300000,
            recommendedDefaultInfinite: true,
            sleepMinMs: 60000,
            sleepMaxMs: 0,
            recommendedSleepMinMs: 300000,
            recommendedSleepMaxMs: 7200000,
            recommendedProbability: 0.05,
            recommendedKeywords: ['哈基米', '小猫', '猫猫', '咪', 'Gemini', 'gemini'],
            recommendedAtMention: true,
            recommendedNameMention: true,
            recommendedQuestion: false,
            recommendedPoke: true,
            recommendedHint: '推荐一步省流收尾：发言时在 qq_send_message 中直接传入 throughSeq（及可选 stickerId）一步完成回复与已读收尾；不发言则直接调用 qq_mark_read(throughSeq) 结束回合。潜水建议设 infinite: true，普通消息概率 0.05，保留 @/名字/关键词/拍一拍唤醒。',
            batchWindowMs: 2800,
            directBatchWindowMs: 500,
            messageMergeEnabled: true,
            messageMergeWaitMs: 2000,
            privateMessageMergeWaitMs: 600,
            messageMergeMaxWaitMs: 10000,
            maxWakePerMinute: 1,
            maxWakePerHour: 12,
            lockAgentWakeOverride: true,
            noActionLimit: 3,
            maxWakeConfigReminders: 1,
            participationHintEnabled: true,
            proactiveHintEnabled: true,
            chineseThinkingEnabled: true,
            promptProfile: 'standard',
            sessionHintOverrides: {},
            sessionWakeOverrides: {},
        },
        send: {
            burstEnabled: true,
            burstMaxMessages: 8,
            burstIntervalMinMs: 350,
            adaptiveShortGap: true,
            burstIntervalMaxMs: 750,
            longGapProbability: 0,
            longGapMinMs: 5000,
            longGapMaxMs: 10000,
            maxSendPerMinute: 20,
            maxSendPerHour: 150,
            ...imageLimitDefaults,
            maxMessageChars: 500,
            maxGapMs: 10000,
            gapBaseMs: 350,
            gapPerCharMs: 12,
            stickerGapMs: 240,
            fastReturnAfterFirst: true,
            recommendedHint: '单条消息不要用空格断句，中文短句用逗号/顿号或直接连写；分条时每条都要读起来完整，不要把同一句话拆到两条里；普通闲聊建议一次 1~2 条，轻快自然不拖沓；不要连续刷屏。',
        },
    };
}
export function initialSocialConfig(file) {
    return {
        ...initialDeliveryDefaults(),
        wait: {
            defaultMs: 30000,
            minMs: 5000,
            maxMs: 600000,
            defaultQuietMs: 8000,
            minQuietAfterNewMs: 10000,
        },
        sticker: {
            enabled: true,
            includeBuiltinStickers: true,
            disabledPacks: [],
            syncTtlMs: 60000,
            maxListCount: 100,
            includeInPrompt: true,
            promptMaxStickers: 8,
            sendProbability: 1,
            collect: {
                enabled: true,
                maxPerMinute: 2,
                maxPerHour: 10,
                maxRemarkChars: 20,
            },
        },
        kaomoji: { ...DEFAULT_KAOMOJI_CONFIG },
        proactive: {
            enabled: false,
            ownerPrivateEnabled: false,
            friendPrivateEnabled: false,
            friendPrivateConfigs: {},
            checkIntervalMinMs: 30 * 60 * 1000,
            checkIntervalMaxMs: 90 * 60 * 1000,
            idleThresholdMs: 15 * 60 * 1000,
            probability: 0.2,
            ownerSchedule: normalizeOwnerProactiveSchedule(DEFAULT_OWNER_PROACTIVE_SCHEDULE),
        },
        repeatChain: { ...DEFAULT_REPEAT_CHAIN_CONFIG },
        longForward: { ...DEFAULT_LONG_FORWARD_CONFIG },
        groupWelcome: { ...DEFAULT_GROUP_WELCOME_CONFIG },
        smartChime: { ...DEFAULT_SMART_CHIME_CONFIG },
        silenceJudge: { mode: 'shadow', threshold: 0.45, judgeDriver: 'hybrid' },
        memoryV2: {
            enabled: true,
            sleepHour: 3,
            sleepMinute: 30,
            groupEpisodes: true,
            injectMaxChars: 680,
            linkedGroups: [],
            ...(file.socialV2?.memoryV2 ?? {}),
        },
        feedback: {
            maxLength: 500,
            notifyOwnerOnError: false,
        },
        context: {
            recentLimit: 100,
            unreadLimit: 30,
            contextWindow: 20,
            inlineWakeMessages: true,
            wakeMessageLimit: 12,
            wakeRecentLimit: 4,
            wakeMaxChars: 6000,
            privateReadGroupMemory: true,
            privateReadGroupMaxGroups: 3,
            privateReadGroupMaxMessages: 4,
            privateReadGroupMaxChars: 900,
        },
        initialPromptMaxChars: 2000,
        media: {
            maxBytes: 8 * 1024 * 1024,
            maxPixels: 64_000_000,
            maxCount: 5,
        },
        fastPath: {
            enabled: true,
            scopedReadOnlyMcp: 'auto',
            lazyToolGuides: true,
            asyncVisionBackfill: true,
            clientLsSlimMcp: true,
            streamFirstBubble: true,
            streamSentenceSplit: true,
            compactGroupLifePrompt: true,
            simpleQuestionCompact: true,
            promptDiet: true,
            debouncePrewarm: true,
            voiceQueueOverlap: true,
            punctFastDebounce: true,
            directAtTurbo: true,
            adaptiveQuestions: true,
            adaptiveMerge: true,
            streamClosedShort: true,
            smartMergeCadence: true,
            dynamicPromptBudget: true,
            ...(file.socialV2?.fastPath ?? {}),
        },
        ...(file.socialV2 ?? {}),
    };
}
function normalizeTools(cfg, file) {
    if (file.socialV2?.memoryV2 && typeof file.socialV2.memoryV2 === 'object') {
        cfg.socialV2.memoryV2 = {
            enabled: true,
            sleepHour: 3,
            sleepMinute: 30,
            groupEpisodes: true,
            injectMaxChars: 680,
            linkedGroups: Array.isArray(file.socialV2.memoryV2.linkedGroups) ? file.socialV2.memoryV2.linkedGroups : [],
            ...file.socialV2.memoryV2,
        };
    }
    if (file.socialV2?.fastPath && typeof file.socialV2.fastPath === 'object') {
        cfg.socialV2.fastPath = {
            enabled: true,
            scopedReadOnlyMcp: 'auto',
            lazyToolGuides: true,
            asyncVisionBackfill: true,
            clientLsSlimMcp: true,
            streamFirstBubble: true,
            streamSentenceSplit: true,
            compactGroupLifePrompt: true,
            promptDiet: true,
            debouncePrewarm: true,
            voiceQueueOverlap: true,
            punctFastDebounce: true,
            adaptiveQuestions: true,
            adaptiveMerge: true,
            streamClosedShort: true,
            smartMergeCadence: true,
            dynamicPromptBudget: true,
            ...file.socialV2.fastPath,
            directAtTurbo: file.socialV2.fastPath.directAtTurbo !== false,
            simpleQuestionCompact: file.socialV2.fastPath.simpleQuestionCompact !== false,
        };
    }
    cfg.socialV2.tools = {
        getPrompt: true,
        getUnread: true,
        getRecent: true,
        socialState: true,
        sendGroup: true,
        sendPrivate: true,
        reply: true,
        sendBurst: true,
        sendMessage: true,
        waitMessages: true,
        feedback: true,
        getMyRecent: true,
        getMessageDetail: true,
        getActiveMembers: true,
        setWakeConfig: true,
        markRead: true,
        memory: true,
        slangQuery: true,
        slangSubmit: true,
        getImages: true,
        getForwardMsg: true,
        sendPoke: true,
        reactEmoji: true,
        recallMessage: true,
        listStickers: true,
        getStickerImage: true,
        sendSticker: true,
        setStickerRemark: false,
        stickerNote: true,
        collectSticker: true,
        getSelfImage: true,
        sendVoice: false,
        sendSelfImage: true,
        sendGeneratedImage: true,
        sendWebImage: true,
        sendExtractedVideo: true,
        trpgDice: true,
        reminders: true,
        music: true,
        ...(cfg.socialV2.tools ?? {}),
    };
    cfg.socialV2.music = normalizeMusicConfig(cfg.socialV2?.music ?? DEFAULT_MUSIC_CONFIG);
    cfg.socialV2.trpg = normalizeTrpgConfig(cfg.socialV2?.trpg ?? {});
    cfg.socialV2.tabletop = normalizeTabletopConfig(cfg.socialV2?.tabletop ?? {});
    cfg.socialV2.factCheck = normalizeFactCheckConfig(cfg.socialV2?.factCheck ?? {});
    cfg.socialV2.idiomAnalyzer = normalizeIdiomAnalyzerConfig(cfg.socialV2?.idiomAnalyzer ?? {});
    cfg.socialV2.smartChime = normalizeSmartChimeConfig(cfg.socialV2?.smartChime ?? DEFAULT_SMART_CHIME_CONFIG);
}
function normalizeWake(cfg, file) {
    const isPlainCfgObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
    const rawFileV2 = isPlainCfgObj(file.socialV2) ? file.socialV2 : null;
    const rawFileWake = isPlainCfgObj(rawFileV2?.wake) ? rawFileV2.wake : null;
    const rawFileSend = isPlainCfgObj(rawFileV2?.send) ? rawFileV2.send : null;
    cfg.socialV2.wake = {
        defaultMode: 'diving',
        preSleepWaitEnabled: false,
        preSleepWaitMs: 300000,
        recommendedDefaultInfinite: true,
        sleepMinMs: 60000,
        sleepMaxMs: 0,
        recommendedSleepMinMs: 300000,
        recommendedSleepMaxMs: 7200000,
        recommendedProbability: 0.05,
        recommendedKeywords: ['哈基米', '小猫', '猫猫', '咪', 'Gemini', 'gemini'],
        recommendedAtMention: true,
        recommendedNameMention: true,
        recommendedQuestion: false,
        recommendedPoke: true,
        recommendedHint: '推荐一步省流收尾：发言时在 qq_send_message 中直接传入 throughSeq（及可选 stickerId）一步完成回复与已读收尾；不发言则直接调用 qq_mark_read(throughSeq) 结束回合。潜水建议设 infinite: true，普通消息概率 0.05，保留 @/名字/关键词/拍一拍唤醒。',
        batchWindowMs: 2800,
        directBatchWindowMs: 500,
        messageMergeEnabled: true,
        messageMergeWaitMs: 2000,
        privateMessageMergeWaitMs: 600,
        messageMergeMaxWaitMs: 10000,
        maxWakePerMinute: 1,
        maxWakePerHour: 12,
        lockAgentWakeOverride: true,
        noActionLimit: 3,
        maxWakeConfigReminders: 1,
        participationHintEnabled: true,
        proactiveHintEnabled: true,
        sessionHintOverrides: {},
        sessionWakeOverrides: {},
        ...(isPlainCfgObj(cfg.socialV2?.wake) ? cfg.socialV2.wake : {}),
    };
    cfg.socialV2.send = {
        burstEnabled: true,
        burstMaxMessages: 8,
        burstIntervalMinMs: 350,
        adaptiveShortGap: true,
        burstIntervalMaxMs: 750,
        longGapProbability: 0,
        longGapMinMs: 5000,
        longGapMaxMs: 10000,
        maxSendPerMinute: 20,
        maxSendPerHour: 150,
        ...imageLimitDefaults,
        maxMessageChars: 500,
        maxGapMs: 10000,
        gapBaseMs: 350,
        gapPerCharMs: 12,
        stickerGapMs: 240,
        fastReturnAfterFirst: true,
        recommendedHint: '单条消息不要用空格断句，中文短句用逗号/顿号或直接连写；分条时每条都要读起来完整，不要把同一句话拆到两条里；普通闲聊建议一次 1~2 条，轻快自然不拖沓；不要连续刷屏。',
        ...(isPlainCfgObj(cfg.socialV2?.send) ? cfg.socialV2.send : {}),
    };
    const legacySpacing = rawFileSend && rawFileSend.stickerGapMs === undefined && (rawFileSend.burstIntervalMinMs !== undefined || rawFileSend.gapBaseMs !== undefined);
    if (legacySpacing) {
        cfg.socialV2.send.stickerGapMs = 900;
    }
    cfg.socialV2.wait = {
        defaultMs: 30000,
        minMs: 5000,
        maxMs: 600000,
        defaultQuietMs: 8000,
        minQuietAfterNewMs: 10000,
        ...(isPlainCfgObj(cfg.socialV2?.wait) ? cfg.socialV2.wait : {}),
    };
    cfg.socialV2.proactive = {
        enabled: false,
        ownerPrivateEnabled: false,
        friendPrivateEnabled: false,
        checkIntervalMinMs: 30 * 60 * 1000,
        checkIntervalMaxMs: 90 * 60 * 1000,
        idleThresholdMs: 15 * 60 * 1000,
        probability: 0.2,
        ...(isPlainCfgObj(cfg.socialV2?.proactive) ? cfg.socialV2.proactive : {}),
        ownerSchedule: normalizeOwnerProactiveSchedule(cfg.socialV2?.proactive?.ownerSchedule),
        friendPrivateConfigs: normalizeFriendProactiveConfigs(cfg.socialV2?.proactive?.friendPrivateConfigs ?? {}),
    };
    cfg.socialV2.context = {
        recentLimit: 100,
        unreadLimit: 30,
        contextWindow: 20,
        inlineWakeMessages: true,
        wakeMessageLimit: 12,
        wakeRecentLimit: 4,
        wakeMaxChars: 6000,
        privateReadGroupMemory: true,
        privateReadGroupMaxGroups: 3,
        privateReadGroupMaxMessages: 4,
        privateReadGroupMaxChars: 900,
        ...(isPlainCfgObj(cfg.socialV2?.context) ? cfg.socialV2.context : {}),
    };
    return { rawFileV2, rawFileWake, wake: cfg.socialV2.wake };
}
function migrateWake(cfg, { rawFileV2, rawFileWake, wake }) {
    const normMerge = normalizeMessageMergeConfig(wake);
    wake.messageMergeEnabled = normMerge.enabled;
    wake.messageMergeWaitMs = normMerge.waitMs;
    wake.messageMergeMaxWaitMs = normMerge.maxWaitMs;
    if (rawFileWake && rawFileWake.privateMessageMergeWaitMs === undefined && rawFileWake.messageMergeWaitMs !== undefined) {
        wake.privateMessageMergeWaitMs = Math.min(30000, Math.max(200, Math.round(Number(wake.messageMergeWaitMs) || 600)));
    }
    wake.participationHintEnabled = wake.participationHintEnabled !== false;
    wake.proactiveHintEnabled = wake.proactiveHintEnabled !== false;
    wake.promptProfile = ['standard', 'on_demand', 'thin_shell'].includes(String(wake.promptProfile || '').trim())
        ? String(wake.promptProfile).trim()
        : 'standard';
    if (!wake.sessionHintOverrides || typeof wake.sessionHintOverrides !== 'object' || Array.isArray(wake.sessionHintOverrides)) {
        wake.sessionHintOverrides = {};
    }
    const preserveCustomWakeProb = rawFileV2?.activePreset === 'custom' ||
        String(rawFileV2?.activePreset || '').startsWith('custom:') ||
        rawFileV2?.activePreset === 'full' ||
        Number(rawFileV2?.customPreset?.socialV2?.wake?.recommendedProbability) === 0.08 ||
        (Array.isArray(rawFileV2?.customPresets) && rawFileV2.customPresets.some((p) => Number(p?.socialV2?.wake?.recommendedProbability) === 0.08));
    if (!preserveCustomWakeProb && cfg.socialV2?.wake && Number(wake.recommendedProbability) === 0.08) {
        wake.recommendedProbability = 0.05;
    }
}
export function applySocialConfig(cfg, file) {
    normalizeTools(cfg, file);
    const source = normalizeWake(cfg, file);
    migrateWake(cfg, source);
    cfg.socialV2.voice = {
        enabled: false,
        dir: 'audio',
        maxSeconds: 300,
        maxBytes: 20 * 1024 * 1024,
        maxPerMinute: 2,
        maxPerHour: 10,
        allowAbsolutePath: false,
        defaultVolume: 1,
        loudness: 'normal',
        ffmpegPath: '',
        autoReadback: true,
        ...(cfg.socialV2?.voice ?? {}),
        tts: normalizeTtsConfig(cfg.socialV2?.voice?.tts ?? {}),
    };
    cfg.socialV2.voice.ffmpegPath = normalizeFfmpegPathInput(cfg.socialV2.voice.ffmpegPath);
    cfg.socialV2.sticker = {
        enabled: true,
        includeBuiltinStickers: true,
        disabledPacks: [],
        syncTtlMs: 60000,
        maxListCount: 100,
        includeInPrompt: true,
        promptMaxStickers: 8,
        sendProbability: 1,
        ...(cfg.socialV2?.sticker ?? {}),
        collect: {
            enabled: true,
            maxPerMinute: 2,
            maxPerHour: 10,
            maxRemarkChars: 20,
            ...(cfg.socialV2?.sticker?.collect ?? {}),
        },
    };
    cfg.socialV2.sticker.disabledPacks = normalizeDisabledPacks(cfg.socialV2.sticker.disabledPacks);
    cfg.socialV2.sticker.sendProbability = normalizeStickerSendProbability(cfg.socialV2.sticker.sendProbability, 1);
    cfg.socialV2.kaomoji = normalizeKaomojiConfig(cfg.socialV2?.kaomoji, DEFAULT_KAOMOJI_CONFIG);
    cfg.socialV2.media = {
        maxBytes: 8 * 1024 * 1024,
        maxPixels: 64_000_000,
        maxCount: 5,
        ...(cfg.socialV2?.media && typeof cfg.socialV2.media === 'object' && !Array.isArray(cfg.socialV2.media) ? cfg.socialV2.media : {}),
    };
    cfg.socialV2.affection = normalizeAffectionConfig(cfg.socialV2?.affection ?? DEFAULT_AFFECTION_CONFIG);
    cfg.socialV2.identityLinks = normalizeIdentityLinks(file.socialV2?.identityLinks ?? cfg.socialV2?.identityLinks);
    {
        const raw = Number(cfg.socialV2?.initialPromptMaxChars);
        cfg.socialV2.initialPromptMaxChars = Number.isFinite(raw) && raw > 0 ? Math.min(8000, Math.max(100, Math.round(raw))) : 2000;
    }
    return source.rawFileV2;
}
