// ── 动态二维心情与每日生活日程 ──────────────────────────────────────────────
let compFormLoaded = false;

function renderCompanionState(data, { fillForm = false } = {}) {
  const mood = data?.mood || {};
  const cfg = data?.config || {};
  const sch = data?.schedule || {};

  const badge = document.getElementById('compMoodBadge');
  if (badge) {
    badge.textContent = `${mood.icon || '😌'} ${mood.label || '平静自然'}${mood.isLateNight ? ' · 🌙深夜时段' : ''}`;
    if (mood.color) badge.style.borderColor = mood.color;
  }
  const reasonEl = document.getElementById('compMoodReason');
  if (reasonEl) {
    const tonePart = mood.toneHint ? `语气倾向：${mood.toneHint}` : '';
    const srcPart = mood.lastReason ? `最近波动原因：${mood.lastReason}` : '';
    reasonEl.textContent = [tonePart, srcPart].filter(Boolean).join(' ｜ ') || '按日常节奏运转中';
  }

  const v = Number.isFinite(Number(mood.valence)) ? Number(mood.valence) : 12;
  const a = Number.isFinite(Number(mood.arousal)) ? Number(mood.arousal) : 48;
  const vVal = document.getElementById('compValenceVal');
  const vBar = document.getElementById('compValenceBar');
  const aVal = document.getElementById('compArousalVal');
  const aBar = document.getElementById('compArousalBar');
  if (vVal) vVal.textContent = v >= 0 ? `+${v}` : String(v);
  if (vBar) vBar.style.width = `${Math.min(100, Math.max(0, Math.round(((v + 100) / 200) * 100)))}%`;
  if (aVal) aVal.textContent = String(a);
  if (aBar) aBar.style.width = `${Math.min(100, Math.max(0, Math.round(a)))}%`;

  if (fillForm || !compFormLoaded) {
    compFormLoaded = true;
    const setChk = (id, flag) => { const el = document.getElementById(id); if (el) el.checked = Boolean(flag); };
    setChk('compMoodEnabled', cfg.moodEnabled !== false);
    setChk('compScheduleEnabled', cfg.scheduleEnabled !== false);
    setChk('compInjectPrompt', cfg.injectPrompt !== false);
    const pools = cfg.customSlotPools && typeof cfg.customSlotPools === 'object' ? cfg.customSlotPools : {};
    document.querySelectorAll('[data-comp-slot-pool]').forEach((inp) => {
      const k = inp.dataset.compSlotPool;
      if (k && document.activeElement !== inp) inp.value = Array.isArray(pools[k]) ? pools[k].join(' ｜ ') : '';
    });
  }

  const dateEl = document.getElementById('compScheduleDate');
  if (dateEl) dateEl.textContent = sch.dateStr || '--';
  const realEl = document.getElementById('compRealActNote');
  if (realEl) {
    realEl.textContent = sch.realActivityActive && sch.realActivity?.activity
      ? `🔥 实时动态覆盖中：${sch.realActivity.activity}`
      : '';
  }

  const listEl = document.getElementById('compScheduleList');
  if (listEl) {
    const slots = Array.isArray(sch.slots) ? sch.slots : [];
    const curIdx = Number.isInteger(sch.currentSlotIndex) ? sch.currentSlotIndex : -1;
    listEl.innerHTML = slots.length
      ? slots.map((s, idx) => {
        const isCur = idx === curIdx;
        const border = isCur ? '1.5px solid rgba(16,185,129,0.72)' : '1px solid rgba(148,163,184,0.18)';
        const bg = isCur ? 'rgba(16,185,129,0.10)' : 'rgba(148,163,184,0.06)';
        return (
          `<div style="padding:8px 10px;border-radius:10px;border:${border};background:${bg}">` +
          `<div style="font-size:12px;font-weight:600">${isCur ? '🟢 此刻 · ' : ''}${esc(s.label)} <span class="meta">(${esc(s.rangeText)})</span></div>` +
          `<div class="meta" style="margin-top:4px">${esc(s.activity)}</div>` +
          `</div>`
        );
      }).join('')
      : '<span class="meta">暂无今日日程</span>';
  }

  const previewEl = document.getElementById('compPromptPreview');
  if (previewEl) {
    previewEl.textContent = data?.promptPreview
      ? `唤醒实际注入预览：${data.promptPreview}`
      : '当前已关闭唤醒注入，不会向对话追加心情与日常行。';
  }
}

async function refreshCompanionState({ fillForm = false } = {}) {
  if (typeof loadAgySchedule === 'function') void loadAgySchedule({ fillForm });
  try {
    const r = await api('/api/companion/status');
    if (r?.ok) renderCompanionState(r, { fillForm });
  } catch {}
}

document.querySelectorAll('[data-comp-preset]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const preset = btn.dataset.compPreset || 'calm';
    btn.disabled = true;
    try {
      const r = await api('/api/companion/mood', 'POST', { preset });
      if (r?.ok) {
        renderCompanionState(r, { fillForm: false });
        showConsoleToast(`已调整心情为「${r.mood?.label || preset}」`);
      }
    } finally {
      btn.disabled = false;
    }
  });
});

document.getElementById('compSaveCfgBtn')?.addEventListener('click', async function () {
  const msgEl = document.getElementById('compCfgMsg');
  this.disabled = true;
  if (msgEl) { msgEl.textContent = '保存中…'; msgEl.className = 'meta'; }
  try {
    const customSlotPools = {};
    document.querySelectorAll('[data-comp-slot-pool]').forEach((inp) => {
      const k = inp.dataset.compSlotPool;
      const items = String(inp.value || '').split(/[|\n｜;；]+/).map((s) => s.trim()).filter(Boolean);
      if (k && items.length) customSlotPools[k] = items;
    });
    const payload = {
      moodEnabled: Boolean(document.getElementById('compMoodEnabled')?.checked),
      scheduleEnabled: Boolean(document.getElementById('compScheduleEnabled')?.checked),
      injectPrompt: Boolean(document.getElementById('compInjectPrompt')?.checked),
      customSlotPools,
    };
    const r = await api('/api/companion/config', 'POST', { config: payload });
    if (r?.ok) {
      renderCompanionState(r, { fillForm: true });
      if (msgEl) { msgEl.textContent = '✅ 已保存并立即生效'; msgEl.className = 'meta ok'; }
      showConsoleToast('✅ 已保存心情与生活轨迹配置');
    } else if (msgEl) {
      msgEl.textContent = '❌ ' + (r?.error || '保存失败');
      msgEl.className = 'meta err';
    }
  } finally {
    this.disabled = false;
  }
});

document.getElementById('compRegenScheduleBtn')?.addEventListener('click', async function () {
  this.disabled = true;
  try {
    const r = await api('/api/companion/schedule/regenerate', 'POST', {});
    if (r?.ok) {
      renderCompanionState(r, { fillForm: false });
      showConsoleToast('📅 已重新生成今日生活日程');
    }
  } finally {
    this.disabled = false;
  }
});

// ── AGY 每日日程（全天时间线 · 联动 AGY 生图工作室穿搭/场景） ─────────────────
let agySchActiveDay = 'today';
let agySchLastStatus = null;
let agySchCfgLoaded = false;

