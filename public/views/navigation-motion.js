let toastTimer;
let toastHideTimer;
function inferConsoleToastKind(msg) {
  const s = String(msg || '').trim();
  if (/^(?:✅|🟢)/.test(s) || s.includes('成功') || s.includes('已保存') || s.includes('已复制') || s.includes('已完成')) return 'ok';
  if (s.startsWith('❌') || s.includes('失败') || s.includes('错误')) return 'err';
  if (/^(?:⚠️|⚠|🟡)/.test(s) || s.includes('警告')) return 'warn';
  return 'info';
}
function stripLeadingToastEmoji(msg) {
  const raw = String(msg ?? '');
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  const variant = root?.dataset?.themeVariant || '';
  if (variant === 'google-dark' || variant === 'google-light') return raw;
  const cleaned = raw.replace(/^(?:[✅❌⚠ℹ🔔💡✨🎉🟢🟡🔴⚪⚫💤⏸⏹⏳⏰🔄🎨👗🔍📌🎵📺📱🚀⚡🧹🗑📂💾🔑🛡🐾👑🌐🔗📦])\uFE0F?\s*/u, '');
  return cleaned || raw;
}
function showConsoleToast(message) {
  const toast = document.getElementById('consoleToast');
  if (!toast) return;
  const wasOpen = !toast.hidden && !toast.classList.contains('is-toast-closing');
  clearTimeout(toastTimer);
  clearTimeout(toastHideTimer);
  toast.classList.remove('is-toast-closing');
  const kind = inferConsoleToastKind(message);
  const __lgAutoCtx = typeof window !== 'undefined' && window.__lgSilentAutoSaveCtx;
  if (__lgAutoCtx && Date.now() < __lgAutoCtx.expiresAt && kind !== 'error' && kind !== 'warn') {
    if (window.__lgAppleMotion && typeof window.__lgAppleMotion.showAutoSaveWhisper === 'function') {
      window.__lgAppleMotion.showAutoSaveWhisper(__lgAutoCtx.sectionId);
      return;
    }
  }
  if (toast.dataset) toast.dataset.toastKind = kind;
  toast.textContent = stripLeadingToastEmoji(message);
  toast.hidden = false;
  if (wasOpen) {
    toast.classList.remove('is-toast-bump');
    void toast.offsetWidth;
    toast.classList.add('is-toast-bump');
  } else {
    toast.classList.remove('is-toast-bump');
  }
  toastTimer = setTimeout(() => {
    const root = document.documentElement;
    const variant = root?.dataset?.themeVariant || '';
    const skipAnim = Boolean(root?.classList?.contains('spring-reduced-motion') || variant === 'google-dark' || variant === 'google-light');
    if (skipAnim) {
      toast.classList.remove('is-toast-closing', 'is-toast-bump');
      toast.hidden = true;
      return;
    }
    toast.classList.remove('is-toast-bump');
    toast.classList.add('is-toast-closing');
    toastHideTimer = setTimeout(() => {
      toast.classList.remove('is-toast-closing');
      toast.hidden = true;
    }, 185);
  }, 4000);
}
// ── 全局界面卡片交错缓出级联弹出引擎（Staggered Card Cascade Engine）──────────────
const __staggerTimers = new WeakMap();
const pageCascadeCleanup = new WeakMap();
const isStreamlinedMotionTheme = () => {
  const v = document.documentElement.dataset.themeVariant;
  return typeof v === 'string' && v.startsWith('google-');
};
var PRIMARY_NAV_ORDER_FALLBACK = [
  'overview',
  'live',
  'persona',
  'memory',
  'social-v2',
  'slang',
  'onboarding',
  'sessions',
  'wechat',
  'telegram',
  'discord',
  'bilibili',
  'douyin',
  'ncm',
  'usage',
  'access',
  'operations',
];
var __lgPageStageGhosts = globalThis.__lgPageStageGhosts || new WeakMap();
function resolvePrimaryNavDirection(prevPage, nextPage) {
  let order = [];
  const mainNavRoot = document.getElementById('mainNav');
  const hiddenNavRoot = document.getElementById('navHiddenPluginsList');
  const navBtns = [
    ...(mainNavRoot && typeof mainNavRoot.querySelectorAll === 'function' ? Array.from(mainNavRoot.querySelectorAll('[data-view]')) : []),
    ...(hiddenNavRoot && typeof hiddenNavRoot.querySelectorAll === 'function' ? Array.from(hiddenNavRoot.querySelectorAll('[data-view]')) : []),
  ];
  if (navBtns.length) {
    order = Array.from(navBtns)
      .filter((b) => b && b.style?.display !== 'none' && !b.hidden)
      .map((b) => b.dataset?.view)
      .filter((key) => Boolean(key));
  }
  if (!order.length) order = PRIMARY_NAV_ORDER_FALLBACK;
  const prevIdx = order.indexOf(prevPage);
  const nextIdx = order.indexOf(nextPage);
  if (prevIdx < 0 || nextIdx < 0 || prevIdx === nextIdx) {
    return { dirY: 1, span: 1, changed: Boolean(prevPage && nextPage && prevPage !== nextPage) };
  }
  return {
    dirY: nextIdx > prevIdx ? 1 : -1,
    span: Math.max(1, Math.abs(nextIdx - prevIdx)),
    changed: true,
  };
}
window.resolvePrimaryNavDirection = resolvePrimaryNavDirection;
function selectOutgoingPanels(prevPage) {
  const candidates = [];
  const panels = document.querySelectorAll(`section.card[data-page="${prevPage}"]:not([hidden])`);
  for (let index = 0; index < panels.length; index++) {
    const el = panels[index];
    if (!el || el.classList?.contains('persona-tab-hidden') || el.offsetWidth <= 0) continue;
    // 大卡片跳过整树克隆，找到两张候选卡后不再读取其余卡片布局。
    const height = el.offsetHeight;
    if (height <= 0 || height > 560) continue;
    if (typeof el.querySelectorAll === 'function' && el.querySelectorAll('*').length > 110) continue;
    candidates.push(el);
    if (candidates.length === 2) break;
  }
  return candidates;
}
function spawnOutgoingPageGhosts(prevPage, dirY = 1, span = 1) {
  const reduced = Boolean((__reducedMotionQuery && __reducedMotionQuery.matches) || document.documentElement?.classList?.contains('spring-reduced-motion'));
  if (reduced || !prevPage) return;
  const sign = dirY < 0 ? -1 : 1;
  const shiftAbs = Math.min(38, 26 + Math.max(0, (Number(span) || 1) - 1) * 2.2);
  const exitY = -sign * Math.round(shiftAbs * 0.78);
  const candidates = selectOutgoingPanels(prevPage);
  if (!candidates.length) return;
  const maxGhostH = Math.max(480, typeof window.innerHeight === 'number' && window.innerHeight > 0 ? window.innerHeight - 90 : 720);
  const prepared = [];
  for (const el of candidates) {
    const stage = el.offsetParent || el.parentElement;
    if (!stage || typeof el.cloneNode !== 'function' || typeof stage.appendChild !== 'function') continue;
    try {
      const ghost = el.cloneNode(true);
      if (!ghost || !ghost.style) continue;
      ghost.removeAttribute?.('id');
      ghost.removeAttribute?.('data-page');
      ghost.removeAttribute?.('data-persona-panel');
      ghost.querySelectorAll?.('[id],[name],[for]').forEach((n) => {
        n.removeAttribute('id');
        n.removeAttribute('name');
        n.removeAttribute('for');
      });
      ghost.hidden = false;
      ghost.inert = true;
      ghost.tabIndex = -1;
      ghost.setAttribute?.('aria-hidden', 'true');
      ghost.classList?.remove('is-stagger-pop', 'is-lg-tab-enter', 'is-subpanel-pop');
      ghost.classList?.add('lg-page-exit-ghost');
      prepared.push({
        ghost,
        stage,
        left: el.offsetLeft || 0,
        top: el.offsetTop || 0,
        width: el.offsetWidth,
        height: Math.min(el.offsetHeight, maxGhostH),
      });
    } catch {
      globalThis.noteFallback?.('navigation-motion:cleanup:spawnOutgoingPageGhosts.removeAttribute');
    }
  }
  const stages = new Set(prepared.map((p) => p.stage));
  for (const stage of stages) {
    const old = __lgPageStageGhosts.get(stage);
    if (old) {
      clearTimeout(old.timer);
      old.nodes.forEach((n) => {
        try {
          n.remove();
        } catch {
          globalThis.noteFallback?.('navigation-motion:cleanup:spawnOutgoingPageGhosts.remove');
        }
      });
      if (old.addedRel) stage.classList?.remove('lg-tab-stage-rel');
      __lgPageStageGhosts.delete(stage);
    }
    let addedRel = false;
    try {
      const pos = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(stage)?.position : '';
      if (!pos || pos === 'static') {
        stage.classList?.add('lg-tab-stage-rel');
        addedRel = true;
      }
    } catch {
      globalThis.noteFallback?.('navigation-motion:fallback:spawnOutgoingPageGhosts.getComputedStyle');
    }
    const nodes = [];
    for (const p of prepared) {
      if (p.stage !== stage) continue;
      p.ghost.style.position = 'absolute';
      p.ghost.style.left = `${p.left}px`;
      p.ghost.style.top = `${p.top}px`;
      p.ghost.style.width = `${p.width}px`;
      p.ghost.style.maxHeight = `${p.height}px`;
      p.ghost.style.overflow = 'hidden';
      p.ghost.style.pointerEvents = 'none';
      p.ghost.style.margin = '0';
      p.ghost.style.zIndex = '2';
      p.ghost.style.setProperty('--lg-page-exit-y', `${exitY}px`);
      stage.appendChild(p.ghost);
      nodes.push(p.ghost);
    }
    if (nodes.length) {
      const timer = setTimeout(() => {
        nodes.forEach((n) => {
          try {
            n.remove();
          } catch {
            globalThis.noteFallback?.('navigation-motion:cleanup:spawnOutgoingPageGhosts.remove');
          }
        });
        if (addedRel) stage.classList?.remove('lg-tab-stage-rel');
        __lgPageStageGhosts.delete(stage);
      }, 235);
      __lgPageStageGhosts.set(stage, { nodes, timer, addedRel });
    } else if (addedRel) {
      stage.classList?.remove('lg-tab-stage-rel');
    }
  }
}
function staggerRevealCards(nodeList, { baseDelay = 0, stepMs = 26, maxDelay = 160, sortVisual = true, shiftY = null } = {}) {
  if (__reducedMotionQuery && __reducedMotionQuery.matches) return;
  if (!nodeList) return;
  const hasNativeCssAnim = typeof window !== 'undefined' && typeof window.AnimationEvent === 'function';
  stepMs = Math.min(stepMs, 36);
  maxDelay = Math.min(maxDelay, hasNativeCssAnim ? 185 : 110);
  baseDelay = Math.min(baseDelay, 80);
  let items = Array.from(nodeList).filter((el) => el && !el.hidden && !el.classList?.contains('persona-tab-hidden') && el.offsetParent !== null);
  if (!items.length) return;
  if (sortVisual && items.length > 1) {
    const measured = items.map((el) => {
      const r = el.getBoundingClientRect();
      return { el, row: Math.round(r.top / 24), left: r.left };
    });
    measured.sort((a, b) => (a.row !== b.row ? a.row - b.row : a.left - b.left));
    items = measured.map((m) => m.el);
  }
  const interruptedSnaps = new Map();
  let hadActiveAnim = false;
  for (const el of items) {
    const prevTimer = __staggerTimers.get(el);
    if (prevTimer) clearTimeout(prevTimer);
    const wasRunning = el.classList.contains('is-stagger-pop') || Boolean(el.__appleSmoothWaapi);
    if (wasRunning && hasNativeCssAnim && typeof window.getComputedStyle === 'function' && typeof el.animate === 'function') {
      try {
        const cs = window.getComputedStyle(el);
        const tf = cs.transform;
        const op = parseFloat(cs.opacity);
        if (tf && tf !== 'none') {
          interruptedSnaps.set(el, {
            transform: tf,
            opacity: Number.isFinite(op) ? Math.max(0.18, Math.min(1, op)) : 0.85,
          });
        }
      } catch {
        globalThis.noteFallback?.('navigation-motion:lookup:staggerRevealCards.parseFloat');
      }
    }
    if (wasRunning) hadActiveAnim = true;
    pageCascadeCleanup.get(el)?.();
    if (el.__appleSmoothWaapi) {
      try {
        el.__appleSmoothWaapi.cancel();
      } catch {
        globalThis.noteFallback?.('navigation-motion:cleanup:staggerRevealCards.cancel');
      }
      el.__appleSmoothWaapi = null;
    }
    if (el.classList.contains('is-stagger-pop')) {
      hadActiveAnim = true;
      el.classList.remove('is-stagger-pop');
    }
    el.style.removeProperty('--stagger-delay');
    el.style.removeProperty('--lg-page-shift-y');
  }
  // 仅当打断正在播出的级联动画且无 WAAPI 连续接管时才按需局部重排
  if (hadActiveAnim && interruptedSnaps.size === 0) {
    void document.body.offsetWidth;
  }
  const hasCustomY = Number.isFinite(shiftY);
  items.forEach((el, idx) => {
    const delay = Math.min(maxDelay, baseDelay + idx * stepMs);
    const snap = interruptedSnaps.get(el);
    if (snap && typeof el.animate === 'function') {
      if (hasCustomY) el.style.setProperty('--lg-page-shift-y', `${Math.round(shiftY)}px`);
      const waapi = el.animate(
        [
          { opacity: snap.opacity, transform: snap.transform },
          { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
        ],
        { duration: 260, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' },
      );
      el.__appleSmoothWaapi = waapi;
      const clearWaapi = () => {
        if (el.__appleSmoothWaapi === waapi) {
          try {
            waapi.cancel();
          } catch {
            globalThis.noteFallback?.('navigation-motion:cleanup:clearWaapi.cancel');
          }
          el.__appleSmoothWaapi = null;
          el.style.removeProperty('--lg-page-shift-y');
          pageCascadeCleanup.delete(el);
        }
      };
      pageCascadeCleanup.set(el, clearWaapi);
      waapi.onfinish = clearWaapi;
      waapi.oncancel = clearWaapi;
      return;
    }
    el.style.setProperty('--stagger-delay', `${delay}ms`);
    if (hasCustomY) el.style.setProperty('--lg-page-shift-y', `${Math.round(shiftY)}px`);
    el.classList.add('is-stagger-pop');
    const onAnimEnd = (ev) => {
      if (ev && ev.target !== el) return;
      cleanup();
    };
    const cleanup = () => {
      pageCascadeCleanup.delete(el);
      const t = __staggerTimers.get(el);
      if (t) {
        clearTimeout(t);
        __staggerTimers.delete(el);
      }
      el.removeEventListener?.('animationend', onAnimEnd);
      el.classList.remove('is-stagger-pop');
      el.style.removeProperty('--stagger-delay');
      el.style.removeProperty('--lg-page-shift-y');
    };
    pageCascadeCleanup.set(el, cleanup);
    el.addEventListener('animationend', onAnimEnd);
    const fallbackMs = hasNativeCssAnim ? delay + 390 : Math.min(285, delay + 205);
    __staggerTimers.set(el, setTimeout(cleanup, fallbackMs));
  });
}
window.staggerRevealCards = staggerRevealCards;
var __dockPopTimer = 0;
// ── 二级菜单核心控制器：纯 CSS transition 双向可打断 <details> 抽屉平滑开合 + 二级子面板联动缓出 ──
const __detailsState = new WeakMap();
const __subPanelTimers = new WeakMap();
function animateSubPanel(el) {
  if (!el || el.hidden || (__reducedMotionQuery && __reducedMotionQuery.matches)) return;
  const prev = __subPanelTimers.get(el);
  if (prev) clearTimeout(prev);
  el.classList.remove('is-subpanel-pop');
  void el.offsetWidth;
  el.classList.add('is-subpanel-pop');
  const onDoneAnimEnd = (ev) => {
    if (ev && ev.target !== el) return;
    done();
  };
  const done = () => {
    const t = __subPanelTimers.get(el);
    if (t) {
      clearTimeout(t);
      __subPanelTimers.delete(el);
    }
    el.removeEventListener?.('animationend', onDoneAnimEnd);
    el.classList.remove('is-subpanel-pop');
  };
  el.addEventListener('animationend', onDoneAnimEnd);
  __subPanelTimers.set(el, setTimeout(done, 360));
}
window.animateSubPanel = animateSubPanel;
// ── Apple iOS 26 / Emil Kowalski 液态玻璃二级分段空间同向衔接引擎 ──────────────
// 1) 空间矢量同频 (Spatial Vector Coupling)：面板滑入/滑出方向与上方液态水滴滑块移动方向严格一致，跨多档时位移按跨度自适应；
// 2) 双面板交叠溶解 (Outgoing Ghost Cross-Dissolve)：真实 DOM 同步切换 hidden（零逻辑竞态），离场残影以 0.32,0.72,0,1 曲线反向微移消融；
// 3) 液态焦平面凝结 (Optical Focal Condensation)：入场内容由 2.5px 光学微焦模糊在 170ms 内凝结对焦（避开 backdrop-filter 根节点以防闪烁）；
// 4) 外层玻璃卡高度弹性包络 (Liquid Platter Height Morph)：同卡内切换子标签时平滑过渡卡片外框高度，消除底部硬跳变。
var __lgSubTabStageGhosts = globalThis.__lgSubTabStageGhosts || new WeakMap();
var __lgSubTabEnterTimers = globalThis.__lgSubTabEnterTimers || new WeakMap();
var __lgHostMorphState = globalThis.__lgHostMorphState || new WeakMap();
var __lgActivePopExits = globalThis.__lgActivePopExits || new Map();
var __lgDragTugState = { els: [], track: null, active: false, tugPx: 0, writtenTugPx: 0, reboundTimers: new WeakMap() };
var __lgHandedOffTugPx = 0;
function finalizeSubTabPopExit(el) {
  const rec = __lgActivePopExits.get(el);
  if (!rec) return;
  __lgActivePopExits.delete(el);
  if (rec.timer) clearTimeout(rec.timer);
  el.classList?.remove('lg-tab-pop-exit');
  if (rec.prevInert !== undefined) {
    try {
      el.inert = rec.prevInert;
    } catch {
      globalThis.noteFallback?.('navigation-motion:fallback:finalizeSubTabPopExit.access');
    }
  }
  if (el.style) {
    el.style.left = '';
    el.style.top = '';
    el.style.width = '';
    el.style.maxHeight = '';
    el.style.removeProperty?.('--lg-pop-display');
    el.style.removeProperty?.('--lg-tab-exit-start');
    el.style.removeProperty?.('--lg-tab-exit-glide');
  }
  if (rec.stage) {
    let stageStillUsed = false;
    __lgActivePopExits.forEach((other) => {
      if (other.stage === rec.stage) stageStillUsed = true;
    });
    if (!stageStillUsed) {
      if (rec.addedRel) rec.stage.classList?.remove('lg-tab-stage-rel');
      rec.stage.classList?.remove('lg-tab-stage-clip');
    }
  }
}
function flushActiveSubTabExits() {
  if (!__lgActivePopExits.size) return;
  for (const el of [...__lgActivePopExits.keys()]) {
    finalizeSubTabPopExit(el);
  }
}
window.flushActiveSubTabExits = flushActiveSubTabExits;
function resolveTabDirection(orderOrTrack, prevKey, nextKey, dataProp = '') {
  let keys = [];
  if (Array.isArray(orderOrTrack)) {
    keys = orderOrTrack;
  } else if (orderOrTrack && typeof orderOrTrack.querySelectorAll === 'function' && dataProp) {
    keys = Array.from(orderOrTrack.querySelectorAll('button,[role="tab"]'))
      .map((b) => b?.dataset?.[dataProp])
      .filter((key) => Boolean(key));
  }
  const prevIdx = keys.indexOf(prevKey);
  const nextIdx = keys.indexOf(nextKey);
  if (prevIdx < 0 || nextIdx < 0 || prevIdx === nextIdx) {
    return { dir: 1, span: 1, changed: prevKey !== nextKey };
  }
  return {
    dir: nextIdx > prevIdx ? 1 : -1,
    span: Math.max(1, Math.abs(nextIdx - prevIdx)),
    changed: true,
  };
}
window.resolveTabDirection = resolveTabDirection;
function isSubTabElVisible(el) {
  return Boolean(
    el &&
    !el.hidden &&
    !el.classList?.contains('lg-tab-pop-exit') &&
    !el.classList?.contains('persona-tab-hidden') &&
    (!el.classList?.contains('slang-panel') || el.classList.contains('active')),
  );
}
function resolveActivePanelsForSubTabTrack(track) {
  if (!track) return [];
  const id = track.id || '';
  if (id === 'personaMainTabs') {
    return Array.from(document.querySelectorAll('[data-persona-panel]')).filter(isSubTabElVisible);
  }
  if (id === 'memMainTabs') {
    return Array.from(document.querySelectorAll('#section-sqlite-memory .mem-panel')).filter(isSubTabElVisible);
  }
  if (id === 'v2MainTabs') {
    const inner = Array.from(document.querySelectorAll('#section-social-v2 [data-v2-panel]')).filter(isSubTabElVisible);
    const fact = document.getElementById('section-v2-factcheck');
    const qzone = document.getElementById('section-v2-qzone');
    const trpg = document.getElementById('section-v2-trpg');
    const tabletop = document.getElementById('section-v2-tabletop');
    const idiom = document.getElementById('section-v2-idiom');
    if (isSubTabElVisible(fact)) inner.push(fact);
    if (isSubTabElVisible(qzone)) inner.push(qzone);
    if (isSubTabElVisible(trpg)) inner.push(trpg);
    if (isSubTabElVisible(tabletop)) inner.push(tabletop);
    if (isSubTabElVisible(idiom)) inner.push(idiom);
    return inner;
  }
  if (id === 'slangMainTabs') {
    return Array.from(document.querySelectorAll('#section-slang .slang-panel')).filter(isSubTabElVisible);
  }
  if (id === 'v2OpTabs') {
    return Array.from(document.querySelectorAll('#v2OwnerProactivePage [data-op-panel]')).filter(isSubTabElVisible);
  }
  if (id === 'marketMainTabs') {
    return Array.from(document.querySelectorAll('#marketBody [data-market-panel]')).filter(isSubTabElVisible);
  }
  if (track.classList?.contains('page-jump-nav')) {
    const page = track.dataset?.page || '';
    if (page) {
      return Array.from(document.querySelectorAll(`section.card[data-page="${page}"]`)).filter(isSubTabElVisible);
    }
  }
  return [];
}
function applySubTabDragTug(track, dragDeltaPx = 0, active = false, willSwitch = false) {
  const reduced = Boolean((__reducedMotionQuery && __reducedMotionQuery.matches) || document.documentElement?.classList?.contains('spring-reduced-motion'));
  if (reduced) return;
  if (active) {
    if (!__lgDragTugState.active || __lgDragTugState.track !== track) {
      // v3.5.0-beta.40: 单次手势仅在起拖首帧解析面板，并跳过 >260 节点的超重巨型表格/60卡片墙层提升，消除首帧大纹理上传卡顿
      const candidates = resolveActivePanelsForSubTabTrack(track).filter((el) => {
        if (!el) return false;
        if (typeof el.querySelectorAll === 'function' && el.querySelectorAll('*').length > 260) return false;
        return true;
      });
      __lgDragTugState.els = candidates;
      __lgDragTugState.track = track;
      __lgDragTugState.active = true;
      __lgDragTugState.writtenTugPx = NaN;
      for (const el of candidates) {
        const rt = __lgDragTugState.reboundTimers.get(el);
        if (rt) {
          clearTimeout(rt);
          __lgDragTugState.reboundTimers.delete(el);
        }
        el.classList?.remove('is-lg-drag-rebound');
        el.classList?.add('is-lg-drag-tug');
      }
    }
    if (!__lgDragTugState.els.length) return;
    const sgn = dragDeltaPx >= 0 ? 1 : -1;
    const tugPx = -sgn * 22 * (1 - Math.exp(-Math.abs(dragDeltaPx) / 92));
    __lgDragTugState.tugPx = tugPx;
    if (!Number.isFinite(__lgDragTugState.writtenTugPx) || Math.abs(tugPx - __lgDragTugState.writtenTugPx) >= 0.15) {
      __lgDragTugState.writtenTugPx = tugPx;
      const val = `${tugPx.toFixed(2)}px`;
      for (const el of __lgDragTugState.els) {
        el.style?.setProperty('--lg-drag-tug-x', val);
      }
    }
    return;
  }
  const prevEls = __lgDragTugState.els;
  const lastTug = __lgDragTugState.tugPx || 0;
  __lgDragTugState.els = [];
  __lgDragTugState.track = null;
  __lgDragTugState.active = false;
  __lgDragTugState.tugPx = 0;
  __lgDragTugState.writtenTugPx = 0;
  if (!prevEls.length) return;
  if (willSwitch) {
    __lgHandedOffTugPx = lastTug;
    for (const el of prevEls) {
      el.classList?.remove('is-lg-drag-tug', 'is-lg-drag-rebound');
      el.style?.removeProperty('--lg-drag-tug-x');
    }
  } else {
    for (const el of prevEls) {
      el.classList?.remove('is-lg-drag-tug');
      el.classList?.add('is-lg-drag-rebound');
      el.style?.setProperty('--lg-drag-tug-x', '0px');
      const t = setTimeout(() => {
        el.classList?.remove('is-lg-drag-rebound');
        el.style?.removeProperty('--lg-drag-tug-x');
        __lgDragTugState.reboundTimers.delete(el);
      }, 300);
      __lgDragTugState.reboundTimers.set(el, t);
    }
  }
}
window.applySubTabDragTug = applySubTabDragTug;
function transitionSubTabPanels({ prevEls = [], nextEls = [], dir = 1, span = 1, hostCard = null, animate = true, applyVisibility } = {}) {
  if (typeof applyVisibility !== 'function') return;
  __lgHandedOffTugPx = 0;
  const reduced = Boolean((__reducedMotionQuery && __reducedMotionQuery.matches) || document.documentElement?.classList?.contains('spring-reduced-motion'));
  if (!animate || reduced) {
    flushActiveSubTabExits();
    applyVisibility();
    return;
  }
  const sign = dir < 0 ? -1 : 1;
  const shiftPx = Math.min(22, 14 + Math.max(0, (Number(span) || 1) - 1) * 3);
  if (hostCard) {
    const activeMorph = __lgHostMorphState.get(hostCard);
    if (activeMorph) {
      clearTimeout(activeMorph.timer);
      __lgHostMorphState.delete(hostCard);
      hostCard.style.transition = '';
      hostCard.style.height = '';
      hostCard.style.overflow = '';
    }
  }
  if (window.__allViewsBootstrapped && typeof window.__lgYieldWebglForTransition === 'function') {
    window.__lgYieldWebglForTransition(280);
  }
  // 1) 清理在途离场状态与拖拽残余，立即切换真实显隐（零双页重影叠加、零 stage 定位篡改抖动）
  flushActiveSubTabExits();
  for (const el of Array.from(prevEls || [])) {
    if (!el || !el.classList) continue;
    const prevEnterT = __lgSubTabEnterTimers.get(el);
    if (prevEnterT) {
      clearTimeout(prevEnterT);
      __lgSubTabEnterTimers.delete(el);
    }
    el.classList.remove('is-lg-tab-enter', 'is-stagger-pop', 'is-subpanel-pop', 'is-lg-drag-tug', 'is-lg-drag-rebound');
    el.style?.removeProperty('--lg-tab-shift');
    el.style?.removeProperty('--lg-tab-glide');
    el.style?.removeProperty('--lg-tab-dir');
    el.style?.removeProperty('--lg-tab-delay');
    el.style?.removeProperty('--lg-drag-tug-x');
  }
  // 2) 同步执行真实 DOM 显隐切换（旧面板即刻退场，杜绝半透明玻璃卡片前后叠加）
  applyVisibility();
  const resolvedNext = (typeof nextEls === 'function' ? nextEls() : nextEls) || [];
  const liveNext = Array.from(resolvedNext).filter((el) => isSubTabElVisible(el));
  // 3) 入场面板单轴干净滑入（去除相互打架的多轴垂直 stagger 与次级子元素错位抖动）
  const needRestartEls = [];
  for (const el of liveNext) {
    const prevT = __lgSubTabEnterTimers.get(el);
    if (prevT) clearTimeout(prevT);
    finalizeSubTabPopExit(el);
    const hadEnter = Boolean(el.classList?.contains('is-lg-tab-enter'));
    el.classList?.remove('is-lg-tab-enter', 'is-stagger-pop', 'is-subpanel-pop', 'is-lg-drag-tug', 'is-lg-drag-rebound');
    if (hadEnter) needRestartEls.push(el);
  }
  if (liveNext.length) {
    for (const el of needRestartEls) {
      void el.offsetWidth;
    }
    liveNext.forEach((el) => {
      el.style?.setProperty('--lg-tab-shift', `${sign * shiftPx}px`);
      el.style?.setProperty('--lg-tab-dir', String(sign));
      el.style?.setProperty('--lg-tab-delay', '0ms');
      el.classList?.add('is-lg-tab-enter');
      const cleanup = (ev) => {
        if (ev && ev.target && ev.target !== el) return;
        const t = __lgSubTabEnterTimers.get(el);
        if (t) {
          clearTimeout(t);
          __lgSubTabEnterTimers.delete(el);
        }
        el.removeEventListener?.('animationend', cleanup);
        el.classList?.remove('is-lg-tab-enter');
        el.style?.removeProperty('--lg-tab-shift');
        el.style?.removeProperty('--lg-tab-glide');
        el.style?.removeProperty('--lg-tab-dir');
        el.style?.removeProperty('--lg-tab-delay');
      };
      el.addEventListener?.('animationend', cleanup);
      __lgSubTabEnterTimers.set(
        el,
        setTimeout(() => cleanup(null), 260),
      );
    });
  }
}
window.transitionSubTabPanels = transitionSubTabPanels;
function pageCascadeTiming(streamlined, shiftY) {
  return streamlined
    ? { baseDelay: 0, stepMs: 22, maxDelay: 120, sortVisual: false, shiftY }
    : { baseDelay: 0, stepMs: 28, maxDelay: 175, sortVisual: false, shiftY };
}
function yieldForModalTransition(isOpen, reduced) {
  if (!reduced && typeof window.__lgYieldWebglForTransition === 'function') {
    window.__lgYieldWebglForTransition(isOpen ? 245 : 175);
  }
}
const primaryCascadeSelectors = [
  '.metrics:not([hidden]) > .metric',
  '.usage-ab-card',
  '#usageChartWrap',
  '.v2-preset-card',
  '#v2ReplySpeedBar',
  '.wake-monitor-item',
  '.sc-asr-card',
  '.sc-sliders-card',
  '.sc-rhythm-card',
  '.v2-feat',
  '.v2-tool-group',
  '.persona-item',
  '#petMasterBar',
  '.lg-pet-hero-card',
  '.official-pack-card',
  '.mem-topbar',
  '#memPanelStarmap',
  '.mem-sidebar-pane',
  '.mem-detail-pane',
  '.mem-sub-section',
  '.ob-status-card',
  '.ob-preset-card',
  '.bili-account-card',
  '#section-onboarding-wechat-dual > .bili-section-head',
  '#wxWhaleBridgeDetails',
  '#section-onboarding-wechat-dual > details.settings-group',
  '#wxDualDiscoveredBox',
  '#section-whitelist-hub > .card-head-unified',
  '#section-whitelist-hub > .setting-list',
  '#section-whitelist-hub > details.settings-group',
  '#section-sessions > .card-head-unified',
  '#section-sessions > .sess-toolbar',
  '#sessionList',
  '.market-toolbar',
  '.market-card',
  '.market-dev-card',
  '.ext-subpanel',
  '.ext-guide-card',
].join(', ');
