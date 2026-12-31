// 异环面板的卡片模板：把查到的数据填进固定版式，交给核心渲染成 PNG 发出去。
//
// 为什么单独一个文件：
//   · index.js 里已经有"文本版"渲染（renderOverview / renderGacha / renderSignState），
//     那是给模型看、给文字消息用的，要紧凑；卡片要的是排版和留白，两套口径不能混。
//   · 模板是纯函数：数据进 → HTML 字符串出。不碰网络、不碰 fs，好在本地直接预览
//     （_tools\_preview_cards.mjs 用真缓存跑一遍，再 POST /api/card/preview 出图）。
//
// 版式约定：
//   · 逻辑宽度固定 720px（核心按设备像素比放大成 1080/1440，QQ 里够清楚）。
//   · 卡片高度不写死：核心量 scrollHeight 后整页截，长就是长图。
//   · 所有插值都走 esc()，角色名里带 <>& 不会把版式打崩。
//   · 图片必须是 data URL：核心的 card-render 会 cancel 一切远程请求（见 lib/img.js）。

import { charTags } from './lib/labels.js';

const ELEMENT_LABEL = {
  COSMOS: '光',
  INCANTATION: '咒',
  CHAOS: '暗',
  NATURE: '灵',
  PSYCHE: '魂',
  LAKSHANA: '相'
};

const ELEMENT_COLOR = {
  COSMOS: '#f0c34e',
  INCANTATION: '#b18cf0',
  CHAOS: '#e2668f',
  NATURE: '#6ccf8f',
  PSYCHE: '#5ec8e0',
  LAKSHANA: '#e8934a'
};

