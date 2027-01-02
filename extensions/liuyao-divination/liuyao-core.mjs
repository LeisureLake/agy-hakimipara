import { randomInt } from 'node:crypto';

const TRIGRAMS = [
  { code: 0, name: '坤', image: '地', element: '土', lines: [0, 0, 0], innerStem: '乙', inner: ['未', '巳', '卯'], outerStem: '癸', outer: ['丑', '亥', '酉'] },
  { code: 1, name: '震', image: '雷', element: '木', lines: [1, 0, 0], innerStem: '庚', inner: ['子', '寅', '辰'], outerStem: '庚', outer: ['午', '申', '戌'] },
  { code: 2, name: '坎', image: '水', element: '水', lines: [0, 1, 0], innerStem: '戊', inner: ['寅', '辰', '午'], outerStem: '戊', outer: ['申', '戌', '子'] },
  { code: 3, name: '兑', image: '泽', element: '金', lines: [1, 1, 0], innerStem: '丁', inner: ['巳', '卯', '丑'], outerStem: '丁', outer: ['亥', '酉', '未'] },
  { code: 4, name: '艮', image: '山', element: '土', lines: [0, 0, 1], innerStem: '丙', inner: ['辰', '午', '申'], outerStem: '丙', outer: ['戌', '子', '寅'] },
  { code: 5, name: '离', image: '火', element: '火', lines: [1, 0, 1], innerStem: '己', inner: ['卯', '丑', '亥'], outerStem: '己', outer: ['酉', '未', '巳'] },
  { code: 6, name: '巽', image: '风', element: '木', lines: [0, 1, 1], innerStem: '辛', inner: ['丑', '亥', '酉'], outerStem: '辛', outer: ['未', '巳', '卯'] },
  { code: 7, name: '乾', image: '天', element: '金', lines: [1, 1, 1], innerStem: '甲', inner: ['子', '寅', '辰'], outerStem: '壬', outer: ['午', '申', '戌'] },
];
const TRIGRAM_BY_CODE = new Map(TRIGRAMS.map((item) => [item.code, item]));

// 文王卦序：卦名、下卦码、上卦码；三爻码按自下而上编码。
const HEXAGRAM_ROWS = [
  ['乾', 7, 7], ['坤', 0, 0], ['屯', 1, 2], ['蒙', 2, 4], ['需', 7, 2], ['讼', 2, 7], ['师', 2, 0], ['比', 0, 2],
  ['小畜', 7, 6], ['履', 3, 7], ['泰', 7, 0], ['否', 0, 7], ['同人', 5, 7], ['大有', 7, 5], ['谦', 4, 0], ['豫', 0, 1],
  ['随', 1, 3], ['蛊', 6, 4], ['临', 3, 0], ['观', 0, 6], ['噬嗑', 1, 5], ['贲', 5, 4], ['剥', 0, 4], ['复', 1, 0],
  ['无妄', 1, 7], ['大畜', 7, 4], ['颐', 1, 4], ['大过', 6, 3], ['坎', 2, 2], ['离', 5, 5], ['咸', 4, 3], ['恒', 6, 1],
  ['遁', 4, 7], ['大壮', 7, 1], ['晋', 0, 5], ['明夷', 5, 0], ['家人', 5, 6], ['睽', 3, 5], ['蹇', 4, 2], ['解', 2, 1],
  ['损', 3, 4], ['益', 1, 6], ['夬', 7, 3], ['姤', 6, 7], ['萃', 0, 3], ['升', 6, 0], ['困', 2, 3], ['井', 6, 2],
  ['革', 5, 3], ['鼎', 6, 5], ['震', 1, 1], ['艮', 4, 4], ['渐', 4, 6], ['归妹', 3, 1], ['丰', 5, 1], ['旅', 4, 5],
  ['巽', 6, 6], ['兑', 3, 3], ['涣', 2, 6], ['节', 3, 2], ['中孚', 3, 6], ['小过', 4, 1], ['既济', 5, 2], ['未济', 2, 5],
];
const HEXAGRAM_BY_PAIR = new Map(HEXAGRAM_ROWS.map(([name, lower, upper], i) => [`${lower}:${upper}`, { number: i + 1, name, lower, upper }]));

const PALACES = [
  { name: '坤', element: '土' }, { name: '震', element: '木' },
  { name: '坎', element: '水' }, { name: '兑', element: '金' },
  { name: '艮', element: '土' }, { name: '离', element: '火' },
  { name: '巽', element: '木' }, { name: '乾', element: '金' },
];
const PALACE_BY_PATTERN = new Map();
const GENERATION_NAMES = ['本宫', '一世', '二世', '三世', '四世', '五世', '游魂', '归魂'];
const SHI_POSITIONS = [5, 0, 1, 2, 3, 4, 3, 2];
export const YAO_LABELS = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];

