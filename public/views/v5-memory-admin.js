// ── 第二批 UI 控制逻辑：三维权限矩阵 / 沉默轮判官 / SQLite 分层记忆 ────────────
var __memOverviewInFlightPromise = null;
var __memOverviewInFlightAt = 0;
var __memOverviewRetryTimer = 0;
var __memOverviewRetryCount = 0;
function applySqliteMemoryOverviewData(r, { skipDetailRender = false, loadActiveSubTab = true, isOptimisticWarm = false } = {}) {
    if (!r || !r.ok)
        return;
    const growth = memNode('personalityGrowth');
    if (growth && !growth.ontoggle)
        growth.ontoggle = () => {
            if (growth.open)
                void renderGrowthProfiles();
        };
    if (!isOptimisticWarm || !memUiState.overview)
        memUiState.overview = r;
    const c = r.counts || {};
    const rawList = Array.isArray(r.profiles) ? r.profiles : [];
    const totalVisibleProfiles = rawList.length ? mergeProfilesByUser(rawList).length : c.l2 || 0;
    const setBold = (id, label, val) => {
        const el = memNode(id);
        if (el)
            el.innerHTML = `${label} <b>${val}</b>`;
    };
    setBold('memV2CountL0', '事件', c.l0 || 0);
    setBold('memV2CountL1', '事实', c.l1 || 0);
    setBold('memV2CountL2', '画像', c.l2 || 0);
    setBold('memV2CountDm', '私聊', c.dmProfiles || 0);
    setBold('memV2CountArch', '归档', c.archived || 0);
    const navCnt = memNode('navMemoryCount');
    if (navCnt)
        navCnt.textContent = String(totalVisibleProfiles);
    const uCnt = memNode('memTabUsersCnt');
    const aCnt = memNode('memTabAffectionCnt');
    const fCnt = memNode('memTabFactsCnt');
    const cCnt = memNode('memTabConflictsCnt');
    const eCnt = memNode('memTabEventsCnt');
    const sCnt = memNode('memTabStarmapCnt');
    const v20Cnt = memNode('memTabV20Cnt');
    const wCnt = memNode('memTabWikiCnt');
    const dCnt = memNode('memTabDlqCnt');
    const updateUsageCounters = () => {
        if (uCnt)
            uCnt.textContent = String(totalVisibleProfiles);
        if (aCnt)
            aCnt.textContent = String(totalVisibleProfiles);
        if (fCnt)
            fCnt.textContent = String(c.l1 || 0);
        if (cCnt) {
            cCnt.textContent = String(c.conflicts || 0);
            cCnt.classList.toggle('is-warn', (c.conflicts || 0) > 0);
        }
        if (eCnt)
            eCnt.textContent = String(c.l0 || 0);
        if (sCnt)
            sCnt.textContent = String((totalVisibleProfiles || 0) + (c.l1 || 0));
        if (v20Cnt) {
            const totalV20 = c.v20Total ?? (Number(c.selfFacts) || 0) + (Number(c.openPromises) || 0) + (Number(c.specialDays) || 0);
            v20Cnt.textContent = String(totalV20);
        }
        if (wCnt && c.wikiPages !== undefined)
            wCnt.textContent = String(c.wikiPages || 0);
        if (dCnt && c.dlqPending !== undefined) {
            dCnt.textContent = String(c.dlqPending || 0);
            dCnt.classList.toggle('is-warn', (c.dlqPending || 0) > 0);
        }
    };
    updateUsageCounters();
    const perf = memNode('memRecallPerf');
    const stats = r.recallPerformance;
    if (perf && stats) {
        const rate = stats.embedQueries ? Math.round((100 * stats.cacheHits) / stats.embedQueries) + '%' : '—';
        perf.textContent =
            `异步召回（含向量等待，最近 ${stats.samples} 次）P50 ${stats.p50} ms · P95 ${stats.p95} ms` +
                ` ｜ 本次启动以来 · 查询缓存命中 ${rate} · 向量超时 ${stats.expired} · 历史候选 ${stats.historical} · 扫描降级 ${stats.scanFallbacks}` +
                ` · 注入 ${stats.delivered} 条（含原话 ${stats.quoted}）· 重复抑制 ${stats.suppressed} · 日志丢弃 ${stats.traceDrops}`;
    }
    const sleepEl = memNode('memV2SleepInfo');
    if (sleepEl) {
        const wmTip = c.watermarks ? ` · 增量水位会话 ${c.watermarks}` : '';
        const supTip = c.superseded ? ` · 已取代旧条 ${c.superseded}` : '';
        sleepEl.textContent = r.lastSleep
            ? `上次 Sleep 整理：${new Date(r.lastSleep.ran_at).toLocaleString('zh-CN', { hour12: false })}（合并 ${r.lastSleep.merged_facts} · 清理 ${r.lastSleep.pruned_facts} · 画像 ${r.lastSleep.updated_profiles}${wmTip}${supTip}）`
            : '尚未运行过夜间整理（默认凌晨 03:30 按水位增量整理并生成日常纪要）';
    }
    syncMemGroupDropdowns(r);
    renderMemMemberList({ skipDetailRender });
    if (!loadActiveSubTab)
        return;
    if (memUiState.topTab === 'affection')
        void loadMemAffectionTab();
    if (memUiState.topTab === 'groups')
        void loadMemGroupTab();
    if (memUiState.topTab === 'conflicts')
        void loadMemConflictsTab();
    if (memUiState.topTab === 'events')
        void loadRawEventsTimeline();
    if (memUiState.topTab === 'starmap') {
        const sinceStarMs = Date.now() - (Number(memStarmapState.lastLoadedAt) || 0);
        if (!memStarmapState.inFlight && (!memStarmapState.nodes.length || sinceStarMs >= 1800)) {
            void loadMemStarmapTab({ softRefresh: memStarmapState.nodes.length > 0 });
        }
    }
    if (memUiState.topTab === 'v20' && typeof loadMemV20Tab === 'function')
        void loadMemV20Tab();
    if (memUiState.topTab === 'wiki')
        void loadMemWikiTab();
    if (memUiState.topTab === 'dlq')
        void loadMemDlqTab();
}
async function refreshSqliteMemoryOverview({ skipDetailRender = false, force = false } = {}) {
    const semSec = memNode('section-semantic-aux');
    if (semSec && !semSec.hidden && typeof loadSemanticAuxPanel === 'function')
        void loadSemanticAuxPanel();
    if (memUiState.topTab === 'users') {
        if (typeof loadMemIdentityLinksPanel === 'function')
            void loadMemIdentityLinksPanel();
        if (typeof loadMemLinkedGroupsPanel === 'function')
            void loadMemLinkedGroupsPanel();
    }
    const profList = memNode('memV2ProfileList');
    const factList = memNode('memV2FactList');
    if (!profList && !factList)
        return;
    if (memUiState.topTab === 'starmap' &&
        typeof memStarmapState !== 'undefined' &&
        typeof loadMemStarmapTab === 'function' &&
        !memStarmapState.nodes.length &&
        !memStarmapState.inFlight) {
        void loadMemStarmapTab({ softRefresh: false });
    }
    if (!force && !memUiState.overview && typeof __ovLastMemOverview === 'object' && __ovLastMemOverview?.ok) {
        try {
            applySqliteMemoryOverviewData(__ovLastMemOverview, {
                skipDetailRender: true,
                loadActiveSubTab: false,
                isOptimisticWarm: true,
            });
        }
        catch {
            globalThis.noteFallback?.('memory:fallback:refreshSqliteMemoryOverview.applySqliteMemoryOverviewData');
        }
    }
    if (!force && __memOverviewInFlightPromise && Date.now() - __memOverviewInFlightAt < 600) {
        return __memOverviewInFlightPromise;
    }
    if (__memOverviewRetryTimer) {
        clearTimeout(__memOverviewRetryTimer);
        __memOverviewRetryTimer = 0;
    }
    __memOverviewInFlightAt = Date.now();
    let task;
    task = (async () => {
        try {
            const qs = new URLSearchParams();
            if (memUiState.factsQuery) {
                qs.set('q', memUiState.factsQuery);
                if (memUiState.selectedGroupScope)
                    qs.set('scope', memUiState.selectedGroupScope);
            }
            const url = '/api/memory-v2/overview' + (qs.toString() ? `?${qs.toString()}` : '');
            const r = await api(url);
            if (!r || !r.ok) {
                if (!memUiState.overview &&
                    __memOverviewRetryCount < 1 &&
                    typeof currentConsolePage === 'string' &&
                    currentConsolePage === 'memory') {
                    __memOverviewRetryCount += 1;
                    __memOverviewRetryTimer = setTimeout(() => {
                        __memOverviewRetryTimer = 0;
                        if (currentConsolePage === 'memory')
                            void refreshSqliteMemoryOverview({ skipDetailRender });
                    }, 1200);
                }
                return;
            }
            __memOverviewRetryCount = 0;
            applySqliteMemoryOverviewData(r, { skipDetailRender, loadActiveSubTab: true });
        }
        catch {
            if (!memUiState.overview &&
                __memOverviewRetryCount < 1 &&
                typeof currentConsolePage === 'string' &&
                currentConsolePage === 'memory') {
                __memOverviewRetryCount += 1;
                __memOverviewRetryTimer = setTimeout(() => {
                    __memOverviewRetryTimer = 0;
                    if (currentConsolePage === 'memory')
                        void refreshSqliteMemoryOverview({ skipDetailRender });
                }, 1200);
            }
        }
        finally {
            if (__memOverviewInFlightPromise === task) {
                __memOverviewInFlightPromise = null;
            }
        }
    })();
    __memOverviewInFlightPromise = task;
    return task;
}
function drawStarSky({ ctx, w, h, isDark, tSec }) {
    const map = memStarmapState;
    // 1. 深色《群星》深空宇宙 vs 浅色「水晶拂晓星穹（Opaline Dawn Cosmos）」双模式不透明底图（避免 clearRect 透明空窗闪烁）
    const bgCore = ctx.createRadialGradient(w * 0.5, h * 0.44, 16, w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
    if (isDark) {
        bgCore.addColorStop(0, '#10193b');
        bgCore.addColorStop(0.56, '#080d22');
        bgCore.addColorStop(1, '#040611');
    }
    else {
        bgCore.addColorStop(0, '#f3f8ff');
        bgCore.addColorStop(0.58, '#e3edfe');
        bgCore.addColorStop(1, '#d8e2fc');
    }
    ctx.fillStyle = bgCore;
    ctx.fillRect(0, 0, w, h);
    const nebList = Array.isArray(map.nebulae) ? map.nebulae : [];
    const maxDim = Math.max(w, h);
    for (const nb of nebList) {
        const driftX = Math.cos(tSec * (nb.freq || 0.2) + (nb.phase || 0)) * 22;
        const driftY = Math.sin(tSec * ((nb.freq || 0.2) * 0.82) + (nb.phase || 0)) * 18;
        const nx = nb.rx * w + driftX + (map.panX - w * 0.5) * 0.055;
        const ny = nb.ry * h + driftY + (map.panY - h * 0.5) * 0.055;
        const nr = nb.rad * maxDim;
        const ng = ctx.createRadialGradient(nx, ny, nr * 0.05, nx, ny, nr);
        ng.addColorStop(0, isDark ? nb.c0 : nb.l0 || nb.c0);
        ng.addColorStop(0.55, isDark ? nb.c1 : nb.l1 || nb.c1);
        ng.addColorStop(1, isDark ? 'rgba(4, 6, 17, 0)' : 'rgba(224, 235, 254, 0)');
        ctx.fillStyle = ng;
        ctx.beginPath();
        ctx.arc(nx, ny, nr, 0, Math.PI * 2);
        ctx.fill();
    }
    // 1.1 天文星盘赤纬极坐标环（外圈缓慢自转）与十字刻度
    ctx.save();
    const astroCx = w * 0.5 + (map.panX - w * 0.5) * 0.08;
    const astroCy = h * 0.5 + (map.panY - h * 0.5) * 0.08;
    const minDim = Math.min(w, h);
    ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.065)' : 'rgba(71, 85, 105, 0.105)';
    ctx.lineWidth = 1;
    for (const ringRatio of [0.24, 0.44]) {
        ctx.beginPath();
        ctx.arc(astroCx, astroCy, minDim * ringRatio, 0, Math.PI * 2);
        ctx.stroke();
    }
    ctx.save();
    ctx.translate(astroCx, astroCy);
    ctx.rotate((tSec * 0.022) % (Math.PI * 2));
    ctx.setLineDash([6, 10]);
    ctx.strokeStyle = isDark ? 'rgba(167, 139, 250, 0.085)' : 'rgba(99, 102, 241, 0.135)';
    ctx.beginPath();
    ctx.arc(0, 0, minDim * 0.64, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    ctx.setLineDash([3, 9]);
    ctx.strokeStyle = isDark ? 'rgba(125, 211, 252, 0.055)' : 'rgba(37, 99, 235, 0.095)';
    ctx.beginPath();
    ctx.moveTo(0, astroCy);
    ctx.lineTo(w, astroCy);
    ctx.moveTo(astroCx, 0);
    ctx.lineTo(astroCx, h);
    ctx.stroke();
    ctx.restore();
    // 1.2 动态三层视差漫游群星 + 呼吸闪烁四芒衍射亮星
    const scaleShift = (map.scale - 1) * 38;
    for (const st of map.bgStars) {
        const dep = st.depth || 0.12;
        const sway = Math.sin(tSec * 0.65 + (st.phase || 0)) * (st.swayAmp || 2);
        const driftX = (st.vx || 0) * tSec + sway;
        const driftY = (st.vy || 0) * tSec + sway * 0.6;
        const rawX = st.x + driftX + map.panX * dep + (st.x - w * 0.5) * dep * scaleShift * 0.015;
        const rawY = st.y + driftY + map.panY * dep + (st.y - h * 0.5) * dep * scaleShift * 0.015;
        const sx = ((rawX % w) + w) % w;
        const sy = ((rawY % h) + h) % h;
        const wave = 0.5 + 0.5 * Math.sin(tSec * (st.speed || 0.7) + (st.phase || 0));
        const tw = 0.76 + 0.24 * wave;
        const baseAlpha = isDark ? st.a : Math.min(0.92, st.a * 0.84 + 0.06);
        const alpha = Math.min(1, baseAlpha * tw);
        const rgb = isDark ? st.rgb || '233, 213, 255' : st.rgbLight || '59, 130, 246';
        if (st.bright) {
            const haloR = st.r * (3.6 + 1.2 * wave);
            const halo = ctx.createRadialGradient(sx, sy, 0.2, sx, sy, haloR);
            halo.addColorStop(0, `rgba(${rgb}, ${alpha * (isDark ? 0.55 : 0.36)})`);
            halo.addColorStop(1, `rgba(${rgb}, 0)`);
            ctx.fillStyle = halo;
            ctx.beginPath();
            ctx.arc(sx, sy, haloR, 0, Math.PI * 2);
            ctx.fill();
            const spike = st.r * (2.8 + 1.6 * wave);
            ctx.strokeStyle = `rgba(${rgb}, ${alpha * (isDark ? 0.64 : 0.56)})`;
            ctx.lineWidth = isDark ? 0.85 : 0.95;
            ctx.beginPath();
            ctx.moveTo(sx - spike, sy);
            ctx.lineTo(sx + spike, sy);
            ctx.moveTo(sx, sy - spike);
            ctx.lineTo(sx, sy + spike);
            ctx.stroke();
        }
        ctx.fillStyle = `rgba(${rgb}, ${alpha})`;
        ctx.beginPath();
        ctx.arc(sx, sy, st.r, 0, Math.PI * 2);
        ctx.fill();
        if (!isDark && st.bright) {
            ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(1, alpha * 0.95)})`;
            ctx.beginPath();
            ctx.arc(sx, sy, st.r * 0.52, 0, Math.PI * 2);
            ctx.fill();
        }
    }
}
function drawStarMeteors({ ctx, w, h, nowMs, isDark }) {
    const map = memStarmapState;
    // 1.3 多层视差流星雨（远景微星 / 中景柔光流星 / 近景璀璨火流星与双子伴星）
    stepMemStarmapMeteors(nowMs, w, h);
    if (Array.isArray(map.meteors) && map.meteors.length) {
        for (const mt of map.meteors) {
            const age = nowMs - mt.bornAt;
            if (age < 0 || age > mt.lifeMs)
                continue;
            const p = age / mt.lifeMs;
            const env = Math.sin(p * Math.PI);
            const ageSec = age * 0.001;
            const dep = mt.depth || 0.1;
            const pxOff = (map.panX - w * 0.5) * dep;
            const pyOff = (map.panY - h * 0.5) * dep;
            const hx = mt.x0 + mt.vx * ageSec + pxOff;
            const hy = mt.y0 + mt.vy * ageSec + pyOff;
            const vLen = Math.hypot(mt.vx, mt.vy) || 1;
            const ux = mt.vx / vLen;
            const uy = mt.vy / vLen;
            const curTail = mt.tailLen * (0.42 + 0.58 * env);
            const tx = hx - ux * curTail;
            const ty = hy - uy * curTail;
            const mRgb = isDark ? mt.rgbDark : mt.rgbLight;
            const aScale = (mt.alphaScale || 1) * env;
            const wScale = mt.widthScale || 1;
            const headR = mt.headR || 1.65;
            ctx.save();
            const tg = typeof ctx.createLinearGradient === 'function' ? ctx.createLinearGradient(tx, ty, hx, hy) : null;
            if (tg && typeof tg.addColorStop === 'function') {
                tg.addColorStop(0, `rgba(${mRgb}, 0)`);
                tg.addColorStop(0.46, `rgba(${mRgb}, ${Math.min(1, (isDark ? 0.18 : 0.15) * aScale)})`);
                tg.addColorStop(0.82, `rgba(${mRgb}, ${Math.min(1, (isDark ? 0.52 : 0.44) * aScale)})`);
                tg.addColorStop(1, isDark
                    ? `rgba(255, 255, 255, ${Math.min(1, 0.92 * aScale)})`
                    : `rgba(${mRgb}, ${Math.min(1, 0.86 * aScale)})`);
                ctx.strokeStyle = tg;
            }
            else {
                ctx.strokeStyle = `rgba(${mRgb}, ${Math.min(1, 0.55 * aScale)})`;
            }
            ctx.lineWidth = (isDark ? 1.55 : 1.7) * wScale;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(tx, ty);
            ctx.lineTo(hx, hy);
            ctx.stroke();
            if (mt.bolide) {
                const glowR = headR * (3.8 + 1.1 * env);
                const hg = ctx.createRadialGradient(hx, hy, 0.2, hx, hy, glowR);
                hg.addColorStop(0, `rgba(${mRgb}, ${Math.min(1, (isDark ? 0.46 : 0.32) * aScale)})`);
                hg.addColorStop(1, `rgba(${mRgb}, 0)`);
                ctx.fillStyle = hg;
                ctx.beginPath();
                ctx.arc(hx, hy, glowR, 0, Math.PI * 2);
                ctx.fill();
                const glint = headR * (2.2 + 0.9 * env);
                ctx.strokeStyle = isDark
                    ? `rgba(255, 255, 255, ${Math.min(1, 0.56 * aScale)})`
                    : `rgba(${mRgb}, ${Math.min(1, 0.48 * aScale)})`;
                ctx.lineWidth = 0.85;
                ctx.beginPath();
                ctx.moveTo(hx - glint, hy);
                ctx.lineTo(hx + glint, hy);
                ctx.moveTo(hx, hy - glint);
                ctx.lineTo(hx, hy + glint);
                ctx.stroke();
            }
            ctx.fillStyle = isDark
                ? `rgba(255, 255, 255, ${Math.min(1, 0.94 * aScale)})`
                : `rgba(${mRgb}, ${Math.min(1, 0.9 * aScale)})`;
            ctx.beginPath();
            ctx.arc(hx, hy, headR, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
    }
}
function drawStarOrbits({ ctx, isDark }) {
    // 1.5 多猫窝双层群星星轨圈
    for (const nd of memStarmapState.nodes) {
        if (nd.type !== 'group' || !isStarmapNodeVisible(nd))
            continue;
        const orbR = nd.orbitRadius || 115;
        ctx.save();
        const hubGlow = ctx.createRadialGradient(nd.x, nd.y, orbR * 0.08, nd.x, nd.y, orbR * 1.18);
        hubGlow.addColorStop(0, isDark ? 'rgba(251, 191, 36, 0.075)' : 'rgba(245, 158, 11, 0.09)');
        hubGlow.addColorStop(0.65, isDark ? 'rgba(56, 189, 248, 0.035)' : 'rgba(59, 130, 246, 0.045)');
        hubGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = hubGlow;
        ctx.beginPath();
        ctx.arc(nd.x, nd.y, orbR * 1.18, 0, Math.PI * 2);
        ctx.fill();
        ctx.setLineDash([5, 6]);
        ctx.strokeStyle = isDark ? 'rgba(251, 191, 36, 0.22)' : 'rgba(217, 119, 6, 0.30)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(nd.x, nd.y, orbR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([2, 8]);
        ctx.strokeStyle = isDark ? 'rgba(125, 211, 252, 0.12)' : 'rgba(37, 99, 235, 0.16)';
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.arc(nd.x, nd.y, orbR + 44, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
    }
}
function resolveStarFocus(nowMs) {
    const map = memStarmapState;
    const liveFocusId = map.hoveredId || map.selectedId;
    if (liveFocusId) {
        map.activeFocusId = liveFocusId;
        if (!map.rafId && map.focusMix <= 0) {
            map.focusMix = 1;
        }
    }
    const focusMix = liveFocusId
        ? Math.max(0.001, Number(map.focusMix) || 0)
        : Number(map.focusMix) || 0;
    const focusId = focusMix > 0.01 ? liveFocusId || map.activeFocusId : '';
    const focusNeighbors = focusId ? map.neighborsById.get(focusId) || new Set() : null;
    const qLow = map.search.trim().toLowerCase();
    const matchedIds = new Set();
    if (qLow) {
        for (const nd of map.nodes) {
            if (!isStarmapNodeVisible(nd))
                continue;
            if (nodeMatchesStarmapSearch(nd, qLow)) {
                matchedIds.add(nd.id);
                const nbs = map.neighborsById.get(nd.id);
                if (nbs)
                    for (const nb of nbs)
                        matchedIds.add(nb);
            }
        }
    }
    const pulseOrigin = map.edgePulseOriginId;
    const pulseElapsed = pulseOrigin && map.edgePulseAt > 0 ? nowMs - map.edgePulseAt : 9999;
    const pulseProgress = pulseElapsed >= 0 && pulseElapsed <= 640 ? pulseElapsed / 640 : -1;
    return { liveFocusId, focusId, focusNeighbors, focusMix, qLow, matchedIds, pulseOrigin, pulseProgress };
}
function starEdgeAlpha(searchDim, focusDimFactor, normalA, dimA) {
    return searchDim ? dimA : normalA - (normalA - dimA) * focusDimFactor;
}
function drawStarEdges({ ctx, isDark }, focus) {
    const map = memStarmapState;
    const { liveFocusId, focusId, qLow, matchedIds, focusMix, pulseOrigin, pulseProgress } = focus;
    // 2. 羁绊与共鸣星轨连线 + 点击发射的星光光子流光脉冲
    const edgeLabelCandidates = [];
    const sharedAlpha = isDark ? 0.38 : 0.34;
    const relationAlpha = isDark ? 0.62 : 0.52;
    const focusColor = isDark ? 'rgba(110, 231, 183, 0.84)' : 'rgba(5, 150, 105, 0.80)';
    for (const e of map.edges) {
        if (!isStarmapEdgeVisible(e))
            continue;
        const s = map.nodeById.get(e.source);
        const t = map.nodeById.get(e.target);
        if (!s || !t)
            continue;
        const isFocusEdge = Boolean(liveFocusId && (e.source === liveFocusId || e.target === liveFocusId));
        const isSoftFocusEdge = Boolean(focusId && (e.source === focusId || e.target === focusId));
        const searchDim = Boolean(qLow && (!matchedIds.has(s.id) || !matchedIds.has(t.id)));
        const focusDimFactor = !isSoftFocusEdge && focusId ? focusMix : 0;
        ctx.save();
        let pulseRgb;
        if (e.kind === 'shared_topic') {
            pulseRgb = isDark ? '192, 132, 252' : '124, 58, 237';
            ctx.setLineDash([5, 4]);
            ctx.strokeStyle = isFocusEdge
                ? isDark
                    ? 'rgba(216, 180, 254, 0.96)'
                    : 'rgba(124, 58, 237, 0.90)'
                : `rgba(${isDark ? '167, 139, 250' : '124, 58, 237'}, ${starEdgeAlpha(searchDim, focusDimFactor, sharedAlpha, 0.08).toFixed(3)})`;
            ctx.lineWidth = isFocusEdge ? 1.95 : 1.05;
        }
        else if (e.kind === 'relation') {
            pulseRgb = isDark ? '244, 114, 182' : '219, 39, 119';
            ctx.strokeStyle = isFocusEdge
                ? isDark
                    ? 'rgba(249, 168, 212, 0.98)'
                    : 'rgba(219, 39, 119, 0.92)'
                : `rgba(${pulseRgb}, ${starEdgeAlpha(searchDim, focusDimFactor, relationAlpha, 0.1).toFixed(3)})`;
            ctx.lineWidth = isFocusEdge ? 2.3 : 1.45;
        }
        else if (e.kind === 'diary') {
            pulseRgb = isDark ? '232, 121, 249' : '192, 38, 211';
            ctx.setLineDash([2, 3]);
            ctx.strokeStyle = `rgba(${pulseRgb}, ${(isFocusEdge ? 0.86 : starEdgeAlpha(searchDim, focusDimFactor, 0.32, 0.07)).toFixed(3)})`;
            ctx.lineWidth = 1.05;
        }
        else {
            pulseRgb = isDark ? '56, 189, 248' : '37, 99, 235';
            ctx.strokeStyle = isFocusEdge
                ? focusColor
                : `rgba(${isDark ? '148, 163, 184' : '100, 116, 139'}, ${starEdgeAlpha(searchDim, focusDimFactor, 0.25, 0.06).toFixed(3)})`;
            ctx.lineWidth = isFocusEdge ? 1.55 : 0.9;
        }
        const isDimmed = searchDim || focusDimFactor > 0.5;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(t.x, t.y);
        ctx.stroke();
        ctx.restore();
        // 点击节点后沿所有相连星轨发射的光子流光波
        if (pulseProgress >= 0 && (e.source === pulseOrigin || e.target === pulseOrigin)) {
            const [fromNd, toNd] = e.source === pulseOrigin ? [s, t] : [t, s];
            const easeP = 1 - Math.pow(1 - pulseProgress, 2.4);
            const tailP = Math.max(0, easeP - 0.24);
            const hx = fromNd.x + (toNd.x - fromNd.x) * easeP;
            const hy = fromNd.y + (toNd.y - fromNd.y) * easeP;
            const tx = fromNd.x + (toNd.x - fromNd.x) * tailP;
            const ty = fromNd.y + (toNd.y - fromNd.y) * tailP;
            const fade = (1 - pulseProgress) * 0.95;
            ctx.save();
            ctx.strokeStyle = `rgba(${pulseRgb}, ${fade})`;
            ctx.lineWidth = 2.6;
            ctx.beginPath();
            ctx.moveTo(tx, ty);
            ctx.lineTo(hx, hy);
            ctx.stroke();
            const pg = ctx.createRadialGradient(hx, hy, 0.4, hx, hy, 7.5);
            pg.addColorStop(0, `rgba(255, 255, 255, ${fade})`);
            pg.addColorStop(0.45, `rgba(${pulseRgb}, ${fade * 0.85})`);
            pg.addColorStop(1, `rgba(${pulseRgb}, 0)`);
            ctx.fillStyle = pg;
            ctx.beginPath();
            ctx.arc(hx, hy, 7.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
        if (e.label && (isFocusEdge || (e.kind === 'relation' && map.scale >= 1.55 && !isDimmed))) {
            edgeLabelCandidates.push({
                label: e.label,
                kind: e.kind,
                mx: (s.x + t.x) * 0.5,
                my: (s.y + t.y) * 0.5,
                isFocusEdge,
            });
        }
    }
    return edgeLabelCandidates;
}
function drawStarRipples({ ctx, isDark, nowMs }) {
    const map = memStarmapState;
    // 2.5 点击节点的双层星环冲击波涟漪与星尘迸发
    if (Array.isArray(map.ripples) && map.ripples.length) {
        for (const rp of map.ripples) {
            const age = nowMs - rp.bornAt;
            if (age < 0 || age > 720)
                continue;
            const p = age / 720;
            const easeOut = 1 - Math.pow(1 - p, 3);
            const fade = Math.pow(1 - p, 1.65);
            const outerR = rp.baseR + easeOut * (rp.baseR * 2.9 + 28);
            const innerR = rp.baseR * 0.9 + Math.min(1, p * 1.45) * (rp.baseR * 1.65 + 14);
            ctx.save();
            ctx.strokeStyle = rp.color || '#38bdf8';
            ctx.globalAlpha = fade * 0.82;
            ctx.lineWidth = Math.max(0.8, 2.5 * (1 - p));
            ctx.beginPath();
            ctx.arc(rp.x, rp.y, outerR, 0, Math.PI * 2);
            ctx.stroke();
            if (p < 0.72) {
                ctx.strokeStyle = isDark ? '#ffffff' : rp.color || '#2563eb';
                ctx.globalAlpha = (1 - p / 0.72) * 0.65;
                ctx.lineWidth = 1.4;
                ctx.beginPath();
                ctx.arc(rp.x, rp.y, innerR, 0, Math.PI * 2);
                ctx.stroke();
            }
            if (Array.isArray(rp.sparks)) {
                for (const sp of rp.sparks) {
                    const dist = rp.baseR * 0.8 + easeOut * sp.dist;
                    const sx = rp.x + Math.cos(sp.ang) * dist;
                    const sy = rp.y + Math.sin(sp.ang) * dist;
                    ctx.fillStyle = sp.white ? (isDark ? '#ffffff' : '#3b82f6') : rp.color || '#38bdf8';
                    ctx.globalAlpha = fade * 0.9;
                    ctx.beginPath();
                    ctx.arc(sx, sy, sp.r * (1 - p * 0.55), 0, Math.PI * 2);
                    ctx.fill();
                }
            }
            ctx.restore();
        }
    }
}
function paintStarScene(frame) {
    const map = memStarmapState;
    const { ctx, nowMs } = frame;
    drawStarSky(frame);
    drawStarMeteors(frame);
    ctx.translate(map.panX, map.panY);
    ctx.scale(map.scale, map.scale);
    drawStarOrbits(frame);
    const focus = resolveStarFocus(nowMs);
    const labels = drawStarEdges(frame, focus);
    drawStarRipples(frame);
    const scale = map.scale;
    const list = orderStarNodes(focus);
    drawStarNodes(frame, list, scale);
    drawStarLabels(frame, list, scale, labels);
}