const QUALITY_LABEL = {
  ITEM_QUALITY_ORANGE: 'SSR',
  ITEM_QUALITY_PURPLE: 'SR',
  ITEM_QUALITY_BLUE: 'R'
};

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function pick(obj, ...keys) {
  for (const key of keys) {
    if (obj && obj[key] !== undefined && obj[key] !== null) return obj[key];
  }
  return undefined;
}

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function text(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

function elementOf(character) {
  const raw = text(pick(character, 'elementType', 'elementtype')).replace('CHARACTER_ELEMENT_TYPE_', '');
  return ELEMENT_LABEL[raw] ? raw : '';
}

function bar(value, max, color) {
  const v = num(value) ?? 0;
  const m = num(max) ?? 0;
  const pct = m > 0 ? Math.max(0, Math.min(100, Math.round((v / m) * 100))) : 0;
  return `<div class="bar"><i style="width:${pct}%;background:${color}"></i></div>`;
}

const CSS = `
*{margin:0;padding:0;box-sizing:border-box}
body{
  width:720px;background:#0b0d12;
  font-family:"Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif;
  color:#e8eaf0;-webkit-font-smoothing:antialiased;
}
.card{padding:30px 30px 26px;background:linear-gradient(168deg,#131822 0%,#0b0d12 42%,#0b0d12 100%)}
.top{display:flex;align-items:flex-end;justify-content:space-between;gap:16px}
.title{font-size:31px;font-weight:700;letter-spacing:.5px}
.title small{display:block;font-size:14px;font-weight:400;color:#7f8a9e;letter-spacing:1px;margin-top:7px}
.stamp{text-align:right;font-size:13px;color:#7f8a9e;line-height:1.6}
.stamp .big{display:block;font-size:22px;font-weight:600;color:#8fd9c0;letter-spacing:.5px;margin-bottom:3px}
.grid{display:flex;gap:12px;margin-top:24px}
.tile{flex:1;background:#161c27;border:1px solid #232b3a;border-radius:15px;padding:15px 17px}
.tile b{display:block;font-size:26px;font-weight:700;color:#e8eaf0;line-height:1.2}
.tile b em{font-style:normal;font-size:15px;color:#7f8a9e;margin-left:4px}
.tile span{display:block;font-size:13px;color:#7f8a9e;margin-top:6px;letter-spacing:.5px}
.meters{margin-top:18px;display:flex;gap:12px}
.meter{flex:1;background:#141a24;border-radius:14px;padding:13px 16px 15px}
.meter .k{display:flex;justify-content:space-between;font-size:14px;color:#aab4c6}
.meter .k b{color:#e8eaf0}
.bar{height:7px;border-radius:99px;background:#202836;margin-top:9px;overflow:hidden}
.bar i{display:block;height:100%;border-radius:99px}
.facts{margin-top:16px;display:flex;flex-wrap:wrap;gap:8px}
.fact{background:#151b25;border:1px solid #1f2734;border-radius:10px;padding:7px 12px;font-size:14px;color:#9fabc0}
.fact b{color:#e8eaf0;font-weight:600;margin-left:5px}
.sec{margin-top:26px}
.sec h2{font-size:15px;font-weight:600;color:#7f8a9e;letter-spacing:3px;margin-bottom:12px}
.area{display:flex;align-items:center;gap:12px;padding:9px 0}
.area .n{width:120px;font-size:15px;color:#ccd4e2}
.area .v{width:112px;text-align:right;font-size:14px;color:#8b96a9;font-variant-numeric:tabular-nums}
.area .bar{flex:1;margin:0}
.row{display:flex;align-items:center;gap:13px;background:#151b25;border-radius:13px;padding:12px 16px;margin-bottom:8px}
.dot{width:9px;height:9px;border-radius:99px;flex:0 0 auto}
.row .who{flex:1;min-width:0}
.row .nm{font-size:18px;font-weight:600;color:#eef1f7;display:flex;align-items:center;gap:8px}
.q{font-size:11px;padding:2px 6px;border-radius:5px;background:#2a2416;color:#e8c07a;letter-spacing:.5px}
.q.sr{background:#1e2a33;color:#7fc7dd}
.row .sub{font-size:13px;color:#828ea3;margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row .lv{font-size:17px;font-weight:600;color:#5fe3c0;font-variant-numeric:tabular-nums;white-space:nowrap}
.row .lv i{font-style:normal;font-size:12px;color:#7f8a9e;font-weight:400;margin-left:5px}
.row .av{width:34px;height:46px;border-radius:8px;background:#1d2532 center/cover no-repeat;overflow:hidden;flex:0 0 auto;display:flex;align-items:center;justify-content:center;font-size:15px;color:#3f4a5c}
.row .av img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block}
.row .sc{font-size:13px;font-weight:600;margin-right:7px}
.pool{background:#151b25;border-radius:14px;padding:15px 17px;margin-bottom:10px}
.pool .ph{display:flex;justify-content:space-between;align-items:baseline}
.pool .pn{font-size:17px;font-weight:600}
.pool .pa{font-size:14px;color:#8b96a9}
.pool .pb{display:flex;gap:18px;margin-top:12px}
.pool .pb div{font-size:13px;color:#7f8a9e}
.pool .pb b{display:block;font-size:19px;color:#e8eaf0;margin-top:3px;font-weight:600}
.pool .pb b.hot{color:#e8c07a}
.pool .recent{margin-top:11px;font-size:13px;color:#8b96a9;line-height:1.7}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.chip{background:#1b2330;border:1px solid #263143;border-radius:9px;padding:6px 11px;font-size:14px;color:#c6d0e0}
.sign{display:flex;gap:12px;margin-top:18px}
.sign .s{flex:1;background:#141a24;border-radius:14px;padding:16px 18px}
.sign .s .h{display:flex;align-items:center;gap:9px;font-size:15px;color:#aab4c6}
.sign .s .r{font-size:20px;font-weight:600;margin-top:10px;color:#e8eaf0}
.sign .s .r.ok{color:#5fe3c0}
.sign .s .r.no{color:#e2668f}
.foot{margin-top:24px;padding-top:16px;border-top:1px solid #1b2230;font-size:12.5px;color:#616c7e;line-height:1.8}
.empty{background:#151b25;border-radius:13px;padding:22px;text-align:center;color:#7f8a9e;font-size:14px}

/* ── 抽卡总结（按角色逐条，带立绘与红黄绿条）── */
.luckhead{display:flex;align-items:center;justify-content:space-between;gap:14px;margin-top:18px;background:#141a24;border-radius:14px;padding:14px 18px}
.luckhead .big{font-size:23px;font-weight:700;letter-spacing:.5px}
.luckhead .sum{font-size:12.5px;color:#8b96a9;line-height:1.7;text-align:right}
.ghead{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin:22px 0 10px}
.ghead .gn{font-size:17px;font-weight:600}
.ghead .gr{font-size:12.5px;color:#8b96a9;text-align:right;line-height:1.6}
.pull{display:flex;align-items:center;gap:12px;background:#151b25;border-radius:13px;padding:9px 14px;margin-bottom:7px}
.pull .img{width:44px;height:64px;border-radius:9px;background:#1d2532 center/cover no-repeat;flex:0 0 auto;overflow:hidden;display:flex;align-items:center;justify-content:center;font-size:17px;color:#4d5768}
.pull .img img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block}
.pull .who{flex:1;min-width:0}
.pull .pn{font-size:16px;font-weight:600;color:#eef1f7;display:flex;align-items:center;gap:7px}
.pull .pm{font-size:12.5px;color:#828ea3;margin-top:3px}
.pbar{height:6px;border-radius:99px;background:#202836;overflow:hidden;margin-top:7px}
.pbar i{display:block;height:100%;border-radius:99px}
.badge{font-size:11px;padding:2px 7px;border-radius:6px;letter-spacing:.5px;font-weight:600}
.badge.good{background:#123027;color:#5fe3c0}
.badge.bad{background:#331b25;color:#e2668f}
.pull .pv{width:76px;text-align:right;font-size:14px;color:#aab4c6;font-variant-numeric:tabular-nums}

/* ── 练度总评级 ── */
.ratingbox{display:flex;align-items:center;gap:20px;background:#141a24;border-radius:16px;padding:18px 20px;margin-top:18px}
.ratingbox .score{font-size:42px;font-weight:700;line-height:1}
.ratingbox .score small{font-size:15px;color:#7f8a9e;font-weight:400}
.ratingbox .r{flex:1;min-width:0}
.ratingbox .lv{font-size:19px;font-weight:700;margin-top:8px}
.ratingbox .meta{font-size:12.5px;color:#8b96a9;line-height:1.8;margin-top:6px}
.targets{display:flex;gap:8px;margin-top:12px}
.target{flex:1;background:#151b25;border:1px solid #1f2734;border-radius:10px;padding:8px 10px;text-align:center}
.target b{display:block;font-size:16px}
.target span{font-size:11.5px;color:#7f8a9e}
.target.on{border-color:#F44336;background:#241a1c}

/* ── 装备/词条 ── */
.eq{background:#151b25;border-radius:13px;padding:12px 15px;margin-bottom:9px}
.eq .eh{display:flex;align-items:baseline;justify-content:space-between;gap:10px}
.eq .en{font-size:15.5px;font-weight:600}
.eq .es{font-size:12.5px;color:#8b96a9;white-space:nowrap}
.eq .props{display:flex;flex-wrap:wrap;gap:6px;margin-top:9px}
.pr{font-size:12.5px;padding:4px 9px;border-radius:8px;background:#1b2330;color:#828ea3}
.pr.hot{background:#2a2416;color:#FFBE70}
.pr b{color:#c6d0e0;font-weight:600;margin-left:4px}

/* ── 角色攻略一图流 ── */
.hero{display:flex;gap:16px;margin-top:18px}
.hero .art{width:148px;height:206px;border-radius:14px;background:#1d2532 center/cover no-repeat;flex:0 0 auto;overflow:hidden;display:flex;align-items:center;justify-content:center;font-size:40px;color:#3f4a5c}
.hero .art img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block}
.hero .side{flex:1;min-width:0}
.kv{display:flex;gap:8px;font-size:13px;margin-bottom:9px}
.kv .k{color:#7f8a9e;flex:0 0 88px;line-height:1.7;white-space:nowrap}
.kv .v{flex:1;color:#dbe1ec;line-height:1.6}
.tag{display:inline-block;font-size:12px;padding:2px 8px;border-radius:6px;background:#1b2330;color:#9fabc0;margin:0 5px 5px 0}
.tag.hot{background:#2a2416;color:#FFBE70}
.tag.top{background:#241a1c;color:#e2668f}

/* ── 角色网格 ── */
.cgrid{display:flex;flex-wrap:wrap;gap:11px;margin-top:18px}
.cg{width:100px;background:#151b25;border-radius:12px;padding:8px;text-align:center}
.cg .a{width:84px;height:112px;border-radius:9px;background:#1d2532 center/cover no-repeat;overflow:hidden;margin:0 auto;display:flex;align-items:center;justify-content:center;font-size:22px;color:#3f4a5c}
.cg .a img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block}
.cg .n{font-size:13.5px;margin-top:7px;color:#e8eaf0}
.cg .m{font-size:11.5px;color:#7f8a9e;margin-top:2px}
/* ── 角色面板（对齐异环工坊「角色一图流」）── */
.pcard{padding:0}
.phead{display:flex;gap:14px;background:#111722;border:1px solid #232b3a;border-radius:16px;padding:14px}
.pleft{position:relative;width:168px;flex:0 0 auto}
.part{width:168px;height:228px;border-radius:12px;background:#1b2330 center/cover no-repeat;overflow:hidden;display:flex;align-items:center;justify-content:center;font-size:44px;color:#3f4a5c}
.part img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block}
.plv{position:absolute;left:6px;top:6px;font-size:13px;font-weight:700;background:#e8c07a;color:#20180a;border-radius:6px;padding:2px 7px;letter-spacing:.5px}
.pawake{position:absolute;left:6px;bottom:6px;font-size:12px;background:#2a2416;color:#FFBE70;border-radius:6px;padding:3px 8px;font-weight:600}
.pright{flex:1;min-width:0}
.pname{font-size:25px;font-weight:700;margin:2px 0 8px;letter-spacing:.5px}
.pattrs{display:flex;flex-direction:column}
.pattr{display:flex;justify-content:space-between;gap:10px;padding:5px 2px;border-bottom:1px solid #1a2130;font-size:13px}
.pattr:last-child{border-bottom:none}
.pattr span{color:#9aa6ba}
.pattr b{color:#e8eaf0;font-variant-numeric:tabular-nums}
.pskills{display:flex;gap:8px;margin-top:10px}
.pskill{flex:1;background:#141a24;border-radius:11px;padding:8px 6px;text-align:center}
.pskill b{display:block;font-size:17px;color:#e8eaf0}
.pskill span{font-size:11.5px;color:#7f8a9e;margin-top:2px;display:block}
.pduo{display:flex;gap:10px;margin-top:12px}
.pfork{flex:0 0 44%;background:#141a24;border-radius:14px;padding:13px 15px}
.pfname{font-size:16.5px;font-weight:600;color:#e8c07a}
.pfmeta{font-size:12.5px;color:#8b96a9;margin-top:6px;line-height:1.7}
.pscore{flex:1;background:#141a24;border-radius:14px;padding:12px 15px;display:flex;align-items:center;justify-content:space-between;gap:10px}
.psnum{font-size:33px;font-weight:700;line-height:1}
.psrate{font-size:25px;font-weight:800;letter-spacing:.5px}
.pslabel{font-size:11.5px;color:#7f8a9e;line-height:1.6;text-align:center}
.pdrives{display:flex;flex-wrap:wrap;gap:10px;margin-top:12px}
.pdrive{width:calc(50% - 5px);background:#141a24;border-radius:13px;padding:11px 13px;box-sizing:border-box}
.pdh{display:flex;justify-content:space-between;align-items:baseline;gap:8px}
.pdn{font-size:14.5px;font-weight:600;color:#eef1f7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pds{font-size:12.5px;color:#8b96a9;white-space:nowrap;flex:0 0 auto}
.pdl{font-size:11.5px;color:#7f8a9e;margin-top:3px}
.pdp{display:flex;justify-content:space-between;gap:8px;font-size:12.8px;padding:4px 0;border-bottom:1px solid #1a2130;color:#9aa6ba}
.pdp:last-child{border-bottom:none}
.pdp b{color:#e8eaf0;font-weight:600;font-variant-numeric:tabular-nums}
.pdp.hot b{color:#FFBE70}

/* ── 命令一览（帮助图）── */
.hglist{margin-top:22px}
.hgroup{background:#151b25;border:1px solid #1f2734;border-radius:15px;padding:14px 17px 13px;margin-bottom:10px}
.hgh{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
.hgh .t{font-size:17px;font-weight:600;color:#eef1f7;letter-spacing:.3px}
.hgh .n{font-size:12px;color:#66717f;white-space:nowrap;font-variant-numeric:tabular-nums}
.hgd{font-size:12.8px;color:#8b96a9;line-height:1.75;margin-top:6px}
.hcmds{display:flex;flex-wrap:wrap;gap:7px;margin-top:11px}
.hcmd{display:inline-flex;align-items:baseline;background:#101620;border:1px solid #263143;border-radius:9px;padding:7px 11px;font-size:14px;color:#c6d0e0;letter-spacing:.2px}
.hcmd.lead{background:#10261f;border-color:#1d4a3d;color:#7ff0cd;font-weight:600}
.hcmd.nat{border-style:dashed;color:#aab4c6}
.hcmd em{font-style:normal;color:#6f7a8c;font-size:12px;margin-left:7px}

`;

function page(title, body) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(title)}</title>`
    + `<style>${CSS}</style></head><body><div class="card">${body}</div></body></html>`;
}

function foot(notes, generatedAt, extra = []) {
  const bits = [generatedAt ? `数据 ${esc(generatedAt)}` : '', ...notes.map(esc), ...extra.map(esc)].filter(Boolean);
  return `<div class="foot">${bits.join(' · ')}</div>`;
}

// ───────────────────────────── 异环总览 ─────────────────────────────

export function overviewCard({ home = {}, notes = [], roleId = '', generatedAt = '', scope = 'all', snapshotAt = '' } = {}) {
  const name = text(pick(home, 'rolename', 'roleName', 'name')) || '未命名角色';
  const server = text(pick(home, 'servername', 'serverName'));
  const lev = num(pick(home, 'lev', 'level'));
  const world = num(pick(home, 'worldlevel', 'worldLevel'));
  const tycoon = num(pick(home, 'tycoonLevel', 'tycoonlevel'));

  const stamina = num(pick(home, 'staminaValue'));
  const staminaMax = num(pick(home, 'staminaMaxValue'));
  const city = num(pick(home, 'citystaminaValue', 'cityStaminaValue'));
  const cityMax = num(pick(home, 'citystaminaMaxValue', 'cityStaminaMaxValue'));
  const day = num(pick(home, 'dayvalue', 'dayValue'));
  const achieve = pick(home, 'achieveProgress', 'achieveprogress') || {};
  const achieveGot = num(pick(achieve, 'achievementCnt', 'achievementcnt'));
  const achieveTotal = num(pick(achieve, 'total'));

  const days = num(pick(home, 'roleloginDays', 'rolelogindays'));
  const charCnt = num(pick(home, 'charidCnt', 'charidcnt'));
  const week = num(pick(home, 'weekcopiesremainCnt', 'weekcopiesremaincnt'));

  // 玩家等级放在右上角（大号），三格留给世界等级/大亨等级/角色数，避免同一个数字出现两次。
  const tiles = [];
  if (world !== null) tiles.push(`<div class="tile"><b>${world}<em>级</em></b><span>世界等级</span></div>`);
  if (tycoon !== null) tiles.push(`<div class="tile"><b>${tycoon}<em>级</em></b><span>大亨等级</span></div>`);
  if (charCnt !== null) tiles.push(`<div class="tile"><b>${charCnt}<em>个</em></b><span>已获角色</span></div>`);
  if (!tiles.length && lev !== null) tiles.push(`<div class="tile"><b>Lv.${lev}</b><span>玩家等级</span></div>`);

  const meters = [];
  if (stamina !== null || staminaMax !== null) {
    // 异环里的「体力」官方叫本性像素；这是抓取时刻的原值，不做任何推算
    meters.push(`<div class="meter"><div class="k"><span>体力（本性像素）</span><b>${stamina ?? '-'}/${staminaMax ?? '-'}</b></div>${bar(stamina, staminaMax, '#5fe3c0')}</div>`);
  }
  if (city !== null || cityMax !== null) {
    meters.push(`<div class="meter"><div class="k"><span>都市活力</span><b>${city ?? '-'}/${cityMax ?? '-'}</b></div>${bar(city, cityMax, '#7ba8f0')}</div>`);
  }
  if (achieveGot !== null || achieveTotal !== null) {
    meters.push(`<div class="meter"><div class="k"><span>成就</span><b>${achieveGot ?? '-'}/${achieveTotal ?? '-'}</b></div>${bar(achieveGot, achieveTotal, '#b18cf0')}</div>`);
  }

  const facts = [];
  if (days !== null) facts.push(`<div class="fact">累计活跃<b>${days} 天</b></div>`);
  if (charCnt !== null) facts.push(`<div class="fact">已获角色<b>${charCnt} 个</b></div>`);
  if (week !== null) facts.push(`<div class="fact">周本剩余<b>${week} 次</b></div>`);
  if (day !== null) facts.push(`<div class="fact">今日活跃<b>${day}</b></div>`);

  const areas = pick(home, 'areaProgress', 'areaprogress');
  let areasHtml = '';
  if (Array.isArray(areas) && areas.length) {
    const rows = areas.map((a) => {
      const an = text(pick(a, 'name')) || '区域';
      const ap = num(pick(a, 'progress'));
      const at = num(pick(a, 'total'));
      const pct = at && at > 0 ? Math.round(((ap ?? 0) / at) * 100) : 0;
      const color = pct >= 100 ? '#e8c07a' : '#5fe3c0';
      return `<div class="area"><div class="n">${esc(an)}</div><div class="bar"><i style="width:${Math.max(0, Math.min(100, pct))}%;background:${color}"></i></div>`
        + `<div class="v">${ap ?? '-'}/${at ?? '-'}</div></div>`;
    }).join('');
    areasHtml = `<div class="sec"><h2>探索</h2>${rows}</div>`;
  }

  const estate = pick(home, 'realestate');
  const vehicle = pick(home, 'vehicle');
  const assets = [];
  if (estate && typeof estate === 'object') {
    const own = num(pick(estate, 'ownCnt', 'owncnt'));
    const total = num(pick(estate, 'total'));
    const show = text(pick(estate, 'showName', 'showname'));
    assets.push(`<div class="fact">房产<b>${own ?? '-'}/${total ?? '-'}</b>${show ? ` ${esc(show)}` : ''}</div>`);
  }
  if (vehicle && typeof vehicle === 'object') {
    const own = num(pick(vehicle, 'ownCnt', 'owncnt'));
    const total = num(pick(vehicle, 'total'));
    const show = text(pick(vehicle, 'showName', 'showname'));
    assets.push(`<div class="fact">载具<b>${own ?? '-'}/${total ?? '-'}</b>${show ? ` ${esc(show)}` : ''}</div>`);
  }
  const assetsHtml = assets.length ? `<div class="sec"><h2>资产</h2><div class="facts">${assets.join('')}</div></div>` : '';

  const body = `
