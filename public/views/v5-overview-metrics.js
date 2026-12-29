const runClsCleanupArchived = async () => {
  const o = document.getElementById("ovClientLsSpeedupDrawer");
  if (o && !o.open)
    o.open = true;
  const t = document.getElementById("ovClsBenchResult");
  const s = document.getElementById("btnOvClsCleanupArchived");
  if (s)
    s.disabled = true;
  if (t) {
    t.hidden = false;
    t.textContent = "正在按白名单登记表核验并清理已废弃归档的猫猫历史会话（绝不触碰活跃会话与个人项目对话）…";
  }
  try {
    const e = await api("/api/system/cleanup-archived-sessions", "POST", {});
    if (!e || e.ok === false) {
      throw new Error(e?.error || "清理接口未返回成功结果");
    }
    const n = `✅ 已清理 ${e.deleted || 0} 条已归档闲置猫猫会话（扫描登记表 ${e.scanned || 0} 条 · 保护活跃会话 ${e.skippedActive || 0} 条${e.prunedStale ? ` · 移除失效登记 ${e.prunedStale} 条` : ""}）`;
    if (t)
      t.textContent = n;
    showConsoleToast(n);
  } catch (e) {
    const n = e?.message || String(e);
    if (t)
      t.textContent = `❌ 清理旧归档会话失败：${n}`;
    showConsoleToast(`清理失败：${n}`);
  } finally {
    if (s)
      s.disabled = false;
  }
};
