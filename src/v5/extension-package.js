import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EXTENSION_CAPABILITIES, isKnownConsoleModule, normalizeCapabilities, normalizeExtensionModule, registryMarketMetadata, } from '../extension-modules.js';
import { EXTENSION_API_VERSION, ID_RE, compareVersions, createZipBuffer, readZipBuffer, safeZipPath, } from '../extension-zip.js';
import { MARKET_SOURCE_FILE } from '../extensions-loader.js';
const message = (e) => (e instanceof Error ? e.message : String(e));
export function fileBytes(files, key) {
    const value = files.get(key);
    if (!value)
        throw new Error('Missing file ' + key);
    return value;
}
export const DEFAULT_MOD_REPO = 'LeisureLake/agy-hakimipara';
export const DEFAULT_MOD_BRANCH = 'mods-registry';
import { SEMVER_RE, CAPABILITY_SCAN_RULES, SECRET_LEAK_RULES } from './developer-check.js';
export { SEMVER_RE };
const MAX_LOCAL_ZIP_BYTES = 20 * 1024 * 1024;
const MAX_LOCAL_UNPACKED_BYTES = 50 * 1024 * 1024;
const MAX_LOCAL_FILES = 500;
const SKIP_DIR_SEGMENTS = new Set(['node_modules', '.git', '.hakimi-cache', '.trash', '__MACOSX']);
const SKIP_FILE_NAMES = new Set(['.DS_Store', 'Thumbs.db', MARKET_SOURCE_FILE, '.hakimi-local.json']);
export function isPlainObject(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}
export function isTestPlaceholderExtension(id, manifest = null) {
    const clean = String(id || '')
        .trim()
        .toLowerCase();
    if (!clean || clean.startsWith('test-') || clean.startsWith('_') || clean.startsWith('.')) {
        return true;
    }
    return Boolean(manifest && manifest.placeholder === true);
}
function shouldIgnoreEntryPath(rawRelPath) {
    const norm = String(rawRelPath || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
    if (!norm || norm.endsWith('/'))
        return true;
    const parts = norm.split('/').filter(Boolean);
    if (parts.length === 0)
        return true;
    for (let i = 0; i < parts.length - 1; i += 1) {
        const seg = parts[i] ?? '';
        if (SKIP_DIR_SEGMENTS.has(seg) || seg.startsWith('.'))
            return true;
    }
    const base = parts.at(-1) ?? '';
    if (SKIP_FILE_NAMES.has(base))
        return true;
    if (base.startsWith('._') || base.endsWith('.tmp') || base.endsWith('.bak'))
        return true;
    if (/^\.env(?:\.|$)/i.test(base))
        return true;
    return false;
}
function stripSingleTopLevelFolder(fileMap) {
    if (fileMap.has('extension.json') || fileMap.has('index.mjs') || fileMap.has('index.js')) {
        return { files: fileMap, unwrappedRoot: '' };
    }
    const topSegments = new Set();
    for (const rel of fileMap.keys()) {
        const idx = rel.indexOf('/');
        if (idx <= 0)
            return { files: fileMap, unwrappedRoot: '' };
        topSegments.add(rel.slice(0, idx));
        if (topSegments.size > 1)
            return { files: fileMap, unwrappedRoot: '' };
    }
    const [onlyRoot] = [...topSegments];
    if (!onlyRoot)
        return { files: fileMap, unwrappedRoot: '' };
    const stripped = new Map();
    const prefix = `${onlyRoot}/`;
    for (const [rel, buf] of fileMap.entries()) {
        const sub = rel.slice(prefix.length);
        if (sub && !shouldIgnoreEntryPath(sub) && safeZipPath(sub)) {
            stripped.set(sub, buf);
        }
    }
    return stripped.size > 0
        ? { files: stripped, unwrappedRoot: onlyRoot }
        : { files: fileMap, unwrappedRoot: '' };
}
function sanitizeCandidateId(raw) {
    const cleaned = String(raw || '')
        .trim()
        .toLowerCase()
        .replace(/\.(?:zip|mjs|js|cjs)$/i, '')
        .replace(/-v?\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?$/i, '')
        .replace(/-(?:main|master|beta)$/i, '')
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .replace(/^([^a-z])/, 'ext-$1')
        .slice(0, 40)
        .replace(/-+$/, '');
    if (ID_RE.test(cleaned))
        return cleaned;
    return '';
}
export function inferMetaFromScriptSource(code) {
    const src = String(code || '');
    const pickStr = (key) => {
        const re = new RegExp(`\\b${key}\\s*:\\s*(['"\`])([^'"\`\\r\\n]{1,200})\\1`);
        const m = src.match(re);
        return m?.[2] ? m[2].trim() : '';
    };
    return {
        id: pickStr('id'),
        name: pickStr('name'),
        version: pickStr('version'),
        description: pickStr('description'),
        module: pickStr('module'),
        capsuleId: pickStr('capsuleId'),
        capsuleLabel: pickStr('capsuleLabel'),
        author: pickStr('author'),
        license: pickStr('license'),
        homepage: pickStr('homepage'),
    };
}
export function detectCapabilitiesInFiles(fileMap) {
    const detected = new Set();
    const details = [];
    for (const [rel, buf] of fileMap.entries()) {
        if (!/\.(?:mjs|js|cjs)$/i.test(rel))
            continue;
        const text = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf ?? '');
        for (const rule of CAPABILITY_SCAN_RULES) {
            if (rule.patterns.some((re) => re.test(text))) {
                detected.add(rule.cap);
                details.push({ file: rel, capability: rule.cap, hint: rule.hint });
            }
        }
    }
    return {
        capabilities: normalizeCapabilities([...detected]),
        details,
    };
}
export function generateDefaultReadme(manifest) {
    const modNorm = normalizeExtensionModule(manifest.module);
    const caps = Array.isArray(manifest.capabilities) && manifest.capabilities.length > 0
        ? manifest.capabilities.map((c) => `\`${c}\``).join(', ')
        : '无特殊外部权限';
    return `# ${manifest.name || manifest.id}

- 插件 ID：\`${manifest.id}\`
- 版本：\`${manifest.version || '1.0.0'}\`
- 所属模块：\`${modNorm.module}\`（${modNorm.moduleLabel}）
- 声明权限：${caps}

## 功能简介

${manifest.description || `${manifest.name || manifest.id} 扩展插件。`}
`;
}
export function generateDefaultMitLicense(author = 'Community Developer') {
    return `MIT License

Copyright (c) ${new Date().getFullYear()} ${author || 'Community Developer'}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
`;
}
function collectLocalDiskFiles(targetPath) {
    const expanded = String(targetPath || '')
        .trim()
        .replace(/^~(?=$|[\\/])/, os.homedir());
    if (!expanded)
        throw new Error('本地路径不能为空');
    const resolved = path.resolve(expanded);
    const st = fs.lstatSync(resolved, { throwIfNoEntry: false });
    if (!st)
        throw new Error(`找不到本地路径：${resolved}`);
    if (st.isSymbolicLink()) {
        throw new Error('安全限制：不允许直接导入符号链接路径');
    }
    if (st.isFile()) {
        const ext = path.extname(resolved).toLowerCase();
        const isZip = ext === '.zip';
        if (!isZip && ext !== '.mjs' && ext !== '.js') {
            throw new Error('仅支持导入 .zip 插件包、.mjs/.js 单文件脚本或包含插件源码的文件夹');
        }
        const limit = isZip ? MAX_LOCAL_ZIP_BYTES : MAX_LOCAL_UNPACKED_BYTES;
        const checkSize = (bytes) => {
            if (bytes > limit)
                throw new Error(isZip ? '本地 ZIP 安装包体积超过 20MB 上限' : '脚本文件体积超过上限');
        };
        checkSize(st.size);
        const buf = fs.readFileSync(resolved);
        checkSize(buf.length);
        const stemHint = path.basename(resolved, ext);
        if (isZip)
            return { rawZipBuf: buf, stemHint };
        return { rawFiles: new Map([[path.basename(resolved), buf]]), stemHint };
    }
    if (!st.isDirectory()) {
        throw new Error('不支持的本地文件系统对象');
    }
    const out = new Map();
    let totalBytes = 0;
    function walk(curDir) {
        const entries = fs
            .readdirSync(curDir, { withFileTypes: true })
            .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const ent of entries) {
            const full = path.join(curDir, ent.name);
            const lst = fs.lstatSync(full);
            if (lst.isSymbolicLink()) {
                throw new Error(`插件目录不允许包含符号链接：${ent.name}`);
            }
            const rel = path.relative(resolved, full).split(path.sep).join('/');
            if (lst.isDirectory()) {
                if (SKIP_DIR_SEGMENTS.has(ent.name) || ent.name.startsWith('.'))
                    continue;
                walk(full);
            }
            else if (lst.isFile()) {
                if (shouldIgnoreEntryPath(rel))
                    continue;
                if (!safeZipPath(rel))
                    throw new Error(`存在非法相对路径：${rel}`);
                if (out.size >= MAX_LOCAL_FILES)
                    throw new Error(`插件文件数量超过上限 (${MAX_LOCAL_FILES})`);
                const data = fs.readFileSync(full);
                totalBytes += data.length;
                if (totalBytes > MAX_LOCAL_UNPACKED_BYTES)
                    throw new Error('插件目录总大小超过 50MB 上限');
                out.set(rel, data);
            }
        }
    }
    walk(resolved);
    return { rawFiles: out, stemHint: path.basename(resolved) };
}
function readLocalFiles({ zipBase64 = '', fileName = '', files = null, localPath = '' }) {
    let workingMap = new Map();
    let stemHint = sanitizeCandidateId(fileName);
    if (String(localPath || '').trim()) {
        const disk = collectLocalDiskFiles(localPath);
        if (!stemHint)
            stemHint = sanitizeCandidateId(disk.stemHint);
        if (disk.rawZipBuf) {
            const parsed = readZipBuffer(disk.rawZipBuf);
            for (const [k, v] of parsed.entries()) {
                if (!shouldIgnoreEntryPath(k))
                    workingMap.set(k, v);
            }
        }
        else if (disk.rawFiles) {
            workingMap = disk.rawFiles;
        }
    }
    else if (String(zipBase64 || '').trim()) {
        const strippedB64 = String(zipBase64)
            .trim()
            .replace(/^data:[^;]+;base64,/i, '');
        const zipBuf = Buffer.from(strippedB64, 'base64');
        if (!zipBuf.length)
            throw new Error('上传的 ZIP 内容为空');
        if (zipBuf.length > MAX_LOCAL_ZIP_BYTES)
            throw new Error('ZIP 安装包超过 20MB 体积上限');
        const parsed = readZipBuffer(zipBuf);
        for (const [k, v] of parsed.entries()) {
            if (!shouldIgnoreEntryPath(k))
                workingMap.set(k, v);
        }
    }
    else if (Array.isArray(files) && files.length > 0) {
        if (files.length > MAX_LOCAL_FILES) {
            throw new Error(`上传文件数量超过上限 (${MAX_LOCAL_FILES})`);
        }
        let totalBytes = 0;
        for (const item of files) {
            if (!isPlainObject(item))
                continue;
            const rawRel = String(item.path || item.name || '')
                .replace(/\\/g, '/')
                .replace(/^\/+/, '')
                .trim();
            if (!rawRel || shouldIgnoreEntryPath(rawRel))
                continue;
            if (!safeZipPath(rawRel))
                throw new Error(`上传文件名包含不安全路径：${rawRel}`);
            let buf;
            if (typeof item.contentBase64 === 'string' && item.contentBase64) {
                const cleanB64 = item.contentBase64.replace(/^data:[^;]+;base64,/i, '');
                buf = Buffer.from(cleanB64, 'base64');
            }
            else if (typeof item.content === 'string') {
                buf = Buffer.from(item.content, 'utf8');
            }
            else {
                buf = Buffer.alloc(0);
            }
            totalBytes += buf.length;
            if (totalBytes > MAX_LOCAL_UNPACKED_BYTES)
                throw new Error('上传文件总大小超过 50MB 上限');
            workingMap.set(rawRel, buf);
            if (!stemHint && files.length === 1) {
                stemHint = sanitizeCandidateId(path.posix.basename(rawRel));
            }
        }
    }
    else {
        throw new Error('请选择插件 .zip 包、.mjs/.js 脚本、插件文件夹或填写本机路径');
    }
    const unwrapped = stripSingleTopLevelFolder(workingMap);
    workingMap = unwrapped.files;
    if (!stemHint && unwrapped.unwrappedRoot) {
        stemHint = sanitizeCandidateId(unwrapped.unwrappedRoot);
    }
    if (workingMap.size === 0) {
        throw new Error('未在所选内容中找到有效的插件文件');
    }
    // 单脚本自动映射为 index.mjs
    if (!workingMap.has('index.mjs') && !workingMap.has('index.js')) {
        const rootJsFiles = [...workingMap.keys()].filter((k) => !k.includes('/') && /\.(?:mjs|js)$/i.test(k));
        if (rootJsFiles.length === 1 && rootJsFiles[0]) {
            const onlyScript = rootJsFiles[0];
            if (!stemHint)
                stemHint = sanitizeCandidateId(onlyScript);
            const scriptBuf = fileBytes(workingMap, onlyScript);
            workingMap.delete(onlyScript);
            workingMap.set('index.mjs', scriptBuf);
        }
    }
    return { workingMap, stemHint };
}
function resolvePackageEntry(workingMap, stemHint, { overrideId = '', pluginVersion = '3.5.0' }) {
    let rawManifest = null;
    if (workingMap.has('extension.json')) {
        try {
            rawManifest = JSON.parse(fileBytes(workingMap, 'extension.json')
                .toString('utf8')
                .replace(/^\uFEFF/, ''));
        }
        catch (err) {
            throw new Error(`extension.json JSON 格式无效：${message(err)}`);
        }
        if (!isPlainObject(rawManifest)) {
            throw new Error('extension.json 顶层必须是 JSON 对象');
        }
    }
    const declaredEntry = String(rawManifest?.entry || '').trim();
    const entryName = declaredEntry && safeZipPath(declaredEntry) && workingMap.has(declaredEntry)
        ? declaredEntry
        : workingMap.has('index.mjs')
            ? 'index.mjs'
            : workingMap.has('index.js')
                ? 'index.js'
                : '';
    if (!entryName) {
        throw new Error('插件包缺少入口文件 index.mjs 或 index.js');
    }
    const entrySource = fileBytes(workingMap, entryName).toString('utf8');
    const inferred = inferMetaFromScriptSource(entrySource);
    const finalId = String((overrideId && String(overrideId).trim()) ||
        rawManifest?.id ||
        sanitizeCandidateId(inferred.id) ||
        stemHint ||
        '').trim();
    if (!ID_RE.test(finalId)) {
        throw new Error(`插件 ID「${finalId || '空'}」不合法（要求小写字母开头，仅含小写字母、数字与短横线，2~40 字符）`);
    }
    const rawApi = Number(rawManifest?.api ?? 1) || 1;
    if (rawApi > EXTENSION_API_VERSION) {
        throw new Error(`该插件需要扩展接口 v${rawApi}，当前控制台仅支持 v${EXTENSION_API_VERSION}`);
    }
    const minVer = String(rawManifest?.minPluginVersion || '3.1.5').trim();
    if (minVer && compareVersions(minVer, pluginVersion) > 0) {
        throw new Error(`该插件需要主程序 v${minVer} 以上（当前 v${pluginVersion}）`);
    }
    if (Array.isArray(rawManifest?.capabilities)) {
        const unknownCap = rawManifest.capabilities.find((c) => typeof c !== 'string' || !Object.hasOwn(EXTENSION_CAPABILITIES, c.trim().toLowerCase()));
        if (unknownCap !== undefined) {
            throw new Error(`插件声明了未知权限：${String(unknownCap)}`);
        }
    }
    return { rawManifest, entryName, inferred, finalId, rawApi, minVer };
}
/**
 * 将用户上传的 .zip、多文件列表、单脚本或本机路径归一化为标准目录插件文件树。
 */
