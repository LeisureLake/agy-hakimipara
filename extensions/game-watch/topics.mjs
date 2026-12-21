import { hash, gameOf, open, games, feed, scan } from './core.mjs';
import {
  getControls,
  getQuotaPreset,
  activeScope,
  parseWordList,
  isMutedText,
  applyPinnedTopics,
} from './controls.mjs';

const H = 3600000;
const D = 24 * H;

export const sources = [
  ['IT之家', 'https://www.ithome.com/rss/', 'www.ithome.com', 'ithome'],
  ['中新网', 'https://www.chinanews.com.cn/rss/scroll-news.xml', 'www.chinanews.com.cn', 'chinanews'],
  ['中新网体育', 'https://www.chinanews.com.cn/rss/sports.xml', 'www.chinanews.com.cn', 'sports'],
  ['36氪', 'https://www.36kr.com/feed', '36kr.com', 'kr36'],
];

export const norm = (s) => s.normalize('NFKC').toLowerCase().replace(/\s/g, '');

const stop =
  /^(这个|那个|今天|明天|昨天|最近|现在|大家|什么|感觉|问题|消息|时候|可以|关注|还有|知道|没有|真是|已经|看看|就是|上市|发布|更新|这么|怎么|一下|还是|可能|一个|真的|看到|出了|基米|有没有|是不是|什么时候|哈哈+|中国|最新|全球|官方|今晚|结果|这么多|游戏|新闻|自己|今年|明年|时间|对于|我们|他们|你们|事情|年度|认为|表示|关于|如果|但是|所以|应该|有点|因为|目前|终于|觉得|都是|开始|后续|多少|相关|重大|正在|出现|之后|之前|现在|the|and|for|are|this|that|with|https?|www|com|qq)$/i;

const seg = new Intl.Segmenter('zh', { granularity: 'word' });

