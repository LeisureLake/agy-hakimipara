import { ensureClientLsSlimMcpConfigSynced } from './v5/client-session.js';
import { integration, hasClientIntegration, normalizeTurnOptions } from './v5/client-ls-runner-services.js';
export { hasPendingGuidedBubble, shouldDeferArchiveUntilIdle } from './v5/client-ls-runner-services.js';
import { createTurnTiming, openSession, createFresh, readBaseline } from './v5/client-turn-session.js';
import { createOutput, createThinking, createTranscript } from './v5/client-turn-transcript.js';
import { createCadence, createTurnWatcher, readCycle } from './v5/client-turn-poll.js';
import { checkGuards, updateRunning, checkFinal } from './v5/client-turn-guards.js';
import { finalizeTurn } from './v5/client-turn-result.js';
import { fallbackChannel } from './runtime-error-telemetry.js';
import {
  extractConversationId,
  parseAvailableModelsFromError,
  formatClientModelDisplayName,
  resolveCompatibleClientLsModel,
  filterAccessibleClientModels,
  resolveQuotaModelFamily,
  buildFirstTurnSystemEnvelope,
  buildFollowUpEnvelope,
} from './v5/client-models.js';
import { archiveWriter, observePendingSubmit, shouldDeferArchiveUntilIdle } from './client-ls-maintenance.js';
import { performanceOptions } from './turn-performance.js';
/**
 * Antigravity 客户端内置 Language Server 原生会话驱动 (src/client-ls-runner.js)
 *
 * 无需安装外部 `agy` CLI，直接复用正在运行的 Google Antigravity 桌面客户端（兼容 Antigravity 2.0 与 Antigravity IDE）：
 * 1. 独立构建仅使用桌面宿主显式授权的本地连接，普通兼容构建由内置集成管理连接。
 *    通过 GetWorkspaceInfos 校验工作区响应，避免误认其他本地服务；
 * 2. 三级自愈会话创建：优先通过 `ConversationService/CreateConversation`（内置 `unknown model` 自动降级重试与多字段 ID 提取），
 *    若遇旧版客户端未实现 `ConversationService` 或返回空对象，自动无缝回退底层 `StartCascade` + `SendUserCascadeMessage`；
 * 3. 自动将猫猫会话标记 `archived: true` 静默归档，避免刷屏客户端左侧边栏；
 * 4. 双栈实时增量解析：优先读取 `brain/<conversationId>/.system_generated/logs/transcript_full.jsonl`，
 *    无磁盘日志版本自动回退 `GetCascadeTrajectory` 内存轨迹，完整推送思考流、MCP 工具调用与 Token 消耗。
 */
