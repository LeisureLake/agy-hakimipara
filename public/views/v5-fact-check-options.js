// ── 🔍 基米求真（群聊辟谣检测）配置与记录管理 ─────────────────────────────
function fillFactCheckConfigForm(cfg = {}) {
    if (typeof window !== 'undefined')
        window.__fcHydratingForm = true;
    try {
        const enabled = cfg.enabled === true;
        const setChk = (id, v) => {
            const el = document.getElementById(id);
            if (el)
                el.checked = Boolean(v);
        };
        const setVal = (id, v) => {
            const el = document.getElementById(id);
            if (el && v !== undefined)
                el.value = String(v);
        };
        setChk('v2FcEnabled', enabled);
        setChk('v2FcAutoSniff', cfg.autoSniff === true);
        setVal('v2FcKeywords', Array.isArray(cfg.triggerKeywords)
            ? cfg.triggerKeywords.join(', ')
            : '基米求真, 求真, 查真假, 帮查真假, 这是真的吗, 真的假的');
        setVal('v2FcCooldown', cfg.cooldownSeconds ?? 300);
        setVal('v2FcCacheHours', cfg.cacheHours ?? 24);
        setVal('v2FcAllowGroups', Array.isArray(cfg.allowGroups) ? cfg.allowGroups.join(', ') : '');
        const pill = document.getElementById('v2FcStatusPill');
        if (pill) {
            pill.textContent = enabled ? (cfg.autoSniff ? '🟢 已启用 · 自动嗅探' : '🟢 已启用 · 主动召唤') : '⏸ 未启用';
            pill.className = enabled ? 'pill g' : 'pill';
        }
    }
    finally {
        if (typeof window !== 'undefined')
            window.__fcHydratingForm = false;
    }
}
async function loadFactCheckConfig() {
    try {
        const r = await api('/api/fact-check/config');
        if (r?.ok && r.config)
            fillFactCheckConfigForm(r.config);
    }
    catch {
        globalThis.noteFallback?.('social-v2-addons:fallback:loadFactCheckConfig.api');
    }
}
async function refreshFactCheckRecords() {
    const box = document.getElementById('v2FcRecordsList');
    if (!box)
        return;
    try {
        const r = await api('/api/fact-check/records');
        const items = Array.isArray(r?.items) ? r.items : [];
        if (!items.length) {
            patchHtmlIfChanged(box, renderAppleEmptyState({ icon: 'shield', title: '暂无核查辟谣记录' }));
            return;
        }
        box.__appleHtmlSig = '';
        const labelMap = {
            rumor: '❌ 谣言',
            outdated: '🕒 旧闻翻炒',
            exaggerated: '⚠️ 夸大/断章',
            true: '✅ 属实',
            uncertain: '❓ 无定论',
        };
        box.replaceChildren();
        for (const item of items) {
            const row = document.createElement('div');
            row.className = 'wake-monitor-item';
            const top = document.createElement('div');
            top.className = 'wake-monitor-top';
            const title = document.createElement('strong');
            title.textContent = `${labelMap[item.verdict] || item.verdict} · ${item.sessionKey || '-'}`;
            const ts = document.createElement('span');
            ts.className = 'meta';
            ts.textContent = item.ts ? new Date(item.ts).toLocaleString('zh-CN', { hour12: false }) : '';
            top.append(title, ts);
            const body = document.createElement('div');
            body.className = 'meta';
            body.style.whiteSpace = 'pre-wrap';
            body.textContent = item.reply || item.preview || '';
            row.append(top, body);
            box.appendChild(row);
        }
    }
    catch {
        globalThis.noteFallback?.('social-v2-addons:fallback:refreshFactCheckRecords.api');
    }
}
function syncFcStatusPill() {
    const pill = document.getElementById('v2FcStatusPill');
    const on = Boolean(document.getElementById('v2FcEnabled')?.checked);
    const auto = Boolean(document.getElementById('v2FcAutoSniff')?.checked);
    if (pill) {
        pill.textContent = on ? (auto ? '🟢 已启用 · 自动嗅探' : '🟢 已启用 · 主动召唤') : '⏸ 未启用';
        pill.className = on ? 'pill g' : 'pill';
    }
}
document.getElementById('v2FcEnabled')?.addEventListener('change', syncFcStatusPill);
document.getElementById('v2FcAutoSniff')?.addEventListener('change', syncFcStatusPill);
let __fcAutoSaveTimer = null;
async function saveFactCheckConfigFromUi({ silentToast = false } = {}) {
    const saveBtn = document.getElementById('v2FcSaveBtn');
    if (saveBtn)
        saveBtn.disabled = true;
    const msgEl = document.getElementById('v2FcMsg');
    try {
        const payload = {
            enabled: Boolean(document.getElementById('v2FcEnabled')?.checked),
            autoSniff: Boolean(document.getElementById('v2FcAutoSniff')?.checked),
            triggerKeywords: document.getElementById('v2FcKeywords')?.value || '',
            cooldownSeconds: Number(document.getElementById('v2FcCooldown')?.value) || 300,
            cacheHours: Number(document.getElementById('v2FcCacheHours')?.value) || 24,
            allowGroups: document.getElementById('v2FcAllowGroups')?.value || '',
        };
        const r = await api('/api/fact-check/config', 'POST', { config: payload });
        if (r?.ok && r.config) {
            fillFactCheckConfigForm(r.config);
            if (typeof renderV2FeatureHub === 'function')
                renderV2FeatureHub();
            if (msgEl) {
                msgEl.textContent = '✅ 基米求真设置已自动保存并热生效';
                msgEl.className = 'meta ok';
            }
            if (typeof window !== 'undefined' && window.__lgAppleMotion?.showAutoSaveWhisper) {
                window.__lgAppleMotion.showAutoSaveWhisper('section-v2-factcheck');
            }
            if (!silentToast)
                showConsoleToast('✅ 基米求真设置已保存');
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
        if (saveBtn)
            saveBtn.disabled = false;
    }
}
document.getElementById('v2FcSaveBtn')?.addEventListener('click', function () {
    if (__fcAutoSaveTimer) {
        clearTimeout(__fcAutoSaveTimer);
        __fcAutoSaveTimer = null;
    }
    void saveFactCheckConfigFromUi({ silentToast: false });
});
for (const id of [
    'v2FcEnabled',
    'v2FcAutoSniff',
    'v2FcKeywords',
    'v2FcCooldown',
    'v2FcCacheHours',
    'v2FcAllowGroups',
]) {
    document.getElementById(id)?.addEventListener('change', (ev) => {
        if (ev)
            ev.__v2AutoSaveHandled = true;
        if (typeof window !== 'undefined' && (window.__fcHydratingForm || window.__v2HydratingForm))
            return;
        if (__fcAutoSaveTimer)
            clearTimeout(__fcAutoSaveTimer);
        __fcAutoSaveTimer = setTimeout(() => {
            __fcAutoSaveTimer = null;
            void saveFactCheckConfigFromUi({ silentToast: true });
        }, 280);
    });
}
document.getElementById('v2FcTestBtn')?.addEventListener('click', async function () {
    const text = document.getElementById('v2FcTestInput')?.value?.trim() || '';
    const msgEl = document.getElementById('v2FcMsg');
    try {
        const r = await api('/api/fact-check/test-detect', 'POST', { text, hasForward: false, hasMedia: false });
        if (r?.ok) {
            const sigs = Array.isArray(r.matchedSignals) && r.matchedSignals.length ? r.matchedSignals.join(' + ') : '无命中特征';
            const cacheNote = r.cached ? ' · 命中24h缓存!' : '';
            if (msgEl) {
                msgEl.textContent = `${r.triggered ? '✅ 会触发求真' : '⏸ 不会触发'} (${r.mode || r.reason || '-'}, 疑似分=${r.score ?? 0}, ${sigs}${cacheNote})`;
                msgEl.className = r.triggered ? 'meta ok' : 'meta';
            }
        }
        else if (msgEl) {
            msgEl.textContent = '❌ ' + (r?.error || '试测失败');
            msgEl.className = 'meta err';
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = '❌ ' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
});
document.getElementById('v2FcRefreshBtn')?.addEventListener('click', () => void refreshFactCheckRecords());
document.getElementById('v2FcClearBtn')?.addEventListener('click', async () => {
    await api('/api/fact-check/records/clear', 'POST', {});
    await refreshFactCheckRecords();
    showConsoleToast('🧹 已清空辟谣缓存记录');
});
void loadFactCheckConfig();
void refreshFactCheckRecords();
// ── 📖 成语解析（离线词典 + 汉典补充 + 白名单大模型润色）───────────────────
function renderIdiomDictMeta(meta) {
    if (!meta || typeof meta !== 'object')
        return;
    const badge = document.getElementById('v2IdiomDictBadge');
    const statusEl = document.getElementById('v2IdiomDictSourceStatus');
    const modeSel = document.getElementById('v2IdiomDictMode');
    const resetBtn = document.getElementById('v2IdiomDictResetBtn');
    const total = Number(meta.totalCount || meta.builtinCount || 0);
    if (badge && total > 0)
        badge.textContent = `词典 ${total.toLocaleString('en-US')} 条`;
    if (modeSel && (meta.customMode === 'merge' || meta.customMode === 'replace')) {
        modeSel.value = meta.customMode;
    }
    if (resetBtn)
        resetBtn.hidden = !meta.customEnabled;
    if (statusEl) {
        if (meta.customEnabled) {
            const modeText = meta.customMode === 'replace' ? '替换模式' : '合并模式';
            const fName = meta.customFileName || 'custom-idioms.json';
            statusEl.textContent = `当前使用：内置 + 自定义「${fName}」（${modeText}，自定义 ${Number(meta.customCount || 0).toLocaleString('en-US')} 条 / 生效 ${total.toLocaleString('en-US')} 条）`;
            statusEl.className = 'meta ok u-m-0';
        }
        else {
            statusEl.textContent = `当前使用：内置词典（${Number(meta.builtinCount || 30895).toLocaleString('en-US')} 条）`;
            statusEl.className = 'meta u-m-0';
        }
    }
}
function fillIdiomAnalyzerConfigForm(cfg = {}, dictCount = 0, dictMeta = null) {
    if (typeof window !== 'undefined')
        window.__idiomHydratingForm = true;
    try {
        const enabled = cfg.enabled !== false;
        const setChk = (id, v) => {
            const el = document.getElementById(id);
            if (el)
                el.checked = Boolean(v);
        };
        const setVal = (id, v) => {
            const el = document.getElementById(id);
            if (el && v !== undefined)
                el.value = String(v);
        };
        setChk('v2IdiomEnabled', enabled);
        setChk('v2IdiomOwnerLlm', cfg.ownerAlwaysLlm !== false);
        setChk('v2IdiomSlashLlm', cfg.ownerSlashUseLlm !== false);
        setChk('v2IdiomOnline', cfg.enableOnlineLookup !== false);
        setChk('v2IdiomDerivation', cfg.showDerivation !== false);
        setChk('v2IdiomPackForward', Boolean(cfg.packAsForward));
        setVal('v2IdiomKeywords', Array.isArray(cfg.triggerKeywords) ? cfg.triggerKeywords.join(', ') : '查成语, 成语解析, 这个成语是什么意思');
        setVal('v2IdiomWhitelist', Array.isArray(cfg.llmWhitelist) ? cfg.llmWhitelist.join(', ') : '');
        setVal('v2IdiomAllowGroups', Array.isArray(cfg.allowGroups) ? cfg.allowGroups.join(', ') : '');
        setVal('v2IdiomStyle', cfg.llmStyle || '');
        setVal('v2IdiomPrefix', cfg.replyPrefix || '');
        if (dictMeta) {
            renderIdiomDictMeta(dictMeta);
        }
        else {
            const badge = document.getElementById('v2IdiomDictBadge');
            if (badge && dictCount > 0)
                badge.textContent = `词典 ${Number(dictCount).toLocaleString('en-US')} 条`;
        }
        const pill = document.getElementById('v2IdiomStatusPill');
        if (pill) {
            const wlCount = Array.isArray(cfg.llmWhitelist) ? cfg.llmWhitelist.length : 0;
            pill.textContent = enabled ? `🟢 已启用 · 白名单 ${wlCount} 人` : '⏸ 未启用';
            pill.className = enabled ? 'pill g' : 'pill';
        }
    }
    finally {
        if (typeof window !== 'undefined')
            window.__idiomHydratingForm = false;
    }
}
async function loadIdiomAnalyzerConfig() {
    try {
        const r = await api('/api/idiom-analyzer/config');
        if (r?.ok && r.config)
            fillIdiomAnalyzerConfigForm(r.config, r.dictCount, r.dictMeta);
    }
    catch {
        globalThis.noteFallback?.('social-v2-addons:fallback:loadIdiomAnalyzerConfig.api');
    }
}
async function refreshIdiomAnalyzerRecords() {
    const box = document.getElementById('v2IdiomRecordsList');
    if (!box)
        return;
    try {
        const r = await api('/api/idiom-analyzer/records');
        const items = Array.isArray(r?.items) ? r.items : [];
        if (!items.length) {
            patchHtmlIfChanged(box, renderAppleEmptyState({ icon: 'book', title: '暂无成语解析记录' }));
            return;
        }
        box.__appleHtmlSig = '';
        box.replaceChildren();
        for (const item of items) {
            const row = document.createElement('div');
            row.className = 'wake-monitor-item';
            const top = document.createElement('div');
            top.className = 'wake-monitor-top';
            const title = document.createElement('strong');
            const modeLabel = item.mode === 'llm' ? '🤖 大模型润色' : '⚡ 0-Token 秒回';
            title.textContent = `${modeLabel} · ${item.word || '-'} (${item.sessionKey || '-'})`;
            const ts = document.createElement('span');
            ts.className = 'meta';
            ts.textContent = item.ts ? new Date(item.ts).toLocaleString('zh-CN', { hour12: false }) : '';
            top.append(title, ts);
            const body = document.createElement('div');
            body.className = 'meta';
            body.style.whiteSpace = 'pre-wrap';
            body.textContent = `${item.sender ? `${item.sender} · ` : ''}${item.source ? `[${item.source}] ` : ''}${item.preview || ''}`;
            row.append(top, body);
            box.appendChild(row);
        }
    }
    catch {
        globalThis.noteFallback?.('social-v2-addons:fallback:refreshIdiomAnalyzerRecords.api');
    }
}
function syncIdiomStatusPill() {
    const pill = document.getElementById('v2IdiomStatusPill');
    const on = Boolean(document.getElementById('v2IdiomEnabled')?.checked);
    const rawWl = document.getElementById('v2IdiomWhitelist')?.value || '';
    const wlCount = rawWl
        .split(/[\r\n,，;；、\s]+/)
        .map((s) => s.replace(/[^\d]/g, ''))
        .filter(Boolean).length;
    if (pill) {
        pill.textContent = on ? `🟢 已启用 · 白名单 ${wlCount} 人` : '⏸ 未启用';
        pill.className = on ? 'pill g' : 'pill';
    }
}
let __idiomAutoSaveTimer = null;
async function saveIdiomAnalyzerConfigFromUi({ silentToast = false } = {}) {
    const saveBtn = document.getElementById('v2IdiomSaveBtn');
    if (saveBtn)
        saveBtn.disabled = true;
    const msgEl = document.getElementById('v2IdiomMsg');
    try {
        const payload = {
            enabled: Boolean(document.getElementById('v2IdiomEnabled')?.checked),
            ownerAlwaysLlm: Boolean(document.getElementById('v2IdiomOwnerLlm')?.checked),
            ownerSlashUseLlm: Boolean(document.getElementById('v2IdiomSlashLlm')?.checked),
            enableOnlineLookup: Boolean(document.getElementById('v2IdiomOnline')?.checked),
            showDerivation: Boolean(document.getElementById('v2IdiomDerivation')?.checked),
            packAsForward: Boolean(document.getElementById('v2IdiomPackForward')?.checked),
            triggerKeywords: document.getElementById('v2IdiomKeywords')?.value || '',
            llmWhitelist: document.getElementById('v2IdiomWhitelist')?.value || '',
            allowGroups: document.getElementById('v2IdiomAllowGroups')?.value || '',
            llmStyle: document.getElementById('v2IdiomStyle')?.value || '',
            replyPrefix: document.getElementById('v2IdiomPrefix')?.value || '',
        };
        const r = await api('/api/idiom-analyzer/config', 'POST', { config: payload });
        if (r?.ok && r.config) {
            fillIdiomAnalyzerConfigForm(r.config, r.dictCount, r.dictMeta);
            if (msgEl) {
                msgEl.textContent = '✅ 成语解析设置已自动保存并热生效';
                msgEl.className = 'meta ok';
            }
            if (typeof window !== 'undefined' && window.__lgAppleMotion?.showAutoSaveWhisper) {
                window.__lgAppleMotion.showAutoSaveWhisper('section-v2-idiom');
            }
            if (!silentToast)
                showConsoleToast('✅ 成语解析设置已保存');
        }
        else if (msgEl) {
            msgEl.textContent = '❌ ' + (r?.error || '保存失败');
            msgEl.className = 'meta err';
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = '❌ ' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
    finally {
        if (saveBtn)
            saveBtn.disabled = false;
    }
}
document.getElementById('v2IdiomSaveBtn')?.addEventListener('click', function () {
    if (__idiomAutoSaveTimer) {
        clearTimeout(__idiomAutoSaveTimer);
        __idiomAutoSaveTimer = null;
    }
    void saveIdiomAnalyzerConfigFromUi({ silentToast: false });
});
for (const id of [
    'v2IdiomEnabled',
    'v2IdiomOwnerLlm',
    'v2IdiomSlashLlm',
    'v2IdiomOnline',
    'v2IdiomDerivation',
    'v2IdiomPackForward',
    'v2IdiomKeywords',
    'v2IdiomWhitelist',
    'v2IdiomAllowGroups',
    'v2IdiomStyle',
    'v2IdiomPrefix',
]) {
    document.getElementById(id)?.addEventListener('change', (ev) => {
        if (ev)
            ev.__v2AutoSaveHandled = true;
        syncIdiomStatusPill();
        if (typeof window !== 'undefined' && (window.__idiomHydratingForm || window.__v2HydratingForm))
            return;
        if (__idiomAutoSaveTimer)
            clearTimeout(__idiomAutoSaveTimer);
        __idiomAutoSaveTimer = setTimeout(() => {
            __idiomAutoSaveTimer = null;
            void saveIdiomAnalyzerConfigFromUi({ silentToast: true });
        }, 280);
    });
}
document.getElementById('v2IdiomTestBtn')?.addEventListener('click', async function () {
    const text = document.getElementById('v2IdiomTestInput')?.value?.trim() || '';
    const msgEl = document.getElementById('v2IdiomMsg');
    const prevEl = document.getElementById('v2IdiomTestPreview');
    try {
        const r = await api('/api/idiom-analyzer/test', 'POST', { text, isOwner: true });
        if (r?.ok) {
            if (msgEl) {
                msgEl.textContent = r.triggered
                    ? `✅ 命中「${r.word || '-'}」(${r.mode || '-'}, 来源=${r.source || '-'}, 走大模型=${r.useLlm ? '是' : '否'})`
                    : `⏸ 未触发 (${r.reason || 'no_match'})`;
                msgEl.className = r.triggered ? 'meta ok' : 'meta';
            }
            if (prevEl) {
                if (r.preview) {
                    prevEl.textContent = r.preview;
                    prevEl.hidden = false;
                }
                else {
                    prevEl.hidden = true;
                }
            }
        }
        else if (msgEl) {
            msgEl.textContent = '❌ ' + (r?.error || '试测失败');
            msgEl.className = 'meta err';
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = '❌ ' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
});
document.getElementById('v2IdiomDictUploadBtn')?.addEventListener('click', () => {
    const input = document.getElementById('v2IdiomDictFileInput');
    if (input) {
        input.value = '';
        input.click();
    }
});
function idiomFields(item) {
    return [
        String(item.pinyin ?? item.py ?? '').trim(),
        String(item.explanation ?? item.def ?? item.meaning ?? item.desc ?? '').trim(),
        String(item.derivation ?? item.origin ?? item.source ?? '').trim(),
        String(item.example ?? item.sample ?? item.sentence ?? '').trim(),
    ];
}
async function compactIdiomRows(rows) {
    const compactMap = Object.create(null);
    for (let i = 0; i < rows.length; i++) {
        if (i && i % 4096 === 0)
            await new Promise((resolve) => setTimeout(resolve, 0));
        const item = rows[i];
        if (!item || typeof item !== 'object')
            continue;
        const w = String(item.word ?? item.idiom ?? item.term ?? item.name ?? '').trim();
        if (!w)
            continue;
        compactMap[w] = idiomFields(item);
    }
    return compactMap;
}
document.getElementById('v2IdiomDictFileInput')?.addEventListener('change', async function () {
    const file = this.files?.[0];
    if (!file)
        return;
    const msgEl = document.getElementById('v2IdiomMsg');
    const uploadBtn = document.getElementById('v2IdiomDictUploadBtn');
    const maxBytes = 24 * 1024 * 1024;
    if (file.size > maxBytes) {
        if (msgEl) {
            msgEl.textContent = '❌ 文件超过 24MB 上限，请精简后再上传';
            msgEl.className = 'meta err';
        }
        return;
    }
    if (uploadBtn)
        uploadBtn.disabled = true;
    if (msgEl) {
        msgEl.textContent = `正在解析并导入「${file.name}」…`;
        msgEl.className = 'meta';
    }
    try {
        const rawText = await file.text();
        let parsed;
        try {
            parsed = JSON.parse(rawText.replace(/^\uFEFF/, ''));
        }
        catch (e) {
            if (msgEl) {
                msgEl.textContent = `❌ JSON 格式无效：${e?.message || e}`;
                msgEl.className = 'meta err';
            }
            return;
        }
        const compactData = Array.isArray(parsed) ? await compactIdiomRows(parsed) : parsed;
        const mode = document.getElementById('v2IdiomDictMode')?.value === 'replace'
            ? 'replace'
            : 'merge';
        const r = await api('/api/idiom-analyzer/dict/upload', 'POST', {
            fileName: file.name,
            mode,
            data: compactData,
        });
        if (r?.ok) {
            renderIdiomDictMeta(r.dictMeta);
            const skipText = r.skipped ? `（跳过 ${r.skipped} 条无效项）` : '';
            const tip = `✅ 已导入 ${Number(r.count || 0).toLocaleString('en-US')} 条成语${skipText}`;
            if (msgEl) {
                msgEl.textContent = tip;
                msgEl.className = 'meta ok';
            }
            showConsoleToast(tip);
        }
        else if (msgEl) {
            msgEl.textContent = '❌ ' + (r?.error || '导入失败');
            msgEl.className = 'meta err';
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = '❌ ' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
    finally {
        if (uploadBtn)
            uploadBtn.disabled = false;
        this.value = '';
    }
});
document.getElementById('v2IdiomDictResetBtn')?.addEventListener('click', async function () {
    const msgEl = document.getElementById('v2IdiomMsg');
    this.disabled = true;
    try {
        const r = await api('/api/idiom-analyzer/dict/reset', 'POST', {});
        if (r?.ok) {
            renderIdiomDictMeta(r.dictMeta);
            if (msgEl) {
                msgEl.textContent = '✅ 已恢复仅用内置词典';
                msgEl.className = 'meta ok';
            }
            showConsoleToast('🧹 已恢复仅用内置成语词典');
        }
        else if (msgEl) {
            msgEl.textContent = '❌ ' + (r?.error || '重置失败');
            msgEl.className = 'meta err';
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
document.getElementById('v2IdiomRefreshBtn')?.addEventListener('click', () => {
    void loadIdiomAnalyzerConfig();
    void refreshIdiomAnalyzerRecords();
});
document.getElementById('v2IdiomClearBtn')?.addEventListener('click', async () => {
    await api('/api/idiom-analyzer/records/clear', 'POST', {});
    await refreshIdiomAnalyzerRecords();
    showConsoleToast('🧹 已清空成语解析记录');
});
void loadIdiomAnalyzerConfig();
void refreshIdiomAnalyzerRecords();
