import { runtimeResources } from './v5-resource-scope.js';
/**
 * Bridge 辅助推理联动、弹性上下文轮转、B 站漫游封面与控制台鉴权护栏装配层 (src/bridge/aux-runtime-wiring.js)
 *
 * 从 src/bridge.js 抽离高内聚辅助装配胶水，降低主入口体积并支持 semanticAux 自动复用 agy.externalApi 凭据。
 */
import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DEFAULT_AGY_MODEL, executeAgyCliPrintTurn, resolveAgyBinary, resolveEffectiveContextGuard, validateSafeAgyBinaryPath } from '../agy-client.js';
import { archiveClientConversationQuietly, discoverClientLanguageServer, executeClientLsTurn } from '../client-ls-runner.js';
import { executeExternalChatTurn, isExternalChatBackendMode, isExternalProviderConfigured, normalizeExternalApiConfig } from '../external-chat-backend.js';
import { createSemanticAuxClient } from '../semantic-backend.js';
import { createElasticRolloverManager } from '../v5/turn-rollover.js';
import { createDecisionTraceStore } from '../decision-trace.js';
import { createConfigSnapshotManager } from '../config-snapshots.js';
import { registerConfigSnapshotHook } from './bootstrap-fs-and-lock.js';
/**
 * 解析 semanticAux 实际生效配置：
 * 当用户未单独给 semanticAux 填写 apiKey，但已在主聊天配置了 agy.externalApi 时，
 * 自动复用主聊天的 OpenAI 兼容端点/密钥（或回落至 antigravityChatFn 走 Gemini 官方 API），免去重复填两遍密钥。
 */
