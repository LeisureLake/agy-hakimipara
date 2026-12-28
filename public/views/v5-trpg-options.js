// ── TRPG 跑团骰娘 & 海豹核心（规则词典 / 牌堆 / 跨群角色卡 / 跑团日志）管理 ────
function fillTrpgConfigForm(cfg = {}) {
    if (typeof window !== 'undefined')
        window.__trpgHydratingForm = true;
    try {
        const enabled = cfg.enabled === true;
        const setChk = (id, v) => {
            const el = document.getElementById(id);
            if (el)
                el.checked = Boolean(v);
        };
        setChk('v2TrpgEnabled', enabled);
        setChk('v2TrpgRoast', cfg.personaRoastOnCrit !== false);
        setChk('v2TrpgAiTools', cfg.allowAiTools !== false);
        const ruleEl = document.getElementById('v2TrpgRuleSet');
        if (ruleEl)
            ruleEl.value = cfg.ruleSet || 'coc7';
        const copyEl = document.getElementById('v2TrpgCopyPreset');
        if (copyEl)
            copyEl.value = cfg.copyPreset || 'standard';
        const groupsEl = document.getElementById('v2TrpgAllowGroups');
        if (groupsEl)
            groupsEl.value = Array.isArray(cfg.allowGroups) ? cfg.allowGroups.join(', ') : '';
        const pill = document.getElementById('v2TrpgStatusPill');
        if (pill) {
            pill.textContent = enabled ? '已启用' : '未启用';
            pill.className = enabled ? 'pill g' : 'pill';
        }
    }
    finally {
        if (typeof window !== 'undefined')
            window.__trpgHydratingForm = false;
    }
}
async function loadTrpgConfig() {
    try {
        const r = await api('/api/trpg/config');
        if (r?.ok && r.config)
            fillTrpgConfigForm(r.config);
    }
    catch {
        globalThis.noteFallback?.('social-v2-addons:fallback:loadTrpgConfig.api');
    }
}
async function refreshTrpgSheets() {
    const box = document.getElementById('v2TrpgSheetsList');
    if (!box)
        return;
    try {
        const r = await api('/api/trpg/sheets');
        const items = Array.isArray(r?.items) ? r.items : [];
        const pcCards = Array.isArray(r?.pcCards) ? r.pcCards : [];
        if (!items.length && !pcCards.length) {
            box.innerHTML =
                '<span class="meta">暂无已录入的人物卡（群友发送 <code>.st 侦查70 hp12 san60</code>、<code>.pc new 角色名</code> 或用上方网页导卡器粘贴即可录入）。</span>';
            return;
        }
        box.replaceChildren();
        for (const c of pcCards) {
            const row = document.createElement('div');
            row.className = 'wake-monitor-item';
            const top = document.createElement('div');
            top.className = 'wake-monitor-top';
            const title = document.createElement('strong');
            const bindNote = Array.isArray(c.boundSessions) && c.boundSessions.length ? ` · 已绑 ${c.boundSessions.length} 群` : '';
            title.textContent = `[跨群卡] ${c.name} (QQ ${c.userId}${bindNote})`;
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'small is-subtle-danger';
            delBtn.textContent = '删除跨群卡';
            delBtn.addEventListener('click', async () => {
                await api('/api/trpg/pcs/delete', 'POST', { userId: c.userId, name: c.name });
                void refreshTrpgSheets();
            });
            top.append(title, delBtn);
            const attrs = document.createElement('div');
            attrs.className = 'meta';
            attrs.textContent = formatSheetAttrSummary(c);
            row.append(top, attrs);
            box.appendChild(row);
        }
        for (const s of items) {
            const row = document.createElement('div');
            row.className = 'wake-monitor-item';
            const top = document.createElement('div');
            top.className = 'wake-monitor-top';
            const title = document.createElement('strong');
            const boundLabel = s.boundPcName ? ` [绑定跨群卡:${s.boundPcName}]` : '';
            title.textContent = `${s.name || s.userId}${boundLabel} (${s.sessionKey})`;
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'small is-subtle-danger';
            delBtn.textContent = s.boundPcName ? '解绑本群' : '删除';
            delBtn.addEventListener('click', async () => {
                await api('/api/trpg/sheets/delete', 'POST', { sessionKey: s.sessionKey, userId: s.userId });
                void refreshTrpgSheets();
            });
            top.append(title, delBtn);
            const attrs = document.createElement('div');
            attrs.className = 'meta';
            attrs.textContent = formatSheetAttrSummary(s);
            row.append(top, attrs);
            box.appendChild(row);
        }
    }
    catch {
        globalThis.noteFallback?.('social-v2-addons:fallback:refreshTrpgSheets.api');
    }
}
function renderTrpgDocsState(data = {}) {
    const packs = Array.isArray(data.packs) ? data.packs : [];
    const totalEntries = Number(data.totalEntries) || packs.reduce((acc, p) => acc + (p.entryCount || 0), 0);
    const msgEl = document.getElementById('v2TrpgDocMsg');
    if (msgEl && totalEntries > 0) {
        msgEl.textContent = `当前已装载 ${packs.length} 个词库 · 共 ${totalEntries} 条规则词条`;
    }
    const box = document.getElementById('v2TrpgDocsList');
    if (!box)
        return;
    if (!packs.length) {
        box.innerHTML = '<span class="meta">暂无已装载规则词典。</span>';
        return;
    }
    box.replaceChildren();
    for (const p of packs) {
        const row = document.createElement('div');
        row.className = 'wake-monitor-item';
        const top = document.createElement('div');
        top.className = 'wake-monitor-top';
        const title = document.createElement('strong');
        title.textContent = `${p.title || p.fileName} (${p.fileName}${p.builtin ? ' · 内置词库' : ''})`;
        top.appendChild(title);
        if (!p.builtin) {
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'small is-subtle-danger';
            delBtn.textContent = '移除词包';
            delBtn.addEventListener('click', async () => {
                const r = await api('/api/trpg/docs/delete', 'POST', { id: p.id });
                if (r?.ok)
                    renderTrpgDocsState(r);
            });
            top.appendChild(delBtn);
        }
        const desc = document.createElement('div');
        desc.className = 'meta';
        desc.textContent = `规则分组：${(p.group || 'custom').toUpperCase()} · 词条数：${p.entryCount || 0} 条`;
        row.append(top, desc);
        box.appendChild(row);
    }
}
async function refreshTrpgDocs() {
    try {
        const r = await api('/api/trpg/docs');
        if (r?.ok)
            renderTrpgDocsState(r);
    }
    catch {
        globalThis.noteFallback?.('social-v2-addons:fallback:refreshTrpgDocs.api');
    }
}
async function runTrpgDocSearchFromUi() {
    const q = document.getElementById('v2TrpgDocSearchInput')?.value?.trim() || '';
    const out = document.getElementById('v2TrpgDocSearchResult');
    if (!out)
        return;
    if (!q) {
        out.hidden = true;
        return;
    }
    out.hidden = false;
    out.textContent = '检索中…';
    try {
        const r = await api(`/api/trpg/docs/search?q=${encodeURIComponent(q)}&limit=5`);
        if (!r?.ok)
            throw new Error(r?.error || '检索失败');
        const hits = Array.isArray(r.hits) ? r.hits : [];
        if (!hits.length) {
            out.textContent = `未找到与「${q}」匹配的词条（共 ${r.totalDocs || 0} 条词库）。`;
            return;
        }
        out.textContent = hits
            .map((h, i) => `#${i + 1} [${(h.group || '').toUpperCase()}] ${h.title}${h.aliases?.length ? ` (${h.aliases.slice(0, 3).join('/')})` : ''}\n${h.content}`)
            .join('\n\n');
    }
    catch (err) {
        out.textContent = '检索失败：' + (err?.message ?? err);
    }
}
function renderTrpgDecksState(data = {}) {
    const decks = Array.isArray(data.decks) ? data.decks : [];
    const publicKeys = Array.isArray(data.publicKeys) ? data.publicKeys : [];
    const sel = document.getElementById('v2TrpgDeckKeySelect');
    if (sel && publicKeys.length) {
        const prev = sel.value;
        sel.replaceChildren();
        for (const k of publicKeys) {
            const opt = document.createElement('option');
            opt.value = k;
            opt.textContent = k;
            sel.appendChild(opt);
        }
        if (prev && publicKeys.includes(prev))
            sel.value = prev;
    }
    const box = document.getElementById('v2TrpgDecksList');
    if (!box)
        return;
    if (!decks.length) {
        box.innerHTML = '<span class="meta">暂无已装载牌堆。</span>';
        return;
    }
    box.replaceChildren();
    for (const d of decks) {
        const row = document.createElement('div');
        row.className = 'wake-monitor-item';
        const top = document.createElement('div');
        top.className = 'wake-monitor-top';
        const title = document.createElement('strong');
        title.textContent = `${d.title || d.fileName} (${d.fileName}${d.builtin ? ' · 内置底座' : ''})`;
        top.appendChild(title);
        if (!d.builtin) {
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'small is-subtle-danger';
            delBtn.textContent = '移除牌堆';
            delBtn.addEventListener('click', async () => {
                const r = await api('/api/trpg/decks/delete', 'POST', { id: d.id });
                if (r?.ok)
                    renderTrpgDecksState(r);
            });
            top.appendChild(delBtn);
        }
        const desc = document.createElement('div');
        desc.className = 'meta';
        const keysPreview = (d.publicKeys || []).slice(0, 12).join('、');
        const more = (d.publicKeys?.length || 0) > 12 ? ` 等 ${d.publicKeys.length} 组` : '';
        desc.textContent = `公开可抽牌组：${keysPreview || '无'}${more}${d.hiddenKeyCount ? `（含 ${d.hiddenKeyCount} 个内部引用子牌组）` : ''}`;
        row.append(top, desc);
        box.appendChild(row);
    }
}
async function refreshTrpgDecks() {
    try {
        const r = await api('/api/trpg/decks');
        if (r?.ok)
            renderTrpgDecksState(r);
    }
    catch {
        globalThis.noteFallback?.('social-v2-addons:fallback:refreshTrpgDecks.api');
    }
}
async function previewTrpgLogInline(logId, logName = '') {
    const box = document.getElementById('v2TrpgLogPreviewBox');
    if (!box)
        return;
    const includeOoc = document.getElementById('v2TrpgLogIncludeOoc')?.checked
        ? '1'
        : '0';
    box.hidden = false;
    box.textContent = '正在渲染染色剧本预览…';
    try {
        const r = await api(`/api/trpg/logs/export?id=${encodeURIComponent(logId)}&format=json&includeOoc=${includeOoc}`);
        if (!r?.ok || typeof r.content !== 'string')
            throw new Error(r?.error || '读取日志失败');
        const parsed = JSON.parse(r.content);
        const items = Array.isArray(parsed?.items) ? parsed.items : [];
        box.replaceChildren();
        const head = document.createElement('div');
        head.style.display = 'flex';
        head.style.justifyContent = 'space-between';
        head.style.alignItems = 'center';
        head.style.marginBottom = '6px';
        const hTitle = document.createElement('strong');
        hTitle.textContent = `染色剧本预览：${logName || logId}（共 ${items.length} 行）`;
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'small';
        closeBtn.textContent = '收起预览';
        closeBtn.addEventListener('click', () => {
            box.hidden = true;
        });
        head.append(hTitle, closeBtn);
        box.appendChild(head);
        if (!items.length) {
            const empty = document.createElement('div');
            empty.className = 'meta';
            empty.textContent = '该日志暂无可展示的剧本行。';
            box.appendChild(empty);
            return;
        }
        for (const ln of items) {
            const p = document.createElement('div');
            p.style.padding = '2px 0';
            if (ln.isDice) {
                p.style.opacity = '0.92';
                p.style.fontFamily = 'var(--font-mono, monospace)';
            }
            const sp = document.createElement('strong');
            sp.style.color = pickTrpgSpeakerColor(ln.nickname || ln.IMUserId);
            sp.textContent = `<${ln.nickname || ln.IMUserId || '未知'}> `;
            const msg = document.createElement('span');
            msg.textContent = String(ln.message || '');
            p.append(sp, msg);
            box.appendChild(p);
        }
    }
    catch (err) {
        box.textContent = '预览失败：' + (err?.message ?? err);
    }
}
async function downloadTrpgLogFile(logId, format) {
    const includeOoc = document.getElementById('v2TrpgLogIncludeOoc')?.checked
        ? '1'
        : '0';
    const r = await api(`/api/trpg/logs/export?id=${encodeURIComponent(logId)}&format=${encodeURIComponent(format)}&includeOoc=${includeOoc}`);
    if (!r?.ok || typeof r.content !== 'string') {
        showConsoleToast('导出失败：' + (r?.error || '未知错误'));
        return;
    }
    const blob = new Blob([r.content], { type: r.mimeType || 'text/plain;charset=utf-8' });
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = r.fileName || `${logId}.${format}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 1500);
}
async function refreshTrpgLogs() {
    const box = document.getElementById('v2TrpgLogsList');
    if (!box)
        return;
    try {
        const r = await api('/api/trpg/logs');
        const items = Array.isArray(r?.items) ? r.items : [];
        if (!items.length) {
            box.innerHTML =
                '<span class="meta">暂无跑团日志记录（群内发送 <code>.log new</code> 即可开启录制）。</span>';
            return;
        }
        box.replaceChildren();
        for (const item of items) {
            const row = document.createElement('div');
            row.className = 'wake-monitor-item';
            const top = document.createElement('div');
            top.className = 'wake-monitor-top';
            const title = document.createElement('strong');
            const stLabel = item.status === 'recording' ? '录制中' : item.status === 'paused' ? '已暂停' : '已完结';
            title.textContent = `[${stLabel}] ${item.name} (${item.sessionKey})`;
            const btnBar = document.createElement('div');
            btnBar.style.display = 'inline-flex';
            btnBar.style.gap = '6px';
            btnBar.style.flexWrap = 'wrap';
            const prevBtn = document.createElement('button');
            prevBtn.type = 'button';
            prevBtn.className = 'small primary';
            prevBtn.textContent = '在线染色预览';
            prevBtn.addEventListener('click', () => void previewTrpgLogInline(item.id, item.name));
            btnBar.appendChild(prevBtn);
            for (const [fmt, label] of [
                ['txt', '导出 TXT'],
                ['json', '海豹染色 JSON'],
                ['html', '染色 HTML'],
            ]) {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'small';
                b.textContent = label;
                b.addEventListener('click', () => void downloadTrpgLogFile(item.id, fmt));
                btnBar.appendChild(b);
            }
            if (item.status !== 'recording') {
                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'small is-subtle-danger';
                delBtn.textContent = '删除';
                delBtn.addEventListener('click', async () => {
                    const delRes = await api('/api/trpg/logs/delete', 'POST', { id: item.id, sessionKey: item.sessionKey });
                    if (!delRes?.ok) {
                        showConsoleToast('删除失败：' + (delRes?.error || '未知错误'));
                        return;
                    }
                    void refreshTrpgLogs();
                });
                btnBar.appendChild(delBtn);
            }
            top.append(title, btnBar);
            const info = document.createElement('div');
            info.className = 'meta';
            const actors = Array.isArray(item.participants) && item.participants.length ? item.participants.join('、') : '暂无';
            info.textContent = `共 ${item.lineCount || 0} 行（掷骰 ${item.diceCount || 0} 次 · 场外括号 ${item.oocCount || 0} 行）· 参与者：${actors}`;
            row.append(top, info);
            box.appendChild(row);
        }
    }
    catch {
        globalThis.noteFallback?.('social-v2-addons:fallback:refreshTrpgLogs.api');
    }
}
document.getElementById('v2TrpgEnabled')?.addEventListener('change', function () {
    const pill = document.getElementById('v2TrpgStatusPill');
    if (pill) {
        pill.textContent = this.checked ? '已启用' : '未启用';
        pill.className = this.checked ? 'pill g' : 'pill';
    }
});
let __trpgAutoSaveTimer = null;
async function saveTrpgConfigFromUi({ silentToast = false } = {}) {
    const saveBtn = document.getElementById('v2TrpgSaveBtn');
    if (saveBtn)
        saveBtn.disabled = true;
    const msgEl = document.getElementById('v2TrpgMsg');
    try {
        const payload = {
            enabled: Boolean(document.getElementById('v2TrpgEnabled')?.checked),
            personaRoastOnCrit: Boolean(document.getElementById('v2TrpgRoast')?.checked),
            allowAiTools: Boolean(document.getElementById('v2TrpgAiTools')?.checked),
            ruleSet: document.getElementById('v2TrpgRuleSet')?.value || 'coc7',
            copyPreset: document.getElementById('v2TrpgCopyPreset')?.value || 'standard',
            allowGroups: document.getElementById('v2TrpgAllowGroups')?.value || '',
        };
        const r = await api('/api/trpg/config', 'POST', { config: payload });
        if (r?.ok && r.config) {
            fillTrpgConfigForm(r.config);
            if (typeof renderV2FeatureHub === 'function')
                renderV2FeatureHub();
            if (msgEl) {
                msgEl.textContent = '已自动保存并热生效';
                msgEl.className = 'meta ok';
            }
            if (typeof window !== 'undefined' && window.__lgAppleMotion?.showAutoSaveWhisper) {
                window.__lgAppleMotion.showAutoSaveWhisper('section-v2-trpg');
            }
            if (!silentToast)
                showConsoleToast('跑团骰娘设置已保存');
        }
        else {
            if (msgEl) {
                msgEl.textContent = r?.error || '保存失败';
                msgEl.className = 'meta err';
            }
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = String(err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
    finally {
        if (saveBtn)
            saveBtn.disabled = false;
    }
}
document.getElementById('v2TrpgSaveBtn')?.addEventListener('click', function () {
    if (__trpgAutoSaveTimer) {
        clearTimeout(__trpgAutoSaveTimer);
        __trpgAutoSaveTimer = null;
    }
    void saveTrpgConfigFromUi({ silentToast: false });
});
for (const id of [
    'v2TrpgEnabled',
    'v2TrpgRoast',
    'v2TrpgAiTools',
    'v2TrpgRuleSet',
    'v2TrpgCopyPreset',
    'v2TrpgAllowGroups',
]) {
    document.getElementById(id)?.addEventListener('change', (ev) => {
        if (ev)
            ev.__v2AutoSaveHandled = true;
        if (typeof window !== 'undefined' && (window.__trpgHydratingForm || window.__v2HydratingForm))
            return;
        if (__trpgAutoSaveTimer)
            clearTimeout(__trpgAutoSaveTimer);
        __trpgAutoSaveTimer = setTimeout(() => {
            __trpgAutoSaveTimer = null;
            void saveTrpgConfigFromUi({ silentToast: true });
        }, 280);
    });
}
document.getElementById('v2TrpgTestBtn')?.addEventListener('click', async function () {
    const expr = document.getElementById('v2TrpgTestInput')?.value?.trim() || '1d100';
    const msgEl = document.getElementById('v2TrpgMsg');
    try {
        const r = await api('/api/trpg/test-roll', 'POST', { expr });
        if (r?.ok) {
            const detail = r.repeat === 1
                ? `${r.results?.[0]?.detail || ''} = ${r.total}`
                : (r.results || []).map((x, i) => `#${i + 1}: ${x.total}`).join(' | ');
            if (msgEl) {
                msgEl.textContent = `${expr} -> ${detail}`;
                msgEl.className = 'meta ok';
            }
        }
        else {
            if (msgEl) {
                msgEl.textContent = r?.error || '试掷失败';
                msgEl.className = 'meta err';
            }
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = String(err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
});
document.getElementById('v2TrpgDocPickBtn')?.addEventListener('click', () => {
    document.getElementById('v2TrpgDocFileInput')?.click();
});
document.getElementById('v2TrpgDocFileInput')?.addEventListener('change', async (ev) => {
    const file = ev.target?.files?.[0];
    if (!file)
        return;
    const msgEl = document.getElementById('v2TrpgDocMsg');
    try {
        const content = await file.text();
        const r = await api('/api/trpg/docs/upload', 'POST', { fileName: file.name, content });
        if (!r?.ok)
            throw new Error(r?.error || '导入规则词包失败');
        renderTrpgDocsState(r);
        if (msgEl) {
            msgEl.textContent = `已导入规则词包 ${r.pack?.title || file.name}（${r.pack?.entryCount || 0} 条）`;
            msgEl.className = 'meta ok';
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = String(err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
    finally {
        ev.target.value = '';
    }
});
document.getElementById('v2TrpgDocPasteSaveBtn')?.addEventListener('click', async () => {
    const fileName = document.getElementById('v2TrpgDocNameInput')?.value?.trim() ||
        'custom-docs.json';
    const content = document.getElementById('v2TrpgDocContentInput')?.value || '';
    const msgEl = document.getElementById('v2TrpgDocMsg');
    try {
        const r = await api('/api/trpg/docs/upload', 'POST', { fileName, content });
        if (!r?.ok)
            throw new Error(r?.error || '保存词典失败');
        renderTrpgDocsState(r);
        const contentEl = document.getElementById('v2TrpgDocContentInput');
        if (contentEl)
            contentEl.value = '';
        if (msgEl) {
            msgEl.textContent = `已保存规则词包 ${r.pack?.fileName}（${r.pack?.entryCount || 0} 条）`;
            msgEl.className = 'meta ok';
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = String(err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
});
document.getElementById('v2TrpgDocSearchBtn')?.addEventListener('click', () => void runTrpgDocSearchFromUi());
document.getElementById('v2TrpgDocSearchInput')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
        ev.preventDefault();
        void runTrpgDocSearchFromUi();
    }
});
document.getElementById('v2TrpgRefreshDocsBtn')?.addEventListener('click', () => void refreshTrpgDocs());
document.getElementById('v2TrpgImportBtn')?.addEventListener('click', async () => {
    const sessionKey = document.getElementById('v2TrpgImportSessionInput')?.value?.trim() || '';
    const userId = document.getElementById('v2TrpgImportUserInput')?.value?.trim() || '';
    const playerName = document.getElementById('v2TrpgImportNameInput')?.value?.trim() || '';
    const asPcCard = Boolean(document.getElementById('v2TrpgImportAsPc')?.checked);
    const content = document.getElementById('v2TrpgImportContentInput')?.value?.trim() || '';
    const msgEl = document.getElementById('v2TrpgImportMsg');
    try {
        const r = await api('/api/trpg/sheets/import', 'POST', { sessionKey, userId, playerName, asPcCard, content });
        if (!r?.ok)
            throw new Error(r?.error || '导入人物卡失败');
        const contentEl = document.getElementById('v2TrpgImportContentInput');
        if (contentEl)
            contentEl.value = '';
        if (msgEl) {
            msgEl.textContent = `已导入 ${r.sheet?.name || userId}（属性 ${r.importedAttrCount || 0} 项 · 宏 ${r.importedMacroCount || 0} 项）`;
            msgEl.className = 'meta ok';
        }
        void refreshTrpgSheets();
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = String(err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
});
document.getElementById('v2TrpgDeckPickBtn')?.addEventListener('click', () => {
    document.getElementById('v2TrpgDeckFileInput')?.click();
});
document.getElementById('v2TrpgDeckFileInput')?.addEventListener('change', async (ev) => {
    const file = ev.target?.files?.[0];
    if (!file)
        return;
    const msgEl = document.getElementById('v2TrpgDeckMsg');
    try {
        const content = await file.text();
        const r = await api('/api/trpg/decks/upload', 'POST', { fileName: file.name, content });
        if (!r?.ok)
            throw new Error(r?.error || '导入牌堆失败');
        renderTrpgDecksState(r);
        if (msgEl) {
            msgEl.textContent = `已导入牌堆 ${r.deck?.title || file.name}（公开牌组 ${r.deck?.publicKeys?.length || 0} 个）`;
            msgEl.className = 'meta ok';
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = String(err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
    finally {
        ev.target.value = '';
    }
});
document.getElementById('v2TrpgDeckPasteSaveBtn')?.addEventListener('click', async () => {
    const fileName = document.getElementById('v2TrpgDeckNameInput')?.value?.trim() ||
        'custom-deck.json';
    const content = document.getElementById('v2TrpgDeckContentInput')?.value || '';
    const msgEl = document.getElementById('v2TrpgDeckMsg');
    try {
        const r = await api('/api/trpg/decks/upload', 'POST', { fileName, content });
        if (!r?.ok)
            throw new Error(r?.error || '保存牌堆失败');
        renderTrpgDecksState(r);
        const contentEl = document.getElementById('v2TrpgDeckContentInput');
        if (contentEl)
            contentEl.value = '';
        if (msgEl) {
            msgEl.textContent = `已保存牌堆 ${r.deck?.fileName}`;
            msgEl.className = 'meta ok';
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = String(err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
});
document.getElementById('v2TrpgDeckDrawBtn')?.addEventListener('click', async () => {
    const key = document.getElementById('v2TrpgDeckKeySelect')?.value || '今日运势';
    const msgEl = document.getElementById('v2TrpgDeckMsg');
    try {
        const r = await api('/api/trpg/decks/test-draw', 'POST', { key, count: 1, playerName: '测试调查员' });
        if (!r?.ok)
            throw new Error(r?.error || '试抽失败');
        if (msgEl) {
            msgEl.textContent = `[${r.deckKey || r.key}] ${r.results?.[0] || ''}`;
            msgEl.className = 'meta ok';
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = String(err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
});
document.getElementById('v2TrpgRefreshDecksBtn')?.addEventListener('click', () => void refreshTrpgDecks());
document.getElementById('v2TrpgRefreshLogsBtn')?.addEventListener('click', () => void refreshTrpgLogs());
document.getElementById('v2TrpgRefreshSheetsBtn')?.addEventListener('click', () => {
    void refreshTrpgSheets();
    void refreshTrpgDocs();
    void refreshTrpgDecks();
    void refreshTrpgLogs();
});
void loadTrpgConfig();
void refreshTrpgSheets();
void refreshTrpgDocs();
void refreshTrpgDecks();
void refreshTrpgLogs();
