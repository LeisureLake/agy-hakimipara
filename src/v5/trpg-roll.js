import { randomInt } from 'node:crypto';
import { rollFateDiceTerm } from '../trpg-dice-pools-and-copy.js';
export function rollSingleDie(sides) {
    return randomInt(1, sides + 1);
}
/**
 * 投掷一次 CoC 7 奖惩骰（b/b1~b5 奖励骰，p/p1~p5 惩罚骰）。
 */
export function rollBonusOrPenaltyDie(kind, count = 1) {
    const cnt = Math.max(1, Math.min(5, Math.round(Number(count) || 1)));
    const units = randomInt(0, 10);
    const tensRolls = [];
    for (let i = 0; i < cnt + 1; i += 1) {
        tensRolls.push(randomInt(0, 10) * 10);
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
 * 解析并投掷一次表达式（不含 `#` 重复前缀）：支持 `d100`, `d`, `3d6+2`, `2d20kh1`, `4d6k3`, `2d20kl1`, `4df`, `b1`, `p2`。
 */
function rollOnceExpression(singleExpr) {
    let clean = String(singleExpr || '')
        .replace(/×/g, '*')
        .replace(/÷/g, '/')
        .replace(/（/g, '(')
        .replace(/）/g, ')')
        .replace(/\s+/g, '')
        .toLowerCase();
    if (!clean)
        throw new Error('骰子表达式不能为空');
    if (clean === 'd')
        clean = '1d100';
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
    let hasDice = false;
    const evalDiceAtom = (body) => {
        const normalizedBody = body === 'd' ? '1d100' : body;
        const fateMatch = /^(\d*)df$/.exec(normalizedBody);
        if (fateMatch) {
            hasDice = true;
            const fCount = fateMatch[1] ? Number(fateMatch[1]) : 4;
            const fRes = rollFateDiceTerm(fCount);
            return { sum: fRes.sum, detail: fRes.detail };
        }
        const dm = /^(\d*)d(\d+)(?:(kh|kl|k)(\d+))?$/.exec(normalizedBody);
        if (!dm) {
            throw new Error(`非法骰子项：${body}`);
        }
        hasDice = true;
        const count = dm[1] ? Number(dm[1]) : 1;
        const sides = Number(dm[2]);
        const keepMode = dm[3] === 'k' ? 'kh' : dm[3] || '';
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
        if (count === 1 && !keepMode) {
            return { sum, detail: String(sum) };
        }
        if (keepMode) {
            return { sum, detail: `[${rolls.join(',')}]取(${kept.join(',')})=${sum}` };
        }
        return { sum, detail: `[${rolls.join('+')}]` };
    };
    if (!/[*/()]/.test(clean)) {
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
        for (let idx = 0; idx < tokens.length; idx += 1) {
            const tok = tokens[idx];
            const sign = tok[0] === '-' ? -1 : 1;
            const body = tok.slice(1);
            const signPrefix = idx === 0 ? (sign < 0 ? '-' : '') : sign < 0 ? ' - ' : ' + ';
            if (/^\d+$/.test(body)) {
                const val = Number(body);
                if (val > 1_000_000)
                    throw new Error('常数过大');
                total += sign * val;
                detailParts.push(`${signPrefix}${val}`);
                continue;
            }
            const rolled = evalDiceAtom(body);
            total += sign * rolled.sum;
            detailParts.push(`${signPrefix}${rolled.detail}`);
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
    return rollCompoundExpression(clean, singleExpr, evalDiceAtom, () => hasDice);
}
// 含乘除或括号（如 CoC 车卡 `3d6*5`、`(2d6+6)*5`）的递归下降求值器
function rollCompoundExpression(clean, singleExpr, evalDiceAtom, hasDice) {
    let pos = 0;
    let atomCount = 0;
    const guardMagnitude = (v) => {
        if (!Number.isFinite(v) || Math.abs(v) > 1_000_000_000) {
            throw new Error('表达式计算结果超出安全范围');
        }
        return v;
    };
    const parsePrimary = () => {
        if (pos >= clean.length)
            throw new Error(`无法解析骰子表达式：${singleExpr}`);
        if (clean[pos] === '(') {
            pos += 1;
            const inner = parseAddSub();
            if (clean[pos] !== ')')
                throw new Error(`骰子表达式括号不匹配：${singleExpr}`);
            pos += 1;
            return { val: inner.val, detail: `(${inner.detail})` };
        }
        const rem = clean.slice(pos);
        const tokM = /^(?:\d*df|\d*d\d+(?:(?:kh|kl|k)\d+)?|d(?=[+\-*/)]|$)|\d+|[^+\-*/()]+)/.exec(rem);
        if (!tokM || !tokM[0])
            throw new Error(`无法解析骰子表达式：${singleExpr}`);
        const tok = tokM[0];
        pos += tok.length;
        atomCount += 1;
        if (atomCount > 16)
            throw new Error('表达式段数过多（最多 16 段）');
        if (/^\d+$/.test(tok)) {
            const val = Number(tok);
            if (val > 1_000_000)
                throw new Error('常数过大');
            return { val, detail: String(val) };
        }
        const rolled = evalDiceAtom(tok);
        return { val: rolled.sum, detail: rolled.detail };
    };
    const parseUnary = () => {
        if (clean[pos] === '+') {
            pos += 1;
            return parseUnary();
        }
        if (clean[pos] === '-') {
            pos += 1;
            const sub = parseUnary();
            return { val: guardMagnitude(-sub.val), detail: `-${sub.detail}` };
        }
        return parsePrimary();
    };
    const parseMulDiv = () => {
        let left = parseUnary();
        while (pos < clean.length && (clean[pos] === '*' || clean[pos] === '/')) {
            const op = clean[pos];
            pos += 1;
            const right = parseUnary();
            if (op === '*') {
                left = { val: guardMagnitude(left.val * right.val), detail: `${left.detail}*${right.detail}` };
            }
            else {
                if (right.val === 0)
                    throw new Error('除数不能为 0');
                left = {
                    val: guardMagnitude(Math.trunc(left.val / right.val)),
                    detail: `${left.detail}/${right.detail}`,
                };
            }
        }
        return left;
    };
    const parseAddSub = () => {
        let left = parseMulDiv();
        while (pos < clean.length && (clean[pos] === '+' || clean[pos] === '-')) {
            const op = clean[pos];
            pos += 1;
            const right = parseMulDiv();
            left =
                op === '+'
                    ? { val: guardMagnitude(left.val + right.val), detail: `${left.detail} + ${right.detail}` }
                    : { val: guardMagnitude(left.val - right.val), detail: `${left.detail} - ${right.detail}` };
        }
        return left;
    };
    const evaluated = parseAddSub();
    if (pos !== clean.length) {
        throw new Error(`无法解析骰子表达式：${singleExpr}`);
    }
    if (!hasDice() && atomCount <= 1) {
        throw new Error(`未包含骰子（例如 1d100 或 3d6*5）：${singleExpr}`);
    }
    return {
        expr: clean,
        total: evaluated.val,
        detail: evaluated.detail,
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
function calcCocDbAndBuild(str, siz) {
    const sum = str + siz;
    if (sum <= 64)
        return { db: '-2', build: -2 };
    if (sum <= 84)
        return { db: '-1', build: -1 };
    if (sum <= 124)
        return { db: '0', build: 0 };
    if (sum <= 164)
        return { db: '+1d4', build: 1 };
    if (sum <= 204)
        return { db: '+1d6', build: 2 };
    return { db: '+2d6', build: 3 };
}
function calcCocMov(str, dex, siz) {
    if (dex < siz && str < siz)
        return 7;
    if (dex > siz && str > siz)
        return 9;
    return 8;
}
export function formatCocAttributeRoll() {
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
export function formatDndArray() {
    const arr = [];
    for (let i = 0; i < 6; i += 1) {
        const r = [rollSingleDie(6), rollSingleDie(6), rollSingleDie(6), rollSingleDie(6)];
        r.sort((a, b) => a - b);
        arr.push(r[1] + r[2] + r[3]);
    }
    return { values: arr, sum: arr.reduce((a, b) => a + b, 0) };
}
