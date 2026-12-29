import { rollSingleDie, rollBonusOrPenaltyDie } from './trpg-roll.js';
import { extractMentionsFromRest } from './trpg-parser.js';
import { decorateTrpgReplyWithCopy } from '../trpg-dice-pools-and-copy.js';
import { normalizeAttrName } from '../trpg/store-and-sheets.js';
const DND_ABILITY_KEYS = new Set(['str', 'dex', 'con', 'int', 'wis', 'cha', 'pow', 'app']);
const DND_SKILL_TO_ABILITY = Object.freeze({
    运动: 'str',
    体操: 'dex',
    隐匿: 'dex',
    潜行: 'dex',
    巧手: 'dex',
    妙手: 'dex',
    奥秘: 'int',
    历史: 'int',
    调查: 'int',
    自然: 'int',
    宗教: 'int',
    驯兽: 'wis',
    洞悉: 'wis',
    心理学: 'wis',
    医药: 'wis',
    医学: 'wis',
    察觉: 'wis',
    侦查: 'wis',
    求生: 'wis',
    生存: 'wis',
    欺瞒: 'cha',
    话术: 'cha',
    威吓: 'cha',
    恐吓: 'cha',
    表演: 'cha',
    游说: 'cha',
    说服: 'cha',
});
const COC_TIER_RANK = Object.freeze({
    crit_success: 5,
    extreme: 4,
    hard: 3,
    regular: 2,
    fail: 0,
    fumble: -1,
});
/**
 * 归一化房规 ID（支持 0~4 / strict / coc7 / dnd5e）。
 */
export function resolveCoc7RuleId(ruleSet = 'coc7') {
    const raw = String(ruleSet || 'coc7')
        .trim()
        .toLowerCase();
    if (raw === 'dnd' || raw === 'dnd5e' || raw === '20' || raw === 'd20')
        return 'dnd5e';
    if (raw === '0' || raw === 'strict' || raw === 'coc7-0' || raw === 'coc7-strict')
        return 'coc7-strict';
    if (raw === '1' ||
        raw === 'coc7-1' ||
        raw === 'coc7' ||
        raw === 'coc' ||
        raw === '100' ||
        raw === 'default')
        return 'coc7';
    if (raw === '2' || raw === 'coc7-2')
        return 'coc7-2';
    if (raw === '3' || raw === 'coc7-3')
        return 'coc7-3';
    if (raw === '4' || raw === 'coc7-4')
        return 'coc7-4';
    return 'coc7';
}
/**
 * CoC 7 版成功率判定（含通用规则与 0~4 房规）。
 */
