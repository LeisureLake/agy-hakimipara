import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { fresh, advance, observe, beforeWake, revoke, view, date } from './heart.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.basename(path.dirname(here)) === '.hakimi-cache' ? path.resolve(here, '../..') : here;
const folder = path.join(root, '.hakimi-cache');
const file = path.join(folder, 'heart-v1.json');
const hash = (key) => createHash('sha256').update(key).digest('hex').slice(0, 24);
const privateKey = (key) => typeof key === 'string' && /^(?:(?:qq|wechat):)?private:[^:\s]{1,100}$/.test(key);
const owner = (ctx) => ctx.isOwner === true && privateKey(ctx.sessionKey) && (!ctx.kind || ctx.kind === 'private');
const format = (v) => [
    v.sleeping ? '正在休息' : '心情 · ' + v.mood.name,
    v.thought,
    '兴趣 · ' + (v.interests.join('、') || '还在探索'),
    '习惯 · ' + (v.habits.join('、') || '还在熟悉'),
    '心愿 · ' + (v.wishes.join('、') || '暂无'),
    v.dream ? '梦境 · ' + v.dream : '',
]
    .filter(Boolean)
    .join('\n');
// Synchronous transactions in the plugin worker. Never fall back to an empty
// profile on parse errors; leave the original available for recovery.
const projections = new Map();
function attach(s, id, now) {
    if (!s.hybrid) {
        // Old local inferences are not evidence for the host. Keep personal artifacts.
        s.hybrid = true;
        s.topics = {};
        s.habits = {};
        s.mood = null;
        s.pending = null;
    }
    const cached = projections.get(id);
    if (cached && (!s.enabled || now - cached.at >= 600000))
        projections.delete(id);
    const host = projections.get(id)?.profile || null;
    Object.defineProperty(s, 'host', { value: host, configurable: true });
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isDatabase(value) {
    if (!isRecord(value))
        return false;
    return Object.values(value).every((s) => isRecord(s) &&
        typeof s.enabled === 'boolean' &&
        typeof s.day === 'string' &&
        Array.isArray(s.today) &&
        Array.isArray(s.blocked) &&
        Array.isArray(s.wishes) &&
        Array.isArray(s.events) &&
        Array.isArray(s.diary) &&
        (!s.hybrid || (isRecord(s.topics) && isRecord(s.habits))));
}
function transact(fn) {
    const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '{}';
    const db = JSON.parse(raw);
    if (!isDatabase(db))
        throw new Error('心情记录格式异常');
    const now = Date.now();
    for (const [id, s] of Object.entries(db))
        attach(s, id, now);
    const result = fn(db, now);
    const next = JSON.stringify(db);
    if (next !== raw) {
        fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
        fs.writeFileSync(file + '.tmp', next, { mode: 0o600 });
        fs.renameSync(file + '.tmp', file);
    }
    return result;
}
function change(s, action, k, t) {
    if (action === '停用')
        return revoke(s, k, t);
    if (action === '恢复' && s.blocked.includes(k))
        s.blocked = s.blocked.filter((x) => x !== k);
    else if (action === '完成' && s.wishes.includes(k))
        s.wishes = s.wishes.filter((x) => x !== k);
    else if (action === '平复' && !s.hybrid) {
        s.mood = { v: 0, b: 0, at: t };
        s.lastMood = 0;
        k = '心情';
    }
    else if (action === '暂停') {
        s.enabled = false;
        s.pending = null;
        k = '';
    }
    else if (action === '开启') {
        s.enabled = true;
        k = '';
    }
    else
        return false;
    s.events.unshift({ at: t, why: action + ' · ' + (k || '记录') });
    s.events = s.events.slice(0, 40);
    return true;
}
const help = '/心 开启 ｜ 状态 ｜ 日记 ｜ 梦境 ｜ 成长 ｜ 完成 摄影 ｜ 停用 摄影 ｜ 恢复 摄影 ｜ 暂停 ｜ 清空 确认';
function command(ctx) {
    const reply = (text) => ({ handled: true, reply: text });
    if (!owner(ctx))
        return { handled: true };
    const [action = '状态', k = ''] = String(ctx.args || '')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
    return transact((db, t) => {
        const id = hash(ctx.sessionKey);
        if (action === '清空' && k === '确认') {
            projections.delete(id);
            delete db[id];
            return reply('本会话记录已清空，已停止学习。');
        }
        if (action === '开启' && !db[id]) {
            db[id] = fresh(t);
            attach(db[id], id, t);
            return reply('已开启本私聊的哈基米之心 · ' +
                id.slice(-6) +
                '。请在主体依次发送 /成长 开启 和 /成长 联动。\n' +
                help);
        }
        const s = db[id];
        if (!s)
            return reply('尚未开启。输入 /心 开启 后才会记录本私聊。\n' + help);
        advance(s, t, ctx.config);
        if (change(s, action, k, t))
            return reply('已' + action + (k ? ' · ' + k : ''));
        const v = view(s, t);
        if (action === '状态')
            return reply('私聊 · ' + id.slice(-6) + '\n' + (s.enabled ? '' : '已暂停\n') + format(v) + '\n' + help);
        if (action === '日记')
            return reply(v.diary
                .slice(0, 3)
                .map((x) => x.day + ' ' + x.line)
                .join('\n') || '跨日后整理第一篇手记。');
        if (action === '梦境')
            return reply(v.dream || '今天还没有记住梦。');
        if (action === '成长')
            return reply(v.events
                .slice(0, 8)
                .map((e) => date(e.at) + ' ' + e.why)
                .join('\n') || '还没有成长记录。');
        return reply(help);
    });
}
function demo() {
    const at = Date.UTC(2026, 4, 1, 9);
    const s = fresh(at);
    for (let i = 0; i < 3; i++) {
        const t = at + i * 86400000;
        observe(s, ['收工咯', '到家咯', '开饭咯'][i], t);
        observe(s, ['去拍夜景', '喜欢摄影', '下次一起拍照'][i], t + 60000);
    }
    observe(s, '晚安', at + 2 * 86400000 + 6 * 3600000);
    const now = at + 3 * 86400000 - 9 * 3600000;
    observe(s, '早上好，你好可爱', now);
    const sample = view(s, now);
    sample.samples = [10, 24, 20, 8, -12, 0, 19, 33, 24, 37].map((v, i) => ({
        v,
        at: now - (9 - i) * 3600000,
    }));
    sample.interests = ['摄影', '星空', '绘画', '音乐'];
    for (const k of sample.interests)
        sample.evidence[k] ||= ['2026-05-01', '2026-05-02'];
    return sample;
}
const hidden = (label, run) => ({
    label,
    hidden: true,
    run,
});
export default {
    id: 'hakimi-heart',
    name: '哈基米之心',
    version: '2.0.0',
    module: 'daily',
    capabilities: ['filesystem'],
    settings: [
        { key: 'hints', label: '在原会话中提供梦境和生活灵感', type: 'boolean', default: true },
        { key: 'dreams', label: '晚安后从近期主题组合梦境', type: 'boolean', default: true },
        {
            key: 'share',
            label: '允许在宿主已有的主动搭话机会中分享生活灵感',
            type: 'boolean',
            default: false,
        },
    ],
    commands: { '/心': command, '/heart': command },
    hooks: {
        onBeforeWake(ctx) {
            if (!ctx.isOwnerSession || !privateKey(ctx.sessionKey))
                return {};
            const id = hash(ctx.sessionKey);
            return transact((db, t) => {
                const s = db[id];
                projections.delete(id);
                if (!s?.enabled || !ctx.heartSnapshot?.enabled || !ctx.heartSnapshot.linked)
                    return {};
                const profile = ctx.heartSnapshot;
                projections.set(id, { profile, at: t });
                attach(s, id, t);
                advance(s, t, ctx.config);
                for (const k of profile.blocked) {
                    if (s.topics[k]) {
                        delete s.topics[k];
                        s.dream = '';
                    }
                    s.wishes = s.wishes.filter((x) => x !== k);
                    s.today = s.today.filter((x) => x !== k);
                }
                const interaction = profile.interaction;
                if (interaction && interaction.at > (s.lastSeen || 0)) {
                    s.lastSeen = interaction.at;
                    s.count++;
                    if (interaction.goodnight)
                        s.sleep = t;
                    for (const k of interaction.topics) {
                        if (s.blocked.includes(k) || profile.blocked.includes(k))
                            continue;
                        s.topics[k] = [date(t)];
                        if (!s.today.includes(k))
                            s.today.push(k);
                        if (interaction.wish && !s.wishes.includes(k)) {
                            s.wishes.push(k);
                            s.events.unshift({ at: t, why: '共同心愿 · ' + k });
                            s.events = s.events.slice(0, 40);
                        }
                    }
                }
                if (profile.quiet || profile.sleeping)
                    return {};
                return beforeWake(s, ctx, t);
            });
        },
        onAfterReply(ctx) {
            if (!privateKey(ctx.sessionKey))
                return {};
            const id = hash(ctx.sessionKey);
            return transact((db, t) => {
                const s = db[id];
                if (!s?.enabled || !s.pending)
                    return {};
                const p = s.pending;
                s.pending = null;
                if (t - p.at < 600000 && ctx.messages?.some((x) => String(x).includes(p.k)))
                    s.last = p;
                return {};
            });
        },
        onTick({ config }) {
            return transact((db, t) => {
                for (const s of Object.values(db))
                    advance(s, t, config);
                return { deliveries: [] };
            });
        },
    },
    setupGuide: () => ({
        title: '哈基米之心',
        summary: '主人私聊依次发送 /成长 开启、/成长 联动、/心 开启。再次聊天后同步。示例不会保存。',
        panelAction: 'panel',
        panelTitle: '心情手记',
        panelHeight: 680,
        checks: [{ id: 'local', label: '本地记录 · 无需密钥', status: 'ok' }],
    }),
    actions: {
        panel: hidden('打开手记', () => ({
            ok: true,
            html: fs.readFileSync(path.join(here, 'panel.html'), 'utf8'),
        })),
        read: hidden('读取状态', ({ payload, config }) => transact((db, t) => {
            const keys = Object.keys(db);
            const id = payload?.id !== undefined && keys.includes(payload.id) ? payload.id : keys[0];
            const s = id === undefined ? undefined : db[id];
            if (s)
                advance(s, t, config);
            return { keys, id, state: s ? view(s, t) : null };
        })),
        example: hidden('合成示例', () => ({ keys: [], state: demo() })),
        change: hidden('调整单项', ({ payload }) => transact((db, t) => {
            const { id, action, k } = payload || {};
            if (!id || !action || !Object.hasOwn(db, id))
                return { changed: false };
            const state = db[id];
            return { changed: !!state && change(state, action, k ?? '', t) };
        })),
    },
};
