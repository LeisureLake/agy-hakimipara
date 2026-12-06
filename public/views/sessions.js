async function refreshWhitelist() {
  const wlGroups = document.getElementById('wlGroups');
  if (!wlGroups) return;
  try {
    const w = await api('/api/whitelist');
    wlGroups.value = (w.allow.groups || []).join(', ');
    const wlPrivate = document.getElementById('wlPrivate');
    const ownerQQ = document.getElementById('ownerQQ');
    const dnGroups = document.getElementById('dnGroups');
    const dnPrivate = document.getElementById('dnPrivate');
    if (wlPrivate) wlPrivate.value = (w.allow.private || []).join(', ');
    if (ownerQQ) ownerQQ.value = w.ownerQQ != null ? String(w.ownerQQ) : '';
    if (dnGroups) dnGroups.value = (w.deny.groups || []).join(', ');
    if (dnPrivate) dnPrivate.value = (w.deny.private || []).join(', ');
  } catch {}
}

function fmtCtxTokens(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '0 (新会话)';
  if (v >= 1000) return (v / 1000).toFixed(1) + 'k';
  return String(v);
}

let sessionListCache = [];
let sessionWakeMapCache = new Map();
let lastContextGuardCache = { maxContextTokens: 80000, maxTurnsPerConv: 25, idleResetMinutes: 55, carryoverMessages: 14, enabled: true };
let activeSessionDrawerKey = '';

function updateContextGuardSummary(cg) {
  const el = document.getElementById('cgSummaryText');
  if (!el || !cg || typeof cg !== 'object') return;
  if (cg.enabled === false) {
    el.textContent = '已关闭（持久会话将持续累积历史上下文）';
    return;
  }
  const idleMin = Number(cg.idleResetMinutes ?? 55);
  const idleText = idleMin > 0 ? ` · 空闲 ${idleMin} 分钟换新` : '';
  el.textContent = `上限 ${fmtCtxTokens(cg.maxContextTokens || 80000)} · ${Number(cg.maxTurnsPerConv) || 25} 轮${idleText} · 接力 ${Number(cg.carryoverMessages ?? 14)} 条`;
}

function fillContextGuardForm(cg) {
  if (!cg || typeof cg !== 'object') return;
  lastContextGuardCache = cg;
  const elEn = document.getElementById('cgEnabled');
  if (elEn && document.activeElement !== elEn) elEn.checked = cg.enabled !== false;
  const setNum = (id, val) => {
    const el = document.getElementById(id);
    if (el && document.activeElement !== el) el.value = String(val);
  };
  setNum('cgMaxTokens', cg.maxContextTokens || 80000);
  setNum('cgMaxTurns', cg.maxTurnsPerConv || 25);
  setNum('cgIdleMinutes', cg.idleResetMinutes ?? 55);
  setNum('cgCarryover', cg.carryoverMessages ?? 14);
  cgFormInitialized = true;
  updateContextGuardSummary(cg);
}

document.getElementById('cgToggleEditBtn')?.addEventListener('click', function () {
  const panel = document.getElementById('cgEditPanel');
  if (!panel) return;
  panel.hidden = !panel.hidden;
  this.textContent = panel.hidden ? '调整' : '收起';
  if (!panel.hidden && typeof window.animateSubPanel === 'function') {
    window.animateSubPanel(panel);
  }
});

function fmtRelativeTs(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const ago = Math.max(0, Date.now() - n);
  if (typeof fmtAgoMs === 'function') return fmtAgoMs(ago) + '前';
  const min = Math.round(ago / 60000);
  return min < 1 ? '刚刚' : `${min} 分钟前`;
}

function renderSessionWakeCell(st) {
  if (!st || typeof st !== 'object') return '<span class="meta">—</span>';
  const wc = st.wakeConfig || {};
  const tr = wc.triggers || {};
  const isActiveAll = wc.mode === 'active' || tr.anyMessage === true;
  let pill = isActiveAll ? '<span class="pill r">活跃</span>' : '<span class="pill g">潜水</span>';
  let sub = '';
  if (!isActiveAll && wc.sleepUntil) {
    const remain = new Date(wc.sleepUntil).getTime() - Date.now();
    if (Number.isFinite(remain) && remain > 0) {
      const sec = Math.max(1, Math.round(remain / 1000));
      sub = sec >= 60 ? `${Math.round(sec / 60)}m 倒计时` : `${sec}s 倒计时`;
    }
  }
  const hrCnt = Number(st.wakesLastHour) || 0;
  const subParts = [sub, hrCnt > 0 ? `本小时 ${hrCnt} 次` : ''].filter(Boolean);
  return pill + (subParts.length ? `<div class="meta" style="font-size:11px;margin-top:2px">${esc(subParts.join(' · '))}</div>` : '');
}

