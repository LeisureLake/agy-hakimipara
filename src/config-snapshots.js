import { MIGRATION_BUNDLE_FORMAT, planImport } from './v5/migration-plan.js';
import { fallbackChannel } from './runtime-error-telemetry.js';
import { commitMigration, migrationTransaction, maxOfflineBundleBytes, exportRoles, recoverMigration, readMigration, } from './v5/migration-files.js';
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
function atomicWriteTextLocal(filePath, content) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = filePath + '.' + crypto.randomUUID() + '.tmp';
    try {
        fs.writeFileSync(tmp, content, { flag: 'wx', mode: 0o600, flush: true });
        fs.renameSync(tmp, filePath);
    }
    finally {
        fs.rmSync(tmp, { force: true });
    }
}
function safeReadJson(filePath) {
    try {
        if (!fs.existsSync(filePath))
            return null;
        const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
        const parsed = JSON.parse(raw);
        return isPlainObject(parsed) ? { raw, parsed } : null;
    }
    catch {
        return null;
    }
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
function sanitizeConfigTree(node, { includeSecrets = false, prefix = '', strippedFields = [] } = {}) {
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
        if (MACHINE_PATH_KEY_RE.test(k) && typeof v === 'string' && v.trim()) {
            out[k] = '';
            strippedFields.push(fieldPath);
            continue;
        }
        if (!includeSecrets && SECRET_KEY_RE.test(k) && typeof v === 'string' && v.trim()) {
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
function createSnapshotStore({ dataDir = '', stateDir = '', maxSnapshots = 5, getAppVersion = () => '', log = () => { }, } = {}) {
    const absDataDir = dataDir ? path.resolve(dataDir) : '';
    const absStateDir = stateDir ? path.resolve(stateDir) : absDataDir ? path.join(absDataDir, 'state') : '';
    const snapDir = absStateDir ? path.join(absStateDir, 'config-snapshots') : '';
    const cap = Math.min(20, Math.max(1, Math.round(Number(maxSnapshots) || 5)));
    const defaultConfigPath = absDataDir ? path.join(absDataDir, 'config.json') : '';
    recoverMigration(absDataDir);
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
        if (!snapDir || !fs.existsSync(snapDir))
            return [];
        return fs
            .readdirSync(snapDir)
            .filter((n) => /^snap-\d+-[a-z0-9]+\.json$/i.test(n))
            .sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
    }
    function pruneOldSnapshots() {
        const files = readSnapshotFilesSorted();
        for (const oldName of files.slice(cap)) {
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
            if (!ensureSnapDir() || !configPath || !fs.existsSync(configPath))
                return null;
            const cur = safeReadJson(configPath);
            if (!cur)
                return null;
            const curHash = hashText(cur.raw);
            const existingFiles = readSnapshotFilesSorted();
            if (existingFiles.length > 0) {
                const latest = safeReadJson(path.join(snapDir, existingFiles[0]));
                // A matching source hash alone does not prove the snapshot is still restorable.
                if (latest?.parsed.hash === curHash &&
                    existingFiles[0] === 'snap-' + latest.parsed.id + '.json' &&
                    JSON.stringify(latest.parsed.config) === JSON.stringify(cur.parsed)) {
                    return { skipped: true, id: String(latest.parsed.id), hash: curHash };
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
            atomicWriteTextLocal(path.join(snapDir, fileName), serialized);
            pruneOldSnapshots();
            return {
                id,
                createdAt: now,
                reason: record.reason,
                hash: curHash,
                bytes: Buffer.byteLength(serialized, 'utf8'),
            };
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
    function listSnapshots() {
        if (!snapDir || !fs.existsSync(snapDir))
            return [];
        const out = [];
        for (const fileName of readSnapshotFilesSorted()) {
            const fp = path.join(snapDir, fileName);
            try {
                const st = fs.statSync(fp);
                const snap = safeReadJson(fp)?.parsed;
                if (!snap || !snap.id || !isPlainObject(snap.config))
                    continue;
                out.push({
                    id: String(snap.id),
                    createdAt: Number(snap.createdAt) || st.mtimeMs,
                    reason: String(snap.reason || 'auto'),
                    bytes: st.size,
                    summary: snap.summary || extractConfigSummary(snap.config),
                });
            }
            catch (cause) {
                fallbackChannel.publish('config-snapshots:lookup:listSnapshots.statSync', cause);
            }
        }
        return out;
    }
    return { defaultConfigPath, snapDir, captureBeforeWrite, absDataDir, getAppVersion, listSnapshots };
}
function createSnapshotRestore({ defaultConfigPath, snapDir, captureBeforeWrite, absDataDir, getAppVersion, }) {
    function protectCurrent(configPath, reason) {
        if (!fs.existsSync(configPath))
            return '';
        const backup = captureBeforeWrite(configPath, reason);
        if (!backup?.id)
            throw Error('当前配置快照保存失败，已停止写入，请检查配置文件和快照目录');
        return backup.id;
    }
    function restoreSnapshot(id, configPath = defaultConfigPath) {
        if (!configPath)
            throw Error('未指定配置路径');
        const root = absDataDir || path.dirname(path.resolve(configPath));
        return migrationTransaction(root, configPath, publish => restoreLocked(id, configPath, publish));
    }
    function restoreLocked(id, configPath, publish) {
        const cleanId = String(id || '').trim();
        if (!/^\d+-[a-z0-9]+$/i.test(cleanId)) {
            throw new Error('快照 ID 格式无效');
        }
        if (!snapDir || !fs.existsSync(snapDir)) {
            throw new Error('快照目录不存在');
        }
        const targetFile = path.join(snapDir, `snap-${cleanId}.json`);
        const snap = safeReadJson(targetFile)?.parsed;
        if (!snap || !isPlainObject(snap.config)) {
            throw new Error('未找到指定配置快照或快照已损坏');
        }
        // 回滚前先保留当前状态保护快照
        protectCurrent(configPath, 'before_restore');
        publish([{ target: 'config', text: JSON.stringify(snap.config, null, 2) + '\n' }]);
        return {
            ok: true,
            id: cleanId,
            config: cloneJson(snap.config),
            summary: extractConfigSummary(snap.config),
        };
    }
    function exportMigrationBundle({ configPath = defaultConfigPath, includeSecrets = false, includeRoles = true, includeSlang = true, } = {}) {
        const read = () => readBundle(configPath, includeSecrets, includeRoles, includeSlang);
        const root = absDataDir || (configPath && path.dirname(path.resolve(configPath)));
        return readMigration(root, configPath, read);
    }
    function readBundle(configPath, includeSecrets, includeRoles, includeSlang) {
        const cur = safeReadJson(configPath);
        if (!cur && fs.existsSync(configPath))
            throw Error('现有配置不可读取，导出已停止');
        const rawCfg = cur?.parsed || {};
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
            // 4.9.10 filters names on import and applies a byte limit on re-export.
            const incompatible = Object.entries(roles).filter(([name, text]) => !/^[a-zA-Z0-9_\u4e00-\u9fa5 .\-()（）]{1,80}\.md$/.test(name) ||
                name.includes('..') ||
                Buffer.byteLength(text) > 512 * 1024);
            if (incompatible.length)
                bundle.legacyRoleWarnings = incompatible.map(([name]) => name);
        }
        if (includeSlang && absDataDir) {
            const file = path.join(absDataDir, 'slang.json');
            if (fs.existsSync(file)) {
                const value = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
                if (!isPlainObject(value) && !Array.isArray(value))
                    throw Error('黑话文件格式无效');
                bundle.slang = value;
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
export function createConfigSnapshotManager(options = {}) {
    const store = createSnapshotStore(options);
    const snapshotRestore = createSnapshotRestore(store);
    const { defaultConfigPath, absDataDir, captureBeforeWrite, snapDir, listSnapshots } = store;
    const { restoreSnapshot, exportMigrationBundle, protectCurrent } = snapshotRestore;
    function importMigrationBundle(bundle, { configPath = defaultConfigPath, applyConfig = true, applyRoles = true, applySlang = true, mergeSecretsFromCurrent = true, } = {}) {
        const { pending, roleCount, hasSlang, config } = planImport(bundle, absDataDir, { applyConfig, applyRoles, applySlang });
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
            if (!applyConfig)
                return pending;
            if (!configPath)
                throw Error('未指定配置路径');
            const cur = safeReadJson(configPath);
            if (!cur && fs.existsSync(configPath))
                throw Error('现有配置不可读取，导入已停止');
            const nextCfg = mergeSecretsFromCurrent
                ? mergeEmptyProtectedFields(cloneJson(config), cur?.parsed || {}, result)
                : cloneJson(config);
            result.backupId = protectCurrent(configPath, 'before_import');
            pending.push({ target: 'config', text: JSON.stringify(nextCfg, null, 2) + '\n' });
            result.summary = extractConfigSummary(nextCfg);
            result.appliedConfig = true;
            return pending;
        });
        return result;
    }
    return {
        snapDir,
        captureBeforeWrite,
        listSnapshots,
        restoreSnapshot,
        exportMigrationBundle,
        importMigrationBundle,
    };
}
