function ttsField(id) {
    return document.getElementById(id);
}
// ── AI 语音条合成 (TTS) 设置与网页一键试听 ─────────────────────────────────
function syncTtsEnginePanels() {
    const engine = ttsField('v2TtsEngine')?.value || 'edge';
    const show = (id, on) => {
        const el = ttsField(id);
        if (el)
            el.hidden = !on;
    };
    show('v2TtsEdgePanel', engine === 'edge');
    show('v2TtsDoubaoPanel', engine === 'doubao');
    show('v2TtsGeminiPanel', engine === 'gemini');
    show('v2TtsGoogleCloudPanel', engine === 'googlecloud');
    show('v2TtsBreezePanel', engine === 'breeze');
    show('v2TtsFishPanel', engine === 'fish');
    show('v2TtsDashscopePanel', engine === 'dashscope');
    show('v2TtsOpenaiPanel', engine === 'openai');
    show('v2TtsGptPanel', engine === 'gptsovits');
    const pill = ttsField('v2TtsStatusPill');
    if (pill) {
        const enabled = ttsField('v2TtsEnabled')?.checked === true;
        const names = {
            edge: 'Edge-TTS',
            doubao: '豆包语音',
            system: '系统语音',
            gemini: 'Gemini TTS',
            googlecloud: 'Google Cloud TTS',
            breeze: 'BreezeBlue 云端语音',
            fish: 'Fish Audio · Drama 3',
            dashscope: '阿里云百炼 · DashScope',
            openai: 'OpenAI 兼容',
            gptsovits: 'GPT-SoVITS',
        };
        pill.textContent = `${enabled ? '🟢 已启用' : '⏸ 未启用'} · ${names[engine] || engine}`;
        pill.className = enabled ? 'pill g' : 'pill';
    }
}
function parseTtsSliderInt(raw, def = 0, min = -50, max = 100) {
    const m = /-?\d+/.exec(String(raw ?? ''));
    if (!m)
        return def;
    const n = Number(m[0]);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
}
function formatTtsRate(val) {
    const n = parseTtsSliderInt(val, 0, -50, 100);
    return `${n >= 0 ? '+' : ''}${n}%`;
}
function formatTtsPitch(val) {
    const n = parseTtsSliderInt(val, 0, -50, 50);
    return `${n >= 0 ? '+' : ''}${n}Hz`;
}
function syncTtsSliderLabels() {
    const rateEl = ttsField('v2TtsRate');
    const rateVal = ttsField('v2TtsRateVal');
    if (rateEl) {
        if (rateVal)
            rateVal.textContent = formatTtsRate(rateEl.value);
        if (typeof setLgSliderPct === 'function')
            setLgSliderPct(rateEl);
    }
    const pitchEl = ttsField('v2TtsPitch');
    const pitchVal = ttsField('v2TtsPitchVal');
    if (pitchEl) {
        if (pitchVal)
            pitchVal.textContent = formatTtsPitch(pitchEl.value);
        if (typeof setLgSliderPct === 'function')
            setLgSliderPct(pitchEl);
    }
    for (const [sid, vid] of [
        ['v2TtsPrivAutoVoiceProb', 'v2TtsPrivAutoVoiceProbVal'],
        ['v2TtsGroupAutoVoiceProb', 'v2TtsGroupAutoVoiceProbVal'],
    ]) {
        const sEl = ttsField(sid);
        const vEl = ttsField(vid);
        if (sEl) {
            const pct = Math.min(100, Math.max(0, Math.round(Number(sEl.value) || 0)));
            if (vEl)
                vEl.textContent = `${pct}%`;
            if (typeof setLgSliderPct === 'function')
                setLgSliderPct(sEl);
        }
    }
}
let v2TtsRoleVoicesState = {};
function renderTtsRoleBindingsList() {
    const box = ttsField('v2TtsRoleBindList');
    if (!box)
        return;
    const entries = Object.entries(v2TtsRoleVoicesState || {});
    if (entries.length === 0) {
        box.textContent = '当前尚未配置角色专属声线绑定。';
        return;
    }
    box.innerHTML = entries
        .map(([roleName, item]) => {
        const summary = [
            item.engine ? `引擎:${item.engine}` : '跟随全局引擎',
            item.voice ||
                item.doubaoVoice ||
                item.geminiVoice ||
                item.googlecloudVoice ||
                item.breezeVoiceId ||
                item.fishVoiceId ||
                item.dashscopeVoice ||
                item.openaiVoice ||
                '',
            item.gptsovitsRefAudio ? `参考音频:${item.gptsovitsRefAudio}` : '',
        ]
            .filter(Boolean)
            .join(' · ');
        return `<span class="pill" style="margin:2px 6px 2px 0;display:inline-flex;align-items:center;gap:6px">🎭 <b>${esc(roleName)}</b>（${esc(summary || '默认参数')}）<button type="button" class="small" data-tts-unbind-role="${esc(roleName)}" style="padding:0 6px;min-height:20px">移除</button></span>`;
    })
        .join('');
}
function collectTtsAutoVoiceFromForm() {
    const readPct = (id, fallbackId) => {
        const el = ttsField(id) || (fallbackId ? ttsField(fallbackId) : null);
        const raw = el && el.value !== '' && Number.isFinite(Number(el.value)) ? Number(el.value) : 0;
        return Math.min(1, Math.max(0, Math.round(raw) / 100));
    };
    const maxEl = ttsField('v2TtsAutoVoiceMaxChars') || ttsField('v2ScAutoVoiceMaxChars');
    const maxRaw = maxEl && maxEl.value !== '' && Number.isFinite(Number(maxEl.value)) ? Number(maxEl.value) : 60;
    return {
        privateAutoVoiceProb: readPct('v2TtsPrivAutoVoiceProb', 'v2ScPrivVoiceProb'),
        groupAutoVoiceProb: readPct('v2TtsGroupAutoVoiceProb', 'v2ScGroupVoiceProb'),
        autoVoiceMaxChars: Math.min(300, Math.max(5, Math.round(maxRaw))),
    };
}
function collectTtsConfigFromForm() {
    const readTrim = (id) => ttsField(id)?.value?.trim() || '';
    return {
        enabled: ttsField('v2TtsEnabled')?.checked === true,
        spontaneousSpeak: ttsField('v2TtsSpontaneousSpeak')?.checked === true,
        allowAiSpeakTool: ttsField('v2TtsAllowSpeakTool')?.checked === true,
        autoVoiceTimeoutMs: Math.min(20000, Math.max(500, Math.round(Number(ttsField('v2TtsAutoVoiceTimeoutMs')?.value) || 4800))),
        engine: ttsField('v2TtsEngine')?.value || 'edge',
        voice: ttsField('v2TtsEdgeVoice')?.value || 'zh-CN-XiaoyiNeural',
        rate: formatTtsRate(ttsField('v2TtsRate')?.value),
        pitch: formatTtsPitch(ttsField('v2TtsPitch')?.value),
        fallbackToSystem: ttsField('v2TtsFallbackSystem')?.checked !== false,
        fallbackToText: ttsField('v2TtsFallbackText')?.checked !== false,
        strictRoleVoice: ttsField('v2TtsStrictRoleVoice')?.checked === true,
        roleVoices: { ...v2TtsRoleVoicesState },
        doubaoApiKey: readTrim('v2TtsDoubaoKey'),
        doubaoVoice: readTrim('v2TtsDoubaoVoice') || 'zh_female_vv_uranus_bigtts',
        doubaoResourceId: readTrim('v2TtsDoubaoResourceId'),
        doubaoSpeedRatio: Number(ttsField('v2TtsDoubaoSpeed')?.value ?? 1) || 1,
        geminiPlatform: readTrim('v2TtsGeminiPlatform'),
        geminiLocation: readTrim('v2TtsGeminiLocation'),
        geminiApiKey: readTrim('v2TtsGeminiKey'),
        geminiBaseUrl: readTrim('v2TtsGeminiBaseUrl'),
        geminiModel: readTrim('v2TtsGeminiModel') || 'gemini-3.8-flash-lite-tts',
        geminiVoice: readTrim('v2TtsGeminiVoice') || 'Kore',
        googlecloudApiKey: readTrim('v2TtsGcKey'),
        googlecloudBaseUrl: readTrim('v2TtsGcBaseUrl'),
        googlecloudVoice: readTrim('v2TtsGcVoice') || 'cmn-CN-Wavenet-A',
        googlecloudLanguageCode: readTrim('v2TtsGcLang') || 'cmn-CN',
        googlecloudSpeakingRate: Number(ttsField('v2TtsGcRate')?.value ?? 1) || 1,
        googlecloudPitch: Number.isFinite(Number(ttsField('v2TtsGcPitch')?.value))
            ? Number(ttsField('v2TtsGcPitch').value)
            : 0,
        googlecloudVolumeGainDb: Number.isFinite(Number(ttsField('v2TtsGcVolumeGain')?.value))
            ? Number(ttsField('v2TtsGcVolumeGain').value)
            : 0,
        googlecloudEffectsProfile: ttsField('v2TtsGcEffectsProfile')?.value || '',
        breezeApiKey: readTrim('v2TtsBreezeApiKey'),
        breezeBaseUrl: readTrim('v2TtsBreezeBaseUrl'),
        breezeVoiceId: readTrim('v2TtsBreezeVoiceId'),
        breezeModelId: readTrim('v2TtsBreezeModelId') || 'breeze-tts-2',
        breezeOutputFormat: ttsField('v2TtsBreezeOutputFormat')?.value === 'wav' ? 'wav' : 'mp3',
        breezeInstructions: readTrim('v2TtsBreezeInstructions'),
        breezeGuidanceScale: Number.isFinite(Number(ttsField('v2TtsBreezeGuidanceScale')?.value))
            ? Number(ttsField('v2TtsBreezeGuidanceScale').value)
            : 1,
        breezeSpeakerBoost: ttsField('v2TtsBreezeSpeakerBoost')?.checked !== false,
        fishApiKey: readTrim('v2TtsFishKey'),
        fishVoiceId: readTrim('v2TtsFishVoice'),
        fishInstructions: readTrim('v2TtsFishInstructions'),
        dashscopeBaseUrl: readTrim('v2TtsDashscopeBaseUrl') || 'https://dashscope.aliyuncs.com',
        dashscopeApiKey: readTrim('v2TtsDashscopeKey'),
        dashscopeModel: readTrim('v2TtsDashscopeModel') || 'qwen-audio-3.1-tts-plus',
        dashscopeVoice: readTrim('v2TtsDashscopeVoice') || 'Cherry',
        dashscopeFormat: ttsField('v2TtsDashscopeFormat')?.value === 'wav' ? 'wav' : 'mp3',
        dashscopeSampleRate: Number.isFinite(Number(ttsField('v2TtsDashscopeSampleRate')?.value))
            ? Number(ttsField('v2TtsDashscopeSampleRate').value)
            : 24000,
        dashscopeInstruction: readTrim('v2TtsDashscopeInstruction'),
        openaiBaseUrl: readTrim('v2TtsOpenaiBaseUrl'),
        openaiApiKey: readTrim('v2TtsOpenaiKey'),
        openaiModel: readTrim('v2TtsOpenaiModel') || 'tts-1',
        openaiVoice: readTrim('v2TtsOpenaiVoice') || 'alloy',
        openaiPreserveMarkup: ttsField('v2TtsOpenaiPreserveMarkup')?.checked === true,
        gptsovitsUrl: readTrim('v2TtsGptUrl') || 'http://127.0.0.1:9880/tts',
        gptsovitsRefAudio: readTrim('v2TtsGptRefAudio'),
        gptsovitsPromptText: readTrim('v2TtsGptPromptText'),
        gptsovitsSplitMethod: ttsField('v2TtsGptSplitMethod')?.value || 'cut0',
    };
}
function fillTtsConfigForm(cfg, extra = {}) {
    if (!cfg || typeof cfg !== 'object')
        return;
    const setVal = (id, v) => {
        const el = ttsField(id);
        if (el && v !== undefined)
            el.value = String(v);
    };
    const setChk = (id, v) => {
        const el = ttsField(id);
        if (el) {
            el.checked = Boolean(v);
            if (typeof window !== 'undefined')
                window.__lgToggleEngine?.syncInput?.(el);
        }
    };
    setChk('v2TtsEnabled', cfg.enabled === true);
    const allowSpeak = extra.allowAiSpeakTool !== undefined
        ? Boolean(extra.allowAiSpeakTool)
        : cfg.allowAiSpeakTool !== undefined
            ? Boolean(cfg.allowAiSpeakTool)
            : Boolean(document.querySelector('#v2Tools [data-v2-tool="sendVoice"]')?.checked);
    setChk('v2TtsAllowSpeakTool', allowSpeak);
    setChk('v2TtsSpontaneousSpeak', cfg.spontaneousSpeak === true);
    const toolChk = document.querySelector('#v2Tools [data-v2-tool="sendVoice"]');
    if (toolChk) {
        toolChk.checked = allowSpeak;
        if (typeof window !== 'undefined')
            window.__lgToggleEngine?.syncInput?.(toolChk);
    }
    const av = extra.autoVoice && typeof extra.autoVoice === 'object' ? extra.autoVoice : null;
    if (av) {
        const privPct = Number.isFinite(Number(av.privateAutoVoiceProb))
            ? Math.round(Math.min(1, Math.max(0, Number(av.privateAutoVoiceProb))) * 100)
            : 0;
        const grpPct = Number.isFinite(Number(av.groupAutoVoiceProb))
            ? Math.round(Math.min(1, Math.max(0, Number(av.groupAutoVoiceProb))) * 100)
            : 0;
        const maxChars = Number.isFinite(Number(av.autoVoiceMaxChars))
            ? Math.min(300, Math.max(5, Math.round(Number(av.autoVoiceMaxChars))))
            : 60;
        setVal('v2TtsPrivAutoVoiceProb', privPct);
        setVal('v2TtsGroupAutoVoiceProb', grpPct);
        setVal('v2TtsAutoVoiceMaxChars', maxChars);
        setVal('v2ScPrivVoiceProb', privPct);
        setVal('v2ScGroupVoiceProb', grpPct);
        setVal('v2ScAutoVoiceMaxChars', maxChars);
        if (typeof syncSmartChimeSliderLabels === 'function')
            syncSmartChimeSliderLabels();
    }
    const defaultTimeout = String(cfg.engine || '').toLowerCase() === 'gptsovits' ? 15000 : 4800;
    const rawTimeout = Number(cfg.autoVoiceTimeoutMs);
    setVal('v2TtsAutoVoiceTimeoutMs', Number.isFinite(rawTimeout) && rawTimeout > 0 && !(rawTimeout === 4800 && defaultTimeout === 15000)
        ? rawTimeout
        : defaultTimeout);
    setVal('v2TtsEngine', cfg.engine || 'edge');
    setVal('v2TtsEdgeVoice', cfg.voice || 'zh-CN-XiaoyiNeural');
    setVal('v2TtsRate', parseTtsSliderInt(cfg.rate, 0, -50, 100));
    setVal('v2TtsPitch', parseTtsSliderInt(cfg.pitch, 0, -50, 50));
    syncTtsSliderLabels();
    setChk('v2TtsFallbackSystem', cfg.fallbackToSystem !== false);
    setChk('v2TtsFallbackText', cfg.fallbackToText !== false);
    setVal('v2TtsDoubaoVoice', cfg.doubaoVoice || 'zh_female_vv_uranus_bigtts');
    const dbPreset = ttsField('v2TtsDoubaoVoicePreset');
    if (dbPreset) {
        const matched = Array.from(dbPreset.options).some((o) => o.value === cfg.doubaoVoice);
        if (matched)
            dbPreset.value = cfg.doubaoVoice;
    }
    setVal('v2TtsDoubaoResourceId', cfg.doubaoResourceId || '');
    setVal('v2TtsDoubaoSpeed', cfg.doubaoSpeedRatio ?? 1);
    const dbKeyEl = ttsField('v2TtsDoubaoKey');
    if (dbKeyEl)
        dbKeyEl.placeholder = cfg.hasDoubaoApiKey
            ? '已保存 Key（留空保持不变）'
            : '语音技术 → 设置 → API Key（与方舟 Key 不通用）';
    fillTtsProviders(cfg, setVal, setChk);
}
function fillTtsProviders(cfg, setVal, setChk) {
    setVal('v2TtsGeminiPlatform', cfg.geminiPlatform || 'studio');
    setVal('v2TtsGeminiLocation', cfg.geminiLocation || 'global');
    setVal('v2TtsGeminiBaseUrl', cfg.geminiBaseUrl || '');
    const gmSel = ttsField('v2TtsGeminiModel');
    const targetGm = cfg.geminiModel || 'gemini-3.8-flash-lite-tts';
    if (gmSel) {
        if (!Array.from(gmSel.options).some((o) => o.value === targetGm)) {
            const opt = document.createElement('option');
            opt.value = targetGm;
            opt.textContent = targetGm;
            gmSel.appendChild(opt);
        }
        gmSel.value = targetGm;
    }
    const targetGv = cfg.geminiVoice || 'Kore';
    setVal('v2TtsGeminiVoice', targetGv);
    const gvPreset = ttsField('v2TtsGeminiVoicePreset');
    if (gvPreset) {
        const matched = Array.from(gvPreset.options).some((o) => o.value === targetGv);
        if (matched)
            gvPreset.value = targetGv;
    }
    const gk = ttsField('v2TtsGeminiKey');
    if (gk)
        gk.placeholder = cfg.hasGeminiApiKey ? '已保存 Key（留空保持不变）' : '输入 Gemini API Key';
    setVal('v2TtsGcBaseUrl', cfg.googlecloudBaseUrl || '');
    const targetGcVoice = cfg.googlecloudVoice || 'cmn-CN-Wavenet-A';
    setVal('v2TtsGcVoice', targetGcVoice);
    setVal('v2TtsGcLang', cfg.googlecloudLanguageCode || 'cmn-CN');
    const gcPreset = ttsField('v2TtsGcVoicePreset');
    if (gcPreset) {
        const matched = Array.from(gcPreset.options).some((o) => o.value === targetGcVoice);
        if (matched)
            gcPreset.value = targetGcVoice;
    }
    setVal('v2TtsGcRate', cfg.googlecloudSpeakingRate ?? 1);
    setVal('v2TtsGcPitch', cfg.googlecloudPitch ?? 0);
    setVal('v2TtsGcVolumeGain', cfg.googlecloudVolumeGainDb ?? 0);
    setVal('v2TtsGcEffectsProfile', cfg.googlecloudEffectsProfile || '');
    const keyHint = (id, saved, hint) => {
        const field = ttsField(id);
        if (field)
            field.placeholder = saved ? '已保存 Key（留空保持不变）' : hint;
    };
    keyHint('v2TtsGcKey', cfg.hasGooglecloudApiKey, '输入 Google Cloud Text-to-Speech API Key');
    setVal('v2TtsBreezeBaseUrl', cfg.breezeBaseUrl || '');
    const populateVoiceSettings = () => {
        setVal('v2TtsBreezeVoiceId', cfg.breezeVoiceId || '');
        setVal('v2TtsBreezeModelId', cfg.breezeModelId || 'breeze-tts-2');
        setVal('v2TtsBreezeOutputFormat', cfg.breezeOutputFormat === 'wav' ? 'wav' : 'mp3');
        setVal('v2TtsBreezeGuidanceScale', cfg.breezeGuidanceScale ?? 1);
        setChk('v2TtsBreezeSpeakerBoost', cfg.breezeSpeakerBoost !== false);
        setVal('v2TtsBreezeInstructions', cfg.breezeInstructions || '');
        keyHint('v2TtsBreezeApiKey', cfg.hasBreezeApiKey, '输入 brz_...（留空保持已存 Key）');
        setVal('v2TtsFishVoice', cfg.fishVoiceId || '');
        setVal('v2TtsFishInstructions', cfg.fishInstructions || '');
        keyHint('v2TtsFishKey', cfg.hasFishApiKey, '输入 Fish Audio Bearer API Key（留空保持已存 Key）');
        setVal('v2TtsDashscopeBaseUrl', cfg.dashscopeBaseUrl || 'https://dashscope.aliyuncs.com');
        setVal('v2TtsDashscopeModel', cfg.dashscopeModel || 'qwen-audio-3.1-tts-plus');
        setVal('v2TtsDashscopeVoice', cfg.dashscopeVoice || 'Cherry');
        setVal('v2TtsDashscopeFormat', cfg.dashscopeFormat === 'wav' ? 'wav' : 'mp3');
        setVal('v2TtsDashscopeSampleRate', cfg.dashscopeSampleRate || 24000);
        setVal('v2TtsDashscopeInstruction', cfg.dashscopeInstruction || '');
        keyHint('v2TtsDashscopeKey', cfg.hasDashscopeApiKey, '输入阿里云百炼 sk-... API Key（留空保留已存）');
        setVal('v2TtsOpenaiBaseUrl', cfg.openaiBaseUrl || '');
        setVal('v2TtsOpenaiModel', cfg.openaiModel || 'tts-1');
        setVal('v2TtsOpenaiVoice', cfg.openaiVoice || 'alloy');
        setChk('v2TtsOpenaiPreserveMarkup', cfg.openaiPreserveMarkup === true);
        keyHint('v2TtsOpenaiKey', cfg.hasOpenaiApiKey, '输入 Bearer Key');
        setVal('v2TtsGptUrl', cfg.gptsovitsUrl || 'http://127.0.0.1:9880/tts');
        setVal('v2TtsGptRefAudio', cfg.gptsovitsRefAudio || '');
        setVal('v2TtsGptPromptText', cfg.gptsovitsPromptText || '');
        setVal('v2TtsGptSplitMethod', cfg.gptsovitsSplitMethod || 'cut0');
        setChk('v2TtsStrictRoleVoice', cfg.strictRoleVoice === true);
        v2TtsRoleVoicesState =
            cfg.roleVoices && typeof cfg.roleVoices === 'object' && !Array.isArray(cfg.roleVoices)
                ? JSON.parse(JSON.stringify(cfg.roleVoices))
                : {};
        renderTtsRoleBindingsList();
        syncTtsEnginePanels();
    };
    populateVoiceSettings();
}
async function loadTtsConfig() {
    try {
        const r = await api('/api/voice/tts/config');
        if (r?.ok && r.config)
            fillTtsConfigForm(r.config, r);
    }
    catch {
        globalThis.noteFallback?.('social-v2-tts:fallback:loadTtsConfig.api');
    }
}
ttsField('v2TtsEnabled')?.addEventListener('change', function () {
    if (this.checked) {
        const allowEl = ttsField('v2TtsAllowSpeakTool');
        if (allowEl && !allowEl.checked) {
            allowEl.checked = true;
            if (typeof window !== 'undefined')
                window.__lgToggleEngine?.syncInput?.(allowEl);
        }
    }
    syncTtsEnginePanels();
});
ttsField('v2TtsEngine')?.addEventListener('change', function () {
    if (this.value === 'gptsovits') {
        const tEl = ttsField('v2TtsAutoVoiceTimeoutMs');
        if (tEl && (!tEl.value || Number(tEl.value) === 4800))
            tEl.value = '15000';
    }
    syncTtsEnginePanels();
});
ttsField('v2TtsSpontaneousSpeak')?.addEventListener('change', function () {
    if (this.checked) {
        for (const id of ['v2TtsEnabled', 'v2TtsAllowSpeakTool']) {
            const el = ttsField(id);
            if (el && !el.checked) {
                el.checked = true;
                if (typeof window !== 'undefined')
                    window.__lgToggleEngine?.syncInput?.(el);
            }
        }
        syncTtsEnginePanels();
    }
});
ttsField('v2TtsPrivAutoVoiceProb')?.addEventListener('input', function () {
    const scEl = ttsField('v2ScPrivVoiceProb');
    if (scEl) {
        scEl.value = this.value;
        if (typeof syncSmartChimeSliderLabels === 'function')
            syncSmartChimeSliderLabels();
    }
    syncTtsSliderLabels();
});
ttsField('v2TtsGroupAutoVoiceProb')?.addEventListener('input', function () {
    const scEl = ttsField('v2ScGroupVoiceProb');
    if (scEl) {
        scEl.value = this.value;
        if (typeof syncSmartChimeSliderLabels === 'function')
            syncSmartChimeSliderLabels();
    }
    syncTtsSliderLabels();
});
ttsField('v2TtsAutoVoiceMaxChars')?.addEventListener('change', function () {
    const scEl = ttsField('v2ScAutoVoiceMaxChars');
    if (scEl)
        scEl.value = this.value;
});
ttsField('v2TtsQuickAutoVoiceBtn')?.addEventListener('click', () => {
    for (const id of ['v2TtsEnabled', 'v2TtsAllowSpeakTool', 'v2TtsSpontaneousSpeak']) {
        const el = ttsField(id);
        if (el && !el.checked) {
            el.checked = true;
            if (typeof window !== 'undefined')
                window.__lgToggleEngine?.syncInput?.(el);
        }
    }
    const privEl = ttsField('v2TtsPrivAutoVoiceProb');
    if (privEl && !(Number(privEl.value) > 0))
        privEl.value = '35';
    const grpEl = ttsField('v2TtsGroupAutoVoiceProb');
    if (grpEl && !(Number(grpEl.value) > 0))
        grpEl.value = '15';
    syncTtsEnginePanels();
    syncTtsSliderLabels();
    ttsField('v2TtsSaveBtn')?.click();
});
ttsField('v2TtsRate')?.addEventListener('input', syncTtsSliderLabels);
ttsField('v2TtsPitch')?.addEventListener('input', syncTtsSliderLabels);
if (typeof upgradeLgGlassSliders === 'function')
    upgradeLgGlassSliders();
