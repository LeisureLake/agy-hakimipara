/**
 * 颜文字库、频率门控与启用状态约束工具 (src/kaomoji-lib.js)
 *
 * - 支持开关（enabled）与发送频率上限（sendProbability: 0~1）归一化
 * - 按回合门控决定本轮是否允许发送颜文字，并生成给模型的策略提示词
 * - 当关闭颜文字时提供保守剥离逻辑（stripKaomojiFromText），防止误伤正常括号与代码文本
 */

export const DEFAULT_KAOMOJI_CONFIG = Object.freeze({
  enabled: false,
  sendProbability: 0.3,
});

export const KAOMOJI_LIBRARY = Object.freeze({
  happy: Object.freeze(['(｡･ω･｡)ﾉ♡', '(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧', '(≧▽≦)/', 'ヽ(✿ﾟ▽ﾟ)ノ', '(´▽`ʃ♡ƪ)']),
  cute: Object.freeze(['(｡•̀ᴗ-)✧', '(๑•̀ㅂ•́)و✧', '(ฅ´ω`ฅ)', '(｡･ω･｡)', '(づ￣ 3￣)づ']),
  cat: Object.freeze(['(=^･ω･^=)', '(ฅ>ω<*ฅ)', '(=｀ω´=)', '(^･o･^)ﾉ”', '(=；ェ；=)']),
  shy: Object.freeze(['(*/ω＼*)', '(⁄ ⁄•⁄ω⁄•⁄ ⁄)', '(つд⊂)', '(*/∇＼*)']),
  sad: Object.freeze(['(｡•́︿•̀｡)', '(´；ω；`)', '(；′⌒`)', '(っ˘̩╭╮˘̩)っ']),
  shock: Object.freeze(['(⊙o⊙)', '(°Д°)', 'Σ(っ °Д °;)っ', '∑(ﾟДﾟ)']),
  shrug: Object.freeze(['¯\\_(ツ)_/¯', '╮(╯▽╰)╭', '┐(´∀｀)┌', '╮(╯_╰)╭']),
  sleep: Object.freeze(['(¦3[▓▓]', '(￣o￣) . z Z', '(˘ω˘)', '(_ _).｡o○']),
});

const MOOD_ALIASES = Object.freeze({
  happy: 'happy', joy: 'happy', cheer: 'happy', 开心: 'happy', 高兴: 'happy', 快乐: 'happy', 欢呼: 'happy',
  cute: 'cute', wink: 'cute', 可爱: 'cute', 撒娇: 'cute', 加油: 'cute', 元气: 'cute',
  cat: 'cat', neko: 'cat', meow: 'cat', 猫: 'cat', 猫猫: 'cat', 哈基米: 'cat',
  shy: 'shy', blush: 'shy', 害羞: 'shy', 脸红: 'shy', 捂脸: 'shy',
  sad: 'sad', cry: 'sad', 难过: 'sad', 委屈: 'sad', 哭: 'sad', 伤心: 'sad',
  shock: 'shock', surprise: 'shock', 惊讶: 'shock', 震惊: 'shock', 吓: 'shock',
  shrug: 'shrug', helpless: 'shrug', 无奈: 'shrug', 摊手: 'shrug', 无语: 'shrug',
  sleep: 'sleep', tired: 'sleep', 困: 'sleep', 睡觉: 'sleep', 晚安: 'sleep', 犯困: 'sleep',
});

const ALL_KAOMOJI_SAMPLES = Object.freeze(Object.values(KAOMOJI_LIBRARY).flat());

/**
 * 归一化颜文字开关与发送概率配置（兼容 0~1 小数与 0~100 百分数）。
 */
export function normalizeKaomojiConfig(raw = {}, existing = DEFAULT_KAOMOJI_CONFIG) {
  const prev = existing && typeof existing === 'object' ? existing : DEFAULT_KAOMOJI_CONFIG;
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};

  const enabled = src.enabled !== undefined
    ? src.enabled === true
    : (prev.enabled !== undefined ? prev.enabled === true : DEFAULT_KAOMOJI_CONFIG.enabled);

  const fallbackProb = Number.isFinite(Number(prev.sendProbability))
    ? Math.min(1, Math.max(0, Number(prev.sendProbability)))
    : DEFAULT_KAOMOJI_CONFIG.sendProbability;

  let sendProbability = fallbackProb;
  if (src.sendProbability !== undefined && src.sendProbability !== null && String(src.sendProbability).trim() !== '') {
    let n = Number(src.sendProbability);
    if (Number.isFinite(n)) {
      if (n > 1 && n <= 100) n /= 100;
      sendProbability = Math.round(Math.min(1, Math.max(0, n)) * 100) / 100;
    }
  }

  return { enabled, sendProbability };
}

/**
 * 评估本轮对话是否允许使用颜文字（结果在同轮内缓存）。
 */
