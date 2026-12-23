// MCP 单文件控制台只压缩词法间隙，不重写标识符、运算符或字符串。
import { parse } from 'acorn';

const TIGHT_JS = new Set(['=>', '&&', '||', '??', ',', ';', '?', '(', ')', '[', ']', '{', '}']);
// Some consumers inspect the bundled source for assignments, comparisons
// and object properties. Keep these spaces even next to tight punctuation.
const KEEP_PADDING = new Set(['=', '==', '===', '!=', '!==', ':']);
const LINE_BREAK = /[\r\n\u2028\u2029]/;

// Only the opening raw segment has known HTML context. After ${...} we
// might be inside an attribute, a raw-text element or generated markup.
function compactOpeningMarkup(raw) {
  if (!/^\s*<(?:div|section|article|ul|ol|table|tr|li)\b/i.test(raw)
      || /<(?:(?:pre|textarea|script|style)\b|!)|white-space|\\/i.test(raw)) return raw;
  // Bail out if the segment ends inside an unfinished tag or quoted attribute,
  // e.g. `<div data-code="<b>\n  </b>${x}"></div>`.
  let inTag = false;
  let quote = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (!inTag) {
      if (ch === '<') inTag = true;
    } else if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      inTag = false;
    }
  }
  if (inTag || quote) return raw;
  return raw.replace(HTML_TOKEN, (part, _, offset) => {
    if (offset && raw[offset - 1] === '>' && raw[offset + part.length] === '<'
        && /^[ \t\r\n]+$/.test(part) && LINE_BREAK.test(part)) return ' ';
    return part;
  });
}

export function compactJsPreservingTemplates(jsText) {
  const src = String(jsText || '');
  let out = '';
  let end = 0;
  let previous = '';
  let markup = false;
  // Parsing, rather than tokenizing in isolation, supplies the lexical goal for
  // / after e.g. a control header, a block, a call or a contextual keyword.
  parse(src, {
    ecmaVersion: 'latest',
    allowReturnOutsideFunction: true,
    onToken({ start, end: nextEnd, type }) {
      if (type.label === 'eof') return;
      const token = src.slice(start, nextEnd);
      if (start > end && end) {
        const gap = src.slice(end, start);
        // The gap includes comments. A newline inside a block comment also
        // counts for ASI. Only join after explicit, unambiguous separators.
        if (LINE_BREAK.test(gap)) {
          if (![';', ',', '{', '(', '['].includes(previous) || gap.includes('/')) out += '\n';
        } else if (KEEP_PADDING.has(previous) || KEEP_PADDING.has(token)
            || (!TIGHT_JS.has(previous) && !TIGHT_JS.has(token))) {
          out += ' ';
        }
      }
      out += markup && type.label === 'template' ? compactOpeningMarkup(token) : token;
      markup = token === '`' && ['=', 'return', '=>', ':', '(', ','].includes(previous);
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
    if (previous === ';' && token === '}') out = out.slice(0, -1);
    // Keep descendant combinators before pseudo-classes, media query
    // keywords before '(' and arithmetic spaces around + and -.
    if (previous && !'{};,>~:'.includes(previous) && !'{};,>~'.includes(token)) {
      if (space) out += ' ';
      else if (comment) out += '/**/'; // separate tokens without adding a descendant combinator
    }
    out += token;
    previous = token;
    space = comment = false;
  }
  return out;
}

const HTML_TOKEN = /<!--[\s\S]*?-->|<(script|style|pre|textarea)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\1\s*>|<\/?[a-z!](?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+|</gi;

export function compactHtmlPreservingBlocks(htmlText) {
  const src = String(htmlText || '');
  return src.replace(HTML_TOKEN, (part, protectedTag) => {
    if (protectedTag) return part;
    if (part.startsWith('<!--')) return '';
    if (part.startsWith('<')) {
      return part.replace(/"[^"]*"|'[^']*'|[ \t\r\n\f]+/g, s => /^['"]/.test(s) ? s : ' ');
    }
    // Preserve a separator between inline nodes and in mixed text.
    return part.replace(/[ \t\r\n\f]+/g, ' ');
  });
}