function renderAgyDayTypesEditor(dayTypes = []) {
  const wrap = document.getElementById('agySchDayTypesList');
  if (!wrap) return;
  const list = Array.isArray(dayTypes) ? dayTypes : [];
  if (!list.length) {
    wrap.innerHTML = '<span class="meta">加载日程模板中…</span>';
    return;
  }
  const escH = typeof esc === 'function' ? esc : (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  wrap.innerHTML = list.map((dt) => {
    const ap = dt.appliesTo === 'weekday' || dt.appliesTo === 'weekend' ? dt.appliesTo : 'all';
    const wt = Number.isFinite(Number(dt.weight)) ? Number(dt.weight) : 1;
    return `<div data-agy-dt-id="${escH(dt.id)}" class="row" style="gap:6px;flex-wrap:wrap;align-items:center;padding:6px 8px;border:1px solid var(--border-subtle);border-radius:8px;background:var(--surface)">
      <label class="chk" style="min-width:52px"><input type="checkbox" data-agy-dt-field="enabled"${dt.enabled !== false ? ' checked' : ''}><span>启用</span></label>
      <input type="text" data-agy-dt-field="name" value="${escH(dt.name || dt.id)}" placeholder="模板名称" style="width:116px" aria-label="日程模板名称">
      <select data-agy-dt-field="appliesTo" style="width:86px" aria-label="适用日期"><option value="all"${ap === 'all' ? ' selected' : ''}>全周</option><option value="weekday"${ap === 'weekday' ? ' selected' : ''}>工作日</option><option value="weekend"${ap === 'weekend' ? ' selected' : ''}>周末</option></select>
      <label class="meta" style="display:inline-flex;align-items:center;gap:4px">权重<input type="number" min="0" max="20" step="1" data-agy-dt-field="weight" value="${wt}" style="width:52px"></label>
      <input type="text" data-agy-dt-field="outline" value="${escH(dt.outline || '')}" placeholder="全天大纲（贴合角色卡生活节奏与身份）" style="flex:1;min-width:220px" aria-label="日程大纲">
    </div>`;
  }).join('');
}

function collectAgyDayTypesFromEditor() {
  const wrap = document.getElementById('agySchDayTypesList');
  if (!wrap) return [];
  return Array.from(wrap.querySelectorAll('[data-agy-dt-id]')).map((row) => ({
    id: (row.getAttribute('data-agy-dt-id') || '').trim(),
    enabled: row.querySelector('[data-agy-dt-field="enabled"]')?.checked !== false,
    name: (row.querySelector('[data-agy-dt-field="name"]')?.value || '').trim(),
    appliesTo: row.querySelector('[data-agy-dt-field="appliesTo"]')?.value || 'all',
    weight: Math.max(0, Math.min(20, Number(row.querySelector('[data-agy-dt-field="weight"]')?.value ?? 1) || 0)),
    outline: (row.querySelector('[data-agy-dt-field="outline"]')?.value || '').trim(),
  })).filter((d) => d.id);
}

function renderAgySchedule(data, { fillForm = false } = {}) {
  if (data) agySchLastStatus = data;
  const st = agySchLastStatus;
  if (!st) return;

  const cfg = st.config || {};
  if (fillForm || !agySchCfgLoaded) {
    agySchCfgLoaded = true;
    const enEl = document.getElementById('agySchEnabled');
    if (enEl) enEl.checked = cfg.enabled !== false;
    const linkEl = document.getElementById('agySchLinkStudio');
    if (linkEl) linkEl.checked = cfg.linkImageStudio !== false;
    const hourEl = document.getElementById('agySchGenHour');
    if (hourEl) hourEl.value = String(cfg.generateHour ?? 22);
    const bgEl = document.getElementById('agySchFixedBg');
    if (bgEl && document.activeElement !== bgEl) bgEl.value = cfg.fixedBackground || '';
    renderAgyDayTypesEditor(Array.isArray(cfg.dayTypes) ? cfg.dayTypes : []);
  }

  document.getElementById('agySchTodayBtn')?.classList.toggle('primary', agySchActiveDay === 'today');
  document.getElementById('agySchTomorrowBtn')?.classList.toggle('primary', agySchActiveDay === 'tomorrow');

  const dayObj = agySchActiveDay === 'tomorrow' ? st.tomorrow : st.today;
  const badgeEl = document.getElementById('agySchDayTypeBadge');
  if (badgeEl) {
    if (dayObj) {
      badgeEl.textContent = `${dayObj.date} ${dayObj.weekday || ''} · ${dayObj.dayTypeName || '日常'} (${dayObj.source === 'llm' ? 'AI生成' : '本地生成'})`;
    } else {
      badgeEl.textContent = agySchActiveDay === 'tomorrow' ? '明日日程尚未生成（可点击重新生成）' : '暂无日程';
    }
  }

  const timelineEl = document.getElementById('agySchTimeline');
  if (!timelineEl) return;
  const slots = Array.isArray(dayObj?.slots) ? dayObj.slots : [];
  if (!slots.length) {
    timelineEl.innerHTML = `<div class="meta" style="grid-column:1/-1;padding:8px 0">${agySchActiveDay === 'tomorrow' ? '明天日程尚未自动生成（每晚定时生成，或直接点上方「✨ 重新生成当前页日程」）。' : '暂无今天日程记录。'}</div>`;
    return;
  }

  const curStart = agySchActiveDay === 'today' ? st.currentSlot?.start : '';
  const escHtml = typeof esc === 'function' ? esc : (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  timelineEl.innerHTML = slots.map((s) => {
    const isNow = Boolean(curStart && s.start === curStart);
    const outfitLine = [s.outfit, s.outfitNote].filter(Boolean).join(' · ');
    return `<div style="padding:10px;border-radius:10px;border:1px solid ${isNow ? 'var(--accent, #60a5fa)' : 'var(--border-subtle)'};background:var(--surface)">
      <div class="row" style="justify-content:space-between;align-items:center;gap:6px">
        <strong style="font-size:12px">${escHtml(s.start)} ~ ${escHtml(s.end)}</strong>
        <div class="row" style="gap:4px">
          ${isNow ? '<span class="pill g" style="font-size:11px">此刻</span>' : ''}
          ${s.adjusted ? '<span class="pill b" style="font-size:11px">已微调</span>' : ''}
          ${s.mood ? `<span class="pill" style="font-size:11px">${escHtml(s.mood)}</span>` : ''}
        </div>
      </div>
      <div style="font-size:12.5px;margin-top:6px;font-weight:500">${escHtml(s.activity)}</div>
      ${s.scene ? `<div class="meta" style="font-size:11px;margin-top:4px">📍 场景：${escHtml(s.scene)}</div>` : ''}
      ${outfitLine ? `<div class="meta" style="font-size:11px">👗 穿搭：${escHtml(outfitLine)}</div>` : ''}
      ${s.props ? `<div class="meta" style="font-size:11px">🎒 手边：${escHtml(s.props)}</div>` : ''}
      ${s.withWhom ? `<div class="meta" style="font-size:11px">👥 同伴：${escHtml(s.withWhom)}</div>` : ''}
    </div>`;
  }).join('');
}

async function loadAgySchedule({ fillForm = false } = {}) {
  if (!document.getElementById('agySchTimeline')) return;
  try {
    const r = await api('/api/agy-schedule/status');
    if (r?.ok) renderAgySchedule(r, { fillForm });
  } catch {}
}

document.getElementById('agySchTodayBtn')?.addEventListener('click', () => {
  agySchActiveDay = 'today';
  renderAgySchedule(null);
});
document.getElementById('agySchTomorrowBtn')?.addEventListener('click', () => {
  agySchActiveDay = 'tomorrow';
  renderAgySchedule(null);
});
document.getElementById('agySchSaveCfgBtn')?.addEventListener('click', async function () {
  const msgEl = document.getElementById('agySchMsg');
  this.disabled = true;
  if (msgEl) { msgEl.textContent = '保存中…'; msgEl.className = 'meta'; }
  try {
    const dayTypes = collectAgyDayTypesFromEditor();
    const payload = {
      enabled: document.getElementById('agySchEnabled')?.checked !== false,
      linkImageStudio: document.getElementById('agySchLinkStudio')?.checked !== false,
      generateHour: Number(document.getElementById('agySchGenHour')?.value ?? 22),
      fixedBackground: document.getElementById('agySchFixedBg')?.value?.trim() || '',
      ...(dayTypes.length > 0 ? { dayTypes } : {}),
    };
    const r = await api('/api/agy-schedule/config', 'POST', { config: payload });
    if (r?.ok) {
      if (msgEl) { msgEl.textContent = '✅ 已保存'; msgEl.className = 'meta ok'; }
      showConsoleToast('✅ AGY 每日日程配置已保存');
      await loadAgySchedule({ fillForm: true });
    } else if (msgEl) {
      msgEl.textContent = '❌ ' + (r?.error || '保存失败');
      msgEl.className = 'meta err';
    }
  } finally {
    this.disabled = false;
  }
});
document.getElementById('agySchResetDayTypesBtn')?.addEventListener('click', async function () {
  this.disabled = true;
  try {
    const r = await api('/api/agy-schedule/config', 'POST', { config: { dayTypes: [] } });
    if (r?.ok) {
      showConsoleToast('✅ 已恢复默认 6 套日程模板');
      await loadAgySchedule({ fillForm: true });
    }
  } finally {
    this.disabled = false;
  }
});
document.getElementById('agySchRegenBtn')?.addEventListener('click', async function () {
  const msgEl = document.getElementById('agySchMsg');
  this.disabled = true;
  if (msgEl) { msgEl.textContent = '生成中…'; msgEl.className = 'meta'; }
  try {
    const reqText = document.getElementById('agySchSpecialReq')?.value?.trim() || '';
    const r = await api('/api/agy-schedule/generate', 'POST', {
      day: agySchActiveDay,
      specialRequest: reqText,
    });
    if (r?.ok) {
      if (msgEl) { msgEl.textContent = `✅ 已生成 ${r.date} 日程`; msgEl.className = 'meta ok'; }
      showConsoleToast(`🗓️ 已生成 ${r.date} 日程`);
      await loadAgySchedule();
    } else if (msgEl) {
      msgEl.textContent = '❌ ' + (r?.error || '生成失败');
      msgEl.className = 'meta err';
    }
  } finally {
    this.disabled = false;
  }
});

// ── 按群说话风格学习与审核流 ──────────────────────────────────────────────────
const gsUiState = { status: '', scope: '', cfgLoaded: false };

function renderGroupStyles(data) {
  const cfg = data?.config || {};
  const stats = data?.stats || {};
  const items = Array.isArray(data?.items) ? data.items : [];
  const groups = Array.isArray(data?.groups) ? data.groups : [];

  const pendingBadge = document.getElementById('gsPendingBadge');
  if (pendingBadge) {
    const pCnt = Number(stats.pending) || 0;
    const aCnt = Number(stats.approved) || 0;
    pendingBadge.textContent = `待审 ${pCnt} · 已启用 ${aCnt}`;
    pendingBadge.className = pCnt > 0 ? 'pill y' : 'pill g';
  }
  if (!gsUiState.cfgLoaded) {
    gsUiState.cfgLoaded = true;
    const chk = document.getElementById('gsEnabled');
    if (chk) chk.checked = cfg.enabled !== false;
  }

  const sel = document.getElementById('gsGroupSelect');
  if (sel && groups.length) {
    const prev = sel.value;
    const opts = ['<option value="">全部白名单群</option>'];
    for (const g of groups) {
      opts.push(`<option value="${esc(g.key)}">${esc(g.label || g.key)}</option>`);
    }
    sel.innerHTML = opts.join('');
    if (prev && [...sel.options].some((o) => o.value === prev)) {
      sel.value = prev;
    } else if (!gsUiState.scope && groups[0]?.key) {
      sel.value = groups[0].key;
      gsUiState.scope = groups[0].key;
    }
  }

  const box = document.getElementById('gsList');
  if (!box) return;
  if (!items.length) {
    box.innerHTML = '<span class="meta">当前筛选条件下暂无群聊画风条目；可选中一个群点击「✨ 从本群近期聊天学习画风」或手动添加。</span>';
    return;
  }
  withPreservedScroll(box, () => {
    box.innerHTML = items.map((it) => {
      const statusPill = it.status === 'approved'
        ? '<span class="pill g">已批准</span>'
        : (it.status === 'rejected' ? '<span class="pill r">已拒绝</span>' : '<span class="pill y">待审核</span>');
      const btns = [];
      if (it.status !== 'approved') btns.push(`<button type="button" class="small primary" data-gs-act="approve" data-gs-id="${esc(it.id)}">批准</button>`);
      if (it.status !== 'rejected') btns.push(`<button type="button" class="small" data-gs-act="reject" data-gs-id="${esc(it.id)}">拒绝</button>`);
      if (it.status !== 'pending') btns.push(`<button type="button" class="small" data-gs-act="pending" data-gs-id="${esc(it.id)}">撤回待审</button>`);
      btns.push(`<button type="button" class="small is-subtle-danger" data-gs-act="delete" data-gs-id="${esc(it.id)}">删除</button>`);
      return (
        `<div class="lg-inset-box" style="padding:10px 12px;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:center">` +
        `<div style="flex:1;min-width:min(220px,100%)">` +
        `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">${statusPill}<code>${esc(it.scope)}</code><strong>${esc(it.situation)}</strong> → <span>${esc(it.expression)}</span></div>` +
        (it.sample ? `<div class="meta" style="margin-top:4px">群友原话参考：${esc(it.sample)}</div>` : '') +
        `</div>` +
        `<div style="display:flex;gap:6px;flex-wrap:wrap">${btns.join('')}</div>` +
        `</div>`
      );
    }).join('');
  });

  box.querySelectorAll('[data-gs-act]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.gsId || '';
      const action = btn.dataset.gsAct || '';
      btn.disabled = true;
      try {
        const r = await api('/api/group-styles/review', 'POST', { id, action });
        if (r?.ok) {
          showConsoleToast(action === 'approve' ? '✅ 已批准并生效于对应群聊' : '已更新审核状态');
          await refreshGroupStyles();
        }
      } finally {
        btn.disabled = false;
      }
    });
  });
}

