// ── 二代社交主动群聊选择、主人主动关怀日程、分段滑块、TTS 声线配置与回复节奏预设控制器 ──
const proactiveGroupsApi = '/api/whitelist/proactive-groups';
const proactiveGroupWrites = new Set();
let proactiveGroupPageVersion = 0;

async function openProactiveGroups() {
  const version = ++proactiveGroupPageVersion;
  const hub = document.getElementById('v2FeatureHub');
  const page = document.getElementById('v2GroupProactivePage');
  const status = document.getElementById('v2GroupProactiveStatus');
  const list = document.getElementById('v2GroupProactiveList');
  const opPage = document.getElementById('v2OwnerProactivePage');
  const mcPage = document.getElementById('v2MusicConfigPage');
  if (!hub || !page || !status || !list) return;
  if (opPage) { stopOwnerProactiveTimers(); opPage.hidden = true; }
  if (mcPage) mcPage.hidden = true;
  hub.hidden = true;
  page.hidden = false;
  list.replaceChildren();
  status.textContent = '正在读取群白名单…';
  document.getElementById('v2GroupProactiveBack')?.focus({ preventScroll: true });
  window.animateSubPanel?.(page);
  try {
    await Promise.allSettled([...proactiveGroupWrites]);
    const r = await api(proactiveGroupsApi);
    if (version !== proactiveGroupPageVersion) return;
    if (!r?.ok) throw new Error(r?.error || '读取失败');
    if (!Array.isArray(r.groups) || !r.groups.length) {
      status.textContent = '群白名单为空。请先到「群聊与好友」添加白名单群聊。';
      return;
    }
    status.textContent = r.masterEnabled
      ? '只在下方已开启的群里主动冒泡（即时保存生效）。'
      : '总开关已关闭。可预先选群，打开「群聊主动冒泡」总开关后生效。';
    list.innerHTML = r.groups.map(({ id, name, enabled }) =>
      `<div class="v2-feat${enabled ? '' : ' is-off'}"><div class="v2-feat-main"><strong>${esc(name || ('群 ' + id))}</strong>`
      + `<div class="v2-feat-desc">${esc(name ? `群号 ${id}` : id)}</div>`
      + `</div><label class="v2-switch" title="${enabled ? '点击关闭' : '点击开启'}"><input type="checkbox" role="switch" aria-checked="${enabled ? 'true' : 'false'}" data-proactive-group="${esc(id)}" aria-label="${esc((name || '群') + ' ' + id + ' 主动冒泡')}"${enabled ? ' checked' : ''}><span></span></label></div>`
    ).join('');
    window.staggerRevealCards?.(Array.from(list.children).slice(0, 24), { baseDelay: 0, stepMs: 20, maxDelay: 180 });
  } catch (err) {
    if (version === proactiveGroupPageVersion) status.textContent = '读取群白名单失败：' + (err?.message ?? err);
  }
}

function closeProactiveGroups(restoreFocus = true) {
  ++proactiveGroupPageVersion;
  const page = document.getElementById('v2GroupProactivePage');
  const hub = document.getElementById('v2FeatureHub');
  if (page) page.hidden = true;
  if (hub) hub.hidden = false;
  if (restoreFocus && hub) {
    window.animateSubPanel?.(hub);
    hub.querySelector('[data-open-proactive-groups]')?.focus({ preventScroll: true });
  }
}

async function saveProactiveGroup(input) {
  if (input.__lgSaving) return;
  const enabled = input.checked;
  input.__lgSaving = true;
  const swWrap = input.closest('label.v2-switch');
  swWrap?.classList.add('is-toggle-saving');
  if (swWrap) swWrap.title = enabled ? '点击关闭' : '点击开启';
  input.setAttribute('aria-checked', String(enabled));
  input.closest('.v2-feat')?.classList.toggle('is-off', !enabled);
  try {
    const r = await api(proactiveGroupsApi, 'POST', { groupId: input.dataset.proactiveGroup, enabled });
    if (!r?.ok) throw new Error(r?.error || '保存失败');
    showConsoleToast(enabled ? '✅ 已开启该群主动冒泡' : '⏸ 已关闭该群主动冒泡');
  } catch (err) {
    input.checked = !enabled;
    input.setAttribute('aria-checked', String(!enabled));
    if (swWrap) swWrap.title = !enabled ? '点击关闭' : '点击开启';
    input.closest('.v2-feat')?.classList.toggle('is-off', enabled);
    window.__lgToggleEngine?.syncInput?.(input);
    showConsoleToast('❌ 分群主动冒泡保存失败：' + (err?.message ?? err));
  } finally {
    input.__lgSaving = false;
    swWrap?.classList.remove('is-toggle-saving');
  }
}

document.getElementById('v2HubBody')?.addEventListener('click', (ev) => {
  if (ev.target.closest('[data-open-proactive-groups]')) void openProactiveGroups();
  if (ev.target.closest('[data-open-proactive-owner]')) void openOwnerProactivePage();
  if (ev.target.closest('[data-open-proactive-friends]')) void openFriendProactivePage();
  if (ev.target.closest('[data-open-music-config]') && typeof openMusicConfigPage === 'function') void openMusicConfigPage();
  if (ev.target.closest('[data-open-tts-studio]') && typeof setConsolePage === 'function') {
    setConsolePage('persona', { focus: true, target: 'section-voice-tts' });
    if (typeof setPersonaMainTab === 'function') setPersonaMainTab('voice');
  }
});
document.getElementById('v2GroupProactiveBack')?.addEventListener('click', () => closeProactiveGroups());

// ── 管理员私聊主动搭话 · 独立二级调试页 ─────────────────────────────────────
const ownerProactiveStatusApi = '/api/socialV2/owner-proactive/status';
const ownerProactiveActionApi = '/api/socialV2/owner-proactive/action';
let ownerProactivePageVersion = 0;
let ownerProactiveLastStatus = null;
let ownerProactiveTickTimer = null;
let ownerProactivePollTimer = null;
let ownerProactiveFormHydrated = false;

