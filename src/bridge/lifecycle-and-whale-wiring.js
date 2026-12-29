export { bridgeShutdownHooks, createGracefulShutdownController } from './v5-shutdown.js';
import { createVisionServices } from './v5-whale-vision.js';
/**
 * 桥接主进程会话身份路由、微信 4.x 网关装配、控制台启动桥接与异步优雅停机控制器
 * (src/bridge/lifecycle-and-whale-wiring.js)
 */
import http from 'node:http';
import path from 'node:path';
import { isExternalChatBackendMode } from '../external-chat-backend.js';
import { assembleWhaleWeChatAdapter } from '../whale-wechat-adapter.js';
import { DESKTOP_PET_SESSION_KEY, createDesktopPetChatRunner } from '../desktop-pet.js';
import { isVirtualSystemFriend, isVirtualSystemUid } from '../contacts-filter.js';
import { startConsoleServerRuntime } from './console-server-runtime.js';
import { ADMIN_ONLY_V2_PATHS, TOKENLESS_AGENT_ALLOWED_PREFIXES, createConsoleAuthAndTurnGuards } from './aux-runtime-wiring.js';
import { createMemoryAndLoopMonitor, createStabilityMaintenanceScheduler } from '../runtime-stability.js';
import { runStartupRecoveryAudit } from '../startup-recovery.js';
/**
 * 将推理引擎内部 sessionId 解析为真实业务会话 key。
 * 修复 Bug 2：避免 `whale-wx:wechat:group:*` / `whale-wx:wechat:private:*` 因加入 `learnerSessions`
 * 而被误判为 `'slang:learner'`，确保私聊 ContextGuard 覆盖、会话令牌与 MCP 权限档位准确绑定。
 */
export function resolveLogicalSessionKey(sid, { reverse = null, learnerSessions = null, slangLearnerSessionId = null } = {}) {
  const s = String(sid || '').trim();
  if (!s) return '';
  const mapped = reverse?.get?.(s);
  if (mapped) return String(mapped);
  if (s.startsWith('whale-wx:')) {
    const inner = s.slice('whale-wx:'.length);
    if (inner === 'vision') return 'whale-wx:vision';
    if (/^wechat:(?:group|private):/.test(inner)) return inner;
  }
  if (s.startsWith('bili-')) return s;
  if (s === DESKTOP_PET_SESSION_KEY || s.startsWith('desktop:')) return s;
  if (/^(?:generic|ext):/.test(s)) return s;
  if (learnerSessions?.has?.(s) || (slangLearnerSessionId && s === slangLearnerSessionId)) {
    return 'slang:learner';
  }
  return '';
}
export function createAgySessionResolvers({
  reverse,
  learnerSessions,
  getSlangLearnerSessionId = () => null,
  findSocialV2StateReadOnly = () => null,
  getSocialV2State = null,
  biliRuntime = null,
  getBiliSessionToken = () => '',
  isGroupSessionKey = () => false,
  getCfg = () => ({}),
} = {}) {
  const resolveKey = (sid) =>
    resolveLogicalSessionKey(sid, {
      reverse,
      learnerSessions,
      slangLearnerSessionId: getSlangLearnerSessionId(),
    });
  const resolveSessionToken = (sid) => {
    const k = resolveKey(sid);
    if (!k || /^(?:ext:|slang:learner$|whale-wx:vision$)/.test(k)) return '';
    const v2st =
      findSocialV2StateReadOnly(k) || (typeof getSocialV2State === 'function' && /^(?:(?:qq|wechat):)?(?:group|private):/.test(k) ? getSocialV2State(k) : null);
    if (v2st?.agentToken) return String(v2st.agentToken);
    if (biliRuntime?.sessionTokens?.has?.(k)) return String(biliRuntime.sessionTokens.get(k) || '');
    if (/^(?:bili-dm:\d{1,20}|bili-inbox:\d{1,20}|bili-roam(?:-comment)?)$/.test(k)) {
      return String(getBiliSessionToken(k) || '');
    }
    return '';
  };
  const resolveMcpProfile = (sid) => {
    const k = resolveKey(sid);
    if (!k || /^(?:ext:|slang:learner$|whale-wx:vision$)/.test(k)) return '';
    if (isGroupSessionKey(k)) {
      return getCfg()?.socialV2?.fastPath?.scopedReadOnlyMcp === true ? 'group_readonly' : 'group_scoped';
    }
    return 'full';
  };
  return {
    resolveKey,
    resolveSessionToken,
    resolveMcpProfile,
  };
}
/**
 * 修复 Bug 1：兼容 `getStickerImageData` 直接返回 `entry`（或 `{ entry, buffer }`）
 * 以及 `readStickerImageBuffer` 返回 `{ buffer: Buffer }`（或裸 `Buffer`）的真实运行时契约。
 */
