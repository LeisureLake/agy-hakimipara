import path from 'node:path';
import fs from 'node:fs';
import { sniffImage } from './media-normalize.js';

const receipts = new Map();
const authorizedTasks = new Map();
let nextTaskSeq = 1;
export const GENERATED_IMAGE_TASK_TTL_MS = 10 * 60000;
const lifetime = GENERATED_IMAGE_TASK_TTL_MS;
const EXPIRED_TASK_RETENTION_MS = 60 * 60000;

export function normalizeGeneratedTaskSessionKey(rawKey) {
  const s = String(rawKey ?? '').trim();
  if (!s) return '';
  return s.replace(/^qq:(?=(?:group|private):)/i, '');
}

function regular(file, now, maxBytes = 4 * 1024 * 1024, ttlMs = lifetime) {
  try {
    const s = fs.lstatSync(file);
    return s.isFile() && s.nlink === 1 && s.size <= maxBytes &&
      now + 1000 >= s.mtimeMs && now - s.mtimeMs <= ttlMs && fs.realpathSync(file) === file ? s : null;
  } catch {
    return null;
  }
}

function pruneAuthorizedTasks(now = Date.now()) {
  let total = 0;
  for (const [k, list] of authorizedTasks) {
    const kept = list.filter((t) => now - t.authorizedAt <= EXPIRED_TASK_RETENTION_MS);
    if (kept.length === 0) {
      authorizedTasks.delete(k);
    } else {
      authorizedTasks.set(k, kept.slice(-16));
      total += Math.min(16, kept.length);
    }
  }
  while (total > 256 && authorizedTasks.size > 0) {
    const oldestKey = authorizedTasks.keys().next().value;
    const removed = authorizedTasks.get(oldestKey)?.length || 0;
    authorizedTasks.delete(oldestKey);
    total -= removed;
  }
}

export function authorizeGeneratedImageTask({
  key,
  requesterUserId = '',
  requesterUserIds = [],
  conversationId = '',
  files = [],
  now = Date.now(),
  ttlMs = GENERATED_IMAGE_TASK_TTL_MS,
} = {}) {
  const normKey = normalizeGeneratedTaskSessionKey(key);
  if (!normKey) return null;
  pruneAuthorizedTasks(now);
  const reqIds = [...new Set(
    [requesterUserId, ...(Array.isArray(requesterUserIds) ? requesterUserIds : [])]
      .map((u) => String(u ?? '').trim())
      .filter(Boolean),
  )];
  const safeTtl = Number(ttlMs) > 0 ? Math.round(Number(ttlMs)) : GENERATED_IMAGE_TASK_TTL_MS;
  const fileSet = new Set();
  for (const f of (Array.isArray(files) ? files : [])) {
    const clean = String(f ?? '').trim();
    if (!clean) continue;
    try {
      fileSet.add(fs.existsSync(clean) ? fs.realpathSync(clean) : path.resolve(clean));
    } catch {
      fileSet.add(path.resolve(clean));
    }
  }
  const task = {
    id: `imgtask_${now}_${nextTaskSeq++}`,
    key: normKey,
    requesterSet: new Set(reqIds),
    conversationId: String(conversationId ?? '').trim(),
    authorizedAt: now,
    expiresAt: now + safeTtl,
    ttlMs: safeTtl,
    files: fileSet,
  };
  const list = authorizedTasks.get(normKey) || [];
  list.push(task);
  authorizedTasks.set(normKey, list.slice(-16));
  return task;
}

