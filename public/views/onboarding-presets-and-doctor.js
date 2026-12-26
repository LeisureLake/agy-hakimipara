function openV2PresetEditor({ mode = 'create', id = '', initialName = '' } = {}) {
  const bar = document.getElementById('v2PresetEditorBar');
  const label = document.getElementById('v2PresetEditorLabel');
  const input = document.getElementById('v2PresetNameInput');
  const confirmBtn = document.getElementById('v2PresetEditorConfirmBtn');
  if (!bar || !input) return;
  v2PresetEditorState = { mode, id: String(id || '') };
  const existingCount = Array.isArray(v2CustomPresetsCache) ? v2CustomPresetsCache.length : 0;
  if (mode === 'rename') {
    if (label) label.textContent = '重命名预设：';
    if (confirmBtn) confirmBtn.textContent = '确认改名';
    input.value = initialName || '';
  } else {
    if (label) label.textContent = '另存当前设置为预设：';
    if (confirmBtn) confirmBtn.textContent = '保存预设';
    input.value = initialName || `场景预设 ${existingCount + 1}`;
  }
  bar.hidden = false;
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

function closeV2PresetEditor() {
  const bar = document.getElementById('v2PresetEditorBar');
  if (bar) bar.hidden = true;
}

async function saveV2CustomPreset({
  silent = false,
  id = '',
  name = '',
  createNew = false,
  setActive = true,
} = {}) {
  try {
    if (!silent && typeof v2Dirty !== 'undefined' && v2Dirty.size > 0 && typeof saveV2Config === 'function') {
      await saveV2Config({ preserveActivePreset: true });
    }
    const payload = { action: 'save', setActive };
    if (id) payload.id = id;
    if (name) payload.name = name;
    if (createNew) payload.createNew = true;
    const r = await api('/api/socialV2/custom-preset', 'POST', payload);
    if (r && r.ok) {
      if (typeof renderV2CustomPresetsList === 'function') {
        renderV2CustomPresetsList(r.customPresets, r.customPreset || null);
      } else if (typeof renderV2CustomPresetCard === 'function') {
        renderV2CustomPresetCard(r.customPreset || null, r.customPresets);
      }
      if (typeof syncV2PresetCards === 'function' && !silent && setActive) {
        syncV2PresetCards(r.activePreset || (r.preset?.id ? `custom:${r.preset.id}` : 'custom'));
      }
      if (!silent) {
        const savedName = r.preset?.name || name || '自定义预设';
        const v2Msg = document.getElementById('v2EcoPresetMsg');
        if (v2Msg) {
          v2Msg.textContent = createNew
            ? `✅ 已新建并启用场景预设「${savedName}」（日常微调设置不会覆盖它）`
            : `✅ 已用当前页面设置更新预设「${savedName}」`;
          v2Msg.className = 'meta ok';
        }
        showConsoleToast(createNew ? `✅ 已保存新预设「${savedName}」` : `✅ 已更新预设「${savedName}」`);
      }
      return true;
    }
    if (!silent) showConsoleToast('❌ 保存场景预设失败：' + (r?.error || '未知错误'));
  } catch (err) {
    if (!silent) showConsoleToast('❌ 保存场景预设失败：' + (err?.message ?? err));
  }
  return false;
}

async function applyV2CustomPresetById(customId = '') {
  if (v2PresetApplying) return;
  v2PresetApplying = true;
  if (typeof syncV2PresetCards === 'function') {
    syncV2PresetCards(customId ? `custom:${customId}` : 'custom');
  }
  try {
    const payload = { action: 'apply', forceSyncSessions: true };
    if (customId) payload.id = customId;
    const r = await api('/api/socialV2/custom-preset', 'POST', payload);
    if (r && r.ok) {
      if (typeof loadV2Config === 'function') await loadV2Config();
      if (typeof v2Dirty !== 'undefined' && typeof syncV2SaveBar === 'function') {
        v2Dirty.clear();
        syncV2SaveBar();
      }
      if (typeof renderV2WakeMonitor === 'function') void renderV2WakeMonitor();
      if (typeof refreshSlang === 'function') void Promise.resolve(refreshSlang()).catch(() => {});
      if (typeof refreshV2HubSlangCfg === 'function') void Promise.resolve(refreshV2HubSlangCfg()).catch(() => {});
      void Promise.resolve(refresh()).catch(() => {});
      const activeKey = r.activePreset || (customId ? `custom:${customId}` : 'custom');
      if (typeof syncV2PresetCards === 'function') syncV2PresetCards(activeKey);
      if (typeof updateV2PromptOverheadCard === 'function') updateV2PromptOverheadCard();
      const appliedName = r.preset?.name || '自定义预设';
      const syncHint = r.forceSyncedCount ? `（已刷新 ${r.forceSyncedCount} 个存量会话）` : '';
      const v2Msg = document.getElementById('v2EcoPresetMsg');
      if (v2Msg) {
        v2Msg.textContent = `✅ 已切换至预设「${appliedName}」${syncHint}`;
        v2Msg.className = 'meta ok';
      }
      showConsoleToast(`✅ 已切换至「${appliedName}」${syncHint}`);
    } else {
      if (typeof loadV2Config === 'function') await loadV2Config();
      showConsoleToast('❌ 切换预设失败：' + (r?.error || '未知错误'));
    }
  } catch (err) {
    if (typeof loadV2Config === 'function') await loadV2Config();
    showConsoleToast('❌ 切换预设失败：' + (err?.message ?? err));
  } finally {
    v2PresetApplying = false;
  }
}

async function renameV2CustomPresetById(customId, nextName) {
  const trimmed = String(nextName || '').trim();
  if (!customId || !trimmed) {
    showConsoleToast('请输入预设名称');
    return false;
  }
  try {
    const r = await api('/api/socialV2/custom-preset', 'POST', { action: 'rename', id: customId, name: trimmed });
    if (r && r.ok) {
      if (typeof renderV2CustomPresetsList === 'function') {
        renderV2CustomPresetsList(r.customPresets, r.customPreset || null);
      }
      if (typeof syncV2PresetCards === 'function') {
        syncV2PresetCards(r.activePreset || '');
      }
      showConsoleToast(`✅ 已重命名为「${r.preset?.name || trimmed}」`);
      return true;
    }
    showConsoleToast('❌ 重命名失败：' + (r?.error || '未知错误'));
  } catch (err) {
    showConsoleToast('❌ 重命名失败：' + (err?.message ?? err));
  }
  return false;
}

async function deleteV2CustomPresetById(customId) {
  if (!customId) return false;
  try {
    const r = await api('/api/socialV2/custom-preset', 'POST', { action: 'delete', id: customId });
    if (r && r.ok) {
      if (typeof renderV2CustomPresetsList === 'function') {
        renderV2CustomPresetsList(r.customPresets, r.customPreset || null);
      }
      if (typeof syncV2PresetCards === 'function') {
        syncV2PresetCards(r.activePreset || '');
      }
      const v2Msg = document.getElementById('v2EcoPresetMsg');
      if (v2Msg) {
        v2Msg.textContent = '🗑️ 已删除该自定义场景预设';
        v2Msg.className = 'meta';
      }
      showConsoleToast('🗑️ 已删除自定义预设');
      return true;
    }
    showConsoleToast('❌ 删除预设失败：' + (r?.error || '未知错误'));
  } catch (err) {
    showConsoleToast('❌ 删除预设失败：' + (err?.message ?? err));
  }
  return false;
}

async function submitV2PresetEditor() {
  const input = document.getElementById('v2PresetNameInput');
  const name = String(input?.value || '').trim();
  if (!name) {
    showConsoleToast('请先输入场景预设名称');
    input?.focus();
    return;
  }
  let ok = false;
  if (v2PresetEditorState.mode === 'rename' && v2PresetEditorState.id) {
    ok = await renameV2CustomPresetById(v2PresetEditorState.id, name);
  } else {
    ok = await saveV2CustomPreset({ silent: false, name, createNew: true, setActive: true });
  }
  if (ok) closeV2PresetEditor();
}

async function applyV2WakeEcoPreset(presetId) {
  if (v2PresetApplying) return;
  if (presetId === 'custom') {
    const customCardEl = document.getElementById('v2CustomPresetCard');
    const hasAny = (typeof v2CustomPresetsCache !== 'undefined' && Array.isArray(v2CustomPresetsCache) && v2CustomPresetsCache.length > 0)
      || (typeof v2CustomPresetCache !== 'undefined' && Boolean(v2CustomPresetCache));
    if (!hasAny || customCardEl?.dataset?.manualTuning === '1') {
      openV2PresetEditor({ mode: 'create' });
      return;
    }
    const firstId = (Array.isArray(v2CustomPresetsCache) && v2CustomPresetsCache[0]?.id) || '';
    await applyV2CustomPresetById(firstId);
    return;
  }
  const presets = {
    eco: {
      label: '🛡️ 极致省流档（推荐）',
      disableSlang: true,
      sticker: {
        enabled: true,
        includeInPrompt: false,
        sendProbability: 1,
      },
      smartChime: {
        chimeProbability: 0,
      },
      wake: {
        defaultMode: 'diving',
        preSleepWaitEnabled: false,
        recommendedDefaultInfinite: true,
        recommendedProbability: 0,
        recommendedAtMention: true,
        recommendedNameMention: true,
        recommendedQuestion: false,
        recommendedPoke: true,
        maxWakePerMinute: 1,
        maxWakePerHour: 10,
      },
      proactive: {
        enabled: false,
        ownerPrivateEnabled: false,
      },
      send: {
        maxSendPerMinute: 12,
        maxSendPerHour: 90,
      },
    },
    balanced: {
      label: '⚖️ 均衡群友档',
      disableSlang: true,
      sticker: {
        enabled: true,
        includeInPrompt: true,
        sendProbability: 1,
      },
      smartChime: {
        chimeProbability: 0.1,
      },
      wake: {
        defaultMode: 'diving',
        preSleepWaitEnabled: false,
        recommendedDefaultInfinite: true,
        recommendedProbability: 0.03,
        recommendedAtMention: true,
        recommendedNameMention: true,
        recommendedQuestion: false,
        recommendedPoke: true,
        maxWakePerMinute: 1,
        maxWakePerHour: 15,
      },
      proactive: {
        enabled: false,
        ownerPrivateEnabled: false,
      },
      send: {
        maxSendPerMinute: 20,
        maxSendPerHour: 150,
      },
    },
    lively: {
      label: '🔥 活跃群聊档（互动 + 控耗）',
      disableSlang: false,
      enableSlang: true,
      sticker: {
        enabled: true,
        includeInPrompt: true,
        sendProbability: 1,
      },
      smartChime: {
        chimeProbability: 0.2,
      },
      wake: {
        defaultMode: 'diving',
        preSleepWaitEnabled: false,
        recommendedDefaultInfinite: true,
        recommendedProbability: 0.05,
        recommendedAtMention: true,
        recommendedNameMention: true,
        recommendedQuestion: true,
        recommendedPoke: true,
        maxWakePerMinute: 2,
        maxWakePerHour: 20,
      },
      proactive: {
        enabled: true,
        ownerPrivateEnabled: true,
        probability: 0.2,
      },
      send: {
        maxSendPerMinute: 28,
        maxSendPerHour: 210,
      },
    },
    full: {
      label: '🚀 全功能完整模式',
      disableSlang: false,
      enableSlang: true,
      enableAllTools: true,
      provideRecommendations: true,
      sticker: {
        enabled: true,
        includeInPrompt: true,
        sendProbability: 1,
      },
      smartChime: {
        chimeProbability: 0.3,
      },
      wake: {
        defaultMode: 'diving',
        preSleepWaitEnabled: true,
        recommendedDefaultInfinite: true,
        recommendedProbability: 0.08,
        recommendedAtMention: true,
        recommendedNameMention: true,
        recommendedQuestion: true,
        recommendedPoke: true,
        maxWakePerMinute: 3,
        maxWakePerHour: 30,
      },
      proactive: {
        enabled: true,
        ownerPrivateEnabled: true,
        probability: 0.35,
      },
      send: {
        maxSendPerMinute: 36,
        maxSendPerHour: 280,
      },
    },
  };
  const chosen = presets[presetId];
  if (!chosen) return;
  if (typeof window !== 'undefined') {
    window.__cancelWakeSlidersAutoSave?.();
    window.__cancelScopedV2AutoSave?.();
    window.__lgSliderEngine?.releaseAll?.({ resetNativeDrag: true });
    if (document.activeElement?.matches?.('input[type="range"].lg-slider')) {
      try { document.activeElement.blur(); } catch {}
    }
  }
  v2PresetApplying = true;
  if (typeof syncV2PresetCards === 'function') {
    syncV2PresetCards(presetId);
  }
  try {
    let autoBackedUp = false;
    let hasExistingCustom = (typeof v2CustomPresetsCache !== 'undefined' && Array.isArray(v2CustomPresetsCache) && v2CustomPresetsCache.length > 0)
      || (typeof v2CustomPresetCache !== 'undefined' && Boolean(v2CustomPresetCache));
    if (!hasExistingCustom && (typeof v2ConfigLoadedOnce === 'undefined' || !v2ConfigLoadedOnce)) {
      try {
        const probe = await api('/api/socialV2/config');
        const probeList = probe?.config?.customPresets;
        if ((Array.isArray(probeList) && probeList.length > 0) || probe?.config?.customPreset) {
          hasExistingCustom = true;
          if (typeof renderV2CustomPresetsList === 'function') {
            renderV2CustomPresetsList(probeList, probe?.config?.customPreset || null);
          }
        }
      } catch {}
    }
    if (!hasExistingCustom) {
      autoBackedUp = await saveV2CustomPreset({ silent: true, name: '初始备份', createNew: true, setActive: false });
    }
    if (lastKnownStatus && lastKnownStatus.mode !== 'reserved2' && (presetId === 'eco' || presetId === 'full')) {
      await api('/api/mode', 'POST', { mode: 'reserved2' });
    }
    // 黑话开关走 /api/slang/config（/api/slang 的 POST 是「新增词条」接口，传 enabled 会被当成空词条拒绝）。
    // 省流档只关后台学习与联网研究，保留已确认词库注入，避免误伤你手动维护的黑话。
    if (chosen.disableSlang) {
      try { await api('/api/slang/config', 'POST', { autoExtract: false, autoResearch: false, autoConfirm: false }); } catch {}
    } else if (chosen.enableSlang) {
      try { await api('/api/slang/config', 'POST', { enabled: true, autoExtract: true, autoResearch: true, autoConfirm: true }); } catch {}
    }
    const ecoHintText = '推荐一步省流收尾：发言时在 qq_send_message 中直接传入 throughSeq（及可选 stickerId）一步完成回复与已读收尾；不发言则直接调用 qq_mark_read(throughSeq) 结束回合。潜水建议设 infinite: true，保留 @/名字/关键词/拍一拍唤醒。';
    const payload = {
      enabled: true,
      activePreset: presetId,
      wake: { ...chosen.wake, recommendedHint: ecoHintText },
      proactive: chosen.proactive,
      forceSyncSessions: true,
    };
    if (chosen.provideRecommendations !== undefined) {
      payload.provideRecommendations = chosen.provideRecommendations;
    }
    if (chosen.sticker) {
      payload.sticker = chosen.sticker;
    }
    if (chosen.smartChime) {
      payload.smartChime = chosen.smartChime;
    }
    // 颜文字开关在「人设与性格」页独立维护，切换内置场景预设时不覆盖用户偏好
    if (chosen.send) {
      payload.send = chosen.send;
    }
    if (chosen.enableAllTools) {
      const tools = {};
      document.querySelectorAll('[data-v2-tool]').forEach((el) => {
        const k = el.dataset.v2Tool;
        if (!k) return;
        if (k === 'setStickerRemark') tools[k] = false;
        else if (k === 'sendVoice') tools[k] = Boolean(el.checked);
        else tools[k] = true;
      });
      if (Object.keys(tools).length) payload.tools = tools;
    }
    const r = await api('/api/socialV2/config', 'POST', payload);
    if (r && r.ok) {
      if (typeof loadV2Config === 'function') await loadV2Config();
      if (typeof v2Dirty !== 'undefined' && typeof syncV2SaveBar === 'function') {
        v2Dirty.clear();
        syncV2SaveBar();
      }
      if (typeof renderV2WakeMonitor === 'function') void renderV2WakeMonitor();
      if (typeof refreshSlang === 'function') void Promise.resolve(refreshSlang()).catch(() => {});
      if (typeof refreshV2HubSlangCfg === 'function') void Promise.resolve(refreshV2HubSlangCfg()).catch(() => {});
      void Promise.resolve(refresh()).catch(() => {});
      if (typeof syncV2PresetCards === 'function') {
        syncV2PresetCards(presetId);
      } else {
        document.querySelectorAll('[data-v2-eco-preset]').forEach((btn) => {
          const on = btn.dataset.v2EcoPreset === presetId;
          btn.classList.toggle('primary', on);
          btn.classList.toggle('is-active', on);
          const act = btn.querySelector('.v2-preset-action');
          if (act) act.textContent = on ? '当前生效' : '切换';
        });
      }
      if (typeof updateV2PromptOverheadCard === 'function') updateV2PromptOverheadCard();
      const actionSummary = chosen.enableSlang
        ? '已开启全套工具、5 分钟蹲守与后台黑话'
        : (chosen.disableSlang ? '已同步关闭 5 分钟蹲守、后台黑话' : '已同步关闭 5 分钟蹲守');
      const syncHint = r.forceSyncedCount
        ? `（${actionSummary}，并刷新 ${r.forceSyncedCount} 个存量会话${autoBackedUp ? '；原配置已自动备份至自定义' : ''}）`
        : `（${actionSummary}${autoBackedUp ? '；原配置已自动备份至自定义' : ''}）`;
      const v2Msg = document.getElementById('v2EcoPresetMsg');
      if (v2Msg) {
        v2Msg.textContent = `✅ 已切换至 ${chosen.label}${syncHint}`;
        v2Msg.className = 'meta ok';
      }
      showConsoleToast(`✅ 已启用 ${chosen.label}${syncHint}`);
    } else {
      if (typeof loadV2Config === 'function') await loadV2Config();
      showConsoleToast('❌ 应用预设失败：' + (r?.error || '未知错误'));
    }
  } catch (err) {
    if (typeof loadV2Config === 'function') await loadV2Config();
    showConsoleToast('❌ 应用预设失败：' + (err?.message ?? err));
  } finally {
    v2PresetApplying = false;
  }
}

document.getElementById('obApplyEcoPresetBtn')?.addEventListener('click', () => applyV2WakeEcoPreset('eco'));
document.getElementById('v2SaveCustomPresetBtn')?.addEventListener('click', () => openV2PresetEditor({ mode: 'create' }));
document.getElementById('v2PresetEditorConfirmBtn')?.addEventListener('click', () => { void submitV2PresetEditor(); });
document.getElementById('v2PresetEditorCancelBtn')?.addEventListener('click', () => closeV2PresetEditor());
document.getElementById('v2PresetNameInput')?.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') {
    ev.preventDefault();
    void submitV2PresetEditor();
  } else if (ev.key === 'Escape') {
    ev.preventDefault();
    closeV2PresetEditor();
  }
});
document.querySelectorAll('[data-v2-eco-preset]').forEach((btn) => {
  btn.addEventListener('click', () => applyV2WakeEcoPreset(btn.dataset.v2EcoPreset));
});
document.getElementById('v2CustomPresetsList')?.addEventListener('click', (ev) => {
  const actEl = ev.target.closest('[data-v2-custom-act]');
  if (actEl) {
    ev.preventDefault();
    ev.stopPropagation();
    const act = actEl.dataset.v2CustomAct;
    const id = actEl.dataset.id || '';
    const found = (Array.isArray(v2CustomPresetsCache) ? v2CustomPresetsCache : []).find((p) => p.id === id);
    if (act === 'overwrite') {
      void saveV2CustomPreset({ silent: false, id, name: found?.name || '', createNew: false, setActive: true });
    } else if (act === 'rename') {
      openV2PresetEditor({ mode: 'rename', id, initialName: found?.name || '' });
    } else if (act === 'delete') {
      if (v2PresetDeleteArmedId !== id) {
        v2PresetDeleteArmedId = id;
        actEl.textContent = '确认?';
        actEl.classList.add('is-confirming');
        if (v2PresetDeleteArmedTimer) clearTimeout(v2PresetDeleteArmedTimer);
        v2PresetDeleteArmedTimer = setTimeout(() => {
          if (v2PresetDeleteArmedId === id) v2PresetDeleteArmedId = '';
          if (actEl.isConnected) {
            actEl.textContent = '×';
            actEl.classList.remove('is-confirming');
          }
        }, 3000);
        return;
      }
      if (v2PresetDeleteArmedTimer) clearTimeout(v2PresetDeleteArmedTimer);
      v2PresetDeleteArmedId = '';
      void deleteV2CustomPresetById(id);
    }
    return;
  }
  const cardBtn = ev.target.closest('[data-v2-custom-id]');
  if (cardBtn && cardBtn.dataset.v2CustomId) {
    void applyV2CustomPresetById(cardBtn.dataset.v2CustomId);
  }
});