function formatOpRemain(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h} 小时 ${m} 分 ${s} 秒`;
  if (m > 0) return `${m} 分 ${s} 秒`;
  return `${s} 秒`;
}

function formatOpBjClock(ts) {
  if (!ts) return '--';
  const d = new Date(Number(ts) + 8 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

function renderOwnerProactiveLiveCards(st) {
  if (!st) return;
  const now = Date.now();
  const badge = document.getElementById('v2OpModeBadge');
  const hint = document.getElementById('v2OpStatusHint');
  const masterSw = document.getElementById('v2OpMasterSwitch');
  const nextCd = document.getElementById('v2OpNextCountdown');
  const nextClk = document.getElementById('v2OpNextClock');
  const nowPeriod = document.getElementById('v2OpNowPeriod');
  const nowClk = document.getElementById('v2OpNowClock');
  const alarmCountEl = document.getElementById('v2OpAlarmCount');
  const nextAlarmHint = document.getElementById('v2OpNextAlarmHint');
  const unans = document.getElementById('v2OpUnanswered');
  const cdHint = document.getElementById('v2OpCooldownHint');
  const botNote = document.getElementById('v2OpBotAdjustNote');
  const alarmListEl = document.getElementById('v2OpAlarmList');
  const logsEl = document.getElementById('v2OpLogs');

  if (masterSw) {
    masterSw.checked = st.enabled === true;
    masterSw.setAttribute('aria-checked', String(st.enabled === true));
  }
  const modeMap = {
    disabled: ['已关闭', ''],
    sleeping: ['休眠中', 'is-sleep'],
    paused_unanswered: ['读空气已暂停', 'is-paused'],
    slot_sleep: ['休眠时段', 'is-sleep'],
    temp_active: [`临时活跃(${st.effectiveTierLabel || '中档'})`, 'is-mid'],
    active: [`${st.effectiveTierLabel || '活跃'}运行中`, st.effectiveTierKey === 'high' ? 'is-high' : (st.effectiveTierKey === 'low' ? 'is-low' : 'is-mid')],
  };
  const [badgeText, badgeCls] = modeMap[st.statusMode] || ['运行中', ''];
  if (badge) {
    badge.textContent = badgeText;
    badge.className = 'v2-op-badge' + (badgeCls ? ' ' + badgeCls : '');
  }
  const ownerChannelsDesc = [
    st.ownerQQ ? `QQ(${st.ownerQQ}${st.qqOnline ? '·在线' : ''})` : '',
    st.ownerWechatId ? `微信(${st.ownerWechatRaw || st.ownerWechatId}${st.wechatOnline ? '·在线' : ''})` : '',
  ].filter(Boolean).join(' + ') || '未配置';
  const activeTargetLabel = st.activePlatform === 'wechat' ? '微信私聊' : 'QQ 私聊';
  const platHintEl = document.getElementById('v2OpPlatformLiveHint');
  if (platHintEl) {
    platHintEl.textContent = st.configured
      ? `已绑定主人通道：${ownerChannelsDesc} · 当前下一轮投递目标：${activeTargetLabel}（目标端离线时自动回退另一在线端）。`
      : '请先在「基础设置」配置管理员 QQ 或在「微信桥接」配置主人微信 ID。';
  }
  if (hint) {
    if (!st.configured) {
      hint.textContent = '尚未配置管理员 QQ（ownerQQ）或主人微信 ID（wechat.ownerWechatId），请先配置至少一端。';
    } else if (!st.enabled) {
      hint.textContent = `总开关已关闭（${ownerChannelsDesc}）。可先调好首选平台、6 时段作息与闹钟参数，打开右上角开关立即生效。`;
    } else if (st.statusMode === 'sleeping') {
      hint.textContent = `当前处于休眠模式（当前目标：${activeTargetLabel}），早安催醒闹钟会按设定档位提醒与追催；若你在任意端表达不想睡了，模型会自主取消休眠。`;
    } else if (st.statusMode === 'paused_unanswered') {
      hint.textContent = `连续 ${st.unansweredProactiveCount} 条主动消息未获回复，已自动闭嘴防打扰，你在 QQ 或微信私聊任意开口就会立即恢复。`;
    } else if (st.statusMode === 'temp_active' && st.tempActiveUntil > now) {
      hint.textContent = `休眠时段开口已解锁临时活跃模式（当前目标：${activeTargetLabel}），剩余 ${formatOpRemain(st.tempActiveUntil - now)}。`;
    } else {
      hint.textContent = `主人通道：${ownerChannelsDesc} · 当前目标：${activeTargetLabel} · 到点结合北京时间、猫的记忆与双端近期对话自主决定是否搭话。`;
    }
  }

  if (nextCd && nextClk) {
    if (!st.enabled) {
      nextCd.textContent = '未开启';
      nextClk.textContent = '打开右上角开关后自动排期';
    } else if (st.statusMode === 'sleeping') {
      nextCd.textContent = st.wakeUpAt > now ? formatOpRemain(st.wakeUpAt - now) : '等待早安唤醒';
      nextClk.textContent = st.wakeUpAt > 0 ? `早安闹钟：北京时间 ${formatOpBjClock(st.wakeUpAt)}` : '休眠中';
    } else if (st.statusMode === 'paused_unanswered') {
      nextCd.textContent = '等待回复解锁';
      nextClk.textContent = '你发送任意私聊消息后立即恢复循环';
    } else if (st.nextCheckAt > now) {
      nextCd.textContent = formatOpRemain(st.nextCheckAt - now);
      nextClk.textContent = `预计北京时间 ${formatOpBjClock(st.nextCheckAt)}${st.statusMode === 'slot_sleep' ? ' 结束休眠时段' : ' 唤醒思考'}`;
    } else {
      nextCd.textContent = '即将检查';
      nextClk.textContent = '等待下一轮排期…';
    }
  }

  if (nowPeriod && nowClk) {
    const slotName = st.currentSlot?.name || '未知时段';
    nowPeriod.textContent = st.isTempActive ? `${slotName} · 临时活跃` : `${slotName}（${st.effectiveTierLabel || '--'}）`;
    nowClk.textContent = `北京时间 ${formatOpBjClock(now)}`;
  }

  const alarms = Array.isArray(st.eventAlarms) ? st.eventAlarms : [];
  const tabAlarmBadge = document.getElementById('v2OpTabAlarmBadge');
  if (tabAlarmBadge) {
    tabAlarmBadge.textContent = String(alarms.length);
    tabAlarmBadge.hidden = alarms.length === 0;
  }
  if (alarmCountEl && nextAlarmHint) {
    alarmCountEl.textContent = `${alarms.length} 个`;
    if (alarms.length > 0) {
      const sorted = [...alarms].sort((a, b) => (a.nextFireAt || 0) - (b.nextFireAt || 0));
      const soon = sorted[0];
      nextAlarmHint.textContent = soon.nextFireAt > now
        ? `最近：「${soon.title}」${formatOpRemain(soon.nextFireAt - now)}后`
        : `最近：「${soon.title}」即将触发`;
    } else {
      nextAlarmHint.textContent = '暂无待触发闹钟';
    }
  }

  if (unans && cdHint) {
    const silentTxt = (st.consecutiveSilentCount || 0) > 0 ? ` · 连续沉默 ${st.consecutiveSilentCount} 次` : '';
    unans.textContent = `未回复 ${st.unansweredProactiveCount ?? 0} / ${st.maxUnanswered ?? 2}${silentTxt}`;
    if (st.cooldownUntil > now) {
      cdHint.textContent = `冷却中：剩余 ${formatOpRemain(st.cooldownUntil - now)}`;
    } else if (st.lastChatTime > 0) {
      cdHint.textContent = `上次聊天 ${formatOpBjClock(st.lastChatTime)}（已过 ${Math.floor((now - st.lastChatTime) / 60000)} 分钟）`;
    } else {
      cdHint.textContent = '已过冷却期，可正常唤醒';
    }
  }

  const circBadge = document.getElementById('v2OpCircadianBadge');
  const circBar = document.getElementById('v2OpCircadianBar');
  const circHint = document.getElementById('v2OpCircadianHint');
  if (circBadge && circBar && circHint) {
    const circ = st.circadian || {};
    const phase = String(circ.phase || 'awake');
    const wakePct = Math.round((Number(circ.wakeProgress ?? 1) || 0) * 100);
    const drowsyPct = Math.round((Number(circ.drowsiness ?? 0) || 0) * 100);
    if (phase === 'waking') {
      circBadge.className = 'mem-clarity-pill is-fuzzy';
      circBadge.textContent = `🌅 ${circ.label || '刚醒迷糊'} · 清醒 ${wakePct}%`;
      circBar.style.width = `${Math.max(8, Math.min(100, wakePct))}%`;
      circHint.textContent = circ.promptHint || '刚起床正慢慢醒神，字句软糯慢半拍';
    } else if (phase === 'drowsy') {
      circBadge.className = 'mem-clarity-pill is-fuzzy';
      circBadge.textContent = `🌙 ${circ.label || '睡前犯困'} · 困意 ${drowsyPct}%`;
      circBar.style.width = `${Math.max(8, Math.min(100, 100 - drowsyPct))}%`;
      circHint.textContent = circ.promptHint || '夜深泛起困意，精力回落说话轻软简短';
    } else if (phase === 'sleeping') {
      circBadge.className = 'mem-clarity-pill is-trace';
      circBadge.textContent = `💤 ${circ.label || '半梦半醒'}`;
      circBar.style.width = '10%';
      circHint.textContent = circ.promptHint || '正处于休息熟睡状态，被叫醒时迷糊软糯';
    } else {
      circBadge.className = 'mem-clarity-pill is-clear';
      circBadge.textContent = `☀️ ${circ.label || '清醒在线'}`;
      circBar.style.width = '100%';
      circHint.textContent = '白昼清醒常态（唤醒度 100%），不附加多余作息提示词';
    }
  }

  const nextEvBadge = document.getElementById('v2OpNextEventBadge');
  const nextEvSum = document.getElementById('v2OpNextEventSummary');
  const recentEvTrail = document.getElementById('v2OpRecentEventTrail');
  if (nextEvBadge && nextEvSum && recentEvTrail) {
    const ev = st.nextCandidateEvent || null;
    const evIcons = {
      due_promise: '⏰',
      special_day: '🎂',
      busy_guard: '🛡️',
      follow_up: '💬',
      circadian_care: '🍵',
      life_share: '📱',
      memory_echo: '🧶',
      long_absence_miss: '💗',
    };
    if (ev && ev.category) {
      const icon = evIcons[ev.category] || '✨';
      nextEvBadge.className = ev.recommendSilence
        ? 'mem-clarity-pill is-fuzzy'
        : 'mem-clarity-pill is-vivid';
      nextEvBadge.textContent = `${icon} ${ev.label || ev.category}${ev.recommendSilence ? '（建议静默）' : ''}`;
      nextEvSum.textContent = ev.summary || '结合上下文与时间差自动评估主动切口';
    } else {
      nextEvBadge.className = 'mem-clarity-pill is-trace';
      nextEvBadge.textContent = '💬 待配置管理员';
      nextEvSum.textContent = '配置管理员 QQ 后将实时展示下一轮主动关怀事件分类';
    }
    const recentEvs = Array.isArray(st.recentProactiveEvents) ? st.recentProactiveEvents : [];
    if (recentEvs.length > 0) {
      const trailStr = recentEvs
        .slice(-3)
        .map((e) => `${evIcons[e.category] || '·'}${e.label || e.category}`)
        .join(' → ');
      recentEvTrail.textContent = `近期已用切口：${trailStr}（自动降权轮换防套路）`;
    } else {
      recentEvTrail.textContent = '近期已用切口：暂无已发送主动记录（自动防复读轮换）';
    }
  }

  const gateBadge = document.getElementById('v2OpGateBadge');
  const gateSum = document.getElementById('v2OpGateSummary');
  const transHint = document.getElementById('v2OpTransientHint');
  if (gateBadge && gateSum && transHint) {
    const lg = st.localGate || null;
    if (!st.configured) {
      gateBadge.className = 'mem-clarity-pill is-trace';
      gateBadge.textContent = '待配置';
      gateSum.textContent = '配置管理员账号后，忙碌、道别 8h 静默与低精力均在本地 0 Token 短路拦截';
    } else if (lg && lg.allowWake === false) {
      const gateMap = { busy_guard: '忙碌免打扰拦截', bye_quiet: '道别 8h 静默中', low_social_energy: '社交精力休整中' };
      gateBadge.className = 'mem-clarity-pill is-fuzzy';
      gateBadge.textContent = gateMap[lg.gate] || '0-Token 静默拦截';
      gateSum.textContent = lg.reason || '本地门卫已短路拦截本轮唤醒（0 LLM Token 消耗）';
    } else {
      gateBadge.className = 'mem-clarity-pill is-clear';
      gateBadge.textContent = (Number(st.duePromisesCount) || 0) > 0 ? '到期约定优先放行' : '放行就绪 (0 空转)';
      gateSum.textContent = lg?.reason || '当前无忙碌/道别静默阻断，到达排期时间点才会按需唤醒';
    }
    const tsState = st.transientUserState;
    const tsLabel = tsState?.label ? `${tsState.label}（2h 镜像生效中）` : '暂无';
    transHint.textContent = `瞬时状态镜像：${tsLabel} · 到期约定：${Number(st.duePromisesCount) || 0} 项`;
  }

  const recBadge = document.getElementById('v2OpReceptivityBadge');
  const socBar = document.getElementById('v2OpSocialEnergyBar');
  const recHint = document.getElementById('v2OpReceptivityHint');
  if (recBadge && socBar && recHint) {
    const rec = st.receptivity || {};
    const recPct = Math.round((Number(rec.score ?? 0.58) || 0) * 100);
    const mult = Number(rec.intervalMultiplier ?? 1).toFixed(2).replace(/\.00$/, '.0');
    const socPct = Math.round(Math.max(0, Math.min(1, Number(st.socialEnergy ?? 0.88))) * 100);
    const outboxList = Array.isArray(st.thoughtOutbox) ? st.thoughtOutbox : [];
    const pendingThoughts = outboxList.filter((t) => t && (t.state === 'thought' || t.state === 'attempted')).length;
    recBadge.className = recPct >= 50 ? 'mem-clarity-pill is-vivid' : 'mem-clarity-pill is-fuzzy';
    recBadge.textContent = `买账度 ${recPct}% · 间隔 ×${mult}`;
    socBar.style.width = `${Math.max(8, socPct)}%`;
    recHint.textContent = `社交精力 ${socPct}% · 动态未回上限 ${rec.effectiveMaxUnanswered ?? st.maxUnanswered ?? 2} 条 · 念头队列 ${pendingThoughts} 项`;
  }

  const covWarn = document.getElementById('v2OpCoverageWarn');
  if (covWarn) {
    const cov = st.coverage;
    if (cov && !cov.ok) {
      const parts = [];
      if (cov.missingHours?.length) parts.push(`漏配小时：${cov.missingHours.map((h) => `${h}:00`).join('、')}`);
      if (cov.overlapHours?.length) parts.push(`重叠小时：${cov.overlapHours.map((h) => `${h}:00`).join('、')}`);
      covWarn.textContent = `⚠️ 24 小时时段未完整无缝覆盖（${parts.join('；')}）`;
      covWarn.hidden = false;
    } else {
      covWarn.hidden = true;
    }
  }

  if (botNote) {
    botNote.textContent = st.lastBotSlotAdjustNote
      ? `最近 Bot 自动调整：${st.lastBotSlotAdjustNote}`
      : '开启后，Bot 会在聊天中了解你的作息变化时自动微调对应时段权重。';
  }

  if (alarmListEl) {
    const setAlarmHtml = (html) => (typeof patchHtmlIfChanged === 'function' ? patchHtmlIfChanged(alarmListEl, html) : (alarmListEl.innerHTML = html));
    if (!alarms.length) {
      const emptyHtml = typeof renderAppleEmptyState === 'function'
        ? renderAppleEmptyState({ icon: 'clock', title: '暂无进行中的事件闹钟', hint: '私聊约定提醒或互道晚安后自动创建' })
        : '<div class="meta">暂无进行中的事件闹钟</div>';
      setAlarmHtml(emptyHtml);
    } else {
      const tierBadge = (t) => (t === 'high'
        ? '<span class="v2-op-badge is-high">高档</span>'
        : (t === 'mid' ? '<span class="v2-op-badge is-mid">中档</span>' : '<span class="v2-op-badge is-low">低档</span>'));
      setAlarmHtml(alarms.map((a) => {
        const remainText = a.nextFireAt > now ? `${formatOpRemain(a.nextFireAt - now)} 后（${formatOpBjClock(a.nextFireAt)}）` : '即将触发';
        return `<div class="v2-op-alarm-row">`
          + `<div class="v2-op-alarm-main">`
          + `<div class="v2-op-alarm-top">${tierBadge(a.tier)}<strong>${esc(a.title)}</strong><span class="meta">已催 ${a.nagCount || 0}/${a.maxNagCount || 3} 次 · 每 ${a.repeatMin || 20} 分追催</span></div>`
          + `<div class="meta">下次提醒：${remainText}</div>`
          + `</div>`
          + `<button type="button" class="small" data-op-cancel-alarm="${esc(a.id)}">完成/取消</button>`
          + `</div>`;
      }).join(''));
    }
  }

  if (logsEl) {
    const logs = Array.isArray(st.logs) ? st.logs : [];
    logsEl.textContent = logs.length
      ? logs.map((item) => (typeof item === 'string' ? item : item.text)).join('\n')
      : '暂无大白话运行日志（开启开关或点击上方调试按钮后会实时记录）';
  }
}

function hydrateOwnerProactiveForm(sched) {
  if (!sched) return;
  if (typeof window !== 'undefined') window.__opHydratingForm = true;
  try {
  const tierList = document.getElementById('v2OpTierList');
  const slotList = document.getElementById('v2OpSlotList');
  if (tierList) {
    const keys = [
      ['high', '高档'],
      ['mid', '中档'],
      ['low', '低档'],
    ];
    tierList.innerHTML = keys.map(([k, defLabel]) => {
      const t = sched.tiers?.[k] || {};
      const minM = Math.max(1, Math.round((Number(t.minMs) || 60000) / 60000));
      const maxM = Math.max(minM, Math.round((Number(t.maxMs) || minM * 60000) / 60000));
      return `<div class="v2-op-tier-row" data-op-tier="${k}">`
        + `<strong>${esc(t.label || defLabel)}</strong>`
        + `<label class="v2-op-inline-field"><span>最小间隔(分)</span><input type="number" data-tier-field="minMin" min="1" max="720" value="${minM}"></label>`
        + `<label class="v2-op-inline-field"><span>最大间隔(分)</span><input type="number" data-tier-field="maxMin" min="1" max="720" value="${maxM}"></label>`
        + `</div>`;
    }).join('');
  }
  if (slotList) {
    const slots = Array.isArray(sched.slots) ? sched.slots : [];
    slotList.innerHTML = slots.map((s, idx) => {
      const opts = [
        ['sleep', '休眠'],
        ['low', '低档'],
        ['mid', '中档'],
        ['high', '高档'],
      ].map(([v, label]) => `<option value="${v}"${s.tier === v ? ' selected' : ''}>${label}</option>`).join('');
      return `<div class="v2-op-slot-row" data-op-slot="${idx}">`
        + `<label class="v2-op-inline-field"><span>时段 ${idx + 1} 名称</span><input type="text" data-slot-field="name" value="${esc(s.name || '')}"></label>`
        + `<label class="v2-op-inline-field"><span>开始(时)</span><input type="number" data-slot-field="startHour" min="0" max="23" value="${Number(s.startHour) || 0}"></label>`
        + `<label class="v2-op-inline-field"><span>结束(时)</span><input type="number" data-slot-field="endHour" min="0" max="24" value="${Number(s.endHour) || 0}"></label>`
        + `<label class="v2-op-inline-field"><span>权重档位</span><select data-slot-field="tier">${opts}</select></label>`
        + `</div>`;
    }).join('');
  }
  const allowBotEl = document.getElementById('v2OpAllowBotAdjust');
  if (allowBotEl) allowBotEl.checked = sched.allowBotAdjustSlots !== false;
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = String(v); };
  setVal('v2OpPreferredPlatform', sched.preferredPlatform || 'last_active');
  setVal('v2OpAlarmLowRepeatMin', sched.alarms?.lowRepeatMin ?? 20);
  setVal('v2OpAlarmMidRepeatMin', sched.alarms?.midRepeatMin ?? 15);
  setVal('v2OpAlarmHighDelayMin', sched.alarms?.highDelayMin ?? 30);
  setVal('v2OpAlarmHighRepeatMin', sched.alarms?.highRepeatMin ?? 10);
  setVal('v2OpAlarmMaxNag', sched.alarms?.maxNagCount ?? 3);
  setVal('v2OpCooldownMin', Math.round((Number(sched.cooldownMs) || 0) / 60000));
  setVal('v2OpSleepAlarmHours', sched.sleepAlarmHours ?? 6);
  setVal('v2OpDaytimeUnlockHours', sched.daytimeUnlockHours ?? 2);
  setVal('v2OpDaytimeUnlockTier', sched.daytimeUnlockTier || 'low');
  setVal('v2OpMaxUnanswered', sched.maxUnanswered ?? 2);
  } finally {
    if (typeof window !== 'undefined') window.__opHydratingForm = false;
  }
}

function collectOwnerProactiveScheduleFromForm() {
  const prev = ownerProactiveLastStatus?.schedule || {};
  const tiers = { ...(prev.tiers || {}), sleep: { label: '休眠', minMs: 0, maxMs: 0 } };
  document.querySelectorAll('#v2OpTierList [data-op-tier]').forEach((row) => {
    const k = row.dataset.opTier;
    const defMin = k === 'high' ? 75 : (k === 'low' ? 180 : 120);
    const minM = Math.max(1, Number(row.querySelector('[data-tier-field="minMin"]')?.value) || defMin);
    const maxM = Math.max(minM, Number(row.querySelector('[data-tier-field="maxMin"]')?.value) || minM);
    tiers[k] = {
      label: prev.tiers?.[k]?.label || (k === 'high' ? '高档' : (k === 'low' ? '低档' : '中档')),
      minMs: Math.round(minM * 60000),
      maxMs: Math.round(maxM * 60000),
    };
  });
  const slots = [];
  document.querySelectorAll('#v2OpSlotList [data-op-slot]').forEach((row) => {
    slots.push({
      name: String(row.querySelector('[data-slot-field="name"]')?.value || '').trim() || '自定义时段',
      startHour: Math.min(23, Math.max(0, Math.round(Number(row.querySelector('[data-slot-field="startHour"]')?.value) || 0))),
      endHour: Math.min(24, Math.max(0, Math.round(Number(row.querySelector('[data-slot-field="endHour"]')?.value) || 0))),
      tier: row.querySelector('[data-slot-field="tier"]')?.value || 'mid',
    });
  });
  return {
    preferredPlatform: document.getElementById('v2OpPreferredPlatform')?.value || prev.preferredPlatform || 'last_active',
    allowBotAdjustSlots: document.getElementById('v2OpAllowBotAdjust')?.checked !== false,
    cooldownMs: Math.max(0, Math.round((Number(document.getElementById('v2OpCooldownMin')?.value) || 0) * 60000)),
    sleepAlarmHours: Math.max(0.5, Number(document.getElementById('v2OpSleepAlarmHours')?.value) || 6),
    daytimeUnlockHours: Math.max(0.5, Number(document.getElementById('v2OpDaytimeUnlockHours')?.value) || 2),
    daytimeUnlockTier: document.getElementById('v2OpDaytimeUnlockTier')?.value || 'low',
    maxUnanswered: Math.max(1, Math.round(Number(document.getElementById('v2OpMaxUnanswered')?.value) || 2)),
    goodnightKeywords: prev.goodnightKeywords,
    alarms: {
      lowRepeatMin: Math.max(1, Math.round(Number(document.getElementById('v2OpAlarmLowRepeatMin')?.value) || 20)),
      midRepeatMin: Math.max(1, Math.round(Number(document.getElementById('v2OpAlarmMidRepeatMin')?.value) || 15)),
      highDelayMin: Math.max(1, Math.round(Number(document.getElementById('v2OpAlarmHighDelayMin')?.value) || 30)),
      highRepeatMin: Math.max(1, Math.round(Number(document.getElementById('v2OpAlarmHighRepeatMin')?.value) || 10)),
      maxNagCount: Math.max(1, Math.round(Number(document.getElementById('v2OpAlarmMaxNag')?.value) || 3)),
    },
    tiers,
    slots,
  };
}

function stopOwnerProactiveTimers() {
  if (ownerProactiveTickTimer) { clearInterval(ownerProactiveTickTimer); ownerProactiveTickTimer = null; }
  if (window.HakimiPollScheduler && typeof window.HakimiPollScheduler.unregister === 'function') {
    window.HakimiPollScheduler.unregister('owner-proactive-status');
  }
  if (ownerProactivePollTimer) { clearInterval(ownerProactivePollTimer); ownerProactivePollTimer = null; }
}

async function fetchOwnerProactiveStatus({ hydrateForm = false, version = ownerProactivePageVersion } = {}) {
  const r = await api(ownerProactiveStatusApi);
  if (version !== ownerProactivePageVersion) return null;
  if (!r?.ok) throw new Error(r?.error || '读取状态失败');
  ownerProactiveLastStatus = r;
  renderOwnerProactiveLiveCards(r);
  if (hydrateForm || !ownerProactiveFormHydrated) {
    hydrateOwnerProactiveForm(r.schedule);
    ownerProactiveFormHydrated = true;
  }
  return r;
}

async function openOwnerProactivePage({ focusSection = 'owner' } = {}) {
  const version = ++ownerProactivePageVersion;
  const fpVersion = ++friendProactivePageVersion;
  ownerProactiveFormHydrated = false;
  const hub = document.getElementById('v2FeatureHub');
  const gpPage = document.getElementById('v2GroupProactivePage');
  const mcPage = document.getElementById('v2MusicConfigPage');
  const page = document.getElementById('v2OwnerProactivePage');
  if (!hub || !page) return;
  if (gpPage) gpPage.hidden = true;
  if (mcPage) mcPage.hidden = true;
  hub.hidden = true;
  page.hidden = false;
  const ownerDd = document.getElementById('v2OpOwnerDropdown');
  const friendDd = document.getElementById('v2OpFriendDropdown');
  if (focusSection === 'friend') {
    if (friendDd) friendDd.open = true;
    if (ownerDd) ownerDd.open = false;
  } else {
    if (ownerDd) ownerDd.open = true;
  }
  document.getElementById('v2OwnerProactiveBack')?.focus({ preventScroll: true });
  window.animateSubPanel?.(page);
  stopOwnerProactiveTimers();
  void fetchFriendProactivePage(fpVersion).catch((err) => {
    const statusEl = document.getElementById('v2FpStatus');
    if (fpVersion === friendProactivePageVersion && statusEl) {
      statusEl.textContent = '读取失败：' + (err?.message ?? err);
    }
  });
  try {
    await fetchOwnerProactiveStatus({ hydrateForm: true, version });
  } catch (err) {
    const hint = document.getElementById('v2OpStatusHint');
    if (hint) hint.textContent = '读取状态失败：' + (err?.message ?? err);
  }
  if (version !== ownerProactivePageVersion) return;
  let __catOwnerProactivePollBusy = false;
  const isOwnerProactiveVisible = () => !document.hidden && !page.hidden && (typeof currentConsolePage === 'undefined' || currentConsolePage === 'social-v2' || currentConsolePage === 'v2');
  ownerProactiveTickTimer = setInterval(() => {
    if (ownerProactiveLastStatus && isOwnerProactiveVisible()) renderOwnerProactiveLiveCards(ownerProactiveLastStatus);
  }, 1000);
  const runOwnerProactivePollTick = () => {
    if (!isOwnerProactiveVisible() || __catOwnerProactivePollBusy) return;
    __catOwnerProactivePollBusy = true;
    return Promise.resolve(fetchOwnerProactiveStatus({ hydrateForm: false, version })).catch(() => {}).finally(() => {
      __catOwnerProactivePollBusy = false;
    });
  };
  if (window.HakimiPollScheduler && typeof window.HakimiPollScheduler.register === 'function') {
    window.HakimiPollScheduler.register('owner-proactive-status', runOwnerProactivePollTick, {
      intervalMs: 5000,
      pages: ['social-v2', 'v2'],
      immediate: false,
    });
  } else {
    ownerProactivePollTimer = setInterval(runOwnerProactivePollTick, 5000);
  }
}

function closeOwnerProactivePage(restoreFocus = true) {
  ++ownerProactivePageVersion;
  stopOwnerProactiveTimers();
  const page = document.getElementById('v2OwnerProactivePage');
  const hub = document.getElementById('v2FeatureHub');
  if (page) page.hidden = true;
  if (hub) hub.hidden = false;
  if (restoreFocus && hub) {
    renderV2FeatureHub();
    window.animateSubPanel?.(hub);
    hub.querySelector('[data-open-proactive-owner]')?.focus({ preventScroll: true });
  }
}

document.getElementById('v2OwnerProactiveBack')?.addEventListener('click', () => closeOwnerProactivePage());
document.getElementById('v2OpRefreshBtn')?.addEventListener('click', async () => {
  try {
    await fetchOwnerProactiveStatus({ hydrateForm: true });
    showConsoleToast('✅ 已刷新作息与闹钟状态');
  } catch (err) {
    showConsoleToast('❌ 刷新失败：' + (err?.message ?? err));
  }
});
document.getElementById('v2OpMasterSwitch')?.addEventListener('change', async (ev) => {
  const input = ev.target;
  if (input.__lgSaving) return;
  const on = input.checked;
  input.__lgSaving = true;
  const swWrap = input.closest('label.v2-switch');
  swWrap?.classList.add('is-toggle-saving');
  try {
    const r = await api('/api/socialV2/config', 'POST', { proactive: { ownerPrivateEnabled: on }, activePreset: '' });
    if (!r?.ok) throw new Error(r?.error || '保存失败');
    const srcEl = document.getElementById('v2ProactiveOwnerPrivate');
    if (srcEl) srcEl.checked = on;
    const resolvedPreset = typeof r?.config?.activePreset === 'string' ? r.config.activePreset : '';
    if (typeof syncV2PresetCards === 'function') syncV2PresetCards(resolvedPreset);
    else markV2ManualPresetState();
    await fetchOwnerProactiveStatus({ hydrateForm: false });
    showConsoleToast(on ? '✅ 已开启管理员私聊主动搭话' : '⏸ 已关闭管理员私聊主动搭话');
  } catch (err) {
    input.checked = !on;
    window.__lgToggleEngine?.syncInput?.(input);
    showConsoleToast('❌ 开关保存失败：' + (err?.message ?? err));
  } finally {
    input.__lgSaving = false;
    swWrap?.classList.remove('is-toggle-saving');
  }
});
document.getElementById('v2OpPreferredPlatform')?.addEventListener('change', async (ev) => {
  const preferredPlatform = ev.target.value || 'last_active';
  try {
    const r = await api('/api/socialV2/config', 'POST', { proactive: { ownerSchedule: { preferredPlatform } } });
    if (!r?.ok) throw new Error(r?.error || '保存失败');
    await fetchOwnerProactiveStatus({ hydrateForm: false });
    showConsoleToast('已更新主动关怀首选平台');
  } catch (err) {
    showConsoleToast('首选平台保存失败：' + (err?.message ?? err));
  }
});
function setOwnerProactiveSubTab(tabName) {
  document.querySelectorAll('#v2OpTabs [data-op-tab]').forEach((b) => {
    const active = b.dataset.opTab === tabName;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('#v2OwnerProactivePage [data-op-panel]').forEach((p) => {
    p.hidden = p.dataset.opPanel !== tabName;
  });
  document.getElementById('v2OpTabs')?.__lgSeg?.sync?.();
}

document.getElementById('v2OpTabs')?.addEventListener('click', (ev) => {
  const btn = ev.target?.closest?.('[data-op-tab]');
  if (!btn) return;
  setOwnerProactiveSubTab(btn.dataset.opTab);
});

let __opAutoSaveTimer = null;
async function saveOwnerProactiveScheduleFromUi({ silentToast = false } = {}) {
  const msg1 = document.getElementById('v2OpSaveMsg');
  const msg2 = document.getElementById('v2OpAlarmSaveMsg');
  const pendingTxt = silentToast ? '自动保存中…' : '保存中…';
  if (msg1) msg1.textContent = pendingTxt;
  if (msg2) msg2.textContent = pendingTxt;
  try {
    const ownerSchedule = collectOwnerProactiveScheduleFromForm();
    const r = await api('/api/socialV2/config', 'POST', { proactive: { ownerSchedule } });
    if (!r?.ok) throw new Error(r?.error || '保存失败');
    const st = await fetchOwnerProactiveStatus({ hydrateForm: !silentToast });
    const covWarnTxt = st?.coverage && !st.coverage.ok ? '（注意：24小时时段存在漏配或重叠，请查看上方黄字提示）' : '';
    const doneTxt = `✅ 已自动保存并立即重排${covWarnTxt}`;
    if (msg1) msg1.textContent = doneTxt;
    if (msg2) msg2.textContent = doneTxt;
    if (typeof window !== 'undefined' && window.__lgAppleMotion?.showAutoSaveWhisper) {
      window.__lgAppleMotion.showAutoSaveWhisper('section-social-v2');
    }
    if (!silentToast || covWarnTxt) {
      showConsoleToast(covWarnTxt ? '⚠️ 已保存，但 6 时段存在漏配或重叠' : '✅ 配置已保存并立即生效');
    }
  } catch (err) {
    const errTxt = '❌ 保存失败：' + (err?.message ?? err);
    if (msg1) msg1.textContent = errTxt;
    if (msg2) msg2.textContent = errTxt;
    showConsoleToast(errTxt);
  }
}

document.getElementById('v2OwnerProactivePage')?.addEventListener('change', (ev) => {
  if (typeof window !== 'undefined' && (window.__opHydratingForm || window.__v2HydratingForm)) return;
  const t = ev?.target;
  if (!t || !t.matches || !t.matches('input,select,textarea')) return;
  if (t.id === 'v2OpMasterSwitch' || t.id === 'v2OpPreferredPlatform') return;
  if (__opAutoSaveTimer) clearTimeout(__opAutoSaveTimer);
  __opAutoSaveTimer = setTimeout(() => {
    __opAutoSaveTimer = null;
    void saveOwnerProactiveScheduleFromUi({ silentToast: true });
  }, 360);
});

document.getElementById('v2OpResetDefaultBtn')?.addEventListener('click', async () => {
  if (!(await uiConfirm('确定恢复默认 6 时段作息权重与三档闹钟设置？'))) return;
  try {
    const r = await api(ownerProactiveActionApi, 'POST', { action: 'reset_default_schedule' });
    if (!r?.ok) throw new Error(r?.error || '恢复失败');
    if (r.status) {
      ownerProactiveLastStatus = r.status;
      renderOwnerProactiveLiveCards(r.status);
      hydrateOwnerProactiveForm(r.status.schedule);
    } else {
      await fetchOwnerProactiveStatus({ hydrateForm: true });
    }
    showConsoleToast('✅ 已恢复默认作息与闹钟设置');
  } catch (err) {
    showConsoleToast('❌ 恢复默认失败：' + (err?.message ?? err));
  }
});
document.getElementById('v2OwnerProactivePage')?.addEventListener('click', async (ev) => {
  if (ev.target?.closest?.('[data-op-save]')) {
    void saveOwnerProactiveScheduleFromUi();
    return;
  }
  const cancelBtn = ev.target?.closest?.('[data-op-cancel-alarm]');
  if (cancelBtn) {
    const alarmId = cancelBtn.dataset.opCancelAlarm;
    cancelBtn.disabled = true;
    try {
      const r = await api(ownerProactiveActionApi, 'POST', { action: 'cancel_alarm', alarmId });
      if (!r?.ok) throw new Error(r?.error || '取消失败');
      if (r.status) {
        ownerProactiveLastStatus = r.status;
        renderOwnerProactiveLiveCards(r.status);
      } else {
        await fetchOwnerProactiveStatus({ hydrateForm: false });
      }
      showConsoleToast('✅ 已结束该事件闹钟');
    } catch (err) {
      showConsoleToast('❌ 结束闹钟失败：' + (err?.message ?? err));
    } finally {
      cancelBtn.disabled = false;
    }
    return;
  }
  const btn = ev.target?.closest?.('[data-op-action]');
  if (!btn) return;
  const action = btn.dataset.opAction;
  const msg = document.getElementById('v2OpActionMsg');
  btn.disabled = true;
  if (msg) msg.textContent = '执行中…';
  try {
    const r = await api(ownerProactiveActionApi, 'POST', { action });
    if (!r?.ok) throw new Error(r?.error || r?.reason || '执行失败');
    if (r.status) {
      ownerProactiveLastStatus = r.status;
      renderOwnerProactiveLiveCards(r.status);
    } else {
      await fetchOwnerProactiveStatus({ hydrateForm: false });
    }
    const labels = {
      reschedule: '已重新随机排期',
      run_check_now: r.triggered ? '已唤醒模型自主思考' : `本次未唤醒（${r.reason || '不满足条件'}）`,
      force_trigger: '已强制唤醒模型思考',
      enter_sleep: '已开启休眠并设早安催醒闹钟',
      cancel_sleep: '已取消休眠并恢复 6 时段循环',
      wake_reset: '已重置全部状态并重新排期',
      clear_logs: '已清空运行日志',
    };
    const text = labels[action] || '执行成功';
    if (msg) msg.textContent = '✅ ' + text;
    showConsoleToast('✅ ' + text);
  } catch (err) {
    if (msg) msg.textContent = '❌ ' + (err?.message ?? err);
    showConsoleToast('❌ ' + (err?.message ?? err));
  } finally {
    btn.disabled = false;
  }
});
document.getElementById('v2GroupProactiveList')?.addEventListener('change', (ev) => {
  const input = ev.target.closest('[data-proactive-group]');
  if (!input) return;
  const write = saveProactiveGroup(input);
  proactiveGroupWrites.add(write);
  void write.finally(() => proactiveGroupWrites.delete(write));
});
document.getElementById('v2HubFilters')?.addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-hub-filter]');
  if (!btn) return;
  v2HubFilter = btn.dataset.hubFilter;
  renderV2FeatureHub({ animate: true });
});
document.getElementById('v2HubSearch')?.addEventListener('input', (ev) => {
  v2HubQuery = String(ev.target.value || '').trim().toLowerCase();
  renderV2FeatureHub();
});
document.getElementById('v2RemindersDetails')?.addEventListener('toggle', function () {
  if (this.open && typeof refreshReminders === 'function') void refreshReminders();
});
// 新人欢迎的模式与模板已移入功能卡片：修改后单独即时保存。
for (const id of ['v2GroupWelcomeMode', 'v2GroupWelcomeTemplate']) {
  document.getElementById(id)?.addEventListener('change', async () => {
    if (typeof window !== 'undefined' && window.__v2HydratingForm) return;
    try {
      const r = await api('/api/socialV2/config', 'POST', {
        groupWelcome: {
          mode: document.getElementById('v2GroupWelcomeMode')?.value === 'ai' ? 'ai' : 'template',
          template: (document.getElementById('v2GroupWelcomeTemplate')?.value || '').trim() || '欢迎 {name} 进群玩呀~',
        },
        activePreset: '',
      });
      if (r?.ok) markV2ManualPresetState();
      showConsoleToast(r?.ok ? '✅ 新人欢迎设置已自动保存' : ('❌ 保存失败：' + (r?.error || '未知错误')));
    } catch (err) {
      showConsoleToast('❌ 保存失败：' + (err?.message ?? err));
    }
  });
}
for (const id of ['v2RepeatChainThreshold', 'v2RepeatChainMaxChars', 'v2RepeatChainAllowInAtOnly']) {
  document.getElementById(id)?.addEventListener('change', async () => {
    if (typeof window !== 'undefined' && window.__v2HydratingForm) return;
    const threshEl = document.getElementById('v2RepeatChainThreshold');
    const maxCharsEl = document.getElementById('v2RepeatChainMaxChars');
    const allowAtOnlyEl = document.getElementById('v2RepeatChainAllowInAtOnly');
    if (!threshEl || !maxCharsEl) return;
    let threshold = Number(threshEl.value);
    if (!Number.isFinite(threshold)) threshold = 3;
    threshold = Math.min(10, Math.max(2, Math.round(threshold)));
    let maxChars = Number(maxCharsEl.value);
    if (!Number.isFinite(maxChars)) maxChars = 40;
    maxChars = Math.min(400, Math.max(10, Math.round(maxChars)));
    const allowInAtOnly = allowAtOnlyEl?.checked === true;
    threshEl.value = String(threshold);
    maxCharsEl.value = String(maxChars);
    try {
      const r = await api('/api/socialV2/config', 'POST', {
        repeatChain: {
          enabled: document.getElementById('v2RepeatChainEnabled')?.checked !== false,
          threshold,
          maxChars,
          allowInAtOnly,
        },
        activePreset: '',
      });
      if (r?.ok) markV2ManualPresetState();
      showConsoleToast(r?.ok ? `✅ 跟风复读参数已保存（${threshold} 条 · 最长 ${maxChars} 字${allowInAtOnly ? ' · 仅@群生效' : ''}）` : ('❌ 保存失败：' + (r?.error || '未知错误')));
    } catch (err) {
      showConsoleToast('❌ 保存失败：' + (err?.message ?? err));
    }
  });
}
// 对话合并等待期、独立私聊防抢话等待期与最长等待秒数：边界修正后单独即时保存，卡片框与高级设置框双向联动。
for (const id of ['v2MessageMergeWaitSec', 'v2PrivateMergeWaitCardSec', 'v2PrivateMergeWaitSec', 'v2MessageMergeMaxWaitSec']) {
  document.getElementById(id)?.addEventListener('change', async (ev) => {
    if (typeof window !== 'undefined' && window.__v2HydratingForm) return;
    const waitEl = document.getElementById('v2MessageMergeWaitSec');
    const privCardEl = document.getElementById('v2PrivateMergeWaitCardSec');
    const privAdvEl = document.getElementById('v2PrivateMergeWaitSec');
    const maxEl = document.getElementById('v2MessageMergeMaxWaitSec');
    if (!waitEl || !maxEl) return;
    let waitSec = Number(waitEl.value);
    if (!Number.isFinite(waitSec)) waitSec = 2;
    waitSec = Math.min(30, Math.max(0.5, Math.round(waitSec * 10) / 10));
    const privSrcEl = ev?.target?.id === 'v2PrivateMergeWaitSec' ? privAdvEl : (privCardEl || privAdvEl);
    let privSec = Number(privSrcEl?.value);
    if (!Number.isFinite(privSec) || privSec <= 0) privSec = 0.6;
    privSec = Math.min(30, Math.max(0.2, Math.round(privSec * 10) / 10));
    let maxSec = Number(maxEl.value);
    if (!Number.isFinite(maxSec)) maxSec = 10;
    maxSec = Math.min(60, Math.max(Math.max(waitSec, 1), Math.round(maxSec)));
    waitEl.value = String(waitSec);
    if (privCardEl) privCardEl.value = String(privSec);
    if (privAdvEl) privAdvEl.value = String(privSec);
    maxEl.value = String(maxSec);
    try {
      const r = await api('/api/socialV2/config', 'POST', {
        wake: {
          messageMergeWaitMs: Math.round(waitSec * 1000),
          privateMessageMergeWaitMs: Math.round(privSec * 1000),
          messageMergeMaxWaitMs: Math.round(maxSec * 1000),
        },
        activePreset: '',
      });
      if (r?.ok) markV2ManualPresetState();
      showConsoleToast(r?.ok ? `✅ 合并与防抢话已自动保存（群聊 ${waitSec}s / 私聊 ${privSec}s / 最长 ${maxSec}s）` : ('❌ 保存失败：' + (r?.error || '未知错误')));
    } catch (err) {
      showConsoleToast('❌ 保存失败：' + (err?.message ?? err));
    }
  });
}
// 结束前蹲守观察时长：边界修正后单独即时保存，卡片框与高级设置框双向联动。
for (const id of ['v2PreSleepWaitCardMin', 'v2PreSleepWaitMin']) {
  document.getElementById(id)?.addEventListener('change', async (ev) => {
    if (typeof window !== 'undefined' && window.__v2HydratingForm) return;
    let minVal = Number(ev.target?.value);
    if (!Number.isFinite(minVal) || minVal <= 0) minVal = 5;
    minVal = Math.min(30, Math.max(0.5, Math.round(minVal * 10) / 10));
    syncPreSleepWaitUi(minVal);
    try {
      const r = await api('/api/socialV2/config', 'POST', {
        wake: { preSleepWaitMs: Math.round(minVal * 60000) },
        activePreset: '',
      });
      if (r?.ok) markV2ManualPresetState();
      showConsoleToast(r?.ok ? `✅ 结束前蹲守时长已设为 ${formatPreSleepHintText(minVal)}` : ('❌ 保存失败：' + (r?.error || '未知错误')));
    } catch (err) {
      showConsoleToast('❌ 保存失败：' + (err?.message ?? err));
    }
  });
}
// 高级参数里直接改源开关时，同步刷新功能卡片状态。
document.getElementById('section-social-v2')?.addEventListener('change', (ev) => {
  if (ev.target?.closest?.('#v2FeatureHub, #v2GroupProactivePage, #v2OwnerProactivePage, #v2MusicConfigPage')) return;
  if (ev.target?.type === 'checkbox') renderV2FeatureHub();
});

// 阻止折叠下拉框标题栏中的开关点击触发展开/收起，并手动切换内部开关状态
document.getElementById('v2OwnerProactivePage')?.addEventListener('click', (ev) => {
  const swLabel = ev.target?.closest?.('label[data-stop-summary-toggle]');
  if (!swLabel) return;
  ev.preventDefault();
  ev.stopPropagation();
  const inp = swLabel.querySelector('input[type="checkbox"]');
  if (!inp || inp.disabled || inp.__lgSaving) return;
  inp.checked = !inp.checked;
  window.__lgToggleEngine?.syncInput?.(inp);
  inp.dispatchEvent(new Event('change', { bubbles: true }));
});

// ── 好友私聊主动搭话 · 按人独立配置二级页 ──────────────────────────────────
const friendProactiveApi = '/api/socialV2/friend-proactive';
let friendProactivePageVersion = 0;

function formatFpTime(ts) {
  if (!ts) return '暂无';
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return '暂无';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function renderFriendProactivePage(data) {
  const masterSw = document.getElementById('v2FpMasterSwitch');
  const badge = document.getElementById('v2FpCountBadge');
  const statusEl = document.getElementById('v2FpStatus');
  const selectEl = document.getElementById('v2FpFriendSelect');
  const listEl = document.getElementById('v2FpList');
  if (!listEl) return;

  const masterOn = data?.masterEnabled === true;
  const items = Array.isArray(data?.items) ? data.items : [];
  const available = Array.isArray(data?.availableFriends) ? data.availableFriends : [];

  if (masterSw) {
    masterSw.checked = masterOn;
    masterSw.setAttribute('aria-checked', String(masterOn));
    window.__lgToggleEngine?.syncInput?.(masterSw);
  }
  const srcEl = document.getElementById('v2ProactiveFriendPrivate');
  if (srcEl) srcEl.checked = masterOn;

  const activeCount = items.filter((it) => it?.config?.enabled === true).length;
  if (badge) {
    badge.textContent = `${activeCount}/${items.length} 位已启用`;
    badge.className = 'v2-op-badge' + (masterOn && activeCount > 0 ? ' is-mid' : '');
  }
  if (statusEl) {
    statusEl.textContent = !items.length
      ? '当前列表为空（默认仅主动私聊主人）。如需让猫猫主动找某位好友搭话，请先在上方添加该好友并设置其独立参数。'
      : (masterOn
        ? '总开关已开启：以下每位好友将按各自独立参数与防骚扰上限检查主动搭话机会。'
        : '总开关当前已关闭：可先添加并调好每位好友的独立参数，打开右上角总开关后立即生效。');
  }
  if (selectEl) {
    const prevVal = selectEl.value;
    selectEl.innerHTML = '<option value="">从好友列表选择…</option>' + available.map((f) =>
      `<option value="${esc(f.key)}">${esc(f.name)} (${esc(f.id)})</option>`
    ).join('');
    if (prevVal && available.some((f) => f.key === prevVal)) selectEl.value = prevVal;
  }

  if (!items.length) {
    listEl.innerHTML = '<div class="meta lg-inset-box" style="padding:14px;text-align:center">暂无手动添加的好友（默认仅主动私聊主人）。</div>';
    return;
  }

  listEl.innerHTML = items.map((item) => {
    const c = item.config || {};
    const rt = item.runtime || {};
    const minMin = Math.max(1, Math.round((Number(c.checkIntervalMinMs) || 1800000) / 60000));
    const maxMin = Math.max(minMin, Math.round((Number(c.checkIntervalMaxMs) || 5400000) / 60000));
    const idleMin = Math.max(1, Math.round((Number(c.idleThresholdMs) || 900000) / 60000));
    const prob = Number.isFinite(Number(c.probability)) ? Number(c.probability) : 0.3;
    const maxUnans = Number.isFinite(Number(c.maxUnanswered)) ? Number(c.maxUnanswered) : 2;
    const nightQuiet = c.nightQuiet !== false;
    const remark = String(c.remark || '');
    const title = item.name ? `${item.name} (${item.id})` : `QQ ${item.id}`;
    const unansText = maxUnans > 0 ? `${rt.unanswered || 0} / ${maxUnans}` : `${rt.unanswered || 0}（不限）`;
    const isPausedByUnans = maxUnans > 0 && (rt.unanswered || 0) >= maxUnans;
    const warnBadge = !item.allowed
      ? '<span class="v2-op-badge is-paused" title="该好友当前不在私聊准入范围内，无法发送私聊">未在私聊准入内</span>'
      : (isPausedByUnans ? '<span class="v2-op-badge is-sleep">连续未回暂停中</span>' : '');
    const accessNotice = !item.allowed
      ? '<div class="meta" style="padding:8px 10px;border-radius:8px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.35);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">'
        + '<span>⚠️ 该好友当前不在私聊白名单 / 准入范围内，主动搭话与私聊回复均不会发出。</span>'
        + '<button type="button" class="small" data-fp-action="open_access">前往「群聊与白名单」放行 →</button>'
        + '</div>'
      : '';
    return `<div class="lg-inset-box v2-fp-card${c.enabled ? '' : ' is-off'}" data-fp-key="${esc(item.key)}" style="padding:12px 14px;display:flex;flex-direction:column;gap:10px">`
      + `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">`
      + `<strong style="font-size:13.5px">${esc(title)}</strong>`
      + `<span class="meta">${esc(item.platform === 'wechat' ? '微信' : 'QQ')}</span>`
      + warnBadge
      + `<label class="v2-switch" style="margin-left:auto" title="${c.enabled ? '关闭该好友主动搭话' : '开启该好友主动搭话'}"><input type="checkbox" role="switch" data-fp-field="enabled"${c.enabled ? ' checked' : ''} aria-label="${esc(title)} 主动搭话开关"><span></span></label>`
      + `</div>`
      + accessNotice
      + `<div class="meta" style="display:flex;gap:14px;flex-wrap:wrap">`
      + `<span>上次对方发信：${esc(formatFpTime(rt.lastIncomingAt))}</span>`
      + `<span>连续未回：<b>${esc(unansText)}</b></span>`
      + `<span>下次检查：${esc(rt.nextCheckAt ? formatFpTime(rt.nextCheckAt) : (masterOn && c.enabled ? '待排程' : '未启用'))}</span>`
      + `</div>`
      + `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:8px;align-items:end">`
      + `<label class="meta" style="display:flex;flex-direction:column;gap:4px">最小间隔(分)<input type="number" min="1" max="1440" data-fp-field="minMin" value="${minMin}"></label>`
      + `<label class="meta" style="display:flex;flex-direction:column;gap:4px">最大间隔(分)<input type="number" min="1" max="1440" data-fp-field="maxMin" value="${maxMin}"></label>`
      + `<label class="meta" style="display:flex;flex-direction:column;gap:4px">安静阈值(分)<input type="number" min="1" max="1440" data-fp-field="idleMin" value="${idleMin}"></label>`
      + `<label class="meta" style="display:flex;flex-direction:column;gap:4px">触发概率(0~1)<input type="number" min="0" max="1" step="0.05" data-fp-field="probability" value="${prob}"></label>`
      + `<label class="meta" style="display:flex;flex-direction:column;gap:4px">连续未回上限(0不限)<input type="number" min="0" max="10" step="1" data-fp-field="maxUnanswered" value="${maxUnans}"></label>`
      + `<label class="apple-check-chip" style="height:34px;justify-content:center" title="23:00-08:00 跳过不打扰"><input type="checkbox" data-fp-field="nightQuiet"${nightQuiet ? ' checked' : ''}><span>夜间免打扰</span></label>`
      + `</div>`
      + `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">`
      + `<input type="text" data-fp-field="remark" maxlength="120" value="${esc(remark)}" placeholder="可选备注：对该好友的称呼或主动搭话提示（如：叫他阿明，平时聊游戏）" style="flex:1 1 220px" />`
      + `<button type="button" class="small primary" data-fp-action="save">保存参数</button>`
      + `<button type="button" class="small" data-fp-action="check_now" title="忽略随机概率立即尝试触发一次该好友的主动搭话检查">立即测试</button>`
      + `<button type="button" class="small" data-fp-action="reset_cooldown">重置未回</button>`
      + `<button type="button" class="small" data-fp-action="remove" style="color:var(--danger,#ef4444)">移出</button>`
      + `</div>`
      + `</div>`;
  }).join('');
}

