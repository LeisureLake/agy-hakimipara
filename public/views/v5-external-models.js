let obModelsRevision = 0;
function showObModelsMessage(t = "", e = false) {
  const o = document.getElementById("obModelsMsg");
  o.hidden = !t;
  o.textContent = t;
  o.className = e ? "meta err" : "meta";
}
function syncObExternalModel() {
  const t = document.getElementById("obExtApiTestMsg");
  if (t)
    t.textContent = "";
  const e = obModelInput.value.trim();
  const o = obTarget();
  if (obActiveTarget !== o) {
    obActiveTarget = o;
    obPreference = { ...obDrafts.get(o) };
    obBudget.value = obPreference.budget != null ? String(obPreference.budget) : "";
    obFormat.value = obPreference.format || "auto";
  }
  if (obReported.has(e))
    obPreference.reported = obReported.get(e);
  const n = obReasoningOptions();
  const l = n.choices.length > 0;
  document.getElementById("obModelCustomRow").hidden = Boolean(obModelSelect.value);
  document.getElementById("obReasoningRow").hidden = !l;
  document.getElementById("obEffortLabel").textContent = n.choices.every((r) => ["off", "on"].includes(r)) ? "思考模式" : "思考强度";
  const i = ["default", ...n.choices];
  if (obEffortChoices.dataset.levels !== i.join(",")) {
    obEffortChoices.dataset.levels = i.join(",");
    obEffortChoices.replaceChildren(...i.map((r) => {
      const d = document.createElement("button");
      d.type = "button";
      d.className = "small";
      d.dataset.effort = r;
      d.textContent = obRules.labels[r];
      return d;
    }));
  }
  for (const r of Array.from(obEffortChoices.children)) {
    const d = r.dataset.effort === n.effort;
    r.classList.toggle("primary", d);
    r.setAttribute("aria-pressed", String(d));
  }
  const a = n.budgetMode && n.effort === "on";
  document.getElementById("obBudgetRow").hidden = !a;
  obBudget.min = String(n.min);
  obBudget.max = String(n.max);
  obBudget.required = n.protocol === "budgetOnly" && a;
  obBudget.placeholder = obBudget.required ? "请填写预算" : "留空使用模型默认值";
  document.getElementById("obBudgetRange").textContent = n.min + " ~ " + n.max + " tokens，实际上限以模型为准";
  const s = document.getElementById("obEffortHint");
  const m = n.name || "自定义接口";
  if (n.format === "disabled")
    s.textContent = "不发送思考参数，沿用服务商默认设置。";
  else if (!l) {
    s.textContent = m + (["deepseek-chat", "deepseek-reasoner"].includes(e) && n.name === "DeepSeek" ? " · 当前为旧模型 ID，请选择 Flash 或 Pro。" : " · 未识别到可调档位，沿用服务商默认。可刷新模型或手动选择参数格式。");
  } else {
    const r = n.format === "auto" ? m : "手动指定 · " + obRules.formats[n.format];
    s.textContent = r + " · " + (n.effort === "default" ? "不指定思考参数。" : "仅用于此接口，不影响 AGY 主模型。");
    if (n.protocol === "budgetOnly")
      s.textContent += " 该模型始终思考，开启后可指定预算。";
  }
  const c = !document.getElementById("obOpenaiFields").hidden && !n.vision;
  if (c && !obVisionInput.disabled)
    obVisionInput.dataset.preferred = String(obVisionInput.checked);
  if (!c && obVisionInput.disabled)
    obVisionInput.checked = obVisionInput.dataset.preferred === "true";
  obVisionInput.disabled = c;
  if (c) {
    obVisionInput.checked = false;
    s.textContent += e === "deepseek-v4-pro" ? " Pro 仅支持文本，已暂停附图。" : " 暂不附图。";
  }
}
function rebuildObModelOptions(t = []) {
  const e = obModelInput.value.trim();
  const o = /* @__PURE__ */ new Map();
  const n = obRules.provider(obBaseInput.value);
  const l = {
    通义千问: ["qwen-plus", "qwen-flash", "qwen3.5-plus", "qwen3.6-plus", "qwen4-max"],
    "智谱 GLM": ["glm-4.7-flash", "glm-4.7", "glm-5.2", "glm-5.3", "glm-5.4"],
    百度千帆: ["ernie-5.1", "ernie-5.5-flash-preview", "ernie-light-dt-1.0"],
    硅基流动: ["Qwen/Qwen3-32B", "Pro/deepseek-ai/DeepSeek-V3.2", "deepseek-ai/DeepSeek-V4-Flash"],
    OpenAI: ["gpt-4o-mini", "gpt-5-mini", "gpt-5.2", "gpt-5.4", "o3-mini"],
    OpenRouter: ["openai/gpt-5.2", "deepseek/deepseek-v4-flash"],
    Ollama: ["qwen3:8b", "gpt-oss:20b"]
  };
  if (!t.length)
    for (const i of l[n] || [])
      o.set(i, i);
  if (n === "DeepSeek") {
    o.set("deepseek-flash", "DeepSeek V4.1 Flash · 日常群聊");
    o.set("deepseek-v4-pro", "DeepSeek V4 Pro · 复杂推理");
  }
  for (const i of t) {
    const a = String(i?.id || "").trim();
    if (a && a.length <= 160 && !o.has(a))
      o.set(a, a);
    if (Array.isArray(i?.reported))
      obReported.set(a, i.reported);
  }
  if (e && !o.has(e))
    o.set(e, e);
  obModelSelect.replaceChildren(...Array.from(o, ([i, a]) => createObSelectOption(a, i)), createObSelectOption("自定义模型 ID…", ""));
  obModelSelect.value = e;
  obModelSelect.__aqSync?.();
  syncObExternalModel();
}
function resetObModelOptions() {
  obModelsRevision += 1;
  obReported.clear();
  showObModelsMessage();
  rebuildObModelOptions();
}
obModelSelect.addEventListener("change", () => {
  if (obModelSelect.value)
    obModelInput.value = obModelSelect.value;
  syncObExternalModel();
  if (!obModelSelect.value) {
    obModelInput.focus();
    obModelInput.select();
  }
});
obModelInput.addEventListener("input", syncObExternalModel);
obBaseInput.addEventListener("input", resetObModelOptions);
for (const t of ["obOpenaiApiKey", "obClearOpenaiKey"]) {
  document.getElementById(t).addEventListener("input", resetObModelOptions);
}
obEffortChoices.addEventListener("click", (t) => {
  const e = t.target.closest("button[data-effort]");
  if (!e)
    return;
  obPreference.effort = e.dataset.effort;
  obDrafts.set(obActiveTarget, obPreference);
  syncObExternalModel();
});
obFormat.addEventListener("change", () => {
  obPreference = { format: obFormat.value, effort: "default", reported: obPreference.reported };
  obDrafts.set(obActiveTarget, obPreference);
  obBudget.value = "";
  syncObExternalModel();
});
obBudget.addEventListener("input", () => {
  obPreference.budget = obBudget.value ? obBudget.valueAsNumber : null;
  obDrafts.set(obActiveTarget, obPreference);
  document.getElementById("obExtApiTestMsg").textContent = "";
});
document.getElementById("obRefreshModels").addEventListener("click", async function() {
  const t = ++obModelsRevision;
  this.disabled = true;
  try {
    if (!obBaseInput.value.trim() || !obBaseInput.checkValidity())
      throw new Error("请填写有效的 Base URL");
    showObModelsMessage("正在获取模型列表…");
    const e = collectExternalApiFormPayload({ modelsOnly: true });
    const o = await api("/api/agy/external-models", "POST", {
      provider: "openai-compat",
      externalApi: e,
      modelsOnly: true
    });
    if (t !== obModelsRevision)
      return;
    if (!o?.ok || !o.models?.length)
      throw new Error("未获取到模型列表，请检查端点及密钥，或手动填写模型 ID。");
    rebuildObModelOptions(o.models);
    showObModelsMessage("模型列表已刷新，当前选择保持不变。");
  } catch (e) {
    if (t === obModelsRevision)
      showObModelsMessage(e.message || "模型列表获取失败", true);
  } finally {
    this.disabled = false;
  }
});
function syncExternalApiPanelVisibility({ animate: t = false } = {}) {
  const e = modelNode("obAgyBackendMode")?.value || "auto";
  const o = Boolean(modelNode("obAutoFallbackOnQuota")?.checked);
  const n = e === "openai-compat" || e === "gemini-api";
  const codex = e === "codex-cli";
  const codexCredit = modelNode("obCodexCliCredit");
  if (codexCredit)
    codexCredit.hidden = !codex;
  const l = !codex && (n || o);
  const home = modelNode("obBotAgyHomeEnabled");
  if (home) {
    home.closest(".setting-row").hidden = codex;
    modelNode("obBotAgyHomeBox").hidden = codex || !home.checked;
  }
  const i = modelNode("obQuotaFallbackToggleRow");
  if (i)
    i.hidden = n || codex;
  const a = modelNode("obExternalApiBox");
  const s = modelNode("obFallbackProviderRow");
  const m = modelNode("obFallbackProvider");
  const c = modelNode("obOpenaiFields");
  const r = modelNode("obGeminiFields");
  if (s)
    s.hidden = n || !o;
  const d = n ? e : m?.value === "gemini-api" ? "gemini-api" : "openai-compat";
  if (c)
    c.hidden = d !== "openai-compat";
  if (r)
    r.hidden = d !== "gemini-api";
  modelNode("obModelLabel").textContent = n ? "默认模型" : "备用模型";
  syncObExternalModel();
  if (a) {
    const u = a.hidden;
    a.hidden = !l;
    if (t && l && u && typeof window.animateSubPanel === "function") {
      window.animateSubPanel(a);
    }
  }
}
function readExternalSecret(t) {
  const e = document.getElementById(t);
  return e?.value?.trim() || "";
}
function collectExternalApiFormPayload({ modelsOnly: t = false } = {}) {
  const e = !document.getElementById("obExternalApiBox").hidden && !document.getElementById("obOpenaiFields").hidden;
  if (e && !t && !obModelInput.value.trim())
    throw new Error("请先选择或填写模型 ID");
  const o = obReasoningOptions();
  if (e && !t && o.budgetMode && o.effort === "on" && !obBudget.reportValidity()) {
    throw new Error("请检查思考预算的取值范围");
  }
  const [n, l] = [readExternalSecret("obOpenaiApiKey"), readExternalSecret("obGeminiApiKey")];
  return {
    autoFallbackOnQuota: Boolean(document.getElementById("obAutoFallbackOnQuota")?.checked),
    quotaThresholdPercent: (() => {
      const i = Number(document.getElementById("obQuotaThresholdPercent")?.value);
      return Number.isFinite(i) ? Math.min(99, Math.max(0, Math.round(i))) : 0;
    })(),
    fallbackProvider: document.getElementById("obFallbackProvider")?.value || "openai-compat",
    openaiBaseUrl: document.getElementById("obOpenaiBaseUrl")?.value?.trim() || "https://api.openai.com/v1",
    openaiApiKey: n,
    clearOpenaiApiKey: Boolean(document.getElementById("obClearOpenaiKey")?.checked),
    openaiModel: obModelInput.value.trim() || void 0,
    deepseekEffort: obLegacyEffort,
    openaiReasoning: {
      format: o.format,
      effort: o.effort,
      budget: o.budget,
      reported: obPreference.reported
    },
    geminiBaseUrl: document.getElementById("obGeminiBaseUrl")?.value?.trim() || "https://generativelanguage.googleapis.com",
    geminiApiKey: l,
    clearGeminiApiKey: Boolean(document.getElementById("obClearGeminiKey")?.checked),
    geminiModel: document.getElementById("obGeminiModel")?.value?.trim() || "gemini-2.5-flash",
    visionEnabled: obVisionInput.disabled ? obVisionInput.dataset.preferred === "true" : obVisionInput.checked
  };
}
function normalizedQuotaThreshold(t) {
  const e = Number(t);
  return Number.isFinite(e) ? Math.min(99, Math.max(0, Math.round(e))) : 0;
}
function renderExternalApiPanel(t) {
  const e = t?.externalApi || {};
  const o = modelNode("obAutoFallbackOnQuota");
  const n = modelNode("obFallbackProvider");
  const l = modelNode("obQuotaThresholdPercent");
  const i = modelNode("obQuotaThresholdHint");
  if (o)
    o.checked = Boolean(e.autoFallbackOnQuota);
  if (n)
    n.value = e.fallbackProvider === "gemini-api" ? "gemini-api" : "openai-compat";
  const a = normalizedQuotaThreshold(e.quotaThresholdPercent);
  if (l)
    l.value = String(a);
  if (i) {
    const B = typeof t?.quotaPercent === "number" && Number.isFinite(t.quotaPercent) ? `当前剩余 ${t.quotaPercent}% · ` : "";
    i.textContent = a > 0 ? `${B}≤${a}% 主动切换备用 API` : `${B}填 20 即 ≤20% 主动切；0 仅 429 兜底`;
  }
  const s = modelNode("obOpenaiBaseUrl");
  const m = modelNode("obOpenaiApiKey");
  const c = modelNode("obClearOpenaiKey");
  const r = modelNode("obOpenaiModel");
  const d = modelNode("obOpenaiKeyBadge");
  if (s)
    s.value = e.openaiBaseUrl || "https://api.openai.com/v1";
  if (m)
    m.value = "";
  if (c)
    c.checked = false;
  if (r)
    r.value = e.openaiModel || "gpt-4o-mini";
  if (d) {
    d.textContent = e.hasOpenaiApiKey ? `🔒 已保存密钥（${e.openaiApiKeyPreview || "***"}），留空保持不变` : "尚未保存 API Key（本地免密服务如 Ollama 可直接留空）";
    d.className = e.hasOpenaiApiKey ? "meta ok" : "meta";
  }
  const u = modelNode("obGeminiBaseUrl");
  const g = modelNode("obGeminiApiKey");
  const p = modelNode("obClearGeminiKey");
  const f = modelNode("obGeminiModel");
  const b = modelNode("obGeminiKeyBadge");
  if (u)
    u.value = e.geminiBaseUrl || "https://generativelanguage.googleapis.com";
  if (g)
    g.value = "";
  if (p)
    p.checked = false;
  if (f)
    f.value = e.geminiModel || "gemini-2.5-flash";
  if (b) {
    b.textContent = e.hasGeminiApiKey ? `🔒 已保存 Gemini API Key（${e.geminiApiKeyPreview || "***"}），留空保持不变` : "尚未保存 Google Gemini API Key";
    b.className = e.hasGeminiApiKey ? "meta ok" : "meta";
  }
  obVisionInput.disabled = false;
  obVisionInput.checked = e.visionEnabled !== false;
  obLegacyEffort = e.deepseekEffort || "default";
  obActiveTarget = "";
  obDrafts.clear();
  obDrafts.set(obTarget(), e.openaiReasoning || {});
  resetObModelOptions();
  const y = t?.backendMode || "auto";
  const h = modelNode("obAgyEngineDetails");
  if (h && (y === "openai-compat" && !e.openaiReady || y === "gemini-api" && !e.geminiReady)) {
    h.open = true;
  }
  syncExternalApiPanelVisibility({ animate: false });
}
function renderAgyEngineBadge(t) {
  const e = modelNode("obAgyBinStatus");
  if (!e || !t)
    return;
  const o = t.backendMode || "auto";
  const n = t.externalApi || {};
  const l = t.botAgyHomeEnabled || t.botAgyHome ? " · 🛡️ CLI 独立目录已隔离" : "";
  const i = normalizedQuotaThreshold(n.quotaThresholdPercent);
  const a = typeof t.quotaPercent === "number" && Number.isFinite(t.quotaPercent) ? ` · 当前额度 ${t.quotaPercent}%` : "";
  const s = n.autoFallbackOnQuota ? n.fallbackReady ? ` · 🛡️ 自动切换(${n.effectiveFallbackProvider === "gemini-api" ? "Gemini API" : "OpenAI API"}${i > 0 ? ` · ≤${i}%` : " · 429"})已开启${a}` : " · ⚠️ 自动切换待填密钥" : "";
  const badge = (ok, text) => {
    e.textContent = text;
    e.className = ok ? "meta ok" : "meta err";
    renderObAgyChecklistItem(t);
  };
  if (o === "codex-cli") {
    const c = t.codex;
    return badge(c?.ready, c?.ready ? "Codex CLI 已就绪 · " + formatModelBadge(c.model, c.effort) : c?.error || "请先登录 Codex CLI");
  }
  if (o === "openai-compat")
    return badge(n.openaiReady, n.openaiReady
      ? `✅ OpenAI 兼容 API 已就绪 (${n.openaiBaseUrl || "自定义端点"} · 模型 ${n.openaiModel || "未指定"})`
      : "⚠️ OpenAI 兼容 API 尚未配置完整，请在下方填写 Base URL、API Key 与模型名称并保存");
  if (o === "gemini-api")
    return badge(n.geminiReady, n.geminiReady
      ? `✅ Google Gemini 官方 API 已就绪 (模型 ${n.geminiModel || "gemini-2.5-flash"} · Key ${n.geminiApiKeyPreview || "已配置"})`
      : "⚠️ Google Gemini API 尚未配置密钥，请在下方填写 AI Studio API Key 并保存");
  if (t.quotaFallbackActive) {
    const d = getQuotaFallbackMeta({ backend: "agy-cli", agy: t });
    const u = [d.providerLabel, d.model, d.effort && "思考：" + d.effort].filter(Boolean).join(" · ");
    return badge(true, t.quotaFallbackReason === "threshold"
      ? `⚡ AGY 剩余额度 ${t.quotaPercent ?? "?"}% · 设定阈值 ${t.quotaThresholdPercent || i}% · ${u} 接管中，额度恢复后自动切回 AGY`
      : `⚡ AGY 429 冷却中，当前已由备用 ${u} 无感接管回复`);
  }
  const { client: m, cli: c, hint: r } = obLocalEngine(t);
  if (m) return badge(true, `✅ 客户端内置引擎已就绪 (${t.clientLsAddress || "本地连接"}) · 无需安装 CLI${l}${s}`);
  if (!c) return badge(false, `⚠️ ${r || "未检测到 agy CLI，请检查安装路径。"}${s}`);
  badge(true, `✅ agy CLI 已就绪 (${t.resolvedBinaryPath || t.binaryPath || "agy"})${l}${s} ${r}`);
}
document.getElementById("obAgyBackendMode").addEventListener("change", function() {
  const t = document.getElementById("obCliPathRow");
  if (t) {
    const e = this.value === "agy-cli";
    t.hidden = !e;
    if (e && typeof window.animateSubPanel === "function")
      window.animateSubPanel(t);
  }
  syncExternalApiPanelVisibility({ animate: true });
});
document.getElementById("obAutoFallbackOnQuota")?.addEventListener("change", () => {
  syncExternalApiPanelVisibility({ animate: true });
});
document.getElementById("obFallbackProvider")?.addEventListener("change", () => {
  syncExternalApiPanelVisibility({ animate: true });
});
document.querySelectorAll("[data-ext-preset]").forEach((t) => {
  t.addEventListener("click", () => {
    const e = EXT_OPENAI_PRESETS[t.dataset.extPreset];
    if (!e)
      return;
    const o = document.getElementById("obOpenaiBaseUrl");
    const n = document.getElementById("obOpenaiModel");
    if (o && o.value !== e.baseUrl) {
      const i = document.getElementById("obOpenaiApiKey");
      if (i)
        i.value = "";
      const a = document.getElementById("obOpenaiKeyBadge");
      if (a)
        a.textContent = "切换服务商后请填写对应 API Key";
    }
    if (o)
      o.value = e.baseUrl;
    if (n)
      n.value = e.model;
    resetObModelOptions();
    const l = document.getElementById("obExtApiTestMsg");
    if (l) {
      l.textContent = `已填入 ${t.textContent} 端点与推荐模型，请确认密钥后测试或保存`;
      l.className = "meta";
    }
  });
});
document.getElementById("obTestExtApiBtn")?.addEventListener("click", async function() {
  this.disabled = true;
  const t = document.getElementById("obExtApiTestMsg");
  if (t) {
    t.textContent = "正在探测外部 API 连通性…";
    t.className = "meta";
  }
  try {
    const e = document.getElementById("obAgyBackendMode")?.value || "auto";
    const o = e === "openai-compat" || e === "gemini-api";
    const n = o ? e : document.getElementById("obFallbackProvider")?.value === "gemini-api" ? "gemini-api" : "openai-compat";
    const l = collectExternalApiFormPayload();
    const i = await api("/api/agy/external-test", "POST", { provider: n, externalApi: l });
    if (i?.ok) {
      const a = n === "openai-compat" ? externalEffortLabel(l) : "";
      const s = `✅ 连通正常${a ? ` · 思考：${a}` : ""} · ${i.model || ""} · ${Number(i.latencyMs) || 0}ms（回复: ${i.sampleReply || "OK"}）`;
      if (t) {
        t.textContent = s;
        t.className = "meta ok";
      }
      showConsoleToast(s);
    } else {
      const a = `❌ ${i?.error || "连通性测试失败"}`;
      if (t) {
        t.textContent = a;
        t.className = "meta err";
      }
      showConsoleToast(a);
    }
  } catch (e) {
    if (t) {
      t.textContent = "❌ " + (e?.message ?? e);
      t.className = "meta err";
    }
  } finally {
    this.disabled = false;
  }
});
document.getElementById("obBotAgyHomeEnabled")?.addEventListener("change", function() {
  const t = document.getElementById("obBotAgyHomeBox");
  if (t) {
    t.hidden = !this.checked;
    if (this.checked && typeof window.animateSubPanel === "function")
      window.animateSubPanel(t);
  }
});
document.getElementById("obSaveAgyBinBtn").addEventListener("click", async function() {
  this.disabled = true;
  const t = document.getElementById("obAgyBinStatus");
  try {
    const backendMode = modelNode("obAgyBackendMode").value;
    const codex = backendMode === "codex-cli";
    if (codex) t.textContent = "正在检测 Codex CLI…";
    let a = await api("/api/agy/config", "POST", codex ? { backendMode } : {
      backendMode,
      binaryPath: modelNode("obAgyBinInput").value.trim(),
      botAgyHomeEnabled: Boolean(modelNode("obBotAgyHomeEnabled")?.checked),
      botAgyHomePath: modelNode("obBotAgyHomeInput")?.value?.trim() || "",
      externalApi: collectExternalApiFormPayload()
    });
    if (codex && a.codexRepair) {
      const { id, changes } = a.codexRepair;
      if (!await uiConfirm("以下 Codex 模型或思考强度已不可用\n\n" + changes.join("\n") + "\n\n按上面的方式调整并切换到 Codex CLI？")) {
        t.textContent = "已取消，原引擎和模型设置保持不变";
        t.className = "meta";
        return;
      }
      a = await api("/api/agy/config", "POST", { backendMode, confirmCodexRepair: id });
    }
    if (a.ok) {
      if (!codex) {
        renderExternalApiPanel(a);
        renderBotAgyHomePanel(a);
      }
      renderAgyEngineBadge(a);
      const s = a.credentialSync?.hasCredentials ? `（已同步桌面端 ${a.credentialSync.syncedCount ?? 0} 项登录凭据）` : "";
      showConsoleToast(t.classList.contains("err") ? `设置已保存，尚未就绪。${t.textContent}` : `✅ AI 推理引擎设置已保存生效${s}`);
      await loadOnboardingConfig();
      if (typeof refreshDshModel === "function") {
        await refreshDshModel(!codex);
      }
      await refresh();
    } else {
      t.textContent = "❌ " + (a.error || "保存失败");
      t.className = "meta err";
    }
  } catch (e) {
    t.textContent = "❌ " + (e?.message ?? e);
    t.className = "meta err";
  } finally {
    this.disabled = false;
  }
});
document.getElementById("obSyncBotHomeCredsBtn")?.addEventListener("click", async function() {
  this.disabled = true;
  const t = document.getElementById("obBotAgyHomeCredStatus");
  if (t) {
    t.textContent = "正在从桌面主目录安全同步登录凭据（自动剔除第三方 MCP 与钩子）…";
    t.className = "meta";
  }
  try {
    const e = document.getElementById("obBotAgyHomeInput")?.value?.trim() || "";
    const o = await api("/api/agy/bot-home/sync", "POST", { botAgyHomePath: e });
    if (o?.ok) {
      renderBotAgyHomePanel({ botAgyHomeEnabled: true, botAgyHomePath: e, botAgyHomeStatus: o.botAgyHomeStatus });
      if (o.hasCredentials) {
        showConsoleToast(`✅ 已同步 ${o.syncedCount ?? 0} 项至隔离目录，请确认客户端登录状态`);
      } else {
        showConsoleToast("⚠️ 桌面主目录暂未检测到 CLI 凭据文件，请使用右侧终端引导登录");
      }
    } else if (t) {
      t.textContent = "❌ " + (o?.error || "同步凭据失败");
      t.className = "meta err";
    }
  } catch (e) {
    if (t) {
      t.textContent = "❌ " + (e?.message ?? e);
      t.className = "meta err";
    }
  } finally {
    this.disabled = false;
  }
});
document.getElementById("obLaunchBotHomeLoginBtn")?.addEventListener("click", async function() {
  this.disabled = true;
  try {
    const t = document.getElementById("obBotAgyHomeInput")?.value?.trim() || "";
    const e = await api("/api/agy/bot-home/login", "POST", { botAgyHomePath: t });
    if (e?.loginCommand) {
      const o = document.getElementById("obBotAgyHomeLoginCmd");
      if (o)
        o.textContent = e.loginCommand;
    }
    if (e?.ok && e.launched) {
      showConsoleToast("🔑 已拉起独立隔离终端窗口，请在终端中完成 agy login 后回到此处查看状态");
    } else if (e?.ok && e.fallbackCopy) {
      await copyTextWithFallback(e.loginCommand || "");
      showConsoleToast("📋 当前系统无桌面终端窗口，已为你复制隔离目录登录命令");
    } else {
      showConsoleToast("❌ " + (e?.error || "无法启动终端登录，请直接复制下方命令执行"));
    }
  } catch (t) {
    showConsoleToast("❌ " + (t?.message ?? t));
  } finally {
    this.disabled = false;
  }
});
document.getElementById("obCopyBotHomeLoginCmdBtn")?.addEventListener("click", async () => {
  const t = document.getElementById("obBotAgyHomeLoginCmd");
  const e = t?.textContent || "";
  if (await copyTextWithFallback(e)) {
    showConsoleToast("📋 已复制隔离目录 agy login 命令");
  } else {
    selectElementText(t);
    showConsoleToast("已选中命令文本，请按 Ctrl+C 复制");
  }
});