async function refreshSessions() {
  try {
    const [sessRes, wakeRes] = await Promise.allSettled([
      api('/api/sessions'),
      api('/api/socialV2/states'),
    ]);
    if (sessRes.status !== 'fulfilled' || !sessRes.value) return;
    const s = sessRes.value;
    if (wakeRes.status === 'fulfilled' && Array.isArray(wakeRes.value?.conversations)) {
      const nextMap = new Map();
      for (const c of wakeRes.value.conversations) {
        if (c?.key) nextMap.set(c.key, c);
      }
      sessionWakeMapCache = nextMap;
    }

    if (typeof applyLiveSessionNames === 'function' && Array.isArray(s?.sessions)) {
      const namePatch = {};
      for (const x of s.sessions) {
        if (x?.key && x?.displayName) namePatch[x.key] = x.displayName;
      }
      applyLiveSessionNames(namePatch);
    }
    sessionListCache = Array.isArray(s.sessions) ? s.sessions : [];
    const cg = s.contextGuard || { maxContextTokens: 80000, maxTurnsPerConv: 25 };
    lastContextGuardCache = cg;
    if (!cgFormInitialized && s.contextGuard) fillContextGuardForm(s.contextGuard);
    else updateContextGuardSummary(cg);

    const box = document.getElementById('sessionList');
    document.getElementById('metricSessions').textContent = sessionListCache.length;
    if (!sessionListCache.length) {
      box.innerHTML = '<div class="empty-state"><strong>还没有会话</strong><p>白名单中的群或好友发来消息后，会话会显示在这里。</p></div>';
      return;
    }

    let html = '<table><tr><th>会话 / 名称</th><th>上下文水位</th><th>唤醒状态</th><th>最近发言</th><th>操作</th></tr>';
    for (const x of sessionListCache) {
      const isBili = Boolean(x.bili) || x.key.startsWith('bili-');
      const isP = x.key.startsWith('private:');
      const typeTag = isBili
        ? '<span class="pill b">B站</span>'
        : (isP ? '<span class="pill b">私聊</span>' : '<span class="pill g">群</span>');
      const ownerTag = x.owner ? ' <span class="pill r">管理员</span>' : '';
      const displayName = String(x.displayName || '').trim();
      const nickNote = (isP && x.remark && x.nickname && x.remark !== x.nickname)
        ? ` <span class="meta" style="font-size:12px">(${esc(x.nickname)})</span>`
        : '';
      const titleHtml = displayName
        ? `<strong>${esc(displayName)}</strong>${nickNote} ${typeTag}${ownerTag}`
        : `<strong>${esc(x.key)}</strong> ${typeTag}${ownerTag}`;
      const subHtml = displayName ? `${esc(x.key)} · <code>${esc(x.sessionId)}</code>` : `<code>${esc(x.sessionId)}</code>`;
      const compactLabel = displayName ? `${displayName} (${x.key})` : x.key;

      const ctx = x.context || {};
      const tok = Number(ctx.lastPromptTokens) || 0;
      const maxTok = Number(cg.maxContextTokens) || 80000;
      const pct = maxTok > 0 ? Math.min(100, Math.round((tok / maxTok) * 100)) : 0;
      const overTok = maxTok > 0 && tok >= maxTok;
      const warnTok = !overTok && maxTok > 0 && tok >= maxTok * 0.75;
      const meterCls = overTok ? ' over' : (warnTok ? ' warn' : '');
      const tokLine = `<span>${esc(fmtCtxTokens(tok))} / ${esc(fmtCtxTokens(maxTok))}${overTok ? ' ⚠️' : ''}</span>`
        + `<span class="meta" style="margin-left:6px">第 ${Number(ctx.convTurns) || 0}/${Number(cg.maxTurnsPerConv) || 25} 轮`
        + (ctx.rotationCount ? ` · 换新 ${Number(ctx.rotationCount)} 次` : '') + '</span>';
      const ctxCell = `<div>${tokLine}</div><div class="sess-meter"><div class="sess-meter-fill${meterCls}" style="width:${pct}%"></div></div>`;

      const v2State = sessionWakeMapCache.get(x.key);
      const wakeCell = renderSessionWakeCell(v2State);
      const lastSpokeAt = Number(v2State?.lastAiReplyAt) || Number(ctx.lastTurnEndedAt) || 0;
      const activeCls = activeSessionDrawerKey === x.key ? ' is-active' : '';

      html += `<tr class="sess-row${activeCls}" data-session-key="${esc(x.key)}">`
        + `<td>${titleHtml}<div class="meta" style="font-size:11px">${subHtml}</div></td>`
        + `<td>${ctxCell}</td>`
        + `<td>${wakeCell}</td>`
        + `<td><span class="meta">${esc(fmtRelativeTs(lastSpokeAt))}</span></td>`
        + `<td style="white-space:nowrap"><button type="button" class="small primary" data-compact-key="${esc(x.key)}" data-compact-label="${esc(compactLabel)}" title="归档旧长上下文，保留猫猫记忆、角色卡与近期前情">🧹 瘦身</button> <button type="button" class="small" data-detail-key="${esc(x.key)}">详情 →</button></td>`
        + `</tr>`;
    }
    box.innerHTML = html + '</table>';

    box.querySelectorAll('tr.sess-row').forEach((tr) => {
      tr.addEventListener('click', (ev) => {
        if (ev.target.closest('button')) return;
        const k = tr.dataset.sessionKey;
        if (k) void openSessionDetailDrawer(k);
      });
    });
    box.querySelectorAll('[data-detail-key]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.detailKey;
        if (k) void openSessionDetailDrawer(k);
      });
    });
    box.querySelectorAll('[data-compact-key]').forEach((btn) => btn.addEventListener('click', async () => {
      const key = btn.dataset.compactKey;
      const label = btn.dataset.compactLabel || key;
      btn.disabled = true;
      try {
        const r = await api('/api/context-guard/compact', 'POST', { key });
        if (r.ok) {
          const item = (r.compacted || [])[0];
          showConsoleToast(item
            ? `🧹 ${label} 已无损瘦身（释放 ${fmtCtxTokens(item.prevTokens)} 上下文，记忆已保留）`
            : `✨ ${label} 当前已是干净新会话，无需瘦身`);
          await refreshSessions();
          if (activeSessionDrawerKey === key) void loadSessionDrawerData(key);
        } else {
          uiAlert('❌ ' + (r.error || '瘦身失败'));
        }
      } finally {
        btn.disabled = false;
      }
    }));
  } catch {}
}

