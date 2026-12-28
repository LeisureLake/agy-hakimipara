/**
 * 猫的记忆 — 2D 物理星图渲染、相机飞跃与节点检视器子视图 (public/views/memory-starmap.js)
 *
 * 从 `public/views/memory.js` 拆出并注册至 `window.HakimiViews`。
 */
const memStarmapState = {
    reqSeq: 0,
    targetValue: '',
    search: '',
    layers: {
        peopleOnly: false,
        coreFactsOnly: false,
        hideResonance: false,
    },
    avatarImgs: new Map(),
    nodes: [],
    edges: [],
    nodeById: new Map(),
    neighborsById: new Map(),
    bgStars: [],
    nebulae: [],
    panX: 0,
    panY: 0,
    scale: 0.65,
    camMode: 'idle',
    targetScale: 0.65,
    logScaleVel: 0,
    zoomAnchorSx: 0,
    zoomAnchorSy: 0,
    zoomAnchorWx: 0,
    zoomAnchorWy: 0,
    targetPanX: 0,
    targetPanY: 0,
    panVelX: 0,
    panVelY: 0,
    scaleVel: 0,
    width: 720,
    height: 500,
    hoveredId: '',
    selectedId: '',
    pressedId: '',
    activeFocusId: '',
    focusMix: 0,
    inspectorModeSig: '',
    lastGraphSig: '',
    lastLoadedAt: 0,
    inFlight: false,
    ripples: [],
    meteors: [],
    nextMeteorAt: 0,
    lastAmbientDrawMs: 0,
    edgePulseOriginId: '',
    edgePulseAt: 0,
    lastTickMs: 0,
    dragNode: null,
    _autoRetried: false,
    panning: false,
    dragStartX: 0,
    dragStartY: 0,
    movedDuringDrag: false,
    rafId: 0,
    simStepsLeft: 0,
    boundEvents: false,
};
function formatMemClarityBadgeHtml(item) {
    if (!item || typeof item !== 'object')
        return '';
    const tier = String(item.clarityTier || '').toLowerCase();
    const retPct = Number.isFinite(Number(item.retentionScore))
        ? Math.round(Number(item.retentionScore) * 100)
        : null;
    const pctTip = retPct !== null ? `（保留度 ${retPct}%）` : '';
    const pills = [];
    if (tier === 'vivid') {
        pills.push(`<span class="mem-clarity-pill is-vivid" title="鲜明记忆${pctTip}：提示词完整无损注入">✨ 鲜明</span>`);
    }
    else if (tier === 'clear') {
        pills.push(`<span class="mem-clarity-pill is-clear" title="清晰记忆${pctTip}：提示词完整无损注入">💎 清晰</span>`);
    }
    else if (tier === 'fuzzy') {
        pills.push(`<span class="mem-clarity-pill is-fuzzy" title="模糊印象${pctTip}：折叠末尾细节，猫猫主动 lookup 回想命中后恢复鲜明">🌫️ 模糊</span>`);
    }
    else if (tier === 'trace') {
        pills.push(`<span class="mem-clarity-pill is-trace" title="记忆残影${pctTip}：仅留主题线索，猫猫主动 lookup 回想命中后恢复鲜明">🕯️ 残影</span>`);
    }
    if (item.firstEraProtected) {
        pills.push('<span class="mem-clarity-pill is-first-era" title="主人初遇 30 天纪念保护：免于夜间 Sleep 降权与清理">🌱 初遇保护</span>');
    }
    return pills.join(' ');
}
function pauseMemStarmapLoop() {
    const map = memStarmapState;
    if (map.rafId) {
        cancelAnimationFrame(map.rafId);
        map.rafId = 0;
    }
    map.simStepsLeft = 0;
    map.camMode = 'idle';
    map.logScaleVel = 0;
    map.panVelX = 0;
    map.panVelY = 0;
    map.scaleVel = 0;
    map.lastTickMs = 0;
}
function starmapNowMs() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
    }
    return typeof Date !== 'undefined' ? Date.now() : 0;
}
function syncStarmapZoomReadout() {
    const btn = document.getElementById('memStarmapZoomReadout');
    if (btn) {
        const nextText = `${Math.round((Number(memStarmapState.scale) || 1) * 100)}%`;
        if (btn.textContent !== nextText)
            btn.textContent = nextText;
    }
}
function readMemStarmapCanvasCssSize(canvas, fallbackW = 720, fallbackH = 500) {
    const cw = Number(canvas?.clientWidth) || 0;
    const ch = Number(canvas?.clientHeight) || 0;
    if (cw > 0 && ch > 0) {
        return { w: Math.round(cw), h: Math.round(ch) };
    }
    const rect = typeof canvas?.getBoundingClientRect === 'function'
        ? canvas.getBoundingClientRect()
        : { width: fallbackW, height: fallbackH };
    return {
        w: Math.round(rect.width || fallbackW),
        h: Math.round(rect.height || fallbackH),
    };
}
function isStarmapNodeVisible(nd) {
    if (!nd)
        return false;
    if (memStarmapState.layers.peopleOnly && (nd.type === 'fact' || nd.type === 'wiki'))
        return false;
    if (memStarmapState.layers.coreFactsOnly && nd.type === 'fact') {
        if ((Number(nd.importance) || 3) < 4 && !nd.noInject)
            return false;
    }
    return true;
}
function isStarmapEdgeVisible(e) {
    const map = memStarmapState;
    if (!e)
        return false;
    if (map.layers.hideResonance && e.kind === 'shared_topic')
        return false;
    const s = map.nodeById.get(e.source);
    const t = map.nodeById.get(e.target);
    return isStarmapNodeVisible(s) && isStarmapNodeVisible(t);
}
function ensureStarmapAvatarImage(uid) {
    const map = memStarmapState;
    const rawUid = String(uid || '').trim();
    if (!/^\d{5,12}$/.test(rawUid))
        return null;
    const cur = map.avatarImgs.get(rawUid);
    if (cur === 'LOADING' || cur === 'ERR')
        return null;
    if (cur && cur.complete && cur.naturalWidth > 0)
        return cur;
    const dataUri = readMemAvatar(rawUid);
    if (dataUri === 'ERR') {
        map.avatarImgs.set(rawUid, 'ERR');
        return null;
    }
    if (window.__CAT_SIDECAR__?.mcpApp && !dataUri) {
        if (typeof fetchMemAvatarDataUriMcp === 'function') {
            map.avatarImgs.set(rawUid, 'LOADING');
            void fetchMemAvatarDataUriMcp(rawUid).then((uri) => {
                if (!uri || uri === 'ERR') {
                    map.avatarImgs.set(rawUid, 'ERR');
                    return;
                }
                const mcpImg = new Image();
                mcpImg.decoding = 'async';
                mcpImg.onload = () => {
                    map.avatarImgs.set(rawUid, mcpImg);
                    if (memUiState.topTab === 'starmap')
                        drawMemStarmapFrame();
                };
                mcpImg.onerror = () => {
                    map.avatarImgs.set(rawUid, 'ERR');
                };
                mcpImg.src = uri;
            });
        }
        return null;
    }
    map.avatarImgs.set(rawUid, 'LOADING');
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
        map.avatarImgs.set(rawUid, img);
        if (memUiState.topTab === 'starmap')
            drawMemStarmapFrame();
    };
    img.onerror = () => {
        map.avatarImgs.set(rawUid, 'ERR');
    };
    img.src = dataUri || `/api/memory-v2/avatar?uid=${encodeURIComponent(rawUid)}`;
    return null;
}
function resolveNodeHomeGroupId(nd) {
    if (nd.groupId)
        return String(nd.groupId);
    const sc = String(nd.scope || '');
    if (sc === 'global')
        return 'global';
    const gm = /^(?:(?:qq|wechat):)?group:(\d+)/i.exec(sc);
    if (gm)
        return sc.toLowerCase().startsWith('wechat:') ? `wechat:${gm[1]}` : gm[1];
    if (/^(?:(?:qq|wechat):)?private:/i.test(sc))
        return sc.toLowerCase().startsWith('wechat:') ? 'wechat:private' : 'private';
    return '';
}
function computeStarmapGroupOrbitRadius(memberCount) {
    return Math.min(270, Math.max(115, Math.ceil((Math.max(1, Number(memberCount) || 1) * 40) / (Math.PI * 2))));
}
function computeMemStarmapFitBox(padding = 44) {
    const map = memStarmapState;
    const w = map.width || 720;
    const h = map.height || 500;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let count = 0;
    for (const nd of map.nodes) {
        if (!isStarmapNodeVisible(nd))
            continue;
        const r = Number(nd.radius) || 6;
        minX = Math.min(minX, nd.x - r - 18);
        minY = Math.min(minY, nd.y - r - 18);
        maxX = Math.max(maxX, nd.x + r + 18);
        maxY = Math.max(maxY, nd.y + r + 22);
        count += 1;
    }
    if (!count || !Number.isFinite(minX)) {
        return { scale: 0.65, panX: 0, panY: 0 };
    }
    const boxW = Math.max(120, maxX - minX);
    const boxH = Math.max(120, maxY - minY);
    const fitScale = Math.min(0.65, Math.max(0.36, Math.min((w - padding * 2) / boxW, (h - padding * 2) / boxH)));
    return {
        scale: fitScale,
        panX: w * 0.5 - (minX + maxX) * 0.5 * fitScale,
        panY: h * 0.5 - (minY + maxY) * 0.5 * fitScale,
    };
}
function fitMemStarmapToView(padding = 44) {
    const map = memStarmapState;
    const fit = computeMemStarmapFitBox(padding);
    map.scale = fit.scale;
    map.panX = fit.panX;
    map.panY = fit.panY;
    map.targetScale = fit.scale;
    map.targetPanX = fit.panX;
    map.targetPanY = fit.panY;
    map.camMode = 'idle';
    map.logScaleVel = 0;
    map.panVelX = 0;
    map.panVelY = 0;
    map.scaleVel = 0;
    syncStarmapZoomReadout();
}
function drawMemStarmapFrame() {
    const map = memStarmapState;
    const canvas = document.getElementById('memStarmapCanvas');
    if (!canvas)
        return;
    const docEl = typeof document !== 'undefined' ? document.documentElement : null;
    const isDark = (typeof docEl?.getAttribute === 'function' && docEl.getAttribute('data-theme') === 'dark') ||
        docEl?.dataset?.theme === 'dark';
    const nowMs = starmapNowMs();
    const tSec = nowMs * 0.001;
    const cssSize = readMemStarmapCanvasCssSize(canvas, 720, 500);
    const w = Math.max(300, cssSize.w);
    const h = Math.max(320, cssSize.h);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetCw = Math.round(w * dpr);
    const targetCh = Math.round(h * dpr);
    if (canvas.width !== targetCw || canvas.height !== targetCh) {
        const prevW = map.width || 0;
        const prevH = map.height || 0;
        canvas.width = targetCw;
        canvas.height = targetCh;
        map.width = w;
        map.height = h;
        if (!map.bgStars.length || Math.abs(w - prevW) > 4 || Math.abs(h - prevH) > 4) {
            buildMemStarmapBgStars(w, h);
        }
    }
    else if (!map.bgStars.length) {
        buildMemStarmapBgStars(w, h);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx)
        return;
    ctx.save();
    ctx.scale(dpr, dpr);
    const frame = { ctx, w, h, isDark, nowMs, tSec };
    if (typeof paintStarScene === 'function' && typeof drawStarNodes === 'function')
        paintStarScene(frame);
    else
        drawStarOverview(frame);
    ctx.restore();
    syncStarmapZoomReadout();
}
function ensureMemStarmapAnimLoop() {
    const map = memStarmapState;
    if (map.rafId)
        return;
    map.lastTickMs = starmapNowMs();
    const tick = () => {
        map.rafId = 0;
        if (memUiState.topTab !== 'starmap') {
            map.simStepsLeft = 0;
            return;
        }
        const nowMs = starmapNowMs();
        const dtSec = map.lastTickMs > 0 ? (nowMs - map.lastTickMs) / 1000 : 0.016;
        map.lastTickMs = nowMs;
        if (map.simStepsLeft > 0) {
            stepMemStarmapPhysics(0.24);
            map.simStepsLeft -= 1;
        }
        const visualBusy = stepMemStarmapVisualSprings(dtSec, nowMs);
        const highRate = Boolean(map.simStepsLeft > 0 || map.dragNode || map.panning || visualBusy);
        const ambientOk = isMemStarmapAmbientEligible();
        if (highRate || nowMs - (map.lastAmbientDrawMs || 0) >= 15.5) {
            map.lastAmbientDrawMs = nowMs;
            drawMemStarmapFrame();
        }
        if (highRate || ambientOk) {
            map.rafId = requestAnimationFrame(tick);
        }
        else {
            map.lastTickMs = 0;
        }
    };
    map.rafId = requestAnimationFrame(tick);
}
window.ensureMemStarmapAnimLoop = ensureMemStarmapAnimLoop;
function scheduleMemStarmapSettle(steps = 42) {
    memStarmapState.simStepsLeft = Math.max(memStarmapState.simStepsLeft, steps);
    ensureMemStarmapAnimLoop();
}
function pulseMemStarmapInspector(box) {
    if (!box || !box.classList)
        return;
    box.classList.remove('is-inspector-pop');
    if (typeof box.offsetWidth === 'number')
        void box.offsetWidth;
    box.classList.add('is-inspector-pop');
}
function renderMemStarmapInspector(nd, { animate = true } = {}) {
    const map = memStarmapState;
    const box = document.getElementById('memStarmapInspector');
    if (!box)
        return;
    if (!nd || !isStarmapNodeVisible(nd)) {
        const wasEmpty = map.inspectorModeSig === '__empty__' && box.children && box.children.length > 0;
        map.inspectorModeSig = '__empty__';
        if (!wasEmpty) {
            box.innerHTML =
                '<div class="mem-empty-hint">🐾 点击图谱中任意头像或记忆毛球，查看好感羁绊、近期原话，或直接在侧栏置顶 ★5 核心记忆与永久卡。</div>';
            if (animate)
                pulseMemStarmapInspector(box);
        }
        return;
    }
    const nextSig = String(nd.id || '');
    const changedNode = map.inspectorModeSig !== nextSig;
    map.inspectorModeSig = nextSig;
    if (animate && changedNode)
        pulseMemStarmapInspector(box);
    const connEdges = map.edges.filter((e) => isStarmapEdgeVisible(e) && (e.source === nd.id || e.target === nd.id));
    const neighborPills = connEdges
        .slice(0, 12)
        .map((e) => {
        const otherId = e.source === nd.id ? e.target : e.source;
        const other = map.nodeById.get(otherId);
        if (!other)
            return '';
        const kindIcon = e.kind === 'shared_topic' ? '🟣' : e.kind === 'relation' ? '💗' : '🧶';
        return `<button type="button" class="mem-filter-pill" data-star-focus="${esc(other.id)}" style="font-size:11px;margin:2px">${kindIcon} ${esc(e.label ? `${e.label}: ` : '')}${esc(String(other.label || '').slice(0, 16))}</button>`;
    })
        .join('');
    if (nd.type === 'member') {
        const tagsHtml = Array.isArray(nd.tags) && nd.tags.length
            ? nd.tags.map((t) => `<span class="mem-cat-pill">#${esc(t)}</span>`).join(' ')
            : '<span class="meta">暂无兴趣标签</span>';
        const quotesHtml = Array.isArray(nd.recentQuotes) && nd.recentQuotes.length
            ? nd.recentQuotes
                .map((q) => `<div style="font-size:12px;padding:5px 8px;border-radius:8px;background:rgba(148,163,184,0.08)">“${esc(q.text)}” <span class="meta">· ${formatMemTime(q.createdAt)}</span></div>`)
                .join('')
            : '<div class="meta">暂无近期原话快照</div>';
        const ownerPill = nd.isOwner ? '<span class="pill y" style="margin-left:4px">👑 主人</span>' : '';
        box.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px">
        ${renderMemAvatarHtml(nd.userId, nd.label, false, nd)}
        <div style="min-width:0">
          <div style="font-weight:700;font-size:14px">${esc(nd.label)}${ownerPill}</div>
          <div class="meta">${isMemWechat(nd) ? '微信' : 'QQ'} ${esc(nd.userId)} · 发言 ${nd.msgCount || 0} 条</div>
        </div>
      </div>
      <div>${renderAffectionBadgeHtml(nd.affinity, false, true)} <span class="meta">信任 ${nd.trust ?? 0} · 亲密 ${nd.intimacy ?? 0}</span></div>
      ${nd.relation ? `<div style="font-size:12.5px"><b>羁绊定位：</b>${esc(nd.relation)}</div>` : ''}
      ${nd.summary ? `<div style="font-size:12.5px;line-height:1.55">${esc(nd.summary)}</div>` : ''}
      <div>${tagsHtml}</div>
      <div><strong style="font-size:12px">💬 近期原话回响</strong><div style="display:flex;flex-direction:column;gap:5px;margin-top:5px">${quotesHtml}</div></div>
      ${neighborPills ? `<div><strong style="font-size:12px">🐾 相连羁绊与记忆 (${connEdges.length})</strong><div style="margin-top:4px">${neighborPills}</div></div>` : ''}
      <button type="button" class="small primary" id="memStarmapOpenMemberBtn">📂 打开完整记忆档案</button>`;
        bindAvatarFallbacks(box);
        document.getElementById('memStarmapOpenMemberBtn')?.addEventListener('click', () => {
            memUiState.groupId = normalizeMemGroupId(nd.groupId);
            const gSel = document.getElementById('memGroupFilter');
            if (gSel)
                gSel.value = memUiState.groupId;
            memUiState.filter = 'all';
            selectMemoryProfile(`${memUiState.groupId}:${nd.userId}`);
            setMemTopTab('users');
            renderMemMemberList();
        });
    }
    else if (nd.type === 'fact') {
        renderStarFactInspector(box, nd, neighborPills);
    }
    else if (nd.type === 'wiki') {
        box.innerHTML = `
      <div><span class="pill y">📔 猫猫每日手账</span></div>
      <div style="font-weight:700;font-size:13.5px">${esc(nd.label)}</div>
      <pre style="margin:0;padding:8px 10px;border-radius:8px;background:rgba(148,163,184,0.12);white-space:pre-wrap;font-size:12px;line-height:1.55">${esc(nd.summary || '（点击下方在 Wiki 页签查看全文）')}</pre>
      <button type="button" class="small primary" id="memStarmapOpenWikiBtn">📚 在 Wiki 页签阅读全文</button>`;
        document.getElementById('memStarmapOpenWikiBtn')?.addEventListener('click', () => {
            memWikiSelectedKey = nd.wikiKey || '';
            setMemTopTab('wiki');
        });
    }
    else {
        box.innerHTML = `
      <div><span class="pill g">🐾 猫窝中心</span></div>
      <div style="font-weight:700;font-size:14px">${esc(nd.label)}</div>
      <div style="font-size:12.5px;line-height:1.55">${esc(nd.summary || '该猫窝暂未填写群氛围摘要，可在「群共享记忆」页补充或运行夜间 Sleep 自动生成。')}</div>
      ${neighborPills ? `<div><strong style="font-size:12px">🐾 猫窝成员与记忆 (${connEdges.length})</strong><div style="margin-top:4px">${neighborPills}</div></div>` : ''}`;
    }
    box.querySelectorAll('[data-star-focus]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const target = map.nodeById.get(btn.dataset.starFocus);
            if (!target)
                return;
            map.selectedId = target.id;
            renderMemStarmapInspector(target);
            triggerMemStarmapNodeClickFx(target, { focusCamera: 'center', zoomIn: false });
        });
    });
}
function renderStarFactInspector(box, nd, neighborPills) {
    const isStar5 = (Number(nd.importance) || 3) >= 5;
    const clarityBadges = formatMemClarityBadgeHtml(nd);
    const retPct = Number.isFinite(Number(nd.retentionScore)) ? Math.round(Number(nd.retentionScore) * 100) : 100;
    const degradedHint = nd.clarityTier === 'fuzzy' || nd.clarityTier === 'trace'
        ? `<div class="meta" style="padding:6px 8px;border-radius:8px;background:rgba(245,158,11,0.09)">💡 此记忆当前处于「${esc(nd.clarityLabel || nd.clarityTier)}」降级态，猫猫主动通过 lookup 回想命中后将自动升温回鲜明。</div>`
        : '';
    box.innerHTML = `
    <div style="display:flex;flex-wrap:wrap;align-items:center;gap:4px"><span class="mem-cat-pill">${esc(nd.category || '事实')}</span> ${clarityBadges} ${isStar5 ? '<span class="mem-kind-pill apple-badge-amber">★5 核心</span>' : ''} ${nd.noInject ? '<span class="mem-kind-pill apple-badge-indigo">📌 永久卡</span>' : ''} <b>#${nd.factId}</b></div>
    <div style="font-size:13px;line-height:1.6;font-weight:500">${esc(nd.content || nd.label)}</div>
    <div><div class="meta">保留度 ${retPct}% · 重要度 ★${nd.importance || 3} · 印证 ×${nd.hits || 1}${nd.factKey ? ` · 属性键: ${esc(nd.factKey)}` : ''}</div><div class="mem-retention-meter" aria-hidden="true"><i style="width:${Math.max(8, Math.min(100, retPct))}%"></i></div></div>
    ${degradedHint}
    <div class="meta">作用域：${esc(nd.scope || 'global')} · 更新 ${formatMemTime(nd.updatedAt)}</div>
    <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:2px">
      <button type="button" class="small${isStar5 ? '' : ' primary'}" id="memStarFactToggleStar5Btn">${isStar5 ? '☆ 取消 ★5 核心' : '⭐ 设为 ★5 核心'}</button>
      <button type="button" class="small" id="memStarFactTogglePinBtn">${nd.noInject ? '📤 恢复自动注入' : '📌 设为永久卡'}</button>
      <button type="button" class="small" id="memStarFactEditToggleBtn">✏️ 编辑</button>
      <button type="button" class="small is-subtle-danger" id="memStarFactArchiveBtn">归档</button>
    </div>
    <div id="memStarFactEditBox" hidden style="display:flex;flex-direction:column;gap:6px;padding:8px;border-radius:10px;background:rgba(148,163,184,0.09)">
      <input type="text" id="memStarFactKeyInp" value="${esc(nd.factKey || '')}" placeholder="属性键（可选，如 居住城市）">
      <textarea id="memStarFactContentInp" rows="3" placeholder="记忆正文（4~500 字）" style="width:100%;resize:vertical">${esc(nd.content || nd.label || '')}</textarea>
      <button type="button" class="small primary" id="memStarFactSaveBtn">💾 保存修改</button>
    </div>
    ${neighborPills ? `<div><strong style="font-size:12px">🐾 关联人物与同好共鸣</strong><div style="margin-top:4px">${neighborPills}</div></div>` : ''}`;
    const editBox = document.getElementById('memStarFactEditBox');
    if (editBox)
        editBox.style.display = 'none';
    document.getElementById('memStarFactEditToggleBtn')?.addEventListener('click', () => {
        if (!editBox)
            return;
        const nextHidden = !editBox.hidden;
        editBox.hidden = nextHidden;
        editBox.style.display = nextHidden ? 'none' : 'flex';
    });
    function bindEdit(id, act) {
        const button = document.getElementById(id);
        button?.addEventListener('click', async () => {
            button.disabled = true;
            try {
                await act();
            }
            finally {
                button.disabled = false;
            }
        });
    }
    bindEdit('memStarFactToggleStar5Btn', () => updateStarImportance(nd, isStar5));
    bindEdit('memStarFactTogglePinBtn', () => toggleStarPin(nd));
    bindEdit('memStarFactSaveBtn', () => saveStarContent(nd));
    bindEdit('memStarFactArchiveBtn', () => archiveStarFact(nd));
}
function bindMemStarmapCanvasEvents() {
    const map = memStarmapState;
    if (map.boundEvents)
        return;
    const canvas = document.getElementById('memStarmapCanvas');
    const tooltip = document.getElementById('memStarmapTooltip');
    if (!canvas)
        return;
    map.boundEvents = true;
    canvas.addEventListener('pointerdown', ev => beginStarDrag(canvas, ev));
    canvas.addEventListener('pointermove', ev => moveStarPointer(canvas, tooltip, ev));
    const finishPointer = (ev) => endStarDrag(canvas, ev);
    canvas.addEventListener('pointerup', finishPointer);
    canvas.addEventListener('pointercancel', finishPointer);
    canvas.addEventListener('pointerleave', () => {
        if (tooltip)
            tooltip.hidden = true;
        map.pressedId = '';
        if (!map.dragNode && !map.panning && map.hoveredId) {
            map.hoveredId = '';
            ensureMemStarmapAnimLoop();
        }
    });
    canvas.addEventListener('dblclick', (ev) => {
        ev.preventDefault();
        const hit = pickMemStarmapNodeAt(ev.clientX, ev.clientY);
        if (hit) {
            map.selectedId = hit.id;
            renderMemStarmapInspector(hit);
            triggerMemStarmapNodeClickFx(hit, { focusCamera: 'center', zoomIn: true });
        }
        else {
            animateMemStarmapToFit();
        }
    });
    canvas.addEventListener('wheel', (ev) => {
        ev.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const mx = ev.clientX - rect.left;
        const my = ev.clientY - rect.top;
        const rawDelta = Math.max(-160, Math.min(160, Number(ev.deltaY) || 0));
        const factor = rawDelta === 0 ? 1 : Math.abs(rawDelta) < 48 ? Math.exp(-rawDelta * 0.0042) : rawDelta < 0 ? 1.18 : 0.847;
        zoomMemStarmapAt(factor, mx, my);
    }, { passive: false });
    if (typeof ResizeObserver === 'function') {
        const roTarget = canvas.parentElement || canvas;
        const ro = new ResizeObserver(() => {
            if (memUiState.topTab !== 'starmap')
                return;
            const cssSize = readMemStarmapCanvasCssSize(canvas, 720, 490);
            const nextW = Math.max(300, cssSize.w);
            const nextH = Math.max(320, cssSize.h);
            const prevW = map.width;
            const prevH = map.height;
            if (prevW > 0 && prevH > 0 && (Math.abs(nextW - prevW) >= 2 || Math.abs(nextH - prevH) >= 2)) {
                const shiftX = (nextW - prevW) * 0.5;
                const shiftY = (nextH - prevH) * 0.5;
                for (const nd of map.nodes) {
                    nd.x += shiftX;
                    nd.y += shiftY;
                }
                drawMemStarmapFrame();
            }
        });
        ro.observe(roTarget);
    }
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            pauseMemStarmapLoop();
        }
        else if (isMemStarmapAmbientEligible()) {
            ensureMemStarmapAnimLoop();
        }
    });
    if (typeof MutationObserver === 'function') {
        const themeMo = new MutationObserver(() => {
            if (memUiState.topTab === 'starmap') {
                drawMemStarmapFrame();
                if (isMemStarmapAmbientEligible())
                    ensureMemStarmapAnimLoop();
            }
        });
        themeMo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }
    document.querySelectorAll('[data-starmap-layer]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const key = btn.dataset.starmapLayer;
            if (!key || !(key in map.layers))
                return;
            map.layers[key] = !map.layers[key];
            if (key === 'peopleOnly' && map.layers.peopleOnly) {
                map.layers.coreFactsOnly = false;
            }
            else if (key === 'coreFactsOnly' && map.layers.coreFactsOnly) {
                map.layers.peopleOnly = false;
            }
            document.querySelectorAll('[data-starmap-layer]').forEach((b) => {
                const k = b.dataset.starmapLayer;
                b.classList.toggle('is-active', Boolean(map.layers[k]));
            });
            const sel = map.selectedId ? map.nodeById.get(map.selectedId) : null;
            renderMemStarmapInspector(sel || null);
            scheduleMemStarmapSettle(48);
        });
    });
}
async function loadMemStarmapTab({ softRefresh = false } = {}) {
    const map = memStarmapState;
    const canvas = document.getElementById('memStarmapCanvas');
    const metaEl = document.getElementById('memStarmapMetaText');
    if (!canvas)
        return;
    bindMemStarmapCanvasEvents();
    const seq = ++map.reqSeq;
    map.inFlight = true;
    if (metaEl && (!softRefresh || !map.nodes.length)) {
        metaEl.textContent = '正在展开喵星羁绊图谱…';
    }
    try {
        const qs = new URLSearchParams({ limitNodes: '140' });
        const tv = String(map.targetValue || '').trim();
        if (tv.startsWith('scope:')) {
            qs.set('scope', tv.slice(6));
        }
        else if (tv) {
            qs.set('groupId', tv);
        }
        const r = await api(('/api/memory-v2/starmap?' + qs.toString()));
        if (seq !== map.reqSeq)
            return;
        if (!r?.ok) {
            if (metaEl && !map.nodes.length) {
                metaEl.textContent = '图谱加载失败：' + (r?.error || '服务暂未响应，点击刷新重试');
            }
            retryStarLoad(softRefresh);
            return;
        }
        map._autoRetried = false;
        const loadedTs = typeof Date !== 'undefined' ? Date.now() : starmapNowMs();
        map.lastLoadedAt = loadedTs;
        if (typeof __memTabFetchAt !== 'undefined' && __memTabFetchAt) {
            __memTabFetchAt.starmap = loadedTs;
        }
        populateStarFilters(r, tv);
        const cssSize = readMemStarmapCanvasCssSize(canvas, 720, 500);
        const w = Math.max(360, cssSize.w);
        const h = Math.max(340, cssSize.h);
        const sizeChanged = Math.abs(w - (map.width || 0)) > 4 || Math.abs(h - (map.height || 0)) > 4;
        map.width = w;
        map.height = h;
        if (!map.bgStars.length || sizeChanged) {
            buildMemStarmapBgStars(w, h);
        }
        const rawNodes = Array.isArray(r.nodes) ? r.nodes : [];
        const rawEdges = Array.isArray(r.edges) ? r.edges : [];
        const graphSig = `${tv}|${rawNodes.map((n) => `${n.id}:${n.importance || ''}:${n.affinity || ''}:${n.noInject ? 1 : 0}:${n.linkedIdentity?.qq || ''}`).join(',')}|${rawEdges.length}`;
        if (softRefresh && map.nodes.length > 0 && map.lastGraphSig === graphSig) {
            updateStarStats(metaEl, r, tv, rawEdges);
            ensureMemStarmapAnimLoop();
            return;
        }
        map.lastGraphSig = graphSig;
        positionStarNodes(rawNodes, planStarOrbits(w, h, rawNodes, rawEdges));
        settleStarGraph(rawNodes, rawEdges, softRefresh);
        updateStarStats(metaEl, r, tv, rawEdges);
        const selNode = map.selectedId ? map.nodeById.get(map.selectedId) : null;
        renderMemStarmapInspector(selNode || null, { animate: false });
        scheduleMemStarmapSettle(softRefresh ? 12 : 36);
    }
    catch (err) {
        if (metaEl && !map.nodes.length) {
            metaEl.textContent = '图谱加载失败：' + (err?.message ?? err);
        }
        retryStarLoad(softRefresh);
    }
    finally {
        if (seq === map.reqSeq)
            map.inFlight = false;
    }
}
function retryStarLoad(softRefresh) {
    const map = memStarmapState;
    if (!softRefresh && !map.nodes.length && !map._autoRetried) {
        map._autoRetried = true;
        setTimeout(() => {
            if (typeof currentConsolePage === 'string' &&
                currentConsolePage === 'memory' &&
                typeof memUiState !== 'undefined' &&
                memUiState.topTab === 'starmap' &&
                !map.nodes.length) {
                void loadMemStarmapTab();
            }
        }, 1200);
    }
}
function settleStarGraph(rawNodes, rawEdges, softRefresh) {
    const map = memStarmapState;
    const visibleAvatars = new Set(rawNodes.map((nd) => memAvatarUid(nd.userId, nd)));
    for (const [uid, image] of map.avatarImgs) {
        if (image === 'ERR' || !visibleAvatars.has(uid))
            map.avatarImgs.delete(uid);
    }
    map.edges = rawEdges;
    map.nodeById = new Map(map.nodes.map((n) => [n.id, n]));
    const nbMap = new Map();
    for (const n of map.nodes)
        nbMap.set(n.id, new Set());
    for (const e of rawEdges) {
        nbMap.get(e.source)?.add(e.target);
        nbMap.get(e.target)?.add(e.source);
    }
    map.neighborsById = nbMap;
    // 同步预热 95 步消除初始抖动，自动适配画布视口后触发群星点亮绽放与 ~36 帧平滑收敛（闲时 0% CPU）
    for (let s = 0; s < 95; s += 1)
        stepMemStarmapPhysics(0.32);
    fitMemStarmapToView();
    for (let idx = 0; idx < map.nodes.length; idx += 1) {
        const nd = map.nodes[idx];
        if (!nd)
            continue;
        if (softRefresh) {
            nd._renderScale = 1;
            nd._scaleVel = 0;
        }
        else {
            nd._renderScale = nd.type === 'group' ? 0.68 : 0.74;
            nd._scaleVel = 2.8 + (idx % 5) * 0.45;
        }
    }
}
function updateStarStats(metaEl, r, tv, rawEdges) {
    const st = r.stats || {};
    if (metaEl) {
        const modeLabel = /^scope:(?:(?:wechat|qq):)?private:/.test(tv) ? '🔒 单好友私聊视图 · ' : '';
        metaEl.textContent = `${modeLabel}节点 ${st.totalNodes || memStarmapState.nodes.length}（群友 ${st.members || 0} · 毛球 ${st.facts || 0} · 手账 ${st.wikis || 0}）· 连线 ${st.totalEdges || rawEdges.length}（羁绊 ${st.relationEdges || 0} · 同好 ${st.sharedTopicEdges || 0}）`;
    }
}
function planStarOrbits(w, h, rawNodes, rawEdges) {
    const cx = w * 0.5;
    const cy = h * 0.5;
    // 按各群成员规模动态扩展轨道半径 + 多群无重叠分区坐标
    const memberCountByGid = new Map();
    for (const nd of rawNodes) {
        if (nd.type === 'member') {
            const gid = resolveNodeHomeGroupId(nd);
            memberCountByGid.set(gid, (memberCountByGid.get(gid) || 0) + 1);
        }
    }
    const groupHubs = rawNodes.filter((n) => n.type === 'group');
    for (const hub of groupHubs) {
        const cnt = memberCountByGid.get(String(hub.groupId || '')) || 1;
        hub.orbitRadius = computeStarmapGroupOrbitRadius(cnt);
    }
    const maxOrbitR = Math.max(115, ...groupHubs.map((g) => g.orbitRadius || 115));
    const hubAnchorByGid = new Map();
    const nonGlobalHubs = groupHubs.filter((n) => n.groupId !== 'global');
    if (groupHubs.length <= 1) {
        if (groupHubs[0])
            hubAnchorByGid.set(String(groupHubs[0].groupId || ''), { x: cx, y: cy, id: groupHubs[0].id });
    }
    else {
        const globalHub = groupHubs.find((n) => n.groupId === 'global');
        const useCenterGlobal = Boolean(globalHub && nonGlobalHubs.length >= 2);
        if (useCenterGlobal) {
            hubAnchorByGid.set('global', { x: cx, y: cy, id: globalHub.id });
        }
        const ringList = useCenterGlobal ? nonGlobalHubs : groupHubs;
        if (ringList.length === 2 && !useCenterGlobal) {
            const sep = maxOrbitR + 135;
            hubAnchorByGid.set(String(ringList[0].groupId || ''), { x: cx - sep, y: cy, id: ringList[0].id });
            hubAnchorByGid.set(String(ringList[1].groupId || ''), { x: cx + sep, y: cy, id: ringList[1].id });
        }
        else {
            const minArcSep = maxOrbitR * 2 + 120;
            const ringR = Math.max(maxOrbitR + 145, minArcSep / (2 * Math.sin(Math.PI / Math.max(2, ringList.length))));
            const orbitRx = ringR * 1.15;
            const orbitRy = ringR * 0.92;
            ringList.forEach((hub, i) => {
                const theta = -Math.PI * 0.5 + (i * Math.PI * 2) / Math.max(1, ringList.length);
                hubAnchorByGid.set(String(hub.groupId || ''), {
                    x: cx + Math.cos(theta) * orbitRx,
                    y: cy + Math.sin(theta) * orbitRy,
                    id: hub.id,
                });
            });
        }
    }
    // 按类型分层径向初值：先放猫窝中心 -> 群友均布在动态轨道环 -> 毛球放所属群友外侧扇区
    const ownerMemberIdByFactId = new Map();
    const factTotalByOwner = new Map();
    for (const e of rawEdges) {
        if (e.kind === 'ownership' &&
            String(e.source || '').startsWith('member:') &&
            String(e.target || '').startsWith('fact:')) {
            ownerMemberIdByFactId.set(e.target, e.source);
            factTotalByOwner.set(e.source, (factTotalByOwner.get(e.source) || 0) + 1);
        }
    }
    return { groupHubs, hubAnchorByGid, cx, cy, memberCountByGid, ownerMemberIdByFactId, factTotalByOwner };
}
document.getElementById('memStarmapGroupFilter')?.addEventListener('change', (ev) => {
    memStarmapState.targetValue = ev.target.value || '';
    memStarmapState.selectedId = '';
    void loadMemStarmapTab();
});
document.getElementById('memStarmapSearchInput')?.addEventListener('input', (ev) => {
    memStarmapState.search = ev.target.value || '';
    ensureMemStarmapAnimLoop();
});
document.getElementById('memStarmapResetViewBtn')?.addEventListener('click', () => {
    animateMemStarmapToFit();
});
document.getElementById('memStarmapZoomReadout')?.addEventListener('click', () => {
    animateMemStarmapToFit();
});
document.getElementById('memStarmapZoomInBtn')?.addEventListener('click', () => {
    zoomMemStarmapAt(1.26);
});
document.getElementById('memStarmapZoomOutBtn')?.addEventListener('click', () => {
    zoomMemStarmapAt(1 / 1.26);
});
document.getElementById('memStarmapRefreshBtn')?.addEventListener('click', () => void loadMemStarmapTab());
if (typeof window !== 'undefined' && window.HakimiViews && typeof window.HakimiViews.register === 'function') {
    try {
        window.HakimiViews.register('memoryStarmap', {
            state: memStarmapState,
            loadMemStarmapTab,
            drawMemStarmapFrame,
            fitMemStarmapToView,
        });
    }
    catch {
        globalThis.noteFallback?.('memory-starmap:fallback:register');
    }
}
