import { rollSingleDie } from './trpg-roll.js';
import { parseRaCommandArgs, extractMentionsFromRest } from './trpg-parser.js';
import { handleNameGeneratorCommand, handleTeamCommand } from '../trpg-team-and-names.js';
import { getCopyPresetMeta, rollDoubleCrossPool, rollShadowrunPool, rollWodPool, } from '../trpg-dice-pools-and-copy.js';
import { normalizeAttrName } from '../trpg/store-and-sheets.js';
import { resolveCoc7RuleId, formatEffectiveJudge, handleDnd5eSkillCheck, handleOpposedCheck, } from './trpg-checks.js';
import { handleCharacterCommand } from './trpg-characters.js';
const COC7_HOUSE_RULES = Object.freeze({
    '0': {
        id: 'coc7-strict',
        name: '0 - CoC 7 官方严格规则',
        desc: '出目 1 为大成功；目标值 < 50 时 96~100 为大失败，否则仅 100 为大失败',
    },
    '1': {
        id: 'coc7',
        name: '1 - 默认常用村规',
        desc: '出目 1~5 且 ≤ 目标值为大成功；目标值 < 50 时 96~100 为大失败，否则仅 100 为大失败',
    },
    '2': {
        id: 'coc7-2',
        name: '2 - 严格惩罚村规',
        desc: '出目 1~5 且 ≤ 目标值为大成功；无论目标值大小，96~100 均判定为大失败',
    },
    '3': {
        id: 'coc7-3',
        name: '3 - 宽松爽团村规',
        desc: '出目 1~5 无条件大成功（即使技能不足 5）；96~100 无条件大失败',
    },
    '4': {
        id: 'coc7-4',
        name: '4 - 极严村规',
        desc: '仅出目 1 为大成功；96~100 均判定为大失败',
    },
});
function buildTrpgHelpText() {
    return [
        '🎲 海豹（SealDice）全量兼容跑团骰娘指令速查（0-Token 真随机）：',
        '• .r [表达式][原因] / .rb / .rp / .rh：掷骰、FATE(.r 4df)、卡内变量与武器宏（如 .r 1d3+db、.r {手枪}+2）',
        '• .ww 10a8 / .dx 8c8+2 / .rsr 8：无限恐怖(WoD)、双重十字(DX3)、暗影狂奔多体系骰池',
        '• .ra/.rc <技能>[+-修正][目标] [@代骰] / .rav <技能1> [技能2] @对手：技能检定与双人对抗检定',
        '• .sc <成功>/<失败> / .ti / .li / .en <技能>：理智检定、疯狂症状与技能成长',
        '• .st <属性数值> | &武器=1d10 | hp-5 [--over] | show | export | del | clr：录卡、武器宏与扣血扣理智',
        '• .buff hp+10 | .ss 1=4 2=3 | .cast 3 火球术 | .长休 | .短休 1d8+2 | .ds：D&D 5e 护盾、法术位、休整与死亡豁免',
        '• .pc new/tag/save/list/show/del/unbind & .sn coc|dnd|off|<模板>：跨群多角色卡同步与自动 QQ 群名片',
        '• .find <词条>（或 .help <词条>）：内置 55+ 条 CoC7 / D&D5e 规则法术状态词典检索（支持自定义词包）',
        '• .team join/add/list/draw/call/ra & .name [cn|en|jp] / .namednd [种族]：小队状态面板与随机 NPC 姓名',
        '• .draw <牌组> / .log new|on|off|end|stat / .botlist add @其他骰 / .setcopy standard|neko|keeper / .bot on|off',
        '💡 提示：发送 /help 可查看机器人全局全部可用命令总览（跑团指令亦支持 /跑团 <子指令>）',
    ].join('\n');
}
/**
 * 解析并处理来自群聊或私聊的骰娘命令。
 */