document.getElementById('sessionsRefreshBtn')?.addEventListener('click', () => void refreshSessions());

function closeSessionDetailDrawer() {
  activeSessionDrawerKey = '';
  const drawer = document.getElementById('sessionDetailDrawer');
  const backdrop = document.getElementById('sessionDrawerBackdrop');
  backdrop?.classList.remove('is-open');
  if (drawer) {
    drawer.classList.remove('is-open');
    setTimeout(() => { if (!activeSessionDrawerKey) drawer.hidden = true; }, 220);
  }
  document.querySelectorAll('#sessionList tr.sess-row').forEach((tr) => tr.classList.remove('is-active'));
}

function renderDrawerContextInfo(key) {
  const item = sessionListCache.find((x) => x.key === key);
  const ctx = item?.context || {};
  const cg = lastContextGuardCache || { maxContextTokens: 80000, maxTurnsPerConv: 25 };
  const tok = Number(ctx.lastPromptTokens) || 0;
  const maxTok = Number(cg.maxContextTokens) || 80000;
  const pct = maxTok > 0 ? Math.min(100, Math.round((tok / maxTok) * 100)) : 0;
  const overTok = maxTok > 0 && tok >= maxTok;
  const warnTok = !overTok && maxTok > 0 && tok >= maxTok * 0.75;

  const detailEl = document.getElementById('sdCtxDetail');
  const meterEl = document.getElementById('sdCtxMeter');
  const rotEl = document.getElementById('sdRotationNote');
  if (detailEl) {
    detailEl.textContent = `当前 ${fmtCtxTokens(tok)} / 上限 ${fmtCtxTokens(maxTok)}（${pct}%） · 第 ${Number(ctx.convTurns) || 0}/${Number(cg.maxTurnsPerConv) || 25} 轮 · 累计换新 ${Number(ctx.rotationCount) || 0} 次`;
  }
  if (meterEl) {
    meterEl.style.width = `${pct}%`;
    meterEl.className = 'sess-meter-fill' + (overTok ? ' over' : (warnTok ? ' warn' : ''));
  }
  if (rotEl) {
    rotEl.textContent = ctx.lastRotationReason
      ? `最近换新原因：${ctx.lastRotationReason}`
      : '最近换新原因：尚无换新记录';
  }
}

function renderDrawerToolLogs(key, entries) {
  const box = document.getElementById('sdToolLogBody');
  if (!box) return;
  const filtered = (Array.isArray(entries) ? entries : [])
    .filter((e) => String(e?.key || '') === key)
    .slice(0, 40);
  if (!filtered.length) {
    box.innerHTML = '<span class="meta">该会话暂无工具调用记录</span>';
    return;
  }
  const statusFn = typeof v2ToolLogStatus === 'function'
    ? v2ToolLogStatus
    : (e) => (e.type === 'result' ? (e.ok !== false ? '<span class="pill g">成功</span>' : '<span class="pill r">失败</span>') : '<span class="pill b">调用</span>');
  const cellFn = typeof v2ToolLogCell === 'function'
    ? v2ToolLogCell
    : (val) => `<span class="meta">${esc(String(val ?? '-').slice(0, 80))}</span>`;

  let html = '<table><tr><th>时间</th><th>工具</th><th>状态</th><th>参数 / 报错</th></tr>';
  for (const e of filtered) {
    const time = e.time ? new Date(e.time).toLocaleTimeString('zh-CN', { hour12: false }) : '-';
    const detail = e.type === 'call' ? cellFn(e.args, e.tool) : cellFn(e.error);
    html += `<tr><td>${esc(time)}</td><td><code>${esc(e.tool || '-')}</code></td><td>${statusFn(e)}</td><td>${detail}</td></tr>`;
  }
  box.innerHTML = html + '</table>';
}

