function fillTrpgConfigForm(n = {}) {
  typeof window < "u" && (window.__trpgHydratingForm = !0);
  try {
    const t = n.enabled === !0, e = (i, d) => {
      const c = document.getElementById(i);
      c && (c.checked = !!d);
    };
    e("v2TrpgEnabled", t), e("v2TrpgRoast", n.personaRoastOnCrit !== !1), e("v2TrpgAiTools", n.allowAiTools !== !1);
    const a = document.getElementById("v2TrpgRuleSet");
    a && (a.value = n.ruleSet || "coc7");
    const o = document.getElementById("v2TrpgCopyPreset");
    o && (o.value = n.copyPreset || "standard");
    const r = document.getElementById("v2TrpgAllowGroups");
    r && (r.value = Array.isArray(n.allowGroups) ? n.allowGroups.join(", ") : "");
    const s = document.getElementById("v2TrpgStatusPill");
    s && (s.textContent = t ? "已启用" : "未启用", s.className = t ? "pill g" : "pill");
  } finally {
    typeof window < "u" && (window.__trpgHydratingForm = !1);
  }
}
async function loadTrpgConfig() {
  try {
    const n = await api("/api/trpg/config");
    n?.ok && n.config && fillTrpgConfigForm(n.config);
  } catch {
    globalThis.noteFallback?.("social-v2-addons:fallback:loadTrpgConfig.api");
  }
}
async function refreshTrpgSheets() {
  const n = document.getElementById("v2TrpgSheetsList");
  if (n)
    try {
      const t = await api("/api/trpg/sheets"), e = Array.isArray(t?.items) ? t.items : [], a = Array.isArray(t?.pcCards) ? t.pcCards : [];
      if (!e.length && !a.length) {
        n.innerHTML = '<span class="meta">暂无已录入的人物卡（群友发送 <code>.st 侦查70 hp12 san60</code>、<code>.pc new 角色名</code> 或用上方网页导卡器粘贴即可录入）。</span>';
        return;
      }
      n.replaceChildren();
      for (const o of a) {
        const r = document.createElement("div");
        r.className = "wake-monitor-item";
        const s = document.createElement("div");
        s.className = "wake-monitor-top";
        const i = document.createElement("strong"), d = Array.isArray(o.boundSessions) && o.boundSessions.length ? ` · 已绑 ${o.boundSessions.length} 群` : "";
        i.textContent = `[跨群卡] ${o.name} (QQ ${o.userId}${d})`;
        const c = document.createElement("button");
        c.type = "button", c.className = "small is-subtle-danger", c.textContent = "删除跨群卡", c.addEventListener("click", async () => {
          await api("/api/trpg/pcs/delete", "POST", { userId: o.userId, name: o.name }), refreshTrpgSheets();
        }), s.append(i, c);
        const l = document.createElement("div");
        l.className = "meta", l.textContent = formatSheetAttrSummary(o), r.append(s, l), n.appendChild(r);
      }
      for (const o of e) {
        const r = document.createElement("div");
        r.className = "wake-monitor-item";
        const s = document.createElement("div");
        s.className = "wake-monitor-top";
        const i = document.createElement("strong"), d = o.boundPcName ? ` [绑定跨群卡:${o.boundPcName}]` : "";
        i.textContent = `${o.name || o.userId}${d} (${o.sessionKey})`;
        const c = document.createElement("button");
        c.type = "button", c.className = "small is-subtle-danger", c.textContent = o.boundPcName ? "解绑本群" : "删除", c.addEventListener("click", async () => {
          await api("/api/trpg/sheets/delete", "POST", { sessionKey: o.sessionKey, userId: o.userId }), refreshTrpgSheets();
        }), s.append(i, c);
        const l = document.createElement("div");
        l.className = "meta", l.textContent = formatSheetAttrSummary(o), r.append(s, l), n.appendChild(r);
      }
    } catch {
      globalThis.noteFallback?.("social-v2-addons:fallback:refreshTrpgSheets.api");
    }
}
function renderTrpgDocsState(n = {}) {
  const t = Array.isArray(n.packs) ? n.packs : [], e = Number(n.totalEntries) || t.reduce((r, s) => r + (s.entryCount || 0), 0), a = document.getElementById("v2TrpgDocMsg");
  a && e > 0 && (a.textContent = `当前已装载 ${t.length} 个词库 · 共 ${e} 条规则词条`);
  const o = document.getElementById("v2TrpgDocsList");
  if (o) {
    if (!t.length) {
      o.innerHTML = '<span class="meta">暂无已装载规则词典。</span>';
      return;
    }
    o.replaceChildren();
    for (const r of t) {
      const s = document.createElement("div");
      s.className = "wake-monitor-item";
      const i = document.createElement("div");
      i.className = "wake-monitor-top";
      const d = document.createElement("strong");
      if (d.textContent = `${r.title || r.fileName} (${r.fileName}${r.builtin ? " · 内置词库" : ""})`, i.appendChild(d), !r.builtin) {
        const l = document.createElement("button");
        l.type = "button", l.className = "small is-subtle-danger", l.textContent = "移除词包", l.addEventListener("click", async () => {
          const p = await api("/api/trpg/docs/delete", "POST", { id: r.id });
          p?.ok && renderTrpgDocsState(p);
        }), i.appendChild(l);
      }
      const c = document.createElement("div");
      c.className = "meta", c.textContent = `规则分组：${(r.group || "custom").toUpperCase()} · 词条数：${r.entryCount || 0} 条`, s.append(i, c), o.appendChild(s);
    }
  }
}
async function refreshTrpgDocs() {
  try {
    const n = await api("/api/trpg/docs");
    n?.ok && renderTrpgDocsState(n);
  } catch {
    globalThis.noteFallback?.("social-v2-addons:fallback:refreshTrpgDocs.api");
  }
}
async function runTrpgDocSearchFromUi() {
  const n = document.getElementById("v2TrpgDocSearchInput")?.value?.trim() || "", t = document.getElementById("v2TrpgDocSearchResult");
  if (t) {
    if (!n) {
      t.hidden = !0;
      return;
    }
    t.hidden = !1, t.textContent = "检索中…";
    try {
      const e = await api(`/api/trpg/docs/search?q=${encodeURIComponent(n)}&limit=5`);
      if (!e?.ok)
        throw new Error(e?.error || "检索失败");
      const a = Array.isArray(e.hits) ? e.hits : [];
      if (!a.length) {
        t.textContent = `未找到与「${n}」匹配的词条（共 ${e.totalDocs || 0} 条词库）。`;
        return;
      }
      t.textContent = a.map((o, r) => `#${r + 1} [${(o.group || "").toUpperCase()}] ${o.title}${o.aliases?.length ? ` (${o.aliases.slice(0, 3).join("/")})` : ""}
${o.content}`).join(`

`);
    } catch (e) {
      t.textContent = "检索失败：" + (e?.message ?? e);
    }
  }
}
function renderTrpgDecksState(n = {}) {
  const t = Array.isArray(n.decks) ? n.decks : [], e = Array.isArray(n.publicKeys) ? n.publicKeys : [], a = document.getElementById("v2TrpgDeckKeySelect");
  if (a && e.length) {
    const r = a.value;
    a.replaceChildren();
    for (const s of e) {
      const i = document.createElement("option");
      i.value = s, i.textContent = s, a.appendChild(i);
    }
    r && e.includes(r) && (a.value = r);
  }
  const o = document.getElementById("v2TrpgDecksList");
  if (o) {
    if (!t.length) {
      o.innerHTML = '<span class="meta">暂无已装载牌堆。</span>';
      return;
    }
    o.replaceChildren();
    for (const r of t) {
      const s = document.createElement("div");
      s.className = "wake-monitor-item";
      const i = document.createElement("div");
      i.className = "wake-monitor-top";
      const d = document.createElement("strong");
      if (d.textContent = `${r.title || r.fileName} (${r.fileName}${r.builtin ? " · 内置底座" : ""})`, i.appendChild(d), !r.builtin) {
        const m = document.createElement("button");
        m.type = "button", m.className = "small is-subtle-danger", m.textContent = "移除牌堆", m.addEventListener("click", async () => {
          if (!await uiConfirm("移除 " + r.fileName + "？同名的其他牌组将重新生效。"))
            return;
          const u = await api("/api/trpg/decks/delete", "POST", { id: r.id });
          u?.ok && renderTrpgDecksState(u);
        }), i.appendChild(m);
      }
      const c = document.createElement("div");
      c.className = "meta";
      const l = (r.publicKeys || []).slice(0, 12).join("、"), p = (r.publicKeys?.length || 0) > 12 ? ` 等 ${r.publicKeys.length} 组` : "";
      c.textContent = `公开可抽牌组：${l || "无"}${p}${r.hiddenKeyCount ? `（含 ${r.hiddenKeyCount} 个内部引用子牌组）` : ""}`, s.append(i, c), o.appendChild(s);
    }
  }
}
async function refreshTrpgDecks() {
  try {
    const n = await api("/api/trpg/decks");
    n?.ok && renderTrpgDecksState(n);
  } catch {
    globalThis.noteFallback?.("social-v2-addons:fallback:refreshTrpgDecks.api");
  }
}
async function previewTrpgLogInline(n, t = "") {
  const e = document.getElementById("v2TrpgLogPreviewBox");
  if (!e)
    return;
  const a = document.getElementById("v2TrpgLogIncludeOoc")?.checked ? "1" : "0";
  e.hidden = !1, e.textContent = "正在渲染染色剧本预览…";
  try {
    const o = await api(`/api/trpg/logs/export?id=${encodeURIComponent(n)}&format=json&includeOoc=${a}`);
    if (!o?.ok || typeof o.content != "string")
      throw new Error(o?.error || "读取日志失败");
    const r = JSON.parse(o.content), s = Array.isArray(r?.items) ? r.items : [];
    e.replaceChildren();
    const i = document.createElement("div");
    i.style.display = "flex", i.style.justifyContent = "space-between", i.style.alignItems = "center", i.style.marginBottom = "6px";
    const d = document.createElement("strong");
    d.textContent = `染色剧本预览：${t || n}（共 ${s.length} 行）`;
    const c = document.createElement("button");
    if (c.type = "button", c.className = "small", c.textContent = "收起预览", c.addEventListener("click", () => {
      e.hidden = !0;
    }), i.append(d, c), e.appendChild(i), !s.length) {
      const l = document.createElement("div");
      l.className = "meta", l.textContent = "该日志暂无可展示的剧本行。", e.appendChild(l);
      return;
    }
    for (const l of s) {
      const p = document.createElement("div");
      p.style.padding = "2px 0", l.isDice && (p.style.opacity = "0.92", p.style.fontFamily = "var(--font-mono, monospace)");
      const m = document.createElement("strong");
      m.style.color = pickTrpgSpeakerColor(l.nickname || l.IMUserId), m.textContent = `<${l.nickname || l.IMUserId || "未知"}> `;
      const u = document.createElement("span");
      u.textContent = String(l.message || ""), p.append(m, u), e.appendChild(p);
    }
  } catch (o) {
    e.textContent = "预览失败：" + (o?.message ?? o);
  }
}
async function downloadTrpgLogFile(n, t) {
  const e = document.getElementById("v2TrpgLogIncludeOoc")?.checked ? "1" : "0", a = await api(`/api/trpg/logs/export?id=${encodeURIComponent(n)}&format=${encodeURIComponent(t)}&includeOoc=${e}`);
  if (!a?.ok || typeof a.content != "string") {
    showConsoleToast("导出失败：" + (a?.error || "未知错误"));
    return;
  }
  const o = new Blob([a.content], { type: a.mimeType || "text/plain;charset=utf-8" }), r = URL.createObjectURL(o), s = document.createElement("a");
  s.href = r, s.download = a.fileName || `${n}.${t}`, document.body.appendChild(s), s.click(), s.remove(), setTimeout(() => URL.revokeObjectURL(r), 1500);
}
async function refreshTrpgLogs() {
  const n = document.getElementById("v2TrpgLogsList");
  if (n)
    try {
      const t = await api("/api/trpg/logs"), e = Array.isArray(t?.items) ? t.items : [];
      if (!e.length) {
        n.innerHTML = '<span class="meta">暂无跑团日志记录（群内发送 <code>.log new</code> 即可开启录制）。</span>';
        return;
      }
      n.replaceChildren();
      for (const a of e) {
        const o = document.createElement("div");
        o.className = "wake-monitor-item";
        const r = document.createElement("div");
        r.className = "wake-monitor-top";
        const s = document.createElement("strong"), i = a.status === "recording" ? "录制中" : a.status === "paused" ? "已暂停" : "已完结";
        s.textContent = `[${i}] ${a.name} (${a.sessionKey})`;
        const d = document.createElement("div");
        d.style.display = "inline-flex", d.style.gap = "6px", d.style.flexWrap = "wrap";
        const c = document.createElement("button");
        c.type = "button", c.className = "small primary", c.textContent = "在线染色预览", c.addEventListener("click", () => {
          previewTrpgLogInline(a.id, a.name);
        }), d.appendChild(c);
        for (const [m, u] of [
          ["txt", "导出 TXT"],
          ["json", "海豹染色 JSON"],
          ["html", "染色 HTML"]
        ]) {
          const g = document.createElement("button");
          g.type = "button", g.className = "small", g.textContent = u, g.addEventListener("click", () => {
            downloadTrpgLogFile(a.id, m);
          }), d.appendChild(g);
        }
        if (a.status !== "recording") {
          const m = document.createElement("button");
          m.type = "button", m.className = "small is-subtle-danger", m.textContent = "删除", m.addEventListener("click", async () => {
            const u = await api("/api/trpg/logs/delete", "POST", { id: a.id, sessionKey: a.sessionKey });
            if (!u?.ok) {
              showConsoleToast("删除失败：" + (u?.error || "未知错误"));
              return;
            }
            refreshTrpgLogs();
          }), d.appendChild(m);
        }
        r.append(s, d);
        const l = document.createElement("div");
        l.className = "meta";
        const p = Array.isArray(a.participants) && a.participants.length ? a.participants.join("、") : "暂无";
        l.textContent = `共 ${a.lineCount || 0} 行（掷骰 ${a.diceCount || 0} 次 · 场外括号 ${a.oocCount || 0} 行）· 参与者：${p}`, o.append(r, l), n.appendChild(o);
      }
    } catch {
      globalThis.noteFallback?.("social-v2-addons:fallback:refreshTrpgLogs.api");
    }
}
document.getElementById("v2TrpgEnabled")?.addEventListener("change", function() {
  const n = document.getElementById("v2TrpgStatusPill");
  n && (n.textContent = this.checked ? "已启用" : "未启用", n.className = this.checked ? "pill g" : "pill");
});
let __trpgAutoSaveTimer = null;
async function saveTrpgConfigFromUi({ silentToast: n = !1 } = {}) {
  const t = document.getElementById("v2TrpgSaveBtn");
  t && (t.disabled = !0);
  const e = document.getElementById("v2TrpgMsg");
  try {
    const a = {
      enabled: !!document.getElementById("v2TrpgEnabled")?.checked,
      personaRoastOnCrit: !!document.getElementById("v2TrpgRoast")?.checked,
      allowAiTools: !!document.getElementById("v2TrpgAiTools")?.checked,
      ruleSet: document.getElementById("v2TrpgRuleSet")?.value || "coc7",
      copyPreset: document.getElementById("v2TrpgCopyPreset")?.value || "standard",
      allowGroups: document.getElementById("v2TrpgAllowGroups")?.value || ""
    }, o = await api("/api/trpg/config", "POST", { config: a });
    o?.ok && o.config ? (fillTrpgConfigForm(o.config), typeof renderV2FeatureHub == "function" && renderV2FeatureHub(), e && (e.textContent = "已自动保存并热生效", e.className = "meta ok"), typeof window < "u" && window.__lgAppleMotion?.showAutoSaveWhisper && window.__lgAppleMotion.showAutoSaveWhisper("section-v2-trpg"), n || showConsoleToast("跑团骰娘设置已保存")) : e && (e.textContent = o?.error || "保存失败", e.className = "meta err");
  } catch (a) {
    e && (e.textContent = String(a?.message ?? a), e.className = "meta err");
  } finally {
    t && (t.disabled = !1);
  }
}
document.getElementById("v2TrpgSaveBtn")?.addEventListener("click", function() {
  __trpgAutoSaveTimer && (clearTimeout(__trpgAutoSaveTimer), __trpgAutoSaveTimer = null), saveTrpgConfigFromUi({ silentToast: !1 });
});
for (const n of [
  "v2TrpgEnabled",
  "v2TrpgRoast",
  "v2TrpgAiTools",
  "v2TrpgRuleSet",
  "v2TrpgCopyPreset",
  "v2TrpgAllowGroups"
])
  document.getElementById(n)?.addEventListener("change", (t) => {
    t && (t.__v2AutoSaveHandled = !0), !(typeof window < "u" && (window.__trpgHydratingForm || window.__v2HydratingForm)) && (__trpgAutoSaveTimer && clearTimeout(__trpgAutoSaveTimer), __trpgAutoSaveTimer = setTimeout(() => {
      __trpgAutoSaveTimer = null, saveTrpgConfigFromUi({ silentToast: !0 });
    }, 280));
  });
