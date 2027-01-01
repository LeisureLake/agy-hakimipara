'use strict';
// 小模型与唤醒预判统一中枢 (public/views/small-model-hub.js)
// 将原分散在「猫猫记忆 -> 语义增强」「发言模式 -> 水话过滤」「好感/换窗压缩」的小模型配置收拢至运行总览「模型与思考强度」主卡下方。
{
    const byId = (id) => document.getElementById(id);
    let hubState = {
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
    const { populateModelDropdown, encodeStrategyValue, isLegacyFlash } = (function createModelCatalog() {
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
                if (!id || seen[id] || isLegacyFlash(id) || isLegacyFlash(item.name))
                    return;
                seen[id] = true;
                out.push({ id: id, label: item.name && item.name !== id ? item.name + ' · ' + id : id });
            });
            var preferred = out.findIndex(function (item) {
                return item.id === 'gemini-4-hydrogen-low';
            });
            if (preferred < 0)
                preferred = out.findIndex(function (item) {
                    return /-low$/i.test(item.id);
                });
            if (preferred >= 0) {
                var low = out.splice(preferred, 1)[0];
                low.label += '（推荐）';
                out.unshift(low);
            }
            return out;
        }
        function encodeModelOptionValue(sem) {
            if (!sem || !sem.enabled)
                return 'off';
            if (sem.backend === 'openai-compatible')
                return 'custom-openai';
            var m = String(sem.antigravityModel || 'gemini-4-hydrogen-low').trim() || 'gemini-4-hydrogen-low';
            return isLegacyFlash(m) ? 'reselect' : 'agy:' + m;
        }
        function encodeStrategyValue(sj, sem) {
            var mode = (sj && sj.mode) || 'shadow';
            if (mode === 'off')
                return 'off';
            if (mode === 'shadow')
                return 'shadow';
            var driver = (sj && sj.judgeDriver) || 'hybrid';
            var hasSmallModel = Boolean(sem && sem.enabled);
            if (!hasSmallModel || driver === 'rule-only' || (!sem.llmSilenceJudgeEnabled && driver !== 'llm-all')) {
                return 'rule_active';
            }
            if (driver === 'llm-all')
                return 'llm_all_active';
            return 'hybrid_active';
        }
        function populateModelDropdown(currentSem) {
            var sel = byId('smhModelSelect');
            if (!sel)
                return;
            var curVal = encodeModelOptionValue(currentSem);
            var catalog = collectCatalogLightModels();
            var hasCurAgy = false;
            if (curVal.indexOf('agy:') === 0) {
                var targetId = curVal.slice(4);
                hasCurAgy = catalog.some(function (x) {
                    return x.id === targetId;
                });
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
            if (sel.value !== curVal)
                sel.value = 'off';
        }
        return { populateModelDropdown, encodeStrategyValue, isLegacyFlash };
    })();
    const { bindChannel, syncCustomOpenaiVisibility } = (function createChannelInputs() {
        function syncCustomOpenaiVisibility() {
            var sel = byId('smhModelSelect');
            var box = byId('smhOpenaiBox');
            if (!sel || !box)
                return;
            box.hidden = sel.value !== 'custom-openai';
        }
        // 主备共用相同的身份规则。回显只适用于当时的地址和模型，改动后需重新勾选。
        function bindChannel(url, model, toggle, edited) {
            const identity = () => JSON.stringify([url?.value.trim().replace(/\/+$/, ''), model?.value.trim()]);
            let target = identity();
            function read() {
                const next = identity();
                if (target !== next) {
                    target = next;
                    if (toggle)
                        toggle.checked = false;
                    edited?.();
                }
                return {
                    baseUrl: url?.value.trim() || '',
                    model: model?.value.trim() || '',
                    disableThinking: toggle?.checked,
                };
            }
            if (url && model)
                url.oninput = model.oninput = read;
            toggle?.addEventListener('change', () => {
                target = identity();
                edited?.();
            });
            return {
                read,
                load(baseUrl, name, disabled) {
                    if (url)
                        url.value = baseUrl || '';
                    if (model)
                        model.value = name || '';
                    if (toggle)
                        toggle.checked = disabled === true;
                    target = identity();
                },
            };
        }
        return { bindChannel, syncCustomOpenaiVisibility };
    })();
    let primaryEdits = 0;
    let thinkingScope = byId('smhDisableThinkingScope');
    thinkingScope?.addEventListener('change', () => {
        primaryEdits++;
    });
    let primary = bindChannel(byId('smhOpenaiUrl'), byId('smhOpenaiModel'), byId('smhDisableThinking'), () => {
        primaryEdits++;
    });
    let fallbackList = byId('smhFallbacks');
    let addFallback = byId('smhAddFallback');
    let fallbackEdits = 0;
    let fallbackRevision;
    let snapshotSeq = 0;
    const { loadFallbackRows, setVal, setChk, renderStatsLine, syncLegacyMirrorInputs, readFallbacks, updateFallbackOrder, appendFallback } = (function createFallbackSettings() {
        function updateFallbackOrder() {
            addFallback.disabled = fallbackList.children.length >= 5;
            for (const row of Array.from(fallbackList.children)) {
                row.querySelector('[data-up]').disabled = !row.previousElementSibling;
                row.querySelector('[data-down]').disabled = !row.nextElementSibling;
            }
        }
        function appendFallback(entry) {
            const row = byId('smhFallbackRow').content.firstElementChild.cloneNode(true);
            const field = (selector) => row.querySelector(selector);
            row.dataset.id = entry.id || '';
            field('[data-enabled]').checked = entry.enabled !== false;
            row.channel = bindChannel(field('[type=url]'), field('[type=text]'), field('[data-disable-thinking]'));
            row.channel.load(entry.baseUrl, entry.model, entry.disableThinking);
            const key = field('[type=password]');
            const clear = field('[data-clear]');
            clear.parentElement.hidden = !entry.hasApiKey;
            if (entry.hasApiKey)
                key.placeholder = '留空保留已保存密钥';
            clear.onchange = () => {
                key.disabled = clear.checked;
            };
            row.oninput = () => {
                fallbackEdits++;
            };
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
                const { baseUrl, model, disableThinking } = row.channel.read();
                const clear = row.querySelector('[data-clear]').checked;
                const apiKey = clear ? '' : row.querySelector('[type=password]').value.trim();
                const clearApiKey = clear || (!id && !apiKey);
                let url;
                try {
                    url = new URL(baseUrl);
                }
                catch {
                    globalThis.noteFallback?.('small-model-hub:lookup:readFallbacks.URL');
                }
                if (!model || !url || !/^https?:\/\/[^/?#@\\\s]+(?:\/[^?#\\\s]*)?$/i.test(baseUrl)) {
                    throw new Error('请检查备用模型 ' + (i + 1) + ' 的名称和 HTTP(S) 地址');
                }
                return { id, enabled, baseUrl, model, disableThinking, apiKey, clearApiKey };
            });
        }
        function renderStatsLine(stats) {
            var el = byId('smhStatsSummary');
            if (!el)
                return;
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
        function setChk(id, val) {
            var n = byId(id);
            if (n)
                n.checked = Boolean(val);
        }
        function setVal(id, val) {
            var n = byId(id);
            if (n && document.activeElement !== n)
                n.value = String(val == null ? '' : val);
        }
        function syncLegacyMirrorInputs(data) {
            if (!data)
                return;
            var sem = data.semanticAux || {};
            var sj = data.silenceJudge || {};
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
            var sjVal = byId('sjThresholdVal');
            if (sjVal)
                sjVal.textContent = (pct / 100).toFixed(2);
        }
        return { loadFallbackRows, setVal, setChk, renderStatsLine, syncLegacyMirrorInputs, readFallbacks, updateFallbackOrder,
            appendFallback };
    })();
    const { applyHubSnapshotToDom, refreshSmallModelHub } = (function createModelSettings() {
        function applyHubSnapshotToDom(data) {
            if (!data || !data.ok)
                return;
            hubState.loaded = true;
            hubState.semanticAux = data.semanticAux || {};
            hubState.silenceJudge = data.silenceJudge || { mode: 'shadow', threshold: 0.45, judgeDriver: 'hybrid' };
            hubState.silenceStats = data.silenceStats || null;
            hubState.tasks = Object.assign({}, hubState.tasks, data.tasks || {});
            populateModelDropdown(hubState.semanticAux);
            syncCustomOpenaiVisibility();
            if (fallbackList && !fallbackEdits)
                loadFallbackRows(hubState.semanticAux);
            var stratEl = byId('smhStrategySelect');
            if (stratEl) {
                stratEl.value = encodeStrategyValue(hubState.silenceJudge, hubState.semanticAux);
            }
            if (!primaryEdits) {
                const sem = hubState.semanticAux;
                primary.load(sem.openaiBaseUrl, sem.openaiChatModel, sem.disableThinking);
                if (thinkingScope)
                    thinkingScope.value = sem.disableThinkingScope === 'all' ? 'all' : 'silence_only';
            }
            var keyEl = byId('smhOpenaiKey');
            if (keyEl) {
                keyEl.placeholder = hubState.semanticAux.hasOpenaiApiKey
                    ? '已保存密钥（留空保持不变，不填则自动复用主 API Key）'
                    : '留空可自动复用主聊天 API Key';
            }
            var thPct = Math.round((Number(hubState.silenceJudge.threshold) || 0.45) * 100);
            var thLabel = byId('smhThresholdVal');
            setVal('smhThresholdSlider', thPct);
            if (thLabel)
                thLabel.textContent = (thPct / 100).toFixed(2);
            setVal('smhLlmStrictness', hubState.silenceJudge.llmStrictness ?? 'relaxed');
            setVal('smhLlmCustomHint', hubState.silenceJudge.llmCustomHint);
            setChk('smhCleanupSemantic', hubState.semanticAux.deleteCompletedSemanticTurn === true);
            renderMemorySettings(hubState.semanticAux);
            setChk('smhTaskSleepChk', hubState.tasks.sleepLlmEnabled);
            setChk('smhPublicKnowledge', hubState.semanticAux.autoPromoteGlobalKnowledge === true);
            setChk('smhTaskRolloverChk', hubState.tasks.rolloverAutoSummary);
            setChk('smhTaskAffectionChk', hubState.tasks.affectionAutoBg);
            var hintEl = byId('smhCurrentModelHint');
            if (hintEl) {
                if (!hubState.semanticAux.enabled) {
                    hintEl.textContent = '当前：未启用小模型（零额外 Token 开销，水话过滤走纯本地规则打分）。';
                }
                else if (hubState.semanticAux.backend === 'openai-compatible') {
                    hintEl.textContent =
                        '当前：外部小模型 ' +
                            (hubState.semanticAux.openaiChatModel || 'gpt-4o-mini') +
                            ' · 仅输出极短 JSON / YES-NO，实测约 100 Token/次。';
                }
                else {
                    if (isLegacyFlash(hubState.semanticAux.antigravityModel)) {
                        hintEl.textContent = '旧配置仍在使用，请选择可用的 Low 档、自定义 API 或本地规则。';
                    }
                    else
                        hintEl.textContent =
                            '当前：内置 ' +
                                (hubState.semanticAux.antigravityModel || 'gemini-4-hydrogen-low') +
                                ' · 免配 Key，单次预判仅约 100 Token。';
                }
            }
            renderStatsLine(hubState.silenceStats);
            syncLegacyMirrorInputs(data);
        }
        async function refreshSmallModelHub() {
            if (typeof api !== 'function' || hubState.saving)
                return;
            var seq = ++snapshotSeq;
            try {
                var res = await api('/api/small-model-hub');
                if (seq === snapshotSeq && res?.ok)
                    applyHubSnapshotToDom(res);
            }
            catch (_) {
                globalThis.noteFallback?.('small-model-hub:fallback:refreshSmallModelHub.api');
            }
        }
        return { applyHubSnapshotToDom, refreshSmallModelHub };
    })();
    const memoryForm = byId('smhMemory');
    let memoryDirty = false;
    memoryForm?.addEventListener('input', () => { memoryDirty = true; });
    function renderMemorySettings(sem) {
        if (!memoryForm || memoryDirty)
            return;
        setVal('smhMemoryBackend', sem.memoryModelBackend ?? 'inherit');
        setVal('smhMemoryAgy', sem.memoryAntigravityModel);
        setVal('smhMemoryBase', sem.memoryOpenaiBaseUrl);
        setVal('smhMemoryModel', sem.memoryOpenaiModel);
        setChk('smhMemoryFallback', sem.memoryModelFallbackToDefault !== false);
        setChk('smhMemoryNight', sem.autoMemberConsolidateEnabled === true);
        setVal('smhMemoryLimit', sem.autoMemberConsolidateMaxMembers ?? 5);
        setVal('smhMemoryMin', sem.autoMemberConsolidateMinPending ?? 5);
        byId('smhMemoryKey').placeholder = sem.hasMemoryOpenaiApiKey ? '留空保留，切换地址请重新输入' : '同址可沿用小模型密钥';
    }
    byId('smhMemorySave')?.addEventListener('click', async () => {
        if (hubState.saving || !memoryForm)
            return;
        const status = byId('smhMemoryStatus');
        const val = (id) => byId('smhMemory' + id).value.trim();
        const checked = (id) => byId('smhMemory' + id).checked;
        hubState.saving = true;
        memoryForm.inert = true;
        snapshotSeq++;
        status.textContent = '正在保存…';
        try {
            const semanticAux = { memoryModelBackend: val('Backend'), memoryAntigravityModel: val('Agy'),
                memoryOpenaiBaseUrl: val('Base'), memoryOpenaiModel: val('Model'), memoryOpenaiApiKey: val('Key'),
                clearMemoryOpenaiApiKey: checked('Clear'), memoryModelFallbackToDefault: checked('Fallback'),
                autoMemberConsolidateEnabled: checked('Night'), autoMemberConsolidateMaxMembers: Number(val('Limit')),
                autoMemberConsolidateMinPending: Number(val('Min')) };
            const result = await api('/api/small-model-hub', 'POST', { semanticAux });
            if (!result?.ok)
                throw Error(result?.error || '保存失败');
            byId('smhMemoryKey').value = '';
            byId('smhMemoryClear').checked = false;
            memoryDirty = false;
            renderMemorySettings(result.semanticAux);
            status.textContent = '记忆设置已保存';
        }
        catch (error) {
            status.textContent = String(error.message);
        }
        finally {
            memoryForm.inert = false;
            hubState.saving = false;
        }
    });
    function readStrictnessConfig() {
        return {
            llmStrictness: byId('smhLlmStrictness')?.value || 'relaxed',
            llmCustomHint: (byId('smhLlmCustomHint')?.value || '').trim().slice(0, 200),
        };
    }
    function buildSavePayloadFromDom() {
        var modelVal = byId('smhModelSelect')?.value || 'off';
        var stratVal = byId('smhStrategySelect')?.value || 'hybrid_active';
        var thPct = Number(byId('smhThresholdSlider')?.value || 45);
        var threshold = Math.min(0.85, Math.max(0.15, Number((thPct / 100).toFixed(2))));
        if (modelVal === 'reselect')
            throw new Error('请先重新选择小模型或本地规则');
        var semEnabled = modelVal !== 'off';
        var backend = modelVal === 'custom-openai' ? 'openai-compatible' : 'antigravity';
        var agyModel = modelVal.indexOf('agy:') === 0
            ? modelVal.slice(4)
            : (hubState.semanticAux && hubState.semanticAux.antigravityModel) || 'gemini-4-hydrogen-low';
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
        }
        else if (stratVal === 'shadow') {
            sjMode = 'shadow';
            judgeDriver = semEnabled ? 'hybrid' : 'rule-only';
            llmSilenceJudgeEnabled = semEnabled;
        }
        else if (stratVal === 'rule_active') {
            sjMode = 'active';
            judgeDriver = 'rule-only';
            llmSilenceJudgeEnabled = false;
        }
        else if (stratVal === 'llm_all_active') {
            sjMode = 'active';
            judgeDriver = 'llm-all';
            llmSilenceJudgeEnabled = true;
        }
        else {
            sjMode = 'active';
            judgeDriver = 'hybrid';
            llmSilenceJudgeEnabled = true;
        }
        var sleepChk = Boolean(byId('smhTaskSleepChk')?.checked);
        var rollChk = Boolean(byId('smhTaskRolloverChk')?.checked);
        var affChk = Boolean(byId('smhTaskAffectionChk')?.checked);
        var semPatch = {
            enabled: semEnabled,
            backend: backend,
            antigravityModel: agyModel,
            llmSilenceJudgeEnabled: llmSilenceJudgeEnabled,
            deleteCompletedSemanticTurn: byId('smhCleanupSemantic')?.checked === true,
            sleepLlmEnabled: sleepChk,
            autoPromoteGlobalKnowledge: byId('smhPublicKnowledge')?.checked === true,
        };
        if (backend === 'openai-compatible') {
            const channel = primary.read();
            semPatch.openaiBaseUrl = channel.baseUrl;
            semPatch.openaiChatModel = channel.model;
            if (channel.disableThinking !== undefined)
                semPatch.disableThinking = channel.disableThinking;
            if (thinkingScope)
                semPatch.disableThinkingScope = thinkingScope.value;
            var k = byId('smhOpenaiKey')?.value?.trim() || '';
            if (k)
                semPatch.openaiApiKey = k;
        }
        return {
            silenceJudge: {
                mode: sjMode,
                threshold: threshold,
                judgeDriver: judgeDriver,
                ...readStrictnessConfig(),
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
        if (typeof api !== 'function' || hubState.saving)
            return;
        hubState.saving = true;
        snapshotSeq++;
        var statusMsg = byId('smhSaveStatus');
        if (statusMsg)
            statusMsg.textContent = '保存中…';
        try {
            var payload = buildSavePayloadFromDom();
            var primaryVersion = primaryEdits;
            var edits = fallbackEdits;
            var draftError = '';
            // 任务开关和预判设置独立保存。只有明确点击保存或测速才提交备用地址。
            if (edits && action !== 'auto' && payload.semanticAux.backend === 'openai-compatible') {
                try {
                    payload.semanticAux.openaiFallbacks = readFallbacks();
                    payload.semanticAux.openaiFallbacksRevision = fallbackRevision;
                    fallbackList.inert = true;
                    addFallback.disabled = true;
                }
                catch (err) {
                    if (action === 'test')
                        throw err;
                    draftError = '，' + err.message;
                }
            }
            var res = await api('/api/small-model-hub', 'POST', payload);
            if (!res?.ok)
                throw new Error(res?.error || '未能保存配置');
            var keyEl = byId('smhOpenaiKey');
            if (keyEl)
                keyEl.value = '';
            if (payload.semanticAux.openaiFallbacks) {
                fallbackRevision = res.semanticAux.openaiFallbacksRevision;
                if (edits === fallbackEdits)
                    fallbackEdits = 0;
            }
            var sentPrimary = payload.semanticAux.backend === 'openai-compatible';
            if (sentPrimary && primaryVersion === primaryEdits)
                primaryEdits = 0;
            applyHubSnapshotToDom(res);
            var pendingPrimary = sentPrimary && primaryEdits;
            if (fallbackEdits || pendingPrimary) {
                var pending = '其他设置已生效' +
                    (fallbackEdits ? '，备用列表未保存' + draftError : '') +
                    (pendingPrimary ? '，主通道修改未保存' : '');
                if (statusMsg)
                    statusMsg.textContent = pending;
                if (typeof showConsoleToast === 'function')
                    showConsoleToast(pending);
                return false;
            }
            if (statusMsg)
                statusMsg.textContent = '已生效';
            if (toastText && typeof showConsoleToast === 'function')
                showConsoleToast(toastText);
            return true;
        }
        catch (err) {
            const failureReason = (err?.message || err);
            if (statusMsg)
                statusMsg.textContent = '保存失败：' + failureReason;
            if (typeof showConsoleToast === 'function')
                showConsoleToast('❌ 小模型配置保存失败：' + failureReason);
        }
        finally {
            if (fallbackList?.inert) {
                fallbackList.inert = false;
                updateFallbackOrder();
            }
            hubState.saving = false;
        }
    }
    function bindSmallModelHubEvents() {
        var panel = byId('smallModelHubPanel');
        if (!panel || panel.dataset.smhBound === '1')
            return;
        panel.dataset.smhBound = '1';
        const share = byId('smhPublicKnowledge');
        share?.addEventListener('change', async () => {
            share.disabled = true;
            try {
                if (!await saveSmallModelHub('已更新公共知识卡片设置')) {
                    share.checked = hubState.semanticAux?.autoPromoteGlobalKnowledge === true;
                }
            }
            finally {
                share.disabled = false;
            }
        });
        addFallback?.addEventListener('click', function () {
            if (fallbackList.children.length >= 5)
                return;
            appendFallback({});
            fallbackEdits++;
            updateFallbackOrder();
            fallbackList.lastElementChild.querySelector('[type=url]').focus();
        });
        byId('smhReloadFallbacks')?.addEventListener('click', async function () {
            if (hubState.saving)
                return;
            const edits = fallbackEdits;
            if (edits && !(await uiConfirm('放弃未保存的备用模型草稿并重载最新列表？')))
                return;
            if (hubState.saving || edits !== fallbackEdits)
                return;
            const seq = ++snapshotSeq;
            const status = byId('smhSaveStatus');
            try {
                const res = await api('/api/small-model-hub');
                if (seq !== snapshotSeq || edits !== fallbackEdits)
                    return;
                const sem = res?.semanticAux;
                if (!res?.ok || !Array.isArray(sem?.openaiFallbacks) || !sem.openaiFallbacksRevision)
                    throw new Error();
                loadFallbackRows(sem);
                status.textContent = '已重载备用列表';
            }
            catch {
                if (seq === snapshotSeq)
                    status.textContent = '重载失败，已保留草稿';
            }
        });
        byId('smhModelSelect')?.addEventListener('change', function () {
            syncCustomOpenaiVisibility();
            var val = this.value;
            var stratEl = byId('smhStrategySelect');
            // 选了具体小模型且原先在纯规则档时，顺手切到省流推荐档；选了不使用小模型且原先在小模型档时，回退纯规则档
            if (val !== 'off' && stratEl && stratEl.value === 'rule_active') {
                stratEl.value = 'hybrid_active';
            }
            else if (val === 'off' &&
                stratEl &&
                (stratEl.value === 'hybrid_active' || stratEl.value === 'llm_all_active')) {
                stratEl.value = 'rule_active';
            }
            if (val !== 'custom-openai') {
                void saveSmallModelHub('✅ 小模型与唤醒预判已即时生效');
            }
        });
        byId('smhStrategySelect')?.addEventListener('change', function () {
            void saveSmallModelHub('✅ 唤醒预判范围已更新');
        });
        byId('smhThresholdSlider')?.addEventListener('input', function () {
            var lbl = byId('smhThresholdVal');
            if (lbl)
                lbl.textContent = (Number(this.value || 45) / 100).toFixed(2);
        });
        byId('smhThresholdSlider')?.addEventListener('change', function () {
            void saveSmallModelHub('✅ 预判严格度已更新');
        });
        ['smhCleanupSemantic', 'smhTaskSleepChk', 'smhTaskRolloverChk', 'smhTaskAffectionChk', 'smhLlmStrictness', 'smhLlmCustomHint'].forEach(function (cid) {
            byId(cid)?.addEventListener('change', function () {
                void saveSmallModelHub('✅ 小模型与唤醒精判设置已同步');
            });
        });
        byId('smhOpenaiSaveBtn')?.addEventListener('click', function () {
            void saveSmallModelHub('✅ 自定义小模型 API 已保存生效', 'save');
        });
        byId('smhTestBtn')?.addEventListener('click', async function () {
            if (typeof api !== 'function')
                return;
            var statusMsg = byId('smhSaveStatus');
            try {
                if (!(await saveSmallModelHub('', 'test')))
                    return;
                if (statusMsg)
                    statusMsg.textContent = '测速中…';
                var r = await api('/api/semantic-aux/test', 'POST', { openaiFallbacksRevision: fallbackRevision });
                if (r && r.chat && r.chat.ok) {
                    var prefix = r.chat.position ? '#' + r.chat.position + ' ' : '';
                    var txt = '连通正常 (' + prefix + r.chat.model + ' · ' + r.chat.latencyMs + 'ms)';
                    if (statusMsg)
                        statusMsg.textContent = txt;
                    if (typeof showConsoleToast === 'function')
                        showConsoleToast('✅ 小模型' + txt);
                }
                else {
                    var errTxt = (r && r.chat && r.chat.error) || (r && r.error) || '未连通';
                    if (statusMsg)
                        statusMsg.textContent = '测试失败：' + errTxt;
                    if (typeof showConsoleToast === 'function')
                        showConsoleToast('❌ 小模型连通失败：' + errTxt);
                }
            }
            catch (err) {
                if (statusMsg)
                    statusMsg.textContent = '测试失败：' + (err?.message || err);
            }
        });
        byId('smhResetStatsBtn')?.addEventListener('click', async function () {
            if (typeof api !== 'function' || hubState.saving)
                return;
            var seq = ++snapshotSeq;
            try {
                var r = await api('/api/small-model-hub', 'POST', { resetStats: true });
                if (seq === snapshotSeq && r?.ok) {
                    applyHubSnapshotToDom(r);
                    if (typeof showConsoleToast === 'function')
                        showConsoleToast('✅ 已清空唤醒预判统计');
                }
            }
            catch (_) {
                globalThis.noteFallback?.('small-model-hub:fallback:bindSmallModelHubEvents.api');
            }
        });
        // 跨页面「去总览配置小模型」快捷跳转按钮
        document.querySelectorAll('[data-jump-small-model-hub]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var ovBtn = document.querySelector('#mainNav .nav-item[data-view="overview"]');
                if (ovBtn && typeof ovBtn.click === 'function')
                    ovBtn.click();
                setTimeout(function () {
                    var target = byId('smallModelHubPanel');
                    if (target && typeof target.scrollIntoView === 'function') {
                        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }
                }, 120);
            });
        });
    }
    window.updateSmallModelCatalog = function () {
        var value = byId('smhModelSelect')?.value || 'off';
        if (value === 'reselect')
            return populateModelDropdown(hubState.semanticAux);
        populateModelDropdown({
            enabled: value !== 'off',
            backend: value === 'custom-openai' ? 'openai-compatible' : 'antigravity',
            antigravityModel: value.slice(4),
        });
    };
    window.refreshSmallModelHub = refreshSmallModelHub;
    function boot() {
        bindSmallModelHubEvents();
        void refreshSmallModelHub();
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    }
    else {
        boot();
    }
}
