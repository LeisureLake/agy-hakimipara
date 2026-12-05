// ── 发言模式（reserved2）配置 ─────────────────────────────────────────
let v2MeasuredInitTokens = null;

function syncV2PresetCards(activeId) {
  document.querySelectorAll('[data-v2-eco-preset]').forEach((btn) => {
    const on = btn.dataset.v2EcoPreset === activeId;
    btn.classList.toggle('primary', on);
    btn.classList.toggle('is-active', on);
    const act = btn.querySelector('.v2-preset-action');
    if (act) act.textContent = on ? '当前生效' : '切换';
  });
}

function updateV2PromptOverheadCard() {
  const tokEl = document.getElementById('v2OhTokens');
  if (!tokEl) return;
  const toolEls = Array.from(document.querySelectorAll('[data-v2-tool]'));
  const toolsAll = toolEls.length;
  const toolsOn = toolEls.filter((el) => el.checked).length;
  const schemaTok = toolsOn * 72;
  const schemaFull = toolsAll * 72;

  const readV2Int = (id, fallback, min, max) => {
    const raw = document.getElementById(id)?.value;
    const n = (raw !== '' && raw != null && Number.isFinite(Number(raw))) ? Number(raw) : fallback;
    return Math.min(max, Math.max(min, n));
  };
  const unreadLimit = readV2Int('v2ContextUnreadLimit', 30, 0, 60);
  const stickerEnabled = document.getElementById('v2StickerEnabled')?.checked !== false;
  const stickerInclude = document.getElementById('v2StickerIncludePrompt')?.checked !== false;
  const stickerMax = readV2Int('v2StickerPromptMax', 8, 0, 30);
  const recOn = document.getElementById('v2ProvideRecommendations')?.checked !== false;
  const preSleepOn = document.getElementById('v2PreSleepWaitEnabled')?.checked === true;
  const proactiveOn = document.getElementById('v2ProactiveEnabled')?.checked === true;

  const baseTok = 680;
  const curTok = baseTok
    + schemaTok
    + unreadLimit * 28
    + (stickerEnabled && stickerInclude ? stickerMax * 24 : 0)
    + (recOn ? 160 : 0)
    + (preSleepOn ? 110 : 0)
    + (proactiveOn ? 120 : 0);
  const fullTok = baseTok + schemaFull + 30 * 28 + 8 * 24 + 160 + 110 + 120;
  const curPct = fullTok > 0 ? Math.min(100, Math.max(1, Math.round((curTok / fullTok) * 100))) : 100;
  const savedPct = Math.max(0, 100 - curPct);
  const fmt = (n) => Math.round(n).toLocaleString('zh-CN');

  tokEl.textContent = fmt(curTok);
  const tagEl = document.getElementById('v2OhTag');
  if (tagEl) tagEl.textContent = savedPct <= 2 ? '满配，未裁剪' : `已精简 ${savedPct}%`;
  const fillEl = document.getElementById('v2OhFill');
  if (fillEl) fillEl.style.width = `${curPct}%`;
  const curPctEl = document.getElementById('v2OhCurPct');
  if (curPctEl) curPctEl.textContent = `${curPct}%`;
  const savedPctEl = document.getElementById('v2OhSavedPct');
  if (savedPctEl) savedPctEl.textContent = `${savedPct}%`;
  const fullTokEl = document.getElementById('v2OhFullTok');
  if (fullTokEl) fullTokEl.textContent = fmt(fullTok);

  const toolsOnEl = document.getElementById('v2OhToolsOn');
  if (toolsOnEl) toolsOnEl.textContent = String(toolsOn);
  const toolsAllEl = document.getElementById('v2OhToolsAll');
  if (toolsAllEl) toolsAllEl.textContent = String(toolsAll);
  const schemaTokEl = document.getElementById('v2OhSchemaTok');
  if (schemaTokEl) schemaTokEl.textContent = fmt(schemaTok);
  const schemaFullEl = document.getElementById('v2OhSchemaFull');
  if (schemaFullEl) schemaFullEl.textContent = fmt(schemaFull);
  const initTokEl = document.getElementById('v2OhInitTok');
  if (initTokEl) initTokEl.textContent = fmt(v2MeasuredInitTokens > 0 ? v2MeasuredInitTokens : curTok);

  const probPct = Math.round((Number(document.getElementById('v2RecProb')?.value) || 0) * 100);
  const maxHour = Number(document.getElementById('v2MaxWakeHour')?.value) || 0;
  const wakeCapEl = document.getElementById('v2OhWakeCap');
  if (wakeCapEl) wakeCapEl.textContent = maxHour > 0 ? `${maxHour} 次/时 · ${probPct}%` : `${probPct}%`;

  const liveEl = document.getElementById('v2OhLiveState');
  if (liveEl) {
    const dirty = typeof v2Dirty !== 'undefined' && v2Dirty.size > 0;
    liveEl.textContent = dirty ? '有未保存修改' : '已热生效';
    liveEl.classList.toggle('is-dirty', dirty);
  }
}

async function fetchV2MeasuredPromptAudit() {
  try {
    const r = await api('/api/usage/prompt-audit?limit=1');
    const tok = Number(r?.latest?.totalTokens) || 0;
    if (tok > 0) {
      v2MeasuredInitTokens = tok;
      updateV2PromptOverheadCard();
    }
  } catch {}
}

