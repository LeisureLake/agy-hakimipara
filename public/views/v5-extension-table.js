function hostGrantControls(s) {
  const n = { storage: "会话存储", model: "辅助模型（消耗 Token）", media: "本会话 QQ 图片和表情", policy: "接管对应功能（撤权或卸载后停用）" };
  return (s.hostAccess || []).map((o) => {
    const d = s.granted?.includes(o);
    return '<button type="button" class="small" data-host-right="' + esc(o) + '" data-plugin="' + esc(s.id) + '">' + (d ? "撤销" : "授权") + " · " + esc(n[o] || o) + "</button>";
  });
}
function renderExtensionsTable(s) {
  window.syncInstalledExtensionsData?.(s);
  const n = studioNode("extList");
  const o = studioNode("extDirHint");
  if (o && s?.stats?.extensionsDir) {
    const t = s.stats.sandboxed ? ` · 无密钥子进程沙箱${s.stats.sandboxPid ? ` (PID ${s.stats.sandboxPid})` : "（按需唤醒）"}` : "";
    o.textContent = `目录：${s.stats.extensionsDir}${t}`;
  }
  if (!n)
    return;
  const d = Array.isArray(s?.extensions) ? s.extensions : [];
  if (!d.length) {
    n.innerHTML = '<div class="meta">当前未加载活动扩展；可在「插件商店」一键获取，或在数据目录 <code>extensions/</code> 放入 <code>.mjs</code> 扩展热加载。</div>';
    return;
  }
  const p = typeof window.readHiddenPluginIds === "function" ? window.readHiddenPluginIds() : /* @__PURE__ */ new Set();
  let c = '<table class="ext-resp-table"><thead><tr><th>扩展名 / ID</th><th>归属模块</th><th>版本</th><th>能力</th><th>状态</th><th>统计 / 错误</th><th>操作</th></tr></thead><tbody>';
  for (const t of d) {
    const e = esc(t.id);
    const a = hostGrantControls(t);
    const i = [
      ...a,
      ...(t.commands || []).map((r) => `<code>${esc(r)}</code>`),
      ...(t.hooks || []).map((r) => `<span class="pill b">${esc(r)}</span>`),
      ...(t.actions || []).length ? [`<span class="pill">${t.actions.length} 动作</span>`] : [],
      ...(t.settings || []).length ? [`<span class="pill">${t.settings.length} 配置项</span>`] : [],
      ...t.hasSetupGuide ? ['<span class="pill g">交互引导</span>'] : []
    ].join(" ") || '<span class="meta">无</span>';
    const l = p.has(t.id);
    const u = t.loadFailed ? '<span class="pill r">加载失败</span>' : t.enabled ? `<span class="pill g">已启用</span>${l ? ' <span class="pill y">已隐藏</span>' : ""}` : '<span class="pill y">已停用</span>';
    const f = t.source === "market" ? '<span class="pill b">商店</span>' : '<span class="pill">本地</span>';
    const h = `<span class="pill">${esc(t.moduleLabel || "管理与运维")}</span>`;
    const x = `命中 ${Number(t.hitCount) || 0} · 异常 ${Number(t.errorCount) || 0}` + (t.lastError ? `<div class="meta err">${esc(t.lastError)}</div>` : "");
    const g = Boolean(t.placeholder || String(t.id || "").startsWith("test-"));
    const w = !g ? `<button type="button" class="small" data-ext-publish="${e}" title="打包并提交到 GitHub MOD 仓库">提交 MOD</button>` : "";
    const $ = `<button type="button" class="small is-subtle-danger" data-ext-remove="${e}" data-ext-local="${t.source === "market" ? "0" : "1"}">卸载</button>`;
    c += `<tr><td class="ext-col-main"><b>${esc(t.name)}</b> <code class="u-fs-11">${e}</code> ${f}<div class="meta">${esc(t.description || t.fileName || "")}</div></td><td data-label="归属模块">${h}</td><td data-label="版本">${esc(t.version || "1.0.0")}</td><td data-label="能力" class="ext-col-caps">${i}</td><td data-label="状态">${u}</td><td data-label="统计" class="meta">${x}</td><td data-label="操作" class="u-nowrap ext-col-actions"><div class="row ext-actions-row" style="gap:6px;flex-wrap:nowrap"><button type="button" class="small" data-ext-open-cap="${e}" title="打开专属插件胶囊页进行设置、环境引导与动作调试">设置 / 调试</button>` + w + `<button type="button" class="small" data-ext-hide="${e}" data-next-hidden="${l ? "0" : "1"}" title="${l ? "恢复到所属模块显示" : "移入左侧已隐藏插件折叠栏"}">${l ? "显示" : "隐藏"}</button><button type="button" class="small" data-ext-toggle="${e}" data-ext-next="${t.enabled ? "0" : "1"}" ${t.loadFailed ? "disabled" : ""}>${t.enabled ? "停用" : "启用"}</button>` + $ + `</div></td></tr>`;
  }
  n.innerHTML = c + "</tbody></table>";
  n.querySelectorAll("[data-ext-open-cap]").forEach((t) => t.addEventListener("click", () => {
    const e = t.dataset.extOpenCap;
    if (e && typeof setConsolePage === "function") {
      setConsolePage(`ext:${e}`, { focus: true });
    }
  }));
  n.querySelectorAll("[data-ext-publish]").forEach((t) => t.addEventListener("click", () => {
    const e = t.dataset.extPublish;
    if (e && typeof window.openModPublishModal === "function") {
      void window.openModPublishModal(e);
    }
  }));
  n.querySelectorAll("[data-ext-hide]").forEach((t) => t.addEventListener("click", () => {
    window.setPluginCapsuleHidden?.(t.dataset.extHide, t.dataset.nextHidden === "1");
  }));
  n.querySelectorAll("[data-host-right]").forEach((t) => {
    t.addEventListener("click", async () => {
      const e = d.find((l) => l.id === t.dataset.plugin);
      const a = t.dataset.hostRight;
      if (!e || !a || !e.fingerprint)
        return;
      const i = new Set(e.granted ?? []);
      if (i.has(a))
        i.delete(a);
      else {
        if (!window.confirm("允许 " + e.id + " 使用此能力？" + (a === "model" ? "插件提交的文本会发送给辅助模型并产生费用。" : "")))
          return;
        i.add(a);
      }
      t.disabled = true;
      try {
        const l = await api("/api/extensions/access", "POST", { id: e.id, granted: [...i], fingerprint: e.fingerprint });
        if (l?.ok)
          renderExtensionsTable(l);
        else
          uiAlert(l?.error || "授权失败");
      } catch {
        uiAlert("授权保存失败，请刷新后重试");
      } finally {
        t.disabled = false;
      }
    });
  });
  n.querySelectorAll("[data-ext-toggle]").forEach((t) => t.addEventListener("click", async () => {
    const e = t.dataset.extToggle;
    const a = t.dataset.extNext === "1";
    t.disabled = true;
    try {
      const i = await api("/api/extensions/toggle", "POST", { id: e, enabled: a });
      if (i?.ok) {
        renderExtensionsTable(i);
        if (typeof window.refreshExtensionMarket === "function")
          void window.refreshExtensionMarket({ force: false });
        showConsoleToast(`扩展 ${e} 已${a ? "启用" : "停用"}`);
      } else {
        uiAlert(i?.error || "操作失败");
      }
    } finally {
      t.disabled = false;
    }
  }));
  n.querySelectorAll("[data-ext-remove]").forEach((t) => t.addEventListener("click", async () => {
    const e = t.dataset.extRemove;
    const a = t.dataset.extLocal === "1";
    if (e && typeof window.uninstallMarketExtension === "function") {
      await window.uninstallMarketExtension(e, { allowLocal: a });
    }
  }));
}
async function refreshExtensionsPanel() {
  try {
    const s = await api("/api/extensions");
    if (s?.ok)
      renderExtensionsTable(s);
    return s;
  } catch {
    return null;
  }
}
window.openExtensionSettingsInOps = function s(n) {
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
    const s = await api("/api/extensions/reload", "POST", {});
    if (s?.ok) {
      renderExtensionsTable(s);
      showConsoleToast(`已热重载扩展目录（当前 ${s.extensions?.length || 0} 个）`);
    } else {
      uiAlert("❌ " + (s?.error || "重载失败"));
    }
  } finally {
    this.disabled = false;
  }
});
