function presetNode(id) {
    return document.getElementById(id);
}
function openV2PresetEditor({ mode = 'create', id = '', initialName = '' } = {}) {
    const bar = presetNode('v2PresetEditorBar');
    const label = presetNode('v2PresetEditorLabel');
    const input = presetNode('v2PresetNameInput');
    const confirmBtn = presetNode('v2PresetEditorConfirmBtn');
    if (!bar || !input)
        return;
    v2PresetEditorState = { mode, id: String(id || '') };
    const existingCount = Array.isArray(v2CustomPresetsCache) ? v2CustomPresetsCache.length : 0;
    if (mode === 'rename') {
        if (label)
            label.textContent = '重命名预设：';
        if (confirmBtn)
            confirmBtn.textContent = '确认改名';
        input.value = initialName || '';
    }
    else {
        if (label)
            label.textContent = '另存当前设置为预设：';
        if (confirmBtn)
            confirmBtn.textContent = '保存预设';
        input.value = initialName || `场景预设 ${existingCount + 1}`;
    }
    bar.hidden = false;
    requestAnimationFrame(() => {
        input.focus();
        input.select();
    });
}
function closeV2PresetEditor() {
    const bar = presetNode('v2PresetEditorBar');
    if (bar)
        bar.hidden = true;
}
function getWakePresets() {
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
    return presets;
}
presetNode('obApplyEcoPresetBtn')?.addEventListener('click', () => applyV2WakeEcoPreset('eco'));
presetNode('v2SaveCustomPresetBtn')?.addEventListener('click', () => openV2PresetEditor({ mode: 'create' }));
presetNode('v2PresetEditorConfirmBtn')?.addEventListener('click', () => {
    void submitV2PresetEditor();
});
presetNode('v2PresetEditorCancelBtn')?.addEventListener('click', () => closeV2PresetEditor());
presetNode('v2PresetNameInput')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
        ev.preventDefault();
        void submitV2PresetEditor();
    }
    else if (ev.key === 'Escape') {
        ev.preventDefault();
        closeV2PresetEditor();
    }
});
document.querySelectorAll('[data-v2-eco-preset]').forEach((btn) => {
    btn.addEventListener('click', () => applyV2WakeEcoPreset(btn.dataset.v2EcoPreset));
});
presetNode('v2CustomPresetsList')?.addEventListener('click', (ev) => {
    const actEl = ev.target.closest('[data-v2-custom-act]');
    if (actEl) {
        ev.preventDefault();
        ev.stopPropagation();
        const act = actEl.dataset.v2CustomAct;
        const id = actEl.dataset.id || '';
        const found = (Array.isArray(v2CustomPresetsCache) ? v2CustomPresetsCache : []).find((p) => p.id === id);
        if (act === 'overwrite') {
            void saveV2CustomPreset({ silent: false, id, name: found?.name || '', createNew: false, setActive: true });
        }
        else if (act === 'rename') {
            openV2PresetEditor({ mode: 'rename', id, initialName: found?.name || '' });
        }
        else if (act === 'delete') {
            if (v2PresetDeleteArmedId !== id) {
                v2PresetDeleteArmedId = id;
                actEl.textContent = '确认?';
                actEl.classList.add('is-confirming');
                if (v2PresetDeleteArmedTimer)
                    clearTimeout(v2PresetDeleteArmedTimer);
                v2PresetDeleteArmedTimer = setTimeout(() => {
                    if (v2PresetDeleteArmedId === id)
                        v2PresetDeleteArmedId = '';
                    if (actEl.isConnected) {
                        actEl.textContent = '×';
                        actEl.classList.remove('is-confirming');
                    }
                }, 3000);
                return;
            }
            if (v2PresetDeleteArmedTimer)
                clearTimeout(v2PresetDeleteArmedTimer);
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
    const panel = presetNode('v2WakeMonitorPanel');
    if (!panel || panel.__v2WakeToolbarBound)
        return;
    panel.__v2WakeToolbarBound = true;
    presetNode('v2WakeSearchInput')?.addEventListener('input', () => {
        __v2WakeCurrentPage = 1;
        void renderV2WakeMonitor({ useCache: true });
    });
    for (const id of ['v2WakeScopeSelect', 'v2WakeSortSelect', 'v2WakePageSize']) {
        presetNode(id)?.addEventListener('change', () => {
            __v2WakeCurrentPage = 1;
            void renderV2WakeMonitor({ useCache: true });
        });
    }
    presetNode('v2WakeFoldAllBtn')?.addEventListener('click', () => {
        const listEl = presetNode('v2WakeMonitorList');
        const keys = Array.from(listEl?.querySelectorAll('[data-wake-card-key]') || [])
            .map((el) => el.dataset.wakeCardKey)
            .filter((id) => Boolean(id));
        if (!keys.length)
            return;
        const allOpen = keys.every((k) => __v2WakeExpandedKeys.has(k));
        for (const k of keys) {
            if (allOpen)
                __v2WakeExpandedKeys.delete(k);
            else
                __v2WakeExpandedKeys.add(k);
        }
        void renderV2WakeMonitor({ useCache: true });
    });
}
function syncWakeModelControls(r) {
    if (r.globalModel && typeof msGlobalModelState === 'object') {
        if (r.globalModel.model)
            msGlobalModelState.model = String(r.globalModel.model);
        if (r.globalModel.effort)
            msGlobalModelState.effort = String(r.globalModel.effort);
    }
    if (r.sessionModelOverrides &&
        typeof r.sessionModelOverrides === 'object' &&
        typeof msSessionModelOverrides !== 'undefined') {
        msSessionModelOverrides = r.sessionModelOverrides;
        if (typeof renderModelScopeSidebar === 'function')
            renderModelScopeSidebar();
        if (typeof selectModelStudioScope === 'function' && typeof msSelectedScopeKey === 'string') {
            selectModelStudioScope(msSelectedScopeKey, { animate: false });
        }
    }
}
async function renderV2WakeMonitor({ useCache = false } = {}) {
    const listEl = presetNode('v2WakeMonitorList');
    const sumEl = presetNode('v2WakeMonitorSummary');
    const pagerEl = presetNode('v2WakePager');
    const foldAllBtn = presetNode('v2WakeFoldAllBtn');
    if (!listEl)
        return;
    ensureV2WakeToolbarBound();
    try {
        if (!window.__msCatalogLoaded && typeof refreshDshModel === 'function') {
            try {
                await refreshDshModel(false, { keepMsg: true });
            }
            catch {
                globalThis.noteFallback?.('onboarding-presets-and-doctor:fallback:renderV2WakeMonitor.refreshDshModel');
            }
        }
        const r = useCache && __v2WakeLastStatesResp?.ok ? __v2WakeLastStatesResp : await api('/api/socialV2/states');
        if (!r || !r.ok) {
            listEl.innerHTML = `<div class="meta err">读取失败：${esc(r?.error || '未知错误')}</div>`;
            if (pagerEl)
                pagerEl.hidden = true;
            return;
        }
        __v2WakeLastStatesResp = r;
        syncWakeModelControls(r);
        const allConvs = Array.isArray(r.conversations) ? r.conversations : [];
        const lim = r.limits || {};
        const maxHour = Number(lim.maxWakePerHour) || 0;
        const recProb = Number(lim.recommendedProbability ?? 0.05);
        const isGroupWakeKey = (k) => /^(?:(?:qq|wechat):)?group:/.test(String(k || ''));
        const getName = (k, c = null) => {
            if (c && c.displayName)
                return String(c.displayName);
            return typeof getLiveSessionDisplayName === 'function' ? String(getLiveSessionDisplayName(k) || '') : '';
        };
        const scopeVal = presetNode('v2WakeScopeSelect')?.value || 'allowed_groups';
        const sortVal = presetNode('v2WakeSortSelect')?.value || 'wakes_desc';
        const pageSize = Math.max(5, Math.min(100, Number(presetNode('v2WakePageSize')?.value) || 10));
        const searchQ = String(presetNode('v2WakeSearchInput')?.value || '')
            .trim()
            .toLowerCase();
        const convs = allConvs.filter((c) => {
            if (scopeVal === 'allowed_groups' && (c.isAllowed === false || !isGroupWakeKey(c.key)))
                return false;
            if (scopeVal === 'allowed_all' && c.isAllowed === false)
                return false;
            return !searchQ || `${getName(c.key, c)} ${c.rawId || ''} ${c.key}`.toLowerCase().includes(searchQ);
        });
        if (sumEl) {
            const gM = (r.groupAccessMode ?? r.accessMode) === 'blacklist' ? 'blacklist' : 'whitelist';
            const pM = (r.privateAccessMode ?? r.accessMode) === 'blacklist' ? 'blacklist' : 'whitelist';
            const modeNote = gM === pM
                ? gM === 'blacklist'
                    ? '黑名单模式'
                    : '白名单模式'
                : `群${gM === 'blacklist' ? '黑名单' : '白名单'} / 私聊${pM === 'blacklist' ? '黑名单' : '白名单'}`;
            sumEl.textContent = `${modeNote} · 匹配 ${convs.length} / ${allConvs.length} 项 · 常规上限 ${maxHour ? `${maxHour} 次/时` : '不限'} · ${lim.lockAgentWakeOverride !== false ? '🔒 档位已锁定' : '🔓 允许猫自调'}`;
        }
        if (!convs.length) {
            listEl.innerHTML = allConvs.length
                ? '<div class="meta">当前筛选条件下没有匹配的会话（可切换上方准入范围或清空搜索词）。</div>'
                : '<div class="meta">暂无群聊/私聊唤醒状态记录，群里发一条消息后即在此实时显示。</div>';
            if (pagerEl)
                pagerEl.hidden = true;
            return;
        }
        const page = createWakePage(isGroupWakeKey, getName, r, convs, sortVal, pageSize, foldAllBtn, pagerEl);
        listEl.innerHTML = page.pageConvs.map(c => renderWakeCard(c, page, isGroupWakeKey, getName, maxHour, recProb)).join('');
        bindWakeCardActions(listEl, foldAllBtn, page.pageConvs);
        bindWakeGroupSettings(listEl);
    }
    catch (err) {
        listEl.innerHTML = `<div class="meta err">监控读取失败：${esc(err?.message ?? err)}</div>`;
    }
}
function createWakePage(isGroupWakeKey, getName, r, convs, sortVal, pageSize, foldAllBtn, pagerEl) {
    const sessionOverrides = r.sessionWakeOverrides && typeof r.sessionWakeOverrides === 'object' ? r.sessionWakeOverrides : {};
    const presetBadgeMap = {
        at_only: '<span class="pill apple-badge-amber">🔕 仅 @ 唤醒</span>',
        eco: '<span class="pill">🌱 省流预设</span>',
        balanced: '<span class="pill">⚖️ 均衡预设</span>',
        lively: '<span class="pill b">🔥 活跃预设</span>',
    };
    const globalModelParts = typeof getModelDisplayParts === 'function'
        ? getModelDisplayParts(r.globalModel?.model || msGlobalModelState?.model || '', r.globalModel?.effort || msGlobalModelState?.effort || 'medium')
        : {
            cleanName: r.globalModel?.model || '默认模型',
            effort: r.globalModel?.effort || 'medium',
            effortTitle: r.globalModel?.effort || 'medium',
            summary: r.globalModel?.model || '默认模型',
        };
    const availableFamilies = Array.isArray(msFamilies) ? msFamilies : [];
    const effortDefsList = Array.isArray(MS_EFFORT_DEFS)
        ? MS_EFFORT_DEFS
        : [
            { id: 'low', title: '低 · Low' },
            { id: 'medium', title: '中 · Medium' },
            { id: 'high', title: '高 · High' },
            { id: 'xhigh', title: '极高 · XHigh' },
        ];
    convs.sort((a, b) => {
        const ag = isGroupWakeKey(a.key) ? 0 : 1;
        const bg = isGroupWakeKey(b.key) ? 0 : 1;
        if (ag !== bg)
            return ag - bg;
        if (sortVal === 'reply_desc')
            return (Number(b.lastAiReplyAt) || 0) - (Number(a.lastAiReplyAt) || 0);
        if (sortVal === 'prob_desc') {
            const diffP = (Number(b.wakeConfig?.triggers?.probability) || 0) - (Number(a.wakeConfig?.triggers?.probability) || 0);
            if (diffP !== 0)
                return diffP;
        }
        if (sortVal === 'name_asc')
            return (getName(a.key, a) || a.key).localeCompare(getName(b.key, b) || b.key, 'zh-CN');
        const diffW = (Number(b.wakesLastHour) || 0) - (Number(a.wakesLastHour) || 0);
        return diffW !== 0 ? diffW : (Number(b.lastAiReplyAt) || 0) - (Number(a.lastAiReplyAt) || 0);
    });
    const totalPages = Math.max(1, Math.ceil(convs.length / pageSize));
    if (__v2WakeCurrentPage > totalPages)
        __v2WakeCurrentPage = totalPages;
    if (__v2WakeCurrentPage < 1)
        __v2WakeCurrentPage = 1;
    const startIdx = (__v2WakeCurrentPage - 1) * pageSize;
    const pageConvs = convs.slice(startIdx, startIdx + pageSize);
    if (foldAllBtn) {
        foldAllBtn.textContent =
            pageConvs.length > 0 && pageConvs.every((c) => __v2WakeExpandedKeys.has(c.key)) ? '全部收起' : '全部展开';
    }
    if (pagerEl) {
        if (totalPages <= 1) {
            pagerEl.hidden = true;
            pagerEl.innerHTML = '';
        }
        else {
            pagerEl.hidden = false;
            pagerEl.innerHTML = `<span class="meta">第 ${__v2WakeCurrentPage} / ${totalPages} 页（显示 ${startIdx + 1}–${startIdx + pageConvs.length}，共 ${convs.length} 项）</span><div style="display:flex;gap:6px"><button type="button" class="small" data-wake-page="prev"${__v2WakeCurrentPage <= 1 ? ' disabled' : ''}>上一页</button><button type="button" class="small" data-wake-page="next"${__v2WakeCurrentPage >= totalPages ? ' disabled' : ''}>下一页</button></div>`;
            pagerEl.querySelector('[data-wake-page="prev"]')?.addEventListener('click', () => {
                if (__v2WakeCurrentPage > 1) {
                    __v2WakeCurrentPage -= 1;
                    void renderV2WakeMonitor({ useCache: true });
                }
            });
            pagerEl.querySelector('[data-wake-page="next"]')?.addEventListener('click', () => {
                if (__v2WakeCurrentPage < totalPages) {
                    __v2WakeCurrentPage += 1;
                    void renderV2WakeMonitor({ useCache: true });
                }
            });
        }
    }
    return { pageConvs, sessionOverrides, presetBadgeMap, globalModelParts, availableFamilies, effortDefsList };
}
function wakeModelOptions(c, { globalModelParts, availableFamilies, effortDefsList }) {
    const effModel = typeof getEffectiveModelForKey === 'function'
        ? getEffectiveModelForKey(c.key, c.modelOverride)
        : {
            isCustom: Boolean(c.modelOverride?.model),
            baseId: '',
            cleanName: globalModelParts.cleanName,
            effort: globalModelParts.effort,
            effortTitle: globalModelParts.effortTitle,
            summary: globalModelParts.summary,
        };
    const modelOptParts = [
        `<option value="__inherit__"${!effModel.isCustom ? ' selected' : ''}>跟随全局（${esc(globalModelParts.summary)}）</option>`,
    ];
    let matchedCustomFam = false;
    for (const fam of availableFamilies) {
        const sel = effModel.isCustom && effModel.baseId === fam.baseId;
        if (sel)
            matchedCustomFam = true;
        modelOptParts.push(`<option value="${esc(fam.baseId)}"${sel ? ' selected' : ''}>${esc(fam.cleanName)}</option>`);
    }
    if (effModel.isCustom && !matchedCustomFam && effModel.baseId) {
        modelOptParts.push(`<option value="${esc(effModel.baseId)}" selected>${esc(effModel.cleanName || effModel.baseId)}</option>`);
    }
    const activeFamObj = effModel.isCustom
        ? availableFamilies.find((f) => f.baseId === effModel.baseId) || null
        : null;
    const supportedEfforts = activeFamObj && typeof getFamilySupportedEfforts === 'function'
        ? getFamilySupportedEfforts(activeFamObj)
        : ['low', 'medium', 'high', 'xhigh'];
    const effortOptParts = [];
    if (!effModel.isCustom) {
        effortOptParts.push(`<option value="${esc(globalModelParts.effort)}" selected>跟随全局（${esc(globalModelParts.effortTitle)}）</option>`);
    }
    else {
        for (const def of effortDefsList) {
            if (!supportedEfforts.includes(def.id))
                continue;
            const sel = effModel.effort === def.id;
            effortOptParts.push(`<option value="${esc(def.id)}"${sel ? ' selected' : ''}>${esc(def.title)}</option>`);
        }
        if (!supportedEfforts.includes(effModel.effort)) {
            effortOptParts.push(`<option value="${esc(effModel.effort)}" selected>${esc(effModel.effort)}</option>`);
        }
    }
    const wakeModelBarHtml = `<div class="wake-group-tune wake-model-tune" style="margin-top:6px">` +
        `<div class="wake-group-tune-row" style="gap:8px;align-items:center">` +
        `<label style="margin:0;flex:0 0 88px;font-weight:600">🤖 本会话模型</label>` +
        `<select data-wake-model-select="${esc(c.key)}" data-prev-model="${esc(effModel.isCustom ? effModel.baseId : '__inherit__')}" style="flex:1;min-width:150px;padding:4px 8px;font-size:12px" aria-label="本会话模型">` +
        modelOptParts.join('') +
        `</select></div>` +
        `<div class="wake-group-tune-row" style="gap:8px;align-items:center">` +
        `<label style="margin:0;flex:0 0 88px;font-weight:600">🧠 思考强度</label>` +
        `<select data-wake-effort-select="${esc(c.key)}" data-prev-effort="${esc(effModel.effort)}"${effModel.isCustom ? '' : ' disabled'} style="flex:1;min-width:150px;padding:4px 8px;font-size:12px" aria-label="本会话思考强度">` +
        effortOptParts.join('') +
        `</select></div>` +
        `</div>`;
    return { effModel, wakeModelBarHtml };
}
function renderWakeCard(c, page, isGroupWakeKey, getName, maxHour, recProb) {
    const { sessionOverrides, presetBadgeMap } = page;
    const wc = c.wakeConfig || {};
    const tr = wc.triggers || {};
    const isGroup = isGroupWakeKey(c.key);
    const isOpen = __v2WakeExpandedKeys.has(c.key);
    const wakePreset = String(c.sessionWakePreset || sessionOverrides[c.key]?.preset || '').trim();
    const isActiveAll = wc.mode === 'active' || tr.anyMessage === true;
    const modePill = isActiveAll ? '<span class="pill r">活跃</span>' : '<span class="pill g">潜水</span>';
    const presetPill = isGroup && presetBadgeMap[wakePreset] ? presetBadgeMap[wakePreset] : '';
    const customGroupHour = Number(wc.maxWakePerHour) || 0;
    const effMaxHour = customGroupHour > 0 ? customGroupHour : maxHour;
    const usedHr = Number(c.wakesLastHour) || 0;
    const hitLimit = effMaxHour > 0 && usedHr >= effMaxHour;
    const quotaPill = effMaxHour > 0
        ? `<span class="pill ${hitLimit ? 'r' : 'b'}">${usedHr} / ${effMaxHour} 次·时${customGroupHour > 0 ? ' (单群)' : ''}${hitLimit ? ' · 常规已满(@仍可用)' : ''}</span>`
        : `<span class="pill b">本小时 ${usedHr} 次</span>`;
    const { effModel, wakeModelBarHtml } = wakeModelOptions(c, page);
    const modelPill = `<span class="pill ${effModel.isCustom ? 'b' : ''}" title="当前会话生效模型与思考强度">🤖 ${esc(effModel.summary)}${effModel.isCustom ? ' · 独立' : ' · 全局'}</span>`;
    const triggers = [];
    if (tr.atMention)
        triggers.push('@/引用');
    if (tr.nameMention)
        triggers.push('名字');
    const buildWakeCardDetails = () => {
        if (tr.poke)
            triggers.push('拍一拍');
        if (Array.isArray(tr.keywords) && tr.keywords.length)
            triggers.push(`词×${tr.keywords.length}`);
        if (Number(tr.probability) > 0)
            triggers.push(`随机 ${Math.round(Number(tr.probability) * 100)}%`);
        if (tr.anyMessage)
            triggers.push('全部消息');
        const probPct = Math.min(30, Math.max(0, Math.round((Number(tr.probability) || 0) * 100)));
        const probZeroHint = isGroup
            ? `接话概率: ${Math.round((Number(tr.probability) || 0) * 100)}%`
            : '私聊每条必醒';
        const wakePresetBarHtml = isGroup
            ? `<div class="wake-group-tune" style="margin-top:8px">` +
                `<div class="wake-group-tune-row" style="gap:8px;align-items:center">` +
                `<label style="margin:0;flex:0 0 auto;font-weight:600">🎚️ 本群活跃度：</label>` +
                `<select data-group-wake-preset="${esc(c.key)}" data-prev-preset="${esc(wakePreset || 'inherit')}" style="flex:1;min-width:165px;padding:4px 8px;font-size:12px" aria-label="本群活跃度">` +
                `<option value="inherit"${!wakePreset ? ' selected' : ''}>跟随全局档位</option>` +
                `<option value="at_only"${wakePreset === 'at_only' ? ' selected' : ''}>🔕 仅 @ 唤醒（不随机插话、不主动冒泡）</option>` +
                `<option value="eco"${wakePreset === 'eco' ? ' selected' : ''}>🌱 省流潜水（约 3% · 10 次/时）</option>` +
                `<option value="balanced"${wakePreset === 'balanced' ? ' selected' : ''}>⚖️ 均衡默认（约 5% · 15 次/时）</option>` +
                `<option value="lively"${wakePreset === 'lively' ? ' selected' : ''}>🔥 活跃互动（约 12% · 25 次/时）</option>` +
                `</select></div>` +
                (wakePreset === 'at_only'
                    ? `<div class="meta" style="margin-top:4px">已锁定为「仅 @ 唤醒」：仅在被直接 @ 或引用回复时触发，已关闭随机插话与主动冒泡。</div>`
                    : '') +
                `</div>`
            : '';
        const customTuneHtml = isGroup && wakePreset !== 'at_only'
            ? `<div class="wake-group-tune">` +
                `<div class="wake-group-tune-row"><span style="flex:1">本群随机概率：<b data-group-prob-label="${esc(c.key)}" style="color:var(--accent)">${probPct}%</b></span><span class="meta">0%=仅@与叫名字 · 自动保存</span></div>` +
                `<input type="range" class="lg-slider" data-group-prob-slider="${esc(c.key)}" min="0" max="30" step="1" value="${probPct}" style="--pct:${((probPct / 30) * 100).toFixed(1)}%">` +
                `<div class="wake-group-tune-row"><label style="margin:0;flex:0 0 auto">本群小时上限</label><input type="number" data-group-hour-input="${esc(c.key)}" min="0" max="200" value="${customGroupHour || ''}" placeholder="跟随全局(${maxHour || '不限'})" style="width:118px;padding:4px 8px;font-size:12px"><span class="meta" data-group-save-status="${esc(c.key)}">已热生效</span><button type="button" class="small" data-group-save-wake="${esc(c.key)}" hidden>保存</button></div>` +
                `</div>`
            : '';
        const dn = getName(c.key, c);
        const accessPill = c.isAllowed === false ? '<span class="pill" style="opacity:.72">未准入</span>' : '';
        return (`<div class="wake-monitor-item" data-wake-card-key="${esc(c.key)}">` +
            `<div class="wake-monitor-top" data-wake-toggle-fold="${esc(c.key)}" role="button" tabindex="0" aria-expanded="${isOpen ? 'true' : 'false'}" style="cursor:pointer;user-select:none" title="点击展开或收起单群配置">` +
            `<div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1"><span data-wake-fold-arrow style="font-size:12px;opacity:.75;width:12px;display:inline-block">${isOpen ? '▾' : '▸'}</span><strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(dn || c.key)}${dn ? `<span class="wm-key">${esc(c.key)}</span>` : ''}</strong><span class="meta" style="font-size:11px;white-space:nowrap">${esc(probZeroHint)}</span></div>` +
            `<div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center">${accessPill}${modePill}${presetPill}${quotaPill}${modelPill}</div></div>` +
            `<div class="wake-monitor-detail" data-wake-detail-body${isOpen ? '' : ' hidden'} style="margin-top:6px">` +
            `<div class="meta">触发：${esc(triggers.join(' / ') || '无')} · 上次唤醒：${esc(c.lastWakeReason || '无')}</div>` +
            wakeModelBarHtml +
            wakePresetBarHtml +
            customTuneHtml +
            `<div class="wake-monitor-actions">` +
            (isGroup && wakePreset !== 'at_only'
                ? `<button type="button" class="small" data-wake-reset-diving="${esc(c.key)}" data-wake-prob="${recProb}">切回潜水</button>`
                : '') +
            (isGroup
                ? `<button type="button" class="small" data-wake-open-detail="${esc(c.key)}">⚙️ 群详情</button>`
                : '') +
            `<button type="button" class="small" data-wake-reset-quota="${esc(c.key)}">清零计数</button>` +
            `</div></div></div>`);
    };
    return buildWakeCardDetails();
}
let lastDoctorReportCache = null;
function redactDoctorText(raw) {
    return String(raw || '')
        .replace(/\/Users\/[^/\s)]+/g, '~')
        .replace(/\/home\/[^/\s)]+/g, '~')
        .replace(/[A-Za-z]:\\Users\\[^\\\s)]+/g, '~');
}
function cancelWakeEdits() {
    if (typeof window !== 'undefined') {
        window.__cancelWakeSlidersAutoSave?.();
        window.__cancelScopedV2AutoSave?.();
        window.__lgSliderEngine?.releaseAll?.({ resetNativeDrag: true });
        if (document.activeElement?.matches?.('input[type="range"].lg-slider')) {
            try {
                document.activeElement.blur();
            }
            catch {
                globalThis.noteFallback?.('onboarding-presets-and-doctor:fallback:applyV2WakeEcoPreset.blur');
            }
        }
    }
}
async function applyWakeSlangSettings(chosen) {
    // 黑话开关走 /api/slang/config（/api/slang 的 POST 是「新增词条」接口，传 enabled 会被当成空词条拒绝）。
    // 省流档只关后台学习与联网研究，保留已确认词库注入，避免误伤你手动维护的黑话。
    if (chosen.disableSlang) {
        try {
            await api('/api/slang/config', 'POST', { autoExtract: false, autoResearch: false, autoConfirm: false });
        }
        catch {
            globalThis.noteFallback?.('onboarding-presets-and-doctor:fallback:applyV2WakeEcoPreset.api');
        }
    }
    else if (chosen.enableSlang) {
        try {
            await api('/api/slang/config', 'POST', {
                enabled: true,
                autoExtract: true,
                autoResearch: true,
                autoConfirm: true,
            });
        }
        catch {
            globalThis.noteFallback?.('onboarding-presets-and-doctor:fallback:applyV2WakeEcoPreset.api');
        }
    }
}
function bindWakePresetsAndDetails(listEl) {
    listEl.querySelectorAll('[data-group-wake-preset]').forEach((sel) => {
        sel.addEventListener('change', async () => {
            const key = sel.dataset.groupWakePreset;
            const preset = String(sel.value || 'inherit').trim() || 'inherit';
            const prev = sel.dataset.prevPreset || 'inherit';
            const labelMap = {
                inherit: '跟随全局档位',
                at_only: '🔕 仅 @ 唤醒',
                eco: '🌱 省流潜水',
                balanced: '⚖️ 均衡默认',
                lively: '🔥 活跃互动',
            };
            sel.disabled = true;
            try {
                const res = await api('/api/socialV2/session-wake', 'POST', { key, preset });
                if (res && res.ok) {
                    showConsoleToast(`✅ 已将 ${key} 设为「${labelMap[preset] || preset}」`);
                    if (typeof refreshSessions === 'function')
                        void refreshSessions();
                    void renderV2WakeMonitor();
                }
                else {
                    sel.value = prev;
                    showConsoleToast('❌ 切换失败：' + (res?.error || '未知错误'));
                }
            }
            catch (err) {
                sel.value = prev;
                showConsoleToast('❌ 切换失败：' + (err?.message || err));
            }
            finally {
                sel.disabled = false;
            }
        });
    });
    listEl.querySelectorAll('[data-wake-open-detail]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const key = btn.dataset.wakeOpenDetail;
            if (!key)
                return;
            if (typeof setConsolePage === 'function')
                setConsolePage('sessions', { focus: true });
            if (typeof refreshSessions === 'function') {
                try {
                    await refreshSessions();
                }
                catch {
                    globalThis.noteFallback?.('onboarding-presets-and-doctor:fallback:renderV2WakeMonitor.refreshSessions');
                }
            }
            if (typeof openSessionDetailDrawer === 'function') {
                void openSessionDetailDrawer(key);
            }
        });
    });
}
