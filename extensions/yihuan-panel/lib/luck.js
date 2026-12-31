// 抽卡运气的判定规则 —— 从异环工坊 pagesDraw/gacha-analysis/pool-title.js 逐条还原。
//
// 三件事：
//   1. 单金的「欧非徽章」+ 进度条配色（按这一发用了多少抽）
//   2. 每个池的「欧非称号」（按平均出金 + 金数，9 档）
//   3. 顶部「全局称号」（各池加权，11 档；总抽数决定能映射到多宽的区间）

export const LUCK_LEVELS = [
  { name: '至尊欧皇', color: '#FFBC3D', color2: '#FFED94' },
  { name: '尊贵欧皇', color: '#FFBC3D', color2: '#FFED94' },
  { name: '大欧皇', color: '#FFBC3D', color2: '#FFED94' },
  { name: '小欧皇', color: '#FFBC3D', color2: '#FFED94' },
  { name: '欧非守恒', color: '#C6ABF3', color2: '#F0EAFF' },
  { name: '小非酋', color: '#EF4636', color2: '#FF9C6E' },
  { name: '大非酋', color: '#EF4636', color2: '#FF9C6E' },
  { name: '超级非酋', color: '#EF4636', color2: '#FF9C6E' },
  { name: '至尊非酋', color: '#EF4636', color2: '#FF9C6E' }
];

const at = (i) => LUCK_LEVELS[Math.max(0, Math.min(i, LUCK_LEVELS.length - 1))];

function limited(avg, rareCount) {
  if (!(avg > 0) || !(rareCount > 0)) return at(4);
  const a = Math.min(Math.max(avg, 1), 90);
  let lv = a <= 24 ? 0 : a <= 34 ? 1 : a <= 44 ? 2 : a <= 54 ? 3 : a <= 62 ? 4
    : a <= 67 ? 5 : a <= 71 ? 6 : a <= 73 ? 7 : 8;
  if (rareCount <= 1 && (lv === 0 || lv === 8)) lv = lv === 0 ? 1 : 7;
  return at(lv);
}

function permanent(avg, rareCount) {
  if (!(avg > 0) || !(rareCount > 0)) return at(4);
  const a = Math.min(Math.max(avg, 1), 90);
  let lv = a <= 24 ? 0 : a <= 34 ? 1 : a <= 44 ? 2 : a <= 54 ? 3 : a <= 62 ? 4
    : a <= 67 ? 5 : a <= 71 ? 6 : a <= 73 ? 7 : 8;
  if (rareCount <= 1 && (lv === 0 || lv === 8)) lv = lv === 0 ? 1 : 7;
  return at(lv);
}

function arc(avg, rareCount) {
  if (!(avg > 0) || !(rareCount > 0)) return at(4);
  const a = Math.min(Math.max(avg, 1), 80);
  let lv = a <= 10 ? 0 : a <= 18 ? 1 : a <= 26 ? 2 : a <= 35 ? 3 : a <= 42 ? 4
    : a <= 49 ? 5 : a <= 55 ? 6 : a <= 60 ? 7 : 8;
  if (rareCount <= 1 && (lv === 0 || lv === 8)) lv = lv === 0 ? 1 : 7;
  return at(lv);
}

/** 池类型：'限定' | '常驻' | '弧盘' | 其它。 */
export function poolKind(tab) {
  const t = String(tab ?? '');
  if (t.includes('限定')) return '限定';
  if (t.includes('常驻')) return '常驻';
  if (t.includes('弧盘')) return '弧盘';
  return '其它';
}

export function isArcPool(tab) {
  return poolKind(tab) === '弧盘';
}

/** 池的欧非称号。 */
export function poolTitle(tab, avg, rareCount) {
  const k = poolKind(tab);
  if (k === '限定') return limited(avg, rareCount);
  if (k === '常驻') return permanent(avg, rareCount);
  if (k === '弧盘') return arc(avg, rareCount);
  return limited(avg, rareCount);
}

export const GLOBAL_TITLES = [
  '终极无敌至尊欧皇', '万里挑一至尊欧皇', '千里挑一尊贵欧皇', '欧气满满大欧皇',
  '欧气附体小欧皇', '欧非守恒', '欧气不足小非酋', '千里挑一大非酋',
  '万里挑一超级非酋', '超级至尊非酋', '终极无敌至尊非酋'
];
const STAGES = { beginner: [4, 6], intermediate: [2, 8], advanced: [0, 10] };

