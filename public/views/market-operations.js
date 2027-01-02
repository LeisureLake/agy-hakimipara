function refreshExtensionMarket({ force: e = false } = {}) {
  const a = getMarketView().request;
  if (a && a.installed === __lastExtensionsPayload && (!e || a.force)) {
    return a.promise;
  }
  const t = {
    force: e,
    installed: __lastExtensionsPayload,
    scheduler: window.__extSchedulerState
  };
  getMarketView().request = t;
  t.promise = readMarketSnapshot(t);
  return t.promise;
}
async function readMarketSnapshot(e) {
  try {
    let a = await api(e.force ? "/api/extensions/market/list?force=1" : "/api/extensions/market/list");
    if (getMarketView().request !== e)
      return;
    if (e.installed !== __lastExtensionsPayload) {
      e.installed = __lastExtensionsPayload;
      a = await api("/api/extensions/market/list");
      if (getMarketView().request !== e)
        return;
    }
    if (a?.ok) {
      marketLoadError = "";
      marketState = a;
      if (Array.isArray(a.extensions) && e.installed === __lastExtensionsPayload) {
        const t = e.scheduler === window.__extSchedulerState ? a : { ...a, scheduler: window.__extSchedulerState };
        window.syncInstalledExtensionsData?.(t);
      }
      updateSidebarMarketBadge();
    } else {
      marketLoadError = a?.error || "读取插件商店失败";
    }
  } catch (a) {
    if (getMarketView().request === e)
      marketLoadError = a?.message || String(a);
  } finally {
    if (getMarketView().request === e) {
      getMarketView().request = null;
      if (typeof currentConsolePage === "string" && currentConsolePage === "market")
        renderMarketPage();
    }
  }
}
function refreshAfterMarketChange(e, a = [], { force: t = false } = {}) {
  getMarketView().request = null;
  invalidateMarketPanels(a, t);
  for (const n of a)
    extGuideCache.delete(n);
  if (Array.isArray(e?.extensions) && typeof renderExtensionsTable === "function") {
    renderExtensionsTable(e);
  }
  return refreshExtensionMarket({ force: t });
}
async function postMarketWithProgress(e, a) {
  const t = document.getElementById("marketProgressWrap");
  const n = document.getElementById("marketProgressText");
  const r = document.getElementById("marketProgressPct");
  const o = document.getElementById("marketProgressFill");
  if (n)
    n.textContent = "准备中…";
  if (r)
    r.textContent = "0%";
  if (o)
    o.style.width = "0%";
  if (t)
    t.hidden = false;
  let l = true;
  let s;
  const u = async () => {
    if (!l)
      return;
    try {
      const f = await api("/api/extensions/market/progress");
      const i = f?.progress;
      if (!l || !i)
        return;
      const d = { index: "校验索引", download: "下载安装包", install: "校验并解压", start: "热加载插件" };
      const m = i.batch ? `(${i.batch.index}/${i.batch.total}) ` : "";
      let c = i.stage === "index" ? 15 : i.stage === "install" ? 75 : i.stage === "start" ? 92 : 40;
      if (i.stage === "download" && i.total > 0) {
        c = Math.max(20, Math.min(70, Math.round(i.received / i.total * 50) + 20));
      }
      if (n)
        n.textContent = `${m}${i.name || i.id} · ${d[i.stage] || "处理中"}…`;
      if (r)
        r.textContent = `${c}%`;
      if (o)
        o.style.width = `${c}%`;
    } catch {
      globalThis.noteFallback?.("market-operations:fallback:tick.api");
    } finally {
      if (l)
        s = setTimeout(u, 350);
    }
  };
  s = setTimeout(u, 350);
  try {
    return await api(e, "POST", a);
  } finally {
    l = false;
    clearTimeout(s);
    if (t)
      t.hidden = true;
  }
}
async function runMarketOperation(e) {
  if (marketBusy)
    return;
  marketBusy = true;
  window.HakimiStore?.set("market.busy", true);
  const a = document.getElementById("marketUpdateAllBtn");
  try {
    if (a)
      a.disabled = true;
    renderMarketPage();
    await e();
  } catch (t) {
    await uiAlert(`商店操作异常：${t?.message || String(t)}`);
  } finally {
    marketBusy = false;
    window.HakimiStore?.set("market.busy", false);
    if (a)
      a.disabled = false;
    renderMarketPage();
  }
}
function setMarketInstallSpinning(e, a) {
  if (!e || typeof document === "undefined")
    return;
  for (const t of Array.from(document.querySelectorAll(`[data-mkt-install="${cssAttrEsc(e)}"]`))) {
    t.classList.toggle("is-installing", Boolean(a));
    t.setAttribute("aria-busy", a ? "true" : "false");
  }
}
async function installMarketBundle(e) {
  if (marketBusy)
    return;
  if (e === "lite")
    return uiAlert("轻量组合无需加装插件。现有插件保持不变。");
  if (e !== "standard" && e !== "full" && e !== "enhanced")
    return;
  const a = e === "enhanced" ? [["music-policy", "点歌偏好"], ["fact-check-policy", "事实核查降噪"], ["sticker-learning", "表情学习"], ["image-search-policy", "搜图触发与路由"]] : [["idiom-analyzer", "成语解析"], ["repeat-chain", "群聊复读"]];
  if (e === "full")
    a.push(["video-extractor", "外链视频"], ["search-ranking", "搜索排序"], ["trpg-dice-policy", "跑团骰娘规则"], ["tabletop-policy", "桌游主持规则"]);
  if (!await uiConfirm("从本地随包目录补装以下插件？\n" + a.map((t) => t[1]).join("、") + "\n已有插件原样保留，不会自动授权。"))
    return;
  await runMarketOperation(async () => {
    const t = [], n = [];
    let r;
    for (const [o, l] of a) {
      try {
        const s = await postMarketWithProgress("/api/extensions/market/install", { id: o, bundled: true });
        if (s?.ok) {
          r = s;
          t.push(o);
          n.push(l + "：已安装");
        } else {
          n.push(l + "：" + (s?.error || s?.message || "未安装，请单独检查权限"));
        }
      } catch (s) {
        n.push(l + "：" + String(s));
      }
    }
    if (r)
      await refreshAfterMarketChange(r, t);
    await uiAlert(n.join("\n"));
  });
}
async function installMarketExtension(e) {
  if (!e || marketBusy)
    return;
  setMarketInstallSpinning(e, true);
  try {
    await runMarketOperation(async () => {
      const a = (n, r) => postMarketWithProgress("/api/extensions/market/install", { id: e, confirmCapabilities: n, approvalId: r });
      let t = await a(false);
      if (t?.needConfirm) {
        const n = (t.capabilityDetails || []).map((o) => `• ${o.label}：${o.description}`).join("\n");
        const r = await uiConfirm(`插件「${t.name || e}」v${t.version} 声明了以下运行权限：

${n}

确认信任并安装该插件吗？`);
        if (!r)
          return;
        t = await a(true, t.approvalId);
      }
      if (!t?.ok) {
        await uiAlert(t?.error || t?.message || "安装失败");
        return;
      }
      await refreshAfterMarketChange(t, [e]);
      showConsoleToast(t.message || `已安装 ${e}`);
    });
  } finally {
    setMarketInstallSpinning(e, false);
  }
}
async function uninstallMarketExtension(e, { purge: a = false, allowLocal: t = false } = {}) {
  if (!e)
    return;
  await runMarketOperation(async () => {
    const n = Boolean(a);
    const r = t ? "本地扩展" : "商店插件";
    const o = n ? `确认卸载${r}「${e}」并清除已保存配置？

插件源码将安全归档到 extensions/.trash/，同时清理该插件的配置与启停记录。` : `确认卸载${r}「${e}」？

插件源码将安全归档到 extensions/.trash/，已保存的配置将保留以便日后重装恢复。`;
    if (!await uiConfirm(o))
      return;
    const l = t ? { id: e, purge: n, allowLocal: true } : { id: e, purge: n };
    const s = await api("/api/extensions/market/remove", "POST", l);
    if (!s?.ok) {
      await uiAlert(s?.error || s?.message || "卸载失败");
      return;
    }
    await refreshAfterMarketChange(s, [e]);
    if (typeof currentConsolePage === "string" && currentConsolePage === `ext:${e}` && typeof setConsolePage === "function") {
      setConsolePage("market", { focus: true });
    }
    showConsoleToast(s.message || `已卸载 ${e}`);
  });
}
async function updateAllMarketExtensions() {
  await runMarketOperation(async () => {
    const e = await postMarketWithProgress("/api/extensions/market/update-all", {});
    const a = Array.isArray(e?.updated) ? e.updated.map((r) => r.id) : [];
    await refreshAfterMarketChange(e, a);
    const t = e?.message || e?.error || (e?.ok ? "已完成一键更新" : "部分插件更新失败");
    const n = e?.failed?.[0] || e?.skipped?.[0];
    showConsoleToast(n ? `${t} · ${n.name || n.id}：${n.message}` : t);
  });
}
