async function saveRoleEditorForm({ applyAfterSave: t = false, forceOverwrite: o = false } = {}) {
  const e = document.getElementById("newRoleName").value.trim();
  const n = document.getElementById("newRoleContent").value.trim();
  if (!e) {
    setRoleMsg("请先填人格名", false);
    return;
  }
  const s = roleEditorState.mode === "edit";
  const d = roleCache.some((a) => a.name === e);
  const m = s && roleEditorState.name === e;
  if (s && roleEditorState.name !== e) {
    const a = await api("/api/roles/rename", "POST", { from: roleEditorState.name, to: e });
    if (!a.ok) {
      setRoleMsg("❌ " + (a.error || "重命名失败"), false);
      return;
    }
  }
  const r = s || d ? "/api/roles/update" : "/api/roles/create";
  const l = {
    name: e,
    content: n
  };
  if (r === "/api/roles/update" && m && roleEditorState.sha256) {
    l.expectedSha256 = roleEditorState.sha256;
    if (o)
      l.forceOverwrite = true;
  }
  const i = await api(r, "POST", l);
  if (!i.ok && i.conflict && i.code === "ERR_ROLE_SHA256_MISMATCH") {
    const a = await uiConfirm(`检测到人格「${e}」在外部（如 IDE CLI 或其他窗口）已被修改。

点击「确定」将先自动备份磁盘上的外部版本到历史快照，再保存当前编辑器内容；
点击「取消」则暂不覆盖（您可另存为副本或重新点击角色卡片载入磁盘最新版）。`);
    if (a) {
      await saveRoleEditorForm({ applyAfterSave: t, forceOverwrite: true });
    } else {
      setRoleMsg("已取消覆盖：该角色在磁盘上有外部新版本，可另存为副本或重新点击卡片载入最新版", false);
    }
    return;
  }
  if (!i.ok) {
    setRoleMsg("❌ " + (i.error || "保存失败"), false);
    showConsoleToast("❌ " + (i.error || "保存失败"));
    return;
  }
  roleEditorState = { mode: "edit", name: e, sha256: i.sha256 || "" };
  updateRoleEditorWarnings();
  if ((i.warnings || []).length) {
    const a = document.getElementById("roleEditorWarnings");
    if (a && !a.textContent)
      a.textContent = "⚠️ " + i.warnings.join("；");
  }
  if (t) {
    await applyActiveRole(e);
    setRoleMsg(`✅ 已保存并启用「${e}」`, true);
  } else {
    setRoleMsg(`✅ 已保存「${e}」`, true);
    showConsoleToast(`✅ 已保存人格「${e}」`);
    await refreshRoles();
  }
  if (typeof loadRoleSnapshots === "function")
    void loadRoleSnapshots(e);
}
document.getElementById("roleCreate").addEventListener("click", () => saveRoleEditorForm({ applyAfterSave: false }));
document.getElementById("roleSaveAndApply").addEventListener("click", () => saveRoleEditorForm({ applyAfterSave: true }));
document.getElementById("roleDuplicate").addEventListener("click", async () => {
  const t = document.getElementById("newRoleName").value.trim();
  const o = document.getElementById("newRoleContent").value.trim();
  const e = await uiPrompt("把当前内容另存为新的人格，请输入名称：", t ? t + "-副本" : "");
  const n = (e || "").trim();
  if (!n)
    return;
  const s = await api("/api/roles/create", "POST", { name: n, content: o });
  if (!s.ok) {
    setRoleMsg("❌ " + (s.error || "另存失败"), false);
    return;
  }
  document.getElementById("newRoleName").value = n;
  roleEditorState = { mode: "edit", name: n, sha256: s.sha256 || "" };
  renderRoleEditor();
  setRoleMsg(`✅ 已另存为「${n}」`, true);
  showConsoleToast(`✅ 已另存为「${n}」`);
  refreshRoles();
});
document.getElementById("roleDelete").addEventListener("click", async () => {
  const t = document.getElementById("newRoleName").value.trim();
  if (!t) {
    setRoleMsg("请先选择或填写要删除的人格名", false);
    return;
  }
  if (!await uiConfirm(`确定删除人格「${t}」？该操作不可撤销（roles/${t}.md）。`))
    return;
  const o = await api("/api/roles/delete", "POST", { name: t });
  if (!o.ok) {
    setRoleMsg("❌ " + (o.error || "删除失败"), false);
    return;
  }
  resetRoleForm();
  const e = o.clearedCurrent ? `已删除「${t}」，并停用了该人格` : `已删除「${t}」`;
  setRoleMsg(e, true);
  showConsoleToast(e);
  refreshRoles();
  refresh();
});
document.getElementById("roleFormReset").addEventListener("click", () => resetRoleForm());
document.getElementById("newRoleContent").addEventListener("input", updateRoleEditorWarnings);
document.getElementById("newRoleContent").addEventListener("scroll", syncRoleEditorBackdropScroll);
document.getElementById("simPromptEdit").addEventListener("click", () => {
  setSimEditing(true);
  setSimMsg("编辑中：改完点「保存沙箱提示词」。保存前会自动备份到 state/preset-backups/。");
});
document.getElementById("simPromptCancel").addEventListener("click", () => {
  document.getElementById("simPromptText").value = simPromptOriginal;
  setSimEditing(false);
  setSimMsg("已放弃修改");
});
document.getElementById("simPromptPreset").addEventListener("change", async () => {
  await refreshSimPrompt();
  if (typeof window.animateSubPanel === "function") {
    window.animateSubPanel(document.getElementById("simPromptText"));
  }
});
document.getElementById("simPromptSave").addEventListener("click", async () => {
  const t = document.getElementById("simPromptText").value;
  if (!await uiConfirm("确定保存猫猫沙箱提示词（cat-workspace/AGENTS.md）？保存前会自动备份原文件，下一轮对话即生效。"))
    return;
  setSimMsg("保存中…");
  const o = await api("/api/preset/sim-prompt", "POST", { preset: simPromptPreset, content: t });
  if (!o.ok) {
    setSimMsg("❌ " + (o.error || "保存失败"), false);
    return;
  }
  if (o.unchanged) {
    simPromptOriginal = t;
    setSimEditing(false);
    setSimMsg("内容没有变化，未重复写入文件", true);
    return;
  }
  simPromptOriginal = t;
  setSimEditing(false);
  setSimMsg("✅ 已保存猫猫沙箱提示词（下一轮生效）", true);
  showConsoleToast("✅ 沙箱提示词已保存");
  document.getElementById("simPromptWarnings").textContent = (o.warnings || []).length ? "⚠️ " + o.warnings.join("；") : "";
  document.getElementById("simPromptStatus").textContent = `${o.status?.label || simPromptPreset} · ${t.length} 字符 · 已保存`;
});
document.getElementById("simPromptRestore").addEventListener("click", async () => {
  if (!await uiConfirm("确定还原到上一次保存前的备份？当前改动会先自动备份。"))
    return;
  const t = await api("/api/preset/sim-prompt/restore", "POST", { preset: simPromptPreset });
  if (!t.ok) {
    setSimMsg("❌ " + (t.error || "还原失败"), false);
    return;
  }
  setSimMsg(`✅ 已还原（${t.restoredFrom}）`, true);
  showConsoleToast("✅ 已还原上次备份");
  refreshSimPrompt();
});
document.getElementById("roleInjectMaxSave").addEventListener("click", async () => {
  const t = document.getElementById("roleInjectMaxMsg");
  const o = Number(document.getElementById("roleInjectMax").value);
  if (!Number.isFinite(o) || o < 1e3 || o > 2e4) {
    t.textContent = "请输入 1000~20000 之间的整数";
    t.className = "meta err";
    return;
  }
  const e = await api("/api/roles/limit", "POST", { maxInjectChars: o });
  t.textContent = e.ok ? `✅ 已设为 ${e.maxInjectChars} 字符，下一条消息生效` : "❌ " + (e.error || "保存失败");
  t.className = e.ok ? "meta ok" : "meta err";
  if (e.ok) {
    roleInjectMax = e.maxInjectChars;
    updateRoleEditorWarnings();
    refreshRoles();
  }
});
document.getElementById("dshModelRefresh").addEventListener("click", async function() {
  const t = document.getElementById("dshEffortMsg");
  this.disabled = true;
  t.textContent = "正在刷新模型列表…";
  t.className = "meta";
  try {
    const o = await refreshDshModel(true);
    if (typeof window.staggerRevealCards === "function") {
      window.staggerRevealCards(document.querySelectorAll("#msModelGrid .ms-model-card, #msEffortTrack"), { baseDelay: 0, stepMs: 36, maxDelay: 380 });
    }
    if (o && typeof showConsoleToast === "function") {
      showConsoleToast(`已刷新模型列表（共 ${(o.models || []).length} 个）`);
    }
  } finally {
    this.disabled = false;
  }
});
let __msAutoSaveTimer = 0;
let __msSaveSeq = 0;
async function saveModelAndEffortNow() {
  const t = document.getElementById("dshModelSelect");
  const o = t ? t.value.trim() : "";
  const e = document.getElementById("dshEffortSelect")?.value || "medium";
  const n = document.getElementById("dshEffortMsg");
  const s = typeof msSelectedScopeKey === "string" ? msSelectedScopeKey.trim() : "";
  const d = ++__msSaveSeq;
  if (n) {
    n.textContent = "自动保存中…";
    n.className = "meta";
  }
  const m = async () => {
    await refreshDshModel(false, { keepMsg: true });
    pulseElementClass(document.getElementById("dshModelText"), "is-ms-chip-pulse", 600);
    pulseElementClass(document.getElementById("msActiveEffortChip"), "is-ms-chip-pulse", 600);
    if (typeof renderV2WakeMonitor === "function")
      void renderV2WakeMonitor();
    refresh();
  };
  try {
    if (s && typeof saveSessionModelOverride === "function") {
      const a = await saveSessionModelOverride(s, { model: o, effort: e });
      if (d !== __msSaveSeq)
        return;
      const c = a.model || o || "-";
      const f = a.reasoningEffort === "none" ? "不指定（跟随模型）" : a.reasoningEffort || e;
      const u = typeof resolveChatTargetMetaInfo === "function" ? resolveChatTargetMetaInfo(s) : { displayName: s };
      if (n) {
        n.textContent = `已自动保存 · 「${u.displayName}」${c} (${f})`;
        n.className = "meta ok";
      }
      if (typeof showConsoleToast === "function")
        showConsoleToast(`已为 ${u.displayName} 切换为 ${c}`);
      await m();
      return;
    }
    const r = { reasoningEffort: e };
    if (o)
      r.model = o;
    const l = await api("/api/engine/model", "POST", r);
    if (d !== __msSaveSeq)
      return;
    const i = l.model || o || "-";
    if (l.ok) {
      if (n) {
        n.textContent = "已自动保存 · 下一条消息生效";
        n.className = "meta ok";
      }
      updateLiveModelChip(i, l.reasoningEffort || e);
      if (typeof showConsoleToast === "function")
        showConsoleToast(`全局模型已自动保存为 ${i}`);
      await m();
    } else if (n) {
      n.textContent = "保存失败：" + (l.error || "未知错误");
      n.className = "meta err";
    }
  } catch (r) {
    if (d === __msSaveSeq && n) {
      n.textContent = "保存失败：" + (r?.message ?? r);
      n.className = "meta err";
    }
  }
}
window.autoSaveModelSelection = function t({ delayMs: o = 160 } = {}) {
  if (__msAutoSaveTimer)
    clearTimeout(__msAutoSaveTimer);
  const e = document.getElementById("dshEffortMsg");
  if (e) {
    e.textContent = "即将自动保存…";
    e.className = "meta";
  }
  __msAutoSaveTimer = setTimeout(() => {
    __msAutoSaveTimer = 0;
    void saveModelAndEffortNow();
  }, Math.max(0, Number(o) || 0));
};
const __ovSilentSeg = document.getElementById("ovSilentSeg");
async function setOverviewSilentMode(t) {
  const o = t === "silent" ? "silent" : "active";
  const e = document.getElementById("silentToggle");
  if (e) {
    e.checked = o === "silent";
    e.disabled = true;
  }
  if (__ovSilentSeg) {
    __ovSilentSeg.classList.add("is-busy");
    __ovSilentSeg.querySelectorAll("[data-silent-mode]").forEach((n) => {
      const s = n.getAttribute("data-silent-mode") === o;
      n.classList.toggle("is-active", s);
      n.setAttribute("aria-selected", s ? "true" : "false");
    });
    __ovSilentSeg.__lgSeg?.sync?.();
  }
  try {
    await api("/api/role-mode", "POST", { mode: o });
    await refresh();
  } finally {
    if (e)
      e.disabled = false;
    if (__ovSilentSeg)
      __ovSilentSeg.classList.remove("is-busy");
  }
}
if (__ovSilentSeg) {
  if (typeof window.mountLiquidSegmented === "function" && !__ovSilentSeg.__lgSeg) {
    window.mountLiquidSegmented(__ovSilentSeg, {
      itemSelector: "[data-silent-mode]",
      activeClass: "is-active",
      onPick: (t) => {
        if (t && !t.classList.contains("is-active"))
          t.click();
      }
    });
  }
  __ovSilentSeg.addEventListener("click", (t) => {
    const o = t.target?.closest?.("[data-silent-mode]");
    if (!o || o.classList.contains("is-active"))
      return;
    void setOverviewSilentMode(o.getAttribute("data-silent-mode"));
  });
}
document.getElementById("silentToggle")?.addEventListener("change", function() {
  void setOverviewSilentMode(this.checked ? "silent" : "active");
});
document.getElementById("tsSend").addEventListener("click", async (t) => {
  const o = {
    kind: document.getElementById("tsKind").value,
    id: document.getElementById("tsId").value.trim(),
    message: document.getElementById("tsMsg").value
  };
  if (window.__catTouchClicks?.has(t) && !await uiConfirm("确认向目标 " + o.id + " 发送测试消息？"))
    return;
  const e = await api("/api/test-send", "POST", o);
  document.getElementById("tsMsg2").textContent = e.ok ? "✅ 已发送 message_id=" + e.message_id : "❌ " + (e.error || "失败");
  document.getElementById("tsMsg2").className = e.ok ? "meta ok" : "meta err";
});
document.getElementById("restartBtn").addEventListener("click", async () => {
  if (!await uiConfirm("确定重启桥接？"))
    return;
  const t = document.getElementById("restartMsg");
  let o = "";
  try {
    const e = await api("/api/restart?recycle=1", "POST", {});
    o = String(e?.previousBootId || "");
    t.textContent = e?.message || "正在重启…";
  } catch {
    t.textContent = "正在重启…";
  }
  await new Promise((e) => setTimeout(e, 750));
  for (let e = 0; e < 20; e += 1) {
    try {
      const [n, s] = await Promise.all([
        api("/api/status"),
        o ? api("/api/system/version").catch(() => null) : Promise.resolve(null)
      ]);
      const d = !o || !s?.bootId || s.bootId !== o && !s.restarting;
      if (n && n.mode && d) {
        if (window.__CAT_MCP_APP__) {
          t.textContent = "桥接已重启完成";
          if (typeof refresh === "function")
            await refresh();
          if (typeof showConsoleToast === "function")
            showConsoleToast("桥接后台已重启完成");
          return;
        }
        try {
          window.location.reload();
        } catch {
          if (typeof showUiStaleBanner === "function")
            showUiStaleBanner();
        }
        return;
      }
    } catch {
      globalThis.noteFallback?.("sessions:fallback:all");
    }
    await new Promise((n) => setTimeout(n, 750));
  }
});
document.getElementById("clearWsBtn").addEventListener("click", async () => {
  if (!await uiConfirm("确定清空整个「QQ 聊天」工作区？\n将归档全部 QQ 会话、清除所有上下文映射、清空活动日志。\n此操作不可撤销。"))
    return;
  const t = await api("/api/workspace/reset", "POST", {});
  document.getElementById("clearWsMsg").textContent = t.ok ? `✅ 已归档 ${t.archivedCount} 个会话，工作区已清空` : "❌ " + (t.error || "失败");
  document.getElementById("clearWsMsg").className = t.ok ? "meta ok" : "meta err";
  refreshSessions();
  refresh();
});