function collectFpCardConfig(card) {
  const getVal = (field) => card.querySelector(`[data-fp-field="${field}"]`);
  const minMin = Math.max(1, Math.round(Number(getVal('minMin')?.value) || 30));
  const maxMin = Math.max(minMin, Math.round(Number(getVal('maxMin')?.value) || 90));
  const idleMin = Math.max(1, Math.round(Number(getVal('idleMin')?.value) || 15));
  const probability = Math.min(1, Math.max(0, Number(getVal('probability')?.value ?? 0.3)));
  const maxUnanswered = Math.min(10, Math.max(0, Math.round(Number(getVal('maxUnanswered')?.value ?? 2))));
  return {
    enabled: getVal('enabled')?.checked === true,
    checkIntervalMinMs: minMin * 60000,
    checkIntervalMaxMs: maxMin * 60000,
    idleThresholdMs: idleMin * 60000,
    probability,
    maxUnanswered,
    nightQuiet: getVal('nightQuiet')?.checked !== false,
    remark: String(getVal('remark')?.value || '').trim().slice(0, 120),
  };
}

async function fetchFriendProactivePage(version = friendProactivePageVersion) {
  const r = await api(friendProactiveApi);
  if (version !== friendProactivePageVersion) return null;
  if (!r?.ok) throw new Error(r?.error || '读取失败');
  renderFriendProactivePage(r);
  return r;
}