async function loadSessionDrawerData(key) {
  renderDrawerContextInfo(key);
  const wakeBox = document.getElementById('sdWakeBody');
  const promptEl = document.getElementById('sdInitPromptText');
  const promptMsg = document.getElementById('sdInitPromptMsg');
  const logBox = document.getElementById('sdToolLogBody');
  if (wakeBox) wakeBox.textContent = '读取唤醒状态中…';
  if (logBox) logBox.textContent = '读取日志中…';
  if (promptMsg) { promptMsg.textContent = ''; promptMsg.className = 'meta'; }

  const [stRes, prRes, logRes] = await Promise.allSettled([
    api('/api/socialV2/state?key=' + encodeURIComponent(key)),
    api('/api/socialV2/initial-prompt?key=' + encodeURIComponent(key)),
    api('/api/socialV2/tool-log?limit=200'),
  ]);
  if (activeSessionDrawerKey !== key) return;

  if (wakeBox) {
    if (stRes.status === 'fulfilled' && stRes.value?.ok) {
      wakeBox.innerHTML = typeof formatWakeStatus === 'function'
        ? formatWakeStatus(stRes.value)
        : `<pre>${esc(JSON.stringify(stRes.value.wakeConfig || {}, null, 2))}</pre>`;
    } else {
      wakeBox.innerHTML = '<span class="meta">该会话尚无二代唤醒配置记录（收到首条消息或主动唤醒后生成）。</span>';
    }
  }
  if (promptEl) {
    if (prRes.status === 'fulfilled' && prRes.value?.ok) {
      promptEl.value = prRes.value.text || '';
      if (prRes.value.maxChars) promptEl.maxLength = Number(prRes.value.maxChars) || 2000;
    } else {
      promptEl.value = '';
    }
  }
  if (logRes.status === 'fulfilled') {
    renderDrawerToolLogs(key, logRes.value?.entries || []);
  } else if (logBox) {
    logBox.innerHTML = '<span class="meta err">读取工具日志失败</span>';
  }
}

async function openSessionDetailDrawer(key) {
  activeSessionDrawerKey = key;
  const item = sessionListCache.find((x) => x.key === key);
  const titleEl = document.getElementById('sdTitle');
  const subEl = document.getElementById('sdSub');
  const msgEl = document.getElementById('sdActionMsg');
  if (titleEl) titleEl.textContent = item?.displayName ? `${item.displayName}` : key;
  if (subEl) subEl.textContent = item?.sessionId ? `${key} · ${item.sessionId}` : key;
  if (msgEl) { msgEl.textContent = ''; msgEl.className = 'meta'; }

  document.querySelectorAll('#sessionList tr.sess-row').forEach((tr) => {
    tr.classList.toggle('is-active', tr.dataset.sessionKey === key);
  });

  const drawer = document.getElementById('sessionDetailDrawer');
  const backdrop = document.getElementById('sessionDrawerBackdrop');
  if (drawer) {
    drawer.hidden = false;
    requestAnimationFrame(() => {
      drawer.classList.add('is-open');
      backdrop?.classList.add('is-open');
    });
  }
  await loadSessionDrawerData(key);
}

document.getElementById('sdCloseBtn')?.addEventListener('click', closeSessionDetailDrawer);
document.getElementById('sessionDrawerBackdrop')?.addEventListener('click', closeSessionDetailDrawer);
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && activeSessionDrawerKey) closeSessionDetailDrawer();
});

document.getElementById('sdToolLogBody')?.addEventListener('click', (ev) => {
  const cell = ev.target.closest('.tool-log-cell');
  if (!cell) return;
  if (cell.classList.contains('expanded')) {
    cell.classList.remove('expanded');
    cell.textContent = cell.dataset.short || '';
  } else {
    cell.classList.add('expanded');
    cell.textContent = cell.dataset.full || '';
  }
});

document.getElementById('sdToolLogRefresh')?.addEventListener('click', () => {
  if (activeSessionDrawerKey) void loadSessionDrawerData(activeSessionDrawerKey);
});

document.getElementById('sdCompactBtn')?.addEventListener('click', async function () {
  const key = activeSessionDrawerKey;
  if (!key) return;
  this.disabled = true;
  const msgEl = document.getElementById('sdActionMsg');
  try {
    const r = await api('/api/context-guard/compact', 'POST', { key });
    if (r.ok) {
      const item = (r.compacted || [])[0];
      const text = item ? `✅ 已无损瘦身（释放 ${fmtCtxTokens(item.prevTokens)}）` : '✨ 当前已是干净新会话';
      if (msgEl) { msgEl.textContent = text; msgEl.className = 'meta ok'; }
      showConsoleToast(text);
      await refreshSessions();
      await loadSessionDrawerData(key);
    } else if (msgEl) {
      msgEl.textContent = '❌ ' + (r.error || '压缩失败');
      msgEl.className = 'meta err';
    }
  } finally {
    this.disabled = false;
  }
});

