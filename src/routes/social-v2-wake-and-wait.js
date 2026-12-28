import { postSocialV2SessionHints, postSocialV2SessionWake, postSocialV2WakeConfig, postSocialV2WakeQuotaReset, } from '../v5/wake-settings.js';
import { postSocialV2SendPoke, postSocialV2ReactEmoji, postSocialV2RecallMessage, } from '../v5/message-actions.js';
import { applyOwnerAction, controlOwnerAgent, postSocialV2Activity, postSocialV2Reset, postSocialV2AffectionAdjust, } from '../v5/proactive-actions.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { createSocialV2RouteHelpers, isPlainObj } from './social-v2-route-helpers.js';
import path from 'node:path';
import { parsePlatformKey, validateRouteSessionTarget } from '../platform-key.js';
import { DEFAULT_FRIEND_PROACTIVE_ITEM, normalizeFriendProactiveKey, normalizeFriendProactiveItem, normalizeFriendProactiveConfigs } from '../friend-proactive.js';
import { handleSocialSettings } from '../v5/social-settings.js';
/**
 * 二代自主社交配置管理、唤醒状态机、已读水位推进与互动动作子路由 (src/routes/social-v2-wake-and-wait.js)
 *
 * 从 `src/routes/social-v2-core.js` 拆出，承载：
 * - 全局与会话级唤醒配置、场景预设、主人主动关怀日程控制；
 * - `mark-read` / `wake-config` / `states` / `wake` / `initial-prompt` 状态机路由；
 * - `send-poke` / `react-emoji` / `recall-message` / `affection-adjust` 轻量交互动作路由。
 */
/**
 * 二代自主社交核心配置、读写、主动唤醒与文字/表情交互 HTTP 路由模块 (src/routes/social-v2-core.js)
 */
/**
 * 创建二代自主社交核心配置、读写、唤醒控制与交互路由处理器。
 * @param {object} ctx - 共享桥接上下文
 */
