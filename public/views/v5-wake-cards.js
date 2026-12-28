function bindWakeCardActions(listEl, foldAllBtn, pageConvs) {
    listEl.querySelectorAll('[data-wake-toggle-fold]').forEach((head) => {
        const toggle = () => {
            const k = head.dataset.wakeToggleFold;
            if (!k)
                return;
            const detail = head
                .closest('[data-wake-card-key]')
                ?.querySelector('[data-wake-detail-body]');
            const arrow = head.querySelector('[data-wake-fold-arrow]');
            const nextOpen = !__v2WakeExpandedKeys.has(k);
            if (nextOpen)
                __v2WakeExpandedKeys.add(k);
            else
                __v2WakeExpandedKeys.delete(k);
            head.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
            if (detail)
                detail.hidden = !nextOpen;
            if (arrow)
                arrow.textContent = nextOpen ? '▾' : '▸';
            if (foldAllBtn)
                foldAllBtn.textContent =
                    pageConvs.length > 0 && pageConvs.every((it) => __v2WakeExpandedKeys.has(it.key))
                        ? '全部收起'
                        : '全部展开';
        };
        head.addEventListener('click', toggle);
        head.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                toggle();
            }
        });
    });
    listEl.querySelectorAll('[data-wake-model-select]').forEach((sel) => {
        sel.addEventListener('change', async () => {
            const key = sel.dataset.wakeModelSelect;
            const val = String(sel.value || '__inherit__').trim();
            const prev = sel.dataset.prevModel || '__inherit__';
            const effSel = Array.from(listEl.querySelectorAll('[data-wake-effort-select]')).find((el) => el.dataset.wakeEffortSelect === key);
            sel.disabled = true;
            if (effSel)
                effSel.disabled = true;
            try {
                if (val === '__inherit__') {
                    await saveSessionModelOverride(key, { inherit: true });
                    showConsoleToast(`✅ 已将 ${key} 恢复跟随全局默认模型`);
                }
                else {
                    const desiredEffort = effSel?.value || msGlobalModelState?.effort || 'medium';
                    const resolved = typeof resolveModelFamilyRoute === 'function'
                        ? resolveModelFamilyRoute(val, desiredEffort)
                        : { modelId: val, effort: desiredEffort };
                    await saveSessionModelOverride(key, { model: resolved.modelId, effort: resolved.effort });
                    showConsoleToast(`✅ 已将 ${key} 模型切换为 ${resolved.modelId} (${resolved.effort})`);
                }
            }
            catch (err) {
                sel.value = prev;
                showConsoleToast('❌ 模型切换失败：' + (err?.message || err));
                void renderV2WakeMonitor();
            }
        });
    });
    listEl.querySelectorAll('[data-wake-effort-select]').forEach((sel) => {
        sel.addEventListener('change', async () => {
            const key = sel.dataset.wakeEffortSelect;
            const nextEffort = String(sel.value || 'medium')
                .trim()
                .toLowerCase();
            const prev = sel.dataset.prevEffort || 'medium';
            const modelSel = Array.from(listEl.querySelectorAll('[data-wake-model-select]')).find((el) => el.dataset.wakeModelSelect === key);
            const baseId = String(modelSel?.value || '').trim();
            if (!baseId || baseId === '__inherit__')
                return;
            sel.disabled = true;
            if (modelSel)
                modelSel.disabled = true;
            try {
                const resolved = typeof resolveModelFamilyRoute === 'function'
                    ? resolveModelFamilyRoute(baseId, nextEffort)
                    : { modelId: baseId, effort: nextEffort };
                await saveSessionModelOverride(key, { model: resolved.modelId, effort: resolved.effort });
                showConsoleToast(`✅ 已将 ${key} 思考强度设为 ${resolved.effort}`);
            }
            catch (err) {
                sel.value = prev;
                showConsoleToast('❌ 思考强度切换失败：' + (err?.message || err));
                void renderV2WakeMonitor();
            }
        });
    });
    bindWakePresetsAndDetails(listEl);
}
function bindWakeGroupSettings(listEl) {
    upgradeLgGlassSliders(listEl);
    const groupWakeTimers = new Map();
    const saveGroupWakeForKey = async (key) => {
        const sl = Array.from(listEl.querySelectorAll('[data-group-prob-slider]')).find((el) => el.dataset.groupProbSlider === key);
        const hrInp = Array.from(listEl.querySelectorAll('[data-group-hour-input]')).find((el) => el.dataset.groupHourInput === key);
        const stSpan = Array.from(listEl.querySelectorAll('[data-group-save-status]')).find((el) => el.dataset.groupSaveStatus === key);
        const btn = Array.from(listEl.querySelectorAll('[data-group-save-wake]')).find((el) => el.dataset.groupSaveWake === key);
        const prob = Number((Math.max(0, Math.min(30, Number(sl?.value) || 0)) / 100).toFixed(2));
        const rawHr = hrInp?.value?.trim() || '';
        const customHr = rawHr === '' ? 0 : Math.min(200, Math.max(0, Math.round(Number(rawHr) || 0)));
        if (btn)
            btn.disabled = true;
        if (stSpan)
            stSpan.textContent = '保存中…';
        try {
            const res = await api('/api/socialV2/wake-config', 'POST', {
                key,
                config: {
                    mode: 'diving',
                    maxWakePerHour: customHr,
                    triggers: {
                        anyMessage: false,
                        probability: prob,
                        atMention: true,
                        nameMention: true,
                        poke: true,
                        question: false,
                    },
                },
            });
            if (res && res.ok) {
                if (stSpan)
                    stSpan.textContent = '✅ 已保存';
                showConsoleToast(`✅ 已自动保存 ${key} 独立频率（${Math.round(prob * 100)}%${customHr > 0 ? `，上限 ${customHr} 次/时` : '，上限跟随全局'}）`);
                void renderV2WakeMonitor();
            }
            else {
                if (stSpan)
                    stSpan.textContent = '❌ 失败';
                showConsoleToast('❌ 保存失败：' + (res?.error || '未知错误'));
            }
        }
        finally {
            if (btn)
                btn.disabled = false;
        }
    };
    const scheduleGroupWakeSave = (key, delayMs = 280) => {
        const prev = groupWakeTimers.get(key);
        if (prev)
            clearTimeout(prev);
        groupWakeTimers.set(key, setTimeout(() => {
            groupWakeTimers.delete(key);
            void saveGroupWakeForKey(key);
        }, delayMs));
    };
    listEl.querySelectorAll('[data-group-prob-slider]').forEach((sl) => {
        setLgSliderPct(sl);
        sl.addEventListener('input', () => {
            setLgSliderPct(sl);
            const lbl = Array.from(listEl.querySelectorAll('[data-group-prob-label]')).find((el) => el.dataset.groupProbLabel === sl.dataset.groupProbSlider);
            if (lbl)
                lbl.textContent = `${sl.value}%`;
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
            if (prev) {
                clearTimeout(prev);
                groupWakeTimers.delete(key);
            }
            void saveGroupWakeForKey(key);
        });
    });
    listEl.querySelectorAll('[data-wake-reset-diving]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const key = btn.dataset.wakeResetDiving;
            const prob = Number(btn.dataset.wakeProb ?? 0.05) || 0;
            const res = await api('/api/socialV2/wake-config', 'POST', {
                key,
                config: {
                    mode: 'diving',
                    triggers: {
                        anyMessage: false,
                        probability: prob,
                        atMention: true,
                        nameMention: true,
                        poke: true,
                        question: false,
                    },
                },
            });
            if (res && res.ok) {
                showConsoleToast(`🌙 已将 ${key} 强制切回省流潜水（概率 ${Math.round(prob * 100)}%）`);
                void renderV2WakeMonitor();
            }
            else {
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
            }
            else {
                showConsoleToast('❌ 清零失败：' + (res?.error || '未知错误'));
            }
        });
    });
}
