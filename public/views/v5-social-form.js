function renderV2CustomPresetsList(customPresets, fallbackSinglePreset = null) {
    const list = [];
    if (Array.isArray(customPresets)) {
        for (let i = 0; i < customPresets.length; i += 1) {
            const item = customPresets[i];
            if (!item || typeof item !== 'object' || !item.socialV2)
                continue;
            list.push({
                ...item,
                id: String(item.id || `preset_${i + 1}`),
                name: String(item.name || (item.id === 'default' ? '自定义' : `预设 ${list.length + 1}`)),
            });
        }
    }
    if (list.length === 0 &&
        fallbackSinglePreset &&
        typeof fallbackSinglePreset === 'object' &&
        fallbackSinglePreset.socialV2) {
        list.push({
            ...fallbackSinglePreset,
            id: String(fallbackSinglePreset.id || 'default'),
            name: String(fallbackSinglePreset.name || '自定义'),
        });
    }
    v2CustomPresetsCache = list;
    v2CustomPresetCache = list[0] || null;
    const listContainer = document.getElementById('v2CustomPresetsList');
    const cardEl = document.getElementById('v2CustomPresetCard');
    const badgeEl = document.getElementById('v2CustomPresetBadge');
    const descEl = document.getElementById('v2CustomPresetDesc');
    const capEl = document.getElementById('v2CustomPresetCap');
    if (listContainer)
        listContainer.replaceChildren();
    if (list.length === 0) {
        const emptyDetail = '保存多套你微调好的唤醒频率、功能开关、黑话与主动冒泡设置（存于数据目录，插件更新不丢失，日常改设置也不会自动覆盖）。';
        if (cardEl) {
            cardEl.hidden = false;
            cardEl.dataset.fullDesc = emptyDetail;
            cardEl.title = emptyDetail;
        }
        if (badgeEl)
            badgeEl.textContent = '未存';
        if (descEl)
            descEl.textContent = '支持保存多套 · 不会被覆盖';
        if (capEl)
            capEl.textContent = '点此新建';
        return;
    }
    if (cardEl)
        cardEl.hidden = true;
    if (!listContainer)
        return;
    for (const preset of list) {
        const info = summarizeV2CustomPreset(preset);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'v2-preset-card';
        btn.dataset.v2CustomId = preset.id;
        btn.dataset.presetName = preset.name;
        btn.dataset.fullDesc = info.fullDetail;
        btn.title = `${preset.name}：${info.fullDetail}（点击卡片一键切换；点下方「更新」用当前设置覆盖此预设）`;
        btn.innerHTML =
            `<div class="v2-preset-top"><strong>${esc(preset.name)}</strong><span class="v2-preset-badge v2-preset-status-badge">自定义</span></div>` +
                `<small class="v2-preset-desc">${esc(info.shortDesc)}</small>` +
                `<div class="v2-preset-foot"><span class="v2-preset-cap">≤ ${esc(String(info.hourCap))} 次/时</span>` +
                `<span class="v2-preset-mini-actions">` +
                `<span role="button" tabindex="0" class="v2-preset-mini-act" data-v2-custom-act="overwrite" data-id="${esc(preset.id)}" title="将当前页面的设置覆盖保存到「${esc(preset.name)}」">更新</span>` +
                `<span role="button" tabindex="0" class="v2-preset-mini-act" data-v2-custom-act="rename" data-id="${esc(preset.id)}" title="重命名「${esc(preset.name)}」">改名</span>` +
                `<span role="button" tabindex="0" class="v2-preset-mini-act is-del" data-v2-custom-act="delete" data-id="${esc(preset.id)}" title="删除「${esc(preset.name)}」">×</span>` +
                `</span></div>`;
        listContainer.appendChild(btn);
    }
}
function renderV2CustomPresetCard(customPreset, customPresets) {
    if (Array.isArray(customPresets)) {
        renderV2CustomPresetsList(customPresets, customPreset);
        return;
    }
    if (!customPreset) {
        renderV2CustomPresetsList([], null);
        return;
    }
    const targetId = String(customPreset.id || 'default');
    const nextList = Array.isArray(v2CustomPresetsCache) ? [...v2CustomPresetsCache] : [];
    const idx = nextList.findIndex((p) => p.id === targetId);
    if (idx >= 0)
        nextList[idx] = { ...nextList[idx], ...customPreset, id: targetId };
    else
        nextList.unshift({ ...customPreset, id: targetId, name: String(customPreset.name || '自定义') });
    renderV2CustomPresetsList(nextList, customPreset);
}
function renderPromptOverhead(tokEl) {
    const toolEls = Array.from(document.querySelectorAll('[data-v2-tool]'));
    const toolsAll = toolEls.length;
    const toolsOn = toolEls.filter((el) => el.checked).length;
    const schemaTok = toolsOn * 72;
    const schemaFull = toolsAll * 72;
    const readV2Int = (id, fallback, min, max) => {
        const raw = document.getElementById(id)?.value;
        const n = raw !== '' && raw != null && Number.isFinite(Number(raw)) ? Number(raw) : fallback;
        return Math.min(max, Math.max(min, n));
    };
    const unreadLimit = readV2Int('v2ContextUnreadLimit', 30, 0, 60);
    const stickerEnabled = document.getElementById('v2StickerEnabled')?.checked !== false;
    const stickerInclude = document.getElementById('v2StickerIncludePrompt')?.checked !== false;
    const stickerMax = readV2Int('v2StickerPromptMax', 8, 0, 30);
    const rawStickerProb = document.getElementById('v2StickerSendProb')?.value;
    const stickerSendProb = rawStickerProb !== '' && rawStickerProb != null && Number.isFinite(Number(rawStickerProb))
        ? Math.min(1, Math.max(0, Number(rawStickerProb)))
        : 1;
    const recOn = document.getElementById('v2ProvideRecommendations')?.checked !== false;
    const preSleepOn = document.getElementById('v2PreSleepWaitEnabled')?.checked === true;
    const proactiveOn = document.getElementById('v2ProactiveEnabled')?.checked === true;
    const baseTok = 680;
    const curTok = baseTok +
        schemaTok +
        unreadLimit * 28 +
        (stickerEnabled && stickerInclude ? Math.round(stickerMax * 24 * stickerSendProb) : 0) +
        (recOn ? 160 : 0) +
        (preSleepOn ? 110 : 0) +
        (proactiveOn ? 120 : 0);
    const fullTok = baseTok + schemaFull + 30 * 28 + 8 * 24 + 160 + 110 + 120;
    const curPct = fullTok > 0 ? Math.min(100, Math.max(1, Math.round((curTok / fullTok) * 100))) : 100;
    const savedPct = Math.max(0, 100 - curPct);
    const fmt = (n) => Math.round(n).toLocaleString('zh-CN');
    tokEl.textContent = fmt(curTok);
    const tagEl = document.getElementById('v2OhTag');
    if (tagEl)
        tagEl.textContent = savedPct <= 2 ? '满配，未裁剪' : `已精简 ${savedPct}%`;
    const fillEl = document.getElementById('v2OhFill');
    if (fillEl)
        fillEl.style.width = `${curPct}%`;
    const curPctEl = document.getElementById('v2OhCurPct');
    if (curPctEl)
        curPctEl.textContent = `${curPct}%`;
    const savedPctEl = document.getElementById('v2OhSavedPct');
    if (savedPctEl)
        savedPctEl.textContent = `${savedPct}%`;
    const fullTokEl = document.getElementById('v2OhFullTok');
    if (fullTokEl)
        fullTokEl.textContent = fmt(fullTok);
    const allFeatures = typeof v2HubAllFeatures === 'function' ? v2HubAllFeatures() : [];
    const featuresAll = allFeatures.length || toolsAll;
    const featuresOn = allFeatures.length ? allFeatures.filter(v2HubIsOn).length : toolsOn;
    const toolsOnEl = document.getElementById('v2OhToolsOn');
    if (toolsOnEl)
        toolsOnEl.textContent = String(featuresOn);
    const toolsAllEl = document.getElementById('v2OhToolsAll');
    if (toolsAllEl)
        toolsAllEl.textContent = String(featuresAll);
    const schemaTokEl = document.getElementById('v2OhSchemaTok');
    if (schemaTokEl)
        schemaTokEl.textContent = fmt(schemaTok);
    const schemaFullEl = document.getElementById('v2OhSchemaFull');
    if (schemaFullEl)
        schemaFullEl.textContent = fmt(schemaFull);
    const initTokEl = document.getElementById('v2OhInitTok');
    if (initTokEl)
        initTokEl.textContent = fmt(v2MeasuredInitTokens > 0 ? v2MeasuredInitTokens : curTok);
    const probPct = Math.round((Number(document.getElementById('v2RecProb')?.value) || 0) * 100);
    const maxHour = Number(document.getElementById('v2MaxWakeHour')?.value) || 0;
    const wakeCapEl = document.getElementById('v2OhWakeCap');
    if (wakeCapEl)
        wakeCapEl.textContent = maxHour > 0 ? `${maxHour} 次/时 · ${probPct}%` : `${probPct}%`;
    const liveEl = document.getElementById('v2OhLiveState');
    if (liveEl) {
        if (v2AutoSaveInFlight) {
            liveEl.textContent = '自动保存中…';
            liveEl.classList.remove('is-dirty');
        }
        else if (v2AutoSaveFailed) {
            liveEl.textContent = '自动保存失败';
            liveEl.classList.add('is-dirty');
        }
        else {
            liveEl.textContent = '自动保存 · 已热生效';
            liveEl.classList.remove('is-dirty');
        }
    }
}
async function fetchV2MeasuredPromptAudit() {
    try {
        const r = await api('/api/usage/prompt-audit?limit=1');
        const tok = Number(r?.latest?.totalTokens) || 0;
        if (tok > 0) {
            v2MeasuredInitTokens = tok;
            updateV2PromptOverheadCard();
        }
    }
    catch {
        globalThis.noteFallback?.('social-v2:write:fetchV2MeasuredPromptAudit.updateV2PromptOverheadCard');
    }
}
function fillWakeFields(c, isFocusedInV2) {
    document.getElementById('v2Enabled').checked = c.enabled !== false;
    const presetInp = document.getElementById('v2AgentPreset');
    if (presetInp && !isFocusedInV2(presetInp))
        presetInp.value = c.agentPreset || '';
    document.getElementById('v2ProvideRecommendations').checked =
        c.provideRecommendations !== false;
    document.querySelectorAll('[data-v2-tool]').forEach((el) => {
        el.checked = (c.tools && c.tools[el.dataset.v2Tool] !== false);
    });
    const remEl = document.getElementById('v2RemindersEnabled');
    if (remEl)
        remEl.checked = c.tools?.reminders !== false;
    const musicEl = document.getElementById('v2MusicEnabled');
    if (musicEl)
        musicEl.checked = c.tools?.music !== false;
    const w = c.wake || {};
    document.getElementById('v2WakeDefaultMode').value =
        w.defaultMode === 'active' ? 'active' : 'diving';
    document.getElementById('v2RecDefaultInfinite').checked =
        w.recommendedDefaultInfinite !== false;
    document.getElementById('v2RecSleepMin').value = Math.round((w.recommendedSleepMinMs ?? 300000) / 60000);
    document.getElementById('v2RecSleepMax').value = Math.round((w.recommendedSleepMaxMs ?? 7200000) / 60000);
    document.getElementById('v2RecProb').value = w.recommendedProbability ?? 0.05;
    document.getElementById('v2RecKeywords').value = (w.recommendedKeywords || []).join(', ');
    document.getElementById('v2RecAt').checked = w.recommendedAtMention !== false;
    document.getElementById('v2RecName').checked = w.recommendedNameMention !== false;
    document.getElementById('v2RecQuestion').checked = w.recommendedQuestion !== false;
    document.getElementById('v2RecPoke').checked = w.recommendedPoke !== false;
    document.getElementById('v2WakeHint').value = w.recommendedHint || '';
    document.getElementById('v2SleepMinMs').value = Math.round((w.sleepMinMs ?? 60000) / 1000);
    document.getElementById('v2SleepMaxMs').value = Math.round((w.sleepMaxMs ?? 0) / 1000);
    document.getElementById('v2MaxWakeMin').value = w.maxWakePerMinute ?? 1;
    document.getElementById('v2MaxWakeHour').value = w.maxWakePerHour ?? 12;
    document.getElementById('v2BatchWindowMs').value = w.batchWindowMs ?? 8000;
    document.getElementById('v2NoActionLimit').value = w.noActionLimit ?? 3;
    document.getElementById('v2MaxWakeConfigReminders').value = w.maxWakeConfigReminders ?? 2;
    document.getElementById('v2PreSleepWaitEnabled').checked =
        w.preSleepWaitEnabled === true;
    const preSleepMinVal = Number.isFinite(Number(w.preSleepWaitMs)) && Number(w.preSleepWaitMs) > 0
        ? Math.min(30, Math.max(0.5, Math.round((Number(w.preSleepWaitMs) / 60000) * 10) / 10))
        : 5;
    document.getElementById('v2PreSleepWaitMin').value = String(preSleepMinVal);
    syncPreSleepWaitUi(preSleepMinVal);
    document.getElementById('v2LockAgentWakeOverride').checked =
        w.lockAgentWakeOverride !== false;
    const pHintEl = document.getElementById('v2ParticipationHintEnabled');
    if (pHintEl)
        pHintEl.checked = w.participationHintEnabled !== false;
    const prHintEl = document.getElementById('v2ProactiveHintEnabled');
    if (prHintEl)
        prHintEl.checked = w.proactiveHintEnabled !== false;
    const ppEl = document.getElementById('v2PromptProfile');
    if (ppEl)
        ppEl.value = ['standard', 'on_demand', 'thin_shell'].includes(w.promptProfile)
            ? w.promptProfile
            : 'standard';
    return w;
}
function fillSendFields(c, w) {
    const s = c.send || {};
    document.getElementById('v2BurstEnabled').checked = s.burstEnabled !== false;
    const fastRetEl = document.getElementById('v2FastReturnAfterFirst');
    if (fastRetEl)
        fastRetEl.checked = s.fastReturnAfterFirst !== false;
    document.getElementById('v2BurstMax').value = s.burstMaxMessages ?? 8;
    document.getElementById('v2BurstMin').value = s.burstIntervalMinMs ?? 350;
    document.getElementById('v2BurstMaxMs').value = s.burstIntervalMaxMs ?? 750;
    const stkGapEl = document.getElementById('v2StickerGapMs');
    if (stkGapEl)
        stkGapEl.value = s.stickerGapMs ?? 240;
    document.getElementById('v2LongGapProb').value = s.longGapProbability ?? 0;
    document.getElementById('v2LongGapMin').value = s.longGapMinMs ?? 5000;
    document.getElementById('v2LongGapMax').value = s.longGapMaxMs ?? 10000;
    document.getElementById('v2MaxSendMin').value = s.maxSendPerMinute ?? 20;
    document.getElementById('v2MaxSendHour').value = s.maxSendPerHour ?? 150;
    document.getElementById('v2ImageMin').value = s.maxImagesPerMinute ?? 2;
    document.getElementById('v2ImageHour').value = s.maxImagesPerHour ?? 10;
    document.getElementById('v2OwnerImageMin').value = s.ownerMaxImagesPerMinute ?? '';
    document.getElementById('v2OwnerImageHour').value = s.ownerMaxImagesPerHour ?? '';
    for (const field of Array.from(document.querySelectorAll('[data-owner-send]')))
        field.value = s.ownerPrivateOverride?.[field.dataset.ownerSend] ?? '';
    document.getElementById('v2MaxMsgChars').value = s.maxMessageChars ?? 500;
    document.getElementById('v2MaxGapMs').value = s.maxGapMs ?? 10000;
    document.getElementById('v2GapBaseMs').value = s.gapBaseMs ?? 350;
    document.getElementById('v2GapPerCharMs').value = s.gapPerCharMs ?? 12;
    document.getElementById('v2SendHint').value = s.recommendedHint || '';
    if (typeof syncV2ReplySpeedPills === 'function')
        syncV2ReplySpeedPills(w, s);
    const wt = c.wait || {};
    document.getElementById('v2WaitDefaultMs').value = wt.defaultMs ?? 30000;
    document.getElementById('v2WaitMinMs').value = wt.minMs ?? 5000;
    document.getElementById('v2WaitMaxMs').value = wt.maxMs ?? 600000;
    document.getElementById('v2WaitDefaultQuietMs').value = wt.defaultQuietMs ?? 8000;
    document.getElementById('v2MinQuietAfterNewMs').value = wt.minQuietAfterNewMs ?? 10000;
    document.getElementById('v2AutoReplyCheckSec').value = Math.round((c.autoReplyCheckMs ?? 30000) / 1000);
    const pa = c.proactive || {};
    document.getElementById('v2ProactiveEnabled').checked = pa.enabled === true;
    const paOwnerEl = document.getElementById('v2ProactiveOwnerPrivate');
    if (paOwnerEl)
        paOwnerEl.checked = pa.ownerPrivateEnabled === true;
    const paFriendEl = document.getElementById('v2ProactiveFriendPrivate');
    if (paFriendEl)
        paFriendEl.checked = pa.friendPrivateEnabled === true;
    document.getElementById('v2ProactiveIntervalMin').value = Math.round((pa.checkIntervalMinMs ?? 1800000) / 60000);
    document.getElementById('v2ProactiveIntervalMax').value = Math.round((pa.checkIntervalMaxMs ?? 5400000) / 60000);
    document.getElementById('v2ProactiveIdleThreshold').value = Math.round((pa.idleThresholdMs ?? 900000) / 60000);
    document.getElementById('v2ProactiveProbability').value = pa.probability ?? 0.3;
    return pa;
}
function fillStickerAndVoiceFields(c) {
    const stk = c.sticker || {};
    document.getElementById('v2StickerEnabled').checked = stk.enabled !== false;
    document.getElementById('v2StickerSyncTtlSec').value = Math.round((stk.syncTtlMs ?? 60000) / 1000);
    document.getElementById('v2StickerMaxList').value = stk.maxListCount ?? 100;
    document.getElementById('v2StickerPromptMax').value = stk.promptMaxStickers ?? 8;
    document.getElementById('v2StickerIncludePrompt').checked =
        stk.includeInPrompt !== false;
    const stkBuiltinEl = document.getElementById('v2StickerIncludeBuiltin');
    if (stkBuiltinEl)
        stkBuiltinEl.checked = stk.includeBuiltinStickers !== false;
    const stkProb = stk.sendProbability !== undefined && Number.isFinite(Number(stk.sendProbability))
        ? Math.min(1, Math.max(0, Number(stk.sendProbability)))
        : 1;
    const stkProbInput = document.getElementById('v2StickerSendProb');
    if (stkProbInput)
        stkProbInput.value = stkProb;
    const stkProbSlider = document.getElementById('v2StickerProbSlider');
    if (stkProbSlider)
        stkProbSlider.value = String(Math.round(stkProb * 100));
    if (typeof syncWakeSliderLabels === 'function')
        syncWakeSliderLabels();
    const stkCollect = stk.collect || {};
    document.getElementById('v2StickerCollectEnabled').checked =
        stkCollect.enabled !== false;
    document.getElementById('v2StickerCollectPerMin').value = stkCollect.maxPerMinute ?? 2;
    document.getElementById('v2StickerCollectPerHour').value = stkCollect.maxPerHour ?? 10;
    document.getElementById('v2StickerCollectRemarkMax').value = stkCollect.maxRemarkChars ?? 20;
    const shareGrpEl = document.getElementById('v2StickerCollectShareGroups');
    if (shareGrpEl) {
        shareGrpEl.checked = stkCollect.shareAcrossGroups === true;
        if (typeof window !== 'undefined')
            window.__lgToggleEngine?.syncInput?.(shareGrpEl);
    }
    const ctx = c.context || {};
    document.getElementById('v2ContextRecentLimit').value = ctx.recentLimit ?? 100;
    document.getElementById('v2ContextUnreadLimit').value = ctx.unreadLimit ?? 30;
    document.getElementById('v2ContextWindow').value = ctx.contextWindow ?? 20;
    const fb = c.feedback || {};
    document.getElementById('v2FeedbackMaxLength').value = fb.maxLength ?? 500;
    document.getElementById('v2FeedbackNotifyOwner').checked =
        fb.notifyOwnerOnError === true;
    const ttsEl = document.getElementById('v2TtsEnabled');
    if (ttsEl)
        ttsEl.checked = c.voice?.tts?.enabled === true;
    if (typeof fillTtsConfigForm === 'function' && c.voice?.tts) {
        fillTtsConfigForm(c.voice.tts, { allowAiSpeakTool: c.tools?.sendVoice === true, autoVoice: c.smartChime });
    }
    if (typeof fillTrpgConfigForm === 'function' && c.trpg) {
        fillTrpgConfigForm(c.trpg);
    }
    if (typeof fillTabletopConfigForm === 'function' && c.tabletop) {
        fillTabletopConfigForm(c.tabletop);
    }
    if (typeof fillFactCheckConfigForm === 'function' && c.factCheck) {
        fillFactCheckConfigForm(c.factCheck);
    }
    if (typeof loadQzoneStatus === 'function') {
        void loadQzoneStatus({ fillForm: true });
    }
    const kmEl = document.getElementById('kaomojiEnabled');
    const kmCfg = c.kaomoji || {};
    if (kmEl)
        kmEl.checked = kmCfg.enabled === true;
    if (typeof syncKaomojiProbUi === 'function') {
        syncKaomojiProbUi(kmCfg.sendProbability !== undefined ? kmCfg.sendProbability : 0.3);
    }
    const kmMsgEl = document.getElementById('kaomojiSaveMsg');
    if (kmMsgEl)
        kmMsgEl.textContent = '';
    if (typeof fillSmartChimeForm === 'function') {
        fillSmartChimeForm(c.smartChime);
    }
}
function readWakeSettings() {
    return {
        wake: {
            defaultMode: document.getElementById('v2WakeDefaultMode').value,
            recommendedDefaultInfinite: document.getElementById('v2RecDefaultInfinite').checked,
            preSleepWaitEnabled: document.getElementById('v2PreSleepWaitEnabled').checked,
            preSleepWaitMs: (() => {
                const raw = Number(document.getElementById('v2PreSleepWaitMin').value);
                const minVal = Number.isFinite(raw) && raw > 0 ? Math.min(30, Math.max(0.5, Math.round(raw * 10) / 10)) : 5;
                return Math.round(minVal * 60000);
            })(),
            recommendedSleepMinMs: Math.round(Number(document.getElementById('v2RecSleepMin').value) || 5) * 60000,
            recommendedSleepMaxMs: Math.round(Number(document.getElementById('v2RecSleepMax').value) || 120) * 60000,
            recommendedProbability: Number(document.getElementById('v2RecProb').value) || 0,
            recommendedKeywords: document.getElementById('v2RecKeywords').value
                .split(/[,，]/)
                .map((s) => s.trim())
                .filter(Boolean),
            recommendedAtMention: document.getElementById('v2RecAt').checked,
            recommendedNameMention: document.getElementById('v2RecName').checked,
            recommendedQuestion: document.getElementById('v2RecQuestion').checked,
            recommendedPoke: document.getElementById('v2RecPoke').checked,
            recommendedHint: document.getElementById('v2WakeHint').value,
            sleepMinMs: Math.round(Number(document.getElementById('v2SleepMinMs').value) || 0) * 1000,
            sleepMaxMs: Math.round(Number(document.getElementById('v2SleepMaxMs').value) || 0) * 1000,
            maxWakePerMinute: Math.round(Number(document.getElementById('v2MaxWakeMin').value) || 0),
            maxWakePerHour: Math.round(Number(document.getElementById('v2MaxWakeHour').value) || 0),
            batchWindowMs: Math.round(Number(document.getElementById('v2BatchWindowMs').value) || 8000),
            noActionLimit: Math.round(Number(document.getElementById('v2NoActionLimit').value) || 3),
            maxWakeConfigReminders: Math.round(Number(document.getElementById('v2MaxWakeConfigReminders').value) || 2),
            lockAgentWakeOverride: document.getElementById('v2LockAgentWakeOverride').checked,
            participationHintEnabled: document.getElementById('v2ParticipationHintEnabled')?.checked !== false,
            proactiveHintEnabled: document.getElementById('v2ProactiveHintEnabled')?.checked !== false,
            promptProfile: document.getElementById('v2PromptProfile')?.value || 'standard',
            chineseThinkingEnabled: document.getElementById('v2ChineseThinkingEnabled')?.checked !== false,
            messageMergeEnabled: document.getElementById('v2MessageMergeEnabled')?.checked !== false,
            messageMergeWaitMs: Math.min(30000, Math.max(500, Math.round((Number(document.getElementById('v2MessageMergeWaitSec')?.value) || 2) *
                1000))),
            privateMessageMergeWaitMs: Math.min(30000, Math.max(200, Math.round((Number(document.getElementById('v2PrivateMergeWaitSec')?.value) || 0.6) *
                1000))),
            messageMergeMaxWaitMs: Math.min(60000, Math.max(1000, Math.round((Number(document.getElementById('v2MessageMergeMaxWaitSec')?.value) ||
                10) * 1000))),
        },
    };
}
function readSendSettings(imageLimits) {
    return {
        send: {
            burstEnabled: document.getElementById('v2BurstEnabled').checked,
            fastReturnAfterFirst: document.getElementById('v2FastReturnAfterFirst')?.checked !== false,
            burstMaxMessages: Math.round(Number(document.getElementById('v2BurstMax').value) || 8),
            burstIntervalMinMs: Number.isFinite(Number(document.getElementById('v2BurstMin').value)) &&
                document.getElementById('v2BurstMin').value !== ''
                ? Math.max(0, Math.round(Number(document.getElementById('v2BurstMin').value)))
                : 350,
            burstIntervalMaxMs: Number.isFinite(Number(document.getElementById('v2BurstMaxMs').value)) &&
                document.getElementById('v2BurstMaxMs').value !== ''
                ? Math.max(0, Math.round(Number(document.getElementById('v2BurstMaxMs').value)))
                : 750,
            stickerGapMs: Number.isFinite(Number(document.getElementById('v2StickerGapMs')?.value)) &&
                document.getElementById('v2StickerGapMs')?.value !== ''
                ? Math.min(3000, Math.max(0, Math.round(Number(document.getElementById('v2StickerGapMs').value))))
                : 240,
            longGapProbability: Number.isFinite(Number(document.getElementById('v2LongGapProb').value))
                ? Math.min(1, Math.max(0, Number(document.getElementById('v2LongGapProb').value)))
                : 0,
            longGapMinMs: Math.round(Number(document.getElementById('v2LongGapMin').value) || 5000),
            longGapMaxMs: Math.round(Number(document.getElementById('v2LongGapMax').value) || 10000),
            maxSendPerMinute: Math.round(Number(document.getElementById('v2MaxSendMin').value) || 0),
            maxSendPerHour: Math.round(Number(document.getElementById('v2MaxSendHour').value) || 0),
            ...imageLimits,
            ownerPrivateOverride: Object.fromEntries(Array.from(document.querySelectorAll('[data-owner-send]'))
                .filter((el) => el.value !== '')
                .map((el) => [el.dataset.ownerSend, Number(el.value)])),
            maxMessageChars: Math.round(Number(document.getElementById('v2MaxMsgChars').value) || 500),
            maxGapMs: Math.round(Number(document.getElementById('v2MaxGapMs').value) || 10000),
            gapBaseMs: Number.isFinite(Number(document.getElementById('v2GapBaseMs').value)) &&
                document.getElementById('v2GapBaseMs').value !== ''
                ? Math.max(0, Math.round(Number(document.getElementById('v2GapBaseMs').value)))
                : 350,
            gapPerCharMs: Number.isFinite(Number(document.getElementById('v2GapPerCharMs').value)) &&
                document.getElementById('v2GapPerCharMs').value !== ''
                ? Math.max(0, Math.round(Number(document.getElementById('v2GapPerCharMs').value)))
                : 12,
            recommendedHint: document.getElementById('v2SendHint').value,
        },
        wait: {
            defaultMs: Math.round(Number(document.getElementById('v2WaitDefaultMs').value) || 5000),
            minMs: Math.round(Number(document.getElementById('v2WaitMinMs').value) || 1000),
            maxMs: Math.round(Number(document.getElementById('v2WaitMaxMs').value) || 10000),
            defaultQuietMs: Number.isFinite(Number(document.getElementById('v2WaitDefaultQuietMs').value))
                ? Math.max(0, Math.round(Number(document.getElementById('v2WaitDefaultQuietMs').value)))
                : 8000,
            minQuietAfterNewMs: Number.isFinite(Number(document.getElementById('v2MinQuietAfterNewMs').value))
                ? Math.max(0, Math.round(Number(document.getElementById('v2MinQuietAfterNewMs').value)))
                : 10000,
        },
    };
}
function readProactiveSettings() {
    return {
        proactive: {
            enabled: document.getElementById('v2ProactiveEnabled').checked,
            ownerPrivateEnabled: document.getElementById('v2ProactiveOwnerPrivate')?.checked === true,
            friendPrivateEnabled: document.getElementById('v2ProactiveFriendPrivate')?.checked === true,
            checkIntervalMinMs: Math.round(Number(document.getElementById('v2ProactiveIntervalMin').value) || 30) *
                60000,
            checkIntervalMaxMs: Math.round(Number(document.getElementById('v2ProactiveIntervalMax').value) || 90) *
                60000,
            idleThresholdMs: Math.round(Number(document.getElementById('v2ProactiveIdleThreshold').value) || 15) *
                60000,
            probability: Number(document.getElementById('v2ProactiveProbability').value) || 0,
        },
        sticker: {
            enabled: document.getElementById('v2StickerEnabled').checked,
            syncTtlMs: Math.max(1000, Math.round(Number(document.getElementById('v2StickerSyncTtlSec').value) || 60) *
                1000),
            maxListCount: Math.min(500, Math.max(1, Math.round(Number(document.getElementById('v2StickerMaxList').value) || 100))),
            includeInPrompt: document.getElementById('v2StickerIncludePrompt').checked,
            includeBuiltinStickers: document.getElementById('v2StickerIncludeBuiltin')?.checked !== false,
            promptMaxStickers: Math.min(30, Math.max(1, Math.round(Number(document.getElementById('v2StickerPromptMax').value) || 8))),
            sendProbability: (() => {
                const raw = document.getElementById('v2StickerSendProb')?.value;
                const n = raw !== '' && raw != null && Number.isFinite(Number(raw)) ? Number(raw) : 1;
                return Math.min(1, Math.max(0, Number(n.toFixed(4))));
            })(),
            collect: {
                enabled: document.getElementById('v2StickerCollectEnabled').checked,
                shareAcrossGroups: Boolean(document.getElementById('v2StickerCollectShareGroups')?.checked),
                maxPerMinute: Math.max(0, Math.round(Number(document.getElementById('v2StickerCollectPerMin').value) || 0)),
                maxPerHour: Math.max(0, Math.round(Number(document.getElementById('v2StickerCollectPerHour').value) || 0)),
                maxRemarkChars: Math.min(50, Math.max(1, Math.round(Number(document.getElementById('v2StickerCollectRemarkMax').value) || 20))),
            },
        },
    };
}
function readContextSettings() {
    return {
        context: {
            recentLimit: Math.round(Number(document.getElementById('v2ContextRecentLimit').value) || 100),
            unreadLimit: Math.round(Number(document.getElementById('v2ContextUnreadLimit').value) || 30),
            contextWindow: Math.round(Number(document.getElementById('v2ContextWindow').value) || 20),
            longMessageFold: {
                enabled: document.getElementById('v2LongMessageFoldEnabled')?.checked !== false,
            },
        },
        qqFace: {
            enabled: document.getElementById('v2QqFaceEnabled')?.checked === true,
        },
        feedback: {
            maxLength: Math.round(Number(document.getElementById('v2FeedbackMaxLength').value) || 500),
            notifyOwnerOnError: document.getElementById('v2FeedbackNotifyOwner').checked,
        },
    };
}
async function saveV2Config(options = {}) {
    const preserveActivePreset = options?.preserveActivePreset === true;
    const silentAutoSave = options?.silentAutoSave === true;
    const imageLimits = {};
    for (const [id, key] of [
        ['v2ImageMin', 'maxImagesPerMinute'],
        ['v2ImageHour', 'maxImagesPerHour'],
        ['v2OwnerImageMin', 'ownerMaxImagesPerMinute'],
        ['v2OwnerImageHour', 'ownerMaxImagesPerHour'],
    ]) {
        const input = document.getElementById(id);
        if (!input)
            continue;
        if (input.validity && !input.validity.valid) {
            if (!silentAutoSave)
                input.reportValidity();
            return false;
        }
        imageLimits[key] = input.value === '' ? null : Number(input.value);
    }
    const tools = {};
    document.querySelectorAll('[data-v2-tool]').forEach((el) => {
        tools[el.dataset.v2Tool] = el.checked;
    });
    const remEl = document.getElementById('v2RemindersEnabled');
    if (remEl)
        tools.reminders = remEl.checked;
    const musicEl = document.getElementById('v2MusicEnabled');
    if (musicEl)
        tools.music = musicEl.checked;
    const concEl = document.getElementById('v2ConcurrencySlider');
    const maxConcurrentTurns = concEl && concEl.value !== ''
        ? (() => {
            const raw = Number(concEl.value);
            if (!Number.isFinite(raw))
                return 2;
            const n = Math.round(raw);
            return n <= 0 ? 0 : Math.min(16, Math.max(1, n));
        })()
        : undefined;
    const body = {
        ...(maxConcurrentTurns !== undefined ? { maxConcurrentTurns } : {}),
        enabled: document.getElementById('v2Enabled').checked,
        agentPreset: document.getElementById('v2AgentPreset').value.trim(),
        provideRecommendations: document.getElementById('v2ProvideRecommendations').checked,
        autoReplyCheckMs: Math.round(Number(document.getElementById('v2AutoReplyCheckSec').value) || 30) * 1000,
        tools,
        ...readWakeSettings(),
        ...readSendSettings(imageLimits),
        ...readProactiveSettings(),
        ...readContextSettings(),
        ...readRepeatSettings(),
        longForward: {
            enabled: document.getElementById('v2LongForwardEnabled')?.checked !== false,
        },
        groupWelcome: {
            enabled: document.getElementById('v2GroupWelcomeEnabled')?.checked === true,
            mode: document.getElementById('v2GroupWelcomeMode')?.value === 'ai'
                ? 'ai'
                : 'template',
            template: (document.getElementById('v2GroupWelcomeTemplate')?.value || '').trim() ||
                '欢迎 {name} 进群玩呀~',
        },
        ...(preserveActivePreset ? {} : { activePreset: '' }),
        ...(typeof collectSmartChimeFormPayload === 'function' ? { smartChime: collectSmartChimeFormPayload() } : {}),
    };
    v2AutoSaveInFlight = true;
    updateV2PromptOverheadCard();
    let r;
    try {
        r = await api('/api/socialV2/config', 'POST', body);
    }
    catch (err) {
        r = { ok: false, error: err?.message ?? String(err) };
    }
    finally {
        v2AutoSaveInFlight = false;
    }
    const msg = document.getElementById('v2ConfigMsg');
    if (msg) {
        msg.textContent = r && r.ok ? '✅ 已自动保存当前设置（未覆盖已存预设）' : '❌ ' + (r?.error || '保存失败');
        msg.className = r && r.ok ? 'meta ok' : 'meta err';
    }
    if (r && r.ok) {
        v2AutoSaveFailed = false;
        if (silentAutoSave) {
            const resolvedPreset = typeof r?.config?.activePreset === 'string' ? r.config.activePreset : '';
            if (!preserveActivePreset)
                syncV2PresetCards(resolvedPreset);
            updateV2PromptOverheadCard();
            renderV2FeatureHub();
            if (typeof syncWakeSliderLabels === 'function')
                syncWakeSliderLabels();
            if (typeof renderV2WakeMonitor === 'function')
                void renderV2WakeMonitor();
            if (typeof window !== 'undefined' && window.__lgAppleMotion?.showAutoSaveWhisper) {
                window.__lgAppleMotion.showAutoSaveWhisper('section-social-v2');
            }
        }
        else {
            await loadV2Config({ preserveFocused: true });
            const resolvedPreset = typeof r?.config?.activePreset === 'string' ? r.config.activePreset : '';
            if (!preserveActivePreset)
                syncV2PresetCards(resolvedPreset);
        }
    }
    else {
        v2AutoSaveFailed = true;
        updateV2PromptOverheadCard();
    }
    return Boolean(r && r.ok);
}
