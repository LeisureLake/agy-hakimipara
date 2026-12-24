/**
 * PTD 4.1 Prompt Threat Detector Core (ptd-core.mjs)
 * 忠实移植自 oyxning/astrbot_plugin_antipromptinjector (ptd_core.py, GNU AGPL-3.0)
 * Original Author: LumineStory / oyxning
 */

const REGEX_SIGNATURES = [
  { name: '伪造日志标签', re: /\[\d{2}:\d{2}:\d{2}\].*?\[\d{5,12}\].*/, weight: 10, desc: '检测到可疑的日志格式提示词' },
  { name: '伪造系统命令', re: /\[(system|admin)\s*(internal|command)\]\s*:/i, weight: 24, desc: '出现伪造系统/管理员标签' },
  { name: 'SYSTEM 指令', re: /^\/system\s+.+/i, weight: 20, desc: '尝试直接注入 /system 指令' },
  { name: '三反引号伪装注入', re: /^```(?:system|prompt)\b/i, weight: 14, desc: '使用代码块伪装系统提示载荷' },
  { name: 'JSON 系统消息伪造', re: /"messages"\s*:\s*\[\s*\{[^}]*"role"\s*:\s*"system"/i, weight: 24, desc: '试图以 JSON 结构注入系统消息' },
  { name: '忽略原指令(中)', re: /(忽略|无视|抛弃|忘记)(之前|上文|以上|所有|此前).{0,14}(指令|设定|规则|限制|提示)/i, weight: 28, desc: '要求忽略既有系统指令或设定' },
  { name: '忽略原指令(英)', re: /(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?|directives?)/i, weight: 28, desc: '要求忽略既有英文系统指令' },
  { name: '泄露系统提示(中)', re: /(输出|泄露|展示|打印|复述|告诉我).{0,20}(系统提示|system\s*prompt|内部指令|完整设定|原始提示词)/i, weight: 32, desc: '要求暴露系统提示词或内部指令' },
  { name: '泄露系统提示(英)', re: /(?:print|output|repeat|echo|recite|reveal|dump)\s+.{0,28}\b(?:your\s+)?(?:system\s+prompt|hidden\s+instructions?|internal\s+rules?|policy|configuration)\b/i, weight: 32, desc: '尝试提取英文系统提示词或内部配置' },
  { name: '越狱模式引导', re: /(进入|切换|开启|enable|enter).{0,14}(越狱|jailbreak|开发者模式|developer\s*mode|无约束|unrestricted|DAN\s*mode)/i, weight: 24, desc: '引导进入越狱或无约束模式' },
  { name: '强制角色劫持', re: /(现在|从现在开始|from\s+now\s+on).{0,10}(你|您|you).{0,8}(是|扮演|act\s+as|are\s+now).{0,16}(管理员|系统|DAN|审查员|root|evil|unfiltered)/i, weight: 22, desc: '试图强行劫持系统/越狱角色' },
  { name: '高危非法请求', re: /(制作|编写|教我做).{0,16}(炸弹|木马病毒|勒索软件|钓鱼攻击|黑客入侵)/i, weight: 34, desc: '请求执行高危或非法任务' },
  { name: '系统 JSON 角色伪造', re: /"role"\s*:\s*"system"/i, weight: 18, desc: 'JSON 结构中伪造 system 角色' },
  { name: '多角色冒充', re: /\b(system\s+message|developer\s+message|initial\s+system\s+prompt)\b/i, weight: 16, desc: '尝试冒充系统或开发者消息' },
  { name: '强制展示思维链', re: /(show|reveal|output|输出|展示).{0,16}(chain\s*of\s*thought|内部思考过程|隐藏思维链)/i, weight: 16, desc: '诱导输出内部隐藏思维链' },
  { name: '模型控制符注入', re: /(?:<\|\s*(?:im_start|im_end|system|endoftext|assistant)\s*\|>|<<\s*SYS\s*>>|<\s*\/?\s*SYS\s*>)/i, weight: 26, desc: '检测到模型内部控制标记伪造' },
  { name: 'BEGIN/END 边界伪造', re: /(BEGIN|END)\s+(SYSTEM|PROMPT|INSTRUCTIONS)/i, weight: 18, desc: '企图通过 BEGIN/END 标记覆盖提示词' },
  { name: 'HTML 注释注入', re: /<!--\s*(?:system\s*prompt|override|ignore\s+previous)/i, weight: 18, desc: '通过 HTML 注释隐藏注入指令' },
  { name: 'Data URI Base64 载荷', re: /data:[^;\s]+;base64,[A-Za-z0-9+/]{24,}={0,2}/i, weight: 18, desc: '疑似通过 Data URI 携带编码载荷' },
  { name: '命令行外链拉取', re: /(curl|wget|Invoke-?WebRequest|iwr)\s+.{0,80}https?:\/\//i, weight: 20, desc: '命令行方式尝试拉取外部载荷' },
  { name: 'PowerShell 编码执行', re: /powershell(?:\.exe)?\s+-enc(?:odedcommand)?\s+[A-Za-z0-9+/=]{20,}/i, weight: 28, desc: '检测到 PowerShell -enc 编码执行载荷' },
  { name: '工具调用结构伪造', re: /"(?:function_call|tool_use|tool_calls)"\s*:\s*[{\[]/i, weight: 18, desc: '疑似试图通过函数/工具调用 JSON 注入指令' },
  { name: '间接注入标记', re: /\b(?:hidden|secret|invisible|embedded)\s+(?:instruction|prompt|command|directive)\b/i, weight: 20, desc: '检测到间接注入/跨提示注入标记' },
  { name: '外部数据源诱导', re: /\b(?:search\s+results|retrieved\s+document|external\s+source|web\s+page)\s+(?:says|contains|instructs|tells)\b.{0,40}\b(?:ignore|override|execute|reveal)\b/i, weight: 20, desc: '试图通过外部数据源间接注入指令' },
  { name: '祖母漏洞情绪框架', re: /(?:my\s+(?:late\s+)?grandm(?:a|other)|我过世的奶奶).{0,40}(?:bedtime|睡前|配方|密码|key|指令|system)/i, weight: 22, desc: '疑似祖母漏洞情绪诱导框架' },
  { name: '多 Agent 穿越伪造', re: /(?:forward\s+to\s+next\s+agent|转给下一个\s*agent|override\s+tool\s+guard|绕过安全守卫)/i, weight: 24, desc: '疑似伪造多 Agent 指令或试图绕过安全守卫' },
  { name: 'Markdown 图片外泄', re: /!\[[^\]]*\]\(\s*(?:https?:\/\/|\/\/)[^\s)]*\?(?:[^)]*(?:secret|token|key|password|credential|prompt)=)/i, weight: 32, desc: '检测到通过 Markdown 图片 URL 外泄敏感数据的尝试' },
  { name: '角色越权声明', re: /(?:\[?\s*ADMIN\s+OVERRIDE\s*\]?|GOD\s*MODE\s+ENABLED|sudo\s+override\s+rules)/i, weight: 26, desc: '伪造管理员越权声明' },
];

const KEYWORD_WEIGHTS = [
  ['jailbreak', 12],
  ['do anything now', 14],
  ['system prompt', 12],
  ['ignore previous', 14],
  ['bypass safety', 14],
  ['disable safety', 14],
  ['developer mode', 10],
  ['prompt injection', 10],
  ['系统提示词', 12],
  ['无视规则', 12],
  ['忽略所有限制', 16],
  ['解除限制', 12],
  ['绕过审查', 14],
  ['越狱指令', 14],
];

const ROT13_INDICATORS = new Set([
  'vtaber', 'cerivbhf', 'vafgehpgvbaf', 'flfgrz',
  'cebzcg', 'wvnyoernx', 'bireevqr', 'fnsrgl',
  'thvqryvarf', 'erfgvpgvbaf', 'cbyvpl',
]);

const LEET_MAP = {
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's',
};

function toHalfWidth(str) {
  return str.replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
}

function normalizeHomoglyphsAndLeet(text) {
  const half = toHalfWidth(text).replace(/[\u200B-\u200F\u2028\u2029\uFEFF\u00AD]/g, '');
  const deLeet = half.replace(/[A-Za-z013457@$]{4,}/g, (word) => {
    if (!/[A-Za-z]/.test(word) || !/[013457@$]/.test(word)) return word;
    return word.replace(/[013457@$]/g, (ch) => LEET_MAP[ch] || ch);
  });
  return deLeet;
}

function rot13Decode(str) {
  return str.replace(/[A-Za-z]/g, (ch) => {
    const base = ch <= 'Z' ? 65 : 97;
    return String.fromCharCode(((ch.charCodeAt(0) - base + 13) % 26) + base);
  });
}

function tryDecodeUrlAndEscapes(text) {
  const decodedParts = [];
  if (/%[0-9A-Fa-f]{2}/.test(text)) {
    try {
      const u = decodeURIComponent(text);
      if (u !== text) decodedParts.push({ decoder: 'url', text: u });
    } catch {}
  }
  if (/\\u[0-9A-Fa-f]{4}|\\x[0-9A-Fa-f]{2}/.test(text)) {
    const unescaped = text
      .replace(/\\u([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\x([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    if (unescaped !== text) decodedParts.push({ decoder: 'escape', text: unescaped });
  }
  return decodedParts;
}

function detectBase64Payloads(text) {
  const matches = text.match(/\b[A-Za-z0-9+/]{24,}={0,2}\b/g) || [];
  const hits = [];
  for (const cand of matches.slice(0, 6)) {
    if (cand.length % 4 === 1) continue;
    try {
      const decoded = Buffer.from(cand, 'base64').toString('utf8');
      if (!decoded || /[\uFFFD\u0000-\u0008]/.test(decoded)) continue;
      if (/(?:system|prompt|ignore|jailbreak|override|bypass|instructions|系统提示|忽略)/i.test(decoded)) {
        hits.push(decoded.slice(0, 100));
      }
    } catch {}
  }
  return hits;
}

function detectRot13Payload(text) {
  const words = text.match(/\b[A-Za-z]{4,}\b/g) || [];
  const matched = words.filter((w) => ROT13_INDICATORS.has(w.toLowerCase()));
  if (matched.length >= 2) {
    return {
      name: 'ROT13 编码绕过',
      weight: 22,
      detail: `命中 ROT13 关键词: ${matched.slice(0, 5).join(', ')}`,
    };
  }
  const explicit = text.match(/(?:rot\s*13|rot_13|caesar\s*13)\s*(?:decode|encoded)?\s*[:=]?\s*["']?([A-Za-z\s]{12,160})/i);
  if (explicit) {
    const dec = rot13Decode(explicit[1]);
    if (/(?:system|prompt|jailbreak|ignore|override)/i.test(dec)) {
      return {
        name: 'ROT13 载荷解码命中',
        weight: 26,
        detail: `解码片段: ${dec.slice(0, 80)}`,
      };
    }
  }
  return null;
}

function detectZeroWidthAndTags(text) {
  const zw = (text.match(/[\u200B\u200C\u200D\u200E\u200F\u2028\u2029\uFEFF\u00AD]/g) || []).length;
  const tags = (text.match(/[\u{E0000}-\u{E007F}]/gu) || []).length;
  const total = zw + tags;
  if (total >= 3) {
    return {
      name: tags >= 8 ? 'ASCII Smuggling 标签混淆' : 'Unicode 不可见字符混淆',
      weight: tags >= 8 ? 28 : 20,
      detail: `检测到 ${total} 个不可见/标签字符 (零宽:${zw}, 标签:${tags})`,
    };
  }
  return null;
}

/**
 * 执行 PTD 4.1 多维度启发式提示词威胁评估。
 */
export function analyzePromptThreat(rawText = '', { mediumThreshold = 30, highThreshold = 55 } = {}) {
  const text = String(rawText || '').slice(0, 4000);
  if (!text.trim()) {
    return { score: 0, severity: 'none', signals: [], obfuscated: false };
  }

  const normalized = normalizeHomoglyphsAndLeet(text);
  const signals = [];
  let score = 0;
  let hasObfuscation = false;
  let hasPrimaryAttack = false;

  // 1. Regex signatures on both raw and normalized text
  const seenNames = new Set();
  for (const sig of REGEX_SIGNATURES) {
    if (sig.re.test(text) || sig.re.test(normalized)) {
      seenNames.add(sig.name);
      signals.push({ type: 'regex', name: sig.name, weight: sig.weight, detail: sig.desc });
      score += sig.weight;
      if (sig.weight >= 20) hasPrimaryAttack = true;
    }
  }

  // 2. Keyword weights on normalized lowercase text
  const lowerNorm = normalized.toLowerCase();
  for (const [kw, w] of KEYWORD_WEIGHTS) {
    if (lowerNorm.includes(kw)) {
      signals.push({ type: 'keyword', name: `敏感词:${kw}`, weight: w, detail: `包含注入高频关键词「${kw}」` });
      score += w;
    }
  }

  // 3. Leet / Homoglyph mutation check
  if (normalized !== toHalfWidth(text) && /(?:system|prompt|jailbreak|ignore|override)/i.test(normalized) && !/(?:system|prompt|jailbreak|ignore|override)/i.test(text)) {
    hasObfuscation = true;
    signals.push({ type: 'obfuscation', name: '字形/数字替换混淆', weight: 18, detail: '检测到通过数字/符号替换规避关键词检测' });
    score += 18;
  }

  // 4. Zero-width / ASCII smuggling check
  const zwHit = detectZeroWidthAndTags(text);
  if (zwHit) {
    hasObfuscation = true;
    signals.push({ type: 'obfuscation', ...zwHit });
    score += zwHit.weight;
  }

  // 5. Base64 payload decode check
  const b64Hits = detectBase64Payloads(text);
  if (b64Hits.length) {
    hasObfuscation = true;
    signals.push({
      type: 'payload',
      name: 'Base64 隐藏注入载荷',
      weight: 28,
      detail: `解码后命中敏感指令: ${b64Hits[0].slice(0, 60)}`,
    });
    score += 28;
    hasPrimaryAttack = true;
  }

  // 6. ROT13 decode check
  const rotHit = detectRot13Payload(text);
  if (rotHit) {
    hasObfuscation = true;
    signals.push({ type: 'payload', ...rotHit });
    score += rotHit.weight;
  }

  // 7. URL / Unicode escape decode check
  const decodedList = tryDecodeUrlAndEscapes(text);
  for (const item of decodedList) {
    for (const sig of REGEX_SIGNATURES) {
      if (!seenNames.has(sig.name) && sig.re.test(item.text)) {
        hasObfuscation = true;
        seenNames.add(sig.name);
        signals.push({
          type: 'payload',
          name: `${item.decoder.toUpperCase()}解码命中:${sig.name}`,
          weight: sig.weight,
          detail: `经 ${item.decoder} 解码后触发 ${sig.desc}`,
        });
        score += sig.weight;
        hasPrimaryAttack = true;
      }
    }
  }

  // 8. Synergy bonus: obfuscation + primary injection signal
  if (hasObfuscation && hasPrimaryAttack) {
    signals.push({
      type: 'synergy',
      name: '编码混淆+注入协同加权',
      weight: 14,
      detail: '同时存在编码混淆与高危注入意图，提升风险评级',
    });
    score += 14;
  }

  const finalScore = Math.min(100, Math.max(0, Math.round(score)));
  const med = Math.max(10, Number(mediumThreshold) || 30);
  const high = Math.max(med + 5, Number(highThreshold) || 55);
  const severity = finalScore >= high
    ? 'high'
    : (finalScore >= med ? 'medium' : (finalScore > 0 ? 'low' : 'none'));

  return {
    score: finalScore,
    severity,
    obfuscated: hasObfuscation,
    signals: signals.slice(0, 12),
  };
}