const STEMS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
const BRANCHES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
const BRANCH_ELEMENTS = {
  子: '水', 丑: '土', 寅: '木', 卯: '木', 辰: '土', 巳: '火',
  午: '火', 未: '土', 申: '金', 酉: '金', 戌: '土', 亥: '水',
};
const GENERATES = { 木: '火', 火: '土', 土: '金', 金: '水', 水: '木' };
const CONTROLS = { 木: '土', 土: '水', 水: '火', 火: '金', 金: '木' };
const SIX_SPIRITS = ['青龙', '朱雀', '勾陈', '螣蛇', '白虎', '玄武'];
const SIX_SPIRIT_START = {
  甲: '青龙', 乙: '青龙', 丙: '朱雀', 丁: '朱雀', 戊: '勾陈',
  己: '螣蛇', 庚: '白虎', 辛: '白虎', 壬: '玄武', 癸: '玄武',
};

function flipLine(bits, index) {
  const out = bits.slice();
  out[index] = out[index] ? 0 : 1;
  return out;
}

function patternKey(bits) {
  return bits.join('');
}

(function buildPalaceIndex() {
  for (const trigram of TRIGRAMS) {
    const base = trigram.lines.concat(trigram.lines);
    let state = base.slice();
    const states = [state.slice()];
    for (let i = 0; i < 5; i += 1) {
      state = flipLine(state, i);
      states.push(state.slice());
    }
    const wander = flipLine(states[5], 3);
    states.push(wander);
    states.push(base.slice(0, 3).concat(wander.slice(3)));

    const palace = PALACES.find((item) => item.name === trigram.name);
    for (let rank = 0; rank < states.length; rank += 1) {
      const shi = SHI_POSITIONS[rank];
      PALACE_BY_PATTERN.set(patternKey(states[rank]), {
        palace: palace.name,
        element: palace.element,
        generation: GENERATION_NAMES[rank],
        shi,
        ying: (shi + 3) % 6,
      });
    }
  }
})();

export function computeBeijingDayGanZhi(nowMs = Date.now()) {
  const bj = new Date(nowMs + 8 * 3600 * 1000);
  const y = bj.getUTCFullYear();
  const m = bj.getUTCMonth() + 1;
  const d = bj.getUTCDate();
  const a = Math.floor((14 - m) / 12);
  const yy = y + 4800 - a;
  const mm = m + 12 * a - 3;
  const jdn = d + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) - 32045;
  const dayStem = STEMS[(jdn + 9) % 10];
  const dayBranch = BRANCHES[(jdn + 1) % 12];
  return {
    dateLabel: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    dayStem,
    dayBranch,
    dayGanZhi: `${dayStem}${dayBranch}`,
  };
}

function elementOfBranch(branch) {
  return BRANCH_ELEMENTS[branch] || '';
}

function sixRelative(palaceElement, branchElement) {
  if (palaceElement === branchElement) return '兄弟';
  if (GENERATES[palaceElement] === branchElement) return '子孙';
  if (GENERATES[branchElement] === palaceElement) return '父母';
  if (CONTROLS[palaceElement] === branchElement) return '妻财';
  if (CONTROLS[branchElement] === palaceElement) return '官鬼';
  return '未知';
}

function trigramCode(bits) {
  return bits[0] + (bits[1] * 2) + (bits[2] * 4);
}

function hexagramFor(bits) {
  const lower = trigramCode(bits.slice(0, 3));
  const upper = trigramCode(bits.slice(3, 6));
  const row = HEXAGRAM_BY_PAIR.get(`${lower}:${upper}`);
  if (!row) throw new Error('卦象结构无法映射到六十四卦');
  const lowerTrigram = TRIGRAM_BY_CODE.get(lower);
  const upperTrigram = TRIGRAM_BY_CODE.get(upper);
  const title = lower === upper
    ? `${row.name}为${upperTrigram.image}`
    : `${upperTrigram.image}${lowerTrigram.image}${row.name}`;
  return {
    ...row,
    title,
    lowerName: lowerTrigram.name,
    lowerImage: lowerTrigram.image,
    upperName: upperTrigram.name,
    upperImage: upperTrigram.image,
  };
}

