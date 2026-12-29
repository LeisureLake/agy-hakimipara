function highlightRoleLineMatchesHtml(e, o) {
  const n = String(e ?? "");
  let t = "";
  let r = 0;
  GEN1_ROLE_MATCH_RE.lastIndex = 0;
  for (const i of n.matchAll(GEN1_ROLE_MATCH_RE)) {
    const s = i.index ?? 0;
    if (s > r)
      t += esc(n.slice(r, s));
    t += `<span class="${o}">${esc(i[0])}</span>`;
    r = s + i[0].length;
  }
  if (r < n.length)
    t += esc(n.slice(r));
  return t;
}
function syncRoleEditorBackdropScroll() {
  const e = document.getElementById("newRoleContent");
  const o = document.getElementById("newRoleBackdrop");
  if (!e || !o)
    return;
  o.scrollTop = e.scrollTop;
  o.scrollLeft = e.scrollLeft;
}
function jumpToRoleEditorLine(e, o) {
  const n = document.getElementById("newRoleContent");
  if (!n)
    return;
  n.focus({ preventScroll: false });
  n.setSelectionRange(e, o);
  const t = n.value.slice(0, e);
  const r = t.split("\n").length - 1;
  const i = parseFloat(getComputedStyle(n).lineHeight) || 21.25;
  n.scrollTop = Math.max(0, r * i - n.clientHeight * 0.35);
  syncRoleEditorBackdropScroll();
}
function renderRoleEditorBackdrop(e) {
  const o = document.getElementById("newRoleBackdrop");
  if (!o)
    return;
  const n = e.lines.map((t) => {
    if (t.status === "frontmatter") {
      return t.line ? `<span class="role-hl-frontmatter">${esc(t.line)}</span>` : "";
    }
    if (t.status === "gen1_directive") {
      return `<span class="role-hl-filtered">${highlightRoleLineMatchesHtml(t.line, "role-hl-match")}</span>`;
    }
    if (t.status === "v1_section") {
      return t.line ? `<span class="role-hl-v1sec">${esc(t.line)}</span>` : "";
    }
    if (t.status === "over_limit") {
      return t.line ? `<span class="role-hl-overlimit">${esc(t.line)}</span>` : "";
    }
    return esc(t.line);
  }).join("\n") + "\n";
  o.innerHTML = n;
  syncRoleEditorBackdropScroll();
}
function renderRoleFilterDetail(e) {
  const o = document.getElementById("roleFilterDetail");
  if (!o)
    return;
  if (!e.filteredLines.length) {
    o.hidden = true;
    o.className = "role-filter-panel";
    o.innerHTML = "";
    return;
  }
  o.hidden = false;
  const n = e.gen1DirectiveCount + e.v1SectionLineCount;
  const t = e.overLimitLineCount > 0;
  o.className = t ? "role-filter-panel" : "role-filter-panel is-info";
  const r = [];
  if (e.v1SectionLineCount)
    r.push(`${e.v1SectionLineCount} 行旧版小节`);
  if (e.gen1DirectiveCount)
    r.push(`${e.gen1DirectiveCount} 行旧版指令`);
  if (e.overLimitLineCount)
    r.push(`${e.overLimitLineCount} 行超出上限被截断`);
  const i = n ? `<button type="button" class="small ${t ? "danger" : "primary"}" id="roleRemoveGen1LinesBtn">🧹 一键清理 ${n} 行旧版遗留内容</button>` : "";
  const s = e.filteredLines.map((c) => {
    let m = "旧版指令（已跳过）";
    let u = "";
    let p = highlightRoleLineMatchesHtml(c.line.trim(), "role-filter-kw");
    if (c.status === "v1_section") {
      m = "旧版小节（已跳过）";
      u = " v1sec";
      p = esc(c.line.trim());
    } else if (c.status === "over_limit") {
      m = "超上限截断";
      u = " overlimit";
      p = esc(c.line.trim());
    }
    return `<button type="button" class="role-filter-item" data-line-start="${c.lineStart}" data-line-end="${c.lineEnd}"><span class="role-filter-lineno">第 ${c.lineNumber} 行</span><span class="role-filter-badge${u}">${m}</span><span class="role-filter-text">${p}</span></button>`;
  }).join("");
  const d = t ? `🔴 存在不生效/被截断内容（${r.join("，")}）——点击任意条目可定位修改` : `💡 检测到旧版遗留配置（${r.join("，")}，运行时已自动忽略）——点击可定位或点右侧一键清理`;
  o.innerHTML = `<div class="role-filter-head"><span>${esc(d)}</span>` + i + `</div><div class="role-filter-list">${s}</div>`;
  o.querySelectorAll(".role-filter-item").forEach((c) => {
    c.addEventListener("click", () => {
      jumpToRoleEditorLine(Number(c.dataset.lineStart) || 0, Number(c.dataset.lineEnd) || 0);
    });
  });
  const l = document.getElementById("roleRemoveGen1LinesBtn");
  if (l) {
    l.addEventListener("click", () => {
      const c = document.getElementById("newRoleContent");
      if (!c)
        return;
      const m = inspectRoleV2FilterClient(c.value, roleInjectMax);
      const u = m.gen1DirectiveCount + m.v1SectionLineCount;
      const p = m.lines.filter((f) => f.status !== "gen1_directive" && f.status !== "v1_section").map((f) => {
        const g = /^(#{1,6})\s+(.*)$/.exec(f.line);
        if (!g)
          return f.line;
        const y = stripRoleHeadingTagsClient(g[2]);
        return y ? `${g[1]} ${y}` : f.line;
      }).join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
      c.value = p;
      updateRoleEditorWarnings();
      setRoleMsg(`🧹 已清理 ${u} 行旧版遗留内容，点击「保存修改」或「保存并设为当前人格」生效`, true);
    });
  }
}
function updateRoleEditorWarnings() {
  const e = document.getElementById("newRoleContent");
  if (!e)
    return;
  const o = inspectRoleV2FilterClient(e.value, roleInjectMax);
  const n = roleEditorWarnings(e.value, o);
  document.getElementById("roleEditorWarnings").textContent = n.length ? "⚠️ " + n.join("；") : "";
  renderRoleEditorBackdrop(o);
  renderRoleFilterDetail(o);
}
let roleEditReqSeq = 0;
async function openRoleForEdit(e, { scrollToEditor: o = false } = {}) {
  const n = ++roleEditReqSeq;
  if (typeof window !== "undefined" && window.HakimiStore)
    window.HakimiStore.set("editingRole", String(e || ""));
  setRoleMsg("读取中…");
  try {
    const t = await api("/api/roles/content?name=" + encodeURIComponent(e));
    if (n !== roleEditReqSeq)
      return;
    if (!t.ok) {
      setRoleMsg(t.error || "读取失败", false);
      return;
    }
    document.getElementById("newRoleName").value = e;
    document.getElementById("newRoleContent").value = t.content;
    const r = document.getElementById("roleInput");
    if (r)
      r.value = e;
    roleEditorState = { mode: "edit", name: e, sha256: t.sha256 || "" };
    renderRoleEditor();
    syncQuickMetaFromEditorText(t.content);
    updateRoleEditorWarnings();
    const i = document.getElementById("roleEditorDetails");
    if (i)
      i.open = true;
    document.querySelectorAll("#roleList .persona-item").forEach((d) => {
      d.classList.toggle("editing", d.dataset.roleName === e);
    });
    setRoleMsg(`已载入「${e}」（${t.chars} 字符），修改后点左侧按钮保存`, true);
    refreshRoleEditorAvatarBar(e);
    refreshRoleTrialSessionBar(e);
    const s = document.getElementById("roleShareDrawerBox");
    if (s && !s.hidden)
      void runRoleShareInspect();
    void loadRoleSnapshots(e, n);
    void loadRoleBondDiary(e, n);
    void loadRoleLorebook(e, n);
    if (o && i) {
      i.scrollIntoView({ behavior: "smooth", block: "nearest" });
      document.getElementById("newRoleContent").focus({ preventScroll: true });
    }
  } catch (t) {
    if (n !== roleEditReqSeq)
      return;
    setRoleMsg("读取失败：" + (t?.message ?? t), false);
  }
}
async function applyActiveRole(e) {
  try {
    const o = await api("/api/role", "POST", { role: e || null });
    if (!o.ok) {
      setRoleMsg("❌ " + (o.error || "切换人格失败"), false);
      showConsoleToast("❌ " + (o.error || "切换人格失败"));
      return false;
    }
    const n = e ? `✅ 已启用人格「${e}」（下一条消息生效）` : "✅ 已停用角色扮演";
    setRoleMsg(n, true);
    showConsoleToast(n);
    await Promise.all([refreshRoles(), refresh()]);
    return true;
  } catch (o) {
    setRoleMsg("❌ " + (o?.message ?? o), false);
    return false;
  }
}
function resetRoleForm() {
  roleEditReqSeq += 1;
  if (typeof window !== "undefined" && window.HakimiStore) {
    window.HakimiStore.set("editingRole", "");
    window.HakimiStore.markDirty("persona", false);
  }
  document.getElementById("newRoleName").value = "";
  document.getElementById("newRoleContent").value = "";
  roleEditorState = { mode: "new", name: "", sha256: "" };
  const e = document.getElementById("roleEditorDetails");
  if (e)
    e.open = true;
  document.querySelectorAll("#roleList .persona-item").forEach((n) => n.classList.remove("editing"));
  renderRoleEditor();
  syncQuickMetaFromEditorText("");
  updateRoleEditorWarnings();
  refreshRoleEditorAvatarBar("");
  refreshRoleTrialSessionBar("");
  const o = document.getElementById("roleShareDrawerBox");
  if (o)
    o.hidden = true;
  clearRoleSnapshotsView("选择编辑某个人格后查看历史版本（每次保存前自动留档，最多保留 20 份）。");
  clearRoleBondDiaryView("选择编辑某个人格后查看专属第一人称手账。");
  clearRoleLorebookView("选择编辑某个人格后查看专属世界书词条。");
  setRoleMsg("已切回新建人格模式");
}
const SNAPSHOT_REASON_LABELS = {
  before_update: "保存前留档",
  before_delete: "删除前留档",
  before_rollback: "回滚前留档",
  before_cocreate: "AI 共创前留档",
  before_cli_edit: "IDE 共创前留档",
  before_force_overwrite: "冲突覆盖前留档",
  before_soul_market_overwrite: "集市重领前留档"
};
function clearRoleSnapshotsView(e = "") {
  const o = document.getElementById("roleSnapshotsCount");
  const n = document.getElementById("roleSnapshotsList");
  if (o)
    o.textContent = "";
  if (n)
    n.innerHTML = `<span class="meta">${esc(e || "暂无历史快照")}</span>`;
}
async function loadRoleSnapshots(e, o = roleEditReqSeq) {
  const n = document.getElementById("roleSnapshotsCount");
  const t = document.getElementById("roleSnapshotsList");
  if (!t || !e)
    return;
  try {
    const r = await api("/api/roles/snapshots?name=" + encodeURIComponent(e));
    if (o !== roleEditReqSeq || roleEditorState.mode === "edit" && roleEditorState.name !== e)
      return;
    if (!r?.ok) {
      clearRoleSnapshotsView("读取历史快照失败");
      return;
    }
    const i = Array.isArray(r.snapshots) ? r.snapshots : [];
    if (n)
      n.textContent = i.length ? `（${i.length} 份）` : "（暂无）";
    if (!i.length) {
      clearRoleSnapshotsView(`「${e}」暂无历史快照；后续每次保存或修改前会自动留档一份。`);
      return;
    }
    t.replaceChildren();
    for (const s of i) {
      const d = document.createElement("div");
      d.className = "sm-entry-item";
      const l = document.createElement("div");
      l.style.flex = "1";
      l.style.minWidth = "200px";
      const c = s.savedAt ? new Date(s.savedAt).toLocaleString("zh-CN", { hour12: false }) : "未知时间";
      const m = SNAPSHOT_REASON_LABELS[s.reason] || s.reason || "留档";
      const u = document.createElement("div");
      u.style.display = "flex";
      u.style.gap = "6px";
      u.style.flexWrap = "wrap";
      u.style.alignItems = "center";
      u.style.marginBottom = "3px";
      u.innerHTML = `<span class="pill b">${esc(m)}</span><span class="meta">${esc(c)} · ${esc(s.chars)} 字符</span>`;
      const p = document.createElement("div");
      p.className = "meta";
      p.textContent = s.preview || "(空)";
      l.append(u, p);
      const f = document.createElement("div");
      f.className = "row";
      f.style.gap = "6px";
      const g = document.createElement("button");
      g.type = "button";
      g.className = "small";
      g.textContent = "预览载入对比";
      g.title = "将该历史快照全文载入编辑器预览，不会立即覆盖磁盘，点保存才正式生效";
      g.addEventListener("click", async () => {
        const E = await api(`/api/roles/snapshot-content?name=${encodeURIComponent(e)}&snapshotId=${encodeURIComponent(s.id)}`);
        if (!E?.ok || !E.snapshot) {
          showConsoleToast(E?.error || "读取历史快照内容失败");
          return;
        }
        const v = document.getElementById("newRoleContent");
        if (v) {
          v.value = E.snapshot.content || "";
          syncQuickMetaFromEditorText(v.value);
          updateRoleEditorWarnings();
          v.focus();
        }
        setRoleMsg(`已载入 ${c} 的历史快照到编辑器预览（尚未覆盖磁盘，点「保存」生效）`, true);
        showConsoleToast("已载入历史快照至编辑器预览");
      });
      const y = document.createElement("button");
      y.type = "button";
      y.className = "small";
      y.textContent = "↩ 恢复此版本";
      y.addEventListener("click", async () => {
        if (!await uiConfirm(`确定将「${e}」回滚至 ${c} 的历史快照（当前版本会先自动备份，且保留现有绑定头像）？`))
          return;
        const E = await api("/api/roles/rollback", "POST", { name: e, snapshotId: s.id });
        if (!E?.ok) {
          showConsoleToast("❌ " + (E?.error || "回滚失败"));
          return;
        }
        if (roleEditorState.mode === "edit" && roleEditorState.name === e) {
          roleEditorState.sha256 = E.sha256 || roleEditorState.sha256 || "";
          const v = document.getElementById("newRoleContent");
          if (v)
            v.value = E.content || "";
          syncQuickMetaFromEditorText(E.content || "");
          updateRoleEditorWarnings();
          setRoleMsg(`✅ 已将「${e}」恢复到 ${c} 的快照（保留当前绑定头像）`, true);
          void loadRoleSnapshots(e, roleEditReqSeq);
        }
        showConsoleToast(`✅ 已回滚「${e}」至历史快照`);
        if (typeof refreshRoles === "function")
          void refreshRoles({ force: true });
      });
      f.append(g, y);
      d.append(l, f);
      t.appendChild(d);
    }
  } catch {
    clearRoleSnapshotsView("读取历史快照失败");
  }
}
async function loadRoleLorebook(e, o = roleEditReqSeq) {
  if (!document.getElementById("roleLorebookList") || !e)
    return;
  try {
    const n = await api("/api/roles/lorebook?role=" + encodeURIComponent(e));
    if (o !== roleEditReqSeq || roleEditorState.mode === "edit" && roleEditorState.name !== e)
      return;
    if (!n?.ok) {
      clearRoleLorebookView("读取世界书失败");
      return;
    }
    roleLorebookEntries = Array.isArray(n.entries) ? n.entries : [];
    roleLorebookEditingUid = null;
    const t = document.getElementById("loreStatusMsg");
    if (t) {
      t.textContent = `当前管理角色：${e}`;
      t.className = "meta";
    }
    renderRoleLorebookList(e);
  } catch {
    clearRoleLorebookView("读取世界书失败");
  }
}
document.getElementById("loreAddEntryBtn")?.addEventListener("click", async function() {
  const e = resolveCurrentLoreRoleName();
  if (!e) {
    showConsoleToast("请先选择或填写人格名后再添加世界书词条");
    return;
  }
  const o = document.getElementById("loreKeyInput")?.value?.trim() || "";
  const n = document.getElementById("loreSecKeyInput")?.value?.trim() || "";
  const t = document.getElementById("loreContentInput")?.value?.trim() || "";
  const r = Number(document.getElementById("loreLogicSelect")?.value) || 0;
  const i = Math.max(0, Math.min(12, Number(document.getElementById("loreStickyInput")?.value ?? 2)));
  const s = o.split(/[,，]+/).map((l) => l.trim()).filter(Boolean);
  const d = n ? n.split(/[,，]+/).map((l) => l.trim()).filter(Boolean) : [];
  if (!s.length || !t) {
    showConsoleToast("请填写触发关键词与唤醒设定正文");
    return;
  }
  this.disabled = true;
  try {
    const l = [...roleLorebookEntries];
    const c = {
      uid: roleLorebookEditingUid ?? Date.now() % 1e6,
      key: s,
      keysecondary: d,
      selectiveLogic: r,
      sticky: i,
      content: t,
      enabled: true,
      insertion_order: l.length * 10 + 10
    };
    const m = roleLorebookEditingUid != null ? l.findIndex((p) => p.uid === roleLorebookEditingUid) : -1;
    if (m >= 0)
      l[m] = { ...l[m], ...c };
    else
      l.push(c);
    const u = await persistRoleLorebook(e, l, m >= 0 ? "已更新世界书词条" : "已添加世界书词条");
    if (u) {
      roleLorebookEditingUid = null;
      document.getElementById("loreKeyInput").value = "";
      document.getElementById("loreSecKeyInput").value = "";
      document.getElementById("loreContentInput").value = "";
    }
  } finally {
    this.disabled = false;
  }
});
document.getElementById("roleLorebookList")?.addEventListener("click", async (e) => {
  const o = e.target.closest("[data-lore-act]");
  if (!o)
    return;
  const n = resolveCurrentLoreRoleName();
  if (!n)
    return;
  const t = Number(o.dataset.loreIdx);
  const r = roleLorebookEntries[t];
  if (!r)
    return;
  const i = o.dataset.loreAct;
  if (i === "edit") {
    roleLorebookEditingUid = r.uid;
    document.getElementById("loreKeyInput").value = Array.isArray(r.key) ? r.key.join(", ") : String(r.key || "");
    document.getElementById("loreSecKeyInput").value = Array.isArray(r.keysecondary) ? r.keysecondary.join(", ") : "";
    document.getElementById("loreLogicSelect").value = String(r.selectiveLogic ?? 0);
    document.getElementById("loreStickyInput").value = String(r.sticky ?? 2);
    document.getElementById("loreContentInput").value = r.content || "";
    document.getElementById("loreContentInput")?.focus();
    return;
  }
  if (i === "toggle") {
    const s = roleLorebookEntries.map((d, l) => l === t ? { ...d, enabled: d.enabled === false } : d);
    await persistRoleLorebook(n, s, "已切换世界书词条状态");
    return;
  }
  if (i === "delete") {
    const s = roleLorebookEntries.filter((d, l) => l !== t);
    await persistRoleLorebook(n, s, "已移除该世界书词条");
  }
});
function notifySelfRefSynced() {
  if (typeof __personaTabFetchAt === "object" && __personaTabFetchAt) {
    __personaTabFetchAt.studio = 0;
  }
  if (typeof loadRefImages === "function") {
    void loadRefImages();
  }
}
async function syncRoleAvatarToSelfRefAction(e) {
  if (!e)
    return;
  try {
    const o = await api("/api/roles/sync-self-ref", "POST", { name: e });
    if (!o?.ok) {
      showConsoleToast(o?.error || "同步角色头像失败");
      return;
    }
    notifySelfRefSynced();
    const n = o.reused ? `已将「${e}」头像设为生图工作室「本人」主设参考图` : `已同步「${e}」头像至生图工作室「本人」主设参考图`;
    setRoleMsg(n, true);
    showConsoleToast(n);
  } catch (o) {
    showConsoleToast("同步失败：" + (o?.message ?? o));
  }
}
function refreshRoleEditorAvatarBar(e) {
  const o = document.getElementById("roleEditorAvatarBar");
  if (!o)
    return;
  if (!e || roleEditorState.mode !== "edit") {
    o.hidden = true;
    return;
  }
  o.hidden = false;
  const n = roleCache.find((m) => m.name === e) || null;
  const t = document.getElementById("roleEditorAvatarImg");
  const r = document.getElementById("roleEditorAvatarFallback");
  const i = document.getElementById("roleEditorAvatarTitle");
  const s = document.getElementById("roleEditorAvatarMeta");
  const d = document.getElementById("roleSyncSelfRefBtn");
  const l = Boolean(n?.hasAvatar && n?.avatar);
  const c = /\.svg$/i.test(String(n?.avatar || ""));
  if (i) {
    i.textContent = n?.displayName && n.displayName !== e ? `${e}（${n.displayName}）专属头像` : `「${e}」专属头像`;
  }
  if (s) {
    if (l) {
      const m = n?.avatarCredit ? ` · ${n.avatarCredit}` : "";
      const u = c ? "（SVG 矢量头像仅用于界面展示，上传位图可同步至生图本人）" : " · 可一键同步为生图工作室「本人」参考图";
      s.textContent = `已绑定 ${n.avatar}${m}${u}`;
    } else {
      s.textContent = "尚未绑定头像，可上传 PNG / JPG / WebP / SVG 并自动写入 YAML Frontmatter。";
    }
  }
  if (d) {
    d.hidden = !(l && !c);
  }
  bindRoleAvatarImg(t, r, e, l ? n.avatar : "");
}
document.getElementById("roleUploadAvatarBtn")?.addEventListener("click", () => {
  if (roleEditorState.mode !== "edit" || !roleEditorState.name) {
    showConsoleToast("请先保存或选择要绑定头像的人格");
    return;
  }
  document.getElementById("roleAvatarUploadInput")?.click();
});
document.getElementById("roleSyncSelfRefBtn")?.addEventListener("click", () => {
  if (roleEditorState.mode === "edit" && roleEditorState.name) {
    void syncRoleAvatarToSelfRefAction(roleEditorState.name);
  }
});
document.getElementById("roleAvatarUploadInput")?.addEventListener("change", async function() {
  const e = this.files && this.files[0];
  this.value = "";
  if (!e || roleEditorState.mode !== "edit" || !roleEditorState.name)
    return;
  if (e.size > 3 * 1024 * 1024) {
    showConsoleToast("角色头像文件过大（上限 3MB）");
    return;
  }
  const o = roleEditorState.name;
  const n = document.getElementById("roleUploadAvatarBtn");
  if (n)
    n.disabled = true;
  try {
    const t = await new Promise((s, d) => {
      const l = new FileReader();
      l.onload = () => s(String(l.result || ""));
      l.onerror = () => d(new Error("读取头像文件失败"));
      l.readAsDataURL(e);
    });
    const r = !/\.svg$/i.test(e.name) && e.type !== "image/svg+xml";
    const i = await api("/api/roles/avatar", "POST", {
      name: o,
      fileName: e.name,
      data: t,
      syncSelfRef: r
    });
    if (!i?.ok) {
      showConsoleToast(i?.error || "上传角色头像失败");
      return;
    }
    invalidateRoleAvatarCache(o);
    if (i.selfRefSync?.synced)
      notifySelfRefSynced();
    await refreshRoles({ force: true });
    await openRoleForEdit(o, { scrollToEditor: false });
    showConsoleToast(i.selfRefSync?.synced ? `已更新「${o}」头像并同步为生图工作室「本人」参考图` : `已更新「${o}」专属头像`);
  } catch (t) {
    showConsoleToast("上传头像失败：" + (t?.message ?? t));
  } finally {
    if (n)
      n.disabled = false;
  }
});
function appendRoleCards(e, o, n) {
  for (const t of roleCache) {
    const r = t.name === e.current;
    const i = roleEditorState.mode === "edit" && roleEditorState.name === t.name;
    const s = document.createElement("div");
    s.className = "persona-item" + (r ? " active" : "") + (i ? " editing" : "");
    s.dataset.roleName = t.name;
    const d = document.createElement("div");
    d.className = "persona-card-top";
    const l = document.createElement("div");
    l.className = "persona-avatar-wrap";
    const c = document.createElement("img");
    c.className = "persona-avatar-thumb";
    c.alt = `${t.name} 头像`;
    c.hidden = true;
    const m = document.createElement("span");
    m.className = "persona-avatar-fallback";
    m.textContent = roleAvatarInitial(t.displayName || t.name);
    l.append(c, m);
    if (t.hasAvatar && t.avatar) {
      bindRoleAvatarImg(c, m, t.name, t.avatar);
    }
    const u = document.createElement("div");
    u.style.minWidth = "0";
    u.style.flex = "1";
    const p = document.createElement("span");
    p.className = "persona-item-head";
    const f = document.createElement("strong");
    f.textContent = t.name;
    p.appendChild(f);
    if (r) {
      const a = document.createElement("span");
      a.className = "persona-badge";
      a.textContent = "✓ 当前启用中";
      p.appendChild(a);
    }
    if (t.version) {
      const a = document.createElement("span");
      a.className = "pill";
      a.style.fontSize = "11px";
      a.textContent = `v${t.version}`;
      p.appendChild(a);
    }
    const g = Object.entries(o).filter(([, a]) => a === t.name).map(([a]) => a);
    if (g.length > 0) {
      const a = document.createElement("span");
      a.className = "pill b";
      a.style.fontSize = "11px";
      a.title = "专属试聊会话：" + g.join(", ");
      a.textContent = `试聊绑定 ${g.length}`;
      p.appendChild(a);
    }
    if (t.truncated) {
      const a = document.createElement("span");
      a.className = "persona-badge warn";
      a.textContent = "超出上限";
      a.title = `有效内容 ${t.charsV2 ?? t.chars} 字符，超出上限 ${roleInjectMax}`;
      p.appendChild(a);
    }
    u.appendChild(p);
    if (Array.isArray(t.tags) && t.tags.length > 0) {
      const a = document.createElement("div");
      a.className = "persona-tag-row";
      for (const R of t.tags.slice(0, 4)) {
        const S = document.createElement("span");
        S.className = "persona-tag-chip";
        S.textContent = R;
        a.appendChild(S);
      }
      u.appendChild(a);
    }
    d.append(l, u);
    const y = document.createElement("small");
    const E = `注入 ${t.injectedV2 ?? t.chars} 字符`;
    const v = t.tagline || t.excerpt || "";
    y.textContent = `共 ${t.chars} 字符 · ${E}${v ? " · " + v : ""}`;
    const I = document.createElement("div");
    I.className = "persona-item-actions";
    const h = document.createElement("button");
    h.type = "button";
    h.className = r ? "small" : "small primary";
    h.textContent = r ? "停用此人格" : "启用此人格";
    h.addEventListener("click", (a) => {
      a.stopPropagation();
      applyActiveRole(r ? null : t.name);
    });
    const C = document.createElement("button");
    C.type = "button";
    C.className = "small";
    C.textContent = "✎︎ 编辑内容";
    C.addEventListener("click", (a) => {
      a.stopPropagation();
      openRoleForEdit(t.name, { scrollToEditor: true });
    });
    I.append(h, C);
    if (t.hasAvatar && t.avatar && !/\.svg$/i.test(String(t.avatar))) {
      const a = document.createElement("button");
      a.type = "button";
      a.className = "small";
      a.title = "将此角色卡绑定的头像一键设为 AGY 生图工作室「本人」主设参考图";
      a.textContent = "同步生图本人";
      a.addEventListener("click", (R) => {
        R.stopPropagation();
        void syncRoleAvatarToSelfRefAction(t.name);
      });
      I.appendChild(a);
    }
    s.append(d, y, I);
    s.addEventListener("click", () => openRoleForEdit(t.name, { scrollToEditor: true }));
    n.appendChild(s);
  }
}
