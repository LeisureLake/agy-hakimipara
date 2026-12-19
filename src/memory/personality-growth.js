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
const rules = { ...topics, ...habits };
const names = Object.keys(rules);
const help = '/成长 开启、联动、断开、暂停、停用 摄影、恢复 摄影、清空 确认';
export function createPersonalityGrowth({
  db,
  resolveOwnerQq,
  resolveOwnerWechatId,
  writeAudit,
  getGrowthMood,
  isClosed,
}) {
  const uidFor = (scope) => {
    const m = /^(?:(qq|wechat):)?private:(\d{5,24})$/.exec(scope);
    return m && m[2] === (m[1] === 'wechat' ? resolveOwnerWechatId() : resolveOwnerQq()) ? m[2] : '';
  };
  function read(scope) {
    if (isClosed() || !uidFor(scope)) return null;
    const row = db.prepareCached('SELECT state FROM personality_growth WHERE scope=?').get(scope);
    if (!row) return null;
    try {
      const s = JSON.parse(row.state);
      return s &&
        Array.isArray(s.blocked) &&
        Array.isArray(s.history) &&
        s.evidence &&
        typeof s.evidence === 'object'
        ? s
        : null;
    } catch {
      return null;
    }
  }
  function save(scope, s) {
    db.prepareCached(
      'INSERT INTO personality_growth(scope,state) VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET state=excluded.state',
    ).run(scope, JSON.stringify(s));
  }
  function change(s, t, why) {
    s.history.unshift({ at: t, why });
    s.history.length = Math.min(30, s.history.length);
  }
  function stop(s, key, t) {
    if (!names.includes(key) || s.blocked.includes(key)) return;
    s.blocked.push(key);
    delete s.evidence[key];
    change(s, t, '停用 ' + key);
  }
  function observe(scope, uid, text, t) {
    if (
      !scope.includes('private:') ||
      String(uid) !== uidFor(scope) ||
      !uid ||
      !text ||
      text.length > 500 ||
      /^(?:\/|>)|转发|引用|[「」“”"]|他说|她说|原话|\[CQ:/u.test(text)
    )
      return;
    const s = read(scope);
    if (!s?.enabled) return;
    const prior = s.last;
    s.last = { at: t, topics: [], cues: [], wish: false, goodnight: false };
    if (/今天不想聊|现在不想聊|暂时不想聊|先别聊|先忙一会|等会再聊|有点冷场/.test(text)) {
      s.quietUntil = t + 7200000;
    } else if (/别再|不要再|不想聊|别提|别聊|不要提|别这么|别这样|不喜欢/.test(text)) {
      for (const k of names) if (text.includes(k) || rules[k].test(text)) stop(s, k, t);
      if (/别再用[咯喽啦哒]|别这么说|别再这么叫我|不要再这么叫我/.test(text)) stop(s, '俏皮句尾', t);
      if (/别再提这个|别再聊这个|别再开这个玩笑/.test(text) && prior && t >= prior.at && t - prior.at < 600000) {
        for (const k of prior.topics) stop(s, k, t);
      }
    } else {
      const today = day(t);
      if (s.day !== today) {
        s.day = today;
        s.count = 0;
      }
      s.count++;
      const current = getGrowthMood?.();
      if (Number.isFinite(current?.valence)) {
        s.samples ||= [];
        const bucket = Math.floor(t / 3600000) * 3600000;
        if (s.samples.at(-1)?.at === bucket) s.samples.pop();
        s.samples.push({ at: bucket, v: Math.round(current.valence) });
        s.samples = s.samples.filter((p) => p.at >= t - 7 * DAY).slice(-48);
      }
      s.last.wish = /下次|改天|以后一起|有空一起|想和你/.test(text);
      s.last.goodnight = /晚安|睡了|睡觉了|睡啦/.test(text);
      for (const k of names) {
        if (!rules[k].test(text)) continue;
        s.last.cues.push(k);
        if (s.blocked.includes(k)) continue;
        if (Object.hasOwn(topics, k)) s.last.topics.push(k);
        const dates = (s.evidence[k] = (s.evidence[k] || []).filter((d) => d >= day(t - 29 * DAY)));
        if (dates.includes(today)) continue;
        dates.push(today);
        if (dates.length === (Object.hasOwn(topics, k) ? 2 : 3))
          change(s, t, k + ' · ' + dates.length + ' 天本人互动');
      }
    }
    save(scope, s);
  }
  function snapshot(scope, t = Date.now(), incomingAt = 0) {
    const s = read(scope);
    if (!s) return null;
    const evidence = {};
    for (const k of names) {
      const days = (s.evidence[k] || []).filter((d) => d >= day(t - 29 * DAY) && d <= day(t));
      if (days.length && !s.blocked.includes(k)) evidence[k] = days;
    }
    const interaction =
      s.last && s.last.at === incomingAt && t >= incomingAt && t - incomingAt < 600000
        ? { ...s.last, topics: s.last.topics.filter((k) => !s.blocked.includes(k)) }
        : null;
    return {
      enabled: s.enabled,
      linked: s.linked,
      blocked: s.blocked,
      evidence,
      events: s.history,
      samples: (s.samples || []).filter((p) => p.at >= t - 7 * DAY && p.at <= t),
      interaction,
      quiet: s.quietUntil > t,
      count: s.day === day(t) ? s.count : 0,
      interests: Object.keys(topics).filter((k) => evidence[k]?.length >= 2),
      habits: Object.keys(habits).filter((k) => evidence[k]?.length >= 3),
    };
  }
  function command(scope, action = '', key = '', t = Date.now()) {
    if (isClosed() || !uidFor(scope)) return '仅支持当前主人私聊。';
    let s = read(scope);
    if (action === '清空' && key === '确认') {
      db.prepareCached('DELETE FROM personality_growth WHERE scope=?').run(scope);
      return '已清除本会话的成长档案。普通记忆及 MOD 手记分别管理。';
    }
    if (!s && action !== '开启') return '尚未开启。' + help;
    s ||= { enabled: false, linked: false, evidence: {}, blocked: [], history: [], count: 0 };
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
    if (action === '开启') s.enabled = true;
    else if (action === '暂停') {
      s.enabled = false;
      s.linked = false;
      s.last = null;
    } else if (action === '联动' && s.enabled) s.linked = true;
    else if (action === '断开') {
      s.linked = false;
      s.last = null;
    } else if (action === '停用' && names.includes(key)) stop(s, key, t);
    else if (action === '恢复' && s.blocked.includes(key)) {
      s.blocked = s.blocked.filter((x) => x !== key);
      change(s, t, '恢复 ' + key + '，重新积累');
    } else return help;
    save(scope, s);
    const label = action + (['停用', '恢复'].includes(action) ? ' ' + key : '');
    writeAudit('growth_change', 'growth', scope, '', label, t);
    return (
      '已' +
      label +
      '。' +
      (action === '开启' && !s.linked
        ? '默认不向 MOD 分享。发送 /成长 联动 可向哈基米之心提供兴趣、习惯、日期与心情摘要。'
        : '')
    );
  }
  function explain(v, cues) {
    if (!v?.enabled) return { reason: '成长已暂停' };
    if (v.quiet) return { reason: '短暂安静中，暂不接话' };
    if (!cues) return { reason: '近期没有可用的本人互动' };
    const selected = [...v.habits, ...v.interests].find(k => cues.includes(k));
    if (selected) return { selected, reason: selected + ' · 当前话题匹配，已有 ' + v.evidence[selected].length + ' 天本人互动' };
    if (cues.some(k => v.blocked.includes(k))) return { reason: '已按用户要求停用' };
    return { reason: cues.length ? '跨天依据不足，继续观察' : '话题不相关，跳过旧习惯' };
  }
  function preview(scope, t = Date.now()) {
    const last = read(scope)?.last;
    const v = snapshot(scope, t, last?.at);
    if (!v) return null;
    return explain(v, v.interaction?.cues);
  }
  function hint(scope, text, t = Date.now(), incomingAt = 0) {
    if (!uidFor(scope) || !text || /别|不要|不喜欢|不想|引用|转发|^[/>]/.test(text)) return '';
    const v = snapshot(scope, t, incomingAt);
    if (!v?.enabled || !v.interaction || v.quiet) return '';
    const { selected: k } = explain(v, names.filter(name => rules[name].test(text)));
    return k
      ? '本会话跨天出现的线索「' + k + '」，可顺着当前消息自然回应，不编造往事，不改变角色或权限。'
      : '';
  }
  function profiles() {
    if (isClosed()) return [];
    return db
      .prepareCached('SELECT scope FROM personality_growth')
      .all()
      .filter((x) => uidFor(x.scope))
      .map(({ scope }) => ({ scope, ...snapshot(scope), preview: preview(scope) }));
  }
  return { observe, snapshot, command, hint, profiles, preview };
}
