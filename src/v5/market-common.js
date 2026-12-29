import fs from 'node:fs';
import path from 'node:path';
import { MAX_ZIP_BYTES } from '../extension-zip.js';
import { EXTENSION_CAPABILITIES, normalizeMarketMetadata } from '../extension-modules.js';
import { MARKET_SOURCE_FILE } from '../extensions-loader.js';
import { normalizeLocalExtensionInput } from '../extension-publisher.js';
export function errorDetail(error) {
    return (error instanceof Error && error.message) || String(error);
}
export const SOURCE_FILE = MARKET_SOURCE_FILE;
export const DEFAULT_GITHUB_REGISTRY_URL = 'https://raw.githubusercontent.com/LeisureLake/agy-hakimipara/mods-registry/index.json';
export const DEFAULT_GITEE_REGISTRY_URL = 'https://gitee.com/LeisureLake/agy-hakimipara/raw/mods-registry/index.json';
export const VALID_SOURCE_MODES = Object.freeze(['auto', 'local', 'github', 'gitee', 'custom']);
export const RETRY_MS = 800;
export function isPlainObject(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}
export function isInsideDir(baseDir, targetPath) {
    const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
    return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}
export function isAllowedRemoteUrl(rawUrl) {
    const s = String(rawUrl || '').trim();
    if (!s)
        return false;
    try {
        const u = new URL(s);
        if (u.protocol === 'https:')
            return true;
        if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) {
            return true;
        }
        return false;
    }
    catch {
        return false;
    }
}
export async function readResponseBufferWithLimit(res, onBytes) {
    if (!res.body) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > MAX_ZIP_BYTES)
            throw new Error('安装包体积超过上限');
        onBytes?.(buf.length);
        return buf;
    }
    const chunks = [];
    let got = 0;
    for await (const chunk of res.body) {
        got += chunk.length;
        if (got > MAX_ZIP_BYTES)
            throw new Error('安装包体积超过上限');
        chunks.push(chunk);
        onBytes?.(got);
    }
    return Buffer.concat(chunks);
}
function isTransientNetError(err) {
    return (err instanceof TypeError ||
        (isPlainObject(err) &&
            (err.name === 'TimeoutError' ||
                err.name === 'AbortError' ||
                (isPlainObject(err.cause) && Boolean(err.cause.code)))));
}
export async function withRetry(fn, retryMs = RETRY_MS) {
    try {
        return await fn();
    }
    catch (err) {
        if (!isTransientNetError(err))
            throw err;
        await new Promise((r) => setTimeout(r, retryMs));
        return await fn();
    }
}
// The market queue serializes updates. Never sleep the bridge thread for a file lock.
export async function renameWithWinRetry(src, dst, validate) {
    for (let attempt = 0;; attempt++) {
        // A sharing violation leaves time for another writer to replace the source or destination.
        if (validate)
            await validate();
        try {
            await fs.promises.rename(src, dst);
            return;
        }
        catch (err) {
            const code = err instanceof Error && 'code' in err ? String(err.code) : '';
            if (attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(code))
                throw err;
            await new Promise(resolve => setTimeout(resolve, 40 * (attempt + 1)));
        }
    }
}
export function validCaps(caps = []) {
    return (Array.isArray(caps) &&
        caps.every((c) => typeof c === 'string' && Object.hasOwn(EXTENSION_CAPABILITIES, c.trim().toLowerCase())));
}
export function sameSet(a, b) {
    return (Array.isArray(a) && Array.isArray(b) && a.every((x) => b.includes(x)) && b.every((x) => a.includes(x)));
}
