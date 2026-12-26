// 小模型与唤醒预判统一中枢 (public/views/small-model-hub.js)
// 将原分散在「猫猫记忆 -> 语义增强」「发言模式 -> 水话过滤」「好感/换窗压缩」的小模型配置收拢至运行总览「模型与思考强度」主卡下方。
(function initSmallModelHub() {
  'use strict';

  var hubState = {
    loaded: false,
    saving: false,
    semanticAux: null,
    silenceJudge: { mode: 'shadow', threshold: 0.45, judgeDriver: 'hybrid' },
    silenceStats: null,
    tasks: {
      sleepLlmEnabled: false,
      rolloverAutoSummary: true,
      affectionAutoBg: false,
    },
  };

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function isLegacyFlash(value) {
    return /(?:^|[\s:/_-])(?:gemini[- ]*)?3[._-]8[- ]*flash(?:$|[\s_-])/i.test(String(value || '').trim());
  }

  function collectCatalogLightModels() {
    var seen = Object.create(null);
    var out = [];
    (window.smhAgyCatalog || []).forEach(function (item) {
      var id = String(item.id || '').trim();
      if (!id || seen[id] || isLegacyFlash(id) || isLegacyFlash(item.name)) return;
      seen[id] = true;
      out.push({ id: id, label: item.name && item.name !== id ? item.name + ' · ' + id : id });
    });
    var preferred = out.findIndex(function (item) { return item.id === 'gemini-4-hydrogen-low'; });
    if (preferred < 0) preferred = out.findIndex(function (item) { return /-low$/i.test(item.id); });
    if (preferred >= 0) {
      var low = out.splice(preferred, 1)[0];
      low.label += '（推荐）';
      out.unshift(low);
    }
    return out;
  }

  function encodeModelOptionValue(sem) {
    if (!sem || !sem.enabled) return 'off';
    if (sem.backend === 'openai-compatible') return 'custom-openai';
    var m = String(sem.antigravityModel || 'gemini-4-hydrogen-low').trim() || 'gemini-4-hydrogen-low';
    return isLegacyFlash(m) ? 'reselect' : 'agy:' + m;
  }

  function encodeStrategyValue(sj, sem) {
    var mode = (sj && sj.mode) || 'shadow';
    if (mode === 'off') return 'off';
    if (mode === 'shadow') return 'shadow';
    var driver = (sj && sj.judgeDriver) || 'hybrid';
    var hasSmallModel = Boolean(sem && sem.enabled);
    if (!hasSmallModel || driver === 'rule-only' || (!sem.llmSilenceJudgeEnabled && driver !== 'llm-all')) {
      return 'rule_active';
    }
    if (driver === 'llm-all') return 'llm_all_active';
    return 'hybrid_active';
  }

  function populateModelDropdown(currentSem) {
    var sel = document.getElementById('smhModelSelect');
    if (!sel) return;
    var curVal = encodeModelOptionValue(currentSem);
    var catalog = collectCatalogLightModels();
    var hasCurAgy = false;
    if (curVal.indexOf('agy:') === 0) {
      var targetId = curVal.slice(4);
      hasCurAgy = catalog.some(function (x) { return x.id === targetId; });
      if (!hasCurAgy && targetId) {
        catalog.unshift({ id: targetId, label: targetId + '（已配置，当前列表未确认）' });
      }
    }

    var optsHtml = [];
    if (curVal === 'reselect') {
      optsHtml.push('<option value="reselect" disabled>原模型已移除，请重新选择</option>');
    }
    optsHtml.push('<option value="off">不使用小模型（纯 0-Token 本地规则）</option>');
    optsHtml.push('<optgroup label="AGY 账号模型（消耗配额）">');
    catalog.forEach(function (m) {
      optsHtml.push('<option value="agy:' + esc(m.id) + '">' + esc(m.label) + '</option>');
    });
    optsHtml.push('</optgroup>');
    optsHtml.push('<optgroup label="外部 / 免费 Flash API 或本地 Ollama">');
    optsHtml.push('<option value="custom-openai">自定义 OpenAI 兼容 API / 免费 Flash 渠道…</option>');
    optsHtml.push('</optgroup>');

    sel.innerHTML = optsHtml.join('');
    sel.value = curVal;
    if (sel.value !== curVal) sel.value = 'off';
  }

  function syncCustomOpenaiVisibility() {
    var sel = document.getElementById('smhModelSelect');
    var box = document.getElementById('smhOpenaiBox');
    if (!sel || !box) return;
    box.hidden = sel.value !== 'custom-openai';
  }

  var thinking = document.getElementById('smhDisableThinking');
  var fallbackList = document.getElementById('smhFallbacks');
  var addFallback = document.getElementById('smhAddFallback');
  var fallbackEdits = 0;
  var fallbackRevision;
  var snapshotSeq = 0;

  function updateFallbackOrder() {
    addFallback.disabled = fallbackList.children.length >= 5;
    for (const row of fallbackList.children) {
      row.querySelector('[data-up]').disabled = !row.previousElementSibling;
      row.querySelector('[data-down]').disabled = !row.nextElementSibling;
    }
  }

  function appendFallback(entry) {
    const row = document.getElementById('smhFallbackRow').content.firstElementChild.cloneNode(true);
    const field = (selector) => row.querySelector(selector);
    row.dataset.id = entry.id || '';
    field('[data-enabled]').checked = entry.enabled !== false;
    const toggle = field('[data-disable-thinking]');
    if (toggle) toggle.checked = entry.disableThinking === true;
    field('[type=url]').value = entry.baseUrl || '';
    field('[type=text]').value = entry.model || '';
    const key = field('[type=password]');
    const clear = field('[data-clear]');
    clear.parentElement.hidden = !entry.hasApiKey;
    if (entry.hasApiKey) key.placeholder = '留空保留已保存密钥';
    clear.onchange = () => { key.disabled = clear.checked; };
    row.oninput = () => { fallbackEdits++; };
    const reorder = (change) => () => {
      change();
      fallbackEdits++;
      updateFallbackOrder();
    };
    field('[data-up]').onclick = reorder(() => row.previousElementSibling.before(row));
    field('[data-down]').onclick = reorder(() => row.nextElementSibling.after(row));
    field('[data-remove]').onclick = reorder(() => row.remove());
    fallbackList.append(row);
  }

  function loadFallbackRows(sem) {
    fallbackRevision = sem.openaiFallbacksRevision;
    fallbackList.replaceChildren();
    (sem.openaiFallbacks || []).forEach(appendFallback);
    updateFallbackOrder();
    fallbackEdits = 0;
  }

  function readFallbacks() {
    return Array.from(fallbackList.children, (row, i) => {
      const id = row.dataset.id;
      const enabled = row.querySelector('[data-enabled]').checked;
      const disableThinking = row.querySelector('[data-disable-thinking]')?.checked;
      const baseUrl = row.querySelector('[type=url]').value.trim();
      const model = row.querySelector('[type=text]').value.trim();
      const clear = row.querySelector('[data-clear]').checked;
      const apiKey = clear ? '' : row.querySelector('[type=password]').value.trim();
      const clearApiKey = clear || (!id && !apiKey);
      let url;
      try { url = new URL(baseUrl); } catch {}
      if (!model || !url || !/^https?:\/\/[^/?#@\\\s]+(?:\/[^?#\\\s]*)?$/i.test(baseUrl)) {
        throw new Error('请检查备用模型 ' + (i + 1) + ' 的名称和 HTTP(S) 地址');
      }
      return { id, enabled, baseUrl, model, disableThinking, apiKey, clearApiKey };
    });
  }

  function renderStatsLine(stats) {
    var el = document.getElementById('smhStatsSummary');
    if (!el) return;
    if (!stats || typeof stats !== 'object') {
      el.textContent = '暂无预判统计';
      return;
    }
    var savedK = Math.round(((Number(stats.estimatedSavedTokens) || 0) / 1000) * 10) / 10;
    var parts = [
      '软触发评估 ' + (Number(stats.totalEvaluated) || 0) + ' 次',
      '硬触发直放 ' + (Number(stats.directBypassed) || 0) + ' 次',
      '已拦水话 ' + (Number(stats.actuallyBlocked) || 0) + ' 次（约省 ' + savedK + 'k Token）',
    ];
    if (Number(stats.llmEvaluated) > 0) {
      parts.push('小模型精判 ' + stats.llmEvaluated + ' 次（纠偏 ' + (Number(stats.llmOverrides) || 0) + ' 次）');
    }
    el.textContent = parts.join(' · ');
  }

  function syncLegacyMirrorInputs(data) {
    if (!data) return;
    var sem = data.semanticAux || {};
    var sj = data.silenceJudge || {};
    var setChk = function (id, val) {
      var n = document.getElementById(id);
      if (n) n.checked = Boolean(val);
    };
    var setVal = function (id, val) {
      var n = document.getElementById(id);
      if (n && document.activeElement !== n) n.value = String(val == null ? '' : val);
    };
    setChk('semAuxEnabled', sem.enabled);
    setChk('semAuxSilenceLlm', sem.llmSilenceJudgeEnabled);
    setChk('semAuxSleepLlm', sem.sleepLlmEnabled);
    setVal('semAuxBackend', sem.backend || 'antigravity');
    setVal('semAuxAgyModel', sem.antigravityModel || 'gemini-4-hydrogen-low');
    setVal('semAuxOpenaiUrl', sem.openaiBaseUrl || '');
    setVal('semAuxOpenaiModel', sem.openaiChatModel || '');

    // 同步发言模式页的水话过滤只读/镜像控件
    setVal('sjModeSelect', sj.mode || 'shadow');
    var pct = Math.round((Number(sj.threshold) || 0.45) * 100);
    setVal('sjThresholdSlider', pct);
    var sjVal = document.getElementById('sjThresholdVal');
    if (sjVal) sjVal.textContent = (pct / 100).toFixed(2);
  }

  function applyHubSnapshotToDom(data) {
    if (!data || !data.ok) return;
    hubState.loaded = true;
    hubState.semanticAux = data.semanticAux || {};
    hubState.silenceJudge = data.silenceJudge || { mode: 'shadow', threshold: 0.45, judgeDriver: 'hybrid' };
    hubState.silenceStats = data.silenceStats || null;
    hubState.tasks = Object.assign({}, hubState.tasks, data.tasks || {});

    populateModelDropdown(hubState.semanticAux);
    syncCustomOpenaiVisibility();
    if (fallbackList && !fallbackEdits) loadFallbackRows(hubState.semanticAux);

    var stratEl = document.getElementById('smhStrategySelect');
    if (stratEl) {
      stratEl.value = encodeStrategyValue(hubState.silenceJudge, hubState.semanticAux);
    }

    var urlEl = document.getElementById('smhOpenaiUrl');
    if (urlEl && document.activeElement !== urlEl) urlEl.value = hubState.semanticAux.openaiBaseUrl || '';
    var modEl = document.getElementById('smhOpenaiModel');
    if (modEl && document.activeElement !== modEl) modEl.value = hubState.semanticAux.openaiChatModel || '';
    if (thinking) thinking.checked = hubState.semanticAux.disableThinking === true;
    var keyEl = document.getElementById('smhOpenaiKey');
    if (keyEl) {
      keyEl.placeholder = hubState.semanticAux.hasOpenaiApiKey
        ? '已保存密钥（留空保持不变，不填则自动复用主 API Key）'
        : '留空可自动复用主聊天 API Key';
    }

    var thPct = Math.round((Number(hubState.silenceJudge.threshold) || 0.45) * 100);
    var thSlider = document.getElementById('smhThresholdSlider');
    var thLabel = document.getElementById('smhThresholdVal');
    if (thSlider && document.activeElement !== thSlider) thSlider.value = String(thPct);
    if (thLabel) thLabel.textContent = (thPct / 100).toFixed(2);

    var cleanup = document.getElementById('smhCleanupSemantic');
    if (cleanup) cleanup.checked = hubState.semanticAux.deleteCompletedSemanticTurn === true;
    var chkSleep = document.getElementById('smhTaskSleepChk');
    if (chkSleep) chkSleep.checked = Boolean(hubState.tasks.sleepLlmEnabled);
    var chkRoll = document.getElementById('smhTaskRolloverChk');
    if (chkRoll) chkRoll.checked = Boolean(hubState.tasks.rolloverAutoSummary);
    var chkAff = document.getElementById('smhTaskAffectionChk');
    if (chkAff) chkAff.checked = Boolean(hubState.tasks.affectionAutoBg);

    var hintEl = document.getElementById('smhCurrentModelHint');
    if (hintEl) {
      if (!hubState.semanticAux.enabled) {
        hintEl.textContent = '当前：未启用小模型（零额外 Token 开销，水话过滤走纯本地规则打分）。';
      } else if (hubState.semanticAux.backend === 'openai-compatible') {
        hintEl.textContent = '当前：外部小模型 ' + (hubState.semanticAux.openaiChatModel || 'gpt-4o-mini') + ' · 仅输出极短 JSON / YES-NO，实测约 100 Token/次。';
      } else {
        if (isLegacyFlash(hubState.semanticAux.antigravityModel)) {
          hintEl.textContent = '旧配置仍在使用，请选择可用的 Low 档、自定义 API 或本地规则。';
        } else hintEl.textContent = '当前：内置 ' + (hubState.semanticAux.antigravityModel || 'gemini-4-hydrogen-low') + ' · 免配 Key，单次预判仅约 100 Token。';
      }
    }

    renderStatsLine(hubState.silenceStats);
    syncLegacyMirrorInputs(data);
  }

  async function refreshSmallModelHub() {
    if (typeof api !== 'function' || hubState.saving) return;
    var seq = ++snapshotSeq;
    try {
      var res = await api('/api/small-model-hub');
      if (seq === snapshotSeq && res?.ok) applyHubSnapshotToDom(res);
    } catch (_) {}
  }

  function buildSavePayloadFromDom() {
    var modelVal = document.getElementById('smhModelSelect')?.value || 'off';
    var stratVal = document.getElementById('smhStrategySelect')?.value || 'hybrid_active';
    var thPct = Number(document.getElementById('smhThresholdSlider')?.value || 45);
    var threshold = Math.min(0.85, Math.max(0.15, Number((thPct / 100).toFixed(2))));

    if (modelVal === 'reselect') throw new Error('请先重新选择小模型或本地规则');
    var semEnabled = modelVal !== 'off';
    var backend = modelVal === 'custom-openai' ? 'openai-compatible' : 'antigravity';
    var agyModel = modelVal.indexOf('agy:') === 0
      ? modelVal.slice(4)
      : ((hubState.semanticAux && hubState.semanticAux.antigravityModel) || 'gemini-4-hydrogen-low');

    if (!semEnabled && (stratVal === 'hybrid_active' || stratVal === 'llm_all_active')) {
      throw new Error('请先选择可用的 AGY 模型或配置自定义 API');
    }

    var sjMode = 'active';
    var judgeDriver = 'hybrid';
    var llmSilenceJudgeEnabled = false;

    if (stratVal === 'off') {
      sjMode = 'off';
      judgeDriver = semEnabled ? 'hybrid' : 'rule-only';
      llmSilenceJudgeEnabled = false;
    } else if (stratVal === 'shadow') {
      sjMode = 'shadow';
      judgeDriver = semEnabled ? 'hybrid' : 'rule-only';
      llmSilenceJudgeEnabled = semEnabled;
    } else if (stratVal === 'rule_active') {
      sjMode = 'active';
      judgeDriver = 'rule-only';
      llmSilenceJudgeEnabled = false;
    } else if (stratVal === 'llm_all_active') {
      sjMode = 'active';
      judgeDriver = 'llm-all';
      llmSilenceJudgeEnabled = true;
    } else {
      sjMode = 'active';
      judgeDriver = 'hybrid';
      llmSilenceJudgeEnabled = true;
    }

    var sleepChk = Boolean(document.getElementById('smhTaskSleepChk')?.checked);
    var rollChk = Boolean(document.getElementById('smhTaskRolloverChk')?.checked);
    var affChk = Boolean(document.getElementById('smhTaskAffectionChk')?.checked);

    var semPatch = {
      enabled: semEnabled,
      backend: backend,
      antigravityModel: agyModel,
      llmSilenceJudgeEnabled: llmSilenceJudgeEnabled,
      deleteCompletedSemanticTurn: document.getElementById('smhCleanupSemantic')?.checked === true,
      sleepLlmEnabled: sleepChk,
    };
    if (backend === 'openai-compatible') {
      semPatch.openaiBaseUrl = document.getElementById('smhOpenaiUrl')?.value?.trim() || '';
      semPatch.openaiChatModel = document.getElementById('smhOpenaiModel')?.value?.trim() || '';
      if (thinking) semPatch.disableThinking = thinking.checked;
      var k = document.getElementById('smhOpenaiKey')?.value?.trim() || '';
      if (k) semPatch.openaiApiKey = k;
    }

    return {
      silenceJudge: {
        mode: sjMode,
        threshold: threshold,
        judgeDriver: judgeDriver,
      },
      semanticAux: semPatch,
      tasks: {
        sleepLlmEnabled: sleepChk,
        rolloverAutoSummary: rollChk,
        affectionAutoBg: affChk,
      },
    };
  }

  async function saveSmallModelHub(toastText, action = 'auto') {
    if (typeof api !== 'function' || hubState.saving) return;
    hubState.saving = true;
    snapshotSeq++;
    var statusMsg = document.getElementById('smhSaveStatus');
    if (statusMsg) statusMsg.textContent = '保存中…';
    try {
      var payload = buildSavePayloadFromDom();
      var edits = fallbackEdits;
      var draftError = '';
      // 任务开关和预判设置独立保存。只有明确点击保存或测速才提交备用地址。
      if (edits && action !== 'auto' && payload.semanticAux.backend === 'openai-compatible') {
        try {
          payload.semanticAux.openaiFallbacks = readFallbacks();
          payload.semanticAux.openaiFallbacksRevision = fallbackRevision;
          fallbackList.inert = true;
          addFallback.disabled = true;
        } catch (err) {
          if (action === 'test') throw err;
          draftError = '，' + err.message;
        }
      }
      var res = await api('/api/small-model-hub', 'POST', payload);
      if (!res?.ok) throw new Error(res?.error || '未能保存配置');
      var keyEl = document.getElementById('smhOpenaiKey');
      if (keyEl) keyEl.value = '';
      if (payload.semanticAux.openaiFallbacks) {
        fallbackRevision = res.semanticAux.openaiFallbacksRevision;
        if (edits === fallbackEdits) fallbackEdits = 0;
      }
      applyHubSnapshotToDom(res);
      if (fallbackEdits) {
        var pending = '其他设置已生效，备用列表未保存' + draftError;
        if (statusMsg) statusMsg.textContent = pending;
        if (typeof showConsoleToast === 'function') showConsoleToast(pending);
        return false;
      }
      if (statusMsg) statusMsg.textContent = '已生效';
      if (toastText && typeof showConsoleToast === 'function') showConsoleToast(toastText);
      return true;
    } catch (err) {
      if (statusMsg) statusMsg.textContent = '保存失败：' + (err?.message || err);
      if (typeof showConsoleToast === 'function') showConsoleToast('❌ 小模型配置保存失败：' + (err?.message || err));
    } finally {
      if (fallbackList?.inert) {
        fallbackList.inert = false;
        updateFallbackOrder();
      }
      hubState.saving = false;
    }
  }

  function bindSmallModelHubEvents() {
    var panel = document.getElementById('smallModelHubPanel');
    if (!panel || panel.dataset.smhBound === '1') return;
    panel.dataset.smhBound = '1';
    addFallback?.addEventListener('click', function () {
      if (fallbackList.children.length >= 5) return;
      appendFallback({});
      fallbackEdits++;
      updateFallbackOrder();
      fallbackList.lastElementChild.querySelector('[type=url]').focus();
    });
    document.getElementById('smhReloadFallbacks')?.addEventListener('click', async function () {
      if (hubState.saving) return;
      const edits = fallbackEdits;
      if (edits && !await uiConfirm('放弃未保存的备用模型草稿并重载最新列表？')) return;
      if (hubState.saving || edits !== fallbackEdits) return;
      const seq = ++snapshotSeq;
      const status = document.getElementById('smhSaveStatus');
      try {
        const res = await api('/api/small-model-hub');
        if (seq !== snapshotSeq || edits !== fallbackEdits) return;
        const sem = res?.semanticAux;
        if (!res?.ok || !Array.isArray(sem?.openaiFallbacks) || !sem.openaiFallbacksRevision) throw new Error();
        loadFallbackRows(sem);
        status.textContent = '已重载备用列表';
      } catch {
        if (seq === snapshotSeq) status.textContent = '重载失败，已保留草稿';
      }
    });

    document.getElementById('smhModelSelect')?.addEventListener('change', function () {
      syncCustomOpenaiVisibility();
      var val = this.value;
      var stratEl = document.getElementById('smhStrategySelect');
      // 选了具体小模型且原先在纯规则档时，顺手切到省流推荐档；选了不使用小模型且原先在小模型档时，回退纯规则档
      if (val !== 'off' && stratEl && stratEl.value === 'rule_active') {
        stratEl.value = 'hybrid_active';
      } else if (val === 'off' && stratEl && (stratEl.value === 'hybrid_active' || stratEl.value === 'llm_all_active')) {
        stratEl.value = 'rule_active';
      }
      if (val !== 'custom-openai') {
        void saveSmallModelHub('✅ 小模型与唤醒预判已即时生效');
      }
    });

    document.getElementById('smhStrategySelect')?.addEventListener('change', function () {
      void saveSmallModelHub('✅ 唤醒预判范围已更新');
    });

    document.getElementById('smhThresholdSlider')?.addEventListener('input', function () {
      var lbl = document.getElementById('smhThresholdVal');
      if (lbl) lbl.textContent = (Number(this.value || 45) / 100).toFixed(2);
    });
    document.getElementById('smhThresholdSlider')?.addEventListener('change', function () {
      void saveSmallModelHub('✅ 预判严格度已更新');
    });

    ['smhCleanupSemantic', 'smhTaskSleepChk', 'smhTaskRolloverChk', 'smhTaskAffectionChk'].forEach(function (cid) {
      document.getElementById(cid)?.addEventListener('change', function () {
        void saveSmallModelHub('✅ 小模型后台任务开关已同步');
      });
    });

    document.getElementById('smhOpenaiSaveBtn')?.addEventListener('click', function () {
      void saveSmallModelHub('✅ 自定义小模型 API 已保存生效', 'save');
    });

    document.getElementById('smhTestBtn')?.addEventListener('click', async function () {
      if (typeof api !== 'function') return;
      var statusMsg = document.getElementById('smhSaveStatus');
      try {
        if (!await saveSmallModelHub('', 'test')) return;
        if (statusMsg) statusMsg.textContent = '测速中…';
        var r = await api('/api/semantic-aux/test', 'POST', { openaiFallbacksRevision: fallbackRevision });
        if (r && r.chat && r.chat.ok) {
          var prefix = r.chat.position ? '#' + r.chat.position + ' ' : '';
          var txt = '连通正常 (' + prefix + r.chat.model + ' · ' + r.chat.latencyMs + 'ms)';
          if (statusMsg) statusMsg.textContent = txt;
          if (typeof showConsoleToast === 'function') showConsoleToast('✅ 小模型' + txt);
        } else {
          var errTxt = (r && r.chat && r.chat.error) || (r && r.error) || '未连通';
          if (statusMsg) statusMsg.textContent = '测试失败：' + errTxt;
          if (typeof showConsoleToast === 'function') showConsoleToast('❌ 小模型连通失败：' + errTxt);
        }
      } catch (err) {
        if (statusMsg) statusMsg.textContent = '测试失败：' + (err?.message || err);
      }
    });

    document.getElementById('smhResetStatsBtn')?.addEventListener('click', async function () {
      if (typeof api !== 'function' || hubState.saving) return;
      var seq = ++snapshotSeq;
      try {
        var r = await api('/api/small-model-hub', 'POST', { resetStats: true });
        if (seq === snapshotSeq && r?.ok) {
          applyHubSnapshotToDom(r);
          if (typeof showConsoleToast === 'function') showConsoleToast('✅ 已清空唤醒预判统计');
        }
      } catch (_) {}
    });

    // 跨页面「去总览配置小模型」快捷跳转按钮
    document.querySelectorAll('[data-jump-small-model-hub]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var ovBtn = document.querySelector('#mainNav .nav-item[data-view="overview"]');
        if (ovBtn && typeof ovBtn.click === 'function') ovBtn.click();
        setTimeout(function () {
          var target = document.getElementById('smallModelHubPanel');
          if (target && typeof target.scrollIntoView === 'function') {
            target.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        }, 120);
      });
    });
  }

  window.updateSmallModelCatalog = function () {
    var value = document.getElementById('smhModelSelect')?.value || 'off';
    if (value === 'reselect') return populateModelDropdown(hubState.semanticAux);
    populateModelDropdown({ enabled: value !== 'off', backend: value === 'custom-openai' ? 'openai-compatible' : 'antigravity', antigravityModel: value.slice(4) });
  };
  window.refreshSmallModelHub = refreshSmallModelHub;

  function boot() {
    bindSmallModelHubEvents();
    void refreshSmallModelHub();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
