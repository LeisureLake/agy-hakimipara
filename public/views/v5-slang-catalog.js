var slangPacksCache = [];
function renderSlangBuiltinPacks() {
  const a = slangNode("slangBuiltinPackRow");
  if (!a)
    return;
  if (!Array.isArray(slangPacksCache) || !slangPacksCache.length) {
    a.innerHTML = '<span class="meta">内置精选梗库加载中…</span>';
    return;
  }
  const e = '<svg class="lg-sf-ico" style="width:13px;height:13px;vertical-align:-2px;margin-right:4px" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>';
  a.innerHTML = slangPacksCache.map((n) => {
    const l = Number(n.installedCount) || 0;
    const t = Number(n.count) || 0;
    const s = t > 0 && l >= t;
    const r = s ? `已入库 ${t}` : `${l}/${t} 条`;
    return `<button type="button" class="small" data-slang-pack-id="${esc(n.id)}" title="${esc(n.description || "")}（示例：${esc((n.sampleTerms || []).join("、"))}）">${e}${esc(n.name)} <span class="meta">(${esc(r)})</span></button>`;
  }).join("");
}
async function refreshSlang() {
  try {
    const a = await api("/api/slang");
    slangEntriesCache = a.entries || [];
    if (Array.isArray(a.packs))
      slangPacksCache = a.packs;
    __slangCacheEpoch += 1;
    __slangRenderedSig = { candidate: "", confirmed: "", rejected: "" };
    renderSlangBuiltinPacks();
    renderSlangPanel({ force: true });
  } catch (a) {
    const e = slangNode("slangCandidateList");
    if (e)
      e.innerHTML = '<span class="meta">加载失败</span>';
  }
}
function openSlangModal(a, e) {
  const n = slangEntriesCache.find((l) => l.id === a);
  if (!n)
    return;
  slangModalId = a;
  slangModalMode = e;
  slangNode("slangModalTitle").textContent = e === "confirm" ? `确认黑话：${n.content}` : `编辑黑话：${n.content}`;
  slangNode("slangModalContent").textContent = e === "confirm" ? "你可以直接填写含义/用法并转正，也可以先交由 AI 深度联网考证，考证结果返回后在此处删改再确认。" : "修改后保存；候选不会转正，已确认仍保持已确认。";
  slangNode("slangModalMeaning").value = n.meaning || "";
  slangNode("slangModalUsage").value = n.usage || "";
  slangNode("slangModalExample").value = n.example || "";
  slangNode("slangModalRisk").value = n.risk || "";
  slangNode("slangModalSources").value = Array.isArray(n.sources) ? n.sources.join("\n") : "";
  slangNode("slangModalDirectConfirm").textContent = e === "confirm" ? "直接确认（转正）" : "保存修改";
  slangNode("slangModalSendResearch").style.display = e === "confirm" && n.status === "candidate" ? "" : "none";
  slangNode("slangModalOverlay").classList.add("open");
}
function closeSlangModal() {
  slangNode("slangModalOverlay").classList.remove("open");
  slangModalId = null;
}
function readSlangModalPayload() {
  return {
    meaning: slangNode("slangModalMeaning").value.trim(),
    usage: slangNode("slangModalUsage").value.trim(),
    example: slangNode("slangModalExample").value.trim(),
    risk: slangNode("slangModalRisk").value.trim(),
    sources: slangNode("slangModalSources").value.split(/\n/).map((a) => a.trim()).filter(Boolean)
  };
}
document.querySelectorAll(".slang-tab").forEach((a) => a.addEventListener("click", () => setSlangTab(a.dataset.slangTab)));
slangNode("slangCandidateSelectAll").addEventListener("change", (a) => {
  const e = slangEntriesCache.filter((t) => t.status === "candidate");
  const n = getSlangSearch();
  const l = n ? e.filter((t) => slangSearchFields(t).includes(n)) : e;
  for (const t of l) {
    if (a.target.checked)
      slangSelected.add(t.id);
    else
      slangSelected.delete(t.id);
  }
  renderSlangPanel();
});
slangNode("slangConfirmedSelectAll").addEventListener("change", (a) => {
  const e = slangEntriesCache.filter((t) => t.status === "confirmed");
  const n = getSlangSearch();
  const l = n ? e.filter((t) => slangSearchFields(t).includes(n)) : e;
  for (const t of l) {
    if (a.target.checked)
      slangSelected.add(t.id);
    else
      slangSelected.delete(t.id);
  }
  renderSlangPanel();
});
slangNode("slangRejectedSelectAll").addEventListener("change", (a) => {
  const e = slangEntriesCache.filter((t) => t.status === "rejected");
  const n = getSlangSearch();
  const l = n ? e.filter((t) => slangSearchFields(t).includes(n)) : e;
  for (const t of l) {
    if (a.target.checked)
      slangSelected.add(t.id);
    else
      slangSelected.delete(t.id);
  }
  renderSlangPanel();
});
slangNode("slangBatchResearch").addEventListener("click", async () => {
  const a = selectedIdsForStatus("candidate");
  if (!a.length) {
    uiAlert("请先勾选要研究的候选词");
    return;
  }
  const e = await api("/api/slang/research", "POST", { ids: a });
  setSlangMsg(e.ok ? `✅ 已提交 ${e.count} 条候选进行 AI 深度联网考证，完成后刷新查看结果` : "❌ " + (e.error || "失败"), e.ok);
  if (e.ok)
    refreshSlang();
});
slangNode("slangBatchConfirm").addEventListener("click", async () => {
  const a = selectedIdsForStatus("candidate");
  if (!a.length) {
    uiAlert("请先勾选要确认的候选词");
    return;
  }
  if (!await uiConfirm(`确定批量确认 ${a.length} 条候选？缺少含义的会被跳过。`))
    return;
  const e = await api("/api/slang/batch-confirm", "POST", { ids: a });
  setSlangMsg(e.ok ? `✅ 已确认 ${e.confirmedCount} 条，跳过 ${e.skippedCount} 条` : "❌ " + (e.error || "失败"), e.ok);
  if (e.ok) {
    slangSelected.clear();
    refreshSlang();
  }
});
slangNode("slangBatchReject").addEventListener("click", async () => {
  const a = selectedIdsForStatus("candidate");
  if (!a.length) {
    uiAlert("请先勾选要拒绝的候选词");
    return;
  }
  if (!await uiConfirm(`确定拒绝 ${a.length} 条候选？`))
    return;
  const e = await api("/api/slang/batch-reject", "POST", { ids: a });
  setSlangMsg(e.ok ? `✅ 已拒绝 ${e.rejectedCount} 条` : "❌ " + (e.error || "失败"), e.ok);
  if (e.ok) {
    slangSelected.clear();
    refreshSlang();
  }
});
slangNode("slangBatchDeleteCand").addEventListener("click", async () => {
  const a = selectedIdsForStatus("candidate");
  if (!a.length) {
    uiAlert("请先勾选要删除的候选词");
    return;
  }
  if (!await uiConfirm(`确定删除 ${a.length} 条候选？此操作不可恢复！`))
    return;
  const e = await api("/api/slang/batch-delete", "POST", { ids: a });
  setSlangMsg(e.ok ? `✅ 已删除 ${e.removedCount} 条候选` : "❌ " + (e.error || "失败"), e.ok);
  if (e.ok) {
    slangSelected.clear();
    refreshSlang();
  }
});
slangNode("slangBatchDeleteConfirmed").addEventListener("click", async () => {
  const a = selectedIdsForStatus("confirmed");
  if (!a.length) {
    uiAlert("请先勾选要删除的已确认词条");
    return;
  }
  if (!await uiConfirm(`确定删除 ${a.length} 条已确认黑话？此操作不可恢复！`))
    return;
  const e = await api("/api/slang/batch-delete", "POST", { ids: a });
  setSlangMsg(e.ok ? `✅ 已删除 ${e.removedCount} 条已确认` : "❌ " + (e.error || "失败"), e.ok);
  if (e.ok) {
    slangSelected.clear();
    refreshSlang();
  }
});
slangNode("slangBatchDeleteRejected").addEventListener("click", async () => {
  const a = selectedIdsForStatus("rejected");
  if (!a.length) {
    uiAlert("请先勾选要删除的已拒绝词条");
    return;
  }
  if (!await uiConfirm(`确定删除 ${a.length} 条已拒绝词条？此操作不可恢复！`))
    return;
  const e = await api("/api/slang/batch-delete", "POST", { ids: a });
  setSlangMsg(e.ok ? `✅ 已删除 ${e.removedCount} 条已拒绝` : "❌ " + (e.error || "失败"), e.ok);
  if (e.ok) {
    slangSelected.clear();
    refreshSlang();
  }
});
slangNode("slangBatchRestore").addEventListener("click", async () => {
  const a = selectedIdsForStatus("rejected");
  if (!a.length) {
    uiAlert("请先勾选要恢复的已拒绝词条");
    return;
  }
  let e = 0;
  for (const n of a) {
    const l = await api("/api/slang/" + n, "PATCH", { status: "candidate" });
    if (l.ok)
      e++;
  }
  setSlangMsg(`✅ 已恢复 ${e}/${a.length} 条为候选`);
  if (e) {
    slangSelected.clear();
    refreshSlang();
  }
});
slangNode("slangModalDirectConfirm").addEventListener("click", async () => {
  if (!slangModalId)
    return;
  const a = readSlangModalPayload();
  if (!a.meaning) {
    uiAlert("请先填写含义，确认后才会注入 AI 上下文");
    return;
  }
  const e = slangEntriesCache.find((t) => t.id === slangModalId);
  if (!e)
    return;
  const n = slangModalMode === "confirm" ? `/api/slang/${e.id}/confirm` : `/api/slang/${e.id}`;
  const l = await api(n, slangModalMode === "confirm" ? "POST" : "PATCH", a);
  if (!l.ok)
    uiAlert(l.error || "保存失败");
  setSlangMsg(l.ok ? slangModalMode === "confirm" ? "✅ 已确认转正" : "✅ 已保存" : "❌ " + (l.error || "失败"), l.ok);
  closeSlangModal();
  refreshSlang();
});
slangNode("slangModalSendResearch").addEventListener("click", async () => {
  if (!slangModalId)
    return;
  const a = await api("/api/slang/research", "POST", { ids: [slangModalId] });
  setSlangMsg(a.ok ? `✅ 已送「${slangEntriesCache.find((e) => e.id === slangModalId)?.content || ""}」到 AGY 深度联网研究，稍后刷新查看结果` : "❌ " + (a.error || "失败"), a.ok);
  closeSlangModal();
  refreshSlang();
});
slangNode("slangModalCancel").addEventListener("click", closeSlangModal);
slangNode("slangModalOverlay").addEventListener("click", (a) => {
  if (a.target.id === "slangModalOverlay")
    closeSlangModal();
});
slangNode("slangAdd").addEventListener("click", async () => {
  const a = slangNode("slangContent").value.trim();
  const e = slangNode("slangMeaning").value.trim();
  const n = slangNode("slangUsage").value.trim();
  const l = slangNode("slangExample").value.trim();
  if (!a) {
    uiAlert("词条不能为空");
    return;
  }
  const t = await api("/api/slang", "POST", { content: a, meaning: e, usage: n, example: l });
  slangNode("slangMsg").textContent = t.ok ? "✅ 已添加" : "❌ " + (t.error || "失败");
  slangNode("slangMsg").className = t.ok ? "meta ok" : "meta err";
  if (t.ok) {
    slangNode("slangContent").value = "";
    slangNode("slangMeaning").value = "";
    slangNode("slangUsage").value = "";
    slangNode("slangExample").value = "";
    refreshSlang();
  }
});
slangNode("slangExtract").addEventListener("click", async () => {
  const a = await api("/api/slang/extract", "POST", {});
  setSlangMsg(a.ok ? "✅ 已触发提取" : "❌ " + (a.error || "失败"), a.ok);
});
slangNode("slangResearch").addEventListener("click", async () => {
  const a = await api("/api/slang/research", "POST", {});
  setSlangMsg(a.ok ? "✅ 已触发研究 " + a.count + " 条" : "❌ " + (a.error || "失败"), a.ok);
});
async function runSlangPackImport(a, e) {
  if (e)
    e.disabled = true;
  try {
    const n = await api("/api/slang/import", "POST", { packId: a, autoEnableSlang: true });
    if (!n || !n.ok) {
      setSlangMsg("导入失败：" + (n?.error || "请稍后重试"), false);
      return;
    }
    if (Array.isArray(n.packs))
      slangPacksCache = n.packs;
    const l = n.autoEnabled ? "（已自动开启黑话注入）" : "";
    setSlangMsg(`已导入${n.source || "精选梗库"}：新增 ${n.added || 0} 条，更新 ${n.updated || 0} 条，跳过已有 ${n.skippedDuplicate || 0} 条${l}`, true);
    setSlangTab("confirmed", { animate: false });
    loadSlangConfig();
    refreshSlang();
  } finally {
    if (e)
      e.disabled = false;
  }
}
slangNode("slangBuiltinPackRow")?.addEventListener("click", (a) => {
  const e = a.target?.closest?.("[data-slang-pack-id]");
  if (!e)
    return;
  runSlangPackImport(e.dataset.slangPackId, e);
});
slangNode("slangImportAllPacksBtn")?.addEventListener("click", (a) => {
  runSlangPackImport("all", a.currentTarget);
});
slangNode("slangEnableFullAutoBtn")?.addEventListener("click", async (a) => {
  const e = a.currentTarget;
  if (e)
    e.disabled = true;
  try {
    const n = await api("/api/slang/config", "POST", {
      enabled: true,
      autoExtract: true,
      autoResearch: true,
      autoConfirm: true,
      onlineLookup: true,
      inferenceThresholds: [1, 3, 6]
    });
    setSlangMsg(n?.ok ? "已开启全自动学梗免审批 + 遇陌生梗自动联网秒查模式" : "开启失败：" + (n?.error || "未知错误"), Boolean(n?.ok));
    if (n?.ok)
      loadSlangConfig();
  } finally {
    if (e)
      e.disabled = false;
  }
});
async function handleOnlineSlangQuickLookup(a, e) {
  const n = slangNode("slangOnlineLookupTerm");
  const l = String(n?.value || "").trim();
  if (!l) {
    uiAlert("请先输入要联网查询的新梗或黑话词条");
    return;
  }
  if (e)
    e.disabled = true;
  setSlangMsg(`正在联网检索「${l}」的梗释义…`, true);
  try {
    const t = await api("/api/slang/lookup-online", "POST", { term: l, save: a });
    if (!t || !t.ok) {
      setSlangMsg(t?.error || "暂未检索到明确梗释义，可在下方手动添加", false);
      return;
    }
    if (a && t.saved) {
      if (n)
        n.value = "";
      setSlangMsg(`联网查梗成功：「${t.term}」已直接免审入库（${(t.suggestedMeaning || "").slice(0, 60)}）`, true);
      setSlangTab("confirmed", { animate: false });
      loadSlangConfig();
      refreshSlang();
    } else {
      const s = slangNode("slangContent");
      const r = slangNode("slangMeaning");
      if (s)
        s.value = t.term || l;
      if (r)
        r.value = t.suggestedMeaning || "";
      setSlangMsg(`已检索到「${t.term}」参考释义并填入下方表单，可核对微调后点添加入库`, true);
    }
  } finally {
    if (e)
      e.disabled = false;
  }
}
slangNode("slangOnlineLookupSaveBtn")?.addEventListener("click", (a) => {
  handleOnlineSlangQuickLookup(true, a.currentTarget);
});
slangNode("slangOnlineLookupPreviewBtn")?.addEventListener("click", (a) => {
  handleOnlineSlangQuickLookup(false, a.currentTarget);
});
slangNode("slangBatchImportFile")?.addEventListener("change", (a) => {
  const e = a.target?.files?.[0];
  if (!e)
    return;
  const n = new FileReader();
  n.onload = () => {
    const l = slangNode("slangBatchImportText");
    if (l)
      l.value = String(n.result || "");
  };
  n.readAsText(e, "utf-8");
});
slangNode("slangBatchImportSubmitBtn")?.addEventListener("click", async (a) => {
  const e = slangNode("slangBatchImportText");
  const n = String(e?.value || "").trim();
  if (!n) {
    uiAlert("请先粘贴或选择要导入的梗库文本 / JSON 内容");
    return;
  }
  const l = slangNode("slangBatchImportOverwrite")?.checked === true;
  const t = a.currentTarget;
  if (t)
    t.disabled = true;
  try {
    const s = await api("/api/slang/import", "POST", { rawText: n, overwrite: l, autoEnableSlang: true });
    if (!s || !s.ok) {
      setSlangMsg("批量导入失败：" + (s?.error || "未解析出有效词条"), false);
      return;
    }
    if (e)
      e.value = "";
    setSlangMsg(`批量导入完成：新增 ${s.added || 0} 条，更新 ${s.updated || 0} 条，跳过重复 ${s.skippedDuplicate || 0} 条`, true);
    setSlangTab("confirmed", { animate: false });
    loadSlangConfig();
    refreshSlang();
  } finally {
    if (t)
      t.disabled = false;
  }
});
slangNode("slangExportJsonBtn")?.addEventListener("click", async () => {
  const a = await api("/api/slang/export?status=confirmed");
  if (!a || !a.ok) {
    setSlangMsg("导出失败：" + (a?.error || "未知错误"), false);
    return;
  }
  const e = new Blob([JSON.stringify({ entries: a.entries || [] }, null, 2)], {
    type: "application/json;charset=utf-8"
  });
  const n = URL.createObjectURL(e);
  const l = document.createElement("a");
  l.href = n;
  l.download = `hakimi-slang-pack-${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}.json`;
  document.body.appendChild(l);
  l.click();
  l.remove();
  setTimeout(() => URL.revokeObjectURL(n), 1500);
  setSlangMsg(`已导出 ${a.count || 0} 条已确认梗词条 JSON`, true);
});
