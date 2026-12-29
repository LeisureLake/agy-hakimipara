import { execFile } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { hardenDir } from '../state-acl.mjs';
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
    if (!names.includes('config.json'))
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
    if (name === 'config.json' || name === plugins) {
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
    planImport(bundle, stage, { applyConfig: true, applyRoles: true, applySlang: true });
}
async function snapshot(root, stage, mode) {
    const { backup, DatabaseSync } = await import('node:sqlite');
    const source = path.join(root, database);
    const target = path.join(stage, database);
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
        if (JSON.stringify(await records(stage, [database])) !== JSON.stringify(await records(root, [database])))
            fail();
    }
    const saved = new DatabaseSync(target);
    try {
        saved.exec('PRAGMA trusted_schema=OFF');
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
        fail();
}
async function assemble(root, stage, mode, digest) {
    const names = await inventory(root);
    const before = await fingerprint(root, names);
    if (mode === 'restore')
        await verify(root, names, digest);
    await fs.mkdir(path.join(stage, 'roles'));
    await fs.mkdir(path.join(stage, 'state'));
    await stageText(root, stage, names, mode);
    if (names.includes(database))
        await snapshot(root, stage, mode);
    if (before !== await fingerprint(root, await inventory(root)))
        fail();
    if (mode === 'restore') {
        await verify(root, names, digest);
        return '';
    }
    const manifest = { format, created: new Date().toISOString(), files: await records(stage, names) };
    const body = JSON.stringify(manifest, null, 2) + '\n';
    await fs.writeFile(path.join(stage, 'manifest.json'), body, { flag: 'wx', mode: 0o600 });
    const sha = checksum(body);
    await verify(stage, names, sha);
    return ':' + sha;
}
// Neither command writes to the currently running installation. Even recovery creates
// a separate sibling. Only the operator can switch QQ_CAT_DATA_DIR after stopping it.
export async function runArchive(root, mode, receipt = '') {
    if (!root || !['create', 'restore'].includes(mode))
        return fail();
    const live = path.resolve(root);
    const parent = path.dirname(live);
    if (live === parent || !(await inspect(live))?.isDirectory())
        return fail();
    const match = /^(hakimi-backup-[a-f0-9-]{36}):([a-f0-9]{64})$/.exec(receipt);
    if (mode === 'restore' && !match)
        return fail();
    const source = mode === 'restore' ? path.join(parent, match[1]) : live;
    if (!(await inspect(source))?.isDirectory())
        return fail();
    const id = 'hakimi-' + (mode === 'create' ? 'backup' : 'recovered') + '-' + randomUUID();
    const stage = await fs.mkdtemp(path.join(parent, '.hakimi-partial-'));
    try {
        if (!hardenDir(stage).ok)
            fail();
        const suffix = await assemble(source, stage, mode, match?.[2] ?? '');
        await fs.rename(stage, path.join(parent, id));
        return id + suffix;
    }
    catch (error) {
        await fs.rm(stage, { recursive: true, force: true });
        throw error;
    }
}
let busy = false;
export async function archiveJob(root, mode, receipt) {
    if (busy || receipt.length > 160)
        return fail();
    busy = true;
    try {
        const args = [fileURLToPath(import.meta.url), mode, root, receipt];
        const { stdout } = await promisify(execFile)(process.execPath, args, { timeout: 180000, windowsHide: true, maxBuffer: 4096 });
        return stdout.trim();
    }
    finally {
        busy = false;
    }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    const [, , mode, root, receipt] = process.argv;
    if (!root || (mode !== 'create' && mode !== 'restore')) {
        console.error('node src/v5/backup-archive.js create <data-dir> | restore <data-dir> <receipt>');
        process.exitCode = 2;
    }
    else {
        try {
            console.log(await runArchive(root, mode, receipt));
        }
        catch {
            console.error('备份或恢复失败，原目录保持不变。请检查权限、空间、存档与校验码。');
            process.exitCode = 1;
        }
    }
}
