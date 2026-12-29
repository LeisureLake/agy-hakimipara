import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { publishAtomicText } from './atomic-json-writer.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
const defaults = { enabled: false, threshold: 4, windowSec: 15, cooldownSec: 120, warning: '请不要连续只发 @，有问题请直接说。', exemptOwner: true, exemptAdmin: true };
const guards = new Map();
function policyOf(value) {
    if (!value || typeof value !== 'object')
        throw Error('missing policy');
    const row = value;
    const { enabled, exemptOwner, exemptAdmin, warning } = row;
    if (typeof enabled !== 'boolean' || typeof exemptOwner !== 'boolean' || typeof exemptAdmin !== 'boolean' ||
        typeof warning !== 'string' || warning.length > 128 || /[\x00-\x1f<>\[\]]/.test(warning))
        throw Error('invalid settings');
    function bounded(n, min, max) {
        if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max)
            throw Error('invalid limit');
        return n;
    }
    return { enabled, exemptOwner, exemptAdmin, warning: warning.trim(), threshold: bounded(row.threshold, 2, 50),
        windowSec: bounded(row.windowSec, 1, 600), cooldownSec: bounded(row.cooldownSec, 1, 86400) };
}
function open(root) {
    const file = path.resolve(root, 'mention-guard.json');
    let ready = guards.get(file);
    if (!ready) {
        ready = readFile(file, 'utf8').then(text => policyOf(JSON.parse(text))).catch((cause) => {
            if (cause.code !== 'ENOENT') {
                guards.delete(file);
                throw cause;
            }
            return defaults;
        }).then(policy => ({ policy, counters: new Map() }));
        guards.set(file, ready);
    }
    return { file, ready };
}
export async function mentionSettings(root, input) {
    const { file, ready } = open(root);
    const guard = await ready;
    if (input !== undefined) {
        if (guard.saving)
            throw Error('busy');
        if (input && typeof input === 'object' && 'release' in input) {
            guard.counters.delete(String(input.release));
        }
        else {
            const next = policyOf(input);
            guard.saving = true;
            try {
                await publishAtomicText(file, JSON.stringify(next));
                guard.policy = next;
                if (!next.enabled)
                    guard.counters.clear();
            }
            finally {
                guard.saving = false;
            }
        }
    }
    const now = Date.now();
    const blocked = Array.from(guard.counters, ([key, s]) => ({ key, until: s.until })).filter(s => s.until > now);
    return { policy: guard.policy, blocked };
}
function pureMention(message, self) {
    if (typeof message === 'string')
        return message.trim() === ('[CQ:at,qq=' + self + ']');
    if (!Array.isArray(message))
        return false;
    let at = false;
    for (const part of message) {
        if (part?.type === 'at' && String(part.data?.qq) === self)
            at = true;
        else if (part?.type !== 'text' || String(part.data?.text ?? '').trim())
            return false;
    }
    return at;
}
function exempt(event, owner, policy) {
    const sender = event.sender;
    return owner && policy.exemptOwner || policy.exemptAdmin && sender && typeof sender === 'object' &&
        'role' in sender && (sender.role === 'admin' || sender.role === 'owner');
}
// null passes through, an empty string blocks silently. Commit before any outbound await.
export function createMentionFilter(root, muted, send) {
    return async (key, event, owner, now, ticket) => {
        const warning = await checkMention(root, event, owner, now);
        if (ticket?.recalled)
            return true;
        if (warning === null)
            return false;
        if (warning && !muted(key))
            await send(key, warning);
        return true;
    };
}
export async function checkMention(root, event, owner, now) {
    if (!root)
        return null;
    const key = [event.self_id, event.group_id, event.user_id].join('/');
    if (!/^[1-9]\d*\/[1-9]\d*\/[1-9]\d*$/.test(key) || String(event.user_id) === String(event.self_id))
        return null;
    const guard = await open(root).ready.catch(cause => {
        fallbackChannel.publish('mention-guard:load', cause);
        return null;
    });
    if (!guard?.policy.enabled || exempt(event, owner, guard.policy))
        return null;
    const { policy, counters } = guard;
    return recordMention(counters, key, event, now, policy);
}
function reserveCounter(counters, key, now, windowSec) {
    if (counters.size < 4096 || counters.has(key))
        return true;
    for (const [k, v] of counters)
        if (v.until <= now && now - v.start > windowSec * 1000)
            counters.delete(k);
    return counters.size < 4096;
}
function recordMention(counters, key, event, now, policy) {
    const row = counters.get(key) ?? { count: 0, start: now, until: 0, lastId: '' };
    if (row.until > now)
        return '';
    if (!pureMention(event.message, String(event.self_id))) {
        counters.delete(key);
        return null;
    }
    const id = String(event.message_id ?? '');
    if (id && row.lastId === id)
        return '';
    if (row.until || now - row.start > policy.windowSec * 1000) {
        row.count = 0;
        row.start = now;
        row.until = 0;
    }
    if (!reserveCounter(counters, key, now, policy.windowSec))
        return '';
    row.lastId = id;
    counters.set(key, row);
    if (++row.count < policy.threshold)
        return null;
    row.until = now + policy.cooldownSec * 1000;
    return policy.warning;
}