let gsListReqSeq = 0;

async function refreshGroupStyles() {
  const seq = ++gsListReqSeq;
  const reqScope = gsUiState.scope;
  const reqStatus = gsUiState.status;
  try {
    const q = new URLSearchParams();
    if (reqScope) q.set('scope', reqScope);
    if (reqStatus) q.set('status', reqStatus);
    const r = await api(`/api/group-styles?${q.toString()}`);
    if (seq !== gsListReqSeq || reqScope !== gsUiState.scope || reqStatus !== gsUiState.status) return;
    if (r?.ok) renderGroupStyles(r);
  } catch {}
}

document.getElementById('gsGroupSelect')?.addEventListener('change', (ev) => {
  gsUiState.scope = ev.target.value || '';
  void refreshGroupStyles();
});
document.querySelectorAll('[data-gs-status]').forEach((btn) => {
  btn.addEventListener('click', () => {
    gsUiState.status = btn.dataset.gsStatus || '';
    document.querySelectorAll('[data-gs-status]').forEach((b) => b.classList.toggle('is-active', b === btn));
    void refreshGroupStyles();
  });
});
document.getElementById('gsRefreshBtn')?.addEventListener('click', () => void refreshGroupStyles());
document.getElementById('gsSaveCfgBtn')?.addEventListener('click', async function () {
  this.disabled = true;
  try {
    const enabled = Boolean(document.getElementById('gsEnabled')?.checked);
    const r = await api('/api/group-styles/config', 'POST', { enabled });
    if (r?.ok) {
      showConsoleToast(enabled ? '✅ 已启用按群画风注入' : '已暂停按群画风注入');
      await refreshGroupStyles();
    }
  } finally {
    this.disabled = false;
  }
});
document.getElementById('gsLearnBtn')?.addEventListener('click', async function () {
  const scope = document.getElementById('gsGroupSelect')?.value || '';
  const msg = document.getElementById('gsLearnMsg');
  if (!scope) {
    showConsoleToast('请先在下拉框选择一个具体 QQ 群');
    return;
  }
  this.disabled = true;
  if (msg) { msg.textContent = '⏳ 正在分析本群近期聊天…'; msg.className = 'meta'; }
  try {
    const r = await api('/api/group-styles/learn', 'POST', { scope });
    if (r?.ok) {
      const cnt = Array.isArray(r.added) ? r.added.length : 0;
      if (msg) { msg.textContent = `✅ 从 ${r.sampledCount || 0} 条聊天提炼了 ${cnt} 条待审画风`; msg.className = 'meta ok'; }
      showConsoleToast(`✨ 提炼 ${cnt} 条待审群画风`);
      await refreshGroupStyles();
    } else {
      if (msg) { msg.textContent = '❌ ' + (r?.error || '提取失败'); msg.className = 'meta err'; }
      showConsoleToast('❌ ' + (r?.error || '提取失败'));
    }
  } finally {
    this.disabled = false;
  }
});

async function submitManualGroupStyle(autoApprove) {
  const scope = document.getElementById('gsGroupSelect')?.value || '';
  const sitEl = document.getElementById('gsAddSit');
  const expEl = document.getElementById('gsAddExp');
  const situation = sitEl?.value?.trim() || '';
  const expression = expEl?.value?.trim() || '';
  if (!scope) { showConsoleToast('请先选择一个具体 QQ 群'); return; }
  if (!situation || !expression) { showConsoleToast('请填写情境和表达风格'); return; }
  const r = await api('/api/group-styles/add', 'POST', { scope, situation, expression, autoApprove });
  if (r?.ok) {
    if (sitEl) sitEl.value = '';
    if (expEl) expEl.value = '';
    showConsoleToast(autoApprove ? '⚡ 已添加并批准启用' : '➕ 已加入待审列表');
    await refreshGroupStyles();
  } else {
    showConsoleToast('❌ ' + (r?.error || '添加失败'));
  }
}
document.getElementById('gsAddBtn')?.addEventListener('click', () => void submitManualGroupStyle(false));
document.getElementById('gsAddApprovedBtn')?.addEventListener('click', () => void submitManualGroupStyle(true));

