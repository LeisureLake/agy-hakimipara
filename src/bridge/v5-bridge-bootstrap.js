import { createRankedWebLookup } from './v5-mux-lookup.js';
import { createBridgeStateStores, } from './v5-assembly-state.js';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createOneBotLauncher, } from '../onebot-launcher.js';
import { AgyApiClient, inspectBotAgyHomeCredentials, normalizeContextGuardConfig, } from '../agy-client.js';
import { createBiliClient, normalizeBiliConfig, } from '../bili-client.js';
import { createSharedMemoryStore, normalizeSharedMemoryConfig, } from '../shared-memory.js';
import { createGroupWelcomeTracker, createRepeatChainTracker, } from '../group-enhancements.js';
import { createMusicClient, } from '../music-client.js';
import { getLocalVersionInfoAsync, } from '../self-updater.js';
import { applySystemProxyToEnv, } from '../system-proxy.js';
import { parsePlatformKey, isGroupSessionKey, } from '../platform-key.js';
import { createMediaPipeline, } from './media-pipeline.js';
import { syncLiveFfmpegPathFromDisk, } from '../voice-core.js';
import { createTrpgStore, } from '../trpg-dice.js';
import { createFactCheckStore, } from '../fact-check.js';
import { createIdiomHistoryStore, initCustomIdiomDict, } from '../idiom-analyzer.js';
import { createReminderStore, } from '../reminders.js';
import { createExtensionManager, extensionHostControls } from '../extensions-loader.js';
import { createExtensionMarket, } from '../extension-market.js';
import { createIdentityResolver, } from '../identity-links.js';
import { loadSlang, } from '../slang-learner.js';
import { loadStickerStore, } from '../sticker-lib.js';
import { createRefImageStore, } from '../ref-image-lib.js';
import { readJsonSafe, readConfigObject, atomicWriteJson, } from './bootstrap-fs-and-lock.js';
import { activateBridgeMode, allowsBackground, runtimeModeStatus } from '../v5/lite-runtime-mode.js';
import { createJoinRequestManager, } from '../join-requests.js';
import { createAgySessionResolvers, } from './lifecycle-and-whale-wiring.js';
import { createOwnerContext, loadOwnerProvider, } from '../owner-context.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
export { fallbackChannel };
export function live(session) {
    return session;
}
function reportBridgeConfig(cfg, log) {
    if (!cfg.allow.private.length && !cfg.allow.groups.length && cfg.allowAllWhenEmpty) {
        log('⚠️  白名单为空且 allowAllWhenEmpty=true：将转发所有私聊/群聊消息给 agent');
    }
    else if (!cfg.allow.private.length && !cfg.allow.groups.length) {
        log(`⚠️  白名单为空且 allowAllWhenEmpty=false：不会响应任何 QQ 消息。请在 config.json 填 allow.private / allow.groups，或在控制台 http://127.0.0.1:${cfg.consolePort} 填写白名单`);
    }
    if (!cfg.ownerQQ) {
        log('⚠️  未配置 ownerQQ：审批/管理命令/封闭 agent 模式将全部不可用。请在 config.json 或控制台「访问与安全」页填写管理员 QQ');
    }
    if (cfg.socialV2?.voice?.allowAbsolutePath === true) {
        log('ℹ️  socialV2.voice.allowAbsolutePath=true 已不再放宽 AI 通道：AI 发的语音始终只允许来自语音库（库外文件请用语音工具/CLI 发送）');
    }
}
export function wireStores(ctx) {
    const { loadConfig, STATE_DIR, hardenStateDirAcl, acquireLock, log, loadState, SLANG_FILE, STICKER_FILE, ROOT, } = ctx.files;
    const proxyBoot = applySystemProxyToEnv(process.env, { includeNodeUseEnvProxy: true });
    const cfg = loadConfig();
    fs.mkdirSync(STATE_DIR, { recursive: true });
    hardenStateDirAcl();
    acquireLock();
    activateBridgeMode(cfg.liteRuntime === true);
    if (proxyBoot?.applied && proxyBoot.proxyUrl) {
        log(`[proxy] 已自动继承系统代理 ${proxyBoot.proxyUrl}（来源=${proxyBoot.source}，本地回环与内网直连）`);
    }
    loadState();
    // ── 共享可变状态与容器声明（消除跨模块工厂 TDZ） ─────────────────────────
    const randInt = (min, max) => {
        if (min > max)
            [min, max] = [max, min];
        return Math.floor(min + Math.random() * (max - min + 1));
    };
    const bot = null;
    const wechatBot = null;
    const wechatLauncher = null;
    const whaleWechatAdapter = null;
    const onebotLauncher = null;
    const joinRequestManager = null;
    const consoleServerRef = null;
    const dshReady = false;
    const currentMode = 'chat';
    const modeKnown = false;
    const closedAgentPreset = '';
    const dshPresetIds = [];
    const dshDefaultPreset = '';
    const sessionEpoch = 0;
    const selfNickname = '';
    const selfDisplayName = '';
    const selfUserId = '';
    let slangEntries = [];
    let slangStoreWritable = true;
    try {
        slangEntries = loadSlang(SLANG_FILE, { onCorrupt: (message) => log(`⚠️ ${message}`) });
    }
    catch (error) {
        slangStoreWritable = false;
        log(`⚠️ 黑话库加载失败，已暂停写入以免覆盖磁盘数据（修好后重启即可恢复）：${error instanceof Error ? error.message : error}`);
    }
    const { slangWindows, slangExtractionCooldowns, slangSubmitTimes, feedbackTimes, turnNoticeTimes, slangResearchingIds, learnerSessions, learnerCollectors, learnerWaiters, collectors, pending, sendToolSucceededSessions, v2TurnStartAt, toolCallNames, pendingSendToolCalls, pendingWakeKeys, activeTurnReadOnlyLeases, hostLookupUsedKeys, activeWaits, turnLeaseNoted, pendingWakeLeaseTimers, wakeConfigUpdatedKeys, markReadCalledKeys, wakeConfigMissCount, sessionPromises, promptQueues, pendingCarryoverReasons, genericWakeCounter, genericChannelLocks, pendingNcmEventByKey, messageMediaStore, seenForwardIds, seenMessageIds, forwardMediaRefs, sessionTransportMap, qqEntityIds, wechatEntityIds, modelAppliedSessions, social, socialV2, biliRuntime, wechatHealth, onebotHealth, memContactsCache, reverse, pendingFactCheckByKey, pendingIdiomByKey, } = createBridgeStateStores();
    const slangLearnerSessionId = null;
    const slangResearchCooldownAt = 0;
    const SLANG_RESEARCH_COOLDOWN_MS = 10 * 60 * 1000;
    let stickerEntries = [];
    let stickerStoreWritable = true;
    try {
        stickerEntries = loadStickerStore(STICKER_FILE);
    }
    catch (error) {
        stickerStoreWritable = false;
        log(`⚠️ 表情库读取失败，已降级为「只读不写」（不会覆盖原文件）：${error instanceof Error ? error.message : error}`);
    }
    const BUILTIN_STICKERS_DIR = path.join(ctx.files.CODE_ROOT, 'assets', 'stickers');
    const USER_STICKERS_DIR = path.join(ROOT, 'assets', 'stickers');
    const refImageStore = createRefImageStore({
        rootDir: ROOT, getRootCfg: () => cfg, atomicWriteJson: (file, data) => atomicWriteJson(file, data), log,
    });
    const ACTIVE_WAIT_LEASE_MS = 15 * 60 * 1000;
    const TURN_BUSY_LEASE_MS = 15 * 60 * 1000;
    const RESTORED_TURN_GRACE_MS = 45 * 1000;
    const SILENT_TURN_TIMEOUT_MS = 300000;
    const MAX_SEEN_MESSAGE_IDS = 500;
    const ROLE_SNAPSHOTS_DIR = path.join(STATE_DIR, 'role-snapshots');
    const ROLE_INJECT_FILE = path.join(STATE_DIR, 'role-inject.json');
    const CONTACTS_CACHE_FILE = path.join(STATE_DIR, 'contacts-cache.json');
    const WECHAT_ID_MAP_FILE = path.join(STATE_DIR, 'wechat-id-map.json');
    function getBotForKey(key) {
        return ctx.contacts.resolveChannelBot(key);
    }
    function getSocialV2State(key) {
        return ctx.social.getLiveState(key);
    }
    const findSocialV2StateReadOnly = (k) => socialV2.conversations.get(k) || null;
    reportBridgeConfig(cfg, log);
    return {
        slangLearnerSessionId, findSocialV2StateReadOnly, currentMode, bot, selfUserId, selfDisplayName, dshReady,
        modeKnown, pending, closedAgentPreset, dshPresetIds, dshDefaultPreset, selfNickname, stickerEntries,
        stickerStoreWritable, slangEntries, slangResearchCooldownAt, slangStoreWritable, wechatBot, whaleWechatAdapter,
        joinRequestManager, wechatLauncher, consoleServerRef, sessionEpoch, onebotLauncher,
        cfg, reverse, learnerSessions, getSocialV2State, biliRuntime, socialV2, messageMediaStore, memContactsCache,
        WECHAT_ID_MAP_FILE, wechatEntityIds, slangWindows, slangExtractionCooldowns, slangSubmitTimes, feedbackTimes,
        turnNoticeTimes, wakeConfigMissCount, sessionPromises, promptQueues, pendingCarryoverReasons,
        genericWakeCounter, genericChannelLocks, pendingNcmEventByKey, seenForwardIds, activeTurnReadOnlyLeases,
        forwardMediaRefs, pendingWakeLeaseTimers, activeWaits, sessionTransportMap, pendingFactCheckByKey,
        pendingIdiomByKey, social, pendingWakeKeys, hostLookupUsedKeys, wakeConfigUpdatedKeys, markReadCalledKeys,
        collectors, pendingSendToolCalls, v2TurnStartAt, toolCallNames, modelAppliedSessions, sendToolSucceededSessions,
        turnLeaseNoted, seenMessageIds, learnerCollectors, refImageStore, TURN_BUSY_LEASE_MS, RESTORED_TURN_GRACE_MS,
        qqEntityIds, wechatHealth, getBotForKey, randInt, BUILTIN_STICKERS_DIR, USER_STICKERS_DIR, slangResearchingIds,
        SLANG_RESEARCH_COOLDOWN_MS, learnerWaiters, ROLE_INJECT_FILE, onebotHealth, MAX_SEEN_MESSAGE_IDS,
        ACTIVE_WAIT_LEASE_MS, CONTACTS_CACHE_FILE, ROLE_SNAPSHOTS_DIR, SILENT_TURN_TIMEOUT_MS,
    };
}
export function assertBridgeStarting() {
    if (runtimeModeStatus(false).closing)
        throw Error('桥接已停止，取消初始化');
}
// Both managers own sandbox workers. A provider can finish loading after shutdown begins.
export function createExtensionStopHook(manager, opening) {
    let closing;
    async function closeManager() {
        try {
            await manager.close(); // Includes stopWatch on normal shutdown.
        }
        catch (cause) {
            fallbackChannel.publish('bridge:cleanup:main.close', cause);
            manager.stopWatch();
        }
    }
    async function closeProvider() {
        const owner = await opening();
        await owner?.close();
    }
    return () => closing ??= Promise.allSettled([closeManager(), closeProvider()]).then(results => {
        for (const result of results) {
            if (result.status === 'rejected')
                fallbackChannel.publish('bridge:cleanup:extensions', result.reason);
        }
    });
}
export async function wireBackend(ctx) {
    const { cfg, reverse, learnerSessions, getSocialV2State, biliRuntime, socialV2, messageMediaStore, } = ctx.stores;
    const { log, ROOT, STATE_DIR, rememberProtectedCredential, extractMediaFromSegments, } = ctx.files;
    // ── 推理引擎客户端、插件沙箱与媒体管线 ───────────────────────────────────
    const isAgyBackend = cfg.backend !== 'dsh';
    for (const [key, sessionId] of Object.entries(ctx.files.state.sessions))
        reverse.set(sessionId, key);
    if (isAgyBackend && cfg.agy.backendMode !== 'codex-cli') {
        cfg.dsh.provider = 'antigravity';
        cfg.dsh.model = cfg.agy.model;
        cfg.dsh.reasoningEffort = cfg.agy.effort;
    }
    cfg.agy.contextGuard = normalizeContextGuardConfig(cfg.agy?.contextGuard);
    const startupBotAgyHome = String(cfg.agy?.botAgyHome || process.env.BOT_AGY_HOME || '').trim();
    if (startupBotAgyHome && cfg.agy.backendMode !== 'codex-cli') {
        try {
            if (!inspectBotAgyHomeCredentials(startupBotAgyHome).hasCredentials)
                log('[botAgyHome] 隔离目录尚未登录，请在该目录完成交互式登录。');
        }
        catch {
            log('[botAgyHome] 未能读取隔离目录状态，请检查目录权限。');
        }
    }
    const client = new AgyApiClient({
        codex: cfg.agy?.codex,
        backendMode: cfg.agy?.backendMode || 'auto', performance: cfg.agy?.performance,
        recordPerformance: (...args) => ctx.memory.runtimeMetrics.recordPerformance(...args),
        binaryPath: cfg.agy.binaryPath, dataDir: ROOT, botAgyHome: startupBotAgyHome, workspaceDir: cfg.agy.workspaceDir,
        stateFile: path.join(STATE_DIR, 'agy-sessions.json'), defaultModel: cfg.agy.model, defaultEffort: cfg.agy.effort,
        turnTimeoutMs: cfg.agy.turnTimeoutMs, maxThinkingMs: cfg.agy.maxThinkingMs, maxThinkingChars: cfg.agy.maxThinkingChars,
        toolStallTimeoutMs: cfg.agy.toolStallTimeoutMs, toolStallSlowTimeoutMs: cfg.agy.toolStallSlowTimeoutMs,
        warmIdleTtlMs: cfg.agy.warmIdleTtlMs, maxConcurrentTurns: cfg.agy?.maxConcurrentTurns ?? 2, contextGuard: cfg.agy.contextGuard,
        externalApi: cfg.agy?.externalApi, log,
        ...createAgySessionResolvers({
            reverse, learnerSessions, getSlangLearnerSessionId: () => ctx.stores.slangLearnerSessionId, findSocialV2StateReadOnly: ctx.stores.findSocialV2StateReadOnly,
            getSocialV2State: (...a) => getSocialV2State(...a), biliRuntime, getBiliSessionToken: (...a) => ctx.contacts.getBiliSessionToken(...a),
            isGroupSessionKey, getCfg: () => cfg,
        }),
    });
    const api = client;
    globalThis.__agyApiInstance = api;
    await client.preparePromptTokens();
    assertBridgeStarting();
    let extGroupReaders = {
        name: async () => '', list: async () => [], identityLinks: async () => [], publicContacts: async () => [],
    };
    const sendGroupImage = async (sKey, b64) => {
        const m = /^(?:qq:)?group:([1-9]\d{4,18})$/.exec(String(sKey || '').trim());
        if (!m || !Number.isSafeInteger(Number(m[1])))
            return false;
        const activeBot = ctx.stores.bot;
        if (!activeBot || typeof activeBot.call !== 'function')
            return false;
        await activeBot.call('send_group_msg', {
            group_id: Number(m[1]),
            message: [{ type: 'image', data: { file: `base64://${b64}` } }],
        });
        return true;
    };
    const extensionManager = createExtensionManager({
        extensionsDir: path.join(ROOT, 'extensions'), stateDir: STATE_DIR, sandboxHomeDir: path.join(STATE_DIR, 'plugin-sandbox-home'),
        getCfg: () => cfg, log, getGroupMemberName: (sKey, uid) => extGroupReaders.name(sKey, uid),
        getGroupMembers: (sKey) => extGroupReaders.list(sKey), sendGroupImage, getIdentityLinks: () => extGroupReaders.identityLinks(),
        getPublicContacts: (plat) => extGroupReaders.publicContacts(plat),
    });
    let opening = Promise.resolve(null);
    globalThis.__qqCatStopExtensions = createExtensionStopHook(extensionManager, () => opening);
    if (allowsBackground())
        await extensionManager.init();
    assertBridgeStarting();
    if (allowsBackground())
        opening = loadOwnerProvider(ROOT, STATE_DIR, rememberProtectedCredential, log);
    const provider = await opening;
    assertBridgeStarting();
    if (allowsBackground())
        extensionManager.startWatch();
    const version = await getLocalVersionInfoAsync();
    assertBridgeStarting();
    const extensionMarket = createExtensionMarket({
        extensionManager, localCatalogDir: path.join(ctx.files.CODE_ROOT, 'market-catalog'), getConfig: () => cfg,
        saveMarketConfig: (nextMarketCfg) => {
            const configFile = path.join(ROOT, 'config.json');
            const disk = readConfigObject(configFile);
            const nextDisk = {
                ...disk,
                extensions: {
                    ...(disk.extensions && typeof disk.extensions === 'object' ? disk.extensions : {}),
                    market: nextMarketCfg,
                },
            };
            atomicWriteJson(configFile, nextDisk);
            if (!cfg.extensions || typeof cfg.extensions !== 'object')
                cfg.extensions = {};
            cfg.extensions.market = nextMarketCfg;
        },
        pluginVersion: version.version || '3.5.0', log,
    });
    void api.refreshClientLsStatus({ force: true }).catch((cause) => fallbackChannel.publish('bridge:fallback:refreshClientLsStatus', cause));
    const { MAX_MEDIA_COUNT, MAX_MEDIA_BYTES, MAX_MEDIA_PIXELS, MAX_MEDIA_STORE_PER_KEY, MEDIA_FETCH_ALLOW_PORTS, toModelMedia, fetchOneBotImage, fetchOneBotAvBuffer, fetchFaceMedia, resolveMediaList, fetchMediaData, mediaHintFor, findMessageMedia, } = createMediaPipeline({
        rootDir: ROOT, getCfg: () => cfg, getCurrentMode: () => ctx.stores.currentMode, getBot: () => ctx.stores.bot,
        getBotForMedia: (media, opts) => ctx.social.resolveBotForMedia(media, opts), getSocialV2: () => socialV2,
        getSocialV2State: (k) => getSocialV2State(k), getMessageMediaStore: () => messageMediaStore, extractMediaFromSegments, log,
    });
    return {
        pluginControls: extensionHostControls(extensionManager),
        webLookupFn: createRankedWebLookup(extensionManager, () => cfg),
        provider, api, isAgyBackend, extensionManager, fetchMediaData, resolveMediaList, MAX_MEDIA_BYTES,
        MEDIA_FETCH_ALLOW_PORTS, MAX_MEDIA_PIXELS, fetchOneBotImage, fetchFaceMedia, mediaHintFor, findMessageMedia,
        toModelMedia, MAX_MEDIA_COUNT, extensionMarket, fetchOneBotAvBuffer, MAX_MEDIA_STORE_PER_KEY,
        get extGroupReaders() { return extGroupReaders; }, set extGroupReaders(value) { extGroupReaders = value; },
    };
}
export function wireIdentity(ctx) {
    const { cfg, memContactsCache, WECHAT_ID_MAP_FILE, wechatEntityIds, getSocialV2State, } = ctx.stores;
    const { SHARED_MEMORY_FILE, log, allowed, ROOT, STATE_DIR, } = ctx.files;
    const { provider, } = ctx.backend;
    // ── 记忆、权限、弹性轮转与快慢通道数据库 ─────────────────────────────────
    cfg.sharedMemory = normalizeSharedMemoryConfig(cfg.sharedMemory);
    const sharedMemory = createSharedMemoryStore({
        filePath: SHARED_MEMORY_FILE,
        getConfig: () => cfg.sharedMemory,
    });
    const { resolveWechatUid, resolveOwnerWechatUid, isOwnerQqSessionKey, isOwnerWechatSessionKey, isOwnerChatSessionKey, isOwnerPrivateSessionKey, isOwnerUser, getOwnerInteropContext, getResolvedIdentityLinks, resolveLinkedPeer, } = createIdentityResolver({
        getCfg: () => cfg,
        getWechatFriends: () => [
            ...(Array.isArray(memContactsCache?.friends) ? memContactsCache.friends : []),
            ...(Array.isArray(ctx.files.state?.contacts?.friends) ? ctx.files.state.contacts.friends : []),
        ],
        getWechatIdMap: () => {
            const raw = readJsonSafe(WECHAT_ID_MAP_FILE, null);
            return raw?.entries && typeof raw.entries === 'object' ? raw.entries : raw;
        },
        getWechatEntityIds: () => wechatEntityIds,
    });
    ctx.files.lateResolveOwnerWechatUid = resolveOwnerWechatUid;
    function isOwnerBiliSessionKey(sessionKey) {
        const ownerMid = String(cfg.bilibili?.ownerMid || '').trim();
        return Boolean(ownerMid && sessionKey === `bili-dm:${ownerMid}`);
    }
    const ownerContext = createOwnerContext({
        provider, isOwnerQqSessionKey, log, getCfg: () => cfg, getSelfUserId: () => ctx.stores.selfUserId, getSocialV2State: (k) => getSocialV2State(k),
        saveSocialV2State: (...a) => ctx.notices.saveSocialV2State(...a),
    });
    if (ownerContext.isEnabled()) {
        log('[owner-context] 检测到独立上下文扩展，已为主人 QQ 私聊启用 外部角色适配（群聊与非主人会话保持原样）');
    }
    function v2ToolEnabled(flag) {
        return cfg.socialV2?.tools?.[flag] !== false;
    }
    const v2SessionAllowed = (key) => {
        if (!ctx.delivery.isSessionAllowedInCurrentMode(key))
            return false;
        if (ctx.stores.currentMode !== 'closed-agent')
            return true;
        const parsed = parsePlatformKey(key);
        return Boolean(parsed && allowed(parsed.kind, parsed.id, cfg, parsed.platform));
    };
    cfg.bilibili = normalizeBiliConfig(cfg.bilibili);
    const biliClient = createBiliClient({
        dataDir: ROOT,
        getFfmpegPath: () => syncLiveFfmpegPathFromDisk(cfg, ROOT),
        getExtraRoots: () => [cfg.wechat?.whaleWebhook?.managedLauncher?.installDir || ''],
    });
    const musicClient = createMusicClient({ dataDir: ROOT, log, extensionManager: ctx.backend.extensionManager });
    const repeatChain = createRepeatChainTracker(ctx.backend.pluginControls.repeatRules);
    const groupWelcomeTracker = createGroupWelcomeTracker();
    const trpgStore = createTrpgStore(STATE_DIR);
    const factCheckStore = createFactCheckStore(STATE_DIR);
    const idiomHistoryStore = createIdiomHistoryStore(path.join(STATE_DIR, 'idiom-analyzer.json'));
    initCustomIdiomDict(path.join(STATE_DIR, 'idiom-custom-dict.json'));
    const reminderStore = createReminderStore({ filePath: path.join(STATE_DIR, 'reminders.json'), log });
    return {
        resolveOwnerWechatUid, getResolvedIdentityLinks, resolveWechatUid, sharedMemory, isOwnerQqSessionKey,
        isOwnerChatSessionKey, ownerContext, isOwnerPrivateSessionKey, getOwnerInteropContext, musicClient,
        v2ToolEnabled, factCheckStore, trpgStore, groupWelcomeTracker, isOwnerWechatSessionKey, isOwnerUser,
        resolveLinkedPeer, biliClient, reminderStore, isOwnerBiliSessionKey, repeatChain, idiomHistoryStore,
        v2SessionAllowed,
    };
}
