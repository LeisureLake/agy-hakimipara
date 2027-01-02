import { parseV2FastEnvelope } from './v2-hybrid-speedup.js';
import { failedTool, safeCodexError } from './codex-app-server.js';
import { maskBoundToken } from './codex-chat-tools.js';

const messageTools = new Set([
  'qq_send_burst', 'qq_send_message', 'qq_send_group_message',
  'qq_send_private_message', 'qq_reply', 'qq_speak',
]);

// throughSeq is a request, not a delivery receipt. Preview/skip paths can return success.
function completedDelivery(tool, output) {
  let receipt;
  try { receipt = JSON.parse(output); } catch { /* older message tools return plain text */ }
  if (receipt?.ok === false || receipt?.skippedByProbability) return false;
  if (receipt?.turnCompleted === true || receipt?.markedRead === true) return true;
  if (tool === 'qq_set_wake_config') {
    // Locked presets report markedRead instead of markedCount. Zero can mean config-only.
    return [receipt?.markedCount, receipt?.markedRead].some(n => Number.isInteger(n) && n > 0);
  }
  if (receipt?.sent != null) return receipt.sent === true || Number(receipt.sent) > 0;
  return messageTools.has(tool) || tool === 'qq_mark_read';
}

// Notifications repeat after tool calls and count from the beginning of the thread.
// Reasoning tokens are a subset of output and cached tokens a subset of input.
export function codexUsageDelta(total, before = {}) {
  if (!total) return undefined;
  const diff = k => Math.max(0, (Number(total[k]) || 0) - (Number(before?.[k]) || 0));
  const input = diff('inputTokens');
  const output = diff('outputTokens');
  if (!input && !output) return undefined;
  const cached = Math.min(input, diff('cachedInputTokens'));
  const written = Math.min(input - cached, diff('cacheWriteInputTokens'));
  return {
    input_tokens: input, cache_read_tokens: cached,
    ...(written && { cache_write_tokens: written, uncached_input_tokens: input - cached - written }),
    output_tokens: output, thinking_tokens: Math.min(output, diff('reasoningOutputTokens')),
    total_tokens: input + output,
  };
}

