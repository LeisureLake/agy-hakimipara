// ── 猫的记忆 · 群共享记忆、冲突裁决、原始消息流、语义增强、唤醒透视、Sleep Wiki、死信队列与跨平台身份绑定（自 memory.js 拆分解耦） ──
async function loadSilenceJudge() {
    try {
        const r = await api('/api/silence-judge');
        if (!r || !r.ok)
            return;
        const cfg = r.config || {};
        const st = r.stats || {};
        const sel = memNode('sjModeSelect');
        const sl = memNode('sjThresholdSlider');
        const lbl = memNode('sjThresholdVal');
        const sum = memNode('sjStatsSummary');
        if (sel)
            sel.value = cfg.mode || 'shadow';
        if (sl) {
            sl.value = String(Math.round((Number(cfg.threshold) || 0.45) * 100));
            if (typeof setLgSliderPct === 'function')
                setLgSliderPct(sl);
        }
        if (lbl)
            lbl.textContent = (Number(cfg.threshold) || 0.45).toFixed(2);
        if (sum) {
            sum.textContent = `已预审 ${st.totalEvaluated || 0} 次 · 建议跳过 ${st.wouldSkip || 0} 次 (${st.skipRatePct || 0}%) · 实际拦截 ${st.actuallyBlocked || 0} 次（约省 ${Math.round((st.estimatedSavedTokens || 0) / 1000)}k tokens）`;
        }
    }
    catch {
        globalThis.noteFallback?.('memory-audit-wiki:fallback:loadSilenceJudge.api');
    }
}
memNode('sjThresholdSlider')?.addEventListener('input', function () {
    const lbl = memNode('sjThresholdVal');
    if (lbl)
        lbl.textContent = (Number(this.value) / 100).toFixed(2);
    if (typeof setLgSliderPct === 'function')
        setLgSliderPct(this);
});
memNode('sjModeSelect')?.addEventListener('change', async function () {
    const th = Number(memNode('sjThresholdSlider')?.value || 45) / 100;
    const r = await api('/api/silence-judge', 'POST', {
        mode: this.value,
        threshold: th,
    });
    if (r && r.ok) {
        showConsoleToast(`⚖️ 沉默轮判官已切换为「${this.value}」`);
        void loadSilenceJudge();
    }
});
memNode('sjThresholdSlider')?.addEventListener('change', async function () {
    const mode = memNode('sjModeSelect')?.value || 'shadow';
    const r = await api('/api/silence-judge', 'POST', {
        mode,
        threshold: Number(this.value) / 100,
    });
    if (r && r.ok)
        void loadSilenceJudge();
});
memNode('sjResetStatsBtn')?.addEventListener('click', async () => {
    await api('/api/silence-judge', 'POST', { resetStats: true });
    showConsoleToast('已清空沉默轮判官统计');
    void loadSilenceJudge();
});
async function loadMemConflictsTab() {
    const listEl = memNode('memConflictsList');
    if (!listEl)
        return;
    if (!listEl.children.length || listEl.querySelector?.('.mem-empty-hint')) {
        listEl.innerHTML = '<div class="mem-empty-hint">加载冲突队列中…</div>';
    }
    try {
        const r = await api('/api/memory-v2/conflicts?status=pending');
        const items = Array.isArray(r?.conflicts) ? r.conflicts : [];
        memUiState.conflicts = items;
        if (!items.length) {
            listEl.innerHTML = '<div class="mem-empty-hint">✅ 当前暂无待裁决的记忆冲突。</div>';
            return;
        }
        withPreservedScroll(listEl, () => {
            listEl.innerHTML = items
                .map((c) => {
                const L = c.leftFact;
                const R = c.rightFact;
                return `<div class="mem-conflict-card">
          <div class="mem-card-head">
            <div><b>[${esc(c.scope)}]</b> ${esc(c.reason)} ${c.factKey ? `<span class="mem-cat-pill">键:${esc(c.factKey)}</span>` : ''}</div>
            <span class="meta">发现于 ${formatMemTime(c.createdAt)}</span>
          </div>
          <div class="mem-conflict-grid">
            <div class="mem-conflict-side">
              <div class="meta">左侧条目 #${L?.id || '?'} · ★${L?.importance || 3} · 印证×${L?.hits || 1}</div>
              <div style="margin-top:4px">${esc(L?.content || '（已删除）')}</div>
            </div>
            <div class="mem-conflict-side">
              <div class="meta">右侧条目 #${R?.id || '?'} · ★${R?.importance || 3} · 印证×${R?.hits || 1}</div>
              <div style="margin-top:4px">${esc(R?.content || '（已删除）')}</div>
            </div>
          </div>
          <div class="row" style="justify-content:flex-end;gap:8px;flex-wrap:wrap">
            <button type="button" class="small" data-conf-id="${c.id}" data-conf-res="keep_left">保留左侧</button>
            <button type="button" class="small" data-conf-id="${c.id}" data-conf-res="keep_right">保留右侧</button>
            <button type="button" class="small primary" data-conf-id="${c.id}" data-conf-res="keep_both">两者并存</button>
            <button type="button" class="small is-subtle-danger" data-conf-id="${c.id}" data-conf-res="archive_both">全部归档</button>
          </div>
        </div>`;
            })
                .join('');
        });
        listEl.querySelectorAll('[data-conf-id]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const res = await api('/api/memory-v2/conflict-resolve', 'POST', {
                    id: Number(btn.dataset.confId),
                    resolution: btn.dataset.confRes,
                });
                if (res?.ok) {
                    showConsoleToast('✅ 已完成冲突裁决');
                    void loadMemConflictsTab();
                    void refreshSqliteMemoryOverview();
                }
            });
        });
    }
    catch {
        listEl.innerHTML = '<div class="mem-empty-hint">加载冲突队列失败。</div>';
    }
}
async function loadRawEventsTimeline() {
    const listEl = memNode('memRawEventsList');
    if (!listEl)
        return;
    const seq = ++memRawEventsReqSeq;
    const reqGroup = memUiState.eventsGroup;
    if (!listEl.children.length || listEl.querySelector?.('.mem-empty-hint')) {
        listEl.innerHTML = '<div class="mem-empty-hint">加载 L0 原始消息流中…</div>';
    }
    try {
        const qs = new URLSearchParams({ limit: '50' });
        if (reqGroup)
            qs.set('groupId', reqGroup);
        const r = await api(('/api/memory-v2/events?' + qs.toString()));
        if (seq !== memRawEventsReqSeq || reqGroup !== memUiState.eventsGroup)
            return;
        const rows = Array.isArray(r?.events) ? r.events : [];
        patchHtmlIfChanged(listEl, rows.length
            ? rows
                .map((ev) => `<div class="mem-event-row${ev.isSelf ? ' is-self' : ''}"><div style="flex:1;min-width:0"><div><b>${esc(ev.nickname || ev.userId || '未知')}</b> <span class="meta">(${esc(ev.scope)})</span>：${esc(ev.text)}</div><div class="meta">${formatMemTime(ev.createdAt)}</div></div></div>`)
                .join('')
            : '<div class="mem-empty-hint">当前筛选条件下暂无 L0 原始消息记录。</div>');
    }
    catch {
        if (seq !== memRawEventsReqSeq)
            return;
        listEl.innerHTML = '<div class="mem-empty-hint">加载 L0 消息流失败。</div>';
    }
}
document.getElementById('affGroupFilter')?.addEventListener('change', (ev) => {
    memUiState.affGroupId = ev.target.value || '';
    void loadMemAffectionTab();
});
document.getElementById('affSearchInput')?.addEventListener('input', (ev) => {
    memUiState.affSearch = ev.target.value || '';
    if (__affSearchDebounceTimer)
        clearTimeout(__affSearchDebounceTimer);
    __affSearchDebounceTimer = setTimeout(() => {
        __affSearchDebounceTimer = 0;
        void loadMemAffectionTab();
    }, 160);
});
document.getElementById('affRefreshBtn')?.addEventListener('click', () => {
    void loadMemAffectionTab({ fillConfig: true });
});
document.getElementById('affCfgSaveBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    try {
        const body = {
            enabled: Boolean(document.getElementById('affCfgEnabled')?.checked),
            llmEvalEnabled: Boolean(document.getElementById('affCfgLlmEval')?.checked),
            injectPromptStyle: Boolean(document.getElementById('affCfgInjectStyle')?.checked),
            autoBackgroundEval: Boolean(document.getElementById('affCfgAutoBg')?.checked),
            mergeOwnerAffection: Boolean(document.getElementById('affCfgMergeOwner')?.checked),
            mergeAllUserAffection: Boolean(document.getElementById('affCfgMergeAllUsers')?.checked),
            moodLinkEnabled: Boolean(document.getElementById('affCfgMoodLink')?.checked),
            antiSpamDiminish: Boolean(document.getElementById('affCfgAntiSpam')?.checked),
            decayEnabled: Boolean(document.getElementById('affCfgDecayEnabled')?.checked),
            highDamperThreshold: Number(document.getElementById('affCfgHighThreshold')?.value ?? 40),
            highDamperMultiplier: Number(document.getElementById('affCfgHighMultiplier')?.value ?? 0.5),
            negativeSpiralLimit: Number(document.getElementById('affCfgSpiralLimit')?.value ?? 2),
            dailyMaxDrop: Number(document.getElementById('affCfgDailyMaxDrop')?.value ?? 12),
            passiveWarmupCap: Number(document.getElementById('affCfgWarmupCap')?.value ?? 24),
            decayGraceDays: Number(document.getElementById('affCfgDecayGraceDays')?.value ?? 7),
            decayDailyRate: Number(document.getElementById('affCfgDecayDailyRate')?.value ?? 0.35),
            decayFloor: Number(document.getElementById('affCfgDecayFloor')?.value ?? 20),
        };
        const r = await api('/api/memory-v2/affection/config', 'POST', body);
        if (r?.ok) {
            showConsoleToast('✅ 六级好感度与阻尼防崩参数已保存并热生效');
            void loadMemAffectionTab();
        }
        else {
            showConsoleToast('❌ ' + (r?.error || '保存失败'));
        }
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('memFactCatFilter')?.addEventListener('change', (ev) => {
    memUiState.factsCat = ev.target.value || '';
    renderMemFactsList();
});
document.getElementById('memFactSearchBtn')?.addEventListener('click', () => {
    memUiState.factsQuery =
        document.getElementById('memFactQueryInput')?.value?.trim() || '';
    void refreshSqliteMemoryOverview();
});
document.getElementById('memFactQueryInput')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
        ev.preventDefault();
        memUiState.factsQuery = ev.target.value?.trim() || '';
        void refreshSqliteMemoryOverview();
    }
});
document.getElementById('memConflictsReloadBtn')?.addEventListener('click', () => void loadMemConflictsTab());
document.getElementById('memEventsGroupFilter')?.addEventListener('change', (ev) => {
    memUiState.eventsGroup = ev.target.value || '';
    void loadRawEventsTimeline();
});
document.getElementById('memEventsRefreshBtn')?.addEventListener('click', () => void loadRawEventsTimeline());
document.getElementById('memV2RefreshBtn')?.addEventListener('click', () => void refreshSqliteMemoryOverview());
document.getElementById('memV2AddFactBtn')?.addEventListener('click', async () => {
    const scope = document.getElementById('memV2FactScope')?.value?.trim() || 'global';
    const category = document.getElementById('memV2FactCat')?.value || '其他';
    const importance = Number(document.getElementById('memV2FactImportance')?.value) || 4;
    const factKey = document.getElementById('memV2FactKey')?.value?.trim() || '';
    const content = document.getElementById('memV2FactContent')?.value?.trim() || '';
    const noInject = Boolean(document.getElementById('memV2FactNoInject')?.checked);
    const autoSupEl = document.getElementById('memV2FactAutoSupersede');
    const autoSupersede = autoSupEl ? Boolean(autoSupEl.checked) : false;
    if (!content)
        return;
    const r = await api('/api/memory-v2/fact', 'POST', {
        scope,
        category,
        factKey,
        content,
        importance,
        noInject,
        autoSupersede,
    });
    if (r && r.ok) {
        document.getElementById('memV2FactContent').value = '';
        const keyEl = document.getElementById('memV2FactKey');
        if (keyEl)
            keyEl.value = '';
        const noInjEl = document.getElementById('memV2FactNoInject');
        if (noInjEl)
            noInjEl.checked = false;
        const supCnt = Array.isArray(r.supersededIds) ? r.supersededIds.length : 0;
        showConsoleToast(supCnt > 0
            ? `♻️ 已写入新事实，并当场取代归档 ${supCnt} 条同键旧记忆（可在历史归档一键撤销）`
            : r.conflictCreated
                ? '⚠ 已写入事实（检测到疑似冲突，已加入冲突裁决队列）'
                : r.merged
                    ? '✅ 已与相似事实自动合并去重'
                    : noInject
                        ? '📌 已写入永久不注入记忆卡'
                        : '✅ 已写入客观事实库');
        void refreshSqliteMemoryOverview();
        if (memUiState.topTab === 'groups')
            void loadMemGroupTab();
    }
    else {
        showConsoleToast('⚠️ 未写入：' + (r?.reason || '未通过质量门控（请写 4~500 字有效内容）'));
    }
});
document.getElementById('memV2SleepNowBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('memV2SleepNowBtn');
    if (btn)
        btn.disabled = true;
    try {
        const r = await api('/api/memory-v2/sleep', 'POST', {});
        if (r && r.ok) {
            const res = r.result || {};
            showConsoleToast(`🌙 Sleep 整理完成：合并 ${res.mergedFacts || 0} 条，更新画像 ${res.updatedProfiles || 0} 位`);
            void refreshSqliteMemoryOverview();
        }
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
});
document.getElementById('v2WakeMonitorRefresh')?.addEventListener('click', () => void renderV2WakeMonitor());
document.getElementById('v2LockAgentWakeOverride')?.addEventListener('change', async function () {
    const locked = this.checked;
    const r = await api('/api/socialV2/config', 'POST', { wake: { lockAgentWakeOverride: locked } });
    if (r && r.ok) {
        showConsoleToast(locked
            ? '🔒 已锁定控制台档位：禁止猫自行切活跃或调高概率'
            : '🔓 已解除档位锁定：允许猫自主调整唤醒模式');
        void renderV2WakeMonitor();
    }
});
// ── 猫的记忆 v20：天文农历与重要日子 / 未了约定账本 / 猫猫自述设定 / 跨天关联词图 ──
document.getElementById('memV20DayAddBtn')?.addEventListener('click', async function () {
    const title = document.getElementById('memV20DayTitle')?.value?.trim() || '';
    const kind = document.getElementById('memV20DayKind')?.value || '生日';
    const calendar = document.getElementById('memV20DayCal')?.value || 'solar';
    const year = Number(document.getElementById('memV20DayYear')?.value) || 0;
    const month = Number(document.getElementById('memV20DayMonth')?.value) || 0;
    const day = Number(document.getElementById('memV20DayDay')?.value) || 0;
    const isLeap = Boolean(document.getElementById('memV20DayLeap')?.checked);
    const scope = document.getElementById('memV20ScopeInput')?.value?.trim() || 'global';
    if (!title || month < 1 || day < 1) {
        showConsoleToast('请填写重要日子名称与有效月/日');
        return;
    }
    this.disabled = true;
    try {
        const r = await api('/api/memory-v2/special-day', 'POST', {
            action: 'add',
            scope,
            title,
            kind,
            calendar,
            year,
            month,
            day,
            isLeap,
        });
        if (r?.ok) {
            document.getElementById('memV20DayTitle').value = '';
            showConsoleToast('已登记重要日子并启用倒计时追踪');
            await loadMemV20Tab();
            void refreshSqliteMemoryOverview();
        }
        else {
            showConsoleToast(r?.error || '登记失败');
        }
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('memV20PromiseAddBtn')?.addEventListener('click', async function () {
    const actor = document.getElementById('memV20PromiseActor')?.value || 'bot';
    const content = document.getElementById('memV20PromiseContent')?.value?.trim() || '';
    const dueMin = Number(document.getElementById('memV20PromiseDueMin')?.value) || 0;
    const scope = document.getElementById('memV20ScopeInput')?.value?.trim() || 'global';
    if (!content) {
        showConsoleToast('请填写约定内容');
        return;
    }
    this.disabled = true;
    try {
        const r = await api('/api/memory-v2/promise', 'POST', { action: 'add', scope, actor, content, dueMin });
        if (r?.ok) {
            document.getElementById('memV20PromiseContent').value = '';
            document.getElementById('memV20PromiseDueMin').value = '';
            showConsoleToast('已记入未了约定账本');
            await loadMemV20Tab();
            void refreshSqliteMemoryOverview();
        }
        else {
            showConsoleToast('添加失败：内容过短或未过门控');
        }
    }
    finally {
        this.disabled = false;
    }
});
