import { parseAllowedGroupIds } from './platform-key.js';
/**
 * 短局群聊桌游状态机引擎：海龟汤、谁是卧底 & 数字炸弹 (src/tabletop-games.js)
 *
 * 核心架构（三支柱 + 跨重启快照恢复）：
 * 1. 入座玩家分流（Seated Player Routing）：
 *    - 单会话单活跃牌桌，精准维护入座玩家集合（seatedPlayers）；
 *    - 未入座群友正常水群 100% 原样放行（{ handled: false }），零误触、零污染；
 *    - 入座玩家以括号 `(` / `（` 开头的发言视为场外话（OOC），同样原样放行。
 * 2. 15 分钟无操作自动散桌（Idle Auto-Disband）+ 活跃牌桌原子持久化（tabletop-active.json）：
 *    - 每次有效桌游交互刷新 lastActiveAt、顺延定时器并落盘快照，进程热重启后按剩余时间无缝续接牌桌；
 *    - 超时自动揭晓未完汤底/卧底词底/炸弹数字、立即清空入座分流表恢复正常群聊，并回调通知群内。
 * 3. 本地题库骨架（50 汤 + 120 组卧底词对 + JSON/YAML 自定义题包）：
 *    - 内置精选分级海龟汤题库与 8 大领域谁是卧底词对库；
 *    - 支持在 `<stateDir>/tabletop-packs/` 导入 `.json` / `.yaml` / `.yml` 自定义题包；
 *    - 全程使用 node:crypto randomInt 加密级真随机，零新依赖、零外部网络请求。
 */
