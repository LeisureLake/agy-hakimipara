async function requestContactCache(manual) {
    const requestEpoch = { ...contactCacheViewEpoch };
    const btn = manual ? document.getElementById('obLoadContactsBtn') : null;
    const msg = manual ? document.getElementById('obContactsMsg') : null;
    if (btn)
        btn.disabled = true;
    if (msg) {
        msg.textContent = '正在从 OneBot 机器人读取群与好友列表…';
        msg.className = 'meta';
    }
    try {
        const r = await api('/api/onebot/contacts');
        if (!r || !r.ok) {
            if (msg) {
                msg.textContent =
                    '⚠️ ' + (r?.error || 'OneBot 尚未连接，当前仅展示已配置白名单与已有会话（也可展开下方手动输入群号）');
                msg.className = 'meta err';
            }
            return;
        }
        const namePatch = {};
        for (const g of r.groups || []) {
            const gid = String(g.group_id || '').trim();
            if (!gid)
                continue;
            const plat = g.platform === 'wechat' ? 'wechat' : 'qq';
            if (requestEpoch[plat] !== contactCacheViewEpoch[plat])
                continue;
            const metaKey = g.contactKey || `${plat}:${gid}`;
            obLoadedGroupsMeta.set(metaKey, g);
            if (g.group_name) {
                namePatch[`${plat}:group:${gid}`] = g.group_name;
                if (plat === 'qq')
                    namePatch[`group:${gid}`] = g.group_name;
            }
        }
        const indexFriends = () => {
            for (const f of r.friends || []) {
                const uid = String(f.user_id || '').trim();
                if (!uid)
                    continue;
                const plat = f.platform === 'wechat' ? 'wechat' : 'qq';
                if (requestEpoch[plat] !== contactCacheViewEpoch[plat])
                    continue;
                if (plat === 'qq' && r.self && String(r.self.user_id) === uid)
                    continue;
                if (plat === 'wechat' && r.wechatSelf && String(r.wechatSelf.user_id) === uid)
                    continue;
                const metaKey = f.contactKey || `${plat}:${uid}`;
                obLoadedFriendsMeta.set(metaKey, f);
                const fname = f.remark || f.nickname;
                if (fname) {
                    namePatch[`${plat}:private:${uid}`] = fname;
                    if (plat === 'qq')
                        namePatch[`private:${uid}`] = fname;
                }
            }
        };
        indexFriends();
        if (typeof applyLiveSessionNames === 'function' && Object.keys(namePatch).length > 0) {
            applyLiveSessionNames(namePatch);
        }
        if (typeof refreshModelScopeNamesOnly === 'function') {
            refreshModelScopeNamesOnly();
        }
        // 新用户尚未配置任何白名单且暂无会话时，自动切到「全部」视图方便直接拨开关勾选
        if (typeof maybeSwitchSessionsFilterForEmptySetup === 'function') {
            maybeSwitchSessionsFilterForEmptySetup();
        }
        if (typeof evaluateObQuotaRisk === 'function')
            evaluateObQuotaRisk();
        if (typeof renderUnifiedSessionsTable === 'function')
            renderUnifiedSessionsTable();
        if (msg) {
            const gLen = r.groups?.length || 0;
            const fLen = r.friends?.length || 0;
            msg.textContent = `✅ 已同步 ${gLen} 个群聊、${fLen} 位好友（在下方列表切到「未启用」或「全部」即可开启新群白名单）。`;
            msg.className = 'meta ok';
        }
    }
    catch (err) {
        if (msg) {
            msg.textContent = '❌ ' + (err?.message ?? err);
            msg.className = 'meta err';
        }
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
}
function syncWakeSliderLabels() {
    const probSlider = updateNode('v2ProbSlider');
    const probLabel = updateNode('v2ProbSliderVal');
    if (probSlider && probLabel) {
        setLgSliderPct(probSlider);
        const pct = Math.max(0, Math.min(30, Math.round(Number(probSlider.value) || 0)));
        probLabel.textContent = `${pct}%`;
        probLabel.title =
            pct === 0 ? '0%（仅点名唤醒）' : `${pct}%（约每 ${Math.max(1, Math.round(100 / pct))} 句接 1 次）`;
    }
    const hourSlider = updateNode('v2HourLimitSlider');
    const hourLabel = updateNode('v2HourLimitSliderVal');
    if (hourSlider && hourLabel) {
        setLgSliderPct(hourSlider);
        const lim = Math.max(5, Math.min(60, Math.round(Number(hourSlider.value) || 12)));
        const directFloor = Math.max(lim * 3, 60);
        hourLabel.textContent = `${lim} 次/时`;
        hourLabel.title = `${lim} 次/时（@ 独立保底 ${directFloor} 次）`;
    }
    const stickerSlider = updateNode('v2StickerProbSlider');
    const stickerLabel = updateNode('v2StickerProbSliderVal');
    if (stickerSlider && stickerLabel) {
        setLgSliderPct(stickerSlider);
        const pct = Math.max(0, Math.min(100, Math.round(Number(stickerSlider.value) ?? 100)));
        stickerLabel.textContent = `${pct}%`;
        stickerLabel.title =
            pct === 0
                ? '0%（已硬性禁发表情包）'
                : pct >= 100
                    ? '100%（不限，按语境自主发）'
                    : `${pct}%（最多 ${pct}% 回复回合允许配表情）`;
    }
    const concSlider = updateNode('v2ConcurrencySlider');
    const concLabel = updateNode('v2ConcurrencySliderVal');
    const concNote = updateNode('v2ConcurrencyRiskNote');
    if (concSlider && concLabel) {
        setLgSliderPct(concSlider);
        const rawConcVal = concSlider.value === '' ? 2 : Number(concSlider.value);
        const conc = rawConcVal === 0
            ? 0
            : Number.isFinite(rawConcVal) && rawConcVal > 0
                ? Math.min(16, Math.max(1, Math.round(rawConcVal)))
                : 2;
        const setConcTone = (el, cls) => {
            if (!el)
                return;
            el.classList.remove('apple-fg-red', 'apple-fg-amber', 'apple-fg-blue');
            if (cls)
                el.classList.add(cls);
            el.style.color = '';
        };
        if (conc === 0) {
            concLabel.textContent = '0（∞ 不限）';
            concLabel.title = '0（∞ 无限制 · 高风险）';
            setConcTone(concLabel, 'apple-fg-red');
            if (concNote) {
                concNote.textContent =
                    '🚨 无限制并发（0）：所有群聊与私聊消息立即并行唤醒，极易触发上游 API 429 限流/熔断与高额度消耗！';
                setConcTone(concNote, 'apple-fg-red');
            }
        }
        else if (conc <= 2) {
            concLabel.textContent = `${conc} 路并发`;
            concLabel.title = `${conc} 路并发（推荐默认，超限自动排队）`;
            setConcTone(concLabel, 'apple-fg-blue');
            if (concNote) {
                concNote.textContent = `默认 ${conc} 路并发最稳：多群或群聊+私聊超出时自动排队依次回复，不会丢消息。`;
                setConcTone(concNote, '');
            }
        }
        else if (conc <= 6) {
            concLabel.textContent = `${conc} 路并发`;
            concLabel.title = `${conc} 路并发（注意限流风险）`;
            setConcTone(concLabel, 'apple-fg-amber');
            if (concNote) {
                concNote.textContent = `⚠️ 风险提示：并发调高至 ${conc} 路会加快多群响应，但会提高瞬时 Token 消耗与触发上游 429 限流的概率，建议按实际活跃群数适度设置。`;
                setConcTone(concNote, 'apple-fg-amber');
            }
        }
        else {
            concLabel.textContent = `${conc} 路并发`;
            concLabel.title = `${conc} 路并发（高风险）`;
            setConcTone(concLabel, 'apple-fg-red');
            if (concNote) {
                concNote.textContent = `🚨 高并发风险警告：同时并发 ${conc} 个会话极易触发上游 API 429 限流/熔断保护并快速消耗周额度，仅建议临时测试或高配额度下使用！`;
                setConcTone(concNote, 'apple-fg-red');
            }
        }
    }
    syncSmartChimeSliderLabels();
}
function syncSmartChimeSliderLabels() {
    const pctPairs = [
        ['v2ScChimeProb', 'v2ScChimeProbVal'],
        ['v2ScPrivVoiceProb', 'v2ScPrivVoiceProbVal'],
        ['v2ScGroupVoiceProb', 'v2ScGroupVoiceProbVal'],
        ['v2ScPrivStickerProb', 'v2ScPrivStickerProbVal'],
        ['v2ScGroupStickerProb', 'v2ScGroupStickerProbVal'],
    ];
    for (const [sid, vid] of pctPairs) {
        const sEl = updateNode(sid);
        const vEl = updateNode(vid);
        if (sEl)
            setLgSliderPct(sEl);
        if (sEl && vEl) {
            const pct = Math.max(0, Math.min(100, Math.round(Number(sEl.value) || 0)));
            vEl.textContent = `${pct}%`;
        }
    }
    const thEl = updateNode('v2ScTopicThreshold');
    const thValEl = updateNode('v2ScTopicThresholdVal');
    if (thEl)
        setLgSliderPct(thEl);
    if (thEl && thValEl) {
        const th = Math.max(0, Math.min(1, Number(thEl.value) || 0));
        thValEl.textContent = th === 0 ? '0' : th.toFixed(2);
    }
}
function collectSmartChimeFormPayload() {
    const readPctProb = (id, defPct) => {
        const el = updateNode(id);
        const raw = el && el.value !== '' && Number.isFinite(Number(el.value)) ? Number(el.value) : defPct;
        return Math.min(1, Math.max(0, Math.round(raw) / 100));
    };
    const readClampInt = (id, defVal, min, max) => {
        const el = updateNode(id);
        const raw = el && el.value !== '' && Number.isFinite(Number(el.value)) ? Number(el.value) : defVal;
        return Math.min(max, Math.max(min, Math.round(raw)));
    };
    const thEl = updateNode('v2ScTopicThreshold');
    const thRaw = thEl && thEl.value !== '' && Number.isFinite(Number(thEl.value)) ? Number(thEl.value) : 0.25;
    return {
        autoAsrEnabled: updateNode('v2AutoAsrEnabled')?.checked !== false,
        chimeProbability: readPctProb('v2ScChimeProb', 20),
        topicRelevanceThreshold: Math.min(1, Math.max(0, Math.round(thRaw * 100) / 100)),
        privateAutoVoiceProb: readPctProb('v2ScPrivVoiceProb', 0),
        groupAutoVoiceProb: readPctProb('v2ScGroupVoiceProb', 0),
        privateAutoStickerProb: readPctProb('v2ScPrivStickerProb', 25),
        groupAutoStickerProb: readPctProb('v2ScGroupStickerProb', 20),
        chimeCooldownSec: readClampInt('v2ScCooldownSec', 30, 0, 3600),
        nonOwnerHourlyCap: readClampInt('v2ScNonOwnerHourlyCap', 15, 0, 500),
        streakMaxReplies: readClampInt('v2ScStreakMax', 6, 0, 50),
        streakWindowSec: readClampInt('v2ScStreakWindowSec', 180, 10, 3600),
        burstMaxReplies: readClampInt('v2ScBurstMax', 10, 0, 200),
        burstWindowSec: readClampInt('v2ScBurstWindowSec', 120, 10, 3600),
        noOwnerStreakBrake: readClampInt('v2ScNoOwnerBrake', 6, 0, 200),
        autoVoiceMaxChars: readClampInt('v2ScAutoVoiceMaxChars', 60, 5, 300),
        nightQuietStartHour: readClampInt('v2ScNightStart', 1, 0, 24),
        nightQuietEndHour: readClampInt('v2ScNightEnd', 8, 0, 24),
    };
}
function fillSmartChimeForm(scRaw) {
    const sc = scRaw && typeof scRaw === 'object' ? scRaw : {};
    const asrEl = updateNode('v2AutoAsrEnabled');
    if (asrEl)
        asrEl.checked = sc.autoAsrEnabled !== false;
    const setSliderPctVal = (id, prob, defPct) => {
        const el = updateNode(id);
        if (!el)
            return;
        const pct = Number.isFinite(Number(prob)) ? Math.round(Math.min(1, Math.max(0, Number(prob))) * 100) : defPct;
        el.value = String(pct);
    };
    setSliderPctVal('v2ScChimeProb', sc.chimeProbability, 20);
    setSliderPctVal('v2ScPrivVoiceProb', sc.privateAutoVoiceProb, 0);
    setSliderPctVal('v2ScGroupVoiceProb', sc.groupAutoVoiceProb, 0);
    setSliderPctVal('v2TtsPrivAutoVoiceProb', sc.privateAutoVoiceProb, 0);
    setSliderPctVal('v2TtsGroupAutoVoiceProb', sc.groupAutoVoiceProb, 0);
    setSliderPctVal('v2ScPrivStickerProb', sc.privateAutoStickerProb, 25);
    setSliderPctVal('v2ScGroupStickerProb', sc.groupAutoStickerProb, 20);
    const thEl = updateNode('v2ScTopicThreshold');
    if (thEl) {
        const th = Number.isFinite(Number(sc.topicRelevanceThreshold))
            ? Math.min(1, Math.max(0, Number(sc.topicRelevanceThreshold)))
            : 0.25;
        thEl.value = String(th);
    }
    const setNumVal = (id, val, defVal) => {
        const el = updateNode(id);
        if (!el)
            return;
        el.value = String(Number.isFinite(Number(val)) ? Math.round(Number(val)) : defVal);
    };
    setNumVal('v2ScCooldownSec', sc.chimeCooldownSec, 30);
    setNumVal('v2ScNonOwnerHourlyCap', sc.nonOwnerHourlyCap, 15);
    setNumVal('v2ScStreakMax', sc.streakMaxReplies, 6);
    setNumVal('v2ScStreakWindowSec', sc.streakWindowSec, 180);
    setNumVal('v2ScBurstMax', sc.burstMaxReplies, 10);
    setNumVal('v2ScBurstWindowSec', sc.burstWindowSec, 120);
    setNumVal('v2ScNoOwnerBrake', sc.noOwnerStreakBrake, 6);
    setNumVal('v2ScAutoVoiceMaxChars', sc.autoVoiceMaxChars, 60);
    setNumVal('v2TtsAutoVoiceMaxChars', sc.autoVoiceMaxChars, 60);
    setNumVal('v2ScNightStart', sc.nightQuietStartHour, 1);
    setNumVal('v2ScNightEnd', sc.nightQuietEndHour, 8);
    syncSmartChimeSliderLabels();
    if (typeof syncTtsSliderLabels === 'function')
        syncTtsSliderLabels();
}
function scheduleWakeSlidersAutoSave() {
    if (typeof window !== 'undefined' && window.__v2HydratingForm)
        return;
    if (__v2WakeSlidersAutoSaveTimer)
        clearTimeout(__v2WakeSlidersAutoSaveTimer);
    const msgEl = updateNode('v2SliderMsg');
    if (msgEl) {
        msgEl.textContent = '自动保存中…';
        msgEl.className = 'meta';
    }
    __v2WakeSlidersAutoSaveTimer = setTimeout(async () => {
        __v2WakeSlidersAutoSaveTimer = null;
        const snap = collectWakeSlidersPayload(true);
        if (!snap)
            return;
        try {
            const r = await api('/api/socialV2/config', 'POST', snap.body);
            if (r && r.ok) {
                const resolvedPreset = typeof r?.config?.activePreset === 'string' ? r.config.activePreset : '';
                if (typeof syncV2PresetCards === 'function')
                    syncV2PresetCards(resolvedPreset);
                else if (typeof markV2ManualPresetState === 'function')
                    markV2ManualPresetState();
                if (typeof updateV2PromptOverheadCard === 'function')
                    updateV2PromptOverheadCard();
                if (typeof renderV2WakeMonitor === 'function')
                    void renderV2WakeMonitor();
                if (typeof window !== 'undefined' && window.__lgAppleMotion?.showAutoSaveWhisper) {
                    window.__lgAppleMotion.showAutoSaveWhisper('section-social-v2');
                }
                const stkText = snap.stickerProb !== null ? ` · 表情 ${Math.round(snap.stickerProb * 100)}%` : '';
                const concText = snap.concVal !== null ? (snap.concVal === 0 ? ' · 并发不限' : ` · 并发 ${snap.concVal} 路`) : '';
                if (msgEl) {
                    msgEl.textContent = `✅ 已自动保存：接话 ${Math.round(snap.prob * 100)}% · ${snap.hourLimit} 次/时${stkText}${concText}`;
                    msgEl.className = 'meta ok';
                }
            }
            else if (msgEl) {
                msgEl.textContent = '❌ ' + (r?.error || '自动保存失败');
                msgEl.className = 'meta err';
            }
        }
        catch (err) {
            if (msgEl) {
                msgEl.textContent = '❌ ' + (err?.message ?? err);
                msgEl.className = 'meta err';
            }
        }
    }, 260);
}
updateNode('v2ProbSlider')?.addEventListener('input', function () {
    const recInput = updateNode('v2RecProb');
    if (recInput)
        recInput.value = (Number(this.value) / 100).toFixed(2);
    syncWakeSliderLabels();
    if (typeof updateV2PromptOverheadCard === 'function')
        updateV2PromptOverheadCard();
});
updateNode('v2HourLimitSlider')?.addEventListener('input', function () {
    const hourInput = updateNode('v2MaxWakeHour');
    if (hourInput)
        hourInput.value = String(this.value);
    syncWakeSliderLabels();
    if (typeof updateV2PromptOverheadCard === 'function')
        updateV2PromptOverheadCard();
});
updateNode('v2StickerProbSlider')?.addEventListener('input', function () {
    const pct = Math.max(0, Math.min(100, Math.round(Number(this.value) || 0)));
    const spInput = updateNode('v2StickerSendProb');
    if (spInput)
        spInput.value = (pct / 100).toFixed(2);
    if (document.documentElement?.dataset?.devMode !== '1') {
        const privEl = updateNode('v2ScPrivStickerProb');
        const grpEl = updateNode('v2ScGroupStickerProb');
        if (privEl)
            privEl.value = String(pct);
        if (grpEl)
            grpEl.value = String(pct);
    }
    syncWakeSliderLabels();
    if (typeof updateV2PromptOverheadCard === 'function')
        updateV2PromptOverheadCard();
});
updateNode('v2ConcurrencySlider')?.addEventListener('input', function () {
    syncWakeSliderLabels();
});
