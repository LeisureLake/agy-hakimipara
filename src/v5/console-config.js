import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import net from 'node:net';
import { CODE_ROOT, resolveDataDir } from '../runtime-paths.js';
import { fallbackChannel } from './console-browser.js';
let fpCacheKey = '';
let fpCacheVal = { version: '', selfSha: '' };
export function readConsoleDiskFingerprint(codeRoot = CODE_ROOT) {
    const pkgPath = path.join(codeRoot, 'package.json');
    const selfPath = path.join(codeRoot, 'src', 'mcp-console-app.js');
    if (codeRoot === CODE_ROOT) {
        try {
            const ps = fs.statSync(pkgPath);
            const ss = fs.statSync(selfPath);
            const statKey = `${ps.mtimeMs}:${ps.size}|${ss.mtimeMs}:${ss.size}`;
            if (statKey === fpCacheKey && fpCacheVal.version && fpCacheVal.selfSha) {
                return fpCacheVal;
            }
            const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
            const version = String(pkg?.version || '').trim();
            const selfSha = crypto
                .createHash('sha256')
                .update(fs.readFileSync(selfPath))
                .digest('hex')
                .slice(0, 12);
            if (version && selfSha) {
                fpCacheKey = statKey;
                fpCacheVal = { version, selfSha };
            }
            return { version, selfSha };
        }
        catch (cause) {
            fallbackChannel.publish('mcp-console-app:write:readConsoleDiskFingerprint.update', cause);
        }
    }
    let version = '';
    let selfSha = '';
    try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        version = String(pkg?.version || '').trim();
    }
    catch (cause) {
        fallbackChannel.publish('mcp-console-app:lookup:readConsoleDiskFingerprint.parse', cause);
    }
    try {
        selfSha = crypto.createHash('sha256').update(fs.readFileSync(selfPath)).digest('hex').slice(0, 12);
    }
    catch (cause) {
        fallbackChannel.publish('mcp-console-app:write:readConsoleDiskFingerprint.update', cause);
    }
    return { version, selfSha };
}
export function getPluginVersion() {
    const fp = readConsoleDiskFingerprint(CODE_ROOT);
    if (fp?.version)
        return fp.version;
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(CODE_ROOT, 'package.json'), 'utf8'));
        const ver = String(pkg?.version || '').trim();
        return ver || '3.0.7';
    }
    catch {
        return '3.0.7';
    }
}
function loadRuntimeConfig() {
    try {
        const raw = fs.readFileSync(path.join(resolveDataDir(), 'config.json'), 'utf8').replace(/^\uFEFF/, '');
        return JSON.parse(raw);
    }
    catch {
        return {};
    }
}
export function getBridgePort(cfg = loadRuntimeConfig()) {
    const p = Number(cfg?.consolePort);
    return Number.isInteger(p) && p > 0 ? p : 3120;
}
export function readConsoleToken(cfg = loadRuntimeConfig()) {
    const explicit = String(cfg?.consoleToken || '').trim();
    if (/^[A-Za-z0-9_-]{16,128}$/.test(explicit))
        return explicit;
    try {
        return fs.readFileSync(path.join(resolveDataDir(), 'state', 'console-token'), 'utf8').trim();
    }
    catch {
        return '';
    }
}
export function isChildCliConsoleMcp(env = process.env) {
    const flag = String(env?.QQ_CAT_CHILD_CLI || '').trim().toLowerCase();
    if (flag === '1' || flag === 'true' || flag === 'yes')
        return true;
    return Boolean(String(env?.QQ_BRIDGE_SELF_KEY || '').trim() || String(env?.QQ_BRIDGE_AGENT_TOKEN || '').trim());
}
export function isPortOpen(port, host = '127.0.0.1', timeoutMs = 350) {
    return new Promise((resolve) => {
        const sock = net.createConnection({ host, port });
        let settled = false;
        const done = (ok) => {
            if (settled)
                return;
            settled = true;
            try {
                sock.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('mcp-console-app:cleanup:done.destroy', cause);
            }
            resolve(ok);
        };
        sock.setTimeout(timeoutMs);
        sock.on('connect', () => done(true));
        sock.on('timeout', () => done(false));
        sock.on('error', () => done(false));
    });
}
