(function e() {
  if (!window.addEventListener || window.__catTouchClicks)
    return;
  const n = window.__catTouchClicks = /* @__PURE__ */ new WeakSet();
  let t;
  const r = { capture: true, passive: true };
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
  }, r);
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
  window.addEventListener("pointermove", a, r);
  window.addEventListener("pointerup", a, r);
  window.addEventListener("pointercancel", a, r);
  window.addEventListener("scroll", o, r);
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
          document.querySelectorAll(".v2-main-tabs.has-lg-thumb").forEach((r) => r?.__lgSeg?.sync?.({ immediate: true }));
        });
      }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme-variant"] });
  }
}
function revealConsoleSections(e, n, t, r) {
  document.querySelectorAll("[data-page]").forEach((o) => {
    if (o.id === "onboardingQuickBanner") {
      o.hidden = e !== "overview" || o.dataset?.shouldShow !== "1";
      return;
    }
    if (!o.hidden && o.dataset.page === n && n !== e) {
      pageCascadeCleanup.get(o)?.();
      o.querySelectorAll?.(".is-stagger-pop").forEach((i) => pageCascadeCleanup.get(i)?.());
    }
    const a = r ? o.id !== "extCapsulePage" : o.dataset.page !== e;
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
    const r = t.dataset.view === e;
    t.classList.toggle("active", r);
    if (r) {
      t.setAttribute("aria-current", "page");
    } else {
      t.removeAttribute("aria-current");
    }
  });
  if (typeof window.onConsolePageChangedForSidebar === "function") {
    window.onConsolePageChangedForSidebar(e);
  }
}
function revealActiveNavItem(e, n, t, r) {
  const o = window.innerWidth <= 860;
  if (o && e.scrollWidth > e.clientWidth + 4) {
    const a = Math.max(0, Math.round(t.x + (n.offsetWidth - e.clientWidth) / 2));
    if (!r && typeof e.scrollTo === "function" && window.__allViewsBootstrapped && !navMotionReduced()) {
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
function advanceNavLift(e, n, t) {
  const r = n ? 35 : 13.5;
  const o = e.liftP - n;
  const a = (e.vLift + r * o) * t;
  const i = Math.exp(-r * t);
  e.liftP = n + (o + a) * i;
  e.vLift = (e.vLift - r * a) * i;
}
function projectNavRelease(e, n, t, r, o) {
  const a = r * Math.max(0, 1 - o / 80) ** 2;
  const i = (e.ty + e.ty2) * 0.5 + Math.max(-e.th, Math.min(e.th, a * 0.025));
  let c = n[0];
  let d = Infinity;
  let f = e.ty;
  for (const M of n) {
    const s = t(M);
    const w = s.y + M.offsetHeight * 0.5;
    const g = Math.abs(w - i);
    if (g < d) {
      d = g;
      c = M;
      f = s.y;
    }
  }
  const m = Math.abs(f - e.y);
  const h = Math.min(960, m * 14);
  const y = Math.max(-h, Math.min(h, a * 0.55));
  return { best: c, handoffVy: y };
}
function bindNavDrag(e, n, t, r, o) {
  let a = null;
  let i = 0;
  let c = 0;
  let d = 0;
  let f = 0;
  let m = 0;
  let h = null;
  const y = () => {
    if (a == null)
      return;
    h = null;
    a = null;
    window.__lgNavDragging = false;
    n.pressing = false;
    n.dragging = false;
    e.classList?.remove?.("is-nav-pressing", "is-nav-dragging");
    t({ immediate: true });
  };
  e.addEventListener?.("pointerdown", (s) => {
    if (s.button !== 0)
      return;
    if (s.target?.closest?.(".nav-drag-handle") || document.documentElement?.dataset?.sidebarDragging === "1")
      return;
    const w = s.target?.closest?.(".nav-item.active");
    if (!w || window.innerWidth <= 860)
      return;
    a = s.pointerId;
    i = s.clientY;
    c = n.y;
    d = s.clientY;
    f = s.timeStamp;
    m = 0;
    const g = Array.from(e.querySelectorAll(".nav-item")).filter((l) => !l.hidden && l.offsetHeight > 0 && l.style.display !== "none");
    const u = g.map((l) => {
      const p = r(l);
      return { el: l, top: p.y, cy: p.y + l.offsetHeight * 0.5 };
    });
    h = u.length ? {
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
  window.addEventListener?.("pointermove", (s) => {
    if (a == null || s.pointerId != null && s.pointerId !== a)
      return;
    if (document.documentElement?.dataset?.sidebarDragging === "1") {
      y();
      return;
    }
    const w = s.clientY - i;
    if (!n.dragging && Math.abs(w) < 5)
      return;
    n.dragging = true;
    const g = s.timeStamp;
    const u = Math.max(4, g - f) / 1e3;
    const l = Math.max(-2400, Math.min(2400, (s.clientY - d) / u));
    const p = Math.exp(-u / 0.014);
    const T = Math.abs(m);
    const b = l * (1 - p);
    m = b + (l * m < 0 ? Math.sign(m) * Math.min(T * p, Math.abs(b) * 0.5) : m * p);
    updateNavStrain(n, T, Math.abs(m), u);
    d = s.clientY;
    f = g;
    if (!h)
      return;
    const { minY: E, maxY: P } = h;
    let v = c + w;
    if (v < E)
      v = E - (1 - Math.exp(-(E - v) / 28)) * 7;
    else if (v > P)
      v = P + (1 - Math.exp(-(v - P) / 28)) * 7;
    n.ty = v;
    n.ty2 = v + n.th;
    if (!n.raf && typeof requestAnimationFrame === "function")
      n.raf = requestAnimationFrame(o);
  });
  const M = (s) => {
    if (a == null || s?.pointerId != null && s.pointerId !== a)
      return;
    if (document.documentElement?.dataset?.sidebarDragging === "1") {
      y();
      return;
    }
    const w = n.dragging;
    const g = h;
    h = null;
    a = null;
    window.__lgNavDragging = false;
    n.pressing = false;
    n.dragging = false;
    e.classList?.remove?.("is-nav-pressing", "is-nav-dragging");
    if (!w) {
      if (!n.raf && typeof requestAnimationFrame === "function") {
        n.lastTs = 0;
        n.raf = requestAnimationFrame(o);
      }
      return;
    }
    const u = g ? g.boxes.map((b) => b.el) : Array.from(e.querySelectorAll(".nav-item")).filter((b) => !b.hidden && b.offsetHeight > 0 && b.style.display !== "none");
    if (!u.length) {
      t({ fromDrag: true });
      return;
    }
    const { best: l, handoffVy: p } = projectNavRelease(n, u, r, m, Math.max(0, s.timeStamp - f));
    const T = (n.vy2 - n.vy) / 2 + Math.min(72, Math.abs(p) * 0.16);
    n.vy = p - T;
    n.vy2 = p + T;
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
  window.addEventListener?.("pointerup", M);
  window.addEventListener?.("pointercancel", (s) => {
    if (s.pointerId === a)
      y();
  });
  window.addEventListener?.("blur", y);
  window.addEventListener?.("pagehide", y);
  document.addEventListener?.("visibilitychange", () => {
    if (document.hidden)
      y();
  });
}
