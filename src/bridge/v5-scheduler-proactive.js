import { allowsBackground } from '../v5/lite-runtime-mode.js';
import { isInNightQuietHours } from '../group-enhancements.js';
import { parsePlatformKey, isGroupSessionKey, isPrivateSessionKey } from '../platform-key.js';
import { boundedTimerDelay, convKey } from './bootstrap-fs-and-lock.js';
import { lookupFriendProactiveConfig, normalizeFriendProactiveKey } from '../friend-proactive.js';
import {} from './v5-scheduler-contracts.js';
export function createProactiveSelection(ports, scheduleProactiveCheckV2) {
  const {
    cfg,
    checkOwnerChat,
    isOwnerQqSessionKey,
    resolveSessionWakeOverrideV2,
    isSessionAllowedInCurrentMode,
    scheduleOwnerProactiveV2,
    ownerProactiveScheduler,
  } = ports;
  function isGroupInProactiveSelection(parsed) {
    if (!parsed || parsed.kind !== 'group') return false;
    const list = Array.isArray(cfg.proactiveGroupIds) ? cfg.proactiveGroupIds : [];
    const scoped = `${parsed.platform}:group:${parsed.id}`;
    return list.some((entry) => {
      const s = String(entry ?? '')
        .trim()
        .toLowerCase();
      if (s === scoped) return true;
      return parsed.platform === 'qq' && s === parsed.id;
    });
  }
  function proactiveTargetEnabled(key) {
    const p = cfg.socialV2?.proactive;
    const parsed = parsePlatformKey(key);
    if (!parsed) return false;
    if (parsed.kind === 'private') {
      const ownerFn = typeof checkOwnerChat === 'function' ? checkOwnerChat : isOwnerQqSessionKey;
      if (ownerFn?.(key)) {
        return p?.ownerPrivateEnabled === true;
      }
      if (p?.friendPrivateEnabled !== true) return false;
      const friendCfg = typeof lookupFriendProactiveConfig === 'function' ? lookupFriendProactiveConfig(cfg, key) : null;
      if (!friendCfg || friendCfg.enabled !== true) return false;
      if (resolveSessionWakeOverrideV2(key)?.proactiveDisabled) return false;
      return isSessionAllowedInCurrentMode(key);
    }
    if (parsed.kind !== 'group' || p?.enabled !== true) return false;
    if (resolveSessionWakeOverrideV2(key)?.proactiveDisabled) return false;
    if (!isGroupInProactiveSelection(parsed)) return false;
    return isSessionAllowedInCurrentMode(key);
  }
  function syncProactiveTimersV2() {
    if (cfg.socialV2?.proactive?.enabled === true) {
      for (const rawEntry of Array.isArray(cfg.proactiveGroupIds) ? cfg.proactiveGroupIds : []) {
        const s = String(rawEntry ?? '').trim();
        if (!s) continue;
        const targetKey = /^\d+$/.test(s) ? convKey('group', s, 'qq') : s;
        scheduleProactiveCheckV2(targetKey);
      }
    }
    if (cfg.socialV2?.proactive?.ownerPrivateEnabled === true) {
      if (cfg.ownerQQ) scheduleProactiveCheckV2(convKey('private', cfg.ownerQQ, 'qq'));
      else if (cfg.wechat?.ownerWechatId) scheduleOwnerProactiveV2('');
    }
    if (cfg.socialV2?.proactive?.friendPrivateEnabled === true) {
      const friendMap = cfg.socialV2?.proactive?.friendPrivateConfigs;
      if (friendMap && typeof friendMap === 'object') {
        const ownerFn = typeof checkOwnerChat === 'function' ? checkOwnerChat : isOwnerQqSessionKey;
        for (const [rawKey, item] of Object.entries(friendMap)) {
          if (!item || item.enabled !== true) continue;
          const normKey = typeof normalizeFriendProactiveKey === 'function' ? normalizeFriendProactiveKey(rawKey) : '';
          if (!normKey || ownerFn?.(normKey)) continue;
          scheduleProactiveCheckV2(normKey);
        }
      }
    }
  }
  function getOwnerProactiveSchedule() {
    return ownerProactiveScheduler.getOwnerProactiveSchedule();
  }
  return {
    isGroupInProactiveSelection,
    proactiveTargetEnabled: (key) => allowsBackground() && proactiveTargetEnabled(key),
    syncProactiveTimersV2,
    getOwnerProactiveSchedule,
  };
}
export function createProactiveTimer(ports, { isConversationBusyV2 }) {
  const selection = createProactiveSelection(ports, scheduleProactiveCheckV2);
  const { proactiveTargetEnabled } = selection;
  const {
    checkOwnerChat,
    isOwnerQqSessionKey,
    scheduleOwnerProactiveV2,
    cfg,
    getCurrentMode,
    socialV2,
    getSocialV2State,
    ensureWakeableV2,
    saveSocialV2State,
    sendWakePromptV2,
    log,
  } = ports;
  function scheduleProactiveCheckV2(key) {
    const ownerFn = typeof checkOwnerChat === 'function' ? checkOwnerChat : isOwnerQqSessionKey;
    if (ownerFn?.(key)) {
      scheduleOwnerProactiveV2(key);
      return;
    }
    if (!proactiveTargetEnabled(key) || cfg.socialV2?.enabled === false) return;
    const curMode = typeof getCurrentMode === 'function' ? getCurrentMode() : typeof currentMode !== 'undefined' ? currentMode : 'chat';
    if (socialV2.paused || curMode !== 'reserved2') return;
    const st = getSocialV2State(key);
    if (st.notInGroup || st.proactiveTimer) return;
    const isPrivKey = typeof isPrivateSessionKey === 'function' ? isPrivateSessionKey(key) : /^(?:(?:qq|wechat):)?private:/.test(String(key));
    const friendCfg = isPrivKey && typeof lookupFriendProactiveConfig === 'function' ? lookupFriendProactiveConfig(cfg, key) : null;
    const p = friendCfg || (cfg.socialV2?.proactive ?? {});
    const min = boundedTimerDelay(Number(p.checkIntervalMinMs) || 1800000, 1800000, 60000);
    const max = boundedTimerDelay(Number(p.checkIntervalMaxMs) || 5400000, 5400000, min);
    const delay = boundedTimerDelay(Math.floor(min + Math.random() * (max - min)), min, 60000);
    if (isPrivKey) st.friendProactiveNextCheckAt = Date.now() + delay;
    st.proactiveTimer = setTimeout(() => {
      st.proactiveTimer = null;
      if (isPrivKey) st.friendProactiveNextCheckAt = 0;
      if (!proactiveTargetEnabled(key)) return;
      const isGrpKey = typeof isGroupSessionKey === 'function' ? isGroupSessionKey(key) : /^(?:(?:qq|wechat):)?group:/.test(String(key));
      if (isGrpKey && typeof isInNightQuietHours === 'function' && isInNightQuietHours(Date.now(), cfg.socialV2?.smartChime)) {
        scheduleProactiveCheckV2(key);
        return;
      }
      const hour = new Date().getHours();
      if (isPrivKey) {
        const curFriendCfg = typeof lookupFriendProactiveConfig === 'function' ? lookupFriendProactiveConfig(cfg, key) : null;
        if (!curFriendCfg || curFriendCfg.enabled !== true) return;
        if (curFriendCfg.nightQuiet !== false && (hour >= 23 || hour < 8)) {
          scheduleProactiveCheckV2(key);
          return;
        }
        const maxUnans = Number(curFriendCfg.maxUnanswered) || 0;
        const curUnans = Number(st.friendProactiveUnanswered) || 0;
        if (maxUnans > 0 && curUnans >= maxUnans) {
          scheduleProactiveCheckV2(key);
          return;
        }
      }
      ensureWakeableV2(st, { key });
      const activeCfg = isPrivKey ? (typeof lookupFriendProactiveConfig === 'function' ? lookupFriendProactiveConfig(cfg, key) : null) || p : p;
      const idleThreshold = Number(activeCfg.idleThresholdMs) || 15 * 60 * 1000;
      const sampleTime = Date.now();
      const idle = sampleTime - (st.lastIncomingAt || 0);
      const probBase = Number(activeCfg.probability);
      let prob = Math.min(1, Math.max(0, Number.isFinite(probBase) ? probBase : 0.4));
      const pendingThoughts = Array.isArray(st.pendingThoughts)
        ? st.pendingThoughts.filter((t) => t && (!t.expiresAt || sampleTime < Number(t.expiresAt))).length
        : 0;
      if (pendingThoughts > 0) prob = Math.min(1, prob * 1.4);
      if (st.lastAiReplyAt && sampleTime - Number(st.lastAiReplyAt) < 30 * 60 * 1000) prob *= 0.5;
      if (!isPrivKey && (hour >= 23 || hour < 8)) prob *= 0.3;
      const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
      const aiCount = recent.filter((m) => m && m.isSelf && sampleTime - Number(m.time || 0) < 60 * 60 * 1000).length;
      if (aiCount >= 5) prob *= 0.3;
      if (idle >= idleThreshold && Math.random() < prob && !isConversationBusyV2(key, st)) {
        if (isPrivKey) {
          st.friendProactiveUnanswered = (Number(st.friendProactiveUnanswered) || 0) + 1;
          st.friendProactiveLastTriggerAt = Date.now();
          saveSocialV2State?.({ key });
        }
        void sendWakePromptV2(key, 'proactiveCheck').catch((error) => log(`[reserved2] proactive 唤醒异常 ${key}:`, error?.message ?? error));
      }
      scheduleProactiveCheckV2(key);
    }, delay);
    st.proactiveTimer.unref?.();
    log(`[reserved2] 已安排主动机会检查 ${key}，约 ${Math.round(delay / 60000)}min 后`);
  }
  function clearSocialV2Timers(key) {
    clearSessionTimers(ports, key);
  }
  return { ...selection, scheduleProactiveCheckV2, clearSocialV2Timers };
}
function clearSessionTimers(ports, key) {
  const { socialV2, clearOwnerAlarmTimers } = ports;
  const st = socialV2.conversations.get(key);
  if (!st) return;
  if (st.pendingWakeTimer) {
    clearTimeout(st.pendingWakeTimer);
    st.pendingWakeTimer = null;
  }
  st.pendingWakeFirstAt = 0;
  st.pendingWakeDeadlineAt = 0;
  st.pendingWakeImmediateDeadlineAt = 0;
  st.pendingWakeReason = null;
  st.pendingDirectSender = '';
  if (st.sleepTimer) {
    clearTimeout(st.sleepTimer);
    st.sleepTimer = null;
  }
  if (st.replyCheckTimer) {
    clearTimeout(st.replyCheckTimer);
    st.replyCheckTimer = null;
  }
  if (st.proactiveTimer) {
    clearTimeout(st.proactiveTimer);
    st.proactiveTimer = null;
  }
  if (st.ownerWakeUpTimer) {
    clearTimeout(st.ownerWakeUpTimer);
    st.ownerWakeUpTimer = null;
  }
  clearOwnerAlarmTimers(st);
  if (st.rateLimitRetryTimer) {
    clearTimeout(st.rateLimitRetryTimer);
    st.rateLimitRetryTimer = null;
  }
  if (Array.isArray(st.pendingWakeReasons)) st.pendingWakeReasons.length = 0;
}
export function createFriendProactive(ports, { isConversationBusyV2 }) {
  const {
    checkOwnerChat,
    isOwnerQqSessionKey,
    isSessionAllowedInCurrentMode,
    cfg,
    getCurrentMode,
    socialV2,
    getSocialV2State,
    ensureWakeableV2,
    saveSocialV2State,
    sendWakePromptV2,
    log,
  } = ports;
  function runFriendProactiveCheckNowV2(rawKey, { force = false } = {}) {
    const normKey = normalizeFriendProactiveKey(rawKey);
    if (!normKey) return { ok: false, error: '无效的好友会话标识' };
    const ownerFn = typeof checkOwnerChat === 'function' ? checkOwnerChat : isOwnerQqSessionKey;
    if (ownerFn?.(normKey)) return { ok: false, error: '主人请使用「管理员私聊主动搭话」调试页' };
    if (!isSessionAllowedInCurrentMode(normKey)) {
      return { ok: false, error: '该好友当前不在私聊准入范围内，请先在「群聊与好友」放行' };
    }
    const friendCfg = lookupFriendProactiveConfig(cfg, normKey);
    if (!friendCfg) return { ok: false, error: '未找到该好友的主动搭话配置' };
    const curMode = typeof getCurrentMode === 'function' ? getCurrentMode() : typeof currentMode !== 'undefined' ? currentMode : 'chat';
    if (socialV2.paused || curMode !== 'reserved2') {
      return { ok: false, error: '当前处于暂停状态或非发言模式' };
    }
    const st = getSocialV2State(normKey);
    if (isConversationBusyV2(normKey, st)) {
      return { ok: false, error: '该好友会话当前正在处理中，请稍后再试' };
    }
    if (!force) {
      if (cfg.socialV2?.proactive?.friendPrivateEnabled !== true || friendCfg.enabled !== true) {
        return { ok: false, error: '好友私聊主动搭话总开关或该好友独立开关未开启' };
      }
      const maxUnans = Number(friendCfg.maxUnanswered) || 0;
      if (maxUnans > 0 && (Number(st.friendProactiveUnanswered) || 0) >= maxUnans) {
        return {
          ok: false,
          error: `已达连续未回上限（${st.friendProactiveUnanswered}/${maxUnans}），可先重置冷却或等待对方回复`,
        };
      }
    }
    ensureWakeableV2(st, { key: normKey });
    st.friendProactiveUnanswered = (Number(st.friendProactiveUnanswered) || 0) + 1;
    st.friendProactiveLastTriggerAt = Date.now();
    saveSocialV2State?.({ key: normKey });
    void sendWakePromptV2(normKey, 'proactiveCheck').catch((error) => log(`[reserved2] 好友手动 proactive 唤醒异常 ${normKey}:`, error?.message ?? error));
    return { ok: true, key: normKey, message: '已触发一次好友主动搭话检查' };
  }
  return { runFriendProactiveCheckNowV2 };
}
export function createTimerCleanup(ports, clearSocialV2Timers) {
  const { socialV2, clearAllPendingWakeLeases, pendingWakeKeys, wakeConfigUpdatedKeys, markReadCalledKeys, wakeConfigMissCount, messageMediaStore } = ports;
  function clearAllSocialV2Timers() {
    for (const key of socialV2.conversations.keys()) clearSocialV2Timers(key);
    clearAllPendingWakeLeases();
    pendingWakeKeys.clear();
    wakeConfigUpdatedKeys.clear();
    markReadCalledKeys.clear();
    wakeConfigMissCount.clear();
    messageMediaStore.clear();
  }
  return { clearAllSocialV2Timers };
}
