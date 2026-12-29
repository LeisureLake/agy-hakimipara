function initOpsPanels(services) {
    const CAT_LABEL = {
        wake: '唤醒',
        image: '生图',
        voice: '语音',
        task: '任务',
    };
    const OUTCOME_LABEL = {
        blocked: '已拦截',
        degraded: '已降级',
        passed: '已触发',
        error: '失败',
    };
    const fmtTime = (ts) => {
        const d = new Date(Number(ts) || Date.now());
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        const ss = String(d.getSeconds()).padStart(2, '0');
        return `${hh}:${mm}:${ss}`;
    };
    function jumpToHint(hint) {
        if (!hint || !hint.view)
            return;
        if (typeof setConsolePage === 'function') {
            setConsolePage(hint.view);
        }
        if (hint.targetId) {
            setTimeout(() => {
                const el = opsNode(hint.targetId);
                if (el) {
                    el.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
                    el.classList?.add('ops-highlight-pulse');
                    setTimeout(() => el.classList?.remove('ops-highlight-pulse'), 1800);
                }
            }, 120);
        }
    }
    const panels = { ...services, CAT_LABEL, OUTCOME_LABEL, fmtTime, jumpToHint };
    bindFeedbackQr(services);
    const refreshLiveOpsBar = bindLiveOps(panels);
    const loadSessionWorkspaceIntoDrawer = bindOpsDrawer(panels);
    const loadConfigSnapshots = bindSnapshotTools(services);
    // 启动轻量化轮询（仅在停留在「实时围观」页时刷新活跃回合与配额）
    function startOpsLoop() {
        setInterval(() => {
            const liveSec = opsNode('section-live');
            if (liveSec && !liveSec.hidden && liveSec.offsetParent !== null) {
                const panel = opsNode('liveDecisionPanel');
                void refreshLiveOpsBar({ includeDecisions: Boolean(panel && !panel.hidden) });
            }
        }, 4000);
    }
    startOpsLoop();
    setTimeout(() => {
        void refreshLiveOpsBar({ includeDecisions: true });
        void loadConfigSnapshots();
    }, 800);
    window.__hakimiOpsHub = {
        refreshLiveOpsBar,
        loadConfigSnapshots,
        loadSessionWorkspaceIntoDrawer,
    };
}
function bindFeedbackQr({ safeApi }) {
    // ── 1. 二维码按需懒加载（配合 MCP 单文件瘦身） ──────────────────────
    const lazyAssetLoaded = new Set();
    async function hydrateLazyFeedbackQr() {
        const imgs = document.querySelectorAll('img[data-cat-lazy-asset]');
        for (const img of Array.from(imgs)) {
            const name = img.getAttribute('data-cat-lazy-asset');
            if (!name || lazyAssetLoaded.has(name))
                continue;
            lazyAssetLoaded.add(name);
            try {
                const r = await safeApi(`/api/console/asset?name=${encodeURIComponent(name)}`);
                if (r?.ok && r.dataUri) {
                    document.querySelectorAll(`img[data-cat-lazy-asset="${name}"]`).forEach((node) => {
                        node.src = r.dataUri;
                        node.removeAttribute('data-cat-lazy-asset');
                    });
                }
                else {
                    lazyAssetLoaded.delete(name);
                }
            }
            catch {
                lazyAssetLoaded.delete(name);
            }
        }
    }
    document.addEventListener('click', (ev) => {
        if (ev.target?.closest?.('#openFeedbackBtn')) {
            void hydrateLazyFeedbackQr();
        }
    });
}
function bindLiveOps(panels) {
    const { safeApi, notify, jumpToHint } = panels;
    // ── 2. 活跃回合 + 配额栏 + 决策追踪面板（实时围观） ─────────────────
    let activeDecisionCat = '';
    const { renderActiveTurnsAndQuotas, renderDecisionPanel } = createOpsPanels(panels);
    async function refreshLiveOpsBar({ includeDecisions = true } = {}) {
        try {
            const tasks = [safeApi('/api/ops/active-turns-and-quotas')];
            if (includeDecisions) {
                const qs = activeDecisionCat ? `?category=${encodeURIComponent(activeDecisionCat)}&limit=30` : '?limit=30';
                tasks.push(safeApi(`/api/ops/decisions${qs}`));
            }
            const [opsRes, decRes] = await Promise.allSettled(tasks);
            if (opsRes.status === 'fulfilled' && opsRes.value?.ok) {
                renderActiveTurnsAndQuotas(opsRes.value);
            }
            if (includeDecisions && decRes?.status === 'fulfilled' && decRes.value?.ok) {
                renderDecisionPanel(decRes.value);
            }
        }
        catch {
            globalThis.noteFallback?.('ops-hub:fallback:refreshLiveOpsBar.safeApi');
        }
    }
    opsNode('liveDecisionToggleBtn')?.addEventListener('click', () => {
        const panel = opsNode('liveDecisionPanel');
        if (!panel)
            return;
        panel.hidden = !panel.hidden;
        if (!panel.hidden)
            void refreshLiveOpsBar({ includeDecisions: true });
    });
    opsNode('liveDecisionRefreshBtn')?.addEventListener('click', () => {
        void refreshLiveOpsBar({ includeDecisions: true });
    });
    opsNode('liveDecisionClearBtn')?.addEventListener('click', async () => {
        const r = await safeApi('/api/ops/decisions/clear', 'POST', {});
        if (r?.ok) {
            notify('已清空决策追踪记录');
            void refreshLiveOpsBar({ includeDecisions: true });
        }
    });
    opsNode('liveQuotaResetBtn')?.addEventListener('click', async () => {
        const r = await safeApi('/api/ops/quotas/reset', 'POST', { scope: 'all' });
        if (r?.ok) {
            notify(`✅ 已清零内存发送限流冷却（重置 ${Number(r.clearedImage) || 0} 个会话）`);
            void refreshLiveOpsBar({ includeDecisions: false });
        }
        else {
            notify('❌ 清零失败：' + (r?.error || '未知错误'));
        }
    });
    opsNode('liveDecisionFilters')?.addEventListener('click', (ev) => {
        const btn = ev.target.closest('button[data-ops-cat]');
        if (!btn)
            return;
        activeDecisionCat = btn.dataset.opsCat || '';
        document.querySelectorAll('#liveDecisionFilters button[data-ops-cat]').forEach((b) => {
            b.classList.toggle('is-active', b === btn);
        });
        void refreshLiveOpsBar({ includeDecisions: true });
    });
    opsNode('liveDecisionList')?.addEventListener('click', (ev) => {
        const btn = ev.target.closest('button[data-ops-hint-idx]');
        if (!btn)
            return;
        const listEl = opsNode('liveDecisionList');
        const entry = listEl?._lastEntries?.[Number(btn.dataset.opsHintIdx)];
        if (entry?.actionHint)
            jumpToHint(entry.actionHint);
    });
    opsNode('liveActiveTurnsWrap')?.addEventListener('click', async (ev) => {
        const btn = ev.target.closest('button[data-ops-abort-key]');
        if (!btn)
            return;
        const key = btn.dataset.opsAbortKey;
        if (!key)
            return;
        btn.disabled = true;
        try {
            const r = await safeApi('/api/live/abort', 'POST', { key });
            notify(r?.ok ? `已中止 ${key} 当前回合` : `中止失败：${r?.error || '未知错误'}`);
            void refreshLiveOpsBar({ includeDecisions: false });
        }
        catch (err) {
            notify('中止失败：' + (err?.message ?? err));
        }
        finally {
            btn.disabled = false;
        }
    });
    return refreshLiveOpsBar;
}
function bindOpsDrawer(panels) {
    const { safeApi, notify, jumpToHint } = panels;
    // ── 3. 单群 / 单好友一页式工作台抽屉增强 ────────────────────────────
    let lastDrawerKey = '';
    const { loadSessionWorkspaceIntoDrawer } = createWorkspaceDrawer(panels);
    opsNode('sdModelSelect')?.addEventListener('change', async function () {
        const key = lastDrawerKey || (typeof activeSessionDrawerKey !== 'undefined' ? activeSessionDrawerKey : '');
        if (!key)
            return;
        const model = this.value;
        try {
            const r = await safeApi('/api/engine/session-model', 'POST', model ? { key, model } : { key, inherit: true });
            const msgEl = opsNode('sdRoleMsg');
            if (r?.ok) {
                if (msgEl)
                    msgEl.textContent = model ? `✅ 专属模型已设为 ${model}` : '✅ 已恢复跟随全局模型';
                notify(model ? `已保存 ${key} 专属模型` : `已恢复 ${key} 全局模型`);
            }
            else if (msgEl) {
                msgEl.textContent = `❌ 保存失败：${r?.error || '未知错误'}`;
            }
        }
        catch (err) {
            notify('❌ 模型覆写失败：' + (err?.message ?? err));
        }
    });
    opsNode('sdJumpStyleBtn')?.addEventListener('click', () => {
        if (typeof closeSessionDetailDrawer === 'function')
            closeSessionDetailDrawer();
        jumpToHint({ view: 'persona', targetId: 'section-group-styles' });
    });
    opsNode('sdJumpMemoryBtn')?.addEventListener('click', () => {
        if (typeof closeSessionDetailDrawer === 'function')
            closeSessionDetailDrawer();
        jumpToHint({ view: 'memory' });
    });
    // 监听会话抽屉开启：从 #sdSub 文本或全局变量捕获当前会话 key 并聚合拉取单群上下文
    const drawerEl = opsNode('sessionDetailDrawer');
    if (drawerEl && typeof MutationObserver !== 'undefined') {
        const obs = new MutationObserver(() => {
            if (drawerEl.hidden || !drawerEl.classList.contains('is-open'))
                return;
            const subText = String(opsNode('sdSub')?.textContent || '').trim();
            const key = subText.split('·')[0].trim();
            if (key && key !== '—') {
                lastDrawerKey = key;
                void loadSessionWorkspaceIntoDrawer(key);
            }
        });
        obs.observe(drawerEl, { attributes: true, attributeFilter: ['class', 'hidden'] });
    }
    // 允许在「实时围观」活跃会话芯片上右键/双击直接打开单群一页式抽屉
    opsNode('liveSessionChips')?.addEventListener('dblclick', (ev) => {
        const btn = ev.target.closest('button.live-session-chip');
        if (!btn || typeof openSessionDetailDrawer !== 'function')
            return;
        const title = String(btn.getAttribute('title') || '');
        const m = title.match(/(?:qq|wechat|telegram|discord):(?:group|private):[a-z0-9_@.-]+/i);
        if (m?.[0])
            void openSessionDetailDrawer(m[0]);
    });
    return loadSessionWorkspaceIntoDrawer;
}
function showDamagedConfigBackup(node, result) {
    if (node && result.damagedConfigBackup)
        node.textContent += '。损坏配置的原始字节已保存在状态目录的 config-snapshots/' + result.damagedConfigBackup +
            '。此文件可能含私密数据，请妥善保管。';
}
function bindLocalArchive(safeApi) {
    const receipt = opsNode('opsMigReceipt');
    const status = opsNode('opsArchiveStatus');
    if (!status || !receipt)
        return;
    for (const mode of ['create', 'restore']) {
        const button = opsNode(`opsArchive-${mode}`);
        if (!button)
            continue;
        button.addEventListener('click', async () => {
            const restore = mode === 'restore';
            const prompt = restore ? '确认校验并恢复到独立新目录？不会切换当前运行目录。' :
                '确认在数据目录旁创建包含私人记忆的明文备份？请先确认目录权限仅限本人。';
            if (!window.confirm(prompt))
                return;
            button.disabled = true;
            status.textContent = '正在本机处理，请勿重复操作…';
            try {
                const result = await safeApi('/api/ops/local-archive', 'POST', {
                    mode, confirm: true, receipt: restore ? receipt.value.trim() : '',
                });
                if (!result?.ok || !result.archiveResult) {
                    status.textContent = result?.error || '本机操作失败';
                    return;
                }
                if (!restore)
                    receipt.value = result.archiveResult;
                status.textContent = restore ?
                    '已恢复至同级目录 ' + result.archiveResult + '。核对后停桥，补回密钥，再将 QQ_CAT_DATA_DIR 指向新目录。主人互通保持关闭。' :
                    '备份已校验。请单独保存完整凭据，冒号前为备份目录名。';
            }
            catch {
                status.textContent = '未收到结果，请先检查本机备份目录。';
            }
            finally {
                button.disabled = false;
            }
        });
    }
}
function bindSnapshotTools({ escHtml, safeApi, notify }) {
    bindLocalArchive(safeApi);
    const { loadConfigSnapshots } = createSnapshotList({ escHtml, safeApi });
    opsNode('opsSnapshotRefreshBtn')?.addEventListener('click', () => {
        void loadConfigSnapshots();
    });
    opsNode('opsSnapshotList')?.addEventListener('click', async (ev) => {
        const btn = ev.target.closest('button[data-ops-restore-id]');
        if (!btn)
            return;
        const id = btn.dataset.opsRestoreId;
        if (!id)
            return;
        if (!window.confirm('确认回滚 config.json 到该历史快照？（系统会先自动备份当前配置）'))
            return;
        btn.disabled = true;
        const msgEl = opsNode('opsMigrationMsg');
        try {
            const r = await safeApi('/api/ops/config-snapshots/restore', 'POST', { id });
            if (r?.ok) {
                if (msgEl)
                    msgEl.textContent = `✅ 已回滚至快照 ${id}，建议刷新相关页面查看最新配置`;
                showDamagedConfigBackup(msgEl, r);
                notify('✅ 配置已回滚到历史快照');
                void loadConfigSnapshots();
            }
            else if (msgEl) {
                msgEl.textContent = `❌ 回滚失败：${r?.error || '未知错误'}`;
            }
        }
        finally {
            btn.disabled = false;
        }
    });
    opsNode('opsMigrationExportBtn')?.addEventListener('click', async () => {
        const includeSecrets = opsNode('opsMigIncludeSecrets')?.checked === true;
        const includeRoles = opsNode('opsMigIncludeRoles')?.checked !== false;
        const includeSlang = opsNode('opsMigIncludeSlang')?.checked !== false;
        const msgEl = opsNode('opsMigrationMsg');
        try {
            const r = await safeApi('/api/ops/migration/export', 'POST', { includeSecrets, includeRoles, includeSlang });
            if (!r?.ok || !r.bundle)
                throw new Error(r?.error || '导出失败');
            const jsonStr = JSON.stringify(r.bundle, null, 2);
            const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            const stamp = new Date().toISOString().slice(0, 10);
            a.href = url;
            a.download = `agy-hakimipara-migration-${stamp}${includeSecrets ? '-with-secrets' : '-safe'}.json`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            const strippedCnt = Array.isArray(r.bundle.strippedFields) ? r.bundle.strippedFields.length : 0;
            if (msgEl)
                msgEl.textContent = `✅ 已导出迁移包（已自动剥离 ${strippedCnt} 项${includeSecrets ? '本机路径' : '敏感密钥/本机路径'}）`;
            const warnings = r.bundle.legacyRoleWarnings;
            if (msgEl && warnings?.length)
                msgEl.textContent += '。4.9.10 导入或再次导出时可能遗漏以下角色卡，请单独备份：' + warnings.join('、');
            if (msgEl)
                msgEl.textContent += '。换机包不含会话。降级前请离线备份 roles 和 state，以保留私聊压缩记录。';
            notify(warnings?.length ? '已导出，请查看旧版兼容提示' : '✅ 迁移包已导出');
        }
        catch (err) {
            if (msgEl)
                msgEl.textContent = `❌ 导出失败：${err?.message ?? err}`;
        }
    });
    opsNode('opsMigrationImportFile')?.addEventListener('change', async function () {
        const file = this.files?.[0];
        if (!file)
            return;
        const msgEl = opsNode('opsMigrationMsg');
        try {
            const text = await file.text();
            const bundle = JSON.parse(text);
            const applyRoles = opsNode('opsMigIncludeRoles')?.checked !== false;
            const applySlang = opsNode('opsMigIncludeSlang')?.checked !== false;
            if (!applyRoles)
                delete bundle.roles;
            if (!applySlang)
                delete bundle.slang;
            if (new Blob([JSON.stringify(bundle)]).size > 32 * 1024 * 1024)
                throw new Error('网页迁移包超过 32 MiB，请取消勾选角色卡或黑话词库后重试，并单独备份未导入的数据，或用离线迁移工具导入');
            const payload = { bundle, applyConfig: true, applyRoles, applySlang, mergeSecretsFromCurrent: true };
            let r = await safeApi('/api/ops/migration/import', 'POST', payload);
            if (r.damagedConfig && window.confirm('当前配置已损坏，无法合并本机密钥与路径。确认保留原始字节后使用迁移包覆盖配置？取消后可先恢复历史快照。')) {
                r = await safeApi('/api/ops/migration/import', 'POST', { ...payload, recoverDamagedConfig: true });
            }
            if (!r?.ok)
                throw new Error(r?.error || '导入失败');
            if (msgEl)
                msgEl.textContent = `✅ 导入完成（保留本机配置 ${r.retainedFields ?? 0} 项 · ${r.backupId ? '原配置已备份' : '未生成原配置快照'} · 角色卡 ${r.appliedRoles || 0} 份 · 黑话${r.appliedSlang ? '已更新' : '未变'}）`;
            showDamagedConfigBackup(msgEl, r);
            notify('✅ 迁移包导入成功');
            void loadConfigSnapshots();
        }
        catch (err) {
            if (msgEl)
                msgEl.textContent = `❌ 导入失败：${err?.message ?? err}`;
        }
        finally {
            this.value = '';
        }
    });
    return loadConfigSnapshots;
}
function createOpsPanels({ escHtml, CAT_LABEL, OUTCOME_LABEL, fmtTime, }) {
    function renderActiveTurnsAndQuotas(data) {
        const turnsWrap = opsNode('liveActiveTurnsWrap');
        const quotaEl = opsNode('liveQuotaBadge');
        if (turnsWrap) {
            const turns = Array.isArray(data?.activeTurns) ? data.activeTurns : [];
            if (!turns.length) {
                turnsWrap.innerHTML = '<span class="meta">当前无运行中长任务</span>';
            }
            else {
                turnsWrap.innerHTML = turns
                    .map((t) => {
                    const tag = t.taskType === 'fact_check' ? '求真' : t.taskType === 'remote_task' ? '派活' : '回复';
                    return `<span class="ops-turn-pill"><span class="ops-turn-dot"></span><strong>${escHtml(tag)}</strong> ${escHtml(t.label || t.key)} <small>${Number(t.elapsedSec) || 0}s</small>${t.canAbort ? ` <button type="button" class="ops-turn-abort" data-ops-abort-key="${escHtml(t.key)}" title="中止该回合">×</button>` : ''}</span>`;
                })
                    .join('');
            }
        }
        if (quotaEl && data?.quotas) {
            const img = data.quotas.image || {};
            const imgCap = Number(img.limitHourPerSession) || 0;
            const imgText = imgCap > 0 ? `生图 ${Number(img.usedHour) || 0}/${imgCap}/时` : `生图 ${Number(img.usedHour) || 0}/不限`;
            const vc = data.quotas.voice || {};
            const vcCap = Number(vc.limitHour) || 0;
            const vcText = vcCap > 0 ? `语音上限 ${vcCap}/时` : '语音不限';
            quotaEl.textContent = `${imgText} · ${vcText}`;
        }
    }
    function renderDecisionPanel(data) {
        const countEl = opsNode('liveDecisionCount');
        const listEl = opsNode('liveDecisionList');
        const summary = data?.summary || {};
        const entries = Array.isArray(data?.entries) ? data.entries : [];
        if (countEl) {
            const alertCnt = (Number(summary.blocked) || 0) + (Number(summary.degraded) || 0) + (Number(summary.error) || 0);
            countEl.textContent = alertCnt > 0 ? String(alertCnt) : '0';
        }
        if (!listEl)
            return;
        if (!entries.length) {
            listEl.innerHTML =
                '<div class="meta ops-empty-hint">暂无拦截或降级记录；当群消息被静音/沉默判官拦截、生图触发限流或语音超时降级时，会自动记录在这里。</div>';
            return;
        }
        listEl.innerHTML = entries
            .map((e, idx) => {
            const cat = CAT_LABEL[e.category] || e.category;
            const out = OUTCOME_LABEL[e.outcome] || e.outcome;
            const outCls = `is-${e.outcome || 'blocked'}`;
            const hintBtn = e.actionHint?.label
                ? `<button type="button" class="small ops-jump-btn" data-ops-hint-idx="${idx}">${escHtml(e.actionHint.label)} →</button>`
                : '';
            return `<div class="ops-decision-row ${outCls}">
        <div class="ops-decision-main">
          <span class="ops-decision-time">${fmtTime(e.ts)}</span>
          <span class="ops-pill ${outCls}">${escHtml(cat)} · ${escHtml(out)}</span>
          ${e.key ? `<span class="ops-decision-key">${escHtml(e.key)}</span>` : ''}
          <span class="ops-decision-reason">${escHtml(e.reason || e.stage || '未知原因')}</span>
        </div>
        <div class="ops-decision-side">${hintBtn}</div>
      </div>`;
        })
            .join('');
        listEl._lastEntries = entries;
    }
    return { renderActiveTurnsAndQuotas, renderDecisionPanel };
}
function createWorkspaceDrawer({ escHtml, safeApi, CAT_LABEL, OUTCOME_LABEL, fmtTime, }) {
    async function loadSessionWorkspaceIntoDrawer(key) {
        if (!key)
            return;
        const styleEl = opsNode('sdGroupStyleSummary');
        const memEl = opsNode('sdMemoryFacts');
        const decEl = opsNode('sdDecisionList');
        const modelSel = opsNode('sdModelSelect');
        const flagEl = opsNode('sdFeatureFlagsSummary');
        try {
            const r = await safeApi(`/api/ops/session-workspace?key=${encodeURIComponent(key)}`);
            if (!r?.ok)
                return;
            if (modelSel) {
                const choices = [];
                const defOpt = document.createElement('option');
                defOpt.value = '';
                defOpt.textContent = `跟随全局默认${r.globalModel ? ` (${r.globalModel})` : ''}`;
                choices.push(defOpt);
                const catalogSel = opsNode('modelSelect');
                const seen = new Set();
                if (catalogSel?.options) {
                    for (const opt of Array.from(catalogSel.options)) {
                        if (!opt.value || seen.has(opt.value))
                            continue;
                        seen.add(opt.value);
                        const o = document.createElement('option');
                        o.value = opt.value;
                        o.textContent = opt.textContent || opt.value;
                        choices.push(o);
                    }
                }
                const curModel = r.modelOverride?.model || '';
                if (curModel && !seen.has(curModel)) {
                    const o = document.createElement('option');
                    o.value = curModel;
                    o.textContent = curModel;
                    choices.push(o);
                }
                modelSel.replaceChildren(...choices);
                modelSel.value = curModel;
            }
            if (styleEl) {
                const gs = r.groupStyleSummary || { count: 0, sampleRules: [] };
                styleEl.textContent =
                    gs.count > 0 ? `已启用 ${gs.count} 条画风规则：${gs.sampleRules.join('；')}` : '暂无分群专属画风规则';
            }
            if (memEl) {
                const ms = r.memorySummary || { factsCount: 0, recentFacts: [] };
                if (!ms.recentFacts?.length) {
                    memEl.innerHTML = '<span class="meta">暂无该会话长期记忆条目</span>';
                }
                else {
                    memEl.innerHTML = ms.recentFacts.map((f) => `<div class="ops-mini-fact">• ${escHtml(f)}</div>`).join('');
                }
            }
            if (flagEl && r.featureFlags) {
                const f = r.featureFlags;
                flagEl.textContent = `语音:${f.ttsEnabled ? '开' : '关'} · 生图:${f.imageToolEnabled ? '开' : '关'} · 复读:${f.repeatChainEnabled ? (f.repeatChainAllowInAtOnly ? '仅@群亦开' : '开') : '关'} · 桌游:${f.tabletopEnabled ? '开' : '关'}`;
            }
            if (decEl) {
                const list = Array.isArray(r.recentDecisions) ? r.recentDecisions : [];
                if (!list.length) {
                    decEl.innerHTML = '<span class="meta">近期无拦截或降级记录</span>';
                }
                else {
                    decEl.innerHTML = list
                        .map((e) => `<div class="ops-mini-dec is-${escHtml(e.outcome)}"><span>${fmtTime(e.ts)}</span> <strong>[${escHtml(CAT_LABEL[e.category] || e.category)}·${escHtml(OUTCOME_LABEL[e.outcome] || e.outcome)}]</strong> ${escHtml(e.reason || e.stage)}</div>`)
                        .join('');
                }
            }
        }
        catch {
            globalThis.noteFallback?.('ops-hub:fallback:loadSessionWorkspaceIntoDrawer.safeApi');
        }
    }
    return { loadSessionWorkspaceIntoDrawer };
}
function createSnapshotList({ escHtml, safeApi, }) {
    // ── 4. 设置与维护页：配置快照回滚与脱敏换机迁移包 ────────────────────
    async function loadConfigSnapshots() {
        const wrap = opsNode('opsSnapshotList');
        if (!wrap)
            return;
        try {
            const r = await safeApi('/api/ops/config-snapshots');
            const list = Array.isArray(r?.snapshots) ? r.snapshots : [];
            if (!list.length) {
                wrap.innerHTML = '<div class="meta">暂无自动快照；每次在控制台保存配置前会自动留存最近 5 份。</div>';
                return;
            }
            wrap.innerHTML = list
                .map((s) => {
                const dt = new Date(Number(s.createdAt) || Date.now()).toLocaleString('zh-CN', { hour12: false });
                const sum = s.summary || {};
                const desc = `白名单群 ${Number(sum.allowGroupsCount) || 0} · 模型 ${escHtml(sum.model || '默认')} · 角色 ${escHtml(sum.role || '默认')}`;
                return `<div class="ops-snap-row">
          <div>
            <strong>${escHtml(dt)}</strong> <span class="ops-pill">${escHtml(s.reason || 'auto')}</span>
            <div class="meta">${desc} · ${(Number(s.bytes) / 1024).toFixed(1)} KB</div>
          </div>
          <button type="button" class="small" data-ops-restore-id="${escHtml(s.id)}">一键回滚</button>
        </div>`;
            })
                .join('');
        }
        catch {
            wrap.innerHTML = '<div class="meta err">读取快照失败</div>';
        }
    }
    return { loadConfigSnapshots };
}
// ── 6. 左侧边栏各模块分组折叠/展开（点击分组标题收起，自动记忆到 localStorage） ──
function initSidebarGroupCollapse() {
    const navEl = opsNode('mainNav');
    if (!navEl)
        return;
    const STORAGE_KEY = 'agy-hakimipara-collapsed-nav-groups';
    let collapsed = new Set();
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
        if (Array.isArray(saved))
            collapsed = new Set(saved.map(String));
    }
    catch {
        globalThis.noteFallback?.('ops-hub:lookup:initSidebarGroupCollapse.parse');
    }
    const save = () => {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify([...collapsed]));
        }
        catch {
            globalThis.noteFallback?.('ops-hub:fallback:save.setItem');
        }
    };
    const enhance = () => {
        for (const group of Array.from(navEl.querySelectorAll('.nav-module-group[data-nav-module]'))) {
            const modId = group.getAttribute('data-nav-module') || '';
            const label = group.querySelector(':scope > .nav-label');
            if (!modId || !label)
                continue;
            if (!label.dataset.collapseBound) {
                label.dataset.collapseBound = '1';
                label.setAttribute('role', 'button');
                label.setAttribute('tabindex', '0');
                if (!label.querySelector('.nav-group-chevron')) {
                    const chev = document.createElement('span');
                    chev.className = 'nav-group-chevron';
                    chev.setAttribute('aria-hidden', 'true');
                    chev.innerHTML =
                        '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
                    label.appendChild(chev);
                }
                const syncNavThumbDuringTransition = (containsActive) => {
                    const clr = () => window.__lgSyncDropletLens?.(navEl, { active: false, items: null });
                    clr();
                    if (typeof window.syncPrimaryNavThumb !== 'function')
                        return;
                    if (containsActive) {
                        window.syncPrimaryNavThumb({ immediate: false });
                        setTimeout(() => {
                            clr();
                            window.syncPrimaryNavThumb?.({ immediate: true });
                        }, 270);
                        return;
                    }
                    const t0 = performance.now();
                    const step = (t) => {
                        window.syncPrimaryNavThumb({ immediate: true });
                        if (t - t0 < 280)
                            requestAnimationFrame(step);
                    };
                    requestAnimationFrame(step);
                };
                const toggle = () => {
                    const itemsEl = group.querySelector(':scope > .nav-module-items');
                    const next = !group.classList.contains('is-collapsed');
                    const containsActive = Boolean(group.querySelector('.nav-item.active'));
                    label.setAttribute('aria-expanded', String(!next));
                    if (next)
                        collapsed.add(modId);
                    else
                        collapsed.delete(modId);
                    save();
                    if (!itemsEl) {
                        group.classList.toggle('is-collapsed', next);
                        window.syncPrimaryNavThumb?.({ immediate: !containsActive });
                        return;
                    }
                    // 清理上一次未完成的过渡定时器和内联锁定，防快速连点卡高度截断子项
                    if (itemsEl.__collapseTimer) {
                        clearTimeout(itemsEl.__collapseTimer);
                        itemsEl.__collapseTimer = 0;
                    }
                    if (next) {
                        const curH = itemsEl.getBoundingClientRect().height || itemsEl.scrollHeight;
                        itemsEl.style.height = `${curH}px`;
                        itemsEl.style.overflow = 'hidden';
                        void itemsEl.offsetHeight;
                        group.classList.add('is-collapsed');
                        itemsEl.style.height = '0px';
                        syncNavThumbDuringTransition(containsActive);
                        itemsEl.__collapseTimer = setTimeout(() => {
                            itemsEl.__collapseTimer = 0;
                            if (group.classList.contains('is-collapsed')) {
                                itemsEl.style.height = '';
                                itemsEl.style.overflow = '';
                            }
                            window.syncPrimaryNavThumb?.({ immediate: true });
                        }, 270);
                    }
                    else {
                        group.classList.remove('is-collapsed');
                        itemsEl.style.overflow = 'hidden';
                        const fromH = itemsEl.getBoundingClientRect().height || 0;
                        itemsEl.style.height = 'auto';
                        const targetH = itemsEl.scrollHeight;
                        itemsEl.style.height = `${fromH}px`;
                        void itemsEl.offsetHeight;
                        itemsEl.style.height = `${targetH}px`;
                        syncNavThumbDuringTransition(containsActive);
                        itemsEl.__collapseTimer = setTimeout(() => {
                            itemsEl.__collapseTimer = 0;
                            if (!group.classList.contains('is-collapsed')) {
                                itemsEl.style.height = '';
                                itemsEl.style.overflow = '';
                            }
                            window.syncPrimaryNavThumb?.({ immediate: true });
                        }, 270);
                    }
                };
                label.addEventListener('click', toggle);
                label.addEventListener('keydown', (ev) => {
                    if (ev.key === 'Enter' || ev.key === ' ') {
                        ev.preventDefault();
                        toggle();
                    }
                });
            }
            const isCol = collapsed.has(modId);
            group.classList.toggle('is-collapsed', isCol);
            label.setAttribute('aria-expanded', String(!isCol));
        }
    };
    enhance();
    requestAnimationFrame(() => window.syncPrimaryNavThumb?.({ immediate: true }));
}