async function loadV2Config() {
  try {
    const r = await api('/api/socialV2/config');
    const c = r.config || {};
    document.getElementById('v2Enabled').checked = c.enabled !== false;
    document.getElementById('v2AgentPreset').value = c.agentPreset || '';
    document.getElementById('v2ProvideRecommendations').checked = c.provideRecommendations !== false;
    document.querySelectorAll('[data-v2-tool]').forEach(el => {
      el.checked = (c.tools && c.tools[el.dataset.v2Tool] !== false);
    });
    const w = c.wake || {};
    document.getElementById('v2WakeDefaultMode').value = w.defaultMode === 'active' ? 'active' : 'diving';
    document.getElementById('v2RecDefaultInfinite').checked = w.recommendedDefaultInfinite !== false;
    document.getElementById('v2RecSleepMin').value = Math.round((w.recommendedSleepMinMs || 300000) / 60000);
    document.getElementById('v2RecSleepMax').value = Math.round((w.recommendedSleepMaxMs || 7200000) / 60000);
    document.getElementById('v2RecProb').value = w.recommendedProbability ?? 0.05;
    document.getElementById('v2RecKeywords').value = (w.recommendedKeywords || []).join(', ');
    document.getElementById('v2RecAt').checked = w.recommendedAtMention !== false;
    document.getElementById('v2RecName').checked = w.recommendedNameMention !== false;
    document.getElementById('v2RecQuestion').checked = w.recommendedQuestion !== false;
    document.getElementById('v2RecPoke').checked = w.recommendedPoke !== false;
    document.getElementById('v2WakeHint').value = w.recommendedHint || '';
    document.getElementById('v2SleepMinMs').value = Math.round((w.sleepMinMs || 60000) / 1000);
    document.getElementById('v2SleepMaxMs').value = Math.round((w.sleepMaxMs || 0) / 1000);
    document.getElementById('v2MaxWakeMin').value = w.maxWakePerMinute ?? 1;
    document.getElementById('v2MaxWakeHour').value = w.maxWakePerHour ?? 12;
    document.getElementById('v2BatchWindowMs').value = w.batchWindowMs ?? 8000;
    document.getElementById('v2NoActionLimit').value = w.noActionLimit ?? 3;
    document.getElementById('v2MaxWakeConfigReminders').value = w.maxWakeConfigReminders ?? 2;
    document.getElementById('v2PreSleepWaitEnabled').checked = w.preSleepWaitEnabled === true;
    document.getElementById('v2PreSleepWaitMin').value = Number.isFinite(Number(w.preSleepWaitMs)) ? Math.round(Number(w.preSleepWaitMs) / 60000) : 5;
    document.getElementById('v2LockAgentWakeOverride').checked = w.lockAgentWakeOverride !== false;
    const probSlider = document.getElementById('v2ProbSlider');
    const hourSlider = document.getElementById('v2HourLimitSlider');
    if (probSlider) probSlider.value = String(Math.min(30, Math.max(0, Math.round(Number(w.recommendedProbability ?? 0.05) * 100))));
    if (hourSlider) hourSlider.value = String(Math.min(60, Math.max(5, Math.round(Number(w.maxWakePerHour ?? 12)))));
    if (typeof syncWakeSliderLabels === 'function') syncWakeSliderLabels();
    const s = c.send || {};
    document.getElementById('v2BurstEnabled').checked = s.burstEnabled !== false;
    document.getElementById('v2BurstMax').value = s.burstMaxMessages ?? 8;
    document.getElementById('v2BurstMin').value = s.burstIntervalMinMs ?? 1000;
    document.getElementById('v2BurstMaxMs').value = s.burstIntervalMaxMs ?? 3000;
    document.getElementById('v2LongGapProb').value = s.longGapProbability ?? 0.2;
    document.getElementById('v2LongGapMin').value = s.longGapMinMs ?? 5000;
    document.getElementById('v2LongGapMax').value = s.longGapMaxMs ?? 10000;
    document.getElementById('v2MaxSendMin').value = s.maxSendPerMinute ?? 8;
    document.getElementById('v2MaxSendHour').value = s.maxSendPerHour ?? 60;
    document.getElementById('v2MaxMsgChars').value = s.maxMessageChars ?? 500;
    document.getElementById('v2MaxGapMs').value = s.maxGapMs ?? 10000;
    document.getElementById('v2GapBaseMs').value = s.gapBaseMs ?? 800;
    document.getElementById('v2GapPerCharMs').value = s.gapPerCharMs ?? 20;
    document.getElementById('v2SendHint').value = s.recommendedHint || '';
    const wt = c.wait || {};
    document.getElementById('v2WaitDefaultMs').value = wt.defaultMs ?? 30000;
    document.getElementById('v2WaitMinMs').value = wt.minMs ?? 5000;
    document.getElementById('v2WaitMaxMs').value = wt.maxMs ?? 600000;
    document.getElementById('v2WaitDefaultQuietMs').value = wt.defaultQuietMs ?? 8000;
    document.getElementById('v2MinQuietAfterNewMs').value = wt.minQuietAfterNewMs ?? 10000;
    document.getElementById('v2AutoReplyCheckSec').value = Math.round((c.autoReplyCheckMs || 30000) / 1000);
    const pa = c.proactive || {};
    document.getElementById('v2ProactiveEnabled').checked = pa.enabled === true;
    document.getElementById('v2ProactiveIntervalMin').value = Math.round((pa.checkIntervalMinMs || 1800000) / 60000);
    document.getElementById('v2ProactiveIntervalMax').value = Math.round((pa.checkIntervalMaxMs || 5400000) / 60000);
    document.getElementById('v2ProactiveIdleThreshold').value = Math.round((pa.idleThresholdMs || 900000) / 60000);
    document.getElementById('v2ProactiveProbability').value = pa.probability ?? 0.3;
    const curProb = Number(w.recommendedProbability ?? 0.05);
    const activeEcoPreset = curProb <= 0.001
      ? 'eco'
      : ((w.preSleepWaitEnabled === true || (pa.enabled === true && curProb >= 0.075))
        ? 'full'
        : (pa.enabled === true || curProb >= 0.045 ? 'lively' : 'balanced'));
    syncV2PresetCards(activeEcoPreset);
    const stk = c.sticker || {};
    document.getElementById('v2StickerEnabled').checked = stk.enabled !== false;
    document.getElementById('v2StickerSyncTtlSec').value = Math.round((stk.syncTtlMs || 60000) / 1000);
    document.getElementById('v2StickerMaxList').value = stk.maxListCount ?? 100;
    document.getElementById('v2StickerPromptMax').value = stk.promptMaxStickers ?? 8;
    document.getElementById('v2StickerIncludePrompt').checked = stk.includeInPrompt !== false;
    const stkCollect = stk.collect || {};
    document.getElementById('v2StickerCollectEnabled').checked = stkCollect.enabled !== false;
    document.getElementById('v2StickerCollectPerMin').value = stkCollect.maxPerMinute ?? 2;
    document.getElementById('v2StickerCollectPerHour').value = stkCollect.maxPerHour ?? 10;
    document.getElementById('v2StickerCollectRemarkMax').value = stkCollect.maxRemarkChars ?? 20;
    const ctx = c.context || {};
    document.getElementById('v2ContextRecentLimit').value = ctx.recentLimit ?? 100;
    document.getElementById('v2ContextUnreadLimit').value = ctx.unreadLimit ?? 30;
    document.getElementById('v2ContextWindow').value = ctx.contextWindow ?? 20;
    const fb = c.feedback || {};
    document.getElementById('v2FeedbackMaxLength').value = fb.maxLength ?? 500;
    document.getElementById('v2FeedbackNotifyOwner').checked = fb.notifyOwnerOnError === true;
    const rc = c.repeatChain || {};
    const lf = c.longForward || {};
    const gw = c.groupWelcome || {};
    const rcEl = document.getElementById('v2RepeatChainEnabled');
    const lfEl = document.getElementById('v2LongForwardEnabled');
    const gwEl = document.getElementById('v2GroupWelcomeEnabled');
    const gwModeEl = document.getElementById('v2GroupWelcomeMode');
    const gwTplEl = document.getElementById('v2GroupWelcomeTemplate');
    if (rcEl) rcEl.checked = rc.enabled !== false;
    if (lfEl) lfEl.checked = lf.enabled !== false;
    if (gwEl) gwEl.checked = gw.enabled === true;
    if (gwModeEl) gwModeEl.value = gw.mode === 'ai' ? 'ai' : 'template';
    if (gwTplEl) gwTplEl.value = gw.template || '欢迎 {name} 进群玩呀~';
    updateV2PromptOverheadCard();
    void fetchV2MeasuredPromptAudit();
  } catch {}
}