async function openFriendProactivePage() {
  return openOwnerProactivePage({ focusSection: 'friend' });
}

function closeFriendProactivePage(restoreFocus = true) {
  ++friendProactivePageVersion;
  return closeOwnerProactivePage(restoreFocus);
}
document.getElementById('v2FpRefreshBtn')?.addEventListener('click', async () => {
  try {
    await fetchFriendProactivePage();
    showConsoleToast('✅ 已刷新好友主动搭话列表');
  } catch (err) {
    showConsoleToast('❌ 刷新失败：' + (err?.message ?? err));
  }
});
document.getElementById('v2FpMasterSwitch')?.addEventListener('change', async (ev) => {
  const input = ev.target;
  if (input.__lgSaving) return;
  const enabled = input.checked;
  input.__lgSaving = true;
  const swWrap = input.closest('label.v2-switch');
  swWrap?.classList.add('is-toggle-saving');
  try {
    const r = await api(friendProactiveApi, 'POST', { action: 'master', enabled });
    if (!r?.ok) throw new Error(r?.error || '保存失败');
    renderFriendProactivePage(r);
    showConsoleToast(enabled ? '✅ 已开启好友私聊主动搭话总开关' : '⏸ 已关闭好友私聊主动搭话总开关');
  } catch (err) {
    input.checked = !enabled;
    window.__lgToggleEngine?.syncInput?.(input);
    showConsoleToast('❌ 保存失败：' + (err?.message ?? err));
  } finally {
    input.__lgSaving = false;
    swWrap?.classList.remove('is-toggle-saving');
  }
});
document.getElementById('v2FpAddBtn')?.addEventListener('click', async () => {
  const sel = document.getElementById('v2FpFriendSelect');
  const inp = document.getElementById('v2FpManualQq');
  const raw = String(inp?.value || '').trim() || String(sel?.value || '').trim();
  if (!raw) {
    showConsoleToast('请先选择好友或输入 QQ 号');
    return;
  }
  try {
    const r = await api(friendProactiveApi, 'POST', { action: 'upsert', key: raw });
    if (!r?.ok) throw new Error(r?.error || '添加失败');
    if (inp) inp.value = '';
    if (sel) sel.value = '';
    renderFriendProactivePage(r);
    const cleanId = raw.replace(/^(?:qq|wechat):(?:private:)?/i, '');
    const addedItem = Array.isArray(r.items)
      ? r.items.find((it) => it && (it.key === raw || it.id === cleanId))
      : null;
    if (addedItem && !addedItem.allowed) {
      showConsoleToast('⚠️ 已添加好友，但该好友不在私聊白名单/准入内，请先到「群聊与白名单」放行后才会生效');
    } else {
      showConsoleToast('✅ 已添加好友并创建独立配置');
    }
  } catch (err) {
    showConsoleToast('❌ 添加失败：' + (err?.message ?? err));
  }
});
document.getElementById('v2FpList')?.addEventListener('change', async (ev) => {
  const sw = ev.target.closest('input[data-fp-field="enabled"]');
  if (!sw) return;
  const card = sw.closest('.v2-fp-card');
  const key = card?.dataset?.fpKey;
  if (!card || !key) return;
  try {
    const r = await api(friendProactiveApi, 'POST', { action: 'upsert', key, config: collectFpCardConfig(card) });
    if (!r?.ok) throw new Error(r?.error || '保存失败');
    renderFriendProactivePage(r);
    showConsoleToast(sw.checked ? '✅ 已开启该好友主动搭话' : '⏸ 已关闭该好友主动搭话');
  } catch (err) {
    sw.checked = !sw.checked;
    showConsoleToast('❌ 保存失败：' + (err?.message ?? err));
  }
});
document.getElementById('v2FpList')?.addEventListener('click', async (ev) => {
  const btn = ev.target.closest('button[data-fp-action]');
  if (!btn) return;
  const card = btn.closest('.v2-fp-card');
  const key = card?.dataset?.fpKey;
  const action = btn.dataset.fpAction;
  if (action === 'open_access') {
    if (typeof setConsolePage === 'function') setConsolePage('sessions', { focus: true, target: 'section-sessions' });
    return;
  }
  if (!card || !key) return;
  btn.disabled = true;
  try {
    if (action === 'save') {
      const r = await api(friendProactiveApi, 'POST', { action: 'upsert', key, config: collectFpCardConfig(card) });
      if (!r?.ok) throw new Error(r?.error || '保存失败');
      renderFriendProactivePage(r);
      showConsoleToast('✅ 已保存该好友的独立参数');
    } else if (action === 'remove') {
      const r = await api(friendProactiveApi, 'POST', { action: 'remove', key });
      if (!r?.ok) throw new Error(r?.error || '移除失败');
      renderFriendProactivePage(r);
      showConsoleToast('已将该好友移出主动搭话列表');
    } else if (action === 'reset_cooldown') {
      const r = await api(friendProactiveApi, 'POST', { action: 'reset_cooldown', key });
      if (!r?.ok) throw new Error(r?.error || '重置失败');
      renderFriendProactivePage(r);
      showConsoleToast('✅ 已重置该好友的未回冷却计数');
    } else if (action === 'check_now') {
      const r = await api(friendProactiveApi, 'POST', { action: 'check_now', key, force: true });
      if (r?.items) renderFriendProactivePage(r);
      if (!r?.ok) throw new Error(r?.error || r?.actionResult?.error || '触发失败');
      showConsoleToast('✅ 已触发该好友的一次主动搭话检查');
    }
  } catch (err) {
    showConsoleToast('❌ 操作失败：' + (err?.message ?? err));
  } finally {
    btn.disabled = false;
  }
});
window.openFriendProactivePage = openFriendProactivePage;
window.closeFriendProactivePage = closeFriendProactivePage;