document.getElementById('sdWakeBtn')?.addEventListener('click', async function () {
  const key = activeSessionDrawerKey;
  if (!key) return;
  this.disabled = true;
  const msgEl = document.getElementById('sdActionMsg');
  try {
    const r = await api('/api/socialV2/wake', 'POST', { key, reason: 'admin' });
    const text = r.ok ? '✅ 已触发立即唤醒' : ('❌ ' + (r.error || '唤醒失败'));
    if (msgEl) { msgEl.textContent = text; msgEl.className = 'meta ' + (r.ok ? 'ok' : 'err'); }
    showConsoleToast(text);
    if (r.ok) {
      await refreshSessions();
      await loadSessionDrawerData(key);
    }
  } finally {
    this.disabled = false;
  }
});

document.getElementById('sdResetBtn')?.addEventListener('click', async function () {
  const key = activeSessionDrawerKey;
  if (!key) return;
  if (!(await uiConfirm(`确定彻底重置 ${key} 的会话映射？若只想清理膨胀上下文并保留衔接，请点「🧹 压缩上下文」。`))) return;
  this.disabled = true;
  try {
    const r = await api('/api/session/reset', 'POST', { key });
    showConsoleToast(r.ok ? '✅ 已重置会话' : ('❌ ' + (r.error || '重置失败')));
    if (r.ok) {
      closeSessionDetailDrawer();
      await refreshSessions();
    }
  } finally {
    this.disabled = false;
  }
});

document.getElementById('sdInitPromptSave')?.addEventListener('click', async function () {
  const key = activeSessionDrawerKey;
  const promptEl = document.getElementById('sdInitPromptText');
  const msgEl = document.getElementById('sdInitPromptMsg');
  if (!key || !promptEl) return;
  this.disabled = true;
  try {
    const r = await api('/api/socialV2/initial-prompt', 'POST', { key, text: promptEl.value });
    if (msgEl) {
      msgEl.textContent = r.ok ? (r.deleted ? '✅ 已清空' : `✅ 已保存 (${r.chars} 字)`) : ('❌ ' + (r.error || '保存失败'));
      msgEl.className = 'meta ' + (r.ok ? 'ok' : 'err');
    }
    if (r.ok) showConsoleToast(r.deleted ? '已清空初始提示词' : '✅ 初始提示词已保存');
  } finally {
    this.disabled = false;
  }
});

document.getElementById('sdInitPromptClear')?.addEventListener('click', async function () {
  const key = activeSessionDrawerKey;
  const promptEl = document.getElementById('sdInitPromptText');
  const msgEl = document.getElementById('sdInitPromptMsg');
  if (!key || !promptEl) return;
  if (!(await uiConfirm(`确定清空 ${key} 的初始提示词？`))) return;
  this.disabled = true;
  try {
    const r = await api('/api/socialV2/initial-prompt', 'POST', { key, delete: true });
    if (r.ok) {
      promptEl.value = '';
      if (msgEl) { msgEl.textContent = '✅ 已清空'; msgEl.className = 'meta ok'; }
      showConsoleToast('已清空初始提示词');
    } else if (msgEl) {
      msgEl.textContent = '❌ ' + (r.error || '清空失败');
      msgEl.className = 'meta err';
    }
  } finally {
    this.disabled = false;
  }
});

async function refreshPending() {
  const box = document.getElementById('pendingList');
  if (!box) return;
  try {
    const p = await api('/api/pending');
    const metricEl = document.getElementById('metricPending');
    const countEl = document.getElementById('pendingCount');
    if (metricEl) metricEl.textContent = p.pending.length;
    if (countEl) countEl.textContent = p.pending.length;
    if (!p.pending.length) { box.innerHTML = '<div class="empty-state"><strong>暂时没有待处理请求</strong><p>AI 的提问或工具审批会出现在这里，请前往对应 QQ 会话回复。</p></div>'; return; }
    let html = '<table><tr><th>会话</th><th>类型</th><th>详情</th></tr>';
    for (const x of p.pending) {
      const kind = x.kind === 'approval' ? '<span class="pill r">审批</span>' : '<span class="pill b">提问</span>';
      let detail = '';
      if (x.kind === 'approval') detail = `${esc(x.toolName)}${x.reason ? '：' + esc(x.reason) : ''}`;
      else if (x.questions) detail = x.questions.map(q => esc(q.question)).join(' / ');
      html += `<tr><td>${esc(x.key)}</td><td>${kind}</td><td>${detail}</td></tr>`;
    }
    box.innerHTML = html + '</table>';
  } catch {}
}

document.querySelectorAll('#modeRow button').forEach(b => b.addEventListener('click', async () => {
  if (b.disabled) return;
  await saveMode(b.dataset.mode);
}));
document.getElementById('closedPreset').addEventListener('change', async () => {
  // 切换预设立即保存（若当前是 closed-agent 则即时生效，否则供下次切换使用）
  const active = document.querySelector('#modeRow button.active');
  const mode = active ? active.dataset.mode : 'chat';
  await saveMode(mode);
});
document.getElementById('roleSet').addEventListener('click', async () => {
  await applyActiveRole(document.getElementById('roleInput').value.trim());
});
document.getElementById('roleClear').addEventListener('click', async () => {
  await applyActiveRole(null);
});

