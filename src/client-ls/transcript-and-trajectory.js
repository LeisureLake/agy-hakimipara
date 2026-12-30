/**
 * Antigravity 客户端磁盘 Transcript 增量尾读、文件监听与内存 Trajectory 解析器
 * (src/client-ls/transcript-and-trajectory.js)
 */
import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
export const DAEMON_PRODUCT_DIRS = ['antigravity', 'antigravity-ide'];
/**
 * 解析多账号/多 Profile 环境下的全部候选 `.gemini` 根目录（按优先级去重）。
 * 兼顾插件在 `~/.gemini/users/<profile>` 子账号 HOME 下向上回溯共享守护目录，
 * 以及在外层真实 HOME 下向下扫描子账号插件配置与日志目录；单测临时目录绝不越界。
 */
function primaryRoots(homeDir, opts = {}) {
    const roots = [];
    const seen = new Set();
    const dotGemini = ['.', 'ge', 'mini'].join('');
    const pushRoot = (dir) => {
        if (!dir || typeof dir !== 'string')
            return;
        const abs = path.resolve(dir);
        if (!seen.has(abs)) {
            seen.add(abs);
            roots.push(abs);
        }
    };
    const defaultHome = os.homedir();
    const absHome = homeDir && typeof homeDir === 'string' ? path.resolve(homeDir) : '';
    const includeEnv = opts.includeEnv !== undefined ? Boolean(opts.includeEnv) : Boolean(absHome && defaultHome && absHome === path.resolve(defaultHome));
    if (includeEnv && process.env.ANTIGRAVITY_GEMINI_DIR) {
        pushRoot(process.env.ANTIGRAVITY_GEMINI_DIR);
    }
    if (absHome) {
        const primary = path.join(absHome, dotGemini);
        pushRoot(primary);
        const parent1 = path.dirname(absHome);
        const parent2 = path.dirname(parent1);
        if (path.basename(parent1) === 'users' && path.basename(parent2) === dotGemini) {
            pushRoot(parent2);
        }
        return { roots, usersDir: path.join(primary, 'users'), pushRoot, dotGemini };
    }
    return { roots, usersDir: '', pushRoot, dotGemini };
}
function addProfiles(source, entries) {
    for (const ent of entries) {
        if (ent.isDirectory() && !ent.name.startsWith('.')) {
            source.pushRoot(path.join(source.usersDir, ent.name, source.dotGemini));
        }
    }
}
function noteProfileFailure(cause) {
    if (cause?.code !== 'ENOENT') {
        fallbackChannel.publish('client-ls.transcript-and-trajectory:lookup:resolveGeminiRootDirs.readdir', cause);
    }
}
export function resolveGeminiRootDirs(homeDir = os.homedir(), opts = {}) {
    const source = primaryRoots(homeDir, opts);
    if (opts.existingPrimaryOnly) {
        const present = [];
        for (const root of source.roots)
            if (fs.existsSync(root))
                present.push(root);
        return present;
    }
    if (source.usersDir) {
        try {
            addProfiles(source, fs.readdirSync(source.usersDir, { withFileTypes: true }));
        }
        catch (cause) {
            noteProfileFailure(cause);
        }
    }
    return source.roots;
}
// Legacy synchronous APIs remain available for immediate reads. Runtime discovery
// shares only the in-flight directory enumeration, never negative results.
export async function resolveGeminiRootDirsAsync(homeDir = os.homedir(), opts = {}) {
    const source = primaryRoots(homeDir, opts);
    if (opts.existingPrimaryOnly) {
        const present = await Promise.all(source.roots.map(asyncStamp));
        return source.roots.filter((_, i) => present[i]);
    }
    await loadProfiles(source);
    return source.roots;
}
const RESOLVED_TRANSCRIPT_PATHS = new Map();
function cachedTranscriptPath(key) {
    const entry = RESOLVED_TRANSCRIPT_PATHS.get(key);
    if (!entry)
        return;
    if (entry.until > performance.now())
        return entry.file;
    RESOLVED_TRANSCRIPT_PATHS.delete(key);
}
function transcriptKey(home, id) {
    return JSON.stringify([primaryRoots(home).roots, id]);
}
export const UNSUPPORTED_CONV_SERVICE_ADDRS = new Set(); // endpoint.address without ConversationService
export * from './trajectory-baselines.js';
export function isUnsupportedConvServiceError(error) {
    const err = error;
    const code = Number(err?.status) || 0;
    const msg = String(err?.message || '');
    return code === 501 || /unimplemented|unknown service|unknown method/i.test(msg);
}
function rememberFull(key, file) {
    RESOLVED_TRANSCRIPT_PATHS.set(key, { file, until: performance.now() + 250 });
    if (RESOLVED_TRANSCRIPT_PATHS.size > 96) {
        const oldest = RESOLVED_TRANSCRIPT_PATHS.keys().next().value;
        if (oldest)
            RESOLVED_TRANSCRIPT_PATHS.delete(oldest);
    }
}
export function resolveTranscriptFile(conversationId, homeDir = os.homedir()) {
    const cacheKey = transcriptKey(homeDir, conversationId);
    const cachedFull = cachedTranscriptPath(cacheKey);
    if (cachedFull)
        return cachedFull;
    for (const geminiRoot of resolveGeminiRootDirs(homeDir)) {
        for (const prod of DAEMON_PRODUCT_DIRS) {
            const dir = path.join(geminiRoot, prod, 'brain', conversationId, '.system_generated', 'logs');
            for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
                const file = path.join(dir, name);
                if (!fs.existsSync(file))
                    continue;
                if (name === 'transcript_full.jsonl')
                    rememberFull(cacheKey, file);
                return file;
            }
        }
    }
    return '';
}
const TRANSCRIPT_TAIL_CACHE = new Map();
const TRANSCRIPT_READS = new Map();
const TRANSCRIPT_CHUNK_BYTES = 128 * 1024;
function rememberTranscript(file, state) {
    TRANSCRIPT_TAIL_CACHE.set(file, state);
    if (TRANSCRIPT_TAIL_CACHE.size > 48) {
        const oldest = TRANSCRIPT_TAIL_CACHE.keys().next().value;
        if (oldest)
            TRANSCRIPT_TAIL_CACHE.delete(oldest);
    }
    return state;
}
function appendTranscriptChunk(state, bytes, final) {
    // 只在真实文件尾尝试解析无换行的最后一条。分片可能落在 UTF-8 字符或 JSON 行中间。
    const lines = state.decoder.write(bytes).split('\n');
    if (state.fragments.length && (final || lines.length > 1)) {
        lines[0] = state.fragments.join('') + lines[0];
        state.fragments.length = 0;
    }
    const tail = lines.pop() ?? '';
    if (final)
        lines.push(tail);
    else if (tail)
        state.fragments.push(tail);
    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (!trimmed)
            continue;
        try {
            const entry = JSON.parse(trimmed);
            const step = Number(entry?.step_index);
            state.maxStep = Math.max(state.maxStep, Number.isFinite(step) ? step : state.entries.length);
            state.entries.push(entry);
        }
        catch {
            if (final && i === lines.length - 1)
                state.fragments.push(tail);
        }
    }
    state.byteOffset += bytes.length;
}
// NTFS file references can exceed Number.MAX_SAFE_INTEGER. Preserve the exact
// identity for rotation checks while keeping the public numeric metadata.
function transcriptStat(file) {
    const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
    return stat ? metadata(stat) : undefined;
}
function metadata(stat) {
    return {
        dev: Number(stat.dev),
        ino: Number(stat.ino),
        fileIdentity: stat.dev + ':' + stat.ino,
        size: Number(stat.size),
        mtimeMs: Number(stat.mtimeNs) / 1e6,
        ctimeMs: Number(stat.ctimeNs) / 1e6,
    };
}
function sameTranscript(state, stat) {
    return state.fileIdentity === stat.fileIdentity;
}
async function asyncStamp(file) {
    try {
        return metadata(await fs.promises.stat(file, { bigint: true }));
    }
    catch (cause) {
        const code = cause?.code;
        if (code !== 'ENOENT' && code !== 'ENOTDIR') {
            fallbackChannel.publish('client-ls.transcript-and-trajectory:lookup:asyncStamp', cause);
        }
        return undefined;
    }
}
// 同步和异步入口遵循相同的根目录、产品和文件优先级。未找到路径时不能负缓存。
async function findInRoots(roots, id, key, cancelled) {
    for (const root of roots) {
        for (const product of DAEMON_PRODUCT_DIRS) {
            const dir = path.join(root, product, 'brain', id, '.system_generated', 'logs');
            const full = path.join(dir, 'transcript_full.jsonl');
            const compact = path.join(dir, 'transcript.jsonl');
            const [preferred, fallback] = await Promise.all([asyncStamp(full), asyncStamp(compact)]);
            if (cancelled())
                return;
            if (preferred) {
                rememberFull(key, full);
                return { file: full, stamp: preferred };
            }
            if (fallback)
                return { file: compact, stamp: fallback };
        }
    }
}
async function locateTurnLog(id, home, cancelled) {
    const key = transcriptKey(home, id);
    const cached = cachedTranscriptPath(key);
    if (cached) {
        const stamp = await asyncStamp(cached);
        if (cancelled())
            return;
        if (stamp)
            return { file: cached, stamp };
        if (cachedTranscriptPath(key) === cached)
            RESOLVED_TRANSCRIPT_PATHS.delete(key);
    }
    const source = primaryRoots(home);
    const hit = await findInRoots(source.roots, id, key, cancelled);
    if (hit || cancelled() || !source.usersDir)
        return hit;
    const start = source.roots.length;
    await loadProfiles(source);
    if (!cancelled())
        return findInRoots(source.roots.slice(start), id, key, cancelled);
}
function newTranscript(stamp) {
    const { dev, ino, fileIdentity, mtimeMs, ctimeMs } = stamp;
    return {
        dev, ino, fileIdentity, mtimeMs, ctimeMs, byteOffset: 0,
        decoder: new StringDecoder('utf8'), fragments: [], entries: [], maxStep: -1,
    };
}
function unchanged(state, stamp) {
    return sameTranscript(state, stamp) && stamp.size === state.byteOffset &&
        state.mtimeMs === stamp.mtimeMs && state.ctimeMs === stamp.ctimeMs;
}
function validSnapshot(stamp, latest, polling) {
    if (!latest || stamp.fileIdentity !== latest.fileIdentity)
        return false;
    // 运行中允许同文件继续追加，下一拍从快照边界续读。发送前的历史基线必须完全一致。
    if (polling && latest.size > stamp.size)
        return true;
    return latest.size === stamp.size && latest.mtimeMs === stamp.mtimeMs && latest.ctimeMs === stamp.ctimeMs;
}
// 热读只订阅这一段新增字节，流关闭后才允许提交，避免持续追加时追赶文件尾。
async function readTailRange(file, initial, size, cancelled) {
    const stream = fs.createReadStream(file, { start: initial, end: size - 1, highWaterMark: TRANSCRIPT_CHUNK_BYTES });
    const chunks = [];
    let offset = initial;
    try {
        for await (const chunk of stream) {
            if (cancelled())
                return null;
            chunks.push(chunk);
            offset += chunk.length;
        }
        return offset === size ? chunks : false;
    }
    finally {
        stream.destroy();
    }
}
// 冷读使用独立解码器。增量字节待身份、代际和取消状态复核后再提交给共享解码器。
async function loadTurnLog(file, stamp, previous, cancelled, polling) {
    const state = previous && sameTranscript(previous, stamp) && previous.byteOffset < stamp.size
        ? previous : newTranscript(stamp);
    const initial = state.byteOffset;
    let offset = initial;
    let chunks = [];
    let handle;
    try {
        if (state === previous) {
            const tail = await readTailRange(file, initial, stamp.size, cancelled);
            if (!tail)
                return tail;
            chunks = tail;
        }
        else {
            handle = await fs.promises.open(file, 'r');
            while (offset < stamp.size) {
                if (cancelled())
                    return null;
                const length = Math.min(TRANSCRIPT_CHUNK_BYTES, stamp.size - offset);
                const buf = Buffer.allocUnsafe(length);
                const { bytesRead } = await handle.read(buf, 0, length, offset);
                if (cancelled())
                    return null;
                if (!bytesRead)
                    return false;
                offset += bytesRead;
                const bytes = buf.subarray(0, bytesRead);
                appendTranscriptChunk(state, bytes, offset === stamp.size);
            }
        }
    }
    catch (cause) {
        if (cause?.code !== 'ENOENT') {
            fallbackChannel.publish('client-ls.transcript-and-trajectory:lookup:loadTurnLog.read', cause);
        }
        return null;
    }
    finally {
        if (handle)
            await handle.close().catch((cause) => fallbackChannel.publish('client-ls.transcript-and-trajectory:cleanup:loadTurnLog.close', cause));
    }
    if (cancelled())
        return null;
    const latest = await asyncStamp(file);
    if (cancelled())
        return null;
    if (!validSnapshot(stamp, latest, polling) ||
        TRANSCRIPT_TAIL_CACHE.get(file) !== previous || (state === previous && state.byteOffset !== initial))
        return false;
    chunks.forEach((bytes, i) => appendTranscriptChunk(state, bytes, i === chunks.length - 1));
    state.mtimeMs = stamp.mtimeMs;
    state.ctimeMs = stamp.ctimeMs;
    return rememberTranscript(file, state);
}
async function readTurnLog(id, home, cancelled, retry, polling = false) {
    if (cancelled())
        return null;
    const located = await locateTurnLog(id, home, cancelled);
    if (!located || cancelled())
        return null;
    const { file, stamp } = located;
    const pending = TRANSCRIPT_READS.get(file);
    if (pending) {
        await pending;
        return readTurnLog(id, home, cancelled, retry, polling);
    }
    const previous = TRANSCRIPT_TAIL_CACHE.get(file);
    if (previous && unchanged(previous, stamp))
        return previous;
    const task = loadTurnLog(file, stamp, previous, cancelled, polling);
    TRANSCRIPT_READS.set(file, task);
    let result;
    try {
        result = await task;
    }
    finally {
        TRANSCRIPT_READS.delete(file);
    }
    if (cancelled())
        return null;
    if (result !== false)
        return result;
    if (!retry)
        throw new Error('客户端会话日志正在变化，请稍后重试');
    return readTurnLog(id, home, cancelled, false, polling);
}
export function readPollingTranscript(id, home, cancelled) {
    return readTurnLog(id, home, cancelled, true, true);
}
export function readTranscriptState(conversationId, homeDir, cancelled = null, retry = true) {
    if (cancelled)
        return readTurnLog(conversationId, homeDir, cancelled, retry);
    const file = resolveTranscriptFile(conversationId, homeDir);
    // 无磁盘客户端每拍都会探测一次，缺文件是正常结果，无需创建异常栈。
    if (!file)
        return null;
    let stat;
    try {
        stat = transcriptStat(file);
    }
    catch (cause) {
        fallbackChannel.publish('client-ls.transcript-and-trajectory:lookup:readTranscriptState.statSync', cause);
    }
    if (!stat) {
        TRANSCRIPT_TAIL_CACHE.delete(file);
        RESOLVED_TRANSCRIPT_PATHS.delete(transcriptKey(homeDir, conversationId));
        return null;
    }
    const { size, mtimeMs, ctimeMs } = stat;
    const previous = TRANSCRIPT_TAIL_CACHE.get(file);
    if (previous && unchanged(previous, stat))
        return previous;
    const state = previous && sameTranscript(previous, stat) && size > previous.byteOffset ? previous : newTranscript(stat);
    const delta = size - state.byteOffset;
    if (delta > 0) {
        let fd = -1;
        try {
            fd = fs.openSync(file, 'r');
            const buf = Buffer.allocUnsafe(delta);
            let readTotal = 0;
            while (readTotal < delta) {
                const n = fs.readSync(fd, buf, readTotal, delta - readTotal, state.byteOffset + readTotal);
                if (n <= 0)
                    break;
                readTotal += n;
            }
            appendTranscriptChunk(state, buf.subarray(0, readTotal), true);
        }
        catch {
            return state;
        }
        finally {
            if (fd >= 0) {
                try {
                    fs.closeSync(fd);
                }
                catch (cause) {
                    fallbackChannel.publish('client-ls.transcript-and-trajectory:cleanup:readTranscriptState.closeSync', cause);
                }
            }
        }
    }
    state.mtimeMs = mtimeMs;
    state.ctimeMs = ctimeMs;
    return rememberTranscript(file, state);
}
export function readTranscriptEntries(conversationId, homeDir = os.homedir()) {
    return readTranscriptState(conversationId, homeDir)?.entries ?? [];
}
/**
 * 为免 CLI 模式会话挂载基于 fs.watch 的日志落盘事件驱动唤醒器，
 * 将磁盘 transcript_full.jsonl 的增量捕获延迟从固定 130ms 轮询压至 5ms 以内。
 */
