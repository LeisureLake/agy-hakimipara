function syncDrawerWhitelistButton() {
  const e = document.getElementById("sdToggleWlBtn");
  const t = activeSessionDrawerKey;
  if (!e || !t)
    return;
  if (t.startsWith("bili-")) {
    e.hidden = true;
    return;
  }
  const s = parseUnifiedSessionKey(t);
  if (!s || s.isBili || s.platform !== "qq" && s.platform !== "wechat" || !/^\d+$/.test(s.rawId)) {
    e.hidden = true;
    return;
  }
  e.hidden = false;
  const n = s.kind === "group";
  const i = s.rawId;
  const a = isBlacklistAccessModeUi(s.kind);
  const l = readDraftIdSetSafe(a ? n ? "obDenyGroups" : "obDenyPrivate" : n ? "obAllowGroups" : "obAllowPrivate");
  const o = draftSetHasSessionTarget(l, s.platform, s.kind, i);
  const r = a ? !o : o;
  e.textContent = a ? r ? "加入黑名单拦截" : "解除黑名单" : r ? "移出白名单" : "+ 加入白名单";
  e.classList.toggle("primary", !r);
}
function renderDrawerToolLogs(e, t) {
  const s = document.getElementById("sdToolLogBody");
  if (!s)
    return;
  const n = (Array.isArray(t) ? t : []).filter((o) => String(o?.key || "") === e).slice(0, 40);
  if (!n.length) {
    s.innerHTML = '<div class="empty-state is-compact"><div class="empty-state-icon"><svg class="lg-sf-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-.5-.5-2.5z"/></svg></div><strong>暂无工具调用记录</strong><div class="empty-state-desc">该会话触发 AI 调用工具后将在此展示轨迹。</div></div>';
    return;
  }
  const i = typeof v2ToolLogStatus === "function" ? v2ToolLogStatus : (o) => o.type === "result" ? o.ok !== false ? '<span class="pill g">成功</span>' : '<span class="pill r">失败</span>' : '<span class="pill b">调用</span>';
  const a = typeof v2ToolLogCell === "function" ? v2ToolLogCell : (o) => `<span class="meta">${esc(String(o ?? "-").slice(0, 80))}</span>`;
  let l = "<table><tr><th>时间</th><th>工具</th><th>状态</th><th>参数 / 报错</th></tr>";
  for (const o of n) {
    const r = o.time ? new Date(o.time).toLocaleTimeString("zh-CN", { hour12: false }) : "-";
    const d = o.type === "call" ? a(o.args, o.tool) : a(o.error);
    l += `<tr><td>${esc(r)}</td><td><code>${esc(o.tool || "-")}</code></td><td>${i(o)}</td><td>${d}</td></tr>`;
  }
  s.innerHTML = l + "</table>";
}
function syncDrawerHintSelects(e) {
  const t = sessionHintOverridesCache && typeof sessionHintOverridesCache === "object" && sessionHintOverridesCache[e] || {};
  const s = [
    ["sdParticipationHintSelect", "participationHintEnabled"],
    ["sdProactiveHintSelect", "proactiveHintEnabled"]
  ];
  for (const [n, i] of s) {
    const a = document.getElementById(n);
    if (!a)
      continue;
    const l = globalPromptHintsCache[i] !== false;
    const o = a.querySelector('option[value="inherit"]');
    if (o)
      o.textContent = `跟随全局（当前：${l ? "开启" : "关闭"}）`;
    if (t[i] === true)
      a.value = "on";
    else if (t[i] === false)
      a.value = "off";
    else
      a.value = "inherit";
  }
}
let sessionDrawerLoadSeq = 0;
function setDrawerFormControlsDisabled(e) {
  for (const t of [
    "sdWakePresetSelect",
    "sdRoleSelect",
    "sdParticipationHintSelect",
    "sdProactiveHintSelect",
    "sdInitPromptText",
    "sdInitPromptSave",
    "sdInitPromptClear"
  ]) {
    const s = document.getElementById(t);
    if (s)
      s.disabled = Boolean(e);
  }
}
async function loadSessionDrawerData(e) {
  if (activeSessionDrawerKey !== e)
    return;
  const t = ++sessionDrawerLoadSeq;
  renderDrawerContextInfo(e);
  syncDrawerWhitelistButton();
  const s = document.getElementById("sdWakeBody");
  const n = document.getElementById("sdRoleSelect");
  const i = document.getElementById("sdRoleMsg");
  const a = document.getElementById("sdWakePresetMsg");
  const l = document.getElementById("sdHintMsg");
  const o = document.getElementById("sdInitPromptText");
  const r = document.getElementById("sdInitPromptMsg");
  const d = document.getElementById("sdToolLogBody");
  if (s)
    s.textContent = "读取唤醒状态中…";
  if (d)
    d.textContent = "读取日志中…";
  if (i) {
    i.textContent = "";
    i.className = "meta";
  }
  if (a) {
    a.textContent = "";
    a.className = "meta";
  }
  if (l) {
    l.textContent = "";
    l.className = "meta";
  }
  if (r) {
    r.textContent = "";
    r.className = "meta";
  }
  setDrawerFormControlsDisabled(true);
  const u = encodeURIComponent(e);
  const [m, p, w, f, y] = await Promise.allSettled([
    api(`/api/socialV2/state?key=${u}`),
    api(`/api/socialV2/initial-prompt?key=${u}`),
    api("/api/socialV2/tool-log?limit=200"),
    api("/api/roles"),
    api("/api/socialV2/config")
  ]);
  if (activeSessionDrawerKey !== e || t !== sessionDrawerLoadSeq)
    return;
  setDrawerFormControlsDisabled(false);
  if (f.status === "fulfilled" && f.value) {
    allRoleNamesCache = Array.isArray(f.value.roles) ? f.value.roles : [];
    globalRoleNameCache = String(f.value.current || "");
    sessionRoleOverridesCache = f.value.overrides && typeof f.value.overrides === "object" ? f.value.overrides : {};
  }
  if (y.status === "fulfilled" && y.value?.config?.wake) {
    const c = y.value.config.wake;
    globalPromptHintsCache = {
      participationHintEnabled: c.participationHintEnabled !== false,
      proactiveHintEnabled: c.proactiveHintEnabled !== false
    };
    sessionHintOverridesCache = c.sessionHintOverrides && typeof c.sessionHintOverrides === "object" ? c.sessionHintOverrides : {};
    sessionWakeOverridesCache = c.sessionWakeOverrides && typeof c.sessionWakeOverrides === "object" ? c.sessionWakeOverrides : {};
  }
  syncDrawerWakePresetSelect(e);
  syncDrawerHintSelects(e);
  if (n) {
    n.replaceChildren();
    const c = document.createElement("option");
    c.value = "";
    c.textContent = `跟随全局默认${globalRoleNameCache ? ` (${globalRoleNameCache})` : " (未设)"}`;
    n.appendChild(c);
    for (const h of allRoleNamesCache) {
      const v = document.createElement("option");
      v.value = h;
      v.textContent = h;
      n.appendChild(v);
    }
    const g = sessionRoleOverridesCache[e] || "";
    n.value = g && allRoleNamesCache.includes(g) ? g : "";
  }
  if (s) {
    if (m.status === "fulfilled" && m.value?.ok) {
      s.innerHTML = typeof formatWakeStatus === "function" ? formatWakeStatus(m.value) : `<pre>${esc(JSON.stringify(m.value.wakeConfig || {}, null, 2))}</pre>`;
    } else {
      s.innerHTML = '<span class="meta">该会话尚无二代唤醒配置记录（收到首条消息或主动唤醒后生成）。</span>';
    }
  }
  if (o) {
    if (p.status === "fulfilled" && p.value?.ok) {
      o.value = p.value.text || "";
      if (p.value.maxChars)
        o.maxLength = Number(p.value.maxChars) || 2e3;
    } else {
      o.value = "";
    }
  }
  if (w.status === "fulfilled") {
    renderDrawerToolLogs(e, w.value?.entries || []);
  } else if (d) {
    d.innerHTML = '<span class="meta err">读取工具日志失败</span>';
  }
}
async function openSessionDetailDrawer(e) {
  activeSessionDrawerKey = e;
  const t = document.getElementById("sdInitPromptText");
  if (t)
    t.value = "";
  setDrawerFormControlsDisabled(true);
  const s = buildUnifiedTargetRows();
  const n = s.find((m) => m.key === e);
  const i = n?.session;
  const a = document.getElementById("sdTitle");
  const l = document.getElementById("sdSub");
  const o = document.getElementById("sdActionMsg");
  if (a)
    a.textContent = n?.displayName ? n.displayName : e;
  if (l)
    l.textContent = i?.sessionId ? `${e} · ${i.sessionId}` : e;
  if (o) {
    o.textContent = "";
    o.className = "meta";
  }
  syncDrawerWhitelistButton();
  document.querySelectorAll("#sessionList tr.sess-row").forEach((m) => {
    m.classList.toggle("is-active", m.dataset.sessionKey === e);
  });
  const r = document.getElementById("sessionDetailDrawer");
  const d = document.getElementById("sessionDrawerBackdrop");
  const u = r?.querySelector?.(".sess-drawer-body") || null;
  if (r) {
    clearTimeout(sessionDrawerHideTimer);
    if (typeof window.__lgYieldWebglForTransition === "function")
      window.__lgYieldWebglForTransition(265);
    r.hidden = false;
    requestAnimationFrame(() => {
      r.classList.add("is-open");
      d?.classList.add("is-open");
      if (u && window.__lgInternalScrollMask?.syncElement) {
        window.__lgInternalScrollMask.syncElement(u);
      }
    });
  }
  await loadSessionDrawerData(e);
  if (u && window.__lgInternalScrollMask?.syncElement) {
    window.__lgInternalScrollMask.syncElement(u);
  }
}
document.getElementById("sdToggleWlBtn")?.addEventListener("click", () => {
  const e = activeSessionDrawerKey;
  if (!e || e.startsWith("bili-"))
    return;
  toggleKeyInWhitelistDraft(e);
  const t = document.getElementById("sdActionMsg");
  if (t) {
    t.textContent = "已更新白名单状态，请点击页面底部「保存白名单」生效";
    t.className = "meta";
  }
});
document.getElementById("sdCloseBtn")?.addEventListener("click", closeSessionDetailDrawer);
document.getElementById("sessionDrawerBackdrop")?.addEventListener("click", closeSessionDetailDrawer);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && activeSessionDrawerKey)
    closeSessionDetailDrawer();
});
document.getElementById("sdToolLogBody")?.addEventListener("click", (e) => {
  const t = e.target.closest(".tool-log-cell");
  if (!t)
    return;
  if (t.classList.contains("expanded")) {
    t.classList.remove("expanded");
    t.textContent = t.dataset.short || "";
  } else {
    t.classList.add("expanded");
    t.textContent = t.dataset.full || "";
  }
});
document.getElementById("sdToolLogRefresh")?.addEventListener("click", () => {
  if (activeSessionDrawerKey)
    void loadSessionDrawerData(activeSessionDrawerKey);
});
document.getElementById("sdCompactBtn")?.addEventListener("click", async function() {
  const e = activeSessionDrawerKey;
  if (!e)
    return;
  this.disabled = true;
  const t = document.getElementById("sdActionMsg");
  try {
    const s = await api("/api/context-guard/compact", "POST", { key: e });
    if (s.ok) {
      const n = (s.compacted || [])[0];
      const i = n ? `✅ 已无损瘦身（释放 ${fmtCtxTokens(n.prevTokens)}）` : "✨ 当前已是干净新会话";
      showConsoleToast(i);
      await refreshSessions();
      if (activeSessionDrawerKey === e) {
        if (t) {
          t.textContent = i;
          t.className = "meta ok";
        }
        await loadSessionDrawerData(e);
      }
    } else if (activeSessionDrawerKey === e && t) {
      t.textContent = "❌ " + (s.error || "压缩失败");
      t.className = "meta err";
    }
  } finally {
    this.disabled = false;
  }
});
document.getElementById("sdWakeBtn")?.addEventListener("click", async function() {
  const e = activeSessionDrawerKey;
  if (!e)
    return;
  this.disabled = true;
  const t = document.getElementById("sdActionMsg");
  try {
    const s = await api("/api/socialV2/wake", "POST", { key: e, reason: "admin" });
    const n = s.ok ? "✅ 已触发立即唤醒" : "❌ " + (s.error || "唤醒失败");
    if (activeSessionDrawerKey === e && t) {
      t.textContent = n;
      t.className = "meta " + (s.ok ? "ok" : "err");
    }
    showConsoleToast(n);
    if (s.ok) {
      await refreshSessions();
      if (activeSessionDrawerKey === e)
        await loadSessionDrawerData(e);
    }
  } finally {
    this.disabled = false;
  }
});
document.getElementById("sdResetBtn")?.addEventListener("click", async function() {
  const e = activeSessionDrawerKey;
  if (!e)
    return;
  if (!await uiConfirm(`确定彻底重置 ${e} 的会话映射？若只想清理膨胀上下文并保留衔接，请点「🧹 压缩上下文」。`))
    return;
  this.disabled = true;
  try {
    const t = await api("/api/session/reset", "POST", { key: e });
    showConsoleToast(t.ok ? "✅ 已重置会话" : "❌ " + (t.error || "重置失败"));
    if (t.ok) {
      closeSessionDetailDrawer();
      await refreshSessions();
    }
  } finally {
    this.disabled = false;
  }
});
document.getElementById("sdRoleSelect")?.addEventListener("change", async function() {
  const e = activeSessionDrawerKey;
  const t = document.getElementById("sdRoleMsg");
  if (!e)
    return;
  const s = String(this.value || "").trim();
  this.disabled = true;
  try {
    const n = await api("/api/roles/session", "POST", { key: e, role: s });
    if (n?.ok) {
      if (n.overrides && typeof n.overrides === "object")
        sessionRoleOverridesCache = n.overrides;
      const i = n.role ? `✅ 本会话已专属绑定「${n.role}」（下轮生效）` : "✅ 已恢复跟随全局默认角色";
      if (activeSessionDrawerKey === e && t) {
        t.textContent = i;
        t.className = "meta ok";
      }
      showConsoleToast(i);
      renderUnifiedSessionsTable();
    } else if (activeSessionDrawerKey === e && t) {
      t.textContent = "❌ " + (n?.error || "设置失败");
      t.className = "meta err";
    }
  } catch (n) {
    if (activeSessionDrawerKey === e && t) {
      t.textContent = "❌ " + (n?.message ?? n);
      t.className = "meta err";
    }
  } finally {
    this.disabled = false;
  }
});
function bindSessionHintSelectChange(e, t, s) {
  document.getElementById(e)?.addEventListener("change", async function() {
    const n = activeSessionDrawerKey;
    const i = document.getElementById("sdHintMsg");
    if (!n)
      return;
    const a = this.value;
    const l = a === "on" ? true : a === "off" ? false : null;
    this.disabled = true;
    try {
      const o = await api("/api/socialV2/session-hints", "POST", { key: n, [t]: l });
      if (o?.ok) {
        if (o.overrides && typeof o.overrides === "object")
          sessionHintOverridesCache = o.overrides;
        if (o.global && typeof o.global === "object")
          globalPromptHintsCache = o.global;
        const r = o.effective?.[t] !== false ? "开启" : "关闭";
        const d = a === "inherit" ? `✅ ${s}已恢复跟随全局（当前：${r}）` : `✅ 本会话「${s}」已设为${r}（下轮生效）`;
        if (activeSessionDrawerKey === n) {
          syncDrawerHintSelects(n);
          if (i) {
            i.textContent = d;
            i.className = "meta ok";
          }
        }
        showConsoleToast(d);
      } else if (activeSessionDrawerKey === n && i) {
        i.textContent = "❌ " + (o?.error || "设置失败");
        i.className = "meta err";
      }
    } catch (o) {
      if (activeSessionDrawerKey === n && i) {
        i.textContent = "❌ " + (o?.message ?? o);
        i.className = "meta err";
      }
    } finally {
      this.disabled = false;
    }
  });
}
bindSessionHintSelectChange("sdParticipationHintSelect", "participationHintEnabled", "参与度劝退");
bindSessionHintSelectChange("sdProactiveHintSelect", "proactiveHintEnabled", "积极性潜水引导");
document.getElementById("sdInitPromptSave")?.addEventListener("click", async function() {
  const e = activeSessionDrawerKey;
  const t = document.getElementById("sdInitPromptText");
  const s = document.getElementById("sdInitPromptMsg");
  if (!e || !t)
    return;
  this.disabled = true;
  try {
    const n = t.value;
    const i = await api("/api/socialV2/initial-prompt", "POST", { key: e, text: n });
    if (activeSessionDrawerKey === e && s) {
      s.textContent = i.ok ? i.deleted ? "✅ 已清空" : `✅ 已保存 (${i.chars} 字)` : "❌ " + (i.error || "保存失败");
      s.className = "meta " + (i.ok ? "ok" : "err");
    }
    if (i.ok)
      showConsoleToast(i.deleted ? "已清空初始提示词" : "✅ 初始提示词已保存");
  } finally {
    this.disabled = false;
  }
});
document.getElementById("sdInitPromptClear")?.addEventListener("click", async function() {
  const e = activeSessionDrawerKey;
  const t = document.getElementById("sdInitPromptText");
  const s = document.getElementById("sdInitPromptMsg");
  if (!e || !t)
    return;
  if (!await uiConfirm(`确定清空 ${e} 的初始提示词？`))
    return;
  this.disabled = true;
  try {
    const n = await api("/api/socialV2/initial-prompt", "POST", { key: e, delete: true });
    if (n.ok) {
      if (activeSessionDrawerKey === e) {
        t.value = "";
        if (s) {
          s.textContent = "✅ 已清空";
          s.className = "meta ok";
        }
      }
      showConsoleToast("已清空初始提示词");
    } else if (activeSessionDrawerKey === e && s) {
      s.textContent = "❌ " + (n.error || "清空失败");
      s.className = "meta err";
    }
  } finally {
    this.disabled = false;
  }
});
document.getElementById("roleSet").addEventListener("click", async () => {
  await applyActiveRole(document.getElementById("roleInput").value.trim());
});
document.getElementById("roleClear").addEventListener("click", async () => {
  await applyActiveRole(null);
});
