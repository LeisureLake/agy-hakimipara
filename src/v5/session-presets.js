import { MAX_CUSTOM_PRESETS, createPresetTools } from './routes-social-v2-route-helpers-services.js';
export { MAX_CUSTOM_PRESETS, isPlainObj, clonePlainJson, parseOptionalFiniteNumber, } from './routes-social-v2-route-helpers-services.js';
/**
 * 二代自主社交路由公共辅助函数与参数规范化单源模块
 *
 * 消除 social-v2-core.js 与 social-v2-wake-and-wait.js 之间约 520 行重复逻辑，
 * 并统一提供 parseRouteMessagesList 防止 send-burst / send-message 解析分叉或未定义报错。
 */
import { fallbackChannel } from '../runtime-error-telemetry.js';
import path from 'node:path';
export const VALID_SOCIAL_V2_PRESETS = new Set(['eco', 'balanced', 'lively', 'full', 'custom']);
export const BUILTIN_SOCIAL_V2_PRESET_SIGNATURES = Object.freeze([
    Object.freeze({
        id: 'eco',
        recommendedProbability: 0,
        maxWakePerHour: 10,
        preSleepWaitEnabled: false,
        recommendedQuestion: false,
        proactiveEnabled: false,
        ownerPrivateEnabled: false,
        stickerIncludeInPrompt: false,
        stickerSendProbability: 1,
        smartChimeProbability: 0,
        slangAutoOn: false,
    }),
    Object.freeze({
        id: 'balanced',
        recommendedProbability: 0.03,
        maxWakePerHour: 15,
        preSleepWaitEnabled: false,
        recommendedQuestion: false,
        proactiveEnabled: false,
        ownerPrivateEnabled: false,
        stickerIncludeInPrompt: true,
        stickerSendProbability: 1,
        smartChimeProbability: 0.1,
        slangAutoOn: false,
    }),
    Object.freeze({
        id: 'lively',
        recommendedProbability: 0.05,
        maxWakePerHour: 20,
        preSleepWaitEnabled: false,
        recommendedQuestion: true,
        proactiveEnabled: true,
        ownerPrivateEnabled: true,
        proactiveProbability: 0.2,
        stickerIncludeInPrompt: true,
        stickerSendProbability: 1,
        smartChimeProbability: 0.2,
        slangAutoOn: true,
    }),
    Object.freeze({
        id: 'full',
        recommendedProbability: 0.08,
        maxWakePerHour: 30,
        preSleepWaitEnabled: true,
        recommendedQuestion: true,
        proactiveEnabled: true,
        ownerPrivateEnabled: true,
        proactiveProbability: 0.35,
        stickerIncludeInPrompt: true,
        stickerSendProbability: 1,
        smartChimeProbability: 0.3,
        slangAutoOn: true,
    }),
]);
function approxEq(a, b, eps = 0.0015) {
    return Math.abs(Number(a) - Number(b)) <= eps;
}
export function matchesBuiltinPreset(v2Cfg, sig, { slang } = {}) {
    if (!v2Cfg || typeof v2Cfg !== 'object' || !sig)
        return false;
    const w = v2Cfg.wake || {};
    if (!approxEq(w.recommendedProbability ?? 0.05, sig.recommendedProbability))
        return false;
    if (Number(w.maxWakePerHour ?? 12) !== sig.maxWakePerHour)
        return false;
    if ((w.preSleepWaitEnabled === true) !== sig.preSleepWaitEnabled)
        return false;
    if (w.recommendedQuestion !== undefined && (w.recommendedQuestion === true) !== sig.recommendedQuestion)
        return false;
    const pa = v2Cfg.proactive || {};
    if ((pa.enabled === true) !== sig.proactiveEnabled)
        return false;
    if ((pa.ownerPrivateEnabled === true) !== sig.ownerPrivateEnabled)
        return false;
    if (sig.proactiveEnabled && sig.proactiveProbability !== undefined && pa.probability !== undefined) {
        if (!approxEq(pa.probability, sig.proactiveProbability))
            return false;
    }
    const stk = v2Cfg.sticker || {};
    if (stk.enabled === false)
        return false;
    if (stk.includeInPrompt !== undefined && (stk.includeInPrompt !== false) !== sig.stickerIncludeInPrompt)
        return false;
    if (!approxEq(stk.sendProbability ?? 1, sig.stickerSendProbability))
        return false;
    const sc = v2Cfg.smartChime || {};
    if (sc.chimeProbability !== undefined && !approxEq(sc.chimeProbability, sig.smartChimeProbability))
        return false;
    if (slang && typeof slang === 'object') {
        if (sig.slangAutoOn) {
            if (slang.enabled === false ||
                slang.autoExtract !== true ||
                slang.autoResearch !== true ||
                slang.autoConfirm !== true)
                return false;
        }
        else if (slang.autoExtract === true || slang.autoResearch === true || slang.autoConfirm === true) {
            return false;
        }
    }
    return true;
}
export function matchesCustomPreset(v2Cfg, customPreset, { slang, maxConcurrentTurns } = {}) {
    if (!v2Cfg ||
        typeof v2Cfg !== 'object' ||
        !customPreset ||
        typeof customPreset !== 'object' ||
        !customPreset.socialV2)
        return false;
    const w = v2Cfg.wake || {};
    const pa = v2Cfg.proactive || {};
    const stk = v2Cfg.sticker || {};
    const cpV2 = customPreset.socialV2 || {};
    const cpW = cpV2.wake || {};
    const cpPa = cpV2.proactive || {};
    const cpStk = cpV2.sticker || {};
    if (!approxEq(w.recommendedProbability ?? 0.05, cpW.recommendedProbability ?? 0.05))
        return false;
    if (Number(w.maxWakePerHour ?? 12) !== Number(cpW.maxWakePerHour ?? 12))
        return false;
    if ((w.preSleepWaitEnabled === true) !== (cpW.preSleepWaitEnabled === true))
        return false;
    if ((pa.enabled === true) !== (cpPa.enabled === true))
        return false;
    if ((pa.ownerPrivateEnabled === true) !== (cpPa.ownerPrivateEnabled === true))
        return false;
    if (!approxEq(stk.sendProbability ?? 1, cpStk.sendProbability ?? 1))
        return false;
    const matchesWakeFilters = () => {
        if ((w.participationHintEnabled !== false) !== (cpW.participationHintEnabled !== false))
            return false;
        if ((w.proactiveHintEnabled !== false) !== (cpW.proactiveHintEnabled !== false))
            return false;
        if (cpV2.smartChime &&
            typeof cpV2.smartChime === 'object' &&
            cpV2.smartChime.chimeProbability !== undefined) {
            if (!approxEq(v2Cfg.smartChime?.chimeProbability ?? 0.2, cpV2.smartChime.chimeProbability))
                return false;
        }
        if (cpV2.repeatChain && typeof cpV2.repeatChain === 'object' && cpV2.repeatChain.enabled !== undefined) {
            if ((v2Cfg.repeatChain?.enabled !== false) !== (cpV2.repeatChain.enabled !== false))
                return false;
        }
        if (cpV2.longForward && typeof cpV2.longForward === 'object' && cpV2.longForward.enabled !== undefined) {
            if ((v2Cfg.longForward?.enabled !== false) !== (cpV2.longForward.enabled !== false))
                return false;
        }
        if (cpV2.groupWelcome && typeof cpV2.groupWelcome === 'object' && cpV2.groupWelcome.enabled !== undefined) {
            if ((v2Cfg.groupWelcome?.enabled === true) !== (cpV2.groupWelcome.enabled === true))
                return false;
        }
        if (slang && typeof slang === 'object' && customPreset.slang && typeof customPreset.slang === 'object') {
            for (const k of ['autoExtract', 'autoResearch', 'autoConfirm']) {
                if (customPreset.slang[k] !== undefined && (slang[k] === true) !== (customPreset.slang[k] === true))
                    return false;
            }
        }
        if (Number.isFinite(Number(maxConcurrentTurns)) &&
            Number.isFinite(Number(customPreset.maxConcurrentTurns))) {
            if (Number(maxConcurrentTurns) !== Number(customPreset.maxConcurrentTurns))
                return false;
        }
        return true;
    };
    return matchesWakeFilters();
}
/**
 * 双向耦合解析：当用户手动微调参数并调回与某内置档位或已保存自定义预设完全一致的组合时，自动回落匹配对应档位 ID。
 */
