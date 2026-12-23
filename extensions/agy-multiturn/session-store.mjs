/**
 * Atomic disk-persisted session store for agy-multiturn.
 * Tracks per-sessionKey active continuous sessions, FIFO pending queues,
 * worker PIDs, and concise redacted turn logs.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const STORE_FILE_NAME = 'agy-multiturn-sessions.json';
export const HISTORY_FILE_NAME = 'agy-multiturn-history.jsonl';
export const DEFAULT_END_PHRASES = ['结束', '结束任务', '退出连续任务'];

export function getStorePath(stateDir) {
  return path.join(path.resolve(String(stateDir)), STORE_FILE_NAME);
}

export function getHistoryPath(stateDir) {
  return path.join(path.resolve(String(stateDir)), HISTORY_FILE_NAME);
}

export function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function defaultStoreData() {
  return {
    version: 1,
    seq: 0,
    updatedAt: Date.now(),
    sessions: {},
  };
}

function normalizePausedAt(rawPausedAt, isPaused) {
  if (!isPaused) return null;
  if (typeof rawPausedAt === 'string') {
    const trimmed = rawPausedAt.trim();
    return trimmed || null;
  }
  const n = Number(rawPausedAt);
  if (Number.isFinite(n) && n > 0) {
    try {
      return new Date(n).toISOString();
    } catch {
      return null;
    }
  }
  return null;
}

export function normalizeSession(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawStatus = String(raw.status || 'IDLE').toUpperCase();
  const legacyPaused = rawStatus === 'PAUSED';
  const status = legacyPaused
    ? 'IDLE'
    : (rawStatus === 'RUNNING' || rawStatus === 'CANCELLING' ? rawStatus : 'IDLE');
  const paused = legacyPaused ? true : Boolean(raw.paused);
  const pausedAt = normalizePausedAt(raw.pausedAt, paused);
  return {
    ...raw,
    status,
    paused,
    pausedAt,
    pendingQueue: Array.isArray(raw.pendingQueue) ? raw.pendingQueue : [],
  };
}

export function loadStore(stateDir) {
  const filePath = getStorePath(stateDir);
  try {
    if (!fs.existsSync(filePath)) return defaultStoreData();
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return defaultStoreData();
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaultStoreData();
    const rawSessions = parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {};
    const sessions = {};
    for (const [k, v] of Object.entries(rawSessions)) {
      const norm = normalizeSession(v);
      if (norm) sessions[k] = norm;
    }
    return {
      version: 1,
      seq: Number.isInteger(parsed.seq) ? parsed.seq : 0,
      updatedAt: Number(parsed.updatedAt) || Date.now(),
      sessions,
    };
  } catch {
    return defaultStoreData();
  }
}

export function saveStore(stateDir, storeData) {
  const absDir = path.resolve(String(stateDir));
  const filePath = getStorePath(absDir);
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  const payload = {
    version: 1,
    seq: Number.isInteger(storeData?.seq) ? storeData.seq : 0,
    updatedAt: Date.now(),
    sessions: storeData?.sessions && typeof storeData.sessions === 'object' ? storeData.sessions : {},
  };

  try {
    fs.mkdirSync(absDir, { recursive: true });
    fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        fs.renameSync(tmpPath, filePath);
        return true;
      } catch (err) {
        const code = String(err?.code || '');
        if (attempt < 4 && (code === 'EPERM' || code === 'EBUSY')) {
          const waitUntil = Date.now() + 15 * (attempt + 1);
          while (Date.now() < waitUntil) {
            // brief synchronous retry backoff for Windows file lock
          }
          continue;
        }
        throw err;
      }
    }
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
  }
  return false;
}

/**
 * Simple cross-process file lock for short atomic store mutations (<10ms).
 */
export function withStoreLock(stateDir, fn) {
  const absDir = path.resolve(String(stateDir));
  fs.mkdirSync(absDir, { recursive: true });
  const lockPath = path.join(absDir, `${STORE_FILE_NAME}.lock`);
  let lockFd = -1;
  const deadline = Date.now() + 800;

  while (Date.now() < deadline) {
    try {
      lockFd = fs.openSync(lockPath, 'wx');
      fs.writeSync(lockFd, `${process.pid}\n`);
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST') break;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > 5000) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {}
      const until = Date.now() + 12;
      while (Date.now() < until) {
        // spin briefly
      }
    }
  }

  try {
    return fn();
  } finally {
    if (lockFd >= 0) {
      try { fs.closeSync(lockFd); } catch {}
      try { fs.unlinkSync(lockPath); } catch {}
    }
  }
}

export function getSession(stateDir, sessionKey) {
  const key = String(sessionKey || '').trim();
  if (!key) return null;
  const store = loadStore(stateDir);
  return store.sessions[key] || null;
}

