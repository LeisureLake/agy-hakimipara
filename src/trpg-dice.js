/**
 * TRPG 跑团骰娘引擎 & 人物卡持久化 (src/trpg-dice.js)
 *
 * - 零 Token 加密真随机指令（.r/.rb/.rp/.rh/.ra/.rc/.rah/.rab/.rap/.sc/.st/.coc/.dnd/.ri/.ti/.li/.en/.setcoc/.nn/.jrrp/.trpg）
 * - 全指令支持无空格连写（如 .ra力量60、.r1d6+2伤害、.sc1/1d6、.st力量60hp12）
 * - 使用 node:crypto.randomInt 保证真随机，严禁 Math.random
 * - 支持按 (sessionKey, userId) 隔离持久化人物卡、自定义角色名、战斗先攻表与分群房规
 * - 支持大成功 / 大失败导出 critEvent，触发 AI 人设吐槽联动
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const TRPG_RULE_SETS = ['coc7', 'coc7-strict', 'coc7-0', 'coc7-1', 'coc7-2', 'coc7-3', 'coc7-4', 'dnd5e'];

export const DEFAULT_TRPG_CONFIG = Object.freeze({
  enabled: false,
  allowGroups: [],
  ruleSet: 'coc7',
  personaRoastOnCrit: true,
  allowAiTools: true,
});

const ATTR_ALIASES = new Map([
  ['hp', 'hp'], ['生命', 'hp'], ['体力', 'hp'], ['生命值', 'hp'],
  ['mp', 'mp'], ['魔法', 'mp'], ['魔法值', 'mp'], ['魔力', 'mp'],
  ['san', 'san'], ['理智', 'san'], ['理智值', 'san'], ['san值', 'san'],
  ['luck', 'luck'], ['lck', 'luck'], ['幸运', 'luck'], ['运气', 'luck'],
  ['str', 'str'], ['力量', 'str'],
  ['con', 'con'], ['体质', 'con'],
  ['siz', 'siz'], ['体型', 'siz'],
  ['dex', 'dex'], ['敏捷', 'dex'],
  ['app', 'app'], ['外貌', 'app'], ['魅力', 'app'],
  ['int', 'int'], ['智力', 'int'], ['灵感', 'int'],
  ['pow', 'pow'], ['意志', 'pow'],
  ['edu', 'edu'], ['教育', 'edu'],
  ['db', 'db'], ['体格', 'build'], ['build', 'build'],
  ['mov', 'mov'], ['移动', 'mov'], ['移动力', 'mov'],
  ['cm', '克苏鲁神话'], ['克苏鲁神话', '克苏鲁神话'], ['克苏鲁', '克苏鲁神话'],
  ['侦查', '侦查'], ['聆听', '聆听'], ['心理学', '心理学'],
  ['图书馆', '图书馆'], ['图书馆使用', '图书馆'],
  ['话术', '话术'], ['说服', '说服'], ['魅惑', '魅惑'], ['恐吓', '恐吓'],
  ['潜行', '潜行'], ['闪避', '闪避'], ['斗殴', '斗殴'], ['格斗', '斗殴'], ['射击', '射击'],
  ['手枪', '手枪'], ['步枪', '步枪'],
  ['急救', '急救'], ['医学', '医学'], ['精神分析', '精神分析'],
  ['信用', '信用评级'], ['信誉', '信用评级'], ['信用评级', '信用评级'],
  ['计算机', '计算机使用'], ['电脑', '计算机使用'], ['计算机使用', '计算机使用'],
  ['机械维修', '机械维修'], ['电器维修', '电器维修'], ['汽车驾驶', '驾驶'], ['驾驶', '驾驶'],
  ['开锁', '锁匠'], ['撬锁', '锁匠'], ['锁匠', '锁匠'], ['妙手', '妙手'],
  ['乔装', '乔装'], ['导航', '导航'], ['博物学', '博物学'], ['神秘学', '神秘学'],
  ['追踪', '追踪'], ['投掷', '投掷'], ['攀爬', '攀爬'], ['跳跃', '跳跃'], ['游泳', '游泳'],
  ['估价', '估价'], ['会计', '会计'], ['历史', '历史'], ['法律', '法律'],
  ['考古学', '考古学'], ['人类学', '人类学'], ['生存', '生存'], ['领航', '导航'],
]);

const COC7_HOUSE_RULES = Object.freeze({
  '0': {
    id: 'coc7-strict',
    name: '0 - CoC 7 官方严格规则',
    desc: '出目 1 为大成功；目标值 < 50 时 96~100 为大失败，否则仅 100 为大失败',
  },
  '1': {
    id: 'coc7',
    name: '1 - 默认常用村规',
    desc: '出目 1~5 且 ≤ 目标值为大成功；目标值 < 50 时 96~100 为大失败，否则仅 100 为大失败',
  },
  '2': {
    id: 'coc7-2',
    name: '2 - 严格惩罚村规',
    desc: '出目 1~5 且 ≤ 目标值为大成功；无论目标值大小，96~100 均判定为大失败',
  },
  '3': {
    id: 'coc7-3',
    name: '3 - 宽松爽团村规',
    desc: '出目 1~5 无条件大成功（即使技能不足 5）；96~100 无条件大失败',
  },
  '4': {
    id: 'coc7-4',
    name: '4 - 极严村规',
    desc: '仅出目 1 为大成功；96~100 均判定为大失败',
  },
});

const TI_SYMPTOMS = Object.freeze([
  '失忆：调查员回想不起离开安全地点后的任何事件，只记得自己身处此刻（持续 1d10 轮）',
  '假性残疾：调查员陷入心理性失明、失聪或某条肢体失去知觉（持续 1d10 轮）',
  '暴力倾向：陷入红眼狂暴状态，对周围所有人（无论敌友）无差别发起攻击（持续 1d10 轮）',
  '偏执：调查员对所有人充满猜忌，坚信周围正有人密谋加害自己（持续 1d10 轮）',
  '人际依赖：对某位在场角色或关键物品产生病态依恋，不愿离开其半步（持续 1d10 轮）',
  '昏厥：调查员当场昏厥倒地，失去意识直至清醒（持续 1d10 轮）',
  '逃避行为：强烈恐慌驱使调查员不顾一切逃离当前位置（持续 1d10 轮）',
  '歇斯底里：失控大笑、痛哭或尖叫胡言乱语，无法正常沟通（持续 1d10 轮）',
  '恐惧症：陷入特定恐惧发作（如黑暗/幽闭/血液/尖锐物等）并本能躲避（持续 1d10 轮）',
  '躁狂症：陷入强迫性亢奋行为（如反复计数/擦拭/大声念诵）难以自控（持续 1d10 轮）',
]);

const LI_SYMPTOMS = Object.freeze([
  '失忆：醒来后身处陌生之处，完全忘记了近一段时间里自己的身份与经历（持续 1d10 小时）',
  '被窃：清醒后发现身上贵重物品遗失，但毫无被盗过程记忆（持续 1d10 小时）',
  '遍体鳞伤：HP 降至一半或满身淤痕，却无法回忆伤势从何而来（持续 1d10 小时）',
  '暴力倾向：醒来时身边物品狼藉甚至有人受伤，手中握着凶器却无印象（持续 1d10 小时）',
  '极端信念：对某一事物或执念产生极端狂热或虚无偏执的信仰（持续 1d10 小时）',
  '重要之人：不顾当前危险一心试图寻找或保护心目中的重要之人（持续 1d10 小时）',
  '被收容：在警局拘留室、精神病院或病房的约束床上醒来，记忆支离破碎（持续 1d10 小时）',
  '逃避现实：发现自己已经身处远离案发现场的车站、旅馆或公路上（持续 1d10 小时）',
  '恐惧症：留下强烈的恐惧症后遗症，遇到相关刺激即极度失态（持续 1d10 小时）',
  '躁狂症：留下明显的强迫性躁狂表现，伴随短暂的失控期（持续 1d10 小时）',
]);

export function normalizeAttrName(rawName = '') {
  const s = String(rawName || '').trim();
  if (!s) return '';
  const low = s.toLowerCase();
  return ATTR_ALIASES.get(low) || ATTR_ALIASES.get(s) || s.slice(0, 24);
}

export function normalizeTrpgConfig(raw = {}, existing = DEFAULT_TRPG_CONFIG) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const prev = existing && typeof existing === 'object' ? existing : DEFAULT_TRPG_CONFIG;

  const parseGroups = (val) => {
    const arr = Array.isArray(val)
      ? val
      : (typeof val === 'string' ? val.split(/[\s,，、;；]+/).filter(Boolean) : []);
    const parsed = [...new Set(
      arr.map((x) => String(x || '').trim().replace(/^(?:(?:qq|wechat):)?group:/i, ''))
        .filter((x) => /^\d{4,20}$/.test(x))
    )].slice(0, 100);
    if (arr.length > 0 && parsed.length === 0) return ['__invalid_none__'];
    return parsed;
  };

  const ruleRaw = String(src.ruleSet !== undefined ? src.ruleSet : (prev.ruleSet || 'coc7')).trim().toLowerCase();
  const ruleSet = TRPG_RULE_SETS.includes(ruleRaw) ? ruleRaw : 'coc7';

  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : Boolean(prev.enabled),
    allowGroups: src.allowGroups !== undefined ? parseGroups(src.allowGroups) : parseGroups(prev.allowGroups),
    ruleSet,
    personaRoastOnCrit: src.personaRoastOnCrit !== undefined
      ? Boolean(src.personaRoastOnCrit)
      : (prev.personaRoastOnCrit !== false),
    allowAiTools: src.allowAiTools !== undefined
      ? Boolean(src.allowAiTools)
      : (prev.allowAiTools !== false),
  };
}

export function isTrpgSessionAllowed(sessionKey, config = DEFAULT_TRPG_CONFIG) {
  const cfg = normalizeTrpgConfig(config);
  if (!cfg.enabled) return false;
  const k = String(sessionKey || '').trim();
  if (!k) return false;
  if (!cfg.allowGroups.length) return true;
  const m = /^(?:(?:qq|wechat):)?group:(\d+)$/i.exec(k);
  if (m) {
    const gid = m[1];
    return cfg.allowGroups.includes(gid) || cfg.allowGroups.includes(k);
  }
  return false;
}

function rollSingleDie(sides) {
  return crypto.randomInt(1, sides + 1);
}

/**
 * 投掷一次 CoC 7 奖惩骰（b/b1~b5 奖励骰，p/p1~p5 惩罚骰）。
 */
