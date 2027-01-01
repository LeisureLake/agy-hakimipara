/**
 * 群聊战绩深度洞察纯算法模块 (src/v5/group-recap-insights.js)
 * 0-Token 提炼本群公开消息中的：
 * - hotTopics：热聊爆发段话题聚簇（标题、关键词、人数、条数、代表摘要、时段）
 * - goldenQuotes：引发群友爆笑/共鸣的「群聊圣经」名场面金句
 * - topPairs：高频互相接话的「最佳捧哏搭档」
 */
const STOP_WORDS = new Set([
    '这个', '那个', '什么', '怎么', '为什么', '可以', '不是', '就是', '还是', '但是', '因为', '所以',
    '如果', '已经', '现在', '时候', '东西', '一下', '一个', '没有', '感觉', '觉得', '应该', '知道',
    '真的', '确实', '哈哈', '哈哈哈', '哈哈哈哈', '不过', '然后', '可能', '比较', '自己', '我们', '你们',
    '他们', '大家', '今天', '明天', '昨天', '晚上', '早上', '中午', '直接', '出来', '进去', '起来', '一点',
    '有点', '这么', '那么', '怎么说', '看看', '图片', '语音', '表情', '视频', '转发', '消息', '回复',
    '哈哈哈哈哈', '笑死', '确实是', '不会吧', '好像', '其实', '之前', '之后', '一般', '地方', '问题',
]);
const REACTION_RE = /(?:哈哈|笑死|笑麻|绷不住|确实|离谱|逆天|牛逼|牛哇|好活|真实|典中典|\+1|666|草+|nb|太典|绝了|神回)/i;
const SENSITIVE_RE = /(?:\b1[3-9]\d{9}\b|\b\d{15,18}[Xx]?\b|https?:\/\/|sk-[A-Za-z0-9]{10,})/i;
function sanitizeLine(raw, maxLen) {
    return String(raw ?? '')
        .replace(/\[CQ:[^\]]+\]/g, ' ')
        .replace(/https?:\/\/\S+/gi, ' ')
        .replace(/[\r\n\t\[\]<>]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}
