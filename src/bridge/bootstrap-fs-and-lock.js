function errorCode(value) {
    return isRow(value) ? String(value.code ?? '') : '';
}
import { publishAtomicText } from '../v5/atomic-json-writer.js';
import { allowsBackground } from '../v5/lite-runtime-mode.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import { createLogQueues } from './v5-capped-log.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolveAgyBinary, validateSafeAgyBinaryPath } from '../agy-client.js';
import { hardenDir, isHardened, manualDirCommand } from '../state-acl.mjs';
import { truncateText } from '../md-to-plain.js';
import { makePlatformKey } from '../platform-key.js';
export const MODE_INPUT_ALIASES = Object.freeze({
    chat: 'chat',
    reserved: 'reserved',
    reserved2: 'reserved2',
    simulation: 'reserved2',
    'closed-agent': 'closed-agent',
});
export const VALID_MODES = Object.freeze([...new Set(Object.values(MODE_INPUT_ALIASES))]);
export function normalizeModeInput(value) {
    if (typeof value !== 'string')
        return null;
    const key = value.trim();
    return Object.prototype.hasOwnProperty.call(MODE_INPUT_ALIASES, key) ? MODE_INPUT_ALIASES[key] : null;
}
export function settingFromDshNamespace(ns, key) {
    if (!ns || typeof ns !== 'object')
        return undefined;
    for (const layer of [ns.user, ns.value]) {
        if (!layer || typeof layer !== 'object' || Array.isArray(layer))
            continue;
        if (Object.prototype.hasOwnProperty.call(layer, key) && layer[key] !== undefined)
            return layer[key];
    }
    return undefined;
}
export function readJsonSafe(file, fallback, required = false) {
    try {
        let text = fs.readFileSync(file, 'utf8');
        if (text.charCodeAt(0) === 0xfeff)
            text = text.slice(1);
        return JSON.parse(text);
    }
    catch (error) {
        if (required)
            throw new Error(`配置文件读取/解析失败：${file}（${error instanceof Error ? error.message : error}）`, { cause: error });
        return fallback;
    }
}
export function readConfigObject(file) {
    const parsed = readJsonSafe(file, null, true);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        const kind = parsed === null ? 'null' : Array.isArray(parsed) ? '数组' : typeof parsed;
        throw new Error(`config.json 顶层不是对象（实际是 ${kind}），已拒绝改写以免覆盖整份配置：${file}`);
    }
    return parsed;
}
export function renameWithRetry(from, to, attempts = 4) {
    let lastError;
    for (let i = 0; i < attempts; i += 1) {
        try {
            fs.renameSync(from, to);
            return;
        }
        catch (error) {
            lastError = error;
            if (i + 1 >= attempts || !['EPERM', 'EBUSY', 'EACCES'].includes(String(errorCode(error))))
                throw error;
            try {
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40 * (i + 1));
            }
            catch (cause) {
                fallbackChannel.publish('bridge.bootstrap-fs-and-lock:fallback:renameWithRetry.wait', cause);
            }
        }
    }
    throw lastError;
}
export function writeFileSyncWithRetry(file, content, attempts = 3) {
    let lastError;
    for (let i = 0; i < attempts; i += 1) {
        try {
            fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o600 });
            return;
        }
        catch (error) {
            lastError = error;
            if (i + 1 >= attempts || !['EPERM', 'EBUSY', 'EACCES'].includes(String(errorCode(error))))
                throw error;
            try {
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 35 * (i + 1));
            }
            catch (cause) {
                fallbackChannel.publish('bridge.bootstrap-fs-and-lock:fallback:writeFileSyncWithRetry.wait', cause);
            }
        }
    }
    throw lastError;
}
export function atomicWriteText(file, text, { allowInPlace = true } = {}) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const content = String(text ?? '');
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
        fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
        try {
            renameWithRetry(tmp, file);
        }
        catch (error) {
            if (!allowInPlace || !['EPERM', 'EBUSY', 'EACCES'].includes(errorCode(error)))
                throw error;
            writeFileSyncWithRetry(file, content);
        }
    }
    finally {
        try {
            if (fs.existsSync(tmp))
                fs.unlinkSync(tmp);
        }
        catch (cause) {
            fallbackChannel.publish('bridge.bootstrap-fs-and-lock:cleanup:atomicWriteText.unlinkSync', cause);
        }
    }
}
let _configSnapshotTargetPath = '';
let _configSnapshotHook = null;
/**
 * 注册指定 config.json 绝对路径的自动快照钩子（仅精确匹配该路径才触发，绝不误扫临时测试目录）。
 */
