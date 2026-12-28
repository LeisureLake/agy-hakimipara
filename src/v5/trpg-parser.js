// 指令列表按长度降序排列，用于无空格连写时的最长前缀切分
const KNOWN_TRPG_COMMANDS = [
    'shortrest',
    'longrest',
    'namednd',
    'botlist',
    'setcopy',
    'setcoc',
    '法术位',
    'trpg',
    'dice',
    'help',
    'find',
    'team',
    'buff',
    'cast',
    'jrrp',
    'init',
    'coc7',
    'name',
    'draw',
    '长休',
    '短休',
    '施法',
    '查询',
    '词条',
    'coc',
    'dnd',
    'd20',
    'rav',
    'rcv',
    'rah',
    'rch',
    'rab',
    'rap',
    'rcb',
    'rcp',
    'rsr',
    'log',
    'bot',
    'set',
    'ra',
    'rc',
    'rb',
    'rp',
    'rh',
    'rd',
    'sc',
    'st',
    'ti',
    'li',
    'en',
    'ri',
    'nn',
    'pc',
    'sn',
    'ds',
    'ss',
    'ww',
    'dx',
    'r',
];
const CMD_CANONICAL_MAP = Object.freeze({
    rd: 'r',
    coc7: 'coc',
    法术位: 'ss',
    施法: 'cast',
    长休: 'longrest',
    短休: 'shortrest',
    查询: 'find',
    词条: 'find',
});
const ASCII_SKILL_PREFIX_RE = /^(?:str|con|siz|dex|app|int|pow|wis|cha|edu|luck|lck|hp|mp|san|ac|dc|pp|db|build|mov|cm)(?=$|[^a-zA-Z])/i;
/**
 * 词法切分跑团指令与参数，支持无空格连写并严防误伤普通英文单词（如 .com / .readme / .login / .finding / .ssl / .www）。
 */
