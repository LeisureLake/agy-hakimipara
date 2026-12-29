const XML_ATTR_RE = /([a-zA-Z_][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+))/g;
function decodeXmlEntities(str) {
    return String(str ?? '')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}
function parseXmlAttrs(attrText = '') {
    const attrs = Object.create(null);
    const raw = String(attrText || '');
    XML_ATTR_RE.lastIndex = 0;
    let m;
    while ((m = XML_ATTR_RE.exec(raw)) !== null) {
        const k = String(m[1] || '').trim();
        const rawVal = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : (m[4] ?? '');
        const v = decodeXmlEntities(rawVal).trim();
        if (k)
            attrs[k] = v;
    }
    return attrs;
}
function parseOptionalSeq(raw) {
    if (raw === undefined || raw === null || raw === '')
        return null;
    const s = String(raw).trim();
    if (!/^\d+$/.test(s))
        return null;
    const n = Number(s);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function parseOptionalNumber(raw) {
    if (raw === undefined || raw === null || raw === '')
        return undefined;
    const n = Number(String(raw).trim());
    return Number.isFinite(n) ? n : undefined;
}
function stripOuterMarkdownFence(text) {
    const trimmed = String(text ?? '').trim();
    const m = /^```(?:xml|html|text)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
    return m ? m[1].trim() : trimmed;
}
/**
 * 解析二代混合单轮结构化出站标签：
 * - `<cat-silent seq="123"/>` 或 `<silent seq="123"/>`（亦兼容闭合空标签）
 * - `<cat-reply seq="123" reply="456" sticker="st_1" kaomoji="开心" affection="+2" target="阿杰" reason="暖心">气泡1||气泡2</cat-reply>`
 *   （同时兼容 `<reply ...>...</reply>`）
 * - `<lookup type="history|memory|wiki|slang" query="关键词"/>`
 */
function finalizeParsedReplyEnvelope(tagName, attrs, rawBodyText, extra = {}) {
    const cleanedBody = decodeXmlEntities(rawBodyText)
        .replace(/<\/?(?:cat-reply|cat-silent|cat-poke|cat-lookup)\b[^>]*>/gi, '')
        .replace(/<\/[a-z-]*\s*$/i, '');
    const throughSeq = parseOptionalSeq(attrs.seq ?? attrs.throughSeq ?? attrs['through-seq']);
    const replyToMessageId = attrs.reply ?? attrs.replyTo ?? attrs.replyToMessageId ?? '';
    const stickerId = String(attrs.sticker ?? attrs.stickerId ?? '').trim();
    const kaomoji = String(attrs.kaomoji ?? '').trim();
    const voiceTone = String(attrs.tone ?? attrs.voiceTone ?? attrs['voice-tone'] ?? attrs.instructions ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300);
    const pokeTarget = String(attrs.poke ?? attrs.pokeUserId ?? attrs['poke-user'] ?? '').trim();
    const affectionDelta = parseOptionalNumber(attrs.affection ?? attrs.affectionDelta);
    const affectionTrustDelta = parseOptionalNumber(attrs.trust ?? attrs.affectionTrustDelta);
    const affectionIntimacyDelta = parseOptionalNumber(attrs.intimacy ?? attrs.affectionIntimacyDelta);
    const affectionTarget = String(attrs.target ?? attrs.affectionTarget ?? '').trim();
    const affectionReason = String(attrs.reason ?? attrs.affectionReason ?? '').trim();
    const affectionFriendlyBanter = /^(?:1|true|yes)$/i.test(String(attrs.banter ?? attrs.friendlyBanter ?? ''));
    const bubbles = cleanedBody
        .split(/\s*\|\|\s*/)
        .map((part) => part.trim())
        .filter(Boolean);
    if (bubbles.length === 0) {
        return {
            kind: 'silent',
            tagName: String(tagName || 'cat-reply').toLowerCase(),
            throughSeq,
            ...(pokeTarget ? { pokeTarget } : {}),
            attrs,
            downgradedFromEmptyReply: true,
            ...extra,
        };
    }
    return {
        kind: 'reply',
        tagName: String(tagName || 'cat-reply').toLowerCase(),
        messages: bubbles,
        rawBody: cleanedBody,
        throughSeq,
        replyToMessageId: String(replyToMessageId).trim() || null,
        stickerId: stickerId || '',
        kaomoji,
        voiceTone,
        ...(pokeTarget ? { pokeTarget } : {}),
        affectionDelta,
        affectionTrustDelta,
        affectionIntimacyDelta,
        affectionTarget,
        affectionReason,
        affectionFriendlyBanter,
        attrs,
        ...extra,
    };
}
export function parseV2FastEnvelope(rawText) {
    if (typeof rawText !== 'string' || !rawText.trim())
        return null;
    const cleaned = stripOuterMarkdownFence(rawText.replace(/^\[abuse\|gpt\]\s*/i, '').trim());
    if (!cleaned || !cleaned.includes('<'))
        return null;
    // 排除被反引号包裹的行内示例（如 `请输出 <cat-silent/>`）
    if (/^`[^`]+`$/.test(cleaned))
        return null;
    const attrPat = '(?:\\s+[a-zA-Z_][\\w-]*\\s*=\\s*(?:"[^"]*"|\'[^\']*\'|[^\\s"\'=<>`/]+))*';
    // 1. 严格整段静默或单拍标签：<cat-silent .../> / <silent .../> / <cat-poke .../>（允许前后仅有空白或单个句号）
    const silentSelfClosing = new RegExp(`^(?:[。\\s]*)<(cat-silent|silent|cat-poke)(${attrPat})\\s*\\/\\s*>(?:[。\\s]*)$`, 'i').exec(cleaned);
    const silentPaired = !silentSelfClosing
        ? new RegExp(`^(?:[。\\s]*)<(cat-silent|silent|cat-poke)(${attrPat})\\s*>\\s*<\\/\\1\\s*>(?:[。\\s]*)$`, 'i').exec(cleaned)
        : null;
    const silentMatch = silentSelfClosing || silentPaired;
    if (silentMatch) {
        const tagLower = silentMatch[1].toLowerCase();
        const attrs = parseXmlAttrs(silentMatch[2]);
        const throughSeq = parseOptionalSeq(attrs.seq ?? attrs.throughSeq ?? attrs['through-seq']);
        const pokeTarget = tagLower === 'cat-poke'
            ? String(attrs.poke ?? attrs.target ?? attrs.qq ?? attrs.userId ?? attrs.uid ?? attrs.to ?? 'auto').trim() || 'auto'
            : String(attrs.poke ?? attrs.pokeUserId ?? attrs['poke-user'] ?? '').trim();
        return {
            kind: 'silent',
            tagName: tagLower,
            throughSeq,
            ...(pokeTarget ? { pokeTarget } : {}),
            attrs,
        };
    }
    // 2. 严格整段只读检索标签：<lookup type="history|memory|wiki|slang" query="..."/>
    const lookupSelfClosing = new RegExp(`^(?:[。\\s]*)<(cat-lookup|lookup)(${attrPat})\\s*\\/\\s*>(?:[。\\s]*)$`, 'i').exec(cleaned);
    const lookupPaired = !lookupSelfClosing
        ? new RegExp(`^(?:[。\\s]*)<(cat-lookup|lookup)(${attrPat})\\s*>\\s*<\\/\\1\\s*>(?:[。\\s]*)$`, 'i').exec(cleaned)
        : null;
    const lookupMatch = lookupSelfClosing || lookupPaired;
    if (lookupMatch) {
        const attrs = parseXmlAttrs(lookupMatch[2]);
        return {
            kind: 'lookup',
            tagName: lookupMatch[1].toLowerCase(),
            lookupType: String(attrs.type || 'memory')
                .trim()
                .toLowerCase(),
            query: String(attrs.query || attrs.q || '').trim(),
            attrs,
        };
    }
    return parseReplyBody(cleaned, attrPat);
}
function parseReplyBody(cleaned, attrPat) {
    const extractLookupTag = (text, lenient = true) => {
        const m = new RegExp(`<(cat-lookup)(${attrPat})\\s*(?:\\/\\s*>|>\\s*<\\/cat-lookup\\s*>)`, 'i').exec(text) ||
            new RegExp(`(?:^|\\r?\\n)\\s*<(lookup)(${attrPat})\\s*(?:\\/\\s*>|>\\s*<\\/lookup\\s*>)(?=\\s*(?:\\r?\\n|$|[。]|<\\/?(?:cat-reply|reply|cat-silent|silent|cat-poke)\\b))`, 'i').exec(text) ||
            new RegExp(`(?:^|\\r?\\n)\\s*<(lookup)(${attrPat})\\s*>(?=\\s*(?:<\\/?(?:cat-reply|reply|cat-silent|silent|cat-poke)\\b|$))`, 'i').exec(text);
        if (!m)
            return null;
        const attrs = parseXmlAttrs(m[2]);
        if (m[1].toLowerCase() === 'lookup' && !attrs.type && !attrs.query && !attrs.q)
            return null;
        return {
            kind: 'lookup',
            tagName: m[1].toLowerCase(),
            lookupType: String(attrs.type || 'memory')
                .trim()
                .toLowerCase(),
            query: String(attrs.query || attrs.q || '').trim(),
            attrs,
            ...(lenient ? { recoveredLenient: true } : {}),
        };
    };
    const extractPureNestedLookup = (bodyText) => {
        const trimmed = String(bodyText ?? '').trim();
        if (!trimmed || !trimmed.includes('<'))
            return null;
        const nested = extractLookupTag(trimmed, true);
        if (!nested)
            return null;
        const rest = trimmed.replace(/<\/?(?:cat-lookup|lookup)\b[^>]*>/gi, '').trim();
        return !rest || /^[。\.…·\s]+$/.test(rest) ? nested : null;
    };
    // 3. 严格单块极速回复标签：<cat-reply ...>内容1||内容2</cat-reply>（若内部含多段连写 <cat-reply> 则交由下方 4a 逐块合并）
    const replyMatch = new RegExp(`^\\s*<(cat-reply|reply)(${attrPat})\\s*>([\\s\\S]*?)<\\/\\1\\s*>\\s*$`, 'i').exec(cleaned);
    if (replyMatch && !/<\/?(?:cat-reply|reply)\b/i.test(replyMatch[3])) {
        const nestedLookup = extractPureNestedLookup(replyMatch[3]);
        if (nestedLookup)
            return nestedLookup;
        return finalizeParsedReplyEnvelope(replyMatch[1], parseXmlAttrs(replyMatch[2]), replyMatch[3]);
    }
    // 4. Issue #43 容错提取（换新瘦身后模型偶发在标签外多带一行过渡语、首尾标签名混写 </reply> 或漏写闭合 </cat-reply>）：
    //    先剥离围栏代码块与行内反引号片段，严防把文本中引用的代码示例当成真实协议标签执行。
    const unquoted = cleaned.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\r\n]+`/g, ' ');
    if (!unquoted.includes('<'))
        return null;
    // 4a. 内嵌闭合 <cat-reply ...>...</cat-reply>（兼容多段连写或闭合误写为 </reply>）及行首独立 <reply ...>...</reply>
    const embeddedCatReplies = [
        ...unquoted.matchAll(new RegExp(`<(cat-reply)(${attrPat})\\s*>([\\s\\S]*?)<\\/(?:cat-reply|reply)\\s*>`, 'gi')),
    ];
    const embeddedLineShortReplies = embeddedCatReplies.length === 0
        ? [
            ...unquoted.matchAll(new RegExp(`(?:^|\\r?\\n)\\s*<(reply)(${attrPat})\\s*>([\\s\\S]*?)<\\/(?:reply|cat-reply)\\s*>(?=\\s*(?:\\r?\\n|$|[。]))`, 'gi')),
        ]
        : [];
    const embeddedList = embeddedCatReplies.length > 0 ? embeddedCatReplies : embeddedLineShortReplies;
    if (embeddedList.length > 0) {
        const mergedAttrs = {};
        const bodyParts = [];
        let lastTag = 'cat-reply';
        for (const m of embeddedList) {
            lastTag = m[1].toLowerCase();
            Object.assign(mergedAttrs, parseXmlAttrs(m[2]));
            if (m[3] && m[3].trim())
                bodyParts.push(m[3].trim());
        }
        if (bodyParts.length === 0) {
            const siblingLookup = extractLookupTag(unquoted, true);
            if (siblingLookup)
                return siblingLookup;
        }
        else {
            const nestedLookup = extractPureNestedLookup(bodyParts.join(' '));
            if (nestedLookup)
                return nestedLookup;
        }
        return finalizeParsedReplyEnvelope(lastTag, mergedAttrs, bodyParts.join(' || '), {
            recoveredLenient: true,
        });
    }
    // 4b. 未闭合 <cat-reply ...>正文（或首行 <reply ...>正文）漏写 </cat-reply> 闭合标签
    const unclosedCatReply = new RegExp(`<(cat-reply)(${attrPat})\\s*>([\\s\\S]+)$`, 'i').exec(unquoted) ||
        new RegExp(`^\\s*<(reply)(${attrPat})\\s*>([\\s\\S]+)$`, 'i').exec(unquoted);
    if (unclosedCatReply) {
        const nestedLookup = extractPureNestedLookup(unclosedCatReply[3]);
        if (nestedLookup)
            return nestedLookup;
        return finalizeParsedReplyEnvelope(unclosedCatReply[1], parseXmlAttrs(unclosedCatReply[2]), unclosedCatReply[3], { recoveredLenient: true, recoveredUnclosed: true });
    }
    // 4c. 内嵌 <cat-lookup .../> 或带查询属性的 <lookup .../>（兼容与空/畸形回复标签同行混排）
    const embeddedLookup = extractLookupTag(unquoted, true);
    if (embeddedLookup)
        return embeddedLookup;
    // 4d. 内嵌 <cat-silent .../> 或 <cat-poke .../>（仅在无任何回复标签时生效）
    const embeddedSilent = new RegExp(`<(cat-silent|cat-poke)(${attrPat})\\s*(?:\\/\\s*>|>\\s*<\\/(?:cat-silent|cat-poke)\\s*>)`, 'i').exec(unquoted) ||
        new RegExp(`(?:^|\\r?\\n)\\s*<(silent)(${attrPat})\\s*(?:\\/\\s*>|>\\s*<\\/silent\\s*>)\\s*(?:\\r?\\n|$|[。])`, 'i').exec(unquoted);
    if (embeddedSilent) {
        const tagLower = embeddedSilent[1].toLowerCase();
        const attrs = parseXmlAttrs(embeddedSilent[2]);
        const throughSeq = parseOptionalSeq(attrs.seq ?? attrs.throughSeq ?? attrs['through-seq']);
        const pokeTarget = tagLower === 'cat-poke'
            ? String(attrs.poke ?? attrs.target ?? attrs.qq ?? attrs.userId ?? attrs.uid ?? attrs.to ?? 'auto').trim() || 'auto'
            : String(attrs.poke ?? attrs.pokeUserId ?? attrs['poke-user'] ?? '').trim();
        return {
            kind: 'silent',
            tagName: tagLower,
            throughSeq,
            ...(pokeTarget ? { pokeTarget } : {}),
            attrs,
            recoveredLenient: true,
        };
    }
    return null;
}
/**
 * 在尚未出现 `||` 分隔符的长单气泡流式缓冲区中，安全提取已闭合的首个自然短句（用于句子级流式抢发）：
 * - 绝不切分 ASCII 句点 `.`（天然保护 `3.14`、`v3.2.0`、`node.js`、`...`）与多连句号 `。。`；
 * - 含 URL (`http://` / `https://` / `www.`) 或行内代码反引号时不切分；
 * - 括号 `()`/`（）`、方括号 `[]`/`【】`、书名引号 `「」`/`『』`/`《》`、双引号 `“”`/`""` 或颜文字占位符 `{{k:...}}` 未闭合时不切分；
 * - 首句长度需在 `minFirstChars..maxFirstChars` 之间，且句末标点后必须已继续吐出至少 `minTrailingChars` 个正文字符（确认标点连击已结束且确实存在下一句）。
 */
export function extractSafeSentencePrefix(rawBodyPortion, { minFirstChars = 8, maxFirstChars = 58, minTrailingChars = 6, allowClauseSplit = false, minClauseChars = 14, maxClauseChars = 44, minClauseTrailingChars = 8, } = {}) {
    const safeXml = String(rawBodyPortion || '').replace(/&[a-zA-Z0-9#]{0,7}$/, '');
    const decoded = decodeXmlEntities(safeXml).trimStart();
    if (decoded.length < minFirstChars + minTrailingChars)
        return '';
    const headWindow = decoded.slice(0, maxFirstChars + 16);
    if (/https?:\/\/|www\.|`/i.test(headWindow))
        return '';
    let parenDepth = 0;
    let bracketDepth = 0;
    let braceDepth = 0;
    let curlyQuoteDepth = 0;
    let straightQuoteOpen = false;
    const scanLimit = Math.min(decoded.length, maxFirstChars + 6);
    let i = 0;
    while (i < scanLimit) {
        const ch = decoded[i];
        if (ch === '(' || ch === '（')
            parenDepth += 1;
        else if (ch === ')' || ch === '）')
            parenDepth = Math.max(0, parenDepth - 1);
        else if ('[【「『《'.includes(ch))
            bracketDepth += 1;
        else if (']】」』》'.includes(ch))
            bracketDepth = Math.max(0, bracketDepth - 1);
        else if (ch === '{')
            braceDepth += 1;
        else if (ch === '}')
            braceDepth = Math.max(0, braceDepth - 1);
        else if (ch === '“')
            curlyQuoteDepth += 1;
        else if (ch === '”')
            curlyQuoteDepth = Math.max(0, curlyQuoteDepth - 1);
        else if (ch === '"')
            straightQuoteOpen = !straightQuoteOpen;
        if (parenDepth === 0 &&
            bracketDepth === 0 &&
            braceDepth === 0 &&
            curlyQuoteDepth === 0 &&
            !straightQuoteOpen &&
            isStrongEndPunct(ch) &&
            !((ch === '~' || ch === '～') && i > 0 && /\d/.test(decoded[i - 1]) && /\d/.test(decoded[i + 1] || ''))) {
            let runEnd = i + 1;
            let cnPeriodCount = ch === '。' ? 1 : 0;
            while (runEnd < decoded.length && isStrongEndPunct(decoded[runEnd])) {
                if (decoded[runEnd] === '。')
                    cnPeriodCount += 1;
                runEnd += 1;
            }
            // 跳过中文省略号习惯写法 `。。` / `。。。`
            if (cnPeriodCount >= 2) {
                i = runEnd;
                continue;
            }
            if (runEnd >= minFirstChars && runEnd <= maxFirstChars + 4) {
                const trailingRaw = decoded.slice(runEnd);
                const trailingTrimmed = trailingRaw.trimStart();
                if (trailingTrimmed.length >= minTrailingChars && !isTrailingDisallowedLead(trailingTrimmed[0])) {
                    return decoded.slice(0, runEnd).trim();
                }
            }
            i = runEnd;
            continue;
        }
        i += 1;
    }
    if (!allowClauseSplit)
        return '';
    return findClauseBoundary(decoded, minClauseChars, Math.min(maxFirstChars, maxClauseChars), minClauseTrailingChars);
}
function findClauseBoundary(decoded, minClauseChars, limit, minClauseTrailingChars) {
    if (decoded.length >= minClauseChars + minClauseTrailingChars) {
        let pDepth = 0;
        let bDepth = 0;
        let cDepth = 0;
        let qDepth = 0;
        let sQuote = false;
        const clauseLimit = Math.min(decoded.length, limit + 2);
        for (let j = 0; j < clauseLimit; j += 1) {
            const ch = decoded[j];
            if (ch === '(' || ch === '（')
                pDepth += 1;
            else if (ch === ')' || ch === '）')
                pDepth = Math.max(0, pDepth - 1);
            else if (ch === '[' || ch === '【' || ch === '「' || ch === '『' || ch === '《')
                bDepth += 1;
            else if (ch === ']' || ch === '】' || ch === '」' || ch === '』' || ch === '》')
                bDepth = Math.max(0, bDepth - 1);
            else if (ch === '{')
                cDepth += 1;
            else if (ch === '}')
                cDepth = Math.max(0, cDepth - 1);
            else if (ch === '“')
                qDepth += 1;
            else if (ch === '”')
                qDepth = Math.max(0, qDepth - 1);
            else if (ch === '"')
                sQuote = !sQuote;
            if ((ch === '，' || ch === '；') &&
                pDepth === 0 &&
                bDepth === 0 &&
                cDepth === 0 &&
                qDepth === 0 &&
                !sQuote) {
                const runEnd = j + 1;
                if (runEnd >= minClauseChars && runEnd <= limit) {
                    const trailingTrimmed = decoded.slice(runEnd).trimStart();
                    if (trailingTrimmed.length >= minClauseTrailingChars &&
                        !isTrailingDisallowedLead(trailingTrimmed[0])) {
                        return decoded.slice(0, runEnd).trim();
                    }
                }
            }
        }
    }
    return '';
}
/**
 * 从正在流式生成的 `<cat-reply ...>气泡1||气泡2...` 半成品文本中提取已闭合前缀气泡：
 * - 优先按显式 `||` 分隔符提取已完成的前序气泡；
 * - 当开启 `allowSentenceSplit: true` 且尚未出现 `||` 时，对长单气泡按安全句末标点提前切出首句抢发，
 *   并通过 `consumedPrefix` 与后续 `||` 及 `turn/end` 严丝合缝对齐去重。
 */
export const ALLOWED_DEFERRED_STREAM_ATTRS = new Set([
    'seq',
    'throughseq',
    'through-seq',
    'reply',
    'replyto',
    'replytomessageid',
    'sticker',
    'stickerid',
    'kaomoji',
    'affection',
    'affectiondelta',
    'trust',
    'affectiontrustdelta',
    'intimacy',
    'affectionintimacydelta',
    'target',
    'affectiontarget',
    'reason',
    'affectionreason',
    'banter',
    'friendlybanter',
    'affectionfriendlybanter',
    'poke',
    'poketarget',
    'pokeuserid',
    'poke-user',
]);
export function extractStreamableFastReplyPrefix(rawPartialText, { allowSentenceSplit = false, allowClosedShort = false, allowDeferredAttrs = false, canStreamReply = null, guidedWake = false, consumedPrefix = '', } = {}) {
    if (typeof rawPartialText !== 'string' || !rawPartialText.trim()) {
        return { matched: false, completedBubbles: [], attrs: {}, splitMode: 'none', sentencePrefix: '' };
    }
    let cleaned = rawPartialText.replace(/^\[abuse\|gpt\]\s*/i, '').trimStart();
    cleaned = cleaned.replace(/^```(?:xml|html|text)?\s*\r?\n/i, '').trimStart();
    if (!cleaned || cleaned.startsWith('`') || !cleaned.startsWith('<')) {
        return { matched: false, completedBubbles: [], attrs: {}, splitMode: 'none', sentencePrefix: '' };
    }
    const openMatch = /^<(cat-reply|reply)((?:\s+[a-zA-Z_][\w-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*>([\s\S]*)$/i.exec(cleaned);
    if (!openMatch) {
        return { matched: false, completedBubbles: [], attrs: {}, splitMode: 'none', sentencePrefix: '' };
    }
    const tagName = openMatch[1].toLowerCase();
    const attrs = parseXmlAttrs(openMatch[2]);
    const throughSeq = parseOptionalSeq(attrs.seq ?? attrs.throughSeq ?? attrs['through-seq']);
    const replyToMessageId = String(attrs.reply ?? attrs.replyTo ?? attrs.replyToMessageId ?? '').trim() || null;
    const stickerId = String(attrs.sticker ?? attrs.stickerId ?? '').trim();
    const kaomoji = String(attrs.kaomoji ?? '').trim();
    const afterOpen = openMatch[3];
    const closeRe = new RegExp(`</${tagName}\\s*>`, 'i');
    const closeMatch = closeRe.exec(afterOpen);
    const isClosed = Boolean(closeMatch);
    const bodyPortion = closeMatch ? afterOpen.slice(0, closeMatch.index) : afterOpen;
    if (/\[HAKIMI_(?:SCORE)?|```\s*hakimi-score/i.test(bodyPortion)) {
        return { matched: false, completedBubbles: [], attrs: {}, splitMode: 'none', sentencePrefix: '' };
    }
    if (consumedPrefix) {
        const safeXml = bodyPortion.replace(/&[a-zA-Z0-9#]{0,7}$/, '');
        const decodedAll = decodeXmlEntities(safeXml).trimStart();
        if (decodedAll.startsWith(consumedPrefix)) {
            const restDecoded = decodedAll
                .slice(consumedPrefix.length)
                .replace(/^\s*\|\|\s*/, '')
                .trimStart();
            if (restDecoded.includes('||')) {
                const restSegs = restDecoded
                    .split(/\s*\|\|\s*/)
                    .slice(0, -1)
                    .map((s) => s.trim())
                    .filter(Boolean);
                return {
                    matched: true,
                    tagName,
                    isClosed,
                    splitMode: 'sentence',
                    sentencePrefix: consumedPrefix,
                    completedBubbles: [consumedPrefix, ...restSegs],
                    throughSeq,
                    replyToMessageId,
                    stickerId,
                    kaomoji,
                    attrs,
                };
            }
            return {
                matched: true,
                tagName,
                isClosed,
                splitMode: 'sentence',
                sentencePrefix: consumedPrefix,
                completedBubbles: [consumedPrefix],
                throughSeq,
                replyToMessageId,
                stickerId,
                kaomoji,
                attrs,
            };
        }
    }
    if (!bodyPortion.includes('||'))
        return readSingleBubble({ allowSentenceSplit, allowClosedShort, allowDeferredAttrs, canStreamReply, guidedWake }, {
            bodyPortion,
            tagName,
            attrs,
            isClosed,
            afterOpen,
            closeMatch,
            rawPartialText,
            throughSeq,
            replyToMessageId,
            stickerId,
            kaomoji,
        });
    const rawSegments = bodyPortion.split(/\s*\|\|\s*/);
    // 仅取后面已经出现过 `||` 的前缀分段；末尾仍在吐字的分段留给下一帧或 turn/end 收尾
    const settledSegments = rawSegments.slice(0, -1);
    const completedBubbles = settledSegments.map((seg) => decodeXmlEntities(seg).trim()).filter(Boolean);
    return {
        matched: true,
        tagName,
        isClosed,
        splitMode: 'delimiter',
        sentencePrefix: '',
        completedBubbles,
        throughSeq,
        replyToMessageId,
        stickerId,
        kaomoji,
        attrs,
    };
}
const isStrongEndPunct = (ch) => ch === '。' || ch === '！' || ch === '!' || ch === '？' || ch === '?' || ch === '～' || ch === '~';
const isTrailingDisallowedLead = (ch) => !ch ||
    isStrongEndPunct(ch) ||
    ch === '.' ||
    ch === '…' ||
    ch === '，' ||
    ch === ',' ||
    ch === '、' ||
    ch === '；' ||
    ch === ';' ||
    ch === '：' ||
    ch === ':' ||
    ch === '|' ||
    ch === '”' ||
    ch === '’' ||
    ch === '"' ||
    ch === "'" ||
    ch === ')' ||
    ch === '）' ||
    ch === ']' ||
    ch === '】' ||
    ch === '」' ||
    ch === '』' ||
    ch === '》' ||
    ch === '}';
function readSingleBubble({ allowSentenceSplit, allowClosedShort, allowDeferredAttrs, canStreamReply, guidedWake, }, { bodyPortion, tagName, attrs, isClosed, afterOpen, closeMatch, rawPartialText, throughSeq, replyToMessageId, stickerId, kaomoji, }) {
    if (allowSentenceSplit) {
        const sentenceFirst = extractSafeSentencePrefix(bodyPortion, guidedWake
            ? {
                minFirstChars: 6,
                // Three unambiguous Han characters after a full stop confirm the next sentence.
                minTrailingChars: /。\s*\p{Script=Han}{3}$/u.test(bodyPortion) ? 3 : 4,
                allowClauseSplit: true,
            }
            : undefined);
        if (sentenceFirst) {
            return {
                matched: true,
                tagName,
                isClosed,
                splitMode: 'sentence',
                sentencePrefix: sentenceFirst,
                completedBubbles: [sentenceFirst],
                throughSeq,
                replyToMessageId,
                stickerId,
                kaomoji,
                attrs,
            };
        }
    }
    // 默认仅允许单条纯文字及本地核验过的引用；显式开启 allowDeferredAttrs 时允许携带后置异步动作属性（sticker/kaomoji/affection/poke）先抢发文字首泡，附加动作留给 turn/end 执行。
    if (allowClosedShort &&
        isClosed &&
        throughSeq !== null &&
        throughSeq > 0 &&
        bodyPortion.length <= (guidedWake ? 160 : 64) &&
        bodyPortion.trim()) {
        const trimmedWhole = rawPartialText.trim();
        const isStrictPureClosed = /^<cat-reply\s+seq=(?:"\d+"|'\d+')(?:\s+reply=(?:"-?[1-9]\d*"|'-?[1-9]\d*'))?>[^<>&\x00-\x1f|{}[\]\x60]+<\/cat-reply>$/u.test(trimmedWhole);
        const trailingAfterClose = closeMatch
            ? afterOpen.slice(closeMatch.index + closeMatch[0].length).trim()
            : 'x';
        const attrKeys = Object.keys(attrs);
        const isDeferredAttrClosed = Boolean(allowDeferredAttrs &&
            tagName === 'cat-reply' &&
            trailingAfterClose === '' &&
            attrKeys.length > 0 &&
            attrKeys.every((k) => ALLOWED_DEFERRED_STREAM_ATTRS.has(String(k).toLowerCase())) &&
            (!replyToMessageId || /^-?[1-9]\d*$/.test(replyToMessageId)) &&
            /^[^<>&\x00-\x1f|{}[\]\x60]+$/u.test(bodyPortion));
        if ((isStrictPureClosed || isDeferredAttrClosed) &&
            (!replyToMessageId || canStreamReply?.(replyToMessageId, throughSeq) === true)) {
            return {
                matched: true,
                tagName,
                isClosed,
                splitMode: 'closed',
                sentencePrefix: '',
                completedBubbles: [bodyPortion.trim()],
                throughSeq,
                replyToMessageId,
                stickerId,
                kaomoji,
                attrs,
                deferredActionsPending: Boolean(isDeferredAttrClosed && !isStrictPureClosed),
            };
        }
    }
    return {
        matched: true,
        tagName,
        isClosed,
        splitMode: 'none',
        sentencePrefix: '',
        completedBubbles: [],
        throughSeq,
        replyToMessageId,
        stickerId,
        kaomoji,
        attrs,
    };
}