// ── 「人设与声线」顶部液态分段导航切换与记忆 ────────────────────────────────
const PERSONA_TAB_KEY = 'hakimi_persona_tab';
let currentPersonaTab = 'role';
try {
  const savedTab = localStorage.getItem(PERSONA_TAB_KEY);
  if (['role', 'studio', 'voice', 'mood', 'style', 'stickers', 'pet'].includes(savedTab)) currentPersonaTab = savedTab;
} catch {}

var __personaLazyTimer = 0;
var __personaTabFetchAt = { studio: 0, mood: 0, stickers: 0, pet: 0 };

function buildPetEmbedOrPopupUrl(mode = 'embed') {
  if (window.__CAT_MCP_APP__ || !/^https?:$/i.test(window.location.protocol || '')) {
    return '';
  }
  try {
    const u = new URL('/pet', window.location.origin);
    const sidecarBoot = window.__CAT_SIDECAR__ || null;
    const qs = new URLSearchParams(window.location.search);
    const consoleTok = (sidecarBoot && sidecarBoot.consoleToken)
      || (typeof safeStorageGet === 'function' ? (safeStorageGet('consoleToken') || safeStorageGet('qq_bridge_console_token')) : '')
      || (!sidecarBoot?.embedded ? qs.get('token') : '')
      || '';
    const sidecarTok = (sidecarBoot && sidecarBoot.sidecarToken)
      || qs.get('sidecarToken')
      || (sidecarBoot?.embedded ? qs.get('token') : '')
      || '';
    if (consoleTok) u.searchParams.set('token', consoleTok);
    if (sidecarTok) u.searchParams.set('sidecarToken', sidecarTok);
    u.searchParams.set('mode', mode);
    return u.toString();
  } catch {
    return '';
  }
}

let petFloatPollTimer = null;
const petCrossPetDataUrlCache = new Map();

async function loadMcpCrossPetPose(poseName = 'idle') {
  const img = document.getElementById('petMcpCrossPetImg');
  if (!img) return;
  const file = `${poseName}.webp`;
  img.dataset.pose = poseName;
  if (petCrossPetDataUrlCache.has(file)) {
    img.hidden = false;
    img.src = petCrossPetDataUrlCache.get(file);
    return;
  }
  try {
    const loader = typeof window.__catFetchChunkedImageDataUrl === 'function'
      ? window.__catFetchChunkedImageDataUrl
      : (u) => api(u);
    const r = await loader(`/api/pet/crosspet-art?name=${encodeURIComponent(file)}&format=json`);
    if (r?.ok && r.dataUrl) {
      petCrossPetDataUrlCache.set(file, r.dataUrl);
      if (img.dataset.pose === poseName) {
        img.hidden = false;
        img.src = r.dataUrl;
      }
    } else if (r?.notInstalled) {
      img.hidden = true;
    }
  } catch {}
}

function setPetElTextKeepSvg(el, text) {
  if (!el) return;
  const svg = el.querySelector('svg.lg-sf-ico');
  if (svg) {
    const clone = svg.cloneNode(true);
    el.textContent = '';
    el.append(clone, document.createTextNode(text));
  } else {
    el.textContent = text;
  }
}

function isEmbeddedConsoleFrame() {
  try {
    if (typeof window === 'undefined') return false;
    if (window.__CAT_SIDECAR__ || window.__CAT_MCP_APP__) return true;
    if (window.top && window.self !== window.top) return true;
    if (typeof navigator !== 'undefined' && /Electron/i.test(navigator.userAgent || '')) return true;
    return false;
  } catch {
    return true;
  }
}

function syncPetOverlayCompositorGuard() {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  if (!root?.dataset) return;
  // 凡运行于 Antigravity 客户端内嵌环境（cat_studio Electron <webview>、MCP App <iframe> 或客户端主窗口），
  // 无论内置桌宠或外部独立 hagemi-pet 插件是否开启，统一保持合成防线常驻，仅在外部系统浏览器全屏打开时放开原生 backdrop-filter
  root.dataset.petOverlay = isEmbeddedConsoleFrame() ? '1' : '0';
}

function renderPetFloatStatus(fl) {
  if (!fl?.ok) return;
  const masterChkEl = document.getElementById('petMasterEnableCheckbox');
  syncPetOverlayCompositorGuard(masterChkEl ? masterChkEl.checked : true, fl);
  const pill = document.getElementById('petFloatRuntimePill');
  const head = document.getElementById('petFloatHeadline');
  const desc = document.getElementById('petFloatDesc');
  const primaryBtn = document.getElementById('petFloatPrimaryBtn');
  const mirrorBtn = document.getElementById('petFloatMirrorSetupBtn');
  const pauseBtn = document.getElementById('petFloatPauseBtn');
  const scBadge = document.getElementById('petShortcutBadge');

  const artPill = document.getElementById('petArtPackPill');
  const artDesc = document.getElementById('petArtPackDesc');
  const artInstallBtn = document.getElementById('petArtInstallBtn');
  const artMirrorBtn = document.getElementById('petArtMirrorBtn');
  const artUninstallBtn = document.getElementById('petArtUninstallBtn');
  const art = fl.artPack || {};
  const artInstalled = Boolean(fl.artInstalled || art.installed);

  if (artPill) {
    if (fl.artInstalling) {
      artPill.textContent = '正在下载立绘包…';
      artPill.className = 'pill y';
    } else if (artInstalled) {
      const mb = art.bytesOnDisk ? `${(art.bytesOnDisk / 1024 / 1024).toFixed(1)}MB` : '6.4MB';
      artPill.textContent = art.source === 'shared-local'
        ? `已就绪（复用本机缓存 · ${art.installedWebpCount || 238} 张）`
        : `已安装 (${art.installedWebpCount || 238} 张 · ${mb})`;
      artPill.className = 'pill g';
    } else {
      artPill.textContent = '未下载（当前内置轻量矢量兜底）';
      artPill.className = 'pill';
    }
  }
  if (artDesc) {
    artDesc.textContent = artInstalled
      ? 'CrossPet 分层立绘包已保存在本地独立数据目录，后续插件在线热更新无需重复下载。'
      : '主更新包仅含轻量代码（确保日常在线升级秒级完成）；首次使用桌宠可在此单独下载 CrossPet 分层立绘包（约 6.4MB，SHA-256 校验，随时可卸载）。';
  }
  if (artInstallBtn) artInstallBtn.hidden = artInstalled || Boolean(fl.artInstalling);
  if (artMirrorBtn) artMirrorBtn.hidden = artInstalled || Boolean(fl.artInstalling);
  if (artUninstallBtn) artUninstallBtn.hidden = !art.canUninstall || Boolean(fl.artInstalling);

  if (scBadge && fl.shortcutHint) scBadge.textContent = fl.shortcutHint;
  const desk = fl.sidecar?.desktop || {};
  const installed = Boolean(fl.electronInstalled || desk.installed);
  const installing = Boolean(desk.installing);
  const floating = Boolean(desk.running && fl.sidecar?.where === 'desktop') || Boolean(desk.running);
  const curSize = fl.sidecar?.settings?.size || 'm';

  document.querySelectorAll('#petFloatSizeGroup [data-pet-size]').forEach((b) => {
    const on = b.dataset.petSize === curSize;
    b.classList.toggle('primary', on);
    b.classList.toggle('is-active', on);
  });
  document.getElementById('petFloatSizeGroup')?.__lgSeg?.sync?.({ immediate: true });

  if (installing) {
    const prog = desk.progress || {};
    const pct = prog.total > 0 ? Math.min(99, Math.round((prog.received / prog.total) * 100)) : 0;
    const phaseMap = { download: `正在下载悬浮运行时 ${pct}%`, verify: '正在校验 SHA-256…', unpack: '正在解压安装…' };
    const label = phaseMap[prog.phase] || '正在安装悬浮运行时…';
    if (pill) { setPetElTextKeepSvg(pill, label); pill.className = 'pill y'; }
    if (head) setPetElTextKeepSvg(head, label);
    if (primaryBtn) { primaryBtn.disabled = true; setPetElTextKeepSvg(primaryBtn, label); }
    if (mirrorBtn) mirrorBtn.hidden = true;
    if (pauseBtn) pauseBtn.hidden = true;
    if (!petFloatPollTimer) {
      let __catPetFloatPollBusy = false;
      petFloatPollTimer = setInterval(() => {
        if (currentPersonaTab !== 'pet' || (typeof currentConsolePage !== 'undefined' && currentConsolePage !== 'persona')) { clearInterval(petFloatPollTimer); petFloatPollTimer = null; return; }
        if (document.hidden || __catPetFloatPollBusy) return;
        __catPetFloatPollBusy = true;
        void api('/api/pet/float-status').then((res) => {
          renderPetFloatStatus(res);
          if (!res?.sidecar?.desktop?.installing && petFloatPollTimer) {
            clearInterval(petFloatPollTimer);
            petFloatPollTimer = null;
          }
        }).catch(() => {}).finally(() => { __catPetFloatPollBusy = false; });
      }, 1500);
    }
    return;
  }

  if (primaryBtn) primaryBtn.disabled = false;
  if (floating) {
    if (pill) { setPetElTextKeepSvg(pill, '已飘在桌面上'); pill.className = 'pill g'; }
    if (head) setPetElTextKeepSvg(head, `哈基米正在桌面上飘着陪你（按 ${fl.shortcutHint || 'Ctrl+Alt+H'} 一键隐藏/唤出）`);
    if (desc) desc.textContent = '鼠标穿过空白区域直达下层窗口；拖她会飘、甩她会反弹、塞到屏幕边缘会探头；右键她或点右侧按钮即可和她聊天或打开设置分页。';
    if (primaryBtn) setPetElTextKeepSvg(primaryBtn, '重新唤到最前');
    if (mirrorBtn) mirrorBtn.hidden = true;
    if (pauseBtn) pauseBtn.hidden = false;
  } else if (installed) {
    if (pill) {
      setPetElTextKeepSvg(pill, artInstalled ? '悬浮就绪（侧栏待命）' : '待下载立绘包 (~6.4MB)');
      pill.className = 'pill';
    }
    if (head) setPetElTextKeepSvg(head, '桌面透明置顶悬浮运行时已就绪');
    if (desc) {
      desc.textContent = artInstalled
        ? `点击右侧「让她飘到桌面上」即可跳出窗口浮在所有应用之上，支持 ${fl.shortcutHint || 'Ctrl+Alt+H'} 一键隐藏与截图看屏幕。`
        : 'Electron 悬浮引擎已就绪；点击右侧「下载立绘并飘到桌面上」自动补齐 6.4MB 立绘包即可跳到桌面！';
    }
    if (primaryBtn) setPetElTextKeepSvg(primaryBtn, artInstalled ? '让她飘到桌面上' : '下载立绘并飘到桌面上');
    if (mirrorBtn) mirrorBtn.hidden = artInstalled;
    if (pauseBtn) pauseBtn.hidden = true;
  } else {
    if (pill) { setPetElTextKeepSvg(pill, '待安装桌面悬浮 (~110MB)'); pill.className = 'pill'; }
    if (head) setPetElTextKeepSvg(head, '让她直接飘到桌面上（浮在所有应用之上）');
    if (primaryBtn) setPetElTextKeepSvg(primaryBtn, artInstalled ? '安装并飘到桌面上' : '一键下载全部并飘到桌面');
    if (mirrorBtn) mirrorBtn.hidden = false;
    if (pauseBtn) pauseBtn.hidden = true;
  }
}

