import { extractStMacros, formatSpellSlotsSummary } from '../trpg-dice-pools-and-copy.js';
import { cleanCardName, normalizeAttrName, parseStAssignments } from '../trpg/store-and-sheets.js';
function processSheetQuery({ rest, store, sessionKey, effUid, effWho }) {
    if (!rest || rest.toLowerCase() === 'show') {
        const sheet = store?.getSheet?.(sessionKey, effUid);
        const hasAttrs = sheet && Object.keys(sheet.attrs || {}).length > 0;
        const hasMacros = sheet && Object.keys(sheet.macros || {}).length > 0;
        if (!hasAttrs && !hasMacros) {
            return {
                handled: true,
                publicReply: `📇 ${effWho} 还没有录入人物卡，发送示例：.st 侦查70 力量55 hp12 san60 &手枪=1d10`,
                critEvent: null,
            };
        }
        const boundBadge = sheet.boundPcName ? ` [跨群卡:${sheet.boundPcName}]` : '';
        const pairs = Object.entries(sheet.attrs || {}).map(([k, v]) => `${k}:${v}`);
        const macroPairs = Object.entries(sheet.macros || {}).map(([k, v]) => `&${k}=${v}`);
        const slotSummary = formatSpellSlotsSummary(sheet.spellSlots);
        const extraLines = [];
        if (macroPairs.length)
            extraLines.push(`武器/公式宏：${macroPairs.join('  ')}`);
        if (slotSummary)
            extraLines.push(`法术位：${slotSummary}`);
        return {
            handled: true,
            publicReply: `📇 ${sheet.name || effWho}${boundBadge} 的人物卡：\n${pairs.join('  ')}${extraLines.length ? `\n${extraLines.join('\n')}` : ''}`,
            critEvent: null,
        };
    }
    if (/^(?:export|exp|导出)$/i.test(rest)) {
        const sheet = store?.getSheet?.(sessionKey, effUid);
        const hasAttrs = sheet && Object.keys(sheet.attrs || {}).length > 0;
        const hasMacros = sheet && Object.keys(sheet.macros || {}).length > 0;
        if (!hasAttrs && !hasMacros) {
            return {
                handled: true,
                publicReply: `📇 ${effWho} 还没有录入人物卡，无法导出备份串。`,
                critEvent: null,
            };
        }
        const tokens = [
            ...Object.entries(sheet.attrs || {}).map(([k, v]) => `${k}${v}`),
            ...Object.entries(sheet.macros || {}).map(([k, v]) => `&${k}=${v}`),
        ];
        return {
            handled: true,
            publicReply: `📤 ${sheet.name || effWho} 的海豹兼容导卡备份串（可直接复制跨群/跨骰录入）：\n.st ${tokens.join(' ')}`,
            critEvent: null,
        };
    }
    if (rest.toLowerCase() === 'clr' || rest.toLowerCase() === 'clear') {
        store?.deleteSheet?.(sessionKey, effUid);
        return { handled: true, publicReply: `🗑️ 已清空 ${effWho} 在当前会话的人物卡。`, critEvent: null };
    }
    const delMatch = /^(?:del|rm|delete)\s+(.+)$/i.exec(rest);
    if (delMatch) {
        const targets = delMatch[1].split(/[\s,，、]+/).filter(Boolean);
        const removed = [];
        for (const t of targets) {
            if (t.startsWith('&')) {
                if (store?.deleteMacro?.(sessionKey, effUid, t))
                    removed.push(t);
            }
            else if (store?.deleteAttr?.(sessionKey, effUid, t)) {
                removed.push(normalizeAttrName(t));
            }
        }
        const groupCardUpdate = removed.length ? store?.buildGroupCardUpdate?.(sessionKey, effUid, effWho) : null;
        return {
            handled: true,
            publicReply: removed.length
                ? `🗑️ 已从 ${effWho} 的人物卡移除：${removed.join('、')}`
                : `⚠️ 未在 ${effWho} 的人物卡中找到待删除的属性或宏。`,
            critEvent: null,
            groupCardUpdate,
        };
    }
    return undefined;
}
export function handleSheetUpdate(args) {
    const query = processSheetQuery(args);
    if (query)
        return query;
    const { rest, store, sessionKey, effUid, effWho, proxyTag } = args;
    const bypassTempHp = /(?:^|\s)--over(?:\s|$)/i.test(rest);
    const cleanedForSt = rest.replace(/(?:^|\s)--over(?=\s|$)/gi, ' ').trim();
    const { macros, remainingBody } = extractStMacros(cleanedForSt);
    let attrs = {};
    let deltaOps = [];
    if (remainingBody) {
        try {
            ({ attrs, deltaOps } = parseStAssignments(remainingBody));
        }
        catch (err) {
            return {
                handled: true,
                publicReply: `⚠️ 录卡表达式有误：${err?.message ?? String(err)}`,
                critEvent: null,
            };
        }
    }
    if (!Object.keys(attrs).length && !deltaOps.length && !Object.keys(macros).length) {
        return {
            handled: true,
            publicReply: '⚠️ 未识别到属性修改，示例：.st 侦查70 hp12 &手枪=1d10 或 .st hp-3',
            critEvent: null,
        };
    }
    const msgs = [];
    if (Object.keys(attrs).length) {
        store?.setAttrs?.(sessionKey, effUid, attrs, { name: effWho });
        msgs.push(`录入 ${Object.entries(attrs)
            .map(([k, v]) => `${k}=${v}`)
            .join(' ')}`);
    }
    if (Object.keys(macros).length) {
        store?.setMacros?.(sessionKey, effUid, macros, { name: effWho });
        msgs.push(`武器/公式宏 ${Object.entries(macros)
            .map(([k, v]) => `&${k}=${v}`)
            .join(' ')}`);
    }
    for (const op of deltaOps) {
        try {
            const adj = store?.adjustAttr?.(sessionKey, effUid, op.name, op.expr, {
                name: effWho,
                bypassTempHp,
            });
            if (adj) {
                if (adj.absorbed > 0) {
                    msgs.push(`🛡️护盾抵消 ${adj.absorbed} 点(临时HP ${adj.thpBefore}→${adj.thpAfter})，${adj.attr} ${adj.before} → ${adj.after}`);
                }
                else {
                    msgs.push(`${adj.attr} ${adj.before} → ${adj.after}${bypassTempHp && adj.attr === 'hp' ? ' (穿盾)' : ''}`);
                }
            }
        }
        catch (err) {
            return {
                handled: true,
                publicReply: `⚠️ 调整属性 ${op.name} 失败：${err?.message ?? String(err)}`,
                critEvent: null,
            };
        }
    }
    const groupCardUpdate = store?.buildGroupCardUpdate?.(sessionKey, effUid, effWho);
    return {
        handled: true,
        publicReply: `📇 ${proxyTag}${effWho} 人物卡更新：${msgs.join('；')}`,
        critEvent: null,
        groupCardUpdate,
    };
}
export function handleCharacterCommand({ rawRest, store, sessionKey, uid, senderName, }) {
    const [subRaw, ...tailParts] = rawRest.split(/\s+/);
    const sub = String(subRaw || '').toLowerCase();
    const argStr = tailParts.join(' ').trim();
    if (!sub || sub === 'help') {
        const curBound = store?.getBoundPcName?.(sessionKey, uid);
        return {
            handled: true,
            publicReply: [
                `📇 跨群角色卡管理（当前会话绑定：${curBound ? `「${curBound}」` : '独立本群卡'}）：`,
                '• .pc new <角色名> [属性数值...]：新建跨群角色卡并绑定到本群（如 .pc new 林默 侦查75 hp12 san65）',
                '• .pc tag <角色名>（或 .pc load <角色名>）：将已有角色卡绑定到本群（多群实时同步血量/SAN/法术位）',
                '• .pc unbind（或 .pc tag clr）：解除本群角色卡绑定，切回本群独立卡',
                '• .pc save [角色名]：将本群当前独立卡保存为跨群个人角色卡并绑定',
                '• .pc list / .pc show [角色名] / .pc del <角色名>：列出、查看或删除跨群角色卡',
            ].join('\n'),
            critEvent: null,
        };
    }
    if (sub === 'list') {
        const cards = store?.listPcCards?.(uid, sessionKey) || [];
        if (!cards.length) {
            return {
                handled: true,
                publicReply: '📇 你还没有保存任何跨群角色卡，发送 .pc new <角色名> 或 .pc save <角色名> 即可创建。',
                critEvent: null,
            };
        }
        const rows = cards.map((c, i) => {
            const tag = c.isBoundCurrent
                ? ' 👉[当前绑定]'
                : c.boundSessions.length
                    ? ` (已绑 ${c.boundSessions.length} 群)`
                    : '';
            const a = c.attrs || {};
            const vitals = [
                a.hp !== undefined ? `HP:${a.hp}` : '',
                a.san !== undefined ? `SAN:${a.san}` : '',
                a.ac !== undefined ? `AC:${a.ac}` : '',
            ]
                .filter(Boolean)
                .join(' ');
            return `${i + 1}. 「${c.name}」${vitals ? ` [${vitals}]` : ''}${tag}`;
        });
        return {
            handled: true,
            publicReply: `📇 你保存的跨群角色卡（共 ${cards.length} 张）：\n${rows.join('\n')}`,
            critEvent: null,
        };
    }
    if (sub === 'new') {
        if (!argStr) {
            return {
                handled: true,
                publicReply: '⚠️ 用法：.pc new <角色名> [属性...]，例如 .pc new 调查员林默 侦查75 hp12 san60',
                critEvent: null,
            };
        }
        const [nameTok = '', ...attrTokens] = argStr.split(/\s+/);
        const inlineAttrBody = attrTokens.join(' ').trim();
        const { macros, remainingBody } = inlineAttrBody
            ? extractStMacros(inlineAttrBody)
            : { macros: {}, remainingBody: '' };
        const { attrs } = remainingBody ? parseStAssignments(remainingBody) : { attrs: {} };
        const card = store?.createOrUpdatePcCard?.(uid, nameTok, attrs, {
            bindSessionKey: sessionKey,
            replaceAttrs: true,
            macros,
        });
        const groupCardUpdate = store?.buildGroupCardUpdate?.(sessionKey, uid, card?.name);
        const totalItems = Object.keys(attrs).length + Object.keys(macros).length;
        const attrNote = totalItems ? `（已录入 ${totalItems} 项属性/宏）` : '（可用 .st 录入属性）';
        return {
            handled: true,
            publicReply: `📇 已新建跨群角色卡「${card?.name}」并绑定至当前会话${attrNote}！`,
            critEvent: null,
            groupCardUpdate,
        };
    }
    if (sub === 'save') {
        const curSheet = store?.getSheet?.(sessionKey, uid);
        const targetName = cleanCardName(argStr || curSheet?.customName || curSheet?.name || senderName || '');
        if (!targetName) {
            return {
                handled: true,
                publicReply: '⚠️ 用法：.pc save <角色名>（将当前会话属性保存为跨群角色卡）',
                critEvent: null,
            };
        }
        const saved = store?.createOrUpdatePcCard?.(uid, targetName, curSheet?.attrs || {}, {
            bindSessionKey: sessionKey,
            replaceAttrs: true,
            macros: curSheet?.macros || {},
        });
        const groupCardUpdate = store?.buildGroupCardUpdate?.(sessionKey, uid, saved?.name);
        return {
            handled: true,
            publicReply: `📇 已将当前人物卡保存为跨群角色卡「${saved?.name}」并绑定到本会话（共 ${Object.keys(saved?.attrs || {}).length} 项属性）。`,
            critEvent: null,
            groupCardUpdate,
        };
    }
    return handleSavedCard(sub, argStr, store, sessionKey, uid);
}
function handleSavedCard(sub, argStr, store, sessionKey, uid) {
    if (sub === 'unbind') {
        const prev = store?.unbindPcCard?.(sessionKey, uid);
        return {
            handled: true,
            publicReply: prev
                ? `🔓 已解除本会话与跨群角色卡「${prev}」的绑定，切回本群独立卡。`
                : 'ℹ️ 当前会话未绑定跨群角色卡。',
            critEvent: null,
        };
    }
    if (sub === 'tag' || sub === 'load' || sub === 'bind') {
        if (!argStr || /^(?:clr|clear|none|off)$/i.test(argStr)) {
            const prev = store?.unbindPcCard?.(sessionKey, uid);
            return {
                handled: true,
                publicReply: prev
                    ? `🔓 已解除本会话与跨群角色卡「${prev}」的绑定。`
                    : 'ℹ️ 当前会话未绑定跨群角色卡（发送 .pc tag <角色名> 即可绑定）。',
                critEvent: null,
            };
        }
        const card = store?.bindPcCard?.(sessionKey, uid, argStr);
        if (!card) {
            return {
                handled: true,
                publicReply: `⚠️ 未找到跨群角色卡「${argStr}」，发送 .pc list 查看已有角色卡。`,
                critEvent: null,
            };
        }
        const groupCardUpdate = store?.buildGroupCardUpdate?.(sessionKey, uid, card.name);
        return {
            handled: true,
            publicReply: `📇 已在本会话切换绑定角色卡：「${card.name}」（与其他绑定群实时同步属性）！`,
            critEvent: null,
            groupCardUpdate,
        };
    }
    if (sub === 'show') {
        const targetName = argStr || store?.getBoundPcName?.(sessionKey, uid);
        if (!targetName) {
            return {
                handled: true,
                publicReply: '⚠️ 请指定要查看的角色名（.pc show <角色名>），或先绑定一张卡。',
                critEvent: null,
            };
        }
        const card = store?.getPcCard?.(uid, targetName);
        if (!card) {
            return { handled: true, publicReply: `⚠️ 未找到角色卡「${targetName}」。`, critEvent: null };
        }
        const pairs = Object.entries(card.attrs || {}).map(([k, v]) => `${k}:${v}`);
        const macroPairs = Object.entries(card.macros || {}).map(([k, v]) => `&${k}=${v}`);
        return {
            handled: true,
            publicReply: `📇 跨群角色卡「${card.name}」：\n${[...pairs, ...macroPairs].join('  ') || '（尚未录入属性）'}`,
            critEvent: null,
        };
    }
    if (sub === 'del' || sub === 'rm' || sub === 'delete') {
        if (!argStr) {
            return { handled: true, publicReply: '⚠️ 用法：.pc del <角色名>', critEvent: null };
        }
        const ok = store?.deletePcCard?.(uid, argStr);
        return {
            handled: true,
            publicReply: ok ? `🗑️ 已删除跨群角色卡「${argStr}」。` : `⚠️ 未找到角色卡「${argStr}」。`,
            critEvent: null,
        };
    }
    return {
        handled: true,
        publicReply: '⚠️ 未知 .pc 子命令，发送 .pc help 查看用法。',
        critEvent: null,
    };
}
