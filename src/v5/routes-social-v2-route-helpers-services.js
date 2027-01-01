import { parsePlatformKey, isPrivateSessionKey } from '../platform-key.js';
import path from 'node:path';
import { DEFAULT_KAOMOJI_CONFIG, normalizeKaomojiConfig } from '../kaomoji-lib.js';
import { normalizeQqFaceConfig } from '../qq-faces.js';
import { DEFAULT_SMART_CHIME_CONFIG, normalizeGroupWelcomeConfig, normalizeLongForwardConfig, normalizeRepeatChainConfig, normalizeSmartChimeConfig } from '../group-enhancements.js';
import { normalizeMaxConcurrentTurns } from '../agy-client.js';
import { createAffectionResolver } from './social-affection-resolver.js';
export const MAX_CUSTOM_PRESETS = 12;
export function isPlainObj(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}
export function clonePlainJson(v) {
    if (v === undefined)
        return v;
    return JSON.parse(JSON.stringify(v));
}
export function parseOptionalFiniteNumber(val) {
    if (val === undefined || val === null || val === '')
        return undefined;
    const n = Number(val);
    return Number.isFinite(n) ? n : undefined;
}
function createSessionNormalizers(ctx) {
    function canonicalSessionKey(key) {
        const s = String(key ?? '').trim();
        if (!s)
            return null;
        if (typeof ctx.canonicalV2Key === 'function')
            return ctx.canonicalV2Key(s);
        const parsed = parsePlatformKey(s);
        return parsed ? parsed.key : null;
    }
    function normalizeSessionHintOverridesMap(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw))
            return {};
        const out = {};
        for (const [k, v] of Object.entries(raw)) {
            const ck = canonicalSessionKey(k);
            if (!ck || !isPlainObj(v))
                continue;
            const entry = {};
            if (typeof v.participationHintEnabled === 'boolean')
                entry.participationHintEnabled = v.participationHintEnabled;
            if (typeof v.proactiveHintEnabled === 'boolean')
                entry.proactiveHintEnabled = v.proactiveHintEnabled;
            if (Object.keys(entry).length)
                out[ck] = entry;
        }
        return out;
    }
    const VALID_SESSION_WAKE_PRESETS = new Set(['at_only', 'eco', 'balanced', 'lively']);
    function normalizeSessionWakeOverridesMap(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw))
            return {};
        const out = {};
        for (const [k, v] of Object.entries(raw)) {
            const ck = canonicalSessionKey(k);
            if (!ck)
                continue;
            const entry = {};
            const preset = typeof v === 'string' ? v.trim() : isPlainObj(v) ? String(v.preset || '').trim() : '';
            if (VALID_SESSION_WAKE_PRESETS.has(preset)) {
                entry.preset = preset;
            }
            if (isPlainObj(v)) {
                if (v.maxWakePerHour !== undefined && v.maxWakePerHour !== null && v.maxWakePerHour !== '') {
                    const h = Number(v.maxWakePerHour);
                    if (Number.isFinite(h) && h > 0) {
                        entry.maxWakePerHour = Math.min(200, Math.max(1, Math.round(h)));
                    }
                }
                if (v.probability !== undefined && v.probability !== null && v.probability !== '') {
                    const p = Number(v.probability);
                    if (Number.isFinite(p) && p >= 0) {
                        entry.probability = Math.min(1, Math.max(0, p));
                    }
                }
            }
            if (Object.keys(entry).length > 0) {
                out[ck] = entry;
            }
        }
        return out;
    }
    return {
        canonicalSessionKey,
        normalizeSessionWakeOverridesMap,
        normalizeSessionHintOverridesMap,
        VALID_SESSION_WAKE_PRESETS,
    };
}
function createSessionOverrides(ctx) {
    const normalizers = createSessionNormalizers(ctx);
    const { canonicalSessionKey, normalizeSessionWakeOverridesMap, normalizeSessionHintOverridesMap, VALID_SESSION_WAKE_PRESETS, } = normalizers;
    function stripCustomTuningFromSessionWakeOverrides(raw) {
        const normalized = normalizeSessionWakeOverridesMap(raw);
        const out = {};
        for (const [ck, entry] of Object.entries(normalized)) {
            if (entry &&
                typeof entry === 'object' &&
                entry.preset &&
                VALID_SESSION_WAKE_PRESETS.has(entry.preset)) {
                out[ck] = { preset: entry.preset };
            }
        }
        return out;
    }
    function persistSessionWakeCustomTuning(key, patch = {}) {
        const canonical = canonicalSessionKey(key);
        if (!canonical || isPrivateSessionKey(canonical))
            return null;
        const hasMaxHour = Object.prototype.hasOwnProperty.call(patch, 'maxWakePerHour');
        const hasProb = Object.prototype.hasOwnProperty.call(patch, 'probability');
        if (!hasMaxHour && !hasProb)
            return null;
        const canWriteFile = Boolean(ctx.ROOT && typeof ctx.readConfigObject === 'function' && typeof ctx.atomicWriteJson === 'function');
        const configFile = canWriteFile ? path.join(ctx.ROOT, 'config.json') : '';
        const file = canWriteFile ? ctx.readConfigObject(configFile) || {} : null;
        const fileV2 = file && isPlainObj(file.socialV2) ? file.socialV2 : {};
        const runtimeWake = ctx.cfg?.socialV2?.wake;
        const currentWake = isPlainObj(fileV2.wake)
            ? fileV2.wake
            : isPlainObj(runtimeWake)
                ? runtimeWake
                : {};
        const baseOverrides = normalizeSessionWakeOverridesMap(currentWake.sessionWakeOverrides ?? runtimeWake?.sessionWakeOverrides);
        const entry = isPlainObj(baseOverrides[canonical]) ? { ...baseOverrides[canonical] } : {};
        if (hasMaxHour) {
            const rawH = patch.maxWakePerHour;
            const n = Number(rawH);
            if (rawH !== null && rawH !== '' && Number.isFinite(n) && n > 0) {
                entry.maxWakePerHour = Math.min(200, Math.max(1, Math.round(n)));
            }
            else {
                delete entry.maxWakePerHour;
            }
        }
        if (hasProb) {
            const rawP = patch.probability;
            const p = Number(rawP);
            if (rawP === null || rawP === '') {
                delete entry.probability;
            }
            else if (entry.preset !== 'at_only' && Number.isFinite(p) && p >= 0) {
                entry.probability = Math.min(1, p);
            }
        }
        if (Object.keys(entry).length > 0)
            baseOverrides[canonical] = entry;
        else
            delete baseOverrides[canonical];
        if (canWriteFile && file) {
            file.socialV2 = { ...fileV2, wake: { ...currentWake, sessionWakeOverrides: baseOverrides } };
            ctx.atomicWriteJson(configFile, file);
        }
        if (ctx.cfg && typeof ctx.cfg === 'object') {
            if (!ctx.cfg.socialV2 || typeof ctx.cfg.socialV2 !== 'object')
                ctx.cfg.socialV2 = {};
            ctx.cfg.socialV2.wake = { ...(ctx.cfg.socialV2.wake ?? {}), sessionWakeOverrides: baseOverrides };
        }
        return baseOverrides;
    }
    function parseTriStateHintValue(raw) {
        if (raw === undefined)
            return { provided: false, value: undefined };
        if (raw === null || raw === '' || raw === 'inherit')
            return { provided: true, value: null };
        if (typeof raw === 'boolean')
            return { provided: true, value: raw };
        if (raw === 'on' || raw === 'true')
            return { provided: true, value: true };
        if (raw === 'off' || raw === 'false')
            return { provided: true, value: false };
        return { provided: true, invalid: true };
    }
    function resolveEffectiveSessionHints(key) {
        if (typeof ctx.resolveSessionPromptHintsV2 === 'function') {
            return ctx.resolveSessionPromptHintsV2(key);
        }
        const ck = canonicalSessionKey(key) || String(key ?? '').trim();
        const wakeCfg = ctx.cfg?.socialV2?.wake ?? {};
        const globalParticipation = wakeCfg.participationHintEnabled !== false;
        const globalProactive = wakeCfg.proactiveHintEnabled !== false;
        const ovMap = normalizeSessionHintOverridesMap(wakeCfg.sessionHintOverrides);
        const ov = ck && ovMap[ck] ? ovMap[ck] : null;
        return {
            participationHintEnabled: typeof ov?.participationHintEnabled === 'boolean' ? ov.participationHintEnabled : globalParticipation,
            proactiveHintEnabled: typeof ov?.proactiveHintEnabled === 'boolean' ? ov.proactiveHintEnabled : globalProactive,
            override: ov,
            global: {
                participationHintEnabled: globalParticipation,
                proactiveHintEnabled: globalProactive,
            },
        };
    }
    return {
        ...normalizers,
        stripCustomTuningFromSessionWakeOverrides,
        persistSessionWakeCustomTuning,
        parseTriStateHintValue,
        resolveEffectiveSessionHints,
    };
}
function presetKeys() {
    const CUSTOM_PRESET_V2_KEYS = [
        'enabled',
        'provideRecommendations',
        'autoReplyCheckMs',
        'tools',
        'wake',
        'send',
        'wait',
        'proactive',
        'sticker',
        'media',
        'kaomoji',
        'qqFace',
        'feedback',
        'context',
        'smartChime',
        'repeatChain',
        'longForward',
        'groupWelcome',
        'silenceJudge',
    ];
    const SOCIAL_V2_SUB_OBJECTS = [
        'tools',
        'wake',
        'send',
        'wait',
        'proactive',
        'sticker',
        'media',
        'kaomoji',
        'qqFace',
        'feedback',
        'context',
        'voice',
        'repeatChain',
        'longForward',
        'groupWelcome',
        'silenceJudge',
        'affection',
        'trpg',
        'tabletop',
        'factCheck',
        'smartChime',
        'memoryV2',
        'fastPath',
    ];
    return { CUSTOM_PRESET_V2_KEYS, SOCIAL_V2_SUB_OBJECTS };
}
export function createPresetTools(ctx) {
    const { CUSTOM_PRESET_V2_KEYS, SOCIAL_V2_SUB_OBJECTS } = presetKeys();
    const { normalizeSessionHintOverridesMap, normalizeSessionWakeOverridesMap, ...session } = createSessionOverrides(ctx);
    const mergeBaseSocialV2 = createMerge(SOCIAL_V2_SUB_OBJECTS);
    const buildCustomPresetSnapshot = createSnapshotBuilder(ctx, CUSTOM_PRESET_V2_KEYS, mergeBaseSocialV2);
    const syncRuntimeWakeAndProactiveV2 = createRuntimeSync(ctx);
    const resolveAffectionTargetFromSession = createAffectionResolver(ctx);
    return {
        ...session,
        CUSTOM_PRESET_V2_KEYS,
        SOCIAL_V2_SUB_OBJECTS,
        normalizeSessionHintOverridesMap,
        normalizeSessionWakeOverridesMap,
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
function mergeArchive(runtime, disk, out) {
    const prior = runtime.media?.generatedImageArchive;
    const saved = disk.media?.generatedImageArchive;
    if (isPlainObj(prior) || isPlainObj(saved)) {
        out.media = { ...out.media, generatedImageArchive: {
                ...(isPlainObj(prior) ? prior : {}), ...(isPlainObj(saved) ? saved : {})
            } };
    }
}
function createMerge(SOCIAL_V2_SUB_OBJECTS) {
    function mergeBaseSocialV2(runtimeV2, fileV2) {
        const rt = isPlainObj(runtimeV2) ? runtimeV2 : {};
        const fv = isPlainObj(fileV2) ? fileV2 : {};
        const out = { ...rt, ...fv };
        for (const sub of SOCIAL_V2_SUB_OBJECTS) {
            if (isPlainObj(rt[sub]) || isPlainObj(fv[sub])) {
                out[sub] = { ...(isPlainObj(rt[sub]) ? rt[sub] : {}), ...(isPlainObj(fv[sub]) ? fv[sub] : {}) };
            }
        }
        mergeArchive(rt, fv, out);
        if (isPlainObj(rt.sticker?.collect) || isPlainObj(fv.sticker?.collect)) {
            out.sticker = {
                ...(isPlainObj(out.sticker) ? out.sticker : {}),
                collect: {
                    ...(isPlainObj(rt.sticker?.collect) ? rt.sticker.collect : {}),
                    ...(isPlainObj(fv.sticker?.collect) ? fv.sticker.collect : {}),
                },
            };
        }
        if (isPlainObj(rt.voice?.tts) || isPlainObj(fv.voice?.tts)) {
            out.voice = {
                ...(isPlainObj(out.voice) ? out.voice : {}),
                tts: {
                    ...(isPlainObj(rt.voice?.tts) ? rt.voice.tts : {}),
                    ...(isPlainObj(fv.voice?.tts) ? fv.voice.tts : {}),
                },
            };
        }
        if (isPlainObj(rt.context?.longMessageFold) || isPlainObj(fv.context?.longMessageFold)) {
            out.context = {
                ...(isPlainObj(out.context) ? out.context : {}),
                longMessageFold: {
                    ...(isPlainObj(rt.context?.longMessageFold) ? rt.context.longMessageFold : {}),
                    ...(isPlainObj(fv.context?.longMessageFold) ? fv.context.longMessageFold : {}),
                },
            };
        }
        return out;
    }
    return mergeBaseSocialV2;
}
function createSnapshotBuilder(ctx, CUSTOM_PRESET_V2_KEYS, mergeBaseSocialV2) {
    function buildCustomPresetSnapshot(file) {
        const srcV2 = mergeBaseSocialV2(ctx.cfg?.socialV2, file?.socialV2);
        const v2Snap = {};
        for (const k of CUSTOM_PRESET_V2_KEYS) {
            if (srcV2[k] !== undefined)
                v2Snap[k] = clonePlainJson(srcV2[k]);
        }
        if (v2Snap.kaomoji !== undefined) {
            v2Snap.kaomoji = normalizeKaomojiConfig(v2Snap.kaomoji, DEFAULT_KAOMOJI_CONFIG);
        }
        if (v2Snap.qqFace !== undefined) {
            v2Snap.qqFace = normalizeQqFaceConfig(v2Snap.qqFace);
        }
        if (v2Snap.smartChime !== undefined) {
            v2Snap.smartChime = normalizeSmartChimeConfig(v2Snap.smartChime, DEFAULT_SMART_CHIME_CONFIG);
        }
        if (v2Snap.repeatChain !== undefined) {
            v2Snap.repeatChain = normalizeRepeatChainConfig(v2Snap.repeatChain);
        }
        if (v2Snap.longForward !== undefined) {
            v2Snap.longForward = normalizeLongForwardConfig(v2Snap.longForward);
        }
        if (v2Snap.groupWelcome !== undefined) {
            v2Snap.groupWelcome = normalizeGroupWelcomeConfig(v2Snap.groupWelcome);
        }
        if (isPlainObj(v2Snap.silenceJudge)) {
            v2Snap.silenceJudge = {
                ...(v2Snap.silenceJudge.mode !== undefined ? { mode: String(v2Snap.silenceJudge.mode) } : {}),
                ...(Number.isFinite(Number(v2Snap.silenceJudge.threshold))
                    ? { threshold: Number(v2Snap.silenceJudge.threshold) }
                    : {}),
                ...(v2Snap.silenceJudge.judgeDriver !== undefined
                    ? { judgeDriver: String(v2Snap.silenceJudge.judgeDriver) }
                    : {}),
            };
        }
        if (isPlainObj(v2Snap.wake)) {
            delete v2Snap.wake.sessionHintOverrides;
            delete v2Snap.wake.sessionWakeOverrides;
        }
        const srcSlang = ctx.cfg?.slang && typeof ctx.cfg.slang === 'object'
            ? ctx.cfg.slang
            : file?.slang && typeof file.slang === 'object'
                ? file.slang
                : {};
        return {
            savedAt: Date.now(),
            socialV2: v2Snap,
            slang: {
                enabled: srcSlang.enabled === true,
                autoExtract: srcSlang.autoExtract === true,
                autoResearch: srcSlang.autoResearch === true,
            },
            maxConcurrentTurns: normalizeMaxConcurrentTurns(ctx.cfg?.agy?.maxConcurrentTurns ?? file?.agy?.maxConcurrentTurns, 2),
        };
    }
    return buildCustomPresetSnapshot;
}
function sanitizeCustomPresetId(raw) {
    return String(raw || '')
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 40);
}
function sanitizeCustomPresetName(raw, fallback = '自定义预设') {
    const cleaned = String(raw ?? '')
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .trim()
        .slice(0, 32);
    return cleaned || fallback;
}
function stripNestedPresetFieldsFromSnapshot(snap) {
    if (!snap || typeof snap !== 'object')
        return null;
    const out = clonePlainJson(snap);
    if (isPlainObj(out.socialV2)) {
        delete out.socialV2.customPreset;
        delete out.socialV2.customPresets;
        delete out.socialV2.activePreset;
    }
    return out;
}
function resolveNormalizedCustomPresets(primaryV2, fallbackV2) {
    const rawList = Array.isArray(primaryV2?.customPresets)
        ? primaryV2.customPresets
        : Array.isArray(fallbackV2?.customPresets)
            ? fallbackV2.customPresets
            : null;
    const out = [];
    const seen = new Set();
    if (Array.isArray(rawList) && rawList.length > 0) {
        for (let i = 0; i < rawList.length; i += 1) {
            if (out.length >= MAX_CUSTOM_PRESETS)
                break;
            const item = rawList[i];
            if (!item || typeof item !== 'object' || !isPlainObj(item.socialV2))
                continue;
            const clean = stripNestedPresetFieldsFromSnapshot(item);
            let id = sanitizeCustomPresetId(clean.id) || `preset_${i + 1}`;
            if (seen.has(id))
                id = `${id}_${i + 1}`.slice(0, 40);
            seen.add(id);
            clean.id = id;
            clean.name = sanitizeCustomPresetName(clean.name, id === 'default' ? '自定义' : `预设 ${out.length + 1}`);
            out.push(clean);
        }
        if (out.length > 0)
            return out;
    }
    const legacy = primaryV2?.customPreset !== undefined ? primaryV2.customPreset : fallbackV2?.customPreset;
    if (legacy && typeof legacy === 'object' && isPlainObj(legacy.socialV2)) {
        const clean = stripNestedPresetFieldsFromSnapshot(legacy);
        clean.id = sanitizeCustomPresetId(clean.id) || 'default';
        clean.name = sanitizeCustomPresetName(clean.name, '自定义');
        return [clean];
    }
    return [];
}
function createRuntimeSync(ctx) {
    function syncRuntimeWakeAndProactiveV2({ forceSync = false, resetAdminOverrides = false, wakeDefaultChanged = false, mergedProactive = null, } = {}) {
        let forceSyncedCount = 0;
        const convs = ctx.socialV2?.conversations;
        if (!convs || typeof convs.values !== 'function')
            return 0;
        if (forceSync) {
            for (const st of convs.values()) {
                if (!st || !st.wakeConfig)
                    continue;
                if (!resetAdminOverrides && st.wakeConfig.confirmedBy === 'set_wake_config_admin') {
                    continue;
                }
                if (resetAdminOverrides && Object.prototype.hasOwnProperty.call(st.wakeConfig, 'maxWakePerHour')) {
                    delete st.wakeConfig.maxWakePerHour;
                }
                st.wakeConfig.confirmedBy = 'default';
                forceSyncedCount += 1;
            }
            ctx.refreshAllDefaultWakeConfigsV2?.();
        }
        else if (wakeDefaultChanged) {
            ctx.refreshAllDefaultWakeConfigsV2?.();
        }
        for (const k of convs.keys()) {
            if (isPrivateSessionKey(k)) {
                ctx.cancelProactiveCheckV2?.(k);
            }
            else if (mergedProactive?.enabled === false) {
                ctx.cancelProactiveCheckV2?.(k);
            }
        }
        if (ctx.currentMode === 'reserved2') {
            ctx.syncProactiveTimersV2?.();
        }
        return forceSyncedCount;
    }
    return syncRuntimeWakeAndProactiveV2;
}