function createTranscriptEvents() {
    const state = {
        closed: false, dirty: false, errors: 0,
        wakeResolver: null,
        notifyChange() {
            if (state.closed)
                return;
            const wake = state.wakeResolver;
            state.wakeResolver = null;
            if (wake)
                wake('fs_event');
            else
                state.dirty = true;
        },
    };
    return state;
}
function createFallbackProbe(events, cid, logDirs, watched, watchTarget, refresh) {
    let darwinDirWatchUnavailable = false;
    let probeTimer = null;
    const stopFallbackProbe = () => {
        if (probeTimer) {
            clearInterval(probeTimer);
            probeTimer = null;
        }
    };
    const probeNewTranscriptFiles = () => {
        if (events.closed || !cid) {
            stopFallbackProbe();
            return false;
        }
        if (refresh) {
            refresh();
            return false;
        }
        let newlyAttached = false;
        for (const dir of logDirs) {
            if (!fs.existsSync(dir))
                continue;
            for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
                const fp = path.join(dir, name);
                if (!watched.has(fp) && watchTarget(fp, null, false)) {
                    newlyAttached = true;
                }
            }
        }
        if (newlyAttached) {
            events.notifyChange();
        }
        return newlyAttached;
    };
    const ensureFallbackProbe = () => {
        if (events.closed || !darwinDirWatchUnavailable || !events.wakeResolver || probeTimer)
            return;
        if (probeNewTranscriptFiles())
            return;
        probeTimer = setInterval(() => {
            if (events.closed || !events.wakeResolver) {
                stopFallbackProbe();
                return;
            }
            probeNewTranscriptFiles();
        }, 20);
        probeTimer.unref?.();
    };
    return {
        ensureFallbackProbe,
        stopFallbackProbe,
        get darwinDirWatchUnavailable() {
            return darwinDirWatchUnavailable;
        },
        disableDirectoryWatch() {
            darwinDirWatchUnavailable = true;
        },
    };
}
function waitForTranscript(events, probe, tryAttachWatchers, timeoutMs) {
    const { stopFallbackProbe, ensureFallbackProbe } = probe;
    const ms = Math.max(5, Number(timeoutMs) || 55);
    if (events.closed)
        return Promise.resolve('closed');
    tryAttachWatchers(true);
    if (events.dirty) {
        events.dirty = false;
        return Promise.resolve('fs_event');
    }
    return new Promise((resolve) => {
        let timer = null;
        const done = (reason) => {
            stopFallbackProbe();
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }
            if (events.wakeResolver === onFsWake)
                events.wakeResolver = null;
            resolve(reason);
        };
        const onFsWake = (reason) => done(reason || 'fs_event');
        events.wakeResolver = onFsWake;
        ensureFallbackProbe();
        timer = setTimeout(() => done('timeout'), ms);
    });
}
// Share only in-flight directory listings. Each turn resolves its own ordered
// roots and transcript paths. A completed lookup never hides a later profile.
const profileReads = new Map();
async function loadProfiles(source) {
    const dir = source.usersDir;
    if (!dir)
        return;
    const listing = profileReads.get(dir) ?? fs.promises.readdir(dir, { withFileTypes: true });
    profileReads.set(dir, listing);
    try {
        addProfiles(source, await listing);
    }
    catch (cause) {
        noteProfileFailure(cause);
    }
    finally {
        if (profileReads.get(dir) === listing)
            profileReads.delete(dir);
    }
}
export async function transcriptWatchDirs(cid, home) {
    return logDirectories(await resolveGeminiRootDirsAsync(home), cid);
}
function logDirectories(roots, cid) {
    return roots.flatMap(root => DAEMON_PRODUCT_DIRS.map(prod => path.join(root, prod, 'brain', cid, '.system_generated', 'logs')));
}
const transcriptName = (name) => /^(?:transcript_full|transcript)\.jsonl$/i.test(name);
function watchHandles(events, cid, logDirs, refresh, deferred) {
    const watched = new Map();
    const drop = (target, w) => {
        if (watched.get(target) !== w)
            return;
        watched.delete(target);
        try {
            w.close();
        }
        catch (cause) {
            fallbackChannel.publish('client-ls.transcript-and-trajectory:cleanup:drop.close', cause);
        }
    };
    const watchTarget = (target, filter = null, isDir = false, knownPresent = false) => {
        if (events.closed || (isDir && probe.darwinDirWatchUnavailable) || watched.has(target))
            return watched.has(target);
        if (!knownPresent && !fs.existsSync(target))
            return false;
        try {
            const w = fs.watch(target, { persistent: false }, (eventType, filename) => {
                if (events.closed || watched.get(target) !== w)
                    return;
                if (filter && filename && !filter(String(filename)))
                    return;
                if (eventType === 'rename' && !filter)
                    drop(target, w);
                // Paired file and directory watchers both report appends. Revisit
                // sibling paths only on rotation or when a new child first appears.
                const newChild = filter && !watched.has(path.join(target, String(filename)));
                if (newChild || eventType === 'rename')
                    refresh();
                events.notifyChange();
            });
            w.on('error', (err) => {
                if (events.closed || watched.get(target) !== w)
                    return;
                if (process.platform === 'darwin' && isDir && err?.code === 'EMFILE') {
                    // macOS 沙盒 / 无 FSEvents 会话下目录级 fs.watch 会触发 libuv EMFILE，单文件 kqueue 监听仍正常可用
                    probe.disableDirectoryWatch();
                    drop(target, w);
                    ensureFallbackProbe();
                    return;
                }
                events.errors++;
                // On Windows the OS can invalidate a directory handle. Clear the entry so
                // the next bounded attach pass can watch the new directory at the same path.
                drop(target, w);
            });
            // A directory watcher can be accepted before the OS starts delivering events.
            // Reconcile this conversation once, without polling or synthesizing a wake on timeout.
            const firstWrite = filter === transcriptName ? setTimeout(async () => {
                if (events.closed || watched.get(target) !== w)
                    return;
                for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
                    const file = path.join(target, name);
                    if (watched.has(file))
                        continue;
                    try {
                        const stat = await fs.promises.stat(file);
                        if (events.closed || watched.get(target) !== w)
                            return;
                        if (stat.isFile() && !watched.has(file)) {
                            events.notifyChange();
                            return;
                        }
                    }
                    catch (cause) {
                        if (cause.code !== 'ENOENT')
                            events.errors++;
                    }
                }
            }, 120) : null;
            firstWrite?.unref();
            w.on('close', () => {
                if (firstWrite)
                    clearTimeout(firstWrite);
                if (watched.get(target) === w)
                    watched.delete(target);
            });
            w.unref?.();
            watched.set(target, w);
            return true;
        }
        catch (err) {
            if (process.platform === 'darwin' && isDir && err?.code === 'EMFILE') {
                probe.disableDirectoryWatch();
                ensureFallbackProbe();
                return false;
            }
            events.errors++;
            return false;
        }
    };
    const probe = createFallbackProbe(events, cid, logDirs, watched, watchTarget, deferred ? refresh : undefined);
    const { ensureFallbackProbe } = probe;
    return { watched, watchTarget, probe, drop };
}
export function createTranscriptFileWatcher(conversationId, homeDir = os.homedir(), discover) {
    const cid = String(conversationId || '').trim();
    const events = createTranscriptEvents();
    const logDirs = discover ? [] : logDirectories(resolveGeminiRootDirs(homeDir), cid);
    const { watched, watchTarget, probe, drop } = watchHandles(events, cid, logDirs, scheduleAttachment, !!discover);
    const { stopFallbackProbe } = probe;
    let nextAttachAt = 0;
    let missingDirBackoff = 40;
    let scanning = false;
    function scheduleAttachment(fromTimer = false) {
        if (events.closed || !cid || scanning || (fromTimer && Date.now() < nextAttachAt))
            return;
        if (!discover)
            return tryAttachWatchers(logDirs, fromTimer);
        scanning = true;
        void discover(() => events.closed).then(({ dirs, present }) => {
            if (!events.closed)
                tryAttachWatchers(dirs, true, present);
        }).catch(cause => {
            events.errors++;
            noteProfileFailure(cause);
        }).finally(() => { scanning = false; });
    }
    function tryAttachWatchers(dirs, signal, present) {
        const observe = (target, filter, isDir) => present && !present.has(target) ? false : watchTarget(target, filter, isDir, !!present);
        const previous = new Set(watched.keys());
        for (const dir of dirs) {
            if (watched.has(dir) || (present ? present.has(dir) : fs.existsSync(dir))) {
                watchTarget(dir, transcriptName, true, true);
                for (const name of ['transcript_full.jsonl', 'transcript.jsonl'])
                    observe(path.join(dir, name), null, false);
                continue;
            }
            // During the first reply the log directory may not exist yet. Watch only
            // this conversation's own parent and only its expected next component.
            // Do not monitor the brain directory or another conversation.
            const generated = path.dirname(dir);
            if (!observe(generated, (name) => /^logs$/i.test(name), true)) {
                observe(path.dirname(generated), (name) => /^\.system_generated$/i.test(name), true);
            }
        }
        if (watched.size) {
            nextAttachAt = Date.now() + 500;
            missingDirBackoff = 40;
            // The first write can precede attachment when the conversation tree
            // is created between polls. Read once without waiting for another event.
            if (signal && [...watched.keys()].some((file) => !previous.has(file) && transcriptName(path.basename(file)))) {
                events.notifyChange();
            }
        }
        else {
            nextAttachAt = Date.now() + missingDirBackoff;
            missingDirBackoff = Math.min(500, missingDirBackoff * 2);
        }
    }
    scheduleAttachment();
    return {
        // RPC 完成时仅打断当前等待，不污染下一拍文件变更标记。
        wakeForRpc() {
            events.wakeResolver?.('rpc');
        },
        get errorCount() {
            return events.errors;
        },
        wait(timeoutMs = 55) {
            return waitForTranscript(events, probe, scheduleAttachment, timeoutMs);
        },
        close() {
            if (events.closed)
                return;
            events.closed = true;
            stopFallbackProbe();
            if (events.wakeResolver) {
                const fn = events.wakeResolver;
                events.wakeResolver = null;
                fn('closed');
            }
            for (const [target, w] of watched)
                drop(target, w);
        },
    };
}
/**
 * 将 GetCascadeTrajectory 内存步骤转换为与 transcript_full.jsonl 一致的统一条目结构，
 * 供未生成磁盘 transcript 日志的客户端版本（如 StartCascade 模式或经典版 IDE）无缝解析。
 */
