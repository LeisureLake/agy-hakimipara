import { fallbackChannel } from '../runtime-error-telemetry.js';
import { normalizeMaxConcurrentTurns } from '../agy-client.js';
import { DEFAULT_SMART_CHIME_CONFIG, normalizeGroupWelcomeConfig, normalizeLongForwardConfig, normalizeRepeatChainConfig, normalizeSmartChimeConfig, } from '../group-enhancements.js';
import { maskTtsConfig } from '../v5/tts-core.js';
import { DEFAULT_KAOMOJI_CONFIG, normalizeKaomojiConfig } from '../kaomoji-lib.js';
import { DEFAULT_QQ_FACE_CONFIG, normalizeQqFaceConfig } from '../qq-faces.js';
export function handlePresetAction(input) {
    switch (input.action) {
        case 'clear':
            return clearPreset(input);
        case 'delete':
            return deletePreset(input);
        case 'rename':
            return renamePreset(input);
        case 'apply':
            return applyPreset(input);
        default:
            return savePreset(input);
    }
}
function clearPreset({ fileV2, ctx, file, configFile, sendJson }) {
    const prevActive = String(fileV2.activePreset ?? ctx.cfg.socialV2?.activePreset ?? '');
    const nextActive = prevActive === 'custom' || prevActive.startsWith('custom:') ? '' : prevActive;
    file.socialV2 = { ...fileV2, customPreset: null, customPresets: [], activePreset: nextActive };
    ctx.atomicWriteJson(configFile, file);
    if (!ctx.cfg.socialV2 || typeof ctx.cfg.socialV2 !== 'object')
        ctx.cfg.socialV2 = {};
    ctx.cfg.socialV2.customPreset = null;
    ctx.cfg.socialV2.customPresets = [];
    ctx.cfg.socialV2.activePreset = nextActive;
    ctx.log('控制台：已清空全部自定义场景预设快照');
    sendJson({
        ok: true,
        action: 'clear',
        customPreset: null,
        customPresets: [],
        activePreset: nextActive,
    });
    return true;
}
function deletePreset({ sanitizeCustomPresetId, body, sendJson, resolveNormalizedCustomPresets, fileV2, ctx, clonePlainJson, file, configFile, }) {
    const targetId = sanitizeCustomPresetId(body?.id);
    if (!targetId) {
        sendJson({ ok: false, error: '缺少要删除的预设 id' }, 400);
        return true;
    }
    const presetsList = resolveNormalizedCustomPresets(fileV2, ctx.cfg.socialV2);
    const idx = presetsList.findIndex((p) => p.id === targetId);
    if (idx < 0) {
        sendJson({ ok: false, error: '未找到对应的自定义预设' }, 404);
        return true;
    }
    const [removed] = presetsList.splice(idx, 1);
    const nextLegacy = presetsList.length > 0 ? clonePlainJson(presetsList[0]) : null;
    const prevActive = String(fileV2.activePreset ?? ctx.cfg.socialV2?.activePreset ?? '');
    const wasActive = prevActive === `custom:${targetId}` ||
        (prevActive === 'custom' && targetId === 'default') ||
        (presetsList.length === 0 && (prevActive === 'custom' || prevActive.startsWith('custom:')));
    const nextActive = wasActive ? '' : prevActive;
    file.socialV2 = {
        ...fileV2,
        customPreset: nextLegacy,
        customPresets: presetsList,
        activePreset: nextActive,
    };
    ctx.atomicWriteJson(configFile, file);
    if (!ctx.cfg.socialV2 || typeof ctx.cfg.socialV2 !== 'object')
        ctx.cfg.socialV2 = {};
    ctx.cfg.socialV2.customPreset = clonePlainJson(nextLegacy);
    ctx.cfg.socialV2.customPresets = clonePlainJson(presetsList);
    ctx.cfg.socialV2.activePreset = nextActive;
    ctx.log(`控制台：已删除自定义场景预设「${removed?.name || targetId}」`);
    sendJson({
        ok: true,
        action: 'delete',
        deletedId: targetId,
        customPreset: nextLegacy,
        customPresets: presetsList,
        activePreset: nextActive,
    });
    return true;
}
function renamePreset({ sanitizeCustomPresetId, body, sendJson, resolveNormalizedCustomPresets, fileV2, ctx, sanitizeCustomPresetName, clonePlainJson, file, configFile, }) {
    const targetId = sanitizeCustomPresetId(body?.id);
    const rawName = String(body?.name ?? '').trim();
    if (!targetId || !rawName) {
        sendJson({ ok: false, error: '预设 id 与新名称不能为空' }, 400);
        return true;
    }
    const presetsList = resolveNormalizedCustomPresets(fileV2, ctx.cfg.socialV2);
    const target = presetsList.find((p) => p.id === targetId);
    if (!target) {
        sendJson({ ok: false, error: '未找到对应的自定义预设' }, 404);
        return true;
    }
    target.name = sanitizeCustomPresetName(rawName, target.name);
    let nextLegacy = fileV2.customPreset ?? ctx.cfg.socialV2?.customPreset ?? null;
    if (nextLegacy && typeof nextLegacy === 'object') {
        const legId = sanitizeCustomPresetId(nextLegacy.id) || 'default';
        if (legId === targetId) {
            nextLegacy = { ...clonePlainJson(nextLegacy), name: target.name };
        }
    }
    const curActive = String(fileV2.activePreset ?? ctx.cfg.socialV2?.activePreset ?? '');
    file.socialV2 = {
        ...fileV2,
        customPreset: nextLegacy,
        customPresets: presetsList,
        activePreset: curActive,
    };
    ctx.atomicWriteJson(configFile, file);
    if (!ctx.cfg.socialV2 || typeof ctx.cfg.socialV2 !== 'object')
        ctx.cfg.socialV2 = {};
    ctx.cfg.socialV2.customPreset = clonePlainJson(nextLegacy);
    ctx.cfg.socialV2.customPresets = clonePlainJson(presetsList);
    ctx.log(`控制台：已将自定义场景预设重命名为「${target.name}」`);
    sendJson({
        ok: true,
        action: 'rename',
        preset: clonePlainJson(target),
        customPreset: nextLegacy,
        customPresets: presetsList,
        activePreset: curActive,
    });
    return true;
}
function mergePresetFields({ CUSTOM_PRESET_V2_KEYS, clonePlainJson, isPlainObj, ctx, fileV2 }, socialV2, restoredV2) {
    for (const k of CUSTOM_PRESET_V2_KEYS) {
        if (socialV2[k] === undefined)
            continue;
        const snapVal = clonePlainJson(socialV2[k]);
        if (k === 'kaomoji') {
            restoredV2.kaomoji = normalizeKaomojiConfig(snapVal, isPlainObj(restoredV2.kaomoji) ? restoredV2.kaomoji : DEFAULT_KAOMOJI_CONFIG);
        }
        else if (k === 'qqFace') {
            restoredV2.qqFace = normalizeQqFaceConfig({
                ...(isPlainObj(restoredV2.qqFace) ? restoredV2.qqFace : DEFAULT_QQ_FACE_CONFIG),
                ...(isPlainObj(snapVal) ? snapVal : {}),
            });
        }
        else if (k === 'smartChime') {
            restoredV2.smartChime = normalizeSmartChimeConfig(snapVal, isPlainObj(restoredV2.smartChime) ? restoredV2.smartChime : DEFAULT_SMART_CHIME_CONFIG);
        }
        else if (k === 'repeatChain') {
            restoredV2.repeatChain = normalizeRepeatChainConfig({
                ...(isPlainObj(restoredV2.repeatChain) ? restoredV2.repeatChain : {}),
                ...(isPlainObj(snapVal) ? snapVal : {}),
            });
        }
        else if (k === 'longForward') {
            restoredV2.longForward = normalizeLongForwardConfig({
                ...(isPlainObj(restoredV2.longForward) ? restoredV2.longForward : {}),
                ...(isPlainObj(snapVal) ? snapVal : {}),
            });
        }
        else if (k === 'groupWelcome') {
            restoredV2.groupWelcome = normalizeGroupWelcomeConfig({
                ...(isPlainObj(restoredV2.groupWelcome) ? restoredV2.groupWelcome : {}),
                ...(isPlainObj(snapVal) ? snapVal : {}),
            });
        }
        else if (k === 'silenceJudge') {
            const mergedSj = {
                ...(isPlainObj(restoredV2.silenceJudge) ? restoredV2.silenceJudge : {}),
                ...(isPlainObj(snapVal) ? snapVal : {}),
            };
            restoredV2.silenceJudge =
                typeof ctx.silenceJudge?.updateConfig === 'function'
                    ? ctx.silenceJudge.updateConfig(mergedSj)
                    : mergedSj;
        }
        else if (isPlainObj(snapVal) && isPlainObj(restoredV2[k])) {
            restoredV2[k] = { ...restoredV2[k], ...snapVal };
            if (k === 'sticker' && (isPlainObj(restoredV2.sticker?.collect) || isPlainObj(snapVal.collect))) {
                restoredV2.sticker.collect = {
                    ...(isPlainObj(ctx.cfg.socialV2?.sticker?.collect) ? ctx.cfg.socialV2.sticker.collect : {}),
                    ...(isPlainObj(fileV2?.sticker?.collect) ? fileV2.sticker.collect : {}),
                    ...(isPlainObj(snapVal.collect) ? snapVal.collect : {}),
                };
            }
        }
        else {
            restoredV2[k] = snapVal;
        }
    }
}
function applyPreset(input) {
    const { sanitizeCustomPresetId, body, resolveNormalizedCustomPresets, fileV2, ctx, sendJson, mergeBaseSocialV2, normalizeSessionHintOverridesMap, normalizeSessionWakeOverridesMap, isPlainObj, stripNestedPresetFieldsFromSnapshot, clonePlainJson, file, configFile, syncRuntimeWakeAndProactiveV2, } = input;
    const reqId = sanitizeCustomPresetId(body?.id);
    const presetsList = resolveNormalizedCustomPresets(fileV2, ctx.cfg.socialV2);
    let snap = null;
    if (reqId) {
        snap = presetsList.find((p) => p.id === reqId) || null;
        if (!snap) {
            sendJson({ ok: false, error: '未找到该自定义预设，可能已被删除' }, 404);
            return true;
        }
    }
    else {
        snap = fileV2.customPreset ?? ctx.cfg.socialV2?.customPreset ?? (presetsList[0] || null);
    }
    if (!snap || typeof snap !== 'object' || !snap.socialV2 || typeof snap.socialV2 !== 'object') {
        sendJson({ ok: false, error: '尚未保存自定义配置，请先点击「+ 另存当前为预设」' }, 400);
        return true;
    }
    const restoredV2 = mergeBaseSocialV2(ctx.cfg.socialV2, fileV2);
    const liveSessionHints = normalizeSessionHintOverridesMap(restoredV2.wake?.sessionHintOverrides);
    const liveSessionWakes = normalizeSessionWakeOverridesMap(restoredV2.wake?.sessionWakeOverrides);
    mergePresetFields(input, snap.socialV2, restoredV2);
    const restoredWake = restoredV2.wake;
    const hasWake = isPlainObj(restoredWake);
    if (isPlainObj(snap.socialV2.wake) &&
        snap.socialV2.wake.privateMessageMergeWaitMs === undefined &&
        snap.socialV2.wake.messageMergeWaitMs !== undefined &&
        hasWake) {
        restoredWake.privateMessageMergeWaitMs = Math.min(30000, Math.max(200, Math.round(Number(snap.socialV2.wake.messageMergeWaitMs) || 600)));
    }
    if (isPlainObj(snap.socialV2.send) &&
        snap.socialV2.send.stickerGapMs === undefined &&
        (snap.socialV2.send.burstIntervalMinMs !== undefined || snap.socialV2.send.gapBaseMs !== undefined) &&
        isPlainObj(restoredV2.send)) {
        restoredV2.send.stickerGapMs = 900;
    }
    if (hasWake) {
        restoredWake.sessionHintOverrides = liveSessionHints;
        restoredWake.sessionWakeOverrides = liveSessionWakes;
    }
    restoredV2.customPreset = stripNestedPresetFieldsFromSnapshot(snap);
    restoredV2.customPresets = clonePlainJson(presetsList);
    restoredV2.activePreset = reqId ? `custom:${snap.id}` : 'custom';
    file.socialV2 = restoredV2;
    ctx.cfg.socialV2 = { ...(ctx.cfg.socialV2 ?? {}), ...restoredV2 };
    if (snap.slang && typeof snap.slang === 'object') {
        const curSlang = file.slang && typeof file.slang === 'object' ? file.slang : (ctx.cfg.slang ?? {});
        const nextSlang = {
            ...curSlang,
            enabled: snap.slang.enabled === true,
            autoExtract: snap.slang.autoExtract === true,
            autoResearch: snap.slang.autoResearch === true,
        };
        file.slang = nextSlang;
        ctx.cfg.slang = { ...(ctx.cfg.slang ?? {}), ...nextSlang };
    }
    let maxConcurrentTurns = normalizeMaxConcurrentTurns(ctx.cfg.agy?.maxConcurrentTurns, 2);
    if (snap.maxConcurrentTurns !== undefined) {
        maxConcurrentTurns = normalizeMaxConcurrentTurns(snap.maxConcurrentTurns, 2);
        file.agy = { ...(file.agy && typeof file.agy === 'object' ? file.agy : {}), maxConcurrentTurns };
        if (ctx.cfg.agy && typeof ctx.cfg.agy === 'object')
            ctx.cfg.agy.maxConcurrentTurns = maxConcurrentTurns;
        ctx.api?.setMaxConcurrentTurns?.(maxConcurrentTurns);
    }
    ctx.atomicWriteJson(configFile, file);
    if (snap.socialV2.tools !== undefined || snap.socialV2.wake?.preSleepWaitEnabled !== undefined) {
        import('../client-ls-runner.js')
            .then((m) => m.refreshClientLsOnebotMcp?.({ log: ctx.log }))
            .catch((cause) => fallbackChannel.publish('v5.social-preset-actions:fallback:applyPreset.then', cause));
    }
    if (snap.socialV2.proactive !== undefined) {
        ctx.scheduleOwnerProactiveV2?.('', { reschedule: true });
    }
    const forceSyncAllApply = body?.forceSyncSessions === 'all';
    const forceSyncedCount = syncRuntimeWakeAndProactiveV2({
        forceSync: body?.forceSyncSessions !== false,
        resetAdminOverrides: forceSyncAllApply,
        wakeDefaultChanged: true,
        mergedProactive: restoredV2.proactive,
    });
    const appliedLabel = snap.name || '自定义配置';
    ctx.log(`控制台：已恢复「${appliedLabel}」预设（刷新 ${forceSyncedCount} 个存量会话）`);
    const maskedApplyConfig = isPlainObj(ctx.cfg.socialV2) &&
        isPlainObj(ctx.cfg.socialV2.voice) &&
        isPlainObj(ctx.cfg.socialV2.voice.tts)
        ? {
            ...ctx.cfg.socialV2,
            voice: { ...ctx.cfg.socialV2.voice, tts: maskTtsConfig(ctx.cfg.socialV2.voice.tts) },
        }
        : ctx.cfg.socialV2;
    sendJson({
        ok: true,
        action: 'apply',
        config: maskedApplyConfig,
        preset: clonePlainJson(snap),
        customPreset: restoredV2.customPreset,
        customPresets: restoredV2.customPresets,
        activePreset: restoredV2.activePreset,
        maxConcurrentTurns,
        forceSyncedCount,
    });
    return true;
}
function savePreset({ stripNestedPresetFieldsFromSnapshot, buildCustomPresetSnapshot, file, resolveNormalizedCustomPresets, fileV2, ctx, sanitizeCustomPresetId, body, clonePlainJson, sanitizeCustomPresetName, sendJson, configFile, MAX_CUSTOM_PRESETS, }) {
    // action === 'save'（默认：兼容旧版无参保存，同时支持新建多套命名预设与按 id 覆盖指定预设）
    const snapshot = stripNestedPresetFieldsFromSnapshot(buildCustomPresetSnapshot(file));
    const presetsList = resolveNormalizedCustomPresets(fileV2, ctx.cfg.socialV2);
    const reqId = sanitizeCustomPresetId(body?.id);
    const hasExplicitName = typeof body?.name === 'string' && body.name.trim().length > 0;
    const createNew = body?.createNew === true;
    const setActive = body?.setActive !== false;
    const prevActive = String(fileV2.activePreset ?? ctx.cfg.socialV2?.activePreset ?? '');
    let savedEntry = null;
    let legacySnap = snapshot;
    let nextActive = prevActive;
    if (!reqId && !hasExplicitName && !createNew) {
        // 旧版单槽兼容调用
        const defIdx = presetsList.findIndex((p) => p.id === 'default');
        const keepName = defIdx >= 0 ? presetsList[defIdx].name : '自定义';
        savedEntry = { ...clonePlainJson(snapshot), id: 'default', name: keepName };
        if (defIdx >= 0)
            presetsList[defIdx] = savedEntry;
        else if (presetsList.length < MAX_CUSTOM_PRESETS)
            presetsList.unshift(savedEntry);
        legacySnap = snapshot;
        nextActive = setActive ? 'custom' : prevActive;
    }
    else if (reqId && !createNew && presetsList.some((p) => p.id === reqId)) {
        // 按 id 定向更新既有预设，绝不触碰其他预设存档
        const idx = presetsList.findIndex((p) => p.id === reqId);
        const nextName = hasExplicitName
            ? sanitizeCustomPresetName(body.name, presetsList[idx].name)
            : presetsList[idx].name;
        savedEntry = { ...clonePlainJson(snapshot), id: reqId, name: nextName };
        presetsList[idx] = savedEntry;
        legacySnap = clonePlainJson(savedEntry);
        nextActive = setActive ? `custom:${reqId}` : prevActive;
    }
    else {
        // 新建命名场景预设
        if (presetsList.length >= MAX_CUSTOM_PRESETS) {
            sendJson({ ok: false, error: `自定义场景预设最多保存 ${MAX_CUSTOM_PRESETS} 套，请先删除或更新已有预设` }, 400);
            return true;
        }
        const newId = reqId && !presetsList.some((p) => p.id === reqId)
            ? reqId
            : `cp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const nextName = sanitizeCustomPresetName(body?.name, `预设 ${presetsList.length + 1}`);
        savedEntry = { ...clonePlainJson(snapshot), id: newId, name: nextName };
        presetsList.push(savedEntry);
        legacySnap = clonePlainJson(savedEntry);
        nextActive = setActive ? `custom:${newId}` : prevActive;
    }
    file.socialV2 = {
        ...fileV2,
        customPreset: legacySnap,
        customPresets: presetsList,
        activePreset: nextActive,
    };
    ctx.atomicWriteJson(configFile, file);
    if (!ctx.cfg.socialV2 || typeof ctx.cfg.socialV2 !== 'object')
        ctx.cfg.socialV2 = {};
    ctx.cfg.socialV2.customPreset = clonePlainJson(legacySnap);
    ctx.cfg.socialV2.customPresets = clonePlainJson(presetsList);
    ctx.cfg.socialV2.activePreset = nextActive;
    ctx.log(`控制台：已保存发言模式场景预设「${savedEntry?.name || '自定义配置'}」`);
    sendJson({
        ok: true,
        action: 'save',
        preset: clonePlainJson(savedEntry),
        customPreset: legacySnap,
        customPresets: presetsList,
        activePreset: nextActive,
    });
    return true;
}