export async function resolveWhaleStickerBuffer({ stickerId, sessionKey, getStickerImageData, readStickerImageBuffer } = {}) {
  if (!stickerId || typeof getStickerImageData !== 'function') return null;
  let raw;
  try {
    raw = await getStickerImageData(stickerId, sessionKey);
  } catch {
    return null;
  }
  if (!raw) return null;
  const entry = raw.entry && typeof raw.entry === 'object' ? raw.entry : raw;
  if (!entry || typeof entry !== 'object') return null;
  let buf = Buffer.isBuffer(raw.buffer) ? raw.buffer : null;
  if (!buf && typeof readStickerImageBuffer === 'function') {
    const readRes = await readStickerImageBuffer(entry);
    buf = Buffer.isBuffer(readRes) ? readRes : Buffer.isBuffer(readRes?.buffer) ? readRes.buffer : null;
  }
  if (!Buffer.isBuffer(buf) || buf.length === 0) return null;
  const urlOrFile = String(entry.file || entry.url || '');
  const cleanPath = urlOrFile.replace(/^local:\/\//i, '').split('?')[0];
  return {
    id: String(entry.id || stickerId),
    buffer: buf,
    entry,
    ext: path.extname(cleanPath) || '',
  };
}
export function createWhaleWeChatBridgeInstance(ports) {
  return assembleWhaleWeChatBridgeInstance({
    whaleState: ports,
    whaleIdentity: ports,
    whaleRoles: ports,
    whaleTools: ports,
    whaleAudit: ports,
  });
}
function whaleContacts(identity) {
  const {
    wechatHealth,
    wechatEntityIds,
    sessionTransportMap,
    memContactsCache,
    applyContactsSnapshot,
    allowed,
    isOwnerUser,
    isOwnerWechatSessionKey,
    getOwnerInteropContext,
    desktopPetRuntime,
  } = identity;
  return {
    wechatHealth,
    wechatEntityIds,
    sessionTransportMap,
    memContactsCache,
    applyContactsSnapshot,
    allowed,
    isOwnerUser,
    getOwnerInteropContext,
    onOwnerCrossChannelBubble: (k, dir, txt) => {
      if (isOwnerWechatSessionKey(k)) {
        desktopPetRuntime?.notifyCrossChannelOwnerMessage?.({
          channel: 'wechat',
          sourceKey: k,
          direction: dir,
          text: txt,
        });
      }
    },
  };
}
export function assembleWhaleWeChatBridgeInstance(services) {
  const {
    STATE_DIR,
    getCfg,
    getCurrentMode,
    getDshReady,
    getIsAgyBackend,
    getApi,
    getSocialV2,
    getSocialV2State,
    saveSocialV2State,
    sqliteMemory,
    sharedMemory,
    companionState,
    agyDailySchedule,
    groupStyleManager = null,
    silenceJudge,
    reminderStore,
    trpgStore = null,
    repeatChain = null,
    resolveSessionWakeOverride = null,
    extensionManager = null,
  } = services.whaleState;
  const { resolveSessionRole, readRoleState, writeRoleState, readRoleContent, roleFilePath, sanitizeRoleName, getRoleInjectMaxChars } = services.whaleRoles;
  const {
    genericChannelLocks,
    genericWakeCounter,
    learnerSessions,
    learnerCollectors,
    waitLearnerTurn,
    ensureChatModel,
    getStickerImageData,
    readStickerImageBuffer,
    getVisibleStickerEntries,
    getStickerEntries,
    confirmedSlangListV2 = null,
    toModelMedia,
    semanticAux,
  } = services.whaleTools;
  const {
    sanitizeDisplayName,
    sanitizeUntrustedText,
    hasKnownTokenFragment,
    redactKnownTokensOnly,
    rememberProtectedCredential,
    seenForwardIds = null,
    rememberSelfSentMessageId = null,
    appendActivity,
    log,
  } = services.whaleAudit;
  return assembleWhaleWeChatAdapter({
    host: {
      stateDir: STATE_DIR,
      extensionManager,
      seenForwardIds: seenForwardIds ?? null,
      rememberSelfSentMessageId: rememberSelfSentMessageId ?? null,
      getCfg,
      getCurrentMode,
      getDshReady,
      getIsAgyBackend,
      getApi,
      getSocialV2,
      getSocialV2State,
      saveSocialV2State,
    },
    memory: {
      sqliteMemory,
      sharedMemory,
      companionState,
      agyDailySchedule,
      groupStyleManager,
      silenceJudge,
      semanticAux: semanticAux ?? null,
      reminderStore,
      trpgStore,
      repeatChain,
      resolveSessionWakeOverride,
    },
    contacts: whaleContacts(services.whaleIdentity),
    roles: { resolveSessionRole, readRoleState, writeRoleState, readRoleContent, roleFilePath, sanitizeRoleName, getRoleInjectMaxChars },
    learning: {
      genericChannelLocks,
      genericWakeCounter,
      learnerSessions,
      learnerCollectors,
      waitLearnerTurn,
      ensureChatModel,
      resolveStickerBufferFn: (stickerId, sessionKey) =>
        resolveWhaleStickerBuffer({
          stickerId,
          sessionKey,
          getStickerImageData,
          readStickerImageBuffer,
        }),
      getPromptStickersSummaryFn: (sessionKey) =>
        getVisibleStickerEntries(getStickerEntries(), sessionKey)
          .slice(0, 8)
          .map((e) => `${e.id}(${e.desc || e.localNote || '表情'})`)
          .join('、'),
      querySlangFn: typeof confirmedSlangListV2 === 'function' ? (q, sc) => confirmedSlangListV2(sc, { query: q, limit: 6 }) : null,
      canDirectInlineImagesFn: () => {
        const c = getCfg() || {};
        return isExternalChatBackendMode(c.agy?.backendMode ?? '') && c.agy?.externalApi?.visionEnabled !== false;
      },
    },
    media: {
      ...createVisionServices({
        STATE_DIR,
        getCfg,
        getDshReady,
        getApi,
        learnerCollectors,
        ...(semanticAux !== undefined ? { semanticAux } : {}),
        ...(toModelMedia !== undefined ? { toModelMedia } : {}),
        genericChannelLocks,
        learnerSessions,
        waitLearnerTurn,
        ensureChatModel,
      }),
    },
    audit: { sanitizeDisplayName, sanitizeUntrustedText, hasKnownTokenFragment, redactKnownTokensOnly, rememberProtectedCredential, appendActivity, log },
  });
}
export function createBridgeStability({ sqliteMemory, log = () => {}, memoryMonitor = createMemoryAndLoopMonitor() }) {
  const scheduler = createStabilityMaintenanceScheduler({ memoryMonitor, sqliteMemory, log });
  let started = false;
  let closed = false;
  let startupRecovery = null;
  return {
    memoryMonitor,
    scheduler,
    get startupRecovery() {
      return startupRecovery;
    },
    start({ reminderStore, remoteTaskRunner }) {
      if (started || closed) return;
      started = true;
      scheduler.start();
      try {
        startupRecovery = runStartupRecoveryAudit({
          reminderStore: reminderStore ?? null,
          remoteTaskRunner: remoteTaskRunner ?? null,
          sqliteMemory,
          log,
        });
      } catch (error) {
        log('[stability] startup audit failed: ' + (error instanceof Error ? error.message : String(error)));
      }
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        scheduler.stop();
      } finally {
        sqliteMemory.close();
      }
    },
  };
}
function startBoundConsole(services) {
  const { stability, cfg, STATE_DIR, loadOrCreateConsoleToken, loadOrCreateDesktopOwnerToken, rememberProtectedCredential } = services.consoleAccess;
  const {
    findSocialV2StateReadOnly,
    reverse,
    getState,
    hasActiveSemanticAuxTurns,
    v2TurnStartAt,
    learnerCollectors,
    biliRuntime,
    isOwnerChatSessionKey,
    isOwnerBiliSessionKey,
    memContactsCache,
    resolveSessionDisplayMetaImpl,
    buildLiveSessionDisplayPayloadImpl,
  } = services.consoleActivity;
  const {
    getDshReady,
    getIsAgyBackend,
    getApi,
    getSocialV2,
    getSocialV2State,
    saveSocialV2State,
    sqliteMemory,
    sharedMemory,
    companionState,
    agyDailySchedule,
    genericChannelLocks,
    learnerSessions,
    waitLearnerTurn,
    ensureChatModel,
  } = services.consoleState;
  const {
    currentRoleHintV2,
    resolveSessionRole,
    readRoleState,
    getSelfUserId,
    getSelfDisplayName,
    allowed,
    isOwnerPrivateSessionKey,
    getOwnerInteropContext,
    sanitizeUntrustedText,
    redactKnownTokensOnly,
    appendActivity,
    log,
  } = services.consoleIdentity;
  const { runtimeParams } = services.bindings;
  const port = cfg.consolePort ?? 3100;
  const configuredToken = String(cfg.consoleToken ?? '').trim();
  const tokenValid = configuredToken.length >= 16 && configuredToken.length <= 128 && /^[A-Za-z0-9_-]+$/.test(configuredToken);
  let consoleToken = tokenValid ? configuredToken : loadOrCreateConsoleToken();
  const desktopOwnerToken = loadOrCreateDesktopOwnerToken();
  rememberProtectedCredential(consoleToken);
  rememberProtectedCredential(desktopOwnerToken);
  if (!consoleToken) throw new Error('控制台令牌为空：拒绝以无鉴权方式启动控制台 API');
  if (!tokenValid && configuredToken) log('控制台 config.consoleToken 长度/字符不合法，已忽略并回退到自动生成令牌');
  if (!configuredToken) log('控制台未配置 consoleToken，已自动生成并保存到 state/console-token');
  const { tokenEq, agentTokenOk, hasActiveNonOwnerCatTurn } = createConsoleAuthAndTurnGuards({
    findSocialV2StateReadOnly,
    reverse,
    getState,
    hasActiveSemanticAuxTurns,
    v2TurnStartAt,
    learnerCollectors,
    biliRuntime,
    isOwnerChatSessionKey,
    isOwnerBiliSessionKey,
  });
  function resolveSessionDisplayMeta(key, contacts = memContactsCache, overviewCacheRef = null) {
    return resolveSessionDisplayMetaImpl(key, contacts, overviewCacheRef);
  }
  function buildLiveSessionDisplayPayload(rawStatus, history = [], contacts = memContactsCache) {
    return buildLiveSessionDisplayPayloadImpl(rawStatus, history, contacts);
  }
  const chatWithDesktopPet = createDesktopPetChatRunner({
    stateDir: STATE_DIR,
    getCfg: () => cfg,
    getDshReady,
    getIsAgyBackend,
    getApi,
    getSocialV2,
    getSocialV2State,
    saveSocialV2State,
    sqliteMemory,
    sharedMemory,
    companionState,
    agyDailySchedule,
    genericChannelLocks,
    learnerSessions,
    learnerCollectors,
    waitLearnerTurn,
    ensureChatModel,
    currentRoleHintV2,
    resolveSessionRole,
    readRoleState,
    getSelfUserId,
    getSelfDisplayName,
    allowed,
    isOwnerPrivateSessionKey,
    getOwnerInteropContext,
    sanitizeUntrustedText,
    redactKnownTokensOnly,
    appendActivity,
    log,
  });
  return startConsoleServerRuntime(
    {
      stability,
      port,
      tokenEq,
      agentTokenOk,
      desktopOwnerToken,
      getConsoleToken: () => consoleToken,
      setConsoleToken: (v) => {
        consoleToken = v;
      },
      hasActiveNonOwnerCatTurn,
      resolveSessionDisplayMeta,
      buildLiveSessionDisplayPayload,
      adminOnlyV2Paths: ADMIN_ONLY_V2_PATHS,
      tokenlessAgentAllowedPrefixes: TOKENLESS_AGENT_ALLOWED_PREFIXES,
      chatWithDesktopPet,
      ...consoleHttpGuards,
    },
    runtimeParams,
  );
}
export function launchBridgeConsoleServer(services) {
  if ('consoleAccess' in services) return startBoundConsole(services);
  return startBoundConsole({
    consoleAccess: services,
    consoleActivity: services,
    consoleState: services,
    consoleIdentity: services,
    bindings: services,
  });
}
const consoleHttpGuards = {
  isBlockedAvatarUid: (uid) => {
    if (isVirtualSystemUid(uid)) return true;
    return false;
  },
  guardResponseAlive: (res) => (!(res.headersSent || res.writableEnded || res.destroyed) ? true : undefined),
  markConnectionClose: (res) => {
    res.setHeader('Connection', 'close');
  },
  probeExistingBridgePort: (port, cb) => http.get(`http://127.0.0.1:${port}/api/status`, { timeout: 1200 }, cb),
  isVirtualSystemFriend,
};
export const SESSION_WAKE_PRESETS = Object.freeze({
  at_only: Object.freeze({
    label: '仅@唤醒',
    mode: 'diving',
    atMention: true,
    nameMention: false,
    keywordsFromGlobal: false,
    question: false,
    poke: false,
    anyMessage: false,
    probability: 0,
    proactiveDisabled: true,
  }),
  eco: Object.freeze({
    label: '极简省流',
    mode: 'diving',
    atMention: true,
    nameMention: true,
    keywordsFromGlobal: false,
    question: false,
    poke: false,
    anyMessage: false,
    probability: 0.02,
    proactiveDisabled: true,
  }),
  balanced: Object.freeze({
    label: '日常均衡',
    mode: 'diving',
    atMention: true,
    nameMention: true,
    keywordsFromGlobal: true,
    question: false,
    poke: true,
    anyMessage: false,
    probability: 0.05,
    proactiveDisabled: false,
  }),
  lively: Object.freeze({
    label: '活跃群聊',
    mode: 'diving',
    atMention: true,
    nameMention: true,
    keywordsFromGlobal: true,
    question: true,
    poke: true,
    anyMessage: false,
    probability: 0.3,
    proactiveDisabled: false,
  }),
});
export function createModelCatalogAndWakeGuards({
  getApi,
  getCfg,
  getSocialV2,
  getBot,
  getWechatBot,
  resolveSessionPlatform,
  isPrivateSessionKey,
  hasExplicitEndV2,
  normalizeSpeakerIdsV2,
  defaultWakeConfigV2,
  refreshDefaultWakeConfigV2,
  saveSocialV2State,
  setupSleepTimerV2,
  log,
}) {
  async function fetchModelCatalog() {
    const api = getApi();
    try {
      return await api.callUnary('session.modelCatalog', {});
    } catch (error) {
      const message = String(error instanceof Error ? error.message : error);
      if (!/not.?found|unknown|unsupported|404|invalid server-response/i.test(message)) throw error;
      return api.callUnary('session.models', {});
    }
  }
  function resolveBotForMedia(media, opts) {
    const fileRef = String(media?.file || '');
    const hasSessionKey = Boolean(opts?.sessionKey && String(opts.sessionKey).trim());
    let resolved = null;
    if (hasSessionKey) {
      resolved = resolveSessionPlatform(opts.sessionKey);
      if (!resolved.ok) return null;
    }
    if (fileRef.startsWith('wximg_') || fileRef.startsWith('wx_image_')) {
      if (resolved && resolved.platform !== 'wechat') return null;
      return getWechatBot() || null;
    }
    if (resolved) return resolved.platform === 'wechat' ? getWechatBot() || null : getBot();
    return getBot();
  }
  function refreshAllDefaultWakeConfigsV2() {
    let changed = false;
    for (const [key, st] of getSocialV2().conversations.entries()) {
      if (refreshDefaultWakeConfigV2(st, key)) changed = true;
    }
    if (changed) saveSocialV2State();
    return changed;
  }
  function preSleepWaitBlockedV2(st, key = '') {
    if (!st) return false;
    const effectiveKey = String(key || st?.key || '').trim();
    if (effectiveKey && isPrivateSessionKey(effectiveKey)) return false;
    const w = getCfg().socialV2?.wake ?? {};
    if (w.preSleepWaitEnabled === false) return false;
    if (hasExplicitEndV2(st)) return false;
    const waitMs = Math.max(0, Number(w.preSleepWaitMs) || 300000);
    const now = Date.now();
    if ((st.lastIncomingAt || 0) && now - st.lastIncomingAt >= waitMs) return false;
    if (st.preSleepWaitSatisfiedAt && (!st.lastIncomingAt || st.lastIncomingAt <= st.preSleepWaitSatisfiedAt)) return false;
    if (st.preSleepWaitObservedAt && (!st.lastIncomingAt || st.lastIncomingAt <= st.preSleepWaitObservedAt)) return false;
    return true;
  }
  function ensureWakeableV2(st, opts = {}) {
    if (!st || !st.wakeConfig) return;
    const key = opts.key || st.key;
    const wc = st.wakeConfig;
    if (!wc.triggers || typeof wc.triggers !== 'object') wc.triggers = {};
    const tr = wc.triggers;
    tr.speakerIds = normalizeSpeakerIdsV2(tr.speakerIds);
    const timed = !wc.infinite && wc.sleepUntil && Number.isFinite(Date.parse(String(wc.sleepUntil))) && Date.parse(String(wc.sleepUntil)) > Date.now();
    const wakeable =
      wc.mode === 'active' ||
      tr.anyMessage ||
      tr.atMention ||
      tr.nameMention ||
      tr.poke ||
      (Array.isArray(tr.keywords) && tr.keywords.length > 0) ||
      tr.question ||
      Number(tr.probability) > 0 ||
      tr.speakerIds.length > 0 ||
      timed;
    if (!wakeable) {
      if (st.sleepTimer) {
        clearTimeout(st.sleepTimer);
        st.sleepTimer = null;
      }
      const prevMaxWakePerHour = Number(st.wakeConfig?.maxWakePerHour) > 0 ? Math.min(200, Math.round(Number(st.wakeConfig.maxWakePerHour))) : 0;
      st.wakeConfig = defaultWakeConfigV2(key);
      if (!st.wakeConfig.maxWakePerHour && prevMaxWakePerHour > 0) st.wakeConfig.maxWakePerHour = prevMaxWakePerHour;
      if (!opts.skipSave) saveSocialV2State(key ? { key } : undefined);
      if (key) setupSleepTimerV2(key);
      log('[reserved2] 唤醒配置无任何触发条件，已重置为默认配置，避免永眠');
    }
  }
  return {
    fetchModelCatalog,
    resolveBotForMedia,
    refreshAllDefaultWakeConfigsV2,
    preSleepWaitBlockedV2,
    ensureWakeableV2,
  };
}
