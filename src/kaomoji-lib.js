const bank = KAOMOJI_BANK;
/**
 * 颜文字库、频率门控与启用状态约束工具 (src/kaomoji-lib.js)
 *
 * - 集成 src/kaomoji.js 的 48 类情绪与场景词库、近义词映射与 {{k:情绪或场景词}} 不重样洗牌替换
 * - 支持开关（enabled）与发送频率上限（sendProbability: 0~1）归一化
 * - 按回合门控决定本轮是否允许发送颜文字，并生成给模型的策略提示词
 * - 当关闭颜文字时提供保守剥离逻辑（stripKaomojiFromText），防止误伤正常括号与代码文本
 */
import { KAOMOJI_BANK, KAOMOJI_SYNONYMS, KAOMOJI_PLACEHOLDER_RE, matchKnownKaomojiCategory, resolveCategory, drawFromCategory, drawKaomojiByTag, replaceKaomojiPlaceholders, stripKaomojiPlaceholders, } from './kaomoji.js';
export { KAOMOJI_BANK, KAOMOJI_SYNONYMS, KAOMOJI_PLACEHOLDER_RE, resolveCategory, drawFromCategory, drawKaomojiByTag, replaceKaomojiPlaceholders, stripKaomojiPlaceholders, };
export const DEFAULT_KAOMOJI_CONFIG = Object.freeze({
    enabled: false,
    sendProbability: 0.3,
});
export const KAOMOJI_LIBRARY = Object.freeze({
    happy: Object.freeze(['(｡･ω･｡)ﾉ♡', ...KAOMOJI_BANK.开心]),
    cute: Object.freeze([
        '(｡•̀ᴗ-)✧',
        '(๑•̀ㅂ•́)و✧',
        '(ฅ´ω`ฅ)',
        '(｡･ω･｡)',
        '(づ￣ 3￣)づ',
        ...KAOMOJI_BANK.调皮,
    ]),
    cat: Object.freeze([
        '(=^･ω･^=)',
        '(ฅ>ω<*ฅ)',
        '(=｀ω´=)',
        '(^･o･^)ﾉ”',
        '(=；ェ；=)',
        ...KAOMOJI_BANK.猫猫,
    ]),
    shy: Object.freeze(['(*/ω＼*)', ...KAOMOJI_BANK.害羞]),
    sad: Object.freeze(['(｡•́︿•̀｡)', '(´；ω；`)', '(；′⌒`)', '(っ˘̩╭╮˘̩)っ', ...KAOMOJI_BANK.难过]),
    shock: Object.freeze(['(⊙o⊙)', '(°Д°)', ...KAOMOJI_BANK.震惊]),
    shrug: Object.freeze(['¯\\_(ツ)_/¯', '╮(╯▽╰)╭', '┐(´∀｀)┌', '╮(╯_╰)╭', ...KAOMOJI_BANK.摊手]),
    sleep: Object.freeze(['(¦3[▓▓]', '(￣o￣) . z Z', '(˘ω˘)', '(_ _).｡o○', ...KAOMOJI_BANK.困了]),
});
const MOOD_ALIASES = Object.freeze({
    happy: 'happy',
    joy: 'happy',
    cheer: 'happy',
    开心: 'happy',
    高兴: 'happy',
    快乐: 'happy',
    欢呼: 'happy',
    cute: 'cute',
    wink: 'cute',
    可爱: 'cute',
    撒娇: 'cute',
    加油: 'cute',
    元气: 'cute',
    cat: 'cat',
    neko: 'cat',
    meow: 'cat',
    猫: 'cat',
    猫猫: 'cat',
    哈基米: 'cat',
    shy: 'shy',
    blush: 'shy',
    害羞: 'shy',
    脸红: 'shy',
    捂脸: 'shy',
    sad: 'sad',
    cry: 'sad',
    难过: 'sad',
    委屈: 'sad',
    哭: 'sad',
    伤心: 'sad',
    shock: 'shock',
    surprise: 'shock',
    惊讶: 'shock',
    震惊: 'shock',
    吓: 'shock',
    shrug: 'shrug',
    helpless: 'shrug',
    无奈: 'shrug',
    摊手: 'shrug',
    无语: 'shrug',
    sleep: 'sleep',
    tired: 'sleep',
    困: 'sleep',
    睡觉: 'sleep',
    晚安: 'sleep',
    犯困: 'sleep',
});
const ALL_KAOMOJI_SAMPLES = Object.freeze([
    ...new Set([...Object.values(KAOMOJI_LIBRARY).flat(), ...Object.values(KAOMOJI_BANK).flat()]),
]);
/**
 * 归一化颜文字开关与发送概率配置（兼容 0~1 小数与 0~100 百分数）。
 */