export function createSocialV2WakeAndWaitRoutes(ctx) {
    const { VALID_SESSION_WAKE_PRESETS, handleSocialV2CustomPresetRoute, canonicalSessionKey, normalizeSessionHintOverridesMap, normalizeSessionWakeOverridesMap, persistSessionWakeCustomTuning, parseTriStateHintValue, resolveEffectiveSessionHints, resolveAffectionTargetFromSession, } = createSocialV2RouteHelpers(ctx);
    return async function handleSocialV2WakeAndWaitRoutes(req, _res, url, { readBody, sendJson }) {
        if (await handleSocialSettings(ctx, req, url, { readBody, sendJson }))
            return true;
        if (req.method === 'GET' && url.pathname === '/api/socialV2/owner-proactive/status') {
            const status = typeof ctx.getOwnerProactiveStatusV2 === 'function'
                ? ctx.getOwnerProactiveStatusV2()
                : { ok: false, error: '当前运行态未启用管理员私聊主动搭话状态接口' };
            sendJson(status);
            return true;
        }
        // ── 普通好友私聊主动搭话（按人独立参数，默认空列表仅主动私聊主人） ────────
        if (url.pathname === '/api/socialV2/friend-proactive' && (req.method === 'POST' || req.method === 'GET'))
            return handleFriendProactive({ ctx, url, req, readBody, sendJson });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/owner-proactive/action')
            return applyOwnerAction({ readBody, ctx, sendJson });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/owner-proactive/agent-control')
            return controlOwnerAgent({ readBody, canonicalSessionKey, sendJson, req, ctx });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/session-hints')
            return postSocialV2SessionHints({
                readBody,
                canonicalSessionKey,
                sendJson,
                parseTriStateHintValue,
                ctx,
                normalizeSessionHintOverridesMap,
                resolveEffectiveSessionHints,
            });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/session-wake')
            return postSocialV2SessionWake({
                readBody,
                canonicalSessionKey,
                sendJson,
                VALID_SESSION_WAKE_PRESETS,
                ctx,
                normalizeSessionWakeOverridesMap,
            });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/custom-preset') {
            return handleSocialV2CustomPresetRoute({ readBody, sendJson });
        }
        if (req.method === 'GET' && url.pathname === '/api/socialV2/activity') {
            sendJson({ ok: true, paused: ctx.socialV2.paused });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/socialV2/activity')
            return postSocialV2Activity({ readBody, ctx, sendJson });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/reset')
            return postSocialV2Reset({ ctx, sendJson });
        if (req.method === 'GET' && url.pathname === '/api/socialV2/state')
            return getSocialV2State({ url, sendJson, req, ctx });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/mark-read')
            return postSocialV2MarkRead({ readBody, sendJson, req, ctx });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/wake-config')
            return postSocialV2WakeConfig({
                readBody,
                sendJson,
                req,
                ctx,
                canonicalSessionKey,
                normalizeSessionWakeOverridesMap,
                persistSessionWakeCustomTuning,
            });
        if (req.method === 'GET' && url.pathname === '/api/socialV2/states')
            return getSocialV2States({ ctx, sendJson });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/wake-quota-reset')
            return postSocialV2WakeQuotaReset({ readBody, ctx, sendJson });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/wake')
            return postSocialV2Wake({ readBody, sendJson, ctx });
        // 操作者预写的「会话初始提示词」：控制台专用（AI 既读不到也改不了 —— adminOnlyV2Paths）。
        // 内容只在该会话**首次唤醒**（bootstrap）时注入一次，见 buildWakePromptV2。
        if (url.pathname === '/api/socialV2/initial-prompt' && (req.method === 'GET' || req.method === 'POST'))
            return getSocialV2InitialPrompt({ req, url, ctx, sendJson, readBody });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/send-poke')
            return postSocialV2SendPoke({ readBody, sendJson, ctx, req });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/react-emoji')
            return postSocialV2ReactEmoji({ readBody, sendJson, ctx, req });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/recall-message')
            return postSocialV2RecallMessage({ readBody, sendJson, ctx, req });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/affection-adjust')
            return postSocialV2AffectionAdjust({ readBody, ctx, sendJson, req, resolveAffectionTargetFromSession });
        return false;
    };
}
async function buildFriendProactivePayload(ctx, { refreshContacts = false } = {}) {
    ctx.seedContactsCacheFromDisk?.();
    const proCfg = ctx.cfg.socialV2?.proactive ?? {};
    const masterEnabled = proCfg.friendPrivateEnabled === true;
    const rawMap = normalizeFriendProactiveConfigs(proCfg.friendPrivateConfigs ?? {});
    const isOwnerKey = (k) => Boolean(ctx.isOwnerChatSessionKey?.(k) || ctx.isOwnerQqSessionKey?.(k) || ctx.isOwnerPrivateSessionKey?.(k));
    const selfId = String((typeof ctx.getSelfUserId === 'function' ? ctx.getSelfUserId() : ctx.selfUserId) || '').trim();
    let contacts = ctx.memContactsCache || {};
    if (refreshContacts || !Array.isArray(contacts?.friends) || !contacts.friends.length) {
        if (typeof ctx.getMemContactsCached === 'function') {
            try {
                const loaded = await ctx.getMemContactsCached(refreshContacts);
                if (loaded && typeof loaded === 'object')
                    contacts = loaded;
            }
            catch (cause) {
                fallbackChannel.publish('routes.social-v2-wake-and-wait:fallback:buildFriendProactivePayload.getMemContactsCached', cause);
            }
        }
    }
    const friendsList = Array.isArray(contacts?.friends) ? contacts.friends : [];
    const nameByKey = new Map();
    const availableMap = new Map();
    for (const f of friendsList) {
        const uid = String(f?.user_id ?? f?.id ?? '').trim();
        const plat = String(f?.platform || 'qq')
            .trim()
            .toLowerCase() === 'wechat'
            ? 'wechat'
            : 'qq';
        if (plat === 'qq' && selfId && uid === selfId)
            continue;
        const fk = normalizeFriendProactiveKey(uid, plat);
        if (!fk || isOwnerKey(fk))
            continue;
        const displayName = String(f?.remark || f?.nickname || f?.name || '').trim();
        if (displayName)
            nameByKey.set(fk, displayName);
        if (!Object.prototype.hasOwnProperty.call(rawMap, fk) && !availableMap.has(fk)) {
            availableMap.set(fk, {
                key: fk,
                id: uid,
                platform: plat,
                name: displayName || uid,
            });
        }
    }
    const allowPrivs = Array.isArray(ctx.cfg.allow?.private) ? ctx.cfg.allow.private : [];
    for (const rawEntry of allowPrivs) {
        const fk = normalizeFriendProactiveKey(rawEntry);
        if (!fk || isOwnerKey(fk) || Object.prototype.hasOwnProperty.call(rawMap, fk) || availableMap.has(fk))
            continue;
        const parsed = parsePlatformKey(fk);
        if (!parsed)
            continue;
        if (parsed.platform === 'qq' && selfId && parsed.id === selfId)
            continue;
        const meta = ctx.resolveSessionDisplayMeta?.(fk) ||
            (parsed.platform === 'qq' ? ctx.resolveSessionDisplayMeta?.(`private:${parsed.id}`) : null);
        const displayName = String(nameByKey.get(fk) || meta?.remark || meta?.nickname || meta?.displayName || '').trim();
        availableMap.set(fk, {
            key: fk,
            id: parsed.id,
            platform: parsed.platform,
            name: displayName || parsed.id,
        });
    }
    const availableFriends = [...availableMap.values()];
    const items = Object.entries(rawMap)
        .filter(([k]) => !isOwnerKey(k))
        .map(([k, itemCfg]) => {
        const parsed = parsePlatformKey(k);
        const id = parsed?.id || k;
        const platform = parsed?.platform || 'qq';
        const meta = ctx.resolveSessionDisplayMeta?.(k) ||
            (platform === 'qq' ? ctx.resolveSessionDisplayMeta?.(`private:${id}`) : null);
        const st = ctx.socialV2?.conversations?.get(k) ||
            (platform === 'qq' ? ctx.socialV2?.conversations?.get(`private:${id}`) : null);
        const name = nameByKey.get(k) || meta?.remark || meta?.nickname || meta?.displayName || '';
        const isAllowed = typeof ctx.isSessionAllowedInCurrentMode === 'function'
            ? Boolean(ctx.isSessionAllowedInCurrentMode(k))
            : true;
        return {
            key: k,
            id,
            platform,
            name,
            allowed: isAllowed,
            config: itemCfg,
            runtime: {
                unanswered: Number(st?.friendProactiveUnanswered) || 0,
                lastIncomingAt: Number(st?.lastIncomingAt) || 0,
                lastTriggerAt: Number(st?.friendProactiveLastTriggerAt) || 0,
                nextCheckAt: Number(st?.friendProactiveNextCheckAt) || 0,
                timerActive: Boolean(st?.proactiveTimer),
            },
        };
    });
    return {
        ok: true,
        masterEnabled,
        defaults: DEFAULT_FRIEND_PROACTIVE_ITEM,
        items,
        availableFriends,
    };
}
function friendProactiveWriter(ctx) {
    const configFile = path.join(ctx.ROOT, 'config.json');
    const isOwnerKey = (k) => Boolean(ctx.isOwnerChatSessionKey?.(k) || ctx.isOwnerQqSessionKey?.(k) || ctx.isOwnerPrivateSessionKey?.(k));
    const persistFriendProactive = (mutator) => {
        const file = ctx.readConfigObject(configFile);
        const fileV2 = isPlainObj(file.socialV2) ? file.socialV2 : {};
        const filePro = isPlainObj(fileV2.proactive) ? fileV2.proactive : {};
        const curEnabled = filePro.friendPrivateEnabled !== undefined
            ? filePro.friendPrivateEnabled === true
            : ctx.cfg.socialV2?.proactive?.friendPrivateEnabled === true;
        const curMap = normalizeFriendProactiveConfigs(filePro.friendPrivateConfigs ?? ctx.cfg.socialV2?.proactive?.friendPrivateConfigs ?? {});
        const next = mutator({ enabled: curEnabled, map: { ...curMap } });
        file.socialV2 = {
            ...fileV2,
            proactive: {
                ...filePro,
                friendPrivateEnabled: next.enabled === true,
                friendPrivateConfigs: normalizeFriendProactiveConfigs(next.map),
            },
        };
        ctx.atomicWriteJson(configFile, file);
        if (!isPlainObj(ctx.cfg.socialV2))
            ctx.cfg.socialV2 = {};
        if (!isPlainObj(ctx.cfg.socialV2.proactive))
            ctx.cfg.socialV2.proactive = {};
        ctx.cfg.socialV2.proactive.friendPrivateEnabled = file.socialV2.proactive.friendPrivateEnabled;
        ctx.cfg.socialV2.proactive.friendPrivateConfigs = file.socialV2.proactive.friendPrivateConfigs;
    };
    return { persistFriendProactive, isOwnerKey };
}
async function handleFriendProactive({ ctx, url, req, readBody, sendJson }) {
    if (req.method === 'GET' && url.pathname === '/api/socialV2/friend-proactive') {
        sendJson(await buildFriendProactivePayload(ctx, { refreshContacts: url.searchParams.get('refresh') === '1' }));
        return true;
    }
    const body = await readBody();
    const action = String(body?.action || '').trim();
    const { persistFriendProactive, isOwnerKey } = friendProactiveWriter(ctx);
    if (action === 'master') {
        if (typeof body?.enabled !== 'boolean') {
            sendJson({ ok: false, error: '请提供有效的 enabled 开关状态' }, 400);
            return true;
        }
        persistFriendProactive(({ map }) => ({ enabled: body.enabled === true, map }));
        const map = ctx.cfg.socialV2?.proactive?.friendPrivateConfigs || {};
        for (const k of Object.keys(map))
            ctx.cancelProactiveCheckV2?.(k);
        if (body.enabled)
            ctx.syncProactiveTimersV2?.();
        sendJson(await buildFriendProactivePayload(ctx));
        return true;
    }
    if (action === 'upsert') {
        const plat = String(body?.platform || 'qq')
            .trim()
            .toLowerCase() === 'wechat'
            ? 'wechat'
            : 'qq';
        const normKey = normalizeFriendProactiveKey(body?.key ?? body?.friendId ?? body?.qq, plat);
        if (!normKey) {
            sendJson({ ok: false, error: '请输入有效的 QQ 号或好友会话标识' }, 400);
            return true;
        }
        if (isOwnerKey(normKey)) {
            sendJson({ ok: false, error: '主人请使用「管理员私聊主动搭话」独立配置页' }, 400);
            return true;
        }
        persistFriendProactive(({ enabled, map }) => {
            const prev = map[normKey] || DEFAULT_FRIEND_PROACTIVE_ITEM;
            map[normKey] = normalizeFriendProactiveItem(body?.config ?? body, prev);
            return { enabled, map };
        });
        ctx.cancelProactiveCheckV2?.(normKey);
        const savedItem = ctx.cfg.socialV2?.proactive?.friendPrivateConfigs?.[normKey];
        if (ctx.cfg.socialV2?.proactive?.friendPrivateEnabled === true && savedItem?.enabled === true) {
            ctx.scheduleProactiveCheckV2?.(normKey);
        }
        sendJson(await buildFriendProactivePayload(ctx));
        return true;
    }
    if (action === 'remove') {
        const normKey = normalizeFriendProactiveKey(body?.key ?? body?.friendId ?? body?.qq);
        if (!normKey) {
            sendJson({ ok: false, error: '缺少有效的好友会话标识' }, 400);
            return true;
        }
        persistFriendProactive(({ enabled, map }) => {
            delete map[normKey];
            return { enabled, map };
        });
        ctx.cancelProactiveCheckV2?.(normKey);
        sendJson(await buildFriendProactivePayload(ctx));
        return true;
    }
    if (action === 'reset_cooldown') {
        const normKey = normalizeFriendProactiveKey(body?.key ?? body?.friendId ?? body?.qq);
        if (!normKey) {
            sendJson({ ok: false, error: '缺少有效的好友会话标识' }, 400);
            return true;
        }
        const st = ctx.socialV2?.conversations?.get(normKey);
        if (st) {
            st.friendProactiveUnanswered = 0;
            ctx.saveSocialV2State?.({ key: normKey });
        }
        sendJson({ ...(await buildFriendProactivePayload(ctx)), message: '已重置该好友的未回冷却计数' });
        return true;
    }
    if (action === 'check_now') {
        const normKey = normalizeFriendProactiveKey(body?.key ?? body?.friendId ?? body?.qq);
        const result = typeof ctx.runFriendProactiveCheckNowV2 === 'function'
            ? ctx.runFriendProactiveCheckNowV2(normKey, { force: body?.force === true })
            : { ok: false, error: '当前运行态未启用好友主动搭话测试接口' };
        sendJson({
            ...(await buildFriendProactivePayload(ctx)),
            actionResult: result,
            ok: result.ok,
            error: result.error,
        });
        return true;
    }
    sendJson({ ok: false, error: `未知操作: ${action}` }, 400);
    return true;
}
async function getSocialV2State({ url, sendJson, req, ctx, }) {
    const key = String(url.searchParams.get('key') ?? '').trim();
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('socialState')) {
        sendJson({ ok: false, error: '工具未启用：qq_social_state' }, 403);
        return true;
    }
    const st = ctx.getSocialV2State(key);
    sendJson({
        ok: true,
        key,
        wakeConfig: st.wakeConfig,
        wakeSafety: ctx.computeWakeSafetyV2(st.wakeConfig),
        unreadCount: st.unread.length,
        recentCount: st.recentMessages.length,
        lastWakeReason: st.lastWakeReason,
        lastAiReplyAt: st.lastAiReplyAt,
    });
    return true;
}
async function postSocialV2MarkRead({ readBody, sendJson, req, ctx, }) {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('markRead')) {
        sendJson({ ok: false, error: '工具未启用：qq_mark_read' }, 403);
        return true;
    }
    const st = ctx.getSocialV2State(key);
    // 注意：不带 throughSeq 的调用会清空全部未读，这是**有意保留的兼容语义**
    // （旧 preset 与「没有水位」的收尾调用；见 acknowledgeMessagesV2 的注释与
    // test-token-economy 的 legacy 用例）。当前 preset 会明确要求带上 readThroughSeq 水位。
    const throughSeq = ctx.requestedReadThroughSeqV2(st, body, !!req.headers['x-agent-token']);
    // 如果当前已经是“潜水”唤醒配置，且最近还有对话/刚被唤醒，不允许用 mark_read 直接回到潜水；
    // 必须先等够沉睡前观察窗口，避免“聊两句又去潜水”。
    if (ctx.isSleepingConfigV2(st.wakeConfig) && ctx.preSleepWaitBlockedV2(st, key)) {
        const preSleepMs = Math.max(0, Number(ctx.cfg.socialV2?.wake?.preSleepWaitMs) || 300000);
        const remaining = Math.max(0, preSleepMs - (st.lastIncomingAt || 0 ? Date.now() - st.lastIncomingAt : 0));
        const remainMin = Math.ceil(remaining / 60000);
        sendJson({
            ok: false,
            error: `还不能通过 qq_mark_read 直接回到潜水：还需等待约 ${remainMin} 分钟无新消息，或调用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成一次沉睡前观察。如果等待期间有人发新消息，请先查看返回的 newMessages；判断不需要你参与就可以直接收尾沉睡，若你参与了则需下次再等观察窗口。`,
            preSleepWaitMs: preSleepMs,
            preSleepWaitRemainingMs: remaining,
        }, 400);
        return true;
    }
    const markedCount = ctx.acknowledgeMessagesV2(st, throughSeq);
    st.lastActionAt = Date.now();
    st.wakeConfig.noActionCount = 0;
    // 防止“有限潜水被 timeout 唤醒后 sleepUntil 被清空、又 mark_read 收尾”导致无定时器无触发条件的静默态。
    if (!st.wakeConfig.infinite && !st.wakeConfig.sleepUntil) {
        st.wakeConfig.infinite = true;
    }
    ctx.ensureWakeableV2(st, { key });
    st.wakeConfig.confirmedAt = Date.now();
    st.wakeConfig.confirmedBy = 'mark_read';
    ctx.cancelReplyCheckV2(key);
    ctx.markReadCalledKeys.add(key);
    ctx.saveSocialV2State({ key });
    ctx.log(`[reserved2] 控制台/工具标记 ${key} 未读已读：${markedCount} 条，已确认下一次唤醒配置`);
    sendJson({
        ok: true,
        key,
        markedCount,
        unreadCount: st.unread.length,
        readThroughSeq: ctx.readThroughSeqV2(st),
        wakeGuaranteed: ctx.computeWakeSafetyV2(st.wakeConfig).guaranteed,
        wakeSafety: ctx.computeWakeSafetyV2(st.wakeConfig),
        wakeConfig: st.wakeConfig,
    });
    return true;
}
function createSessionModelLookup(ctx) {
    const isAgyNow = Boolean(ctx.isAgyBackend);
    const globalModelName = String((isAgyNow ? ctx.cfg?.agy?.model : ctx.cfg?.dsh?.model) || ctx.cfg?.dsh?.model || 'gemini-4-hydrogen');
    const globalEffortName = String((isAgyNow ? ctx.cfg?.agy?.effort : ctx.cfg?.dsh?.reasoningEffort) || 'low');
    const sessionModelOverrides = ctx.cfg?.agy?.sessionModelOverrides && typeof ctx.cfg.agy.sessionModelOverrides === 'object'
        ? ctx.cfg.agy.sessionModelOverrides
        : {};
    const resolveModelOv = (rawKey) => {
        const s = String(rawKey ?? '').trim();
        if (!s)
            return null;
        const cands = [s];
        if (typeof ctx.canonicalV2Key === 'function') {
            const ck = String(ctx.canonicalV2Key(s) || '').trim();
            if (ck && !cands.includes(ck))
                cands.push(ck);
        }
        const m = /^(qq|wechat):(group|private):(\d+)$/i.exec(s);
        if (m && m[1].toLowerCase() === 'qq') {
            const bare = `${m[2].toLowerCase()}:${m[3]}`;
            if (!cands.includes(bare))
                cands.push(bare);
        }
        else if (/^(group|private):(\d+)$/i.test(s)) {
            const qqk = `qq:${s.toLowerCase()}`;
            if (!cands.includes(qqk))
                cands.push(qqk);
        }
        for (const cand of cands) {
            const entry = sessionModelOverrides[cand];
            if (entry && typeof entry === 'object' && typeof entry.model === 'string' && entry.model.trim()) {
                return {
                    model: entry.model.trim(),
                    effort: typeof entry.effort === 'string' ? entry.effort.trim().toLowerCase() : '',
                };
            }
        }
        return null;
    };
    return { resolveModelOv, sessionModelOverrides, globalModelName, globalEffortName };
}
function collectCandidateGroupKeys(ctx, cachedContacts, checkSessionPermitted) {
    // 重启桥接后尚未收到新消息的白名单群与已配置单群预设的群也需在监控列表可见，方便随时原地切换档位
    const candidateGroupKeys = [];
    const normalizeAllowGroup = (raw) => {
        const s = String(raw ?? '').trim();
        if (!s || s === '*')
            return '';
        let m = /^(qq|wechat):group:(\S+)$/i.exec(s);
        if (m)
            return `${m[1].toLowerCase()}:group:${m[2]}`;
        m = /^(qq|wechat):(\d+)$/i.exec(s);
        if (m)
            return `${m[1].toLowerCase()}:group:${m[2]}`;
        m = /^group:(\S+)$/i.exec(s);
        const bareId = m ? m[1] : /^\d+$/.test(s) ? s : '';
        if (!bareId)
            return '';
        const cand = typeof ctx.canonicalV2Key === 'function'
            ? String(ctx.canonicalV2Key(`group:${bareId}`) || '').trim()
            : '';
        if (/^(?:qq|wechat):group:/i.test(cand))
            return cand;
        return `qq:group:${bareId}`;
    };
    if ((ctx.cfg?.groupAccessMode ?? ctx.cfg?.accessMode) === 'blacklist') {
        const cachedGroups = Array.isArray(cachedContacts?.groups) ? cachedContacts.groups : [];
        for (const g of cachedGroups) {
            const gid = String(g?.group_id ?? g?.id ?? '').trim();
            if (!gid)
                continue;
            const plat = g?.platform === 'wechat' ? 'wechat' : 'qq';
            const gk = `${plat}:group:${gid}`;
            if (checkSessionPermitted(gk))
                candidateGroupKeys.push(gk);
        }
    }
    else {
        for (const g of Array.isArray(ctx.cfg?.allow?.groups) ? ctx.cfg.allow.groups : []) {
            const gk = normalizeAllowGroup(g);
            if (gk)
                candidateGroupKeys.push(gk);
        }
    }
    const overridesObj = ctx.cfg.socialV2?.wake?.sessionWakeOverrides;
    if (overridesObj && typeof overridesObj === 'object') {
        for (const rawK of Object.keys(overridesObj)) {
            const ck = typeof ctx.canonicalV2Key === 'function'
                ? String(ctx.canonicalV2Key(rawK) || '').trim()
                : String(rawK || '').trim();
            if (/^(?:(?:qq|wechat):)?group:\S+$/i.test(ck))
                candidateGroupKeys.push(ck);
        }
    }
    return candidateGroupKeys;
}
function createWxMetaLookup(ctx, cachedContacts) {
    const resolveWxMeta = (rawKey) => {
        const kStr = String(rawKey || '');
        if (!kStr.startsWith('wechat:'))
            return null;
        const rec = ctx.whaleWechatAdapter?.idStore?.getBySessionKey?.(kStr) ||
            ctx.whaleWechatAdapter?.idStore?.findBySessionKey?.(kStr) ||
            null;
        if (rec) {
            return {
                displayName: String(rec.name || rec.nickname || rec.remark || '').trim(),
                rawId: String(rec.wxid || rec.rawId || '').trim(),
            };
        }
        const mKey = /^wechat:(group|private):(\S+)$/i.exec(kStr);
        if (cachedContacts && mKey) {
            const pool = mKey[1].toLowerCase() === 'group' ? cachedContacts.groups || [] : cachedContacts.friends || [];
            const hit = pool.find((it) => it?.platform === 'wechat' && String(it.group_id ?? it.user_id ?? it.id ?? '') === mKey[2]);
            if (hit) {
                return {
                    displayName: String(hit.group_name || hit.nickname || hit.card || hit.name || '').trim(),
                    rawId: String(hit.rawId || hit.wxid || '').trim(),
                };
            }
        }
        return null;
    };
    return resolveWxMeta;
}
async function getSocialV2States({ ctx, sendJson, }) {
    const list = [];
    const seenKeys = new Set();
    const nowTs = Date.now();
    const { resolveModelOv, sessionModelOverrides, globalModelName, globalEffortName } = createSessionModelLookup(ctx);
    const addSeen = (k) => {
        const s = String(k ?? '').trim();
        if (!s)
            return;
        seenKeys.add(s);
        if (typeof ctx.canonicalV2Key === 'function') {
            const ck = String(ctx.canonicalV2Key(s) || '').trim();
            if (ck)
                seenKeys.add(ck);
        }
    };
    const checkSessionPermitted = (rawKey) => {
        const m = /^(?:(qq|wechat):)?(group|private):(\S+)$/i.exec(String(rawKey ?? '').trim());
        if (!m)
            return true;
        if (typeof ctx.allowed !== 'function')
            return true;
        return Boolean(ctx.allowed(m[2].toLowerCase(), m[3], ctx.cfg, m[1] ? m[1].toLowerCase() : 'qq'));
    };
    const cachedContacts = typeof ctx.getMemContactsCached === 'function' ? await ctx.getMemContactsCached() : null;
    const resolveWxMeta = createWxMetaLookup(ctx, cachedContacts);
    for (const [key, st] of ctx.socialV2.conversations) {
        addSeen(key);
        const wakeTimes = Array.isArray(st.wakeTimes) ? st.wakeTimes : [];
        const wakesLastMinute = wakeTimes.filter((t) => nowTs - t < 60000).length;
        const wakesLastHour = wakeTimes.filter((t) => nowTs - t < 3600000).length;
        const wakeOverride = typeof ctx.resolveSessionWakeOverrideV2 === 'function' ? ctx.resolveSessionWakeOverrideV2(key) : null;
        const wxMeta = resolveWxMeta(key);
        list.push({
            key,
            ...(wxMeta?.displayName ? { displayName: wxMeta.displayName } : {}),
            ...(wxMeta?.rawId ? { rawId: wxMeta.rawId } : {}),
            isAllowed: checkSessionPermitted(key),
            wakeConfig: st.wakeConfig,
            sessionWakePreset: wakeOverride?.preset || '',
            modelOverride: resolveModelOv(key),
            unreadCount: st.unread.length,
            recentCount: st.recentMessages.length,
            lastWakeReason: st.lastWakeReason,
            lastAiReplyAt: st.lastAiReplyAt,
            noActionCount: st.wakeConfig.noActionCount || 0,
            wakesLastMinute,
            wakesLastHour,
            mutedUntil: st.mutedUntil > nowTs ? st.mutedUntil : 0,
            postMuteWaitExplicitAt: Boolean(st.postMuteWaitExplicitAt),
        });
    }
    const candidateGroupKeys = collectCandidateGroupKeys(ctx, cachedContacts, checkSessionPermitted);
    for (const gKey of candidateGroupKeys) {
        if (seenKeys.has(gKey))
            continue;
        addSeen(gKey);
        const wakeOverride = typeof ctx.resolveSessionWakeOverrideV2 === 'function' ? ctx.resolveSessionWakeOverrideV2(gKey) : null;
        const wakeConfig = typeof ctx.defaultWakeConfigV2 === 'function'
            ? ctx.defaultWakeConfigV2(gKey)
            : {
                mode: 'diving',
                triggers: {
                    atMention: true,
                    nameMention: true,
                    poke: true,
                    probability: Number(ctx.cfg.socialV2?.wake?.recommendedProbability ?? 0.05) || 0,
                },
            };
        const wxMeta = resolveWxMeta(gKey);
        list.push({
            key: gKey,
            ...(wxMeta?.displayName ? { displayName: wxMeta.displayName } : {}),
            ...(wxMeta?.rawId ? { rawId: wxMeta.rawId } : {}),
            isAllowed: checkSessionPermitted(gKey),
            wakeConfig,
            sessionWakePreset: wakeOverride?.preset || '',
            modelOverride: resolveModelOv(gKey),
            unreadCount: 0,
            recentCount: 0,
            lastWakeReason: '',
            lastAiReplyAt: 0,
            noActionCount: 0,
            wakesLastMinute: 0,
            wakesLastHour: 0,
            mutedUntil: 0,
            postMuteWaitExplicitAt: false,
            idle: true,
        });
    }
    sendJson({
        ok: true,
        accessMode: ctx.cfg?.accessMode === 'blacklist' ? 'blacklist' : 'whitelist',
        groupAccessMode: (ctx.cfg?.groupAccessMode ?? ctx.cfg?.accessMode) === 'blacklist' ? 'blacklist' : 'whitelist',
        privateAccessMode: (ctx.cfg?.privateAccessMode ?? ctx.cfg?.accessMode) === 'blacklist' ? 'blacklist' : 'whitelist',
        conversations: list,
        sessionWakeOverrides: ctx.cfg.socialV2?.wake?.sessionWakeOverrides || {},
        sessionModelOverrides,
        globalModel: {
            model: globalModelName,
            effort: globalEffortName,
        },
        limits: {
            maxWakePerMinute: Number(ctx.cfg.socialV2?.wake?.maxWakePerMinute) || 0,
            maxWakePerHour: Number(ctx.cfg.socialV2?.wake?.maxWakePerHour) || 0,
            recommendedProbability: Number(ctx.cfg.socialV2?.wake?.recommendedProbability ?? 0.05) || 0,
            lockAgentWakeOverride: ctx.cfg.socialV2?.wake?.lockAgentWakeOverride !== false,
        },
    });
    return true;
}
async function postSocialV2Wake({ readBody, sendJson, ctx, }) {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const reason = String(body.reason ?? 'admin').trim() || 'admin';
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
        return true;
    }
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    const { kind, id, platform } = target;
    const resolvedKey = target.key || key;
    if (!ctx.modeAllowed(resolvedKey, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    const st = ctx.getSocialV2State(resolvedKey);
    if (st.pendingWakeTimer) {
        clearTimeout(st.pendingWakeTimer);
        st.pendingWakeTimer = null;
    }
    st.pendingWakeFirstAt = 0;
    st.pendingWakeDeadlineAt = 0;
    st.pendingWakeImmediateDeadlineAt = 0;
    st.pendingWakeReason = null;
    st.pendingDirectSender = '';
    // 第一次唤醒必须走 bootstrap：那条 prompt 里带着「二代协议说明 + 操作者为这个会话
    // 预写的初始提示词（群环境/氛围）」。若用手动唤醒的 admin 文案顶掉它，这个会话就
    // 永远拿不到引导 —— 而 bootstrapSent 一旦置真，后续再也不会补发。
    const firstWake = !st.bootstrapSent;
    if (firstWake)
        st.bootstrapSent = true;
    const effectiveReason = firstWake ? 'bootstrap' : reason;
    ctx.saveSocialV2State();
    void Promise.resolve()
        .then(() => ctx.sendWakePromptV2(resolvedKey, effectiveReason))
        .catch((error) => {
        if (firstWake && st.bootstrapSent === true && !(Number(st.wakeConfig?.lastWakeAt) > 0)) {
            st.bootstrapSent = false;
            try {
                ctx.saveSocialV2State();
            }
            catch (cause) {
                fallbackChannel.publish('routes.social-v2-wake-and-wait:write:handleSocialV2WakeAndWaitRoutes.saveSocialV2State', cause);
            }
        }
        ctx.log(`[reserved2] 手动唤醒异常 ${resolvedKey}:`, error?.message ?? error);
    });
    ctx.log(`控制台：手动唤醒 ${resolvedKey}（${effectiveReason}${firstWake && reason !== effectiveReason ? `，首次唤醒，请求原因 ${reason} 已升级为 bootstrap` : ''}）`);
    sendJson({
        ok: true,
        key: resolvedKey,
        reason: effectiveReason,
        requestedReason: reason,
        firstWake,
    });
    return true;
}
async function getSocialV2InitialPrompt({ req, url, ctx, sendJson, readBody, }) {
    if (req.method === 'GET') {
        const key = String(url.searchParams.get('key') ?? '').trim();
        if (!key) {
            const entries = [...ctx.initialPrompts.entries()]
                .map(([entryKey, entry]) => ({
                key: entryKey,
                chars: entry.text.length,
                createdAt: entry.createdAt || 0,
                updatedAt: entry.updatedAt || 0,
                preview: entry.text.replace(/\s+/g, ' ').slice(0, 80),
            }))
                .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
            sendJson({
                ok: true,
                entries,
                maxChars: ctx.initialPromptMaxChars(),
                writable: ctx.initialPromptsWritable,
            });
            return true;
        }
        const canonical = ctx.canonicalV2Key(key);
        if (!canonical) {
            sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400);
            return true;
        }
        const entry = ctx.initialPrompts.get(canonical) ?? null;
        sendJson({
            ok: true,
            key: canonical,
            exists: !!entry,
            text: entry?.text ?? '',
            createdAt: entry?.createdAt || 0,
            updatedAt: entry?.updatedAt || 0,
            maxChars: ctx.initialPromptMaxChars(),
            writable: ctx.initialPromptsWritable,
        });
        return true;
    }
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const explicitDelete = body.delete === true;
    // 只接受 { key, text: string } 或 { key, delete: true }：
    // 缺 text 时不当作"清空"（否则一次漏字段的调用就把操作者写的内容删了）。
    if (!explicitDelete && typeof body.text !== 'string') {
        sendJson({ ok: false, error: 'text 必须是字符串（留空表示删除），或用 delete:true 显式删除' }, 400);
        return true;
    }
    const result = ctx.setInitialPrompt(key, explicitDelete ? '' : body.text);
    if (!result.ok) {
        sendJson({ ok: false, error: result.error }, result.statusCode ?? 400);
        return true;
    }
    ctx.log(`控制台：${result.deleted ? '已删除' : '已保存'}会话初始提示词 ${result.key}${result.deleted ? '' : `（${result.chars} 字符，仅首次唤醒注入）`}`);
    sendJson({
        ok: true,
        key: result.key,
        deleted: result.deleted,
        chars: result.chars,
        exists: !!result.entry,
        updatedAt: result.entry?.updatedAt || 0,
        maxChars: ctx.initialPromptMaxChars(),
    });
    return true;
}