<div class="top">
  <div class="title">异环 · ${esc(name)}<small>${esc(server || '塔吉多')}${scope === 'characters' ? ' · 角色面板' : ''}</small></div>
  <div class="stamp">${lev !== null ? `<span class="big">Lv.${lev}</span>` : ''}玩家等级</div>
</div>
${tiles.length ? `<div class="grid">${tiles.join('')}</div>` : ''}
${meters.length ? `<div class="meters">${meters.join('')}</div>` : ''}
${facts.length ? `<div class="facts">${facts.join('')}</div>` : ''}
${areasHtml}
${assetsHtml}
${foot(notes, generatedAt, [
    snapshotAt ? `抓取 ${snapshotAt}` : '',
    (stamina !== null || staminaMax !== null) ? '体力为抓取时刻原值，之后随时间恢复' : '',
    (stamina !== null && staminaMax !== null && staminaMax > 0 && stamina >= staminaMax)
      ? '体力满格：若游戏内已消耗，说明塔吉多面板未同步（打开塔吉多 App 刷一次）或查的不是本号（/异环角色）'
      : '',
    roleId ? `roleId ${roleId}` : ''
  ])}
`;
  return page(`异环 ${name}`, body);
}

// ───────────────────────────── 角色列表 ─────────────────────────────

export function charactersCard({ characters = [], notes = [], generatedAt = '', roleId = '', title = '角色练度', thumbs = new Map(), scores = new Map() } = {}) {
  const list = (Array.isArray(characters) ? characters : []).slice();
  list.sort((a, b) => (num(pick(b, 'alev')) ?? 0) - (num(pick(a, 'alev')) ?? 0)
    || (num(pick(b, 'awakenLev', 'awakenlev')) ?? 0) - (num(pick(a, 'awakenLev', 'awakenlev')) ?? 0));

  const rows = list.map((c) => {
    const name = text(pick(c, 'name')) || '未知角色';
    const rawEl = elementOf(c);
    const color = ELEMENT_COLOR[rawEl] || '#8b96a9';
    const elLabel = ELEMENT_LABEL[rawEl] || '';
    const lev = num(pick(c, 'alev'));
    const awake = num(pick(c, 'awakenLev', 'awakenlev'));
    const slev = num(pick(c, 'slev'));
    const quality = text(pick(c, 'quality'));
    const qLabel = QUALITY_LABEL[quality] || '';
    const fork = pick(c, 'fork');
    const suit = pick(c, 'suit');
    const forkName = text(pick(fork, 'name'));
    const forkLev = num(pick(fork, 'alev'));
    const suitName = text(pick(suit, 'name'));
    const suitActive = num(pick(suit, 'suitActivateNum', 'suitactivatenum'));

    const subBits = [];
    if (forkName) subBits.push(`弧盘 ${forkName}${forkLev !== null ? ` Lv.${forkLev}` : ''}`);
    if (suitName) subBits.push(`空幕 ${suitName}${suitActive !== null ? ` ${suitActive}件` : ''}`);
    if (!subBits.length && slev !== null) subBits.push(`深渊 ${slev}`);

    const lvBits = [];
    if (lev !== null) lvBits.push(`Lv.${lev}`);
    if (awake !== null) lvBits.push(`<i>觉醒 ${awake}</i>`);

    const thumb = thumbs instanceof Map ? thumbs.get(name) : null;
    const score = scores instanceof Map ? scores.get(name) : null;
    const avatar = thumb
      ? `<div class="av"><img src="${thumb}" alt=""></div>`
      : `<div class="av ph">${esc([...name][0] || '·')}</div>`;
    const scoreHtml = score
      ? `<div class="sc" style="color:${esc(score.color || '#8b96a9')}">${esc(score.level || '')} ${esc(String(score.total ?? ''))}</div>`
      : '';

    return `<div class="row">
  ${avatar}
  <div class="dot" style="background:${color}"></div>
  <div class="who">
    <div class="nm">${esc(name)}${qLabel ? `<span class="q${qLabel === 'SR' ? ' sr' : ''}">${qLabel}</span>` : ''}${elLabel ? `<span class="q sr">${elLabel}</span>` : ''}</div>
    <div class="sub">${esc(subBits.join(' · ') || '没装修信息')}</div>
  </div>
  <div class="lv">${scoreHtml}${lvBits.join(' ')}</div>