export function convertTrajectoryStepsToEntries(steps) {
    if (!Array.isArray(steps))
        return [];
    const entries = [];
    for (const [idx, step] of steps.entries()) {
        if (!step || (step.type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE' && /RUNNING|GENERATING/i.test(step.status || '')))
            continue;
        const entry = trajectoryEntry(step, idx);
        if (entry)
            entries.push(entry);
    }
    return entries;
}
export function createTrajectoryReader(baseline = 0) {
    // 原始 steps 含用户输入、内部步骤和未完成的响应，不能用已转换的条目数作为偏移。
    let next = baseline;
    let progressed = false;
    let scanned = 0;
    const pendingTools = [];
    const unfinished = (step) => /RUNNING|GENERATING|WAITING|PENDING|REQUIRES_APPROVAL/i.test(step.status || '');
    function read(steps) {
        const entries = [];
        if (!Array.isArray(steps))
            return entries;
        // 工具回执按调用顺序配对。等待前一项时，后续已完成的模型回复仍可独立送达。
        while (pendingTools.length) {
            const idx = pendingTools[0];
            const step = steps[idx];
            if (!step)
                break;
            scanned += 1;
            if (unfinished(step))
                break;
            pendingTools.shift();
            if (TOOL_STEP_TYPES.has(step.type))
                entries.push(trajectoryEntry(step, idx));
        }
        for (; next < steps.length; next += 1) {
            const step = steps[next];
            if (!step || typeof step !== 'object')
                continue;
            scanned += 1;
            const type = step.type;
            if (type === 'CORTEX_STEP_TYPE_USER_INPUT')
                continue;
            if (TOOL_STEP_TYPES.has(type) && (pendingTools.length || unfinished(step))) {
                pendingTools.push(next);
                continue;
            }
            // 生成中的回答会在原索引更新；若已有下一条模型回复或错误，跳过被取代的草稿。
            if (type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE' && unfinished(step)) {
                let superseded = false;
                for (let i = next + 1; i < steps.length; i += 1) {
                    const later = steps[i]?.type;
                    if (later === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE' || later === 'CORTEX_STEP_TYPE_ERROR_MESSAGE') {
                        superseded = true;
                        break;
                    }
                }
                if (!superseded)
                    break;
                continue;
            }
            const entry = trajectoryEntry(step, next);
            if (entry)
                entries.push(entry);
        }
        if (entries.length)
            progressed = true;
        return entries;
    }
    return {
        read,
        get next() {
            return next;
        },
        get progressed() {
            return progressed;
        },
        get scanned() {
            return scanned;
        },
    };
}
const TOOL_STEP_TYPES = new Set([
    'CORTEX_STEP_TYPE_MCP_TOOL',
    'CORTEX_STEP_TYPE_GENERIC',
    'CORTEX_STEP_TYPE_RUN_COMMAND',
    'CORTEX_STEP_TYPE_VIEW_FILE',
    'CORTEX_STEP_TYPE_CODE_ACTION',
]);
function trajectoryEntry(step, idx) {
    const rawType = step.type;
    if (rawType === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE') {
        const pr = step.plannerResponse || {};
        const meta = step.metadata || {};
        const mu = meta.modelUsage || {};
        const rawCalls = Array.isArray(pr.toolCalls) ? pr.toolCalls : [];
        const toolCalls = rawCalls.map((tc) => {
            let parsedArgs = {};
            if (tc?.argumentsJson && typeof tc.argumentsJson === 'string') {
                try {
                    parsedArgs = JSON.parse(tc.argumentsJson);
                }
                catch (cause) {
                    fallbackChannel.publish('client-ls.transcript-and-trajectory:lookup:trajectoryEntry.parse', cause);
                }
            }
            else if (tc?.args && typeof tc.args === 'object') {
                parsedArgs = tc.args;
            }
            return {
                id: String(tc?.id || ''),
                name: String(tc?.name || tc?.toolName || ''),
                args: parsedArgs,
            };
        });
        return {
            type: 'PLANNER_RESPONSE',
            step_index: idx,
            model: String(meta.generatorModel || mu.model || ''),
            thinking: typeof pr.thinking === 'string' ? pr.thinking : '',
            content: typeof pr.modifiedResponse === 'string' && pr.modifiedResponse ? pr.modifiedResponse : typeof pr.response === 'string' ? pr.response : '',
            tool_calls: toolCalls,
            input_tokens: Number(mu.inputTokens || mu.promptTokens || 0) || 0,
            cache_read_tokens: Number(mu.cacheReadInputTokens || mu.cachedTokens || 0) || 0,
            cacheKnown: (mu.cacheReadInputTokens ?? mu.cachedTokens) != null,
            output_tokens: Number(mu.outputTokens || mu.completionTokens || 0) || 0,
        };
    }
    else if (rawType === 'CORTEX_STEP_TYPE_ERROR_MESSAGE') {
        const errObj = step.errorMessage?.error || step.errorMessage || step.error || {};
        const msg = formatCascadeErrorMessage(errObj);
        return {
            type: 'ERROR_MESSAGE',
            step_index: idx,
            error: msg,
        };
    }
    else if (TOOL_STEP_TYPES.has(rawType)) {
        const isErr = String(step.status || '').includes('ERROR') || String(step.status || '').includes('FAILED');
        return {
            type: 'GENERIC',
            step_index: idx,
            status: isErr ? 'ERROR' : 'DONE',
            content: isErr ? 'Encountered error in tool execution' : '{"ok":true}',
        };
    }
    return null;
}
export function formatCascadeErrorMessage(errInput) {
    if (!errInput)
        return '';
    if (typeof errInput === 'string')
        return errInput.trim();
    const errObj = errInput?.error && typeof errInput.error === 'object' ? errInput.error : errInput;
    const userMsg = String(errObj?.userErrorMessage || '').trim();
    const detailMsg = String(errObj?.shortError ||
        errObj?.modelErrorMessage ||
        errObj?.message ||
        (typeof errObj?.fullError === 'string' ? errObj.fullError.split('\n')[0] : '') ||
        '').trim();
    const codeSuffix = errObj?.errorCode !== undefined && errObj?.errorCode !== null && errObj?.errorCode !== 0 ? ` [code=${errObj.errorCode}]` : '';
    if (detailMsg && userMsg && detailMsg !== userMsg && !userMsg.includes(detailMsg)) {
        return `${userMsg} (${detailMsg})${codeSuffix}`;
    }
    return `${detailMsg || userMsg}${codeSuffix}`.trim();
}
export function mapCascadeRunStatus(cascadeStatus) {
    const s = String(cascadeStatus || '').toUpperCase();
    if (!s)
        return '';
    if (s.includes('RUNNING') || s.includes('QUEUED') || s.includes('STARTING'))
        return 'RUN_STATE_RUNNING';
    if (s.includes('IDLE') || s.includes('DONE') || s.includes('COMPLETED') || s.includes('CANCEL') || s.includes('ERROR')) {
        return 'RUN_STATE_IDLE';
    }
    return '';
}
/**
 * 判断轨迹当前是否正处于「等待用户在客户端点击权限审批 / 确认」的阻塞态。
 */
export function detectCascadeWaitingApproval(trajRes) {
    const topStatus = String(trajRes?.status || trajRes?.trajectory?.status || '').toUpperCase();
    if (topStatus.includes('WAITING_FOR_USER') || topStatus.includes('WAITING_FOR_APPROVAL')) {
        return true;
    }
    const steps = Array.isArray(trajRes?.trajectory?.steps) ? trajRes.trajectory.steps : [];
    for (let i = Math.max(0, steps.length - 5); i < steps.length; i += 1) {
        const step = steps[i];
        if (!step || step.type === 'CORTEX_STEP_TYPE_USER_INPUT')
            continue;
        const st = String(step.status || '').toUpperCase();
        if (st.includes('WAITING') || st.includes('PENDING_APPROVAL') || st.includes('REQUIRES_APPROVAL')) {
            return true;
        }
    }
    return false;
}