function naJiaFor(bits) {
  const lower = TRIGRAM_BY_CODE.get(trigramCode(bits.slice(0, 3)));
  const upper = TRIGRAM_BY_CODE.get(trigramCode(bits.slice(3, 6)));
  return bits.map((_yang, i) => {
    const isOuter = i >= 3;
    const trigram = isOuter ? upper : lower;
    const localIndex = isOuter ? i - 3 : i;
    const branch = (isOuter ? trigram.outer : trigram.inner)[localIndex];
    const stem = isOuter ? trigram.outerStem : trigram.innerStem;
    const element = elementOfBranch(branch);
    return { stem, branch, ganZhi: `${stem}${branch}`, element };
  });
}

function describeHexagram(bits) {
  const gua = hexagramFor(bits);
  const palace = PALACE_BY_PATTERN.get(patternKey(bits));
  if (!palace) throw new Error('卦象未能归入八宫');
  return {
    number: gua.number,
    name: gua.name,
    title: gua.title,
    upperTrigram: `${gua.upperImage}（${gua.upperName}）`,
    lowerTrigram: `${gua.lowerImage}（${gua.lowerName}）`,
    palace: palace.palace,
    palaceElement: palace.element,
    generation: palace.generation,
    shiPosition: palace.shi + 1,
    yingPosition: palace.ying + 1,
  };
}

export function parseProvidedLines(value) {
  if (Array.isArray(value)) {
    if (value.length !== 6 || value.some((n) => ![6, 7, 8, 9].includes(Number(n)))) return null;
    return value.map(Number);
  }
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const compact = raw
    .replace(/[，、;；|]/g, ',')
    .replace(/\s+/g, ',')
    .replace(/[\[\]()]/g, '')
    .replace(/,+/g, ',')
    .replace(/^,|,$/g, '');
  if (/^[6789]{6}$/.test(compact)) return compact.split('').map(Number);
  const parts = compact.split(',').filter(Boolean);
  if (parts.length !== 6 || parts.some((part) => !/^[6789]$/.test(part))) return null;
  return parts.map(Number);
}

function coinTossValue() {
  let sum = 0;
  for (let i = 0; i < 3; i += 1) sum += randomInt(0, 2) === 0 ? 2 : 3;
  return sum;
}

function normalizeDayStem(value) {
  const stem = String(value ?? '').trim().slice(0, 1);
  return Object.prototype.hasOwnProperty.call(SIX_SPIRIT_START, stem) ? stem : '';
}

export function parseLiuyaoArgs(rawArgs = '', { autoDayStem = true } = {}) {
  let text = String(rawArgs || '').trim();
  let lines = '';
  let dayStem = '';
  let daySource = '';

  const stemMatch = text.match(/(?:日干|干)[:：\s]*([甲乙丙丁戊己庚辛壬癸])/);
  if (stemMatch) {
    dayStem = stemMatch[1];
    daySource = 'manual';
    text = text.replace(stemMatch[0], ' ').trim();
  }

  const linesMatch = text.match(/(?:^|\s)([6789](?:[,，、;；|\s]*[6789]){5})(?=$|\s)/);
  if (linesMatch) {
    lines = linesMatch[1];
    text = text.replace(linesMatch[1], ' ').trim();
  }

  if (!dayStem && autoDayStem) {
    const info = computeBeijingDayGanZhi();
    dayStem = info.dayStem;
    daySource = `auto:${info.dateLabel}:${info.dayGanZhi}`;
  }

  const question = text.replace(/\s+/g, ' ').trim().slice(0, 240);
  return { lines, dayStem, daySource, question };
}

