import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import { filterRealFriends } from '../contacts-filter.js';
import { sanitizeDisplayName } from '../memory-sqlite.js';
import { SUPPORTED_PLATFORMS, makePlatformKey, contactCompositeKey } from '../platform-key.js';
function supportedPlatform(value) {
    return SUPPORTED_PLATFORMS.some((platform) => platform === value);
}
function createWechatMap(input) {
    const { WECHAT_ID_MAP_FILE, readJsonSafe, wechatEntityIds } = input;
    const wechatIdMapNames = {
        groups: new Map(),
        friends: new Map(),
    };
    let lastWechatIdMapMtimeMs = -1;
    function seedWechatEntityIdsFromIdMap() {
        let mtimeMs = -2;
        try {
            const st = WECHAT_ID_MAP_FILE ? fs.statSync(WECHAT_ID_MAP_FILE) : null;
            if (!st)
                return;
            mtimeMs = Number(st.mtimeMs || 0);
        }
        catch {
            return;
        }
        if (mtimeMs === lastWechatIdMapMtimeMs)
            return;
        lastWechatIdMapMtimeMs = mtimeMs;
        const idMapData = readJsonSafe(WECHAT_ID_MAP_FILE, null);
        const entries = idMapData?.entries;
        if (!entries || typeof entries !== 'object')
            return;
        for (const [k, item] of Object.entries(entries)) {
            if (!item || typeof item !== 'object')
                continue;
            const numId = String(item.id ?? '').trim();
            if (!/^\d+$/.test(numId))
                continue;
            const isGroup = item.is_group === true || String(k).startsWith('g:');
            const rawName = sanitizeDisplayName(item.remark || item.name || item.nickname || '', isGroup ? 50 : 40);
            if (isGroup) {
                wechatEntityIds.groups.add(numId);
                if (rawName)
                    wechatIdMapNames.groups.set(numId, rawName);
            }
            else {
                wechatEntityIds.friends.add(numId);
                if (rawName && rawName !== '私聊')
                    wechatIdMapNames.friends.set(numId, rawName);
            }
        }
    }
    return { seedWechatEntityIdsFromIdMap, wechatIdMapNames };
}
function friendsListChanged(prevList, nextList) {
    if (prevList.length !== nextList.length)
        return true;
    for (let i = 0; i < nextList.length; i += 1) {
        const a = prevList[i];
        const b = nextList[i];
        if (!a || !b || a.user_id !== b.user_id || (a.platform || '') !== (b.platform || '') || a.nickname !== b.nickname || a.remark !== b.remark) {
            return true;
        }
    }
    return false;
}
function createContactSnapshots({ qqEntityIds, wechatEntityIds, memContactsCache, contactRowsWhileEnabled, persistContactsCacheSnapshot, }) {
    function contactPlatform(value) {
        const platform = String(value ?? '').trim().toLowerCase();
        return supportedPlatform(platform) ? platform : 'qq';
    }
    function applyContactsSnapshotImpl({ friends = null, groups = null, dismissedFriendUids = null, persist = true, allowEmptyGroups = false, } = {}) {
        friends = contactRowsWhileEnabled(friends, 'contacts');
        groups = contactRowsWhileEnabled(groups, 'groups');
        let changed = false;
        if (Array.isArray(friends)) {
            const nextFriends = [];
            const nextFriendPlatMap = new Map();
            const uidCounts = new Map();
            for (const f of filterRealFriends(friends)) {
                const uid = String(f?.user_id ?? '').trim();
                if (!uid)
                    continue;
                const platform = contactPlatform(f?.platform);
                const cKey = contactCompositeKey(platform, uid);
                if (!cKey || nextFriendPlatMap.has(cKey))
                    continue;
                if (platform === 'qq')
                    qqEntityIds.friends.add(uid);
                else if (platform === 'wechat')
                    wechatEntityIds.friends.add(uid);
                const info = {
                    user_id: uid,
                    platform,
                    contactKey: cKey,
                    sessionKey: makePlatformKey(platform, 'private', uid),
                    nickname: sanitizeDisplayName(f?.nickname ?? '', 40),
                    remark: sanitizeDisplayName(f?.remark ?? '', 40),
                };
                nextFriends.push(info);
                nextFriendPlatMap.set(cKey, info);
                uidCounts.set(uid, (uidCounts.get(uid) || 0) + 1);
            }
            const nextFriendMap = new Map();
            for (const info of nextFriends) {
                if (uidCounts.get(info.user_id) === 1) {
                    nextFriendMap.set(info.user_id, info);
                }
            }
            if (friendsListChanged(memContactsCache.friends, nextFriends)) {
                memContactsCache.friends = nextFriends;
                memContactsCache.friendPlatformMap = nextFriendPlatMap;
                memContactsCache.friendMap = nextFriendMap;
                changed = true;
            }
        }
        if (Array.isArray(groups) && (groups.length > 0 || allowEmptyGroups)) {
            const nextGroups = [];
            const nextGroupPlatMap = new Map();
            const gidCounts = new Map();
            for (const g of groups) {
                const gid = String(g?.group_id ?? '').trim();
                if (!gid)
                    continue;
                const platform = contactPlatform(g?.platform);
                const cKey = contactCompositeKey(platform, gid);
                const gName = sanitizeDisplayName(g?.group_name ?? '', 50);
                if (platform === 'qq')
                    qqEntityIds.groups.add(gid);
                else if (platform === 'wechat')
                    wechatEntityIds.groups.add(gid);
                if (!gName || !cKey || nextGroupPlatMap.has(cKey))
                    continue;
                nextGroupPlatMap.set(cKey, gName);
                nextGroups.push({
                    group_id: gid,
                    group_name: gName,
                    platform,
                    contactKey: cKey,
                    sessionKey: makePlatformKey(platform, 'group', gid),
                });
                gidCounts.set(gid, (gidCounts.get(gid) || 0) + 1);
            }
            const nextGroupMap = new Map();
            for (const g of nextGroups) {
                if (gidCounts.get(g.group_id) === 1) {
                    nextGroupMap.set(g.group_id, g.group_name);
                }
            }
            if (nextGroupPlatMap.size > 0 || allowEmptyGroups) {
                memContactsCache.groups = nextGroups;
                memContactsCache.groupPlatformMap = nextGroupPlatMap;
                memContactsCache.groupMap = nextGroupMap;
                changed = true;
            }
        }
        if (Array.isArray(dismissedFriendUids)) {
            const nextDismissed = new Set(dismissedFriendUids.map((u) => String(u ?? '').trim()).filter(Boolean));
            const sameSize = nextDismissed.size === memContactsCache.dismissedFriendUids.size;
            const allMatch = sameSize && [...nextDismissed].every((u) => memContactsCache.dismissedFriendUids.has(u));
            if (!allMatch) {
                memContactsCache.dismissedFriendUids = nextDismissed;
                changed = true;
            }
        }
        if (changed && persist) {
            persistContactsCacheSnapshot();
        }
        return changed;
    }
    return { friendsListChanged, applyContactsSnapshotImpl };
}
function hydrateContacts(input, seedWechatEntityIdsFromIdMap, getPauses, applyContactsSnapshotImpl) {
    const { memContactsCache, readJsonSafe, CONTACTS_CACHE_FILE, qqEntityIds, wechatEntityIds } = input;
    seedWechatEntityIdsFromIdMap();
    if (memContactsCache.hydrated)
        return;
    memContactsCache.hydrated = true;
    const saved = readJsonSafe(CONTACTS_CACHE_FILE, null);
    if (saved && typeof saved === 'object') {
        for (const platform of ['qq', 'wechat']) {
            for (const scope of ['contacts', 'groups']) {
                getPauses()[platform][scope] = saved.contactPauses?.[platform]?.[scope] === true;
            }
        }
        if (Array.isArray(saved.qqGroups)) {
            for (const gid of saved.qqGroups) {
                const clean = String(gid ?? '').trim();
                if (clean)
                    qqEntityIds.groups.add(clean);
            }
        }
        if (Array.isArray(saved.qqFriends)) {
            for (const uid of saved.qqFriends) {
                const clean = String(uid ?? '').trim();
                if (clean)
                    qqEntityIds.friends.add(clean);
            }
        }
        if (Array.isArray(saved.wechatGroups)) {
            for (const gid of saved.wechatGroups) {
                const clean = String(gid ?? '').trim();
                if (clean)
                    wechatEntityIds.groups.add(clean);
            }
        }
        if (Array.isArray(saved.wechatFriends)) {
            for (const uid of saved.wechatFriends) {
                const clean = String(uid ?? '').trim();
                if (clean)
                    wechatEntityIds.friends.add(clean);
            }
        }
        const rawFriends = Array.isArray(saved.friends) ? saved.friends : null;
        const hadVirtualFriends = Boolean(rawFriends && filterRealFriends(rawFriends).length !== rawFriends.length);
        const resolvedFriends = rawFriends ? [] : null;
        const mergeContactSources = () => {
            const quarantined = [];
            if (rawFriends && resolvedFriends) {
                for (const f of filterRealFriends(rawFriends)) {
                    const uid = String(f?.user_id ?? '').trim();
                    if (!uid)
                        continue;
                    const pRaw = String(f?.platform ?? '')
                        .trim()
                        .toLowerCase();
                    if (supportedPlatform(pRaw)) {
                        resolvedFriends.push({ ...f, platform: pRaw });
                        continue;
                    }
                    const inQq = qqEntityIds.friends.has(uid);
                    const inWx = wechatEntityIds.friends.has(uid);
                    if (inWx && !inQq) {
                        resolvedFriends.push({ ...f, platform: 'wechat' });
                    }
                    else if (inQq && !inWx) {
                        resolvedFriends.push({ ...f, platform: 'qq' });
                    }
                    else {
                        quarantined.push({
                            kind: 'friend',
                            id: uid,
                            reason: inQq && inWx ? 'ambiguous' : 'unknown',
                            nickname: sanitizeDisplayName(f?.nickname ?? '', 40),
                        });
                    }
                }
            }
            const rawGroups = Array.isArray(saved.groups) ? saved.groups : null;
            const resolvedGroups = rawGroups ? [] : null;
            if (rawGroups && resolvedGroups) {
                for (const g of rawGroups) {
                    const gid = String(g?.group_id ?? '').trim();
                    if (!gid)
                        continue;
                    const pRaw = String(g?.platform ?? '')
                        .trim()
                        .toLowerCase();
                    if (supportedPlatform(pRaw)) {
                        resolvedGroups.push({ ...g, platform: pRaw });
                        continue;
                    }
                    const inQq = qqEntityIds.groups.has(gid);
                    const inWx = wechatEntityIds.groups.has(gid);
                    if (inWx && !inQq) {
                        resolvedGroups.push({ ...g, platform: 'wechat' });
                    }
                    else if (inQq && !inWx) {
                        resolvedGroups.push({ ...g, platform: 'qq' });
                    }
                    else {
                        quarantined.push({
                            kind: 'group',
                            id: gid,
                            reason: inQq && inWx ? 'ambiguous' : 'unknown',
                            group_name: sanitizeDisplayName(g?.group_name ?? '', 50),
                        });
                    }
                }
            }
            memContactsCache.quarantinedContacts = quarantined;
            applyContactsSnapshotImpl({
                friends: resolvedFriends,
                groups: resolvedGroups,
                dismissedFriendUids: Array.isArray(saved.dismissedFriendUids) ? saved.dismissedFriendUids : null,
                persist: hadVirtualFriends || quarantined.length > 0,
            });
        };
        mergeContactSources();
    }
}
export function createContactCache(input) {
    const { memContactsCache, atomicWriteJson, CONTACTS_CACHE_FILE, qqEntityIds, wechatEntityIds } = input;
    const { seedWechatEntityIdsFromIdMap, wechatIdMapNames } = createWechatMap(input);
    const emptyContactPauses = () => ({
        qq: { contacts: false, groups: false },
        wechat: { contacts: false, groups: false },
    });
    let contactPauses = emptyContactPauses();
    let contactsCacheEpoch = 0;
    function getContactsCacheControls() {
        seedContactsCacheFromDiskImpl();
        return { paused: contactPauses, epoch: contactsCacheEpoch };
    }
    function contactRowsWhileEnabled(rows, scope, paused = contactPauses) {
        return Array.isArray(rows) ? rows.filter((row) => !paused[row?.platform === 'wechat' ? 'wechat' : 'qq'][scope]) : rows;
    }
    function writeContactsCacheSnapshot({ friends = memContactsCache.friends, groups = memContactsCache.groups, paused = contactPauses, dismissedFriendUids = memContactsCache.dismissedFriendUids, } = {}) {
        atomicWriteJson(CONTACTS_CACHE_FILE, {
            updatedAt: Date.now(),
            friends,
            groups,
            contactPauses: paused,
            dismissedFriendUids: [...dismissedFriendUids],
            // These sets are routing/ambiguity evidence, not disposable list data.
            qqGroups: [...qqEntityIds.groups],
            qqFriends: [...qqEntityIds.friends],
            wechatGroups: [...wechatEntityIds.groups],
            wechatFriends: [...wechatEntityIds.friends],
            quarantinedContacts: memContactsCache.quarantinedContacts,
        });
    }
    function persistContactsCacheSnapshot() {
        try {
            writeContactsCacheSnapshot();
        }
        catch (cause) {
            fallbackChannel.publish('bridge.contacts-and-session-runner:write:persistContactsCacheSnapshot.writeContactsCacheSnapshot', cause);
        }
    }
    function setContactsCachePaused(platform, scope, paused) {
        if (!['qq', 'wechat'].includes(platform) || !['contacts', 'groups', 'all'].includes(scope)) {
            throw new TypeError('Invalid contact cache scope');
        }
        seedContactsCacheFromDiskImpl();
        const next = { ...contactPauses, [platform]: { ...contactPauses[platform] } };
        for (const kind of scope === 'all' ? ['contacts', 'groups'] : [scope])
            next[platform][kind] = paused === true;
        const friends = contactRowsWhileEnabled(memContactsCache.friends, 'contacts', next);
        const groups = contactRowsWhileEnabled(memContactsCache.groups, 'groups', next);
        const cleared = memContactsCache.friends.length - friends.length + (memContactsCache.groups.length - groups.length);
        // Commit first so a failed write cannot falsely report a durable clear.
        writeContactsCacheSnapshot({ friends, groups, paused: next });
        contactPauses = next;
        contactsCacheEpoch += 1;
        if (cleared > 0)
            applyContactsSnapshotImpl({ friends, groups, persist: false, allowEmptyGroups: true });
        memContactsCache.at = 0;
        return { cleared, paused: contactPauses };
    }
    const { friendsListChanged, applyContactsSnapshotImpl } = createContactSnapshots({
        qqEntityIds,
        wechatEntityIds,
        memContactsCache,
        contactRowsWhileEnabled,
        persistContactsCacheSnapshot,
    });
    function seedContactsCacheFromDiskImpl() {
        hydrateContacts(input, seedWechatEntityIdsFromIdMap, () => contactPauses, applyContactsSnapshotImpl);
    }
    return {
        seedContactsCacheFromDiskImpl,
        seedWechatEntityIdsFromIdMap,
        wechatIdMapNames,
        writeContactsCacheSnapshot,
        persistContactsCacheSnapshot,
        setContactsCachePaused,
        getContactsCacheControls,
        applyContactsSnapshotImpl,
        friendsListChanged,
        get contactPauses() {
            return contactPauses;
        },
        get contactsCacheEpoch() {
            return contactsCacheEpoch;
        },
    };
}
