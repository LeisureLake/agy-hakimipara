import { truncateText } from '../md-to-plain.js';
import { isGroupSessionKey } from '../platform-key.js';
import { GEN1_ROLE_LINE_RE } from '../role-card.js';
import { looksLikeUnfinished } from '../v2-wait.js';
import {} from '../v5/qq-context.js';
import {} from './v5-qq-transport.js';
function createParticipation(base) {
  const { canonicalV2Key, cfg, isDirectedAtAi } = base;
  function normalizeSessionHintOverrideEntry(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out = {};
    if (typeof raw.participationHintEnabled === 'boolean') out.participationHintEnabled = raw.participationHintEnabled;
    if (typeof raw.proactiveHintEnabled === 'boolean') out.proactiveHintEnabled = raw.proactiveHintEnabled;
    return Object.keys(out).length ? out : null;
  }
  function resolveSessionPromptHintsV2(key) {
    const canonical = canonicalV2Key(key) || String(key ?? '').trim();
    const wakeCfg = cfg.socialV2?.wake ?? {};
    const globalParticipation = wakeCfg.participationHintEnabled !== false;
    const globalProactive = wakeCfg.proactiveHintEnabled !== false;
    const rawMap =
      wakeCfg.sessionHintOverrides && typeof wakeCfg.sessionHintOverrides === 'object' && !Array.isArray(wakeCfg.sessionHintOverrides)
        ? wakeCfg.sessionHintOverrides
        : {};
    const ov = canonical ? normalizeSessionHintOverrideEntry(rawMap[canonical]) : null;
    return {
      participationHintEnabled: typeof ov?.participationHintEnabled === 'boolean' ? ov.participationHintEnabled : globalParticipation,
      proactiveHintEnabled: typeof ov?.proactiveHintEnabled === 'boolean' ? ov.proactiveHintEnabled : globalProactive,
      override: ov,
      global: {
        participationHintEnabled: globalParticipation,
        proactiveHintEnabled: globalProactive,
      },
    };
  }
  function formatParticipationV2(st, key) {
    if (!st) return '';
    const targetKey = String(key || st.key || '').trim();
    if (!resolveSessionPromptHintsV2(targetKey).participationHintEnabled) return '';
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const fiveMin = 5 * 60 * 1000;
    const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
    const aiCount = recent.filter((m) => m && m.isSelf && now - (Number(m.time) || 0) < hour).length;
    const otherCount = recent.filter((m) => m && !m.isSelf && now - (Number(m.time) || 0) < hour).length;
    if (!aiCount && !otherCount) return '';
    const fiveMinOthers = recent.filter((m) => m && !m.isSelf && now - (Number(m.time) || 0) < fiveMin);
    const activeSenders = new Set(fiveMinOthers.map((m) => m && (m.sender || m.user_id || '?'))).size;
    const directUnread = Array.isArray(st.unread) ? st.unread.filter((m) => m && isDirectedAtAi(String(m.plain || m.text || ''))).length : 0;
    const lastAiGap = now - (Number(st.lastAiReplyAt) || 0);
    const recentAi2m = recent.filter((m) => m && m.isSelf && now - (Number(m.time) || 0) < 2 * 60 * 1000).length;
    let hint = '';
    if (directUnread > 0) {
      hint = '有人直接找你，优先回应；其余热闹可以挑着参与。';
    } else if (recentAi2m >= 2) {
      hint = '你刚刚已经连回过好几次了，这轮可以少说，但别直接消失；有值得接的仍要自然接一句。';
    } else if (lastAiGap < 120000) {
      hint = '你刚说过话，先听一会儿；有能接住的话再自然接，不用硬等点名。';
    } else if (aiCount >= 5) {
      hint = '你最近发言偏多，这轮可以少说，但遇到真正想说的仍主动说。';
    } else if (fiveMinOthers.length >= 10 || (fiveMinOthers.length >= 6 && activeSenders >= 3)) {
      hint = `群聊正热（近5分钟${fiveMinOthers.length}条${activeSenders ? `/${activeSenders}人` : ''}在聊），不用逐条关注；挑最值得接的一句主动参与，插不上再潜水。`;
    } else if (otherCount >= 10 && aiCount === 0) {
      hint = '群聊很热闹但没叫你，可以插一句有趣的，或只看不说。';
    } else if (otherCount < 3 && aiCount > 0) {
      hint = '群聊有点冷，不要一个人撑场；但有想法时仍可主动抛一句。';
    } else if (aiCount <= 1 && otherCount >= 10) {
      hint = '这轮可以简短接一句，别潜水；挑一个点参与。';
    }
    const burstText = fiveMinOthers.length ? `；近5分钟群聊 ${fiveMinOthers.length} 条${activeSenders ? `/${activeSenders}人` : ''}` : '';
    return `【参与度参考】你最近 1 小时发言 ${aiCount} 次，群友发言 ${otherCount} 条${burstText}。${hint}`;
  }
  function suggestQuietMsV2(st) {
    const defaultMs = Number(cfg.socialV2?.wait?.defaultQuietMs) || 8000;
    if (!st) return defaultMs;
    const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
    const last = [...recent].reverse().find((m) => m && !m.isSelf);
    if (!last) return defaultMs;
    const msgTxt = String(last.tail || last.plain || last.text || '').trim();
    if (looksLikeUnfinished(msgTxt)) return 12000;
    const burst = recent.filter((m) => m && !m.isSelf && Date.now() - Number(m.time || 0) < 15000).length;
    if (burst >= 3) return 12000;
    return defaultMs;
  }
  return {
    normalizeSessionHintOverrideEntry,
    resolveSessionPromptHintsV2,
    formatParticipationV2,
    suggestQuietMsV2,
  };
}
function createSessionMemory(base, redactKnownTokensOnly) {
  const { cfg, saveSocialV2State, getSelfNickname, selfNickname, deps, wechatHealth } = base;
  function appendMemoryV2(st, category, content, extra = {}) {
    if (!st || cfg?.socialV2?.memoryV2?.enabled === false) return;
    const textVal = redactKnownTokensOnly(String(content ?? '')).trim();
    const cat = String(category || '').trim();
    if (Array.isArray(st.pendingThoughts)) {
      st.pendingThoughts = st.pendingThoughts.filter((t) => t && (!t.expiresAt || Date.now() < Number(t.expiresAt)));
    }
    if (Array.isArray(st.activeTopics)) {
      st.activeTopics = st.activeTopics.filter((t) => t && (!t.lastMentionAt || Date.now() - Number(t.lastMentionAt) < 24 * 60 * 60 * 1000));
    }
    if (cat === 'activeTopic' && textVal) {
      if (!Array.isArray(st.activeTopics)) st.activeTopics = [];
      const existing = st.activeTopics.find((t) => t && String(t.text || '') === textVal);
      if (existing) {
        existing.lastMentionAt = Date.now();
        if (Array.isArray(extra.participants)) {
          const set = new Set([...(existing.participants || []), ...extra.participants.map((p) => redactKnownTokensOnly(String(p)))]);
          existing.participants = [...set].slice(0, 10);
        }
        if (extra.pendingQuestion) existing.pendingQuestion = truncateText(redactKnownTokensOnly(String(extra.pendingQuestion)), 200);
      } else {
        st.activeTopics.push({
          text: truncateText(textVal, 200),
          lastMentionAt: Date.now(),
          participants: Array.isArray(extra.participants) ? extra.participants.map((p) => redactKnownTokensOnly(String(p))).slice(0, 10) : [],
          pendingQuestion: redactKnownTokensOnly(String(extra.pendingQuestion || '')).slice(0, 200),
        });
      }
      if (st.activeTopics.length > 20) st.activeTopics.splice(0, st.activeTopics.length - 20);
    } else if (cat === 'pendingThought' && textVal) {
      if (!Array.isArray(st.pendingThoughts)) st.pendingThoughts = [];
      const existing = st.pendingThoughts.find((t) => t && String(t.text || '') === textVal);
      if (existing) {
        existing.createdAt = Date.now();
        existing.expiresAt = Date.now() + (Number(extra.expiresAtMs) || 2 * 60 * 60 * 1000);
        if (extra.motivation) existing.motivation = redactKnownTokensOnly(String(extra.motivation)).slice(0, 50);
      } else {
        st.pendingThoughts.push({
          text: textVal.slice(0, 200),
          createdAt: Date.now(),
          expiresAt: Date.now() + (Number(extra.expiresAtMs) || 2 * 60 * 60 * 1000),
          motivation: redactKnownTokensOnly(String(extra.motivation || 'curiosity')).slice(0, 50),
        });
      }
      if (st.pendingThoughts.length > 20) st.pendingThoughts.splice(0, st.pendingThoughts.length - 20);
    } else if (cat === 'memberImpression') {
      const target = String(extra.target || '').trim();
      if (!target || ['__proto__', 'constructor', 'prototype'].includes(target)) return;
      if (!st.memberImpressions || typeof st.memberImpressions !== 'object') st.memberImpressions = {};
      const old = st.memberImpressions[target] || {};
      const traits = Array.isArray(old.traits) ? old.traits.slice(0, 10) : [];
      if (textVal && !traits.includes(textVal.slice(0, 50))) traits.push(textVal.slice(0, 50));
      st.memberImpressions[target] = {
        traits,
        interactionCount: (Number(old.interactionCount) || 0) + 1,
        lastSeenAt: Date.now(),
      };
      const impressionEntries = Object.entries(st.memberImpressions);
      if (impressionEntries.length > 50) {
        impressionEntries.sort((a, b) => (Number(a[1]?.lastSeenAt) || 0) - (Number(b[1]?.lastSeenAt) || 0));
        for (let i = 0; i < impressionEntries.length - 50; i++) {
          delete st.memberImpressions[impressionEntries[i][0]];
        }
      }
    }
    saveSocialV2State();
  }
  // 锚点：在主流程装配阶段紧跟执行 loadSocialV2State();
  function getSelfNickCandidates(sessionKey = '') {
    const liveSelfNick = typeof getSelfNickname === 'function' ? getSelfNickname() : selfNickname;
    const k = String(sessionKey || '')
      .trim()
      .toLowerCase();
    const groupCard =
      !k.startsWith('wechat:') && isGroupSessionKey(sessionKey) && typeof deps.getCachedSelfGroupCard === 'function'
        ? String(deps.getCachedSelfGroupCard(sessionKey) || '').trim()
        : '';
    const rawList = k.startsWith('wechat:') ? [wechatHealth?.nickname, cfg.wechat?.selfName, liveSelfNick] : [groupCard, liveSelfNick];
    return [
      ...new Set(
        rawList
          .map((n) =>
            String(n || '')
              .trim()
              .toLowerCase(),
          )
          .filter(Boolean),
      ),
    ];
  }
  return { appendMemoryV2, getSelfNickCandidates };
}
function createRoleHints(base) {
  const {
    resolveSessionRole,
    cfg,
    getState,
    state,
    isAgyBackend,
    api,
    roleCardSignature,
    roleInjectStore,
    saveRoleInjectStore,
    resolveRoleAnchorText,
    readRoleState,
    roleHintForMode,
    convertExampleSpacesToComma,
  } = base;
  function roleSessionTag(key) {
    const liveState = getState ? getState() : state;
    return key ? String(liveState?.sessions?.[key] ?? '') : '';
  }
  function roleForWake(key, { allowStub = true, forceFull = false, readOnly = false } = {}) {
    const activeRole = resolveSessionRole(key);
    if (!activeRole) return { text: '', full: false };
    if (readOnly && forceFull) return { text: currentRoleHintV2(key), full: true };
    const every = Math.max(1, Number(cfg.role?.injectEveryNWakes) || 12);
    const sessionTag = roleSessionTag(key);
    const cs = sessionTag && isAgyBackend && api.getSessionContextStats ? api.getSessionContextStats(sessionTag) : null;
    const rotTag = cs ? `:r${Number(cs.rotationCount) || 0}` : '';
    const curConvId = String(cs?.conversationId || '').trim();
    const sig = `${roleCardSignature(activeRole)}@${sessionTag}${rotTag}`;
    let full = true;
    if (key && allowStub) {
      const store = roleInjectStore();
      const base = store[key] && typeof store[key] === 'object' ? store[key] : { sig: '', n: 0 };
      const rec = readOnly ? { ...base } : base;
      const n = Math.max(0, Number(rec.n) || 0);
      const now = Date.now();
      const configuredWindow = Number(cfg.role?.injectDedupeWindowMs);
      const dedupeMs = Number.isFinite(configuredWindow) ? configuredWindow : 8000;
      const elapsed = now - Number(rec.lastAt);
      const sameWake = dedupeMs > 0 && rec.lastAt && elapsed < dedupeMs && rec.sig === sig;
      if (rec.lastAt && elapsed >= Math.max(60_000, Number(cfg.role?.reanchorIdleMs) || 2700_000)) rec.sig = '';
      const freshUnderlying = Boolean(cs && !curConvId);
      const convSwitched = Boolean(rec.convId && curConvId && rec.convId !== curConvId);
      if (forceFull || freshUnderlying || convSwitched || rec.sig !== sig) {
        Object.assign(rec, { sig, convId: curConvId, n: 1, lastFull: true, lastAt: now });
        full = true;
      } else if (sameWake) {
        if (curConvId && !rec.convId) rec.convId = curConvId;
        full = rec.lastFull === true;
      } else {
        if (curConvId && !rec.convId) rec.convId = curConvId;
        const lockPrefix = Boolean(curConvId) && cfg.role?.lockPrefixInActiveConv !== false;
        full = every <= 1 ? true : lockPrefix ? false : n % every === 0;
        Object.assign(rec, { n: n + 1, lastFull: full, lastAt: now });
      }
      if (!readOnly) {
        store[key] = rec;
        saveRoleInjectStore();
      }
    }
    if (!full) {
      const anchor = resolveRoleAnchorText?.(activeRole, key) || '';
      return {
        text: anchor
          ? `【当前角色】${activeRole}（灵魂锚点：${anchor}；完整角色卡已在本会话前面给过，需要回顾请调用 qq_get_prompt(section="role")）`
          : `【当前角色】${activeRole}（角色卡已在本会话前面完整给过，继续按它说话；需要回顾请调用 qq_get_prompt(section="role")）`,
        full: false,
      };
    }
    return { text: currentRoleHintV2(key), full: true };
  }
  function currentRoleHintV2(key = null) {
    const targetRole = key ? resolveSessionRole(key) : readRoleState().role;
    const raw = roleHintForMode('v2', targetRole ?? '', key);
    if (!raw) return '';
    const lines = raw.split('\n');
    const kept = [];
    let inExampleSection = false;
    for (const line of lines) {
      if (/^##\s*.*回复示例/.test(line)) {
        inExampleSection = true;
        kept.push(line.replace(/（空格代表前后分两条消息回答）/, '（示例中已用逗号表示停顿；想分多条请用数组）'));
        continue;
      }
      if (inExampleSection && /^#{1,2}\s/.test(line)) {
        inExampleSection = false;
      }
      if (inExampleSection) {
        kept.push(convertExampleSpacesToComma(line));
      } else if (!GEN1_ROLE_LINE_RE.test(line)) {
        kept.push(line);
      }
    }
    return kept.join('\n');
  }
  return { roleForWake, currentRoleHintV2 };
}
export function createSessionTools(base, redact) {
  return { ...createParticipation(base), ...createSessionMemory(base, redact), ...createRoleHints(base) };
}
