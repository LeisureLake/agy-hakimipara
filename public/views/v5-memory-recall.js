memNode('semAuxBackend')?.addEventListener('change', syncSemanticAuxVisibility);
memNode('semAuxEmbedBackend')?.addEventListener('change', syncSemanticAuxVisibility);
memNode('semAuxSaveBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const msg = memNode('semAuxStatusMsg');
    try {
        const payload = collectSemanticAuxFormPayload();
        const r = await api('/api/semantic-aux', 'POST', payload);
        if (r?.ok) {
            if (memNode('semAuxOpenaiKey'))
                memNode('semAuxOpenaiKey').value = '';
            if (memNode('semAuxEmbedKey'))
                memNode('semAuxEmbedKey').value = '';
            renderSemanticAuxStatus(r);
            const syncedTip = r.autoSynced?.embedded ? `（已自动补全 ${r.autoSynced.embedded} 条本地向量）` : '';
            showConsoleToast(`✅ 已保存语义增强配置${syncedTip}`);
            await loadSemanticAuxPanel();
        }
        else if (msg) {
            msg.textContent = '❌ ' + (r?.error || '保存失败');
            msg.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
memNode('semAuxTestBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const msg = memNode('semAuxStatusMsg');
    if (msg) {
        msg.textContent = '正在按当前表单配置测试模型与 Embedding 连通性…';
        msg.className = 'meta';
    }
    try {
        // 此页只验证表单中的主通道，完整备用链在小模型中枢测速。
        const r = await api('/api/semantic-aux/test', 'POST', {
            ...collectSemanticAuxFormPayload(),
            openaiFallbacks: [],
        });
        const chatPart = r?.chat?.ok
            ? `对话连通(${r.chat.model}, ${r.chat.latencyMs}ms)`
            : `对话失败(${r?.chat?.error || 'err'})`;
        const embPart = r?.embedding
            ? r.embedding.ok
                ? ` · 向量连通(${r.embedding.dim}维, ${r.embedding.latencyMs}ms)`
                : ` · 向量失败(${r.embedding.error})`
            : '';
        if (msg) {
            msg.textContent = (r?.ok ? '✅ ' : '❌ ') + chatPart + embPart;
            msg.className = r?.ok ? 'meta ok' : 'meta err';
        }
    }
    catch (err) {
        if (msg) {
            msg.textContent = '❌ ' + (err?.message ?? err);
            msg.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
async function runSemanticEmbeddingSync(btn, { rebuild = false } = {}) {
    if (!btn)
        return;
    btn.disabled = true;
    const msg = memNode('semAuxStatusMsg');
    if (msg) {
        msg.textContent = rebuild ? '正在全量重新生成全部事实向量…' : '正在批量补全缺失与异构旧模型向量…';
        msg.className = 'meta';
    }
    try {
        const r = await api('/api/semantic-aux/sync-embeddings', 'POST', {
            limit: rebuild ? 500 : 200,
            rebuild,
        });
        if (r?.ok) {
            renderSemanticAuxStatus(r);
            const upgTip = r.upgraded ? `（含升级旧向量 ${r.upgraded} 条）` : '';
            if (r.failed > 0 && r.lastError && msg) {
                msg.textContent = `⚠️ 已处理 ${r.processed || 0} 条，成功 ${r.embedded || 0} 条，失败 ${r.failed} 条：${r.lastError}`;
                msg.className = 'meta err';
            }
            showConsoleToast(r.failed > 0
                ? `⚠️ 成功 ${r.embedded || 0} 条，失败 ${r.failed} 条${r.lastError ? `：${r.lastError.slice(0, 60)}` : ''}`
                : `⚡ ${rebuild ? '全量重建' : '补全对齐'}完成：成功 ${r.embedded || 0} 条${upgTip}`);
        }
        else if (msg) {
            msg.textContent = '❌ ' + (r?.error || '向量同步失败');
            msg.className = 'meta err';
        }
    }
    finally {
        btn.disabled = false;
    }
}
memNode('semAuxSyncEmbedBtn')?.addEventListener('click', function () {
    void runSemanticEmbeddingSync(this, { rebuild: false });
});
memNode('semAuxRebuildEmbedBtn')?.addEventListener('click', function () {
    void runSemanticEmbeddingSync(this, { rebuild: true });
});
// ── 唤醒注入透视（RRF / MMR / TTL 实际送模记忆排查） ─────────────────────────
async function loadMemRecallsTab() {
    const listEl = memNode('memRecallsList');
    const cntBadge = memNode('memTabRecallsCnt');
    const scope = memNode('memRecallsScopeInput')?.value?.trim() || '';
    const seq = ++memRecallsReqSeq;
    if (listEl && (!listEl.children.length || listEl.querySelector?.('.mem-empty-hint'))) {
        listEl.innerHTML = '<div class="mem-empty-hint">正在加载最近唤醒记忆注入日志…</div>';
    }
    try {
        const q = new URLSearchParams({ limit: '40' });
        if (scope)
            q.set('scope', scope);
        const r = await api(`/api/memory-v2/recalls?${q.toString()}`);
        if (seq !== memRecallsReqSeq)
            return;
        const recalls = Array.isArray(r?.recalls) ? r.recalls : [];
        if (cntBadge)
            cntBadge.textContent = String(recalls.length);
        if (!listEl)
            return;
        if (!recalls.length) {
            patchHtmlIfChanged(listEl, '<div class="mem-empty-hint">暂无唤醒记忆注入记录（在发言模式下触发 QQ 回复并命长期记忆后自动写入）。</div>');
            return;
        }
        patchHtmlIfChanged(listEl, recalls
            .map((rec) => {
            const timeStr = rec.createdAt
                ? new Date(rec.createdAt).toLocaleString('zh-CN', { hour12: false })
                : '--';
            return (`<div style="padding:10px 12px;border-radius:10px;border:1px solid rgba(148,163,184,0.18);background:rgba(148,163,184,0.06);margin-bottom:8px">` +
                `<div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px">` +
                `<div><code>${esc(rec.scope || 'global')}</code>${rec.speakerId ? ` · 发言者 <code>${esc(rec.speakerId)}</code>` : ''} · <b>命中 ${rec.hitCount || 0} 项</b></div>` +
                `<span class="meta">${esc(timeStr)}</span>` +
                `</div>` +
                (rec.query
                    ? `<div class="meta" style="margin-top:4px">触发查询词：${esc(rec.query)}</div>`
                    : '') +
                `<pre style="margin:6px 0 0;padding:8px 10px;border-radius:8px;background:rgba(15,23,42,0.35);white-space:pre-wrap;font-size:12px;line-height:1.5">${esc(rec.preview || '')}</pre>` +
                `</div>`);
        })
            .join(''));
    }
    catch (err) {
        if (listEl)
            listEl.innerHTML = `<div class="mem-empty-hint">加载失败：${esc(err?.message ?? err)}</div>`;
    }
}
memNode('memRecallsRefreshBtn')?.addEventListener('click', () => void loadMemRecallsTab());
memNode('memRecallsScopeInput')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
        ev.preventDefault();
        void loadMemRecallsTab();
    }
});
// ── 4 阶段 Sleep 结构化 Wiki 知识页查看器 ───────────────────────────────────
let memWikiSelectedKey = '';
let memWikiPagesCache = [];
function renderMemWikiDetail(page) {
    const detailEl = memNode('memWikiDetail');
    if (!detailEl)
        return;
    if (!page) {
        detailEl.innerHTML =
            '<div class="mem-empty-hint">点击左侧任意人物或群组 Wiki 查看完整结构化 Markdown 知识页</div>';
        return;
    }
    const updatedStr = page.updatedAt
        ? new Date(page.updatedAt).toLocaleString('zh-CN', { hour12: false })
        : '--';
    const kindPill = page.kind === 'group'
        ? '<span class="pill g">群组知识页</span>'
        : page.kind === 'diary'
            ? '<span class="pill y">📔 每日纪要</span>'
            : '<span class="pill b">人物档案页</span>';
    detailEl.innerHTML =
        `<div style="padding:10px 12px">` +
            `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">` +
            `<div><strong>${esc(page.title || page.wikiKey)}</strong> ${kindPill} <code style="font-size:11px">${esc(page.scope || '')}</code></div>` +
            `<span class="meta">事实 ${Number(page.factCount) || 0} 条 · 更新于 ${esc(updatedStr)}</span>` +
            `</div>` +
            `<pre style="margin:0;padding:12px 14px;border-radius:10px;background:var(--surface-sunken,rgba(15,23,42,0.28));white-space:pre-wrap;word-break:break-word;font-size:12.5px;line-height:1.62">${esc(page.markdown || '（暂无正文）')}</pre>` +
            `</div>`;
}
async function loadMemWikiTab({ rebuild = false } = {}) {
    const listEl = memNode('memWikiList');
    const cntBadge = memNode('memTabWikiCnt');
    const wmBar = memNode('memWikiWatermarksBar');
    const kind = memNode('memWikiKindSelect')?.value?.trim() || '';
    const scopeFilter = memNode('memWikiScopeInput')?.value?.trim() || '';
    if (listEl && (rebuild || !listEl.children.length || listEl.querySelector?.('.mem-empty-hint'))) {
        listEl.innerHTML = `<div class="mem-empty-hint">${rebuild ? '🔨 正在重跑 Wiki 汇编并加载…' : '正在加载结构化 Wiki 知识页…'}</div>`;
    }
    try {
        const q = new URLSearchParams({ limit: '80' });
        if (kind)
            q.set('kind', kind);
        if (rebuild)
            q.set('rebuild', '1');
        const r = await api(`/api/memory-v2/wiki?${q.toString()}`);
        let pages = Array.isArray(r?.pages) ? r.pages : [];
        const wms = Array.isArray(r?.watermarks) ? r.watermarks : [];
        if (wmBar) {
            wmBar.innerHTML = wms.length
                ? '🌊 Sleep 增量水位游标：' +
                    wms
                        .slice(0, 6)
                        .map((w) => `<span class="pill" style="margin:1px 3px;font-size:11px">${esc(w.scope)} → #${w.lastEventId}${w.pendingEvents > 0 ? ` (待消化 ${w.pendingEvents})` : ''}</span>`)
                        .join('')
                : '🌊 Sleep 增量水位游标：尚未生成（执行一次带语义模型的夜间 Sleep 后自动记录各群/私聊已归纳水位）';
        }
        if (cntBadge && !kind && !scopeFilter)
            cntBadge.textContent = String(pages.length);
        if (scopeFilter) {
            const kw = scopeFilter.toLowerCase();
            pages = pages.filter((p) => String(p.title || '')
                .toLowerCase()
                .includes(kw) ||
                String(p.scope || '')
                    .toLowerCase()
                    .includes(kw) ||
                String(p.markdown || '')
                    .toLowerCase()
                    .includes(kw) ||
                String(p.wikiKey || '')
                    .toLowerCase()
                    .includes(kw));
        }
        memWikiPagesCache = pages;
        if (!listEl)
            return;
        if (!pages.length) {
            listEl.innerHTML =
                '<div class="mem-empty-hint">暂无 Wiki 知识页，点击右上角「🔨 立即重建 Wiki」或「🌙 Sleep 整理」即可从现有记忆自动汇编生成。</div>';
            renderMemWikiDetail(null);
            return;
        }
        if (!pages.some((p) => p.wikiKey === memWikiSelectedKey)) {
            memWikiSelectedKey = pages[0].wikiKey;
        }
        listEl.innerHTML = pages
            .map((p) => {
            const active = p.wikiKey === memWikiSelectedKey;
            const badge = p.kind === 'group' ? '群组' : p.kind === 'diary' ? '📔 日记' : '人物';
            const tStr = p.updatedAt ? new Date(p.updatedAt).toLocaleDateString('zh-CN') : '';
            return (`<button type="button" class="mem-member-item${active ? ' is-active is-selected' : ''}" data-wiki-key="${esc(p.wikiKey)}" style="text-align:left;width:100%">` +
                `<div style="flex:1;min-width:0">` +
                `<div style="display:flex;justify-content:space-between;gap:6px;align-items:center"><strong>${esc(p.title || p.wikiKey)}</strong><span class="pill" style="font-size:11px">${badge}</span></div>` +
                `<div class="meta" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.scope || '')} · ${Number(p.factCount) || 0} 条事实 · ${esc(tStr)}</div>` +
                `</div></button>`);
        })
            .join('');
        listEl.querySelectorAll('[data-wiki-key]').forEach((btn) => {
            btn.addEventListener('click', () => {
                memWikiSelectedKey = btn.dataset.wikiKey;
                listEl.querySelectorAll('[data-wiki-key]').forEach((b) => {
                    const on = b.dataset.wikiKey === memWikiSelectedKey;
                    b.classList.toggle('is-active', on);
                    b.classList.toggle('is-selected', on);
                });
                const chosen = memWikiPagesCache.find((x) => x.wikiKey === memWikiSelectedKey) || null;
                renderMemWikiDetail(chosen);
            });
        });
        renderMemWikiDetail(pages.find((x) => x.wikiKey === memWikiSelectedKey) || pages[0]);
        if (rebuild)
            showConsoleToast(`📚 已完成结构化 Wiki 重建（共 ${pages.length} 页）`);
    }
    catch (err) {
        if (listEl)
            listEl.innerHTML = `<div class="mem-empty-hint">Wiki 加载失败：${esc(err?.message ?? err)}</div>`;
    }
}
memNode('memWikiRefreshBtn')?.addEventListener('click', () => void loadMemWikiTab({ rebuild: false }));
memNode('memWikiRebuildBtn')?.addEventListener('click', () => void loadMemWikiTab({ rebuild: true }));
memNode('memWikiKindSelect')?.addEventListener('change', () => void loadMemWikiTab({ rebuild: false }));
memNode('memWikiScopeInput')?.addEventListener('input', () => void loadMemWikiTab({ rebuild: false }));
// ── 记忆提炼死信队列（DLQ 可视化重放与丢弃） ─────────────────────────────────
async function loadMemDlqTab() {
    const listEl = memNode('memDlqList');
    const sumEl = memNode('memDlqStatsSummary');
    const cntBadge = memNode('memTabDlqCnt');
    const status = memNode('memDlqStatusSelect')?.value || 'pending';
    if (listEl && (!listEl.children.length || listEl.querySelector?.('.mem-empty-hint'))) {
        listEl.innerHTML = '<div class="mem-empty-hint">正在加载记忆死信队列…</div>';
    }
    try {
        const r = await api(`/api/memory-v2/dlq?status=${encodeURIComponent(status)}&limit=60`);
        const stats = r?.stats || {};
        const items = Array.isArray(r?.items) ? r.items : [];
        const pendingNum = Number(stats.pending) || 0;
        if (cntBadge) {
            cntBadge.textContent = String(pendingNum);
            cntBadge.classList.toggle('is-warn', pendingNum > 0);
        }
        if (sumEl) {
            sumEl.textContent = `待重放 ${pendingNum} · 已恢复 ${Number(stats.replayed) || 0} · 超限 ${Number(stats.failed) || 0} · 已丢弃 ${Number(stats.discarded) || 0}`;
        }
        const replayAllBtn = memNode('memDlqReplayAllBtn');
        if (replayAllBtn)
            replayAllBtn.disabled = pendingNum === 0;
        if (!listEl)
            return;
        if (!items.length) {
            listEl.innerHTML = `<div class="mem-empty-hint">当前筛选状态（${esc(status)}）下没有死信记录，记忆提炼链路健康无积压。</div>`;
            return;
        }
        withPreservedScroll(listEl, () => {
            listEl.innerHTML = items
                .map((it) => {
                const cTime = it.createdAt
                    ? new Date(it.createdAt).toLocaleString('zh-CN', { hour12: false })
                    : '--';
                const evCount = Array.isArray(it.payload?.events) ? it.payload.events.length : 0;
                const pillCls = it.status === 'replayed' ? 'g' : it.status === 'pending' ? 'b' : 'r';
                const canReplay = it.status === 'pending' || it.status === 'failed';
                const canDiscard = it.status === 'pending' || it.status === 'failed';
                return (`<div style="padding:10px 12px;border-radius:10px;border:1px solid rgba(148,163,184,0.2);background:rgba(148,163,184,0.06);margin-bottom:8px">` +
                    `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">` +
                    `<div><strong>#${Number(it.id) || 0}</strong> <code>${esc(it.taskType || '')}</code> · 作用域 <code>${esc(it.scope || 'global')}</code>${evCount ? ` · 含 ${evCount} 条事件上下文` : ''} <span class="pill ${pillCls}">${esc(it.status)}</span></div>` +
                    `<div class="row" style="gap:6px;align-items:center">` +
                    `<span class="meta">重试 ${Number(it.retryCount) || 0}/${Number(it.maxRetries) || 3} · ${esc(cTime)}</span>` +
                    (canReplay
                        ? `<button type="button" class="small primary" data-dlq-replay="${Number(it.id)}">▶ 重放</button>`
                        : '') +
                    (canDiscard
                        ? `<button type="button" class="small" data-dlq-discard="${Number(it.id)}">丢弃</button>`
                        : '') +
                    `</div></div>` +
                    (it.errorMessage
                        ? `<div class="meta err" style="margin-top:5px">失败原因：${esc(it.errorMessage)}</div>`
                        : '') +
                    `</div>`);
            })
                .join('');
        });
        listEl.querySelectorAll('[data-dlq-replay]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const id = Number(btn.dataset.dlqReplay);
                btn.disabled = true;
                btn.textContent = '重放中…';
                try {
                    const res = await api('/api/memory-v2/dlq-replay', 'POST', { id });
                    if (res?.ok) {
                        showConsoleToast(`✅ 死信任务 #${id} 已成功重放并写回记忆库`);
                        void loadMemDlqTab();
                        void refreshSqliteMemoryOverview();
                    }
                    else {
                        showConsoleToast('❌ 重放失败：' + (res?.error || '上游仍不可用'));
                        void loadMemDlqTab();
                    }
                }
                finally {
                    btn.disabled = false;
                }
            });
        });
        listEl.querySelectorAll('[data-dlq-discard]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const id = Number(btn.dataset.dlqDiscard);
                btn.disabled = true;
                try {
                    const res = await api('/api/memory-v2/dlq-discard', 'POST', { id });
                    if (res?.ok) {
                        showConsoleToast(`🗑️ 已丢弃死信记录 #${id}`);
                        void loadMemDlqTab();
                        void refreshSqliteMemoryOverview();
                    }
                }
                finally {
                    btn.disabled = false;
                }
            });
        });
    }
    catch (err) {
        if (listEl)
            listEl.innerHTML = `<div class="mem-empty-hint">死信队列加载失败：${esc(err?.message ?? err)}</div>`;
    }
}
memNode('memDlqRefreshBtn')?.addEventListener('click', () => void loadMemDlqTab());
memNode('memDlqStatusSelect')?.addEventListener('change', () => void loadMemDlqTab());
memNode('memDlqReplayAllBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const orig = this.textContent;
    this.textContent = '⚡ 正在批量重放…';
    try {
        const r = await api('/api/memory-v2/dlq-replay', 'POST', { all: true });
        if (r?.ok) {
            showConsoleToast(`✅ 批量重放完成：恢复 ${r.replayed || 0} 条${r.failed ? `，仍有 ${r.failed} 条失败` : ''}`);
            await loadMemDlqTab();
            void refreshSqliteMemoryOverview();
        }
        else {
            showConsoleToast('❌ 批量重放失败：' + (r?.error || '未知错误'));
        }
    }
    finally {
        this.textContent = orig;
        this.disabled = false;
    }
});