export function normalizeLocalExtensionInput(input = {}) {
    const { workingMap, stemHint } = readLocalFiles(input);
    const { rawManifest, entryName, inferred, finalId, rawApi, minVer } = resolvePackageEntry(workingMap, stemHint, input);
    const { overrideName = '', overrideModule = '', author = '' } = input;
    const scan = detectCapabilitiesInFiles(workingMap);
    const declaredCaps = normalizeCapabilities(rawManifest?.capabilities || []);
    const undeclaredCaps = scan.capabilities.filter((c) => !declaredCaps.includes(c));
    const mergedCaps = normalizeCapabilities([...declaredCaps, ...scan.capabilities]);
    const modNorm = normalizeExtensionModule(overrideModule || rawManifest?.module || inferred.module || 'ops');
    const rawVersion = String(rawManifest?.version || inferred.version || '1.0.0').trim();
    const finalVersion = SEMVER_RE.test(rawVersion) ? rawVersion : '1.0.0';
    const finalName = String(overrideName || rawManifest?.name || inferred.name || finalId)
        .trim()
        .slice(0, 60) || finalId;
    const finalDesc = String(rawManifest?.description || inferred.description || `${finalName} 本地安装扩展`)
        .trim()
        .slice(0, 200);
    const finalAuthor = String(author || rawManifest?.author || inferred.author || 'Local Developer')
        .trim()
        .slice(0, 60) || 'Local Developer';
    const finalLicense = String(rawManifest?.license || inferred.license || 'MIT')
        .trim()
        .slice(0, 32) || 'MIT';
    const normalizedManifest = {
        ...(rawManifest || {}),
        id: finalId,
        name: finalName,
        version: finalVersion,
        description: finalDesc,
        module: modNorm.module,
        capsuleId: String(rawManifest?.capsuleId || inferred.capsuleId || finalId)
            .trim()
            .slice(0, 64),
        capsuleLabel: String(rawManifest?.capsuleLabel || inferred.capsuleLabel || finalName)
            .trim()
            .slice(0, 40),
        tags: Array.isArray(rawManifest?.tags)
            ? [
                ...new Set(rawManifest.tags
                    .map((t) => String(t || '')
                    .trim()
                    .slice(0, 24))
                    .filter(Boolean)),
            ].slice(0, 10)
            : [modNorm.moduleLabel],
        author: finalAuthor,
        license: finalLicense,
        homepage: String(rawManifest?.homepage || inferred.homepage || '')
            .trim()
            .slice(0, 200),
        api: rawApi,
        minPluginVersion: minVer || '3.1.5',
        requires: Array.isArray(rawManifest?.requires) ? rawManifest.requires : [],
        capabilities: mergedCaps,
    };
    workingMap.set('extension.json', Buffer.from(`${JSON.stringify(normalizedManifest, null, 2)}\n`, 'utf8'));
    if (!workingMap.has('README.md')) {
        workingMap.set('README.md', Buffer.from(generateDefaultReadme(normalizedManifest), 'utf8'));
    }
    if (!workingMap.has('LICENSE')) {
        workingMap.set('LICENSE', Buffer.from(generateDefaultMitLicense(finalAuthor), 'utf8'));
    }
    // 稳定字典序排列文件
    const sortedEntries = [...workingMap.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const orderedFiles = new Map(sortedEntries);
    const zipBuf = createZipBuffer(sortedEntries);
    const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');
    return {
        id: finalId,
        manifest: normalizedManifest,
        module: modNorm.module,
        moduleLabel: modNorm.moduleLabel,
        capabilities: mergedCaps,
        capabilityDetails: mergedCaps
            .map((c) => EXTENSION_CAPABILITIES[c])
            .filter(Boolean),
        undeclaredCapabilities: undeclaredCaps,
        entryName,
        files: orderedFiles,
        sha256,
        sizeBytes: zipBuf.length,
        autoWrapped: !rawManifest,
    };
}
async function fileStat(file) {
    return fs.promises.lstat(file).catch((error) => {
        if (error.code === 'ENOENT')
            return null;
        throw error;
    });
}
async function assertSource(file, expected) {
    const stat = await fileStat(file);
    if (expected === undefined && !stat)
        return;
    if (!expected || !stat?.isFile() || !(await fs.promises.readFile(file)).equals(expected)) {
        throw new Error('插件文件已变更，请重新检查后再保存');
    }
    return stat.mode;
}
async function prepareChanges(pub, stage, target, creating) {
    const next = path.join(stage, 'next');
    await fs.promises.mkdir(next);
    const changes = [];
    for (const [name, bytes] of pub.after) {
        const previous = pub.before.get(name);
        if (!creating && previous?.equals(bytes))
            continue;
        if (!safeZipPath(name))
            throw new Error('插件包含无效相对路径');
        const prepared = path.join(next, name);
        const file = path.join(target, name);
        const edit = { name, target: file, prepared };
        await fs.promises.mkdir(path.dirname(prepared), { recursive: true });
        const mode = creating ? undefined : await assertSource(file, previous);
        if (!creating && previous) {
            edit.backup = path.join(stage, 'old-' + changes.length);
            await fs.promises.writeFile(edit.backup, previous, { flag: 'wx', mode });
        }
        await fs.promises.writeFile(prepared, bytes, { flag: 'wx', mode });
        changes.push(edit);
    }
    // Expose the new manifest only once its entry, documentation and license exist.
    changes.sort((a, b) => Number(a.name === 'extension.json') - Number(b.name === 'extension.json'));
    return { changes, next };
}
export async function persistExtensionChanges(pub) {
    const target = path.join(pub.root, pub.id);
    const { located, before } = pub;
    const creating = !located.dirPath || path.resolve(target) !== path.resolve(located.dirPath);
    const stage = await fs.promises.mkdtemp(path.join(pub.root, '.publish-'));
    const undo = [];
    let keep = false;
    try {
        const { changes, next } = await prepareChanges(pub, stage, target, creating);
        if (!changes.length)
            return;
        pub.pause();
        try {
            const current = await fileStat(target);
            if (creating) {
                if (current)
                    throw new Error('目标插件目录已存在，请重新检查');
                await fs.promises.rename(next, target);
                if (located.singleFilePath) {
                    undo.push(() => fs.promises.rename(target, next));
                    await assertSource(located.singleFilePath, before.get('index.mjs'));
                    await fs.promises.unlink(located.singleFilePath);
                }
            }
            else {
                if (!current?.isDirectory())
                    throw new Error('插件目录已变更，请重新检查');
                for (const change of changes) {
                    const { target: file, prepared, backup } = change;
                    await assertSource(file, before.get(change.name));
                    await fs.promises.rename(prepared, file);
                    undo.push(backup ? () => fs.promises.rename(backup, file) : () => fs.promises.unlink(file));
                }
            }
        }
        catch (error) {
            const failures = [];
            for (const revert of undo.reverse()) {
                try {
                    await revert();
                }
                catch (recovery) {
                    failures.push(recovery);
                }
            }
            if (failures.length) {
                keep = true;
                throw new AggregateError([error, ...failures], '插件发布回滚未完成，已保留恢复目录 ' + path.basename(stage));
            }
            throw error;
        }
        finally {
            pub.resume();
        }
    }
    finally {
        if (!keep)
            await fs.promises.rm(stage, { recursive: true, force: true, maxRetries: 2 });
    }
}
export async function collectInstalledFiles(extRootDir) {
    const files = [];
    async function visit(dir) {
        const names = (await fs.promises.readdir(dir)).sort();
        for (const name of names) {
            const file = path.join(dir, name);
            const stat = await fs.promises.lstat(file);
            if (stat.isSymbolicLink())
                throw new Error('插件目录不允许包含符号链接：' + name);
            if (stat.isDirectory()) {
                if (!SKIP_DIR_SEGMENTS.has(name) && !name.startsWith('.'))
                    await visit(file);
            }
            else if (stat.isFile()) {
                const rel = path.relative(extRootDir, file).split(path.sep).join('/');
                if (!shouldIgnoreEntryPath(rel))
                    files.push([rel, await fs.promises.readFile(file)]);
            }
        }
    }
    await visit(extRootDir);
    return files;
}
export function collectDeterministicExtensionFiles(extRootDir) {
    const out = [];
    function walk(curDir) {
        const entries = fs
            .readdirSync(curDir, { withFileTypes: true })
            .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const ent of entries) {
            const full = path.join(curDir, ent.name);
            const lst = fs.lstatSync(full);
            if (lst.isSymbolicLink()) {
                throw new Error(`插件目录不允许包含符号链接：${ent.name}`);
            }
            const rel = path.relative(extRootDir, full).split(path.sep).join('/');
            if (lst.isDirectory()) {
                if (SKIP_DIR_SEGMENTS.has(ent.name) || ent.name.startsWith('.'))
                    continue;
                walk(full);
            }
            else if (lst.isFile()) {
                if (shouldIgnoreEntryPath(rel))
                    continue;
                out.push([rel, fs.readFileSync(full)]);
            }
        }
    }
    walk(extRootDir);
    return out;
}
/**
 * 执行与 scripts/market-check.mjs 一致的发布前静态安全、反混淆与隐私审计。
 */
