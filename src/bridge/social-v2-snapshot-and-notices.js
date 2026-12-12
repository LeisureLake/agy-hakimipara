import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function createSnapshotAndNoticesRuntime({
  STATE_DIR,
  SEND_TIMEOUT_MS,
  getCfg,
  getCurrentMode,
  getSocialV2,
  getSelfUserId,
  getSelfDisplayName,
  getBot,
  getBotForKey,
  getJoinRequestManager,
  wechatHealth,
  sqliteMemory,
  semanticAux,
  companionState,
  extensionManager,
  factCheckStore,
  pendingFactCheckByKey,
  groupWelcomeTracker,
  parsePlatformKey,
  isGroupSessionKey,
  convKey,
  canonicalV2Key,
  allowed,
  modeAllowed,
  shouldBlockSilentReply,
  getSocialV2State,
  saveSocialV2State,
  isOwnerQqSessionKey,
  onOwnerPrivateIncomingV2,
  onOwnerPrivateSentV2,
  recordSmartChimeReply,
  redactKnownTokensOnly,
  resolveSessionRole,
  clearSocialV2Timers,
  cancelSocialTimers,
  drainPromptQueue,
  resolveGroupMemberName,
  sanitizeDisplayName,
  appendSocialV2Message,
  scheduleWakeV2,
  captureSendGuard,
  text,
  withTimeout,
  rememberSelfSentMessageId,
  describeAge,
  compactModelMessage,
  findMessageMedia,
  fetchMediaData,
  v2ToolEnabled,
  suggestQuietMsV2,
  isLiftBanEvent,
  shouldWelcomeGroupSession,
  appendActivity,
  log,
}) {
  function appendSocialV2PokeImpl(key, { sender, userId, targetId, targetIsSelf, isOwner = false, groupId = null, action = '', suffix = '' }) {
    const cfg = getCfg();
    const st = getSocialV2State(key);
    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
    const unreadLimit = Number(cfg.socialV2?.context?.unreadLimit) || 30;
    const actor = String(sender || userId || '未知');
    const target = targetIsSelf ? '你' : (String(targetId || '未知'));
    const actionText = action ? String(action) : '拍了拍';
    const suffixText = suffix ? ` ${String(suffix)}` : '';
    const msgText = `[拍一拍] ${actor} ${actionText} ${target}${suffixText}`.slice(0, 200);
    const msg = {
      seq: (st.lastUnreadSeq || 0) + 1,
      messageId: null,
      sender: actor,
      userId: userId != null ? String(userId) : null,
      text: msgText,
      plain: msgText,
      tail: msgText,
      kind: 'poke',
      quoteTargetIsSelf: !!targetIsSelf,
      isOwner: !!isOwner,
      ownerLabel: isOwner ? `管理员（ownerQQ ${cfg.ownerQQ ?? ''}）` : '',
      isSelf: false,
      media: [],
      hasMedia: false,
      forwardIds: [],
      hasForward: false,
      poke: { targetId: targetId != null ? String(targetId) : null, targetIsSelf: !!targetIsSelf, groupId: groupId != null ? String(groupId) : null },
      time: Date.now(),
    };
    st.lastUnreadSeq = msg.seq;
    st.lastIncomingAt = Date.now();
    if (isOwnerQqSessionKey(key)) {
      onOwnerPrivateIncomingV2(key, st, msgText);
    }
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    st.recentMessages.push(msg);
    if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    st.unread.push(msg);
    if (st.unread.length > unreadLimit) st.unread.splice(0, st.unread.length - unreadLimit);
    saveSocialV2State();
    return msg;
  }

  function readThroughSeqV2(st, additional = []) {
    const seen = new Set(st.modelSeenSeqs || []);
    for (const msg of additional) if (Number.isSafeInteger(msg?.seq) && msg.seq > 0) seen.add(msg.seq);
    const seqs = st.unread.map((m) => m.seq).filter((seq) => Number.isSafeInteger(seq) && seq > 0);
    const lowestBuffered = seqs.length ? Math.min(...seqs) : Infinity;
    const lastUnread = Number.isSafeInteger(st.lastUnreadSeq) ? st.lastUnreadSeq : 0;
    let through = Number.isSafeInteger(st.lastReadThroughSeq) ? st.lastReadThroughSeq : 0;
    const reachable = (seq) => seen.has(seq) || (seq < lowestBuffered && seq <= lastUnread);
    while (through < lastUnread && reachable(through + 1)) through += 1;
    return through;
  }

  function noteModelMessagesV2(st, messages) {
    const unread = new Set(st.unread.map((m) => m.seq));
    st.modelSeenSeqs = new Set([...st.modelSeenSeqs || []].filter((seq) => unread.has(seq)));
    for (const msg of messages) {
      if (Number.isSafeInteger(msg?.seq) && msg.seq > 0 && unread.has(msg.seq)) st.modelSeenSeqs.add(msg.seq);
    }
    return readThroughSeqV2(st);
  }

  function requestedReadThroughSeqV2(st, body, isAgent) {
    if (!Object.prototype.hasOwnProperty.call(body, 'throughSeq')) return null;
    const seq = body.throughSeq;
    const max = isAgent ? readThroughSeqV2(st) : st.lastUnreadSeq;
    if (!Number.isSafeInteger(seq) || seq < 0 || seq > max || seq > st.lastUnreadSeq) {
      const error = new Error('throughSeq 必须是不超过已展示连续消息水位的非负安全整数；请先读取未读消息并使用返回的 readThroughSeq');
      error.statusCode = 400;
      throw error;
    }
    return seq;
  }

  function acknowledgeMessagesV2(st, throughSeq) {
    const before = st.unread.length;
    if (throughSeq === null) {
      st.unread = [];
      st.lastReadThroughSeq = st.lastUnreadSeq;
    } else {
      st.unread = st.unread.filter((m) => !Number.isSafeInteger(m.seq) || m.seq > throughSeq);
      st.lastReadThroughSeq = Math.max(st.lastReadThroughSeq || 0, throughSeq);
    }
    noteModelMessagesV2(st, []);
    return before - st.unread.length;
  }

  function recordSentMessagesV2(key, messages) {
    const cfg = getCfg();
    const st = getSocialV2State(key);
    const now = Date.now();
    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
    const list = Array.isArray(messages) ? messages : [];
    const msgIds = Array.isArray(messages?.messageIds) ? messages.messageIds : [];
    for (let i = 0; i < list.length; i++) {
      const msgText = redactKnownTokensOnly(String(list[i] ?? '')).slice(0, 200);
      const msgIdStr = msgIds[i] != null ? String(msgIds[i]) : null;
      st.recentMessages.push({
        ...(msgIdStr ? { messageId: msgIdStr } : {}),
        sender: '我',
        text: msgText,
        plain: msgText,
        quoteTargetIsSelf: false,
        isOwner: false,
        ownerLabel: '',
        isSelf: true,
        time: now + i * 1000,
      });
    }
    if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    if (isGroupSessionKey(key) && list.length > 0) {
      recordSmartChimeReply(st, { count: list.length, now });
    }
    if (isOwnerQqSessionKey(key) && list.length > 0) {
      onOwnerPrivateSentV2(key, st, list);
    }
    const joinedSent = list.map((x) => String(x ?? '')).join('\n');
    const pendingFc = pendingFactCheckByKey.get(key);
    if (pendingFc && (now - pendingFc.at) < 10 * 60_000 && joinedSent.includes('【基米求真】')) {
      factCheckStore.saveRecord({
        fingerprint: pendingFc.fingerprint || '',
        sessionKey: key,
        mode: pendingFc.mode || 'manual',
        preview: pendingFc.preview || joinedSent.slice(0, 80),
        reply: joinedSent,
      });
      pendingFactCheckByKey.delete(key);
    }
    saveSocialV2State();
    if (cfg.socialV2?.memoryV2?.enabled !== false) {
      for (const m of list) {
        sqliteMemory.recordEvent({
          scope: key,
          groupId: isGroupSessionKey(key) ? (parsePlatformKey(key)?.id || '') : '',
          userId: getSelfUserId() || '',
          nickname: getSelfDisplayName() || '我',
          text: String(m ?? ''),
          isSelf: true,
        });
      }
    }
    if (list.length > 0 && extensionManager) {
      void extensionManager.runHook('onAfterReply', { sessionKey: key, messages: list });
    }
    if (
      list.length > 0
      && cfg.socialV2?.memoryV2?.enabled !== false
      && cfg.socialV2?.affection?.enabled !== false
      && cfg.socialV2?.affection?.llmEvalEnabled !== false
      && cfg.socialV2?.affection?.autoBackgroundEval === true
      && now - (Number(st.lastAffectionEvalAt) || 0) > 30_000
      && typeof semanticAux?.evaluateAffectionWithLlm === 'function'
    ) {
      const maxVisibleSeqBg = readThroughSeqV2(st);
      const visibleBgPool = (Array.isArray(st.recentMessages) ? st.recentMessages : []).filter(
        (m) => m && !m.isSelf && (m.userId || m.sender) && !(Number.isSafeInteger(m.seq) && maxVisibleSeqBg > 0 && m.seq > maxVisibleSeqBg),
      );
      const recentBgWindow = visibleBgPool.slice(-4);
      const uniqueBgUids = new Set(recentBgWindow.map((m) => String(m.userId || m.sender || '')).filter(Boolean));
      const targetMsg = (parsePlatformKey(key)?.kind === 'private' || uniqueBgUids.size === 1)
        ? recentBgWindow[recentBgWindow.length - 1]
        : null;
      if (targetMsg) {
        st.lastAffectionEvalAt = now;
        const parsedAff = parsePlatformKey(key);
        const gid = parsedAff?.kind === 'group' ? parsedAff.id : 'private';
        const uid = parsedAff?.kind === 'private' ? parsedAff.id : String(targetMsg.userId || '');
        const nick = String(targetMsg.sender || '');
        const sliceEvents = st.recentMessages.slice(-16).map((m) => ({
          userId: m.userId != null ? String(m.userId) : '',
          nickname: m.sender || '',
          text: m.plain || m.text || '',
          isSelf: Boolean(m.isSelf),
        }));
        void (async () => {
          try {
            const det = uid ? sqliteMemory.getMemberDetail({ groupId: gid, userId: uid }) : null;
            if (det?.profile?.affinityLocked) return;
            const roleName = String(resolveSessionRole(key) || '哈基米').trim() || '哈基米';
            const evalOut = await semanticAux.evaluateAffectionWithLlm({
              roleName,
              nickname: nick || uid,
              userId: uid,
              currentScore: det?.profile?.affinity ?? 0,
              currentTrust: det?.profile?.trust ?? 0,
              currentIntimacy: det?.profile?.intimacy ?? 0,
              currentStage: det?.profile?.affinityStage?.label || '正常',
              dialogueEvents: sliceEvents,
            });
            if (Math.abs(Number(evalOut?.delta) || 0) >= 0.1 || Math.abs(Number(evalOut?.trustDelta) || 0) >= 0.1 || Math.abs(Number(evalOut?.intimacyDelta) || 0) >= 0.1) {
              sqliteMemory.applyAffectionDelta({
                groupId: gid,
                userId: uid,
                nickname: nick,
                delta: evalOut.delta,
                trustDelta: evalOut.trustDelta,
                intimacyDelta: evalOut.intimacyDelta,
                emotionTag: evalOut.emotionTag,
                emotionLabel: evalOut.emotionLabel,
                milestone: evalOut.milestone,
                isFriendlyBanter: evalOut.isFriendlyBanter,
                reason: evalOut.reason,
                source: 'llm_bg',
              });
              try {
                const d = Number(evalOut.delta) || 0;
                if (d > 0) companionState.nudgeMood({ dValence: Math.min(8, d * 2), dArousal: 2, reason: `${nick || '群友'}聊天聊得很投缘`, source: 'affection' });
                else if (d < 0 && !evalOut.isFriendlyBanter) companionState.nudgeMood({ dValence: Math.max(-12, d * 2.5), dArousal: 5, reason: `${nick || '群友'}让猫猫有点不开心`, source: 'affection' });
              } catch {}
            }
          } catch {}
        })();
      }
    }
  }

  function hasAtAllWithoutExplicitSelf(segments, selfId) {
    if (!Array.isArray(segments) || !segments.length) return false;
    const sid = String(selfId || getSelfUserId() || '').trim();
    let hasAll = false;
    let hasExplicitSelf = false;
    for (const seg of segments) {
      if (!seg || seg.type !== 'at') continue;
      const qq = String(seg.data?.qq ?? '').trim().toLowerCase();
      if (qq === 'all') hasAll = true;
      else if (sid && qq === sid) hasExplicitSelf = true;
    }
    return hasAll && !hasExplicitSelf;
  }

  const groupMutedFallback = new Map();

  function isGroupMutedNow(key) {
    if (!isGroupSessionKey(key)) return false;
    const now = Date.now();
    const stV2 = getSocialV2().conversations.get(key);
    if (stV2 && stV2.mutedUntil > 0) {
      if (stV2.mutedUntil > now) return true;
      stV2.mutedUntil = 0;
      saveSocialV2State();
    }
    const fb = groupMutedFallback.get(key) || 0;
    if (fb > now) return true;
    if (fb > 0) groupMutedFallback.delete(key);
    return false;
  }

  function markGroupMuted(key, durationSec, reason = 'group_ban') {
    const cKey = canonicalV2Key(key);
    if (!cKey || !isGroupSessionKey(cKey)) return;
    const durMs = Math.max(0, Number(durationSec) || 0) * 1000;
    const stV2 = getSocialV2State(cKey);
    if (durMs <= 0) {
      stV2.mutedUntil = 0;
      groupMutedFallback.delete(cKey);
      saveSocialV2State();
      log(`[mute-guard] 🔓 ${cKey} 已解除禁言（进入礼貌静默退避态，等待群内显式 @ 激活）`);
      appendActivity(`${cKey} 已解除禁言（等待显式 @ 激活）`);
      return;
    }
    const until = Date.now() + durMs;
    stV2.mutedUntil = until;
    stV2.postMuteWaitExplicitAt = true;
    groupMutedFallback.set(cKey, until);
    clearSocialV2Timers(cKey);
    cancelSocialTimers(cKey);
    drainPromptQueue(cKey, '群聊处于禁言期，已自动取消排队唤醒');
    saveSocialV2State();
    const mins = Math.max(1, Math.round(durMs / 60000));
    log(`[mute-guard] 🔇 ${cKey} 触发禁言自动退避（约 ${mins} 分钟，原因=${reason}），已挂起该群一切唤醒防空耗额度`);
    appendActivity(`${cKey} 禁言自动退避 ${mins} 分钟（暂停唤醒）`);
  }

  function handleGroupBanNotice(event) {
    if (!event || event.notice_type !== 'group_ban') return;
    const gid = event.group_id ?? event.groupId;
    if (gid == null) return;
    const cfg = getCfg();
    const channel = event?._channel === 'wechat' ? 'wechat' : 'qq';
    const key = convKey('group', String(gid), channel);
    if (!allowed('group', gid, cfg, channel)) return;
    const targetUid = String(event.user_id ?? '');
    const selfId = String(event.self_id ?? (channel === 'wechat' ? wechatHealth.selfId : getSelfUserId()) ?? '');
    if (targetUid !== '0' && (!selfId || targetUid !== selfId)) return;
    const sub = String(event.sub_type || '').toLowerCase();
    const duration = Number(event.duration) || 0;
    const lift = typeof isLiftBanEvent === 'function'
      ? isLiftBanEvent(sub, duration)
      : (sub === 'lift_ban' || (sub !== 'ban' && duration <= 0));
    if (lift) {
      markGroupMuted(key, 0, 'OneBot lift_ban');
    } else {
      const effectiveSec = duration > 0 ? duration : 12 * 3600;
      markGroupMuted(key, effectiveSec, targetUid === '0' ? '全员禁言' : '机器人被禁言');
    }
  }

  async function handleGroupIncreaseNotice(event) {
    if (!event || event.notice_type !== 'group_increase') return;
    const gid = event.group_id ?? event.groupId;
    const uid = event.user_id ?? event.userId;
    if (gid == null || uid == null) return;
    const cfg = getCfg();
    const currentMode = getCurrentMode();
    const channel = event?._channel === 'wechat' ? 'wechat' : 'qq';
    if (channel === 'qq') {
      try { getJoinRequestManager?.()?.markExternalGroupIncrease?.(gid, uid, event.operator_id ?? ''); } catch {}
    }
    const key = convKey('group', String(gid), channel);
    if (!allowed('group', gid, cfg, channel)) return;
    if (!modeAllowed(key, 'group', String(gid), cfg, currentMode, channel)) return;
    if (shouldBlockSilentReply(key) || isGroupMutedNow(key)) return;
    const welcomeCfg = cfg.socialV2?.groupWelcome;
    if (typeof shouldWelcomeGroupSession === 'function') {
      if (!shouldWelcomeGroupSession(welcomeCfg, key)) return;
    } else if (!welcomeCfg?.enabled) {
      return;
    }

    let nickname = '';
    try {
      nickname = await resolveGroupMemberName(Number(gid), String(uid), channel) || '';
    } catch {}
    if (!nickname && channel === 'qq') {
      try {
        const stranger = await getBot().call('get_stranger_info', { user_id: Number(uid) }, { timeoutMs: 3000 });
        nickname = sanitizeDisplayName(stranger?.nickname || '') || '';
      } catch {}
    }

    const res = groupWelcomeTracker.evaluate({
      groupId: gid,
      userId: uid,
      selfId: event.self_id ?? (channel === 'wechat' ? wechatHealth.selfId : getSelfUserId()),
      nickname,
      rawCfg: welcomeCfg,
    });
    if (!res.shouldWelcome) return;

    if (res.mode === 'ai' && currentMode === 'reserved2' && !getSocialV2().paused) {
      const displayName = sanitizeDisplayName(nickname) || `QQ ${uid}`;
      const welcomeText = `[新人入群] ${displayName} (${uid}) 刚刚加入了群聊`;
      appendSocialV2Message(key, '系统', welcomeText, welcomeText, false, false, null, [], String(uid), []);
      appendActivity(`${key} 新人入群（AI 欢迎触发）：${displayName} (${uid})`);
      const st = getSocialV2State(key);
      if (!st.bootstrapSent) {
        st.bootstrapSent = true;
        saveSocialV2State();
        scheduleWakeV2(key, 'bootstrap');
      } else {
        scheduleWakeV2(key, 'group_increase');
      }
      return;
    }

    if (res.mode === 'template') {
      const assertSendAllowed = captureSendGuard(key, { ai: false, explicitAllow: true });
      try {
        assertSendAllowed();
        const segs = [
          { type: 'at', data: { qq: String(uid) } },
          text(' ' + res.text),
        ];
        const sent = await withTimeout(getBotForKey(key).sendGroupMessage(Number(gid), segs), SEND_TIMEOUT_MS, `群欢迎 ${key}`);
        rememberSelfSentMessageId(key, sent?.message_id);
        const rMsg = `@${nickname || uid} ${res.text}`;
        const rec = [rMsg];
        if (sent?.message_id != null) rec.messageIds = [String(sent.message_id)];
        recordSentMessagesV2(key, rec);
        log(`[group-welcome] 已发送入群欢迎 ${key} -> ${uid}: ${res.text}`);
        appendActivity(`${key} 新人入群欢迎（0 Token 模板）：${nickname || uid}`);
      } catch (err) {
        log(`[group-welcome] 发送入群欢迎失败 ${key}:`, err?.message ?? err);
      }
    }
  }

  const pad2 = (n) => (n < 10 ? `0${n}` : String(n));

  function localClockText(ms) {
    const d = new Date(Number(ms));
    if (!Number.isFinite(d.getTime())) return '';
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function timeSenseCfg() {
    const wake = getCfg().socialV2?.wake ?? {};
    const boundedMin = (value, fallback, min, max) => {
      const n = Number(value);
      return Number.isFinite(n) && n >= min ? Math.min(max, Math.round(n)) : fallback;
    };
    const chatMin = boundedMin(wake.staleChatMinutes, 10, 1, 600);
    const silentMin = Math.max(chatMin, boundedMin(wake.staleSilentMinutes, 120, 5, 2880));
    return { chatMin, silentMin };
  }

  function wakeReasonSeq(reason) {
    const match = /@seq(\d+)$/.exec(String(reason ?? '').trim());
    if (!match) return null;
    const seq = Number(match[1]);
    return Number.isSafeInteger(seq) && seq > 0 ? seq : null;
  }

  function findV2MessageBySeq(st, seq) {
    if (!st || !Number.isSafeInteger(seq)) return null;
    for (const list of [st.unread, st.recentMessages]) {
      const hit = (Array.isArray(list) ? list : []).find((m) => m && m.seq === seq);
      if (hit) return hit;
    }
    return null;
  }

  function buildTimeSenseLine(st, opts = {}) {
    const now = Date.now();
    const newest = [...(Array.isArray(st.unread) ? st.unread : [])].reverse().find((m) => m && !m.isSelf)
      || [...(Array.isArray(st.recentMessages) ? st.recentMessages : [])].reverse().find((m) => m && !m.isSelf)
      || null;
    if (!newest) return '';
    const ageText = describeAge(newest.time, now);
    if (!ageText) return '';
    const { chatMin, silentMin } = timeSenseCfg();
    const sender = String(newest.sender || '未知');
    const ageMin = Math.max(0, Math.floor((now - Number(newest.time)) / 60000));
    const staleNow = ageMin >= chatMin;
    const tooOld = ageMin >= silentMin;
    if (opts?.compact && !staleNow) {
      return `【时间】现在 ${localClockText(now)}；最新来自「${sender}」（${ageText}前，${localClockText(newest.time)}）。\n\n`;
    }
    const lines = [
      `【时间感：先看消息多旧，再决定怎么开口】现在 ${localClockText(now)}；最新一条来自「${sender}」，是 ${ageText} 之前发的（${localClockText(newest.time)}）。`,
      '- 消息里的 at 是本地时间、ago 是距现在多久；开口前先确认最新那条的 ago，不要凭感觉当成"刚刚"。',
      `- ${chatMin} 分钟以内：正常接，当实时对话。`,
    ];
    if (silentMin > chatMin) {
      lines.push(`- ${chatMin}～${silentMin} 分钟：可以接，但别用"刚""哈哈哈刚看到"这类实时语气；先确认这个话题还在不在、对方还在不在。`);
    }
    lines.push(`- 超过 ${silentMin} 分钟：默认不回，直接 qq_mark_read 收尾；只有当那条明确是找你/提问你、而且回答现在仍然有用时才回，并且开头要带时间感（"这条我才看到""过了挺久才看到"）。`);
    if (staleNow) {
      lines.push(`⚠️ 本次属于「旧账」：最新消息已经是 ${ageText} 前，${tooOld ? `超过 ${silentMin} 分钟` : `超过 ${chatMin} 分钟`}。不要用秒回语气，也不要把别人的旧话题当现在的事接。`);
    }
    return `${lines.join('\n')}\n\n`;
  }

  const inFlightPreCacheJobs = new Map();
  let lastMediaCachePruneAt = 0;
  let mediaCachePruneRunning = false;

  function scheduleAsyncMediaCachePrune(cacheDir, { minIntervalMs = 60_000, keepCount = 40 } = {}) {
    const now = Date.now();
    if (mediaCachePruneRunning || (now - lastMediaCachePruneAt) < minIntervalMs) return;
    mediaCachePruneRunning = true;
    lastMediaCachePruneAt = now;
    void (async () => {
      try {
        const names = await fs.promises.readdir(cacheDir);
        const matched = names.filter((n) => /^img_[0-9a-f]{12,40}\.(?:png|jpe?g|webp|gif)$/i.test(n));
        if (matched.length <= keepCount) return;
        const statList = await Promise.all(matched.map(async (n) => {
          const p = path.join(cacheDir, n);
          try {
            const st = await fs.promises.stat(p);
            return { p, mtimeMs: st.mtimeMs || 0 };
          } catch {
            return null;
          }
        }));
        const sorted = statList.filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const stale of sorted.slice(keepCount)) {
          try { await fs.promises.unlink(stale.p); } catch {}
        }
      } catch {} finally {
        mediaCachePruneRunning = false;
      }
    })();
  }

  async function preCacheWakeSnapshotImages(key, wakeSnapshot, { maxImages = 2, timeoutMs = 2200 } = {}) {
    try {
      const msgs = Array.isArray(wakeSnapshot?.messages) ? wakeSnapshot.messages : [];
      if (!msgs.length || typeof findMessageMedia !== 'function' || typeof fetchMediaData !== 'function') return [];
      const candidates = [];
      for (let i = msgs.length - 1; i >= 0 && candidates.length < maxImages; i -= 1) {
        const m = msgs[i];
        if (!m) continue;
        const msgRef = m.messageId ?? m.seq;
        if (msgRef === undefined || msgRef === null || msgRef === '') continue;
        const media = findMessageMedia(key, String(msgRef));
        if (!Array.isArray(media) || !media.length) continue;
        const imgItems = media.filter((it) => it && it.kind !== 'video' && it.kind !== 'record' && it.kind !== 'audio');
        if (!imgItems.length) continue;
        candidates.push({ messageId: m.messageId ?? m.seq, items: imgItems.slice(0, maxImages - candidates.length) });
      }
      if (!candidates.length) return [];

      const cacheDir = path.join(STATE_DIR, 'media-cache');
      await fs.promises.mkdir(cacheDir, { recursive: true });
      const MIME_EXT = {
        'image/png': 'png',
        'image/jpeg': 'jpg',
        'image/jpg': 'jpg',
        'image/webp': 'webp',
        'image/gif': 'gif',
      };

      const slotResults = new Array(candidates.length).fill(null);
      const runCandidate = async (cand, slotIdx) => {
        const dedupeKey = `${key}::${String(cand.messageId)}`;
        let task = inFlightPreCacheJobs.get(dedupeKey);
        if (!task) {
          task = (async () => {
            const fetched = await fetchMediaData(cand.items, { sessionKey: key }).catch(() => []);
            const saved = [];
            for (const item of (Array.isArray(fetched) ? fetched : [])) {
              if (!item?.data || !item?.mimeType) continue;
              const ext = MIME_EXT[String(item.mimeType).toLowerCase()];
              if (!ext) continue;
              const buf = Buffer.from(item.data, 'base64');
              if (!buf.length || buf.length > 4 * 1024 * 1024) continue;
              const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
              const fileName = `img_${hash}.${ext}`;
              const filePath = path.join(cacheDir, fileName);
              try {
                await fs.promises.writeFile(filePath, buf, { flag: 'wx' });
              } catch (wErr) {
                if (wErr?.code !== 'EEXIST') {
                  try { await fs.promises.writeFile(filePath, buf); } catch {}
                }
              }
              saved.push({ messageId: cand.messageId, filePath });
            }
            return saved;
          })().finally(() => {
            inFlightPreCacheJobs.delete(dedupeKey);
          });
          inFlightPreCacheJobs.set(dedupeKey, task);
        }
        const saved = await task.catch(() => []);
        slotResults[slotIdx] = Array.isArray(saved) ? saved : [];
      };

      const allDonePromise = Promise.all(candidates.map((cand, idx) => runCandidate(cand, idx)));
      let timer = null;
      const budgetMs = Math.max(150, Number(timeoutMs) || 2200);
      try {
        const deadlinePromise = new Promise((resolve) => {
          timer = setTimeout(resolve, budgetMs);
          timer.unref?.();
        });
        await Promise.race([allDonePromise, deadlinePromise]);
      } finally {
        if (timer) clearTimeout(timer);
      }

      const completed = [];
      for (const group of slotResults) {
        if (!Array.isArray(group)) continue;
        for (const it of group) {
          if (completed.length >= maxImages) break;
          completed.push(it);
        }
        if (completed.length >= maxImages) break;
      }

      scheduleAsyncMediaCachePrune(cacheDir);
      return completed;
    } catch {
      return [];
    }
  }

  function buildWakeSnapshotV2(key, opts = {}) {
    const context = getCfg().socialV2?.context ?? {};
    if (context.inlineWakeMessages === false || (!v2ToolEnabled('getUnread') && !v2ToolEnabled('getRecent'))) return null;
    const st = getSocialV2State(key);
    const minRecentAfterSeq = Math.max(0, Number(opts?.minRecentAfterSeq) || 0);
    const bounded = (name, fallback, min, max) => {
      const value = Number(context[name] ?? fallback);
      return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
    };
    const maxChars = bounded('wakeMaxChars', 6000, 500, 20000);
    const maxUnread = bounded('wakeMessageLimit', 12, 1, 100);
    const maxRecent = bounded('wakeRecentLimit', 4, 0, 20);
    const now = Date.now();
    const newestIncoming = [...(Array.isArray(st.unread) ? st.unread : [])].reverse()
      .find((m) => m && !m.isSelf) || null;
    const newestAgo = newestIncoming ? describeAge(newestIncoming.time, now) : '';
    const packet = {
      messages: [],
      recent: [],
      now: localClockText(now),
      ...(newestAgo ? { newestAgo } : {}),
      unreadCount: st.unread.length,
      includedUnreadCount: 0,
      readThroughSeq: readThroughSeqV2(st),
      partial: st.unread.length > 0,
    };
    const tryAdd = (field, msg) => {
      const previousThrough = packet.readThroughSeq;
      packet[field].push(compactModelMessage(msg, { now }));
      packet.includedUnreadCount = packet.messages.length;
      packet.readThroughSeq = readThroughSeqV2(st, [...packet.messages, ...packet.recent]);
      packet.partial = packet.messages.length < st.unread.length;
      if (JSON.stringify(packet).length <= maxChars) return true;
      packet[field].pop();
      packet.includedUnreadCount = packet.messages.length;
      packet.readThroughSeq = previousThrough;
      packet.partial = packet.messages.length < st.unread.length;
      return false;
    };
    if (v2ToolEnabled('getUnread')) {
      for (const msg of st.unread.slice(0, maxUnread)) if (!tryAdd('messages', msg)) break;
    }
    if (v2ToolEnabled('getRecent') && maxRecent > 0) {
      const unread = new Set(st.unread.map((m) => m.seq));
      const recent = st.recentMessages
        .filter((m) => (!Number.isSafeInteger(m.seq) || !unread.has(m.seq))
          && (!minRecentAfterSeq || (Number.isSafeInteger(m.seq) && m.seq > minRecentAfterSeq)))
        .slice(-maxRecent);
      for (const msg of recent.reverse()) if (!tryAdd('recent', msg)) break;
      packet.recent.reverse();
    }
    return packet;
  }

  function replyTimingV2(st) {
    const cfg = getCfg();
    const minimum = Number(cfg.socialV2?.wait?.minQuietAfterNewMs);
    const minQuietMs = Number.isFinite(minimum) ? Math.max(0, minimum) : 10000;
    const maxQuietMs = Math.max(minQuietMs, Math.min(120000, Number(cfg.socialV2?.wait?.maxMs) || 600000));
    const quietMs = Math.min(maxQuietMs, Math.max(minQuietMs, Math.round(suggestQuietMsV2(st)) || 0));
    const value = Number(st.lastIncomingAt);
    const elapsedMs = Number.isFinite(value) && value > 0 ? Math.max(0, Date.now() - value) : 0;
    return { purpose: 'reply', quietMs, remainingQuietMs: Math.max(0, quietMs - elapsedMs) };
  }

  function selfIdentityTextV2() {
    const name = String(getSelfDisplayName() || '').trim();
    const id = String(getSelfUserId() || '').trim();
    if (!name && !id) return '';
    const label = name ? `「${name}」` : '（昵称未取到）';
    const idText = id ? `（QQ ${id}）` : '';
    const callBits = name
      ? `消息里出现「@${name}」、有人叫「${name}」、或引用你的消息，指的都是你 —— 不要当成别人`
      : '被 @、被叫到你的昵称、或引用你的消息，指的都是你 —— 不要当成别人';
    return `【你的身份】你在 QQ 上的昵称是${label}${idText}。${callBits}；群名片可能与昵称不同，at/引用段里带${id ? ` ${id} ` : '你的 QQ 号'}就是在叫你。\n\n`;
  }

  return {
    appendSocialV2PokeImpl,
    recordSentMessagesV2,
    hasAtAllWithoutExplicitSelf,
    groupMutedFallback,
    isGroupMutedNow,
    markGroupMuted,
    handleGroupBanNotice,
    handleGroupIncreaseNotice,
    readThroughSeqV2,
    noteModelMessagesV2,
    requestedReadThroughSeqV2,
    acknowledgeMessagesV2,
    localClockText,
    timeSenseCfg,
    wakeReasonSeq,
    findV2MessageBySeq,
    buildTimeSenseLine,
    preCacheWakeSnapshotImages,
    buildWakeSnapshotV2,
    replyTimingV2,
    selfIdentityTextV2,
  };
}
