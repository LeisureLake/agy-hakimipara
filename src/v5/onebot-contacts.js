import path from 'node:path';
import { normalizeOneBotConfig, probeOneBotConnection } from '../onebot-client.js';
import { DEFAULT_ONEBOT_LAUNCHER_CONFIG, normalizeOneBotLauncherConfig } from '../onebot-launcher.js';
import { makePlatformKey, contactCompositeKey } from '../platform-key.js';
import { filterRealFriends } from '../contacts-filter.js';
export async function postOnebotReset({ cfg, bot, ROOT, readConfigObject, atomicWriteJson, ctx, log, sendJson, }) {
    const prev = normalizeOneBotConfig(cfg.onebot);
    const { onebot: cleanOb, transport } = bot.resetConnection({ silenceWarnMs: prev.silenceWarnMs });
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    const existingLauncher = file.onebot && typeof file.onebot === 'object' ? file.onebot.launcher : undefined;
    file.onebot = existingLauncher !== undefined ? { ...cleanOb, launcher: existingLauncher } : cleanOb;
    atomicWriteJson(configFile, file);
    cfg.onebot = cleanOb;
    ctx.onebotHealth.connected = false;
    ctx.onebotHealth.lastPacketAt = 0;
    ctx.onebotHealth.lastPacketKind = '';
    ctx.onebotHealth.accountOnline = null;
    ctx.onebotHealth.good = null;
    ctx.onebotHealth.goodSource = '';
    ctx.onebotHealth.goodError = '';
    ctx.onebotHealth.goodCheckedAt = 0;
    ctx.onebotHealth.degraded = false;
    ctx.onebotHealth.reason = '';
    ctx.selfUserId = '';
    ctx.selfNickname = '';
    ctx.selfDisplayName = '';
    log('控制台：已一键清理旧 OneBot 连接配置并断开现有连接');
    sendJson({
        ok: true,
        onebot: {
            ...cleanOb,
            accessToken: undefined,
            httpAccessToken: undefined,
            hasToken: false,
            hasHttpToken: false,
        },
        reverseWsUrl: `ws://127.0.0.1:${ctx.boundBridgePort}${cleanOb.reversePath}`,
        transport,
        self: null,
        implementation: null,
        health: ctx.onebotHealthSnapshot(),
    });
    return true;
}
export async function postOnebotTest({ readBody, cfg, bot, sendJson, }) {
    const body = await readBody();
    const prev = normalizeOneBotConfig(cfg.onebot);
    const hasExplicitAccessToken = typeof body.accessToken === 'string' && body.accessToken.trim() !== '';
    const hasExplicitHttpToken = typeof body.httpAccessToken === 'string' && body.httpAccessToken.trim() !== '';
    let testToken = prev.accessToken;
    let testHttpTok = prev.httpAccessToken;
    if (body.clearToken === true) {
        testToken = '';
        testHttpTok = '';
    }
    else {
        if (hasExplicitAccessToken) {
            testToken = body.accessToken.trim();
            testHttpTok = hasExplicitHttpToken ? body.httpAccessToken.trim() : '';
        }
        else if (hasExplicitHttpToken) {
            testHttpTok = body.httpAccessToken.trim();
        }
    }
    const candidate = normalizeOneBotConfig({
        preset: body.preset ?? prev.preset,
        mode: body.mode ?? prev.mode,
        wsUrl: body.wsUrl !== undefined ? body.wsUrl : prev.wsUrl,
        httpUrl: body.httpUrl !== undefined ? body.httpUrl : prev.httpUrl,
        reversePath: body.reversePath !== undefined ? body.reversePath : prev.reversePath,
        accessToken: testToken,
        httpAccessToken: testHttpTok,
        tokenInQuery: body.tokenInQuery !== undefined ? Boolean(body.tokenInQuery) : prev.tokenInQuery,
    });
    const probeRes = await probeOneBotConnection(candidate, bot);
    sendJson(probeRes);
    return true;
}
export async function getContactsCache({ req, sendJson, contactsCacheControls, readBody, ctx, url, log, }) {
    if (req.headers['x-agent-token'] !== undefined || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    if (req.method === 'GET') {
        sendJson({ ok: true, paused: contactsCacheControls().paused });
        return true;
    }
    const { platform, scope } = (await readBody()) || {};
    if (!['qq', 'wechat'].includes(platform) || !['contacts', 'groups', 'all'].includes(scope)) {
        sendJson({ ok: false, error: '请选择有效的平台与清理范围' }, 400);
        return true;
    }
    try {
        const result = ctx.setContactsCachePaused(platform, scope, url.pathname.endsWith('/clear'));
        sendJson({ ok: true, platform, scope, ...result });
    }
    catch {
        log?.('控制台：无法保存联系人列表清理状态');
        sendJson({ ok: false, error: '无法保存联系人列表清理状态' }, 500);
    }
    return true;
}
function whaleIsAvailable(ctx, paused) {
    return Boolean(ctx.whaleWechatAdapter &&
        (!paused.wechat.contacts || !paused.wechat.groups) &&
        (ctx.whaleWechatAdapter.isOnline?.() || ctx.whaleWechatAdapter.hasMappedContacts?.()));
}
export async function getOnebotContacts({ contactsCacheControls, bot, cfg, ctx, sendJson, }) {
    const { paused, epoch } = contactsCacheControls();
    const qqAvailable = Boolean(bot.isConnected || cfg.onebot?.httpUrl);
    const wxAvailable = Boolean(ctx.wechatBot?.isConnected);
    const whaleAvailable = whaleIsAvailable(ctx, paused);
    if (!qqAvailable && !wxAvailable && !whaleAvailable) {
        sendJson({
            ok: false,
            connected: false,
            error: 'QQ 与微信均尚未连接，请先完成第 2 步连接或启动微信通道后再拉取列表',
        });
        return true;
    }
    let friends = [];
    const [gRes, fRes, wxGRes, wxFRes] = await Promise.allSettled([
        qqAvailable && !paused.qq.groups ? bot.getGroupList({ timeoutMs: 5000 }) : Promise.resolve(null),
        qqAvailable && !paused.qq.contacts ? bot.getFriendList({ timeoutMs: 5000 }) : Promise.resolve(null),
        wxAvailable && !paused.wechat.groups
            ? ctx.wechatBot.getGroupList({ timeoutMs: 5000 })
            : Promise.resolve(null),
        wxAvailable && !paused.wechat.contacts
            ? ctx.wechatBot.getFriendList({ timeoutMs: 5000 })
            : Promise.resolve(null),
    ]);
    if (epoch !== contactsCacheControls().epoch) {
        sendJson({ ok: false, error: '联系人列表状态已变化，请重新拉取' }, 409);
        return true;
    }
    const groups = collectContactGroups(ctx, gRes, wxGRes, whaleAvailable, paused);
    const seenFriendKeys = new Set();
    const registerFriend = (platform, uid) => {
        const key = contactCompositeKey(platform, uid);
        if (!key || seenFriendKeys.has(key))
            return;
        seenFriendKeys.add(key);
        return { platform, contactKey: key, sessionKey: makePlatformKey(platform, 'private', uid) };
    };
    if (fRes.status === 'fulfilled' && Array.isArray(fRes.value)) {
        for (const f of filterRealFriends(fRes.value
            .map((item) => ({
            user_id: String(item.user_id ?? '').trim(),
            nickname: String(item.nickname ?? ''),
            remark: String(item.remark ?? ''),
            is_device: item.is_device,
            isDevice: item.isDevice,
            categoryId: item.categoryId,
            category_id: item.category_id,
        }))
            .filter((item) => item.user_id))) {
            ctx.qqEntityIds?.friends?.add(f.user_id);
            const identity = registerFriend('qq', f.user_id);
            if (!identity)
                continue;
            friends.push({
                ...f,
                ...identity,
            });
        }
    }
    if (wxFRes.status === 'fulfilled' && Array.isArray(wxFRes.value)) {
        for (const f of wxFRes.value) {
            const uid = String(f.user_id ?? '').trim();
            if (!uid)
                continue;
            ctx.wechatEntityIds?.friends?.add(uid);
            const identity = registerFriend('wechat', uid);
            if (!identity)
                continue;
            friends.push({
                user_id: uid,
                nickname: `[微信] ${String(f.nickname ?? '')}`.trim(),
                remark: String(f.remark ?? ''),
                ...identity,
            });
        }
    }
    if (whaleAvailable) {
        for (const f of paused.wechat.contacts ? [] : ctx.whaleWechatAdapter.listFriends?.() || []) {
            const uid = String(f.user_id ?? '').trim();
            if (!uid)
                continue;
            ctx.wechatEntityIds?.friends?.add(uid);
            const identity = registerFriend('wechat', uid);
            if (!identity)
                continue;
            const rawNick = String(f.nickname ?? '').trim();
            friends.push({
                user_id: uid,
                nickname: rawNick.startsWith('[微信]') ? rawNick : `[微信] ${rawNick}`.trim(),
                remark: String(f.remark ?? ''),
                wxid: String(f.wxid ?? ''),
                rawId: String(f.rawId ?? ''),
                ...identity,
            });
        }
    }
    const mergeAvailableContacts = () => {
        const anyFulfilled = whaleAvailable || [gRes, fRes, wxGRes, wxFRes].some((r) => r.status === 'fulfilled' && r.value !== null);
        const noEnabledLiveScopes = (!qqAvailable || (paused.qq.contacts && paused.qq.groups)) &&
            (!wxAvailable || (paused.wechat.contacts && paused.wechat.groups));
        if (!anyFulfilled && !noEnabledLiveScopes) {
            sendJson({
                ok: false,
                connected: Boolean(bot.isConnected || ctx.wechatBot?.isConnected || ctx.whaleWechatAdapter?.isOnline?.()),
                error: 'OneBot 协议端响应超时或鉴权未通过，请检查 Access Token 与连接状态',
            });
            return true;
        }
        if (anyFulfilled) {
            ctx.applyContactsSnapshot({
                friends: whaleAvailable || fRes.status === 'fulfilled' || wxFRes.status === 'fulfilled' ? friends : null,
                groups: (whaleAvailable || gRes.status === 'fulfilled' || wxGRes.status === 'fulfilled') && groups.length > 0
                    ? groups
                    : null,
                persist: true,
            });
            ctx.memContactsCache.at = Date.now();
        }
        sendJson({
            ok: true,
            connected: true,
            qqConnected: Boolean(bot.isConnected),
            wechatConnected: Boolean(ctx.wechatBot?.isConnected || ctx.whaleWechatAdapter?.isOnline?.()),
            whaleConnected: Boolean(ctx.whaleWechatAdapter?.isOnline?.()),
            self: bot.selfInfo || (ctx.selfUserId ? { user_id: ctx.selfUserId, nickname: ctx.selfDisplayName } : null),
            wechatSelf: ctx.wechatBot?.selfInfo || null,
            groups,
            friends,
        });
        return true;
    };
    return mergeAvailableContacts();
}
export async function postOnebotProxy({ readBody, sendJson, bot, cfg, }) {
    const body = await readBody();
    const action = String(body.action ?? '').trim();
    const READONLY_PROXY_ACTIONS = new Set([
        'get_login_info',
        'get_status',
        'get_version_info',
        'get_group_list',
        'get_group_msg_history',
    ]);
    if (!READONLY_PROXY_ACTIONS.has(action)) {
        sendJson({ ok: false, error: `不允许通过内部代理执行动作: ${action}` }, 403);
        return true;
    }
    try {
        const data = await bot.call(action, body.params ?? {}, { timeoutMs: 12000 });
        sendJson({
            ok: true,
            mode: cfg.onebot?.mode || 'ws-reverse',
            implementation: bot.peerImplementation || null,
            data,
        });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 502, { safeError: true });
    }
    return true;
}
export async function getOnebotLauncher({ req, sendJson, cfg, ctx, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const launcherCfg = normalizeOneBotLauncherConfig(cfg.onebotLauncher ?? DEFAULT_ONEBOT_LAUNCHER_CONFIG);
    sendJson({
        ok: true,
        config: launcherCfg,
        status: ctx.onebotLauncher ? ctx.onebotLauncher.getStatus() : { running: false, pid: null, logCount: 0 },
        logs: ctx.onebotLauncher ? ctx.onebotLauncher.getLogs(120) : [],
    });
    return true;
}
export async function postOnebotLauncherConfig({ req, sendJson, readBody, cfg, ROOT, readConfigObject, ctx, log, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const body = await readBody();
    const incoming = body && typeof body.config === 'object' && body.config ? body.config : body;
    const next = normalizeOneBotLauncherConfig(incoming, cfg.onebotLauncher ?? DEFAULT_ONEBOT_LAUNCHER_CONFIG);
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    file.onebot = {
        ...(file.onebot && typeof file.onebot === 'object' ? file.onebot : {}),
        launcher: next,
    };
    ctx.atomicWriteJson(configFile, file);
    cfg.onebotLauncher = next;
    log(`控制台：已保存协议端后台托管配置 (enabled=${next.enabled}, path=${next.executablePath ? path.basename(next.executablePath) : '未配置'})`);
    sendJson({
        ok: true,
        config: next,
        status: ctx.onebotLauncher ? ctx.onebotLauncher.getStatus() : { running: false },
    });
    return true;
}
export async function postOnebotLauncherAction({ req, sendJson, ctx, readBody, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    if (!ctx.onebotLauncher) {
        sendJson({ ok: false, error: '协议端托管模块未初始化' }, 503);
        return true;
    }
    const body = await readBody();
    const action = String(body?.action || '').trim();
    try {
        let res;
        if (action === 'start')
            res = await ctx.onebotLauncher.start({ manual: true });
        else if (action === 'stop')
            res = await ctx.onebotLauncher.stop();
        else if (action === 'restart')
            res = await ctx.onebotLauncher.restart();
        else if (action === 'clear_logs')
            res = ctx.onebotLauncher.clearLogs();
        else {
            sendJson({ ok: false, error: `未知托管动作: ${action}` }, 400);
            return true;
        }
        sendJson({
            ok: true,
            action,
            ...(res && typeof res === 'object' ? res : {}),
            status: ctx.onebotLauncher.getStatus(),
            logs: ctx.onebotLauncher.getLogs(120),
        });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
function collectContactGroups(ctx, gRes, wxGRes, whaleAvailable, paused) {
    const groups = [];
    const seenGroupKeys = new Set();
    if (gRes.status === 'fulfilled' && Array.isArray(gRes.value)) {
        for (const g of gRes.value) {
            const gid = String(g.group_id ?? '').trim();
            if (!gid)
                continue;
            ctx.qqEntityIds?.groups?.add(gid);
            const cKey = contactCompositeKey('qq', gid);
            if (!cKey || seenGroupKeys.has(cKey))
                continue;
            seenGroupKeys.add(cKey);
            groups.push({
                group_id: gid,
                group_name: String(g.group_name ?? ''),
                member_count: Number(g.member_count) || 0,
                platform: 'qq',
                contactKey: cKey,
                sessionKey: makePlatformKey('qq', 'group', gid),
            });
        }
    }
    if (wxGRes.status === 'fulfilled' && Array.isArray(wxGRes.value)) {
        for (const g of wxGRes.value) {
            const gid = String(g.group_id ?? '').trim();
            if (!gid)
                continue;
            ctx.wechatEntityIds?.groups?.add(gid);
            const cKey = contactCompositeKey('wechat', gid);
            if (!cKey || seenGroupKeys.has(cKey))
                continue;
            seenGroupKeys.add(cKey);
            groups.push({
                group_id: gid,
                group_name: `[微信] ${String(g.group_name ?? '')}`.trim(),
                member_count: Number(g.member_count) || 0,
                platform: 'wechat',
                contactKey: cKey,
                sessionKey: makePlatformKey('wechat', 'group', gid),
            });
        }
    }
    if (whaleAvailable) {
        for (const g of paused.wechat.groups ? [] : ctx.whaleWechatAdapter.listGroups?.() || []) {
            const gid = String(g.group_id ?? '').trim();
            if (!gid)
                continue;
            ctx.wechatEntityIds?.groups?.add(gid);
            const cKey = contactCompositeKey('wechat', gid);
            if (!cKey || seenGroupKeys.has(cKey))
                continue;
            seenGroupKeys.add(cKey);
            const rawName = String(g.group_name ?? '').trim();
            groups.push({
                group_id: gid,
                group_name: rawName.startsWith('[微信]') ? rawName : `[微信] ${rawName}`.trim(),
                member_count: Number(g.member_count) || 0,
                platform: 'wechat',
                contactKey: cKey,
                sessionKey: makePlatformKey('wechat', 'group', gid),
            });
        }
    }
    return groups;
}