let __v2WakeLastStatesResp = null;
let __v2WakeCurrentPage = 1;
const __v2WakeExpandedKeys = new Set();

function ensureV2WakeToolbarBound() {
  const panel = document.getElementById('v2WakeMonitorPanel');
  if (!panel || panel.__v2WakeToolbarBound) return;
  panel.__v2WakeToolbarBound = true;
  document.getElementById('v2WakeSearchInput')?.addEventListener('input', () => { __v2WakeCurrentPage = 1; void renderV2WakeMonitor({ useCache: true }); });
  for (const id of ['v2WakeScopeSelect', 'v2WakeSortSelect', 'v2WakePageSize']) {
    document.getElementById(id)?.addEventListener('change', () => { __v2WakeCurrentPage = 1; void renderV2WakeMonitor({ useCache: true }); });
  }
  document.getElementById('v2WakeFoldAllBtn')?.addEventListener('click', () => {
    const listEl = document.getElementById('v2WakeMonitorList');
    const keys = [...(listEl?.querySelectorAll('[data-wake-card-key]') || [])].map((el) => el.dataset.wakeCardKey).filter(Boolean);
    if (!keys.length) return;
    const allOpen = keys.every((k) => __v2WakeExpandedKeys.has(k));
    for (const k of keys) { if (allOpen) __v2WakeExpandedKeys.delete(k); else __v2WakeExpandedKeys.add(k); }
    void renderV2WakeMonitor({ useCache: true });
  });
}

