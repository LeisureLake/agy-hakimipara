import { parsePlatformKey } from '../platform-key.js';
const ROUTE_PATH_TO_MCP_TOOL = Object.freeze({
    '/api/socialV2/send-message': 'qq_send_message',
    '/api/socialV2/send-burst': 'qq_send_burst',
    '/api/send/group': 'qq_send_group_message',
    '/api/send/private': 'qq_send_private_message',
    '/api/send/reply': 'qq_reply',
    '/api/socialV2/speak': 'qq_speak',
    '/api/socialV2/send-voice': 'qq_send_voice',
    '/api/socialV2/send-generated-image': 'qq_send_generated_image',
    '/api/socialV2/codex-generate-image': 'qq_codex_generate_image',
    '/api/socialV2/extract-and-send-video': 'qq_extract_and_send_video',
    '/api/socialV2/send-bili-digest-forward': 'qq_send_bili_digest_forward',
    '/api/socialV2/send-self-image': 'qq_send_self_image',
    '/api/images/generate': 'codex_generate_image',
    '/api/socialV2/share-music': 'qq_share_music',
    '/api/socialV2/compose-music': 'qq_compose_music',
    '/api/music/agent/share': 'qq_share_music',
    '/api/ncm/agent/listen': 'music_listen',
    '/api/socialV2/reminders/add': 'qq_reminder_add',
    '/api/socialV2/reminders/delete': 'qq_reminder_delete',
    '/api/socialV2/send-poke': 'qq_send_poke',
    '/api/socialV2/collect-sticker': 'qq_collect_sticker',
    '/api/socialV2/sticker-note': 'qq_set_sticker_note',
    '/api/socialV2/sticker-remark': 'qq_set_sticker_remark',
    '/api/socialV2/react-emoji': 'qq_react_emoji',
    '/api/socialV2/recall-message': 'qq_recall_message',
    '/api/qzone/agent/action': 'qq_qzone',
    '/api/socialV2/trpg/roll': 'qq_roll_dice',
    '/api/socialV2/trpg/sheet': 'qq_trpg_sheet',
});
const WRITE_SIDE_TEXT_MCP_TOOLS = new Set([
    'qq_send_message',
    'qq_send_burst',
    'qq_reply',
    'qq_send_group_message',
    'qq_send_private_message',
]);
const ACTION_TOOL_TO_CATEGORY = new Map([
    ['qq_speak', 'voice'],
    ['qq_send_voice', 'voice'],
    ['qq_send_generated_image', 'imageSend'],
    ['qq_codex_generate_image', 'imageGen'],
    ['qq_send_self_image', 'imageGen'],
    ['qq_extract_and_send_video', 'videoExtract'],
    ['qq_send_bili_digest_forward', 'biliDigest'],
    ['codex_generate_image', 'imageGen'],
    ['qq_share_music', 'music'],
    ['qq_compose_music', 'music'],
    ['music_listen', 'music'],
    ['qq_reminder_add', 'reminder'],
    ['qq_reminder_delete', 'reminder'],
    ['qq_send_poke', 'poke'],
    ['qq_collect_sticker', 'stickerOp'],
    ['qq_set_sticker_note', 'stickerOp'],
    ['qq_set_sticker_remark', 'stickerOp'],
    ['qq_react_emoji', 'reactionOrRecall'],
    ['qq_recall_message', 'reactionOrRecall'],
    ['qq_qzone', 'qzone'],
    ['qq_roll_dice', 'trpgDice'],
    ['qq_trpg_sheet', 'trpgDice'],
]);
function normalizeMcpToolOrRoute(rawToolOrPath) {
    const s = String(rawToolOrPath || '').trim();
    if (!s)
        return '';
    if (ROUTE_PATH_TO_MCP_TOOL[s])
        return ROUTE_PATH_TO_MCP_TOOL[s];
    return s.replace(/^mcp__[^_]+__/, '');
}
function normalizeComparableSessionKey(rawKey, canonicalizeFn = null) {
    const s = String(rawKey ?? '').trim();
    if (!s)
        return '';
    if (typeof canonicalizeFn === 'function') {
        const c = canonicalizeFn(s);
        if (c)
            return String(c).trim();
    }
    const parsed = parsePlatformKey(s);
    if (!parsed)
        return s;
    const plat = parsed.platform && parsed.platform !== 'qq' ? `${parsed.platform}:` : '';
    return `${plat}${parsed.kind}:${parsed.id}`;
}
/**
 * 计算当前唤醒回合的动态只读 MCP 门控策略：
 * - `scopedReadOnlyMcp` 默认 `'auto'`：在普通群聊快速路径回合自动锁死 `qq_send_message` 等纯文本写工具，
 *   并仅按 `intentSniff` 嗅探到的真实群友意图放行画图/语音/点歌/闹钟/拍一拍/表情管理等动作工具；
 * - 主人私聊或显式 `scopedReadOnlyMcp: false` 时全量放行。
 */
