import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
function errorDetail(err) {
    return err && typeof err === 'object' && 'message' in err ? (err.message ?? err) : err;
}
function temporaryPath(file) {
    return file + '.' + process.pid + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
}
function writeSync(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = temporaryPath(file);
    try {
        fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmp, file);
    }
    finally {
        try {
            fs.rmSync(tmp, { force: true });
        }
        catch (cause) {
            fallbackChannel.publish('v2-hybrid-speedup:cleanup:flushSync.unlinkSync', cause);
        }
    }
}
async function publish(file, text, current, stage) {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = temporaryPath(file);
    let published = false;
    try {
        await fs.promises.writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 });
        for (let attempt = 0; current(); attempt++) {
            try {
                stage.renaming = tmp;
                await fs.promises.rename(tmp, file);
                published = true;
                return;
            }
            catch (error) {
                const code = error?.code;
                if (attempt >= 2 || !['EACCES', 'EBUSY', 'EPERM'].includes(code ?? ''))
                    throw error;
                await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
            }
        }
    }
    finally {
        delete stage.renaming;
        if (!published) {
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
                    await publish(file, text, () => owner === epoch, stage);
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