async function saveRoleEditorForm({ applyAfterSave = false } = {}) {
  const name = document.getElementById('newRoleName').value.trim();
  const content = document.getElementById('newRoleContent').value.trim();
  if (!name) { setRoleMsg('请先填人格名', false); return; }
  const editing = roleEditorState.mode === 'edit';
  const exists = roleCache.some((role) => role.name === name);
  if (editing && roleEditorState.name !== name) {
    const renamed = await api('/api/roles/rename', 'POST', { from: roleEditorState.name, to: name });
    if (!renamed.ok) { setRoleMsg('❌ ' + (renamed.error || '重命名失败'), false); return; }
  }
  const endpoint = editing || exists ? '/api/roles/update' : '/api/roles/create';
  const r = await api(endpoint, 'POST', { name, content });
  if (!r.ok) {
    setRoleMsg('❌ ' + (r.error || '保存失败'), false);
    showConsoleToast('❌ ' + (r.error || '保存失败'));
    return;
  }
  roleEditorState = { mode: 'edit', name };
  updateRoleEditorWarnings();
  if ((r.warnings || []).length) {
    const warnEl = document.getElementById('roleEditorWarnings');
    if (warnEl && !warnEl.textContent) warnEl.textContent = '⚠️ ' + r.warnings.join('；');
  }
  if (applyAfterSave) {
    await applyActiveRole(name);
    setRoleMsg(`✅ 已保存并启用「${name}」`, true);
  } else {
    setRoleMsg(`✅ 已保存「${name}」`, true);
    showConsoleToast(`✅ 已保存人格「${name}」`);
    await refreshRoles();
  }
  if (typeof loadRoleSnapshots === 'function') void loadRoleSnapshots(name);
}

document.getElementById('roleCreate').addEventListener('click', () => saveRoleEditorForm({ applyAfterSave: false }));
document.getElementById('roleSaveAndApply').addEventListener('click', () => saveRoleEditorForm({ applyAfterSave: true }));
document.getElementById('roleDuplicate').addEventListener('click', async () => {
  const source = document.getElementById('newRoleName').value.trim();
  const content = document.getElementById('newRoleContent').value.trim();
  const rawTarget = await uiPrompt('把当前内容另存为新的人格，请输入名称：', source ? source + '-副本' : '');
  const target = (rawTarget || '').trim();
  if (!target) return;
  const r = await api('/api/roles/create', 'POST', { name: target, content });
  if (!r.ok) { setRoleMsg('❌ ' + (r.error || '另存失败'), false); return; }
  document.getElementById('newRoleName').value = target;
  roleEditorState = { mode: 'edit', name: target };
  renderRoleEditor();
  setRoleMsg(`✅ 已另存为「${target}」`, true);
  showConsoleToast(`✅ 已另存为「${target}」`);
  refreshRoles();
});
document.getElementById('roleDelete').addEventListener('click', async () => {
  const name = document.getElementById('newRoleName').value.trim();
  if (!name) { setRoleMsg('请先选择或填写要删除的人格名', false); return; }
  if (!(await uiConfirm(`确定删除人格「${name}」？该操作不可撤销（roles/${name}.md）。`))) return;
  const r = await api('/api/roles/delete', 'POST', { name });
  if (!r.ok) { setRoleMsg('❌ ' + (r.error || '删除失败'), false); return; }
  resetRoleForm();
  const msg = r.clearedCurrent ? `已删除「${name}」，并停用了该人格` : `已删除「${name}」`;
  setRoleMsg(msg, true);
  showConsoleToast(msg);
  refreshRoles();
  refresh();
});
document.getElementById('roleFormReset').addEventListener('click', () => resetRoleForm());
document.getElementById('newRoleContent').addEventListener('input', updateRoleEditorWarnings);
document.getElementById('newRoleContent').addEventListener('scroll', syncRoleEditorBackdropScroll);

// ── 仿真提示词 ──────────────────────────────────────────────────────────────
document.getElementById('simPromptEdit').addEventListener('click', () => {
  setSimEditing(true);
  setSimMsg('编辑中：改完点「保存沙箱提示词」。保存前会自动备份到 state/preset-backups/。');
});
document.getElementById('simPromptCancel').addEventListener('click', () => {
  document.getElementById('simPromptText').value = simPromptOriginal;
  setSimEditing(false);
  setSimMsg('已放弃修改');
});
document.getElementById('simPromptPreset').addEventListener('change', async () => {
  await refreshSimPrompt();
  if (typeof window.animateSubPanel === 'function') {
    window.animateSubPanel(document.getElementById('simPromptText'));
  }
});
document.getElementById('simPromptSave').addEventListener('click', async () => {
  const content = document.getElementById('simPromptText').value;
  if (!(await uiConfirm('确定保存猫猫沙箱提示词（cat-workspace/AGENTS.md）？保存前会自动备份原文件，下一轮对话即生效。'))) return;
  setSimMsg('保存中…');
  const r = await api('/api/preset/sim-prompt', 'POST', { preset: simPromptPreset, content });
  if (!r.ok) { setSimMsg('❌ ' + (r.error || '保存失败'), false); return; }
  if (r.unchanged) {
    simPromptOriginal = content;
    setSimEditing(false);
    setSimMsg('内容没有变化，未重复写入文件', true);
    return;
  }
  simPromptOriginal = content;
  setSimEditing(false);
  setSimMsg('✅ 已保存猫猫沙箱提示词（下一轮生效）', true);
  showConsoleToast('✅ 沙箱提示词已保存');
  document.getElementById('simPromptWarnings').textContent = (r.warnings || []).length ? '⚠️ ' + r.warnings.join('；') : '';
  document.getElementById('simPromptStatus').textContent = `${r.status?.label || simPromptPreset} · ${content.length} 字符 · 已保存`;
});
document.getElementById('simPromptRestore').addEventListener('click', async () => {
  if (!(await uiConfirm('确定还原到上一次保存前的备份？当前改动会先自动备份。'))) return;
  const r = await api('/api/preset/sim-prompt/restore', 'POST', { preset: simPromptPreset });
  if (!r.ok) { setSimMsg('❌ ' + (r.error || '还原失败'), false); return; }
  setSimMsg(`✅ 已还原（${r.restoredFrom}）`, true);
  showConsoleToast('✅ 已还原上次备份');
  refreshSimPrompt();
});

