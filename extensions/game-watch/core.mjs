import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { isMutedText } from './controls.mjs';

export const hash = (s) => createHash('sha256').update(String(s)).digest('hex');

export const games = [
  [1604270, '断箭', /断箭|\bbroken arrow\b/i],
  [730, 'CS2', /\bcs2\b|反恐精英2/i],
  [2507950, '三角洲行动（国际服）', /三角洲行动|三角洲国际服|\bdelta force\b/i],
  [570, 'Dota 2', /\bdota ?2\b|刀塔2/i],
  [553850, '绝地潜兵2', /绝地潜兵 ?2|地狱潜兵 ?2|helldivers ?2/i],
  [394360, '钢铁雄心4', /钢铁雄心[4四]|钢四|hoi4/i],
  [1142710, '全面战争：战锤3', /战锤全战3|全战战锤3|战锤3全战/],
  [1245620, '艾尔登法环', /艾尔登法环|老头环/i],
  [1086940, '博德之门3', /博德之门[3三]|博德3|bg3/i],
  [1172470, 'Apex 英雄', /apex英雄|\bapex\b/i],
  [2073850, 'THE FINALS', /the finals|最终决战/i],
];

export const topics = {
  掉线: [/掉线|断连|断线|掉服|断开连接/, /disconnect|connection (?:loss|lost)|掉线|断线|断开连接/i],
  闪退: [/闪退|崩溃|炸客户端/, /crash|闪退|崩溃/i],
  匹配: [/匹配|排队/, /matchmaking|匹配/i],
  赛季: [/赛季/, /season\b|赛季/i],
  延期: [/延期|跳票|推迟/, /delay|postpon|延期|推迟/i],
  更新: [/更新|补丁|热修/, /patch|update|hotfix|更新|补丁/i],
};

const day = 86400000;

export function gameOf(t) {
  return games.filter(
    ([id, , re]) => re.test(t) || t.includes('steampowered.com/app/' + id + '/') || t.includes('steampowered.com/news/app/' + id + '/'),
  );
}

export function open(file) {
  const db = new DatabaseSync(file, { timeout: 1500 });
  db.exec('CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT)');
  return {
    db,
    get: (k, f) => JSON.parse(db.prepare('SELECT v FROM kv WHERE k=?').get(k)?.v ?? 'null') ?? f,
    put: (k, v) => db.prepare('INSERT OR REPLACE INTO kv VALUES (?,?)').run(k, JSON.stringify(v)),
    close: () => db.close(),
  };
}

export function observe(db, scope, ctx, now = Date.now(), opts = {}) {
  const { sessionKey: k, kind, id, userId, text } = ctx;
  if (kind !== 'group' || !userId || !['qq:group:' + id, 'group:' + id].includes(k) || !scope.includes(hash(id))) return;
  const t = String(text || '').slice(0, 600);
  const key = 'g' + hash(id);
  if (!t || t.startsWith('/')) return;
  if (opts.muted?.length && isMutedText(t, opts.muted)) return;

  const g = db.get(key, { items: {} });
  let hits = gameOf(t);
  const follow = /跟进|帮我盯|有消息.*(?:叫|告诉|提醒)|有结果.*(?:叫|告诉|提醒)|有后续.*(?:叫|告诉|提醒)/;
  const ask = /何时|什么时候|多久|修了|修好|修复|解决|会不会|啥时候|几号|了吗|了没|咋办|有没|有消息|[?？]/;
  const relevant = Object.values(topics).some(([re]) => re.test(t));

  if (!hits.length && now - g.at < 120000 && (relevant || follow.test(t))) hits = games.filter(([i]) => i === g.last);
  if (hits.length !== 1) {
    if (hits.length) {
      g.last = null;
      db.put(key, g);
    }
    return;
  }
  const [i, name] = hits[0];
  if (
    /国服|国区专服|手游|测试服|体验服|主机版/.test(t) ||
    (i === 2507950 && !/国际服|steam|海外服/i.test(t) && !(g.last === i && now - g.at < 120000 && !gameOf(t).length))
  ) {
    g.last = null;
    db.put(key, g);
    return;
  }

  if (opts.autoTrack === false && !g.items[i]?.active) {
    return;
  }

  g.last = i;
  g.at = now;
  const x = (g.items[i] ??= { users: {}, wait: {}, shared: {} });
  if (!x.pinned && now - x.at > 7 * day) {
    x.users = {};
    x.wait = {};
    x.active = false;
  }
  x.at = now;
  const h = hash(id + '-' + userId).slice(0, 16);
  x.users[h] = now;
  x.users = Object.fromEntries(Object.entries(x.users).filter(([, a]) => now - a < 2 * day).slice(-64));
  if (opts.autoTrack !== false && (follow.test(t) || Object.keys(x.users).length >= 2)) x.active = true;
  for (const m of t.matchAll(/\/(?:news\/app\/\d+\/view|announcements\/detail)\/(\d+)/g)) x.shared[m[1]] = now;
  x.shared = Object.fromEntries(Object.entries(x.shared).slice(-30));

  if (opts.autoTrack !== false || x.active) {
    const matches = Object.entries(topics)
      .filter(([, [re]]) => re.test(t))
      .map(([q]) => q);
    if (follow.test(t) && !matches.length) matches.push(...(Object.keys(x.wait).length ? Object.keys(x.wait) : ['更新']));
    if (matches.length) x.previous = matches;
    for (const q of matches) {
      if (q === '更新' && matches.length > 1) continue;
      if (!/[?？]|了吗|了没/.test(t) && !follow.test(t) && /已经修|修好了|已解决|官宣了|已上线|确定延期/.test(t)) {
        delete x.wait[q];
        continue;
      }
      if (ask.test(t) || follow.test(t)) {
        if (!x.wait[q] || now - x.wait[q] > 7 * day) x.wait[q] = now;
      }
    }
  }
  db.put(key, g);
  return { name, active: !!x.active, waiting: Object.keys(x.wait) };
}

