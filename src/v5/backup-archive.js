import { execFile } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createProtectedStage } from '../state-acl.mjs';
import { sanitizeConfigTree } from '../config-snapshots.js';
import { MIGRATION_BUNDLE_FORMAT, planImport } from './migration-plan.js';
import { maxOfflineBundleBytes } from './migration-files.js';
const database = 'state/memory-v2.sqlite';
const owner = 'state/owner-control.json';
const plugins = 'state/extensions-config.json';
const sections = [
    'config.json', 'slang.json', 'state/slang.json', 'state/slang-session.json', 'state/shared-memory.json',
    'state/extensions-state.json', 'state/current-role.json', 'state/hakimi-heart.json', plugins, owner, database,
];
const format = 'hakimi-local-archive-v1';
const groups = { config: '设置', roles: '角色及绑定', plugins: '插件', memory: '长期与共享记忆', owner: '主人互通', slang: '黑话', raw: '聊天原文' };
function selection(input) {
    const keys = Object.keys(groups).filter(key => key !== 'raw');
    const values = input === undefined ? keys : input;
    if (!Array.isArray(values) || !values.length || values.some(k => typeof k !== 'string' || !Object.hasOwn(groups, k)))
        return fail();
    if (values.includes('raw') && !values.includes('memory'))
        return fail();
    return new Set(values);
}
function group(name) {
    if (name === 'config.json')
        return 'config';
    if (name === owner)
        return 'owner';
    if (name.startsWith('roles/') || name === 'state/current-role.json')
        return 'roles';
    if (name.startsWith('state/extensions-'))
        return 'plugins';
    return name.includes('slang') ? 'slang' : 'memory';
}
function selectFiles(all, pick) {
    const names = all.filter(name => pick.has(group(name)));
    return names.length ? names : fail();
}
function describe(names) {
    return [...new Set(names.map(name => groups[group(name)]))].join('、');
}
async function sourceVersion() {
    const pkg = JSON.parse(await fs.readFile(new URL('../../package.json', import.meta.url), 'utf8'));
    return isObject(pkg) ? String(pkg.version) : fail();
}
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const checksum = (data) => createHash('sha256').update(data).digest('hex');
const fail = () => { throw Error('存档不完整、格式不受支持或校验不一致'); };
async function inspect(file) {
    try {
        const info = await fs.lstat(file);
        if (info.isSymbolicLink())
            fail();
        return info;
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return null;
        throw error;
    }
}
// Only enumerate known data. Paths from the manifest never become file system arguments.
async function inventory(root) {
    const names = [];
    for (const dir of ['roles', 'state']) {
        const info = await inspect(path.join(root, dir));
        if (info && !info.isDirectory())
            fail();
        if (info && dir === 'roles') {
            for (const file of await fs.readdir(path.join(root, dir))) {
                if (/\.md$/iu.test(file))
                    names.push('roles/' + file);
            }
        }
    }
    for (const name of sections) {
        if (await inspect(path.join(root, name)))
            names.push(name);
    }
    if (!names.length)
        fail();
    if (!names.includes(database) && await inspect(path.join(root, database + '-wal')))
        fail();
    if (await inspect(path.join(root, '.hakimi-import-pending')))
        fail();
    return names.sort();
}
async function fingerprint(root, names) {
    const result = [];
    for (const name of names) {
        const stat = await inspect(path.join(root, name));
        if (!stat?.isFile() || stat.nlink !== 1)
            return fail();
        if (name !== database)
            result.push(JSON.stringify([name, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]));
    }
    return JSON.stringify([names, result]);
}
async function readText(file) {
    const stat = await inspect(file);
    if (!stat?.isFile() || stat.size > maxOfflineBundleBytes)
        fail();
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await fs.readFile(file));
}
function cleanSettings(input) {
    if (Array.isArray(input))
        return input.map(cleanSettings);
    if (typeof input === 'string' && (path.win32.isAbsolute(input) || /^file:\/\//i.test(input)))
        return '';
    if (!isObject(input))
        return input;
    const out = Object.create(null);
    for (const [key, value] of Object.entries(input)) {
        const privateField = /(api[_-]?key|token|secret|cookie|password|passwd|access[_-]?key|sessdata|bili[_-]?jct|dedeuserid|credentials?|authorization|private[_-]?key|webhook|bearer|proxyPassword)/iu;
        const tuning = /^(?:max.*tokens?|.*token(?:budget|limit|count|cap|cost|window|threshold))$/iu.test(key);
        out[key] = !tuning && privateField.test(key) ? '' : cleanSettings(value);
    }
    return out;
}
function convert(name, text, mode) {
    const value = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!isObject(value) && !Array.isArray(value))
        return fail();
    if (name === owner) {
        if (!isObject(value) || !isObject(value.policy) || !Array.isArray(value.memories))
            return fail();
        if (mode === 'restore') {
            value.policy.enabled = false;
            value.policy.version = randomUUID();
        }
    }
    if (name === 'config.json' || name === plugins || name === 'state/extensions-state.json') {
        if (!isObject(value))
            return fail();
        return JSON.stringify(cleanSettings(sanitizeConfigTree(value, { includeSecrets: true })), null, 2) + '\n';
    }
    return name === owner && mode === 'restore' ? JSON.stringify(value) + '\n' : text;
}
async function stageText(root, stage, names, mode) {
    const roles = Object.create(null);
    const bundle = { format: MIGRATION_BUNDLE_FORMAT, roles };
    let bytes = 0;
    for (const name of names) {
        if (name === database)
            continue;
        let text = await readText(path.join(root, name));
        bytes += Buffer.byteLength(text);
        if (bytes > maxOfflineBundleBytes)
            fail();
        if (name.startsWith('roles/'))
            roles[name.slice(6)] = text;
        else {
            text = convert(name, text, mode);
            if (name === 'config.json')
                bundle.config = JSON.parse(text);
            if (name === 'slang.json')
                bundle.slang = JSON.parse(text.replace(/^\uFEFF/, ''));
        }
        await fs.writeFile(path.join(stage, name), text, { flag: 'wx', mode: 0o600 });
        if (await readText(path.join(stage, name)) !== text)
            fail();
    }
    planImport(bundle, stage, { applyConfig: names.includes('config.json'), applyRoles: true, applySlang: true });
}
// Only modify the newly created snapshot. Rebuild FTS and compact free pages before hashing.
function omitRawEvents(db) {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
    db.exec('PRAGMA secure_delete=ON');
    if (exists.get('raw_events'))
        db.exec('DELETE FROM raw_events');
    if (exists.get('raw_events_fts'))
        db.exec("INSERT INTO raw_events_fts(raw_events_fts) VALUES('rebuild')");
    if (exists.get('memory_dlq'))
        db.exec('DELETE FROM memory_dlq');
    db.exec('VACUUM');
}
async function snapshot(root, stage, mode, includeRaw, name = database) {
    const { backup, DatabaseSync } = await import('node:sqlite');
    const source = path.join(root, name);
    const target = path.join(stage, name);
    for (const suffix of ['-wal', '-shm', '-journal']) {
        const info = await inspect(source + suffix);
        if (info && (mode === 'restore' || !info.isFile() || info.nlink !== 1))
            fail();
    }
    if (mode === 'create') {
        const db = new DatabaseSync(source, { readOnly: true });
        try {
            db.exec('PRAGMA trusted_schema=OFF');
            await backup(db, target);
        }
        finally {
            db.close();
        }
    }
    else {
        await fs.copyFile(source, target, fs.constants.COPYFILE_EXCL);
        if (JSON.stringify(await records(stage, [name])) !== JSON.stringify(await records(root, [name])))
            fail();
    }
    const saved = new DatabaseSync(target);
    try {
        saved.exec('PRAGMA trusted_schema=OFF');
        if (!includeRaw)
            omitRawEvents(saved);
        if (saved.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok')
            fail();
        if (!saved.prepare("SELECT name FROM sqlite_master WHERE type='table' LIMIT 1").get())
            fail();
    }
    finally {
        saved.close();
    }
}
async function records(root, names) {
    const result = [];
    for (const name of names) {
        const file = await fs.open(path.join(root, name), 'r');
        const hash = createHash('sha256');
        try {
            const { size } = await file.stat();
            for await (const chunk of file.createReadStream({ autoClose: false }))
                hash.update(chunk);
            result.push({ name, size, sha256: hash.digest('hex') });
        }
        finally {
            await file.close();
        }
    }
    return result;
}
async function verify(root, names, digest) {
    const body = await readText(path.join(root, 'manifest.json'));
    if (checksum(body) !== digest)
        fail();
    const meta = JSON.parse(body);
    if (!isObject(meta) || meta.format !== format || JSON.stringify(meta.files) !== JSON.stringify(await records(root, names)))
        return fail();
    return meta;
}
async function preview(root, digest, pick) {
    const all = await inventory(root);
    await fingerprint(root, all);
    const meta = await verify(root, all, digest);
    const names = selectFiles(all, pick);
    const version = String(meta.version || '');
    const v = /^[0-9a-z.-]{1,40}$/i.test(version) ? version : '未记录';
    const raw = pick.has('raw') && names.includes(database) ? '保留包内原文' : '不恢复原始事件';
    return `来源 ${v} · ${format}。包含 ${describe(all)}。将恢复 ${describe(names)}（${names.length} 个文件，${raw}）。不覆盖当前目录。`;
}
async function assemble(root, stage, mode, digest, pick) {
    const all = await inventory(root);
    if (mode === 'create' && !all.includes('config.json'))
        return fail();
    const names = selectFiles(all, pick);
    const before = await fingerprint(root, all);
    if (mode === 'restore')
        await verify(root, all, digest);
    await fs.mkdir(path.join(stage, 'roles'));
    await fs.mkdir(path.join(stage, 'state'));
    await stageText(root, stage, names, mode);
    if (names.includes(database))
        await snapshot(root, stage, mode, pick.has('raw'));
    if (before !== await fingerprint(root, await inventory(root)))
        fail();
    if (mode === 'restore') {
        await verify(root, all, digest);
        return '';
    }
    const manifest = { format, version: await sourceVersion(), raw: pick.has('raw') && names.includes(database), created: new Date().toISOString(), files: await records(stage, names) };
    const body = JSON.stringify(manifest, null, 2) + '\n';
    await fs.writeFile(path.join(stage, 'manifest.json'), body, { flag: 'wx', mode: 0o600 });
    const sha = checksum(body);
    await verify(stage, names, sha);
    return ':' + sha;
}
// Neither command writes to the currently running installation. Even recovery creates
// a separate sibling. Only the operator can switch QQ_CAT_DATA_DIR after stopping it.
export async function runArchive(root, mode, receipt = '', categories) {
    const pick = selection(categories);
    if (!root || !['create', 'restore', 'preview'].includes(mode))
        return fail();
    const live = path.resolve(root);
    const parent = path.dirname(live);
    if (live === parent || !(await inspect(live))?.isDirectory())
        return fail();
    const match = /^(hakimi-backup-[a-f0-9-]{36}):([a-f0-9]{64})$/.exec(receipt);
    if (mode !== 'create' && !match)
        return fail();
    const source = mode !== 'create' ? path.join(parent, match[1]) : live;
    if (!(await inspect(source))?.isDirectory())
        return fail();
    if (mode === 'preview')
        return preview(source, match[2], pick);
    const id = 'hakimi-' + (mode === 'create' ? 'backup' : 'recovered') + '-' + randomUUID();
    const stage = await createProtectedStage(parent, '.hakimi-partial-');
    if (!stage)
        return fail();
    try {
        const suffix = await assemble(source, stage, mode, match?.[2] ?? '', pick);
        await fs.rename(stage, path.join(parent, id));
        return id + suffix;
    }
    catch (error) {
        await fs.rm(stage, { recursive: true, force: true });
        throw error;
    }
}
// Shared by the offline upgrade assistant. No change to portable archive categories.
export const archiveIO = { inspect, readText, records, snapshot, sourceVersion, stageText, sections, checksum };
let busy = false;
export async function archiveJob(root, mode, receipt, categories) {
    if (busy || receipt.length > 160)
        return fail();
    busy = true;
    try {
        const args = [fileURLToPath(import.meta.url), mode, root, receipt, JSON.stringify([...selection(categories)])];
        const { stdout } = await promisify(execFile)(process.execPath, args, { timeout: 180000, windowsHide: true, maxBuffer: 4096 });
        return stdout.trim();
    }
    finally {
        busy = false;
    }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    const [, , mode, root, receipt, categories] = process.argv;
    if (!root || (mode !== 'create' && mode !== 'restore' && mode !== 'preview')) {
        console.error('node src/v5/backup-archive.js create <data-dir> | restore <data-dir> <receipt>');
        process.exitCode = 2;
    }
    else {
        try {
            console.log(await runArchive(root, mode, receipt, categories ? JSON.parse(categories) : undefined));
        }
        catch {
            console.error('备份或恢复失败，原目录保持不变。请检查权限、空间、存档与校验码。');
            process.exitCode = 1;
        }
    }
}