</div>`;
  }).join('');

  const body = `
<div class="top">
  <div class="title">${esc(title)}<small>按等级排序 · 色点=元素属性</small></div>
  <div class="stamp"><span class="big">${list.length} 个</span>共 ${list.length} 个角色</div>
</div>
<div class="sec">${rows || '<div class="empty">角色面板是空的（可能 roleId 不对，或账号没开角色展示）</div>'}</div>
${foot(notes, generatedAt, [roleId ? `roleId ${roleId}` : ''])}
`;
  return page(title, body);
}

// ───────────────────────────── 抽卡记录 ─────────────────────────────

export function gachaCard({ summary = {}, nameMap = new Map(), notes = [], generatedAt = '', detailLimit = 3 } = {}) {
  const roleName = text(pick(summary, 'rolename', 'roleName', 'role_name'));
  const lev = num(pick(summary, 'lev', 'level'));
  const luckTitle = text(pick(summary, 'luckTitle', 'lucktitle'));
  const luckType = num(pick(summary, 'luckType', 'lucktype'));

  const poolsRaw = pick(summary, 'gachaDetails', 'gachadetails', 'pools');
  const pools = Array.isArray(poolsRaw) ? poolsRaw : [];

  const label = (detail) => {
    const direct = text(pick(detail, 'itemName', 'name'));
    if (direct) return direct;
    const aliases = pick(detail, 'aliases');
    if (Array.isArray(aliases) && aliases.length) return text(aliases[0]);
    const id = text(pick(detail, 'charid', 'id'));
    if (!id) return '未知';
    return (nameMap && nameMap.get && nameMap.get(id)) || id;
  };

  const poolHtml = pools.map((p) => {
    const poolName = text(pick(p, 'tab', 'pool', 'name')) || '未知卡池';
    const drawCount = num(pick(p, 'drawCount', 'drawcount'));
    const rareCount = num(pick(p, 'rareCount', 'rarecount'));
    const average = text(pick(p, 'average'));
    const over = text(pick(p, 'playerOver', 'playerover'));
    const softPity = num(pick(p, 'm'));

    const details = pick(p, 'details');
    let pityLeft = null;
    if (drawCount !== null && Array.isArray(details) && details.length) {
      const used = details.reduce((sum, d) => sum + (num(pick(d, 'rareCount', 'rarecount')) || 0), 0);
      const left = drawCount - used;
      if (left >= 0 && (softPity === null || left <= softPity)) pityLeft = { left, softPity };
    }

    const stats = [];
    if (drawCount !== null) stats.push(`<div>抽数<b>${drawCount}</b></div>`);
    if (rareCount !== null) stats.push(`<div>出 S<b class="${rareCount > 0 ? 'hot' : ''}">${rareCount}</b></div>`);
    if (average) stats.push(`<div>平均<b>${esc(average)}</b></div>`);
    if (over) stats.push(`<div>战胜<b>${esc(over)}</b></div>`);
    if (pityLeft) stats.push(`<div>垫抽<b class="hot">${pityLeft.left}</b></div>`);

    let recent = '';
    if (Array.isArray(details) && details.length) {
      const sorted = [...details].sort((a, b) => (num(pick(b, 'timeStamp', 'timestamp')) || 0) - (num(pick(a, 'timeStamp', 'timestamp')) || 0));
      const shown = sorted.slice(0, detailLimit).map((d) => {
        const nm = label(d);
        const at = num(pick(d, 'rareCount', 'rarecount'));
        const when = text(pick(d, 'time'));
        return `${esc(nm)}${at !== null ? `（第 ${at} 抽）` : ''}${when ? ` ${esc(when)}` : ''}`;
      });
      recent = `<div class="recent">最近出货：${shown.join(' · ')}${details.length > detailLimit ? ` …共 ${details.length} 次` : ''}</div>`;
    }

    const empty = (drawCount ?? 0) === 0 && (rareCount ?? 0) === 0;
    return `<div class="pool">
  <div class="ph"><div class="pn">${esc(poolName)}</div><div class="pa">${empty ? '这池没记录' : ''}</div></div>
  ${stats.length ? `<div class="pb">${stats.join('')}</div>` : ''}
  ${recent}
