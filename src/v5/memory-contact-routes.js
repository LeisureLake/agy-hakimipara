import { cleanQqAccountRef, cleanWechatAccountRef } from '../identity-links.js';
import { isVirtualSystemFriend } from '../contacts-filter.js';
import { contactCompositeKey } from '../platform-key.js';
import { normalizeProfileGroupId } from '../memory/text-and-member-heuristics.js';
/**
 * SQLite 分层记忆、三维权限矩阵与沉默判官 HTTP 路由模块 (src/routes/memory-v2.js)
 */
export const profilePlatform = (gid) => (/^wechat:/i.test(String(gid || '')) ? 'wechat' : 'qq');
export const isPrivateProfile = (gid) => gid === 'private' || gid === 'wechat:private';
// 缓存的裸号索引在两平台同号时没有该条记录，优先查询带平台的索引。
function memoryFriend(contacts, gid, uid, includeVirtual = false) {
    const platform = profilePlatform(gid);
    const key = contactCompositeKey(platform, uid);
    const friend = contacts.friendPlatformMap?.get(key) || contacts.friendMap?.get(String(uid));
    if (!friend || (friend.platform || 'qq') !== platform || (!includeVirtual && isVirtualSystemFriend(friend)))
        return null;
    return friend;
}
export function isDismissedFriend(keys, platform, uid) {
    return keys?.has(contactCompositeKey(platform, uid)) || (platform === 'qq' && keys?.has(uid));
}
function memoryGroupNames(contacts) {
    return Object.fromEntries([...(contacts.groupMap || []), ...(contacts.groupPlatformMap || [])]);
}
function memoryGroupName(names, gid) {
    const id = normalizeProfileGroupId(gid);
    if (id === 'private')
        return '私聊好友';
    if (id === 'wechat:private')
        return '微信私聊';
    const bare = id.replace(/^wechat:/, '');
    const platform = profilePlatform(id);
    const scoped = (p) => names[contactCompositeKey(p, bare)] || names[`${p}:group:${bare}`];
    return scoped(platform) || (!scoped(platform === 'qq' ? 'wechat' : 'qq') && names[bare]) || '';
}
export async function getMemoryV2Overview({ url, sqliteMemory, getMemContactsCached, sanitizeDisplayName, ctx, sendJson, cfg, }) {
    const groupId = String(url.searchParams.get('groupId') ?? '').trim();
    const scope = String(url.searchParams.get('scope') ?? '').trim();
    const query = String(url.searchParams.get('q') ?? '').trim();
    const forceContacts = url.searchParams.get('refresh') === '1';
    const ov = sqliteMemory.getOverview({ groupId, scope, factQuery: query });
    const contacts = await getMemContactsCached(forceContacts);
    const { friends, dismissedFriendUids } = contacts;
    const groupNames = memoryGroupNames(contacts);
    const visibleFriends = (Array.isArray(friends) ? friends : []).filter((f) => !isVirtualSystemFriend(f));
    const rawProfiles = Array.isArray(ov.profiles) ? ov.profiles : [];
    const uidFallbackNick = new Map();
    for (const p of rawProfiles) {
        const n = sanitizeDisplayName(p?.nickname, 40);
        if (p?.userId && n && n !== '私聊')
            uidFallbackNick.set(contactCompositeKey(profilePlatform(p.groupId), p.userId), n);
    }
    const enriched = rawProfiles.map((p) => {
        const platform = profilePlatform(p.groupId);
        const fInfo = memoryFriend(contacts, p.groupId, p.userId);
        const gName = memoryGroupName(groupNames, p.groupId);
        const curNick = sanitizeDisplayName(p.nickname, 40);
        const resolvedNick = curNick && curNick !== '私聊'
            ? curNick
            : fInfo?.nickname || uidFallbackNick.get(contactCompositeKey(platform, p.userId)) || '';
        return {
            ...p,
            platform,
            nickname: resolvedNick,
            isFriend: Boolean(fInfo),
            remark: fInfo?.remark || '',
            qqNickname: fInfo?.nickname || '',
            groupName: gName,
        };
    });
    const selected = normalizeProfileGroupId(groupId);
    if (!groupId || isPrivateProfile(selected)) {
        const existing = new Set();
        const linked = new Map();
        const links = ctx.getResolvedIdentityLinks?.() || [];
        for (const { qq, wechat, label, isOwner } of links) {
            if (!qq || !wechat)
                continue;
            const identity = { qq, wechat, label, isOwner };
            linked.set(contactCompositeKey('qq', qq), identity);
            linked.set(contactCompositeKey('wechat', wechat), identity);
        }
        for (const p of enriched) {
            const key = contactCompositeKey(p.platform, p.userId);
            if (isPrivateProfile(p.groupId))
                existing.add(key);
            if (p.linkedIdentity)
                linked.set(key, p.linkedIdentity);
        }
        for (const f of visibleFriends) {
            const uid = String(f.user_id || '').trim();
            const platform = f.platform === 'wechat' ? 'wechat' : 'qq';
            const gid = platform === 'wechat' ? 'wechat:private' : 'private';
            const key = contactCompositeKey(platform, uid);
            if (!uid ||
                (selected && gid !== selected) ||
                existing.has(key) ||
                isDismissedFriend(dismissedFriendUids, platform, uid))
                continue;
            existing.add(key);
            enriched.push({
                groupId: gid,
                platform,
                userId: uid,
                linkedIdentity: linked.get(key) || null,
                nickname: f.nickname || uid,
                summary: '',
                tags: [],
                msgCount: 0,
                interactionCount: 0,
                affinity: 0,
                lastSeenAt: 0,
                updatedAt: 0,
                isFriend: true,
                remark: f.remark || '',
                qqNickname: f.nickname || '',
                groupName: memoryGroupName(groupNames, gid),
            });
        }
    }
    sendJson({
        ...ov,
        profiles: enriched,
        groups: cfg.allow?.groups || [],
        groupNames,
        friendsCount: visibleFriends.length,
    });
    return true;
}
export async function handleMemoryV2Growth({ sqliteMemory, sendJson, req, readBody, cfg, }) {
    const growth = sqliteMemory.growth;
    if (!growth) {
        sendJson({ ok: false }, 503);
        return true;
    }
    let message = '';
    if (req.method === 'POST') {
        const { scope = '', action = '', item } = (await readBody()) || {};
        const profile = growth.snapshot(scope);
        if (!['撤销', '停用', '恢复', '暂停', '断开', '开启', '联动'].includes(action) ||
            !profile ||
            (profile.group && ['联动', '断开'].includes(action)) ||
            (cfg.socialV2?.memoryV2?.enabled === false && ['开启', '联动'].includes(action))) {
            sendJson({ ok: false, error: '请先在主人私聊中开启成长与长期记忆。' }, 400);
            return true;
        }
        message = growth.command(scope, action, typeof item === 'string' ? item : '');
    }
    sendJson({ ok: true, profiles: growth.profiles(), message });
    return true;
}
export async function getMemoryV2Affection({ url, sqliteMemory, getMemContactsCached, sanitizeDisplayName, sendJson, cfg, }) {
    const groupId = String(url.searchParams.get('groupId') ?? '').trim();
    const stage = String(url.searchParams.get('stage') ?? '').trim();
    const lockedOnly = url.searchParams.get('locked') === '1';
    const query = String(url.searchParams.get('q') ?? '').trim();
    const forceContacts = url.searchParams.get('refresh') === '1';
    const ov = sqliteMemory.getAffectionOverview({ groupId, stage, lockedOnly, query });
    const contacts = await getMemContactsCached(forceContacts);
    const groupNames = memoryGroupNames(contacts);
    const enriched = (Array.isArray(ov.profiles) ? ov.profiles : []).map((p) => {
        const fInfo = memoryFriend(contacts, p.groupId, p.userId);
        const gName = memoryGroupName(groupNames, p.groupId);
        const curNick = sanitizeDisplayName(p.nickname, 40);
        const mergedScopes = Array.isArray(p.mergedGroupIds) && p.mergedGroupIds.length > 0
            ? p.mergedGroupIds.map((gid) => ({
                groupId: String(gid),
                name: memoryGroupName(groupNames, gid),
            }))
            : undefined;
        return {
            ...p,
            platform: profilePlatform(p.groupId),
            nickname: curNick && curNick !== '私聊' ? curNick : fInfo?.nickname || p.userId || '',
            isFriend: Boolean(fInfo),
            remark: fInfo?.remark || '',
            qqNickname: fInfo?.nickname || '',
            groupName: gName,
            ...(mergedScopes ? { mergedScopes } : {}),
        };
    });
    sendJson({
        ...ov,
        profiles: enriched,
        groups: cfg.allow?.groups || [],
        groupNames,
    });
    return true;
}
export async function postMemoryV2ProfileDelete({ readBody, sqliteMemory, dismissFriendProfile, sendJson, }) {
    const body = await readBody();
    const groupId = normalizeProfileGroupId(body?.groupId);
    const userId = String(body?.userId || '').trim();
    const cascade = body?.cascade === true;
    const scopeList = Array.isArray(body?.scopes) && body.scopes.length
        ? body.scopes
            .map((s) => ({
            groupId: normalizeProfileGroupId(s?.groupId ?? s),
            userId: String(s?.userId || userId || '').trim(),
        }))
            .filter((s) => s.groupId && s.userId)
        : groupId && userId
            ? [{ groupId, userId }]
            : [];
    let dismissed = false;
    for (const sc of scopeList) {
        if (isPrivateProfile(sc.groupId) && sc.userId) {
            try {
                // 先持久化隐藏键。离线时以尚未删除的档案为依据，写盘失败后仍可原样重试。
                const allowMissing = Boolean(sqliteMemory.hasProfile?.({ groupId: sc.groupId, userId: sc.userId }));
                const did = Boolean((sc.groupId === 'private' && /^\d+$/.test(sc.userId) && dismissFriendProfile(sc.userId)) ||
                    dismissFriendProfile(contactCompositeKey(profilePlatform(sc.groupId), sc.userId), {
                        allowMissing,
                    }));
                if (did)
                    dismissed = true;
            }
            catch {
                sendJson({
                    ok: false,
                    deletedRow: false,
                    dismissed: false,
                    error: '未能保存好友隐藏状态，档案未删除，请重试',
                }, 500, { safeError: true });
                return true;
            }
        }
    }
    let deletedRow = false;
    for (const sc of scopeList) {
        if (sqliteMemory.deleteProfile({ groupId: sc.groupId, userId: sc.userId, cascade }))
            deletedRow = true;
        sqliteMemory.markProfileDeleted?.(sc.groupId, sc.userId);
    }
    sendJson({
        ok: Boolean(deletedRow || dismissed),
        deletedRow,
        dismissed,
        deletedCount: scopeList.length,
    });
    return true;
}
export async function getMemoryV2MemberDetail({ url, sqliteMemory, getMemContactsCached, sendJson, }) {
    const groupId = String(url.searchParams.get('groupId') ?? '').trim();
    const userId = String(url.searchParams.get('userId') ?? '').trim();
    const detail = sqliteMemory.getMemberDetail({ groupId, userId });
    const contacts = await getMemContactsCached();
    const fInfo = memoryFriend(contacts, groupId, userId);
    const gName = memoryGroupName(memoryGroupNames(contacts), groupId);
    sendJson({
        ...detail,
        friendMeta: {
            isFriend: Boolean(fInfo),
            remark: fInfo?.remark || '',
            qqNickname: fInfo?.nickname || '',
            groupName: gName,
        },
    });
    return true;
}
function collectStarContacts({ cfg, contacts, cleanNameFn, sqliteMemory, ctx, }) {
    const ownerSet = new Set([
        cfg.ownerQQ,
        cfg.ownerQq,
        cfg.allow?.owner,
        ...(Array.isArray(cfg.allow?.owners) ? cfg.allow.owners : []),
    ]
        .flatMap((v) => String(v ?? '').split(/[,\s]+/))
        .map((s) => cleanQqAccountRef(s) || s.trim())
        .filter(Boolean));
    const privContactMap = new Map();
    const pendingWxAllowIds = [];
    const allowPrivCandidates = [
        ...(Array.isArray(cfg.allow?.users) ? cfg.allow.users : []),
        ...(Array.isArray(cfg.allow?.private) ? cfg.allow.private : []),
        ...(Array.isArray(cfg.allow?.privates) ? cfg.allow.privates : []),
    ];
    for (const rawU of allowPrivCandidates) {
        const rawStr = String(rawU ?? '').trim();
        if (!rawStr)
            continue;
        if (/^wechat:/i.test(rawStr)) {
            const wxUid = rawStr.replace(/^wechat:(?:private:)?/i, '').trim();
            if (wxUid)
                pendingWxAllowIds.push(wxUid);
            continue;
        }
        const u = rawStr.replace(/^(?:qq:)?(?:private:)?/i, '').replace(/\D/g, '');
        if (!u)
            continue;
        const fInfo = memoryFriend(contacts, 'private', u, true);
        if (fInfo && isVirtualSystemFriend(fInfo))
            continue;
        privContactMap.set(u, cleanNameFn(fInfo?.remark || fInfo?.nickname || u, 28) || u);
    }
    for (const u of ownerSet) {
        if (/^\d{5,12}$/.test(u) && !privContactMap.has(u)) {
            const fInfo = memoryFriend(contacts, 'private', u);
            privContactMap.set(u, cleanNameFn(fInfo?.remark || fInfo?.nickname || u, 28) || u);
        }
    }
    if (typeof sqliteMemory.listProfiles === 'function') {
        for (const p of sqliteMemory.listProfiles({ groupId: 'private', limit: 60 })) {
            const u = String(p?.userId || '').trim();
            if (!u || u.startsWith('name:'))
                continue;
            const fInfo = memoryFriend(contacts, 'private', u, true);
            if (fInfo && isVirtualSystemFriend(fInfo))
                continue;
            const lbl = cleanNameFn(fInfo?.remark || p.nickname || fInfo?.nickname || u, 28) || u;
            privContactMap.set(u, lbl);
        }
    }
    const resolvedOwnerWx = (typeof ctx.resolveOwnerWechatUid === 'function'
        ? String(ctx.resolveOwnerWechatUid() || '').trim()
        : '') || cleanWechatAccountRef(cfg.wechat?.ownerWechatId);
    const wxPrivContactMap = new Map();
    for (const wxUid of pendingWxAllowIds) {
        if (!wxPrivContactMap.has(wxUid))
            wxPrivContactMap.set(wxUid, wxUid);
    }
    if (typeof sqliteMemory.listProfiles === 'function') {
        for (const p of sqliteMemory.listProfiles({ groupId: 'wechat:private', limit: 60 })) {
            const u = String(p?.userId || '').trim();
            if (!u || u.startsWith('name:'))
                continue;
            const lbl = cleanNameFn(p.nickname || p.dmNickname || u, 28) || u;
            wxPrivContactMap.set(u, lbl);
        }
    }
    if (/^\d{5,24}$/.test(resolvedOwnerWx) && !wxPrivContactMap.has(resolvedOwnerWx)) {
        wxPrivContactMap.set(resolvedOwnerWx, `主人微信 (${resolvedOwnerWx})`);
    }
    return { wxPrivContactMap, privContactMap, resolvedOwnerWx, ownerSet };
}
export async function getMemoryV2Starmap({ url, sqliteMemory, getMemContactsCached, sanitizeDisplayName, cfg, ctx, sendJson, }) {
    const groupId = String(url.searchParams.get('groupId') ?? '').trim();
    const scope = String(url.searchParams.get('scope') ?? '').trim();
    const limitNodes = Number(url.searchParams.get('limitNodes') ?? 140) || 140;
    const graph = typeof sqliteMemory.getStarMapGraph === 'function'
        ? sqliteMemory.getStarMapGraph({ groupId, scope, limitNodes })
        : { ok: false, nodes: [], edges: [], stats: {} };
    const contacts = await getMemContactsCached();
    const groupNames = memoryGroupNames(contacts);
    const cleanNameFn = typeof sanitizeDisplayName === 'function'
        ? sanitizeDisplayName
        : (s, n = 32) => String(s || '')
            .trim()
            .slice(0, n);
    const { wxPrivContactMap, privContactMap, resolvedOwnerWx, ownerSet } = collectStarContacts({
        cfg,
        contacts,
        cleanNameFn,
        sqliteMemory,
        ctx,
    });
    const privTargetMatch = /^(?:(qq|wechat):)?private:([^:\s]+)$/i.exec(scope || groupId);
    const privTargetUid = privTargetMatch?.[2] ? String(privTargetMatch[2]).trim() : '';
    const targetPlatform = privTargetMatch?.[1]?.toLowerCase() || 'qq';
    const peer = privTargetUid ? ctx.resolveLinkedPeer?.(privTargetUid, targetPlatform) : null;
    const enrichedNodes = (Array.isArray(graph?.nodes) ? graph.nodes : []).map((n) => {
        if (n.type === 'group') {
            if (n.groupId === 'private' || n.groupId === 'wechat:private') {
                const isNodeWc = n.groupId === 'wechat:private';
                const platform = profilePlatform(n.groupId);
                const uid = platform === targetPlatform ? privTargetUid : peer?.peerPlatform === platform ? peer.peerUid : '';
                const pName = uid ? (isNodeWc ? wxPrivContactMap : privContactMap).get(uid) || uid : '';
                const prefix = isNodeWc ? '🔒 微信私聊猫窝' : '🔒 私聊猫窝';
                return { ...n, label: pName ? `${prefix} · ${pName}` : prefix };
            }
            if (n.groupId && n.groupId !== 'global') {
                const gName = memoryGroupName(groupNames, n.groupId);
                return gName ? { ...n, label: `${gName} (${n.groupId})` } : n;
            }
            return n;
        }
        if (n.type === 'member' && n.userId) {
            const uidStr = String(n.userId);
            const isNodeWc = String(n.groupId || '')
                .toLowerCase()
                .startsWith('wechat:');
            const fInfo = memoryFriend(contacts, n.groupId, uidStr);
            const display = cleanNameFn(fInfo?.remark || n.label || fInfo?.nickname || uidStr, 32);
            const isNodeOwner = isNodeWc
                ? Boolean(resolvedOwnerWx && uidStr === resolvedOwnerWx)
                : ownerSet.has(uidStr);
            return {
                ...n,
                label: display || uidStr,
                isOwner: isNodeOwner ||
                    Boolean(n.linkedIdentity &&
                        typeof n.linkedIdentity === 'object' &&
                        'isOwner' in n.linkedIdentity &&
                        n.linkedIdentity.isOwner),
            };
        }
        return n;
    });
    const privateContacts = [
        ...[...privContactMap.entries()].slice(0, 40).map(([uid, label]) => ({
            uid,
            scope: `private:${uid}`,
            platform: 'qq',
            label,
            isOwner: ownerSet.has(uid),
        })),
        ...[...wxPrivContactMap.entries()].slice(0, 20).map(([uid, label]) => ({
            uid,
            scope: `wechat:private:${uid}`,
            platform: 'wechat',
            label: `[微信] ${label}`,
            isOwner: Boolean(resolvedOwnerWx && uid === resolvedOwnerWx),
        })),
    ];
    sendJson({
        ...graph,
        nodes: enrichedNodes,
        groups: cfg.allow?.groups || [],
        groupNames,
        privateContacts,
    });
    return true;
}
