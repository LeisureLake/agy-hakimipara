import { fallbackChannel } from './runtime-error-telemetry.js';
import path from 'node:path';
import fs from 'node:fs';
import { sniffImage } from './media-normalize.js';
const receipts = new Map();
const authorizedTasks = new Map();
const pendingCallTasks = new Map();
let nextTaskSeq = 1;
export const GENERATED_IMAGE_TASK_TTL_MS = 10 * 60000;
const lifetime = GENERATED_IMAGE_TASK_TTL_MS;
const EXPIRED_TASK_RETENTION_MS = 60 * 60000;
export function normalizeGeneratedTaskSessionKey(rawKey) {
    const s = String(rawKey ?? '').trim();
    if (!s)
        return '';
    return s.replace(/^qq:(?=(?:group|private):)/i, '');
}
function canonicalDirSafe(dirPath) {
    const clean = path.resolve(String(dirPath || ''));
    try {
        return fs.existsSync(clean) ? fs.realpathSync(clean) : clean;
    }
    catch {
        return clean;
    }
}
function hasNoUserSymlinkInChain(absFile) {
    try {
        const st = fs.lstatSync(absFile);
        if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1)
            return null;
        let cur = path.dirname(absFile);
        for (let depth = 0; depth < 5 && cur; depth += 1) {
            const parent = path.dirname(cur);
            if (!parent || parent === cur)
                break;
            if (process.platform === 'darwin' && (cur === '/var' || cur === '/tmp' || cur === '/etc'))
                break;
            const dst = fs.lstatSync(cur);
            if (dst.isSymbolicLink())
                return null;
            cur = parent;
        }
        const realFile = fs.realpathSync(absFile);
        const rst = fs.lstatSync(realFile);
        if (!rst.isFile() || rst.isSymbolicLink() || rst.nlink !== 1)
            return null;
        if (path.basename(realFile).toLowerCase() !== path.basename(absFile).toLowerCase())
            return null;
        return { stat: rst, realFile };
    }
    catch {
        return null;
    }
}
function regular(file, now, maxBytes = 4 * 1024 * 1024, ttlMs = lifetime) {
    const resolved = hasNoUserSymlinkInChain(path.resolve(String(file || '')));
    if (!resolved)
        return null;
    const s = resolved.stat;
    return s.size <= maxBytes && now + 1000 >= s.mtimeMs && now - s.mtimeMs <= ttlMs ? s : null;
}
function pruneAuthorizedTasks(now = Date.now()) {
    let total = 0;
    for (const [k, list] of authorizedTasks) {
        const kept = list.filter((t) => now - t.authorizedAt <= EXPIRED_TASK_RETENTION_MS);
        if (kept.length === 0) {
            authorizedTasks.delete(k);
        }
        else {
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
export function authorizeGeneratedImageTask({ key, requesterUserId = '', requesterUserIds = [], conversationId = '', files = [], now = Date.now(), ttlMs = GENERATED_IMAGE_TASK_TTL_MS, } = {}) {
    const normKey = normalizeGeneratedTaskSessionKey(key);
    if (!normKey)
        return null;
    pruneAuthorizedTasks(now);
    const reqIds = [
        ...new Set([requesterUserId, ...(Array.isArray(requesterUserIds) ? requesterUserIds : [])]
            .map((u) => String(u ?? '').trim())
            .filter(Boolean)),
    ];
    const safeTtl = Number(ttlMs) > 0 ? Math.round(Number(ttlMs)) : GENERATED_IMAGE_TASK_TTL_MS;
    const fileSet = new Set();
    for (const f of Array.isArray(files) ? files : []) {
        const clean = String(f ?? '').trim();
        if (!clean)
            continue;
        try {
            fileSet.add(fs.existsSync(clean) ? fs.realpathSync(clean) : path.resolve(clean));
        }
        catch {
            fileSet.add(path.resolve(clean));
        }
    }
    const generatedId = `imgtask_${now}_${nextTaskSeq++}`;
    const task = {
        id: generatedId,
        taskId: generatedId,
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
export function bindGeneratedArtifactToTask(file, key, { requesterUserId = '', requesterUserIds = [], taskId = '', now = Date.now() } = {}) {
    const normKey = normalizeGeneratedTaskSessionKey(key);
    const cleanFile = String(file ?? '').trim();
    if (!normKey || !cleanFile)
        return null;
    let realFile = cleanFile;
    try {
        if (fs.existsSync(cleanFile))
            realFile = fs.realpathSync(cleanFile);
    }
    catch (cause) {
        fallbackChannel.publish('generated-preview:lookup:bindGeneratedArtifactToTask.realpathSync', cause);
    }
    const list = authorizedTasks.get(normKey) || [];
    if (list.length === 0)
        return null;
    const existing = list.find((t) => t.files.has(realFile));
    if (existing)
        return existing;
    const activeList = list.filter((t) => now <= t.expiresAt && now + 1000 >= t.authorizedAt);
    if (activeList.length === 0)
        return null;
    const reqIds = [
        ...new Set([requesterUserId, ...(Array.isArray(requesterUserIds) ? requesterUserIds : [])]
            .map((u) => String(u ?? '').trim())
            .filter(Boolean)),
    ];
    const cleanTid = String(taskId ?? '').trim();
    let targetTask = cleanTid
        ? activeList.find((t) => t.id === cleanTid || t.taskId === cleanTid) || null
        : null;
    if (!targetTask && reqIds.length > 0) {
        targetTask = activeList.findLast((t) => reqIds.some((uid) => t.requesterSet.has(uid))) || null;
    }
    if (!targetTask)
        targetTask = activeList[activeList.length - 1];
    targetTask.files.add(realFile);
    const stat = regular(realFile, now, 16 * 1024 * 1024, lifetime);
    if (stat && !receipts.has(realFile)) {
        const effReq = reqIds.length > 0
            ? new Set(reqIds)
            : targetTask.requesterSet.size > 0
                ? new Set(targetTask.requesterSet)
                : null;
        receipts.set(realFile, {
            key: normKey,
            at: now,
            ino: stat.ino,
            mtime: stat.mtimeMs,
            size: stat.size,
            taskId: targetTask.id,
            requesterSet: effReq,
        });
        if (receipts.size > 128)
            receipts.delete(receipts.keys().next().value);
    }
    return targetTask;
}
function extractTaskMeta(meta = {}, now = Date.now()) {
    const activeTask = meta?.activeTask && meta.activeTask.expiresAt >= now ? meta.activeTask : null;
    const validLease = meta?.lease && meta.lease.expiresAt >= now ? meta.lease : null;
    const metaTaskId = String(meta?.taskId || activeTask?.taskId || validLease?.imageTaskId || '').trim();
    const explicitReqIds = [
        meta?.requesterUserId,
        ...(Array.isArray(meta?.requesterUserIds) ? meta.requesterUserIds : []),
    ]
        .map((u) => String(u ?? '').trim())
        .filter(Boolean);
    const fallbackReqIds = explicitReqIds.length > 0
        ? explicitReqIds
        : Array.isArray(activeTask?.requesterUserIds) && activeTask.requesterUserIds.length > 0
            ? activeTask.requesterUserIds
            : Array.isArray(validLease?.imageGenUserIds)
                ? validLease.imageGenUserIds
                : [];
    const reqIds = [...new Set(fallbackReqIds.map((u) => String(u ?? '').trim()).filter(Boolean))];
    return { metaTaskId, reqIds, strictBinding: meta?.strictBinding === true };
}
export function rememberGeneratedCallTask(callKey, meta = {}, now = Date.now()) {
    const cleanKey = String(callKey ?? '').trim();
    if (!cleanKey)
        return;
    const { metaTaskId, reqIds } = extractTaskMeta(meta, now);
    pendingCallTasks.set(cleanKey, {
        taskId: metaTaskId,
        requesterUserIds: reqIds,
        strictBinding: true,
        at: now,
    });
    while (pendingCallTasks.size > 256) {
        const oldest = pendingCallTasks.keys().next().value;
        pendingCallTasks.delete(oldest);
    }
}
export function takeGeneratedCallTask(callKey) {
    const cleanKey = String(callKey ?? '').trim();
    if (!cleanKey)
        return null;
    const entry = pendingCallTasks.get(cleanKey) || null;
    if (entry)
        pendingCallTasks.delete(cleanKey);
    return entry;
}
// Only the native generator's successful tool result may grant a workspace receipt.
export function recordGenerated(root, key, output, now = Date.now(), meta = {}) {
    const normKey = normalizeGeneratedTaskSessionKey(key);
    if (!root || !normKey || typeof output !== 'string')
        return;
    const dir = path.resolve(root, 'cat-workspace');
    const normalized = output.slice(0, 8192).replace(/\\+/g, '/');
    const candidateFiles = new Set();
    for (const match of normalized.matchAll(/cat-workspace\/([\w.-]+\.(?:png|jpe?g|gif|webp))(?=$|[\s"'<>),\]])/gi)) {
        const file = path.join(dir, match[1]);
        if (normalized.includes(file.replaceAll('\\', '/')))
            candidateFiles.add(file);
    }
    for (const match of normalized.matchAll(/([^\0\s"'<>()\[\]]+\/\.gemini\/antigravity[^\/]*\/brain\/[\w-]+\/[\w.-]+\.(?:png|jpe?g|gif|webp))(?=$|[\s"'<>),\]])/gi)) {
        candidateFiles.add(path.resolve(match[1]));
    }
    const { metaTaskId, reqIds, strictBinding } = extractTaskMeta(meta, now);
    const activeList = (authorizedTasks.get(normKey) || []).filter((t) => now <= t.expiresAt && now + 1000 >= t.authorizedAt);
    const distinctActiveRequesters = new Set();
    for (const t of activeList) {
        if (t.requesterSet.size === 0)
            distinctActiveRequesters.add('*');
        else
            for (const uid of t.requesterSet)
                distinctActiveRequesters.add(uid);
    }
    const hasConcurrentMultiUser = distinctActiveRequesters.size > 1;
    let targetTask = null;
    if (metaTaskId) {
        targetTask = activeList.find((t) => t.id === metaTaskId) || null;
    }
    else if (reqIds.length > 0) {
        targetTask =
            activeList.findLast((t) => reqIds.some((uid) => t.requesterSet.has(uid))) ||
                (!hasConcurrentMultiUser ? activeList.findLast((t) => t.requesterSet.size === 0) : null) ||
                null;
    }
    else if (!strictBinding && activeList.length > 0) {
        targetTask = activeList[activeList.length - 1];
    }
    const effectiveTaskId = targetTask?.id || metaTaskId || '';
    const effectiveReqIds = reqIds.length > 0 ? reqIds : targetTask?.requesterSet?.size ? [...targetTask.requesterSet] : [];
    for (const file of candidateFiles) {
        try {
            const stat = regular(file, now, 16 * 1024 * 1024, lifetime);
            if (!stat)
                continue;
            const realFile = fs.realpathSync(file);
            receipts.set(realFile, {
                key: normKey,
                at: now,
                ino: stat.ino,
                mtime: stat.mtimeMs,
                size: stat.size,
                taskId: effectiveTaskId,
                requesterSet: effectiveReqIds.length ? new Set(effectiveReqIds) : null,
                strictUnbound: Boolean((strictBinding || hasConcurrentMultiUser) && !effectiveTaskId && effectiveReqIds.length === 0),
            });
            if (receipts.size > 128)
                receipts.delete(receipts.keys().next().value);
            if (targetTask) {
                targetTask.files.add(realFile);
            }
        }
        catch (cause) {
            fallbackChannel.publish('generated-preview:write:recordGenerated.delete', cause);
        }
    }
}
export function generatedPreview(file, key, roots, conversation, now = Date.now()) {
    const normKey = normalizeGeneratedTaskSessionKey(key);
    const s = regular(file, now);
    const realFile = s ? fs.realpathSync(file) : '';
    const item = (realFile && receipts.get(realFile)) || receipts.get(file);
    const own = Boolean(realFile &&
        conversation &&
        /^[\w-]+$/.test(conversation) &&
        roots.some((root) => path.dirname(realFile) === canonicalDirSafe(path.resolve(root, conversation))));
    if (!s ||
        !(own ||
            (item &&
                item.key === normKey &&
                now - item.at <= lifetime &&
                item.ino === s.ino &&
                item.mtime === s.mtimeMs)))
        throw new Error('未找到当前会话近期的生图记录');
    const buf = fs.readFileSync(realFile);
    const info = sniffImage(buf);
    if (!info ||
        !(info.width > 0 && info.height > 0 && info.width * info.height <= 16000000) ||
        path.extname(file).slice(1).toLowerCase().replace(/^jpg$/, 'jpeg') !== info.format)
        throw new Error('无效图片');
    return { previewOnly: true, mimeType: 'image/' + info.format, data: buf.toString('base64') };
}
export function verifyGeneratedImageResend({ file = '', key = '', requesterUserIds = [], isOwner = false, brainRoots: _brainRoots = [], conversationId: _conversationId = '', now = Date.now(), } = {}) {
    const normKey = normalizeGeneratedTaskSessionKey(key);
    if (!normKey) {
        return {
            allowed: false,
            status: 403,
            code: 'resend_invalid_session',
            error: '补发成图拦截：无效的会话标识',
        };
    }
    const reqIds = [
        ...new Set((Array.isArray(requesterUserIds) ? requesterUserIds : [requesterUserIds])
            .map((u) => String(u ?? '').trim())
            .filter(Boolean)),
    ];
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
        if (isOwner)
            return true;
        if (!isGroup && t.requesterSet.size === 0)
            return true;
        if (reqIds.length === 0 || t.requesterSet.size === 0)
            return false;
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
    const resolvedTarget = hasNoUserSymlinkInChain(path.resolve(String(file || '')));
    if (!resolvedTarget) {
        const existsOnDisk = (() => {
            try {
                return fs.existsSync(file);
            }
            catch {
                return false;
            }
        })();
        return {
            allowed: false,
            status: 403,
            code: 'resend_unbound_artifact',
            error: existsOnDisk
                ? '补发成图拦截：目标文件不是有效的成图实体文件。'
                : '补发成图拦截：未找到待补发的有效成图文件。',
        };
    }
    const { realFile, stat } = resolvedTarget;
    const maxTtl = Math.max(...requesterMatched.map((t) => t.ttlMs || lifetime), lifetime);
    if (now - stat.mtimeMs > maxTtl || now + 2000 < stat.mtimeMs) {
        return {
            allowed: false,
            status: 403,
            code: 'resend_task_expired',
            error: '补发成图拦截：目标成图文件已超过有效期（10 分钟），请重新发起画图请求。',
        };
    }
    const item = receipts.get(realFile) || receipts.get(file);
    const matchedTaskIds = new Set(requesterMatched.map((t) => t.id).filter(Boolean));
    const receiptStatMatches = Boolean(item &&
        item.key === normKey &&
        now - item.at <= maxTtl &&
        item.ino === stat.ino &&
        item.mtime === stat.mtimeMs);
    if (item && receiptStatMatches && !isOwner) {
        const taskMismatch = Boolean(item.taskId && !matchedTaskIds.has(item.taskId));
        const requesterMismatch = Boolean(item.requesterSet?.size && !reqIds.some((uid) => item.requesterSet?.has(uid)));
        const unboundGroupReceipt = Boolean(item.strictUnbound || (isGroup && !item.taskId && !item.requesterSet?.size));
        if (taskMismatch || requesterMismatch || unboundGroupReceipt) {
            return {
                allowed: false,
                status: 403,
                code: 'resend_unbound_artifact',
                error: '补发成图拦截：目标图片属于同群其他成员或未绑定任务的生图产物，禁止跨用户补发。',
            };
        }
    }
    const receiptBound = Boolean(item &&
        receiptStatMatches &&
        (isOwner ||
            ((!item.taskId || matchedTaskIds.has(item.taskId)) &&
                (!item.requesterSet?.size || reqIds.some((uid) => item.requesterSet?.has(uid))))));
    const explicitOwners = sessionTasks.filter((t) => t.files.has(realFile));
    let taskBound = false;
    if (explicitOwners.length > 0) {
        taskBound = explicitOwners.some((t) => requesterMatched.includes(t));
    }
    if (!receiptBound && !taskBound) {
        return {
            allowed: false,
            status: 403,
            code: 'resend_unbound_artifact',
            error: '补发成图拦截：目标图片未绑定到当前会话中对应请求者的已授权生图任务回执，禁止按时间推测补发。',
        };
    }
    return { allowed: true, status: 200, code: 'ok', error: '' };
}
/** 发图成功后顺带发送可选配文；失败仅记日志，绝不回滚已成功的发图状态（Issue #323）。 */
export async function sendImageCaptionIfAny(ctx, { canonicalKey, key, kind, id, rawCaption, maxChars = 500 }) {
    const cleanCaption = typeof rawCaption === 'string' ? rawCaption.trim() : '';
    if (!cleanCaption || ctx.shouldBlockSilentReply?.(canonicalKey))
        return false;
    const permOk = kind !== 'group' || !ctx.botPermissions
        ? true
        : Boolean(ctx.botPermissions.evaluate({
            action: 'sendText',
            actorRole: 'autonomous',
            groupId: String(id),
            sessionKey: canonicalKey,
            commit: true,
        })?.allowed);
    if (!permOk || typeof ctx.sendMessagesV2 !== 'function')
        return false;
    try {
        const safeMax = Math.max(80, Number(maxChars) || 500);
        const body = cleanCaption.length > safeMax ? cleanCaption.slice(0, safeMax) : cleanCaption;
        const sent = await ctx.sendMessagesV2(canonicalKey, [body], [400]);
        ctx.recordSentMessagesV2?.(canonicalKey, sent);
        return Array.isArray(sent) && sent.length > 0;
    }
    catch (capErr) {
        ctx.log?.(`[image-caption] 配文发送失败 ${key}: ${capErr && typeof capErr === 'object' && 'message' in capErr ? (capErr.message ?? capErr) : capErr}`);
        return false;
    }
}
export function clearGeneratedImageTasksForTest() {
    receipts.clear();
    authorizedTasks.clear();
    pendingCallTasks.clear();
    nextTaskSeq = 1;
}
