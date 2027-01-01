async function triggerDoctorFix(t, e = null) {
  const s = e ? e.textContent : "";
  if (e) {
    e.disabled = true;
    e.textContent = "修复中…";
  }
  try {
    const n = await api("/api/doctor/fix", "POST", { action: t });
    if (n?.ok) {
      showConsoleToast(`✅ ${n.message || "自愈操作已完成"}`);
      await runConsoleDoctor({ manual: false });
    } else {
      showConsoleToast("❌ 修复失败：" + (n?.error || "未知错误"));
    }
  } catch (n) {
    showConsoleToast("❌ 修复请求失败：" + (n?.message ?? n));
  } finally {
    if (e) {
      e.disabled = false;
      e.textContent = s;
    }
  }
}
const doctorNames = {
  node_sqlite: "运行环境与数据库",
  console_port: "控制台端口",
  onebot_napcat: "QQ 连接",
  whitelist_guard: "账号与白名单",
  antigravity_engine: "推理引擎",
  client_mcp_guard: "MCP 防护",
  ffmpeg_media: "媒体工具",
  security_sandbox_ssrf: "扩展沙箱",
  sqlite_wal_health: "记忆与 WAL",
  elastic_rollover_eco: "会话轮转"
};
function doctorState(t) {
  switch (t) {
    case "ok":
      return "正常";
    case "warn":
      return "注意";
    case "fail":
    case "error":
      return "故障";
    case "disabled":
      return "未启用";
    default:
      return "未检测";
  }
}
function doctorSafePreview(t, e) {
  return [
    "AGY 哈基米 · 只读体检",
    ...t.checks.map((s, n) => {
      const i = s.id || "";
      const l = Object.hasOwn(doctorNames, i) ? doctorNames[i] : "检查项 " + (n + 1);
      return l + " · " + doctorState(s.status);
    }),
    ...e.map((s) => s.label + " · " + s.result)
  ].join("\n");
}
async function doctorSupplement(t, e) {
  const [s, n] = e ? await Promise.all([
    api("/api/system/version").catch(() => null),
    api("/api/extensions").catch(() => null)
  ]) : [null, null];
  const i = n?.ok ? n.extensions : null;
  const l = !Array.isArray(i) ? "未检测" : i.some((c) => c.loadFailed) ? "故障" : i.some((c) => c.enabled) ? "正常" : "未启用";
  const r = String(s?.local?.version || "");
  const d = /^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(r);
  function a(c) {
    const p = Date.parse(c?.local?.installedAt || "");
    const v = (o) => Number(o) > 0 && Number(o) < p;
    if (v(c?.bootAt))
      return "桥接启动早于安装。空闲时重启桥接并重开相关宿主窗口。";
    const h = c?.ownerState?.attachedMcpClients;
    if (Array.isArray(h) && h.some((o) => v(o?.attachedAt))) {
      return "MCP 控制台接入早于安装。请保存工作并重开相关宿主窗口。";
    }
    return "";
  }
  const y = a(s);
  const m = t.storageStatus === "low" ? "故障" : t.storageStatus === "ok" ? "正常" : "未检测";
  return [
    { label: "桥接响应", result: "正常", hint: "本地体检接口可用，不代表 QQ 已登录。", page: "operations", target: "section-maintenance" },
    { label: "存档磁盘", result: m, hint: "检查数据盘可用空间，至少预留 150 MB。升级备份可能需要更多。", page: "operations", target: "section-maintenance" },
    { label: "插件加载", result: l, hint: "检查已启用扩展和加载错误。", page: "operations", target: "section-extensions" },
    { label: "本地版本", result: y ? "待重启" : d ? "正常" : "未检测", hint: y || (d ? r + " · 未查询远端。" : "点击全面体检重读本地版本。"), page: "operations", target: "section-maintenance" }
  ];
}
function resetDoctorPreview() {
  lastDoctorReportCache = null;
  document.getElementById("doctorPreview")?.setAttribute("hidden", "");
  document.getElementById("doctorPreviewText")?.replaceChildren();
  document.getElementById("doctorExtraChecks")?.replaceChildren();
  document.getElementById("doctorScoreBanner")?.setAttribute("hidden", "");
  document.getElementById("doctorCheckedAt")?.replaceChildren();
}
function renderDoctorSupplement(t, e) {
  const s = document.getElementById("doctorExtraChecks");
  const n = document.getElementById("doctorPreviewText");
  if (n)
    n.textContent = doctorSafePreview(t, e);
  if (!s)
    return;
  const i = e.map((r) => {
    const d = document.createElement("button");
    d.type = "button";
    d.className = "small";
    d.textContent = r.label + " · " + r.result;
    d.title = r.hint;
    d.onclick = () => setConsolePage(r.page, { focus: true, target: r.target });
    return d;
  });
  const l = document.createElement("div");
  l.className = "meta";
  l.textContent = e.filter((r) => r.result === "故障" || r.label === "本地版本").map((r) => r.hint).join(" ");
  s.replaceChildren(...i, l);
}
function showDoctorOffline(t) {
  t.innerHTML = '<div class="meta err">桥接未检测到有效响应。请检查本地桥接是否运行、控制台端口和网络，恢复后重新检测。</div><button type="button" class="small">重新检测</button>';
  const e = t.querySelector("button");
  if (e)
    e.onclick = () => void runConsoleDoctor({ manual: true });
}
let doctorRunId = 0;
async function runConsoleDoctor({ manual: t = false } = {}) {
  const e = presetNode("doctorReportBox");
  const s = presetNode("doctorScoreBanner");
  const n = presetNode("runDoctorBtn");
  const i = presetNode("doctorCheckedAt");
  if (!e)
    return;
  const l = ++doctorRunId;
  resetDoctorPreview();
  const r = "立即全面体检";
  if (n) {
    n.disabled = true;
    n.textContent = "正在体检…";
  }
  if (t) {
    e.innerHTML = '<div class="meta">正在逐项检测本机链路、端口冲突、沙箱隔离与客户端 MCP 状态…</div>';
  }
  try {
    const d = t ? new Promise((o) => setTimeout(o, 220)) : Promise.resolve();
    const [a] = await Promise.all([api("/api/doctor"), d]);
    if (l !== doctorRunId)
      return;
    if (!a?.ok || !Array.isArray(a.checks)) {
      showDoctorOffline(e);
      return;
    }
    const y = await doctorSupplement(a, t);
    if (l !== doctorRunId)
      return;
    renderDoctorSupplement(a, y);
    lastDoctorReportCache = a;
    let m = 0;
    let c = 0;
    let p = y.filter((o) => o.result === "故障").length;
    for (const o of a.checks) {
      if (o.status === "ok")
        m += 1;
      else if (o.status === "warn")
        c += 1;
      else
        p += 1;
    }
    const v = Number(a.score);
    const h = Number.isFinite(v) ? Number(a.score) : Math.max(0, Math.round((m + c * 0.6) / Math.max(1, a.checks.length) * 100));
    if (s) {
      const o = p > 0 ? "r" : c > 0 ? "b" : "g";
      const g = p > 0 ? "需处理异常" : c > 0 ? "运行良好（有优化建议）" : "基础检查正常";
      const f = Number.isFinite(Number(a.durationMs)) ? ` · 耗时 ${a.durationMs}ms` : "";
      s.hidden = false;
      s.innerHTML = `<div class="wake-monitor-top"><div><strong>基础检查评分：<span style="font-size:16px;color:var(--accent)">${h} / 100</span></strong><span class="meta" style="margin-left:8px">Node ${esc(a.nodeVersion || "")}${esc(f)}</span></div><div style="display:flex;gap:6px;flex-wrap:wrap"><span class="pill ${o}">${g}</span><span class="pill g">${m} 正常</span>` + (c ? `<span class="pill b">${c} 注意</span>` : "") + (p ? `<span class="pill r">${p} 异常</span>` : "") + `</div></div><div class="meta" style="margin-top:4px">${esc(a.summary || `已完成 ${a.checks.length} 项环境与架构体检`)}</div>`;
    }
    e.innerHTML = a.checks.map((o, g) => {
      const f = o.status === "ok" ? "g" : o.status === "warn" ? "b" : "r";
      const C = doctorState(o.status);
      const w = o.title || o.name || `检查项 #${g + 1}`;
      const x = o.detail || o.summary || "";
      const k = Number.isFinite(Number(o.latencyMs)) && Number(o.latencyMs) > 0 ? `<span class="pill">${Number(o.latencyMs)}ms</span>` : "";
      const u = o.quickAction && typeof o.quickAction === "object" ? o.quickAction : null;
      let b = "";
      if (u && u.type === "fix" && u.fixAction) {
        b = `<button type="button" class="small primary" data-doc-fix="${esc(u.fixAction)}">${esc(u.label || "一键修复")}</button>`;
      } else if (u && u.type === "jump" && u.page) {
        b = `<button type="button" class="small" data-doc-jump-page="${esc(u.page)}" data-doc-jump-target="${esc(u.target || "")}">${esc(u.label || "前往设置")}</button>`;
      }
      return `<div class="wake-monitor-item"><div class="wake-monitor-top"><strong>${esc(w)}</strong><div style="display:flex;gap:6px;align-items:center">${k}${b}<span class="pill ${f}">${C}</span></div></div><div class="meta">${esc(x)}</div>` + (o.advice ? `<div class="meta" style="color:var(--accent);margin-top:3px">建议：${esc(o.advice)}</div>` : "") + `</div>`;
    }).join("");
    e.querySelectorAll("[data-doc-fix]").forEach((o) => {
      o.addEventListener("click", () => void triggerDoctorFix(o.dataset.docFix, o));
    });
    e.querySelectorAll("[data-doc-jump-page]").forEach((o) => {
      o.addEventListener("click", () => {
        const g = o.dataset.docJumpPage;
        const f = o.dataset.docJumpTarget;
        if (typeof setConsolePage === "function" && g) {
          setConsolePage(g, { focus: true, target: f });
        }
        if (f) {
          setTimeout(() => {
            presetNode(f)?.scrollIntoView({ behavior: "smooth", block: "start" });
          }, 80);
        }
      });
    });
    if (i) {
      const o = (/* @__PURE__ */ new Date()).toLocaleTimeString("zh-CN", { hour12: false });
      i.textContent = `更新于 ${o}（${h}分 · ${m}/${a.checks.length} 正常）`;
    }
    if (typeof window.staggerRevealCards === "function") {
      window.staggerRevealCards(e.querySelectorAll(".wake-monitor-item"), {
        baseDelay: 15,
        stepMs: 28,
        maxDelay: 240
      });
    }
    if (t) {
      showConsoleToast(`${p ? "⚠️" : "✅"} 体检完成（${h}/100）：${m} 正常，${c} 注意，${p} 异常`);
    }
  } catch (d) {
    if (l === doctorRunId)
      showDoctorOffline(e);
  } finally {
    if (n && l === doctorRunId) {
      n.disabled = false;
      n.textContent = r || "立即全面体检";
    }
  }
}
presetNode("runDoctorBtn")?.addEventListener("click", () => void runConsoleDoctor({ manual: true }));
presetNode("doctorAutoHealBtn")?.addEventListener("click", function() {
  void triggerDoctorFix("auto_heal", this);
});
presetNode("doctorCopyReportBtn")?.addEventListener("click", async () => {
  if (!lastDoctorReportCache || !Array.isArray(lastDoctorReportCache.checks)) {
    await runConsoleDoctor({ manual: false });
  }
  const t = lastDoctorReportCache;
  if (!t || !Array.isArray(t.checks)) {
    showConsoleToast("⚠️ 暂无可复制的体检报告");
    return;
  }
  const e = document.getElementById("doctorPreview");
  if (e)
    e.hidden = false;
  document.getElementById("doctorPreviewText")?.focus();
});
presetNode("doctorClosePreviewBtn")?.addEventListener("click", () => {
  document.getElementById("doctorPreview")?.setAttribute("hidden", "");
});
presetNode("doctorConfirmCopyBtn")?.addEventListener("click", async () => {
  const t = document.getElementById("doctorPreviewText")?.textContent;
  if (!t || !lastDoctorReportCache)
    return;
  if (await copyTextWithFallback(t)) {
    showConsoleToast("📋 已复制预览中的脱敏体检报告");
  } else {
    showConsoleToast("⚠️ 面板剪贴板受限，请重试");
  }
});
void runConsoleDoctor({ manual: false });
document.querySelectorAll("#obMcpAllowRulesList [data-copy-mcp-rule]").forEach((t) => {
  t.addEventListener("click", async () => {
    const e = t.getAttribute("data-copy-mcp-rule") || "";
    const s = presetNode("obCopyMcpRulesMsg");
    const n = t.closest(".ob-copy-box")?.querySelector(".ob-mcp-rule-code");
    if (await copyTextWithFallback(e)) {
      t.textContent = "✅ 已复制";
      if (s) {
        s.textContent = `✅ 已复制 ${e}，粘贴到 Antigravity 设置 → Permissions → MCP 添加为 Allow 即可。`;
        s.className = "meta ok";
      }
      showConsoleToast(`✅ 已复制 ${e}`);
    } else {
      selectElementText(n);
      if (s) {
        s.textContent = `⚠️ 面板剪贴板受限，已为你自动选中 ${e}，直接按 Ctrl+C 复制即可。`;
        s.className = "meta err";
      }
      showConsoleToast(`已选中 ${e}，请按 Ctrl+C 复制`);
    }
  });
});
presetNode("obCopyMcpRulesBtn")?.addEventListener("click", async () => {
  const t = "agy-hakimipara_onebot/*\nagy-hakimipara_onebot-host/*\nagy-hakimipara_web-search-safe/*";
  const e = presetNode("obCopyMcpRulesMsg");
  if (await copyTextWithFallback(t)) {
    if (e) {
      e.textContent = "✅ 已复制全部 3 条规则！请前往 Antigravity 设置 → Permissions → MCP 中逐条添加为 Allow。";
      e.className = "meta ok";
    }
    showConsoleToast("✅ 已复制 3 条客户端 MCP Allow 放行规则");
  } else {
    if (e) {
      e.textContent = "⚠️ 面板剪贴板受限，可点击上方各行「复制」按钮选中单条规则后按 Ctrl+C 复制。";
      e.className = "meta err";
    }
  }
});
presetNode("obMarkMcpDoneBtn")?.addEventListener("click", () => {
  const t = !isObMcpAllowDone();
  setObMcpAllowDone(t);
  renderObMcpChecklistItem();
  showConsoleToast(t ? "✅ 已确认 MCP 放行规则（清单项已折叠）" : "已重新展开 MCP 放行规则");
});
async function saveOneBotLauncherConfig() {
  const t = presetNode("obLauncherMsg");
  const e = {
    enabled: Boolean(presetNode("obLauncherEnabled")?.checked),
    autoRestart: Boolean(presetNode("obLauncherAutoRestart")?.checked),
    executablePath: presetNode("obLauncherPath")?.value?.trim() || "",
    args: presetNode("obLauncherArgs")?.value?.trim() || "",
    cwd: presetNode("obLauncherCwd")?.value?.trim() || ""
  };
  const s = await api("/api/onebot/launcher/config", "POST", e);
  if (s?.ok) {
    renderOneBotLauncher(s, { fillForm: true });
    if (t) {
      t.textContent = "✅ 托管配置已保存";
      t.className = "meta ok";
    }
    showConsoleToast("✅ 协议端后台托管配置已保存");
    return true;
  }
  if (t) {
    t.textContent = "❌ " + (s?.error || "保存失败");
    t.className = "meta err";
  }
  showConsoleToast("❌ " + (s?.error || "保存失败"));
  return false;
}
async function runOneBotLauncherAction(t, e) {
  const s = presetNode("obLauncherMsg");
  if (e)
    e.disabled = true;
  try {
    if (t === "start" || t === "restart") {
      await saveOneBotLauncherConfig();
    }
    const n = await api("/api/onebot/launcher/action", "POST", { action: t });
    if (n?.ok) {
      renderOneBotLauncher(n, { fillForm: false });
      const i = {
        start: "已在后台无黑窗拉起协议端",
        stop: "已停止后台协议端",
        restart: "已重启协议端",
        clear_logs: "已清空接管日志"
      };
      if (s) {
        s.textContent = "✅ " + (i[t] || "操作成功");
        s.className = "meta ok";
      }
      showConsoleToast("✅ " + (i[t] || "操作成功"));
    } else {
      if (s) {
        s.textContent = "❌ " + (n?.error || "操作失败");
        s.className = "meta err";
      }
      showConsoleToast("❌ " + (n?.error || "操作失败"));
    }
  } finally {
    if (e)
      e.disabled = false;
  }
}
presetNode("obLauncherSaveBtn")?.addEventListener("click", () => void saveOneBotLauncherConfig());
presetNode("obLauncherStartBtn")?.addEventListener("click", function() {
  void runOneBotLauncherAction("start", this);
});
presetNode("obLauncherRestartBtn")?.addEventListener("click", function() {
  void runOneBotLauncherAction("restart", this);
});
presetNode("obLauncherStopBtn")?.addEventListener("click", function() {
  void runOneBotLauncherAction("stop", this);
});
presetNode("obLauncherRefreshBtn")?.addEventListener("click", () => void loadOneBotLauncherPanel({ fillForm: false }));
presetNode("obLauncherClearLogBtn")?.addEventListener("click", function() {
  void runOneBotLauncherAction("clear_logs", this);
});
