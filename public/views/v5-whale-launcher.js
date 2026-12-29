function buildWhaleFallbackUrls() {
  const e = ["http:", ""].join("//");
  const t = Number(obBridgePort) || 3120;
  const a = ["127", "0", "0", "1"].join(".");
  const o = ["host", "docker", "internal"].join(".");
  return {
    localUrl: `${e}${a}:${t}/webhook/wechat`,
    dockerUrl: `${e}${o}:${t}/webhook/wechat`
  };
}
function collectWhaleManagedLauncherFormPayload() {
  return {
    installPath: String(wechatFormControl("wxWhaleInstallPath")?.value || "").trim(),
    autoStart: Boolean(wechatFormControl("wxWhaleAutoStart")?.checked),
    zeroFocusSend: wechatFormControl("wxWhaleZeroFocus") ? Boolean(wechatFormControl("wxWhaleZeroFocus").checked) : true
  };
}
function renderWebhookUrls(e) {
  const t = e.config || {};
  const a = e.endpoints || {};
  const o = buildWhaleFallbackUrls();
  const c = wechatFormControl("wxWhaleLocalUrl");
  if (c)
    c.textContent = String(a.localWebhookUrl || o.localUrl);
  const r = wechatFormControl("wxWhaleDockerUrl");
  if (r) {
    const n = t.dedicatedPort >= 1024 && t.dockerBindAll && a.linuxDockerBridgeUrl ? a.linuxDockerBridgeUrl : a.dockerDesktopWebhookUrl || o.dockerUrl;
    r.textContent = String(n);
  }
}
function renderWhaleWechatPanel(e, { fillForm: t = false } = {}) {
  if (!e || typeof e !== "object")
    return;
  const a = e.config || {};
  const o = e.launcher || {};
  const c = a.managedLauncher || o.config || {};
  renderWebhookUrls(e);
  const r = wechatFormControl("wxWhaleStatusBadge");
  if (r) {
    if (e.online) {
      const s = e.bridgeKind === "linux-docker" ? "Docker 桥在线" : "Windows 4.x 桥在线";
      r.textContent = e.account ? `${s} (${e.account})` : s;
      r.className = "pill g";
    } else if (o.running || a.enabled) {
      r.textContent = o.running ? "托管桥运行中 · 等待心跳" : "已启用 · 等待桥心跳";
      r.className = "pill y";
    } else {
      r.textContent = "未启用";
      r.className = "pill";
    }
  }
  const n = wechatFormControl("wxWhaleLauncherBadge");
  if (n) {
    if (o.running) {
      const s = o.activeDriverVersion ? ` · wechatauto ${o.activeDriverVersion}` : "";
      n.textContent = `托管运行中 (PID ${o.pid || "?"}${s})`;
      n.className = "pill g";
    } else if (o.lastError) {
      n.textContent = "启动异常";
      n.className = "pill y";
    } else {
      n.textContent = "未启动";
      n.className = "pill";
    }
  }
  const l = wechatFormControl("wxWhaleDetectedInfo");
  if (l) {
    const s = e.detected || o.detected || null;
    if (o.running) {
      const i = o.activeFlavor === "webrige" ? "Webrige" : o.activeFlavor || "外部桥";
      const h = o.activeDriverVersion ? ` (wechatauto ${o.activeDriverVersion})` : "";
      const d = o.activeInstallRoot ? ` · 目录: ${o.activeInstallRoot}` : "";
      l.textContent = `当前托管: ${i}${h}${d}`;
      l.className = "meta u-mt-6 ok";
    } else if (o.lastError) {
      l.textContent = `托管启动异常: ${o.lastError}`;
      l.className = "meta u-mt-6 err";
    } else if (s && s.ok && s.preferred) {
      const i = s.preferred;
      const h = i.driverVersion ? ` (wechatauto ${i.driverVersion})` : "";
      const d = Array.isArray(s.candidates) && s.candidates.length > 1 ? `（共识别到 ${s.candidates.length} 个候选目录，已自动优选高版本驱动）` : "";
      l.textContent = `已识别本机 4.x 桥: ${i.label || i.flavor}${h} · ${i.installRoot}${d}`;
      l.className = "meta u-mt-6 ok";
    } else if (s && s.ok === false) {
      l.textContent = "未在默认目录扫描到 Webrige 或 whale_girl；请先安装任一软件，或在下方粘贴其安装目录路径。";
      l.className = "meta u-mt-6 err";
    }
  }
  showWhaleDiagnostics(e, a, c, t);
}
function showWhaleDiagnostics(e, t, a, o) {
  if (Array.isArray(e.logs)) {
    const n = wechatFormControl("wxWhaleLauncherLogs");
    if (n) {
      if (e.logs.length > 0) {
        n.textContent = e.logs.map((l) => {
          const s = l.ts ? new Date(l.ts).toLocaleTimeString("zh-CN", { hour12: false }) : "";
          return `[${s}][${l.stream || "out"}] ${l.text}`;
        }).join("\n");
        n.scrollTop = n.scrollHeight;
      } else {
        n.textContent = "暂无托管微信 4.x 桥日志（点击「一键托管启动 4.x 桥」后在此实时显示脱敏输出）。";
      }
    }
  }
  const c = wechatFormControl("wxWhaleTokenHint");
  if (c) {
    if (wxWhalePlainTokenCache) {
      c.textContent = "已就绪：可直接点击右侧按钮复制令牌或一键复制启动命令。";
    } else if (t.hasInboundToken && t.inboundTokenPreview) {
      c.textContent = `当前已保存令牌：${t.inboundTokenPreview}（如需查看完整明文可点「重新生成令牌」或填入自定义令牌保存）。`;
    } else {
      c.textContent = "独立于控制台管理令牌，首次勾选启用或一键托管启动时自动生成 40 位随机令牌。";
    }
  }
  const r = wechatFormControl("wxWhaleRuntimeMeta");
  if (r) {
    const n = [];
    if (e.online) {
      n.push(`心跳正常${e.wechatPid ? ` (PID ${e.wechatPid})` : ""}`);
    } else if (e.lastHeartbeatAt > 0) {
      n.push("心跳已超时离线");
    } else {
      n.push("尚未收到外部桥心跳");
    }
    n.push(`已映射 ${Number(e.mappedGroups) || 0} 群 / ${Number(e.mappedFriends) || 0} 好友`);
    if (e.totalInbound > 0) {
      n.push(`收 ${e.totalInbound} / 回 ${e.totalReplied}`);
    }
    const l = e.outbox || {};
    const s = (Number(l.pendingStickers) || 0) + (Number(l.pendingAsyncTexts) || 0) + (Number(l.pendingCare) || 0) + (Number(l.pendingBridgeActions) || 0) + (Number(l.pendingPat) || 0);
    if (s > 0) {
      n.push(`待投递动作 ${s}`);
    }
    if (e.dedicatedServer?.listening) {
      n.push(`隔离端口 ${e.dedicatedServer.host}:${e.dedicatedServer.port}`);
    } else if (e.dedicatedServer?.error) {
      n.push(`隔离端口异常: ${e.dedicatedServer.error}`);
    }
    r.textContent = n.join(" · ");
  }
  if (o || !wxWhaleFormLoaded) {
    wxWhaleFormLoaded = true;
    const n = wechatFormControl("wxWhaleEnabled");
    if (n)
      n.checked = t.enabled === true;
    const l = wechatFormControl("wxWhaleRequireAt");
    if (l)
      l.checked = t.groupRequireAt !== false;
    const s = wechatFormControl("wxWhaleBypassWl");
    if (s)
      s.checked = t.bypassWhitelist === true;
    const i = wechatFormControl("wxWhaleDedicatedPort");
    if (i)
      i.value = t.dedicatedPort > 0 ? String(t.dedicatedPort) : "";
    const h = wechatFormControl("wxWhaleDockerBindAll");
    if (h)
      h.checked = t.dockerBindAll === true;
    const d = wechatFormControl("wxWhaleInstallPath");
    if (d && a.installPath !== void 0)
      d.value = String(a.installPath || "");
    const u = wechatFormControl("wxWhaleAutoStart");
    if (u)
      u.checked = a.autoStart === true;
    const m = wechatFormControl("wxWhaleZeroFocus");
    if (m)
      m.checked = a.zeroFocusSend !== false;
  }
}
async function refreshWhaleWechatStatus({ probeInstalls: e = false, logs: t = true } = {}) {
  try {
    const a = `?probeInstalls=${e ? "1" : "0"}&logs=${t ? "1" : "0"}`;
    const o = await api("/api/wechat/whale/status" + a);
    if (o?.ok)
      renderWhaleWechatPanel(o, { fillForm: false });
  } catch {
    globalThis.noteFallback?.("onboarding-wechat:fallback:refreshWhaleWechatStatus.api");
  }
}
async function runWhaleManagedLauncherAction(e, t) {
  const a = wechatFormControl("wxWhaleMsg");
  if (t)
    t.disabled = true;
  if (a) {
    const o = {
      start: "正在托管启动微信 4.x 桥进程…",
      restart: "正在重启微信 4.x 桥进程…",
      stop: "正在停止托管微信 4.x 桥进程…",
      clear_logs: "正在清空日志…"
    };
    a.textContent = o[e] || "执行中…";
    a.className = "meta";
  }
  try {
    const o = collectWhaleManagedLauncherFormPayload();
    const c = String(wechatFormControl("wxDualOwnerId")?.value || "").trim();
    const r = await api("/api/wechat/whale/launcher/action", "POST", {
      action: e,
      installPath: o.installPath,
      managedLauncher: o,
      ...e === "start" || e === "restart" ? { ownerWechatId: c } : {}
    });
    if (r?.generatedToken) {
      wxWhalePlainTokenCache = String(r.generatedToken);
      const n = wechatFormControl("wxWhaleTokenInput");
      if (n)
        n.value = wxWhalePlainTokenCache;
    }
    if (r?.ok) {
      renderWhaleWechatPanel(r, { fillForm: e === "start" || e === "restart" });
      if (e === "start" || e === "restart") {
        const s = wechatFormControl("wxWhaleLauncherLogDetails");
        if (s)
          s.open = true;
      }
      const n = {
        start: "已在后台隔离拉起外部微信 4.x 桥进程",
        restart: "已重启外部微信 4.x 桥进程",
        stop: "已停止托管的微信 4.x 桥进程",
        clear_logs: "已清空托管微信 4.x 桥日志"
      };
      const l = n[e] || "操作已完成";
      if (a) {
        a.textContent = l;
        a.className = "meta ok";
      }
      showConsoleToast(l);
      setTimeout(() => void refreshWhaleWechatStatus({ probeInstalls: false, logs: true }), 1600);
    } else {
      if (r && typeof r === "object")
        renderWhaleWechatPanel(r, { fillForm: false });
      const n = r?.error || "托管启动器操作失败";
      if (a) {
        a.textContent = n;
        a.className = "meta err";
      }
      showConsoleToast(n);
    }
  } catch (o) {
    const c = o?.message ?? String(o);
    if (a) {
      a.textContent = c;
      a.className = "meta err";
    }
    showConsoleToast(c);
  } finally {
    if (t)
      t.disabled = false;
  }
}
async function saveWhaleWechatConfig({ regenerateToken: e = false } = {}) {
  const t = wechatFormControl("wxWhaleMsg");
  if (t) {
    t.textContent = e ? "正在重新生成令牌…" : "保存中…";
    t.className = "meta";
  }
  const a = wechatFormControl("wxWhaleTokenInput");
  const o = String(a?.value || "").trim();
  const c = String(wechatFormControl("wxWhaleDedicatedPort")?.value || "").trim();
  const r = {
    enabled: e ? true : Boolean(wechatFormControl("wxWhaleEnabled")?.checked),
    groupRequireAt: Boolean(wechatFormControl("wxWhaleRequireAt")?.checked),
    bypassWhitelist: Boolean(wechatFormControl("wxWhaleBypassWl")?.checked),
    dedicatedPort: c ? Number(c) : 0,
    dockerBindAll: Boolean(wechatFormControl("wxWhaleDockerBindAll")?.checked),
    ownerWechatId: String(wechatFormControl("wxDualOwnerId")?.value || "").trim(),
    managedLauncher: collectWhaleManagedLauncherFormPayload(),
    regenerateToken: Boolean(e)
  };
  if (!e && o) {
    r.inboundToken = o;
  }
  const n = await api("/api/wechat/whale/config", "POST", r);
  if (n?.ok) {
    if (n.generatedToken) {
      wxWhalePlainTokenCache = String(n.generatedToken);
      if (a)
        a.value = wxWhalePlainTokenCache;
    } else if (o) {
      wxWhalePlainTokenCache = o;
    }
    renderWhaleWechatPanel(n, { fillForm: true });
    if (t) {
      t.textContent = n.generatedToken ? "已保存并生成新桥接令牌" : "微信 4.x 兼容网关配置已保存";
      t.className = "meta ok";
    }
    showConsoleToast(n.generatedToken ? "已生成并保存微信 4.x 桥接令牌" : "已保存微信 4.x 兼容网关配置");
    void loadWechatDualPanel({ fillForm: false });
    return;
  }
  if (t) {
    t.textContent = n?.error || "保存失败";
    t.className = "meta err";
  }
}
function currentWhaleTokenForCopy() {
  const e = String(wechatFormControl("wxWhaleTokenInput")?.value || "").trim();
  return e || wxWhalePlainTokenCache || "";
}
wechatFormControl("wxWhaleDetectBtn")?.addEventListener("click", async function() {
  this.disabled = true;
  const e = wechatFormControl("wxWhaleDetectedInfo");
  const t = wechatFormControl("wxWhaleInstallPath");
  const a = String(t?.value || "").trim();
  if (e) {
    e.textContent = "正在扫描本机 Webrige / whale_girl 安装目录与驱动版本…";
    e.className = "meta u-mt-6";
  }
  try {
    const o = a ? `?path=${encodeURIComponent(a)}` : "";
    const c = await api("/api/wechat/whale/launcher/detect" + o);
    if (c?.ok) {
      renderWhaleWechatPanel(c, { fillForm: false });
      const r = c.detected?.preferred;
      if (r && t && !a) {
        t.value = String(r.installRoot || "");
      }
      if (r) {
        showConsoleToast(`已识别 ${r.label || r.flavor}${r.driverVersion ? ` (wechatauto ${r.driverVersion})` : ""}`);
      } else {
        showConsoleToast("未扫描到 Webrige 或 whale_girl 安装目录");
      }
    } else if (e) {
      e.textContent = c?.error || "扫描失败";
      e.className = "meta u-mt-6 err";
    }
  } catch (o) {
    if (e) {
      e.textContent = o?.message ?? String(o);
      e.className = "meta u-mt-6 err";
    }
  } finally {
    this.disabled = false;
  }
});
wechatFormControl("wxWhaleLaunchStartBtn")?.addEventListener("click", function() {
  void runWhaleManagedLauncherAction("start", this);
});
wechatFormControl("wxWhaleLaunchRestartBtn")?.addEventListener("click", function() {
  void runWhaleManagedLauncherAction("restart", this);
});
wechatFormControl("wxWhaleLaunchStopBtn")?.addEventListener("click", function() {
  void runWhaleManagedLauncherAction("stop", this);
});
wechatFormControl("wxWhaleLaunchClearLogBtn")?.addEventListener("click", function() {
  void runWhaleManagedLauncherAction("clear_logs", this);
});
wechatFormControl("wxWhaleLaunchRefreshLogBtn")?.addEventListener("click", async function() {
  this.disabled = true;
  try {
    await refreshWhaleWechatStatus({ probeInstalls: true, logs: true });
    showConsoleToast("已刷新微信 4.x 托管桥状态与日志");
  } finally {
    this.disabled = false;
  }
});
wechatFormControl("wxWhaleSaveBtn")?.addEventListener("click", () => void saveWhaleWechatConfig({ regenerateToken: false }));
wechatFormControl("wxWhaleRegenTokenBtn")?.addEventListener("click", () => void saveWhaleWechatConfig({ regenerateToken: true }));
wechatFormControl("wxWhaleToggleTokenBtn")?.addEventListener("click", function() {
  const e = wechatFormControl("wxWhaleTokenInput");
  if (!e)
    return;
  const t = e.type === "password" ? "text" : "password";
  e.type = t;
  this.textContent = t === "password" ? "显示" : "隐藏";
});
wechatFormControl("wxWhaleCopyTokenBtn")?.addEventListener("click", async () => {
  const e = currentWhaleTokenForCopy();
  if (!e) {
    showConsoleToast("当前令牌已脱敏隐藏，可点击「重新生成令牌」获取新明文令牌");
    return;
  }
  const t = await copyTextWithFallback(e);
  showConsoleToast(t ? "已复制 WHALE_BOT_TOKEN 桥接鉴权令牌" : "自动复制失败，请点击「显示」后手动复制");
});
wechatFormControl("wxWhaleCopyLocalBtn")?.addEventListener("click", async () => {
  const e = (wechatFormControl("wxWhaleLocalUrl")?.textContent || "").trim();
  if (!e)
    return;
  const t = await copyTextWithFallback(e);
  showConsoleToast(t ? `已复制本机 WHALE_BOT_URL：${e}` : "自动复制失败，请手动选中地址复制");
});
wechatFormControl("wxWhaleCopyDockerBtn")?.addEventListener("click", async () => {
  const e = (wechatFormControl("wxWhaleDockerUrl")?.textContent || "").trim();
  if (!e)
    return;
  const t = await copyTextWithFallback(e);
  showConsoleToast(t ? `已复制 Docker 容器 WHALE_BOT_URL：${e}` : "自动复制失败，请手动选中地址复制");
});
wechatFormControl("wxWhaleCopyPsCmdBtn")?.addEventListener("click", async () => {
  const e = (wechatFormControl("wxWhaleLocalUrl")?.textContent || "").trim();
  const t = currentWhaleTokenForCopy() || "<填入你的WHALE_BOT_TOKEN>";
  const a = `$env:WHALE_BOT_URL="${e}"; $env:WHALE_BOT_TOKEN="${t}"; python -m bridge`;
  const o = await copyTextWithFallback(a);
  showConsoleToast(o ? "已复制 Windows PowerShell 微信 4.x 桥启动命令" : "复制失败，请手动复制地址与令牌");
});
wechatFormControl("wxWhaleCopyDockerEnvBtn")?.addEventListener("click", async () => {
  const e = (wechatFormControl("wxWhaleDockerUrl")?.textContent || "").trim();
  const t = currentWhaleTokenForCopy() || "<填入你的WHALE_BOT_TOKEN>";
  const a = `-e WHALE_BOT_URL="${e}" -e WHALE_BOT_TOKEN="${t}"`;
  const o = await copyTextWithFallback(a);
  showConsoleToast(o ? "已复制 Docker 容器桥环境变量参数" : "复制失败，请手动复制地址与令牌");
});
wechatFormControl("wxWhaleSyncContactsBtn")?.addEventListener("click", async function() {
  this.disabled = true;
  const e = wechatFormControl("wxWhaleMsg");
  try {
    const t = await api("/api/wechat/whale/refresh-contacts", "POST", {});
    if (t?.ok) {
      renderWhaleWechatPanel(t, { fillForm: false });
      if (e) {
        e.textContent = "已下发联系人同步指令，将在外部桥下次心跳（约 20 秒内）拉取";
        e.className = "meta ok";
      }
      showConsoleToast("已排队微信 4.x 联系人同步指令");
      setTimeout(() => void loadWechatDiscoveredChats({ page: 1 }), 21e3);
    } else if (e) {
      e.textContent = t?.error || "下发同步指令失败";
      e.className = "meta err";
    }
  } finally {
    this.disabled = false;
  }
});
