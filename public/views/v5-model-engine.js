function syncQuotaFallbackBanner(status) {
    const banner = modelNode('msQuotaFallbackBanner');
    if (!banner)
        return;
    const fb = getQuotaFallbackMeta(status);
    if (!fb.active) {
        banner.hidden = true;
        banner.textContent = '';
        return;
    }
    const modelPart = fb.model ? `（${fb.model}${fb.effort ? ` · 思考：${fb.effort}` : ''}）` : '';
    const reasonPart = fb.reason === 'threshold'
        ? `AGY 剩余额度 ${fb.quotaPercent ?? '?'}% · 设定阈值 ${fb.quotaThresholdPercent}%`
        : 'AGY 429 限流冷却中';
    const resumePart = fb.reason === 'threshold' ? '额度恢复后自动切回' : '冷却结束后自动切回';
    banner.textContent = `当前实际回复已由备用 ${fb.providerLabel}${modelPart}接管（${reasonPart}）；下方仍为你配置的 AGY 主模型，${resumePart}。`;
    banner.hidden = false;
}
function formatModelBadge(model, effort) {
    const m = String(model || '').trim();
    const e = String(effort || '').trim();
    if (!m)
        return '模型未指定';
    return e && e !== 'none' ? `${m} · ${e}` : m;
}
function updateLiveModelChip(model, effort) {
    if (model)
        currentLiveModel = String(model);
    if (effort !== undefined)
        currentLiveEffort = String(effort);
    const chip = modelNode('liveCurrentModel');
    if (chip)
        chip.textContent = formatModelBadge(currentLiveModel, currentLiveEffort);
}
function updateLiveActiveBadge(count) {
    const n = Math.max(0, Number(count) || 0);
    currentActiveTurns = n;
    const badge = modelNode('liveActiveCount');
    if (badge) {
        badge.textContent = String(n);
        badge.classList.toggle('live-busy', n > 0);
        badge.title = n > 0 ? `${n} 个回合正在思考中` : '当前无活跃回合';
    }
    const abortBtn = modelNode('liveAbortBtn');
    if (abortBtn) {
        abortBtn.classList.toggle('is-live-idle', n === 0);
    }
}
function applyBackendBranding(status) {
    const effStatus = status || lastKnownStatus;
    const isAgy = (effStatus?.backend || currentBackend) === 'agy-cli';
    const agyMode = getEffectiveEngineMode(effStatus);
    const fb = getQuotaFallbackMeta(effStatus);
    const quotaFallback = fb.active;
    const isDirectOpenAi = isAgy && !quotaFallback && agyMode === 'openai-compat';
    const isDirectGeminiApi = isAgy && !quotaFallback && agyMode === 'gemini-api';
    const useClientLs = isAgy && !quotaFallback && agyMode === 'client-ls';
    const brandSub = modelNode('brandSubtitle');
    const dshTitle = modelNode('engineSectionTitle');
    if (brandSub) {
        brandSub.textContent = isDirectOpenAi
            ? 'By Bilibili 陆嘉静 · OpenAI API'
            : isDirectGeminiApi
                ? 'By Bilibili 陆嘉静 · Gemini API'
                : quotaFallback
                    ? fb.reason === 'threshold'
                        ? 'By Bilibili 陆嘉静 · 阈值接管中'
                        : 'By Bilibili 陆嘉静 · API 兜底中'
                    : useClientLs
                        ? 'By Bilibili 陆嘉静 · 内置引擎'
                        : 'By Bilibili 陆嘉静 · AGY 引擎';
    }
    if (dshTitle)
        dshTitle.textContent = isDirectOpenAi || isDirectGeminiApi ? '主聊天模型选择' : '模型与思考强度';
    syncQuotaFallbackBanner(effStatus);
    if (typeof syncResolvedModelInputs === 'function' && Array.isArray(msFamilies) && msFamilies.length > 0) {
        syncResolvedModelInputs();
    }
}
function syncResolvedModelInputs() {
    const resolved = resolveModelFamilyRoute(msSelectedBaseId, msSelectedEffort);
    msSelectedEffort = resolved.effort;
    const finalModelId = resolved.modelId;
    const finalEffort = resolved.effort;
    const hidModel = modelNode('dshModelSelect');
    const hidEffort = modelNode('dshEffortSelect');
    const prevEl = modelNode('msResolvedIdPreview');
    if (hidModel)
        hidModel.value = finalModelId;
    if (hidEffort)
        hidEffort.value = finalEffort;
    if (prevEl) {
        const fb = getQuotaFallbackMeta();
        if (fb.active) {
            const activeTarget = fb.effort ? `${fb.model} · 思考：${fb.effort}` : fb.model || fb.providerLabel;
            const modeLabel = fb.reason === 'threshold' ? `备用 ${fb.providerLabel} 阈值接管中` : `备用 ${fb.providerLabel} 兜底中`;
            const agyPart = finalModelId ? `${finalModelId} (effort=${finalEffort})` : '—';
            prevEl.textContent = `${activeTarget}（${modeLabel} · AGY 恢复后：${agyPart}）`;
        }
        else {
            prevEl.textContent = finalModelId
                ? isExternalEngineActive()
                    ? `${finalModelId} (API 直连)`
                    : `${finalModelId} (effort=${finalEffort})`
                : '—';
        }
    }
}
const __reducedMotionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
function pulseElementClass(el, cls = 'is-just-selected', dur = 600) {
    if (!el || (__reducedMotionQuery && __reducedMotionQuery.matches))
        return;
    if (el.__msPulseTimer)
        clearTimeout(el.__msPulseTimer);
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    el.__msPulseTimer = setTimeout(() => {
        el.classList.remove(cls);
        el.__msPulseTimer = null;
    }, dur);
}
function setEffortTrackVar(track, prop, val) {
    if (__lgSlider.lastVars[prop] === val)
        return;
    __lgSlider.lastVars[prop] = val;
    track.style?.setProperty?.(prop, val);
}
const qEffortPress = (v) => (v <= 0.004 ? '0' : v >= 0.985 ? '1' : (Math.round(v * 40) / 40).toFixed(3));
const qEffortGel = (v) => (v <= 0.003 ? '0' : (Math.round(v * 60) / 60).toFixed(3));
const qEffortChroma = (v) => (v <= 0.01 ? '0' : (Math.round(v * 32) / 32).toFixed(3));
const qEffortSkew = (v) => (Math.abs(v) < 0.12 ? '0deg' : `${(Math.round(v * 4) / 4).toFixed(2)}deg`);
function getEffortTrackPills(track, force = false) {
    const len = track && track.children ? track.children.length : 0;
    if (force || !__lgSlider.cachedPills || len !== __lgSlider.cachedChildCount) {
        __lgSlider.cachedPills = track
            ? Array.from(track.querySelectorAll('button.ms-effort-pill'))
            : [];
        __lgSlider.cachedChildCount = track && track.children ? track.children.length : 0;
    }
    return __lgSlider.cachedPills;
}
function getEffortThumbEl(track) {
    if (!track)
        return null;
    if (track.__lgThumbEl && track.__lgThumbEl.parentElement === track)
        return track.__lgThumbEl;
    const found = track.querySelector(':scope > .ms-lg-thumb');
    track.__lgThumbEl = found || null;
    return track.__lgThumbEl;
}
function paintEffortThumb(track, thumb, noMag) {
    // 连续 pressProgress 鼓起浮升 (无缩放过冲) + 滞后 gelSpring 体积守恒拉伸 + 越界张力形变 + 动量倾斜
    const speedX = Math.abs(__lgSlider.vx);
    const speedY = Math.abs(__lgSlider.vy);
    const pClamped = Math.max(0, Math.min(1.02, __lgSlider.pressP));
    const gelXClamped = Math.max(0, Math.min(0.16, __lgSlider.gelX));
    const gelYClamped = Math.max(0, Math.min(0.11, __lgSlider.gelY));
    const absOver = Math.min(1, Math.abs(__lgSlider.overRatio));
    const pressSx = 1 + 0.088 * pClamped + absOver * 0.075;
    const pressSy = 1 + 0.165 * pClamped - absOver * 0.062;
    const velSx = noMag ? 1 : 1 + gelXClamped - gelYClamped * 0.52;
    const velSy = noMag ? 1 : 1 - gelXClamped * 0.56 + gelYClamped;
    const sx = Math.max(0.82, Math.min(1.44, velSx * pressSx));
    const sy = Math.max(0.8, Math.min(1.38, velSy * pressSy));
    const liftY = -1.55 * pClamped;
    const skewDeg = Math.max(-12, Math.min(12, __lgSlider.skew));
    const segGel = Math.min(0.25, gelXClamped + gelYClamped);
    const segChroma = Math.min(1.45, pClamped * 0.86 + Math.min(0.68, Math.max(speedX / 320, gelXClamped * 4.6)));
    const distRem = Math.hypot(__lgSlider.x - __lgSlider.tx, __lgSlider.y - __lgSlider.ty) +
        Math.abs(__lgSlider.w - __lgSlider.tw) * 0.5;
    const isLive = Boolean(distRem > 0.65 ||
        pClamped > 0.08 ||
        segChroma > 0.08 ||
        segGel > 0.008 ||
        __lgSlider.pressed ||
        __lgSlider.dragging);
    const liveTextLens = Boolean(__lgSlider.pressed || __lgSlider.dragging || distRem > 2.2);
    const curW = Math.max(20, __lgSlider.w);
    const curH = Math.max(20, __lgSlider.h);
    const curY = __lgSlider.y + liftY;
    if (__lgSlider.lastLiveClass !== isLive) {
        __lgSlider.lastLiveClass = isLive;
        track.classList?.toggle?.('is-droplet-live', isLive);
    }
    setEffortTrackVar(track, '--seg-press-p', qEffortPress(pClamped));
    setEffortTrackVar(track, '--seg-gel', qEffortGel(segGel));
    setEffortTrackVar(track, '--seg-skew', qEffortSkew(skewDeg));
    setEffortTrackVar(track, '--seg-chroma', qEffortChroma(segChroma));
    if (speedX > 4)
        setEffortTrackVar(track, '--seg-dir', __lgSlider.vx >= 0 ? '1' : '-1');
    if (__lgSlider.liveBaseW <= 0)
        __lgSlider.liveBaseW = curW;
    if (__lgSlider.liveBaseH <= 0)
        __lgSlider.liveBaseH = curH;
    if (__lgSlider.lastPaintW < 0) {
        thumb.style.width = `${__lgSlider.liveBaseW.toFixed(2)}px`;
        __lgSlider.lastPaintW = __lgSlider.liveBaseW;
    }
    if (__lgSlider.lastPaintH < 0) {
        thumb.style.height = `${__lgSlider.liveBaseH.toFixed(2)}px`;
        __lgSlider.lastPaintH = __lgSlider.liveBaseH;
    }
    const ratioX = curW / __lgSlider.liveBaseW;
    const ratioY = curH / __lgSlider.liveBaseH;
    const effSx = sx * ratioX;
    const effSy = sy * ratioY;
    const tx = __lgSlider.x + (curW - __lgSlider.liveBaseW) * 0.5;
    const ty = curY + (curH - __lgSlider.liveBaseH) * 0.5;
    if (Math.abs(ratioX - 1) > 0.025 || Math.abs(ratioY - 1) > 0.025) {
        const br = `${(19 / Math.max(0.2, ratioX)).toFixed(1)}px / ${(19 / Math.max(0.2, ratioY)).toFixed(1)}px`;
        if (__lgSlider.lastBorderRadius !== br) {
            thumb.style.borderRadius = br;
            __lgSlider.lastBorderRadius = br;
        }
    }
    else if (__lgSlider.lastBorderRadius !== '') {
        thumb.style.borderRadius = '';
        __lgSlider.lastBorderRadius = '';
    }
    const nextTf = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${effSx.toFixed(4)}, ${effSy.toFixed(4)}) skewX(${skewDeg.toFixed(2)}deg)`;
    if (__lgSlider.lastTransform !== nextTf) {
        thumb.style.transform = nextTf;
        __lgSlider.lastTransform = nextTf;
    }
    if (typeof window.__lgSyncDropletLens === 'function') {
        const lensOn = Boolean(isLive && liveTextLens);
        window.__lgSyncDropletLens(track, {
            active: lensOn,
            items: lensOn ? getEffortTrackPills(track) : null,
            x: __lgSlider.x,
            y: curY,
            w: curW,
            h: curH,
            sx,
            sy,
            skewDeg,
            radiusPx: 18,
        });
    }
    const targetSkewNow = noMag
        ? 0
        : Math.max(-9.5, Math.min(9.5, -__lgSlider.vx * 0.0062 - __lgSlider.overRatio * 4.2));
    return { speedX, speedY, targetSkewNow };
}
function settleEffortThumb(track, thumb, speedX, speedY, targetSkewNow, tPress) {
    const settled = Math.abs(__lgSlider.x - __lgSlider.tx) < 0.15 &&
        Math.abs(__lgSlider.y - __lgSlider.ty) < 0.15 &&
        Math.abs(__lgSlider.w - __lgSlider.tw) < 0.15 &&
        Math.abs(__lgSlider.h - __lgSlider.th) < 0.15 &&
        speedX < 0.8 &&
        speedY < 0.8 &&
        Math.abs(__lgSlider.pressP - tPress) < 0.004 &&
        Math.abs(__lgSlider.vPress) < 0.025 &&
        Math.abs(__lgSlider.gelX) < 0.0025 &&
        Math.abs(__lgSlider.vGelX) < 0.018 &&
        Math.abs(__lgSlider.gelY) < 0.0025 &&
        Math.abs(__lgSlider.vGelY) < 0.018 &&
        Math.abs(__lgSlider.skew - targetSkewNow) < 0.06 &&
        Math.abs(__lgSlider.vSkew) < 0.16;
    if (settled) {
        __lgSlider.x = __lgSlider.tx;
        __lgSlider.y = __lgSlider.ty;
        __lgSlider.w = __lgSlider.tw;
        __lgSlider.h = __lgSlider.th;
        __lgSlider.vx = 0;
        __lgSlider.vy = 0;
        __lgSlider.vw = 0;
        __lgSlider.vh = 0;
        __lgSlider.pressP = tPress;
        __lgSlider.vPress = 0;
        __lgSlider.gelX = 0;
        __lgSlider.vGelX = 0;
        __lgSlider.gelY = 0;
        __lgSlider.vGelY = 0;
        __lgSlider.skew = targetSkewNow;
        __lgSlider.vSkew = 0;
        const stillLive = Boolean(tPress > 0.1 || __lgSlider.pressed || __lgSlider.dragging);
        __lgSlider.lastLiveClass = stillLive;
        track.classList?.toggle?.('is-droplet-live', stillLive);
        setEffortTrackVar(track, '--seg-press-p', qEffortPress(tPress));
        setEffortTrackVar(track, '--seg-gel', '0');
        setEffortTrackVar(track, '--seg-skew', qEffortSkew(targetSkewNow));
        if (tPress === 0 && Math.abs(targetSkewNow) < 0.01) {
            __lgSlider.liveBaseW = __lgSlider.w;
            __lgSlider.liveBaseH = __lgSlider.h;
            __lgSlider.lastPaintW = __lgSlider.w;
            __lgSlider.lastPaintH = __lgSlider.h;
            if (__lgSlider.lastBorderRadius !== '') {
                thumb.style.borderRadius = '';
                __lgSlider.lastBorderRadius = '';
            }
            thumb.style.width = `${__lgSlider.w.toFixed(2)}px`;
            thumb.style.height = `${__lgSlider.h.toFixed(2)}px`;
            __lgSlider.lastLiveClass = false;
            track.classList?.remove?.('is-droplet-live');
            setEffortTrackVar(track, '--seg-press-p', '0');
            setEffortTrackVar(track, '--seg-gel', '0');
            setEffortTrackVar(track, '--seg-skew', '0deg');
            setEffortTrackVar(track, '--seg-chroma', '0');
            thumb.style.transform = `translate3d(${__lgSlider.x.toFixed(2)}px, ${__lgSlider.y.toFixed(2)}px, 0) scale(1, 1)`;
            if (typeof window.__lgSyncDropletLens === 'function')
                window.__lgSyncDropletLens(track, { active: false });
        }
        __lgSlider.raf = 0;
    }
    else {
        __lgSlider.raf = requestAnimationFrame(stepLiquidEffortThumb);
    }
}
function wakeLiquidEffortThumb() {
    if (__lgSlider.isBypassed())
        return;
    if (!__lgSlider.raf) {
        __lgSlider.lastT = performance.now();
        __lgSlider.raf = requestAnimationFrame(stepLiquidEffortThumb);
    }
}
function syncLiquidEffortThumb({ immediate = false } = {}) {
    const track = modelNode('msEffortTrack');
    const thumb = getEffortThumbEl(track);
    const activePill = track && track.querySelector('button.ms-effort-pill.is-selected');
    if (!track || !thumb || !activePill)
        return;
    getEffortTrackPills(track, true);
    // 页面处于其他导航视图（hidden）时直接退出，由 ResizeObserver 与 setConsolePage('overview') 在重新可见时单次校准，严禁挂载递归 rAF
    if (track.offsetParent === null || activePill.offsetWidth === 0)
        return;
    const nx = activePill.offsetLeft;
    const ny = activePill.offsetTop;
    const nw = activePill.offsetWidth;
    const nh = activePill.offsetHeight;
    __lgSlider.tx = nx;
    __lgSlider.ty = ny;
    __lgSlider.tw = nw;
    __lgSlider.th = nh;
    if (immediate || !track.__lgThumbReady || __lgSlider.isBypassed()) {
        track.__lgThumbReady = true;
        __lgSlider.x = nx;
        __lgSlider.y = ny;
        __lgSlider.w = nw;
        __lgSlider.h = nh;
        __lgSlider.vx = 0;
        __lgSlider.vy = 0;
        __lgSlider.vw = 0;
        __lgSlider.vh = 0;
        __lgSlider.pressP = 0;
        __lgSlider.vPress = 0;
        __lgSlider.gelX = 0;
        __lgSlider.vGelX = 0;
        __lgSlider.gelY = 0;
        __lgSlider.vGelY = 0;
        __lgSlider.skew = 0;
        __lgSlider.vSkew = 0;
        __lgSlider.overRatio = 0;
        __lgSlider.liveBaseW = nw;
        __lgSlider.liveBaseH = nh;
        __lgSlider.lastPaintW = nw;
        __lgSlider.lastPaintH = nh;
        if (__lgSlider.lastBorderRadius !== '') {
            thumb.style.borderRadius = '';
            __lgSlider.lastBorderRadius = '';
        }
        track.classList?.remove?.('is-droplet-live');
        track.style?.setProperty?.('--seg-press-p', '0');
        track.style?.setProperty?.('--seg-gel', '0');
        track.style?.setProperty?.('--seg-skew', '0deg');
        thumb.style.width = `${nw}px`;
        thumb.style.height = `${nh}px`;
        const snapTf = `translate3d(${nx}px, ${ny}px, 0) scale(1, 1)`;
        __lgSlider.lastTransform = snapTf;
        thumb.style.transform = snapTf;
        if (typeof window.__lgSyncDropletLens === 'function')
            window.__lgSyncDropletLens(track, { active: false });
        return;
    }
    if (!__lgSlider.dragging && Math.hypot(nx - __lgSlider.x, ny - __lgSlider.y) > 8) {
        __lgSlider.vPress = Math.max(__lgSlider.vPress, 3.5);
    }
    wakeLiquidEffortThumb();
}
