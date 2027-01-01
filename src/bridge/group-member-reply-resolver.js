import { GeneratedImageArchive } from '../generated-image-archive.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { lookupLocalMessageByIdOrSeq } from './outbound-reply-pipeline.js';
/**
 * 群成员名片/归属校验与引用回复消息解析器
 * (src/bridge/group-member-reply-resolver.js)
 *
 * 从 src/bridge.js 渐进剥离：
 * - 群成员名片缓存、整群列表回退查询与拍一拍成员归属 fail-closed 校验
 * - 引用消息跨群/跨私聊防越权校验、seq 本地映射与“是否引用机器人自己”判定
 */
import { parsePlatformKey, makePlatformKey } from '../platform-key.js';
import { sanitizeDisplayName } from '../memory-sqlite.js';
import { extractForwardIds, sanitizeForwardId } from '../forward.js';
const GROUP_MEMBER_NAME_TTL_MS = 5 * 60 * 1000;
const GROUP_MEMBER_IDS_TTL_MS = 60 * 1000;
const GROUP_MEMBERS_PUBLIC_TTL_MS = 60 * 1000;
const GROUP_MEMBER_MISS_TTL_MS = 30 * 1000;
import { REPLY_INFO_TTL_MS, incomingReplyRef } from '../v5/incoming-reply.js';
export { rememberIncomingRef, canStreamIncomingReply } from '../v5/incoming-reply.js';
const REPLY_NEGATIVE_TTL_MS = 5 * 1000;
function joinLookup(inFlight, key, load) {
    if (inFlight.has(key))
        return inFlight.get(key);
    const job = Promise.resolve()
        .then(load)
        .finally(() => inFlight.delete(key));
    inFlight.set(key, job);
    return job;
}
function setupMemberQueries({ getBotForKey, segmentsToText, extractMediaFromSegments, rememberSeenForwardIds, log = () => { } }) {
    const groupMemberNameCache = new Map();
    const groupMemberIdsCache = new Map();
    const groupMembersPublicCache = new Map();
    const groupMemberMissCache = new Map();
    const replyInfoCache = new Map();
    const namesInFlight = new Map();
    const listsInFlight = new Map();
    const messagesInFlight = new Map();
    return {
        listsInFlight,
        getBotForKey,
        groupMemberNameCache,
        groupMemberIdsCache,
        namesInFlight,
        groupMemberMissCache,
        groupMembersPublicCache,
        replyInfoCache,
        log,
        messagesInFlight,
        segmentsToText,
        extractMediaFromSegments,
        rememberSeenForwardIds,
    };
}
function createReadPool({ listsInFlight, getBotForKey }) {
    const loadMembers = (key, gid) => joinLookup(listsInFlight, key, () => getBotForKey(key).getGroupMemberList(Number(gid)));
    // 只合并同一连接代际、同一会话的原始只读请求。调用方各自检查撤回和权限；
    // 独立于发送/成员资格校验，短预算不影响这些调用，也不共享调用方的提交权限。
    const incomingReads = new WeakMap();
    function incomingPeer(bot) {
        let peer = incomingReads.get(bot);
        const epoch = `${bot._connectionEpoch}:${bot._httpEpoch}`;
        if (!peer || peer.epoch !== epoch) {
            peer = { epoch, tag: Symbol(), names: new Map(), messages: new Map(), lists: new Map() };
            incomingReads.set(bot, peer);
        }
        return peer;
    }
    function incomingRead(scope, session, select, operation, read) {
        const bot = getBotForKey(session);
        return joinLookup(select(incomingPeer(bot)), `${session}:${operation}`, () => {
            if (!scope.active())
                return null;
            const timeoutMs = Math.max(1, scope.deadline - Date.now());
            return Promise.race([read(bot, { timeoutMs }), scope.expired]);
        });
    }
    return { loadMembers, incomingRead, incomingPeer };
}
function createMemberIndex({ groupMemberNameCache, groupMemberIdsCache }, { loadMembers }) {
    function pruneGroupMemberNameCache() {
        const now = Date.now();
        for (const [k, v] of groupMemberNameCache) {
            if (now - v.ts > GROUP_MEMBER_NAME_TTL_MS)
                groupMemberNameCache.delete(k);
        }
        if (groupMemberNameCache.size > 2000) {
            const keys = [...groupMemberNameCache.keys()].slice(0, groupMemberNameCache.size - 2000);
            for (const k of keys)
                groupMemberNameCache.delete(k);
        }
    }
    async function assertGroupMember(groupId, userId, platform = '') {
        const gid = String(groupId);
        const uid = String(userId);
        const parsedG = parsePlatformKey(gid);
        const targetKey = parsedG ? parsedG.key : platform ? makePlatformKey(platform, 'group', gid) : `group:${gid}`;
        const bareGid = parsedG ? parsedG.id : gid;
        let cached = groupMemberIdsCache.get(targetKey);
        if (!cached || Date.now() - cached.ts > GROUP_MEMBER_IDS_TTL_MS) {
            let list;
            try {
                list = await loadMembers(targetKey, bareGid);
            }
            catch (error) {
                return `无法获取群 ${targetKey} 的成员列表：${error?.message ?? error}`;
            }
            const members = Array.isArray(list) ? list : (list?.data ?? []);
            const ids = new Set(members.map((m) => String(m?.user_id ?? '')).filter(Boolean));
            if (!ids.size)
                return `群 ${targetKey} 的成员列表为空，无法校验拍一拍目标`;
            cached = { ids, ts: Date.now() };
            groupMemberIdsCache.set(targetKey, cached);
            if (groupMemberIdsCache.size > 50) {
                for (const [k, v] of groupMemberIdsCache) {
                    if (Date.now() - v.ts > 10 * 60 * 1000)
                        groupMemberIdsCache.delete(k);
                }
            }
        }
        return cached.ids.has(uid) ? null : `ID ${uid} 不是群 ${bareGid} 的成员，已拒绝拍一拍`;
    }
    function getCachedGroupMemberName(groupId, userId, platform = '') {
        if (!groupId || userId == null || String(userId).trim() === '')
            return '';
        const parsedG = parsePlatformKey(String(groupId));
        const bareGid = parsedG ? parsedG.id : String(groupId);
        const sKey = parsedG ? parsedG.key : platform ? makePlatformKey(platform, 'group', bareGid) : `group:${bareGid}`;
        const hit = groupMemberNameCache.get(`${sKey}:${String(userId).trim()}`);
        if (hit && Date.now() - hit.ts < GROUP_MEMBER_NAME_TTL_MS)
            return String(hit.name || '').trim();
        return '';
    }
    return { pruneGroupMemberNameCache, assertGroupMember, getCachedGroupMemberName };
}
function createNameFetcher({ getBotForKey, groupMemberNameCache, groupMemberMissCache, groupMembersPublicCache, }, { incomingRead, loadMembers }, { pruneGroupMemberNameCache }) {
    async function fetchMemberName(key, sKey, bareGid, userId, scope = null) {
        try {
            let name = null;
            try {
                const info = scope
                    ? await incomingRead(scope, sKey, (p) => p.names, `name:${userId}`, (bot, opts) => bot.getGroupMemberInfo(Number(bareGid), Number(userId), opts))
                    : await getBotForKey(sKey).getGroupMemberInfo(Number(bareGid), Number(userId));
                name = sanitizeDisplayName(info?.card || info?.nickname) || null;
            }
            catch (cause) {
                fallbackChannel.publish('bridge.group-member-reply-resolver:fallback:fetchMemberName.incomingRead', cause);
            }
            if (scope && !scope.active())
                return null;
            const names = [];
            if (name) {
                names.push([key, name]);
            }
            else {
                const list = scope
                    ? await incomingRead(scope, sKey, (p) => p.lists, 'members', (bot, opts) => bot.getGroupMemberList(Number(bareGid), opts))
                    : await loadMembers(sKey, bareGid);
                if (scope && !scope.active())
                    return null;
                const members = Array.isArray(list) ? list : (list?.data ?? []);
                for (const m of members) {
                    const n = sanitizeDisplayName(m?.card || m?.nickname) || null;
                    if (!n)
                        continue;
                    names.push([`${sKey}:${String(m.user_id)}`, n]);
                    if (String(m.user_id) === String(userId))
                        name = n;
                }
            }
            const ts = Date.now();
            const save = () => {
                for (const [id, value] of names)
                    groupMemberNameCache.set(id, { name: value, ts });
                pruneGroupMemberNameCache();
            };
            if (scope)
                scope.effects.push(save);
            else
                save();
            return name;
        }
        catch {
            return null;
        }
    }
    function rememberGroupMemberCard(sessionKey, userId, card = '', nickname = '') {
        const parsedG = parsePlatformKey(String(sessionKey || '').trim());
        const uid = String(userId ?? '').trim();
        if (!parsedG || parsedG.kind !== 'group' || !uid)
            return;
        groupMemberMissCache.delete(`${parsedG.key}:${uid}`);
        const cleanCard = sanitizeDisplayName(card || '');
        const cleanNick = sanitizeDisplayName(nickname || '');
        const displayName = cleanCard || cleanNick;
        if (!displayName)
            return;
        const ts = Date.now();
        groupMemberNameCache.set(`${parsedG.key}:${uid}`, { name: displayName, ts });
        pruneGroupMemberNameCache();
        const cachedList = groupMembersPublicCache.get(parsedG.key);
        if (cachedList && Date.now() - cachedList.ts < GROUP_MEMBERS_PUBLIC_TTL_MS) {
            const entry = { userId: uid, card: cleanCard, nickname: cleanNick, displayName };
            const prevIdx = cachedList.byId.get(uid);
            if (prevIdx !== undefined && cachedList.members[prevIdx]) {
                cachedList.members[prevIdx] = entry;
            }
            else if (cachedList.members.length < 5000) {
                cachedList.byId.set(uid, cachedList.members.length);
                cachedList.members.push(entry);
            }
        }
    }
    return { fetchMemberName, rememberGroupMemberCard };
}
function createNameResolver({ groupMemberNameCache, namesInFlight }, { fetchMemberName }) {
    async function resolveGroupMemberName(groupId, userId, platform = '', scope = null) {
        const parsedG = parsePlatformKey(String(groupId));
        const bareGid = parsedG ? parsedG.id : String(groupId);
        const sKey = parsedG ? parsedG.key : platform ? makePlatformKey(platform, 'group', bareGid) : `group:${bareGid}`;
        const key = `${sKey}:${String(userId)}`;
        const hit = groupMemberNameCache.get(key);
        if (hit && Date.now() - hit.ts < GROUP_MEMBER_NAME_TTL_MS)
            return hit.name;
        if (scope)
            return fetchMemberName(key, sKey, bareGid, userId, scope);
        return joinLookup(namesInFlight, key, () => fetchMemberName(key, sKey, bareGid, userId));
    }
    return { resolveGroupMemberName };
}
function createPublicDirectory({ groupMembersPublicCache, getBotForKey, groupMemberNameCache, groupMemberMissCache, }, { loadMembers }, { pruneGroupMemberNameCache }, { resolveGroupMemberName }) {
    function copyPublicMembers(members, limit) {
        const result = [];
        const count = Math.min(members.length, Math.trunc(limit));
        for (let i = 0; i < count; i++)
            result.push({ ...members[i] });
        return result;
    }
    async function listGroupMembersPublic(sessionKey, { timeoutMs = 1500, maxMembers = 2000 } = {}) {
        const parsedG = parsePlatformKey(String(sessionKey || '').trim());
        if (!parsedG || parsedG.kind !== 'group')
            return [];
        const sKey = `${parsedG.platform || 'qq'}:${parsedG.kind}:${parsedG.id}`;
        const bareGid = parsedG.id;
        const cap = Math.max(1, Math.min(5000, Number(maxMembers) || 2000));
        const hit = groupMembersPublicCache.get(sKey);
        if (hit && Date.now() - hit.ts < GROUP_MEMBERS_PUBLIC_TTL_MS) {
            return copyPublicMembers(hit.members, cap);
        }
        let timer = null;
        try {
            const bot = getBotForKey?.(sKey);
            if (!bot || typeof bot.getGroupMemberList !== 'function')
                return [];
            const budget = Math.max(100, Number(timeoutMs) || 1500);
            const list = await Promise.race([
                loadMembers(sKey, bareGid),
                new Promise((resolve) => {
                    timer = setTimeout(() => resolve(null), budget);
                    timer.unref?.();
                }),
            ]);
            if (!list)
                return [];
            const rawMembers = Array.isArray(list) ? list : Array.isArray(list?.data) ? list.data : [];
            const members = [];
            const byId = new Map();
            const ts = Date.now();
            for (const m of rawMembers) {
                const uid = String(m?.user_id ?? m?.userId ?? '').trim();
                if (!uid || byId.has(uid))
                    continue;
                // 严格只读取群内公开字段 card / nickname，绝不混入机器人私聊好友备注 remark
                const card = sanitizeDisplayName(m?.card || '');
                const nickname = sanitizeDisplayName(m?.nickname || '');
                const publicName = card || nickname;
                if (publicName)
                    groupMemberNameCache.set(`${sKey}:${uid}`, { name: publicName, ts });
                byId.set(uid, members.length);
                members.push({ userId: uid, card, nickname, displayName: publicName || uid });
                if (members.length >= 5000)
                    break;
            }
            pruneGroupMemberNameCache();
            if (members.length > 0) {
                const complete = rawMembers.length <= 5000;
                groupMembersPublicCache.set(sKey, { members, byId, complete, ts });
                if (groupMembersPublicCache.size > 50) {
                    for (const [k, v] of groupMembersPublicCache) {
                        if (ts - v.ts > 10 * 60 * 1000)
                            groupMembersPublicCache.delete(k);
                    }
                    if (groupMembersPublicCache.size > 50) {
                        const oldest = groupMembersPublicCache.keys().next().value;
                        if (oldest !== undefined)
                            groupMembersPublicCache.delete(oldest);
                    }
                }
            }
            return copyPublicMembers(members, cap);
        }
        catch {
            return [];
        }
        finally {
            if (timer)
                clearTimeout(timer);
        }
    }
    async function resolveGroupMemberNamePublic(sessionKey, userId, { timeoutMs = 1500 } = {}) {
        const parsedG = parsePlatformKey(String(sessionKey || '').trim());
        const uid = String(userId ?? '').trim();
        if (!parsedG || parsedG.kind !== 'group' || !uid || uid.toLowerCase() === 'all')
            return '';
        const sKey = parsedG.key;
        const cacheId = `${sKey}:${uid}`;
        const listHit = groupMembersPublicCache.get(sKey);
        if (listHit && Date.now() - listHit.ts < GROUP_MEMBERS_PUBLIC_TTL_MS) {
            const idx = listHit.byId.get(uid);
            if (idx !== undefined && listHit.members[idx]) {
                const m = listHit.members[idx];
                return m.card || m.nickname || '';
            }
            if (listHit.complete)
                return '';
        }
        const nameHit = groupMemberNameCache.get(cacheId);
        if (nameHit && Date.now() - nameHit.ts < GROUP_MEMBER_NAME_TTL_MS) {
            return String(nameHit.name || '');
        }
        const missTs = groupMemberMissCache.get(cacheId);
        if (missTs && Date.now() - missTs < GROUP_MEMBER_MISS_TTL_MS)
            return '';
        let timer = null;
        try {
            const bot = getBotForKey?.(sKey);
            if (!bot)
                return '';
            const budget = Math.max(100, Number(timeoutMs) || 1500);
            let timedOut = false;
            const resolved = await Promise.race([
                resolveGroupMemberName(sKey, uid, parsedG.platform),
                new Promise((resolve) => {
                    timer = setTimeout(() => {
                        timedOut = true;
                        resolve('');
                    }, budget);
                    timer.unref?.();
                }),
            ]);
            const finalName = String(resolved || '');
            if (!finalName && !timedOut) {
                groupMemberMissCache.set(cacheId, Date.now());
                if (groupMemberMissCache.size > 1000) {
                    const now = Date.now();
                    for (const [k, v] of groupMemberMissCache) {
                        if (now - v > GROUP_MEMBER_MISS_TTL_MS)
                            groupMemberMissCache.delete(k);
                    }
                    if (groupMemberMissCache.size > 1000) {
                        const oldest = groupMemberMissCache.keys().next().value;
                        if (oldest !== undefined)
                            groupMemberMissCache.delete(oldest);
                    }
                }
            }
            return finalName;
        }
        catch {
            return '';
        }
        finally {
            if (timer)
                clearTimeout(timer);
        }
    }
    return { listGroupMembersPublic, resolveGroupMemberNamePublic };
}
// A user may quote a transient owner view after its authorization expired.
// Keep such material out of the general-purpose reply cache and model history.
function ownerControlReceipt(message) {
    const text = typeof message === 'string' ? message : message?.flatMap(s => {
        if (s.type !== 'text' || !s.data || !('text' in s.data))
            return [];
        return [String(s.data.text)];
    }).join('');
    return text?.trimStart().startsWith('【私聊总控】');
}
function staleReply(raw, id, scope) {
    if (scope && !scope.active() || raw?.recalled || String(raw?.message_id ?? raw?.messageId ?? id) !== String(id))
        return true;
    return raw?.sender?.user_id != null && raw.user_id != null && String(raw.sender.user_id) !== String(raw.user_id);
}
function trustedReply(hit, kind, conv, self, peer) {
    if (peer && (peer !== hit.peer || hit.selfId !== self))
        return false;
    if (kind === 'group')
        return true;
    if (hit.selfId !== self)
        return false;
    return !hit.info || hit.info.userId === String(conv) || (self !== null && hit.info.userId === self);
}
function replyBelongs(raw, kind, conv, self) {
    const group = raw.group_id ?? raw.groupId;
    if (kind === 'group')
        return group != null && String(group) === String(conv);
    const user = raw.user_id ?? raw.userId ?? raw.sender?.user_id;
    if (group != null || user == null)
        return false;
    if (String(user) === String(conv))
        return true;
    return String(user) === self && String(raw.target_id ?? raw.targetId) === String(conv);
}
function createReplyReader({ replyInfoCache, getBotForKey, log, messagesInFlight, segmentsToText, extractMediaFromSegments, rememberSeenForwardIds, }, { incomingPeer, incomingRead }, { resolveGroupMemberName }, archive) {
    function pruneReplyInfoCache() {
        if (replyInfoCache.size <= 1000)
            return;
        const now = Date.now();
        for (const [k, v] of replyInfoCache) {
            if (now - v.ts > REPLY_INFO_TTL_MS)
                replyInfoCache.delete(k);
        }
        if (replyInfoCache.size > 1000) {
            const oldestKey = replyInfoCache.keys().next().value;
            if (oldestKey !== undefined)
                replyInfoCache.delete(oldestKey);
        }
    }
    async function resolveReplyInfo(kind, convId, messageId, selfId = null, platform = '', scope = null) {
        pruneReplyInfoCache();
        const sKey = platform ? makePlatformKey(platform, kind, convId) : `${kind}:${String(convId)}`;
        const cacheKey = `${sKey}:${String(messageId)}`;
        if (scope && !/^-?[1-9]\d*$/.test(String(messageId)))
            return null;
        if (archive?.isRevoked(sKey, String(messageId)))
            return null;
        const archived = await archive?.lookup(sKey, String(messageId));
        if (scope && !scope.active())
            return null;
        if (archived?.length && archive && (selfId == null || String(selfId) === archive.account()))
            return { sender: '我', text: '[图片]', userId: archive.account(), media: archived, forwardIds: [] };
        const normalized = selfId == null ? null : String(selfId);
        const hit = replyInfoCache.get(cacheKey);
        const peer = scope ? incomingPeer(getBotForKey(sKey)).tag : null;
        if (hit &&
            trustedReply(hit, kind, convId, normalized, peer) &&
            Date.now() - hit.ts < (hit.info ? REPLY_INFO_TTL_MS : REPLY_NEGATIVE_TTL_MS))
            return hit.info;
        const remember = (info) => {
            const ts = Date.now();
            const save = () => replyInfoCache.set(cacheKey, { info, ts, peer, selfId: normalized });
            if (scope)
                scope.effects.push(save);
            else
                save();
            return info;
        };
        try {
            const numericId = Number(messageId);
            if (!Number.isSafeInteger(numericId)) {
                log(`引用消息 id 超出安全整数范围，拒绝解析: ${messageId}`);
                return remember(null);
            }
            // 共享查询，归属判断仍逐请求执行，不能跨群、跨平台复用。
            const raw = scope
                ? await incomingRead(scope, sKey, (p) => p.messages, `quote:${numericId}`, (bot, opts) => bot.getMessage(numericId, opts))
                : await (() => {
                    let timer;
                    return Promise.race([
                        joinLookup(messagesInFlight, cacheKey, () => getBotForKey(sKey).getMessage(numericId, { timeoutMs: 650 })),
                        new Promise((resolve) => {
                            timer = setTimeout(() => resolve(null), 650);
                            timer.unref?.();
                        }),
                    ]).finally(() => clearTimeout(timer));
                })();
            if (archive?.isRevoked(sKey, String(messageId)) || staleReply(raw, messageId, scope))
                return null;
            if (!raw)
                return scope ? null : remember(null);
            if (ownerControlReceipt(raw.message))
                return remember(null);
            const resolveReplyTarget = async () => {
                if (!replyBelongs(raw, kind, convId, normalized))
                    return remember(null);
                const sender = sanitizeDisplayName(raw.sender?.card || raw.sender?.nickname) || String(raw.sender?.user_id ?? raw.user_id ?? '未知');
                const text = await segmentsToText(raw.message ?? [], {
                    resolveAtName: kind === 'group' ? (scope?.resolveAtName ?? ((qq) => resolveGroupMemberName(convId, qq, platform))) : null,
                    includeReply: false,
                });
                if (scope && !scope.active())
                    return null;
                const senderUserId = raw.sender?.user_id ?? raw.user_id ?? null;
                const replyForwardIds = extractForwardIds(raw.message ?? [])
                    .map(sanitizeForwardId)
                    .filter(Boolean);
                const replyMedia = extractMediaFromSegments(raw.message ?? []);
                // 实时入站由 appendSocialV2Message 在按序入库时登记，迟到或被撤回的引用不可登记。
                if (!scope && replyForwardIds.length) {
                    rememberSeenForwardIds(sKey, replyForwardIds);
                }
                const info = {
                    sender: String(sender ?? ''),
                    text: String(text ?? '').slice(0, 200),
                    userId: senderUserId != null ? String(senderUserId) : null,
                    forwardIds: replyForwardIds,
                    media: replyMedia,
                };
                return remember(info);
            };
            return await resolveReplyTarget();
        }
        catch (error) {
            if (scope && !scope.active())
                return null;
            log('解析引用消息失败:', error?.message ?? error);
            return scope ? null : remember(null);
        }
    }
    // The send path only needs a verified id. Do not parse body text, resolve
    // mentions or populate a partial entry in the full reply-info cache.
    return { resolveReplyInfo, pruneReplyInfoCache };
}
function createReplyChecks({ replyInfoCache, messagesInFlight, getBotForKey, }, { resolveReplyInfo }) {
    async function verifyReplyId(st, kind, convId, id, platform, local) {
        if (!/^-?[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))
            return null;
        const key = platform ? makePlatformKey(platform, kind, convId) : `${kind}:${String(convId)}`;
        const cacheKey = `${key}:${id}`;
        const cached = replyInfoCache.get(cacheKey);
        if (cached?.info && Date.now() - cached.ts < REPLY_INFO_TTL_MS && (kind === 'group' || String(cached.info.userId) === String(convId)))
            return { messageId: id };
        if (cached && !cached.info && Date.now() - cached.ts < REPLY_NEGATIVE_TTL_MS)
            return null;
        let timer;
        try {
            const raw = await Promise.race([
                joinLookup(messagesInFlight, cacheKey, () => getBotForKey(key).getMessage(Number(id))),
                new Promise((resolve) => {
                    timer = setTimeout(() => resolve(null), 250);
                }),
            ]);
            if (!raw || raw.recalled || String(raw.message_id ?? raw.messageId ?? id) !== id)
                return null;
            const group = raw.group_id ?? raw.groupId;
            const user = raw.user_id ?? raw.userId ?? raw.sender?.user_id;
            if (kind === 'group'
                ? group == null || String(group) !== String(convId)
                : kind !== 'private' || group != null || user == null || String(user) !== String(convId))
                return null;
            // Recall notices replace the original object while get_msg is pending.
            if (local && !st?.recentMessages?.includes(local))
                return null;
            if (st?.recentMessages?.some((m) => m?.recalled && String(m.messageId) === id))
                return null;
            return { messageId: id };
        }
        catch {
            return null;
        }
        finally {
            clearTimeout(timer);
        }
    }
    async function resolveReplyTargetV2(st, kind, convId, ref, platform = '', { idOnly = false } = {}) {
        const refStr = String(ref ?? '').trim();
        if (!refStr)
            return null;
        const { bySeq: found, local } = lookupLocalMessageByIdOrSeq(st, refStr);
        if (local?.recalled)
            return null;
        const incoming = local && incomingReplyRef(local);
        if (incoming && local) {
            const key = platform ? makePlatformKey(platform, kind, convId) : `${kind}:${String(convId)}`;
            if (incoming.key !== key || incoming.id !== String(local.messageId))
                return null;
            if (Date.now() - incoming.ts < REPLY_INFO_TTL_MS) {
                return {
                    messageId: incoming.id,
                    info: {
                        sender: String(local.sender || ''),
                        userId: local.userId ?? null,
                        text: String(local.text || local.plain || '').slice(0, 200),
                        forwardIds: [],
                        media: [],
                    },
                };
            }
        }
        if (idOnly)
            return verifyReplyId(st, kind, convId, String(found?.messageId || refStr), platform, local);
        if (found && found.messageId && String(found.messageId) !== refStr) {
            const realId = String(found.messageId);
            const realInfo = await resolveReplyInfo(kind, convId, realId, null, platform);
            return {
                info: realInfo || {
                    sender: String(found.sender || ''),
                    text: String(found.text || found.plain || '').slice(0, 200),
                    userId: null,
                    messageId: realId,
                    seq: found.seq,
                },
                messageId: realId,
            };
        }
        const info = await resolveReplyInfo(kind, convId, refStr, null, platform);
        if (info)
            return { info, messageId: refStr };
        if (found && found.messageId) {
            const realId = String(found.messageId);
            const realInfo = await resolveReplyInfo(kind, convId, realId, null, platform);
            return {
                info: realInfo || {
                    sender: String(found.sender || ''),
                    text: String(found.text || found.plain || '').slice(0, 200),
                    userId: null,
                    messageId: realId,
                    seq: found.seq,
                },
                messageId: realId,
            };
        }
        return null;
    }
    async function isQuoteTargetSelf(message, kind, id, selfId, platform = '') {
        if (!Array.isArray(message) || selfId == null)
            return false;
        for (const seg of message) {
            if (seg?.type === 'reply' && seg.data?.id != null) {
                const info = await resolveReplyInfo(kind, id, String(seg.data.id), selfId, platform);
                if (info?.userId && String(info.userId) === String(selfId))
                    return true;
            }
        }
        return false;
    }
    return { resolveReplyTargetV2, isQuoteTargetSelf };
}
export function createGroupMemberAndReplyResolver(options) {
    const input = setupMemberQueries(options);
    const readPool = createReadPool(input);
    const memberIndex = createMemberIndex(input, readPool);
    const nameFetcher = createNameFetcher(input, readPool, memberIndex);
    const nameResolver = createNameResolver(input, nameFetcher);
    const publicDirectory = createPublicDirectory(input, readPool, memberIndex, nameResolver);
    let archive = options.archive;
    if (options.archiveOptions) {
        const { cfg, store, stateDir, account } = options.archiveOptions;
        archive = new GeneratedImageArchive(cfg, stateDir, account, () => input.log('生成图归档操作失败，请检查本地存储权限'));
        archive.start(store);
    }
    const replyReader = createReplyReader(input, readPool, nameResolver, archive);
    const replyChecks = createReplyChecks(input, replyReader);
    return {
        groupMemberNameCache: input.groupMemberNameCache,
        groupMemberIdsCache: input.groupMemberIdsCache,
        groupMembersPublicCache: input.groupMembersPublicCache,
        replyInfoCache: input.replyInfoCache,
        pruneGroupMemberNameCache: memberIndex.pruneGroupMemberNameCache,
        assertGroupMember: memberIndex.assertGroupMember,
        getCachedGroupMemberName: memberIndex.getCachedGroupMemberName,
        resolveGroupMemberName: nameResolver.resolveGroupMemberName,
        rememberGroupMemberCard: nameFetcher.rememberGroupMemberCard,
        listGroupMembersPublic: publicDirectory.listGroupMembersPublic,
        resolveGroupMemberNamePublic: publicDirectory.resolveGroupMemberNamePublic,
        pruneReplyInfoCache: replyReader.pruneReplyInfoCache,
        resolveReplyInfo: replyReader.resolveReplyInfo,
        resolveReplyTargetV2: replyChecks.resolveReplyTargetV2,
        isQuoteTargetSelf: replyChecks.isQuoteTargetSelf,
    };
}
