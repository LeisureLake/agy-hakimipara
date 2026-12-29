let memIdentityLinksCache = { ownerPair: null, links: [], resolvedLinks: [] };
function renderMemIdentityLinksPanel(e = memIdentityLinksCache) {
  const n = memNode("memIdLinksOwnerBanner");
  const o = memNode("memIdLinksSummaryMeta");
  const a = memNode("memIdLinkList");
  if (!n || !a)
    return;
  const s = e?.ownerPair || {};
  const r = Array.isArray(e?.links) ? e.links : [];
  const l = new Map((Array.isArray(e?.resolvedLinks) ? e.resolvedLinks : []).filter((t) => t && !t.isOwner).map((t) => [t.id, t]));
  if (o) {
    const t = r.filter((m) => m.enabled !== false).length;
    o.textContent = s.dualConfigured ? `主人双端已自动互通 · 自定义绑定 ${t} 组` : `自定义绑定 ${t} 组`;
  }
  if (s.dualConfigured) {
    const t = s.resolvedOwnerWechatUid && s.resolvedOwnerWechatUid !== s.ownerWechatId ? ` -> 会话ID ${s.resolvedOwnerWechatUid}` : "";
    n.textContent = `主人双端已自动绑定互通：QQ ${s.ownerQQ} <-> 微信 ${s.ownerWechatId}${t}（自动共享好感度、人物档案、长期记忆与私密共享账本）。下方可额外绑定同时使用 QQ 与微信的好友或群友，群聊场景依然严格隔离私聊隐私。`;
  } else {
    n.textContent = `提示：在「基础设置」配置管理员 QQ 并在「微信桥接」配置主人微信 ID 后，主人双端将自动互通（当前 QQ: ${s.ownerQQ || "未填"} · 微信: ${s.ownerWechatId || "未填"}）。下方可绑定其他双平台好友或群友。`;
  }
  if (!r.length) {
    a.innerHTML = '<div class="mem-empty-hint">暂无自定义跨平台好友绑定。填写好友的 QQ 号与微信会话 ID（或微信备注）即可合并其好感度、人物画像与长期记忆。</div>';
    return;
  }
  withPreservedScroll(a, () => {
    a.innerHTML = r.map((t) => {
      const m = l.get(t.id);
      const d = m?.wechat || m?.wechatUid || "";
      const c = d && d !== t.wechat ? `${esc(t.wechat)} (已解析 ${esc(d)})` : d ? esc(t.wechat) : `${esc(t.wechat)} (待首次微信会话自动解析)`;
      const i = t.label ? `<b>${esc(t.label)}</b> · ` : "";
      return `<div class="row" data-id-link-row="${esc(t.id)}" style="justify-content:space-between;align-items:center;padding:8px 10px;border-radius:10px;background:var(--surface-2,rgba(128,128,128,0.08));gap:10px;flex-wrap:wrap;font-size:12px"><div style="min-width:200px;flex:1">${i}QQ <code>${esc(t.qq)}</code> &lt;-&gt; 微信 <code>${c}</code></div><div class="row" style="gap:6px;flex:0 0 auto"><button type="button" class="small" data-id-link-edit="${esc(t.id)}">填入编辑</button><button type="button" class="small is-subtle-danger" data-id-link-del="${esc(t.id)}">解除绑定</button></div></div>`;
    }).join("");
  });
}
function renderMemIdentityContactDatalists(e) {
  const n = memNode("memIdLinkQqDatalist");
  const o = memNode("memIdLinkWxDatalist");
  const a = Array.isArray(e?.qq) ? e.qq : [];
  const s = Array.isArray(e?.wechat) ? e.wechat : [];
  if (n) {
    n.innerHTML = a.map((r) => `<option value="${esc(r.id)}">${esc(r.name)} (${esc(r.id)})</option>`).join("");
  }
  if (o) {
    o.innerHTML = s.map((r) => `<option value="${esc(r.id)}">${esc(r.name)} (${esc(r.id)})</option>`).join("");
  }
}
let memIdentityLinksReqSeq = 0;
let memIdentityLinksLastAutoLabel = "";
async function loadMemIdentityLinksPanel() {
  const e = memNode("memIdLinkList");
  if (!e)
    return;
  const n = memNode("memIdLinksOwnerBanner");
  const o = ++memIdentityLinksReqSeq;
  try {
    const a = await api("/api/memory-v2/identity-links");
    if (o !== memIdentityLinksReqSeq) {
      if (a?.ok && a.availableContacts && !memIdentityLinksCache?.availableContacts) {
        memIdentityLinksCache = { ...memIdentityLinksCache || {}, availableContacts: a.availableContacts };
        renderMemIdentityContactDatalists(a.availableContacts);
      }
      return;
    }
    if (!a?.ok) {
      if (n)
        n.textContent = `读取跨平台绑定关系失败：${a?.error || "请稍后重试"}`;
      return;
    }
    memIdentityLinksCache = a;
    renderMemIdentityLinksPanel(a);
    renderMemIdentityContactDatalists(a.availableContacts);
  } catch (a) {
    if (o !== memIdentityLinksReqSeq)
      return;
    if (n)
      n.textContent = `读取跨平台绑定关系失败：${a?.message ?? a}`;
  }
}
memNode("memIdLinkLabelInput")?.addEventListener("input", () => {
  memIdentityLinksLastAutoLabel = "";
});
for (const [e, n] of [
  ["memIdLinkQqInput", "qq"],
  ["memIdLinkWxInput", "wechat"]
]) {
  memNode(e)?.addEventListener("change", (o) => {
    const a = memNode("memIdLinkLabelInput");
    if (!a)
      return;
    const s = a.value.trim();
    if (s && s !== memIdentityLinksLastAutoLabel)
      return;
    const r = String(o.target?.value || "").trim();
    if (!r)
      return;
    const l = memIdentityLinksCache?.availableContacts?.[n] || [];
    const t = l.find((d) => String(d.id) === r);
    const m = String(t?.remark || t?.nick || "").trim();
    if (m) {
      a.value = m;
      memIdentityLinksLastAutoLabel = m;
    }
  });
}
memNode("memIdLinkAddBtn")?.addEventListener("click", async (e) => {
  const n = e.currentTarget;
  const o = memNode("memIdLinkQqInput");
  const a = memNode("memIdLinkWxInput");
  const s = memNode("memIdLinkLabelInput");
  const r = memNode("memIdLinkStatusMsg");
  const l = String(o?.value || "").trim();
  const t = String(a?.value || "").trim();
  const m = String(s?.value || "").trim();
  if (!l || !t) {
    if (r)
      r.textContent = "请同时填写 QQ 号与微信会话 ID / 备注";
    return;
  }
  const d = ++memIdentityLinksReqSeq;
  if (n)
    n.disabled = true;
  try {
    const c = await api("/api/memory-v2/identity-links", "POST", {
      action: "upsert",
      item: { qq: l, wechat: t, label: m, enabled: true }
    });
    if (!c?.ok)
      throw new Error(c?.error || "保存失败");
    if (d === memIdentityLinksReqSeq) {
      memIdentityLinksCache = {
        ...c,
        availableContacts: c.availableContacts || memIdentityLinksCache?.availableContacts
      };
      renderMemIdentityLinksPanel(memIdentityLinksCache);
      if (o)
        o.value = "";
      if (a)
        a.value = "";
      if (s)
        s.value = "";
      memIdentityLinksLastAutoLabel = "";
      if (r)
        r.textContent = "已保存跨平台绑定并完成好感度双向同步";
      if (!memIdentityLinksCache?.availableContacts)
        void loadMemIdentityLinksPanel();
    }
    void refreshSqliteMemoryOverview();
  } catch (c) {
    if (r)
      r.textContent = "保存失败：" + (c?.message ?? c);
  } finally {
    if (n)
      n.disabled = false;
  }
});
memNode("memIdLinkList")?.addEventListener("click", async (e) => {
  const n = e.target.closest("[data-id-link-edit]");
  if (n) {
    const a = n.getAttribute("data-id-link-edit");
    const s = (memIdentityLinksCache.links || []).find((r) => r.id === a);
    if (s) {
      const r = memNode("memIdLinkQqInput");
      const l = memNode("memIdLinkWxInput");
      const t = memNode("memIdLinkLabelInput");
      if (r)
        r.value = s.qq || "";
      if (l)
        l.value = s.wechat || "";
      if (t)
        t.value = s.label || "";
      memIdentityLinksLastAutoLabel = "";
    }
    return;
  }
  const o = e.target.closest("[data-id-link-del]");
  if (o) {
    const a = o.getAttribute("data-id-link-del");
    const s = memNode("memIdLinkStatusMsg");
    const r = ++memIdentityLinksReqSeq;
    o.disabled = true;
    try {
      const l = await api("/api/memory-v2/identity-links", "POST", { action: "delete", id: a });
      if (!l?.ok)
        throw new Error(l?.error || "解除失败");
      if (r === memIdentityLinksReqSeq) {
        memIdentityLinksCache = {
          ...l,
          availableContacts: l.availableContacts || memIdentityLinksCache?.availableContacts
        };
        renderMemIdentityLinksPanel(memIdentityLinksCache);
        if (s)
          s.textContent = "已解除该跨平台绑定";
        if (!memIdentityLinksCache?.availableContacts)
          void loadMemIdentityLinksPanel();
      }
      void refreshSqliteMemoryOverview();
    } catch (l) {
      if (s)
        s.textContent = "解除失败：" + (l?.message ?? l);
    } finally {
      o.disabled = false;
    }
  }
});
let memLinkedGroupsCache = { linkedGroups: [], availableGroups: [] };
function resetMemLinkedGroupsForm() {
  const e = (s, r) => {
    const l = memNode(s);
    if (l)
      l.value = String(r);
  };
  const n = (s, r) => {
    const l = memNode(s);
    if (l)
      l.checked = Boolean(r);
  };
  e("memLgEditId", "");
  e("memLgSourceInput", "");
  e("memLgTargetInput", "");
  e("memLgDirectionSelect", "both");
  e("memLgLabelInput", "");
  e("memLgMaxFactsInput", "3");
  e("memLgMaxCharsInput", "240");
  e("memLgCooldownInput", "30");
  n("memLgShareSlangChk", true);
  n("memLgIncludeRecentChk", false);
  n("memLgInheritLinksChk", true);
  e("memLgNotePrioritySelect", "manual_only");
  e("memLgAliasesInput", "");
  const o = memNode("memLgSaveBtn");
  if (o)
    o.textContent = "保存联动规则";
  const a = memNode("memLgResetBtn");
  if (a)
    a.hidden = true;
}
function renderMemLinkedGroupsPanel(e) {
  const n = memNode("memLgList");
  if (!n)
    return;
  const o = Array.isArray(e?.linkedGroups) ? e.linkedGroups : [];
  const a = Array.isArray(e?.availableGroups) ? e.availableGroups : [];
  const s = Array.isArray(e?.unresolved) ? e.unresolved : [];
  const r = Array.isArray(e?.candidateMatches) ? e.candidateMatches : [];
  const l = new Map(a.map((i) => [i.scope, i.label]));
  const t = memNode("memLgCandidatesBar");
  if (t) {
    if (r.length) {
      t.hidden = false;
      t.innerHTML = "💡 发现双端同名好友候选（点击一键填入别名框）：" + r.slice(0, 6).map((i) => `<button type="button" class="small" style="margin:2px 4px" data-lg-cand-qq="${esc(i.qqUserId)}" data-lg-cand-wx="${esc(i.wxUserId)}" data-lg-cand-name="${esc(i.displayName)}">${esc(i.displayName)} (QQ:${esc(i.qqUserId)})</button>`).join("");
    } else {
      t.hidden = true;
      t.innerHTML = "";
    }
  }
  const m = memNode("memLgGroupScopeDatalist");
  if (m) {
    m.innerHTML = a.map((i) => `<option value="${esc(i.scope)}">${esc(i.label || i.scope)}</option>`).join("");
  }
  const d = memNode("memLinkedGroupsSummaryMeta");
  if (d) {
    const i = o.filter((g) => g.enabled !== false).length;
    d.textContent = o.length ? `已配置 ${o.length} 组（启用 ${i} 组）· 受控互通公开事实与黑话` : "按方向、条数与字符预算受控互通群聊事实与黑话";
  }
  if (!o.length) {
    n.innerHTML = '<div class="meta">当前尚未配置跨平台联动群规则。填写上方两个群聊作用域即可开启群间记忆共享。</div>';
    return;
  }
  const c = (i) => i === "source_to_target" ? "→ (单向)" : i === "target_to_source" ? "← (单向)" : "↔ (双向)";
  n.innerHTML = o.map((i) => {
    const g = l.get(i.sourceScope) || i.sourceScope;
    const p = l.get(i.targetScope) || i.targetScope;
    const L = i.label ? `<span class="pill" style="margin-right:6px">${esc(i.label)}</span>` : "";
    const u = i.enabled !== false ? '<span class="pill" style="margin-right:6px">已启用</span>' : '<span class="pill" style="margin-right:6px;opacity:.65">已暂停</span>';
    const v = Array.isArray(i.memberAliases) ? i.memberAliases.length : 0;
    const b = s.filter((f) => f.ruleId === i.id);
    const k = [
      `最多 ${i.maxPeerFacts ?? 3} 条 / ${i.maxPeerChars ?? 240} 字`,
      `冷却 ${i.peerRepeatCooldownMin ?? 30}m`,
      i.shareSlang !== false ? "黑话互通" : "不传黑话",
      i.includePeerRecent ? "含近期原话" : "",
      i.inheritIdentityLinks !== false ? "继承同人绑定" : "",
      v ? `成员别名 ${v} 项` : "",
      b.length ? `⚠️ 待解析微信ID(${b.map((f) => f.wxUserId).join("/")})` : ""
    ].filter(Boolean).join(" · ");
    return `<div class="row" style="justify-content:space-between;align-items:center;padding:8px 10px;border-radius:10px;background:var(--surface-2,rgba(127,127,127,.08));gap:8px;flex-wrap:wrap;${i.enabled === false ? "opacity:.72" : ""}"><div style="min-width:220px;flex:1"><div>${u}${L}<code>${esc(g)}</code> <b>${c(i.direction)}</b> <code>${esc(p)}</code></div><div class="meta" style="margin-top:3px">${esc(k)}</div></div><div class="row" style="gap:6px;flex:0 0 auto"><button type="button" class="small" data-lg-toggle="${esc(i.id)}">${i.enabled === false ? "启用" : "暂停"}</button><button type="button" class="small" data-lg-edit="${esc(i.id)}">编辑</button><button type="button" class="small is-subtle-danger" data-lg-del="${esc(i.id)}">删除</button></div></div>`;
  }).join("");
}
async function loadMemLinkedGroupsPanel() {
  if (!memNode("memLgList"))
    return;
  try {
    const e = await api("/api/memory-v2/linked-groups");
    if (!e?.ok)
      return;
    memLinkedGroupsCache = e;
    renderMemLinkedGroupsPanel(e);
  } catch {
    globalThis.noteFallback?.("memory-audit-wiki:fallback:loadMemLinkedGroupsPanel.api");
  }
}
memNode("memLinkedGroupsDetails")?.addEventListener("toggle", (e) => {
  if (e.currentTarget?.open)
    void loadMemLinkedGroupsPanel();
});
memNode("memLgResetBtn")?.addEventListener("click", () => {
  resetMemLinkedGroupsForm();
  const e = memNode("memLgStatusMsg");
  if (e)
    e.textContent = "";
});
memNode("memLgSaveBtn")?.addEventListener("click", async () => {
  const e = memNode("memLgStatusMsg");
  const n = String(memNode("memLgEditId")?.value || "").trim();
  const o = String(memNode("memLgSourceInput")?.value || "").trim();
  const a = String(memNode("memLgTargetInput")?.value || "").trim();
  if (!o || !a) {
    if (e)
      e.textContent = "请同时填写源群与目标群作用域";
    return;
  }
  const s = n ? (memLinkedGroupsCache.linkedGroups || []).find((l) => l.id === n) : null;
  const r = {
    ...n ? { id: n } : {},
    enabled: s ? s.enabled !== false : true,
    label: String(memNode("memLgLabelInput")?.value || "").trim(),
    sourceScope: o,
    targetScope: a,
    direction: String(memNode("memLgDirectionSelect")?.value || "both"),
    maxPeerFacts: Number(memNode("memLgMaxFactsInput")?.value) || 3,
    maxPeerChars: Number(memNode("memLgMaxCharsInput")?.value) || 240,
    peerRepeatCooldownMin: Number(memNode("memLgCooldownInput")?.value ?? 30),
    shareSlang: memNode("memLgShareSlangChk")?.checked !== false,
    includePeerRecent: Boolean(memNode("memLgIncludeRecentChk")?.checked),
    inheritIdentityLinks: memNode("memLgInheritLinksChk")?.checked !== false,
    aliasNotePriority: String(memNode("memLgNotePrioritySelect")?.value || "manual_only"),
    memberAliases: parseMemLgAliasesText(memNode("memLgAliasesInput")?.value || "")
  };
  try {
    const l = await api("/api/memory-v2/linked-groups", "POST", { action: "upsert", item: r });
    if (!l?.ok)
      throw new Error(l?.error || "保存失败");
    memLinkedGroupsCache = l;
    renderMemLinkedGroupsPanel(l);
    resetMemLinkedGroupsForm();
    if (e)
      e.textContent = "✅ 联动群记忆共享规则已保存并热生效";
  } catch (l) {
    if (e)
      e.textContent = "保存失败：" + (l?.message ?? l);
  }
});
memNode("memLgList")?.addEventListener("click", async (e) => {
  const n = memNode("memLgStatusMsg");
  const o = e.target.closest("[data-lg-toggle],[data-lg-edit],[data-lg-del]");
  if (!o)
    return;
  const a = o.hasAttribute("data-lg-edit") ? o : null;
  if (a) {
    const t = a.getAttribute("data-lg-edit");
    const m = (memLinkedGroupsCache.linkedGroups || []).find((d) => d.id === t);
    if (m) {
      const d = (p, L) => {
        const u = memNode(p);
        if (u)
          u.value = String(L ?? "");
      };
      const c = (p, L) => {
        const u = memNode(p);
        if (u)
          u.checked = Boolean(L);
      };
      d("memLgEditId", m.id);
      d("memLgSourceInput", m.sourceScope);
      d("memLgTargetInput", m.targetScope);
      d("memLgDirectionSelect", m.direction || "both");
      d("memLgLabelInput", m.label || "");
      d("memLgMaxFactsInput", m.maxPeerFacts ?? 3);
      d("memLgMaxCharsInput", m.maxPeerChars ?? 240);
      d("memLgCooldownInput", m.peerRepeatCooldownMin ?? 30);
      c("memLgShareSlangChk", m.shareSlang !== false);
      c("memLgIncludeRecentChk", Boolean(m.includePeerRecent));
      c("memLgInheritLinksChk", m.inheritIdentityLinks !== false);
      d("memLgNotePrioritySelect", m.aliasNotePriority || "manual_only");
      d("memLgAliasesInput", formatMemLgAliasesText(m.memberAliases));
      const i = memNode("memLgSaveBtn");
      if (i)
        i.textContent = "更新联动规则";
      const g = memNode("memLgResetBtn");
      if (g)
        g.hidden = false;
      if (n)
        n.textContent = "正在编辑规则：" + (m.label || `${m.sourceScope} ↔ ${m.targetScope}`);
    }
    return;
  }
  const s = o.hasAttribute("data-lg-toggle");
  const r = o.getAttribute(s ? "data-lg-toggle" : "data-lg-del");
  const l = s ? "切换失败" : "删除失败";
  try {
    const t = await api("/api/memory-v2/linked-groups", "POST", { action: s ? "toggle" : "delete", id: r });
    if (!t?.ok)
      throw new Error(t?.error || l);
    memLinkedGroupsCache = t;
    renderMemLinkedGroupsPanel(t);
    if (!s && String(memNode("memLgEditId")?.value || "") === r)
      resetMemLinkedGroupsForm();
    if (n)
      n.textContent = s ? "已更新联动规则启用状态" : "已删除该联动群规则";
  } catch (t) {
    if (n)
      n.textContent = l + "：" + (t?.message ?? t);
  }
});
memNode("memLgCandidatesBar")?.addEventListener("click", (e) => {
  const n = e.target.closest("[data-lg-cand-qq]");
  if (!n)
    return;
  const o = memNode("memLgAliasesInput");
  if (!o)
    return;
  const a = `${n.getAttribute("data-lg-cand-qq")},${n.getAttribute("data-lg-cand-wx")},${n.getAttribute("data-lg-cand-name")}`;
  o.value = o.value.trim() ? `${o.value.trim()}
${a}` : a;
});
