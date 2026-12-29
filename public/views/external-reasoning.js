(() => {
  // dist/core/v5/reasoning-policy.js
  function createReasoningProviderLookup() {
    let providers = /* @__PURE__ */ new Map([
      ["api.deepseek.com", "DeepSeek"],
      ["api.openai.com", "OpenAI"],
      ["openrouter.ai", "OpenRouter"],
      ["dashscope.aliyuncs.com", "\u901A\u4E49\u5343\u95EE"],
      ["dashscope-intl.aliyuncs.com", "\u901A\u4E49\u5343\u95EE"],
      ["dashscope-us.aliyuncs.com", "\u901A\u4E49\u5343\u95EE"],
      ["open.bigmodel.cn", "\u667A\u8C31 GLM"],
      ["api.z.ai", "\u667A\u8C31 GLM"],
      ["api.siliconflow.cn", "\u7845\u57FA\u6D41\u52A8"],
      ["api.siliconflow.com", "\u7845\u57FA\u6D41\u52A8"],
      ["qianfan.baidubce.com", "\u767E\u5EA6\u5343\u5E06"],
      ["qianfan.bj.baidubce.com", "\u767E\u5EA6\u5343\u5E06"],
      ["ollama.com", "Ollama"]
    ]);
    function provider(url) {
      try {
        let u = new URL(url);
        if (["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) && u.port === "11434" && /^https?:$/.test(u.protocol))
          return "Ollama";
        if (u.protocol === "https:" && !u.port)
          return providers.get(u.hostname) || "";
      } catch {
        globalThis.noteFallback?.("external-reasoning:lookup:provider.URL");
      }
      return "";
    }
    return provider;
  }
  var reasoningPolicy = (() => {
    let labels = {
      default: "\u670D\u52A1\u5546\u9ED8\u8BA4",
      off: "\u5173\u95ED",
      on: "\u5F00\u542F",
      minimal: "\u6781\u4F4E",
      low: "\u4F4E",
      medium: "\u4E2D",
      high: "\u9AD8",
      xhigh: "\u8D85\u9AD8",
      max: "\u6781\u9AD8"
    }, formats = {
      auto: "\u81EA\u52A8\u8BC6\u522B",
      disabled: "\u4E0D\u53D1\u9001\u601D\u8003\u53C2\u6570",
      openai: "OpenAI \xB7 reasoning_effort",
      toggle: "\u667A\u8C31 \xB7 thinking.type",
      deepseek: "DeepSeek \xB7 thinking + reasoning_effort",
      budget: "\u5343\u95EE \xB7 enable_thinking + thinking_budget",
      router: "OpenRouter \xB7 reasoning"
    }, provider = createReasoningProviderLookup(), standard = ["low", "medium", "high"], levels = ["minimal", ...standard, "xhigh", "max"], dsLevels = ["off", "low", "high", "max"], switches = ["off", "on"], manual = {
      disabled: [],
      toggle: switches,
      budget: switches,
      deepseek: dsLevels,
      openai: ["off", ...levels],
      router: [...switches, ...levels]
    };
    function routerLevels(reasoning) {
      if (!reasoning || typeof reasoning != "object")
        return [];
      let reported = reasoning.supported_efforts, allowed = reported === null ? levels : levels.filter((v) => Array.isArray(reported) && reported.includes(v));
      return [...reasoning.mandatory === !0 ? [] : ["off"], ...allowed.length ? allowed : ["on"]];
    }
    let deepSeekLevelModels = /* @__PURE__ */ new Set(["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp", "deepseek-v4-pro"]);
    function auto(name, id, reported) {
      if (name === "DeepSeek") {
        if (deepSeekLevelModels.has(id))
          return ["deepseek", dsLevels];
      } else if (name === "OpenAI") {
        let model = id.replace(/-\d{4}-\d\d-\d\d$/, "");
        if (/^(o1|o3|o3-mini|o4-mini)$/.test(model))
          return ["openai", standard];
        if (/^gpt-5(-mini|-nano)?$/.test(model))
          return ["openai", ["minimal", ...standard]];
        if (model === "gpt-5.1")
          return ["openai", ["off", ...standard]];
        if (/^gpt-5\.(2|4|5)(-mini|-nano)?$/.test(model))
          return ["openai", ["off", ...standard, "xhigh"]];
      } else if (name === "\u901A\u4E49\u5343\u95EE") {
        if (/^qwen(4-(max|35b-a3b)|3\.[5678]-(plus|flash|max|\d+b(-a\d+b)?)|3-\d+(\.\d+)?b(-a\d+b)?|-(plus|flash|turbo))(-latest|-\d{4}-\d\d-\d\d)?$/.test(id) && id !== "qwen3.7-max-2026-05-17")
          return ["budget", switches];
        if (/^qwen3-.*-thinking(-2507)?$/.test(id))
          return ["budgetOnly", ["on"]];
      } else if (name === "\u667A\u8C31 GLM") {
        if (/^glm-5\.[34](-flashx?)?$/.test(id))
          return ["deepseek", ["low", "high", "max"]];
        if (id === "glm-5.2")
          return ["deepseek", ["off", "high", "max"]];
        if (/^glm-(4\.[567]v?|5(\.1|v)?)(-flashx?|-airx?|-turbo)?$/.test(id))
          return ["toggle", switches];
      } else if (name === "\u767E\u5EA6\u5343\u5E06") {
        if (id === "ernie-5.1")
          return ["budget", switches];
        if (id === "ernie-5.5-flash-preview")
          return ["deepseek", ["off", ...standard]];
        if (id === "ernie-light-dt-1.0")
          return ["deepseek", dsLevels];
        if (/^deepseek-v4(\.1-flash|-pro)(-\d{4})?$/.test(id))
          return ["deepseek", ["off", "high", "max"]];
        if (/^glm-5(\.[12])?$/.test(id))
          return ["toggle", switches];
      } else if (name === "\u7845\u57FA\u6D41\u52A8") {
        if (/^(pro\/deepseek-ai\/deepseek-v4|deepseek-ai\/deepseek-v4-flash|pro\/zai-org\/glm-5\.2)$/.test(id))
          return ["switchEffort", ["off", "high", "max"]];
        if (/^(pro\/)?(qwen\/qwen3(-|\.5-)\d+(\.\d+)?b(-a\d+b)?|deepseek-ai\/deepseek-v3\.2)$/.test(id))
          return ["budget", switches];
        if (/^(pro\/)?deepseek-ai\/deepseek-r1$/.test(id))
          return ["budgetOnly", ["on"]];
      } else if (name === "OpenRouter") {
        if (Array.isArray(reported))
          return ["router", [...switches, ...levels].filter((v) => reported.includes(v))];
        if (/^openai\/(o[13](-mini)?|o4-mini|gpt-5(\.[1245])?(-mini|-nano)?)$/.test(id))
          return ["router", auto("OpenAI", id.slice(7))[1]];
        if (/^deepseek\/deepseek-v4(-flash|-pro)?$/.test(id))
          return ["router", ["off", ...standard]];
      } else if (name === "Ollama") {
        if (/^gpt-oss(:|$)/.test(id))
          return ["openai", standard];
        if (/^qwen3(:|$)/.test(id) && !/instruct|thinking/.test(id))
          return ["ollama", switches];
      }
      return ["disabled", []];
    }
    function resolve(cfg, model = cfg.openaiModel) {
      let name = provider(cfg.openaiBaseUrl), id = String(model || "").trim().toLowerCase(), pref = model === cfg.openaiModel ? cfg.openaiReasoning || {} : {}, format = typeof pref.format == "string" && Object.hasOwn(formats, pref.format) ? pref.format : "auto", [protocol, choices] = format === "auto" ? auto(name, id, pref.reported) : [format, manual[format]], raw = pref.effort ?? (name === "DeepSeek" ? cfg.deepseekEffort : void 0), effort = raw !== void 0 && choices.includes(raw) ? raw : "default", budgetMode = protocol === "budget" || protocol === "budgetOnly", min = name === "\u7845\u57FA\u6D41\u52A8" ? 128 : name === "\u767E\u5EA6\u5343\u5E06" ? 100 : 1, max = name === "\u7845\u57FA\u6D41\u52A8" ? 32768 : name === "\u767E\u5EA6\u5343\u5E06" ? 16384 : 131072, budget = budgetMode && effort === "on" && typeof pref.budget == "number" && Number.isInteger(pref.budget) && pref.budget >= min && pref.budget <= max ? pref.budget : null, vision = name !== "DeepSeek" || ["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"].includes(id), label = choices.length ? budget ? `\u5F00\u542F \xB7 ${budget} tokens` : labels[effort] : "";
      return { name, format, protocol, choices, effort, budgetMode, budget, min, max, vision, label };
    }
    return Object.freeze({ provider, resolve, routerLevels, labels, formats });
  })();

  // <stdin>
  globalThis.HakimiReasoning = reasoningPolicy;
})();
