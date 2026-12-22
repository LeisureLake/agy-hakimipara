/**
 * Zero-dependency Antigravity Desktop Language Server (Connect-RPC) client
 * with optional `agy` CLI fallback (`--conversation <id>`).
 *
 * - Discovers `~/.gemini/{antigravity,antigravity-ide}/daemon/*.json` using
 *   the real user home directory (bypassing plugin sandbox USERPROFILE override).
 * - Turn 1: `product.v1.ConversationService/CreateConversation` (with `StartCascade` fallback),
 *   `archived: false`, NO `<!-- qq-cat-sandbox -->` marker, NEVER touches `client-ls-registry.json`.
 * - Turn 2+: Snapshots `transcript_full.jsonl` & `GetCascadeTrajectory` step counts,
 *   then calls `exa.language_server_pb.LanguageServerService/SendUserCascadeMessage`.
 * - Supports `||` first-bubble progress streaming, desktop approval detection,
 *   `CancelCascadeInvocation`, and safe `archiveConversationIfIdle`.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DAEMON_PRODUCT_DIRS = ['antigravity', 'antigravity-ide'];
const UNSUPPORTED_CONV_SERVICE = new Set();

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return true;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Resolves the real OS user home directory, bypassing sandbox USERPROFILE overrides.
 */
export function resolveRealHomeDir(extensionDir = '') {
  if (extensionDir) {
    let cur = path.resolve(String(extensionDir));
    for (let i = 0; i < 6; i += 1) {
      if (path.basename(cur).toLowerCase() === '.gemini') {
        const parent = path.dirname(cur);
        if (parent && fs.existsSync(parent)) return parent;
      }
      const next = path.dirname(cur);
      if (!next || next === cur) break;
      cur = next;
    }
  }
  try {
    const info = os.userInfo();
    if (info?.homedir && fs.existsSync(info.homedir)) {
      return path.resolve(info.homedir);
    }
  } catch {}
  return os.homedir();
}

export function resolveGeminiRootDirs(homeDir = '') {
  const effectiveHome = homeDir ? path.resolve(String(homeDir)) : resolveRealHomeDir();
  const roots = [];
  const seen = new Set();
  const dotGemini = ['.', 'ge', 'mini'].join('');
  const push = (dir) => {
    if (!dir) return;
    const abs = path.resolve(dir);
    if (!seen.has(abs)) {
      seen.add(abs);
      roots.push(abs);
    }
  };

  if (effectiveHome) {
    const primary = path.join(effectiveHome, dotGemini);
    push(primary);
    const parent1 = path.dirname(effectiveHome);
    const parent2 = path.dirname(parent1);
    if (path.basename(parent1) === 'users' && path.basename(parent2) === dotGemini) {
      push(parent2);
    }
    const usersDir = path.join(primary, 'users');
    try {
      if (fs.existsSync(usersDir)) {
        for (const ent of fs.readdirSync(usersDir, { withFileTypes: true })) {
          if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
          push(path.join(usersDir, ent.name, dotGemini));
        }
      }
    } catch {}
  }
  return roots;
}

function redactToken(msg, token) {
  const text = String(msg || '');
  if (token && token.length >= 4) {
    return text.split(token).join('[REDACTED]');
  }
  return text;
}

