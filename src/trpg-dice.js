/**
 * TRPG 跑团骰娘引擎 & 人物卡持久化 (src/trpg-dice.js)
 *
 * - 零 Token 加密真随机指令（.r/.rb/.rp/.rh/.ra/.rc/.sc/.st/.coc/.dnd/.ri/.jrrp/.trpg）
 * - 使用 node:crypto.randomInt 保证真随机，严禁 Math.random
 * - 支持按 (sessionKey, userId) 隔离持久化人物卡与战斗先攻表
 * - 支持大成功 / 大失败导出 critEvent，触发 AI 人设吐槽联动
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const TRPG_RULE_SETS = ['coc7', 'coc7-strict', 'dnd5e'];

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
  ['san', 'san'], ['理智', 'san'], ['理智值', 'san'],
  ['luck', 'luck'], ['lck', 'luck'], ['幸运', 'luck'],
  ['str', 'str'], ['力量', 'str'],
  ['con', 'con'], ['体质', 'con'],
  ['siz', 'siz'], ['体型', 'siz'],
  ['dex', 'dex'], ['敏捷', 'dex'],
  ['app', 'app'], ['外貌', 'app'], ['魅力', 'app'],
  ['int', 'int'], ['智力', 'int'], ['灵感', 'int'],
  ['pow', 'pow'], ['意志', 'pow'],
  ['edu', 'edu'], ['教育', 'edu'],
  ['db', 'db'], ['体格', 'build'], ['build', 'build'],
  ['mov', 'mov'], ['移动', 'mov'],
  ['侦查', '侦查'], ['聆听', '聆听'], ['心理学', '心理学'],
  ['图书馆', '图书馆'], ['图书馆使用', '图书馆'],
  ['话术', '话术'], ['说服', '说服'], ['魅惑', '魅惑'], ['恐吓', '恐吓'],
  ['潜行', '潜行'], ['闪避', '闪避'], ['斗殴', '斗殴'], ['射击', '射击'],
  ['急救', '急救'], ['医学', '医学'], ['信用', '信用评级'], ['信用评级', '信用评级'],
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
      : (typeof val === 'string' ? val.split(/[\s,，、;；]+/) : []);
    return [...new Set(
      arr.map((x) => String(x || '').trim().replace(/^group:/i, ''))
        .filter((x) => /^\d{4,20}$/.test(x))
    )].slice(0, 100);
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
  if (k.startsWith('group:')) {
    const gid = k.slice('group:'.length);
    return cfg.allowGroups.includes(gid);
  }
  return false;
}

function rollSingleDie(sides) {
  return crypto.randomInt(1, sides + 1);
}

/**
 * 解析并投掷一次表达式（不含 `#` 重复前缀）：支持 `d100`, `3d6+2`, `2d20kh1`, `2d20kl1`, `b1`, `p2`。
 */
