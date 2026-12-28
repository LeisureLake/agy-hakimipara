import path from 'node:path';
import fs from 'node:fs';
import {} from '../plugin-host.js';
import { SKIP_DIR_NAMES, readJsonFileSafe, computeDirStamp, prepareDirectoryEntrySnapshot, normalizeExtensionDef, errorMessage, fallbackChannel, } from './extension-definition.js';
import { normalizeExtensionModule, normalizeCapabilities } from '../extension-modules.js';
import { hostForEntry } from '../plugin-hosts.js';
import { normalizeMenuGroup, normalizeMenuAliases, normalizeMenuCommands, } from '../extensions/menu-metadata.js';
import { isPlainObject, MARKET_SOURCE_FILE } from '../extensions/manifest-utils.js';
import { pathToFileURL } from 'node:url';
function recordUnavailablePlugin(m, prev, nextMap, log) {
    const modNorm = normalizeExtensionModule(m.module);
    const caps = normalizeCapabilities(m.capabilities);
    if (m.skippedDisabled) {
        nextMap.set(m.id, {
            id: m.id,
            name: prev?.name || m.name || m.id,
            version: prev?.version || m.version || '-',
            description: prev?.description || '已停用（未加载）',
            author: m.author || prev?.author || '',
            license: m.license || prev?.license || '',
            homepage: m.homepage || prev?.homepage || '',
            api: m.api || prev?.api || 1,
            module: modNorm.module,
            moduleLabel: modNorm.moduleLabel,
            capsuleId: String(m.capsuleId || prev?.capsuleId || '')
                .trim()
                .slice(0, 64),
            capsuleLabel: String(m.capsuleLabel || prev?.capsuleLabel || '')
                .trim()
                .slice(0, 40),
            tags: Array.isArray(m.tags) ? m.tags : prev?.tags || [],
            capabilities: caps,
            source: m.source || prev?.source || 'local',
            marketSource: m.marketSource || prev?.marketSource || null,
            isDirectory: Boolean(m.isDirectory),
            dirPath: m.dirPath || '',
            fileName: m.fileName,
            filePath: m.filePath,
            commands: {},
            hooks: {},
            settings: prev?.settings || [],
            defaultConfig: prev?.defaultConfig || {},
            actions: {},
            hasSetupGuide: false,
            hasOnConfigChange: false,
            skippedDisabled: true,
            loadedAt: Date.now(),
            enabled: false,
            errorCount: prev?.errorCount || 0,
            lastError: prev?.lastError || '',
            hitCount: prev?.hitCount || 0,
            loadFailed: false,
        });
        return true;
    }
    if (m.loadFailed) {
        const msg = String(m.loadError || '扩展加载失败').slice(0, 200);
        log(`[extensions] 沙箱加载扩展 ${m.fileName} 失败: ${msg}`);
        nextMap.set(m.id, {
            id: m.id,
            name: m.name || m.id,
            version: m.version || '-',
            description: '加载失败',
            author: m.author || '',
            license: m.license || '',
            homepage: m.homepage || '',
            api: m.api || 1,
            module: modNorm.module,
            moduleLabel: modNorm.moduleLabel,
            capsuleId: String(m.capsuleId || '')
                .trim()
                .slice(0, 64),
            capsuleLabel: String(m.capsuleLabel || '')
                .trim()
                .slice(0, 40),
            tags: Array.isArray(m.tags) ? m.tags : [],
            capabilities: caps,
            source: m.source || 'local',
            marketSource: m.marketSource || null,
            isDirectory: Boolean(m.isDirectory),
            dirPath: m.dirPath || '',
            fileName: m.fileName,
            filePath: m.filePath,
            commands: {},
            hooks: {},
            settings: [],
            defaultConfig: {},
            actions: {},
            hasSetupGuide: false,
            hasOnConfigChange: false,
            skippedDisabled: false,
            loadedAt: Date.now(),
            enabled: false,
            errorCount: (prev?.errorCount || 0) + 1,
            lastError: msg,
            hitCount: prev?.hitCount || 0,
            loadFailed: true,
        });
        return true;
    }
    return false;
}
export async function reloadExtensionsSandboxed({ sandboxHost, prevStats, scope, warm, validate, disabledIds, registry, log = () => { }, }) {
    const nextMap = new Map();
    const manifests = await sandboxHost.reload({
        scope,
        warm,
        validate,
        disabledIds: [...disabledIds],
    });
    for (const m of manifests) {
        if (scope && hostForEntry(m.fileName) !== scope && registry.has(m.id)) {
            const existing = registry.get(m.id);
            if (existing)
                nextMap.set(m.id, existing);
            continue;
        }
        const prev = prevStats.get(m.id);
        const modNorm = normalizeExtensionModule(m.module);
        const caps = normalizeCapabilities(m.capabilities);
        if (recordUnavailablePlugin(m, prev, nextMap, log))
            continue;
        const isDisabled = disabledIds.has(m.id);
        const cmdMap = {};
        for (const trig of m.commandTriggers || (m.commands || []).map((c) => c.trigger)) {
            if (trig)
                cmdMap[trig] = true;
        }
        const hookMap = {};
        for (const hk of m.hooks || []) {
            if (hk)
                hookMap[hk] = true;
        }
        const actionMap = {};
        for (const act of m.actions || []) {
            if (act?.id) {
                actionMap[act.id] = {
                    id: act.id,
                    label: act.label || act.id,
                    description: act.description || '',
                    ...(act.hidden ? { hidden: true } : {}),
                    ...(act.timeoutMs ? { timeoutMs: act.timeoutMs } : {}),
                };
            }
        }
        nextMap.set(m.id, {
            id: m.id,
            name: m.name || m.id,
            version: m.version || '1.0.0',
            description: m.description || '',
            author: m.author || '',
            license: m.license || '',
            homepage: m.homepage || '',
            api: m.api || 1,
            module: modNorm.module,
            moduleLabel: modNorm.moduleLabel,
            capsuleId: String(m.capsuleId || '')
                .trim()
                .slice(0, 64),
            capsuleLabel: String(m.capsuleLabel || '')
                .trim()
                .slice(0, 40),
            tags: Array.isArray(m.tags) ? m.tags : [],
            capabilities: caps,
            menuGroup: normalizeMenuGroup(m.menuGroup),
            menuAliases: normalizeMenuAliases(m.menuAliases),
            menuCommands: normalizeMenuCommands(m.menuCommands),
            needsMenuCatalog: m.needsMenuCatalog === true,
            source: m.source || 'local',
            marketSource: m.marketSource || null,
            isDirectory: Boolean(m.isDirectory),
            dirPath: m.dirPath || '',
            fileName: m.fileName,
            filePath: m.filePath,
            commands: isDisabled ? {} : cmdMap,
            hooks: isDisabled ? {} : hookMap,
            observeMessages: m.observeMessages === true,
            settings: Array.isArray(m.settings) ? m.settings : [],
            defaultConfig: isPlainObject(m.defaultConfig) ? m.defaultConfig : {},
            actions: isDisabled ? {} : actionMap,
            hasSetupGuide: isDisabled ? false : Boolean(m.hasSetupGuide),
            hasOnConfigChange: isDisabled ? false : Boolean(m.hasOnConfigChange),
            skippedDisabled: false,
            loadedAt: Date.now(),
            enabled: !isDisabled,
            errorCount: prev?.errorCount || 0,
            lastError: prev?.lastError || '',
            hitCount: prev?.hitCount || 0,
            loadFailed: false,
        });
    }
    return nextMap;
}
function readDirectoryEntry(fn, { extDir, log }) {
    if (SKIP_DIR_NAMES.has(fn))
        return null;
    const dirFull = path.join(extDir, fn);
    const manifest = readJsonFileSafe(path.join(dirFull, 'extension.json'));
    const marketSource = readJsonFileSafe(path.join(dirFull, MARKET_SOURCE_FILE));
    const extId = String(manifest?.id || fn)
        .trim()
        .replace(/[^\w.-]/g, '_');
    let entryFile = String(manifest?.entry || 'index.mjs').trim();
    const baseDirResolved = path.resolve(dirFull);
    const entryResolved = path.resolve(dirFull, entryFile);
    const entryRel = path.relative(baseDirResolved, entryResolved);
    if (!entryRel || entryRel.startsWith('..') || path.isAbsolute(entryRel)) {
        log(`[extensions] 拒绝越界入口路径: ${fn} -> ${entryFile}`);
        return null;
    }
    if (!fs.existsSync(entryResolved)) {
        if (fs.existsSync(path.join(dirFull, 'index.mjs')))
            entryFile = 'index.mjs';
        else if (fs.existsSync(path.join(dirFull, 'index.js')))
            entryFile = 'index.js';
        else
            return null;
    }
    const fullPath = path.join(dirFull, entryFile);
    return { fullPath, dirFull, manifest, marketSource, entryFile, extId };
}
async function loadDirectory(fn, discovery) {
    const entry = readDirectoryEntry(fn, discovery);
    if (!entry)
        return;
    const { fullPath, dirFull, manifest, marketSource, entryFile, extId } = entry;
    const { log, prevStats, disabledIds, nextMap } = discovery;
    if (disabledIds.has(extId) || disabledIds.has(fn)) {
        const prev = prevStats.get(extId) || prevStats.get(fn);
        const modNorm = normalizeExtensionModule(manifest?.module);
        nextMap.set(extId, {
            id: extId,
            name: prev?.name || String(manifest?.name || extId),
            version: prev?.version || String(manifest?.version || '-'),
            description: prev?.description || '已停用（未加载）',
            author: String(manifest?.author || ''),
            license: String(manifest?.license || ''),
            homepage: String(manifest?.homepage || ''),
            api: Number(manifest?.api ?? 1) || 1,
            module: modNorm.module,
            moduleLabel: modNorm.moduleLabel,
            capsuleId: String(manifest?.capsuleId || prev?.capsuleId || '')
                .trim()
                .slice(0, 64),
            capsuleLabel: String(manifest?.capsuleLabel || prev?.capsuleLabel || '')
                .trim()
                .slice(0, 40),
            tags: Array.isArray(manifest?.tags) ? manifest.tags : [],
            capabilities: normalizeCapabilities(manifest?.capabilities),
            source: marketSource ? 'market' : 'local',
            marketSource: marketSource || null,
            isDirectory: true,
            dirPath: dirFull,
            fileName: path.join(fn, entryFile),
            filePath: fullPath,
            commands: {},
            hooks: {},
            settings: prev?.settings || [],
            defaultConfig: prev?.defaultConfig || {},
            actions: {},
            setupGuide: null,
            hasSetupGuide: false,
            onConfigChange: null,
            skippedDisabled: true,
            loadedAt: Date.now(),
            enabled: false,
            errorCount: prev?.errorCount || 0,
            lastError: prev?.lastError || '',
            hitCount: prev?.hitCount || 0,
            loadFailed: false,
        });
        return;
    }
    try {
        const stamp = computeDirStamp(dirFull);
        const snapEntry = prepareDirectoryEntrySnapshot(dirFull, entryFile, stamp);
        const href = `${pathToFileURL(snapEntry).href}?v=${encodeURIComponent(stamp)}`;
        const mod = await import(href);
        const norm = normalizeExtensionDef(mod, fn, manifest);
        if (!norm)
            throw new Error('扩展未导出有效默认对象');
        const prev = prevStats.get(norm.id);
        const isDisabled = disabledIds.has(norm.id);
        nextMap.set(norm.id, {
            ...norm,
            commands: isDisabled ? {} : norm.commands,
            hooks: isDisabled ? {} : norm.hooks,
            actions: isDisabled ? {} : norm.actions,
            setupGuide: isDisabled ? null : norm.setupGuide,
            hasSetupGuide: isDisabled ? false : Boolean(norm.setupGuide),
            onConfigChange: isDisabled ? null : norm.onConfigChange,
            skippedDisabled: false,
            source: marketSource ? 'market' : 'local',
            marketSource: marketSource || null,
            isDirectory: true,
            dirPath: dirFull,
            fileName: path.join(fn, entryFile),
            filePath: fullPath,
            loadedAt: Date.now(),
            enabled: !isDisabled,
            errorCount: prev?.errorCount || 0,
            lastError: prev?.lastError || '',
            hitCount: prev?.hitCount || 0,
            loadFailed: false,
        });
    }
    catch (err) {
        const msg = String(errorMessage(err)).slice(0, 200);
        log(`[extensions] 加载目录扩展 ${fn} 失败: ${msg}`);
        const modNorm = normalizeExtensionModule(manifest?.module);
        nextMap.set(extId, {
            id: extId,
            name: String(manifest?.name || extId),
            version: String(manifest?.version || '-'),
            description: '加载失败',
            author: String(manifest?.author || ''),
            license: String(manifest?.license || ''),
            homepage: String(manifest?.homepage || ''),
            api: Number(manifest?.api ?? 1) || 1,
            module: modNorm.module,
            moduleLabel: modNorm.moduleLabel,
            capsuleId: String(manifest?.capsuleId || '')
                .trim()
                .slice(0, 64),
            capsuleLabel: String(manifest?.capsuleLabel || '')
                .trim()
                .slice(0, 40),
            tags: Array.isArray(manifest?.tags) ? manifest.tags : [],
            capabilities: normalizeCapabilities(manifest?.capabilities),
            source: marketSource ? 'market' : 'local',
            marketSource: marketSource || null,
            isDirectory: true,
            dirPath: dirFull,
            fileName: path.join(fn, entryFile),
            filePath: fullPath,
            commands: {},
            hooks: {},
            settings: [],
            defaultConfig: {},
            actions: {},
            setupGuide: null,
            hasSetupGuide: false,
            onConfigChange: null,
            skippedDisabled: false,
            loadedAt: Date.now(),
            enabled: false,
            errorCount: (prevStats.get(extId)?.errorCount || 0) + 1,
            lastError: msg,
            hitCount: prevStats.get(extId)?.hitCount || 0,
            loadFailed: true,
        });
    }
}
async function loadFile(fn, { extDir, nextMap, prevStats, disabledIds, log }) {
    const fileStemId = fn.replace(/\.(?:mjs|js)$/i, '');
    const fullPath = path.join(extDir, fn);
    if (disabledIds.has(fileStemId)) {
        const prev = prevStats.get(fileStemId);
        const modNorm = normalizeExtensionModule('');
        nextMap.set(fileStemId, {
            id: fileStemId,
            name: prev?.name || fileStemId,
            version: prev?.version || '-',
            description: prev?.description || '已停用（未加载）',
            author: '',
            license: '',
            homepage: '',
            api: 1,
            module: modNorm.module,
            moduleLabel: modNorm.moduleLabel,
            capsuleId: prev?.capsuleId || '',
            capsuleLabel: prev?.capsuleLabel || '',
            tags: [],
            capabilities: [],
            source: 'local',
            marketSource: null,
            isDirectory: false,
            fileName: fn,
            filePath: fullPath,
            commands: {},
            hooks: {},
            settings: prev?.settings || [],
            defaultConfig: prev?.defaultConfig || {},
            actions: {},
            setupGuide: null,
            hasSetupGuide: false,
            onConfigChange: null,
            skippedDisabled: true,
            loadedAt: Date.now(),
            enabled: false,
            errorCount: prev?.errorCount || 0,
            lastError: prev?.lastError || '',
            hitCount: prev?.hitCount || 0,
            loadFailed: false,
        });
        return;
    }
    let mtimeMs = Date.now();
    try {
        mtimeMs = Math.round(fs.statSync(fullPath).mtimeMs) || Date.now();
    }
    catch (cause) {
        fallbackChannel.publish('extensions.loader-helpers:lookup:reloadExtensionsInProcess.statSync', cause);
    }
    try {
        const href = `${pathToFileURL(fullPath).href}?t=${mtimeMs}`;
        const mod = await import(href);
        const norm = normalizeExtensionDef(mod, fn);
        if (!norm)
            throw new Error('扩展未导出有效默认对象');
        const prev = prevStats.get(norm.id);
        const isDisabled = disabledIds.has(norm.id);
        nextMap.set(norm.id, {
            ...norm,
            commands: isDisabled ? {} : norm.commands,
            hooks: isDisabled ? {} : norm.hooks,
            actions: isDisabled ? {} : norm.actions,
            setupGuide: isDisabled ? null : norm.setupGuide,
            hasSetupGuide: isDisabled ? false : Boolean(norm.setupGuide),
            onConfigChange: isDisabled ? null : norm.onConfigChange,
            skippedDisabled: false,
            source: 'local',
            marketSource: null,
            isDirectory: false,
            fileName: fn,
            filePath: fullPath,
            loadedAt: Date.now(),
            enabled: !isDisabled,
            errorCount: prev?.errorCount || 0,
            lastError: prev?.lastError || '',
            hitCount: prev?.hitCount || 0,
            loadFailed: false,
        });
    }
    catch (err) {
        const failId = fn.replace(/\.(?:mjs|js)$/i, '');
        const msg = String(errorMessage(err)).slice(0, 200);
        log(`[extensions] 加载扩展 ${fn} 失败: ${msg}`);
        const modNorm = normalizeExtensionModule('');
        nextMap.set(failId, {
            id: failId,
            name: failId,
            version: '-',
            description: '加载失败',
            author: '',
            license: '',
            homepage: '',
            api: 1,
            module: modNorm.module,
            moduleLabel: modNorm.moduleLabel,
            capsuleId: '',
            capsuleLabel: '',
            tags: [],
            capabilities: [],
            source: 'local',
            marketSource: null,
            isDirectory: false,
            fileName: fn,
            filePath: fullPath,
            commands: {},
            hooks: {},
            settings: [],
            defaultConfig: {},
            actions: {},
            setupGuide: null,
            hasSetupGuide: false,
            onConfigChange: null,
            skippedDisabled: false,
            loadedAt: Date.now(),
            enabled: false,
            errorCount: (prevStats.get(failId)?.errorCount || 0) + 1,
            lastError: msg,
            hitCount: prevStats.get(failId)?.hitCount || 0,
            loadFailed: true,
        });
    }
}
export async function reloadExtensionsInProcess({ extDir, prevStats, disabledIds, log = () => { }, }) {
    const nextMap = new Map();
    let entries = [];
    try {
        entries = fs.readdirSync(extDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    }
    catch (err) {
        log(`[extensions] 读取扩展目录失败: ${errorMessage(err)}`);
        return nextMap;
    }
    const discovery = { nextMap, extDir, log, prevStats, disabledIds };
    for (const entry of entries) {
        const fn = entry.name;
        if (fn.startsWith('_') || fn.startsWith('.'))
            continue;
        if (entry.isDirectory()) {
            await loadDirectory(fn, discovery);
            continue;
        }
        if (!entry.isFile())
            continue;
        if (/\.example\./i.test(fn))
            continue;
        if (!/\.(?:mjs|js)$/i.test(fn))
            continue;
        await loadFile(fn, discovery);
    }
    return nextMap;
}
