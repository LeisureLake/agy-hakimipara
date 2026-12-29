import { evaluateReplyGuard } from '../v5/reply-output-guard.js';
import { fallbackChannel, createBiliServices } from '../v5/routes-bilibili-services.js';
/**
 * Bilibili 扫码连接、配置管理与智能体代理 HTTP 路由模块 (src/routes/bilibili.js)
 */
import path from 'node:path';
import { parseRoamShareTargets } from '../bili-client.js';
import { dispatchBiliAgent } from '../v5/bili-agent-routes.js';
function resolveBiliAccess(input) {
    const { req, sendJson, normalizeBiliConfig, cfg, resolveAgentTokenIdentity, verifyDesktopOwnerCall, isOwnerAgentToken, } = input;
    const bCfg = normalizeBiliConfig(cfg.bilibili);
    const resolveBiliCaller = () => {
        const rawTok = req.headers['x-agent-token'] !== undefined ? String(req.headers['x-agent-token'] || '').trim() : null;
        if (typeof resolveAgentTokenIdentity === 'function') {
            if (rawTok !== null) {
                return resolveAgentTokenIdentity(rawTok);
            }
            if (req.headers['x-agent-call'] !== undefined) {
                if (typeof verifyDesktopOwnerCall === 'function' && verifyDesktopOwnerCall(req)) {
                    return { valid: true, kind: 'desktop-owner', key: '', mid: '' };
                }
                return { valid: false, kind: 'unauthenticated-agent', key: '', mid: '' };
            }
            return { valid: true, kind: 'console', key: '', mid: '' };
        }
        if (rawTok !== null && typeof isOwnerAgentToken === 'function') {
            return isOwnerAgentToken(rawTok)
                ? { valid: true, kind: 'qq-owner', key: '', mid: '' }
                : { valid: false, kind: 'qq-other', key: '', mid: '' };
        }
        return { valid: true, kind: 'console', key: '', mid: '' };
    };
    const ownerOrConsoleKinds = new Set(['console', 'desktop-owner', 'qq-owner', 'bili-owner-dm']);
    const formatBiliTokenError = () => {
        const providedTok = req.headers['x-agent-token'] !== undefined ? String(req.headers['x-agent-token'] || '').trim() : '';
        if (!providedTok) {
            return '缺少必填参数 token（请在参数中传入当前唤醒提示里的会话令牌 token，无需传 key；agent token 无效或未授权）';
        }
        return 'agent token 无效或未授权（传入的 token 已失效或与当前会话不匹配，无需传 key）';
    };
    const rejectIfBiliDisabledOrInvalid = () => {
        const caller = resolveBiliCaller();
        if (!caller?.valid) {
            sendJson({
                ok: false,
                code: req.headers['x-agent-token'] ? 'invalid_agent_token' : 'missing_agent_token',
                error: formatBiliTokenError(),
            }, 403);
            return null;
        }
        const roamCaller = caller.kind === 'bili-roam' || caller.kind === 'bili-roam-comment';
        if (caller.kind !== 'console' && !bCfg.enabled && !(bCfg.roamEnabled && roamCaller)) {
            sendJson({ ok: false, error: 'B 站联动功能未启用' }, 403);
            return null;
        }
        return caller;
    };
    const rejectIfReadOnlyBiliToolDisabledOrInvalid = (toolFlag) => {
        const caller = resolveBiliCaller();
        if (!caller?.valid) {
            sendJson({
                ok: false,
                code: req.headers['x-agent-token'] ? 'invalid_agent_token' : 'missing_agent_token',
                error: formatBiliTokenError(),
            }, 403);
            return null;
        }
        if (caller.kind !== 'console' && toolFlag && cfg.socialV2?.tools?.[toolFlag] === false) {
            sendJson({ ok: false, error: `只读 B 站工具 (${toolFlag}) 已在控制台禁用` }, 403);
            return null;
        }
        return caller;
    };
    return {
        ...input,
        bCfg,
        resolveBiliCaller,
        ownerOrConsoleKinds,
        rejectIfBiliDisabledOrInvalid,
        rejectIfReadOnlyBiliToolDisabledOrInvalid,
    };
}
export function createBilibiliRoutes(ctx) {
    const services = createBiliServices(ctx, (message, options) => evaluateReplyGuard(message, options));
    const { getCfg } = services;
    return async function handleBilibiliRoutes(req, _res, url, { readBody, sendJson }) {
        const cfg = getCfg();
        if (url.pathname.startsWith('/api/bili/admin/')) {
            if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
                sendJson({ ok: false, error: '该 B 站管理接口仅控制台管理员可用' }, 403);
                return true;
            }
            const ownerGuards = () => ({
                ownerQQ: cfg?.ownerQQ ?? '',
                ownerWechat: typeof ctx.resolveOwnerWechatUid === 'function' ? ctx.resolveOwnerWechatUid() || '' : '',
            });
            return dispatchBiliAdmin({ ...services, req, url, cfg, readBody, sendJson, ownerGuards });
        }
        if (url.pathname.startsWith('/api/bili/agent/')) {
            return dispatchBiliAgent(resolveBiliAccess({ ...services, req, url, cfg, readBody, sendJson }));
        }
        return false;
    };
}
function dispatchBiliAdmin(input) {
    const { req, url, sendJson } = input;
    if (req.method === 'GET' && url.pathname === '/api/bili/admin/joined-groups')
        return getBiliAdminJoinedGroups(input);
    if (req.method === 'GET' && url.pathname === '/api/bili/admin/group-members')
        return getBiliAdminGroupMembers(input);
    if (req.method === 'GET' && url.pathname === '/api/bili/admin/status')
        return getBiliAdminStatus(input);
    if (req.method === 'POST' && url.pathname === '/api/bili/admin/config')
        return postBiliAdminConfig(input);
    if (req.method === 'POST' && url.pathname === '/api/bili/admin/qr/start')
        return postBiliAdminQrStart(input);
    if (req.method === 'POST' && url.pathname === '/api/bili/admin/qr/poll')
        return postBiliAdminQrPoll(input);
    if (req.method === 'POST' && url.pathname === '/api/bili/admin/qr/cancel')
        return postBiliAdminQrCancel(input);
    if (req.method === 'POST' && url.pathname === '/api/bili/admin/cookie')
        return postBiliAdminCookie(input);
    if (req.method === 'POST' && url.pathname === '/api/bili/admin/logout')
        return postBiliAdminLogout(input);
    if (req.method === 'POST' && url.pathname === '/api/bili/admin/test-dm')
        return postBiliAdminTestDm(input);
    if (req.method === 'GET' && url.pathname === '/api/bili/admin/video-preview')
        return getBiliAdminVideoPreview(input);
    if (req.method === 'POST' && url.pathname === '/api/bili/admin/roam-now')
        return postBiliAdminRoamNow(input);
    sendJson({ ok: false, error: '未知的 B 站管理接口' }, 404);
    return true;
}
async function getBiliAdminJoinedGroups({ ctx, getBiliShareCandidates, sendJson }) {
    try {
        const groups = [];
        const seen = new Set();
        const pushGroup = (platformRaw, gidRaw, nameRaw) => {
            const plat = String(platformRaw || '').toLowerCase() === 'wechat' ? 'wechat' : 'qq';
            const gid = String(gidRaw ?? '')
                .replace(/^(?:(?:qq|wechat):)?(?:group:)?/i, '')
                .trim();
            if (!/^[1-9]\d{0,19}$/.test(gid))
                return;
            const k = `${plat}:${gid}`;
            if (seen.has(k))
                return;
            seen.add(k);
            const cleanName = String(nameRaw ?? '')
                .replace(/^\[微信\]\s*/, '')
                .trim();
            const platLabel = plat === 'wechat' ? '微信群' : 'QQ群';
            groups.push({
                platform: plat,
                groupId: gid,
                groupName: cleanName || gid,
                sessionKey: plat === 'wechat' ? `wechat:group:${gid}` : `group:${gid}`,
                label: cleanName && cleanName !== gid ? `${platLabel} · ${cleanName} (${gid})` : `${platLabel} · ${gid}`,
            });
        };
        const cachedContacts = typeof ctx.getMemContactsCached === 'function' ? await ctx.getMemContactsCached() : null;
        for (const g of Array.isArray(cachedContacts?.groups) ? cachedContacts.groups : []) {
            pushGroup(g.platform || 'qq', g.group_id ?? g.id, g.group_name ?? g.name);
        }
        for (const g of ctx.whaleWechatAdapter?.listGroups?.() || []) {
            pushGroup('wechat', g.group_id ?? g.id, g.group_name ?? g.name);
        }
        for (const c of typeof getBiliShareCandidates === 'function' ? getBiliShareCandidates() : []) {
            if (c?.kind === 'group')
                pushGroup(c.platform || 'qq', c.id, c.displayName);
        }
        for (const p of ctx.sqliteMemory?.listProfiles?.({ limit: 250 }) || []) {
            const rawGid = String(p?.groupId || '').trim();
            if (!rawGid || rawGid === 'private' || rawGid.endsWith(':private'))
                continue;
            pushGroup(rawGid.startsWith('wechat:') ? 'wechat' : 'qq', rawGid, '');
        }
        sendJson({ ok: true, groups });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 500, { safeError: true });
    }
    return true;
}
async function getBiliAdminGroupMembers({ url, sendJson, ownerGuards, ctx }) {
    const plat = String(url.searchParams.get('platform') || 'qq')
        .trim()
        .toLowerCase() === 'wechat'
        ? 'wechat'
        : 'qq';
    const gid = String(url.searchParams.get('groupId') || '')
        .replace(/^(?:(?:qq|wechat):)?(?:group:)?/i, '')
        .trim();
    if (!/^[1-9]\d{0,19}$/.test(gid)) {
        sendJson({ ok: false, error: '无效的群号 groupId' }, 400);
        return true;
    }
    try {
        const { ownerQQ, ownerWechat } = ownerGuards();
        const byUid = new Map();
        const putMember = (uidRaw, nickRaw, cardRaw = '', affinity = null) => {
            const uid = String(uidRaw ?? '').trim();
            if (!uid)
                return;
            if (plat === 'qq' && (!/^[1-9]\d{0,19}$/.test(uid) || (ownerQQ && uid === String(ownerQQ).trim())))
                return;
            if (plat === 'wechat' && ownerWechat && uid === String(ownerWechat).trim())
                return;
            const prev = byUid.get(uid) || { userId: uid, nickname: '', card: '', affinity: null };
            const nick = String(nickRaw ?? '')
                .trim()
                .slice(0, 40);
            const card = String(cardRaw ?? '')
                .trim()
                .slice(0, 40);
            if (nick && !prev.nickname)
                prev.nickname = nick;
            if (card)
                prev.card = card;
            if (affinity !== null && affinity !== undefined)
                prev.affinity = Number(affinity);
            byUid.set(uid, prev);
        };
        const targetBot = plat === 'wechat' ? ctx.getBotForKey?.(`wechat:group:${gid}`) || null : ctx.bot;
        if (targetBot &&
            (typeof targetBot.request === 'function' || typeof targetBot.requestViaHttp === 'function')) {
            try {
                let resp;
                try {
                    resp = await targetBot.request('get_group_member_list', { group_id: Number(gid) });
                }
                catch {
                    if (typeof targetBot.requestViaHttp === 'function') {
                        resp = await targetBot.requestViaHttp('get_group_member_list', {
                            group_id: Number(gid),
                        });
                    }
                }
                const payload = resp && typeof resp === 'object' && resp.data !== undefined ? resp.data : resp;
                const rawArr = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : [];
                for (const m of rawArr.slice(0, 600)) {
                    putMember(m?.user_id, m?.nickname, m?.card);
                }
            }
            catch (cause) {
                fallbackChannel.publish('routes.bilibili:fallback:handleBilibiliRoutes.request', cause);
            }
        }
        const profGid = plat === 'wechat' ? `wechat:${gid}` : gid;
        for (const p of ctx.sqliteMemory?.listProfiles?.({ groupId: profGid, limit: 300 }) || []) {
            if (p?.isOwnerMerged)
                continue;
            putMember(p?.userId, p?.nickname, '', p?.affinity);
        }
        const members = [...byUid.values()].map((m) => {
            const display = m.card || m.nickname || m.userId;
            const affTag = Number.isFinite(m.affinity) ? ` · 好感 ${m.affinity}` : '';
            return {
                ...m,
                displayName: display,
                label: display !== m.userId ? `${display} (${m.userId})${affTag}` : `${m.userId}${affTag}`,
            };
        });
        sendJson({ ok: true, platform: plat, groupId: gid, members });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 500, { safeError: true });
    }
    return true;
}
async function getBiliAdminStatus({ normalizeBiliConfig, cfg, ownerGuards, url, biliClient, sendJson, getBiliShareCandidates, biliRuntime, }) {
    try {
        const bCfg = normalizeBiliConfig(cfg.bilibili, ownerGuards());
        const verifyOnline = url.searchParams.get('verify') === '1';
        const status = await biliClient.getStatus({
            verifyOnline,
            ownerMid: bCfg.ownerMid,
            dailyCommentLimit: bCfg.dailyCommentLimit,
        });
        sendJson({
            ok: true,
            config: bCfg,
            qqShareTargets: typeof getBiliShareCandidates === 'function' ? getBiliShareCandidates() : [],
            status,
            poller: {
                running: biliRuntime.running,
                lastPollAt: biliRuntime.lastPollAt,
                lastError: biliRuntime.lastError,
            },
        });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 500, { safeError: true });
    }
    return true;
}
async function postBiliAdminConfig({ readBody, ownerGuards, normalizeBiliConfig, cfg, ROOT, readConfigObject, atomicWriteJson, scheduleBiliWatch, triggerBiliMcpRefresh, log, biliClient, isSessionAllowedInCurrentMode, sendJson, getBiliShareCandidates, biliRuntime, }) {
    const body = await readBody();
    const incoming = body && typeof body.config === 'object' && body.config ? body.config : body;
    const shareRawInput = incoming?.roamShareTargets !== undefined ? incoming.roamShareTargets : incoming?.roamShareTarget;
    const guards = ownerGuards();
    const nextBili = normalizeBiliConfig({ ...cfg.bilibili, ...incoming }, guards);
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    file.bilibili = nextBili;
    atomicWriteJson(configFile, file);
    cfg.bilibili = nextBili;
    scheduleBiliWatch();
    triggerBiliMcpRefresh();
    log(`控制台：已保存 B 站接入配置 (enabled=${nextBili.enabled}, ownerMid=${nextBili.ownerMid || '未设'}, allowDm=${nextBili.allowSendDm}, allowComment=${nextBili.allowPublicComment}, digestForward=${nextBili.digestForwardEnabled}, shareTargets=${nextBili.roamShareTargets.join('|') || '默认B站私信'})`);
    const status = await biliClient.getStatus({
        verifyOnline: Boolean(nextBili.ownerMid),
        ownerMid: nextBili.ownerMid,
        dailyCommentLimit: nextBili.dailyCommentLimit,
    });
    const warnParts = [];
    if (Array.isArray(incoming?.memberBindings)) {
        const droppedOwner = incoming.memberBindings.some((b) => {
            const m = String(b?.mid ?? '').trim();
            const u = String(b?.userId ?? '').trim();
            return ((nextBili.ownerMid && m === nextBili.ownerMid) ||
                (guards.ownerQQ && u === String(guards.ownerQQ).trim()));
        });
        if (droppedOwner) {
            warnParts.push('已自动忽略与主人 B 站 UID 或主人 QQ 号冲突的群友绑定条目（主人身份请直接在上方 ownerMid 填写）');
        }
    }
    if (status.loggedIn && nextBili.ownerMid && status.account?.mid === nextBili.ownerMid) {
        warnParts.push('你填写的主人 UID 与当前扫码登录的 B 站账号相同（B站不支持自己给自己发私信；如需私信互动请用猫猫小号扫码并在此填写你的大号 UID，仅在群聊看片则无需填主人 UID）。');
    }
    if (shareRawInput !== undefined) {
        const checked = parseRoamShareTargets(shareRawInput);
        for (const inv of checked.invalid) {
            warnParts.push(`分享目标「${inv.raw}」未生效：${inv.reason}`);
        }
        for (const t of checked.targets) {
            if (/^(?:(?:qq|wechat):)?(group|private):\d+$/i.test(t) &&
                typeof isSessionAllowedInCurrentMode === 'function' &&
                !isSessionAllowedInCurrentMode(t)) {
                warnParts.push(`分享目标「${t}」当前不在 QQ/微信白名单中（或已被关闭），投递时会被拦截`);
            }
            else if ((t === 'bili-dm' || t.startsWith('bili-dm:')) &&
                ((!nextBili.ownerMid && t === 'bili-dm') || !nextBili.allowSendDm)) {
                warnParts.push(`分享目标「${t}」需填写主人 B 站 UID 并开启「允许猫猫主动发送 B 站私信」`);
            }
        }
    }
    sendJson({
        ok: true,
        config: nextBili,
        qqShareTargets: typeof getBiliShareCandidates === 'function' ? getBiliShareCandidates() : [],
        status,
        warn: warnParts.join('；'),
        poller: {
            running: biliRuntime.running,
            lastPollAt: biliRuntime.lastPollAt,
            lastError: biliRuntime.lastError,
        },
    });
    return true;
}
async function postBiliAdminQrStart({ biliClient, sendJson, BiliAuthError }) {
    try {
        const resQr = await biliClient.qrStart();
        sendJson({ ok: true, ...resQr });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, err instanceof BiliAuthError ? 400 : 502, {
            safeError: true,
        });
    }
    return true;
}
async function postBiliAdminQrPoll({ readBody, biliClient, log, appendActivity, scheduleBiliWatch, triggerBiliMcpRefresh, sendJson, BiliAuthError, }) {
    try {
        const body = await readBody();
        const resQr = await biliClient.qrPoll(String(body?.id || ''));
        if (resQr.status === 'success' && resQr.account) {
            log(`控制台：B站扫码登录成功 -> ${resQr.account.uname} (UID:${resQr.account.mid})`);
            appendActivity(`B站账号已扫码接入：${resQr.account.uname} (UID:${resQr.account.mid})`);
            scheduleBiliWatch();
            triggerBiliMcpRefresh();
        }
        sendJson({ ok: true, ...resQr });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, err instanceof BiliAuthError ? 400 : 502, {
            safeError: true,
        });
    }
    return true;
}
async function postBiliAdminQrCancel({ readBody, sendJson, biliClient }) {
    const body = await readBody();
    sendJson({ ok: true, ...biliClient.qrCancel(String(body?.id || '')) });
    return true;
}
async function postBiliAdminCookie({ readBody, biliClient, log, appendActivity, scheduleBiliWatch, triggerBiliMcpRefresh, sendJson, }) {
    try {
        const body = await readBody();
        const account = await biliClient.loginWithCookie(body);
        log(`控制台：B站 Cookie 导入验证成功 -> ${account.uname} (UID:${account.mid})`);
        appendActivity(`B站账号已通过 Cookie 接入：${account.uname} (UID:${account.mid})`);
        scheduleBiliWatch();
        triggerBiliMcpRefresh();
        sendJson({ ok: true, account });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
function postBiliAdminLogout({ biliClient, log, appendActivity, triggerBiliMcpRefresh, sendJson, }) {
    biliClient.logout();
    log('控制台：已退出 B 站账号并清除本地凭据');
    appendActivity('B站账号已退出登录');
    triggerBiliMcpRefresh();
    sendJson({ ok: true });
    return true;
}
async function postBiliAdminTestDm({ readBody, normalizeBiliConfig, cfg, sendJson, biliClient, log, }) {
    try {
        const body = await readBody();
        const bCfg = normalizeBiliConfig(cfg.bilibili);
        const toMid = String(body?.toMid || bCfg.ownerMid || '').trim();
        const textMsg = String(body?.text || '哈喽！我是 AGY 哈基米，B 站私信通道已经打通啦～🐾').trim();
        if (!toMid) {
            sendJson({ ok: false, error: '请先填写主人 B 站 UID 或目标测试 UID' }, 400, {
                safeError: true,
            });
            return true;
        }
        const r = await biliClient.sendDm({ toMid, text: textMsg });
        log(`控制台：向 B 站 UID:${toMid} 发送测试私信成功 (receipt=${r.receipts.join(',')})`);
        sendJson(r);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
async function getBiliAdminVideoPreview({ url, biliClient, sendJson }) {
    try {
        const target = String(url.searchParams.get('target') || '').trim();
        const visual = String(url.searchParams.get('visual') || 'auto').trim();
        const v = await biliClient.readVideo(target, { visual, maxSubtitleLines: 40, maxComments: 6 });
        sendJson(v);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
async function postBiliAdminRoamNow({ normalizeBiliConfig, cfg, triggerBiliRoamShare, sendJson, }) {
    const bCfg = normalizeBiliConfig(cfg.bilibili);
    const r = await triggerBiliRoamShare(bCfg, { force: true });
    sendJson(r, r.ok ? 200 : 400, { safeError: true });
    return true;
}
