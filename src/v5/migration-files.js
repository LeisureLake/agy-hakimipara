import { maxRoleFileBytes as limit, roleFileStem } from '../role-card.js';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
export const maxBundleBytes = 32 * 1024 * 1024;
export const maxOfflineBundleBytes = 128 * 1024 * 1024;
const journalName = '.hakimi-import-pending';
const deferredWriters = new WeakMap();
class WriterBusy extends Error {
}
export async function runMigrationRequest(operation, onPublished) {
    const deadline = performance.now() + 5000;
    const request = { cleanup: new Set() };
    const writer = {};
    deferredWriters.set(request, writer);
    let backoff = 10;
    try {
        for (;;) {
            try {
                const result = operation(request);
                // Keep the atomic switch and in-memory refresh in one JS turn. No
                // callback can observe new files paired with stale runtime settings.
                if (writer.stage) {
                    const publish = await writer.stage();
                    publish();
                }
                onPublished?.(result);
                return result;
            }
            catch (error) {
                // Only a failed BEGIN is retried. Never replay a failed publish or a
                // recovery step that has already retired a journal.
                if (!(error instanceof WriterBusy) || writer.release || request.cleanup.size)
                    throw error;
                const remaining = deadline - performance.now();
                if (remaining <= 0)
                    throw error;
                await pause(Math.min(remaining, backoff));
                backoff = Math.min(100, backoff * 2);
            }
        }
    }
    finally {
        deferredWriters.delete(request);
        writer.release?.();
        for (const dir of request.cleanup) {
            try {
                await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 30 });
            }
            catch (err) {
                console.warn('迁移已结束，临时目录待清理', path.basename(dir), err.code);
            }
        }
    }
}
export function validateRole(name, value) {
    if (!name.toLowerCase().endsWith('.md') || !roleFileStem(name.slice(0, -3)))
        throw Error('角色卡文件名不可用：' + JSON.stringify(name));
    if (typeof value !== 'string' || Buffer.byteLength(value) > limit)
        throw Error('角色卡必须是 UTF-8 文本且不超过 8 MiB：' + name);
}
function assertDirectory(dir, allowRootAlias = false) {
    const st = fs.lstatSync(dir, { throwIfNoEntry: false });
    // Preserve the historic mkdir validation of a user-selected root alias.
    // Nested role and journal directories must always be ordinary directories.
    if (allowRootAlias && st?.isSymbolicLink())
        return undefined;
    if (st && !st.isDirectory())
        throw Error('迁移路径必须是普通目录：' + dir);
    return st;
}
export function exportRoles(root) {
    const result = {};
    const names = new Set();
    let size = 0;
    const dir = path.join(root, 'roles');
    if (!assertDirectory(dir))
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
function roleDirectory(root) {
    const dir = path.join(root, 'roles');
    assertDirectory(dir);
    return dir;
}
function filePath(root, name, config, checkedDir) {
    if (name === 'config')
        return path.resolve(config);
    if (name === 'slang')
        return path.join(root, 'slang.json');
    validateRole(name, '');
    return path.join(checkedDir ?? roleDirectory(root), name);
}
function targetStat(target, name) {
    const old = fs.lstatSync(target, { throwIfNoEntry: false, bigint: true });
    if (old && !old.isFile())
        throw Error('迁移目标不是普通文件：' + name);
    return old;
}
function resolveTargets(root, config, names, journal) {
    const seen = new Set();
    // This synchronous validation pass never yields. Each publish and rollback
    // still revalidates its parent, including after asynchronous staging.
    const dir = names.some(name => name !== 'config' && name !== 'slang') ? roleDirectory(root) : undefined;
    return names.map(name => {
        const target = filePath(root, name, config, dir);
        const id = target.normalize('NFC').toLowerCase();
        if (seen.has(id))
            throw Error(journal ? '迁移记录包含重复目标，请保留备份：' + journal : '迁移文件重名：' + name);
        seen.add(id);
        const old = targetStat(target, name);
        return { target, old };
    });
}
function write(file, content, opened) {
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
        opened?.();
        fs.writeFileSync(fd, content);
        fs.fsyncSync(fd);
    }
    finally {
        fs.closeSync(fd);
    }
}
// A rename is atomic only within one volume. Keep the journal untouched until the
// destination sibling is flushed, and retain .old until every target has settled.
export function replaceLocal(target, bytes, beforeSwap) {
    const tmp = path.join(path.dirname(target), '.hakimi-swap-' + randomUUID() + '.tmp');
    let created = false;
    try {
        write(tmp, bytes, () => { created = true; });
        beforeSwap?.();
        fs.renameSync(tmp, target);
    }
    catch (err) {
        if (created)
            fs.rmSync(tmp, { force: true });
        throw err;
    }
}
function installStaged(staged, target, directory = false) {
    try {
        fs.renameSync(staged, target);
    }
    catch (error) {
        if (directory || error.code !== 'EXDEV')
            throw error;
        // Removing the .new name marks this target as eligible for rollback, even
        // after a crash between the two renames. Neither rename crosses volumes.
        replaceLocal(target, fs.readFileSync(staged), () => fs.renameSync(staged, staged + '.applying'));
    }
}
function removeJournal(journal, request) {
    // A completed transaction must never be rolled back because cleanup was interrupted.
    const retired = journal + '.done-' + randomUUID();
    fs.renameSync(journal, retired);
    if (request) {
        request.cleanup.add(retired);
        return;
    }
    try {
        fs.rmSync(retired, { recursive: true, force: true });
    }
    catch (err) {
        console.warn('迁移已完成，旧备份目录待清理', retired, err);
    }
}
function rollback(root, config, journal, entries, request, roleSwap) {
    // The complete staged directory is the publication marker. If still here,
    // no new role is live. Restore the original folder before retiring the journal.
    if (roleSwap && assertDirectory(path.join(journal, 'roles.next'))) {
        const preserved = path.join(journal, 'roles.previous');
        const saved = assertDirectory(preserved);
        if (saved) {
            const live = path.join(root, 'roles');
            if (folderId(saved) !== roleSwap || assertDirectory(live))
                throw Error('角色目录已被外部重建，请保留迁移备份');
            installStaged(preserved, live, true);
        }
        removeJournal(journal, request);
        return;
    }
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
        replaceLocal(target, fs.readFileSync(backup));
    }
    removeJournal(journal, request);
}
// A synchronous caller waiting on a writer owned by this event loop would
// prevent that very writer from finishing. Compare identities, including
// aliases to the same data directory, without disabling cross-process waits.
const localWriters = new Set();
function lockId(entry) {
    return String(entry.dev) + ':' + String(entry.ino);
}
function beginWriter(db, request) {
    try {
        db.exec(request ? 'PRAGMA busy_timeout=0; BEGIN IMMEDIATE' : 'PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    }
    catch (error) {
        if (request && error.errcode === 5)
            throw new WriterBusy('数据目录正在迁移，请稍后重试', { cause: error });
        throw error;
    }
}
// SQLite releases the writer lock even after an abrupt process exit. Keep the
// lock file in place so competing open handles always address the same inode.
function withMigrationLock(root, operation, request) {
    const file = path.join(root, '.hakimi-import.lock');
    const entry = fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
    if (entry && (!entry.isFile() || entry.nlink !== 1n))
        throw Error('迁移锁文件异常');
    if (entry && localWriters.has(lockId(entry)))
        throw new WriterBusy('数据目录正在迁移，请稍后重试');
    const db = new DatabaseSync(file);
    let retained = false;
    try {
        beginWriter(db, request);
        const result = operation();
        const writer = request && deferredWriters.get(request);
        if (writer?.stage) {
            const key = lockId(entry ?? fs.lstatSync(file, { bigint: true }));
            localWriters.add(key);
            writer.release = () => {
                localWriters.delete(key);
                db.close();
            };
            retained = true;
        }
        return result;
    }
    finally {
        if (!retained)
            db.close();
    }
}
export function recoverMigration(root, config, request) {
    if (!root || !fs.lstatSync(path.join(root, journalName), { throwIfNoEntry: false }))
        return;
    withMigrationLock(root, () => recoverPending(root, config, request), request);
}
// A journal may identify a renamed JSON configuration in the same data
// directory. Any external target must be explicitly supplied by the caller.
function recoveryConfig(root, expected, recorded) {
    if (expected !== undefined)
        return path.resolve(expected);
    if (typeof recorded !== 'string' || path.dirname(recorded) !== path.resolve(root))
        return null;
    const name = path.basename(recorded);
    if (!/^[^.:/\\][^:/\\]*\.json$/iu.test(name) || name.toLowerCase() === 'slang.json')
        return null;
    return path.resolve(root, name);
}
function recoverPending(root, expected, request) {
    if (!root)
        return;
    const journal = path.join(root, journalName);
    if (!assertDirectory(journal))
        return;
    const plan = JSON.parse(fs.readFileSync(path.join(journal, 'plan.json'), 'utf8'));
    const config = recoveryConfig(root, expected, plan.config);
    if (!config || plan.config !== config ||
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
    rollback(root, config, journal, plan.entries, request, plan.roleSwap);
}
/** Recovery, read/merge, snapshot and publication share a single writer lock. */
export function migrationTransaction(root, config, operation, request) {
    if (!assertDirectory(root, true))
        fs.mkdirSync(root, { recursive: true });
    return withMigrationLock(root, () => {
        recoverPending(root, config, request);
        return operation(files => {
            const plan = stagePlan(root, config, files);
            const writer = request && deferredWriters.get(request);
            if (writer && request) {
                writer.stage = () => stagePending(plan, request);
            }
            else {
                commitLocked(plan, fs.mkdtempSync(path.join(root, '.hakimi-import-stage-')));
            }
        });
    }, request);
}
export function commitMigration(root, config, prepare, request) {
    migrationTransaction(root, config, publish => {
        const files = typeof prepare === 'function' ? prepare() : prepare;
        if (files.length)
            publish(files);
    }, request);
}
function stagePlan(root, config, files) {
    const names = files.map(file => file.target);
    const targets = resolveTargets(root, config, names);
    const entries = [];
    const writes = [];
    for (const [i, file] of files.entries()) {
        const { target, old } = targets[i];
        if (old)
            writes.push({ name: i + '.old', source: target });
        writes.push({ name: i + '.new', bytes: file.text });
        entries.push({ name: file.target, existed: !!old });
    }
    const record = { pid: process.pid, config: path.resolve(config), entries };
    const manifest = { name: 'plan.json', bytes: JSON.stringify(record) };
    writes.push(manifest);
    return { root, config, names, targets, entries, writes, manifest, record };
}
async function writePending(stage, item) {
    const file = await fs.promises.open(path.join(stage, item.name), 'wx', 0o600);
    try {
        const bytes = 'source' in item ? await fs.promises.readFile(item.source) : item.bytes;
        await file.writeFile(bytes);
        await file.sync();
    }
    finally {
        await file.close();
    }
}
// Ordinary editors and configuration writes need not know about the SQLite
// lock. Never replace a file or roll it back from a different generation.
function verifyTargets({ root, config, names, targets }) {
    const current = resolveTargets(root, config, names);
    for (const [i, { old }] of current.entries()) {
        const prior = targets[i].old;
        if (prior?.dev !== old?.dev || prior?.ino !== old?.ino || prior?.size !== old?.size ||
            prior?.mtimeNs !== old?.mtimeNs || prior?.ctimeNs !== old?.ctimeNs) {
            throw Error('迁移期间目标文件已更改，请重新载入后再试');
        }
    }
}
function folderId(dir) {
    return dir ? dir.dev + ':' + dir.ino : 'new';
}
function samePermissions(a, b) {
    return a.mode === b.mode && a.uid === b.uid && a.gid === b.gid && a.dev === b.dev;
}
const retainedLimit = 16;
const smallDeckLimit = 64;
function retainedNames(actual, names) {
    const expected = new Set(names);
    const other = actual.filter(name => !expected.has(name));
    if (other.length === 0)
        return other;
    // For a small collection the entire directory has a fixed recheck bound.
    // Keep the stricter spare-file limit for large or mainly unrelated collections.
    if (names.length + other.length > smallDeckLimit &&
        (other.length > retainedLimit || other.length * 2 > names.length))
        return;
    const keys = new Set(names.map(name => name.normalize('NFC').toLowerCase()));
    for (const name of other) {
        const key = name.normalize('NFC').toLowerCase();
        if (keys.has(key) || !name.endsWith('.md') || !roleFileStem(name.slice(0, -3)))
            return;
        keys.add(key);
    }
    return other;
}
// Preserve the actual files, including edits through existing open handles.
// Never copy unselected bytes or follow aliases. Unsupported filesystems use
// the original per-file journal. Unpublished links are owned by the stage.
async function retainCards(live, next, names) {
    for (const name of names) {
        const source = path.join(live, name);
        const info = await fs.promises.lstat(source);
        if (!info.isFile() || info.nlink !== 1 || !(info.mode & 0o200))
            return false;
        try {
            await fs.promises.link(source, path.join(next, name));
        }
        catch (error) {
            if (!['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EMLINK'].includes(error.code ?? ''))
                throw error;
            return false;
        }
    }
    return true;
}
// Recheck both names after the old directory has moved, before the new one
// goes live. An editor's atomic save replaces the inode and must win.
function checkRetained(previous, next, names) {
    for (const name of names) {
        const old = targetStat(path.join(previous, name), name);
        const linked = targetStat(path.join(next, name), name);
        if (!old || !linked || old.nlink !== 2n || old.dev !== linked.dev || old.ino !== linked.ino)
            throw Error('迁移期间未选角色已更改，请重新载入后再试');
    }
}
async function prepareRoleDirectory(plan, stage) {
    if (plan.names.length < 16 || plan.names.some(n => !n.endsWith('.md')))
        return;
    const live = path.join(plan.root, 'roles');
    const before = await fs.promises.lstat(live).catch((cause) => {
        if (cause.code !== 'ENOENT')
            throw cause;
        return undefined;
    });
    let retained = [];
    if (before) {
        if (!before.isDirectory() || !(before.mode & 0o200))
            return;
        const keep = retainedNames(await fs.promises.readdir(live), plan.names);
        if (!keep)
            return;
        retained = keep;
        if (plan.targets.some(({ old }) => old && (old.nlink !== 1n || !(old.mode & 128n))))
            return;
    }
    const next = path.join(stage, 'roles.next');
    await fs.promises.mkdir(next);
    const staged = await fs.promises.lstat(next);
    if (before && !samePermissions(before, staged)) {
        await fs.promises.rmdir(next);
        return;
    }
    if (!await retainCards(live, next, retained)) {
        await fs.promises.rm(next, { recursive: true });
        return;
    }
    for (const item of plan.writes) {
        if (item.name.endsWith('.new'))
            item.name = path.join('roles.next', plan.names[parseInt(item.name, 10)]);
    }
    plan.manifest.bytes = JSON.stringify({ ...plan.record, roleSwap: folderId(before) });
    return { live, before, retained };
}
function publishRoles({ live, before, retained }, journal) {
    const latest = assertDirectory(live);
    if (before?.dev !== latest?.dev || before?.ino !== latest?.ino ||
        before?.ctimeMs !== latest?.ctimeMs || before?.mtimeMs !== latest?.mtimeMs) {
        throw Error('迁移期间角色目录已更改，请重新载入后再试');
    }
    if (before) {
        const previous = path.join(journal, 'roles.previous');
        installStaged(live, previous, true);
        const moved = assertDirectory(previous);
        if (folderId(moved) !== folderId(before) || moved?.mtimeMs !== before.mtimeMs)
            throw Error('角色目录发布时已更改，请重新载入后再试');
        checkRetained(previous, path.join(journal, 'roles.next'), retained);
    }
    installStaged(path.join(journal, 'roles.next'), live, true);
}
function ensureActive(request) {
    if (request.cancelled?.())
        throw Error('迁移请求已取消');
}
async function stagePending(plan, request) {
    ensureActive(request);
    const stage = await fs.promises.mkdtemp(path.join(plan.root, '.hakimi-import-stage-'));
    request.cleanup.add(stage);
    const swap = await prepareRoleDirectory(plan, stage);
    // Keep at most four writes in flight. A slow fsync must not stall the other
    // slots. On failure stop claiming work and drain open handles before cleanup.
    let cursor = 0;
    async function drain() {
        try {
            while (cursor < plan.writes.length) {
                ensureActive(request);
                await writePending(stage, plan.writes[cursor++]);
            }
        }
        catch (cause) {
            cursor = plan.writes.length;
            throw cause;
        }
    }
    const settled = await Promise.allSettled(Array.from({ length: Math.min(4, plan.writes.length) }, drain));
    for (const item of settled)
        if (item.status === 'rejected')
            throw item.reason;
    return () => {
        ensureActive(request);
        verifyTargets(plan);
        commitLocked(plan, stage, request, swap);
    };
}
function retryStagePublication(error, attempt) {
    if (attempt >= 2)
        return false;
    const code = error?.code;
    return code === 'EPERM';
}
function abortPublication(plan, journal, err, request, swap) {
    try {
        rollback(plan.root, plan.config, journal, plan.entries, request, swap && folderId(swap.before));
    }
    catch (rollbackError) {
        throw new AggregateError([err, rollbackError], '恢复未完成，请保留备份并重启：' + journal);
    }
}
function commitLocked(plan, stage, request, swap) {
    const { root, config, entries, writes } = plan;
    const journal = path.join(root, journalName);
    let published = false;
    try {
        if (!request) {
            for (const item of writes)
                write(path.join(stage, item.name), 'source' in item ? fs.readFileSync(item.source) : item.bytes);
        }
        // Windows scanners can briefly hold a newly populated directory.
        // Only the unpublished stage is safe to retry. Never replay a file swap.
        for (let attempt = 0;; attempt++) {
            try {
                fs.renameSync(stage, journal);
                break;
            }
            catch (error) {
                if (!retryStagePublication(error, attempt))
                    throw error;
            }
        }
        published = true;
        request?.cleanup.delete(stage);
        if (swap) {
            publishRoles(swap, journal);
            removeJournal(journal, request);
            return;
        }
        const directories = new Set();
        for (const [i, entry] of entries.entries()) {
            const target = filePath(root, entry.name, config);
            const parent = path.dirname(target);
            if (!directories.has(parent)) {
                fs.mkdirSync(parent, { recursive: true });
                directories.add(parent);
            }
            installStaged(path.join(journal, i + '.new'), target);
        }
        removeJournal(journal, request);
    }
    catch (err) {
        if (published)
            abortPublication(plan, journal, err, request, swap);
        throw err;
    }
    finally {
        if (!published && !request)
            fs.rmSync(stage, { recursive: true, force: true });
    }
}
// Legacy read-only directories need no lock file. Retry if a first writer arrived during the read.
export function readMigration(root, config, read, request) {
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
    return migrationTransaction(root, config, read, request);
}
