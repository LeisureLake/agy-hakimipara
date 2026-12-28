export function isPluginCallback(value) {
    return typeof value === 'function';
}
/**
 * 扩展清单、设置项、调试动作与目录快照共享纯工具模块 (src/extensions/manifest-utils.js)
 *
 * 供宿主侧 (src/extensions/loader-helpers.js) 与隔离沙箱子进程 (src/plugin-host-worker.mjs) 共用，
 * 消除 ~200 行重复归一化代码以及沙箱/进程内 Hook 白名单漂移。
 */
import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
export const ALLOWED_HOOK_NAMES = Object.freeze([
    'onMessage',
    'onMessageSummary',
    'onBeforeWake',
    'onAfterReply',
    'onReplyDelivered',
    'onTick',
]);
export const VALID_SETTING_TYPES = new Set([
    'boolean',
    'text',
    'password',
    'number',
    'textarea',
    'select',
]);
export const DEFAULT_SKIP_DIR_NAMES = new Set([
    'node_modules',
    '.git',
    '.hakimi-cache',
    '.hakimi-downloads',
    '.trash',
]);
export const SNAPSHOT_DIR_NAME = '.hakimi-cache';
export const MARKET_SOURCE_FILE = '.hakimi-source.json';
export function isPlainObject(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}
export function normalizeSettingOptions(rawOpts) {
    if (!Array.isArray(rawOpts))
        return [];
    const out = [];
    for (const item of rawOpts.slice(0, 50)) {
        if (typeof item === 'string' || typeof item === 'number') {
            const val = String(item);
            out.push({ label: val, value: val });
        }
        else if (isPlainObject(item) && item.value !== undefined) {
            const val = String(item.value);
            out.push({ label: String(item.label ?? val).slice(0, 60), value: val });
        }
    }
    return out;
}
export function normalizeSettingField(raw) {
    if (!isPlainObject(raw))
        return null;
    const key = String(raw.key || '')
        .trim()
        .replace(/[^\w.-]/g, '')
        .slice(0, 64);
    if (!key)
        return null;
    let type = String(raw.type || '')
        .trim()
        .toLowerCase();
    if (!VALID_SETTING_TYPES.has(type)) {
        if (typeof raw.default === 'boolean')
            type = 'boolean';
        else if (typeof raw.default === 'number')
            type = 'number';
        else if (Array.isArray(raw.options) && raw.options.length > 0)
            type = 'select';
        else
            type = 'text';
    }
    const secret = raw.secret === true || type === 'password';
    let defVal;
    if (type === 'boolean')
        defVal = Boolean(raw.default);
    else if (type === 'number')
        defVal = Number.isFinite(Number(raw.default)) ? Number(raw.default) : 0;
    else
        defVal = raw.default !== undefined && raw.default !== null ? String(raw.default) : '';
    const out = {
        key,
        label: String(raw.label || key)
            .trim()
            .slice(0, 60),
        type,
        secret,
        default: defVal,
        description: String(raw.description || '')
            .trim()
            .slice(0, 200),
        placeholder: String(raw.placeholder || '')
            .trim()
            .slice(0, 120),
    };
    if (type === 'number') {
        if (Number.isFinite(Number(raw.min)))
            out.min = Number(raw.min);
        if (Number.isFinite(Number(raw.max)))
            out.max = Number(raw.max);
        if (Number.isFinite(Number(raw.step)) && Number(raw.step) > 0)
            out.step = Number(raw.step);
    }
    if (type === 'select') {
        out.options = normalizeSettingOptions(raw.options);
    }
    return out;
}
export function inferSettingsFromDefaultConfig(defaultCfg) {
    if (!isPlainObject(defaultCfg))
        return [];
    const inferred = [];
    for (const [rawK, rawV] of Object.entries(defaultCfg).slice(0, 40)) {
        const key = String(rawK || '')
            .trim()
            .replace(/[^\w.-]/g, '')
            .slice(0, 64);
        if (!key)
            continue;
        let type = 'text';
        if (typeof rawV === 'boolean')
            type = 'boolean';
        else if (typeof rawV === 'number')
            type = 'number';
        else if (/(?:key|secret|token|password|cookie)/i.test(key))
            type = 'password';
        else if (typeof rawV === 'string' && rawV.includes('\n'))
            type = 'textarea';
        else if (typeof rawV !== 'string')
            continue;
        inferred.push(normalizeSettingField({ key, label: key, type, default: rawV }));
    }
    return inferred.filter((value) => value !== null);
}
export function normalizeActionDefs(rawActions) {
    const out = {};
    if (!isPlainObject(rawActions))
        return out;
    for (const [rawId, rawSpec] of Object.entries(rawActions).slice(0, 20)) {
        const id = String(rawId || '')
            .trim()
            .replace(/[^\w.-]/g, '')
            .slice(0, 48);
        if (!id)
            continue;
        if (isPluginCallback(rawSpec)) {
            out[id] = { id, label: id, description: '', run: rawSpec };
        }
        else if (isPlainObject(rawSpec) && isPluginCallback(rawSpec.run)) {
            const rawTimeout = Number(rawSpec.timeoutMs);
            const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0
                ? Math.max(3000, Math.min(180_000, Math.round(rawTimeout)))
                : undefined;
            out[id] = {
                id,
                label: String(rawSpec.label || id)
                    .trim()
                    .slice(0, 48),
                description: String(rawSpec.description || '')
                    .trim()
                    .slice(0, 160),
                hidden: Boolean(rawSpec.hidden),
                ...(timeoutMs ? { timeoutMs } : {}),
                run: rawSpec.run,
            };
        }
    }
    return out;
}
export function extractAllowedExtensionHooks(def) {
    const hooks = {};
    const rawHooks = isPlainObject(def?.hooks) ? def.hooks : def;
    for (const hookName of ALLOWED_HOOK_NAMES) {
        if (isPluginCallback(rawHooks?.[hookName])) {
            const callback = rawHooks[hookName];
            if (callback)
                hooks[hookName] = callback;
        }
    }
    if (def?.observeMessages === true && hooks.onMessage) {
        hooks.onMessageObserved = hooks.onMessage;
        delete hooks.onMessage;
    }
    return hooks;
}
export function collectExtFiles(dir, base = dir, out = [], skipDirs = DEFAULT_SKIP_DIR_NAMES) {
    let entries = [];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    }
    catch {
        return out;
    }
    for (const ent of entries) {
        if (skipDirs.has(ent.name))
            continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
            collectExtFiles(full, base, out, skipDirs);
        }
        else if (ent.isFile()) {
            out.push(path.relative(base, full));
        }
    }
    return out;
}
export function computeDirStamp(dir, skipDirs = DEFAULT_SKIP_DIR_NAMES) {
    const files = collectExtFiles(dir, dir, [], skipDirs);
    let maxMtime = 0;
    for (const rel of files) {
        try {
            const m = fs.statSync(path.join(dir, rel)).mtimeMs;
            if (m > maxMtime)
                maxMtime = m;
        }
        catch (cause) {
            fallbackChannel.publish('extensions.manifest-utils:lookup:computeDirStamp.statSync', cause);
        }
    }
    return `${Math.round(maxMtime)}_${files.length}`;
}
export function copyDirSnapshot(srcDir, dstDir, skipDirs = DEFAULT_SKIP_DIR_NAMES) {
    fs.mkdirSync(dstDir, { recursive: true });
    for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
        if (skipDirs.has(ent.name))
            continue;
        const src = path.join(srcDir, ent.name);
        const dst = path.join(dstDir, ent.name);
        if (ent.isDirectory()) {
            copyDirSnapshot(src, dst, skipDirs);
        }
        else if (ent.isFile()) {
            fs.copyFileSync(src, dst);
        }
    }
}
export function prepareDirectoryEntrySnapshot(extRootDir, entryFileName, stamp, skipDirs = DEFAULT_SKIP_DIR_NAMES) {
    const cacheRoot = path.join(extRootDir, SNAPSHOT_DIR_NAME);
    const snapDir = path.join(cacheRoot, stamp);
    if (!fs.existsSync(path.join(snapDir, entryFileName))) {
        copyDirSnapshot(extRootDir, snapDir, skipDirs);
    }
    try {
        for (const ent of fs.readdirSync(cacheRoot, { withFileTypes: true })) {
            if (ent.isDirectory() && ent.name !== stamp) {
                fs.rmSync(path.join(cacheRoot, ent.name), { recursive: true, force: true });
            }
        }
    }
    catch (cause) {
        fallbackChannel.publish('extensions.manifest-utils:cleanup:prepareDirectoryEntrySnapshot.rmSync', cause);
    }
    return path.join(snapDir, entryFileName);
}
