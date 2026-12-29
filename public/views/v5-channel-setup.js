function renderBotAgyHomePanel(o) {
  if (!o)
    return;
  const a = document.getElementById("obBotAgyHomeEnabled");
  const s = document.getElementById("obBotAgyHomeBox");
  const n = document.getElementById("obBotAgyHomeInput");
  const e = document.getElementById("obBotAgyHomeCredStatus");
  const l = document.getElementById("obBotAgyHomeLoginCmd");
  const m = Boolean(o.botAgyHomeEnabled ?? o.botAgyHome);
  if (a)
    a.checked = m;
  if (s)
    s.hidden = !m;
  if (n) {
    if (o.botAgyHomePath !== void 0) {
      n.value = o.botAgyHomePath || "";
    }
    if (o.botAgyHomeDefault) {
      n.placeholder = `留空默认使用：${o.botAgyHomeDefault}`;
    }
  }
  const t = o.botAgyHomeStatus || {};
  const i = document.getElementById("obSyncBotHomeCredsBtn");
  if (i)
    i.hidden = !!t.interactiveOnly;
  if (l && t.loginCommand) {
    l.textContent = t.loginCommand;
  }
  if (e) {
    const d = t.lastSyncedAt ? ` · 上次同步 ${new Date(t.lastSyncedAt).toLocaleTimeString("zh-CN", { hour12: false })}` : "";
    if (t.interactiveOnly && t.hasCredentials) {
      e.textContent = "宿主已确认隔离目录的登录状态。";
      e.className = "meta ok";
    } else if (t.interactiveOnly) {
      e.textContent = "独立版不读取登录凭据。如果尚未登录，请使用终端引导隔离登录。";
      e.className = "meta";
    } else if (t.hasCredentials) {
      e.textContent = `检测到隔离目录认证文件，登录状态以客户端连接结果为准。${d}`;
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
