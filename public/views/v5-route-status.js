function setSidebarMonitorRow(e, c, o, i, n, l, d) {
  const a = document.getElementById(e);
  const t = document.getElementById(c);
  const m = document.getElementById(o);
  const s = document.getElementById(i);
  if (m && n != null)
    m.textContent = String(n);
  if (s && d != null)
    s.textContent = String(d);
  if (t) {
    t.className = "sm-ico" + (l ? " " + l : "");
  }
  if (a) {
    a.classList.toggle("is-err", l === "err");
    a.classList.toggle("is-warn", l === "warn");
  }
}
let bridgeUptimeBaseSec = null;
let bridgeUptimeSyncedAtMs = 0;
let bridgeUptimeTicker = null;
function getLiveBridgeUptimeSec() {
  if (bridgeUptimeBaseSec === null)
    return null;
  return bridgeUptimeBaseSec + Math.max(0, Math.floor((Date.now() - bridgeUptimeSyncedAtMs) / 1e3));
}
function tickBridgeUptimeDisplay() {
  if (document.hidden)
    return;
  const e = getLiveBridgeUptimeSec();
  if (e === null)
    return;
  const c = formatObsUptime(e);
  const o = document.getElementById("smValBridge");
  if (o && o.textContent !== c)
    o.textContent = c;
  const i = document.getElementById("obsUptimeText");
  if (i && currentConsolePage === "overview") {
    if (i.textContent !== c)
      i.textContent = c;
  }
}
function syncBridgeUptimeClock(e) {
  if (e == null || !Number.isFinite(Number(e))) {
    bridgeUptimeBaseSec = null;
    if (bridgeUptimeTicker) {
      clearInterval(bridgeUptimeTicker);
      bridgeUptimeTicker = null;
    }
    return;
  }
  bridgeUptimeBaseSec = Math.max(0, Math.floor(Number(e)));
  bridgeUptimeSyncedAtMs = Date.now();
  if (!document.hidden && !bridgeUptimeTicker) {
    bridgeUptimeTicker = setInterval(tickBridgeUptimeDisplay, 1e3);
  }
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (bridgeUptimeTicker) {
      clearInterval(bridgeUptimeTicker);
      bridgeUptimeTicker = null;
    }
  } else if (bridgeUptimeBaseSec !== null) {
    tickBridgeUptimeDisplay();
    if (!bridgeUptimeTicker) {
      bridgeUptimeTicker = setInterval(tickBridgeUptimeDisplay, 1e3);
    }
  }
});
function setSidebarMonitorPill(e, c) {
  const o = document.getElementById("smPill");
  const i = document.getElementById("smTitle");
  if (o)
    o.className = "sm-pill" + (e ? " " + e : "");
  if (i)
    i.textContent = c;
}
function engineReady(t, fallback) {
  if (t.engineReady !== void 0) return !!t.engineReady;
  const ext = t.externalApi;
  switch (t.backend) {
    case "codex-cli": return !!t.codex?.ready;
    case "openai-compat": return !!(ext?.openaiReady ?? ext?.hasOpenaiApiKey);
    case "gemini-api": return !!(ext?.geminiReady ?? ext?.hasGeminiApiKey);
    case "client-ls": return !!t.clientLsConnected;
    default: return !!(t.binaryExists ?? fallback);
  }
}
function renderSidebarServiceMonitor(e) {
  const c = document.getElementById("smLeadDot");
  const o = document.getElementById("smTitle");
  if (!c || !o)
    return;
  if (!e || typeof e !== "object") {
    syncBridgeUptimeClock(null);
    setSidebarMonitorPill("err", "离线");
    setSidebarMonitorRow("smRowOnebot", "smDotOnebot", "smNameOnebot", "smValOnebot", "OneBot", "err", "未知");
    setSidebarMonitorRow("smRowEngine", "smDotEngine", "smNameEngine", "smValEngine", "AGY 引擎", "err", "离线");
    setSidebarMonitorRow("smRowBridge", "smDotBridge", "smNameBridge", "smValBridge", "Bridge", "err", "已断开");
    return;
  }
  const i = e.onebot || {};
  const n = i.implementation?.app_name ? String(i.implementation.app_name) : "OneBot";
  const l = i.connected && !i.degraded ? "ok" : i.connected && i.degraded ? "warn" : "err";
  const d = l === "ok" ? "在线" : l === "warn" ? "告警" : "离线";
  setSidebarMonitorRow("smRowOnebot", "smDotOnebot", "smNameOnebot", "smValOnebot", n, l, d);
  const a = (e.backend || currentBackend) === "agy-cli";
  const t = e.agy || {};
  const m = String(t.backend || "").trim();
  const s = a && m === "openai-compat";
  const f = a && m === "gemini-api";
  const r = Boolean(a && t.quotaFallbackActive);
  const u = s && !r;
  const b = f && !r;
  const B = r && String(t.quotaFallbackReason || "") === "threshold";
  const C = () => {
    const y = t.quotaPercent !== null && t.quotaPercent !== void 0 && Number.isFinite(Number(t.quotaPercent)) ? ` (${Number(t.quotaPercent)}%)` : "";
    const g = a && !r && m === "client-ls";
    const v = e.dshReady !== void 0 ? Boolean(e.dshReady) : Boolean(e.dshConnected);
    const p = a ? engineReady(t, v) : v;
    const E = Number.isFinite(Number(t.activeTurns)) ? Number(t.activeTurns) : 0;
    const w = m === "codex-cli" ? "Codex CLI" : a ? u ? "OpenAI API" : b ? "Gemini API" : r ? t.quotaFallbackBackend === "gemini-api" ? "Gemini API" : "OpenAI API" : g ? "AGY 内置" : "AGY CLI" : "推理引擎";
    const x = p ? "ok" : "err";
    const A = p ? E > 0 ? `${r ? B ? "接管中" : "兜底中" : "思考中"} (${E})` : r ? B ? `阈值接管${y}` : "429 兜底中" : "运行中" : "未就绪";
    setSidebarMonitorRow("smRowEngine", "smDotEngine", "smNameEngine", "smValEngine", w, x, A);
    const S = e.observability?.uptimeSec;
    syncBridgeUptimeClock(S);
    const I = getLiveBridgeUptimeSec();
    const O = I != null ? formatObsUptime(I) : "运行中";
    setSidebarMonitorRow("smRowBridge", "smDotBridge", "smNameBridge", "smValBridge", "Bridge", "ok", O);
    const h = [l, x, "ok"];
    if (h.includes("err")) {
      setSidebarMonitorPill("err", "异常");
    } else if (h.includes("warn")) {
      setSidebarMonitorPill("warn", "告警");
    } else {
      setSidebarMonitorPill("ok", "正常");
    }
  };
  C();
}
let lastOverviewCostFetchAt = 0;
async function refreshOverviewCostMetric({ force: e = false } = {}) {
  const c = document.getElementById("metricOverviewCost");
  const o = document.getElementById("metricOverviewCostHint");
  if (!c || !o)
    return;
  const i = Date.now();
  if (!e && lastOverviewCostFetchAt > 0 && i - lastOverviewCostFetchAt < 1e4)
    return;
  lastOverviewCostFetchAt = i;
  try {
    const [n, l] = await Promise.allSettled([
      api("/api/tokens/summary?limit=1"),
      api("/api/tokens/series?hours=24&buckets=48")
    ]);
    if (n.status !== "fulfilled" || !n.value) {
      throw new Error("summary failed");
    }
    const d = n.value;
    const a = d?.totals || {};
    const t = d?.symbol || "$";
    const m = typeof usageMoney === "function" ? usageMoney(a.cost, t) : `${t}${Number(a.cost || 0).toFixed(2)}`;
    const s = l.status === "fulfilled" ? l.value : null;
    let f = null;
    if (s && Array.isArray(s.buckets)) {
      const b = /* @__PURE__ */ new Date();
      b.setHours(0, 0, 0, 0);
      const B = b.getTime();
      let C = 0;
      for (const y of s.buckets) {
        const g = Number(y?.t);
        if (Number.isFinite(g) && g >= B) {
          C += Number(y?.cost) || 0;
        }
      }
      f = C;
    }
    const r = s?.symbol || t;
    const u = f !== null ? typeof usageMoney === "function" ? usageMoney(f, r) : `${r}${Number(f).toFixed(2)}` : m;
    c.textContent = u;
    o.textContent = `累计花费 ${m} ↗`;
  } catch {
    if (c.textContent === "—")
      o.textContent = "查看用量详情 ↗";
  }
}
function renderBackendConnection(e, c) {
  const o = document.getElementById("statusText");
  const i = e.dshReady !== void 0 ? Boolean(e.dshReady) : Boolean(e.dshConnected);
  if (c) {
    const n = e.agy || {};
    const l = String(n.backend || "").trim();
    const d = l === "openai-compat";
    const a = l === "gemini-api";
    const t = Boolean(n.quotaFallbackActive);
    const m = d && !t;
    const s = a && !t;
    const f = t && String(n.quotaFallbackReason || "") === "threshold";
    const r = !t && l === "client-ls";
    const u = n.externalApi || {};
    const b = d ? u.openaiModel || n.defaultModel || currentLiveModel || "OpenAI API" : a ? u.geminiModel || n.defaultModel || currentLiveModel || "Gemini API" : n.defaultModel || currentLiveModel || "Antigravity";
    const B = engineReady(n, i);
    const C = () => {
      const y = Number.isFinite(Number(n.activeTurns)) ? Number(n.activeTurns) : currentActiveTurns;
      updateLiveActiveBadge(y);
      const g = t && d ? externalEffortLabel(u) : "";
      if (b)
        updateLiveModelChip(b, g || (d || a ? "none" : n.defaultEffort));
      const v = l === "codex-cli" ? "Codex CLI" : m ? "OpenAI API" : s ? "Gemini API" : t ? `${f ? "阈值接管" : "429 兜底"} · ${b}` : r ? "客户端引擎" : "AGY CLI";
      const p = document.getElementById("dshProviderText");
      if (p)
        p.textContent = v;
      if (!B) {
        o.textContent = l === "codex-cli" ? "Codex CLI 未就绪" : d ? "OpenAI API 未配置" : a ? "Gemini API 未配置" : r ? "客户端引擎未连接" : "AGY CLI 未就绪";
        o.className = "status-badge offline";
      } else if (y > 0) {
        o.textContent = `${v} 思考中 (${y})`;
        o.className = "status-badge online";
      } else {
        const E = n.quotaPercent !== null && n.quotaPercent !== void 0 && Number.isFinite(Number(n.quotaPercent)) && Number(n.quotaThresholdPercent) > 0 ? ` (剩余 ${Number(n.quotaPercent)}% · 阈值 ${Number(n.quotaThresholdPercent)}%)` : "";
        o.textContent = l === "codex-cli" ? "Codex CLI 就绪" : m ? "OpenAI 兼容 API 就绪" : s ? "Gemini 官方 API 就绪" : t ? f ? `阈值接管中 · ${b}${E}` : `额度兜底中 · ${b}` : r ? "客户端引擎就绪" : "AGY CLI (Ultra) 就绪";
        o.className = "status-badge online";
      }
      if (currentConsolePage === "live" && !document.hidden && typeof ensureLiveStream === "function")
        ensureLiveStream();
    };
    C();
  } else {
    o.textContent = i ? "推理引擎已连接" : "推理引擎未连接";
    o.className = "status-badge " + (i ? "online" : "offline");
  }
}
function updateOverview(e, c) {
  lastKnownStatus = e;
  const o = e?.pluginVersion && typeof e.pluginVersion === "object" ? e.pluginVersion : null;
  const i = String(o?.displayVersion || e?.version || o?.version || "").trim();
  if (i) {
    const t = o?.channel === "beta" || /-(?:beta|alpha|rc|preview)\b/i.test(String(o?.version || i));
    const m = t && !i.toLowerCase().includes("beta") ? `v${i}·β` : `v${i}`;
    const s = document.getElementById("brandVerBadge");
    if (s)
      s.textContent = m;
    const f = document.getElementById("footerVerBadge");
    if (f)
      f.textContent = m;
    const r = document.getElementById("updateBtnLabel");
    const u = document.getElementById("openUpdaterBtn");
    if (r && !u?.classList.contains("has-update")) {
      r.textContent = m;
    }
  }
  if (e.backend)
    currentBackend = String(e.backend);
  const n = currentBackend === "agy-cli";
  applyBackendBranding(e);
  renderBackendConnection(e, n);
  if (typeof syncLiveInjectWhitelist === "function") {
    syncLiveInjectWhitelist(e.allowGroups || [], e.allowPrivate || []);
  }
  const l = e.onebot || e.onebot;
  renderOnebotHealth(l);
  renderObservabilityCard(e.observability);
  if (e.ffmpeg && typeof e.ffmpeg === "object") {
    renderFfmpegCapabilityStatus(e.ffmpeg);
  }
  if (typeof renderBiliNavBadge === "function")
    renderBiliNavBadge(e.bilibili);
  const d = document.getElementById("wxDualWsUrl");
  if (d && e.wechat?.wsUrl) {
    d.textContent = String(e.wechat.wsUrl);
  }
  if (typeof evaluateObQuotaRisk === "function")
    evaluateObQuotaRisk();
  const a = () => {
    const t = e.allowGroups?.length ?? 0;
    const m = e.allowPrivate?.length ?? 0;
    const s = document.getElementById("onboardingQuickBanner");
    if (s) {
      const y = t > 0 || m > 0 || Boolean(e.ownerQQ);
      const g = Boolean(l && l.connected);
      const v = !(g && y);
      if (s.dataset)
        s.dataset.shouldShow = v ? "1" : "0";
      s.hidden = currentConsolePage !== "overview" || !v;
      const p = document.getElementById("onboardingBannerBtn");
      if (!g) {
        document.getElementById("onboardingBannerTitle").textContent = "🔌 第一步：接入你的 OneBot v11 机器人（NapCat / LLOneBot / Lagrange）";
        document.getElementById("onboardingBannerDesc").textContent = e.reverseWsUrl ? `推荐直接在机器人客户端添加反向 WebSocket 地址：${e.reverseWsUrl}，或点击右侧按钮进入向导配置。` : "点击右侧按钮打开可视化接入向导，支持反向/正向 WebSocket 热切换与一键测试。";
        if (p) {
          p.dataset.view = "onboarding";
          p.textContent = "打开接入向导 →";
        }
      } else if (!y) {
        document.getElementById("onboardingBannerTitle").textContent = "✅ OneBot 机器人已连上！还差最后一步：勾选白名单群或管理员 QQ";
        document.getElementById("onboardingBannerDesc").textContent = "为安全起见默认不响应未授权群聊，点击右侧按钮直接勾选要让猫猫进驻的 QQ 群。";
        if (p) {
          p.dataset.view = "sessions";
          p.dataset.target = "section-sessions";
          p.textContent = "前往勾选白名单 →";
        }
      }
    }
    const f = document.getElementById("metricOverviewRole");
    const r = document.getElementById("metricOverviewRoleHint");
    if (f)
      f.textContent = e.role || "默认人格";
    if (r) {
      const y = e.roleMode === "silent" ? "已静默" : "发言中";
      r.textContent = `${y} · 切换角色 ↗`;
    }
    if (currentConsolePage === "overview" || lastOverviewCostFetchAt === 0) {
      void refreshOverviewCostMetric();
    }
    if (currentConsolePage === "overview" || __ovExtrasFetchAt === 0) {
      void refreshOverviewExtras(e);
    }
    document.getElementById("accessSummary").textContent = "管理员 " + (e.ownerQQ || "未设置") + " · " + t + " 个白名单群 · " + m + " 位白名单好友";
    document.getElementById("lastUpdated").textContent = "状态同步于 " + (/* @__PURE__ */ new Date()).toLocaleTimeString("zh-CN", { hour12: false });
    document.getElementById("connectionAlert").hidden = true;
    const u = e.roleMode === "silent";
    const b = document.getElementById("silentToggle");
    if (b)
      b.checked = u;
    const B = document.getElementById("ovSilentSeg");
    if (B) {
      const y = u ? "silent" : "active";
      B.querySelectorAll("[data-silent-mode]").forEach((g) => {
        const v = g.getAttribute("data-silent-mode") === y;
        g.classList.toggle("is-active", v);
        g.setAttribute("aria-selected", v ? "true" : "false");
      });
      if (typeof window.mountLiquidSegmented === "function" && !B.__lgSeg) {
        window.mountLiquidSegmented(B, {
          itemSelector: "[data-silent-mode]",
          activeClass: "is-active",
          onPick: (g) => {
            if (g && !g.classList.contains("is-active"))
              g.click();
          }
        });
      }
      B.__lgSeg?.sync?.();
    }
    const C = document.getElementById("silentStateText");
    if (C) {
      C.textContent = u ? "已静默" : "正常接话";
      C.classList.toggle("is-silent", u);
    }
    renderSidebarServiceMonitor(e);
  };
  a();
}
function setConnectionError(e) {
  document.getElementById("statusText").className = "status-badge offline";
  const c = Boolean(window.__CAT_MCP_APP__ && (e?.isMcpChannelError || /内嵌|MCP|握手超时/i.test(String(e?.message || ""))));
  document.getElementById("metricOnebot").textContent = "未知";
  document.getElementById("metricOnebot").className = "";
  document.getElementById("metricOnebotHint").textContent = c ? "点击右上角 🌐 在浏览器打开控制台" : "当前状态可能已过期";
  const o = document.getElementById("metricOverviewRoleHint");
  if (o && /读取中/.test(o.textContent || ""))
    o.textContent = "等待连接恢复";
  const i = document.getElementById("metricOverviewCostHint");
  if (i && /读取中/.test(i.textContent || ""))
    i.textContent = "等待连接恢复";
  const n = document.getElementById("ovStatFfmpeg");
  if (n && /检测中/.test(n.textContent || ""))
    n.textContent = "未知";
  document.getElementById("onebotWarn").style.display = "none";
  const l = document.getElementById("connectionAlert");
  if (e?.message === "未授权") {
    l.textContent = "访问令牌无效或已取消输入。请使用启动日志中的控制台链接重新打开。";
  } else if (c) {
    const d = Number(window.__CAT_SIDECAR__?.bridgePort) || 3120;
    l.textContent = `客户端内嵌通道未响应，请点击右上角 🌐 在浏览器打开（http://127.0.0.1:${d}/），或关闭并重开左侧「AGY哈基米控制台」标签页。`;
  } else {
    l.textContent = "无法连接桥接服务，当前显示的是上次同步结果。请检查桥接是否运行，或刷新页面重试。";
  }
  l.hidden = false;
  renderSidebarServiceMonitor(null);
}