export function handleHelpAndCopy({ cmd, rawRest, store, sessionKey, activeRuleSet, isOwner, activeCopyPreset, cfg, }) {
    // .help 无参数给指令速查；.help <词条> 或 .find <词条> 走规则书词典检索
    if (cmd === 'dice' || cmd === 'trpg') {
        return { handled: true, publicReply: buildTrpgHelpText(), critEvent: null };
    }
    if (cmd === 'help') {
        if (!rawRest || /^(?:all|cmd|commands|dice|trpg)$/i.test(rawRest)) {
            return { handled: true, publicReply: buildTrpgHelpText(), critEvent: null };
        }
        if (store?.docs) {
            const findRes = store.docs.handleFindCommand(rawRest, {
                sessionKey,
                defaultGroup: activeRuleSet,
                isOwner,
            });
            return { ...findRes, critEvent: null };
        }
        return { handled: true, publicReply: buildTrpgHelpText(), critEvent: null };
    }
    if (cmd === 'find') {
        if (!store?.docs) {
            return { handled: true, publicReply: '⚠️ 规则词典尚未初始化。', critEvent: null };
        }
        const findRes = store.docs.handleFindCommand(rawRest, {
            sessionKey,
            defaultGroup: activeRuleSet,
            isOwner,
        });
        return { ...findRes, critEvent: null };
    }
    // .setcopy 0-Token 口癖文案切换
    if (cmd === 'setcopy') {
        const low = rawRest.toLowerCase();
        if (!low || low === 'list' || low === 'help') {
            const curMeta = getCopyPresetMeta(activeCopyPreset);
            return {
                handled: true,
                publicReply: `💬 当前 0-Token 骰娘文案风格：${curMeta.label} (${curMeta.id})\n可选预设：\n• .setcopy standard — 海豹标准简洁播报\n• .setcopy neko — 双子星猫（傲娇猫娘骰姬口癖）\n• .setcopy keeper — 诡秘守密人（克苏鲁低语氛围）`,
                critEvent: null,
            };
        }
        if (low === 'reset' || low === 'default' || low === 'off') {
            store?.setSessionCopyPreset?.(sessionKey, '');
            return {
                handled: true,
                publicReply: `💬 已恢复本群文案风格为全局默认（${cfg.copyPreset}）。`,
                critEvent: null,
            };
        }
        const aliasMap = {
            standard: 'standard',
            std: 'standard',
            标准: 'standard',
            海豹: 'standard',
            neko: 'neko',
            cat: 'neko',
            猫娘: 'neko',
            双子星猫: 'neko',
            猫猫: 'neko',
            keeper: 'keeper',
            kp: 'keeper',
            守密人: 'keeper',
            克苏鲁: 'keeper',
        };
        const picked = aliasMap[low];
        if (!picked) {
            return {
                handled: true,
                publicReply: '⚠️ 未知文案预设，可用：.setcopy standard | neko | keeper',
                critEvent: null,
            };
        }
        store?.setSessionCopyPreset?.(sessionKey, picked);
        const meta = getCopyPresetMeta(picked);
        return {
            handled: true,
            publicReply: `💬 已将本群 0-Token 骰娘文案切换为：【${meta.label}】！`,
            critEvent: null,
        };
    }
    return undefined;
}
export function handleGroupCommands({ cmd, rawRest, mentions, sessionKey, uid, who, store, activeRuleSet, isOwner, now, }) {
    // ── 海豹 .name / .namednd 随机姓名生成 ─────────────────────────────────────
    if (cmd === 'name' || cmd === 'namednd') {
        const nmRes = handleNameGeneratorCommand(cmd, rawRest);
        return { ...nmRes, critEvent: null };
    }
    // ── 海豹 .team 小队状态面板与集体检定 ──────────────────────────────────────
    if (cmd === 'team') {
        const { cleanedRest, targets } = extractMentionsFromRest(rawRest, mentions);
        const teamRes = handleTeamCommand({
            cleanedRest,
            targets,
            sessionKey,
            userId: uid,
            senderName: who,
            store,
            activeRuleSet,
            batchCheckFn: ({ member, displayName, skillExpr, activeRuleSet: rule }) => {
                const sheet = store?.getSheet?.(sessionKey, member.userId);
                if (rule === 'dnd5e') {
                    const dndRes = handleDnd5eSkillCheck({ rest: skillExpr, who: displayName, sheet });
                    return dndRes.publicReply.replace(/^⚔️\s*/, '');
                }
                const parsedRa = parseRaCommandArgs('ra', skillExpr);
                if (!parsedRa || parsedRa.error !== undefined)
                    return `${displayName}：参数无法解析`;
                const normSkill = normalizeAttrName(parsedRa.skillRaw);
                const baseTarget = parsedRa.explicitTarget !== null
                    ? parsedRa.explicitTarget
                    : Number(sheet?.attrs?.[normSkill] ?? sheet?.attrs?.[parsedRa.skillRaw]);
                if (!Number.isFinite(baseTarget) || baseTarget <= 0) {
                    return `${displayName}：未录入「${parsedRa.skillRaw}」`;
                }
                const buffDelta = Number(sheet?.buffs?.[normSkill] || 0);
                const rawTarget = Math.max(1, baseTarget + parsedRa.modDelta + buffDelta);
                const rolled = rollSingleDie(100);
                const { j, targetLabel } = formatEffectiveJudge(rolled, rawTarget, parsedRa.difficulty, rule);
                return `${displayName}：1d100=${rolled} / ${targetLabel} → ${j.label}`;
            },
        });
        return { ...teamRes, critEvent: null };
    }
    // ── 多规则体系 0-Token 骰池 (.ww / .dx / .rsr) ─────────────────────────────
    if (cmd === 'ww') {
        return rollWodPool(rawRest, who);
    }
    if (cmd === 'dx') {
        return rollDoubleCrossPool(rawRest, who);
    }
    if (cmd === 'rsr') {
        return rollShadowrunPool(rawRest, who);
    }
    // ── 海豹 .draw 牌堆抽取 ────────────────────────────────────────────────────
    if (cmd === 'draw') {
        if (!store?.decks) {
            return { handled: true, publicReply: '⚠️ 牌堆管理器尚未初始化。', critEvent: null };
        }
        const drawRes = store.decks.handleDrawCommand(rawRest, { playerName: who, isOwner });
        return { ...drawRes, critEvent: null };
    }
    // ── 海豹 .log 跑团日志录制 ──────────────────────────────────────────────────
    if (cmd === 'log') {
        if (!store?.logs) {
            return { handled: true, publicReply: '⚠️ 跑团日志管理器尚未初始化。', critEvent: null };
        }
        const logRes = store.logs.handleLogCommand(rawRest, { sessionKey, nowMs: now.getTime() });
        return { ...logRes, critEvent: null };
    }
    return undefined;
}
export function handleCardOptions({ cmd, rawRest, store, sessionKey, activeRuleSet, uid, senderName, who, }) {
    // ── 海豹 .set 规则体系切换（coc / dnd） ────────────────────────────────────
    if (cmd === 'set') {
        const low = rawRest.toLowerCase();
        if (low === 'dnd' || low === 'dnd5e' || low === '20' || low === 'd20') {
            store?.setRoomRule?.(sessionKey, 'dnd5e');
            return {
                handled: true,
                publicReply: '⚔️ 已将当前会话默认跑团规则切换为：D&D 5e（默认 20 面骰，.rc / .ra 将按 d20 + 属性调整值与优劣势检定）。',
                critEvent: null,
            };
        }
        if (low === 'coc' || low === 'coc7' || low === '100' || low === 'd100') {
            store?.setRoomRule?.(sessionKey, 'coc7');
            return {
                handled: true,
                publicReply: '🐙 已将当前会话默认跑团规则切换为：CoC 7 版（默认百分骰 d100，可用 .setcoc 0~4 微调大成功村规）。',
                critEvent: null,
            };
        }
        return {
            handled: true,
            publicReply: `⚖️ 当前会话生效规则：${activeRuleSet}\n用法：发送 .set coc 切换克苏鲁 7 版，发送 .set dnd 切换龙与地下城 5E，发送 .setcoc 0~4 切换 CoC 房规。`,
            critEvent: null,
        };
    }
    // ── 海豹 .pc 跨群个人多角色卡管理 ──────────────────────────────────────────
    if (cmd === 'pc') {
        return handleCharacterCommand({ rawRest, store, sessionKey, uid, senderName });
    }
    // ── 海豹 .sn 自动群名片同步 ────────────────────────────────────────────────
    if (cmd === 'sn') {
        const arg = rawRest.trim();
        if (!arg || arg.toLowerCase() === 'help') {
            const curSn = store?.getSnMode?.(sessionKey, uid);
            return {
                handled: true,
                publicReply: [
                    `🏷️ 自动群名片同步（当前状态：${curSn ? curSn.mode : '未开启'}）：`,
                    '• .sn coc（或 .sn auto）：按克苏鲁格式自动同步名片（角色名 HP12 SAN60 DEX70）',
                    '• .sn dnd：按 D&D 5e 格式自动同步名片（角色名 HP28 AC16 DC14 PP13）',
                    '• .sn <自定义模板>：支持 {name} 与任意 {属性}（如 .sn {name} [HP:{hp} SAN:{san}]）',
                    '• .sn off（或 .sn none）：关闭当前会话自动改名片',
                ].join('\n'),
                critEvent: null,
            };
        }
        const effModeArg = arg.toLowerCase() === 'auto' ? (activeRuleSet === 'dnd5e' ? 'dnd' : 'coc') : arg;
        const snState = store?.setSnMode?.(sessionKey, uid, effModeArg);
        if (!snState || snState.mode === 'none') {
            return {
                handled: true,
                publicReply: '🏷️ 已关闭你在本群的自动群名片更新。',
                critEvent: null,
            };
        }
        const preview = store?.formatSnCard?.(sessionKey, uid, who) || who;
        const groupCardUpdate = store?.buildGroupCardUpdate?.(sessionKey, uid, who);
        return {
            handled: true,
            publicReply: `🏷️ 已开启自动群名片同步（模式：${snState.mode}）→ 预览：「${preview}」\n（后续通过 .st / .sc / .pc / .长休 / AI 扣血扣理智时将自动刷新群名片）`,
            critEvent: null,
            groupCardUpdate,
        };
    }
    return undefined;
}
export function handleRoomChecks({ cmd, rawRest, store, sessionKey, uid, who, sheetForSender, senderName, userId, activeRuleSet, mentions, }) {
    // ── D&D 5e .ds 死亡豁免检定 ───────────────────────────────────────────────
    if (cmd === 'ds') {
        const low = rawRest.toLowerCase();
        if (low === 'clr' || low === 'clear' || low === 'reset') {
            store?.deleteAttr?.(sessionKey, uid, 'ds_succ');
            store?.deleteAttr?.(sessionKey, uid, 'ds_fail');
            return { handled: true, publicReply: `⚕️ 已重置 ${who} 的死亡豁免计数。`, critEvent: null };
        }
        const sheet = store?.getSheet?.(sessionKey, uid);
        let succ = Number(sheet?.attrs?.ds_succ || 0);
        let fail = Number(sheet?.attrs?.ds_fail || 0);
        const d20 = rollSingleDie(20);
        let note = '';
        let groupCardUpdate = null;
        if (d20 === 20) {
            succ = 0;
            fail = 0;
            const nextHp = Math.max(1, Number(sheet?.attrs?.hp || 0) + 1);
            store?.setAttrs?.(sessionKey, uid, { hp: nextHp }, { name: who });
            store?.deleteAttr?.(sessionKey, uid, 'ds_succ');
            store?.deleteAttr?.(sessionKey, uid, 'ds_fail');
            groupCardUpdate = store?.buildGroupCardUpdate?.(sessionKey, uid, who);
            note = `🌟 自然 20！${who} 奇迹般苏醒，恢复 1 点生命（HP → ${nextHp}），死亡豁免清零！`;
        }
        else {
            if (d20 === 1) {
                fail += 2;
                note = '💀 自然 1（计 2 次失败）';
            }
            else if (d20 >= 10) {
                succ += 1;
                note = '✅ 豁免成功';
            }
            else {
                fail += 1;
                note = '❌ 豁免失败';
            }
            if (succ >= 3) {
                store?.deleteAttr?.(sessionKey, uid, 'ds_succ');
                store?.deleteAttr?.(sessionKey, uid, 'ds_fail');
                note += ` → ⚕️ 累计 ${succ} 次成功，${who} 伤势已稳定！`;
            }
            else if (fail >= 3) {
                store?.deleteAttr?.(sessionKey, uid, 'ds_succ');
                store?.deleteAttr?.(sessionKey, uid, 'ds_fail');
                note += ` → 🪦 累计 ${fail} 次失败，${who} 不幸陨落…`;
            }
            else {
                store?.setAttrs?.(sessionKey, uid, { ds_succ: succ, ds_fail: fail }, { name: who });
                note += `（当前进度：成功 ${succ}/3 · 失败 ${fail}/3）`;
            }
        }
        return {
            handled: true,
            publicReply: `⚕️ ${who} 死亡豁免：1d20 = ${d20} → ${note}`,
            critEvent: d20 === 20 || d20 === 1 ? { type: 'death_save', roll: d20, who } : null,
            groupCardUpdate,
        };
    }
    if (cmd === 'nn') {
        const nameCommand = rawRest.toLowerCase();
        if (!rawRest || nameCommand === 'show') {
            const curName = sheetForSender?.customName || who;
            return { handled: true, publicReply: `🎭 当前调查员名称为：${curName}`, critEvent: null };
        }
        if (nameCommand === 'clr' || nameCommand === 'clear') {
            store?.setSheetName?.(sessionKey, uid, '');
            const fallback = String(senderName || userId || '调查员').trim();
            const groupCardUpdate = store?.buildGroupCardUpdate?.(sessionKey, uid, fallback);
            return {
                handled: true,
                publicReply: `🎭 已清除自定义角色名，恢复默认称呼：${fallback}`,
                critEvent: null,
                groupCardUpdate,
            };
        }
        const newName = rawRest.slice(0, 32);
        store?.setSheetName?.(sessionKey, uid, newName);
        const groupCardUpdate = store?.buildGroupCardUpdate?.(sessionKey, uid, newName);
        return {
            handled: true,
            publicReply: `🎭 已将当前调查员名称设为：${newName}`,
            critEvent: null,
            groupCardUpdate,
        };
    }
    if (cmd === 'setcoc') {
        const low = rawRest.toLowerCase();
        if (!low || low === 'details' || low === 'detail' || low === 'list') {
            const curId = resolveCoc7RuleId(activeRuleSet);
            const rows = Object.values(COC7_HOUSE_RULES).map((r) => `${r.id === curId ? '👉 ' : '• '}${r.name}：${r.desc}`);
            return {
                handled: true,
                publicReply: `⚖️ CoC 7 房规说明（当前生效：${curId}）：\n${rows.join('\n')}\n发送 .setcoc 0~4 即可切换本群房规。`,
                critEvent: null,
            };
        }
        const matchedEntry = COC7_HOUSE_RULES[low] ||
            Object.values(COC7_HOUSE_RULES).find((r) => r.id === low) ||
            (low === 'strict' ? COC7_HOUSE_RULES['0'] : low === 'coc7' ? COC7_HOUSE_RULES['1'] : null);
        if (!matchedEntry) {
            return {
                handled: true,
                publicReply: '⚠️ 未知房规编号，请发送 .setcoc details 查看 0~4 规则说明',
                critEvent: null,
            };
        }
        store?.setRoomRule?.(sessionKey, matchedEntry.id);
        return {
            handled: true,
            publicReply: `⚖️ 已将当前会话 CoC 7 房规切换为：${matchedEntry.name}\n（${matchedEntry.desc}）`,
            critEvent: null,
        };
    }
    // ── 海豹 .rav / .rcv 双人对抗检定 ──────────────────────────────────────────
    if (cmd === 'rav' || cmd === 'rcv') {
        return handleOpposedCheck({ rawRest, mentions, uid, who, cmd, activeRuleSet, sessionKey, store });
    }
    return undefined;
}
