/**
 * 对话节奏与防空聊控场守卫 (src/v5/chat-pacing-guards.js)
 *
 * 0-Token 本地规则模块，解决两类高频空聊痛点：
 * 1. 多轮礼貌空转衰减：连续多轮无新提问/无新信息时，对非直接点名软触发扣分，主动止损；
 * 2. 话题收尾防反问：识别礼貌收尾或连续短句空转，指示模型简短收口、禁止句尾反问拉长空聊。
 */
const QUESTION_OR_HOOK_RE = /[?？]|(?:为什么|为啥|怎么|咋|推荐|求助|帮我|请问|觉得|哪个|是不是|有没有|能不能)/;
const EXPLICIT_WIND_DOWN_RE = /^(?:(?:那?先(?:这样|忙了?|撤了?|下了?|去睡了?|走了?|不聊了?)|行吧那?先这样|好嘞?谢(?:谢|啦)|懂了谢(?:谢|啦)|拜拜|回聊|回头聊|下次聊|去睡了|晚安啦?)[，,。.!！~～\s]*){1,2}$/;
function turnText(row) {
    if (typeof row === 'string')
        return row.trim();
    return String(row?.plain || row?.text || '').trim();
}
function isFlatShortTurn(text, maxLen) {
    return Boolean(text) && text.length <= maxLen && !QUESTION_OR_HOOK_RE.test(text);
}
/**
 * 评估多轮礼貌空转扣分（仅用于 silence-judge 非直接点名软触发）：
 * 最近 4 条消息内已有机器人参与，且最近 2+ 条人类消息均短平淡无新提问时，返回 0.22 扣分。
 */
export function evaluateStagnationPenalty(cleanText, recentMessages = [], hasEngaging = false) {
    if (hasEngaging || !cleanText || cleanText.length >= 20)
        return 0;
    if (!Array.isArray(recentMessages) || recentMessages.length < 3)
        return 0;
    const tail = recentMessages.slice(-4);
    const hasSelf = tail.some((m) => Boolean(m?.isSelf));
    if (!hasSelf)
        return 0;
    const humans = tail.filter((m) => !m?.isSelf).map((m) => turnText(m)).filter(Boolean);
    if (humans.length < 2)
        return 0;
    const allFlat = humans.slice(-2).every((t) => isFlatShortTurn(t, 14)) && isFlatShortTurn(cleanText, 14);
    return allFlat ? 0.22 : 0;
}
/** 评估空转扣分并记录原因（零分支接入 silence-judge）。 */
export function applyStagnationPenalty(cleanText, recentMessages = [], hasEngaging = false, reasons = []) {
    const penalty = evaluateStagnationPenalty(cleanText, recentMessages, hasEngaging);
    if (penalty > 0)
        reasons.push('连续空转衰减');
    return penalty;
}
/**
 * 评估话题收尾 / 防车轱辘空聊微策略：
 * 仅在明确收尾语，或最近 3 轮人类消息连同当前句均为短平淡附和时触发。
 */
export function evaluateWindDownTactic(compact, recentHumanTexts = [], isGroup = false) {
    if (!compact || QUESTION_OR_HOOK_RE.test(compact))
        return null;
    const explicit = EXPLICIT_WIND_DOWN_RE.test(compact);
    const prior = (Array.isArray(recentHumanTexts) ? recentHumanTexts.slice(-4, -1) : [])
        .map((s) => String(s || '').replace(/\s+/g, ''))
        .filter(Boolean);
    const flatStreak = prior.length >= 3 &&
        prior.slice(-3).every((s) => isFlatShortTurn(s, 10)) &&
        isFlatShortTurn(compact, 12);
    if (!explicit && !flatStreak)
        return null;
    const groupHint = isGroup ? '（没必要接也可只贴表情或 <cat-silent/>）' : '';
    return {
        mode: 'wind_down',
        line: `【接话分寸】话题已近尾声：自然简短接住或直接收尾${groupHint}，严禁在句尾反问拉长空聊。`,
    };
}
/** 命中收尾返回 wind_down，否则回落普通 chat。 */
export function evaluateWindDownOrChat(compact, recentHumanTexts = [], isGroup = false) {
    return evaluateWindDownTactic(compact, recentHumanTexts, isGroup) || { mode: 'chat', line: '' };
}
