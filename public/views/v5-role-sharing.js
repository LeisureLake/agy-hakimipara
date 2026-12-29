let lastShareAuditCache = null;
function buildSharePatchMetaFromQuickBar() {
  const e = collectQuickMetaInputsClient();
  const n = {};
  for (const [t, o] of Object.entries(e)) {
    if (o)
      n[t] = o;
  }
  return n;
}
function renderRoleShareAuditResult(e) {
  lastShareAuditCache = e || null;
  const n = document.getElementById("roleShareAuditSummary");
  const t = document.getElementById("roleShareAuditList");
  if (!n || !t)
    return;
  t.replaceChildren();
  if (!e) {
    n.textContent = "尚未执行自检";
    n.className = "meta u-mt-4";
    return;
  }
  const o = Array.isArray(e.blockers) ? e.blockers : [];
  const a = Array.isArray(e.warnings) ? e.warnings : [];
  if (o.length > 0) {
    n.textContent = `检出 ${o.length} 项高危隐私或密钥风险（勾选「自动脱敏」或手动清理后再公开分享）`;
    n.className = "meta err u-mt-4";
  } else if (e.readyForPr) {
    n.textContent = `自检通过（slug: ${e.slug}）：未发现隐私泄露，且作者署名、协议与素材来源齐全，可直接复制分享或下载投稿包`;
    n.className = "meta ok u-mt-4";
  } else {
    n.textContent = `隐私扫描通过（slug: ${e.slug}），另有 ${a.length} 项投稿建议可按需在上方元数据快捷栏补充`;
    n.className = "meta u-mt-4";
  }
  for (const s of o) {
    const r = document.createElement("div");
    r.className = "soul-audit-item is-blocker";
    r.innerHTML = `<span class="pill">阻断项</span><span>${esc(s.message)}</span>`;
    t.appendChild(r);
  }
  for (const s of a) {
    const r = document.createElement("div");
    r.className = "soul-audit-item" + (s.severity === "info" ? "" : " is-warn");
    r.innerHTML = `<span class="pill ${s.severity === "info" ? "g" : ""}">${s.severity === "info" ? "已脱敏" : "提示"}</span><span>${esc(s.message)}</span>`;
    t.appendChild(r);
  }
}
async function runRoleShareInspect() {
  const e = document.getElementById("newRoleName")?.value?.trim() || roleEditorState.name || "未命名角色";
  const n = document.getElementById("newRoleContent")?.value || "";
  if (!n.trim()) {
    showConsoleToast("编辑器中还没有角色卡内容");
    return null;
  }
  const t = Boolean(document.getElementById("roleShareAutoRedactChk")?.checked);
  const o = await api("/api/roles/share-inspect", "POST", {
    name: e,
    content: n,
    patchMeta: buildSharePatchMetaFromQuickBar(),
    autoRedact: t
  });
  if (!o?.ok) {
    showConsoleToast(o?.error || "隐私自检失败");
    return null;
  }
  renderRoleShareAuditResult(o);
  return o;
}
document.getElementById("roleOpenShareBtn")?.addEventListener("click", () => {
  const e = document.getElementById("roleShareDrawerBox");
  if (!e)
    return;
  e.hidden = !e.hidden;
  if (!e.hidden) {
    e.scrollIntoView({ behavior: "smooth", block: "nearest" });
    void runRoleShareInspect();
  }
});
document.getElementById("roleCloseShareBoxBtn")?.addEventListener("click", () => {
  const e = document.getElementById("roleShareDrawerBox");
  if (e)
    e.hidden = true;
});
document.getElementById("roleShareInspectBtn")?.addEventListener("click", () => {
  void runRoleShareInspect();
});
document.getElementById("roleShareAutoRedactChk")?.addEventListener("change", () => {
  void runRoleShareInspect();
});
document.getElementById("roleCopyShareMdBtn")?.addEventListener("click", async () => {
  const e = await runRoleShareInspect();
  if (!e)
    return;
  if (e.blockers?.length > 0) {
    const n = await uiConfirm(`当前卡片仍存在 ${e.blockers.length} 项隐私/密钥风险，确定仍要复制 Markdown 吗？`);
    if (!n)
      return;
  }
  try {
    await navigator.clipboard.writeText(e.shareMarkdown || "");
    showConsoleToast(`已复制「${e.displayName}」纯净分享 Markdown`);
  } catch {
    showConsoleToast("复制到剪贴板失败");
  }
});
document.getElementById("roleExportPackZipBtn")?.addEventListener("click", async function() {
  const e = document.getElementById("newRoleName")?.value?.trim() || roleEditorState.name || "未命名角色";
  const n = document.getElementById("newRoleContent")?.value || "";
  if (!n.trim()) {
    showConsoleToast("请先填写或载入角色卡内容");
    return;
  }
  const t = document.getElementById("roleShareLangSelect")?.value || "zh-CN";
  const o = document.getElementById("roleShareCategorySelect")?.value || "companion";
  const a = document.getElementById("roleShareGithubInput")?.value?.trim() || "";
  const s = Boolean(document.getElementById("roleShareAutoRedactChk")?.checked);
  this.disabled = true;
  try {
    const r = await api("/api/roles/export-submission-pack", "POST", {
      name: e,
      content: n,
      lang: t,
      category: o,
      githubHandle: a,
      patchMeta: buildSharePatchMetaFromQuickBar(),
      autoRedact: s
    });
    if (r?.audit)
      renderRoleShareAuditResult(r.audit);
    if (!r?.ok) {
      showConsoleToast(r?.error || "导出投稿包失败");
      return;
    }
    const m = atob(r.zipBase64);
    const u = new Uint8Array(m.length);
    for (let i = 0; i < m.length; i += 1)
      u[i] = m.charCodeAt(i);
    const d = new Blob([u], { type: "application/zip" });
    const l = URL.createObjectURL(d);
    const c = document.createElement("a");
    c.href = l;
    c.download = r.fileName || `agy-soul-card-${r.slug}.zip`;
    document.body.appendChild(c);
    c.click();
    c.remove();
    setTimeout(() => URL.revokeObjectURL(l), 3e3);
    showConsoleToast(`已导出投稿包 ${r.fileName}（含 ${r.files?.length || 3} 个标准文件）`);
  } catch (r) {
    showConsoleToast("导出失败：" + (r?.message ?? r));
  } finally {
    this.disabled = false;
  }
});
function clearRoleBondDiaryView(e = "") {
  const n = document.getElementById("roleBondDiaryCount");
  const t = document.getElementById("roleDiaryList");
  const o = document.getElementById("roleBondStatusMsg");
  const a = document.getElementById("roleBondNicknameInput");
  const s = document.getElementById("roleBondImpressionInput");
  if (n)
    n.textContent = "";
  if (a)
    a.value = "";
  if (s)
    s.value = "";
  if (o)
    o.textContent = "选择或保存角色后即可查看/编辑专属羁绊手账";
  if (t)
    t.innerHTML = `<span class="meta">${esc(e || "暂无专属手账")}</span>`;
}
function renderRoleDiaryListDom(e, n = []) {
  const t = document.getElementById("roleDiaryList");
  const o = document.getElementById("roleBondDiaryCount");
  if (!t)
    return;
  const a = Array.isArray(n) ? n : [];
  if (o)
    o.textContent = a.length ? `（${a.length} 篇手账）` : "（暂无手账）";
  if (!a.length) {
    t.innerHTML = `<span class="meta">「${esc(e)}」还没有写下与该伙伴的第一人称手账；可在上方手动记一笔，或在聊天满 10 轮后由角色自动记录。</span>`;
    return;
  }
  const s = typeof document.createDocumentFragment === "function" ? document.createDocumentFragment() : t;
  if (s === t)
    t.replaceChildren();
  for (const r of a) {
    const m = document.createElement("div");
    m.className = "sm-entry-item";
    const u = document.createElement("div");
    u.style.flex = "1";
    u.style.minWidth = "200px";
    const d = r.createdAt ? new Date(r.createdAt).toLocaleString("zh-CN", { hour12: false }) : "";
    const l = r.source === "console" ? "控制台手记" : r.source === "cli" ? "IDE 共创手记" : "对话自发手记";
    const c = document.createElement("div");
    c.className = "row";
    c.style.gap = "6px";
    c.style.marginBottom = "3px";
    c.innerHTML = `<span class="pill">${esc(l)}</span>${r.mood ? `<span class="pill b">${esc(r.mood)}</span>` : ""}<span class="meta">${esc(d)}</span>`;
    const i = document.createElement("div");
    i.style.fontSize = "12.5px";
    i.style.color = "var(--text)";
    i.textContent = r.entry || "";
    u.append(c, i);
    const p = document.createElement("button");
    p.type = "button";
    p.className = "small is-subtle-danger";
    p.textContent = "移除";
    p.addEventListener("click", async () => {
      const h = document.getElementById("roleBondPeerSelect")?.value || "owner";
      const y = await api("/api/roles/bond-diary", "POST", {
        action: "delete_diary",
        name: e,
        peerKey: h,
        id: r.id
      });
      if (!y?.ok) {
        showConsoleToast(y?.error || "移除手账失败");
        return;
      }
      renderRoleDiaryListDom(e, y.diaries || []);
      showConsoleToast("已移除该条手账");
    });
    m.append(u, p);
    s.appendChild(m);
  }
  if (s !== t) {
    withPreservedScroll(t, () => {
      t.replaceChildren(s);
    });
  }
}
async function loadRoleBondDiary(e, n = roleEditReqSeq, t = "") {
  if (!e)
    return;
  const o = document.getElementById("roleBondPeerSelect");
  const a = t || o?.value || "owner";
  try {
    const s = await api(`/api/roles/bond-diary?name=${encodeURIComponent(e)}&peerKey=${encodeURIComponent(a)}`);
    if (n !== roleEditReqSeq || roleEditorState.mode === "edit" && roleEditorState.name !== e)
      return;
    if (!s?.ok) {
      clearRoleBondDiaryView(s?.error || "读取羁绊手账失败");
      return;
    }
    if (o) {
      const d = /* @__PURE__ */ new Map([["owner", "主人（QQ / 微信 / 桌宠互通）"]]);
      for (const l of Array.isArray(s.bonds) ? s.bonds : []) {
        if (l?.peerKey && !d.has(l.peerKey)) {
          d.set(l.peerKey, l.peerName ? `${l.peerName} (${l.peerKey})` : l.peerKey);
        }
      }
      o.replaceChildren();
      for (const [l, c] of d.entries()) {
        const i = document.createElement("option");
        i.value = l;
        i.textContent = c;
        o.appendChild(i);
      }
      o.value = d.has(a) ? a : "owner";
    }
    const r = document.getElementById("roleBondNicknameInput");
    const m = document.getElementById("roleBondImpressionInput");
    const u = document.getElementById("roleBondStatusMsg");
    if (r)
      r.value = s.bond?.sharedNickname || "";
    if (m)
      m.value = s.bond?.impression || "";
    if (u) {
      const d = Number(s.bond?.turnCount) || 0;
      u.textContent = d > 0 ? `已以「${e}」身份与该伙伴互动 ${d} 轮` : `「${e}」与该伙伴的独立羁绊档案已就绪`;
    }
    renderRoleDiaryListDom(e, s.diaries || []);
  } catch {
    clearRoleBondDiaryView("读取专属羁绊手账失败");
  }
}
document.getElementById("roleBondPeerSelect")?.addEventListener("change", function() {
  const e = roleEditorState.mode === "edit" && roleEditorState.name ? roleEditorState.name : "";
  if (e)
    void loadRoleBondDiary(e, roleEditReqSeq, this.value);
});
document.getElementById("roleBondSaveBtn")?.addEventListener("click", async function() {
  const e = roleEditorState.mode === "edit" && roleEditorState.name ? roleEditorState.name : document.getElementById("newRoleName")?.value?.trim() || "";
  if (!e || !roleCache.some((a) => a.name === e)) {
    showConsoleToast("请先保存当前角色卡，再记录专属羁绊印象");
    return;
  }
  const n = document.getElementById("roleBondPeerSelect")?.value || "owner";
  const t = document.getElementById("roleBondNicknameInput")?.value?.trim() || "";
  const o = document.getElementById("roleBondImpressionInput")?.value?.trim() || "";
  this.disabled = true;
  try {
    const a = await api("/api/roles/bond-diary", "POST", {
      action: "save_bond",
      name: e,
      peerKey: n,
      sharedNickname: t,
      impression: o
    });
    if (!a?.ok) {
      showConsoleToast(a?.error || "保存羁绊印象失败");
      return;
    }
    const s = document.getElementById("roleBondStatusMsg");
    if (s)
      s.textContent = "已保存该角色的专属羁绊印象（下轮对话自动生效）";
    showConsoleToast(`已保存「${e}」的专属羁绊印象`);
  } finally {
    this.disabled = false;
  }
});
document.getElementById("roleDiaryAddBtn")?.addEventListener("click", async function() {
  const e = roleEditorState.mode === "edit" && roleEditorState.name ? roleEditorState.name : document.getElementById("newRoleName")?.value?.trim() || "";
  if (!e || !roleCache.some((a) => a.name === e)) {
    showConsoleToast("请先保存当前角色卡，再添加专属手账");
    return;
  }
  const n = document.getElementById("roleDiaryEntryInput");
  const t = n?.value?.trim() || "";
  if (!t) {
    showConsoleToast("请先输入第一人称手账内容");
    return;
  }
  const o = document.getElementById("roleBondPeerSelect")?.value || "owner";
  this.disabled = true;
  try {
    const a = await api("/api/roles/bond-diary", "POST", {
      action: "add_diary",
      name: e,
      peerKey: o,
      entry: t
    });
    if (!a?.ok) {
      showConsoleToast(a?.error || "添加手账失败");
      return;
    }
    if (n)
      n.value = "";
    renderRoleDiaryListDom(e, a.diaries || []);
    showConsoleToast(`已为「${e}」记下一笔专属手账`);
  } finally {
    this.disabled = false;
  }
});
let simPromptOriginal = "";
let simPromptPreset = "qq-chat-v2";
function setSimMsg(e, n) {
  const t = document.getElementById("simPromptMsg");
  t.textContent = e;
  t.className = n === void 0 ? "meta" : n ? "meta ok" : "meta err";
}
function setSimEditing(e) {
  const n = document.getElementById("simPromptText");
  n.readOnly = !e;
  n.classList.toggle("editing", e);
  document.getElementById("simPromptEdit").disabled = e;
  document.getElementById("simPromptSave").disabled = !e;
  document.getElementById("simPromptCancel").disabled = !e;
}
let simPromptReqSeq = 0;
async function refreshSimPrompt() {
  const e = document.getElementById("simPromptPreset").value || "qq-chat-v2";
  simPromptPreset = e;
  const n = ++simPromptReqSeq;
  setSimMsg("读取中…");
  try {
    const t = await api("/api/preset/sim-prompt?preset=" + encodeURIComponent(e));
    if (n !== simPromptReqSeq || (document.getElementById("simPromptPreset")?.value || "qq-chat-v2") !== e)
      return;
    const o = document.getElementById("simPromptText");
    if (!t.ok) {
      o.value = "";
      setSimMsg(t.error || "读取失败", false);
      document.getElementById("simPromptStatus").textContent = "不可用";
      return;
    }
    simPromptOriginal = t.content;
    o.value = t.content;
    setSimEditing(false);
    setSimMsg("");
    const a = t.status || {};
    document.getElementById("simPromptStatus").textContent = `${a.label || simPromptPreset} · ${t.chars} 字符${a.installed ? " · 已同步生效" : " · 待同步"}`;
    document.getElementById("simPromptWarnings").textContent = (t.warnings || []).length ? "⚠️ " + t.warnings.join("；") : "";
    document.getElementById("simPromptRestart").textContent = "改动保存后自动同步至隔离工作区提示词；新建会话立即采用新版，正在进行的 QQ 会话重置上下文后即可生效。";
  } catch (t) {
    setSimMsg("读取失败：" + (t?.message ?? t), false);
  }
}
