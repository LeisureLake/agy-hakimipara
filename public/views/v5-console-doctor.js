async function triggerDoctorFix(e, t = null) {
  const s = t ? t.textContent : "";
  if (t) {
    t.disabled = true;
    t.textContent = "修复中…";
  }
  try {
    const a = await api("/api/doctor/fix", "POST", { action: e });
    if (a?.ok) {
      showConsoleToast(`✅ ${a.message || "自愈操作已完成"}`);
      await runConsoleDoctor({ manual: false });
    } else {
      showConsoleToast("❌ 修复失败：" + (a?.error || "未知错误"));
    }
  } catch (a) {
    showConsoleToast("❌ 修复请求失败：" + (a?.message ?? a));
  } finally {
    if (t) {
      t.disabled = false;
      t.textContent = s;
    }
  }
}
async function runConsoleDoctor({ manual: e = false } = {}) {
  const t = presetNode("doctorReportBox");
  const s = presetNode("doctorScoreBanner");
  const a = presetNode("runDoctorBtn");
  const c = presetNode("doctorCheckedAt");
  if (!t)
    return;
  const C = a ? a.textContent : "立即全面体检";
  if (a) {
    a.disabled = true;
    a.textContent = "正在体检…";
  }
  if (e) {
    t.innerHTML = '<div class="meta">正在逐项检测本机链路、端口冲突、沙箱隔离与客户端 MCP 状态…</div>';
  }
  try {
    const d = e ? new Promise((o) => setTimeout(o, 220)) : Promise.resolve();
    const [r] = await Promise.all([api("/api/doctor"), d]);
    if (!r || !Array.isArray(r.checks)) {
      const o = r?.error || "未知错误";
      t.innerHTML = `<div class="meta err">体检接口异常：${esc(o)}</div>`;
      if (e)
        showConsoleToast("❌ 体检失败：" + (r?.error || "未知错误"));
      return;
    }
    lastDoctorReportCache = r;
    let m = 0;
    let i = 0;
    let l = 0;
    for (const o of r.checks) {
      if (o.status === "ok")
        m += 1;
      else if (o.status === "warn")
        i += 1;
      else
        l += 1;
    }
    const v = Number(r.score);
    const f = Number.isFinite(v) ? Number(r.score) : Math.max(0, Math.round((m + i * 0.6) / Math.max(1, r.checks.length) * 100));
    if (s) {
      const o = l > 0 ? "r" : i > 0 ? "b" : "g";
      const p = l > 0 ? "需处理异常" : i > 0 ? "运行良好（有优化建议）" : "全链路健康";
      const u = Number.isFinite(Number(r.durationMs)) ? ` · 耗时 ${r.durationMs}ms` : "";
      s.hidden = false;
      s.innerHTML = `<div class="wake-monitor-top"><div><strong>健康度评分：<span style="font-size:16px;color:var(--accent)">${f} / 100</span></strong><span class="meta" style="margin-left:8px">Node ${esc(r.nodeVersion || "")}${esc(u)}</span></div><div style="display:flex;gap:6px;flex-wrap:wrap"><span class="pill ${o}">${p}</span><span class="pill g">${m} 正常</span>` + (i ? `<span class="pill b">${i} 注意</span>` : "") + (l ? `<span class="pill r">${l} 异常</span>` : "") + `</div></div><div class="meta" style="margin-top:4px">${esc(r.summary || `已完成 ${r.checks.length} 项环境与架构体检`)}</div>`;
    }
    t.innerHTML = r.checks.map((o, p) => {
      const u = o.status === "ok" ? "g" : o.status === "warn" ? "b" : "r";
      const y = o.status === "ok" ? "正常" : o.status === "warn" ? "注意" : "异常";
      const b = o.title || o.name || `检查项 #${p + 1}`;
      const g = o.detail || o.summary || "";
      const w = Number.isFinite(Number(o.latencyMs)) && Number(o.latencyMs) > 0 ? `<span class="pill">${Number(o.latencyMs)}ms</span>` : "";
      const n = o.quickAction && typeof o.quickAction === "object" ? o.quickAction : null;
      let h = "";
      if (n && n.type === "fix" && n.fixAction) {
        h = `<button type="button" class="small primary" data-doc-fix="${esc(n.fixAction)}">${esc(n.label || "一键修复")}</button>`;
      } else if (n && n.type === "jump" && n.page) {
        h = `<button type="button" class="small" data-doc-jump-page="${esc(n.page)}" data-doc-jump-target="${esc(n.target || "")}">${esc(n.label || "前往设置")}</button>`;
      }
      return `<div class="wake-monitor-item"><div class="wake-monitor-top"><strong>${esc(b)}</strong><div style="display:flex;gap:6px;align-items:center">${w}${h}<span class="pill ${u}">${y}</span></div></div><div class="meta">${esc(g)}</div>` + (o.advice ? `<div class="meta" style="color:var(--accent);margin-top:3px">建议：${esc(o.advice)}</div>` : "") + `</div>`;
    }).join("");
    t.querySelectorAll("[data-doc-fix]").forEach((o) => {
      o.addEventListener("click", () => void triggerDoctorFix(o.dataset.docFix, o));
    });
    t.querySelectorAll("[data-doc-jump-page]").forEach((o) => {
      o.addEventListener("click", () => {
        const p = o.dataset.docJumpPage;
        const u = o.dataset.docJumpTarget;
        if (typeof setConsolePage === "function" && p) {
          setConsolePage(p, { focus: true });
        }
        if (u) {
          setTimeout(() => {
            presetNode(u)?.scrollIntoView({ behavior: "smooth", block: "start" });
          }, 80);
        }
      });
    });
    if (c) {
      const o = (/* @__PURE__ */ new Date()).toLocaleTimeString("zh-CN", { hour12: false });
      c.textContent = `更新于 ${o}（${f}分 · ${m}/${r.checks.length} 正常）`;
    }
    if (typeof window.staggerRevealCards === "function") {
      window.staggerRevealCards(t.querySelectorAll(".wake-monitor-item"), {
        baseDelay: 15,
        stepMs: 28,
        maxDelay: 240
      });
    }
    if (e) {
      showConsoleToast(`${l ? "⚠️" : "✅"} 体检完成（${f}/100）：${m} 正常，${i} 注意，${l} 异常`);
    }
  } catch (d) {
    t.innerHTML = `<div class="meta err">体检请求失败：${esc(d?.message ?? d)}</div>`;
    if (e)
      showConsoleToast("❌ 体检请求失败：" + (d?.message ?? d));
  } finally {
    if (a) {
      a.disabled = false;
      a.textContent = C || "立即全面体检";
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
  const e = lastDoctorReportCache;
  if (!e || !Array.isArray(e.checks)) {
    showConsoleToast("⚠️ 暂无可复制的体检报告");
    return;
  }
  const t = [
    `### AGY哈基米 · 环境与架构体检报告 (${e.score ?? "-"} / 100)`,
    `- 时间：${e.checkedAt || (/* @__PURE__ */ new Date()).toISOString()} · Node ${e.nodeVersion || ""} · 耗时 ${e.durationMs ?? 0}ms`,
    `- 结论：${redactDoctorText(e.summary || "")}`,
    "",
    ...e.checks.map((s) => {
      const a = s.status === "ok" ? "✅" : s.status === "warn" ? "⚠️" : "❌";
      const c = s.advice ? ` （建议：${redactDoctorText(s.advice)}）` : "";
      return `- ${a} **${s.title || s.name}**：${redactDoctorText(s.detail || s.summary || "")}${c}`;
    })
  ];
  if (await copyTextWithFallback(t.join("\n"))) {
    showConsoleToast("📋 已复制脱敏后的 Markdown 体检报告");
  } else {
    showConsoleToast("⚠️ 面板剪贴板受限，请重试");
  }
});
void runConsoleDoctor({ manual: false });
document.querySelectorAll("#obMcpAllowRulesList [data-copy-mcp-rule]").forEach((e) => {
  e.addEventListener("click", async () => {
    const t = e.getAttribute("data-copy-mcp-rule") || "";
    const s = presetNode("obCopyMcpRulesMsg");
    const a = e.closest(".ob-copy-box")?.querySelector(".ob-mcp-rule-code");
    if (await copyTextWithFallback(t)) {
      e.textContent = "✅ 已复制";
      if (s) {
        s.textContent = `✅ 已复制 ${t}，粘贴到 Antigravity 设置 → Permissions → MCP 添加为 Allow 即可。`;
        s.className = "meta ok";
      }
      showConsoleToast(`✅ 已复制 ${t}`);
    } else {
      selectElementText(a);
      if (s) {
        s.textContent = `⚠️ 面板剪贴板受限，已为你自动选中 ${t}，直接按 Ctrl+C 复制即可。`;
        s.className = "meta err";
      }
      showConsoleToast(`已选中 ${t}，请按 Ctrl+C 复制`);
    }
  });
});
presetNode("obCopyMcpRulesBtn")?.addEventListener("click", async () => {
  const e = "agy-hakimipara_onebot/*\nagy-hakimipara_onebot-host/*\nagy-hakimipara_web-search-safe/*";
  const t = presetNode("obCopyMcpRulesMsg");
  if (await copyTextWithFallback(e)) {
    if (t) {
      t.textContent = "✅ 已复制全部 3 条规则！请前往 Antigravity 设置 → Permissions → MCP 中逐条添加为 Allow。";
      t.className = "meta ok";
    }
    showConsoleToast("✅ 已复制 3 条客户端 MCP Allow 放行规则");
  } else {
    if (t) {
      t.textContent = "⚠️ 面板剪贴板受限，可点击上方各行「复制」按钮选中单条规则后按 Ctrl+C 复制。";
      t.className = "meta err";
    }
  }
});
presetNode("obMarkMcpDoneBtn")?.addEventListener("click", () => {
  const e = !isObMcpAllowDone();
  setObMcpAllowDone(e);
  renderObMcpChecklistItem();
  showConsoleToast(e ? "✅ 已确认 MCP 放行规则（清单项已折叠）" : "已重新展开 MCP 放行规则");
});
async function saveOneBotLauncherConfig() {
  const e = presetNode("obLauncherMsg");
  const t = {
    enabled: Boolean(presetNode("obLauncherEnabled")?.checked),
    autoRestart: Boolean(presetNode("obLauncherAutoRestart")?.checked),
    executablePath: presetNode("obLauncherPath")?.value?.trim() || "",
    args: presetNode("obLauncherArgs")?.value?.trim() || "",
    cwd: presetNode("obLauncherCwd")?.value?.trim() || ""
  };
  const s = await api("/api/onebot/launcher/config", "POST", t);
  if (s?.ok) {
    renderOneBotLauncher(s, { fillForm: true });
    if (e) {
      e.textContent = "✅ 托管配置已保存";
      e.className = "meta ok";
    }
    showConsoleToast("✅ 协议端后台托管配置已保存");
    return true;
  }
  if (e) {
    e.textContent = "❌ " + (s?.error || "保存失败");
    e.className = "meta err";
  }
  showConsoleToast("❌ " + (s?.error || "保存失败"));
  return false;
}
async function runOneBotLauncherAction(e, t) {
  const s = presetNode("obLauncherMsg");
  if (t)
    t.disabled = true;
  try {
    if (e === "start" || e === "restart") {
      await saveOneBotLauncherConfig();
    }
    const a = await api("/api/onebot/launcher/action", "POST", { action: e });
    if (a?.ok) {
      renderOneBotLauncher(a, { fillForm: false });
      const c = {
        start: "已在后台无黑窗拉起协议端",
        stop: "已停止后台协议端",
        restart: "已重启协议端",
        clear_logs: "已清空接管日志"
      };
      if (s) {
        s.textContent = "✅ " + (c[e] || "操作成功");
        s.className = "meta ok";
      }
      showConsoleToast("✅ " + (c[e] || "操作成功"));
    } else {
      if (s) {
        s.textContent = "❌ " + (a?.error || "操作失败");
        s.className = "meta err";
      }
      showConsoleToast("❌ " + (a?.error || "操作失败"));
    }
  } finally {
    if (t)
      t.disabled = false;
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