async function saveV2Config() {
  const tools = {};
  document.querySelectorAll('[data-v2-tool]').forEach(el => { tools[el.dataset.v2Tool] = el.checked; });
  const body = {
    enabled: document.getElementById('v2Enabled').checked,
    agentPreset: document.getElementById('v2AgentPreset').value.trim(),
    provideRecommendations: document.getElementById('v2ProvideRecommendations').checked,
    autoReplyCheckMs: Math.round(Number(document.getElementById('v2AutoReplyCheckSec').value) || 30) * 1000,
    tools,
    wake: {
      defaultMode: document.getElementById('v2WakeDefaultMode').value,
      recommendedDefaultInfinite: document.getElementById('v2RecDefaultInfinite').checked,
      preSleepWaitEnabled: document.getElementById('v2PreSleepWaitEnabled').checked,
      preSleepWaitMs: (Number.isFinite(Number(document.getElementById('v2PreSleepWaitMin').value)) && Number(document.getElementById('v2PreSleepWaitMin').value) >= 0 ? Math.round(Number(document.getElementById('v2PreSleepWaitMin').value)) : 5) * 60000,
      recommendedSleepMinMs: (Math.round(Number(document.getElementById('v2RecSleepMin').value) || 5)) * 60000,
      recommendedSleepMaxMs: (Math.round(Number(document.getElementById('v2RecSleepMax').value) || 120)) * 60000,
      recommendedProbability: Number(document.getElementById('v2RecProb').value) || 0,
      recommendedKeywords: document.getElementById('v2RecKeywords').value.split(/[,，]/).map(s => s.trim()).filter(Boolean),
      recommendedAtMention: document.getElementById('v2RecAt').checked,
      recommendedNameMention: document.getElementById('v2RecName').checked,
      recommendedQuestion: document.getElementById('v2RecQuestion').checked,
      recommendedPoke: document.getElementById('v2RecPoke').checked,
      recommendedHint: document.getElementById('v2WakeHint').value,
      sleepMinMs: (Math.round(Number(document.getElementById('v2SleepMinMs').value) || 0)) * 1000,
      sleepMaxMs: (Math.round(Number(document.getElementById('v2SleepMaxMs').value) || 0)) * 1000,
      maxWakePerMinute: Math.round(Number(document.getElementById('v2MaxWakeMin').value) || 0),
      maxWakePerHour: Math.round(Number(document.getElementById('v2MaxWakeHour').value) || 0),
      batchWindowMs: Math.round(Number(document.getElementById('v2BatchWindowMs').value) || 8000),
      noActionLimit: Math.round(Number(document.getElementById('v2NoActionLimit').value) || 3),
      maxWakeConfigReminders: Math.round(Number(document.getElementById('v2MaxWakeConfigReminders').value) || 2),
      lockAgentWakeOverride: document.getElementById('v2LockAgentWakeOverride').checked
    },
    send: {
      burstEnabled: document.getElementById('v2BurstEnabled').checked,
      burstMaxMessages: Math.round(Number(document.getElementById('v2BurstMax').value) || 8),
      burstIntervalMinMs: Math.round(Number(document.getElementById('v2BurstMin').value) || 1000),
      burstIntervalMaxMs: Math.round(Number(document.getElementById('v2BurstMaxMs').value) || 3000),
      longGapProbability: Number(document.getElementById('v2LongGapProb').value) || 0,
      longGapMinMs: Math.round(Number(document.getElementById('v2LongGapMin').value) || 5000),
      longGapMaxMs: Math.round(Number(document.getElementById('v2LongGapMax').value) || 10000),
      maxSendPerMinute: Math.round(Number(document.getElementById('v2MaxSendMin').value) || 0),
      maxSendPerHour: Math.round(Number(document.getElementById('v2MaxSendHour').value) || 0),
      maxMessageChars: Math.round(Number(document.getElementById('v2MaxMsgChars').value) || 500),
      maxGapMs: Math.round(Number(document.getElementById('v2MaxGapMs').value) || 10000),
      gapBaseMs: Math.round(Number(document.getElementById('v2GapBaseMs').value) || 800),
      gapPerCharMs: Math.round(Number(document.getElementById('v2GapPerCharMs').value) || 20),
      recommendedHint: document.getElementById('v2SendHint').value
    },
    wait: {
      defaultMs: Math.round(Number(document.getElementById('v2WaitDefaultMs').value) || 5000),
      minMs: Math.round(Number(document.getElementById('v2WaitMinMs').value) || 1000),
      maxMs: Math.round(Number(document.getElementById('v2WaitMaxMs').value) || 10000),
      defaultQuietMs: Number.isFinite(Number(document.getElementById('v2WaitDefaultQuietMs').value)) ? Math.max(0, Math.round(Number(document.getElementById('v2WaitDefaultQuietMs').value))) : 8000,
      minQuietAfterNewMs: Number.isFinite(Number(document.getElementById('v2MinQuietAfterNewMs').value)) ? Math.max(0, Math.round(Number(document.getElementById('v2MinQuietAfterNewMs').value))) : 10000
    },
    proactive: {
      enabled: document.getElementById('v2ProactiveEnabled').checked,
      checkIntervalMinMs: Math.round(Number(document.getElementById('v2ProactiveIntervalMin').value) || 30) * 60000,
      checkIntervalMaxMs: Math.round(Number(document.getElementById('v2ProactiveIntervalMax').value) || 90) * 60000,
      idleThresholdMs: Math.round(Number(document.getElementById('v2ProactiveIdleThreshold').value) || 15) * 60000,
      probability: Number(document.getElementById('v2ProactiveProbability').value) || 0
    },
    sticker: {
      enabled: document.getElementById('v2StickerEnabled').checked,
      syncTtlMs: Math.max(1000, Math.round(Number(document.getElementById('v2StickerSyncTtlSec').value) || 60) * 1000),
      maxListCount: Math.min(500, Math.max(1, Math.round(Number(document.getElementById('v2StickerMaxList').value) || 100))),
      includeInPrompt: document.getElementById('v2StickerIncludePrompt').checked,
      promptMaxStickers: Math.min(30, Math.max(1, Math.round(Number(document.getElementById('v2StickerPromptMax').value) || 8))),
      collect: {
        enabled: document.getElementById('v2StickerCollectEnabled').checked,
        maxPerMinute: Math.max(0, Math.round(Number(document.getElementById('v2StickerCollectPerMin').value) || 0)),
        maxPerHour: Math.max(0, Math.round(Number(document.getElementById('v2StickerCollectPerHour').value) || 0)),
        maxRemarkChars: Math.min(50, Math.max(1, Math.round(Number(document.getElementById('v2StickerCollectRemarkMax').value) || 20)))
      }
    },
    context: {
      recentLimit: Math.round(Number(document.getElementById('v2ContextRecentLimit').value) || 100),
      unreadLimit: Math.round(Number(document.getElementById('v2ContextUnreadLimit').value) || 30),
      contextWindow: Math.round(Number(document.getElementById('v2ContextWindow').value) || 20)
    },
    feedback: {
      maxLength: Math.round(Number(document.getElementById('v2FeedbackMaxLength').value) || 500),
      notifyOwnerOnError: document.getElementById('v2FeedbackNotifyOwner').checked
    },
    repeatChain: {
      enabled: document.getElementById('v2RepeatChainEnabled')?.checked !== false
    },
    longForward: {
      enabled: document.getElementById('v2LongForwardEnabled')?.checked !== false
    },
    groupWelcome: {
      enabled: document.getElementById('v2GroupWelcomeEnabled')?.checked === true,
      mode: document.getElementById('v2GroupWelcomeMode')?.value === 'ai' ? 'ai' : 'template',
      template: (document.getElementById('v2GroupWelcomeTemplate')?.value || '').trim() || '欢迎 {name} 进群玩呀~'
    }
  };
  const r = await api('/api/socialV2/config', 'POST', body);
  const msg = document.getElementById('v2ConfigMsg');
  msg.textContent = r.ok ? '✅ 已保存' : ('❌ ' + (r.error || '失败'));
  msg.className = r.ok ? 'meta ok' : 'meta err';
  if (r.ok) loadV2Config();
}

