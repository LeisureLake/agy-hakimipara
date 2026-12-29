import { randomUUID } from 'node:crypto';
const ttl = 5 * 60_000;
const byteLimit = 1200;
const denied = '授权不足、已过期或目标不可用，请重新检查群和权限。';
const ambiguous = '请明确唯一的群号、操作和范围，或引用有效的私聊回执。';
const code = () => randomUUID().replaceAll('-', '').slice(0, 16);
const account = (s) => typeof s === 'string' && /^[1-9]\d{0,18}$/.test(s) && Number.isSafeInteger(Number(s));
const validId = (s) => typeof s === 'string' && /^-?[\w:.-]{1,96}$/.test(s);
const fields = ['recent', 'history', 'memory', 'replies', 'send', 'share'];
const limits = { limit: 20, hours: 24 * 30, expiresAt: Number.MAX_SAFE_INTEGER };
export function validGrant(g) {
    if (!g || !account(g.id) || typeof g.name !== 'string' || g.name.length > 80)
        return false;
    if (!['off', 'read', 'control', 'both'].includes(g.mode))
        return false;
    if (g.paused !== undefined && typeof g.paused !== 'boolean')
        return false;
    if (!fields.every(k => typeof g[k] === 'boolean'))
        return false;
    return Object.keys(limits).every(k => {
        const n = g[k];
        return n === undefined || (Number.isSafeInteger(n) && n >= (k === 'expiresAt' ? 0 : 1) && n <= limits[k]);
    });
}
export function validPolicy(p) {
    if (!p || p.enabled !== true || !account(p.ownerId) || !account(p.botId) || p.ownerId === p.botId)
        return false;
    if (typeof p.version !== 'string' || !p.version.trim() || !Array.isArray(p.groups))
        return false;
    return p.groups.every(validGrant) && new Set(p.groups.map(g => g.id)).size === p.groups.length;
}
function authorized(event, p) {
    return event.platform === 'qq' && event.kind === 'private' &&
        event.botId === p.botId && event.senderId === p.ownerId &&
        event.sessionKey === 'qq:private:' + p.ownerId && validId(event.messageId);
}
function permits(g, op, now) {
    if (g.paused || g.mode === 'off' || (g.expiresAt && g.expiresAt <= now))
        return false;
    if (op === 'send' && g.mode === 'read')
        return false;
    if (op === 'share' && g.mode !== 'both')
        return false;
    return g[op === 'members' ? 'recent' : op] === true;
}
function plain(s) {
    return typeof s === 'string' && !!s.trim() && s.length <= 500 &&
        !/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069<>]|\[\s*CQ\s*:|@(?:全体|所有人|everyone|here)|^[/!！]|&#(?:91|93);/iu.test(s);
}
function draftBody(op, value) {
    const topic = op === 'share' ? value.match(/^【([^】]{1,32})】/)?.[1] ?? '' : '';
    const text = value.slice(topic ? topic.length + 2 : 0).trim();
    return plain(text) && (!topic || plain(topic)) ? { topic, text } : null;
}
function display(s, size) {
    return String(s).slice(0, size).replace(/[\p{Cc}\p{Cf}]/gu, ' ').replaceAll('[', '［').replaceAll('<', '＜');
}
function label(g) {
    return display(g.name, 40) + '（群号 ' + g.id + '）';
}
function matchTarget(input, grants) {
    const matches = [];
    for (const grant of grants) {
        const names = [grant.name.trim(), '群号' + grant.id, grant.id];
        const name = names.find(n => n && input.startsWith(n) && !(/^(?:群号)?\d+$/.test(n) && /^\d/.test(input.slice(n.length))));
        if (name)
            matches.push({ grant, tail: input.slice(name.length).trim() });
    }
    return matches.length === 1 ? matches[0] : undefined;
}
// Match the operation only at the front and only take keywords from the
// remaining argument. Group ids, names and verbs may occur in the keyword.
const question = /^(?:都?在?聊(?:了|着)?(?:些|点)?(?:什么|啥)|讨论到哪了|讨论(?:了|的)?(?:什么|啥|结论)|发生(?:了)?(?:些)?(?:什么|啥)(?:事|事情)?|有(?:些)?什么(?:事|消息|动态|新鲜事|新消息)|都?在?说了?什么|都在干嘛|商量的事情怎么样了)(?:呢|啊|呀|吗)?$/;
const activity = /^(?:谁(?:比较|最|很)?活跃|谁(?:发言|说话)(?:比较多|最多)|(?:成员|群友)活跃(?:度|情况)|活跃(?:群友|成员|榜))(?:呢|啊|呀)?$/;
const messages = /^(?:(?:最近|最新|前|后)?\s*(?:\d+|[一二三四五六七八九十两]+)\s*条)?(?:的)?(?:聊天记录|记录|消息|发言|内容|原文|讨论|话题|动态|情况|结论)?$/;
const earlier = /^(?:翻页|下一页|上一页|更早(?:的消息)?|(?:再)?往前(?:看|看看|翻|翻翻)(?:一下|一点)?)$/;
const newer = /^(?:只看|继续看|再看|再看看|看看|查看|查|看)?(?:刚才|上次)?(?:之?后)?的?(?:新消息|增量|更新)$/;
const replies = /^(?:刚才(?:那条)?)?(?:他们|大家|群友)?(?:怎么回(?:复)?(?:我)?(?:的|了)?|有没有人回复|回复|回音|怎么说的)(?:呢|啊)?$/;
const lookup = /^(?:查看|查询|查查|查|看看|看|总结|分析|概括|检索|搜索|搜)(?:一下|下)?\s*/;
const period = /^(今天|今日|昨天|昨日|最近|刚刚|刚才|最新|现在)\s*/;
const syntax = /^[的里内，,：:\s]*/;
const days = { '今天': 'today', '今日': 'today', '昨天': 'yesterday', '昨日': 'yesterday' };
function queryTargets(input, grants) {
    const groups = [];
    let rest = input;
    for (;;) {
        const target = matchTarget(rest, grants);
        if (!target)
            return groups.length ? null : { groups, tail: rest };
        if (groups.includes(target.grant) || groups.length >= 3)
            return null;
        groups.push(target.grant);
        if (!/^[和、与]/.test(target.tail))
            return { groups, tail: target.tail };
        rest = target.tail.slice(1).trim();
    }
}
function splitQuery(text, grants) {
    const start = text.replace(/^(?:请问|请|麻烦你|麻烦)?(?:帮我)?\s*/, '').replace(/[？?。！!]+$/, '').trim();
    const verb = start.match(lookup)?.[0] ?? '';
    const body = start.slice(verb.length);
    // Time words can be part of a group name. Always try the actual full name first.
    const first = queryTargets(body, grants);
    const prefix = first?.groups.length === 0 ? body.match(period)?.[0] ?? '' : '';
    const result = prefix ? queryTargets(body.slice(prefix.length), grants) : first;
    if (!result)
        return null;
    const tail = result.tail.replace(syntax, '');
    const span = tail.match(period)?.[0] ?? '';
    const when = (prefix || span).trim();
    const day = Object.hasOwn(days, when) ? days[when] : '';
    return { groups: result.groups, verb, tail, day, subject: tail.slice(span.length).replace(syntax, '') };
}
function rowCount(terms) {
    const amount = terms.match(/^(?:前|后)?\s*(\d+|[一二三四五六七八九十两]+)\s*条/)?.[1];
    if (!amount)
        return 10;
    const digit = (v) => '零一二三四五六七八九'.indexOf(v.replace('两', '二'));
    if (/^\d+$/.test(amount))
        return Math.min(20, Number(amount));
    if (amount.length === 1)
        return amount === '十' ? 10 : digit(amount);
    if (/^十[一二三四五六七八九]$/.test(amount))
        return 10 + digit(amount.slice(1));
    return amount === '二十' ? 20 : 0;
}
function searchTerm(input) {
    const term = input.replace(/^(?:关于|包含|关键词(?:为|是)?|搜索|检索)\s*/, '').replace(/^[：:\s]*/, '')
        .replace(/(?:的)?(?:聊天记录|历史消息|消息|发言|记录)$/, '').trim();
    const unquoted = term.replace(/^(?:“(.+)”|「(.+)」|"(.+)")$/, '$1$2$3').trim();
    return unquoted.length > 0 && unquoted.length <= 80 ? unquoted : null;
}
function basePlan(kind, query) {
    return { kind, keyword: '', memoryScope: 'all', day: query.day, earlier: false, newer: false,
        count: rowCount(query.subject), summarize: /^(?:分析|总结|概括)/.test(query.verb) };
}
function withKeyword(plan, value) {
    if (!value)
        return plan;
    const keyword = searchTerm(value);
    return keyword ? { ...plan, keyword } : null;
}
function explicitLookup(query) {
    const { subject, verb, day } = query;
    const memory = subject.match(/^(授权|共享|指定|长期)?记忆/);
    if (memory) {
        const plan = basePlan('memory', query);
        if (memory[1])
            plan.memoryScope = memory[1] === '长期' ? 'longTerm' : 'shared';
        return withKeyword(plan, subject.slice(memory[0].length).replace(syntax, ''));
    }
    if (/^(?:群友|成员|成员列表|群成员)$/.test(subject))
        return basePlan('members', query);
    const search = /^(?:搜索|检索|搜)/.test(verb) || /^(?:历史|关键词|关于|包含|检索|搜索)/.test(subject);
    if (!search)
        return messages.test(subject) ? basePlan(day === 'yesterday' ? 'history' : 'recent', query) : null;
    return withKeyword(basePlan('history', query), subject.replace(/^历史(?:记录|消息)?[：:\s]*/, ''));
}
function queryPlan(query) {
    const { subject, tail, verb, day, groups } = query;
    if (earlier.test(tail))
        return { ...basePlan('history', query), earlier: true };
    if (newer.test(tail))
        return { ...basePlan('recent', query), newer: true };
    if (replies.test(tail))
        return basePlan('replies', query);
    if (!groups.length)
        return null;
    if (activity.test(subject))
        return basePlan('members', query);
    if (question.test(subject))
        return basePlan(day === 'yesterday' ? 'history' : 'recent', query);
    return verb ? explicitLookup(query) : null;
}
function bounds(now, grant, plan) {
    const since = now - (grant.hours ?? 24) * 3600000;
    if (!plan.day)
        return { since, until: now };
    const today = Math.floor((now + 8 * 3600000) / 86400000) * 86400000 - 8 * 3600000;
    return plan.day === 'today' ? { since: Math.max(since, today), until: now }
        : { since: Math.max(since, today - 86400000), until: today - 1 };
}
function crop(s, budget) {
    const result = [];
    let left = budget;
    for (const ch of s) {
        left -= Buffer.byteLength(ch);
        if (left < 0)
            break;
        result.push(ch);
    }
    return result.join('');
}
function activityRows(rows) {
    const byName = new Map();
    for (const row of rows) {
        const name = display(row.sender?.trim() || '匿名', 64);
        const count = (byName.get(name)?.count ?? 0) + 1;
        byName.set(name, { row, count });
    }
    return [...byName.values()].sort((a, b) => b.count - a.count || b.row.at - a.row.at)
        .map(({ row, count }) => ({ ...row, text: '发言 ' + count + ' 条' }));
}
function anchors(ids, plan, ref) {
    const incremental = plan.newer;
    // Numbering follows the displayed order. Cursor order always follows arrival.
    const newestId = incremental ? ids.at(-1) : ids[0];
    const oldestId = incremental ? ids[0] : ids.at(-1);
    if (!ids.length && ref && (plan.newer || plan.earlier))
        return { oldestId: ref.oldestId, newestId: ref.newestId };
    return { oldestId: oldestId ?? '', newestId: newestId ?? '' };
}
function continuePlan(plan, ref) {
    if (!plan.newer && !plan.earlier)
        return plan;
    if (ref.kind === 'members' || ref.kind === 'memory')
        return null;
    if (!(plan.newer ? ref.newestId : ref.oldestId))
        return null;
    const kind = ref.kind === 'recent' && plan.earlier ? 'history' : ref.kind;
    return { ...plan, kind, keyword: ref.keyword, day: ref.day };
}
function validRow(row, q, until) {
    return row.at >= q.since && row.at <= until && validId(row.id) &&
        typeof row.text === 'string' && (!q.replyTo || row.replyTo === q.replyTo);
}
function renderRows(rows, grant, budget, plan) {
    const note = plan.kind === 'members' ? ' · 按显示名统计本页 ' + rows.length + ' 条发言' : '';
    const heading = label(grant) + ' · 仅本地记录（北京时间，最近 ' + (grant.hours ?? 24) + ' 小时）' + note;
    const lines = [];
    const ids = [];
    let left = budget - Buffer.byteLength(heading) - 8;
    let truncated = false;
    const ordered = plan.newer ? rows : rows.toReversed();
    const shown = plan.kind === 'members' ? activityRows(rows) : ordered;
    for (const row of shown) {
        const time = new Date(row.at + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
        const prefix = (ids.length + 1) + '. ' + time + ' ' + display(row.sender ?? '', 20) + ' ';
        const rendered = display(row.text, byteLimit);
        const body = crop(rendered, left - Buffer.byteLength(prefix));
        if (body) {
            ids.push(row.id);
            lines.push(prefix + body);
            left -= Buffer.byteLength(prefix + body) + 1;
        }
        if (!body || body.length < row.text.length) {
            truncated = true;
            break;
        }
    }
    const text = heading + '\n' + (lines.join('\n') || '本次范围内没有匹配记录。');
    return { text: crop(text, budget), ids, truncated: truncated || Buffer.byteLength(text) > budget };
}
function boundedSet(map, key, value, max) {
    map.set(key, value);
    const first = map.keys().next();
    if (map.size > max && !first.done)
        map.delete(first.value);
}
function sameScope(m, policy, groupId, role) {
    return m.groupId === groupId && m.role === role && m.botId === policy.botId &&
        m.ownerId === policy.ownerId && m.version === policy.version;
}
class OwnerSession {
    ports;
    epoch = 0;
    stamp = '';
    drafts = new Map();
    views = new Map();
    receipts = new Map();
    seen = new Set();
    queues = new Map();
    constructor(ports) {
        this.ports = ports;
    }
    now() { return this.ports.now?.() ?? Date.now(); }
    invalidate() {
        this.epoch++;
        this.drafts.clear();
        this.views.clear();
        this.receipts.clear();
        this.seen.clear();
    }
    policy() {
        const p = this.ports.policy();
        const stamp = validPolicy(p) ? JSON.stringify([p.ownerId, p.botId, p.version, p.groups]) : '';
        if (stamp !== this.stamp)
            this.invalidate();
        this.stamp = stamp;
        return stamp ? p : null;
    }
    ticket(g) {
        return { groupId: g.id, expires: this.now() + ttl, role: this.ports.role(g.id), epoch: this.epoch, grant: JSON.stringify(g) };
    }
    active(t, op) {
        const p = this.policy();
        if (!p || t.epoch !== this.epoch || t.expires <= this.now())
            return false;
        const g = p.groups.find(item => item.id === t.groupId);
        return !!g && JSON.stringify(g) === t.grant && permits(g, op, this.now()) &&
            this.ports.role(g.id) === t.role && this.ports.allowed(g.id, op === 'send');
    }
    bindReceipt(resultText, privateMessageId) {
        const token = resultText.match(/\n回执 #([0-9a-f]{16})$/)?.[1];
        if (token && validId(privateMessageId) && this.views.has(token))
            boundedSet(this.receipts, privateMessageId, token, 80);
    }
    remember(view) {
        const token = code();
        boundedSet(this.views, token, view, 80);
        return '\n回执 #' + token;
    }
    reference(event) {
        const explicit = [...event.text.matchAll(/#([0-9a-f]{16})\b/g)];
        const token = event.replyTo ? this.receipts.get(event.replyTo) : explicit[0]?.[1];
        if (explicit.length > 1 || (explicit[0] && explicit[0][1] !== token))
            return undefined;
        return token ? this.views.get(token) : undefined;
    }
    locate(grant, n, ref) {
        const pages = ref ? [ref] : [...this.views.values()].filter(v => v.groupId === grant.id && v.ids.length && this.active(v, v.kind));
        const view = pages.length === 1 ? pages[0] : undefined;
        if (!view || view.kind === 'memory' || view.kind === 'members' || !this.active(view, view.kind) || view.groupId !== grant.id)
            return '';
        return view.ids[n - 1] ?? '';
    }
    proposal(g, op, value, replyTo = '') {
        const ticket = this.ticket(g);
        if (!this.active(ticket, op))
            return denied;
        const body = draftBody(op, value);
        if (!body)
            return '仅接受独立纯文本（1–500 字），请移除指令、附件或控制标签。';
        const { topic, text } = body;
        const until = Math.min(g.expiresAt || Infinity, this.now() + 30 * 86400000);
        const token = code();
        for (const [key, old] of this.drafts) {
            if (old.op === op && old.groupId === g.id)
                this.drafts.delete(key);
        }
        boundedSet(this.drafts, token, { ...ticket, op, text, replyTo, topic, until }, 32);
        const mode = op === 'send' ? '发送' : '记忆';
        const note = op === 'send' ? '群内发言可能被本群保留。' : '仅本群生效，相关提问可将资料送入本轮模型请求，至 ' + new Date(until).toISOString() + '，话题 ' + (topic || '不限');
        return 'QQ 机器人 ' + this.ports.policy().botId + ' → ' + label(g) + (replyTo ? ' · 引用 ' + replyTo : '') +
            '\n' + note + '\n正文：' + text + '\n五分钟内回复：确认' + mode + ' ' + token;
    }
    async deliver(d) {
        const active = () => this.active(d, 'send');
        if (!active())
            return denied;
        try {
            const response = await this.ports.send({ groupId: d.groupId, text: d.text, replyTo: d.replyTo, active });
            if (response.status === 'failed')
                return '平台未受理。';
            if (response.status !== 'accepted')
                return '投递结果未知，请先核实，勿重复发送。';
            if (!active() || !response.messageId || !validId(response.messageId))
                return '平台已受理。';
            const ticket = this.ticketFrom(d);
            return '平台已受理（群号 ' + d.groupId + '）。' +
                this.remember({ ...ticket, ids: [], reply: response.messageId, kind: 'replies', keyword: '',
                    newestId: '', oldestId: '', day: '' });
        }
        catch {
            return '投递结果未知，请先核实，勿重复发送。';
        }
    }
    // Do not retain the draft body or any chat material in the result cursor.
    ticketFrom(t) {
        return { groupId: t.groupId, role: t.role, epoch: t.epoch, grant: t.grant, expires: this.now() + ttl };
    }
    async saveDraft(d) {
        const active = () => this.active(d, 'share');
        const p = this.policy();
        if (!p || !active())
            return denied;
        const rows = this.ports.memories().filter(m => m.version === p.version && m.expiresAt > this.now());
        if (rows.length >= 500)
            return '指定记忆已满，请清理过期授权后重试。';
        const id = code();
        rows.push({ id, botId: p.botId, ownerId: p.ownerId, groupId: d.groupId, role: d.role, version: p.version,
            text: d.text, topic: d.topic, expiresAt: d.until, createdAt: this.now() });
        await this.ports.saveMemories(rows, active);
        return active() ? '已批准指定群记忆 ' + id + '。可回复“撤销记忆 ' + id + '”。' : denied;
    }
    enqueue(key, run) {
        const previous = this.queues.get(key) ?? Promise.resolve('');
        const result = previous.then(run, run);
        this.queues.set(key, result);
        const release = () => { if (this.queues.get(key) === result)
            this.queues.delete(key); };
        void result.then(release, release);
        return result;
    }
    confirm(op, token) {
        const d = this.drafts.get(token);
        if (!d || d.op !== op || !this.active(d, op))
            return denied;
        this.drafts.delete(token);
        return op === 'send' ? this.enqueue(d.groupId, () => this.deliver(d)) : this.enqueue('memory', () => this.saveDraft(d));
    }
    async revoke(p, id) {
        const rows = this.ports.memories();
        const entry = rows.find(m => m.id === id);
        if (!entry || !sameScope(entry, p, entry.groupId, this.ports.role(entry.groupId)))
            return denied;
        const g = p.groups.find(item => item.id === entry.groupId);
        if (!g)
            return denied;
        const t = this.ticket(g);
        const active = () => this.active(t, 'share');
        if (!active())
            return denied;
        await this.ports.saveMemories(rows.filter(m => m.id !== id), active);
        return '指定记忆已撤销。';
    }
    recall(groupId, query = '') {
        return this.approved(groupId, query).filter(m => !m.topic || query.includes(m.topic)).slice(-5).map(m => m.text);
    }
    approved(groupId, query) {
        try {
            const p = this.policy();
            const grant = p?.groups.find(g => g.id === groupId);
            if (!p || !grant || !this.active(this.ticket(grant), 'share'))
                return [];
            const role = this.ports.role(groupId);
            return this.ports.memories().filter(m => sameScope(m, p, groupId, role) && m.expiresAt > this.now() &&
                plain(m.text) && (m.topic === '' || (typeof m.topic === 'string' && (!query || query.includes(m.topic)))))
                .slice(-500);
        }
        catch {
            return [];
        }
    }
    canRead(ticket, plan) {
        const historicalActivity = plan.kind === 'members' && plan.day === 'yesterday';
        return this.active(ticket, plan.kind) && (!historicalActivity || this.active(ticket, 'history'));
    }
    async readWindow(q, g, plan, range) {
        // Only an undated recent query may include rows created during the host read.
        const live = !plan.day && plan.kind === 'recent';
        if (range.since > range.until)
            return [];
        if (live)
            delete q.until;
        const found = await this.ports.read(q);
        const window = live ? bounds(this.now(), g, plan) : range;
        return found.slice(-q.limit).filter(row => row.at >= window.since && validRow(row, q, window.until));
    }
    async page(g, plan, budget, ref) {
        const ticket = this.ticket(g);
        const active = () => this.canRead(ticket, plan);
        if (!active())
            return null;
        const range = bounds(this.now(), g, plan);
        const q = { groupId: g.id, kind: plan.kind, limit: Math.min(plan.count, g.limit ?? 10),
            ...range, keyword: plan.keyword, memoryScope: plan.memoryScope,
            before: plan.earlier ? ref?.oldestId ?? '' : '', after: plan.newer ? ref?.newestId ?? '' : '',
            replyTo: plan.kind === 'replies' ? ref?.reply ?? '' : '', active };
        if (plan.kind === 'replies' && !q.replyTo)
            return null;
        const rows = await this.readWindow(q, g, plan, range);
        if (!active())
            return null;
        const rendered = renderRows(rows, g, budget, plan);
        const cursor = anchors(rendered.ids, plan, ref);
        const view = { ...ticket, ...cursor, kind: plan.kind, keyword: q.keyword, ids: rendered.ids,
            reply: q.replyTo, day: plan.day };
        return { ...rendered, view, active };
    }
    async query(event, plan, groups, ref) {
        if (!groups.length || groups.length > plan.count)
            return ambiguous;
        if (groups.some(g => !this.canRead(this.ticket(g), plan)))
            return denied;
        const request = { ...plan, count: Math.floor(plan.count / groups.length) };
        const budget = Math.floor((byteLimit - 4) / groups.length);
        const pages = [];
        for (const g of groups) {
            const page = await this.page(g, request, budget, ref);
            if (!page)
                return denied;
            pages.push(page);
        }
        if (!pages.every(p => p.active()))
            return denied;
        const material = pages.map(p => p.text).join('\n');
        let response = material;
        if (plan.summarize && this.ports.summarize && pages.some(p => p.ids.length)) {
            response = crop(display(await this.ports.summarize(material), byteLimit), byteLimit);
        }
        if (!pages.every(p => p.active()))
            return denied;
        event.guardResult?.(() => pages.every(p => p.active()));
        if (pages.some(p => p.truncated))
            response += '\n超出预算，已截断。';
        if (pages.length === 1 && pages[0])
            response += this.remember(pages[0].view);
        return response;
    }
    request(event, text, policy, ref) {
        const parts = splitQuery(text, policy.groups);
        if (!parts)
            return ambiguous;
        const plan = queryPlan(parts);
        if (!plan)
            return parts.verb && /群/.test(text) ? ambiguous : null;
        const groups = parts.groups;
        if (!ref) {
            if (event.replyTo || plan.earlier || plan.newer || plan.kind === 'replies')
                return ambiguous;
            return this.query(event, plan, groups);
        }
        const source = policy.groups.find(g => g.id === ref.groupId);
        if (!source || !this.active(ref, ref.kind))
            return denied;
        if (groups.some(group => group !== source))
            return ambiguous;
        const next = continuePlan(plan, ref);
        return next ? this.query(event, next, [source], ref) : ambiguous;
    }
    compose(text, p, ref) {
        const selected = text.match(/(?:^|[。！；])群里只说[：:\s]*(.+)$/);
        const tail = text.replace(/^(?:请)?(?:帮我)?(?:回复|给|向|在|发到)\s*/, '');
        const target = matchTarget(tail, p.groups);
        if (!target && !ref)
            return ambiguous;
        const grant = target?.grant ?? p.groups.find(g => g.id === ref?.groupId);
        if (!grant || (ref && (!this.active(ref, ref.kind) || ref.groupId !== grant.id)))
            return ambiguous;
        const value = target?.tail ?? tail;
        const reply = value.match(/^第\s*(\d{1,2})\s*条[，,：:\s]*(?:说|回复)[：:\s]*(.+)$/);
        if (reply) {
            const id = this.locate(grant, Number(reply[1]), ref);
            return id ? this.proposal(grant, 'send', reply[2], id) : ambiguous;
        }
        const body = selected?.[1] ?? value.match(/^(?:发消息|发送|发|说|里只说|[：:])[：:\s]*(.+)$/)?.[1];
        if (!body)
            return ambiguous;
        return this.proposal(grant, 'send', body);
    }
    memoryProposal(text, p) {
        const value = text.replace(/^(?:记住|共享记忆)[，,：:\s]*/, '').replace(/[，,]只在这个群生效$/, '');
        const target = matchTarget(value, p.groups);
        if (!target)
            return /群/.test(text) ? ambiguous : null;
        return this.proposal(target.grant, 'share', target.tail.replace(/^[，,：:\s]+/, ''));
    }
    route(event, p) {
        const text = event.text.trim();
        const confirm = text.match(/^确认(发送|记忆)\s+([0-9a-f]{16})$/);
        if (confirm)
            return this.confirm(confirm[1] === '发送' ? 'send' : 'share', confirm[2]);
        const revoke = text.match(/^撤销记忆\s+([0-9a-f]{16})$/);
        if (revoke)
            return this.enqueue('memory', () => this.revoke(p, revoke[1]));
        if (text.length > 820)
            return null;
        const ref = this.reference(event);
        const command = text.replace(/#([0-9a-f]{16})\b/, '').trim();
        const write = /^(?:请)?(?:帮我)?(?:记住|共享记忆|回复|给|向|在|发到).*(?:群|发|说|第)|群里只说/.test(command);
        if (command !== text && !ref)
            return ambiguous;
        if (!write)
            return this.request(event, command, p, ref);
        if (!ref && event.replyTo)
            return ambiguous;
        if (/^(?:记住|共享记忆)/.test(command))
            return this.memoryProposal(command, p);
        return this.compose(command, p, ref);
    }
    async handle(event) {
        if (event.platform !== 'qq' || event.kind !== 'private')
            return null;
        try {
            const p = this.policy();
            if (!p || !authorized(event, p))
                return null;
            if (this.seen.has(event.messageId))
                return '重复操作未执行。';
            for (const [key, d] of this.drafts)
                if (d.expires <= this.now())
                    this.drafts.delete(key);
            const result = this.route(event, p);
            if (result === null)
                return null;
            this.seen.add(event.messageId);
            if (this.seen.size > 512)
                this.seen.delete(this.seen.values().next().value);
            return await result;
        }
        catch {
            return '操作未完成，请检查授权和记录，确认投递状态后再试。';
        }
    }
}
export function createOwnerGroupBridge(ports) {
    return new OwnerSession(ports);
}
