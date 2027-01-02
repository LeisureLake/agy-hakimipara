function syncOnboardingSectionVisibility() {
  const e = typeof currentConsolePage === "string" && currentConsolePage === "onboarding";
  const n = document.getElementById("section-onboarding-status");
  const o = document.getElementById("section-onboarding-step2");
  const t = document.getElementById("section-onboarding-launcher");
  const i = document.getElementById("section-onboarding-checklist");
  const s = document.getElementById("obJumpNav");
  const d = document.getElementById("obStatusEditBtn");
  if (!e) {
    for (const a of [s, n, o, t, i]) {
      if (a)
        a.hidden = true;
    }
    return;
  }
  const c = Boolean(obLastConnected || typeof lastKnownStatus !== "undefined" && lastKnownStatus?.onebot?.connected);
  const l = obActiveJumpTarget || "section-onboarding-status";
  if (s) {
    s.hidden = false;
    s.querySelectorAll("[data-jump-target]").forEach((a) => {
      const u = a.dataset.jumpTarget === l;
      a.classList.toggle("is-active", u);
      a.setAttribute("aria-selected", String(u));
    });
    s.__lgSeg?.sync?.();
  }
  if (n)
    n.hidden = false;
  const r = l === "section-onboarding-step2" || l === "section-onboarding-status" && (!c || obEditExpanded);
  if (o)
    o.hidden = !r;
  if (t)
    t.hidden = l !== "section-onboarding-launcher";
  if (i)
    i.hidden = !(l === "section-onboarding-checklist" || l === "section-onboarding-status" && c && !obEditExpanded);
  if (d) {
    d.hidden = !c;
    d.textContent = r ? "收起连接设置" : "修改连接";
  }
}
window.syncOnboardingSectionVisibility = syncOnboardingSectionVisibility;
window.setOnboardingSubTab = function(e, { animate: n = true } = {}) {
  const o = [
    "section-onboarding-status",
    "section-onboarding-step2",
    "section-onboarding-launcher",
    "section-onboarding-checklist"
  ];
  const t = obActiveJumpTarget || "section-onboarding-status";
  const i = e || "section-onboarding-status";
  const s = typeof currentConsolePage === "string" && currentConsolePage === "onboarding";
  const d = typeof window.resolveTabDirection === "function" ? window.resolveTabDirection(o, t, i) : { dir: 1, span: 1, changed: t !== i };
  const c = ["section-onboarding-step2", "section-onboarding-launcher", "section-onboarding-checklist"].map((a) => document.getElementById(a)).filter(Boolean);
  const l = c.filter((a) => !a.hidden);
  const r = () => {
    obActiveJumpTarget = i;
    if (obActiveJumpTarget === "section-onboarding-step2") {
      obEditExpanded = true;
    } else if (obActiveJumpTarget === "section-onboarding-status" && (obLastConnected || typeof lastKnownStatus !== "undefined" && lastKnownStatus?.onebot?.connected)) {
      obEditExpanded = false;
    }
    syncOnboardingSectionVisibility();
  };
  if (n && s && d.changed && typeof window.transitionSubTabPanels === "function") {
    window.transitionSubTabPanels({
      prevEls: l,
      nextEls: () => c.filter((a) => !a.hidden),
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
  const o = !obLastConnected && n;
  if (n)
    obLastConnected = true;
  if (o) {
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
  const o = document.getElementById("obMarkMcpDoneBtn");
  if (!e)
    return;
  const t = isObMcpAllowDone();
  if (n) {
    n.textContent = t ? "✅ MCP 权限放行规则（3 条）：已确认添加" : "⬜ MCP 权限放行规则（3 条）";
  }
  if (o) {
    o.textContent = t ? "↩ 标记为未完成" : "✅ 我已在客户端设置里添加";
  }
  e.classList.toggle("is-done", t);
  e.open = !t;
}
function obLocalEngine(e) {
  const n = e.backendMode || "auto";
  const o = n !== "agy-cli" && e.clientLsConnected;
  const t = !o && n !== "client-ls" && e.binaryExists;
  const i = n === "agy-cli" || o ? "" : e.hostStatus?.hint || "请检查桌面宿主授权和本地服务。";
  return { client: o, cli: t, hint: i };
}
function renderObAgyChecklistItem(e = {}) {
  const n = document.getElementById("obCheckAgy");
  const o = document.getElementById("obCheckAgyTitle");
  const t = document.getElementById("obCheckAgyDesc");
  if (!n)
    return;
  const i = e?.backendMode || "auto";
  const s = e?.externalApi || {};
  let d, c, l;
  if (i === "codex-cli") {
    d = !!e.codex?.ready;
    c = d ? "Codex CLI 已就绪" : "Codex CLI 待检测";
    l = d ? formatModelBadge(e.codex.model, e.codex.effort) : e.codex?.error || "请先登录 Codex CLI";
  } else if (i === "openai-compat" || i === "gemini-api") {
    const gemini = i === "gemini-api";
    const model = gemini ? s.geminiModel || "gemini-2.5-flash" : s.openaiModel || "自定义模型";
    d = !!(gemini ? s.geminiReady : s.openaiReady);
    c = (gemini ? "Google Gemini API" : "OpenAI 兼容 API") + (d ? ` 已就绪 (${model})` : " 待填写密钥");
    l = d ? gemini ? `通过 Google Gemini 官方 API 直连（模型 ${model}），完整支持多模态看图与猫的记忆。`
        : `直连 ${s.openaiBaseUrl || "OpenAI 兼容接口"}，完整保留角色卡、唤醒词与猫的记忆。`
      : "请前往「模型与思考 -> AI 推理引擎」填写 " + (gemini ? "Gemini API Key" : "Base URL、API Key") + " 与默认模型。";
  } else {
    const { client: r, cli: a, hint: u } = obLocalEngine(e);
    d = !!(r || a || e.quotaFallbackActive);
    const p = s.fallbackReady ? `（已开启 429 自动降级至 ${s.effectiveFallbackProvider === "gemini-api" ? "Gemini API" : "OpenAI 兼容 API"}）` : "";
    if (r) {
      c = "客户端内置引擎已就绪";
      l = `正在使用客户端内置引擎（${e.clientLsAddress || "本地连接"}），免装 CLI${p}。`;
    } else if (a) {
      c = "agy CLI 已就绪";
      l = `已就绪（${e.resolvedBinaryPath || e.binaryPath || "agy"}）${p}。`;
    } else if (e.quotaFallbackActive) {
      c = "备用外部 API 守护已就绪";
      l = `反重力未开启，但已配置 ${s.effectiveFallbackProvider === "gemini-api" ? "Google Gemini API" : "OpenAI 兼容 API"} 备用通道。`;
    } else {
      c = "尚未就绪";
      l = u || "请安装 agy CLI 并确认可执行路径。";
    }
  }
  if (o) o.textContent = (d ? "✅" : "⬜") + " AI 引擎：" + c;
  if (t)
    t.textContent = l;
  n.classList.toggle("is-done", d);
  n.open = !d;
}
function renderObChecklist(e, n) {
  renderObAgyChecklistItem(e?.agy);
  renderObMcpChecklistItem();
  const o = document.getElementById("obCheckWhitelist");
  const t = document.getElementById("obCheckWhitelistTitle");
  const i = document.getElementById("obCheckWhitelistDesc");
  if (o) {
    const s = Array.isArray(n?.allow?.groups) ? n.allow.groups.length : 0;
    const d = Array.isArray(n?.allow?.private) ? n.allow.private.length : 0;
    const c = s > 0 || d > 0;
    if (t) {
      t.textContent = c ? `✅ 白名单已配置（${s} 个群 · ${d} 个私聊）` : "⬜ 白名单尚未配置（至少勾选 1 个群或好友）";
    }
    if (i) {
      i.textContent = c ? "只有已勾选的群聊或私聊好友，猫猫才会接收和回复；可随时去白名单页增删。" : "默认安全白名单处于空置状态，请前往勾选允许猫猫发言的 QQ 群或好友。";
    }
    o.classList.toggle("is-done", c);
    o.open = !c;
  }
}
function buildObStatusChip(e, n, { warn: o = false } = {}) {
  const t = document.createElement("span");
  t.className = "ob-status-chip" + (o ? " warn" : "");
  const i = document.createElement("span");
  i.textContent = e + " ";
  const s = document.createElement("b");
  s.textContent = String(n);
  t.append(i, s);
  return t;
}
function obStatusNodes() {
  const e = document.getElementById("obStatusDot");
  const n = document.getElementById("obStatusTitle");
  const o = document.getElementById("obStatusSub");
  const t = document.getElementById("obStatusChips");
  const i = document.getElementById("section-onboarding-step2");
  if (!e || !n || !o || !t || !i)
    return;
  return { dotEl: e, titleEl: n, subEl: o, chipsEl: t };
}
function renderObStatusCard(e, n) {
  const o = obStatusNodes();
  if (!o)
    return;
  const { dotEl: t, titleEl: i, subEl: s, chipsEl: d } = o;
  const c = e?.onebot || {};
  const l = Boolean(e?.health?.connected || typeof lastKnownStatus !== "undefined" && lastKnownStatus?.onebot?.connected);
  const r = c.mode === "ws-reverse";
  if (!obLastConnected && l) {
    obEditExpanded = false;
    if (obActiveJumpTarget === "section-onboarding-step2") {
      obActiveJumpTarget = "section-onboarding-status";
    }
  }
  obLastConnected = l;
  t.className = "ob-status-dot " + (l ? "is-ok" : r ? "is-wait" : "is-err");
  i.textContent = l ? "机器人已连接" : r ? "等待机器人反向连入" : "机器人尚未连接";
  if (e?.self?.user_id != null) {
    s.textContent = e.self.nickname ? `${e.self.nickname} (${e.self.user_id})` : String(e.self.user_id);
  } else {
    s.textContent = l ? "账号信息读取中" : "请在下方完成连接配置";
  }
  s.className = "meta";
  const a = [];
  const u = obPresetsCache.find((f) => f.id === c.preset);
  let p = u?.title || c.preset || "未选择";
  if (e?.implementation?.app_name) {
    const f = e.implementation.app_version ? ` ${e.implementation.app_version}` : "";
    p += ` · ${e.implementation.app_name}${f}`;
  }
  a.push(buildObStatusChip("框架", p));
  const C = r ? "反向 WS" : c.mode === "hybrid" ? "正向 WS + HTTP" : "正向 WS";
  let y = r ? e?.reverseWsUrl || "" : c.wsUrl || "未填";
  if (c.mode === "hybrid" && c.httpUrl)
    y += ` + ${c.httpUrl}`;
  a.push(buildObStatusChip("连接", `${C} ${y}`.trim()));
  a.push(buildObStatusChip("Token", c.hasToken ? "已设置" : "未设置", { warn: !c.hasToken }));
  const h = Array.isArray(n?.allow?.groups) ? n.allow.groups.length : 0;
  const I = Array.isArray(n?.allow?.private) ? n.allow.private.length : 0;
  a.push(buildObStatusChip("白名单", `${h} 个群 · ${I} 个私聊`, {
    warn: h === 0 && I === 0
  }));
  let b = "未就绪";
  let m = true;
  const w = e?.agy?.backendMode || "auto";
  const g = e?.agy?.externalApi || {};
  if (w === 'codex-cli') {
    m = !e.agy.codex?.ready;
    b = m ? 'Codex CLI 待检测' : 'Codex CLI · ' + e.agy.codex.model;
  } else if (w === 'openai-compat') {
    b = g.openaiReady ? `OpenAI API (${g.openaiModel || "就绪"})` : "OpenAI API 待配置";
    m = !g.openaiReady;
  } else if (w === "gemini-api") {
    b = g.geminiReady ? `Gemini API (${g.geminiModel || "就绪"})` : "Gemini API 待配置";
    m = !g.geminiReady;
  } else if (e?.agy?.quotaFallbackActive) {
    b = `429 备用接管 (${e.agy.quotaFallbackBackend === "gemini-api" ? "Gemini" : "OpenAI"})`;
    m = false;
  } else if (e?.agy?.clientLsConnected) {
    b = "客户端内置引擎就绪";
    m = false;
  } else if (e?.agy?.binaryExists) {
    b = "agy CLI 就绪";
    m = false;
  } else if (g.fallbackReady) {
    b = "备用 API 已就绪";
    m = false;
  }
  a.push(buildObStatusChip("AI 引擎", b, { warn: m }));
  d.replaceChildren(...a);
  const v = document.getElementById("obManualPresetDetails");
  if (v) {
    v.open = !l;
  }
  syncOnboardingSectionVisibility();
}
function syncObModeVisibility(e, { animate: n = false } = {}) {
  const o = obCurrentMode || "ws-reverse";
  obCurrentMode = e || "ws-reverse";
  const t = typeof window.resolveTabDirection === "function" ? window.resolveTabDirection(["ws-reverse", "ws-forward", "hybrid"], o, obCurrentMode) : { dir: 1, span: 1, changed: o !== obCurrentMode };
  document.querySelectorAll("#obModeTabs [data-ob-mode]").forEach((a) => {
    const u = a.dataset.obMode === obCurrentMode;
    a.classList.toggle("active", u);
    a.classList.toggle("is-active", u);
    a.setAttribute("aria-selected", String(u));
  });
  document.getElementById("obModeTabs")?.__lgSeg?.sync();
  const i = document.getElementById("obReverseBox");
  const s = document.getElementById("obForwardBox");
  const d = document.getElementById("obHttpBox");
  const c = [i, s, d].filter(Boolean);
  const l = c.filter((a) => !a.hidden);
  const r = () => {
    if (i)
      i.hidden = obCurrentMode !== "ws-reverse";
    if (s)
      s.hidden = obCurrentMode === "ws-reverse";
    if (d)
      d.hidden = obCurrentMode !== "hybrid";
    const a = document.getElementById("obCopyOpenqqJsonBtn");
    if (a)
      a.hidden = !(obCurrentMode === "ws-reverse" && String(obCurrentPresetId).startsWith("openqq"));
    updateObReverseUrlPreview();
  };
  if (n && t.changed && typeof window.transitionSubTabPanels === "function") {
    window.transitionSubTabPanels({
      prevEls: l,
      nextEls: () => c.filter((a) => !a.hidden),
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
  const o = document.getElementById("obGuideSteps");
  o.replaceChildren();
  const t = document.getElementById("obReverseUrlText").textContent;
  for (const i of e.steps || []) {
    const s = document.createElement("li");
    s.textContent = String(i).replaceAll("ws://127.0.0.1:3100/onebot/v11/ws", t).replaceAll("ws://127.0.0.1:3120/onebot/v11/ws", t).replaceAll("Port 设为 3100", `Port 设为 ${obBridgePort}`);
    o.appendChild(s);
  }
  if (n && typeof window.staggerRevealCards === "function") {
    if (typeof window.animateSubPanel === "function")
      window.animateSubPanel(document.getElementById("obGuideBox"));
    window.staggerRevealCards(o.querySelectorAll("li"), {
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
    const i = document.createElement("button");
    i.type = "button";
    i.className = "ob-preset-card" + (t.id === obCurrentPresetId ? " active" : "");
    i.innerHTML = `<div class="ob-preset-head"><span class="ob-preset-fw">${esc(t.title)}</span><span class="ob-preset-badge">${esc(t.badge || t.mode)}</span></div><div class="ob-preset-desc">${esc(t.summary || "")}</div>`;
    i.addEventListener("click", () => {
      obCurrentPresetId = t.id;
      document.getElementById("obWsUrl").value = t.wsUrl || "ws://127.0.0.1:3001";
      document.getElementById("obHttpUrl").value = t.httpUrl || "";
      document.getElementById("obReversePath").value = t.reversePath || "/onebot/v11/ws";
      syncObModeVisibility(t.mode, { animate: true });
      renderObPresets();
      renderObGuide(t, { animate: true });
    });
    e.appendChild(i);
  }
  const o = n.find((t) => t.id === obCurrentPresetId) || n[0];
  if (o)
    renderObGuide(o);
}