// 一级 4 标签切换（唤醒与频率 / 功能与工具开关 / 高级行为参数 / 求真与骰娘）
var currentV2MainTab = currentV2MainTab || 'wake';
var __v2FeatureHubDeferTimer = 0;
function setV2MainTab(targetTab, { animate = true } = {}) {
  const validTabs = ['wake', 'features', 'advanced', 'addons'];
  const prevTab = currentV2MainTab || 'wake';
  const nextTab = validTabs.includes(targetTab) ? targetTab : 'wake';
  const onV2Page = typeof currentConsolePage === 'string' && currentConsolePage === 'social-v2';
  const motion = typeof window.resolveTabDirection === 'function'
    ? window.resolveTabDirection(validTabs, prevTab, nextTab)
    : { dir: 1, span: 1, changed: prevTab !== nextTab };
  currentV2MainTab = nextTab;
  if (__v2FeatureHubDeferTimer) {
    clearTimeout(__v2FeatureHubDeferTimer);
    __v2FeatureHubDeferTimer = 0;
  }
  const gpPage = document.getElementById('v2GroupProactivePage');
  if (gpPage && !gpPage.hidden) closeProactiveGroups(false);
  const opPage = document.getElementById('v2OwnerProactivePage');
  if (opPage && !opPage.hidden) closeOwnerProactivePage(false);
  const mcPage = document.getElementById('v2MusicConfigPage');
  if (mcPage && !mcPage.hidden) {
    if (typeof closeMusicConfigPage === 'function') closeMusicConfigPage(false);
    else mcPage.hidden = true;
  }
  document.querySelectorAll('#v2MainTabs [data-v2-main-tab]').forEach((b) => {
    const active = b.dataset.v2MainTab === nextTab;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-selected', String(active));
  });
  // Read-Before-Write：在下方切换面板 hidden 之前先行读取标签几何信息启动滑块，消除强制同步重排
  document.getElementById('v2MainTabs')?.__lgSeg?.sync();
  const v2Sec = document.getElementById('section-social-v2');
  const addonsNav = document.getElementById('v2AddonsSubTabs');
  const factSec = document.getElementById('section-v2-factcheck');
  const trpgSec = document.getElementById('section-v2-trpg');
  const tabletopSec = document.getElementById('section-v2-tabletop');
  const qzoneSec = document.getElementById('section-v2-qzone');
  const idiomSec = document.getElementById('section-v2-idiom');
  const prevPanels = [];
  document.querySelectorAll('#section-social-v2 [data-v2-panel]').forEach((p) => {
    if (!p.hidden) prevPanels.push(p);
  });
  if (factSec && !factSec.hidden) prevPanels.push(factSec);
  if (trpgSec && !trpgSec.hidden) prevPanels.push(trpgSec);
  if (tabletopSec && !tabletopSec.hidden) prevPanels.push(tabletopSec);
  if (qzoneSec && !qzoneSec.hidden) prevPanels.push(qzoneSec);
  if (idiomSec && !idiomSec.hidden) prevPanels.push(idiomSec);

  let shownPanel = null;
  const showAddons = onV2Page && nextTab === 'addons';
  const activeAddon = typeof currentV2AddonTab === 'string' && currentV2AddonTab ? currentV2AddonTab : 'section-v2-factcheck';
  const shouldAnim = Boolean(animate && onV2Page && motion.changed && typeof window.transitionSubTabPanels === 'function');
  const applyDom = () => {
    if (v2Sec) {
      v2Sec.dataset.activeV2Tab = nextTab;
      v2Sec.classList.toggle('is-addons-only', nextTab === 'addons');
    }
    document.querySelectorAll('#section-social-v2 [data-v2-panel]').forEach((panel) => {
      const match = panel.dataset.v2Panel === nextTab;
      panel.hidden = !match;
      if (match) shownPanel = panel;
    });
    if (addonsNav) {
      addonsNav.hidden = !showAddons;
      if (showAddons) {
        addonsNav.querySelectorAll('[data-v2-addon-tab]').forEach((b) => {
          const on = b.dataset.v2AddonTab === activeAddon;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-selected', String(on));
        });
        if (!addonsNav.__lgSeg && typeof mountLiquidSegmented === 'function') {
          mountLiquidSegmented(addonsNav, {
            itemSelector: '[data-v2-addon-tab]',
            activeClass: 'is-active',
            onPick: (btn) => { if (btn?.dataset?.v2AddonTab) setV2AddonTab(btn.dataset.v2AddonTab); },
          });
        }
        addonsNav.__lgSeg?.sync?.({ immediate: true });
      }
    }
    if (factSec) factSec.hidden = !(showAddons && activeAddon === 'section-v2-factcheck');
    if (trpgSec) trpgSec.hidden = !(showAddons && activeAddon === 'section-v2-trpg');
    if (tabletopSec) tabletopSec.hidden = !(showAddons && activeAddon === 'section-v2-tabletop');
    if (qzoneSec) qzoneSec.hidden = !(showAddons && activeAddon === 'section-v2-qzone');
    if (idiomSec) idiomSec.hidden = !(showAddons && activeAddon === 'section-v2-idiom');
    if (showAddons && activeAddon === 'section-v2-qzone' && typeof loadQzoneStatus === 'function') void loadQzoneStatus({ fillForm: true });
    if (nextTab === 'features') {
      const hubBody = document.getElementById('v2HubBody');
      const hasExistingCards = Boolean(hubBody && hubBody.children && hubBody.children.length > 0);
      if (shouldAnim && hasExistingCards) {
        __v2FeatureHubDeferTimer = setTimeout(() => {
          __v2FeatureHubDeferTimer = 0;
          if (currentV2MainTab === 'features') renderV2FeatureHub({ animate: false });
        }, 165);
      } else {
        renderV2FeatureHub({ animate: false });
      }
      requestAnimationFrame(() => {
        document.getElementById('v2HubTabs')?.__lgSeg?.sync?.({ immediate: true });
      });
    }
  };

  if (shouldAnim) {
    window.transitionSubTabPanels({
      prevEls: prevPanels,
      nextEls: () => (showAddons ? [factSec, qzoneSec, trpgSec, tabletopSec, idiomSec].filter(Boolean) : [shownPanel].filter(Boolean)),
      dir: motion.dir,
      span: motion.span,
      hostCard: null,
      animate: true,
      applyVisibility: applyDom,
    });
  } else {
    applyDom();
  }
}

