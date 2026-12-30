document.querySelectorAll("[data-view]").forEach((e) => {
  e.__catViewBound = true;
  e.addEventListener("click", (o) => {
    const t = document.getElementById("mainNav");
    if (t?.__suppressNextClick && e.closest?.("#mainNav")) {
      o.preventDefault?.();
      return;
    }
    setConsolePage(e.dataset.view, { focus: true, target: e.dataset.target });
  });
});
function decodeConsoleHashRoute(e) {
  const o = String(e || "").replace(/^#/, "").trim();
  if (!o)
    return "";
  try {
    return decodeURIComponent(o).trim();
  } catch {
    return o;
  }
}
window.addEventListener("hashchange", () => {
  const e = decodeConsoleHashRoute(location.hash);
  if (!e) {
    setConsolePage("overview", { updateHash: false });
    return;
  }
  if (e.startsWith("ext:")) {
    const t = e.slice(4).trim();
    const n = Boolean(t && window.__installedExtensionsMap instanceof Map && window.__installedExtensionsMap.has(t));
    setConsolePage(n ? `ext:${t}` : "market", { updateHash: false });
    return;
  }
  const o = window.__extCapsuleAliases;
  if (o && Object.hasOwn(o, e)) {
    setConsolePage(e, { updateHash: false });
    return;
  }
  if (Object.hasOwn(consolePages, e) || Object.hasOwn(consolePageAliases, e)) {
    setConsolePage(e, { updateHash: false });
  }
});
document.querySelector(".skip-link").addEventListener("click", (e) => {
  e.preventDefault();
  document.getElementById("mainContent").focus();
  document.getElementById("mainContent").scrollIntoView({ block: "start", behavior: "instant" });
});
document.getElementById("refreshConsole").addEventListener("click", async function() {
  if (!await uiConfirm("确定重启插件后台服务吗？\n白名单、角色卡与猫猫记忆均会完整保留。"))
    return;
  this.disabled = true;
  if (typeof showConsoleToast === "function") {
    showConsoleToast("🔄 正在重启插件后台…");
  }
  try {
    let e = "";
    try {
      const t = await api("/api/restart?recycle=1", "POST", {});
      e = String(t?.previousBootId || "");
    } catch {
      globalThis.noteFallback?.("router:fallback:api");
    }
    let o = false;
    for (let t = 0; t < 20; t += 1) {
      await new Promise((n) => setTimeout(n, t === 0 ? 750 : 700));
      try {
        const [n, s] = await Promise.all([
          api("/api/status"),
          e ? api("/api/system/version").catch(() => null) : Promise.resolve(null)
        ]);
        const a = !e || !s?.bootId || s.bootId !== e && !s.restarting;
        if (n?.ok !== false && a) {
          o = true;
          break;
        }
      } catch {
        globalThis.noteFallback?.("router:fallback:all");
      }
    }
    if (o) {
      if (typeof window.triggerPageCardCascade === "function") {
        window.triggerPageCardCascade(currentConsolePage);
      }
      const t = [
        refresh(),
        refreshSessions(),
        refreshV2Activity(),
        refreshDshModel(false),
        refreshOverviewCostMetric({ force: true })
      ];
      if (currentConsolePage === "persona") {
        t.push(refreshRoles({ force: true }));
        if (typeof refreshSharedMemory === "function")
          t.push(refreshSharedMemory({ fillForm: false }));
      }
      if (currentConsolePage === "memory" && typeof refreshSqliteMemoryOverview === "function") {
        t.push(refreshSqliteMemoryOverview());
      }
      if (currentConsolePage === "sessions") {
        if (typeof loadOnboardingConfig === "function")
          t.push(loadOnboardingConfig());
        if (typeof fetchContactsQuietly === "function")
          t.push(fetchContactsQuietly({ manual: false }));
      }
      if (currentConsolePage === "bilibili" && typeof refreshBiliAdmin === "function")
        t.push(refreshBiliAdmin({ verify: true, fillForm: false }));
      if (currentConsolePage === "douyin" && typeof refreshDouyinAdmin === "function")
        t.push(refreshDouyinAdmin({ fillForm: false }));
      if (currentConsolePage === "live" && typeof refreshLiveStatus === "function")
        t.push(refreshLiveStatus());
      if (typeof loadQzoneStatus === "function")
        t.push(loadQzoneStatus({ fillForm: true }));
      await Promise.allSettled(t);
      if (typeof showConsoleToast === "function") {
        showConsoleToast("✅ 插件已重启完成");
      }
    } else if (typeof showConsoleToast === "function") {
      showConsoleToast("⚠️ 重启指令已发送，后台仍在启动中，请稍候片刻");
    }
  } finally {
    this.disabled = false;
  }
});
function indexConsoleLabels() {
  const e = /* @__PURE__ */ new WeakMap();
  document.querySelectorAll("label").forEach((o) => {
    const t = o.control;
    if (t && !e.has(t))
      e.set(t, o);
  });
  return e;
}
const initialControlLabels = indexConsoleLabels();
document.querySelectorAll("input,select,textarea").forEach((e) => {
  if (initialControlLabels.has(e) || e.hasAttribute("aria-label"))
    return;
  let o = e.previousElementSibling;
  while (o && o.tagName !== "LABEL")
    o = o.previousElementSibling;
  if (o) {
    const t = [];
    let n = o.nextElementSibling;
    while (n && n.tagName !== "LABEL") {
      if (n.matches("input,select,textarea"))
        t.push(n);
      n = n.nextElementSibling;
    }
    e.setAttribute("aria-label", o.textContent.trim() + (t.length > 1 ? t.indexOf(e) === 0 ? "（下限）" : "（上限）" : ""));
  } else {
    const t = {
      consoleTokenInput: "新的控制台访问令牌",
      tsKind: "测试消息目标类型",
      slangLimitCand: "候选词显示数量",
      slangLimitConfirmed: "已确认词显示数量",
      slangLimitRejected: "已拒绝词显示数量",
      dshModelSelect: "模型选择",
      dshEffortSelect: "思考强度",
      liveSessionFilter: "实时围观会话筛选",
      liveInjectSelect: "插话目标会话选择",
      liveInjectKey: "插话目标会话 key",
      liveInjectText: "管理员插话指令"
    };
    e.setAttribute("aria-label", t[e.id] || e.placeholder || e.closest("section")?.querySelector("h2")?.textContent || "设置");
  }
});
const primaryActions = [
  "roleSet",
  "roleCreate",
  "v2ConfigSave",
  "v2ConfigSaveTop",
  "secSave",
  "consoleTokenSave",
  "tsSend",
  "slangAdd",
  "slangConfigSave",
  "slangModalDirectConfirm",
  "liveInjectSend"
];
primaryActions.forEach((e) => document.getElementById(e)?.classList.add("primary"));
document.querySelectorAll('.meta[id$="Msg"], .meta[id$="Msg2"]').forEach((e) => e.setAttribute("role", "status"));
document.getElementById("section-activity").querySelector("h2").dataset.note = "每 3 秒自动同步";
const CON_SEARCH_SYNONYMS = [
  ["表情", "贴图 sticker emoji 斗图"],
  ["颜文字", "kaomoji 表情符号"],
  ["静默", "静音 闭嘴 暂停 勿扰 silent"],
  ["微信", "wechat wx 并发通道"],
  ["b站", "bilibili 哔哩哔哩 b站视频"],
  ["抖音", "douyin 短视频 刷抖音"],
  ["网易云", "ncm 音乐 听歌 歌单"],
  ["语音", "tts asr sensevoice 声音 说话"],
  ["生图", "画图 codex imagegen 绘图 形象"],
  ["冒泡", "主动 插话 暖场 proactive"],
  ["黑话", "slang 梗 词库"],
  ["白名单", "群聊 准入 好友 会话"],
  ["模型", "思考 effort gemini claude"],
  ["开发者", "调试 webhook 令牌 token 测试发送 dev"]
];
function buildSearchSynonyms(e) {
  const o = String(e || "").toLowerCase();
  if (!o)
    return "";
  const t = [];
  for (const [n, s] of CON_SEARCH_SYNONYMS) {
    if (o.includes(n))
      t.push(s);
  }
  return t.join(" ");
}
function isDevModeActive() {
  return document.documentElement?.dataset?.devMode === "1";
}
window.setConsoleDevMode = function e(o, t = {}) {
  const n = Boolean(o);
  try {
    localStorage.setItem("hakimi_dev_mode", n ? "1" : "0");
  } catch {
    globalThis.noteFallback?.("router:fallback:setConsoleDevMode.setItem");
  }
  if (document.documentElement)
    document.documentElement.dataset.devMode = n ? "1" : "0";
  const s = document.getElementById("devModeToggle");
  if (s && s.checked !== n) {
    s.checked = n;
    s.setAttribute("aria-checked", String(n));
    window.__lgToggleEngine?.syncInput?.(s);
  }
  if (!n && typeof currentConsolePage === "string") {
    if (currentConsolePage === "social-v2" && typeof currentV2MainTab === "string" && currentV2MainTab === "advanced" && typeof setV2MainTab === "function") {
      setV2MainTab("wake", { animate: false });
    }
    const a = {
      access: ["accessJumpNav", "section-remote-task"],
      operations: ["opsJumpNav", "section-doctor"],
      sessions: ["sessionsJumpNav", "section-sessions"]
    };
    const i = a[currentConsolePage];
    if (i) {
      const r = document.getElementById(i[0]);
      const l = r?.querySelector(".v2-main-tab.is-active");
      if (l && l.dataset?.devOnly === "1") {
        if (typeof window.revealSectionInSubTabs === "function")
          window.revealSectionInSubTabs(currentConsolePage, i[1]);
      }
      r?.__lgSeg?.sync?.({ immediate: true });
    }
  } else if (n && typeof currentConsolePage === "string") {
    const a = currentConsolePage === "access" ? "accessJumpNav" : currentConsolePage === "operations" ? "opsJumpNav" : currentConsolePage === "sessions" ? "sessionsJumpNav" : "";
    if (a)
      document.getElementById(a)?.__lgSeg?.sync?.({ immediate: true });
  }
  if (typeof currentConsolePage === "string" && currentConsolePage === "social-v2") {
    document.getElementById("v2MainTabs")?.__lgSeg?.sync?.({ immediate: true });
  }
  if (!t.silent && typeof showConsoleToast === "function") {
    showConsoleToast(n ? "🔧 已开启开发者模式（已显示底层调试与参数）" : "已关闭开发者模式");
  }
  return n;
};
(function e() {
  let o = false;
  try {
    o = localStorage.getItem("hakimi_dev_mode") === "1";
  } catch {
    globalThis.noteFallback?.("router:lookup:initConsoleDevMode.getItem");
  }
  if (document.documentElement)
    document.documentElement.dataset.devMode = o ? "1" : "0";
  const t = document.getElementById("devModeToggle");
  if (t) {
    t.checked = o;
    t.setAttribute("aria-checked", String(o));
    t.addEventListener("change", function() {
      window.setConsoleDevMode(this.checked);
    });
  }
})();
let modalPreviousFocus;
const slangOverlay = document.getElementById("slangModalOverlay");
new MutationObserver(() => {
  if (slangOverlay.classList.contains("open")) {
    modalPreviousFocus = document.activeElement;
    document.getElementById("slangModalMeaning").focus();
  } else
    modalPreviousFocus?.focus();
}).observe(slangOverlay, { attributes: true, attributeFilter: ["class"] });
slangOverlay.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    closeSlangModal();
  }
  if (e.key === "Tab") {
    const o = Array.from(slangOverlay.querySelectorAll("button,input,textarea,select")).filter((s) => !s.disabled && s.getClientRects().length);
    const t = o[0], n = o.at(-1);
    if (e.shiftKey && document.activeElement === t) {
      e.preventDefault();
      n.focus();
    } else if (!e.shiftKey && document.activeElement === n) {
      e.preventDefault();
      t.focus();
    }
  }
});
const tokenToggle = document.createElement("button");
tokenToggle.id = "consoleTokenToggle";
tokenToggle.className = "small";
tokenToggle.textContent = "显示令牌";
tokenToggle.type = "button";
tokenToggle.setAttribute("aria-pressed", "false");
tokenToggle.addEventListener("click", () => {
  const e = document.getElementById("consoleTokenInput");
  const o = e.type === "password";
  e.type = o ? "text" : "password";
  tokenToggle.textContent = o ? "隐藏令牌" : "显示令牌";
  tokenToggle.setAttribute("aria-pressed", String(o));
});
document.addEventListener("click", async (e) => {
  const o = e.target?.closest?.("[data-trigger-click]");
  if (o) {
    const r = document.getElementById(o.dataset.triggerClick || "");
    if (r)
      r.click();
    return;
  }
  const t = e.target?.closest?.("button.console-log-copy[data-copy-pre]");
  if (!t)
    return;
  const n = t.dataset.copyPre || "";
  const s = n ? document.getElementById(n) : null;
  const a = (s?.textContent || "").trim();
  if (!a)
    return;
  let i = false;
  if (typeof copyTextWithFallback === "function") {
    i = await copyTextWithFallback(a);
  } else if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(a);
      i = true;
    } catch {
      globalThis.noteFallback?.("router:write:writeText");
    }
  }
  if (i) {
    const r = t.textContent;
    t.textContent = "已复制";
    if (typeof showConsoleToast === "function")
      showConsoleToast("✅ 已复制日志内容");
    setTimeout(() => {
      if (t.textContent === "已复制")
        t.textContent = r || "复制";
    }, 1500);
  } else if (typeof showConsoleToast === "function") {
    showConsoleToast("⚠️ 复制失败，请手动选中复制");
  }
});
document.getElementById("consoleTokenInput").after(tokenToggle);
if (typeof window !== "undefined" && window.HakimiViews && typeof window.HakimiViews.register === "function") {
  window.HakimiViews.register("router", {
    loadedAt: Date.now()
  }, { allowOverride: true });
}