export function listSessions(stateDir) {
  const store = loadStore(stateDir);
  return Object.values(store.sessions)
    .filter((s) => s && typeof s === 'object')
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
}

export function createOrGetSession(
  stateDir,
  { sessionKey, kind = 'private', targetId = '', ownerQQ = '', model = '' },
) {
  const key = String(sessionKey || '').trim();
  if (!key) throw new Error('sessionKey is required');

  return withStoreLock(stateDir, () => {
    const store = loadStore(stateDir);
    let session = store.sessions[key];
    let created = false;
    const now = Date.now();
    if (!session) {
      store.seq = (Number(store.seq) || 0) + 1;
      session = {
        sessionId: `S${store.seq}`,
        sessionKey: key,
        kind: kind === 'group' ? 'group' : 'private',
        targetId: String(targetId || '').trim(),
        ownerQQ: String(ownerQQ || '').trim(),
        conversationId: '',
        status: 'IDLE',
        paused: false,
        pausedAt: null,
        model: String(model || '').trim(),
        turnCount: 0,
        pendingQueue: [],
        workerPid: 0,
        createdAt: now,
        updatedAt: now,
        lastSummary: '',
      };
      store.sessions[key] = session;
      created = true;
    } else {
      if (targetId && !session.targetId) session.targetId = String(targetId).trim();
      if (ownerQQ && !session.ownerQQ) session.ownerQQ = String(ownerQQ).trim();
      if (model) session.model = String(model).trim();
      session.updatedAt = now;
    }
    saveStore(stateDir, store);
    return { session, created };
  });
}

export function updateSession(stateDir, sessionKey, patchOrUpdater) {
  const key = String(sessionKey || '').trim();
  if (!key) return null;
  return withStoreLock(stateDir, () => {
    const store = loadStore(stateDir);
    const current = store.sessions[key];
    if (!current) return null;
    const next =
      typeof patchOrUpdater === 'function'
        ? patchOrUpdater({ ...current })
        : { ...current, ...patchOrUpdater };
    if (!next) return null;
    next.updatedAt = Date.now();
    store.sessions[key] = next;
    saveStore(stateDir, store);
    return next;
  });
}

