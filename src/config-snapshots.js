import { MIGRATION_BUNDLE_FORMAT, planImport } from './v5/migration-plan.js';
import { fallbackChannel } from './runtime-error-telemetry.js';
import { commitMigration, migrationTransaction, maxOfflineBundleBytes, exportRoles, recoverMigration, readMigration, replaceLocal, } from './v5/migration-files.js';
/**
 * 配置自动快照回滚与脱敏换机迁移包管理器 (src/config-snapshots.js)
 *
 * - 在每次覆写 config.json 前自动留存最多 maxSnapshots 份去重快照；
 * - 支持一键回滚到任意历史快照（回滚前自动保存 before_restore 保护点）；
 * - 支持导出/导入脱敏换机迁移包（默认剥离全部密钥与机器专属绝对路径，可选打包角色卡与黑话词库）；
 * - 导入时若目标包密钥/本机路径为空且 mergeSecretsFromCurrent=true，则自动保留当前机器已填凭据与路径。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
export { MIGRATION_BUNDLE_FORMAT };
const SECRET_KEY_RE = /(?:api[_-]?key|token|secret|cookie|password|passwd|access[_-]?key|sessdata|bili[_-]?jct|dedeuserid)/i;
const MACHINE_PATH_KEY_RE = /^(?:binaryPath|botAgyHome|executablePath|chromePath|chromiumPath|browserPath|pythonPath|ffmpegPath|soxPath|edgePath|dataDir|workspaceDir|napcatPath|onebotPath|napcatDir|installDir|nodePath|codexPath|uvPath)$/i;
function isPlainObject(val) {
    return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}
function cloneJson(val) {
    return JSON.parse(JSON.stringify(val));
}
function hashText(text) {
    return crypto
        .createHash('sha256')
        .update(String(text || ''), 'utf8')
        .digest('hex')
        .slice(0, 16);
}
function readConfig(file) {
    return decodeConfig(fs.readFileSync(file));
}
function decodeConfig(bytes) {
    try {
        const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        const parsed = JSON.parse(raw);
        if (isPlainObject(parsed))
            return { raw, parsed, bytes };
    }
    catch (error) {
        if (!(error instanceof SyntaxError || error instanceof TypeError))
            throw error;
    }
    return { raw: null, parsed: null, bytes };
}
// An absent configuration is valid on a fresh installation; locked or damaged data must stop export.
function exportableConfig(configPath) {
    try {
        const { parsed } = readConfig(configPath);
        if (parsed)
            return parsed;
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return {};
    }
    throw Error('现有配置不可读取，导出已停止');
}
function safeReadJson(file) {
    try {
        const data = readConfig(file);
        return data.parsed ? { raw: data.raw, parsed: data.parsed } : null;
    }
    catch {
        return null;
    }
}
// Damaged JSON is not a restorable snapshot. Keep exact bytes in a separate
// file, outside the normal pruning set, before any explicit replacement.
function quarantineConfig(dir, bytes) {
    if (!dir)
        throw Error('未指定损坏配置备份目录');
    const name = 'damaged-' + crypto.randomUUID() + '.bin';
    const file = path.join(dir, name);
    fs.mkdirSync(dir, { recursive: true });
    replaceLocal(file, bytes);
    if (!fs.readFileSync(file).equals(bytes))
        throw Error('损坏配置备份校验失败，已停止写入');
    return name;
}
function extractConfigSummary(cfgObj) {
    const c = isPlainObject(cfgObj) ? cfgObj : {};
    const whitelist = isPlainObject(c.whitelist) ? c.whitelist : {};
    const agy = isPlainObject(c.agy) ? c.agy : {};
    const dsh = isPlainObject(c.dsh) ? c.dsh : {};
    const allowGroups = Array.isArray(c.allowGroups)
        ? c.allowGroups.length
        : Array.isArray(whitelist.groups)
            ? whitelist.groups.length
            : 0;
    return {
        ownerQQ: String(c.ownerQQ || '').trim(),
        allowGroupsCount: allowGroups,
        model: String(agy.model || dsh.model || '').trim(),
        backendMode: String(agy.backendMode || agy.mode || 'auto').trim(),
        role: String(c.role || '').trim(),
    };
}
// A portable bundle never carries local executable paths. The secret flag
// only affects credentials, including those nested inside provider lists.
function omitPortableField(key, value, includeSecrets) {
    if (typeof value !== 'string' || !value.trim())
        return false;
    return MACHINE_PATH_KEY_RE.test(key) || (!includeSecrets && SECRET_KEY_RE.test(key));
}
export function sanitizeConfigTree(node, { includeSecrets = false, prefix = '', strippedFields = [] } = {}) {
    if (Array.isArray(node)) {
        return node.map((item, idx) => sanitizeConfigTree(item, {
            includeSecrets,
            prefix: `${prefix}[${idx}]`,
            strippedFields,
        }));
    }
    if (!isPlainObject(node))
        return node;
    const out = {};
    for (const [k, v] of Object.entries(node)) {
        const fieldPath = prefix ? `${prefix}.${k}` : k;
        if (omitPortableField(k, v, includeSecrets)) {
            out[k] = '';
            strippedFields.push(fieldPath);
            continue;
        }
        out[k] = sanitizeConfigTree(v, {
            includeSecrets,
            prefix: fieldPath,
            strippedFields,
        });
    }
    return out;
}
function uniqueRows(rows) {
    const index = new Map();
    for (const row of rows) {
        if (!isPlainObject(row) || !Object.hasOwn(row, 'id'))
            continue;
        const id = row.id;
        if (!(typeof id === 'string' && id.trim()) && !Number.isSafeInteger(id))
            continue;
        index.set(id, index.has(id) ? null : row);
    }
    return index;
}
// An id may be reused across installations. Require the same public settings,
// including the provider and destination, before retaining local fields.
function samePublicSettings(a, b) {
    if (a === b)
        return true;
    if (Array.isArray(a) && Array.isArray(b))
        return a.length === b.length && a.every((item, i) => samePublicSettings(item, b[i]));
    if (!isPlainObject(a) || !isPlainObject(b))
        return false;
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const left = Object.hasOwn(a, key) ? a[key] : undefined;
        const right = Object.hasOwn(b, key) ? b[key] : undefined;
        if ((SECRET_KEY_RE.test(key) || MACHINE_PATH_KEY_RE.test(key)) &&
            (left == null || typeof left === 'string') && (right == null || typeof right === 'string'))
            continue;
        if (!samePublicSettings(left, right))
            return false;
    }
    return true;
}
function mergeArraySettings(incoming, current, result) {
    const local = uniqueRows(current);
    const requested = uniqueRows(incoming);
    return incoming.map(row => {
        if (!isPlainObject(row) || requested.get(row.id) !== row)
            return row;
        const previous = local.get(row.id);
        if (!previous || !samePublicSettings(row, previous))
            return row;
        return mergeEmptyProtectedFields(row, previous, result);
    });
}
function mergeEmptyProtectedFields(incoming, current, result) {
    if (!isPlainObject(incoming) || !isPlainObject(current))
        return incoming;
    const out = { ...incoming };
    for (const [k, curVal] of Object.entries(current)) {
        const isProtected = SECRET_KEY_RE.test(k) || MACHINE_PATH_KEY_RE.test(k);
        if (!Object.hasOwn(out, k) && isPlainObject(curVal)) {
            // Recreate missing branches only when they contain retained local settings.
            const branch = mergeEmptyProtectedFields({}, curVal, result);
            if (isPlainObject(branch) && Object.keys(branch).length)
                Object.defineProperty(out, k, { value: branch, enumerable: true, writable: true, configurable: true });
            continue;
        }
        const incVal = out[k];
        if (isProtected &&
            (incVal === '' || incVal === null || incVal === undefined) &&
            typeof curVal === 'string' &&
            curVal.trim()) {
            out[k] = curVal;
            result.retainedFields++;
        }
        else if (Array.isArray(incVal) && Array.isArray(curVal)) {
            out[k] = mergeArraySettings(incVal, curVal, result);
        }
        else if (isPlainObject(incVal) && isPlainObject(curVal)) {
            out[k] = mergeEmptyProtectedFields(incVal, curVal, result);
        }
    }
    return out;
}
function snapshotNames(names) {
    return names
        .filter((n) => /^snap-\d+-[a-z0-9]+\.json$/i.test(n))
        .sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
}
function snapshotInfo(snap, st) {
    if (!snap?.id || !isPlainObject(snap.config))
        return;
    return {
        id: String(snap.id),
        createdAt: Number(snap.createdAt) || st.mtimeMs,
        reason: String(snap.reason || 'auto'),
        bytes: st.size,
        summary: snap.summary || extractConfigSummary(snap.config),
    };
}
async function snapshotsForConsole(snapDir) {
    if (!snapDir)
        return [];
    const files = await fs.promises.readdir(snapDir).catch(error => {
        if (error.code === 'ENOENT')
            return [];
        throw error;
    });
    // Read only one snapshot at a time, using the same open handle for size and content.
    const out = [];
    for (const name of snapshotNames(files)) {
        try {
            const file = await fs.promises.open(path.join(snapDir, name), 'r');
            try {
                const row = snapshotInfo(decodeConfig(await file.readFile()).parsed, await file.stat());
                if (row)
                    out.push(row);
            }
            finally {
                await file.close();
            }
        }
        catch (cause) {
            fallbackChannel.publish('config-snapshots:lookup:console', cause);
        }
    }
    return out;
}
// Recover only identifiable, abandoned staging files after a verified backup.
async function discardAbandonedStages(dir, pattern) {
    if (path.resolve(dir).replaceAll('\\', '/').startsWith('//'))
        return;
    try {
        const parent = await fs.promises.lstat(dir);
        if (!parent.isDirectory() || parent.isSymbolicLink())
            return;
        for (const name of await fs.promises.readdir(dir)) {
            const match = pattern.exec(name);
            if (!match)
                continue;
            const pid = Number(match[1]);
            if (pid === process.pid || pid > 0x7fffffff)
                continue;
            try {
                process.kill(pid, 0);
                continue;
            }
            catch (error) {
                if (error.code !== 'ESRCH')
                    continue;
            }
            const target = path.join(dir, name);
            const entry = await fs.promises.lstat(target);
            if (entry.isFile() && entry.nlink === 1)
                await fs.promises.unlink(target);
        }
    }
    catch (cause) {
        fallbackChannel.publish('config-snapshots:cleanup:abandoned-stage', cause);
    }
}
async function writeSnapshot(dir, name, text) {
    const tmp = path.join(dir, '.hakimi-swap-' + process.pid + '-' + crypto.randomUUID() + '.tmp');
    const file = await fs.promises.open(tmp, 'wx', 0o600);
    try {
        try {
            await file.writeFile(text);
            await file.sync();
        }
        finally {
            await file.close();
        }
        await fs.promises.rename(tmp, path.join(dir, name));
    }
    catch (error) {
        await fs.promises.rm(tmp, { force: true });
        throw error;
    }
}
function planSnapshot(cur, existingFiles, latest, reason) {
    const curHash = hashText(cur.raw);
    if (existingFiles.length > 0) {
        // A matching source hash alone does not prove the snapshot is still restorable.
        if (latest?.hash === curHash &&
            existingFiles[0] === 'snap-' + latest.id + '.json' &&
            JSON.stringify(latest.config) === JSON.stringify(cur.parsed)) {
            return { result: { skipped: true, id: String(latest.id), hash: curHash } };
        }
    }
    // 文件名按时间倒序用于去重与裁剪。即使同毫秒写入或系统时间回拨，也让后一次快照排在前面。
    const now = Date.now();
    const latestFileTime = Number(existingFiles[0]?.match(/^snap-(\d+)-/)?.[1] || 0);
    const sequenceTime = Math.max(now, latestFileTime + 1);
    const shortRand = crypto.randomBytes(3).toString('hex');
    const id = `${sequenceTime}-${shortRand}`;
    const fileName = `snap-${id}.json`;
    const record = {
        id,
        createdAt: now,
        reason: String(reason || 'auto').slice(0, 40),
        hash: curHash,
        summary: extractConfigSummary(cur.parsed),
        config: cur.parsed,
    };
    const serialized = `${JSON.stringify(record, null, 2)}\n`;
    const result = { id, createdAt: now, reason: record.reason, hash: curHash, bytes: Buffer.byteLength(serialized, 'utf8') };
    return { result, fileName, serialized };
}
function createSnapshotStore({ dataDir = '', configPath: specifiedConfig, stateDir = '', maxSnapshots = 5, getAppVersion = () => '', log = () => { }, } = {}, request) {
    const absDataDir = dataDir ? path.resolve(dataDir) : '';
    const absStateDir = stateDir ? path.resolve(stateDir) : absDataDir ? path.join(absDataDir, 'state') : '';
    const snapDir = absStateDir ? path.join(absStateDir, 'config-snapshots') : '';
    const cap = Math.min(20, Math.max(1, Math.round(Number(maxSnapshots) || 5)));
    const defaultConfigPath = specifiedConfig
        ? path.resolve(specifiedConfig)
        : absDataDir ? path.join(absDataDir, 'config.json') : '';
    recoverMigration(absDataDir || (defaultConfigPath && path.dirname(defaultConfigPath)), specifiedConfig || undefined, request);
    function ensureSnapDir() {
        if (!snapDir)
            return false;
        try {
            fs.mkdirSync(snapDir, { recursive: true });
            return true;
        }
        catch {
            return false;
        }
    }
    function readSnapshotFilesSorted() {
        if (!snapDir)
            return [];
        try {
            return fs
                .readdirSync(snapDir)
                .filter((n) => /^snap-\d+-[a-z0-9]+\.json$/i.test(n))
                .sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return [];
            throw error;
        }
    }
    function pruneOldSnapshots(existing) {
        for (const oldName of existing.slice(cap - 1)) {
            try {
                fs.unlinkSync(path.join(snapDir, oldName));
            }
            catch (cause) {
                fallbackChannel.publish('config-snapshots:cleanup:pruneOldSnapshots.unlinkSync', cause);
            }
        }
    }
    function captureBeforeWrite(configPath = defaultConfigPath, reason = 'auto') {
        try {
            if (!configPath || !ensureSnapDir())
                return null;
            const cur = safeReadJson(configPath);
            if (!cur)
                return null;
            const existing = readSnapshotFilesSorted();
            const latest = existing[0] ? safeReadJson(path.join(snapDir, existing[0]))?.parsed : null;
            const plan = planSnapshot(cur, existing, latest ?? null, reason);
            if (plan.fileName) {
                replaceLocal(path.join(snapDir, plan.fileName), plan.serialized);
                pruneOldSnapshots(existing);
            }
            return plan.result;
        }
        catch (err) {
            try {
                log(`[config-snapshots] 自动快照失败（不影响写入）: ${err instanceof Error ? err.message : err}`);
            }
            catch (cause) {
                fallbackChannel.publish('config-snapshots:fallback:captureBeforeWrite.log', cause);
            }
            return null;
        }
    }
    // Only the ordered bridge writer awaits this path. Restore and migration keep
    // their synchronous, non-yielding publication contract.
    let checkedStages = false;
    captureBeforeWrite.async = async (configPath, reason) => {
        const bytes = await fs.promises.readFile(configPath).catch(error => {
            if (error.code === 'ENOENT')
                return null;
            throw error;
        });
        if (!bytes)
            return;
        const cur = decodeConfig(bytes);
        if (!cur.parsed || !snapDir)
            throw Error('无法备份当前配置，已停止保存');
        await fs.promises.mkdir(snapDir, { recursive: true });
        const existing = snapshotNames(await fs.promises.readdir(snapDir));
        const latest = existing[0] ? decodeConfig(await fs.promises.readFile(path.join(snapDir, existing[0]))).parsed : null;
        const plan = planSnapshot(cur, existing, latest, reason);
        if (plan.fileName) {
            await writeSnapshot(snapDir, plan.fileName, plan.serialized);
            for (const oldName of existing.slice(cap - 1)) {
                await fs.promises.unlink(path.join(snapDir, oldName)).catch(cause => fallbackChannel.publish('config-snapshots:cleanup:pruneOldSnapshots.unlink', cause));
            }
        }
        if (!checkedStages && configPath === defaultConfigPath && path.basename(configPath) === 'config.json') {
            await discardAbandonedStages(snapDir, /^\.hakimi-swap-([1-9]\d{0,9})-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp$/);
            await discardAbandonedStages(path.dirname(configPath), /^config\.json\.([1-9]\d{0,9})\.[0-9a-f]{16}\.tmp$/);
            checkedStages = true;
        }
        if (!(await fs.promises.readFile(configPath)).equals(bytes)) {
            throw Object.assign(Error('备份期间配置发生变化，请重新读取后重试'), { code: 'EBUSY' });
        }
    };
    function listSnapshots() {
        const out = [];
        for (const fileName of readSnapshotFilesSorted()) {
            const fp = path.join(snapDir, fileName);
            try {
                const st = fs.statSync(fp);
                const row = snapshotInfo(safeReadJson(fp)?.parsed, st);
                if (row)
                    out.push(row);
            }
            catch (cause) {
                fallbackChannel.publish('config-snapshots:lookup:listSnapshots.statSync', cause);
            }
        }
        return out;
    }
    listSnapshots.forConsole = () => snapshotsForConsole(snapDir);
    return { defaultConfigPath, snapDir, captureBeforeWrite, absDataDir, getAppVersion, listSnapshots };
}
function legacyRoleWarnings(roles) {
    // 4.9.10 filters names on import and applies a byte limit on re-export.
    const incompatible = Object.entries(roles).filter(([name, text]) => !/^[a-zA-Z0-9_\u4e00-\u9fa5 .\-()（）]{1,80}\.md$/.test(name) ||
        name.includes('..') ||
        Buffer.byteLength(text) > 512 * 1024);
    return incompatible.map(([name]) => name);
}
function createSnapshotRestore({ defaultConfigPath, snapDir, captureBeforeWrite, absDataDir, getAppVersion, }) {
    function protectCurrent(configPath, reason, allowDamaged) {
        const stat = fs.lstatSync(configPath, { throwIfNoEntry: false });
        if (!stat)
            return { backupId: '', current: {} };
        if (!stat.isFile())
            throw Error('配置路径不是普通文件');
        const current = readConfig(configPath);
        if (!current.parsed) {
            if (!allowDamaged)
                throw Object.assign(Error('现有配置损坏，导入已停止。请先恢复有效快照，或显式选择隔离损坏配置后导入'), {
                    code: 'DAMAGED_CONFIG',
                });
            return { backupId: '', current: {}, damagedConfigBackup: quarantineConfig(snapDir, current.bytes) };
        }
        const backup = captureBeforeWrite(configPath, reason);
        if (!backup?.id || backup.hash !== hashText(current.raw))
            throw Error('当前配置快照保存失败，已停止写入，请检查配置文件和快照目录');
        return { backupId: backup.id, current: current.parsed };
    }
    function restoreSnapshot(id, configPath = defaultConfigPath, request) {
        if (!configPath)
            throw Error('未指定配置路径');
        const root = absDataDir || path.dirname(path.resolve(configPath));
        return migrationTransaction(root, configPath, publish => restoreLocked(id, configPath, publish), request);
    }
    function restoreLocked(id, configPath, publish) {
        const cleanId = String(id || '').trim();
        if (!/^\d+-[a-z0-9]+$/i.test(cleanId)) {
            throw new Error('快照 ID 格式无效');
        }
        if (!snapDir)
            throw new Error('快照目录不存在');
        const targetFile = path.join(snapDir, `snap-${cleanId}.json`);
        const snap = safeReadJson(targetFile)?.parsed;
        if (!snap || !isPlainObject(snap.config)) {
            if (!fs.existsSync(snapDir))
                throw new Error('快照目录不存在');
            throw new Error('未找到指定配置快照或快照已损坏');
        }
        // 回滚前先保留当前状态保护快照
        const { damagedConfigBackup } = protectCurrent(configPath, 'before_restore', true);
        publish([{ target: 'config', text: JSON.stringify(snap.config, null, 2) + '\n' }]);
        return {
            ok: true,
            id: cleanId,
            ...(damagedConfigBackup ? { damagedConfigBackup } : {}),
            config: cloneJson(snap.config),
            summary: extractConfigSummary(snap.config),
        };
    }
    function exportMigrationBundle({ configPath = defaultConfigPath, includeSecrets = false, includeRoles = true, includeSlang = true, } = {}, request) {
        const read = () => readBundle(configPath, includeSecrets, includeRoles, includeSlang);
        const root = absDataDir || (configPath && path.dirname(path.resolve(configPath)));
        return readMigration(root, configPath, read, request);
    }
    function readBundle(configPath, includeSecrets, includeRoles, includeSlang) {
        const rawCfg = exportableConfig(configPath);
        const strippedFields = [];
        const sanitizedConfig = sanitizeConfigTree(cloneJson(rawCfg), {
            includeSecrets: Boolean(includeSecrets),
            strippedFields,
        });
        const bundle = {
            format: MIGRATION_BUNDLE_FORMAT,
            exportedAt: Date.now(),
            appVersion: String(typeof getAppVersion === 'function' ? getAppVersion() : '').trim(),
            includeSecrets: Boolean(includeSecrets),
            strippedFields,
            config: sanitizedConfig,
        };
        if (includeRoles && absDataDir) {
            const roles = exportRoles(absDataDir);
            bundle.roles = roles;
            const warnings = legacyRoleWarnings(roles);
            if (warnings.length)
                bundle.legacyRoleWarnings = warnings;
        }
        if (includeSlang && absDataDir) {
            const file = path.join(absDataDir, 'slang.json');
            try {
                const value = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
                if (!isPlainObject(value) && !Array.isArray(value))
                    throw Error('黑话文件格式无效');
                bundle.slang = value;
            }
            catch (error) {
                if (error.code !== 'ENOENT')
                    throw error;
            }
        }
        if (Buffer.byteLength(JSON.stringify(bundle)) > maxOfflineBundleBytes)
            throw Error('迁移包超过 128 MiB，请取消勾选角色卡并另行备份角色目录');
        return bundle;
    }
    return { restoreSnapshot, exportMigrationBundle, protectCurrent };
}
/**
 * 创建配置自动快照与换机迁移包管理器。
 */