async function viewV2State() {
  const key = document.getElementById('v2StateKey').value.trim();
  if (!key) { uiAlert('请输入会话 key'); return; }
  const r = await api('/api/socialV2/state?key=' + encodeURIComponent(key));
  document.getElementById('v2StateOutput').textContent = JSON.stringify(r, null, 2);
}

function v2ToolLogStatus(entry) {
  if (entry.type === 'result') {
    const ok = entry.ok !== false;
    return `<span class="pill ${ok ? 'g' : 'r'}">${ok ? '成功' : '失败'}</span>`;
  }
  return '<span class="pill b">调用</span>';
}
function summarizeToolArgs(tool, args) {
  let obj = args;
  if (typeof args === 'string') {
    try { obj = JSON.parse(args); } catch { return args || ''; }
  }
  if (!obj || typeof obj !== 'object') return String(obj ?? '');
  const parts = [];
  const push = (k, v) => {
    if (v === undefined || v === null || v === '') return;
    parts.push(`${k}=${v}`);
  };
  const t = String(tool || '');
  if (t.includes('qq_set_wake_config')) {
    const cfg = (obj.config && typeof obj.config === 'object') ? obj.config : obj;
    push('mode', cfg.mode);
    push('infinite', cfg.infinite);
    const sleepUntil = cfg.sleepUntil || obj.sleepUntil;
    const sleepMs = cfg.sleepMs !== undefined ? cfg.sleepMs : obj.sleepMs;
    if (sleepUntil) push('sleepUntil', sleepUntil);
    else if (sleepMs !== undefined) push('sleepMs', sleepMs + 'ms');
    else push('sleep', '未设置时间');
    const tr = (cfg.triggers && typeof cfg.triggers === 'object') ? cfg.triggers : {};
    const trigs = [];
    if (tr.atMention) trigs.push('@');
    if (tr.nameMention) trigs.push('名字');
    if (tr.question) trigs.push('提问');
    if (tr.poke) trigs.push('拍一拍');
    if (Array.isArray(tr.keywords) && tr.keywords.length) trigs.push('关键词:' + tr.keywords.join(','));
    if (Array.isArray(tr.speakerIds) && tr.speakerIds.length) trigs.push('指定成员:' + tr.speakerIds.join(','));
    if (tr.anyMessage) trigs.push('anyMessage');
    if (Number(tr.probability) > 0) trigs.push('概率:' + tr.probability);
    if (trigs.length) push('triggers', trigs.join('|'));
  } else if (t.includes('qq_wait_for_messages')) {
    push('timeoutMs', obj.timeoutMs != null ? obj.timeoutMs : '默认30000');
    push('minNewMessages', obj.minNewMessages != null ? obj.minNewMessages : 1);
    push('quietMs', obj.quietMs != null ? obj.quietMs : '默认8000');
  } else if (t.includes('qq_send_message')) {
    const msgs = Array.isArray(obj.messages) ? obj.messages : (obj.messages != null ? [obj.messages] : []);
    push('条数', msgs.length);
    if (msgs.length) push('首条', String(msgs[0]).slice(0, 30));
    push('gapMode', obj.gapMode || 'auto');
    if (obj.gapMs != null) push('gapMs', obj.gapMs);
    if (Array.isArray(obj.gaps) && obj.gaps.length) push('gaps', obj.gaps.join(','));
    if (obj.replyToMessageId != null && obj.replyToMessageId !== '') push('引用id', obj.replyToMessageId);
  } else if (t.includes('qq_send_burst')) {
    const msgs = Array.isArray(obj.messages) ? obj.messages : [];
    push('条数', msgs.length);
    if (msgs.length) push('首条', String(msgs[0]).slice(0, 30));
  } else if (t.includes('qq_send_poke')) {
    push('key', obj.key);
    if (obj.targetUserId != null && obj.targetUserId !== '') push('target', obj.targetUserId);
  } else if (t.includes('qq_get_forward_msg')) {
    push('key', obj.key);
    if (obj.id != null && obj.id !== '') push('id', String(obj.id).slice(0, 40));
  } else if (t.includes('qq_mark_read')) {
    push('key', obj.key);
  } else if (t.includes('qq_get_prompt') || t.includes('qq_get_unread_messages') || t.includes('qq_get_recent_messages') || t.includes('qq_social_state') || t.includes('qq_get_my_recent_messages') || t.includes('qq_get_message_detail') || t.includes('qq_get_active_members')) {
    push('key', obj.key);
    if (obj.messageId != null) push('messageId', obj.messageId);
    if (obj.limit != null) push('limit', obj.limit);
  } else {
    push('key', obj.key);
  }
  return parts.join(' | ') || JSON.stringify(obj);
}
function v2ToolLogCell(value, tool) {
  const text = value == null ? '' : String(value);
  if (!text) return '<span class="meta">-</span>';
  const summary = tool ? summarizeToolArgs(tool, text) : text;
  const short = summary.length > 100 ? summary.slice(0, 100) + '…' : summary;
  return `<span class="tool-log-cell" data-full="${esc(text)}" data-short="${esc(short)}" title="点击查看完整 JSON">${esc(short)}</span>`;
}
function renderV2ToolLog(entries) {
  const box = document.getElementById('v2ToolLogOutput');
  const list = entries || [];
  if (!list.length) { box.innerHTML = '<span class="meta">（空）</span>'; return; }
  let html = '<table><tr><th>时间</th><th>会话 key</th><th>工具名</th><th>状态</th><th>参数</th><th>错误信息</th></tr>';
  for (const e of list) {
    const time = e.time ? new Date(e.time).toLocaleString() : '-';
    const key = esc(e.key || '');
    const tool = esc(e.tool || '-');
    const status = v2ToolLogStatus(e);
    const params = e.type === 'call' ? v2ToolLogCell(e.args, e.tool) : '<span class="meta">-</span>';
    const error = e.type === 'result' ? v2ToolLogCell(e.error) : '<span class="meta">-</span>';
    html += `<tr><td>${esc(time)}</td><td>${key}</td><td>${tool}</td><td>${status}</td><td>${params}</td><td>${error}</td></tr>`;
  }
  html += '</table>';
  box.innerHTML = html;
}
function loadV2ToolLog() {
  return api('/api/socialV2/tool-log?limit=200')
    .then(r => { renderV2ToolLog(r.entries || []); })
    .catch(() => { renderV2ToolLog([]); });
}
document.getElementById('v2ToolLogOutput').addEventListener('click', (ev) => {
  const cell = ev.target.closest('.tool-log-cell');
  if (!cell) return;
  const full = cell.dataset.full;
  const short = cell.dataset.short;
  if (cell.classList.contains('expanded')) {
    cell.classList.remove('expanded');
    cell.textContent = short;
  } else {
    cell.classList.add('expanded');
    cell.textContent = full;
  }
});