export function normalizeKaomojiConfig(raw = {}, existing = DEFAULT_KAOMOJI_CONFIG) {
    const prev = existing && typeof existing === 'object' ? existing : DEFAULT_KAOMOJI_CONFIG;
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const enabled = src.enabled !== undefined
        ? src.enabled === true
        : prev.enabled !== undefined
            ? prev.enabled === true
            : DEFAULT_KAOMOJI_CONFIG.enabled;
    const fallbackProb = Number.isFinite(Number(prev.sendProbability))
        ? Math.min(1, Math.max(0, Number(prev.sendProbability)))
        : DEFAULT_KAOMOJI_CONFIG.sendProbability;
    let sendProbability = fallbackProb;
    if (src.sendProbability !== undefined &&
        src.sendProbability !== null &&
        String(src.sendProbability).trim() !== '') {
        let n = Number(src.sendProbability);
        if (Number.isFinite(n)) {
            if (n > 1 && n <= 100)
                n /= 100;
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
        if (st && typeof st === 'object')
            st._kaomojiTurnGate = { enabled: false, allowed: false, probability: norm.sendProbability };
        return { enabled: false, allowed: false, probability: norm.sendProbability };
    }
    const prob = norm.sendProbability;
    if (prob <= 0) {
        if (st && typeof st === 'object')
            st._kaomojiTurnGate = { enabled: true, allowed: false, probability: 0 };
        return { enabled: true, allowed: false, probability: 0 };
    }
    if (prob >= 1) {
        if (st && typeof st === 'object')
            st._kaomojiTurnGate = { enabled: true, allowed: true, probability: 1 };
        return { enabled: true, allowed: true, probability: 1 };
    }
    if (!forceNew &&
        st &&
        typeof st === 'object' &&
        st._kaomojiTurnGate &&
        st._kaomojiTurnGate.enabled === true &&
        st._kaomojiTurnGate.probability === prob) {
        return st._kaomojiTurnGate;
    }
    const allowed = randFn() < prob;
    const gate = { enabled: true, allowed, probability: prob };
    if (st && typeof st === 'object')
        st._kaomojiTurnGate = gate;
    return gate;
}
const KAOMOJI_SIGNATURE_RE = /[･｡ω▽ᴗд╯╰°△✧≧≦๑ฅ￣∀´｀ヽヾΦД╥﹏︿﹀˘◕ヮﾉツ▓ｪ•̀́꒳ᗜ⩊ಠ益º﹃꩜⊚˶ˆ꒰꒱]/;
/**
 * 按情绪或场景标签挑选一个颜文字（默认走洗牌不重样抽取），若传入合法自定义颜文字则直接清洗返回。
 */
export function pickKaomojiSample(moodOrRaw = '', opts) {
    const customRand = opts && typeof opts.randFn === 'function' ? opts.randFn : null;
    const randFn = customRand || Math.random;
    const raw = String(moodOrRaw ?? '')
        .replace(/[\r\n\t\u0000-\u001f\u007f]/g, ' ')
        .trim();
    const pickFrom = (arr) => {
        const idx = Math.min(arr.length - 1, Math.max(0, Math.floor(randFn() * arr.length)));
        return arr[idx];
    };
    if (raw.includes('{{')) {
        const replaced = replaceKaomojiPlaceholders(raw).trim();
        if (replaced && !replaced.includes('{{'))
            return replaced;
    }
    if (!raw || /^(?:true|1|random|auto|随机|任意)$/i.test(raw)) {
        return customRand ? pickFrom(ALL_KAOMOJI_SAMPLES) : drawKaomojiByTag('');
    }
    // 若直接传入了颜文字字符（含有颜文字特征字符或典型颜文字结构），原样保留单条
    if (raw.length <= 28 &&
        !/^[\u4e00-\u9fffA-Za-z0-9_\s-]+$/.test(raw) &&
        (KAOMOJI_SIGNATURE_RE.test(raw) || /^[¯╮┐ฅ(=^|][^\n]{1,24}$/.test(raw))) {
        return raw;
    }
    if (customRand) {
        const low = raw.toLowerCase();
        const moodKey = MOOD_ALIASES[low] || MOOD_ALIASES[raw];
        if (moodKey && KAOMOJI_LIBRARY[moodKey]) {
            return pickFrom(KAOMOJI_LIBRARY[moodKey]);
        }
        const matchedCat = matchKnownKaomojiCategory(raw);
        if (matchedCat && bank[matchedCat]) {
            return pickFrom(bank[matchedCat]);
        }
        return pickFrom(ALL_KAOMOJI_SAMPLES);
    }
    const matchedCat = matchKnownKaomojiCategory(raw);
    if (matchedCat) {
        return drawFromCategory(matchedCat);
    }
    const low = raw.toLowerCase();
    const moodKey = MOOD_ALIASES[low] || MOOD_ALIASES[raw];
    if (moodKey && KAOMOJI_LIBRARY[moodKey]) {
        return pickFrom(KAOMOJI_LIBRARY[moodKey]);
    }
    return drawKaomojiByTag(raw);
}
/**
 * 生成注入给 AI 的颜文字策略提示文本。
 */
export function buildKaomojiPromptLine(gate, { randFn = Math.random } = {}) {
    const g = gate && typeof gate === 'object' ? gate : { enabled: false, allowed: false, probability: 0 };
    if (!g.enabled) {
        return '【颜文字开关】控制台已关闭颜文字功能，本轮严禁在回复中输出任何颜文字或 {{k:...}} 占位符（如 (｡･ω･｡)、(=^･ω･^=) 等）。';
    }
    const pct = Math.round((Number(g.probability) || 0) * 100);
    if (!g.allowed) {
        return `【颜文字频控】本轮已按控制台颜文字发送频率（${pct}%）设为纯文字回合，请勿在回复里添加颜文字或 {{k:...}} 占位符。`;
    }
    const pool = [...ALL_KAOMOJI_SAMPLES];
    for (let i = pool.length - 1; i > 0; i -= 1) {
        const j = Math.floor(randFn() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const samples = pool.slice(0, 6).join(' ');
    return `【颜文字策略】本轮允许自然点缀颜文字（当前频率档位 ${pct}%；整条回复最多点缀 1 个，不要每句都加）。推荐直接在句中/句末写 {{k:情绪或场景词}}（如 {{k:开心}}、{{k:猫猫}}、{{k:傲娇}}、{{k:贴贴}}、{{k:吃瓜}}、{{k:摸鱼}}、{{k:敲代码}}、{{k:晚安}}，网关会自动从 48 类词库抽取不重样颜文字替换），也可在 qq_send_message 传 kaomoji="情绪词"；参考风格：${samples}。`;
}
// 匹配带左右臂的括号式日系颜文字或独立固定颜文字，避免误伤常规括号说明 `(123)` / `fn(a, b)`
const PAREN_KAOMOJI_RE = /(?:[╮┐ヽヾ∑Σฅ╰╯╭]|¯\\?)?(?:[（(][^()\r\n]{1,26}[）)]|\[[^\[\]\r\n]{1,14}\])(?:[ﾉノシ♡✧*~*☆彡╭╮╰╯ฅっつゞ]+|\/)?/g;
const STANDALONE_KAOMOJI_RE = /¯\\_\([^()\r\n]{1,12}\)_\/¯|\([¦:]3\[▓▓\]|_?\([:┐][3「][」∠ε:]+\)_|○\|￣\|＿|m\(_ _\)m|=ᗜωᗜ=|≽\^[•◉]⩊[•◉]\^≼|ฅ\^•ﻌ•\^ฅ/g;
/**
 * 当颜文字功能关闭时，从即将发送的文本中剥离 {{k:...}} 占位符与日系颜文字（保留普通文本、正常括号说明与代码）。
 */
export function stripKaomojiFromText(text) {
    let out = String(text ?? '');
    if (!out)
        return '';
    if (out.includes('{{')) {
        out = out.replace(KAOMOJI_PLACEHOLDER_RE, '');
    }
    out = out.replace(STANDALONE_KAOMOJI_RE, '');
    out = out.replace(PAREN_KAOMOJI_RE, (match) => {
        if (!KAOMOJI_SIGNATURE_RE.test(match))
            return match;
        return '';
    });
    return out
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/^[ \t]+|[ \t]+$/gm, '')
        .trim();
}