function rollOnceExpression(singleExpr) {
  const clean = String(singleExpr || '').replace(/\s+/g, '').toLowerCase();
  if (!clean) throw new Error('骰子表达式不能为空');

  // CoC 7 奖惩骰快捷写法：b / b1 / b2 / p / p1 / p2
  const bpMatch = /^([bp])(\d*)$/.exec(clean);
  if (bpMatch) {
    const kind = bpMatch[1];
    const cnt = bpMatch[2] ? Number(bpMatch[2]) : 1;
    if (!Number.isInteger(cnt) || cnt < 1 || cnt > 5) {
      throw new Error('奖惩骰数量需在 1~5 之间');
    }
    const units = crypto.randomInt(0, 10);
    const tensRolls = [];
    for (let i = 0; i < cnt + 1; i += 1) {
      tensRolls.push(crypto.randomInt(0, 10) * 10);
    }
    const candidates = tensRolls.map((t) => (t === 0 && units === 0 ? 100 : t + units));
    const total = kind === 'b' ? Math.min(...candidates) : Math.max(...candidates);
    const label = kind === 'b' ? `奖励骰(${cnt})` : `惩罚骰(${cnt})`;
    return {
      expr: clean,
      total,
      detail: `${label}[${candidates.join(', ')}] → ${total}`,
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

    const dm = /^(\d*)d(\d+)(?:(kh|kl)(\d+))?$/.exec(body);
    if (!dm) {
      throw new Error(`非法骰子项：${body}`);
    }
    hasDice = true;
    const count = dm[1] ? Number(dm[1]) : 1;
    const sides = Number(dm[2]);
    const keepMode = dm[3] || '';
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
 * CoC 7 版成功率判定（含通用规则与严格房规）。
 */
export function judgeCoc7(roll, target, ruleSet = 'coc7') {
  const r = Number(roll);
  const t = Math.max(0, Math.min(999, Math.round(Number(target) || 0)));
  const strict = ruleSet === 'coc7-strict';

  if (r === 1 || (!strict && r <= 5 && t >= 5 && r <= t)) {
    return { tier: 'crit_success', label: '🌟 大成功', success: true, isCrit: true };
  }
  if (r === 100 || (t < 50 && r >= 96) || (strict && r >= 96)) {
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
  const sumNoLuck = str + con + siz + dex + app + intVal + pow + edu;
  return {
    attrs: { str, con, siz, dex, app, int: intVal, pow, edu, luck, hp, mp, san },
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
 * 持久化 TRPG 人物卡与先攻状态库（<stateDir>/trpg-state.json）。
 */
export function createTrpgStore(stateDir) {
  const file = path.join(stateDir, 'trpg-state.json');
  let data = { sheets: {}, initiatives: {} };

  const load = () => {
    if (!fs.existsSync(file)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        data = {
          sheets: parsed.sheets && typeof parsed.sheets === 'object' ? parsed.sheets : {},
          initiatives: parsed.initiatives && typeof parsed.initiatives === 'object' ? parsed.initiatives : {},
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
      name: name ? String(name) : prev.name,
      attrs: nextAttrs,
      updatedAt: Date.now(),
    };
    save();
    return { ...data.sheets[sk], attrs: { ...nextAttrs } };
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

  return {
    getSheet,
    setAttrs,
    adjustAttr,
    deleteSheet,
    listSheets,
    setInitiative,
    listInitiative,
    clearInitiative,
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

function buildTrpgHelpText() {
  return [
    '🎲 跑团骰娘指令速查（零 Token 真随机）：',
    '• .r [表达式] [原因]：掷骰（如 .r 1d100、.r 3d6+2、.r 3#1d100、.r 2d20kh1）',
    '• .rb [n] / .rp [n]：CoC 7 奖励骰 / 惩罚骰',
    '• .rh [表达式] [原因]：暗骰（私聊发送真实点数）',
    '• .ra <技能/属性> [目标值]：CoC 7 技能检定（不填目标值则自动读人物卡）',
    '• .sc <成功扣>/<失败扣> [理智值]：CoC 7 理智检定并自动扣 SAN',
    '• .st <属性数值...> | show | clr：录入/查看/清空人物卡（如 .st 侦查70 hp12 san60）',
    '• .coc [次数] / .dnd [次数]：快速车卡生成属性',
    '• .ri [加值/名字] / .init [clr]：先攻投掷与战斗顺序表',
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

  const mCmd = /^([a-zA-Z]+)(?:\s*(.*))?$/s.exec(body);
  if (!mCmd) return { handled: false };
  const cmd = mCmd[1].toLowerCase();
  const rest = String(mCmd[2] || '').trim();
  const who = String(senderName || userId || '调查员').trim();
  const uid = String(userId || who).trim();

  if (cmd === 'dice' || cmd === 'trpg' || cmd === 'help') {
    return { handled: true, publicReply: buildTrpgHelpText(), critEvent: null };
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
        `#${i + 1} 力量:${a.str} 体质:${a.con} 体型:${a.siz} 敏捷:${a.dex} 外貌:${a.app} 智力:${a.int} 意志:${a.pow} 教育:${a.edu} 幸运:${a.luck} | HP:${a.hp} MP:${a.mp} SAN:${a.san}（不含运总计:${c.total} / 含运:${c.totalWithLuck}）`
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
    const { attrs, deltaOps } = parseStAssignments(rest);
    if (!Object.keys(attrs).length && !deltaOps.length) {
      return { handled: true, publicReply: '⚠️ 未识别到属性修改，示例：.st 侦查70 hp12 或 .st hp-3', critEvent: null };
    }
    const msgs = [];
    if (Object.keys(attrs).length) {
      store?.setAttrs?.(sessionKey, uid, attrs, { name: who });
      msgs.push(`录入 ${Object.entries(attrs).map(([k, v]) => `${k}=${v}`).join(' ')}`);
    }
    for (const op of deltaOps) {
      const adj = store?.adjustAttr?.(sessionKey, uid, op.name, op.expr, { name: who });
      if (adj) msgs.push(`${adj.attr} ${adj.before} → ${adj.after}`);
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
    // .ri +2 哥布林 或 .ri 3
    let mod = 0;
    let actor = who;
    const riMatch = /^([+-]?\d+)(?:\s+(.+))?$/.exec(rest);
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

  if (cmd === 'ra' || cmd === 'rc') {
    const raMatch = /^([^\d\s]+)(?:\s+(\d+))?(?:\s+(.+))?$/.exec(rest);
    if (!raMatch) {
      return { handled: true, publicReply: '⚠️ 用法：.ra <技能名> [目标数值]，例如 .ra 侦查 65', critEvent: null };
    }
    const skillRaw = raMatch[1];
    const normSkill = normalizeAttrName(skillRaw);
    const sheet = store?.getSheet?.(sessionKey, uid);
    const target = raMatch[2] !== undefined
      ? Number(raMatch[2])
      : Number(sheet?.attrs?.[normSkill] ?? sheet?.attrs?.[skillRaw]);
    if (!Number.isFinite(target) || target <= 0) {
      return { handled: true, publicReply: `⚠️ 未找到「${skillRaw}」的数值，请先用 .st ${skillRaw}60 录卡，或直接写 .ra ${skillRaw} 60`, critEvent: null };
    }
    const rolled = rollSingleDie(100);
    const j = judgeCoc7(rolled, target, cfg.ruleSet);
    const reasonText = raMatch[3] ? `（${raMatch[3].trim()}）` : '';
    return {
      handled: true,
      publicReply: `🎲 ${who} 进行「${skillRaw}」检定${reasonText}：1d100=${rolled} / ${target} → ${j.label}`,
      critEvent: j.isCrit ? { type: 'coc_check', skill: skillRaw, roll: rolled, target, label: j.label, who } : null,
    };
  }

  if (cmd === 'sc') {
    const scMatch = /^([^\s/]+)\/([^\s]+)(?:\s+(\d+))?$/.exec(rest);
    if (!scMatch) {
      return { handled: true, publicReply: '⚠️ 用法：.sc <成功扣>/<失败扣> [当前理智]，例如 .sc 1/1d6', critEvent: null };
    }
    const succExpr = scMatch[1];
    const failExpr = scMatch[2];
    const sheet = store?.getSheet?.(sessionKey, uid);
    const curSan = scMatch[3] !== undefined ? Number(scMatch[3]) : Number(sheet?.attrs?.san);
    if (!Number.isFinite(curSan) || curSan < 0) {
      return { handled: true, publicReply: '⚠️ 未找到当前 SAN 值，请先 .st san60 或写 .sc 1/1d6 60', critEvent: null };
    }
    const rolled = rollSingleDie(100);
    const j = judgeCoc7(rolled, curSan, cfg.ruleSet);
    let lossExpr = j.success ? succExpr : failExpr;
    let lossVal = 0;
    let extraNote = '';

    // 大失败直接取失败表达式满值
    if (j.tier === 'fumble' && /^\d*d\d+$/i.test(failExpr)) {
      const dm = /^(\d*)d(\d+)$/i.exec(failExpr);
      lossVal = (Number(dm[1] || 1)) * Number(dm[2]);
      extraNote = '（大失败按满值损失！）';
    } else if (/^\d+$/.test(lossExpr)) {
      lossVal = Number(lossExpr);
    } else {
      lossVal = Math.max(0, Number(rollDiceExpression(lossExpr).total) || 0);
    }

    const nextSan = Math.max(0, curSan - lossVal);
    if (store?.setAttrs) {
      store.setAttrs(sessionKey, uid, { san: nextSan }, { name: who });
    }
    if (lossVal >= 5 && nextSan > 0) {
      extraNote += ' ⚠️ 单次损失 ≥ 5，触发临时疯狂检定！';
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
    const cnt = /^\d+$/.test(rest.split(/\s+/)[0] || '') ? Number(rest.split(/\s+/)[0]) : 1;
    const reason = rest.replace(/^\d+\s*/, '').trim();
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

  if (cmd === 'r' || cmd === 'rd' || cmd === 'rh') {
    const isHidden = cmd === 'rh';
    let exprPart = '1d100';
    let reason = '';
    if (rest) {
      const sp = /^([^\s]+)(?:\s+(.*))?$/s.exec(rest);
      if (sp) {
        const first = sp[1];
        // 允许直接 .r 原因（没有数字/d/b/p 则默认 1d100）
        if (/(?:^\d*#|^\d*d\d+|^[bp]\d*$)/i.test(first)) {
          exprPart = first;
          reason = String(sp[2] || '').trim();
        } else {
          reason = rest;
        }
      }
    }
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
