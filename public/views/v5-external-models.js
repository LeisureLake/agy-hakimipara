let obModelsRevision = 0;
function showObModelsMessage(text = '', failed = false) {
    const el = document.getElementById('obModelsMsg');
    el.hidden = !text;
    el.textContent = text;
    el.className = failed ? 'meta err' : 'meta';
}
function syncObExternalModel() {
    const previousTest = document.getElementById('obExtApiTestMsg');
    if (previousTest)
        previousTest.textContent = '';
    const model = obModelInput.value.trim();
    const target = obTarget();
    if (obActiveTarget !== target) {
        obActiveTarget = target;
        obPreference = { ...obDrafts.get(target) };
        obBudget.value = obPreference.budget != null ? String(obPreference.budget) : '';
        obFormat.value = obPreference.format || 'auto';
    }
    if (obReported.has(model))
        obPreference.reported = obReported.get(model);
    const opt = obReasoningOptions();
    const known = opt.choices.length > 0;
    document.getElementById('obModelCustomRow').hidden = Boolean(obModelSelect.value);
    document.getElementById('obReasoningRow').hidden = !known;
    document.getElementById('obEffortLabel').textContent = opt.choices.every((v) => ['off', 'on'].includes(v))
        ? '思考模式'
        : '思考强度';
    const levels = ['default', ...opt.choices];
    if (obEffortChoices.dataset.levels !== levels.join(',')) {
        obEffortChoices.dataset.levels = levels.join(',');
        obEffortChoices.replaceChildren(...levels.map((value) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'small';
            btn.dataset.effort = value;
            btn.textContent = obRules.labels[value];
            return btn;
        }));
    }
    for (const btn of Array.from(obEffortChoices.children)) {
        const pressed = btn.dataset.effort === opt.effort;
        btn.classList.toggle('primary', pressed);
        btn.setAttribute('aria-pressed', String(pressed));
    }
    const useBudget = opt.budgetMode && opt.effort === 'on';
    document.getElementById('obBudgetRow').hidden = !useBudget;
    obBudget.min = String(opt.min);
    obBudget.max = String(opt.max);
    obBudget.required = opt.protocol === 'budgetOnly' && useBudget;
    obBudget.placeholder = obBudget.required ? '请填写预算' : '留空使用模型默认值';
    document.getElementById('obBudgetRange').textContent =
        opt.min + ' ~ ' + opt.max + ' tokens，实际上限以模型为准';
    const hint = document.getElementById('obEffortHint');
    const label = opt.name || '自定义接口';
    if (opt.format === 'disabled')
        hint.textContent = '不发送思考参数，沿用服务商默认设置。';
    else if (!known) {
        hint.textContent =
            label +
                (['deepseek-chat', 'deepseek-reasoner'].includes(model) && opt.name === 'DeepSeek'
                    ? ' · 当前为旧模型 ID，请选择 Flash 或 Pro。'
                    : ' · 未识别到可调档位，沿用服务商默认。可刷新模型或手动选择参数格式。');
    }
    else {
        const mode = opt.format === 'auto' ? label : '手动指定 · ' + obRules.formats[opt.format];
        hint.textContent =
            mode + ' · ' + (opt.effort === 'default' ? '不指定思考参数。' : '仅用于此接口，不影响 AGY 主模型。');
        if (opt.protocol === 'budgetOnly')
            hint.textContent += ' 该模型始终思考，开启后可指定预算。';
    }
    const blocked = !document.getElementById('obOpenaiFields').hidden && !opt.vision;
    if (blocked && !obVisionInput.disabled)
        obVisionInput.dataset.preferred = String(obVisionInput.checked);
    if (!blocked && obVisionInput.disabled)
        obVisionInput.checked = obVisionInput.dataset.preferred === 'true';
    obVisionInput.disabled = blocked;
    if (blocked) {
        obVisionInput.checked = false;
        hint.textContent += model === 'deepseek-v4-pro' ? ' Pro 仅支持文本，已暂停附图。' : ' 暂不附图。';
    }
}
function rebuildObModelOptions(models = []) {
    const current = obModelInput.value.trim();
    const choices = new Map();
    const provider = obRules.provider(obBaseInput.value);
    const examples = {
        通义千问: ['qwen-plus', 'qwen-flash', 'qwen3.5-plus', 'qwen3.6-plus', 'qwen4-max'],
        '智谱 GLM': ['glm-4.7-flash', 'glm-4.7', 'glm-5.2', 'glm-5.3', 'glm-5.4'],
        百度千帆: ['ernie-5.1', 'ernie-5.5-flash-preview', 'ernie-light-dt-1.0'],
        硅基流动: ['Qwen/Qwen3-32B', 'Pro/deepseek-ai/DeepSeek-V3.2', 'deepseek-ai/DeepSeek-V4-Flash'],
        OpenAI: ['gpt-4o-mini', 'gpt-5-mini', 'gpt-5.2', 'gpt-5.4', 'o3-mini'],
        OpenRouter: ['openai/gpt-5.2', 'deepseek/deepseek-v4-flash'],
        Ollama: ['qwen3:8b', 'gpt-oss:20b'],
    };
    if (!models.length)
        for (const id of examples[provider] || [])
            choices.set(id, id);
    if (provider === 'DeepSeek') {
        choices.set('deepseek-flash', 'DeepSeek V4.1 Flash · 日常群聊');
        choices.set('deepseek-v4-pro', 'DeepSeek V4 Pro · 复杂推理');
    }
    for (const item of models) {
        const id = String(item?.id || '').trim();
        if (id && id.length <= 160 && !choices.has(id))
            choices.set(id, id);
        if (Array.isArray(item?.reported))
            obReported.set(id, item.reported);
    }
    if (current && !choices.has(current))
        choices.set(current, current);
    obModelSelect.replaceChildren(...Array.from(choices, ([id, name]) => createObSelectOption(name, id)), createObSelectOption('自定义模型 ID…', ''));
    obModelSelect.value = current;
    obModelSelect.__aqSync?.();
    syncObExternalModel();
}
function resetObModelOptions() {
    obModelsRevision += 1;
    obReported.clear();
    showObModelsMessage();
    rebuildObModelOptions();
}
obModelSelect.addEventListener('change', () => {
    if (obModelSelect.value)
        obModelInput.value = obModelSelect.value;
    syncObExternalModel();
    if (!obModelSelect.value) {
        obModelInput.focus();
        obModelInput.select();
    }
});
obModelInput.addEventListener('input', syncObExternalModel);
obBaseInput.addEventListener('input', resetObModelOptions);
for (const id of ['obOpenaiApiKey', 'obClearOpenaiKey']) {
    document.getElementById(id).addEventListener('input', resetObModelOptions);
}
obEffortChoices.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-effort]');
    if (!btn)
        return;
    obPreference.effort = btn.dataset.effort;
    obDrafts.set(obActiveTarget, obPreference);
    syncObExternalModel();
});
obFormat.addEventListener('change', () => {
    obPreference = { format: obFormat.value, effort: 'default', reported: obPreference.reported };
    obDrafts.set(obActiveTarget, obPreference);
    obBudget.value = '';
    syncObExternalModel();
});
obBudget.addEventListener('input', () => {
    obPreference.budget = obBudget.value ? obBudget.valueAsNumber : null;
    obDrafts.set(obActiveTarget, obPreference);
    document.getElementById('obExtApiTestMsg').textContent = '';
});
document.getElementById('obRefreshModels').addEventListener('click', async function () {
    const rev = ++obModelsRevision;
    this.disabled = true;
    try {
        if (!obBaseInput.value.trim() || !obBaseInput.checkValidity())
            throw new Error('请填写有效的 Base URL');
        showObModelsMessage('正在获取模型列表…');
        const externalApi = collectExternalApiFormPayload({ modelsOnly: true });
        const result = await api('/api/agy/external-models', 'POST', {
            provider: 'openai-compat',
            externalApi,
            modelsOnly: true,
        });
        if (rev !== obModelsRevision)
            return;
        if (!result?.ok || !result.models?.length)
            throw new Error('未获取到模型列表，请检查端点及密钥，或手动填写模型 ID。');
        rebuildObModelOptions(result.models);
        showObModelsMessage('模型列表已刷新，当前选择保持不变。');
    }
    catch (err) {
        if (rev === obModelsRevision)
            showObModelsMessage(err.message || '模型列表获取失败', true);
    }
    finally {
        this.disabled = false;
    }
});
function syncExternalApiPanelVisibility({ animate = false } = {}) {
    const modeVal = document.getElementById('obAgyBackendMode')?.value || 'auto';
    const fallbackChecked = Boolean(document.getElementById('obAutoFallbackOnQuota')?.checked);
    const isDirectExt = modeVal === 'openai-compat' || modeVal === 'gemini-api';
    const showBox = isDirectExt || fallbackChecked;
    const toggleRow = document.getElementById('obQuotaFallbackToggleRow');
    if (toggleRow)
        toggleRow.hidden = isDirectExt;
    const box = document.getElementById('obExternalApiBox');
    const fbRow = document.getElementById('obFallbackProviderRow');
    const fbSel = document.getElementById('obFallbackProvider');
    const openaiFields = document.getElementById('obOpenaiFields');
    const geminiFields = document.getElementById('obGeminiFields');
    if (fbRow)
        fbRow.hidden = isDirectExt || !fallbackChecked;
    const activeChannel = isDirectExt ? modeVal : fbSel?.value === 'gemini-api' ? 'gemini-api' : 'openai-compat';
    if (openaiFields)
        openaiFields.hidden = activeChannel !== 'openai-compat';
    if (geminiFields)
        geminiFields.hidden = activeChannel !== 'gemini-api';
    document.getElementById('obModelLabel').textContent = isDirectExt
        ? '默认模型'
        : '备用模型';
    syncObExternalModel();
    if (box) {
        const wasHidden = box.hidden;
        box.hidden = !showBox;
        if (animate && showBox && wasHidden && typeof window.animateSubPanel === 'function') {
            window.animateSubPanel(box);
        }
    }
}
function readExternalSecret(field) {
    const input = document.getElementById(field);
    return input?.value?.trim() || '';
}
function collectExternalApiFormPayload({ modelsOnly = false } = {}) {
    const openaiActive = !document.getElementById('obExternalApiBox').hidden &&
        !document.getElementById('obOpenaiFields').hidden;
    if (openaiActive && !modelsOnly && !obModelInput.value.trim())
        throw new Error('请先选择或填写模型 ID');
    const opt = obReasoningOptions();
    if (openaiActive && !modelsOnly && opt.budgetMode && opt.effort === 'on' && !obBudget.reportValidity()) {
        throw new Error('请检查思考预算的取值范围');
    }
    const [openaiApiKey, geminiApiKey] = [readExternalSecret('obOpenaiApiKey'), readExternalSecret('obGeminiApiKey')];
    return {
        autoFallbackOnQuota: Boolean(document.getElementById('obAutoFallbackOnQuota')?.checked),
        quotaThresholdPercent: (() => {
            const raw = Number(document.getElementById('obQuotaThresholdPercent')?.value);
            return Number.isFinite(raw) ? Math.min(99, Math.max(0, Math.round(raw))) : 0;
        })(),
        fallbackProvider: document.getElementById('obFallbackProvider')?.value || 'openai-compat',
        openaiBaseUrl: document.getElementById('obOpenaiBaseUrl')?.value?.trim() ||
            'https://api.openai.com/v1',
        openaiApiKey,
        clearOpenaiApiKey: Boolean(document.getElementById('obClearOpenaiKey')?.checked),
        openaiModel: obModelInput.value.trim() || undefined,
        deepseekEffort: obLegacyEffort,
        openaiReasoning: {
            format: opt.format,
            effort: opt.effort,
            budget: opt.budget,
            reported: obPreference.reported,
        },
        geminiBaseUrl: document.getElementById('obGeminiBaseUrl')?.value?.trim() ||
            'https://generativelanguage.googleapis.com',
        geminiApiKey,
        clearGeminiApiKey: Boolean(document.getElementById('obClearGeminiKey')?.checked),
        geminiModel: document.getElementById('obGeminiModel')?.value?.trim() || 'gemini-2.5-flash',
        visionEnabled: obVisionInput.disabled ? obVisionInput.dataset.preferred === 'true' : obVisionInput.checked,
    };
}
function renderExternalApiPanel(agyInfo) {
    const ext = agyInfo?.externalApi || {};
    const fbChk = document.getElementById('obAutoFallbackOnQuota');
    const fbSel = document.getElementById('obFallbackProvider');
    const thInput = document.getElementById('obQuotaThresholdPercent');
    const thHint = document.getElementById('obQuotaThresholdHint');
    if (fbChk)
        fbChk.checked = Boolean(ext.autoFallbackOnQuota);
    if (fbSel)
        fbSel.value = ext.fallbackProvider === 'gemini-api' ? 'gemini-api' : 'openai-compat';
    const thVal = Number.isFinite(Number(ext.quotaThresholdPercent))
        ? Math.min(99, Math.max(0, Math.round(Number(ext.quotaThresholdPercent))))
        : 0;
    if (thInput)
        thInput.value = String(thVal);
    if (thHint) {
        const qPct = typeof agyInfo?.quotaPercent === 'number' && Number.isFinite(agyInfo.quotaPercent)
            ? `当前剩余 ${agyInfo.quotaPercent}% · `
            : '';
        thHint.textContent =
            thVal > 0 ? `${qPct}≤${thVal}% 主动切换备用 API` : `${qPct}填 20 即 ≤20% 主动切；0 仅 429 兜底`;
    }
    const oUrl = document.getElementById('obOpenaiBaseUrl');
    const oKey = document.getElementById('obOpenaiApiKey');
    const oClr = document.getElementById('obClearOpenaiKey');
    const oMod = document.getElementById('obOpenaiModel');
    const oBdg = document.getElementById('obOpenaiKeyBadge');
    if (oUrl)
        oUrl.value = ext.openaiBaseUrl || 'https://api.openai.com/v1';
    if (oKey)
        oKey.value = '';
    if (oClr)
        oClr.checked = false;
    if (oMod)
        oMod.value = ext.openaiModel || 'gpt-4o-mini';
    if (oBdg) {
        oBdg.textContent = ext.hasOpenaiApiKey
            ? `🔒 已保存密钥（${ext.openaiApiKeyPreview || '***'}），留空保持不变`
            : '尚未保存 API Key（本地免密服务如 Ollama 可直接留空）';
        oBdg.className = ext.hasOpenaiApiKey ? 'meta ok' : 'meta';
    }
    const gUrl = document.getElementById('obGeminiBaseUrl');
    const gKey = document.getElementById('obGeminiApiKey');
    const gClr = document.getElementById('obClearGeminiKey');
    const gMod = document.getElementById('obGeminiModel');
    const gBdg = document.getElementById('obGeminiKeyBadge');
    if (gUrl)
        gUrl.value = ext.geminiBaseUrl || 'https://generativelanguage.googleapis.com';
    if (gKey)
        gKey.value = '';
    if (gClr)
        gClr.checked = false;
    if (gMod)
        gMod.value = ext.geminiModel || 'gemini-2.5-flash';
    if (gBdg) {
        gBdg.textContent = ext.hasGeminiApiKey
            ? `🔒 已保存 Gemini API Key（${ext.geminiApiKeyPreview || '***'}），留空保持不变`
            : '尚未保存 Google Gemini API Key';
        gBdg.className = ext.hasGeminiApiKey ? 'meta ok' : 'meta';
    }
    obVisionInput.disabled = false;
    obVisionInput.checked = ext.visionEnabled !== false;
    obLegacyEffort = ext.deepseekEffort || 'default';
    obActiveTarget = '';
    obDrafts.clear();
    obDrafts.set(obTarget(), ext.openaiReasoning || {});
    resetObModelOptions();
    const bMode = agyInfo?.backendMode || 'auto';
    const detailsEl = document.getElementById('obAgyEngineDetails');
    if (detailsEl &&
        ((bMode === 'openai-compat' && !ext.openaiReady) || (bMode === 'gemini-api' && !ext.geminiReady))) {
        detailsEl.open = true;
    }
    syncExternalApiPanelVisibility({ animate: false });
}
function renderAgyEngineBadge(agyInfo) {
    const statusEl = document.getElementById('obAgyBinStatus');
    if (!statusEl || !agyInfo)
        return;
    const mode = agyInfo.backendMode || 'auto';
    const ext = agyInfo.externalApi || {};
    const isoSuffix = agyInfo.botAgyHomeEnabled || agyInfo.botAgyHome ? ' · 🛡️ CLI 独立目录已隔离' : '';
    const thVal = Number.isFinite(Number(ext.quotaThresholdPercent))
        ? Math.min(99, Math.max(0, Math.round(Number(ext.quotaThresholdPercent))))
        : 0;
    const qPctText = typeof agyInfo.quotaPercent === 'number' && Number.isFinite(agyInfo.quotaPercent)
        ? ` · 当前额度 ${agyInfo.quotaPercent}%`
        : '';
    const fbSuffix = ext.autoFallbackOnQuota
        ? ext.fallbackReady
            ? ` · 🛡️ 自动切换(${ext.effectiveFallbackProvider === 'gemini-api' ? 'Gemini API' : 'OpenAI API'}${thVal > 0 ? ` · ≤${thVal}%` : ' · 429'})已开启${qPctText}`
            : ' · ⚠️ 自动切换待填密钥'
        : '';
    if (mode === 'openai-compat') {
        if (ext.openaiReady) {
            statusEl.textContent = `✅ OpenAI 兼容 API 已就绪 (${ext.openaiBaseUrl || '自定义端点'} · 模型 ${ext.openaiModel || '未指定'})`;
            statusEl.className = 'meta ok';
        }
        else {
            statusEl.textContent = '⚠️ OpenAI 兼容 API 尚未配置完整，请在下方填写 Base URL、API Key 与模型名称并保存';
            statusEl.className = 'meta err';
        }
        renderObAgyChecklistItem(agyInfo);
        return;
    }
    if (mode === 'gemini-api') {
        if (ext.geminiReady) {
            statusEl.textContent = `✅ Google Gemini 官方 API 已就绪 (模型 ${ext.geminiModel || 'gemini-2.5-flash'} · Key ${ext.geminiApiKeyPreview || '已配置'})`;
            statusEl.className = 'meta ok';
        }
        else {
            statusEl.textContent = '⚠️ Google Gemini API 尚未配置密钥，请在下方填写 AI Studio API Key 并保存';
            statusEl.className = 'meta err';
        }
        renderObAgyChecklistItem(agyInfo);
        return;
    }
    if (agyInfo.quotaFallbackActive) {
        const fb = getQuotaFallbackMeta({ backend: 'agy-cli', agy: agyInfo });
        const fbName = [fb.providerLabel, fb.model, fb.effort && '思考：' + fb.effort].filter(Boolean).join(' · ');
        if (agyInfo.quotaFallbackReason === 'threshold') {
            statusEl.textContent = `⚡ AGY 剩余额度 ${agyInfo.quotaPercent ?? '?'}% · 设定阈值 ${agyInfo.quotaThresholdPercent || thVal}% · ${fbName} 接管中，额度恢复后自动切回 AGY`;
        }
        else {
            statusEl.textContent = `⚡ AGY 429 冷却中，当前已由备用 ${fbName} 无感接管回复`;
        }
        statusEl.className = 'meta ok';
        renderObAgyChecklistItem(agyInfo);
        return;
    }
    if (mode === 'client-ls' || (mode === 'auto' && agyInfo.clientLsConnected)) {
        if (agyInfo.clientLsConnected) {
            statusEl.textContent = `✅ 客户端内置引擎已就绪 (${agyInfo.clientLsAddress || '本地连接'}) · 无需安装 CLI${isoSuffix}${fbSuffix}`;
            statusEl.className = 'meta ok';
        }
        else {
            statusEl.textContent = `⚠️ 未检测到运行中的反重力客户端窗口，请保持客户端开启${fbSuffix}`;
            statusEl.className = ext.fallbackReady ? 'meta ok' : 'meta err';
        }
        renderObAgyChecklistItem(agyInfo);
        return;
    }
    statusEl.textContent = agyInfo.binaryExists
        ? `✅ agy CLI 已就绪 (${agyInfo.resolvedBinaryPath || agyInfo.binaryPath})${isoSuffix}${fbSuffix}`
        : `⚠️ 未检测到 agy CLI（推荐切换为客户端内置引擎，或使用 OpenAI / Gemini API）${fbSuffix}`;
    statusEl.className = agyInfo.binaryExists || ext.fallbackReady ? 'meta ok' : 'meta err';
    renderObAgyChecklistItem(agyInfo);
}
document.getElementById('obAgyBackendMode').addEventListener('change', function () {
    const cliRow = document.getElementById('obCliPathRow');
    if (cliRow) {
        const show = this.value === 'agy-cli';
        cliRow.hidden = !show;
        if (show && typeof window.animateSubPanel === 'function')
            window.animateSubPanel(cliRow);
    }
    syncExternalApiPanelVisibility({ animate: true });
});
document.getElementById('obAutoFallbackOnQuota')?.addEventListener('change', () => {
    syncExternalApiPanelVisibility({ animate: true });
});
document.getElementById('obFallbackProvider')?.addEventListener('change', () => {
    syncExternalApiPanelVisibility({ animate: true });
});
document.querySelectorAll('[data-ext-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
        const preset = EXT_OPENAI_PRESETS[btn.dataset.extPreset];
        if (!preset)
            return;
        const urlInput = document.getElementById('obOpenaiBaseUrl');
        const modInput = document.getElementById('obOpenaiModel');
        if (urlInput && urlInput.value !== preset.baseUrl) {
            const key = document.getElementById('obOpenaiApiKey');
            if (key)
                key.value = '';
            const badge = document.getElementById('obOpenaiKeyBadge');
            if (badge)
                badge.textContent = '切换服务商后请填写对应 API Key';
        }
        if (urlInput)
            urlInput.value = preset.baseUrl;
        if (modInput)
            modInput.value = preset.model;
        resetObModelOptions();
        const testMsg = document.getElementById('obExtApiTestMsg');
        if (testMsg) {
            testMsg.textContent = `已填入 ${btn.textContent} 端点与推荐模型，请确认密钥后测试或保存`;
            testMsg.className = 'meta';
        }
    });
});
document.getElementById('obTestExtApiBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const msgEl = document.getElementById('obExtApiTestMsg');
    if (msgEl) {
        msgEl.textContent = '正在探测外部 API 连通性…';
        msgEl.className = 'meta';
    }
    try {
        const modeVal = document.getElementById('obAgyBackendMode')?.value || 'auto';
        const isDirectExt = modeVal === 'openai-compat' || modeVal === 'gemini-api';
        const provider = isDirectExt
            ? modeVal
            : document.getElementById('obFallbackProvider')?.value === 'gemini-api'
                ? 'gemini-api'
                : 'openai-compat';
        const externalApi = collectExternalApiFormPayload();
        const r = await api('/api/agy/external-test', 'POST', { provider, externalApi });
        if (r?.ok) {
            const effort = provider === 'openai-compat' ? externalEffortLabel(externalApi) : '';
            const text = `✅ 连通正常${effort ? ` · 思考：${effort}` : ''} · ${r.model || ''} · ${Number(r.latencyMs) || 0}ms（回复: ${r.sampleReply || 'OK'}）`;
            if (msgEl) {
                msgEl.textContent = text;
                msgEl.className = 'meta ok';
            }
            showConsoleToast(text);
        }
        else {
            const errText = `❌ ${r?.error || '连通性测试失败'}`;
            if (msgEl) {
                msgEl.textContent = errText;
                msgEl.className = 'meta err';
            }
            showConsoleToast(errText);
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = '❌ ' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('obBotAgyHomeEnabled')?.addEventListener('change', function () {
    const box = document.getElementById('obBotAgyHomeBox');
    if (box) {
        box.hidden = !this.checked;
        if (this.checked && typeof window.animateSubPanel === 'function')
            window.animateSubPanel(box);
    }
});
document.getElementById('obSaveAgyBinBtn').addEventListener('click', async function () {
    this.disabled = true;
    const statusEl = document.getElementById('obAgyBinStatus');
    try {
        const backendMode = document.getElementById('obAgyBackendMode').value;
        const binaryPath = document.getElementById('obAgyBinInput').value.trim();
        const botAgyHomeEnabled = Boolean(document.getElementById('obBotAgyHomeEnabled')?.checked);
        const botAgyHomePath = document.getElementById('obBotAgyHomeInput')?.value?.trim() || '';
        const externalApi = collectExternalApiFormPayload();
        const r = await api('/api/agy/config', 'POST', {
            backendMode,
            binaryPath,
            botAgyHomeEnabled,
            botAgyHomePath,
            externalApi,
        });
        if (r.ok) {
            renderExternalApiPanel(r);
            renderBotAgyHomePanel(r);
            renderAgyEngineBadge(r);
            const syncTip = r.credentialSync?.hasCredentials
                ? `（已同步桌面端 ${r.credentialSync.syncedCount ?? 0} 项登录凭据）`
                : '';
            showConsoleToast(`✅ AI 推理引擎设置已保存生效${syncTip}`);
            await loadOnboardingConfig();
            if (typeof refreshDshModel === 'function') {
                await refreshDshModel(true);
            }
            await refresh();
        }
        else {
            statusEl.textContent = '❌ ' + (r.error || '保存失败');
            statusEl.className = 'meta err';
        }
    }
    catch (err) {
        statusEl.textContent = '❌ ' + (err?.message ?? err);
        statusEl.className = 'meta err';
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('obSyncBotHomeCredsBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const credEl = document.getElementById('obBotAgyHomeCredStatus');
    if (credEl) {
        credEl.textContent = '正在从桌面主目录安全同步登录凭据（自动剔除第三方 MCP 与钩子）…';
        credEl.className = 'meta';
    }
    try {
        const botAgyHomePath = document.getElementById('obBotAgyHomeInput')?.value?.trim() || '';
        const r = await api('/api/agy/bot-home/sync', 'POST', { botAgyHomePath });
        if (r?.ok) {
            renderBotAgyHomePanel({ botAgyHomeEnabled: true, botAgyHomePath, botAgyHomeStatus: r.botAgyHomeStatus });
            if (r.hasCredentials) {
                showConsoleToast(`✅ 已同步 ${r.syncedCount ?? 0} 项至隔离目录，请确认客户端登录状态`);
            }
            else {
                showConsoleToast('⚠️ 桌面主目录暂未检测到 CLI 凭据文件，请使用右侧终端引导登录');
            }
        }
        else if (credEl) {
            credEl.textContent = '❌ ' + (r?.error || '同步凭据失败');
            credEl.className = 'meta err';
        }
    }
    catch (err) {
        if (credEl) {
            credEl.textContent = '❌ ' + (err?.message ?? err);
            credEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('obLaunchBotHomeLoginBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    try {
        const botAgyHomePath = document.getElementById('obBotAgyHomeInput')?.value?.trim() || '';
        const r = await api('/api/agy/bot-home/login', 'POST', { botAgyHomePath });
        if (r?.loginCommand) {
            const cmdEl = document.getElementById('obBotAgyHomeLoginCmd');
            if (cmdEl)
                cmdEl.textContent = r.loginCommand;
        }
        if (r?.ok && r.launched) {
            showConsoleToast('🔑 已拉起独立隔离终端窗口，请在终端中完成 agy login 后回到此处查看状态');
        }
        else if (r?.ok && r.fallbackCopy) {
            await copyTextWithFallback(r.loginCommand || '');
            showConsoleToast('📋 当前系统无桌面终端窗口，已为你复制隔离目录登录命令');
        }
        else {
            showConsoleToast('❌ ' + (r?.error || '无法启动终端登录，请直接复制下方命令执行'));
        }
    }
    catch (err) {
        showConsoleToast('❌ ' + (err?.message ?? err));
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('obCopyBotHomeLoginCmdBtn')?.addEventListener('click', async () => {
    const cmdEl = document.getElementById('obBotAgyHomeLoginCmd');
    const txt = cmdEl?.textContent || '';
    if (await copyTextWithFallback(txt)) {
        showConsoleToast('📋 已复制隔离目录 agy login 命令');
    }
    else {
        selectElementText(cmdEl);
        showConsoleToast('已选中命令文本，请按 Ctrl+C 复制');
    }
});