function tokenizeLine(text) {
    const out = [];
    const seen = new Set();
    for (const rawTok of text.match(/[\u4e00-\u9fa5]{2,5}|[A-Za-z][A-Za-z0-9_-]{2,12}/g) ?? []) {
        const tok = rawTok.length <= 5 ? rawTok : rawTok.toLowerCase();
        if (STOP_WORDS.has(tok) || seen.has(tok))
            continue;
        seen.add(tok);
        out.push(tok);
    }
    return out;
}
function formatBjTimeTag(ms) {
    const d = new Date(ms + 28_800_000);
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const hh = String(d.getUTCHours()).padStart(2, '0');
    return `${mm}/${dd} ${hh}:00`;
}
function splitIntoBursts(events) {
    const bursts = [];
    let cur = [];
    for (const ev of events) {
        const prev = cur[cur.length - 1];
        if (prev && ev.createdAt - prev.createdAt > 15 * 60_000) {
            if (cur.length >= 8)
                bursts.push(cur);
            cur = [ev];
        }
        else {
            cur.push(ev);
        }
    }
    if (cur.length >= 8)
        bursts.push(cur);
    return bursts;
}
function summarizeBurst(burst, publicTerms) {
    const members = new Set();
    const freq = new Map();
    for (const ev of burst) {
        if (ev.name)
            members.add(ev.name);
        for (const tok of tokenizeLine(ev.text)) {
            if (publicTerms.has(tok))
                freq.set(tok, (freq.get(tok) ?? 0) + 1);
        }
    }
    if (members.size < 2)
        return null;
    const keywords = [...freq.entries()]
        .filter(([, c]) => c >= 2)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 3)
        .map(([w]) => w);
    if (!keywords.length)
        return null;
    const sampleEv = burst.find((ev) => ev.approved && ev.text.length >= 8 && ev.text.length <= 46 && !ev.text.startsWith('/') &&
        !SENSITIVE_RE.test(ev.text) && keywords.some((k) => ev.text.includes(k)));
    const sample = sampleEv ? `${sampleEv.name}：${sampleEv.text.slice(0, 42)}` : `${keywords.join(' / ')} 引发热议`;
    return {
        title: keywords.join(' · '),
        keywords,
        msgCount: burst.length,
        participants: members.size,
        sample,
        timeTag: formatBjTimeTag(burst[0].createdAt),
    };
}
function extractHotTopics(events, publicTerms) {
    const candidates = splitIntoBursts(events)
        .map(burst => summarizeBurst(burst, publicTerms))
        .filter((x) => Boolean(x))
        .sort((a, b) => (b.participants * 4 + b.msgCount) - (a.participants * 4 + a.msgCount));
    const picked = [];
    const usedLead = new Set();
    for (const c of candidates) {
        const lead = c.keywords[0] ?? '';
        if (lead && usedLead.has(lead))
            continue;
        if (lead)
            usedLead.add(lead);
        picked.push(c);
        if (picked.length >= 5)
            break;
    }
    return picked;
}
function countReactionsAfter(events, idx) {
    const base = events[idx];
    const reactors = new Set();
    const end = Math.min(events.length, idx + 6);
    for (let j = idx + 1; j < end; j++) {
        const next = events[j];
        if (next.createdAt - base.createdAt > 90_000)
            break;
        if (next.name !== base.name && REACTION_RE.test(next.text))
            reactors.add(next.name);
    }
    return reactors.size;
}
function extractGoldenQuotes(events) {
    const candidates = [];
    for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        const okText = ev.text.length >= 6 && ev.text.length <= 44 && !ev.text.startsWith('/') && !SENSITIVE_RE.test(ev.text);
        if (!ev.approved || !okText || REACTION_RE.test(ev.text))
            continue;
        const reactions = countReactionsAfter(events, i);
        if (reactions >= 2)
            candidates.push({ quote: ev.text, speaker: ev.name, reactions });
    }
    candidates.sort((a, b) => b.reactions - a.reactions || b.quote.length - a.quote.length);
    const picked = [];
    const seen = new Set();
    for (const c of candidates) {
        if (seen.has(c.quote))
            continue;
        seen.add(c.quote);
        picked.push(c);
        if (picked.length >= 4)
            break;
    }
    return picked;
}
function extractTopPairs(events) {
    const pairCount = new Map();
    for (let i = 1; i < events.length; i++) {
        const prev = events[i - 1];
        const cur = events[i];
        if (!prev.name || !cur.name || prev.name === cur.name)
            continue;
        if (cur.createdAt - prev.createdAt > 120_000)
            continue;
        const [a, b] = prev.name < cur.name ? [prev.name, cur.name] : [cur.name, prev.name];
        const key = `${a}\u0000${b}`;
        const item = pairCount.get(key) ?? { a, b, count: 0 };
        item.count++;
        pairCount.set(key, item);
    }
    return [...pairCount.values()].filter((p) => p.count >= 4).sort((x, y) => y.count - x.count).slice(0, 3);
}
export function extractGroupInsights(rawRows, publicTerms = new Set()) {
    const events = [];
    for (const r of rawRows) {
        const text = sanitizeLine(r.text, 64);
        const createdAt = Number(r.created_at) || 0;
        if (!text || !createdAt)
            continue;
        // A sanitized or truncated private message must not become a public quotation.
        const approved = r.text === text && publicTerms.has(text);
        const name = SENSITIVE_RE.test(String(r.name)) ? '' : sanitizeLine(r.name, 20);
        events.push({ name: name || '匿名群友', text, createdAt, approved });
    }
    events.sort((a, b) => a.createdAt - b.createdAt);
    return {
        hotTopics: extractHotTopics(events, publicTerms),
        goldenQuotes: extractGoldenQuotes(events),
        topPairs: extractTopPairs(events),
    };
}
