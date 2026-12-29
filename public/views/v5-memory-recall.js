memNode("semAuxBackend")?.addEventListener("change", syncSemanticAuxVisibility);
memNode("semAuxEmbedBackend")?.addEventListener("change", syncSemanticAuxVisibility);
memNode("semAuxSaveBtn")?.addEventListener("click", async function() {
  this.disabled = true;
  const e = memNode("semAuxStatusMsg");
  try {
    const t = collectSemanticAuxFormPayload();
    const n = await api("/api/semantic-aux", "POST", t);
    if (n?.ok) {
      if (memNode("semAuxOpenaiKey"))
        memNode("semAuxOpenaiKey").value = "";
      if (memNode("semAuxEmbedKey"))
        memNode("semAuxEmbedKey").value = "";
      renderSemanticAuxStatus(n);
      const a = n.autoSynced?.embedded ? `（已自动补全 ${n.autoSynced.embedded} 条本地向量）` : "";
      showConsoleToast(`✅ 已保存语义增强配置${a}`);
      await loadSemanticAuxPanel();
    } else if (e) {
      e.textContent = "❌ " + (n?.error || "保存失败");
      e.className = "meta err";
    }
  } finally {
    this.disabled = false;
  }
});
memNode("semAuxTestBtn")?.addEventListener("click", async function() {
  this.disabled = true;
  const e = memNode("semAuxStatusMsg");
  if (e) {
    e.textContent = "正在按当前表单配置测试模型与 Embedding 连通性…";
    e.className = "meta";
  }
  try {
    const t = await api("/api/semantic-aux/test", "POST", {
      ...collectSemanticAuxFormPayload(),
      openaiFallbacks: []
    });
    const n = t?.chat?.ok ? `对话连通(${t.chat.model}, ${t.chat.latencyMs}ms)` : `对话失败(${t?.chat?.error || "err"})`;
    const a = t?.embedding ? t.embedding.ok ? ` · 向量连通(${t.embedding.dim}维, ${t.embedding.latencyMs}ms)` : ` · 向量失败(${t.embedding.error})` : "";
    if (e) {
      e.textContent = (t?.ok ? "✅ " : "❌ ") + n + a;
      e.className = t?.ok ? "meta ok" : "meta err";
    }
  } catch (t) {
    if (e) {
      e.textContent = "❌ " + (t?.message ?? t);
      e.className = "meta err";
    }
  } finally {
    this.disabled = false;
  }
});
async function runSemanticEmbeddingSync(e, { rebuild: t = false } = {}) {
  if (!e)
    return;
  e.disabled = true;
  const n = memNode("semAuxStatusMsg");
  if (n) {
    n.textContent = t ? "正在全量重新生成全部事实向量…" : "正在批量补全缺失与异构旧模型向量…";
    n.className = "meta";
  }
  try {
    const a = await api("/api/semantic-aux/sync-embeddings", "POST", {
      limit: t ? 500 : 200,
      rebuild: t
    });
    if (a?.ok) {
      renderSemanticAuxStatus(a);
      const r = a.upgraded ? `（含升级旧向量 ${a.upgraded} 条）` : "";
      if (a.failed > 0 && a.lastError && n) {
        n.textContent = `⚠️ 已处理 ${a.processed || 0} 条，成功 ${a.embedded || 0} 条，失败 ${a.failed} 条：${a.lastError}`;
        n.className = "meta err";
      }
      showConsoleToast(a.failed > 0 ? `⚠️ 成功 ${a.embedded || 0} 条，失败 ${a.failed} 条${a.lastError ? `：${a.lastError.slice(0, 60)}` : ""}` : `⚡ ${t ? "全量重建" : "补全对齐"}完成：成功 ${a.embedded || 0} 条${r}`);
    } else if (n) {
      n.textContent = "❌ " + (a?.error || "向量同步失败");
      n.className = "meta err";
    }
  } finally {
    e.disabled = false;
  }
}
memNode("semAuxSyncEmbedBtn")?.addEventListener("click", function() {
  void runSemanticEmbeddingSync(this, { rebuild: false });
});
memNode("semAuxRebuildEmbedBtn")?.addEventListener("click", function() {
  void runSemanticEmbeddingSync(this, { rebuild: true });
});
async function loadMemRecallsTab() {
  const e = memNode("memRecallsList");
  const t = memNode("memTabRecallsCnt");
  const n = memNode("memRecallsScopeInput")?.value?.trim() || "";
  const a = ++memRecallsReqSeq;
  if (e && (!e.children.length || e.querySelector?.(".mem-empty-hint"))) {
    e.innerHTML = '<div class="mem-empty-hint">正在加载最近唤醒记忆注入日志…</div>';
  }
  try {
    const r = new URLSearchParams({ limit: "40" });
    if (n)
      r.set("scope", n);
    const c = await api(`/api/memory-v2/recalls?${r.toString()}`);
    if (a !== memRecallsReqSeq)
      return;
    const m = Array.isArray(c?.recalls) ? c.recalls : [];
    if (t)
      t.textContent = String(m.length);
    if (!e)
      return;
    if (!m.length) {
      patchHtmlIfChanged(e, '<div class="mem-empty-hint">暂无唤醒记忆注入记录（在发言模式下触发 QQ 回复并命长期记忆后自动写入）。</div>');
      return;
    }
    patchHtmlIfChanged(e, m.map((d) => {
      const l = d.createdAt ? new Date(d.createdAt).toLocaleString("zh-CN", { hour12: false }) : "--";
      return `<div style="padding:10px 12px;border-radius:10px;border:1px solid rgba(148,163,184,0.18);background:rgba(148,163,184,0.06);margin-bottom:8px"><div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px"><div><code>${esc(d.scope || "global")}</code>${d.speakerId ? ` · 发言者 <code>${esc(d.speakerId)}</code>` : ""} · <b>命中 ${d.hitCount || 0} 项</b></div><span class="meta">${esc(l)}</span></div>` + (d.query ? `<div class="meta" style="margin-top:4px">触发查询词：${esc(d.query)}</div>` : "") + `<pre style="margin:6px 0 0;padding:8px 10px;border-radius:8px;background:rgba(15,23,42,0.35);white-space:pre-wrap;font-size:12px;line-height:1.5">${esc(d.preview || "")}</pre></div>`;
    }).join(""));
  } catch (r) {
    if (e)
      e.innerHTML = `<div class="mem-empty-hint">加载失败：${esc(r?.message ?? r)}</div>`;
  }
}
memNode("memRecallsRefreshBtn")?.addEventListener("click", () => void loadMemRecallsTab());
memNode("memRecallsScopeInput")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    void loadMemRecallsTab();
  }
});
let memWikiSelectedKey = "";
let memWikiPagesCache = [];
function renderMemWikiDetail(e) {
  const t = memNode("memWikiDetail");
  if (!t)
    return;
  if (!e) {
    t.innerHTML = '<div class="mem-empty-hint">点击左侧任意人物或群组 Wiki 查看完整结构化 Markdown 知识页</div>';
    return;
  }
  const n = e.updatedAt ? new Date(e.updatedAt).toLocaleString("zh-CN", { hour12: false }) : "--";
  const a = e.kind === "group" ? '<span class="pill g">群组知识页</span>' : e.kind === "diary" ? '<span class="pill y">📔 每日纪要</span>' : '<span class="pill b">人物档案页</span>';
  t.innerHTML = `<div style="padding:10px 12px"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px"><div><strong>${esc(e.title || e.wikiKey)}</strong> ${a} <code style="font-size:11px">${esc(e.scope || "")}</code></div><span class="meta">事实 ${Number(e.factCount) || 0} 条 · 更新于 ${esc(n)}</span></div><pre style="margin:0;padding:12px 14px;border-radius:10px;background:var(--surface-sunken,rgba(15,23,42,0.28));white-space:pre-wrap;word-break:break-word;font-size:12.5px;line-height:1.62">${esc(e.markdown || "（暂无正文）")}</pre></div>`;
}
async function loadMemWikiTab({ rebuild: e = false } = {}) {
  const t = memNode("memWikiList");
  const n = memNode("memTabWikiCnt");
  const a = memNode("memWikiWatermarksBar");
  const r = memNode("memWikiKindSelect")?.value?.trim() || "";
  const c = memNode("memWikiScopeInput")?.value?.trim() || "";
  if (t && (e || !t.children.length || t.querySelector?.(".mem-empty-hint"))) {
    t.innerHTML = `<div class="mem-empty-hint">${e ? "🔨 正在重跑 Wiki 汇编并加载…" : "正在加载结构化 Wiki 知识页…"}</div>`;
  }
  try {
    const m = new URLSearchParams({ limit: "80" });
    if (r)
      m.set("kind", r);
    if (e)
      m.set("rebuild", "1");
    const d = await api(`/api/memory-v2/wiki?${m.toString()}`);
    let l = Array.isArray(d?.pages) ? d.pages : [];
    const s = Array.isArray(d?.watermarks) ? d.watermarks : [];
    if (a) {
      a.innerHTML = s.length ? "🌊 Sleep 增量水位游标：" + s.slice(0, 6).map((i) => `<span class="pill" style="margin:1px 3px;font-size:11px">${esc(i.scope)} → #${i.lastEventId}${i.pendingEvents > 0 ? ` (待消化 ${i.pendingEvents})` : ""}</span>`).join("") : "🌊 Sleep 增量水位游标：尚未生成（执行一次带语义模型的夜间 Sleep 后自动记录各群/私聊已归纳水位）";
    }
    if (n && !r && !c)
      n.textContent = String(l.length);
    if (c) {
      const i = c.toLowerCase();
      l = l.filter((o) => String(o.title || "").toLowerCase().includes(i) || String(o.scope || "").toLowerCase().includes(i) || String(o.markdown || "").toLowerCase().includes(i) || String(o.wikiKey || "").toLowerCase().includes(i));
    }
    memWikiPagesCache = l;
    if (!t)
      return;
    if (!l.length) {
      t.innerHTML = '<div class="mem-empty-hint">暂无 Wiki 知识页，点击右上角「🔨 立即重建 Wiki」或「🌙 Sleep 整理」即可从现有记忆自动汇编生成。</div>';
      renderMemWikiDetail(null);
      return;
    }
    if (!l.some((i) => i.wikiKey === memWikiSelectedKey)) {
      memWikiSelectedKey = l[0].wikiKey;
    }
    t.innerHTML = l.map((i) => {
      const o = i.wikiKey === memWikiSelectedKey;
      const p = i.kind === "group" ? "群组" : i.kind === "diary" ? "📔 日记" : "人物";
      const u = i.updatedAt ? new Date(i.updatedAt).toLocaleDateString("zh-CN") : "";
      return `<button type="button" class="mem-member-item${o ? " is-active is-selected" : ""}" data-wiki-key="${esc(i.wikiKey)}" style="text-align:left;width:100%"><div style="flex:1;min-width:0"><div style="display:flex;justify-content:space-between;gap:6px;align-items:center"><strong>${esc(i.title || i.wikiKey)}</strong><span class="pill" style="font-size:11px">${p}</span></div><div class="meta" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(i.scope || "")} · ${Number(i.factCount) || 0} 条事实 · ${esc(u)}</div></div></button>`;
    }).join("");
    t.querySelectorAll("[data-wiki-key]").forEach((i) => {
      i.addEventListener("click", () => {
        memWikiSelectedKey = i.dataset.wikiKey;
        t.querySelectorAll("[data-wiki-key]").forEach((p) => {
          const u = p.dataset.wikiKey === memWikiSelectedKey;
          p.classList.toggle("is-active", u);
          p.classList.toggle("is-selected", u);
        });
        const o = memWikiPagesCache.find((p) => p.wikiKey === memWikiSelectedKey) || null;
        renderMemWikiDetail(o);
      });
    });
    renderMemWikiDetail(l.find((i) => i.wikiKey === memWikiSelectedKey) || l[0]);
    if (e)
      showConsoleToast(`📚 已完成结构化 Wiki 重建（共 ${l.length} 页）`);
  } catch (m) {
    if (t)
      t.innerHTML = `<div class="mem-empty-hint">Wiki 加载失败：${esc(m?.message ?? m)}</div>`;
  }
}
memNode("memWikiRefreshBtn")?.addEventListener("click", () => void loadMemWikiTab({ rebuild: false }));
memNode("memWikiRebuildBtn")?.addEventListener("click", () => void loadMemWikiTab({ rebuild: true }));
memNode("memWikiKindSelect")?.addEventListener("change", () => void loadMemWikiTab({ rebuild: false }));
memNode("memWikiScopeInput")?.addEventListener("input", () => void loadMemWikiTab({ rebuild: false }));
async function loadMemDlqTab() {
  const e = memNode("memDlqList");
  const t = memNode("memDlqStatsSummary");
  const n = memNode("memTabDlqCnt");
  const a = memNode("memDlqStatusSelect")?.value || "pending";
  if (e && (!e.children.length || e.querySelector?.(".mem-empty-hint"))) {
    e.innerHTML = '<div class="mem-empty-hint">正在加载记忆死信队列…</div>';
  }
  try {
    const r = await api(`/api/memory-v2/dlq?status=${encodeURIComponent(a)}&limit=60`);
    const c = r?.stats || {};
    const m = Array.isArray(r?.items) ? r.items : [];
    const d = Number(c.pending) || 0;
    if (n) {
      n.textContent = String(d);
      n.classList.toggle("is-warn", d > 0);
    }
    if (t) {
      t.textContent = `待重放 ${d} · 已恢复 ${Number(c.replayed) || 0} · 超限 ${Number(c.failed) || 0} · 已丢弃 ${Number(c.discarded) || 0}`;
    }
    const l = memNode("memDlqReplayAllBtn");
    if (l)
      l.disabled = d === 0;
    if (!e)
      return;
    if (!m.length) {
      e.innerHTML = `<div class="mem-empty-hint">当前筛选状态（${esc(a)}）下没有死信记录，记忆提炼链路健康无积压。</div>`;
      return;
    }
    withPreservedScroll(e, () => {
      e.innerHTML = m.map((s) => {
        const i = s.createdAt ? new Date(s.createdAt).toLocaleString("zh-CN", { hour12: false }) : "--";
        const o = Array.isArray(s.payload?.events) ? s.payload.events.length : 0;
        const p = s.status === "replayed" ? "g" : s.status === "pending" ? "b" : "r";
        const u = s.status === "pending" || s.status === "failed";
        const y = s.status === "pending" || s.status === "failed";
        return `<div style="padding:10px 12px;border-radius:10px;border:1px solid rgba(148,163,184,0.2);background:rgba(148,163,184,0.06);margin-bottom:8px"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><div><strong>#${Number(s.id) || 0}</strong> <code>${esc(s.taskType || "")}</code> · 作用域 <code>${esc(s.scope || "global")}</code>${o ? ` · 含 ${o} 条事件上下文` : ""} <span class="pill ${p}">${esc(s.status)}</span></div><div class="row" style="gap:6px;align-items:center"><span class="meta">重试 ${Number(s.retryCount) || 0}/${Number(s.maxRetries) || 3} · ${esc(i)}</span>` + (u ? `<button type="button" class="small primary" data-dlq-replay="${Number(s.id)}">▶ 重放</button>` : "") + (y ? `<button type="button" class="small" data-dlq-discard="${Number(s.id)}">丢弃</button>` : "") + `</div></div>` + (s.errorMessage ? `<div class="meta err" style="margin-top:5px">失败原因：${esc(s.errorMessage)}</div>` : "") + `</div>`;
      }).join("");
    });
    e.querySelectorAll("[data-dlq-replay]").forEach((s) => {
      s.addEventListener("click", async () => {
        const i = Number(s.dataset.dlqReplay);
        s.disabled = true;
        s.textContent = "重放中…";
        try {
          const o = await api("/api/memory-v2/dlq-replay", "POST", { id: i });
          if (o?.ok) {
            showConsoleToast(`✅ 死信任务 #${i} 已成功重放并写回记忆库`);
            void loadMemDlqTab();
            void refreshSqliteMemoryOverview();
          } else {
            showConsoleToast("❌ 重放失败：" + (o?.error || "上游仍不可用"));
            void loadMemDlqTab();
          }
        } finally {
          s.disabled = false;
        }
      });
    });
    e.querySelectorAll("[data-dlq-discard]").forEach((s) => {
      s.addEventListener("click", async () => {
        const i = Number(s.dataset.dlqDiscard);
        s.disabled = true;
        try {
          const o = await api("/api/memory-v2/dlq-discard", "POST", { id: i });
          if (o?.ok) {
            showConsoleToast(`🗑️ 已丢弃死信记录 #${i}`);
            void loadMemDlqTab();
            void refreshSqliteMemoryOverview();
          }
        } finally {
          s.disabled = false;
        }
      });
    });
  } catch (r) {
    if (e)
      e.innerHTML = `<div class="mem-empty-hint">死信队列加载失败：${esc(r?.message ?? r)}</div>`;
  }
}
memNode("memDlqRefreshBtn")?.addEventListener("click", () => void loadMemDlqTab());
memNode("memDlqStatusSelect")?.addEventListener("change", () => void loadMemDlqTab());
memNode("memDlqReplayAllBtn")?.addEventListener("click", async function() {
  this.disabled = true;
  const e = this.textContent;
  this.textContent = "⚡ 正在批量重放…";
  try {
    const t = await api("/api/memory-v2/dlq-replay", "POST", { all: true });
    if (t?.ok) {
      showConsoleToast(`✅ 批量重放完成：恢复 ${t.replayed || 0} 条${t.failed ? `，仍有 ${t.failed} 条失败` : ""}`);
      await loadMemDlqTab();
      void refreshSqliteMemoryOverview();
    } else {
      showConsoleToast("❌ 批量重放失败：" + (t?.error || "未知错误"));
    }
  } finally {
    this.textContent = e;
    this.disabled = false;
  }
});
