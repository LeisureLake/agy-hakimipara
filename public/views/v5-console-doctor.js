async function triggerDoctorFix(t, e = null) {
  const o = e ? e.textContent : "";
  if (e) {
    e.disabled = true;
    e.textContent = "修复中…";
  }
  try {
    const a = await api("/api/doctor/fix", "POST", { action: t });
    if (a?.ok) {
      showConsoleToast(`✅ ${a.message || "自愈操作已完成"}`);
      await runConsoleDoctor({ manual: false });
    } else {
      showConsoleToast("❌ 修复失败：" + (a?.error || "未知错误"));
    }
  } catch (a) {
    showConsoleToast("❌ 修复请求失败：" + (a?.message ?? a));
  } finally {
    if (e) {
      e.disabled = false;
      e.textContent = o;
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
    ...t.checks.map((o, a) => {
      const c = o.id || "";
      const i = Object.hasOwn(doctorNames, c) ? doctorNames[c] : "检查项 " + (a + 1);
      return i + " · " + doctorState(o.status);
    }),
    ...e.map((o) => o.label + " · " + o.result)
  ].join("\n");
}
async function doctorSupplement(t, e) {
  const [o, a] = e ? await Promise.all([
    api("/api/system/version").catch(() => null),
    api("/api/extensions").catch(() => null)
  ]) : [null, null];
  const c = a?.ok ? a.extensions : null;
  const i = !Array.isArray(c) ? "未检测" : c.some((f) => f.loadFailed) ? "故障" : c.some((f) => f.enabled) ? "正常" : "未启用";
  const r = String(o?.local?.version || "");
  const l = /^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(r);
  const n = t.storageStatus === "low" ? "故障" : t.storageStatus === "ok" ? "正常" : "未检测";
  return [
    { label: "桥接响应", result: "正常", hint: "本地体检接口可用，不代表 QQ 已登录。", page: "operations", target: "section-maintenance" },
    { label: "存档磁盘", result: n, hint: "检查数据盘可用空间，至少预留 150 MB。升级备份可能需要更多。", page: "operations", target: "section-maintenance" },
    { label: "插件加载", result: i, hint: "检查已启用扩展和加载错误。", page: "operations", target: "section-extensions" },
    { label: "本地版本", result: l ? "正常" : "未检测", hint: l ? r + " · 未查询远端。" : "点击全面体检重读本地版本。", page: "operations", target: "section-maintenance" }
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
  const o = document.getElementById("doctorExtraChecks");
  const a = document.getElementById("doctorPreviewText");
  if (a)
    a.textContent = doctorSafePreview(t, e);
  if (!o)
    return;
  const c = e.map((r) => {
    const l = document.createElement("button");
    l.type = "button";
    l.className = "small";
    l.textContent = r.label + " · " + r.result;
    l.title = r.hint;
    l.onclick = () => setConsolePage(r.page, { focus: true, target: r.target });
    return l;
  });
  const i = document.createElement("div");
  i.className = "meta";
  i.textContent = e.filter((r) => r.result === "故障" || r.label === "本地版本").map((r) => r.hint).join(" ");
  o.replaceChildren(...c, i);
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
  const o = presetNode("doctorScoreBanner");
  const a = presetNode("runDoctorBtn");
  const c = presetNode("doctorCheckedAt");
  if (!e)
    return;
  const i = ++doctorRunId;
  resetDoctorPreview();
  const r = "立即全面体检";
  if (a) {
    a.disabled = true;
    a.textContent = "正在体检…";
  }
  if (t) {
    e.innerHTML = '<div class="meta">正在逐项检测本机链路、端口冲突、沙箱隔离与客户端 MCP 状态…</div>';
  }
  try {
    const l = t ? new Promise((s) => setTimeout(s, 220)) : Promise.resolve();
    const [n] = await Promise.all([api("/api/doctor"), l]);
    if (i !== doctorRunId)
      return;
    if (!n?.ok || !Array.isArray(n.checks)) {
      showDoctorOffline(e);
      return;
    }
    const f = await doctorSupplement(n, t);
    if (i !== doctorRunId)
      return;
    renderDoctorSupplement(n, f);
    lastDoctorReportCache = n;
    let g = 0;
    let u = 0;
    let p = f.filter((s) => s.result === "故障").length;
    for (const s of n.checks) {
      if (s.status === "ok")
        g += 1;
      else if (s.status === "warn")
        u += 1;
      else
        p += 1;
    }
    const C = Number(n.score);
    const y = Number.isFinite(C) ? Number(n.score) : Math.max(0, Math.round((g + u * 0.6) / Math.max(1, n.checks.length) * 100));
    if (o) {
      const s = p > 0 ? "r" : u > 0 ? "b" : "g";
      const h = p > 0 ? "需处理异常" : u > 0 ? "运行良好（有优化建议）" : "基础检查正常";
      const m = Number.isFinite(Number(n.durationMs)) ? ` · 耗时 ${n.durationMs}ms` : "";
      o.hidden = false;
      o.innerHTML = `<div class="wake-monitor-top"><div><strong>基础检查评分：<span style="font-size:16px;color:var(--accent)">${y} / 100</span></strong><span class="meta" style="margin-left:8px">Node ${esc(n.nodeVersion || "")}${esc(m)}</span></div><div style="display:flex;gap:6px;flex-wrap:wrap"><span class="pill ${s}">${h}</span><span class="pill g">${g} 正常</span>` + (u ? `<span class="pill b">${u} 注意</span>` : "") + (p ? `<span class="pill r">${p} 异常</span>` : "") + `</div></div><div class="meta" style="margin-top:4px">${esc(n.summary || `已完成 ${n.checks.length} 项环境与架构体检`)}</div>`;
    }
    e.innerHTML = n.checks.map((s, h) => {
      const m = s.status === "ok" ? "g" : s.status === "warn" ? "b" : "r";
      const b = doctorState(s.status);
      const w = s.title || s.name || `检查项 #${h + 1}`;
      const x = s.detail || s.summary || "";
      const k = Number.isFinite(Number(s.latencyMs)) && Number(s.latencyMs) > 0 ? `<span class="pill">${Number(s.latencyMs)}ms</span>` : "";
      const d = s.quickAction && typeof s.quickAction === "object" ? s.quickAction : null;
      let v = "";
      if (d && d.type === "fix" && d.fixAction) {
        v = `<button type="button" class="small primary" data-doc-fix="${esc(d.fixAction)}">${esc(d.label || "一键修复")}</button>`;
      } else if (d && d.type === "jump" && d.page) {
        v = `<button type="button" class="small" data-doc-jump-page="${esc(d.page)}" data-doc-jump-target="${esc(d.target || "")}">${esc(d.label || "前往设置")}</button>`;
      }
      return `<div class="wake-monitor-item"><div class="wake-monitor-top"><strong>${esc(w)}</strong><div style="display:flex;gap:6px;align-items:center">${k}${v}<span class="pill ${m}">${b}</span></div></div><div class="meta">${esc(x)}</div>` + (s.advice ? `<div class="meta" style="color:var(--accent);margin-top:3px">建议：${esc(s.advice)}</div>` : "") + `</div>`;
    }).join("");
    e.querySelectorAll("[data-doc-fix]").forEach((s) => {
      s.addEventListener("click", () => void triggerDoctorFix(s.dataset.docFix, s));
    });
    e.querySelectorAll("[data-doc-jump-page]").forEach((s) => {
      s.addEventListener("click", () => {
        const h = s.dataset.docJumpPage;
        const m = s.dataset.docJumpTarget;
        if (typeof setConsolePage === "function" && h) {
          setConsolePage(h, { focus: true, target: m });
        }
        if (m) {
          setTimeout(() => {
            presetNode(m)?.scrollIntoView({ behavior: "smooth", block: "start" });
          }, 80);
        }
      });
    });
    if (c) {
      const s = (/* @__PURE__ */ new Date()).toLocaleTimeString("zh-CN", { hour12: false });
      c.textContent = `更新于 ${s}（${y}分 · ${g}/${n.checks.length} 正常）`;
    }
    if (typeof window.staggerRevealCards === "function") {
      window.staggerRevealCards(e.querySelectorAll(".wake-monitor-item"), {
        baseDelay: 15,
        stepMs: 28,
        maxDelay: 240
      });
    }
    if (t) {
      showConsoleToast(`${p ? "⚠️" : "✅"} 体检完成（${y}/100）：${g} 正常，${u} 注意，${p} 异常`);
    }
  } catch (l) {
    if (i === doctorRunId)
      showDoctorOffline(e);
  } finally {
    if (a && i === doctorRunId) {
      a.disabled = false;
      a.textContent = r || "立即全面体检";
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
    const o = presetNode("obCopyMcpRulesMsg");
    const a = t.closest(".ob-copy-box")?.querySelector(".ob-mcp-rule-code");
    if (await copyTextWithFallback(e)) {
      t.textContent = "✅ 已复制";
      if (o) {
        o.textContent = `✅ 已复制 ${e}，粘贴到 Antigravity 设置 → Permissions → MCP 添加为 Allow 即可。`;
        o.className = "meta ok";
      }
      showConsoleToast(`✅ 已复制 ${e}`);
    } else {
      selectElementText(a);
      if (o) {
        o.textContent = `⚠️ 面板剪贴板受限，已为你自动选中 ${e}，直接按 Ctrl+C 复制即可。`;
        o.className = "meta err";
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
  const o = await api("/api/onebot/launcher/config", "POST", e);
  if (o?.ok) {
    renderOneBotLauncher(o, { fillForm: true });
    if (t) {
      t.textContent = "✅ 托管配置已保存";
      t.className = "meta ok";
    }
    showConsoleToast("✅ 协议端后台托管配置已保存");
    return true;
  }
  if (t) {
    t.textContent = "❌ " + (o?.error || "保存失败");
    t.className = "meta err";
  }
  showConsoleToast("❌ " + (o?.error || "保存失败"));
  return false;
}
async function runOneBotLauncherAction(t, e) {
  const o = presetNode("obLauncherMsg");
  if (e)
    e.disabled = true;
  try {
    if (t === "start" || t === "restart") {
      await saveOneBotLauncherConfig();
    }
    const a = await api("/api/onebot/launcher/action", "POST", { action: t });
    if (a?.ok) {
      renderOneBotLauncher(a, { fillForm: false });
      const c = {
        start: "已在后台无黑窗拉起协议端",
        stop: "已停止后台协议端",
        restart: "已重启协议端",
        clear_logs: "已清空接管日志"
      };
      if (o) {
        o.textContent = "✅ " + (c[t] || "操作成功");
        o.className = "meta ok";
      }
      showConsoleToast("✅ " + (c[t] || "操作成功"));
    } else {
      if (o) {
        o.textContent = "❌ " + (a?.error || "操作失败");
        o.className = "meta err";
      }
      showConsoleToast("❌ " + (a?.error || "操作失败"));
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
