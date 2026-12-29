import fs from 'node:fs';
import path from 'node:path';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { isPlainObject } from '../extensions/loader-helpers.js';
export { fallbackChannel };
export const noSource = { receivedAt: NaN, messageId: '', current: () => false };
export function reason(err) {
    return err instanceof Error ? err.message : String(err);
}
export function codeOf(err) {
    return isPlainObject(err) ? err.code : undefined;
}
export const HOOK_TIMEOUT_MS = 3000;
export const ACTION_TIMEOUT_MS = 10_000;
// Install, publish, uninstall and scaffold instances may share one watcher.
// Serialize the filesystem switch and reload by root, not across installations.
const mutations = new Map();
export async function mutateExtensionRoot(root, operation) {
    const resolved = path.resolve(root);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    const previous = mutations.get(key) ?? Promise.resolve();
    const job = previous.then(operation, operation);
    mutations.set(key, job);
    try {
        return await job;
    }
    finally {
        if (mutations.get(key) === job)
            mutations.delete(key);
    }
}
export async function extensionStat(file) {
    try {
        return await fs.promises.lstat(file, { bigint: true });
    }
    catch (err) {
        if (err.code === 'ENOENT')
            return null;
        throw err;
    }
}
export async function extensionTargets(root, id) {
    const paths = ['', '.mjs', '.js'].map(suffix => path.join(root, id + suffix));
    const stats = await Promise.all(paths.map(extensionStat));
    return paths.flatMap((file, i) => {
        const stat = stats[i];
        return stat ? [{ file, stat }] : [];
    });
}
export async function assertExtensionUnchanged(file, prior) {
    const current = await extensionStat(file);
    if (current?.ino !== prior.ino || current.dev !== prior.dev ||
        current.ctimeNs !== prior.ctimeNs || current.mtimeNs !== prior.mtimeNs || current.size !== prior.size) {
        throw new Error('扩展文件已变更，请重新加载后重试');
    }
}
