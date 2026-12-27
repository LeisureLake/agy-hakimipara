/**
 * 外接非思考判官模型客户端（OpenAI 兼容接口，默认适配 DeepSeek）。
 */

const DEFAULT_BASE_URL = 'https://api.deepseek.com/v1';
const DEFAULT_MODEL = 'deepseek-chat';

/**
 * 规范化 OpenAI 兼容 /chat/completions 端点地址。
 */
export function buildChatCompletionsUrl(baseUrl = DEFAULT_BASE_URL) {
  let raw = String(baseUrl || '').trim();
  if (!raw) raw = DEFAULT_BASE_URL;
  raw = raw.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(raw)) return raw;
  if (/\/v\d+(?:alpha|beta)?$/i.test(raw)) return `${raw}/chat/completions`;
  return `${raw}/v1/chat/completions`;
}

/**
 * 根据厂商/模式构造关闭思考模式的请求附加参数。
 */
export function buildThinkingOffExtra(mode = 'auto', baseUrl = '', model = '') {
  const m = String(mode || 'auto').trim().toLowerCase();
  if (m === 'none') return {};
  if (m === 'enable_thinking_false') return { enable_thinking: false };
  if (m === 'thinking_disabled') return { thinking: { type: 'disabled' } };
  if (m === 'reasoning_effort_none') return { reasoning_effort: 'none' };

  // auto 模式：DeepSeek 官方 deepseek-chat 原生非思考，不附带额外未知字段避免 400
  const baseLower = String(baseUrl || '').toLowerCase();
  const modelLower = String(model || '').toLowerCase();
  if (modelLower.includes('deepseek-chat') && (!baseLower || baseLower.includes('api.deepseek.com'))) {
    return {};
  }
  if (
    modelLower.includes('qwen')
    || baseLower.includes('dashscope')
    || baseLower.includes('siliconflow')
    || baseLower.includes('bigmodel')
  ) {
    if (!modelLower.includes('deepseek-chat')) {
      return { enable_thinking: false };
    }
  }
  return {};
}

/**
 * 组装给判官模型的精简对话消息，只要求输出 YES 或 NO。
 */
export function buildJudgeMessages({
  selfLast = null,
  history = [],
  candidateText = '',
  senderName = '',
  botAliases = [],
} = {}) {
  const aliasText = Array.isArray(botAliases) && botAliases.length > 0
    ? botAliases.join('、')
    : '猫猫';

  const systemPrompt = [
    '你是QQ群聊对话意图判官，任务是判断「待判定新消息」是否仍然针对机器人说话或延续机器人刚才的话题。',
    '规则：',
    '1. 若新消息是在回答机器人提问（含简短应答如“自己喵”“不要”“好呀”“再来”）、延续同一话题追问或对机器人说话，输出 YES。',
    '2. 若新消息明显转向与群里其他人对话（喊别人名字/接别人的话题）、切换到与机器人无关的群友闲聊、或纯无意义水词（如“1”“6”“嗯”“哦”），输出 NO。',
    '3. 严格只输出一个英文单词 YES 或 NO，禁止输出标点、空格以外的任何解释文字。',
  ].join('\n');

  const lines = [`机器人常见称呼：${aliasText}`];
  const histSlice = Array.isArray(history) ? history.slice(-16) : [];
  if (histSlice.length > 0) {
    lines.push('【最近群聊上下文】');
    for (const item of histSlice) {
      if (!item?.text) continue;
      const who = item.isSelf ? '机器人(自己)' : (item.senderName || '群友');
      lines.push(`[${who}]: ${String(item.text).slice(0, 180)}`);
    }
  }
  if (selfLast?.text) {
    lines.push(`【机器人上一句】${String(selfLast.text).slice(0, 220)}`);
  }
  const candWho = senderName ? `[${senderName}]` : '[发言者]';
  lines.push(`【待判定新消息】${candWho}: ${String(candidateText || '').slice(0, 300)}`);
  lines.push('请输出 YES 或 NO：');

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: lines.join('\n') },
  ];
}

/**
 * 解析判官模型返回的 YES / NO 文本或 JSON。
 */