function renderV2Memory() {}
function loadV2Memory() {}

function formatWakeStatus(r) {
  if (!r || !r.ok) return '<span class="meta">加载失败</span>';
  const wc = r.wakeConfig || {};
  const lines = [];
  const mode = wc.mode === 'active' ? '活跃（任何消息都会唤醒）' : (wc.mode === 'diving' ? '潜水' : (wc.mode || '未知'));
  lines.push(`<div><b>模式：</b>${esc(mode)}</div>`);
  lines.push(`<div><b>无限期：</b>${wc.infinite ? '是' : '否'}</div>`);
  const safety = r.wakeSafety || {};
  const badge = safety.guaranteed ? '🟢 已保证' : '🔴 无保证';
  lines.push(`<div><b>唤醒保证：</b>${badge}${safety.stale ? '（配置较旧，未确认）' : ''}</div>`);
  let next = '';
  if (wc.mode === 'active' || wc.triggers?.anyMessage) {
    next = '任何新消息都会唤醒';
  } else if (wc.sleepUntil) {
    const until = new Date(wc.sleepUntil).getTime();
    const remain = until - Date.now();
    if (!Number.isFinite(remain)) next = '时间格式无效';
    else if (remain > 0) next = `约 ${Math.max(1, Math.round(remain / 1000))} 秒后（${new Date(wc.sleepUntil).toLocaleString()}）`;
    else next = '已到期，等待下一次唤醒';
  } else if (wc.infinite) {
    next = '无限期潜水，等待指定条件';
  } else {
    next = '未设置时间';
  }
  lines.push(`<div><b>下次唤醒：</b>${esc(next)}</div>`);
  const tr = wc.triggers || {};
  const conds = [];
  if (tr.atMention) conds.push('@');
  if (tr.nameMention) conds.push('名字');
  if (Array.isArray(tr.keywords) && tr.keywords.length) conds.push('关键词：' + tr.keywords.join('、'));
  if (Array.isArray(tr.speakerIds) && tr.speakerIds.length) conds.push('指定成员：' + tr.speakerIds.join('、'));
  if (tr.question) conds.push('提问');
  if (tr.poke) conds.push('拍一拍');
  if (tr.anyMessage) conds.push('任何消息');
  if (Number(tr.probability) > 0) conds.push('普通消息概率 ' + Number(tr.probability));
  lines.push(`<div><b>提前唤醒条件：</b>${conds.length ? esc(conds.join('；')) : '（无）'}</div>`);
  lines.push(`<div><b>最近唤醒原因：</b>${esc(r.lastWakeReason || '-')}</div>`);
  lines.push(`<div><b>唤醒次数：</b>${Number(wc.wakeCount) || 0}</div>`);
  if (wc.confirmedAt) {
    const ago = Math.max(0, Math.round((Date.now() - wc.confirmedAt) / 60000));
    lines.push(`<div><b>配置确认：</b>${ago} 分钟前（${esc(wc.confirmedBy || 'unknown')}）</div>`);
  }
  if (r.lastAiReplyAt) {
    const ago = Math.max(0, Math.round((Date.now() - r.lastAiReplyAt) / 60000));
    lines.push(`<div><b>上次发言：</b>${ago} 分钟前</div>`);
  }
  lines.push(`<div><b>未读：</b>${Number(r.unreadCount) || 0} 条</div>`);
  return '<div style="padding:8px">' + lines.join('') + '</div>';
}
function loadV2WakeStatus() {
  const key = document.getElementById('v2WakeKey').value.trim();
  const msg = document.getElementById('v2WakeStatusMsg');
  if (!key) { msg.textContent = '请输入会话 key'; msg.className = 'meta err'; return; }
  msg.textContent = '加载中…';
  msg.className = 'meta';
  return api('/api/socialV2/state?key=' + encodeURIComponent(key))
    .then(r => {
      document.getElementById('v2WakeStatusOutput').innerHTML = formatWakeStatus(r);
      msg.textContent = r.ok ? '✅ 已加载' : ('❌ ' + (r.error || '失败'));
      msg.className = r.ok ? 'meta ok' : 'meta err';
    })
    .catch(e => {
      msg.textContent = '❌ ' + (e.message || e);
      msg.className = 'meta err';
    });
}
document.getElementById('v2WakeStatusLoad').addEventListener('click', loadV2WakeStatus);

