const DAY = 86400000;
const day = (t) => new Date(t + 28800000).toISOString().slice(0, 10);
const topics = {
    摄影: /摄影|拍照|夜景|构图|相机|月亮/,
    音乐: /听歌|旋律|音乐|吉他|钢琴|唱歌/,
    美食: /做饭|晚饭|下厨|甜品|蛋糕|好吃|咖啡/,
    星空: /星星|星空|银河|天文|流星/,
    散步: /散步|跑步|夜跑|骑行|爬山|旅行/,
    阅读: /小说|看书|读书|故事|图书馆/,
    水族: /小鱼|鱼缸|水草|养鱼|水族/,
    绘画: /画画|绘画|水彩|涂鸦|插画/,
};
const habits = {
    俏皮句尾: /^\p{Script=Han}{2,8}[咯喽啦哒][！!。~～]*$/u,
    睡前道别: /晚安|睡啦|睡觉了/,
    到家报平安: /到家了|到家咯|回家啦/,
    早安招呼: /早安|早上好|早呀/,
};
// Group profiles contain aggregate category/date evidence only. Never resolve identity aliases here.
const groupScope = (scope) => /^(?:(?:qq|wechat):)?group:[1-9]\d{0,23}$/.test(scope);
const rules = { ...topics, ...habits };
const names = Object.keys(rules);
const help = '/成长 开启、联动、断开、暂停、撤销 摄影、停用 摄影、恢复 摄影、清空 确认';
function createGrowthContext({ store, resolveOwnerQq, resolveOwnerWechatId, writeAudit, getGrowthMood, isClosed, }) {
    const uidFor = (scope) => {
        const m = /^(?:(qq|wechat):)?private:(\d{5,24})$/.exec(scope);
        return m && m[2] === (m[1] === 'wechat' ? resolveOwnerWechatId() : resolveOwnerQq()) ? m[2] : '';
    };
    const supported = (scope) => groupScope(scope) || Boolean(uidFor(scope));
    function read(scope) {
        if (isClosed() || !supported(scope))
            return null;
        return store.read(scope);
    }
    const { save } = store;
    function change(s, t, why) {
        s.history.unshift({ at: t, why });
        s.history.length = Math.min(30, s.history.length);
    }
    function stop(s, key, t) {
        if (!names.includes(key) || s.blocked.includes(key))
            return;
        s.blocked.push(key);
        delete s.evidence[key];
        if (s.pending?.key === key)
            delete s.pending;
        change(s, t, '停用 ' + key);
    }
    function snapshot(scope, t = Date.now(), incomingAt = 0) {
        const s = read(scope);
        if (!s)
            return null;
        const evidence = {};
        for (const k of names) {
            const days = (s.evidence[k] || []).filter((d) => d >= day(t - 29 * DAY) && d <= day(t));
            if (days.length && !s.blocked.includes(k))
                evidence[k] = days;
        }
        const interaction = s.last && s.last.at === incomingAt && t >= incomingAt && t - incomingAt < 600000
            ? { ...s.last, topics: s.last.topics.filter((k) => !s.blocked.includes(k)) }
            : null;
        return {
            group: groupScope(scope),
            pendingTopic: !groupScope(scope) &&
                s.enabled &&
                s.pending &&
                t >= s.pending.at &&
                t - s.pending.at < 7 * DAY &&
                (evidence[s.pending.key]?.length ?? 0) >= 2
                ? s.pending.key
                : '',
            enabled: s.enabled,
            linked: s.linked,
            blocked: s.blocked,
            evidence,
            events: s.history,
            samples: (s.samples || []).filter((p) => p.at >= t - 7 * DAY && p.at <= t),
            interaction,
            tone: !s.enabled
                ? '暂停'
                : (s.quietUntil ?? -Infinity) > t
                    ? '安静'
                    : (s.livelyUntil ?? -Infinity) > t
                        ? '轻快'
                        : '平常',
            quiet: (s.quietUntil ?? -Infinity) > t,
            count: s.day === day(t) ? s.count : 0,
            interests: Object.keys(topics).filter((k) => (evidence[k]?.length ?? 0) >= 2),
            habits: Object.keys(habits).filter((k) => (evidence[k]?.length ?? 0) >= 3),
        };
    }
    return {
        uidFor,
        supported,
        read,
        save,
        change,
        stop,
        snapshot,
        getGrowthMood,
        isClosed,
        writeAudit,
        store,
    };
}
function createObserver({ uidFor, read, change, stop, getGrowthMood, save }) {
    return function observe(scope, uid, text, t) {
        if ((groupScope(scope) ? !/^[1-9]\d{0,23}$/.test(uid) : String(uid) !== uidFor(scope)) ||
            !uid ||
            !text ||
            text.length > 500 ||
            /^(?:\/|>)|转发|引用|[「」“”"]|他说|她说|原话|\[CQ:/u.test(text))
            return;
        const s = read(scope);
        if (!s?.enabled)
            return;
        if (s.last && s.last.at > t)
            return;
        const group = groupScope(scope);
        const prior = s.last;
        s.last = { at: t, topics: [], cues: [], wish: false, goodnight: false };
        if (/今天不想聊|现在不想聊|暂时不想聊|先别聊|先忙一会|等会再聊|有点冷场/.test(text)) {
            s.quietUntil = t + 7200000;
            delete s.livelyUntil;
            change(s, t, '对方暂时不便或话题冷场，安静两小时');
        }
        else if (/别再|不要再|不想聊|别提|别聊|不要提|别这么|别这样|不喜欢/.test(text)) {
            for (const k of names)
                if (text.includes(k) || rules[k].test(text))
                    stop(s, k, t);
            if (/别再用[咯喽啦哒]|别这么说|别再这么叫我|不要再这么叫我/.test(text))
                stop(s, '俏皮句尾', t);
            if (!group &&
                /别再提这个|别再聊这个|别再开这个玩笑/.test(text) &&
                prior &&
                t >= prior.at &&
                t - prior.at < 600000) {
                for (const k of prior.topics)
                    stop(s, k, t);
            }
        }
        else {
            if (/哈哈哈|太开心了|好耶|好有趣|好喜欢/.test(text) && !((s.quietUntil ?? -Infinity) > t)) {
                if (!((s.livelyUntil ?? -Infinity) > t))
                    change(s, t, '收到积极回应，短时语气可更轻快');
                s.livelyUntil = t + 3600000;
            }
            const today = day(t);
            if (s.day !== today) {
                s.day = today;
                s.count = 0;
            }
            s.count++;
            const current = group ? null : getGrowthMood?.();
            if (current && Number.isFinite(current.valence)) {
                s.samples ||= [];
                const bucket = Math.floor(t / 3600000) * 3600000;
                if (s.samples.at(-1)?.at === bucket)
                    s.samples.pop();
                s.samples.push({ at: bucket, v: Math.round(current.valence) });
                s.samples = s.samples.filter((p) => p.at >= t - 7 * DAY).slice(-48);
            }
            s.last.wish = /下次|改天|以后一起|有空一起|想和你/.test(text);
            s.last.goodnight = /晚安|睡了|睡觉了|睡啦/.test(text);
            for (const k of names) {
                if (!rules[k].test(text))
                    continue;
                s.last.cues.push(k);
                if (s.blocked.includes(k))
                    continue;
                if (Object.hasOwn(topics, k)) {
                    s.last.topics.push(k);
                    if (!group && s.last.wish)
                        s.pending = { key: k, at: t };
                }
                const dates = (s.evidence[k] = (s.evidence[k] || []).filter((d) => d >= day(t - 29 * DAY)));
                if (dates.includes(today))
                    continue;
                dates.push(today);
                if (dates.length === (Object.hasOwn(topics, k) ? 2 : 3))
                    change(s, t, k + ' · ' + dates.length + (group ? ' 天群内互动' : ' 天本人互动'));
            }
        }
        save(scope, s);
    };
}
function createCommand({ isClosed, supported, read, store, snapshot, change, stop, save, writeAudit, }) {
    return function command(scope, action = '', key = '', t = Date.now()) {
        const group = groupScope(scope);
        if (isClosed() || !supported(scope))
            return '仅支持当前主人私聊或已授权群聊。';
        if (group && ['联动', '断开'].includes(action))
            return '群成长独立保存，不与私聊 MOD 联动。';
        let s = read(scope);
        if (action === '清空' && key === '确认') {
            store.remove(scope);
            return '已清除本会话的成长档案。普通记忆及 MOD 手记分别管理。';
        }
        if (group && !s && action !== '本群开启')
            return '仅支持由主人在本群发送 /成长 本群开启。';
        if (group && action === '本群开启')
            action = '开启';
        if (!s && action !== '开启')
            return '尚未开启。' + help;
        s ||= { enabled: false, linked: false, evidence: {}, blocked: [], history: [], count: 0 };
        if (group && (!action || action === '状态'))
            return s.enabled ? '本群成长已开启，仅记录类别和日期。' : '本群成长已暂停。';
        if (!action || action === '状态') {
            const v = snapshot(scope, t);
            return [
                v.enabled ? '成长已开启' : '已暂停',
                v.linked ? '已授权哈基米之心' : '未联动 MOD',
                '兴趣 · ' + (v.interests.join('、') || '积累中'),
                '习惯 · ' + (v.habits.join('、') || '积累中'),
                '停用 · ' + (v.blocked.join('、') || '无'),
                help,
            ].join('\n');
        }
        if (action === '开启')
            s.enabled = true;
        else if (action === '暂停') {
            s.enabled = false;
            s.linked = false;
            s.last = null;
            delete s.pending;
        }
        else if (action === '联动' && s.enabled)
            s.linked = true;
        else if (action === '断开') {
            s.linked = false;
            s.last = null;
        }
        else if (action === '撤销' && names.includes(key) && s.evidence[key]?.length) {
            delete s.evidence[key];
            if (s.pending?.key === key)
                delete s.pending;
            if (s.last) {
                s.last.cues = (s.last.cues || []).filter((k) => k !== key);
                s.last.topics = s.last.topics.filter((k) => k !== key);
            }
            change(s, t, '撤销 ' + key + '，从下一次互动重新积累');
        }
        else if (action === '停用' && names.includes(key))
            stop(s, key, t);
        else if (action === '恢复' && s.blocked.includes(key)) {
            s.blocked = s.blocked.filter((x) => x !== key);
            change(s, t, '恢复 ' + key + '，重新积累');
        }
        else
            return help;
        save(scope, s);
        const label = action + (['撤销', '停用', '恢复'].includes(action) ? ' ' + key : '');
        writeAudit('growth_change', 'growth', scope, '', label, t);
        if (group)
            return '本群成长已' + label + '。仅汇总本群话题、表达类别与日期，不带入其他会话。';
        return ('已' +
            label +
            '。' +
            (action === '开启' && !s.linked
                ? '默认不向 MOD 分享。发送 /成长 联动 可向哈基米之心提供兴趣、习惯、日期与心情摘要。'
                : ''));
    };
}
function createGrowthHints({ snapshot, read, supported }) {
    function explain(v, cues) {
        if (!v?.enabled)
            return { reason: '成长已暂停' };
        if (v.quiet)
            return { reason: '短暂安静中，暂不接话' };
        if (!cues)
            return { reason: '近期没有可用的直接互动' };
        const selected = [...v.habits, ...v.interests].find((k) => cues.includes(k));
        if (selected)
            return {
                selected,
                reason: selected +
                    ' · 当前话题匹配，已有 ' +
                    v.evidence[selected].length +
                    (v.group ? ' 天群内互动' : ' 天本人互动'),
            };
        if (cues.some((k) => v.blocked.includes(k)))
            return { reason: '已按用户要求停用' };
        return { reason: cues.length ? '跨天依据不足，继续观察' : '话题不相关，跳过旧习惯' };
    }
    function preview(scope, t = Date.now()) {
        const last = read(scope)?.last;
        const v = snapshot(scope, t, last?.at);
        if (!v)
            return null;
        return explain(v, v.interaction?.cues);
    }
    function hint(scope, text, t = Date.now(), incomingAt = 0) {
        if (!supported(scope) || !text || /别|不要|不喜欢|不想|引用|转发|^[/>]/.test(text))
            return '';
        const v = snapshot(scope, t, incomingAt);
        if (!v?.enabled || !v.interaction || v.quiet)
            return '';
        const cues = v.interaction.cues || [];
        const { selected: k } = explain(v, cues.filter((name) => rules[name]?.test(text)));
        return k
            ? (v.tone === '轻快' ? '可轻快些，保持原角色语气。' : '') +
                (v.group ? '仅代表本群氛围，不据此推断个人喜好。' : '') +
                '本会话跨天出现的线索「' +
                k +
                '」，可顺着当前消息自然回应，不编造往事，不改变角色或权限。'
            : '';
    }
    // Only rank already approved, current-scope topics. No wake or send is scheduled here.
    return { preview, hint };
}
function createTopicSelection({ uidFor, snapshot, read, save, isClosed, store, supported }, preview) {
    function rankTopics(scope, candidates, t = Date.now()) {
        if (groupScope(scope))
            return [];
        if (!uidFor(scope))
            return candidates;
        const v = snapshot(scope, t);
        if (!v)
            return candidates;
        if (v.enabled && v.quiet)
            return [];
        const ranked = [];
        for (const theme of candidates) {
            const matches = Object.keys(topics).filter((k) => theme.includes(k) || topics[k].test(theme));
            if (matches.some((k) => v.blocked.includes(k)))
                continue;
            const score = !v.enabled
                ? 0
                : matches.includes(v.pendingTopic)
                    ? 2
                    : matches.some((k) => v.interests.includes(k))
                        ? 1
                        : 0;
            ranked.push({ theme, score });
        }
        return ranked.sort((a, b) => b.score - a.score).map((x) => x.theme);
    }
    function consumeTopic(scope, theme) {
        if (!uidFor(scope))
            return;
        const s = read(scope);
        const k = s?.pending?.key;
        if (s && k && (theme.includes(k) || topics[k]?.test(theme))) {
            delete s.pending;
            save(scope, s);
        }
    }
    function profiles() {
        if (isClosed())
            return [];
        return store
            .scopes()
            .filter((x) => supported(x.scope))
            .map(({ scope }) => ({ scope, ...snapshot(scope), preview: preview(scope) }));
    }
    return { rankTopics, consumeTopic, profiles };
}
export function createPersonalityGrowth(ports) {
    const ctx = createGrowthContext(ports);
    const { snapshot } = ctx;
    const observe = createObserver(ctx);
    const command = createCommand(ctx);
    const { preview, hint } = createGrowthHints(ctx);
    const { rankTopics, consumeTopic, profiles } = createTopicSelection(ctx, preview);
    return { observe, snapshot, command, hint, profiles, preview, rankTopics, consumeTopic };
}