import { fallbackChannel } from './runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { BUILTIN_TURTLE_SOUPS, BUILTIN_UNDERCOVER_PAIRS } from './tabletop-builtin-bank.js';
export { BUILTIN_TURTLE_SOUPS, BUILTIN_UNDERCOVER_PAIRS };
export const DEFAULT_TABLETOP_ENABLED_GAMES = Object.freeze({
    turtle_soup: true,
    undercover: true,
    number_bomb: true,
});
export const DEFAULT_TABLETOP_CONFIG = Object.freeze({
    enabled: false,
    allowGroups: [],
    idleTimeoutMinutes: 15,
    aiHost: true,
    enabledGames: DEFAULT_TABLETOP_ENABLED_GAMES,
    allowPrefixlessTrigger: false,
});
export function normalizeTabletopConfig(raw = {}, existing = DEFAULT_TABLETOP_CONFIG) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const prev = existing && typeof existing === 'object' ? existing : DEFAULT_TABLETOP_CONFIG;
    const prevGames = prev.enabledGames && typeof prev.enabledGames === 'object'
        ? prev.enabledGames
        : DEFAULT_TABLETOP_ENABLED_GAMES;
    const srcGames = src.enabledGames && typeof src.enabledGames === 'object' && !Array.isArray(src.enabledGames)
        ? src.enabledGames
        : null;
    const rawMin = src.idleTimeoutMinutes !== undefined
        ? Number(src.idleTimeoutMinutes)
        : Number(prev.idleTimeoutMinutes ?? 15);
    const idleTimeoutMinutes = Number.isFinite(rawMin) ? Math.min(60, Math.max(3, Math.round(rawMin))) : 15;
    const pickGameEnabled = (key) => {
        if (srcGames && srcGames[key] !== undefined)
            return Boolean(srcGames[key]);
        if (prevGames && prevGames[key] !== undefined)
            return Boolean(prevGames[key]);
        return true;
    };
    return {
        enabled: src.enabled !== undefined ? Boolean(src.enabled) : Boolean(prev.enabled),
        allowGroups: src.allowGroups !== undefined ? parseAllowedGroupIds(src.allowGroups) : parseAllowedGroupIds(prev.allowGroups),
        idleTimeoutMinutes,
        aiHost: src.aiHost !== undefined ? Boolean(src.aiHost) : prev.aiHost !== false,
        enabledGames: {
            turtle_soup: pickGameEnabled('turtle_soup'),
            undercover: pickGameEnabled('undercover'),
            number_bomb: pickGameEnabled('number_bomb'),
        },
        allowPrefixlessTrigger: src.allowPrefixlessTrigger !== undefined
            ? Boolean(src.allowPrefixlessTrigger)
            : Boolean(prev.allowPrefixlessTrigger),
    };
}
export function isTabletopGameEnabled(gameType, config = DEFAULT_TABLETOP_CONFIG) {
    const cfg = normalizeTabletopConfig(config);
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_TABLETOP_ENABLED_GAMES, gameType))
        return false;
    return cfg.enabledGames?.[gameType] !== false;
}
export function isTabletopSessionAllowed(sessionKey, config = DEFAULT_TABLETOP_CONFIG) {
    const cfg = normalizeTabletopConfig(config);
    if (!cfg.enabled)
        return false;
    const k = String(sessionKey || '').trim();
    if (!k)
        return false;
    if (!cfg.allowGroups.length)
        return true;
    const m = /^(?:(?:qq|wechat):)?group:(\d+)$/i.exec(k);
    if (m) {
        const gid = m[1];
        return cfg.allowGroups.includes(gid) || cfg.allowGroups.includes(k);
    }
    return false;
}
export function hasSoupReveal(text) {
    // The model snapshot converts full-width brackets to ASCII before the AI sees them.
    return /(?:【\s*汤底揭晓\s*】|\[\s*汤底揭晓\s*\])/.test(String(text ?? ''));
}
export function isOocRemark(text = '') {
    const s = String(text || '').trim();
    if (!s)
        return false;
    return s.startsWith('(') || s.startsWith('（') || /^【场外】/.test(s);
}
function gameDisplayName(gameType) {
    if (gameType === 'turtle_soup')
        return '海龟汤';
    if (gameType === 'undercover')
        return '谁是卧底';
    if (gameType === 'number_bomb')
        return '数字炸弹';
    return '桌游';
}
import { createTabletopPacks, createTabletopDraws, createTabletopTimeout } from './v5/tabletop-storage.js';
import { createTabletopElimination } from './v5/tabletop-undercover.js';
import { processTableTurn } from './v5/tabletop-turns.js';
function restoreVotes(entries) {
    const votes = new Map();
    if (!Array.isArray(entries))
        return votes;
    for (const entry of entries) {
        if (!Array.isArray(entry) || entry.length < 2)
            continue;
        const [voter, seat] = entry;
        if (typeof voter !== 'string' && typeof voter !== 'number')
            continue;
        if (typeof seat !== 'string' && typeof seat !== 'number')
            continue;
        if (String(voter) && Number.isFinite(Number(seat)))
            votes.set(String(voter), Number(seat));
    }
    return votes;
}
function restoreTables(activeSnapshotFile, tables, armExpiryTimer, persistActiveTables) {
    if (!activeSnapshotFile || !fs.existsSync(activeSnapshotFile))
        return;
    let hadExpired = false;
    try {
        const parsed = JSON.parse(fs.readFileSync(activeSnapshotFile, 'utf8'));
        const list = Array.isArray(parsed?.tables) ? parsed.tables : [];
        const now = Date.now();
        for (const raw of list) {
            if (!raw || typeof raw !== 'object' || !raw.sessionKey || !raw.gameType)
                continue;
            const expiresAt = Number(raw.expiresAt) || 0;
            if (expiresAt <= now) {
                hadExpired = true;
                continue;
            }
            const playerArr = Array.isArray(raw.seatedPlayers) ? raw.seatedPlayers : [];
            if (playerArr.length === 0)
                continue;
            const seatedMap = new Map();
            for (const p of playerArr) {
                if (p && p.userId)
                    seatedMap.set(String(p.userId), { ...p, userId: String(p.userId) });
            }
            if (seatedMap.size === 0)
                continue;
            const restored = {
                ...raw,
                seatedPlayers: seatedMap,
                votes: restoreVotes(raw.votes),
                idleTimer: null,
            };
            tables.set(restored.sessionKey, restored);
        }
        // Only schedule the authoritative record if the snapshot contains duplicate keys.
        for (const table of tables.values())
            armExpiryTimer(table, Number(table.expiresAt) - now);
    }
    catch {
        return;
    }
    if (hadExpired)
        persistActiveTables();
}
function createLifecycle(stateDir, options = {}) {
    const packsDir = stateDir ? path.join(stateDir, 'tabletop-packs') : '';
    const activeSnapshotFile = stateDir ? path.join(stateDir, 'tabletop-active.json') : '';
    const customPacks = new Map(); // id(fileName) -> { id, fileName, title, soups, pairs, updatedAt }
    const tables = new Map(); // sessionKey -> Table
    const recentHistory = new Map(); // sessionKey -> { soups: string[], pairs: string[] }
    let asyncNotifier = null;
    const { loadCustomPacksFromDisk, persistActiveTables, clearTableTimer, formatTimeoutDisbandReply } = createTabletopTimeout({ packsDir, customPacks, activeSnapshotFile, tables });
    function armExpiryTimer(table, delayMs) {
        clearTableTimer(table);
        const waitMs = Math.max(20, Math.round(Number(delayMs) || 900_000));
        table.idleTimer = setTimeout(() => {
            const current = tables.get(table.sessionKey);
            if (current !== table)
                return;
            tables.delete(table.sessionKey);
            table.idleTimer = null;
            persistActiveTables();
            const publicReply = formatTimeoutDisbandReply(table);
            if (typeof asyncNotifier === 'function') {
                void Promise.resolve(asyncNotifier({
                    sessionKey: table.sessionKey,
                    publicReply,
                    reason: 'idle_timeout',
                    gameType: table.gameType,
                })).catch((cause) => fallbackChannel.publish('tabletop:timeout:notify', cause));
            }
        }, waitMs);
        table.idleTimer.unref?.();
    }
    function touchTableTimer(table, cfg = DEFAULT_TABLETOP_CONFIG) {
        const now = Date.now();
        table.lastActiveAt = now;
        const cfgNorm = normalizeTabletopConfig(cfg);
        const timeoutMs = Number(options.idleTimeoutMsOverride) > 0
            ? Number(options.idleTimeoutMsOverride)
            : Number(table.customIdleTimeoutMs) > 0
                ? Number(table.customIdleTimeoutMs)
                : cfgNorm.idleTimeoutMinutes * 60_000;
        table.idleTimeoutMs = timeoutMs;
        table.expiresAt = now + timeoutMs;
        armExpiryTimer(table, timeoutMs);
        persistActiveTables();
    }
    loadCustomPacksFromDisk();
    restoreTables(activeSnapshotFile, tables, armExpiryTimer, persistActiveTables);
    const packs = createTabletopPacks({ customPacks, packsDir });
    const draws = createTabletopDraws(packs, recentHistory);
    function destroyTable(sessionKey) {
        const t = tables.get(sessionKey);
        if (t) {
            clearTableTimer(t);
            tables.delete(sessionKey);
            persistActiveTables();
        }
        return t || null;
    }
    function setTimeoutNotifier(fn) {
        asyncNotifier = typeof fn === 'function' ? fn : null;
    }
    /**
     * 停止当前实例内的内存定时器。默认 `preserveDisk = true` 保留磁盘活跃快照以便桥接热重启后无缝恢复；
     * 传 `{ clearDisk: true }` 则同时清理快照文件。
     */
    function close({ clearDisk = false } = {}) {
        for (const t of tables.values()) {
            clearTableTimer(t);
        }
        tables.clear();
        if (clearDisk)
            persistActiveTables();
    }
    return {
        tables,
        persistActiveTables,
        touchTableTimer,
        destroyTable,
        setTimeoutNotifier,
        close,
        getNotifier: () => asyncNotifier,
        customPacks,
        ...packs,
        ...draws,
    };
}
function serializeTable(t) {
    const now = Date.now();
    const players = [...t.seatedPlayers.values()]
        .sort((a, b) => a.seatNo - b.seatNo)
        .map((p) => ({
        userId: p.userId,
        name: p.name,
        seatNo: p.seatNo,
        alive: p.alive,
    }));
    const title = t.gameType === 'turtle_soup'
        ? t.soup?.title
        : t.gameType === 'number_bomb'
            ? `范围 ${t.lowBound}~${t.highBound}`
            : t.pair?.category || '大厅组局中';
    return {
        sessionKey: t.sessionKey,
        gameType: t.gameType,
        gameLabel: gameDisplayName(t.gameType),
        phase: t.phase,
        title,
        hostId: t.hostId,
        hostName: t.hostName,
        playerCount: players.length,
        players,
        round: 'round' in t ? t.round || 1 : 1,
        questionCount: 'questionCount' in t ? t.questionCount || 0 : 0,
        hintsUsed: 'hintsUsed' in t ? t.hintsUsed || 0 : 0,
        lowBound: 'lowBound' in t ? (t.lowBound ?? null) : null,
        highBound: 'highBound' in t ? (t.highBound ?? null) : null,
        startedAt: t.startedAt,
        lastActiveAt: t.lastActiveAt,
        expiresAt: t.expiresAt,
        remainingSec: Math.max(0, Math.round(((t.expiresAt || now) - now) / 1000)),
    };
}
function createTableStatus({ tables, getAllSoups, getAllPairs, customPacks, listPacks }) {
    function getStatusSnapshot() {
        const activeTables = [...tables.values()].map(serializeTable);
        return {
            activeTables,
            bank: {
                soupCount: getAllSoups().length,
                builtinSoupCount: BUILTIN_TURTLE_SOUPS.length,
                pairCount: getAllPairs().length,
                builtinPairCount: BUILTIN_UNDERCOVER_PAIRS.length,
                packCount: customPacks.size + 1,
            },
            packs: listPacks(),
        };
    }
    function getTable(sessionKey) {
        const t = tables.get(String(sessionKey || '').trim());
        return t ? serializeTable(t) : null;
    }
    return { getStatusSnapshot, getTable };
}
function createTableActions({ destroyTable, tables, getNotifier }) {
    function disbandTable(sessionKey, { reason = 'manual', actorName = '管理员' } = {}) {
        const key = String(sessionKey || '').trim();
        const table = destroyTable(key);
        if (!table)
            return { ok: false, existed: false, publicReply: '' };
        let publicReply = '';
        if (table.gameType === 'turtle_soup' && table.soup) {
            publicReply = [
                `🛑【海龟汤散桌】${actorName} 结束了本局《${table.soup.title}》（共提问 ${table.questionCount} 次，使用提示 ${table.hintsUsed}/${table.soup.hints.length}）。`,
                `📖 汤底真相：${table.soup.bottom}`,
                '（入座分流已清空，群聊恢复常态）',
            ].join('\n');
        }
        else if (table.gameType === 'undercover') {
            const lines = [`🛑【谁是卧底散桌】${actorName} 结束了本局牌桌（入座分流已清空）。`];
            if (table.phase !== 'lobby' && table.pair) {
                lines.push(`🔑 词底揭晓：平民词【${table.pair.civilianWord}】｜卧底词【${table.pair.undercoverWord}】`);
                const roleStr = [...table.seatedPlayers.values()]
                    .sort((a, b) => a.seatNo - b.seatNo)
                    .map((p) => `#${p.seatNo} ${p.name}(${p.role === 'undercover' ? '卧底' : p.role === 'blank' ? '白板' : '平民'})`)
                    .join('、');
                lines.push(`🎭 玩家身份：${roleStr}`);
            }
            publicReply = lines.join('\n');
        }
        else if (table.gameType === 'number_bomb') {
            publicReply = `🛑【数字炸弹散桌】${actorName} 结束了本局（隐藏炸弹数字为：【${table.bombNumber}】，入座分流已清空）。`;
        }
        const asyncNotifier = getNotifier();
        if (reason === 'admin_console' && publicReply && typeof asyncNotifier === 'function') {
            void Promise.resolve(asyncNotifier({
                sessionKey: key,
                publicReply,
                reason,
                gameType: table.gameType,
            })).catch((cause) => fallbackChannel.publish('tabletop:close:notify', cause));
        }
        return { ok: true, existed: true, publicReply, gameType: table.gameType };
    }
    /**
     * 当 AI 汤主在回复中输出 `【汤底揭晓】` 时自动归档结案，释放所有入座玩家。
     */
    function settleSolvedSoup(sessionKey) {
        const key = String(sessionKey || '').trim();
        const t = tables.get(key);
        if (!t || t.gameType !== 'turtle_soup')
            return null;
        destroyTable(key);
        const closingNotice = `🎉【海龟汤结案归档】《${t.soup.title}》已成功破案！（本局共 ${t.questionCount} 问 · 提示 ${t.hintsUsed}/${t.soup.hints.length}，入座分流已自动解除）\n📖 官方汤底：${t.soup.bottom}`;
        const asyncNotifier = getNotifier();
        if (typeof asyncNotifier === 'function') {
            void Promise.resolve(asyncNotifier({
                sessionKey: key,
                publicReply: closingNotice,
                reason: 'ai_host_solved',
                gameType: 'turtle_soup',
            })).catch((cause) => fallbackChannel.publish('tabletop:close:notify', cause));
        }
        return { settled: true, title: t.soup.title, bottom: t.soup.bottom, closingNotice };
    }
    function findActiveUndercoverTableForUser(userId, cfg) {
        const uid = String(userId || '').trim();
        if (!uid)
            return null;
        for (const t of tables.values()) {
            if (t.gameType === 'undercover' &&
                t.seatedPlayers.has(uid) &&
                isTabletopSessionAllowed(t.sessionKey, cfg)) {
                return t;
            }
        }
        return null;
    }
    return { disbandTable, settleSolvedSoup, findActiveUndercoverTableForUser };
}
function nextSeatNumber(table) {
    const used = new Set([...table.seatedPlayers.values()].map((p) => p.seatNo));
    let n = 1;
    while (used.has(n))
        n += 1;
    return n;
}
function formatSoupCard(table, { header = '🐢【海龟汤开桌】' } = {}) {
    const s = table.soup;
    const seats = [...table.seatedPlayers.values()]
        .sort((a, b) => a.seatNo - b.seatNo)
        .map((p) => `#${p.seatNo} ${p.name}`)
        .join('、');
    const mins = Math.max(1, Math.round((table.idleTimeoutMs || 900_000) / 60_000));
    const lines = [`${header}《${s.title}》 [${s.category} · ${s.difficulty}]`, `📜 汤面：${s.surface}`];
    if (table.hintsUsed > 0) {
        const shownHints = s.hints.slice(0, table.hintsUsed).map((h, i) => `  💡 提示${i + 1}：${h}`);
        lines.push(...shownHints);
    }
    lines.push(`🪑 在座侦探（${table.seatedPlayers.size}人）：${seats}`, `💬 玩法：群友发「.上桌」入座（未入座群友聊天零打扰）；入座后发「问：...」提问、「猜：...」还原真相、「.提示」看线索、「.公布汤底」结案（括号开头为场外话，${mins} 分钟无操作自动散桌）。`);
    return lines.join('\n');
}
function formatEnabledGamesStartHint(cfg = DEFAULT_TABLETOP_CONFIG) {
    const p = cfg.allowPrefixlessTrigger ? '' : '.';
    const items = [];
    if (isTabletopGameEnabled('turtle_soup', cfg))
        items.push(`${p}海龟汤`);
    if (isTabletopGameEnabled('undercover', cfg))
        items.push(`${p}谁是卧底`);
    if (isTabletopGameEnabled('number_bomb', cfg))
        items.push(`${p}数字炸弹`);
    return items.length ? items.join('、') : '（当前未启用任何子桌游）';
}
function createOperations(state, status, actions) {
    const { getStatusSnapshot } = status;
    const { persistActiveTables, destroyTable, touchTableTimer } = state;
    const { findActiveUndercoverTableForUser } = actions;
    function buildHelpText(cfg = DEFAULT_TABLETOP_CONFIG) {
        const snap = getStatusSnapshot();
        const p = cfg.allowPrefixlessTrigger ? '' : '.';
        const prefixNote = cfg.allowPrefixlessTrigger ? '（已开启免点号直触，带不带 . 均可）' : '';
        const lines = [
            `🎲 短局桌游指令速查${prefixNote}：`,
            `【通用牌桌】${p}上桌（或 ${p}入座）｜${p}退桌｜${p}牌桌｜${p}散桌（未入座群友正常聊天 100% 不受打扰；入座玩家用括号（...）说场外话不触发判定；${cfg.idleTimeoutMinutes || 15} 分钟无操作自动散桌）`,
        ];
        if (isTabletopGameEnabled('turtle_soup', cfg)) {
            lines.push(`【海龟汤（${snap.bank.soupCount} 题）】${p}海龟汤 [分类/关键词]｜${p}汤面｜${p}提示（最多 3 条线索）｜问：...｜猜：...｜${p}换汤｜${p}公布汤底`);
        }
        if (isTabletopGameEnabled('undercover', cfg)) {
            lines.push(`【谁是卧底（${snap.bank.pairCount} 组词对）】${p}谁是卧底 [白板] [分类]｜${p}发牌（3~12 人私聊发词）｜私聊发 ${p}查词 查看底词｜描述：...｜投 <座号>（支持群内或私聊暗投）｜${p}跳过｜${p}结算投票`);
        }
        if (isTabletopGameEnabled('number_bomb', cfg)) {
            lines.push(`【数字炸弹】${p}数字炸弹 [上限]（或 ${p}开口中，默认 1~100）｜入座玩家直接发数字缩圈，踩雷结算散桌（旁观群友发数字零误触）`);
        }
        if (lines.length === 2) {
            lines.push('⚠️ 当前三个子桌游均未启用，请在控制台「短局桌游」中至少勾选一项。');
        }
        return lines.join('\n');
    }
    const { tallyUndercoverVotes, handlePrivateDmMessage } = createTabletopElimination({
        persistActiveTables,
        destroyTable,
        touchTableTimer,
        findActiveUndercoverTableForUser,
    });
    return {
        tables: state.tables,
        pickSoup: state.pickSoup,
        pickUndercoverPair: state.pickUndercoverPair,
        disbandTable: actions.disbandTable,
        persistActiveTables,
        destroyTable,
        touchTableTimer,
        buildHelpText,
        formatSoupCard,
        formatEnabledGamesStartHint,
        nextSeatNumber,
        tallyUndercoverVotes,
        handlePrivateDmMessage,
        isOocRemark,
        isTabletopGameEnabled,
    };
}
/**
 * 创建短局桌游状态机与本地题库管理器。
 * @param {string} stateDir - 状态持久化目录
 * @param {{ idleTimeoutMsOverride?: number }} [options]
 */
