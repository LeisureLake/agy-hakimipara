function fillTrpgConfigForm(o = {}) {
  if (typeof window !== "undefined")
    window.__trpgHydratingForm = true;
  try {
    const a = o.enabled === true;
    const e = (i, d) => {
      const c = document.getElementById(i);
      if (c)
        c.checked = Boolean(d);
    };
    e("v2TrpgEnabled", a);
    e("v2TrpgRoast", o.personaRoastOnCrit !== false);
    e("v2TrpgAiTools", o.allowAiTools !== false);
    const t = document.getElementById("v2TrpgRuleSet");
    if (t)
      t.value = o.ruleSet || "coc7";
    const n = document.getElementById("v2TrpgCopyPreset");
    if (n)
      n.value = o.copyPreset || "standard";
    const r = document.getElementById("v2TrpgAllowGroups");
    if (r)
      r.value = Array.isArray(o.allowGroups) ? o.allowGroups.join(", ") : "";
    const s = document.getElementById("v2TrpgStatusPill");
    if (s) {
      s.textContent = a ? "已启用" : "未启用";
      s.className = a ? "pill g" : "pill";
    }
  } finally {
    if (typeof window !== "undefined")
      window.__trpgHydratingForm = false;
  }
}
async function loadTrpgConfig() {
  try {
    const o = await api("/api/trpg/config");
    if (o?.ok && o.config)
      fillTrpgConfigForm(o.config);
  } catch {
    globalThis.noteFallback?.("social-v2-addons:fallback:loadTrpgConfig.api");
  }
}
async function refreshTrpgSheets() {
  const o = document.getElementById("v2TrpgSheetsList");
  if (!o)
    return;
  try {
    const a = await api("/api/trpg/sheets");
    const e = Array.isArray(a?.items) ? a.items : [];
    const t = Array.isArray(a?.pcCards) ? a.pcCards : [];
    if (!e.length && !t.length) {
      o.innerHTML = '<span class="meta">暂无已录入的人物卡（群友发送 <code>.st 侦查70 hp12 san60</code>、<code>.pc new 角色名</code> 或用上方网页导卡器粘贴即可录入）。</span>';
      return;
    }
    o.replaceChildren();
    for (const n of t) {
      const r = document.createElement("div");
      r.className = "wake-monitor-item";
      const s = document.createElement("div");
      s.className = "wake-monitor-top";
      const i = document.createElement("strong");
      const d = Array.isArray(n.boundSessions) && n.boundSessions.length ? ` · 已绑 ${n.boundSessions.length} 群` : "";
      i.textContent = `[跨群卡] ${n.name} (QQ ${n.userId}${d})`;
      const c = document.createElement("button");
      c.type = "button";
      c.className = "small is-subtle-danger";
      c.textContent = "删除跨群卡";
      c.addEventListener("click", async () => {
        await api("/api/trpg/pcs/delete", "POST", { userId: n.userId, name: n.name });
        void refreshTrpgSheets();
      });
      s.append(i, c);
      const l = document.createElement("div");
      l.className = "meta";
      l.textContent = formatSheetAttrSummary(n);
      r.append(s, l);
      o.appendChild(r);
    }
    for (const n of e) {
      const r = document.createElement("div");
      r.className = "wake-monitor-item";
      const s = document.createElement("div");
      s.className = "wake-monitor-top";
      const i = document.createElement("strong");
      const d = n.boundPcName ? ` [绑定跨群卡:${n.boundPcName}]` : "";
      i.textContent = `${n.name || n.userId}${d} (${n.sessionKey})`;
      const c = document.createElement("button");
      c.type = "button";
      c.className = "small is-subtle-danger";
      c.textContent = n.boundPcName ? "解绑本群" : "删除";
      c.addEventListener("click", async () => {
        await api("/api/trpg/sheets/delete", "POST", { sessionKey: n.sessionKey, userId: n.userId });
        void refreshTrpgSheets();
      });
      s.append(i, c);
      const l = document.createElement("div");
      l.className = "meta";
      l.textContent = formatSheetAttrSummary(n);
      r.append(s, l);
      o.appendChild(r);
    }
  } catch {
    globalThis.noteFallback?.("social-v2-addons:fallback:refreshTrpgSheets.api");
  }
}
function renderTrpgDocsState(o = {}) {
  const a = Array.isArray(o.packs) ? o.packs : [];
  const e = Number(o.totalEntries) || a.reduce((r, s) => r + (s.entryCount || 0), 0);
  const t = document.getElementById("v2TrpgDocMsg");
  if (t && e > 0) {
    t.textContent = `当前已装载 ${a.length} 个词库 · 共 ${e} 条规则词条`;
  }
  const n = document.getElementById("v2TrpgDocsList");
  if (!n)
    return;
  if (!a.length) {
    n.innerHTML = '<span class="meta">暂无已装载规则词典。</span>';
    return;
  }
  n.replaceChildren();
  for (const r of a) {
    const s = document.createElement("div");
    s.className = "wake-monitor-item";
    const i = document.createElement("div");
    i.className = "wake-monitor-top";
    const d = document.createElement("strong");
    d.textContent = `${r.title || r.fileName} (${r.fileName}${r.builtin ? " · 内置词库" : ""})`;
    i.appendChild(d);
    if (!r.builtin) {
      const l = document.createElement("button");
      l.type = "button";
      l.className = "small is-subtle-danger";
      l.textContent = "移除词包";
      l.addEventListener("click", async () => {
        const p = await api("/api/trpg/docs/delete", "POST", { id: r.id });
        if (p?.ok)
          renderTrpgDocsState(p);
      });
      i.appendChild(l);
    }
    const c = document.createElement("div");
    c.className = "meta";
    c.textContent = `规则分组：${(r.group || "custom").toUpperCase()} · 词条数：${r.entryCount || 0} 条`;
    s.append(i, c);
    n.appendChild(s);
  }
}
async function refreshTrpgDocs() {
  try {
    const o = await api("/api/trpg/docs");
    if (o?.ok)
      renderTrpgDocsState(o);
  } catch {
    globalThis.noteFallback?.("social-v2-addons:fallback:refreshTrpgDocs.api");
  }
}
async function runTrpgDocSearchFromUi() {
  const o = document.getElementById("v2TrpgDocSearchInput")?.value?.trim() || "";
  const a = document.getElementById("v2TrpgDocSearchResult");
  if (!a)
    return;
  if (!o) {
    a.hidden = true;
    return;
  }
  a.hidden = false;
  a.textContent = "检索中…";
  try {
    const e = await api(`/api/trpg/docs/search?q=${encodeURIComponent(o)}&limit=5`);
    if (!e?.ok)
      throw new Error(e?.error || "检索失败");
    const t = Array.isArray(e.hits) ? e.hits : [];
    if (!t.length) {
      a.textContent = `未找到与「${o}」匹配的词条（共 ${e.totalDocs || 0} 条词库）。`;
      return;
    }
    a.textContent = t.map((n, r) => `#${r + 1} [${(n.group || "").toUpperCase()}] ${n.title}${n.aliases?.length ? ` (${n.aliases.slice(0, 3).join("/")})` : ""}
${n.content}`).join("\n\n");
  } catch (e) {
    a.textContent = "检索失败：" + (e?.message ?? e);
  }
}
function renderTrpgDecksState(o = {}) {
  const a = Array.isArray(o.decks) ? o.decks : [];
  const e = Array.isArray(o.publicKeys) ? o.publicKeys : [];
  const t = document.getElementById("v2TrpgDeckKeySelect");
  if (t && e.length) {
    const r = t.value;
    t.replaceChildren();
    for (const s of e) {
      const i = document.createElement("option");
      i.value = s;
      i.textContent = s;
      t.appendChild(i);
    }
    if (r && e.includes(r))
      t.value = r;
  }
  const n = document.getElementById("v2TrpgDecksList");
  if (!n)
    return;
  if (!a.length) {
    n.innerHTML = '<span class="meta">暂无已装载牌堆。</span>';
    return;
  }
  n.replaceChildren();
  for (const r of a) {
    const s = document.createElement("div");
    s.className = "wake-monitor-item";
    const i = document.createElement("div");
    i.className = "wake-monitor-top";
    const d = document.createElement("strong");
    d.textContent = `${r.title || r.fileName} (${r.fileName}${r.builtin ? " · 内置底座" : ""})`;
    i.appendChild(d);
    if (!r.builtin) {
      const m = document.createElement("button");
      m.type = "button";
      m.className = "small is-subtle-danger";
      m.textContent = "移除牌堆";
      m.addEventListener("click", async () => {
        const u = await api("/api/trpg/decks/delete", "POST", { id: r.id });
        if (u?.ok)
          renderTrpgDecksState(u);
      });
      i.appendChild(m);
    }
    const c = document.createElement("div");
    c.className = "meta";
    const l = (r.publicKeys || []).slice(0, 12).join("、");
    const p = (r.publicKeys?.length || 0) > 12 ? ` 等 ${r.publicKeys.length} 组` : "";
    c.textContent = `公开可抽牌组：${l || "无"}${p}${r.hiddenKeyCount ? `（含 ${r.hiddenKeyCount} 个内部引用子牌组）` : ""}`;
    s.append(i, c);
    n.appendChild(s);
  }
}
async function refreshTrpgDecks() {
  try {
    const o = await api("/api/trpg/decks");
    if (o?.ok)
      renderTrpgDecksState(o);
  } catch {
    globalThis.noteFallback?.("social-v2-addons:fallback:refreshTrpgDecks.api");
  }
}
async function previewTrpgLogInline(o, a = "") {
  const e = document.getElementById("v2TrpgLogPreviewBox");
  if (!e)
    return;
  const t = document.getElementById("v2TrpgLogIncludeOoc")?.checked ? "1" : "0";
  e.hidden = false;
  e.textContent = "正在渲染染色剧本预览…";
  try {
    const n = await api(`/api/trpg/logs/export?id=${encodeURIComponent(o)}&format=json&includeOoc=${t}`);
    if (!n?.ok || typeof n.content !== "string")
      throw new Error(n?.error || "读取日志失败");
    const r = JSON.parse(n.content);
    const s = Array.isArray(r?.items) ? r.items : [];
    e.replaceChildren();
    const i = document.createElement("div");
    i.style.display = "flex";
    i.style.justifyContent = "space-between";
    i.style.alignItems = "center";
    i.style.marginBottom = "6px";
    const d = document.createElement("strong");
    d.textContent = `染色剧本预览：${a || o}（共 ${s.length} 行）`;
    const c = document.createElement("button");
    c.type = "button";
    c.className = "small";
    c.textContent = "收起预览";
    c.addEventListener("click", () => {
      e.hidden = true;
    });
    i.append(d, c);
    e.appendChild(i);
    if (!s.length) {
      const l = document.createElement("div");
      l.className = "meta";
      l.textContent = "该日志暂无可展示的剧本行。";
      e.appendChild(l);
      return;
    }
    for (const l of s) {
      const p = document.createElement("div");
      p.style.padding = "2px 0";
      if (l.isDice) {
        p.style.opacity = "0.92";
        p.style.fontFamily = "var(--font-mono, monospace)";
      }
      const m = document.createElement("strong");
      m.style.color = pickTrpgSpeakerColor(l.nickname || l.IMUserId);
      m.textContent = `<${l.nickname || l.IMUserId || "未知"}> `;
      const u = document.createElement("span");
      u.textContent = String(l.message || "");
      p.append(m, u);
      e.appendChild(p);
    }
  } catch (n) {
    e.textContent = "预览失败：" + (n?.message ?? n);
  }
}
async function downloadTrpgLogFile(o, a) {
  const e = document.getElementById("v2TrpgLogIncludeOoc")?.checked ? "1" : "0";
  const t = await api(`/api/trpg/logs/export?id=${encodeURIComponent(o)}&format=${encodeURIComponent(a)}&includeOoc=${e}`);
  if (!t?.ok || typeof t.content !== "string") {
    showConsoleToast("导出失败：" + (t?.error || "未知错误"));
    return;
  }
  const n = new Blob([t.content], { type: t.mimeType || "text/plain;charset=utf-8" });
  const r = URL.createObjectURL(n);
  const s = document.createElement("a");
  s.href = r;
  s.download = t.fileName || `${o}.${a}`;
  document.body.appendChild(s);
  s.click();
  s.remove();
  setTimeout(() => URL.revokeObjectURL(r), 1500);
}
async function refreshTrpgLogs() {
  const o = document.getElementById("v2TrpgLogsList");
  if (!o)
    return;
  try {
    const a = await api("/api/trpg/logs");
    const e = Array.isArray(a?.items) ? a.items : [];
    if (!e.length) {
      o.innerHTML = '<span class="meta">暂无跑团日志记录（群内发送 <code>.log new</code> 即可开启录制）。</span>';
      return;
    }
    o.replaceChildren();
    for (const t of e) {
      const n = document.createElement("div");
      n.className = "wake-monitor-item";
      const r = document.createElement("div");
      r.className = "wake-monitor-top";
      const s = document.createElement("strong");
      const i = t.status === "recording" ? "录制中" : t.status === "paused" ? "已暂停" : "已完结";
      s.textContent = `[${i}] ${t.name} (${t.sessionKey})`;
      const d = document.createElement("div");
      d.style.display = "inline-flex";
      d.style.gap = "6px";
      d.style.flexWrap = "wrap";
      const c = document.createElement("button");
      c.type = "button";
      c.className = "small primary";
      c.textContent = "在线染色预览";
      c.addEventListener("click", () => void previewTrpgLogInline(t.id, t.name));
      d.appendChild(c);
      for (const [m, u] of [
        ["txt", "导出 TXT"],
        ["json", "海豹染色 JSON"],
        ["html", "染色 HTML"]
      ]) {
        const g = document.createElement("button");
        g.type = "button";
        g.className = "small";
        g.textContent = u;
        g.addEventListener("click", () => void downloadTrpgLogFile(t.id, m));
        d.appendChild(g);
      }
      if (t.status !== "recording") {
        const m = document.createElement("button");
        m.type = "button";
        m.className = "small is-subtle-danger";
        m.textContent = "删除";
        m.addEventListener("click", async () => {
          const u = await api("/api/trpg/logs/delete", "POST", { id: t.id, sessionKey: t.sessionKey });
          if (!u?.ok) {
            showConsoleToast("删除失败：" + (u?.error || "未知错误"));
            return;
          }
          void refreshTrpgLogs();
        });
        d.appendChild(m);
      }
      r.append(s, d);
      const l = document.createElement("div");
      l.className = "meta";
      const p = Array.isArray(t.participants) && t.participants.length ? t.participants.join("、") : "暂无";
      l.textContent = `共 ${t.lineCount || 0} 行（掷骰 ${t.diceCount || 0} 次 · 场外括号 ${t.oocCount || 0} 行）· 参与者：${p}`;
      n.append(r, l);
      o.appendChild(n);
    }
  } catch {
    globalThis.noteFallback?.("social-v2-addons:fallback:refreshTrpgLogs.api");
  }
}
document.getElementById("v2TrpgEnabled")?.addEventListener("change", function() {
  const o = document.getElementById("v2TrpgStatusPill");
  if (o) {
    o.textContent = this.checked ? "已启用" : "未启用";
    o.className = this.checked ? "pill g" : "pill";
  }
});
let __trpgAutoSaveTimer = null;
async function saveTrpgConfigFromUi({ silentToast: o = false } = {}) {
  const a = document.getElementById("v2TrpgSaveBtn");
  if (a)
    a.disabled = true;
  const e = document.getElementById("v2TrpgMsg");
  try {
    const t = {
      enabled: Boolean(document.getElementById("v2TrpgEnabled")?.checked),
      personaRoastOnCrit: Boolean(document.getElementById("v2TrpgRoast")?.checked),
      allowAiTools: Boolean(document.getElementById("v2TrpgAiTools")?.checked),
      ruleSet: document.getElementById("v2TrpgRuleSet")?.value || "coc7",
      copyPreset: document.getElementById("v2TrpgCopyPreset")?.value || "standard",
      allowGroups: document.getElementById("v2TrpgAllowGroups")?.value || ""
    };
    const n = await api("/api/trpg/config", "POST", { config: t });
    if (n?.ok && n.config) {
      fillTrpgConfigForm(n.config);
      if (typeof renderV2FeatureHub === "function")
        renderV2FeatureHub();
      if (e) {
        e.textContent = "已自动保存并热生效";
        e.className = "meta ok";
      }
      if (typeof window !== "undefined" && window.__lgAppleMotion?.showAutoSaveWhisper) {
        window.__lgAppleMotion.showAutoSaveWhisper("section-v2-trpg");
      }
      if (!o)
        showConsoleToast("跑团骰娘设置已保存");
    } else {
      if (e) {
        e.textContent = n?.error || "保存失败";
        e.className = "meta err";
      }
    }
  } catch (t) {
    if (e) {
      e.textContent = String(t?.message ?? t);
      e.className = "meta err";
    }
  } finally {
    if (a)
      a.disabled = false;
  }
}
document.getElementById("v2TrpgSaveBtn")?.addEventListener("click", function() {
  if (__trpgAutoSaveTimer) {
    clearTimeout(__trpgAutoSaveTimer);
    __trpgAutoSaveTimer = null;
  }
  void saveTrpgConfigFromUi({ silentToast: false });
});
for (const o of [
  "v2TrpgEnabled",
  "v2TrpgRoast",
  "v2TrpgAiTools",
  "v2TrpgRuleSet",
  "v2TrpgCopyPreset",
  "v2TrpgAllowGroups"
]) {
  document.getElementById(o)?.addEventListener("change", (a) => {
    if (a)
      a.__v2AutoSaveHandled = true;
    if (typeof window !== "undefined" && (window.__trpgHydratingForm || window.__v2HydratingForm))
      return;
    if (__trpgAutoSaveTimer)
      clearTimeout(__trpgAutoSaveTimer);
    __trpgAutoSaveTimer = setTimeout(() => {
      __trpgAutoSaveTimer = null;
      void saveTrpgConfigFromUi({ silentToast: true });
    }, 280);
  });
}
document.getElementById("v2TrpgTestBtn")?.addEventListener("click", async function() {
  const o = document.getElementById("v2TrpgTestInput")?.value?.trim() || "1d100";
  const a = document.getElementById("v2TrpgMsg");
  try {
    const e = await api("/api/trpg/test-roll", "POST", { expr: o });
    if (e?.ok) {
      const t = e.repeat === 1 ? `${e.results?.[0]?.detail || ""} = ${e.total}` : (e.results || []).map((n, r) => `#${r + 1}: ${n.total}`).join(" | ");
      if (a) {
        a.textContent = `${o} -> ${t}`;
        a.className = "meta ok";
      }
    } else {
      if (a) {
        a.textContent = e?.error || "试掷失败";
        a.className = "meta err";
      }
    }
  } catch (e) {
    if (a) {
      a.textContent = String(e?.message ?? e);
      a.className = "meta err";
    }
  }
});
document.getElementById("v2TrpgDocPickBtn")?.addEventListener("click", () => {
  document.getElementById("v2TrpgDocFileInput")?.click();
});
document.getElementById("v2TrpgDocFileInput")?.addEventListener("change", async (o) => {
  const a = o.target?.files?.[0];
  if (!a)
    return;
  const e = document.getElementById("v2TrpgDocMsg");
  try {
    const t = await a.text();
    const n = await api("/api/trpg/docs/upload", "POST", { fileName: a.name, content: t });
    if (!n?.ok)
      throw new Error(n?.error || "导入规则词包失败");
    renderTrpgDocsState(n);
    if (e) {
      e.textContent = `已导入规则词包 ${n.pack?.title || a.name}（${n.pack?.entryCount || 0} 条）`;
      e.className = "meta ok";
    }
  } catch (t) {
    if (e) {
      e.textContent = String(t?.message ?? t);
      e.className = "meta err";
    }
  } finally {
    o.target.value = "";
  }
});
document.getElementById("v2TrpgDocPasteSaveBtn")?.addEventListener("click", async () => {
  const o = document.getElementById("v2TrpgDocNameInput")?.value?.trim() || "custom-docs.json";
  const a = document.getElementById("v2TrpgDocContentInput")?.value || "";
  const e = document.getElementById("v2TrpgDocMsg");
  try {
    const t = await api("/api/trpg/docs/upload", "POST", { fileName: o, content: a });
    if (!t?.ok)
      throw new Error(t?.error || "保存词典失败");
    renderTrpgDocsState(t);
    const n = document.getElementById("v2TrpgDocContentInput");
    if (n)
      n.value = "";
    if (e) {
      e.textContent = `已保存规则词包 ${t.pack?.fileName}（${t.pack?.entryCount || 0} 条）`;
      e.className = "meta ok";
    }
  } catch (t) {
    if (e) {
      e.textContent = String(t?.message ?? t);
      e.className = "meta err";
    }
  }
});
document.getElementById("v2TrpgDocSearchBtn")?.addEventListener("click", () => void runTrpgDocSearchFromUi());
document.getElementById("v2TrpgDocSearchInput")?.addEventListener("keydown", (o) => {
  if (o.key === "Enter") {
    o.preventDefault();
    void runTrpgDocSearchFromUi();
  }
});
document.getElementById("v2TrpgRefreshDocsBtn")?.addEventListener("click", () => void refreshTrpgDocs());
document.getElementById("v2TrpgImportBtn")?.addEventListener("click", async () => {
  const o = document.getElementById("v2TrpgImportSessionInput")?.value?.trim() || "";
  const a = document.getElementById("v2TrpgImportUserInput")?.value?.trim() || "";
  const e = document.getElementById("v2TrpgImportNameInput")?.value?.trim() || "";
  const t = Boolean(document.getElementById("v2TrpgImportAsPc")?.checked);
  const n = document.getElementById("v2TrpgImportContentInput")?.value?.trim() || "";
  const r = document.getElementById("v2TrpgImportMsg");
  try {
    const s = await api("/api/trpg/sheets/import", "POST", { sessionKey: o, userId: a, playerName: e, asPcCard: t, content: n });
    if (!s?.ok)
      throw new Error(s?.error || "导入人物卡失败");
    const i = document.getElementById("v2TrpgImportContentInput");
    if (i)
      i.value = "";
    if (r) {
      r.textContent = `已导入 ${s.sheet?.name || a}（属性 ${s.importedAttrCount || 0} 项 · 宏 ${s.importedMacroCount || 0} 项）`;
      r.className = "meta ok";
    }
    void refreshTrpgSheets();
  } catch (s) {
    if (r) {
      r.textContent = String(s?.message ?? s);
      r.className = "meta err";
    }
  }
});
document.getElementById("v2TrpgDeckPickBtn")?.addEventListener("click", () => {
  document.getElementById("v2TrpgDeckFileInput")?.click();
});
document.getElementById("v2TrpgDeckFileInput")?.addEventListener("change", async (o) => {
  const a = o.target?.files?.[0];
  if (!a)
    return;
  const e = document.getElementById("v2TrpgDeckMsg");
  try {
    const t = await a.text();
    const n = await api("/api/trpg/decks/upload", "POST", { fileName: a.name, content: t });
    if (!n?.ok)
      throw new Error(n?.error || "导入牌堆失败");
    renderTrpgDecksState(n);
    if (e) {
      e.textContent = `已导入牌堆 ${n.deck?.title || a.name}（公开牌组 ${n.deck?.publicKeys?.length || 0} 个）`;
      e.className = "meta ok";
    }
  } catch (t) {
    if (e) {
      e.textContent = String(t?.message ?? t);
      e.className = "meta err";
    }
  } finally {
    o.target.value = "";
  }
});
document.getElementById("v2TrpgDeckPasteSaveBtn")?.addEventListener("click", async () => {
  const o = document.getElementById("v2TrpgDeckNameInput")?.value?.trim() || "custom-deck.json";
  const a = document.getElementById("v2TrpgDeckContentInput")?.value || "";
  const e = document.getElementById("v2TrpgDeckMsg");
  try {
    const t = await api("/api/trpg/decks/upload", "POST", { fileName: o, content: a });
    if (!t?.ok)
      throw new Error(t?.error || "保存牌堆失败");
    renderTrpgDecksState(t);
    const n = document.getElementById("v2TrpgDeckContentInput");
    if (n)
      n.value = "";
    if (e) {
      e.textContent = `已保存牌堆 ${t.deck?.fileName}`;
      e.className = "meta ok";
    }
  } catch (t) {
    if (e) {
      e.textContent = String(t?.message ?? t);
      e.className = "meta err";
    }
  }
});
document.getElementById("v2TrpgDeckDrawBtn")?.addEventListener("click", async () => {
  const o = document.getElementById("v2TrpgDeckKeySelect")?.value || "今日运势";
  const a = document.getElementById("v2TrpgDeckMsg");
  try {
    const e = await api("/api/trpg/decks/test-draw", "POST", { key: o, count: 1, playerName: "测试调查员" });
    if (!e?.ok)
      throw new Error(e?.error || "试抽失败");
    if (a) {
      a.textContent = `[${e.deckKey || e.key}] ${e.results?.[0] || ""}`;
      a.className = "meta ok";
    }
  } catch (e) {
    if (a) {
      a.textContent = String(e?.message ?? e);
      a.className = "meta err";
    }
  }
});
document.getElementById("v2TrpgRefreshDecksBtn")?.addEventListener("click", () => void refreshTrpgDecks());
document.getElementById("v2TrpgRefreshLogsBtn")?.addEventListener("click", () => void refreshTrpgLogs());
document.getElementById("v2TrpgRefreshSheetsBtn")?.addEventListener("click", () => {
  void refreshTrpgSheets();
  void refreshTrpgDocs();
  void refreshTrpgDecks();
  void refreshTrpgLogs();
});
void loadTrpgConfig();
void refreshTrpgSheets();
void refreshTrpgDocs();
void refreshTrpgDecks();
void refreshTrpgLogs();
