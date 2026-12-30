(function n() {
  if (!window.addEventListener || window.__catTouchClicks)
    return;
  const t = window.__catTouchClicks = /* @__PURE__ */ new WeakSet();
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
    t.add(o);
    if (!d || !e || !e.moved && !e.canceled)
      return;
    o.preventDefault();
    o.stopImmediatePropagation();
  }, true);
})();
function bindBottomDockEvents(n) {
  if (!n.__lgWheelBound && typeof n.addEventListener === "function") {
    n.__lgWheelBound = true;
    n.addEventListener("wheel", (t) => {
      const e = t.target?.closest?.(".lg-bottom-dock");
      if (!e || (Number(e.scrollWidth) || 0) <= (Number(e.clientWidth) || 0) + 4)
        return;
      if (Math.abs(t.deltaY) > Math.abs(t.deltaX) && t.deltaY !== 0) {
        e.scrollLeft += t.deltaY;
        window.__lgHorizontalScrollMask?.syncElement?.(e);
        t.preventDefault?.();
      }
    }, { passive: false });
  }
  if (!window.__lgBottomDockThemeObsBound && typeof MutationObserver === "function" && document.documentElement) {
    window.__lgBottomDockThemeObsBound = true;
    new MutationObserver(() => {
      const t = typeof currentConsolePage === "string" ? currentConsolePage : "overview";
      const e = syncLiquidBottomDock(t);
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
function revealConsoleSections(n, t, e, s) {
  document.querySelectorAll("[data-page]").forEach((i) => {
    if (i.id === "onboardingQuickBanner") {
      i.hidden = n !== "overview" || i.dataset?.shouldShow !== "1";
      return;
    }
    if (!i.hidden && i.dataset.page === t && t !== n) {
      pageCascadeCleanup.get(i)?.();
      i.querySelectorAll?.(".is-stagger-pop").forEach((a) => pageCascadeCleanup.get(a)?.());
    }
    i.hidden = s ? i.id !== "extCapsulePage" : i.dataset.page !== n;
  });
  if (typeof window.syncOnboardingSectionVisibility === "function") {
    window.syncOnboardingSectionVisibility();
  }
  if (n === "social-v2" && typeof setV2MainTab === "function") {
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
    const y = document.getElementById("section-v2-idiom");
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
    if (y)
      y.hidden = true;
  }
  if (n === "persona" && typeof setPersonaMainTab === "function") {
    const i = e ? document.getElementById(e)?.dataset?.personaPanel : "";
    setPersonaMainTab(i || (typeof currentPersonaTab === "string" ? currentPersonaTab : "role"), {
      animate: false
    });
  }
  if (e && typeof window.revealSectionInSubTabs === "function") {
    window.revealSectionInSubTabs(n, e);
  } else if (typeof window.syncActivePageSubTabs === "function") {
    window.syncActivePageSubTabs(n);
  }
  if (e && (n === "sessions" || n === "access" || n === "operations" || n === "onboarding")) {
    const i = n === "sessions" ? "sessionsJumpNav" : n === "access" ? "accessJumpNav" : n === "operations" ? "opsJumpNav" : "obJumpNav";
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
function markActiveNavigation(n) {
  syncLiquidBottomDock(n);
  const t = { button: null };
  const e = document.getElementById("mainNav");
  (e && typeof e.querySelectorAll === "function" ? e.querySelectorAll("[data-view]") : []).forEach((i) => {
    const a = i.dataset.view === n;
    i.classList.toggle("active", a);
    if (a) {
      i.setAttribute("aria-current", "page");
      t.button = i;
    } else {
      i.removeAttribute("aria-current");
    }
  });
  const s = t.button;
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
    window.onConsolePageChangedForSidebar(n);
  }
}
function scheduleIndicatorFrame(n) {
  if (pageLifecycle.sliderFrame && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(pageLifecycle.sliderFrame);
    pageLifecycle.sliderFrame = 0;
  }
  pageLifecycle.sliderFrame = requestAnimationFrame(() => {
    pageLifecycle.sliderFrame = 0;
    if (currentConsolePage !== n)
      return;
    document.querySelector(`.page-jump-nav[data-page="${n}"]`)?.__lgSeg?.sync?.({ immediate: true });
    document.querySelectorAll(`[data-page="${n}"].has-lg-thumb, [data-page="${n}"] .has-lg-thumb, [data-page="${n}"] .v2-main-tabs, [data-page="${n}"] .sess-filter-tabs, #lgBottomDockHost .lg-bottom-dock:not([hidden])`).forEach((t) => {
      t?.__lgSeg?.sync?.({ immediate: true });
    });
    if (n === "overview" && typeof syncLiquidEffortThumb === "function")
      syncLiquidEffortThumb({ immediate: true });
    if (n === "slang" && typeof syncSlangTabIndicator === "function")
      syncSlangTabIndicator();
    if (n === "sessions" && typeof syncSessTabIndicators === "function")
      syncSessTabIndicators({ immediate: true });
  });
}
function bindNavDrag(n, t, e, s, i) {
  let a = null;
  let o = 0;
  let c = 0;
  let d = 0;
  let y = 0;
  let E = 0;
  let w = null;
  const v = () => {
    if (a == null)
      return;
    w = null;
    a = null;
    window.__lgNavDragging = false;
    t.pressing = false;
    t.dragging = false;
    n.classList?.remove?.("is-nav-pressing", "is-nav-dragging");
    e({ immediate: true });
  };
  n.addEventListener?.("pointerdown", (r) => {
    if (r.button !== 0)
      return;
    if (r.target?.closest?.(".nav-drag-handle") || document.documentElement?.dataset?.sidebarDragging === "1")
      return;
    const h = r.target?.closest?.(".nav-item.active");
    if (!h || window.innerWidth <= 860)
      return;
    a = r.pointerId;
    o = r.clientY;
    c = t.y;
    d = r.clientY;
    y = Date.now();
    E = 0;
    const p = Array.from(n.querySelectorAll(".nav-item")).filter((u) => !u.hidden && u.offsetHeight > 0 && u.style.display !== "none");
    const l = p.map((u) => {
      const m = s(u);
      return { el: u, top: m.y, cy: m.y + u.offsetHeight * 0.5 };
    });
    w = l.length ? {
      minY: l[0].top,
      maxY: l[l.length - 1].top,
      boxes: l
    } : null;
    window.__lgNavDragging = true;
    t.pressing = true;
    t.dragging = false;
    n.classList?.add?.("is-nav-pressing");
    if (!t.raf && typeof requestAnimationFrame === "function") {
      t.lastTs = 0;
      t.raf = requestAnimationFrame(i);
    }
  });
  window.addEventListener?.("pointermove", (r) => {
    if (a == null || r.pointerId != null && r.pointerId !== a)
      return;
    if (document.documentElement?.dataset?.sidebarDragging === "1") {
      v();
      return;
    }
    const h = r.clientY - o;
    if (!t.dragging && Math.abs(h) < 5)
      return;
    t.dragging = true;
    const p = Date.now();
    const l = Math.max(4, p - y) / 1e3;
    const u = (r.clientY - d) / l;
    E = E * 0.35 + u * 0.65;
    d = r.clientY;
    y = p;
    if (!w)
      return;
    const { minY: m, maxY: b } = w;
    let f = c + h;
    if (f < m)
      f = m - (1 - Math.exp(-(m - f) / 28)) * 7;
    else if (f > b)
      f = b + (1 - Math.exp(-(f - b) / 28)) * 7;
    t.ty = f;
    t.ty2 = f + t.th;
    if (!t.raf && typeof requestAnimationFrame === "function")
      t.raf = requestAnimationFrame(i);
  });
  const P = (r) => {
    if (a == null || r?.pointerId != null && r.pointerId !== a)
      return;
    if (document.documentElement?.dataset?.sidebarDragging === "1") {
      v();
      return;
    }
    const h = t.dragging;
    const p = w;
    w = null;
    a = null;
    window.__lgNavDragging = false;
    t.pressing = false;
    t.dragging = false;
    n.classList?.remove?.("is-nav-pressing", "is-nav-dragging");
    if (!h) {
      if (!t.raf && typeof requestAnimationFrame === "function") {
        t.lastTs = 0;
        t.raf = requestAnimationFrame(i);
      }
      return;
    }
    const l = p ? p.boxes.map((g) => g.el) : Array.from(n.querySelectorAll(".nav-item")).filter((g) => !g.hidden && g.offsetHeight > 0 && g.style.display !== "none");
    if (!l.length) {
      e({ fromDrag: true });
      return;
    }
    const u = t.y + t.h * 0.5 + Math.max(-180, Math.min(180, E * 0.085));
    let m = l[0];
    let b = Infinity;
    for (const g of l) {
      const S = s(g);
      const T = S.y + g.offsetHeight * 0.5;
      const _ = Math.abs(T - u);
      if (_ < b) {
        b = _;
        m = g;
      }
    }
    const f = Math.max(-960, Math.min(960, E * 0.55));
    t.vy += f;
    t.vy2 += f;
    if (m?.dataset?.view) {
      n.__suppressNextClick = true;
      setTimeout(() => {
        n.__suppressNextClick = false;
      }, 60);
      setConsolePage(m.dataset.view, { focus: false });
      e({ fromDrag: true });
    } else {
      e({ fromDrag: true });
    }
  };
  window.addEventListener?.("pointerup", P);
  window.addEventListener?.("pointercancel", (r) => {
    if (r.pointerId === a)
      v();
  });
  window.addEventListener?.("blur", v);
  window.addEventListener?.("pagehide", v);
  document.addEventListener?.("visibilitychange", () => {
    if (document.hidden)
      v();
  });
}