// mountLiquidSegmented 已拆至 public/views/liquid-segmented.js
(function initV2MainTabs() {
  const tabs = document.getElementById('v2MainTabs');
  if (!tabs) return;
  tabs.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-v2-main-tab]');
    if (btn) setV2MainTab(btn.dataset.v2MainTab);
  });
  const seg = mountLiquidSegmented(tabs, {
    itemSelector: '[data-v2-main-tab]',
    activeClass: 'is-active',
    onPick: (btn) => setV2MainTab(btn.dataset.v2MainTab),
  });
  setV2MainTab(currentV2MainTab || 'wake', { animate: false });
  // 页面从隐藏切到可见时由 ResizeObserver 校准；这里补一次首帧定位
  if (seg) requestAnimationFrame(() => seg.sync({ immediate: true }));
})();

(function mountPersonaLiquidTabs() {
  const tabs = document.getElementById('personaMainTabs');
  if (!tabs || tabs.__lgSeg) return;
  const seg = mountLiquidSegmented(tabs, {
    itemSelector: '[data-persona-tab]',
    activeClass: 'is-active',
    onPick: (btn) => {
      if (typeof setPersonaMainTab === 'function') setPersonaMainTab(btn.dataset.personaTab);
    },
  });
  if (seg) requestAnimationFrame(() => seg.sync({ immediate: true }));
})();

