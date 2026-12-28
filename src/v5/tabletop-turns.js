import { randomInt } from 'node:crypto';
import { handleUndercoverTurn } from './tabletop-undercover.js';
function matchesSoupSolution(soup, guessText = '') {
    const clean = String(guessText || '').toLowerCase();
    if (!clean || clean.length < 3)
        return { solved: false, hitGroups: 0, totalGroups: 0 };
    const groups = Array.isArray(soup?.answerKeywords) ? soup.answerKeywords : [];
    if (!groups.length)
        return { solved: false, hitGroups: 0, totalGroups: 0 };
    let hitGroups = 0;
    for (const g of groups) {
        if (Array.isArray(g) && g.some((kw) => kw && clean.includes(String(kw).toLowerCase()))) {
            hitGroups += 1;
        }
    }
    const required = groups.length <= 2 ? groups.length : Math.max(2, groups.length - 1);
    return {
        solved: hitGroups >= required,
        hitGroups,
        totalGroups: groups.length,
    };
}
function judgeSoupLocally(soup, questionText = '') {
    const clean = String(questionText || '').toLowerCase();
    const sol = matchesSoupSolution(soup, clean);
    if (sol.solved)
        return { verdict: '破案', solved: true };
    const yesHit = (soup?.yesKeywords || []).some((kw) => kw && clean.includes(String(kw).toLowerCase()));
    const noHit = (soup?.noKeywords || []).some((kw) => kw && clean.includes(String(kw).toLowerCase()));
    if (yesHit && noHit)
        return { verdict: '是也不是（部分沾边，建议拆细一点问）', solved: false };
    if (yesHit)
        return { verdict: '是！', solved: false };
    if (noHit)
        return { verdict: '不是。', solved: false };
    return {
        verdict: '无关（或离线模式下无法仅凭关键词确认，可换个具体关键词追问或用 .提示）',
        solved: false,
    };
}
function looksLikeSoupQuestion(text = '') {
    const s = String(text || '').trim();
    if (!s || s.length > 160)
        return false;
    if (/[?？]$/.test(s))
        return true;
    return /(?:是不是|有没有|是否|对不对|行不行|能不能|会是|难道|莫非|有关|因为|死|盲|瞎|凶手|职业|[吗呢]\s*$)/u.test(s);
}
export function processTableTurn(input) {
    const { table, hasDotPrefix, allowPrefixless, raw, uid, isOwner, sessionKey, cfg, mentions, ops: { pickUndercoverPair, touchTableTimer, tallyUndercoverVotes, isOocRemark }, } = input;
    // 2. 全局桌游指令（默认仅支持 `.` / `。` 前缀；开启 allowPrefixlessTrigger 后支持安全精确免点号直触）
    if (hasDotPrefix || allowPrefixless) {
        const body = hasDotPrefix ? raw.slice(1).trim() : raw;
        const activeBusyLabel = () => {
            if (!table)
                return '';
            if (table.gameType === 'turtle_soup')
                return `海龟汤《${table.soup.title}》`;
            if (table.gameType === 'number_bomb')
                return `「数字炸弹 (${table.lowBound}~${table.highBound})」`;
            return '「谁是卧底」';
        };
        const command = { ...input, body, activeBusyLabel };
        const reply = inspectTable(command) ??
            startSoup(command) ??
            startUndercover(command) ??
            startBomb(command) ??
            joinTable(command) ??
            leaveTable(command);
        if (reply)
            return reply;
    }
    // 3. 若当前无活跃牌桌 -> 100% 放行普通聊天与其他模块
    if (!table)
        return { handled: false };
    // ── 数字炸弹（开口中）进行中路由（100% 0-Token）────────────────────────
    if (table.gameType === 'number_bomb') {
        return playBomb({ ...input, table }) ?? { handled: false };
    }
    // ── 海龟汤进行中路由 ────────────────────────────────────────────────────
    if (table.gameType === 'turtle_soup') {
        const isSeated = table.seatedPlayers.has(uid);
        const soup = { ...input, table, isSeated };
        return controlSoup(soup) ?? playSoup(soup) ?? { handled: false };
    }
    // ── 谁是卧底进行中路由（100% 0-Token 确定性状态机）──────────────────────
    if (table.gameType === 'undercover') {
        return handleUndercoverTurn({
            table,
            uid,
            hasDotPrefix,
            allowPrefixless,
            raw,
            isOwner,
            pickUndercoverPair,
            sessionKey,
            touchTableTimer,
            cfg,
            tallyUndercoverVotes,
            mentions,
            isOocRemark,
        });
    }
    return { handled: false };
}
function inspectTable({ hasDotPrefix, body, cfg, table, ops: { buildHelpText, formatEnabledGamesStartHint, touchTableTimer, formatSoupCard }, }) {
    const isHelpCmd = hasDotPrefix
        ? /^(?:桌游|桌游帮助|tabletop)(?:\s|$)/i.test(body)
        : /^(?:桌游帮助|桌游指令)$/i.test(body);
    if (isHelpCmd) {
        return { handled: true, publicReply: buildHelpText(cfg) };
    }
    const isStatusCmd = hasDotPrefix
        ? /^(?:牌桌|桌游状态)(?:\s|$)/i.test(body)
        : /^(?:牌桌|桌游状态)$/i.test(body);
    if (isStatusCmd) {
        if (!table) {
            return {
                handled: true,
                publicReply: `🪑 当前会话没有进行中的桌游牌桌（发送 ${formatEnabledGamesStartHint(cfg)} 即可开桌）。`,
            };
        }
        touchTableTimer(table, cfg);
        if (table.gameType === 'turtle_soup') {
            return {
                handled: true,
                publicReply: formatSoupCard(table, { header: '🐢【当前海龟汤牌桌】' }),
            };
        }
        const seats = [...table.seatedPlayers.values()]
            .sort((a, b) => a.seatNo - b.seatNo)
            .map((p) => `#${p.seatNo} ${p.name}${table.gameType === 'undercover' && table.phase !== 'lobby' ? (p.alive ? '(存活)' : '(出局)') : ''}`)
            .join('、');
        if (table.gameType === 'number_bomb') {
            return {
                handled: true,
                publicReply: `💣【当前数字炸弹牌桌】安全猜数区间：[${table.lowBound} ~ ${table.highBound}]（已猜 ${table.questionCount} 次）\n🪑 在座玩家（${table.seatedPlayers.size}人）：${seats}`,
            };
        }
        return {
            handled: true,
            publicReply: `🕵️【当前谁是卧底牌桌】阶段：${table.phase === 'lobby' ? '组局等待发牌' : `第 ${table.round} 轮 · ${table.phase === 'describe' ? '轮流描述' : '投票归票'}`}\n🪑 座位（${table.seatedPlayers.size}人）：${seats}`,
        };
    }
}
function startSoup({ body, cfg, table, activeBusyLabel, sessionKey, uid, who, customIdleTimeoutMs, ops: { isTabletopGameEnabled, pickSoup, tables, touchTableTimer, formatSoupCard }, }) {
    // 开局：海龟汤
    const soupStartM = /^(?:海龟汤|开汤)(?:\s+(.*))?$/i.exec(body);
    if (soupStartM && isTabletopGameEnabled('turtle_soup', cfg)) {
        if (table) {
            return {
                handled: true,
                publicReply: `⚠️ 当前已有进行中的${activeBusyLabel()}牌桌，请先完成本局或发送 .散桌 结束。`,
            };
        }
        const filterKw = String(soupStartM[1] || '').trim();
        const soup = pickSoup(sessionKey, filterKw);
        const newTable = {
            sessionKey,
            gameType: 'turtle_soup',
            phase: 'playing',
            hostId: uid,
            hostName: who,
            soup,
            seatedPlayers: new Map([[uid, { userId: uid, name: who, seatNo: 1, alive: true }]]),
            questionCount: 0,
            hintsUsed: 0,
            history: [],
            startedAt: Date.now(),
            lastActiveAt: Date.now(),
            customIdleTimeoutMs: Number(customIdleTimeoutMs) > 0 ? Number(customIdleTimeoutMs) : 0,
            idleTimer: null,
        };
        tables.set(sessionKey, newTable);
        touchTableTimer(newTable, cfg);
        return {
            handled: true,
            publicReply: formatSoupCard(newTable, { header: '🐢【海龟汤开桌】' }),
        };
    }
}
function startUndercover({ body, cfg, table, activeBusyLabel, kind, sessionKey, uid, who, customIdleTimeoutMs, ops: { isTabletopGameEnabled, tables, touchTableTimer }, }) {
    // 开局：谁是卧底
    const ucStartM = /^(?:谁是卧底|开卧底)(?:\s+(.*))?$/i.exec(body);
    if (ucStartM && isTabletopGameEnabled('undercover', cfg)) {
        if (table) {
            return {
                handled: true,
                publicReply: `⚠️ 当前已有进行中的${activeBusyLabel()}牌桌，请先完成本局或发送 .散桌 结束。`,
            };
        }
        if (kind === 'private') {
            return {
                handled: true,
                publicReply: '⚠️「谁是卧底」需至少 3 人参与，请在群聊中发送 .谁是卧底 开桌组局！',
            };
        }
        const rawArgs = String(ucStartM[1] || '').trim();
        const enableBlank = /白板/.test(rawArgs);
        const categoryFilter = rawArgs.replace(/白板/g, '').trim();
        const newTable = {
            sessionKey,
            gameType: 'undercover',
            phase: 'lobby',
            hostId: uid,
            hostName: who,
            enableBlank,
            categoryFilter,
            pair: null,
            seatedPlayers: new Map([[uid, { userId: uid, name: who, seatNo: 1, alive: true, role: '', word: '' }]]),
            round: 0,
            turnOrder: [],
            turnCursor: 0,
            roundDescriptions: [],
            votes: new Map(),
            hadTieThisRound: false,
            tieCandidates: null,
            startedAt: Date.now(),
            lastActiveAt: Date.now(),
            customIdleTimeoutMs: Number(customIdleTimeoutMs) > 0 ? Number(customIdleTimeoutMs) : 0,
            idleTimer: null,
        };
        tables.set(sessionKey, newTable);
        touchTableTimer(newTable, cfg);
        const blankNote = enableBlank ? '（已开启白板模式）' : '';
        return {
            handled: true,
            publicReply: [
                `🕵️【谁是卧底 · 开桌招人】${blankNote}`,
                `🪑 已入座（1/12）：#1 ${who}（房主）`,
                '👉 群友发送「.上桌」即可入座（满 3 人后发送「.发牌」私聊发词；未入座群友正常水群完全不受影响）。',
            ].join('\n'),
        };
    }
}
function startBomb({ hasDotPrefix, body, cfg, table, activeBusyLabel, sessionKey, uid, who, customIdleTimeoutMs, ops: { isTabletopGameEnabled, tables, touchTableTimer }, }) {
    // 开局：数字炸弹（开口中）
    const bombStartM = (hasDotPrefix ? /^(?:数字炸弹|开口中|炸弹)(?:\s+(\d+))?$/i : /^(?:数字炸弹|开口中)(?:\s+(\d+))?$/i).exec(body);
    if (bombStartM && isTabletopGameEnabled('number_bomb', cfg)) {
        if (table) {
            return {
                handled: true,
                publicReply: `⚠️ 当前已有进行中的${activeBusyLabel()}牌桌，请先完成本局或发送 .散桌 结束。`,
            };
        }
        const rawMax = bombStartM[1] ? Number(bombStartM[1]) : 100;
        const maxBound = Math.min(10_000, Math.max(10, Math.round(rawMax || 100)));
        const bombNumber = randomInt(2, maxBound); // 严格落在开区间 (1, maxBound) 内，首轮绝不边界误伤
        const newTable = {
            sessionKey,
            gameType: 'number_bomb',
            phase: 'playing',
            hostId: uid,
            hostName: who,
            lowBound: 1,
            highBound: maxBound,
            bombNumber,
            questionCount: 0,
            seatedPlayers: new Map([[uid, { userId: uid, name: who, seatNo: 1, alive: true }]]),
            startedAt: Date.now(),
            lastActiveAt: Date.now(),
            customIdleTimeoutMs: Number(customIdleTimeoutMs) > 0 ? Number(customIdleTimeoutMs) : 0,
            idleTimer: null,
        };
        tables.set(sessionKey, newTable);
        touchTableTimer(newTable, cfg);
        return {
            handled: true,
            publicReply: [
                `💣【数字炸弹 · 开桌】安全范围：[1 ~ ${maxBound}]`,
                `🪑 在座玩家：#1 ${who}（群友发「.上桌」随时加入，未入座群友发数字零误触）`,
                `👉 在座玩家直接发送区间内的数字即可缩圈，踩中隐藏炸弹者接受惩罚！`,
            ].join('\n'),
        };
    }
}
function joinTable({ hasDotPrefix, body, table, cfg, uid, who, ops: { formatEnabledGamesStartHint, touchTableTimer, nextSeatNumber }, }) {
    // 入座 / 上桌
    const isJoinCmd = hasDotPrefix
        ? /^(?:上桌|入座|加入|join)$/i.test(body)
        : Boolean(table) && /^(?:上桌|入座)$/i.test(body);
    if (isJoinCmd) {
        if (!table) {
            return {
                handled: true,
                publicReply: `🪑 当前还没有开启的桌游牌桌，发送 ${formatEnabledGamesStartHint(cfg)} 即可开桌！`,
            };
        }
        if (table.seatedPlayers.has(uid)) {
            const p = table.seatedPlayers.get(uid);
            touchTableTimer(table, cfg);
            return { handled: true, publicReply: `🪑 ${who} 你已经在座啦（座号 #${p.seatNo}）！` };
        }
        if (table.gameType === 'undercover' && table.phase !== 'lobby') {
            return {
                handled: true,
                publicReply: '⚠️ 本局「谁是卧底」已经发牌开局，请先旁观，等本局结算后再上桌哦～',
            };
        }
        const maxSeats = table.gameType === 'undercover' ? 12 : 16;
        if (table.seatedPlayers.size >= maxSeats) {
            return { handled: true, publicReply: `⚠️ 当前牌桌座位已满（上限 ${maxSeats} 人）。` };
        }
        const seatNo = nextSeatNumber(table);
        table.seatedPlayers.set(uid, { userId: uid, name: who, seatNo, alive: true, role: '', word: '' });
        touchTableTimer(table, cfg);
        const roster = [...table.seatedPlayers.values()]
            .sort((a, b) => a.seatNo - b.seatNo)
            .map((p) => `#${p.seatNo} ${p.name}`)
            .join('、');
        if (table.gameType === 'turtle_soup') {
            return {
                handled: true,
                publicReply: `🪑 欢迎 [#${seatNo} ${who}] 入座海龟汤《${table.soup.title}》！直接发「问：...」或问句即可提问（当前在座：${roster}）。`,
            };
        }
        if (table.gameType === 'number_bomb') {
            return {
                handled: true,
                publicReply: `🪑 [#${seatNo} ${who}] 已上桌数字炸弹！当前区间 [${table.lowBound} ~ ${table.highBound}]，直接发数字即可猜数（在座：${roster}）。`,
            };
        }
        const readyNote = table.seatedPlayers.size >= 3
            ? '人数已满 3 人，随时可发「.发牌」开局！'
            : `还差 ${3 - table.seatedPlayers.size} 人即可发牌开局。`;
        return {
            handled: true,
            publicReply: `🪑 [#${seatNo} ${who}] 已上桌！（当前 ${table.seatedPlayers.size} 人：${roster}）${readyNote}`,
        };
    }
}
function leaveTable({ hasDotPrefix, body, table, uid, who, sessionKey, cfg, isOwner, ops: { destroyTable, touchTableTimer, disbandTable, persistActiveTables }, }) {
    // 退桌 / 下桌
    const isLeaveCmd = hasDotPrefix
        ? /^(?:退桌|下桌|退出桌游|leave)$/i.test(body)
        : Boolean(table) && /^(?:退桌|下桌|退出桌游)$/i.test(body);
    if (isLeaveCmd) {
        if (!table)
            return { handled: false };
        const leaving = table.seatedPlayers.get(uid);
        if (!leaving) {
            return { handled: true, publicReply: `ℹ️ ${who} 你当前不在牌桌上，无需退桌。` };
        }
        table.seatedPlayers.delete(uid);
        if (table.seatedPlayers.size === 0) {
            destroyTable(sessionKey);
            return { handled: true, publicReply: `🪑 ${who} 已退桌，场上已无在座玩家，牌桌自动关闭。` };
        }
        if (table.hostId === uid) {
            const nextHost = [...table.seatedPlayers.values()].sort((a, b) => a.seatNo - b.seatNo)[0];
            table.hostId = nextHost.userId;
            table.hostName = nextHost.name;
        }
        touchTableTimer(table, cfg);
        if (table.gameType === 'undercover' && table.phase !== 'lobby') {
            table.votes.delete(uid);
            const aliveList = [...table.seatedPlayers.values()].filter((p) => p.alive);
            const aliveUndercovers = aliveList.filter((p) => p.role === 'undercover').length;
            const aliveBlanks = aliveList.filter((p) => p.role === 'blank').length;
            const aliveCivilians = aliveList.filter((p) => p.role === 'civilian').length;
            if ((aliveUndercovers === 0 && aliveBlanks === 0) || aliveUndercovers + aliveBlanks >= aliveCivilians) {
                const disband = disbandTable(sessionKey, {
                    reason: 'player_left_end',
                    actorName: `${who} 退桌触发结算`,
                });
                return { handled: true, publicReply: disband.publicReply };
            }
            if (table.phase === 'describe') {
                const idx = table.turnOrder.indexOf(uid);
                if (idx >= 0) {
                    table.turnOrder.splice(idx, 1);
                    if (idx < table.turnCursor)
                        table.turnCursor -= 1;
                    if (table.turnCursor >= table.turnOrder.length) {
                        table.phase = 'vote';
                        table.votes.clear();
                        persistActiveTables();
                        return {
                            handled: true,
                            publicReply: `🪑 #${leaving.seatNo} ${who} 已退桌，本轮描述已全部完成，进入投票环节！请发送「投 座号」投票。`,
                        };
                    }
                    persistActiveTables();
                    const cur = table.seatedPlayers.get(table.turnOrder[table.turnCursor]);
                    return {
                        handled: true,
                        publicReply: `🪑 #${leaving.seatNo} ${who} 已退桌，当前请 [#${cur.seatNo} ${cur.name}] 继续描述：`,
                    };
                }
            }
        }
        return {
            handled: true,
            publicReply: `🪑 #${leaving.seatNo} ${who} 已退桌（剩余 ${table.seatedPlayers.size} 人在座）。`,
        };
    }
    // 散桌
    const isDisbandCmd = hasDotPrefix
        ? /^(?:散桌|结束桌游|关闭牌桌)$/i.test(body)
        : Boolean(table) && /^(?:散桌|结束桌游|关闭牌桌)$/i.test(body);
    if (isDisbandCmd) {
        if (!table) {
            return { handled: true, publicReply: 'ℹ️ 当前没有进行中的桌游牌桌。' };
        }
        if (!isOwner && table.hostId !== uid && !table.seatedPlayers.has(uid)) {
            return {
                handled: true,
                publicReply: `⚠️ 仅房主（${table.hostName}）、在座玩家或群管理员可执行 .散桌。`,
            };
        }
        const res = disbandTable(sessionKey, { reason: 'command', actorName: who });
        return { handled: true, publicReply: res.publicReply };
    }
}
function playBomb({ table, uid, raw, cfg, sessionKey, ops: { isOocRemark, touchTableTimer, destroyTable }, }) {
    const isSeated = table.seatedPlayers.has(uid);
    if (!isSeated || isOocRemark(raw))
        return { handled: false };
    const numM = /^[.。]?\s*(?:猜\s*[:：]?\s*)?(\d{1,6})$/.exec(raw);
    if (!numM)
        return { handled: false };
    const guess = Number(numM[1]);
    const player = table.seatedPlayers.get(uid);
    if (guess < table.lowBound || guess > table.highBound) {
        touchTableTimer(table, cfg);
        return {
            handled: true,
            publicReply: `⚠️ [#${player.seatNo} ${player.name}] 请输入当前有效区间 [${table.lowBound} ~ ${table.highBound}] 内的数字！`,
        };
    }
    table.questionCount += 1;
    if (guess === table.bombNumber) {
        const totalTries = table.questionCount;
        destroyTable(sessionKey);
        return {
            handled: true,
            publicReply: [
                `💥【数字炸弹引爆】轰！！[#${player.seatNo} ${player.name}] 在第 ${totalTries} 次报数精准踩中了隐藏炸弹【${guess}】！`,
                '（本局牌桌已自动结算关闭，入座分流已解除）',
            ].join('\n'),
        };
    }
    if (guess < table.bombNumber) {
        table.lowBound = Math.max(table.lowBound, guess + 1);
    }
    else {
        table.highBound = Math.min(table.highBound, guess - 1);
    }
    touchTableTimer(table, cfg);
    if (table.lowBound === table.highBound) {
        const doomed = table.lowBound;
        destroyTable(sessionKey);
        return {
            handled: true,
            publicReply: [
                `🎯 [#${player.seatNo} ${player.name}] 报出 ${guess} 极限擦边逃生！区间已被彻底锁死在唯一炸弹数字【${doomed}】！`,
                `🏆 安全缩圈完美收官（共 ${table.questionCount} 次报数，牌桌自动散桌）！`,
            ].join('\n'),
        };
    }
    return {
        handled: true,
        publicReply: `💣 [#${player.seatNo} ${player.name}] 报数 ${guess} 安全！新区间缩紧为 👉 [${table.lowBound} ~ ${table.highBound}]`,
    };
}
function controlSoup({ hasDotPrefix, allowPrefixless, raw, table, cfg, isSeated, isOwner, uid, sessionKey, who, ops: { touchTableTimer, formatSoupCard, pickSoup, disbandTable }, }) {
    // 点号专属指令（.汤面 / .提示 / .换汤 / .公布汤底 / .问 / .猜；开启免点号时也支持精准短词）
    if (hasDotPrefix || allowPrefixless) {
        const body = hasDotPrefix ? raw.slice(1).trim() : raw;
        if (hasDotPrefix ? /^(?:汤面|线索)$/i.test(body) : /^汤面$/i.test(body)) {
            touchTableTimer(table, cfg);
            return {
                handled: true,
                publicReply: formatSoupCard(table, { header: '🐢【海龟汤汤面回顾】' }),
            };
        }
        if (hasDotPrefix ? /^(?:提示|hint)$/i.test(body) : /^提示$/i.test(body)) {
            if (!isSeated && !isOwner) {
                return { handled: true, publicReply: '🪑 请先发送「.上桌」加入牌桌后再请求线索提示哦～' };
            }
            const hints = table.soup.hints || [];
            if (!hints.length) {
                touchTableTimer(table, cfg);
                return {
                    handled: true,
                    publicReply: '💡 本题未附带额外提示线索，试试从人物身份、身体特征或环境误会切入提问！',
                };
            }
            if (table.hintsUsed >= hints.length) {
                touchTableTimer(table, cfg);
                const allHints = hints.map((h, i) => `💡 提示${i + 1}：${h}`).join('\n');
                return {
                    handled: true,
                    publicReply: `💡 本题全部 ${hints.length} 条提示均已揭晓：\n${allHints}`,
                };
            }
            table.hintsUsed += 1;
            touchTableTimer(table, cfg);
            const hintText = hints[table.hintsUsed - 1];
            return {
                handled: true,
                publicReply: `💡【海龟汤提示 ${table.hintsUsed}/${hints.length}】${hintText}`,
            };
        }
        const swapM = /^换汤(?:\s+(.*))?$/i.exec(body);
        if (swapM) {
            if (!isOwner && table.hostId !== uid) {
                return { handled: true, publicReply: `⚠️ 仅房主（${table.hostName}）或管理员可操作 .换汤。` };
            }
            table.soup = pickSoup(sessionKey, String(swapM[1] || '').trim());
            table.questionCount = 0;
            table.hintsUsed = 0;
            table.history = [];
            touchTableTimer(table, cfg);
            return {
                handled: true,
                publicReply: formatSoupCard(table, { header: '🐢【已更换新海龟汤】' }),
            };
        }
        if (hasDotPrefix ? /^(?:公布汤底|揭晓汤底|汤底|投降)$/i.test(body) : /^(?:公布汤底|揭晓汤底)$/i.test(body)) {
            if (!isSeated && !isOwner) {
                return { handled: true, publicReply: '⚠️ 仅在座玩家或管理员可以公布汤底结案哦。' };
            }
            const res = disbandTable(sessionKey, { reason: 'reveal', actorName: who });
            return { handled: true, publicReply: res.publicReply };
        }
        if (hasDotPrefix && !isSeated && /^(?:问|提问|猜|破案)(?:\s|[:：])/.test(body)) {
            return {
                handled: true,
                publicReply: `🪑 ${who} 你还未入座本局海龟汤，先发送「.上桌」加入牌桌即可提问破案（未入座聊天不会触发汤主判定）。`,
            };
        }
    }
}
function playSoup({ isSeated, raw, table, uid, cfg, sessionKey, aiHostAvailable, ops: { isOocRemark, touchTableTimer, destroyTable }, }) {
    // 核心支柱 1：未入座旁观群友正常水群 -> 100% 放行零打扰！
    if (!isSeated)
        return { handled: false };
    // 入座玩家以括号开头说场外话或发其他点号骰子指令 -> 100% 放行！
    if (isOocRemark(raw))
        return { handled: false };
    if ((raw[0] === '.' || raw[0] === '。') &&
        !/^[.。]\s*(?:问|提问|猜|破案|还原|汤底是)(?:\s|[:：])/i.test(raw)) {
        return { handled: false };
    }
    const player = table.seatedPlayers.get(uid);
    // 显式破案猜测：猜：... / .猜 ... / 破案：...
    const guessM = /^[.。]?\s*(?:猜|破案|还原|汤底是)\s*[:：]?\s*(.+)$/is.exec(raw);
    if (guessM) {
        const guessText = guessM[1].trim();
        if (!guessText)
            return { handled: true, publicReply: '⚠️ 请在「猜：」后面写下你推理出的事件真相！' };
        table.questionCount += 1;
        touchTableTimer(table, cfg);
        const sol = matchesSoupSolution(table.soup, guessText);
        if (sol.solved) {
            const soup = table.soup;
            const qCount = table.questionCount;
            const hUsed = table.hintsUsed;
            destroyTable(sessionKey);
            return {
                handled: true,
                publicReply: [
                    `🎉【汤底揭晓】恭喜 [#${player.seatNo} ${player.name}] 一举推理出《${soup.title}》核心真相！（共 ${qCount} 问 · 提示 ${hUsed}/${soup.hints.length}）`,
                    `📖 完整汤底：${soup.bottom}`,
                    '（本局牌桌已圆满散桌，入座分流已解除）',
                ].join('\n'),
            };
        }
        if (aiHostAvailable) {
            const directive = [
                `【海龟汤汤主破案裁定】当前汤目：《${table.soup.title}》`,
                `汤面：${table.soup.surface}`,
                `隐藏汤底（未破案前严禁剧透）：${table.soup.bottom}`,
                `入座侦探 [#${player.seatNo} ${player.name}] 提交了破案还原：「${guessText}」（第 ${table.questionCount} 问）。`,
                '请比对汤底：若已还原出核心因果真相，必须在回复最开头加上「【汤底揭晓】」并用你的人设口吻祝贺并讲述完整真相（宿主检测到【汤底揭晓】会自动结案散桌）；若尚缺关键反转或方向有误，请简短指出“很接近了但还差关键原因”或“方向不对”，切勿直接剧透汤底！',
            ].join('\n');
            return { handled: true, aiHostDirective: directive };
        }
        return {
            handled: true,
            publicReply: `🔍【汤主破案判定】#${player.seatNo} ${player.name} 的推演还未拼齐全部关键真相${sol.totalGroups ? `（已命中 ${sol.hitGroups}/${sol.totalGroups} 处核心要素）` : ''}，可继续用「问：...」缩小范围或发送「.提示」！`,
        };
    }
    // 入座提问：问：... / .问 ... 或带明显疑问特征的直接推理句
    const explicitQM = /^[.。]?\s*(?:问|提问)\s*[:：]?\s*(.+)$/is.exec(raw);
    const questionText = explicitQM ? explicitQM[1].trim() : looksLikeSoupQuestion(raw) ? raw : '';
    if (!questionText) {
        return { handled: false };
    }
    table.questionCount += 1;
    table.history.push({ seatNo: player.seatNo, name: player.name, q: questionText });
    if (table.history.length > 24)
        table.history.shift();
    touchTableTimer(table, cfg);
    if (aiHostAvailable) {
        const directive = [
            `【海龟汤汤主裁定】当前汤目：《${table.soup.title}》`,
            `汤面：${table.soup.surface}`,
            `隐藏汤底（严禁提前剧透）：${table.soup.bottom}`,
            `入座侦探 [#${player.seatNo} ${player.name}] 第 ${table.questionCount} 问：「${questionText}」`,
            '裁定规则：请严格依据汤底给出「是」「不是」「无关」或「是也不是」的明确判定，可带半句符合你角色人设的轻快微评但绝不能剧透未猜出的汤底；唯有当玩家这句话已经把核心真相完整猜穿时，在回复最开头加上「【汤底揭晓】」并揭晓真相。',
        ].join('\n');
        return { handled: true, aiHostDirective: directive };
    }
    const localJudge = judgeSoupLocally(table.soup, questionText);
    if (localJudge.solved) {
        const soup = table.soup;
        const qCount = table.questionCount;
        destroyTable(sessionKey);
        return {
            handled: true,
            publicReply: [
                `🎉【汤底揭晓】恭喜 [#${player.seatNo} ${player.name}] 在第 ${qCount} 问直接一锤定音猜穿《${soup.title}》真相！`,
                `📖 完整汤底：${soup.bottom}`,
                '（本局牌桌已圆满散桌，入座分流已解除）',
            ].join('\n'),
        };
    }
    return {
        handled: true,
        publicReply: `🐢【第 ${table.questionCount} 问】#${player.seatNo} ${player.name}：「${questionText}」\n👉 汤主裁定：${localJudge.verdict}`,
    };
}