document.getElementById("v2TrpgTestBtn")?.addEventListener("click", async function() {
  const n = document.getElementById("v2TrpgTestInput")?.value?.trim() || "1d100", t = document.getElementById("v2TrpgMsg");
  try {
    const e = await api("/api/trpg/test-roll", "POST", { expr: n });
    if (e?.ok) {
      const a = e.repeat === 1 ? `${e.results?.[0]?.detail || ""} = ${e.total}` : (e.results || []).map((o, r) => `#${r + 1}: ${o.total}`).join(" | ");
      t && (t.textContent = `${n} -> ${a}`, t.className = "meta ok");
    } else
      t && (t.textContent = e?.error || "试掷失败", t.className = "meta err");
  } catch (e) {
    t && (t.textContent = String(e?.message ?? e), t.className = "meta err");
  }
}), document.getElementById("v2TrpgDocPickBtn")?.addEventListener("click", () => {
  document.getElementById("v2TrpgDocFileInput")?.click();
}), document.getElementById("v2TrpgDocFileInput")?.addEventListener("change", async (n) => {
  const t = n.target?.files?.[0];
  if (!t)
    return;
  const e = document.getElementById("v2TrpgDocMsg");
  try {
    const a = await t.text(), o = await api("/api/trpg/docs/upload", "POST", { fileName: t.name, content: a });
    if (!o?.ok)
      throw new Error(o?.error || "导入规则词包失败");
    renderTrpgDocsState(o), e && (e.textContent = `已导入规则词包 ${o.pack?.title || t.name}（${o.pack?.entryCount || 0} 条）`, e.className = "meta ok");
  } catch (a) {
    e && (e.textContent = String(a?.message ?? a), e.className = "meta err");
  } finally {
    n.target.value = "";
  }
}), document.getElementById("v2TrpgDocPasteSaveBtn")?.addEventListener("click", async () => {
  const n = document.getElementById("v2TrpgDocNameInput")?.value?.trim() || "custom-docs.json", t = document.getElementById("v2TrpgDocContentInput")?.value || "", e = document.getElementById("v2TrpgDocMsg");
  try {
    const a = await api("/api/trpg/docs/upload", "POST", { fileName: n, content: t });
    if (!a?.ok)
      throw new Error(a?.error || "保存词典失败");
    renderTrpgDocsState(a);
    const o = document.getElementById("v2TrpgDocContentInput");
    o && (o.value = ""), e && (e.textContent = `已保存规则词包 ${a.pack?.fileName}（${a.pack?.entryCount || 0} 条）`, e.className = "meta ok");
  } catch (a) {
    e && (e.textContent = String(a?.message ?? a), e.className = "meta err");
  }
}), document.getElementById("v2TrpgDocSearchBtn")?.addEventListener("click", () => {
  runTrpgDocSearchFromUi();
}), document.getElementById("v2TrpgDocSearchInput")?.addEventListener("keydown", (n) => {
  n.key === "Enter" && (n.preventDefault(), runTrpgDocSearchFromUi());
}), document.getElementById("v2TrpgRefreshDocsBtn")?.addEventListener("click", () => {
  refreshTrpgDocs();
}), document.getElementById("v2TrpgImportBtn")?.addEventListener("click", async () => {
  const n = document.getElementById("v2TrpgImportSessionInput")?.value?.trim() || "", t = document.getElementById("v2TrpgImportUserInput")?.value?.trim() || "", e = document.getElementById("v2TrpgImportNameInput")?.value?.trim() || "", a = !!document.getElementById("v2TrpgImportAsPc")?.checked, o = document.getElementById("v2TrpgImportContentInput")?.value?.trim() || "", r = document.getElementById("v2TrpgImportMsg");
  try {
    const s = await api("/api/trpg/sheets/import", "POST", { sessionKey: n, userId: t, playerName: e, asPcCard: a, content: o });
    if (!s?.ok)
      throw new Error(s?.error || "导入人物卡失败");
    const i = document.getElementById("v2TrpgImportContentInput");
    i && (i.value = ""), r && (r.textContent = `已导入 ${s.sheet?.name || t}（属性 ${s.importedAttrCount || 0} 项 · 宏 ${s.importedMacroCount || 0} 项）`, r.className = "meta ok"), refreshTrpgSheets();
  } catch (s) {
    r && (r.textContent = String(s?.message ?? s), r.className = "meta err");
  }
}), document.getElementById("v2TrpgDeckPickBtn")?.addEventListener("click", () => {
  document.getElementById("v2TrpgDeckFileInput")?.click();
});
async function saveTrpgDeck(n, t) {
  const e = document.getElementById("v2TrpgDeckMsg");
  try {
    if (!await uiConfirm("导入 " + n + "？同名文件将被覆盖，同名牌组会按加载顺序生效。"))
      return !1;
    const a = typeof t == "string" ? t : await t.text(), o = await api("/api/trpg/decks/upload", "POST", { fileName: n, content: a });
    if (!o?.ok)
      throw new Error(o?.error || "导入牌堆失败");
    return renderTrpgDecksState(o), e && (e.textContent = `已导入牌堆 ${o.deck?.title || n}（公开牌组 ${o.deck?.publicKeys?.length || 0} 个）`, e.className = "meta ok"), !0;
  } catch (a) {
    return e && (e.textContent = String(a?.message ?? a), e.className = "meta err"), !1;
  }
}
document.getElementById("v2TrpgDeckFileInput")?.addEventListener("change", async (n) => {
  const t = n.target, e = t.files?.[0];
  e && (t.value = "", await saveTrpgDeck(e.name, e));
}), document.getElementById("v2TrpgDeckPasteSaveBtn")?.addEventListener("click", async () => {
  const n = document.getElementById("v2TrpgDeckNameInput")?.value?.trim() || "custom-deck.json", t = document.getElementById("v2TrpgDeckContentInput"), e = t?.value || "";
  await saveTrpgDeck(n, e) && t && t.value === e && (t.value = "");
}), document.getElementById("v2TrpgDeckDrawBtn")?.addEventListener("click", async () => {
  const n = document.getElementById("v2TrpgDeckKeySelect")?.value || "今日运势", t = document.getElementById("v2TrpgDeckMsg");
  try {
    const e = await api("/api/trpg/decks/test-draw", "POST", { key: n, count: 1, playerName: "测试调查员" });
    if (!e?.ok)
      throw new Error(e?.error || "试抽失败");
    t && (t.textContent = `[${e.deckKey || e.key}] ${e.results?.[0] || ""}`, t.className = "meta ok");
  } catch (e) {
    t && (t.textContent = String(e?.message ?? e), t.className = "meta err");
  }
}), document.getElementById("v2TrpgRefreshDecksBtn")?.addEventListener("click", () => {
  refreshTrpgDecks();
}), document.getElementById("v2TrpgRefreshLogsBtn")?.addEventListener("click", () => {
  refreshTrpgLogs();
}), document.getElementById("v2TrpgRefreshSheetsBtn")?.addEventListener("click", () => {
  refreshTrpgSheets(), refreshTrpgDocs(), refreshTrpgDecks(), refreshTrpgLogs();
}), loadTrpgConfig(), refreshTrpgSheets(), refreshTrpgDocs(), refreshTrpgDecks(), refreshTrpgLogs();
