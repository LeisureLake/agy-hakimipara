(function t() {
  if (!window.addEventListener || window.__catTouchClicks)
    return;
  const n = window.__catTouchClicks = /* @__PURE__ */ new WeakSet();
  let e;
  const s = { capture: true, passive: true };
  const i = () => {
    if (e && !e.ended)
      e.canceled = true;
  };
  window.__catTouchCanceled = (o) => !!e?.canceled && o.pointerId === e.id;
  window.addEventListener("pointerdown", (o) => {
    if (o.pointerType !== "touch") {
      e = void 0;
      return;
    }
    if (o.isPrimary === false) {
      i();
      return;
    }
    e = { id: o.pointerId, x: o.clientX, y: o.clientY, moved: false, canceled: false, ended: 0 };
  }, s);
  function a(o) {
    if (!e || o.pointerId !== e.id || e.ended)
      return;
    const c = Math.abs(o.clientX - e.x);
    const d = Math.abs(o.clientY - e.y);
    if (Math.hypot(c, d) >= 10)
      e.moved = true;
    if (d >= 8 && d >= c)
      e.canceled = true;
    if (o.type === "pointercancel")
      e.canceled = true;
    if (o.type !== "pointermove")
      e.ended = performance.now();
  }
  window.addEventListener("pointermove", a, s);
  window.addEventListener("pointerup", a, s);
  window.addEventListener("pointercancel", a, s);
  window.addEventListener("scroll", i, s);
  window.addEventListener("blur", i);
  window.addEventListener("click", (o) => {
    const c = o.pointerType;
    if (!o.detail || c && c !== "touch")
      return;
    const d = e?.ended && performance.now() - e.ended < 650;
    if (c !== "touch" && !d)
      return;
    n.add(o);
    if (!d || !e || !e.moved && !e.canceled)
      return;
    o.preventDefault();
    o.stopImmediatePropagation();
  }, true);
})();
function bindBottomDockEvents(t) {
  if (!t.__lgWheelBound && typeof t.addEventListener === "function") {
    t.__lgWheelBound = true;
    t.addEventListener("wheel", (n) => {
      const e = n.target?.closest?.(".lg-bottom-dock");
      if (!e || (Number(e.scrollWidth) || 0) <= (Number(e.clientWidth) || 0) + 4)
        return;
      if (Math.abs(n.deltaY) > Math.abs(n.deltaX) && n.deltaY !== 0) {
        e.scrollLeft += n.deltaY;
        window.__lgHorizontalScrollMask?.syncElement?.(e);
        n.preventDefault?.();
      }
    }, { passive: false });
  }
  if (!window.__lgBottomDockThemeObsBound && typeof MutationObserver === "function" && document.documentElement) {
    window.__lgBottomDockThemeObsBound = true;
    new MutationObserver(() => {
      const n = typeof currentConsolePage === "string" ? currentConsolePage : "overview";
      const e = syncLiquidBottomDock(n);
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (e)
            e.__lgSeg?.sync?.({ immediate: true });
          document.querySelectorAll(".v2-main-tabs.has-lg-thumb").forEach((s) => s?.__lgSeg?.sync?.({ immediate: true }));
        });
      }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme-variant"] });
  }
}
function revealConsoleSections(t, n, e, s) {
  document.querySelectorAll("[data-page]").forEach((i) => {
    if (i.id === "onboardingQuickBanner") {
      i.hidden = t !== "overview" || i.dataset?.shouldShow !== "1";
      return;
    }
    if (!i.hidden && i.dataset.page === n && n !== t) {
      pageCascadeCleanup.get(i)?.();
      i.querySelectorAll?.(".is-stagger-pop").forEach((a) => pageCascadeCleanup.get(a)?.());
    }
    i.hidden = s ? i.id !== "extCapsulePage" : i.dataset.page !== t;
  });
  delete document.documentElement.dataset.routePending;
  if (typeof window.syncOnboardingSectionVisibility === "function") {
    window.syncOnboardingSectionVisibility();
  }
  if (t === "social-v2" && typeof setV2MainTab === "function") {
    if (e === "section-v2-factcheck" || e === "section-v2-trpg" || e === "section-v2-tabletop" || e === "section-v2-qzone" || e === "section-v2-idiom") {
      if (typeof setV2AddonTab === "function")
        setV2AddonTab(e, { animate: false });
      setV2MainTab("addons", { animate: false });
    } else if (["v2OwnerProactivePage", "v2FriendProactivePage", "v2GroupProactivePage", "v2FeatureHub"].includes(e)) {
      setV2MainTab("features", { animate: false });
      if (e === "v2OwnerProactivePage" && typeof openOwnerProactivePage === "function")
        void openOwnerProactivePage();
      if (e === "v2FriendProactivePage" && typeof openFriendProactivePage === "function")
        void openFriendProactivePage();
      if (e === "v2GroupProactivePage" && typeof openProactiveGroups === "function")
        void openProactiveGroups();
    } else {
      setV2MainTab(typeof currentV2MainTab === "string" ? currentV2MainTab : "wake", { animate: false });
    }
  } else {
    const i = document.getElementById("v2AddonsSubTabs");
    const a = document.getElementById("section-v2-factcheck");
    const o = document.getElementById("section-v2-trpg");
    const c = document.getElementById("section-v2-tabletop");
    const d = document.getElementById("section-v2-qzone");
    const u = document.getElementById("section-v2-idiom");
    if (i)
      i.hidden = true;
    if (a)
      a.hidden = true;
    if (o)
      o.hidden = true;
    if (c)
      c.hidden = true;
    if (d)
      d.hidden = true;
    if (u)
      u.hidden = true;
  }
  if (t === "persona" && typeof setPersonaMainTab === "function") {
    const i = e ? document.getElementById(e)?.dataset?.personaPanel : "";
    setPersonaMainTab(i || (typeof currentPersonaTab === "string" ? currentPersonaTab : "role"), {
      animate: false
    });
  }
  if (e && typeof window.revealSectionInSubTabs === "function") {
    window.revealSectionInSubTabs(t, e);
  } else if (typeof window.syncActivePageSubTabs === "function") {
    window.syncActivePageSubTabs(t);
  }
  if (e && (t === "sessions" || t === "access" || t === "operations" || t === "onboarding")) {
    const i = t === "sessions" ? "sessionsJumpNav" : t === "access" ? "accessJumpNav" : t === "operations" ? "opsJumpNav" : "obJumpNav";
    const a = document.getElementById(i);
    if (a) {
      a.querySelectorAll("[data-jump-target]").forEach((o) => {
        const c = o.dataset.jumpTarget === e;
        o.classList.toggle("is-active", c);
        o.setAttribute("aria-selected", String(c));
      });
    }
  }
}
function markActiveNavigation(t) {
  syncLiquidBottomDock(t);
  const n = { button: null };
  const e = document.getElementById("mainNav");
  (e && typeof e.querySelectorAll === "function" ? e.querySelectorAll("[data-view]") : []).forEach((i) => {
    const a = i.dataset.view === t;
    i.classList.toggle("active", a);
    if (a) {
      i.setAttribute("aria-current", "page");
      n.button = i;
    } else {
      i.removeAttribute("aria-current");
    }
  });
  const s = n.button;
  if (s && typeof window !== "undefined" && Number(window.innerWidth) > 0 && window.innerWidth <= 860) {
    const i = document.getElementById("mainNav");
    if (i && (Number(i.scrollWidth) || 0) > (Number(i.clientWidth) || 0) + 4) {
      const a = Math.max(0, Math.round((Number(s.offsetLeft) || 0) + (Number(s.offsetWidth) || 0) * 0.5 - (Number(i.clientWidth) || 0) * 0.5));
      const o = Boolean(__reducedMotionQuery && __reducedMotionQuery.matches || document.documentElement?.classList?.contains("spring-reduced-motion"));
      if (typeof i.scrollTo === "function" && window.__allViewsBootstrapped && !o) {
        i.scrollTo({ left: a, behavior: "smooth" });
      } else {
        i.scrollLeft = a;
      }
      if (window.__lgHorizontalScrollMask?.syncElement) {
        window.__lgHorizontalScrollMask.syncElement(i);
      }
    }
  }
  if (typeof window.onConsolePageChangedForSidebar === "function") {
    window.onConsolePageChangedForSidebar(t);
  }
}
function scheduleIndicatorFrame(t) {
  if (pageLifecycle.sliderFrame && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(pageLifecycle.sliderFrame);
    pageLifecycle.sliderFrame = 0;
  }
  pageLifecycle.sliderFrame = requestAnimationFrame(() => {
    pageLifecycle.sliderFrame = 0;
    if (currentConsolePage !== t)
      return;
    document.querySelector(`.page-jump-nav[data-page="${t}"]`)?.__lgSeg?.sync?.({ immediate: true });
    document.querySelectorAll(`[data-page="${t}"].has-lg-thumb, [data-page="${t}"] .has-lg-thumb, [data-page="${t}"] .v2-main-tabs, [data-page="${t}"] .sess-filter-tabs, #lgBottomDockHost .lg-bottom-dock:not([hidden])`).forEach((n) => {
      n?.__lgSeg?.sync?.({ immediate: true });
    });
    if (t === "overview" && typeof syncLiquidEffortThumb === "function")
      syncLiquidEffortThumb({ immediate: true });
    if (t === "slang" && typeof syncSlangTabIndicator === "function")
      syncSlangTabIndicator();
    if (t === "sessions" && typeof syncSessTabIndicators === "function")
      syncSessTabIndicators({ immediate: true });
  });
}
function projectNavRelease(t, n, e, s, i) {
  const a = s * Math.max(0, 1 - i / 80) ** 2;
  const o = (t.ty + t.ty2) * 0.5 + Math.max(-t.th, Math.min(t.th, a * 0.025));
  let c = n[0];
  let d = Infinity;
  let u = t.ty;
  for (const _ of n) {
    const r = e(_);
    const h = r.y + _.offsetHeight * 0.5;
    const f = Math.abs(h - o);
    if (f < d) {
      d = f;
      c = _;
      u = r.y;
    }
  }
  const b = Math.abs(u - t.y);
  const g = Math.min(960, b * 14);
  const w = Math.max(-g, Math.min(g, a * 0.55));
  return { best: c, handoffVy: w };
}
function bindNavDrag(t, n, e, s, i) {
  let a = null;
  let o = 0;
  let c = 0;
  let d = 0;
  let u = 0;
  let b = 0;
  let g = null;
  const w = () => {
    if (a == null)
      return;
    g = null;
    a = null;
    window.__lgNavDragging = false;
    n.pressing = false;
    n.dragging = false;
    t.classList?.remove?.("is-nav-pressing", "is-nav-dragging");
    e({ immediate: true });
  };
  t.addEventListener?.("pointerdown", (r) => {
    if (r.button !== 0)
      return;
    if (r.target?.closest?.(".nav-drag-handle") || document.documentElement?.dataset?.sidebarDragging === "1")
      return;
    const h = r.target?.closest?.(".nav-item.active");
    if (!h || window.innerWidth <= 860)
      return;
    a = r.pointerId;
    o = r.clientY;
    c = n.y;
    d = r.clientY;
    u = Date.now();
    b = 0;
    const f = Array.from(t.querySelectorAll(".nav-item")).filter((l) => !l.hidden && l.offsetHeight > 0 && l.style.display !== "none");
    const m = f.map((l) => {
      const p = s(l);
      return { el: l, top: p.y, cy: p.y + l.offsetHeight * 0.5 };
    });
    g = m.length ? {
      minY: m[0].top,
      maxY: m[m.length - 1].top,
      boxes: m
    } : null;
    window.__lgNavDragging = true;
    n.pressing = true;
    n.dragging = false;
    t.classList?.add?.("is-nav-pressing");
    if (!n.raf && typeof requestAnimationFrame === "function") {
      n.lastTs = 0;
      n.raf = requestAnimationFrame(i);
    }
  });
  window.addEventListener?.("pointermove", (r) => {
    if (a == null || r.pointerId != null && r.pointerId !== a)
      return;
    if (document.documentElement?.dataset?.sidebarDragging === "1") {
      w();
      return;
    }
    const h = r.clientY - o;
    if (!n.dragging && Math.abs(h) < 5)
      return;
    n.dragging = true;
    const f = Date.now();
    const m = Math.max(4, f - u) / 1e3;
    const l = (r.clientY - d) / m;
    const p = b * l < 0 ? 0 : 0.35;
    b = b * p + l * (1 - p);
    d = r.clientY;
    u = f;
    if (!g)
      return;
    const { minY: E, maxY: y } = g;
    let v = c + h;
    if (v < E)
      v = E - (1 - Math.exp(-(E - v) / 28)) * 7;
    else if (v > y)
      v = y + (1 - Math.exp(-(v - y) / 28)) * 7;
    n.ty = v;
    n.ty2 = v + n.th;
    if (!n.raf && typeof requestAnimationFrame === "function")
      n.raf = requestAnimationFrame(i);
  });
  const _ = (r) => {
    if (a == null || r?.pointerId != null && r.pointerId !== a)
      return;
    if (document.documentElement?.dataset?.sidebarDragging === "1") {
      w();
      return;
    }
    const h = n.dragging;
    const f = g;
    g = null;
    a = null;
    window.__lgNavDragging = false;
    n.pressing = false;
    n.dragging = false;
    t.classList?.remove?.("is-nav-pressing", "is-nav-dragging");
    if (!h) {
      if (!n.raf && typeof requestAnimationFrame === "function") {
        n.lastTs = 0;
        n.raf = requestAnimationFrame(i);
      }
      return;
    }
    const m = f ? f.boxes.map((y) => y.el) : Array.from(t.querySelectorAll(".nav-item")).filter((y) => !y.hidden && y.offsetHeight > 0 && y.style.display !== "none");
    if (!m.length) {
      e({ fromDrag: true });
      return;
    }
    const { best: l, handoffVy: p } = projectNavRelease(n, m, s, b, Math.max(0, Date.now() - u));
    const E = Math.min(72, Math.abs(p) * 0.16);
    n.vy += p - E;
    n.vy2 += p + E;
    if (l?.dataset?.view) {
      t.__suppressNextClick = true;
      setTimeout(() => {
        t.__suppressNextClick = false;
      }, 60);
      setConsolePage(l.dataset.view, { focus: false });
      e({ fromDrag: true });
    } else {
      e({ fromDrag: true });
    }
  };
  window.addEventListener?.("pointerup", _);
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
