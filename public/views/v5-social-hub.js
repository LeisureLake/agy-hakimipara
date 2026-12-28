let v2HubTab = 'trigger';
let v2HubFilter = 'all';
let v2HubQuery = '';
let v2HubSlangCfg = null;
function v2HubToolFeatures() {
    return Array.from(document.querySelectorAll('#section-social-v2 [data-v2-tool]')).map((input) => {
        const label = input.closest('label');
        const key = input.dataset.v2Tool;
        return {
            id: 'tool:' + key,
            cat: 'tools',
            tool: true,
            name: label?.querySelector('b')?.textContent?.trim() || key,
            cost: key === 'setStickerRemark' ? 'high' : 'low',
            desc: label?.querySelector('.meta')?.textContent?.trim() || '',
            input,
            body: (on) => ({ tools: { [key]: on } }),
        };
    });
}
function v2HubAllFeatures() {
    return [...V2_HUB_FEATURES, ...v2HubToolFeatures()];
}
function v2HubIsOn(f) {
    if (f.slang) {
        if (!v2HubSlangCfg)
            return Boolean(f.defaultOn);
        return f.defaultOn ? v2HubSlangCfg[f.slang] !== false : v2HubSlangCfg[f.slang] === true;
    }
    const el = f.input || document.getElementById(f.el);
    return Boolean(el && el.checked);
}
function v2HubMatches(f) {
    if (!v2HubQuery && v2HubTab && v2HubTab !== 'all' && f.cat !== v2HubTab)
        return false;
    const on = v2HubIsOn(f);
    if (v2HubFilter === 'high' && f.cost !== 'high')
        return false;
    if (v2HubFilter === 'on' && !on)
        return false;
    if (v2HubFilter === 'off' && on)
        return false;
    if (v2HubQuery) {
        const hay = `${f.name} ${f.desc} ${f.id}`.toLowerCase();
        if (!hay.includes(v2HubQuery))
            return false;
    }
    return true;
}
let __v2HubLastTabsHtml = '';
let __v2HubLastFiltersHtml = '';
let __v2HubLastBodySig = '';
let __v2HubLastSlangHtml = '';
function v2HubMountWelcomeExtra(container) {
    const slot = container.querySelector('[data-feat-id="welcome"] .v2-feat-extra');
    const modeEl = document.getElementById('v2GroupWelcomeMode');
    const tplEl = document.getElementById('v2GroupWelcomeTemplate');
    if (!slot || !modeEl || !tplEl)
        return;
    modeEl.style.minWidth = '150px';
    tplEl.style.minWidth = '160px';
    tplEl.style.flex = '1';
    slot.append(modeEl, tplEl);
}
let v2HubWelcomeStash = null;
let v2HubMessageMergeStash = null;
let v2HubPreSleepStash = null;
let v2HubRepeatChainStash = null;
function formatPreSleepHintText(minVal) {
    const secs = Math.round(minVal * 60);
    return minVal < 1 ? `${secs}秒` : `${minVal}分钟 (${secs}秒)`;
}
function syncPreSleepWaitUi(minVal) {
    const advEl = document.getElementById('v2PreSleepWaitMin');
    const cardEl = document.getElementById('v2PreSleepWaitCardMin');
    const hintEl = document.getElementById('v2PreSleepWaitCardHint');
    if (advEl)
        advEl.value = String(minVal);
    if (cardEl)
        cardEl.value = String(minVal);
    if (hintEl)
        hintEl.textContent = formatPreSleepHintText(minVal);
}
// 重绘前把欢迎模式/模板控件收回原位，避免 innerHTML 重写时把带事件的原始控件一起销毁。
function v2HubStashWelcomeExtra() {
    const modeEl = document.getElementById('v2GroupWelcomeMode');
    const tplEl = document.getElementById('v2GroupWelcomeTemplate');
    if (!modeEl || !tplEl)
        return;
    if (!v2HubWelcomeStash)
        v2HubWelcomeStash = modeEl.parentElement;
    if (v2HubWelcomeStash && modeEl.parentElement !== v2HubWelcomeStash)
        v2HubWelcomeStash.append(modeEl, tplEl);
}
// 重绘前把对话合并的等待秒数控件收回原位并隐藏，避免被 innerHTML 销毁。
function v2HubStashMessageMergeExtra() {
    const wrap = document.getElementById('v2MessageMergeExtraWrap');
    if (!wrap)
        return;
    if (!v2HubMessageMergeStash)
        v2HubMessageMergeStash = wrap.parentElement;
    wrap.hidden = true;
    if (v2HubMessageMergeStash && wrap.parentElement !== v2HubMessageMergeStash)
        v2HubMessageMergeStash.append(wrap);
}
function v2HubMountMessageMergeExtra(container) {
    const slot = container.querySelector('[data-feat-id="messageMerge"] .v2-feat-extra');
    const wrap = document.getElementById('v2MessageMergeExtraWrap');
    if (!slot || !wrap)
        return;
    wrap.hidden = false;
    slot.append(wrap);
}
// 重绘前把结束前蹲守的时长控件收回原位并隐藏，避免被 innerHTML 销毁。
function v2HubStashPreSleepExtra() {
    const wrap = document.getElementById('v2PreSleepExtraWrap');
    if (!wrap)
        return;
    if (!v2HubPreSleepStash)
        v2HubPreSleepStash = wrap.parentElement;
    wrap.hidden = true;
    if (v2HubPreSleepStash && wrap.parentElement !== v2HubPreSleepStash)
        v2HubPreSleepStash.append(wrap);
}
function v2HubStashRepeatChainExtra() {
    const wrap = document.getElementById('v2RepeatChainExtraWrap');
    if (!wrap)
        return;
    if (!v2HubRepeatChainStash)
        v2HubRepeatChainStash = wrap.parentElement;
    wrap.hidden = true;
    if (v2HubRepeatChainStash && wrap.parentElement !== v2HubRepeatChainStash)
        v2HubRepeatChainStash.append(wrap);
}
function v2HubMountRepeatChainExtra(container) {
    const slot = container.querySelector('[data-feat-id="repeat"] .v2-feat-extra');
    const wrap = document.getElementById('v2RepeatChainExtraWrap');
    if (!slot || !wrap)
        return;
    wrap.hidden = false;
    slot.append(wrap);
}
let __v2HubLastStructSig = '';
function v2HubSyncCardNodeState(card, f) {
    if (!card || !f)
        return;
    const on = v2HubIsOn(f);
    card.classList.toggle('is-off', !on);
    const sw = card.querySelector('label.v2-switch');
    if (sw)
        sw.title = on ? '点击关闭' : '点击开启';
    const inp = card.querySelector('[data-feat-toggle]');
    if (inp) {
        if (inp.checked !== on)
            inp.checked = on;
        inp.setAttribute('aria-checked', on ? 'true' : 'false');
    }
}
function renderHubTabs(all) {
    const tabsEl = document.getElementById('v2HubTabs');
    if (tabsEl) {
        const catSig = V2_HUB_CATS.map((t) => t.id).join(',');
        if (tabsEl.dataset.hubCatSig !== catSig || !tabsEl.querySelector('[data-hub-tab]')) {
            tabsEl.dataset.hubCatSig = catSig;
            tabsEl.innerHTML = V2_HUB_CATS.map((t) => `<button type="button" role="tab" data-hub-tab="${t.id}" class="v2-hub-tab${v2HubTab === t.id ? ' is-active' : ''}" aria-selected="${v2HubTab === t.id}">` +
                `<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${t.icon}</svg>` +
                `<span>${esc(t.name)}</span></button>`).join('');
            if (typeof mountLiquidSegmented === 'function' && !tabsEl.__lgSeg) {
                mountLiquidSegmented(tabsEl, {
                    itemSelector: '[data-hub-tab]',
                    activeClass: 'is-active',
                    onPick: (btn) => {
                        const nextId = btn?.dataset?.hubTab;
                        if (!nextId || nextId === v2HubTab)
                            return;
                        v2HubTab = nextId;
                        renderV2FeatureHub({ animate: true });
                    },
                });
            }
        }
        else {
            tabsEl.querySelectorAll('[data-hub-tab]').forEach((btn) => {
                const active = btn.dataset.hubTab === v2HubTab;
                btn.classList.toggle('is-active', active);
                btn.setAttribute('aria-selected', String(active));
            });
        }
        tabsEl.__lgSeg?.sync?.();
    }
    const filtersEl = document.getElementById('v2HubFilters');
    if (filtersEl) {
        const onCount = all.filter(v2HubIsOn).length;
        const filters = [
            { id: 'all', name: '全部状态' },
            { id: 'high', name: `高耗 ${all.filter((f) => f.cost === 'high').length}` },
            { id: 'on', name: `已启用 ${onCount}` },
            { id: 'off', name: `已关闭 ${all.length - onCount}` },
        ];
        const nextFiltersHtml = filters
            .map((x) => `<button type="button" data-hub-filter="${x.id}" class="${v2HubFilter === x.id ? 'is-active' : ''}">${esc(x.name)}</button>`)
            .join('');
        if (nextFiltersHtml !== __v2HubLastFiltersHtml) {
            __v2HubLastFiltersHtml = nextFiltersHtml;
            filtersEl.innerHTML = nextFiltersHtml;
        }
    }
}
function renderV2FeatureHub({ animate = false, force = false } = {}) {
    const body = document.getElementById('v2HubBody');
    if (!body) {
        renderSlangQuickSwitches();
        return;
    }
    v2HubBindToggles(body);
    const all = v2HubAllFeatures();
    const totalEl = document.getElementById('v2HubTotal');
    if (totalEl)
        totalEl.textContent = String(all.length);
    if (!V2_HUB_CATS.some((c) => c.id === v2HubTab)) {
        v2HubTab = V2_HUB_CATS[0].id;
    }
    renderHubTabs(all);
    const nextBodySig = JSON.stringify([v2HubTab, v2HubFilter, v2HubQuery, all.map((f) => [f.id, v2HubIsOn(f)])]);
    if (!animate && !force && nextBodySig === __v2HubLastBodySig && body.children.length > 0) {
        renderSlangQuickSwitches();
        return;
    }
    const visibleGroups = V2_HUB_CATS.map((cat) => {
        const inCat = all.filter((f) => f.cat === cat.id);
        const shown = inCat.filter(v2HubMatches);
        return { cat, inCat, shown };
    }).filter((g) => g.shown.length > 0);
    const nextStructSig = JSON.stringify(visibleGroups.map((g) => [g.cat.id, g.shown.map((f) => f.id)]));
    if (!animate && !force && visibleGroups.length > 0 && nextStructSig === __v2HubLastStructSig) {
        const groupNodes = Array.from(body.querySelectorAll('.v2-hub-group'));
        if (groupNodes.length === visibleGroups.length) {
            let patchedAll = true;
            for (let i = 0; i < visibleGroups.length; i += 1) {
                const g = visibleGroups[i];
                const gNode = groupNodes[i];
                const gridEl = gNode.querySelector('.v2-hub-grid');
                if (!v2HubPatchFeatListInPlace(gridEl, g.shown)) {
                    patchedAll = false;
                    break;
                }
                const countBtn = gNode.querySelector('.v2-hub-group-count');
                if (countBtn) {
                    const onInCat = g.inCat.filter(v2HubIsOn).length;
                    const allOn = onInCat === g.inCat.length;
                    countBtn.textContent = `${onInCat} / ${g.inCat.length} 已启用`;
                    countBtn.title = `点击一键${allOn ? '关闭' : '开启'}本组全部 ${g.inCat.length} 项功能`;
                }
            }
            if (patchedAll) {
                __v2HubLastBodySig = nextBodySig;
                renderSlangQuickSwitches();
                return;
            }
        }
    }
    __v2HubLastBodySig = nextBodySig;
    __v2HubLastStructSig = nextStructSig;
    v2HubStashWelcomeExtra();
    v2HubStashMessageMergeExtra();
    v2HubStashPreSleepExtra();
    v2HubStashRepeatChainExtra();
    const groups = visibleGroups
        .map(({ cat, inCat, shown }) => {
        const onInCat = inCat.filter(v2HubIsOn).length;
        const allOn = onInCat === inCat.length;
        return (`<div class="v2-hub-group"><div class="v2-hub-group-head"><div>` +
            `<div class="v2-hub-group-title"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${cat.icon}</svg>${esc(cat.name)}</div>` +
            `<div class="v2-hub-group-desc">${esc(cat.desc)}</div></div>` +
            `<button type="button" class="v2-hub-group-count" data-hub-group-toggle="${esc(cat.id)}" title="点击一键${allOn ? '关闭' : '开启'}本组全部 ${inCat.length} 项功能">${onInCat} / ${inCat.length} 已启用</button></div>` +
            `<div class="v2-hub-grid">${shown.map(v2HubCardHtml).join('')}</div></div>`);
    })
        .join('');
    body.innerHTML = groups || '<div class="v2-hub-empty">没有符合条件的功能</div>';
    v2HubMountWelcomeExtra(body);
    v2HubMountMessageMergeExtra(body);
    v2HubMountPreSleepExtra(body);
    v2HubMountRepeatChainExtra(body);
    renderSlangQuickSwitches();
    if (animate) {
        const nodes = Array.from(body.querySelectorAll('.v2-hub-group-head, .v2-feat')).slice(0, 24);
        if (nodes.length > 0 && typeof window.staggerRevealCards === 'function') {
            window.staggerRevealCards(nodes, { baseDelay: 12, stepMs: 24, maxDelay: 280, sortVisual: false });
        }
        else if (typeof window.animateSubPanel === 'function') {
            window.animateSubPanel(body);
        }
    }
}
function renderSlangQuickSwitches() {
    const box = document.getElementById('slangQuickSwitches');
    if (!box)
        return;
    v2HubBindToggles(box);
    const feats = V2_HUB_FEATURES.filter((f) => f.slang);
    if (v2HubPatchFeatListInPlace(box, feats)) {
        __v2HubLastSlangHtml = feats.map(v2HubCardHtml).join('');
        return;
    }
    const nextHtml = feats.map(v2HubCardHtml).join('');
    if (nextHtml === __v2HubLastSlangHtml && box.children.length > 0)
        return;
    __v2HubLastSlangHtml = nextHtml;
    box.innerHTML = nextHtml;
}
window.renderSlangQuickSwitches = renderSlangQuickSwitches;
window.syncV2HubSlangCfg = function syncV2HubSlangCfg(nextCfg) {
    v2HubSlangCfg = nextCfg && typeof nextCfg === 'object' ? { ...nextCfg } : {};
    renderV2FeatureHub();
};
renderSlangQuickSwitches();
async function v2HubToggleGroup(catId, btn) {
    const cat = V2_HUB_CATS.find((c) => c.id === catId);
    const all = v2HubAllFeatures();
    const inCat = all.filter((f) => f.cat === catId);
    if (!inCat.length)
        return;
    const nextOn = inCat.some((f) => !v2HubIsOn(f));
    const targets = inCat.filter((f) => v2HubIsOn(f) !== nextOn);
    if (!targets.length)
        return;
    if (btn)
        btn.disabled = true;
    try {
        const slangPatch = {};
        const v2Patch = {};
        let hasSlang = false;
        let hasV2 = false;
        for (const f of targets) {
            if (f.slang) {
                slangPatch[f.slang] = nextOn;
                hasSlang = true;
            }
            else {
                v2HubMergeConfigPatch(v2Patch, f.body(nextOn));
                hasV2 = true;
            }
        }
        if (hasSlang) {
            const r = await api('/api/slang/config', 'POST', slangPatch);
            if (!r || !r.ok)
                throw new Error(r?.error || '黑话配置保存失败');
        }
        v2Patch.activePreset = '';
        let presetRes = null;
        if (hasV2) {
            const r = await api('/api/socialV2/config', 'POST', v2Patch);
            if (!r || !r.ok)
                throw new Error(r?.error || '功能开关批量保存失败');
            presetRes = r;
        }
        else if (hasSlang) {
            try {
                presetRes = await api('/api/socialV2/config', 'POST', { activePreset: '' });
            }
            catch {
                globalThis.noteFallback?.('social-v2:fallback:v2HubToggleGroup.api');
            }
        }
        for (const f of targets) {
            if (f.slang) {
                v2HubSlangCfg = { ...(v2HubSlangCfg || {}), [f.slang]: nextOn };
                const pageEl = document.getElementById({
                    enabled: 'slangEnabled',
                    autoExtract: 'slangAutoExtract',
                    autoResearch: 'slangAutoResearch',
                    autoConfirm: 'slangAutoConfirm',
                    onlineLookup: 'slangOnlineLookup',
                }[f.slang]);
                if (pageEl)
                    pageEl.checked = nextOn;
            }
            else {
                const src = f.input || document.getElementById(f.el);
                if (src)
                    src.checked = nextOn;
            }
        }
        updateV2PromptOverheadCard();
        renderV2FeatureHub({ force: true });
        syncV2PresetCards(typeof presetRes?.config?.activePreset === 'string' ? presetRes.config.activePreset : '');
        showConsoleToast(`${nextOn ? '✅ 已整组开启' : '⏸ 已整组关闭'}「${cat?.name || catId}」(${targets.length} 项)${catId === 'tools' ? '（重启 AGY 后生效）' : ''}`);
    }
    catch (err) {
        showConsoleToast('❌ 整组切换失败：' + (err?.message ?? err));
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
}
async function refreshV2HubSlangCfg() {
    try {
        const r = await api('/api/slang');
        v2HubSlangCfg = r?.config || {};
    }
    catch {
        v2HubSlangCfg = v2HubSlangCfg || {};
    }
    renderV2FeatureHub();
    updateV2PromptOverheadCard();
}
async function v2HubToggle(f, input) {
    if (input.__lgSaving)
        return;
    const on = input.checked;
    input.__lgSaving = true;
    const swWrap = input.closest('label.v2-switch');
    const cardEl = input.closest('.v2-feat');
    swWrap?.classList.add('is-toggle-saving');
    if (swWrap)
        swWrap.title = on ? '点击关闭' : '点击开启';
    cardEl?.classList.toggle('is-off', !on);
    input.setAttribute('aria-checked', String(on));
    try {
        let r;
        let presetRes = null;
        if (f.slang) {
            r = await api('/api/slang/config', 'POST', { [f.slang]: on });
            try {
                presetRes = await api('/api/socialV2/config', 'POST', { activePreset: '' });
            }
            catch {
                globalThis.noteFallback?.('social-v2:fallback:v2HubToggle.api');
            }
        }
        else {
            r = await api('/api/socialV2/config', 'POST', { ...f.body(on), activePreset: '' });
            presetRes = r;
        }
        if (!r || !r.ok)
            throw new Error(r?.error || '保存失败');
        if (f.slang) {
            v2HubSlangCfg = { ...(v2HubSlangCfg || {}), [f.slang]: on };
            const pageEl = document.getElementById({
                enabled: 'slangEnabled',
                autoExtract: 'slangAutoExtract',
                autoResearch: 'slangAutoResearch',
                autoConfirm: 'slangAutoConfirm',
                onlineLookup: 'slangOnlineLookup',
            }[f.slang]);
            if (pageEl)
                pageEl.checked = on;
        }
        else {
            const src = f.input || document.getElementById(f.el);
            if (src)
                src.checked = on;
            if (on && (f.id === 'voiceTts' || f.id === 'voiceSpontaneous')) {
                for (const sel of ['#v2TtsEnabled', '#v2TtsAllowSpeakTool', '#v2Tools [data-v2-tool="sendVoice"]']) {
                    const auxEl = document.querySelector(sel);
                    if (auxEl) {
                        auxEl.checked = true;
                        window.__lgToggleEngine?.syncInput?.(auxEl);
                    }
                }
                if (typeof syncTtsEnginePanels === 'function')
                    syncTtsEnginePanels();
            }
        }
        updateV2PromptOverheadCard();
        renderV2FeatureHub();
        syncV2PresetCards(typeof presetRes?.config?.activePreset === 'string' ? presetRes.config.activePreset : '');
        showConsoleToast(`${on ? '✅ 已开启' : '⏸ 已关闭'}「${f.name}」${f.tool ? '（重启 AGY 后从工具清单生效）' : ''}`);
    }
    catch (err) {
        input.checked = !on;
        input.setAttribute('aria-checked', String(!on));
        if (swWrap)
            swWrap.title = !on ? '点击关闭' : '点击开启';
        cardEl?.classList.toggle('is-off', on);
        window.__lgToggleEngine?.syncInput?.(input);
        showConsoleToast('❌ 切换失败：' + (err?.message ?? err));
    }
    finally {
        input.__lgSaving = false;
        swWrap?.classList.remove('is-toggle-saving');
    }
}
document.getElementById('v2HubTabs')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-hub-tab]');
    if (!btn || btn.dataset.hubTab === v2HubTab)
        return;
    v2HubTab = btn.dataset.hubTab;
    renderV2FeatureHub({ animate: true });
});