export function resolveTurnReadOnlyPolicy({ isGroup = false, isOwnerSession = false, fastPathEnabled = true, preSleepWaitEnabled = false, scopedReadOnlyMcp = 'auto', allowSpontaneousVoice = false, intentSniff = null, } = {}) {
    const sniff = intentSniff ?? {};
    const allowedCategories = [];
    if (sniff.needsImageGen)
        allowedCategories.push('imageGen');
    if (sniff.needsImageGen || sniff.needsImageDelivery)
        allowedCategories.push('imageSend');
    if (sniff.needsVoice || allowSpontaneousVoice)
        allowedCategories.push('voice');
    if (sniff.needsMusic)
        allowedCategories.push('music');
    if (sniff.needsReminder)
        allowedCategories.push('reminder');
    if (sniff.needsBili)
        allowedCategories.push('bili');
    if (sniff.needsBiliDigest)
        allowedCategories.push('biliDigest');
    if (sniff.needsVideoExtract)
        allowedCategories.push('videoExtract');
    if (sniff.needsPoke)
        allowedCategories.push('poke');
    if (sniff.needsStickerOp)
        allowedCategories.push('stickerOp');
    if (sniff.needsReactionOrRecall)
        allowedCategories.push('reactionOrRecall');
    if (sniff.needsQzone)
        allowedCategories.push('qzone');
    if (sniff.needsTrpg)
        allowedCategories.push('trpgDice');
    const deliveryOnly = Boolean(!sniff.needsImageGen && sniff.needsImageDelivery);
    const imageDeliveryUserIds = Array.isArray(sniff.imageDeliveryUserIds)
        ? [...sniff.imageDeliveryUserIds]
        : [];
    if (!fastPathEnabled || preSleepWaitEnabled || scopedReadOnlyMcp === false || isOwnerSession) {
        return {
            mode: 'open',
            enforceTextReadOnly: false,
            enforceActionGate: false,
            allowedCategories,
            deliveryOnly,
            imageDeliveryUserIds,
        };
    }
    if (scopedReadOnlyMcp === true) {
        return {
            mode: 'strict_readonly',
            enforceTextReadOnly: true,
            enforceActionGate: Boolean(isGroup),
            allowedCategories,
            deliveryOnly,
            imageDeliveryUserIds,
        };
    }
    // 'auto' 默认智能模式：群聊日常闲聊锁死文本写工具，仅在异步生图/合并转发需要时放宽文本过渡通知；
    // 拍一拍（sendPoke）本身受群成员校验 + 60 秒群冷却 + 权限矩阵硬门控，在 auto 模式下默认放行以便自然回应或随手拍人。
    if (isGroup) {
        const allowTextForAsyncMedia = Boolean((!sniff.softImageGen && sniff.needsImageGen) || sniff.needsImageDelivery || sniff.needsForward);
        const autoAllowedCategories = allowedCategories.includes('poke')
            ? allowedCategories
            : [...allowedCategories, 'poke'];
        return {
            mode: 'dynamic_group_readonly',
            enforceTextReadOnly: !allowTextForAsyncMedia,
            enforceActionGate: true,
            allowedCategories: autoAllowedCategories,
            deliveryOnly,
            imageDeliveryUserIds,
        };
    }
    return {
        mode: 'private_standard',
        enforceTextReadOnly: false,
        enforceActionGate: false,
        allowedCategories,
    };
}
export function computeTurnReadOnlyLeaseMs(cfg = {}) {
    const fp = cfg?.socialV2?.fastPath || {};
    const minMs = Math.max(60_000, Number(fp.leaseMinMs) || 210_000);
    const graceMs = Math.max(10_000, Number(fp.leaseGraceMs) || 60_000);
    const turnTimeoutMs = Math.max(60_000, Number(cfg?.agy?.turnTimeoutMs) || 600_000);
    const preSleepExtraMs = cfg?.socialV2?.wake?.preSleepWaitEnabled === true
        ? Math.max(0, Number(cfg?.socialV2?.wake?.preSleepWaitMs) || 300_000)
        : 0;
    return Math.max(minMs, turnTimeoutMs + preSleepExtraMs + graceMs);
}
/**
 * 域限 MCP 访问护栏（Scoped Read-Only / Session-Locked MCP Guard）：
 * - 严格禁止跨会话读写（阻断跨群/群转私聊横向越权）；
 * - 支持静态 `scopedReadOnlyMcp === true`、`auto` 无租约默认只读兜底，或动态唤醒租约 `turnPolicy`。
 */
