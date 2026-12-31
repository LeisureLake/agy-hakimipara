// 空幕（驱动/圣遗物）词条评分 —— 从异环工坊 common/vendor.js 的
// buildWeightMap / calcCoreMainScore / calcSubScore / calcTotalScore /
// getSingleEquipScoreLevel / getScoreTargets 逐条还原。
//
// 公式：
//   核心主词条 = 50 × 该件最高主词条权重 × 品阶系数          上限 50
//   核心副词条 = (10/denom) × Σ副词条权重 × 10 × 品阶系数    上限 100
//   子驱动分   = (10/denom) × Σ副词条权重 × cellN × 品阶系数  上限 200
//   denom = 权重表里前 4 高的正 value 之和
//   总分 = 三者相加（满分 280），等级 = 总分/280 落档
//
// 权重表来自 /api/game-character/weight-configs：
//   { key, name, value(副词条权重), main_value(主词条权重), highlight }

export const TOTAL_MAX = 280;

export const TOTAL_LEVELS = [
  { rate: 1, level: 'ACE', color: '#f54040', name: '完美毕业' },
  { rate: 0.9288, level: 'SSS', color: '#f54040', name: '大毕业+' },
  { rate: 0.8571, level: 'SS', color: '#ffc51e', name: '大毕业' },
  { rate: 0.7857, level: 'S', color: '#ffc51e', name: '小毕业' },
  { rate: 0.71143, level: 'A+', color: '#2c9ffb', name: '小有所成' },
  { rate: 0.55, level: 'A', color: '#2c9ffb', name: '小有所成' },
  { rate: 0.38, level: 'B', color: '#1cc5da', name: '刚好够用' },
  { rate: 0.28, level: 'C', color: '#1cc5da', name: '勉强能用' },
  { rate: 0, level: 'D', color: '#949494', name: '仍需努力' }
];

export const EQUIP_LEVELS = [
  { rate: 0.8, level: 'ACE', color: '#f54040', name: '完美毕业' },
  { rate: 0.7, level: 'SSS', color: '#f54040', name: '大毕业+' },
  { rate: 0.6, level: 'SS', color: '#ffc51e', name: '大毕业' },
  { rate: 0.5, level: 'S', color: '#ffc51e', name: '小毕业' },
  { rate: 0.4, level: 'A', color: '#51c856', name: '小有所成' },
  { rate: 0.3, level: 'B', color: '#51c856', name: '刚好够用' },
  { rate: 0.2, level: 'C', color: '#1cc5da', name: '勉强能用' },
  { rate: 0, level: 'D', color: '#949494', name: '仍需努力' }
];

/** 品阶系数：金/橙 1.0，紫 0.8，其它 0.6。 */
export function rarityWeight(id) {
  if (!id) return 0.6;
  const s = String(id).toLowerCase();
  if (s.endsWith('_gold') || s.includes('_gold') || s.includes('_orange') || s.endsWith('_orange')) return 1;
  if (s.endsWith('_purple') || s.includes('_purple')) return 0.8;
  return 0.6;
}

export function qualityName(w) {
  return w === 1 ? '金色' : w === 0.8 ? '紫色' : '蓝色';
}

/** 插槽系数：id 里 cell1..cell6 → 1..6，缺省 2。 */
export function slotWeight(id) {
  if (!id) return 2;
  const m = String(id).match(/cell(\d)/);
  return m ? Number(m[1]) : 2;
}

/** 归一化分母：权重表里前 4 高的正 value 之和。 */
export function topWeightSum(subMap) {
  return Object.values(subMap).filter((v) => v > 0).sort((a, b) => b - a).slice(0, 4)
    .reduce((a, b) => a + b, 0);
}

/** 权重表 → { mainMap, subMap, mainNameMap }。 */
export function buildWeightMap(list) {
  const mainMap = {};
  const subMap = {};
  const mainNameMap = {};
  for (const o of list || []) {
    if (!o?.key) continue;
    if (typeof o.value === 'number') subMap[o.key] = o.value;
    if (typeof o.main_value === 'number') {
      mainMap[o.key] = o.main_value;
      if (o.name) mainNameMap[o.name] = o.main_value;
    }
  }
  return { mainMap, subMap, mainNameMap };
}

/** 单个词条 → 权重（id → 去 base 的 id → id+base → 中文名）。 */
export function propValue(prop, mainMap, mainNameMap) {
  const id = String(prop?.id ?? '');
  let v = mainMap[id] ?? 0;
  if (!v) v = mainMap[id.replace('base', '')] ?? 0;
  if (!v) v = mainMap[`${id}base`] ?? 0;
  if (!v && mainNameMap && prop?.name) v = mainNameMap[prop.name] ?? 0;
  return v || 0;
}

export function calcCoreMainScore(item, mainMap, mainNameMap) {
  if (!Array.isArray(item?.mainProperties) || !item.mainProperties.length) return 0;
  const rw = rarityWeight(item.id || '');
  let best = 0;
  for (const p of item.mainProperties) best = Math.max(best, propValue(p, mainMap, mainNameMap));
  return 50 * best * rw;
}

