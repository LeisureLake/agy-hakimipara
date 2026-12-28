// Built-in, invented timeline only. No private input, live state or delivery.
import { previewProactiveTopics, UNANSWERED_TOPIC_COOLDOWN_MS, } from '../src/proactive-topic-preview.js';
import { planSocialTimeline } from '../src/bridge/burst-and-v2-sender.js';
const scope = 'qq:private:owner-fixture';
const at = Date.parse('2026-12-18T12:00:00Z');
const topicId = 'night-photography';
const input = {
    scope,
    gate: { allowWake: true },
    topics: [{ id: topicId, scope }],
    evidence: [
        { id: 'first', scope, topicId, at: at - 86400000, origin: 'user_direct', quoted: false },
        { id: 'second', scope, topicId, at: at - 1000, origin: 'user_direct', quoted: false },
    ],
    feedback: [{ scope, topicId, at, kind: 'unanswered' }],
};
const later = at + UNANSWERED_TOPIC_COOLDOWN_MS;
const group = 'qq:group:photo-fixture';
const discussion = {
    scope: group,
    gate: input.gate,
    nowMs: later,
    topics: [
        { scope: group, id: '构图', unfinished: true },
        { scope: group, id: '夜景' },
        { scope: group, id: '旧梗' },
    ],
    evidence: input.evidence.map((e) => ({ ...e, scope: group, topicId: '夜景' })),
    boundaries: [{ scope: group, topicId: '旧梗' }],
};
const drafts = {
    构图: '上次说的留白 我觉得把月亮放在右上角刚好',
    夜景: '今晚好清楚 连月亮边上的云都看得见',
};
function compare(label, changes) {
    const result = previewProactiveTopics({ ...discussion, ...changes });
    const draft = drafts[result.selected ?? ''] || '';
    return {
        label,
        ...result,
        draft,
        bubbles: draft
            ? planSocialTimeline(draft, { burstEnabled: true, maxReplyChars: 500 }).main
            : [],
    };
}
const report = {
    previewOnly: true,
    groupReplay: {
        message: '今晚拍到月亮了，上次说的构图呢？',
        comparisons: [
            compare('保留未完话题', {}),
            compare('撤销构图话题', {
                topics: discussion.topics.map((t) => ({ ...t, archived: t.id === '构图' })),
            }),
            compare('免打扰', { gate: { allowWake: false } }),
        ],
    },
    timeline: [
        { label: '刚冷场', ...previewProactiveTopics({ ...input, nowMs: at }) },
        { label: '冷却结束', ...previewProactiveTopics({ ...input, nowMs: later }) },
        {
            label: '明确要求不再提起',
            ...previewProactiveTopics({ ...input, nowMs: later, boundaries: [{ scope, topicId }] }),
        },
        {
            label: '免打扰',
            ...previewProactiveTopics({ ...input, nowMs: later, gate: { allowWake: false } }),
        },
    ],
};
console.log(JSON.stringify(report, null, 2));
