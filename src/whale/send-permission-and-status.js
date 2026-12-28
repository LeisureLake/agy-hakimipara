/**
 * Whale 微信 4.x 发送权限核验 (/api/wechat/send-permission) 与状态快照组装子模块
 * (src/whale/send-permission-and-status.js)
 *
 * 自 src/whale-wechat-adapter.js 拆分解耦，释放巨型工厂闭包复杂度与文件行数余量。
 */
function parseRecipient(body, urlObj) {
    const pickFirst = (...vals) => {
        for (const v of vals) {
            if (v !== undefined && v !== null && String(v).trim() !== '')
                return String(v).trim();
        }
        return '';
    };
    const sp = urlObj?.searchParams;
    const rawId = pickFirst(body?.chat_id, body?.chatId, body?.wxid, body?.chatUsername, body?.chat_username, body?.username, body?.target_id, body?.targetId, body?.target, body?.to, body?.peer, sp?.get?.('chat_id'), sp?.get?.('chatId'), sp?.get?.('wxid'), sp?.get?.('chatUsername'), sp?.get?.('target'));
    const rawName = pickFirst(body?.chat, body?.chat_title, body?.chatTitle, body?.name, body?.title, body?.who, body?.remark, body?.nickname, sp?.get?.('chat'), sp?.get?.('chat_title'), sp?.get?.('name'), sp?.get?.('who'));
    const rawType = pickFirst(body?.chat_type, body?.chatType, body?.type, sp?.get?.('chat_type'), sp?.get?.('chatType')).toLowerCase();
    let hintIsGroup = null;
    if (body?.is_group === true || body?.isGroup === true || rawType === 'group') {
        hintIsGroup = true;
    }
    else if (body?.is_group === false ||
        body?.isGroup === false ||
        ['private', 'dm', 'friend', 'single'].includes(rawType)) {
        hintIsGroup = false;
    }
    else if (/@chatroom$/i.test(rawId)) {
        hintIsGroup = true;
    }
    return { rawId, rawName, hintIsGroup };
}
function resolveRecipient({ rawId, rawName, hintIsGroup }, idStore, findOutboxMatchedRecord) {
    const stripGroupCountSuffix = (s) => String(s || '')
        .trim()
        .replace(/\s*[\(（]\d+[\)）]\s*$/, '')
        .trim();
    idStore._reloadIfChanged(false);
    let rec = null;
    if (rawId) {
        const bare = rawId.replace(/^[gp]:/, '');
        if (hintIsGroup === true)
            rec = idStore.byScopedKey.get(`g:${bare}`) || null;
        else if (hintIsGroup === false)
            rec = idStore.byScopedKey.get(`p:${bare}`) || null;
        if (!rec)
            rec = idStore.findByWxid(rawId) || idStore.getBySessionKey(rawId);
        if (!rec && /^\d+$/.test(rawId))
            rec = idStore.getByNumericId(Number(rawId));
    }
    if (!rec && (rawId || rawName)) {
        const needles = new Set([rawId, rawName, stripGroupCountSuffix(rawId), stripGroupCountSuffix(rawName)]
            .map((s) => String(s || '')
            .trim()
            .toLowerCase())
            .filter(Boolean));
        let fallbackRec = null;
        for (const cand of idStore.byScopedKey.values()) {
            const hay = [
                cand.wxid,
                cand.key,
                cand.wechatId,
                cand.name,
                cand.remark,
                stripGroupCountSuffix(cand.name),
                stripGroupCountSuffix(cand.remark),
            ]
                .map((s) => String(s || '')
                .trim()
                .toLowerCase())
                .filter(Boolean);
            if (hay.some((h) => needles.has(h))) {
                if (hintIsGroup === null || Boolean(cand.is_group) === hintIsGroup) {
                    rec = cand;
                    break;
                }
                if (!fallbackRec)
                    fallbackRec = cand;
            }
        }
        if (!rec && fallbackRec)
            rec = fallbackRec;
    }
    if (!rec && (rawId || rawName)) {
        const needleSet = new Set([rawId, rawName]
            .map((s) => String(s || '')
            .trim()
            .toLowerCase())
            .filter(Boolean));
        rec = findOutboxMatchedRecord(needleSet);
    }
    return rec;
}
export async function handleWhaleSendPermissionHttp({ req, urlObj, wCfg, isLoopback = false, verifyAuth, readBody, sendJson, idStore, findOutboxMatchedRecord, getCfg, getSocialV2, readRoleState, getCurrentMode, isOwnerUser, isCandidateAllowedByWhitelist, }) {
    const auth = verifyAuth(req, urlObj, { allowRecentLoopbackSession: true, isLoopback });
    if (!auth.ok) {
        sendJson({ ok: false, allowed: false, allow: false, permitted: false, canSend: false, error: auth.error }, auth.status || 401);
        return true;
    }
    const body = req.method === 'POST' ? await readBody().catch(() => ({})) : {};
    const recipient = parseRecipient(body, urlObj);
    const { rawId, rawName, hintIsGroup } = recipient;
    const rec = resolveRecipient(recipient, idStore, findOutboxMatchedRecord);
    const cfg = getCfg() || {};
    const socialV2 = getSocialV2();
    const rs = readRoleState() || {};
    const modeNow = getCurrentMode();
    const effectiveIsGroup = rec ? Boolean(rec.is_group) : Boolean(hintIsGroup);
    const rawOwnerCfg = String(cfg.wechat?.ownerWechatId || '')
        .trim()
        .toLowerCase();
    const ownerMatchCandidates = [
        rec?.id != null ? String(rec.id) : '',
        rawId,
        rawName,
        rec?.wxid,
        rec?.key,
        rec?.wechatId,
        rec?.name,
        rec?.remark,
    ]
        .map((s) => String(s || '').trim())
        .filter(Boolean);
    const isOwnerTarget = !effectiveIsGroup &&
        Boolean(ownerMatchCandidates.some((c) => isOwnerUser(c, 'wechat')) ||
            (rawOwnerCfg && ownerMatchCandidates.some((c) => c.toLowerCase() === rawOwnerCfg)));
    let allowSend = false;
    let reason = 'not_in_whitelist';
    let scope = wCfg.bypassWhitelist === true ? 'all' : 'whitelist';
    if (!wCfg.enabled) {
        allowSend = false;
        reason = 'adapter_disabled';
    }
    else if (socialV2?.paused) {
        allowSend = false;
        reason = 'paused';
    }
    else if (rs.mode === 'silent' && !isOwnerTarget) {
        allowSend = false;
        reason = 'silent_mode';
    }
    else if (modeNow === 'closed-agent' && !isOwnerTarget) {
        allowSend = false;
        reason = 'closed_agent_mode';
    }
    else if (!rawId && !rawName) {
        allowSend = true;
        reason = wCfg.bypassWhitelist === true ? 'bypass_whitelist' : 'global_ready';
    }
    else if (isOwnerTarget) {
        allowSend = true;
        reason = 'owner_private';
        scope = 'owner';
    }
    else if (wCfg.bypassWhitelist === true) {
        allowSend = true;
        reason = 'bypass_whitelist';
        scope = 'all';
    }
    else if (rec) {
        allowSend = isCandidateAllowedByWhitelist(effectiveIsGroup ? 'group' : 'private', [rec.id != null ? String(rec.id) : '', rec.wxid, rec.key, rec.wechatId, rawId], cfg);
        reason = allowSend ? 'whitelisted' : 'not_in_whitelist';
    }
    else {
        allowSend = isCandidateAllowedByWhitelist(effectiveIsGroup ? 'group' : 'private', [rawId, rawName], cfg);
        reason = allowSend ? 'allow_all_when_empty' : 'not_in_whitelist';
    }
    sendJson({
        ok: true,
        allowed: allowSend,
        allow: allowSend,
        permitted: allowSend,
        canSend: allowSend,
        can_send: allowSend,
        confirmed: allowSend,
        decision: allowSend ? 'allow' : 'deny',
        action: allowSend ? 'allow' : 'block',
        status: allowSend ? 'allowed' : 'blocked',
        scope,
        reason,
        isOwner: isOwnerTarget,
        isGroup: effectiveIsGroup,
        chatId: rec?.wxid || rawId || '',
        chat: rec?.name || rawName || rawId || '',
        sessionKey: rec?.sessionKey || '',
    }, 200);
    return true;
}
export function buildWhaleAdapterStatus({ consolePort = 3120, probeInstalls = false, wCfg, idStore, resolveActivePort, formatEndpointUrl, maskWhaleWebhookConfig, isOnline, runtimeState, textOutboxQueue, stickerJobs, careOutboxQueue, bridgeActionQueue, launcher, }) {
    const counts = idStore.counts();
    const activePort = resolveActivePort(consolePort);
    const loopbackHost = ['127', '0', '0', '1'].join('.');
    const dockerInternalHost = ['host', 'docker', 'internal'].join('.');
    const linuxBridgeHost = ['172', '17', '0', '1'].join('.');
    const localWebhookUrl = formatEndpointUrl(loopbackHost, activePort, '/webhook/wechat');
    const dockerDesktopWebhookUrl = formatEndpointUrl(dockerInternalHost, activePort, '/webhook/wechat');
    const linuxDockerBridgeUrl = wCfg.dedicatedPort >= 1024 && wCfg.dockerBindAll
        ? formatEndpointUrl(linuxBridgeHost, wCfg.dedicatedPort, '/webhook/wechat')
        : dockerDesktopWebhookUrl;
    return {
        config: maskWhaleWebhookConfig(wCfg),
        online: isOnline(),
        lastHeartbeatAt: runtimeState.lastHeartbeatAt,
        lastMessageAt: runtimeState.lastMessageAt,
        lastContactsSyncAt: runtimeState.lastContactsSyncAt,
        wechatPid: runtimeState.wechatPid,
        windowMode: runtimeState.windowMode,
        bridgeKind: runtimeState.bridgeKind,
        account: runtimeState.account,
        accountOk: runtimeState.accountOk,
        accountWhy: runtimeState.accountWhy,
        totalInbound: runtimeState.totalInbound,
        totalReplied: runtimeState.totalReplied,
        totalStickersSent: runtimeState.totalStickersSent,
        totalPatsSent: runtimeState.totalPatsSent,
        totalFilesSent: runtimeState.totalFilesSent,
        pendingOutbox: {
            texts: textOutboxQueue.size,
            stickers: stickerJobs.size,
            care: careOutboxQueue.size,
            actions: bridgeActionQueue.size,
        },
        outbox: {
            pendingStickers: stickerJobs.size,
            pendingAsyncTexts: textOutboxQueue.size,
            pendingCare: careOutboxQueue.size,
            pendingBridgeActions: bridgeActionQueue.size,
        },
        pendingContactsRefresh: Boolean(runtimeState.pendingContactsRefresh),
        mappedGroups: counts.groups,
        mappedFriends: counts.friends,
        launcher: launcher.getStatus({ includeLogs: true, probeInstalls }),
        dedicatedServer: {
            listening: runtimeState.dedicatedServerListening,
            port: runtimeState.dedicatedServerPort,
            host: runtimeState.dedicatedServerHost,
            error: runtimeState.dedicatedServerError,
        },
        endpoints: {
            localWebhookUrl,
            dockerDesktopWebhookUrl,
            linuxDockerBridgeUrl,
            heartbeatUrl: formatEndpointUrl(loopbackHost, activePort, '/api/bridge/heartbeat'),
            healthzUrl: formatEndpointUrl(loopbackHost, activePort, '/healthz'),
        },
    };
}
