function fillFactCheckConfigForm(e = {}) {
  if (typeof window !== "undefined")
    window.__fcHydratingForm = true;
  try {
    const t = e.enabled === true;
    const n = (a, d) => {
      const l = document.getElementById(a);
      if (l)
        l.checked = Boolean(d);
    };
    const o = (a, d) => {
      const l = document.getElementById(a);
      if (l && d !== void 0)
        l.value = String(d);
    };
    n("v2FcEnabled", t);
    n("v2FcAutoSniff", e.autoSniff === true);
    o("v2FcKeywords", Array.isArray(e.triggerKeywords) ? e.triggerKeywords.join(", ") : "基米求真, 求真, 查真假, 帮查真假, 这是真的吗, 真的假的");
    o("v2FcCooldown", e.cooldownSeconds ?? 300);
    o("v2FcCacheHours", e.cacheHours ?? 24);
    o("v2FcAllowGroups", Array.isArray(e.allowGroups) ? e.allowGroups.join(", ") : "");
    const i = document.getElementById("v2FcStatusPill");
    if (i) {
      i.textContent = t ? e.autoSniff ? "🟢 已启用 · 自动嗅探" : "🟢 已启用 · 主动召唤" : "⏸ 未启用";
      i.className = t ? "pill g" : "pill";
    }
  } finally {
    if (typeof window !== "undefined")
      window.__fcHydratingForm = false;
  }
}
async function loadFactCheckConfig() {
  try {
    const e = await api("/api/fact-check/config");
    if (e?.ok && e.config)
      fillFactCheckConfigForm(e.config);
  } catch {
    globalThis.noteFallback?.("social-v2-addons:fallback:loadFactCheckConfig.api");
  }
}
async function refreshFactCheckRecords() {
  const e = document.getElementById("v2FcRecordsList");
  if (!e)
    return;
  try {
    const t = await api("/api/fact-check/records");
    const n = Array.isArray(t?.items) ? t.items : [];
    if (!n.length) {
      patchHtmlIfChanged(e, renderAppleEmptyState({ icon: "shield", title: "暂无核查辟谣记录" }));
      return;
    }
    e.__appleHtmlSig = "";
    const o = {
      rumor: "❌ 谣言",
      outdated: "🕒 旧闻翻炒",
      exaggerated: "⚠️ 夸大/断章",
      true: "✅ 属实",
      uncertain: "❓ 无定论"
    };
    e.replaceChildren();
    for (const i of n) {
      const a = document.createElement("div");
      a.className = "wake-monitor-item";
      const d = document.createElement("div");
      d.className = "wake-monitor-top";
      const l = document.createElement("strong");
      l.textContent = `${o[i.verdict] || i.verdict} · ${i.sessionKey || "-"}`;
      const s = document.createElement("span");
      s.className = "meta";
      s.textContent = i.ts ? new Date(i.ts).toLocaleString("zh-CN", { hour12: false }) : "";
      d.append(l, s);
      const c = document.createElement("div");
      c.className = "meta";
      c.style.whiteSpace = "pre-wrap";
      c.textContent = i.reply || i.preview || "";
      a.append(d, c);
      e.appendChild(a);
    }
  } catch {
    globalThis.noteFallback?.("social-v2-addons:fallback:refreshFactCheckRecords.api");
  }
}
function syncFcStatusPill() {
  const e = document.getElementById("v2FcStatusPill");
  const t = Boolean(document.getElementById("v2FcEnabled")?.checked);
  const n = Boolean(document.getElementById("v2FcAutoSniff")?.checked);
  if (e) {
    e.textContent = t ? n ? "🟢 已启用 · 自动嗅探" : "🟢 已启用 · 主动召唤" : "⏸ 未启用";
    e.className = t ? "pill g" : "pill";
  }
}
document.getElementById("v2FcEnabled")?.addEventListener("change", syncFcStatusPill);
document.getElementById("v2FcAutoSniff")?.addEventListener("change", syncFcStatusPill);
let __fcAutoSaveTimer = null;
async function saveFactCheckConfigFromUi({ silentToast: e = false } = {}) {
  const t = document.getElementById("v2FcSaveBtn");
  if (t)
    t.disabled = true;
  const n = document.getElementById("v2FcMsg");
  try {
    const o = {
      enabled: Boolean(document.getElementById("v2FcEnabled")?.checked),
      autoSniff: Boolean(document.getElementById("v2FcAutoSniff")?.checked),
      triggerKeywords: document.getElementById("v2FcKeywords")?.value || "",
      cooldownSeconds: Number(document.getElementById("v2FcCooldown")?.value) || 300,
      cacheHours: Number(document.getElementById("v2FcCacheHours")?.value) || 24,
      allowGroups: document.getElementById("v2FcAllowGroups")?.value || ""
    };
    const i = await api("/api/fact-check/config", "POST", { config: o });
    if (i?.ok && i.config) {
      fillFactCheckConfigForm(i.config);
      if (typeof renderV2FeatureHub === "function")
        renderV2FeatureHub();
      if (n) {
        n.textContent = "✅ 基米求真设置已自动保存并热生效";
        n.className = "meta ok";
      }
      if (typeof window !== "undefined" && window.__lgAppleMotion?.showAutoSaveWhisper) {
        window.__lgAppleMotion.showAutoSaveWhisper("section-v2-factcheck");
      }
      if (!e)
        showConsoleToast("✅ 基米求真设置已保存");
    } else {
      if (n) {
        n.textContent = "❌ " + (i?.error || "保存失败");
        n.className = "meta err";
      }
    }
  } catch (o) {
    if (n) {
      n.textContent = "❌ " + (o?.message ?? o);
      n.className = "meta err";
    }
  } finally {
    if (t)
      t.disabled = false;
  }
}
document.getElementById("v2FcSaveBtn")?.addEventListener("click", function() {
  if (__fcAutoSaveTimer) {
    clearTimeout(__fcAutoSaveTimer);
    __fcAutoSaveTimer = null;
  }
  void saveFactCheckConfigFromUi({ silentToast: false });
});
for (const e of [
  "v2FcEnabled",
  "v2FcAutoSniff",
  "v2FcKeywords",
  "v2FcCooldown",
  "v2FcCacheHours",
  "v2FcAllowGroups"
]) {
  document.getElementById(e)?.addEventListener("change", (t) => {
    if (t)
      t.__v2AutoSaveHandled = true;
    if (typeof window !== "undefined" && (window.__fcHydratingForm || window.__v2HydratingForm))
      return;
    if (__fcAutoSaveTimer)
      clearTimeout(__fcAutoSaveTimer);
    __fcAutoSaveTimer = setTimeout(() => {
      __fcAutoSaveTimer = null;
      void saveFactCheckConfigFromUi({ silentToast: true });
    }, 280);
  });
}
document.getElementById("v2FcTestBtn")?.addEventListener("click", async function() {
  const e = document.getElementById("v2FcTestInput")?.value?.trim() || "";
  const t = document.getElementById("v2FcMsg");
  try {
    const n = await api("/api/fact-check/test-detect", "POST", { text: e, hasForward: false, hasMedia: false });
    if (n?.ok) {
      const o = Array.isArray(n.matchedSignals) && n.matchedSignals.length ? n.matchedSignals.join(" + ") : "无命中特征";
      const i = n.cached ? " · 命中24h缓存!" : "";
      if (t) {
        t.textContent = `${n.triggered ? "✅ 会触发求真" : "⏸ 不会触发"} (${n.mode || n.reason || "-"}, 疑似分=${n.score ?? 0}, ${o}${i})`;
        t.className = n.triggered ? "meta ok" : "meta";
      }
    } else if (t) {
      t.textContent = "❌ " + (n?.error || "试测失败");
      t.className = "meta err";
    }
  } catch (n) {
    if (t) {
      t.textContent = "❌ " + (n?.message ?? n);
      t.className = "meta err";
    }
  }
});
document.getElementById("v2FcRefreshBtn")?.addEventListener("click", () => void refreshFactCheckRecords());
document.getElementById("v2FcClearBtn")?.addEventListener("click", async () => {
  await api("/api/fact-check/records/clear", "POST", {});
  await refreshFactCheckRecords();
  showConsoleToast("🧹 已清空辟谣缓存记录");
});
void loadFactCheckConfig();
void refreshFactCheckRecords();
function renderIdiomDictMeta(e) {
  if (!e || typeof e !== "object")
    return;
  const t = document.getElementById("v2IdiomDictBadge");
  const n = document.getElementById("v2IdiomDictSourceStatus");
  const o = document.getElementById("v2IdiomDictMode");
  const i = document.getElementById("v2IdiomDictResetBtn");
  const a = Number(e.totalCount || e.builtinCount || 0);
  if (t && a > 0)
    t.textContent = `词典 ${a.toLocaleString("en-US")} 条`;
  if (o && (e.customMode === "merge" || e.customMode === "replace")) {
    o.value = e.customMode;
  }
  if (i)
    i.hidden = !e.customEnabled;
  if (n) {
    if (e.customEnabled) {
      const d = e.customMode === "replace" ? "替换模式" : "合并模式";
      const l = e.customFileName || "custom-idioms.json";
      n.textContent = `当前使用：内置 + 自定义「${l}」（${d}，自定义 ${Number(e.customCount || 0).toLocaleString("en-US")} 条 / 生效 ${a.toLocaleString("en-US")} 条）`;
      n.className = "meta ok u-m-0";
    } else {
      n.textContent = `当前使用：内置词典（${Number(e.builtinCount || 30895).toLocaleString("en-US")} 条）`;
      n.className = "meta u-m-0";
    }
  }
}
function fillIdiomAnalyzerConfigForm(e = {}, t = 0, n = null) {
  if (typeof window !== "undefined")
    window.__idiomHydratingForm = true;
  try {
    const o = e.enabled !== false;
    const i = (l, s) => {
      const c = document.getElementById(l);
      if (c)
        c.checked = Boolean(s);
    };
    const a = (l, s) => {
      const c = document.getElementById(l);
      if (c && s !== void 0)
        c.value = String(s);
    };
    i("v2IdiomEnabled", o);
    i("v2IdiomOwnerLlm", e.ownerAlwaysLlm !== false);
    i("v2IdiomSlashLlm", e.ownerSlashUseLlm !== false);
    i("v2IdiomOnline", e.enableOnlineLookup !== false);
    i("v2IdiomDerivation", e.showDerivation !== false);
    i("v2IdiomPackForward", Boolean(e.packAsForward));
    a("v2IdiomKeywords", Array.isArray(e.triggerKeywords) ? e.triggerKeywords.join(", ") : "查成语, 成语解析, 这个成语是什么意思");
    a("v2IdiomWhitelist", Array.isArray(e.llmWhitelist) ? e.llmWhitelist.join(", ") : "");
    a("v2IdiomAllowGroups", Array.isArray(e.allowGroups) ? e.allowGroups.join(", ") : "");
    a("v2IdiomStyle", e.llmStyle || "");
    a("v2IdiomPrefix", e.replyPrefix || "");
    if (n) {
      renderIdiomDictMeta(n);
    } else {
      const l = document.getElementById("v2IdiomDictBadge");
      if (l && t > 0)
        l.textContent = `词典 ${Number(t).toLocaleString("en-US")} 条`;
    }
    const d = document.getElementById("v2IdiomStatusPill");
    if (d) {
      const l = Array.isArray(e.llmWhitelist) ? e.llmWhitelist.length : 0;
      d.textContent = o ? `🟢 已启用 · 白名单 ${l} 人` : "⏸ 未启用";
      d.className = o ? "pill g" : "pill";
    }
  } finally {
    if (typeof window !== "undefined")
      window.__idiomHydratingForm = false;
  }
}
async function loadIdiomAnalyzerConfig() {
  try {
    const e = await api("/api/idiom-analyzer/config");
    if (e?.ok && e.config)
      fillIdiomAnalyzerConfigForm(e.config, e.dictCount, e.dictMeta);
  } catch {
    globalThis.noteFallback?.("social-v2-addons:fallback:loadIdiomAnalyzerConfig.api");
  }
}
async function refreshIdiomAnalyzerRecords() {
  const e = document.getElementById("v2IdiomRecordsList");
  if (!e)
    return;
  try {
    const t = await api("/api/idiom-analyzer/records");
    const n = Array.isArray(t?.items) ? t.items : [];
    if (!n.length) {
      patchHtmlIfChanged(e, renderAppleEmptyState({ icon: "book", title: "暂无成语解析记录" }));
      return;
    }
    e.__appleHtmlSig = "";
    e.replaceChildren();
    for (const o of n) {
      const i = document.createElement("div");
      i.className = "wake-monitor-item";
      const a = document.createElement("div");
      a.className = "wake-monitor-top";
      const d = document.createElement("strong");
      const l = o.mode === "llm" ? "🤖 大模型润色" : "⚡ 0-Token 秒回";
      d.textContent = `${l} · ${o.word || "-"} (${o.sessionKey || "-"})`;
      const s = document.createElement("span");
      s.className = "meta";
      s.textContent = o.ts ? new Date(o.ts).toLocaleString("zh-CN", { hour12: false }) : "";
      a.append(d, s);
      const c = document.createElement("div");
      c.className = "meta";
      c.style.whiteSpace = "pre-wrap";
      c.textContent = `${o.sender ? `${o.sender} · ` : ""}${o.source ? `[${o.source}] ` : ""}${o.preview || ""}`;
      i.append(a, c);
      e.appendChild(i);
    }
  } catch {
    globalThis.noteFallback?.("social-v2-addons:fallback:refreshIdiomAnalyzerRecords.api");
  }
}
function syncIdiomStatusPill() {
  const e = document.getElementById("v2IdiomStatusPill");
  const t = Boolean(document.getElementById("v2IdiomEnabled")?.checked);
  const n = document.getElementById("v2IdiomWhitelist")?.value || "";
  const o = n.split(/[\r\n,，;；、\s]+/).map((i) => i.replace(/[^\d]/g, "")).filter(Boolean).length;
  if (e) {
    e.textContent = t ? `内置插件 · 已启用 · 白名单 ${o} 人` : "内置插件 · 未启用";
    e.className = t ? "pill g" : "pill";
  }
}
let __idiomAutoSaveTimer = null;
async function saveIdiomAnalyzerConfigFromUi({ silentToast: e = false } = {}) {
  const t = document.getElementById("v2IdiomSaveBtn");
  if (t)
    t.disabled = true;
  const n = document.getElementById("v2IdiomMsg");
  try {
    const o = {
      enabled: Boolean(document.getElementById("v2IdiomEnabled")?.checked),
      ownerAlwaysLlm: Boolean(document.getElementById("v2IdiomOwnerLlm")?.checked),
      ownerSlashUseLlm: Boolean(document.getElementById("v2IdiomSlashLlm")?.checked),
      enableOnlineLookup: Boolean(document.getElementById("v2IdiomOnline")?.checked),
      showDerivation: Boolean(document.getElementById("v2IdiomDerivation")?.checked),
      packAsForward: Boolean(document.getElementById("v2IdiomPackForward")?.checked),
      triggerKeywords: document.getElementById("v2IdiomKeywords")?.value || "",
      llmWhitelist: document.getElementById("v2IdiomWhitelist")?.value || "",
      allowGroups: document.getElementById("v2IdiomAllowGroups")?.value || "",
      llmStyle: document.getElementById("v2IdiomStyle")?.value || "",
      replyPrefix: document.getElementById("v2IdiomPrefix")?.value || ""
    };
    const i = await api("/api/idiom-analyzer/config", "POST", { config: o });
    if (i?.ok && i.config) {
      fillIdiomAnalyzerConfigForm(i.config, i.dictCount, i.dictMeta);
      if (n) {
        n.textContent = "✅ 成语解析设置已自动保存并热生效";
        n.className = "meta ok";
      }
      if (typeof window !== "undefined" && window.__lgAppleMotion?.showAutoSaveWhisper) {
        window.__lgAppleMotion.showAutoSaveWhisper("section-v2-idiom");
      }
      if (!e)
        showConsoleToast("✅ 成语解析设置已保存");
    } else if (n) {
      n.textContent = "❌ " + (i?.error || "保存失败");
      n.className = "meta err";
    }
  } catch (o) {
    if (n) {
      n.textContent = "❌ " + (o?.message ?? o);
      n.className = "meta err";
    }
  } finally {
    if (t)
      t.disabled = false;
  }
}
document.getElementById("v2IdiomSaveBtn")?.addEventListener("click", function() {
  if (__idiomAutoSaveTimer) {
    clearTimeout(__idiomAutoSaveTimer);
    __idiomAutoSaveTimer = null;
  }
  void saveIdiomAnalyzerConfigFromUi({ silentToast: false });
});
for (const e of [
  "v2IdiomEnabled",
  "v2IdiomOwnerLlm",
  "v2IdiomSlashLlm",
  "v2IdiomOnline",
  "v2IdiomDerivation",
  "v2IdiomPackForward",
  "v2IdiomKeywords",
  "v2IdiomWhitelist",
  "v2IdiomAllowGroups",
  "v2IdiomStyle",
  "v2IdiomPrefix"
]) {
  document.getElementById(e)?.addEventListener("change", (t) => {
    if (t)
      t.__v2AutoSaveHandled = true;
    syncIdiomStatusPill();
    if (typeof window !== "undefined" && (window.__idiomHydratingForm || window.__v2HydratingForm))
      return;
    if (__idiomAutoSaveTimer)
      clearTimeout(__idiomAutoSaveTimer);
    __idiomAutoSaveTimer = setTimeout(() => {
      __idiomAutoSaveTimer = null;
      void saveIdiomAnalyzerConfigFromUi({ silentToast: true });
    }, 280);
  });
}
document.getElementById("v2IdiomTestBtn")?.addEventListener("click", async function() {
  const e = document.getElementById("v2IdiomTestInput")?.value?.trim() || "";
  const t = document.getElementById("v2IdiomMsg");
  const n = document.getElementById("v2IdiomTestPreview");
  try {
    const o = await api("/api/idiom-analyzer/test", "POST", { text: e, isOwner: true });
    if (o?.ok) {
      if (t) {
        t.textContent = o.triggered ? `✅ 命中「${o.word || "-"}」(${o.mode || "-"}, 来源=${o.source || "-"}, 走大模型=${o.useLlm ? "是" : "否"})` : `⏸ 未触发 (${o.reason || "no_match"})`;
        t.className = o.triggered ? "meta ok" : "meta";
      }
      if (n) {
        if (o.preview) {
          n.textContent = o.preview;
          n.hidden = false;
        } else {
          n.hidden = true;
        }
      }
    } else if (t) {
      t.textContent = "❌ " + (o?.error || "试测失败");
      t.className = "meta err";
    }
  } catch (o) {
    if (t) {
      t.textContent = "❌ " + (o?.message ?? o);
      t.className = "meta err";
    }
  }
});
document.getElementById("v2IdiomDictUploadBtn")?.addEventListener("click", () => {
  const e = document.getElementById("v2IdiomDictFileInput");
  if (e) {
    e.value = "";
    e.click();
  }
});
function idiomFields(e) {
  return [
    String(e.pinyin ?? e.py ?? "").trim(),
    String(e.explanation ?? e.def ?? e.meaning ?? e.desc ?? "").trim(),
    String(e.derivation ?? e.origin ?? e.source ?? "").trim(),
    String(e.example ?? e.sample ?? e.sentence ?? "").trim()
  ];
}
async function compactIdiomRows(e) {
  const t = /* @__PURE__ */ Object.create(null);
  for (let n = 0; n < e.length; n++) {
    if (n && n % 4096 === 0)
      await new Promise((a) => setTimeout(a, 0));
    const o = e[n];
    if (!o || typeof o !== "object")
      continue;
    const i = String(o.word ?? o.idiom ?? o.term ?? o.name ?? "").trim();
    if (!i)
      continue;
    t[i] = idiomFields(o);
  }
  return t;
}
document.getElementById("v2IdiomDictFileInput")?.addEventListener("change", async function() {
  const e = this.files?.[0];
  if (!e)
    return;
  const t = document.getElementById("v2IdiomMsg");
  const n = document.getElementById("v2IdiomDictUploadBtn");
  const o = 24 * 1024 * 1024;
  if (e.size > o) {
    if (t) {
      t.textContent = "❌ 文件超过 24MB 上限，请精简后再上传";
      t.className = "meta err";
    }
    return;
  }
  if (n)
    n.disabled = true;
  if (t) {
    t.textContent = `正在解析并导入「${e.name}」…`;
    t.className = "meta";
  }
  try {
    const i = await e.text();
    let a;
    try {
      a = JSON.parse(i.replace(/^\uFEFF/, ""));
    } catch (c) {
      if (t) {
        t.textContent = `❌ JSON 格式无效：${c?.message || c}`;
        t.className = "meta err";
      }
      return;
    }
    const d = Array.isArray(a) ? await compactIdiomRows(a) : a;
    const l = document.getElementById("v2IdiomDictMode")?.value === "replace" ? "replace" : "merge";
    const s = await api("/api/idiom-analyzer/dict/upload", "POST", {
      fileName: e.name,
      mode: l,
      data: d
    });
    if (s?.ok) {
      renderIdiomDictMeta(s.dictMeta);
      const c = s.skipped ? `（跳过 ${s.skipped} 条无效项）` : "";
      const r = `✅ 已导入 ${Number(s.count || 0).toLocaleString("en-US")} 条成语${c}`;
      if (t) {
        t.textContent = r;
        t.className = "meta ok";
      }
      showConsoleToast(r);
    } else if (t) {
      t.textContent = "❌ " + (s?.error || "导入失败");
      t.className = "meta err";
    }
  } catch (i) {
    if (t) {
      t.textContent = "❌ " + (i?.message ?? i);
      t.className = "meta err";
    }
  } finally {
    if (n)
      n.disabled = false;
    this.value = "";
  }
});
document.getElementById("v2IdiomDictResetBtn")?.addEventListener("click", async function() {
  const e = document.getElementById("v2IdiomMsg");
  this.disabled = true;
  try {
    const t = await api("/api/idiom-analyzer/dict/reset", "POST", {});
    if (t?.ok) {
      renderIdiomDictMeta(t.dictMeta);
      if (e) {
        e.textContent = "✅ 已恢复仅用内置词典";
        e.className = "meta ok";
      }
      showConsoleToast("🧹 已恢复仅用内置成语词典");
    } else if (e) {
      e.textContent = "❌ " + (t?.error || "重置失败");
      e.className = "meta err";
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
document.getElementById("v2IdiomRefreshBtn")?.addEventListener("click", () => {
  void loadIdiomAnalyzerConfig();
  void refreshIdiomAnalyzerRecords();
});
document.getElementById("v2IdiomClearBtn")?.addEventListener("click", async () => {
  await api("/api/idiom-analyzer/records/clear", "POST", {});
  await refreshIdiomAnalyzerRecords();
  showConsoleToast("🧹 已清空成语解析记录");
});
void loadIdiomAnalyzerConfig();
void refreshIdiomAnalyzerRecords();