syncTtsSliderLabels();
ttsField('v2TtsDoubaoVoicePreset')?.addEventListener('change', function () {
    const input = ttsField('v2TtsDoubaoVoice');
    if (input && this.value)
        input.value = this.value;
});
ttsField('v2TtsGeminiVoicePreset')?.addEventListener('change', function () {
    const input = ttsField('v2TtsGeminiVoice');
    if (input && this.value)
        input.value = this.value;
});
ttsField('v2TtsGcVoicePreset')?.addEventListener('change', function () {
    const voiceEl = ttsField('v2TtsGcVoice');
    const langEl = ttsField('v2TtsGcLang');
    if (voiceEl && this.value)
        voiceEl.value = this.value;
    const opt = this.options?.[this.selectedIndex];
    const lang = opt?.dataset?.lang || /^([a-z]{2,3}-[A-Z]{2})(?:-|$)/.exec(this.value || '')?.[1];
    if (langEl && lang)
        langEl.value = lang;
});
ttsField('v2TtsRoleBindAddBtn')?.addEventListener('click', () => {
    const roleName = ttsField('v2TtsRoleBindName')?.value?.trim() || '';
    const msgEl = ttsField('v2TtsMsg');
    if (!roleName) {
        if (msgEl) {
            msgEl.textContent = '⚠️ 请先输入要绑定的角色卡名称';
            msgEl.className = 'meta err';
        }
        return;
    }
    const eng = ttsField('v2TtsRoleBindEngine')?.value?.trim() || '';
    const voiceId = ttsField('v2TtsRoleBindVoice')?.value?.trim() || '';
    const gptRef = ttsField('v2TtsRoleBindGptRef')?.value?.trim() || '';
    const gptPrompt = ttsField('v2TtsRoleBindGptPrompt')?.value?.trim() || '';
    const entry = {};
    if (eng)
        entry.engine = eng;
    if (voiceId) {
        const targetEng = eng || ttsField('v2TtsEngine')?.value || 'edge';
        if (targetEng === 'doubao')
            entry.doubaoVoice = voiceId;
        else if (targetEng === 'gemini')
            entry.geminiVoice = voiceId;
        else if (targetEng === 'googlecloud')
            entry.googlecloudVoice = voiceId;
        else if (targetEng === 'breeze')
            entry.breezeVoiceId = voiceId;
        else if (targetEng === 'fish')
            entry.fishVoiceId = voiceId;
        else if (targetEng === 'dashscope')
            entry.dashscopeVoice = voiceId;
        else if (targetEng === 'openai')
            entry.openaiVoice = voiceId;
        else
            entry.voice = voiceId;
    }
    if (gptRef)
        entry.gptsovitsRefAudio = gptRef;
    if (gptPrompt)
        entry.gptsovitsPromptText = gptPrompt;
    if (Object.keys(entry).length === 0) {
        if (msgEl) {
            msgEl.textContent = '⚠️ 请至少选择专属引擎、音色 ID 或参考音频中的一项';
            msgEl.className = 'meta err';
        }
        return;
    }
    v2TtsRoleVoicesState[roleName] = entry;
    renderTtsRoleBindingsList();
    if (msgEl) {
        msgEl.textContent = `🎭 已暂存角色「${roleName}」专属声线，点击「保存语音设置」后正式生效`;
        msgEl.className = 'meta ok';
    }
});
ttsField('v2TtsRoleBindList')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-tts-unbind-role]');
    if (!btn)
        return;
    const roleName = btn.getAttribute('data-tts-unbind-role');
    if (roleName && Object.prototype.hasOwnProperty.call(v2TtsRoleVoicesState, roleName)) {
        delete v2TtsRoleVoicesState[roleName];
        renderTtsRoleBindingsList();
    }
});
ttsField('v2TtsPreviewBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const orig = this.textContent;
    this.textContent = '⏳ 合成试听中…';
    const msgEl = ttsField('v2TtsMsg');
    const audioEl = ttsField('v2TtsPreviewAudio');
    if (msgEl) {
        msgEl.textContent = '⏳ 正在合成试听音频…';
        msgEl.className = 'meta';
    }
    try {
        const text = ttsField('v2TtsPreviewText')?.value?.trim() || '主人好呀，这是一条测试语音，听起来自然吗？';
        const previewRoleName = ttsField('v2TtsRoleBindName')?.value?.trim() || '';
        const r = await api('/api/voice/tts/preview', 'POST', {
            text,
            roleName: previewRoleName,
            config: collectTtsConfigFromForm(),
        });
        if (r?.ok && r.audioBase64) {
            if (audioEl) {
                audioEl.src = `data:${r.mimeType || 'audio/mpeg'};base64,${r.audioBase64}`;
                audioEl.hidden = false;
                audioEl.play?.().catch(error => { if (error?.name !== 'AbortError')
                    globalThis.noteFallback?.('social-v2-tts:play:speechPreview'); });
            }
            const kb = Math.max(1, Math.round((r.bytes || 0) / 1024));
            const roleTag = r.hasRoleBinding ? ` · 角色声线:${r.roleName}` : '';
            if (msgEl) {
                msgEl.textContent = `✅ 试听就绪（引擎：${r.engineUsed}${roleTag} · ${kb} KB）`;
                msgEl.className = 'meta ok';
            }
        }
        else {
            if (msgEl) {
                msgEl.textContent = '❌ ' + (r?.error || '试听失败');
                msgEl.className = 'meta err';
            }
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
        this.textContent = orig;
    }
});
ttsField('v2TtsSaveBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const msgEl = ttsField('v2TtsMsg');
    try {
        const r = await api('/api/voice/tts/config', 'POST', {
            config: collectTtsConfigFromForm(),
            autoVoice: collectTtsAutoVoiceFromForm(),
        });
        if (r?.ok && r.config) {
            for (const kid of [
                'v2TtsDoubaoKey',
                'v2TtsGeminiKey',
                'v2TtsGcKey',
                'v2TtsBreezeApiKey',
                'v2TtsFishKey',
                'v2TtsDashscopeKey',
                'v2TtsOpenaiKey',
            ]) {
                const kel = ttsField(kid);
                if (kel)
                    kel.value = '';
            }
            fillTtsConfigForm(r.config, r);
            if (typeof renderV2FeatureHub === 'function')
                renderV2FeatureHub();
            if (msgEl) {
                msgEl.textContent = '✅ 语音合成设置已保存并热生效';
                msgEl.className = 'meta ok';
            }
            showConsoleToast('✅ 语音合成设置已保存');
        }
        else {
            if (msgEl) {
                msgEl.textContent = '❌ ' + (r?.error || '保存失败');
                msgEl.className = 'meta err';
            }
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
syncTtsEnginePanels();
void loadTtsConfig();
