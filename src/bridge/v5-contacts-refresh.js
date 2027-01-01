import { sanitizeDisplayName } from '../memory-sqlite.js';
import { parsePlatformKey, contactCompositeKey } from '../platform-key.js';
export function createDismissalControls(input, cache) {
    const { memContactsCache } = input;
    const { seedContactsCacheFromDiskImpl, writeContactsCacheSnapshot } = cache;
    function dismissFriendProfile(userId, { allowMissing = false } = {}) {
        seedContactsCacheFromDiskImpl();
        const raw = String(userId ?? '').trim();
        if (!raw)
            return false;
        const parsed = parsePlatformKey(raw);
        const normKey = parsed?.kind === 'private' && parsed.explicit ? `${parsed.platform}:${parsed.id}` : raw;
        const inFriends = memContactsCache.friendPlatformMap.has(normKey) || memContactsCache.friendMap.has(normKey);
        const alreadyDismissed = memContactsCache.dismissedFriendUids.has(normKey);
        if (!inFriends && !alreadyDismissed && !allowMissing)
            return false;
        if (!alreadyDismissed) {
            const next = new Set(memContactsCache.dismissedFriendUids).add(normKey);
            writeContactsCacheSnapshot({ dismissedFriendUids: next });
            memContactsCache.dismissedFriendUids = next;
        }
        return true;
    }
    function undismissFriendProfile(userId) {
        seedContactsCacheFromDiskImpl();
        const raw = String(userId ?? '').trim();
        if (!raw)
            return false;
        const parsed = parsePlatformKey(raw);
        const normKey = parsed?.kind === 'private' && parsed.explicit ? `${parsed.platform}:${parsed.id}` : raw;
        const previous = memContactsCache.dismissedFriendUids;
        // QQ 裸号和显式键代表同一张卡片。一次写入，避免两次写盘间留下半恢复状态。
        const qqUid = /^(?:qq:)?(\d+)$/.exec(normKey)?.[1];
        const keys = qqUid ? [raw, qqUid, `qq:${qqUid}`] : [raw, normKey];
        if (!keys.some((key) => previous.has(key)))
            return false;
        const next = new Set(previous);
        for (const key of keys)
            next.delete(key);
        writeContactsCacheSnapshot({ dismissedFriendUids: next });
        memContactsCache.dismissedFriendUids = next;
        return true;
    }
    return { dismissFriendProfile, undismissFriendProfile };
}
export function createContactRefresh(input, cache) {
    const { memContactsCache, getCfg, getBot, getWechatBot, getWhaleWechatAdapter } = input;
    const { seedContactsCacheFromDiskImpl, getContactsCacheControls, applyContactsSnapshotImpl } = cache;
    async function getMemContactsCached(force = false) {
        // Reading controls also hydrates disk contacts and the WeChat directory.
        const { paused, epoch } = getContactsCacheControls();
        const now = Date.now();
        if (!force && memContactsCache.at > 0 && now - memContactsCache.at < 180_000) {
            return memContactsCache;
        }
        const cfg = getCfg();
        const bot = getBot();
        const wechatBot = getWechatBot();
        const whaleAdapter = typeof getWhaleWechatAdapter === 'function' ? getWhaleWechatAdapter() : null;
        const qqOnline = Boolean(bot?.isConnected || cfg.onebot?.httpUrl);
        const wxOnline = Boolean(wechatBot?.isConnected);
        const whaleHasContacts = Boolean(whaleAdapter && (!paused.wechat.contacts || !paused.wechat.groups) && (whaleAdapter.isOnline?.() || whaleAdapter.hasMappedContacts?.()));
        if (qqOnline || wxOnline || whaleHasContacts) {
            const [fRes, gRes, wxFRes, wxGRes] = await Promise.allSettled([
                qqOnline && !paused.qq.contacts ? bot.getFriendList({ timeoutMs: 2500 }) : Promise.resolve(null),
                qqOnline && !paused.qq.groups ? bot.getGroupList({ timeoutMs: 2500 }) : Promise.resolve(null),
                wxOnline && !paused.wechat.contacts ? wechatBot.getFriendList({ timeoutMs: 2500 }) : Promise.resolve(null),
                wxOnline && !paused.wechat.groups ? wechatBot.getGroupList({ timeoutMs: 2500 }) : Promise.resolve(null),
            ]);
            if (epoch !== cache.contactsCacheEpoch)
                return memContactsCache;
            const combineContactResults = () => {
                const qqFriends = fRes.status === 'fulfilled' && Array.isArray(fRes.value) ? fRes.value.map((f) => ({ ...f, platform: 'qq' })) : null;
                const qqGroups = gRes.status === 'fulfilled' && Array.isArray(gRes.value) ? gRes.value.map((g) => ({ ...g, platform: 'qq' })) : null;
                const wxFriends = wxFRes.status === 'fulfilled' && Array.isArray(wxFRes.value) ? wxFRes.value.map((f) => ({ ...f, platform: 'wechat' })) : null;
                const wxGroups = wxGRes.status === 'fulfilled' && Array.isArray(wxGRes.value) ? wxGRes.value.map((g) => ({ ...g, platform: 'wechat' })) : null;
                const whaleFriends = whaleHasContacts && !paused.wechat.contacts ? whaleAdapter.listFriends?.() || [] : null;
                const whaleGroups = whaleHasContacts && !paused.wechat.groups ? whaleAdapter.listGroups?.() || [] : null;
                const mergedFriends = qqFriends || wxFriends || whaleFriends ? [...(qqFriends || []), ...(wxFriends || []), ...(whaleFriends || [])] : null;
                const mergedGroups = qqGroups || wxGroups || whaleGroups ? [...(qqGroups || []), ...(wxGroups || []), ...(whaleGroups || [])] : null;
                if (Array.isArray(mergedFriends) || Array.isArray(mergedGroups)) {
                    applyContactsSnapshotImpl({ friends: mergedFriends, groups: mergedGroups, persist: true });
                    memContactsCache.at = now;
                }
            };
            combineContactResults();
        }
        return memContactsCache;
    }
    const missingGroupProbeCooldown = new Map();
    async function ensureMissingGroupNames(groupIds = []) {
        if (!groupIds.length)
            return;
        seedContactsCacheFromDiskImpl();
        if (cache.contactPauses.qq.groups)
            return;
        const epoch = cache.contactsCacheEpoch;
        const cfg = getCfg();
        const bot = getBot();
        if (!bot?.isConnected && !cfg.onebot?.httpUrl)
            return;
        const now = Date.now();
        const targets = [];
        for (const rawGid of groupIds) {
            const parsed = parsePlatformKey(rawGid);
            if (parsed?.explicit && parsed.platform !== 'qq')
                continue;
            const gid = parsed ? parsed.id : String(rawGid ?? '').trim();
            if (!/^\d+$/.test(gid))
                continue;
            if (memContactsCache.groupPlatformMap.get(contactCompositeKey('qq', gid)))
                continue;
            const lastFail = Number(missingGroupProbeCooldown.get(gid) || 0);
            if (lastFail > 0 && now - lastFail < 300_000)
                continue;
            targets.push(gid);
            if (targets.length >= 20)
                break;
        }
        if (!targets.length)
            return;
        const resolvedGroups = [];
        await Promise.allSettled(targets.map(async (gid) => {
            try {
                const info = typeof bot.call === 'function'
                    ? await bot.call('get_group_info', { group_id: Number(gid) }, { timeoutMs: 1800 })
                    : await bot.request('get_group_info', { group_id: Number(gid) }, { timeoutMs: 1800 });
                const payload = info?.data && typeof info.data === 'object' ? info.data : info;
                const gName = sanitizeDisplayName(payload?.group_name || payload?.groupName || payload?.name || '', 50);
                if (gName) {
                    missingGroupProbeCooldown.delete(gid);
                    resolvedGroups.push({ group_id: gid, group_name: gName, platform: 'qq' });
                }
                else {
                    missingGroupProbeCooldown.set(gid, now);
                }
            }
            catch {
                missingGroupProbeCooldown.set(gid, now);
            }
        }));
        if (resolvedGroups.length > 0 && epoch === cache.contactsCacheEpoch) {
            applyContactsSnapshotImpl({
                groups: [...memContactsCache.groups, ...resolvedGroups],
                persist: true,
            });
        }
    }
    return { ensureMissingGroupNames, getMemContactsCached };
}
