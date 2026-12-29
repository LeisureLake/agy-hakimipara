async function renderGrowthProfiles(payload) {
    const host = document.getElementById('growthProfiles');
    if (!host)
        return;
    try {
        const data = await api('/api/memory-v2/growth', payload ? 'POST' : 'GET', payload);
        if (!data?.ok)
            throw new Error('成长档案暂不可用');
        host.replaceChildren();
        const add = (parent, tag, text, cls = '') => {
            const el = document.createElement(tag);
            el.className = cls;
            el.textContent = text;
            parent.append(el);
            return el;
        };
        if (!data.profiles.length)
            add(host, 'p', '尚无已开启的会话。');
        for (const p of data.profiles) {
            const top = add(host, 'div', '', 'row');
            add(top, 'strong', p.scope + (p.enabled ? ' · 成长中' : ' · 已暂停'));
            const control = (row, action, item) => {
                const btn = add(row, 'button', action, 'small');
                btn.type = 'button';
                btn.onclick = async () => {
                    btn.disabled = true;
                    try {
                        await renderGrowthProfiles({ scope: p.scope, action, item });
                    }
                    finally {
                        btn.disabled = false;
                    }
                };
            };
            control(top, p.enabled ? '暂停' : '开启');
            if (p.enabled)
                add(top, 'small', '当前语气 · ' + p.tone, 'meta');
            if (p.group)
                add(top, 'small', '仅本群 · 不与私聊共享', 'meta');
            if (p.pendingTopic)
                add(host, 'div', '未完话题 · ' + p.pendingTopic + '，仅在已批准的候选中优先考虑', 'meta');
            if (p.enabled && !p.group)
                control(top, p.linked ? '断开' : '联动');
            if (p.preview)
                add(host, 'div', '最近十分钟的成长提示预览 · ' + p.preview.reason, 'meta');
            for (const [k, days] of Object.entries(p.evidence)) {
                const row = add(host, 'div', '', 'row');
                add(row, 'span', k + ' · ' + (p.interests.includes(k) ? '兴趣' : p.habits.includes(k) ? '习惯' : '观察中'));
                add(row, 'small', days.join(' / '), 'meta');
                control(row, '撤销', k);
                control(row, '停用', k);
            }
            for (const k of p.blocked)
                control(add(host, 'div', k + ' · 已停用', 'row'), '恢复', k);
            for (const e of p.events.slice(0, 6))
                add(host, 'div', new Date(e.at).toLocaleString() + ' · ' + e.why, 'meta');
        }
    }
    catch {
        host.textContent = '读取或更新失败，请检查长期记忆设置并重新展开。';
    }
}
function runMemTopTabLoader(tab) {
    __memTabFetchAt[tab] = Date.now();
    if (tab === 'affection')
        void loadMemAffectionTab();
    else if (tab === 'groups')
        void loadMemGroupTab();
    else if (tab === 'conflicts')
        void loadMemConflictsTab();
    else if (tab === 'events')
        void loadRawEventsTimeline();
    else if (tab === 'recalls')
        void loadMemRecallsTab();
    else if (tab === 'starmap')
        void loadMemStarmapTab();
    else if (tab === 'v20' && typeof loadMemV20Tab === 'function')
        void loadMemV20Tab();
    else if (tab === 'wiki')
        void loadMemWikiTab();
    else if (tab === 'dlq')
        void loadMemDlqTab();
}
function setMemTopTab(tab, { animate = true, forceRefresh = false } = {}) {
    const prevTab = memUiState.topTab || 'starmap';
    memUiState.topTab = tab;
    document.querySelectorAll('[data-mem-top]').forEach((btn) => {
        const active = btn.dataset.memTop === tab;
        btn.classList.toggle('is-active', active);
        if (btn.classList.contains('mem-more-item'))
            btn.setAttribute('aria-checked', active ? 'true' : 'false');
        else
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    syncMemMoreTabState(tab);
    toggleMemMoreMenu(false);
    document.getElementById('memMainTabs')?.__lgSeg?.sync();
    const panes = {
        starmap: 'memPaneStarmap',
        users: 'memPaneUsers',
        affection: 'memPaneAffection',
        groups: 'memPaneGroups',
        conflicts: 'memPaneConflicts',
        events: 'memPaneEvents',
        v20: 'memPaneV20',
        recalls: 'memPaneRecalls',
        wiki: 'memPaneWiki',
        dlq: 'memPaneDlq',
    };
    const tabKeys = Object.keys(panes);
    const motion = typeof window.resolveTabDirection === 'function'
        ? window.resolveTabDirection(tabKeys, prevTab, tab)
        : { dir: 1, span: 1, changed: prevTab !== tab };
    const prevEls = Object.values(panes)
        .map((id) => document.getElementById(id))
        .filter((el) => Boolean(el && !el.hidden));
    let activePaneEl = null;
    const applyDom = () => {
        for (const [k, id] of Object.entries(panes)) {
            const el = document.getElementById(id);
            if (!el)
                continue;
            el.hidden = k !== tab;
            if (k === tab)
                activePaneEl = el;
        }
    };
    const onMemPage = typeof currentConsolePage === 'string' && currentConsolePage === 'memory';
    const hostSec = document.getElementById('section-sqlite-memory');
    const didAnimate = Boolean(animate &&
        onMemPage &&
        motion.changed &&
        hostSec &&
        !hostSec.hidden &&
        typeof window.transitionSubTabPanels === 'function');
    if (didAnimate) {
        window.transitionSubTabPanels({
            prevEls,
            nextEls: () => [activePaneEl].filter((el) => Boolean(el)),
            dir: motion.dir,
            span: motion.span,
            hostCard: null,
            animate: true,
            applyVisibility: applyDom,
        });
    }
    else {
        applyDom();
    }
    if (tab !== 'starmap' && typeof pauseMemStarmapLoop === 'function')
        pauseMemStarmapLoop();
    if (__memTabHydrateTimer) {
        clearTimeout(__memTabHydrateTimer);
        __memTabHydrateTimer = 0;
    }
    if (tab === 'users') {
        const profList = document.getElementById('memV2ProfileList');
        if (profList?.__memAvatarsDeferred) {
            profList.__memAvatarsDeferred = false;
            bindAvatarFallbacks(profList);
        }
        if (profList?.__memDetailDeferred) {
            profList.__memDetailDeferred = false;
            renderMemDetailPane(null, true);
        }
    }
    else {
        const lastAt = Number(__memTabFetchAt[tab]) || 0;
        const isFresh = !forceRefresh && lastAt > 0 && Date.now() - lastAt < 30000;
        if (!isFresh) {
            if (didAnimate && typeof setTimeout === 'function') {
                __memTabHydrateTimer = setTimeout(() => {
                    __memTabHydrateTimer = 0;
                    if (memUiState.topTab === tab)
                        runMemTopTabLoader(tab);
                }, 300);
            }
            else {
                runMemTopTabLoader(tab);
            }
        }
    }
}
function bindMemberArchive(pane, { prof, scopeKey }, handleDetailFactAction, syncDetailCountBadgesInPlace) {
    bindFactRowActions(pane, handleDetailFactAction);
    document.getElementById('memArchivedJokesList')?.addEventListener('click', async (ev) => {
        const restoreBtn = ev.target?.closest?.('[data-arch-joke-restore]');
        const delBtn = ev.target?.closest?.('[data-arch-joke-del]');
        const btn = restoreBtn || delBtn;
        if (!btn || btn.disabled)
            return;
        const curArch = Array.isArray(memUiState.draftArchivedJokes) ? memUiState.draftArchivedJokes : [];
        const idx = Number(restoreBtn ? restoreBtn.dataset.archJokeRestore : delBtn.dataset.archJokeDel);
        if (!Number.isInteger(idx) || idx < 0 || idx >= curArch.length)
            return;
        btn.disabled = true;
        const targetJoke = curArch[idx];
        const nextArchived = curArch.filter((_, i) => i !== idx);
        const nextJokes = restoreBtn
            ? memUiState.draftJokes.includes(targetJoke)
                ? [...memUiState.draftJokes]
                : [...memUiState.draftJokes, targetJoke]
            : [...memUiState.draftJokes];
        try {
            await persistDraftJokesAndRefresh(prof, nextJokes, restoreBtn ? '↺ 已恢复共同梗' : '🗑 已彻底删除共同梗', nextArchived);
        }
        finally {
            if (btn.isConnected)
                btn.disabled = false;
        }
    });
    document.getElementById('memRelAddBtn')?.addEventListener('click', async () => {
        const relation = document.getElementById('memRelType')?.value?.trim() || '';
        const targetName = document.getElementById('memRelTargetName')?.value?.trim() || '';
        const targetUid = document.getElementById('memRelTargetUid')?.value?.trim() || '';
        const note = document.getElementById('memRelNote')?.value?.trim() || '';
        if (!relation || (!targetName && !targetUid)) {
            showConsoleToast('⚠️ 请填写关系类型和对方昵称/QQ号');
            return;
        }
        const r = await api('/api/memory-v2/relation', 'POST', {
            scope: scopeKey,
            ownerUid: prof.userId,
            targetUid,
            targetName,
            relation,
            note,
        });
        if (r?.ok) {
            showConsoleToast('✅ 已添加人物关系边');
            void fetchSelectedMemberDetail(prof);
        }
    });
    pane.querySelectorAll('[data-rel-del]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            if (btn.disabled)
                return;
            const relId = Number(btn.dataset.relDel);
            btn.disabled = true;
            try {
                const r = await api('/api/memory-v2/relation-delete', 'POST', { id: relId });
                if (r?.ok === false) {
                    showConsoleToast('⚠️ 移除关系失败');
                    return;
                }
                showConsoleToast('🗑 已移除关系');
                if (memUiState.selectedKey !== profileKey(prof))
                    return;
                const detCur = memUiState.memberDetail;
                if (detCur && Array.isArray(detCur.relations)) {
                    detCur.relations = detCur.relations.filter((x) => Number(x.id) !== relId);
                }
                const relList = document.getElementById('memRelList');
                const rowEl = btn.closest?.('.mem-joke-row');
                withPreservedScroll(relList, () => {
                    if (rowEl && rowEl.parentNode)
                        rowEl.remove();
                    if (relList && !relList.querySelector('.mem-joke-row')) {
                        relList.innerHTML =
                            '<div class="meta">暂无人物关系图谱记录，可在上方添加 TA 与其他群友的关系。</div>';
                    }
                });
                syncDetailCountBadgesInPlace();
                void refreshSqliteMemoryOverview({ skipDetailRender: true });
            }
            finally {
                if (btn.isConnected)
                    btn.disabled = false;
            }
        });
    });
}
function bindMemberTab(pane, view) {
    const { prof, publicFacts, relations, archivedFacts } = view;
    const reloadMember = ({ preserveDrafts = true } = {}) => {
        void fetchSelectedMemberDetail(prof, { preserveDrafts });
        void refreshSqliteMemoryOverview({ skipDetailRender: true });
    };
    const syncDetailCountBadgesInPlace = () => {
        const detCur = memUiState.memberDetail;
        const pubCnt = Array.isArray(detCur?.publicFacts) ? detCur.publicFacts.length : publicFacts.length;
        const relCnt = Array.isArray(detCur?.relations) ? detCur.relations.length : relations.length;
        const archFactCnt = Array.isArray(detCur?.archivedFacts)
            ? detCur.archivedFacts.length
            : archivedFacts.length;
        const archJokeCnt = Array.isArray(memUiState.draftArchivedJokes)
            ? memUiState.draftArchivedJokes.length
            : 0;
        const pubBadge = document.getElementById('memPubSecBadge');
        if (pubBadge) {
            pubBadge.dataset.factCount = String(pubCnt);
            pubBadge.textContent = `${pubCnt} 条事实 · ${memUiState.draftJokes.length} 个梗`;
        }
        const relTitle = document.getElementById('memRelSecTitle');
        if (relTitle)
            relTitle.textContent = `🕸️ 人物关系图谱（${relCnt} 条）`;
        const archTitle = document.getElementById('memArchFactSecTitle');
        if (archTitle)
            archTitle.textContent = `📦 记忆历史与归档（${archFactCnt} 条）`;
        const archTab = pane.querySelector('[data-mem-inner="archive"]');
        if (archTab) {
            const baseCnt = relCnt + archFactCnt;
            archTab.dataset.baseArchCount = String(baseCnt);
            archTab.textContent = `关系与归档 (${baseCnt + archJokeCnt})`;
        }
    };
    const handleDetailFactAction = createDetailFactAction(prof, reloadMember, syncDetailCountBadgesInPlace, pane);
    const autoSaveProfilePartial = async (patch, toastMsg = '') => {
        const r = await api('/api/memory-v2/profile', 'POST', {
            autoSave: true,
            groupId: prof.groupId,
            userId: prof.userId,
            ...patch,
        });
        if (!r?.ok) {
            showConsoleToast(r?.error || '⚠️ 自动保存失败');
            return false;
        }
        Object.assign(prof, patch);
        if (memUiState.memberDetail?.profile &&
            String(memUiState.memberDetail.profile.groupId) === String(prof.groupId) &&
            String(memUiState.memberDetail.profile.userId) === String(prof.userId)) {
            Object.assign(memUiState.memberDetail.profile, patch);
        }
        if (Array.isArray(memUiState.overview?.profiles)) {
            const targetProf = memUiState.overview.profiles.find((item) => String(item.groupId) === String(prof.groupId) && String(item.userId) === String(prof.userId));
            if (targetProf)
                Object.assign(targetProf, patch);
        }
        if (toastMsg)
            showConsoleToast(toastMsg);
        void refreshSqliteMemoryOverview({ skipDetailRender: true });
        return true;
    };
    if (memUiState.innerTab === 'profile') {
        renderChipEditor('memAliasEditor', memUiState.draftAliases, '添加称呼后回车…', () => {
            void autoSaveProfilePartial({ aliases: [...memUiState.draftAliases] }, '✅ 已自动保存公开称呼');
        });
        renderChipEditor('memTagEditor', memUiState.draftTags, '输入兴趣标签后回车…', () => {
            void autoSaveProfilePartial({ tags: [...memUiState.draftTags] }, '✅ 已自动保存兴趣标签');
        });
        const bindInputAutoSave = (inputId, fieldKey, labelText) => {
            const el = document.getElementById(inputId);
            el?.addEventListener('change', () => {
                const nextVal = el.value.trim();
                if (String(prof[fieldKey] || '').trim() === nextVal)
                    return;
                void autoSaveProfilePartial({ [fieldKey]: nextVal }, `✅ 已自动保存${labelText}`);
            });
        };
        bindInputAutoSave('memEditNickname', 'nickname', '公开昵称');
        bindInputAutoSave('memEditRelation', 'relation', '关系描述');
        bindInputAutoSave('memEditSummary', 'summary', '公开画像摘要');
        bindInputAutoSave('memEditDmNickname', 'dmNickname', '私聊称呼');
        bindInputAutoSave('memEditDmRelation', 'dmRelation', '私聊关系定位');
        bindInputAutoSave('memEditDmSummary', 'dmSummary', '私聊专属摘要');
        bindFactRowActions(pane, handleDetailFactAction);
        bindMemberAffection(prof, reloadMember);
        bindMemberJokes(prof);
        bindMemberWrites(view, reloadMember);
    }
    else if (memUiState.innerTab === 'archive') {
        bindMemberArchive(pane, view, handleDetailFactAction, syncDetailCountBadgesInPlace);
    }
    else if (memUiState.innerTab === 'traces') {
        pane.querySelectorAll('[data-trace-sub]').forEach((btn) => {
            btn.addEventListener('click', () => {
                memUiState.tracesSubTab = btn.dataset.traceSub;
                renderMemDetailPane(prof, false);
            });
        });
        document.getElementById('memRefreshDetailBtn')?.addEventListener('click', () => void fetchSelectedMemberDetail(prof));
    }
    else {
        pane.querySelectorAll('[data-prev-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                memUiState.previewMode = btn.dataset.prevMode;
                renderMemDetailPane(prof, false);
            });
        });
        document.getElementById('memPreviewRunBtn')?.addEventListener('click', () => void runSelectedMemberPreview(prof));
        void runSelectedMemberPreview(prof);
    }
}
function createDetailFactAction(prof, reloadMember, syncDetailCountBadgesInPlace, pane) {
    const handleDetailFactAction = (info) => {
        const detCur = memUiState.memberDetail;
        const fid = Number(info?.id) || 0;
        if (!detCur ||
            !detCur.profile ||
            String(detCur.profile.groupId) !== String(prof.groupId) ||
            String(detCur.profile.userId) !== String(prof.userId) ||
            !fid ||
            !info?.action) {
            reloadMember();
            return;
        }
        const pubArr = Array.isArray(detCur.publicFacts) ? detCur.publicFacts : (detCur.publicFacts = []);
        const dmArr = Array.isArray(detCur.dmFacts) ? detCur.dmFacts : (detCur.dmFacts = []);
        const archArr = Array.isArray(detCur.archivedFacts) ? detCur.archivedFacts : (detCur.archivedFacts = []);
        const removeRowInPlace = (listId, emptyHtml) => {
            const listEl = document.getElementById(listId);
            const rowEl = info.rowEl?.isConnected ? info.rowEl : listEl?.querySelector?.(`[data-fact-id="${fid}"]`);
            withPreservedScroll(listEl, () => {
                if (rowEl && rowEl.parentNode)
                    rowEl.remove();
                if (listEl && !listEl.querySelector('.mem-fact-item')) {
                    listEl.innerHTML = emptyHtml;
                }
            });
        };
        if (info.action === 'archive') {
            const fromPub = pubArr.find((x) => Number(x.id) === fid);
            const fromDm = fromPub ? null : dmArr.find((x) => Number(x.id) === fid);
            const hit = fromPub || fromDm;
            if (fromPub)
                detCur.publicFacts = pubArr.filter((x) => Number(x.id) !== fid);
            if (fromDm)
                detCur.dmFacts = dmArr.filter((x) => Number(x.id) !== fid);
            if (hit)
                detCur.archivedFacts = [
                    { ...hit, archived: 1, updated_at: Date.now() },
                    ...archArr.filter((x) => Number(x.id) !== fid),
                ];
            removeRowInPlace(fromDm ? 'memDmFactList' : 'memPubFactList', fromDm
                ? '<div class="meta">暂无私聊专属事实，仅私聊场景会写入与召回。</div>'
                : '<div class="meta">暂无公开事实条目，可点击右上角「⚡ 整理画像」自动提炼或在下方添加。</div>');
            syncDetailCountBadgesInPlace();
            void refreshSqliteMemoryOverview({ skipDetailRender: true });
            return;
        }
        const restoring = info.action === 'restore' || info.action === 'undo-supersede';
        if (restoring || info.action === 'delete') {
            detCur.archivedFacts = archArr.filter((x) => Number(x.id) !== fid);
            if (restoring) {
                const hit = archArr.find((x) => Number(x.id) === fid);
                if (hit) {
                    const restored = { ...hit, archived: 0, superseded_by: 0, updated_at: Date.now() };
                    if (restored.visibility === 'dm') {
                        detCur.dmFacts = [restored, ...dmArr.filter((x) => Number(x.id) !== fid)];
                    }
                    else {
                        detCur.publicFacts = [restored, ...pubArr.filter((x) => Number(x.id) !== fid)];
                    }
                }
                let archivedSucc = null;
                const succId = Number(info.response?.archivedSuccessorId) || 0;
                if (succId > 0) {
                    const succ = pubArr.find((x) => Number(x.id) === succId) || dmArr.find((x) => Number(x.id) === succId);
                    detCur.publicFacts = detCur.publicFacts.filter((x) => Number(x.id) !== succId);
                    detCur.dmFacts = detCur.dmFacts.filter((x) => Number(x.id) !== succId);
                    if (succ) {
                        archivedSucc = { ...succ, archived: 1, updated_at: Date.now() };
                        detCur.archivedFacts = [archivedSucc, ...detCur.archivedFacts];
                    }
                }
                if (archivedSucc) {
                    const archListEl = document.getElementById('memArchivedFactsList');
                    withPreservedScroll(archListEl, () => {
                        if (archListEl) {
                            archListEl.innerHTML = detCur.archivedFacts.map((f) => renderArchivedFactRowHtml(f)).join('');
                            bindFactRowActions(archListEl, handleDetailFactAction);
                        }
                    });
                    syncDetailCountBadgesInPlace();
                    void refreshSqliteMemoryOverview({ skipDetailRender: true });
                    return;
                }
            }
            removeRowInPlace('memArchivedFactsList', '<div class="meta">暂无已归档历史条目。</div>');
            syncDetailCountBadgesInPlace();
            void refreshSqliteMemoryOverview({ skipDetailRender: true });
            return;
        }
        if (['noinject', 'update', 'topic', 'habit'].includes(info.action)) {
            const target = pubArr.find((x) => Number(x.id) === fid) || dmArr.find((x) => Number(x.id) === fid);
            const rowEl = info.rowEl?.isConnected
                ? info.rowEl
                : pane.querySelector(`[data-fact-id="${fid}"]`);
            const applyGrowthAction = (activeTarget, activeRowEl) => {
                if (info.action === 'habit') {
                    if (info.review === 'reset_feedback')
                        activeTarget.topic_sent_at = activeTarget.topic_echo_at = 0;
                    else
                        activeTarget.ending_approved = Number(info.review === 'allow_ending');
                }
                else if (info.action === 'topic') {
                    activeTarget.topic_approved = Number(info.enabled);
                    activeTarget.topic_sent_at = activeTarget.topic_echo_at = 0;
                }
                else if (info.action === 'noinject') {
                    activeTarget.noInject = Boolean(info.noInject);
                    activeTarget.no_inject = info.noInject ? 1 : 0;
                }
                else if (info.patch) {
                    activeTarget.category = info.patch.category || activeTarget.category;
                    activeTarget.kind = info.patch.kind || activeTarget.kind;
                    activeTarget.importance = info.patch.importance || activeTarget.importance;
                    activeTarget.fact_key = info.patch.factKey ?? activeTarget.fact_key;
                    activeTarget.event_date = info.patch.eventDate ?? activeTarget.event_date;
                    activeTarget.content = info.patch.content || activeTarget.content;
                    activeTarget.noInject = Boolean(info.patch.noInject);
                    activeTarget.no_inject = info.patch.noInject ? 1 : 0;
                }
                activeTarget.updated_at = Date.now();
                const listEl = activeRowEl.parentElement;
                withPreservedScroll(listEl, () => {
                    const tpl = document.createElement('div');
                    tpl.innerHTML = renderFactRowHtml(activeTarget);
                    const nextRow = tpl.firstElementChild;
                    if (nextRow) {
                        activeRowEl.replaceWith(nextRow);
                        bindFactRowActions(nextRow, handleDetailFactAction);
                        if (typeof window.scanAuroraSelects === 'function')
                            window.scanAuroraSelects(nextRow);
                        if (typeof window.__lgMonochromeIcons?.normalizeSubtree === 'function')
                            window.__lgMonochromeIcons.normalizeSubtree(nextRow);
                    }
                });
                void refreshSqliteMemoryOverview({ skipDetailRender: true });
                return;
            };
            if (target && rowEl && rowEl.parentElement) {
                return applyGrowthAction(target, rowEl);
            }
        }
        reloadMember();
    };
    return handleDetailFactAction;
}
// ── 可选语义增强配置面板（双后端：Antigravity 轻量模型 / OpenAI 兼容 & Ollama）──
function syncSemanticAuxVisibility() {
    const backend = memNode('semAuxBackend')?.value || 'antigravity';
    const embedBackend = memNode('semAuxEmbedBackend')?.value || 'local-hash';
    const openaiBox = memNode('semAuxOpenaiFields');
    const embedBox = memNode('semAuxEmbedRemoteFields');
    if (openaiBox)
        openaiBox.hidden = backend !== 'openai-compatible';
    if (embedBox)
        embedBox.hidden = embedBackend !== 'openai-compatible';
}
function renderSemanticAuxStatus(r) {
    const msg = memNode('semAuxStatusMsg');
    if (!msg)
        return;
    const es = r?.embeddingStats || {};
    const ss = r?.silenceStats || {};
    const total = Number(es.totalFacts) || 0;
    const emb = Number(es.embeddedFacts) || 0;
    const mismatch = Number(es.mismatchedFacts) || 0;
    const modelTags = Array.isArray(es.models) && es.models.length
        ? ` [${es.models.map((m) => `${m.model || '未知'}:${m.dim}维${m.count ? `×${m.count}` : ''}`).join(', ')}]`
        : '';
    const mismatchTip = mismatch > 0
        ? `（⚠️ 含 ${mismatch} 条旧模型异构向量，点「补全缺失向量索引」可自动升级为 ${es.targetModel || '当前模型'}）`
        : '';
    const cov = total > 0 ? `${emb}/${total} 条事实已建向量${modelTags}${mismatchTip}` : '暂无事实向量';
    const llmTxt = Number(ss.llmEvaluated) > 0
        ? ` · 判官二审 ${ss.llmEvaluated} 次（改判 ${ss.llmOverrides || 0} / 回退 ${ss.llmFallbacks || 0}）`
        : '';
    msg.textContent = `向量覆盖：${cov}${llmTxt}`;
    msg.className = 'meta';
}
async function loadSemanticAuxPanel() {
    if (!memNode('section-semantic-aux'))
        return;
    try {
        const r = await api('/api/semantic-aux');
        if (!r?.ok || !r.config)
            return;
        const c = r.config;
        const setChk = (id, v) => {
            const el = memNode(id);
            if (el && document.activeElement !== el)
                el.checked = Boolean(v);
        };
        const setVal = (id, v) => {
            const el = memNode(id);
            if (el && document.activeElement !== el)
                el.value = String(v ?? '');
        };
        setChk('semAuxEnabled', c.enabled);
        setChk('semAuxSilenceLlm', c.llmSilenceJudgeEnabled);
        setChk('semAuxSleepLlm', c.sleepLlmEnabled);
        setChk('semAuxEmbedEnabled', c.embeddingEnabled);
        setVal('semAuxBackend', c.backend || 'antigravity');
        setVal('semAuxAgyModel', c.antigravityModel || 'gemini-4-hydrogen-low');
        setVal('semAuxOpenaiUrl', c.openaiBaseUrl || '');
        setVal('semAuxOpenaiModel', c.openaiChatModel || '');
        setVal('semAuxEmbedBackend', c.embeddingBackend || 'local-hash');
        setVal('semAuxEmbedUrl', c.embeddingBaseUrl || '');
        setVal('semAuxEmbedModel', c.embeddingModel || '');
        const okEl = memNode('semAuxOpenaiKey');
        if (okEl)
            okEl.placeholder = c.hasOpenaiApiKey ? '已保存密钥（留空保持不变）' : 'sk-... 或留空';
        const ekEl = memNode('semAuxEmbedKey');
        if (ekEl)
            ekEl.placeholder = c.hasEmbeddingApiKey ? '已保存密钥（留空保持不变）' : '留空则复用或保持已存';
        syncSemanticAuxVisibility();
        renderSemanticAuxStatus(r);
    }
    catch {
        globalThis.noteFallback?.('memory-audit-wiki:fallback:loadSemanticAuxPanel.api');
    }
}
function collectSemanticAuxFormPayload() {
    const kOpenai = memNode('semAuxOpenaiKey')?.value?.trim() || '';
    const kEmbed = memNode('semAuxEmbedKey')?.value?.trim() || '';
    const embedEnabled = Boolean(memNode('semAuxEmbedEnabled')?.checked);
    return {
        enabled: Boolean(memNode('semAuxEnabled')?.checked || embedEnabled),
        llmSilenceJudgeEnabled: Boolean(memNode('semAuxSilenceLlm')?.checked),
        sleepLlmEnabled: Boolean(memNode('semAuxSleepLlm')?.checked),
        embeddingEnabled: embedEnabled,
        backend: memNode('semAuxBackend')?.value || 'antigravity',
        antigravityModel: memNode('semAuxAgyModel')?.value?.trim() ||
            'gemini-4-hydrogen-low',
        openaiBaseUrl: memNode('semAuxOpenaiUrl')?.value?.trim() || '',
        openaiApiKey: kOpenai,
        openaiChatModel: memNode('semAuxOpenaiModel')?.value?.trim() || '',
        embeddingBackend: memNode('semAuxEmbedBackend')?.value || 'local-hash',
        embeddingBaseUrl: memNode('semAuxEmbedUrl')?.value?.trim() || '',
        embeddingApiKey: kEmbed,
        embeddingModel: memNode('semAuxEmbedModel')?.value?.trim() || '',
    };
}
