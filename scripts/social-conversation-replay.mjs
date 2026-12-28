#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planSocialTimeline } from '../src/bridge/burst-and-v2-sender.js';
const rank = Object.freeze({ direct: 0, current: 1, callback: 2, proactive: 3 });
const fixtureUrl = new URL('./fixtures/social-conversation-replay.json', import.meta.url);
const reasonLabels = Object.freeze({
    selected: '入选',
    higher_priority: '先答本轮优先话题',
    explicit_boundary: '尊重明确拒绝',
    cooldown: '暂缓，未到冷却时间',
    no_fixture_evidence: '未确认关联，不当作已学会的习惯',
    no_eligible_topic: '无合适话题，保持安静',
});
export function replaySocialCase({ id, scope, steps }) {
    if (!scope || !Array.isArray(steps))
        throw new TypeError('Invalid replay fixture');
    return {
        id,
        scope,
        steps: steps.map(({ at, topics, boundary = [], cooldownUntil = null, draft = null }) => {
            const now = Date.parse(at);
            if (!Number.isFinite(now))
                throw new TypeError('Invalid replay fixture time');
            const cooldown = cooldownUntil === null ? null : Date.parse(cooldownUntil);
            if (cooldownUntil !== null && !Number.isFinite(cooldown))
                throw new TypeError('Invalid cooldown');
            // Filter before scoring or serializing: not even IDs from another scope escape.
            const candidates = topics
                .filter((topic) => topic.scope === scope)
                .map((topic) => {
                if (!Object.hasOwn(rank, topic.kind))
                    throw new TypeError('Invalid replay fixture topic kind');
                const reason = boundary.includes(topic.id)
                    ? 'explicit_boundary'
                    : topic.kind === 'proactive' && cooldown !== null && now < cooldown
                        ? 'cooldown'
                        : topic.kind === 'callback' && topic.fixtureEvidence !== true
                            ? 'no_fixture_evidence'
                            : null;
                return { topic, reason };
            });
            const picked = candidates
                .filter((candidate) => !candidate.reason)
                .reduce((best, curr) => (!best || rank[curr.topic.kind] < rank[best.topic.kind] ? curr : best), null);
            const preview = picked && draft?.forTopicId === picked.topic.id
                ? (() => {
                    const quoteTarget = picked.topic.quoteTarget ?? null;
                    const render = (burstEnabled) => planSocialTimeline(draft.text, { burstEnabled, maxReplyChars: 500 }).main.map((text, index) => ({ text, quoteTarget: index === 0 ? quoteTarget : null }));
                    return { rawDraft: draft.text, burstOff: render(false), burstOn: render(true) };
                })()
                : null;
            return {
                at: new Date(now).toISOString(),
                decision: picked?.topic.id ?? null,
                reason: picked ? 'selected' : 'no_eligible_topic',
                topics: candidates.map(({ topic, reason }) => ({
                    id: topic.id,
                    text: topic.text,
                    reason: reason ?? (topic === picked?.topic ? 'selected' : 'higher_priority'),
                })),
                preview,
            };
        }),
    };
}
export function replayBundledConversationFixtures() {
    const fixtures = JSON.parse(readFileSync(fixtureUrl, 'utf8'));
    return {
        mode: 'synthetic_fixture_only',
        note: '合成用例与示例判定，不代表线上行为；不调用模型、不发送消息。',
        cases: fixtures.map(replaySocialCase),
    };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const output = replayBundledConversationFixtures();
    if (process.argv.includes('--json')) {
        console.log(JSON.stringify(output, null, 2));
    }
    else {
        console.log(output.note);
        for (const item of output.cases) {
            console.log('\n' + item.id);
            for (const step of item.steps) {
                console.log('  ' + step.at + '  ' + (step.decision ?? reasonLabels[step.reason]));
                for (const topic of step.topics)
                    console.log('   ' + reasonLabels[topic.reason] + '：' + topic.text);
                if (step.preview) {
                    console.log('   固定草稿：' + step.preview.rawDraft);
                    for (const [label, bubbles] of [
                        ['合并', step.preview.burstOff],
                        ['分条', step.preview.burstOn],
                    ]) {
                        console.log('   ' +
                            label +
                            '：' +
                            bubbles
                                .map(({ text, quoteTarget }) => (quoteTarget ? '[引用 ' + quoteTarget + '] ' : '') + text)
                                .join(' | '));
                    }
                }
            }
        }
    }
}
