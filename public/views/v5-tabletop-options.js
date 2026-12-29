// ── 短局桌游（海龟汤 & 谁是卧底）状态机与本地题库管理 ─────────────────────────
function fillTabletopConfigForm(cfg = {}) {
    if (typeof window !== 'undefined')
        window.__tabletopHydratingForm = true;
    try {
        const enabled = cfg.enabled === true;
        const setChk = (id, v) => {
            const el = document.getElementById(id);
            if (el)
                el.checked = Boolean(v);
        };
        setChk('v2TabletopEnabled', enabled);
        setChk('v2TabletopAiHost', cfg.aiHost !== false);
        setChk('v2TabletopAllowPrefixless', cfg.allowPrefixlessTrigger === true);
        const games = cfg.enabledGames && typeof cfg.enabledGames === 'object' ? cfg.enabledGames : {};
        setChk('v2TabletopGameSoup', games.turtle_soup !== false);
        setChk('v2TabletopGameUndercover', games.undercover !== false);
        setChk('v2TabletopGameBomb', games.number_bomb !== false);
        const idleEl = document.getElementById('v2TabletopIdleMin');
        if (idleEl)
            idleEl.value = String(cfg.idleTimeoutMinutes ?? 15);
        const groupsEl = document.getElementById('v2TabletopAllowGroups');
        if (groupsEl)
            groupsEl.value = Array.isArray(cfg.allowGroups) ? cfg.allowGroups.join(', ') : '';
        const pill = document.getElementById('v2TabletopStatusPill');
        if (pill) {
            pill.textContent = enabled ? '已启用' : '未启用';
            pill.className = enabled ? 'pill g' : 'pill';
        }
    }
    finally {
        if (typeof window !== 'undefined')
            window.__tabletopHydratingForm = false;
    }
}
async function loadTabletopConfig() {
    try {
        const r = await api('/api/tabletop/config');
        if (r?.ok && r.config)
            fillTabletopConfigForm(r.config);
    }
    catch {
        globalThis.noteFallback?.('social-v2-addons:fallback:loadTabletopConfig.api');
    }
}
function renderTabletopStatus(data = {}) {
    const tables = Array.isArray(data.activeTables) ? data.activeTables : [];
    const packs = Array.isArray(data.packs) ? data.packs : [];
    const bank = data.bank || data.totals || {};
    const soupTotal = bank.soupCount ?? bank.turtleSoups ?? 0;
    const pairTotal = bank.pairCount ?? bank.undercoverPairs ?? 0;
    const packMsg = document.getElementById('v2TabletopPackMsg');
    if (packMsg && (soupTotal || pairTotal)) {
        packMsg.textContent = `当前题库共 ${soupTotal} 碗海龟汤 · ${pairTotal} 组谁是卧底词对`;
    }
    const tablesBox = document.getElementById('v2TabletopActiveTablesList');
    if (tablesBox) {
        if (!tables.length) {
            tablesBox.innerHTML =
                '<span class="meta">当前暂无进行中的桌游桌局（群内发送 <code>.海龟汤</code>、<code>.谁是卧底</code> 或 <code>.数字炸弹</code> 即可开桌）。</span>';
        }
        else {
            const tableRows = [];
            const renderedAt = Date.now();
            for (const t of tables) {
                const gType = t.gameType || t.game || '';
                const row = document.createElement('div');
                row.className = 'wake-monitor-item';
                const top = document.createElement('div');
                top.className = 'wake-monitor-top';
                const title = document.createElement('strong');
                const gameLabel = t.gameLabel || (gType === 'turtle_soup' ? '海龟汤' : gType === 'number_bomb' ? '数字炸弹' : '谁是卧底');
                const remainMin = Math.max(1, Math.ceil(Math.max(0, (Number(t.expiresAt) || 0) - renderedAt) / 60000));
                title.textContent = `[${gameLabel}] ${t.sessionKey} · 入座 ${t.playerCount || 0} 人 · 距自动散桌约 ${remainMin} 分钟`;
                const disbandBtn = document.createElement('button');
                disbandBtn.type = 'button';
                disbandBtn.className = 'small is-subtle-danger';
                disbandBtn.textContent = '强制散桌';
                disbandBtn.addEventListener('click', async () => {
                    const r = await api('/api/tabletop/tables/disband', 'POST', { sessionKey: t.sessionKey });
                    if (r?.ok)
                        void refreshTabletopStatus();
                });
                top.append(title, disbandBtn);
                const desc = document.createElement('div');
                desc.className = 'meta';
                const names = Array.isArray(t.players) ? t.players.map((p) => `${p.seatNo}号 ${p.name}`).join('、') : '';
                const detail = gType === 'turtle_soup'
                    ? `题目：《${t.title || t.puzzleTitle || '-'}》 · 已提问 ${t.questionCount || 0} 次 · 线索 ${t.hintsUsed || 0}/3`
                    : gType === 'number_bomb'
                        ? `当前区间：${t.range || '-'} · 第 ${t.round || 1} 轮`
                        : `阶段：${t.phase === 'lobby' ? '等待入座' : t.phase === 'describe' ? `第 ${t.round} 轮发言` : `第 ${t.round} 轮投票`}`;
                desc.textContent = `${detail}${names ? ` · 座位：${names}` : ''}`;
                row.append(top, desc);
                tableRows.push(row);
            }
            tablesBox.replaceChildren(...tableRows);
        }
    }
    const packsBox = document.getElementById('v2TabletopPacksList');
    if (packsBox) {
        if (!packs.length) {
            packsBox.innerHTML = '<span class="meta">暂无已装载题包。</span>';
        }
        else {
            const packRows = [];
            for (const p of packs) {
                const row = document.createElement('div');
                row.className = 'wake-monitor-item';
                const top = document.createElement('div');
                top.className = 'wake-monitor-top';
                const title = document.createElement('strong');
                title.textContent = `${p.title || p.name || p.fileName} (${p.fileName}${p.builtin ? ' · 内置题库' : ''})`;
                top.appendChild(title);
                if (!p.builtin) {
                    const delBtn = document.createElement('button');
                    delBtn.type = 'button';
                    delBtn.className = 'small is-subtle-danger';
                    delBtn.textContent = '移除题包';
                    delBtn.addEventListener('click', async () => {
                        const r = await api('/api/tabletop/packs/delete', 'POST', { id: p.id });
                        if (r?.ok)
                            renderTabletopStatus(r);
                    });
                    top.appendChild(delBtn);
                }
                const desc = document.createElement('div');
                desc.className = 'meta';
                desc.textContent = `海龟汤 ${p.soupCount || 0} 题 · 谁是卧底词对 ${p.pairCount ?? p.undercoverCount ?? 0} 组`;
                row.append(top, desc);
                packRows.push(row);
            }
            packsBox.replaceChildren(...packRows);
        }
    }
}
async function refreshTabletopStatus() {
    try {
        const r = await api('/api/tabletop/status');
        if (r?.ok)
            renderTabletopStatus(r);
    }
    catch {
        globalThis.noteFallback?.('social-v2-addons:fallback:refreshTabletopStatus.api');
    }
}
document.getElementById('v2TabletopEnabled')?.addEventListener('change', function () {
    const pill = document.getElementById('v2TabletopStatusPill');
    if (pill) {
        pill.textContent = this.checked ? '已启用' : '未启用';
        pill.className = this.checked ? 'pill g' : 'pill';
    }
});
let __tabletopAutoSaveTimer = null;
async function saveTabletopConfigFromUi({ silentToast = false } = {}) {
    const saveBtn = document.getElementById('v2TabletopSaveBtn');
    if (saveBtn)
        saveBtn.disabled = true;
    const msgEl = document.getElementById('v2TabletopMsg');
    try {
        const payload = {
            enabled: Boolean(document.getElementById('v2TabletopEnabled')?.checked),
            aiHost: Boolean(document.getElementById('v2TabletopAiHost')?.checked),
            allowPrefixlessTrigger: Boolean(document.getElementById('v2TabletopAllowPrefixless')?.checked),
            enabledGames: {
                turtle_soup: document.getElementById('v2TabletopGameSoup')?.checked !== false,
                undercover: document.getElementById('v2TabletopGameUndercover')?.checked !== false,
                number_bomb: document.getElementById('v2TabletopGameBomb')?.checked !== false,
            },
            idleTimeoutMinutes: Number(document.getElementById('v2TabletopIdleMin')?.value) || 15,
            allowGroups: document.getElementById('v2TabletopAllowGroups')?.value || '',
        };
        const r = await api('/api/tabletop/config', 'POST', { config: payload });
        if (r?.ok && r.config) {
            fillTabletopConfigForm(r.config);
            if (typeof renderV2FeatureHub === 'function')
                renderV2FeatureHub();
            if (msgEl) {
                msgEl.textContent = '已自动保存并热生效';
                msgEl.className = 'meta ok';
            }
            if (typeof window !== 'undefined' && window.__lgAppleMotion?.showAutoSaveWhisper) {
                window.__lgAppleMotion.showAutoSaveWhisper('section-v2-tabletop');
            }
            if (!silentToast)
                showConsoleToast('短局桌游设置已保存');
        }
        else if (msgEl) {
            msgEl.textContent = r?.error || '保存失败';
            msgEl.className = 'meta err';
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
document.getElementById('v2TabletopSaveBtn')?.addEventListener('click', function () {
    if (__tabletopAutoSaveTimer) {
        clearTimeout(__tabletopAutoSaveTimer);
        __tabletopAutoSaveTimer = null;
    }
    void saveTabletopConfigFromUi({ silentToast: false });
});
for (const id of [
    'v2TabletopEnabled',
    'v2TabletopAiHost',
    'v2TabletopAllowPrefixless',
    'v2TabletopGameSoup',
    'v2TabletopGameUndercover',
    'v2TabletopGameBomb',
    'v2TabletopIdleMin',
    'v2TabletopAllowGroups',
]) {
    document.getElementById(id)?.addEventListener('change', (ev) => {
        if (ev)
            ev.__v2AutoSaveHandled = true;
        if (typeof window !== 'undefined' && (window.__tabletopHydratingForm || window.__v2HydratingForm))
            return;
        if (__tabletopAutoSaveTimer)
            clearTimeout(__tabletopAutoSaveTimer);
        __tabletopAutoSaveTimer = setTimeout(() => {
            __tabletopAutoSaveTimer = null;
            void saveTabletopConfigFromUi({ silentToast: true });
        }, 280);
    });
}
document.getElementById('v2TabletopPackPickBtn')?.addEventListener('click', () => {
    document.getElementById('v2TabletopPackFileInput')?.click();
});
document.getElementById('v2TabletopPackFileInput')?.addEventListener('change', async (ev) => {
    const file = ev.target?.files?.[0];
    if (!file)
        return;
    const msgEl = document.getElementById('v2TabletopPackMsg');
    try {
        const content = await file.text();
        const r = await api('/api/tabletop/packs/upload', 'POST', { fileName: file.name, content });
        if (!r?.ok)
            throw new Error(r?.error || '导入题包失败');
        renderTabletopStatus(r);
        if (msgEl) {
            msgEl.textContent = `已导入题包 ${r.pack?.name || file.name}（海龟汤 ${r.pack?.soupCount || 0} · 卧底词 ${r.pack?.undercoverCount || 0}）`;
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
document.getElementById('v2TabletopPackPasteSaveBtn')?.addEventListener('click', async () => {
    const fileName = document.getElementById('v2TabletopPackNameInput')?.value?.trim() ||
        'custom-tabletop.json';
    const content = document.getElementById('v2TabletopPackContentInput')?.value || '';
    const msgEl = document.getElementById('v2TabletopPackMsg');
    try {
        const r = await api('/api/tabletop/packs/upload', 'POST', { fileName, content });
        if (!r?.ok)
            throw new Error(r?.error || '保存题包失败');
        renderTabletopStatus(r);
        const contentEl = document.getElementById('v2TabletopPackContentInput');
        if (contentEl)
            contentEl.value = '';
        if (msgEl) {
            msgEl.textContent = `已保存题包 ${r.pack?.fileName}`;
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
document.getElementById('v2TabletopRefreshBtn')?.addEventListener('click', () => {
    void loadTabletopConfig();
    void refreshTabletopStatus();
});
void loadTabletopConfig();
void refreshTabletopStatus();