export function runCodexTurn(entry, opts, input, { signal, social = false }) {
  const { server, threadId, tools, model } = entry;
  if (server.lanes.has(threadId)) throw new Error('当前 Codex 会话仍有回合未完成');
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let turnId, finished = false, finalText = '', toolClosed = false, step = 0, phaseId = '', partial = '';
    let context = 0, observed = entry.usage, errorMessage = '', streamed = 0;
    let mutation = Promise.resolve();
    const beforeStart = [];
    const calls = new Map();
    const allowed = new Set(tools.specs.map(s => s.name));
    const clean = value => maskBoundToken(value, opts.boundToken);
    const startedAt = Date.now();
    function finish(err) {
      if (finished) return;
      finished = true;
      signal.removeEventListener('abort', interrupt);
      server.lanes.delete(threadId);
      const usage = codexUsageDelta(observed, entry.usage);
      entry.usage = observed;
      const response = toolClosed ? '' : clean(finalText.trim());
      if (!err && social && !toolClosed && !parseV2FastEnvelope(response)) {
        err = new Error('Codex 未按本轮协议收尾，已丢弃非聊天文本');
      }
      if (!err && !response && !toolClosed && !calls.size) err = new Error('Codex 未返回最终回复');
      if (usage || (!err && response)) {
        opts.onAssistantStep?.({ stepIndex: 1, model, usage, text: err ? '' : response, cacheKnown: !!usage });
      }
      if (err) reject(err);
      else resolve({ model, usage, response, lastStepPromptTokens: context, timings: { totalMs: Date.now() - startedAt } });
    }
    function sendInterrupt() {
      if (turnId && !server.closed) void server.call('turn/interrupt', { threadId, turnId }, 3000).catch(() => {});
    }
    function interrupt() {
      sendInterrupt();
      finish(signal.reason || new Error('Codex 已中止'));
    }
    async function invoke({ tool, callId, arguments: args }) {
      if (!allowed.has(tool) || !args || typeof args !== 'object' || Array.isArray(args)) return failedTool('工具或参数无效');
      if (finished || signal.aborted) return failedTool('回合已结束');
      if (toolClosed && messageTools.has(tool)) return failedTool('已收尾，不能重复发送');
      const stepIndex = ++step, t0 = Date.now();
      const name = tools.eventName?.(tool) || tool;
      const visible = { ...args };
      delete visible.token;
      opts.onToolCall?.({ stepIndex, callId, name, args: clean(JSON.stringify(visible)) });
      let result;
      try {
        result = await tools.call(tool, args, { signal, timeout: Math.max(1000, opts.timeoutMs - (t0 - startedAt)) });
      } catch (err) { result = failedTool(clean(safeCodexError(err))); }
      if (finished) return failedTool('回合已结束');
      const output = clean(result.contentItems.map(c => c.text ?? '[图片]').join('\n'));
      if (result.success && completedDelivery(tool, output)) toolClosed = true;
      opts.onToolResult?.({ stepIndex, callId, name, output, isError: !result.success,
        durationSeconds: (Date.now() - t0) / 1000 });
      return result;
    }
    function event(method, p) {
      if (finished) return;
      if (!turnId) { beforeStart.push([method, p]); return; }
      if ((p.turnId || p.turn?.id) !== turnId) return;
      const item = p.item;
      if (method === 'thread/tokenUsage/updated' && p.tokenUsage?.total) {
        observed = p.tokenUsage.total;
        context = Number(p.tokenUsage.last?.inputTokens) || context;
      } else if (method === 'item/started' && item?.type === 'agentMessage' && item.phase === 'final_answer') {
        phaseId = item.id;
        partial = '';
        streamed = 0;
      } else if (method === 'item/agentMessage/delta' && phaseId && p.itemId === phaseId && !toolClosed) {
        partial += p.delta || '';
        // Only a recognized final reply may enter the host's streaming bubble path.
        if (social && /^\s*<cat-reply\b/i.test(partial) && !partial.includes(opts.boundToken || '\0')) {
          if (opts.timeline) opts.timeline.textAt ??= Date.now();
          opts.onTextDelta?.(partial.slice(streamed), 1, partial);
          streamed = partial.length;
        }
      } else if (method === 'item/completed' && item?.type === 'agentMessage'
          && (item.phase == null || item.phase === 'final_answer')) {
        finalText = item.text || '';
      } else if (method === 'error' && !p.willRetry) {
        errorMessage = clean(safeCodexError(p.error));
      } else if (method === 'turn/completed') {
        if (p.turn.status !== 'completed') finish(new Error(clean(safeCodexError(p.turn.error || errorMessage || 'Codex 回合被中断'))));
        else finish();
      }
    }
    const lane = {
      fail: finish, event,
      async tool(p) {
        if (!turnId) await start.catch(() => {});
        if (finished || !turnId || p.turnId !== turnId || !p.callId || p.namespace) return failedTool('工具调用与当前回合不匹配');
        if (!calls.has(p.callId)) {
          // The server may deliver concurrent calls. Serialize stateful actions,
          // especially two replies arriving before the first send is acknowledged.
          const next = mutation.then(() => invoke(p));
          calls.set(p.callId, next);
          mutation = next.catch(() => {});
        }
        return calls.get(p.callId);
      },
    };
    server.lanes.set(threadId, lane);
    signal.addEventListener('abort', interrupt, { once: true });
    if (opts.timeline) opts.timeline.sentAt ??= Date.now();
    const start = server.call('turn/start', {
      threadId, model, input, effort: opts.effort, environments: [], serviceTier: null,
    }).then(({ turn }) => {
      turnId = turn?.id;
      if (!turnId) return finish(new Error('Codex 未分配回合编号'));
      if (finished) return sendInterrupt();
      for (const args of beforeStart) event(...args);
      beforeStart.length = 0;
    }).catch(finish);
  });
}
