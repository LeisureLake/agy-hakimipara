function renderOwnerPicker() {
  const t = document.getElementById("obOwnerPickerWrap");
  const i = document.getElementById("obOwnerPicker");
  if (!t || !i)
    return;
  const e = typeof obLoadedFriendsMeta !== "undefined" && obLoadedFriendsMeta instanceof Map ? [...obLoadedFriendsMeta.values()].filter((s) => s && s.platform !== "wechat") : [];
  if (!e.length) {
    t.hidden = true;
    return;
  }
  const r = String(document.getElementById("obOwnerQQ")?.value || "").trim();
  const l = (s) => String(s.remark || s.nickname || "").trim();
  e.sort((s, u) => l(s).localeCompare(l(u), "zh-CN"));
  const d = ['<option value="">从好友中选择管理员…</option>'];
  let o = false;
  for (const s of e) {
    const u = String(s.user_id || "").trim();
    if (!u)
      continue;
    if (u === r)
      o = true;
    const n = s.remark && s.nickname && s.remark !== s.nickname ? `${s.remark}（${s.nickname}）` : l(s) || "好友";
    d.push(`<option value="${esc(u)}">${esc(n)} · ${esc(u)}</option>`);
  }
  if (r && !o)
    d.splice(1, 0, `<option value="${esc(r)}">当前：${esc(r)}（不在好友列表）</option>`);
  const a = d.join("");
  if (i.dataset.sig !== a) {
    i.innerHTML = a;
    i.dataset.sig = a;
  }
  if (i.value !== r)
    i.value = r;
  t.hidden = false;
}
function applyOwnerFromPicker(t) {
  if (!/^\d+$/.test(t))
    return;
  const i = document.getElementById("obOwnerQQ");
  if (i)
    i.value = t;
  const e = readDraftIdSetSafe("obAllowPrivate");
  e.add(t);
  writeDraftIdSetSafe("obAllowPrivate", e);
  if (typeof syncWlSaveBar === "function")
    syncWlSaveBar();
  if (typeof evaluateObQuotaRisk === "function")
    evaluateObQuotaRisk();
  renderUnifiedSessionsTable();
  syncDrawerWhitelistButton();
  showConsoleToast(`已将 ${t} 设为管理员并加入私聊白名单，请点击底部「保存白名单」生效`);
}
document.getElementById("obOwnerPicker")?.addEventListener("change", function() {
  if (this.value)
    applyOwnerFromPicker(this.value);
});
function writeDraftIdSetSafe(t, i) {
  if (typeof writeCsvIdSet === "function") {
    writeCsvIdSet(t, i);
    return;
  }
  const e = document.getElementById(t);
  if (e)
    e.value = [...i].join(", ");
}
function draftSetHasSessionTarget(t, i, e, r) {
  if (!(t instanceof Set) || !r)
    return false;
  const l = i === "wechat" ? "wechat" : "qq";
  for (const d of t) {
    const o = parseWhitelistDraftToken(d, e);
    if (!o || o.rawId !== r)
      continue;
    if (o.explicitKind && o.explicitKind !== e)
      continue;
    if (o.platform === "any" || o.platform === l)
      return true;
  }
  return false;
}
function toggleKeyInWhitelistDraft(t, i) {
  const e = parseUnifiedSessionKey(t);
  if (!e || e.isBili || e.kind !== "group" && e.kind !== "private")
    return;
  if (e.platform !== "qq" && e.platform !== "wechat")
    return;
  const r = e.rawId;
  if (!/^\d+$/.test(r))
    return;
  const l = isBlacklistAccessModeUi(e.kind);
  const d = l ? e.kind === "group" ? "obDenyGroups" : "obDenyPrivate" : e.kind === "group" ? "obAllowGroups" : "obAllowPrivate";
  const o = readDraftIdSetSafe(d);
  const a = draftSetHasSessionTarget(o, e.platform, e.kind, r);
  const s = l ? !a : a;
  const u = typeof i === "boolean" ? i : !s;
  const n = l ? !u : u;
  if (n) {
    if (e.platform === "wechat") {
      o.add(`wechat:${e.kind}:${r}`);
    } else if (hasPeerPlatformEntity("qq", e.kind, r)) {
      o.add(`qq:${e.kind}:${r}`);
    } else {
      o.add(r);
    }
  } else {
    let c = false;
    for (const f of [...o]) {
      const m = parseWhitelistDraftToken(f, e.kind);
      if (!m || m.rawId !== r)
        continue;
      if (m.explicitKind && m.explicitKind !== e.kind)
        continue;
      if (m.platform === e.platform) {
        o.delete(f);
      } else if (m.platform === "any") {
        o.delete(f);
        c = true;
      }
    }
    if (c && hasPeerPlatformEntity(e.platform, e.kind, r)) {
      const f = e.platform === "wechat" ? "qq" : "wechat";
      o.add(`${f}:${e.kind}:${r}`);
    }
  }
  writeDraftIdSetSafe(d, o);
  if (typeof syncWlSaveBar === "function")
    syncWlSaveBar();
  if (typeof evaluateObQuotaRisk === "function")
    evaluateObQuotaRisk();
  if (!patchUnifiedSessionRowToggleInPlace(t, u)) {
    renderUnifiedSessionsTable();
  }
  syncDrawerWhitelistButton();
}
function maybeSwitchSessionsFilterForEmptySetup() {
  if (sessFilterUserTouched)
    return;
  const t = readDraftIdSetSafe("obAllowGroups");
  const i = readDraftIdSetSafe("obAllowPrivate");
  const e = t.size > 0 || i.size > 0 || sessionListCache.length > 0;
  const r = obLoadedGroupsMeta && obLoadedGroupsMeta.size > 0 || typeof obLoadedFriendsMeta !== "undefined" && obLoadedFriendsMeta.size > 0;
  if (!e && r) {
    sessUiFilter = "all";
  }
}
function buildUnifiedTargetRows() {
  const t = readDraftIdSetSafe("obAllowGroups");
  const i = readDraftIdSetSafe("obAllowPrivate");
  const e = readDraftIdSetSafe("obDenyGroups");
  const r = readDraftIdSetSafe("obDenyPrivate");
  const l = String(document.getElementById("obOwnerQQ")?.value || "").trim();
  const d = readDraftIdSetSafe("obAdminQQs");
  const o = isBlacklistAccessModeUi("group");
  const a = isBlacklistAccessModeUi("private");
  const s = collectSessionTargets(t, i, e, r, d);
  const u = [];
  for (const n of s.values()) {
    const c = n.session;
    const f = n.groupMeta;
    const m = n.friendMeta;
    const g = n.kind === "private" && n.platform !== "wechat";
    const y = g && Boolean(l) && n.rawId === l || Boolean(c?.owner);
    const v = g && !y && d.has(n.rawId);
    const w = y;
    const b = !n.isBili && draftSetHasSessionTarget(n.kind === "group" ? e : r, n.platform, n.kind, n.rawId);
    const k = n.isBili ? true : b ? false : y || v ? true : (n.kind === "group" ? o : a) ? true : draftSetHasSessionTarget(n.kind === "group" ? t : i, n.platform, n.kind, n.rawId);
    const h = k || Boolean(c);
    let p = String(c?.displayName || "").trim();
    if (!p && n.kind === "group" && f?.group_name)
      p = String(f.group_name).trim();
    if (!p && n.kind === "private" && m)
      p = String(m.remark || m.nickname || "").trim();
    if (!p && typeof getLiveSessionDisplayName === "function") {
      p = String(getLiveSessionDisplayName(n.key) || (!n.isBili ? getLiveSessionDisplayName(`${n.kind}:${n.rawId}`) : "") || "").trim();
    }
    const B = String(c?.nickname || m?.nickname || "").trim();
    const E = String(c?.remark || m?.remark || "").trim();
    const I = Number(f?.member_count) || 0;
    const S = sessionWakeMapCache.get(n.key) || (!n.isBili ? sessionWakeMapCache.get(`${n.kind}:${n.rawId}`) : null);
    const T = Number(S?.lastAiReplyAt) || Number(c?.context?.lastTurnEndedAt) || 0;
    u.push({
      ...n,
      whitelisted: k,
      inEnabledBucket: h,
      isOwner: w,
      isSecondaryAdmin: v,
      displayName: p,
      nickname: B,
      remark: E,
      memberCount: I,
      v2State: S,
      lastSpokeAt: T
    });
  }
  u.sort((n, c) => {
    if (n.inEnabledBucket !== c.inEnabledBucket)
      return n.inEnabledBucket ? -1 : 1;
    if (n.whitelisted !== c.whitelisted)
      return n.whitelisted ? -1 : 1;
    if (n.isOwner !== c.isOwner)
      return n.isOwner ? -1 : 1;
    if (Boolean(n.session) !== Boolean(c.session))
      return n.session ? -1 : 1;
    if (n.lastSpokeAt !== c.lastSpokeAt)
      return c.lastSpokeAt - n.lastSpokeAt;
    if (n.kind !== c.kind) {
      const f = { group: 0, private: 1, bili: 2 };
      return (f[n.kind] ?? 9) - (f[c.kind] ?? 9);
    }
    if (n.memberCount !== c.memberCount)
      return c.memberCount - n.memberCount;
    return (n.displayName || n.rawId).localeCompare(c.displayName || c.rawId, "zh-CN");
  });
  return u;
}
function updateContextGuardSummary(t) {
  const i = document.getElementById("cgSummaryText");
  if (!i || !t || typeof t !== "object")
    return;
  if (t.enabled === false) {
    i.textContent = "已关闭（持久会话将持续累积历史上下文）";
    return;
  }
  const e = Number(t.idleResetMinutes ?? 30);
  const r = e > 0 ? ` · 空闲 ${e} 分钟换新` : "";
  const l = t.privateOverride;
  const d = l && l.enabled ? ` · 私聊独立 ${fmtCtxTokens(l.maxContextTokens || 12e4)}/${Number(l.maxTurnsPerConv) || 35}轮` : "";
  i.textContent = `上限 ${fmtCtxTokens(t.maxContextTokens || 8e4)} · ${Number(t.maxTurnsPerConv) || 25} 轮${r} · 接力 ${Number(t.carryoverMessages ?? 14)} 条${d}`;
}
function bindContextGuardEditableValues() {
  const t = [
    ["cgMaxTokens", "cgMaxTokensVal", true],
    ["cgMaxTurns", "cgMaxTurnsVal", false],
    ["cgIdleMinutes", "cgIdleMinutesVal", false],
    ["cgCarryover", "cgCarryoverVal", false],
    ["cgPrivMaxTokens", "cgPrivMaxTokensVal", true],
    ["cgPrivMaxTurns", "cgPrivMaxTurnsVal", false],
    ["cgPrivCarryover", "cgPrivCarryoverVal", false]
  ];
  const i = (e, r) => {
    const l = String(e || "").trim();
    if (!l)
      return NaN;
    if (r && /k$/i.test(l)) {
      const d = Number(l.slice(0, -1).trim());
      return Number.isFinite(d) ? d * 1e3 : NaN;
    }
    return Number(l);
  };
  for (const [e, r, l] of t) {
    const d = document.getElementById(r);
    if (!d || d.dataset.cgEditableBound === "1")
      continue;
    d.dataset.cgEditableBound = "1";
    const o = () => {
      const a = document.getElementById(e);
      if (!a || d.hidden)
        return;
      const s = document.createElement("input");
      s.type = "text";
      s.className = "cg-inline-num-input";
      s.setAttribute("inputmode", l ? "decimal" : "numeric");
      s.setAttribute("aria-label", `${e} 数值输入`);
      s.value = String(a.value || "");
      d.hidden = true;
      d.parentNode?.insertBefore(s, d.nextSibling);
      s.focus();
      s.select();
      let u = false;
      const n = (c) => {
        if (u)
          return;
        u = true;
        if (c) {
          const f = i(s.value, l);
          if (Number.isFinite(f)) {
            const m = String(a.value || "");
            const g = a.min !== "" ? Number(a.min) : -Infinity;
            const y = a.max !== "" ? Number(a.max) : Infinity;
            const v = Math.round(Math.min(y, Math.max(g, f)));
            a.value = String(v);
            syncContextGuardSlidersUi();
            if (String(v) !== m) {
              a.dispatchEvent(new Event("change", { bubbles: true }));
            }
          }
        }
        s.remove();
        d.hidden = false;
      };
      s.addEventListener("blur", () => n(true));
      s.addEventListener("keydown", (c) => {
        if (c.key === "Enter") {
          c.preventDefault();
          n(true);
        } else if (c.key === "Escape") {
          c.preventDefault();
          n(false);
        }
      });
    };
    d.addEventListener("click", o);
    d.addEventListener("keydown", (a) => {
      if (a.key === "Enter" || a.key === " ") {
        a.preventDefault();
        o();
      }
    });
  }
}
syncContextGuardSlidersUi();
bindContextGuardEditableValues();
function syncSessFilterTabsUi(t, i) {
  const e = document.getElementById("sessKindTabs");
  if (e && i) {
    const o = {
      group: `群聊 ${i.group}`,
      private: `好友 ${i.private}`
    };
    e.querySelectorAll("[data-sess-kind]").forEach((a) => {
      const s = a.dataset.sessKind;
      const u = s === sessUiKind;
      a.classList.toggle("is-active", u);
      a.setAttribute("aria-selected", String(u));
      if (o[s])
        a.textContent = o[s];
    });
  }
  const r = document.getElementById("sessSearchInput");
  if (r)
    r.placeholder = sessUiKind === "group" ? "搜索群名或群号…" : "搜索好友备注、昵称或 QQ 号…";
  const l = document.getElementById("sessFilterTabs");
  if (!l)
    return;
  const d = {
    enabled: `已启用 ${t.enabled}`,
    disabled: `未启用 ${t.disabled}`,
    all: `全部 ${t.all}`
  };
  l.querySelectorAll("[data-sess-filter]").forEach((o) => {
    const a = o.dataset.sessFilter;
    const s = a === sessUiFilter;
    o.classList.toggle("is-active", s);
    o.setAttribute("aria-selected", String(s));
    if (d[a])
      o.textContent = d[a];
  });
  syncSessTabIndicators();
}
function renderUnifiedSessionsTable() {
  renderUnifiedSessionsTableCore();
  if (sessAnimateNextRender) {
    sessAnimateNextRender = false;
    const t = document.getElementById("sessionList");
    if (t)
      animateSessListEnter(t);
  }
}
let sessAnimateNextRender = false;
var sessTransitionDir = 1;
function animateSessListEnter(t) {
  const i = sessTransitionDir < 0 ? -1 : 1;
  t.classList.remove("is-lg-tab-enter");
  void t.offsetWidth;
  t.style.setProperty("--lg-tab-shift", `${i * 13}px`);
  t.style.setProperty("--lg-tab-dir", String(i));
  t.classList.add("is-lg-tab-enter");
  t.addEventListener("animationend", () => {
    t.classList.remove("is-lg-tab-enter");
    t.style.removeProperty("--lg-tab-shift");
    t.style.removeProperty("--lg-tab-dir");
  }, { once: true });
}
function ensureSessLiquidTabs() {
  if (typeof mountLiquidSegmented !== "function")
    return;
  const t = document.getElementById("sessKindTabs");
  if (t && !t.__lgSeg) {
    mountLiquidSegmented(t, {
      itemSelector: "[data-sess-kind]",
      activeClass: "is-active",
      onPick: (e) => {
        const r = e.dataset.sessKind === "private" ? "private" : "group";
        if (typeof window.resolveTabDirection === "function") {
          sessTransitionDir = window.resolveTabDirection(["group", "private"], sessUiKind, r).dir;
        }
        sessUiKind = r;
        sessKindUserTouched = true;
        sessAnimateNextRender = true;
        renderUnifiedSessionsTable();
      }
    });
  }
  const i = document.getElementById("sessFilterTabs");
  if (i && !i.__lgSeg) {
    mountLiquidSegmented(i, {
      itemSelector: "[data-sess-filter]",
      activeClass: "is-active",
      onPick: (e) => {
        const r = e.dataset.sessFilter || "enabled";
        if (typeof window.resolveTabDirection === "function") {
          sessTransitionDir = window.resolveTabDirection(["enabled", "disabled", "all"], sessUiFilter, r).dir;
        }
        sessUiFilter = r;
        sessFilterUserTouched = true;
        sessAnimateNextRender = true;
      }
    });
  }
}
window.ensureSessLiquidTabs = ensureSessLiquidTabs;
function syncSessTabIndicators({ immediate: t = false } = {}) {
  ensureSessLiquidTabs();
  ["sessKindTabs", "sessFilterTabs"].forEach((i) => {
    const e = document.getElementById(i);
    if (e?.__lgSeg)
      e.__lgSeg.sync({ immediate: t });
  });
}
window.addEventListener("resize", () => syncSessTabIndicators({ immediate: true }));
function bindSessionClicks(t) {
  t.addEventListener("click", async (i) => {
    const e = i.target?.closest?.("[data-session-page]");
    if (e && t.sessionPage) {
      t.sessionPage.index = Number(e.dataset.sessionPage);
      renderUnifiedSessionsTable();
      t.scrollTop = 0;
      t.scrollIntoView?.({ block: "nearest" });
      return;
    }
    const r = i.target?.closest?.("#sessEmptyShowAllBtn");
    if (r) {
      sessUiFilter = "all";
      sessFilterUserTouched = true;
      sessAnimateNextRender = true;
      renderUnifiedSessionsTable();
      return;
    }
    const l = i.target?.closest?.("[data-set-owner]");
    if (l) {
      const s = l.dataset.setOwner;
      if (!s)
        return;
      const u = document.getElementById("obOwnerQQ");
      if (u)
        u.value = s;
      const n = readDraftIdSetSafe("obAllowPrivate");
      n.add(s);
      writeDraftIdSetSafe("obAllowPrivate", n);
      if (typeof syncWlSaveBar === "function")
        syncWlSaveBar();
      if (typeof evaluateObQuotaRisk === "function")
        evaluateObQuotaRisk();
      renderUnifiedSessionsTable();
      syncDrawerWhitelistButton();
      showConsoleToast(`已将 ${s} 设为管理员并加入私聊白名单，请点击底部「保存白名单」生效`);
      return;
    }
    const d = i.target?.closest?.("[data-detail-key]");
    if (d) {
      const s = d.dataset.detailKey;
      if (s)
        void openSessionDetailDrawer(s);
      return;
    }
    const o = i.target?.closest?.("[data-compact-key]");
    if (o) {
      const s = o.dataset.compactKey;
      const u = o.dataset.compactLabel || s;
      o.disabled = true;
      try {
        const n = await api("/api/context-guard/compact", "POST", { key: s });
        if (n.ok) {
          const c = (n.compacted || [])[0];
          showConsoleToast(c ? `🧹 ${u} 已无损瘦身（释放 ${fmtCtxTokens(c.prevTokens)} 上下文，记忆已保留）` : `✨ ${u} 当前已是干净新会话，无需瘦身`);
          await refreshSessions();
          if (activeSessionDrawerKey === s)
            void loadSessionDrawerData(s);
        } else {
          uiAlert("❌ " + (n.error || "瘦身失败"));
        }
      } finally {
        o.disabled = false;
      }
      return;
    }
    if (i.target?.closest?.("button, label.v2-switch, input"))
      return;
    const a = i.target?.closest?.("tr.sess-row");
    if (a?.dataset.sessionKey)
      void openSessionDetailDrawer(a.dataset.sessionKey);
  });
}
async function refreshSessions() {
  try {
    const [t, i, e, r] = await Promise.allSettled([
      api("/api/sessions"),
      api("/api/socialV2/states"),
      api("/api/roles"),
      api("/api/socialV2/config")
    ]);
    if (e.status === "fulfilled" && e.value) {
      allRoleNamesCache = Array.isArray(e.value.roles) ? e.value.roles : [];
      globalRoleNameCache = String(e.value.current || "");
      sessionRoleOverridesCache = e.value.overrides && typeof e.value.overrides === "object" ? e.value.overrides : {};
    }
    if (r.status === "fulfilled" && r.value?.config?.wake) {
      const a = r.value.config.wake;
      sessionWakeOverridesCache = a.sessionWakeOverrides && typeof a.sessionWakeOverrides === "object" ? a.sessionWakeOverrides : {};
    }
    if (t.status !== "fulfilled" || !t.value)
      return;
    const l = t.value;
    if (i.status === "fulfilled" && Array.isArray(i.value?.conversations)) {
      const a = /* @__PURE__ */ new Map();
      for (const s of i.value.conversations) {
        if (s?.key)
          a.set(s.key, s);
      }
      sessionWakeMapCache = a;
    }
    if (typeof applyLiveSessionNames === "function" && Array.isArray(l?.sessions)) {
      const a = {};
      for (const s of l.sessions) {
        if (s?.key && s?.displayName)
          a[s.key] = s.displayName;
      }
      applyLiveSessionNames(a);
    }
    sessionListCache = Array.isArray(l.sessions) ? l.sessions : [];
    const d = l.contextGuard || { maxContextTokens: 8e4, maxTurnsPerConv: 25 };
    lastContextGuardCache = d;
    if (!cgFormInitialized && l.contextGuard)
      fillContextGuardForm(l.contextGuard);
    else
      updateContextGuardSummary(d);
    const o = document.getElementById("metricSessions");
    if (o)
      o.textContent = String(sessionListCache.length);
    maybeSwitchSessionsFilterForEmptySetup();
    renderUnifiedSessionsTable();
    if (activeSessionDrawerKey)
      renderDrawerContextInfo(activeSessionDrawerKey);
    if (typeof syncReminderKeyPicker === "function")
      syncReminderKeyPicker();
    if (typeof refreshReminders === "function")
      void refreshReminders();
  } catch {
    globalThis.noteFallback?.("sessions:write:refreshSessions.updateContextGuardSummary");
  }
}
document.getElementById("sessionsRefreshBtn")?.addEventListener("click", () => {
  void refreshSessions();
  if (typeof fetchContactsQuietly === "function")
    void fetchContactsQuietly({ manual: false });
});
document.getElementById("sessionsCompactAllBtn")?.addEventListener("click", () => {
  document.getElementById("cgCompactAllBtn")?.click();
});
document.getElementById("sessKindTabs")?.addEventListener("click", (t) => {
  const i = t.target.closest("[data-sess-kind]");
  if (!i)
    return;
  sessUiKind = i.dataset.sessKind === "private" ? "private" : "group";
  sessKindUserTouched = true;
  sessAnimateNextRender = true;
  renderUnifiedSessionsTable();
});
document.getElementById("sessFilterTabs")?.addEventListener("click", (t) => {
  const i = t.target.closest("[data-sess-filter]");
  if (!i)
    return;
  sessUiFilter = i.dataset.sessFilter || "enabled";
  sessFilterUserTouched = true;
  sessAnimateNextRender = true;
  renderUnifiedSessionsTable();
});
document.getElementById("sessSearchInput")?.addEventListener("input", function() {
  sessSearchQuery = this.value || "";
  renderUnifiedSessionsTable();
});
