export function createTextChecks() {
    function isCjkLikeChar(ch) {
        if (!ch)
            return false;
        const code = ch.codePointAt(0);
        return ((code >= 0x4e00 && code <= 0x9fff) ||
            (code >= 0x3400 && code <= 0x4dbf) ||
            (code >= 0xf900 && code <= 0xfaff) ||
            (code >= 0x3000 && code <= 0x303f));
    }
    function convertExampleSpacesToComma(line) {
        const chars = Array.from(String(line ?? ''));
        const NO_REPLACE = new Set(['/', '\\', '(', ')', '[', ']', '{', '}', '"', "'", '<', '>', '|', '&', '=', ':', ';', ',', '.', '。', '，', '、']);
        let out = '';
        for (let i = 0; i < chars.length; i++) {
            const ch = chars[i];
            if (ch === ' ' || ch === '\t') {
                const prev = chars[i - 1];
                const next = chars[i + 1];
                const prevCjk = !!prev && isCjkLikeChar(prev);
                const nextCjk = !!next && isCjkLikeChar(next);
                const prevBlocked = !!prev && NO_REPLACE.has(prev);
                const nextBlocked = !!next && NO_REPLACE.has(next);
                if ((prevCjk || nextCjk) && !prevBlocked && !nextBlocked) {
                    out += '，';
                    continue;
                }
            }
            out += ch;
        }
        return out;
    }
    function findCjkSpaceWarning(messages) {
        const bad = [];
        for (let i = 0; i < (messages || []).length; i++) {
            const chars = Array.from(String(messages[i] ?? ''));
            for (let j = 0; j < chars.length; j++) {
                const ch = chars[j];
                if (ch !== ' ' && ch !== '\t')
                    continue;
                const prev = chars[j - 1];
                const next = chars[j + 1];
                if (prev && next && isCjkLikeChar(prev) && isCjkLikeChar(next)) {
                    bad.push(i + 1);
                    break;
                }
            }
        }
        if (!bad.length)
            return null;
        const list = [...new Set(bad)];
        const label = list.length === 1 ? `第 ${list[0]} 条` : `第 ${list.join('、')} 条`;
        return `${label}消息内部有中文空格，真人一般不这么打；可删掉空格用标点，或拆成数组多条。`;
    }
    function findSplitBoundaryWarning(messages) {
        if (!Array.isArray(messages) || messages.length <= 1)
            return null;
        const INCOMPLETE_TAIL_RE = /(?:的|了|吗|呢|吧|啊|呀|嘛|是|在|把|被|让|给|从|对|向|和|与|或|而|但|然|就|都|还|又|也|很|太|最|更|不|没|有|这|那|哪|啥|什么|怎么|为什么|因为|所以|但是|然后|我|你|他|她|它)$/;
        const COMPLETE_SHORT = new Set([
            '好的',
            '行了',
            '算了',
            '知道了',
            '可以了',
            '没事了',
            '走了',
            '睡了',
            '来了',
            '懂了',
            '明白了',
            '抱歉',
            '没事',
            '好吧',
            '行吧',
            '算了吧',
            '好',
            '行',
            '嗯',
            '哦',
        ]);
        const bad = [];
        for (let i = 0; i < messages.length - 1; i++) {
            const prev = String(messages[i] ?? '').trim();
            const next = String(messages[i + 1] ?? '').trim();
            if (!prev || !next || COMPLETE_SHORT.has(prev))
                continue;
            const nextStartsCjk = isCjkLikeChar(Array.from(next)[0]);
            const nonTerminalPunct = /[,，、；;:：]$/.test(prev);
            const incompleteTail = nextStartsCjk && prev.length >= 3 && INCOMPLETE_TAIL_RE.test(prev);
            if (nonTerminalPunct || incompleteTail) {
                bad.push(`${i + 1}、${i + 2}`);
            }
        }
        if (!bad.length)
            return null;
        return `第 ${bad.join('，')} 条之间像是把同一句话拆开了；如果两条拼起来才完整，请合并成一条，或把断点移到完整句子的边界。`;
    }
    return { isCjkLikeChar, convertExampleSpacesToComma, findCjkSpaceWarning, findSplitBoundaryWarning };
}
