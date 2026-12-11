/**
 * 运行态可观测性指标采集模块 (src/runtime-metrics.js)
 *
 * 零外部依赖、纯内存轻量化统计：
 * 1. 回复 / 潜水比（区分实际回复回合、主动潜水回合与旁路沉默判官拦截次数）；
 * 2. P50 / P95 / 均值响应延迟（固定容量环形样本窗口）；
 * 3. 单模块内存占用（RSS / Heap / SQLite 体积）与链路就绪状态快照。
 */
import fs from 'node:fs';

/**
 * 计算数值数组的分位数（线性插值，返回取整毫秒值）。
 * @param {number[]} values
 * @param {number} p 0~100 百分位（例如 50、95）
 */
export function computePercentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  const sorted = values
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const pct = Math.min(100, Math.max(0, Number(p) || 0));
  if (sorted.length === 1) return Math.round(sorted[0]);
  const rank = (pct / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return Math.round(sorted[lo]);
  const weight = rank - lo;
  return Math.round(sorted[lo] * (1 - weight) + sorted[hi] * weight);
}

function readSqliteTotalKb(sqliteDbPath) {
  const base = String(sqliteDbPath || '').trim();
  if (!base) return 0;
  let totalBytes = 0;
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      const st = fs.statSync(base + suffix);
      if (st.isFile()) totalBytes += st.size;
    } catch {}
  }
  return Math.round(totalBytes / 1024);
}

/**
 * 创建运行态可观测指标收集器。
 */