async function renderV2WakeMonitor({ useCache = false } = {}) {
  const listEl = document.getElementById('v2WakeMonitorList');
  const sumEl = document.getElementById('v2WakeMonitorSummary');
  const pagerEl = document.getElementById('v2WakePager');
  const foldAllBtn = document.getElementById('v2WakeFoldAllBtn');
  if (!listEl) return;
  ensureV2WakeToolbarBound();
  try {
    if (!window.__msCatalogLoaded && typeof refreshDshModel === 'function') {
      try { await refreshDshModel(false, { keepMsg: true }); } catch {}
    }
    const r = (useCache && __v2WakeLastStatesResp?.ok) ? __v2WakeLastStatesResp : await api('/api/socialV2/states');
    if (!r || !r.ok) {
      listEl.innerHTML = `<div class="meta err">读取失败：${esc(r?.error || '未知错误')}</div>`;
      if (pagerEl) pagerEl.hidden = true;
      return;
    }
    __v2WakeLastStatesResp = r;
    if (r.globalModel && typeof msGlobalModelState === 'object') {
      if (r.globalModel.model) msGlobalModelState.model = String(r.globalModel.model);
      if (r.globalModel.effort) msGlobalModelState.effort = String(r.globalModel.effort);
    }
    if (r.sessionModelOverrides && typeof r.sessionModelOverrides === 'object' && typeof msSessionModelOverrides !== 'undefined') {
      msSessionModelOverrides = r.sessionModelOverrides;
      if (typeof renderModelScopeSidebar === 'function') renderModelScopeSidebar();
      if (typeof selectModelStudioScope === 'function' && typeof msSelectedScopeKey === 'string') {
        selectModelStudioScope(msSelectedScopeKey, { animate: false });
      }
    }
    const allConvs = Array.isArray(r.conversations) ? r.conversations : [];
    const lim = r.limits || {};
    const maxHour = Number(lim.maxWakePerHour) || 0;
    const recProb = Number(lim.recommendedProbability ?? 0.05);
    const isGroupWakeKey = (k) => /^(?:(?:qq|wechat):)?group:/.test(String(k || ''));
    const getName = (k, c = null) => {
      if (c && c.displayName) return String(c.displayName);
      return typeof getLiveSessionDisplayName === 'function' ? String(getLiveSessionDisplayName(k) || '') : '';
    };
    const scopeVal = document.getElementById('v2WakeScopeSelect')?.value || 'allowed_groups';
    const sortVal = document.getElementById('v2WakeSortSelect')?.value || 'wakes_desc';
    const pageSize = Math.max(5, Math.min(100, Number(document.getElementById('v2WakePageSize')?.value) || 10));
    const searchQ = String(document.getElementById('v2WakeSearchInput')?.value || '').trim().toLowerCase();
    const convs = allConvs.filter((c) => {
      const isGrp = isGroupWakeKey(c.key);
      const permitted = c.isAllowed !== false;
      if (scopeVal === 'allowed_groups' && (!isGrp || !permitted)) return false;
      if (scopeVal === 'allowed_all' && !permitted) return false;
      return !searchQ || `${getName(c.key, c)} ${c.rawId || ''} ${c.key}`.toLowerCase().includes(searchQ);
    });
    if (sumEl) {
      const gM = (r.groupAccessMode ?? r.accessMode) === 'blacklist' ? 'blacklist' : 'whitelist';
      const pM = (r.privateAccessMode ?? r.accessMode) === 'blacklist' ? 'blacklist' : 'whitelist';
      const modeNote = gM === pM ? (gM === 'blacklist' ? '黑名单模式' : '白名单模式') : `群${gM === 'blacklist' ? '黑名单' : '白名单'} / 私聊${pM === 'blacklist' ? '黑名单' : '白名单'}`;
      sumEl.textContent = `${modeNote} · 匹配 ${convs.length} / ${allConvs.length} 项 · 常规上限 ${maxHour ? `${maxHour} 次/时` : '不限'} · ${lim.lockAgentWakeOverride !== false ? '🔒 档位已锁定' : '🔓 允许猫自调'}`;
    }
    if (!convs.length) {
      listEl.innerHTML = allConvs.length ? '<div class="meta">当前筛选条件下没有匹配的会话（可切换上方准入范围或清空搜索词）。</div>' : '<div class="meta">暂无群聊/私聊唤醒状态记录，群里发一条消息后即在此实时显示。</div>';
      if (pagerEl) pagerEl.hidden = true;
      return;
    }
    const sessionOverrides = r.sessionWakeOverrides && typeof r.sessionWakeOverrides === 'object' ? r.sessionWakeOverrides : {};
    const presetBadgeMap = {
      at_only: '<span class="pill apple-badge-amber">🔕 仅 @ 唤醒</span>',
      eco: '<span class="pill">🌱 省流预设</span>',
      balanced: '<span class="pill">⚖️ 均衡预设</span>',
      lively: '<span class="pill b">🔥 活跃预设</span>',
    };
    const globalModelParts = typeof getModelDisplayParts === 'function'
      ? getModelDisplayParts(r.globalModel?.model || msGlobalModelState?.model || '', r.globalModel?.effort || msGlobalModelState?.effort || 'medium')
      : { cleanName: r.globalModel?.model || '默认模型', effort: r.globalModel?.effort || 'medium', effortTitle: r.globalModel?.effort || 'medium', summary: r.globalModel?.model || '默认模型' };
    const availableFamilies = Array.isArray(msFamilies) ? msFamilies : [];
    const effortDefsList = Array.isArray(MS_EFFORT_DEFS) ? MS_EFFORT_DEFS : [
      { id: 'low', title: '低 · Low' },
      { id: 'medium', title: '中 · Medium' },
      { id: 'high', title: '高 · High' },
      { id: 'xhigh', title: '极高 · XHigh' },
    ];
    convs.sort((a, b) => {
      const ag = isGroupWakeKey(a.key) ? 0 : 1;
      const bg = isGroupWakeKey(b.key) ? 0 : 1;
      if (ag !== bg) return ag - bg;
      if (sortVal === 'reply_desc') return (Number(b.lastAiReplyAt) || 0) - (Number(a.lastAiReplyAt) || 0);
      if (sortVal === 'prob_desc') {
        const diffP = (Number(b.wakeConfig?.triggers?.probability) || 0) - (Number(a.wakeConfig?.triggers?.probability) || 0);
        if (diffP !== 0) return diffP;
      }
      if (sortVal === 'name_asc') return (getName(a.key, a) || a.key).localeCompare(getName(b.key, b) || b.key, 'zh-CN');
      const diffW = (Number(b.wakesLastHour) || 0) - (Number(a.wakesLastHour) || 0);
      return diffW !== 0 ? diffW : ((Number(b.lastAiReplyAt) || 0) - (Number(a.lastAiReplyAt) || 0));
    });
    const totalPages = Math.max(1, Math.ceil(convs.length / pageSize));
    if (__v2WakeCurrentPage > totalPages) __v2WakeCurrentPage = totalPages;
    if (__v2WakeCurrentPage < 1) __v2WakeCurrentPage = 1;
    const startIdx = (__v2WakeCurrentPage - 1) * pageSize;
    const pageConvs = convs.slice(startIdx, startIdx + pageSize);
    if (foldAllBtn) {
      foldAllBtn.textContent = (pageConvs.length > 0 && pageConvs.every((c) => __v2WakeExpandedKeys.has(c.key))) ? '全部收起' : '全部展开';
    }
    if (pagerEl) {
      if (totalPages <= 1) { pagerEl.hidden = true; pagerEl.innerHTML = ''; }
      else {
        pagerEl.hidden = false;
        pagerEl.innerHTML = `<span class="meta">第 ${__v2WakeCurrentPage} / ${totalPages} 页（显示 ${startIdx + 1}–${startIdx + pageConvs.length}，共 ${convs.length} 项）</span><div style="display:flex;gap:6px"><button type="button" class="small" data-wake-page="prev"${__v2WakeCurrentPage <= 1 ? ' disabled' : ''}>上一页</button><button type="button" class="small" data-wake-page="next"${__v2WakeCurrentPage >= totalPages ? ' disabled' : ''}>下一页</button></div>`;
        pagerEl.querySelector('[data-wake-page="prev"]')?.addEventListener('click', () => { if (__v2WakeCurrentPage > 1) { __v2WakeCurrentPage -= 1; void renderV2WakeMonitor({ useCache: true }); } });
        pagerEl.querySelector('[data-wake-page="next"]')?.addEventListener('click', () => { if (__v2WakeCurrentPage < totalPages) { __v2WakeCurrentPage += 1; void renderV2WakeMonitor({ useCache: true }); } });
      }
    }
    listEl.innerHTML = pageConvs.map((c) => {
      const wc = c.wakeConfig || {};
      const tr = wc.triggers || {};
      const isGroup = isGroupWakeKey(c.key);
      const isOpen = __v2WakeExpandedKeys.has(c.key);
      const wakePreset = String(c.sessionWakePreset || sessionOverrides[c.key]?.preset || '').trim();
      const isActiveAll = wc.mode === 'active' || tr.anyMessage === true;
      const modePill = isActiveAll
        ? '<span class="pill r">活跃</span>'
        : '<span class="pill g">潜水</span>';
      const presetPill = isGroup && presetBadgeMap[wakePreset] ? presetBadgeMap[wakePreset] : '';
      const customGroupHour = Number(wc.maxWakePerHour) || 0;
      const effMaxHour = customGroupHour > 0 ? customGroupHour : maxHour;
      const usedHr = Number(c.wakesLastHour) || 0;
      const hitLimit = effMaxHour > 0 && usedHr >= effMaxHour;
      const quotaPill = effMaxHour > 0
        ? `<span class="pill ${hitLimit ? 'r' : 'b'}">${usedHr} / ${effMaxHour} 次·时${customGroupHour > 0 ? ' (单群)' : ''}${hitLimit ? ' · 常规已满(@仍可用)' : ''}</span>`
        : `<span class="pill b">本小时 ${usedHr} 次</span>`;
      const effModel = typeof getEffectiveModelForKey === 'function'
        ? getEffectiveModelForKey(c.key, c.modelOverride)
        : { isCustom: Boolean(c.modelOverride?.model), baseId: '', cleanName: globalModelParts.cleanName, effort: globalModelParts.effort, effortTitle: globalModelParts.effortTitle, summary: globalModelParts.summary };
      const modelPill = `<span class="pill ${effModel.isCustom ? 'b' : ''}" title="当前会话生效模型与思考强度">🤖 ${esc(effModel.summary)}${effModel.isCustom ? ' · 独立' : ' · 全局'}</span>`;
      const triggers = [];
      if (tr.atMention) triggers.push('@/引用');
      if (tr.nameMention) triggers.push('名字');
      if (tr.poke) triggers.push('拍一拍');
      if (Array.isArray(tr.keywords) && tr.keywords.length) triggers.push(`词×${tr.keywords.length}`);
      if (Number(tr.probability) > 0) triggers.push(`随机 ${Math.round(Number(tr.probability) * 100)}%`);
      if (tr.anyMessage) triggers.push('全部消息');
      const probPct = Math.min(30, Math.max(0, Math.round((Number(tr.probability) || 0) * 100)));
      const probZeroHint = isGroup ? `接话概率: ${Math.round((Number(tr.probability) || 0) * 100)}%` : '私聊每条必醒';

      const modelOptParts = [
        `<option value="__inherit__"${!effModel.isCustom ? ' selected' : ''}>跟随全局（${esc(globalModelParts.summary)}）</option>`,
      ];
      let matchedCustomFam = false;
      for (const fam of availableFamilies) {
        const sel = effModel.isCustom && effModel.baseId === fam.baseId;
        if (sel) matchedCustomFam = true;
        modelOptParts.push(`<option value="${esc(fam.baseId)}"${sel ? ' selected' : ''}>${esc(fam.cleanName)}</option>`);
      }
      if (effModel.isCustom && !matchedCustomFam && effModel.baseId) {
        modelOptParts.push(`<option value="${esc(effModel.baseId)}" selected>${esc(effModel.cleanName || effModel.baseId)}</option>`);
      }

      const activeFamObj = effModel.isCustom
        ? availableFamilies.find((f) => f.baseId === effModel.baseId) || null
        : null;
      const supportedEfforts = (activeFamObj && typeof getFamilySupportedEfforts === 'function')
        ? getFamilySupportedEfforts(activeFamObj)
        : ['low', 'medium', 'high', 'xhigh'];
      const effortOptParts = [];
      if (!effModel.isCustom) {
        effortOptParts.push(`<option value="${esc(globalModelParts.effort)}" selected>跟随全局（${esc(globalModelParts.effortTitle)}）</option>`);
      } else {
        for (const def of effortDefsList) {
          if (!supportedEfforts.includes(def.id)) continue;
          const sel = effModel.effort === def.id;
          effortOptParts.push(`<option value="${esc(def.id)}"${sel ? ' selected' : ''}>${esc(def.title)}</option>`);
        }
        if (!supportedEfforts.includes(effModel.effort)) {
          effortOptParts.push(`<option value="${esc(effModel.effort)}" selected>${esc(effModel.effort)}</option>`);
        }
      }

      const wakeModelBarHtml = `<div class="wake-group-tune wake-model-tune" style="margin-top:6px">`
        + `<div class="wake-group-tune-row" style="gap:8px;align-items:center">`
        + `<label style="margin:0;flex:0 0 88px;font-weight:600">🤖 本会话模型</label>`
        + `<select data-wake-model-select="${esc(c.key)}" data-prev-model="${esc(effModel.isCustom ? effModel.baseId : '__inherit__')}" style="flex:1;min-width:150px;padding:4px 8px;font-size:12px" aria-label="本会话模型">`
        + modelOptParts.join('')
        + `</select></div>`
        + `<div class="wake-group-tune-row" style="gap:8px;align-items:center">`
        + `<label style="margin:0;flex:0 0 88px;font-weight:600">🧠 思考强度</label>`
        + `<select data-wake-effort-select="${esc(c.key)}" data-prev-effort="${esc(effModel.effort)}"${effModel.isCustom ? '' : ' disabled'} style="flex:1;min-width:150px;padding:4px 8px;font-size:12px" aria-label="本会话思考强度">`
        + effortOptParts.join('')
        + `</select></div>`
        + `</div>`;

      const wakePresetBarHtml = isGroup
        ? `<div class="wake-group-tune" style="margin-top:8px">`
          + `<div class="wake-group-tune-row" style="gap:8px;align-items:center">`
          + `<label style="margin:0;flex:0 0 auto;font-weight:600">🎚️ 本群活跃度：</label>`
          + `<select data-group-wake-preset="${esc(c.key)}" data-prev-preset="${esc(wakePreset || 'inherit')}" style="flex:1;min-width:165px;padding:4px 8px;font-size:12px" aria-label="本群活跃度">`
          + `<option value="inherit"${!wakePreset ? ' selected' : ''}>跟随全局档位</option>`
          + `<option value="at_only"${wakePreset === 'at_only' ? ' selected' : ''}>🔕 仅 @ 唤醒（不随机插话、不主动冒泡）</option>`
          + `<option value="eco"${wakePreset === 'eco' ? ' selected' : ''}>🌱 省流潜水（约 3% · 10 次/时）</option>`
          + `<option value="balanced"${wakePreset === 'balanced' ? ' selected' : ''}>⚖️ 均衡默认（约 5% · 15 次/时）</option>`
          + `<option value="lively"${wakePreset === 'lively' ? ' selected' : ''}>🔥 活跃互动（约 12% · 25 次/时）</option>`
          + `</select></div>`
          + (wakePreset === 'at_only'
            ? `<div class="meta" style="margin-top:4px">已锁定为「仅 @ 唤醒」：仅在被直接 @ 或引用回复时触发，已关闭随机插话与主动冒泡。</div>`
            : '')
          + `</div>`
        : '';
      const customTuneHtml = isGroup && wakePreset !== 'at_only'
        ? `<div class="wake-group-tune">`
          + `<div class="wake-group-tune-row"><span style="flex:1">本群随机概率：<b data-group-prob-label="${esc(c.key)}" style="color:var(--accent)">${probPct}%</b></span><span class="meta">0%=仅@与叫名字 · 自动保存</span></div>`
          + `<input type="range" class="lg-slider" data-group-prob-slider="${esc(c.key)}" min="0" max="30" step="1" value="${probPct}" style="--pct:${(probPct / 30 * 100).toFixed(1)}%">`
          + `<div class="wake-group-tune-row"><label style="margin:0;flex:0 0 auto">本群小时上限</label><input type="number" data-group-hour-input="${esc(c.key)}" min="0" max="200" value="${customGroupHour || ''}" placeholder="跟随全局(${maxHour || '不限'})" style="width:118px;padding:4px 8px;font-size:12px"><span class="meta" data-group-save-status="${esc(c.key)}">已热生效</span><button type="button" class="small" data-group-save-wake="${esc(c.key)}" hidden>保存</button></div>`
          + `</div>`
        : '';
      const dn = getName(c.key, c);
      const accessPill = c.isAllowed === false ? '<span class="pill" style="opacity:.72">未准入</span>' : '';
      return `<div class="wake-monitor-item" data-wake-card-key="${esc(c.key)}">`
        + `<div class="wake-monitor-top" data-wake-toggle-fold="${esc(c.key)}" role="button" tabindex="0" aria-expanded="${isOpen ? 'true' : 'false'}" style="cursor:pointer;user-select:none" title="点击展开或收起单群配置">`
        + `<div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1"><span data-wake-fold-arrow style="font-size:12px;opacity:.75;width:12px;display:inline-block">${isOpen ? '▾' : '▸'}</span><strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(dn || c.key)}${dn ? `<span class="wm-key">${esc(c.key)}</span>` : ''}</strong><span class="meta" style="font-size:11px;white-space:nowrap">${esc(probZeroHint)}</span></div>`
        + `<div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center">${accessPill}${modePill}${presetPill}${quotaPill}${modelPill}</div></div>`
        + `<div class="wake-monitor-detail" data-wake-detail-body${isOpen ? '' : ' hidden'} style="margin-top:6px">`
        + `<div class="meta">触发：${esc(triggers.join(' / ') || '无')} · 上次唤醒：${esc(c.lastWakeReason || '无')}</div>`
        + wakeModelBarHtml
        + wakePresetBarHtml
        + customTuneHtml
        + `<div class="wake-monitor-actions">`
        + (isGroup && wakePreset !== 'at_only' ? `<button type="button" class="small" data-wake-reset-diving="${esc(c.key)}" data-wake-prob="${recProb}">切回潜水</button>` : '')
        + (isGroup ? `<button type="button" class="small" data-wake-open-detail="${esc(c.key)}">⚙️ 群详情</button>` : '')
        + `<button type="button" class="small" data-wake-reset-quota="${esc(c.key)}">清零计数</button>`
        + `</div></div></div>`;
    }).join('');
    listEl.querySelectorAll('[data-wake-toggle-fold]').forEach((head) => {
      const toggle = () => {
        const k = head.dataset.wakeToggleFold;
        if (!k) return;
        const detail = head.closest('[data-wake-card-key]')?.querySelector('[data-wake-detail-body]');
        const arrow = head.querySelector('[data-wake-fold-arrow]');
        const nextOpen = !__v2WakeExpandedKeys.has(k);
        if (nextOpen) __v2WakeExpandedKeys.add(k); else __v2WakeExpandedKeys.delete(k);
        head.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
        if (detail) detail.hidden = !nextOpen;
        if (arrow) arrow.textContent = nextOpen ? '▾' : '▸';
        if (foldAllBtn) foldAllBtn.textContent = (pageConvs.length > 0 && pageConvs.every((it) => __v2WakeExpandedKeys.has(it.key))) ? '全部收起' : '全部展开';
      };
      head.addEventListener('click', toggle);
      head.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); } });
    });

    listEl.querySelectorAll('[data-wake-model-select]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const key = sel.dataset.wakeModelSelect;
        const val = String(sel.value || '__inherit__').trim();
        const prev = sel.dataset.prevModel || '__inherit__';
        const effSel = [...listEl.querySelectorAll('[data-wake-effort-select]')].find((el) => el.dataset.wakeEffortSelect === key);
        sel.disabled = true;
        if (effSel) effSel.disabled = true;
        try {
          if (val === '__inherit__') {
            await saveSessionModelOverride(key, { inherit: true });
            showConsoleToast(`✅ 已将 ${key} 恢复跟随全局默认模型`);
          } else {
            const desiredEffort = effSel?.value || msGlobalModelState?.effort || 'medium';
            const resolved = typeof resolveModelFamilyRoute === 'function'
              ? resolveModelFamilyRoute(val, desiredEffort)
              : { modelId: val, effort: desiredEffort };
            await saveSessionModelOverride(key, { model: resolved.modelId, effort: resolved.effort });
            showConsoleToast(`✅ 已将 ${key} 模型切换为 ${resolved.modelId} (${resolved.effort})`);
          }
        } catch (err) {
          sel.value = prev;
          showConsoleToast('❌ 模型切换失败：' + (err?.message || err));
          void renderV2WakeMonitor();
        }
      });
    });

    listEl.querySelectorAll('[data-wake-effort-select]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const key = sel.dataset.wakeEffortSelect;
        const nextEffort = String(sel.value || 'medium').trim().toLowerCase();
        const prev = sel.dataset.prevEffort || 'medium';
        const modelSel = [...listEl.querySelectorAll('[data-wake-model-select]')].find((el) => el.dataset.wakeModelSelect === key);
        const baseId = String(modelSel?.value || '').trim();
        if (!baseId || baseId === '__inherit__') return;
        sel.disabled = true;
        if (modelSel) modelSel.disabled = true;
        try {
          const resolved = typeof resolveModelFamilyRoute === 'function'
            ? resolveModelFamilyRoute(baseId, nextEffort)
            : { modelId: baseId, effort: nextEffort };
          await saveSessionModelOverride(key, { model: resolved.modelId, effort: resolved.effort });
          showConsoleToast(`✅ 已将 ${key} 思考强度设为 ${resolved.effort}`);
        } catch (err) {
          sel.value = prev;
          showConsoleToast('❌ 思考强度切换失败：' + (err?.message || err));
          void renderV2WakeMonitor();
        }
      });
    });

    listEl.querySelectorAll('[data-group-wake-preset]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const key = sel.dataset.groupWakePreset;
        const preset = String(sel.value || 'inherit').trim() || 'inherit';
        const prev = sel.dataset.prevPreset || 'inherit';
        const labelMap = { inherit: '跟随全局档位', at_only: '🔕 仅 @ 唤醒', eco: '🌱 省流潜水', balanced: '⚖️ 均衡默认', lively: '🔥 活跃互动' };
        sel.disabled = true;
        try {
          const res = await api('/api/socialV2/session-wake', 'POST', { key, preset });
          if (res && res.ok) {
            showConsoleToast(`✅ 已将 ${key} 设为「${labelMap[preset] || preset}」`);
            if (typeof refreshSessions === 'function') void refreshSessions();
            void renderV2WakeMonitor();
          } else {
            sel.value = prev;
            showConsoleToast('❌ 切换失败：' + (res?.error || '未知错误'));
          }
        } catch (err) {
          sel.value = prev;
          showConsoleToast('❌ 切换失败：' + (err?.message || err));
        } finally {
          sel.disabled = false;
        }
      });
    });

    listEl.querySelectorAll('[data-wake-open-detail]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const key = btn.dataset.wakeOpenDetail;
        if (!key) return;
        if (typeof setConsolePage === 'function') setConsolePage('sessions', { focus: true });
        if (typeof refreshSessions === 'function') {
          try { await refreshSessions(); } catch {}
        }
        if (typeof openSessionDetailDrawer === 'function') {
          void openSessionDetailDrawer(key);
        }
      });
    });

    upgradeLgGlassSliders(listEl);
    const groupWakeTimers = new Map();
    const saveGroupWakeForKey = async (key) => {
      const sl = [...listEl.querySelectorAll('[data-group-prob-slider]')].find((el) => el.dataset.groupProbSlider === key);
      const hrInp = [...listEl.querySelectorAll('[data-group-hour-input]')].find((el) => el.dataset.groupHourInput === key);
      const stSpan = [...listEl.querySelectorAll('[data-group-save-status]')].find((el) => el.dataset.groupSaveStatus === key);
      const btn = [...listEl.querySelectorAll('[data-group-save-wake]')].find((el) => el.dataset.groupSaveWake === key);
      const prob = Number((Math.max(0, Math.min(30, Number(sl?.value) || 0)) / 100).toFixed(2));
      const rawHr = hrInp?.value?.trim() || '';
      const customHr = rawHr === '' ? 0 : Math.min(200, Math.max(0, Math.round(Number(rawHr) || 0)));
      if (btn) btn.disabled = true;
      if (stSpan) stSpan.textContent = '保存中…';
      try {
        const res = await api('/api/socialV2/wake-config', 'POST', {
          key,
          config: {
            mode: 'diving',
            maxWakePerHour: customHr,
            triggers: { anyMessage: false, probability: prob, atMention: true, nameMention: true, poke: true, question: false },
          },
        });
        if (res && res.ok) {
          if (stSpan) stSpan.textContent = '✅ 已保存';
          showConsoleToast(`✅ 已自动保存 ${key} 独立频率（${Math.round(prob * 100)}%${customHr > 0 ? `，上限 ${customHr} 次/时` : '，上限跟随全局'}）`);
          void renderV2WakeMonitor();
        } else {
          if (stSpan) stSpan.textContent = '❌ 失败';
          showConsoleToast('❌ 保存失败：' + (res?.error || '未知错误'));
        }
      } finally {
        if (btn) btn.disabled = false;
      }
    };
    const scheduleGroupWakeSave = (key, delayMs = 280) => {
      const prev = groupWakeTimers.get(key);
      if (prev) clearTimeout(prev);
      groupWakeTimers.set(key, setTimeout(() => {
        groupWakeTimers.delete(key);
        void saveGroupWakeForKey(key);
      }, delayMs));
    };

    listEl.querySelectorAll('[data-group-prob-slider]').forEach((sl) => {
      setLgSliderPct(sl);
      sl.addEventListener('input', () => {
        setLgSliderPct(sl);
        const lbl = [...listEl.querySelectorAll('[data-group-prob-label]')].find((el) => el.dataset.groupProbLabel === sl.dataset.groupProbSlider);
        if (lbl) lbl.textContent = `${sl.value}%`;
      });
      sl.addEventListener('change', () => scheduleGroupWakeSave(sl.dataset.groupProbSlider, 260));
    });
    listEl.querySelectorAll('[data-group-hour-input]').forEach((inp) => {
      inp.addEventListener('change', () => scheduleGroupWakeSave(inp.dataset.groupHourInput, 260));
    });
    listEl.querySelectorAll('[data-group-save-wake]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.groupSaveWake;
        const prev = groupWakeTimers.get(key);
        if (prev) { clearTimeout(prev); groupWakeTimers.delete(key); }
        void saveGroupWakeForKey(key);
      });
    });

    listEl.querySelectorAll('[data-wake-reset-diving]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const key = btn.dataset.wakeResetDiving;
        const prob = Number(btn.dataset.wakeProb ?? 0.05) || 0;
        const res = await api('/api/socialV2/wake-config', 'POST', {
          key,
          config: { mode: 'diving', triggers: { anyMessage: false, probability: prob, atMention: true, nameMention: true, poke: true, question: false } },
        });
        if (res && res.ok) {
          showConsoleToast(`🌙 已将 ${key} 强制切回省流潜水（概率 ${Math.round(prob * 100)}%）`);
          void renderV2WakeMonitor();
        } else {
          showConsoleToast('❌ 操作失败：' + (res?.error || '未知错误'));
        }
      });
    });

    listEl.querySelectorAll('[data-wake-reset-quota]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const key = btn.dataset.wakeResetQuota;
        const res = await api('/api/socialV2/wake-quota-reset', 'POST', { key });
        if (res && res.ok) {
          showConsoleToast(`↻ 已清零 ${key} 本小时唤醒计数`);
          void renderV2WakeMonitor();
        } else {
          showConsoleToast('❌ 清零失败：' + (res?.error || '未知错误'));
        }
      });
    });
  } catch (err) {
    listEl.innerHTML = `<div class="meta err">监控读取失败：${esc(err?.message ?? err)}</div>`;
  }
}