</div>`;
  }).join('');

  const body = `
<div class="top">
  <div class="title">异环 · 抽卡<small>${esc(roleName || '（未命名角色）')}${lev !== null ? ` Lv.${lev}` : ''}</small></div>
  <div class="stamp">${luckTitle ? `<span class="big">${esc(luckTitle)}</span>` : ''}${luckType !== null ? `塔吉多给了 ${luckType}/12 的评价` : '塔吉多评价'}</div>
</div>
${pools.length ? `<div class="sec">${poolHtml}</div>` : '<div class="sec"><div class="empty">塔吉多里还没有这个号的抽卡记录 —— 要先去塔吉多 App 同步一次抽卡记录。</div></div>'}
${foot(notes, generatedAt)}
`;
  return page('异环抽卡', body);
}

// ───────────────────────────── 签到 ─────────────────────────────

export function signCard({ items = [], notes = [], generatedAt = '', mode = 'sign', roleId = '' } = {}) {
  const rows = items.map((item) => {
    const state = item.state === 'ok' ? 'ok' : (item.state === 'no' ? 'no' : '');
    const mark = item.state === 'ok' ? '✅' : (item.state === 'no' ? '❌' : '·');
    return `<div class="s">
  <div class="h">${mark} ${esc(item.title || '')}</div>
  <div class="r ${state}">${esc(item.result || '')}</div>