const DEFAULT_HAGEMI_UPSTREAM_URL = ['https:/', 'github.com', 'KCFindstr', 'hagemi-pet-agy'].join('/');

function applyPetMasterSwitchDomState(isEnabled, snap = null, floatSnap = null) {
  syncPetOverlayCompositorGuard(Boolean(isEnabled), floatSnap);
  const masterChk = document.getElementById('petMasterEnableCheckbox');
  const masterTitle = document.getElementById('petMasterEnableTitle');
  const masterBar = document.getElementById('petMasterBar');
  const workspace = document.getElementById('petActiveWorkspace');
  const disabledNotice = document.getElementById('petDisabledNotice');
  const frame = document.getElementById('petPreviewFrame');
  const mcpInline = document.getElementById('petMcpInlineStage');
  const runtimePill = document.getElementById('petFloatRuntimePill');
  const statusPill = document.getElementById('petConsoleStatusPill');
  const repoLink = document.getElementById('petOpenUpstreamRepoLink');
  if (repoLink && !repoLink.getAttribute('href')) {
    repoLink.setAttribute('href', floatSnap?.upstreamRepoUrl || DEFAULT_HAGEMI_UPSTREAM_URL);
  }
  if (masterChk) masterChk.checked = Boolean(isEnabled);
  if (masterTitle) {
    masterTitle.innerHTML = isEnabled
      ? '<span class="lg-status-dot is-ok" aria-hidden="true"></span>启用哈基米悬浮桌宠（总开关）'
      : '<span class="lg-status-dot is-idle" aria-hidden="true"></span>哈基米悬浮桌宠已关闭（开启后立即唤醒）';
  }
  if (masterBar) {
    masterBar.classList.toggle('is-dormant', !isEnabled);
  }
  if (!isEnabled) {
    if (petFloatPollTimer) { clearInterval(petFloatPollTimer); petFloatPollTimer = null; }
    if (workspace) workspace.hidden = true;
    if (disabledNotice) disabledNotice.hidden = false;
    if (frame) {
      if (frame.getAttribute('src') && frame.getAttribute('src') !== 'about:blank') {
        frame.setAttribute('src', 'about:blank');
      }
      frame.hidden = true;
      frame.style.display = 'none';
    }
    if (mcpInline) { mcpInline.hidden = true; mcpInline.style.display = 'none'; }
    if (runtimePill) { setPetElTextKeepSvg(runtimePill, '桌宠总开关已关闭'); runtimePill.className = 'pill'; }
    if (statusPill) { setPetElTextKeepSvg(statusPill, '已休眠关闭'); statusPill.className = 'pill'; }
    return;
  }
  if (workspace) workspace.hidden = false;
  if (disabledNotice) disabledNotice.hidden = true;
  const embedUrl = buildPetEmbedOrPopupUrl('embed');
  if (embedUrl) {
    if (mcpInline) { mcpInline.hidden = true; mcpInline.style.display = 'none'; }
    if (frame) {
      frame.hidden = false;
      frame.style.display = 'block';
      if (frame.getAttribute('src') !== embedUrl) {
        frame.setAttribute('src', embedUrl);
      }
    }
  } else {
    if (frame) { frame.hidden = true; frame.style.display = 'none'; }
    if (mcpInline) { mcpInline.hidden = false; mcpInline.style.display = 'flex'; }
    void loadMcpCrossPetPose('idle');
  }
  void snap;
}

async function loadDesktopPetConsolePanel() {
  const repoLink = document.getElementById('petOpenUpstreamRepoLink');
  if (repoLink && !repoLink.getAttribute('href')) {
    repoLink.setAttribute('href', DEFAULT_HAGEMI_UPSTREAM_URL);
  }
  try {
    const [snap, floatSnap] = await Promise.all([
      api('/api/pet/status'),
      api('/api/pet/float-status').catch(() => null),
    ]);
    if (!snap?.ok) return;
    const cfg = snap.config || {};
    const isEnabled = cfg.enabled !== false;
    if (floatSnap?.upstreamRepoUrl && repoLink) {
      repoLink.setAttribute('href', floatSnap.upstreamRepoUrl);
    }
    if (floatSnap?.upstreamBaselineVersion) {
      const upPill = document.getElementById('petUpstreamVersionPill');
      if (upPill && !upPill.dataset.checked) {
        upPill.textContent = `上游基线 Hagemi v${floatSnap.upstreamBaselineVersion}`;
      }
    }
    applyPetMasterSwitchDomState(isEnabled, snap, floatSnap);
    if (isEnabled && floatSnap?.ok) renderPetFloatStatus(floatSnap);

    const setVal = (id, v) => { const el = document.getElementById(id); if (el && v !== undefined) el.value = String(v); };
    const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };
    setVal('petSkinSelect', cfg.skin || 'crosspet-hagemi');
    setVal('petCustomNameInput', cfg.petName || '');
    setVal('petFpsInput', cfg.fps || 12);
    setVal('petScaleInput', cfg.scale || 1);
    const fpsLbl = document.getElementById('petFpsVal');
    if (fpsLbl) fpsLbl.textContent = String(cfg.fps || 12);
    const scaleLbl = document.getElementById('petScaleVal');
    if (scaleLbl) scaleLbl.textContent = Number(cfg.scale || 1).toFixed(2).replace(/\.00$/, '.0');
    setChk('petFocusCheckbox', cfg.focusMode === true);
    setChk('petVoiceCheckbox', cfg.voiceEnabled === true);
    setChk('petSyncMemoryCheckbox', cfg.syncMemoryWithChat !== false);
    setChk('petFollowOwnerRoleCheckbox', cfg.followOwnerPrivateRole !== false);
    setChk('petMirrorBubbleCheckbox', cfg.mirrorCrossChannelBubble !== false);

    const mcpTitle = document.getElementById('petMcpInlineTitle');
    if (mcpTitle) mcpTitle.textContent = `${snap.displayName || '哈基米猫娘'}（CrossPet 立绘舞台）`;
    const mcpEmo = document.getElementById('petMcpInlineEmotion');
    if (mcpEmo) mcpEmo.textContent = `${snap.emotion || 'confident'}`;
    if (snap.lastBubble?.text) {
      const mcpBub = document.getElementById('petMcpInlineBubble');
      if (mcpBub) mcpBub.textContent = snap.lastBubble.text;
    }

    const statusPill = document.getElementById('petConsoleStatusPill');
    if (statusPill && isEnabled) {
      statusPill.className = 'pill g';
      setPetElTextKeepSvg(
        statusPill,
        cfg.focusMode ? '专注免打扰中' : `${snap.displayName || '哈基米'} · ${snap.workStatus || 'idle'}`
      );
    }
    const interopPill = document.getElementById('petConsoleInteropPill');
    if (interopPill && snap.interop) {
      const ch = ['桌面桌宠'];
      if (snap.interop.ownerQqConfigured) ch.push(`QQ(${snap.interop.ownerQq})`);
      if (snap.interop.ownerWechatConfigured) ch.push(`微信(${snap.interop.ownerWechatId})`);
      setPetElTextKeepSvg(
        interopPill,
        snap.interop.syncEnabled ? `猫的记忆互通：${ch.join(' ↔ ')}` : '桌宠独立记忆'
      );
      interopPill.className = snap.interop.syncEnabled ? 'pill g' : 'pill';
    }
  } catch {}
}

