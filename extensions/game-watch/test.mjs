import assert from 'node:assert/strict';
import { open, observe, hash, scan, evidence, games } from './core.mjs';
import { record, merge, spend, keywords } from './topics.mjs';
import {
  getControls,
  saveControls,
  getQuotaPreset,
  activeScope,
  applyPinnedTopics,
  removeTrackedTopic,
  skipPendingItem,
  parseWordList,
  resetLimits,
  peekSpend,
} from './controls.mjs';
import { buildPanelHtml } from './panel.mjs';

const db = open(':memory:');
const scope = [hash(1), hash(2)];
const now = Date.now();
const say = (text, userId = 1, id = 1, kind = 'group', at = now, opts = {}) =>
  observe(db, scope, { text, userId, id, sessionKey: kind + ':' + id, kind }, at, opts);

assert.equal(say('断箭', 1, 3), undefined);
assert.equal(say('断箭', 1, 1, 'private'), undefined);
assert.equal(say('断箭今晚开黑').active, false);
assert.equal(say('断箭再来').active, false);
assert.deepEqual(say('Broken Arrow', 2).waiting, []);
assert.deepEqual(say('掉线什么时候修？', 2).waiting, ['掉线']);
assert.equal(say('断箭', 3, 2).active, false);
assert.equal(say('三角洲行动国服赛季何时上线'), undefined);
assert.equal(say('CS2和断箭'), undefined);
// 测试 autoTrack=false 不会新增关注游戏
assert.equal(say('博德之门3帮我盯一下', 1, 1, 'group', now, { autoTrack: false }), undefined);
assert.equal(say('CS2闪退帮我盯一下').active, true);

const item = (gid, line) => ({ gid, time: now + 100, lines: [line], title: 'Hotfix', url: 'test' });
const poll = (...v) => scan(db, scope, 1604270, v, now + 500);
assert.equal(poll(item('1', 'Fixed disconnects')).length, 0);
assert.equal(poll(item('1', 'Fixed disconnects'), item('2', 'Investigating disconnects')).length, 0);
assert.equal(poll(item('2', 'Fixed disconnects in multiplayer')).length, 1);
assert.equal(poll(item('2', 'Fixed disconnects in multiplayer')).length, 0);
say('断箭掉线修了吗？');
say('https://store.steampowered.com/news/app/1604270/view/33');
assert.equal(poll(item('33', 'Fixed disconnects')).length, 0);
assert.equal(say('断箭', 2, 1, 'group', now + 8 * 86400000).active, false);
assert.equal(evidence(item('4', 'Fixed crashes'), '掉线'), undefined);
assert.equal(db.get('drafts').length, 1);
db.close();
console.log('通过：分群、私聊、多人、上下文、多游戏、区服、autoTrack开关、首次基线、修改、重复、过期');

const d = open(':memory:');
const talk = (text, userId, at = now, opts = {}) => record(d, 'a', { text, userId }, at, opts);
const active = () => d.get('topics:a').list.filter((x) => x.since).map((x) => x.n);
talk('最近看世界杯吗', 1);
talk('世界杯', 1);
assert.deepEqual(active(), []);
talk('世界杯赛程', 2);
assert(active().includes('世界杯'));
// autoTrack 关闭时不新增通用话题
talk('帮我盯一下《三体》', 1, now, { autoTrack: false });
assert(!active().includes('三体'));
// 屏蔽词生效
talk('帮我盯一下《某广告话题》', 1, now, { muted: parseWordList('某广告话题') });
assert(!active().includes('某广告话题'));
talk('帮我盯一下《流浪地球》', 1);
assert(active().includes('流浪地球'));
assert.deepEqual(keywords('密码 abcdefg'), []);

const v = { time: now + 1, title: '世界杯赛程正式公布', source: '中新网体育', url: 'https://www.chinanews.com.cn/1' };
merge(d, ['a', 'b'], [v], now + 100);
assert.equal(d.get('cards:a').length, 0);
const next = { ...v, title: '世界杯决赛结果公布', url: v.url + '2' };
merge(d, ['a', 'b'], [next], now + 200);
merge(d, ['a', 'b'], [next], now + 300);
assert.equal(d.get('cards:a').length, 1);
assert.equal(d.get('cards:b').length, 0);

// 开关与档位测试
const testGroups = [
  { key: 'g1', hash: 'a', label: '群1', defaultOn: true },
  { key: 'g2', hash: 'b', label: '群2', defaultOn: false },
];
let ctl = getControls(d, testGroups);
assert.equal(ctl.enabled, true);
assert.deepEqual(activeScope(ctl, testGroups), ['a']);
ctl = saveControls(d, { groupOn: { g2: true }, quotaMode: 'saver', tellCat: false }, testGroups);
assert.deepEqual(activeScope(ctl, testGroups), ['a', 'b']);
assert.equal(ctl.tellCat, false);
assert.equal(getQuotaPreset(ctl).tellPerDay, 3);

// 常驻必盯与手动删话题、跳过单条消息测试
applyPinnedTopics(d, ['a'], '显卡, 断箭', games, now);
assert(d.get('topics:a').list.some((x) => x.n === '显卡' && x.pinned));
assert(d.get('ga').items[1604270].pinned);
assert.equal(removeTrackedTopic(d, ['a'], '显卡', games), true);
assert(!d.get('topics:a').list.some((x) => x.n === '显卡'));
assert.equal(skipPendingItem(d, 'cards:a', next.url), true);
assert.equal(d.get('cards:a')[0].skipped, true);

for (let i = 0; i < 9; i++) assert.equal(spend(d, 'mcp', 8, 86400000, now), i < 8);
assert.equal(peekSpend(d, 'mcp', 86400000, now), 8);
resetLimits(d);
assert.equal(peekSpend(d, 'mcp', 86400000, now), 0);

assert(buildPanelHtml().includes('hakimi-ext-action'));
d.close();
console.log('通过：分群开关、功能开关、来源开关、省流档位、常驻必盯、屏蔽词、删话题、跳过推送、清零计数、面板渲染');