// ── 初始提示词（每个会话一份，只在 AI 首次唤醒时注入一次） ────────────────────
const v2InitPromptTextEl = document.getElementById('v2InitPromptText');
function v2InitPromptKeyValue() { return document.getElementById('v2InitPromptKey').value.trim(); }
function setV2InitPromptMsg(text, kind) {
  const msg = document.getElementById('v2InitPromptMsg');
  msg.textContent = text;
  msg.className = 'meta' + (kind ? ' ' + kind : '');
}
function updateV2InitPromptCount() {
  document.getElementById('v2InitPromptCount').textContent = String(v2InitPromptTextEl.value.length);
}
function applyV2InitPromptMax(maxChars) {
  const max = Math.round(Number(maxChars));
  if (!Number.isFinite(max) || max <= 0) return;
  document.getElementById('v2InitPromptMax').textContent = String(max);
  v2InitPromptTextEl.maxLength = max;
}
function renderV2InitPromptEntries(entries) {
  const box = document.getElementById('v2InitPromptList');
  if (!Array.isArray(entries) || !entries.length) { box.textContent = '（还没有任何会话设置初始提示词）'; return; }
  box.innerHTML = entries.map((e) => {
    const when = Number(e.updatedAt) > 0 ? new Date(Number(e.updatedAt)).toLocaleString() : '未知时间';
    return `<div style="margin:3px 0"><code>${esc(e.key)}</code> · ${Number(e.chars) || 0} 字符 · ${esc(when)} <button class="small" data-init-prompt-key="${esc(e.key)}">编辑</button></div>`;
  }).join('');
}
async function loadV2InitialPrompt() {
  const key = v2InitPromptKeyValue();
  setV2InitPromptMsg('加载中…');
  try {
    const r = await api('/api/socialV2/initial-prompt' + (key ? '?key=' + encodeURIComponent(key) : ''));
    if (!r.ok) { setV2InitPromptMsg('❌ ' + (r.error || '失败'), 'err'); return; }
    applyV2InitPromptMax(r.maxChars);
    const readOnly = r.writable === false;
    if (!key) {
      renderV2InitPromptEntries(r.entries);
      setV2InitPromptMsg(readOnly ? '⚠️ 文件不可写（只读降级），只显示已有内容' : `✅ 共 ${(r.entries || []).length} 条`, readOnly ? 'err' : 'ok');
      return;
    }
    v2InitPromptTextEl.value = r.text || '';
    updateV2InitPromptCount();
    document.getElementById('v2InitPromptList').textContent = r.exists
      ? '该会话已设置初始提示词；再点「保存」会覆盖。'
      : '该会话还没有设置初始提示词；填写后点「保存」新建。';
    if (readOnly) setV2InitPromptMsg('⚠️ 文件不可写（只读降级）：能看不能存', 'err');
    else setV2InitPromptMsg(r.exists ? '✅ 已加载' : '（空）', r.exists ? 'ok' : '');
  } catch (e) {
    setV2InitPromptMsg('❌ ' + (e.message || e), 'err');
  }
}
async function saveV2InitialPrompt() {
  const key = v2InitPromptKeyValue();
  if (!key) { setV2InitPromptMsg('请输入会话 key（group:群号 或 private:QQ号）', 'err'); return; }
  setV2InitPromptMsg('保存中…');
  try {
    const r = await api('/api/socialV2/initial-prompt', 'POST', { key, text: v2InitPromptTextEl.value });
    if (!r.ok) { setV2InitPromptMsg('❌ ' + (r.error || '失败'), 'err'); return; }
    applyV2InitPromptMax(r.maxChars);
    if (r.deleted) {
      v2InitPromptTextEl.value = '';
      updateV2InitPromptCount();
      setV2InitPromptMsg('✅ 内容为空，已删除该会话的初始提示词', 'ok');
    } else {
      setV2InitPromptMsg(`✅ 已保存（${r.chars} 字符），该会话下一次首次唤醒时注入`, 'ok');
    }
  } catch (e) {
    setV2InitPromptMsg('❌ ' + (e.message || e), 'err');
  }
}
document.getElementById('v2InitPromptLoad').addEventListener('click', loadV2InitialPrompt);
document.getElementById('v2InitPromptSave').addEventListener('click', saveV2InitialPrompt);
document.getElementById('v2InitPromptClear').addEventListener('click', async () => {
  const key = v2InitPromptKeyValue();
  if (!key) { setV2InitPromptMsg('请输入会话 key', 'err'); return; }
  if (!(await uiConfirm(`确定删除 ${key} 的初始提示词？`))) return;
  try {
    const r = await api('/api/socialV2/initial-prompt', 'POST', { key, delete: true });
    if (!r.ok) { setV2InitPromptMsg('❌ ' + (r.error || '失败'), 'err'); return; }
    v2InitPromptTextEl.value = '';
    updateV2InitPromptCount();
    setV2InitPromptMsg('✅ 已删除', 'ok');
  } catch (e) {
    setV2InitPromptMsg('❌ ' + (e.message || e), 'err');
  }
});
v2InitPromptTextEl.addEventListener('input', updateV2InitPromptCount);
document.getElementById('v2InitPromptList').addEventListener('click', (ev) => {
  const btn = ev.target.closest('button[data-init-prompt-key]');
  if (!btn) return;
  document.getElementById('v2InitPromptKey').value = btn.dataset.initPromptKey || '';
  loadV2InitialPrompt();
});

