import { rollDiceExpression, rollSingleDie, rollBonusOrPenaltyDie, formatCocAttributeRoll, formatDndArray, } from './trpg-roll.js';
import { parseRaCommandArgs } from './trpg-parser.js';
import { createHash, randomInt } from 'node:crypto';
import { decorateTrpgReplyWithCopy, handleBuffCommand, handleRestCommand, handleSpellSlotsCommand, resolveRollExprWithSheet, } from '../trpg-dice-pools-and-copy.js';
import { normalizeAttrName } from '../trpg/store-and-sheets.js';
import { judgeCoc7, formatEffectiveJudge, handleDnd5eSkillCheck } from './trpg-checks.js';
import { handleSheetUpdate } from './trpg-characters.js';
const TI_SYMPTOMS = Object.freeze([
    '失忆：调查员回想不起离开安全地点后的任何事件，只记得自己身处此刻（持续 1d10 轮）',
    '假性残疾：调查员陷入心理性失明、失聪或某条肢体失去知觉（持续 1d10 轮）',
    '暴力倾向：陷入红眼狂暴状态，对周围所有人（无论敌友）无差别发起攻击（持续 1d10 轮）',
    '偏执：调查员对所有人充满猜忌，坚信周围正有人密谋加害自己（持续 1d10 轮）',
    '人际依赖：对某位在场角色或关键物品产生病态依恋，不愿离开其半步（持续 1d10 轮）',
    '昏厥：调查员当场昏厥倒地，失去意识直至清醒（持续 1d10 轮）',
    '逃避行为：强烈恐慌驱使调查员不顾一切逃离当前位置（持续 1d10 轮）',
    '歇斯底里：失控大笑、痛哭或尖叫胡言乱语，无法正常沟通（持续 1d10 轮）',
    '恐惧症：陷入特定恐惧发作（如黑暗/幽闭/血液/尖锐物等）并本能躲避（持续 1d10 轮）',
    '躁狂症：陷入强迫性亢奋行为（如反复计数/擦拭/大声念诵）难以自控（持续 1d10 轮）',
]);
const LI_SYMPTOMS = Object.freeze([
    '失忆：醒来后身处陌生之处，完全忘记了近一段时间里自己的身份与经历（持续 1d10 小时）',
    '被窃：清醒后发现身上贵重物品遗失，但毫无被盗过程记忆（持续 1d10 小时）',
    '遍体鳞伤：HP 降至一半或满身淤痕，却无法回忆伤势从何而来（持续 1d10 小时）',
    '暴力倾向：醒来时身边物品狼藉甚至有人受伤，手中握着凶器却无印象（持续 1d10 小时）',
    '极端信念：对某一事物或执念产生极端狂热或虚无偏执的信仰（持续 1d10 小时）',
    '重要之人：不顾当前危险一心试图寻找或保护心目中的重要之人（持续 1d10 小时）',
    '被收容：在警局拘留室、精神病院或病房的约束床上醒来，记忆支离破碎（持续 1d10 小时）',
    '逃避现实：发现自己已经身处远离案发现场的车站、旅馆或公路上（持续 1d10 小时）',
    '恐惧症：留下强烈的恐惧症后遗症，遇到相关刺激即极度失态（持续 1d10 小时）',
    '躁狂症：留下明显的强迫性躁狂表现，伴随短暂的失控期（持续 1d10 小时）',
]);
export function handleEffects({ cmd, rest, sessionKey, effUid, effWho, proxyTag, store, sheetForWho, }) {
    // ── D&D 5e .buff / .ss (.法术位) / .cast (.施法) / .longrest (.长休) / .shortrest (.短休)
    if (cmd === 'buff') {
        const resBuff = handleBuffCommand({
            rest,
            sessionKey,
            effUid,
            effWho,
            proxyTag,
            store,
            normalizeAttrName,
        });
        const groupCardUpdate = store?.buildGroupCardUpdate?.(sessionKey, effUid, effWho);
        return { ...resBuff, ...(groupCardUpdate ? { groupCardUpdate } : {}) };
    }
    if (cmd === 'ss' || cmd === 'cast') {
        return handleSpellSlotsCommand({ cmd, rest, sessionKey, effUid, effWho, proxyTag, store });
    }
    if (cmd === 'longrest' || cmd === 'shortrest') {
        return handleRestCommand({
            cmd,
            rest,
            sessionKey,
            effUid,
            effWho,
            proxyTag,
            store,
            rollDiceExpression,
        });
    }
    if (cmd === 'ti' || cmd === 'li') {
        const table = cmd === 'ti' ? TI_SYMPTOMS : LI_SYMPTOMS;
        const rollIdx = randomInt(0, table.length);
        const dur = rollSingleDie(10);
        const title = cmd === 'ti' ? '🌀 即时疯狂发作 (TI)' : '🌀 总结性疯狂症状 (LI)';
        const unit = cmd === 'ti' ? '轮' : '小时';
        const symptom = table[rollIdx].replace('1d10', `${dur}`);
        return {
            handled: true,
            publicReply: `${title} [${effWho}]（条目 #${rollIdx + 1}，随机持续 ${dur} ${unit}）：\n${symptom}`,
            critEvent: null,
        };
    }
    if (cmd === 'en') {
        const enM = /^([^\d\s]+)(?:\s*(\d+))?/.exec(rest);
        if (!enM) {
            return {
                handled: true,
                publicReply: '⚠️ 用法：.en <技能名> [当前值]，例如 .en侦查 或 .en 图书馆 50',
                critEvent: null,
            };
        }
        const skillRaw = enM[1].trim();
        const normSkill = normalizeAttrName(skillRaw);
        const curVal = enM[2] !== undefined
            ? Number(enM[2])
            : Number(sheetForWho?.attrs?.[normSkill] ?? sheetForWho?.attrs?.[skillRaw]);
        if (!Number.isFinite(curVal) || curVal < 0) {
            return {
                handled: true,
                publicReply: `⚠️ 未找到「${skillRaw}」的数值，请先用 .st ${skillRaw}50 录卡，或直接写 .en ${skillRaw} 50`,
                critEvent: null,
            };
        }
        const rolled = rollSingleDie(100);
        const succeeded = rolled > curVal || rolled > 95;
        if (!succeeded) {
            return {
                handled: true,
                publicReply: `📘 ${proxyTag}${effWho} 进行「${skillRaw}」成长检定：1d100=${rolled} / 当前 ${curVal} → ❌ 未能成功成长（需 > ${curVal} 或 ≥ 96）`,
                critEvent: null,
            };
        }
        const gain = rollSingleDie(10);
        const nextVal = curVal + gain;
        let persistedNote = '';
        let groupCardUpdate = null;
        if (store?.setAttrs && sheetForWho) {
            store.setAttrs(sessionKey, effUid, { [normSkill]: nextVal }, { name: effWho });
            persistedNote = '（已自动写入人物卡）';
            groupCardUpdate = store?.buildGroupCardUpdate?.(sessionKey, effUid, effWho);
        }
        return {
            handled: true,
            publicReply: `📘 ${proxyTag}${effWho} 进行「${skillRaw}」成长检定：1d100=${rolled} / 当前 ${curVal} → 🌟 成长成功！+1d10(${gain})，${curVal} → ${nextVal}${persistedNote}`,
            critEvent: null,
            groupCardUpdate,
        };
    }
    return undefined;
}
export function handleInitiativeAndStats({ cmd, now, uid, who, copyOpts, rest, store, sessionKey, effUid, effWho, proxyTag, activeRuleSet, sheetForWho, }) {
    if (cmd === 'jrrp') {
        const dayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        const digest = createHash('sha256').update(`${dayStr}:${uid}`).digest();
        const score = (digest.readUInt32BE(0) % 100) + 1;
        const comment = score >= 95
            ? '天选大成功体质！'
            : score >= 80
                ? '运势很旺，适合大胆过检定～'
                : score >= 50
                    ? '平平稳稳的一天。'
                    : score >= 20
                        ? '小心大失败，建议多带点幸运。'
                        : '建议今天先别过重要理智检定…';
        const baseJrrp = `🍀 ${who} 今天的人品值是：${score}/100（${comment}）`;
        const slotKey = score >= 80 ? 'jrrp_high' : score <= 25 ? 'jrrp_low' : '';
        return {
            handled: true,
            publicReply: slotKey ? decorateTrpgReplyWithCopy(baseJrrp, slotKey, copyOpts) : baseJrrp,
            critEvent: score === 100 || score === 1 ? { type: 'jrrp', who, result: score } : null,
        };
    }
    const rollCount = () => Math.min(5, Math.max(1, Number(rest) || 1));
    if (cmd === 'coc') {
        const count = rollCount();
        const lines = [`📜 ${who} 的 CoC 7 调查员属性车卡：`];
        for (let i = 0; i < count; i += 1) {
            const c = formatCocAttributeRoll();
            const a = c.attrs;
            lines.push(`#${i + 1} 力量:${a.str} 体质:${a.con} 体型:${a.siz} 敏捷:${a.dex} 外貌:${a.app} 智力:${a.int} 意志:${a.pow} 教育:${a.edu} 幸运:${a.luck} | HP:${a.hp} MP:${a.mp} SAN:${a.san} DB:${a.db} 体格:${a.build} MOV:${a.mov}（不含运:${c.total} / 含运:${c.totalWithLuck}）`);
        }
        return { handled: true, publicReply: lines.join('\n'), critEvent: null };
    }
    if (cmd === 'dnd') {
        const count = rollCount();
        const lines = [`⚔️ ${who} 的 D&D 5e 属性车卡（4d6k3）：`];
        for (let i = 0; i < count; i += 1) {
            const d = formatDndArray();
            lines.push(`#${i + 1} [${d.values.join(', ')}]（总和: ${d.sum}）`);
        }
        return { handled: true, publicReply: lines.join('\n'), critEvent: null };
    }
    if (cmd === 'st') {
        return handleSheetUpdate({ rest, store, sessionKey, effUid, effWho, proxyTag });
    }
    if (cmd === 'ri' || cmd === 'init') {
        if (rest.toLowerCase() === 'clr' || rest.toLowerCase() === 'clear') {
            store?.clearInitiative?.(sessionKey);
            return { handled: true, publicReply: '⚔️ 已清空当前先攻顺序表。', critEvent: null };
        }
        if (/^(?:next|n|ed|end|下一位|结束回合)$/i.test(rest)) {
            const adv = store?.advanceInitiative?.(sessionKey);
            if (!adv) {
                return {
                    handled: true,
                    publicReply: '⚔️ 当前先攻表为空，请先使用 .ri [加值] 投掷先攻。',
                    critEvent: null,
                };
            }
            const nextHint = adv.next ? `（下一顺位：${adv.next.name}）` : '';
            return {
                handled: true,
                publicReply: `⚔️【战斗轮推进 · 第 ${adv.round} 轮】当前轮到 👉 ${adv.current.name} (先攻 ${adv.current.score}) 行动！${nextHint}`,
                critEvent: null,
            };
        }
        if (cmd === 'init' && !rest) {
            const list = store?.listInitiative?.(sessionKey) || [];
            if (!list.length)
                return {
                    handled: true,
                    publicReply: '⚔️ 当前先攻表为空，使用 .ri [加值] 加入。',
                    critEvent: null,
                };
            const cursor = store?.getInitiativeCursor?.(sessionKey);
            const rows = list.map((it, idx) => {
                const activeMark = cursor && cursor.index === idx ? `👉 ` : '   ';
                const suffix = cursor && cursor.index === idx ? ` [当前行动 · 第 ${cursor.round} 轮]` : '';
                return `${activeMark}${idx + 1}. ${it.name} (${it.score})${suffix}`;
            });
            return {
                handled: true,
                publicReply: `⚔️ 当前先攻顺序（发 .init next 推进回合）：\n${rows.join('\n')}`,
                critEvent: null,
            };
        }
        let mod = 0;
        let actor = effWho;
        const riMatch = /^([+-]?\d+)\s*(.+)?$/.exec(rest);
        if (riMatch) {
            mod = Number(riMatch[1]) || 0;
            if (riMatch[2])
                actor = riMatch[2].trim();
        }
        else if (rest) {
            actor = rest;
        }
        const d20 = rollSingleDie(20);
        const total = d20 + mod;
        const list = store?.setInitiative?.(sessionKey, actor, total) || [{ name: actor, score: total }];
        const rows = list.map((it, idx) => `${idx + 1}. ${it.name} (${it.score})`);
        return {
            handled: true,
            publicReply: `⚔️ ${actor} 先攻投掷：1d20(${d20})${mod ? (mod > 0 ? `+${mod}` : mod) : ''} = ${total}\n📋 先攻顺位：${rows.join(' → ')}`,
            critEvent: null,
        };
    }
    if (cmd === 'd20' || (activeRuleSet === 'dnd5e' && ['ra', 'rc', 'rah', 'rch'].includes(cmd))) {
        return handleDnd5eSkillCheck({
            rest,
            who: `${proxyTag}${effWho}`,
            sheet: sheetForWho,
            isHidden: cmd === 'rah' || cmd === 'rch',
            copyOpts,
        });
    }
    return undefined;
}
export function handleSkillCheck({ cmd, rest, sheetForWho, proxyTarget, effWho, activeRuleSet, proxyTag, copyOpts, }) {
    if (['ra', 'rc', 'rah', 'rch', 'rab', 'rap', 'rcb', 'rcp'].includes(cmd)) {
        const parsedRa = parseRaCommandArgs(cmd, rest);
        if (!parsedRa) {
            return {
                handled: true,
                publicReply: '⚠️ 用法：.ra <技能名>[目标数值] [@代骰目标]，例如 .ra力量60、.ra侦查、.rab侦查、.ra侦查 @群友',
                critEvent: null,
            };
        }
        if (parsedRa.error !== undefined) {
            return { handled: true, publicReply: `⚠️ ${parsedRa.error}`, critEvent: null };
        }
        const { isHidden, bpKind, bpCount, repeat, difficulty, skillRaw, modDelta, explicitTarget, reason } = parsedRa;
        const normSkill = normalizeAttrName(skillRaw);
        const baseTarget = explicitTarget !== null
            ? explicitTarget
            : Number(sheetForWho?.attrs?.[normSkill] ?? sheetForWho?.attrs?.[skillRaw]);
        if (!Number.isFinite(baseTarget) || baseTarget <= 0) {
            return {
                handled: true,
                publicReply: `⚠️ 未找到${proxyTarget ? `「${effWho}」的` : ''}「${skillRaw}」的数值，请先用 .st ${skillRaw}60 录卡，或直接写 .ra${skillRaw}60`,
                critEvent: null,
            };
        }
        const buffBonus = Number(sheetForWho?.buffs?.[normSkill] || 0);
        const totalModDelta = modDelta + buffBonus;
        const finalRawTarget = Math.max(1, baseTarget + totalModDelta);
        const modDesc = totalModDelta
            ? `(${baseTarget}${totalModDelta > 0 ? `+${totalModDelta}` : totalModDelta})`
            : '';
        const reasonText = reason ? `（${reason}）` : '';
        const ruleForCheck = cmd === 'rc' || cmd === 'rch' || cmd === 'rcb' || cmd === 'rcp'
            ? activeRuleSet === 'coc7'
                ? 'coc7'
                : activeRuleSet
            : activeRuleSet;
        const rollResults = [];
        let firstCritEvent = null;
        for (let i = 0; i < repeat; i += 1) {
            let rolled;
            let bpText = '';
            if (bpKind) {
                const bp = rollBonusOrPenaltyDie(bpKind, bpCount);
                rolled = bp.total;
                bpText = `[${bp.detail}] `;
            }
            else {
                rolled = rollSingleDie(100);
            }
            const { j, targetLabel } = formatEffectiveJudge(rolled, finalRawTarget, difficulty, ruleForCheck);
            rollResults.push({ rolled, bpText, j, targetLabel });
            if (j.isCrit && !firstCritEvent) {
                firstCritEvent = {
                    type: 'coc_check',
                    skill: skillRaw,
                    roll: rolled,
                    target: finalRawTarget,
                    label: j.label,
                    who: effWho,
                };
            }
        }
        const detailBody = repeat === 1
            ? `${rollResults[0].bpText}1d100=${rollResults[0].rolled} / ${rollResults[0].targetLabel}${modDesc} → ${rollResults[0].j.label}`
            : '\n' +
                rollResults
                    .map((x, idx) => `#${idx + 1}: ${x.bpText}1d100=${x.rolled} / ${x.targetLabel} → ${x.j.label}`)
                    .join('\n');
        if (isHidden) {
            return {
                handled: true,
                publicReply: `🤫 ${proxyTag}${effWho} 进行了「${skillRaw}」暗检定${reasonText}，结果已私聊发送。`,
                privateReply: `🤫 ${effWho} 的「${skillRaw}」暗检定结果${reasonText}：${detailBody}`,
                critEvent: null,
            };
        }
        const baseCheckReply = `🎲 ${proxyTag}${effWho} 进行「${skillRaw}」检定${reasonText}：${detailBody}`;
        const primaryTier = rollResults[0]?.j?.tier || '';
        return {
            handled: true,
            publicReply: repeat === 1 ? decorateTrpgReplyWithCopy(baseCheckReply, primaryTier, copyOpts) : baseCheckReply,
            critEvent: firstCritEvent,
        };
    }
    return undefined;
}
export function handleSanity({ cmd, rest, sheetForWho, proxyTarget, effWho, activeRuleSet, store, sessionKey, effUid, proxyTag, }) {
    if (cmd === 'sc') {
        const scMatch = /^([^\s/]+)\/([^\s]+)(?:\s+(\d+))?(?:\s+(.+))?$/.exec(rest);
        if (!scMatch) {
            return {
                handled: true,
                publicReply: '⚠️ 用法：.sc <成功扣>/<失败扣> [当前理智] [@代骰目标]，例如 .sc1/1d6',
                critEvent: null,
            };
        }
        const succExpr = scMatch[1];
        const failExpr = scMatch[2];
        if (succExpr.includes('#') || failExpr.includes('#')) {
            return {
                handled: true,
                publicReply: '⚠️ .sc 理智检定不支持 # 多轮骰表达式，请写如 .sc 1/1d6',
                critEvent: null,
            };
        }
        const curSan = scMatch[3] !== undefined ? Number(scMatch[3]) : Number(sheetForWho?.attrs?.san);
        if (!Number.isFinite(curSan) || curSan < 0) {
            return {
                handled: true,
                publicReply: `⚠️ 未找到${proxyTarget ? `「${effWho}」的` : ''}当前 SAN 值，请先 .st san60 或写 .sc 1/1d6 60`,
                critEvent: null,
            };
        }
        const rolled = rollSingleDie(100);
        const j = judgeCoc7(rolled, curSan, activeRuleSet === 'dnd5e' ? 'coc7' : activeRuleSet);
        const lossExpr = j.success ? succExpr : failExpr;
        let lossVal = 0;
        let extraNote = '';
        const fumbleDice = /^(\d*)d(\d+)([+-]\d+)?$/i.exec(failExpr);
        if (j.tier === 'fumble' && fumbleDice) {
            lossVal = Math.max(0, Number(fumbleDice[1] || 1) * Number(fumbleDice[2]) + Number(fumbleDice[3] || 0));
            extraNote = '（大失败按满值损失！）';
        }
        else if (/^\d+$/.test(lossExpr)) {
            lossVal = Number(lossExpr);
        }
        else {
            try {
                const resLoss = rollDiceExpression(lossExpr);
                lossVal = Math.max(0, Number(resLoss?.total) || 0);
            }
            catch (err) {
                return {
                    handled: true,
                    publicReply: `⚠️ 理智损失表达式无效：${err?.message ?? String(err)}`,
                    critEvent: null,
                };
            }
        }
        const nextSan = Math.max(0, curSan - lossVal);
        if (store?.setAttrs) {
            store.setAttrs(sessionKey, effUid, { san: nextSan }, { name: effWho });
        }
        const groupCardUpdate = store?.buildGroupCardUpdate?.(sessionKey, effUid, effWho);
        if (lossVal >= 5 && nextSan > 0) {
            extraNote += ' ⚠️ 单次损失 ≥ 5，触发临时疯狂检定（可用 .ti 查看症状）！';
        }
        else if (nextSan === 0) {
            extraNote += ' 💀 理智归零，陷入永久疯狂！';
        }
        return {
            handled: true,
            publicReply: `🧠 ${proxyTag}${effWho} 理智检定：1d100=${rolled} / ${curSan} → ${j.label}；损失 ${lossVal} 点，SAN：${curSan} → ${nextSan}${extraNote}`,
            critEvent: j.isCrit
                ? {
                    type: 'san_check',
                    roll: rolled,
                    target: curSan,
                    loss: lossVal,
                    nextSan,
                    label: j.label,
                    who: effWho,
                }
                : null,
            groupCardUpdate,
        };
    }
    return undefined;
}
export function handleRoll({ cmd, rest, who, activeRuleSet, sheetForWho, proxyTag, effWho, }) {
    if (cmd === 'rb' || cmd === 'rp') {
        const bpM = /^(\d*)\s*(.*)$/s.exec(rest);
        const cnt = bpM && bpM[1] ? Number(bpM[1]) : 1;
        const reason = bpM ? String(bpM[2] || '').trim() : '';
        const expr = `${cmd === 'rb' ? 'b' : 'p'}${Math.min(5, Math.max(1, cnt))}`;
        try {
            const res = rollDiceExpression(expr);
            const r = res.results[0];
            return {
                handled: true,
                publicReply: `🎲 ${who}${reason ? `（${reason}）` : ''} 投掷 ${r.detail}`,
                critEvent: null,
            };
        }
        catch (err) {
            return { handled: true, publicReply: `⚠️ ${err.message}`, critEvent: null };
        }
    }
    if (cmd === 'r' || cmd === 'rh') {
        const isHidden = cmd === 'rh';
        const defaultExpr = activeRuleSet === 'dnd5e' ? '1d20' : '1d100';
        try {
            const resolved = resolveRollExprWithSheet(rest, {
                sheet: sheetForWho,
                defaultExpr,
                normalizeAttrName,
            });
            const res = rollDiceExpression(resolved.expr);
            const exprLabel = resolved.expanded
                ? `${resolved.rawExpr}[→${res.results[0].expr}]`
                : res.results[0].expr;
            const resultText = res.repeat === 1
                ? `${exprLabel} = ${res.results[0].detail}${res.results[0].detail.includes('=') ? '' : ` = ${res.results[0].total}`}`
                : `${resolved.expanded ? `${resolved.rawExpr}[→${res.expr}]` : res.expr}：\n` +
                    res.results.map((r, i) => `#${i + 1}: ${r.detail} = ${r.total}`).join('\n');
            if (isHidden) {
                return {
                    handled: true,
                    publicReply: `🤫 ${proxyTag}${effWho} 进行了一次暗骰${resolved.reason ? `（${resolved.reason}）` : ''}，结果已私聊发送。`,
                    privateReply: `🤫 暗骰结果${resolved.reason ? `（${resolved.reason}）` : ''}：${resultText}`,
                    critEvent: null,
                };
            }
            const isCritD100 = res.repeat === 1 &&
                /d100$/i.test(res.results[0].expr) &&
                (res.results[0].total === 1 || res.results[0].total === 100);
            return {
                handled: true,
                publicReply: `🎲 ${proxyTag}${effWho}${resolved.reason ? ` 因为「${resolved.reason}」` : ''} 投出了：${resultText}`,
                critEvent: isCritD100
                    ? {
                        type: 'roll',
                        expr: res.results[0].expr,
                        roll: res.results[0].total,
                        who: effWho,
                        reason: resolved.reason,
                    }
                    : null,
            };
        }
        catch (err) {
            return { handled: true, publicReply: `⚠️ 投骰失败：${err.message}`, critEvent: null };
        }
    }
    return undefined;
}
