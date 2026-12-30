function renderBotAgyHomePanel(o) {
  if (!o)
    return;
  const i = document.getElementById("obBotAgyHomeEnabled");
  const n = document.getElementById("obBotAgyHomeBox");
  const s = document.getElementById("obBotAgyHomeInput");
  const e = document.getElementById("obBotAgyHomeCredStatus");
  const a = document.getElementById("obBotAgyHomeLoginCmd");
  const c = Boolean(o.botAgyHomeEnabled ?? o.botAgyHome);
  if (i)
    i.checked = c;
  if (n)
    n.hidden = !c;
  if (s) {
    if (o.botAgyHomePath !== void 0) {
      s.value = o.botAgyHomePath || "";
    }
    if (o.botAgyHomeDefault) {
      s.placeholder = `留空默认使用：${o.botAgyHomeDefault}`;
    }
  }
  const t = o.botAgyHomeStatus || {};
  const l = document.getElementById("obSyncBotHomeCredsBtn");
  if (l)
    l.hidden = !!t.interactiveOnly;
  if (a && t.loginCommand) {
    a.textContent = t.loginCommand;
  }
  if (e) {
    const r = t.lastSyncedAt ? ` · 上次同步 ${new Date(t.lastSyncedAt).toLocaleTimeString("zh-CN", { hour12: false })}` : "";
    if (t.interactiveOnly && t.hasCredentials) {
      e.textContent = "宿主已确认隔离目录的登录状态。";
      e.className = "meta ok";
    } else if (t.interactiveOnly) {
      e.textContent = "独立版不读取登录凭据。如果尚未登录，请使用终端引导隔离登录。";
      e.className = "meta";
    } else if (t.hasCredentials) {
      e.textContent = `检测到隔离目录认证文件，登录状态以客户端连接结果为准。${r}`;
      e.className = "meta ok";
    } else if (t.desktopHasCredentials) {
      e.textContent = "💡 隔离目录尚未确认登录。保存设置不会自动同步，请使用终端引导完成登录。";
      e.className = "meta";
    } else {
      e.textContent = "⚠️ 隔离目录与桌面主目录均未检测到 CLI 登录凭据；请点击下方「🔑 终端引导隔离登录」或复制命令完成一次 agy login";
      e.className = "meta err";
    }
    if (t.interactiveOnly && t.hasThirdPartyPluginsOrHooks) {
      e.textContent += " 隔离目录中发现插件或钩子文件，请确认是否需要保留。";
      e.className = "meta";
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
function openFirstChatPage(o, i, n) {
  setConsolePage(o, { focus: true, target: i });
  const s = document.getElementById(i);
  document.getElementById("firstChatReturn")?.remove();
  if (!s)
    return;
  const e = document.createElement("button");
  e.id = "firstChatReturn";
  e.className = "small";
  e.type = "button";
  e.textContent = "返回首聊引导";
  e.onclick = () => {
    e.remove();
    setConsolePage("onboarding", { focus: true, target: "section-onboarding-status" });
    const t = document.querySelector("#firstChatGuide");
    if (t)
      t.open = true;
    document.getElementById("firstChatOpen")?.focus();
  };
  const a = document.getElementById(n);
  const c = a?.closest("details");
  if (c)
    c.open = true;
  s.prepend(e);
  requestAnimationFrame(() => {
    if (!e.isConnected)
      return;
    (a || e).scrollIntoView({ block: "center" });
    a?.focus({ preventScroll: true });
  });
}
function prepareJourneyMode(o, i) {
  if (o === "standard") {
    i.textContent = "标准建议保留默认配置。已自定义的功能继续沿用，不会重置；若正在极简运行，选择完整即可恢复。";
    return;
  }
  if (o === "custom") {
    openFirstChatPage("operations", "section-sidebar-customizer", "section-sidebar-customizer");
    return;
  }
  const n = document.querySelector("#liteRuntime");
  if (!n || n.disabled || n.closest("#ccLiteSlot") || !n.onchange) {
    i.textContent = "请关闭外观面板，等待运行状态读取完成后重试。";
    return;
  }
  openFirstChatPage("operations", "section-maintenance", "liteRuntime");
  n.checked = o === "lite";
  n.dispatchEvent(new Event("change"));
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
  const n = (t) => document.getElementById("firstChat" + t);
  const s = "hakimi.firstChat.step";
  let e = 0;
  try {
    const t = Number(localStorage.getItem(s));
    if (Number.isInteger(t) && firstChatSteps[t])
      e = t;
  } catch {
    globalThis.noteFallback?.("onboarding:firstChat.readStep");
  }
  const a = () => {
    const [t, l, r, d, m, u] = firstChatSteps[e];
    document.getElementById("firstChatTitle").textContent = e + 1 + " / 5 · " + t;
    document.getElementById("firstChatAdvice").textContent = l;
    n("Open").textContent = r;
    n("Open").onclick = () => openFirstChatPage(d, m, u);
    n("Prev").disabled = e === 0;
    n("Next").hidden = e === 4;
    n("Demo").hidden = e !== 4;
    i.textContent = "可跳过已完成的设置。仅记住步骤，不保存个人信息。";
  };
  const c = (t) => {
    if (!firstChatSteps[t])
      return;
    e = t;
    a();
    try {
      localStorage.setItem(s, String(e));
    } catch {
      i.textContent = "此窗口不允许保存进度，刷新后从第一步开始。";
    }
  };
  n("Prev").onclick = () => c(e - 1);
  n("Next").onclick = () => c(e + 1);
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
  o.querySelectorAll("[data-journey-mode]").forEach((t) => {
    t.onclick = () => prepareJourneyMode(t.dataset.journeyMode, document.getElementById("firstChatModeNote"));
  });
  a();
}
bindFirstChatGuide();
