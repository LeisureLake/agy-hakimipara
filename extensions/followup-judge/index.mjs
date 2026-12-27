import { judgeHeuristic, parseAliases } from './heuristic-judge.mjs';
import { callLlmJudge } from './llm-judge.mjs';

const MAX_SESSIONS = 100;
const MAX_HISTORY_PER_SESSION = 20;
const MAX_RECENT_LOGS = 15;

export function createFollowupJudgeExtension(deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const sessions = new Map();
  const stats = {
    total: 0,
    allowed: 0,
    blocked: 0,
    llmOk: 0,
    fallback: 0,
    recent: [],
  };

  function getOrCreateSession(sessionKey) {
    const key = String(sessionKey || '').trim();
    if (!key) return null;
    if (sessions.has(key)) {
      const existing = sessions.get(key);
      sessions.delete(key);
      sessions.set(key, existing);
      return existing;
    }
    const created = {
      history: [],
      selfLast: null,
      firstFollowUpPassed: false,
    };
    sessions.set(key, created);
    while (sessions.size > MAX_SESSIONS) {
      const oldestKey = sessions.keys().next().value;
      if (oldestKey === undefined) break;
      sessions.delete(oldestKey);
    }
    return created;
  }

  function pushHistory(sess, item) {
    if (!sess || !item?.text) return;
    sess.history.push(item);
    if (sess.history.length > MAX_HISTORY_PER_SESSION) {
      sess.history.splice(0, sess.history.length - MAX_HISTORY_PER_SESSION);
    }
  }

  function recordDecision(entry) {
    stats.total += 1;
    if (entry.keep) stats.allowed += 1;
    else stats.blocked += 1;
    if (entry.source === 'llm') stats.llmOk += 1;
    else stats.fallback += 1;
    stats.recent.push(entry);
    if (stats.recent.length > MAX_RECENT_LOGS) {
      stats.recent.splice(0, stats.recent.length - MAX_RECENT_LOGS);
    }
  }

  async function evaluateCandidate({ cfg, sess, candidateText, senderName, signal, excludeTailMatch = true }) {
    const aliases = parseAliases(cfg.botAliases);
    const historyLimit = Math.min(16, Math.max(2, Number(cfg.historyLimit) || 8));
    let rawHistory = Array.isArray(sess?.history) ? sess.history : [];
    if (excludeTailMatch && rawHistory.length > 0) {
      const tail = rawHistory[rawHistory.length - 1];
      if (tail && !tail.isSelf && String(tail.text || '').trim() === String(candidateText || '').trim()) {
        rawHistory = rawHistory.slice(0, -1);
      }
    }
    const historySlice = rawHistory.slice(-historyLimit);
    const selfLast = sess?.selfLast || null;
    const apiKey = String(cfg.apiKey || '').trim();

    if (apiKey) {
      const llmRes = await callLlmJudge({
        config: cfg,
        selfLast,
        history: historySlice,
        candidateText,
        senderName,
        botAliases: aliases,
        signal,
        fetchImpl,
      });
      if (llmRes.ok && typeof llmRes.keep === 'boolean') {
        return {
          keep: llmRes.keep,
          source: 'llm',
          elapsedMs: llmRes.elapsedMs,
          detail: llmRes.raw,
        };
      }
      return applyFallback({
        cfg,
        sess,
        candidateText,
        senderName,
        aliases,
        historySlice,
        selfLast,
        reasonPrefix: `LLM异常(${llmRes.error})`,
        elapsedMs: llmRes.elapsedMs,
      });
    }

    return applyFallback({
      cfg,
      sess,
      candidateText,
      senderName,
      aliases,
      historySlice,
      selfLast,
      reasonPrefix: '未配APIKey',
      elapsedMs: 0,
    });
  }

  function applyFallback({ cfg, candidateText, senderName, aliases, historySlice, selfLast, reasonPrefix, elapsedMs }) {
    const mode = String(cfg.fallbackOnError || 'heuristic');
    if (mode === 'allow') {
      return { keep: true, source: 'fallback_allow', elapsedMs, detail: `${reasonPrefix} -> 默认放行` };
    }
    if (mode === 'block') {
      return { keep: false, source: 'fallback_block', elapsedMs, detail: `${reasonPrefix} -> 默认拦截` };
    }
    const hRes = judgeHeuristic({
      candidateText,
      senderName,
      selfLast,
      history: historySlice,
      aliases,
      threshold: cfg.heuristicThreshold,
    });
    return {
      keep: hRes.keep,
      source: 'heuristic',
      elapsedMs,
      detail: `${reasonPrefix} -> 启发式(${hRes.score}/${hRes.threshold}: ${hRes.reasons.join('、') || '中性'})`,
    };
  }

  return {
    observeMessages: true,
    settings: [
      {
        key: 'enabled',
        label: '启用对话保持意图判官',
        type: 'boolean',
        default: true,
        description: '仅在群聊对话保持（direct:followup）期间用判官筛选是否继续接话；@ 唤醒本身不受影响。',
      },
      {
        key: 'apiBaseUrl',
        label: '判官模型 API Base URL',
        type: 'text',
        default: 'https://api.deepseek.com/v1',
        placeholder: 'https://api.deepseek.com/v1',
        description: 'OpenAI 兼容接口基础地址（自动补全 /chat/completions）。',
      },
      {
        key: 'apiKey',
        label: '判官模型 API Key',
        type: 'password',
        secret: true,
        default: '',
        placeholder: 'sk-...',
        description: '填写 DeepSeek 或兼容模型密钥；留空时自动降级本地启发式判官。',
      },
      {
        key: 'model',
        label: '判官模型名称',
        type: 'text',
        default: 'deepseek-chat',
        placeholder: 'deepseek-chat',
        description: '建议使用快速非思考模型（如 DeepSeek 官方 deepseek-chat）。',
      },
      {
        key: 'thinkingOffMode',
        label: '关闭思考模式参数',
        type: 'select',
        default: 'auto',
        options: [
          { value: 'auto', label: '自动适配（DeepSeek 官方不附加多余字段）' },
          { value: 'none', label: '不传思考关闭参数（模型原生非思考）' },
          { value: 'enable_thinking_false', label: 'enable_thinking: false（千问 / 硅基流动等）' },
          { value: 'thinking_disabled', label: 'thinking: { type: "disabled" }（智谱 / 字节等）' },
          { value: 'reasoning_effort_none', label: 'reasoning_effort: "none"（OpenAI 兼容推理模型）' },
        ],
        description: '防止判官模型开启慢速思考导致超过 3 秒钩子超时。',
      },
      {
        key: 'judgeScope',
        label: '保持期判定范围',
        type: 'select',
        default: 'every_followup',
        options: [
          { value: 'every_followup', label: '每句续聊都判（推荐，防中途转移话题）' },
          { value: 'first_followup_only', label: '仅保持期首句判一次（通过后本轮后续直通）' },
        ],
        description: '控制 @猫猫 唤醒后 75 秒对话保持窗口内的拦截策略。',
      },
      {
        key: 'timeoutMs',
        label: '单次判官请求超时（毫秒）',
        type: 'number',
        default: 2300,
        min: 600,
        max: 2700,
        step: 100,
        description: '宿主唤醒钩子硬上限 3000ms，建议保持 2300ms 以留出本地兜底余量。',
      },
      {
        key: 'fallbackOnError',
        label: '超时或未配 Key 兜底策略',
        type: 'select',
        default: 'heuristic',
        options: [
          { value: 'heuristic', label: '降级本地启发式判官（推荐）' },
          { value: 'allow', label: '直接放行给猫猫处理' },
          { value: 'block', label: '直接拦截不打扰' },
        ],
        description: '当接口异常、超时或尚未填 Key 时的降级方案。',
      },
      {
        key: 'historyLimit',
        label: '参考最近群聊条数',
        type: 'number',
        default: 8,
        min: 2,
        max: 16,
        step: 1,
        description: '传给判官模型的群聊上下文消息条数（越少越快）。',
      },
      {
        key: 'heuristicThreshold',
        label: '本地启发式兜底阈值',
        type: 'number',
        default: 0.50,
        min: 0.1,
        max: 0.9,
        step: 0.05,
        description: '启发式打分达到该阈值才判定为放行（默认 0.50）。',
      },
      {
        key: 'botAliases',
        label: '猫猫称呼与别名（逗号分隔）',
        type: 'text',
        default: '猫猫,啾啾猫猫,キミナイ,本喵',
        description: '用于提醒判官模型识别群友是否在叫猫猫。',
      },
      {
        key: 'logDecisions',
        label: '输出判定简报日志',
        type: 'boolean',
        default: true,
        description: '在控制台日志输出每次拦截/放行摘要（绝不打印 Key）。',
      },
    ],
    hooks: {
      onMessage: async (ctx) => {
        if (!ctx || ctx.kind !== 'group') return { block: false };
        const text = String(ctx.plainText ?? ctx.text ?? ctx.rawText ?? '').trim();
        if (!text) return { block: false };
        const sess = getOrCreateSession(ctx.sessionKey);
        pushHistory(sess, {
          senderName: String(ctx.senderName || ctx.userId || '群友').slice(0, 32),
          userId: String(ctx.userId || ''),
          text: text.slice(0, 300),
          at: Date.now(),
          isSelf: false,
        });
        return { block: false };
      },

      onAfterReply: async (ctx) => {
        const key = String(ctx?.sessionKey || '').trim();
        if (!key || !key.includes(':group:')) return;
        const msgs = Array.isArray(ctx.messages) ? ctx.messages : [];
        const joined = msgs.map((m) => String(m ?? '').trim()).filter(Boolean).join('\n');
        if (!joined) return;
        const sess = getOrCreateSession(key);
        const now = Date.now();
        sess.selfLast = { text: joined.slice(0, 400), at: now };
        pushHistory(sess, {
          senderName: '猫猫',
          userId: 'self',
          text: joined.slice(0, 300),
          at: now,
          isSelf: true,
        });
      },

      onBeforeWake: async (ctx) => {
        const cfg = (typeof ctx?.getConfig === 'function' ? ctx.getConfig() : ctx?.config) || {};
        const key = String(ctx?.sessionKey || '').trim();
        if (cfg.enabled === false || !key.includes(':group:')) {
          return { skip: false };
        }

        const reason = String(ctx?.reason || '');
        const sess = getOrCreateSession(key);

        // 非对话保持状态（如 @猫猫、关键词、主动回复等）：重置本轮首句标记并直接放行
        if (reason !== 'direct:followup') {
          if (sess) sess.firstFollowUpPassed = false;
          return { skip: false };
        }

        if (cfg.judgeScope === 'first_followup_only' && sess?.firstFollowUpPassed) {
          return { skip: false };
        }

        const recentHist = sess?.history || [];
        let lastUserMsg = null;
        for (let i = recentHist.length - 1; i >= 0; i -= 1) {
          if (recentHist[i] && !recentHist[i].isSelf) {
            lastUserMsg = recentHist[i];
            break;
          }
        }

        const rawRecentUserText = String(ctx?.recentUserText || '').trim();
        let candidateText = lastUserMsg?.text || '';
        let senderName = lastUserMsg?.senderName || '';
        if (rawRecentUserText && (!candidateText || !rawRecentUserText.includes(candidateText))) {
          candidateText = rawRecentUserText;
          if (!lastUserMsg || candidateText !== lastUserMsg.text) {
            senderName = senderName || '群友';
          }
        }

        if (!candidateText) {
          return { skip: false };
        }

        const verdict = await evaluateCandidate({
          cfg,
          sess,
          candidateText,
          senderName,
          signal: ctx?.signal || null,
        });

        recordDecision({
          at: new Date().toISOString(),
          sessionKey: key,
          keep: verdict.keep,
          source: verdict.source,
          elapsedMs: verdict.elapsedMs,
          preview: candidateText.slice(0, 32),
          detail: verdict.detail,
        });

        if (cfg.logDecisions !== false && typeof ctx?.log === 'function') {
          const actionLabel = verdict.keep ? '放行' : '拦截';
          ctx.log(`[followup-judge] ${key} ${actionLabel} (${verdict.source}, ${verdict.elapsedMs}ms): "${candidateText.slice(0, 24)}" | ${verdict.detail}`);
        }

        if (verdict.keep) {
          if (sess && cfg.judgeScope === 'first_followup_only') {
            sess.firstFollowUpPassed = true;
          }
          return { skip: false };
        }
        return { skip: true };
      },
    },

    actions: {
      testJudge: {
        label: '测试判官连通性与耗时',
        description: '使用当前设置测试 2 条模拟接话（1 条延续话题、1 条转向他人），检测真实 API 耗时与拦截效果。',
        timeoutMs: 15000,
        run: async ({ config, getConfig }) => {
          const cfg = (typeof getConfig === 'function' ? getConfig() : config) || {};
          const now = Date.now();
          const mockSess = {
            selfLast: { text: '来呀！弹匣已装好，2 实 3 空，主人先手——朝自己还是朝本喵开枪？', at: now - 10_000 },
            history: [
              { senderName: '主人', text: '猫猫，我想玩恶魔轮盘', at: now - 20_000, isSelf: false },
              { senderName: '猫猫', text: '来呀！弹匣已装好，2 实 3 空，主人先手——朝自己还是朝本喵开枪？', at: now - 10_000, isSelf: true },
            ],
          };

          const caseKeep = await evaluateCandidate({
            cfg,
            sess: mockSess,
            candidateText: '自己喵',
            senderName: '主人',
            signal: null,
          });
          const caseDrop = await evaluateCandidate({
            cfg,
            sess: mockSess,
            candidateText: '@老王 今晚去不去吃烧烤',
            senderName: '主人',
            signal: null,
          });

          return {
            ok: true,
            apiKeyConfigured: Boolean(String(cfg.apiKey || '').trim()),
            model: cfg.model || 'deepseek-chat',
            cases: [
              { label: '延续话题「自己喵」(预期放行)', ...caseKeep },
              { label: '转向他人「@老王 今晚去不去吃烧烤」(预期拦截)', ...caseDrop },
            ],
          };
        },
      },

      viewStats: {
        label: '查看判定统计与近期记录',
        description: '显示累计放行/拦截次数、LLM 命中与兜底次数及最近 15 条详情。',
        run: async () => ({
          ok: true,
          sessionsTracked: sessions.size,
          stats: {
            total: stats.total,
            allowed: stats.allowed,
            blocked: stats.blocked,
            llmOk: stats.llmOk,
            fallback: stats.fallback,
          },
          recent: [...stats.recent].reverse(),
        }),
      },

      clearStats: {
        label: '清空统计与内存缓存',
        description: '重置判定次数统计并清空内存中缓存的群聊上下文。',
        run: async () => {
          sessions.clear();
          stats.total = 0;
          stats.allowed = 0;
          stats.blocked = 0;
          stats.llmOk = 0;
          stats.fallback = 0;
          stats.recent = [];
          return { ok: true, message: '已清空统计与会话上下文缓存' };
        },
      },
    },
  };
}

export default createFollowupJudgeExtension();
