function memoryGroupChoices(overview) {
    const { groups, names } = collectMemScopes(overview);
    for (const fact of overview?.facts ?? []) {
        if (fact.visibility !== 'dm')
            groups.add(normalizeMemGroupId(fact.scope));
    }
    const scopes = ['global'];
    for (const gid of groups) {
        if (!gid || isMemPrivate(gid))
            continue;
        scopes.push(gid.startsWith('wechat:') ? 'wechat:group:' + gid.slice(7) : 'group:' + gid);
    }
    return { names, scopes };
}
async function loadMemGroupTab() {
    const scopeListEl = document.getElementById('memGroupScopeList');
    if (!scopeListEl)
        return;
    const r = memUiState.overview;
    const { names: groupNames, scopes } = memoryGroupChoices(r);
    if (!scopes.includes(memUiState.selectedGroupScope))
        memUiState.selectedGroupScope = 'global';
    scopeListEl.innerHTML = scopes
        .map((sc) => {
        const gid = normalizeMemGroupId(sc);
        const title = sc === 'global' ? '全局共享记忆' : formatMemScopeOption(gid, groupNames);
        const active = sc === memUiState.selectedGroupScope;
        return `<button type="button" class="mem-member-item${active ? ' is-selected' : ''}" data-gscope-select="${esc(sc)}">
      <div class="mem-avatar-wrap"><span>${sc === 'global' ? '🌐' : '群'}</span></div>
      <div class="mem-member-body">
        <div class="mem-member-name">${esc(title)}</div>
        <div class="mem-member-sub">${esc(sc)}</div>
      </div>
    </button>`;
    })
        .join('');
    scopeListEl.querySelectorAll('[data-gscope-select]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const nextScope = btn.dataset.gscopeSelect;
            memUiState.selectedGroupScope = nextScope;
            memUiState.animateNextGroup = true;
            scopeListEl.querySelectorAll('[data-gscope-select]').forEach((b) => {
                b.classList.toggle('is-selected', b.dataset.gscopeSelect === nextScope);
            });
            const scopeInp = document.getElementById('memV2FactScope');
            if (scopeInp)
                scopeInp.value = nextScope;
            void fetchMemGroupDetail(nextScope);
            if (memUiState.factsQuery)
                void refreshSqliteMemoryOverview();
        });
    });
    await fetchMemGroupDetail(memUiState.selectedGroupScope);
}
let episodeReq = 0;
function createEpisodeCard(ep, scope, seq, reload) {
    const url = '/api/memory-v2/episodes';
    const card = document.createElement('article');
    card.className = 'mem-fact-item';
    const text = ep.note ||
        ep.excerpts
            .map((x) => x.who + ' · ' + x.text)
            .join(' / ')
            .slice(0, 160);
    card.innerHTML =
        '<div class="mem-card-head"><strong>' +
            esc(ep.start) +
            ' – ' +
            esc(ep.end.slice(-5)) +
            '</strong>' +
            '<span class="meta">' +
            Number(ep.count) +
            ' 条' +
            (ep.pinned ? ' · 已固定' : '') +
            (ep.hidden ? ' · 已停用' : '') +
            (ep.note ? ' · 已更正' : '') +
            '</span></div>' +
            '<div style="overflow-wrap:anywhere;margin:6px 0">' +
            esc(text || '无可展示摘录') +
            '</div>' +
            '<div class="row" style="gap:6px;flex-wrap:wrap"></div><div class="meta" style="white-space:pre-wrap;overflow-wrap:anywhere"></div>';
    const actions = card.querySelector('.row');
    let pending = false;
    let editing = false;
    const controls = [];
    function lockControls(locked) {
        for (const control of controls)
            control.disabled = locked;
    }
    const detail = card.lastElementChild;
    for (const [action, label] of [
        ['source', '原文'],
        ['edit', '更正'],
        ['pin', ep.pinned ? '取消固定' : '固定'],
        ['hide', ep.hidden ? '恢复' : '停用'],
    ]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'small';
        button.textContent = label;
        controls.push(button);
        button.onclick = async () => {
            if (pending || editing || seq !== episodeReq)
                return;
            if (action === 'source' && detail.textContent) {
                detail.replaceChildren();
                return;
            }
            const submit = async (note) => {
                if (pending || seq !== episodeReq)
                    return;
                pending = true;
                lockControls(true);
                try {
                    const ret = await api(url, 'POST', { scope, id: ep.id, action, note });
                    if (seq !== episodeReq)
                        return;
                    if (!ret.ok)
                        throw Error(ret.error);
                    if (action === 'source') {
                        detail.textContent =
                            ret.items
                                .map((x) => '#' +
                                x.id +
                                ' ' +
                                new Date(x.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) +
                                ' ' +
                                x.who +
                                ' · ' +
                                x.text)
                                .join('\n') || '原文已裁剪或含敏感内容';
                    }
                    else
                        await reload();
                }
                catch (e) {
                    if (seq !== episodeReq)
                        return;
                    if (editing)
                        showConsoleToast(String(e instanceof Error ? e.message : e));
                    else
                        detail.textContent = String(e instanceof Error ? e.message : e);
                }
                finally {
                    pending = false;
                    lockControls(editing || seq !== episodeReq);
                }
            };
            if (action !== 'edit')
                return submit();
            const input = document.createElement('textarea'), save = document.createElement('button');
            input.value = ep.note;
            input.maxLength = 220;
            input.placeholder = '更正后仅召回这段说明，留空恢复原摘录';
            save.type = 'button';
            save.className = 'small primary';
            save.textContent = '保存更正';
            editing = true;
            lockControls(true);
            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.className = 'small';
            cancel.textContent = '取消';
            cancel.onclick = () => {
                if (pending)
                    return;
                editing = false;
                lockControls(false);
                detail.replaceChildren();
            };
            save.onclick = async () => {
                if (pending || !editing || seq !== episodeReq)
                    return;
                save.disabled = cancel.disabled = input.disabled = true;
                try {
                    await submit(input.value);
                }
                finally {
                    save.disabled = cancel.disabled = input.disabled = seq !== episodeReq;
                }
            };
            detail.replaceChildren(input, save, cancel);
            input.focus();
        };
        actions.append(button);
    }
    return card;
}
async function loadEpisodes(scope, offset = 0, query = '', { keepPosition = false } = {}) {
    const seq = ++episodeReq;
    const pane = document.getElementById('groupEpisodes');
    if (!pane)
        return;
    pane.hidden = !/^(?:qq:)?group:\d+$/.test(scope);
    if (pane.hidden)
        return;
    const el = (id) => document.getElementById('episode' + id);
    const rows = el('Rows'), stats = el('Stats');
    if (!keepPosition) {
        rows.replaceChildren();
        stats.textContent = '正在整理本群记录…';
    }
    el('Query').value = query;
    el('Search').onclick = () => loadEpisodes(scope, 0, el('Query').value);
    el('Query').onkeydown = (e) => {
        if (e.key === 'Enter' && !e.isComposing)
            el('Search').click();
    };
    el('Prev').disabled = el('Next').disabled = true;
    const url = '/api/memory-v2/episodes';
    try {
        const r = await api((url +
            '?' +
            new URLSearchParams({
                scope,
                offset: String(offset),
                q: query,
            })));
        if (seq !== episodeReq)
            return;
        if (!r.ok)
            throw Error(r.error);
        const total = r.input + r.cached, st = r.stats || {};
        stats.textContent =
            (r.enabled ? '本群回忆' : '自动回忆已关闭') +
                ' · 累计注入 ' +
                (st.calls || 0) +
                ' 次 · 有摘录 ' +
                (st.hits || 0) +
                ' 次 · ' +
                (st.chars || 0) +
                ' 字符' +
                ' ｜ 今日输入 ' +
                total.toLocaleString() +
                ' Token · 缓存 ' +
                (total ? ((r.cached * 100) / total).toFixed(1) + '%' : '—') +
                (st.last_ids
                    ? ' ｜ 上次引用 ' + (JSON.parse(st.last_ids).map((x) => '#' + x).join(' ') || '无')
                    : '');
        el('Prev').disabled = offset === 0;
        el('Next').disabled = !r.more;
        el('Prev').onclick = () => loadEpisodes(scope, Math.max(0, offset - 20), query);
        el('Next').onclick = () => loadEpisodes(scope, offset + 20, query);
        const frag = document.createDocumentFragment();
        if (!r.items.length) {
            frag.append(document.createTextNode('没有符合条件的回忆'));
        }
        for (const ep of r.items) {
            frag.append(createEpisodeCard(ep, scope, seq, () => loadEpisodes(scope, offset, query, { keepPosition: true })));
        }
        withPreservedScroll(rows, () => {
            rows.replaceChildren(frag);
        });
        if (!keepPosition && typeof animateMemPane === 'function')
            animateMemPane(rows, false);
    }
    catch (e) {
        if (seq !== episodeReq)
            return;
        stats.textContent = e instanceof Error ? e.message : String(e);
        if (keepPosition) {
            // The previous cards belong to the old request. Retry only the read, never the mutation.
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'small';
            retry.textContent = '重新加载';
            retry.onclick = () => {
                if (seq !== episodeReq)
                    return;
                retry.disabled = true;
                void loadEpisodes(scope, offset, query, { keepPosition: true });
            };
            stats.append(retry);
        }
    }
}
async function fetchMemGroupDetail(targetScope) {
    void loadEpisodes(targetScope);
    const seq = ++memUiState.groupReqSeq;
    const current = () => seq === memUiState.groupReqSeq && targetScope === memUiState.selectedGroupScope;
    const field = document.getElementById('memGroupSummaryInput');
    const save = document.getElementById('memSaveGroupSumBtn');
    const sameGroup = memUiState.groupDetail?.scope === targetScope;
    if (!sameGroup) {
        memUiState.groupDetail = null;
        if (field)
            field.value = field.defaultValue = '';
        renderMemFactsList();
    }
    if (field)
        field.disabled = true;
    if (save)
        save.disabled = true;
    const r = memUiState.overview;
    const groupNames = r?.groupNames || {};
    const scopeInp = document.getElementById('memV2FactScope');
    if (scopeInp)
        scopeInp.value = targetScope;
    const gid = normalizeMemGroupId(targetScope);
    const titleLabel = document.getElementById('memGroupTitleLabel');
    if (titleLabel) {
        titleLabel.textContent =
            targetScope === 'global' ? '🌐 全局共享记忆 (global)' : '👥 ' + formatMemScopeOption(gid, groupNames);
    }
    try {
        const det = await api(('/api/memory-v2/group-detail?scope=' +
            encodeURIComponent(targetScope)));
        if (!current())
            return;
        if (!det?.ok || det.scope !== targetScope)
            throw Error('group detail unavailable');
        memUiState.groupDetail = det;
        if (field && (!sameGroup || field.value === field.defaultValue)) {
            field.value = field.defaultValue = det.summary || '';
        }
        renderMemFactsList();
    }
    catch {
        if (!current())
            return;
        globalThis.noteFallback?.('memory-audit-wiki:fallback:fetchMemGroupDetail.api');
        showConsoleToast('群画像加载失败，请刷新后重试。');
    }
    finally {
        if (current() && memUiState.groupDetail?.scope === targetScope) {
            if (field)
                field.disabled = false;
            if (save)
                save.disabled = false;
        }
    }
    if (seq === memUiState.groupReqSeq && memUiState.animateNextGroup) {
        memUiState.animateNextGroup = false;
        animateMemPane(document.getElementById('memGroupDetailPane'), false);
    }
}
async function saveSelectedGroupSummary() {
    const field = document.getElementById('memGroupSummaryInput');
    const save = document.getElementById('memSaveGroupSumBtn');
    const scope = memUiState.selectedGroupScope;
    const detail = memUiState.groupDetail;
    if (!field || field.disabled || !save || save.disabled || !detail || detail.scope !== scope)
        return;
    const seq = memUiState.groupReqSeq;
    const summary = field.value.trim();
    if (summary.length > 400) {
        showConsoleToast('群画像摘要最多保存 400 个字符，请缩短后再保存。');
        return;
    }
    const current = () => seq === memUiState.groupReqSeq && scope === memUiState.selectedGroupScope;
    save.disabled = true;
    try {
        const r = await api('/api/memory-v2/group-summary', 'POST', { scope, summary });
        if (!current())
            return;
        if (!r?.ok)
            throw Error('save failed');
        detail.summary = summary;
        field.defaultValue = summary;
        showConsoleToast('✅ 已保存群画像摘要');
    }
    catch {
        if (current())
            showConsoleToast('群画像摘要保存失败，请重试。');
    }
    finally {
        if (current())
            save.disabled = false;
    }
}
document.getElementById('memGroupsRefreshBtn')?.addEventListener('click', () => void loadMemGroupTab());
document
    .getElementById('memSaveGroupSumBtn')
    ?.addEventListener('click', () => void saveSelectedGroupSummary());