function rollBonusOrPenaltyDie(kind, count = 1) {
  const cnt = Math.max(1, Math.min(5, Math.round(Number(count) || 1)));
  const units = crypto.randomInt(0, 10);
  const tensRolls = [];
  for (let i = 0; i < cnt + 1; i += 1) {
    tensRolls.push(crypto.randomInt(0, 10) * 10);
  }
  const candidates = tensRolls.map((t) => (t === 0 && units === 0 ? 100 : t + units));
  const total = kind === 'b' ? Math.min(...candidates) : Math.max(...candidates);
  const label = kind === 'b' ? `奖励骰(${cnt})` : `惩罚骰(${cnt})`;
  return {
    total,
    candidates,
    detail: `${label}[${candidates.join(', ')}] → ${total}`,
  };
}

/**
 * 解析并投掷一次表达式（不含 `#` 重复前缀）：支持 `d100`, `d`, `3d6+2`, `2d20kh1`, `4d6k3`, `2d20kl1`, `b1`, `p2`。
 */
function rollOnceExpression(singleExpr) {
  let clean = String(singleExpr || '').replace(/\s+/g, '').toLowerCase();
  if (!clean) throw new Error('骰子表达式不能为空');
  if (clean === 'd') clean = '1d100';

  // CoC 7 奖惩骰快捷写法：b / b1 / b2 / p / p1 / p2
  const bpMatch = /^([bp])(\d*)$/.exec(clean);
  if (bpMatch) {
    const kind = bpMatch[1];
    const cnt = bpMatch[2] ? Number(bpMatch[2]) : 1;
    if (!Number.isInteger(cnt) || cnt < 1 || cnt > 5) {
      throw new Error('奖惩骰数量需在 1~5 之间');
    }
    const bp = rollBonusOrPenaltyDie(kind, cnt);
    return {
      expr: clean,
      total: bp.total,
      detail: bp.detail,
    };
  }

  // 多段加减词法切分：+ / - 开头保持符号
  const norm = /^[+-]/.test(clean) ? clean : `+${clean}`;
  const tokens = norm.match(/[+-][^+-]+/g);
  if (!tokens || tokens.join('') !== norm) {
    throw new Error(`无法解析骰子表达式：${singleExpr}`);
  }
  if (tokens.length > 16) {
    throw new Error('表达式段数过多（最多 16 段）');
  }

  let total = 0;
  const detailParts = [];
  let hasDice = false;

  for (let idx = 0; idx < tokens.length; idx += 1) {
    const tok = tokens[idx];
    const sign = tok[0] === '-' ? -1 : 1;
    const body = tok.slice(1);
    const signPrefix = idx === 0 ? (sign < 0 ? '-' : '') : (sign < 0 ? ' - ' : ' + ');

    if (/^\d+$/.test(body)) {
      const val = Number(body);
      if (val > 1_000_000) throw new Error('常数过大');
      total += sign * val;
      detailParts.push(`${signPrefix}${val}`);
      continue;
    }

    const dm = /^(\d*)d(\d+)(?:(kh|kl|k)(\d+))?$/.exec(body);
    if (!dm) {
      throw new Error(`非法骰子项：${body}`);
    }
    hasDice = true;
    const count = dm[1] ? Number(dm[1]) : 1;
    const sides = Number(dm[2]);
    const keepMode = dm[3] === 'k' ? 'kh' : (dm[3] || '');
    const keepCount = dm[4] ? Number(dm[4]) : 0;

    if (!Number.isInteger(count) || count < 1 || count > 100) {
      throw new Error('单组骰子颗数必须在 1~100 之间');
    }
    if (!Number.isInteger(sides) || sides < 1 || sides > 10000) {
      throw new Error('骰子面数必须在 1~10000 之间');
    }

    const rolls = [];
    for (let i = 0; i < count; i += 1) {
      rolls.push(rollSingleDie(sides));
    }

    let kept = rolls;
    if (keepMode) {
      if (!Number.isInteger(keepCount) || keepCount < 1 || keepCount > count) {
        throw new Error(`保留颗数 ${keepCount} 超出总颗数 ${count}`);
      }
      const indexed = rolls.map((v, i) => ({ v, i }));
      indexed.sort((a, b) => (keepMode === 'kh' ? b.v - a.v : a.v - b.v));
      const pickedSet = new Set(indexed.slice(0, keepCount).map((x) => x.i));
      kept = rolls.filter((_v, i) => pickedSet.has(i));
    }

    const sum = kept.reduce((a, b) => a + b, 0);
    total += sign * sum;
    if (count === 1 && !keepMode) {
      detailParts.push(`${signPrefix}${sum}`);
    } else if (keepMode) {
      detailParts.push(`${signPrefix}[${rolls.join(',')}]取(${kept.join(',')})=${sum}`);
    } else {
      detailParts.push(`${signPrefix}[${rolls.join('+')}]`);
    }
  }

  if (!hasDice && tokens.length === 1) {
    throw new Error(`未包含骰子（例如 1d100 或 2d6+3）：${singleExpr}`);
  }

  return {
    expr: clean,
    total,
    detail: detailParts.join(''),
  };
}

