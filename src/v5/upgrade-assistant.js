import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createProtectedStage } from '../state-acl.mjs';
import { archiveIO } from './backup-archive.js';
const { inspect, readText, records, snapshot, sourceVersion, stageText, sections, checksum } = archiveIO;
const folders = ['roles', 'state', 'extensions', 'mods', 'assets', 'stickers', 'worldbooks', 'resources'];
const rootFiles = ['config.json', 'slang.json'];
const databases = ['state/memory-v2.sqlite', 'state/runtime.db'];
// Archive legacy workspaces and databases as opaque files. They must never become active in a candidate.
const rollbackData = ['cat-workspace', 'audio', 'memory.sqlite', 'memory.sqlite-wal', 'memory.sqlite-journal'];
const extras = ['state/ui-prefs.json', 'state/initial-prompts.json', 'state/sessions.json',
    'state/social-v2.json', 'state/stickers.json', 'state/delivery-cursors.json'];
const reasons = {
    missing: '未安装或找不到目录', empty: '空目录，没有可迁移的存档', invalid: '文件损坏或目录结构异常',
    unknown: '来源不明，请指定旧版程序目录', version: '不支持此版本', locked: '桥接或迁移仍占用存档，请停桥后重试',
    changed: '存档已变动，请停止写入并重试', permission: '权限不足，请检查目录权限', space: '可用空间不足',
    link: '存在链接或特殊文件，请先单独备份并核实来源', failed: '读取或校验失败，请检查存档并重试',
};
class Blocked extends Error {
    reason;
    constructor(reason) {
        super(reasons[reason]);
        this.reason = reason;
    }
}
function requireOk(value, reason = 'invalid') {
    if (!value)
        throw new Blocked(reason);
}
function reasonFor(error) {
    if (error instanceof Blocked)
        return error.reason;
    if (error instanceof SyntaxError)
        return 'invalid';
    const codes = { EACCES: 'permission', EPERM: 'permission', EROFS: 'permission', EBUSY: 'locked', ENOSPC: 'space' };
    return codes[error?.code ?? ''] ?? 'failed';
}
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
async function json(file) {
    return JSON.parse((await readText(file)).replace(/^\uFEFF/, ''));
}
async function sourceIdentity(root, code) {
    const file = path.join(code, 'package.json');
    requireOk((await inspect(file))?.isFile(), 'unknown');
    const pkg = await json(file);
    requireOk(object(pkg) && pkg.name === 'agy-hakimipara', 'unknown');
    const version = String(pkg.version);
    requireOk(/^4\.9\.10$|^5\.0\.0(?:-[a-z0-9.-]{1,36})?$/i.test(version), 'version');
    if (root !== code && await inspect(path.join(root, 'package.json'))) {
        requireOk(version === await sourceIdentity(root, root), 'unknown');
    }
    return version;
}
async function walk(root, relative, names) {
    const file = path.join(root, relative);
    const stat = await fs.lstat(file);
    requireOk(!stat.isSymbolicLink(), 'link');
    if (stat.isDirectory()) {
        for (const name of await fs.readdir(file))
            await walk(root, relative + '/' + name, names);
        return;
    }
    requireOk(stat.isFile() && stat.nlink === 1, 'link');
    if (!databases.some(db => relative === db + '-shm'))
        names.push(relative);
}
async function inventory(root) {
    const dir = await inspect(root);
    requireOk(dir, 'missing');
    requireOk(dir.isDirectory() && path.dirname(root) !== root);
    const entries = await fs.readdir(root);
    requireOk(entries.length, 'empty');
    requireOk(entries.includes('config.json'));
    requireOk(!entries.includes('.hakimi-import-pending'), 'locked');
    const names = [];
    for (const name of [...folders, ...rootFiles, ...rollbackData]) {
        if (entries.includes(name))
            await walk(root, name, names);
    }
    for (const file of [...databases, 'memory.sqlite']) {
        requireOk(names.includes(file) || !names.includes(file + '-wal'));
        requireOk(!names.includes(file + '-journal'), 'locked');
    }
    return names.sort();
}
function section(name) {
    if (name === 'config.json')
        return '配置';
    if (name.startsWith('roles/') || name === 'state/current-role.json')
        return '角色ID、人设和绑定';
    if (/^(extensions|mods)\/|^state\/(extensions|plugin)/.test(name))
        return '插件及数据';
    if (/memory-v2|shared-memory/.test(name))
        return '长期记忆和聊天历史';
    if (/social-v2|sessions\.json|runtime\.db|hakimi-heart|initial-prompts/.test(name))
        return '关系和会话';
    if (/ui-prefs/.test(name))
        return '偏好';
    if (/^(assets|stickers|worldbooks|resources)\/|ui-custom-bg/.test(name))
        return '自定义资源';
    return '其他';
}
const shouldStage = (name) => (sections.includes(name) && name !== databases[0]) || /^roles\/[^/]+\.md$/i.test(name);
const copyDirect = (name) => extras.includes(name) || copyDirectAsset(name);
const copyDirectAsset = (name) => /^(assets|stickers|worldbooks|resources)\/|^state\/ui-custom-bg\.(png|webp|jpg|jpeg|gif)$/i.test(name);
const selected = (name) => shouldStage(name) || copyDirect(name) || databases.includes(name);
async function summarize(root, names) {
    let bytes = 0;
    const counts = {};
    for (const name of names) {
        const file = path.join(root, name);
        const stat = await inspect(file);
        requireOk(stat && stat.isFile());
        bytes += stat.size;
        if (selected(name) && name.endsWith('.json') && !copyDirectAsset(name)) {
            const data = await json(file);
            requireOk(object(data) || (name !== 'config.json' && Array.isArray(data)));
        }
        const category = section(name) + (selected(name) ? '（候选）' : '（仅回退副本）');
        counts[category] = (counts[category] ?? 0) + 1;
    }
    const disk = await fs.statfs(path.dirname(root));
    const free = disk.bavail * disk.bsize;
    const required = 4 * bytes + 16 * 1024 * 1024;
    return { free, required, counts };
}
async function examine(root, code, optionalIdentity = false) {
    const names = await inventory(root);
    const space = await summarize(root, names);
    const source = optionalIdentity && !await inspect(path.join(code, 'package.json')) ? null : await sourceIdentity(root, code);
    const locked = names.includes('state/bridge.lock');
    return { source, ...space, locked, names };
}
export async function upgradePreflight(root, code = root) {
    const target = await sourceVersion();
    try {
        const { names, ...info } = await examine(path.resolve(root), path.resolve(code), true);
        const reason = !info.source ? 'unknown' : info.locked ? 'locked' : info.required > info.free ? 'space' : null;
        return { ...info, target, reason, total: names.length, message: reason ? reasons[reason] : '初检通过，尚未写入或切换。数据库需在隔离副本校验。' };
    }
    catch (error) {
        const reason = reasonFor(error);
        return { target, reason, message: reasons[reason] };
    }
}
export async function upgradeSummary(root) {
    const result = await upgradePreflight(root);
    if (!('counts' in result))
        return '目标 ' + result.target + ' · ' + result.message;
    const mib = (bytes) => Math.ceil(bytes / 1048576);
    return [(result.source ?? '待确认') + ' → ' + result.target, result.message, result.locked ? '检测到桥接锁。' : '未发现桥接锁，仍需停写。',
        '同级目录可用 ' + mib(result.free) + ' MiB，预计需 ' + mib(result.required) + ' MiB。',
        ...Object.entries(result.counts).map(([key, count]) => key + ' ' + count + ' 份')].join('\n');
}
async function copyFiles(root, stage, names) {
    await fs.mkdir(stage, { recursive: true });
    for (const name of names) {
        const source = path.join(root, name);
        const dest = path.join(stage, name);
        const stat = await inspect(source);
        requireOk(stat && stat.isFile() && stat.nlink === 1, 'link');
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.copyFile(source, dest, fs.constants.COPYFILE_EXCL);
    }
}
function same(a, b) {
    requireOk(JSON.stringify(a) === JSON.stringify(b), 'changed');
}
async function prepareDatabase(root, temp, candidate, names, name) {
    const files = names.filter(n => n === name || n === name + '-wal');
    await copyFiles(root, temp, files);
    await snapshot(temp, candidate, 'create', true, name);
    const { DatabaseSync } = await import('node:sqlite');
    // A read-only connection can leave an empty WAL after the last close.
    // Only open the isolated snapshot for SQLite cleanup, keeping SQL writes disabled.
    const db = new DatabaseSync(path.join(candidate, name));
    try {
        db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
        if (name === 'state/runtime.db' && db.prepare("SELECT 1 FROM sqlite_master WHERE name='task_queue'").get()) {
            requireOk(!db.prepare("SELECT 1 FROM task_queue WHERE status IN ('pending','running') LIMIT 1").get(), 'locked');
        }
    }
    finally {
        db.close();
    }
}
async function buildCandidate(original, stage, names) {
    const target = path.join(stage, 'candidate');
    const temp = path.join(stage, '.database');
    for (const dir of ['state', 'roles'])
        await fs.mkdir(path.join(target, dir), { recursive: true });
    await stageText(original, target, names.filter(shouldStage), 'restore');
    const config = path.join(target, 'config.json');
    const data = await json(config);
    requireOk(object(data));
    const social = object(data.socialV2) ? data.socialV2 : {};
    const context = object(social.context) ? social.context : {};
    data.socialV2 = { ...social, context: { ...context, privateReadGroupMemory: false } };
    await fs.writeFile(config, JSON.stringify(data, null, 2) + '\n');
    same(data, await json(config));
    const direct = names.filter(copyDirect);
    await copyFiles(original, target, direct);
    same(await records(original, direct), await records(target, direct));
    for (const name of databases) {
        if (names.includes(name))
            await prepareDatabase(original, temp, target, names, name);
    }
    await fs.rm(temp, { recursive: true, force: true });
    const files = await inventory(target);
    same(names.filter(selected), files);
    return records(target, files);
}
async function isolated(root, prefix, action) {
    const parent = path.dirname(path.resolve(root));
    const id = prefix + randomUUID();
    const stage = await createProtectedStage(parent, '.hakimi-upgrade-');
    requireOk(stage, 'permission');
    try {
        const result = await action(stage, id);
        await fs.rename(stage, path.join(parent, id));
        return result;
    }
    catch (error) {
        await fs.rm(stage, { recursive: true, force: true });
        throw error;
    }
}
// Offline only. The exact local backup, unlike the portable archive, must never leave this machine.
export async function prepareUpgrade(root, code = root) {
    root = path.resolve(root);
    code = path.resolve(code);
    const { names, locked, source, free, required, counts } = await examine(root, code);
    requireOk(!locked, 'locked');
    requireOk(free >= required, 'space');
    const before = await records(root, names);
    return isolated(root, 'hakimi-upgrade-', async (stage, id) => {
        const original = path.join(stage, 'original');
        await copyFiles(root, original, names);
        same(before, await records(original, names));
        const after = await buildCandidate(original, stage, names);
        const target = await sourceVersion();
        const manifest = JSON.stringify({ source, target, before, after });
        const file = path.join(stage, 'manifest.json');
        await fs.writeFile(file, manifest, { flag: 'wx', mode: 0o600 });
        same(manifest, await readText(file));
        same(names, await inventory(root));
        same(before, await records(root, names));
        same(source, await sourceIdentity(root, code));
        return { source, target, counts, migrated: after.length, rollbackOnly: before.length - after.length,
            receipt: id + ':' + checksum(manifest), candidate: id + '/candidate', switched: false };
    });
}
async function verifiedBackup(root, receipt) {
    const match = /^(hakimi-upgrade-[a-f0-9-]{36}):([a-f0-9]{64})$/.exec(receipt);
    requireOk(match);
    const parent = path.join(path.dirname(path.resolve(root)), match[1]);
    requireOk((await inspect(parent))?.isDirectory());
    const body = await readText(path.join(parent, 'manifest.json'));
    requireOk(checksum(body) === match[2]);
    const manifest = JSON.parse(body);
    requireOk(object(manifest) && Array.isArray(manifest.before));
    const original = path.join(parent, 'original');
    const names = await inventory(original);
    same(manifest.before, await records(original, names));
    return { parent, original, names, manifest };
}
export async function verifyUpgrade(root, receipt) {
    const { parent, manifest } = await verifiedBackup(root, receipt);
    const candidate = path.join(parent, 'candidate');
    const names = await inventory(candidate);
    for (const item of await fs.readdir(candidate))
        requireOk(folders.includes(item) || rootFiles.includes(item), 'changed');
    same(manifest.after, await records(candidate, names));
    return { verified: names.length, switched: false };
}
export async function recoverUpgrade(root, receipt) {
    const start = performance.now();
    const { original, names, manifest } = await verifiedBackup(root, receipt);
    return isolated(root, 'hakimi-recovered-', async (stage, id) => {
        await copyFiles(original, stage, names);
        same(manifest.before, await records(stage, await inventory(stage)));
        return { recovered: id, files: names.length, differences: 0, elapsedMs: Math.round(performance.now() - start), switched: false };
    });
}
async function command(mode, root, arg) {
    requireOk(root, 'missing');
    if (mode === 'check')
        return upgradePreflight(root, arg || root);
    if (mode === 'prepare')
        return prepareUpgrade(root, arg || root);
    if (mode === 'verify')
        return verifyUpgrade(root, arg);
    if (mode === 'recover')
        return recoverUpgrade(root, arg);
    throw new Blocked('invalid');
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    const [, , mode = '', root = '', arg = ''] = process.argv;
    try {
        const report = await command(mode, root, arg);
        console.log(JSON.stringify(report, null, 2));
        if ('reason' in report && report.reason)
            process.exitCode = 1;
    }
    catch (error) {
        console.error(reasons[reasonFor(error)] + '。未切换目录。请排除原因后重试，恢复请使用 recover 和原凭据。');
        process.exitCode = 1;
    }
}
