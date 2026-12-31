export const DESKTOP_PET_SESSION_KEY = 'desktop:pet';
function resolveOwnerChannelLabel(key) {
    const k = String(key || '').trim();
    if (k === DESKTOP_PET_SESSION_KEY)
        return '桌面桌宠';
    if (k.startsWith('wechat:'))
        return '微信私聊';
    return 'QQ私聊';
}
/**
 * 解析主人跨端通道（desktop:pet / qq:private:<owner> / wechat:private:<owner>）当前生效的人设签名。
 * 当两端人设不一致（例如桌宠走内置哈基米而 QQ 私聊单独绑定了其他角色卡或外部假面）时，
 * 用于物理阻断将另一人设的台词标为“你：…”跨端注入，彻底杜绝精分串台。
 */
export function resolveOwnerChannelPersonaSignature(channelKey, { resolveSessionRole = null, readRoleState = null, ownerContext = null } = {}) {
    const k = String(channelKey || '').trim();
    if (!k)
        return '';
    if (typeof ownerContext?.isTargetKey === 'function') {
        if (ownerContext.isTargetKey(k))
            return `mask:${k}`;
        const qqAlias = /^qq:private:(\d+)$/i.exec(k);
        if (qqAlias && ownerContext.isTargetKey(`private:${qqAlias[1]}`))
            return `mask:private:${qqAlias[1]}`;
        const bareAlias = /^private:(\d+)$/i.exec(k);
        if (bareAlias && ownerContext.isTargetKey(`qq:private:${bareAlias[1]}`))
            return `mask:qq:private:${bareAlias[1]}`;
    }
    let role = '';
    if (typeof resolveSessionRole === 'function') {
        role = String(resolveSessionRole(k) || '').trim();
        if (!role && /^qq:private:(\d+)$/i.test(k)) {
            role = String(resolveSessionRole(k.replace(/^qq:/i, '')) || '').trim();
        }
        else if (!role && /^private:(\d+)$/i.test(k)) {
            role = String(resolveSessionRole(`qq:${k}`) || '').trim();
        }
    }
    else if (typeof readRoleState === 'function') {
        role = String(readRoleState()?.role || '').trim();
    }
    return `role:${role || '__default_hakimi__'}`;
}
export function buildOwnerRecentCrossChannelDialog({ identity, socialV2, currentKey = DESKTOP_PET_SESSION_KEY, ownerQq = '', ownerWechatId = '', isOwnerPrivateSessionKey = null, resolveChannelPersona = null, sanitize = (s) => String(s ?? ''), maxPerChannel = 5, maxTotal = 7, maxChars = 640, maxAgeMs = 48 * 3600 * 1000, nowMs = Date.now(), } = {}) {
    if (!(socialV2?.conversations instanceof Map))
        return { lines: [], block: '' };
    const cur = String(currentKey || '').trim();
    const curIsQqOwner = Boolean(ownerQq && (cur === `qq:private:${ownerQq}` || cur === `private:${ownerQq}`));
    const qqStr = String(ownerQq || '').trim();
    const wxStr = String(ownerWechatId || '').trim();
    const candidateKeys = new Set();
    if (cur !== DESKTOP_PET_SESSION_KEY)
        candidateKeys.add(DESKTOP_PET_SESSION_KEY);
    if (qqStr && !curIsQqOwner) {
        candidateKeys.add(`qq:private:${qqStr}`);
        candidateKeys.add(`private:${qqStr}`);
    }
    if (wxStr && cur !== `wechat:private:${wxStr}`) {
        candidateKeys.add(`wechat:private:${wxStr}`);
    }
    if (typeof isOwnerPrivateSessionKey === 'function') {
        for (const k of socialV2.conversations.keys()) {
            if (k === cur)
                continue;
            if (curIsQqOwner && (k === `qq:private:${qqStr}` || k === `private:${qqStr}`))
                continue;
            if (isOwnerPrivateSessionKey(k))
                candidateKeys.add(k);
        }
    }
    const personaSignature = (key) => typeof resolveChannelPersona === 'function' ? String(resolveChannelPersona(key) || '') : '';
    const curPersonaSig = personaSignature(cur);
    const items = [];
    const seenDedupe = new Set();
    const perChannel = Math.trunc(Math.max(1, maxPerChannel));
    for (const k of candidateKeys) {
        if (curPersonaSig) {
            const candSig = personaSignature(k);
            if (candSig && candSig !== curPersonaSig)
                continue;
        }
        const st = socialV2.conversations.get(k);
        const recent = st?.recentMessages;
        if (!Array.isArray(recent))
            continue;
        const channelLabel = resolveOwnerChannelLabel(k);
        for (let idx = Math.max(0, recent.length - perChannel); idx < recent.length; idx++) {
            const m = recent[idx];
            if (!m)
                continue;
            const ts = Number(m.ts ?? m.timestamp ?? m.time);
            if (ts > 0 && maxAgeMs > 0 && nowMs - ts > maxAgeMs)
                continue;
            const rawText = String(m.plain ?? m.text ?? '')
                .replace(/\s+/g, ' ')
                .trim();
            if (!rawText)
                continue;
            const who = m.isSelf ? '你' : '主人';
            const clean = sanitize(rawText).replace(/\s+/g, ' ').trim().slice(0, 130);
            if (!clean)
                continue;
            const dedupeKey = `${channelLabel}|${who}|${clean}`;
            if (seenDedupe.has(dedupeKey))
                continue;
            seenDedupe.add(dedupeKey);
            items.push({ key: k, ts, order: items.length, line: `[近期跨端·${channelLabel}] ${who}：${clean}` });
        }
    }
    if (!items.length)
        return { lines: [], block: '' };
    items.sort((a, b) => (a.ts && b.ts && a.ts !== b.ts ? a.ts - b.ts : a.order - b.order));
    const picked = items.slice(-Math.max(1, maxTotal));
    const lines = [];
    let usedChars = 0;
    for (const it of picked) {
        if (usedChars + it.line.length > maxChars && lines.length > 0)
            break;
        identity?.push(JSON.stringify([it.key, it.ts, it.line]));
        lines.push(it.line);
        usedChars += it.line.length + 1;
    }
    if (!lines.length)
        return { lines: [], block: '' };
    const bulletBody = lines.map((l) => `- ${l.replace(/^\[近期跨端·/, '[')}`).join('\n');
    const block = `【主人跨端近期对话（桌面桌宠 ↔ QQ ↔ 微信同一只猫实时互通，可直接接续刚才的话题）】\n${bulletBody}`;
    return { lines, block };
}