(function mountSlangLiquidTabs() {
  const tabs = document.getElementById('slangMainTabs');
  if (!tabs || tabs.__lgSeg) return;
  const seg = mountLiquidSegmented(tabs, {
    itemSelector: '[data-slang-tab]',
    activeClass: 'is-active',
    onPick: (btn) => {
      if (typeof setSlangTab === 'function') setSlangTab(btn.dataset.slangTab);
    },
  });
  if (seg) requestAnimationFrame(() => seg.sync({ immediate: true }));
})();

var pageSubTabState = pageSubTabState || {};
var PAGE_SUBTAB_GROUPS = {
  sessions: {
    navId: 'sessionsJumpNav',
    defaultTab: 'section-sessions',
    tabs: {
      'section-sessions': ['section-whitelist-hub', 'section-sessions'],
      'section-remote-task': ['section-remote-task'],
      'section-join-requests': ['section-join-requests'],
      'section-bot-permissions': ['section-bot-permissions'],
      'section-security': ['section-security'],
      'section-sessions-v2-tools': ['section-sessions-v2-tools'],
      'section-token': ['section-token'],
      'section-generic-channel': ['section-generic-channel'],
    },
  },
  bilibili: {
    navId: 'biliJumpNav',
    defaultTab: 'section-bili-config',
    tabs: {
      'section-bili-config': ['section-bili-auth', 'section-bili-config'],
      'section-bili-roam': ['section-bili-roam'],
      'section-bili-test-dm': ['section-bili-test-dm', 'section-bili-test-video'],
    },
  },
  douyin: {
    navId: 'douyinJumpNav',
    defaultTab: 'section-douyin-now',
    tabs: {
      'section-douyin-now': ['section-douyin-browser', 'section-douyin-now', 'section-douyin-config'],
      'section-douyin-social': ['section-douyin-social'],
      'section-douyin-report': ['section-douyin-report'],
    },
  },
  ncm: {
    navId: 'ncmJumpNav',
    defaultTab: 'section-ncm-stage',
    tabs: {
      'section-ncm-stage': ['section-ncm-stage', 'section-ncm-account', 'section-ncm-room'],
      'section-ncm-config': ['section-ncm-config'],
      'section-ncm-cards': ['section-ncm-cards'],
    },
  },
  memory: {
    navId: 'memoryJumpNav',
    defaultTab: 'section-sqlite-memory',
    tabs: {
      'section-sqlite-memory': ['section-sqlite-memory'],
      'section-shared-memory': ['section-shared-memory'],
      'section-semantic-aux': ['section-semantic-aux'],
    },
  },
  operations: {
    navId: 'opsJumpNav',
    defaultTab: 'section-doctor',
    tabs: {
      'section-doctor': ['section-doctor'],
      'section-test-send': ['section-test-send'],
      'section-maintenance': ['section-maintenance', 'section-media-limits'],
      'section-extensions': ['section-extensions'],
      'section-sidebar-customizer': ['section-sidebar-customizer'],
    },
  },
  access: {
    navId: 'accessJumpNav',
    defaultTab: 'section-remote-task',
    tabs: {
      'section-remote-task': ['section-remote-task'],
      'section-join-requests': ['section-join-requests'],
      'section-bot-permissions': ['section-bot-permissions'],
      'section-security': ['section-security'],
      'section-token': ['section-token'],
      'section-generic-channel': ['section-generic-channel'],
    },
  },
};

// 初次进入（含深链接）和子页切换走同一路径，只读取当前显示的设置。
function hydrateSessionsSettingsTab(activeTab = pageSubTabState.sessions) {
  if (activeTab === 'section-bot-permissions' && typeof loadBotPermissions === 'function') {
    void loadBotPermissions({ ifNeeded: true });
  } else if (activeTab === 'section-generic-channel' && typeof loadGenericChannelConfig === 'function') {
    void loadGenericChannelConfig({ ifNeeded: true });
  }
}

function applyPageSubTab(page, targetId, { animate = false } = {}) {
  if (page === 'onboarding') {
    if (targetId && typeof window.setOnboardingSubTab === 'function') {
      window.setOnboardingSubTab(targetId);
    } else if (typeof window.syncOnboardingSectionVisibility === 'function') {
      window.syncOnboardingSectionVisibility();
    }
    return;
  }
  const spec = PAGE_SUBTAB_GROUPS[page];
  if (!spec) return;
  const allIds = Array.from(new Set(Object.values(spec.tabs).flat()));
  const onPage = typeof currentConsolePage === 'string' && currentConsolePage === page;
  const nav = document.getElementById(spec.navId);
  if (!onPage) {
    if (nav) nav.hidden = true;
    for (const id of allIds) {
      const el = document.getElementById(id);
      if (el) el.hidden = true;
    }
    if (page === 'sessions') {
      const saveBar = document.getElementById('wlSaveBar');
      if (saveBar) saveBar.hidden = true;
    }
    return;
  }
  const prevTab = pageSubTabState[page] || spec.defaultTab;
  const activeTab = (targetId && Object.hasOwn(spec.tabs, targetId))
    ? targetId
    : (pageSubTabState[page] && Object.hasOwn(spec.tabs, pageSubTabState[page]) ? pageSubTabState[page] : spec.defaultTab);
  const tabKeys = Object.keys(spec.tabs);
  const motion = typeof window.resolveTabDirection === 'function'
    ? window.resolveTabDirection(tabKeys, prevTab, activeTab)
    : { dir: 1, span: 1, changed: prevTab !== activeTab };
  pageSubTabState[page] = activeTab;
  const visibleSet = new Set(spec.tabs[activeTab] || []);
  if (nav) {
    nav.hidden = false;
    nav.querySelectorAll('[data-jump-target]').forEach((b) => {
      const on = b.dataset.jumpTarget === activeTab;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', String(on));
    });
    nav.__lgSeg?.sync?.();
  }
  const prevShownEls = allIds
    .map((id) => document.getElementById(id))
    .filter((el) => el && !el.hidden && (!el.dataset?.page || el.dataset.page === page));
  const shownEls = [];
  const applyDom = () => {
    for (const id of allIds) {
      const el = document.getElementById(id);
      if (!el || (el.dataset?.page && el.dataset.page !== page)) continue;
      const show = visibleSet.has(id);
      el.hidden = !show;
      if (show) shownEls.push(el);
    }
    if (page === 'sessions') {
      const saveBar = document.getElementById('wlSaveBar');
      if (saveBar) saveBar.hidden = activeTab !== 'section-sessions';
      if (activeTab === 'section-sessions-v2-tools') {
        const det = document.querySelector('#section-sessions-v2-tools details');
        if (det) det.open = true;
      }
    }
  };
  if (animate && motion.changed && typeof window.transitionSubTabPanels === 'function') {
    window.transitionSubTabPanels({
      prevEls: prevShownEls,
      nextEls: () => shownEls,
      dir: motion.dir,
      span: motion.span,
      animate: true,
      applyVisibility: applyDom,
    });
  } else {
    applyDom();
  }
  if (typeof window.syncLiquidBottomDock === 'function') {
    window.syncLiquidBottomDock(typeof currentConsolePage === 'string' ? currentConsolePage : page);
  }
  if (page === 'sessions') hydrateSessionsSettingsTab(activeTab);
  if (page === 'memory') {
    if (activeTab === 'section-semantic-aux' && typeof loadSemanticAuxPanel === 'function') {
      void loadSemanticAuxPanel();
    } else if (activeTab === 'section-sqlite-memory') {
      requestAnimationFrame(() => {
        document.getElementById('memMainTabs')?.__lgSeg?.sync?.({ immediate: true });
        if (typeof memUiState !== 'undefined' && memUiState.topTab === 'starmap' && typeof loadMemStarmapTab === 'function') {
          const cv = document.getElementById('memStarmapCanvas');
          if (cv && typeof memStarmapState !== 'undefined' && !memStarmapState.nodes.length && !memStarmapState.reqSeq) {
            void loadMemStarmapTab();
          } else if (typeof window.ensureMemStarmapAnimLoop === 'function') {
            drawMemStarmapFrame();
            window.ensureMemStarmapAnimLoop();
          } else if (typeof drawMemStarmapFrame === 'function') {
            drawMemStarmapFrame();
          }
        }
      });
    }
  }
}

window.syncActivePageSubTabs = function (page) {
  if (typeof window.syncOnboardingSectionVisibility === 'function') {
    window.syncOnboardingSectionVisibility();
  }
  if (page && page !== 'onboarding') {
    applyPageSubTab(page, pageSubTabState[page] || '', { animate: false });
  }
};

window.revealSectionInSubTabs = function (page, sectionOrTargetId) {
  if (!page || !sectionOrTargetId) {
    window.syncActivePageSubTabs?.(page);
    return;
  }
  if (page === 'onboarding') {
    const validOb = new Set([
      'section-onboarding-status',
      'section-onboarding-step2',
      'section-onboarding-launcher',
      'section-onboarding-wechat-dual',
      'section-onboarding-checklist',
    ]);
    const obTab = validOb.has(sectionOrTargetId) ? sectionOrTargetId : 'section-onboarding-status';
    if (typeof window.setOnboardingSubTab === 'function') window.setOnboardingSubTab(obTab, { animate: false });
    return;
  }
  if (page === 'social-v2') {
    if (sectionOrTargetId === 'section-v2-factcheck' || sectionOrTargetId === 'section-v2-trpg' || sectionOrTargetId === 'section-v2-tabletop' || sectionOrTargetId === 'section-v2-qzone' || sectionOrTargetId === 'section-v2-idiom') {
      currentV2AddonTab = sectionOrTargetId;
      setV2MainTab('addons', { animate: false });
    }
    return;
  }
  const spec = PAGE_SUBTAB_GROUPS[page];
  if (!spec) return;
  let matchedTab = Object.hasOwn(spec.tabs, sectionOrTargetId) ? sectionOrTargetId : '';
  if (!matchedTab) {
    for (const [tabKey, ids] of Object.entries(spec.tabs)) {
      if (ids.includes(sectionOrTargetId)) {
        matchedTab = tabKey;
        break;
      }
    }
  }
  applyPageSubTab(page, matchedTab || spec.defaultTab, { animate: false });
};
window.applyPageSubTab = applyPageSubTab;
window.setV2MainTab = setV2MainTab;

