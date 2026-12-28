import { rollDiceExpression } from './v5/trpg-roll.js';
import { TRPG_COPY_PRESETS } from './trpg-dice-pools-and-copy.js';
import { extractQqGroupIdFromSessionKey, normalizeAttrName } from './trpg/store-and-sheets.js';
import { DEFAULT_TRPG_CONFIG, normalizeTrpgConfig, resolveTarget } from './v5/trpg-dice-services.js';
export { TRPG_RULE_SETS, DEFAULT_TRPG_CONFIG, normalizeTrpgConfig, createTrpgStore, } from './v5/trpg-dice-services.js';
import { parseTrpgCommandPrefix, extractMentionsFromRest } from './v5/trpg-parser.js';
import { handleBotListCommand, shouldSilenceTrpgForBotCollision, unwrapLeadingAtSelfCommand, } from './trpg-team-and-names.js';
import { decorateTrpgReplyWithCopy, getCopyPresetMeta } from './trpg-dice-pools-and-copy.js';
import { judgeCoc7, resolveCoc7RuleId, resolveOpposedOutcome } from './v5/trpg-checks.js';
import { handleHelpAndCopy, handleGroupCommands, handleCardOptions, handleRoomChecks, } from './v5/trpg-room-commands.js';
import { handleEffects, handleInitiativeAndStats, handleSkillCheck, handleSanity, handleRoll, } from './v5/trpg-roll-commands.js';
export { rollDiceExpression, judgeCoc7, resolveCoc7RuleId, resolveOpposedOutcome };
export { normalizeAttrName, extractQqGroupIdFromSessionKey };
export { TRPG_COPY_PRESETS };
export function isTrpgSessionAllowed(sessionKey, config = DEFAULT_TRPG_CONFIG) {
    const cfg = normalizeTrpgConfig(config);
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
function dispatch(ctx) {
    const reply = handleHelpAndCopy(ctx) ?? handleGroupCommands(ctx) ?? handleCardOptions(ctx) ?? handleRoomChecks(ctx);
    if (reply)
        return reply;
    const target = resolveTarget(ctx);
    return (handleEffects(target) ??
        handleInitiativeAndStats(target) ??
        handleSkillCheck(target) ??
        handleSanity(target) ??
        handleRoll(target) ?? { handled: false });
}
/**
 * TRPG 跑团骰娘引擎 & 海豹核心（SealDice dice.weizaima.com）全量兼容底座 (src/trpg-dice.js)
 *
 * - 零 Token 加密真随机指令：
 *   • 基础与检定：.r (含 FATE 4dF / 卡内变量 {属性} / 1d3+db / &武器宏) / .rb/.rp/.rh/.ra/.rc/.rah/.rab/.rap/.rav/.rcv/.sc/.ti/.li/.en/.ri/.init/.coc/.dnd/.ds/.d20/.jrrp
 *   • 多规则体系骰池：.ww (无限恐怖/WoD) / .dx (双重十字) / .rsr (暗影狂奔)
 *   • D&D 5e 战斗资源与休整：.buff (临时生命护盾与检定加值) / .ss (.法术位) / .cast (.施法) / .longrest (.长休) / .shortrest (.短休)
 *   • 海豹角色卡与名片：.st (支持 &武器宏 与 --over 穿盾) / .nn / .pc (跨群多角色卡) / .sn (自动群名片)
 *   • 规则速查、小队与多骰共存：.find / .help <词条> (BM25 规则词典) / .team (小队状态面板与全队检定) / .name & .namednd (随机起名) / .botlist (同群多骰避让)
 *   • 海豹牌堆、日志与口癖文案：.draw (JSON/YAML 牌堆) / .log (跑团日志与染色导出) / .set / .setcoc / .setcopy / .bot
 * - 使用 node:crypto randomInt 保证真随机，严禁 Math.random
 */
export function handleTrpgCommand({ text = '', sessionKey = '', userId = '', senderName = '', store, config = DEFAULT_TRPG_CONFIG, mentions = [], explicitAtSelf = false, isOwner = false, now = new Date(), }) {
    const cfg = normalizeTrpgConfig(config);
    if (!isTrpgSessionAllowed(sessionKey, cfg)) {
        return { handled: false };
    }
    // 同群多骰防环：若发送者在当前群 .botlist 机器人名单中，直接 0-Token 静默忽略
    if (userId && store?.isBotListed?.(sessionKey, String(userId))) {
        return { handled: false };
    }
    // 若消息开头 @了其他账号且未 @本骰（如 `@海豹2号 .bot on`），直接静默避让
    if (!explicitAtSelf && /^(?:@[^\s]+|\[CQ:at,qq=\d+[^\]]*\])\s*[.。]/i.test(String(text || '').trim())) {
        return { handled: false };
    }
    const raw = unwrapLeadingAtSelfCommand(text, explicitAtSelf);
    if (!raw || (raw[0] !== '.' && raw[0] !== '。')) {
        return { handled: false };
    }
    const body = raw.slice(1).trim();
    if (!body || body[0] === '.' || body[0] === '。') {
        return { handled: false };
    }
    const parsedCmd = parseTrpgCommandPrefix(body);
    if (!parsedCmd)
        return { handled: false };
    const cmd = parsedCmd.cmd;
    const rawRest = parsedCmd.rest;
    if (shouldSilenceTrpgForBotCollision({
        rawText: text,
        cmd,
        senderUserId: userId,
        sessionKey,
        mentions,
        explicitAtSelf,
        store,
    })) {
        return { handled: false };
    }
    const uid = String(userId || senderName || '调查员').trim();
    const activeRuleSet = store?.getRoomRule?.(sessionKey) || cfg.ruleSet || 'coc7';
    const activeCopyPreset = store?.getSessionCopyPreset?.(sessionKey) || cfg.copyPreset || 'standard';
    const copyOpts = { preset: activeCopyPreset, customCopy: cfg.customCopy };
    // .botlist 在静默状态下也允许配置，方便多骰群先设避让再开机
    if (cmd === 'botlist') {
        const { cleanedRest, targets } = extractMentionsFromRest(rawRest, mentions);
        const blRes = handleBotListCommand({ cleanedRest, targets, sessionKey, isOwner, store });
        return { ...blRes, critEvent: null };
    }
    // .bot on / off / status 始终优先响应
    if (cmd === 'bot') {
        const low = rawRest.toLowerCase();
        if (low === 'off' || low === 'bye' || low === 'mute') {
            store?.setSessionBotMuted?.(sessionKey, true);
            const baseOff = '⏸ 已在本会话静默骰娘指令（其他群不受影响；发送 .bot on 重新开启）。';
            return {
                handled: true,
                publicReply: decorateTrpgReplyWithCopy(baseOff, 'bot_off', copyOpts),
                critEvent: null,
            };
        }
        if (low === 'on' || low === 'start') {
            store?.setSessionBotMuted?.(sessionKey, false);
            const baseOn = `🟢 已在本会话启用骰娘指令（当前规则：${activeRuleSet}）。`;
            return {
                handled: true,
                publicReply: decorateTrpgReplyWithCopy(baseOn, 'bot_on', copyOpts),
                critEvent: null,
            };
        }
        const muted = Boolean(store?.isSessionBotMuted?.(sessionKey));
        const deckCount = store?.decks?.listDecks?.()?.length ?? 0;
        const docPacks = store?.docs?.listPacks?.() || [];
        const docTotal = docPacks.reduce((acc, p) => acc + (p.entryCount || 0), 0);
        const activeLog = store?.logs?.getActiveLog?.(sessionKey);
        const copyMeta = getCopyPresetMeta(activeCopyPreset);
        return {
            handled: true,
            publicReply: `🎲 HAKIMI 海豹兼容骰点核心 [${muted ? '本群已静默 (.bot on 开启)' : '运行中'}]\n• 当前规则：${activeRuleSet} | 口癖风格：${copyMeta.label}\n• 已装载牌堆：${deckCount} 个 | 规则词条：${docTotal} 条 | 跑团日志：${activeLog ? `录制中（${activeLog.name}，${activeLog.lineCount} 行）` : '未录制'}`,
            critEvent: null,
        };
    }
    if (store?.isSessionBotMuted?.(sessionKey)) {
        return { handled: false };
    }
    const sheetForSender = store?.getSheet?.(sessionKey, uid);
    const who = String(sheetForSender?.customName || senderName || userId || '调查员').trim();
    return dispatch({
        cmd,
        rawRest,
        mentions,
        store,
        sessionKey,
        uid,
        who,
        isOwner,
        now,
        senderName,
        userId,
        activeRuleSet,
        activeCopyPreset,
        copyOpts,
        cfg,
        sheetForSender,
    });
}