export function resolveEffectiveSemanticAuxConfig(cfg = {}, extCfgRaw = null) {
  const sem = cfg?.semanticAux && typeof cfg.semanticAux === 'object' ? cfg.semanticAux : {};
  if (sem.apiKey && String(sem.apiKey).trim()) {
    return sem;
  }
  const rawExt =
    extCfgRaw && typeof extCfgRaw === 'object' ? extCfgRaw : cfg?.agy?.externalApi && typeof cfg.agy.externalApi === 'object' ? cfg.agy.externalApi : {};
  const ext = normalizeExternalApiConfig(rawExt);
  const openaiOk = isExternalProviderConfigured(ext, 'openai-compat');
  const geminiOk = isExternalProviderConfigured(ext, 'gemini-api');
  const backendMode = String(cfg?.agy?.backendMode || cfg?.agy?.mode || 'auto')
    .trim()
    .toLowerCase();
  const oaKey = String(ext.openaiApiKey || '');
  if (sem.chatProvider === 'openai-compat') {
    if (openaiOk) {
      return {
        ...sem,
        baseUrl: sem.baseUrl || ext.openaiBaseUrl,
        apiKey: oaKey,
        chatModel: sem.chatModel || ext.openaiModel || 'gpt-4o-mini',
      };
    }
    if (geminiOk) {
      return {
        ...sem,
        chatProvider: 'antigravity',
      };
    }
  } else if (backendMode === 'openai-compat' && openaiOk) {
    return {
      ...sem,
      chatProvider: sem.chatProvider || 'openai-compat',
      baseUrl: sem.baseUrl || ext.openaiBaseUrl,
      apiKey: oaKey,
      chatModel: sem.chatModel || ext.openaiModel || 'gpt-4o-mini',
    };
  }
  return sem;
}
export function createSemanticAndRolloverRuntime(ports) {
  const {
    ROOT,
    STATE_DIR,
    getCfg,
    getApi,
    getState,
    getIsAgyBackend,
    runtimeDb,
    slowWorkerPool,
    compressPrivateSessionSummaryV2,
    resolveSessionRole,
    getSelfDisplayName,
    sanitizeUntrustedText,
    truncateText,
    log,
  } = ports;
  runtimeResources().register('storage', runtimeDb, () => runtimeDb.close());
  runtimeResources().register('workers', slowWorkerPool, () => slowWorkerPool.close());
  const SEMANTIC_AUX_WS_DIR = path.join(STATE_DIR, 'semantic-aux-workspace');
  try {
    fs.mkdirSync(SEMANTIC_AUX_WS_DIR, { recursive: true });
  } catch (cause) {
    fallbackChannel.publish('bridge.aux-runtime-wiring:write:createSemanticAndRolloverRuntime.mkdirSync', cause);
  }
  // 初始化控制台运维中心共享设施：决策追踪环形缓冲 & config.json 自动快照回滚器
  const decisionTrace = createDecisionTraceStore({ maxEntries: 120 });
  const configSnapshots = createConfigSnapshotManager({
    dataDir: ROOT,
    stateDir: STATE_DIR,
    maxSnapshots: 5,
    log,
  });
  registerConfigSnapshotHook(path.join(ROOT, 'config.json'), configSnapshots.captureBeforeWrite);
  globalThis.__hakimiDecisionTrace = decisionTrace;
  globalThis.__hakimiConfigSnapshots = configSnapshots;
  const { semanticAux, hasActiveSemanticAuxTurns } = createSemanticService(ports, SEMANTIC_AUX_WS_DIR);
  const cfgInit = getCfg();
  const elasticRollover = createElasticRolloverManager({
    defaultPreWashLeadTurns: Number(cfgInit.agy?.contextGuard?.preWashLeadTurns) || 4,
    maxActiveGroupPool: Number(cfgInit.agy?.contextGuard?.maxActiveGroupPool) || 5,
    summarizeFn: async (targetKey, stObj) => {
      const cfg = getCfg();
      const guard = resolveEffectiveContextGuard(cfg.agy?.contextGuard, targetKey);
      if (guard.isPrivateOverride) return compressPrivateSessionSummaryV2(targetKey, stObj, guard);
      if (!cfg.semanticAux?.enabled || typeof semanticAux?.chatJson !== 'function') return '';
      const unreadSeqs = new Set((Array.isArray(stObj?.unread) ? stObj.unread : []).map((u) => u?.seq).filter(Boolean));
      const readHist = (Array.isArray(stObj?.recentMessages) ? stObj.recentMessages : []).filter((m) => m && !unreadSeqs.has(m.seq)).slice(-28);
      if (readHist.length < 4) return '';
      const selfRoleName =
        String(
          (typeof resolveSessionRole === 'function' ? resolveSessionRole(targetKey) : '') ||
            (typeof getSelfDisplayName === 'function' ? getSelfDisplayName() : '') ||
            '当前角色',
        )
          .trim()
          .slice(0, 24) || '当前角色';
      const ownerTag = String(cfg?.ownerTitle || '').trim() || '管理员';
      const lines = readHist
        .map((m) => {
          const who = m.isSelf ? selfRoleName : m.isOwner ? ownerTag : sanitizeUntrustedText(m.sender || '群友');
          const txt = truncateText(sanitizeUntrustedText(String(m.plain || m.text || '')), 140);
          return txt ? `${who}: ${txt}` : '';
        })
        .filter(Boolean);
      if (lines.length < 4) return '';
      const res = await semanticAux.chatJson({
        systemPrompt: `你是群聊/私聊高密度接力摘要助手。请将下方对话浓缩为 220 字以内的中文接力摘要，输出 JSON：{"summary":"重点保留当前未完结话题、活跃发言人、双方约定与${selfRoleName}刚才的态度"}。严禁编造事实。`,
        userPrompt: `会话: ${targetKey}\n近期对话:\n${lines.join('\n')}`,
        timeoutMs: 3500,
      });
      return String(res?.summary || '').trim();
    },
    onEvictGroup: (evictedKey) => {
      const state = getState();
      const api = getApi();
      const sid = state?.sessions?.[evictedKey];
      if (sid && getIsAgyBackend()) {
        try {
          api._closeWarmProcess?.(sid);
        } catch (cause) {
          fallbackChannel.publish('bridge.aux-runtime-wiring:fallback:onEvictGroup._closeWarmProcess', cause);
        }
      }
    },
    log,
  });
  return {
    semanticAux,
    elasticRollover,
    decisionTrace,
    configSnapshots,
    hasActiveSemanticAuxTurns,
  };
}
// 探测与实际启动使用同一个路径。裸命令查 PATH，相对路径以子进程的工作目录为准。
async function availableCliPath(bin, SEMANTIC_AUX_WS_DIR) {
  const check = validateSafeAgyBinaryPath(bin);
  if (!check.ok || !check.value) return '';
  const command = check.value;
  const dirs = path.basename(command) === command ? (process.env.PATH ?? (process.platform === 'win32' ? '' : '/usr/bin:/bin')).split(path.delimiter) : [''];
  // spawn 不经过 shell，Windows 的裸命令对应 .exe，不能直接运行 .cmd。
  const name = process.platform === 'win32' && !path.extname(command) ? command + '.exe' : command;
  if (process.platform === 'win32' && !/\.exe$/i.test(name)) return '';
  for (const dir of dirs) {
    const file = path.resolve(SEMANTIC_AUX_WS_DIR, dir.replace(/^"(.*)"$/, '$1'), name);
    if (!validateSafeAgyBinaryPath(file).ok) continue;
    try {
      await fs.promises.access(file, fs.constants.X_OK);
      if ((await fs.promises.stat(file)).isFile()) return file;
    } catch (cause) {
      /* 继续查找 PATH 中的下一项 */
      fallbackChannel.publish('bridge.aux-runtime-wiring:lookup:availableCliPath.access', cause);
    }
  }
  return '';
}
// Persist aggregates only. Coalesce bursts into one pending rewrite; never buffer prompts or credentials.
export function createSemanticTraceWriter(directory) {
  const file = path.join(directory, 'semantic-aux-traces.jsonl');
  const history = [];
  let dirty = false;
  let pending;
  async function flush() {
    while (dirty) {
      dirty = false;
      const tmp = file + '.' + crypto.randomUUID() + '.tmp';
      try {
        await fs.promises.mkdir(directory, { recursive: true });
        await fs.promises.writeFile(tmp, history.join('\n') + '\n', { flag: 'wx', mode: 0o600 });
        await fs.promises.rename(tmp, file);
      } catch (error) {
        fallbackChannel.publish('memory.trace.write', error);
        await fs.promises.rm(tmp, { force: true }).catch((cause) => fallbackChannel.publish('memory.trace.cleanup', cause));
      }
    }
    pending = undefined;
  }
  return (row) => {
    history.push(
      JSON.stringify({
        ts: Date.now(),
        taskKind: row.taskKind === 'member_consolidate' ? 'member_consolidate' : 'sleep_consolidation',
        backend: row.backend === 'antigravity' ? 'antigravity' : 'openai-compatible',
        fallback: !!row.fallbackFrom,
        ok: row.ok === true,
        latencyMs: Number(row.latencyMs),
      }),
    );
    if (history.length > 80) history.shift();
    dirty = true;
    return (pending ??= flush());
  };
}
function defaultSemanticModel(model) {
  return model || DEFAULT_AGY_MODEL;
}
function createSemanticService(ports, SEMANTIC_AUX_WS_DIR) {
  const { ROOT, STATE_DIR, getCfg, getApi, proxyAwareFetch, log } = ports;
  let activeSemanticAuxTurns = 0;
  const semanticAux = createSemanticAuxClient({
    onTrace: createSemanticTraceWriter(STATE_DIR),
    getConfig: () => {
      const cfg = getCfg();
      const api = getApi();
      const rawExt = api?.getExternalApiConfig?.({ maskSecret: false }) || cfg?.agy?.externalApi;
      return resolveEffectiveSemanticAuxConfig(cfg, rawExt);
    },
    antigravityReadyFn: async ({ force }) => {
      const cfg = getCfg();
      const api = getApi();
      const mode = String(cfg.agy?.backendMode || 'auto').toLowerCase();
      if (mode === 'codex-cli') return Boolean(api?.codexChat?.status.ready);
      if (isExternalChatBackendMode(mode)) {
        return isExternalProviderConfigured(api?.getExternalApiConfig?.({ maskSecret: false }), mode);
      }
      if (mode !== 'client-ls' && (await availableCliPath(resolveAgyBinary(cfg.agy?.binaryPath || '', { dataDir: ROOT }), SEMANTIC_AUX_WS_DIR))) return true;
      if (mode === 'agy-cli') return false;
      if (mode !== 'client-ls' && api?.getFallbackExternalBackend?.()) return true;
      if (typeof api?.refreshClientLsStatus === 'function') {
        return (await api.refreshClientLsStatus({ force }))?.connected === true;
      }
      return Boolean(await discoverClientLanguageServer({ force }));
    },
    antigravityChatFn: async ({ model, prompt, timeoutMs, memoryOnly }) => {
      const cfg = getCfg();
      const api = getApi();
      activeSemanticAuxTurns += 1;
      try {
        const targetModel = model || defaultSemanticModel(cfg.agy?.model);
        const backendMode = String(cfg.agy?.backendMode || 'auto').toLowerCase();
        if (!memoryOnly && backendMode === 'codex-cli') {
          return await api.codexChat.run({
            model: api.codex.model, effort: api.codex.effort, auxiliary: true,
            sessionKey: 'semantic-aux', promptText: String(prompt || ''), timeoutMs: timeoutMs || 45000,
          });
        }
        const cliBin = resolveAgyBinary(cfg.agy?.binaryPath || '', { dataDir: ROOT });
        const runCliFallback = async (binaryPath) => {
          try {
            await api?.releaseIdleWarmForPrintTurn?.();
          } catch (cause) {
            fallbackChannel.publish('bridge.aux-runtime-wiring:cleanup:runCliFallback.releaseIdleWarmForPrintTurn', cause);
          }
          return executeAgyCliPrintTurn({
            binaryPath,
            dataDir: ROOT,
            workspaceDir: SEMANTIC_AUX_WS_DIR,
            botAgyHome: cfg.agy?.botAgyHome || process.env.BOT_AGY_HOME || '',
            model: targetModel,
            effort: cfg.agy?.effort || 'low',
            promptText: prompt,
            timeoutMs: timeoutMs || 45_000,
          });
        };
        const runClientLs = async () => {
          let convId = '';
          let settledCleanly = false;
          const rawPrompt = String(prompt ?? '');
          const sandboxPrompt = rawPrompt.startsWith('<!-- qq-cat-sandbox -->') ? rawPrompt : `<!-- qq-cat-sandbox -->\n${rawPrompt}`;
          try {
            const res = await executeClientLsTurn({
              workspaceDir: SEMANTIC_AUX_WS_DIR,
              stateDir: STATE_DIR,
              sessionKey: 'semantic-aux',
              deleteCompletedSemanticTurn: cfg.semanticAux?.deleteCompletedSemanticTurn === true,
              model: targetModel,
              promptText: sandboxPrompt,
              rawEnvelope: true,
              registerSandbox: true,
              customTags: ['qq-cat', 'semantic-aux'],
              timeoutMs: timeoutMs || 45_000,
              log: () => {},
              onConversationId: (id) => {
                convId = id;
              },
            });
            convId = res?.conversationId || convId;
            settledCleanly = true;
            return res;
          } finally {
            if (convId && !settledCleanly) {
              void archiveClientConversationQuietly(convId, { tags: ['qq-cat', 'semantic-aux'] }).catch((cause) =>
                fallbackChannel.publish('bridge.aux-runtime-wiring:fallback:runClientLs.archiveClientConversationQuietly', cause),
              );
            }
          }
        };
        const runExt = (prov, isFb = false) =>
          executeExternalChatTurn({
            provider: prov,
            extCfg: api.getExternalApiConfig({ maskSecret: false }),
            isQuotaFallback: isFb,
            promptText: prompt,
            workspaceDir: SEMANTIC_AUX_WS_DIR,
            stateDir: STATE_DIR,
            timeoutMs: timeoutMs || 45_000,
            fetchImpl: proxyAwareFetch,
          });
        await fs.promises.mkdir(SEMANTIC_AUX_WS_DIR, { recursive: true }).catch((cause) => {
          fallbackChannel.publish('bridge.aux-runtime-wiring:write:antigravityChatFn.mkdir', cause);
        });
        if (!memoryOnly && isExternalChatBackendMode(backendMode)) return await runExt(backendMode, false);
        if (backendMode === 'agy-cli') return await runCliFallback((await availableCliPath(cliBin, SEMANTIC_AUX_WS_DIR)) || cliBin);
        if (backendMode === 'client-ls') return await runClientLs();
        try {
          return await runClientLs();
        } catch (lsErr) {
          const available = await availableCliPath(cliBin, SEMANTIC_AUX_WS_DIR);
          if (available) {
            log(`[semantic-aux] 客户端 LS 不可用 (${lsErr?.message ?? lsErr})，自动回退 agy --print 单轮执行`);
            return await runCliFallback(available);
          }
          const fbExt = api?.getFallbackExternalBackend?.();
          if (!memoryOnly && fbExt) return await runExt(fbExt, true);
          throw lsErr;
        }
      } finally {
        activeSemanticAuxTurns = Math.max(0, activeSemanticAuxTurns - 1);
      }
    },
    log,
  });
  return { semanticAux, hasActiveSemanticAuxTurns: () => activeSemanticAuxTurns > 0 };
}
export function createBiliRoamCoverRuntime({ biliRuntime, canonicalV2Key, parsePlatformKey, sendChainFor, rememberSendChain, getSendWebImageV2, log }) {
  function roamCoverKeyVariants(key) {
    const raw = String(key || '').trim();
    if (!raw) return [];
    const out = new Set([raw]);
    const canon = canonicalV2Key(raw);
    if (canon) out.add(canon);
    const parsed = parsePlatformKey(raw);
    if (parsed && (!parsed.platform || parsed.platform === 'qq')) {
      out.add(parsed.bareKey);
      out.add(`qq:${parsed.bareKey}`);
    }
    return [...out];
  }
  function clearPendingRoamCoverByKey(key) {
    const map = biliRuntime.pendingRoamCovers;
    if (!(map instanceof Map) || !key) return;
    for (const k of roamCoverKeyVariants(key)) map.delete(k);
  }
  function queuePendingRoamCoverIfAny(key) {
    const map = biliRuntime.pendingRoamCovers;
    if (!(map instanceof Map) || map.size === 0 || !key) return;
    const rawKey = String(key).trim();
    const variants = roamCoverKeyVariants(rawKey);
    let entry = null;
    for (const k of variants) {
      if (map.has(k)) {
        entry = entry || map.get(k);
        map.delete(k);
      }
    }
    if (!entry) return;
    if (entry.expiresAt > 0 && Date.now() > entry.expiresAt) return;
    if (!entry.imageUrl) return;
    const sendWebImageV2 = getSendWebImageV2();
    const coverChain = sendChainFor(rawKey)
      .then(async () => {
        await sendWebImageV2(rawKey, {
          imageUrl: entry.imageUrl,
          inlineOnCurrentChain: true,
          customDelayMs: 0,
          fromPendingRoamCover: true,
        });
        log(`[bili-roam-cover] 猫猫开口分享 ${entry.bvid || ''}，已随首条发言先行发出封面图 (${rawKey})`);
      })
      .catch((covErr) => {
        log(`[bili-roam-cover] 向 ${rawKey} 附带 B 站封面图失败（不影响文字分享）：${covErr?.message ?? covErr}`);
      });
    rememberSendChain(rawKey, coverChain);
  }
  return {
    roamCoverKeyVariants,
    clearPendingRoamCoverByKey,
    queuePendingRoamCoverIfAny,
  };
}
const adminOnlyV2Paths = [
  '/api/socialV2/config',
  '/api/socialV2/session-hints',
  '/api/socialV2/session-wake',
  '/api/socialV2/custom-preset',
  '/api/socialV2/activity',
  '/api/socialV2/reset',
  '/api/socialV2/states',
  '/api/socialV2/wake',
  '/api/socialV2/wake-quota-reset',
  '/api/socialV2/initial-prompt',
  '/api/permissions',
  '/api/silence-judge',
  '/api/small-model-hub',
];
export const ADMIN_ONLY_V2_PATHS = Object.freeze(adminOnlyV2Paths);
export const TOKENLESS_AGENT_ALLOWED_PREFIXES = Object.freeze([
  '/api/send/',
  '/api/images/',
  '/api/bili/agent/',
  '/api/douyin/agent/',
  '/api/qzone/agent/',
  '/api/ncm/agent/',
  '/api/music/agent/listen',
  '/api/music/agent/search',
  '/api/shared-memory/desktop/',
  '/api/remote-task/agent/',
]);
export function createConsoleAuthAndTurnGuards({
  findSocialV2StateReadOnly,
  reverse,
  getState,
  hasActiveSemanticAuxTurns,
  v2TurnStartAt,
  learnerCollectors,
  biliRuntime,
  isOwnerChatSessionKey,
  isOwnerBiliSessionKey,
}) {
  const tokenEq = (a, b) => {
    if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
    const x = Buffer.from(a, 'utf8');
    const y = Buffer.from(b, 'utf8');
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };
  const agentTokenOk = (key, token) => {
    const st = findSocialV2StateReadOnly(key);
    return !!st && !!st.agentToken && tokenEq(token, st.agentToken);
  };
  const resolveKeyBySessionId = (sid) => {
    if (!sid) return '';
    const hit = reverse.get(sid);
    if (hit) return hit;
    const state = getState();
    for (const [k, sVal] of Object.entries(state?.sessions || {})) {
      if (sVal === sid) return k;
    }
    return '';
  };
  const hasActiveNonOwnerCatTurn = () => {
    const now = Date.now();
    const activeSemanticAuxTurns = Number(hasActiveSemanticAuxTurns());
    if (activeSemanticAuxTurns > 0) return true;
    for (const sid of v2TurnStartAt.keys()) {
      const k = resolveKeyBySessionId(sid);
      if (!k || !isOwnerChatSessionKey(k)) return true;
    }
    for (const sid of learnerCollectors.keys()) {
      if (!isOwnerBiliSessionKey(sid)) return true;
    }
    for (const [sid, val] of biliRuntime.activeTurns.entries()) {
      const count = typeof val === 'object' ? Number(val?.count) || 0 : val ? 1 : 0;
      const ts = typeof val === 'object' ? Number(val?.updatedAt) || 0 : Number(val);
      if (count > 0 && ts > 0 && now - ts < 15 * 60_000 && !isOwnerBiliSessionKey(sid)) return true;
    }
    return false;
  };
  return {
    tokenEq,
    agentTokenOk,
    resolveKeyBySessionId,
    hasActiveNonOwnerCatTurn,
  };
}
