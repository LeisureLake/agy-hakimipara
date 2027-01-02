const studioOutfitAction = {
    label: '👗 扒衣',
    endpoint: '/api/ref-images/extract-outfit',
};
function studioNode(id) {
    return document.getElementById(id);
}
// ── 跨端共享记忆账本、上下文定量守卫、扩展状态表、分片图片拉取与 AGY 自拍画室控制器 (public/views/studio-and-shared-ops.js) ──
// ── 跨端共享记忆账本控制器 ────────────────────────────────────────────────
function fillSharedMemoryForm(cfg) {
    if (!cfg || typeof cfg !== 'object')
        return;
    studioNode('smEnabled').checked = cfg.enabled !== false;
    studioNode('smInjectOwner').checked = cfg.injectOwnerPrivate !== false;
    studioNode('smInjectGroup').checked = cfg.injectGroupPublic !== false;
    studioNode('smAllowCatWrite').checked = cfg.allowCatWritePublic !== false;
    studioNode('smInjectMax').value = String(cfg.promptInjectMax ?? 12);
    smFormInitialized = true;
}
const smFilterScopes = {
    all: { label: '全部' },
    owner: { label: '主人私密', visibility: 'owner' },
    public: { label: '公开日常', visibility: 'public' },
    group_fun: { label: '群聊见闻', category: 'group_fun' },
    qzone: { label: '空间见闻', category: 'qzone' },
};
// 旧 Bridge 会忽略未知分类，尤其不能把空间清空请求发给旧的通用清空接口。
function smAdminPath(action, category) {
    return `/api/shared-memory/admin/${category === 'qzone' ? 'qzone/' : ''}${action}`;
}
async function refreshSharedMemory({ fillForm = false } = {}) {
    const box = studioNode('smEntryList');
    if (!box)
        return;
    const reqFilter = smCurrentFilter;
    const seq = ++smListReqSeq;
    try {
        const { visibility, category } = smFilterScopes[reqFilter];
        const q = new URLSearchParams();
        if (visibility)
            q.set('visibility', visibility);
        if (category)
            q.set('category', category);
        q.set('limit', '100');
        const r = (await api(smAdminPath('list', category) + '?' + q.toString()));
        if (seq !== smListReqSeq || reqFilter !== smCurrentFilter)
            return;
        if (!r || !r.ok) {
            box.innerHTML = `<span class="meta err">读取失败：${esc(r?.error || '未知错误')}</span>`;
            return;
        }
        if (fillForm && r.config)
            fillSharedMemoryForm(r.config);
        const items = Array.isArray(r.items) ? r.items : [];
        if (!items.length) {
            box.innerHTML =
                '<div class="empty-state"><strong>暂无匹配的跨端共享记忆</strong><p>你可以在上方手动添加，或直接在桌面客户端对 AI 说「帮我记进哈基米共享记忆：…」。</p></div>';
            return;
        }
        const catMap = {
            preference: '❤️ 偏好约定',
            event: '📅 近期动态',
            note: '📌 备忘笔记',
            group_fun: '🐾 群聊见闻',
            qzone: '✨ 空间见闻',
        };
        const frag = typeof document.createDocumentFragment === 'function' ? document.createDocumentFragment() : box;
        if (frag === box)
            box.replaceChildren();
        for (const it of items) {
            const row = document.createElement('div');
            row.className = 'sm-entry-item' + (it.pinned ? ' is-pinned' : '');
            const left = document.createElement('div');
            left.style.flex = '1';
            left.style.minWidth = '220px';
            const badges = document.createElement('div');
            badges.style.display = 'flex';
            badges.style.gap = '6px';
            badges.style.flexWrap = 'wrap';
            badges.style.alignItems = 'center';
            badges.style.marginBottom = '4px';
            const visPill = document.createElement('span');
            visPill.className = 'pill ' + (it.visibility === 'owner' ? 'r' : 'g');
            visPill.textContent = it.visibility === 'owner' ? '🔒 主人私密' : '🌐 公开日常';
            badges.appendChild(visPill);
            const catPill = document.createElement('span');
            catPill.className = 'pill b';
            catPill.textContent = catMap[it.category] || '📌 记忆';
            badges.appendChild(catPill);
            if (it.pinned) {
                const pinPill = document.createElement('span');
                pinPill.className = 'pill y';
                pinPill.textContent = '📌 置顶常驻';
                badges.appendChild(pinPill);
            }
            const srcMeta = document.createElement('span');
            srcMeta.className = 'meta';
            const timeStr = it.updatedAt ? new Date(it.updatedAt).toLocaleString('zh-CN', { hour12: false }) : '';
            srcMeta.textContent = `来源: ${it.source || 'desktop'}${timeStr ? ' · ' + timeStr : ''}`;
            badges.appendChild(srcMeta);
            const contentDiv = document.createElement('div');
            contentDiv.textContent = it.content;
            left.append(badges, contentDiv);
            const actions = document.createElement('div');
            actions.className = 'row';
            actions.style.gap = '6px';
            const pinBtn = document.createElement('button');
            pinBtn.type = 'button';
            pinBtn.className = 'small';
            pinBtn.textContent = it.pinned ? '取消置顶' : '置顶';
            pinBtn.addEventListener('click', async () => {
                await api('/api/shared-memory/admin/update', 'POST', { id: it.id, pinned: !it.pinned });
                await refreshSharedMemory();
            });
            const visBtn = document.createElement('button');
            visBtn.type = 'button';
            visBtn.className = 'small';
            visBtn.textContent = it.visibility === 'owner' ? '转为公开' : '设为主人私密';
            visBtn.addEventListener('click', async () => {
                const nextV = it.visibility === 'owner' ? 'public' : 'owner';
                const resUp = await api('/api/shared-memory/admin/update', 'POST', { id: it.id, visibility: nextV });
                if (!resUp.ok)
                    showConsoleToast('❌ ' + (resUp.error || '修改失败'));
                await refreshSharedMemory();
            });
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'small is-subtle-danger';
            delBtn.textContent = '删除';
            delBtn.addEventListener('click', async () => {
                await api('/api/shared-memory/admin/delete', 'POST', { id: it.id });
                await refreshSharedMemory();
            });
            actions.append(pinBtn, visBtn, delBtn);
            row.append(left, actions);
            frag.appendChild(row);
        }
        if (frag !== box) {
            withPreservedScroll(box, () => {
                box.replaceChildren(frag);
            });
        }
    }
    catch (err) {
        if (seq !== smListReqSeq || reqFilter !== smCurrentFilter)
            return;
        box.innerHTML = `<span class="meta err">加载失败：${esc(err?.message ?? err)}</span>`;
    }
}
studioNode('smSaveCfgBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const msgEl = studioNode('smCfgMsg');
    msgEl.textContent = '保存中…';
    msgEl.className = 'meta';
    try {
        const payload = {
            enabled: studioNode('smEnabled').checked,
            injectOwnerPrivate: studioNode('smInjectOwner').checked,
            injectGroupPublic: studioNode('smInjectGroup').checked,
            allowCatWritePublic: studioNode('smAllowCatWrite').checked,
            promptInjectMax: Number(studioNode('smInjectMax').value ?? 12),
        };
        const r = await api('/api/shared-memory/admin/config', 'POST', { config: payload });
        if (r.ok) {
            fillSharedMemoryForm(r.config);
            msgEl.textContent = '✅ 已保存并立即生效';
            msgEl.className = 'meta ok';
            showConsoleToast('已保存跨端共享记忆设置');
        }
        else {
            msgEl.textContent = '❌ ' + (r.error || '保存失败');
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
studioNode('smAddBtn')?.addEventListener('click', async function () {
    const inputEl = studioNode('smNewContent');
    const content = inputEl.value.trim();
    if (!content) {
        showConsoleToast('请先输入要记住的内容');
        return;
    }
    this.disabled = true;
    try {
        const category = studioNode('smNewCat').value;
        const r = await api(smAdminPath('upsert', category), 'POST', {
            content,
            visibility: studioNode('smNewVis').value,
            category,
            pinned: studioNode('smNewPinned').checked,
            source: 'console',
        });
        if (r.ok) {
            inputEl.value = '';
            studioNode('smNewPinned').checked = false;
            showConsoleToast(r.downgradedToOwner
                ? '⚠️ 检测到敏感路径/凭据特征，已自动保护性存入「🔒主人私密」层'
                : '✅ 已写入跨端共享记忆');
            await refreshSharedMemory();
        }
        else {
            showConsoleToast('❌ ' + (r.error || '写入失败'));
        }
    }
    finally {
        this.disabled = false;
    }
});
studioNode('smNewContent')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        studioNode('smAddBtn')?.click();
    }
});
document.querySelectorAll('#smFilterTabs [data-sm-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
        smCurrentFilter = btn.dataset.smFilter || 'all';
        document.querySelectorAll('#smFilterTabs [data-sm-filter]').forEach((b) => {
            b.classList.toggle('active', b === btn);
        });
        void refreshSharedMemory();
    });
});
studioNode('smRefreshBtn')?.addEventListener('click', () => void refreshSharedMemory({ fillForm: false }));
studioNode('smClearBtn')?.addEventListener('click', async () => {
    if (!Object.hasOwn(smFilterScopes, smCurrentFilter))
        return;
    const { label, visibility = 'all', category = 'all' } = smFilterScopes[smCurrentFilter];
    if (!(await uiConfirm(`确定要清空「${label}」跨端共享记忆吗？`)))
        return;
    const r = await api(smAdminPath('clear', category), 'POST', { visibility, category });
    if (r.ok) {
        showConsoleToast(`已清空 ${r.removedCount || 0} 条共享记忆`);
        await refreshSharedMemory();
    }
    else
        showConsoleToast(r.error || '清空失败');
});
let __cgAutoSaveTimer = null;
async function saveContextGuardFromUi({ silentToast = false } = {}) {
    const saveBtn = studioNode('cgSaveBtn');
    if (saveBtn)
        saveBtn.disabled = true;
    const msgEl = studioNode('cgStatusMsg');
    if (msgEl) {
        msgEl.textContent = silentToast ? '自动保存中…' : '保存中…';
        msgEl.className = 'meta';
    }
    try {
        const rawIdle = String(studioNode('cgIdleMinutes')?.value ?? '').trim();
        const rawCarry = String(studioNode('cgCarryover')?.value ?? '').trim();
        const rawPrivCarry = String(studioNode('cgPrivCarryover')?.value ?? '').trim();
        const payload = {
            enabled: Boolean(studioNode('cgEnabled')?.checked),
            qqGroupsOnly: Boolean(studioNode('cgQQGroupsOnly')?.checked),
            warmGroupGrace: Boolean(studioNode('cgWarmGroup')?.checked),
            coldGroupRotation: Boolean(studioNode('cgColdGroup')?.checked),
            maxContextTokens: Number(studioNode('cgMaxTokens')?.value) || 80000,
            maxTurnsPerConv: Number(studioNode('cgMaxTurns')?.value) || 25,
            idleResetMinutes: rawIdle === '' ? 30 : Number(rawIdle),
            carryoverMessages: rawCarry === '' ? 14 : Number(rawCarry),
            privateOverride: {
                enabled: Boolean(studioNode('cgPrivateEnabled')?.checked),
                maxContextTokens: Number(studioNode('cgPrivMaxTokens')?.value) || 120000,
                maxTurnsPerConv: Number(studioNode('cgPrivMaxTurns')?.value) || 35,
                carryoverMessages: rawPrivCarry === '' ? 16 : Number(rawPrivCarry),
                compressMode: studioNode('cgPrivCompressMode')?.value || 'auto',
            },
        };
        const r = await api('/api/context-guard', 'POST', { contextGuard: payload });
        if (r && r.ok && r.contextGuard) {
            fillContextGuardForm(r.contextGuard);
            if (msgEl) {
                msgEl.textContent = `✅ 已自动保存并生效（上限 ${fmtCtxTokens(r.contextGuard.maxContextTokens)} / ${r.contextGuard.maxTurnsPerConv} 轮 / 空闲 ${r.contextGuard.idleResetMinutes}m 防暴击）`;
                msgEl.className = 'meta ok';
            }
            if (typeof window !== 'undefined' && window.__lgAppleMotion?.showAutoSaveWhisper) {
                window.__lgAppleMotion.showAutoSaveWhisper('section-social-v2');
            }
            if (!silentToast && typeof showConsoleToast === 'function') {
                showConsoleToast('已保存上下文定量换新护栏');
            }
            if (typeof refreshSessions === 'function')
                await refreshSessions();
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
studioNode('cgSaveBtn')?.addEventListener('click', function () {
    if (__cgAutoSaveTimer) {
        clearTimeout(__cgAutoSaveTimer);
        __cgAutoSaveTimer = null;
    }
    void saveContextGuardFromUi({ silentToast: false });
});
studioNode('cgEditPanel')?.addEventListener('change', function (ev) {
    if (typeof window !== 'undefined' && (window.__cgHydratingForm || window.__v2HydratingForm))
        return;
    const t = ev?.target;
    if (!t || !t.matches || !t.matches('input,select,textarea'))
        return;
    if (t.classList?.contains('cg-inline-num-input'))
        return;
    if (__cgAutoSaveTimer)
        clearTimeout(__cgAutoSaveTimer);
    __cgAutoSaveTimer = setTimeout(() => {
        __cgAutoSaveTimer = null;
        void saveContextGuardFromUi({ silentToast: true });
    }, 280);
});
studioNode('cgCompactAllBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const msgEl = studioNode('cgStatusMsg');
    msgEl.textContent = '正在归档旧长上下文…';
    msgEl.className = 'meta';
    try {
        const r = await api('/api/context-guard/compact', 'POST', { all: true });
        if (r.ok) {
            const totalFreed = (r.compacted || []).reduce((acc, x) => acc + (Number(x.prevTokens) || 0), 0);
            msgEl.textContent =
                r.compactedCount > 0
                    ? `🧹 已无损瘦身 ${r.compactedCount} 个会话，合计释放 ${fmtCtxTokens(totalFreed)} 历史上下文（记忆与角色卡完整保留）`
                    : '✨ 所有会话当前均已是干净轻量状态，无需瘦身';
            msgEl.className = 'meta ok';
            showConsoleToast(msgEl.textContent);
            await refreshSessions();
        }
        else {
            msgEl.textContent = '❌ ' + (r.error || '执行失败');
            msgEl.className = 'meta err';
        }
    }
    catch (err) {
        msgEl.textContent = '❌ ' + (err?.message ?? err);
        msgEl.className = 'meta err';
    }
    finally {
        this.disabled = false;
    }
});
// ── 官方交流反馈群弹窗与一键复制群号 ────────────────────────────────────────
(function initFeedbackChannelModal() {
    const FEEDBACK_GROUP_ID = '1139415109';
    const overlay = studioNode('feedbackModalOverlay');
    const openModal = () => {
        if (!overlay)
            return;
        overlay.classList.add('open');
    };
    const closeModal = () => {
        if (!overlay)
            return;
        overlay.classList.remove('open');
    };
    const copyGroupId = async (btn) => {
        let copied = false;
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(FEEDBACK_GROUP_ID);
                copied = true;
            }
        }
        catch {
            globalThis.noteFallback?.('studio-and-shared-ops:write:copyGroupId.writeText');
        }
        if (!copied) {
            try {
                const ta = document.createElement('textarea');
                ta.value = FEEDBACK_GROUP_ID;
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                copied = document.execCommand('copy');
                ta.remove();
            }
            catch {
                globalThis.noteFallback?.('studio-and-shared-ops:cleanup:copyGroupId.remove');
            }
        }
        if (typeof showConsoleToast === 'function') {
            showConsoleToast(copied ? `📋 已复制官方交流群号：${FEEDBACK_GROUP_ID}` : `请手动复制 QQ 群号：${FEEDBACK_GROUP_ID}`);
        }
        if (btn && copied) {
            const orig = btn.textContent;
            btn.textContent = '✅ 已复制群号';
            setTimeout(() => {
                btn.textContent = orig;
            }, 1800);
        }
    };
    studioNode('openFeedbackBtn')?.addEventListener('click', openModal);
    studioNode('openFeedbackFromCardBtn')?.addEventListener('click', openModal);
    studioNode('feedbackQrThumbBtn')?.addEventListener('click', openModal);
    studioNode('footerFeedbackBtn')?.addEventListener('click', openModal);
    studioNode('feedbackCloseBtn')?.addEventListener('click', closeModal);
    overlay?.addEventListener('click', (ev) => {
        if (ev.target === overlay)
            closeModal();
    });
    studioNode('copyFeedbackGroupCardBtn')?.addEventListener('click', function () {
        void copyGroupId(this);
    });
    studioNode('copyFeedbackGroupModalBtn')?.addEventListener('click', function () {
        void copyGroupId(this);
    });
    // 浅色二维码零脚本轻量兜底：若 /feedback-qq-qr-light.jpg 加载异常，直接回退同源 /feedback-qq-qr.jpg（无需维护 1467 行 Base64 脚本）
    const fallbackLightQrImg = (img) => {
        if (!img || img.dataset.qrFallbackApplied === '1')
            return;
        img.dataset.qrFallbackApplied = '1';
        img.src = '/feedback-qq-qr.jpg';
    };
    document.querySelectorAll('img.feedback-qr-img.is-light').forEach((img) => {
        img.addEventListener('error', () => fallbackLightQrImg(img), { once: true });
        if (img.complete && img.naturalWidth === 0)
            fallbackLightQrImg(img);
    });
})();
// ── 全量表情可视化管理面板 (Issue #9) ─────────────────────────────────────────
function buildStickerImageSrc(id) {
    const sidecarObj = typeof window !== 'undefined' ? window.__CAT_SIDECAR__ || null : null;
    const token = (sidecarObj && sidecarObj.consoleToken) ||
        (typeof safeStorageGet === 'function' ? safeStorageGet('consoleToken') : '') ||
        '';
    const q = new URLSearchParams({ id: String(id || '') });
    if (token)
        q.set('token', token);
    return `/api/stickers/image?${q.toString()}`;
}
const stickerImageInflightMap = new Map();
const refImageInflightMap = new Map();
async function fetchChunkedImageDataUrl(baseUrl, { concurrency = 3 } = {}) {
    const r = (await api(baseUrl));
    if (!r || !r.ok)
        return r || { ok: false };
    if (typeof r.dataUrl === 'string' && r.dataUrl)
        return r;
    const total = Number(r.totalChunks) || 0;
    if (!r.chunked || total <= 0)
        return r;
    const parts = new Array(total);
    const sep = baseUrl.includes('?') ? '&' : '?';
    let nextIdx = 0;
    let failedErr = null;
    const workerCount = Math.min(Math.max(1, Number(concurrency) || 3), total);
    const runWorker = async () => {
        while (!failedErr) {
            const idx = nextIdx;
            nextIdx += 1;
            if (idx >= total)
                break;
            const cr = (await api(`${baseUrl}${sep}chunk=${idx}`));
            if (!cr || !cr.ok || typeof cr.data !== 'string') {
                failedErr = new Error(cr?.error || `图片分块 #${idx} 拉取失败`);
                break;
            }
            parts[idx] = cr.data;
        }
    };
    const workers = [];
    for (let w = 0; w < workerCount; w += 1)
        workers.push(runWorker());
    await Promise.all(workers);
    if (failedErr)
        throw failedErr;
    const mime = r.mimeType || 'image/png';
    return {
        ...r,
        dataUrl: `data:${mime};base64,${parts.join('')}`,
    };
}
if (typeof window !== 'undefined') {
    window.__catFetchChunkedImageDataUrl = fetchChunkedImageDataUrl;
}
// ── AGY 生图工作室：四分类参考库、主角自设图与工作室设置 ───────────────────────
function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
        reader.readAsDataURL(file);
    });
}
function syncRefCatTabUi() {
    document.querySelectorAll('#refImageCatTabs [data-ref-cat]').forEach((btn) => {
        const on = btn.dataset.refCat === refImageCurrentFilterCat;
        btn.classList.toggle('primary', on);
    });
}
function renderRefImages(items, stats = {}) {
    const grid = studioNode('refImageGrid');
    const statsEl = studioNode('refImageStats');
    const allItems = Array.isArray(items) ? items : [];
    refImageLastPayload = {
        items: allItems,
        total: stats.total ?? allItems.length,
        enabledCount: stats.enabledCount ?? 0,
    };
    const selfItem = allItems.find((x) => x.isSelf === true);
    if (statsEl) {
        const total = Number(stats.total ?? allItems.length) || 0;
        const enabledCount = Number(stats.enabledCount ?? 0) || 0;
        statsEl.textContent = `共 ${total} 张 · 已启用 ${enabledCount}${selfItem ? ` · ⭐ 主角：${selfItem.name}` : ' · 主角：默认内置形象'}`;
    }
    syncRefCatTabUi();
    if (!grid)
        return;
    const list = refImageCurrentFilterCat === 'all'
        ? allItems
        : allItems.filter((x) => (x.category || 'character') === refImageCurrentFilterCat);
    if (!list.length) {
        grid.__refGridSig = '';
        patchHtmlIfChanged(grid, `<div class="ref-img-empty-span">${renderAppleEmptyState({ icon: 'photo', title: allItems.length ? '当前分类下暂无参考图' : '暂无本地画图参考图', hint: allItems.length ? '' : '在上方选图并填写触发标签即可启用自动参考', compact: false })}</div>`);
        return;
    }
    const nextSig = `${refImageCurrentFilterCat}::` +
        list
            .map((x) => [
            x.id,
            x.name,
            x.category,
            x.enabled !== false ? 1 : 0,
            x.missing ? 1 : 0,
            x.isSelf ? 1 : 0,
            Array.isArray(x.tags) ? x.tags.join('|') : '',
            x.note || '',
            x.bytes || 0,
        ].join('\x1f'))
            .join('\x1e');
    if (grid.__refGridSig === nextSig && grid.children.length === list.length)
        return;
    const prevTop = grid.scrollTop;
    const frag = document.createDocumentFragment();
    for (const item of list) {
        const card = document.createElement('div');
        const isOff = item.enabled === false || item.missing === true;
        const isSelf = item.isSelf === true;
        card.className = `ref-img-card${isSelf ? ' is-self' : ''}${isOff ? ' is-off' : ''}`;
        const head = document.createElement('div');
        head.className = 'ref-img-head';
        const nameEl = document.createElement('strong');
        nameEl.className = 'ref-img-title';
        nameEl.title = item.name || item.id;
        nameEl.textContent = item.name || item.id;
        const badgeWrap = document.createElement('div');
        badgeWrap.className = 'ref-img-badges';
        if (isSelf) {
            const selfBadge = document.createElement('span');
            selfBadge.className = 'pill b ref-img-pill';
            selfBadge.textContent = '⭐ 本人';
            badgeWrap.appendChild(selfBadge);
        }
        const badge = document.createElement('span');
        badge.className = `pill ref-img-pill ${item.missing ? 'r' : item.enabled !== false ? 'g' : ''}`.trim();
        badge.textContent = item.missing ? '缺失' : item.enabled !== false ? '启用' : '停用';
        badgeWrap.appendChild(badge);
        head.append(nameEl, badgeWrap);
        const catLine = document.createElement('div');
        catLine.className = 'meta ref-img-cat';
        catLine.textContent = REF_CAT_LABEL_MAP[item.category || 'character'] || '🧑 人物';
        const imgBox = document.createElement('div');
        imgBox.className = 'ref-img-thumb-well';
        const img = document.createElement('img');
        img.className = 'ref-img-thumb';
        img.loading = 'lazy';
        img.alt = item.name || item.id;
        attachRefImageThumb(img, item.id);
        imgBox.appendChild(img);
        const tagsEl = document.createElement('div');
        tagsEl.className = 'meta ref-img-tags';
        const tagsStr = Array.isArray(item.tags) && item.tags.length ? item.tags.join(', ') : '未设触发标签';
        tagsEl.title = `标签：${tagsStr}`;
        tagsEl.textContent = `🏷️ ${tagsStr}`;
        const noteEl = document.createElement('div');
        noteEl.className = 'meta ref-img-note';
        noteEl.title = item.note || '';
        noteEl.textContent = item.note
            ? `📝 ${item.note}`
            : `ID: ${item.id} · ${Math.max(1, Math.round((Number(item.bytes) || 0) / 1024))}KB`;
        const ops = createStudioActions(item, isSelf);
        card.append(head, catLine, imgBox, tagsEl, noteEl, ops);
        frag.appendChild(card);
    }
    grid.__appleHtmlSig = '';
    grid.__refGridSig = nextSig;
    withPreservedScroll(grid, () => {
        grid.replaceChildren(frag);
    });
    if (prevTop > 0 && grid.scrollTop !== prevTop)
        grid.scrollTop = prevTop;
}
function syncStudioProviderUi() {
    const prov = studioNode('studioProvider')?.value || 'agy-native';
    const row = studioNode('studioOpenAiFields');
    if (row)
        row.hidden = prov !== 'openai-compat' && !studioNode('studioFallbackApi')?.checked;
    const vertexBox = studioNode('studioVertexFields');
    if (vertexBox)
        vertexBox.hidden = prov !== 'vertex-gemini';
    const comfyBox = studioNode('studioComfyUiFields');
    if (comfyBox)
        comfyBox.hidden = prov !== 'comfyui';
}
function applyStudioProvider(c) {
    const provEl = studioNode('studioProvider');
    if (provEl)
        provEl.value = c.provider || 'agy-native';
    const background = studioNode('studioBackgroundDrawing');
    // Refreshing the reference library also reloads settings. Keep pending edits.
    if (background && !background.dataset.edited)
        background.checked = c.backgroundDrawing === true;
    for (const key of ['fallbackCli', 'fallbackApi']) {
        const field = studioNode(key === 'fallbackCli' ? 'studioFallbackCli' : 'studioFallbackApi');
        if (field)
            field.checked = c[key] === true;
    }
    syncStudioProviderUi();
}
async function loadAgyStudioConfig() {
    const autoSelfEl = studioNode('studioAutoSelfRef');
    if (!autoSelfEl)
        return;
    try {
        const r = await api('/api/ref-images/studio-config');
        if (!r?.ok || !r.config)
            return;
        const c = r.config;
        autoSelfEl.checked = c.autoSelfRefInImages !== false;
        applyStudioProvider(c);
        const fields = [
            ['studioProactiveStrategy', c.proactiveStrategy || 'on_request'],
            ['studioApiBaseUrl', c.apiBaseUrl || ''],
            ['studioVertexModel', c.vertexModel || 'gemini-3.1-flash-image'],
            ['studioModel', c.model || 'gpt-image-2.6-flare'],
            ['studioComfyBaseUrl', c.comfyuiBaseUrl || 'http://127.0.0.1:8188'],
            ['studioComfyCheckpoint', c.comfyuiCheckpoint || ''],
            ['studioComfySteps', String(c.comfyuiSteps ?? 20)],
            ['studioComfyCfg', String(c.comfyuiCfg ?? 7)],
            ['studioComfyNegPrompt', c.comfyuiNegativePrompt ?? ''],
            ['studioComfyWorkflowJson', c.comfyuiWorkflowJson || ''],
        ];
        for (const [id, value] of fields) {
            const control = studioNode(id);
            if (control)
                control.value = value;
        }
        const keyEl = studioNode('studioApiKey');
        if (keyEl) {
            keyEl.value = '';
            keyEl.placeholder = c.hasApiKey ? '已配置密钥（留空保持不变）' : '输入 OpenAI 兼容接口密钥…';
        }
        const ig = c.imagegenGuard && typeof c.imagegenGuard === 'object' ? c.imagegenGuard : {};
        const igWlEl = studioNode('studioIgWhitelistEnabled');
        if (igWlEl)
            igWlEl.checked = ig.whitelistEnabled === true;
        const igOwnerEl = studioNode('studioIgOwnerExempt');
        if (igOwnerEl)
            igOwnerEl.checked = ig.ownerExempt !== false;
        const igGroupsEl = studioNode('studioIgAllowGroups');
        if (igGroupsEl)
            igGroupsEl.value = Array.isArray(ig.allowGroups) ? ig.allowGroups.join(', ') : '';
        const igPrivEl = studioNode('studioIgAllowPrivate');
        if (igPrivEl)
            igPrivEl.value = Array.isArray(ig.allowPrivate) ? ig.allowPrivate.join(', ') : '';
        const igCdEl = studioNode('studioIgCooldownSec');
        if (igCdEl)
            igCdEl.value = String(ig.sessionCooldownSec ?? 0);
        const igHrEl = studioNode('studioIgHourlyLimit');
        if (igHrEl)
            igHrEl.value = String(ig.sessionHourlyLimit ?? 0);
        const igDayEl = studioNode('studioIgGlobalDailyLimit');
        if (igDayEl)
            igDayEl.value = String(ig.globalDailyLimit ?? 0);
        const igMemEl = studioNode('studioIgMemberDailyLimit');
        if (igMemEl)
            igMemEl.value = String(ig.groupMemberDailyLimit ?? 0);
        const igRulesEl = studioNode('studioIgPerGroupUserLimits');
        if (igRulesEl)
            igRulesEl.value = String(ig.perGroupUserLimits || '');
    }
    catch {
        globalThis.noteFallback?.('studio-and-shared-ops:fallback:loadAgyStudioConfig.api');
    }
}
studioNode('studioFallbackApi')?.addEventListener('change', syncStudioProviderUi);
studioNode('studioProvider')?.addEventListener('change', syncStudioProviderUi);
studioNode('studioOpenAiModelSelect')?.addEventListener('change', function () {
    const val = String(this.value || '').trim();
    const modelEl = studioNode('studioModel');
    if (val && modelEl)
        modelEl.value = val;
});
studioNode('studioOpenAiModelsBtn')?.addEventListener('click', async function () {
    const msgEl = studioNode('studioOpenAiModelsMsg');
    const selEl = studioNode('studioOpenAiModelSelect');
    const dlEl = studioNode('studioOpenAiModelsList');
    const modelEl = studioNode('studioModel');
    const apiBaseUrl = studioNode('studioApiBaseUrl')?.value?.trim() || '';
    const keyInput = studioNode('studioApiKey')?.value?.trim() || '';
    this.disabled = true;
    if (msgEl) {
        msgEl.textContent = '读取模型列表…';
        msgEl.className = 'meta';
    }
    try {
        const payload = { apiBaseUrl };
        if (keyInput)
            payload.apiKey = keyInput;
        const r = await api('/api/ref-images/openai-models', 'POST', payload);
        if (!r?.ok) {
            if (msgEl) {
                msgEl.textContent = '❌ ' + (r?.error || '读取失败');
                msgEl.className = 'meta err';
            }
            return;
        }
        const models = Array.isArray(r.models) ? r.models : [];
        if (dlEl && models.length > 0) {
            dlEl.replaceChildren(...models.map((m) => {
                const opt = document.createElement('option');
                opt.value = m.id;
                return opt;
            }));
        }
        if (selEl) {
            if (models.length > 0) {
                const ph = document.createElement('option');
                ph.value = '';
                ph.textContent = `选择模型（共 ${models.length} 个）…`;
                const opts = models.map((m) => {
                    const opt = document.createElement('option');
                    opt.value = m.id;
                    opt.textContent = m.isImage ? `🎨 ${m.id}` : m.id;
                    return opt;
                });
                selEl.replaceChildren(ph, ...opts);
                const curModel = modelEl?.value?.trim() || '';
                if (curModel && models.some((m) => m.id === curModel)) {
                    selEl.value = curModel;
                }
                selEl.hidden = false;
            }
            else {
                selEl.hidden = true;
            }
        }
        if (msgEl) {
            msgEl.textContent =
                models.length > 0
                    ? `✅ 已读取 ${models.length} 个模型${r.imageCount ? `（含 ${r.imageCount} 个生图模型）` : ''}`
                    : '⚠️ 接口返回空模型列表，请手动填写';
            msgEl.className = models.length > 0 ? 'meta ok' : 'meta';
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
studioNode('studioComfyTestBtn')?.addEventListener('click', async function () {
    const msgEl = studioNode('studioComfyTestMsg');
    const dl = studioNode('studioComfyCheckpointsList');
    const baseUrl = studioNode('studioComfyBaseUrl')?.value?.trim() || 'http://127.0.0.1:8188';
    this.disabled = true;
    if (msgEl) {
        msgEl.textContent = '探测本机 ComfyUI 中…';
        msgEl.className = 'meta';
    }
    try {
        const r = await api('/api/ref-images/comfyui-test', 'POST', { comfyuiBaseUrl: baseUrl });
        if (!r?.ok) {
            if (msgEl) {
                msgEl.textContent = '❌ ' + (r?.error || '连接失败');
                msgEl.className = 'meta err';
            }
            return;
        }
        const ckpts = Array.isArray(r.checkpoints) ? r.checkpoints : [];
        if (dl) {
            dl.replaceChildren(...ckpts.map((name) => {
                const opt = document.createElement('option');
                opt.value = name;
                return opt;
            }));
        }
        const verTxt = r.version ? `v${r.version}` : '在线';
        if (msgEl) {
            msgEl.textContent = `✅ 已连接（${verTxt} · 找到 ${ckpts.length} 个模型${ckpts[0] ? `，默认将用 ${ckpts[0]}` : ''}）`;
            msgEl.className = 'meta ok';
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