export function evaluateKaomojiTurnGate(st, kaomojiCfg = DEFAULT_KAOMOJI_CONFIG, { forceNew = false, randFn = Math.random } = {}) {
  const norm = normalizeKaomojiConfig(kaomojiCfg);
  if (!norm.enabled) {
    if (st && typeof st === 'object') st._kaomojiTurnGate = { enabled: false, allowed: false, probability: norm.sendProbability };
    return { enabled: false, allowed: false, probability: norm.sendProbability };
  }
  const prob = norm.sendProbability;
  if (prob <= 0) {
    if (st && typeof st === 'object') st._kaomojiTurnGate = { enabled: true, allowed: false, probability: 0 };
    return { enabled: true, allowed: false, probability: 0 };
  }
  if (prob >= 1) {
    if (st && typeof st === 'object') st._kaomojiTurnGate = { enabled: true, allowed: true, probability: 1 };
    return { enabled: true, allowed: true, probability: 1 };
  }
  if (!forceNew && st && typeof st === 'object' && st._kaomojiTurnGate && st._kaomojiTurnGate.enabled === true && st._kaomojiTurnGate.probability === prob) {
    return st._kaomojiTurnGate;
  }
  const allowed = randFn() < prob;
  const gate = { enabled: true, allowed, probability: prob };
  if (st && typeof st === 'object') st._kaomojiTurnGate = gate;
  return gate;
}

const KAOMOJI_SIGNATURE_RE = /[･｡ω▽ᴗд╯╰°△✧≧≦๑ฅ￣∀´｀ヽヾΦД╥﹏︿﹀˘ω˘◕ヮﾉツ▓ｪ･•̀́]/;

/**
 * 按情绪标签随机挑选一个颜文字，若传入合法自定义颜文字则直接清洗返回。
 */
export function pickKaomojiSample(moodOrRaw = '', { randFn = Math.random } = {}) {
  const raw = String(moodOrRaw ?? '').replace(/[\r\n\t\u0000-\u001f\u007f]/g, ' ').trim();
  const pickFrom = (arr) => {
    const idx = Math.min(arr.length - 1, Math.max(0, Math.floor(randFn() * arr.length)));
    return arr[idx];
  };
  if (!raw || /^(?:true|1|random|auto|随机|任意)$/i.test(raw)) {
    return pickFrom(ALL_KAOMOJI_SAMPLES);
  }
  const low = raw.toLowerCase();
  const moodKey = MOOD_ALIASES[low] || MOOD_ALIASES[raw];
  if (moodKey && KAOMOJI_LIBRARY[moodKey]) {
    return pickFrom(KAOMOJI_LIBRARY[moodKey]);
  }
  // 若直接传入了颜文字字符（含有颜文字特征字符或括号结构），保留单条（截断到 24 字）
  if (raw.length <= 24 && (KAOMOJI_SIGNATURE_RE.test(raw) || /^[¯╮┐ฅ(=^][^\n]{1,20}$/.test(raw))) {
    return raw;
  }
  return pickFrom(ALL_KAOMOJI_SAMPLES);
}

/**
 * 生成注入给 AI 的颜文字策略提示文本。
 */
export function buildKaomojiPromptLine(gate, { randFn = Math.random } = {}) {
  const g = gate && typeof gate === 'object' ? gate : { enabled: false, allowed: false, probability: 0 };
  if (!g.enabled) {
    return '【颜文字开关】控制台已关闭颜文字功能，本轮严禁在回复中输出任何颜文字（如 (｡･ω･｡)、(=^･ω･^=) 等）。';
  }
  const pct = Math.round((Number(g.probability) || 0) * 100);
  if (!g.allowed) {
    return `【颜文字频控】本轮已按控制台颜文字发送频率（${pct}%）设为纯文字回合，请勿在回复里添加颜文字。`;
  }
  // 从所有组各选代表并随机打乱抽取 6 个样例，避免模型总是复读同一个
  const pool = [...ALL_KAOMOJI_SAMPLES];
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(randFn() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const samples = pool.slice(0, 6).join(' ');
  return `【颜文字策略】本轮允许自然点缀颜文字（当前频率档位 ${pct}%；整条回复最多点缀 1 个，不要每句都加）。你可以直接在句末带一个，或在 qq_send_message 传可选参数 kaomoji="情绪或样本"（如 happy / cute / cat / shy / sad / shock / shrug / sleep）；参考风格：${samples}。`;
}

// 匹配带左右臂的括号式日系颜文字或独立固定颜文字，避免误伤常规括号说明 `(123)` / `fn(a, b)`
const PAREN_KAOMOJI_RE = /(?:[╮┐ヽヾ∑Σฅ╰╯╭]|¯\\?)?(?:[（(][^()\r\n]{1,26}[）)]|\[[^\[\]\r\n]{1,14}\])(?:[ﾉノシ♡✧*~*☆彡╭╮╰╯ฅっつ]+|\/)?/g;
const STANDALONE_KAOMOJI_RE = /¯\\_\(ツ\)_\/¯|\(¦3\[▓▓\]/g;

/**
 * 当颜文字功能关闭时，从即将发送的文本中剥离日系颜文字（保留普通文本、正常括号说明与代码）。
 */
export function stripKaomojiFromText(text) {
  let out = String(text ?? '');
  if (!out) return '';
  out = out.replace(STANDALONE_KAOMOJI_RE, '');
  out = out.replace(PAREN_KAOMOJI_RE, (match) => {
    if (!KAOMOJI_SIGNATURE_RE.test(match)) return match;
    return '';
  });
  return out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[ \t]+|[ \t]+$/gm, '')
    .trim();
}