/**
 * 投掷完整骰子表达式，支持 `3#2d6+1` 重复投掷。
 */
export function rollDiceExpression(rawExpr = '1d100') {
  const input = String(rawExpr || '1d100').trim();
  const repMatch = /^(\d+)\s*#\s*(.+)$/.exec(input);
  let repeat = 1;
  let body = input;
  if (repMatch) {
    repeat = Number(repMatch[1]);
    body = repMatch[2].trim();
    if (!Number.isInteger(repeat) || repeat < 1 || repeat > 10) {
      throw new Error('重复次数必须在 1~10 之间');
    }
  }

  const results = [];
  for (let i = 0; i < repeat; i += 1) {
    results.push(rollOnceExpression(body));
  }

  return {
    expr: input,
    repeat,
    results,
    total: results.length === 1 ? results[0].total : results.map((r) => r.total),
  };
}

/**
 * 归一化房规 ID（支持 0~4 / strict / coc7）。
 */
export function resolveCoc7RuleId(ruleSet = 'coc7') {
  const raw = String(ruleSet || 'coc7').trim().toLowerCase();
  if (raw === '0' || raw === 'strict' || raw === 'coc7-0' || raw === 'coc7-strict') return 'coc7-strict';
  if (raw === '1' || raw === 'coc7-1' || raw === 'coc7' || raw === 'default') return 'coc7';
  if (raw === '2' || raw === 'coc7-2') return 'coc7-2';
  if (raw === '3' || raw === 'coc7-3') return 'coc7-3';
  if (raw === '4' || raw === 'coc7-4') return 'coc7-4';
  return 'coc7';
}

/**
 * CoC 7 版成功率判定（含通用规则与 0~4 房规）。
 */
export function judgeCoc7(roll, target, ruleSet = 'coc7') {
  const r = Number(roll);
  const t = Math.max(0, Math.min(999, Math.round(Number(target) || 0)));
  const rule = resolveCoc7RuleId(ruleSet);

  let isCritSuccess = false;
  if (rule === 'coc7-strict' || rule === 'coc7-4') {
    isCritSuccess = r === 1;
  } else if (rule === 'coc7-3') {
    isCritSuccess = r >= 1 && r <= 5;
  } else {
    isCritSuccess = r === 1 || (r <= 5 && t >= 5 && r <= t);
  }
  if (isCritSuccess) {
    return { tier: 'crit_success', label: '🌟 大成功', success: true, isCrit: true };
  }

  let isFumble = false;
  if (rule === 'coc7-2' || rule === 'coc7-3' || rule === 'coc7-4') {
    isFumble = r >= 96;
  } else {
    isFumble = r === 100 || (t < 50 && r >= 96);
  }
  if (isFumble) {
    return { tier: 'fumble', label: '💀 大失败', success: false, isCrit: true };
  }

  if (r <= Math.floor(t / 5) && r <= t) {
    return { tier: 'extreme', label: '✨ 极难成功', success: true, isCrit: false };
  }
  if (r <= Math.floor(t / 2) && r <= t) {
    return { tier: 'hard', label: '👍 困难成功', success: true, isCrit: false };
  }
  if (r <= t) {
    return { tier: 'regular', label: '✅ 成功', success: true, isCrit: false };
  }
  return { tier: 'fail', label: '❌ 失败', success: false, isCrit: false };
}

function calcCocDbAndBuild(str, siz) {
  const sum = str + siz;
  if (sum <= 64) return { db: '-2', build: -2 };
  if (sum <= 84) return { db: '-1', build: -1 };
  if (sum <= 124) return { db: '0', build: 0 };
  if (sum <= 164) return { db: '+1d4', build: 1 };
  if (sum <= 204) return { db: '+1d6', build: 2 };
  return { db: '+2d6', build: 3 };
}

function calcCocMov(str, dex, siz) {
  if (dex < siz && str < siz) return 7;
  if (dex > siz && str > siz) return 9;
  return 8;
}

function formatCocAttributeRoll() {
  const r3 = () => (rollSingleDie(6) + rollSingleDie(6) + rollSingleDie(6)) * 5;
  const r2p6 = () => (rollSingleDie(6) + rollSingleDie(6) + 6) * 5;
  const str = r3();
  const con = r3();
  const siz = r2p6();
  const dex = r3();
  const app = r3();
  const intVal = r2p6();
  const pow = r3();
  const edu = r2p6();
  const luck = r3();
  const hp = Math.floor((con + siz) / 10);
  const mp = Math.floor(pow / 5);
  const san = pow;
  const { db, build } = calcCocDbAndBuild(str, siz);
  const mov = calcCocMov(str, dex, siz);
  const sumNoLuck = str + con + siz + dex + app + intVal + pow + edu;
  return {
    attrs: { str, con, siz, dex, app, int: intVal, pow, edu, luck, hp, mp, san, db, build, mov },
    total: sumNoLuck,
    totalWithLuck: sumNoLuck + luck,
  };
}

function formatDndArray() {
  const arr = [];
  for (let i = 0; i < 6; i += 1) {
    const r = [rollSingleDie(6), rollSingleDie(6), rollSingleDie(6), rollSingleDie(6)];
    r.sort((a, b) => a - b);
    arr.push(r[1] + r[2] + r[3]);
  }
  return { values: arr, sum: arr.reduce((a, b) => a + b, 0) };
}

/**
 * 持久化 TRPG 人物卡、先攻表与分群房规（<stateDir>/trpg-state.json）。
 */