export function parseTrpgCommandPrefix(body) {
    const lower = body.toLowerCase();
    for (const c of KNOWN_TRPG_COMMANDS) {
        if (!lower.startsWith(c))
            continue;
        const after = body.slice(c.length);
        const canonical = CMD_CANONICAL_MAP[c] || c;
        if (after === '' || /^\s/.test(after)) {
            return { cmd: canonical, rest: c === 'rd' ? `d${after}`.trim() : after.trim() };
        }
        // 中文指令别名允许直接连写任意参数（如 `.查询火球术`、`.施法3`、`.短休1d8`）
        if (/^[^\x00-\x7f]/.test(c)) {
            return { cmd: canonical, rest: after.trim() };
        }
        if (c === 'rd') {
            if (/^(?:\d|#|f\b|[^\x00-\x7f])/i.test(after)) {
                return { cmd: 'r', rest: `d${after}`.trim() };
            }
            continue;
        }
        if (c === 'r') {
            if (/^(?:\d+#|\d*d(?:\d+|f)|d(?:\d|f\b|$|\s|[^\x00-\x7f])|[bp]\d*(?:$|\s|[^\x00-\x7f])|[{&]|[^\x00-\x7f])/i.test(after)) {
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
        if ([
            'ra',
            'rc',
            'rav',
            'rcv',
            'rah',
            'rch',
            'rab',
            'rap',
            'rcb',
            'rcp',
            'en',
            'st',
            'd20',
            'buff',
        ].includes(c)) {
            if (/^(?:[^\x00-\x7f]|\d|[+-:&]|#)/.test(after) || ASCII_SKILL_PREFIX_RE.test(after)) {
                return { cmd: canonical, rest: after.trim() };
            }
            continue;
        }
        if (c === 'ww') {
            if (/^\d+a\d+/i.test(after))
                return { cmd: 'ww', rest: after.trim() };
            continue;
        }
        if (c === 'dx') {
            if (/^\d+c\d+/i.test(after))
                return { cmd: 'dx', rest: after.trim() };
            continue;
        }
        if (c === 'rsr') {
            if (/^\d+(?:\s|$|[^\x00-\x7f])/.test(after))
                return { cmd: 'rsr', rest: after.trim() };
            continue;
        }
        if (c === 'ss' || c === 'cast') {
            if (/^(?:[1-9](?:$|\s|[=:+-\u73af])|[^\x00-\x7f])/.test(after)) {
                return { cmd: canonical, rest: after.trim() };
            }
            continue;
        }
        if (c === 'draw') {
            if (/^(?:\d+#|[^\x00-\x7f])/.test(after)) {
                return { cmd: 'draw', rest: after.trim() };
            }
            continue;
        }
        if ([
            'log',
            'bot',
            'botlist',
            'set',
            'setcopy',
            'pc',
            'sn',
            'ds',
            'find',
            'help',
            'team',
            'longrest',
            'shortrest',
            'namednd',
        ].includes(c)) {
            // 严禁在后接 ASCII 字母时误触 .login / .botnet / .settings / .finding / .helper / .teamwork
            if (/^[^\x00-\x7f]/.test(after)) {
                return { cmd: canonical, rest: after.trim() };
            }
            continue;
        }
        if (c === 'name') {
            if (/^(?:\d|[^\x00-\x7f])/.test(after)) {
                return { cmd: 'name', rest: after.trim() };
            }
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
                return { cmd: canonical, rest: after.trim() };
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
            return { cmd: canonical, rest: after.trim() };
        }
    }
    return null;
}
/**
 * 从命令参数文本与事件 mentions 中提取目标玩家列表，并从参数串中安全剥离 `@昵称` / `[CQ:at,qq=...]` / `@QQ号`。
 */
export function extractMentionsFromRest(restRaw = '', externalMentions = []) {
    let clean = String(restRaw || '');
    const targets = [];
    const pushTarget = (userId, name = '') => {
        const uid = String(userId || '').trim();
        if (!uid || uid.toLowerCase() === 'all')
            return;
        targets.push({ userId: uid, name: String(name || '').trim() });
    };
    clean = clean.replace(/\[CQ:at,qq=(\d+)(?:,name=([^\],]+))?[^\]]*\]/gi, (_m, qq, nm) => {
        pushTarget(qq, nm || '');
        return ' ';
    });
    if (Array.isArray(externalMentions) && externalMentions.length > 0) {
        for (const entry of externalMentions) {
            const em = entry;
            const uid = String(em?.userId ?? em?.qq ?? '').trim();
            const nm = String(em?.name ?? '').trim();
            if (!uid)
                continue;
            if (!targets.some((t) => t.userId === uid && targets.length > externalMentions.length)) {
                pushTarget(uid, nm);
            }
            if (nm) {
                const escaped = nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                clean = clean.replace(new RegExp(`@${escaped}(?=\\s|$)`, 'i'), ' ');
            }
            clean = clean.replace(new RegExp(`@${uid}(?=\\s|$)`), ' ');
        }
    }
    clean = clean.replace(/@(\d{4,20})(?=\s|$)/g, (_m, qq) => {
        if (!targets.some((t) => t.userId === qq))
            pushTarget(qq, '');
        return ' ';
    });
    return {
        cleanedRest: clean.replace(/\s{2,}/g, ' ').trim(),
        targets,
    };
}
export function parseRaCommandArgs(cmd, rest) {
    let s = String(rest || '').trim();
    if (!s)
        return null;
    const isHidden = cmd === 'rah' || cmd === 'rch';
    let bpKind = '';
    let bpCount = 0;
    if (cmd === 'rab' || cmd === 'rcb')
        bpKind = 'b';
    if (cmd === 'rap' || cmd === 'rcp')
        bpKind = 'p';
    let repeat = 1;
    const repM = /^(\d+)\s*#\s*(.+)$/s.exec(s);
    if (repM) {
        repeat = Number(repM[1]);
        if (!Number.isInteger(repeat) || repeat < 1 || repeat > 10) {
            return { error: '重复检定次数必须在 1~10 之间' };
        }
        s = repM[2].trim();
    }
    if (bpKind) {
        const bpNum = /^(\d+)\s*(.+)$/s.exec(s);
        if (bpNum) {
            bpCount = Number(bpNum[1]);
            s = bpNum[2].trim();
        }
        else {
            bpCount = 1;
        }
    }
    else {
        const prefBp = /^([bp])(\d*)(?:\s+|(?=\d|[^\x00-\x7f]))(.+)$/is.exec(s);
        if (prefBp) {
            bpKind = prefBp[1].toLowerCase();
            bpCount = prefBp[2] ? Number(prefBp[2]) : 1;
            s = prefBp[3].trim();
        }
    }
    const commaBpM = /^([^,\s]+),([bp])(\d*)(\s+.*|$)/is.exec(s);
    if (commaBpM && !bpKind) {
        bpKind = commaBpM[2].toLowerCase();
        bpCount = commaBpM[3] ? Number(commaBpM[3]) : 1;
        s = `${commaBpM[1]}${commaBpM[4] || ''}`.trim();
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
    const skillM = /^([^\d\s+=,-]+)(?:\s*([+-]\d+))?(?:\s*(\d+))?(?:\s*(.+))?$/s.exec(s);
    if (!skillM)
        return null;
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
