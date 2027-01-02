function renderBotAgyHomePanel(o) {
  if (!o)
    return;
  const i = document.getElementById("obBotAgyHomeEnabled");
  const n = document.getElementById("obBotAgyHomeBox");
  const s = document.getElementById("obBotAgyHomeInput");
  const t = document.getElementById("obBotAgyHomeCredStatus");
  const a = document.getElementById("obBotAgyHomeLoginCmd");
  const c = Boolean(o.botAgyHomeEnabled ?? o.botAgyHome);
  if (i)
    i.checked = c;
  if (n)
    n.hidden = !c || o.backendMode === "codex-cli";
  if (s) {
    if (o.botAgyHomePath !== void 0) {
      s.value = o.botAgyHomePath || "";
    }
    if (o.botAgyHomeDefault) {
      s.placeholder = `留空默认使用：${o.botAgyHomeDefault}`;
    }
  }
  const e = o.botAgyHomeStatus || {};
  const l = document.getElementById("obSyncBotHomeCredsBtn");
  if (l)
    l.hidden = !!e.interactiveOnly;
  if (a && e.loginCommand) {
    a.textContent = e.loginCommand;
  }
  if (t) {
    const r = e.lastSyncedAt ? ` · 上次同步 ${new Date(e.lastSyncedAt).toLocaleTimeString("zh-CN", { hour12: false })}` : "";
    if (e.interactiveOnly && e.hasCredentials) {
      t.textContent = "宿主已确认隔离目录的登录状态。";
      t.className = "meta ok";
    } else if (e.interactiveOnly) {
      t.textContent = "独立版不读取登录凭据。如果尚未登录，请使用终端引导隔离登录。";
      t.className = "meta";
    } else if (e.hasCredentials) {
      t.textContent = `检测到隔离目录认证文件，登录状态以客户端连接结果为准。${r}`;
      t.className = "meta ok";
    } else if (e.desktopHasCredentials) {
      t.textContent = "💡 隔离目录尚未确认登录。保存设置不会自动同步，请使用终端引导完成登录。";
      t.className = "meta";
    } else {
      t.textContent = "⚠️ 隔离目录与桌面主目录均未检测到 CLI 登录凭据；请点击下方「🔑 终端引导隔离登录」或复制命令完成一次 agy login";
      t.className = "meta err";
    }
    if (e.interactiveOnly && e.hasThirdPartyPluginsOrHooks) {
      t.textContent += " 隔离目录中发现插件或钩子文件，请确认是否需要保留。";
      t.className = "meta";
    }
  }
}
const EXT_OPENAI_PRESETS = {
  qwen: { baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  glm: { baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4.7-flash" },
  qianfan: { baseUrl: "https://qianfan.baidubce.com/v2", model: "ernie-4.5-turbo-128k" },
  deepseek: { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-flash" },
  openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  siliconflow: { baseUrl: "https://api.siliconflow.cn/v1", model: "deepseek-ai/DeepSeek-V3" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", model: "deepseek/deepseek-chat" },
  ollama: { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" }
};
const firstChatSteps = [
  ["选择引擎", "推荐「自动」，先打开反重力。外部 API 需单独配置，可能产生费用。", "选择引擎", "overview", "section-engine", "obAgyBackendMode"],
  ["连接 QQ", "推荐 NapCat 反向 WS。核对登录账号、端口和令牌，测试后保存并重连。", "配置连接", "onboarding", "section-onboarding-step2", "obTestConnBtn"],
  ["核对主人", "请在 QQ 端核对本人账号，再到权限页设置主人和私聊白名单。不要填机器人账号。此处不授予权限。", "核对并设置", "sessions", "section-whitelist-hub", "obOwnerQQ"],
  ["选择角色", "可保留当前角色，或在猫猫形象中选择、新建并保存。", "查看角色", "persona", "section-persona", "roleList"],
  ["测试对话", "用已授权的 QQ 私聊机器人，发送「你好」，在 QQ 收到回复才算实收。未回复请查看实时观测，检查静默、白名单和引擎。", "查看实时观测", "live", "section-live", "liveTimeline"]
];
function openFirstChatPage(o, i, n, s) {
  setConsolePage(o, { focus: true, target: i });
  const t = document.getElementById(i);
  document.getElementById("firstChatReturn")?.remove();
  if (!t)
    return;
  const a = document.createElement("button");
  a.id = "firstChatReturn";
  a.className = "small";
  a.type = "button";
  a.textContent = "返回首聊引导";
  a.onclick = () => {
    a.remove();
    setConsolePage("onboarding", { target: "section-onboarding-status" });
    const l = document.querySelector("#firstChatGuide");
    if (l)
      l.open = true;
    const r = s ?? document.getElementById("firstChatOpen");
    r?.focus({ preventScroll: true });
    r?.scrollIntoView({ block: "center", behavior: "instant" });
  };
  const c = document.getElementById(n);
  const e = c?.closest("details");
  if (e)
    e.open = true;
  t.prepend(a);
  requestAnimationFrame(() => {
    if (!a.isConnected)
      return;
    (c || a).scrollIntoView({ block: "center" });
    c?.focus({ preventScroll: true });
  });
}
function prepareJourneyMode(o, i) {
  const n = o.dataset.journeyMode;
  if (n === "standard") {
    i.textContent = "标准建议保留默认配置。已自定义的功能继续沿用，不会重置；若正在极简运行，选择完整即可恢复。";
    return;
  }
  if (n === "custom") {
    openFirstChatPage("operations", "section-sidebar-customizer", "section-sidebar-customizer", o);
    return;
  }
  const s = document.querySelector("#liteRuntime");
  if (!s || s.disabled || s.closest("#ccLiteSlot") || !s.onchange) {
    i.textContent = "请关闭外观面板，等待运行状态读取完成后重试。";
    return;
  }
  openFirstChatPage("operations", "section-maintenance", "liteRuntime", o);
  s.checked = n === "lite";
  s.dispatchEvent(new Event("change"));
}
async function recheckFirstChat(o) {
  o.textContent = "正在读取已保存的状态…";
  try {
    const [i, n] = await Promise.all([api("/api/onebot/config"), api("/api/whitelist")]);
    if (!i?.ok || !n || "ok" in n && n.ok === false)
      throw Error("offline");
    renderObAgyChecklistItem(i.agy);
    const s = document.getElementById("obCheckAgy")?.classList.contains("is-done");
    o.textContent = [
      s ? "引擎配置就绪" : "请打开所选引擎并检查配置",
      i.health?.connected ? "QQ 已连接" : "QQ 未连接，请检查 NapCat 登录及 WS 地址",
      n.ownerQQ ? "主人账号已填，需本人核对" : "未设置主人"
    ].join(" · ");
  } catch {
    o.textContent = "读取失败。请检查本地桥接和网络后重试，当前输入仍保留。";
  }
}
function bindFirstChatGuide() {
  const o = document.getElementById("firstChatGuide");
  if (!o)
    return;
  const i = document.getElementById("firstChatNote");
  const n = (e) => document.getElementById("firstChat" + e);
  const s = "hakimi.firstChat.step";
  let t = 0;
  try {
    const e = Number(localStorage.getItem(s));
    if (Number.isInteger(e) && firstChatSteps[e])
      t = e;
  } catch {
    globalThis.noteFallback?.("onboarding:firstChat.readStep");
  }
  const a = () => {
    const [e, l, r, d, m, u] = firstChatSteps[t];
    document.getElementById("firstChatTitle").textContent = t + 1 + " / 5 · " + e;
    document.getElementById("firstChatAdvice").textContent = l;
    n("Open").textContent = r;
    n("Open").onclick = () => openFirstChatPage(d, m, u);
    n("Prev").disabled = t === 0;
    n("Next").hidden = t === 4;
    n("Demo").hidden = t !== 4;
    i.textContent = "可跳过已完成的设置。仅记住步骤，不保存个人信息。";
  };
  const c = (e) => {
    if (!firstChatSteps[e])
      return;
    t = e;
    a();
    try {
      localStorage.setItem(s, String(t));
    } catch {
      i.textContent = "此窗口不允许保存进度，刷新后从第一步开始。";
    }
  };
  n("Prev").onclick = () => c(t - 1);
  n("Next").onclick = () => c(t + 1);
  n("Demo").onclick = () => {
    i.textContent = "模拟示例 · 你说「你好」，机器人回复「你好呀！」。未调用模型，未投递 QQ。";
  };
  n("Retry").onclick = async () => {
    n("Retry").disabled = true;
    try {
      await recheckFirstChat(i);
    } finally {
      n("Retry").disabled = false;
    }
  };
  o.querySelectorAll("[data-journey-mode]").forEach((e) => {
    e.onclick = () => prepareJourneyMode(e, document.getElementById("firstChatModeNote"));
  });
  a();
}
bindFirstChatGuide();