async function loadV2SessionOptions() {
  const sel = document.getElementById('v2SessionSelect');
  const prev = sel.value;
  try {
    const r = await api('/api/status');
    const groups = Array.isArray(r.allowGroups) ? r.allowGroups : [];
    const privates = Array.isArray(r.allowPrivate) ? r.allowPrivate : [];
    const options = [{ value: '', label: '选择白名单群/私聊…' }];
    const getName = (k) => (typeof getLiveSessionDisplayName === 'function' ? getLiveSessionDisplayName(k) : '');
    for (const g of groups) {
      const k = 'group:' + g;
      const dn = getName(k);
      options.push({ value: k, label: dn ? `群 ${dn} (${g})` : `群 ${g}` });
    }
    for (const p of privates) {
      const k = 'private:' + p;
      const dn = getName(k);
      options.push({ value: k, label: dn ? `私聊 ${dn} (${p})` : `私聊 ${p}` });
    }
    sel.innerHTML = options.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('');
    if (prev && options.some((o) => o.value === prev)) sel.value = prev;
  } catch (e) {
    sel.innerHTML = '<option value="">无法加载白名单</option>';
  }
}
document.getElementById('v2SessionRefresh').addEventListener('click', loadV2SessionOptions);
document.getElementById('v2SessionSelect').addEventListener('change', (ev) => {
  const key = ev.target.value;
  if (!key) return;
  document.getElementById('v2StateKey').value = key;
  const v2MemKeyEl = document.getElementById('v2MemoryKey');
  if (v2MemKeyEl) v2MemKeyEl.value = key;
  document.getElementById('v2WakeKey').value = key;
  document.getElementById('v2InitPromptKey').value = key;
});

