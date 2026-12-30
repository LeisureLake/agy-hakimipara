function initOpsPanels(r) {
  const d = {
    wake: "唤醒",
    image: "生图",
    voice: "语音",
    task: "任务"
  };
  const l = {
    blocked: "已拦截",
    degraded: "已降级",
    passed: "已触发",
    error: "失败"
  };
  const m = (o) => {
    const e = new Date(Number(o) || Date.now());
    const f = String(e.getHours()).padStart(2, "0");
    const c = String(e.getMinutes()).padStart(2, "0");
    const p = String(e.getSeconds()).padStart(2, "0");
    return `${f}:${c}:${p}`;
  };
  function u(o) {
    if (!o || !o.view)
      return;
    if (typeof setConsolePage === "function") {
      setConsolePage(o.view);
    }
    if (o.targetId) {
      setTimeout(() => {
        const e = opsNode(o.targetId);
        if (e) {
          e.scrollIntoView?.({ behavior: "smooth", block: "center" });
          e.classList?.add("ops-highlight-pulse");
          setTimeout(() => e.classList?.remove("ops-highlight-pulse"), 1800);
        }
      }, 120);
    }
  }
  const a = { ...r, CAT_LABEL: d, OUTCOME_LABEL: l, fmtTime: m, jumpToHint: u };
  bindFeedbackQr(r);
  const i = bindLiveOps(a);
  const n = bindOpsDrawer(a);
  const s = bindSnapshotTools(r);
  function t() {
    setInterval(() => {
      const o = opsNode("section-live");
      if (o && !o.hidden && o.offsetParent !== null) {
        const e = opsNode("liveDecisionPanel");
        void i({ includeDecisions: Boolean(e && !e.hidden) });
      }
    }, 4e3);
  }
  t();
  setTimeout(() => {
    void i({ includeDecisions: true });
    void s();
  }, 800);
  window.__hakimiOpsHub = {
    refreshLiveOpsBar: i,
    loadConfigSnapshots: s,
    loadSessionWorkspaceIntoDrawer: n
  };
}
function bindFeedbackQr({ safeApi: r }) {
  const d = /* @__PURE__ */ new Set();
  async function l() {
    const m = document.querySelectorAll("img[data-cat-lazy-asset]");
    for (const u of Array.from(m)) {
      const a = u.getAttribute("data-cat-lazy-asset");
      if (!a || d.has(a))
        continue;
      d.add(a);
      try {
        const i = await r(`/api/console/asset?name=${encodeURIComponent(a)}`);
        if (i?.ok && i.dataUri) {
          document.querySelectorAll(`img[data-cat-lazy-asset="${a}"]`).forEach((n) => {
            n.src = i.dataUri;
            n.removeAttribute("data-cat-lazy-asset");
          });
        } else {
          d.delete(a);
        }
      } catch {
        d.delete(a);
      }
    }
  }
  document.addEventListener("click", (m) => {
    if (m.target?.closest?.("#openFeedbackBtn")) {
      void l();
    }
  });
}
function bindLiveOps(r) {
  const { safeApi: d, notify: l, jumpToHint: m } = r;
  let u = "";
  const { renderActiveTurnsAndQuotas: a, renderDecisionPanel: i } = createOpsPanels(r);
  async function n({ includeDecisions: s = true } = {}) {
    try {
      const t = [d("/api/ops/active-turns-and-quotas")];
      if (s) {
        const f = u ? `?category=${encodeURIComponent(u)}&limit=30` : "?limit=30";
        t.push(d(`/api/ops/decisions${f}`));
      }
      const [o, e] = await Promise.allSettled(t);
      if (o.status === "fulfilled" && o.value?.ok) {
        a(o.value);
      }
      if (s && e?.status === "fulfilled" && e.value?.ok) {
        i(e.value);
      }
    } catch {
      globalThis.noteFallback?.("ops-hub:fallback:refreshLiveOpsBar.safeApi");
    }
  }
  opsNode("liveDecisionToggleBtn")?.addEventListener("click", () => {
    const s = opsNode("liveDecisionPanel");
    if (!s)
      return;
    s.hidden = !s.hidden;
    if (!s.hidden)
      void n({ includeDecisions: true });
  });
  opsNode("liveDecisionRefreshBtn")?.addEventListener("click", () => {
    void n({ includeDecisions: true });
  });
  opsNode("liveDecisionClearBtn")?.addEventListener("click", async () => {
    const s = await d("/api/ops/decisions/clear", "POST", {});
    if (s?.ok) {
      l("已清空决策追踪记录");
      void n({ includeDecisions: true });
    }
  });
  opsNode("liveQuotaResetBtn")?.addEventListener("click", async () => {
    const s = await d("/api/ops/quotas/reset", "POST", { scope: "all" });
    if (s?.ok) {
      l(`✅ 已清零内存发送限流冷却（重置 ${Number(s.clearedImage) || 0} 个会话）`);
      void n({ includeDecisions: false });
    } else {
      l("❌ 清零失败：" + (s?.error || "未知错误"));
    }
  });
  opsNode("liveDecisionFilters")?.addEventListener("click", (s) => {
    const t = s.target.closest("button[data-ops-cat]");
    if (!t)
      return;
    u = t.dataset.opsCat || "";
    document.querySelectorAll("#liveDecisionFilters button[data-ops-cat]").forEach((o) => {
      o.classList.toggle("is-active", o === t);
    });
    void n({ includeDecisions: true });
  });
  opsNode("liveDecisionList")?.addEventListener("click", (s) => {
    const t = s.target.closest("button[data-ops-hint-idx]");
    if (!t)
      return;
    const o = opsNode("liveDecisionList");
    const e = o?._lastEntries?.[Number(t.dataset.opsHintIdx)];
    if (e?.actionHint)
      m(e.actionHint);
  });
  opsNode("liveActiveTurnsWrap")?.addEventListener("click", async (s) => {
    const t = s.target.closest("button[data-ops-abort-key]");
    if (!t)
      return;
    const o = t.dataset.opsAbortKey;
    if (!o)
      return;
    t.disabled = true;
    try {
      const e = await d("/api/live/abort", "POST", { key: o });
      l(e?.ok ? `已中止 ${o} 当前回合` : `中止失败：${e?.error || "未知错误"}`);
      void n({ includeDecisions: false });
    } catch (e) {
      l("中止失败：" + (e?.message ?? e));
    } finally {
      t.disabled = false;
    }
  });
  return n;
}
function bindOpsDrawer(r) {
  const { safeApi: d, notify: l, jumpToHint: m } = r;
  let u = "";
  const { loadSessionWorkspaceIntoDrawer: a } = createWorkspaceDrawer(r);
  opsNode("sdModelSelect")?.addEventListener("change", async function() {
    const n = u || (typeof activeSessionDrawerKey !== "undefined" ? activeSessionDrawerKey : "");
    if (!n)
      return;
    const s = this.value;
    try {
      const t = await d("/api/engine/session-model", "POST", s ? { key: n, model: s } : { key: n, inherit: true });
      const o = opsNode("sdRoleMsg");
      if (t?.ok) {
        if (o)
          o.textContent = s ? `✅ 专属模型已设为 ${s}` : "✅ 已恢复跟随全局模型";
        l(s ? `已保存 ${n} 专属模型` : `已恢复 ${n} 全局模型`);
      } else if (o) {
        o.textContent = `❌ 保存失败：${t?.error || "未知错误"}`;
      }
    } catch (t) {
      l("❌ 模型覆写失败：" + (t?.message ?? t));
    }
  });
  opsNode("sdJumpStyleBtn")?.addEventListener("click", () => {
    if (typeof closeSessionDetailDrawer === "function")
      closeSessionDetailDrawer();
    m({ view: "persona", targetId: "section-group-styles" });
  });
  opsNode("sdJumpMemoryBtn")?.addEventListener("click", () => {
    if (typeof closeSessionDetailDrawer === "function")
      closeSessionDetailDrawer();
    m({ view: "memory" });
  });
  const i = opsNode("sessionDetailDrawer");
  if (i && typeof MutationObserver !== "undefined") {
    const n = new MutationObserver(() => {
      if (i.hidden || !i.classList.contains("is-open"))
        return;
      const s = String(opsNode("sdSub")?.textContent || "").trim();
      const t = s.split("·")[0].trim();
      if (t && t !== "—") {
        u = t;
        void a(t);
      }
    });
    n.observe(i, { attributes: true, attributeFilter: ["class", "hidden"] });
  }
  opsNode("liveSessionChips")?.addEventListener("dblclick", (n) => {
    const s = n.target.closest("button.live-session-chip");
    if (!s || typeof openSessionDetailDrawer !== "function")
      return;
    const t = String(s.getAttribute("title") || "");
    const o = t.match(/(?:qq|wechat|telegram|discord):(?:group|private):[a-z0-9_@.-]+/i);
    if (o?.[0])
      void openSessionDetailDrawer(o[0]);
  });
  return a;
}
function showDamagedConfigBackup(r, d) {
  if (r && d.damagedConfigBackup)
    r.textContent += "。损坏配置的原始字节已保存在状态目录的 config-snapshots/" + d.damagedConfigBackup + "。此文件可能含私密数据，请妥善保管。";
}
async function localArchivePrompt(r, d, l, m) {
  if (!l.length || l.includes("raw") && !l.includes("memory")) {
    throw new Error("请勾选类别，聊天原文需与长期记忆一起选择。");
  }
  if (!m)
    return "确认在数据目录旁创建明文备份？请先确认目录权限仅限本人。";
  const u = await r("/api/ops/local-archive", "POST", { confirm: true, receipt: d, categories: l, mode: "preview" });
  if (!u?.ok || !u.archiveResult)
    throw new Error(u?.error || "无法校验备份");
  return u.archiveResult;
}
function bindLocalArchive(r) {
  const d = opsNode("opsMigReceipt");
  const l = opsNode("opsArchiveStatus");
  if (!l || !d)
    return;
  for (const m of ["create", "restore"]) {
    const u = opsNode(`opsArchive-${m}`);
    if (!u)
      continue;
    u.addEventListener("click", async () => {
      const a = m === "restore";
      const i = Array.from(document.querySelectorAll("#opsArchiveCategories input:checked"), (s) => s.value);
      const n = { confirm: true, receipt: a ? d.value.trim() : "", categories: i };
      u.disabled = true;
      l.textContent = "正在本机处理，请勿重复操作…";
      try {
        const s = await localArchivePrompt(r, n.receipt, i, a);
        l.textContent = s;
        if (!window.confirm(s))
          return;
        l.textContent = "处理中…";
        const t = await r("/api/ops/local-archive", "POST", { mode: m, ...n });
        if (!t?.ok || !t.archiveResult) {
          l.textContent = t?.error || "本机操作失败";
          return;
        }
        if (!a)
          d.value = t.archiveResult;
        l.textContent = a ? "已恢复至同级目录 " + t.archiveResult + "。先核对数据、角色和插件，补回凭据、路径及未勾选的配置。停桥后才能切换 QQ_CAT_DATA_DIR。主人互通保持关闭。" : "备份已校验。请单独保存完整凭据，冒号前为备份目录名。";
      } catch (s) {
        l.textContent = s instanceof Error ? s.message : "未收到结果，请先检查本机备份目录。";
      } finally {
        u.disabled = false;
      }
    });
  }
}
function bindSnapshotTools({ escHtml: r, safeApi: d, notify: l }) {
  bindLocalArchive(d);
  const m = document.getElementById("opsUpgradeCheck");
  const u = opsNode("opsUpgradeReport");
  if (m && u)
    m.addEventListener("click", async () => {
      m.disabled = true;
      u.textContent = "正在只读检查当前数据目录…";
      try {
        const i = await d("/api/ops/upgrade-check", "POST", {});
        u.textContent = i?.archiveResult || i?.error || "未收到预检结果，请重试。";
      } catch {
        u.textContent = "连接失败，请检查桥接状态后重试。";
      } finally {
        m.disabled = false;
      }
    });
  const { loadConfigSnapshots: a } = createSnapshotList({ escHtml: r, safeApi: d });
  opsNode("opsSnapshotRefreshBtn")?.addEventListener("click", () => {
    void a();
  });
  opsNode("opsSnapshotList")?.addEventListener("click", async (i) => {
    const n = i.target.closest("button[data-ops-restore-id]");
    if (!n)
      return;
    const s = n.dataset.opsRestoreId;
    if (!s)
      return;
    if (!window.confirm("确认回滚 config.json 到该历史快照？（系统会先自动备份当前配置）"))
      return;
    n.disabled = true;
    const t = opsNode("opsMigrationMsg");
    try {
      const o = await d("/api/ops/config-snapshots/restore", "POST", { id: s });
      if (o?.ok) {
        if (t)
          t.textContent = `✅ 已回滚至快照 ${s}，建议刷新相关页面查看最新配置`;
        showDamagedConfigBackup(t, o);
        l("✅ 配置已回滚到历史快照");
        void a();
      } else if (t) {
        t.textContent = `❌ 回滚失败：${o?.error || "未知错误"}`;
      }
    } finally {
      n.disabled = false;
    }
  });
  opsNode("opsMigrationExportBtn")?.addEventListener("click", async () => {
    const i = opsNode("opsMigIncludeSecrets")?.checked === true;
    const n = opsNode("opsMigIncludeRoles")?.checked !== false;
    const s = opsNode("opsMigIncludeSlang")?.checked !== false;
    const t = opsNode("opsMigrationMsg");
    try {
      const o = await d("/api/ops/migration/export", "POST", { includeSecrets: i, includeRoles: n, includeSlang: s });
      if (!o?.ok || !o.bundle)
        throw new Error(o?.error || "导出失败");
      const e = JSON.stringify(o.bundle, null, 2);
      const f = new Blob([e], { type: "application/json;charset=utf-8" });
      const c = URL.createObjectURL(f);
      const p = document.createElement("a");
      const g = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
      p.href = c;
      p.download = `agy-hakimipara-migration-${g}${i ? "-with-secrets" : "-safe"}.json`;
      document.body.appendChild(p);
      p.click();
      p.remove();
      setTimeout(() => URL.revokeObjectURL(c), 1e3);
      const y = Array.isArray(o.bundle.strippedFields) ? o.bundle.strippedFields.length : 0;
      if (t)
        t.textContent = `✅ 已导出迁移包（已自动剥离 ${y} 项${i ? "本机路径" : "敏感密钥/本机路径"}）`;
      const h = o.bundle.legacyRoleWarnings;
      if (t && h?.length)
        t.textContent += "。4.9.10 导入或再次导出时可能遗漏以下角色卡，请单独备份：" + h.join("、");
      if (t)
        t.textContent += "。换机包不含会话。降级前请离线备份 roles 和 state，以保留私聊压缩记录。";
      l(h?.length ? "已导出，请查看旧版兼容提示" : "✅ 迁移包已导出");
    } catch (o) {
      if (t)
        t.textContent = `❌ 导出失败：${o?.message ?? o}`;
    }
  });
  opsNode("opsMigrationImportFile")?.addEventListener("change", async function() {
    const i = this.files?.[0];
    if (!i)
      return;
    const n = opsNode("opsMigrationMsg");
    try {
      const s = await i.text();
      const t = JSON.parse(s);
      const o = opsNode("opsMigIncludeRoles")?.checked !== false;
      const e = opsNode("opsMigIncludeSlang")?.checked !== false;
      if (!o)
        delete t.roles;
      if (!e)
        delete t.slang;
      if (new Blob([JSON.stringify(t)]).size > 32 * 1024 * 1024)
        throw new Error("网页迁移包超过 32 MiB，请取消勾选角色卡或黑话词库后重试，并单独备份未导入的数据，或用离线迁移工具导入");
      const f = { bundle: t, applyConfig: true, applyRoles: o, applySlang: e, mergeSecretsFromCurrent: true };
      let c = await d("/api/ops/migration/import", "POST", f);
      if (c.damagedConfig && window.confirm("当前配置已损坏，无法合并本机密钥与路径。确认保留原始字节后使用迁移包覆盖配置？取消后可先恢复历史快照。")) {
        c = await d("/api/ops/migration/import", "POST", { ...f, recoverDamagedConfig: true });
      }
      if (!c?.ok)
        throw new Error(c?.error || "导入失败");
      if (n)
        n.textContent = `✅ 导入完成（保留本机配置 ${c.retainedFields ?? 0} 项 · ${c.backupId ? "原配置已备份" : "未生成原配置快照"} · 角色卡 ${c.appliedRoles || 0} 份 · 黑话${c.appliedSlang ? "已更新" : "未变"}）`;
      showDamagedConfigBackup(n, c);
      l("✅ 迁移包导入成功");
      void a();
    } catch (s) {
      if (n)
        n.textContent = `❌ 导入失败：${s?.message ?? s}`;
    } finally {
      this.value = "";
    }
  });
  return a;
}
function createOpsPanels({ escHtml: r, CAT_LABEL: d, OUTCOME_LABEL: l, fmtTime: m }) {
  function u(i) {
    const n = opsNode("liveActiveTurnsWrap");
    const s = opsNode("liveQuotaBadge");
    if (n) {
      const t = Array.isArray(i?.activeTurns) ? i.activeTurns : [];
      if (!t.length) {
        n.innerHTML = '<span class="meta">当前无运行中长任务</span>';
      } else {
        n.innerHTML = t.map((o) => {
          const e = o.taskType === "fact_check" ? "求真" : o.taskType === "remote_task" ? "派活" : "回复";
          return `<span class="ops-turn-pill"><span class="ops-turn-dot"></span><strong>${r(e)}</strong> ${r(o.label || o.key)} <small>${Number(o.elapsedSec) || 0}s</small>${o.canAbort ? ` <button type="button" class="ops-turn-abort" data-ops-abort-key="${r(o.key)}" title="中止该回合">×</button>` : ""}</span>`;
        }).join("");
      }
    }
    if (s && i?.quotas) {
      const t = i.quotas.image || {};
      const o = Number(t.limitHourPerSession) || 0;
      const e = o > 0 ? `生图 ${Number(t.usedHour) || 0}/${o}/时` : `生图 ${Number(t.usedHour) || 0}/不限`;
      const f = i.quotas.voice || {};
      const c = Number(f.limitHour) || 0;
      const p = c > 0 ? `语音上限 ${c}/时` : "语音不限";
      s.textContent = `${e} · ${p}`;
    }
  }
  function a(i) {
    const n = opsNode("liveDecisionCount");
    const s = opsNode("liveDecisionList");
    const t = i?.summary || {};
    const o = Array.isArray(i?.entries) ? i.entries : [];
    if (n) {
      const e = (Number(t.blocked) || 0) + (Number(t.degraded) || 0) + (Number(t.error) || 0);
      n.textContent = e > 0 ? String(e) : "0";
    }
    if (!s)
      return;
    if (!o.length) {
      s.innerHTML = '<div class="meta ops-empty-hint">暂无拦截或降级记录；当群消息被静音/沉默判官拦截、生图触发限流或语音超时降级时，会自动记录在这里。</div>';
      return;
    }
    s.innerHTML = o.map((e, f) => {
      const c = d[e.category] || e.category;
      const p = l[e.outcome] || e.outcome;
      const g = `is-${e.outcome || "blocked"}`;
      const y = e.actionHint?.label ? `<button type="button" class="small ops-jump-btn" data-ops-hint-idx="${f}">${r(e.actionHint.label)} →</button>` : "";
      return `<div class="ops-decision-row ${g}">
        <div class="ops-decision-main">
          <span class="ops-decision-time">${m(e.ts)}</span>
          <span class="ops-pill ${g}">${r(c)} · ${r(p)}</span>
          ${e.key ? `<span class="ops-decision-key">${r(e.key)}</span>` : ""}
          <span class="ops-decision-reason">${r(e.reason || e.stage || "未知原因")}</span>
        </div>
        <div class="ops-decision-side">${y}</div>
      </div>`;
    }).join("");
    s._lastEntries = o;
  }
  return { renderActiveTurnsAndQuotas: u, renderDecisionPanel: a };
}
function createWorkspaceDrawer({ escHtml: r, safeApi: d, CAT_LABEL: l, OUTCOME_LABEL: m, fmtTime: u }) {
  async function a(i) {
    if (!i)
      return;
    const n = opsNode("sdGroupStyleSummary");
    const s = opsNode("sdMemoryFacts");
    const t = opsNode("sdDecisionList");
    const o = opsNode("sdModelSelect");
    const e = opsNode("sdFeatureFlagsSummary");
    try {
      const f = await d(`/api/ops/session-workspace?key=${encodeURIComponent(i)}`);
      if (!f?.ok)
        return;
      if (o) {
        const c = [];
        const p = document.createElement("option");
        p.value = "";
        p.textContent = `跟随全局默认${f.globalModel ? ` (${f.globalModel})` : ""}`;
        c.push(p);
        const g = opsNode("modelSelect");
        const y = /* @__PURE__ */ new Set();
        if (g?.options) {
          for (const v of Array.from(g.options)) {
            if (!v.value || y.has(v.value))
              continue;
            y.add(v.value);
            const b = document.createElement("option");
            b.value = v.value;
            b.textContent = v.textContent || v.value;
            c.push(b);
          }
        }
        const h = f.modelOverride?.model || "";
        if (h && !y.has(h)) {
          const v = document.createElement("option");
          v.value = h;
          v.textContent = h;
          c.push(v);
        }
        o.replaceChildren(...c);
        o.value = h;
      }
      if (n) {
        const c = f.groupStyleSummary || { count: 0, sampleRules: [] };
        n.textContent = c.count > 0 ? `已启用 ${c.count} 条画风规则：${c.sampleRules.join("；")}` : "暂无分群专属画风规则";
      }
      if (s) {
        const c = f.memorySummary || { factsCount: 0, recentFacts: [] };
        if (!c.recentFacts?.length) {
          s.innerHTML = '<span class="meta">暂无该会话长期记忆条目</span>';
        } else {
          s.innerHTML = c.recentFacts.map((p) => `<div class="ops-mini-fact">• ${r(p)}</div>`).join("");
        }
      }
      if (e && f.featureFlags) {
        const c = f.featureFlags;
        e.textContent = `语音:${c.ttsEnabled ? "开" : "关"} · 生图:${c.imageToolEnabled ? "开" : "关"} · 复读:${c.repeatChainEnabled ? c.repeatChainAllowInAtOnly ? "仅@群亦开" : "开" : "关"} · 桌游:${c.tabletopEnabled ? "开" : "关"}`;
      }
      if (t) {
        const c = Array.isArray(f.recentDecisions) ? f.recentDecisions : [];
        if (!c.length) {
          t.innerHTML = '<span class="meta">近期无拦截或降级记录</span>';
        } else {
          t.innerHTML = c.map((p) => `<div class="ops-mini-dec is-${r(p.outcome)}"><span>${u(p.ts)}</span> <strong>[${r(l[p.category] || p.category)}·${r(m[p.outcome] || p.outcome)}]</strong> ${r(p.reason || p.stage)}</div>`).join("");
        }
      }
    } catch {
      globalThis.noteFallback?.("ops-hub:fallback:loadSessionWorkspaceIntoDrawer.safeApi");
    }
  }
  return { loadSessionWorkspaceIntoDrawer: a };
}
function createSnapshotList({ escHtml: r, safeApi: d }) {
  async function l() {
    const m = opsNode("opsSnapshotList");
    if (!m)
      return;
    try {
      const u = await d("/api/ops/config-snapshots");
      const a = Array.isArray(u?.snapshots) ? u.snapshots : [];
      if (!a.length) {
        m.innerHTML = '<div class="meta">暂无自动快照；每次在控制台保存配置前会自动留存最近 5 份。</div>';
        return;
      }
      m.innerHTML = a.map((i) => {
        const n = new Date(Number(i.createdAt) || Date.now()).toLocaleString("zh-CN", { hour12: false });
        const s = i.summary || {};
        const t = `白名单群 ${Number(s.allowGroupsCount) || 0} · 模型 ${r(s.model || "默认")} · 角色 ${r(s.role || "默认")}`;
        return `<div class="ops-snap-row">
          <div>
            <strong>${r(n)}</strong> <span class="ops-pill">${r(i.reason || "auto")}</span>
            <div class="meta">${t} · ${(Number(i.bytes) / 1024).toFixed(1)} KB</div>
          </div>
          <button type="button" class="small" data-ops-restore-id="${r(i.id)}">一键回滚</button>
        </div>`;
      }).join("");
    } catch {
      m.innerHTML = '<div class="meta err">读取快照失败</div>';
    }
  }
  return { loadConfigSnapshots: l };
}
function initSidebarGroupCollapse() {
  const r = opsNode("mainNav");
  if (!r)
    return;
  const d = "agy-hakimipara-collapsed-nav-groups";
  let l = /* @__PURE__ */ new Set();
  try {
    const a = JSON.parse(localStorage.getItem(d) || "[]");
    if (Array.isArray(a))
      l = new Set(a.map(String));
  } catch {
    globalThis.noteFallback?.("ops-hub:lookup:initSidebarGroupCollapse.parse");
  }
  const m = () => {
    try {
      localStorage.setItem(d, JSON.stringify([...l]));
    } catch {
      globalThis.noteFallback?.("ops-hub:fallback:save.setItem");
    }
  };
  const u = () => {
    for (const a of Array.from(r.querySelectorAll(".nav-module-group[data-nav-module]"))) {
      const i = a.getAttribute("data-nav-module") || "";
      const n = a.querySelector(":scope > .nav-label");
      if (!i || !n)
        continue;
      if (!n.dataset.collapseBound) {
        n.dataset.collapseBound = "1";
        n.setAttribute("role", "button");
        n.setAttribute("tabindex", "0");
        if (!n.querySelector(".nav-group-chevron")) {
          const e = document.createElement("span");
          e.className = "nav-group-chevron";
          e.setAttribute("aria-hidden", "true");
          e.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
          n.appendChild(e);
        }
        const t = (e) => {
          const f = () => window.__lgSyncDropletLens?.(r, { active: false, items: null });
          f();
          if (typeof window.syncPrimaryNavThumb !== "function")
            return;
          if (e) {
            window.syncPrimaryNavThumb({ immediate: false });
            setTimeout(() => {
              f();
              window.syncPrimaryNavThumb?.({ immediate: true });
            }, 270);
            return;
          }
          const c = performance.now();
          const p = (g) => {
            window.syncPrimaryNavThumb({ immediate: true });
            if (g - c < 280)
              requestAnimationFrame(p);
          };
          requestAnimationFrame(p);
        };
        const o = () => {
          const e = a.querySelector(":scope > .nav-module-items");
          const f = !a.classList.contains("is-collapsed");
          const c = Boolean(a.querySelector(".nav-item.active"));
          n.setAttribute("aria-expanded", String(!f));
          if (f)
            l.add(i);
          else
            l.delete(i);
          m();
          if (!e) {
            a.classList.toggle("is-collapsed", f);
            window.syncPrimaryNavThumb?.({ immediate: !c });
            return;
          }
          if (e.__collapseTimer) {
            clearTimeout(e.__collapseTimer);
            e.__collapseTimer = 0;
          }
          if (f) {
            const p = e.getBoundingClientRect().height || e.scrollHeight;
            e.style.height = `${p}px`;
            e.style.overflow = "hidden";
            void e.offsetHeight;
            a.classList.add("is-collapsed");
            e.style.height = "0px";
            t(c);
            e.__collapseTimer = setTimeout(() => {
              e.__collapseTimer = 0;
              if (a.classList.contains("is-collapsed")) {
                e.style.height = "";
                e.style.overflow = "";
              }
              window.syncPrimaryNavThumb?.({ immediate: true });
            }, 270);
          } else {
            a.classList.remove("is-collapsed");
            e.style.overflow = "hidden";
            const p = e.getBoundingClientRect().height || 0;
            e.style.height = "auto";
            const g = e.scrollHeight;
            e.style.height = `${p}px`;
            void e.offsetHeight;
            e.style.height = `${g}px`;
            t(c);
            e.__collapseTimer = setTimeout(() => {
              e.__collapseTimer = 0;
              if (!a.classList.contains("is-collapsed")) {
                e.style.height = "";
                e.style.overflow = "";
              }
              window.syncPrimaryNavThumb?.({ immediate: true });
            }, 270);
          }
        };
        n.addEventListener("click", o);
        n.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            o();
          }
        });
      }
      const s = l.has(i);
      a.classList.toggle("is-collapsed", s);
      n.setAttribute("aria-expanded", String(!s));
    }
  };
  u();
  requestAnimationFrame(() => window.syncPrimaryNavThumb?.({ immediate: true }));
}