export function calcSubScore(item, subMap, denom, slotW) {
  if (!Array.isArray(item?.properties) || !item.properties.length || !(denom > 0)) return 0;
  const rw = rarityWeight(item.id || '');
  const sum = item.properties.reduce((a, p) => a + propValue(p, subMap), 0);
  return (10 / denom) * sum * slotW * rw;
}

/** 总分 + 等级。suit = { core: [...], pie: [...] }。 */
export function calcTotalScore(suit, maps) {
  const { mainMap = {}, subMap = {}, mainNameMap = {} } = maps || {};
  const denom = topWeightSum(subMap);
  let coreMain = 0;
  let coreSub = 0;
  let pie = 0;
  for (const it of suit?.core || []) {
    coreMain += calcCoreMainScore(it, mainMap, mainNameMap);
    coreSub += calcSubScore(it, subMap, denom, 10);
  }
  for (const it of suit?.pie || []) {
    pie += calcSubScore(it, subMap, denom, slotWeight(it.id || ''));
  }
  coreMain = Math.min(coreMain, 50);
  coreSub = Math.min(coreSub, 100);
  pie = Math.min(pie, 200);
  const totalScore = Math.round(100 * (coreMain + coreSub + pie)) / 100;
  return { totalScore, coreMainScore: coreMain, coreSubScore: coreSub, pieScore: pie, level: totalLevel(totalScore) };
}

export function totalLevel(score) {
  const r = score / TOTAL_MAX;
  for (const t of TOTAL_LEVELS) if (r >= t.rate) return t;
  return TOTAL_LEVELS[TOTAL_LEVELS.length - 1];
}

export function equipMaxScore(kind, slotW) {
  return kind === 'core' ? 150 : 10 * slotW;
}

export function equipScoreLevel(score, maxScore) {
  if (!(maxScore > 0)) return EQUIP_LEVELS[EQUIP_LEVELS.length - 1];
  const r = score / maxScore;
  for (const t of EQUIP_LEVELS) if (r >= t.rate) return t;
  return EQUIP_LEVELS[EQUIP_LEVELS.length - 1];
}

/** 「还差多少分毕业」那张表：原实现过滤 rate ≥ 0.787，所以只有 SS/SSS/ACE。 */
export function getScoreTargets() {
  return TOTAL_LEVELS.filter((t) => t.rate >= 0.787).map((t) => ({
    level: t.level,
    targetScore: Math.round(TOTAL_MAX * t.rate),
    name: t.name,
    color: t.color
  }));
}

const round2 = (x) => Math.round(100 * x) / 100;

/** 单件装备明细（对应工坊练度页点开一件驱动看到的那张表）。 */
export function explainEquip(item, kind, maps) {
  const { mainMap = {}, subMap = {}, mainNameMap = {} } = maps || {};
  const denom = topWeightSum(subMap);
  const qw = rarityWeight(item?.id || '');
  const cellCount = kind === 'core' ? 10 : slotWeight(item?.id || '');
  const totalW = (item?.properties || []).reduce((a, p) => a + (subMap[p.id] || 0), 0);
  // 全列（0 权重也列，工坊面板就是这样，只是权重低的不会高亮）
  const subProps = (item?.properties || [])
    .map((p) => ({ name: p.name, value: p.value, weight: subMap[p.id] || 0 }));

  if (kind === 'core') {
    const mainScore = calcCoreMainScore(item, mainMap, mainNameMap);
    const subScore = calcSubScore(item, subMap, denom, 10);
    const mainProps = (item?.mainProperties || [])
      .map((p) => ({ name: p.name, value: p.value, weight: propValue(p, mainMap, mainNameMap) }))
      .filter((p) => p.weight > 0);
    const totalScore = round2(mainScore + subScore);
    return {
      type: 'core',
      mainScore: round2(mainScore),
      subScore: round2(subScore),
      totalScore,
      qualityStr: qualityName(qw),
      qualityW: qw,
      cellCount,
      maxSubWeight: denom.toFixed(2),
      mainMaxW: mainProps.reduce((a, p) => Math.max(a, p.weight), 0).toFixed(2),
      totalW: totalW.toFixed(2),
      mainProps,
      subProps,
      level: equipScoreLevel(totalScore, equipMaxScore('core', cellCount))
    };
  }
  const subScore = calcSubScore(item, subMap, denom, cellCount);
  const totalScore = round2(subScore);
  return {
    type: 'pie',
    subScore: round2(subScore),
    totalScore,
    qualityStr: qualityName(qw),
    qualityW: qw,
    cellCount,
    maxSubWeight: denom.toFixed(2),
    totalW: totalW.toFixed(2),
    mainProps: [],
    subProps,
    level: equipScoreLevel(totalScore, equipMaxScore('pie', cellCount))
  };
}

/** 词条高亮阈值：权重 ≥ 0.4 在工坊里会染成米黄（#FFBE70）。 */
export const HIGHLIGHT_THRESHOLD = 0.4;