// 发言模式保存栏：仅在 data-v2-config-scope 范围内有未保存修改时浮出
const v2Dirty = new Set();
function syncV2SaveBar() {
  const bar = document.getElementById('v2SaveBar');
  const hint = document.getElementById('v2DirtyHint');
  if (!bar) return;
  bar.classList.toggle('is-dirty', v2Dirty.size > 0);
  if (hint) hint.textContent = v2Dirty.size > 0 ? `有 ${v2Dirty.size} 项未保存的修改` : '';
  updateV2PromptOverheadCard();
}
function onV2ConfigEdit(ev) {
  const el = ev.target;
  if (!el || !el.closest || !el.closest('#section-social-v2')) return;
  if (!el.matches('input,select,textarea')) return;
  if (el.closest('[data-v2-config-scope]')) {
    v2Dirty.add(el.id || el.dataset.v2Tool || el.name || String(Math.random()));
    syncV2SaveBar();
  } else {
    updateV2PromptOverheadCard();
  }
}
document.getElementById('section-social-v2')?.addEventListener('input', onV2ConfigEdit);
document.getElementById('section-social-v2')?.addEventListener('change', onV2ConfigEdit);
async function saveV2ConfigAndClear() {
  await saveV2Config();
  const msg = document.getElementById('v2ConfigMsg');
  if (msg && msg.classList.contains('ok')) {
    v2Dirty.clear();
    syncV2SaveBar();
    const bar = document.getElementById('v2SaveBar');
    bar?.classList.add('is-saved');
    setTimeout(() => { bar?.classList.remove('is-saved'); if (msg) msg.textContent = ''; }, 1600);
  }
}

document.getElementById('v2ConfigSave').addEventListener('click', saveV2ConfigAndClear);
document.getElementById('v2ConfigSaveTop').addEventListener('click', saveV2ConfigAndClear);
document.getElementById('voiceRefreshBtn').addEventListener('click', () => loadVoiceLibrary(true));
document.getElementById('voiceSendBtn').addEventListener('click', sendVoiceFromConsole);
async function refreshV2Activity() {
  try {
    const r = await api('/api/socialV2/activity');
    const el = document.getElementById('v2ActivityStatus');
    el.textContent = r.paused ? '已暂停' : '运行中';
    el.className = 'v2-run-pill ' + (r.paused ? 'err' : 'ok');
    const pauseBtn = document.getElementById('v2PauseBtn');
    const resumeBtn = document.getElementById('v2ResumeBtn');
    if (pauseBtn) pauseBtn.hidden = !!r.paused;
    if (resumeBtn) resumeBtn.hidden = !r.paused;
  } catch {}
}
document.getElementById('v2PauseBtn').addEventListener('click', async () => {
  await api('/api/socialV2/activity', 'POST', { paused: true });
  refreshV2Activity();
});
document.getElementById('v2ResumeBtn').addEventListener('click', async () => {
  await api('/api/socialV2/activity', 'POST', { paused: false });
  refreshV2Activity();
});
document.getElementById('v2ResetBtn').addEventListener('click', async () => {
  if (!(await uiConfirm('确定重置二代 AI 状态？\n将清空所有二代会话、唤醒配置、未读消息和定时器；工具调用日志会保留。'))) return;
  const r = await api('/api/socialV2/reset', 'POST', {});
  const msg = document.getElementById('v2ConfigMsg');
  msg.textContent = r.ok ? '✅ 已重置二代状态' : ('❌ ' + (r.error || '失败'));
  msg.className = r.ok ? 'meta ok' : 'meta err';
  if (typeof showConsoleToast === 'function') showConsoleToast(msg.textContent);
  refreshV2Activity();
  document.getElementById('v2AllStatesOutput').textContent = '（全部会话状态：空）';
  document.getElementById('v2StateOutput').textContent = '（空）';
});
document.getElementById('v2StateView').addEventListener('click', viewV2State);
document.getElementById('v2ForceWake').addEventListener('click', async () => {
  const key = document.getElementById('v2StateKey').value.trim();
  if (!key) { uiAlert('请输入会话 key'); return; }
  const r = await api('/api/socialV2/wake', 'POST', { key, reason: 'admin' });
  const msg = document.getElementById('v2ConfigMsg');
  msg.textContent = r.ok ? '✅ 已发送唤醒' : ('❌ ' + (r.error || '失败'));
  msg.className = r.ok ? 'meta ok' : 'meta err';
  if (typeof showConsoleToast === 'function') showConsoleToast(msg.textContent);
});
document.getElementById('v2StatesList').addEventListener('click', async () => {
  const r = await api('/api/socialV2/states');
  document.getElementById('v2AllStatesOutput').textContent = JSON.stringify(r.conversations || [], null, 2);
});
document.getElementById('v2FeedbackLoad').addEventListener('click', async () => {
  const r = await api('/api/socialV2/feedback');
  document.getElementById('v2FeedbackOutput').textContent = JSON.stringify(r.entries || [], null, 2);
});
document.getElementById('v2FeedbackClear').addEventListener('click', async () => {
  if (!(await uiConfirm('确定清空全部 AI 反馈？'))) return;
  const r = await api('/api/socialV2/feedback-clear', 'POST', {});
  const msg = document.getElementById('v2FeedbackMsg');
  msg.textContent = r.ok ? '✅ 已清空' : ('❌ ' + (r.error || '失败'));
  msg.className = r.ok ? 'meta ok' : 'meta err';
  if (r.ok) document.getElementById('v2FeedbackOutput').textContent = '（空）';
});
document.getElementById('v2ToolLogLoad').addEventListener('click', async () => {
  const msg = document.getElementById('v2ToolLogMsg');
  msg.textContent = '';
  await loadV2ToolLog();
});
document.getElementById('v2ToolLogClear').addEventListener('click', async () => {
  if (!(await uiConfirm('确定清空全部工具调用日志？'))) return;
  const r = await api('/api/socialV2/tool-log/clear', 'POST', {});
  const msg = document.getElementById('v2ToolLogMsg');
  msg.textContent = r.ok ? '✅ 已清空' : ('❌ ' + (r.error || '失败'));
  msg.className = r.ok ? 'meta ok' : 'meta err';
  renderV2ToolLog([]);
});

