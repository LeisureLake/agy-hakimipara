function collectPageCards(m) {
  const a = [];
  const l = document.querySelector(`.page-jump-nav[data-page="${m}"]:not([hidden])`);
  if (l && !l.classList?.contains("lg-bottom-dock"))
    a.push(l);
  if (m === "persona") {
    const t = document.getElementById("personaSubNavWrap");
    if (t && !t.hidden && !t.classList?.contains("is-dock-emptied"))
      a.push(t);
  }
  if (m === "overview") {
    const t = document.getElementById("onboardingQuickBanner");
    if (t && !t.hidden)
      a.push(t);
    document.querySelectorAll("#overviewSummary:not([hidden]) > .metric").forEach((n) => a.push(n));
  }
  document.querySelectorAll(`section.card[data-page="${m}"]:not([hidden])`).forEach((t) => {
    if (!t.classList?.contains("persona-tab-hidden")) {
      a.push(t);
    }
  });
  return a;
}
let lastPageReveal = -Infinity;
function triggerPageCardCascade(m, { dirY: a = 1, span: l = 1 } = {}) {
  if (navMotionReduced())
    return;
  const t = performance.now();
  const n = t - lastPageReveal < 280;
  lastPageReveal = t;
  const r = isStreamlinedMotionTheme();
  const s = a < 0 ? -1 : 1;
  const o = Math.round(s * (n ? 6 : Math.min(20, 14 + Math.max(0, l - 1))));
  const d = n ? null : document.querySelector(".page-heading");
  const p = document.getElementById("lgBottomDockHost");
  const e = Boolean(!n && p && !p.hidden && !r);
  const c = collectPageCards(m);
  if (d) {
    d.style.setProperty("--lg-page-shift-y", `${Math.round(s * 9)}px`);
    d.style.animation = "none";
  }
  if (e) {
    if (__dockPopTimer)
      clearTimeout(__dockPopTimer);
    p.classList.remove("is-dock-page-pop");
  }
  const f = c.filter((i) => i.offsetParent !== null).map((i) => {
    const u = i.getBoundingClientRect();
    return { el: i, offscreen: u.bottom < -32 || u.top >= (window.innerHeight || Infinity) + 48, row: Math.round(u.top / 24), left: u.left };
  }).sort((i, u) => i.row !== u.row ? i.row - u.row : i.left - u.left);
  if (!c.length && (d || e))
    void (d || p).offsetWidth;
  if (d) {
    d.style.animation = "";
  }
  staggerRevealCards(f.filter((i, u) => !i.offscreen || u < 2).map((i) => i.el), n ? { shiftY: o, stepMs: 0, sortVisual: false } : pageCascadeTiming(r, o));
  if (e) {
    p.classList.add("is-dock-page-pop");
    __dockPopTimer = setTimeout(() => {
      __dockPopTimer = 0;
      p.classList.remove("is-dock-page-pop");
    }, 560);
  }
}
window.triggerPageCardCascade = triggerPageCardCascade;
function resolveDetailsBodyContainer(m) {
  let a = m.querySelector?.(":scope > .settings-content, :scope > .live-block-thinking-body, :scope > .live-tool-detail, :scope > .lg-details-body");
  if (a)
    return a;
  const l = Array.from(m.children || []).filter((t) => t.tagName !== "SUMMARY");
  if (l.length === 1 && l[0].tagName === "DIV")
    return l[0];
  if (l.length > 0 && typeof document.createElement === "function") {
    const t = document.createElement("div");
    t.className = "lg-details-body";
    l.forEach((n) => t.appendChild(n));
    m.appendChild(t);
    return t;
  }
  return null;
}
document.addEventListener("click", (m) => {
  if (__reducedMotionQuery && __reducedMotionQuery.matches || document.documentElement?.classList?.contains("spring-reduced-motion"))
    return;
  const a = m.target;
  const l = a && a.closest ? a.closest("details > summary") : null;
  if (!l)
    return;
  const t = l.parentElement;
  if (!t || t.tagName !== "DETAILS")
    return;
  const n = resolveDetailsBodyContainer(t);
  if (!n)
    return;
  m.preventDefault();
  const r = __detailsState.get(t);
  const s = r?.timer;
  const o = Boolean(s);
  if (s)
    clearTimeout(s);
  const d = t.open && !t.classList.contains("is-closing");
  const p = () => {
    n.style.transition = "";
    n.style.height = "";
    n.style.opacity = "";
    n.style.transform = "";
    n.style.overflow = "";
    t.classList.remove("is-drawer-opening");
  };
  let e = "";
  let c = "";
  if (o && typeof window.getComputedStyle === "function") {
    const i = window.getComputedStyle(n);
    e = i && i.opacity ? String(i.opacity) : "";
    c = i && i.transform && i.transform !== "none" ? String(i.transform) : "";
  }
  const f = isStreamlinedMotionTheme();
  if (d) {
    const i = n.offsetHeight;
    t.classList.remove("is-drawer-opening");
    t.classList.add("is-closing");
    n.style.overflow = "hidden";
    n.style.transition = "none";
    n.style.height = `${i}px`;
    n.style.opacity = e || "1";
    n.style.transform = c || "translate3d(0, 0, 0)";
    void n.offsetHeight;
    const u = f ? 115 : 170;
    n.style.transition = f ? `height ${u}ms cubic-bezier(0.2, 0, 0, 1), opacity ${u}ms ease` : "height 0.17s cubic-bezier(0.32, 0.72, 0, 1), opacity 0.15s ease, transform 0.17s cubic-bezier(0.32, 0.72, 0, 1)";
    n.style.height = "0px";
    n.style.opacity = "0";
    if (!f)
      n.style.transform = "translate3d(0, -5px, 0)";
    const g = setTimeout(() => {
      t.open = false;
      t.classList.remove("is-closing");
      p();
      __detailsState.delete(t);
    }, u + 14);
    __detailsState.set(t, { timer: g });
  } else {
    const i = t.open ? n.offsetHeight : 0;
    t.classList.remove("is-closing");
    t.classList.add("is-drawer-opening");
    t.open = true;
    n.style.transition = "none";
    n.style.height = "auto";
    const u = n.scrollHeight;
    n.style.overflow = "hidden";
    n.style.height = `${i}px`;
    n.style.opacity = e || (i > 0 ? "0.78" : "0");
    if (!f) {
      n.style.transform = c || (i > 0 ? "translate3d(0, -2px, 0)" : "translate3d(0, -6px, 0)");
    }
    void n.offsetHeight;
    const g = f ? 130 : 230;
    n.style.transition = f ? `height ${g}ms cubic-bezier(0.2, 0, 0, 1), opacity ${g}ms ease` : "height 0.23s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.19s ease, transform 0.23s cubic-bezier(0.22, 1, 0.36, 1)";
    n.style.height = `${u}px`;
    n.style.opacity = "1";
    n.style.transform = "translate3d(0, 0, 0)";
    const b = setTimeout(() => {
      p();
      __detailsState.delete(t);
    }, g + 16);
    __detailsState.set(t, { timer: b });
    if (!f && !o) {
      const h = t.querySelectorAll(".v2-tool-item");
      if (h.length > 0) {
        staggerRevealCards(Array.from(h).slice(0, 32), {
          baseDelay: 8,
          stepMs: 14,
          maxDelay: 84,
          sortVisual: true
        });
      } else if (t.classList.contains("settings-group")) {
        const w = t.querySelectorAll(":scope > .settings-content > .row, :scope > .settings-content > pre, :scope > .settings-content > .tool-log-table");
        staggerRevealCards(Array.from(w).slice(0, 14), {
          baseDelay: 8,
          stepMs: 16,
          maxDelay: 84,
          sortVisual: false
        });
      }
    }
  }
});
(function m() {
  if (typeof MutationObserver !== "function")
    return;
  let a = 0;
  let l = 0;
  let t = 0;
  document.addEventListener?.("pointerdown", (o) => {
    if (typeof o?.clientX === "number" && typeof o?.clientY === "number") {
      a = o.clientX;
      l = o.clientY;
      t = Date.now();
    }
  }, { passive: true, capture: true });
  const n = /* @__PURE__ */ new WeakMap();
  const r = /* @__PURE__ */ new WeakMap();
  const s = /* @__PURE__ */ new WeakMap();
  document.querySelectorAll(".modal-overlay").forEach((o) => {
    if (!o || o.classList?.contains("lg-modal-bound"))
      return;
    o.classList?.add("lg-modal-bound");
    let d = o.classList.contains("open");
    new MutationObserver(() => {
      const p = o.classList.contains("open");
      if (p === d)
        return;
      d = p;
      const e = o.querySelector?.(":scope > .modal") || null;
      const c = n.get(o);
      const f = Boolean(c);
      const i = r.get(o) || 0;
      const u = !p && Date.now() - i < 250;
      let g = "";
      let b = "";
      if (e && (f || u) && typeof window.getComputedStyle === "function") {
        const y = window.getComputedStyle(e);
        g = y && y.opacity ? String(y.opacity) : "";
        b = y && y.transform && y.transform !== "none" ? String(y.transform) : "";
      }
      const h = e ? s.get(e) : null;
      if (h) {
        try {
          h.cancel();
        } catch (y) {
          globalThis.noteFallback?.("navigation-motion:cleanup:mountAppleModalChoreography.cancel");
        }
        s.delete(e);
        if (e && e.style)
          e.style.animation = "";
      }
      if (c) {
        clearTimeout(c);
        n.delete(o);
      }
      const w = Boolean(__reducedMotionQuery && __reducedMotionQuery.matches || document.documentElement?.classList?.contains("spring-reduced-motion"));
      yieldForModalTransition(p, w);
      if (p) {
        r.set(o, Date.now());
        document.getElementById("lgVolumetric")?.classList?.remove("is-playing");
        o.classList.remove("is-closing");
        if (!w && Date.now() - t < 900 && window.innerWidth > 0 && window.innerHeight > 0) {
          const y = Math.max(-44, Math.min(44, (a - window.innerWidth * 0.5) * 0.12));
          const S = Math.max(-32, Math.min(32, (l - window.innerHeight * 0.5) * 0.12));
          o.style?.setProperty("--modal-ox", `${Math.round(y)}px`);
          o.style?.setProperty("--modal-oy", `${Math.round(S)}px`);
        } else {
          o.style?.setProperty("--modal-ox", "0px");
          o.style?.setProperty("--modal-oy", "12px");
        }
        if (!w && f && e && b && typeof e.animate === "function") {
          e.style.animation = "none";
          const y = e.animate([
            { opacity: g || "0.5", transform: b },
            { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" }
          ], { duration: 210, easing: "cubic-bezier(0.22, 1.02, 0.36, 1)" });
          s.set(e, y);
          y.onfinish = () => {
            if (s.get(e) === y) {
              s.delete(e);
              e.style.animation = "";
            }
          };
        }
      } else if (!w) {
        o.classList.add("is-closing");
        if (u && e && b && typeof e.animate === "function") {
          e.style.animation = "none";
          const S = e.animate([
            { opacity: g || "0.85", transform: b },
            { opacity: 0, transform: "translate3d(0, 6px, 0) scale(0.96)" }
          ], { duration: 155, easing: "cubic-bezier(0.32, 0, 0.67, 0)" });
          s.set(e, S);
        }
        const y = setTimeout(() => {
          o.classList.remove("is-closing");
          n.delete(o);
          if (e) {
            const S = s.get(e);
            if (S) {
              try {
                S.cancel();
              } catch (M) {
                globalThis.noteFallback?.("navigation-motion:cleanup:mountAppleModalChoreography.cancel");
              }
              s.delete(e);
            }
            if (e.style)
              e.style.animation = "";
          }
        }, 172);
        n.set(o, y);
      }
    }).observe(o, { attributes: true, attributeFilter: ["class"] });
  });
})();
function createModalFocusStack() {
  const m = 'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
  const a = [];
  const l = /* @__PURE__ */ new WeakMap();
  let t = null;
  document.addEventListener?.("pointerdown", (e) => {
    const c = e?.target?.closest?.('button, a[href], summary, [role="button"], [tabindex]');
    if (c)
      t = c;
  }, { passive: true, capture: true });
  function n() {
    return [
      document.querySelector?.(".sidebar"),
      document.querySelector?.(".workspace"),
      document.getElementById?.("lgBottomDockHost")
    ].filter((e) => Boolean(e));
  }
  function r() {
    const e = a.length > 0;
    for (const c of n()) {
      if (e) {
        c.inert = true;
        c.setAttribute?.("aria-hidden", "true");
      } else {
        c.inert = false;
        c.removeAttribute?.("aria-hidden");
      }
    }
  }
  function s(e) {
    if (!e || e.hidden || e.disabled)
      return false;
    if (typeof e.closest === "function" && e.closest("[hidden]"))
      return false;
    if (typeof e.getClientRects === "function" && e.getClientRects().length === 0)
      return false;
    return true;
  }
  function o(e) {
    if (!e || typeof e.querySelectorAll !== "function")
      return [];
    return Array.from(e.querySelectorAll(m)).filter(s);
  }
  function d(e, c) {
    if (!e)
      return;
    const f = a.findIndex((g) => g.host === e);
    if (f !== -1)
      a.splice(f, 1);
    const i = document.activeElement;
    const u = i && i !== document.body && i !== document.documentElement && !e.contains?.(i) ? i : t;
    if (u)
      l.set(e, u);
    a.push({ host: e, container: c || e });
    r();
    setTimeout(() => {
      if (!a.some((w) => w.host === e))
        return;
      const g = c || e;
      if (document.activeElement && g.contains?.(document.activeElement))
        return;
      const b = o(g);
      const h = g.querySelector?.("[autofocus]") || b[0] || g;
      if (h && typeof h.focus === "function") {
        try {
          h.focus({ preventScroll: true });
        } catch {
          h.focus();
        }
      }
    }, 18);
  }
  function p(e) {
    if (!e)
      return;
    const c = a.findIndex((i) => i.host === e);
    if (c === -1)
      return;
    a.splice(c, 1);
    r();
    const f = l.get(e);
    l.delete(e);
    if (a.length === 0 && f && f.isConnected && typeof f.focus === "function") {
      setTimeout(() => {
        if (a.length > 0)
          return;
        try {
          f.focus({ preventScroll: true });
        } catch {
          f.focus();
        }
      }, 16);
    }
  }
  return { activeDialogStack: a, pushActiveDialog: d, popActiveDialog: p, getFocusableWithin: o };
}
(function m() {
  if (typeof MutationObserver !== "function")
    return;
  const { activeDialogStack: a, pushActiveDialog: l, popActiveDialog: t, getFocusableWithin: n } = createModalFocusStack();
  document.querySelectorAll(".modal-overlay").forEach((r) => {
    const s = r.querySelector?.(":scope > .modal") || r;
    let o = r.classList.contains("open");
    if (o)
      l(r, s);
    new MutationObserver(() => {
      const d = r.classList.contains("open") && !r.classList.contains("is-closing");
      if (d === o)
        return;
      o = d;
      if (d)
        l(r, s);
      else
        t(r);
    }).observe(r, { attributes: true, attributeFilter: ["class"] });
  });
  for (const r of ["sessionDetailDrawer", "wpGalleryModal"]) {
    const s = document.getElementById(r);
    if (!s)
      continue;
    let o = !s.hidden && !s.classList.contains("is-closing");
    if (o)
      l(s, s);
    new MutationObserver(() => {
      const d = !s.hidden && !s.classList.contains("is-closing");
      if (d === o)
        return;
      o = d;
      if (d)
        l(s, s);
      else
        t(s);
    }).observe(s, { attributes: true, attributeFilter: ["hidden", "class"] });
  }
  document.addEventListener?.("keydown", (r) => {
    if (a.length === 0)
      return;
    const s = a[a.length - 1];
    if (!s || !s.container)
      return;
    if (r.key === "Escape") {
      if (s.host.id === "sessionDetailDrawer") {
        const c = document.getElementById("sdCloseBtn");
        if (c) {
          r.preventDefault();
          c.click();
        }
      } else if (s.host.classList?.contains("modal-overlay")) {
        const c = s.container.querySelector?.('[id$="CloseBtn"], [id$="Cancel"], .modal-close, button[aria-label*="关闭"]');
        r.preventDefault();
        if (c)
          c.click();
        else
          s.host.classList.remove("open");
      }
      return;
    }
    if (r.key !== "Tab")
      return;
    const o = n(s.container);
    if (o.length === 0) {
      r.preventDefault();
      if (typeof s.container.focus === "function")
        s.container.focus();
      return;
    }
    const d = o[0];
    const p = o[o.length - 1];
    const e = document.activeElement;
    if (r.shiftKey) {
      if (e === d || !s.container.contains?.(e)) {
        r.preventDefault();
        p.focus();
      }
    } else if (e === p || !s.container.contains?.(e)) {
      r.preventDefault();
      d.focus();
    }
  }, true);
  window.__appleModalFocusController = {
    getStackSize: () => a.length,
    getFocusableWithin: n
  };
})();
