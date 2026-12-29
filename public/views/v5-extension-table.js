function renderExtensionsTable(e) {
  window.syncInstalledExtensionsData?.(e);
  const n = studioNode("extList");
  const o = studioNode("extDirHint");
  if (o && e?.stats?.extensionsDir) {
    const t = e.stats.sandboxed ? ` · 无密钥子进程沙箱${e.stats.sandboxPid ? ` (PID ${e.stats.sandboxPid})` : "（按需唤醒）"}` : "";
    o.textContent = `目录：${e.stats.extensionsDir}${t}`;
  }
  if (!n)
    return;
  const d = Array.isArray(e?.extensions) ? e.extensions : [];
  if (!d.length) {
    n.innerHTML = '<div class="meta">当前未加载活动扩展；可在「插件商店」一键获取，或在数据目录 <code>extensions/</code> 放入 <code>.mjs</code> 扩展热加载。</div>';
    return;
  }
  const r = typeof window.readHiddenPluginIds === "function" ? window.readHiddenPluginIds() : /* @__PURE__ */ new Set();
  let c = "<table><tr><th>扩展名 / ID</th><th>归属模块</th><th>版本</th><th>能力</th><th>状态</th><th>统计 / 错误</th><th>操作</th></tr>";
  for (const t of d) {
    const s = esc(t.id);
    const i = [
      ...(t.commands || []).map((l) => `<code>${esc(l)}</code>`),
      ...(t.hooks || []).map((l) => `<span class="pill b">${esc(l)}</span>`),
      ...(t.actions || []).length ? [`<span class="pill">${t.actions.length} 动作</span>`] : [],
      ...(t.settings || []).length ? [`<span class="pill">${t.settings.length} 配置项</span>`] : [],
      ...t.hasSetupGuide ? ['<span class="pill g">交互引导</span>'] : []
    ].join(" ") || '<span class="meta">无</span>';
    const a = r.has(t.id);
    const p = t.loadFailed ? '<span class="pill r">加载失败</span>' : t.enabled ? `<span class="pill g">已启用</span>${a ? ' <span class="pill y">已隐藏</span>' : ""}` : '<span class="pill y">已停用</span>';
    const u = t.source === "market" ? '<span class="pill b">商店</span>' : '<span class="pill">本地</span>';
    const x = `<span class="pill">${esc(t.moduleLabel || "管理与运维")}</span>`;
    const f = `命中 ${Number(t.hitCount) || 0} · 异常 ${Number(t.errorCount) || 0}` + (t.lastError ? `<div class="meta err">${esc(t.lastError)}</div>` : "");
    const h = Boolean(t.placeholder || String(t.id || "").startsWith("test-"));
    const $ = !h ? `<button type="button" class="small" data-ext-publish="${s}" title="打包并提交到 GitHub MOD 仓库">提交 MOD</button>` : "";
    const g = `<button type="button" class="small is-subtle-danger" data-ext-remove="${s}" data-ext-local="${t.source === "market" ? "0" : "1"}">卸载</button>`;
    c += `<tr><td><b>${esc(t.name)}</b> <code class="u-fs-11">${s}</code> ${u}<div class="meta">${esc(t.description || t.fileName || "")}</div></td><td>${x}</td><td>${esc(t.version || "1.0.0")}</td><td>${i}</td><td>${p}</td><td class="meta">${f}</td><td class="u-nowrap"><div class="row" style="gap:6px;flex-wrap:nowrap"><button type="button" class="small" data-ext-open-cap="${s}" title="打开专属插件胶囊页进行设置、环境引导与动作调试">设置 / 调试</button>` + $ + `<button type="button" class="small" data-ext-hide="${s}" data-next-hidden="${a ? "0" : "1"}" title="${a ? "恢复到所属模块显示" : "移入左侧已隐藏插件折叠栏"}">${a ? "显示" : "隐藏"}</button><button type="button" class="small" data-ext-toggle="${s}" data-ext-next="${t.enabled ? "0" : "1"}" ${t.loadFailed ? "disabled" : ""}>${t.enabled ? "停用" : "启用"}</button>` + g + `</div></td></tr>`;
  }
  n.innerHTML = c + "</table>";
  n.querySelectorAll("[data-ext-open-cap]").forEach((t) => t.addEventListener("click", () => {
    const s = t.dataset.extOpenCap;
    if (s && typeof setConsolePage === "function") {
      setConsolePage(`ext:${s}`, { focus: true });
    }
  }));
  n.querySelectorAll("[data-ext-publish]").forEach((t) => t.addEventListener("click", () => {
    const s = t.dataset.extPublish;
    if (s && typeof window.openModPublishModal === "function") {
      void window.openModPublishModal(s);
    }
  }));
  n.querySelectorAll("[data-ext-hide]").forEach((t) => t.addEventListener("click", () => {
    window.setPluginCapsuleHidden?.(t.dataset.extHide, t.dataset.nextHidden === "1");
  }));
  n.querySelectorAll("[data-ext-toggle]").forEach((t) => t.addEventListener("click", async () => {
    const s = t.dataset.extToggle;
    const i = t.dataset.extNext === "1";
    t.disabled = true;
    try {
      const a = await api("/api/extensions/toggle", "POST", { id: s, enabled: i });
      if (a?.ok) {
        renderExtensionsTable(a);
        if (typeof window.refreshExtensionMarket === "function")
          void window.refreshExtensionMarket({ force: false });
        showConsoleToast(`扩展 ${s} 已${i ? "启用" : "停用"}`);
      } else {
        uiAlert(a?.error || "操作失败");
      }
    } finally {
      t.disabled = false;
    }
  }));
  n.querySelectorAll("[data-ext-remove]").forEach((t) => t.addEventListener("click", async () => {
    const s = t.dataset.extRemove;
    const i = t.dataset.extLocal === "1";
    if (s && typeof window.uninstallMarketExtension === "function") {
      await window.uninstallMarketExtension(s, { allowLocal: i });
    }
  }));
}
async function refreshExtensionsPanel() {
  try {
    const e = await api("/api/extensions");
    if (e?.ok)
      renderExtensionsTable(e);
    return e;
  } catch {
    return null;
  }
}
window.openExtensionSettingsInOps = function e(n) {
  const o = String(n || "").trim();
  if (o && typeof setConsolePage === "function" && window.__installedExtensionsMap instanceof Map && window.__installedExtensionsMap.has(o)) {
    setConsolePage(`ext:${o}`, { focus: true });
    return;
  }
  if (typeof setConsolePage === "function") {
    setConsolePage("operations", { focus: true, target: "section-extensions" });
  }
  void refreshExtensionsPanel();
};
studioNode("extReloadBtn")?.addEventListener("click", async function() {
  this.disabled = true;
  try {
    const e = await api("/api/extensions/reload", "POST", {});
    if (e?.ok) {
      renderExtensionsTable(e);
      showConsoleToast(`已热重载扩展目录（当前 ${e.extensions?.length || 0} 个）`);
    } else {
      uiAlert("❌ " + (e?.error || "重载失败"));
    }
  } finally {
    this.disabled = false;
  }
});
