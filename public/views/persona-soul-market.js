// ── 人格集市 (Soul Market · 兼容 SparkBubble/agy-soul-cards 与 GitHub 角色卡) ──
const SOUL_LANG_LABELS = {
    'zh-CN': '简体中文',
    en: 'English',
    ja: '日本語',
};
let soulMarketLoadedOnce = false;
let soulMarketReqSeq = 0;
let soulMarketCardsCache = [];
let soulMarketCurrentPreview = null;
let soulMarketImeComposing = false;
let soulMarketSearchTimer = 0;
function setSoulMarketStatus(text, ok) {
    const el = document.getElementById('soulMarketStatusMsg');
    if (!el)
        return;
    el.textContent = text;
    el.className = ok === undefined ? 'meta u-mt-6' : ok ? 'meta ok u-mt-6' : 'meta err u-mt-6';
}
function renderSoulMarketGrid(cards = soulMarketCardsCache) {
    const grid = document.getElementById('soulMarketGrid');
    if (!grid)
        return;
    grid.replaceChildren();
    if (!Array.isArray(cards) || !cards.length) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.style.gridColumn = '1 / -1';
        empty.innerHTML =
            '<strong>没有匹配的集市角色卡</strong><p>可切换语言为「全部语言」、清空搜索关键词，或直接粘贴 GitHub 角色卡链接预览领养。</p>';
        grid.appendChild(empty);
        return;
    }
    const selectedId = soulMarketCurrentPreview?.sourceType === 'catalog' ? soulMarketCurrentPreview.id : '';
    for (const item of cards) {
        const cardEl = document.createElement('div');
        cardEl.className = 'soul-market-card' + (selectedId && selectedId === item.id ? ' is-selected' : '');
        cardEl.dataset.soulCardId = item.id;
        const head = document.createElement('div');
        head.className = 'soul-market-card-head';
        const avWrap = document.createElement('div');
        avWrap.className = 'persona-avatar-wrap';
        const avFallback = document.createElement('span');
        avFallback.className = 'persona-avatar-fallback';
        avFallback.textContent = roleAvatarInitial(item.name || item.id);
        if (item.avatarPreviewUrl) {
            const avImg = document.createElement('img');
            avImg.className = 'persona-avatar-thumb';
            avImg.loading = 'lazy';
            avImg.alt = `${item.name} 头像`;
            avImg.hidden = true;
            avImg.onload = () => {
                avImg.hidden = false;
                avFallback.hidden = true;
            };
            avImg.onerror = () => {
                avImg.hidden = true;
                avFallback.hidden = false;
            };
            avImg.src = item.avatarPreviewUrl;
            avWrap.append(avImg, avFallback);
        }
        else {
            avWrap.appendChild(avFallback);
        }
        const titleBox = document.createElement('div');
        titleBox.className = 'soul-market-card-title-box';
        const titleRow = document.createElement('div');
        titleRow.className = 'soul-market-card-title-row';
        const nameStrong = document.createElement('strong');
        nameStrong.textContent = item.name || item.id;
        titleRow.appendChild(nameStrong);
        const tierPill = document.createElement('span');
        tierPill.className = item.tier === 'official' ? 'pill b' : 'pill';
        tierPill.style.fontSize = '11px';
        tierPill.textContent = item.tier === 'official' ? '官方' : '社区';
        titleRow.appendChild(tierPill);
        if (item.adoption?.installed) {
            const adPill = document.createElement('span');
            adPill.className = item.adoption.hasUpdate ? 'pill' : 'pill g';
            adPill.style.fontSize = '11px';
            adPill.textContent = item.adoption.hasUpdate ? '可更新' : '已领养';
            titleRow.appendChild(adPill);
        }
        const subMeta = document.createElement('div');
        subMeta.className = 'meta';
        const langText = Array.isArray(item.languages) ? item.languages.join(' / ') : item.displayLang;
        const authorText = item.author?.name ? `作者 ${item.author.name}` : '';
        const tokenText = item.estimatedTokens ? `约 ${item.estimatedTokens} tok` : `${item.chars || 0} 字`;
        subMeta.textContent = [authorText, langText, tokenText].filter(Boolean).join(' · ');
        titleBox.append(titleRow, subMeta);
        head.append(avWrap, titleBox);
        const summary = document.createElement('div');
        summary.className = 'soul-market-card-summary';
        summary.textContent = item.summary || item.tagline || '点击预览完整角色设定与灵魂锚点。';
        const tagWrap = document.createElement('div');
        tagWrap.className = 'persona-tag-row';
        for (const tag of Array.isArray(item.tags) ? item.tags.slice(0, 4) : []) {
            const chip = document.createElement('span');
            chip.className = 'persona-tag-chip';
            chip.textContent = tag;
            tagWrap.appendChild(chip);
        }
        const foot = document.createElement('div');
        foot.className = 'soul-market-card-foot';
        const footLeft = document.createElement('span');
        footLeft.className = 'meta';
        const likes = Number(item.stats?.likes) || 0;
        footLeft.textContent = `v${item.version || '1.0.0'}${likes > 0 ? ` · 热度 ${likes}` : ''}${item.license ? ` · ${item.license}` : ''}`;
        const prevBtn = document.createElement('button');
        prevBtn.type = 'button';
        prevBtn.className = 'small primary';
        prevBtn.textContent = item.adoption?.installed ? '预览 / 重领' : '预览与领养';
        prevBtn.addEventListener('click', () => {
            const prefLang = document.getElementById('soulMarketLangSelect')?.value ||
                item.displayLang ||
                'zh-CN';
            void openSoulMarketCardPreview(item.id, prefLang === 'all' ? item.displayLang || 'zh-CN' : prefLang);
        });
        foot.append(footLeft, prevBtn);
        cardEl.append(head, summary);
        if (tagWrap.children.length > 0)
            cardEl.appendChild(tagWrap);
        cardEl.appendChild(foot);
        grid.appendChild(cardEl);
    }
}
async function loadSoulMarketCatalog({ forceRefresh = false } = {}) {
    const seq = ++soulMarketReqSeq;
    const lang = document.getElementById('soulMarketLangSelect')?.value || 'zh-CN';
    const category = document.getElementById('soulMarketCategorySelect')?.value || 'all';
    const sort = document.getElementById('soulMarketSortSelect')?.value || 'recommended';
    const q = document.getElementById('soulMarketSearchInput')?.value?.trim() || '';
    const refreshBtn = document.getElementById('soulMarketRefreshBtn');
    if (refreshBtn)
        refreshBtn.disabled = true;
    setSoulMarketStatus('正在同步 agy-soul-cards 人格集市目录…');
    try {
        const params = new URLSearchParams({ lang, category, sort });
        if (q)
            params.set('q', q);
        if (forceRefresh)
            params.set('refresh', '1');
        const r = await api(('/api/roles/soul-market/catalog?' + params.toString()));
        if (seq !== soulMarketReqSeq)
            return;
        if (!r?.ok) {
            setSoulMarketStatus(r?.error || '加载人格集市失败', false);
            return;
        }
        soulMarketLoadedOnce = true;
        soulMarketCardsCache = Array.isArray(r.cards) ? r.cards : [];
        const cntMeta = document.getElementById('soulMarketCountMeta');
        if (cntMeta)
            cntMeta.textContent = `（${r.filteredCount ?? soulMarketCardsCache.length}/${r.totalCount ?? soulMarketCardsCache.length} 张）`;
        const channelNote = r.stale && r.warning
            ? r.warning
            : `已同步集市（通道：${r.channelId || 'cdn'} · 共 ${r.filteredCount ?? soulMarketCardsCache.length} 张匹配角色卡）`;
        setSoulMarketStatus(channelNote, !r.stale);
        renderSoulMarketGrid(soulMarketCardsCache);
    }
    catch (err) {
        if (seq !== soulMarketReqSeq)
            return;
        setSoulMarketStatus('加载人格集市失败：' + (err?.message ?? err), false);
    }
    finally {
        if (refreshBtn)
            refreshBtn.disabled = false;
    }
}
function renderSoulMarketPreviewDrawer(data) {
    const box = document.getElementById('soulMarketPreviewBox');
    if (!box)
        return;
    if (!data) {
        soulMarketCurrentPreview = null;
        box.hidden = true;
        box.replaceChildren();
        renderSoulMarketGrid(soulMarketCardsCache);
        return;
    }
    soulMarketCurrentPreview = data;
    box.hidden = false;
    renderSoulMarketGrid(soulMarketCardsCache);
    const langs = Array.isArray(data.languages) && data.languages.length > 0 ? data.languages : [data.lang || 'zh-CN'];
    const langPillsHtml = langs.length > 1
        ? `<div class="soul-market-lang-pills"><span class="meta">语言版本：</span>${langs
            .map((l) => `<button type="button" class="small ${l === data.lang ? 'primary' : ''}" data-soul-preview-lang="${esc(l)}">${esc(SOUL_LANG_LABELS[l] || l)}</button>`)
            .join('')}</div>`
        : '';
    const creditParts = [
        data.author ? `作者：${data.author}` : '',
        data.license ? `协议：${data.license}` : '',
        data.avatarCredit ? `头像署名：${data.avatarCredit}` : '',
        data.avatarCreditNote ? `(${data.avatarCreditNote})` : '',
    ]
        .filter(Boolean)
        .join(' · ');
    const anchorHtml = data.anchor ? `<div class="meta"><strong>灵魂锚点：</strong>${esc(data.anchor)}</div>` : '';
    const canSyncSelf = Boolean(data.avatarIsRaster && data.avatarDataUrl);
    const syncLabelText = canSyncSelf
        ? '同步角色头像至生图工作室「本人」主设参考图'
        : '同步头像至生图工作室「本人」参考图（当前卡片无位图头像）';
    const escapedName = esc(data.name);
    box.innerHTML = `
    <div class="row" style="justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
      <div class="row" style="gap:12px;align-items:center;min-width:0;flex:1">
        <div class="persona-avatar-wrap is-lg">
          ${data.avatarDataUrl
        ? `<img class="persona-avatar-thumb" src="${esc(data.avatarDataUrl)}" alt="${escapedName} 头像">`
        : `<span class="persona-avatar-fallback">${esc(roleAvatarInitial(data.name))}</span>`}
        </div>
        <div style="min-width:0;flex:1;display:flex;flex-direction:column;gap:4px">
          <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap">
            <strong style="font-size:15px">${escapedName}</strong>
            <span class="pill ${data.tier === 'official' ? 'b' : ''}">${data.tier === 'official' ? '官方角色卡' : data.sourceType === 'github_url' ? 'GitHub 链接' : '社区角色卡'}</span>
            <span class="pill">v${esc(data.version || '1.0.0')}</span>
            <span class="meta">${esc(data.chars || 0)} 字符 · 约 ${esc(data.estimatedTokens || 0)} tokens</span>
          </div>
          ${data.tagline ? `<div style="font-size:12.5px;color:var(--text)">${esc(data.tagline)}</div>` : ''}
          ${creditParts ? `<div class="meta">${esc(creditParts)}</div>` : ''}
          ${/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/discussions\/\d+/.test(String(data.stats?.discussionUrl || ''))
        ? `<div class="meta"><a href="${esc(data.stats.discussionUrl)}" target="_blank" rel="noopener noreferrer">参与 GitHub Discussions 社区点赞与讨论（${esc(data.stats.likes || 0)} 赞 · ${esc(data.stats.comments || 0)} 评论）</a></div>`
        : ''}
        </div>
      </div>
      ${langPillsHtml}
    </div>
    ${anchorHtml}
    <pre class="soul-market-md-preview">${esc(data.body || data.rawMarkdown || '')}</pre>
    <div class="row" style="gap:10px;align-items:center;flex-wrap:wrap">
      <div style="display:flex;align-items:center;gap:6px;min-width:210px">
        <label class="meta u-m-0" for="soulMarketTargetRoleInput" style="white-space:nowrap">保存名称：</label>
        <input type="text" id="soulMarketTargetRoleInput" data-no-autosave="1" value="${esc(data.suggestedRoleName || data.name || '')}" style="width:155px">
      </div>
      <label class="inline-check-label" style="display:inline-flex;align-items:center;gap:5px;margin:0;width:auto;cursor:pointer">
        <input type="checkbox" id="soulMarketApplyNowChk" data-no-autosave="1" checked style="width:auto">
        <span>领养后立即启用为当前人格</span>
      </label>
      <label class="inline-check-label" style="display:inline-flex;align-items:center;gap:5px;margin:0;width:auto;cursor:pointer">
        <input type="checkbox" id="soulMarketSyncSelfChk" data-no-autosave="1" ${canSyncSelf ? 'checked' : 'disabled'} style="width:auto">
        <span>${esc(syncLabelText)}</span>
      </label>
      <div class="row" style="gap:6px;margin-left:auto">
        <button type="button" class="small primary" id="soulMarketAdoptBtn">领养此角色卡</button>
        <button type="button" class="small" id="soulMarketClosePreviewBtn">收起预览</button>
      </div>
    </div>
    <div id="soulMarketConflictBox" class="soul-market-conflict-bar" hidden></div>
  `;
    box.querySelectorAll('[data-soul-preview-lang]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const targetLang = btn.dataset.soulPreviewLang;
            if (!targetLang || targetLang === data.lang)
                return;
            if (data.sourceType === 'github_url' && data.sourceUrl) {
                void previewSoulMarketGitHubUrl(data.sourceUrl, targetLang);
            }
            else {
                void openSoulMarketCardPreview(data.id, targetLang);
            }
        });
    });
    document.getElementById('soulMarketClosePreviewBtn')?.addEventListener('click', () => {
        renderSoulMarketPreviewDrawer(null);
    });
    document.getElementById('soulMarketAdoptBtn')?.addEventListener('click', () => {
        void adoptCurrentSoulMarketCard('');
    });
}
async function openSoulMarketCardPreview(cardId, lang = 'zh-CN') {
    if (!cardId)
        return;
    setSoulMarketStatus(`正在读取角色卡「${cardId}」(${lang}) 预览与头像…`);
    try {
        const r = await api(`/api/roles/soul-market/preview?id=${encodeURIComponent(cardId)}&lang=${encodeURIComponent(lang)}`);
        if (!r?.ok) {
            setSoulMarketStatus(r?.error || '读取角色卡预览失败', false);
            showConsoleToast(r?.error || '读取角色卡预览失败');
            return;
        }
        setSoulMarketStatus(`已载入「${r.name}」(${r.lang}) 预览，确认选项后点「领养此角色卡」即可落盘。`, true);
        renderSoulMarketPreviewDrawer(r);
        document.getElementById('soulMarketPreviewBox')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    catch (err) {
        setSoulMarketStatus('读取预览失败：' + (err?.message ?? err), false);
    }
}
async function previewSoulMarketGitHubUrl(rawUrl, lang = '') {
    const urlVal = String(rawUrl ?? document.getElementById('soulMarketUrlInput')?.value ?? '').trim();
    if (!urlVal) {
        showConsoleToast('请先粘贴 GitHub 角色卡 .md 文件或目录链接');
        return;
    }
    const chosenLang = lang || document.getElementById('soulMarketLangSelect')?.value || 'zh-CN';
    const btn = document.getElementById('soulMarketUrlPreviewBtn');
    if (btn)
        btn.disabled = true;
    setSoulMarketStatus('正在从 GitHub 解析角色卡与头像资源…');
    try {
        const r = await api('/api/roles/soul-market/import-url', 'POST', {
            url: urlVal,
            lang: chosenLang === 'all' ? 'zh-CN' : chosenLang,
        });
        if (!r?.ok) {
            setSoulMarketStatus(r?.error || '解析 GitHub 角色卡链接失败', false);
            showConsoleToast(r?.error || '解析 GitHub 角色卡链接失败');
            return;
        }
        r.sourceUrl = urlVal;
        setSoulMarketStatus(`已解析 GitHub 角色卡「${r.name}」，确认后可一键领养。`, true);
        renderSoulMarketPreviewDrawer(r);
    }
    catch (err) {
        setSoulMarketStatus('解析链接失败：' + (err?.message ?? err), false);
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
}
async function adoptCurrentSoulMarketCard(strategy = '') {
    const data = soulMarketCurrentPreview;
    if (!data)
        return;
    const roleName = document.getElementById('soulMarketTargetRoleInput')?.value?.trim() ||
        data.suggestedRoleName ||
        data.name;
    const applyNow = Boolean(document.getElementById('soulMarketApplyNowChk')?.checked);
    const syncSelfRef = Boolean(document.getElementById('soulMarketSyncSelfChk')?.checked &&
        !document.getElementById('soulMarketSyncSelfChk')?.disabled);
    const adoptBtn = document.getElementById('soulMarketAdoptBtn');
    const conflictBox = document.getElementById('soulMarketConflictBox');
    if (adoptBtn)
        adoptBtn.disabled = true;
    try {
        const payload = {
            roleName,
            lang: data.lang || 'zh-CN',
            applyNow,
            syncSelfRef,
            ...(strategy ? { strategy } : {}),
        };
        if (data.sourceType === 'github_url') {
            payload.url =
                data.sourceUrl ||
                    document.getElementById('soulMarketUrlInput')?.value?.trim() ||
                    '';
        }
        else {
            payload.id = data.id;
        }
        const r = await api('/api/roles/soul-market/adopt', 'POST', payload);
        if (!r?.ok && r?.conflict) {
            if (conflictBox) {
                conflictBox.hidden = false;
                conflictBox.innerHTML = `
          <span style="font-size:12px;color:var(--text-strong)">${esc(r.message || `本地已存在同名人格「${roleName}」且有本地修改。`)}</span>
          <div class="row" style="gap:6px">
            <button type="button" class="small primary" id="soulConflictBackupOverwriteBtn">备份旧版并覆盖</button>
            <button type="button" class="small" id="soulConflictSaveCopyBtn">另存为新副本</button>
          </div>
        `;
                document.getElementById('soulConflictBackupOverwriteBtn')?.addEventListener('click', () => {
                    void adoptCurrentSoulMarketCard('backup_overwrite');
                });
                document.getElementById('soulConflictSaveCopyBtn')?.addEventListener('click', () => {
                    void adoptCurrentSoulMarketCard('save_copy');
                });
            }
            setSoulMarketStatus(r.message || '检测到同名角色冲突，请选择覆盖或另存为副本', false);
            return;
        }
        if (!r?.ok) {
            setSoulMarketStatus(r?.error || '领养角色卡失败', false);
            showConsoleToast(r?.error || '领养角色卡失败');
            return;
        }
        if (conflictBox) {
            conflictBox.hidden = true;
            conflictBox.replaceChildren();
        }
        invalidateRoleAvatarCache(r.role);
        if (r.selfRefSync?.synced)
            notifySelfRefSynced();
        const tips = [];
        if (r.appliedGlobal)
            tips.push('已设为当前人格');
        if (r.selfRefSync?.synced)
            tips.push('头像已设为生图本人主设');
        const summaryMsg = `已领养角色卡「${r.role}」${tips.length ? '（' + tips.join(' · ') + '）' : ''}`;
        setSoulMarketStatus(summaryMsg, true);
        setRoleMsg(summaryMsg, true);
        showConsoleToast(summaryMsg);
        await Promise.all([
            refreshRoles({ force: true }),
            r.appliedGlobal && typeof refresh === 'function' ? refresh() : Promise.resolve(),
            soulMarketLoadedOnce ? loadSoulMarketCatalog({ forceRefresh: false }) : Promise.resolve(),
        ]);
        await openRoleForEdit(r.role, { scrollToEditor: false });
    }
    catch (err) {
        setSoulMarketStatus('领养失败：' + (err?.message ?? err), false);
        showConsoleToast('领养失败：' + (err?.message ?? err));
    }
    finally {
        if (adoptBtn)
            adoptBtn.disabled = false;
    }
}
document.getElementById('openSoulMarketBtn')?.addEventListener('click', () => {
    const det = document.getElementById('soulMarketDetails');
    if (!det)
        return;
    det.open = true;
    det.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (!soulMarketLoadedOnce)
        void loadSoulMarketCatalog({ forceRefresh: false });
});
document.getElementById('soulMarketDetails')?.addEventListener('toggle', function () {
    if (this.open && !soulMarketLoadedOnce) {
        void loadSoulMarketCatalog({ forceRefresh: false });
    }
});
['soulMarketLangSelect', 'soulMarketCategorySelect', 'soulMarketSortSelect'].forEach((selId) => {
    document.getElementById(selId)?.addEventListener('change', () => {
        void loadSoulMarketCatalog({ forceRefresh: false });
    });
});
document.getElementById('soulMarketRefreshBtn')?.addEventListener('click', () => {
    void loadSoulMarketCatalog({ forceRefresh: true });
});
document.getElementById('soulMarketSearchInput')?.addEventListener('compositionstart', () => {
    soulMarketImeComposing = true;
});
document.getElementById('soulMarketSearchInput')?.addEventListener('compositionend', () => {
    soulMarketImeComposing = false;
    if (soulMarketSearchTimer)
        clearTimeout(soulMarketSearchTimer);
    soulMarketSearchTimer = setTimeout(() => {
        void loadSoulMarketCatalog({ forceRefresh: false });
    }, 180);
});
document.getElementById('soulMarketSearchInput')?.addEventListener('input', () => {
    if (soulMarketImeComposing)
        return;
    if (soulMarketSearchTimer)
        clearTimeout(soulMarketSearchTimer);
    soulMarketSearchTimer = setTimeout(() => {
        void loadSoulMarketCatalog({ forceRefresh: false });
    }, 220);
});
document.getElementById('soulMarketUrlPreviewBtn')?.addEventListener('click', () => {
    void previewSoulMarketGitHubUrl();
});
document.getElementById('soulMarketUrlInput')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
        ev.preventDefault();
        void previewSoulMarketGitHubUrl();
    }
});
