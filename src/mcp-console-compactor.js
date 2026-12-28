// MCP 单文件控制台只压缩词法间隙，不重写标识符、运算符或字符串。
import { parse } from 'acorn';
const TIGHT_JS = new Set([
    '=>',
    '&&',
    '||',
    '??',
    ',',
    ';',
    '?',
    '(',
    ')',
    '[',
    ']',
    '{',
    '}',
    '.',
    '?.',
    '...',
    '!',
    '~',
    '*',
    '%',
    '<',
    '>',
    '<=',
    '>=',
    '&',
    '|',
    '^',
    '<<',
    '>>',
    '>>>',
    '+=',
    '-=',
    '*=',
    '%=',
    '&&=',
    '||=',
    '??=',
]);
const EXTRA_TIGHT_OPERATORS = new Set(['=', '==', '!=', '!==', ':']);
const NO_ASI_AFTER = new Set([';', ',', '{', '(', '[', '=>', '?', '&&', '||', '??', '.', '?.']);
const NO_ASI_BEFORE = new Set([
    '}',
    ')',
    ']',
    ',',
    ';',
    '.',
    '?.',
    '?',
    '&&',
    '||',
    '??',
    'else',
    'catch',
    'finally',
]);
// Some consumers inspect the bundled source for assignments, comparisons
// and object properties. Keep these spaces even next to tight punctuation.
const KEEP_PADDING = new Set(['=', '==', '===', '!=', '!==', ':']);
const MINIMAL_KEEP_PADDING = new Set(['===']);
const LINE_BREAK = /[\r\n\u2028\u2029]/;
function isSafeTightSign(prev, cur) {
    if (prev !== '+' && prev !== '-' && cur !== '+' && cur !== '-')
        return false;
    if (prev.endsWith('+') && cur.startsWith('+'))
        return false;
    if (prev.endsWith('-') && cur.startsWith('-'))
        return false;
    return true;
}
// Only the opening raw segment has known HTML context. After ${...} we
// might be inside an attribute, a raw-text element or generated markup.
function compactOpeningMarkup(raw) {
    if (!/^\s*<(?:div|section|article|ul|ol|table|tr|li)\b/i.test(raw) ||
        /<(?:(?:pre|textarea|script|style)\b|!)|white-space|\\/i.test(raw))
        return raw;
    // Bail out if the segment ends inside an unfinished tag or quoted attribute,
    // e.g. `<div data-code="<b>\n  </b>${x}"></div>`.
    let inTag = false;
    let quote = '';
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (!inTag) {
            if (ch === '<')
                inTag = true;
        }
        else if (quote) {
            if (ch === quote)
                quote = '';
        }
        else if (ch === '"' || ch === "'") {
            quote = ch;
        }
        else if (ch === '>') {
            inTag = false;
        }
    }
    if (inTag || quote)
        return raw;
    return raw.replace(HTML_TOKEN, (part, _, offset) => {
        if (offset &&
            raw[offset - 1] === '>' &&
            raw[offset + part.length] === '<' &&
            /^[ \t\r\n]+$/.test(part) &&
            LINE_BREAK.test(part))
            return ' ';
        return part;
    });
}
const MULTI_HTML_OPEN_RE = /^\s*<(?:div|section|article|header|footer|main|aside|nav|ul|ol|li|dl|dt|dd|table|thead|tbody|tr|td|th|form|fieldset|details|summary|span|p|h[1-6]|button|label|svg)\b/i;
function hasOddBackslashesBefore(str, idx) {
    let count = 0;
    for (let k = idx - 1; k >= 0 && str[k] === '\\'; k -= 1)
        count += 1;
    return (count & 1) === 1;
}
function compactMultiQuasiHtmlSegment(raw, tplState) {
    if (!tplState || !tplState.isHtml || tplState.unsafe)
        return raw;
    if (/<(?:(?:pre|textarea|script|style)\b|!)|white-space/i.test(raw)) {
        tplState.unsafe = true;
        return raw;
    }
    let inTag = tplState.inTag;
    let quote = tplState.quote;
    let out = '';
    let i = 0;
    while (i < raw.length) {
        const ch = raw[i];
        if (!inTag) {
            if (ch === '<') {
                inTag = true;
                out += ch;
                i += 1;
                continue;
            }
            if ((ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') && !hasOddBackslashesBefore(raw, i)) {
                let j = i + 1;
                let hasNl = ch === '\r' || ch === '\n';
                while (j < raw.length &&
                    (raw[j] === ' ' || raw[j] === '\t' || raw[j] === '\r' || raw[j] === '\n')) {
                    if (raw[j] === '\r' || raw[j] === '\n')
                        hasNl = true;
                    j += 1;
                }
                out += hasNl ? ' ' : raw.slice(i, j);
                i = j;
                continue;
            }
            out += ch;
            i += 1;
        }
        else if (quote) {
            if (ch === quote && !hasOddBackslashesBefore(raw, i))
                quote = '';
            out += ch;
            i += 1;
        }
        else if ((ch === '"' || ch === "'") && !hasOddBackslashesBefore(raw, i)) {
            quote = ch;
            out += ch;
            i += 1;
        }
        else if (ch === '>') {
            inTag = false;
            out += ch;
            i += 1;
        }
        else if ((ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') &&
            !hasOddBackslashesBefore(raw, i)) {
            let j = i + 1;
            while (j < raw.length && (raw[j] === ' ' || raw[j] === '\t' || raw[j] === '\r' || raw[j] === '\n'))
                j += 1;
            out += ' ';
            i = j;
        }
        else {
            out += ch;
            i += 1;
        }
    }
    tplState.inTag = inTag;
    tplState.quote = quote;
    return out;
}
export function compactJsPreservingTemplates(jsText, { tightOperators = false } = {}) {
    const src = String(jsText || '');
    const padSet = tightOperators ? MINIMAL_KEEP_PADDING : KEEP_PADDING;
    const isTight = (tok) => TIGHT_JS.has(tok) || (tightOperators && EXTRA_TIGHT_OPERATORS.has(tok));
    let out = '';
    let end = 0;
    let previous = '';
    let markup = false;
    const tplStack = [];
    // Parsing, rather than tokenizing in isolation, supplies the lexical goal for
    // / after e.g. a control header, a block, a call or a contextual keyword.
    parse(src, {
        ecmaVersion: 'latest',
        allowReturnOutsideFunction: true,
        onToken({ start, end: nextEnd, type }) {
            if (type.label === 'eof')
                return;
            const token = src.slice(start, nextEnd);
            if (start > end && end) {
                const gap = src.slice(end, start);
                // The gap includes comments. A newline inside a block comment also
                // counts for ASI. Only join after explicit, unambiguous separators.
                if (LINE_BREAK.test(gap)) {
                    if (padSet.has(previous) || padSet.has(token)) {
                        out += ' ';
                    }
                    else if (!NO_ASI_AFTER.has(previous) &&
                        !NO_ASI_BEFORE.has(token) &&
                        !isTight(previous) &&
                        !isTight(token)) {
                        out += '\n';
                    }
                }
                else if (padSet.has(previous) || padSet.has(token)) {
                    out += ' ';
                }
                else if (!isTight(previous) && !isTight(token) && !isSafeTightSign(previous, token)) {
                    out += ' ';
                }
            }
            if (tightOperators) {
                const top = tplStack.at(-1);
                if (type.label === '`') {
                    if (top && top.mode === 'after_quasi') {
                        tplStack.pop();
                    }
                    else {
                        const untagged = [
                            '=',
                            'return',
                            '=>',
                            ':',
                            '(',
                            ',',
                            '?',
                            '||',
                            '&&',
                            '??',
                            '+',
                            '[',
                        ].includes(previous);
                        tplStack.push({
                            mode: 'expect_quasi',
                            first: true,
                            untagged,
                            isHtml: false,
                            unsafe: false,
                            inTag: false,
                            quote: '',
                        });
                    }
                    out += token;
                }
                else if (type.label === 'template' && top) {
                    if (top.first) {
                        top.first = false;
                        top.isHtml = Boolean(top.untagged && MULTI_HTML_OPEN_RE.test(token));
                    }
                    top.mode = 'after_quasi';
                    out += top.isHtml ? compactMultiQuasiHtmlSegment(token, top) : token;
                }
                else {
                    if (type.label === '${' && top && top.mode === 'after_quasi') {
                        top.mode = 'in_expr';
                    }
                    out += token;
                }
            }
            else {
                out += markup && type.label === 'template' ? compactOpeningMarkup(token) : token;
                markup = token === '`' && ['=', 'return', '=>', ':', '(', ','].includes(previous);
            }
            previous = token;
            end = nextEnd;
        },
    });
    return out;
}
// Keep escaped characters (including the optional space after a hex escape),
// strings and URLs opaque. In particular, don't trim lines after reassembly.
const CSS_TOKEN = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|url\((?:\\[\s\S]|[^()"'\\])*\)|\\(?:[\da-f]{1,6}(?:\r\n|[ \t\r\n\f])?|[\s\S])|\/\*[\s\S]*?\*\/|[ \t\r\n\f]+|[\s\S]/gi;
export function compactCssPreservingStrings(cssText) {
    const src = String(cssText || '');
    let out = '';
    let previous = '';
    let space = false;
    let comment = false;
    for (const [token] of src.matchAll(CSS_TOKEN)) {
        if (token.startsWith('/*')) {
            comment = true;
            continue;
        }
        if (/^[ \t\r\n\f]/.test(token)) {
            space = true;
            continue;
        }
        if (previous === ';' && token === '}')
            out = out.slice(0, -1);
        // Keep descendant combinators before pseudo-classes, media query
        // keywords before '(' and arithmetic spaces around + and -.
        if (previous && !'{};,>~:'.includes(previous) && !'{};,>~'.includes(token)) {
            if (space)
                out += ' ';
            else if (comment)
                out += '/**/'; // separate tokens without adding a descendant combinator
        }
        out += token;
        previous = token;
        space = comment = false;
    }
    return out;
}
const HTML_TOKEN = /<!--[\s\S]*?-->|<(script|style|pre|textarea)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\1\s*>|<\/?[a-z!](?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+|</gi;
const BLOCK_TAG_NAMES = '(?:!doctype|html|head|meta|title|link|body|div|section|article|header|footer|main|aside|nav|ul|ol|li|dl|dt|dd|table|thead|tbody|tfoot|tr|td|th|details|summary|fieldset|form|dialog|template|select|option|optgroup|h[1-6]|p|hr|br|svg|g|path|circle|rect|line|polyline|polygon|defs|lineargradient|radialgradient|stop)';
const ANY_BLOCK_HTML_TAG = new RegExp(`^<\\/?${BLOCK_TAG_NAMES}\\b`, 'i');
const OPEN_BLOCK_HTML_TAG = new RegExp(`^<${BLOCK_TAG_NAMES}\\b`, 'i');
const CLOSE_BLOCK_HTML_TAG = new RegExp(`^<\\/${BLOCK_TAG_NAMES}\\b`, 'i');
const NON_VISUAL_PROTECTED = /^<(?:script|style)\b/i;
export function compactHtmlPreservingBlocks(htmlText) {
    const src = String(htmlText || '');
    const tokens = [];
    for (const match of src.matchAll(HTML_TOKEN)) {
        const [part, protectedTag] = match;
        if (!protectedTag && part.startsWith('<!--'))
            continue;
        tokens.push({ part, protectedTag: Boolean(protectedTag) });
    }
    let out = '';
    for (let i = 0; i < tokens.length; i++) {
        const { part, protectedTag } = tokens[i];
        if (protectedTag) {
            out += part;
        }
        else if (part.startsWith('<')) {
            out += part.replace(/"[^"]*"|'[^']*'|[ \t\r\n\f]+/g, (s) => (/^['"]/.test(s) ? s : ' '));
        }
        else if (/^[ \t\r\n\f]+$/.test(part)) {
            const prev = i > 0 ? tokens[i - 1] : null;
            const next = i + 1 < tokens.length ? tokens[i + 1] : null;
            const prevIsBlock = prev &&
                (prev.protectedTag ? NON_VISUAL_PROTECTED.test(prev.part) : ANY_BLOCK_HTML_TAG.test(prev.part));
            const nextIsBlock = next &&
                (next.protectedTag ? NON_VISUAL_PROTECTED.test(next.part) : ANY_BLOCK_HTML_TAG.test(next.part));
            const prevOpensBlock = prev && !prev.protectedTag && OPEN_BLOCK_HTML_TAG.test(prev.part);
            const nextClosesBlock = next && !next.protectedTag && CLOSE_BLOCK_HTML_TAG.test(next.part);
            if ((prevIsBlock && nextIsBlock) ||
                (prevOpensBlock && next && next.part.startsWith('<')) ||
                (nextClosesBlock && prev && prev.part.startsWith('<'))) {
                continue;
            }
            out += ' ';
        }
        else {
            // Preserve a separator between inline nodes and in mixed text.
            out += part.replace(/[ \t\r\n\f]+/g, ' ');
        }
    }
    return out;
}
