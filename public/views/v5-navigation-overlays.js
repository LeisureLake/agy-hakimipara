function triggerPageCardCascade(g, { dirY: l = 1, span: d = 1 } = {}) {
  if (__reducedMotionQuery && __reducedMotionQuery.matches)
    return;
  const i = isStreamlinedMotionTheme();
  const o = l < 0 ? -1 : 1;
  const r = Math.round(o * Math.min(26, 18 + Math.max(0, (Number(d) || 1) - 1) * 1.3));
  const n = document.querySelector(".page-heading");
  const t = document.getElementById("lgBottomDockHost");
  const u = Boolean(t && !t.hidden && !i);
  const f = [];
  const e = document.querySelector(`.page-jump-nav[data-page="${g}"]:not([hidden])`);
  if (e && !e.classList?.contains("lg-bottom-dock"))
    f.push(e);
  if (g === "persona") {
    const s = document.getElementById("personaSubNavWrap");
    if (s && !s.hidden && !s.classList?.contains("is-dock-emptied"))
      f.push(s);
  }
  if (g === "overview") {
    const s = document.getElementById("onboardingQuickBanner");
    if (s && !s.hidden)
      f.push(s);
    document.querySelectorAll("#overviewSummary:not([hidden]) > .metric").forEach((a) => f.push(a));
  }
  document.querySelectorAll(`section.card[data-page="${g}"]:not([hidden])`).forEach((s) => {
    if (!s.classList?.contains("persona-tab-hidden")) {
      f.push(s);
    }
  });
  const c = f.filter((s) => s.offsetParent !== null).map((s) => {
    const a = s.getBoundingClientRect();
    return { el: s, row: Math.round(a.top / 24), left: a.left };
  }).sort((s, a) => s.row !== a.row ? s.row - a.row : s.left - a.left);
  if (n) {
    n.style.setProperty("--lg-page-shift-y", `${Math.round(o * 12)}px`);
    n.style.animation = "none";
  }
  if (u) {
    if (__dockPopTimer)
      clearTimeout(__dockPopTimer);
    t.classList.remove("is-dock-page-pop");
  }
  if (n || u) {
    void (n || t).offsetWidth;
  }
  if (n) {
    n.style.animation = "";
  }
  staggerRevealCards(c.map((s) => s.el), { ...pageCascadeTiming(i, r), sortVisual: false });
  if (u) {
    t.classList.add("is-dock-page-pop");
    __dockPopTimer = setTimeout(() => {
      __dockPopTimer = 0;
      t.classList.remove("is-dock-page-pop");
    }, 560);
  }
}
window.triggerPageCardCascade = triggerPageCardCascade;
function resolveDetailsBodyContainer(g) {
  let l = g.querySelector?.(":scope > .settings-content, :scope > .live-block-thinking-body, :scope > .live-tool-detail, :scope > .lg-details-body");
  if (l)
    return l;
  const d = Array.from(g.children || []).filter((i) => i.tagName !== "SUMMARY");
  if (d.length === 1 && d[0].tagName === "DIV")
    return d[0];
  if (d.length > 0 && typeof document.createElement === "function") {
    const i = document.createElement("div");
    i.className = "lg-details-body";
    d.forEach((o) => i.appendChild(o));
    g.appendChild(i);
    return i;
  }
  return null;
}
document.addEventListener("click", (g) => {
  if (__reducedMotionQuery && __reducedMotionQuery.matches || document.documentElement?.classList?.contains("spring-reduced-motion"))
    return;
  const l = g.target;
  const d = l && l.closest ? l.closest("details > summary") : null;
  if (!d)
    return;
  const i = d.parentElement;
  if (!i || i.tagName !== "DETAILS")
    return;
  const o = resolveDetailsBodyContainer(i);
  if (!o)
    return;
  g.preventDefault();
  const r = __detailsState.get(i);
  const n = r?.timer;
  const t = Boolean(n);
  if (n)
    clearTimeout(n);
  const u = i.open && !i.classList.contains("is-closing");
  const f = () => {
    o.style.transition = "";
    o.style.height = "";
    o.style.opacity = "";
    o.style.transform = "";
    o.style.overflow = "";
    i.classList.remove("is-drawer-opening");
  };
  let e = "";
  let c = "";
  if (t && typeof window.getComputedStyle === "function") {
    const a = window.getComputedStyle(o);
    e = a && a.opacity ? String(a.opacity) : "";
    c = a && a.transform && a.transform !== "none" ? String(a.transform) : "";
  }
  const s = isStreamlinedMotionTheme();
  if (u) {
    const a = o.offsetHeight;
    i.classList.remove("is-drawer-opening");
    i.classList.add("is-closing");
    o.style.overflow = "hidden";
    o.style.transition = "none";
    o.style.height = `${a}px`;
    o.style.opacity = e || "1";
    o.style.transform = c || "translate3d(0, 0, 0)";
    void o.offsetHeight;
    const y = s ? 115 : 170;
    o.style.transition = s ? `height ${y}ms cubic-bezier(0.2, 0, 0, 1), opacity ${y}ms ease` : "height 0.17s cubic-bezier(0.32, 0.72, 0, 1), opacity 0.15s ease, transform 0.17s cubic-bezier(0.32, 0.72, 0, 1)";
    o.style.height = "0px";
    o.style.opacity = "0";
    if (!s)
      o.style.transform = "translate3d(0, -5px, 0)";
    const m = setTimeout(() => {
      i.open = false;
      i.classList.remove("is-closing");
      f();
      __detailsState.delete(i);
    }, y + 14);
    __detailsState.set(i, { timer: m });
  } else {
    const a = i.open ? o.offsetHeight : 0;
    i.classList.remove("is-closing");
    i.classList.add("is-drawer-opening");
    i.open = true;
    o.style.transition = "none";
    o.style.height = "auto";
    const y = o.scrollHeight;
    o.style.overflow = "hidden";
    o.style.height = `${a}px`;
    o.style.opacity = e || (a > 0 ? "0.78" : "0");
    if (!s) {
      o.style.transform = c || (a > 0 ? "translate3d(0, -2px, 0)" : "translate3d(0, -6px, 0)");
    }
    void o.offsetHeight;
    const m = s ? 130 : 230;
    o.style.transition = s ? `height ${m}ms cubic-bezier(0.2, 0, 0, 1), opacity ${m}ms ease` : "height 0.23s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.19s ease, transform 0.23s cubic-bezier(0.22, 1, 0.36, 1)";
    o.style.height = `${y}px`;
    o.style.opacity = "1";
    o.style.transform = "translate3d(0, 0, 0)";
    const b = setTimeout(() => {
      f();
      __detailsState.delete(i);
    }, m + 16);
    __detailsState.set(i, { timer: b });
    if (!s && !t) {
      const h = i.querySelectorAll(".v2-tool-item");
      if (h.length > 0) {
        staggerRevealCards(Array.from(h).slice(0, 32), {
          baseDelay: 8,
          stepMs: 14,
          maxDelay: 84,
          sortVisual: true
        });
      } else if (i.classList.contains("settings-group")) {
        const w = i.querySelectorAll(":scope > .settings-content > .row, :scope > .settings-content > pre, :scope > .settings-content > .tool-log-table");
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
(function g() {
  if (typeof MutationObserver !== "function")
    return;
  let l = 0;
  let d = 0;
  let i = 0;
  document.addEventListener?.("pointerdown", (t) => {
    if (typeof t?.clientX === "number" && typeof t?.clientY === "number") {
      l = t.clientX;
      d = t.clientY;
      i = Date.now();
    }
  }, { passive: true, capture: true });
  const o = /* @__PURE__ */ new WeakMap();
  const r = /* @__PURE__ */ new WeakMap();
  const n = /* @__PURE__ */ new WeakMap();
  document.querySelectorAll(".modal-overlay").forEach((t) => {
    if (!t || t.classList?.contains("lg-modal-bound"))
      return;
    t.classList?.add("lg-modal-bound");
    let u = t.classList.contains("open");
    new MutationObserver(() => {
      const f = t.classList.contains("open");
      if (f === u)
        return;
      u = f;
      const e = t.querySelector?.(":scope > .modal") || null;
      const c = o.get(t);
      const s = Boolean(c);
      const a = r.get(t) || 0;
      const y = !f && Date.now() - a < 250;
      let m = "";
      let b = "";
      if (e && (s || y) && typeof window.getComputedStyle === "function") {
        const p = window.getComputedStyle(e);
        m = p && p.opacity ? String(p.opacity) : "";
        b = p && p.transform && p.transform !== "none" ? String(p.transform) : "";
      }
      const h = e ? n.get(e) : null;
      if (h) {
        try {
          h.cancel();
        } catch (p) {
          globalThis.noteFallback?.("navigation-motion:cleanup:mountAppleModalChoreography.cancel");
        }
        n.delete(e);
        if (e && e.style)
          e.style.animation = "";
      }
      if (c) {
        clearTimeout(c);
        o.delete(t);
      }
      const w = Boolean(__reducedMotionQuery && __reducedMotionQuery.matches || document.documentElement?.classList?.contains("spring-reduced-motion"));
      yieldForModalTransition(f, w);
      if (f) {
        r.set(t, Date.now());
        document.getElementById("lgVolumetric")?.classList?.remove("is-playing");
        t.classList.remove("is-closing");
        if (!w && Date.now() - i < 900 && window.innerWidth > 0 && window.innerHeight > 0) {
          const p = Math.max(-44, Math.min(44, (l - window.innerWidth * 0.5) * 0.12));
          const S = Math.max(-32, Math.min(32, (d - window.innerHeight * 0.5) * 0.12));
          t.style?.setProperty("--modal-ox", `${Math.round(p)}px`);
          t.style?.setProperty("--modal-oy", `${Math.round(S)}px`);
        } else {
          t.style?.setProperty("--modal-ox", "0px");
          t.style?.setProperty("--modal-oy", "12px");
        }
        if (!w && s && e && b && typeof e.animate === "function") {
          e.style.animation = "none";
          const p = e.animate([
            { opacity: m || "0.5", transform: b },
            { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" }
          ], { duration: 210, easing: "cubic-bezier(0.22, 1.02, 0.36, 1)" });
          n.set(e, p);
          p.onfinish = () => {
            if (n.get(e) === p) {
              n.delete(e);
              e.style.animation = "";
            }
          };
        }
      } else if (!w) {
        t.classList.add("is-closing");
        if (y && e && b && typeof e.animate === "function") {
          e.style.animation = "none";
          const S = e.animate([
            { opacity: m || "0.85", transform: b },
            { opacity: 0, transform: "translate3d(0, 6px, 0) scale(0.96)" }
          ], { duration: 155, easing: "cubic-bezier(0.32, 0, 0.67, 0)" });
          n.set(e, S);
        }
        const p = setTimeout(() => {
          t.classList.remove("is-closing");
          o.delete(t);
          if (e) {
            const S = n.get(e);
            if (S) {
              try {
                S.cancel();
              } catch (M) {
                globalThis.noteFallback?.("navigation-motion:cleanup:mountAppleModalChoreography.cancel");
              }
              n.delete(e);
            }
            if (e.style)
              e.style.animation = "";
          }
        }, 172);
        o.set(t, p);
      }
    }).observe(t, { attributes: true, attributeFilter: ["class"] });
  });
})();
function createModalFocusStack() {
  const g = 'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
  const l = [];
  const d = /* @__PURE__ */ new WeakMap();
  let i = null;
  document.addEventListener?.("pointerdown", (e) => {
    const c = e?.target?.closest?.('button, a[href], summary, [role="button"], [tabindex]');
    if (c)
      i = c;
  }, { passive: true, capture: true });
  function o() {
    return [
      document.querySelector?.(".sidebar"),
      document.querySelector?.(".workspace"),
      document.getElementById?.("lgBottomDockHost")
    ].filter((e) => Boolean(e));
  }
  function r() {
    const e = l.length > 0;
    for (const c of o()) {
      if (e) {
        c.inert = true;
        c.setAttribute?.("aria-hidden", "true");
      } else {
        c.inert = false;
        c.removeAttribute?.("aria-hidden");
      }
    }
  }
  function n(e) {
    if (!e || e.hidden || e.disabled)
      return false;
    if (typeof e.closest === "function" && e.closest("[hidden]"))
      return false;
    if (typeof e.getClientRects === "function" && e.getClientRects().length === 0)
      return false;
    return true;
  }
  function t(e) {
    if (!e || typeof e.querySelectorAll !== "function")
      return [];
    return Array.from(e.querySelectorAll(g)).filter(n);
  }
  function u(e, c) {
    if (!e)
      return;
    const s = l.findIndex((m) => m.host === e);
    if (s !== -1)
      l.splice(s, 1);
    const a = document.activeElement;
    const y = a && a !== document.body && a !== document.documentElement && !e.contains?.(a) ? a : i;
    if (y)
      d.set(e, y);
    l.push({ host: e, container: c || e });
    r();
    setTimeout(() => {
      if (!l.some((w) => w.host === e))
        return;
      const m = c || e;
      if (document.activeElement && m.contains?.(document.activeElement))
        return;
      const b = t(m);
      const h = m.querySelector?.("[autofocus]") || b[0] || m;
      if (h && typeof h.focus === "function") {
        try {
          h.focus({ preventScroll: true });
        } catch {
          h.focus();
        }
      }
    }, 18);
  }
  function f(e) {
    if (!e)
      return;
    const c = l.findIndex((a) => a.host === e);
    if (c === -1)
      return;
    l.splice(c, 1);
    r();
    const s = d.get(e);
    d.delete(e);
    if (l.length === 0 && s && s.isConnected && typeof s.focus === "function") {
      setTimeout(() => {
        if (l.length > 0)
          return;
        try {
          s.focus({ preventScroll: true });
        } catch {
          s.focus();
        }
      }, 16);
    }
  }
  return { activeDialogStack: l, pushActiveDialog: u, popActiveDialog: f, getFocusableWithin: t };
}
(function g() {
  if (typeof MutationObserver !== "function")
    return;
  const { activeDialogStack: l, pushActiveDialog: d, popActiveDialog: i, getFocusableWithin: o } = createModalFocusStack();
  document.querySelectorAll(".modal-overlay").forEach((r) => {
    const n = r.querySelector?.(":scope > .modal") || r;
    let t = r.classList.contains("open");
    if (t)
      d(r, n);
    new MutationObserver(() => {
      const u = r.classList.contains("open") && !r.classList.contains("is-closing");
      if (u === t)
        return;
      t = u;
      if (u)
        d(r, n);
      else
        i(r);
    }).observe(r, { attributes: true, attributeFilter: ["class"] });
  });
  for (const r of ["sessionDetailDrawer", "wpGalleryModal"]) {
    const n = document.getElementById(r);
    if (!n)
      continue;
    let t = !n.hidden && !n.classList.contains("is-closing");
    if (t)
      d(n, n);
    new MutationObserver(() => {
      const u = !n.hidden && !n.classList.contains("is-closing");
      if (u === t)
        return;
      t = u;
      if (u)
        d(n, n);
      else
        i(n);
    }).observe(n, { attributes: true, attributeFilter: ["hidden", "class"] });
  }
  document.addEventListener?.("keydown", (r) => {
    if (l.length === 0)
      return;
    const n = l[l.length - 1];
    if (!n || !n.container)
      return;
    if (r.key === "Escape") {
      if (n.host.id === "sessionDetailDrawer") {
        const c = document.getElementById("sdCloseBtn");
        if (c) {
          r.preventDefault();
          c.click();
        }
      } else if (n.host.classList?.contains("modal-overlay")) {
        const c = n.container.querySelector?.('[id$="CloseBtn"], [id$="Cancel"], .modal-close, button[aria-label*="关闭"]');
        r.preventDefault();
        if (c)
          c.click();
        else
          n.host.classList.remove("open");
      }
      return;
    }
    if (r.key !== "Tab")
      return;
    const t = o(n.container);
    if (t.length === 0) {
      r.preventDefault();
      if (typeof n.container.focus === "function")
        n.container.focus();
      return;
    }
    const u = t[0];
    const f = t[t.length - 1];
    const e = document.activeElement;
    if (r.shiftKey) {
      if (e === u || !n.container.contains?.(e)) {
        r.preventDefault();
        f.focus();
      }
    } else if (e === f || !n.container.contains?.(e)) {
      r.preventDefault();
      u.focus();
    }
  }, true);
  window.__appleModalFocusController = {
    getStackSize: () => l.length,
    getFocusableWithin: o
  };
})();
