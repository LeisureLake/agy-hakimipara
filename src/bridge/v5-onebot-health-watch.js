export function createOnebotWatch({ getBot, bot, getSelfUserId, selfUserId, getSelfDisplayName, selfDisplayName, cfg, onebotHealth, log, noteReceiveHealth, }) {
    let onebotWatchStarted = false;
    const ONEBOT_STATUS_POLL_MS = 60_000;
    function onebotHealthSnapshot() {
        const liveBot = typeof getBot === 'function' ? getBot() : bot;
        if (liveBot && !liveBot.isConnected && typeof liveBot.nudgeReconnect === 'function') {
            liveBot.nudgeReconnect();
        }
        const liveSelfUid = typeof getSelfUserId === 'function' ? getSelfUserId() : selfUserId;
        const liveSelfDisp = typeof getSelfDisplayName === 'function' ? getSelfDisplayName() : selfDisplayName;
        const now = Date.now();
        const silenceWarnMs = Math.max(60_000, Number(cfg.onebot?.silenceWarnMs) || 10 * 60_000);
        const agoMs = onebotHealth.lastPacketAt ? now - onebotHealth.lastPacketAt : null;
        const silent = onebotHealth.connected && onebotHealth.lastPacketAt > 0 && agoMs !== null && agoMs > silenceWarnMs;
        const confirmed = onebotHealth.accountOnline === false || (!onebotHealth.connected && onebotHealth.good === false);
        let hint = null;
        if (confirmed) {
            hint = 'OneBot 机器人自报账号已离线（online=false），请检查机器人客户端登录状态。';
        }
        else if (silent) {
            hint = `已连接但 ${Math.round(agoMs / 60000)} 分钟未收到任何事件或心跳包，请检查 OneBot 机器人的心跳开关与在线状态。`;
        }
        else if (onebotHealth.hint) {
            hint = onebotHealth.hint;
        }
        return {
            connected: Boolean(onebotHealth.connected),
            mode: cfg.onebot?.mode || 'ws-reverse',
            preset: cfg.onebot?.preset || 'napcat-reverse',
            accountOnline: onebotHealth.accountOnline,
            good: onebotHealth.good,
            goodSource: onebotHealth.goodSource || null,
            goodError: onebotHealth.goodError || null,
            lastPacketAgoMs: agoMs,
            lastPacketKind: onebotHealth.lastPacketKind || null,
            silent,
            degraded: confirmed || silent,
            hint,
            self: liveBot?.selfInfo || (liveSelfUid ? { user_id: liveSelfUid, nickname: liveSelfDisp } : null),
            implementation: liveBot?.peerImplementation || null,
        };
    }
    function reportOnebotHealth() {
        const snap = onebotHealthSnapshot();
        if (snap.degraded && !onebotHealth.degraded) {
            onebotHealth.degraded = true;
            onebotHealth.reason = snap.hint ?? '';
            log(`⚠️ OneBot 网关状态告警：${snap.hint}`);
        }
        else if (!snap.degraded && onebotHealth.degraded) {
            onebotHealth.degraded = false;
            onebotHealth.reason = '';
            log('✅ OneBot 网关状态已恢复正常');
        }
    }
    async function pollOnebotStatus() {
        const liveBot = typeof getBot === 'function' ? getBot() : bot;
        if (!liveBot?.isConnected && !cfg.onebot?.httpUrl)
            return;
        const pollEpoch = Number(liveBot?._connectionEpoch ?? 0);
        const isStaleEpoch = () => Number(liveBot?._connectionEpoch ?? 0) !== pollEpoch;
        try {
            const statusData = await liveBot.getStatus({ timeoutMs: 6000 });
            if (isStaleEpoch())
                return;
            if (statusData && typeof statusData === 'object') {
                if (typeof statusData.good === 'boolean')
                    noteReceiveHealth(statusData.good, 'get_status');
                if (typeof statusData.online === 'boolean')
                    onebotHealth.accountOnline = statusData.online;
            }
            if (!liveBot.selfInfo || !liveBot.peerImplementation) {
                await liveBot._refreshPeerMetadata?.();
                if (isStaleEpoch())
                    return;
            }
        }
        catch (error) {
            if (isStaleEpoch())
                return;
            onebotHealth.goodError = error instanceof Error ? error.message : String(error);
        }
        if (isStaleEpoch())
            return;
        onebotHealth.goodCheckedAt = Date.now();
        reportOnebotHealth();
    }
    let onebotBootTimer = null;
    let onebotPollTimer = null;
    let onebotReportTimer = null;
    function stopOnebotWatch() {
        if (onebotBootTimer) {
            clearTimeout(onebotBootTimer);
            onebotBootTimer = null;
        }
        if (onebotPollTimer) {
            clearInterval(onebotPollTimer);
            onebotPollTimer = null;
        }
        if (onebotReportTimer) {
            clearInterval(onebotReportTimer);
            onebotReportTimer = null;
        }
        onebotWatchStarted = false;
    }
    function startOnebotWatch() {
        if (onebotWatchStarted)
            return;
        onebotWatchStarted = true;
        onebotBootTimer = setTimeout(() => {
            void pollOnebotStatus();
        }, 4000);
        onebotBootTimer.unref?.();
        onebotPollTimer = setInterval(() => {
            void pollOnebotStatus();
        }, ONEBOT_STATUS_POLL_MS);
        onebotPollTimer.unref?.();
        onebotReportTimer = setInterval(reportOnebotHealth, 30_000);
        onebotReportTimer.unref?.();
    }
    return { onebotHealthSnapshot, reportOnebotHealth, pollOnebotStatus, stopOnebotWatch, startOnebotWatch };
}