let lastDoctorReportCache = null;

function redactDoctorText(raw) {
  return String(raw || '')
    .replace(/\/Users\/[^/\s)]+/g, '~')
    .replace(/\/home\/[^/\s)]+/g, '~')
    .replace(/[A-Za-z]:\\Users\\[^\\\s)]+/g, '~');
}

async function triggerDoctorFix(fixAction, btnEl = null) {
  const orig = btnEl ? btnEl.textContent : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '修复中…';
  }
  try {
    const res = await api('/api/doctor/fix', 'POST', { action: fixAction });
    if (res?.ok) {
      showConsoleToast(`✅ ${res.message || '自愈操作已完成'}`);
      await runConsoleDoctor({ manual: false });
    } else {
      showConsoleToast('❌ 修复失败：' + (res?.error || '未知错误'));
    }
  } catch (err) {
    showConsoleToast('❌ 修复请求失败：' + (err?.message ?? err));
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = orig;
    }
  }
}

async function runConsoleDoctor({ manual = false } = {}) {
  const box = document.getElementById('doctorReportBox');
  const scoreBanner = document.getElementById('doctorScoreBanner');
  const btn = document.getElementById('runDoctorBtn');
  const timeEl = document.getElementById('doctorCheckedAt');
  if (!box) return;
  const origLabel = btn ? btn.textContent : '立即全面体检';
  if (btn) {
    btn.disabled = true;
    btn.textContent = '正在体检…';
  }
  if (manual) {
    box.innerHTML = '<div class="meta">正在逐项检测本机链路、端口冲突、沙箱隔离与客户端 MCP 状态…</div>';
  }
  try {
    const minSpin = manual ? new Promise((resolve) => setTimeout(resolve, 220)) : Promise.resolve();
    const [r] = await Promise.all([api('/api/doctor'), minSpin]);
    if (!r || !Array.isArray(r.checks)) {
      box.innerHTML = `<div class="meta err">体检接口异常：${esc(r?.error || '未知错误')}</div>`;
      if (manual) showConsoleToast('❌ 体检失败：' + (r?.error || '未知错误'));
      return;
    }
    lastDoctorReportCache = r;
    let okCount = 0;
    let warnCount = 0;
    let failCount = 0;
    for (const c of r.checks) {
      if (c.status === 'ok') okCount += 1;
      else if (c.status === 'warn') warnCount += 1;
      else failCount += 1;
    }
    const score = Number.isFinite(Number(r.score))
      ? Number(r.score)
      : Math.max(0, Math.round(((okCount + warnCount * 0.6) / Math.max(1, r.checks.length)) * 100));

    if (scoreBanner) {
      const scoreCls = failCount > 0 ? 'r' : (warnCount > 0 ? 'b' : 'g');
      const healthLabel = failCount > 0 ? '需处理异常' : (warnCount > 0 ? '运行良好（有优化建议）' : '全链路健康');
      const durText = Number.isFinite(Number(r.durationMs)) ? ` · 耗时 ${r.durationMs}ms` : '';
      scoreBanner.hidden = false;
      scoreBanner.innerHTML = `<div class="wake-monitor-top">`
        + `<div><strong>健康度评分：<span style="font-size:16px;color:var(--accent)">${score} / 100</span></strong>`
        + `<span class="meta" style="margin-left:8px">Node ${esc(r.nodeVersion || '')}${esc(durText)}</span></div>`
        + `<div style="display:flex;gap:6px;flex-wrap:wrap">`
        + `<span class="pill ${scoreCls}">${healthLabel}</span>`
        + `<span class="pill g">${okCount} 正常</span>`
        + (warnCount ? `<span class="pill b">${warnCount} 注意</span>` : '')
        + (failCount ? `<span class="pill r">${failCount} 异常</span>` : '')
        + `</div></div>`
        + `<div class="meta" style="margin-top:4px">${esc(r.summary || `已完成 ${r.checks.length} 项环境与架构体检`)}</div>`;
    }

    box.innerHTML = r.checks.map((c, idx) => {
      const pillCls = c.status === 'ok' ? 'g' : (c.status === 'warn' ? 'b' : 'r');
      const pillText = c.status === 'ok' ? '正常' : (c.status === 'warn' ? '注意' : '异常');
      const titleText = c.title || c.name || `检查项 #${idx + 1}`;
      const summaryText = c.detail || c.summary || '';
      const latBadge = Number.isFinite(Number(c.latencyMs)) && Number(c.latencyMs) > 0
        ? `<span class="pill">${Number(c.latencyMs)}ms</span>`
        : '';
      const qa = c.quickAction && typeof c.quickAction === 'object' ? c.quickAction : null;
      let actionHtml = '';
      if (qa && qa.type === 'fix' && qa.fixAction) {
        actionHtml = `<button type="button" class="small primary" data-doc-fix="${esc(qa.fixAction)}">${esc(qa.label || '一键修复')}</button>`;
      } else if (qa && qa.type === 'jump' && qa.page) {
        actionHtml = `<button type="button" class="small" data-doc-jump-page="${esc(qa.page)}" data-doc-jump-target="${esc(qa.target || '')}">${esc(qa.label || '前往设置')}</button>`;
      }
      return `<div class="wake-monitor-item">`
        + `<div class="wake-monitor-top"><strong>${esc(titleText)}</strong><div style="display:flex;gap:6px;align-items:center">${latBadge}${actionHtml}<span class="pill ${pillCls}">${pillText}</span></div></div>`
        + `<div class="meta">${esc(summaryText)}</div>`
        + (c.advice ? `<div class="meta" style="color:var(--accent);margin-top:3px">建议：${esc(c.advice)}</div>` : '')
        + `</div>`;
    }).join('');

    box.querySelectorAll('[data-doc-fix]').forEach((fixBtn) => {
      fixBtn.addEventListener('click', () => void triggerDoctorFix(fixBtn.dataset.docFix, fixBtn));
    });
    box.querySelectorAll('[data-doc-jump-page]').forEach((jmpBtn) => {
      jmpBtn.addEventListener('click', () => {
        const page = jmpBtn.dataset.docJumpPage;
        const target = jmpBtn.dataset.docJumpTarget;
        if (typeof setConsolePage === 'function' && page) {
          setConsolePage(page, { focus: true });
        }
        if (target) {
          setTimeout(() => {
            document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 80);
        }
      });
    });

    if (timeEl) {
      const nowStr = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      timeEl.textContent = `更新于 ${nowStr}（${score}分 · ${okCount}/${r.checks.length} 正常）`;
    }
    if (typeof window.staggerRevealCards === 'function') {
      window.staggerRevealCards(box.querySelectorAll('.wake-monitor-item'), { baseDelay: 15, stepMs: 28, maxDelay: 240 });
    }
    if (manual) {
      showConsoleToast(`${failCount ? '⚠️' : '✅'} 体检完成（${score}/100）：${okCount} 正常，${warnCount} 注意，${failCount} 异常`);
    }
  } catch (err) {
    box.innerHTML = `<div class="meta err">体检请求失败：${esc(err?.message ?? err)}</div>`;
    if (manual) showConsoleToast('❌ 体检请求失败：' + (err?.message ?? err));
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origLabel || '立即全面体检';
    }
  }
}
document.getElementById('runDoctorBtn')?.addEventListener('click', () => void runConsoleDoctor({ manual: true }));
document.getElementById('doctorAutoHealBtn')?.addEventListener('click', function () {
  void triggerDoctorFix('auto_heal', this);
});
document.getElementById('doctorCopyReportBtn')?.addEventListener('click', async () => {
  if (!lastDoctorReportCache || !Array.isArray(lastDoctorReportCache.checks)) {
    await runConsoleDoctor({ manual: false });
  }
  const rep = lastDoctorReportCache;
  if (!rep || !Array.isArray(rep.checks)) {
    showConsoleToast('⚠️ 暂无可复制的体检报告');
    return;
  }
  const lines = [
    `### AGY哈基米 · 环境与架构体检报告 (${rep.score ?? '-'} / 100)`,
    `- 时间：${rep.checkedAt || new Date().toISOString()} · Node ${rep.nodeVersion || ''} · 耗时 ${rep.durationMs ?? 0}ms`,
    `- 结论：${redactDoctorText(rep.summary || '')}`,
    '',
    ...rep.checks.map((c) => {
      const icon = c.status === 'ok' ? '✅' : (c.status === 'warn' ? '⚠️' : '❌');
      const adv = c.advice ? ` （建议：${redactDoctorText(c.advice)}）` : '';
      return `- ${icon} **${c.title || c.name}**：${redactDoctorText(c.detail || c.summary || '')}${adv}`;
    }),
  ];
  if (await copyTextWithFallback(lines.join('\n'))) {
    showConsoleToast('📋 已复制脱敏后的 Markdown 体检报告');
  } else {
    showConsoleToast('⚠️ 面板剪贴板受限，请重试');
  }
});
void runConsoleDoctor({ manual: false });