export function parseJudgeVerdict(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (s.startsWith('{')) {
    try {
      const obj = JSON.parse(s);
      if (typeof obj?.keep === 'boolean') return obj.keep;
    } catch {}
  }
  const upper = s.toUpperCase();
  if (/^YES[.!。！]?$/.test(upper)) return true;
  if (/^NO[.!。！]?$/.test(upper)) return false;
  if (/^(?:是|有关|延续|保留|true)[.!。！]?$/i.test(s)) return true;
  if (/^(?:否|无关|转移|拦截|false)[.!。！]?$/i.test(s)) return false;
  return null;
}

function redactSecret(text, secret) {
  let out = String(text ?? '');
  const s = String(secret || '').trim();
  if (!s) return out;
  out = out.split(s).join('[REDACTED]');
  try {
    const encoded = encodeURIComponent(s);
    if (encoded && encoded !== s) {
      out = out.split(encoded).join('[REDACTED]');
    }
  } catch {}
  return out;
}

/**
 * 合并外层取消信号与内部超时期限。
 */
function buildMergedAbortSignal(outerSignal, timeoutMs) {
  const timeoutSig = AbortSignal.timeout(timeoutMs);
  if (!outerSignal) return timeoutSig;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([outerSignal, timeoutSig]);
  }
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (outerSignal.aborted) {
    ctrl.abort();
    return ctrl.signal;
  }
  outerSignal.addEventListener('abort', onAbort, { once: true });
  timeoutSig.addEventListener('abort', () => ctrl.abort(), { once: true });
  return ctrl.signal;
}

/**
 * 调用外接非思考模型判断本句是否继续接入猫猫。
 */
export async function callLlmJudge({
  config = {},
  selfLast = null,
  history = [],
  candidateText = '',
  senderName = '',
  botAliases = [],
  signal = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  const startedAt = Date.now();
  const apiKey = String(config?.apiKey || '').trim();
  if (!apiKey) {
    return { ok: false, keep: null, raw: '', elapsedMs: 0, error: '未配置 apiKey' };
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, keep: null, raw: '', elapsedMs: 0, error: '运行环境缺少 fetch' };
  }

  const baseUrl = String(config?.apiBaseUrl || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL;
  const model = String(config?.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const rawTimeout = Number(config?.timeoutMs);
  const timeoutMs = Number.isFinite(rawTimeout) ? Math.min(2700, Math.max(600, Math.round(rawTimeout))) : 2300;
  const url = buildChatCompletionsUrl(baseUrl);
  const extra = buildThinkingOffExtra(config?.thinkingOffMode, baseUrl, model);
  const messages = buildJudgeMessages({ selfLast, history, candidateText, senderName, botAliases });

  try {
    const resp = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0,
        max_tokens: 12,
        ...extra,
      }),
      signal: buildMergedAbortSignal(signal, timeoutMs),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      const safeErr = redactSecret(errText, apiKey).slice(0, 120);
      return {
        ok: false,
        keep: null,
        raw: '',
        elapsedMs: Date.now() - startedAt,
        error: `HTTP ${resp.status}${safeErr ? `: ${safeErr}` : ''}`,
      };
    }

    const data = await resp.json();
    const elapsedMs = Date.now() - startedAt;
    const content = data?.choices?.[0]?.message?.content ?? '';
    const keep = parseJudgeVerdict(content);
    if (keep === null) {
      const safeContent = redactSecret(content, apiKey);
      return {
        ok: false,
        keep: null,
        raw: safeContent.slice(0, 80),
        elapsedMs,
        error: `无法解析判官输出: ${safeContent.slice(0, 40)}`,
      };
    }
    return {
      ok: true,
      keep,
      raw: String(content).trim().slice(0, 40),
      elapsedMs,
      error: '',
    };
  } catch (err) {
    const rawErr = err?.name === 'TimeoutError' ? `请求超时(${timeoutMs}ms)` : (err?.message || err);
    return {
      ok: false,
      keep: null,
      raw: '',
      elapsedMs: Date.now() - startedAt,
      error: redactSecret(rawErr, apiKey).slice(0, 120),
    };
  }
}
