import { fallbackChannel } from '../runtime-error-telemetry.js';
import path from 'node:path';
import { DEFAULT_ONEBOT_LAUNCHER_CONFIG, normalizeOneBotLauncherConfig } from '../onebot-launcher.js';
import { resolveNodeRuntimeExecutable } from '../runtime-paths.js';
import { parsePlatformKey, makePlatformKey, resolveLegacyBareKey } from '../platform-key.js';
import { normalizeWechatConfig, resolveBundledWechatBridge } from './bootstrap-fs-and-lock.js';
export function createTransportHealth(input) {
    const { sessionTransportMap, qqEntityIds, wechatEntityIds, getBot, getWechatBot, getWhaleWechatAdapter } = input;
    function resolveSessionPlatform(key) {
        const k = String(key || '').trim();
        const parsed = parsePlatformKey(k);
        if (!parsed)
            return { ok: false, status: 'invalid', platform: '', key: null, parsed: null };
        if (parsed.explicit) {
            return { ok: true, status: 'explicit', platform: parsed.platform, key: parsed.key, parsed };
        }
        const mapped = sessionTransportMap.get(k);
        if (mapped === 'qq' || mapped === 'wechat') {
            const oppositeHas = mapped === 'qq'
                ? parsed.kind === 'group'
                    ? wechatEntityIds.groups.has(parsed.id)
                    : wechatEntityIds.friends.has(parsed.id)
                : parsed.kind === 'group'
                    ? qqEntityIds.groups.has(parsed.id)
                    : qqEntityIds.friends.has(parsed.id);
            if (!oppositeHas) {
                return {
                    ok: true,
                    status: 'mapped',
                    platform: mapped,
                    key: makePlatformKey(mapped, parsed.kind, parsed.id),
                    parsed,
                };
            }
            return { ok: false, status: 'ambiguous', platform: '', key: null, parsed };
        }
        return resolveLegacyBareKey(k, {
            qqGroups: qqEntityIds.groups,
            qqFriends: qqEntityIds.friends,
            wechatGroups: wechatEntityIds.groups,
            wechatFriends: wechatEntityIds.friends,
        });
    }
    function isWechatKey(key) {
        const res = resolveSessionPlatform(key);
        return Boolean(res.ok && res.platform === 'wechat');
    }
    function getBotForKey(key) {
        const res = resolveSessionPlatform(key);
        if (!res.ok) {
            const err = new Error(`会话 key 缺少有效平台命名空间或存在双平台撞号，已拒绝路由: ${String(key ?? '')} (${res.status})`);
            Object.assign(err, { statusCode: 400 });
            throw err;
        }
        if (res.platform === 'wechat') {
            const wechatBot = getWechatBot();
            if (wechatBot?.isConnected)
                return wechatBot;
            const whaleAdapter = typeof getWhaleWechatAdapter === 'function' ? getWhaleWechatAdapter() : null;
            if (whaleAdapter?.isTransportReady?.())
                return whaleAdapter.asOneBotTransport();
            if (!wechatBot) {
                const err = new Error('微信通道未就绪，已拒绝回落到 QQ 通道');
                Object.assign(err, { statusCode: 503 });
                throw err;
            }
            return wechatBot;
        }
        return getBot();
    }
    return { resolveSessionPlatform, isWechatKey, getBotForKey, ...createWechatHealth(input) };
}
function createWechatHealth(input) {
    const { getCfg, getConsoleServerRef, CODE_ROOT, STATE_DIR, ROOT, getWechatBot, getWechatLauncher, getWhaleWechatAdapter, wechatHealth, onebotHealth, } = input;
    function resolveWechatLauncherConfig(boundPortOverride = null) {
        const cfg = getCfg();
        const consoleServerRef = getConsoleServerRef();
        const portNow = Number(boundPortOverride) || consoleServerRef?.address()?.port || cfg.consolePort || 3120;
        const wc = normalizeWechatConfig(cfg.wechat ?? {});
        const baseLauncher = normalizeOneBotLauncherConfig(wc.launcher ?? DEFAULT_ONEBOT_LAUNCHER_CONFIG);
        if (baseLauncher.executablePath) {
            return {
                ...baseLauncher,
                enabled: Boolean(wc.enabled && wc.autoStart),
            };
        }
        const bridgeScript = resolveBundledWechatBridge(CODE_ROOT, wc.desktopBridge).script;
        const q = (s) => (/\s/.test(s) ? `"${s}"` : s);
        const argsParts = [
            q(bridgeScript),
            '--mode',
            'auto',
            '--ws-url',
            `ws://127.0.0.1:${portNow}${wc.reversePath}`,
            '--state-dir',
            q(STATE_DIR),
            '--config-file',
            q(path.join(ROOT, 'config.json')),
            '--self-name',
            q(wc.selfName || '微信哈基米'),
        ];
        if (wc.watch) {
            argsParts.push('--watch', q(wc.watch));
        }
        return {
            ...baseLauncher,
            enabled: Boolean(wc.enabled && wc.autoStart),
            autoRestart: baseLauncher.autoRestart !== false,
            executablePath: resolveNodeRuntimeExecutable().command,
            args: argsParts.join(' '),
            cwd: path.dirname(bridgeScript),
        };
    }
    function wechatHealthSnapshot() {
        const cfg = getCfg();
        const wechatBot = getWechatBot();
        const wechatLauncher = getWechatLauncher();
        const whaleAdapter = typeof getWhaleWechatAdapter === 'function' ? getWhaleWechatAdapter() : null;
        const whaleOnline = Boolean(whaleAdapter?.isOnline?.());
        const consoleServerRef = getConsoleServerRef();
        const portNow = consoleServerRef?.address()?.port ?? cfg.consolePort ?? 3120;
        const wc = normalizeWechatConfig(cfg.wechat ?? {});
        return {
            enabled: Boolean(wc.enabled || wc.whaleWebhook?.enabled),
            autoStart: Boolean(wc.autoStart),
            connected: Boolean(wechatBot?.isConnected || whaleOnline || wechatHealth.connected),
            whaleOnline,
            whaleEnabled: Boolean(wc.whaleWebhook?.enabled),
            accountOnline: wechatHealth.accountOnline,
            selfId: wechatBot?.selfInfo?.user_id != null ? String(wechatBot.selfInfo.user_id) : wechatHealth.selfId || '',
            nickname: wechatBot?.selfInfo?.nickname ? String(wechatBot.selfInfo.nickname) : wechatHealth.nickname || '',
            lastPacketAt: wechatHealth.lastPacketAt || 0,
            lastError: wechatHealth.lastError || wechatBot?.lastError || '',
            reversePath: wc.reversePath,
            wsUrl: `ws://127.0.0.1:${portNow}${wc.reversePath}`,
            launcher: wechatLauncher ? wechatLauncher.getStatus() : { running: false, pid: null, logCount: 0 },
        };
    }
    function noteUpstreamPacket(kind) {
        onebotHealth.lastPacketAt = Date.now();
        onebotHealth.lastPacketKind = String(kind ?? '');
    }
    function noteReceiveHealth(good, source) {
        if (typeof good !== 'boolean')
            return;
        onebotHealth.good = good;
        onebotHealth.goodSource = source;
        onebotHealth.goodError = '';
        onebotHealth.goodCheckedAt = Date.now();
    }
    return { resolveWechatLauncherConfig, wechatHealthSnapshot, noteUpstreamPacket, noteReceiveHealth };
}
export function createWechatDispatch({ getCfg, sessionTransportMap, wechatEntityIds, wechatHealth, handleIncoming, onWechatConnected, log, }) {
    function attachWechatBotDispatch(wxClient) {
        wxClient.onPrivateMessage(async (event) => {
            if (String(event?.user_id ?? '') === String(event?.self_id ?? ''))
                return;
            const uid = String(event?.user_id ?? '').trim();
            if (uid) {
                sessionTransportMap.set(`wechat:private:${uid}`, 'wechat');
                wechatEntityIds.friends.add(uid);
            }
            try {
                await handleIncoming('private', event.user_id, { ...event, _channel: 'wechat' }, getCfg());
            }
            catch (error) {
                log('[wechat] 处理私聊消息出错:', error instanceof Error ? error.message : error);
            }
        });
        wxClient.onGroupMessage(async (event) => {
            if (String(event?.sender?.user_id ?? '') === String(event?.self_id ?? '') || String(event?.user_id ?? '') === String(event?.self_id ?? '')) {
                return;
            }
            const gid = String(event?.group_id ?? '').trim();
            if (gid) {
                sessionTransportMap.set(`wechat:group:${gid}`, 'wechat');
                wechatEntityIds.groups.add(gid);
            }
            try {
                await handleIncoming('group', event.group_id, { ...event, _channel: 'wechat' }, getCfg());
            }
            catch (error) {
                log('[wechat] 处理群消息出错:', error instanceof Error ? error.message : error);
            }
        });
        wxClient.onEvent((event) => {
            wechatHealth.lastPacketAt = Date.now();
            if (event?.self_id != null && !wechatHealth.selfId) {
                wechatHealth.selfId = String(event.self_id);
            }
            if (event?.post_type === 'meta_event' && event?.meta_event_type === 'heartbeat') {
                if (typeof event.status?.online === 'boolean') {
                    wechatHealth.accountOnline = event.status.online;
                }
            }
        });
        wxClient.on('open', () => {
            wechatHealth.connected = true;
            wechatHealth.lastError = '';
            wechatHealth.accountOnline = true;
            const openEpoch = Number(wxClient._connectionEpoch ?? 0);
            wxClient
                .getLoginInfo()
                .then((info) => {
                if (Number(wxClient._connectionEpoch ?? 0) !== openEpoch)
                    return;
                if (info?.user_id != null)
                    wechatHealth.selfId = String(info.user_id);
                if (info?.nickname)
                    wechatHealth.nickname = String(info.nickname).trim();
                log(`[wechat] ✅ 微信独立通道已上线（${wechatHealth.nickname || '微信哈基米'}, id=${wechatHealth.selfId || '?'}），可与 QQ 同时在线`);
            })
                .catch((cause) => fallbackChannel.publish('bridge.v5-contacts-transport:fallback:attachWechatBotDispatch.then', cause));
            try {
                onWechatConnected?.();
            }
            catch (cause) {
                fallbackChannel.publish('bridge.contacts-and-session-runner:fallback:attachWechatBotDispatch.onWechatConnected', cause);
            }
        });
        wxClient.on('close', () => {
            wechatHealth.connected = Boolean(wxClient.isConnected);
            if (!wechatHealth.connected) {
                wechatHealth.accountOnline = false;
            }
        });
        wxClient.on('error', (err) => {
            wechatHealth.lastError = err?.message ?? String(err);
        });
    }
    return { attachWechatBotDispatch };
}
