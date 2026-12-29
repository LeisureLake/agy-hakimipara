/**
 * Bridge 辅助推理联动、弹性上下文轮转、B 站漫游封面与控制台鉴权护栏装配层 (src/bridge/aux-runtime-wiring.js)
 *
 * 从 src/bridge.js 抽离高内聚辅助装配胶水，降低主入口体积并支持 semanticAux 自动复用 agy.externalApi 凭据。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  DEFAULT_AGY_MODEL,
  executeAgyCliPrintTurn,
  resolveAgyBinary,
  resolveEffectiveContextGuard,
  validateSafeAgyBinaryPath,
} from '../agy-client.js';
import {
  archiveClientConversationQuietly,
  discoverClientLanguageServer,
  executeClientLsTurn,
} from '../client-ls-runner.js';
import {
  executeExternalChatTurn,
  isExternalChatBackendMode,
  isExternalProviderConfigured,
  normalizeExternalApiConfig,
} from '../external-chat-backend.js';
import { createSemanticAuxClient } from '../semantic-backend.js';
import { safeModelLabel } from '../sensitive.js';
import { createElasticRolloverManager } from '../v2-hybrid-speedup.js';
import { createDecisionTraceStore } from '../decision-trace.js';
import { createConfigSnapshotManager } from '../config-snapshots.js';
import { registerConfigSnapshotHook } from './bootstrap-fs-and-lock.js';

/**
 * 解析 semanticAux 实际生效配置：
 * 当用户未单独给 semanticAux 填写 apiKey，但已在主聊天配置了 agy.externalApi 时，
 * 自动复用主聊天的 OpenAI 兼容端点/密钥（或回落至 antigravityChatFn 走 Gemini 官方 API），免去重复填两遍密钥。
 */
