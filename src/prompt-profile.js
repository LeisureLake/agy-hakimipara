/**
 * 强模型按需召回与薄壳出厂守则模式 (src/prompt-profile.js)
 *
 * 三档唤醒提示词模式：
 * - standard  : 默认完整模式（保持既有全套引导与轮换黑话，兼容中小模型与既有回放基线）
 * - on_demand : 强模型按需召回（纯闲聊 0 注入画图/B站/鱼缸/表情包长攻略；黑话仅注入当前消息命中词；小本本/手账仅留相关项）
 * - thin_shell: 强模型薄壳模式（在按需召回基础上撤除多档隔几分钟换语气教条与反复“别干嘛”叮嘱，仅保留角色卡与核心发消息/查资料协议）
 */
export const PROMPT_PROFILES = Object.freeze(['standard', 'on_demand', 'thin_shell']);
export function normalizePromptProfile(raw, fallback = 'standard') {
    const s = String(raw ?? '')
        .trim()
        .toLowerCase()
        .replace(/-/g, '_');
    if (PROMPT_PROFILES.includes(s))
        return s;
    return PROMPT_PROFILES.includes(fallback) ? fallback : 'standard';
}
export function isOnDemandPromptProfile(profile) {
    const p = normalizePromptProfile(profile);
    return p === 'on_demand' || p === 'thin_shell';
}
export function isThinShellPromptProfile(profile) {
    return normalizePromptProfile(profile) === 'thin_shell';
}
export function resolvePromptProfileFromConfig(cfg) {
    return normalizePromptProfile(cfg?.socialV2?.wake?.promptProfile ?? cfg?.socialV2?.promptProfile, 'standard');
}
const STOP_BIGRAMS = new Set([
    '的是',
    '是的',
    '了的',
    '我是',
    '你是',
    '他是',
    '她是',
    '我们',
    '你们',
    '他们',
    '这个',
    '那个',
    '什么',
    '怎么',
    '可以',
    '不要',
    '不能',
    '没有',
    '就是',
    '不是',
    '一个',
    '一下',
    '现在',
    '今天',
    '刚才',
    '如果',
    '因为',
    '所以',
    '或者',
    '需要',
    '调用',
    '工具',
    '说明',
    '当前',
    '消息',
    '回复',
    '会话',
    '群友',
    '群聊',
    '私聊',
]);
export function extractRelevanceTokens(text = '') {
    const raw = String(text || '').toLowerCase();
    const out = new Set();
    if (!raw.trim())
        return out;
    const asciiMatches = raw.match(/[a-z0-9_]{2,24}/g) || [];
    for (const w of asciiMatches) {
        if (!/^\d+$/.test(w))
            out.add(w);
    }
    const cjkRuns = raw.match(/[\u4e00-\u9fff]{2,}/g) || [];
    for (const run of cjkRuns) {
        if (run.length <= 4 && !STOP_BIGRAMS.has(run))
            out.add(run);
        for (let i = 0; i < run.length - 1; i += 1) {
            const bg = run.slice(i, i + 2);
            if (!STOP_BIGRAMS.has(bg))
                out.add(bg);
        }
    }
    return out;
}
export function hasQueryRelevanceOverlap(candidateText = '', queryText = '') {
    const c = String(candidateText || '').trim();
    const q = String(queryText || '').trim();
    if (!c || !q)
        return false;
    const qToks = extractRelevanceTokens(q);
    if (!qToks.size)
        return false;
    const cToks = extractRelevanceTokens(c);
    for (const t of cToks) {
        if (qToks.has(t))
            return true;
    }
    return false;
}
const AQUARIUM_HINT_RE = /鱼缸|养鱼|水族|小鱼|喂鱼|换水|钓鱼|鱼食|海岛|鱼苗|aquarium|fish/i;
/**
 * 按需过滤外部扩展插件在 onBeforeWake 塞入的长说明书（如鱼缸岛长说明等）：
 * - 短实时事件提示（<= 140 字）或 bootstrap 首轮直接放行；
 * - 长背景说明书（> 140 字）仅在当前聊天消息命中其主题词/标题词时才注入，纯闲聊 0 注入。
 */
