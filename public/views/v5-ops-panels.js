function initOpsPanels(r) {
  const l = {
    wake: "唤醒",
    image: "生图",
    voice: "语音",
    task: "任务"
  };
  const c = {
    blocked: "已拦截",
    degraded: "已降级",
    passed: "已触发",
    error: "失败"
  };
  const p = (n) => {
    const e = new Date(Number(n) || Date.now());
    const m = String(e.getHours()).padStart(2, "0");
    const u = String(e.getMinutes()).padStart(2, "0");
    const f = String(e.getSeconds()).padStart(2, "0");
    return `${m}:${u}:${f}`;
  };
  function d(n) {
    if (!n || !n.view)
      return;
    if (typeof setConsolePage === "function") {
      setConsolePage(n.view);
    }
    if (n.targetId) {
      setTimeout(() => {
        const e = opsNode(n.targetId);
        if (e) {
          e.scrollIntoView?.({ behavior: "smooth", block: "center" });
          e.classList?.add("ops-highlight-pulse");
          setTimeout(() => e.classList?.remove("ops-highlight-pulse"), 1800);
        }
      }, 120);
    }
  }
  const i = { ...r, CAT_LABEL: l, OUTCOME_LABEL: c, fmtTime: p, jumpToHint: d };
  bindFeedbackQr(r);
  const a = bindLiveOps(i);
  const o = bindOpsDrawer(i);
  const t = bindSnapshotTools(r);
  function s() {
    setInterval(() => {
      const n = opsNode("section-live");
      if (n && !n.hidden && n.offsetParent !== null) {
        const e = opsNode("liveDecisionPanel");
        void a({ includeDecisions: Boolean(e && !e.hidden) });
      }
    }, 4e3);
  }
  s();
  setTimeout(() => {
    void a({ includeDecisions: true });
    void t();
  }, 800);
  window.__hakimiOpsHub = {
    refreshLiveOpsBar: a,
    loadConfigSnapshots: t,
    loadSessionWorkspaceIntoDrawer: o
  };
}
function bindFeedbackQr({ safeApi: r }) {
  const l = /* @__PURE__ */ new Set();
  async function c() {
    const p = document.querySelectorAll("img[data-cat-lazy-asset]");
    for (const d of Array.from(p)) {
      const i = d.getAttribute("data-cat-lazy-asset");
      if (!i || l.has(i))
        continue;
      l.add(i);
      try {
        const a = await r(`/api/console/asset?name=${encodeURIComponent(i)}`);
        if (a?.ok && a.dataUri) {
          document.querySelectorAll(`img[data-cat-lazy-asset="${i}"]`).forEach((o) => {
            o.src = a.dataUri;
            o.removeAttribute("data-cat-lazy-asset");
          });
        } else {
          l.delete(i);
        }
      } catch {
        l.delete(i);
      }
    }
  }
  document.addEventListener("click", (p) => {
    if (p.target?.closest?.("#openFeedbackBtn")) {
      void c();
    }
  });
}
function bindLiveOps(r) {
  const { safeApi: l, notify: c, jumpToHint: p } = r;
  let d = "";
  const { renderActiveTurnsAndQuotas: i, renderDecisionPanel: a } = createOpsPanels(r);
  async function o({ includeDecisions: t = true } = {}) {
    try {
      const s = [l("/api/ops/active-turns-and-quotas")];
      if (t) {
        const m = d ? `?category=${encodeURIComponent(d)}&limit=30` : "?limit=30";
        s.push(l(`/api/ops/decisions${m}`));
      }
      const [n, e] = await Promise.allSettled(s);
      if (n.status === "fulfilled" && n.value?.ok) {
        i(n.value);
      }
      if (t && e?.status === "fulfilled" && e.value?.ok) {
        a(e.value);
      }
    } catch {
      globalThis.noteFallback?.("ops-hub:fallback:refreshLiveOpsBar.safeApi");
    }
  }
  opsNode("liveDecisionToggleBtn")?.addEventListener("click", () => {
    const t = opsNode("liveDecisionPanel");
    if (!t)
      return;
    t.hidden = !t.hidden;
    if (!t.hidden)
      void o({ includeDecisions: true });
  });
  opsNode("liveDecisionRefreshBtn")?.addEventListener("click", () => {
    void o({ includeDecisions: true });
  });
  opsNode("liveDecisionClearBtn")?.addEventListener("click", async () => {
    const t = await l("/api/ops/decisions/clear", "POST", {});
    if (t?.ok) {
      c("已清空决策追踪记录");
      void o({ includeDecisions: true });
    }
  });
  opsNode("liveQuotaResetBtn")?.addEventListener("click", async () => {
    const t = await l("/api/ops/quotas/reset", "POST", { scope: "all" });
    if (t?.ok) {
      c(`✅ 已清零内存发送限流冷却（重置 ${Number(t.clearedImage) || 0} 个会话）`);
      void o({ includeDecisions: false });
    } else {
      c("❌ 清零失败：" + (t?.error || "未知错误"));
    }
  });
  opsNode("liveDecisionFilters")?.addEventListener("click", (t) => {
    const s = t.target.closest("button[data-ops-cat]");
    if (!s)
      return;
    d = s.dataset.opsCat || "";
    document.querySelectorAll("#liveDecisionFilters button[data-ops-cat]").forEach((n) => {
      n.classList.toggle("is-active", n === s);
    });
    void o({ includeDecisions: true });
  });
  opsNode("liveDecisionList")?.addEventListener("click", (t) => {
    const s = t.target.closest("button[data-ops-hint-idx]");
    if (!s)
      return;
    const n = opsNode("liveDecisionList");
    const e = n?._lastEntries?.[Number(s.dataset.opsHintIdx)];
    if (e?.actionHint)
      p(e.actionHint);
  });
  opsNode("liveActiveTurnsWrap")?.addEventListener("click", async (t) => {
    const s = t.target.closest("button[data-ops-abort-key]");
    if (!s)
      return;
    const n = s.dataset.opsAbortKey;
    if (!n)
      return;
    s.disabled = true;
    try {
      const e = await l("/api/live/abort", "POST", { key: n });
      c(e?.ok ? `已中止 ${n} 当前回合` : `中止失败：${e?.error || "未知错误"}`);
      void o({ includeDecisions: false });
    } catch (e) {
      c("中止失败：" + (e?.message ?? e));
    } finally {
      s.disabled = false;
    }
  });
  return o;
}
function bindOpsDrawer(r) {
  const { safeApi: l, notify: c, jumpToHint: p } = r;
  let d = "";
  const { loadSessionWorkspaceIntoDrawer: i } = createWorkspaceDrawer(r);
  opsNode("sdModelSelect")?.addEventListener("change", async function() {
    const o = d || (typeof activeSessionDrawerKey !== "undefined" ? activeSessionDrawerKey : "");
    if (!o)
      return;
    const t = this.value;
    try {
      const s = await l("/api/engine/session-model", "POST", t ? { key: o, model: t } : { key: o, inherit: true });
      const n = opsNode("sdRoleMsg");
      if (s?.ok) {
        if (n)
          n.textContent = t ? `✅ 专属模型已设为 ${t}` : "✅ 已恢复跟随全局模型";
        c(t ? `已保存 ${o} 专属模型` : `已恢复 ${o} 全局模型`);
      } else if (n) {
        n.textContent = `❌ 保存失败：${s?.error || "未知错误"}`;
      }
    } catch (s) {
      c("❌ 模型覆写失败：" + (s?.message ?? s));
    }
  });
  opsNode("sdJumpStyleBtn")?.addEventListener("click", () => {
    if (typeof closeSessionDetailDrawer === "function")
      closeSessionDetailDrawer();
    p({ view: "persona", targetId: "section-group-styles" });
  });
  opsNode("sdJumpMemoryBtn")?.addEventListener("click", () => {
    if (typeof closeSessionDetailDrawer === "function")
      closeSessionDetailDrawer();
    p({ view: "memory" });
  });
  const a = opsNode("sessionDetailDrawer");
  if (a && typeof MutationObserver !== "undefined") {
    const o = new MutationObserver(() => {
      if (a.hidden || !a.classList.contains("is-open"))
        return;
      const t = String(opsNode("sdSub")?.textContent || "").trim();
      const s = t.split("·")[0].trim();
      if (s && s !== "—") {
        d = s;
        void i(s);
      }
    });
    o.observe(a, { attributes: true, attributeFilter: ["class", "hidden"] });
  }
  opsNode("liveSessionChips")?.addEventListener("dblclick", (o) => {
    const t = o.target.closest("button.live-session-chip");
    if (!t || typeof openSessionDetailDrawer !== "function")
      return;
    const s = String(t.getAttribute("title") || "");
    const n = s.match(/(?:qq|wechat|telegram|discord):(?:group|private):[a-z0-9_@.-]+/i);
    if (n?.[0])
      void openSessionDetailDrawer(n[0]);
  });
  return i;
}
function showDamagedConfigBackup(r, l) {
  if (r && l.damagedConfigBackup)
    r.textContent += "。损坏配置的原始字节已保存在状态目录的 config-snapshots/" + l.damagedConfigBackup + "。此文件可能含私密数据，请妥善保管。";
}
async function localArchivePrompt(r, l, c, p) {
  if (!c.length || c.includes("raw") && !c.includes("memory")) {
    throw new Error("请勾选类别，聊天原文需与长期记忆一起选择。");
  }
  if (!p)
    return "确认在数据目录旁创建明文备份？请先确认目录权限仅限本人。";
  const d = await r("/api/ops/local-archive", "POST", { confirm: true, receipt: l, categories: c, mode: "preview" });
  if (!d?.ok || !d.archiveResult)
    throw new Error(d?.error || "无法校验备份");
  return d.archiveResult;
}
function bindLocalArchive(r) {
  const l = opsNode("opsMigReceipt");
  const c = opsNode("opsArchiveStatus");
  if (!c || !l)
    return;
  for (const p of ["create", "restore"]) {
    const d = opsNode(`opsArchive-${p}`);
    if (!d)
      continue;
    d.addEventListener("click", async () => {
      const i = p === "restore";
      const a = Array.from(document.querySelectorAll("#opsArchiveCategories input:checked"), (t) => t.value);
      const o = { confirm: true, receipt: i ? l.value.trim() : "", categories: a };
      d.disabled = true;
      c.textContent = "正在本机处理，请勿重复操作…";
      try {
        const t = await localArchivePrompt(r, o.receipt, a, i);
        c.textContent = t;
        if (!window.confirm(t))
          return;
        c.textContent = "处理中…";
        const s = await r("/api/ops/local-archive", "POST", { mode: p, ...o });
        if (!s?.ok || !s.archiveResult) {
          c.textContent = s?.error || "本机操作失败";
          return;
        }
        if (!i)
          l.value = s.archiveResult;
        c.textContent = i ? "已恢复至同级目录 " + s.archiveResult + "。先核对数据、角色和插件，补回凭据、路径及未勾选的配置。停桥后才能切换 QQ_CAT_DATA_DIR。主人互通保持关闭。" : "备份已校验。请单独保存完整凭据，冒号前为备份目录名。";
      } catch (t) {
        c.textContent = t instanceof Error ? t.message : "未收到结果，请先检查本机备份目录。";
      } finally {
        d.disabled = false;
      }
    });
  }
}
function bindSnapshotTools({ escHtml: r, safeApi: l, notify: c }) {
  bindLocalArchive(l);
  const { loadConfigSnapshots: p } = createSnapshotList({ escHtml: r, safeApi: l });
  opsNode("opsSnapshotRefreshBtn")?.addEventListener("click", () => {
    void p();
  });
  opsNode("opsSnapshotList")?.addEventListener("click", async (d) => {
    const i = d.target.closest("button[data-ops-restore-id]");
    if (!i)
      return;
    const a = i.dataset.opsRestoreId;
    if (!a)
      return;
    if (!window.confirm("确认回滚 config.json 到该历史快照？（系统会先自动备份当前配置）"))
      return;
    i.disabled = true;
    const o = opsNode("opsMigrationMsg");
    try {
      const t = await l("/api/ops/config-snapshots/restore", "POST", { id: a });
      if (t?.ok) {
        if (o)
          o.textContent = `✅ 已回滚至快照 ${a}，建议刷新相关页面查看最新配置`;
        showDamagedConfigBackup(o, t);
        c("✅ 配置已回滚到历史快照");
        void p();
      } else if (o) {
        o.textContent = `❌ 回滚失败：${t?.error || "未知错误"}`;
      }
    } finally {
      i.disabled = false;
    }
  });
  opsNode("opsMigrationExportBtn")?.addEventListener("click", async () => {
    const d = opsNode("opsMigIncludeSecrets")?.checked === true;
    const i = opsNode("opsMigIncludeRoles")?.checked !== false;
    const a = opsNode("opsMigIncludeSlang")?.checked !== false;
    const o = opsNode("opsMigrationMsg");
    try {
      const t = await l("/api/ops/migration/export", "POST", { includeSecrets: d, includeRoles: i, includeSlang: a });
      if (!t?.ok || !t.bundle)
        throw new Error(t?.error || "导出失败");
      const s = JSON.stringify(t.bundle, null, 2);
      const n = new Blob([s], { type: "application/json;charset=utf-8" });
      const e = URL.createObjectURL(n);
      const m = document.createElement("a");
      const u = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
      m.href = e;
      m.download = `agy-hakimipara-migration-${u}${d ? "-with-secrets" : "-safe"}.json`;
      document.body.appendChild(m);
      m.click();
      m.remove();
      setTimeout(() => URL.revokeObjectURL(e), 1e3);
      const f = Array.isArray(t.bundle.strippedFields) ? t.bundle.strippedFields.length : 0;
      if (o)
        o.textContent = `✅ 已导出迁移包（已自动剥离 ${f} 项${d ? "本机路径" : "敏感密钥/本机路径"}）`;
      const g = t.bundle.legacyRoleWarnings;
      if (o && g?.length)
        o.textContent += "。4.9.10 导入或再次导出时可能遗漏以下角色卡，请单独备份：" + g.join("、");
      if (o)
        o.textContent += "。换机包不含会话。降级前请离线备份 roles 和 state，以保留私聊压缩记录。";
      c(g?.length ? "已导出，请查看旧版兼容提示" : "✅ 迁移包已导出");
    } catch (t) {
      if (o)
        o.textContent = `❌ 导出失败：${t?.message ?? t}`;
    }
  });
  opsNode("opsMigrationImportFile")?.addEventListener("change", async function() {
    const d = this.files?.[0];
    if (!d)
      return;
    const i = opsNode("opsMigrationMsg");
    try {
      const a = await d.text();
      const o = JSON.parse(a);
      const t = opsNode("opsMigIncludeRoles")?.checked !== false;
      const s = opsNode("opsMigIncludeSlang")?.checked !== false;
      if (!t)
        delete o.roles;
      if (!s)
        delete o.slang;
      if (new Blob([JSON.stringify(o)]).size > 32 * 1024 * 1024)
        throw new Error("网页迁移包超过 32 MiB，请取消勾选角色卡或黑话词库后重试，并单独备份未导入的数据，或用离线迁移工具导入");
      const n = { bundle: o, applyConfig: true, applyRoles: t, applySlang: s, mergeSecretsFromCurrent: true };
      let e = await l("/api/ops/migration/import", "POST", n);
      if (e.damagedConfig && window.confirm("当前配置已损坏，无法合并本机密钥与路径。确认保留原始字节后使用迁移包覆盖配置？取消后可先恢复历史快照。")) {
        e = await l("/api/ops/migration/import", "POST", { ...n, recoverDamagedConfig: true });
      }
      if (!e?.ok)
        throw new Error(e?.error || "导入失败");
      if (i)
        i.textContent = `✅ 导入完成（保留本机配置 ${e.retainedFields ?? 0} 项 · ${e.backupId ? "原配置已备份" : "未生成原配置快照"} · 角色卡 ${e.appliedRoles || 0} 份 · 黑话${e.appliedSlang ? "已更新" : "未变"}）`;
      showDamagedConfigBackup(i, e);
      c("✅ 迁移包导入成功");
      void p();
    } catch (a) {
      if (i)
        i.textContent = `❌ 导入失败：${a?.message ?? a}`;
    } finally {
      this.value = "";
    }
  });
  return p;
}
function createOpsPanels({ escHtml: r, CAT_LABEL: l, OUTCOME_LABEL: c, fmtTime: p }) {
  function d(a) {
    const o = opsNode("liveActiveTurnsWrap");
    const t = opsNode("liveQuotaBadge");
    if (o) {
      const s = Array.isArray(a?.activeTurns) ? a.activeTurns : [];
      if (!s.length) {
        o.innerHTML = '<span class="meta">当前无运行中长任务</span>';
      } else {
        o.innerHTML = s.map((n) => {
          const e = n.taskType === "fact_check" ? "求真" : n.taskType === "remote_task" ? "派活" : "回复";
          return `<span class="ops-turn-pill"><span class="ops-turn-dot"></span><strong>${r(e)}</strong> ${r(n.label || n.key)} <small>${Number(n.elapsedSec) || 0}s</small>${n.canAbort ? ` <button type="button" class="ops-turn-abort" data-ops-abort-key="${r(n.key)}" title="中止该回合">×</button>` : ""}</span>`;
        }).join("");
      }
    }
    if (t && a?.quotas) {
      const s = a.quotas.image || {};
      const n = Number(s.limitHourPerSession) || 0;
      const e = n > 0 ? `生图 ${Number(s.usedHour) || 0}/${n}/时` : `生图 ${Number(s.usedHour) || 0}/不限`;
      const m = a.quotas.voice || {};
      const u = Number(m.limitHour) || 0;
      const f = u > 0 ? `语音上限 ${u}/时` : "语音不限";
      t.textContent = `${e} · ${f}`;
    }
  }
  function i(a) {
    const o = opsNode("liveDecisionCount");
    const t = opsNode("liveDecisionList");
    const s = a?.summary || {};
    const n = Array.isArray(a?.entries) ? a.entries : [];
    if (o) {
      const e = (Number(s.blocked) || 0) + (Number(s.degraded) || 0) + (Number(s.error) || 0);
      o.textContent = e > 0 ? String(e) : "0";
    }
    if (!t)
      return;
    if (!n.length) {
      t.innerHTML = '<div class="meta ops-empty-hint">暂无拦截或降级记录；当群消息被静音/沉默判官拦截、生图触发限流或语音超时降级时，会自动记录在这里。</div>';
      return;
    }
    t.innerHTML = n.map((e, m) => {
      const u = l[e.category] || e.category;
      const f = c[e.outcome] || e.outcome;
      const g = `is-${e.outcome || "blocked"}`;
      const h = e.actionHint?.label ? `<button type="button" class="small ops-jump-btn" data-ops-hint-idx="${m}">${r(e.actionHint.label)} →</button>` : "";
      return `<div class="ops-decision-row ${g}">
        <div class="ops-decision-main">
          <span class="ops-decision-time">${p(e.ts)}</span>
          <span class="ops-pill ${g}">${r(u)} · ${r(f)}</span>
          ${e.key ? `<span class="ops-decision-key">${r(e.key)}</span>` : ""}
          <span class="ops-decision-reason">${r(e.reason || e.stage || "未知原因")}</span>
        </div>
        <div class="ops-decision-side">${h}</div>
      </div>`;
    }).join("");
    t._lastEntries = n;
  }
  return { renderActiveTurnsAndQuotas: d, renderDecisionPanel: i };
}
function createWorkspaceDrawer({ escHtml: r, safeApi: l, CAT_LABEL: c, OUTCOME_LABEL: p, fmtTime: d }) {
  async function i(a) {
    if (!a)
      return;
    const o = opsNode("sdGroupStyleSummary");
    const t = opsNode("sdMemoryFacts");
    const s = opsNode("sdDecisionList");
    const n = opsNode("sdModelSelect");
    const e = opsNode("sdFeatureFlagsSummary");
    try {
      const m = await l(`/api/ops/session-workspace?key=${encodeURIComponent(a)}`);
      if (!m?.ok)
        return;
      if (n) {
        const u = [];
        const f = document.createElement("option");
        f.value = "";
        f.textContent = `跟随全局默认${m.globalModel ? ` (${m.globalModel})` : ""}`;
        u.push(f);
        const g = opsNode("modelSelect");
        const h = /* @__PURE__ */ new Set();
        if (g?.options) {
          for (const v of Array.from(g.options)) {
            if (!v.value || h.has(v.value))
              continue;
            h.add(v.value);
            const b = document.createElement("option");
            b.value = v.value;
            b.textContent = v.textContent || v.value;
            u.push(b);
          }
        }
        const y = m.modelOverride?.model || "";
        if (y && !h.has(y)) {
          const v = document.createElement("option");
          v.value = y;
          v.textContent = y;
          u.push(v);
        }
        n.replaceChildren(...u);
        n.value = y;
      }
      if (o) {
        const u = m.groupStyleSummary || { count: 0, sampleRules: [] };
        o.textContent = u.count > 0 ? `已启用 ${u.count} 条画风规则：${u.sampleRules.join("；")}` : "暂无分群专属画风规则";
      }
      if (t) {
        const u = m.memorySummary || { factsCount: 0, recentFacts: [] };
        if (!u.recentFacts?.length) {
          t.innerHTML = '<span class="meta">暂无该会话长期记忆条目</span>';
        } else {
          t.innerHTML = u.recentFacts.map((f) => `<div class="ops-mini-fact">• ${r(f)}</div>`).join("");
        }
      }
      if (e && m.featureFlags) {
        const u = m.featureFlags;
        e.textContent = `语音:${u.ttsEnabled ? "开" : "关"} · 生图:${u.imageToolEnabled ? "开" : "关"} · 复读:${u.repeatChainEnabled ? u.repeatChainAllowInAtOnly ? "仅@群亦开" : "开" : "关"} · 桌游:${u.tabletopEnabled ? "开" : "关"}`;
      }
      if (s) {
        const u = Array.isArray(m.recentDecisions) ? m.recentDecisions : [];
        if (!u.length) {
          s.innerHTML = '<span class="meta">近期无拦截或降级记录</span>';
        } else {
          s.innerHTML = u.map((f) => `<div class="ops-mini-dec is-${r(f.outcome)}"><span>${d(f.ts)}</span> <strong>[${r(c[f.category] || f.category)}·${r(p[f.outcome] || f.outcome)}]</strong> ${r(f.reason || f.stage)}</div>`).join("");
        }
      }
    } catch {
      globalThis.noteFallback?.("ops-hub:fallback:loadSessionWorkspaceIntoDrawer.safeApi");
    }
  }
  return { loadSessionWorkspaceIntoDrawer: i };
}
function createSnapshotList({ escHtml: r, safeApi: l }) {
  async function c() {
    const p = opsNode("opsSnapshotList");
    if (!p)
      return;
    try {
      const d = await l("/api/ops/config-snapshots");
      const i = Array.isArray(d?.snapshots) ? d.snapshots : [];
      if (!i.length) {
        p.innerHTML = '<div class="meta">暂无自动快照；每次在控制台保存配置前会自动留存最近 5 份。</div>';
        return;
      }
      p.innerHTML = i.map((a) => {
        const o = new Date(Number(a.createdAt) || Date.now()).toLocaleString("zh-CN", { hour12: false });
        const t = a.summary || {};
        const s = `白名单群 ${Number(t.allowGroupsCount) || 0} · 模型 ${r(t.model || "默认")} · 角色 ${r(t.role || "默认")}`;
        return `<div class="ops-snap-row">
          <div>
            <strong>${r(o)}</strong> <span class="ops-pill">${r(a.reason || "auto")}</span>
            <div class="meta">${s} · ${(Number(a.bytes) / 1024).toFixed(1)} KB</div>
          </div>
          <button type="button" class="small" data-ops-restore-id="${r(a.id)}">一键回滚</button>
        </div>`;
      }).join("");
    } catch {
      p.innerHTML = '<div class="meta err">读取快照失败</div>';
    }
  }
  return { loadConfigSnapshots: c };
}
function initSidebarGroupCollapse() {
  const r = opsNode("mainNav");
  if (!r)
    return;
  const l = "agy-hakimipara-collapsed-nav-groups";
  let c = /* @__PURE__ */ new Set();
  try {
    const i = JSON.parse(localStorage.getItem(l) || "[]");
    if (Array.isArray(i))
      c = new Set(i.map(String));
  } catch {
    globalThis.noteFallback?.("ops-hub:lookup:initSidebarGroupCollapse.parse");
  }
  const p = () => {
    try {
      localStorage.setItem(l, JSON.stringify([...c]));
    } catch {
      globalThis.noteFallback?.("ops-hub:fallback:save.setItem");
    }
  };
  const d = () => {
    for (const i of Array.from(r.querySelectorAll(".nav-module-group[data-nav-module]"))) {
      const a = i.getAttribute("data-nav-module") || "";
      const o = i.querySelector(":scope > .nav-label");
      if (!a || !o)
        continue;
      if (!o.dataset.collapseBound) {
        o.dataset.collapseBound = "1";
        o.setAttribute("role", "button");
        o.setAttribute("tabindex", "0");
        if (!o.querySelector(".nav-group-chevron")) {
          const e = document.createElement("span");
          e.className = "nav-group-chevron";
          e.setAttribute("aria-hidden", "true");
          e.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
          o.appendChild(e);
        }
        const s = (e) => {
          const m = () => window.__lgSyncDropletLens?.(r, { active: false, items: null });
          m();
          if (typeof window.syncPrimaryNavThumb !== "function")
            return;
          if (e) {
            window.syncPrimaryNavThumb({ immediate: false });
            setTimeout(() => {
              m();
              window.syncPrimaryNavThumb?.({ immediate: true });
            }, 270);
            return;
          }
          const u = performance.now();
          const f = (g) => {
            window.syncPrimaryNavThumb({ immediate: true });
            if (g - u < 280)
              requestAnimationFrame(f);
          };
          requestAnimationFrame(f);
        };
        const n = () => {
          const e = i.querySelector(":scope > .nav-module-items");
          const m = !i.classList.contains("is-collapsed");
          const u = Boolean(i.querySelector(".nav-item.active"));
          o.setAttribute("aria-expanded", String(!m));
          if (m)
            c.add(a);
          else
            c.delete(a);
          p();
          if (!e) {
            i.classList.toggle("is-collapsed", m);
            window.syncPrimaryNavThumb?.({ immediate: !u });
            return;
          }
          if (e.__collapseTimer) {
            clearTimeout(e.__collapseTimer);
            e.__collapseTimer = 0;
          }
          if (m) {
            const f = e.getBoundingClientRect().height || e.scrollHeight;
            e.style.height = `${f}px`;
            e.style.overflow = "hidden";
            void e.offsetHeight;
            i.classList.add("is-collapsed");
            e.style.height = "0px";
            s(u);
            e.__collapseTimer = setTimeout(() => {
              e.__collapseTimer = 0;
              if (i.classList.contains("is-collapsed")) {
                e.style.height = "";
                e.style.overflow = "";
              }
              window.syncPrimaryNavThumb?.({ immediate: true });
            }, 270);
          } else {
            i.classList.remove("is-collapsed");
            e.style.overflow = "hidden";
            const f = e.getBoundingClientRect().height || 0;
            e.style.height = "auto";
            const g = e.scrollHeight;
            e.style.height = `${f}px`;
            void e.offsetHeight;
            e.style.height = `${g}px`;
            s(u);
            e.__collapseTimer = setTimeout(() => {
              e.__collapseTimer = 0;
              if (!i.classList.contains("is-collapsed")) {
                e.style.height = "";
                e.style.overflow = "";
              }
              window.syncPrimaryNavThumb?.({ immediate: true });
            }, 270);
          }
        };
        o.addEventListener("click", n);
        o.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            n();
          }
        });
      }
      const t = c.has(a);
      i.classList.toggle("is-collapsed", t);
      o.setAttribute("aria-expanded", String(!t));
    }
  };
  d();
  requestAnimationFrame(() => window.syncPrimaryNavThumb?.({ immediate: true }));
}
