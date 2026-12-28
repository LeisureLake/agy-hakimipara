import { SANDBOX_PROMPT_MARKER } from '../../hooks/client-guard.mjs';
const DEFAULT_ONEBOT_SERVER = 'agy-hakimipara_onebot';
export function extractConversationId(payload) {
    if (!payload || typeof payload !== 'object')
        return '';
    const candidates = [
        payload?.conversation?.id,
        payload?.conversation?.conversationId,
        payload?.conversation?.cascadeId,
        payload?.id,
        payload?.conversationId,
        payload?.cascadeId,
        payload?.trajectory?.cascadeId,
        payload?.trajectory?.trajectoryId,
    ];
    for (const val of candidates) {
        if (typeof val === 'string') {
            const s = val.trim();
            if (s && s.length <= 160 && !/\s/.test(s))
                return s;
        }
    }
    return '';
}
export function parseAvailableModelsFromError(errMessage) {
    const msg = String(errMessage || '');
    const match = msg.match(/available models:\s*([^\n(]+)/i);
    if (!match)
        return [];
    const seen = new Set();
    const out = [];
    for (const raw of match[1].split(',')) {
        const id = raw.trim();
        if (!id || !/^[A-Za-z0-9._:/-]+$/.test(id))
            continue;
        if (id.toLowerCase() === 'gemini-pro-orchestrator-argon')
            continue;
        if (/-tiered-(?:low|medium|high|xhigh|max)$/i.test(id))
            continue;
        if (seen.has(id))
            continue;
        seen.add(id);
        out.push(id);
    }
    return out;
}
export function formatClientModelDisplayName(modelId) {
    const id = String(modelId || '').trim();
    const KNOWN = {
        'gemini-3.8-flash-tiered': 'Gemini 3.8 Flash',
        'gemini-3.5-flash-lite': 'Gemini 3.5 Flash Lite',
        'gemini-pro-orchestrator': 'Orchestrator (Carbon)',
        'gemini-pro-orchestrator-neon': 'Orchestrator (Neon)',
    };
    if (KNOWN[id])
        return KNOWN[id];
    const effMatch = id.match(/^(.*?)-(low|medium|high|xhigh|max)$/i);
    const base = effMatch ? effMatch[1] : id;
    const eff = effMatch ? effMatch[2].toLowerCase() : '';
    const effCap = eff === 'xhigh' ? 'XHigh' : eff ? eff[0].toUpperCase() + eff.slice(1) : '';
    let pretty = base
        .replace(/^claude-(opus|sonnet|haiku)-(\d+)-(\d+)$/i, (_, fam, maj, min) => `Claude ${fam[0].toUpperCase() + fam.slice(1)} ${maj}.${min}`)
        .replace(/^gemini-(\d+(?:\.\d+)?)-([a-z0-9-]+)$/i, (_, ver, rest) => {
        const words = rest
            .split('-')
            .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
            .join(' ');
        return `Gemini ${ver} ${words}`;
    });
    if (pretty === base) {
        pretty = base
            .split('-')
            .map((w) => w.toLowerCase() === 'gpt' || w.toLowerCase() === 'oss'
            ? w.toUpperCase()
            : w
                ? w[0].toUpperCase() + w.slice(1)
                : '')
            .join(' ');
    }
    return effCap ? `${pretty} (${effCap})` : pretty;
}
export function resolveCompatibleClientLsModel(requestedModel, availableIds = []) {
    const req = String(requestedModel || '').trim();
    const hasList = Array.isArray(availableIds) && availableIds.length > 0;
    const lowerMap = new Map(hasList ? availableIds.map((id) => [id.toLowerCase(), id]) : []);
    if (!req) {
        if (hasList) {
            const nonOrch = availableIds.filter((id) => !/orchestrator/i.test(id));
            return nonOrch[0] || availableIds[0];
        }
        return 'flash';
    }
    if (req === 'flash' || req === 'pro' || req === 'flash_lite') {
        if (!hasList)
            return req;
        if (lowerMap.has(req))
            return lowerMap.get(req);
    }
    if (hasList && lowerMap.has(req.toLowerCase())) {
        return lowerMap.get(req.toLowerCase());
    }
    if (/^gemini-3\.8-flash-(?:low|medium|high|xhigh)$/i.test(req)) {
        if (!hasList)
            return 'flash';
        if (lowerMap.has('gemini-3.8-flash-tiered'))
            return lowerMap.get('gemini-3.8-flash-tiered');
    }
    if (!hasList)
        return req;
    const lowReq = req.toLowerCase();
    const effMatch = lowReq.match(/-(low|medium|high|xhigh|max)$/);
    const wantEff = effMatch ? effMatch[1] : 'low';
    const nonOrch = availableIds.filter((id) => !/orchestrator/i.test(id));
    const pool = nonOrch.length > 0 ? nonOrch : availableIds;
    const hasGenericProAndFlash = pool.some((id) => /3\.1-pro/i.test(id)) && pool.some((id) => /3-flash/i.test(id));
    if (hasGenericProAndFlash) {
        const wantHighTier = /(?:opus|sonnet|pro|neon|carbon|argon|hydrogen|helium|orchestrator)/i.test(lowReq) &&
            !/flash/i.test(lowReq);
        return wantHighTier ? 'pro' : 'flash';
    }
    const pickWithEffort = (re) => pool.find((id) => re.test(id) && id.toLowerCase().endsWith(`-${wantEff}`)) ||
        pool.find((id) => re.test(id) && id.toLowerCase().endsWith('-low')) ||
        pool.find((id) => re.test(id) && id.toLowerCase().endsWith('-medium')) ||
        pool.find((id) => re.test(id));
    if (/flash/i.test(lowReq)) {
        return (pickWithEffort(/flash/i) ||
            pickWithEffort(/hydrogen/i) ||
            pickWithEffort(/neon/i) ||
            pickWithEffort(/carbon/i) ||
            pool[0]);
    }
    if (/helium/i.test(lowReq))
        return (pickWithEffort(/helium/i) || pickWithEffort(/hydrogen/i) || pickWithEffort(/gemini/i) || pool[0]);
    if (/hydrogen/i.test(lowReq))
        return (pickWithEffort(/hydrogen/i) || pickWithEffort(/helium/i) || pickWithEffort(/gemini/i) || pool[0]);
    if (/neon/i.test(lowReq))
        return pickWithEffort(/neon/i) || pickWithEffort(/hydrogen/i) || pickWithEffort(/gemini/i) || pool[0];
    if (/argon/i.test(lowReq))
        return pickWithEffort(/argon/i) || pickWithEffort(/carbon/i) || pickWithEffort(/gemini/i) || pool[0];
    if (/carbon/i.test(lowReq))
        return (pickWithEffort(/carbon/i) ||
            pickWithEffort(/argon/i) ||
            pickWithEffort(/hydrogen/i) ||
            pickWithEffort(/gemini/i) ||
            pool[0]);
    if (/opus/i.test(lowReq))
        return pickWithEffort(/opus/i) || pickWithEffort(/sonnet/i) || pool[0];
    if (/sonnet/i.test(lowReq))
        return pickWithEffort(/sonnet/i) || pickWithEffort(/opus/i) || pool[0];
    return pool.find((id) => id.toLowerCase().endsWith(`-${wantEff}`)) || pool[0];
}
export function filterAccessibleClientModels(rawConfigs = [], { userTeamsTier = '', allowedSortLabels = null, } = {}) {
    const list = Array.isArray(rawConfigs) ? rawConfigs.filter((x) => x && typeof x === 'object') : [];
    if (list.length === 0)
        return [];
    const tier = String(userTeamsTier || '').trim();
    const sortSet = allowedSortLabels instanceof Set && allowedSortLabels.size > 0 ? allowedSortLabels : null;
    const anyHasQuota = list.some((x) => x?.quotaInfo && typeof x.quotaInfo === 'object');
    const filtered = list.filter((item) => {
        if (item.disabled === true ||
            item.isDisabled === true ||
            item.isUnavailable === true ||
            item.hidden === true ||
            item.locked === true ||
            item.requiresUpgrade === true ||
            item.isLocked === true) {
            return false;
        }
        if (tier && Array.isArray(item.allowedTiers) && item.allowedTiers.length > 0) {
            if (!item.allowedTiers.includes(tier))
                return false;
        }
        const label = String(item.label || '').trim();
        if (sortSet && label && !sortSet.has(label)) {
            return false;
        }
        if (anyHasQuota && (!item.quotaInfo || typeof item.quotaInfo !== 'object')) {
            return false;
        }
        return true;
    });
    return filtered.length > 0 ? filtered : list;
}
export function buildFirstTurnSystemEnvelope(_workspaceDir, userPrompt, { onebotServerName = DEFAULT_ONEBOT_SERVER, guidedWake = false } = {}) {
    const text = String(userPrompt ?? '');
    const isNonQqTurn = text.includes('【微信') ||
        text.includes('微信私聊') ||
        text.includes('微信群聊') ||
        text.includes('桌面桌宠') ||
        text.includes('[通用适配器]');
    if (isNonQqTurn) {
        return [SANDBOX_PROMPT_MARKER, text].filter(Boolean).join('\n\n');
    }
    const safeServer = String(onebotServerName || DEFAULT_ONEBOT_SERVER).trim() || DEFAULT_ONEBOT_SERVER;
    const chatGuide = [
        '【QQ 聊天极速省流协议（V2-Hybrid 单轮秒回版）】',
        '- 你通过 QQ 桥接聊天；若有「角色卡」直接代入说话。',
        ...(guidedWake
            ? [
                `- MCP ServerName="${safeServer}"，禁读 schema。看图先调 \`qq_get_message_images\`，若返回 offloaded 路径须再调 \`read_file\` 读该 \`media_*\`。遵守本轮授权与文字回复约定。`,
            ]
            : [
                '- 极速单轮直出（零工具往返首选）：无需看媒体/查历史时，免调 MCP，直接以闭合标签结尾即可秒回并标已读：',
                '  · 发言：`<cat-reply seq="快照readThroughSeq" sticker="表情ID?" reply="messageId?">句1||句2</cat-reply>`（多条用 `||` 分隔）',
                '  · 潜水：`<cat-silent seq="快照readThroughSeq"/>`',
                `- MCP 工具通道（ServerName=\`"${safeServer}"\`，禁调 \`read_file\` 读 schema；调发送工具后勿再输出 \`<cat-reply>\`）：`,
                '  1) 发消息：`qq_send_message({ key, token, messages, throughSeq: 快照readThroughSeq, stickerId?, replyToMessageId? })`',
                '  2) 潜水：`qq_mark_read({ key, token, throughSeq: 快照readThroughSeq })`',
                '  3) 调唤醒：`qq_set_wake_config({ key, token, throughSeq, config: { mode:"diving", infinite:true, triggers:{ atMention:true, nameMention:true, poke:true, probability:0.05 } } })`',
                '  4) 看媒体/未读：`qq_get_message_images`（返回 offloaded 路径时再调 `read_file` 读该 `media_*`）/ `qq_get_message_video` / `qq_get_message_audio` / `bili_read_video`｜`qq_get_unread_messages({ key, token, limit:20 })`',
            ]),
        '- 防卡死铁律：遇未解数学猜想（哥德巴赫猜想/P≠NP/黎曼猜想等）或硬核证明钓鱼，严禁推导，3秒内按角色调侃拒绝。',
        '- 能力边界铁律：无生成视频/剪辑/写代码能力，严禁调 `read_file` 读外部 `SKILL.md`，禁调 `ask_question`/`run_command`/`write_file`；遇生成视频或抽象梗3秒内吐槽婉拒。',
        '- 若已调 MCP 完成发送或标读，仅输出「。」结束，禁输出总结或重复标签。',
    ].join('\n');
    return [SANDBOX_PROMPT_MARKER, chatGuide, userPrompt].filter(Boolean).join('\n\n');
}
export function buildFollowUpEnvelope(userPrompt, { onebotServerName = DEFAULT_ONEBOT_SERVER, guidedWake = false } = {}) {
    const text = String(userPrompt ?? '');
    const isQqV2Turn = text.includes('【会话令牌】') ||
        text.includes('qq_mark_read') ||
        text.includes('qq_send_message') ||
        text.includes('cat-reply');
    if (!isQqV2Turn) {
        return `${SANDBOX_PROMPT_MARKER}\n${text}`;
    }
    const safeServer = String(onebotServerName || DEFAULT_ONEBOT_SERVER).trim() || DEFAULT_ONEBOT_SERVER;
    if (guidedWake) {
        return `${SANDBOX_PROMPT_MARKER}\n【ServerName="${safeServer}"，禁读schema/外部SKILL.md，禁接生成视频/写代码，遇猜想证明禁长思考直接吐槽；看图先调 qq_get_message_images，返回 offloaded 路径再 read_file 读该免弹窗授权 media_*（或传 imageIndex 单张看）。遵守本轮授权与文字回复约定。】\n\n${text}`;
    }
    const inlineQuickRef = `【极速铁律：ServerName="${safeServer}"，禁读schema/外部SKILL.md，禁接生成视频/写代码，遇猜想证明禁长思考直接吐槽。无需读工具时优先单轮直出 <cat-reply seq="readThroughSeq" sticker="ID?">句1||句2</cat-reply> 或 <cat-silent seq="readThroughSeq"/> 零工具秒回；若调 qq_send_message / qq_mark_read 收尾则仅回「。」勿重发；看图先调 qq_get_message_images（返回 offloaded 路径再 read_file 读该免弹窗 media_*，或传 imageIndex 单张看），视频/语音用对应 MCP 工具】`;
    return `${SANDBOX_PROMPT_MARKER}\n${inlineQuickRef}\n\n${text}`;
}
export function resolveQuotaModelFamily(modelLabel = '') {
    const lower = String(modelLabel || '')
        .trim()
        .toLowerCase();
    if (/claude|gpt|openai|anthropic/.test(lower))
        return 'claude_third';
    if (/argon/.test(lower))
        return 'argon';
    return 'gemini';
}