export function filterExtensionExtraPromptOnDemand(extPromptText = '', queryText = '', { wakeReason = '' } = {}) {
    const raw = String(extPromptText || '').trim();
    if (!raw)
        return '';
    if (wakeReason === 'bootstrap')
        return raw;
    const isManualHeader = /【[^】]*(?:说明|攻略|指南|手册|工坊|玩法|规则)[^】]*】/.test(raw);
    if (raw.length <= 55 && !AQUARIUM_HINT_RE.test(raw) && !isManualHeader)
        return raw;
    const q = String(queryText || '').trim();
    if (!q)
        return '';
    const paragraphs = raw.split(/\n{2,}/);
    const kept = [];
    for (const blk of paragraphs) {
        const b = blk.trim();
        if (!b)
            continue;
        if (AQUARIUM_HINT_RE.test(b) && !AQUARIUM_HINT_RE.test(q)) {
            continue;
        }
        const blkManual = /【[^】]*(?:说明|攻略|指南|手册|工坊|玩法|规则)[^】]*】/.test(b);
        if (b.length <= 55 && !blkManual) {
            kept.push(b);
            continue;
        }
        const headerMatch = b.match(/【([^】]{2,24})】/) || b.match(/^#+\s*([^\n]{2,24})/);
        const anchorSource = headerMatch
            ? headerMatch[1].replace(/(?:长?说明|攻略|指南|手册|规则)/g, '')
            : b.slice(0, 120);
        if (hasQueryRelevanceOverlap(anchorSource, q) || hasQueryRelevanceOverlap(b.slice(0, 260), q)) {
            kept.push(b);
        }
    }
    return kept.join('\n\n').trim();
}
/**
 * 薄壳模式极简发消息与查资料协议（撤掉冗长禁令说教，仅保留核心收尾标签与查资料规矩）。
 */
export function buildThinShellProtocolBlock({ fastTagEnabled = true, enforceTextReadOnly = false, stickerAllowed = false, hasNativeSearchWeb = true, preSleepEnabled = false, preSleepLine = '', } = {}) {
    if (preSleepEnabled && preSleepLine)
        return preSleepLine;
    const stickerAttr = stickerAllowed ? ' sticker="可选表情ID"' : '';
    const lookupTypes = hasNativeSearchWeb ? 'memory|history|slang' : 'memory|history|slang|web';
    const webNote = hasNativeSearchWeb ? '（疑似梗调 search_web 搜整句+梗）' : '';
    if (fastTagEnabled && enforceTextReadOnly) {
        return `【发消息规矩】发言输出 \`<cat-reply seq="快照readThroughSeq"${stickerAttr} reply="可选引用messageId">内容（多条用 || 分隔）</cat-reply>\`；潜水不回输出 \`<cat-silent seq="快照readThroughSeq"/>\`；查记忆/旧账/黑话输出 \`<lookup type="${lookupTypes}" query="关键词"/>\`${webNote}。\n\n`;
    }
    if (fastTagEnabled) {
        return `【发消息规矩】普通发言直接输出 \`<cat-reply seq="快照readThroughSeq"${stickerAttr} reply="可选引用messageId">内容（多条用 || 分隔）</cat-reply>\`，不回输出 \`<cat-silent seq="快照readThroughSeq"/>\`；查旧账/黑话输出 \`<lookup type="${lookupTypes}" query="关键词"/>\`${webNote}；若已调用 \`qq_send_message(throughSeq)\` 或 \`qq_mark_read(throughSeq)\` 则直接结束。\n\n`;
    }
    return '【发消息规矩】发言调用 `qq_send_message` 并传 `throughSeq`（取快照 `readThroughSeq`）；不回调用 `qq_mark_read(throughSeq)` 结束。\n\n';
}