export function judgeCoc7(roll, target, ruleSet = 'coc7') {
    const r = Number(roll);
    const t = Math.max(0, Math.min(999, Math.round(Number(target) || 0)));
    const rule = resolveCoc7RuleId(ruleSet);
    let isCritSuccess = false;
    if (rule === 'coc7-strict' || rule === 'coc7-4') {
        isCritSuccess = r === 1;
    }
    else if (rule === 'coc7-3') {
        isCritSuccess = r >= 1 && r <= 5;
    }
    else {
        isCritSuccess = r === 1 || (r <= 5 && t >= 5 && r <= t);
    }
    if (isCritSuccess) {
        return { tier: 'crit_success', label: '🌟 大成功', success: true, isCrit: true };
    }
    let isFumble = false;
    if (rule === 'coc7-2' || rule === 'coc7-3' || rule === 'coc7-4') {
        isFumble = r >= 96;
    }
    else {
        isFumble = r === 100 || (t < 50 && r >= 96);
    }
    if (isFumble) {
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
export function formatEffectiveJudge(rolled, rawTarget, difficulty, ruleSet) {
    let effectiveTarget = rawTarget;
    let targetLabel = `${rawTarget}`;
    if (difficulty === '困难') {
        effectiveTarget = Math.floor(rawTarget / 2);
        targetLabel = `${effectiveTarget}(困难,原${rawTarget})`;
    }
    else if (difficulty === '极难') {
        effectiveTarget = Math.floor(rawTarget / 5);
        targetLabel = `${effectiveTarget}(极难,原${rawTarget})`;
    }
    const j = judgeCoc7(rolled, effectiveTarget, ruleSet);
    return { j, effectiveTarget, targetLabel };
}
function parseSingleOpposedSkillSpec(tokenRaw) {
    let s = String(tokenRaw || '').trim();
    if (!s)
        return null;
    let bpKind = '';
    let bpCount = 0;
    const commaBp = /,([bp])(\d*)$/i.exec(s);
    if (commaBp) {
        bpKind = commaBp[1].toLowerCase();
        bpCount = commaBp[2] ? Number(commaBp[2]) : 1;
        s = s.slice(0, commaBp.index).trim();
    }
    else {
        const leadBp = /^([bp])(\d*)(?=\d|[^\x00-\x7f])/i.exec(s);
        if (leadBp) {
            bpKind = leadBp[1].toLowerCase();
            bpCount = leadBp[2] ? Number(leadBp[2]) : 1;
            s = s.slice(leadBp[0].length).trim();
        }
    }
    if (bpKind && (!Number.isInteger(bpCount) || bpCount < 1 || bpCount > 5)) {
        return { error: '对抗检定奖惩骰数量需在 1~5 之间' };
    }
    let difficulty = '';
    const diffM = /^(困难|极难|常规|普通)(.+)$/.exec(s);
    if (diffM) {
        difficulty = diffM[1];
        s = diffM[2].trim();
    }
    const m = /^([^\d\s+=,-]+)(?:([+-]\d+))?(?:(\d+))?$/.exec(s);
    if (!m)
        return null;
    return {
        skillRaw: m[1].trim(),
        modDelta: m[2] ? Number(m[2]) : 0,
        explicitTarget: m[3] !== undefined ? Number(m[3]) : null,
        difficulty,
        bpKind,
        bpCount,
    };
}
function rollOneOpposedSide({ actor, spec, sessionKey, store, ruleSet, }) {
    const sheet = actor.userId ? store?.getSheet?.(sessionKey, actor.userId) : null;
    const displayName = String(sheet?.customName || sheet?.name || actor.name || actor.userId || '调查员').trim();
    const normSkill = normalizeAttrName(spec.skillRaw);
    const baseVal = spec.explicitTarget !== null
        ? spec.explicitTarget
        : Number(sheet?.attrs?.[normSkill] ?? sheet?.attrs?.[spec.skillRaw]);
    if (!Number.isFinite(baseVal) || baseVal <= 0) {
        return {
            error: `未找到「${displayName}」的「${spec.skillRaw}」数值（可先录卡或写如 ${spec.skillRaw}60）`,
        };
    }
    const buffBonus = Number(sheet?.buffs?.[normSkill] || 0);
    const totalDelta = spec.modDelta + buffBonus;
    const rawTarget = Math.max(1, baseVal + totalDelta);
    let rolled;
    let bpText = '';
    if (spec.bpKind) {
        const bp = rollBonusOrPenaltyDie(spec.bpKind, spec.bpCount);
        rolled = bp.total;
        bpText = `[${bp.detail}] `;
    }
    else {
        rolled = rollSingleDie(100);
    }
    const { j, effectiveTarget, targetLabel } = formatEffectiveJudge(rolled, rawTarget, spec.difficulty, ruleSet);
    const modDesc = totalDelta ? `(${baseVal}${totalDelta > 0 ? `+${totalDelta}` : totalDelta})` : '';
    return {
        displayName,
        skillRaw: spec.skillRaw,
        rolled,
        bpText,
        rawTarget,
        effectiveTarget,
        targetLabel,
        modDesc,
        j,
        rank: COC_TIER_RANK[j.tier] ?? 0,
    };
}
export function resolveOpposedOutcome(sideA, sideB) {
    if (sideA.rank <= 0 && sideB.rank <= 0) {
        if (sideA.rank !== sideB.rank) {
            const worse = sideA.rank < sideB.rank ? sideA.displayName : sideB.displayName;
            return { winner: null, summary: `双方均未成功（${worse} 触发大失败）！` };
        }
        return { winner: null, summary: '双方均未成功（平局）！' };
    }
    if (sideA.rank !== sideB.rank) {
        const win = sideA.rank > sideB.rank ? sideA : sideB;
        return { winner: win, summary: `🏆 ${win.displayName} 胜出！（成功等级更高）` };
    }
    if (sideA.rawTarget !== sideB.rawTarget) {
        const win = sideA.rawTarget > sideB.rawTarget ? sideA : sideB;
        return {
            winner: win,
            summary: `🏆 ${win.displayName} 胜出！（同等级下技能值 ${win.rawTarget} 更高）`,
        };
    }
    if (sideA.rolled !== sideB.rolled) {
        const win = sideA.rolled < sideB.rolled ? sideA : sideB;
        return { winner: win, summary: `🏆 ${win.displayName} 险胜！（同等级同技能下出目更优）` };
    }
    return { winner: null, summary: '🤝 旗鼓相当，完全平局！' };
}
export function handleDnd5eSkillCheck({ rest, who, sheet, isHidden = false, copyOpts = null, }) {
    let s = String(rest || '').trim();
    if (!s) {
        return {
            handled: true,
            publicReply: '⚠️ 用法：.rc [优势|劣势] <属性或技能>[+-修正] [DC目标]，例如 .rc 力量、.rc 优势 运动+2 DC15',
            critEvent: null,
        };
    }
    let repeat = 1;
    const repM = /^(\d+)\s*#\s*(.+)$/s.exec(s);
    if (repM) {
        repeat = Number(repM[1]);
        if (!Number.isInteger(repeat) || repeat < 1 || repeat > 10) {
            return { handled: true, publicReply: '⚠️ 重复检定次数需在 1~10 之间', critEvent: null };
        }
        s = repM[2].trim();
    }
    let advMode = '';
    const advM = /^(优势|劣势|adv|dis)(?:\s+|(?=[^\x00-\x7f]))(.+)$/is.exec(s);
    if (advM) {
        const tok = advM[1].toLowerCase();
        advMode = tok === '优势' || tok === 'adv' ? 'adv' : 'dis';
        s = advM[2].trim();
    }
    let dcTarget = null;
    const dcM = /\s+(?:dc\s*)?(\d+)$/i.exec(s);
    if (dcM) {
        dcTarget = Number(dcM[1]);
        s = s.slice(0, dcM.index).trim();
    }
    const exprM = /^([^\d\s+=-]+)?\s*([+-]\d+)?$/s.exec(s);
    if (!exprM || (!exprM[1] && !exprM[2])) {
        return {
            handled: true,
            publicReply: '⚠️ 无法解析 D&D 5e 检定参数，示例：.rc 敏捷、.rc 优势 察觉+3 DC15',
            critEvent: null,
        };
    }
    const skillRaw = (exprM[1] || 'd20').trim();
    const extraMod = exprM[2] ? Number(exprM[2]) : 0;
    const normSkill = normalizeAttrName(skillRaw);
    const attrs = sheet?.attrs || {};
    const buffMod = Number(sheet?.buffs?.[normSkill] || 0);
    let sheetBonus = 0;
    let bonusNote = '';
    const value = attrs[normSkill];
    const abKey = DND_SKILL_TO_ABILITY[normSkill];
    if (value !== undefined) {
        const rawVal = Number(value);
        if (DND_ABILITY_KEYS.has(normSkill) && rawVal >= 1 && rawVal <= 30) {
            sheetBonus = Math.floor((rawVal - 10) / 2);
            bonusNote = `(属性${rawVal}调整${sheetBonus >= 0 ? `+${sheetBonus}` : sheetBonus})`;
        }
        else {
            sheetBonus = rawVal;
        }
    }
    else if (abKey && attrs[abKey] !== undefined) {
        const abVal = Number(attrs[abKey]);
        sheetBonus = Math.floor((abVal - 10) / 2);
        bonusNote = `(${abKey.toUpperCase()}${abVal}调整)`;
    }
    if (buffMod !== 0) {
        bonusNote += `[BUFF${buffMod > 0 ? `+${buffMod}` : buffMod}]`;
    }
    const totalMod = sheetBonus + extraMod + buffMod;
    const modStr = totalMod === 0 ? '' : totalMod > 0 ? ` + ${totalMod}` : ` - ${Math.abs(totalMod)}`;
    const lines = [];
    let critEvent = null;
    let copySlot = '';
    const rollChecks = () => {
        for (let i = 0; i < repeat; i += 1) {
            const d1 = rollSingleDie(20);
            const d2 = advMode ? rollSingleDie(20) : d1;
            const nat = advMode === 'adv' ? Math.max(d1, d2) : advMode === 'dis' ? Math.min(d1, d2) : d1;
            const finalTotal = nat + totalMod;
            const diceDesc = advMode
                ? `2d20${advMode === 'adv' ? '优势' : '劣势'}[${d1},${d2}]→${nat}`
                : `1d20(${nat})`;
            const natTag = nat === 20 ? ' 🌟自然20！' : nat === 1 ? ' 💀自然1！' : '';
            const passed = nat === 20 || (nat !== 1 && (dcTarget === null || finalTotal >= dcTarget));
            const dcTag = dcTarget !== null ? ` / DC${dcTarget} → ${passed ? '✅成功' : '❌失败'}` : '';
            lines.push(`${diceDesc}${modStr}${bonusNote} = ${finalTotal}${natTag}${dcTag}`);
            if (nat === 20)
                copySlot = 'crit_success';
            else if (nat === 1)
                copySlot = 'fumble';
            else if (dcTarget !== null && !copySlot)
                copySlot = passed ? 'regular' : 'fail';
            if ((nat === 20 || nat === 1) && !critEvent) {
                critEvent = {
                    type: 'dnd_check',
                    skill: skillRaw,
                    roll: nat,
                    total: finalTotal,
                    label: nat === 20 ? '🌟 自然20' : '💀 自然1',
                    who,
                };
            }
        }
    };
    rollChecks();
    const body = repeat === 1 ? lines[0] : '\n' + lines.map((l, i) => `#${i + 1}: ${l}`).join('\n');
    if (isHidden) {
        return {
            handled: true,
            publicReply: `🤫 ${who} 进行了 D&D「${skillRaw}」暗检定，结果已私聊发送。`,
            privateReply: `🤫 ${who} 的 D&D「${skillRaw}」暗检定：${body}`,
            critEvent: null,
        };
    }
    const baseReply = `⚔️ ${who} 进行 D&D「${skillRaw}」检定：${body}`;
    return {
        handled: true,
        publicReply: copyOpts && copySlot ? decorateTrpgReplyWithCopy(baseReply, copySlot, copyOpts) : baseReply,
        critEvent,
    };
}
export function handleOpposedCheck({ rawRest, mentions, uid, who, cmd, activeRuleSet, sessionKey, store, }) {
    const { cleanedRest, targets } = extractMentionsFromRest(rawRest, mentions);
    const tokens = cleanedRest.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
        return {
            handled: true,
            publicReply: '⚠️ 用法：.rav <技能1> [技能2] @对手（或 @玩家A @玩家B），例如 .rav 斗殴 @阿良、.rav 潜行,b 侦查 @阿良',
            critEvent: null,
        };
    }
    const spec1 = parseSingleOpposedSkillSpec(tokens[0]);
    const spec2 = tokens[1] ? parseSingleOpposedSkillSpec(tokens[1]) : null;
    if (!spec1 || spec1.error !== undefined || spec2?.error !== undefined || (tokens[1] && !spec2)) {
        const errMsg = spec1?.error ||
            spec2?.error ||
            '无法解析对抗技能表达式（示例：.rav 侦查+10 @对手 或 .rav 潜行,b 侦查 @对手）';
        return { handled: true, publicReply: `⚠️ ${errMsg}`, critEvent: null };
    }
    let actorA;
    let actorB;
    if (targets.length >= 2) {
        actorA = targets[0];
        actorB = targets[1];
    }
    else if (targets.length === 1) {
        actorA = { userId: uid, name: who };
        actorB = targets[0];
    }
    else if (spec2 && spec2.explicitTarget !== null) {
        actorA = { userId: uid, name: who };
        actorB = { userId: '', name: '对手' };
    }
    else {
        return {
            handled: true,
            publicReply: '⚠️ 对抗检定请 @ 一位对手（如 .rav 斗殴 @阿良），或直接写出双方数值（如 .rav 斗殴65 闪避50）。',
            critEvent: null,
        };
    }
    const ruleForOpposed = cmd === 'rcv' ? 'coc7-strict' : activeRuleSet === 'dnd5e' ? 'coc7' : activeRuleSet;
    const sideA = rollOneOpposedSide({
        actor: actorA,
        spec: spec1,
        sessionKey,
        store,
        ruleSet: ruleForOpposed,
    });
    if (sideA.error !== undefined)
        return { handled: true, publicReply: `⚠️ ${sideA.error}`, critEvent: null };
    const sideB = rollOneOpposedSide({
        actor: actorB,
        spec: spec2 || spec1,
        sessionKey,
        store,
        ruleSet: ruleForOpposed,
    });
    if (sideB.error !== undefined)
        return { handled: true, publicReply: `⚠️ ${sideB.error}`, critEvent: null };
    const outcome = resolveOpposedOutcome(sideA, sideB);
    let critEvent = null;
    if (sideA.j.isCrit) {
        critEvent = {
            type: 'coc_opposed',
            skill: sideA.skillRaw,
            roll: sideA.rolled,
            target: sideA.rawTarget,
            label: sideA.j.label,
            who: sideA.displayName,
        };
    }
    else if (sideB.j.isCrit) {
        critEvent = {
            type: 'coc_opposed',
            skill: sideB.skillRaw,
            roll: sideB.rolled,
            target: sideB.rawTarget,
            label: sideB.j.label,
            who: sideB.displayName,
        };
    }
    return {
        handled: true,
        publicReply: [
            `⚔️ 对抗检定（${cmd === 'rcv' ? '规则书严格' : resolveCoc7RuleId(ruleForOpposed)}）：`,
            `• ${sideA.displayName}「${sideA.skillRaw}」：${sideA.bpText}1d100=${sideA.rolled} / ${sideA.targetLabel}${sideA.modDesc} → ${sideA.j.label}`,
            `• ${sideB.displayName}「${sideB.skillRaw}」：${sideB.bpText}1d100=${sideB.rolled} / ${sideB.targetLabel}${sideA.modDesc ? '' : ''}${sideB.modDesc} → ${sideB.j.label}`,
            `👉 ${outcome.summary}`,
        ].join('\n'),
        critEvent,
    };
}
