import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const registeredCatConvMemoryByDir = new Map(); // absStateDir -> Set<cid>
const registeredCatConvPersistedByDir = new Map(); // absStateDir -> Set<cid>
// Keep the two views of a directory together. An evicted directory will
// rebuild its index from the registry on the next access.
function touchDirectory(absDir) {
    const ids = registeredCatConvMemoryByDir.get(absDir) ?? new Set();
    registeredCatConvMemoryByDir.delete(absDir);
    registeredCatConvMemoryByDir.set(absDir, ids);
    if (registeredCatConvMemoryByDir.size > 16) {
        const oldest = registeredCatConvMemoryByDir.keys().next().value;
        registeredCatConvMemoryByDir.delete(oldest);
        registeredCatConvPersistedByDir.delete(oldest);
    }
    return ids;
}
function writeClientLsRegistryAtomically(absDir, regFile, conversationIds) {
    const tmp = `${regFile}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    try {
        fs.mkdirSync(absDir, { recursive: true });
        fs.writeFileSync(tmp, `${JSON.stringify({ updatedAt: Date.now(), conversationIds }, null, 2)}\n`, 'utf8');
        for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
                fs.renameSync(tmp, regFile);
                registeredCatConvPersistedByDir.set(absDir, new Set(conversationIds));
                return true;
            }
            catch (renErr) {
                const code = String(renErr && typeof renErr === 'object' && 'code' in renErr ? renErr.code : '');
                if (attempt < 2 && (code === 'EPERM' || code === 'EBUSY')) {
                    // Registration must finish before dispatch, even on Windows.
                    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
                    continue;
                }
                throw renErr;
            }
        }
    }
    catch (cause) {
        // 并发写锁或只读环境下不阻塞主会话流程
        fallbackChannel.publish('client-ls.conversation-registry:write:writeClientLsRegistryAtomically.mkdirSync', cause);
    }
    finally {
        try {
            if (fs.existsSync(tmp))
                fs.unlinkSync(tmp);
        }
        catch (cause) {
            fallbackChannel.publish('client-ls.conversation-registry:cleanup:writeClientLsRegistryAtomically.unlinkSync', cause);
        }
    }
    return false;
}
/**
 * 将猫猫会话 ID 登记到 state/client-ls-registry.json，供插件级 PreToolUse 钩子毫秒级识别。
 */
export function registerCatClientConversation(stateDir, conversationId) {
    const cid = String(conversationId || '').trim();
    if (!stateDir || !cid)
        return;
    const absDir = path.resolve(String(stateDir));
    const memSet = touchDirectory(absDir);
    memSet.add(cid);
    const regFile = path.join(absDir, 'client-ls-registry.json');
    const persistedSet = registeredCatConvPersistedByDir.get(absDir);
    if (persistedSet && persistedSet.has(cid) && fs.existsSync(regFile)) {
        return;
    }
    let diskList = [];
    try {
        if (fs.existsSync(regFile)) {
            const parsed = JSON.parse(fs.readFileSync(regFile, 'utf8'));
            if (Array.isArray(parsed?.conversationIds))
                diskList = parsed.conversationIds;
        }
    }
    catch (cause) {
        fallbackChannel.publish('client-ls.conversation-registry:lookup:registerCatClientConversation.parse', cause);
    }
    const merged = [...new Set([...diskList, ...memSet])];
    if (merged.length > 500) {
        const trimmed = merged.slice(-500);
        merged.length = 0;
        merged.push(...trimmed);
        const keepSet = new Set(trimmed);
        for (const oldId of [...memSet]) {
            if (!keepSet.has(oldId))
                memSet.delete(oldId);
        }
    }
    const shouldWrite = merged.length !== diskList.length || merged.some((id, i) => diskList[i] !== id);
    if (shouldWrite) {
        writeClientLsRegistryAtomically(absDir, regFile, merged);
    }
    else {
        registeredCatConvPersistedByDir.set(absDir, new Set(merged));
    }
}
/**
 * 从内存登记集合与 state/client-ls-registry.json 中原子移除指定会话 ID，
 * 确保 /agy 远程任务接管预热会话或执行原生任务时绝不被 client-guard.mjs 误判为群聊沙盒，
 * 且后续猫猫聊天写盘时不会从内存缓存中将其“死灰复燃”。
 */
export function unregisterCatClientConversation(stateDir, conversationId) {
    const cid = String(conversationId || '').trim();
    if (!cid)
        return false;
    for (const set of registeredCatConvMemoryByDir.values())
        set.delete(cid);
    for (const set of registeredCatConvPersistedByDir.values())
        set.delete(cid);
    if (!stateDir)
        return false;
    const absDir = path.resolve(String(stateDir));
    const regFile = path.join(absDir, 'client-ls-registry.json');
    if (!fs.existsSync(regFile))
        return false;
    let diskList = [];
    try {
        const parsed = JSON.parse(fs.readFileSync(regFile, 'utf8'));
        if (Array.isArray(parsed?.conversationIds))
            diskList = parsed.conversationIds;
    }
    catch {
        return false;
    }
    if (!diskList.includes(cid))
        return false;
    touchDirectory(absDir);
    const filtered = diskList.filter((x) => x !== cid);
    return writeClientLsRegistryAtomically(absDir, regFile, filtered);
}