export function registerConfigSnapshotHook(configPath, hookFn) {
    _configSnapshotTargetPath = configPath ? path.resolve(configPath) : '';
    _configSnapshotHook = typeof hookFn === 'function' ? hookFn : null;
}
function snapshotBeforeWrite(file, ordered = false) {
    if (_configSnapshotHook && _configSnapshotTargetPath && file) {
        try {
            const target = path.resolve(file);
            const match = process.platform === 'win32' ? target.toLowerCase() === _configSnapshotTargetPath.toLowerCase() : target === _configSnapshotTargetPath;
            if (match && ordered && _configSnapshotHook.async)
                return _configSnapshotHook.async(target, 'auto_save');
            if (match)
                _configSnapshotHook(target, 'auto_save');
        }
        catch (cause) {
            fallbackChannel.publish('bridge.bootstrap-fs-and-lock:fallback:atomicWriteJson.toLowerCase', cause);
        }
    }
}
// A legacy synchronous writer cannot wait on a Promise without blocking the event loop.
const publishing = new Set();
function writablePath(file) {
    const key = process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);
    if (publishing.has(key))
        throw Object.assign(new Error('文件正在提交，请重新读取后重试'), { code: 'EBUSY' });
    return key;
}
export function atomicWriteJson(file, obj, options) {
    writablePath(file);
    snapshotBeforeWrite(file);
    atomicWriteText(file, JSON.stringify(obj, null, 2) + '\n', options);
}
// Use only within an ordered read/modify/write operation. Sync callers retain their original contract.
atomicWriteJson.async = async (file, obj, options = {}) => {
    const { allowInPlace = true, beforeCommit } = options;
    const key = writablePath(file);
    publishing.add(key);
    try {
        await snapshotBeforeWrite(file, true);
        await publishAtomicText(file, JSON.stringify(obj, null, 2) + '\n', undefined, undefined, { allowInPlace, ...(beforeCommit ? { beforeCommit } : {}) });
    }
    finally {
        publishing.delete(key);
    }
};
import { sanitizeRoleName, isRow } from './v5-bootstrap-inputs.js';
export { SILENT_MARKER, isSilentMarker, isSendToolName, isSuppressedSendToolArgs, isSuppressedSendToolResult, SPACE_SPLIT_HINT, DIRECTION_HINT, REASONING_EFFORT_OPTIONS, REASONING_EFFORT_DEFAULT, REASONING_EFFORT_NONE, AGY_DEFAULT_MODEL, AGY_DEFAULT_EFFORT, agyEffortOptions, normalizeReasoningEffort, escapeCqText, unquoteJsonString, sanitizeRoleName, normalizeOwnerQQ, normalizeAdminQQs, normalizeAccessMode, isQqAdminOrOwner, normalizeIdList, ignoredSender, DEFAULT_WECHAT_CONFIG, resolveBundledWechatBridge, normalizeWechatConfig, } from './v5-bootstrap-inputs.js';
export function localClock(atMs = Date.now()) {
    const d = new Date(atMs);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
export function boundedTimerDelay(value, fallback = 0, min = 0, max = 86400000) {
    const n = Number(value);
    return Math.min(max, Math.max(min, Math.round(Number.isFinite(n) ? n : fallback)));
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, boundedTimerDelay(ms)));
export const convKey = (kind, id, platform = '') => (platform ? makePlatformKey(platform, kind, id) : `${kind}:${id}`);
export function withTimeout(promise, ms, label) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`操作超时(${ms}ms)：${label}`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
export { parseIncomingMessageSegments, segmentsToText } from './v5-incoming-segments.js';
export function sanitizeMediaSummary(value, max = 60) {
    const s = String(value ?? '')
        .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
        .trim();
    return s ? truncateText(s, max) : '';
}
function setupBootstrap({ ROOT, CODE_ROOT, PLUGIN_VERSION, STATE_DIR, STATE_FILE, ROLE_STATE_FILE, ACTIVITY_LOG, BRIDGE_LOG, getRolesDir, canonicalV2Key, getOwnerRoleFallbackContext = null, redactSensitiveText, setStateDirHardened, getState, setState, }) {
    return {
        canonicalV2Key,
        PLUGIN_VERSION,
        CODE_ROOT,
        STATE_DIR,
        BRIDGE_LOG,
        ACTIVITY_LOG,
        redactSensitiveText,
        setStateDirHardened,
        ROLE_STATE_FILE,
        getRolesDir,
        getOwnerRoleFallbackContext,
        STATE_FILE,
        setState,
        getState,
        ROOT,
    };
}
function createOverrideNames({ canonicalV2Key }) {
    const BUILTIN_HAKIMI_SENTINEL = '__builtin_hakimi__';
    function normalizeRoleOverrideKey(rawKey) {
        const s = String(rawKey ?? '').trim();
        if (!s)
            return null;
        if (/^desktop:pet$/i.test(s))
            return 'desktop:pet';
        return canonicalV2Key(s);
    }
    function sanitizeOverrideRoleValue(rawVal, canonKey = '') {
        const v = String(rawVal ?? '').trim();
        if (canonKey === 'desktop:pet' && (v === BUILTIN_HAKIMI_SENTINEL || v === 'builtin:hakimi')) {
            return BUILTIN_HAKIMI_SENTINEL;
        }
        return sanitizeRoleName(v);
    }
    return { normalizeRoleOverrideKey, sanitizeOverrideRoleValue, BUILTIN_HAKIMI_SENTINEL };
}
function createAssets({ PLUGIN_VERSION, CODE_ROOT }) {
    let cachedConsoleAssetVer = null;
    let cachedConsoleAssetVerAt = 0;
    function getConsoleAssetVer() {
        const now = Date.now();
        if (cachedConsoleAssetVer && now - cachedConsoleAssetVerAt < 2000) {
            return cachedConsoleAssetVer;
        }
        try {
            const h = crypto.createHash('sha256');
            h.update(PLUGIN_VERSION);
            const statTag = (p) => {
                try {
                    const st = fs.statSync(p);
                    h.update(`${p}:${st.size}:${Math.trunc(st.mtimeMs)};`);
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.bootstrap-fs-and-lock:write:statTag.update', cause);
                }
            };
            statTag(path.join(CODE_ROOT, 'public', 'console.html'));
            for (const sub of ['styles', 'views']) {
                const dir = path.join(CODE_ROOT, 'public', sub);
                if (fs.existsSync(dir)) {
                    for (const name of fs.readdirSync(dir).sort()) {
                        if (/\.(css|js)$/i.test(name))
                            statTag(path.join(dir, name));
                    }
                }
            }
            cachedConsoleAssetVer = `${PLUGIN_VERSION}-${h.digest('hex').slice(0, 8)}`;
        }
        catch {
            cachedConsoleAssetVer = PLUGIN_VERSION;
        }
        cachedConsoleAssetVerAt = now;
        return cachedConsoleAssetVer;
    }
    return { getConsoleAssetVer };
}
function createBridgeLogs({ STATE_DIR, BRIDGE_LOG, ACTIVITY_LOG, redactSensitiveText, }) {
    // Legacy direct writers require the rotated file to exist on return.
    // The bridge injects createQueuedLogger instead, including for tool calls.
    function createCappedLogger(file, maxLines) {
        let lines = -1;
        return function append(text) {
            try {
                fs.mkdirSync(STATE_DIR, { recursive: true });
                if (lines < 0) {
                    try {
                        lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length;
                    }
                    catch {
                        lines = 0;
                    }
                }
                fs.appendFileSync(file, text, 'utf8');
                lines += 1;
                if (lines > maxLines) {
                    try {
                        fs.renameSync(file, `${file}.1`);
                    }
                    catch {
                        fs.writeFileSync(file, '', 'utf8');
                    }
                    lines = 0;
                }
            }
            catch (cause) {
                fallbackChannel.publish('bridge.bootstrap-fs-and-lock:write:append.mkdirSync', cause);
            }
        };
    }
    const LOG_LINE_MAX = 1000;
    const { open, flushLogs, logQueueStats } = createLogQueues();
    const createQueuedLogger = (file, maxLines) => open(file, maxLines).enqueue;
    const appendBridgeLog = createQueuedLogger(BRIDGE_LOG, 2000);
    const activity = open(ACTIVITY_LOG, 500);
    const appendActivityLog = activity.enqueue;
    function log(...args) {
        let line;
        try {
            const body = args
                .map((a) => redactSensitiveText(typeof a === 'string' ? a : JSON.stringify(a)))
                .join(' ')
                .replace(/[\r\n]+/g, ' ');
            line = `${localClock()} [bridge] ${body.length > LOG_LINE_MAX ? `${body.slice(0, LOG_LINE_MAX)}…[截断]` : body}`;
        }
        catch {
            line = `${localClock()} [bridge] (日志参数无法序列化)`;
        }
        try {
            console.log(line);
        }
        catch (cause) {
            fallbackChannel.publish('bridge.bootstrap-fs-and-lock:fallback:log', cause);
        }
        appendBridgeLog(`${line}\n`);
    }
    function appendActivity(line) {
        appendActivityLog(`[${localClock()}] ${redactSensitiveText(String(line).replace(/[\r\n]+/g, ' '))}\n`);
    }
    function readActivityTail(n) {
        let raw = '';
        try {
            raw = fs.readFileSync(ACTIVITY_LOG, 'utf8');
        }
        catch (cause) {
            if (errorCode(cause) !== 'ENOENT')
                fallbackChannel.publish('bridge.logs:lookup:activity', cause);
        }
        return activity.visibleTail(raw, n);
    }
    async function readActivityTailAsync(n) {
        try {
            await activity.active;
            const raw = await fs.promises.readFile(ACTIVITY_LOG, 'utf8');
            return raw.split('\n').filter(Boolean).slice(-n).join('\n');
        }
        catch (cause) {
            if (errorCode(cause) !== 'ENOENT')
                fallbackChannel.publish('bridge.logs:lookup:activity', cause);
            return '';
        }
    }
    return { log, createCappedLogger, createQueuedLogger, appendActivity, readActivityTail, readActivityTailAsync, flushLogs, logQueueStats };
}
function createStateFiles({ STATE_DIR, setStateDirHardened }, { log }) {
    function loadOrCreateConsoleToken() {
        const tokenFile = path.join(STATE_DIR, 'console-token');
        try {
            const existing = fs.readFileSync(tokenFile, 'utf8').trim();
            if (existing)
                return existing;
        }
        catch (cause) {
            fallbackChannel.publish('bridge.bootstrap-fs-and-lock:lookup:loadOrCreateConsoleToken.readFileSync', cause);
        }
        const token = crypto.randomBytes(24).toString('hex');
        atomicWriteText(tokenFile, token);
        return token;
    }
    function loadOrCreateDesktopOwnerToken() {
        const tokenFile = path.join(STATE_DIR, 'desktop-owner-token');
        try {
            const existing = fs.readFileSync(tokenFile, 'utf8').trim();
            if (/^[A-Za-z0-9_-]{24,128}$/.test(existing))
                return existing;
        }
        catch (cause) {
            fallbackChannel.publish('bridge.bootstrap-fs-and-lock:lookup:loadOrCreateDesktopOwnerToken.readFileSync', cause);
        }
        const token = crypto.randomBytes(24).toString('hex');
        atomicWriteText(tokenFile, token);
        return token;
    }
    function hardenStateDirAcl() {
        if (process.platform === 'win32' && isHardened(STATE_DIR)) {
            setStateDirHardened(true);
            return;
        }
        const result = hardenDir(STATE_DIR);
        if (result.ok) {
            setStateDirHardened(true);
            return;
        }
        setStateDirHardened(false);
        if (process.platform !== 'win32') {
            log(`⚠️ 收紧 state/ 权限失败（chmod 700）：${result.detail}`);
            return;
        }
        log('⚠️ 未能收紧 state/ 目录权限：本机任何已登录用户都可能读到控制台令牌与 QQ 聊天记录。');
        log(`   原因：${String(result.detail).slice(0, 300)}`);
        log('   改 ACL 需要管理员权限。请用**管理员身份**打开终端后执行下面这几条命令（或在控制台「访问与安全」页点按钮）：');
        log(`   ${manualDirCommand(STATE_DIR)}`);
    }
    function safeResolveAgyBinary(configuredPath) {
        const raw = String(configuredPath ?? '').trim();
        if (raw) {
            const chk = validateSafeAgyBinaryPath(raw);
            if (!chk.ok) {
                log(`[security] 已拒绝非官方 binaryPath 配置 (${raw})：${chk.error}`);
                return typeof resolveAgyBinary === 'function' ? resolveAgyBinary('') : '';
            }
        }
        if (typeof resolveAgyBinary === 'function')
            return resolveAgyBinary(raw);
        return raw;
    }
    return { loadOrCreateConsoleToken, loadOrCreateDesktopOwnerToken, hardenStateDirAcl, safeResolveAgyBinary };
}
function parseRoleIntent(value) {
    if (!isRow(value))
        throw Error('人格恢复记录无效');
    const { from, to, active, keys } = value;
    const valid = (v) => typeof v === 'string' && !!v && sanitizeRoleName(v) === v;
    if (!valid(from) || !(to === null || valid(to)) || typeof active !== 'boolean' ||
        !Array.isArray(keys) || !keys.every(k => typeof k === 'string' && k !== '__proto__')) {
        throw Error('人格恢复记录无效');
    }
    return { from, to, active, keys };
}
function createRoleStorage({ ROLE_STATE_FILE, getRolesDir }, { normalizeRoleOverrideKey, sanitizeOverrideRoleValue, }) {
    let roleStateCache = null;
    let roleStateCacheSig = '';
    // A failed second write leaves the disk intent authoritative for recovery.
    // During this process, expose only references matching the file operation.
    let pendingWrite = false;
    let recoveryView = null;
    function normalizeOverrides(value) {
        const overrides = {};
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            for (const [k, v] of Object.entries(value)) {
                const ck = normalizeRoleOverrideKey(k);
                const rn = ck ? sanitizeOverrideRoleValue(v, ck) : '';
                if (ck && rn)
                    overrides[ck] = rn;
            }
        }
        return overrides;
    }
    function readRoleState() {
        if (recoveryView)
            return { ...recoveryView, overrides: { ...recoveryView.overrides } };
        let sig = 'missing';
        try {
            const st = fs.statSync(ROLE_STATE_FILE);
            sig = `${Math.round(st.mtimeMs)}:${st.size}`;
        }
        catch {
            sig = 'missing';
        }
        if (roleStateCache && roleStateCacheSig === sig) {
            return { ...roleStateCache, overrides: { ...roleStateCache.overrides } };
        }
        const fallbackRole = fs.existsSync(path.join(getRolesDir(), '双子星猫.md')) ? '双子星猫' : null;
        const raw = readJsonSafe(ROLE_STATE_FILE, { role: fallbackRole, mode: 'active', overrides: {} });
        const overrides = normalizeOverrides(raw?.overrides);
        const parsed = {
            role: raw?.role ? sanitizeRoleName(raw.role) || null : null,
            mode: raw?.mode === 'silent' ? 'silent' : 'active',
            overrides,
        };
        roleStateCache = parsed;
        roleStateCacheSig = sig;
        return { ...parsed, overrides: { ...parsed.overrides } };
    }
    function writeRoleState(role, mode, overrides, pendingRoleChange) {
        if (recoveryView)
            throw Error('人格状态尚待恢复，请重启后重试');
        const prev = overrides === undefined ? readRoleState().overrides : overrides;
        const cleanOverrides = normalizeOverrides(prev);
        const payload = {
            role: role ?? null,
            mode: mode ?? 'active',
            overrides: cleanOverrides,
        };
        // Never truncate the previous state if the atomic replace is denied.
        try {
            atomicWriteJson(ROLE_STATE_FILE, { ...payload, pendingRoleChange }, { allowInPlace: false });
        }
        catch (error) {
            if (pendingWrite)
                recoveryView = payload;
            throw error;
        }
        pendingWrite = Boolean(pendingRoleChange);
        roleStateCache = { ...payload, overrides: { ...cleanOverrides } };
        try {
            const st = fs.statSync(ROLE_STATE_FILE);
            roleStateCacheSig = `${Math.round(st.mtimeMs)}:${st.size}`;
        }
        catch {
            roleStateCacheSig = '';
        }
    }
    async function readRoleIntent() {
        let text;
        try {
            text = await fs.promises.readFile(ROLE_STATE_FILE, 'utf8');
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return;
            throw error;
        }
        if (!text.includes('"pendingRoleChange"'))
            return;
        const raw = JSON.parse(text);
        if (!isRow(raw) || !raw.pendingRoleChange)
            return;
        if (!isRow(raw.overrides) || Array.isArray(raw.overrides))
            throw Error('人格覆盖状态无效');
        return { intent: parseRoleIntent(raw.pendingRoleChange), current: raw, overrides: raw.overrides, text };
    }
    async function recoverRoleChange() {
        const record = await readRoleIntent();
        if (!record)
            return;
        const { intent, current, overrides, text } = record;
        const exists = async (name) => {
            try {
                const stat = await fs.promises.lstat(path.join(getRolesDir(), name + '.md'));
                if (!stat.isFile())
                    throw Error('人格恢复目标类型异常');
                return true;
            }
            catch (error) {
                if (error.code === 'ENOENT')
                    return false;
                throw error;
            }
        };
        const original = await exists(intent.from);
        if (intent.to && original === await exists(intent.to))
            throw Error('人格恢复文件冲突，请检查原名及目标文件');
        if (intent.active && current.role !== intent.to)
            throw Error('人格恢复状态冲突');
        for (const key of intent.keys) {
            if ((overrides[key] ?? null) !== intent.to)
                throw Error('人格覆盖状态冲突');
            if (original)
                overrides[key] = intent.from;
        }
        if (original && intent.active)
            current.role = intent.from;
        delete current.pendingRoleChange;
        await atomicWriteJson.async(ROLE_STATE_FILE, current, {
            allowInPlace: false,
            async beforeCommit() {
                if (await fs.promises.readFile(ROLE_STATE_FILE, 'utf8') !== text)
                    throw Error('人格恢复期间状态已更新');
            },
        });
        roleStateCache = null;
        recoveryView = null;
        pendingWrite = false;
    }
    return { readRoleState, writeRoleState, recoverRoleChange };
}
function createRoleResolver({ getRolesDir, getOwnerRoleFallbackContext }, { normalizeRoleOverrideKey, BUILTIN_HAKIMI_SENTINEL, }, { readRoleState, writeRoleState }) {
    function resolveExistingRoleCardName(rawName, rolesDir) {
        const safeOv = sanitizeRoleName(rawName);
        if (safeOv && !safeOv.includes('..') && fs.existsSync(path.join(rolesDir, safeOv + '.md'))) {
            return safeOv;
        }
        return '';
    }
    function resolveSessionRole(key) {
        const rs = readRoleState();
        const ck = key ? normalizeRoleOverrideKey(key) : '';
        const rolesDir = getRolesDir();
        const ov = ck ? rs.overrides?.[ck] : '';
        if (ov === BUILTIN_HAKIMI_SENTINEL)
            return null;
        if (ov) {
            const validOv = resolveExistingRoleCardName(ov, rolesDir);
            if (validOv)
                return validOv;
        }
        // 桌宠在未单独指定 desktop:pet 覆盖且开启“自动对齐主人私聊角色卡”时，优先继承主人 QQ / 微信私聊独立角色卡，消除默认回退哈基米导致的跨端精分串台
        if (ck === 'desktop:pet' && typeof getOwnerRoleFallbackContext === 'function') {
            const fb = getOwnerRoleFallbackContext();
            if (fb && fb.syncMemoryWithChat !== false && fb.followOwnerPrivateRole !== false) {
                const ownerCandidates = [
                    fb.ownerQq ? `qq:private:${fb.ownerQq}` : '',
                    fb.ownerQq ? `private:${fb.ownerQq}` : '',
                    fb.ownerWechatId ? `wechat:private:${fb.ownerWechatId}` : '',
                ].filter(Boolean);
                for (const ownerKey of ownerCandidates) {
                    if (typeof fb.isMaskTarget === 'function' && fb.isMaskTarget(ownerKey))
                        continue;
                    const ownerOv = rs.overrides?.[ownerKey];
                    if (!ownerOv)
                        continue;
                    const validOwnerRole = resolveExistingRoleCardName(ownerOv, rolesDir);
                    if (validOwnerRole)
                        return validOwnerRole;
                }
            }
        }
        return rs.role ?? null;
    }
    function setSessionRoleOverride(key, rawRoleName) {
        const ck = normalizeRoleOverrideKey(key);
        if (!ck)
            throw new Error('无效会话 key');
        const rs = readRoleState();
        const nextOverrides = { ...(rs.overrides || {}) };
        const rawStr = String(rawRoleName ?? '').trim();
        if (!rawStr || rawStr === '__default__' || rawStr === 'default') {
            delete nextOverrides[ck];
            writeRoleState(rs.role, rs.mode, nextOverrides);
            return { key: ck, role: null, effectiveRole: resolveSessionRole(ck), overrides: nextOverrides };
        }
        if (ck === 'desktop:pet' && (rawStr === BUILTIN_HAKIMI_SENTINEL || rawStr === 'builtin:hakimi')) {
            nextOverrides[ck] = BUILTIN_HAKIMI_SENTINEL;
            writeRoleState(rs.role, rs.mode, nextOverrides);
            return { key: ck, role: BUILTIN_HAKIMI_SENTINEL, effectiveRole: null, overrides: nextOverrides };
        }
        const cleanName = sanitizeRoleName(rawStr);
        const rolesDir = getRolesDir();
        if (!cleanName || !fs.existsSync(path.join(rolesDir, cleanName + '.md'))) {
            throw new Error(`角色卡「${rawStr}」不存在`);
        }
        nextOverrides[ck] = cleanName;
        writeRoleState(rs.role, rs.mode, nextOverrides);
        return { key: ck, role: cleanName, effectiveRole: cleanName, overrides: nextOverrides };
    }
    return { resolveSessionRole, setSessionRoleOverride };
}
function createRuntimeState({ STATE_FILE, setState, getState }, { log }) {
    let stateWritable = true;
    function loadState() {
        let raw;
        try {
            raw = fs.readFileSync(STATE_FILE, 'utf8');
        }
        catch (error) {
            setState({ sessions: {}, sessionPolicies: {} });
            if (errorCode(error) !== 'ENOENT') {
                stateWritable = false;
                log(`⚠️ sessions.json 读取失败，已降级为「只读不写」（不会覆盖原文件）：${error instanceof Error ? error.message : error}`);
            }
            return;
        }
        let loaded = null;
        if (raw.trim() !== '') {
            try {
                const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
                loaded = JSON.parse(text);
            }
            catch (error) {
                setState({ sessions: {}, sessionPolicies: {} });
                stateWritable = false;
                log(`⚠️ sessions.json 内容损坏，已降级为「只读不写」（不会覆盖原文件，请先备份再修复）：${error instanceof Error ? error.message : error}`);
                return;
            }
        }
        const nextState = loaded && loaded.sessions && typeof loaded.sessions === 'object' ? loaded : { sessions: {}, sessionPolicies: {} };
        if (!nextState.sessionPolicies || typeof nextState.sessionPolicies !== 'object' || Array.isArray(nextState.sessionPolicies)) {
            nextState.sessionPolicies = {};
        }
        setState(nextState);
    }
    function saveState() {
        if (!stateWritable)
            return;
        atomicWriteJson(STATE_FILE, getState());
    }
    const getStateWritable = () => stateWritable;
    return { loadState, saveState, getStateWritable };
}
function createLock({ STATE_DIR, ROOT }) {
    const LOCK_FILE = path.join(STATE_DIR, 'bridge.lock');
    function consolePortInUse() {
        try {
            const cfg = readJsonSafe(path.join(ROOT, 'config.json'), {});
            const port = Number(cfg?.consolePort) || 3120;
            if (process.platform === 'win32') {
                const out = execFileSync('netstat', ['-ano', '-p', 'TCP'], {
                    encoding: 'utf8',
                    timeout: 5000,
                    windowsHide: true,
                    stdio: ['ignore', 'pipe', 'ignore'],
                });
                return new RegExp(`[:.]${port}\\s+\\S+\\s+LISTENING`, 'i').test(out);
            }
            const out = execFileSync('sh', ['-c', 'ss -ltn 2>/dev/null || netstat -ltn 2>/dev/null || true'], {
                encoding: 'utf8',
                timeout: 5000,
                stdio: ['ignore', 'pipe', 'ignore'],
            });
            return new RegExp(`[:.]${port}\\s`).test(out);
        }
        catch {
            return true;
        }
    }
    function acquireLock() {
        fs.mkdirSync(STATE_DIR, { recursive: true });
        const tryCreate = () => {
            try {
                fs.writeFileSync(LOCK_FILE, String(process.pid), { flag: 'wx', mode: 0o600 });
                return true;
            }
            catch (error) {
                if (errorCode(error) === 'EEXIST')
                    return false;
                throw error;
            }
        };
        if (tryCreate())
            return;
        let stale = false;
        try {
            const content = fs.readFileSync(LOCK_FILE, 'utf8').trim();
            if (!content) {
                stale = true;
            }
            else {
                const pid = Number(content);
                if (!Number.isInteger(pid) || pid <= 0) {
                    stale = true;
                }
                else {
                    try {
                        process.kill(pid, 0);
                        let lockFresh = false;
                        try {
                            const st = fs.statSync(LOCK_FILE);
                            // prettier-ignore
                            lockFresh = (Date.now() - Number(st.mtimeMs || 0)) < 10_000;
                        }
                        catch (cause) {
                            fallbackChannel.publish('bridge.bootstrap-fs-and-lock:lookup:acquireLock.statSync', cause);
                        }
                        if (!lockFresh && !consolePortInUse())
                            stale = true;
                    }
                    catch (error) {
                        if (errorCode(error) === 'ESRCH') {
                            stale = true;
                        }
                        else if (errorCode(error) === 'EPERM') {
                            if (consolePortInUse()) {
                                console.error(`[bridge] 控制台端口已被占用，判定已有实例在运行（锁文件 PID ${pid} 无权限探测）。`);
                                process.exit(2);
                            }
                            console.error(`[bridge] 锁文件 PID ${pid} 无权限探测（EPERM）且控制台端口空闲，按过期锁处理。`);
                            stale = true;
                        }
                        else {
                            console.error(`[bridge] 已有实例在运行（PID ${pid}，锁文件 ${LOCK_FILE}）。若确认其已死，删除该文件后重试。`);
                            process.exit(2);
                        }
                    }
                }
            }
        }
        catch (readError) {
            console.error(`[bridge] 无法读取锁文件 ${LOCK_FILE}：${readError instanceof Error ? readError.message : readError}`);
            process.exit(1);
        }
        if (stale) {
            console.error('[bridge] 检测到过期锁文件（PID 不存在或为空），删除后重试…');
            try {
                fs.unlinkSync(LOCK_FILE);
            }
            catch (cause) {
                fallbackChannel.publish('bridge.bootstrap-fs-and-lock:cleanup:acquireLock.unlinkSync', cause);
            }
            if (tryCreate())
                return;
        }
        console.error(`[bridge] 已有实例在运行（锁文件 ${LOCK_FILE}）。若确认其已死，删除该文件后重试。`);
        process.exit(2);
    }
    function releaseLock() {
        try {
            if (fs.existsSync(LOCK_FILE) && Number(fs.readFileSync(LOCK_FILE, 'utf8').trim()) === process.pid) {
                fs.unlinkSync(LOCK_FILE);
            }
        }
        catch (cause) {
            fallbackChannel.publish('bridge.bootstrap-fs-and-lock:cleanup:releaseLock.unlinkSync', cause);
        }
    }
    return { LOCK_FILE, consolePortInUse, acquireLock, releaseLock };
}
export function createBootstrapFsAndLockManager(options) {
    const input = setupBootstrap(options);
    const overrideNames = createOverrideNames(input);
    const assets = createAssets(input);
    const bridgeLogs = createBridgeLogs(input);
    const stateFiles = createStateFiles(input, bridgeLogs);
    const roleStorage = createRoleStorage(input, overrideNames);
    const roleResolver = createRoleResolver(input, overrideNames, roleStorage);
    const runtimeState = createRuntimeState(input, bridgeLogs);
    const lock = createLock(input);
    return {
        getConsoleAssetVer: assets.getConsoleAssetVer,
        createCappedLogger: bridgeLogs.createCappedLogger,
        createQueuedLogger: bridgeLogs.createQueuedLogger,
        flushLogs: bridgeLogs.flushLogs,
        logQueueStats: bridgeLogs.logQueueStats,
        readActivityTailAsync: bridgeLogs.readActivityTailAsync,
        log: bridgeLogs.log,
        appendActivity: bridgeLogs.appendActivity,
        readActivityTail: bridgeLogs.readActivityTail,
        loadOrCreateConsoleToken: stateFiles.loadOrCreateConsoleToken,
        loadOrCreateDesktopOwnerToken: stateFiles.loadOrCreateDesktopOwnerToken,
        hardenStateDirAcl: stateFiles.hardenStateDirAcl,
        safeResolveAgyBinary: stateFiles.safeResolveAgyBinary,
        recoverRoleChange: roleStorage.recoverRoleChange,
        readRoleState: roleStorage.readRoleState,
        writeRoleState: roleStorage.writeRoleState,
        resolveSessionRole: roleResolver.resolveSessionRole,
        setSessionRoleOverride: roleResolver.setSessionRoleOverride,
        loadState: runtimeState.loadState,
        saveState: runtimeState.saveState,
        getStateWritable: runtimeState.getStateWritable,
        LOCK_FILE: lock.LOCK_FILE,
        consolePortInUse: lock.consolePortInUse,
        acquireLock: lock.acquireLock,
        releaseLock: lock.releaseLock,
    };
}
/** Start the configured transport launchers without delaying bridge readiness. */
export function startBridgeTransportLaunchers({ cfg, bot, onebotLauncher, wechatLauncher, whaleWechatAdapter, log }) {
    if (cfg.onebotLauncher?.enabled && cfg.onebotLauncher?.executablePath) {
        onebotLauncher.start({ manual: false }).catch((err) => {
            log(`[onebot-launcher] 自动拉起协议端失败: ${err instanceof Error ? err.message : err}`);
        });
    }
    if (allowsBackground() && cfg.wechat?.enabled && cfg.wechat?.autoStart) {
        wechatLauncher.start({ manual: false }).catch((err) => {
            log(`[wechat] 自动拉起微信本地桥失败: ${err instanceof Error ? err.message : err}`);
        });
    }
    if (allowsBackground() && cfg.wechat?.whaleWebhook?.enabled && cfg.wechat?.whaleWebhook?.managedLauncher?.autoStart) {
        whaleWechatAdapter.launcher.start({ manual: false, consolePort: cfg.consolePort }).catch((err) => {
            log(`[whale-launcher] 自动托管拉起微信 4.x 外部桥失败: ${err instanceof Error ? err.message : err}`);
        });
    }
    if (cfg.onebot?.mode !== 'ws-reverse') {
        bot.connect().catch((error) => {
            log(`OneBot 首次正向连接未成功（将在后台自动重连，也可在控制台切换接入方式）: ${error instanceof Error ? error.message : error}`);
        });
    }
    else {
        log('正在等待 OneBot 机器人通过反向 WebSocket 连入...');
    }
}
