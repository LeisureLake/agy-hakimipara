async function saveV2CustomPreset({ silent = false, id = '', name = '', createNew = false, setActive = true, } = {}) {
    try {
        if (!silent && typeof v2Dirty !== 'undefined' && v2Dirty.size > 0 && typeof saveV2Config === 'function') {
            await saveV2Config({ preserveActivePreset: true });
        }
        const payload = { action: 'save', setActive };
        if (id)
            payload.id = id;
        if (name)
            payload.name = name;
        if (createNew)
            payload.createNew = true;
        const r = await api('/api/socialV2/custom-preset', 'POST', payload);
        if (r && r.ok) {
            if (typeof renderV2CustomPresetsList === 'function') {
                renderV2CustomPresetsList(r.customPresets, r.customPreset || null);
            }
            else if (typeof renderV2CustomPresetCard === 'function') {
                renderV2CustomPresetCard(r.customPreset || null, r.customPresets);
            }
            if (typeof syncV2PresetCards === 'function' && !silent && setActive) {
                syncV2PresetCards(r.activePreset || (r.preset?.id ? `custom:${r.preset.id}` : 'custom'));
            }
            if (!silent) {
                const savedName = r.preset?.name || name || '自定义预设';
                const v2Msg = presetNode('v2EcoPresetMsg');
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
        if (!silent)
            showConsoleToast('❌ 保存场景预设失败：' + (r?.error || '未知错误'));
    }
    catch (err) {
        if (!silent)
            showConsoleToast('❌ 保存场景预设失败：' + (err?.message ?? err));
    }
    return false;
}
async function applyV2CustomPresetById(customId = '') {
    if (v2PresetApplying)
        return;
    v2PresetApplying = true;
    if (typeof syncV2PresetCards === 'function') {
        syncV2PresetCards(customId ? `custom:${customId}` : 'custom');
    }
    try {
        const payload = { action: 'apply', forceSyncSessions: true };
        if (customId)
            payload.id = customId;
        const r = await api('/api/socialV2/custom-preset', 'POST', payload);
        if (r && r.ok) {
            if (typeof loadV2Config === 'function')
                await loadV2Config();
            if (typeof v2Dirty !== 'undefined' && typeof syncV2SaveBar === 'function') {
                v2Dirty.clear();
                syncV2SaveBar();
            }
            if (typeof renderV2WakeMonitor === 'function')
                void renderV2WakeMonitor();
            if (typeof refreshSlang === 'function')
                void Promise.resolve(refreshSlang()).catch(error => { if (error?.name !== 'AbortError')
                    globalThis.noteFallback?.('v5-wake-presets:refresh:slang'); });
            if (typeof refreshV2HubSlangCfg === 'function')
                void Promise.resolve(refreshV2HubSlangCfg()).catch(error => { if (error?.name !== 'AbortError')
                    globalThis.noteFallback?.('v5-wake-presets:refresh:slangConfig'); });
            void Promise.resolve(refresh()).catch(error => { if (error?.name !== 'AbortError')
                globalThis.noteFallback?.('v5-wake-presets:refresh:wakePreset'); });
            const activeKey = r.activePreset || (customId ? `custom:${customId}` : 'custom');
            if (typeof syncV2PresetCards === 'function')
                syncV2PresetCards(activeKey);
            if (typeof updateV2PromptOverheadCard === 'function')
                updateV2PromptOverheadCard();
            const appliedName = r.preset?.name || '自定义预设';
            const syncHint = r.forceSyncedCount ? `（已刷新 ${r.forceSyncedCount} 个存量会话）` : '';
            const v2Msg = presetNode('v2EcoPresetMsg');
            if (v2Msg) {
                v2Msg.textContent = `✅ 已切换至预设「${appliedName}」${syncHint}`;
                v2Msg.className = 'meta ok';
            }
            showConsoleToast(`✅ 已切换至「${appliedName}」${syncHint}`);
        }
        else {
            if (typeof loadV2Config === 'function')
                await loadV2Config();
            showConsoleToast('❌ 切换预设失败：' + (r?.error || '未知错误'));
        }
    }
    catch (err) {
        if (typeof loadV2Config === 'function')
            await loadV2Config();
        showConsoleToast('❌ 切换预设失败：' + (err?.message ?? err));
    }
    finally {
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
    }
    catch (err) {
        showConsoleToast('❌ 重命名失败：' + (err?.message ?? err));
    }
    return false;
}
async function deleteV2CustomPresetById(customId) {
    if (!customId)
        return false;
    try {
        const r = await api('/api/socialV2/custom-preset', 'POST', { action: 'delete', id: customId });
        if (r && r.ok) {
            if (typeof renderV2CustomPresetsList === 'function') {
                renderV2CustomPresetsList(r.customPresets, r.customPreset || null);
            }
            if (typeof syncV2PresetCards === 'function') {
                syncV2PresetCards(r.activePreset || '');
            }
            const v2Msg = presetNode('v2EcoPresetMsg');
            if (v2Msg) {
                v2Msg.textContent = '🗑️ 已删除该自定义场景预设';
                v2Msg.className = 'meta';
            }
            showConsoleToast('🗑️ 已删除自定义预设');
            return true;
        }
        showConsoleToast('❌ 删除预设失败：' + (r?.error || '未知错误'));
    }
    catch (err) {
        showConsoleToast('❌ 删除预设失败：' + (err?.message ?? err));
    }
    return false;
}
async function submitV2PresetEditor() {
    const input = presetNode('v2PresetNameInput');
    const name = String(input?.value || '').trim();
    if (!name) {
        showConsoleToast('请先输入场景预设名称');
        input?.focus();
        return;
    }
    let ok = false;
    if (v2PresetEditorState.mode === 'rename' && v2PresetEditorState.id) {
        ok = await renameV2CustomPresetById(v2PresetEditorState.id, name);
    }
    else {
        ok = await saveV2CustomPreset({ silent: false, name, createNew: true, setActive: true });
    }
    if (ok)
        closeV2PresetEditor();
}
async function backupWakePreset() {
    let autoBackedUp = false;
    let hasExistingCustom = (typeof v2CustomPresetsCache !== 'undefined' &&
        Array.isArray(v2CustomPresetsCache) &&
        v2CustomPresetsCache.length > 0) ||
        (typeof v2CustomPresetCache !== 'undefined' && Boolean(v2CustomPresetCache));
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
        }
        catch {
            globalThis.noteFallback?.('onboarding-presets-and-doctor:fallback:applyV2WakeEcoPreset.api');
        }
    }
    if (!hasExistingCustom) {
        autoBackedUp = await saveV2CustomPreset({
            silent: true,
            name: '初始备份',
            createNew: true,
            setActive: false,
        });
    }
    return autoBackedUp;
}
async function applyV2WakeEcoPreset(presetId) {
    if (v2PresetApplying)
        return;
    if (presetId === 'custom') {
        const customCardEl = presetNode('v2CustomPresetCard');
        const hasAny = (typeof v2CustomPresetsCache !== 'undefined' &&
            Array.isArray(v2CustomPresetsCache) &&
            v2CustomPresetsCache.length > 0) ||
            (typeof v2CustomPresetCache !== 'undefined' && Boolean(v2CustomPresetCache));
        if (!hasAny || customCardEl?.dataset?.manualTuning === '1') {
            openV2PresetEditor({ mode: 'create' });
            return;
        }
        const firstId = (Array.isArray(v2CustomPresetsCache) && v2CustomPresetsCache[0]?.id) || '';
        await applyV2CustomPresetById(firstId);
        return;
    }
    const presets = getWakePresets();
    const chosen = presets[presetId];
    if (!chosen)
        return;
    cancelWakeEdits();
    v2PresetApplying = true;
    if (typeof syncV2PresetCards === 'function') {
        syncV2PresetCards(presetId);
    }
    try {
        const autoBackedUp = await backupWakePreset();
        if (lastKnownStatus && lastKnownStatus.mode !== 'reserved2' && (presetId === 'eco' || presetId === 'full')) {
            await api('/api/mode', 'POST', { mode: 'reserved2' });
        }
        await applyWakeSlangSettings(chosen);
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
                if (!k)
                    return;
                if (k === 'setStickerRemark')
                    tools[k] = false;
                else if (k === 'sendVoice')
                    tools[k] = Boolean(el.checked);
                else
                    tools[k] = true;
            });
            if (Object.keys(tools).length)
                payload.tools = tools;
        }
        const r = await api('/api/socialV2/config', 'POST', payload);
        if (r && r.ok) {
            if (typeof loadV2Config === 'function')
                await loadV2Config();
            if (typeof v2Dirty !== 'undefined' && typeof syncV2SaveBar === 'function') {
                v2Dirty.clear();
                syncV2SaveBar();
            }
            if (typeof renderV2WakeMonitor === 'function')
                void renderV2WakeMonitor();
            if (typeof refreshSlang === 'function')
                void Promise.resolve(refreshSlang()).catch(error => { if (error?.name !== 'AbortError')
                    globalThis.noteFallback?.('v5-wake-presets:refresh:slang'); });
            if (typeof refreshV2HubSlangCfg === 'function')
                void Promise.resolve(refreshV2HubSlangCfg()).catch(error => { if (error?.name !== 'AbortError')
                    globalThis.noteFallback?.('v5-wake-presets:refresh:slangConfig'); });
            void Promise.resolve(refresh()).catch(error => { if (error?.name !== 'AbortError')
                globalThis.noteFallback?.('v5-wake-presets:refresh:wakePreset'); });
            if (typeof syncV2PresetCards === 'function') {
                syncV2PresetCards(presetId);
            }
            else {
                document.querySelectorAll('[data-v2-eco-preset]').forEach((btn) => {
                    const on = btn.dataset.v2EcoPreset === presetId;
                    btn.classList.toggle('primary', on);
                    btn.classList.toggle('is-active', on);
                    const act = btn.querySelector('.v2-preset-action');
                    if (act)
                        act.textContent = on ? '当前生效' : '切换';
                });
            }
            if (typeof updateV2PromptOverheadCard === 'function')
                updateV2PromptOverheadCard();
            const actionSummary = chosen.enableSlang
                ? '已开启全套工具、5 分钟蹲守与后台黑话'
                : chosen.disableSlang
                    ? '已同步关闭 5 分钟蹲守、后台黑话'
                    : '已同步关闭 5 分钟蹲守';
            const syncHint = r.forceSyncedCount
                ? `（${actionSummary}，并刷新 ${r.forceSyncedCount} 个存量会话${autoBackedUp ? '；原配置已自动备份至自定义' : ''}）`
                : `（${actionSummary}${autoBackedUp ? '；原配置已自动备份至自定义' : ''}）`;
            const v2Msg = presetNode('v2EcoPresetMsg');
            if (v2Msg) {
                v2Msg.textContent = `✅ 已切换至 ${chosen.label}${syncHint}`;
                v2Msg.className = 'meta ok';
            }
            showConsoleToast(`✅ 已启用 ${chosen.label}${syncHint}`);
        }
        else {
            if (typeof loadV2Config === 'function')
                await loadV2Config();
            showConsoleToast('❌ 应用预设失败：' + (r?.error || '未知错误'));
        }
    }
    catch (err) {
        if (typeof loadV2Config === 'function')
            await loadV2Config();
        showConsoleToast('❌ 应用预设失败：' + (err?.message ?? err));
    }
    finally {
        v2PresetApplying = false;
    }
}