// Only the native generator's successful tool result may grant a workspace receipt.
export function recordGenerated(root, key, output, now = Date.now(), meta = {}) {
  const normKey = normalizeGeneratedTaskSessionKey(key);
  if (!root || !normKey || typeof output !== 'string') return;
  const dir = path.resolve(root, 'cat-workspace');
  const normalized = output.slice(0, 8192).replace(/\\+/g, '/');
  const candidateFiles = new Set();
  for (const match of normalized.matchAll(/cat-workspace\/([\w.-]+\.(?:png|jpe?g|gif|webp))(?=$|[\s"'<>),\]])/gi)) {
    const file = path.join(dir, match[1]);
    if (normalized.includes(file.replaceAll('\\', '/'))) candidateFiles.add(file);
  }
  for (const match of normalized.matchAll(/([^\0\s"'<>()\[\]]+\/\.gemini\/antigravity[^\/]*\/brain\/[\w-]+\/[\w.-]+\.(?:png|jpe?g|gif|webp))(?=$|[\s"'<>),\]])/gi)) {
    candidateFiles.add(path.resolve(match[1]));
  }
  const activeTask = meta?.activeTask && meta.activeTask.expiresAt >= now ? meta.activeTask : null;
  const validLease = meta?.lease && meta.lease.expiresAt >= now ? meta.lease : null;
  const metaTaskId = String(
    meta?.taskId ?? activeTask?.taskId ?? validLease?.imageTaskId ?? '',
  ).trim();
  const reqIds = [...new Set(
    [
      meta?.requesterUserId,
      ...(Array.isArray(meta?.requesterUserIds) ? meta.requesterUserIds : []),
      ...(Array.isArray(activeTask?.requesterUserIds) ? activeTask.requesterUserIds : []),
      ...(!activeTask && Array.isArray(validLease?.imageGenUserIds) ? validLease.imageGenUserIds : []),
    ]
      .map((u) => String(u ?? '').trim())
      .filter(Boolean),
  )];
  const activeList = (authorizedTasks.get(normKey) || [])
    .filter((t) => now <= t.expiresAt && now + 1000 >= t.authorizedAt);
  let targetTask = null;
  if (metaTaskId) {
    targetTask = activeList.find((t) => t.id === metaTaskId) || null;
  } else if (reqIds.length > 0) {
    targetTask = activeList.findLast((t) => reqIds.some((uid) => t.requesterSet.has(uid)))
      || activeList.findLast((t) => t.requesterSet.size === 0)
      || null;
  } else if (activeList.length > 0) {
    targetTask = activeList[activeList.length - 1];
  }
  const effectiveTaskId = targetTask?.id || metaTaskId || '';
  const effectiveReqIds = reqIds.length > 0
    ? reqIds
    : (targetTask?.requesterSet?.size ? [...targetTask.requesterSet] : []);
  for (const file of candidateFiles) {
    try {
      const stat = regular(file, now, 16 * 1024 * 1024, lifetime);
      if (!stat) continue;
      receipts.set(file, {
        key: normKey,
        at: now,
        ino: stat.ino,
        mtime: stat.mtimeMs,
        size: stat.size,
        taskId: effectiveTaskId,
        requesterSet: effectiveReqIds.length ? new Set(effectiveReqIds) : null,
      });
      if (receipts.size > 128) receipts.delete(receipts.keys().next().value);
      if (targetTask) {
        targetTask.files.add(file);
      }
    } catch {}
  }
}

export function generatedPreview(file, key, roots, conversation, now = Date.now()) {
  const normKey = normalizeGeneratedTaskSessionKey(key);
  const s = regular(file, now);
  const item = receipts.get(file);
  const own = conversation && /^[\w-]+$/.test(conversation) &&
    roots.some(root => path.dirname(file) === path.resolve(root, conversation));
  if (!s || !(own || (item && item.key === normKey && now - item.at <= lifetime &&
    item.ino === s.ino && item.mtime === s.mtimeMs))) throw new Error('未找到当前会话近期的生图记录');
  const buf = fs.readFileSync(file);
  const info = sniffImage(buf);
  if (!info || !(info.width > 0 && info.height > 0 && info.width * info.height <= 16000000) ||
      path.extname(file).slice(1).toLowerCase().replace(/^jpg$/, 'jpeg') !== info.format) throw new Error('无效图片');
  return { previewOnly: true, mimeType: 'image/' + info.format, data: buf.toString('base64') };
}

export function verifyGeneratedImageResend({
  file = '',
  key = '',
  requesterUserIds = [],
  isOwner = false,
  brainRoots = [],
  conversationId = '',
  now = Date.now(),
} = {}) {
  const normKey = normalizeGeneratedTaskSessionKey(key);
  if (!normKey) {
    return { allowed: false, status: 403, code: 'resend_invalid_session', error: '补发成图拦截：无效的会话标识' };
  }
  const reqIds = [...new Set(
    (Array.isArray(requesterUserIds) ? requesterUserIds : [requesterUserIds])
      .map((u) => String(u ?? '').trim())
      .filter(Boolean),
  )];
  const isGroup = /(?:^|:)group:/i.test(normKey);
  const sessionTasks = authorizedTasks.get(normKey) || [];
  if (sessionTasks.length === 0) {
    return {
      allowed: false,
      status: 403,
      code: 'resend_no_matching_task',
      error: '补发成图拦截：当前会话没有已授权的近期生图任务，无法仅凭补发指令直接投递图片；请先明确描述想要画的内容。',
    };
  }
  const activeTasks = sessionTasks.filter((t) => now <= t.expiresAt && now + 1000 >= t.authorizedAt);
  if (activeTasks.length === 0) {
    return {
      allowed: false,
      status: 403,
      code: 'resend_task_expired',
      error: '补发成图拦截：当前会话关联的生图任务已过期（超过 10 分钟有效期），请重新发起明确的画图请求。',
    };
  }
  const requesterMatched = activeTasks.filter((t) => {
    if (isOwner) return true;
    if (!isGroup && t.requesterSet.size === 0) return true;
    if (reqIds.length === 0 || t.requesterSet.size === 0) return false;
    return reqIds.some((uid) => t.requesterSet.has(uid));
  });
  if (requesterMatched.length === 0) {
    return {
      allowed: false,
      status: 403,
      code: 'resend_requester_mismatch',
      error: '补发成图拦截：仅允许原画图请求者本人要求补发该成图，其他群成员插话不能触发补发。',
    };
  }

  if (!file) {
    return { allowed: true, status: 200, code: 'ok', error: '' };
  }

  let realFile = '';
  let stat = null;
  try {
    realFile = fs.realpathSync(file);
    stat = fs.lstatSync(realFile);
  } catch {
    return { allowed: false, status: 403, code: 'resend_unbound_artifact', error: '补发成图拦截：未找到待补发的有效成图文件。' };
  }
  if (!stat.isFile() || stat.nlink !== 1 || realFile !== file) {
    return { allowed: false, status: 403, code: 'resend_unbound_artifact', error: '补发成图拦截：目标文件不是有效的成图实体文件。' };
  }
  const maxTtl = Math.max(...requesterMatched.map((t) => t.ttlMs || lifetime), lifetime);
  if (now - stat.mtimeMs > maxTtl || now + 2000 < stat.mtimeMs) {
    return {
      allowed: false,
      status: 403,
      code: 'resend_task_expired',
      error: '补发成图拦截：目标成图文件已超过有效期（10 分钟），请重新发起画图请求。',
    };
  }

  const item = receipts.get(realFile);
  const matchedTaskIds = new Set(requesterMatched.map((t) => t.id).filter(Boolean));
  const receiptStatMatches = Boolean(
    item
    && item.key === normKey
    && now - item.at <= maxTtl
    && item.ino === stat.ino
    && item.mtime === stat.mtimeMs,
  );
  if (receiptStatMatches && !isOwner) {
    const taskMismatch = Boolean(item.taskId && !matchedTaskIds.has(item.taskId));
    const requesterMismatch = Boolean(item.requesterSet?.size && !reqIds.some((uid) => item.requesterSet.has(uid)));
    if (taskMismatch || requesterMismatch) {
      return {
        allowed: false,
        status: 403,
        code: 'resend_unbound_artifact',
        error: '补发成图拦截：目标图片属于同群其他成员的生图任务，禁止跨用户补发。',
      };
    }
  }
  const receiptBound = Boolean(
    receiptStatMatches
    && (
      isOwner
      || (
        (!item.taskId || matchedTaskIds.has(item.taskId))
        && (!item.requesterSet?.size || reqIds.some((uid) => item.requesterSet.has(uid)))
      )
    ),
  );
  const hasOtherRequesterActiveTask = Boolean(
    isGroup && activeTasks.some((t) => t.requesterSet.size > 0 && !reqIds.some((uid) => t.requesterSet.has(uid))),
  );
  const roots = Array.isArray(brainRoots) ? brainRoots : [];
  const taskBound = requesterMatched.some((t) => {
    if (t.files.has(realFile)) return true;
    if (receiptStatMatches || (!isOwner && hasOtherRequesterActiveTask)) return false;
    const conv = t.conversationId || conversationId;
    if (conv && /^[\w-]+$/.test(conv) && roots.some((r) => path.dirname(realFile) === path.resolve(r, conv))) {
      return stat.mtimeMs >= t.authorizedAt - 2000 && stat.mtimeMs <= t.expiresAt;
    }
    return false;
  });

  if (!receiptBound && !taskBound) {
    return {
      allowed: false,
      status: 403,
      code: 'resend_unbound_artifact',
      error: '补发成图拦截：目标图片不属于当前会话中与原请求者绑定的已授权生图任务。',
    };
  }
  return { allowed: true, status: 200, code: 'ok', error: '' };
}

export function clearGeneratedImageTasksForTest() {
  receipts.clear();
  authorizedTasks.clear();
  nextTaskSeq = 1;
}