// ── 人格注入上限 ────────────────────────────────────────────────────────────
document.getElementById('roleInjectMaxSave').addEventListener('click', async () => {
  const msg = document.getElementById('roleInjectMaxMsg');
  const value = Number(document.getElementById('roleInjectMax').value);
  if (!Number.isFinite(value) || value < 1000 || value > 20000) { msg.textContent = '请输入 1000~20000 之间的整数'; msg.className = 'meta err'; return; }
  const r = await api('/api/roles/limit', 'POST', { maxInjectChars: value });
  msg.textContent = r.ok ? `✅ 已设为 ${r.maxInjectChars} 字符，下一条消息生效` : ('❌ ' + (r.error || '保存失败'));
  msg.className = r.ok ? 'meta ok' : 'meta err';
  if (r.ok) {
    roleInjectMax = r.maxInjectChars;
    updateRoleEditorWarnings();
    refreshRoles();
  }
});

// ── 模型与思考强度保存 / 刷新 ───────────────────────────────────────────────
document.getElementById('dshModelRefresh').addEventListener('click', async function () {
  const msg = document.getElementById('dshEffortMsg');
  this.disabled = true;
  msg.textContent = '正在刷新模型列表…';
  msg.className = 'meta';
  try {
    const r = await refreshDshModel(true);
    if (typeof window.staggerRevealCards === 'function') {
      window.staggerRevealCards(
        document.querySelectorAll('#msModelGrid .ms-model-card, #msEffortTrack'),
        { baseDelay: 0, stepMs: 36, maxDelay: 380 }
      );
    }
    if (r && typeof showConsoleToast === 'function') {
      showConsoleToast(`已刷新模型列表（共 ${(r.models || []).length} 个）`);
    }
  } finally {
    this.disabled = false;
  }
});
document.getElementById('dshEffortSave').addEventListener('click', async function () {
  const modelSel = document.getElementById('dshModelSelect');
  const model = modelSel ? modelSel.value.trim() : '';
  const effort = document.getElementById('dshEffortSelect').value;
  const msg = document.getElementById('dshEffortMsg');
  this.disabled = true;
  msg.textContent = '保存中…';
  msg.className = 'meta';
  try {
    const payload = { reasoningEffort: effort };
    if (model) payload.model = model;
    const r = await api('/api/engine/model', 'POST', payload);
    const savedModel = r.model || model || '-';
    const savedEffort = r.reasoningEffort === 'none' ? '不指定（跟随模型）' : (r.reasoningEffort || effort);
    if (r.ok) {
      msg.textContent = `✅ 已切换为 ${savedModel} · 思考强度 ${savedEffort}，下一条消息生效`;
      msg.className = 'meta ok';
      updateLiveModelChip(savedModel, r.reasoningEffort || effort);
      if (typeof showConsoleToast === 'function') showConsoleToast(`模型已切换为 ${savedModel}`);
      await refreshDshModel(false, { keepMsg: true });
      pulseElementClass(document.getElementById('dshModelText'), 'is-ms-chip-pulse', 600);
      pulseElementClass(document.getElementById('msActiveEffortChip'), 'is-ms-chip-pulse', 600);
      refresh();
    } else {
      msg.textContent = '❌ ' + (r.error || '保存失败');
      msg.className = 'meta err';
    }
  } catch (error) {
    msg.textContent = '❌ ' + (error?.message ?? error);
    msg.className = 'meta err';
  } finally {
    this.disabled = false;
  }
});
document.getElementById('silentOn').addEventListener('click', async () => { await api('/api/role-mode', 'POST', { mode: 'silent' }); refresh(); });
document.getElementById('silentOff').addEventListener('click', async () => { await api('/api/role-mode', 'POST', { mode: 'active' }); refresh(); });
document.getElementById('tsSend').addEventListener('click', async () => {
  const r = await api('/api/test-send', 'POST', {
    kind: document.getElementById('tsKind').value,
    id: document.getElementById('tsId').value.trim(),
    message: document.getElementById('tsMsg').value
  });
  document.getElementById('tsMsg2').textContent = r.ok ? ('✅ 已发送 message_id=' + r.message_id) : ('❌ ' + (r.error || '失败'));
  document.getElementById('tsMsg2').className = r.ok ? 'meta ok' : 'meta err';
});
document.getElementById('restartBtn').addEventListener('click', async () => {
  if (!(await uiConfirm('确定重启桥接？'))) return;
  const r = await api('/api/restart', 'POST', {});
  document.getElementById('restartMsg').textContent = r.message || '正在重启…';
});
document.getElementById('clearWsBtn').addEventListener('click', async () => {
  if (!(await uiConfirm('确定清空整个「QQ 聊天」工作区？\n将归档全部 QQ 会话、清除所有上下文映射、清空活动日志。\n此操作不可撤销。'))) return;
  const r = await api('/api/workspace/reset', 'POST', {});
  document.getElementById('clearWsMsg').textContent = r.ok ? (`✅ 已归档 ${r.archivedCount} 个会话，工作区已清空`) : ('❌ ' + (r.error || '失败'));
  document.getElementById('clearWsMsg').className = r.ok ? 'meta ok' : 'meta err';
  refreshSessions(); refresh();
});