export function createConfigSnapshotManager(options = {}, request) {
    const store = createSnapshotStore(options, request);
    const snapshotRestore = createSnapshotRestore(store);
    const { defaultConfigPath, absDataDir, captureBeforeWrite, snapDir, listSnapshots } = store;
    const { restoreSnapshot, exportMigrationBundle, protectCurrent } = snapshotRestore;
    // Cache only the preflight of a single HTTP import until its first successful
    // BEGIN. Read and merge the current configuration exclusively under the lock.
    const waitingPlans = new WeakMap();
    function importMigrationBundle(bundle, { configPath = defaultConfigPath, applyConfig = true, applyRoles = true, applySlang = true, mergeSecretsFromCurrent = true, recoverDamagedConfig = false, } = {}, request) {
        const plan = (request && waitingPlans.get(request))
            ?? planImport(bundle, absDataDir, { applyConfig, applyRoles, applySlang });
        if (request)
            waitingPlans.set(request, plan);
        const { pending, roleCount, hasSlang, config } = plan;
        const root = absDataDir || (configPath && path.dirname(path.resolve(configPath)));
        if (!root)
            throw Error('未指定迁移目录');
        const result = {
            ok: true,
            appliedConfig: false,
            appliedRoles: roleCount,
            appliedSlang: hasSlang,
            backupId: '',
            retainedFields: 0,
        };
        commitMigration(root, configPath, () => {
            if (request)
                waitingPlans.delete(request);
            if (!applyConfig)
                return pending;
            if (!configPath)
                throw Error('未指定配置路径');
            const backup = protectCurrent(configPath, 'before_import', recoverDamagedConfig === true);
            result.backupId = backup.backupId;
            if (backup.damagedConfigBackup)
                result.damagedConfigBackup = backup.damagedConfigBackup;
            const nextCfg = mergeSecretsFromCurrent
                ? mergeEmptyProtectedFields(cloneJson(config), backup.current, result)
                : cloneJson(config);
            pending.push({ target: 'config', text: JSON.stringify(nextCfg, null, 2) + '\n' });
            result.summary = extractConfigSummary(nextCfg);
            result.appliedConfig = true;
            return pending;
        }, request);
        return result;
    }
    const manager = {
        snapDir,
        captureBeforeWrite,
        listSnapshots,
        restoreSnapshot,
        exportMigrationBundle,
        importMigrationBundle,
    };
    // Route adapters need the actual target, but public JSON must not expose local paths.
    return Object.defineProperty(manager, 'configPath', { value: defaultConfigPath });
}
