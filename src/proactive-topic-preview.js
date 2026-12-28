/**
 * Pure read-only topic preview. Inputs must come from an offline fixture or a
 * future read-only adapter. This module never reads a session or dispatches a wake.
 */
import { get4amBeijingDayKey } from './autonomy-v20.js';
export const UNANSWERED_TOPIC_COOLDOWN_MS = 2 * 3600_000;
const MAX_ENTRIES = 128;
const KEY = /^(?:qq|wechat):(?:private|group):[^:\s]+$/;
const ID = /^[\p{L}\p{N}_-]{1,64}$/u;
function sameTopicAndScope(row, scope, id) {
    return row?.scope === scope && row?.topicId === id;
}
export function previewProactiveTopics({ nowMs, scope, gate, topics = [], evidence = [], boundaries = [], feedback = [], } = {}) {
    if (typeof nowMs !== 'number' ||
        !Number.isSafeInteger(nowMs) ||
        nowMs <= 0 ||
        nowMs > 8_000_000_000_000_000 ||
        typeof scope !== 'string' ||
        !KEY.test(scope)) {
        throw new TypeError('fixed preview clock and exact platform conversation scope required');
    }
    // A previously denied (or missing) gate is never reopened by topic ranking.
    if (gate?.allowWake !== true)
        return { decision: 'quiet', reason: 'gate_blocked', selected: null, candidates: [] };
    const rows = (Array.isArray(topics) ? topics : []).slice(0, MAX_ENTRIES);
    const observations = (Array.isArray(evidence) ? evidence : []).slice(0, MAX_ENTRIES);
    const corrections = (Array.isArray(boundaries) ? boundaries : []).slice(0, MAX_ENTRIES);
    const reactions = (Array.isArray(feedback) ? feedback : []).slice(0, MAX_ENTRIES);
    if (Array.isArray(feedback) && feedback.length > MAX_ENTRIES) {
        return { decision: 'quiet', reason: 'too_much_feedback', selected: null, candidates: [] };
    }
    // Boundaries are vetoes: do not silently ignore an overlong list.
    if (Array.isArray(boundaries) && boundaries.length > MAX_ENTRIES) {
        return { decision: 'quiet', reason: 'too_many_boundaries', selected: null, candidates: [] };
    }
    const seen = new Set();
    const candidates = [];
    for (const t of rows) {
        if (t?.scope !== scope || typeof t.id !== 'string' || !ID.test(t.id) || seen.has(t.id))
            continue;
        seen.add(t.id);
        const blocked = t.archived === true ||
            corrections.some((b) => sameTopicAndScope(b, scope, t.id) && b.active !== false);
        if (blocked) {
            candidates.push({ id: t.id, reason: 'explicit_boundary', score: 0 });
            continue;
        }
        const paused = reactions.some((f) => sameTopicAndScope(f, scope, t.id) &&
            f.kind === 'unanswered' &&
            Number.isSafeInteger(f.at) &&
            f.at > 0 &&
            f.at <= nowMs &&
            nowMs - f.at < UNANSWERED_TOPIC_COOLDOWN_MS);
        if (paused) {
            candidates.push({ id: t.id, reason: 'recently_unanswered', score: 0 });
            continue;
        }
        const days = new Set();
        const ids = new Set();
        const sources = [];
        for (const e of observations) {
            if (!sameTopicAndScope(e, scope, t.id) ||
                e.origin !== 'user_direct' ||
                e.quoted !== false ||
                typeof e.id !== 'string' ||
                !ID.test(e.id) ||
                ids.has(e.id) ||
                !Number.isSafeInteger(e.at) ||
                e.at <= 0 ||
                e.at > nowMs)
                continue;
            ids.add(e.id);
            const day = get4amBeijingDayKey(e.at);
            if (!days.has(day) && sources.length < 2)
                sources.push({ id: e.id, at: e.at });
            days.add(day);
        }
        if (t.unfinished !== true && days.size < 2) {
            candidates.push({ id: t.id, reason: 'insufficient_evidence', score: 0, days: days.size });
            continue;
        }
        // Unfinished topics beat learned interests; IDs break ties deterministically.
        const reason = t.unfinished === true ? 'unfinished_topic' : 'recurring_interest';
        candidates.push({
            id: t.id,
            reason,
            score: (t.unfinished === true ? 10 : 0) + Math.min(days.size, 5),
            days: days.size,
            sources,
        });
    }
    const eligible = candidates
        .filter((c) => c.score > 0)
        .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const selected = eligible[0]?.id ?? null;
    if (selected)
        return { decision: 'speak', reason: eligible[0].reason, selected, candidates };
    if (candidates.some((c) => c.reason === 'recently_unanswered')) {
        return { decision: 'defer', reason: 'recently_unanswered', selected: null, candidates };
    }
    return { decision: 'quiet', reason: 'no_eligible_topic', selected: null, candidates };
}