document.querySelectorAll('#obMcpAllowRulesList [data-copy-mcp-rule]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const rule = btn.getAttribute('data-copy-mcp-rule') || '';
    const msgEl = document.getElementById('obCopyMcpRulesMsg');
    const codeEl = btn.closest('.ob-copy-box')?.querySelector('.ob-mcp-rule-code');
    if (await copyTextWithFallback(rule)) {
      btn.textContent = '✅ 已复制';
      if (msgEl) {
        msgEl.textContent = `✅ 已复制 ${rule}，粘贴到 Antigravity 设置 → Permissions → MCP 添加为 Allow 即可。`;
        msgEl.className = 'meta ok';
      }
      showConsoleToast(`✅ 已复制 ${rule}`);
    } else {
      selectElementText(codeEl);
      if (msgEl) {
        msgEl.textContent = `⚠️ 面板剪贴板受限，已为你自动选中 ${rule}，直接按 Ctrl+C 复制即可。`;
        msgEl.className = 'meta err';
      }
      showConsoleToast(`已选中 ${rule}，请按 Ctrl+C 复制`);
    }
  });
});

document.getElementById('obCopyMcpRulesBtn')?.addEventListener('click', async () => {
  const rulesText = 'agy-hakimipara_onebot/*\nagy-hakimipara_onebot-host/*\nagy-hakimipara_web-search-safe/*';
  const msgEl = document.getElementById('obCopyMcpRulesMsg');
  if (await copyTextWithFallback(rulesText)) {
    if (msgEl) {
      msgEl.textContent = '✅ 已复制全部 3 条规则！请前往 Antigravity 设置 → Permissions → MCP 中逐条添加为 Allow。';
      msgEl.className = 'meta ok';
    }
    showConsoleToast('✅ 已复制 3 条客户端 MCP Allow 放行规则');
  } else {
    if (msgEl) {
      msgEl.textContent = '⚠️ 面板剪贴板受限，可点击上方各行「复制」按钮选中单条规则后按 Ctrl+C 复制。';
      msgEl.className = 'meta err';
    }
  }
});