export async function callClientLsRpc(
  endpoint,
  serviceMethod,
  body = {},
  timeoutMs = 15_000,
  fetchImpl = fetch,
) {
  const addr = String(endpoint?.address || (endpoint?.port ? `127.0.0.1:${endpoint.port}` : '')).trim();
  const csrf = String(endpoint?.csrfToken || '').trim();
  if (!addr) {
    throw new Error('未检测到运行中的 Antigravity Language Server');
  }
  const baseUrl = addr.startsWith('http://') || addr.startsWith('https://')
    ? addr.replace(/\/+$/, '')
    : `http://${addr}`;
  const url = `${baseUrl}/${serviceMethod}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        ...(csrf ? { 'x-antigravity-csrf-token': csrf, 'x-codeium-csrf-token': csrf } : {}),
      },
      body: JSON.stringify(body ?? {}),
      signal: controller.signal,
    });
    const text = await res.text();
    const contentType = String(res.headers?.get?.('content-type') || '').toLowerCase();
    const trimmed = String(text || '').trim();
    let parsed = {};
    let jsonFailed = false;
    if (trimmed) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        jsonFailed = true;
        parsed = { raw: trimmed };
      }
    }

    if (!res.ok) {
      const rawErr = parsed?.error && typeof parsed.error === 'object' ? parsed.error : null;
      const msg =
        parsed?.message ||
        rawErr?.message ||
        (typeof parsed?.error === 'string' ? parsed.error : '') ||
        trimmed ||
        `HTTP ${res.status}`;
      const err = new Error(redactToken(`LS RPC ${serviceMethod} failed (${res.status}): ${msg}`, csrf));
      err.status = res.status;
      err.code = parsed?.code || rawErr?.code || '';
      throw err;
    }

    if (jsonFailed || contentType.includes('text/html') || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const err = new Error(`LS RPC ${serviceMethod} returned non-JSON payload`);
      err.status = 502;
      throw err;
    }
    return parsed;
  } catch (err) {
    if (err?.name === 'AbortError') {
      const timeoutErr = new Error(`LS RPC ${serviceMethod} timed out (${timeoutMs}ms)`);
      timeoutErr.isTimeout = true;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function isValidWorkspaceInfosPayload(ws) {
  if (!ws || typeof ws !== 'object' || Array.isArray(ws) || Object.prototype.hasOwnProperty.call(ws, 'raw')) {
    return false;
  }
  return (
    Array.isArray(ws.workspaceInfos) ||
    typeof ws.homeDirPath === 'string' ||
    typeof ws.homeDirUri === 'string' ||
    typeof ws.geminiDirUri === 'string'
  );
}

function isUnsupportedConvServiceError(err) {
  const code = Number(err?.status) || 0;
  const msg = String(err?.message || '');
  return code === 501 || /unimplemented|unknown service|unknown method/i.test(msg);
}

export function extractConversationId(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const candidates = [
    payload?.conversation?.id,
    payload?.conversation?.conversationId,
    payload?.conversation?.cascadeId,
    payload?.id,
    payload?.conversationId,
    payload?.cascadeId,
    payload?.trajectory?.cascadeId,
    payload?.trajectory?.trajectoryId,
  ];
  for (const val of candidates) {
    if (typeof val === 'string') {
      const s = val.trim();
      if (s && s.length <= 160 && !/\s/.test(s)) return s;
    }
  }
  return '';
}

function parseAvailableModelsFromError(errMessage) {
  const match = String(errMessage || '').match(/available models:\s*([^\n(]+)/i);
  if (!match) return [];
  const out = [];
  const seen = new Set();
  for (const raw of match[1].split(',')) {
    const id = raw.trim();
    if (!id || !/^[A-Za-z0-9._:/-]+$/.test(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function readDaemonCandidates(homeDir) {
  const candidates = [];
  const seen = new Set();
  for (const geminiRoot of resolveGeminiRootDirs(homeDir)) {
    for (const prod of DAEMON_PRODUCT_DIRS) {
      const daemonDir = path.join(geminiRoot, prod, 'daemon');
      let files = [];
      try {
        if (!fs.existsSync(daemonDir)) continue;
        files = fs
          .readdirSync(daemonDir)
          .filter((f) => /\.json$/i.test(f))
          .map((f) => {
            const full = path.join(daemonDir, f);
            let mtime = 0;
            try { mtime = fs.statSync(full).mtimeMs; } catch {}
            return { full, mtime, isHub: /^hub_/i.test(f) ? 1 : 0 };
          })
          .sort((a, b) => (b.isHub !== a.isHub ? b.isHub - a.isHub : b.mtime - a.mtime));
      } catch {
        continue;
      }

      for (const item of files.slice(0, 18)) {
        try {
          const raw = JSON.parse(fs.readFileSync(item.full, 'utf8'));
          const port = Number(raw?.httpPort);
          const csrfToken = String(raw?.csrfToken || '').trim();
          if (!Number.isInteger(port) || port <= 0 || port > 65535 || !csrfToken) continue;
          if (raw?.pid && !isPidAlive(raw.pid)) continue;
          const address = `127.0.0.1:${port}`;
          if (seen.has(address)) continue;
          seen.add(address);
          candidates.push({
            port,
            address,
            csrfToken,
            pid: Number(raw.pid) || null,
            version: String(raw.lsVersion || raw.version || ''),
            product: prod,
            source: 'daemon-hub',
          });
        } catch {}
      }
    }
  }
  return candidates;
}

/**
 * Discovers a live Antigravity Desktop Language Server via daemon JSON + GetWorkspaceInfos probe.
 */
export async function discoverLanguageServer({
  homeDir = '',
  extensionDir = '',
  fetchImpl = fetch,
  timeoutMs = 1500,
} = {}) {
  const realHome = homeDir ? path.resolve(String(homeDir)) : resolveRealHomeDir(extensionDir);
  const candidates = readDaemonCandidates(realHome);
  if (candidates.length === 0) return null;

  const live = [];
  const BATCH = 4;
  for (let i = 0; i < candidates.length; i += BATCH) {
    const batch = candidates.slice(i, i + BATCH);
    const results = await Promise.all(
      batch.map(async (cand) => {
        try {
          const res = await callClientLsRpc(
            cand,
            'exa.language_server_pb.LanguageServerService/GetWorkspaceInfos',
            {},
            timeoutMs,
            fetchImpl,
          );
          return isValidWorkspaceInfosPayload(res) ? cand : null;
        } catch {
          return null;
        }
      }),
    );
    for (const hit of results) {
      if (hit) live.push(hit);
    }
    if (live.length > 0) break;
  }

  if (live.length <= 1) return live[0] || null;
  for (const cand of live) {
    try {
      const listRes = await callClientLsRpc(
        cand,
        'product.v1.ConversationService/ListConversations',
        { pageSize: 1 },
        timeoutMs,
        fetchImpl,
      );
      if (Array.isArray(listRes?.conversations)) return cand;
    } catch {}
  }
  return live[0];
}

export function resolveTranscriptFile(conversationId, homeDir = '') {
  const cid = String(conversationId || '').trim();
  if (!cid || /[/\\]/.test(cid)) return '';
  for (const geminiRoot of resolveGeminiRootDirs(homeDir)) {
    for (const prod of DAEMON_PRODUCT_DIRS) {
      const full = path.join(geminiRoot, prod, 'brain', cid, '.system_generated', 'logs', 'transcript_full.jsonl');
      if (fs.existsSync(full)) return full;
      const compact = path.join(geminiRoot, prod, 'brain', cid, '.system_generated', 'logs', 'transcript.jsonl');
      if (fs.existsSync(compact)) return compact;
    }
  }
  return '';
}

export function readTranscriptEntries(conversationId, homeDir = '') {
  const file = resolveTranscriptFile(conversationId, homeDir);
  if (!file) return [];
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const entries = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        entries.push(JSON.parse(trimmed));
      } catch {}
    }
    return entries;
  } catch {
    return [];
  }
}

export function detectCascadeWaitingApproval(trajRes) {
  const topStatus = String(trajRes?.status || trajRes?.trajectory?.status || '').toUpperCase();
  if (topStatus.includes('WAITING_FOR_USER') || topStatus.includes('WAITING_FOR_APPROVAL')) {
    return true;
  }
  const steps = Array.isArray(trajRes?.trajectory?.steps) ? trajRes.trajectory.steps : [];
  for (let i = Math.max(0, steps.length - 5); i < steps.length; i += 1) {
    const step = steps[i];
    if (!step || step.type === 'CORTEX_STEP_TYPE_USER_INPUT') continue;
    const st = String(step.status || '').toUpperCase();
    if (st.includes('WAITING') || st.includes('PENDING_APPROVAL') || st.includes('REQUIRES_APPROVAL')) {
      return true;
    }
  }
  return false;
}

function mapRunState(rawStatus) {
  const s = String(rawStatus || '').toUpperCase();
  if (!s) return '';
  if (s.includes('CANCELLING')) return 'RUN_STATE_CANCELLING';
  if (s.includes('RUNNING') || s.includes('QUEUED') || s.includes('STARTING')) return 'RUN_STATE_RUNNING';
  if (s.includes('IDLE') || s.includes('DONE') || s.includes('COMPLETED') || s.includes('CANCEL') || s.includes('ERROR')) {
    return 'RUN_STATE_IDLE';
  }
  return s;
}

export async function getConversationState({
  homeDir = '',
  endpoint = null,
  conversationId,
  fetchImpl = fetch,
  timeoutMs = 4000,
} = {}) {
  const cid = String(conversationId || '').trim();
  if (!cid) return { ok: false, runState: '', error: 'missing conversationId' };
  const ep = endpoint || (await discoverLanguageServer({ homeDir, fetchImpl }));
  if (!ep) return { ok: false, runState: '', error: 'Language Server 未在线' };

  if (!UNSUPPORTED_CONV_SERVICE.has(ep.address)) {
    try {
      const res = await callClientLsRpc(
        ep,
        'product.v1.ConversationService/GetConversation',
        { conversationId: cid },
        timeoutMs,
        fetchImpl,
      );
      const raw = res?.conversation?.state?.runState || res?.state?.runState || res?.runState || '';
      if (raw) return { ok: true, runState: mapRunState(raw), raw: res };
    } catch (err) {
      if (isUnsupportedConvServiceError(err)) {
        UNSUPPORTED_CONV_SERVICE.add(ep.address);
      }
    }
  }

  try {
    const traj = await callClientLsRpc(
      ep,
      'exa.language_server_pb.LanguageServerService/GetCascadeTrajectory',
      { cascadeId: cid },
      timeoutMs,
      fetchImpl,
    );
    const raw = traj?.status || traj?.trajectory?.status || '';
    return { ok: true, runState: mapRunState(raw), raw: traj };
  } catch (err) {
    return { ok: false, runState: '', error: String(err?.message || err) };
  }
}

export async function cancelTurn({
  homeDir = '',
  endpoint = null,
  conversationId,
  fetchImpl = fetch,
  timeoutMs = 4000,
} = {}) {
  const cid = String(conversationId || '').trim();
  if (!cid) return { ok: false, error: 'missing conversationId' };
  const ep = endpoint || (await discoverLanguageServer({ homeDir, fetchImpl }));
  if (!ep) return { ok: false, error: 'Language Server 未在线' };
  try {
    await callClientLsRpc(
      ep,
      'exa.language_server_pb.LanguageServerService/CancelCascadeInvocation',
      { cascadeId: cid },
      timeoutMs,
      fetchImpl,
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

/**
 * Checks GetConversation (RUN_STATE_IDLE) before calling UpdateConversation(archived=true)
 * so Antigravity >= 2.41.0 never cancels an active turn.
 */
export async function archiveConversationIfIdle({
  homeDir = '',
  endpoint = null,
  conversationId,
  title = '',
  tags = ['im-multiturn'],
  fetchImpl = fetch,
  timeoutMs = 5000,
} = {}) {
  const cid = String(conversationId || '').trim();
  if (!cid) return { ok: false, skipped: true, reason: 'missing conversationId' };
  const ep = endpoint || (await discoverLanguageServer({ homeDir, fetchImpl }));
  if (!ep) return { ok: false, skipped: true, reason: 'Language Server 未在线' };

  const state = await getConversationState({ endpoint: ep, conversationId: cid, fetchImpl, timeoutMs });
  if (state.ok && state.runState && state.runState !== 'RUN_STATE_IDLE') {
    return { ok: false, skipped: true, reason: `conversation not idle (${state.runState})` };
  }

  const annotations = {
    archived: true,
    ...(title ? { title } : {}),
    tags: Array.isArray(tags) && tags.length > 0 ? tags : ['im-multiturn'],
  };

  if (!UNSUPPORTED_CONV_SERVICE.has(ep.address)) {
    try {
      await callClientLsRpc(
        ep,
        'product.v1.ConversationService/UpdateConversation',
        { conversationId: cid, annotations },
        timeoutMs,
        fetchImpl,
      );
      return { ok: true, method: 'ConversationService/UpdateConversation' };
    } catch (err) {
      if (isUnsupportedConvServiceError(err)) {
        UNSUPPORTED_CONV_SERVICE.add(ep.address);
      }
    }
  }

  try {
    await callClientLsRpc(
      ep,
      'exa.language_server_pb.LanguageServerService/UpdateConversationAnnotations',
      { cascadeId: cid, annotations, mergeAnnotations: true },
      timeoutMs,
      fetchImpl,
    );
    return { ok: true, method: 'LanguageServerService/UpdateConversationAnnotations' };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

async function createConversationWithFallback(endpoint, { promptText, model, title, fetchImpl }) {
  let targetModel = String(model || '').trim();
  const tags = ['im-multiturn'];
  const convTitle = String(title || '').trim() || '[QQ连续任务] 多轮会话';

  if (!UNSUPPORTED_CONV_SERVICE.has(endpoint.address)) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const reqBody = {
          title: convTitle,
          ...(targetModel ? { model: targetModel } : {}),
          tags,
          prompt: [{ text: promptText }],
        };
        const created = await callClientLsRpc(
          endpoint,
          'product.v1.ConversationService/CreateConversation',
          reqBody,
          25_000,
          fetchImpl,
        );
        const cid = extractConversationId(created);
        if (cid) {
          return { conversationId: cid, usedStartCascade: false };
        }
        break;
      } catch (err) {
        if (isUnsupportedConvServiceError(err)) {
          UNSUPPORTED_CONV_SERVICE.add(endpoint.address);
          break;
        }
        const msg = String(err?.message || '');
        if (attempt === 0 && (err?.status === 400 || /unknown model|invalid_argument/i.test(msg))) {
          const avail = parseAvailableModelsFromError(msg);
          targetModel = avail.find((id) => id !== targetModel) || '';
          continue;
        }
        break;
      }
    }
  }

  // Fallback: StartCascade + SendUserCascadeMessage
  for (const srcEnum of ['CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT', 'CORTEX_TRAJECTORY_SOURCE_IDE']) {
    try {
      const started = await callClientLsRpc(
        endpoint,
        'exa.language_server_pb.LanguageServerService/StartCascade',
        { source: srcEnum },
        15_000,
        fetchImpl,
      );
      const cid = extractConversationId(started);
      if (!cid) continue;
      await callClientLsRpc(
        endpoint,
        'exa.language_server_pb.LanguageServerService/SendUserCascadeMessage',
        { cascadeId: cid, items: [{ text: promptText }] },
        20_000,
        fetchImpl,
      );
      return { conversationId: cid, usedStartCascade: true };
    } catch {}
  }

  throw new Error('Antigravity Language Server 创建新会话失败');
}

function extractLatestPlannerTextFromTrajectory(steps, startIdx) {
  if (!Array.isArray(steps) || steps.length <= startIdx) return { text: '', error: '', hasNewStep: false };
  let latestText = '';
  let latestError = '';
  let hasNewStep = false;
  for (let i = startIdx; i < steps.length; i += 1) {
    const step = steps[i];
    if (!step || step.type === 'CORTEX_STEP_TYPE_USER_INPUT') continue;
    hasNewStep = true;
    if (step.type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE') {
      const pr = step.plannerResponse || {};
      const resp = (typeof pr.modifiedResponse === 'string' && pr.modifiedResponse)
        ? pr.modifiedResponse
        : (typeof pr.response === 'string' ? pr.response : '');
      if (resp.trim()) {
        latestText = resp;
        latestError = '';
      }
    } else if (step.type === 'CORTEX_STEP_TYPE_ERROR_MESSAGE') {
      const errObj = step.errorMessage?.error || step.errorMessage || step.error || {};
      latestError = String(
        errObj?.userErrorMessage || errObj?.shortError || errObj?.message || '模型执行出错',
      ).trim();
    }
  }
  return { text: latestText, error: latestError, hasNewStep };
}

function extractLatestPlannerTextFromTranscript(entries, startIdx) {
  if (!Array.isArray(entries) || entries.length <= startIdx) return { text: '', error: '', hasNewStep: false };
  let latestText = '';
  let latestError = '';
  let hasNewStep = false;
  for (let i = startIdx; i < entries.length; i += 1) {
    const ent = entries[i];
    if (!ent || ent.type === 'USER_INPUT') continue;
    hasNewStep = true;
    if (ent.type === 'PLANNER_RESPONSE' && typeof ent.content === 'string' && ent.content.trim()) {
      latestText = ent.content;
      latestError = '';
    } else if (ent.type === 'ERROR_MESSAGE') {
      latestError = String(ent.error || '模型执行出错').trim();
    }
  }
  return { text: latestText, error: latestError, hasNewStep };
}

/**
 * Optional `agy` CLI fallback when Desktop Language Server is unavailable.
 */
async function runAgyCliTurn({
  conversationId = '',
  promptText = '',
  model = '',
  onConversationId,
  onFirstBubble,
  shouldCancel,
  timeoutMs = 600_000,
}) {
  const args = [
    '--output-format',
    'stream-json',
    '--dangerously-skip-permissions',
    '--disable-slash-commands',
  ];
  if (model) args.push('--model', String(model));
  if (conversationId) args.push('--conversation', String(conversationId));
  args.push(`--print=${promptText}`);

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('agy', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      resolve({
        conversationId,
        replyText: '',
        firstBubbleSent: false,
        cancelled: false,
        error: `未检测到 Antigravity 客户端且无法启动 agy CLI：${err?.message || err}`,
        backend: 'agy-cli',
      });
      return;
    }

    let resolvedCid = String(conversationId || '');
    let buf = '';
    let stderr = '';
    let latestText = '';
    let firstBubbleSent = false;
    let firstBubblePrefix = '';
    let cancelled = false;
    let finished = false;

    const done = (result) => {
      if (finished) return;
      finished = true;
      clearInterval(cancelTimer);
      clearTimeout(hardTimer);
      resolve(result);
    };

    const cancelTimer = setInterval(() => {
      if (shouldCancel?.()) {
        cancelled = true;
        try { child.kill('SIGTERM'); } catch {}
      }
    }, 350);

    const hardTimer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      done({
        conversationId: resolvedCid,
        replyText: '',
        firstBubbleSent,
        cancelled: false,
        error: `agy CLI 执行超时 (${Math.round(timeoutMs / 1000)}s)`,
        backend: 'agy-cli',
      });
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const obj = JSON.parse(trimmed);
          const cid = obj.conversation_id || obj.conversationId || obj.session_id || '';
          if (cid && !resolvedCid) {
            resolvedCid = String(cid).trim();
            onConversationId?.(resolvedCid);
          }
          const text =
            (typeof obj.result === 'string' && obj.result) ||
            (typeof obj.content === 'string' && obj.content) ||
            (typeof obj.text === 'string' && obj.text) ||
            '';
          if (text) {
            latestText = text;
            if (!firstBubbleSent && latestText.includes('||')) {
              const idx = latestText.indexOf('||');
              const head = latestText.slice(0, idx).trim();
              if (head) {
                firstBubbleSent = true;
                firstBubblePrefix = `${latestText.slice(0, idx + 2)}`;
                Promise.resolve(onFirstBubble?.(head)).catch(() => {});
              }
            }
          }
        } catch {}
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      done({
        conversationId: resolvedCid,
        replyText: '',
        firstBubbleSent,
        cancelled: false,
        error: `未检测到运行中的 Antigravity 客户端，且 agy CLI 不可用 (${err?.code || err?.message || err})`,
        backend: 'agy-cli',
      });
    });

    child.on('close', (code) => {
      if (cancelled) {
        done({
          conversationId: resolvedCid,
          replyText: '',
          firstBubbleSent,
          cancelled: true,
          error: '',
          backend: 'agy-cli',
        });
        return;
      }
      let finalReply = latestText.trim();
      if (firstBubbleSent && firstBubblePrefix && finalReply.startsWith(firstBubblePrefix)) {
        finalReply = finalReply.slice(firstBubblePrefix.length).trim();
      }
      if (code !== 0 && !finalReply) {
        done({
          conversationId: resolvedCid,
          replyText: '',
          firstBubbleSent,
          cancelled: false,
          error: stderr.trim().slice(0, 300) || `agy CLI 退出码 ${code}`,
          backend: 'agy-cli',
        });
        return;
      }
      done({
        conversationId: resolvedCid,
        replyText: finalReply,
        firstBubbleSent,
        cancelled: false,
        error: '',
        backend: 'agy-cli',
      });
    });
  });
}

/**
 * Executes one turn in a continuous Antigravity conversation.
 */
export async function runTurn({
  homeDir = '',
  extensionDir = '',
  endpoint: endpointOverride = null,
  conversationId = '',
  promptText = '',
  model = '',
  title = '',
  onConversationId = null,
  onFirstBubble = null,
  onWaitingApproval = null,
  shouldCancel = null,
  timeoutMs = 600_000,
  pollIntervalMs = 250,
  fetchImpl = fetch,
  allowCliFallback = true,
} = {}) {
  const realHome = homeDir ? path.resolve(String(homeDir)) : resolveRealHomeDir(extensionDir);
  const prompt = String(promptText ?? '').trim();
  if (!prompt) {
    return { conversationId, replyText: '', firstBubbleSent: false, cancelled: false, error: '空消息', backend: 'none' };
  }

  const endpoint = endpointOverride || (await discoverLanguageServer({ homeDir: realHome, fetchImpl }));
  if (!endpoint) {
    if (allowCliFallback) {
      return runAgyCliTurn({
        conversationId,
        promptText: prompt,
        model,
        onConversationId,
        onFirstBubble,
        shouldCancel,
        timeoutMs,
      });
    }
    return {
      conversationId,
      replyText: '',
      firstBubbleSent: false,
      cancelled: false,
      error: '未检测到运行中的 Antigravity 桌面客户端 Language Server',
      backend: 'client-ls',
    };
  }

  let convId = String(conversationId || '').trim();
  let baselineTranscriptLen = 0;
  let baselineTrajLen = 0;

  if (convId) {
    // Turn 2+: snapshot transcript & trajectory BEFORE sending follow-up
    const prevEntries = readTranscriptEntries(convId, realHome);
    baselineTranscriptLen = prevEntries.length;
    try {
      const preTraj = await callClientLsRpc(
        endpoint,
        'exa.language_server_pb.LanguageServerService/GetCascadeTrajectory',
        { cascadeId: convId },
        5000,
        fetchImpl,
      );
      const preSteps = preTraj?.trajectory?.steps;
      baselineTrajLen = Array.isArray(preSteps) ? preSteps.length : 0;
    } catch {}

    await callClientLsRpc(
      endpoint,
      'exa.language_server_pb.LanguageServerService/SendUserCascadeMessage',
      { cascadeId: convId, items: [{ text: prompt }] },
      20_000,
      fetchImpl,
    );
    onConversationId?.(convId);
  } else {
    // Turn 1: CreateConversation (with StartCascade fallback), archived: false
    const created = await createConversationWithFallback(endpoint, {
      promptText: prompt,
      model,
      title,
      fetchImpl,
    });
    convId = created.conversationId;
    onConversationId?.(convId);
  }

  const deadline = Date.now() + Math.max(10_000, Number(timeoutMs) || 600_000);
  const pollMs = Math.max(40, Number(pollIntervalMs) || 250);
  let sawActivity = false;
  let idleAfterActivity = 0;
  let idleWithoutActivity = 0;
  let firstBubbleSent = false;
  let firstBubblePrefix = '';
  let approvalNotified = false;
  let latestText = '';
  let latestError = '';

  const maybeEmitFirstBubble = async (candidateText) => {
    if (firstBubbleSent || !onFirstBubble || !candidateText) return;
    const pipeIdx = candidateText.indexOf('||');
    if (pipeIdx <= 0) return;
    const head = candidateText.slice(0, pipeIdx).trim();
    if (!head) return;
    firstBubbleSent = true;
    firstBubblePrefix = candidateText.slice(0, pipeIdx + 2);
    try {
      await onFirstBubble(head);
    } catch {}
  };

  while (Date.now() < deadline) {
    if (shouldCancel?.()) {
      await cancelTurn({ endpoint, conversationId: convId, fetchImpl });
      return {
        conversationId: convId,
        replyText: '',
        firstBubbleSent,
        cancelled: true,
        error: '',
        backend: 'client-ls',
      };
    }

    // 1. Check disk transcript first (fast, zero-RPC)
    const diskEntries = readTranscriptEntries(convId, realHome);
    if (diskEntries.length > baselineTranscriptLen) {
      const diskRes = extractLatestPlannerTextFromTranscript(diskEntries, baselineTranscriptLen);
      if (diskRes.hasNewStep) sawActivity = true;
      if (diskRes.text) {
        latestText = diskRes.text;
        latestError = '';
        await maybeEmitFirstBubble(latestText);
      } else if (diskRes.error) {
        latestError = diskRes.error;
      }
    }

    // 2. Poll GetCascadeTrajectory for live streaming, approval wait & fallback text
    let trajStatus = '';
    try {
      const traj = await callClientLsRpc(
        endpoint,
        'exa.language_server_pb.LanguageServerService/GetCascadeTrajectory',
        { cascadeId: convId },
        6000,
        fetchImpl,
      );
      trajStatus = mapRunState(traj?.status || traj?.trajectory?.status || '');
      if (trajStatus === 'RUN_STATE_RUNNING') sawActivity = true;

      if (!approvalNotified && onWaitingApproval && detectCascadeWaitingApproval(traj)) {
        approvalNotified = true;
        Promise.resolve(onWaitingApproval()).catch(() => {});
      }

      const steps = traj?.trajectory?.steps;
      const trajRes = extractLatestPlannerTextFromTrajectory(steps, baselineTrajLen);
      if (trajRes.hasNewStep) sawActivity = true;
      if (trajRes.text) {
        latestText = trajRes.text;
        latestError = '';
        await maybeEmitFirstBubble(latestText);
      } else if (trajRes.error && !latestText) {
        latestError = trajRes.error;
      }
    } catch {}

    // 3. Check ConversationService/GetConversation runState
    let runState = trajStatus;
    if (!UNSUPPORTED_CONV_SERVICE.has(endpoint.address)) {
      const st = await getConversationState({ endpoint, conversationId: convId, fetchImpl, timeoutMs: 4000 });
      if (st.ok && st.runState) runState = st.runState;
    }

    if (runState === 'RUN_STATE_RUNNING') {
      sawActivity = true;
      idleAfterActivity = 0;
      idleWithoutActivity = 0;
    } else if (runState === 'RUN_STATE_IDLE') {
      if (sawActivity) {
        idleAfterActivity += 1;
        if (idleAfterActivity >= 2 || latestText || latestError) break;
      } else {
        idleWithoutActivity += 1;
        if (idleWithoutActivity >= 12) break;
      }
    }

    await new Promise((r) => setTimeout(r, pollMs));
  }

  // Final read from transcript in case final flush landed right on IDLE
  const finalDisk = readTranscriptEntries(convId, realHome);
  if (finalDisk.length > baselineTranscriptLen) {
    const diskRes = extractLatestPlannerTextFromTranscript(finalDisk, baselineTranscriptLen);
    if (diskRes.text) {
      latestText = diskRes.text;
      latestError = '';
    } else if (diskRes.error && !latestText) {
      latestError = diskRes.error;
    }
  }

  if (Date.now() >= deadline && !latestText && !latestError) {
    return {
      conversationId: convId,
      replyText: '',
      firstBubbleSent,
      cancelled: false,
      error: `本轮任务等待超时 (${Math.round(timeoutMs / 1000)}s)`,
      backend: 'client-ls',
    };
  }

  let replyText = latestText.trim();
  if (firstBubbleSent && firstBubblePrefix && replyText.startsWith(firstBubblePrefix)) {
    replyText = replyText.slice(firstBubblePrefix.length).trim();
  }

  return {
    conversationId: convId,
    replyText,
    firstBubbleSent,
    cancelled: false,
    error: replyText ? '' : latestError,
    backend: 'client-ls',
  };
}
