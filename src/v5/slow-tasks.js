import { parentPort } from 'node:worker_threads';
const BOT_SPECULATION_RE = /(?:我猜你|本喵猜|本猫猜|瞎猜|八成是|肯定是因|多半在|口胡|傲娇|喵呜~|哼，才不是)/i;
function bigramsOf(str) {
    const s = String(str || '')
        .toLowerCase()
        .replace(/\s+/g, '');
    const set = new Set();
    if (s.length < 2) {
        if (s)
            set.add(s);
        return set;
    }
    for (let i = 0; i < s.length - 1; i += 1) {
        set.add(s.slice(i, i + 2));
    }
    return set;
}
function jaccard(a, b) {
    const sa = bigramsOf(a);
    const sb = bigramsOf(b);
    if (!sa.size || !sb.size)
        return 0;
    let inter = 0;
    for (const x of sa)
        if (sb.has(x))
            inter += 1;
    return inter / (sa.size + sb.size - inter);
}
function filterFirewallEvents(events = []) {
    const out = [];
    let strippedSelfSpeculation = 0;
    let taggedSelfQuestions = 0;
    for (const ev of Array.isArray(events) ? events : []) {
        if (!ev || typeof ev !== 'object')
            continue;
        const isSelf = Boolean(ev.isSelf || ev.is_self === 1);
        const text = String(ev.text || ev.plain || '').trim();
        if (!text)
            continue;
        if (!isSelf) {
            out.push({ ...ev, isSelf: false, text });
            continue;
        }
        // 防反馈防火墙：剔除 Bot 自身的臆测/傲娇吐槽，仅保留简短提问作上下文对齐且打上只读禁止提炼标签
        if (BOT_SPECULATION_RE.test(text) || (!/[?？]/.test(text) && text.length > 40)) {
            strippedSelfSpeculation += 1;
            continue;
        }
        if (/[?？]/.test(text)) {
            taggedSelfQuestions += 1;
            out.push({
                ...ev,
                isSelf: true,
                firewallReadOnlyContext: true,
                text: '[Bot提问上下文-禁止作为群友既定事实提炼] ' + text.slice(0, 60),
            });
        }
        else {
            strippedSelfSpeculation += 1;
        }
    }
    return { events: out, strippedSelfSpeculation, taggedSelfQuestions };
}
function clusterDuplicateFacts(facts = [], threshold = 0.78) {
    const sorted = [...(Array.isArray(facts) ? facts : [])];
    const kept = [];
    const mergedPairs = [];
    for (const item of sorted) {
        if (!item || Number(item.no_inject) === 1) {
            kept.push(item);
            continue;
        }
        const dup = kept.find((k) => (k.visibility || 'public') === (item.visibility || 'public') &&
            String(k.owner_uid || '').trim() === String(item.owner_uid || '').trim() &&
            jaccard(k.content, item.content) >= threshold);
        if (dup) {
            mergedPairs.push({ keepId: dup.id, dropId: item.id, hits: Number(item.hits) || 1 });
        }
        else {
            kept.push(item);
        }
    }
    return { keptCount: kept.length, mergedPairs };
}
parentPort?.on('message', (msg) => {
    const { id, op, payload } = msg || {};
    try {
        if (op === 'json_stringify') {
            const text = JSON.stringify(payload.data, null, payload.pretty === false ? 0 : 2) + '\n';
            parentPort.postMessage({ id, ok: true, result: text });
        }
        else if (op === 'anti_feedback_sanitize') {
            parentPort.postMessage({ id, ok: true, result: filterFirewallEvents(payload?.events) });
        }
        else if (op === 'cluster_duplicate_facts') {
            parentPort.postMessage({
                id,
                ok: true,
                result: clusterDuplicateFacts(payload?.facts, payload?.threshold ?? 0.78),
            });
        }
        else {
            parentPort.postMessage({ id, ok: false, error: 'Unknown worker op: ' + String(op) });
        }
    }
    catch (err) {
        parentPort.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
});