</div>`;
  }).join('');

  const body = `
<div class="top">
  <div class="title">异环 · 签到<small>${mode === 'status' ? '只看状态，没有实际签到' : mode === 'rewards' ? '奖励与领取记录' : '社区 + 游戏，一次签完'}</small></div>
  <div class="stamp"></div>
</div>
<div class="sign">${rows || '<div class="s"><div class="h">· 这次没有可签的项目</div></div>'}</div>
${foot(notes, generatedAt, [roleId ? `roleId ${roleId}` : ''])}
`;
  return page('异环签到', body);
}

// ───────────────────────── 抽卡总结（按角色逐条）─────────────────────────

/**
 * 抽卡总结卡：版式对齐异环工坊的「抽卡总结」——
 * 顶部全局称号 + 累计数据，然后每个池一块，池里每一发五星一行：
 * 立绘缩略 + 名字 + 第几抽 + 红黄绿进度条 + 欧非徽章。
 *
 * 数据全部由 index.js 算好，这里只排版（保持纯函数）。
 * pools[].pulls[] = { name, pulls, pct, color, badge, tone, img }
 */
export function gachaSummaryCard({
  profile = {}, globalTitle = {}, totals = {}, pools = [], notes = [], generatedAt = '', maxPullsPerPool = 40
} = {}) {
  const name = text(profile.name) || '未命名角色';
  const uid = text(profile.uid);
  const updateText = text(profile.updated || generatedAt);

  const totalBits = [];
  if (totals.draws !== undefined) totalBits.push(`累计 ${totals.draws} 抽`);
  if (totals.five !== undefined) totalBits.push(`${totals.five} 金`);
  if (totals.avg && totals.avg !== '--') totalBits.push(`平均 ${totals.avg}`);
  if (totals.cost) totalBits.push(`约 ${totals.cost} 钻`);

  const poolHtml = (pools || []).map((p) => {
    const pulls = Array.isArray(p.pulls) ? p.pulls : [];
    const shown = pulls.slice(0, maxPullsPerPool);
    const rest = pulls.length - shown.length;
    const rows = shown.map((r) => `<div class="pull">
  <div class="img">${r.img ? `<img src="${r.img}" alt="">` : esc([...String(r.name || '?')][0] || '?')}</div>
  <div class="who">
    <div class="pn">${esc(r.name)}${r.badge ? `<span class="badge ${r.tone === 'bad' ? 'bad' : 'good'}">${esc(r.badge)}</span>` : ''}</div>
    <div class="pm">第 ${esc(String(r.pulls ?? '?'))} 抽出货${r.up === true ? ' · UP' : ''}</div>
    <div class="pbar"><i style="width:${Math.max(2, Math.min(100, Number(r.pct) || 0))}%;background:${esc(r.color || '#5fe3c0')}"></i></div>
  </div>
  <div class="pv">${esc(String(r.pct ?? 0))}%</div>
</div>`).join('');

    const statBits = [];
    if (p.drawCount !== undefined) statBits.push(`${p.drawCount} 抽`);
    if (p.rareCount !== undefined) statBits.push(`${p.rareCount} 金`);
    if (p.average) statBits.push(`平均 ${p.average}`);

    return `<div class="ghead">
  <div class="gn">${esc(p.tab || '未知卡池')}</div>
  <div class="gr">${esc(statBits.join(' · '))}${p.title ? ` · <span style="color:${esc(p.title.color || '#8b96a9')}">${esc(p.title.name)}</span>` : ''}</div>
</div>
${rows || '<div class="empty">这个池没有五星记录</div>'}
${rest > 0 ? `<div class="empty">还有 ${rest} 条没画（图太长会截断，需要全部可以说「列全部抽卡」）</div>` : ''}`;
  }).join('');

  const body = `
<div class="top">
  <div class="title">异环 · 抽卡总结<small>${esc(uid ? `UID ${uid}` : '塔吉多抽卡记录')}</small></div>
  <div class="stamp"><span class="big">${esc(String(totals.draws ?? '-'))}</span>累计抽数${updateText ? `<br>${esc(updateText)}` : ''}</div>
</div>
<div class="luckhead">
  <div class="big" style="color:${esc(globalTitle.color || '#8fd9c0')}">${esc(globalTitle.name || '欧非守恒')}</div>
  <div class="sum">${esc(totalBits.join(' · '))}</div>
</div>
${poolHtml || '<div class="empty">塔吉多里还没有这个号的抽卡记录 —— 要先去塔吉多 App 同步一次。</div>'}
${foot(notes, generatedAt, [name ? `玩家 ${name}` : ''])}
`;
  return page('异环抽卡总结', body);
}

// ───────────────────────── 角色攻略（一图流）─────────────────────────

/** 攻略总览：一堆角色头像 + 名字，用来让用户点名字。 */
export function guideIndexCard({ characters = [], notes = [], generatedAt = '', title = '角色攻略' } = {}) {
  const cells = (characters || []).map((c) => `<div class="cg">
  <div class="a">${c.img ? `<img src="${c.img}" alt="">` : esc([...String(c.name || '?')][0] || '?')}</div>
  <div class="n">${esc(c.name)}</div>
  <div class="m">${esc(c.sub || '')}</div>
</div>`).join('');

  const body = `
<div class="top">
  <div class="title">异环 · ${esc(title)}<small>发角色名字就能查一图流</small></div>
  <div class="stamp"><span class="big">${(characters || []).length} 个</span>可按名字查</div>