document.getElementById('obMarkMcpDoneBtn')?.addEventListener('click', () => {
  const nextDone = !isObMcpAllowDone();
  setObMcpAllowDone(nextDone);
  renderObMcpChecklistItem();
  showConsoleToast(nextDone ? '✅ 已确认 MCP 放行规则（清单项已折叠）' : '已重新展开 MCP 放行规则');
});

async function saveOneBotLauncherConfig() {
  const msgEl = document.getElementById('obLauncherMsg');
  const body = {
    enabled: Boolean(document.getElementById('obLauncherEnabled')?.checked),
    autoRestart: Boolean(document.getElementById('obLauncherAutoRestart')?.checked),
    executablePath: document.getElementById('obLauncherPath')?.value?.trim() || '',
    args: document.getElementById('obLauncherArgs')?.value?.trim() || '',
    cwd: document.getElementById('obLauncherCwd')?.value?.trim() || '',
  };
  const r = await api('/api/onebot/launcher/config', 'POST', body);
  if (r?.ok) {
    renderOneBotLauncher(r, { fillForm: true });
    if (msgEl) { msgEl.textContent = '✅ 托管配置已保存'; msgEl.className = 'meta ok'; }
    showConsoleToast('✅ 协议端后台托管配置已保存');
    return true;
  }
  if (msgEl) { msgEl.textContent = '❌ ' + (r?.error || '保存失败'); msgEl.className = 'meta err'; }
  showConsoleToast('❌ ' + (r?.error || '保存失败'));
  return false;
}

