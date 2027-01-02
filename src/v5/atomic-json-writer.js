import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const pending = new Map();
export async function inOrder(file, task) {
    file = path.resolve(file);
    if (process.platform === 'win32')
        file = file.toLowerCase();
    const prior = pending.get(file);
    const current = prior ? prior.then(task, task) : task();
    pending.set(file, current);
    try {
        return await current;
    }
    finally {
        if (pending.get(file) === current)
            pending.delete(file);
    }
}
// The bridge supplies an async companion. Older embedders may provide only the sync writer.
export function writeJsonAsync(writer, file, data) {
    return (writer.async ?? writer)(file, data);
}
function errorDetail(err) {
    return err && typeof err === 'object' && 'message' in err ? (err.message ?? err) : err;
}
function temporaryPath(file) {
    return file + '.' + process.pid + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
}
const transient = (error) => ['EACCES', 'EBUSY', 'EPERM'].includes(error?.code ?? '');
let syncSleepCell = null;
function sleepSyncMs(ms) {
    if (!(ms > 0))
        return;
    try {
        syncSleepCell ??= new Int32Array(new SharedArrayBuffer(4));
        Atomics.wait(syncSleepCell, 0, 0, ms);
    }
    catch {
        const deadline = Date.now() + ms;
        while (Date.now() < deadline) { /* fallback spin <= 20ms */ }
    }
}
export function commitTempFileSync(tmp, file, text, { mode = 0o600, allowInPlace = true, beforeInPlace = null, renameFn = fs.renameSync, writeFileFn = fs.writeFileSync, rmFn = fs.rmSync, sleepFn = sleepSyncMs } = {}) {
    const delays = [4, 10, 20];
    for (let attempt = 0;; attempt++) {
        try {
            renameFn(tmp, file);
            return 'renamed';
        }
        catch (error) {
            if (!transient(error))
                throw error;
            if (attempt < delays.length) {
                sleepFn(delays[attempt]);
                continue;
            }
            if (!allowInPlace)
                throw error;
            beforeInPlace?.();
            writeFileFn(file, text, mode ? { encoding: 'utf8', mode } : 'utf8');
            try {
                rmFn(tmp, { force: true });
            }
            catch (cause) {
                fallbackChannel.publish('v2-hybrid-speedup:cleanup:commitTempFileSync.rmSync', cause);
            }
            return 'in_place';
        }
    }
}
export function writeSync(file, data, trailingNewline = true) {
    const text = JSON.stringify(data, null, 2) + (trailingNewline ? '\n' : '');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = temporaryPath(file);
    let written = false;
    try {
        fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        written = true;
        commitTempFileSync(tmp, file, text, { mode: 0o600, allowInPlace: true });
    }
    catch (error) {
        if (written || error.code !== 'EEXIST') {
            try {
                fs.rmSync(tmp, { force: true });
            }
            catch (cause) {
                fallbackChannel.publish('v2-hybrid-speedup:cleanup:flushSync.unlinkSync', cause);
            }
        }
        throw error;
    }
}
const delayRetry = (ms) => new Promise(resolve => setTimeout(resolve, ms));
async function writeInPlace(file, text, beforeCommit) {
    for (let attempt = 1;; attempt++) {
        if (beforeCommit)
            await beforeCommit();
        try {
            await fs.promises.writeFile(file, text, { encoding: 'utf8', mode: 0o600 });
            return;
        }
        catch (error) {
            if (attempt >= 3 || !transient(error))
                throw error;
            await delayRetry(35 * attempt);
        }
    }
}
export async function publishAtomicText(file, text, current = () => true, stage = {}, bridge) {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = temporaryPath(file);
    let cleanup = true;
    try {
        try {
            await fs.promises.writeFile(tmp, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        }
        catch (error) {
            if (error.code === 'EEXIST')
                cleanup = false;
            throw error;
        }
        for (let attempt = 0; current(); attempt++) {
            if (bridge?.beforeCommit)
                await bridge.beforeCommit();
            try {
                stage.renaming = tmp;
                await fs.promises.rename(tmp, file);
                cleanup = false;
                return;
            }
            catch (error) {
                if (!transient(error))
                    throw error;
                if (attempt >= (bridge ? 3 : 2)) {
                    if (!bridge?.allowInPlace || !current())
                        throw error;
                    await writeInPlace(file, text, bridge.beforeCommit);
                    return;
                }
                await delayRetry((bridge ? 40 : 25) * (attempt + 1));
            }
        }
    }
    finally {
        delete stage.renaming;
        if (cleanup) {
            try {
                await fs.promises.rm(tmp, { force: true });
            }
            catch (cause) {
                fallbackChannel.publish('v2-hybrid-speedup:cleanup:atomicWriteAsync.unlink', cause);
            }
        }
    }
}
function build(builder) {
    return typeof builder === 'function' ? builder() : builder;
}
export function createAsyncAtomicJsonWriter(filePath, { debounceMs = 350, syncWriteFn = null, serializeOffThread = null, log = () => { } } = {}) {
    const file = path.resolve(String(filePath || ''));
    const delay = Math.max(20, Number(debounceMs) || 350);
    let timer;
    let latest;
    let inFlight;
    let epoch = 0;
    let dirty = false;
    let retries = 0;
    const stage = {};
    function clearTimer() {
        clearTimeout(timer);
        timer = undefined;
    }
    function arm(ms) {
        timer ??= setTimeout(() => {
            timer = undefined;
            if (dirty)
                void pump();
        }, ms);
        timer.unref?.();
    }
    function retry() {
        dirty = true;
        // Permanent failures stay visible to isPending and explicit flushes without spinning.
        if (retries < 3)
            arm(Math.max(100, delay) * 2 ** retries++);
    }
    async function drain() {
        while (dirty && latest) {
            clearTimer();
            const owner = epoch;
            dirty = false;
            try {
                const data = build(latest);
                const text = serializeOffThread ? await serializeOffThread(data) : JSON.stringify(data, null, 2) + '\n';
                if (owner === epoch)
                    await publishAtomicText(file, text, () => owner === epoch, stage);
                if (owner === epoch)
                    retries = 0;
            }
            catch (err) {
                if (owner !== epoch)
                    continue;
                retry();
                log('[async-writer] 异步写入失败 (' + path.basename(file) + '): ' + errorDetail(err));
                break;
            }
        }
    }
    function pump() {
        inFlight ??= Promise.resolve().then(drain).finally(() => {
            inFlight = undefined;
            if (dirty && !timer && retries === 0)
                arm(delay);
        });
        return inFlight;
    }
    function schedule(builder) {
        if (builder !== undefined)
            latest = builder;
        if (!latest)
            return;
        if (retries)
            clearTimer();
        retries = 0;
        dirty = true;
        epoch++;
        arm(delay);
    }
    function flushSync(overrideBuilder) {
        clearTimer();
        if (overrideBuilder !== undefined)
            latest = overrideBuilder;
        if (!latest)
            return false;
        dirty = false;
        const owner = ++epoch;
        try {
            const data = build(latest);
            if (owner !== epoch)
                return false;
            // Revoke any queued rename before publishing. If it already ran the temp
            // no longer exists and the synchronous commit still wins.
            if (stage.renaming)
                fs.rmSync(stage.renaming, { force: true });
            (syncWriteFn ?? writeSync)(file, data);
            retries = 0;
            return true;
        }
        catch (err) {
            if (owner === epoch)
                retry();
            log('[async-writer] 同步兜底落盘失败 (' + path.basename(file) + '): ' + errorDetail(err));
            return false;
        }
    }
    async function flushAsync() {
        clearTimer();
        if (dirty || inFlight)
            await pump();
    }
    return { schedule, flushSync, flushAsync, isPending: () => Boolean(dirty || timer || inFlight) };
}
function configSection(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
function readConfigForUpdate(read, file) {
    try {
        const current = read(file);
        if (!current || typeof current !== 'object' || Array.isArray(current))
            throw new Error('配置必须为对象');
        return current;
    }
    catch (error) {
        // The bridge wraps filesystem failures. Only the requested file being
        // absent permits a first write, never a parser failure or permission error.
        const cause = (error instanceof Error ? error.cause ?? error : error);
        if (cause?.code === 'ENOENT' && cause.path === file)
            return {};
        throw error;
    }
}
// The injected read and atomic publish are synchronous. Re-read both views
// after the request body arrives, with no yield between the read and commit.
// Never pass unknown disk-only fields through to public response objects.
export function updateConfigSection(store, section, normalize, apply) {
    const live = store.getCfg?.() ?? store.cfg ?? {};
    const current = configSection(live[section]);
    const previous = normalize(current);
    const file = store.ROOT && path.join(store.ROOT, 'config.json');
    const write = store.atomicWriteJson?.bind(store);
    const disk = file && store.readConfigObject && write
        ? readConfigForUpdate(store.readConfigObject.bind(store), file) : undefined;
    const persisted = configSection(disk?.[section]);
    const next = apply({ ...current, ...persisted });
    if (disk && file && write)
        write(file, { ...disk, [section]: { ...persisted, ...next } });
    live[section] = { ...current, ...next };
    return { previous, next };
}
