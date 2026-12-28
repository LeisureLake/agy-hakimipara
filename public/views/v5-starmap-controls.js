function stepMemStarmapVisualSprings(dtSec, nowMs) {
    const map = memStarmapState;
    let active = false;
    const dt = Math.min(0.034, Math.max(0.004, dtSec));
    // 1) 相机弹簧（连续缩放采用 Apple .snappy 近临界紧致阻尼 zeta≈0.83，点击飞行对焦采用 .smooth 临界阻尼 zeta≈0.96 零晃动）
    if (map.camMode === 'zoom') {
        const curLog = Math.log(Math.max(0.2, map.scale));
        const tgtLog = Math.log(Math.max(0.2, map.targetScale));
        const diff = tgtLog - curLog;
        map.logScaleVel += (diff * 300 - map.logScaleVel * 28.8) * dt;
        const nextLog = curLog + map.logScaleVel * dt;
        const nextScale = Math.min(3.8, Math.max(0.28, Math.exp(nextLog)));
        map.scale = nextScale;
        map.panX = map.zoomAnchorSx - map.zoomAnchorWx * nextScale;
        map.panY = map.zoomAnchorSy - map.zoomAnchorWy * nextScale;
        map.targetPanX = map.panX;
        map.targetPanY = map.panY;
        if (Math.abs(diff) > 0.0006 || Math.abs(map.logScaleVel) > 0.004) {
            active = true;
        }
        else {
            map.scale = map.targetScale;
            map.panX = map.zoomAnchorSx - map.zoomAnchorWx * map.scale;
            map.panY = map.zoomAnchorSy - map.zoomAnchorWy * map.scale;
            map.logScaleVel = 0;
            map.camMode = 'idle';
        }
    }
    else if (map.camMode === 'fly') {
        const dx = map.targetPanX - map.panX;
        const dy = map.targetPanY - map.panY;
        const ds = map.targetScale - map.scale;
        const k = 260;
        const d = 30.8;
        map.panVelX += (dx * k - map.panVelX * d) * dt;
        map.panVelY += (dy * k - map.panVelY * d) * dt;
        map.scaleVel += (ds * 270 - map.scaleVel * 31.2) * dt;
        map.panX += map.panVelX * dt;
        map.panY += map.panVelY * dt;
        map.scale = Math.min(3.8, Math.max(0.28, map.scale + map.scaleVel * dt));
        if (Math.hypot(dx, dy) > 0.35 ||
            Math.hypot(map.panVelX, map.panVelY) > 2.2 ||
            Math.abs(ds) > 0.0008 ||
            Math.abs(map.scaleVel) > 0.005) {
            active = true;
        }
        else {
            map.panX = map.targetPanX;
            map.panY = map.targetPanY;
            map.scale = map.targetScale;
            map.panVelX = 0;
            map.panVelY = 0;
            map.scaleVel = 0;
            map.camMode = 'idle';
        }
    }
    // 2) 节点个体弹性按压 / 悬停 / 点击 Q 弹绽放
    const qLow = map.search.trim().toLowerCase();
    for (const nd of map.nodes) {
        if (!isStarmapNodeVisible(nd))
            continue;
        const isPressed = nd.id === map.pressedId;
        const isSelected = nd.id === map.selectedId;
        const isHovered = nd.id === map.hoveredId;
        const isHit = Boolean(qLow && nodeMatchesStarmapSearch(nd, qLow));
        const targetMult = isPressed ? 0.86 : isSelected ? 1.28 : isHovered ? 1.16 : isHit ? 1.12 : 1;
        const cur = Number.isFinite(nd._renderScale) ? nd._renderScale : targetMult;
        let vel = Number.isFinite(nd._scaleVel) ? nd._scaleVel : 0;
        const diff = targetMult - cur;
        if (Math.abs(diff) > 0.002 || Math.abs(vel) > 0.012) {
            vel += (diff * 340 - vel * 18.5) * dt;
            nd._renderScale = Math.max(0.45, Math.min(1.85, cur + vel * dt));
            nd._scaleVel = vel;
            active = true;
        }
        else {
            nd._renderScale = targetMult;
            nd._scaleVel = 0;
        }
    }
    // 3) 点击冲击波涟漪、相连星轨光子流光生命周期与聚焦遮罩平滑插值
    const wantFocusMix = map.hoveredId || map.selectedId ? 1 : 0;
    if (map.hoveredId || map.selectedId) {
        map.activeFocusId = map.hoveredId || map.selectedId;
    }
    const curFocusMix = Number(map.focusMix) || 0;
    if (Math.abs(wantFocusMix - curFocusMix) > 0.006) {
        const blend = 1 - Math.exp(-dt * 18);
        map.focusMix = curFocusMix + (wantFocusMix - curFocusMix) * blend;
        active = true;
    }
    else {
        map.focusMix = wantFocusMix;
        if (wantFocusMix === 0)
            map.activeFocusId = '';
    }
    if (Array.isArray(map.ripples) && map.ripples.length) {
        map.ripples = map.ripples.filter((rp) => nowMs - rp.bornAt <= 720);
        if (map.ripples.length > 0)
            active = true;
    }
    if (map.edgePulseOriginId && nowMs - map.edgePulseAt <= 660) {
        active = true;
    }
    else if (map.edgePulseOriginId) {
        map.edgePulseOriginId = '';
    }
    return active;
}
function zoomMemStarmapAt(factor, anchorSx, anchorSy) {
    const map = memStarmapState;
    const sx = Number.isFinite(anchorSx) ? anchorSx : (map.width || 720) * 0.5;
    const sy = Number.isFinite(anchorSy) ? anchorSy : (map.height || 500) * 0.5;
    const keepAnchor = map.camMode === 'zoom' &&
        Math.hypot(sx - map.zoomAnchorSx, sy - map.zoomAnchorSy) < 22;
    if (!keepAnchor) {
        map.zoomAnchorSx = sx;
        map.zoomAnchorSy = sy;
        map.zoomAnchorWx = (sx - map.panX) / map.scale;
        map.zoomAnchorWy = (sy - map.panY) / map.scale;
        map.targetScale = map.scale;
    }
    const baseTarget = map.camMode === 'zoom' ? map.targetScale : map.scale;
    const nextTarget = Math.min(3.2, Math.max(0.35, baseTarget * factor));
    // 触及上下边界时注入轻微橡皮筋回弹速度，正常区间平滑累积弹簧势能
    if ((factor > 1 && baseTarget >= 3.19) || (factor < 1 && baseTarget <= 0.351)) {
        map.logScaleVel += factor > 1 ? 0.45 : -0.45;
    }
    map.targetScale = nextTarget;
    map.camMode = 'zoom';
    ensureMemStarmapAnimLoop();
}
function flyMemStarmapCameraTo(targetPanX, targetPanY, targetScale) {
    const map = memStarmapState;
    map.targetScale = Math.min(3.2, Math.max(0.35, Number(targetScale) || map.scale));
    map.targetPanX = Number(targetPanX) || 0;
    map.targetPanY = Number(targetPanY) || 0;
    map.camMode = 'fly';
    ensureMemStarmapAnimLoop();
}
function animateMemStarmapToFit(padding = 44) {
    const fit = computeMemStarmapFitBox(padding);
    flyMemStarmapCameraTo(fit.panX, fit.panY, fit.scale);
}
function triggerMemStarmapNodeClickFx(nd, { focusCamera = 'edge', zoomIn = false } = {}) {
    const map = memStarmapState;
    if (!nd)
        return;
    const nowMs = starmapNowMs();
    const baseColor = starmapNodeColor(nd, true);
    const baseR = Number(nd.radius) || 8;
    // 1) 主节点 Q 弹绽放脉冲 + 一跳邻居节点微弹共鸣
    nd._scaleVel = (Number(nd._scaleVel) || 0) + 6.4;
    const nbs = map.neighborsById.get(nd.id);
    if (nbs) {
        for (const nbId of nbs) {
            const nb = map.nodeById.get(nbId);
            if (nb && isStarmapNodeVisible(nb)) {
                nb._scaleVel = (Number(nb._scaleVel) || 0) + 2.3;
            }
        }
    }
    // 2) 双层星环冲击波涟漪 + 8 颗飞散星尘
    const sparks = [];
    for (let i = 0; i < 8; i += 1) {
        const ang = (i * Math.PI * 2) / 8 + (nowMs % 17) * 0.04;
        sparks.push({
            ang,
            dist: baseR * 1.8 + 18 + (i % 3) * 10,
            r: 1.4 + (i % 2) * 0.8,
            white: i % 2 === 0,
        });
    }
    map.ripples.push({
        x: nd.x,
        y: nd.y,
        baseR,
        color: baseColor,
        bornAt: nowMs,
        sparks,
    });
    if (map.ripples.length > 6) {
        map.ripples.shift();
    }
    // 3) 沿所有相连羁绊星轨发射光子流光脉冲
    map.edgePulseOriginId = nd.id;
    map.edgePulseAt = nowMs;
    // 4) 镜头弹性联动对焦
    const w = map.width || 720;
    const h = map.height || 500;
    if (zoomIn || focusCamera === 'center') {
        const nextScale = zoomIn ? Math.min(2.2, Math.max(map.scale * 1.28, 1.32)) : map.scale;
        flyMemStarmapCameraTo(w * 0.5 - nd.x * nextScale, h * 0.5 - nd.y * nextScale, nextScale);
    }
    else if (focusCamera === 'edge') {
        const sx = nd.x * map.scale + map.panX;
        const sy = nd.y * map.scale + map.panY;
        const marginX = w * 0.2;
        const marginY = h * 0.2;
        const nearEdge = sx < marginX || sx > w - marginX || sy < marginY || sy > h - marginY;
        const pullRatio = nearEdge ? 0.72 : 0.16;
        const idealPanX = w * 0.5 - nd.x * map.scale;
        const idealPanY = h * 0.5 - nd.y * map.scale;
        flyMemStarmapCameraTo(map.panX + (idealPanX - map.panX) * pullRatio, map.panY + (idealPanY - map.panY) * pullRatio, map.scale);
    }
    else {
        ensureMemStarmapAnimLoop();
    }
}
function pickMemStarmapNodeAt(clientX, clientY) {
    const map = memStarmapState;
    const canvas = document.getElementById('memStarmapCanvas');
    if (!canvas)
        return null;
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const wx = (sx - map.panX) / map.scale;
    const wy = (sy - map.panY) / map.scale;
    let best = null;
    let bestPrio = -1;
    let bestDist = Infinity;
    for (let i = map.nodes.length - 1; i >= 0; i -= 1) {
        const nd = map.nodes[i];
        if (!isStarmapNodeVisible(nd))
            continue;
        const mult = Math.max(1, Number(nd._renderScale) || 1);
        const hitR = Math.max(10, (Number(nd.radius) || 6) * mult + 5);
        const d = Math.hypot(wx - nd.x, wy - nd.y);
        if (d > hitR)
            continue;
        const prio = nd.type === 'group' ? 2 : nd.type === 'member' ? 1 : 0;
        if (prio > bestPrio || (prio === bestPrio && d < bestDist)) {
            best = nd;
            bestPrio = prio;
            bestDist = d;
        }
    }
    return best;
}
function beginStarDrag(canvas, ev) {
    const map = memStarmapState;
    if (ev.button !== undefined && ev.button !== 0)
        return;
    ev.preventDefault();
    const hit = pickMemStarmapNodeAt(ev.clientX, ev.clientY);
    map.movedDuringDrag = false;
    map.dragStartX = ev.clientX;
    map.dragStartY = ev.clientY;
    canvas.setPointerCapture?.(ev.pointerId);
    canvas.classList.add('is-dragging');
    if (hit) {
        map.dragNode = hit;
        map.pressedId = hit.id;
        scheduleMemStarmapSettle(18);
    }
    else {
        map.camMode = 'idle';
        map.targetScale = map.scale;
        map.targetPanX = map.panX;
        map.targetPanY = map.panY;
        map.logScaleVel = 0;
        map.scaleVel = 0;
        map.panVelX = 0;
        map.panVelY = 0;
        map.panning = true;
    }
}
function moveStarPointer(canvas, tooltip, ev) {
    const map = memStarmapState;
    const rect = canvas.getBoundingClientRect();
    if (map.dragNode) {
        const dx = ev.clientX - map.dragStartX;
        const dy = ev.clientY - map.dragStartY;
        if (Math.hypot(dx, dy) > 3) {
            map.movedDuringDrag = true;
            map.pressedId = '';
        }
        map.dragNode.x = (ev.clientX - rect.left - map.panX) / map.scale;
        map.dragNode.y = (ev.clientY - rect.top - map.panY) / map.scale;
        scheduleMemStarmapSettle(10);
        return;
    }
    if (map.panning) {
        const dx = ev.clientX - map.dragStartX;
        const dy = ev.clientY - map.dragStartY;
        if (Math.hypot(dx, dy) > 3)
            map.movedDuringDrag = true;
        map.panX += dx;
        map.panY += dy;
        map.targetPanX = map.panX;
        map.targetPanY = map.panY;
        map.dragStartX = ev.clientX;
        map.dragStartY = ev.clientY;
        drawMemStarmapFrame();
        return;
    }
    const hit = pickMemStarmapNodeAt(ev.clientX, ev.clientY);
    const nextHover = hit ? hit.id : '';
    if (nextHover !== map.hoveredId) {
        map.hoveredId = nextHover;
        canvas.style.cursor = hit ? 'pointer' : 'grab';
        ensureMemStarmapAnimLoop();
    }
    if (tooltip) {
        if (hit) {
            const factClaritySuffix = hit.type === 'fact' && hit.clarityLabel
                ? `(${hit.clarityLabel}${hit.firstEraProtected ? '·🌱初遇' : ''})`
                : '';
            const typeTag = hit.type === 'member'
                ? hit.isOwner
                    ? '👑 主人'
                    : `🐾 群友${hit.stageLabel ? `(${hit.stageLabel})` : ''}`
                : hit.type === 'fact'
                    ? `🧶 记忆${factClaritySuffix}`
                    : hit.type === 'wiki'
                        ? '📔 手账'
                        : '🐾 猫窝';
            const desc = hit.content || hit.summary || hit.relation || '';
            tooltip.innerHTML = `<b>${esc(typeTag)} · ${esc(hit.label)}</b>${desc ? `<div style="margin-top:2px;opacity:.86">${esc(String(desc).slice(0, 72))}</div>` : ''}`;
            tooltip.style.left = `${Math.min(rect.width - 250, Math.max(8, ev.clientX - rect.left + 14))}px`;
            tooltip.style.top = `${Math.min(rect.height - 70, Math.max(8, ev.clientY - rect.top + 14))}px`;
            tooltip.hidden = false;
        }
        else {
            tooltip.hidden = true;
        }
    }
}
function endStarDrag(canvas, ev) {
    const map = memStarmapState;
    canvas.classList.remove('is-dragging');
    const wasNode = map.dragNode;
    const moved = map.movedDuringDrag;
    map.pressedId = '';
    map.dragNode = null;
    map.panning = false;
    if (!moved && ev.type === 'pointerup') {
        const hit = wasNode || pickMemStarmapNodeAt(ev.clientX, ev.clientY);
        const prevSelectedId = map.selectedId;
        const nextSelectedId = hit ? hit.id : '';
        map.selectedId = nextSelectedId;
        if (hit) {
            renderMemStarmapInspector(hit, { animate: prevSelectedId !== nextSelectedId });
            triggerMemStarmapNodeClickFx(hit, { focusCamera: 'edge', zoomIn: false });
        }
        else if (prevSelectedId) {
            renderMemStarmapInspector(null, { animate: false });
            ensureMemStarmapAnimLoop();
        }
        else {
            ensureMemStarmapAnimLoop();
        }
    }
    else {
        ensureMemStarmapAnimLoop();
    }
}
async function updateStarImportance(nd, isStar5) {
    const nextImp = isStar5 ? 3 : 5;
    const res = await api('/api/memory-v2/fact-update', 'POST', { id: nd.factId, importance: nextImp });
    if (res?.ok) {
        nd.importance = nextImp;
        nd.radius = Math.round((3.4 + nextImp * 0.65 + (nd.noInject ? 0.8 : 0)) * 10) / 10;
        showConsoleToast(nextImp >= 5 ? '⭐ 已升级为 ★5 核心置顶记忆' : '已恢复为 ★3 普通记忆');
        renderMemStarmapInspector(nd);
        drawMemStarmapFrame();
        void refreshSqliteMemoryOverview();
    }
}
async function toggleStarPin(nd) {
    const nextPin = !nd.noInject;
    const res = await api('/api/memory-v2/fact-update', 'POST', { id: nd.factId, noInject: nextPin });
    if (res?.ok) {
        nd.noInject = nextPin;
        showConsoleToast(nextPin ? '📌 已设为永久记忆卡（0 自动注入且永不清理）' : '📤 已恢复按需自动注入');
        renderMemStarmapInspector(nd);
        drawMemStarmapFrame();
    }
}
async function saveStarContent(nd) {
    const nextKey = document.getElementById('memStarFactKeyInp')?.value?.trim() || '';
    const nextContent = document.getElementById('memStarFactContentInp')?.value?.trim() || '';
    const res = await api('/api/memory-v2/fact-update', 'POST', {
        id: nd.factId,
        factKey: nextKey,
        content: nextContent,
    });
    if (res?.ok) {
        nd.factKey = nextKey;
        nd.content = nextContent;
        nd.label = nextContent.slice(0, 26);
        showConsoleToast('✅ 已在图谱中更新记忆内容');
        renderMemStarmapInspector(nd);
        drawMemStarmapFrame();
        void refreshSqliteMemoryOverview();
    }
    else {
        showConsoleToast('⚠️ 更新失败：请确认字数在 4~500 字之间');
    }
}
async function archiveStarFact(nd) {
    const map = memStarmapState;
    const res = await api('/api/memory-v2/fact-archive', 'POST', { id: nd.factId });
    if (res?.ok !== false) {
        map.nodes = map.nodes.filter((x) => x.id !== nd.id);
        map.edges = map.edges.filter((e) => e.source !== nd.id && e.target !== nd.id);
        map.nodeById.delete(nd.id);
        map.selectedId = '';
        showConsoleToast('📦 已归档该记忆毛球');
        renderMemStarmapInspector(null);
        drawMemStarmapFrame();
        void refreshSqliteMemoryOverview();
    }
}