export function enqueuePrompt(
  stateDir,
  sessionKey,
  { text, modelOverride = '', maxQueueDepth = 5 },
) {
  const key = String(sessionKey || '').trim();
  const cleanText = String(text ?? '').trim();
  const cap = Math.max(1, Math.min(20, Number(maxQueueDepth) || 5));
  if (!key || !cleanText) {
    return { ok: false, error: '消息内容不能为空' };
  }

  return withStoreLock(stateDir, () => {
    const store = loadStore(stateDir);
    const session = store.sessions[key];
    if (!session) return { ok: false, error: '当前没有活跃的连续任务会话' };
    if (!Array.isArray(session.pendingQueue)) session.pendingQueue = [];
    if (session.pendingQueue.length >= cap) {
      return {
        ok: false,
        queueFull: true,
        queueDepth: session.pendingQueue.length,
        error: `排队已达上限 (${cap} 条)，请等待当前轮次完成或发送 /mt-cancel 中断`,
      };
    }

    const item = {
      id: `q_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      text: cleanText,
      modelOverride: String(modelOverride || '').trim(),
      enqueuedAt: Date.now(),
    };
    session.pendingQueue.push(item);
    session.updatedAt = Date.now();
    saveStore(stateDir, store);
    return {
      ok: true,
      item,
      session,
      queueDepth: session.pendingQueue.length,
    };
  });
}

export function shiftNextPrompt(stateDir, sessionKey) {
  const key = String(sessionKey || '').trim();
  if (!key) return { session: null, item: null };

  return withStoreLock(stateDir, () => {
    const store = loadStore(stateDir);
    const session = store.sessions[key];
    if (
      !session ||
      session.paused === true ||
      !Array.isArray(session.pendingQueue) ||
      session.pendingQueue.length === 0
    ) {
      return { session: session || null, item: null };
    }
    const item = session.pendingQueue.shift();
    session.status = 'RUNNING';
    if (item.modelOverride) session.model = item.modelOverride;
    session.updatedAt = Date.now();
    saveStore(stateDir, store);
    return { session, item };
  });
}

export function markSessionCancelling(stateDir, sessionKey) {
  return updateSession(stateDir, sessionKey, (s) => ({
    ...s,
    status: s.status === 'RUNNING' ? 'CANCELLING' : s.status,
  }));
}

export function pauseSession(stateDir, sessionKey) {
  const key = String(sessionKey || '').trim();
  if (!key) {
    return {
      found: false,
      session: null,
      alreadyPaused: false,
      status: '',
      isRunning: false,
      queuedCount: 0,
    };
  }
  return withStoreLock(stateDir, () => {
    const store = loadStore(stateDir);
    const current = store.sessions[key];
    if (!current) {
      return {
        found: false,
        session: null,
        alreadyPaused: false,
        status: '',
        isRunning: false,
        queuedCount: 0,
      };
    }
    const alreadyPaused = Boolean(current.paused);
    const status = String(current.status || 'IDLE');
    const isRunning = status === 'RUNNING' || status === 'CANCELLING';
    const queuedCount = Array.isArray(current.pendingQueue) ? current.pendingQueue.length : 0;
    const now = Date.now();
    const pausedAt = alreadyPaused && current.pausedAt ? current.pausedAt : new Date(now).toISOString();
    const next = {
      ...current,
      paused: true,
      pausedAt,
      updatedAt: now,
    };
    store.sessions[key] = next;
    saveStore(stateDir, store);
    return {
      found: true,
      session: next,
      alreadyPaused,
      status,
      isRunning,
      queuedCount,
    };
  });
}

export function resumeSession(stateDir, sessionKey) {
  const key = String(sessionKey || '').trim();
  if (!key) {
    return {
      found: false,
      session: null,
      wasPaused: false,
      status: '',
      isRunning: false,
      queuedCount: 0,
    };
  }
  return withStoreLock(stateDir, () => {
    const store = loadStore(stateDir);
    const current = store.sessions[key];
    if (!current) {
      return {
        found: false,
        session: null,
        wasPaused: false,
        status: '',
        isRunning: false,
        queuedCount: 0,
      };
    }
    const wasPaused = Boolean(current.paused);
    const status = String(current.status || 'IDLE');
    const isRunning = status === 'RUNNING' || status === 'CANCELLING';
    const queuedCount = Array.isArray(current.pendingQueue) ? current.pendingQueue.length : 0;
    if (!wasPaused) {
      return { found: true, session: current, wasPaused: false, status, isRunning, queuedCount };
    }
    const now = Date.now();
    const next = {
      ...current,
      paused: false,
      pausedAt: null,
      updatedAt: now,
    };
    store.sessions[key] = next;
    saveStore(stateDir, store);
    return { found: true, session: next, wasPaused: true, status, isRunning, queuedCount };
  });
}

export function rotateSessionConversation(stateDir, sessionKey, { model = '' } = {}) {
  return updateSession(stateDir, sessionKey, (s) => ({
    ...s,
    conversationId: '',
    status: 'IDLE',
    paused: false,
    pausedAt: null,
    turnCount: 0,
    pendingQueue: [],
    lastSummary: '',
    ...(model ? { model: String(model).trim() } : {}),
  }));
}

export function removeSession(stateDir, sessionKey) {
  const key = String(sessionKey || '').trim();
  if (!key) return null;
  return withStoreLock(stateDir, () => {
    const store = loadStore(stateDir);
    const existing = store.sessions[key] || null;
    if (existing) {
      delete store.sessions[key];
      saveStore(stateDir, store);
    }
    return existing;
  });
}

export function parseEndPhrases(raw) {
  if (Array.isArray(raw)) {
    const list = raw.map((x) => String(x || '').trim()).filter(Boolean);
    return list.length > 0 ? list : DEFAULT_END_PHRASES;
  }
  const str = String(raw ?? '').trim();
  if (!str) return DEFAULT_END_PHRASES;
  const list = str
    .split(/[,，\n]/)
    .map((x) => x.trim())
    .filter(Boolean);
  return list.length > 0 ? list : DEFAULT_END_PHRASES;
}

export function matchesEndPhrase(text, endPhrasesInput) {
  const clean = String(text ?? '')
    .trim()
    .replace(/[。！!~～.]+$/g, '')
    .trim()
    .toLowerCase();
  if (!clean) return false;
  const phrases = parseEndPhrases(endPhrasesInput);
  return phrases.some((p) => p.toLowerCase() === clean);
}

export function appendTurnLog(stateDir, entry = {}) {
  try {
    const absDir = path.resolve(String(stateDir));
    fs.mkdirSync(absDir, { recursive: true });
    const safe = {
      ts: new Date().toISOString(),
      sessionId: String(entry.sessionId || ''),
      conversationId: String(entry.conversationId || '').slice(0, 16),
      turn: Number(entry.turn) || 0,
      status: String(entry.status || 'ok'),
      backend: String(entry.backend || 'client-ls'),
      durationMs: Number(entry.durationMs) || 0,
      summary: String(entry.summary || '').replace(/\s+/g, ' ').slice(0, 120),
    };
    fs.appendFileSync(getHistoryPath(absDir), `${JSON.stringify(safe)}\n`, 'utf8');
  } catch {
    // non-fatal logging error
  }
}