export function resolveMatchingSocialPreset(v2Cfg, opts = {}) {
    for (const sig of BUILTIN_SOCIAL_V2_PRESET_SIGNATURES) {
        if (matchesBuiltinPreset(v2Cfg, sig, opts))
            return sig.id;
    }
    const list = Array.isArray(v2Cfg?.customPresets) ? v2Cfg.customPresets : [];
    for (const cp of list) {
        if (cp && cp.id && matchesCustomPreset(v2Cfg, cp, opts)) {
            return `custom:${cp.id}`;
        }
    }
    return '';
}
export function isValidSocialV2ActivePreset(val) {
    const s = String(val || '').trim();
    return VALID_SOCIAL_V2_PRESETS.has(s) || /^custom:[a-zA-Z0-9_-]{1,40}$/.test(s);
}
/**
 * 统一规范化 send-burst 与 send-message 的 messages 入参（兼容 JSON 字符串数组、单字符串及普通数组）。
 */
export function parseRouteMessagesList(rawMessages) {
    let raw = rawMessages;
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (trimmed.startsWith('[')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (Array.isArray(parsed))
                    raw = parsed.map((item) => String(item ?? ''));
            }
            catch (cause) {
                fallbackChannel.publish('routes.social-v2-route-helpers:lookup:parseRouteMessagesList.parse', cause);
            }
        }
        else if (trimmed.startsWith('"')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (typeof parsed === 'string')
                    raw = parsed;
                else if (Array.isArray(parsed))
                    raw = parsed.map((item) => String(item ?? ''));
            }
            catch (cause) {
                fallbackChannel.publish('routes.social-v2-route-helpers:lookup:parseRouteMessagesList.parse', cause);
            }
        }
    }
    if (Array.isArray(raw)) {
        return raw.map((m) => String(m ?? '').trim()).filter(Boolean);
    }
    if (typeof raw === 'string') {
        const single = raw.trim();
        return single ? [single] : [];
    }
    return [];
}
import { handlePresetAction } from './social-preset-actions.js';
export function createSocialV2RouteHelpers(ctx) {
    const tools = createPresetTools(ctx);
    const { VALID_SESSION_WAKE_PRESETS, CUSTOM_PRESET_V2_KEYS, SOCIAL_V2_SUB_OBJECTS, canonicalSessionKey, normalizeSessionHintOverridesMap, normalizeSessionWakeOverridesMap, stripCustomTuningFromSessionWakeOverrides, persistSessionWakeCustomTuning, parseTriStateHintValue, resolveEffectiveSessionHints, isPlainObj, clonePlainJson, mergeBaseSocialV2, buildCustomPresetSnapshot, sanitizeCustomPresetId, sanitizeCustomPresetName, stripNestedPresetFieldsFromSnapshot, resolveNormalizedCustomPresets, syncRuntimeWakeAndProactiveV2, parseOptionalFiniteNumber, resolveAffectionTargetFromSession, } = tools;
    async function handleSocialV2CustomPresetRoute({ readBody, sendJson }) {
        const body = await readBody();
        const action = String(body?.action || 'save').trim();
        const configFile = path.join(ctx.ROOT, 'config.json');
        const file = ctx.readConfigObject(configFile);
        const fileV2 = file.socialV2 && typeof file.socialV2 === 'object' && !Array.isArray(file.socialV2)
            ? file.socialV2
            : {};
        return handlePresetAction({
            ...tools,
            MAX_CUSTOM_PRESETS,
            ctx,
            body,
            action,
            configFile,
            file,
            fileV2,
            sendJson,
        });
    }
    return {
        VALID_SESSION_WAKE_PRESETS,
        handleSocialV2CustomPresetRoute,
        CUSTOM_PRESET_V2_KEYS,
        SOCIAL_V2_SUB_OBJECTS,
        canonicalSessionKey,
        normalizeSessionHintOverridesMap,
        normalizeSessionWakeOverridesMap,
        stripCustomTuningFromSessionWakeOverrides,
        persistSessionWakeCustomTuning,
        parseTriStateHintValue,
        resolveEffectiveSessionHints,
        isPlainObj,
        clonePlainJson,
        mergeBaseSocialV2,
        buildCustomPresetSnapshot,
        sanitizeCustomPresetId,
        sanitizeCustomPresetName,
        stripNestedPresetFieldsFromSnapshot,
        resolveNormalizedCustomPresets,
        syncRuntimeWakeAndProactiveV2,
        parseOptionalFiniteNumber,
        resolveAffectionTargetFromSession,
    };
}