import { uncertainSubmission } from './v5/client-session-support.js';
import { registerCatClientConversation, unregisterCatClientConversation } from './client-ls/conversation-registry.js';
export { registerCatClientConversation, unregisterCatClientConversation };
import {
  resolveGeminiRootDirs,
  UNSUPPORTED_CONV_SERVICE_ADDRS,
  forgetTrajectoryBaseline,
  resolveTranscriptFile,
  readTranscriptEntries,
  readTranscriptState,
  createTranscriptFileWatcher,
  convertTrajectoryStepsToEntries,
  createTrajectoryReader,
  formatCascadeErrorMessage,
  mapCascadeRunStatus,
  detectCascadeWaitingApproval,
} from './client-ls/transcript-and-trajectory.js';
import { probeTranscriptLastPromptTokens, shouldRefreshMcpOnToolError } from './client-ls/conversation-archiver.js';
import { DEFAULT_FIRST_OUTPUT_RETRY_DELAY_MS, isCascadeStillRunningOnEndpoint, waitAbortableRetryDelay } from './client-ls/first-output-stall.js';
import {
  callClientLsRpc,
  discoverClientLanguageServer,
  createTrajectoryProbe,
  bindSandboxRegistrationHandlers,
  fetchClientLsQuotaSummary,
  buildCascadeConfigForModel,
  probeClientLsAvailableModels,
  ensureOnebotMcpReady,
  prewarmClientLsSessionEnv,
  createStandbyClientLsCascade,
  refreshClientLsOnebotMcp,
  probeClientLsSpeedupHealth,
  writeConversationAnnotations,
  setClientConversationArchived,
  archiveClientConversationOnEndpoint,
  archiveClientConversationQuietly,
  pruneRotatedArchiveQuietly,
} from './v5/client-ls-runner-services.js';
import { missingClientLsHost } from './v5/host-rpc.js';
export function getClientLsHostStatus() {
  return hasClientIntegration ? { source: 'builtin', configured: true, hint: '请确认客户端已打开。' } : integration.getClientLsHostStatus();
}
export function reloadClientLsHostFromEnvironment() {
  return hasClientIntegration ? getClientLsHostStatus() : integration.reloadClientLsHostFromEnvironment();
}
export function setClientLsHost(host) {
  if (hasClientIntegration) throw new Error('普通构建由内置客户端集成管理连接。');
  integration.setClientLsHost(host);
}
export {
  resolveGeminiRootDirs,
  resolveTranscriptFile,
  createTranscriptFileWatcher,
  convertTrajectoryStepsToEntries,
  createTrajectoryReader,
  formatCascadeErrorMessage,
  detectCascadeWaitingApproval,
  createTrajectoryProbe,
  callClientLsRpc,
  extractConversationId,
  parseAvailableModelsFromError,
  formatClientModelDisplayName,
  resolveCompatibleClientLsModel,
  filterAccessibleClientModels,
  fetchClientLsQuotaSummary,
  resolveQuotaModelFamily,
  buildCascadeConfigForModel,
  probeClientLsAvailableModels,
  discoverClientLanguageServer,
  ensureOnebotMcpReady,
  prewarmClientLsSessionEnv,
  ensureClientLsSlimMcpConfigSynced,
  createStandbyClientLsCascade,
  refreshClientLsOnebotMcp,
  probeClientLsSpeedupHealth,
  buildFirstTurnSystemEnvelope,
  buildFollowUpEnvelope,
  probeTranscriptLastPromptTokens,
  setClientConversationArchived,
  archiveClientConversationOnEndpoint,
  archiveClientConversationQuietly,
  pruneRotatedArchiveQuietly,
  shouldRefreshMcpOnToolError,
};
bindSandboxRegistrationHandlers({
  registerCatClientConversation,
  unregisterCatClientConversation,
});
// 仅判断是否值得继续只读观察。首泡是否真的可发仍由桥接层按本轮水位、权限和正文校验。
/**
 * 在客户端内置 Language Server 上执行一轮猫猫对话。
 */
