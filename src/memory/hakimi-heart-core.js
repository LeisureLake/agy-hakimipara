import { fallbackChannel } from '../runtime-error-telemetry.js';
// The public hook identifies the feature by name. Model instructions must not rename the speaker.
function formatHeartHint(prompt = '', modelFacing) {
    return modelFacing ? prompt.replace(/^【哈基米之心 · /, '【情绪状态 · ') : prompt;
}
const host = globalThis;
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
function readJsonObjSafe(filePath) {
    if (!filePath)
        return { kind: 'missing' };
    let text;
    try {
        text = fs.readFileSync(filePath, 'utf8');
    }
    catch (err) {
        return { kind: err.code === 'ENOENT' ? 'missing' : 'unreadable' };
    }
    try {
        const value = JSON.parse(text);
        if (isRecord(value))
            return { kind: 'ok', value, text };
    }
    catch {
        return { kind: 'invalid' };
    }
    return { kind: 'invalid' };
}
function validSessions(value) {
    return isRecord(value) && Object.values(value).every(row => isRecord(row) && Array.isArray(row.wishes) && Array.isArray(row.events) &&
        Array.isArray(row.diary) && Array.isArray(row.blocked) && isRecord(row.mood));
}
function legacySessions(paths, log) {
    const result = {};
    let sources = 0;
    for (const file of new Set(paths)) {
        const legacy = readJsonObjSafe(file);
        if (legacy.kind === 'missing')
            continue;
        if (legacy.kind !== 'ok' || !validSessions(legacy.value)) {
            log('[hakimi-heart] 旧版档案无法读取或结构异常，保留原件');
            continue;
        }
        if (!Object.keys(legacy.value).length)
            continue;
        if (++sources > 1) {
            log('[hakimi-heart] 多个旧版来源，按显式路径、mods、extensions 顺序仅采用首个有效档案');
            break;
        }
        for (const [id, state] of Object.entries(legacy.value)) {
            if (state.hybrid === true)
                state.hybrid = false;
            Object.defineProperty(result, id, { value: state, enumerable: true, writable: true, configurable: true });
        }
    }
    return result;
}
function cleanupHeart(tmp) {
    return fs.promises.unlink(tmp).catch((cause) => {
        if (cause.code !== 'ENOENT')
            fallbackChannel.publish('heart:cleanup');
    });
}
function atomicWriteJsonFile(targetPath, text, expected, staged) {
    const tmp = staged ?? targetPath + '.tmp.' + crypto.randomUUID();
    if (!staged) {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
        fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    }
    let consumed = false;
    try {
        if (!staged) {
            const check = readJsonObjSafe(tmp);
            if (check.kind !== 'ok' || check.text !== text)
                throw Error('存档暂存校验失败');
        }
        if (expected === null) {
            // An exclusive link cannot overwrite an archive created by a competing first launch.
            fs.linkSync(tmp, targetPath);
        }
        else {
            const current = readJsonObjSafe(targetPath);
            if (current.kind !== 'ok' || current.text !== expected)
                throw Error('存档已变化');
            fs.renameSync(tmp, targetPath);
            consumed = true;
        }
        return text;
    }
    finally {
        if (!consumed)
            void cleanupHeart(tmp);
    }
}
function legacyPaths(baseDir, explicit) {
    const paths = explicit ? [path.resolve(explicit)] : [];
    if (baseDir)
        for (const folder of ['mods', 'extensions']) {
            for (const root of [baseDir, path.dirname(baseDir)])
                paths.push(path.join(root, folder, 'hakimi-heart', '.hakimi-cache', 'heart-v1.json'));
        }
    return paths;
}
function createHeartStorage({ stateDir = '', legacyModDataFile = '', log: logger } = {}) {
    const log = (text) => {
        if (typeof logger === 'function')
            logger(text);
    };
    const baseDir = stateDir ? path.resolve(String(stateDir)) : '';
    const dataFile = baseDir ? path.join(baseDir, 'hakimi-heart.json') : '';
    let store = null;
    let revision = null;
    let protectedFile = false;
    let pendingSave;
    let generation = 0;
    let writing = Promise.resolve();
    function ensureLoaded() {
        if (store)
            return store;
        const loaded = readJsonObjSafe(dataFile);
        if (loaded.kind === 'ok' && validSessions(loaded.value.sessions) &&
            (loaded.value.config === undefined || isRecord(loaded.value.config))) {
            revision = loaded.text;
            const config = loaded.value.config ?? {};
            store = { ...loaded.value, config: { ...config, ...normalizeBuiltinHeartConfig(config) }, sessions: loaded.value.sessions };
            return store;
        }
        protectedFile = loaded.kind !== 'missing';
        if (protectedFile)
            log('[hakimi-heart] ' + (loaded.kind === 'unreadable' ? '读取失败' : '档案结构异常') + '，已停止写入，请检查备份后重启');
        const sessions = protectedFile ? {} : legacySessions(legacyPaths(baseDir, legacyModDataFile), log);
        store = { config: normalizeBuiltinHeartConfig(DEFAULT_BUILTIN_HEART_CONFIG), sessions };
        if (Object.keys(sessions).length)
            save();
        return store;
    }
    function scheduleSave() {
        if (!dataFile || !store || protectedFile || pendingSave)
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
            if (expected !== generation || protectedFile)
                return;
            const tmp = dataFile + '.pending.' + crypto.randomUUID();
            let owned = false;
            try {
                const text = JSON.stringify(store);
                await fs.promises.mkdir(baseDir, { recursive: true, mode: 0o700 });
                const handle = await fs.promises.open(tmp, 'wx', 0o600);
                owned = true;
                try {
                    await handle.writeFile(text);
                }
                finally {
                    await handle.close();
                }
                if (await fs.promises.readFile(tmp, 'utf8') !== text)
                    throw Error('存档暂存校验失败');
                if (expected !== generation)
                    return;
                owned = false;
                revision = atomicWriteJsonFile(dataFile, text, revision, tmp);
            }
            catch {
                log('[hakimi-heart] 异步保存失败，保留原档，等待下次保存');
            }
            finally {
                if (owned)
                    await cleanupHeart(tmp);
            }
        });
        return writing;
    }
    function save() {
        generation++;
        clearTimeout(pendingSave);
        pendingSave = undefined;
        if (!dataFile || !store || protectedFile)
            return;
        try {
            revision = atomicWriteJsonFile(dataFile, JSON.stringify(store, null, 2), revision);
        }
        catch {
            log('[hakimi-heart] 保存失败或原档已变化，未执行覆盖，请检查后重试');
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
    function onBeforeWake({ modelFacing = false, sessionKey = '', isOwnerSession = false, reason = '', unreadCount = 0, recentUserText = '', heartSnapshot = null, nowMs = Date.now(), } = {}) {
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
        return { active: true, extraPrompt: formatHeartHint(res?.extraPrompt, modelFacing) };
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
        db.config = { ...db.config, ...normalizeBuiltinHeartConfig(patch, db.config) };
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
                modelFacing: true,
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
