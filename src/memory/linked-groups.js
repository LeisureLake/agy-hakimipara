import { storedContactId } from '../v5/legacy-storage.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
/**
 * 跨平台联动群记忆共享（Issue #231 & Issue #239）：
 * 规则归一化、微信别名动态解析、同人绑定继承、备注优先级策略与隐私护栏
 * (src/memory/linked-groups.js)
 */
export const ALIAS_NOTE_PRIORITY_OPTIONS = Object.freeze([
    'manual_only',
    'qq_remark_then_wx',
    'wx_remark_then_qq',
    'card_only',
]);
export function normalizeAliasNotePriority(raw) {
    const s = String(raw ?? '')
        .trim()
        .toLowerCase();
    return ALIAS_NOTE_PRIORITY_OPTIONS.includes(s) ? s : 'manual_only';
}
export function normalizeLinkedGroupScopeRef(raw) {
    const s = String(raw ?? '').trim();
    if (!s)
        return '';
    let m = /^(qq|wechat):group:([^:\s]+)$/i.exec(s);
    if (m)
        return `${m[1].toLowerCase()}:group:${m[2]}`;
    m = /^group:([^:\s]+)$/i.exec(s);
    if (m)
        return `qq:group:${m[1]}`;
    if (/^\d{4,20}$/.test(s))
        return `qq:group:${s}`;
    return '';
}
export function normalizeLinkedGroupConfigItem(raw, idx = 0) {
    if (!raw || typeof raw !== 'object')
        return null;
    const sourceScope = normalizeLinkedGroupScopeRef(raw.sourceScope);
    const targetScope = normalizeLinkedGroupScopeRef(raw.targetScope);
    if (!sourceScope || !targetScope || sourceScope === targetScope)
        return null;
    const rawDir = String(raw.direction || 'both')
        .trim()
        .toLowerCase();
    const direction = rawDir === 'source_to_target' || rawDir === 'target_to_source' ? rawDir : 'both';
    const cleanId = String(raw.id || '')
        .trim()
        .replace(/[^\w:<>.=-]/g, '_')
        .slice(0, 64) || `lg_${sourceScope.replace(/[:]/g, '_')}_${targetScope.replace(/[:]/g, '_')}_${idx}`;
    const aliases = Array.isArray(raw.memberAliases)
        ? raw.memberAliases
            .filter((a) => a && typeof a === 'object')
            .map((a) => ({
            qqUserId: String(a.qqUserId || '')
                .trim()
                .replace(/\D/g, '')
                .slice(0, 20),
            wxUserId: String(a.wxUserId || '')
                .trim()
                .replace(/^wechat:(?:private:)?/i, '')
                .slice(0, 64),
            note: String(a.note || '')
                .trim()
                .slice(0, 40),
        }))
            .filter((a) => a.qqUserId || a.wxUserId)
            .slice(0, 30)
        : [];
    return {
        id: cleanId,
        enabled: raw.enabled !== false,
        label: String(raw.label || '')
            .trim()
            .slice(0, 32),
        sourceScope,
        targetScope,
        direction,
        maxPeerFacts: Math.max(1, Math.min(8, Math.round(Number(raw.maxPeerFacts) || 3))),
        maxPeerChars: Math.max(80, Math.min(400, Math.round(Number(raw.maxPeerChars) || 240))),
        peerRepeatCooldownMin: Math.max(0, Math.min(1440, Math.round(Number(raw.peerRepeatCooldownMin ?? 30) || 0))),
        shareSlang: raw.shareSlang !== false,
        includePeerRecent: Boolean(raw.includePeerRecent),
        inheritIdentityLinks: raw.inheritIdentityLinks !== false,
        aliasNotePriority: normalizeAliasNotePriority(raw.aliasNotePriority),
        memberAliases: aliases,
    };
}
export function normalizeLinkedGroupsConfigList(list) {
    if (!Array.isArray(list))
        return [];
    const out = [];
    const seenPairs = new Set();
    for (let i = 0; i < list.length; i += 1) {
        const it = normalizeLinkedGroupConfigItem(list[i], i);
        if (!it)
            continue;
        const pairKey = `${it.sourceScope}>>${it.targetScope}`;
        if (seenPairs.has(pairKey))
            continue;
        seenPairs.add(pairKey);
        out.push(it);
        if (out.length >= 50)
            break;
    }
    return out;
}
export function normalizeLinkedGroupsList(rawList) {
    if (!Array.isArray(rawList))
        return [];
    const out = [];
    for (const item of rawList) {
        if (!item || typeof item !== 'object')
            continue;
        if (item.enabled === false)
            continue;
        const sourceScope = String(item.sourceScope || '').trim();
        const targetScope = String(item.targetScope || '').trim();
        if (!sourceScope || !targetScope || sourceScope === targetScope)
            continue;
        const rawDir = String(item.direction || 'both')
            .trim()
            .toLowerCase();
        const direction = rawDir === 'source_to_target' || rawDir === 'target_to_source' ? rawDir : 'both';
        const maxPeerFacts = Math.max(1, Math.min(8, Number(item.maxPeerFacts) || 3));
        const maxPeerChars = Math.max(80, Math.min(400, Number(item.maxPeerChars) || 240));
        const peerRepeatCooldownMin = Math.max(0, Number(item.peerRepeatCooldownMin ?? 30) || 0);
        const memberAliases = Array.isArray(item.memberAliases)
            ? item.memberAliases
                .filter((a) => a && typeof a === 'object')
                .map((a) => ({
                qqUserId: String(a.qqUserId || '').trim(),
                wxUserId: String(a.wxUserId || '')
                    .trim()
                    .replace(/^wechat:(?:private:)?/i, ''),
                note: String(a.note || '')
                    .trim()
                    .slice(0, 40),
            }))
            : [];
        out.push({
            id: String(item.id || `${sourceScope}<->${targetScope}`).trim(),
            label: String(item.label || '')
                .trim()
                .slice(0, 32),
            sourceScope,
            targetScope,
            direction,
            maxPeerFacts,
            maxPeerChars,
            peerRepeatCooldownMin,
            shareSlang: item.shareSlang !== false,
            includePeerRecent: Boolean(item.includePeerRecent),
            inheritIdentityLinks: item.inheritIdentityLinks !== false,
            aliasNotePriority: normalizeAliasNotePriority(item.aliasNotePriority),
            memberAliases,
        });
    }
    return out;
}
export function resolveLinkedGroupPeers(scopeStr, linkedGroups, expandQqCompatibleScopes) {
    const cleanScope = String(scopeStr || '').trim();
    if (!cleanScope)
        return [];
    const rules = normalizeLinkedGroupsList(linkedGroups);
    const compat = typeof expandQqCompatibleScopes === 'function' ? expandQqCompatibleScopes(cleanScope) : [cleanScope];
    const peers = [];
    for (const r of rules) {
        const matchSrc = cleanScope === r.sourceScope || compat.includes(r.sourceScope);
        const matchDst = cleanScope === r.targetScope || compat.includes(r.targetScope);
        if (matchSrc && (r.direction === 'both' || r.direction === 'target_to_source')) {
            peers.push({ rule: r, peerScope: r.targetScope });
        }
        else if (matchDst && (r.direction === 'both' || r.direction === 'source_to_target')) {
            peers.push({ rule: r, peerScope: r.sourceScope });
        }
    }
    return peers;
}
function stripWechatDisplayPrefix(s) {
    return String(s ?? '')
        .replace(/^\[微信\]\s*/, '')
        .trim();
}
export function resolveLinkedGroupMemberAlias({ pOwner, rule, resolveWechatUid = null, identityLinks = [], lookupFriendRemark = null, lookupGroupCard = null, } = {}) {
    const uid = String(pOwner || '').trim();
    if (!uid || !rule)
        return null;
    const matchLinkedAlias = () => {
        for (const a of Array.isArray(rule.memberAliases) ? rule.memberAliases : []) {
            const qqUid = String(a.qqUserId || '').trim();
            const rawWx = String(a.wxUserId || '').trim();
            const resolvedWx = rawWx
                ? /^\d+$/.test(rawWx)
                    ? rawWx
                    : typeof resolveWechatUid === 'function'
                        ? String(resolveWechatUid(rawWx) || '').trim()
                        : ''
                : '';
            if ((qqUid && qqUid === uid) || (rawWx && rawWx === uid) || (resolvedWx && resolvedWx === uid)) {
                return {
                    qqUserId: qqUid,
                    wxUserId: rawWx,
                    resolvedWxUid: resolvedWx || (/^\d+$/.test(rawWx) ? rawWx : ''),
                    manualNote: String(a.note || '').trim(),
                    inherited: false,
                };
            }
        }
        return null;
    };
    let matched = matchLinkedAlias();
    if (!matched && rule.inheritIdentityLinks !== false && Array.isArray(identityLinks)) {
        for (const link of identityLinks) {
            if (!link || link.enabled === false)
                continue;
            const lQq = String(link.qq || '').trim();
            const lWxRaw = String(link.wechat || link.wechatRaw || '').trim();
            const lWx = /^\d+$/.test(lWxRaw)
                ? lWxRaw
                : typeof resolveWechatUid === 'function'
                    ? String(resolveWechatUid(lWxRaw) || '').trim()
                    : '';
            if ((lQq && lQq === uid) || (lWx && lWx === uid) || (lWxRaw && lWxRaw === uid)) {
                matched = {
                    qqUserId: lQq,
                    wxUserId: lWx || lWxRaw,
                    resolvedWxUid: lWx,
                    manualNote: String(link.label || '').trim(),
                    inherited: true,
                };
                break;
            }
        }
    }
    if (!matched)
        return null;
    if (matched.manualNote) {
        return { ...matched, note: matched.manualNote.slice(0, 40), fromPrivateRemark: false };
    }
    const priority = normalizeAliasNotePriority(rule.aliasNotePriority);
    if (priority === 'qq_remark_then_wx' || priority === 'wx_remark_then_qq') {
        const getQqRemark = () => matched.qqUserId && typeof lookupFriendRemark === 'function'
            ? String(lookupFriendRemark('qq', matched.qqUserId) || '').trim()
            : '';
        const getWxRemark = () => {
            const targetWx = matched.resolvedWxUid || matched.wxUserId;
            return targetWx && typeof lookupFriendRemark === 'function'
                ? String(lookupFriendRemark('wechat', targetWx) || '').trim()
                : '';
        };
        const picked = priority === 'qq_remark_then_wx' ? getQqRemark() || getWxRemark() : getWxRemark() || getQqRemark();
        if (picked) {
            return { ...matched, note: picked.slice(0, 40), fromPrivateRemark: true };
        }
        if (typeof lookupGroupCard === 'function') {
            const card = stripWechatDisplayPrefix(lookupGroupCard(uid, matched, rule));
            if (card) {
                return { ...matched, note: card.slice(0, 40), fromPrivateRemark: false };
            }
        }
    }
    else if (priority === 'card_only' && typeof lookupGroupCard === 'function') {
        const card = stripWechatDisplayPrefix(lookupGroupCard(uid, matched, rule));
        if (card) {
            return { ...matched, note: card.slice(0, 40), fromPrivateRemark: false };
        }
    }
    return { ...matched, note: '', fromPrivateRemark: false };
}
export function inspectLinkedGroupDiagnostics({ linkedGroups = [], identityLinks = [], friends = [], resolveWechatUid = null, excludeQqIds = [], excludeWechatIds = [], } = {}) {
    const unresolved = [];
    const boundQq = new Set();
    const boundWx = new Set();
    for (const rawQq of Array.isArray(excludeQqIds) ? excludeQqIds : []) {
        const q = String(rawQq || '').trim();
        if (q)
            boundQq.add(q);
    }
    for (const rawWx of Array.isArray(excludeWechatIds) ? excludeWechatIds : []) {
        const w = String(rawWx || '').trim();
        if (!w)
            continue;
        boundWx.add(w.toLowerCase());
        if (!/^\d+$/.test(w) && typeof resolveWechatUid === 'function') {
            const resolved = String(resolveWechatUid(w) || '').trim();
            if (resolved)
                boundWx.add(resolved.toLowerCase());
        }
    }
    for (const link of Array.isArray(identityLinks) ? identityLinks : []) {
        if (!link)
            continue;
        if (link.qq)
            boundQq.add(String(link.qq).trim());
        const wxVal = String(link.wechat || link.wechatRaw || '').trim();
        if (wxVal)
            boundWx.add(wxVal.toLowerCase());
    }
    for (const rule of Array.isArray(linkedGroups) ? linkedGroups : []) {
        if (!rule)
            continue;
        for (const a of Array.isArray(rule.memberAliases) ? rule.memberAliases : []) {
            if (a.qqUserId)
                boundQq.add(String(a.qqUserId).trim());
            const rawWx = String(a.wxUserId || '').trim();
            if (!rawWx)
                continue;
            boundWx.add(rawWx.toLowerCase());
            const resolved = /^\d+$/.test(rawWx)
                ? rawWx
                : typeof resolveWechatUid === 'function'
                    ? String(resolveWechatUid(rawWx) || '').trim()
                    : '';
            if (resolved) {
                boundWx.add(resolved.toLowerCase());
            }
            else {
                unresolved.push({
                    ruleId: rule.id,
                    ruleLabel: rule.label || `${rule.sourceScope} ↔ ${rule.targetScope}`,
                    qqUserId: a.qqUserId || '',
                    wxUserId: rawWx,
                });
            }
        }
    }
    const qqByName = new Map();
    const wxList = [];
    const normKey = (s) => String(s || '')
        .trim()
        .toLowerCase();
    const collectLinkDiagnostics = () => {
        for (const f of Array.isArray(friends) ? friends : []) {
            if (!f)
                continue;
            const uid = storedContactId(f).trim();
            if (!uid)
                continue;
            const plat = f.platform === 'wechat' ? 'wechat' : 'qq';
            const rawRemark = String(f.remark || '').trim();
            const rawNick = String(f.nickname || f.name || '').trim();
            const remark = plat === 'wechat' ? stripWechatDisplayPrefix(rawRemark) : rawRemark;
            const nick = plat === 'wechat' ? stripWechatDisplayPrefix(rawNick) : rawNick;
            if (plat === 'qq') {
                if (!/^\d{4,20}$/.test(uid) || boundQq.has(uid))
                    continue;
                for (const [tag, kind] of [
                    [remark, 'remark'],
                    [nick, 'nickname'],
                ]) {
                    const nk = normKey(tag);
                    if (nk.length >= 2 && !qqByName.has(nk)) {
                        qqByName.set(nk, { qqUserId: uid, displayName: tag, kind });
                    }
                }
            }
            else {
                const rawRef = String(f.wechatId || f.alias || f.wxid || f.rawId || uid).trim();
                if (boundWx.has(uid.toLowerCase()) || (rawRef && boundWx.has(rawRef.toLowerCase())))
                    continue;
                wxList.push({ uid, rawRef: rawRef || uid, remark, nick });
            }
        }
    };
    collectLinkDiagnostics();
    const candidateMatches = [];
    const seenCandPairs = new Set();
    for (const wf of wxList) {
        for (const [tag, wxKind] of [
            [wf.remark, 'remark'],
            [wf.nick, 'nickname'],
        ]) {
            const nk = normKey(tag);
            if (nk.length < 2)
                continue;
            const qHit = qqByName.get(nk);
            if (!qHit)
                continue;
            const pairKey = `${qHit.qqUserId}|${wf.uid}`;
            if (seenCandPairs.has(pairKey))
                continue;
            seenCandPairs.add(pairKey);
            candidateMatches.push({
                qqUserId: qHit.qqUserId,
                wxUserId: wf.rawRef || wf.uid,
                resolvedWxUid: /^\d+$/.test(wf.uid) ? wf.uid : '',
                matchedBy: qHit.kind === 'remark' || wxKind === 'remark' ? '同名备注' : '同名昵称',
                displayName: tag,
            });
            break;
        }
        if (candidateMatches.length >= 12)
            break;
    }
    return { unresolved, candidateMatches };
}
function rememberPeerCooldown(peerInjectionCooldown, key, nowMs) {
    peerInjectionCooldown.set(key, nowMs);
    while (peerInjectionCooldown.size > 2000) {
        const oldest = peerInjectionCooldown.keys().next().value;
        if (oldest === undefined)
            break;
        peerInjectionCooldown.delete(oldest);
    }
}
export const PRIVATE_REMARK_PRIVACY_GUARDRAIL = '- [备注隐私护栏] 括号内私聊好友备注仅供你在群聊中暗知识别熟人身份，严禁在群内直接喊出或泄露主人的私人备注原名。';
function peerSlang(lookup, scope, query) {
    const result = typeof lookup === 'function' ? lookup(scope, query) : null;
    return Array.isArray(result) ? result : [];
}
export function appendLinkedGroupInjections({ sc, query, maxChars, lines, renderedFacts, canonTrackScope, linkedGroups, nowMs }, { db, recall, peerInjectionCooldown, expandQqCompatibleScopes, resolveFactOwnerLabel, formatFactByClarity, sanitizeDisplayName, querySlangFn, resolveWechatUid = null, getIdentityLinks = null, lookupFriendRemark = null, lookupGroupCard = null, }) {
    const peerEntries = resolveLinkedGroupPeers(sc, linkedGroups, expandQqCompatibleScopes);
    if (!peerEntries.length)
        return;
    const currentChars = lines.reduce((acc, s) => acc + s.length + 1, 0);
    let remainingGlobal = Math.max(0, (Number(maxChars) || 640) - currentChars);
    const qLowPeer = String(query || '')
        .trim()
        .toLowerCase();
    const liveIdentityLinks = typeof getIdentityLinks === 'function' ? getIdentityLinks() || [] : [];
    let usedPrivateRemark = false;
    for (const { rule, peerScope } of peerEntries) {
        if (remainingGlobal < 24)
            break;
        const peerBudget = Math.min(rule.maxPeerChars, remainingGlobal);
        let peerUsed = 0;
        const peerPrefix = rule.label ? `[联动群记忆·${rule.label}] ` : '[联动群记忆] ';
        const peerFacts = recall({
            scope: peerScope,
            query,
            limit: rule.maxPeerFacts,
            includeDm: false,
            includeNoInject: false,
            nowMs,
        });
        const cooldownMs = rule.peerRepeatCooldownMin * 60_000;
        const appendPeerFacts = () => {
            for (const pf of peerFacts) {
                const peerCoolKey = `${canonTrackScope}|peer:${peerScope}|id:${pf.id}`;
                if (cooldownMs > 0) {
                    const lastPeerAt = Number(peerInjectionCooldown.get(peerCoolKey) || 0);
                    if (lastPeerAt > 0 && nowMs - lastPeerAt < cooldownMs)
                        continue;
                }
                const pOwner = String(pf.owner_uid || '').trim();
                const aliasHit = pOwner
                    ? resolveLinkedGroupMemberAlias({
                        pOwner,
                        rule,
                        resolveWechatUid,
                        identityLinks: liveIdentityLinks,
                        lookupFriendRemark,
                        lookupGroupCard,
                    })
                    : null;
                const baseOwnerNick = pOwner ? resolveFactOwnerLabel(pOwner, pf.scope || peerScope) : '';
                // #239 硬隐私隔离：私聊好友备注原文绝不进入群聊模型上下文，仅允许公开群名片/手动群内别名或脱敏标记
                const isTargetGroup = /(?:^|:)group:/i.test(String(sc || ''));
                let safeAliasNote = '';
                if (aliasHit?.note) {
                    if (aliasHit.fromPrivateRemark && isTargetGroup) {
                        const publicCard = typeof lookupGroupCard === 'function'
                            ? String(lookupGroupCard(pOwner, aliasHit, rule) || '')
                                .trim()
                                .slice(0, 40)
                            : '';
                        safeAliasNote = publicCard || '跨群同人';
                    }
                    else {
                        safeAliasNote = aliasHit.note;
                        if (aliasHit.fromPrivateRemark)
                            usedPrivateRemark = true;
                    }
                }
                const ownerTag = pOwner
                    ? safeAliasNote
                        ? `[${baseOwnerNick}（${safeAliasNote}）] `
                        : `[${baseOwnerNick}] `
                    : '';
                const renderedPeer = formatFactByClarity(pf, nowMs, { dmTag: peerPrefix, ownerTag });
                if (!renderedPeer)
                    continue;
                if (peerUsed + renderedPeer.length > peerBudget)
                    break;
                lines.push(renderedPeer);
                renderedFacts.push({
                    line: renderedPeer,
                    id: pf.id,
                    updated_at: pf.updated_at,
                    quoted: !!pf.quote,
                    peerScope,
                });
                if (cooldownMs > 0) {
                    rememberPeerCooldown(peerInjectionCooldown, peerCoolKey, nowMs);
                }
                peerUsed += renderedPeer.length + 1;
                remainingGlobal -= renderedPeer.length + 1;
            }
        };
        appendPeerFacts();
        if (rule.shareSlang && qLowPeer && remainingGlobal > 20 && peerBudget - peerUsed > 20) {
            try {
                const candidates = peerSlang(querySlangFn, peerScope, query);
                let slangShown = 0;
                for (const sl of candidates) {
                    const t = String(sl?.content ?? sl?.term ?? '').trim();
                    const meaning = String(sl?.meaning ?? '').trim();
                    if (!t || !meaning || !qLowPeer.includes(t.toLowerCase()))
                        continue;
                    const slCoolKey = `${canonTrackScope}|peer:${peerScope}|slang:${t.toLowerCase()}`;
                    if (cooldownMs > 0) {
                        const lastSlAt = Number(peerInjectionCooldown.get(slCoolKey) || 0);
                        if (lastSlAt > 0 && nowMs - lastSlAt < cooldownMs)
                            continue;
                    }
                    const slLine = `- ${peerPrefix}黑话「${t}」：${meaning}`;
                    if (peerUsed + slLine.length > peerBudget)
                        break;
                    lines.push(slLine);
                    if (cooldownMs > 0)
                        rememberPeerCooldown(peerInjectionCooldown, slCoolKey, nowMs);
                    peerUsed += slLine.length + 1;
                    remainingGlobal -= slLine.length + 1;
                    slangShown += 1;
                    if (slangShown >= 2)
                        break;
                }
            }
            catch (cause) {
                fallbackChannel.publish('memory.linked-groups:fallback:appendLinkedGroupInjections.querySlangFn', cause);
            }
        }
        if (rule.includePeerRecent && remainingGlobal > 24 && peerBudget - peerUsed > 24) {
            remainingGlobal -= appendRecentQuotes({ db, expandQqCompatibleScopes, peerInjectionCooldown, sanitizeDisplayName }, peerScope, canonTrackScope, peerPrefix, cooldownMs, nowMs, lines, peerBudget - peerUsed);
        }
    }
    if (usedPrivateRemark) {
        lines.push(PRIVATE_REMARK_PRIVACY_GUARDRAIL);
    }
}
export function resolveCachedGroupCard({ uid, matched, rule, getCachedGroupMemberName, friendPools = [], } = {}) {
    const scopes = [rule?.sourceScope, rule?.targetScope].filter((s) => !!s);
    const qqUid = String(matched?.qqUserId || '').trim();
    const wxUid = String(matched?.resolvedWxUid || matched?.wxUserId || '').trim();
    const cleanUid = String(uid || '').trim();
    if (typeof getCachedGroupMemberName === 'function') {
        for (const sc of scopes) {
            const isWxScope = String(sc).startsWith('wechat:');
            const candIds = [...new Set([isWxScope ? wxUid : qqUid, cleanUid].filter(Boolean))];
            for (const cid of candIds) {
                const card = String(getCachedGroupMemberName(sc, cid) || '').trim();
                if (card)
                    return isWxScope ? card.replace(/^\[微信\]\s*/, '').trim() : card;
            }
        }
    }
    const pool = friendPools.flatMap((list) => (Array.isArray(list) ? list : []));
    for (const [plat, candId] of [
        ['qq', qqUid],
        ['wechat', wxUid],
        ['qq', cleanUid],
        ['wechat', cleanUid],
    ]) {
        if (!candId)
            continue;
        const hit = pool.find((f) => f &&
            (f.platform === 'wechat' ? 'wechat' : 'qq') === plat &&
            storedContactId(f).trim() === candId);
        if (hit) {
            const rawNick = String(hit.nickname || hit.name || '').trim();
            const cleanNick = plat === 'wechat' ? rawNick.replace(/^\[微信\]\s*/, '').trim() : rawNick;
            if (cleanNick)
                return cleanNick;
        }
    }
    return '';
}
function appendRecentQuotes({ db, expandQqCompatibleScopes, peerInjectionCooldown, sanitizeDisplayName, }, peerScope, canonTrackScope, peerPrefix, cooldownMs, nowMs, lines, peerBudget) {
    let peerUsed = 0;
    try {
        const peerCompat = expandQqCompatibleScopes(peerScope);
        const holders = peerCompat.map(() => '?').join(', ');
        const recRows = db
            .prepareCached(`
          SELECT id, user_id, nickname, text FROM raw_events
          WHERE scope IN (${holders}) AND is_self = 0 AND created_at >= ?
          ORDER BY id DESC LIMIT 2
        `)
            .all(...peerCompat, (Number(nowMs) || Date.now()) - 2 * 3600_000);
        for (const ev of recRows.reverse()) {
            const recCoolKey = `${canonTrackScope}|peer:${peerScope}|ev:${ev.id}`;
            if (cooldownMs > 0) {
                const lastEvAt = Number(peerInjectionCooldown.get(recCoolKey) || 0);
                if (lastEvAt > 0 && nowMs - lastEvAt < cooldownMs)
                    continue;
            }
            const txt = String(ev.text || '')
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 72);
            if (!txt)
                continue;
            const who = sanitizeDisplayName(ev.nickname || ev.user_id || '群友', 18) || '群友';
            const recLine = `- ${peerPrefix}近期原话[${who}]：${txt}`;
            if (peerUsed + recLine.length > peerBudget)
                break;
            lines.push(recLine);
            if (cooldownMs > 0)
                rememberPeerCooldown(peerInjectionCooldown, recCoolKey, nowMs);
            peerUsed += recLine.length + 1;
        }
    }
    catch (cause) {
        fallbackChannel.publish('memory.linked-groups:fallback:appendLinkedGroupInjections.expandQqCompatibleScopes', cause);
    }
    return peerUsed;
}
