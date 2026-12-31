import { requestedAccess } from './plugin-services.js';
import fs from 'node:fs';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { normalizeSettingField, ALLOWED_HOOK_NAMES, VALID_SETTING_TYPES, SNAPSHOT_DIR_NAME, MARKET_SOURCE_FILE, isPlainObject, normalizeSettingOptions, inferSettingsFromDefaultConfig, normalizeActionDefs, collectExtFiles as collectExtFilesShared, computeDirStamp as computeDirStampShared, copyDirSnapshot as copyDirSnapshotShared, prepareDirectoryEntrySnapshot as prepareDirectoryEntrySnapshotShared, isPluginCallback, extractAllowedExtensionHooks, } from '../extensions/manifest-utils.js';
import {} from '../plugin-host.js';
import { hostForEntry } from '../plugin-hosts.js';
import { sanitizeTickDeliveries } from '../extensions/scheduled-text-policy.js';
import { normalizeExtensionModule, normalizeCapabilities } from '../extension-modules.js';
import { normalizeMenuGroup, normalizeMenuAliases, normalizeMenuCommands, } from '../extensions/menu-metadata.js';
export { fallbackChannel };
export function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
export { ALLOWED_HOOK_NAMES, VALID_SETTING_TYPES, SNAPSHOT_DIR_NAME, MARKET_SOURCE_FILE, isPlainObject, normalizeSettingOptions, normalizeSettingField, inferSettingsFromDefaultConfig, normalizeActionDefs, };
export const EXT_ID_RE = /^[a-z][a-z0-9-]{1,39}$/;
export const SKIP_DIR_NAMES = new Set([
    'node_modules',
    '.git',
    '.hakimi-cache',
    '.hakimi-downloads',
    '.trash',
]);
export const MAX_HOOK_EXTRA_PROMPT_CHARS = 500;
export const MAX_TOTAL_HOOK_EXTRA_PROMPT_CHARS = 1200;
export function sanitizeHookExtraPrompt(raw) {
    if (typeof raw !== 'string')
        return '';
    const cleaned = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
    if (!cleaned)
        return '';
    return cleaned.slice(0, MAX_HOOK_EXTRA_PROMPT_CHARS);
}
export function withTimeout(promise, ms, label) {
    let timer = null;
    return Promise.race([
        Promise.resolve(promise),
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(Object.assign(new Error(`${label} timeout (${ms}ms)`), { code: 'EPLUGIN_HOOK_TIMEOUT' })), ms);
            timer.unref?.();
        }),
    ]).finally(() => {
        if (timer)
            clearTimeout(timer);
    });
}
export function sanitizeHttpUrl(rawUrl) {
    const s = String(rawUrl || '')
        .trim()
        .slice(0, 500);
    if (!s)
        return '';
    try {
        const u = new URL(s);
        if (u.protocol === 'http:' || u.protocol === 'https:')
            return u.toString();
    }
    catch (cause) {
        fallbackChannel.publish('extensions.loader-helpers:lookup:sanitizeHttpUrl.URL', cause);
    }
    return '';
}
export function sanitizeSetupGuide(rawGuide) {
    if (!isPlainObject(rawGuide))
        return null;
    const VALID_STATUSES = new Set(['ok', 'warn', 'missing', 'info']);
    const checks = Array.isArray(rawGuide.checks)
        ? rawGuide.checks
            .slice(0, 30)
            .map((c) => {
            if (!isPlainObject(c))
                return null;
            const statusRaw = String(c.status || 'info')
                .trim()
                .toLowerCase();
            return {
                id: String(c.id || '')
                    .trim()
                    .slice(0, 48),
                label: String(c.label || '')
                    .trim()
                    .slice(0, 80),
                status: VALID_STATUSES.has(statusRaw) ? statusRaw : 'info',
                detail: String(c.detail || '')
                    .trim()
                    .slice(0, 400),
                actionId: String(c.actionId || '')
                    .trim()
                    .slice(0, 48),
                actionLabel: String(c.actionLabel || '')
                    .trim()
                    .slice(0, 48),
            };
        })
            .filter((c) => c && c.label)
        : [];
    const steps = Array.isArray(rawGuide.steps)
        ? rawGuide.steps
            .slice(0, 20)
            .map((st) => {
            if (!isPlainObject(st))
                return null;
            return {
                title: String(st.title || '')
                    .trim()
                    .slice(0, 100),
                detail: String(st.detail || '')
                    .trim()
                    .slice(0, 500),
                command: String(st.command || '')
                    .trim()
                    .slice(0, 400),
                actionId: String(st.actionId || '')
                    .trim()
                    .slice(0, 48),
                actionLabel: String(st.actionLabel || '')
                    .trim()
                    .slice(0, 60),
                url: sanitizeHttpUrl(st.url),
                urlLabel: String(st.urlLabel || '')
                    .trim()
                    .slice(0, 60),
            };
        })
            .filter((st) => st && (st.title || st.detail))
        : [];
    const links = Array.isArray(rawGuide.links)
        ? rawGuide.links
            .slice(0, 20)
            .map((lk) => {
            if (!isPlainObject(lk))
                return null;
            const url = sanitizeHttpUrl(lk.url);
            if (!url)
                return null;
            return {
                label: String(lk.label || url)
                    .trim()
                    .slice(0, 80),
                url,
                license: String(lk.license || '')
                    .trim()
                    .slice(0, 40),
            };
        })
            .filter(Boolean)
        : [];
    const rawPanelAction = String(rawGuide.panelAction || '').trim();
    const panelAction = /^[a-zA-Z0-9_-]{1,48}$/.test(rawPanelAction) ? rawPanelAction : '';
    const panelTitle = String(rawGuide.panelTitle || '')
        .trim()
        .slice(0, 80);
    const rawPanelHeight = Number(rawGuide.panelHeight);
    const panelHeight = Number.isFinite(rawPanelHeight)
        ? Math.max(320, Math.min(1200, Math.round(rawPanelHeight)))
        : 740;
    return {
        title: String(rawGuide.title || '环境初始化与使用引导')
            .trim()
            .slice(0, 120),
        summary: String(rawGuide.summary || '')
            .trim()
            .slice(0, 500),
        notice: String(rawGuide.notice || '')
            .trim()
            .slice(0, 600),
        ...(panelAction ? { panelAction, ...(panelTitle ? { panelTitle } : {}), panelHeight } : {}),
        checks,
        steps,
        links,
    };
}
export function readJsonFileSafe(filePath) {
    try {
        if (!fs.existsSync(filePath))
            return null;
        const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
        const parsed = JSON.parse(raw);
        return isPlainObject(parsed) ? parsed : null;
    }
    catch {
        return null;
    }
}
export function collectExtFiles(dir, base = dir, out = []) {
    return collectExtFilesShared(dir, base, out, SKIP_DIR_NAMES);
}
export function computeDirStamp(dir) {
    return computeDirStampShared(dir, SKIP_DIR_NAMES);
}
export function copyDirSnapshot(srcDir, dstDir) {
    return copyDirSnapshotShared(srcDir, dstDir, SKIP_DIR_NAMES);
}
export function prepareDirectoryEntrySnapshot(extRootDir, entryFileName, stamp) {
    return prepareDirectoryEntrySnapshotShared(extRootDir, entryFileName, stamp, SKIP_DIR_NAMES);
}
export function normalizeExtensionDef(rawMod, fileName, manifest = null) {
    const def = isPlainObject(rawMod) && typeof rawMod.default === 'object' ? rawMod.default : rawMod;
    if (!isPlainObject(def))
        return null;
    const fallbackId = fileName.replace(/\.(?:mjs|js|cjs)$/i, '');
    const id = String(def.id || manifest?.id || fallbackId)
        .trim()
        .replace(/[^\w.-]/g, '_');
    if (!id)
        return null;
    const commands = {};
    if (Array.isArray(def.commands)) {
        for (const item of def.commands) {
            const cleanCmd = String(item?.trigger || '').trim();
            if (cleanCmd && isPluginCallback(item?.handler)) {
                commands[cleanCmd] = item.handler;
            }
        }
    }
    else if (def.commands && typeof def.commands === 'object') {
        for (const [cmd, fn] of Object.entries(def.commands)) {
            const cleanCmd = String(cmd || '').trim();
            if (cleanCmd && isPluginCallback(fn)) {
                commands[cleanCmd] = fn;
            }
        }
    }
    const rawHooks = isPlainObject(def.hooks) ? def.hooks : def;
    const hooks = extractAllowedExtensionHooks(def);
    const onConfigChange = isPluginCallback(rawHooks?.onConfigChange)
        ? rawHooks.onConfigChange
        : isPluginCallback(def.onConfigChange)
            ? def.onConfigChange
            : null;
    const defaultConfig = isPlainObject(def.defaultConfig) ? { ...def.defaultConfig } : {};
    let settings = [];
    if (Array.isArray(def.settings)) {
        const seenKeys = new Set();
        for (const item of def.settings) {
            const norm = normalizeSettingField(item);
            if (norm && !seenKeys.has(norm.key)) {
                seenKeys.add(norm.key);
                settings.push(norm);
            }
        }
    }
    else if (Object.keys(defaultConfig).length > 0) {
        settings = inferSettingsFromDefaultConfig(defaultConfig);
    }
    const createExtensionDescriptor = () => {
        const actions = normalizeActionDefs(def.actions);
        const setupGuide = isPluginCallback(def.setupGuide) ? def.setupGuide : null;
        const modNorm = normalizeExtensionModule(def.module ?? manifest?.module);
        const capsuleId = String(def.capsuleId || manifest?.capsuleId || '')
            .trim()
            .slice(0, 64);
        const capsuleLabel = String(def.capsuleLabel || manifest?.capsuleLabel || '')
            .trim()
            .slice(0, 40);
        const capabilities = normalizeCapabilities(Array.isArray(manifest?.capabilities) ? manifest.capabilities : def.capabilities);
        const rawTags = Array.isArray(manifest?.tags) ? manifest.tags : Array.isArray(def.tags) ? def.tags : [];
        const tags = [
            ...new Set(rawTags
                .map((t) => String(t || '')
                .trim()
                .slice(0, 24))
                .filter(Boolean)),
        ].slice(0, 10);
        const menuGroup = normalizeMenuGroup(def.menuGroup ?? manifest?.menuGroup);
        const menuAliases = normalizeMenuAliases(Array.isArray(def.menuAliases) ? def.menuAliases : manifest?.menuAliases);
        const menuCommands = normalizeMenuCommands(Array.isArray(def.menuCommands) ? def.menuCommands : manifest?.menuCommands);
        const needsMenuCatalog = def.needsMenuCatalog === true || manifest?.needsMenuCatalog === true;
        return {
            id,
            name: String(def.name || manifest?.name || id)
                .trim()
                .slice(0, 60),
            version: String(def.version || manifest?.version || '1.0.0')
                .trim()
                .slice(0, 24),
            description: String(def.description || manifest?.description || '')
                .trim()
                .slice(0, 200),
            author: String(manifest?.author || def.author || '')
                .trim()
                .slice(0, 60),
            license: String(manifest?.license || def.license || '')
                .trim()
                .slice(0, 32),
            homepage: String(manifest?.homepage || def.homepage || '')
                .trim()
                .slice(0, 200),
            api: Number(manifest?.api ?? def.api ?? 1) || 1,
            module: modNorm.module,
            moduleLabel: modNorm.moduleLabel,
            capsuleId,
            capsuleLabel,
            tags,
            capabilities,
            hostAccess: requestedAccess(manifest?.hostAccess, def.hostAccess),
            menuGroup,
            menuAliases,
            menuCommands,
            needsMenuCatalog,
            commands,
            hooks,
            settings,
            defaultConfig,
            actions,
            setupGuide,
            hasSetupGuide: Boolean(setupGuide),
            onConfigChange,
        };
    };
    return createExtensionDescriptor();
}
export function coerceSettingValue(setting, rawVal, prevVal) {
    if (setting.type === 'boolean') {
        if (rawVal === undefined)
            return Boolean(prevVal);
        if (typeof rawVal === 'string')
            return rawVal === 'true' || rawVal === '1';
        return Boolean(rawVal);
    }
    if (setting.type === 'number') {
        if (rawVal === undefined || rawVal === '')
            return Number.isFinite(Number(prevVal)) ? Number(prevVal) : setting.default;
        let n = Number(rawVal);
        if (!Number.isFinite(n))
            return Number.isFinite(Number(prevVal)) ? Number(prevVal) : setting.default;
        if (setting.min !== undefined)
            n = Math.max(setting.min, n);
        if (setting.max !== undefined)
            n = Math.min(setting.max, n);
        return n;
    }
    if (setting.type === 'select') {
        if (rawVal === undefined)
            return prevVal !== undefined ? String(prevVal) : String(setting.default ?? '');
        const nextStr = String(rawVal);
        if (Array.isArray(setting.options) && setting.options.length > 0) {
            const allowed = new Set(setting.options.map((o) => String(o.value)));
            if (!allowed.has(nextStr))
                return prevVal !== undefined ? String(prevVal) : String(setting.options[0]?.value);
        }
        return nextStr;
    }
    if (rawVal === undefined)
        return prevVal !== undefined ? String(prevVal) : String(setting.default ?? '');
    return String(rawVal ?? '').slice(0, 4000);
}