export function resolveEffectiveSemanticAuxConfig(cfg = {}, extCfgRaw = null) {
  const sem = (cfg?.semanticAux && typeof cfg.semanticAux === 'object') ? cfg.semanticAux : {};
  if (sem.apiKey && String(sem.apiKey).trim()) {
    return sem;
  }
  const rawExt = (extCfgRaw && typeof extCfgRaw === 'object')
    ? extCfgRaw
    : (cfg?.agy?.externalApi && typeof cfg.agy.externalApi === 'object' ? cfg.agy.externalApi : {});
  const ext = normalizeExternalApiConfig(rawExt);
  const openaiOk = isExternalProviderConfigured(ext, 'openai-compat');
  const geminiOk = isExternalProviderConfigured(ext, 'gemini-api');
  const backendMode = String(cfg?.agy?.backendMode || cfg?.agy?.mode || 'auto').trim().toLowerCase();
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

// 只允许固定的诊断字段进入磁盘，旧版本留下的轨迹也要经过同一套过滤。
export function createSemanticTraceWriter(stateDir) {
  const file = path.join(stateDir, 'semantic-aux-traces.jsonl');
  function metadata(item) {
    if (!item || !['sleep_scope', 'member_consolidate'].includes(item.taskType)) return null;
    const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
    return {
      ts: count(item.ts), taskType: item.taskType, ok: item.ok === true,
      eventCount: count(item.eventCount), latencyMs: count(item.latencyMs),
      model: safeModelLabel(item.model),
      ...(item.fallbackFrom ? { fallbackFrom: safeModelLabel(item.fallbackFrom) || 'dedicated' } : {}),
    };
  }
  function write(entry) {
    let tmp;
    try {
      let prior = '';
      try { prior = fs.readFileSync(file, 'utf8'); }
      catch (err) { if (err.code !== 'ENOENT') return; }
      if (!prior && !entry) return;
      const rows = prior.split(/\r?\n/).filter(Boolean).slice(-80).map(line => {
        try { return metadata(JSON.parse(line)); } catch { return null; }
      }).filter(Boolean);
      if (entry) rows.push(metadata(entry));
      const data = rows.filter(Boolean).slice(-80).map(row => JSON.stringify(row) + '\n').join('');
      if (!entry && data === prior) return;
      fs.mkdirSync(stateDir, { recursive: true });
      tmp = `${file}.${crypto.randomUUID()}.tmp`;
      fs.writeFileSync(tmp, data, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, file);
      tmp = null;
    } catch {
      if (tmp) { try { fs.unlinkSync(tmp); } catch {} }
    }
  }
  write(); // 启动时清除旧条目中的正文，无需等到下一次整理。
  return write;
}

export function createSemanticAndRolloverRuntime({
  ROOT,
  STATE_DIR,
  getCfg,
  getApi,
  getState,
  getIsAgyBackend,
  runtimeDb,
  slowWorkerPool,
  proxyAwareFetch,
  clientLsTurn = executeClientLsTurn,
  externalChatTurn = executeExternalChatTurn,
  cliPrintTurn = executeAgyCliPrintTurn,
  compressPrivateSessionSummaryV2,
  resolveSessionRole,
  getSelfDisplayName,
  sanitizeUntrustedText,
  truncateText,
  log,
}) {
  const SEMANTIC_AUX_WS_DIR = path.join(STATE_DIR, 'semantic-aux-workspace');
  try { fs.mkdirSync(SEMANTIC_AUX_WS_DIR, { recursive: true }); } catch {}
  let activeSemanticAuxTurns = 0;

  // 初始化控制台运维中心共享设施：决策追踪环形缓冲 & config.json 自动快照回滚器
  const decisionTrace = createDecisionTraceStore({ maxEntries: 120 });
  const configSnapshots = createConfigSnapshotManager({
    dataDir: ROOT,
    stateDir: STATE_DIR,
    maxSnapshots: 5,
    log,
  });
  registerConfigSnapshotHook(path.join(ROOT, 'config.json'), (fp, reason) => {
    configSnapshots.captureBeforeWrite(fp, reason);
  });
  globalThis.__hakimiDecisionTrace = decisionTrace;
  globalThis.__hakimiConfigSnapshots = configSnapshots;

  // 探测与实际启动使用同一个路径。裸命令查 PATH，相对路径以子进程的工作目录为准。
  function availableCliPath(bin) {
    const check = validateSafeAgyBinaryPath(bin);
    if (!check.ok || !check.value) return '';
    const command = check.value;
    const dirs = path.basename(command) === command
      ? (process.env.PATH ?? (process.platform === 'win32' ? '' : '/usr/bin:/bin')).split(path.delimiter)
      : [''];
    // spawn 不经过 shell，Windows 的裸命令对应 .exe，不能直接运行 .cmd。
    const name = process.platform === 'win32' && !path.extname(command) ? command + '.exe' : command;
    if (process.platform === 'win32' && !/\.exe$/i.test(name)) return '';
    for (const dir of dirs) {
      const file = path.resolve(SEMANTIC_AUX_WS_DIR, dir.replace(/^"(.*)"$/, '$1'), name);
      if (!validateSafeAgyBinaryPath(file).ok) continue;
      try {
        fs.accessSync(file, fs.constants.X_OK);
        if (fs.statSync(file).isFile()) return file;
      } catch { /* 继续查找 PATH 中的下一项 */ }
    }
    return '';
  }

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
      if (isExternalChatBackendMode(mode)) {
        return isExternalProviderConfigured(api?.getExternalApiConfig?.({ maskSecret: false }), mode);
      }
      if (mode !== 'client-ls' && availableCliPath(resolveAgyBinary(cfg.agy?.binaryPath || '', { dataDir: ROOT }))) return true;
      if (mode === 'agy-cli') return false;
      if (mode !== 'client-ls' && api?.getFallbackExternalBackend?.()) return true;
      if (typeof api?.refreshClientLsStatus === 'function') {
        return (await api.refreshClientLsStatus({ force }))?.connected === true;
      }
      return Boolean(await discoverClientLanguageServer({ force }));
    },
    antigravityChatFn: async ({ model, prompt, timeoutMs, requireAgy = false }) => {
      const cfg = getCfg();
      const api = getApi();
      activeSemanticAuxTurns += 1;
      try {
        const targetModel = model || cfg.agy?.model || DEFAULT_AGY_MODEL;
        const backendMode = String(cfg.agy?.backendMode || 'auto').toLowerCase();
        const cliBin = resolveAgyBinary(cfg.agy?.binaryPath || '', { dataDir: ROOT });
        const runCliFallback = async (binaryPath) => {
          try { await api?.releaseIdleWarmForPrintTurn?.(); } catch {}
          return cliPrintTurn({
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
          const sandboxPrompt = rawPrompt.startsWith('<!-- qq-cat-sandbox -->')
            ? rawPrompt
            : `<!-- qq-cat-sandbox -->\n${rawPrompt}`;
          try {
            try { fs.mkdirSync(SEMANTIC_AUX_WS_DIR, { recursive: true }); } catch {}
            const res = await clientLsTurn({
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
              onConversationId: (id) => { convId = id; },
            });
            convId = res?.conversationId || convId;
            settledCleanly = true;
            return res;
          } finally {
            if (convId && !settledCleanly) {
              void archiveClientConversationQuietly(convId, { tags: ['qq-cat', 'semantic-aux'] }).catch(() => {});
            }
          }
        };

        const runExt = (prov, isFb = false) => externalChatTurn({
          provider: prov,
          extCfg: api.getExternalApiConfig({ maskSecret: false }),
          isQuotaFallback: isFb,
          promptText: prompt,
          workspaceDir: SEMANTIC_AUX_WS_DIR,
          stateDir: STATE_DIR,
          timeoutMs: timeoutMs || 45_000,
          fetchImpl: proxyAwareFetch,
        });
        try { fs.mkdirSync(SEMANTIC_AUX_WS_DIR, { recursive: true }); } catch {}
        // 记忆专用 AGY 模型只允许 LS / CLI；外部回退由记忆层开关统一决定。
        if (!requireAgy && isExternalChatBackendMode(backendMode)) return await runExt(backendMode, false);
        if (backendMode === 'agy-cli') return await runCliFallback(availableCliPath(cliBin) || cliBin);
        if (backendMode === 'client-ls') return await runClientLs();
        try {
          return await runClientLs();
        } catch (lsErr) {
          const available = availableCliPath(cliBin);
          if (available) {
            log(`[semantic-aux] 客户端 LS 不可用 (${lsErr?.message ?? lsErr})，自动回退 agy --print 单轮执行`);
            return await runCliFallback(available);
          }
          if (requireAgy) throw lsErr;
          const fbExt = api?.getFallbackExternalBackend?.();
          if (fbExt) return await runExt(fbExt, true);
          throw lsErr;
        }
      } finally {
        activeSemanticAuxTurns = Math.max(0, activeSemanticAuxTurns - 1);
      }
    },
    log,
  });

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
      const selfRoleName = String(
        (typeof resolveSessionRole === 'function' ? resolveSessionRole(targetKey) : '')
        || (typeof getSelfDisplayName === 'function' ? getSelfDisplayName() : '')
        || '当前角色',
      ).trim().slice(0, 24) || '当前角色';
      const ownerTag = String(cfg?.ownerTitle || '').trim() || '管理员';
      const lines = readHist.map((m) => {
        const who = m.isSelf ? selfRoleName : (m.isOwner ? ownerTag : sanitizeUntrustedText(m.sender || '群友'));
        const txt = truncateText(sanitizeUntrustedText(String(m.plain || m.text || '')), 140);
        return txt ? `${who}: ${txt}` : '';
      }).filter(Boolean);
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
        try { api._closeWarmProcess?.(sid); } catch {}
      }
    },
    log,
  });

  globalThis.__runtimeDbClose = () => {
    try { slowWorkerPool.close(); } catch {}
    try { runtimeDb.close(); } catch {}
  };

  return {
    semanticAux,
    elasticRollover,
    decisionTrace,
    configSnapshots,
    hasActiveSemanticAuxTurns: () => activeSemanticAuxTurns > 0,
  };
}

export function createBiliRoamCoverRuntime({
  biliRuntime,
  canonicalV2Key,
  parsePlatformKey,
  sendChainFor,
  rememberSendChain,
  getSendWebImageV2,
  log,
}) {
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
      const count = typeof val === 'object' ? (Number(val?.count) || 0) : (val ? 1 : 0);
      const ts = typeof val === 'object' ? (Number(val?.updatedAt) || 0) : Number(val);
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
