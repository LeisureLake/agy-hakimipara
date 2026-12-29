function bindMentionGuard(panel) {
  const fields = panel.querySelector('fieldset');
  const list = panel.querySelector('[data-blocked]');
  const status = panel.querySelector('[role=status]');
  const inputs = Array.from(fields.querySelectorAll('input'));
  let busy = false;
  async function request(body) {
    if (busy) return;
    busy = true;
    fields.disabled = true;
    status.textContent = '处理中…';
    try {
      const data = await api('/api/mention-guard', body ? 'POST' : 'GET', body);
      if (!data?.ok) throw Error('settings');
      for (const field of inputs) {
        if (field.type === 'checkbox') field.checked = data.policy[field.name] === true;
        else field.value = String(data.policy[field.name]);
      }
      list.replaceChildren();
      for (const item of data.blocked) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = '解除 ' + item.key + ' · 到期 ' + new Date(item.until).toLocaleTimeString();
        button.onclick = () => void request({ release: item.key });
        list.append(button);
      }
      fields.disabled = false;
      status.textContent = '当前冷却 ' + data.blocked.length + ' 人';
    } catch {
      status.textContent = '操作失败，请检查数值、警告内容及权限后刷新。';
    } finally {
      busy = false;
    }
  }
  panel.ontoggle = () => {
    if (panel.open) void request();
  };
  panel.querySelector('[data-refresh]').onclick = () => void request();
  panel.querySelector('[data-save]').onclick = () => {
    if (inputs.some((field) => !field.reportValidity())) return;
    const patch = Object.fromEntries(inputs.map((f) => [f.name, f.type === 'checkbox' ? f.checked : f.type === 'number' ? f.valueAsNumber : f.value]));
    void request(patch);
  };
}
const mentionGuardPanel = document.querySelector?.('#mentionGuard');
if (mentionGuardPanel) bindMentionGuard(mentionGuardPanel);
// ── 发言模式（reserved2）配置 ─────────────────────────────────────────
if (typeof window !== 'undefined') {
  window.__v2UnifiedAutoSaveActive = true;
}
function canPollOwnerProactive(page) {
  return !document.hidden && !page.hidden && (typeof currentConsolePage === 'undefined' || currentConsolePage === 'social-v2' || currentConsolePage === 'v2');
}
let v2MeasuredInitTokens = null;
let v2CustomPresetCache = null;
let v2CustomPresetsCache = [];
let v2ConfigLoadedOnce = false;
let v2LastActiveCustomPresetId = '';
let v2AutoSaveInFlight = false;
let v2AutoSaveFailed = false;
function formatCustomPresetSavedAt(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n);
  const pad = (x) => String(x).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function summarizeV2CustomPreset(preset) {
  const cpV2 = preset?.socialV2 || {};
  const cpW = cpV2.wake || {};
  const cpPa = cpV2.proactive || {};
  const cpSlang = preset?.slang || {};
  const probPct = Math.round(Number(cpW.recommendedProbability ?? 0.05) * 100);
  const hourCap = Number(cpW.maxWakePerHour ?? 12);
  const paText = cpPa.enabled === true ? `冒泡${Math.round(Number(cpPa.probability ?? 0.2) * 100)}%` : '冒泡关';
  const waitText = cpW.preSleepWaitEnabled === true ? '蹲守开' : '蹲守关';
  const slangText = cpSlang.autoExtract === true || cpSlang.autoResearch === true ? '黑话开' : '黑话关';
  const savedTime = formatCustomPresetSavedAt(preset?.savedAt);
  return {
    hourCap,
    shortDesc: `${probPct}% 接话 · ${paText} · ${slangText}`,
    fullDetail: `${probPct}% 随机接话、${paText}、${waitText}、${slangText}（每小时最多 ${hourCap} 次${savedTime ? `，保存于 ${savedTime}` : ''}）。`,
  };
}
function matchesV2CustomPreset(c, customPreset) {
  if (!c || !customPreset || typeof customPreset !== 'object' || !customPreset.socialV2) return false;
  const w = c.wake || {};
  const pa = c.proactive || {};
  const stk = c.sticker || {};
  const cpV2 = customPreset.socialV2 || {};
  const cpW = cpV2.wake || {};
  const cpPa = cpV2.proactive || {};
  const cpStk = cpV2.sticker || {};
  if (Math.abs(Number(w.recommendedProbability ?? 0.05) - Number(cpW.recommendedProbability ?? 0.05)) > 0.001) return false;
  if (Number(w.maxWakePerHour ?? 12) !== Number(cpW.maxWakePerHour ?? 12)) return false;
  if ((w.preSleepWaitEnabled === true) !== (cpW.preSleepWaitEnabled === true)) return false;
  if ((pa.enabled === true) !== (cpPa.enabled === true)) return false;
  if ((pa.ownerPrivateEnabled === true) !== (cpPa.ownerPrivateEnabled === true)) return false;
  if (Math.abs(Number(stk.sendProbability ?? 1) - Number(cpStk.sendProbability ?? 1)) > 0.001) return false;
  if ((w.participationHintEnabled !== false) !== (cpW.participationHintEnabled !== false)) return false;
  if ((w.proactiveHintEnabled !== false) !== (cpW.proactiveHintEnabled !== false)) return false;
  if (cpV2.smartChime && typeof cpV2.smartChime === 'object' && cpV2.smartChime.chimeProbability !== undefined) {
    if (Math.abs(Number(c.smartChime?.chimeProbability ?? 0.2) - Number(cpV2.smartChime.chimeProbability)) > 0.001) return false;
  }
  for (const key of ['kaomoji', 'repeatChain', 'longForward', 'groupWelcome']) {
    const setting = cpV2[key];
    if (!setting || typeof setting !== 'object' || setting.enabled === undefined) continue;
    const defaultOn = key === 'repeatChain' || key === 'longForward';
    const active = (value) => (defaultOn ? value !== false : value === true);
    if (active(c[key]?.enabled) !== active(setting.enabled)) return false;
  }
  return true;
}
function syncV2PresetCards(activeId) {
  let activeTitle = '';
  let activeDetail = '';
  const normActive = String(activeId || '').trim();
  let activeCustomId = '';
  if (normActive.startsWith('custom:')) {
    activeCustomId = normActive.slice(7);
  } else if (normActive === 'custom' && v2CustomPresetsCache.length > 0) {
    activeCustomId = (v2CustomPresetsCache.find((p) => p.id === 'default') || v2CustomPresetsCache[0]).id;
  }
  if (activeCustomId) {
    v2LastActiveCustomPresetId = activeCustomId;
  } else if (['eco', 'balanced', 'lively', 'full'].includes(normActive)) {
    v2LastActiveCustomPresetId = '';
  }
  const isManualTuning = normActive === '';
  const customCardEl = document.getElementById('v2CustomPresetCard');
  if (customCardEl) {
    const customBadgeEl = document.getElementById('v2CustomPresetBadge');
    const customDescEl = document.getElementById('v2CustomPresetDesc');
    const customCapEl = document.getElementById('v2CustomPresetCap');
    if (isManualTuning) {
      customCardEl.hidden = false;
      customCardEl.dataset.manualTuning = '1';
      if (customBadgeEl) customBadgeEl.textContent = '手动微调';
      if (customDescEl) {
        customDescEl.textContent = v2CustomPresetsCache.length > 0 ? '当前微调已热生效 · 未覆盖已存预设' : '当前微调已热生效 · 点此可另存为预设';
      }
      if (customCapEl) customCapEl.textContent = '✓ 生效中';
    } else {
      delete customCardEl.dataset.manualTuning;
      if (v2CustomPresetsCache.length === 0) {
        customCardEl.hidden = false;
        if (customBadgeEl) customBadgeEl.textContent = '未存';
        if (customDescEl) customDescEl.textContent = '支持保存多套 · 不会被覆盖';
        if (customCapEl) customCapEl.textContent = '点此新建';
      } else {
        customCardEl.hidden = true;
      }
    }
  }
  document.querySelectorAll('[data-v2-eco-preset]').forEach((btn) => {
    if (btn.hidden) {
      btn.classList.remove('primary', 'is-active');
      return;
    }
    const isCustomBtn = btn.dataset.v2EcoPreset === 'custom';
    const isCustomEmpty = isCustomBtn && v2CustomPresetsCache.length === 0;
    const on = isCustomBtn ? isManualTuning || (!isCustomEmpty && normActive === 'custom') : btn.dataset.v2EcoPreset === normActive;
    btn.classList.toggle('primary', on);
    btn.classList.toggle('is-active', on);
    const act = btn.querySelector('.v2-preset-action');
    if (act) {
      act.textContent = isCustomBtn ? (isManualTuning ? '另存预设' : isCustomEmpty ? '新建' : on ? '✓ 生效中' : '切换') : on ? '✓ 生效中' : '切换';
    }
    if (on && !isManualTuning) {
      activeTitle = btn.querySelector('.v2-preset-top strong')?.textContent || '';
      activeDetail = btn.dataset.fullDesc || btn.title || '';
    }
  });
  document.querySelectorAll('[data-v2-custom-id]').forEach((btn) => {
    const on = Boolean(activeCustomId) && btn.dataset.v2CustomId === activeCustomId;
    btn.classList.toggle('primary', on);
    btn.classList.toggle('is-active', on);
    const badge = btn.querySelector('.v2-preset-status-badge');
    if (badge) badge.textContent = on ? '✓ 生效中' : '自定义';
    if (on) {
      activeTitle = btn.dataset.presetName || btn.querySelector('.v2-preset-top strong')?.textContent || '';
      activeDetail = btn.dataset.fullDesc || '';
    }
  });
  const noteEl = document.getElementById('v2ActivePresetNote');
  if (noteEl) {
    if (activeDetail) {
      noteEl.textContent = `当前档位（${activeTitle}）：${activeDetail}`;
    } else {
      const lastCustom = v2LastActiveCustomPresetId
        ? (Array.isArray(v2CustomPresetsCache) ? v2CustomPresetsCache : []).find((p) => p.id === v2LastActiveCustomPresetId)
        : null;
      if (lastCustom) {
        noteEl.innerHTML =
          `当前为手动微调状态（已自动保存并热生效，未改动原预设「${esc(lastCustom.name)}」）。` +
          `<button type="button" class="small" data-v2-overwrite-last-custom="${esc(lastCustom.id)}" style="margin-left:8px;padding:2px 8px;font-size:11.5px">将当前修改同步到「${esc(lastCustom.name)}」</button>`;
      } else {
        noteEl.textContent = '当前为手动微调状态（所有修改已自动保存并热生效，不会覆盖已存预设；如需存档可点「+ 另存当前为预设」或预设卡上的「更新」）。';
      }
    }
  }
  if (typeof syncOverviewPresetFromV2 === 'function') {
    syncOverviewPresetFromV2(activeCustomId ? `custom:${activeCustomId}` : normActive);
  }
}
function markV2ManualPresetState() {
  syncV2PresetCards('');
}
document.getElementById('v2ActivePresetNote')?.addEventListener('click', (ev) => {
  const btn = ev.target?.closest?.('[data-v2-overwrite-last-custom]');
  if (!btn) return;
  const id = btn.dataset.v2OverwriteLastCustom || '';
  const found = (Array.isArray(v2CustomPresetsCache) ? v2CustomPresetsCache : []).find((p) => p.id === id);
  if (found && typeof saveV2CustomPreset === 'function') {
    void saveV2CustomPreset({ silent: false, id: found.id, name: found.name, createNew: false, setActive: true });
  }
});
function updateV2PromptOverheadCard() {
  const tokEl = document.getElementById('v2OhTokens');
  if (!tokEl) return;
  renderPromptOverhead(tokEl);
}
async function loadV2Config(options = {}) {
  const preserveFocused = options?.preserveFocused === true;
  const isFocusedInV2 = (el) => Boolean(preserveFocused && el && document.activeElement === el);
  try {
    const r = await api('/api/socialV2/config');
    const c = r.config || {};
    if (typeof window !== 'undefined') window.__v2HydratingForm = true;
    const w = fillWakeFields(c, isFocusedInV2);
    const cnThinkEl = document.getElementById('v2ChineseThinkingEnabled');
    if (cnThinkEl) cnThinkEl.checked = w.chineseThinkingEnabled !== false;
    const mmEl = document.getElementById('v2MessageMergeEnabled');
    if (mmEl) mmEl.checked = w.messageMergeEnabled !== false;
    const mmWaitEl = document.getElementById('v2MessageMergeWaitSec');
    if (mmWaitEl) mmWaitEl.value = String(Math.round(((Number(w.messageMergeWaitMs) || 2000) / 1000) * 10) / 10);
    const privateWaitMs = Number(w.privateMessageMergeWaitMs);
    const pmSecVal = String(Math.round(((Number.isFinite(privateWaitMs) ? privateWaitMs : 600) / 1000) * 10) / 10);
    const pmWaitEl = document.getElementById('v2PrivateMergeWaitSec');
    if (pmWaitEl) pmWaitEl.value = pmSecVal;
    const pmCardEl = document.getElementById('v2PrivateMergeWaitCardSec');
    if (pmCardEl) pmCardEl.value = pmSecVal;
    const mmMaxEl = document.getElementById('v2MessageMergeMaxWaitSec');
    if (mmMaxEl) mmMaxEl.value = String(Math.round(((Number(w.messageMergeMaxWaitMs) || 10000) / 1000) * 10) / 10);
    const probSlider = document.getElementById('v2ProbSlider');
    const hourSlider = document.getElementById('v2HourLimitSlider');
    const concSlider = document.getElementById('v2ConcurrencySlider');
    const isActivelyDraggingSlider = (el) => Boolean(el && typeof window !== 'undefined' && window.__lgRangeDragging && document.activeElement === el);
    if (probSlider && !isActivelyDraggingSlider(probSlider))
      probSlider.value = String(Math.min(30, Math.max(0, Math.round(Number(w.recommendedProbability ?? 0.05) * 100))));
    if (hourSlider && !isActivelyDraggingSlider(hourSlider)) hourSlider.value = String(Math.min(60, Math.max(5, Math.round(Number(w.maxWakePerHour ?? 12)))));
    if (concSlider && !isActivelyDraggingSlider(concSlider)) {
      const rawC = r.maxConcurrentTurns;
      const concurrent = Number(rawC);
      const cVal = rawC === 0 ? 0 : Number.isFinite(concurrent) && concurrent > 0 ? Math.min(16, Math.max(1, Math.round(Number(rawC)))) : 2;
      concSlider.value = String(cVal);
    }
    if (typeof syncWakeSliderLabels === 'function') syncWakeSliderLabels();
    const pa = fillSendFields(c, w);
    renderV2CustomPresetsList(c.customPresets, c.customPreset || null);
    const curProb = Number(w.recommendedProbability ?? 0.05);
    const savedPreset = String(c.activePreset || '').trim();
    const customIdFromSaved = savedPreset.startsWith('custom:') ? savedPreset.slice(7) : '';
    const hasExplicitPreset =
      ['eco', 'balanced', 'lively', 'full'].includes(savedPreset) ||
      (savedPreset === 'custom' && v2CustomPresetsCache.length > 0) ||
      (Boolean(customIdFromSaved) && v2CustomPresetsCache.some((p) => p.id === customIdFromSaved));
    let activeEcoPreset = '';
    if (hasExplicitPreset) {
      activeEcoPreset = savedPreset;
    } else if (c.activePreset === '') {
      activeEcoPreset = '';
    } else {
      const matchedNamed = v2CustomPresetsCache.find((p) => matchesV2CustomPreset(c, p));
      if (matchedNamed) {
        activeEcoPreset = `custom:${matchedNamed.id}`;
      } else {
        activeEcoPreset =
          curProb <= 0.001
            ? 'eco'
            : w.preSleepWaitEnabled === true || (pa.enabled === true && curProb >= 0.075)
              ? 'full'
              : pa.enabled === true || curProb >= 0.045
                ? 'lively'
                : 'balanced';
      }
    }
    syncV2PresetCards(activeEcoPreset);
    finishSocialFormHydration(c);
  } catch {
    if (typeof window !== 'undefined') window.__v2HydratingForm = false;
  }
}
function finishSocialFormHydration(c) {
  fillStickerAndVoiceFields(c);
  const rc = c.repeatChain || {};
  const lf = c.longForward || {};
  const qf = c.qqFace || {};
  const lmf = c.context?.longMessageFold || {};
  const gw = c.groupWelcome || {};
  const rcEl = document.getElementById('v2RepeatChainEnabled');
  const rcThreshEl = document.getElementById('v2RepeatChainThreshold');
  const rcMaxCharsEl = document.getElementById('v2RepeatChainMaxChars');
  const rcAllowAtOnlyEl = document.getElementById('v2RepeatChainAllowInAtOnly');
  const lfEl = document.getElementById('v2LongForwardEnabled');
  const qfEl = document.getElementById('v2QqFaceEnabled');
  const lmfEl = document.getElementById('v2LongMessageFoldEnabled');
  const gwEl = document.getElementById('v2GroupWelcomeEnabled');
  const gwModeEl = document.getElementById('v2GroupWelcomeMode');
  const gwTplEl = document.getElementById('v2GroupWelcomeTemplate');
  if (rcEl) rcEl.checked = rc.enabled !== false;
  if (rcThreshEl) rcThreshEl.value = String(Math.min(10, Math.max(2, Math.round(Number(rc.threshold) || 3))));
  if (rcMaxCharsEl) rcMaxCharsEl.value = String(Math.min(400, Math.max(10, Math.round(Number(rc.maxChars) || 40))));
  if (rcAllowAtOnlyEl) rcAllowAtOnlyEl.checked = rc.allowInAtOnly === true;
  if (lfEl) lfEl.checked = lf.enabled !== false;
  if (qfEl) qfEl.checked = qf.enabled === true;
  if (lmfEl) lmfEl.checked = lmf.enabled !== false;
  if (gwEl) gwEl.checked = gw.enabled === true;
  if (gwModeEl) gwModeEl.value = gw.mode === 'ai' ? 'ai' : 'template';
  if (gwTplEl) gwTplEl.value = gw.template || '欢迎 {name} 进群玩呀~';
  if (typeof window !== 'undefined') window.__v2HydratingForm = false;
  updateV2PromptOverheadCard();
  void fetchV2MeasuredPromptAudit();
  renderV2FeatureHub();
  void refreshV2HubSlangCfg();
  if (typeof refreshReminders === 'function') void refreshReminders();
  v2ConfigLoadedOnce = true;
}
function readRepeatSettings() {
  return {
    repeatChain: {
      enabled: document.getElementById('v2RepeatChainEnabled')?.checked !== false,
      threshold: Math.min(10, Math.max(2, Math.round(Number(document.getElementById('v2RepeatChainThreshold')?.value) || 3))),
      maxChars: Math.min(400, Math.max(10, Math.round(Number(document.getElementById('v2RepeatChainMaxChars')?.value) || 40))),
      allowInAtOnly: document.getElementById('v2RepeatChainAllowInAtOnly')?.checked === true,
    },
  };
}
function v2ToolLogStatus(entry) {
  if (entry.type === 'result') {
    const ok = entry.ok !== false;
    return `<span class="pill ${ok ? 'g' : 'r'}">${ok ? '成功' : '失败'}</span>`;
  }
  return '<span class="pill b">调用</span>';
}
function summarizeToolArgs(tool, args) {
  let obj;
  if (typeof args === 'string') {
    try {
      obj = JSON.parse(args);
    } catch {
      return args || '';
    }
  } else obj = args;
  if (!obj || typeof obj !== 'object') return String(obj ?? '');
  const parts = [];
  const push = (k, v) => {
    if (v === undefined || v === null || v === '') return;
    parts.push(`${k}=${v}`);
  };
  const t = String(tool || '');
  const summarizeConfigChange = () => {
    const cfg = obj.config && typeof obj.config === 'object' ? obj.config : obj;
    push('mode', cfg.mode);
    push('infinite', cfg.infinite);
    const sleepUntil = cfg.sleepUntil || obj.sleepUntil;
    const sleepMs = cfg.sleepMs !== undefined ? cfg.sleepMs : obj.sleepMs;
    if (sleepUntil) push('sleepUntil', sleepUntil);
    else if (sleepMs !== undefined) push('sleepMs', sleepMs + 'ms');
    else push('sleep', '未设置时间');
    const tr = cfg.triggers && typeof cfg.triggers === 'object' ? cfg.triggers : {};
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
  };
  if (t.includes('qq_set_wake_config')) {
    summarizeConfigChange();
  } else if (t.includes('qq_wait_for_messages')) {
    push('timeoutMs', obj.timeoutMs != null ? obj.timeoutMs : '默认30000');
    push('minNewMessages', obj.minNewMessages != null ? obj.minNewMessages : 1);
    push('quietMs', obj.quietMs != null ? obj.quietMs : '默认8000');
  } else if (t.includes('qq_send_message')) {
    const msgs = Array.isArray(obj.messages) ? obj.messages : obj.messages != null ? [obj.messages] : [];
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
  } else if (
    t.includes('qq_get_prompt') ||
    t.includes('qq_get_unread_messages') ||
    t.includes('qq_get_recent_messages') ||
    t.includes('qq_social_state') ||
    t.includes('qq_get_my_recent_messages') ||
    t.includes('qq_get_message_detail') ||
    t.includes('qq_get_active_members')
  ) {
    push('key', obj.key);
    if (obj.messageId != null) push('messageId', obj.messageId);
    if (obj.limit != null) push('limit', obj.limit);
  } else {
    push('key', obj.key);
  }
  return parts.join(' | ') || JSON.stringify(obj);
}
function formatWakeStatus(r) {
  if (!r || !r.ok) return '<span class="meta">加载失败</span>';
  const wc = r.wakeConfig || {};
  const lines = [];
  const mode = wc.mode === 'active' ? '活跃（任何消息都会唤醒）' : wc.mode === 'diving' ? '潜水' : wc.mode || '未知';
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
// ── 发言模式：全部功能开关面板（拨动即保存、分类/状态筛选与搜索） ──────────────
const V2_HUB_CATS = [
  {
    id: 'trigger',
    name: '群聊触发与互动',
    desc: '主动冒泡、蹲守、复读与入群欢迎。',
    icon: '<path d="M21 14.5a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  },
  {
    id: 'memory',
    name: '记忆与黑话',
    desc: '黑话词库注入与唤醒参数引导。',
    icon: '<ellipse cx="12" cy="5.5" rx="8" ry="2.8"/><path d="M4 5.5v6c0 1.6 3.6 2.8 8 2.8s8-1.2 8-2.8v-6"/><path d="M4 11.5v6c0 1.6 3.6 2.8 8 2.8s8-1.2 8-2.8v-6"/>',
  },
  {
    id: 'media',
    name: '表情与多媒体',
    desc: '收藏表情、语音条与求真跑团。',
    icon: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/>',
  },
  {
    id: 'tools',
    name: 'AI 工具',
    desc: '关闭可省 Token，重启 AGY 生效。',
    icon: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-.5-.5-2.5z"/>',
  },
];
const V2_HUB_COST_LABEL = { high: '高耗', mid: '中耗', low: '低耗', zero: '0 Token' };
const V2_HUB_FEATURES = [
  {
    id: 'proactive',
    cat: 'trigger',
    name: '群聊主动冒泡',
    cost: 'high',
    short: '在已开启的群里按概率主动开话题',
    desc: '在已开启的群里，冷场一段时间后按概率主动开话题。点右侧齿轮按白名单群独立开关。',
    el: 'v2ProactiveEnabled',
    body: (on) => ({ proactive: { enabled: on } }),
  },
  {
    id: 'proactiveOwner',
    cat: 'trigger',
    name: '私聊主动搭话',
    cost: 'mid',
    short: '私聊冷场后主动找你或指定好友搭话',
    desc: '默认仅在你（ownerQQ）的私聊冷场后主动找你搭话；点右侧齿轮可分别展开配置「管理员（主人）私聊主动搭话」与「好友私聊主动搭话（按人独立配置）」。',
    el: 'v2ProactiveOwnerPrivate',
    body: (on) => ({ proactive: { ownerPrivateEnabled: on } }),
  },
  {
    id: 'preSleep',
    cat: 'trigger',
    name: '结束前蹲守',
    cost: 'high',
    short: '回合结束前等一下续话',
    desc: '回合结束前多等一会儿看有没有人接话，对话更连贯但会拉长占用。',
    el: 'v2PreSleepWaitEnabled',
    body: (on) => ({ wake: { preSleepWaitEnabled: on } }),
    extra: 'preSleep',
  },
  {
    id: 'recQuestion',
    cat: 'trigger',
    name: '提问唤醒',
    cost: 'mid',
    short: '群里有人提问时主动唤醒',
    desc: '群里出现疑似提问时也唤醒猫猫回答。',
    el: 'v2RecQuestion',
    body: (on) => ({ wake: { recommendedQuestion: on } }),
  },
  {
    id: 'recPoke',
    cat: 'trigger',
    name: '拍一拍唤醒',
    cost: 'low',
    short: '被拍一拍时唤醒回应',
    desc: '有人拍一拍猫猫时唤醒回应。',
    el: 'v2RecPoke',
    body: (on) => ({ wake: { recommendedPoke: on } }),
  },
  {
    id: 'burst',
    cat: 'trigger',
    name: '多条连发',
    cost: 'low',
    short: '一次回复按间隔分条发出',
    desc: '允许一次回复拆成多条，带真人化间隔依次发出。',
    el: 'v2BurstEnabled',
    body: (on) => ({ send: { burstEnabled: on } }),
  },
  {
    id: 'repeat',
    cat: 'trigger',
    name: '跟风复读',
    cost: 'zero',
    short: '多人同句时零耗时跟风复读',
    desc: '多位群友连发相同句子达到触发条数时由网关直接复读一句（单群 3 分钟冷却，支持 10~400 字）。',
    el: 'v2RepeatChainEnabled',
    body: (on) => ({ repeatChain: { enabled: on } }),
    extra: 'repeat',
  },
  {
    id: 'welcome',
    cat: 'trigger',
    name: '新人入群欢迎',
    cost: 'zero',
    short: '新群友进群时自动欢迎',
    desc: '自动欢迎新群友，单群 60 秒冷却；可选 0 Token 模板或 AI 人设欢迎。',
    el: 'v2GroupWelcomeEnabled',
    body: (on) => ({ groupWelcome: { enabled: on } }),
    extra: 'welcome',
  },
  {
    id: 'longForward',
    cat: 'trigger',
    name: '长回复合并转发',
    cost: 'zero',
    short: '长文本自动打包合并转发',
    desc: '回复超过 280 字或 8 行时打包成合并转发卡片，避免刷屏。',
    el: 'v2LongForwardEnabled',
    body: (on) => ({ longForward: { enabled: on } }),
  },
  {
    id: 'qqFace',
    cat: 'trigger',
    name: 'QQ 原生黄豆小表情',
    cost: 'zero',
    short: '文本穿插发送官方黄豆小表情',
    desc: '入站黄豆表情自动识别为可读名称，出站支持穿插 [表情:名称] 发送原生 OneBot face 段（单气泡上限 5 个，微信/桌宠自动降级 Emoji）。',
    el: 'v2QqFaceEnabled',
    body: (on) => ({ qqFace: { enabled: on } }),
  },
  {
    id: 'longMessageFold',
    cat: 'memory',
    name: '快照长消息自动折叠',
    cost: 'zero',
    short: '群聊长文折叠预览省 Token',
    desc: '群友长文（≥380 字，豁免主人私聊与显式 @/引用你）在快照中自动折叠为 120 字预览，需要时猫猫可调 qq_get_message_detail 读取 8000 字全文。',
    el: 'v2LongMessageFoldEnabled',
    body: (on) => ({ context: { longMessageFold: { enabled: on } } }),
  },
  {
    id: 'reminders',
    cat: 'trigger',
    name: '持久化每日闹钟与定时提醒',
    cost: 'zero',
    short: '聊天一句话设跨重启定时提醒',
    desc: '直接对猫猫说「每天 7:30 叫我起床」即可写入本地持久化闹钟，跨会话/重启不掉，平时 0 Token 消耗，到点自动唤醒。',
    el: 'v2RemindersEnabled',
    body: (on) => ({ tools: { reminders: on } }),
  },
  {
    id: 'messageMerge',
    cat: 'trigger',
    name: '对话合并（防抖等待）',
    cost: 'zero',
    short: '防抖合并连发消息再回复',
    desc: '收到消息后先等待几秒，期间连发的多条消息会自动顺延并一并交给猫猫，避免拆开刷屏并节省额度。',
    el: 'v2MessageMergeEnabled',
    body: (on) => ({ wake: { messageMergeEnabled: on } }),
    extra: 'messageMerge',
  },
  {
    id: 'slangInject',
    cat: 'memory',
    name: '黑话词库注入',
    cost: 'mid',
    short: '将已确认群黑话注入上下文',
    desc: '把已确认的群黑话注入聊天上下文，让猫猫听得懂梗。',
    slang: 'enabled',
  },
  {
    id: 'slangOnlineLookup',
    cat: 'memory',
    name: '不懂自动联网查梗',
    cost: 'low',
    short: '遇陌生热梗实时联网秒查不卡死',
    desc: '遇到本地词库未收录的新梗或空耳谐音（如叮咚鸡、南北绿豆）时自动联网查释义并防长考卡死，无需等人工审批也能自然接梗。',
    slang: 'onlineLookup',
    defaultOn: true,
  },
  {
    id: 'slangExtract',
    cat: 'memory',
    name: '后台自动学黑话',
    cost: 'high',
    short: '定期从群聊提取候选黑话',
    desc: '定时开后台学习会话，从群聊里提取疑似黑话候选。',
    slang: 'autoExtract',
  },
  {
    id: 'slangResearch',
    cat: 'memory',
    name: '黑话自动联网研究',
    cost: 'high',
    short: '自动联网查释义供你确认',
    desc: '候选词达到阈值后自动联网查含义，结果回到黑话词库待你确认。',
    slang: 'autoResearch',
  },
  {
    id: 'slangAutoConfirm',
    cat: 'memory',
    name: '黑话自动确认入库',
    cost: 'mid',
    short: '研究确认后免审自动生效',
    desc: '自动联网研究确认有明确释义且非高风险词条后，免人工审批直接置为已确认并生效（完整模式默认开启）。',
    slang: 'autoConfirm',
  },
  {
    id: 'recs',
    cat: 'memory',
    name: '唤醒推荐值引导',
    cost: 'mid',
    short: '在提示词附带潜水与唤醒参考',
    desc: '在提示词里附带推荐的潜水/唤醒参数；关闭后猫猫完全自主判断。',
    el: 'v2ProvideRecommendations',
    body: (on) => ({ provideRecommendations: on }),
  },
  {
    id: 'sticker',
    cat: 'media',
    name: '表情包体系',
    cost: 'mid',
    short: '识别并发送群聊表情包',
    desc: '同步 QQ 收藏表情，让猫猫能看懂并发送表情包。',
    el: 'v2StickerEnabled',
    body: (on) => ({ sticker: { enabled: on } }),
  },
  {
    id: 'stickerBuiltin',
    cat: 'media',
    name: '启用内置表情包',
    cost: 'low',
    short: '附带插件内置三套表情包',
    desc: '启用插件自带内置表情（哈基米 / Gemini猫娘 / Flash）；关闭后仅用自定义目录与 QQ 收藏。',
    el: 'v2StickerIncludeBuiltin',
    body: (on) => ({ sticker: { includeBuiltinStickers: on } }),
  },
  {
    id: 'voiceTts',
    cat: 'media',
    name: 'AI 语音条合成 (TTS)',
    cost: 'low',
    short: '把回复合成为 QQ 语音条（点齿轮调音色与自动概率）',
    desc: 'Edge-TTS 需要宿主语音服务或 Azure Speech，开启时同步激活发语音权限，让猫猫把口语念成 QQ 语音条发出（支持豆包 / Fish Audio Drama 3 / Gemini / BreezeBlue / GPT-SoVITS）。',
    el: 'v2TtsEnabled',
    body: (on) => (on ? { voice: { enabled: true, tts: { enabled: true } }, tools: { sendVoice: true } } : { voice: { tts: { enabled: false } } }),
  },
  {
    id: 'voiceSpontaneous',
    cat: 'media',
    name: 'AI 自主按气氛发语音',
    cost: 'low',
    short: '免喊“发语音”，聊到撒娇/早晚安/玩梗自己开口',
    desc: '默认关闭（你不叫她发语音时不会主动调语音工具）；开启后无需提醒，猫猫会根据聊天情绪与气氛自主调 qq_speak 开口发语音条。',
    el: 'v2TtsSpontaneousSpeak',
    body: (on) =>
      on
        ? { voice: { enabled: true, tts: { enabled: true, spontaneousSpeak: true } }, tools: { sendVoice: true } }
        : { voice: { tts: { spontaneousSpeak: false } } },
  },
  {
    id: 'music',
    cat: 'media',
    name: '网易云 / QQ 音乐听歌与点歌',
    cost: 'low',
    short: '原生听歌识旋律歌词，也能搜歌发音乐卡片',
    desc: '解析网易云音乐与 QQ 音乐长短链/分享卡片，截取精华音轨供猫猫原生多模态收听旋律唱腔（附双语歌词与热评），同时支持猫猫主动搜歌发音乐卡片。点右侧齿轮配置试听参数与可选 VIP Cookie。',
    el: 'v2MusicEnabled',
    body: (on) => ({ tools: { music: on } }),
  },
  {
    id: 'factCheck',
    cat: 'media',
    name: '基米求真（辟谣检测）',
    cost: 'low',
    short: '联网核验消息/图片真伪',
    desc: '引用消息/图片/合并转发说「基米求真」自动联网核验辟谣，支持可选自动嗅探与 24h 零 Token 缓存。',
    el: 'v2FcEnabled',
    body: (on) => ({ factCheck: { enabled: on } }),
  },
  {
    id: 'trpgDice',
    cat: 'media',
    name: 'TRPG 跑团骰娘 & AI KP',
    cost: 'low',
    short: '支持骰点指令与 AI 带团',
    desc: '零 Token 真随机指令（.r/.ra/.sc/.st/.coc/.dnd/.jrrp）+ 大成功/大失败人设吐槽 + AI 带团工具。',
    el: 'v2TrpgEnabled',
    body: (on) => ({ trpg: { enabled: on } }),
  },
  {
    id: 'tabletopGames',
    cat: 'media',
    name: '海龟汤 & 谁是卧底桌游',
    cost: 'zero',
    short: '入座分流零打扰 · 15分钟自动散桌',
    desc: '群聊短局海龟汤与谁是卧底状态机：未入座群友正常水群零打扰，支持 15 分钟自动散桌与 JSON/YAML 本地题包导入。',
    el: 'v2TabletopEnabled',
    body: (on) => ({ tabletop: { enabled: on } }),
  },
  {
    id: 'stickerPrompt',
    cat: 'media',
    name: '表情摘要注入提示词',
    cost: 'mid',
    short: '附带常用表情摘要提高命中率',
    desc: '每次唤醒附带常用表情摘要，发表情更准但会增加提示词体积。',
    el: 'v2StickerIncludePrompt',
    body: (on) => ({ sticker: { includeInPrompt: on } }),
  },
  {
    id: 'stickerCollect',
    cat: 'media',
    name: 'AI 收藏表情',
    cost: 'low',
    short: '自动收藏群友常用表情',
    desc: '猫猫偶尔收藏群友发的表情并写简短备注。',
    el: 'v2StickerCollectEnabled',
    body: (on) => ({ sticker: { collect: { enabled: on } } }),
  },
];
function v2HubMergeConfigPatch(target, src) {
  for (const [k, v] of Object.entries(src || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (!target[k] || typeof target[k] !== 'object' || Array.isArray(target[k])) target[k] = {};
      v2HubMergeConfigPatch(target[k], v);
    } else {
      target[k] = v;
    }
  }
  return target;
}
function v2HubCardHtml(f) {
  const on = v2HubIsOn(f);
  const title = f.tool ? `<code>${esc(f.name)}</code>` : `<strong>${esc(f.name)}</strong>`;
  const descStr = String(f.desc || '').trim();
  const shortStr = String(f.short || descStr).trim();
  const needInfo = descStr.length > shortStr.length || descStr.length > 20;
  const infoTag = needInfo ? `<span class="v2-feat-info" tabindex="0" title="${esc(descStr)}" aria-label="${esc(descStr)}">ⓘ</span>` : '';
  return (
    `<div class="v2-feat${on ? '' : ' is-off'}" data-feat-id="${esc(f.id)}">` +
    `<div class="v2-feat-main"><div class="v2-feat-top">${title}<span class="v2-feat-cost ${f.cost}">${V2_HUB_COST_LABEL[f.cost] || ''}</span></div>` +
    `<div class="v2-feat-desc-row"><div class="v2-feat-desc" title="${esc(descStr)}">${esc(shortStr)}</div>${infoTag}</div><div class="v2-feat-extra"></div></div>` +
    (f.id === 'proactive'
      ? '<button type="button" class="v2-group-gear" data-open-proactive-groups aria-label="分群主动冒泡设置" title="按群独立设置主动冒泡" aria-controls="v2GroupProactivePage"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="m10 2-.5 2.4-2 .9-2.2-.8-2 3.5L5 9.6v2.8L3.3 14l2 3.5 2.2-.8 2 .9.5 2.4h4l.5-2.4 2-.9 2.2.8 2-3.5-1.7-1.6V9.6L20.7 8l-2-3.5-2.2.8-2-.9L14 2z"/><circle cx="12" cy="11" r="3"/></svg></button>'
      : '') +
    (f.id === 'proactiveOwner'
      ? '<button type="button" class="v2-group-gear" data-open-proactive-owner aria-label="私聊主动搭话配置" title="分别展开配置管理员与普通好友私聊主动搭话" aria-controls="v2OwnerProactivePage"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="m10 2-.5 2.4-2 .9-2.2-.8-2 3.5L5 9.6v2.8L3.3 14l2 3.5 2.2-.8 2 .9.5 2.4h4l.5-2.4 2-.9 2.2.8 2-3.5-1.7-1.6V9.6L20.7 8l-2-3.5-2.2.8-2-.9L14 2z"/><circle cx="12" cy="11" r="3"/></svg></button>'
      : '') +
    (f.id === 'music'
      ? '<button type="button" class="v2-group-gear" data-open-music-config aria-label="网易云与 QQ 音乐设置" title="配置试听截取时长、可选 VIP Cookie 与链接测试" aria-controls="v2MusicConfigPage"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="m10 2-.5 2.4-2 .9-2.2-.8-2 3.5L5 9.6v2.8L3.3 14l2 3.5 2.2-.8 2 .9.5 2.4h4l.5-2.4 2-.9 2.2.8 2-3.5-1.7-1.6V9.6L20.7 8l-2-3.5-2.2.8-2-.9L14 2z"/><circle cx="12" cy="11" r="3"/></svg></button>'
      : '') +
    (f.id === 'voiceTts' || f.id === 'voiceSpontaneous'
      ? '<button type="button" class="v2-group-gear" data-open-tts-studio aria-label="前往声线与语音设置" title="前往人格工坊配置声线、自主开口与自动发语音概率"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="m10 2-.5 2.4-2 .9-2.2-.8-2 3.5L5 9.6v2.8L3.3 14l2 3.5 2.2-.8 2 .9.5 2.4h4l.5-2.4 2-.9 2.2.8 2-3.5-1.7-1.6V9.6L20.7 8l-2-3.5-2.2.8-2-.9L14 2z"/><circle cx="12" cy="11" r="3"/></svg></button>'
      : '') +
    `<label class="v2-switch" title="${on ? '点击关闭' : '点击开启'}"><input type="checkbox" role="switch" aria-checked="${on ? 'true' : 'false'}" data-feat-toggle="${esc(f.id)}"${on ? ' checked' : ''} aria-label="${esc(f.name)}"><span></span></label>` +
    '</div>'
  );
}
function v2HubBindToggles(container) {
  if (!container || container.__v2HubDelegated) return;
  container.__v2HubDelegated = true;
  container.addEventListener('change', (ev) => {
    const input = ev.target?.closest?.('[data-feat-toggle]');
    if (!input) return;
    input.setAttribute('aria-checked', String(input.checked));
    const id = input.dataset.featToggle;
    const f = v2HubAllFeatures().find((item) => item.id === id);
    if (f) void v2HubToggle(f, input);
  });
  container.addEventListener('click', (ev) => {
    const groupBtn = ev.target?.closest?.('[data-hub-group-toggle]');
    if (!groupBtn) return;
    const catId = groupBtn.dataset.hubGroupToggle;
    if (catId) void v2HubToggleGroup(catId, groupBtn);
  });
}
function v2HubMountPreSleepExtra(container) {
  const slot = container.querySelector('[data-feat-id="preSleep"] .v2-feat-extra');
  const wrap = document.getElementById('v2PreSleepExtraWrap');
  if (!slot || !wrap) return;
  wrap.hidden = false;
  slot.append(wrap);
}
function v2HubPatchFeatListInPlace(gridEl, feats) {
  if (!gridEl || !Array.isArray(feats)) return false;
  const cards = Array.from(gridEl.children).filter((el) => el && el.classList && el.classList.contains('v2-feat'));
  if (cards.length !== feats.length) return false;
  for (let i = 0; i < feats.length; i += 1) {
    if (cards[i].dataset.featId !== feats[i].id) return false;
  }
  for (let i = 0; i < feats.length; i += 1) {
    v2HubSyncCardNodeState(cards[i], feats[i]);
  }
  return true;
}
