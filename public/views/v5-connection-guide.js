function syncOnboardingSectionVisibility() {
  const e = typeof currentConsolePage === "string" && currentConsolePage === "onboarding";
  const n = document.getElementById("section-onboarding-status");
  const i = document.getElementById("section-onboarding-step2");
  const t = document.getElementById("section-onboarding-launcher");
  const s = document.getElementById("section-onboarding-checklist");
  const o = document.getElementById("obJumpNav");
  const d = document.getElementById("obStatusEditBtn");
  if (!e) {
    for (const c of [o, n, i, t, s]) {
      if (c)
        c.hidden = true;
    }
    return;
  }
  const a = Boolean(obLastConnected || typeof lastKnownStatus !== "undefined" && lastKnownStatus?.onebot?.connected);
  const l = obActiveJumpTarget || "section-onboarding-status";
  if (o) {
    o.hidden = false;
    o.querySelectorAll("[data-jump-target]").forEach((c) => {
      const b = c.dataset.jumpTarget === l;
      c.classList.toggle("is-active", b);
      c.setAttribute("aria-selected", String(b));
    });
    o.__lgSeg?.sync?.();
  }
  if (n)
    n.hidden = false;
  const r = l === "section-onboarding-step2" || l === "section-onboarding-status" && (!a || obEditExpanded);
  if (i)
    i.hidden = !r;
  if (t)
    t.hidden = l !== "section-onboarding-launcher";
  if (s)
    s.hidden = !(l === "section-onboarding-checklist" || l === "section-onboarding-status" && a && !obEditExpanded);
  if (d) {
    d.hidden = !a;
    d.textContent = r ? "收起连接设置" : "修改连接";
  }
}
window.syncOnboardingSectionVisibility = syncOnboardingSectionVisibility;
window.setOnboardingSubTab = function(e, { animate: n = true } = {}) {
  const i = [
    "section-onboarding-status",
    "section-onboarding-step2",
    "section-onboarding-launcher",
    "section-onboarding-checklist"
  ];
  const t = obActiveJumpTarget || "section-onboarding-status";
  const s = e || "section-onboarding-status";
  const o = typeof currentConsolePage === "string" && currentConsolePage === "onboarding";
  const d = typeof window.resolveTabDirection === "function" ? window.resolveTabDirection(i, t, s) : { dir: 1, span: 1, changed: t !== s };
  const a = ["section-onboarding-step2", "section-onboarding-launcher", "section-onboarding-checklist"].map((c) => document.getElementById(c)).filter(Boolean);
  const l = a.filter((c) => !c.hidden);
  const r = () => {
    obActiveJumpTarget = s;
    if (obActiveJumpTarget === "section-onboarding-step2") {
      obEditExpanded = true;
    } else if (obActiveJumpTarget === "section-onboarding-status" && (obLastConnected || typeof lastKnownStatus !== "undefined" && lastKnownStatus?.onebot?.connected)) {
      obEditExpanded = false;
    }
    syncOnboardingSectionVisibility();
  };
  if (n && o && d.changed && typeof window.transitionSubTabPanels === "function") {
    window.transitionSubTabPanels({
      prevEls: l,
      nextEls: () => a.filter((c) => !c.hidden),
      dir: d.dir,
      span: d.span,
      animate: true,
      applyVisibility: r
    });
  } else {
    r();
  }
  if (obActiveJumpTarget === "section-onboarding-step2") {
    requestAnimationFrame(() => document.getElementById("obModeTabs")?.__lgSeg?.sync?.({ immediate: true }));
  }
};
window.notifyOnebotLiveConnected = function(e) {
  const n = Boolean(e);
  const i = !obLastConnected && n;
  if (n)
    obLastConnected = true;
  if (i) {
    obEditExpanded = false;
    if (obActiveJumpTarget === "section-onboarding-step2") {
      obActiveJumpTarget = "section-onboarding-status";
    }
  }
  syncOnboardingSectionVisibility();
};
const OB_MCP_DONE_STORAGE_KEY = "hakimi.onboarding.mcpAllowDone";
function isObMcpAllowDone() {
  try {
    return window.localStorage?.getItem(OB_MCP_DONE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}
function setObMcpAllowDone(e) {
  try {
    if (e)
      window.localStorage?.setItem(OB_MCP_DONE_STORAGE_KEY, "1");
    else
      window.localStorage?.removeItem(OB_MCP_DONE_STORAGE_KEY);
  } catch {
    globalThis.noteFallback?.("onboarding:cleanup:setObMcpAllowDone.removeItem");
  }
}
function renderObMcpChecklistItem() {
  const e = document.getElementById("obCheckMcp");
  const n = document.getElementById("obCheckMcpTitle");
  const i = document.getElementById("obMarkMcpDoneBtn");
  if (!e)
    return;
  const t = isObMcpAllowDone();
  if (n) {
    n.textContent = t ? "✅ MCP 权限放行规则（3 条）：已确认添加" : "⬜ MCP 权限放行规则（3 条）";
  }
  if (i) {
    i.textContent = t ? "↩ 标记为未完成" : "✅ 我已在客户端设置里添加";
  }
  e.classList.toggle("is-done", t);
  e.open = !t;
}
function renderObAgyChecklistItem(e) {
  const n = document.getElementById("obCheckAgy");
  const i = document.getElementById("obCheckAgyTitle");
  const t = document.getElementById("obCheckAgyDesc");
  if (!n)
    return;
  const s = e?.backendMode || "auto";
  const o = e?.externalApi || {};
  let d = false;
  let a = "⬜ AI 引擎：尚未就绪";
  let l = "未检测到运行中的反重力客户端、独立 agy CLI 或外部 API；请保持客户端开启，或前往模型与引擎设置配置。";
  if (s === "openai-compat") {
    d = Boolean(o.openaiReady);
    a = d ? `✅ AI 引擎：OpenAI 兼容 API 已就绪 (${o.openaiModel || "自定义模型"})` : "⬜ AI 引擎：OpenAI 兼容 API 待填写密钥";
    l = d ? `直连 ${o.openaiBaseUrl || "OpenAI 兼容接口"}，完整保留角色卡、唤醒词与猫的记忆。` : "请前往「模型与思考 -> AI 推理引擎」填写 Base URL、API Key 与默认模型。";
  } else if (s === "gemini-api") {
    d = Boolean(o.geminiReady);
    a = d ? `✅ AI 引擎：Google Gemini API 已就绪 (${o.geminiModel || "gemini-2.5-flash"})` : "⬜ AI 引擎：Google Gemini API 待填写密钥";
    l = d ? `通过 Google Gemini 官方 API 直连（模型 ${o.geminiModel || "gemini-2.5-flash"}），完整支持多模态看图与猫的记忆。` : "请前往「模型与思考 -> AI 推理引擎」填写 Gemini API Key 与默认模型。";
  } else {
    d = Boolean(e?.clientLsConnected || e?.binaryExists || o.fallbackReady);
    const r = o.fallbackReady ? `（已开启 429 自动降级至 ${o.effectiveFallbackProvider === "gemini-api" ? "Gemini API" : "OpenAI 兼容 API"}）` : "";
    if (e?.clientLsConnected) {
      a = "✅ AI 引擎：客户端内置引擎已就绪";
      l = `正在使用客户端内置引擎（${e.clientLsAddress || "本地连接"}），免装 CLI${r}。`;
    } else if (e?.binaryExists) {
      a = "✅ AI 引擎：agy CLI 已就绪";
      l = `已就绪（${e.resolvedBinaryPath || e.binaryPath || "agy"}）${r}。`;
    } else if (o.fallbackReady) {
      a = "✅ AI 引擎：备用外部 API 守护已就绪";
      l = `反重力未开启，但已配置 ${o.effectiveFallbackProvider === "gemini-api" ? "Google Gemini API" : "OpenAI 兼容 API"} 备用通道。`;
    }
  }
  if (i)
    i.textContent = a;
  if (t)
    t.textContent = l;
  n.classList.toggle("is-done", d);
  n.open = !d;
}
function renderObChecklist(e, n) {
  renderObAgyChecklistItem(e?.agy);
  renderObMcpChecklistItem();
  const i = document.getElementById("obCheckWhitelist");
  const t = document.getElementById("obCheckWhitelistTitle");
  const s = document.getElementById("obCheckWhitelistDesc");
  if (i) {
    const o = Array.isArray(n?.allow?.groups) ? n.allow.groups.length : 0;
    const d = Array.isArray(n?.allow?.private) ? n.allow.private.length : 0;
    const a = o > 0 || d > 0;
    if (t) {
      t.textContent = a ? `✅ 白名单已配置（${o} 个群 · ${d} 个私聊）` : "⬜ 白名单尚未配置（至少勾选 1 个群或好友）";
    }
    if (s) {
      s.textContent = a ? "只有已勾选的群聊或私聊好友，猫猫才会接收和回复；可随时去白名单页增删。" : "默认安全白名单处于空置状态，请前往勾选允许猫猫发言的 QQ 群或好友。";
    }
    i.classList.toggle("is-done", a);
    i.open = !a;
  }
}
function buildObStatusChip(e, n, { warn: i = false } = {}) {
  const t = document.createElement("span");
  t.className = "ob-status-chip" + (i ? " warn" : "");
  const s = document.createElement("span");
  s.textContent = e + " ";
  const o = document.createElement("b");
  o.textContent = String(n);
  t.append(s, o);
  return t;
}
function obStatusNodes() {
  const e = document.getElementById("obStatusDot");
  const n = document.getElementById("obStatusTitle");
  const i = document.getElementById("obStatusSub");
  const t = document.getElementById("obStatusChips");
  const s = document.getElementById("section-onboarding-step2");
  if (!e || !n || !i || !t || !s)
    return;
  return { dotEl: e, titleEl: n, subEl: i, chipsEl: t };
}
function renderObStatusCard(e, n) {
  const i = obStatusNodes();
  if (!i)
    return;
  const { dotEl: t, titleEl: s, subEl: o, chipsEl: d } = i;
  const a = e?.onebot || {};
  const l = Boolean(e?.health?.connected || typeof lastKnownStatus !== "undefined" && lastKnownStatus?.onebot?.connected);
  const r = a.mode === "ws-reverse";
  if (!obLastConnected && l) {
    obEditExpanded = false;
    if (obActiveJumpTarget === "section-onboarding-step2") {
      obActiveJumpTarget = "section-onboarding-status";
    }
  }
  obLastConnected = l;
  t.className = "ob-status-dot " + (l ? "is-ok" : r ? "is-wait" : "is-err");
  s.textContent = l ? "机器人已连接" : r ? "等待机器人反向连入" : "机器人尚未连接";
  if (e?.self?.user_id != null) {
    o.textContent = e.self.nickname ? `${e.self.nickname} (${e.self.user_id})` : String(e.self.user_id);
  } else {
    o.textContent = l ? "账号信息读取中" : "请在下方完成连接配置";
  }
  o.className = "meta";
  const c = [];
  const b = obPresetsCache.find((g) => g.id === a.preset);
  let f = b?.title || a.preset || "未选择";
  if (e?.implementation?.app_name) {
    const g = e.implementation.app_version ? ` ${e.implementation.app_version}` : "";
    f += ` · ${e.implementation.app_name}${g}`;
  }
  c.push(buildObStatusChip("框架", f));
  const v = r ? "反向 WS" : a.mode === "hybrid" ? "正向 WS + HTTP" : "正向 WS";
  let y = r ? e?.reverseWsUrl || "" : a.wsUrl || "未填";
  if (a.mode === "hybrid" && a.httpUrl)
    y += ` + ${a.httpUrl}`;
  c.push(buildObStatusChip("连接", `${v} ${y}`.trim()));
  c.push(buildObStatusChip("Token", a.hasToken ? "已设置" : "未设置", { warn: !a.hasToken }));
  const h = Array.isArray(n?.allow?.groups) ? n.allow.groups.length : 0;
  const I = Array.isArray(n?.allow?.private) ? n.allow.private.length : 0;
  c.push(buildObStatusChip("白名单", `${h} 个群 · ${I} 个私聊`, {
    warn: h === 0 && I === 0
  }));
  let u = "未就绪";
  let m = true;
  const w = e?.agy?.backendMode || "auto";
  const p = e?.agy?.externalApi || {};
  if (w === "openai-compat") {
    u = p.openaiReady ? `OpenAI API (${p.openaiModel || "就绪"})` : "OpenAI API 待配置";
    m = !p.openaiReady;
  } else if (w === "gemini-api") {
    u = p.geminiReady ? `Gemini API (${p.geminiModel || "就绪"})` : "Gemini API 待配置";
    m = !p.geminiReady;
  } else if (e?.agy?.quotaFallbackActive) {
    u = `429 备用接管 (${e.agy.quotaFallbackBackend === "gemini-api" ? "Gemini" : "OpenAI"})`;
    m = false;
  } else if (e?.agy?.clientLsConnected) {
    u = "客户端内置引擎就绪";
    m = false;
  } else if (e?.agy?.binaryExists) {
    u = "agy CLI 就绪";
    m = false;
  } else if (p.fallbackReady) {
    u = "备用 API 已就绪";
    m = false;
  }
  c.push(buildObStatusChip("AI 引擎", u, { warn: m }));
  d.replaceChildren(...c);
  const C = document.getElementById("obManualPresetDetails");
  if (C) {
    C.open = !l;
  }
  syncOnboardingSectionVisibility();
}
function syncObModeVisibility(e, { animate: n = false } = {}) {
  const i = obCurrentMode || "ws-reverse";
  obCurrentMode = e || "ws-reverse";
  const t = typeof window.resolveTabDirection === "function" ? window.resolveTabDirection(["ws-reverse", "ws-forward", "hybrid"], i, obCurrentMode) : { dir: 1, span: 1, changed: i !== obCurrentMode };
  document.querySelectorAll("#obModeTabs [data-ob-mode]").forEach((c) => {
    const b = c.dataset.obMode === obCurrentMode;
    c.classList.toggle("active", b);
    c.classList.toggle("is-active", b);
    c.setAttribute("aria-selected", String(b));
  });
  document.getElementById("obModeTabs")?.__lgSeg?.sync();
  const s = document.getElementById("obReverseBox");
  const o = document.getElementById("obForwardBox");
  const d = document.getElementById("obHttpBox");
  const a = [s, o, d].filter(Boolean);
  const l = a.filter((c) => !c.hidden);
  const r = () => {
    if (s)
      s.hidden = obCurrentMode !== "ws-reverse";
    if (o)
      o.hidden = obCurrentMode === "ws-reverse";
    if (d)
      d.hidden = obCurrentMode !== "hybrid";
    const c = document.getElementById("obCopyOpenqqJsonBtn");
    if (c)
      c.hidden = !(obCurrentMode === "ws-reverse" && String(obCurrentPresetId).startsWith("openqq"));
    updateObReverseUrlPreview();
  };
  if (n && t.changed && typeof window.transitionSubTabPanels === "function") {
    window.transitionSubTabPanels({
      prevEls: l,
      nextEls: () => a.filter((c) => !c.hidden),
      dir: t.dir,
      span: t.span,
      hostCard: document.getElementById("section-onboarding-step2"),
      animate: true,
      applyVisibility: r
    });
  } else {
    r();
  }
}
function updateObReverseUrlPreview() {
  const e = (document.getElementById("obReversePath").value || "/onebot/v11/ws").trim();
  const n = (e.startsWith("/") ? e : "/" + e).replace(/\/+$/, "") || "/onebot/v11/ws";
  document.getElementById("obReverseUrlText").textContent = `ws://127.0.0.1:${obBridgePort}${n}`;
}
function renderObGuide(e, { animate: n = false } = {}) {
  if (!e)
    return;
  document.getElementById("obGuideTitle").textContent = `📖 ${e.title} · 配置步骤`;
  const i = document.getElementById("obGuideSteps");
  i.replaceChildren();
  const t = document.getElementById("obReverseUrlText").textContent;
  for (const s of e.steps || []) {
    const o = document.createElement("li");
    o.textContent = String(s).replaceAll("ws://127.0.0.1:3100/onebot/v11/ws", t).replaceAll("ws://127.0.0.1:3120/onebot/v11/ws", t).replaceAll("Port 设为 3100", `Port 设为 ${obBridgePort}`);
    i.appendChild(o);
  }
  if (n && typeof window.staggerRevealCards === "function") {
    if (typeof window.animateSubPanel === "function")
      window.animateSubPanel(document.getElementById("obGuideBox"));
    window.staggerRevealCards(i.querySelectorAll("li"), {
      baseDelay: 25,
      stepMs: 36,
      sortVisual: false
    });
  }
}
function renderObPresets() {
  const e = document.getElementById("obPresetGrid");
  if (!e)
    return;
  e.replaceChildren();
  const n = obPresetsCache.filter((t) => t && !t.hiddenInOnebotOnboarding && t.id !== "wechat-4x-local");
  if (!n.some((t) => t.id === obCurrentPresetId) && n[0]) {
    obCurrentPresetId = n[0].id;
  }
  for (const t of n) {
    const s = document.createElement("button");
    s.type = "button";
    s.className = "ob-preset-card" + (t.id === obCurrentPresetId ? " active" : "");
    s.innerHTML = `<div class="ob-preset-head"><span class="ob-preset-fw">${esc(t.title)}</span><span class="ob-preset-badge">${esc(t.badge || t.mode)}</span></div><div class="ob-preset-desc">${esc(t.summary || "")}</div>`;
    s.addEventListener("click", () => {
      obCurrentPresetId = t.id;
      document.getElementById("obWsUrl").value = t.wsUrl || "ws://127.0.0.1:3001";
      document.getElementById("obHttpUrl").value = t.httpUrl || "";
      document.getElementById("obReversePath").value = t.reversePath || "/onebot/v11/ws";
      syncObModeVisibility(t.mode, { animate: true });
      renderObPresets();
      renderObGuide(t, { animate: true });
    });
    e.appendChild(s);
  }
  const i = n.find((t) => t.id === obCurrentPresetId) || n[0];
  if (i)
    renderObGuide(i);
}