export function createTrpgStore(stateDir) {
  const file = path.join(stateDir, 'trpg-state.json');
  let data = { sheets: {}, initiatives: {}, roomRules: {} };

  const load = () => {
    if (!fs.existsSync(file)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        data = {
          sheets: parsed.sheets && typeof parsed.sheets === 'object' ? parsed.sheets : {},
          initiatives: parsed.initiatives && typeof parsed.initiatives === 'object' ? parsed.initiatives : {},
          roomRules: parsed.roomRules && typeof parsed.roomRules === 'object' ? parsed.roomRules : {},
        };
      }
    } catch {}
  };
  load();

  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  };

  const sheetKey = (sessionKey, userId) => `${String(sessionKey || '').trim()}::${String(userId || '').trim()}`;

  function getSheet(sessionKey, userId) {
    const sk = sheetKey(sessionKey, userId);
    const s = data.sheets[sk];
    return s ? { ...s, attrs: { ...(s.attrs || {}) } } : null;
  }

  function setSheetName(sessionKey, userId, customName = '') {
    const sk = sheetKey(sessionKey, userId);
    const prev = data.sheets[sk] || {
      sessionKey: String(sessionKey),
      userId: String(userId),
      name: String(userId),
      attrs: {},
      updatedAt: Date.now(),
    };
    const clean = String(customName || '').trim().slice(0, 32);
    data.sheets[sk] = {
      ...prev,
      customName: clean,
      name: clean || prev.name || String(userId),
      updatedAt: Date.now(),
    };
    save();
    return { ...data.sheets[sk], attrs: { ...(data.sheets[sk].attrs || {}) } };
  }

  function setAttrs(sessionKey, userId, attrsObj, { name = '' } = {}) {
    const sk = sheetKey(sessionKey, userId);
    const prev = data.sheets[sk] || {
      sessionKey: String(sessionKey),
      userId: String(userId),
      name: String(name || userId),
      attrs: {},
      updatedAt: Date.now(),
    };
    const nextAttrs = { ...(prev.attrs || {}) };
    for (const [k, v] of Object.entries(attrsObj || {})) {
      const norm = normalizeAttrName(k);
      const n = Number(v);
      if (!norm || !Number.isFinite(n)) continue;
      nextAttrs[norm] = Math.round(n);
    }
    data.sheets[sk] = {
      ...prev,
      name: prev.customName ? prev.customName : (name ? String(name) : prev.name),
      attrs: nextAttrs,
      updatedAt: Date.now(),
    };
    save();
    return { ...data.sheets[sk], attrs: { ...nextAttrs } };
  }

  function deleteAttr(sessionKey, userId, attrRaw) {
    const attr = normalizeAttrName(attrRaw);
    if (!attr) return false;
    const sk = sheetKey(sessionKey, userId);
    const cur = data.sheets[sk];
    if (!cur || !cur.attrs || !Object.prototype.hasOwnProperty.call(cur.attrs, attr)) {
      return false;
    }
    delete cur.attrs[attr];
    cur.updatedAt = Date.now();
    save();
    return true;
  }

  function adjustAttr(sessionKey, userId, attrRaw, deltaExpr, { name = '' } = {}) {
    const attr = normalizeAttrName(attrRaw);
    if (!attr) throw new Error('属性名不能为空');
    const sheet = getSheet(sessionKey, userId);
    const curVal = Number(sheet?.attrs?.[attr] ?? 0);
    const rawStr = String(deltaExpr || '').trim();
    let delta = 0;
    let rollDetail = '';
    if (/^[+-]?\d+$/.test(rawStr)) {
      delta = Number(rawStr);
    } else {
      const rolled = rollDiceExpression(rawStr);
      delta = Number(rolled.total) || 0;
      rollDetail = rolled.results?.[0]?.detail || '';
    }
    const nextVal = Math.max(0, curVal + delta);
    const updated = setAttrs(sessionKey, userId, { [attr]: nextVal }, { name });
    return { attr, before: curVal, delta, after: nextVal, rollDetail, sheet: updated };
  }

  function deleteSheet(sessionKey, userId) {
    const sk = sheetKey(sessionKey, userId);
    const existed = Boolean(data.sheets[sk]);
    delete data.sheets[sk];
    if (existed) save();
    return existed;
  }

  function listSheets(sessionKey = '') {
    const prefix = sessionKey ? `${String(sessionKey).trim()}::` : '';
    return Object.values(data.sheets)
      .filter((s) => !prefix || `${s.sessionKey}::${s.userId}`.startsWith(prefix))
      .map((s) => ({ ...s, attrs: { ...(s.attrs || {}) } }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function setInitiative(sessionKey, actorName, score) {
    const sk = String(sessionKey || '').trim();
    if (!data.initiatives[sk]) data.initiatives[sk] = [];
    const list = data.initiatives[sk].filter((x) => x.name !== actorName);
    list.push({ name: String(actorName), score: Number(score) || 0, updatedAt: Date.now() });
    list.sort((a, b) => b.score - a.score);
    data.initiatives[sk] = list;
    save();
    return [...list];
  }

  function listInitiative(sessionKey) {
    const sk = String(sessionKey || '').trim();
    return [...(data.initiatives[sk] || [])].sort((a, b) => b.score - a.score);
  }

  function clearInitiative(sessionKey) {
    const sk = String(sessionKey || '').trim();
    delete data.initiatives[sk];
    save();
    return [];
  }

  function getRoomRule(sessionKey) {
    const sk = String(sessionKey || '').trim();
    return sk && data.roomRules?.[sk] ? String(data.roomRules[sk]) : '';
  }

  function setRoomRule(sessionKey, ruleKey) {
    const sk = String(sessionKey || '').trim();
    if (!sk) return '';
    if (!data.roomRules || typeof data.roomRules !== 'object') data.roomRules = {};
    if (!ruleKey) {
      delete data.roomRules[sk];
    } else {
      data.roomRules[sk] = String(ruleKey);
    }
    save();
    return getRoomRule(sk);
  }

  return {
    getSheet,
    setSheetName,
    setAttrs,
    deleteAttr,
    adjustAttr,
    deleteSheet,
    listSheets,
    setInitiative,
    listInitiative,
    clearInitiative,
    getRoomRule,
    setRoomRule,
  };
}

function parseStAssignments(body) {
  const attrs = {};
  const deltaOps = [];
  const re = /([^\d\s+=:：-]+)\s*([+=:-]?)\s*([+-]?\d+(?:d\d+)?)/gi;
  let m;
  while ((m = re.exec(body)) !== null) {
    const name = m[1].trim();
    const op = m[2];
    const valStr = m[3].trim();
    if (!name) continue;
    if ((op === '' || op === '=' || op === ':') && !/^[+-]/.test(valStr) && /^\d+$/.test(valStr)) {
      attrs[name] = Number(valStr);
    } else {
      deltaOps.push({ name, expr: op === '-' ? `-${valStr.replace(/^[+-]/, '')}` : valStr });
    }
  }
  return { attrs, deltaOps };
}

// 指令列表按长度降序排列，用于无空格连写时的最长前缀切分
const KNOWN_TRPG_COMMANDS = [
  'setcoc', 'trpg', 'dice', 'help', 'jrrp', 'init', 'coc7', 'name',
  'coc', 'dnd', 'rah', 'rch', 'rab', 'rap', 'rcb', 'rcp',
  'ra', 'rc', 'rb', 'rp', 'rh', 'rd', 'sc', 'st', 'ti', 'li', 'en', 'ri', 'nn', 'r',
];

const ASCII_SKILL_PREFIX_RE = /^(?:str|con|siz|dex|app|int|pow|edu|luck|lck|hp|mp|san|db|build|mov|cm)(?=$|[^a-zA-Z])/i;

/**
 * 词法切分跑团指令与参数，支持无空格连写并防止误伤普通英文单词（如 .com / .readme）。
 */
function parseTrpgCommandPrefix(body) {
  const lower = body.toLowerCase();
  for (const c of KNOWN_TRPG_COMMANDS) {
    if (!lower.startsWith(c)) continue;
    const after = body.slice(c.length);
    if (after === '' || /^\s/.test(after)) {
      return { cmd: c === 'rd' ? 'r' : c, rest: after.trim() };
    }
    // 非空白紧跟参数：做边界判定防止误触常规英文单词
    if (c === 'rd') {
      if (/^(?:\d|#|[^\x00-\x7f])/.test(after)) {
        return { cmd: 'r', rest: `d${after}`.trim() };
      }
      continue;
    }
    if (c === 'r') {
      if (/^(?:\d+#|\d*d\d+|d(?:\d|$|\s|[^\x00-\x7f])|[bp]\d*(?:$|\s|[^\x00-\x7f])|[^\x00-\x7f])/i.test(after)) {
        return { cmd: 'r', rest: after.trim() };
      }
      continue;
    }
    if (c === 'rh' || c === 'rb' || c === 'rp') {
      if (/^(?:\d|\s|[^\x00-\x7f])/.test(after) || (c === 'rh' && /^\d*d\d+/i.test(after))) {
        return { cmd: c, rest: after.trim() };
      }
      continue;
    }
    if (['ra', 'rc', 'rah', 'rch', 'rab', 'rap', 'rcb', 'rcp', 'en', 'st'].includes(c)) {
      if (/^(?:[^\x00-\x7f]|\d|[+-:]|#)/.test(after) || ASCII_SKILL_PREFIX_RE.test(after)) {
        return { cmd: c, rest: after.trim() };
      }
      // 兼容 `.ra b2侦查` 等无空格写法时已走 rab；再兜底 `.en show`（空白分支已处理）
      continue;
    }
    if (c === 'sc') {
      if (/^(?:\d|d\d+|[^\x00-\x7f])/i.test(after)) {
        return { cmd: 'sc', rest: after.trim() };
      }
      continue;
    }
    if (c === 'coc7' || c === 'coc' || c === 'dnd') {
      if (/^(?:\d|[^\x00-\x7f])/.test(after)) {
        return { cmd: c === 'coc7' ? 'coc' : c, rest: after.trim() };
      }
      continue;
    }
    if (c === 'ri' || c === 'setcoc' || c === 'nn') {
      if (/^(?:[+-]|\d|[^\x00-\x7f])/.test(after)) {
        return { cmd: c, rest: after.trim() };
      }
      continue;
    }
    if (/^(?:[^\x00-\x7f]|\d)/.test(after)) {
      return { cmd: c, rest: after.trim() };
    }
  }
  return null;
}

/**
 * 切分 `.r` 表达式与后续原因（支持无空格 `.r1d6+2伤害` 或空格 `.r 3d6 攻击`）。
 */
function splitRollExprAndReason(rest) {
  const s = String(rest || '').trim();
  if (!s) return { expr: '1d100', reason: '' };
  const leadRe = /^((?:\d+\s*#\s*)?(?:[+-]?\s*(?:\d*d\d+(?:(?:kh|kl|k)\d+)?|[bp]\d*(?=\s|$|[^\x00-\x7f])|d(?=[\s+\-#]|$)|(?<=[+-])\s*\d+))(?:\s*[+-]\s*(?:\d*d\d+(?:(?:kh|kl|k)\d+)?|\d+))*)\s*(.*)$/is;
  const m = leadRe.exec(s);
  if (m && m[1]) {
    const candidateExpr = m[1].trim();
    const tailReason = String(m[2] || '').trim();
    if (/[dbp]/i.test(candidateExpr)) {
      return { expr: candidateExpr, reason: tailReason };
    }
  }
  return { expr: '1d100', reason: s };
}

/**
 * 解析 `.ra` / `.rc` 及衍生命令参数（支持无空格、多重#、奖惩骰、难度前缀、临时加减、显式目标与原因）。
 */
function parseRaCommandArgs(cmd, rest) {
  let s = String(rest || '').trim();
  if (!s) return null;

  let isHidden = cmd === 'rah' || cmd === 'rch';
  let bpKind = '';
  let bpCount = 0;
  if (cmd === 'rab' || cmd === 'rcb') bpKind = 'b';
  if (cmd === 'rap' || cmd === 'rcp') bpKind = 'p';

  let repeat = 1;
  const repM = /^(\d+)\s*#\s*(.+)$/s.exec(s);
  if (repM) {
    repeat = Number(repM[1]);
    if (!Number.isInteger(repeat) || repeat < 1 || repeat > 10) {
      return { error: '重复检定次数必须在 1~10 之间' };
    }
    s = repM[2].trim();
  }

  // 解析内置在指令或参数前缀里的奖惩骰数量（如 .rab2侦查 或 .ra b2 侦查）
  if (bpKind) {
    const bpNum = /^(\d+)\s*(.+)$/s.exec(s);
    if (bpNum) {
      bpCount = Number(bpNum[1]);
      s = bpNum[2].trim();
    } else {
      bpCount = 1;
    }
  } else {
    const prefBp = /^([bp])(\d*)(?:\s+|(?=\d|[^\x00-\x7f]))(.+)$/is.exec(s);
    if (prefBp) {
      bpKind = prefBp[1].toLowerCase();
      bpCount = prefBp[2] ? Number(prefBp[2]) : 1;
      s = prefBp[3].trim();
    }
  }

  if (bpKind && (!Number.isInteger(bpCount) || bpCount < 1 || bpCount > 5)) {
    return { error: '奖惩骰数量需在 1~5 之间' };
  }

  let difficulty = '';
  const diffM = /^(困难|极难|常规|普通)\s*(.+)$/s.exec(s);
  if (diffM) {
    difficulty = diffM[1];
    s = diffM[2].trim();
  }

  // 技能名：支持中英文属性/技能，遇到数字、空格、正负号或等号停止
  const skillM = /^([^\d\s+=-]+)(?:\s*([+-]\d+))?(?:\s*(\d+))?(?:\s*(.+))?$/s.exec(s);
  if (!skillM) return null;

  return {
    isHidden,
    bpKind,
    bpCount,
    repeat,
    difficulty,
    skillRaw: skillM[1].trim(),
    modDelta: skillM[2] ? Number(skillM[2]) : 0,
    explicitTarget: skillM[3] !== undefined ? Number(skillM[3]) : null,
    reason: String(skillM[4] || '').trim(),
  };
}

function formatEffectiveJudge(rolled, rawTarget, difficulty, ruleSet) {
  let effectiveTarget = rawTarget;
  let targetLabel = `${rawTarget}`;
  if (difficulty === '困难') {
    effectiveTarget = Math.floor(rawTarget / 2);
    targetLabel = `${effectiveTarget}(困难,原${rawTarget})`;
  } else if (difficulty === '极难') {
    effectiveTarget = Math.floor(rawTarget / 5);
    targetLabel = `${effectiveTarget}(极难,原${rawTarget})`;
  }
  const j = judgeCoc7(rolled, effectiveTarget, ruleSet);
  return { j, effectiveTarget, targetLabel };
}

function buildTrpgHelpText() {
  return [
    '🎲 跑团骰娘指令速查（零 Token 真随机，支持无空格连写）：',
    '• .r [表达式][原因]：掷骰（如 .r1d100、.r1d6+2伤害、.r3#1d100、.r4d6k3、.rd100）',
    '• .rb[n] / .rp[n]：CoC 7 奖励骰 / 惩罚骰（如 .rb2）',
    '• .rh [表达式][原因]：暗骰（私聊发送真实点数）',
    '• .ra/.rc [N#][b/p[n]][困难/极难]<技能>[+-修正][目标][原因]：技能检定（如 .ra力量60、.rab侦查、.ra困难侦查、.rah力量）',
    '• .sc <成功>/<失败> [当前SAN]：理智检定并自动扣 SAN（如 .sc1/1d6）',
    '• .ti / .li：CoC 7 即时疯狂 / 总结性疯狂症状表',
    '• .en <技能> [当前值]：技能成长检定并自动加点（如 .en侦查）',
    '• .st <属性数值...> | show | del <属性> | clr：人物卡管理（如 .st力量60hp12）',
    '• .nn [角色名|clr]：设置当前会话调查员名称',
    '• .coc[N] / .dnd[N]：快速车卡（含 DB / 体格 / MOV）',
    '• .setcoc [0~4|details]：查看或切换本群 CoC 7 房规',
    '• .ri [+-加值][名字] / .init [clr]：先攻投掷与顺位表',
    '• .jrrp：今日人品值（1~100）',
  ].join('\n');
}

/**
 * 解析并处理来自群聊或私聊的骰娘命令。
 */
export function handleTrpgCommand({
  text = '',
  sessionKey = '',
  userId = '',
  senderName = '',
  store,
  config = DEFAULT_TRPG_CONFIG,
  now = new Date(),
}) {
  const raw = String(text || '').trim();
  if (!raw || (raw[0] !== '.' && raw[0] !== '。')) {
    return { handled: false };
  }
  const body = raw.slice(1).trim();
  if (!body) return { handled: false };

  // 避免把省略号 "..." 当成指令
  if (body[0] === '.' || body[0] === '。') return { handled: false };

  const cfg = normalizeTrpgConfig(config);
  if (!isTrpgSessionAllowed(sessionKey, cfg)) {
    return { handled: false };
  }

  const parsedCmd = parseTrpgCommandPrefix(body);
  if (!parsedCmd) return { handled: false };
  const cmd = parsedCmd.cmd;
  const rest = parsedCmd.rest;
  const uid = String(userId || senderName || '调查员').trim();
  const sheetForWho = store?.getSheet?.(sessionKey, uid);
  const who = String(sheetForWho?.customName || senderName || userId || '调查员').trim();
  const activeRuleSet = store?.getRoomRule?.(sessionKey) || cfg.ruleSet || 'coc7';

  if (cmd === 'dice' || cmd === 'trpg' || cmd === 'help') {
    return { handled: true, publicReply: buildTrpgHelpText(), critEvent: null };
  }

  if (cmd === 'nn' || cmd === 'name') {
    if (!rest || rest.toLowerCase() === 'show') {
      const curName = sheetForWho?.customName || who;
      return { handled: true, publicReply: `🎭 当前调查员名称为：${curName}`, critEvent: null };
    }
    if (rest.toLowerCase() === 'clr' || rest.toLowerCase() === 'clear') {
      store?.setSheetName?.(sessionKey, uid, '');
      const fallback = String(senderName || userId || '调查员').trim();
      return { handled: true, publicReply: `🎭 已清除自定义角色名，恢复默认称呼：${fallback}`, critEvent: null };
    }
    const newName = rest.slice(0, 32);
    store?.setSheetName?.(sessionKey, uid, newName);
    return { handled: true, publicReply: `🎭 已将当前调查员名称设为：${newName}`, critEvent: null };
  }

  if (cmd === 'setcoc') {
    const low = rest.toLowerCase();
    if (!low || low === 'details' || low === 'detail' || low === 'list') {
      const curId = resolveCoc7RuleId(activeRuleSet);
      const rows = Object.values(COC7_HOUSE_RULES).map((r) => `${r.id === curId ? '👉 ' : '• '}${r.name}：${r.desc}`);
      return {
        handled: true,
        publicReply: `⚖️ CoC 7 房规说明（当前生效：${curId}）：\n${rows.join('\n')}\n发送 .setcoc 0~4 即可切换本群房规。`,
        critEvent: null,
      };
    }
    const matchedEntry = COC7_HOUSE_RULES[low]
      || Object.values(COC7_HOUSE_RULES).find((r) => r.id === low)
      || (low === 'strict' ? COC7_HOUSE_RULES['0'] : (low === 'coc7' ? COC7_HOUSE_RULES['1'] : null));
    if (!matchedEntry) {
      return { handled: true, publicReply: '⚠️ 未知房规编号，请发送 .setcoc details 查看 0~4 规则说明', critEvent: null };
    }
    store?.setRoomRule?.(sessionKey, matchedEntry.id);
    return {
      handled: true,
      publicReply: `⚖️ 已将当前会话 CoC 7 房规切换为：${matchedEntry.name}\n（${matchedEntry.desc}）`,
      critEvent: null,
    };
  }

  if (cmd === 'ti' || cmd === 'li') {
    const table = cmd === 'ti' ? TI_SYMPTOMS : LI_SYMPTOMS;
    const rollIdx = crypto.randomInt(0, table.length);
    const dur = rollSingleDie(10);
    const title = cmd === 'ti' ? '🌀 即时疯狂发作 (TI)' : '🌀 总结性疯狂症状 (LI)';
    const unit = cmd === 'ti' ? '轮' : '小时';
    const symptom = table[rollIdx].replace('1d10', `${dur}`);
    return {
      handled: true,
      publicReply: `${title} [${who}]（条目 #${rollIdx + 1}，随机持续 ${dur} ${unit}）：\n${symptom}`,
      critEvent: null,
    };
  }

  if (cmd === 'en') {
    const enM = /^([^\d\s]+)(?:\s*(\d+))?/.exec(rest);
    if (!enM) {
      return { handled: true, publicReply: '⚠️ 用法：.en <技能名> [当前值]，例如 .en侦查 或 .en 图书馆 50', critEvent: null };
    }
    const skillRaw = enM[1].trim();
    const normSkill = normalizeAttrName(skillRaw);
    const curVal = enM[2] !== undefined
      ? Number(enM[2])
      : Number(sheetForWho?.attrs?.[normSkill] ?? sheetForWho?.attrs?.[skillRaw]);
    if (!Number.isFinite(curVal) || curVal < 0) {
      return { handled: true, publicReply: `⚠️ 未找到「${skillRaw}」的数值，请先用 .st ${skillRaw}50 录卡，或直接写 .en ${skillRaw} 50`, critEvent: null };
    }
    const rolled = rollSingleDie(100);
    const succeeded = rolled > curVal || rolled > 95;
    if (!succeeded) {
      return {
        handled: true,
        publicReply: `📘 ${who} 进行「${skillRaw}」成长检定：1d100=${rolled} / 当前 ${curVal} → ❌ 未能成功成长（需 > ${curVal} 或 ≥ 96）`,
        critEvent: null,
      };
    }
    const gain = rollSingleDie(10);
    const nextVal = curVal + gain;
    let persistedNote = '';
    if (store?.setAttrs && sheetForWho) {
      store.setAttrs(sessionKey, uid, { [normSkill]: nextVal }, { name: who });
      persistedNote = '（已自动写入人物卡）';
    }
    return {
      handled: true,
      publicReply: `📘 ${who} 进行「${skillRaw}」成长检定：1d100=${rolled} / 当前 ${curVal} → 🌟 成长成功！+1d10(${gain})，${curVal} → ${nextVal}${persistedNote}`,
      critEvent: null,
    };
  }

  if (cmd === 'jrrp') {
    const dayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const digest = crypto.createHash('sha256').update(`${dayStr}:${uid}`).digest();
    const score = (digest.readUInt32BE(0) % 100) + 1;
    const comment = score >= 95 ? '天选大成功体质！'
      : (score >= 80 ? '运势很旺，适合大胆过检定～'
        : (score >= 50 ? '平平稳稳的一天。'
          : (score >= 20 ? '小心大失败，建议多带点幸运。' : '建议今天先别过重要理智检定…')));
    return {
      handled: true,
      publicReply: `🍀 ${who} 今天的人品值是：${score}/100（${comment}）`,
      critEvent: score === 100 || score === 1 ? { type: 'jrrp', who, result: score } : null,
    };
  }

  if (cmd === 'coc') {
    const count = Math.min(5, Math.max(1, Number(rest) || 1));
    const lines = [`📜 ${who} 的 CoC 7 调查员属性车卡：`];
    for (let i = 0; i < count; i += 1) {
      const c = formatCocAttributeRoll();
      const a = c.attrs;
      lines.push(
        `#${i + 1} 力量:${a.str} 体质:${a.con} 体型:${a.siz} 敏捷:${a.dex} 外貌:${a.app} 智力:${a.int} 意志:${a.pow} 教育:${a.edu} 幸运:${a.luck} | HP:${a.hp} MP:${a.mp} SAN:${a.san} DB:${a.db} 体格:${a.build} MOV:${a.mov}（不含运:${c.total} / 含运:${c.totalWithLuck}）`
      );
    }
    return { handled: true, publicReply: lines.join('\n'), critEvent: null };
  }

  if (cmd === 'dnd') {
    const count = Math.min(5, Math.max(1, Number(rest) || 1));
    const lines = [`⚔️ ${who} 的 D&D 5e 属性车卡（4d6k3）：`];
    for (let i = 0; i < count; i += 1) {
      const d = formatDndArray();
      lines.push(`#${i + 1} [${d.values.join(', ')}]（总和: ${d.sum}）`);
    }
    return { handled: true, publicReply: lines.join('\n'), critEvent: null };
  }

  if (cmd === 'st') {
    if (!rest || rest.toLowerCase() === 'show') {
      const sheet = store?.getSheet?.(sessionKey, uid);
      if (!sheet || !Object.keys(sheet.attrs || {}).length) {
        return { handled: true, publicReply: `📇 ${who} 还没有录入人物卡，发送示例：.st 侦查70 力量55 hp12 san60`, critEvent: null };
      }
      const pairs = Object.entries(sheet.attrs).map(([k, v]) => `${k}:${v}`);
      return { handled: true, publicReply: `📇 ${sheet.name || who} 的人物卡：\n${pairs.join('  ')}`, critEvent: null };
    }
    if (rest.toLowerCase() === 'clr' || rest.toLowerCase() === 'clear') {
      store?.deleteSheet?.(sessionKey, uid);
      return { handled: true, publicReply: `🗑️ 已清空 ${who} 在当前会话的人物卡。`, critEvent: null };
    }
    const delMatch = /^(?:del|rm|delete)\s+(.+)$/i.exec(rest);
    if (delMatch) {
      const targets = delMatch[1].split(/[\s,，、]+/).filter(Boolean);
      const removed = [];
      for (const t of targets) {
        if (store?.deleteAttr?.(sessionKey, uid, t)) removed.push(normalizeAttrName(t));
      }
      return {
        handled: true,
        publicReply: removed.length
          ? `🗑️ 已从 ${who} 的人物卡移除属性：${removed.join('、')}`
          : `⚠️ 未在 ${who} 的人物卡中找到待删除的属性。`,
        critEvent: null,
      };
    }
    let attrs = {};
    let deltaOps = [];
    try {
      ({ attrs, deltaOps } = parseStAssignments(rest));
    } catch (err) {
      return { handled: true, publicReply: `⚠️ 录卡表达式有误：${err?.message ?? String(err)}`, critEvent: null };
    }
    if (!Object.keys(attrs).length && !deltaOps.length) {
      return { handled: true, publicReply: '⚠️ 未识别到属性修改，示例：.st 侦查70 hp12 或 .st hp-3', critEvent: null };
    }
    const msgs = [];
    if (Object.keys(attrs).length) {
      store?.setAttrs?.(sessionKey, uid, attrs, { name: who });
      msgs.push(`录入 ${Object.entries(attrs).map(([k, v]) => `${k}=${v}`).join(' ')}`);
    }
    for (const op of deltaOps) {
      try {
        const adj = store?.adjustAttr?.(sessionKey, uid, op.name, op.expr, { name: who });
        if (adj) msgs.push(`${adj.attr} ${adj.before} → ${adj.after}`);
      } catch (err) {
        return { handled: true, publicReply: `⚠️ 调整属性 ${op.name} 失败：${err?.message ?? String(err)}`, critEvent: null };
      }
    }
    return { handled: true, publicReply: `📇 ${who} 人物卡更新：${msgs.join('；')}`, critEvent: null };
  }

  if (cmd === 'ri' || cmd === 'init') {
    if (rest.toLowerCase() === 'clr' || rest.toLowerCase() === 'clear') {
      store?.clearInitiative?.(sessionKey);
      return { handled: true, publicReply: '⚔️ 已清空当前先攻顺序表。', critEvent: null };
    }
    if (cmd === 'init' && !rest) {
      const list = store?.listInitiative?.(sessionKey) || [];
      if (!list.length) return { handled: true, publicReply: '⚔️ 当前先攻表为空，使用 .ri [加值] 加入。', critEvent: null };
      const rows = list.map((it, idx) => `${idx + 1}. ${it.name} (${it.score})`);
      return { handled: true, publicReply: `⚔️ 当前先攻顺序：\n${rows.join('\n')}`, critEvent: null };
    }
    // 支持 .ri+2哥布林、.ri +2 哥布林、.ri 3
    let mod = 0;
    let actor = who;
    const riMatch = /^([+-]?\d+)\s*(.+)?$/.exec(rest);
    if (riMatch) {
      mod = Number(riMatch[1]) || 0;
      if (riMatch[2]) actor = riMatch[2].trim();
    } else if (rest) {
      actor = rest;
    }
    const d20 = rollSingleDie(20);
    const total = d20 + mod;
    const list = store?.setInitiative?.(sessionKey, actor, total) || [{ name: actor, score: total }];
    const rows = list.map((it, idx) => `${idx + 1}. ${it.name} (${it.score})`);
    return {
      handled: true,
      publicReply: `⚔️ ${actor} 先攻投掷：1d20(${d20})${mod ? (mod > 0 ? `+${mod}` : mod) : ''} = ${total}\n📋 先攻顺位：${rows.join(' → ')}`,
      critEvent: null,
    };
  }

  if (['ra', 'rc', 'rah', 'rch', 'rab', 'rap', 'rcb', 'rcp'].includes(cmd)) {
    const parsedRa = parseRaCommandArgs(cmd, rest);
    if (!parsedRa) {
      return { handled: true, publicReply: '⚠️ 用法：.ra <技能名>[目标数值]，例如 .ra力量60、.ra侦查、.rab侦查、.ra困难侦查', critEvent: null };
    }
    if (parsedRa.error) {
      return { handled: true, publicReply: `⚠️ ${parsedRa.error}`, critEvent: null };
    }
    const { isHidden, bpKind, bpCount, repeat, difficulty, skillRaw, modDelta, explicitTarget, reason } = parsedRa;
    const normSkill = normalizeAttrName(skillRaw);
    const baseTarget = explicitTarget !== null
      ? explicitTarget
      : Number(sheetForWho?.attrs?.[normSkill] ?? sheetForWho?.attrs?.[skillRaw]);
    if (!Number.isFinite(baseTarget) || baseTarget <= 0) {
      return { handled: true, publicReply: `⚠️ 未找到「${skillRaw}」的数值，请先用 .st ${skillRaw}60 录卡，或直接写 .ra${skillRaw}60`, critEvent: null };
    }
    const finalRawTarget = Math.max(1, baseTarget + modDelta);
    const modDesc = modDelta ? `(${baseTarget}${modDelta > 0 ? `+${modDelta}` : modDelta})` : '';
    const reasonText = reason ? `（${reason}）` : '';

    const rollResults = [];
    let firstCritEvent = null;
    for (let i = 0; i < repeat; i += 1) {
      let rolled;
      let bpText = '';
      if (bpKind) {
        const bp = rollBonusOrPenaltyDie(bpKind, bpCount);
        rolled = bp.total;
        bpText = `[${bp.detail}] `;
      } else {
        rolled = rollSingleDie(100);
      }
      const { j, targetLabel } = formatEffectiveJudge(rolled, finalRawTarget, difficulty, activeRuleSet);
      rollResults.push({ rolled, bpText, j, targetLabel });
      if (j.isCrit && !firstCritEvent) {
        firstCritEvent = { type: 'coc_check', skill: skillRaw, roll: rolled, target: finalRawTarget, label: j.label, who };
      }
    }

    const detailBody = repeat === 1
      ? `${rollResults[0].bpText}1d100=${rollResults[0].rolled} / ${rollResults[0].targetLabel}${modDesc} → ${rollResults[0].j.label}`
      : '\n' + rollResults.map((x, idx) => `#${idx + 1}: ${x.bpText}1d100=${x.rolled} / ${x.targetLabel} → ${x.j.label}`).join('\n');

    if (isHidden) {
      return {
        handled: true,
        publicReply: `🤫 ${who} 进行了「${skillRaw}」暗检定${reasonText}，结果已私聊发送。`,
        privateReply: `🤫 ${who} 的「${skillRaw}」暗检定结果${reasonText}：${detailBody}`,
        critEvent: null,
      };
    }

    return {
      handled: true,
      publicReply: `🎲 ${who} 进行「${skillRaw}」检定${reasonText}：${detailBody}`,
      critEvent: firstCritEvent,
    };
  }

  if (cmd === 'sc') {
    const scMatch = /^([^\s/]+)\/([^\s]+)(?:\s+(\d+))?(?:\s+(.+))?$/.exec(rest);
    if (!scMatch) {
      return { handled: true, publicReply: '⚠️ 用法：.sc <成功扣>/<失败扣> [当前理智]，例如 .sc1/1d6', critEvent: null };
    }
    const succExpr = scMatch[1];
    const failExpr = scMatch[2];
    if (succExpr.includes('#') || failExpr.includes('#')) {
      return { handled: true, publicReply: '⚠️ .sc 理智检定不支持 # 多轮骰表达式，请写如 .sc 1/1d6', critEvent: null };
    }
    const curSan = scMatch[3] !== undefined ? Number(scMatch[3]) : Number(sheetForWho?.attrs?.san);
    if (!Number.isFinite(curSan) || curSan < 0) {
      return { handled: true, publicReply: '⚠️ 未找到当前 SAN 值，请先 .st san60 或写 .sc 1/1d6 60', critEvent: null };
    }
    const rolled = rollSingleDie(100);
    const j = judgeCoc7(rolled, curSan, activeRuleSet);
    const lossExpr = j.success ? succExpr : failExpr;
    let lossVal = 0;
    let extraNote = '';

    // 大失败直接取失败表达式最大可能损失（支持 XdY[+-Z]）
    const fumbleDice = /^(\d*)d(\d+)([+-]\d+)?$/i.exec(failExpr);
    if (j.tier === 'fumble' && fumbleDice) {
      lossVal = Math.max(0, (Number(fumbleDice[1] || 1) * Number(fumbleDice[2])) + Number(fumbleDice[3] || 0));
      extraNote = '（大失败按满值损失！）';
    } else if (/^\d+$/.test(lossExpr)) {
      lossVal = Number(lossExpr);
    } else {
      try {
        const resLoss = rollDiceExpression(lossExpr);
        lossVal = Math.max(0, Number(resLoss?.total) || 0);
      } catch (err) {
        return { handled: true, publicReply: `⚠️ 理智损失表达式无效：${err?.message ?? String(err)}`, critEvent: null };
      }
    }

    const nextSan = Math.max(0, curSan - lossVal);
    if (store?.setAttrs) {
      store.setAttrs(sessionKey, uid, { san: nextSan }, { name: who });
    }
    if (lossVal >= 5 && nextSan > 0) {
      extraNote += ' ⚠️ 单次损失 ≥ 5，触发临时疯狂检定（可用 .ti 查看症状）！';
    } else if (nextSan === 0) {
      extraNote += ' 💀 理智归零，陷入永久疯狂！';
    }

    return {
      handled: true,
      publicReply: `🧠 ${who} 理智检定：1d100=${rolled} / ${curSan} → ${j.label}；损失 ${lossVal} 点，SAN：${curSan} → ${nextSan}${extraNote}`,
      critEvent: j.isCrit ? { type: 'san_check', roll: rolled, target: curSan, loss: lossVal, nextSan, label: j.label, who } : null,
    };
  }

  if (cmd === 'rb' || cmd === 'rp') {
    const bpM = /^(\d*)\s*(.*)$/s.exec(rest);
    const cnt = bpM && bpM[1] ? Number(bpM[1]) : 1;
    const reason = bpM ? String(bpM[2] || '').trim() : '';
    const expr = `${cmd === 'rb' ? 'b' : 'p'}${Math.min(5, Math.max(1, cnt))}`;
    try {
      const res = rollDiceExpression(expr);
      const r = res.results[0];
      return {
        handled: true,
        publicReply: `🎲 ${who}${reason ? `（${reason}）` : ''} 投掷 ${r.detail}`,
        critEvent: null,
      };
    } catch (err) {
      return { handled: true, publicReply: `⚠️ ${err.message}`, critEvent: null };
    }
  }

  if (cmd === 'r' || cmd === 'rh') {
    const isHidden = cmd === 'rh';
    const { expr: exprPart, reason } = splitRollExprAndReason(rest);
    try {
      const res = rollDiceExpression(exprPart);
      const resultText = res.repeat === 1
        ? `${res.results[0].expr} = ${res.results[0].detail}${res.results[0].detail.includes('=') ? '' : ` = ${res.results[0].total}`}`
        : `${res.expr}：\n` + res.results.map((r, i) => `#${i + 1}: ${r.detail} = ${r.total}`).join('\n');

      if (isHidden) {
        return {
          handled: true,
          publicReply: `🤫 ${who} 进行了一次暗骰${reason ? `（${reason}）` : ''}，结果已私聊发送。`,
          privateReply: `🤫 暗骰结果${reason ? `（${reason}）` : ''}：${resultText}`,
          critEvent: null,
        };
      }
      const isCritD100 = res.repeat === 1 && /d100$/i.test(res.results[0].expr) && (res.results[0].total === 1 || res.results[0].total === 100);
      return {
        handled: true,
        publicReply: `🎲 ${who}${reason ? ` 因为「${reason}」` : ''} 投出了：${resultText}`,
        critEvent: isCritD100 ? { type: 'roll', expr: res.results[0].expr, roll: res.results[0].total, who, reason } : null,
      };
    } catch (err) {
      return { handled: true, publicReply: `⚠️ 投骰失败：${err.message}`, critEvent: null };
    }
  }

  return { handled: false };
}
