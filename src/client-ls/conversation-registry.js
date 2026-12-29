import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
const registeredCatConvMemoryByDir = new Map();
const pendingByDir = new Map();
function registryPath(dir) {
    return path.resolve(dir, 'client-ls-registry.json');
}
function currentStamp(file) {
    const stamp = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (stamp && !stamp.isFile())
        throw new Error('会话登记路径不是普通文件');
    return stamp;
}
function sameFile(a, b) {
    return a?.dev === b?.dev && a?.ino === b?.ino && a?.size === b?.size && a?.mtimeNs === b?.mtimeNs;
}
function sameVersion(a, b) {
    return a?.ctimeNs === b?.ctimeNs && sameFile(a, b);
}
function remember(file, stamp, data) {
    const snapshot = { stamp, data, ids: new Set(data.conversationIds) };
    registeredCatConvMemoryByDir.delete(file);
    registeredCatConvMemoryByDir.set(file, snapshot);
    if (registeredCatConvMemoryByDir.size > 16) {
        registeredCatConvMemoryByDir.delete(registeredCatConvMemoryByDir.keys().next().value);
    }
    return snapshot;
}
function cached(file, stamp) {
    const hit = registeredCatConvMemoryByDir.get(file);
    if (hit && sameVersion(stamp, hit.stamp)) {
        registeredCatConvMemoryByDir.delete(file);
        registeredCatConvMemoryByDir.set(file, hit);
        return hit;
    }
    if (!stamp)
        return remember(file, stamp, { conversationIds: [] });
}
function decode(file, stamp, text) {
    const data = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!Array.isArray(data?.conversationIds))
        throw new Error('会话登记格式无效，保留原文件');
    return remember(file, stamp, data);
}
// A cached generation is a read optimization, never a second source of ids.
// Replaying an old set here would undo removals made by another process.
function changed(snapshot, id, register) {
    if (snapshot.ids.has(id) === register)
        return;
    const ids = [...snapshot.ids];
    const conversationIds = register ? [...ids.slice(-499), id] : ids.filter(value => value !== id);
    return { ...snapshot.data, updatedAt: Date.now(), conversationIds };
}
function stageName(file) {
    return file + '.' + process.pid + '.' + crypto.randomUUID() + '.tmp';
}
function busy(error) {
    const code = error?.code;
    return code === 'EBUSY' || code === 'EPERM';
}
// No await between the generation check and the rename. The legacy synchronous
// API can run while the turn queue is preparing its file in the background.
function writeClientLsRegistryAtomically(file, stamp, data, staged) {
    const tmp = staged ?? stageName(file);
    let owned = false;
    try {
        if (!staged) {
            if (!stamp)
                fs.mkdirSync(path.dirname(file), { recursive: true });
            const fd = fs.openSync(tmp, 'wx', 0o600);
            owned = true;
            try {
                fs.writeFileSync(fd, JSON.stringify(data, null, 2) + '\n');
            }
            finally {
                fs.closeSync(fd);
            }
        }
        const prepared = currentStamp(tmp);
        if (!sameVersion(stamp, currentStamp(file)))
            return false;
        fs.renameSync(tmp, file);
        owned = false;
        const published = currentStamp(file);
        if (sameFile(prepared, published))
            remember(file, published, data);
        return true;
    }
    finally {
        if (owned)
            fs.unlinkSync(tmp);
    }
}
function syncEdit(file, snapshot, id, register) {
    const data = changed(snapshot, id, register);
    if (!data)
        return false;
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            return writeClientLsRegistryAtomically(file, snapshot.stamp, data);
        }
        catch (cause) {
            if (!busy(cause) || attempt === 2)
                throw cause;
        }
    }
    return false;
}
export function registerCatClientConversation(stateDir, conversationId) {
    const id = String(conversationId || '').trim();
    if (!stateDir || !id)
        return;
    const file = registryPath(stateDir);
    try {
        const stamp = currentStamp(file);
        const snapshot = cached(file, stamp) ?? decode(file, stamp, fs.readFileSync(file, 'utf8'));
        syncEdit(file, snapshot, id, true);
    }
    catch (cause) {
        fallbackChannel.publish('client-ls.conversation-registry:register', cause);
    }
}
export function unregisterCatClientConversation(stateDir, conversationId) {
    const id = String(conversationId || '').trim();
    if (!stateDir || !id)
        return false;
    const file = registryPath(stateDir);
    try {
        const stamp = currentStamp(file);
        if (!stamp)
            return false;
        const snapshot = cached(file, stamp) ?? decode(file, stamp, fs.readFileSync(file, 'utf8'));
        return syncEdit(file, snapshot, id, false);
    }
    catch (cause) {
        fallbackChannel.publish('client-ls.conversation-registry:unregister', cause);
        return false;
    }
}
async function readSnapshot(file) {
    let stamp;
    try {
        stamp = await fs.promises.lstat(file, { bigint: true });
    }
    catch (error) {
        if (error?.code !== 'ENOENT')
            throw error;
    }
    if (stamp && !stamp.isFile())
        throw new Error('会话登记路径不是普通文件');
    const hit = cached(file, stamp);
    if (hit)
        return hit;
    const text = await fs.promises.readFile(file, 'utf8');
    if (sameVersion(stamp, currentStamp(file)))
        return decode(file, stamp, text);
}
async function publish(file, stamp, data, active) {
    const tmp = stageName(file);
    if (!stamp)
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const handle = await fs.promises.open(tmp, 'wx', 0o600);
    let published = false;
    try {
        try {
            await handle.writeFile(JSON.stringify(data, null, 2) + '\n');
        }
        finally {
            await handle.close();
        }
        published = active() && writeClientLsRegistryAtomically(file, stamp, data, tmp);
        return published;
    }
    finally {
        if (!published)
            await fs.promises.rm(tmp, { force: true });
    }
}
async function edit(file, id, register, active) {
    for (let attempt = 0; attempt < 3 && active(); attempt++) {
        try {
            const snapshot = await readSnapshot(file);
            if (!snapshot)
                continue;
            const data = changed(snapshot, id, register);
            if (!data || !active())
                return false;
            if (await publish(file, snapshot.stamp, data, active))
                return true;
        }
        catch (cause) {
            if (!busy(cause) || attempt === 2) {
                fallbackChannel.publish('client-ls.conversation-registry:edit', cause);
                return false;
            }
            await pause(20 * (attempt + 1));
        }
    }
    return false;
}
export async function updateClientConversationRegistration(stateDir, conversationId, register, active = () => true) {
    const id = String(conversationId || '').trim();
    if (!stateDir || !id)
        return false;
    const file = registryPath(stateDir);
    const run = () => edit(file, id, register, active);
    const pending = pendingByDir.get(file);
    const current = pending ? pending.then(run, run) : run();
    pendingByDir.set(file, current);
    try {
        return await current;
    }
    finally {
        if (pendingByDir.get(file) === current)
            pendingByDir.delete(file);
    }
}
