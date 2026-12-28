// 把 agent 的 Markdown 回复转成适合 QQ 发送的纯文本。
export function mdToPlain(md) {
    let s = String(md ?? '');
    const codeSlots = [];
    const stashCode = (text) => {
        const idx = codeSlots.push(text) - 1;
        return `\u0000CODE${idx}\u0000`;
    };
    // 代码块与行内代码先保护起来，避免内部算式（3*4*5）、双下划线（__init__）或井号注释被当成 Markdown 语法剥离
    s = s.replace(/```[a-zA-Z0-9_+-]*\n?([\s\S]*?)```/g, (_, body) => stashCode(body.replace(/\n+$/, '')));
    s = s.replace(/`([^`\n]+)`/g, (_, code) => stashCode(code));
    // 图片/链接：保留文字，链接附在括号里（QQ 可点）。
    // 候选长度必须有界：`[^\]]*` 在大量 "!["（模型被诱导输出）时每次都要扫到串尾，
    // 整体是 O(n²)，会把 QQ 收发/定时器所在的事件循环卡住若干秒。排除换行 + 上限 500
    // 既不影响正常 Markdown，又把每次尝试的代价压成常数。
    s = s.replace(/!\[([^\]\n]{0,500})\]\(([^)\s]{1,2000})\)/g, (_, alt, url) => alt || url);
    s = s.replace(/\[([^\]\n]{1,500})\]\(([^)\s]{1,2000})\)/g, '$1 ($2)');
    // 粗体/斜体/删除线标记
    s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '$1');
    s = s.replace(/\*\*([^*]+)\*\*/g, '$1');
    // 单个 * 的斜体判定：
    //   ① 不能跨行；② 开标记后、闭标记前都不能是空白；
    //   ③ 两侧紧邻数字/字母/下划线/括号时（如 "3*4*5等于60"、"a*b*c"、"(2+3)*(4+5)*6"）视为乘号保留。
    s = s.replace(/(?<![0-9A-Za-z_*)])\*(?!\s)([^*\n]*?[^\s*])\*(?![0-9A-Za-z_*(])/g, '$1');
    s = s.replace(/~~([^~]+)~~/g, '$1');
    // 双下划线强调：不拆词内连写（foo__bar__baz），且保留 Python/JS/C++ 常见魔法方法与双下划线标识符（如 __init__、__name__）
    const DUNDER_IDENT_RE = /^(?:init|main|name|file|doc|dict|class|module|package|spec|all|version|author|slots|bases|mro|subclasses|annotations|builtins|import|loader|path|cached|debug|proto|dirname|filename|esModule|typename|cplusplus|attribute|stdcall|cdecl|fastcall|x86_64|aarch64|arm64|linux|APPLE|WIN32|GNUC|[a-z][a-z0-9]*(?:_[a-z0-9]+)+|(?:get|set|del)(?:attr|item|slice)|(?:r|i)?(?:add|sub|mul|matmul|truediv|floordiv|mod|pow|lshift|rshift|and|xor|or)|eq|ne|lt|le|gt|ge|len|iter|next|reversed|contains|call|enter|exit|new|del|repr|str|bytes|format|hash|bool|dir|sizeof|copy|deepcopy|reduce|await|aiter|anext|aenter|aexit)$/i;
    s = s.replace(/(?<![0-9A-Za-z_])__(?!\s)([^_\n]*?[^\s_])__(?![0-9A-Za-z_])/g, (full, inner) => DUNDER_IDENT_RE.test(inner) ? full : inner);
    // 标题符
    s = s.replace(/^#{1,6}\s+/gm, '');
    // 引用符
    s = s.replace(/^>\s?/gm, '');
    // 列表符
    s = s.replace(/^\s*[-*+]\s+/gm, '• ');
    s = s.replace(/^\s*\d+\.\s+/gm, (m) => m.trim() + ' ');
    // 表格：按行保留文本
    s = s
        .split('\n')
        .filter((line) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(line) ||
        line.includes('|') === false ||
        /\S/.test(line.replace(/[\s:|-]/g, '')))
        .join('\n');
    s = s.replace(/^\s*\|/gm, '').replace(/\|\s*$/gm, '');
    if (codeSlots.length > 0) {
        s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeSlots[Number(idx)] ?? '');
    }
    // 折叠的连续空行
    s = s.replace(/\n{3,}/g, '\n\n');
    return s.trim();
}
/** 按 QQ 单条消息长度上限切分（群消息一般 ≤ 4500 字，留余量）。 */
export function splitForQQ(text, max = 4000) {
    const safeMax = Number.isFinite(max) && max >= 1 ? Math.floor(max) : 4000;
    const parts = [];
    let rest = text;
    while (rest.length > safeMax) {
        let cut = rest.lastIndexOf('\n', safeMax - 1);
        let eat = 0;
        if (cut <= 0) {
            cut = safeMax; // 硬切
        }
        else {
            eat = 1; // 换行符保留给前一段，避免拼接后丢换行
        }
        // 若切点正好落在代理对中间（emoji 等会被切成乱码），把切点前移一个码元
        const code = rest.charCodeAt(cut - 1);
        if (code >= 0xd800 && code <= 0xdbff)
            cut -= 1;
        // 防止 max=1 且开头是 emoji 代理对时零进度死循环：至少推进一个完整码点。
        if (cut <= 0) {
            const first = rest.charCodeAt(0);
            const second = rest.charCodeAt(1);
            cut = first >= 0xd800 && first <= 0xdbff && second >= 0xdc00 && second <= 0xdfff ? 2 : 1;
            eat = 0;
        }
        parts.push(rest.slice(0, cut + eat));
        rest = rest.slice(cut + eat);
    }
    if (rest.length > 0)
        parts.push(rest);
    return parts;
}
/**
 * 截断到最多 `max` 个字符，**绝不切开代理对**。
 *
 * 为什么不直接用 `text.slice(0, max)`：`String.prototype.slice` 按 UTF-16 **码元**切，
 * 而 QQ 里常见的 emoji / 生僻字占**两个**码元。切点正好落在中间时会留下一个孤立高代理
 * ——它不是一个合法字符，写进 JSON、日志、提示词后一律渲染成替换符（�）。
 * 桥接里"截断给人看"的地方很多（记忆、旁观窗口、消息详情、角色卡），全部中招。
 *
 * 语义：上限按**码点**算（对纯 BMP 文本与 slice 完全一致；对含 emoji 的文本只多留不切坏）。
 * 判据与同文件的 splitForQQ、以及 src/forward.js 的预览截断保持一致。
 * `max` 非有限数时返回空串 —— 与 `slice(0, NaN)` 的既有行为一致，不做静默放宽。
 */
/** 将文本中任何孤立 UTF-16 代理码元规范化为 U+FFFD，确保序列化后可通过 Go protojson 等严格 UTF-8 校验。 */
export function toWellFormedString(value) {
    const s = String(value ?? '');
    if (typeof s.toWellFormed === 'function')
        return s.toWellFormed();
    return s.replace(/([\ud800-\udbff])(?![\udc00-\udfff])|(?<![\ud800-\udbff])([\udc00-\udfff])/g, '\ufffd');
}
export function truncateText(value, max) {
    const s = String(value ?? '');
    const limit = Number.isFinite(Number(max)) ? Math.max(0, Math.floor(Number(max))) : 0;
    if (limit === 0)
        return '';
    if (s.length <= limit)
        return toWellFormedString(s);
    let cut = limit;
    const code = s.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff)
        cut -= 1; // 切在高代理上：前移一个码元
    if (cut <= 0) {
        // limit=1 且开头就是代理对：至少保留一个完整码点
        const first = s.charCodeAt(0);
        const second = s.charCodeAt(1);
        cut = first >= 0xd800 && first <= 0xdbff && second >= 0xdc00 && second <= 0xdfff ? 2 : 1;
    }
    return toWellFormedString(s.slice(0, cut));
}
export const safeSliceUtf16 = truncateText;
/**
 * {@link truncateText} 的尾部版本：保留**最后** `max` 个字符。
 *
 * 对应 `text.slice(-max)` —— 它同样按码元切，只是切点落在**低**代理上：
 * 结果开头会多出一个孤立低代理，同样是坏字符。判据镜像处理。
 */
export function truncateTextTail(value, max) {
    const s = String(value ?? '');
    const limit = Number.isFinite(Number(max)) ? Math.max(0, Math.floor(Number(max))) : 0;
    if (limit === 0)
        return '';
    if (s.length <= limit)
        return s;
    let start = s.length - limit;
    const code = s.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff) {
        // 切点在低代理上
        const before = s.charCodeAt(start - 1);
        // 前面是高代理 ⇒ 这对是一个完整字符，一起留下（宁可多一个码元，也不留孤立代理）；
        // 否则是畸形输入里的孤儿低代理，丢掉它。
        start = start > 0 && before >= 0xd800 && before <= 0xdbff ? start - 1 : start + 1;
    }
    return s.slice(start);
}
