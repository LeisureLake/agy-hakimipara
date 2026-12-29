async function saveRemoteTaskConfig({ fromToggle: n = false } = {}) {
  const t = slangNode("rtEnabled");
  if (!t)
    return;
  const e = slangNode("rtSaveMsg");
  if (e) {
    e.textContent = n ? t.checked ? "正在开启并热挂载 MCP…" : "正在物理断电并卸载 MCP…" : "保存中…";
    e.className = "meta";
  }
  const s = {
    enabled: t.checked,
    model: slangNode("rtModel")?.value || "pro",
    extraAllowedIds: (slangNode("rtExtraAllowedIds")?.value || "").trim(),
    ackText: (slangNode("rtAckText")?.value || "").trim(),
    allowWechat: slangNode("rtAllowWechat")?.checked === true,
    streamFirstBubble: slangNode("rtStreamFirstBubble")?.checked !== false,
    bootPrewarm: slangNode("rtBootPrewarm")?.checked !== false
  };
  const r = await api("/api/remote-task/config", "POST", s);
  if (e) {
    if (r.ok) {
      e.textContent = r.config?.enabled ? `✅ 已开启远程派活${r.mcpRefreshed ? "（客户端 MCP 已热挂载）" : ""}` : `✅ 已物理关闭并断电清理${r.mcpRefreshed ? "（客户端 MCP 已热卸载）" : ""}`;
      e.className = "meta ok";
    } else {
      e.textContent = "❌ " + (r.error || "保存失败");
      e.className = "meta err";
    }
  }
  if (r.ok) {
    renderRemoteTaskStatus(r.config, r.status || {});
  }
}
slangNode("rtEnabled")?.addEventListener("change", () => {
  void saveRemoteTaskConfig({ fromToggle: true });
});
slangNode("rtSaveBtn")?.addEventListener("click", () => {
  void saveRemoteTaskConfig({ fromToggle: false });
});
slangNode("rtRefreshBtn")?.addEventListener("click", () => {
  void loadRemoteTaskPanel({ fillForm: false });
});
slangNode("rtPrewarmBtn")?.addEventListener("click", async () => {
  const n = slangNode("rtSaveMsg");
  if (n) {
    n.textContent = "正在预热备用任务会话…";
    n.className = "meta";
  }
  const t = slangNode("rtModel")?.value || "pro";
  const e = await api("/api/remote-task/prewarm", "POST", { model: t });
  if (n) {
    n.textContent = e.ok ? `🔥 预热就绪 (${e.cascadeId?.slice(0, 12) || t})` : "⚠️ " + (e.error || "未检测到运行中的桌面客户端 LS");
    n.className = e.ok ? "meta ok" : "meta err";
  }
  void loadRemoteTaskPanel({ fillForm: false });
});
let __jrCachedItems = [];
let __jrCachedConfig = null;
function formatJrTime(n) {
  const t = Number(n) || 0;
  if (!t)
    return "—";
  try {
    return new Date(t).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    });
  } catch {
    return "—";
  }
}
function renderJoinRequestsBadge(n, t = {}) {
  const e = slangNode("jrStatusBadge");
  const s = slangNode("jrConfigBody");
  const r = slangNode("jrSyncBtn");
  if (!e)
    return;
  const o = n?.enabled === true;
  if (s)
    s.style.opacity = o ? "1" : "0.64";
  if (r)
    r.disabled = !o;
  const i = Number(t?.pending) || 0;
  if (!o) {
    e.textContent = "物理已断电 · 0 拦截";
    e.className = "pill b";
  } else if (i > 0) {
    e.textContent = `待审批 ${i} 条`;
    e.className = "pill r";
  } else {
    e.textContent = `监听就绪 · 已处理 ${(Number(t?.approved) || 0) + (Number(t?.rejected) || 0)}`;
    e.className = "pill g";
  }
}
function renderJoinRequestsTable(n = [], t = false) {
  const e = slangNode("jrListContainer");
  if (!e)
    return;
  __jrCachedItems = Array.isArray(n) ? n : [];
  if (!t && __jrCachedItems.length === 0) {
    e.textContent = "当前处于物理关闭状态（OneBot request 事件零拦截，无后台轮询开销）。";
    return;
  }
  if (__jrCachedItems.length === 0) {
    e.textContent = "当前筛选条件下暂无入群 / 邀群 / 好友验证申请。";
    return;
  }
  const s = {
    group_add: ["加群", "pill b"],
    group_invite: ["邀群", "pill"],
    friend_add: ["好友", "pill g"]
  };
  const r = {
    pending: ["待审批", "pill b"],
    processing: ["处理中", "pill"],
    approved: ["已同意", "pill g"],
    rejected: ["已拒绝", "pill r"],
    failed: ["失败可重试", "pill r"],
    expired: ["已失效", "pill"]
  };
  const o = {
    auto_rule: "规则自动",
    console: "控制台",
    console_batch: "控制台批量",
    owner_cmd: "私聊指令",
    external: "手机端收敛",
    sync: "离线同步"
  };
  const i = __jrCachedItems.map((a) => {
    const [l, d] = s[a.reqKind] || [a.reqKind, "pill"];
    const [c, u] = r[a.status] || [a.status, "pill"];
    const f = a.reqKind === "friend_add" ? "添加机器人为好友" : `${a.groupName ? `${esc(a.groupName)} ` : ""}(${esc(a.groupId || "—")})`;
    const m = a.qqLevel ?? a.userLevel;
    const v = Number(m) > 0 ? ` <span class="meta">Lv.${Number(m)}</span>` : "";
    const p = a.invitorId || a.inviterId || "";
    const N = p ? `<div class="meta">邀请人: <code>${esc(p)}</code></div>` : "";
    const g = a.rejectReason || a.friendRemark || a.errorMsg || "";
    const j = a.decisionSource || g ? `<div class="meta">${esc(o[a.decisionSource] || a.decisionSource || "")}${g ? `${a.decisionSource ? " · " : ""}${esc(g)}` : ""}</div>` : "";
    const k = a.status === "pending" || a.status === "failed" ? `<div class="row" style="gap:5px;flex-wrap:nowrap"><button type="button" class="small primary" data-jr-approve="${Number(a.id)}" ${t ? "" : "disabled"}>同意</button><button type="button" class="small is-subtle-danger" data-jr-reject="${Number(a.id)}" ${t ? "" : "disabled"}>拒绝</button></div>` : '<span class="meta">—</span>';
    return `<tr><td style="white-space:nowrap"><b>#${esc(a.shortCode || `J${a.id}`)}</b><div class="meta">${esc(formatJrTime(a.createdAt))}</div></td><td style="white-space:nowrap"><span class="${d}">${esc(l)}</span></td><td><b>${esc(a.userName || a.nickname || a.userId)}</b>${v}<div class="meta"><code>${esc(a.userId)}</code></div>${N}</td><td>${f}</td><td style="max-width:280px;white-space:pre-wrap;word-break:break-word">${a.comment ? esc(a.comment) : '<span class="meta">（无验证留言）</span>'}</td><td style="white-space:nowrap"><span class="${u}">${esc(c)}</span>${j}</td><td style="white-space:nowrap">${k}</td></tr>`;
  }).join("");
  e.innerHTML = `<table class="table"><thead><tr><th>编号 / 时间</th><th>类型</th><th>申请人</th><th>目标群 / 好友</th><th>验证留言（纯文本隔离）</th><th>状态</th><th>操作</th></tr></thead><tbody>${i}</tbody></table>`;
  e.querySelectorAll("[data-jr-approve]").forEach((a) => {
    a.addEventListener("click", async () => {
      const l = Number(a.getAttribute("data-jr-approve"));
      if (!l)
        return;
      a.disabled = true;
      const d = await api("/api/join-requests/decide", "POST", { id: l, approve: true });
      const c = slangNode("jrSaveMsg");
      if (c) {
        c.textContent = d.ok ? `✅ 已同意 #J${l}` : "⚠️ " + (d.error || "操作失败");
        c.className = d.ok ? "meta ok" : "meta err";
      }
      void loadJoinRequestsList();
    });
  });
  e.querySelectorAll("[data-jr-reject]").forEach((a) => {
    a.addEventListener("click", async () => {
      const l = Number(a.getAttribute("data-jr-reject"));
      if (!l)
        return;
      const d = slangNode("jrDefaultRejectReason")?.value?.trim() || "";
      a.disabled = true;
      const c = await api("/api/join-requests/decide", "POST", { id: l, approve: false, reason: d });
      const u = slangNode("jrSaveMsg");
      if (u) {
        u.textContent = c.ok ? `❌ 已拒绝 #J${l}` : "⚠️ " + (c.error || "操作失败");
        u.className = c.ok ? "meta ok" : "meta err";
      }
      void loadJoinRequestsList();
    });
  });
}
async function loadJoinRequestsList() {
  if (!slangNode("jrListContainer"))
    return;
  try {
    const n = new URLSearchParams({ limit: "50" });
    const t = slangNode("jrFilterStatus")?.value ?? "pending";
    const e = slangNode("jrFilterKind")?.value ?? "";
    const s = slangNode("jrFilterSearch")?.value?.trim() ?? "";
    if (t)
      n.set("status", t);
    if (e)
      n.set("reqKind", e);
    if (s)
      n.set("q", s);
    const r = await api(`/api/join-requests/list?${n.toString()}`);
    if (!r || !r.ok)
      return;
    renderJoinRequestsBadge(__jrCachedConfig || { enabled: r.enabled }, r.counts || {});
    renderJoinRequestsTable(r.items || [], Boolean(r.enabled));
  } catch {
    globalThis.noteFallback?.("slang-security:lookup:loadJoinRequestsList.URLSearchParams");
  }
}
async function loadJoinRequestsPanel({ fillForm: n = true } = {}) {
  const t = slangNode("jrEnabled");
  if (!t)
    return;
  try {
    const e = await api("/api/join-requests/config");
    if (e && e.ok) {
      const s = e.config || {};
      __jrCachedConfig = s;
      if (n) {
        t.checked = s.enabled === true;
        const r = (a, l) => {
          const d = slangNode(a);
          if (d)
            d.value = l;
        };
        r("jrGroupMode", s.groupMode || "manual");
        r("jrInviteMode", s.inviteMode || "manual");
        r("jrFriendMode", s.friendMode || "manual");
        r("jrMinQqLevel", String(s.minQqLevel ?? 0));
        r("jrApproveKeywords", Array.isArray(s.approveKeywords) ? s.approveKeywords.join(", ") : "");
        r("jrRejectKeywords", Array.isArray(s.rejectKeywords) ? s.rejectKeywords.join(", ") : "");
        r("jrDefaultRejectReason", s.defaultRejectReason || "");
        r("jrFriendRemarkTemplate", s.friendRemarkTemplate || "");
        const o = slangNode("jrNotifyOwner");
        if (o)
          o.checked = s.notifyOwnerDm !== false;
        const i = slangNode("jrSyncOnConnect");
        if (i)
          i.checked = s.syncOnConnect !== false;
      }
      renderJoinRequestsBadge(s, e.counts || {});
    }
    await loadJoinRequestsList();
  } catch {
    globalThis.noteFallback?.("slang-security:lookup:loadJoinRequestsPanel.loadJoinRequestsList");
  }
}
window.loadJoinRequestsPanel = loadJoinRequestsPanel;
async function saveJoinRequestsConfig({ fromToggle: n = false } = {}) {
  const t = slangNode("jrEnabled");
  if (!t)
    return;
  const e = slangNode("jrSaveMsg");
  if (e) {
    e.textContent = n ? t.checked ? "正在开启审批监控…" : "正在物理关闭审批监控…" : "保存中…";
    e.className = "meta";
  }
  const s = (i) => (slangNode(i)?.value || "").split(/[,，\n]+/).map((a) => a.trim()).filter(Boolean);
  const r = {
    enabled: t.checked,
    groupMode: slangNode("jrGroupMode")?.value || "manual",
    inviteMode: slangNode("jrInviteMode")?.value || "manual",
    friendMode: slangNode("jrFriendMode")?.value || "manual",
    minQqLevel: Math.max(0, Number(slangNode("jrMinQqLevel")?.value) || 0),
    approveKeywords: s("jrApproveKeywords"),
    rejectKeywords: s("jrRejectKeywords"),
    defaultRejectReason: (slangNode("jrDefaultRejectReason")?.value || "").trim(),
    friendRemarkTemplate: (slangNode("jrFriendRemarkTemplate")?.value || "").trim(),
    notifyOwnerDm: slangNode("jrNotifyOwner")?.checked !== false,
    syncOnConnect: slangNode("jrSyncOnConnect")?.checked !== false
  };
  const o = await api("/api/join-requests/config", "POST", r);
  if (e) {
    e.textContent = o.ok ? o.config?.enabled ? "✅ 已开启入群与好友审批监控" : "✅ 已物理关闭入群与好友审批监控" : "❌ " + (o.error || "保存失败");
    e.className = o.ok ? "meta ok" : "meta err";
  }
  if (o.ok) {
    __jrCachedConfig = o.config;
    renderJoinRequestsBadge(o.config, o.counts || {});
    void loadJoinRequestsList();
  }
}
slangNode("jrEnabled")?.addEventListener("change", () => {
  void saveJoinRequestsConfig({ fromToggle: true });
});
slangNode("jrSaveBtn")?.addEventListener("click", () => {
  void saveJoinRequestsConfig({ fromToggle: false });
});
slangNode("jrRefreshBtn")?.addEventListener("click", () => {
  void loadJoinRequestsList();
});
slangNode("jrSyncBtn")?.addEventListener("click", async () => {
  const n = slangNode("jrSaveMsg");
  if (n) {
    n.textContent = "正在向 OneBot 拉取离线系统申请…";
    n.className = "meta";
  }
  const t = await api("/api/join-requests/sync", "POST", {});
  if (n) {
    n.textContent = t.ok ? `🔄 对账完成：拉取 ${t.pulled ?? 0} 条，新增入库 ${t.added ?? 0} 条` : "⚠️ " + (t.error || "同步失败");
    n.className = t.ok ? "meta ok" : "meta err";
  }
  void loadJoinRequestsList();
});
slangNode("jrFilterStatus")?.addEventListener("change", () => void loadJoinRequestsList());
slangNode("jrFilterKind")?.addEventListener("change", () => void loadJoinRequestsList());
slangNode("jrFilterSearch")?.addEventListener("input", () => void loadJoinRequestsList());
slangNode("jrBatchApproveBtn")?.addEventListener("click", async () => {
  const n = __jrCachedItems.filter((s) => s.status === "pending").map((s) => s.id);
  if (!n.length) {
    uiAlert("当前列表中没有待审批的申请");
    return;
  }
  if (!await uiConfirm(`确定批量同意当前列表中的 ${n.length} 条待审申请吗？`))
    return;
  const t = await api("/api/join-requests/batch", "POST", { ids: n, approve: true });
  const e = slangNode("jrSaveMsg");
  if (e) {
    e.textContent = t.ok ? `✅ 批量同意完成：成功 ${t.succeeded}/${t.total}` : "❌ " + (t.error || "批量操作失败");
    e.className = t.ok ? "meta ok" : "meta err";
  }
  void loadJoinRequestsList();
});
slangNode("jrBatchRejectBtn")?.addEventListener("click", async () => {
  const n = __jrCachedItems.filter((r) => r.status === "pending").map((r) => r.id);
  if (!n.length) {
    uiAlert("当前列表中没有待审批的申请");
    return;
  }
  if (!await uiConfirm(`确定批量拒绝当前列表中的 ${n.length} 条待审申请吗？`))
    return;
  const t = slangNode("jrDefaultRejectReason")?.value?.trim() || "";
  const e = await api("/api/join-requests/batch", "POST", { ids: n, approve: false, reason: t });
  const s = slangNode("jrSaveMsg");
  if (s) {
    s.textContent = e.ok ? `❌ 批量拒绝完成：成功 ${e.succeeded}/${e.total}` : "❌ " + (e.error || "批量操作失败");
    s.className = e.ok ? "meta ok" : "meta err";
  }
  void loadJoinRequestsList();
});
slangNode("jrClearHandledBtn")?.addEventListener("click", async () => {
  const n = await api("/api/join-requests/clear", "POST", { beforeDays: 0 });
  const t = slangNode("jrSaveMsg");
  if (t && n.ok) {
    t.textContent = `🧹 已清理 ${n.deleted ?? 0} 条已处理历史记录`;
    t.className = "meta ok";
  }
  void loadJoinRequestsList();
});
