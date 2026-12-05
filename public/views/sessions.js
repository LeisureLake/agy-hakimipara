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

function fillContextGuardForm(cg) {
  if (!cg || typeof cg !== 'object') return;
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
}

async function refreshSessions() {
  try {
    const s = await api('/api/sessions');
    if (typeof applyLiveSessionNames === 'function' && Array.isArray(s?.sessions)) {
      const namePatch = {};
      for (const x of s.sessions) {
        if (x?.key && x?.displayName) namePatch[x.key] = x.displayName;
      }
      applyLiveSessionNames(namePatch);
    }
    const cg = s.contextGuard || { maxContextTokens: 80000, maxTurnsPerConv: 25 };
    if (!cgFormInitialized && s.contextGuard) fillContextGuardForm(s.contextGuard);
    const box = document.getElementById('sessionList');
    document.getElementById('metricSessions').textContent = s.sessions.length;
    if (!s.sessions.length) { box.innerHTML = '<div class="empty-state"><strong>还没有会话</strong><p>白名单中的群或好友发来消息后，会话会显示在这里。</p></div>'; return; }
    let html = '<table><tr><th>会话 / 名称</th><th>当前上下文水位</th><th>轮数 / 瘦身记录</th><th>类型</th><th>操作</th></tr>';
    for (const x of s.sessions) {
      const isBili = Boolean(x.bili) || x.key.startsWith('bili-');
      const isP = x.key.startsWith('private:');
      const type = isBili
        ? '<span class="pill b">B站</span>'
        : (isP ? '<span class="pill b">私聊</span>' : '<span class="pill g">群</span>');
      const ownerTag = x.owner ? ' <span class="pill r">管理员</span>' : '';
      const displayName = String(x.displayName || '').trim();
      const nickNote = (isP && x.remark && x.nickname && x.remark !== x.nickname)
        ? ` <span class="meta" style="font-size:12px">(${esc(x.nickname)})</span>`
        : '';
      const titleHtml = displayName
        ? `<strong>${esc(displayName)}</strong>${nickNote}${ownerTag}`
        : `<strong>${esc(x.key)}</strong>${ownerTag}`;
      const subHtml = displayName
        ? `${esc(x.key)} · <code>${esc(x.sessionId)}</code>`
        : `<code>${esc(x.sessionId)}</code>`;
      const compactLabel = displayName ? `${displayName} (${x.key})` : x.key;
      const ctx = x.context || {};
      const tok = Number(ctx.lastPromptTokens) || 0;
      const maxTok = Number(cg.maxContextTokens) || 80000;
      const overTok = maxTok > 0 && tok >= maxTok;
      const warnTok = !overTok && maxTok > 0 && tok >= maxTok * 0.75;
      const tokPillClass = overTok ? 'r' : (warnTok ? 'y' : (tok > 0 ? 'g' : 'b'));
      const tokBadge = `<span class="pill ${tokPillClass}">${esc(fmtCtxTokens(tok))} / ${esc(fmtCtxTokens(maxTok))}${overTok ? ' ⚠️超长' : ''}</span>`;
      const turnsInfo = `第 ${Number(ctx.convTurns) || 0}/${Number(cg.maxTurnsPerConv) || 25} 轮`
        + (ctx.rotationCount ? ` · <span class="meta ok">已瘦身 ${Number(ctx.rotationCount)} 次</span>` : '');
      html += `<tr><td>${titleHtml}<div class="meta" style="font-size:11px">${subHtml}</div></td><td>${tokBadge}</td><td>${turnsInfo}</td><td>${type}</td><td style="white-space:nowrap"><button class="small primary" data-compact-key="${esc(x.key)}" data-compact-label="${esc(compactLabel)}" title="归档旧长上下文，保留猫猫记忆、角色卡与近期前情">🧹 无损瘦身</button> <button class="small" data-reset-key="${esc(x.key)}">重置</button></td></tr>`;
    }
    box.innerHTML = html + '</table>';
    box.querySelectorAll('[data-compact-key]').forEach(btn => btn.addEventListener('click', async () => {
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
        } else {
          uiAlert('❌ ' + (r.error || '瘦身失败'));
        }
      } finally {
        btn.disabled = false;
      }
    }));
    box.querySelectorAll('[data-reset-key]').forEach(btn => btn.addEventListener('click', async () => {
      if (!(await uiConfirm('确定彻底重置该会话映射？若只想清理膨胀上下文并保留衔接，请点左侧「🧹 无损瘦身」。'))) return;
      const r = await api('/api/session/reset', 'POST', { key: btn.dataset.resetKey });
      uiAlert(r.ok ? '✅ 已重置会话' : ('❌ ' + (r.error || '失败')));
      refreshSessions();
    }));
  } catch {}
}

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

