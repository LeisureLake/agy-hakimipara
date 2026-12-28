import { randomInt } from 'node:crypto';
function shuffleWithCrypto(items) {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i -= 1) {
        const j = randomInt(0, i + 1);
        const tmp = arr[i];
        arr[i] = arr[j];
        arr[j] = tmp;
    }
    return arr;
}
function createEliminationResolver({ persistActiveTables, destroyTable }) {
    function resolveUndercoverEliminationAndCheckWin(table, eliminatedPlayer, voteSummaryLines) {
        eliminatedPlayer.alive = false;
        const aliveList = [...table.seatedPlayers.values()].filter((p) => p.alive);
        const aliveUndercovers = aliveList.filter((p) => p.role === 'undercover').length;
        const aliveBlanks = aliveList.filter((p) => p.role === 'blank').length;
        const aliveCivilians = aliveList.filter((p) => p.role === 'civilian').length;
        const allInfiltratorsOut = aliveUndercovers === 0 && aliveBlanks === 0;
        const infiltratorsOverpower = aliveUndercovers + aliveBlanks >= aliveCivilians;
        if (allInfiltratorsOut || infiltratorsOverpower) {
            const winBanner = allInfiltratorsOut
                ? '🏆【平民阵营胜利】所有潜伏者均已被找出！'
                : '🕵️【卧底阵营胜利】卧底成功潜伏到了最后！';
            const revealRows = [...table.seatedPlayers.values()]
                .sort((a, b) => a.seatNo - b.seatNo)
                .map((p) => {
                const rLabel = p.role === 'undercover' ? '卧底' : p.role === 'blank' ? '白板' : '平民';
                return `#${p.seatNo} ${p.name} [${rLabel}${p.alive ? '·存活' : '·出局'}]`;
            });
            destroyTable(table.sessionKey);
            return [
                ...voteSummaryLines,
                `📢 [#${eliminatedPlayer.seatNo} ${eliminatedPlayer.name}] 得票最高出局！`,
                winBanner,
                `🔑 词底揭晓：平民词【${table.pair.civilianWord}】｜卧底词【${table.pair.undercoverWord}】`,
                `🎭 全员身份：${revealRows.join(' · ')}`,
                '（牌桌已自动结算关闭，群聊恢复常态）',
            ].join('\n');
        }
        table.round += 1;
        table.phase = 'describe';
        const aliveOrdered = aliveList.sort((a, b) => a.seatNo - b.seatNo);
        const startOffset = table.round % aliveOrdered.length;
        table.turnOrder = [...aliveOrdered.slice(startOffset), ...aliveOrdered.slice(0, startOffset)].map((p) => p.userId);
        table.turnCursor = 0;
        table.roundDescriptions = [];
        table.votes.clear();
        table.hadTieThisRound = false;
        table.tieCandidates = null;
        persistActiveTables();
        const firstSpeaker = table.seatedPlayers.get(table.turnOrder[0]);
        const roleTag = eliminatedPlayer.role === 'undercover' ? '潜伏者之一' : '场上玩家';
        return [
            ...voteSummaryLines,
            `📢 [#${eliminatedPlayer.seatNo} ${eliminatedPlayer.name}]（${roleTag}）得票最高出局！场上还剩 ${aliveOrdered.length} 人，胜负未分！`,
            `🔄 进入第 ${table.round} 轮描述，请 [#${firstSpeaker.seatNo} ${firstSpeaker.name}] 先发言：`,
        ].join('\n');
    }
    return resolveUndercoverEliminationAndCheckWin;
}
function createVoteCounter(input) {
    const { persistActiveTables } = input;
    const resolveUndercoverEliminationAndCheckWin = createEliminationResolver(input);
    function tallyUndercoverVotes(table) {
        const alivePlayers = [...table.seatedPlayers.values()]
            .filter((p) => p.alive)
            .sort((a, b) => a.seatNo - b.seatNo);
        const tally = new Map();
        const voteLog = [];
        for (const voter of alivePlayers) {
            const targetSeat = table.votes.get(voter.userId);
            if (!targetSeat || targetSeat === 0) {
                voteLog.push(`#${voter.seatNo}→弃票`);
                continue;
            }
            voteLog.push(`#${voter.seatNo}→#${targetSeat}`);
            tally.set(targetSeat, (tally.get(targetSeat) || 0) + 1);
        }
        const summaryHeader = `🗳️【第 ${table.round} 轮开票】${voteLog.join(' · ')}`;
        if (tally.size === 0) {
            table.round += 1;
            table.phase = 'describe';
            table.turnOrder = alivePlayers.map((p) => p.userId);
            table.turnCursor = 0;
            table.roundDescriptions = [];
            table.votes.clear();
            table.hadTieThisRound = false;
            table.tieCandidates = null;
            persistActiveTables();
            const first = alivePlayers[0];
            return [
                summaryHeader,
                `⚖️ 本轮全员弃票无人出局，直接进入第 ${table.round} 轮描述！请 [#${first.seatNo} ${first.name}] 发言：`,
            ].join('\n');
        }
        let maxVotes = 0;
        for (const c of tally.values()) {
            if (c > maxVotes)
                maxVotes = c;
        }
        const topSeats = [...tally.entries()]
            .filter(([, c]) => c === maxVotes)
            .map(([seatNo]) => seatNo)
            .sort((a, b) => a - b);
        if (topSeats.length > 1) {
            const tiedNames = topSeats
                .map((sn) => [...table.seatedPlayers.values()].find((p) => p.seatNo === sn))
                .filter((p) => !!p)
                .map((p) => `#${p.seatNo} ${p.name}`)
                .join('、');
            if (!table.hadTieThisRound) {
                table.hadTieThisRound = true;
                table.tieCandidates = topSeats;
                table.votes.clear();
                persistActiveTables();
                return [
                    summaryHeader,
                    `⚖️ 出现最高票平票（${tiedNames} 各 ${maxVotes} 票）！开启一轮 PK 复投：请存活玩家在 [${topSeats.map((s) => `#${s}`).join(' / ')}] 中重新发送「投 座号」（再次平票则无人出局进入下一轮）。`,
                ].join('\n');
            }
            table.round += 1;
            table.phase = 'describe';
            table.turnOrder = alivePlayers.map((p) => p.userId);
            table.turnCursor = 0;
            table.roundDescriptions = [];
            table.votes.clear();
            table.hadTieThisRound = false;
            table.tieCandidates = null;
            persistActiveTables();
            const first = alivePlayers[0];
            return [
                summaryHeader,
                `⚖️ PK 复投依然平票（${tiedNames}），本轮平安夜无人出局！直接进入第 ${table.round} 轮描述，请 [#${first.seatNo} ${first.name}] 发言：`,
            ].join('\n');
        }
        const outSeat = topSeats[0];
        const outPlayer = [...table.seatedPlayers.values()].find((p) => p.seatNo === outSeat);
        return resolveUndercoverEliminationAndCheckWin(table, outPlayer, [summaryHeader]);
    }
    return tallyUndercoverVotes;
}
export function createTabletopElimination(input) {
    const { findActiveUndercoverTableForUser, touchTableTimer } = input;
    const tallyUndercoverVotes = createVoteCounter(input);
    function handlePrivateDmMessage({ raw, uid, cfg }) {
        const ucTable = findActiveUndercoverTableForUser(uid, cfg);
        if (!ucTable)
            return { handled: false };
        const player = ucTable.seatedPlayers.get(uid);
        if (!player)
            return { handled: false };
        if (/^[.。]?(?:查词|我的词|看词|底词)$/i.test(raw)) {
            if (ucTable.phase === 'lobby') {
                return {
                    handled: true,
                    publicReply: `🪑 你已在群（${ucTable.sessionKey}）入座 #${player.seatNo}，当前还在等待房主发送 .发牌 开局。`,
                };
            }
            const wordText = player.role === 'blank' ? '【白板】（本局无底词，请听大家描述顺势伪装）' : `【${player.word}】`;
            return {
                handled: true,
                publicReply: `🃏 你在（${ucTable.sessionKey}）的座号是 #${player.seatNo}，本局底词为：${wordText}`,
            };
        }
        const dmVoteMatch = /^[.。]?(?:投票?|vote)\s*#?(\d+|弃票)$/i.exec(raw) || (/^弃票$/.test(raw) ? [raw, '弃票'] : null);
        if (dmVoteMatch && ucTable.phase === 'vote') {
            if (!player.alive) {
                return { handled: true, publicReply: '⚠️ 你在本局已出局，无法参与投票哦。' };
            }
            const arg = dmVoteMatch[1];
            const targetSeat = arg === '弃票' || arg === '0' ? 0 : Number(arg);
            if (targetSeat !== 0) {
                const targetPlayer = [...ucTable.seatedPlayers.values()].find((p) => p.seatNo === targetSeat);
                if (!targetPlayer || !targetPlayer.alive) {
                    return {
                        handled: true,
                        publicReply: `⚠️ 座号 #${targetSeat} 不存在或已出局，请投给存活座号。`,
                    };
                }
                if (targetPlayer.userId === uid) {
                    return { handled: true, publicReply: '⚠️ 不能投给自己哦，请选择其他存活座号或发「弃票」。' };
                }
                if (Array.isArray(ucTable.tieCandidates) && !ucTable.tieCandidates.includes(targetSeat)) {
                    return {
                        handled: true,
                        publicReply: `⚠️ 当前为平票 PK 轮，只能在 ${ucTable.tieCandidates.map((s) => `#${s}`).join(' / ')} 中选择投票。`,
                    };
                }
            }
            ucTable.votes.set(uid, targetSeat);
            touchTableTimer(ucTable, cfg);
            const aliveCount = [...ucTable.seatedPlayers.values()].filter((p) => p.alive).length;
            if (ucTable.votes.size >= aliveCount) {
                const groupBroadcast = tallyUndercoverVotes(ucTable);
                return {
                    handled: true,
                    targetSessionKey: ucTable.sessionKey,
                    publicReply: groupBroadcast,
                    privateReplies: [
                        {
                            userId: uid,
                            seatNo: player.seatNo,
                            name: player.name,
                            text: `✅ 已记录你的暗投（${targetSeat === 0 ? '弃票' : `#${targetSeat}`}），全员投票完毕，结果已在群内揭晓！`,
                        },
                    ],
                };
            }
            return {
                handled: true,
                publicReply: `✅ 已记录你的私聊暗投（${targetSeat === 0 ? '弃票' : `#${targetSeat}`}），当前投票进度 ${ucTable.votes.size}/${aliveCount}。`,
            };
        }
        return { handled: false };
    }
    return { tallyUndercoverVotes, handlePrivateDmMessage };
}
function dealCards({ hasDotPrefix, body, table, isSeated, isOwner, pickUndercoverPair, sessionKey, touchTableTimer, cfg, }) {
    if (hasDotPrefix ? /^(?:发牌|开局|开始)$/i.test(body) : table.phase === 'lobby' && /^发牌$/i.test(body)) {
        if (table.phase !== 'lobby') {
            return { handled: true, publicReply: '⚠️ 本局已经发牌开局啦！' };
        }
        if (!isSeated && !isOwner) {
            return { handled: true, publicReply: '⚠️ 请先发送 .上桌 入座后再发牌开局。' };
        }
        const players = [...table.seatedPlayers.values()].sort((a, b) => a.seatNo - b.seatNo);
        if (players.length < 3) {
            return {
                handled: true,
                publicReply: `⚠️「谁是卧底」至少需要 3 名玩家入座（当前 ${players.length} 人），快喊群友发「.上桌」加入吧！`,
            };
        }
        const pair = pickUndercoverPair(sessionKey, table.categoryFilter);
        table.pair = pair;
        const total = players.length;
        const undercoverCount = total >= 6 ? 2 : 1;
        const blankCount = table.enableBlank && total >= 4 ? 1 : 0;
        const indices = shuffleWithCrypto(players.map((_, idx) => idx));
        const ucSet = new Set(indices.slice(0, undercoverCount));
        const blankSet = new Set(indices.slice(undercoverCount, undercoverCount + blankCount));
        const privateReplies = [];
        players.forEach((p, idx) => {
            p.alive = true;
            if (ucSet.has(idx)) {
                p.role = 'undercover';
                p.word = pair.undercoverWord;
            }
            else if (blankSet.has(idx)) {
                p.role = 'blank';
                p.word = '';
            }
            else {
                p.role = 'civilian';
                p.word = pair.civilianWord;
            }
            const cardMsg = p.role === 'blank'
                ? `🕵️【谁是卧底 · 私密发牌】你的座号是 #${p.seatNo}，本局你抽到了【白板】（没有底词，请听大家描述顺势伪装）！`
                : `🕵️【谁是卧底 · 私密发牌】你的座号是 #${p.seatNo}（词库分类：${pair.category}），你的底词是：【${p.word}】（请勿直报底词；忘记可私聊回复 .查词）`;
            privateReplies.push({
                userId: p.userId,
                seatNo: p.seatNo,
                name: p.name,
                isDealCard: true,
                text: cardMsg,
            });
        });
        const startIdx = randomInt(0, players.length);
        const ordered = [...players.slice(startIdx), ...players.slice(0, startIdx)];
        table.phase = 'describe';
        table.round = 1;
        table.turnOrder = ordered.map((p) => p.userId);
        table.turnCursor = 0;
        table.roundDescriptions = [];
        table.votes.clear();
        table.hadTieThisRound = false;
        table.tieCandidates = null;
        touchTableTimer(table, cfg);
        const firstSpeaker = ordered[0];
        const compDesc = `${total - undercoverCount - blankCount} 平民 + ${undercoverCount} 卧底${blankCount ? ' + 1 白板' : ''}`;
        const seatLine = players.map((p) => `#${p.seatNo} ${p.name}`).join(' → ');
        return {
            handled: true,
            privateReplies,
            publicReply: [
                `🃏【谁是卧底 · 发牌完毕】配置：${compDesc}（分类：${pair.category}）`,
                `🪑 座位：${seatLine}`,
                '📩 底词已通过私聊秘密下发（若因非好友未收到私聊，可直接私戳机器人发送「.查词」0-Token 获取）！',
                `🎙️ 第 1 轮描述开始！请 [#${firstSpeaker.seatNo} ${firstSpeaker.name}] 先发言（直接说话或发「描述：...」，括号开头（...）为场外话不消耗回合）：`,
            ].join('\n'),
        };
    }
}
function controlRound({ body, table, isSeated, uid, hasDotPrefix, isOwner, touchTableTimer, cfg, tallyUndercoverVotes, }) {
    if (/^(?:查词|我的词|看词|底词)$/i.test(body)) {
        if (!isSeated)
            return { handled: false };
        const p = table.seatedPlayers.get(uid);
        if (table.phase === 'lobby') {
            return {
                handled: true,
                publicReply: `🪑 #${p.seatNo} ${p.name} 当前还在等待房主发送 .发牌 开局哦。`,
            };
        }
        const secretText = p.role === 'blank'
            ? `🕵️ 你在本局（#${p.seatNo}）抽到的是：【白板】`
            : `🕵️ 你在本局（#${p.seatNo}）的底词是：【${p.word}】`;
        return {
            handled: true,
            publicReply: `🤫 为防群内泄密，已将 [#${p.seatNo} ${p.name}] 的底词重新私聊发送！（也可直接在私聊窗口发 .查词）`,
            privateReplies: [{ userId: uid, seatNo: p.seatNo, name: p.name, isDealCard: true, text: secretText }],
        };
    }
    if ((hasDotPrefix ? /^(?:跳过|skip)$/i.test(body) : /^跳过$/i.test(body)) && table.phase === 'describe') {
        if (!isOwner && table.hostId !== uid) {
            return { handled: true, publicReply: `⚠️ 仅房主（${table.hostName}）或管理员可执行 .跳过。` };
        }
        const skippedUid = table.turnOrder[table.turnCursor];
        const skippedP = table.seatedPlayers.get(skippedUid);
        table.roundDescriptions.push({
            seatNo: skippedP?.seatNo || 0,
            name: skippedP?.name || '玩家',
            text: '（超时跳过）',
        });
        table.turnCursor += 1;
        if (table.turnCursor >= table.turnOrder.length) {
            table.phase = 'vote';
            table.votes.clear();
            touchTableTimer(table, cfg);
            const recap = table.roundDescriptions.map((d) => `  #${d.seatNo} ${d.name}：${d.text}`).join('\n');
            return {
                handled: true,
                publicReply: `⏭️ 已跳过 #${skippedP?.seatNo}，本轮全员描述完毕！\n📝 第 ${table.round} 轮发言汇总：\n${recap}\n🗳️ 进入投票环节！请存活玩家发送「投 座号」（如：投 2，或私聊机器人暗投）。`,
            };
        }
        touchTableTimer(table, cfg);
        const nextP = table.seatedPlayers.get(table.turnOrder[table.turnCursor]);
        return {
            handled: true,
            publicReply: `⏭️ 已跳过 [#${skippedP?.seatNo} ${skippedP?.name}]，接下来请 [#${nextP.seatNo} ${nextP.name}] 描述：`,
        };
    }
    if (/^(?:结算投票|开票)$/i.test(body) && table.phase === 'vote') {
        if (!isOwner && table.hostId !== uid) {
            return {
                handled: true,
                publicReply: `⚠️ 仅房主（${table.hostName}）或管理员可强制提前开票。`,
            };
        }
        touchTableTimer(table, cfg);
        return { handled: true, publicReply: tallyUndercoverVotes(table) };
    }
}
export function handleUndercoverTurn(input) {
    const { table, uid, hasDotPrefix, allowPrefixless, raw, isOocRemark } = input;
    const isSeated = table.seatedPlayers.has(uid);
    // 点号专属控制指令（.发牌 / .查词 / .跳过 / .结算投票；开启免点号时也支持精准短词）
    if (hasDotPrefix || allowPrefixless) {
        const body = hasDotPrefix ? raw.slice(1).trim() : raw;
        const command = { ...input, body, isSeated };
        const result = dealCards(command) ?? controlRound(command);
        if (result)
            return result;
    }
    // 未入座旁观群友正常聊天 -> 100% 原样放行！
    if (!isSeated)
        return { handled: false };
    // 场外括号发言或其他非桌游点号指令 -> 100% 放行！
    if (isOocRemark(raw))
        return { handled: false };
    if ((raw[0] === '.' || raw[0] === '。') &&
        !/^[.。]\s*(?:描述|发言|投票?|vote|弃票)(?:\s|[:：]|#|\d|$)/i.test(raw)) {
        return { handled: false };
    }
    const player = table.seatedPlayers.get(uid);
    return describe(input, player) ?? vote(input, player) ?? { handled: false };
}
function describe({ table, raw, uid, touchTableTimer, cfg }, player) {
    // 描述阶段
    if (table.phase === 'describe') {
        const explicitDescM = /^[.。]?\s*(?:描述|发言)\s*[:：]?\s*(.+)$/is.exec(raw);
        if (!player.alive) {
            if (explicitDescM) {
                return {
                    handled: true,
                    publicReply: `🤫 #${player.seatNo} ${player.name} 你已出局，请保持观战勿剧透底词哦～`,
                };
            }
            return { handled: false };
        }
        const currentSpeakerUid = table.turnOrder[table.turnCursor];
        if (uid !== currentSpeakerUid) {
            if (explicitDescM) {
                const curP = table.seatedPlayers.get(currentSpeakerUid);
                return {
                    handled: true,
                    publicReply: `⏳ 还没轮到你哦，当前请 [#${curP?.seatNo} ${curP?.name}] 先描述！`,
                };
            }
            return { handled: false };
        }
        const descText = (explicitDescM ? explicitDescM[1] : raw).trim().slice(0, 140);
        if (!descText)
            return { handled: false };
        const leakedWarn = player.word && descText.includes(player.word) ? '（⚠️ 警告：发言中直接包含了自身底词！）' : '';
        table.roundDescriptions.push({
            seatNo: player.seatNo,
            name: player.name,
            text: `${descText}${leakedWarn}`,
        });
        table.turnCursor += 1;
        if (table.turnCursor < table.turnOrder.length) {
            touchTableTimer(table, cfg);
            const nextP = table.seatedPlayers.get(table.turnOrder[table.turnCursor]);
            return {
                handled: true,
                publicReply: `📝 已记录 [#${player.seatNo} ${player.name}] 的描述${leakedWarn}！\n👉 下一位请 [#${nextP.seatNo} ${nextP.name}] 描述：`,
            };
        }
        table.phase = 'vote';
        table.votes.clear();
        touchTableTimer(table, cfg);
        const recap = table.roundDescriptions.map((d) => `  #${d.seatNo} ${d.name}：${d.text}`).join('\n');
        return {
            handled: true,
            publicReply: [
                `📝 第 ${table.round} 轮全员描述完毕！发言汇总：`,
                recap,
                '🗳️ 现在进入投票环节！请存活玩家发送「投 座号」（例如：投 2、.投 2、弃票，也支持私聊机器人发送「投 2」暗投）。',
            ].join('\n'),
        };
    }
}
function vote({ table, raw, uid, touchTableTimer, cfg, mentions, tallyUndercoverVotes }, player) {
    // 投票阶段
    if (table.phase === 'vote') {
        let targetSeat = null;
        if (/^[.。]?\s*弃票$/i.test(raw)) {
            targetSeat = 0;
        }
        else {
            const voteSeatM = /^[.。]?\s*(?:投票?|vote)\s*[:：]?\s*#?(\d+|弃票)\s*$/i.exec(raw);
            if (voteSeatM) {
                targetSeat = voteSeatM[1] === '弃票' ? 0 : Number(voteSeatM[1]);
            }
            else if (/^[.。]?\s*(?:投票?|vote)\b/i.test(raw) &&
                Array.isArray(mentions) &&
                mentions.length === 1) {
                const mentionedP = table.seatedPlayers.get(String(mentions[0].userId || '').trim());
                if (mentionedP)
                    targetSeat = mentionedP.seatNo;
            }
        }
        if (targetSeat === null) {
            return { handled: false };
        }
        if (!player.alive) {
            return {
                handled: true,
                publicReply: `⚠️ #${player.seatNo} ${player.name} 你已出局，无法参与投票。`,
            };
        }
        if (targetSeat !== 0) {
            const targetPlayer = [...table.seatedPlayers.values()].find((p) => p.seatNo === targetSeat);
            if (!targetPlayer || !targetPlayer.alive) {
                return {
                    handled: true,
                    publicReply: `⚠️ 座号 #${targetSeat} 不存在或已出局，请投给在场存活玩家。`,
                };
            }
            if (targetPlayer.userId === uid) {
                return { handled: true, publicReply: '⚠️ 不能投给自己哦，请投其他座号或发送「弃票」。' };
            }
            if (Array.isArray(table.tieCandidates) && !table.tieCandidates.includes(targetSeat)) {
                return {
                    handled: true,
                    publicReply: `⚠️ 当前为平票 PK 轮，只能在 [${table.tieCandidates.map((s) => `#${s}`).join(' / ')}] 中投票！`,
                };
            }
        }
        table.votes.set(uid, targetSeat);
        touchTableTimer(table, cfg);
        const alivePlayers = [...table.seatedPlayers.values()]
            .filter((p) => p.alive)
            .sort((a, b) => a.seatNo - b.seatNo);
        if (table.votes.size >= alivePlayers.length) {
            return { handled: true, publicReply: tallyUndercoverVotes(table) };
        }
        const waiting = alivePlayers
            .filter((p) => !table.votes.has(p.userId))
            .map((p) => `#${p.seatNo}`)
            .join('、');
        return {
            handled: true,
            publicReply: `🗳️ 已记录 [#${player.seatNo} ${player.name}] 投票（进度 ${table.votes.size}/${alivePlayers.length}，待投：${waiting}）。`,
        };
    }
}