export function keywords(raw, news = [], muted = []) {
  if (/密码|验证码|电话|住址|账号|身份证|邮箱|密钥|token|@\S|[0-9]{6}/i.test(raw)) return [];
  const t = raw.replace(/https?:\/\/\S+/gi, ' ').slice(0, 320);
  const hits = new Set();
  function add(s) {
    const n = norm(s);
    if (
      n.length >= 2 &&
      n.length <= 24 &&
      !stop.test(n) &&
      /^[\p{L}\d.+-]+$/u.test(n) &&
      /\p{L}/u.test(n) &&
      !gameOf(n).length &&
      !/^(?:哈哈|我的|他的|她的|你们|我们)/.test(n) &&
      !isMutedText(n, muted)
    ) {
      hits.add(n);
    }
  }
  for (const m of t.matchAll(/[《「#]([^》」#，。！？\n]{2,24})[》」#]/g)) add(m[1]);
  for (const m of t.matchAll(/(?:跟进|关注一下|帮我盯着|帮我盯一下|追踪)\s*([\p{L}\d .+-]{2,24}?)(?=的|有消息|有结果|[，。！？!?]|$)/gu))
    add(m[1]);
  for (const m of t.matchAll(/\b[A-Za-z][\w.+-]{1,16}(?:\s?\d{1,4})?\b/g)) add(m[0]);
  for (const m of t.matchAll(
    /世界杯|演唱会|发布会|漫展|新能源车|新能源|车展|篮球|羽毛球|乒乓球|足球|英超|欧冠|中超|高铁|春运|台风|机票|航天|动漫|电影|电竞|显卡|耳机|相机|无人机|机器人|人工智能|大模型|芯片|苹果|小米|华为|比亚迪|特斯拉|英伟达|任天堂|索尼|微软|哪吒|周杰伦|故宫|音乐节/g,
  ))
    add(m[0]);
  const words = [...seg.segment(t)].filter((x) => x.isWordLike).map((x) => x.segment);
  const titles = news.map((v) => norm(v.title));
  for (const s of words) if (s.length >= 2 && titles.some((x) => x.includes(norm(s)))) add(s);
  for (const s of words)
    if (s.length >= 3 || /显卡|苹果|华为|小米|英伟达|安卓|微软|联赛|欧冠|高考|航天|票房|电影|赛程|春运|演唱会|漫展|动车|高铁|台风|卫星/.test(s))
      add(s);
  return [...hits].slice(0, 5);
}

export function record(db, h, ctx, now = Date.now(), opts = {}) {
  const t = String(ctx.text || '').slice(0, 600);
  if (!t || t.startsWith('/') || !ctx.userId) return;
  const key = 'topics:' + h;
  const data = db.get(key, { list: [], links: [] });
  data.list = data.list.filter((x) => x.pinned || now - x.at < 7 * D);
  for (const m of t.matchAll(/https?:\/\/[\w.-]+\/[\w./%-]+/gi)) data.links.push(hash(m[0]));
  data.links = data.links.slice(-50);

  if (opts.autoTrack === false || (opts.muted?.length && isMutedText(t, opts.muted))) {
    db.put(key, data);
    return;
  }

  const u = hash(h + ':' + ctx.userId).slice(0, 16);
  const names = keywords(t, db.get('headlines', []), opts.muted || []);
  for (const n of names) {
    let x = data.list.find((v) => v.n === n);
    if (!x) {
      x = { n, users: {} };
      data.list.push(x);
    }
    x.at = now;
    x.users[u] = now;
    x.users = Object.fromEntries(Object.entries(x.users).filter(([, a]) => now - a < 48 * H).slice(-16));
    if (!x.since && (Object.keys(x.users).length >= 2 || (/跟进|帮我盯|追踪|关注一下/.test(t) && names[0] === n))) x.since = now;
  }
  data.list.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || Number(!!b.since) - Number(!!a.since) || b.at - a.at);
  data.list = data.list.slice(0, 64);
  db.put(key, data);
}

export function parse(xml, [source, , host]) {
  const get = (s, k) =>
    (s.match(new RegExp('<' + k + '>([\\s\\S]*?)</' + k + '>', 'i'))?.[1] || '')
      .replace(/^<!\[CDATA\[|\]\]>$/g, '')
      .replace(/&amp;/g, '&')
      .trim();
  const a = [];
  for (const [, s] of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    try {
      const u = new URL(get(s, 'link'));
      const time = Date.parse(get(s, 'pubDate'));
      const title = get(s, 'title').replace(/<[^>]*>/g, '').slice(0, 140);
      if (u.protocol !== 'https:' || u.host !== host || u.username || u.password || !time || !title) continue;
      a.push({ title, time, source, url: u.origin + u.pathname });
    } catch {}
  }
  if (!a.length) throw Error('empty');
  return a.slice(0, 80);
}

export function merge(db, scope, items, now = Date.now(), opts = {}) {
  const prior = db.get('headlines', []);
  const fresh = items.filter((v) => v.time <= now + 60000 && now - v.time < 7 * D);
  const seen = new Set(prior.map((v) => v.url));
  const maxPerDay = opts.cardsPerGroupDay ?? 3;
  const muted = opts.muted || [];

  for (const h of scope) {
    const data = db.get('topics:' + h, { list: [], links: [] });
    const active = data.list.filter((x) => x.since && (x.pinned || now - x.at < 7 * D)).slice(0, 8);
    const key = 'cards:' + h;
    const cards = db.get(key, []).filter((c) => now - c.time < 7 * D);
    for (const v of fresh) {
      if (isMutedText(v.title, muted)) continue;
      const n = norm(v.title);
      const hit = active.find((x) => v.time > x.since && n.includes(x.n));
      if (
        !prior.some((p) => p.source === v.source) ||
        !hit ||
        seen.has(v.url) ||
        data.links.includes(hash(v.url)) ||
        cards.some((c) => c.url === v.url || norm(c.title) === n) ||
        /传闻|爆料|网传|疑似|辟谣前|据传|或将|有望|曝光|未经证实/.test(v.title)
      )
        continue;
      if (cards.filter((c) => now - c.added < D).length >= maxPerDay) break;
      cards.push({ ...v, topic: hit.n, added: now });
    }
    db.put(key, cards.slice(-24));
  }
  db.put(
    'headlines',
    [...new Map([...prior, ...fresh].filter((v) => now - v.time < 7 * D).map((v) => [v.url, v])).values()]
      .sort((a, b) => b.time - a.time)
      .slice(0, 500),
  );
}

export function spend(db, key, max, interval, now = Date.now()) {
  const k = 'limit:' + key;
  const a = db.get(k, []).filter((t) => now - t < interval);
  if (a.length >= max) return false;
  db.put(k, [...a, now]);
  return true;
}

export function tx(file, fn) {
  const db = open(file);
  try {
    db.db.exec('BEGIN IMMEDIATE');
    const ret = fn(db);
    db.db.exec('COMMIT');
    return ret;
  } finally {
    db.close();
  }
}

export async function refresh(file, fallbackScope = [], opts = {}) {
  const groups = opts.groups || [];
  const plan = tx(file, (db) => {
    const controls = getControls(db, groups);
    if (!controls.enabled && !opts.force) return null;
    const preset = getQuotaPreset(controls);
    const allowed = opts.force
      ? spend(db, 'forceFetch', 1, 15000)
      : spend(db, 'fetch', 1, preset.fetchIntervalMs);
    if (!allowed) return null;

    const scope = groups.length ? activeScope(controls, groups) : fallbackScope;
    if (!scope.length) return null;

    applyPinnedTopics(db, scope, controls.pinnedTopics, games);

    const ids = new Set();
    if (controls.sourceOn.steam !== false) {
      for (const h of scope) {
        const g = db.get('g' + h, { items: {} });
        for (const [id, x] of Object.entries(g.items)) {
          if (!x.pinned && Date.now() - x.at > 7 * D) delete g.items[id];
          else if (x.active) ids.add(+id);
        }
        db.put('g' + h, g);
      }
    }
    for (const h of scope) {
      const a = db.get('topics:' + h);
      if (a) {
        a.list = a.list.filter((x) => x.pinned || Date.now() - x.at < 7 * D);
        db.put('topics:' + h, a);
      }
    }
    const all = [...ids];
    const i = db.get('offset', 0) % Math.max(1, all.length);
    db.put('offset', i + 3);
    const jobs = controls.sourceOn.steam !== false ? all.slice(i).concat(all.slice(0, i)).slice(0, 3) : [];
    const activeSources = sources.map((s) => ({ spec: s, enabled: controls.sourceOn[s[3]] !== false }));
    return {
      scope,
      jobs,
      activeSources,
      cardsPerGroupDay: preset.cardsPerGroupDay,
      muted: parseWordList(controls.mutedWords),
    };
  });
  if (!plan) return null;

  const results = await Promise.allSettled(
    plan.activeSources.map(async ({ spec, enabled }) => {
      if (!enabled) return null;
      const r = await fetch(spec[1], { redirect: 'error', signal: AbortSignal.timeout(7000) });
      if (!r.ok) throw Error();
      return parse(await r.text(), spec);
    }),
  );
  const reports = await Promise.allSettled(plan.jobs.map((id) => feed(id)));

  return tx(file, (db) => {
    const controls = getControls(db, groups);
    if (!controls.enabled && !opts.force) return null;
    const rssItems = results.flatMap((x) => (x.status === 'fulfilled' && Array.isArray(x.value) ? x.value : []));
    if (rssItems.length) {
      merge(db, plan.scope, rssItems, Date.now(), {
        cardsPerGroupDay: plan.cardsPerGroupDay,
        muted: plan.muted,
      });
    }
    reports.forEach((x, i) => {
      if (x.status === 'fulfilled' && x.value) {
        scan(db, plan.scope, plan.jobs[i], x.value, Date.now(), { muted: plan.muted });
      }
    });
    const enabledErrs =
      results.filter((x, idx) => plan.activeSources[idx].enabled && x.status === 'rejected').length +
      reports.filter((x) => x.status === 'rejected').length;
    const status = {
      time: Date.now(),
      sources: results.map((x, idx) =>
        !plan.activeSources[idx].enabled ? -1 : x.status === 'fulfilled' ? (x.value?.length || 0) : 0,
      ),
      steam: controls.sourceOn.steam === false ? -1 : reports.filter((x) => x.status === 'fulfilled' && x.value).length,
      errors: enabledErrs,
    };
    db.put('health', status);
    return status;
  });
}