</div>
<div class="cgrid">${cells || '<div class="empty">角色索引还没拉到（工坊接口暂时不通）</div>'}</div>
${foot(notes, generatedAt)}
`;
  return page('异环角色攻略', body);
}

/** 单个角色的一图流攻略：队伍 / 技能加点 / 觉醒 / 武器 / 空幕。 */
export function guideCard({ character = {}, oneChart = {}, art = '', notes = [], generatedAt = '' } = {}) {
  const name = text(character.name) || '未知角色';
  const metaBits = charTags(character);

  const teams = Array.isArray(oneChart.teams) ? oneChart.teams : [];
  const teamHtml = teams.map((t) => {
    const members = Array.isArray(t.members) ? t.members : [];
    const bits = members.map((m) => {
      const subs = Array.isArray(m.subs) ? m.subs.map((s) => text(s.name)).filter(Boolean) : [];
      return `${esc(text(m.name))}${subs.length ? `（${esc(subs.join('/'))}）` : ''}`;
    });
    return `<div class="kv"><div class="k">${esc(text(t.name) || '队伍')}</div><div class="v">${bits.join(' · ') || '—'}</div></div>`;
  }).join('');

  const skills = oneChart?.skills ?? {};
  const points = Array.isArray(skills.skillPoints) ? skills.skillPoints : [];
  const skillHtml = points.length
    ? `<div class="kv"><div class="k">技能加点</div><div class="v">${points.map((p) => `<span class="tag ${String(p.desc || '').includes('10') ? 'hot' : ''}">${esc(text(p.name))} ${esc(text(p.desc))}</span>`).join('')}</div></div>`
    : '';

  const awaken = Array.isArray(skills.awakeningRecommendations) ? skills.awakeningRecommendations.slice() : [];
  awaken.sort((a, b) => (Number(a.sort) || 99) - (Number(b.sort) || 99));
  const awakenHtml = awaken.length
    ? `<div class="kv"><div class="k">觉醒推荐</div><div class="v">${awaken.slice(0, 6).map((a) => `<span class="tag ${String(a.tag || '').includes('最') ? 'top' : String(a.tag || '').includes('较') ? 'hot' : ''}">${esc(text(a.tag))} ${esc(text(a.name))}</span>`).join('')}</div></div>`
    : '';

  const weapons = Array.isArray(oneChart.weapons) ? oneChart.weapons : [];
  const weaponHtml = weapons.length
    ? `<div class="kv"><div class="k">弧盘推荐</div><div class="v">${weapons.map((w) => `<span class="tag ${String(w.name || '').includes('最') ? 'top' : ''}">${esc(text(w.value))}<span style="color:#7f8a9e"> · ${esc(text(w.name))}</span></span>`).join('')}</div></div>`
    : '';

  const ac = oneChart.airCurtain ?? null;
  let airHtml = '';
  if (ac && typeof ac === 'object') {
    const plans = Array.isArray(ac.plans) ? ac.plans : [];
    const planBits = plans.map((p) => esc(text(p.cassette))).filter(Boolean).join(' / ');
    const lines = [];
    if (ac.desc) lines.push(esc(text(ac.desc)));
    if (planBits) lines.push(`套装 ${planBits}`);
    if (ac.mainAttributes) lines.push(`主词条 ${esc(text(ac.mainAttributes))}`);
    if (ac.subAttributes) lines.push(`副词条 ${esc(text(ac.subAttributes))}`);
    if (lines.length) {
      airHtml = `<div class="kv"><div class="k">空幕</div><div class="v">${lines.join('<br>')}</div></div>`;
    }
  }

  const version = text(oneChart.version);

  const body = `
<div class="top">
  <div class="title">异环 · ${esc(name)}<small>角色攻略 · 一图流</small></div>
  <div class="stamp"><span class="big"></span>${metaBits.join(' · ')}</div>
</div>
<div class="hero">
  <div class="art">${art ? `<img src="${art}" alt="">` : esc([...name][0] || '')}</div>
  <div class="side">
    ${teamHtml}
    ${skillHtml}
    ${awakenHtml}
    ${weaponHtml}
    ${airHtml}
  </div>
</div>
${foot(notes, generatedAt, [version])}
`;
  return page(`异环 ${name} 攻略`, body);
}

// ───────────────────────── 角色练度（一图流）─────────────────────────

/**
 * 单角色练度卡，版式对齐异环工坊的「角色一图流」：
 *   ① 角色面板：立绘 + LV + 觉醒 + 右侧属性表
 *   ② 四个技能等级
 *   ③ 弧盘（武器）+ 空幕评分/评级
 *   ④ 驱动块网格：核心 + 子驱动，每块带分数、评级、逐条词条
 */
export function proficiencyCard({
  character = {}, score = {}, equips = [], art = '', notes = [], generatedAt = '', roleId = ''
} = {}) {
  const name = text(character.name) || '未知角色';
  const lev = num(pick(character, 'alev'));
  const awake = num(pick(character, 'awakenLev', 'awakenlev'));
  const fork = pick(character, 'fork') || {};
  const suit = pick(character, 'suit') || {};
  const slev = num(pick(character, 'slev'));

  const lv = score.level || { level: '--', name: '', color: '#949494' };
  const fmt = (x, dflt = '-') => {
    const n = Number(x);
    return Number.isFinite(n) ? String(Math.round(n * 10) / 10) : String(x ?? dflt);
  };

  // ① 属性表：塔吉多给的 properties（生命/攻击/防御/暴击/暴伤/通用增伤/充能/属性增伤…）
  const props = Array.isArray(character.properties) ? character.properties : [];
  const ZERO_RE = /^[0０]+(\.0+)?%?$/;
  const keepZero = /生命|攻击|防御/;
  const attrRows = props
    .map((p) => ({ name: text(pick(p, 'name')) || '属性', value: text(pick(p, 'value')) }))
    .filter((p) => p.value !== '')
    .filter((p) => !ZERO_RE.test(p.value) || keepZero.test(p.name))
    .slice(0, 9)
    .map((p) => `<div class="pattr"><span>${esc(p.name)}</span><b>${esc(p.value)}</b></div>`)
    .join('');

  // ② 技能等级（普攻 / 变轨 / 极轨 / 援护技）
  const skills = Array.isArray(character.skills) ? character.skills : [];
  const skillChips = skills
    .map((s) => ({ name: text(pick(s, 'name')) || '技能', level: num(pick(s, 'level')) }))
    .filter((s) => s.level !== null || s.name)
    .slice(0, 4)
    .map((s) => `<div class="pskill"><b>${s.level !== null ? esc(String(s.level)) : '-'}</b><span>${esc(s.name)}</span></div>`)
    .join('');

  // ③ 弧盘 + 空幕评分
  const forkName = text(pick(fork, 'name')) || '未装备弧盘';
  const forkLev = num(pick(fork, 'alev'));
  const forkMeta = [
    forkLev !== null ? `Lv.${forkLev}` : '',
    slev !== null ? `混频 ${slev} 阶` : '',
    text(pick(fork, 'buffName', 'buffname'))
  ].filter(Boolean).join(' · ');

  const suitName = text(pick(suit, 'name'));
  const suitActive = num(pick(suit, 'suitActivateNum'));
  const suitBits = [suitName, suitActive !== null ? `${suitActive} 件套` : ''].filter(Boolean).join(' · ');

  // ④ 驱动块
  const driveHtml = (equips || []).map((e) => {
    const d = e.detail || {};
    const rows = [];
    for (const p of d.mainProps || []) {
      const hot = (Number(p.weight) || 0) >= 0.4 ? ' hot' : '';
      rows.push(`<div class="pdp${hot}"><span>主 ${esc(text(p.name))}</span><b>${esc(text(p.value))}</b></div>`);
    }
    for (const p of d.subProps || []) {
      const hot = (Number(p.weight) || 0) >= 0.4 ? ' hot' : '';
      rows.push(`<div class="pdp${hot}"><span>${esc(text(p.name))}</span><b>${esc(text(p.value))}</b></div>`);
    }
    const kindLabel = e.kind === 'core' ? '核心驱动' : `${text(d.cellCount)} 号位`;
    const title = text(e.itemName) || (e.kind === 'core' ? '核心驱动' : '驱动');
    const lvText = num(pick(e.item, 'lev'));
    const sub = [lvText !== null ? `Lv.${lvText}` : '', kindLabel, text(d.qualityStr)].filter(Boolean).join(' · ');
    return `<div class="pdrive">
  <div class="pdh">
    <span class="pdn">${esc(title)}</span>
    <span class="pds">${esc(fmt(d.totalScore))} 分 <b style="color:${esc(d.level?.color || '#8b96a9')}">${esc(d.level?.level || '')}</b></span>
  </div>
  <div class="pdl">${esc(sub)}</div>
  ${rows.join('') || '<div class="pdp"><span>没读到词条</span><b></b></div>'}
