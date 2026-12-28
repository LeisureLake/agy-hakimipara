// mountLiquidSegmented 已拆至 public/views/liquid-segmented.js
(function initV2MainTabs() {
    const tabs = document.getElementById('v2MainTabs');
    if (!tabs)
        return;
    tabs.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-v2-main-tab]');
        if (btn)
            setV2MainTab(btn.dataset.v2MainTab);
    });
    const seg = mountLiquidSegmented(tabs, {
        itemSelector: '[data-v2-main-tab]',
        activeClass: 'is-active',
        onPick: (btn) => setV2MainTab(btn.dataset.v2MainTab),
    });
    setV2MainTab(currentV2MainTab || 'wake', { animate: false });
    // 页面从隐藏切到可见时由 ResizeObserver 校准；这里补一次首帧定位
    if (seg)
        requestAnimationFrame(() => seg.sync({ immediate: true }));
})();
(function mountPersonaLiquidTabs() {
    const tabs = document.getElementById('personaMainTabs');
    if (!tabs || tabs.__lgSeg)
        return;
    const seg = mountLiquidSegmented(tabs, {
        itemSelector: '[data-persona-tab]',
        activeClass: 'is-active',
        onPick: (btn) => {
            if (typeof setPersonaMainTab === 'function')
                setPersonaMainTab(btn.dataset.personaTab);
        },
    });
    if (seg)
        requestAnimationFrame(() => seg.sync({ immediate: true }));
})();
(function mountSlangLiquidTabs() {
    const tabs = document.getElementById('slangMainTabs');
    if (!tabs || tabs.__lgSeg)
        return;
    const seg = mountLiquidSegmented(tabs, {
        itemSelector: '[data-slang-tab]',
        activeClass: 'is-active',
        onPick: (btn) => {
            if (typeof setSlangTab === 'function')
                setSlangTab(btn.dataset.slangTab);
        },
    });
    if (seg)
        requestAnimationFrame(() => seg.sync({ immediate: true }));
})();
var currentV2AddonTab = globalThis.currentV2AddonTab || 'section-v2-factcheck';
function setV2AddonTab(targetId, { animate = true } = {}) {
    const valid = [
        'section-v2-factcheck',
        'section-v2-qzone',
        'section-v2-trpg',
        'section-v2-tabletop',
        'section-v2-idiom',
    ];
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
    const onAddons = typeof currentConsolePage === 'string' && currentConsolePage === 'social-v2' && currentV2MainTab === 'addons';
    for (const id of valid) {
        const el = document.getElementById(id);
        if (el)
            el.hidden = !(onAddons && id === next);
    }
    if (onAddons && next === 'section-v2-qzone' && typeof loadQzoneStatus === 'function')
        void loadQzoneStatus({ fillForm: true });
}
window.setV2AddonTab = setV2AddonTab;
document.getElementById('v2AddonsSubTabs')?.addEventListener('click', (ev) => {
    const btn = ev.target?.closest?.('[data-v2-addon-tab]');
    if (!btn)
        return;
    setV2AddonTab(btn.dataset.v2AddonTab);
});
(function mountPageJumpNavs() {
    document.querySelectorAll('.page-jump-nav').forEach((nav) => {
        if (!nav || nav.__lgSeg)
            return;
        const page = nav.dataset.page || '';
        const activateJump = (btn, { animate = true } = {}) => {
            const targetId = btn?.dataset?.jumpTarget || '';
            if (!targetId)
                return;
            if (page === 'onboarding') {
                if (typeof window.setOnboardingSubTab === 'function')
                    window.setOnboardingSubTab(targetId);
                return;
            }
            applyPageSubTab(page, targetId, { animate });
        };
        nav.addEventListener('click', (ev) => {
            const btn = ev.target?.closest?.('[data-jump-target]');
            if (btn)
                activateJump(btn, { animate: true });
        });
        const seg = mountLiquidSegmented(nav, {
            itemSelector: '[data-jump-target]',
            activeClass: 'is-active',
            onPick: (btn) => activateJump(btn, { animate: true }),
        });
        if (seg)
            requestAnimationFrame(() => seg.sync({ immediate: true }));
    });
})();
(function mountMemoryLiquidTabs() {
    const tabs = document.getElementById('memMainTabs');
    if (!tabs || tabs.__lgSeg)
        return;
    const seg = mountLiquidSegmented(tabs, {
        itemSelector: ':scope > [data-mem-top], :scope > [data-mem-more]',
        activeClass: 'is-active',
        onPick: (btn) => {
            if (btn?.dataset?.memMore) {
                if (typeof window.toggleMemMoreMenu === 'function')
                    window.toggleMemMoreMenu(true);
                return;
            }
            if (typeof setMemTopTab === 'function')
                setMemTopTab(btn.dataset.memTop);
        },
    });
    if (seg)
        requestAnimationFrame(() => seg.sync({ immediate: true }));
})();
window.mountLiquidSegmented = mountLiquidSegmented;
(function mountOnboardingModeTabs() {
    const tabs = document.getElementById('obModeTabs');
    if (!tabs || tabs.__lgSeg)
        return;
    const seg = mountLiquidSegmented(tabs, {
        itemSelector: '[data-ob-mode]',
        activeClass: 'is-active',
        onPick: (btn) => {
            if (typeof syncObModeVisibility === 'function') {
                syncObModeVisibility(btn.dataset.obMode, { animate: true });
            }
        },
    });
    if (seg)
        requestAnimationFrame(() => seg.sync({ immediate: true }));
})();
(function mountDeferredSecondaryLiquidTabs() {
    const liveGroup = document.getElementById('liveViewModeGroup');
    if (liveGroup && !liveGroup.__lgSeg) {
        const seg = mountLiquidSegmented(liveGroup, {
            itemSelector: '[data-live-mode]',
            activeClass: 'is-active',
            onPick: (btn) => {
                if (typeof window.setLiveViewMode === 'function')
                    window.setLiveViewMode(btn.dataset.liveMode);
            },
        });
        if (seg)
            requestAnimationFrame(() => seg.sync({ immediate: true }));
    }
    const opTabs = document.getElementById('v2OpTabs');
    if (opTabs && !opTabs.__lgSeg) {
        const seg = mountLiquidSegmented(opTabs, {
            itemSelector: '[data-op-tab]',
            activeClass: 'is-active',
            onPick: (btn) => setOwnerProactiveSubTab(btn.dataset.opTab),
        });
        if (seg)
            requestAnimationFrame(() => seg.sync({ immediate: true }));
    }
    if (typeof window.ensureSessLiquidTabs === 'function') {
        window.ensureSessLiquidTabs();
    }
    document.querySelectorAll('#usageChartControls .lg-tag-seg').forEach((segBar) => {
        if (!segBar || segBar.__lgSeg)
            return;
        const seg = mountLiquidSegmented(segBar, {
            itemSelector: '.tag',
            activeClass: 'active',
            onPick: (btn) => {
                if (btn && !btn.classList.contains('active'))
                    btn.click();
            },
        });
        if (seg)
            requestAnimationFrame(() => seg.sync({ immediate: true }));
    });
    const petSizeBar = document.getElementById('petFloatSizeGroup');
    if (petSizeBar && !petSizeBar.__lgSeg) {
        const seg = mountLiquidSegmented(petSizeBar, {
            itemSelector: '[data-pet-size]',
            activeClass: 'is-active',
            onPick: (btn) => {
                if (btn && !btn.classList.contains('is-active'))
                    btn.click();
            },
        });
        if (seg)
            requestAnimationFrame(() => seg.sync({ immediate: true }));
    }
    const wpKindBar = document.getElementById('wpKindTabs');
    if (wpKindBar && !wpKindBar.__lgSeg) {
        const seg = mountLiquidSegmented(wpKindBar, {
            itemSelector: '[data-wp-kind]',
            activeClass: 'is-active',
            onPick: (btn) => {
                if (btn && !btn.classList.contains('is-active'))
                    btn.click();
            },
        });
        if (seg)
            requestAnimationFrame(() => seg.sync({ immediate: true }));
    }
})();
document.getElementById('v2StickerSendProb')?.addEventListener('input', function () {
    const n = Number(this.value);
    const clamped = Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
    const slider = document.getElementById('v2StickerProbSlider');
    if (slider)
        slider.value = String(Math.round(clamped * 100));
    if (typeof syncWakeSliderLabels === 'function')
        syncWakeSliderLabels();
    if (typeof updateV2PromptOverheadCard === 'function')
        updateV2PromptOverheadCard();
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
    if (!bar)
        return null;
    if (!bar.__lgSeg && typeof mountLiquidSegmented === 'function') {
        mountLiquidSegmented(bar, {
            itemSelector: '[data-v2-speed-preset]',
            activeClass: 'is-active',
            onPick: (btn) => {
                if (btn && !btn.classList.contains('is-active'))
                    btn.click();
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
    if (longProb <= 0.01 && maxGap <= 780 && mergeWait <= 900)
        activeKey = 'instant';
    else if (longProb <= 0.01 && maxGap <= 1000)
        activeKey = 'snappy';
    else if (longProb >= 0.1 || maxGap >= 2000)
        activeKey = 'realistic';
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
        }
        else {
            segBar.__lgSeg.sync({ immediate: false });
        }
    }
}
let v2SpeedPresetApplying = false;
ensureV2SpeedPillsSegmented();
document.getElementById('v2ReplySpeedBar')?.addEventListener('click', async (ev) => {
    const btn = ev.target?.closest?.('[data-v2-speed-preset]');
    if (!btn || v2SpeedPresetApplying)
        return;
    const speedKey = btn.dataset.v2SpeedPreset;
    const preset = V2_REPLY_SPEED_PRESETS[speedKey];
    if (!preset)
        return;
    v2SpeedPresetApplying = true;
    document.querySelectorAll('[data-v2-speed-preset]').forEach((el) => {
        const on = el === btn;
        el.classList.toggle('is-active', on);
        el.setAttribute('aria-selected', String(on));
        el.setAttribute('aria-pressed', String(on));
    });
    ensureV2SpeedPillsSegmented()?.__lgSeg?.sync?.();
    const noteEl = document.getElementById('v2ReplySpeedNote');
    if (noteEl)
        noteEl.textContent = `当前生效：${preset.summary}`;
    try {
        const r = await api('/api/socialV2/config', 'POST', {
            wake: preset.wake,
            send: preset.send,
        });
        if (!r?.ok)
            throw new Error(r?.error || '保存失败');
        await loadV2Config({ preserveFocused: true });
        showConsoleToast(`✅ 已切换至「${preset.label}」：${preset.summary}`);
    }
    catch (err) {
        await loadV2Config({ preserveFocused: true });
        showConsoleToast('❌ 切换速度档位失败：' + (err?.message ?? err));
    }
    finally {
        v2SpeedPresetApplying = false;
    }
});