export function createRuntimeMetrics({ maxLatencySamples = 120, startedAt = Date.now() } = {}) {
  const cap = Math.max(10, Math.min(2000, Math.round(Number(maxLatencySamples) || 120)));
  let repliedTurns = 0;
  let silentTurns = 0;
  const latencies = [];
  const rpcDispatchSamples = [];
  const firstDeltaSamples = [];
  const firstBubbleSamples = [];
  const clientLsTotalSamples = [];
  let clientLsTurns = 0;
  let fastTagTurns = 0;
  let streamedFirstBubbleTurns = 0;
  let sentenceSplitStreamTurns = 0;
  let fsWatchWakeTotal = 0;
  let onebotConnectCount = 0;
  let onebotReconnects = 0;
  let lastTurnAt = 0;

  const pushSample = (arr, rawVal) => {
    const ms = Number(rawVal);
    if (Number.isFinite(ms) && ms > 0 && ms <= 600_000) {
      arr.push(Math.round(ms));
      if (arr.length > cap) arr.splice(0, arr.length - cap);
    }
  };

  function noteOneBotOpen() {
    onebotConnectCount += 1;
    if (onebotConnectCount > 1) onebotReconnects += 1;
  }

  function recordTurnOutcome({
    replied = false,
    latencyMs = 0,
    backend = '',
    stageTimings = null,
    streamedFirstBubble = false,
    streamSplitMode = '',
    fastTagUsed = false,
    nowMs = Date.now(),
  } = {}) {
    if (replied) repliedTurns += 1;
    else silentTurns += 1;
    pushSample(latencies, latencyMs);
    if (fastTagUsed) fastTagTurns += 1;
    if (streamedFirstBubble) {
      streamedFirstBubbleTurns += 1;
      if (streamSplitMode === 'sentence') sentenceSplitStreamTurns += 1;
    }
    if (backend === 'client-ls' || (stageTimings && typeof stageTimings === 'object')) {
      if (backend === 'client-ls' || stageTimings?.rpcDispatchMs !== undefined) {
        clientLsTurns += 1;
      }
      if (stageTimings && typeof stageTimings === 'object') {
        pushSample(rpcDispatchSamples, stageTimings.rpcDispatchMs);
        pushSample(firstDeltaSamples, stageTimings.firstDeltaMs);
        if (replied) pushSample(firstBubbleSamples, stageTimings.firstBubbleMs || latencyMs);
        pushSample(clientLsTotalSamples, stageTimings.totalTurnMs || latencyMs);
        const fw = Number(stageTimings.fsWatchWakes);
        if (Number.isFinite(fw) && fw > 0) fsWatchWakeTotal += Math.round(fw);
      }
    }
    lastTurnAt = Number(nowMs) || Date.now();
  }

  function getSnapshot({
    silenceJudgeStats = {},
    onebot = {},
    agy = null,
    ffmpeg = null,
    sseClients = 0,
    sqliteDbPath = '',
    activeSessions = 0,
    nowMs = Date.now(),
  } = {}) {
    const judgeBlocked = Math.max(0, Number(silenceJudgeStats?.actuallyBlocked) || 0);
    const totalTurns = repliedTurns + silentTurns;
    const totalEvaluated = totalTurns + judgeBlocked;
    const replyRatePct = totalEvaluated > 0 ? Math.round((repliedTurns / totalEvaluated) * 100) : null;
    const diveRatePct = replyRatePct !== null ? (100 - replyRatePct) : null;

    const p50Ms = computePercentile(latencies, 50);
    const p95Ms = computePercentile(latencies, 95);
    const avgMs = latencies.length > 0
      ? Math.round(latencies.reduce((acc, v) => acc + v, 0) / latencies.length)
      : 0;

    const mem = process.memoryUsage();
    const toMb = (bytes) => Math.round((bytes / (1024 * 1024)) * 10) / 10;
    const sqliteSizeKb = readSqliteTotalKb(sqliteDbPath);

    const obConnected = Boolean(onebot?.connected);
    const obOnline = onebot?.accountOnline !== false;
    const engineReady = Boolean(agy?.engineReady);
    const activeTurns = Math.max(0, Number(agy?.activeTurns) || 0);
    const sseCount = Math.max(0, Number(sseClients) || 0);
    const judgeMode = String(silenceJudgeStats?.mode || 'shadow');

    const modules = [
      {
        id: 'onebot',
        name: 'OneBot 链路',
        ok: obConnected && obOnline,
        state: !obConnected ? '离线' : (obOnline ? '已连接' : '账号掉线'),
        detail: `${onebot?.mode || 'hybrid'} · 重连 ${onebotReconnects} 次`,
      },
      {
        id: 'engine',
        name: 'AI 推理引擎',
        ok: engineReady,
        state: engineReady ? (activeTurns > 0 ? `思考中(${activeTurns})` : '就绪') : '未就绪',
        detail: `${agy?.backend || 'agy'} · 会话 ${activeSessions}`,
      },
      {
        id: 'memory',
        name: 'SQLite 记忆库',
        ok: sqliteSizeKb > 0 || (sqliteDbPath ? fs.existsSync(sqliteDbPath) : true),
        state: sqliteSizeKb > 0 ? `${sqliteSizeKb} KB` : '待写入',
        detail: 'L0/L1/L2 + WAL',
      },
      {
        id: 'sse',
        name: '实时围观 SSE',
        ok: true,
        state: sseCount > 0 ? `${sseCount} 个连接` : '空闲',
        detail: `同源流 ${sseCount} 路`,
      },
      {
        id: 'silenceJudge',
        name: '旁路沉默判官',
        ok: judgeMode !== 'off',
        state: judgeMode === 'active' ? '正式拦截' : (judgeMode === 'shadow' ? '影子统计' : '已关闭'),
        detail: `省流跳过 ${judgeBlocked} 次`,
      },
      ...(ffmpeg && typeof ffmpeg === 'object' ? [{
        id: 'ffmpeg',
        name: 'FFmpeg 动图抽帧',
        ok: Boolean(ffmpeg.available),
        state: ffmpeg.available ? '已就绪' : '首帧降级(未装ffmpeg)',
        detail: ffmpeg.available
          ? `多帧拼图可用 · ${ffmpeg.path || 'PATH'}`
          : '未安装 ffmpeg，GIF 已自动由内置解码器提取首帧 PNG；安装 ffmpeg 可看多帧网格',
      }] : []),
    ];

    const firstBubbleP50Ms = computePercentile(firstBubbleSamples, 50);
    const totalTurnP50Ms = computePercentile(clientLsTotalSamples, 50) || p50Ms;
    const savedLeadMs = (firstBubbleP50Ms > 0 && totalTurnP50Ms > firstBubbleP50Ms)
      ? (totalTurnP50Ms - firstBubbleP50Ms)
      : 0;

    return {
      uptimeSec: Math.max(0, Math.floor((nowMs - startedAt) / 1000)),
      turns: {
        replied: repliedTurns,
        silent: silentTurns,
        judgeBlocked,
        totalTurns,
        replyRatePct,
        diveRatePct,
        lastTurnAt,
      },
      latency: {
        p50Ms,
        p95Ms,
        avgMs,
        sampleCount: latencies.length,
      },
      clientLsSpeedup: {
        turns: clientLsTurns,
        fastTagTurns,
        streamedFirstBubbleTurns,
        sentenceSplitStreamTurns,
        fsWatchWakeTotal,
        streamHitRatePct: repliedTurns > 0 ? Math.round((streamedFirstBubbleTurns / repliedTurns) * 100) : null,
        fastTagRatePct: totalTurns > 0 ? Math.round((fastTagTurns / totalTurns) * 100) : null,
        savedLeadMs,
        stages: {
          rpcDispatchP50Ms: computePercentile(rpcDispatchSamples, 50),
          rpcDispatchP95Ms: computePercentile(rpcDispatchSamples, 95),
          firstDeltaP50Ms: computePercentile(firstDeltaSamples, 50),
          firstDeltaP95Ms: computePercentile(firstDeltaSamples, 95),
          firstBubbleP50Ms,
          firstBubbleP95Ms: computePercentile(firstBubbleSamples, 95),
          totalTurnP50Ms,
          totalTurnP95Ms: computePercentile(clientLsTotalSamples, 95) || p95Ms,
          sampleCount: Math.max(clientLsTotalSamples.length, firstBubbleSamples.length),
        },
      },
      memory: {
        rssMb: toMb(mem.rss),
        heapUsedMb: toMb(mem.heapUsed),
        heapTotalMb: toMb(mem.heapTotal),
        sqliteSizeKb,
      },
      links: {
        activeSessions,
        sseClients: sseCount,
        onebotReconnects,
      },
      modules,
    };
  }

  return {
    noteOneBotOpen,
    recordTurnOutcome,
    getSnapshot,
  };
}