export function createTabletopGameManager(stateDir, options = {}) {
    const state = createLifecycle(stateDir, options);
    const status = createTableStatus(state);
    const actions = createTableActions(state);
    const operations = createOperations(state, status, actions);
    const { tables, listPacks, savePackFile, deletePackFile, setTimeoutNotifier, close } = state;
    const { getStatusSnapshot, getTable } = status;
    const { disbandTable, settleSolvedSoup } = actions;
    const { handlePrivateDmMessage } = operations;
    /**
     * 统一处理入站消息（群聊开桌/入座分流/发言推进 + 私聊查词/暗投）。
     */
    function handleIncomingMessage({ text = '', sessionKey = '', kind = 'group', userId = '', senderName = '', mentions = [], isOwner = false, config = DEFAULT_TABLETOP_CONFIG, aiHostAvailable = false, customIdleTimeoutMs = 0, }) {
        const raw = String(text || '').trim();
        if (!raw)
            return { handled: false };
        const cfg = normalizeTabletopConfig(config);
        if (!cfg.enabled)
            return { handled: false };
        const uid = String(userId || senderName || 'player').trim();
        const who = String(senderName || userId || '群友')
            .trim()
            .slice(0, 28);
        // 1. 私聊优先检查是否为在座「谁是卧底」玩家查词或暗投
        if (kind === 'private' && !tables.has(sessionKey)) {
            const dmRes = handlePrivateDmMessage({ raw, uid, cfg });
            if (dmRes.handled)
                return dmRes;
        }
        if (!isTabletopSessionAllowed(sessionKey, cfg)) {
            return { handled: false };
        }
        const table = tables.get(sessionKey) || null;
        const hasDotPrefix = raw[0] === '.' || raw[0] === '。';
        const allowPrefixless = cfg.allowPrefixlessTrigger === true;
        return processTableTurn({
            ops: operations,
            table,
            hasDotPrefix,
            allowPrefixless,
            raw,
            uid,
            who,
            sessionKey,
            kind,
            mentions,
            cfg,
            isOwner,
            aiHostAvailable,
            customIdleTimeoutMs,
        });
    }
    return {
        listPacks,
        savePackFile,
        deletePackFile,
        getStatusSnapshot,
        getTable,
        disbandTable,
        settleSolvedSoup,
        setTimeoutNotifier,
        handleIncomingMessage,
        close,
    };
}
