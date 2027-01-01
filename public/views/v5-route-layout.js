(function e() {
  if (!window.addEventListener || window.__catTouchClicks)
    return;
  const n = window.__catTouchClicks = /* @__PURE__ */ new WeakSet();
  let t;
  const s = { capture: true, passive: true };
  const o = () => {
    if (t && !t.ended)
      t.canceled = true;
  };
  window.__catTouchCanceled = (i) => !!t?.canceled && i.pointerId === t.id;
  window.addEventListener("pointerdown", (i) => {
    if (i.pointerType !== "touch") {
      t = void 0;
      return;
    }
    if (i.isPrimary === false) {
      o();
      return;
    }
    t = { id: i.pointerId, x: i.clientX, y: i.clientY, moved: false, canceled: false, ended: 0 };
  }, s);
  function a(i) {
    if (!t || i.pointerId !== t.id || t.ended)
      return;
    const c = Math.abs(i.clientX - t.x);
    const d = Math.abs(i.clientY - t.y);
    if (Math.hypot(c, d) >= 10)
      t.moved = true;
    if (d >= 8 && d >= c)
      t.canceled = true;
    if (i.type === "pointercancel")
      t.canceled = true;
    if (i.type !== "pointermove")
      t.ended = performance.now();
  }
  window.addEventListener("pointermove", a, s);
  window.addEventListener("pointerup", a, s);
  window.addEventListener("pointercancel", a, s);
  window.addEventListener("scroll", o, s);
  window.addEventListener("blur", o);
  window.addEventListener("click", (i) => {
    const c = i.pointerType;
    if (!i.detail || c && c !== "touch")
      return;
    const d = t?.ended && performance.now() - t.ended < 650;
    if (c !== "touch" && !d)
      return;
    n.add(i);
    if (!d || !t || !t.moved && !t.canceled)
      return;
    i.preventDefault();
    i.stopImmediatePropagation();
  }, true);
})();
function bindBottomDockEvents(e) {
  if (!e.__lgWheelBound && typeof e.addEventListener === "function") {
    e.__lgWheelBound = true;
    e.addEventListener("wheel", (n) => {
      const t = n.target?.closest?.(".lg-bottom-dock");
      if (!t || (Number(t.scrollWidth) || 0) <= (Number(t.clientWidth) || 0) + 4)
        return;
      if (Math.abs(n.deltaY) > Math.abs(n.deltaX) && n.deltaY !== 0) {
        t.scrollLeft += n.deltaY;
        window.__lgHorizontalScrollMask?.syncElement?.(t);
        n.preventDefault?.();
      }
    }, { passive: false });
  }
  if (!window.__lgBottomDockThemeObsBound && typeof MutationObserver === "function" && document.documentElement) {
    window.__lgBottomDockThemeObsBound = true;
    new MutationObserver(() => {
      const n = typeof currentConsolePage === "string" ? currentConsolePage : "overview";
      const t = syncLiquidBottomDock(n);
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (t)
            t.__lgSeg?.sync?.({ immediate: true });
          document.querySelectorAll(".v2-main-tabs.has-lg-thumb").forEach((s) => s?.__lgSeg?.sync?.({ immediate: true }));
        });
      }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme-variant"] });
  }
}
function revealConsoleSections(e, n, t, s) {
  document.querySelectorAll("[data-page]").forEach((o) => {
    if (o.id === "onboardingQuickBanner") {
      o.hidden = e !== "overview" || o.dataset?.shouldShow !== "1";
      return;
    }
    if (!o.hidden && o.dataset.page === n && n !== e) {
      pageCascadeCleanup.get(o)?.();
      o.querySelectorAll?.(".is-stagger-pop").forEach((i) => pageCascadeCleanup.get(i)?.());
    }
    const a = s ? o.id !== "extCapsulePage" : o.dataset.page !== e;
    if (o.hidden !== a)
      o.hidden = a;
  });
  delete document.documentElement.dataset.routePending;
  if ((t || !window.syncActivePageSubTabs) && typeof window.syncOnboardingSectionVisibility === "function") {
    window.syncOnboardingSectionVisibility();
  }
  if (e === "social-v2" && typeof setV2MainTab === "function") {
    if (["section-v2-factcheck", "section-v2-trpg", "section-v2-tabletop", "section-v2-qzone", "section-v2-idiom"].includes(t)) {
      if (typeof setV2AddonTab === "function")
        setV2AddonTab(t, { animate: false });
      setV2MainTab("addons", { animate: false });
    } else if (["v2OwnerProactivePage", "v2FriendProactivePage", "v2GroupProactivePage", "v2FeatureHub"].includes(t)) {
      setV2MainTab("features", { animate: false });
      if (t === "v2OwnerProactivePage" && typeof openOwnerProactivePage === "function")
        void openOwnerProactivePage();
      if (t === "v2FriendProactivePage" && typeof openFriendProactivePage === "function")
        void openFriendProactivePage();
      if (t === "v2GroupProactivePage" && typeof openProactiveGroups === "function")
        void openProactiveGroups();
    } else {
      setV2MainTab(typeof currentV2MainTab === "string" ? currentV2MainTab : "wake", { animate: false });
    }
  } else {
    const o = document.getElementById("v2AddonsSubTabs");
    const a = document.getElementById("section-v2-factcheck");
    const i = document.getElementById("section-v2-trpg");
    const c = document.getElementById("section-v2-tabletop");
    const d = document.getElementById("section-v2-qzone");
    const f = document.getElementById("section-v2-idiom");
    if (o)
      o.hidden = true;
    if (a)
      a.hidden = true;
    if (i)
      i.hidden = true;
    if (c)
      c.hidden = true;
    if (d)
      d.hidden = true;
    if (f)
      f.hidden = true;
  }
  if (e === "persona" && typeof setPersonaMainTab === "function") {
    const o = t ? document.getElementById(t)?.dataset?.personaPanel : "";
    setPersonaMainTab(o || (typeof currentPersonaTab === "string" ? currentPersonaTab : "role"), {
      animate: false
    });
  }
  if (t && typeof window.revealSectionInSubTabs === "function") {
    window.revealSectionInSubTabs(e, t);
  } else if (typeof window.syncActivePageSubTabs === "function") {
    window.syncActivePageSubTabs(e);
  }
  if (t && (e === "sessions" || e === "access" || e === "operations" || e === "onboarding")) {
    const o = e === "sessions" ? "sessionsJumpNav" : e === "access" ? "accessJumpNav" : e === "operations" ? "opsJumpNav" : "obJumpNav";
    const a = document.getElementById(o);
    if (a) {
      a.querySelectorAll("[data-jump-target]").forEach((i) => {
        const c = i.dataset.jumpTarget === t;
        i.classList.toggle("is-active", c);
        i.setAttribute("aria-selected", String(c));
      });
    }
  }
}
function markActiveNavigation(e) {
  syncLiquidBottomDock(e);
  const n = document.getElementById("mainNav");
  (n && typeof n.querySelectorAll === "function" ? n.querySelectorAll("[data-view]") : []).forEach((t) => {
    const s = t.dataset.view === e;
    t.classList.toggle("active", s);
    if (s) {
      t.setAttribute("aria-current", "page");
    } else {
      t.removeAttribute("aria-current");
    }
  });
  if (typeof window.onConsolePageChangedForSidebar === "function") {
    window.onConsolePageChangedForSidebar(e);
  }
}
function revealActiveNavItem(e, n, t, s) {
  const o = window.innerWidth <= 860;
  if (o && e.scrollWidth > e.clientWidth + 4) {
    const a = Math.max(0, Math.round(t.x + (n.offsetWidth - e.clientWidth) / 2));
    if (!s && typeof e.scrollTo === "function" && window.__allViewsBootstrapped && !navMotionReduced()) {
      e.scrollTo({ left: a, behavior: "smooth" });
    } else
      e.scrollLeft = a;
    window.__lgHorizontalScrollMask?.syncElement?.(e);
  } else if (!o && e.clientHeight) {
    const a = t.y + n.offsetHeight;
    if (t.y < e.scrollTop)
      e.scrollTop = Math.max(0, t.y - 4);
    else if (a > e.scrollTop + e.clientHeight)
      e.scrollTop = a + 4 - e.clientHeight;
  }
}
function scheduleIndicatorFrame(e) {
  if (pageLifecycle.sliderFrame && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(pageLifecycle.sliderFrame);
    pageLifecycle.sliderFrame = 0;
  }
  pageLifecycle.sliderFrame = requestAnimationFrame(() => {
    pageLifecycle.sliderFrame = 0;
    if (currentConsolePage !== e)
      return;
    document.querySelector(`.page-jump-nav[data-page="${e}"]`)?.__lgSeg?.sync?.({ immediate: true });
    document.querySelectorAll(`[data-page="${e}"].has-lg-thumb, [data-page="${e}"] .has-lg-thumb, [data-page="${e}"] .v2-main-tabs, [data-page="${e}"] .sess-filter-tabs, #lgBottomDockHost .lg-bottom-dock:not([hidden])`).forEach((n) => {
      n?.__lgSeg?.sync?.({ immediate: true });
    });
    if (e === "overview" && typeof syncLiquidEffortThumb === "function")
      syncLiquidEffortThumb({ immediate: true });
    if (e === "slang" && typeof syncSlangTabIndicator === "function")
      syncSlangTabIndicator();
    if (e === "sessions" && typeof syncSessTabIndicators === "function")
      syncSessTabIndicators({ immediate: true });
  });
}
function projectNavRelease(e, n, t, s, o) {
  const a = s * Math.max(0, 1 - o / 80) ** 2;
  const i = (e.ty + e.ty2) * 0.5 + Math.max(-e.th, Math.min(e.th, a * 0.025));
  let c = n[0];
  let d = Infinity;
  let f = e.ty;
  for (const T of n) {
    const r = t(T);
    const b = r.y + T.offsetHeight * 0.5;
    const m = Math.abs(b - i);
    if (m < d) {
      d = m;
      c = T;
      f = r.y;
    }
  }
  const g = Math.abs(f - e.y);
  const p = Math.min(960, g * 14);
  const w = Math.max(-p, Math.min(p, a * 0.55));
  return { best: c, handoffVy: w };
}
function bindNavDrag(e, n, t, s, o) {
  let a = null;
  let i = 0;
  let c = 0;
  let d = 0;
  let f = 0;
  let g = 0;
  let p = null;
  const w = () => {
    if (a == null)
      return;
    p = null;
    a = null;
    window.__lgNavDragging = false;
    n.pressing = false;
    n.dragging = false;
    e.classList?.remove?.("is-nav-pressing", "is-nav-dragging");
    t({ immediate: true });
  };
  e.addEventListener?.("pointerdown", (r) => {
    if (r.button !== 0)
      return;
    if (r.target?.closest?.(".nav-drag-handle") || document.documentElement?.dataset?.sidebarDragging === "1")
      return;
    const b = r.target?.closest?.(".nav-item.active");
    if (!b || window.innerWidth <= 860)
      return;
    a = r.pointerId;
    i = r.clientY;
    c = n.y;
    d = r.clientY;
    f = Date.now();
    g = 0;
    const m = Array.from(e.querySelectorAll(".nav-item")).filter((l) => !l.hidden && l.offsetHeight > 0 && l.style.display !== "none");
    const u = m.map((l) => {
      const y = s(l);
      return { el: l, top: y.y, cy: y.y + l.offsetHeight * 0.5 };
    });
    p = u.length ? {
      minY: u[0].top,
      maxY: u[u.length - 1].top,
      boxes: u
    } : null;
    window.__lgNavDragging = true;
    n.lifting = n.pressing = true;
    n.dragging = false;
    e.classList?.add?.("is-nav-pressing");
    if (!n.raf && typeof requestAnimationFrame === "function") {
      n.lastTs = 0;
      n.raf = requestAnimationFrame(o);
    }
  });
  window.addEventListener?.("pointermove", (r) => {
    if (a == null || r.pointerId != null && r.pointerId !== a)
      return;
    if (document.documentElement?.dataset?.sidebarDragging === "1") {
      w();
      return;
    }
    const b = r.clientY - i;
    if (!n.dragging && Math.abs(b) < 5)
      return;
    n.dragging = true;
    const m = Date.now();
    const u = Math.max(4, m - f) / 1e3;
    const l = (r.clientY - d) / u;
    const y = g * l < 0 ? 0 : 0.35;
    const E = Math.abs(g);
    g = g * y + l * (1 - y);
    updateNavStrain(n, E, Math.abs(g), u);
    d = r.clientY;
    f = m;
    if (!p)
      return;
    const { minY: h, maxY: P } = p;
    let v = c + b;
    if (v < h)
      v = h - (1 - Math.exp(-(h - v) / 28)) * 7;
    else if (v > P)
      v = P + (1 - Math.exp(-(v - P) / 28)) * 7;
    n.ty = v;
    n.ty2 = v + n.th;
    if (!n.raf && typeof requestAnimationFrame === "function")
      n.raf = requestAnimationFrame(o);
  });
  const T = (r) => {
    if (a == null || r?.pointerId != null && r.pointerId !== a)
      return;
    if (document.documentElement?.dataset?.sidebarDragging === "1") {
      w();
      return;
    }
    const b = n.dragging;
    const m = p;
    p = null;
    a = null;
    window.__lgNavDragging = false;
    n.pressing = false;
    n.dragging = false;
    e.classList?.remove?.("is-nav-pressing", "is-nav-dragging");
    if (!b) {
      if (!n.raf && typeof requestAnimationFrame === "function") {
        n.lastTs = 0;
        n.raf = requestAnimationFrame(o);
      }
      return;
    }
    const u = m ? m.boxes.map((h) => h.el) : Array.from(e.querySelectorAll(".nav-item")).filter((h) => !h.hidden && h.offsetHeight > 0 && h.style.display !== "none");
    if (!u.length) {
      t({ fromDrag: true });
      return;
    }
    const { best: l, handoffVy: y } = projectNavRelease(n, u, s, g, Math.max(0, Date.now() - f));
    const E = Math.min(72, Math.abs(y) * 0.16);
    n.vy += y - E;
    n.vy2 += y + E;
    if (l?.dataset?.view) {
      e.__suppressNextClick = true;
      setTimeout(() => {
        e.__suppressNextClick = false;
      }, 60);
      setConsolePage(l.dataset.view, { focus: false });
      t({ fromDrag: true });
    } else {
      t({ fromDrag: true });
    }
  };
  window.addEventListener?.("pointerup", T);
  window.addEventListener?.("pointercancel", (r) => {
    if (r.pointerId === a)
      w();
  });
  window.addEventListener?.("blur", w);
  window.addEventListener?.("pagehide", w);
  document.addEventListener?.("visibilitychange", () => {
    if (document.hidden)
      w();
  });
}
