import { maxRoleFileBytes as limit, roleFileStem } from '../role-card.js';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
export const maxBundleBytes = 32 * 1024 * 1024;
export const maxOfflineBundleBytes = 128 * 1024 * 1024;
const journalName = '.hakimi-import-pending';
export function validateRole(name, value) {
    if (!name.toLowerCase().endsWith('.md') || !roleFileStem(name.slice(0, -3)))
        throw Error('角色卡文件名不可用：' + JSON.stringify(name));
    if (typeof value !== 'string' || Buffer.byteLength(value) > limit)
        throw Error('角色卡必须是 UTF-8 文本且不超过 8 MiB：' + name);
}
function assertDirectory(dir) {
    const st = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (st && !st.isDirectory())
        throw Error('迁移路径必须是普通目录：' + dir);
}
export function exportRoles(root) {
    const result = {};
    const names = new Set();
    let size = 0;
    const dir = path.join(root, 'roles');
    assertDirectory(dir);
    if (!fs.existsSync(dir))
        return result;
    for (const name of fs.readdirSync(dir)) {
        if (!/\.md$/iu.test(name))
            continue;
        const normalized = name.normalize('NFC').toLowerCase();
        if (names.has(normalized))
            throw Error('角色卡文件名冲突：' + name);
        names.add(normalized);
        const file = path.join(dir, name);
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.size > limit)
            throw Error('角色卡不可导出：' + name);
        size += stat.size;
        if (size > maxOfflineBundleBytes)
            throw Error('角色卡合计超过 128 MiB，请另行备份角色目录');
        const text = new TextDecoder('utf-8', {
            fatal: true,
            ignoreBOM: true,
        }).decode(fs.readFileSync(file));
        validateRole(name, text);
        result[name] = text;
    }
    return result;
}
function filePath(root, name, config) {
    if (name === 'config')
        return path.resolve(config);
    if (name === 'slang')
        return path.join(root, 'slang.json');
    validateRole(name, '');
    const dir = path.join(root, 'roles');
    assertDirectory(dir);
    return path.join(dir, name);
}
function resolveTargets(root, config, names, journal) {
    const seen = new Set();
    return names.map(name => {
        const target = filePath(root, name, config);
        const id = target.normalize('NFC').toLowerCase();
        if (seen.has(id))
            throw Error(journal ? '迁移记录包含重复目标，请保留备份：' + journal : '迁移文件重名：' + name);
        seen.add(id);
        const old = fs.lstatSync(target, { throwIfNoEntry: false });
        if (old && !old.isFile())
            throw Error('迁移目标不是普通文件：' + name);
        return { target, old };
    });
}
function write(file, content) {
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
        fs.writeFileSync(fd, content);
        fs.fsyncSync(fd);
    }
    finally {
        fs.closeSync(fd);
    }
}
function removeJournal(journal) {
    // A completed transaction must never be rolled back because cleanup was interrupted.
    const retired = journal + '.done-' + randomUUID();
    fs.renameSync(journal, retired);
    try {
        fs.rmSync(retired, { recursive: true, force: true });
    }
    catch (err) {
        console.warn('迁移已完成，旧备份目录待清理', retired, err);
    }
}
function rollback(root, config, journal, entries) {
    // Keep the backup until every restoration succeeds, including after a second interruption.
    for (let i = entries.length - 1; i >= 0; i--) {
        if (fs.existsSync(path.join(journal, i + '.new')))
            continue;
        const entry = entries[i];
        const target = filePath(root, entry.name, config);
        if (!entry.existed) {
            fs.rmSync(target, { force: true });
            continue;
        }
        const backup = path.join(journal, i + '.old');
        if (!fs.lstatSync(backup).isFile())
            throw Error('迁移备份异常，请保留目录：' + journal);
        const temp = path.join(journal, randomUUID());
        write(temp, fs.readFileSync(backup));
        fs.renameSync(temp, target);
    }
    removeJournal(journal);
}
// Separate processes can reach recovery before the bridge owns its main lock.
// SQLite releases the writer lock even after an abrupt process exit. Keep the
// lock file in place so competing open handles always address the same inode.
function withMigrationLock(root, operation) {
    const file = path.join(root, '.hakimi-import.lock');
    const entry = fs.lstatSync(file, { throwIfNoEntry: false });
    if (entry && (!entry.isFile() || entry.nlink !== 1))
        throw Error('迁移锁文件异常');
    const db = new DatabaseSync(file);
    try {
        db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
        return operation();
    }
    finally {
        db.close();
    }
}
export function recoverMigration(root, config = path.join(root, 'config.json')) {
    if (!root || !fs.lstatSync(path.join(root, journalName), { throwIfNoEntry: false }))
        return;
    withMigrationLock(root, () => recoverPending(root, config));
}
function recoverPending(root, config) {
    if (!root)
        return;
    const journal = path.join(root, journalName);
    assertDirectory(journal);
    if (!fs.existsSync(journal))
        return;
    const plan = JSON.parse(fs.readFileSync(path.join(journal, 'plan.json'), 'utf8'));
    if (plan.config !== path.resolve(config) ||
        !Number.isSafeInteger(plan.pid) ||
        plan.pid <= 0 ||
        !Array.isArray(plan.entries) ||
        !plan.entries.every((e) => typeof e?.name === 'string' && typeof e.existed === 'boolean'))
        throw Error('迁移记录与当前目录不匹配，请先核对备份：' + journal);
    try {
        process.kill(plan.pid, 0);
        throw Error('数据目录正在迁移，请稍后重试');
    }
    catch (err) {
        if (err.code !== 'ESRCH')
            throw err;
    }
    // Validate the entire plan before restoring even the first target.
    resolveTargets(root, config, plan.entries.map((entry) => entry.name), journal);
    for (const [i, entry] of plan.entries.entries()) {
        const staged = fs.lstatSync(path.join(journal, i + '.new'), { throwIfNoEntry: false });
        if (staged && !staged.isFile())
            throw Error('迁移暂存文件异常：' + journal);
        if (staged || !entry.existed)
            continue;
        const prior = fs.lstatSync(path.join(journal, i + '.old'), { throwIfNoEntry: false });
        if (!prior?.isFile())
            throw Error('迁移备份异常，请保留目录：' + journal);
    }
    rollback(root, config, journal, plan.entries);
}
/** Recovery, read/merge, snapshot and publication share a single writer lock. */
export function migrationTransaction(root, config, operation) {
    fs.mkdirSync(root, { recursive: true });
    return withMigrationLock(root, () => {
        recoverPending(root, config);
        return operation(files => commitLocked(root, config, files));
    });
}
export function commitMigration(root, config, prepare) {
    migrationTransaction(root, config, publish => {
        const files = typeof prepare === 'function' ? prepare() : prepare;
        if (files.length)
            publish(files);
    });
}
function commitLocked(root, config, files) {
    const journal = path.join(root, journalName);
    const targets = resolveTargets(root, config, files.map(file => file.target));
    const stage = fs.mkdtempSync(path.join(root, '.hakimi-import-stage-'));
    const entries = [];
    let published = false;
    try {
        for (const [i, file] of files.entries()) {
            const { target, old } = targets[i];
            if (old)
                write(path.join(stage, i + '.old'), fs.readFileSync(target));
            write(path.join(stage, i + '.new'), file.text);
            entries.push({ name: file.target, existed: !!old });
        }
        write(path.join(stage, 'plan.json'), JSON.stringify({
            pid: process.pid,
            config: path.resolve(config),
            entries,
        }));
        fs.renameSync(stage, journal);
        published = true;
        for (const [i, entry] of entries.entries()) {
            const target = filePath(root, entry.name, config);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.renameSync(path.join(journal, i + '.new'), target);
        }
        removeJournal(journal);
    }
    catch (err) {
        if (published) {
            try {
                rollback(root, config, journal, entries);
            }
            catch (rollbackError) {
                throw new AggregateError([err, rollbackError], '恢复未完成，请保留备份并重启：' + journal);
            }
        }
        throw err;
    }
    finally {
        if (!published)
            fs.rmSync(stage, { recursive: true, force: true });
    }
}
// Legacy read-only directories need no lock file. Retry if a first writer arrived during the read.
export function readMigration(root, config, read) {
    if (!root)
        return read();
    const needsLock = () => fs.existsSync(path.join(root, '.hakimi-import.lock')) || fs.existsSync(path.join(root, journalName));
    if (!needsLock()) {
        try {
            const result = read();
            if (!needsLock())
                return result;
        }
        catch (error) {
            if (!needsLock())
                throw error;
        }
    }
    return migrationTransaction(root, config, read);
}