</div>`;
  }).join('');

  const body = `
<div class="phead">
  <div class="pleft">
    ${lev !== null ? `<span class="plv">LV.${esc(String(lev))}</span>` : ''}
    <div class="part">${art ? `<img src="${art}" alt="">` : esc([...name][0] || '')}</div>
    ${awake !== null ? `<span class="pawake">觉醒 ${esc(String(awake))}</span>` : ''}
  </div>
  <div class="pright">
    <div class="pname">${esc(name)}</div>
    <div class="pattrs">${attrRows || '<div class="pattr"><span>属性</span><b>没读到</b></div>'}</div>
  </div>
</div>
${skillChips ? `<div class="pskills">${skillChips}</div>` : ''}
<div class="pduo">
  <div class="pfork">
    <div class="pfname">${esc(forkName)}</div>
    <div class="pfmeta">${esc(forkMeta || '弧盘信息未读到')}</div>
  </div>
  <div class="pscore">
    <div class="psnum" style="color:${esc(lv.color || '#e8eaf0')}">${esc(fmt(score.totalScore))}</div>
    <div class="pslabel">空幕评分<br>${esc(suitBits || '空幕未装备')}</div>
    <div class="psrate" style="color:${esc(lv.color || '#e8eaf0')}">${esc(lv.level || '--')}</div>
  </div>
</div>
<div class="pdrives">${driveHtml || '<div class="pdrive"><div class="pdl">没读到驱动块</div></div>'}</div>
${foot(notes, generatedAt, [
    `主 ${esc(fmt(score.coreMainScore, '0'))}/50 · 副 ${esc(fmt(score.coreSubScore, '0'))}/100 · 子 ${esc(fmt(score.pieScore, '0'))}/200`,
    roleId ? `roleId ${esc(roleId)}` : ''
  ])}
`;
  return page(`${name} 练度`, body);
}

// ───────────────────────────── 命令一览 ─────────────────────────────
//
// 固定版式：每组一块 = 分组名 + 一句话说明 + 一排口令胶囊。
//   第一个胶囊是主口令（青绿高亮），后面的是别名；natural 组用虚线胶囊，表示"不用斜杠"。
// 数据来自 skills/yihuan-panel/commands.json，由 index.js 读好再传进来 ——
// 模板本身不碰文件，改命令不用动这里，改版式也不用动命令表。
export function helpCard({
  title = '异环 · 命令一览',
  subtitle = '',
  footer = '',
  groups = [],
  total = 0,
  topic = '',
  generatedAt = '',
  editHint = '加/改口令：技能设置里填「自定义口令」（一行一条：口令=功能），保存即生效'
} = {}) {
  const groupHtml = (groups || []).map((g) => {
    const chips = (g.commands || []).map((c, i) => {
      const cmd = typeof c === 'string' ? c : text(c?.text ?? c?.cmd ?? '');
      const desc = (c && typeof c === 'object') ? text(c.desc) : '';
      const cls = `hcmd${i === 0 && !g.natural ? ' lead' : ''}${g.natural ? ' nat' : ''}`;
      return `<span class="${cls}">${esc(cmd)}${desc ? `<em>${esc(desc)}</em>` : ''}</span>`;
    }).join('');
    return `<div class="hgroup">
  <div class="hgh"><div class="t">${esc(g.title || '未命名分组')}</div><div class="n">${(g.commands || []).length} 条</div></div>
  ${g.desc ? `<div class="hgd">${esc(g.desc)}</div>` : ''}
  <div class="hcmds">${chips || '<span class="hcmd">（这个分组还没写命令）</span>'}</div>
</div>`;
  }).join('');

  const body = `
<div class="top">
  <div class="title">${esc(title)}<small>${esc(topic ? `筛选：${topic}` : subtitle)}</small></div>
  <div class="stamp"><span class="big">${esc(String(total))}</span>条命令${groups.length ? `<br>${groups.length} 个分组` : ''}</div>
</div>
<div class="hglist">${groupHtml || '<div class="empty">没有匹配的命令</div>'}</div>
${foot([footer, editHint], generatedAt)}
`;
  return page('异环命令一览', body);
}
