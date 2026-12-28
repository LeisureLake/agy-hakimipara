import { fallbackChannel } from '../runtime-error-telemetry.js';
const host = globalThis;
function message(err) {
    return err instanceof Error ? err.message : String(err);
}
function isRecord(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
// @ts-check
/**
 * 内置「哈基米之心 3.0」核心引擎 (src/memory/hakimi-heart-core.js)
 *
 * 将原本作为独立 MOD 的 `mods/hakimi-heart` 正式融入本体：
 * - 使用本体内聚的 `src/memory/hakimi-heart-engine.js` 纯函数引擎，彻底解除对 `mods/` 目录的依赖；
 * - 数据持久化于 `<stateDir>/hakimi-heart.json`，首次启动自动无损迁移旧 MOD `.hakimi-cache/heart-v1.json`；
 * - 主人私聊一句 `/心 开启` 即可开箱即用，零跨进程沙箱开销，并支持免打扰时段、每日主动上限与一键静音。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fresh, advance, observe, beforeWake, revoke, view, date } from './hakimi-heart-engine.js';
const HELP_TEXT = '/心 开启 ｜ 状态 ｜ 日记 ｜ 梦境 ｜ 成长 ｜ 完成 摄影 ｜ 停用 摄影 ｜ 恢复 摄影 ｜ 平复 ｜ 免打扰 23-7/开/关 ｜ 关闭主动 ｜ 开启主动 ｜ 暂停 ｜ 清空 确认';
export const DEFAULT_BUILTIN_HEART_CONFIG = Object.freeze({
    enabled: true,
    hints: true,
    dreams: true,
    share: false,
    dndEnabled: true,
    dndStartHour: 23,
    dndEndHour: 7,
    maxProactivePerDay: 1,
    proactiveMuted: false,
});
function hashKey(key) {
    return createHash('sha256')
        .update(String(key || ''))
        .digest('hex')
        .slice(0, 24);
}
function isPrivateSessionKeyLocal(key) {
    return typeof key === 'string' && /^(?:(?:qq|wechat):)?private:[^:\s]{1,100}$/i.test(key.trim());
}
function clampHour(v, def) {
    const n = Number(v);
    if (!Number.isFinite(n))
        return def;
    return Math.max(0, Math.min(23, Math.round(n)));
}
export function normalizeBuiltinHeartConfig(raw = {}, prev = DEFAULT_BUILTIN_HEART_CONFIG) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const base = prev && typeof prev === 'object' ? prev : DEFAULT_BUILTIN_HEART_CONFIG;
    return {
        enabled: src.enabled !== undefined ? src.enabled !== false : base.enabled !== false,
        hints: src.hints !== undefined ? src.hints !== false : base.hints !== false,
        dreams: src.dreams !== undefined ? src.dreams !== false : base.dreams !== false,
        share: src.share !== undefined ? src.share === true : base.share === true,
        dndEnabled: src.dndEnabled !== undefined ? src.dndEnabled !== false : base.dndEnabled !== false,
        dndStartHour: clampHour(src.dndStartHour, base.dndStartHour ?? 23),
        dndEndHour: clampHour(src.dndEndHour, base.dndEndHour ?? 7),
        maxProactivePerDay: Math.max(1, Math.min(5, Math.round(Number(src.maxProactivePerDay ?? base.maxProactivePerDay ?? 1) || 1))),
        proactiveMuted: src.proactiveMuted !== undefined ? src.proactiveMuted === true : base.proactiveMuted === true,
    };
}
function formatStatusText(v) {
    return [
        v.sleeping
            ? '正在休息'
            : `心情 · ${v.mood?.name || '平静'}${v.mood?.carryoverFrom ? `（承接昨日${v.mood.carryoverFrom}）` : ''}`,
        v.thought,
        `兴趣 · ${(v.interests || []).join('、') || '还在探索'}`,
        `习惯 · ${(v.habits || []).join('、') || '还在熟悉'}`,
        `心愿 · ${(v.wishes || []).join('、') || '暂无'}`,
        v.dream ? `梦境 · ${v.dream}` : '',
    ]
        .filter(Boolean)
        .join('\n');
}
function atomicWriteJsonFile(targetPath, data) {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
    const tmp = `${targetPath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, targetPath);
}
function readJsonObjSafe(filePath) {
    if (!filePath || !fs.existsSync(filePath))
        return null;
    try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        return isRecord(parsed) ? parsed : null;
    }
    catch {
        return null;
    }
}
function createHeartStorage({ stateDir = '', legacyModDataFile = '', log: logger } = {}) {
    const log = (text) => {
        if (typeof logger === 'function')
            logger(text);
    };
    const baseDir = stateDir ? path.resolve(String(stateDir)) : '';
    const dataFile = baseDir ? path.join(baseDir, 'hakimi-heart.json') : '';
    let store = null;
    function resolveLegacyCandidates() {
        const out = [];
        if (legacyModDataFile)
            out.push(path.resolve(String(legacyModDataFile)));
        if (baseDir) {
            out.push(path.join(baseDir, 'mods', 'hakimi-heart', '.hakimi-cache', 'heart-v1.json'));
            out.push(path.join(path.dirname(baseDir), 'mods', 'hakimi-heart', '.hakimi-cache', 'heart-v1.json'));
        }
        return out;
    }
    function ensureLoaded() {
        if (store)
            return store;
        const loaded = dataFile ? readJsonObjSafe(dataFile) : null;
        if (loaded) {
            store = {
                config: normalizeBuiltinHeartConfig(isRecord(loaded.config) ? loaded.config : {}),
                sessions: isRecord(loaded.sessions) ? loaded.sessions : {},
            };
            return store;
        }
        // 首次启动尝试从旧 MOD 数据无损迁移
        let migratedSessions = {};
        for (const cand of resolveLegacyCandidates()) {
            const legacy = readJsonObjSafe(cand);
            if (legacy && Object.keys(legacy).length > 0) {
                migratedSessions = legacy;
                log(`[hakimi-heart] 已从旧 MOD 数据自动无损迁移 ${Object.keys(legacy).length} 个私聊心智档案`);
                break;
            }
        }
        store = {
            config: normalizeBuiltinHeartConfig(DEFAULT_BUILTIN_HEART_CONFIG),
            sessions: migratedSessions,
        };
        if (dataFile && Object.keys(migratedSessions).length > 0) {
            try {
                atomicWriteJsonFile(dataFile, store);
            }
            catch (cause) {
                fallbackChannel.publish('memory.hakimi-heart-core:write:ensureLoaded.atomicWriteJsonFile', cause);
            }
        }
        return store;
    }
    // Batch chat updates; commands and config changes still commit immediately.
    let pendingSave;
    let generation = 0;
    let writing = Promise.resolve();
    function scheduleSave() {
        if (!dataFile || !store || pendingSave)
            return;
        pendingSave = setTimeout(flush, 500);
    }
    function flush() {
        if (!pendingSave)
            return writing;
        clearTimeout(pendingSave);
        pendingSave = undefined;
        const expected = generation;
        writing = writing.then(async () => {
            if (expected !== generation)
                return;
            const tmp = dataFile + '.pending.' + process.pid;
            try {
                await fs.promises.mkdir(baseDir, { recursive: true, mode: 0o700 });
                await fs.promises.writeFile(tmp, JSON.stringify(store), { encoding: 'utf8', mode: 0o600 });
                // Do not let a queued snapshot overwrite an explicit save or erasure.
                if (expected === generation)
                    fs.renameSync(tmp, dataFile);
                else
                    await fs.promises.unlink(tmp);
            }
            catch (err) {
                await fs.promises.unlink(tmp).catch((cleanupError) => {
                    if (cleanupError?.code !== 'ENOENT')
                        fallbackChannel.publish('memory.hakimi-heart-core:cleanup:flush.unlink');
                });
                log('[hakimi-heart] 异步保存失败: ' + message(err));
                if (expected === generation)
                    save();
            }
        });
        return writing;
    }
    function save() {
        generation++;
        clearTimeout(pendingSave);
        pendingSave = undefined;
        if (!dataFile || !store)
            return;
        try {
            atomicWriteJsonFile(dataFile, store);
        }
        catch (err) {
            log(`[hakimi-heart] 保存状态失败: ${message(err)}`);
        }
    }
    return { dataFile, ensureLoaded, flush, scheduleSave, save };
}
function createProjectionState() {
    const projections = new Map();
    function attachProjection(s, id, now) {
        if (!s || typeof s !== 'object')
            return;
        const cached = projections.get(id);
        if (cached && (!s.enabled || now - cached.at >= 600_000))
            projections.delete(id);
        const host = projections.get(id)?.profile || null;
        Object.defineProperty(s, 'host', { value: host, configurable: true, enumerable: false });
    }
    function applySingleChange(s, action, k, t) {
        if (!s)
            return false;
        if (action === '停用')
            return revoke(s, k, t);
        if (action === '恢复' && s.blocked.includes(k)) {
            s.blocked = s.blocked.filter((x) => x !== k);
        }
        else if (action === '完成' && s.wishes.includes(k)) {
            s.wishes = s.wishes.filter((x) => x !== k);
            if (s.wishMeta && k)
                delete s.wishMeta[k];
        }
        else if (action === '平复') {
            if (!s.hybrid) {
                s.mood = { v: 0, b: 0, at: t };
                s.lastMood = 0;
            }
            k = '心情';
        }
        else if (action === '暂停') {
            s.enabled = false;
            s.pending = null;
            k = '';
        }
        else if (action === '开启') {
            s.enabled = true;
            k = '';
        }
        else {
            return false;
        }
        s.events.unshift({ at: t, why: `${action} · ${k || '记录'}` });
        s.events = s.events.slice(0, 40);
        return true;
    }
    return { projections, attachProjection, applySingleChange };
}
function createConversationHooks({ ensureLoaded, attachProjection, scheduleSave, projections, }) {
    function isSessionEnabled(sessionKey) {
        if (!isPrivateSessionKeyLocal(sessionKey))
            return false;
        const db = ensureLoaded();
        const s = db.sessions[hashKey(sessionKey)];
        return Boolean(s && s.enabled !== false);
    }
    function observeMessage({ sessionKey = '', text = '', nowMs = Date.now() } = {}) {
        if (!isPrivateSessionKeyLocal(sessionKey) || !text)
            return false;
        const db = ensureLoaded();
        if (db.config.enabled === false)
            return false;
        const id = hashKey(sessionKey);
        if (!db.sessions[id])
            db.sessions[id] = fresh(nowMs);
        const s = db.sessions[id];
        if (s.enabled === false)
            return false;
        attachProjection(s, id, nowMs);
        observe(s, String(text), nowMs, db.config);
        scheduleSave();
        return true;
    }
    function onBeforeWake({ sessionKey = '', isOwnerSession = false, reason = '', unreadCount = 0, recentUserText = '', heartSnapshot = null, nowMs = Date.now(), } = {}) {
        if (!isOwnerSession || !isPrivateSessionKeyLocal(sessionKey))
            return { active: false };
        const db = ensureLoaded();
        if (db.config.enabled === false)
            return { active: false };
        const id = hashKey(sessionKey);
        if (!db.sessions[id]) {
            db.sessions[id] = fresh(nowMs);
            scheduleSave();
        }
        const s = db.sessions[id];
        if (s.enabled === false)
            return { active: false };
        if (heartSnapshot && heartSnapshot.enabled && heartSnapshot.linked) {
            projections.set(id, { profile: heartSnapshot, at: nowMs });
            attachProjection(s, id, nowMs);
            for (const blockedItem of heartSnapshot.blocked || []) {
                if (s.topics?.[blockedItem]) {
                    delete s.topics[blockedItem];
                    s.dream = '';
                }
                s.wishes = (s.wishes || []).filter((x) => x !== blockedItem);
                s.today = (s.today || []).filter((x) => x !== blockedItem);
            }
            const interaction = heartSnapshot.interaction;
            if (interaction && interaction.at > (s.lastSeen || 0)) {
                s.lastSeen = interaction.at;
                s.count += 1;
                if (interaction.goodnight)
                    s.sleep = nowMs;
                for (const topic of interaction.topics || []) {
                    if (s.blocked.includes(topic) || (heartSnapshot.blocked || []).includes(topic))
                        continue;
                    s.topics[topic] = [date(nowMs)];
                    if (!s.today.includes(topic))
                        s.today.push(topic);
                    if (interaction.wish && !s.wishes.includes(topic)) {
                        s.wishes.push(topic);
                        s.wishMeta = s.wishMeta && typeof s.wishMeta === 'object' ? s.wishMeta : {};
                        s.wishMeta[topic] = { createdAt: nowMs, remindedAt: 0 };
                        s.events.unshift({ at: nowMs, why: `共同心愿 · ${topic}` });
                        s.events = s.events.slice(0, 40);
                    }
                }
            }
            if (heartSnapshot.quiet || heartSnapshot.sleeping) {
                scheduleSave();
                return { active: true, extraPrompt: '' };
            }
        }
        else {
            attachProjection(s, id, nowMs);
        }
        const res = beforeWake(s, {
            reason,
            unreadCount,
            recentUserText,
            config: db.config,
        }, nowMs);
        scheduleSave();
        return { active: true, extraPrompt: res?.extraPrompt || '' };
    }
    function onAfterReply({ sessionKey = '', messages = [], nowMs = Date.now(), } = {}) {
        if (!isPrivateSessionKeyLocal(sessionKey))
            return false;
        const db = ensureLoaded();
        const s = db.sessions[hashKey(sessionKey)];
        if (!s?.enabled || !s.pending)
            return false;
        const p = s.pending;
        s.pending = null;
        if (nowMs - p.at < 600_000 &&
            Array.isArray(messages) &&
            messages.some((x) => String(x || '').includes(p.k))) {
            s.last = p;
        }
        scheduleSave();
        return true;
    }
    return { isSessionEnabled, observeMessage, onBeforeWake, onAfterReply };
}
function createHeartCommand({ ensureLoaded, save, projections, attachProjection, applySingleChange, }) {
    return function handleCommand({ sessionKey = '', isOwner = false, kind = 'private', args = '', growth = null, nowMs = Date.now(), } = {}) {
        if (!isOwner || !isPrivateSessionKeyLocal(sessionKey) || (kind && kind !== 'private')) {
            return { handled: false };
        }
        const db = ensureLoaded();
        const id = hashKey(sessionKey);
        const [action = '状态', k = ''] = String(args || '')
            .trim()
            .split(/\s+/)
            .filter(Boolean);
        const reply = (text) => ({ handled: true, reply: text });
        if (action === '免打扰') {
            if (k === '开') {
                db.config = normalizeBuiltinHeartConfig({ dndEnabled: true }, db.config);
                save();
                return reply(`已开启深夜免打扰（${db.config.dndStartHour}:00 - ${db.config.dndEndHour}:00）。`);
            }
            if (k === '关') {
                db.config = normalizeBuiltinHeartConfig({ dndEnabled: false }, db.config);
                save();
                return reply('已关闭深夜免打扰。');
            }
            const rangeM = /^(\d{1,2})[-–到至~:](\d{1,2})$/.exec(k);
            if (rangeM) {
                const startH = clampHour(rangeM[1], 23);
                const endH = clampHour(rangeM[2], 7);
                db.config = normalizeBuiltinHeartConfig({ dndEnabled: true, dndStartHour: startH, dndEndHour: endH }, db.config);
                save();
                return reply(`已更新免打扰时段为 ${startH}:00 - ${endH}:00。`);
            }
            return reply(`当前免打扰：${db.config.dndEnabled ? `开启（${db.config.dndStartHour}:00 - ${db.config.dndEndHour}:00）` : '关闭'}\n用法：/心 免打扰 23-7 | 开 | 关`);
        }
        if (action === '关闭主动') {
            db.config = normalizeBuiltinHeartConfig({ proactiveMuted: true }, db.config);
            save();
            return reply('已关闭哈基米之心的全部主动分享提醒。');
        }
        if (action === '开启主动') {
            db.config = normalizeBuiltinHeartConfig({ proactiveMuted: false, share: true }, db.config);
            save();
            return reply(`已开启主动分享提醒（每日上限 ${db.config.maxProactivePerDay} 次）。`);
        }
        if (action === '清空' && k === '确认') {
            projections.delete(id);
            delete db.sessions[id];
            save();
            return reply('本私聊的哈基米之心记录已清空，已停止学习。');
        }
        if (action === '开启' && !db.sessions[id]) {
            db.sessions[id] = fresh(nowMs);
            // 自动尝试开启并联动主体人格成长，免去手动多步口令
            if (isRecord(growth) && typeof growth.command === 'function') {
                try {
                    growth.command(sessionKey, '开启', '', nowMs);
                }
                catch (cause) {
                    fallbackChannel.publish('memory.hakimi-heart-core:fallback:handleCommand.command', cause);
                }
                try {
                    growth.command(sessionKey, '联动', '', nowMs);
                }
                catch (cause) {
                    fallbackChannel.publish('memory.hakimi-heart-core:fallback:handleCommand.command', cause);
                }
            }
            save();
            return reply(`已一键开启本私聊的「哈基米之心 3.0」（内置免 MOD，${id.slice(-6)}）。\n${HELP_TEXT}`);
        }
        const s = db.sessions[id];
        if (!s)
            return reply(`尚未开启。发送 /心 开启 即可在本私聊启用内置哈基米之心。\n${HELP_TEXT}`);
        attachProjection(s, id, nowMs);
        advance(s, nowMs, db.config);
        if (applySingleChange(s, action, k, nowMs)) {
            save();
            return reply(`已${action}${k ? ` · ${k}` : ''}`);
        }
        const v = view(s, nowMs);
        if (action === '状态') {
            save();
            return reply(`私聊 · ${id.slice(-6)}\n${s.enabled ? '' : '已暂停\n'}${formatStatusText(v)}\n${HELP_TEXT}`);
        }
        if (action === '日记') {
            return reply(v.diary
                .slice(0, 3)
                .map((x) => `${x.day} ${x.line}`)
                .join('\n') || '跨日后整理第一篇手记。');
        }
        if (action === '梦境')
            return reply(v.dream || '今天还没有记住梦。');
        if (action === '成长') {
            return reply(v.events
                .slice(0, 8)
                .map((e) => `${date(e.at)} ${e.why}`)
                .join('\n') || '还没有成长记录。');
        }
        return reply(HELP_TEXT);
    };
}
function createHeartPanel({ ensureLoaded, save, attachProjection, applySingleChange }) {
    function updateConfig(patch = {}) {
        const db = ensureLoaded();
        db.config = normalizeBuiltinHeartConfig(patch, db.config);
        save();
        return { ...db.config };
    }
    function getUiSnapshot({ id = '', nowMs = Date.now() } = {}) {
        const db = ensureLoaded();
        const keys = Object.keys(db.sessions);
        const chosenId = keys.includes(id) ? id : keys[0] || '';
        const s = chosenId ? db.sessions[chosenId] : null;
        if (s) {
            attachProjection(s, chosenId, nowMs);
            advance(s, nowMs, db.config);
        }
        return {
            ok: true,
            builtin: true,
            keys,
            id: chosenId,
            activeCount: keys.filter((k) => db.sessions[k]?.enabled !== false).length,
            config: { ...db.config },
            state: s ? view(s, nowMs) : null,
        };
    }
    function performUiAction({ id = '', action = '', k = '', nowMs = Date.now() } = {}) {
        const db = ensureLoaded();
        if (!id || !Object.hasOwn(db.sessions, id))
            return { ok: false, changed: false };
        const s = db.sessions[id];
        attachProjection(s, id, nowMs);
        const changed = applySingleChange(s, String(action || ''), String(k || ''), nowMs);
        if (changed)
            save();
        return { ok: true, changed, state: view(s, nowMs) };
    }
    return { updateConfig, getUiSnapshot, performUiAction };
}
export function createBuiltinHakimiHeart(options = {}) {
    const services = { ...createHeartStorage(options), ...createProjectionState() };
    const { dataFile, flush } = services;
    const { isSessionEnabled, observeMessage, onBeforeWake, onAfterReply } = createConversationHooks(services);
    const handleCommand = createHeartCommand(services);
    const { updateConfig, getUiSnapshot, performUiAction } = createHeartPanel(services);
    return {
        dataFile,
        flush,
        isSessionEnabled,
        observeMessage,
        handleCommand,
        onBeforeWake,
        onAfterReply,
        updateConfig,
        getUiSnapshot,
        performUiAction,
    };
}
export function getOrCreateBuiltinHakimiHeart({ stateDir = '', log = () => { } } = {}) {
    const existing = host.__hakimiBuiltinHeart;
    if (existing &&
        (!stateDir || existing.dataFile === path.join(path.resolve(String(stateDir)), 'hakimi-heart.json'))) {
        return existing;
    }
    const inst = createBuiltinHakimiHeart({ stateDir, log });
    host.__hakimiBuiltinHeart = inst;
    return inst;
}
/**
 * 合并内置哈基米之心提示词与外部扩展提示词；内置启用时自动过滤旧版独立 MOD，防止重复注入。
 */
export function mergeBuiltinHeartExtraPrompts({ stateDir = '', log = () => { }, key = '', ownerWake = false, isPrivate = false, isTargetKey = false, reason = '', unreadCount = 0, recentUserText = '', heartSnapshot = null, extraPrompts = [], } = {}) {
    const extraItems = Array.isArray(extraPrompts) ? extraPrompts : [];
    let builtinHeartExtra = '';
    let builtinActive = false;
    if (ownerWake && isPrivate && !isTargetKey) {
        try {
            const builtinHeart = getOrCreateBuiltinHakimiHeart({ stateDir, log });
            const bhRes = builtinHeart.onBeforeWake({
                sessionKey: key,
                isOwnerSession: true,
                reason,
                unreadCount,
                recentUserText,
                heartSnapshot,
            });
            if (bhRes?.active) {
                builtinActive = true;
                builtinHeartExtra = String(bhRes.extraPrompt || '').trim();
            }
        }
        catch (cause) {
            fallbackChannel.publish('memory.hakimi-heart-core:fallback:mergeBuiltinHeartExtraPrompts.getOrCreateBuiltinHakimiHeart', cause);
        }
    }
    const filtered = builtinActive || (ownerWake && isPrivate && host.__hakimiBuiltinHeart?.isSessionEnabled?.(key))
        ? extraItems.filter((item) => item?.extensionId !== 'hakimi-heart')
        : extraItems;
    return [...filtered.map((item) => String(item?.text || '').trim()), builtinHeartExtra]
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 1200);
}