// ── 语音库与语音发送（调试面板） ───────────────────────────────────────────
// 试发走 /api/voice/send（操作者通道，凭控制台令牌），与 CLI 同一条路径 ——
// 所以这里能验证「白名单 / 时长体积上限 / 限流 / 文件名审计」是不是真的生效。
let voiceEntries = [];
let voiceLibraryLoaded = false;
// 只在首次进入/手动刷新时拉取：语音库会逐个 ffprobe 探测时长，放进 3 秒轮询会白白压网关。
async function loadVoiceLibrary(force) {
  if (voiceLibraryLoaded && force !== true) return;
  const box = document.getElementById('voiceList');
  const msg = document.getElementById('voiceMsg');
  try {
    const r = await api('/api/voice/list?probe=1');
    voiceEntries = Array.isArray(r.voices) ? r.voices : [];
    voiceLibraryLoaded = true;
    if (!voiceEntries.length) {
      box.innerHTML = '语音库是空的：把音频文件放进 <code>audio/</code> 后点「刷新语音库」。';
      return;
    }
    const limits = r.limits || {};
    box.innerHTML = '共 ' + voiceEntries.length + ' 个（上限：' + (limits.maxSeconds || '?') + ' 秒 / '
      + Math.round((limits.maxBytes || 0) / 1024 / 1024) + ' MiB / ' + (limits.maxPerMinute || '?') + ' 每分钟）：<br>'
      + voiceEntries.map((v, i) => {
        const bad = v.ok === false;
        // v.name / v.error / v.detail 来自语音库的文件名与探测结果，属于**外部数据**：
        // 语音库目录里放一个名为 `x<img src=x onerror=...>.mp3` 的文件即可注入脚本
        // （CSP 允许 unsafe-inline，拦不住内联事件处理器）。所有插值都必须过 esc()。
        return '<label style="display:block;margin:2px 0">'
          + '<input type="radio" name="voicePick" value="' + i + '"' + (i === 0 ? ' checked' : '') + '> '
          + '<code>' + esc(v.name) + '</code> ' + (bad ? '❌ ' + esc(v.error || '不可用') : esc(v.detail || ''))
          + '</label>';
      }).join('');
  } catch (error) {
    box.textContent = '加载失败：' + (error && error.message ? error.message : error);
  }
  if (msg) msg.textContent = '';
}

async function sendVoiceFromConsole() {
  const msg = document.getElementById('voiceMsg');
  const target = document.getElementById('voiceSendTarget').value.trim();
  const dryRun = document.getElementById('voiceSendDryRun').checked;
  const pick = document.querySelector('input[name="voicePick"]:checked');
  if (!target) { msg.textContent = '❌ 请填发送目标（如 group:100005）'; msg.className = 'meta err'; return; }
  if (!pick) { msg.textContent = '❌ 先刷新语音库并选中一个音频'; msg.className = 'meta err'; return; }
  const entry = voiceEntries[Number(pick.value)];
  msg.textContent = '发送中…'; msg.className = 'meta';
  try {
    const r = await api('/api/voice/send', 'POST', { target, file: entry.name, dryRun });
    if (r.dryRun) {
      msg.textContent = '✅ 校验通过（未发送）：' + (r.detail || '');
      msg.className = 'meta ok';
    } else if (r.ok) {
      msg.textContent = '✅ 已发出 messageId=' + (r.messageId ?? '?')
        + (r.detail ? '（' + r.detail + '）' : '')
        + (r.verified ? '，已回读校验为语音段' : '，未能回读校验');
      msg.className = 'meta ok';
    } else {
      msg.textContent = '❌ ' + (r.error || '失败');
      msg.className = 'meta err';
    }
  } catch (error) {
    msg.textContent = '❌ ' + (error && error.message ? error.message : error);
    msg.className = 'meta err';
  }
}