(function initDesktopPetConsoleActions() {
  document.getElementById('petFpsInput')?.addEventListener('input', function () {
    const el = document.getElementById('petFpsVal');
    if (el) el.textContent = this.value;
  });
  document.getElementById('petScaleInput')?.addEventListener('input', function () {
    const el = document.getElementById('petScaleVal');
    if (el) el.textContent = Number(this.value).toFixed(2).replace(/\.00$/, '.0');
  });

  const handleArtPackDownload = async (useMirror = false) => {
    const msg = document.getElementById('petConsoleMsg');
    const btn1 = document.getElementById('petArtInstallBtn');
    const btn2 = document.getElementById('petArtMirrorBtn');
    const pill = document.getElementById('petArtPackPill');
    if (btn1) btn1.disabled = true;
    if (btn2) btn2.disabled = true;
    if (pill) { pill.textContent = '⏳ 正在下载校验立绘包…'; pill.className = 'pill y'; }
    if (msg) {
      msg.textContent = useMirror
        ? '⚡ 正在通过 CDN 加速按需拉取 CrossPet 分层立绘包 (~6.4MB)…'
        : '⏳ 正在从 sticker-packs 分支按需下载并校验 CrossPet 分层立绘包 (~6.4MB)…';
      msg.className = 'meta';
    }
    try {
      const r = await api('/api/pet/art-pack/install', 'POST', { useMirror });
      if (r?.ok) {
        petCrossPetDataUrlCache.clear();
        if (msg) {
          msg.textContent = `✅ CrossPet 分层立绘包已安装就绪（共 ${r.installedWebpCount || 238} 张 WebP，SHA-256 校验通过）！`;
          msg.className = 'meta ok';
        }
        await loadDesktopPetConsolePanel();
        void loadMcpCrossPetPose('idle');
      } else if (msg) {
        msg.textContent = `❌ 下载立绘包失败：${r?.error || '未知错误'}`;
        msg.className = 'meta err';
      }
    } catch (err) {
      if (msg) {
        msg.textContent = `❌ 下载立绘包失败：${err?.message ?? err}`;
        msg.className = 'meta err';
      }
    } finally {
      if (btn1) btn1.disabled = false;
      if (btn2) btn2.disabled = false;
      const fl = await api('/api/pet/float-status').catch(() => null);
      if (fl?.ok) renderPetFloatStatus(fl);
    }
  };

  document.getElementById('petArtInstallBtn')?.addEventListener('click', () => {
    void handleArtPackDownload(false);
  });
  document.getElementById('petArtMirrorBtn')?.addEventListener('click', () => {
    void handleArtPackDownload(true);
  });
  document.getElementById('petArtUninstallBtn')?.addEventListener('click', async function () {
    const msg = document.getElementById('petConsoleMsg');
    this.disabled = true;
    try {
      const r = await api('/api/pet/art-pack/uninstall', 'POST', {});
      if (r?.ok) {
        petCrossPetDataUrlCache.clear();
        const freedMb = ((r.freedBytes || 0) / 1024 / 1024).toFixed(1);
        if (msg) {
          msg.textContent = `🗑 已卸载 CrossPet 立绘包（释放 ${freedMb}MB 空间），预览舞台已平滑切回内置轻量矢量外观。`;
          msg.className = 'meta ok';
        }
        await loadDesktopPetConsolePanel();
      } else if (msg) {
        msg.textContent = `❌ 卸载失败：${r?.error || '未知错误'}`;
        msg.className = 'meta err';
      }
    } catch (err) {
      if (msg) { msg.textContent = `❌ 卸载失败：${err?.message ?? err}`; msg.className = 'meta err'; }
    } finally {
      this.disabled = false;
    }
  });

  const runFloatAction = async (action, extra = {}, okText = '') => {
    const msg = document.getElementById('petConsoleMsg');
    try {
      const r = await api('/api/pet/float-action', 'POST', { action, ...extra });
      if (r?.ok) {
        petCrossPetDataUrlCache.clear();
        if (msg && okText) { msg.textContent = okText; msg.className = 'meta ok'; }
        const fl = await api('/api/pet/float-status').catch(() => null);
        if (fl?.ok) renderPetFloatStatus(fl);
      } else if (msg) {
        msg.textContent = `❌ ${r?.error || '操作失败'}`;
        msg.className = 'meta err';
      }
      return r;
    } catch (err) {
      if (msg) { msg.textContent = `❌ ${err?.message ?? err}`; msg.className = 'meta err'; }
      return null;
    }
  };

  document.getElementById('petFloatPrimaryBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    try {
      const fl = await api('/api/pet/float-status').catch(() => null);
      if (fl?.electronInstalled) {
        await runFloatAction('resume', {}, '🪟 哈基米已飘到桌面上啦！（试试拖动她或右键和她聊天）');
      } else {
        await runFloatAction('setup', {}, '⏳ 已按需准备立绘包并开始后台下载校验官方 Electron 悬浮运行时，完成后将自动飘到桌面上…');
      }
    } finally {
      this.disabled = false;
    }
  });

  document.getElementById('petFloatMirrorSetupBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    try {
      const mirrorUrl = `${'ht'}${'tps'}://npmmirror.com/mirrors/electron/`;
      const fl = await api('/api/pet/float-status').catch(() => null);
      if (fl?.electronInstalled && !fl?.artInstalled) {
        await handleArtPackDownload(true);
        await runFloatAction('resume', {}, '🪟 立绘包已通过 CDN 加速就绪，哈基米已飘到桌面上啦！');
      } else {
        await runFloatAction('setup', { mirror: mirrorUrl, useMirror: true }, '⚡ 已使用国内镜像开始极速下载安装立绘包与悬浮运行时…');
      }
    } finally {
      this.disabled = false;
    }
  });

  document.getElementById('petFloatPauseBtn')?.addEventListener('click', () => {
    void runFloatAction('pause', {}, '📥 哈基米挥挥手收回侧边栏啦');
  });
  document.getElementById('petFloatChatBtn')?.addEventListener('click', () => {
    void runFloatAction('chat', {}, '💬 已在桌面悬浮哈基米旁打开聊天框（点 📷 可让她看你的屏幕）');
  });
  document.getElementById('petFloatSettingsBtn')?.addEventListener('click', () => {
    void runFloatAction('settings', {}, '⚙️ 已打开桌面悬浮哈基米设置分页');
  });
  document.getElementById('petFloatCompactBtn')?.addEventListener('click', () => {
    void loadMcpCrossPetPose('compact');
    void runFloatAction('compact_demo', {}, '🧳 哈基米坐上行李箱开始压缩上下文啦！');
  });

  document.getElementById('petFloatSizeGroup')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-pet-size]');
    if (!btn) return;
    const size = btn.dataset.petSize;
    document.querySelectorAll('#petFloatSizeGroup [data-pet-size]').forEach((b) => {
      b.classList.toggle('primary', b === btn);
      b.classList.toggle('is-active', b === btn);
    });
    document.getElementById('petFloatSizeGroup')?.__lgSeg?.sync?.();
    void runFloatAction('patch_settings', { patch: { size } }, `📏 已将桌面悬浮桌宠大小切换为 ${size.toUpperCase()}`);
  });

  document.getElementById('petMcpPoseBar')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-mcp-pose]');
    if (!btn) return;
    const pose = btn.dataset.mcpPose;
    document.querySelectorAll('#petMcpPoseBar [data-mcp-pose]').forEach((b) => {
      b.classList.toggle('primary', b === btn);
    });
    void loadMcpCrossPetPose(pose);
  });

  document.getElementById('petOpenPopupBtn')?.addEventListener('click', async function () {
    const msg = document.getElementById('petConsoleMsg');
    this.disabled = true;
    try {
      const r = await api('/api/pet/open', 'POST', {});
      if (r?.ok) {
        if (msg) {
          msg.textContent = r.launchMode === 'electron-desktop-float'
            ? '🪟 哈基米已直接飘到桌面上啦！'
            : '🐾 已弹出桌宠预览小窗';
          msg.className = 'meta ok';
        }
        return;
      }
    } catch {} finally {
      this.disabled = false;
    }
    const popUrl = buildPetEmbedOrPopupUrl('popup');
    if (popUrl) {
      window.open(popUrl, 'hakimi_gemini_pet', 'width=380,height=520,menubar=no,toolbar=no,location=no,status=no');
    } else if (msg) {
      msg.textContent = '终端执行 npm run pet:setup 即可一键安装桌面透明悬浮桌宠';
      msg.className = 'meta';
    }
  });

  const sendInlineMcpPetChat = async () => {
    const input = document.getElementById('petMcpChatInput');
    const btn = document.getElementById('petMcpChatSendBtn');
    const bub = document.getElementById('petMcpInlineBubble');
    const emo = document.getElementById('petMcpInlineEmotion');
    const text = input?.value?.trim() || '';
    if (!text) return;
    if (input) input.value = '';
    if (btn) { btn.disabled = true; btn.textContent = '思考…'; }
    if (bub) bub.textContent = `🧑‍💻 大号猫猫：${text}\n💭 哈基米思考中…`;
    void loadMcpCrossPetPose('thinking');
    try {
      const r = await api('/api/pet/chat', 'POST', { text });
      if (r?.ok) {
        if (bub) bub.textContent = r.reply || '喵呜～';
        if (emo) emo.textContent = `✨ ${r.emotion || 'confident'}`;
        const poseMap = { shocked: 'surprised', curious: 'asking', sleepy: 'yawn', confident: 'happy' };
        void loadMcpCrossPetPose(poseMap[r.emotion] || 'happy');
      } else if (bub) {
        bub.textContent = `❌ ${r?.error || '对话失败'}`;
        void loadMcpCrossPetPose('oops');
      }
    } catch (err) {
      if (bub) bub.textContent = `❌ ${err?.message ?? err}`;
      void loadMcpCrossPetPose('oops');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '发送'; }
    }
  };
  document.getElementById('petMcpChatSendBtn')?.addEventListener('click', () => { void sendInlineMcpPetChat(); });
  document.getElementById('petMcpChatInput')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); void sendInlineMcpPetChat(); }
  });
  document.getElementById('petCopyCliBtn')?.addEventListener('click', async () => {
    const msg = document.getElementById('petConsoleMsg');
    try {
      await navigator.clipboard.writeText('npm run pet:setup');
      if (msg) { msg.textContent = '✅ 已复制安装命令 npm run pet:setup'; msg.className = 'meta ok'; }
    } catch {
      if (msg) { msg.textContent = '终端执行：npm run pet:setup'; msg.className = 'meta'; }
    }
  });
  document.getElementById('petMasterEnableCheckbox')?.addEventListener('change', async function () {
    const want = this.checked;
    this.disabled = true;
    const msg = document.getElementById('petConsoleMsg');
    try {
      const r = await api('/api/pet/toggle', 'POST', { enabled: want, resumeDesktop: want });
      if (r?.ok) {
        applyPetMasterSwitchDomState(r.enabled, r.status, null);
        if (typeof showConsoleToast === 'function') {
          showConsoleToast(r.enabled ? '🟢 已开启哈基米悬浮桌宠' : '💤 已彻底关闭哈基米桌宠（悬浮窗与后台探针已休眠）');
        }
        if (msg && r.enabled) {
          msg.textContent = '✅ 已唤醒哈基米桌宠';
          msg.className = 'meta ok';
        }
        await loadDesktopPetConsolePanel();
      } else {
        this.checked = !want;
        if (typeof showConsoleToast === 'function') {
          showConsoleToast('❌ ' + (r?.error || '切换桌宠开关失败'));
        }
      }
    } catch (err) {
      this.checked = !want;
      if (typeof showConsoleToast === 'function') {
        showConsoleToast('❌ ' + (err?.message ?? err));
      }
    } finally {
      this.disabled = false;
    }
  });

  document.getElementById('petCheckUpstreamBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    setPetElTextKeepSvg(this, '检查中…');
    const upPill = document.getElementById('petUpstreamVersionPill');
    const installBtn = document.getElementById('petInstallUpstreamBtn');
    const repoLink = document.getElementById('petOpenUpstreamRepoLink');
    const msg = document.getElementById('petConsoleMsg');
    try {
      const r = await api('/api/pet/upstream-check');
      if (r && r.phase === 'available') {
        if (upPill) {
          upPill.dataset.checked = '1';
          upPill.className = 'pill y';
          upPill.textContent = `原作者有更新 v${r.latestVersion || 'new'} (当前 v${r.currentVersion || '0.2.5'})`;
        }
        if (installBtn) {
          installBtn.hidden = !r.canInstall;
          installBtn.dataset.targetVer = r.latestVersion || '';
          setPetElTextKeepSvg(installBtn, r.latestVersion ? `一键更新到 v${r.latestVersion}` : '一键更新桌宠');
        }
        if (repoLink && (r.releaseUrl || r.repoUrl)) {
          repoLink.setAttribute('href', r.releaseUrl || r.repoUrl);
          repoLink.textContent = `↗ 查看原作者 v${r.latestVersion || ''} 发布页`;
        }
        const tip = `发现原作者仓库 (${r.repoSlug || 'KCFindstr/hagemi-pet-agy'}) 新版 v${r.latestVersion || ''}，可点击「一键更新」智能无损合并（自动保留三端记忆互通）。`;
        if (msg) { msg.textContent = tip; msg.className = 'meta ok'; }
        if (typeof showConsoleToast === 'function') showConsoleToast(tip);
      } else if (r && r.ok) {
        if (installBtn) installBtn.hidden = true;
        if (upPill) {
          upPill.dataset.checked = '1';
          upPill.className = 'pill g';
          upPill.textContent = `已对齐原作者最新 v${r.latestVersion || r.currentVersion || '0.2.5'}`;
        }
        if (repoLink && r.repoUrl) repoLink.setAttribute('href', r.repoUrl);
        const tip = `桌宠内核已对齐原作者 ${r.repoSlug || 'KCFindstr/hagemi-pet-agy'} 最新版 (v${r.latestVersion || r.currentVersion || '0.2.5'})`;
        if (msg) { msg.textContent = tip; msg.className = 'meta ok'; }
        if (typeof showConsoleToast === 'function') showConsoleToast(tip);
      } else {
        const errTip = '暂时无法连接 GitHub 检查原作者仓库，可点击右侧链接访问';
        if (msg) { msg.textContent = errTip; msg.className = 'meta err'; }
        if (typeof showConsoleToast === 'function') showConsoleToast(errTip);
      }
    } catch (err) {
      if (typeof showConsoleToast === 'function') {
        showConsoleToast(String(err?.message ?? err));
      }
    } finally {
      this.disabled = false;
      setPetElTextKeepSvg(this, '检查原作者更新');
    }
  });

  document.getElementById('petInstallUpstreamBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const targetVer = this.dataset.targetVer || '';
    setPetElTextKeepSvg(this, '智能合并升级中…');
    const upPill = document.getElementById('petUpstreamVersionPill');
    const msg = document.getElementById('petConsoleMsg');
    try {
      const r = await api('/api/pet/upstream-install', 'POST', {});
      if (r && r.ok && (r.phase === 'installed' || r.phase === 'current')) {
        const newVer = r.currentVersion || targetVer || 'latest';
        this.hidden = true;
        if (upPill) {
          upPill.dataset.checked = '1';
          upPill.className = 'pill g';
          upPill.textContent = `已升级至原作者 v${newVer}`;
        }
        const tip = `桌宠已一键合并升级至 v${newVer}（三端猫的记忆互通与液态玻璃渲染已无损保留），正在自动重启桌宠…`;
        if (msg) { msg.textContent = tip; msg.className = 'meta ok'; }
        if (typeof showConsoleToast === 'function') showConsoleToast(tip);
        setTimeout(() => { void loadDesktopPetConsolePanel(); }, 2200);
      } else {
        const errTip = r?.reason === 'merge_conflict'
          ? '该跨代版本涉及互通接口大改，已自动保护拦截，请通过插件右上角在线更新获取适配版。'
          : '桌宠一键更新失败，请检查 GitHub 网络后重试。';
        if (msg) { msg.textContent = errTip; msg.className = 'meta err'; }
        if (typeof showConsoleToast === 'function') showConsoleToast(errTip);
      }
    } catch (err) {
      const errTip = '桌宠一键更新失败：' + (err?.message ?? err);
      if (msg) { msg.textContent = errTip; msg.className = 'meta err'; }
      if (typeof showConsoleToast === 'function') showConsoleToast(errTip);
    } finally {
      this.disabled = false;
      setPetElTextKeepSvg(this, targetVer ? `一键更新到 v${targetVer}` : '一键更新桌宠');
    }
  });

  document.getElementById('petRefreshConsoleBtn')?.addEventListener('click', () => {
    void loadDesktopPetConsolePanel();
  });
  document.getElementById('petSaveConfigBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const msg = document.getElementById('petConsoleMsg');
    try {
      const payload = {
        enabled: document.getElementById('petMasterEnableCheckbox')?.checked !== false,
        skin: document.getElementById('petSkinSelect')?.value || 'crosspet-hagemi',
        petName: document.getElementById('petCustomNameInput')?.value?.trim() || '',
        fps: Number(document.getElementById('petFpsInput')?.value) || 12,
        scale: Number(document.getElementById('petScaleInput')?.value) || 1,
        focusMode: document.getElementById('petFocusCheckbox')?.checked === true,
        voiceEnabled: document.getElementById('petVoiceCheckbox')?.checked === true,
        syncMemoryWithChat: document.getElementById('petSyncMemoryCheckbox')?.checked !== false,
        followOwnerPrivateRole: document.getElementById('petFollowOwnerRoleCheckbox')?.checked !== false,
        mirrorCrossChannelBubble: document.getElementById('petMirrorBubbleCheckbox')?.checked !== false,
      };
      const r = await api('/api/pet/config', 'POST', { config: payload });
      if (r?.ok) {
        if (msg) { msg.textContent = '✅ 桌宠跨端记忆互通与免打扰设置已保存'; msg.className = 'meta ok'; }
        await loadDesktopPetConsolePanel();
      } else if (msg) {
        msg.textContent = '❌ ' + (r?.error || '保存失败');
        msg.className = 'meta err';
      }
    } catch (err) {
      if (msg) { msg.textContent = '❌ ' + (err?.message ?? err); msg.className = 'meta err'; }
    } finally {
      this.disabled = false;
    }
  });
})();