export async function executeClientLsTurn(options = {}) {
  if (options.turnState?.aborted) {
    return {
      conversationId: options.conversationId || '',
      model: options.model || 'flash',
      aborted: true,
    };
  }
  const perf = performanceOptions(options.perf);
  if (perf.trialSessions && !perf.trialSessions.includes(options.sessionKey ?? '')) {
    perf.reuseTrajectory = false;
    perf.observeSubmission = false;
    perf.backgroundArchive = false;
  }
  const timeline = options.timeline || {};
  const maxFirstOutputRetries = options.maxFirstOutputStallRetries === 0 ? 0 : 1;
  let firstOutputRetryCount = 0;
  let attemptOptions = options;
  while (true) {
    const archive = archiveWriter(writeConversationAnnotations, {
      merge: perf.archiveMerge,
      timeline,
    });
    try {
      return await runClientTurn({ ...attemptOptions, perf, timeline, archive });
    } catch (caught) {
      const err = caught;
      if (err?.firstOutputStallTripped === true && firstOutputRetryCount < maxFirstOutputRetries && !options.turnState?.aborted) {
        firstOutputRetryCount += 1;
        const stallSec = Math.max(1, Math.round((Number(err.elapsedMs) || 0) / 1000));
        const logFn = typeof options.log === 'function' ? options.log : () => {};
        const configuredDelay = Number(options.firstOutputRetryDelayMs);
        const retryDelayMs = Number.isFinite(configuredDelay) && configuredDelay >= 0 ? configuredDelay : DEFAULT_FIRST_OUTPUT_RETRY_DELAY_MS;
        if (retryDelayMs > 0) {
          await waitAbortableRetryDelay(retryDelayMs, options.turnState);
        }
        if (options.turnState?.aborted) {
          return {
            conversationId: String(err.conversationId || attemptOptions.conversationId || ''),
            model: options.model || 'flash',
            aborted: true,
          };
        }
        const prevConvId = String(err.conversationId || attemptOptions.conversationId || '').trim();
        const requireIdle = shouldDeferArchiveUntilIdle(err.endpoint, options.fetchImpl);
        const stillRunning = prevConvId
          ? await isCascadeStillRunningOnEndpoint(err.endpoint, prevConvId, {
              turnState: options.turnState ?? {},
              callClientLsRpc,
              mapCascadeRunStatus,
              requireIdle,
              unsupportedConvServiceAddrs: UNSUPPORTED_CONV_SERVICE_ADDRS,
              fetchImpl: options.fetchImpl || fetch,
            })
          : false;
        if (options.turnState?.aborted) {
          return { conversationId: prevConvId, model: options.model || 'flash', aborted: true };
        }
        if (!archive.current() || (requireIdle && (stillRunning || !prevConvId))) throw err;
        logFn(`[client-ls] 检测到上游 SSE 零输出假死 (${stallSec}s)，已请求取消并自动重试 (1/1)`);
        if (prevConvId) options.turnState?._canceledConvIds?.delete?.(prevConvId);
        attemptOptions = {
          ...options,
          conversationId: stillRunning ? '' : prevConvId || options.conversationId,
          standbyBootstrap: false,
          standbyCascadeConfig: null,
          _isFirstOutputRetry: true,
        };
        continue;
      }
      throw err;
    } finally {
      if (archive.background) void archive.background.then(archive.release, archive.release);
      else archive.release();
    }
  }
}
export { executeClientLsTurn as runClientLsTurn };
async function sendExisting(input) {
  const {
    turnState,
    session,
    getCachedOnebotMcpServerName,
    standbyBootstrap,
    standbyCascadeConfig,
    buildCascadeConfigForModel,
    model,
    fetchImpl,
    rawEnvelope,
    promptText,
    workspaceDir,
    guidedWake,
    perf,
    metrics,
    timeline,
    homeDir,
    archive,
    submitted,
    callClientLsRpc,
    confirmed,
    rearchiveDeferredAfterStop,
    shouldArchive,
    convTitle,
    effectiveTags,
    log,
    _isFirstOutputRetry,
    archiveClientConversationQuietly,
    stateDir,
  } = input;
  try {
    if (turnState?.aborted) {
      return { conversationId: session.convId, model: session.effectiveModel, aborted: true };
    }
    const activeServerName = getCachedOnebotMcpServerName(session.endpoint.address);
    let sendPayload;
    if (standbyBootstrap) {
      const resolvedStandbyCfg = standbyCascadeConfig
        ? { cascadeConfig: standbyCascadeConfig, resolvedModelId: session.effectiveModel }
        : await buildCascadeConfigForModel(session.endpoint, model, { fetchImpl });
      if (turnState?.aborted) {
        return { conversationId: session.convId, model: session.effectiveModel, aborted: true };
      }
      if (resolvedStandbyCfg?.resolvedModelId) session.effectiveModel = resolvedStandbyCfg.resolvedModelId;
      const standbyText = rawEnvelope
        ? String(promptText ?? '')
        : buildFirstTurnSystemEnvelope(workspaceDir, promptText, {
            onebotServerName: activeServerName,
            guidedWake,
          });
      sendPayload = {
        cascadeId: session.convId,
        items: [{ text: standbyText }],
        ...(resolvedStandbyCfg?.cascadeConfig ? { cascadeConfig: resolvedStandbyCfg.cascadeConfig } : {}),
      };
    } else {
      const followText = rawEnvelope ? String(promptText ?? '') : buildFollowUpEnvelope(promptText, { onebotServerName: activeServerName, guidedWake });
      sendPayload = {
        cascadeId: session.convId,
        items: [{ text: followText }],
      };
    }
    // Sharing a transcript read does not make the waiter the active sender.
    input.bindClientLsCancelHook(session.endpoint, session.convId);
    const stopObservation =
      perf.observeSubmission &&
      !rawEnvelope &&
      !standbyBootstrap &&
      metrics.observationBaseline?.length &&
      metrics.observationBaseline.length === session.baselineCount
        ? observePendingSubmit({
            baseline: metrics.observationBaseline,
            prompt: sendPayload.items[0].text,
            timeline,
            read: () => readTranscriptEntries(session.convId, homeDir),
            watch: () => createTurnWatcher(session.convId, homeDir),
            cancelled: () => turnState?.aborted || !archive.current(),
          })
        : null;
    submitted();
    try {
      await callClientLsRpc(session.endpoint, 'exa.language_server_pb.LanguageServerService/SendUserCascadeMessage', sendPayload, 20_000, fetchImpl);
      confirmed();
      metrics.rpcDispatchedAt = Date.now();
      metrics.turnDispatchedAt = metrics.rpcDispatchedAt;
    } finally {
      stopObservation?.(metrics.rpcDispatchedAt);
    }
    if (!input.lifecycle.current()) return abortedSession(input);
    if (standbyBootstrap) session.usedStandbyCascade = true;
    if (turnState?.aborted) {
      await turnState.cancelClientLs?.();
      await rearchiveDeferredAfterStop();
      return { conversationId: session.convId, model: session.effectiveModel, aborted: true };
    }
    if (!session.deferMidTurnArchive) {
      session.pendingArchivePromise = archive.update(session.endpoint, session.convId, shouldArchive, {
        title: convTitle,
        tags: effectiveTags,
        fetchImpl,
        log,
      });
    }
  } catch (caught) {
    const err = caught;
    if (turnState?.aborted) {
      await rearchiveDeferredAfterStop();
      return { conversationId: session.convId, model: session.effectiveModel, aborted: true };
    }
    if (!input.lifecycle.current()) return abortedSession(input);
    if (uncertainSubmission(session.endpoint, err)) throw err;
    if (_isFirstOutputRetry || err?.status === 404 || /not[_\s-]?found|unknown|does not exist/i.test(String(err?.message || ''))) {
      if (_isFirstOutputRetry && session.convId && shouldArchive && !session.deferMidTurnArchive) {
        void archiveClientConversationQuietly(session.convId, { fetchImpl, homeDir });
      }
      forgetTrajectoryBaseline(session.endpoint.address, session.convId, stateDir || '');
      input.lifecycle.detach();
      session.convId = '';
      session.usedStandbyCascade = false;
      session.usedCachedTrajBaseline = false;
      session.baselineCount = 0;
      session.rawTrajBaselineLen = 0;
      session.maxDiskStepIdx = -1;
    } else {
      await rearchiveDeferredAfterStop();
      throw err;
    }
  }
}
async function waitNext(input) {
  const { thinkingStartByStep, output, needsFirstBubble, basePollMs, session } = input.turn;
  const {
    resolveFastProbeMs,
    inFirstBubbleSprint,
    pollLoopStartedAt,
    getSprintWindowMs,
    configuredProbeMs,
    preTrajInterval,
    fastProbeMs,
    convOut,
    trajOut,
    runState,
    waitingApproval,
    effectivePollMs,
    transcriptWatcher,
  } = input;
  const postFastProbeMs = resolveFastProbeMs();
  const postSprintActive =
    (inFirstBubbleSprint || (thinkingStartByStep.size > 0 && Date.now() - pollLoopStartedAt < getSprintWindowMs())) && configuredProbeMs >= 350;
  const awaitingBubble = postSprintActive && output.usingDiskTranscript && needsFirstBubble();
  const alignProbes =
    awaitingBubble &&
    basePollMs >= 100 &&
    preTrajInterval === fastProbeMs &&
    convOut?.ok &&
    trajOut?.ok &&
    runState === 'RUN_STATE_RUNNING' &&
    !waitingApproval;
  const nextProbeAt = session.lastApprovalProbeAt + postFastProbeMs;
  const nextProbeMs = nextProbeAt - Date.now();
  const sleepMs = alignProbes
    ? Math.max(5, Math.min(postFastProbeMs, nextProbeMs))
    : awaitingBubble && nextProbeMs > 0
      ? Math.min(effectivePollMs, nextProbeMs)
      : effectivePollMs;
  if (!alignProbes) return transcriptWatcher.wait(sleepMs);
  return waitForAlignedProbe(input, nextProbeAt, sleepMs);
}
async function waitForAlignedProbe(input, nextProbeAt, sleepMs) {
  const {
    transcriptWatcher,
    turn: { needsFirstBubble, turnState },
  } = input;
  let wakeKind = await transcriptWatcher.wait(sleepMs);
  // An attach or partial write can wake us before the next trajectory probe.
  // Drain disk immediately without spending another status RPC on an unchanged turn.
  while (wakeKind === 'fs_event' && Date.now() < nextProbeAt && input.turn.lifecycle.active()) {
    await consumeWake(input.turn, wakeKind);
    if (!needsFirstBubble() || !input.turn.lifecycle.active()) return 'consumed';
    wakeKind = await transcriptWatcher.wait(Math.max(5, nextProbeAt - Date.now()));
  }
  if (wakeKind === 'timeout' && !turnState?.aborted && Date.now() < nextProbeAt) {
    wakeKind = await transcriptWatcher.wait(5);
  }
  return wakeKind;
}
// 文件唤醒和定时轮询只读同一份快照，消费后再记录有效唤醒。
async function consumeWake(input, wakeKind) {
  const consumeAvailableSteps = await input.prepareAvailableSteps(wakeKind === 'fs_event');
  if (!input.lifecycle.active()) return;
  let { fsWatchWakes } = input.metrics;
  if (wakeKind === 'fs_event') {
    fsWatchWakes += 1;
    consumeAvailableSteps();
    input.metrics.fsWatchWakes = fsWatchWakes;
  } else {
    consumeAvailableSteps();
  }
}
async function waitForImageCallback(input) {
  const { turn, transcriptWatcher, effectivePollMs } = input;
  const { output, effAsyncImageGraceMs, log, absoluteMaxDeadline } = turn;
  if (!output.invokedAsyncImageSubagent || output.sentGeneratedImageInTurn || output.asyncImageSubagentWoke) return false;
  const now = Date.now();
  const deadline = (output.asyncImageWaitStartedAt || now) + effAsyncImageGraceMs;
  if (now >= deadline) return false;
  if (!output.waitingForAsyncImageSubagent) {
    output.waitingForAsyncImageSubagent = true;
    log('[client-ls] 本轮已派发异步 image-generator 子代理且尚未发图，保持监听等待成图回调并继续发送…');
    output.idleDeadline = Math.min(absoluteMaxDeadline, Math.max(output.idleDeadline, deadline));
  }
  await transcriptWatcher.wait(effectivePollMs);
  return true;
}
async function runPollLoop(input) {
  const {
    createTrajectoryProbe,
    session,
    fetchImpl,
    perf,
    homeDir,
    turnState,
    metrics,
    output,
    absoluteMaxDeadline,
    baseTimeoutMs,
    consumeAvailableSteps,
    basePollMs,
  } = input;
  const probe = createTrajectoryProbe(session.endpoint, session.convId, fetchImpl, perf.reuseTrajectory);
  const transcriptWatcher = createTurnWatcher(session.convId, homeDir);
  const pollLoopStartedAt = Date.now();
  let lastKnownRunState = '';
  let wakeKind = 'initial';
  try {
    while (input.lifecycle.active()) {
      metrics.pollTicks += 1;
      if (Date.now() > output.idleDeadline || Date.now() > absoluteMaxDeadline) {
        if (turnState?.cancelClientLs) await turnState.cancelClientLs();
        const timeoutErr = new Error(`客户端会话回合无响应超时 (${Math.ceil(baseTimeoutMs / 1000)}s)`);
        timeoutErr.timedOut = true;
        throw timeoutErr;
      }
      if (wakeKind !== 'consumed') await consumeWake(input, wakeKind);
      if (!input.lifecycle.active()) break;
      const cycle = { turn: input, probe, transcriptWatcher, pollLoopStartedAt, ...createCadence(input, pollLoopStartedAt, lastKnownRunState) };
      const sample = await readCycle(cycle);
      if (!sample || !input.lifecycle.active()) break;
      const result = { ...cycle, ...sample };
      const { runState, latestTrajSteps } = sample;
      if (runState) lastKnownRunState = runState;
      const waitingOnApproval = await checkGuards(result);
      if (!input.lifecycle.active()) break;
      if (runState === 'RUN_STATE_RUNNING' || waitingOnApproval) {
        updateRunning(result);
      } else if (runState === 'RUN_STATE_IDLE') {
        if (output.sawRunningOrNewStep) {
          await consumeAvailableSteps(latestTrajSteps, true);
          if (!input.lifecycle.active()) break;
          if (!output.sawPlannerSuccess) {
            await transcriptWatcher.wait(Math.min(35, basePollMs));
            if (!input.lifecycle.active()) break;
            await consumeAvailableSteps(latestTrajSteps, true);
            if (!input.lifecycle.active()) break;
          }
          if (await waitForImageCallback(result)) continue;
          break;
        }
        output.idlePollsAfterNewUserInput += 1;
        const progressed = await consumeAvailableSteps(latestTrajSteps, true);
        if (progressed || output.idlePollsAfterNewUserInput >= 6) {
          break;
        }
      }
      wakeKind = await waitNext(result);
    }
    await checkFinal(input);
  } finally {
    output.trajectoryReuseHits += probe.hits;
    probe.close();
    metrics.transcriptWatchErrors += transcriptWatcher.errorCount;
    transcriptWatcher.close();
  }
}
async function pollWithRetry(input) {
  const {
    rearchiveDeferredAfterStop,
    turnState,
    output,
    buildCascadeConfigForModel,
    session,
    model,
    fetchImpl,
    log,
    homeDir,
    callClientLsRpc,
    getCachedOnebotMcpServerName,
    rawEnvelope,
    promptText,
    workspaceDir,
    guidedWake,
    submitted,
    confirmed,
    metrics,
    archive,
    shouldArchive,
    convTitle,
    effectiveTags,
  } = input;
  try {
    await runPollLoop(input);
  } catch (pollErr) {
    await rearchiveDeferredAfterStop();
    throw pollErr;
  }
  if (
    input.lifecycle.active() &&
    !output.sawPlannerSuccess &&
    !output.retriedDefaultModel &&
    /plan model not specified|unknown model key/i.test(output.lastSystemError)
  ) {
    output.retriedDefaultModel = true;
    const defaultCfg = await buildCascadeConfigForModel(session.endpoint, model, {
      preferDefault: true,
      fetchImpl,
    });
    if (turnState?.aborted) {
      await turnState.cancelClientLs?.();
      await rearchiveDeferredAfterStop();
      return { conversationId: session.convId, model: session.effectiveModel, aborted: true };
    }
    if (!input.lifecycle.active()) return abortedSession(input);
    if (defaultCfg?.cascadeConfig) {
      log(`[client-ls] 检测到模型执行器错误 (${output.lastSystemError})，自动切换客户端默认保底模型重试…`);
      output.lastSystemError = '';
      output.sawRunningOrNewStep = false;
      output.idlePollsAfterNewUserInput = 0;
      const disk = await readTranscriptState(session.convId, homeDir, () => !input.lifecycle.active());
      if (!input.lifecycle.active()) return abortedSession(input);
      session.baselineCount = disk?.entries.length ?? 0;
      output.processedIdx = session.baselineCount;
      output.inFlightMinStepIdx = Math.max(session.rawTrajBaselineLen, session.baselineCount);
      try {
        const retryTraj = await callClientLsRpc(
          session.endpoint,
          'exa.language_server_pb.LanguageServerService/GetCascadeTrajectory',
          { cascadeId: session.convId },
          4000,
          fetchImpl,
        );
        const retrySteps = retryTraj?.trajectory?.steps;
        if (Array.isArray(retrySteps)) {
          session.rawTrajBaselineLen = retrySteps.length;
          output.trajectoryReader = createTrajectoryReader(session.rawTrajBaselineLen);
          output.inFlightMinStepIdx = Math.max(output.inFlightMinStepIdx, session.rawTrajBaselineLen);
        }
      } catch (cause) {
        fallbackChannel.publish('client-ls-runner:fallback:runClientTurn.callClientLsRpc', cause);
      }
      if (!input.lifecycle.current()) return abortedSession(input);
      const retryServerName = getCachedOnebotMcpServerName(session.endpoint.address);
      const retryText = rawEnvelope
        ? String(promptText ?? '')
        : session.wasCreatedFresh
          ? buildFirstTurnSystemEnvelope(workspaceDir, promptText, {
              onebotServerName: retryServerName,
              guidedWake,
            })
          : buildFollowUpEnvelope(promptText, { onebotServerName: retryServerName, guidedWake });
      if (turnState?.aborted) {
        await turnState.cancelClientLs?.();
        await rearchiveDeferredAfterStop();
        return { conversationId: session.convId, model: session.effectiveModel, aborted: true };
      }
      submitted();
      try {
        await callClientLsRpc(
          session.endpoint,
          'exa.language_server_pb.LanguageServerService/SendUserCascadeMessage',
          {
            cascadeId: session.convId,
            items: [{ text: retryText }],
            cascadeConfig: defaultCfg.cascadeConfig,
          },
          20_000,
          fetchImpl,
        );
      } catch (retrySendErr) {
        await rearchiveDeferredAfterStop();
        throw retrySendErr;
      }
      confirmed();
      if (!input.lifecycle.current()) return abortedSession(input);
      metrics.turnDispatchedAt = Date.now();
      if (!session.deferMidTurnArchive) {
        session.pendingArchivePromise = archive.update(session.endpoint, session.convId, shouldArchive, {
          title: session.freshTitle || convTitle,
          tags: effectiveTags,
          fetchImpl,
          log,
        });
      }
      try {
        await runPollLoop(input);
      } catch (retryPollErr) {
        await rearchiveDeferredAfterStop();
        throw retryPollErr;
      }
    }
  }
}
async function runClientTurn(opts) {
  const { pollIntervalMs = 130 } = opts;
  const timing = createTurnTiming(normalizeTurnOptions(opts, pollIntervalMs));
  const { endpointOverride, discoverClientLanguageServer, fetchImpl, homeDir, turnState, existingConvId, model, hasClientIntegration } = timing;
  let candidate = endpointOverride && endpointOverride.address ? endpointOverride : await discoverClientLanguageServer({ force: false, fetchImpl, homeDir });
  if (!candidate && !turnState?.aborted) {
    candidate = await discoverClientLanguageServer({ force: true, fetchImpl, homeDir });
  }
  if (turnState?.aborted) {
    return { conversationId: existingConvId || '', model: model || 'flash', aborted: true };
  }
  if (!candidate) {
    if (!hasClientIntegration) throw missingClientLsHost();
    throw new Error('未检测到运行中的 Google Antigravity 客户端（请保持客户端窗口开启，或安装 agy CLI 切换为 CLI 模式）');
  }
  const input = openSession(timing, candidate);
  try {
    return await executeSession(input);
  } catch (cause) {
    if (!input.lifecycle.current()) return abortedSession(input);
    throw cause;
  } finally {
    input.lifecycle.close();
  }
}
function abortedSession({ session }) {
  return { conversationId: session.convId, model: session.effectiveModel, aborted: true };
}
async function executeSession(input) {
  const { session, onInit, reportConversationIdOnce, bindClientLsCancelHook } = input;
  if (session.convId) {
    const early = await readBaseline(input);
    if (early) return early;
    const sent = await sendExisting(input);
    if (sent) return sent;
  }
  if (!session.convId) {
    const early = await createFresh(input);
    if (early) return early;
  } else {
    reportConversationIdOnce(session.convId);
  }
  if (!input.lifecycle.current()) return abortedSession(input);
  onInit?.({ conversationId: session.convId, model: session.effectiveModel });
  bindClientLsCancelHook(session.endpoint, session.convId);
  const turn = createTranscript(createThinking(createOutput(input)));
  const retry = await pollWithRetry(turn);
  if (retry) return retry;
  if (!input.lifecycle.current()) return abortedSession(input);
  const result = await finalizeTurn(turn);
  if (input.lifecycle.active()) return result;
  // The caller still owns the timings of its canceled poll, but never its partial reply.
  const canceled = abortedSession(input);
  if (input.lifecycle.current()) canceled.timings = result.timings;
  return canceled;
}
