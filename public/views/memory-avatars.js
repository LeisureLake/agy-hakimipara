// Data URIs are shared by the member list and star map. Keep at most
// 128 entries and four million encoded characters, including failed lookups.
const memAvatarDataUriCache = new Map();
const memAvatarInFlightMap = new Map();
const memAvatarRetryAt = new Map();
const memAvatarWaiters = [];
let memAvatarChars = 0;
let memAvatarActive = 0;
function forgetMemAvatar(uid) {
    memAvatarChars -= memAvatarDataUriCache.get(uid)?.length || 0;
    memAvatarDataUriCache.delete(uid);
    memAvatarRetryAt.delete(uid);
}
function readMemAvatar(uid) {
    const value = memAvatarDataUriCache.get(uid);
    if (value === 'ERR' && Date.now() >= (memAvatarRetryAt.get(uid) ?? Infinity)) {
        forgetMemAvatar(uid);
        return;
    }
    if (value) {
        memAvatarDataUriCache.delete(uid);
        memAvatarDataUriCache.set(uid, value);
    }
    return value;
}
function cacheMemAvatar(uid, value) {
    forgetMemAvatar(uid);
    const budget = 4 * 1024 * 1024;
    if (value.length > budget)
        return;
    while (memAvatarDataUriCache.size &&
        (memAvatarDataUriCache.size >= 128 || memAvatarChars + value.length > budget)) {
        forgetMemAvatar(memAvatarDataUriCache.keys().next().value);
    }
    if (value === 'ERR')
        memAvatarRetryAt.set(uid, Date.now() + 30000);
    memAvatarDataUriCache.set(uid, value);
    memAvatarChars += value.length;
}
async function requestMemAvatar(uid) {
    if (memAvatarActive >= 6)
        await new Promise((resolve) => memAvatarWaiters.push(resolve));
    else
        memAvatarActive++;
    let value = 'ERR';
    try {
        const r = await api(`/api/memory-v2/avatar?uid=${encodeURIComponent(uid)}&format=json`);
        if (r?.ok && typeof r.dataUri === 'string' && r.dataUri)
            value = r.dataUri;
    }
    catch {
        // Keep the initial until the next retry window.
        globalThis.noteFallback?.('memory-avatars:fallback:requestMemAvatar.api');
    }
    finally {
        const next = memAvatarWaiters.shift();
        if (next)
            next();
        else
            memAvatarActive--;
    }
    cacheMemAvatar(uid, value);
    return value;
}
function fetchMemAvatarDataUriMcp(uid) {
    const id = String(uid || '').trim();
    if (!id)
        return Promise.resolve('ERR');
    const cached = readMemAvatar(id);
    if (cached)
        return Promise.resolve(cached);
    if (!memAvatarInFlightMap.has(id)) {
        const task = requestMemAvatar(id).finally(() => memAvatarInFlightMap.delete(id));
        memAvatarInFlightMap.set(id, task);
    }
    return memAvatarInFlightMap.get(id);
}
function applyResolvedAvatarToImg(img, val) {
    if (!img || !img.isConnected)
        return;
    if (!val || val === 'ERR') {
        img.style.display = 'none';
        if (img.nextElementSibling)
            img.nextElementSibling.style.display = '';
    }
    else {
        img.src = val;
        img.style.display = 'block';
        if (img.nextElementSibling)
            img.nextElementSibling.style.display = 'none';
    }
}
function loadAvatarViaMcpProxy(img, uid) {
    if (!uid || !img || !img.isConnected)
        return;
    const cached = readMemAvatar(uid);
    if (cached) {
        applyResolvedAvatarToImg(img, cached);
        return;
    }
    void fetchMemAvatarDataUriMcp(uid).then((val) => {
        if (img.dataset.avatarUid === uid)
            applyResolvedAvatarToImg(img, val);
    });
}
function bindAvatarFallbacks(root) {
    if (!root)
        return;
    const isMcp = Boolean(window.__CAT_SIDECAR__?.mcpApp);
    root.querySelectorAll('img[data-avatar-fb]').forEach((img) => {
        const uid = String(img.dataset.avatarUid || '').trim();
        if (isMcp && uid) {
            loadAvatarViaMcpProxy(img, uid);
            return;
        }
        if (img.dataset.avatarBound)
            return;
        img.dataset.avatarBound = '1';
        img.addEventListener('error', () => {
            if (uid && !img.dataset.mcpTried) {
                img.dataset.mcpTried = '1';
                loadAvatarViaMcpProxy(img, uid);
                return;
            }
            img.style.display = 'none';
            if (img.nextElementSibling)
                img.nextElementSibling.style.display = '';
        });
    });
}
// 作用域解析、时间格式化与画像归并纯函数已拆至 public/views/memory-formatters.js
function renderMemAvatarHtml(uid, nickname, large = false, profile = null) {
    const initial = Array.from(String(nickname || uid || '?').trim())[0]?.toUpperCase() || '?';
    const rawUid = memAvatarUid(uid, profile);
    const cls = large ? 'mem-avatar-wrap is-lg' : 'mem-avatar-wrap';
    if (/^\d{5,12}$/.test(rawUid)) {
        const cached = readMemAvatar(rawUid);
        if (cached && cached !== 'ERR') {
            return `<div class="${cls}"><img class="mem-avatar-img" src="${cached}" alt="" data-avatar-fb data-avatar-uid="${esc(rawUid)}"><span style="display:none">${esc(initial)}</span></div>`;
        }
        if (window.__CAT_SIDECAR__?.mcpApp) {
            return `<div class="${cls}"><img class="mem-avatar-img" src="" alt="" data-avatar-fb data-avatar-uid="${esc(rawUid)}" style="display:none"><span>${esc(initial)}</span></div>`;
        }
        const src = `/api/memory-v2/avatar?uid=${encodeURIComponent(rawUid)}`;
        return `<div class="${cls}"><img class="mem-avatar-img" src="${src}" alt="" data-avatar-fb data-avatar-uid="${esc(rawUid)}"><span style="display:none">${esc(initial)}</span></div>`;
    }
    return `<div class="${cls}"><span>${esc(initial)}</span></div>`;
}
function stepMemStarmapPhysics(alpha = 0.25) {
    const map = memStarmapState;
    const nodes = map.nodes;
    const edges = map.edges;
    const nLen = nodes.length;
    if (nLen <= 1)
        return;
    const cx = map.width * 0.5;
    const cy = map.height * 0.5;
    const relDeg = new Map();
    for (const e of edges) {
        if (e.kind !== 'relation' || !isStarmapEdgeVisible(e))
            continue;
        relDeg.set(e.source, (relDeg.get(e.source) || 0) + 1);
        relDeg.set(e.target, (relDeg.get(e.target) || 0) + 1);
    }
    applyStarAnchors(nodes, nLen, cx, cy, alpha);
    repelStarNodes(nodes, nLen, alpha);
    applyStarEdges(nodes, edges, relDeg, alpha);
    separateStarNodes(nodes, nLen);
}
function applyStarAnchors(nodes, nLen, cx, cy, alpha) {
    const map = memStarmapState;
    // 1. 分层径向与锚点约束（防止关系线或外围毛球把成员拉向中心塌缩）
    for (let i = 0; i < nLen; i += 1) {
        const a = nodes[i];
        if (a === map.dragNode || !isStarmapNodeVisible(a))
            continue;
        if (a.type === 'group') {
            const ax = Number.isFinite(a.anchorX) ? a.anchorX : cx;
            const ay = Number.isFinite(a.anchorY) ? a.anchorY : cy;
            a.vx += (ax - a.x) * 0.08 * alpha;
            a.vy += (ay - a.y) * 0.08 * alpha;
        }
        else if (a.type === 'member') {
            const homeHub = a.homeHubId ? map.nodeById.get(a.homeHubId) : null;
            const hx = homeHub ? homeHub.x : Number.isFinite(a.anchorX) ? a.anchorX : cx;
            const hy = homeHub ? homeHub.y : Number.isFinite(a.anchorY) ? a.anchorY : cy;
            const targetR = homeHub?.orbitRadius || 115;
            let dx = a.x - hx;
            let dy = a.y - hy;
            let r = Math.hypot(dx, dy);
            if (r < 0.5) {
                const ang = i * 2.39996;
                dx = Math.cos(ang);
                dy = Math.sin(ang);
                r = 1;
            }
            const minR = Math.max(66, targetR * 0.68);
            const maxR = targetR * 1.32;
            if (r < minR) {
                const push = (minR - r) * 0.16 * alpha;
                a.vx += (dx / r) * push;
                a.vy += (dy / r) * push;
            }
            else if (r > maxR) {
                const pull = (r - maxR) * 0.05 * alpha;
                a.vx -= (dx / r) * pull;
                a.vy -= (dy / r) * pull;
            }
        }
        else {
            const homeHub = a.homeHubId ? map.nodeById.get(a.homeHubId) : null;
            if (homeHub) {
                let dx = a.x - homeHub.x;
                let dy = a.y - homeHub.y;
                let r = Math.hypot(dx, dy);
                if (r < 0.5) {
                    const ang = i * 2.39996;
                    dx = Math.cos(ang);
                    dy = Math.sin(ang);
                    r = 1;
                }
                const minFactR = (homeHub.orbitRadius || 115) + 42;
                if (r < minFactR) {
                    const push = (minFactR - r) * 0.06 * alpha;
                    a.vx += (dx / r) * push;
                    a.vy += (dy / r) * push;
                }
            }
        }
    }
}
function repelStarNodes(nodes, nLen, alpha) {
    // 2. 分类型非对称斥力（外围毛球不得把内圈成员压回中心）
    for (let i = 0; i < nLen; i += 1) {
        const a = nodes[i];
        if (!isStarmapNodeVisible(a))
            continue;
        for (let j = i + 1; j < nLen; j += 1) {
            const b = nodes[j];
            if (!isStarmapNodeVisible(b))
                continue;
            let dx = b.x - a.x;
            let dy = b.y - a.y;
            let distSq = dx * dx + dy * dy;
            if (distSq < 1) {
                dx = (i % 2 === 0 ? 1 : -1) * 0.8;
                dy = (j % 2 === 0 ? 1 : -1) * 0.8;
                distSq = 1.28;
            }
            if (distSq > 160000)
                continue;
            const dist = Math.sqrt(distSq);
            const bothGroups = a.type === 'group' && b.type === 'group';
            const eitherGroup = a.type === 'group' || b.type === 'group';
            const bothMembers = a.type === 'member' && b.type === 'member';
            const memberAndShell = (a.type === 'member' && (b.type === 'fact' || b.type === 'wiki')) ||
                (b.type === 'member' && (a.type === 'fact' || a.type === 'wiki'));
            let baseRep = 560;
            let wA = 1;
            let wB = 1;
            if (bothGroups) {
                baseRep = 4200;
            }
            else if (eitherGroup) {
                baseRep = 1800;
                wA = a.type === 'group' ? 0.1 : 1;
                wB = b.type === 'group' ? 0.1 : 1;
            }
            else if (bothMembers) {
                baseRep = 1450;
            }
            else if (memberAndShell) {
                baseRep = 800;
                wA = a.type === 'member' ? 0.18 : 1;
                wB = b.type === 'member' ? 0.18 : 1;
            }
            const rep = (baseRep * alpha) / distSq;
            const fx = (dx / dist) * rep;
            const fy = (dy / dist) * rep;
            if (a !== memStarmapState.dragNode) {
                a.vx -= fx * wA;
                a.vy -= fy * wA;
            }
            if (b !== memStarmapState.dragNode) {
                b.vx += fx * wB;
                b.vy += fy * wB;
            }
        }
    }
}
function applyStarEdges(nodes, edges, relDeg, alpha) {
    const map = memStarmapState;
    // 3. 刚度解耦弹簧力（hub 强径向定轨；relation/shared_topic 弱切向聚拢 + 度数归一化）
    for (const e of edges) {
        if (!isStarmapEdgeVisible(e))
            continue;
        const s = map.nodeById.get(e.source);
        const t = map.nodeById.get(e.target);
        if (!s || !t)
            continue;
        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const dist = Math.max(1, Math.hypot(dx, dy));
        let ideal = 140;
        let k = 0.0035 * alpha;
        let wS = 1;
        let wT = 1;
        if (e.kind === 'hub') {
            ideal = s.orbitRadius || t.orbitRadius || 115;
            k = 0.085 * alpha;
            wS = s.type === 'group' ? 0.08 : 1;
            wT = t.type === 'group' ? 0.08 : 1;
        }
        else if (e.kind === 'ownership') {
            ideal = 56;
            k = 0.045 * alpha;
            wS = s.type === 'fact' ? 0.85 : 0.15;
            wT = t.type === 'fact' ? 0.85 : 0.15;
        }
        else if (e.kind === 'diary') {
            ideal = (s.orbitRadius || t.orbitRadius || 115) + 74;
            k = 0.035 * alpha;
            wS = s.type === 'group' ? 0.1 : 0.9;
            wT = t.type === 'group' ? 0.1 : 0.9;
        }
        else if (e.kind === 'relation') {
            const sHub = s.homeHubId ? map.nodeById.get(s.homeHubId) : null;
            const tHub = t.homeHubId ? map.nodeById.get(t.homeHubId) : null;
            const homeHubR = Math.max(sHub?.orbitRadius || 0, tHub?.orbitRadius || 0, 115);
            ideal = Math.max(76, Math.min(132, homeHubR * 0.72));
            const degNorm = Math.sqrt(Math.max(1, Math.min(relDeg.get(s.id) || 1, relDeg.get(t.id) || 1)));
            k = (0.009 / degNorm) * alpha;
        }
        const force = (dist - ideal) * k;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        if (s !== map.dragNode) {
            s.vx += fx * wS;
            s.vy += fy * wS;
        }
        if (t !== map.dragNode) {
            t.vx -= fx * wT;
            t.vy -= fy * wT;
        }
    }
    for (const nd of nodes) {
        if (nd === map.dragNode) {
            nd.vx = 0;
            nd.vy = 0;
            continue;
        }
        nd.vx *= 0.78;
        nd.vy *= 0.78;
        nd.x += Math.max(-14, Math.min(14, nd.vx));
        nd.y += Math.max(-14, Math.min(14, nd.vy));
    }
}
function separateStarNodes(nodes, nLen) {
    // 4. 硬碰撞分离通道（2 次迭代，彻底杜绝头像之间或头像与猫窝中心重叠）
    const visible = [];
    const radii = [];
    for (let i = 0; i < nLen; i++) {
        const node = nodes[i];
        if (!isStarmapNodeVisible(node))
            continue;
        visible.push(i);
        radii.push(Number(node.radius) || 6);
    }
    for (let pass = 0; pass < 2; pass += 1) {
        for (let left = 0; left < visible.length; left++) {
            const i = visible[left];
            const a = nodes[i];
            const rA = radii[left];
            for (let right = left + 1; right < visible.length; right++) {
                const j = visible[right];
                const b = nodes[j];
                const rB = radii[right];
                let minDist = rA + rB + 10;
                let wA = 0.5;
                let wB = 0.5;
                if (a.type === 'group' && b.type === 'group') {
                    minDist = (a.orbitRadius || 115) + (b.orbitRadius || 115) + 80;
                }
                else if (a.type === 'group' || b.type === 'group') {
                    const grp = a.type === 'group' ? a : b;
                    const other = a.type === 'group' ? b : a;
                    minDist =
                        other.type === 'member' ? Math.max(rA + rB + 28, (grp.orbitRadius || 115) * 0.55) : rA + rB + 24;
                    wA = a.type === 'group' ? 0 : 1;
                    wB = b.type === 'group' ? 0 : 1;
                }
                else if (a.type === 'member' && b.type === 'member') {
                    minDist = rA + rB + 16;
                }
                else if ((a.type === 'member' && (b.type === 'fact' || b.type === 'wiki')) ||
                    (b.type === 'member' && (a.type === 'fact' || a.type === 'wiki'))) {
                    minDist = rA + rB + 14;
                    wA = a.type === 'member' ? 0.15 : 0.85;
                    wB = b.type === 'member' ? 0.15 : 0.85;
                }
                if (a === memStarmapState.dragNode) {
                    wA = 0;
                    wB = 1;
                }
                else if (b === memStarmapState.dragNode) {
                    wB = 0;
                    wA = 1;
                }
                let dx = b.x - a.x;
                let dy = b.y - a.y;
                let dist = Math.hypot(dx, dy);
                if (dist < minDist) {
                    if (dist < 0.01) {
                        const ang = i * 1.7 + j * 2.39996;
                        dx = Math.cos(ang);
                        dy = Math.sin(ang);
                        dist = 1;
                    }
                    const overlap = (minDist - dist) * 0.85;
                    const nx = dx / dist;
                    const ny = dy / dist;
                    if (wA > 0) {
                        a.x -= nx * overlap * wA;
                        a.y -= ny * overlap * wA;
                    }
                    if (wB > 0) {
                        b.x += nx * overlap * wB;
                        b.y += ny * overlap * wB;
                    }
                }
            }
        }
    }
}
function orderStarNodes({ focusId, focusNeighbors, qLow, matchedIds, focusMix }) {
    const map = memStarmapState;
    const nodeDrawList = [];
    for (const nd of map.nodes) {
        if (!isStarmapNodeVisible(nd))
            continue;
        const isHovered = nd.id === map.hoveredId;
        const isSelected = nd.id === map.selectedId;
        const isFocusTarget = nd.id === focusId;
        const isNeighbor = Boolean(focusNeighbors && focusNeighbors.has(nd.id));
        const isSearchHit = Boolean(qLow && nodeMatchesStarmapSearch(nd, qLow));
        const searchDimNode = Boolean(qLow && !matchedIds.has(nd.id));
        const focusDimNode = focusId && !isHovered && !isSelected && !isFocusTarget && !isNeighbor ? focusMix : 0;
        const dimWeight = searchDimNode ? 1 : focusDimNode;
        const dimmed = dimWeight > 0.55;
        const zPrio = isHovered || isSelected || isSearchHit ? 3 : nd.type === 'group' ? 2 : nd.type === 'member' ? 1 : 0;
        nodeDrawList.push({ nd, isHovered, isSelected, isSearchHit, dimmed, dimWeight, zPrio });
    }
    nodeDrawList.sort((a, b) => a.zPrio - b.zPrio);
    return nodeDrawList;
}
function nodeMatchesStarmapSearch(nd, qLow) {
    if (!qLow)
        return true;
    const hay = `${nd.label || ''} ${nd.content || ''} ${nd.summary || ''} ${nd.factKey || ''} ${nd.category || ''} ${nd.userId || ''} ${(nd.tags || []).join(' ')} ${(nd.aliases || []).join(' ')}`.toLowerCase();
    return hay.includes(qLow);
}
function starmapNodeColor(nd, isDark = true) {
    if (nd.type === 'group')
        return isDark ? '#fbbf24' : '#d97706';
    if (nd.type === 'wiki')
        return isDark ? '#e879f9' : '#c026d3';
    if (nd.type === 'fact') {
        if ((Number(nd.importance) || 3) >= 5)
            return isDark ? '#fbbf24' : '#d97706';
        if (nd.noInject)
            return isDark ? '#818cf8' : '#4f46e5';
        if (nd.clarityTier === 'trace')
            return isDark ? '#94a3b8' : '#64748b';
        if (nd.clarityTier === 'fuzzy')
            return isDark ? '#f59e0b' : '#d97706';
        return isDark ? '#c084fc' : '#8b5cf6';
    }
    if (nd.isOwner)
        return '#f59e0b';
    const aff = Number(nd.affinity) || 0;
    if (aff >= 65)
        return isDark ? '#f472b6' : '#db2777';
    if (aff >= 35)
        return isDark ? '#34d399' : '#059669';
    if (aff >= 10)
        return isDark ? '#38bdf8' : '#0284c7';
    if (aff < 0)
        return isDark ? '#fb7185' : '#e11d48';
    return isDark ? '#94a3b8' : '#64748b';
}
function drawStarmapDiamond(ctx, x, y, r) {
    ctx.beginPath();
    ctx.moveTo(x, y - r * 1.22);
    ctx.lineTo(x + r * 1.05, y);
    ctx.lineTo(x, y + r * 1.22);
    ctx.lineTo(x - r * 1.05, y);
    ctx.closePath();
}
function bindFactRowActions(root, onReload) {
    if (!root)
        return;
    const invokeReload = (info) => onReload?.(info);
    bindFactEdits(root, invokeReload);
    bindFactApprovals(root, invokeReload);
    bindFactHistory(root, invokeReload);
}
function bindFactEdits(root, invokeReload) {
    root.querySelectorAll('[data-fact-noinject]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const fid = Number(btn.dataset.factNoinject);
            const nextNoInject = btn.dataset.noinject !== '1';
            btn.disabled = true;
            try {
                const r = await api('/api/memory-v2/fact-update', 'POST', { id: fid, noInject: nextNoInject });
                if (r?.ok) {
                    showConsoleToast(nextNoInject ? '📌 已设为永久记忆卡（0 自动注入且永不清理）' : '📤 已恢复自动按需注入');
                    invokeReload({
                        action: 'noinject',
                        id: fid,
                        noInject: nextNoInject,
                        rowEl: btn.closest?.('.mem-fact-item'),
                        response: r,
                    });
                }
                else {
                    showConsoleToast('⚠️ 操作失败');
                }
            }
            finally {
                if (btn.isConnected)
                    btn.disabled = false;
            }
        });
    });
    root.querySelectorAll('[data-fact-meta-toggle]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const box = root.querySelector(`[data-fact-meta-box="${btn.dataset.factMetaToggle}"]`);
            if (box)
                box.hidden = !box.hidden;
        });
    });
    root.querySelectorAll('[data-fact-save]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            if (btn.disabled)
                return;
            const fid = Number(btn.dataset.factSave);
            const patch = {
                category: root.querySelector(`[data-fedit-cat="${fid}"]`)?.value,
                kind: root.querySelector(`[data-fedit-kind="${fid}"]`)?.value || 'fact',
                importance: Number(root.querySelector(`[data-fedit-imp="${fid}"]`)?.value) || 3,
                factKey: root.querySelector(`[data-fedit-key="${fid}"]`)?.value?.trim() || '',
                eventDate: root.querySelector(`[data-fedit-date="${fid}"]`)?.value?.trim() || '',
                content: root.querySelector(`[data-fedit-content="${fid}"]`)?.value?.trim() || '',
                noInject: Boolean(root.querySelector(`[data-fedit-noinject="${fid}"]`)?.checked),
            };
            btn.disabled = true;
            let r;
            try {
                r = await api('/api/memory-v2/fact-update', 'POST', { id: fid, ...patch });
            }
            catch {
                showConsoleToast('未收到保存结果，请检查连接后再确认记忆内容。');
                return;
            }
            finally {
                btn.disabled = false;
            }
            if (r?.ok) {
                showConsoleToast('✅ 已更新记忆条目');
                invokeReload({
                    action: 'update',
                    id: fid,
                    patch,
                    rowEl: btn.closest?.('.mem-fact-item'),
                    response: r,
                });
            }
            else {
                showConsoleToast('⚠️ 更新失败：请检查内容长度 (4~500 字)');
            }
        });
    });
}
function bindFactApprovals(root, invokeReload) {
    root.querySelectorAll('[data-habit-id]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            if (btn.disabled)
                return;
            const id = Number(btn.dataset.habitId);
            const action = btn.dataset.review;
            btn.disabled = true;
            try {
                const result = await api('/api/memory-v2/habit-review', 'POST', { id, action });
                if (!result?.ok)
                    throw new Error();
                invokeReload({ action: 'habit', review: action, id, rowEl: btn.closest('.mem-fact-item') });
                showConsoleToast(action === 'reset_feedback' ? '已清除本项反馈' : '句尾联想设置已更新');
            }
            catch {
                showConsoleToast('更新失败，请刷新并核对来源经历');
            }
            finally {
                btn.disabled = false;
            }
        });
    });
    root.querySelectorAll('[data-topic-id]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            if (btn.disabled)
                return;
            const id = Number(btn.dataset.topicId);
            const enabled = btn.dataset.enabled === '1';
            btn.disabled = true;
            try {
                const result = await api('/api/memory-v2/topic-approval', 'POST', { id, enabled });
                if (!result?.ok)
                    throw new Error();
                invokeReload({ action: 'topic', id, enabled, rowEl: btn.closest('.mem-fact-item') });
                showConsoleToast(enabled ? '已允许本私聊使用主题词' : '已撤销主动话题');
            }
            catch {
                showConsoleToast('话题更新失败，请刷新后重试');
            }
            finally {
                btn.disabled = false;
            }
        });
    });
}
function bindFactHistory(root, invokeReload) {
    root.querySelectorAll('[data-fact-archive]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            if (btn.disabled)
                return;
            const fid = Number(btn.dataset.factArchive);
            btn.disabled = true;
            try {
                const r = await api('/api/memory-v2/fact-archive', 'POST', { id: fid });
                if (r?.ok === false) {
                    showConsoleToast('⚠️ 归档失败');
                    return;
                }
                showConsoleToast('📦 已归档，可在「关系与归档 / 历史归档」中恢复');
                invokeReload({ action: 'archive', id: fid, rowEl: btn.closest?.('.mem-fact-item'), response: r });
            }
            finally {
                if (btn.isConnected)
                    btn.disabled = false;
            }
        });
    });
    root.querySelectorAll('[data-fact-undo-supersede]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const fid = Number(btn.dataset.factUndoSupersede);
            btn.disabled = true;
            try {
                const r = await api('/api/memory-v2/fact-undo-supersede', 'POST', { id: fid });
                if (r?.ok) {
                    const succTip = r.archivedSuccessorId ? `，并归档新条目 #${r.archivedSuccessorId}` : '';
                    showConsoleToast(`⏪ 已撤销取代：恢复旧记忆 #${r.restoredId || fid}${succTip}`);
                    invokeReload({
                        action: 'undo-supersede',
                        id: fid,
                        rowEl: btn.closest?.('.mem-fact-item'),
                        response: r,
                    });
                }
                else {
                    showConsoleToast('⚠️ 撤销取代失败：' + (r?.reason || '未知原因'));
                }
            }
            finally {
                if (btn.isConnected)
                    btn.disabled = false;
            }
        });
    });
    root.querySelectorAll('[data-fact-restore]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            if (btn.disabled)
                return;
            const fid = Number(btn.dataset.factRestore);
            btn.disabled = true;
            try {
                const r = await api('/api/memory-v2/fact-restore', 'POST', { id: fid });
                if (r?.ok === false) {
                    showConsoleToast('⚠️ 恢复失败');
                    return;
                }
                showConsoleToast('↺ 已恢复记忆条目');
                invokeReload({ action: 'restore', id: fid, rowEl: btn.closest?.('.mem-fact-item'), response: r });
            }
            finally {
                if (btn.isConnected)
                    btn.disabled = false;
            }
        });
    });
    root.querySelectorAll('[data-mem-del-fact]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            if (btn.disabled)
                return;
            const fid = Number(btn.dataset.memDelFact);
            btn.disabled = true;
            try {
                const r = await api('/api/memory-v2/fact-delete', 'POST', { id: fid });
                if (r?.ok === false) {
                    showConsoleToast('⚠️ 删除失败');
                    return;
                }
                showConsoleToast('🗑 已永久删除');
                invokeReload({ action: 'delete', id: fid, rowEl: btn.closest?.('.mem-fact-item'), response: r });
            }
            finally {
                if (btn.isConnected)
                    btn.disabled = false;
            }
        });
    });
}
function bindAffectionTableRow(tr) {
    const gid = tr.dataset.affGid;
    const uid = tr.dataset.affUid;
    const nick = tr.dataset.affNick;
    const sl = tr.querySelector('[data-aff-slider]');
    const num = tr.querySelector('[data-aff-num]');
    const trustInp = tr.querySelector('[data-aff-trust]');
    const intInp = tr.querySelector('[data-aff-intimacy]');
    const noteInp = tr.querySelector('[data-aff-note]');
    const badgeCell = tr.querySelector('[data-aff-cell-badge]');
    const barEl = tr.querySelector('[data-aff-bar]');
    const lockBtn = tr.querySelector('[data-aff-lock-btn]');
    const syncRowVisual = (val) => {
        const s = Math.min(100, Math.max(-20, Math.round((Number(val) || 0) * 10) / 10));
        const st = resolveAffectionStageUi(s);
        const lockedNow = lockBtn?.dataset.locked === '1';
        if (badgeCell) {
            const firstDiv = badgeCell.querySelector('div');
            if (firstDiv)
                firstDiv.innerHTML = renderAffectionBadgeHtml(s, lockedNow, true);
        }
        if (barEl) {
            barEl.style.width = `${computeAffBarPctUi(s)}%`;
            barEl.style.background = st.color;
        }
    };
    sl?.addEventListener('input', () => {
        if (num)
            num.value = sl.value;
        syncRowVisual(sl.value);
    });
    num?.addEventListener('input', () => {
        if (sl)
            sl.value = num.value;
        syncRowVisual(num.value);
    });
    lockBtn?.addEventListener('click', async () => {
        lockBtn.disabled = true;
        const nextLocked = lockBtn.dataset.locked !== '1';
        try {
            const resp = await api('/api/memory-v2/affection/set', 'POST', {
                groupId: gid,
                userId: uid,
                nickname: nick,
                locked: nextLocked,
                note: noteInp?.value?.trim(),
                reason: nextLocked ? '好感度面板一键锁定' : '好感度面板解除锁定',
            });
            if (resp?.ok) {
                showConsoleToast(nextLocked ? `🔒 已锁定「${nick}」的好感度条目` : `🔓 已解锁「${nick}」的好感度条目`);
                await loadMemAffectionTab();
                void refreshSqliteMemoryOverview();
            }
        }
        finally {
            lockBtn.disabled = false;
        }
    });
    tr.querySelector('[data-aff-save-btn]')?.addEventListener('click', async function () {
        this.disabled = true;
        try {
            const scoreVal = Number(num?.value ?? 0);
            const trustVal = Number(trustInp?.value ?? 0);
            const intimacyVal = Number(intInp?.value ?? 0);
            const noteVal = noteInp?.value?.trim() || '';
            const resp = await api('/api/memory-v2/affection/set', 'POST', {
                groupId: gid,
                userId: uid,
                nickname: nick,
                affinity: scoreVal,
                trust: trustVal,
                intimacy: intimacyVal,
                note: noteVal,
                reason: noteVal || '好感度表格手动改分',
            });
            if (resp?.ok) {
                showConsoleToast(`💗 已保存「${nick}」好感度：${resp.afterScore}【${resp.stage?.label || ''}】`);
                await loadMemAffectionTab();
                void refreshSqliteMemoryOverview();
            }
            else {
                showConsoleToast('❌ ' + (resp?.error || '保存失败'));
            }
        }
        finally {
            this.disabled = false;
        }
    });
    tr.querySelector('[data-aff-eval-btn]')?.addEventListener('click', async function () {
        this.disabled = true;
        const orig = this.textContent;
        this.textContent = '⏳…';
        try {
            const resp = await api('/api/memory-v2/affection/eval', 'POST', { groupId: gid, userId: uid });
            if (resp?.ok && resp.result) {
                const sign = (resp.result.appliedDelta || 0) > 0 ? '+' : '';
                const damp = resp.result.damped && resp.result.damperNote ? ` [${resp.result.damperNote}]` : '';
                showConsoleToast(`✨ ${nick}: ${resp.result.beforeScore} → ${resp.result.afterScore} (${sign}${resp.result.appliedDelta || 0})${damp} · ${resp.evaluation?.reason || ''}`);
                await loadMemAffectionTab();
                void refreshSqliteMemoryOverview();
            }
            else {
                showConsoleToast('⚠️ ' + (resp?.error || 'AI 评估未完成'));
            }
        }
        finally {
            this.disabled = false;
            this.textContent = orig;
        }
    });
    tr.querySelector('[data-aff-jump-btn]')?.addEventListener('click', () => {
        const targetGid = normalizeMemGroupId(gid);
        memUiState.groupId = targetGid;
        const gSel = memNode('memGroupFilter');
        if (gSel)
            gSel.value = targetGid;
        memUiState.filter = 'all';
        selectMemoryProfile(`${targetGid}:${uid}`);
        setMemTopTab('users');
        renderMemMemberList();
    });
}
function renderAffectionStages(r) {
    // 渲染六级关系分布筛选条
    const sc = r.stageCounts || {};
    const stageBar = document.getElementById('affStageBar');
    if (stageBar) {
        const allActive = !memUiState.affStageFilter && !memUiState.affLockedOnly;
        const pills = [
            `<button type="button" class="mem-filter-pill${allActive ? ' is-active' : ''}" data-aff-stage="">全部 (${sc.total || 0})</button>`,
            ...AFF_UI_STAGES.map((st) => {
                const isAct = memUiState.affStageFilter === st.key && !memUiState.affLockedOnly;
                return `<button type="button" class="mem-filter-pill${isAct ? ' is-active' : ''}" data-aff-stage="${st.key}" title="${esc(st.range)}：${esc(st.hint)}">${st.icon} ${esc(st.label)} (${sc[st.key] || 0})</button>`;
            }),
            `<button type="button" class="mem-filter-pill${memUiState.affLockedOnly ? ' is-active' : ''}" data-aff-locked="1">🔒 已锁定 (${sc.locked || 0})</button>`,
        ];
        if (patchHtmlIfChanged(stageBar, pills.join(''))) {
            stageBar.querySelectorAll('[data-aff-stage]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    memUiState.affLockedOnly = false;
                    memUiState.affStageFilter = btn.dataset.affStage || '';
                    void loadMemAffectionTab();
                });
            });
            stageBar.querySelector('[data-aff-locked]')?.addEventListener('click', () => {
                memUiState.affLockedOnly = !memUiState.affLockedOnly;
                if (memUiState.affLockedOnly)
                    memUiState.affStageFilter = '';
                void loadMemAffectionTab();
            });
        }
    }
}
function renderAffectionLogs(r) {
    // 渲染最近好感度变动与阻尼防崩日志
    const logsBox = document.getElementById('affRecentLogsList');
    const logs = Array.isArray(r.recentLogs) ? r.recentLogs : [];
    if (logsBox) {
        patchHtmlIfChanged(logsBox, logs.length
            ? logs
                .map((lg) => {
                const sign = lg.appliedDelta > 0 ? '+' : '';
                const rawDiff = lg.damped
                    ? ` <span class="meta">（原始 ${lg.rawDelta > 0 ? '+' : ''}${lg.rawDelta}）</span>`
                    : '';
                const dampPill = lg.damped && lg.damperNote
                    ? `<span class="mem-cat-pill apple-badge-emerald">🛡️ ${esc(lg.damperNote)}</span> `
                    : lg.damperNote
                        ? `<span class="mem-cat-pill">${esc(lg.damperNote)}</span> `
                        : '';
                return `<div class="mem-event-row">
            <div style="flex:1;min-width:0">
              <div><b>${esc(lg.nickname || lg.userId)}</b> · ${renderAffectionBadgeHtml(lg.afterScore, false, false)} <b>${lg.beforeScore} → ${lg.afterScore}</b> (${sign}${lg.appliedDelta})${rawDiff} ${dampPill}</div>
              <div class="meta">${formatMemTime(lg.createdAt)} · 来源:${esc(lg.source)} · ${esc(lg.scope)} · ${esc(lg.reason || '—')}</div>
            </div>
          </div>`;
            })
                .join('')
            : '<div class="mem-empty-hint">暂无好感度变动记录，对话触发动态评分或手动改分后将在此显示。</div>');
    }
}
let memAffReqSeq = 0;
let memAffConfigLoaded = false;
// 初次加载时若星图特效脚本尚未就绪，仍按相同的图层、尺寸和视口绘制节点与关系。
function drawStarOverview({ ctx, w, h, nowMs, isDark }) {
    const map = memStarmapState;
    stepMemStarmapMeteors(nowMs, w, h);
    ctx.translate(map.panX, map.panY);
    ctx.scale(map.scale, map.scale);
    ctx.strokeStyle = isDark ? 'rgba(125,211,252,.35)' : 'rgba(37,99,235,.35)';
    ctx.beginPath();
    for (const edge of map.edges) {
        if (!isStarmapEdgeVisible(edge))
            continue;
        const from = map.nodeById.get(edge.source);
        const to = map.nodeById.get(edge.target);
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
    }
    ctx.stroke();
    for (const node of map.nodes) {
        if (!isStarmapNodeVisible(node))
            continue;
        ctx.fillStyle = starmapNodeColor(node, isDark);
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
        ctx.fill();
        if (node.label)
            ctx.fillText(node.label, node.x + node.radius + 2, node.y);
    }
}
