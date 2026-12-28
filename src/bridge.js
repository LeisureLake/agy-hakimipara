// Antigravity QQ 猫猫桥接主程序（纯装配层：通用 OneBot v11 ↔ Antigravity CLI & 客户端内嵌 Sidecar 服务）。
import { fallbackChannel } from './runtime-error-telemetry.js';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createPromptAuditStore } from './prompt-audit.js';
import { AgyApiClient } from './agy-client.js';
import { recoverMigration, } from './v5/migration-files.js';
import { CODE_ROOT, ensureRuntimeInitialized, resolveDataDir, } from './runtime-paths.js';
import { createBotPermissionsManager } from './bot-permissions.js';
import { createSilenceJudge, } from './silence-judge.js';
import { loadMonitor, } from './load-monitor.js';
import { createRuntimeMetrics, } from './runtime-metrics.js';
import { createSqliteMemoryEngine, sanitizeDisplayName } from './memory-sqlite.js';
import { resolveCachedGroupCard } from './memory/linked-groups.js';
import { proxyAwareFetch, } from './system-proxy.js';
import { parsePlatformKey, } from './platform-key.js';
import { evaluateScopedMcpAccess, isDefaultInternalSummaryOutput, } from './v2-hybrid-speedup.js';
import { SENSITIVE_RE, } from './sensitive.js';
import { sanitizeUntrustedText, } from './qq-model-view.js';
import { getImageDimensions, mimeFromBuffer } from './bridge/media-pipeline.js';
import { probeFfmpegExecutable, } from './voice-core.js';
import { DEFAULT_TTS_CONFIG, DOUBAO_TTS_VOICES, EDGE_TTS_VOICES, GOOGLECLOUD_TTS_VOICES, } from './v5/tts-core.js';
import { createBridgeRouter, } from './routes/index.js';
import { createStickerVectorIndex } from './sticker-vector-index.js';
import { ROLE_NAME_MAX, ROLE_CONTENT_MAX_BYTES, ROLE_INJECT_MAX_CHARS_DEFAULT, PRESET_NAMES, createRoleAndPresetFileManager } from './bridge/role-preset-files.js';
import { VALID_MODES, readJsonSafe, atomicWriteText, atomicWriteJson, SILENT_MARKER, isSilentMarker, isSendToolName, sanitizeRoleName, sleep, convKey, withTimeout, createBootstrapFsAndLockManager } from './bridge/bootstrap-fs-and-lock.js';
import { DSH_CONTROL_TIMEOUT_MS, BOUND_SESSION_ID_RE, APPROVE_WORDS, REJECT_WORDS, createConfigAndTokenGuard } from './bridge/config-and-token-guard.js';
import { createBiliPollRuntime } from './bridge/bili-poll-runtime.js';
import { createBiliAndReminderRuntime, assembleBiliAndReminderRuntime } from './bridge/bili-and-reminder-scheduler.js';
import { createContactsAndSessionRunner, assembleContactsAndSessionRunner } from './bridge/contacts-and-session-runner.js';
import { renderConsoleAuthHtml, handleConsoleDoctorRoutes, } from './bridge/console-shell.js';
import { createGroupMemberAndReplyResolver } from './bridge/group-member-reply-resolver.js';
import { createBotLoopGuard, } from './group-intelligence.js';
import { createAuditAndToolLogManager } from './bridge/audit-and-tool-log.js';
import { createWakePromptAndScheduler, assembleWakePromptAndScheduler } from './bridge/wake-prompt-and-scheduler.js';
import { createMuxAndNoticeRuntime, assembleMuxAndNoticeRuntime } from './bridge/mux-and-notice-runtime.js';
import { createSessionRegistry } from './bridge/session-registry.js';
import { createBridgeRuntimeOwnerState, startBridgeSidecarOwnerWatchdog, } from './bridge-lifecycle.js';
import { createBridgeStability, createWhaleWeChatBridgeInstance, assembleWhaleWeChatBridgeInstance, launchBridgeConsoleServer, bridgeShutdownHooks, createGracefulShutdownController } from './bridge/lifecycle-and-whale-wiring.js';
import { live, wireStores, wireBackend, wireIdentity } from './bridge/v5-bridge-bootstrap.js';
import { wireCompanion, wireDelivery, wireOutbound, wireMedia } from './bridge/v5-bridge-delivery.js';
import { wireSocial, wireNotices, wireInbound, wireTransport } from './bridge/v5-bridge-channels.js';
import { bindConsoleSettings, wireTools } from './bridge/v5-bridge-tools.js';
// Load the complete dependency graph without opening transports or initializing user data.
if (process.argv[2] === '--check-imports') {
  console.log('Bridge imports OK');
  process.exit(0);
}
for (const stream of [process.stdout, process.stderr]) {
  stream?.on?.('error', (err) => {
    if (err?.code === 'EPIPE' || err?.code === 'ERR_STREAM_DESTROYED') return;
    throw err;
  });
}
const startupDataDir = resolveDataDir();
recoverMigration(startupDataDir);
const RUNTIME_PATHS = ensureRuntimeInitialized(startupDataDir);
const ROOT = RUNTIME_PATHS.dataDir;
const PLUGIN_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(CODE_ROOT, 'package.json'), 'utf8'));
    return String(pkg?.version || '').trim() || '3.0.7';
  }
  catch {
    return '3.0.7';
  }
})();
const STATE_DIR = path.join(ROOT, 'state');
const STATE_FILE = path.join(STATE_DIR, 'sessions.json');
const ROLE_STATE_FILE = path.join(STATE_DIR, 'current-role.json');
const SLANG_FILE = path.join(STATE_DIR, 'slang.json');
const SLANG_SESSION_FILE = path.join(STATE_DIR, 'slang-session.json');
const SOCIAL_V2_FILE = path.join(STATE_DIR, 'social-v2.json');
const INITIAL_PROMPTS_FILE = path.join(STATE_DIR, 'initial-prompts.json');
const STICKER_FILE = path.join(STATE_DIR, 'stickers.json');
const SHARED_MEMORY_FILE = path.join(STATE_DIR, 'shared-memory.json');
const FEEDBACK_FILE = path.join(STATE_DIR, 'feedback.json');
const TOOL_LOG_FILE = path.join(STATE_DIR, 'tool-calls.jsonl');
const TOKEN_USAGE_FILE = path.join(STATE_DIR, 'token-usage.jsonl');
const ACTIVITY_LOG = path.join(STATE_DIR, 'qq-activity.log');
const BRIDGE_LOG = path.join(STATE_DIR, 'bridge.log');
let state = { sessions: {}, sessionPolicies: {} };
let stateDirHardened = null;
let roleInjectMaxChars = ROLE_INJECT_MAX_CHARS_DEFAULT;
let modelSelectionEpoch = 0;
let lateGetOwnerRoleFallbackContext = () => null;
const { getConsoleAssetVer, createCappedLogger, log, appendActivity, readActivityTail, loadOrCreateConsoleToken, loadOrCreateDesktopOwnerToken, hardenStateDirAcl, safeResolveAgyBinary, readRoleState, writeRoleState, resolveSessionRole, setSessionRoleOverride, loadState, saveState, getStateWritable, acquireLock, releaseLock, } = createBootstrapFsAndLockManager({
  ROOT, CODE_ROOT, PLUGIN_VERSION, STATE_DIR, STATE_FILE, ROLE_STATE_FILE, ACTIVITY_LOG, BRIDGE_LOG, getRolesDir: () => ROLES_DIR,
  canonicalV2Key: (k) => canonicalV2Key(k), getOwnerRoleFallbackContext: () => lateGetOwnerRoleFallbackContext(),
  redactSensitiveText: (t) => redactSensitiveText(t),
  setStateDirHardened: (v) => {
    stateDirHardened = v;
  },
  getState: () => state,
  setState: (s) => {
    state = s;
  },
});
const { ROLES_DIR, PRESET_BACKUP_DIR, roleFilePath, roleWarnings, roleSummaries, validateRoleName, validateRoleContent, readRoleContent, writeRoleContent, knownPresetName, catAgentsMdPath, readPresetPromptText, backupPresetFile, listPresetBackups, presetStatus, presetPromptWarnings, invalidateRolePresetCache, } = createRoleAndPresetFileManager({
  rootDir: ROOT, codeRoot: CODE_ROOT, stateDir: STATE_DIR, atomicWriteText, sanitizeRoleName: (raw) => sanitizeRoleName(raw),
  getRoleInjectMaxChars: () => roleInjectMaxChars,
});
let lateResolveOwnerWechatUid = () => '';
const { KNOWN_AGENT_TOKENS, CONVERSATION_TOKENS, EXTRA_PROTECTED_TOKENS, rememberAgentToken, forgetAgentToken, rememberProtectedCredential, hasKnownTokenFragment, redactSensitiveText, loadConfig, extractMediaFromSegments, matchesPlatformScopedList, allowed, canonicalV2Key, encodeSelfKey, } = createConfigAndTokenGuard({
  ROOT, safeResolveAgyBinary,
  setRoleInjectMaxChars: (v) => {
    roleInjectMaxChars = v;
  },
  resolveOwnerWechatUid: () => lateResolveOwnerWechatUid(), log,
});
// ── 主流程装配层 ────────────────────────────────────────────────────────────
let closeMemoryRuntime;
function lookupGroupName(memContactsCache, sessionKey) {
  const parsed = parsePlatformKey(sessionKey);
  if (!parsed || parsed.kind !== 'group') return '';
  const targetPlatform = parsed.platform === 'wechat' ? 'wechat' : 'qq';
  const groups = Array.isArray(memContactsCache?.groups) ? memContactsCache.groups : [];
  const hit = groups.find((g) => {
    if (!g) return false;
    const gp = g.platform === 'wechat' ? 'wechat' : 'qq';
    return gp === targetPlatform && String(g.group_id ?? g.id ?? '') === String(parsed.id);
  });
  const rawName = String(hit?.group_name ?? hit?.name ?? '').trim();
  return targetPlatform === 'wechat' ? rawName.replace(/^\[微信\]\s*/, '').trim() : rawName;
}
function shouldWelcomeGroupSession(resolveSessionWakeOverrideV2, welcomeCfg, key) {
  if (!welcomeCfg?.enabled) return;
  if (resolveSessionWakeOverrideV2(key)?.preset === 'at_only') return;
  return true;
}
function wireFiles() {
  return {
    lookupGroupName, shouldWelcomeGroupSession, mimeFromBuffer, getImageDimensions, loadConfig, STATE_DIR, hardenStateDirAcl, acquireLock, log, loadState, SLANG_FILE, STICKER_FILE, ROOT,
    rememberProtectedCredential, extractMediaFromSegments, SHARED_MEMORY_FILE, allowed, resolveSessionRole,
    readRoleState, readRoleContent, canonicalV2Key, hasKnownTokenFragment, appendActivity, TOKEN_USAGE_FILE,
    rememberAgentToken, saveState, KNOWN_AGENT_TOKENS, EXTRA_PROTECTED_TOKENS, redactSensitiveText,
    SLANG_SESSION_FILE, ROLES_DIR, ROLE_STATE_FILE, SOCIAL_V2_FILE, INITIAL_PROMPTS_FILE, FEEDBACK_FILE,
    TOOL_LOG_FILE, createCappedLogger, encodeSelfKey, writeRoleState, roleFilePath, loadOrCreateConsoleToken,
    loadOrCreateDesktopOwnerToken, PLUGIN_VERSION, ACTIVITY_LOG, CONVERSATION_TOKENS, PRESET_BACKUP_DIR,
    getConsoleAssetVer, getStateWritable, releaseLock, readActivityTail, backupPresetFile,
    invalidateRolePresetCache, catAgentsMdPath, forgetAgentToken, knownPresetName, listPresetBackups,
    presetPromptWarnings, presetStatus, readPresetPromptText, roleSummaries, roleWarnings, safeResolveAgyBinary,
    setSessionRoleOverride, validateRoleContent, validateRoleName, writeRoleContent, matchesPlatformScopedList,
    get state() { return state; }, set state(value) { state = value; },
    get lateResolveOwnerWechatUid() { return lateResolveOwnerWechatUid; }, set lateResolveOwnerWechatUid(value) { lateResolveOwnerWechatUid = value; },
    get closeMemoryRuntime() { return closeMemoryRuntime; }, set closeMemoryRuntime(value) { closeMemoryRuntime = value; },
    get roleInjectMaxChars() { return roleInjectMaxChars; }, set roleInjectMaxChars(value) { roleInjectMaxChars = value; },
    get lateGetOwnerRoleFallbackContext() { return lateGetOwnerRoleFallbackContext; }, set lateGetOwnerRoleFallbackContext(value) { lateGetOwnerRoleFallbackContext = value; },
    get modelSelectionEpoch() { return modelSelectionEpoch; }, set modelSelectionEpoch(value) { modelSelectionEpoch = value; },
    get stateDirHardened() { return stateDirHardened; }, set stateDirHardened(value) { stateDirHardened = value; },
  };
}
function wireMemory(ctx) {
  const { STATE_DIR, resolveSessionRole, log, } = ctx.files;
  const { slangWindows, slangExtractionCooldowns, slangSubmitTimes, feedbackTimes, turnNoticeTimes, wakeConfigMissCount, sessionPromises, promptQueues, pendingCarryoverReasons, genericWakeCounter, genericChannelLocks, pendingNcmEventByKey, messageMediaStore, seenForwardIds, activeTurnReadOnlyLeases, forwardMediaRefs, pendingWakeLeaseTimers, activeWaits, sessionTransportMap, pendingFactCheckByKey, pendingIdiomByKey, social, pendingWakeKeys, hostLookupUsedKeys, wakeConfigUpdatedKeys, markReadCalledKeys, reverse, collectors, pendingSendToolCalls, v2TurnStartAt, toolCallNames, modelAppliedSessions, sendToolSucceededSessions, turnLeaseNoted, seenMessageIds, cfg, memContactsCache, } = ctx.stores;
  const { resolveOwnerWechatUid, getResolvedIdentityLinks, resolveWechatUid, } = ctx.identity;
  const { api, } = ctx.backend;
  const factCheckAutoCooldown = new Map();
  const pendingFactCheckPrevCooldown = new Map();
  function rollbackFactCheckAutoCooldown(key, reason) {
    if (String(reason ?? '').split(':')[0] !== 'fact_check_auto') return;
    if (!pendingFactCheckPrevCooldown.has(key)) return;
    const prev = pendingFactCheckPrevCooldown.get(key);
    pendingFactCheckPrevCooldown.delete(key);
    if (prev !== undefined && Number.isFinite(prev) && prev > 0) {
      factCheckAutoCooldown.set(key, prev);
    }
    else {
      factCheckAutoCooldown.delete(key);
    }
  }
  function clearPendingFactCheckCooldown(key, reason) {
    if (String(reason ?? '').split(':')[0] === 'fact_check_auto') {
      pendingFactCheckPrevCooldown.delete(key);
    }
  }
  const botPermissions = createBotPermissionsManager({ stateDir: STATE_DIR, atomicWriteJson });
  const sessionRegistry = createSessionRegistry({
    byKeyMaps: [
      slangWindows,
      slangExtractionCooldowns,
      slangSubmitTimes,
      feedbackTimes,
      turnNoticeTimes,
      wakeConfigMissCount,
      sessionPromises,
      promptQueues,
      pendingCarryoverReasons,
      genericWakeCounter,
      genericChannelLocks,
      pendingNcmEventByKey,
      messageMediaStore,
      seenForwardIds,
      activeTurnReadOnlyLeases,
      forwardMediaRefs,
      { store: pendingWakeLeaseTimers, isTimerMap: true },
      { store: activeWaits, isWaitMap: true },
      { store: sessionTransportMap, isTransport: true },
      factCheckAutoCooldown,
      pendingFactCheckPrevCooldown,
      pendingFactCheckByKey,
      pendingIdiomByKey,
      social.states,
      social.recentMessages,
      social.pendingSummaries,
      social.silentContext,
    ],
    byKeySets: [pendingWakeKeys, hostLookupUsedKeys, wakeConfigUpdatedKeys, markReadCalledKeys],
    bySessionIdMaps: [
      reverse,
      collectors,
      pendingSendToolCalls,
      v2TurnStartAt,
      toolCallNames,
      modelAppliedSessions,
      social.silentTurns,
    ],
    bySessionIdSets: [sendToolSucceededSessions, turnLeaseNoted, social.exitingSessions],
    boundedStores: [
      { name: 'sessionTransportMap', store: sessionTransportMap, maxEntries: 2000 },
      { name: 'feedbackTimes', store: feedbackTimes, maxEntries: 2000 },
      { name: 'turnNoticeTimes', store: turnNoticeTimes, maxEntries: 2000 },
      { name: 'factCheckAutoCooldown', store: factCheckAutoCooldown, maxEntries: 2000 },
      { name: 'pendingFactCheckPrevCooldown', store: pendingFactCheckPrevCooldown, maxEntries: 1000 },
      { name: 'pendingFactCheckByKey', store: pendingFactCheckByKey, maxEntries: 1000 },
      { name: 'pendingIdiomByKey', store: pendingIdiomByKey, maxEntries: 1000 },
      { name: 'slangExtractionCooldowns', store: slangExtractionCooldowns, maxEntries: 2000 },
      { name: 'slangSubmitTimes', store: slangSubmitTimes, maxEntries: 2000 },
      { name: 'wakeConfigMissCount', store: wakeConfigMissCount, maxEntries: 2000 },
      { name: 'modelAppliedSessions', store: modelAppliedSessions, maxEntries: 2000 },
      { name: 'seenMessageIds', store: seenMessageIds, maxEntries: 8000 },
      { name: 'activeTurnReadOnlyLeases', store: activeTurnReadOnlyLeases, maxEntries: 2000 },
      { name: 'forwardMediaRefs', store: forwardMediaRefs, maxEntries: 2000 },
    ],
  });
  setInterval(() => {
    sessionRegistry.sweepBoundedStores();
  }, 300_000).unref?.();
  const silenceJudge = createSilenceJudge(cfg.socialV2?.silenceJudge);
  loadMonitor.enable(cfg.agy?.performance?.metrics !== false);
  const runtimeMetrics = createRuntimeMetrics();
  const promptAudit = createPromptAuditStore({ maxEntries: 40 });
  const lookupCachedFriendRemark = (plat, uid) => {
    const targetUid = String(uid || '').trim();
    if (!targetUid) return '';
    const pool = [
      ...(Array.isArray(memContactsCache?.friends) ? memContactsCache.friends : []),
      ...(Array.isArray(ctx.files.state?.contacts?.friends) ? ctx.files.state.contacts.friends : []),
    ];
    const hit = pool.find((f) => {
      if (!f) return false;
      const fp = f.platform === 'wechat' ? 'wechat' : 'qq';
      if (fp !== plat) return false;
      return String(f.id ?? f.user_id ?? '').trim() === targetUid;
    });
    return hit ? String(hit.remark || '').trim() : '';
  };
  let getCachedGroupMemberNameRef = null;
  const lookupCachedGroupCard = (uid, matched, rule) => resolveCachedGroupCard({
    uid, matched, rule, ...(getCachedGroupMemberNameRef ? { getCachedGroupMemberName: getCachedGroupMemberNameRef } : {}),
    friendPools: [memContactsCache.friends, ctx.files.state?.contacts?.friends ?? []],
  });
  const sqliteMemory = createSqliteMemoryEngine({
    stateDir: STATE_DIR, affectionConfig: cfg.socialV2?.affection, getOwnerQq: () => cfg.ownerQQ,
    getOwnerWechatId: () => resolveOwnerWechatUid(),
    getGrowthMood: () => {
      const snap = ctx.companion.companionState?.getSnapshot?.();
      return snap?.config?.moodEnabled ? snap.mood : null;
    },
    getIdentityLinks: () => getResolvedIdentityLinks({ includeUnresolved: false }), resolveWechatUid: (raw) => resolveWechatUid(raw),
    lookupFriendRemark: lookupCachedFriendRemark, lookupGroupCard: lookupCachedGroupCard,
    getMoodState: () => (typeof ctx.companion.companionState !== 'undefined' ? ctx.companion.companionState?.getState?.() : null),
    getRoleText: (sc) => ctx.social.roleHintForMode(sc), getRoleName: (sc) => resolveSessionRole(sc) || '', log,
  });
  const botLoopGuard = createBotLoopGuard();
  const stability = createBridgeStability({ sqliteMemory, log });
  ctx.files.closeMemoryRuntime = stability.close;
  api.setSqliteMemory?.(sqliteMemory);
  return {
    runtimeMetrics, sqliteMemory, botPermissions, promptAudit, botLoopGuard, rollbackFactCheckAutoCooldown,
    clearPendingFactCheckCooldown, silenceJudge, stability, sessionRegistry, factCheckAutoCooldown,
    pendingFactCheckPrevCooldown,
    get getCachedGroupMemberNameRef() { return getCachedGroupMemberNameRef; }, set getCachedGroupMemberNameRef(value) { getCachedGroupMemberNameRef = value; },
  };
}
function wireWake(ctx) {
  const { FEEDBACK_FILE, TOOL_LOG_FILE, createCappedLogger, redactSensitiveText, log, STATE_DIR, canonicalV2Key, allowed, resolveSessionRole, } = ctx.files;
  const { cfg, TURN_BUSY_LEASE_MS, MAX_SEEN_MESSAGE_IDS, socialV2, refImageStore, seenMessageIds, activeTurnReadOnlyLeases, hostLookupUsedKeys, activeWaits, ACTIVE_WAIT_LEASE_MS, pendingFactCheckByKey, pendingIdiomByKey, pendingNcmEventByKey, pendingWakeKeys, wakeConfigUpdatedKeys, markReadCalledKeys, wakeConfigMissCount, messageMediaStore, promptQueues, v2TurnStartAt, collectors, turnLeaseNoted, getBotForKey, getSocialV2State, pendingSendToolCalls, } = ctx.stores;
  const { semanticAux, runtimeDb, companionState, agyDailySchedule, groupStyleManager, ncmTogether, } = ctx.companion;
  const { sqliteMemory, botPermissions, rollbackFactCheckAutoCooldown, clearPendingFactCheckCooldown, } = ctx.memory;
  const { observeIncomingSlangReactionV2, ownerProactiveScheduler, rememberSeenForwardIds, onOwnerPrivateIncomingV2, desktopPetRuntime, resolveSessionWakeOverrideV2, confirmedSlangListV2, extractContextQueryV2, formatMemoryV2, ensureOwnerProactiveState, ensureWakeableV2, scheduleOwnerProactiveV2, clearOwnerAlarmTimers, } = ctx.social;
  const { sharedMemory, isOwnerQqSessionKey, isOwnerChatSessionKey, isOwnerPrivateSessionKey, isOwnerUser, resolveLinkedPeer, getOwnerInteropContext, isOwnerWechatSessionKey, v2ToolEnabled, ownerContext, } = ctx.identity;
  const { extensionManager, isAgyBackend, api, } = ctx.backend;
  const { selfRefShownSessions, getVisibleStickerEntries, resolveSelfAvatarPath, } = ctx.media;
  const { captureSendGuard, getSelfNickCandidates, roleForWake, resolveSessionPromptHintsV2, formatParticipationV2, deliverPrompt, sendChains, sendChainKey, prewarmWakeTransport, prewarmWakeInputs, } = ctx.outbound;
  const { saveSocialV2State, appendSocialV2PokeImpl, isGroupMutedNow, hasAtAllWithoutExplicitSelf, isDirectedAtAi, selfIdentityTextV2, replyTimingV2, formatInitialPromptV2, buildTimeSenseLine, wakeReasonSeq, findV2MessageBySeq, } = ctx.notices;
  const { isSessionAllowedInCurrentMode, armPendingWakeLease, disarmPendingWakeLease, clearAllPendingWakeLeases, queued, } = ctx.delivery;
  const { readFeedbackEntries, appendFeedbackEntry, readToolLog, appendToolLog, sanitizeToolArgs } = createAuditAndToolLogManager({
    feedbackFile: FEEDBACK_FILE, toolLogFile: TOOL_LOG_FILE, readJsonSafe, atomicWriteJson, createCappedLogger, redactSensitiveText, log,
  });
  const stickerVectorIndex = (ctx.media.stickerVectorIndexRef = createStickerVectorIndex({
    stateDir: STATE_DIR, getCfg: () => cfg, semanticAux, log,
  }));
  const wakeServices = {
    STATE_DIR, TURN_BUSY_LEASE_MS, MAX_SEEN_MESSAGE_IDS, cfg, socialV2, sqliteMemory, runtimeDb, observeIncomingSlangReactionV2, sharedMemory,
    refImageStore, companionState, agyDailySchedule, groupStyleManager, ncmTogether, semanticAux, stickerVectorIndex, extensionManager,
    ownerProactiveScheduler,
  };
  const wakeTurnState = {
    seenMessageIds, selfRefShownSessions, activeTurnReadOnlyLeases, hostLookupUsedKeys, activeWaits,
    ACTIVE_WAIT_LEASE_MS, pendingFactCheckByKey, pendingIdiomByKey, pendingNcmEventByKey, pendingWakeKeys, wakeConfigUpdatedKeys,
    markReadCalledKeys, wakeConfigMissCount, messageMediaStore, promptQueues, v2TurnStartAt, collectors, turnLeaseNoted,
  };
  const wakeIdentity = {
    botPermissions,
    captureSendGuard, getBotForKey: (k) => getBotForKey(k), getState: () => ctx.files.state, getCurrentMode: () => ctx.stores.currentMode,
    getSelfUserId: () => ctx.stores.selfUserId, getStickerEntries: () => ctx.stores.stickerEntries, canonicalV2Key, allowed, isOwnerQqSessionKey,
    isOwnerChatSessionKey, isOwnerPrivateSessionKey, isOwnerUser, resolveLinkedPeer, getOwnerInteropContext,
  };
  const wakeIntake = {
    getSocialV2State,
    saveSocialV2State, rememberSeenForwardIds, onOwnerPrivateIncomingV2: (k, st, ...args) => onOwnerPrivateIncomingV2(k, live(st), ...args),
    onOwnerCrossChannelBubble: (k, dir, txt) => {
      if (isOwnerQqSessionKey(k))
        desktopPetRuntime?.notifyCrossChannelOwnerMessage?.({
          channel: 'qq', sourceKey: k, direction: dir, text: txt,
        });
      else if (isOwnerWechatSessionKey(k))
        desktopPetRuntime?.notifyCrossChannelOwnerMessage?.({
          channel: 'wechat', sourceKey: k, direction: dir, text: txt,
        });
    },
    appendSocialV2PokeImpl, isGroupMutedNow, hasAtAllWithoutExplicitSelf, resolveSessionWakeOverrideV2, getSelfNickCandidates, isDirectedAtAi,
    confirmedSlangListV2, isCliProcessIdentityBound: () => ctx.contacts.isCliProcessIdentityBound(),
  };
  const promptFormatting = {
    resolveSessionRole: (key) => resolveSessionRole(key) ?? '', roleForWake, selfIdentityTextV2,
    extractContextQueryV2: (st, ...args) => extractContextQueryV2(live(st), ...args),
    formatMemoryV2: (st, ...args) => formatMemoryV2(live(st), ...args), resolveSessionPromptHintsV2,
    formatParticipationV2: (st, ...args) => formatParticipationV2(live(st), ...args), getVisibleStickerEntries, v2ToolEnabled,
    replyTimingV2: (st, ...args) => replyTimingV2(live(st), ...args), formatInitialPromptV2,
    buildTimeSenseLine: (st, ...args) => buildTimeSenseLine(live(st), ...args),
    ensureOwnerProactiveState: (st, ...args) => ensureOwnerProactiveState(live(st), ...args),
  };
  const wakeDispatch = {
    wakeReasonSeq: (reason) => wakeReasonSeq(reason) ?? 0,
    findV2MessageBySeq: (st, ...args) => findV2MessageBySeq(live(st), ...args),
    rollbackFactCheckAutoCooldown, clearPendingFactCheckCooldown, isSessionAllowedInCurrentMode, armPendingWakeLease, disarmPendingWakeLease,
    clearAllPendingWakeLeases, deliverPrompt, ensureWakeableV2: (st, ...args) => ensureWakeableV2(live(st), ...args), resolveSelfAvatarPath,
    scheduleOwnerProactiveV2, clearOwnerAlarmTimers: (st, ...args) => clearOwnerAlarmTimers(live(st), ...args),
    isIdleAgyGroup: (key) => isAgyBackend &&
      ctx.stores.dshReady &&
      !queued.has(key) &&
      !ctx.stores.pending.has(key) &&
      !sendChains.has(sendChainKey(key)) &&
      !pendingSendToolCalls.get(ctx.files.state.sessions[key])?.size &&
      api.isIdleFixedBackendSession(ctx.files.state.sessions[key]),
    prewarmWakeTransport, prewarmWakeInputs: (k, r, st, t) => prewarmWakeInputs(k, r, live(st), t), ownerContext,
    prewarmSessionForWake: (targetKey) => {
      if (!isAgyBackend || !ctx.stores.dshReady || cfg.socialV2?.fastPath?.debouncePrewarm === false) return;
      void (async () => {
        try {
          const { ensureSession } = ctx.contacts;
          const sid = await ensureSession(targetKey);
          if (sid && typeof api.prewarmSessionForUpcomingTurn === 'function') {
            api.prewarmSessionForUpcomingTurn(sid, { reason: 'debounce_prewarm' });
          }
        }
        catch (cause) {
          fallbackChannel.publish('bridge:fallback:prewarmSessionForWake.ensureSession', cause);
        }
      })();
    },
    log,
  };
  const { appendSocialV2Message, appendSocialV2Poke, evaluateWakeTriggerV2, buildV2TargetTokenHeader, compressPrivateSessionSummaryV2, buildWakePromptV2, buildWakeReminderPromptV2, sendWakePromptV2, cancelReplyCheckV2, scheduleReplyCheckV2, isConversationBusyV2, isDirectedWakeReason, isTimerWakeReason, extendPendingMessageMergeV2, scheduleWakeV2, replayPendingWakeReasonsV2, setupSleepTimerV2, cancelProactiveCheckV2, proactiveTargetEnabled, syncProactiveTimersV2, scheduleProactiveCheckV2, runFriendProactiveCheckNowV2, clearSocialV2Timers, clearAllSocialV2Timers, } = assembleWakePromptAndScheduler({
    wakeServices,
    wakeTurnState,
    wakeIdentity,
    wakeIntake,
    promptFormatting,
    wakeDispatch,
  });
  return {
    compressPrivateSessionSummaryV2, sendWakePromptV2, clearSocialV2Timers, setupSleepTimerV2, syncProactiveTimersV2,
    clearAllSocialV2Timers, proactiveTargetEnabled, buildWakePromptV2, cancelProactiveCheckV2, cancelReplyCheckV2,
    scheduleReplyCheckV2, scheduleProactiveCheckV2, isConversationBusyV2, appendSocialV2Message, scheduleWakeV2,
    buildV2TargetTokenHeader, stickerVectorIndex, appendFeedbackEntry, readFeedbackEntries, readToolLog,
    runFriendProactiveCheckNowV2, evaluateWakeTriggerV2, isDirectedWakeReason, extendPendingMessageMergeV2,
    appendSocialV2Poke, sanitizeToolArgs, appendToolLog, buildWakeReminderPromptV2, replayPendingWakeReasonsV2,
    isTimerWakeReason,
  };
}
function wireWhaleAdapter(ctx, applyContactsSnapshot, ensureChatModel) {
  const { appendActivity, log, resolveSessionRole, STATE_DIR, hasKnownTokenFragment, allowed, readRoleState, writeRoleState, readRoleContent, roleFilePath, rememberProtectedCredential } = ctx.files;
  const { cfg, socialV2, wechatEntityIds, getSocialV2State, sessionTransportMap, wechatHealth, memContactsCache, genericChannelLocks, genericWakeCounter, learnerSessions, learnerCollectors, seenForwardIds } = ctx.stores;
  const { sharedMemory, reminderStore, trpgStore, repeatChain, isOwnerUser, isOwnerWechatSessionKey, getOwnerInteropContext } = ctx.identity;
  const { getVisibleStickerEntries, getStickerImageData, readStickerImageBuffer, rememberSelfSentMessageId } = ctx.media;
  const { api, isAgyBackend, extensionManager, toModelMedia } = ctx.backend;
  const { sqliteMemory, silenceJudge } = ctx.memory;
  const { companionState, agyDailySchedule, semanticAux } = ctx.companion;
  const { redactKnownTokensOnly } = ctx.outbound;
  const { resolveSessionWakeOverrideV2, desktopPetRuntime, waitLearnerTurn, confirmedSlangListV2 } = ctx.social;
  const { saveSocialV2State } = ctx.notices;
  const whaleState = {
    STATE_DIR, getCfg: () => cfg, getCurrentMode: () => ctx.stores.currentMode, getDshReady: () => ctx.stores.dshReady, getIsAgyBackend: () => isAgyBackend,
    getApi: () => api, getSocialV2: () => socialV2, getSocialV2State, saveSocialV2State, sqliteMemory, sharedMemory, companionState,
    agyDailySchedule, silenceJudge, reminderStore, trpgStore, repeatChain, resolveSessionWakeOverride: resolveSessionWakeOverrideV2,
    extensionManager,
  };
  const whaleIdentity = {
    wechatHealth, wechatEntityIds, sessionTransportMap, memContactsCache, applyContactsSnapshot, allowed, isOwnerUser,
    isOwnerWechatSessionKey, getOwnerInteropContext, desktopPetRuntime,
  };
  const whaleRoles = {
    resolveSessionRole, readRoleState, writeRoleState, readRoleContent,
    roleFilePath, sanitizeRoleName, getRoleInjectMaxChars: () => ctx.files.roleInjectMaxChars,
  };
  const whaleTools = {
    genericChannelLocks, genericWakeCounter, learnerSessions,
    learnerCollectors, waitLearnerTurn: (...a) => waitLearnerTurn(...a), ensureChatModel: (...a) => ensureChatModel(...a),
    getStickerImageData, readStickerImageBuffer, getVisibleStickerEntries, getStickerEntries: () => ctx.stores.stickerEntries,
    confirmedSlangListV2: (...a) => confirmedSlangListV2(...a), toModelMedia, semanticAux,
  };
  const whaleAudit = {
    sanitizeDisplayName, sanitizeUntrustedText,
    hasKnownTokenFragment, redactKnownTokensOnly, rememberProtectedCredential, seenForwardIds, rememberSelfSentMessageId, appendActivity, log,
  };
  ctx.stores.whaleWechatAdapter = assembleWhaleWeChatBridgeInstance({
    whaleState,
    whaleIdentity,
    whaleRoles,
    whaleTools,
    whaleAudit,
  });
  globalThis.__qqCatStopWhaleWechat = () => ctx.stores.whaleWechatAdapter?.stopAll?.();
}
function wireContacts(ctx) {
  const { STICKER_FILE, appendActivity, log, rememberAgentToken, resolveSessionRole, canonicalV2Key, ROOT, STATE_DIR, encodeSelfKey, saveState, hasKnownTokenFragment, redactSensitiveText } = ctx.files;
  const { USER_STICKERS_DIR, BUILTIN_STICKERS_DIR, cfg, biliRuntime, socialV2, onebotHealth, qqEntityIds, wechatEntityIds, pendingCarryoverReasons, getSocialV2State, activeTurnReadOnlyLeases, CONTACTS_CACHE_FILE, WECHAT_ID_MAP_FILE, reverse, sessionPromises, modelAppliedSessions, sessionTransportMap, wechatHealth, memContactsCache } = ctx.stores;
  const { biliClient, sharedMemory, reminderStore, isOwnerBiliSessionKey, v2ToolEnabled, ownerContext, resolveOwnerWechatUid } = ctx.identity;
  const { mergeLocalStickersIntoLibrary, getVisibleStickerEntries } = ctx.media;
  const { api, isAgyBackend } = ctx.backend;
  const { sqliteMemory } = ctx.memory;
  const { companionState } = ctx.companion;
  const { isSessionAllowedInCurrentMode, resolvePresetName, modePreset, sessionPolicy, isCurrentSession, retireSession } = ctx.delivery;
  const { buildV2TargetTokenHeader } = ctx.wake;
  const { deliverPrompt, currentRoleHintV2, roleForWake, shouldAuditKey, sendToQQ } = ctx.outbound;
  const { currentRoleHint, triggerOwnerStartupProactiveCheckV2 } = ctx.social;
  const { selfIdentityTextV2 } = ctx.notices;
  // ── B站巡检、持久化提醒、OneBot 健康监测与联系人/会话运行器 ───────────────
  const { recordBiliCommentTarget, getAllowedBiliMids, resolveBiliStickerFilePath, runBiliPollTickImpl, scheduleBiliWatch: scheduleBiliWatchImpl, } = createBiliPollRuntime({
    STICKER_FILE, USER_STICKERS_DIR, BUILTIN_STICKERS_DIR, getCfg: () => cfg, biliRuntime, biliClient,
    getStickerEntries: () => ctx.stores.stickerEntries, mergeLocalStickersIntoLibrary, getVisibleStickerEntries,
    triggerBiliRoamShare: (...a) => triggerBiliRoamShare(...a), dispatchBiliWakePrompt: (...a) => dispatchBiliWakePrompt(...a),
    appendActivity, log,
  });
  const reminderStores = {
    cfg, api, isAgyBackend, socialV2, sqliteMemory, biliRuntime, biliClient, companionState, sharedMemory, reminderStore, onebotHealth,
    qqEntityIds, wechatEntityIds, pendingCarryoverReasons,
  };
  const reminderChannels = {
    getBot: () => ctx.stores.bot, getDshReady: () => ctx.stores.dshReady, getCurrentMode: () => ctx.stores.currentMode,
    getSelfUserId: () => ctx.stores.selfUserId, getSelfDisplayName: () => ctx.stores.selfDisplayName, rememberAgentToken, recordBiliCommentTarget,
    runBiliPollTickImpl, scheduleBiliWatchImpl, isSessionAllowedInCurrentMode, getSocialV2State, buildV2TargetTokenHeader, deliverPrompt,
  };
  const reminderPolicy = {
    resolvePresetName, currentRoleHintV2, isOwnerBiliSessionKey, ensureChatModel: (...a) => ensureChatModel(...a), v2ToolEnabled,
    resolveSessionRole, roleForWake, currentRoleHint, selfIdentityTextV2, noteReceiveHealth: (...a) => noteReceiveHealth(...a),
    activeTurnReadOnlyLeases, canonicalV2Key, ownerContext, appendActivity, log,
  };
  const { getGroupRecentMessagesForStyle, isCliProcessIdentityBound, getBiliSessionToken, triggerBiliRoamShare, dispatchBiliWakePrompt, scheduleBiliWatch, triggerReminderNow, scheduleReminderWatch, onebotHealthSnapshot, reportOnebotHealth, pollOnebotStatus, startOnebotWatch, } = assembleBiliAndReminderRuntime({
    reminderStores,
    reminderChannels,
    reminderPolicy,
  });
  const contactPaths = {
    ROOT, CODE_ROOT, STATE_DIR, CONTACTS_CACHE_FILE, WECHAT_ID_MAP_FILE, DSH_CONTROL_TIMEOUT_MS, BOUND_SESSION_ID_RE,
  };
  const contactRuntime = {
    getCfg: () => cfg,
    getState: () => ctx.files.state, getApi: () => api, getBot: () => ctx.stores.bot, getWechatBot: () => ctx.stores.wechatBot, getWechatLauncher: () => ctx.stores.wechatLauncher,
    getWhaleWechatAdapter: () => ctx.stores.whaleWechatAdapter,
    getConsoleServerRef: () => ctx.stores.consoleServerRef,
    getCurrentMode: () => ctx.stores.currentMode, getDshPresetIds: () => ctx.stores.dshPresetIds, getSessionEpoch: () => ctx.stores.sessionEpoch,
    getModelSelectionEpoch: () => ctx.files.modelSelectionEpoch, getSocialV2: () => socialV2,
  };
  const contactState = {
    sqliteMemory, reverse, sessionPromises,
    modelAppliedSessions, sessionTransportMap, qqEntityIds, wechatEntityIds, wechatHealth, onebotHealth, memContactsCache,
  };
  const contactPolicy = {
    readJsonSafe,
    atomicWriteJson, withTimeout, encodeSelfKey, modePreset, sessionPolicy, isSessionAllowedInCurrentMode, isCurrentSession, retireSession,
    saveState, hasKnownTokenFragment, redactSensitiveText, shouldAuditKey,
  };
  const contactHandlers = {
    sendToQQ,
    handleIncoming: (kind, id, event, config) => ctx.inbound.handleIncoming(kind, id, event, config),
    resolveOwnerWechatUid,
    onWechatConnected: () => {
      triggerOwnerStartupProactiveCheckV2('wechat_connected');
    },
    sleep, appendActivity, log,
  };
  const { resolveSessionPlatform, isWechatKey, getBotForKey: resolveChannelBot, resolveWechatLauncherConfig, wechatHealthSnapshot, noteUpstreamPacket, noteReceiveHealth, applyContactsSnapshotImpl, seedContactsCacheFromDiskImpl, getContactsCacheControls, setContactsCachePaused, dismissFriendProfile, undismissFriendProfile, getMemContactsCached, ensureMissingGroupNames, resolveSessionDisplayMetaImpl, buildLiveSessionDisplayPayloadImpl, getBiliShareCandidates, auditAndSend, ensureChatModel, ensureSession, attachWechatBotDispatch, } = assembleContactsAndSessionRunner({
    contactPaths,
    contactRuntime,
    contactState,
    contactPolicy,
    contactHandlers,
  });
  function applyContactsSnapshot(opts = {}) {
    return applyContactsSnapshotImpl(opts);
  }
  function seedContactsCacheFromDisk() {
    return seedContactsCacheFromDiskImpl();
  }
  wireWhaleAdapter(ctx, applyContactsSnapshot, ensureChatModel);
  return {
    resolveChannelBot, getBiliSessionToken, ensureChatModel, isWechatKey, ensureSession, auditAndSend,
    resolveSessionPlatform, seedContactsCacheFromDisk, isCliProcessIdentityBound, resolveSessionDisplayMetaImpl,
    buildLiveSessionDisplayPayloadImpl, getMemContactsCached, getContactsCacheControls, setContactsCachePaused,
    dismissFriendProfile, undismissFriendProfile, getAllowedBiliMids, getGroupRecentMessagesForStyle,
    getBiliShareCandidates, scheduleBiliWatch, triggerBiliRoamShare, resolveBiliStickerFilePath,
    onebotHealthSnapshot, wechatHealthSnapshot, applyContactsSnapshot, resolveWechatLauncherConfig,
    dispatchBiliWakePrompt, ensureMissingGroupNames, triggerReminderNow, noteUpstreamPacket, noteReceiveHealth,
    reportOnebotHealth, pollOnebotStatus, attachWechatBotDispatch, startOnebotWatch, scheduleReminderWatch,
  };
}
function wireConsole(ctx) {
  const { stability, sqliteMemory, sessionRegistry, } = ctx.memory;
  const { cfg, reverse, v2TurnStartAt, learnerCollectors, biliRuntime, memContactsCache, socialV2, getSocialV2State, genericChannelLocks, learnerSessions, USER_STICKERS_DIR, BUILTIN_STICKERS_DIR, ACTIVE_WAIT_LEASE_MS, ROLE_SNAPSHOTS_DIR, wechatHealth, onebotHealth, } = ctx.stores;
  const { STATE_DIR, loadOrCreateConsoleToken, loadOrCreateDesktopOwnerToken, rememberProtectedCredential, resolveSessionRole, readRoleState, allowed, appendActivity, log, PLUGIN_VERSION, ROOT, ACTIVITY_LOG, CONVERSATION_TOKENS, FEEDBACK_FILE, KNOWN_AGENT_TOKENS, PRESET_BACKUP_DIR, SOCIAL_V2_FILE, TOOL_LOG_FILE, getConsoleAssetVer, getStateWritable, } = ctx.files;
  const { hasActiveSemanticAuxTurns, companionState, agyDailySchedule, } = ctx.companion;
  const { isOwnerChatSessionKey, isOwnerBiliSessionKey, ownerContext, sharedMemory, isOwnerPrivateSessionKey, getOwnerInteropContext, } = ctx.identity;
  const { resolveSessionDisplayMetaImpl, buildLiveSessionDisplayPayloadImpl, ensureChatModel, } = ctx.contacts;
  const { isAgyBackend, api, MAX_MEDIA_COUNT, MAX_MEDIA_PIXELS, } = ctx.backend;
  const { saveSocialV2State, } = ctx.notices;
  const { waitLearnerTurn, WAKE_TRIGGER_KEYS, desktopPetRuntime, } = ctx.social;
  const { currentRoleHintV2, redactKnownTokensOnly, } = ctx.outbound;
  const { VoiceRateLimitError, } = ctx.media;
  const { remoteTaskRunner, } = ctx.inbound;
  const consoleSettings = bindConsoleSettings(ctx);
  function startConsoleServer() {
    const consoleAccess = {
      stability, cfg, STATE_DIR, loadOrCreateConsoleToken, loadOrCreateDesktopOwnerToken, rememberProtectedCredential,
    };
    const consoleActivity = {
      findSocialV2StateReadOnly: ctx.stores.findSocialV2StateReadOnly, reverse, getState: () => ctx.files.state, hasActiveSemanticAuxTurns, v2TurnStartAt, learnerCollectors, biliRuntime,
      isOwnerChatSessionKey, isOwnerBiliSessionKey, memContactsCache, resolveSessionDisplayMetaImpl, buildLiveSessionDisplayPayloadImpl,
    };
    const consoleState = {
      getDshReady: () => ctx.stores.dshReady, getIsAgyBackend: () => isAgyBackend, getApi: () => api, getSocialV2: () => socialV2, ownerContext,
      getSocialV2State, saveSocialV2State, sqliteMemory, sharedMemory, companionState, agyDailySchedule, genericChannelLocks, learnerSessions,
      waitLearnerTurn: (...a) => waitLearnerTurn(...a), ensureChatModel: (...a) => ensureChatModel(...a),
    };
    const consoleIdentity = {
      currentRoleHintV2: (...a) => currentRoleHintV2(...a), resolveSessionRole, readRoleState, getSelfUserId: () => ctx.stores.selfUserId,
      getSelfDisplayName: () => ctx.stores.selfDisplayName, allowed, isOwnerPrivateSessionKey, getOwnerInteropContext, sanitizeUntrustedText,
      redactKnownTokensOnly, appendActivity, log,
    };
    const consolePaths = {
      PLUGIN_VERSION, ROOT, CODE_ROOT, STATE_DIR, USER_STICKERS_DIR, BUILTIN_STICKERS_DIR, ACTIVE_WAIT_LEASE_MS, ACTIVITY_LOG,
      CONVERSATION_TOKENS, DSH_CONTROL_TIMEOUT_MS, FEEDBACK_FILE, KNOWN_AGENT_TOKENS, MAX_MEDIA_COUNT, MAX_MEDIA_PIXELS, PRESET_BACKUP_DIR,
      PRESET_NAMES, ROLE_CONTENT_MAX_BYTES, ROLE_NAME_MAX, ROLE_SNAPSHOTS_DIR, SOCIAL_V2_FILE, TOOL_LOG_FILE, VALID_MODES,
    };
    const consoleProviders = {
      VoiceRateLimitError, WAKE_TRIGGER_KEYS, EDGE_TTS_VOICES, DOUBAO_TTS_VOICES, GOOGLECLOUD_TTS_VOICES, DEFAULT_TTS_CONFIG, SENSITIVE_RE,
      remoteTaskRunner, joinRequestManager: ctx.stores.joinRequestManager, sessionRegistry, desktopPetRuntime, genericChannelLocks, learnerSessions, learnerCollectors,
      waitLearnerTurn: (...a) => waitLearnerTurn(...a), ensureChatModel: (...a) => ensureChatModel(...a),
    };
    const consoleRoutes = {
      fetchImpl: proxyAwareFetch,
      proxyAwareFetch, createBridgeRouter, handleConsoleDoctorRoutes, evaluateScopedMcpAccess, probeFfmpegExecutable, renderConsoleAuthHtml,
      getConsoleAssetVer,
    };
    const consoleClients = {
      getCfg: () => cfg, getState: () => ctx.files.state,
      setState: (v) => {
        ctx.files.state = v;
      },
      getStateWritable, getStateDirHardened: () => ctx.files.stateDirHardened,
      setStateDirHardened: (v) => {
        ctx.files.stateDirHardened = v;
      },
      getApi: () => api, getIsAgyBackend: () => isAgyBackend, getBot: () => ctx.stores.bot, getWechatBot: () => ctx.stores.wechatBot,
      getWechatLauncher: () => ctx.stores.wechatLauncher, wechatHealth, onebotHealth,
    };
    return launchBridgeConsoleServer({
      consoleAccess,
      consoleActivity,
      consoleState,
      consoleIdentity,
      bindings: { runtimeParams: {
          ...consolePaths, ...consoleProviders, ...consoleRoutes, ...consoleClients,
          ...consoleSettings(), ...wireTools(ctx),
          sendBiliDigestForwardV2: ctx.media.sendBiliDigestForwardV2,
        } },
    });
  }
  return startConsoleServer;
}
function wireHistory(ctx) {
  const { socialV2Persistence, loadInitialPrompts, } = ctx.notices;
  const { cfg, socialV2, } = ctx.stores;
  const { sqliteMemory, } = ctx.memory;
  const { log, } = ctx.files;
  function loadSocialV2State() {
    return socialV2Persistence.loadSocialV2State();
  }
  loadSocialV2State();
  if (cfg.socialV2?.memoryV2?.enabled !== false) {
    try {
      const bf = sqliteMemory.backfillFromSocialV2(socialV2.conversations);
      if (!bf.skipped && (bf.eventsAdded || bf.profilesAdded || bf.factsAdded)) {
        log(`[memory-sqlite] 已从存量 social-v2 自动回填历史记忆: 事件=${bf.eventsAdded}, 事实=${bf.factsAdded}, 画像=${bf.profilesAdded}`);
      }
    }
    catch (bfErr) {
      log(`[memory-sqlite] 历史记忆回填异常: ${bfErr instanceof Error ? bfErr.message : bfErr}`);
    }
  }
  loadInitialPrompts();
}
function wireMux(ctx) {
  const { companionState, elasticRollover, } = ctx.companion;
  const { ROOT, canonicalV2Key, hasKnownTokenFragment, redactSensitiveText, appendActivity, log, } = ctx.files;
  const { isOwnerChatSessionKey, factCheckStore, v2SessionAllowed, v2ToolEnabled, ownerContext, } = ctx.identity;
  const { SILENT_TURN_TIMEOUT_MS, cfg, social, socialV2, reverse, collectors, v2TurnStartAt, turnLeaseNoted, sendToolSucceededSessions, pendingSendToolCalls, toolCallNames, learnerSessions, learnerCollectors, learnerWaiters, biliRuntime, messageMediaStore, seenForwardIds, markReadCalledKeys, wakeConfigUpdatedKeys, wakeConfigMissCount, pendingWakeKeys, activeTurnReadOnlyLeases, hostLookupUsedKeys, activeWaits, pendingFactCheckByKey, getSocialV2State, modelAppliedSessions, } = ctx.stores;
  const { api, isAgyBackend, } = ctx.backend;
  const { getVisibleStickerEntries, sendBurstToQQ, planSocialTimeline, sendStickerV2, sendFastPokeV2, speakVoiceV2, prewarmAutoVoiceV2, computeGapsV2, sendMessagesV2, } = ctx.media;
  const { replyInfoCache, saveSocialV2State, readThroughSeqV2, requestedReadThroughSeqV2, acknowledgeMessagesV2, resolveReplyTargetV2, recordSentMessagesV2, isSocialEnabled, socialState, } = ctx.notices;
  const { sqliteMemory, botPermissions, sessionRegistry, runtimeMetrics, } = ctx.memory;
  const { sendToQQ, lastSendSucceeded, shouldBlockSilentReply, shouldAuditKey, deliverPrompt, reportTurnFailure, } = ctx.outbound;
  const { markTurnStarted, markTurnDelivered, refreshMode, refreshPresetList, reconcileSessionPolicies, handleSessionSnapshot, recordSessionUsage, isCurrentSession, armPendingWakeLease, disarmPendingWakeLease, clearAllPendingWakeLeases, } = ctx.delivery;
  const { sanitizeToolArgs, appendToolLog, cancelReplyCheckV2, scheduleReplyCheckV2, buildWakeReminderPromptV2, replayPendingWakeReasonsV2, isTimerWakeReason, } = ctx.wake;
  const { isSleepingConfigV2, preSleepWaitBlockedV2, ensureWakeableV2, defaultWakeConfigV2, onOwnerProactiveTurnEndedV2, onOwnerRawSleepTagV2, } = ctx.social;
  const muxConfig = {
    companionState, ROOT, isOwnerChatSessionKey, APPROVE_WORDS, REJECT_WORDS, DSH_CONTROL_TIMEOUT_MS, SILENT_TURN_TIMEOUT_MS, SILENT_MARKER,
    getCfg: () => cfg, getState: () => ctx.files.state, getApi: () => api, getIsAgyBackend: () => isAgyBackend, getCurrentMode: () => ctx.stores.currentMode,
    getSocial: () => social, getSocialV2: () => socialV2, getSlangEntries: () => ctx.stores.slangEntries, getStickerEntries: () => ctx.stores.stickerEntries,
    getVisibleStickerEntries,
  };
  const muxTurnState = {
    reverse, pending: ctx.stores.pending, collectors, v2TurnStartAt, turnLeaseNoted, sendToolSucceededSessions, pendingSendToolCalls,
    toolCallNames, learnerSessions, learnerCollectors, learnerWaiters, biliRuntime, replyInfoCache, messageMediaStore, seenForwardIds,
    markReadCalledKeys, wakeConfigUpdatedKeys, wakeConfigMissCount, pendingWakeKeys, activeTurnReadOnlyLeases, hostLookupUsedKeys,
    activeWaits,
  };
  const muxServices = {
    sqliteMemory, elasticRollover, botPermissions, sessionRegistry, factCheckStore, pendingFactCheckByKey, runtimeMetrics,
    withTimeout, convKey, canonicalV2Key, saveSocialV2State, getSocialV2State,
  };
  const muxDelivery = {
    sendToQQ, sendBurstToQQ, planSocialTimeline,
    lastSendSucceeded, markTurnStarted, markTurnDelivered, refreshMode, refreshPresetList, reconcileSessionPolicies, handleSessionSnapshot,
    recordSessionUsage, isCurrentSession,
  };
  const muxPolicy = {
    isSendToolName, sanitizeToolArgs, appendToolLog, v2SessionAllowed, v2ToolEnabled,
    shouldBlockSilentReply, shouldAuditKey, hasKnownTokenFragment, redactSensitiveText, isSleepingConfigV2,
    preSleepWaitBlockedV2: (st, ...args) => preSleepWaitBlockedV2(live(st), ...args),
  };
  const muxReplies = {
    readThroughSeqV2: (st, ...args) => readThroughSeqV2(live(st), ...args),
    requestedReadThroughSeqV2: (st, opts, strict) => requestedReadThroughSeqV2(live(st), opts, strict) ?? 0,
    acknowledgeMessagesV2: (st, ...args) => acknowledgeMessagesV2(live(st), ...args),
    ensureWakeableV2: (st, ...args) => ensureWakeableV2(live(st), ...args), cancelReplyCheckV2, scheduleReplyCheckV2, resolveReplyTargetV2,
    sendStickerV2, sendFastPokeV2, speakVoiceV2, prewarmAutoVoiceV2, computeGapsV2, sendMessagesV2, recordSentMessagesV2,
  };
  const muxLifecycle = {
    armPendingWakeLease, disarmPendingWakeLease, clearAllPendingWakeLeases, deliverPrompt, buildWakeReminderPromptV2,
    defaultWakeConfigV2: (key) => defaultWakeConfigV2(key), replayPendingWakeReasonsV2,
    onOwnerProactiveTurnEndedV2, ownerContext, onOwnerRawSleepTagV2, isSilentMarker, isSocialEnabled, socialState, isTimerWakeReason,
    reportTurnFailure,
    cleanupOrphanLearnerSession: (frame) => {
      const { slangLearnerSessionId } = ctx.stores;
      if (frame.sessionId !== slangLearnerSessionId && !(learnerWaiters.get(frame.sessionId)?.length > 0)) {
        learnerSessions.delete(frame.sessionId);
        api.events.forget?.(frame.sessionId);
        modelAppliedSessions.delete(frame.sessionId);
      }
    },
    resetThinkingGuardWakeConfig: (key) => {
      const guardSt = getSocialV2State(key);
      acknowledgeMessagesV2(guardSt, readThroughSeqV2(guardSt));
      const prevMaxWakePerHour = Number(guardSt.wakeConfig?.maxWakePerHour) > 0
        ? Math.min(200, Math.round(Number(guardSt.wakeConfig.maxWakePerHour)))
        : 0;
      guardSt.wakeConfig = defaultWakeConfigV2(key);
      if (!guardSt.wakeConfig.maxWakePerHour && prevMaxWakePerHour > 0) guardSt.wakeConfig.maxWakePerHour = prevMaxWakePerHour;
      saveSocialV2State({ key });
    },
    isInternalSummaryOutput: (cleanedPrivate) => {
      const isPureFinishPunctuation = /^[。\.…·\s]+$/.test(cleanedPrivate);
      const looksLikeInternalSummary = isPureFinishPunctuation ||
        /(?:^(?:已收尾|进入潜水|本轮唤醒|发送失败|调用失败|操作失败)|unreadCount|throughSeq|preSleepWait|qq_wait_for_messages|qq_set_wake_config|qq_mark_read|qq_send_message|私聊会话\s*(?:qq:|wechat:)?private:|保持不打扰|无需回复|agent\s*token|会话令牌|token\s*无效|未授权|Encountered error|403\s*Forbidden)/i.test(cleanedPrivate) ||
        isDefaultInternalSummaryOutput(cleanedPrivate);
      return looksLikeInternalSummary;
    },
    onStreamFinally: () => {
      biliRuntime.activeTurns.clear();
    },
    sleep, appendActivity, log,
  };
  const { cancelPendingEntry, handlePendingAnswer, handleRecallNotice, handleInlineHostLookup, pumpMux } = assembleMuxAndNoticeRuntime({
    muxConfig,
    muxTurnState,
    muxServices,
    muxDelivery,
    muxPolicy,
    muxReplies,
    muxLifecycle,
  });
  api?.setInlineHostLookupHandler?.(handleInlineHostLookup);
  return {
    cancelPendingEntry, handlePendingAnswer, handleRecallNotice, pumpMux,
  };
}
export class BridgeAssembly {
  files;
  stores;
  backend;
  identity;
  memory;
  companion;
  delivery;
  outbound;
  media;
  social;
  notices;
  wake;
  contacts;
  inbound;
  mux;
  console;
}
let storesReady = false;
async function main() {
  const ctx = new BridgeAssembly();
  ctx.files = wireFiles();
  ctx.stores = wireStores(ctx);
  storesReady = true;
  ctx.backend = await wireBackend(ctx);
  ctx.identity = wireIdentity(ctx);
  ctx.memory = wireMemory(ctx);
  ctx.companion = wireCompanion(ctx);
  ctx.delivery = wireDelivery(ctx);
  ctx.outbound = wireOutbound(ctx);
  ctx.media = wireMedia(ctx);
  ctx.social = wireSocial(ctx);
  ctx.notices = wireNotices(ctx);
  ctx.wake = wireWake(ctx);
  ctx.contacts = wireContacts(ctx);
  wireHistory(ctx);
  ctx.inbound = wireInbound(ctx);
  ctx.mux = wireMux(ctx);
  ctx.console = wireConsole(ctx);
  await wireTransport(ctx);
}
const bridgeOwnerState = createBridgeRuntimeOwnerState(process.env, { codeRoot: CODE_ROOT });
globalThis.__qqCatBridgeOwnerState = bridgeOwnerState;
const { gracefulStopAllSubsystems, exitBridgeGracefully } = createGracefulShutdownController({
  ...bridgeShutdownHooks(globalThis), closeSqliteMemory: () => closeMemoryRuntime?.(), saveState: () => { if (storesReady) saveState(); }, releaseLock, log,
});
globalThis.__qqCatGracefulStopSubsystems = gracefulStopAllSubsystems;
globalThis.__qqCatStopSidecarOwnerWatchdog = startBridgeSidecarOwnerWatchdog({
  getOwnerState: () => bridgeOwnerState,
  onOwnerDead: () => exitBridgeGracefully(),
  log,
});
process.on('SIGINT', () => exitBridgeGracefully('退出中…'));
process.on('SIGTERM', () => exitBridgeGracefully());
process.on('unhandledRejection', (error) => {
  log('未处理异常:', error instanceof Error ? (error.stack ?? error.message) : error);
});
process.on('uncaughtException', (error) => {
  if (error?.code === 'EPIPE' || error?.code === 'ERR_STREAM_DESTROYED') {
    return;
  }
  try {
    log('致命异常（进程即将退出）:', error?.stack ?? error?.message ?? error);
  }
  catch (cause) {
    fallbackChannel.publish('bridge:fallback:log', cause);
  }
  try {
    globalThis.__qqCatFlushSocialV2State?.();
  }
  catch (cause) {
    fallbackChannel.publish('bridge:fallback:__qqCatFlushSocialV2State', cause);
  }
  try {
    if (storesReady) saveState();
  }
  catch (cause) {
    fallbackChannel.publish('bridge:write:saveState', cause);
  }
  releaseLock();
  process.exit(1);
});
process.on('exit', () => releaseLock());
main().catch(async (error) => {
  console.error('[bridge] 启动失败:', error);
  await exitBridgeGracefully('', 1);
});