function setPersonaMainTab(tab, { animate = true } = {}) {
  const valid = ['role', 'studio', 'voice', 'mood', 'style', 'stickers', 'pet'];
  const prevTab = currentPersonaTab || 'role';
  currentPersonaTab = valid.includes(tab) ? tab : 'role';
  const onPersonaPage = typeof currentConsolePage === 'string' && currentConsolePage === 'persona';
  const motion = typeof window.resolveTabDirection === 'function'
    ? window.resolveTabDirection(valid, prevTab, currentPersonaTab)
    : { dir: 1, span: 1, changed: prevTab !== currentPersonaTab };
  try { localStorage.setItem(PERSONA_TAB_KEY, currentPersonaTab); } catch {}
  document.querySelectorAll('#personaMainTabs [data-persona-tab]').forEach((btn) => {
    const active = btn.dataset.personaTab === currentPersonaTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  // Read-Before-Write：先在面板 DOM 显隐变更前读取几何位置启动滑块，杜绝强制同步重排
  const seg = document.getElementById('personaMainTabs')?.__lgSeg;
  if (seg && typeof seg.sync === 'function') {
    seg.sync();
  }
  const allPanels = Array.from(document.querySelectorAll('[data-persona-panel]'));
  const prevPanels = allPanels.filter((p) => !p.hidden && !p.classList.contains('persona-tab-hidden'));
  const nextPanels = [];
  const applyDom = () => {
    allPanels.forEach((panel) => {
      const k = panel.dataset.personaPanel;
      const visible = k === currentPersonaTab;
      panel.classList.toggle('persona-tab-hidden', !visible);
      if (k === 'studio' || k === 'voice' || k === 'mood' || k === 'stickers' || k === 'pet') {
        panel.classList.add('span-all');
      }
      if (visible) nextPanels.push(panel);
    });
  };
  if (animate && onPersonaPage && motion.changed && typeof window.transitionSubTabPanels === 'function') {
    window.transitionSubTabPanels({
      prevEls: prevPanels,
      nextEls: () => nextPanels,
      dir: motion.dir,
      span: motion.span,
      animate: true,
      applyVisibility: applyDom,
    });
  } else {
    applyDom();
  }
  if (currentPersonaTab === 'voice' && typeof syncTtsEnginePanels === 'function') {
    syncTtsEnginePanels();
  }
  // 大数据量子面板（生图参考图 / 日程时间轴 / 36 卡片表情库 / 悬浮桌宠）：45s 内已就绪则跳过重复拉取，首次进入错峰至 190ms 滑块着陆后挂载，确保滑块与面板切换 120fps 满帧零阻塞
  if (typeof __personaLazyTimer === 'number' && __personaLazyTimer) {
    clearTimeout(__personaLazyTimer);
    __personaLazyTimer = 0;
  }
  const targetTabNow = currentPersonaTab;
  const runPanelHydration = () => {
    __personaLazyTimer = 0;
    if (currentPersonaTab !== targetTabNow) return;
    const nowTs = Date.now();
    if (currentPersonaTab === 'studio' && typeof loadRefImages === 'function') {
      if (nowTs - (__personaTabFetchAt.studio || 0) > 45000) {
        __personaTabFetchAt.studio = nowTs;
        void loadRefImages();
      }
    } else if (targetTabNow === 'mood' && typeof loadAgySchedule === 'function') {
      if (nowTs - (__personaTabFetchAt.mood || 0) > 45000) {
        __personaTabFetchAt.mood = nowTs;
        void loadAgySchedule();
      }
    } else if (targetTabNow === 'stickers') {
      const hasStickerData = typeof stickerMgrLastData !== 'undefined' && Boolean(stickerMgrLastData);
      if (!hasStickerData || nowTs - (__personaTabFetchAt.stickers || 0) > 45000) {
        __personaTabFetchAt.stickers = nowTs;
        if (typeof loadStickerManager === 'function') void loadStickerManager();
        if (typeof loadKaomojiConfig === 'function') void loadKaomojiConfig();
      }
    } else if (targetTabNow === 'pet' && typeof loadDesktopPetConsolePanel === 'function') {
      void loadDesktopPetConsolePanel();
    }
  };
  if (animate && onPersonaPage && motion.changed) {
    __personaLazyTimer = setTimeout(runPanelHydration, 190);
  } else {
    runPanelHydration();
  }
}

(function initPersonaMainTabs() {
  const tabs = document.getElementById('personaMainTabs');
  if (!tabs) return;
  tabs.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-persona-tab]');
    if (btn) setPersonaMainTab(btn.dataset.personaTab);
  });
  if (typeof mountLiquidSegmented === 'function') {
    const seg = mountLiquidSegmented(tabs, {
      itemSelector: '[data-persona-tab]',
      activeClass: 'is-active',
      onPick: (btn) => setPersonaMainTab(btn.dataset.personaTab),
    });
    if (seg) requestAnimationFrame(() => seg.sync({ immediate: true }));
  }
  setPersonaMainTab(currentPersonaTab, { animate: false });
})();

(function initPetOverlayCompositorGuard() {
  syncPetOverlayCompositorGuard();
})();
