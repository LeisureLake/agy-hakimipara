import { createTrpgStoreWithDeps } from '../trpg/store-and-sheets.js';
import { rollDiceExpression } from './trpg-roll.js';
import { TRPG_COPY_PRESETS } from '../trpg-dice-pools-and-copy.js';
import { extractMentionsFromRest } from './trpg-parser.js';
export const TRPG_RULE_SETS = [
    'coc7',
    'coc7-strict',
    'coc7-0',
    'coc7-1',
    'coc7-2',
    'coc7-3',
    'coc7-4',
    'dnd5e',
];
export const DEFAULT_TRPG_CONFIG = Object.freeze({
    enabled: false,
    allowGroups: [],
    ruleSet: 'coc7',
    copyPreset: 'standard',
    customCopy: {},
    personaRoastOnCrit: true,
    allowAiTools: true,
});
const ALLOWED_COPY_SLOTS = new Set([
    'crit_success',
    'extreme',
    'hard',
    'regular',
    'fail',
    'fumble',
    'bot_on',
    'bot_off',
    'jrrp_high',
    'jrrp_low',
]);
export function normalizeTrpgConfig(raw = {}, existing = DEFAULT_TRPG_CONFIG) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const prev = existing && typeof existing === 'object' ? existing : DEFAULT_TRPG_CONFIG;
    const parseGroups = (val) => {
        const arr = Array.isArray(val)
            ? val
            : typeof val === 'string'
                ? val.split(/[\s,，、;；]+/).filter(Boolean)
                : [];
        const parsed = [
            ...new Set(arr
                .map((x) => String(x || '')
                .trim()
                .replace(/^(?:(?:qq|wechat):)?group:/i, ''))
                .filter((x) => /^\d{4,20}$/.test(x))),
        ].slice(0, 100);
        if (arr.length > 0 && parsed.length === 0)
            return ['__invalid_none__'];
        return parsed;
    };
    const ruleRaw = String(src.ruleSet !== undefined ? src.ruleSet : prev.ruleSet || 'coc7')
        .trim()
        .toLowerCase();
    const ruleSet = TRPG_RULE_SETS.includes(ruleRaw) ? ruleRaw : 'coc7';
    const copyRaw = String(src.copyPreset !== undefined ? src.copyPreset : prev.copyPreset || 'standard')
        .trim()
        .toLowerCase();
    const copyPreset = TRPG_COPY_PRESETS.includes(copyRaw) ? copyRaw : 'standard';
    const rawCustomCopy = src.customCopy !== undefined ? src.customCopy : prev.customCopy;
    const customCopy = {};
    if (rawCustomCopy && typeof rawCustomCopy === 'object' && !Array.isArray(rawCustomCopy)) {
        for (const [k, v] of Object.entries(rawCustomCopy)) {
            if (ALLOWED_COPY_SLOTS.has(k) && typeof v === 'string' && v.trim()) {
                customCopy[k] = v.trim().slice(0, 120);
            }
        }
    }
    return {
        enabled: src.enabled !== undefined ? Boolean(src.enabled) : Boolean(prev.enabled),
        allowGroups: src.allowGroups !== undefined ? parseGroups(src.allowGroups) : parseGroups(prev.allowGroups),
        ruleSet,
        copyPreset,
        customCopy,
        personaRoastOnCrit: src.personaRoastOnCrit !== undefined
            ? Boolean(src.personaRoastOnCrit)
            : prev.personaRoastOnCrit !== false,
        allowAiTools: src.allowAiTools !== undefined ? Boolean(src.allowAiTools) : prev.allowAiTools !== false,
    };
}
/**
 * 持久化 TRPG 人物卡、武器宏、法术位、BUFF、小队、多骰避让、跨群 .pc 卡、.sn 名片、先攻表、房规、词典、牌堆与日志。
 */
export function createTrpgStore(stateDir) {
    return createTrpgStoreWithDeps(stateDir, { rollDiceExpression });
}
export function resolveTarget(ctx) {
    const { rawRest, mentions, uid, store, sessionKey, who } = ctx; // 解析单目标 `@群友` 代骰上下文（供 .ra / .rc / .sc / .st / .en / .buff / .ss / .cast / .长休 / .短休 共享）
    const { cleanedRest: rest, targets: mentionTargets } = extractMentionsFromRest(rawRest, mentions);
    const proxyTarget = mentionTargets.length === 1 && mentionTargets[0].userId !== uid ? mentionTargets[0] : null;
    const effUid = proxyTarget ? proxyTarget.userId : uid;
    const sheetForWho = store?.getSheet?.(sessionKey, effUid);
    const effWho = proxyTarget
        ? String(sheetForWho?.customName || sheetForWho?.name || proxyTarget.name || proxyTarget.userId).trim()
        : who;
    const proxyTag = proxyTarget ? `[由 ${who} 代骰] ` : '';
    return { ...ctx, rest, proxyTarget, effUid, sheetForWho, effWho, proxyTag };
}