export async function feed(id) {
  if (!games.some(([i]) => i === id)) throw Error('未知游戏');
  const r = await fetch('https://store.steampowered.com/feeds/news/app/' + id, {
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw Error('Steam ' + r.status);
  const xml = await r.text();
  const decode = (s) =>
    s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const entries = [];
  for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const url = item.match(/<guid[^>]*>([^<]+)<\/guid>/)?.[1];
    if (!url?.startsWith('https://store.steampowered.com/news/app/' + id + '/view/') || !/\/view\/\d+$/.test(url)) continue;
    const time = Date.parse(item.match(/<pubDate>([^<]+)/)?.[1]);
    const title = decode(item.match(/<title>([^<]+)/)?.[1] || '').slice(0, 140);
    if (!time || !title) continue;
    const body = decode(item.match(/<description>([\s\S]*?)<\/description>/)?.[1] || '');
    const lines = body
      .slice(0, 180000)
      .replace(/<\/(?:p|li|h\d)>|<br\s*\/?>/gi, '\n')
      .replace(/<[^>]{1,500}>/g, ' ')
      .split(/\n|(?<=[。.!?])\s+/)
      .map((s) => decode(s.trim()))
      .filter(Boolean);
    entries.push({ gid: url.split('/').pop(), time, title, url, lines });
  }
  if (!entries.length) throw Error('空公告');
  return entries;
}

export function evidence(v, q) {
  const re = topics[q][1];
  return [v.title, ...v.lines].find(
    (s) =>
      s.length < 600 &&
      re.test(s) &&
      !/(?:not |unfixed|not yet|never |isn't|didn't|still |investigat|working on|known issue|plan to|will fix|aim to|hope to|may |尚未|计划|正在|已知|将修|未修|测试服|test server|beta branch|preview)/i.test(
        s,
      ) &&
      (q === '更新'
        ? /hotfix|patch notes|^Counter-Strike 2 Update$|update \d|更新公告|补丁说明/i.test(s)
        : q === '赛季'
          ? /starts?|begins?|live now|now live|开启|上线/i.test(s) && /\d|now|今日/.test(s)
          : q === '延期'
            ? /delayed|postponed|已延期|推迟至/i.test(s)
            : /\b(?:fixed|resolved|corrected)\b|修复了|已修复|已解决/i.test(s)),
  );
}

export function scan(db, scope, id, news, now = Date.now(), opts = {}) {
  const key = 'feed' + id;
  const old = db.get(key, {});
  const seen = {};
  const out = [];
  if (!news.length) throw Error('空公告');
  for (const v of news) {
    seen[v.gid] = {
      time: v.time,
      proof: Object.fromEntries(
        Object.keys(topics)
          .map((q) => [q, evidence(v, q)])
          .filter(([, s]) => s),
      ),
    };
  }
  for (const group of scope) {
    const k = 'g' + group;
    const g = db.get(k);
    if (!g) continue;
    for (const [i, x] of Object.entries(g.items)) {
      if (!x.pinned && now - x.at > 7 * day) {
        delete g.items[i];
        continue;
      }
      if (+i !== id || !x.active) continue;
      for (const [q, start] of Object.entries(x.wait)) {
        if (!x.pinned && now - start > 7 * day) {
          delete x.wait[q];
          continue;
        }
        if (!Object.keys(old).length) continue;
        const v = news.find(
          (v) =>
            v.time <= now + 300000 &&
            (v.time >= start || (old[v.gid] && v.time > start - 7 * day)) &&
            seen[v.gid].proof[q] &&
            seen[v.gid].proof[q] !== old[v.gid]?.proof[q],
        );
        if (!v) continue;
        if (opts.muted?.length && isMutedText(v.title + ' ' + seen[v.gid].proof[q], opts.muted)) continue;
        if (!x.shared[v.gid]) {
          out.push({
            group,
            game: games.find((a) => a[0] === id)[1],
            topic: q,
            title: v.title,
            url: v.url,
            proof: seen[v.gid].proof[q],
            at: now,
          });
        }
        if (!x.pinned) delete x.wait[q];
      }
    }
    db.put(k, g);
  }
  db.put(key, seen);
  db.put('drafts', [...db.get('drafts', []).filter((x) => now - x.at < 7 * day), ...out].slice(-30));
  return out;
}