export function evaluateScopedMcpAccess({ boundKey = '', requestedKey = '', toolName = '', scopedReadOnlyMcp = false, turnPolicy = null, denyWritesWithoutLease = true, canonicalizeKey = null, } = {}) {
    const cleanBound = normalizeComparableSessionKey(boundKey, canonicalizeKey);
    const cleanReq = normalizeComparableSessionKey(requestedKey, canonicalizeKey);
    if (cleanBound && cleanReq && cleanBound !== cleanReq) {
        const stripDefaultQq = (k) => k.replace(/^qq:(?=(?:group|private):)/i, '');
        if (stripDefaultQq(cleanBound) !== stripDefaultQq(cleanReq)) {
            return {
                allowed: false,
                status: 403,
                code: 'scoped_mcp_cross_session_denied',
                reason: `Scoped MCP 域限拦截：当前会话仅限操作 "${boundKey}"，禁止越权访问 "${requestedKey}"`,
            };
        }
    }
    const cleanTool = normalizeMcpToolOrRoute(toolName);
    const isManagedGroup = /(?:^|:)group:/i.test(cleanBound || cleanReq);
    const autoMissingLease = scopedReadOnlyMcp === 'auto' && isManagedGroup && !turnPolicy && denyWritesWithoutLease !== false;
    const enforceTextRo = scopedReadOnlyMcp === true || autoMissingLease || Boolean(turnPolicy?.enforceTextReadOnly);
    if (enforceTextRo && WRITE_SIDE_TEXT_MCP_TOOLS.has(cleanTool)) {
        return {
            allowed: false,
            status: 403,
            code: 'scoped_mcp_readonly_enforced',
            reason: `当前群聊已启用零写工具安全省流模式：请勿调用 ${cleanTool}，直接在回复末尾输出 <cat-reply seq="...">回复内容</cat-reply>（或潜水 <cat-silent seq="..."/>；需查旧账输出 <lookup type="memory|history" query="..."/>）由宿主安全代发`,
        };
    }
    if ((turnPolicy?.enforceActionGate || autoMissingLease) && ACTION_TOOL_TO_CATEGORY.has(cleanTool)) {
        const cat = ACTION_TOOL_TO_CATEGORY.get(cleanTool);
        const allowedList = Array.isArray(turnPolicy?.allowedCategories) ? turnPolicy.allowedCategories : [];
        const allowed = allowedList.includes(cat) || (cat === 'imageSend' && allowedList.includes('imageGen'));
        if (!allowed) {
            return {
                allowed: false,
                status: 403,
                code: 'scoped_mcp_intent_locked',
                reason: `当前回合未检测到群友请求「${cat}」相关动作，已按最小权限原则锁定 ${cleanTool}；请直接通过 <cat-reply> 或 <cat-silent/> 收尾`,
            };
        }
    }
    return { allowed: true, status: 200, code: 'ok', reason: '' };
}
