function syncQuickMetaFromEditorText(t) {
  const e = parseRoleYamlQuickFieldsClient(t);
  const n = {
    roleQuickAnchorInput: e.fields.anchor,
    roleQuickTaglineInput: e.fields.tagline,
    roleQuickTagsInput: e.fields.tags,
    roleQuickAuthorInput: e.fields.author,
    roleQuickLicenseInput: e.fields.license,
    roleQuickAvatarCreditInput: e.fields.avatarCredit
  };
  for (const [r, c] of Object.entries(n)) {
    const u = document.getElementById(r);
    if (u && document.activeElement !== u)
      u.value = c || "";
  }
}
function collectQuickMetaInputsClient() {
  return {
    anchor: document.getElementById("roleQuickAnchorInput")?.value?.trim() || "",
    tagline: document.getElementById("roleQuickTaglineInput")?.value?.trim() || "",
    tags: document.getElementById("roleQuickTagsInput")?.value?.trim() || "",
    author: document.getElementById("roleQuickAuthorInput")?.value?.trim() || "",
    license: document.getElementById("roleQuickLicenseInput")?.value?.trim() || "",
    avatarCredit: document.getElementById("roleQuickAvatarCreditInput")?.value?.trim() || ""
  };
}
function applyQuickMetaToEditorText() {
  const t = document.getElementById("newRoleContent");
  if (!t)
    return;
  const e = collectQuickMetaInputsClient();
  const n = document.getElementById("newRoleName")?.value?.trim() || roleEditorState.name || "自定义角色";
  const r = parseRoleYamlQuickFieldsClient(t.value);
  const c = r.hasFrontmatter ? r.lines.slice(r.endIdx + 1) : r.lines;
  const u = c.join("\n").replace(/^\n+/, "");
  const a = { ...r.hasFrontmatter ? r.extraMap : {} };
  if (!a.schemaVersion)
    a.schemaVersion = "1";
  if (!a.kind)
    a.kind = "character";
  if (!a.name)
    a.name = n;
  for (const o of ["tagline", "anchor", "author", "license", "avatarCredit"]) {
    if (e[o])
      a[o] = e[o];
    else
      delete a[o];
  }
  const m = e.tags.split(/[,，]+/).map((o) => o.trim()).filter(Boolean);
  if (m.length)
    a.tags = `[${m.map((o) => formatYamlScalarClient(o)).join(", ")}]`;
  else
    delete a.tags;
  const s = [
    "schemaVersion",
    "id",
    "kind",
    "name",
    "tagline",
    "avatar",
    "avatarCredit",
    "avatarCreditNote",
    "author",
    "license",
    "defaultMode",
    "anchor",
    "tags",
    "source",
    "version",
    "createdAt",
    "updatedAt"
  ];
  const d = /* @__PURE__ */ new Set();
  const i = ["---"];
  const l = (o) => {
    if (d.has(o) || a[o] === void 0 || a[o] === "")
      return;
    d.add(o);
    if (o === "schemaVersion" && /^\d+$/.test(String(a[o]))) {
      i.push(`schemaVersion: ${a[o]}`);
    } else if (o === "tags" && String(a[o]).startsWith("[")) {
      i.push(`tags: ${a[o]}`);
    } else {
      i.push(`${o}: ${formatYamlScalarClient(a[o])}`);
    }
  };
  s.forEach(l);
  Object.keys(a).forEach(l);
  i.push("---");
  t.value = `${i.join("\n")}

${u}`;
  updateRoleEditorWarnings();
  setRoleMsg("已将灵魂锚点与署名元数据写入 YAML 头部，点「保存」落盘生效", true);
  showConsoleToast("已同步至 YAML Frontmatter");
}
document.getElementById("roleQuickApplyMetaBtn")?.addEventListener("click", () => {
  applyQuickMetaToEditorText();
});
document.getElementById("newRoleContent")?.addEventListener("change", function() {
  syncQuickMetaFromEditorText(this.value);
});
function resolveSelectedTrialSessionKey() {
  const t = document.getElementById("roleTrialSessionSelect");
  if (!t)
    return "";
  if (t.value === "__custom__") {
    return document.getElementById("roleTrialCustomKeyInput")?.value?.trim() || "";
  }
  return String(t.value || "").trim();
}
function refreshRoleTrialSessionBar(t = "") {
  const e = document.getElementById("roleTrialSessionSelect");
  const n = document.getElementById("roleTrialBoundMeta");
  if (!e)
    return;
  const r = e.value || "desktop:pet";
  const c = typeof sessionRoleOverridesCache === "object" && sessionRoleOverridesCache ? sessionRoleOverridesCache : {};
  const u = typeof sessionListCache !== "undefined" && Array.isArray(sessionListCache) ? sessionListCache : [];
  const a = /* @__PURE__ */ new Map();
  const m = c["desktop:pet"] ? ` [当前绑定: ${c["desktop:pet"]}]` : "";
  a.set("desktop:pet", `桌面萌宠 (desktop:pet)${m}`);
  for (const i of u.slice(0, 40)) {
    const l = String(i?.key || "").trim();
    if (!l || a.has(l))
      continue;
    const o = String(i?.displayTitle || i?.name || l).trim();
    const g = c[l] ? ` [当前绑定: ${c[l]}]` : "";
    a.set(l, `${o} (${l})${g}`);
  }
  for (const [i, l] of Object.entries(c)) {
    if (!a.has(i)) {
      a.set(i, `${i} [当前绑定: ${l}]`);
    }
  }
  e.replaceChildren();
  for (const [i, l] of a.entries()) {
    const o = document.createElement("option");
    o.value = i;
    o.textContent = l;
    e.appendChild(o);
  }
  const s = document.createElement("option");
  s.value = "__custom__";
  s.textContent = "手动输入会话 Key…";
  e.appendChild(s);
  if (a.has(r) || r === "__custom__") {
    e.value = r;
  } else {
    e.value = "desktop:pet";
  }
  const d = document.getElementById("roleTrialCustomKeyInput");
  if (d)
    d.hidden = e.value !== "__custom__";
  if (n) {
    const i = t || document.getElementById("newRoleName")?.value?.trim() || "";
    const l = i ? Object.entries(c).filter(([, o]) => o === i).map(([o]) => o) : [];
    n.textContent = l.length ? `「${i}」当前已专属绑定试聊：${l.join("、")}` : "可将当前编辑角色单独绑定到桌宠或指定私聊/群聊试聊，不影响全局人格";
  }
}
document.getElementById("roleTrialSessionSelect")?.addEventListener("change", function() {
  const t = document.getElementById("roleTrialCustomKeyInput");
  if (t) {
    t.hidden = this.value !== "__custom__";
    if (!t.hidden)
      t.focus();
  }
});
document.getElementById("roleTrialBindBtn")?.addEventListener("click", async function() {
  const t = roleEditorState.mode === "edit" && roleEditorState.name ? roleEditorState.name : document.getElementById("newRoleName")?.value?.trim() || "";
  if (!t || !roleCache.some((n) => n.name === t)) {
    showConsoleToast("请先保存当前角色卡，再绑定到指定会话试聊");
    return;
  }
  const e = resolveSelectedTrialSessionKey();
  if (!e) {
    showConsoleToast("请选择或输入要试聊的会话 Key（如 desktop:pet 或 private:QQ号）");
    return;
  }
  this.disabled = true;
  try {
    const n = await api("/api/roles/session", "POST", { key: e, role: t });
    if (!n?.ok) {
      showConsoleToast(n?.error || "绑定试聊会话失败");
      return;
    }
    if (n.overrides && typeof n.overrides === "object" && typeof sessionRoleOverridesCache !== "undefined") {
      sessionRoleOverridesCache = n.overrides;
    }
    const r = `已将会话 ${n.key || e} 专属绑定为「${t}」（下轮试聊立即生效，不影响全局人格）`;
    setRoleMsg(r, true);
    showConsoleToast(r);
    await refreshRoles({ force: true });
    if (typeof renderUnifiedSessionsTable === "function")
      renderUnifiedSessionsTable();
  } catch (n) {
    showConsoleToast("绑定失败：" + (n?.message ?? n));
  } finally {
    this.disabled = false;
  }
});
document.getElementById("roleTrialUnbindBtn")?.addEventListener("click", async function() {
  const t = resolveSelectedTrialSessionKey();
  if (!t) {
    showConsoleToast("请先选择要解除绑定的会话");
    return;
  }
  this.disabled = true;
  try {
    const e = await api("/api/roles/session", "POST", { key: t, role: "" });
    if (!e?.ok) {
      showConsoleToast(e?.error || "恢复默认失败");
      return;
    }
    if (e.overrides && typeof e.overrides === "object" && typeof sessionRoleOverridesCache !== "undefined") {
      sessionRoleOverridesCache = e.overrides;
    }
    const n = `会话 ${e.key || t} 已恢复跟随全局默认人格`;
    setRoleMsg(n, true);
    showConsoleToast(n);
    await refreshRoles({ force: true });
    if (typeof renderUnifiedSessionsTable === "function")
      renderUnifiedSessionsTable();
  } catch (e) {
    showConsoleToast("操作失败：" + (e?.message ?? e));
  } finally {
    this.disabled = false;
  }
});
let coCreatePendingImage = null;
function setCoCreateStatus(t, e) {
  const n = document.getElementById("coCreateStatusMsg");
  if (!n)
    return;
  n.textContent = t;
  n.className = e === void 0 ? "meta u-mt-6" : e ? "meta ok u-mt-6" : "meta err u-mt-6";
}
function clearCoCreatePickedImage() {
  coCreatePendingImage = null;
  const t = document.getElementById("coCreateImageInput");
  const e = document.getElementById("coCreateImgThumbWrap");
  const n = document.getElementById("coCreateImgThumb");
  const r = document.getElementById("coCreateImgNameMeta");
  const c = document.getElementById("coCreateClearImgBtn");
  if (t)
    t.value = "";
  if (n)
    n.removeAttribute("src");
  if (e)
    e.hidden = true;
  if (c)
    c.hidden = true;
  if (r)
    r.textContent = "未选择图片（上传后 AI 会观察发色、瞳色、穿搭气质融入设定，并自动绑定为角色头像）";
}
document.getElementById("openRoleCoCreateBtn")?.addEventListener("click", () => {
  const t = document.getElementById("roleCoCreateDetails");
  if (!t)
    return;
  t.open = true;
  if (roleEditorState.mode === "edit" && roleEditorState.name) {
    const e = document.getElementById("coCreateRoleNameInput");
    if (e && !e.value.trim())
      e.value = roleEditorState.name;
  }
  t.scrollIntoView({ behavior: "smooth", block: "nearest" });
  document.getElementById("coCreatePromptInput")?.focus({ preventScroll: true });
});
document.getElementById("coCreateModeSelect")?.addEventListener("change", function() {
  const t = document.getElementById("coCreateRunBtn");
  if (t)
    t.textContent = this.value === "revise" ? "开始 AI 共创改卡" : "开始 AI 共创写卡";
  if (this.value === "revise" && roleEditorState.mode === "edit" && roleEditorState.name) {
    const e = document.getElementById("coCreateRoleNameInput");
    if (e)
      e.value = roleEditorState.name;
  }
});
document.getElementById("coCreatePickImgBtn")?.addEventListener("click", () => {
  document.getElementById("coCreateImageInput")?.click();
});
document.getElementById("coCreateClearImgBtn")?.addEventListener("click", () => {
  clearCoCreatePickedImage();
});
document.getElementById("coCreateImageInput")?.addEventListener("change", async function() {
  const t = this.files && this.files[0];
  this.value = "";
  if (!t)
    return;
  if (t.size > 3 * 1024 * 1024) {
    showConsoleToast("共创参考图大小上限为 3MB");
    return;
  }
  try {
    const e = await new Promise((a, m) => {
      const s = new FileReader();
      s.onload = () => a(String(s.result || ""));
      s.onerror = () => m(new Error("读取参考图失败"));
      s.readAsDataURL(t);
    });
    coCreatePendingImage = { dataUrl: e, fileName: t.name };
    const n = document.getElementById("coCreateImgThumbWrap");
    const r = document.getElementById("coCreateImgThumb");
    const c = document.getElementById("coCreateImgNameMeta");
    const u = document.getElementById("coCreateClearImgBtn");
    if (r)
      r.src = e;
    if (n)
      n.hidden = false;
    if (u)
      u.hidden = false;
    if (c)
      c.textContent = `已就绪：${t.name} (${Math.max(1, Math.round(t.size / 1024))} KB) · 将用于视觉共创并绑定为角色头像`;
  } catch (e) {
    showConsoleToast("读取图片失败：" + (e?.message ?? e));
  }
});
document.getElementById("coCreateCopyCliPromptBtn")?.addEventListener("click", async () => {
  const t = document.getElementById("coCreateModeSelect")?.value || "create";
  const e = document.getElementById("coCreateRoleNameInput")?.value?.trim() || (t === "revise" ? roleEditorState.name : "") || "";
  const n = document.getElementById("coCreatePromptInput")?.value?.trim() || "帮我设计一位有反差萌、说话自然的猫系终端搭档";
  const r = t === "revise" && e ? `请使用 soul-card-studio 技能帮我修改角色卡「${e}」：先运行 inspect 读取最新内容和 sha256，按以下要求改卡并用乐观锁安全写回（保留现头像）：
${n}` : `请使用 soul-card-studio 技能与我共创一张新的 agy-soul 角色卡${e ? `「${e}」` : ""}（采用薄专业面具范式，附一句话 anchor 灵魂锚点与 3 组对话示例，若我附了图请绑定为头像并同步本人参考图）：
${n}`;
  try {
    await navigator.clipboard.writeText(r);
    setCoCreateStatus("已复制 IDE 共创口令：回到 Antigravity 主聊天粘贴（可顺手拖入角色图片）即可边聊边改卡", true);
    showConsoleToast("已复制 IDE 共创口令");
  } catch {
    setCoCreateStatus("复制失败，请手动复制提示词发给 Antigravity Agent", false);
  }
});
document.getElementById("coCreateRunBtn")?.addEventListener("click", async function() {
  const t = document.getElementById("coCreateModeSelect")?.value === "revise" ? "revise" : "create";
  const e = document.getElementById("coCreateParadigmSelect")?.value || "gemineko_thin_mask";
  const n = document.getElementById("coCreateRoleNameInput")?.value?.trim() || (t === "revise" ? document.getElementById("newRoleName")?.value?.trim() || roleEditorState.name || "" : "");
  const r = document.getElementById("coCreatePromptInput")?.value?.trim() || "";
  const c = Boolean(document.getElementById("coCreateSaveNowChk")?.checked);
  const u = Boolean(document.getElementById("coCreateSyncSelfChk")?.checked);
  if (!r && !coCreatePendingImage) {
    setCoCreateStatus("请填写一句话设定灵感/改卡要求，或先选择一张角色参考图", false);
    showConsoleToast("请填写设定灵感或选择一张参考图");
    return;
  }
  const a = t === "revise" ? document.getElementById("newRoleContent")?.value || "" : "";
  this.disabled = true;
  setCoCreateStatus(coCreatePendingImage ? "AI 正在观察参考图并撰写角色卡与灵魂锚点…" : "AI 正在共创撰写角色卡与灵魂锚点…");
  try {
    const m = {
      mode: t,
      paradigm: e,
      roleName: n,
      prompt: r,
      existingContent: a,
      saveNow: c,
      syncSelfRef: u,
      ...coCreatePendingImage ? {
        imageDataUrl: coCreatePendingImage.dataUrl,
        fileName: coCreatePendingImage.fileName
      } : {},
      ...c && t === "revise" && roleEditorState.name === n && roleEditorState.sha256 ? { expectedSha256: roleEditorState.sha256 } : {}
    };
    let s = await api("/api/roles/co-create", "POST", m);
    if (!s?.ok && s?.conflict && s?.code === "ERR_ROLE_SHA256_MISMATCH") {
      const f = await uiConfirm("该角色卡在外部已被修改。是否先自动备份外部版本到历史快照，再应用本次 AI 共创结果？");
      if (!f) {
        setCoCreateStatus("已取消覆盖外部修改版本", false);
        return;
      }
      s = await api("/api/roles/co-create", "POST", { ...m, forceOverwrite: true });
    }
    if (!s?.ok) {
      const f = s?.error || "AI 共创生成失败";
      setCoCreateStatus(f, false);
      showConsoleToast(f);
      return;
    }
    const d = s.role || n || "共创角色";
    const i = document.getElementById("newRoleName");
    const l = document.getElementById("newRoleContent");
    if (i)
      i.value = d;
    const o = s.content || "";
    if (l)
      l.value = o;
    syncQuickMetaFromEditorText(o);
    updateRoleEditorWarnings();
    const g = document.getElementById("roleEditorDetails");
    if (g)
      g.open = true;
    if (s.saved) {
      invalidateRoleAvatarCache(d);
      if (s.selfRefSync?.synced)
        notifySelfRefSynced();
      roleEditorState = { mode: "edit", name: d, sha256: s.sha256 || "" };
      renderRoleEditor();
      await refreshRoles({ force: true });
      refreshRoleEditorAvatarBar(d);
      refreshRoleTrialSessionBar(d);
      void loadRoleSnapshots(d, roleEditReqSeq);
      const f = s.usedFallback ? "本地离线模板" : s.engine;
      const p = `已完成共创并保存「${d}」（引擎：${f}${s.selfRefSync?.synced ? " · 已同步生图本人主设" : ""}）`;
      setCoCreateStatus(p, true);
      setRoleMsg(p, true);
      showConsoleToast(p);
    } else {
      setCoCreateStatus(`已生成草稿「${d}」到下方编辑器，检查无误后点「保存」即可落盘生效`, true);
      setRoleMsg(`AI 共创草稿「${d}」已载入编辑器，请审阅后保存`, true);
      showConsoleToast("共创草稿已载入编辑器");
    }
  } catch (m) {
    setCoCreateStatus("共创请求异常：" + (m?.message ?? m), false);
    showConsoleToast("共创失败：" + (m?.message ?? m));
  } finally {
    this.disabled = false;
  }
});
