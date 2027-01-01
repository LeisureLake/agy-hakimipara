import { fallbackChannel } from '../runtime-error-telemetry.js';
import { sanitizeDisplayName } from '../memory-sqlite.js';
import { parsePlatformKey, makePlatformKey, contactCompositeKey } from '../platform-key.js';
// A bare group fallback may belong to WeChat even on an explicit QQ request.
function needsWechatDirectory(key, contacts) {
    return !key.explicit || key.platform === 'wechat' || (key.kind === 'group' && contacts.groupMap?.has(key.id));
}
function createDisplayResolver(input, cache) {
    const { memContactsCache, wechatEntityIds, qqEntityIds, getSocialV2, sqliteMemory } = input;
    const { seedWechatEntityIdsFromIdMap, wechatIdMapNames } = cache;
    function resolveSessionDisplayMetaImpl(key, contacts = memContactsCache, overviewCacheRef = null) {
        if (typeof key !== 'string')
            return {};
        const parsed = parsePlatformKey(key);
        if (!parsed)
            return {};
        if (needsWechatDirectory(parsed, contacts))
            seedWechatEntityIdsFromIdMap();
        const isWechatContact = (kind) => parsed.platform === 'wechat' ||
            (!parsed.explicit && wechatEntityIds[kind].has(parsed.id) && !qqEntityIds[kind].has(parsed.id));
        const resolveGroupDisplay = () => {
            const gid = parsed.id;
            let gNameRaw = parsed.explicit ? contacts.groupPlatformMap?.get(contactCompositeKey(parsed.platform, gid)) : contacts.groupMap?.get(gid);
            if (!gNameRaw && parsed.explicit && !cache.contactPauses[parsed.platform]?.groups) {
                const oppositeHas = parsed.platform === 'qq' ? wechatEntityIds.groups.has(gid) : qqEntityIds.groups.has(gid);
                if (!oppositeHas)
                    gNameRaw = contacts.groupMap?.get(gid);
            }
            const isWechatGroup = isWechatContact('groups');
            if (!gNameRaw && isWechatGroup && !cache.contactPauses.wechat.groups) {
                gNameRaw = wechatIdMapNames.groups.get(gid) || '';
            }
            if (!gNameRaw) {
                try {
                    const convMap = getSocialV2()?.conversations;
                    const conv = convMap?.get(key) || (!parsed.explicit || parsed.platform === 'qq' ? convMap?.get(`group:${gid}`) : null);
                    gNameRaw = conv?.groupName || conv?.title || '';
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.contacts-and-session-runner:fallback:resolveSessionDisplayMetaImpl.getSocialV2', cause);
                }
            }
            const groupName = sanitizeDisplayName(gNameRaw || '', 50);
            return groupName ? { displayName: groupName, groupName } : {};
        };
        if (parsed.kind === 'group') {
            return resolveGroupDisplay();
        }
        function profileNickname(uid) {
            try {
                const prof = sqliteMemory?.getMemberDetail({ groupId: 'private', userId: uid })?.profile;
                const pNick = sanitizeDisplayName(prof?.dmNickname || prof?.nickname || '', 40);
                if (pNick && pNick !== '私聊')
                    return pNick;
            }
            catch (cause) {
                fallbackChannel.publish('bridge.contacts-and-session-runner:fallback:resolveSessionDisplayMetaImpl.getMemberDetail', cause);
            }
            return '';
        }
        if (parsed.kind === 'private') {
            const uid = parsed.id;
            const fInfo = parsed.explicit ? contacts.friendPlatformMap?.get(contactCompositeKey(parsed.platform, uid)) : contacts.friendMap?.get(uid);
            const remark = sanitizeDisplayName(fInfo?.remark || '', 40);
            let nickname = sanitizeDisplayName(fInfo?.nickname || '', 40);
            if (nickname === '私聊')
                nickname = '';
            const isWechatFriend = isWechatContact('friends');
            if (!remark && !nickname && isWechatFriend && !cache.contactPauses.wechat.contacts) {
                nickname = sanitizeDisplayName(wechatIdMapNames.friends.get(uid) || '', 40);
            }
            if (!remark && !nickname) {
                nickname = profileNickname(uid);
            }
            if (!remark && !nickname && typeof sqliteMemory?.getOverview === 'function') {
                try {
                    if (overviewCacheRef && !overviewCacheRef.profiles) {
                        overviewCacheRef.profiles = sqliteMemory.getOverview({ groupId: '' })?.profiles || [];
                    }
                    const profiles = overviewCacheRef ? overviewCacheRef.profiles : sqliteMemory.getOverview({ groupId: '' })?.profiles || [];
                    const hit = profiles.find((p) => {
                        if (String(p?.userId || '') !== uid)
                            return false;
                        const n = sanitizeDisplayName(p?.nickname || '', 40);
                        return Boolean(n && n !== '私聊');
                    });
                    if (hit)
                        nickname = sanitizeDisplayName(hit.nickname, 40);
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.contacts-and-session-runner:fallback:resolveSessionDisplayMetaImpl.getOverview', cause);
                }
            }
            if (!remark && !nickname) {
                try {
                    const recent = getSocialV2()?.conversations?.get(key)?.recentMessages;
                    if (Array.isArray(recent)) {
                        for (let i = recent.length - 1; i >= 0; i -= 1) {
                            const m = recent[i];
                            if (!m || m.isSelf)
                                continue;
                            const sNick = sanitizeDisplayName(m.sender || '', 40);
                            if (sNick && sNick !== '私聊') {
                                nickname = sNick;
                                break;
                            }
                        }
                    }
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.contacts-and-session-runner:fallback:resolveSessionDisplayMetaImpl.getSocialV2', cause);
                }
            }
            const displayName = remark || nickname;
            const meta = {};
            if (displayName)
                meta.displayName = displayName;
            if (nickname)
                meta.nickname = nickname;
            if (remark)
                meta.remark = remark;
            return meta;
        }
        return {};
    }
    return resolveSessionDisplayMetaImpl;
}
export function createSessionDisplay(input, cache, resolveSessionPlatform) {
    const { memContactsCache, getCfg, getState, resolveOwnerWechatUid, isSessionAllowedInCurrentMode } = input;
    const { seedContactsCacheFromDiskImpl } = cache;
    const resolveSessionDisplayMetaImpl = createDisplayResolver(input, cache);
    function buildLiveSessionDisplayPayloadImpl(rawStatus, history = [], contacts = memContactsCache) {
        const cfg = getCfg();
        const state = getState();
        const overviewCacheRef = { profiles: null };
        const sessionNames = {};
        const keySet = new Set(Object.keys(state.sessions));
        const addConfigKey = (kind, rawEntry) => {
            const s = String(rawEntry ?? '').trim();
            if (!s)
                return;
            const p = parsePlatformKey(s);
            if (p) {
                keySet.add(p.key);
                return;
            }
            const mp = /^(qq|wechat):(\d+)$/i.exec(s);
            if (mp) {
                keySet.add(makePlatformKey(mp[1], kind, mp[2]));
                return;
            }
            if (/^\d+$/.test(s)) {
                const res = resolveSessionPlatform(`${kind}:${s}`);
                keySet.add(res.ok ? res.key : `${kind}:${s}`);
            }
        };
        for (const g of Array.isArray(cfg.allow?.groups) ? cfg.allow.groups : [])
            addConfigKey('group', g);
        for (const p of Array.isArray(cfg.allow?.private) ? cfg.allow.private : [])
            addConfigKey('private', p);
        if (cfg.ownerQQ != null && String(cfg.ownerQQ).trim()) {
            keySet.add(makePlatformKey('qq', 'private', String(cfg.ownerQQ).trim()));
        }
        const ownerWxNow = typeof resolveOwnerWechatUid === 'function' ? String(resolveOwnerWechatUid() || '').trim() : '';
        if (ownerWxNow) {
            keySet.add(makePlatformKey('wechat', 'private', ownerWxNow));
        }
        const rawSessions = Array.isArray(rawStatus?.sessions) ? rawStatus.sessions : [];
        for (const s of rawSessions) {
            const k = String(s?.key || s?.sessionId || '').trim();
            if (k)
                keySet.add(k);
        }
        for (const h of Array.isArray(history) ? history : []) {
            const k = String(h?.key || h?.sessionId || '').trim();
            if (k)
                keySet.add(k);
        }
        const canonical = (key) => {
            const resolved = resolveSessionPlatform(key);
            return resolved?.ok && resolved.key ? resolved.key : key;
        };
        for (const k of new Set([...keySet].map(canonical))) {
            const dn = resolveSessionDisplayMetaImpl(k, contacts, overviewCacheRef).displayName;
            if (dn)
                sessionNames[k] = dn;
        }
        const enrichedSessions = rawSessions.map((s) => {
            const k = String(s?.key || s?.sessionId || '').trim();
            const key = canonical(k);
            const dn = sessionNames[key];
            return dn ? { ...s, key, displayName: dn } : { ...s, key };
        });
        return {
            status: rawStatus && typeof rawStatus === 'object' ? { ...rawStatus, sessions: enrichedSessions } : rawStatus,
            sessionNames,
        };
    }
    function getBiliShareCandidates() {
        seedContactsCacheFromDiskImpl();
        const cfg = getCfg();
        const out = [];
        const seen = new Set();
        const overviewCacheRef = { profiles: null };
        const pushKey = (key) => {
            if (!key || seen.has(key) || !isSessionAllowedInCurrentMode(key))
                return;
            const parsed = parsePlatformKey(key);
            if (!parsed)
                return;
            seen.add(key);
            const { kind, id, platform } = parsed;
            const meta = resolveSessionDisplayMetaImpl(key, memContactsCache, overviewCacheRef);
            const displayName = String(meta?.displayName || '').trim() || id;
            const platLabel = platform === 'wechat' ? '微信' : 'QQ';
            const prefixLabel = kind === 'group' ? `${platLabel}群` : `${platLabel}私聊`;
            const label = displayName !== id ? `${prefixLabel} · ${displayName} (${key})` : `${prefixLabel} · ${key}`;
            out.push({ key, kind, id, platform: platform || '', displayName, label });
        };
        for (const g of Array.isArray(cfg.allow?.groups) ? cfg.allow.groups : []) {
            const s = String(g ?? '').trim();
            if (!s)
                continue;
            const p = parsePlatformKey(s);
            if (p) {
                pushKey(p.key);
                continue;
            }
            const mp = /^(qq|wechat):(\d+)$/i.exec(s);
            if (mp) {
                pushKey(makePlatformKey(mp[1], 'group', mp[2]));
                continue;
            }
            if (/^\d+$/.test(s)) {
                const res = resolveSessionPlatform(`group:${s}`);
                if (res.ok)
                    pushKey(res.key);
            }
        }
        for (const pItem of Array.isArray(cfg.allow?.private) ? cfg.allow.private : []) {
            const s = String(pItem ?? '').trim();
            if (!s)
                continue;
            const p = parsePlatformKey(s);
            if (p) {
                pushKey(p.key);
                continue;
            }
            const mp = /^(qq|wechat):(\d+)$/i.exec(s);
            if (mp) {
                pushKey(makePlatformKey(mp[1], 'private', mp[2]));
                continue;
            }
            if (/^\d+$/.test(s)) {
                const res = resolveSessionPlatform(`private:${s}`);
                if (res.ok)
                    pushKey(res.key);
            }
        }
        if (cfg.ownerQQ != null && String(cfg.ownerQQ).trim()) {
            pushKey(makePlatformKey('qq', 'private', String(cfg.ownerQQ).trim()));
        }
        const ownerWxShare = typeof resolveOwnerWechatUid === 'function' ? String(resolveOwnerWechatUid() || '').trim() : '';
        if (ownerWxShare) {
            pushKey(makePlatformKey('wechat', 'private', ownerWxShare));
        }
        return out;
    }
    return { resolveSessionDisplayMetaImpl, buildLiveSessionDisplayPayloadImpl, getBiliShareCandidates };
}
