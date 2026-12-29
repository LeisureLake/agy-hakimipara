function bindBottomDockEvents(e) {
  if (!e.__lgWheelBound && typeof e.addEventListener === "function") {
    e.__lgWheelBound = true;
    e.addEventListener("wheel", (t) => {
      const i = t.target?.closest?.(".lg-bottom-dock");
      if (!i || (Number(i.scrollWidth) || 0) <= (Number(i.clientWidth) || 0) + 4)
        return;
      if (Math.abs(t.deltaY) > Math.abs(t.deltaX) && t.deltaY !== 0) {
        i.scrollLeft += t.deltaY;
        window.__lgHorizontalScrollMask?.syncElement?.(i);
        t.preventDefault?.();
      }
    }, { passive: false });
  }
  if (!window.__lgBottomDockThemeObsBound && typeof MutationObserver === "function" && document.documentElement) {
    window.__lgBottomDockThemeObsBound = true;
    new MutationObserver(() => {
      const t = typeof currentConsolePage === "string" ? currentConsolePage : "overview";
      const i = syncLiquidBottomDock(t);
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (i)
            i.__lgSeg?.sync?.({ immediate: true });
          document.querySelectorAll(".v2-main-tabs.has-lg-thumb").forEach((l) => l?.__lgSeg?.sync?.({ immediate: true }));
        });
      }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme-variant"] });
  }
}
function revealConsoleSections(e, t, i, l) {
  document.querySelectorAll("[data-page]").forEach((n) => {
    if (n.id === "onboardingQuickBanner") {
      n.hidden = e !== "overview" || n.dataset?.shouldShow !== "1";
      return;
    }
    if (!n.hidden && n.dataset.page === t && t !== e) {
      pageCascadeCleanup.get(n)?.();
      n.querySelectorAll?.(".is-stagger-pop").forEach((o) => pageCascadeCleanup.get(o)?.());
    }
    n.hidden = l ? n.id !== "extCapsulePage" : n.dataset.page !== e;
  });
  if (typeof window.syncOnboardingSectionVisibility === "function") {
    window.syncOnboardingSectionVisibility();
  }
  if (e === "social-v2" && typeof setV2MainTab === "function") {
    if (i === "section-v2-factcheck" || i === "section-v2-trpg" || i === "section-v2-tabletop" || i === "section-v2-qzone" || i === "section-v2-idiom") {
      if (typeof setV2AddonTab === "function")
        setV2AddonTab(i, { animate: false });
      setV2MainTab("addons", { animate: false });
    } else if (["v2OwnerProactivePage", "v2FriendProactivePage", "v2GroupProactivePage", "v2FeatureHub"].includes(i)) {
      setV2MainTab("features", { animate: false });
      if (i === "v2OwnerProactivePage" && typeof openOwnerProactivePage === "function")
        void openOwnerProactivePage();
      if (i === "v2FriendProactivePage" && typeof openFriendProactivePage === "function")
        void openFriendProactivePage();
      if (i === "v2GroupProactivePage" && typeof openProactiveGroups === "function")
        void openProactiveGroups();
    } else {
      setV2MainTab(typeof currentV2MainTab === "string" ? currentV2MainTab : "wake", { animate: false });
    }
  } else {
    const n = document.getElementById("v2AddonsSubTabs");
    const o = document.getElementById("section-v2-factcheck");
    const r = document.getElementById("section-v2-trpg");
    const m = document.getElementById("section-v2-tabletop");
    const y = document.getElementById("section-v2-qzone");
    const p = document.getElementById("section-v2-idiom");
    if (n)
      n.hidden = true;
    if (o)
      o.hidden = true;
    if (r)
      r.hidden = true;
    if (m)
      m.hidden = true;
    if (y)
      y.hidden = true;
    if (p)
      p.hidden = true;
  }
  if (e === "persona" && typeof setPersonaMainTab === "function") {
    const n = i ? document.getElementById(i)?.dataset?.personaPanel : "";
    setPersonaMainTab(n || (typeof currentPersonaTab === "string" ? currentPersonaTab : "role"), {
      animate: false
    });
  }
  if (i && typeof window.revealSectionInSubTabs === "function") {
    window.revealSectionInSubTabs(e, i);
  } else if (typeof window.syncActivePageSubTabs === "function") {
    window.syncActivePageSubTabs(e);
  }
  if (i && (e === "sessions" || e === "access" || e === "operations" || e === "onboarding")) {
    const n = e === "sessions" ? "sessionsJumpNav" : e === "access" ? "accessJumpNav" : e === "operations" ? "opsJumpNav" : "obJumpNav";
    const o = document.getElementById(n);
    if (o) {
      o.querySelectorAll("[data-jump-target]").forEach((r) => {
        const m = r.dataset.jumpTarget === i;
        r.classList.toggle("is-active", m);
        r.setAttribute("aria-selected", String(m));
      });
    }
  }
}
function markActiveNavigation(e) {
  syncLiquidBottomDock(e);
  const t = { button: null };
  const i = document.getElementById("mainNav");
  (i && typeof i.querySelectorAll === "function" ? i.querySelectorAll("[data-view]") : []).forEach((n) => {
    const o = n.dataset.view === e;
    n.classList.toggle("active", o);
    if (o) {
      n.setAttribute("aria-current", "page");
      t.button = n;
    } else {
      n.removeAttribute("aria-current");
    }
  });
  const l = t.button;
  if (l && typeof window !== "undefined" && Number(window.innerWidth) > 0 && window.innerWidth <= 860) {
    const n = document.getElementById("mainNav");
    if (n && (Number(n.scrollWidth) || 0) > (Number(n.clientWidth) || 0) + 4) {
      const o = Math.max(0, Math.round((Number(l.offsetLeft) || 0) + (Number(l.offsetWidth) || 0) * 0.5 - (Number(n.clientWidth) || 0) * 0.5));
      const r = Boolean(__reducedMotionQuery && __reducedMotionQuery.matches || document.documentElement?.classList?.contains("spring-reduced-motion"));
      if (typeof n.scrollTo === "function" && window.__allViewsBootstrapped && !r) {
        n.scrollTo({ left: o, behavior: "smooth" });
      } else {
        n.scrollLeft = o;
      }
      if (window.__lgHorizontalScrollMask?.syncElement) {
        window.__lgHorizontalScrollMask.syncElement(n);
      }
    }
  }
  if (typeof window.onConsolePageChangedForSidebar === "function") {
    window.onConsolePageChangedForSidebar(e);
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
    document.querySelectorAll(`[data-page="${e}"].has-lg-thumb, [data-page="${e}"] .has-lg-thumb, [data-page="${e}"] .v2-main-tabs, [data-page="${e}"] .sess-filter-tabs, #lgBottomDockHost .lg-bottom-dock:not([hidden])`).forEach((t) => {
      t?.__lgSeg?.sync?.({ immediate: true });
    });
    if (e === "overview" && typeof syncLiquidEffortThumb === "function")
      syncLiquidEffortThumb({ immediate: true });
    if (e === "slang" && typeof syncSlangTabIndicator === "function")
      syncSlangTabIndicator();
    if (e === "sessions" && typeof syncSessTabIndicators === "function")
      syncSessTabIndicators({ immediate: true });
  });
}
function bindNavDrag(e, t, i, l, n) {
  let o = null;
  let r = 0;
  let m = 0;
  let y = 0;
  let p = 0;
  let w = 0;
  let v = null;
  const P = () => {
    v = null;
    o = null;
    window.__lgNavDragging = false;
    t.pressing = false;
    t.dragging = false;
    e.classList?.remove?.("is-nav-pressing", "is-nav-dragging");
    i({ immediate: true });
  };
  e.addEventListener?.("pointerdown", (a) => {
    if (a.button !== 0)
      return;
    if (a.target?.closest?.(".nav-drag-handle") || document.documentElement?.dataset?.sidebarDragging === "1")
      return;
    const b = a.target?.closest?.(".nav-item.active");
    if (!b || window.innerWidth <= 860)
      return;
    o = a.pointerId;
    r = a.clientY;
    m = t.y;
    y = a.clientY;
    p = Date.now();
    w = 0;
    const g = Array.from(e.querySelectorAll(".nav-item")).filter((c) => !c.hidden && c.offsetHeight > 0 && c.style.display !== "none");
    const s = g.map((c) => {
      const u = l(c);
      return { el: c, top: u.y, cy: u.y + c.offsetHeight * 0.5 };
    });
    v = s.length ? {
      minY: s[0].top,
      maxY: s[s.length - 1].top,
      boxes: s
    } : null;
    window.__lgNavDragging = true;
    t.pressing = true;
    t.dragging = false;
    e.classList?.add?.("is-nav-pressing");
    if (!t.raf && typeof requestAnimationFrame === "function") {
      t.lastTs = 0;
      t.raf = requestAnimationFrame(n);
    }
  });
  window.addEventListener?.("pointermove", (a) => {
    if (o == null || a.pointerId != null && a.pointerId !== o)
      return;
    if (document.documentElement?.dataset?.sidebarDragging === "1") {
      P();
      return;
    }
    const b = a.clientY - r;
    if (!t.dragging && Math.abs(b) < 5)
      return;
    t.dragging = true;
    const g = Date.now();
    const s = Math.max(4, g - p) / 1e3;
    const c = (a.clientY - y) / s;
    w = w * 0.35 + c * 0.65;
    y = a.clientY;
    p = g;
    if (!v)
      return;
    const { minY: u, maxY: h } = v;
    let d = m + b;
    if (d < u)
      d = u - (1 - Math.exp(-(u - d) / 28)) * 7;
    else if (d > h)
      d = h + (1 - Math.exp(-(d - h) / 28)) * 7;
    t.ty = d;
    t.ty2 = d + t.th;
    if (!t.raf && typeof requestAnimationFrame === "function")
      t.raf = requestAnimationFrame(n);
  });
  const S = (a) => {
    if (o == null || a?.pointerId != null && a.pointerId !== o)
      return;
    if (document.documentElement?.dataset?.sidebarDragging === "1") {
      P();
      return;
    }
    const b = t.dragging;
    const g = v;
    v = null;
    o = null;
    window.__lgNavDragging = false;
    t.pressing = false;
    t.dragging = false;
    e.classList?.remove?.("is-nav-pressing", "is-nav-dragging");
    if (!b) {
      if (!t.raf && typeof requestAnimationFrame === "function") {
        t.lastTs = 0;
        t.raf = requestAnimationFrame(n);
      }
      return;
    }
    const s = g ? g.boxes.map((f) => f.el) : Array.from(e.querySelectorAll(".nav-item")).filter((f) => !f.hidden && f.offsetHeight > 0 && f.style.display !== "none");
    if (!s.length) {
      i({ fromDrag: true });
      return;
    }
    const c = t.y + t.h * 0.5 + Math.max(-180, Math.min(180, w * 0.085));
    let u = s[0];
    let h = Infinity;
    for (const f of s) {
      const E = l(f);
      const T = E.y + f.offsetHeight * 0.5;
      const _ = Math.abs(T - c);
      if (_ < h) {
        h = _;
        u = f;
      }
    }
    const d = Math.max(-960, Math.min(960, w * 0.55));
    t.vy += d;
    t.vy2 += d;
    if (u?.dataset?.view) {
      e.__suppressNextClick = true;
      setTimeout(() => {
        e.__suppressNextClick = false;
      }, 60);
      setConsolePage(u.dataset.view, { focus: false });
      i({ fromDrag: true });
    } else {
      i({ fromDrag: true });
    }
  };
  window.addEventListener?.("pointerup", S);
  window.addEventListener?.("pointercancel", S);
}