var currentV2AddonTab = currentV2AddonTab || 'section-v2-factcheck';
function setV2AddonTab(targetId, { animate = true } = {}) {
  const valid = ['section-v2-factcheck', 'section-v2-qzone', 'section-v2-trpg', 'section-v2-tabletop', 'section-v2-idiom'];
  const next = valid.includes(targetId) ? targetId : 'section-v2-factcheck';
  currentV2AddonTab = next;
  const bar = document.getElementById('v2AddonsSubTabs');
  if (bar) {
    bar.querySelectorAll('[data-v2-addon-tab]').forEach((b) => {
      const on = b.dataset.v2AddonTab === next;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', String(on));
    });
    bar.__lgSeg?.sync?.({ immediate: !animate });
  }
  const onAddons = (typeof currentConsolePage === 'string' && currentConsolePage === 'social-v2') && currentV2MainTab === 'addons';
  for (const id of valid) {
    const el = document.getElementById(id);
    if (el) el.hidden = !(onAddons && id === next);
  }
  if (onAddons && next === 'section-v2-qzone' && typeof loadQzoneStatus === 'function') void loadQzoneStatus({ fillForm: true });
}
window.setV2AddonTab = setV2AddonTab;
document.getElementById('v2AddonsSubTabs')?.addEventListener('click', (ev) => {
  const btn = ev.target?.closest?.('[data-v2-addon-tab]');
  if (!btn) return;
  setV2AddonTab(btn.dataset.v2AddonTab);
});

(function mountPageJumpNavs() {
  document.querySelectorAll('.page-jump-nav').forEach((nav) => {
    if (!nav || nav.__lgSeg) return;
    const page = nav.dataset.page || '';
    const activateJump = (btn, { animate = true } = {}) => {
      const targetId = btn?.dataset?.jumpTarget || '';
      if (!targetId) return;
      if (page === 'onboarding') {
        if (typeof window.setOnboardingSubTab === 'function') window.setOnboardingSubTab(targetId);
        return;
      }
      applyPageSubTab(page, targetId, { animate });
    };
    nav.addEventListener('click', (ev) => {
      const btn = ev.target?.closest?.('[data-jump-target]');
      if (btn) activateJump(btn, { animate: true });
    });
    const seg = mountLiquidSegmented(nav, {
      itemSelector: '[data-jump-target]',
      activeClass: 'is-active',
      onPick: (btn) => activateJump(btn, { animate: true }),
    });
    if (seg) requestAnimationFrame(() => seg.sync({ immediate: true }));
  });
})();

(function mountMemoryLiquidTabs() {
  const tabs = document.getElementById('memMainTabs');
  if (!tabs || tabs.__lgSeg) return;
  const seg = mountLiquidSegmented(tabs, {
    itemSelector: ':scope > [data-mem-top], :scope > [data-mem-more]',
    activeClass: 'is-active',
    onPick: (btn) => {
      if (btn?.dataset?.memMore) {
        if (typeof window.toggleMemMoreMenu === 'function') window.toggleMemMoreMenu(true);
        return;
      }
      if (typeof setMemTopTab === 'function') setMemTopTab(btn.dataset.memTop);
    },
  });
  if (seg) requestAnimationFrame(() => seg.sync({ immediate: true }));
})();

window.mountLiquidSegmented = mountLiquidSegmented;

(function mountOnboardingModeTabs() {
  const tabs = document.getElementById('obModeTabs');
  if (!tabs || tabs.__lgSeg) return;
  const seg = mountLiquidSegmented(tabs, {
    itemSelector: '[data-ob-mode]',
    activeClass: 'is-active',
    onPick: (btn) => {
      if (typeof syncObModeVisibility === 'function') {
        syncObModeVisibility(btn.dataset.obMode, { animate: true });
      }
    },
  });
  if (seg) requestAnimationFrame(() => seg.sync({ immediate: true }));
})();

(function mountDeferredSecondaryLiquidTabs() {
  const liveGroup = document.getElementById('liveViewModeGroup');
  if (liveGroup && !liveGroup.__lgSeg) {
    const seg = mountLiquidSegmented(liveGroup, {
      itemSelector: '[data-live-mode]',
      activeClass: 'is-active',
      onPick: (btn) => {
        if (typeof window.setLiveViewMode === 'function') window.setLiveViewMode(btn.dataset.liveMode);
      },
    });
    if (seg) requestAnimationFrame(() => seg.sync({ immediate: true }));
  }
  const opTabs = document.getElementById('v2OpTabs');
  if (opTabs && !opTabs.__lgSeg) {
    const seg = mountLiquidSegmented(opTabs, {
      itemSelector: '[data-op-tab]',
      activeClass: 'is-active',
      onPick: (btn) => setOwnerProactiveSubTab(btn.dataset.opTab),
    });
    if (seg) requestAnimationFrame(() => seg.sync({ immediate: true }));
  }
  if (typeof window.ensureSessLiquidTabs === 'function') {
    window.ensureSessLiquidTabs();
  }
  document.querySelectorAll('#usageChartControls .lg-tag-seg').forEach((segBar) => {
    if (!segBar || segBar.__lgSeg) return;
    const seg = mountLiquidSegmented(segBar, {
      itemSelector: '.tag',
      activeClass: 'active',
      onPick: (btn) => {
        if (btn && !btn.classList.contains('active')) btn.click();
      },
    });
    if (seg) requestAnimationFrame(() => seg.sync({ immediate: true }));
  });
  const petSizeBar = document.getElementById('petFloatSizeGroup');
  if (petSizeBar && !petSizeBar.__lgSeg) {
    const seg = mountLiquidSegmented(petSizeBar, {
      itemSelector: '[data-pet-size]',
      activeClass: 'is-active',
      onPick: (btn) => {
        if (btn && !btn.classList.contains('is-active')) btn.click();
      },
    });
    if (seg) requestAnimationFrame(() => seg.sync({ immediate: true }));
  }
  const wpKindBar = document.getElementById('wpKindTabs');
  if (wpKindBar && !wpKindBar.__lgSeg) {
    const seg = mountLiquidSegmented(wpKindBar, {
      itemSelector: '[data-wp-kind]',
      activeClass: 'is-active',
      onPick: (btn) => {
        if (btn && !btn.classList.contains('is-active')) btn.click();
      },
    });
    if (seg) requestAnimationFrame(() => seg.sync({ immediate: true }));
  }
})();

document.getElementById('v2StickerSendProb')?.addEventListener('input', function () {
  const n = Number(this.value);
  const clamped = Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
  const slider = document.getElementById('v2StickerProbSlider');
  if (slider) slider.value = String(Math.round(clamped * 100));
  if (typeof syncWakeSliderLabels === 'function') syncWakeSliderLabels();
  if (typeof updateV2PromptOverheadCard === 'function') updateV2PromptOverheadCard();
});

// ── 一键回复速度档位（⚡ 极速秒回 / 💬 轻快自然 / 🐢 拟真慢打）──────────────────
const V2_REPLY_SPEED_PRESETS = {
  instant: {
    label: '⚡ 极速秒回',
    summary: '私聊合并 0.5s / 群聊 0.8s · 条间 0.35~0.75s · 0 长停顿 · 首条即返',
    wake: { messageMergeWaitMs: 800, privateMessageMergeWaitMs: 500 },
    send: {
      burstIntervalMinMs: 350,
      burstIntervalMaxMs: 750,
      longGapProbability: 0,
      gapBaseMs: 300,
      gapPerCharMs: 10,
      stickerGapMs: 200,
      fastReturnAfterFirst: true,
    },
  },
  snappy: {
    label: '💬 轻快自然',
    summary: '私聊合并 0.6s / 群聊 1.2s · 条间 0.4~0.9s · 0 长停顿 · 首条即返',
    wake: { messageMergeWaitMs: 1200, privateMessageMergeWaitMs: 600 },
    send: {
      burstIntervalMinMs: 400,
      burstIntervalMaxMs: 900,
      longGapProbability: 0,
      gapBaseMs: 380,
      gapPerCharMs: 12,
      stickerGapMs: 240,
      fastReturnAfterFirst: true,
    },
  },
  realistic: {
    label: '🐢 拟真慢打',
    summary: '合并 2.0s · 条间 1.0~2.8s · 15% 长停顿 · 全发完返回',
    wake: { messageMergeWaitMs: 2000, privateMessageMergeWaitMs: 1500 },
    send: {
      burstIntervalMinMs: 1000,
      burstIntervalMaxMs: 2800,
      longGapProbability: 0.15,
      gapBaseMs: 800,
      gapPerCharMs: 20,
      stickerGapMs: 800,
      fastReturnAfterFirst: false,
    },
  },
};

function ensureV2SpeedPillsSegmented() {
  const bar = document.getElementById('v2SpeedPills');
  if (!bar) return null;
  if (!bar.__lgSeg && typeof mountLiquidSegmented === 'function') {
    mountLiquidSegmented(bar, {
      itemSelector: '[data-v2-speed-preset]',
      activeClass: 'is-active',
      onPick: (btn) => {
        if (btn && !btn.classList.contains('is-active')) btn.click();
      },
    });
  }
  return bar;
}

function syncV2ReplySpeedPills(wakeCfg = {}, sendCfg = {}) {
  const longProb = Number(sendCfg.longGapProbability ?? 0);
  const maxGap = Number(sendCfg.burstIntervalMaxMs ?? 750);
  const mergeWait = Number(wakeCfg.messageMergeWaitMs ?? 2000);
  let activeKey = '';
  if (longProb <= 0.01 && maxGap <= 780 && mergeWait <= 900) activeKey = 'instant';
  else if (longProb <= 0.01 && maxGap <= 1000) activeKey = 'snappy';
  else if (longProb >= 0.1 || maxGap >= 2000) activeKey = 'realistic';
  document.querySelectorAll('[data-v2-speed-preset]').forEach((btn) => {
    const on = btn.dataset.v2SpeedPreset === activeKey;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-selected', String(on));
    btn.setAttribute('aria-pressed', String(on));
  });
  const noteEl = document.getElementById('v2ReplySpeedNote');
  if (noteEl && activeKey && V2_REPLY_SPEED_PRESETS[activeKey]) {
    noteEl.textContent = `当前生效：${V2_REPLY_SPEED_PRESETS[activeKey].summary}`;
  }
  const segBar = ensureV2SpeedPillsSegmented();
  if (segBar?.__lgSeg) {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => segBar.__lgSeg?.sync?.({ immediate: false }));
    } else {
      segBar.__lgSeg.sync({ immediate: false });
    }
  }
}

let v2SpeedPresetApplying = false;
ensureV2SpeedPillsSegmented();
document.getElementById('v2ReplySpeedBar')?.addEventListener('click', async (ev) => {
  const btn = ev.target?.closest?.('[data-v2-speed-preset]');
  if (!btn || v2SpeedPresetApplying) return;
  const speedKey = btn.dataset.v2SpeedPreset;
  const preset = V2_REPLY_SPEED_PRESETS[speedKey];
  if (!preset) return;
  v2SpeedPresetApplying = true;
  document.querySelectorAll('[data-v2-speed-preset]').forEach((el) => {
    const on = el === btn;
    el.classList.toggle('is-active', on);
    el.setAttribute('aria-selected', String(on));
    el.setAttribute('aria-pressed', String(on));
  });
  ensureV2SpeedPillsSegmented()?.__lgSeg?.sync?.();
  const noteEl = document.getElementById('v2ReplySpeedNote');
  if (noteEl) noteEl.textContent = `当前生效：${preset.summary}`;
  try {
    const r = await api('/api/socialV2/config', 'POST', {
      wake: preset.wake,
      send: preset.send,
    });
    if (!r?.ok) throw new Error(r?.error || '保存失败');
    await loadV2Config({ preserveFocused: true });
    showConsoleToast(`✅ 已切换至「${preset.label}」：${preset.summary}`);
  } catch (err) {
    await loadV2Config({ preserveFocused: true });
    showConsoleToast('❌ 切换速度档位失败：' + (err?.message ?? err));
  } finally {
    v2SpeedPresetApplying = false;
  }
});