async function runOneBotLauncherAction(action, triggerBtn) {
  const msgEl = document.getElementById('obLauncherMsg');
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    if (action === 'start' || action === 'restart') {
      await saveOneBotLauncherConfig();
    }
    const r = await api('/api/onebot/launcher/action', 'POST', { action });
    if (r?.ok) {
      renderOneBotLauncher(r, { fillForm: false });
      const labelMap = { start: '已在后台无黑窗拉起协议端', stop: '已停止后台协议端', restart: '已重启协议端', clear_logs: '已清空接管日志' };
      if (msgEl) { msgEl.textContent = '✅ ' + (labelMap[action] || '操作成功'); msgEl.className = 'meta ok'; }
      showConsoleToast('✅ ' + (labelMap[action] || '操作成功'));
    } else {
      if (msgEl) { msgEl.textContent = '❌ ' + (r?.error || '操作失败'); msgEl.className = 'meta err'; }
      showConsoleToast('❌ ' + (r?.error || '操作失败'));
    }
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

document.getElementById('obLauncherSaveBtn')?.addEventListener('click', () => void saveOneBotLauncherConfig());
document.getElementById('obLauncherStartBtn')?.addEventListener('click', function () { void runOneBotLauncherAction('start', this); });
document.getElementById('obLauncherRestartBtn')?.addEventListener('click', function () { void runOneBotLauncherAction('restart', this); });
document.getElementById('obLauncherStopBtn')?.addEventListener('click', function () { void runOneBotLauncherAction('stop', this); });
document.getElementById('obLauncherRefreshBtn')?.addEventListener('click', () => void loadOneBotLauncherPanel({ fillForm: false }));
document.getElementById('obLauncherClearLogBtn')?.addEventListener('click', function () { void runOneBotLauncherAction('clear_logs', this); });
