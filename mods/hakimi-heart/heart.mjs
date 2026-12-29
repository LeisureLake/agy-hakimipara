const HOUR = 3600000;
const DAY = 24 * HOUR;
export const date = (t) => new Date(t + 8 * HOUR).toISOString().slice(0, 10);
const hour = (t) => new Date(t + 8 * HOUR).getUTCHours();
const themes = [
    ['摄影', /摄影|拍照|夜景|构图|相机|月亮/, '拿窗框当取景器，给傍晚拍一张照片', '挂满月亮底片的暗房'],
    ['音乐', /听歌|旋律|音乐|吉他|钢琴|唱歌/, '给今天的雨声配一段前奏', '会随着脚步弹琴的楼梯'],
    ['美食', /做饭|晚饭|下厨|甜品|蛋糕|好吃|咖啡/, '试着给热可可加一点橙皮', '飘着面包香的云朵厨房'],
    ['星空', /星星|星空|银河|天文|流星/, '给看见的三颗星取名字', '开往银河的小火车'],
    ['散步', /散步|跑步|夜跑|骑行|爬山|旅行/, '画一张只标树和长椅的小地图', '沿河缓缓移动的街道'],
    ['阅读', /小说|看书|读书|故事|图书馆/, '把今天最喜欢的一句话做成书签', '长出叶子的书架'],
    ['水族', /小鱼|鱼缸|水草|养鱼|水族/, '看看水草的影子像不像小森林', '有鱼群从窗前游过的小屋'],
    ['绘画', /画画|绘画|水彩|涂鸦|插画/, '只用两种颜色画一片晚霞', '会把天空染色的画室'],
];
// A related curiosity is a role-play suggestion. It never counts as user evidence.
const branches = {
    摄影: '星空',
    星空: '摄影',
    音乐: '绘画',
    绘画: '音乐',
    美食: '阅读',
    阅读: '散步',
    散步: '水族',
    水族: '绘画',
};
const signals = [
    [/辛苦了|没关系|原谅|别难过/, '宽慰', 24, 0],
    [/委屈|难过|伤心|不开心|对不起|对你失望/, '低落', -28, 0],
    [/笨蛋|讨厌你|不理你|走开/, '委屈', -34, 0],
    [/喜欢你|抱抱|可爱|亲亲|想你了/, '害羞', 18, 42],
    [/开心|谢谢|太好啦|真棒|哈哈|好耶/, '开心', 25, 0],
];
const patterns = [
    ['俏皮句尾', /^[\p{Script=Han}]{2,8}[咯喽啦哒][！!。~～]*$/u, '可以顺着对方的句尾轻轻接梗'],
    ['睡前道别', /晚安|睡啦|睡觉了/, '简短道晚安，别追问'],
    ['到家报平安', /到家了|到家咯|回家啦/, '自然欢迎对方回家'],
    ['早安招呼', /早安|早上好|早呀/, '用熟悉的语气打招呼'],
];
export function fresh(t) {
    return {
        enabled: true,
        day: date(t),
        count: 0,
        today: [],
        mood: { v: 0, b: 0, at: t },
        topics: {},
        habits: {},
        wishes: [],
        blocked: [],
        diary: [],
        events: [],
        sleep: 0,
        dream: '',
        dreamDay: '',
        shareAt: 0,
        hintAt: 0,
        yesterdayMood: null,
        wishMeta: {},
        proactiveDay: '',
        proactiveCount: 0,
    };
}
function note(s, t, why) {
    s.events.unshift({ at: t, why });
    s.events.length = Math.min(40, s.events.length);
}
export function mood(s, t) {
    if (s.hybrid || !s.mood)
        return s.host?.mood || { name: s.host ? '心情未开启' : '等待主体同步', v: 0, energy: 0 };
    const factor = 2 ** (-Math.max(0, t - s.mood.at) / (2 * HOUR));
    let v = Math.round(s.mood.v * factor);
    const b = Math.round(s.mood.b * factor);
    // 情绪连续性：次日上午若尚无新强波动，温和继承昨日余韵的 30%
    const ym = s.yesterdayMood;
    if (ym && Math.abs(v) < 8 && hour(t) >= 5 && hour(t) < 12 && ym.day === date(t - DAY)) {
        v = Math.round(v + (Number(ym.v) || 0) * 0.3);
    }
    const name = v < -12 ? (s.mood.cause === '委屈' ? '委屈' : '低落') : b > 14 ? '害羞' : v > 12 ? '开心' : '平静';
    return { v, b, name, ...(ym ? { carryoverFrom: ym.name } : {}) };
}
export function isInDndWindow(t, c = {}) {
    if (c.dndEnabled === false)
        return false;
    const start = Number.isFinite(Number(c.dndStartHour))
        ? Math.max(0, Math.min(23, Math.round(Number(c.dndStartHour))))
        : 23;
    const end = Number.isFinite(Number(c.dndEndHour))
        ? Math.max(0, Math.min(23, Math.round(Number(c.dndEndHour))))
        : 7;
    if (start === end)
        return false;
    const h = hour(t);
    return start > end ? h >= start || h < end : h >= start && h < end;
}
function active(s, table, t, n) {
    if (s.hybrid)
        return (s.host?.[table === 'topics' ? 'interests' : 'habits'] || []).filter((k) => !s.blocked.includes(k));
    const cutoff = date(t - 29 * DAY);
    return Object.keys(s[table]).filter((k) => !s.blocked.includes(k) && (s[table][k]?.filter((d) => d >= cutoff).length ?? 0) >= n);
}
function interests(s, t) {
    if (s.hybrid)
        return active(s, 'topics', t, 2);
    return active(s, 'topics', t, 2).sort((a, b) => (s.topics[b]?.at(-1) ?? '').localeCompare(s.topics[a]?.at(-1) ?? ''));
}
function remember(s, table, k, t, n) {
    if (s.blocked.includes(k))
        return;
    const days = (s[table][k] = (s[table][k] || []).filter((d) => d >= date(t - 29 * DAY)));
    if (days.at(-1) === date(t))
        return;
    days.push(date(t));
    if (days.length === n)
        note(s, t, k + ' · ' + days.length + ' 天本人互动，形成' + (table === 'topics' ? '兴趣' : '习惯'));
}
function finishDay(s, t) {
    const focus = s.today.filter((k) => !s.blocked.includes(k)).join('、');
    const changes = s.events
        .filter((e) => date(e.at) === s.day)
        .slice(0, 3)
        .reverse()
        .map((e) => e.why);
    const idea = thought(s, Date.parse(s.day + 'T20:00:00+08:00'));
    const line = '今天听到 ' +
        s.count +
        ' 条消息。' +
        (focus ? '我还惦记着' + focus + '。' : '') +
        changes.join('。') +
        (idea ? '\n给明天留个念头：' + idea[2] + '。' : '');
    if (s.count || changes.length) {
        s.diary.unshift({ day: s.day, line });
        s.diary = s.diary.slice(0, 30);
    }
    if (!s.hybrid && s.mood) {
        const endMood = mood(s, Date.parse(s.day + 'T23:00:00+08:00'));
        s.yesterdayMood = Math.abs(endMood.v) >= 10 ? { day: s.day, name: endMood.name, v: endMood.v } : null;
    }
    s.day = date(t);
    s.count = 0;
    s.today = [];
}
export function advance(s, t, c = {}) {
    if (!s.enabled)
        return;
    if (date(t) > s.day)
        finishDay(s, t);
    if (s.sleep && t - s.sleep > 36 * HOUR)
        s.sleep = 0;
    if (s.sleep && t - s.sleep >= 4 * HOUR && hour(t) >= 5 && hour(t) < 22) {
        const since = s.sleep;
        s.sleep = 0;
        if (c.dreams === false || t - since > 36 * HOUR)
            return;
        const pieces = themes.filter(([k]) => !s.blocked.includes(k) && (s.topics[k]?.at(-1) ?? '') >= date(t - 2 * DAY));
        if (!pieces.length)
            return;
        const i = Math.floor((t + 8 * HOUR) / DAY) % pieces.length;
        const a = pieces[i], b = pieces[(i + 1) % pieces.length];
        if (!a || !b)
            return;
        s.dream =
            '梦见我走进了' +
                a[3] +
                '，' +
                (a === b ? '口袋里藏着一枚会发光的纽扣。' : '门后居然是' + b[3] + '。');
        s.dreamDay = date(t);
        s.dreams = [
            { day: s.dreamDay, line: s.dream },
            ...(s.dreams || []).filter((d) => d.day !== s.dreamDay),
        ].slice(0, 14);
        s.dreamTold = false;
        note(s, t, '醒来 · 从' + [...new Set([a[0], b[0]])].join('、') + '拼出一场梦');
    }
}
export function revoke(s, k, t) {
    if (![...themes, ...patterns].some(([name]) => name === k))
        return false;
    delete s.topics[k];
    delete s.habits[k];
    s.wishes = s.wishes.filter((x) => x !== k);
    s.today = s.today.filter((x) => x !== k);
    if (!s.blocked.includes(k))
        s.blocked.push(k);
    s.dream = '';
    s.pending = null;
    note(s, t, '停用 ' + k + '，不再学习或提起');
    return true;
}
export function observe(s, text, t, c = {}) {
    advance(s, t, c);
    if (!s.enabled ||
        !text ||
        text.length > 500 ||
        /^(?:\/|>|转发|引用)|\[CQ:|[「」“”"]|他说|她说|原话/.test(text))
        return;
    s.count++;
    if (/今天不想聊|现在不想聊|暂时不想聊|先别聊/.test(text)) {
        s.quietUntil = t + 2 * HOUR;
        return;
    }
    if (/别再|不要再|不想聊|别提|别聊|不要提|别这么|别这样|不喜欢/.test(text)) {
        for (const [k, re] of [...themes, ...patterns])
            if (text.includes(k) || re.test(text))
                revoke(s, k, t);
        if (/这么|这样|这个|这个话题/.test(text) && s.last && t - s.last.at < 2 * HOUR)
            revoke(s, s.last.k, t);
        return;
    }
    if (/晚安|睡了|睡觉了|睡啦/.test(text))
        s.sleep = t;
    else if (s.sleep && /醒了|早上好|早安|睡不着/.test(text))
        s.sleep = 0;
    const hit = !s.hybrid && signals.find(([re]) => re.test(text));
    if (hit && (!s.lastMood || t - s.lastMood >= 60000)) {
        const prev = mood(s, t);
        s.mood = {
            v: Math.max(-70, Math.min(70, prev.v + hit[2])),
            b: Math.min(70, (prev.b ?? 0) + hit[3]),
            at: t,
            cause: hit[1],
        };
        s.lastMood = t;
        note(s, t, '互动线索 · ' + hit[1] + '，心情由' + prev.name + '变为' + mood(s, t).name);
    }
    for (const [k, re] of themes)
        if (re.test(text) && !s.blocked.includes(k)) {
            if (s.hybrid)
                s.topics[k] = [date(t)]; // one day stamp, only for dream fragments
            else
                remember(s, 'topics', k, t, 2);
            if (!s.today.includes(k))
                s.today.push(k);
            if (/下次|改天|以后一起|有空一起|想和你/.test(text) && !s.wishes.includes(k)) {
                s.wishes.push(k);
                s.wishMeta = s.wishMeta && typeof s.wishMeta === 'object' ? s.wishMeta : {};
                s.wishMeta[k] = { createdAt: t, remindedAt: 0 };
                note(s, t, '记下一件想一起做的事 · ' + k);
            }
        }
    if (!s.hybrid)
        for (const [k, re] of patterns)
            if (re.test(text))
                remember(s, 'habits', k, t, 3);
}
function thought(s, t) {
    const pool = [...new Set([...s.wishes, ...interests(s, t)])].filter((k) => !s.blocked.includes(k) && !s.host?.blocked.includes(k));
    if (!pool.length)
        return null;
    const ordinal = Math.floor((t + 8 * HOUR) / DAY);
    const k = pool[ordinal % pool.length];
    if (!k)
        return null;
    const related = branches[k];
    if (related &&
        !s.host?.blocked.includes(related) &&
        !s.blocked.includes(related) &&
        !s.wishes.includes(k) &&
        Math.floor(ordinal / pool.length) % 3 === 1) {
        const next = themes.find(([name]) => name === related);
        if (!next)
            return null;
        return [related, next[1], '从' + k + '试着了解' + related + '，' + next[2]];
    }
    const idea = themes.find(([name]) => name === k);
    if (!idea)
        return null;
    const variant = Math.floor(ordinal / pool.length) % 3;
    const project = [
        idea[2],
        '做一张关于' + k + '的小卡片，挑一种最适合它的颜色',
        '收集三个和' + k + '有关的声音，拼成一段小故事',
    ][variant];
    return [k, idea[1], project ?? idea[2]];
}
export function view(s, t) {
    const idea = thought(s, t);
    return {
        enabled: s.enabled,
        mood: mood(s, t),
        hybrid: !!s.hybrid,
        linked: !!s.host,
        sleeping: s.host?.sleeping ?? !!s.sleep,
        interests: interests(s, t),
        habits: active(s, 'habits', t, 3),
        wishes: s.wishes,
        blocked: s.blocked,
        diary: s.diary,
        dreams: s.dreams || [],
        samples: s.host?.samples || [],
        events: [...(s.host?.events || []), ...s.events].sort((a, b) => b.at - a.at).slice(0, 40),
        evidence: s.hybrid ? s.host?.evidence || {} : { ...s.topics, ...s.habits },
        dream: s.dreamDay === date(t) ? s.dream : '',
        thought: idea ? '我有点想' + idea[2] + '。' : '今天还想多听听你的近况。',
        count: s.count,
        yesterdayMood: s.yesterdayMood || null,
        proactiveToday: s.proactiveDay === date(t) ? Number(s.proactiveCount) || 0 : 0,
    };
}
export function beforeWake(s, ctx, t) {
    const c = ctx.config || {};
    advance(s, t, c);
    s.pending = null;
    if (!s.enabled ||
        c.hints === false ||
        s.sleep ||
        t < (s.quietUntil ?? -Infinity) ||
        t - s.hintAt < 10 * 60000)
        return {};
    const v = view(s, t), text = String(ctx.recentUserText || '')
        .split('\n')
        .at(-1)
        ?.trim() ?? '';
    const lines = [];
    if (ctx.reason === 'proactiveCheck') {
        const maxPerDay = Math.max(1, Math.min(5, Math.round(Number(c.maxProactivePerDay) || 1)));
        const todayStr = date(t);
        const sentToday = s.proactiveDay === todayStr ? Number(s.proactiveCount) || 0 : 0;
        if (!c.share ||
            c.proactiveMuted === true ||
            isInDndWindow(t, c) ||
            sentToday >= maxPerDay ||
            ctx.unreadCount ||
            t - s.shareAt < 24 * HOUR ||
            ['委屈', '低落'].includes(v.mood.name))
            return {};
        const idea = thought(s, t);
        if (!idea)
            return {};
        const overdueWish = (s.wishes || []).find((wk) => {
            const meta = s.wishMeta?.[wk];
            return (meta &&
                t - (Number(meta.createdAt) || 0) >= 3 * DAY &&
                t - (Number(meta.remindedAt) || 0) >= 7 * DAY);
        });
        if (overdueWish) {
            lines.push(`未完成的心愿提醒：之前约定过一起「${overdueWish}」，若对方此刻有空可轻声提起一次，不催促。`);
            const reminder = s.wishMeta[overdueWish];
            if (reminder)
                reminder.remindedAt = t;
        }
        else {
            lines.push('可选的生活灵感：想' +
                idea[2] +
                '。只能说是设想，不能说真的经历过；若已有安排、对方在忙或不合适就忽略。');
        }
        s.pending = { k: overdueWish || idea[0], at: t, kind: 'share' };
        s.shareAt = t;
        s.proactiveDay = todayStr;
        s.proactiveCount = sentToday + 1;
    }
    else {
        if (!ctx.unreadCount || !text || /别|不要|不喜欢|不想|引用|转发|^[/>]/.test(text))
            return {};
        const habit = !s.hybrid && patterns.find(([k, re]) => v.habits.includes(k) && re.test(text));
        if (habit) {
            lines.push(habit[2]);
            s.pending = { at: t, k: habit[0], kind: 'habit' };
        }
        if (v.dream && !s.dreamTold && c.dreams !== false && /梦|早安|早上好/.test(text)) {
            lines.push('可顺口说起这场虚构的梦，明确是梦：' + v.dream);
            s.dreamTold = true;
        }
        if (!s.hybrid && v.mood.name !== '平静')
            lines.push('此刻略感' + v.mood.name + '，只微调语气，不要求安慰，不给对方压力。');
        const related = !s.hybrid && themes.find(([k, re]) => v.interests.includes(k) && re.test(text));
        if (related && !habit) {
            lines.push('最近对' + related[0] + '感兴趣，可接着聊，别编造往事。');
            s.pending = { k: related[0], at: t, kind: 'interest' };
        }
    }
    if (!lines.length)
        return {};
    s.hintAt = t;
    return { extraPrompt: '【哈基米之心 · 仅作表达参考，服从原角色和会话规则】' + lines.join(' ') };
}