export function auditExtensionFileEntries(extId, fileEntries, { rejectTestPlaceholder = true, repo = DEFAULT_MOD_REPO, branch = DEFAULT_MOD_BRANCH } = {}) {
    const fileMap = fileEntries instanceof Map ? fileEntries : new Map(fileEntries);
    const errors = [];
    const warnings = [];
    const missingFiles = [];
    for (const reqFile of ['extension.json', 'README.md', 'LICENSE']) {
        if (!fileMap.has(reqFile)) {
            missingFiles.push(reqFile);
            errors.push(`缺少必填文件：${reqFile}`);
        }
    }
    const entryName = fileMap.has('index.mjs') ? 'index.mjs' : fileMap.has('index.js') ? 'index.js' : '';
    if (!entryName) {
        errors.push('缺少入口文件：index.mjs 或 index.js');
    }
    let manifest = null;
    if (fileMap.has('extension.json')) {
        try {
            manifest = JSON.parse(fileBytes(fileMap, 'extension.json')
                .toString('utf8')
                .replace(/^\uFEFF/, ''));
        }
        catch (err) {
            errors.push(`extension.json 解析失败：${message(err)}`);
        }
    }
    let modNorm = normalizeExtensionModule(manifest?.module || '');
    const declaredCaps = [];
    const validatePackageManifest = (activeManifest) => {
        if (!ID_RE.test(String(activeManifest.id || ''))) {
            errors.push(`extension.json id 无效（要求小写字母开头，仅含小写字母/数字/-，2~40 字符）：${activeManifest.id}`);
        }
        else if (extId && activeManifest.id !== extId) {
            errors.push(`extension.json id (${activeManifest.id}) 必须与插件目录名 (${extId}) 一致`);
        }
        if (rejectTestPlaceholder && isTestPlaceholderExtension(activeManifest.id || extId, activeManifest)) {
            errors.push(`测试占位插件 (${activeManifest.id || extId}) 禁止提交到官方 MOD 仓库`);
        }
        if (!String(activeManifest.name || '').trim())
            errors.push('extension.json 缺少 name');
        if (!SEMVER_RE.test(String(activeManifest.version || ''))) {
            errors.push(`extension.json version 须为 x.y.z 语义化版本格式：${activeManifest.version}`);
        }
        if (!String(activeManifest.description || '').trim())
            errors.push('extension.json 缺少 description');
        if (!String(activeManifest.author || '').trim())
            errors.push('extension.json 缺少 author');
        if (!String(activeManifest.license || '').trim())
            errors.push('extension.json 缺少 license');
        if (!Number.isInteger(Number(activeManifest.api)) || Number(activeManifest.api) < 1) {
            errors.push(`extension.json api 须为正整数：${activeManifest.api}`);
        }
        const rawMod = String(activeManifest.module || '').trim();
        if (!rawMod) {
            errors.push('extension.json 缺少必填字段 module（daily / behavior / channels / ops）');
        }
        else {
            modNorm = normalizeExtensionModule(rawMod);
            if (!isKnownConsoleModule(rawMod)) {
                warnings.push(`module="${rawMod}" 将自动归入「${modNorm.moduleLabel} (${modNorm.module})」`);
            }
        }
        if (!Array.isArray(activeManifest.capabilities)) {
            errors.push('extension.json 缺少 capabilities 数组（无额外权限请填 []）');
        }
        else {
            for (const cap of activeManifest.capabilities) {
                const clean = String(cap || '').trim();
                if (!Object.hasOwn(EXTENSION_CAPABILITIES, clean)) {
                    errors.push(`未知能力声明 capabilities: "${clean}"`);
                }
                else if (!declaredCaps.includes(clean)) {
                    declaredCaps.push(clean);
                }
            }
        }
    };
    if (manifest && typeof manifest === 'object') {
        validatePackageManifest(manifest);
    }
    const scan = detectCapabilitiesInFiles(fileMap);
    const declaredSet = new Set(declaredCaps);
    const missingCapabilities = scan.capabilities.filter((c) => !declaredSet.has(c));
    for (const [rel, buf] of fileMap.entries()) {
        const isCode = /\.(?:mjs|js|cjs)$/i.test(rel);
        const isText = isCode || /\.(?:json|md|txt|ya?ml|toml|py)$/i.test(rel);
        if (!isText)
            continue;
        const source = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf ?? '');
        for (const secretRule of SECRET_LEAK_RULES) {
            if (secretRule.re.test(source)) {
                errors.push(`${rel} 检测到疑似硬编码敏感凭据（${secretRule.label}），请移除后再发布`);
            }
        }
        if (!isCode)
            continue;
        const nonEmptyLines = source.split(/\r?\n/).filter((l) => l.trim().length > 0);
        const maxLine = nonEmptyLines.reduce((m, l) => Math.max(m, l.length), 0);
        const avgLine = nonEmptyLines.length ? source.length / nonEmptyLines.length : 0;
        if (maxLine > 2000 || (nonEmptyLines.length > 5 && avgLine > 400)) {
            errors.push(`${rel} 疑似压缩或混淆代码（单行最长 ${maxLine} 字，平均 ${Math.round(avgLine)} 字），MOD 仓库仅接受清晰可读的源码`);
        }
        for (const rule of CAPABILITY_SCAN_RULES) {
            if (rule.patterns.some((re) => re.test(source)) && !declaredSet.has(rule.cap)) {
                errors.push(`${rel} ${rule.hint}，但 extension.json 未声明 capabilities: "${rule.cap}"`);
            }
        }
    }
    // 检查入口内硬编码 id / version 是否与 extension.json 冲突（与 market-check 动态校验对齐）
    if (entryName && manifest) {
        const entryMeta = inferMetaFromScriptSource(fileBytes(fileMap, entryName).toString('utf8'));
        if (entryMeta.id && manifest.id && entryMeta.id !== manifest.id) {
            errors.push(`${entryName} 导出的 id (${entryMeta.id}) 与 extension.json (${manifest.id}) 不一致`);
        }
        if (entryMeta.version && manifest.version && entryMeta.version !== manifest.version) {
            errors.push(`${entryName} 导出的 version (${entryMeta.version}) 与 extension.json (${manifest.version}) 不一致`);
        }
    }
    return {
        ok: errors.length === 0,
        errors,
        warnings,
        missingFiles,
        missingCapabilities,
        detectedCapabilities: scan.capabilities,
        declaredCapabilities: declaredCaps,
        canAutoFix: missingFiles.length > 0 || missingCapabilities.length > 0 || !manifest,
        module: modNorm.module,
        moduleLabel: modNorm.moduleLabel,
        manifest,
        marketMetadata: registryMarketMetadata(manifest ?? {}, {
            files: fileMap,
            assetsBase: `https://raw.githubusercontent.com/${repo}/${branch}/`,
            warnings,
        }),
    };
}
