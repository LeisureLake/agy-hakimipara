/**
 * AGY 连续任务 · 多轮对话桥 (agy-multiturn/index.mjs)
 *
 * Standalone, upgrade-safe AGY Hakimipara console extension (MOD) that gives
 * the owner full control over continuous multi-turn Antigravity remote task
 * sessions from QQ (universal OneBot v11 HTTP).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  archiveConversationIfIdle,
  cancelTurn,
  discoverLanguageServer,
  resolveRealHomeDir,
} from './antigravity-client.mjs';
import {
  DEFAULT_TOKEN_ENV_NAME,
  getStatusAndVersion,
  isAllowedLoopbackHttpUrl,
  normalizeQQId,
  normalizeUrl,
  resolveOneBotConfig,
} from './onebot-http.mjs';
import {
  createOrGetSession,
  enqueuePrompt,
  getSession,
  isPidAlive,
  listSessions,
  markSessionCancelling,
  matchesEndPhrase,
  parseEndPhrases,
  pauseSession,
  removeSession,
  resumeSession,
  rotateSessionConversation,
} from './session-store.mjs';

const EXTENSION_META = {
  id: 'agy-multiturn',
  name: 'AGY 连续任务 · 多轮对话桥',
  version: '0.2.1',
  description:
    '面向主人的 Antigravity 连续多轮远程任务扩展，支持从 QQ 发起、随时切后台/挂起恢复日常聊天（不中断运行中轮次）并随时接回同一 Antigravity 会话，兼容 NapCat / LLOneBot / Lagrange / OpenQQ / SnowLuma 等任意标准 OneBot v11 正向 HTTP 后端，内置独立后台执行器、0-Token 控制命令与控制台沙箱面板。',
  module: 'daily',
  capsuleId: 'agy-multiturn',
  capsuleLabel: '连续任务',
  tags: ['连续任务', '多轮对话', 'Antigravity', 'OneBot', '远程任务'],
  author: 'HAKIMI☆PARA Community',
  license: 'MIT',
  homepage: 'https://github.com/LeisureLake/agy-hakimipara',
  api: 1,
  capabilities: ['process', 'filesystem', 'network', 'onebot'],
};

const MODEL_ALIASES = {
  '--pro': 'pro',
  '--flash': 'flash',
  '--flash_lite': 'flash_lite',
  '--flash-lite': 'flash_lite',
};

function resolveExtensionRoot(extensionDir = '') {
  if (extensionDir && fs.existsSync(extensionDir)) {
    return path.resolve(extensionDir);
  }
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(moduleDir.replace(/[\\/]\.hakimi-cache[\\/][^\\/]+$/, ''));
}

export function resolveBaseDirs(extensionDir = '', stateDirOverride = '') {
  const extRoot = resolveExtensionRoot(extensionDir);
  const realHomeDir = resolveRealHomeDir(extRoot);
  let geminiDir = path.join(realHomeDir, '.gemini');
  let hakimiparaDataDir = path.join(geminiDir, 'agy-hakimipara');

  const parentDir = path.dirname(extRoot);
  if (path.basename(parentDir).toLowerCase() === 'extensions') {
    const candidateHakimiDir = path.dirname(parentDir);
    if (fs.existsSync(path.join(candidateHakimiDir, 'config.json'))) {
      hakimiparaDataDir = candidateHakimiDir;
      const candidateGemini = path.dirname(candidateHakimiDir);
      if (path.basename(candidateGemini).toLowerCase() === '.gemini') {
        geminiDir = candidateGemini;
      }
    }
  }

  const stateDir = stateDirOverride
    ? path.resolve(String(stateDirOverride))
    : (fs.existsSync(hakimiparaDataDir)
      ? path.join(hakimiparaDataDir, 'state')
      : path.join(extRoot, '.state'));

  return {
    extRoot,
    realHomeDir,
    geminiDir,
    hakimiparaDataDir,
    hakimiparaConfigPath: path.join(hakimiparaDataDir, 'config.json'),
    stateDir,
  };
}

function buildOneBotOverrides(config = {}, baseDirs = {}) {
  return {
    homeDir: baseDirs.realHomeDir || os.homedir(),
    hakimiparaConfigPath: baseDirs.hakimiparaConfigPath,
    onebotHttpUrl: normalizeUrl(config?.onebotHttpUrl || ''),
    onebotTokenEnv: String(config?.onebotTokenEnv || '').trim(),
    onebotTokenFile: String(config?.onebotTokenFile || '').trim(),
    onebotConfigDir: String(config?.onebotConfigDir || '').trim(),
    ownerQQ: normalizeQQId(config?.ownerQQ),
  };
}

function parseSessionTarget(ctx, fallbackOwnerQQ = '') {
  const kindRaw = String(ctx?.kind || '').toLowerCase();
  const key = String(ctx?.sessionKey || '').trim();
  const idStr = normalizeQQId(ctx?.id);
  const userIdStr = normalizeQQId(ctx?.userId);

  if (kindRaw === 'group' || /group[:_]\d{5,15}/i.test(key)) {
    const m = key.match(/group[:_](\d{5,15})/i);
    return { kind: 'group', targetId: idStr || (m ? m[1] : '') };
  }
  const pm = key.match(/(?:private|user|friend)[:_](\d{5,15})/i);
  return {
    kind: 'private',
    targetId: idStr || (pm ? pm[1] : '') || userIdStr || normalizeQQId(fallbackOwnerQQ),
  };
}

function isOwnerContext(ctx, config = {}, runtimeOwnerQQ = '') {
  const key = String(ctx?.sessionKey || '');
  const uid = String(ctx?.userId ?? '').trim();
  if (key === 'console:test' && uid === '0') return true;
  if (
    ctx?.isOwner === true ||
    ctx?.isAdmin === true ||
    ctx?.isOwnerSession === true ||
    ctx?.role === 'owner' ||
    ctx?.role === 'admin'
  ) {
    return true;
  }
  const configuredOwner = normalizeQQId(config?.ownerQQ) || normalizeQQId(runtimeOwnerQQ);
  return Boolean(configuredOwner && uid && uid === configuredOwner);
}

export function parseMtCommandArgs(rawArgs = '') {
  const text = String(rawArgs || '').trim();
  if (!text) return { modelOverride: '', prompt: '' };

  const tokens = text.split(/\s+/);
  let modelOverride = '';
  let idx = 0;

  while (idx < tokens.length) {
    const tok = tokens[idx];
    const low = tok.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(MODEL_ALIASES, low)) {
      modelOverride = MODEL_ALIASES[low];
      idx += 1;
      continue;
    }
    if ((low === '--model' || low === '-m') && tokens[idx + 1]) {
      modelOverride = tokens[idx + 1].trim();
      idx += 2;
      continue;
    }
    break;
  }

  const prompt = tokens.slice(idx).join(' ').trim();
  return { modelOverride, prompt };
}

function extractCommandArgsText(ctx) {
  if (typeof ctx?.argsText === 'string') return ctx.argsText.trim();
  if (typeof ctx?.args === 'string') return ctx.args.trim();
  if (Array.isArray(ctx?.argsList)) return ctx.argsList.join(' ').trim();
  const raw = String(ctx?.text || '').trim();
  const spaceIdx = raw.indexOf(' ');
  return spaceIdx >= 0 ? raw.slice(spaceIdx + 1).trim() : '';
}

function shortConvId(cid) {
  const s = String(cid || '').trim();
  if (!s) return '待创建';
  return s.length > 12 ? `${s.slice(0, 8)}...` : s;
}

function formatPausedAt(ts) {
  if (!ts) return '未知时间';
  try {
    const d = typeof ts === 'string' ? new Date(ts) : new Date(Number(ts));
    if (Number.isNaN(d.getTime())) return '未知时间';
    const pad = (v) => String(v).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  } catch {
    return '未知时间';
  }
}

export function describeSessionState(session) {
  if (!session) return '未开启';
  const st = String(session.status || 'IDLE').toUpperCase();
  if (session.paused) {
    if (st === 'RUNNING') return '后台运行中 (PAUSED + RUNNING)';
    if (st === 'CANCELLING') return '后台中断中 (PAUSED + CANCELLING)';
    return '已挂起 (PAUSED + IDLE)';
  }
  if (st === 'RUNNING') return '运行中 (RUNNING)';
  if (st === 'CANCELLING') return '中断中 (CANCELLING)';
  return '待命 (IDLE)';
}

function writeNonSensitiveWorkerConfig(stateDir, baseDirs, config = {}) {
  const cfgPath = path.join(stateDir, 'agy-multiturn-runtime-cfg.json');
  const payload = {
    realHomeDir: baseDirs.realHomeDir,
    hakimiparaConfigPath: baseDirs.hakimiparaConfigPath,
    onebotHttpUrl: normalizeUrl(config?.onebotHttpUrl || ''),
    onebotTokenEnv: String(config?.onebotTokenEnv || '').trim(),
    onebotTokenFile: String(config?.onebotTokenFile || '').trim(),
    onebotConfigDir: String(config?.onebotConfigDir || '').trim(),
    ownerQQ: normalizeQQId(config?.ownerQQ),
    defaultModel: String(config?.defaultModel || '').trim(),
    maxChunkChars: Math.max(200, Math.min(4000, Number(config?.maxChunkChars) || 1500)),
  };
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(cfgPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return cfgPath;
}

function ensureWorkerRunning({ baseDirs, config, sessionKey, session, noSpawn = false }) {
  if (noSpawn) return { spawned: false, reason: 'noSpawn' };
  if (session?.workerPid && isPidAlive(session.workerPid)) {
    return { spawned: false, reason: 'already-running', pid: session.workerPid };
  }
  const workerPath = path.join(baseDirs.extRoot, 'turn-worker.mjs');
  if (!fs.existsSync(workerPath)) {
    return { spawned: false, reason: 'worker-missing' };
  }
  const cfgFile = writeNonSensitiveWorkerConfig(baseDirs.stateDir, baseDirs, config);
  const child = spawn(
    process.execPath,
    [
      workerPath,
      '--state-dir',
      baseDirs.stateDir,
      '--session-key',
      sessionKey,
      '--ext-dir',
      baseDirs.extRoot,
      '--cfg-file',
      cfgFile,
    ],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    },
  );
  child.unref();
  return { spawned: true, pid: child.pid || 0 };
}

async function performEndSession({ baseDirs, config, sessionKey }) {
  const existing = getSession(baseDirs.stateDir, sessionKey);
  if (!existing) return { found: false, session: null };

  const cid = String(existing.conversationId || '').trim();
  const wasRunning = existing.status === 'RUNNING' || existing.status === 'CANCELLING';
  removeSession(baseDirs.stateDir, sessionKey);

  if (cid && wasRunning) {
    await cancelTurn({ homeDir: baseDirs.realHomeDir, conversationId: cid, timeoutMs: 1200 }).catch(() => {});
  }
  let archived = false;
  if (cid && config?.archiveOnEnd === true && !wasRunning) {
    const archRes = await archiveConversationIfIdle({
      homeDir: baseDirs.realHomeDir,
      conversationId: cid,
      timeoutMs: 1200,
    }).catch(() => ({ ok: false }));
    archived = Boolean(archRes?.ok);
  }
  return { found: true, session: existing, archived };
}

function performPauseSession({ baseDirs, sessionKey }) {
  // Orthogonal pause: NEVER calls cancelTurn — any in-flight turn keeps running in the background!
  return pauseSession(baseDirs.stateDir, sessionKey);
}

function performResumeSession({ baseDirs, sessionKey }) {
  return resumeSession(baseDirs.stateDir, sessionKey);
}

async function handleMtCommand(ctx) {
  const cfg = ctx?.config || {};
  const baseDirs = resolveBaseDirs(ctx?.extensionDir || '', ctx?._stateDirOverride || '');
  const obCfg = resolveOneBotConfig(buildOneBotOverrides(cfg, baseDirs));

  if (!isOwnerContext(ctx, cfg, obCfg.ownerQQ)) {
    return { handled: true, reply: '🔒 /mt 连续任务命令仅限主人或管理员使用。' };
  }

  const sessionKey = String(ctx?.sessionKey || 'console:test').trim();
  const argsText = extractCommandArgsText(ctx);
  const { modelOverride, prompt } = parseMtCommandArgs(argsText);

  if (!prompt) {
    const active = getSession(baseDirs.stateDir, sessionKey);
    const endHint = parseEndPhrases(cfg.endPhrases).slice(0, 3).join(' / ');
    const statusDesc = active
      ? `• 当前会话：[${active.sessionId}] 状态=${describeSessionState(active)}${active.paused ? `（切后台/挂起于 ${formatPausedAt(active.pausedAt)}）` : ''} · 轮数=${active.turnCount} · 排队=${active.pendingQueue?.length || 0} · 会话ID=${shortConvId(active.conversationId)}`
      : '• 当前会话：未开启（发送 /mt <任务内容> 即可开始连续对话）';
    const lines = [
      `🧭 AGY 连续任务 · 多轮对话桥 (v${EXTENSION_META.version})`,
      statusDesc,
      '• /mt [--pro|--flash|--flash_lite] <内容>（别名 /连续）— 开启或继续连续任务',
      '• /mt-pause（别名 /暂停）— 切到后台继续运行 / 挂起保留上下文，前台恢复日常聊天',
      '• /mt-continue [追问]（别名 /mt-resume、/继续）— 接回后台/挂起中的连续任务',
      '• /mt-cancel（别名 /中断）— 仅中断当前执行轮次，不改变挂起/前台状态',
      '• /mt-end（别名 /结束）— 结束连续任务（含后台/挂起态）并恢复日常聊天',
      '• /mt-new [内容] — 轮换为全新 Antigravity 会话（保持连续模式）',
      '• /mt-status — 查看当前会话与 Antigravity / OneBot 健康状态',
      `• 私聊快捷结束词（仅前台活跃态生效）：${endHint}`,
    ];
    return { handled: true, reply: lines.join('\n') };
  }

  const target = parseSessionTarget(ctx, obCfg.ownerQQ);
  const effectiveModel = modelOverride || String(cfg.defaultModel || '').trim();
  const { session, created } = createOrGetSession(baseDirs.stateDir, {
    sessionKey,
    kind: target.kind,
    targetId: target.targetId,
    ownerQQ: obCfg.ownerQQ || normalizeQQId(ctx?.userId),
    model: effectiveModel,
  });

  const wasPaused = !created && Boolean(session.paused);
  if (wasPaused) {
    performResumeSession({ baseDirs, sessionKey });
  }

  const maxQueueDepth = Math.max(1, Math.min(20, Number(cfg.maxQueueDepth) || 5));
  const enq = enqueuePrompt(baseDirs.stateDir, sessionKey, {
    text: prompt,
    modelOverride,
    maxQueueDepth,
  });
  if (!enq.ok) {
    return { handled: true, reply: `⚠️ ${enq.error}` };
  }

  ensureWorkerRunning({
    baseDirs,
    config: cfg,
    sessionKey,
    session: enq.session,
    noSpawn: Boolean(ctx?._noSpawn || sessionKey === 'console:test'),
  });

  if (created) {
    const modeHint =
      target.kind === 'private'
        ? '私聊直接发普通消息即可继续追问，/mt-pause 切后台/挂起，发「结束」或 /mt-end 退出'
        : '群聊请继续用 /mt <追问> 续聊，/mt-pause 切后台/挂起，/mt-end 结束';
    return {
      handled: true,
      reply: `⚡ 已开启连续任务会话 [${session.sessionId}]（${modeHint}，/mt-cancel 中断本轮）。正在执行第 1 轮...`,
    };
  }

  if (wasPaused) {
    if (session.status === 'RUNNING') {
      return {
        handled: true,
        reply: `▶️ 已自动接回连续任务会话 [${session.sessionId}]（当前轮次仍在运行中，新追问已加入队列，当前排队 ${enq.queueDepth} 条，完成后自动继续）~`,
      };
    }
    const nextRound = (Number(session.turnCount) || 0) + 1;
    return {
      handled: true,
      reply: `▶️ 已自动接回连续任务会话 [${session.sessionId}]，并继续执行第 ${nextRound} 轮...`,
    };
  }

  if (session.status === 'RUNNING') {
    return {
      handled: true,
      reply: `⏳ 连续任务 [${session.sessionId}] 上一轮仍在执行，已加入队列（当前排队 ${enq.queueDepth} 条），完成后自动继续~`,
    };
  }

  const nextRound = (Number(session.turnCount) || 0) + 1;
  return {
    handled: true,
    reply: `⚡ 连续任务 [${session.sessionId}] 已收到指令（第 ${nextRound} 轮），继续执行中...`,
  };
}

async function handleMtPauseCommand(ctx) {
  const cfg = ctx?.config || {};
  const baseDirs = resolveBaseDirs(ctx?.extensionDir || '', ctx?._stateDirOverride || '');
  const obCfg = resolveOneBotConfig(buildOneBotOverrides(cfg, baseDirs));

  if (!isOwnerContext(ctx, cfg, obCfg.ownerQQ)) {
    return { handled: true, reply: '🔒 /mt-pause 命令仅限主人或管理员使用。' };
  }

  const sessionKey = String(ctx?.sessionKey || 'console:test').trim();
  const res = performPauseSession({ baseDirs, sessionKey });
  if (!res.found) {
    return { handled: true, reply: 'ℹ️ 当前会话没有进行中的连续任务，无需挂起。' };
  }
  const s = res.session;
  if (res.alreadyPaused) {
    if (res.isRunning) {
      return {
        handled: true,
        reply: `⏸️ 连续任务会话 [${s.sessionId}] 已在后台运行中（完成后自动通知），前台当前已为日常聊天；发 /mt-continue 可随时接回，/mt-cancel 可中断本轮~`,
      };
    }
    return {
      handled: true,
      reply: `⏸️ 连续任务会话 [${s.sessionId}] 已处于挂起状态（上下文已保留，共 ${s.turnCount} 轮），发 /mt-continue 随时接回原任务~`,
    };
  }
  if (res.isRunning) {
    return {
      handled: true,
      reply: `⏸️ 连续任务会话 [${s.sessionId}] 已切到后台继续跑，完成后自动通知，前台已回日常聊天（发 /mt-continue 随时接回，/mt-cancel 可中断本轮）~`,
    };
  }
  return {
    handled: true,
    reply: `⏸️ 连续任务会话 [${s.sessionId}] 已挂起保留上下文（共 ${s.turnCount} 轮），前台已回日常聊天；发 /mt-continue 随时接回原任务~`,
  };
}

async function handleMtContinueCommand(ctx) {
  const cfg = ctx?.config || {};
  const baseDirs = resolveBaseDirs(ctx?.extensionDir || '', ctx?._stateDirOverride || '');
  const obCfg = resolveOneBotConfig(buildOneBotOverrides(cfg, baseDirs));

  if (!isOwnerContext(ctx, cfg, obCfg.ownerQQ)) {
    return { handled: true, reply: '🔒 /mt-continue 命令仅限主人或管理员使用。' };
  }

  const sessionKey = String(ctx?.sessionKey || 'console:test').trim();
  const existing = getSession(baseDirs.stateDir, sessionKey);
  if (!existing) {
    return {
      handled: true,
      reply: 'ℹ️ 当前没有可恢复的连续任务会话，请先发送 /mt <任务内容> 开启新会话。',
    };
  }

  const { modelOverride, prompt } = parseMtCommandArgs(extractCommandArgsText(ctx));
  const maxQueueDepth = Math.max(1, Math.min(20, Number(cfg.maxQueueDepth) || 5));
  const noSpawn = Boolean(ctx?._noSpawn || sessionKey === 'console:test');

  if (existing.paused) {
    const resumedRes = performResumeSession({ baseDirs, sessionKey });
    const resumed = resumedRes.session || existing;
    const isRunning = resumed.status === 'RUNNING';

    if (!prompt) {
      if (isRunning) {
        return {
          handled: true,
          reply: `▶️ 已接回连续任务会话 [${resumed.sessionId}]（当前轮次仍在运行中，完成后将直接回复；也可直接发消息排队）`,
        };
      }
      if (Array.isArray(resumed.pendingQueue) && resumed.pendingQueue.length > 0) {
        ensureWorkerRunning({
          baseDirs,
          config: cfg,
          sessionKey,
          session: resumed,
          noSpawn,
        });
        return {
          handled: true,
          reply: `▶️ 已接回连续任务会话 [${resumed.sessionId}]，正在继续执行队列中的 ${resumed.pendingQueue.length} 条追问...`,
        };
      }
      return {
        handled: true,
        reply: `▶️ 已接回连续任务会话 [${resumed.sessionId}]（上下文已续接，直接发消息即可继续追问，/mt-pause 切后台/挂起，/mt-end 结束）`,
      };
    }

    const enq = enqueuePrompt(baseDirs.stateDir, sessionKey, {
      text: prompt,
      modelOverride,
      maxQueueDepth,
    });
    if (!enq.ok) {
      return { handled: true, reply: `⚠️ ${enq.error}` };
    }
    ensureWorkerRunning({
      baseDirs,
      config: cfg,
      sessionKey,
      session: enq.session,
      noSpawn,
    });
    if (isRunning) {
      return {
        handled: true,
        reply: `▶️ 已接回连续任务会话 [${resumed.sessionId}]（当前轮次仍在运行中，新追问已加入队列，当前排队 ${enq.queueDepth} 条，完成后自动继续）~`,
      };
    }
    const nextRound = (Number(resumed.turnCount) || 0) + 1;
    return {
      handled: true,
      reply: `▶️ 已接回连续任务会话 [${resumed.sessionId}]，并继续执行第 ${nextRound} 轮...`,
    };
  }

  // Already in foreground (paused === false)
  if (!prompt) {
    if (existing.status === 'IDLE' && Array.isArray(existing.pendingQueue) && existing.pendingQueue.length > 0) {
      ensureWorkerRunning({
        baseDirs,
        config: cfg,
        sessionKey,
        session: existing,
        noSpawn,
      });
      return {
        handled: true,
        reply: `⚡ 连续任务会话 [${existing.sessionId}] 当前已处于活跃状态，正在继续执行队列中的 ${existing.pendingQueue.length} 条追问...`,
      };
    }
    return {
      handled: true,
      reply: `ℹ️ 连续任务会话 [${existing.sessionId}] 当前已处于活跃状态（状态=${describeSessionState(existing)}，共 ${existing.turnCount} 轮），直接发消息即可继续追问~`,
    };
  }

  const enq = enqueuePrompt(baseDirs.stateDir, sessionKey, {
    text: prompt,
    modelOverride,
    maxQueueDepth,
  });
  if (!enq.ok) {
    return { handled: true, reply: `⚠️ ${enq.error}` };
  }
  ensureWorkerRunning({
    baseDirs,
    config: cfg,
    sessionKey,
    session: enq.session,
    noSpawn,
  });

  if (existing.status === 'RUNNING') {
    return {
      handled: true,
      reply: `⏳ 连续任务 [${existing.sessionId}] 上一轮仍在执行，已加入队列（当前排队 ${enq.queueDepth} 条），完成后自动继续~`,
    };
  }
  const nextRound = (Number(existing.turnCount) || 0) + 1;
  return {
    handled: true,
    reply: `⚡ 连续任务 [${existing.sessionId}] 已收到指令（第 ${nextRound} 轮），继续执行中...`,
  };
}

async function handleMtEndCommand(ctx) {
  const cfg = ctx?.config || {};
  const baseDirs = resolveBaseDirs(ctx?.extensionDir || '', ctx?._stateDirOverride || '');
  const obCfg = resolveOneBotConfig(buildOneBotOverrides(cfg, baseDirs));

  if (!isOwnerContext(ctx, cfg, obCfg.ownerQQ)) {
    return { handled: true, reply: '🔒 /mt-end 命令仅限主人或管理员使用。' };
  }

  const sessionKey = String(ctx?.sessionKey || 'console:test').trim();
  const res = await performEndSession({ baseDirs, config: cfg, sessionKey });
  if (!res.found) {
    return { handled: true, reply: 'ℹ️ 当前会话没有进行中的连续任务。' };
  }
  const archHint = res.archived ? '（已归档桌面会话）' : '';
  return {
    handled: true,
    reply: `✅ 连续任务会话 [${res.session.sessionId}] 已结束${archHint}，已恢复日常聊天~`,
  };
}

async function handleMtCancelCommand(ctx) {
  const cfg = ctx?.config || {};
  const baseDirs = resolveBaseDirs(ctx?.extensionDir || '', ctx?._stateDirOverride || '');
  const obCfg = resolveOneBotConfig(buildOneBotOverrides(cfg, baseDirs));

  if (!isOwnerContext(ctx, cfg, obCfg.ownerQQ)) {
    return { handled: true, reply: '🔒 /mt-cancel 命令仅限主人或管理员使用。' };
  }

  const sessionKey = String(ctx?.sessionKey || 'console:test').trim();
  const session = getSession(baseDirs.stateDir, sessionKey);
  if (!session) {
    return { handled: true, reply: 'ℹ️ 当前没有进行中的连续任务会话。' };
  }
  if (session.status !== 'RUNNING') {
    if (session.paused) {
      return {
        handled: true,
        reply: `ℹ️ 连续任务 [${session.sessionId}] 当前处于已挂起状态且无运行中轮次，无需中断（发 /mt-continue 接回，或 /mt-end 结束）。`,
      };
    }
    return {
      handled: true,
      reply: `ℹ️ 连续任务 [${session.sessionId}] 当前为空闲待命态，无需中断（发送新消息继续，/mt-pause 挂起，或 /mt-end 结束）。`,
    };
  }

  markSessionCancelling(baseDirs.stateDir, sessionKey);
  if (session.conversationId) {
    await cancelTurn({
      homeDir: baseDirs.realHomeDir,
      conversationId: session.conversationId,
      timeoutMs: 1200,
    }).catch(() => {});
  }
  if (session.paused) {
    return {
      handled: true,
      reply: `🛑 已向后台连续任务 [${session.sessionId}] 发送中断信号（仅中止当前轮次，前台仍为日常聊天态，发 /mt-continue 可接回）。`,
    };
  }
  return {
    handled: true,
    reply: `🛑 已向连续任务 [${session.sessionId}] 发送中断信号（仅中止当前轮次，会话保持开启）。`,
  };
}

async function handleMtStatusCommand(ctx) {
  const cfg = ctx?.config || {};
  const baseDirs = resolveBaseDirs(ctx?.extensionDir || '', ctx?._stateDirOverride || '');
  const obOverrides = buildOneBotOverrides(cfg, baseDirs);
  const obCfg = resolveOneBotConfig(obOverrides);

  if (!isOwnerContext(ctx, cfg, obCfg.ownerQQ)) {
    return { handled: true, reply: '🔒 /mt-status 命令仅限主人或管理员使用。' };
  }

  const sessionKey = String(ctx?.sessionKey || 'console:test').trim();
  const active = getSession(baseDirs.stateDir, sessionKey);
  const [ls, ob] = await Promise.all([
    discoverLanguageServer({ homeDir: baseDirs.realHomeDir, timeoutMs: 1200 }).catch(() => null),
    getStatusAndVersion(obOverrides, { timeoutMs: 1400 }).catch((err) => ({
      ok: false,
      error: String(err?.message || err),
    })),
  ]);

  const lsLine = ls
    ? `✅ 在线 (127.0.0.1:${ls.port}${ls.version ? `, v${ls.version}` : ''})`
    : '⚠️ 未检测到桌面端 LS（将尝试 agy CLI 回退）';
  const obLine = ob.ok
    ? `✅ ${ob.backendLabel} 在线 (${ob.latencyMs}ms, 来源: ${ob.source})`
    : `⚠️ 未连通 (${ob.error || '未知错误'})`;

  const lines = [
    `📊 AGY 连续任务状态 (v${EXTENSION_META.version})`,
    active
      ? `• 当前会话：[${active.sessionId}] · 状态=${describeSessionState(active)} · 轮数=${active.turnCount} · 排队=${active.pendingQueue?.length || 0}`
      : '• 活跃会话：无（发送 /mt <任务> 开启）',
    ...(active && active.paused
      ? [`• 切后台/挂起时间：${formatPausedAt(active.pausedAt)}（发 /mt-continue 接回，/mt-end 结束）`]
      : []),
    ...(active
      ? [
          `• 会话 ID：${shortConvId(active.conversationId)} · 模型=${active.model || 'LS默认'}`,
        ]
      : []),
    `• Antigravity LS：${lsLine}`,
    `• OneBot v11：${obLine}`,
  ];
  return { handled: true, reply: lines.join('\n') };
}

async function handleMtNewCommand(ctx) {
  const cfg = ctx?.config || {};
  const baseDirs = resolveBaseDirs(ctx?.extensionDir || '', ctx?._stateDirOverride || '');
  const obCfg = resolveOneBotConfig(buildOneBotOverrides(cfg, baseDirs));

  if (!isOwnerContext(ctx, cfg, obCfg.ownerQQ)) {
    return { handled: true, reply: '🔒 /mt-new 命令仅限主人或管理员使用。' };
  }

  const sessionKey = String(ctx?.sessionKey || 'console:test').trim();
  const existing = getSession(baseDirs.stateDir, sessionKey);
  if (existing?.conversationId && existing.status === 'RUNNING') {
    await cancelTurn({
      homeDir: baseDirs.realHomeDir,
      conversationId: existing.conversationId,
      timeoutMs: 1200,
    }).catch(() => {});
  }

  const target = parseSessionTarget(ctx, obCfg.ownerQQ);
  const { modelOverride, prompt } = parseMtCommandArgs(extractCommandArgsText(ctx));
  const { session } = createOrGetSession(baseDirs.stateDir, {
    sessionKey,
    kind: target.kind,
    targetId: target.targetId,
    ownerQQ: obCfg.ownerQQ || normalizeQQId(ctx?.userId),
    model: modelOverride || String(cfg.defaultModel || '').trim(),
  });
  const rotated = rotateSessionConversation(baseDirs.stateDir, sessionKey, {
    model: modelOverride || session.model,
  });

  if (prompt) {
    const enq = enqueuePrompt(baseDirs.stateDir, sessionKey, {
      text: prompt,
      modelOverride,
      maxQueueDepth: Math.max(1, Math.min(20, Number(cfg.maxQueueDepth) || 5)),
    });
    if (enq.ok) {
      ensureWorkerRunning({
        baseDirs,
        config: cfg,
        sessionKey,
        session: enq.session,
        noSpawn: Boolean(ctx?._noSpawn || sessionKey === 'console:test'),
      });
      return {
        handled: true,
        reply: `🔄 已为连续任务 [${rotated.sessionId}] 开启全新 Antigravity 会话，正在执行第 1 轮...`,
      };
    }
  }

  return {
    handled: true,
    reply: `🔄 连续任务 [${rotated.sessionId}] 已重置为全新 Antigravity 会话（连续模式保持开启，发送消息即可开始第 1 轮）。`,
  };
}

function buildSandboxPanelHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>AGY 连续任务 · 多轮对话控制台</title>
  <style>
    :root {
      color-scheme: dark light;
      --bg: #0f172a;
      --card: #1e293b;
      --card-border: #334155;
      --text: #f1f5f9;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --accent-bg: rgba(56, 189, 248, 0.14);
      --ok: #34d399;
      --ok-bg: rgba(52, 211, 153, 0.14);
      --warn: #fbbf24;
      --warn-bg: rgba(251, 191, 36, 0.14);
      --err: #f87171;
      --err-bg: rgba(248, 113, 113, 0.14);
      --code-bg: #020617;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #f8fafc;
        --card: #ffffff;
        --card-border: #e2e8f0;
        --text: #0f172a;
        --muted: #64748b;
        --accent: #0284c7;
        --accent-bg: rgba(2, 132, 199, 0.1);
        --ok: #059669;
        --ok-bg: rgba(5, 150, 105, 0.1);
        --warn: #d97706;
        --warn-bg: rgba(217, 119, 6, 0.12);
        --err: #dc2626;
        --err-bg: rgba(220, 38, 38, 0.1);
        --code-bg: #f1f5f9;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      font-size: 13px;
      line-height: 1.5;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
      flex-wrap: wrap;
    }
    .title-wrap { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .title { font-size: 16px; font-weight: 700; margin: 0; }
    .badge {
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      background: var(--accent-bg);
      color: var(--accent);
    }
    .pill {
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      background: var(--warn-bg);
      color: var(--warn);
    }
    .pill.ok { background: var(--ok-bg); color: var(--ok); }
    .pill.err { background: var(--err-bg); color: var(--err); }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 10px;
      margin-bottom: 14px;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--card-border);
      border-radius: 10px;
      padding: 12px;
      margin-bottom: 12px;
    }
    .stat-label { font-size: 11px; color: var(--muted); margin-bottom: 4px; }
    .stat-val { font-size: 13px; font-weight: 600; word-break: break-all; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
    button {
      border: 1px solid var(--card-border);
      background: var(--card);
      color: var(--text);
      border-radius: 8px;
      padding: 6px 12px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
    button.warn { background: var(--warn-bg); border-color: var(--warn); color: var(--warn); padding: 4px 8px; font-size: 11px; }
    button.ok { background: var(--ok-bg); border-color: var(--ok); color: var(--ok); padding: 4px 8px; font-size: 11px; }
    button.danger { background: var(--err-bg); border-color: var(--err); color: var(--err); padding: 4px 8px; font-size: 11px; }
    .btn-group { display: flex; flex-wrap: wrap; gap: 6px; }
    .status-badge {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
    }
    .status-badge.idle { background: var(--ok-bg); color: var(--ok); }
    .status-badge.running { background: var(--accent-bg); color: var(--accent); }
    .status-badge.bg-running { background: var(--warn-bg); color: var(--warn); border: 1px dashed var(--accent); }
    .status-badge.paused { background: var(--warn-bg); color: var(--warn); }
    .status-badge.cancelling { background: var(--err-bg); color: var(--err); }
    .sub-meta { display: block; font-size: 10px; color: var(--muted); margin-top: 2px; }
    .banner { display: none; padding: 9px 12px; border-radius: 8px; margin-bottom: 12px; font-size: 12px; }
    .banner.show { display: block; }
    .banner.ok { background: var(--ok-bg); color: var(--ok); }
    .banner.err { background: var(--err-bg); color: var(--err); }
    .section-title { font-size: 13px; font-weight: 700; margin: 0 0 8px 0; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--card-border); }
    th { color: var(--muted); font-size: 11px; }
    .empty { color: var(--muted); font-size: 12px; padding: 8px 0; }
    .cmd-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 6px; font-size: 12px; }
    code { background: var(--code-bg); padding: 1px 5px; border-radius: 4px; font-family: ui-monospace, Consolas, monospace; }
  </style>
</head>
<body>
  <div class="header">
    <div class="title-wrap">
      <h1 class="title">AGY 连续任务 · 多轮对话控制台</h1>
      <span class="badge">v${EXTENSION_META.version} · 通用 OneBot v11</span>
    </div>
    <span id="statusPill" class="pill">检测中...</span>
  </div>
  <div id="banner" class="banner"></div>
  <div class="grid">
    <div class="card">
      <div class="stat-label">Antigravity 桌面端 LS</div>
      <div id="stLs" class="stat-val">-</div>
    </div>
    <div class="card">
      <div class="stat-label">OneBot v11 HTTP 后端</div>
      <div id="stOb" class="stat-val">-</div>
    </div>
    <div class="card">
      <div class="stat-label">当前活跃连续会话</div>
      <div id="stCount" class="stat-val">-</div>
    </div>
    <div class="card">
      <div class="stat-label">默认模型 / 结束归档</div>
      <div id="stModel" class="stat-val">-</div>
    </div>
  </div>
  <div class="toolbar">
    <button id="btnRefresh" class="primary">刷新状态与会话</button>
    <button id="btnTest">双通道连通测试</button>
  </div>
  <div class="card">
    <div class="section-title">活跃连续任务会话列表</div>
    <div id="sessionsBox" class="empty">加载中...</div>
  </div>
  <div class="card">
    <div class="section-title">QQ 快捷命令速查（0-Token · 仅主人/管理员）</div>
    <div class="cmd-list">
      <div><code>/mt [--pro|--flash] &lt;任务&gt;</code> / <code>/连续</code> 开启或继续多轮任务</div>
      <div><code>/mt-pause</code> / <code>/暂停</code> 切后台继续跑 / 挂起恢复日常聊天</div>
      <div><code>/mt-continue [追问]</code> / <code>/mt-resume</code> / <code>/继续</code> 接回后台/挂起任务</div>
      <div><code>/mt-cancel</code> / <code>/中断</code> 仅中断当前执行轮次（保留挂起态）</div>
      <div><code>/mt-end</code> / <code>/结束</code> 结束连续会话（含后台/挂起态）</div>
      <div><code>/mt-new [任务]</code> 轮换为全新 Antigravity 会话</div>
      <div><code>/mt-status</code> 查看会话（区分后台运行与挂起）与 LS/OneBot 健康</div>
    </div>
  </div>
  <script>
    (function () {
      let seq = 0;
      const pending = new Map();
      window.addEventListener('message', (ev) => {
        const d = ev.data || {};
        if (d.type === 'hakimi-ext-result' && pending.has(d.reqId)) {
          const resolve = pending.get(d.reqId);
          pending.delete(d.reqId);
          resolve(d);
        }
      });
      function callAction(action, payload) {
        return new Promise((resolve) => {
          const reqId = 'agymt_' + (++seq);
          pending.set(reqId, resolve);
          window.parent.postMessage({ type: 'hakimi-ext-action', reqId, action, payload: payload || {} }, '*');
        });
      }
      function notifyResize() {
        const h = Math.max(380, Math.min(1000, document.body.scrollHeight + 28));
        window.parent.postMessage({ type: 'hakimi-ext-resize', height: h }, '*');
      }
      function esc(s) {
        return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      }
      function showBanner(ok, text) {
        const el = document.getElementById('banner');
        el.className = 'banner show ' + (ok ? 'ok' : 'err');
        el.textContent = text;
        notifyResize();
      }
      function setPill(cls, text) {
        const el = document.getElementById('statusPill');
        el.className = 'pill ' + (cls || '');
        el.textContent = text;
      }
      async function loadEnv() {
        const res = await callAction('checkEnv');
        if (!res.ok || !res.result || res.result.ok === false) {
          setPill('err', '环境检测失败');
          return;
        }
        const d = res.result.data || {};
        document.getElementById('stLs').textContent = d.lsOnline
          ? ('在线 · 127.0.0.1:' + d.lsPort + (d.lsVersion ? ' (v' + d.lsVersion + ')' : ''))
          : '未检测到桌面端 LS';
        document.getElementById('stOb').textContent = d.onebotConfigured
          ? (d.onebotUrl + ' (' + d.onebotSource + ')')
          : '未配置或未发现';
        const pausedN = Number(d.pausedSessionCount || 0);
        const bgRunningN = Number(d.bgRunningSessionCount || 0);
        const extraParts = [];
        if (bgRunningN > 0) extraParts.push(bgRunningN + ' 后台运行');
        if (pausedN - bgRunningN > 0) extraParts.push((pausedN - bgRunningN) + ' 已挂起');
        document.getElementById('stCount').textContent =
          String(d.activeSessionCount || 0) + ' 个会话' + (extraParts.length > 0 ? ' (' + extraParts.join(', ') + ')' : '');
        document.getElementById('stModel').textContent = (d.defaultModel || 'LS 默认') + ' · ' + (d.archiveOnEnd ? '结束归档' : '保留桌面记录');
        setPill(d.lsOnline && d.onebotConfigured ? 'ok' : '', d.lsOnline && d.onebotConfigured ? '双通道就绪' : '待检查');
      }
      async function loadSessions() {
        const res = await callAction('listSessions');
        const box = document.getElementById('sessionsBox');
        if (!res.ok || !res.result || res.result.ok === false) {
          box.innerHTML = '<div class="empty">读取会话列表失败</div>';
          notifyResize();
          return;
        }
        const list = Array.isArray(res.result.data?.sessions) ? res.result.data.sessions : [];
        if (list.length === 0) {
          box.innerHTML = '<div class="empty">当前没有活跃的连续任务会话。在 QQ 私聊发送 <code>/mt 你好</code> 即可开始。</div>';
          notifyResize();
          return;
        }
        function fmtTime(ts) {
          if (!ts) return '';
          try {
            const d = typeof ts === 'string' ? new Date(ts) : new Date(Number(ts));
            if (isNaN(d.getTime())) return '';
            const p = (v) => String(v).padStart(2, '0');
            return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
          } catch { return ''; }
        }
        const rows = list.map((s) => {
          const st = String(s.status || 'IDLE').toUpperCase();
          const isPaused = Boolean(s.paused);
          const stCls = isPaused
            ? (st === 'RUNNING' ? 'bg-running' : (st === 'CANCELLING' ? 'cancelling' : 'paused'))
            : (st === 'RUNNING' ? 'running' : (st === 'CANCELLING' ? 'cancelling' : 'idle'));
          const stLabel = s.stateLabel || (isPaused
            ? (st === 'RUNNING' ? '后台运行中 (PAUSED + RUNNING)' : (st === 'CANCELLING' ? '后台中断中 (PAUSED + CANCELLING)' : '已挂起 (PAUSED + IDLE)'))
            : (st === 'RUNNING' ? '运行中 (RUNNING)' : (st === 'CANCELLING' ? '中断中 (CANCELLING)' : '待命 (IDLE)')));
          const pausedSub = isPaused && s.pausedAt
            ? '<span class="sub-meta">' + (st === 'RUNNING' ? '切后台于 ' : '挂起于 ') + esc(fmtTime(s.pausedAt)) + '</span>'
            : '';
          const toggleBtn = isPaused
            ? '<button class="ok" data-resume="' + esc(s.sessionKey) + '">接回</button>'
            : '<button class="warn" data-pause="' + esc(s.sessionKey) + '">' + (st === 'RUNNING' ? '切后台' : '挂起') + '</button>';
          return '<tr>'
            + '<td>' + esc(s.sessionId) + '</td>'
            + '<td>' + esc(s.kind === 'group' ? '群聊' : '私聊') + '</td>'
            + '<td><span class="status-badge ' + stCls + '">' + esc(stLabel) + '</span>' + pausedSub + '</td>'
            + '<td>' + esc(s.turnCount) + ' 轮 / 排队 ' + esc(s.queuedCount) + '</td>'
            + '<td><code>' + esc(s.conversationIdShort) + '</code></td>'
            + '<td><div class="btn-group">' + toggleBtn + '<button class="danger" data-end="' + esc(s.sessionKey) + '">结束</button></div></td>'
            + '</tr>';
        }).join('');
        box.innerHTML = '<table><thead><tr><th>编号</th><th>场景</th><th>状态</th><th>进度</th><th>会话 ID</th><th>操作</th></tr></thead><tbody>' + rows + '</tbody></table>';
        box.querySelectorAll('button[data-pause]').forEach((btn) => {
          btn.onclick = async () => {
            const key = btn.getAttribute('data-pause');
            btn.disabled = true;
            const r = await callAction('pauseSession', { sessionKey: key });
            if (r.ok && r.result && r.result.ok) {
              showBanner(true, r.result.message || '已挂起会话');
              await Promise.all([loadEnv(), loadSessions()]);
            } else {
              showBanner(false, r.error || r.result?.error || '挂起失败');
              btn.disabled = false;
            }
          };
        });
        box.querySelectorAll('button[data-resume]').forEach((btn) => {
          btn.onclick = async () => {
            const key = btn.getAttribute('data-resume');
            btn.disabled = true;
            const r = await callAction('resumeSession', { sessionKey: key });
            if (r.ok && r.result && r.result.ok) {
              showBanner(true, r.result.message || '已恢复会话');
              await Promise.all([loadEnv(), loadSessions()]);
            } else {
              showBanner(false, r.error || r.result?.error || '恢复失败');
              btn.disabled = false;
            }
          };
        });
        box.querySelectorAll('button[data-end]').forEach((btn) => {
          btn.onclick = async () => {
            const key = btn.getAttribute('data-end');
            btn.disabled = true;
            const r = await callAction('forceEndSession', { sessionKey: key });
            if (r.ok && r.result && r.result.ok) {
              showBanner(true, r.result.message || '已强制结束会话');
              await Promise.all([loadEnv(), loadSessions()]);
            } else {
              showBanner(false, r.error || r.result?.error || '操作失败');
              btn.disabled = false;
            }
          };
        });
        notifyResize();
      }
      document.getElementById('btnRefresh').onclick = async () => {
        await Promise.all([loadEnv(), loadSessions()]);
        showBanner(true, '已刷新环境状态与活跃会话列表');
      };
      document.getElementById('btnTest').onclick = async () => {
        setPill('', '正在测试双通道...');
        const r = await callAction('testConnections');
        if (r.ok && r.result && r.result.ok) {
          setPill('ok', 'LS & OneBot 均在线');
          showBanner(true, r.result.message || '连通测试通过');
        } else {
          setPill('err', '部分通道未连通');
          showBanner(false, r.result?.message || r.result?.error || r.error || '测试失败');
        }
        await loadEnv();
      };
      Promise.all([loadEnv(), loadSessions()]).then(notifyResize);
    })();
  <\/script>
</body>
</html>`;
}

export const extension = {
  ...EXTENSION_META,

  settings: [
    {
      key: 'onebotHttpUrl',
      label: 'OneBot v11 HTTP 地址（留空自动发现）',
      type: 'text',
      default: '',
      placeholder: 'http://127.0.0.1:3000',
      description:
        '留空时自动从环境变量、qq-file-bridge 配置、agy-hakimipara 配置或 NapCat / Lagrange / LLOneBot 本地配置发现正向 HTTP 地址（仅允许回环地址）。',
    },
    {
      key: 'onebotTokenEnv',
      label: 'OneBot Token 环境变量名（可选）',
      type: 'text',
      default: DEFAULT_TOKEN_ENV_NAME,
      placeholder: `默认 ${DEFAULT_TOKEN_ENV_NAME}`,
      description: '若 OneBot HTTP 开启了 Bearer Token，可将其存于环境变量并在此填写变量名。',
    },
    {
      key: 'onebotTokenFile',
      label: 'OneBot Token 文件路径（可选）',
      type: 'text',
      default: '',
      placeholder: '可选：存放单行 Token 的只读文件路径',
      description: '从本机只读文件读取 Bearer Token（绝不在日志或界面回显）。',
    },
    {
      key: 'onebotConfigDir',
      label: 'OneBot 框架配置目录（可选）',
      type: 'text',
      default: '',
      placeholder: '可选：NapCat config/、Lagrange 或 LLOneBot 配置目录',
      description: '用于自动发现 NapCat (onebot11_*.json)、Lagrange (appsettings.json) 或 LLOneBot (config_*.json)。',
    },
    {
      key: 'ownerQQ',
      label: '主人 QQ 号（可选）',
      type: 'text',
      default: '',
      placeholder: '留空自动读取 agy-hakimipara 配置中的主人 QQ',
      description: '用于鉴权与私聊回推目标兜底。',
    },
    {
      key: 'defaultModel',
      label: '默认模型（留空使用桌面端默认）',
      type: 'text',
      default: '',
      placeholder: '留空自动使用 Antigravity LS 默认模型，或填 pro / flash',
      description: '新建连续任务会话时的默认模型，可在命令中用 --pro / --flash 临时覆盖。',
    },
    {
      key: 'endPhrases',
      label: '私聊快捷结束词（逗号分隔）',
      type: 'text',
      default: '结束,结束任务,退出连续任务',
      placeholder: '结束,结束任务,退出连续任务',
      description: '私聊处于连续任务模式时，主人直接发送上述任意短语即可立即结束会话并恢复日常聊天。',
    },
    {
      key: 'archiveOnEnd',
      label: '结束会话时自动归档桌面端记录',
      type: 'boolean',
      default: false,
      description: '开启后在 /mt-end 且会话处于 IDLE 时将对应 Antigravity 会话标记为已归档（默认保留以便桌面继续查看）。',
    },
    {
      key: 'maxQueueDepth',
      label: '单会话最大排队追问数',
      type: 'number',
      default: 5,
      min: 1,
      max: 20,
      step: 1,
      description: '当上一轮仍在执行时允许排队的后续追问上限（1–20，默认 5）。',
    },
    {
      key: 'maxChunkChars',
      label: 'QQ 单条回复分段字数上限',
      type: 'number',
      default: 1500,
      min: 200,
      max: 4000,
      step: 100,
      description: '超长回复按段落自动拆分发送，同时自动转义 [CQ: 防止误注入。',
    },
  ],

  commands: {
    '/mt': handleMtCommand,
    '/连续': handleMtCommand,
    '/mt-pause': handleMtPauseCommand,
    '/暂停': handleMtPauseCommand,
    '/mt-continue': handleMtContinueCommand,
    '/mt-resume': handleMtContinueCommand,
    '/继续': handleMtContinueCommand,
    '/mt-cancel': handleMtCancelCommand,
    '/中断': handleMtCancelCommand,
    '/mt-end': handleMtEndCommand,
    '/结束': handleMtEndCommand,
    '/mt-status': handleMtStatusCommand,
    '/mt-new': handleMtNewCommand,
  },

  hooks: {
    onMessage: async (ctx) => {
      const cfg = ctx?.config || {};
      const sessionKey = String(ctx?.sessionKey || '').trim();
      if (!sessionKey) return {};

      const baseDirs = resolveBaseDirs(ctx?.extensionDir || '', ctx?._stateDirOverride || '');
      const obCfg = resolveOneBotConfig(buildOneBotOverrides(cfg, baseDirs));
      if (!isOwnerContext(ctx, cfg, obCfg.ownerQQ)) {
        return {};
      }

      const active = getSession(baseDirs.stateDir, sessionKey);
      if (!active) return {};

      // When paused === true, let ALL plain messages (including end phrases like "结束") pass straight through to normal cat chat.
      if (active.paused) return {};

      // Safety: in group chat, do NOT hijack plain messages; owner uses /mt <prompt>
      const isGroup =
        String(ctx?.kind || '').toLowerCase() === 'group' || /group[:_]\d+/i.test(sessionKey);
      if (isGroup) return {};

      const plainText = String(ctx?.text ?? '').trim();
      if (!plainText) return {};

      // Check configured end phrases
      if (matchesEndPhrase(plainText, cfg.endPhrases)) {
        const res = await performEndSession({ baseDirs, config: cfg, sessionKey });
        const archHint = res.archived ? '（已归档桌面会话）' : '';
        return {
          block: true,
          reply: `✅ 连续任务会话 [${active.sessionId}] 已结束${archHint}，已恢复日常聊天~`,
        };
      }

      const maxQueueDepth = Math.max(1, Math.min(20, Number(cfg.maxQueueDepth) || 5));
      const enq = enqueuePrompt(baseDirs.stateDir, sessionKey, {
        text: plainText,
        maxQueueDepth,
      });
      if (!enq.ok) {
        return { block: true, reply: `⚠️ ${enq.error}` };
      }

      ensureWorkerRunning({
        baseDirs,
        config: cfg,
        sessionKey,
        session: enq.session,
        noSpawn: Boolean(ctx?._noSpawn || sessionKey === 'console:test'),
      });

      if (active.status === 'RUNNING') {
        return {
          block: true,
          reply: `⏳ 上一轮仍在执行，已加入队列（当前排队 ${enq.queueDepth} 条），完成后自动继续~`,
        };
      }

      const nextRound = (Number(active.turnCount) || 0) + 1;
      return {
        block: true,
        reply: `⚡ 已收到追问（第 ${nextRound} 轮），继续执行中...`,
      };
    },

    onConfigChange: async ({ config, log }) => {
      const url = normalizeUrl(config?.onebotHttpUrl || '');
      if (url && !isAllowedLoopbackHttpUrl(url) && typeof log === 'function') {
        log('[agy-multiturn] 警告：OneBot v11 HTTP 地址仅允许本机回环地址 (127.0.0.1 / localhost / ::1)');
      }
    },
  },

  setupGuide({ config, extensionDir }) {
    const baseDirs = resolveBaseDirs(extensionDir);
    const obCfg = resolveOneBotConfig(buildOneBotOverrides(config, baseDirs));
    const sessions = listSessions(baseDirs.stateDir);
    return {
      title: `AGY 连续任务 · 多轮对话桥引导 (v${EXTENSION_META.version})`,
      summary:
        '通过 /mt 或 /连续 开启持久多轮 Antigravity 远程任务会话：私聊直接发送普通消息即可持续追问同一会话（无超时断崖），支持 /mt-pause 随时切后台继续跑或挂起恢复日常聊天、/mt-continue 无缝接回原任务、/mt-cancel 单轮中断与 /mt-end 彻底结束。',
      notice:
        '隐私与安全说明：仅主人/管理员可操作；群聊绝不劫持普通消息；所有后台任务通过独立进程执行不阻塞 3s 钩子，绝不写入猫猫沙盒登记表，也不在日志中输出真实 Token。',
      panelAction: 'renderPanel',
      panelTitle: 'AGY 连续任务 · 可视化控制台',
      panelHeight: 620,
      checks: [
        {
          id: 'onebot-http',
          label: 'OneBot v11 正向 HTTP 回环地址',
          status: obCfg.onebotUrlValid ? 'ok' : 'missing',
          detail: obCfg.onebotUrlValid
            ? `已就绪 (${obCfg.onebotUrl}，来源：${obCfg.onebotSource})`
            : '未自动发现本机 OneBot v11 HTTP 地址，请在下方设置填写或启用正向 HTTP Server',
          actionId: 'testConnections',
          actionLabel: '测试双通道连通性',
        },
        {
          id: 'active-sessions',
          label: '活跃连续任务会话',
          status: 'info',
          detail: `当前共 ${sessions.length} 个活跃会话`,
          actionId: 'listSessions',
          actionLabel: '刷新会话列表',
        },
      ],
      steps: [
        {
          title: '第 1 步：保持 Antigravity 桌面客户端与 OneBot v11 HTTP 运行',
          detail: '扩展自动发现本机 Antigravity Language Server 与 NapCat / LLOneBot / Lagrange 正向 HTTP 服务。',
          actionId: 'testConnections',
          actionLabel: '测试双通道连通性',
        },
        {
          title: '第 2 步：在 QQ 私聊发送 /mt <任务内容> 开启连续任务',
          detail: '开启后可直接发普通消息持续追问；发送 /mt-pause 随时挂起恢复日常聊天，/mt-continue 恢复原任务，发送「结束」或 /mt-end 彻底结束。',
        },
      ],
    };
  },

  actions: {
    checkEnv: {
      label: '检查运行环境',
      description: '检测 Antigravity Desktop LS、OneBot v11 自动发现配置与活跃会话数量',
      timeoutMs: 8_000,
      run: async ({ config, extensionDir }) => {
        const baseDirs = resolveBaseDirs(extensionDir);
        const obCfg = resolveOneBotConfig(buildOneBotOverrides(config, baseDirs));
        const ls = await discoverLanguageServer({ homeDir: baseDirs.realHomeDir, timeoutMs: 1800 }).catch(
          () => null,
        );
        const sessions = listSessions(baseDirs.stateDir);
        return {
          ok: true,
          message: [
            `Antigravity LS: ${ls ? `在线 (127.0.0.1:${ls.port})` : '未检测到'}`,
            `OneBot: ${obCfg.onebotUrlValid ? obCfg.onebotUrl : '未发现'}`,
            `活跃会话: ${sessions.length}`,
          ].join(' · '),
          data: {
            version: EXTENSION_META.version,
            lsOnline: Boolean(ls),
            lsPort: ls?.port || null,
            lsVersion: ls?.version || '',
            lsProduct: ls?.product || '',
            onebotConfigured: obCfg.onebotUrlValid,
            onebotUrl: obCfg.onebotUrl || null,
            onebotSource: obCfg.onebotSource,
            hasToken: obCfg.hasToken,
            tokenSource: obCfg.tokenSource,
            ownerQQConfigured: Boolean(obCfg.ownerQQ),
            defaultModel: String(config?.defaultModel || '').trim(),
            archiveOnEnd: Boolean(config?.archiveOnEnd),
            activeSessionCount: sessions.length,
            pausedSessionCount: sessions.filter((s) => Boolean(s.paused)).length,
            bgRunningSessionCount: sessions.filter((s) => Boolean(s.paused) && s.status === 'RUNNING').length,
          },
        };
      },
    },

    listSessions: {
      label: '列出活跃连续会话',
      description: '查看当前磁盘持久化的所有连续任务会话',
      run: async ({ extensionDir }) => {
        const baseDirs = resolveBaseDirs(extensionDir);
        const sessions = listSessions(baseDirs.stateDir).map((s) => ({
          sessionId: s.sessionId,
          sessionKey: s.sessionKey,
          kind: s.kind,
          status: s.status,
          paused: Boolean(s.paused),
          pausedAt: s.pausedAt || null,
          stateLabel: describeSessionState(s),
          turnCount: Number(s.turnCount) || 0,
          queuedCount: Array.isArray(s.pendingQueue) ? s.pendingQueue.length : 0,
          model: s.model || 'LS默认',
          conversationIdShort: shortConvId(s.conversationId),
          workerAlive: Boolean(s.workerPid && isPidAlive(s.workerPid)),
          updatedAt: s.updatedAt,
          lastSummary: s.lastSummary || '',
        }));
        return {
          ok: true,
          message: `当前共有 ${sessions.length} 个活跃连续任务会话`,
          data: { count: sessions.length, sessions },
        };
      },
    },

    pauseSession: {
      label: '切后台 / 挂起指定会话',
      description: '将指定 sessionKey 切回日常聊天态（不中断正在执行的后台轮次，完成后自动通知）',
      run: async ({ extensionDir, payload }) => {
        const key = String(payload?.sessionKey || '').trim();
        if (!key) return { ok: false, error: '缺少 sessionKey 参数' };
        const baseDirs = resolveBaseDirs(extensionDir);
        const res = performPauseSession({ baseDirs, sessionKey: key });
        if (!res.found) {
          return { ok: false, error: `未找到活跃会话：${key}` };
        }
        return {
          ok: true,
          message: res.isRunning
            ? `连续任务会话 [${res.session.sessionId}] 已切到后台继续运行，前台已回日常聊天`
            : `已挂起连续任务会话 [${res.session.sessionId}]（上下文已保留）`,
          data: {
            sessionId: res.session.sessionId,
            status: res.session.status,
            paused: res.session.paused,
            pausedAt: res.session.pausedAt,
            isRunning: res.isRunning,
          },
        };
      },
    },

    resumeSession: {
      label: '接回指定会话',
      description: '将后台运行中或已挂起的连续任务会话接回前台活跃状态',
      run: async ({ config, extensionDir, payload }) => {
        const key = String(payload?.sessionKey || '').trim();
        if (!key) return { ok: false, error: '缺少 sessionKey 参数' };
        const baseDirs = resolveBaseDirs(extensionDir);
        const res = performResumeSession({ baseDirs, sessionKey: key });
        if (!res.found) {
          return { ok: false, error: `未找到会话：${key}` };
        }
        if (res.wasPaused && res.session.status === 'IDLE' && res.queuedCount > 0) {
          ensureWorkerRunning({
            baseDirs,
            config: config || {},
            sessionKey: key,
            session: res.session,
            noSpawn: key === 'console:test',
          });
        }
        return {
          ok: true,
          message: res.wasPaused
            ? `已接回连续任务会话 [${res.session.sessionId}] (${describeSessionState(res.session)})`
            : `连续任务会话 [${res.session.sessionId}] 当前已处于前台活跃状态 (${describeSessionState(res.session)})`,
          data: {
            sessionId: res.session.sessionId,
            status: res.session.status,
            paused: res.session.paused,
            wasPaused: res.wasPaused,
          },
        };
      },
    },

    forceEndSession: {
      label: '强制结束指定会话',
      description: '中止并移除指定 sessionKey 的活跃连续任务会话',
      run: async ({ config, extensionDir, payload }) => {
        const key = String(payload?.sessionKey || '').trim();
        if (!key) return { ok: false, error: '缺少 sessionKey 参数' };
        const baseDirs = resolveBaseDirs(extensionDir);
        const res = await performEndSession({ baseDirs, config, sessionKey: key });
        if (!res.found) {
          return { ok: false, error: `未找到活跃会话：${key}` };
        }
        return {
          ok: true,
          message: `已强制结束连续任务会话 [${res.session.sessionId}]`,
          data: { sessionId: res.session.sessionId, archived: res.archived },
        };
      },
    },

    testConnections: {
      label: '测试双通道连通性',
      description: '同时探测 Antigravity Desktop LS 与 OneBot v11 HTTP 在线状态',
      timeoutMs: 12_000,
      run: async ({ config, extensionDir }) => {
        const baseDirs = resolveBaseDirs(extensionDir);
        const obOverrides = buildOneBotOverrides(config, baseDirs);
        const [ls, ob] = await Promise.all([
          discoverLanguageServer({ homeDir: baseDirs.realHomeDir, timeoutMs: 2500 }).catch(() => null),
          getStatusAndVersion(obOverrides, { timeoutMs: 5000 }),
        ]);
        const bothOk = Boolean(ls && ob.ok);
        return {
          ok: bothOk,
          message: [
            `Antigravity LS: ${ls ? `✅ 在线 (127.0.0.1:${ls.port})` : '❌ 未在线'}`,
            `OneBot v11: ${ob.ok ? `✅ ${ob.backendLabel} 在线 (${ob.latencyMs}ms)` : `❌ ${ob.error}`}`,
          ].join(' ｜ '),
          data: {
            ls: ls ? { online: true, port: ls.port, version: ls.version, product: ls.product } : { online: false },
            onebot: ob,
          },
        };
      },
    },

    renderPanel: {
      label: '渲染内嵌沙箱面板 HTML',
      description: '返回运行于隔离沙箱 iframe 中的连续任务控制台页面',
      hidden: true,
      run: async () => ({
        ok: true,
        html: buildSandboxPanelHtml(),
      }),
    },
  },
};

export default extension;
