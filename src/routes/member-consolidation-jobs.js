import { randomUUID } from 'node:crypto';

const MAX_ACTIVE = 4;
const MAX_FINISHED = 64;
const RESULT_TTL_MS = 10 * 60_000;

// 任务状态只保留进度和面板所需的结果，不缓存档案、聊天记录或新增事实正文。
function memberResult(res) {
  const result = { ok: Boolean(res?.ok) };
  for (const field of [
    'mode', 'error', 'reason', 'llmFallbackReason', 'dlqId', 'noEvents', 'insufficientEvents',
    'relationUpdated', 'summaryUpdated', 'aliasesAdded', 'tagsAdded', 'dirtyTagsRemoved',
    'factsAdded', 'jokesAdded', 'relationsAdded', 'pendingPrivateEvents', 'pendingGroupEvents',
    'processedPrivateEvents', 'processedGroupEvents',
    'batchesProcessed', 'totalProcessedEvents',
  ]) {
    if (res?.[field] !== undefined) result[field] = res[field];
  }
  if (!result.ok) {
    result.remaining = res?.remaining ?? res?.pendingPrivateEvents ?? res?.pendingGroupEvents;
    return result;
  }
  const processed = Number(res.totalProcessedEvents ?? res.processedPrivateEvents ?? res.processedGroupEvents) || 0;
  const batches = res.mode === 'llm' && processed > 0 ? Number(res.batchesProcessed ?? 1) : 0;
  const remaining = Math.max(Number(res.pendingPrivateEvents) || 0, Number(res.pendingGroupEvents) || 0);
  Object.assign(result, { batchesProcessed: batches, totalProcessedEvents: processed, remaining });
  const hints = [res.warning];
  if (res.mode === 'up_to_date') {
    hints.push('该成员的全部历史聊天已整理至最新（按住 Shift 点击可从头全量重跑）。');
  } else if (res.llmFallbackReason || res.insufficientEvents || (!batches && remaining)) {
    const reason = res.llmFallbackReason || (res.insufficientEvents ? '可用发言不足' : '模型未返回可用的画像内容');
    if (batches) hints.push(`此前已整理 ${batches} 批（${processed} 条发言）`);
    hints.push(`本批未推进，${res.llmFallbackReason ? '已回退本地规则，' : ''}原因：${reason}${remaining ? `，剩余 ${remaining} 条` : ''}`);
  } else if (batches && remaining) {
    hints.push(`本轮已整理 ${batches} 批（${processed} 条发言），仍有 ${remaining} 条待整理，可再次点击继续。`);
  } else if (batches > 1) {
    hints.push(`已完成全量分批整理（共 ${batches} 批 · ${processed} 条发言，标签 +${res.tagsAdded || 0} · 事实 +${res.factsAdded || 0} · 梗 +${res.jokesAdded || 0} · 关系 +${res.relationsAdded || 0}）。`);
  }
  const warning = hints.filter(Boolean).join('；');
  if (warning) result.warning = warning;
  return result;
}

// 每个路由实例共享。水位由 SQLite 持久化，重启后可从上次已提交的批次继续。
export function createMemberConsolidationJobs() {
  const active = new Map();
  const running = new Map();
  const finished = new Map();

  function get(taskId) {
    const row = finished.get(taskId);
    if (row && row.expiresAt <= Date.now()) finished.delete(taskId);
    return running.get(taskId) || finished.get(taskId)?.result;
  }

  function start(key, work) {
    const existing = active.get(key);
    if (existing) return { ...get(existing), deduplicated: true };
    if (active.size >= MAX_ACTIVE) return { ok: false, error: '正在整理的成员较多，请稍后再试。' };

    const taskId = randomUUID();
    active.set(key, taskId);
    const initial = { ok: true, taskId, status: 'running', batchesProcessed: 0, totalProcessedEvents: 0 };
    running.set(taskId, initial);
    setImmediate(async () => {
      let result;
      try {
        const res = await work(({ batchesProcessed, totalProcessedEvents, remaining }) => {
          running.set(taskId, { ...initial, batchesProcessed, totalProcessedEvents, remaining });
        });
        result = memberResult(res);
      } catch {
        result = { ok: false, error: '整理中断，请检查服务状态后从已保存的进度继续。' };
      }
      // 出错前的进度仅统计已提交批次。即使异常没有带上计数，也可从最近的进度恢复。
      if (!result.ok) {
        const progress = running.get(taskId);
        result.batchesProcessed ??= progress.batchesProcessed;
        result.totalProcessedEvents ??= progress.totalProcessedEvents;
        result.remaining ??= progress.remaining ?? null;
      }
      active.delete(key);
      running.delete(taskId);
      finished.set(taskId, {
        result: { ...result, taskId, status: result.ok ? 'completed' : 'failed' },
        expiresAt: Date.now() + RESULT_TTL_MS,
      });
      if (finished.size > MAX_FINISHED) finished.delete(finished.keys().next().value);
    });
    return initial;
  }
  return { start, get };
}
