import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createOwnerGroupBridge, validPolicy } from './owner-group-bridge.js';
const controls = new Map();
const groupKey = (id) => 'qq:group:' + id;
const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
function scopedRow(raw, bot, role) {
    if (!object(raw) || raw.recalled || raw.controlBot !== bot || raw.controlRole !== role)
        return null;
    const id = String(raw.messageId ?? '');
    const at = Number(raw.time ?? raw.at);
    if (!id || !Number.isFinite(at))
        return null;
    return { id, at, text: String(raw.plain || raw.text || '').slice(0, 1200), sender: String(raw.sender ?? '').slice(0, 64),
        replyTo: String(raw.controlReply ?? raw.quotedMessageId ?? '') };
}
function page(host, q) {
    const rows = host.rows(q.groupId);
    const out = [];
    const bot = host.bot(), role = host.role(q.groupId);
    const start = Math.max(0, rows.length - 500);
    const step = q.after ? 1 : -1;
    let i = rows.length - 1;
    const anchor = q.after || q.before;
    if (anchor) {
        while (i >= start && scopedRow(rows[i], bot, role)?.id !== anchor)
            i--;
        if (i < start)
            return [];
        i += step;
    }
    const seen = new Set();
    for (; i >= start && i < rows.length && out.length < q.limit; i += step) {
        const row = scopedRow(rows[i], bot, role);
        if (!row || !qualifies(row, q) || seen.has(row.id))
            continue;
        seen.add(row.id);
        out.push(row);
    }
    return q.after ? out : out.reverse();
}
function qualifies(r, q) {
    return r.at >= q.since && r.at <= Math.min(Date.now(), q.until ?? Infinity) && (!q.replyTo || r.replyTo === q.replyTo) && (!q.keyword || r.text.includes(q.keyword));
}
// No conversation is created and no content survives in model history.
// Preserve source numbers so a follow-up quote still targets the right row.
function localExtract(material) {
    const lines = ['本地摘要（按群摘录最近发言）'];
    let count = 0;
    for (const line of material.split('\n')) {
        if (!/^\d+\. /.test(line)) {
            count = 0;
            lines.push(line);
        }
        else if (count++ < 3)
            lines.push(line.length > 100 ? line.slice(0, 99) + '…' : line);
    }
    return lines.join(' · ');
}
class Control {
    host;
    state;
    consent = new AbortController();
    get signal() { return this.consent.signal; }
    cancelRecall() {
        const previous = this.consent;
        this.consent = new AbortController();
        previous.abort();
    }
    approved(sessionKey, bot, role, query = '') {
        const id = /^qq:group:([1-9]\d*)$/.exec(sessionKey)?.[1];
        if (!id || bot !== this.host.bot() || role !== this.host.role(id))
            return [];
        if (!this.host.current() || !this.host.allowed(id, true))
            return [];
        const expiry = this.policy().groups.find(g => g.id === id)?.expiresAt || Infinity;
        return this.bridge.approved(id, query).map(row => ({ ...row, expiresAt: Math.min(row.expiresAt, expiry) }));
    }
    file;
    ready;
    disabled = false;
    changes = 0;
    recallTimes = new Map();
    bad = false;
    writes = Promise.resolve();
    bridge;
    constructor(root, host) {
        this.host = host;
        this.file = path.join(root, 'owner-control.json');
        this.state = this.empty();
        this.ready = this.load();
        this.bridge = createOwnerGroupBridge({
            policy: () => this.policy(), role: id => host.role(id), allowed: (id, write) => host.allowed(id, write),
            memories: () => this.state.memories.slice(),
            saveMemories: (rows, active) => this.queue(async () => {
                if (!active())
                    throw Error('授权已变化');
                await this.commit({ ...this.state, memories: rows }, active);
            }),
            read: q => this.read(q),
            summarize: async (material) => localExtract(material),
            send: async (q) => {
                if (!await this.canUse(q.groupId, q.active))
                    return { status: 'failed' };
                const guard = () => q.active() && this.reference(q.groupId, q.replyTo);
                if (!guard())
                    return { status: 'failed' };
                const messageId = await host.deliver(groupKey(q.groupId), q.text, q.replyTo, guard);
                return messageId ? { status: 'accepted', messageId } : { status: 'unknown' };
            }
        });
    }
    empty() {
        return { policy: { enabled: false, botId: this.host.bot(), ownerId: this.host.owner(), groups: [], version: randomUUID() }, memories: [] };
    }
    async load() {
        try {
            const raw = JSON.parse(await fs.readFile(this.file, 'utf8'));
            if (!Array.isArray(raw.memories) || raw.memories.length > 500)
                throw Error('invalid');
            if (raw.policy.enabled === false && raw.policy.groups.length === 0)
                return;
            if (!validPolicy(raw.policy))
                throw Error('invalid');
            this.state = raw;
        }
        catch (err) {
            this.bad = err.code !== 'ENOENT';
        }
    }
    matches() {
        const p = this.state.policy;
        return this.host.bot() === p.botId && this.host.owner() === p.ownerId;
    }
    policy(forEdit = false) {
        if ((forEdit || !this.changes) && this.matches() && !this.disabled && !this.bad)
            return this.state.policy;
        return { ...this.empty().policy, version: this.state.policy.version };
    }
    queue(action) {
        const pending = this.writes.then(action);
        this.writes = pending.catch(() => undefined);
        return pending;
    }
    async commit(next, active) {
        if (this.bad)
            throw Error('授权文件异常，已停用，请检查备份');
        const tmp = this.file + '.' + randomUUID();
        await fs.mkdir(path.dirname(tmp), { recursive: true });
        const handle = await fs.open(tmp, 'wx', 0o600);
        try {
            try {
                await handle.writeFile(JSON.stringify(next));
            }
            finally {
                await handle.close();
            }
            if (!active())
                throw Error('授权已变化');
            await fs.rename(tmp, this.file);
            this.state = next;
            this.cancelRecall();
        }
        finally {
            await fs.rm(tmp, { force: true });
        }
    }
    async canUse(id, active) {
        if (!active() || !this.host.current())
            return false;
        return await this.host.member(id) && active() && this.host.current();
    }
    reference(id, reply) {
        if (!reply)
            return true;
        return this.host.rows(id).some(raw => scopedRow(raw, this.host.bot(), this.host.role(id))?.id === reply);
    }
    async read(q) {
        if (!await this.canUse(q.groupId, q.active))
            throw Error('不在群内');
        if (q.kind !== 'memory')
            return page(this.host, q);
        const shared = q.memoryScope === 'longTerm' ? [] : this.bridge.approved(q.groupId, '')
            .filter(m => !q.keyword || m.text.includes(q.keyword) || m.topic.includes(q.keyword))
            .map(m => ({ id: 'shared-' + m.id, at: m.createdAt ?? 0, text: m.text, sender: '本群指定记忆' }));
        const stored = q.memoryScope === 'shared' ? [] : this.host.longTerm?.(q) ?? [];
        if (!q.active())
            return [];
        return [...shared, ...stored].filter(row => row.at >= q.since && row.at <= (q.until ?? Date.now()))
            .sort((a, b) => a.at - b.at).slice(-q.limit);
    }
    async change(input) {
        const prev = this.policy(true);
        const off = input.policy?.enabled === false;
        if (!off && (input.policy?.version ?? input.version) !== prev.version)
            throw Error('设置已变化，请刷新');
        let next = this.empty();
        if (!off) {
            const p = input.policy ?? prev;
            if (!validPolicy(p) || p.groups.length > 200 || p.botId !== this.host.bot() || p.ownerId !== this.host.owner())
                throw Error('授权无效');
            const version = next.policy.version;
            next.policy = { ...p, version };
            next.memories = this.state.memories.filter(m => this.matches() && m.expiresAt > Date.now() && m.version === prev.version && m.groupId !== input.clearGroup &&
                p.groups.some(g => g.id === m.groupId && g.mode === 'both' && g.share && !g.paused))
                .map(m => ({ ...m, version }));
        }
        await this.commit(next, () => off || this.host.current());
        if (this.changes === 1)
            this.disabled = false;
        this.recallTimes.clear();
        this.bridge.invalidate();
    }
    async settings(input) {
        await this.ready;
        if (this.bad)
            throw Error('授权文件异常，已停用');
        if (input) {
            if (input.policy?.enabled === false)
                this.disabled = true;
            this.changes++;
            this.cancelRecall();
            this.bridge.invalidate();
            try {
                await this.queue(() => this.change(input));
            }
            finally {
                this.changes--;
            }
        }
        const policy = this.policy();
        const available = await this.host.groups().catch(() => []);
        return { policy, available, memoryCount: this.matches() ? this.state.memories.length : 0 };
    }
    async receive(e) {
        if (e.platform !== 'qq' || e.botId !== this.host.bot() || !this.host.current())
            return false;
        await this.ready;
        const p = this.policy();
        if (!p.enabled)
            return false;
        if (e.kind === 'group')
            return this.groupRecall(e);
        let resultActive = () => true;
        const text = await this.bridge.handle({ ...e, guardResult: check => { resultActive = check; } });
        if (text === null)
            return false;
        const active = () => resultActive() && this.host.current() && this.policy().enabled && this.policy().version === p.version;
        if (active()) {
            const id = await this.host.deliver(e.sessionKey, '【私聊总控】\n' + text, '', active);
            if (id && active())
                this.bridge.bindReceipt(text, id);
        }
        return true;
    }
    async groupRecall(e) {
        const id = /^qq:group:(\d+)$/.exec(e.sessionKey)?.[1];
        if (!id || !/^查(?:本群)?授权记忆/.test(e.text))
            return false;
        if (!e.messageId || e.senderId === e.botId || !e.senderId)
            return true;
        const now = Date.now();
        if (now - (this.recallTimes.get(id) ?? 0) < 5000)
            return true;
        const rows = this.bridge.recall(id, e.text);
        if (!rows.length)
            return true;
        this.recallTimes.set(id, now);
        const active = () => this.host.allowed(id, true) && rows.length > 0 && this.bridge.recall(id, e.text).join('\n') === rows.join('\n');
        if (await this.canUse(id, active))
            await this.host.deliver(e.sessionKey, rows.join('\n'), '', active);
        return true;
    }
}
export function createOwnerRuntime(root, host) {
    const key = path.resolve(root);
    const current = () => controls.get(key) === control && host.current();
    const control = new Control(key, {
        ...host, current,
        allowed: (id, write) => current() && host.allowed(id, write),
        deliver: (session, text, reply, active) => host.deliver(session, text, reply, () => current() && active()),
    });
    const previous = controls.get(key);
    controls.set(key, control);
    previous?.cancelRecall();
    return (event) => controls.get(key) === control ? control.receive(event) : Promise.resolve(false);
}
export async function ownerSettings(root, input) {
    const control = controls.get(path.resolve(root));
    if (!control)
        throw Error('QQ 桥接尚未就绪');
    return control.settings(input);
}
export function approvedGroupMemories(root, sessionKey, botId, role, query = '') {
    return controls.get(path.resolve(root))?.approved(sessionKey, botId, role, query) ?? [];
}
export function approvedGroupSignal(root) {
    return controls.get(path.resolve(root))?.signal;
}