export function castLiuyao(args = {}) {
  const supplied = String(args.lines ?? '').trim();
  const lineValues = supplied ? parseProvidedLines(args.lines) : null;
  if (supplied && !lineValues) {
    return { error: '爻值格式无效。请按初爻到上爻提供六个 6/7/8/9，例如 7,8,8,9,7,6 或 788976。' };
  }

  const values = lineValues || Array.from({ length: 6 }, () => coinTossValue());
  const bits = values.map((n) => (n === 7 || n === 9 ? 1 : 0));
  const movingPositions = values.map((n, i) => (n === 6 || n === 9 ? i + 1 : null)).filter(Boolean);
  const changedBits = bits.map((bit, i) => (values[i] === 6 || values[i] === 9 ? 1 - bit : bit));
  const hasMoving = movingPositions.length > 0;
  const main = describeHexagram(bits);
  const changed = hasMoving ? describeHexagram(changedBits) : null;
  const mutualBits = [bits[1], bits[2], bits[3], bits[2], bits[3], bits[4]];
  const mutual = describeHexagram(mutualBits);
  const mainNaJia = naJiaFor(bits);
  const changedNaJia = hasMoving ? naJiaFor(changedBits) : null;
  const dayStem = normalizeDayStem(args.dayStem);
  const spiritStart = dayStem ? SIX_SPIRITS.indexOf(SIX_SPIRIT_START[dayStem]) : -1;

  const lineChart = values.map((value, i) => {
    const original = mainNaJia[i];
    const isMoving = value === 6 || value === 9;
    const changedLine = isMoving && changedNaJia ? changedNaJia[i] : null;
    return {
      position: i + 1,
      label: YAO_LABELS[i],
      value,
      yinYang: bits[i] ? '阳' : '阴',
      moving: isMoving,
      role: i === main.shiPosition - 1 ? '世' : (i === main.yingPosition - 1 ? '应' : ''),
      sixSpirit: spiritStart >= 0 ? SIX_SPIRITS[(spiritStart + i) % SIX_SPIRITS.length] : null,
      original: {
        ganZhi: original.ganZhi,
        branch: original.branch,
        element: original.element,
        sixRelative: sixRelative(main.palaceElement, original.element),
      },
      changed: changedLine
        ? {
            yinYang: changedBits[i] ? '阳' : '阴',
            ganZhi: changedLine.ganZhi,
            branch: changedLine.branch,
            element: changedLine.element,
            sixRelative: sixRelative(main.palaceElement, changedLine.element),
          }
        : null,
    };
  });

  const question = String(args.question || '').trim().slice(0, 240);
  return {
    question: question || null,
    casting: lineValues ? '实摇爻值' : '真随机模拟三枚钱法',
    lineValues: values,
    movingPositions,
    mainHexagram: main,
    changedHexagram: changed,
    mutualHexagram: mutual,
    lineChart,
    dayStem: dayStem || null,
    daySource: String(args.daySource || ''),
  };
}

function yaoSymbol(value) {
  if (value === 6) return '━━  ━━ ×';
  if (value === 9) return '━━━━━━ ○';
  return value === 7 ? '━━━━━━' : '━━  ━━';
}

export function formatLiuyaoChart(result, { showNotes = true } = {}) {
  const lines = [
    `六爻排盘（${result.casting}）`,
    result.question ? `所问：${result.question}` : '',
    `本卦：第${result.mainHexagram.number}卦 ${result.mainHexagram.title}｜${result.mainHexagram.palace}宫${result.mainHexagram.palaceElement}·${result.mainHexagram.generation}`,
    `世爻：${result.mainHexagram.shiPosition}爻　应爻：${result.mainHexagram.yingPosition}爻`,
    `之卦：${result.changedHexagram ? `第${result.changedHexagram.number}卦 ${result.changedHexagram.title}` : '无动爻'}`,
    `互卦：第${result.mutualHexagram.number}卦 ${result.mutualHexagram.title}`,
    `动爻：${result.movingPositions.length ? result.movingPositions.map((n) => YAO_LABELS[n - 1]).join('、') : '无'}`,
    '卦象（上爻在上，初爻在下）：',
  ].filter(Boolean);

  for (let i = 5; i >= 0; i -= 1) {
    const row = result.lineChart[i];
    const yao = row.label.padStart(2, '　');
    const role = row.role ? `〔${row.role}〕` : '　　';
    const spirit = row.sixSpirit ? `${row.sixSpirit} ` : '';
    const kin = `${row.original.sixRelative}${row.original.ganZhi}${row.original.element}`;
    const changed = row.changed ? ` → ${row.changed.sixRelative}${row.changed.ganZhi}${row.changed.element}` : '';
    lines.push(`${yao} ${role} ${spirit}${kin} ${yaoSymbol(row.value)}${changed}`);
  }
  lines.push(`爻值（初→上）：${result.lineValues.join(',')}`);
  if (result.dayStem) {
    const ds = result.daySource.startsWith('auto:')
      ? `六神按北京时间今日日干「${result.dayStem}」（${result.daySource.slice(5)}）起排。`
      : `六神按指定日干「${result.dayStem}」起排。`;
    lines.push(ds);
  } else {
    lines.push('六神未排（未提供日干）。');
  }
  if (showNotes) {
    lines.push('注：6老阴(动→阳) 7少阳 8少阴 9老阳(动→阴)；未自动判断旺衰/旬空/应期。');
  }
  return lines.join('\n');
}

export function buildLiuyaoSummary(result) {
  const mv = result.movingPositions.length ? result.movingPositions.join(',') : '无';
  const ch = result.changedHexagram ? result.changedHexagram.title : '无动爻';
  return `六爻[${result.question || '未填所问'}] 本卦:${result.mainHexagram.title} 之卦:${ch} 互卦:${result.mutualHexagram.title} 动爻:${mv} 爻值:${result.lineValues.join('')}`.slice(0, 195);
}