function weightedLevel(tab, avg, rareCount) {
  if (!(avg > 0) || !(rareCount > 0)) return 3;
  const k = poolKind(tab);
  if (k === '限定' || k === '常驻') {
    return avg <= 24 ? 0 : avg <= 38 ? 1 : avg <= 48 ? 2 : avg <= 60 ? 3
      : avg <= 67 ? 4 : avg <= 71 ? 5 : 6;
  }
  if (k === '弧盘') {
    return avg <= 10 ? 0 : avg <= 18 ? 1 : avg <= 28 ? 2 : avg <= 42 ? 3
      : avg <= 49 ? 4 : avg <= 56 ? 5 : 6;
  }
  return avg <= 24 ? 0 : avg <= 38 ? 1 : avg <= 48 ? 2 : avg <= 60 ? 3
    : avg <= 67 ? 4 : avg <= 71 ? 5 : 6;
}

/** 顶部全局称号。pools: [{ tab, drawCount, rareCount, average }] */
export function globalLuckTitle(pools) {
  const dflt = { name: GLOBAL_TITLES[5], index: 5, level: 3 };
  if (!Array.isArray(pools) || !pools.length) return dflt;
  let acc = 0;
  let wsum = 0;
  let totalDraws = 0;
  for (const p of pools) {
    totalDraws += Number(p.drawCount) || 0;
    const avg = parseFloat(p.average) || (p.rareCount > 0 ? (Number(p.drawCount) || 0) / p.rareCount : 0);
    if (avg <= 0 || !(p.rareCount > 0)) continue;
    const w = poolKind(p.tab) === '限定' ? 0.6 : 0.2;
    const lv = weightedLevel(p.tab, avg, p.rareCount);
    const weight = w * (1 + 0.15 * Math.min(p.rareCount, 5));
    acc += lv * weight;
    wsum += weight;
  }
  if (wsum === 0) return dflt;
  let level = Math.round(acc / wsum);
  level = Math.max(0, Math.min(level, 6));
  const stage = totalDraws <= 100 ? STAGES.beginner : totalDraws <= 150 ? STAGES.intermediate : STAGES.advanced;
  const [lo, hi] = stage;
  const idx = Math.max(lo, Math.min(lo + Math.round((level / 6) * (hi - lo)), hi));
  return { name: GLOBAL_TITLES[idx], index: idx, level };
}

/** 单金徽章 + 进度条颜色（工坊：>69 红、>50 黄，弧盘 >60/>40）。 */
export function pullBadge(rareCount, tabOrArc) {
  const isArc = typeof tabOrArc === 'string' ? isArcPool(tabOrArc) : Boolean(tabOrArc);
  const n = Number(rareCount) || 0;
  const fillClass = isArc
    ? (n > 60 ? 'fill-red' : n > 40 ? 'fill-yellow' : 'fill-green')
    : (n > 69 ? 'fill-red' : n > 50 ? 'fill-yellow' : 'fill-green');
  const color = fillClass === 'fill-red' ? '#e2668f' : fillClass === 'fill-yellow' ? '#e8c07a' : '#5fe3c0';
  let badge = '';
  let tone = '';
  if (isArc) {
    if (n >= 75) { badge = '极非'; tone = 'bad'; }
    else if (n >= 71) { badge = '超非'; tone = 'bad'; }
    else if (n > 0 && n < 8) { badge = '超欧'; tone = 'good'; }
    else if (n < 16) { badge = '较欧'; tone = 'good'; }
    else if (n < 24) { badge = '小欧'; tone = 'good'; }
  } else {
    if (n >= 81) { badge = '极非'; tone = 'bad'; }
    else if (n >= 76) { badge = '超非'; tone = 'bad'; }
    else if (n > 0 && n < 10) { badge = '超欧'; tone = 'good'; }
    else if (n < 20) { badge = '较欧'; tone = 'good'; }
    else if (n < 30) { badge = '小欧'; tone = 'good'; }
  }
  return { fillClass, color, badge, tone, isLowDraw: n > 0 && n < 7 };
}

/** 保底进度百分比（角色池 90、弧盘 80，可被池的 m 覆盖）。 */
export function pityPercent(rareCount, tab, m) {
  const hard = isArcPool(tab) ? 80 : (Number(m) || 90);
  if (!hard) return 0;
  const r = Math.min(1, Math.max(0, (Number(rareCount) || 0) / hard));
  return Math.round(r * 100);
}
