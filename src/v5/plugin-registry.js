import { isPluginCallback } from '../extensions/manifest-utils.js';
import { requestedAccess } from './plugin-services.js';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeMenuAliases, normalizeMenuCommands, normalizeMenuGroup } from '../extensions/menu-metadata.js';
import { DEFAULT_SKIP_DIR_NAMES as SKIP_DIR_NAMES, MARKET_SOURCE_FILE, isPlainObject, normalizeSettingField, inferSettingsFromDefaultConfig, normalizeActionDefs, extractAllowedExtensionHooks, computeDirStamp, prepareDirectoryEntrySnapshot, } from '../extensions/manifest-utils.js';
import { pathToFileURL } from 'node:url';
const reason = (error) => (error instanceof Error ? error.message : String(error));
async function readJsonFileSafe(filePath) {
    try {
        const raw = (await fs.promises.readFile(filePath, 'utf8')).replace(/^\uFEFF/, '');
        const parsed = JSON.parse(raw);
        return isPlainObject(parsed) ? parsed : null;
    }
    catch {
        return null;
    }
}
function normalizeLoadedTags(rawTags) {
    const uniqueTags = new Set();
    for (const rawTag of rawTags) {
        const tag = String(rawTag || '').trim().slice(0, 24);
        if (tag)
            uniqueTags.add(tag);
        if (uniqueTags.size === 10)
            break;
    }
    return [...uniqueTags];
}
function normalizeLoadedModule(rawMod, fileName, manifest = null) {
    const def = isPlainObject(rawMod) && typeof rawMod.default === 'object' ? rawMod.default : rawMod;
    if (!isPlainObject(def))
        return null;
    const fallbackId = fileName.replace(/\.(?:mjs|js|cjs)$/i, '');
    const id = String(def.id || manifest?.id || fallbackId)
        .trim()
        .replace(/[^\w.-]/g, '_');
    if (!id)
        return null;
    const commands = [];
    if (Array.isArray(def.commands)) {
        for (const c of def.commands) {
            const trigger = String(c?.trigger || '').trim();
            if (trigger && isPluginCallback(c?.handler)) {
                commands.push({
                    trigger,
                    description: String(c?.description || ''),
                    handler: c.handler,
                    isArrayStyle: true,
                });
            }
        }
    }
    else if (isPlainObject(def.commands)) {
        for (const [cmd, fn] of Object.entries(def.commands)) {
            const trigger = String(cmd || '').trim();
            if (trigger && isPluginCallback(fn)) {
                commands.push({
                    trigger,
                    description: '',
                    handler: fn,
                    isArrayStyle: false,
                });
            }
        }
    }
    const hooks = extractAllowedExtensionHooks(def);
    const onConfigChange = isPlainObject(def.hooks) && isPluginCallback(def.hooks.onConfigChange)
        ? def.hooks.onConfigChange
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
    const createLoadedPlugin = () => {
        const actions = normalizeActionDefs(def.actions);
        const setupGuide = isPluginCallback(def.setupGuide) ? def.setupGuide : null;
        const rawModule = def.module ?? manifest?.module ?? '';
        const capsuleId = String(def.capsuleId || manifest?.capsuleId || '')
            .trim()
            .slice(0, 64);
        const capsuleLabel = String(def.capsuleLabel || manifest?.capsuleLabel || '')
            .trim()
            .slice(0, 40);
        const capabilities = Array.isArray(manifest?.capabilities) ? manifest.capabilities : Array.isArray(def.capabilities) ? def.capabilities : [];
        const rawTags = Array.isArray(manifest?.tags) ? manifest.tags : Array.isArray(def.tags) ? def.tags : [];
        const tags = normalizeLoadedTags(rawTags);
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
            module: String(rawModule || '').trim(),
            capsuleId,
            capsuleLabel,
            tags,
            capabilities,
            hostAccess: requestedAccess(manifest?.hostAccess, def.hostAccess),
            menuGroup,
            menuAliases,
            menuCommands,
            needsMenuCatalog,
            fileName,
            commands,
            hooks,
            observeMessages: def.observeMessages === true,
            settings,
            defaultConfig,
            actions,
            setupGuide,
            onConfigChange,
        };
    };
    return createLoadedPlugin();
}
function unavailableDirectory(extId, manifest, marketSource, dirFull, fn, entryFile, error) {
    return {
        id: extId,
        name: String(manifest?.name || extId)
            .trim()
            .slice(0, 60),
        version: String(manifest?.version || '-')
            .trim()
            .slice(0, 24),
        description: error === undefined ? '已停用（未加载）' : '加载失败',
        author: String(manifest?.author || '')
            .trim()
            .slice(0, 60),
        license: String(manifest?.license || '')
            .trim()
            .slice(0, 32),
        homepage: String(manifest?.homepage || '')
            .trim()
            .slice(0, 200),
        api: Number(manifest?.api ?? 1) || 1,
        module: String(manifest?.module || '').trim(),
        capsuleId: String(manifest?.capsuleId || '')
            .trim()
            .slice(0, 64),
        capsuleLabel: String(manifest?.capsuleLabel || '')
            .trim()
            .slice(0, 40),
        tags: Array.isArray(manifest?.tags) ? manifest.tags : [],
        capabilities: Array.isArray(manifest?.capabilities) ? manifest.capabilities : [],
        source: marketSource ? 'market' : 'local',
        marketSource: marketSource || null,
        isDirectory: true,
        dirPath: dirFull,
        fileName: path.join(fn, entryFile),
        filePath: path.join(dirFull, entryFile),
        commands: [],
        commandTriggers: [],
        hooks: [],
        settings: [],
        defaultConfig: {},
        actions: [],
        hasSetupGuide: false,
        hasOnConfigChange: false,
        skippedDisabled: error === undefined,
        loadFailed: error !== undefined,
        ...(error === undefined ? {} : { loadError: error }),
    };
}
function unavailableFile(fileStemId, fn, full, error) {
    return {
        id: fileStemId,
        name: fileStemId,
        version: '-',
        description: error === undefined ? '已停用（未加载）' : '加载失败',
        author: '',
        license: '',
        homepage: '',
        api: 1,
        module: '',
        capsuleId: '',
        capsuleLabel: '',
        tags: [],
        capabilities: [],
        source: 'local',
        marketSource: null,
        isDirectory: false,
        fileName: fn,
        filePath: full,
        commands: [],
        commandTriggers: [],
        hooks: [],
        settings: [],
        defaultConfig: {},
        actions: [],
        hasSetupGuide: false,
        hasOnConfigChange: false,
        skippedDisabled: error === undefined,
        loadFailed: error !== undefined,
        ...(error === undefined ? {} : { loadError: error }),
    };
}
export function createPluginRegistry() {
    const plugins = new Map(); // id -> { meta, mod, commands, hooks, actions, onConfigChange }
    return plugins;
}
async function loadDirectory(plugins, loaded, disabledSet, dirPath, fn) {
    if (SKIP_DIR_NAMES.has(fn))
        return;
    const dirFull = path.join(dirPath, fn);
    const [manifest, marketSource] = await Promise.all([
        readJsonFileSafe(path.join(dirFull, 'extension.json')),
        readJsonFileSafe(path.join(dirFull, MARKET_SOURCE_FILE)),
    ]);
    const extId = String(manifest?.id || fn)
        .trim()
        .replace(/[^\w.-]/g, '_');
    const isSafeRel = (candidate) => {
        if (!candidate || candidate.includes('\0'))
            return false;
        const resolved = path.resolve(dirFull, candidate);
        const rel = path.relative(dirFull, resolved);
        return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
    };
    let entryFile = String(manifest?.entry || 'index.mjs').trim();
    const candidates = new Set([entryFile, 'index.mjs', 'index.js']);
    entryFile = '';
    for (const candidate of candidates) {
        if (!isSafeRel(candidate))
            continue;
        const exists = await fs.promises.access(path.resolve(dirFull, candidate)).then(() => true, () => false);
        if (exists) {
            entryFile = candidate;
            break;
        }
    }
    if (!entryFile)
        return;
    if (disabledSet.has(extId) || disabledSet.has(fn)) {
        loaded.push(unavailableDirectory(extId, manifest, marketSource, dirFull, fn, entryFile));
        return;
    }
    try {
        const stamp = computeDirStamp(dirFull);
        const snapEntry = prepareDirectoryEntrySnapshot(dirFull, entryFile, stamp);
        const url = pathToFileURL(snapEntry).href + '?v=' + stamp + '_' + Date.now();
        const raw = await import(url);
        const norm = normalizeLoadedModule(raw, fn, manifest);
        if (!norm)
            throw new Error('扩展未导出有效默认对象');
        const meta = {
            id: norm.id,
            name: norm.name,
            version: norm.version,
            description: norm.description,
            author: norm.author,
            license: norm.license,
            homepage: norm.homepage,
            api: norm.api,
            module: norm.module,
            capsuleId: norm.capsuleId,
            capsuleLabel: norm.capsuleLabel,
            tags: norm.tags,
            capabilities: norm.capabilities,
            hostAccess: norm.hostAccess,
            menuGroup: norm.menuGroup,
            menuAliases: norm.menuAliases,
            menuCommands: norm.menuCommands,
            needsMenuCatalog: norm.needsMenuCatalog,
            source: marketSource ? 'market' : 'local',
            marketSource: marketSource || null,
            isDirectory: true,
            dirPath: dirFull,
            fileName: path.join(fn, entryFile),
            filePath: path.join(dirFull, entryFile),
            commands: norm.commands.map((c) => ({ trigger: c.trigger, description: c.description })),
            commandTriggers: norm.commands.map((c) => c.trigger),
            hooks: Object.keys(norm.hooks),
            observeMessages: norm.observeMessages,
            settings: norm.settings,
            defaultConfig: norm.defaultConfig,
            actions: Object.values(norm.actions).map((a) => ({
                id: a.id,
                label: a.label,
                description: a.description,
                ...(a.hidden ? { hidden: true } : {}),
                ...(a.timeoutMs ? { timeoutMs: a.timeoutMs } : {}),
            })),
            hasSetupGuide: typeof norm.setupGuide === 'function',
            hasOnConfigChange: typeof norm.onConfigChange === 'function',
            skippedDisabled: false,
            loadFailed: false,
        };
        plugins.set(norm.id, { meta, norm });
        loaded.push(meta);
    }
    catch (err) {
        const errMsg = String(reason(err)).slice(0, 200);
        loaded.push(unavailableDirectory(extId, manifest, marketSource, dirFull, fn, entryFile, errMsg));
    }
}
async function loadFile(plugins, loaded, disabledSet, dirPath, fn) {
    const fileStemId = fn.replace(/\.(?:mjs|js)$/i, '');
    const full = path.join(dirPath, fn);
    if (disabledSet.has(fileStemId)) {
        loaded.push(unavailableFile(fileStemId, fn, full));
        return;
    }
    try {
        const stat = await fs.promises.stat(full);
        const url = pathToFileURL(full).href + '?v=' + Math.round(stat.mtimeMs) + '_' + Date.now();
        const raw = await import(url);
        const norm = normalizeLoadedModule(raw, fn);
        if (!norm)
            throw new Error('扩展未导出有效默认对象');
        const meta = {
            id: norm.id,
            name: norm.name,
            version: norm.version,
            description: norm.description,
            author: norm.author,
            license: norm.license,
            homepage: norm.homepage,
            api: norm.api,
            module: norm.module,
            capsuleId: norm.capsuleId,
            capsuleLabel: norm.capsuleLabel,
            tags: norm.tags,
            capabilities: norm.capabilities,
            hostAccess: norm.hostAccess,
            menuGroup: norm.menuGroup,
            menuAliases: norm.menuAliases,
            menuCommands: norm.menuCommands,
            needsMenuCatalog: norm.needsMenuCatalog,
            source: 'local',
            marketSource: null,
            isDirectory: false,
            fileName: fn,
            filePath: full,
            commands: norm.commands.map((c) => ({ trigger: c.trigger, description: c.description })),
            commandTriggers: norm.commands.map((c) => c.trigger),
            hooks: Object.keys(norm.hooks),
            observeMessages: norm.observeMessages,
            settings: norm.settings,
            defaultConfig: norm.defaultConfig,
            actions: Object.values(norm.actions).map((a) => ({
                id: a.id,
                label: a.label,
                description: a.description,
                ...(a.hidden ? { hidden: true } : {}),
                ...(a.timeoutMs ? { timeoutMs: a.timeoutMs } : {}),
            })),
            hasSetupGuide: typeof norm.setupGuide === 'function',
            hasOnConfigChange: typeof norm.onConfigChange === 'function',
            skippedDisabled: false,
            loadFailed: false,
        };
        plugins.set(norm.id, { meta, norm });
        loaded.push(meta);
    }
    catch (err) {
        const errMsg = String(reason(err)).slice(0, 200);
        loaded.push(unavailableFile(fileStemId, fn, full, errMsg));
    }
}
export async function loadFromDir(plugins, dirPath, disabledList = [], allowedNames) {
    const allowed = Array.isArray(allowedNames) ? new Set(allowedNames) : null;
    plugins.clear();
    if (!dirPath)
        return [];
    const disabledSet = new Set(Array.isArray(disabledList) ? disabledList.map((x) => String(x || '').trim()) : []);
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true }).catch((err) => {
        if (err.code === 'ENOENT')
            return [];
        throw err;
    });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const loaded = [];
    for (const entry of entries) {
        const fn = entry.name;
        if (allowed && !allowed.has(fn))
            continue;
        if (fn.startsWith('_') || fn.startsWith('.'))
            continue;
        if (entry.isDirectory()) {
            await loadDirectory(plugins, loaded, disabledSet, dirPath, fn);
            continue;
        }
        if (!entry.isFile() || /\.example\./i.test(fn) || !/\.(?:mjs|js)$/i.test(fn))
            continue;
        await loadFile(plugins, loaded, disabledSet, dirPath, fn);
    }
    return loaded;
}
