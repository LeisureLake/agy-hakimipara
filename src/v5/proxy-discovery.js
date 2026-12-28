import net from 'node:net';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { execFileSync } from 'node:child_process';
export { fallbackChannel };
export const DEFAULT_NO_PROXY_LIST = Object.freeze(['127.0.0.1', 'localhost', '::1', '0.0.0.0', '*.local']);
const SYSTEM_PROXY_CACHE_TTL_MS = 30_000;
let cachedSystemProxy = null;
let cachedSystemProxyAt = 0;
// 记录每个 env 对象由本模块自动注入的代理 URL，以便用户在系统代理关闭后能及时清理
const autoInjectedProxyMap = new WeakMap();
function normalizeSingleProxyEndpoint(rawEntry, defaultScheme = 'http') {
    const raw = String(rawEntry || '').trim();
    if (!raw)
        return '';
    if (/^(?:socks\d*[a-z]*|ftp):\/\//i.test(raw))
        return '';
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `${defaultScheme}://${raw}`;
    let parsed;
    try {
        parsed = new URL(withScheme);
    }
    catch {
        return '';
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
        return '';
    if (!parsed.hostname || !parsed.port)
        return '';
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535)
        return '';
    const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '');
    if (!cleanHost)
        return '';
    const hostAuthority = net.isIP(cleanHost) === 6 ? `[${cleanHost}]` : cleanHost;
    const authPrefix = parsed.username
        ? `${encodeURIComponent(decodeURIComponent(parsed.username))}${parsed.password ? `:${encodeURIComponent(decodeURIComponent(parsed.password))}` : ''}@`
        : '';
    return `${parsed.protocol}//${authPrefix}${hostAuthority}:${portNum}`;
}
/**
 * 解析 Windows ProxyServer 或常规代理配置字符串，归一化为 `http(s)://host:port`；
 * 支持：
 * - `127.0.0.1:7897`
 * - `http://127.0.0.1:7897`
 * - `http=127.0.0.1:7897;https=127.0.0.1:7897;socks=127.0.0.1:7898`
 */
export function parseWindowsProxyServer(rawProxyServer) {
    const raw = String(rawProxyServer || '').trim();
    if (!raw)
        return '';
    if (raw.includes('=') || raw.includes(';')) {
        const parts = raw
            .split(';')
            .map((s) => s.trim())
            .filter(Boolean);
        const kv = new Map();
        const bare = [];
        for (const part of parts) {
            const eqIdx = part.indexOf('=');
            if (eqIdx > 0) {
                const key = part.slice(0, eqIdx).trim().toLowerCase();
                const val = part.slice(eqIdx + 1).trim();
                if (val)
                    kv.set(key, val);
            }
            else {
                bare.push(part);
            }
        }
        for (const proto of ['https', 'http']) {
            if (!kv.has(proto))
                continue;
            // 注意：Windows `https=127.0.0.1:7897` 表示“HTTPS 流量走这个 HTTP CONNECT 代理”，代理本身协议仍默认 http
            const normalized = normalizeSingleProxyEndpoint(kv.get(proto), 'http');
            if (normalized)
                return normalized;
        }
        for (const item of bare) {
            const normalized = normalizeSingleProxyEndpoint(item, 'http');
            if (normalized)
                return normalized;
        }
        return '';
    }
    return normalizeSingleProxyEndpoint(raw, 'http');
}
export function parseNoProxyList(rawList) {
    const items = Array.isArray(rawList) ? rawList : String(rawList || '').split(/[,;\s]+/);
    const seen = new Set();
    const out = [];
    for (const item of items) {
        const clean = String(item || '')
            .trim()
            .toLowerCase();
        if (!clean || seen.has(clean))
            continue;
        seen.add(clean);
        out.push(clean);
    }
    return out;
}
export function mergeNoProxyLists(...lists) {
    const seen = new Set();
    const out = [];
    for (const list of lists) {
        for (const entry of parseNoProxyList(list)) {
            if (seen.has(entry))
                continue;
            seen.add(entry);
            out.push(entry);
        }
    }
    return out;
}
function isLocalOrPrivateLiteralHost(hostname) {
    const h = String(hostname || '')
        .trim()
        .toLowerCase()
        .replace(/^\[|\]$/g, '');
    if (!h)
        return true;
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local'))
        return true;
    const ipFamily = net.isIP(h);
    if (ipFamily === 4) {
        const parts = h.split('.').map(Number);
        if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0)
            return true;
        if (parts[0] === 169 && parts[1] === 254)
            return true;
        if (parts[0] === 192 && parts[1] === 168)
            return true;
        if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
            return true;
        return false;
    }
    if (ipFamily === 6) {
        if (h === '::1' || h === '::' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) {
            return true;
        }
        if (h.startsWith('::ffff:')) {
            return isLocalOrPrivateLiteralHost(h.slice(7));
        }
    }
    return false;
}
function matchNoProxyRule(hostname, port, rule) {
    const r = String(rule || '')
        .trim()
        .toLowerCase();
    if (!r)
        return false;
    if (r === '*')
        return true;
    if (r === '<local>')
        return !hostname.includes('.');
    let ruleHost = r;
    let rulePort = '';
    const bracketPort = r.match(/^\[([^\]]+)\]:(\d+)$/);
    if (bracketPort) {
        ruleHost = bracketPort[1];
        rulePort = bracketPort[2];
    }
    else if (!r.includes('::') && /^[^:]+:\d+$/.test(r)) {
        const idx = r.lastIndexOf(':');
        ruleHost = r.slice(0, idx);
        rulePort = r.slice(idx + 1);
    }
    if (rulePort && port && String(port) !== rulePort)
        return false;
    const cleanRuleHost = ruleHost.replace(/^\[|\]$/g, '');
    if (!cleanRuleHost)
        return false;
    if (cleanRuleHost.startsWith('*.')) {
        const suffix = cleanRuleHost.slice(2);
        return hostname === suffix || hostname.endsWith(`.${suffix}`);
    }
    if (cleanRuleHost.startsWith('.')) {
        const suffix = cleanRuleHost.slice(1);
        return hostname === suffix || hostname.endsWith(`.${suffix}`);
    }
    if (cleanRuleHost.includes('*')) {
        const escaped = cleanRuleHost.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
        return new RegExp(`^${escaped}$`, 'i').test(hostname);
    }
    return hostname === cleanRuleHost;
}
/**
 * 判断目标 URL 是否应当绕过代理（本地回环、私有 IP、*.local 及自定义 NO_PROXY 始终直连）。
 */
export function shouldBypassProxy(targetUrl, noProxyList = DEFAULT_NO_PROXY_LIST) {
    let url;
    try {
        url = targetUrl instanceof URL ? targetUrl : new URL(String(targetUrl || '').trim());
    }
    catch {
        return true;
    }
    const hostname = String(url.hostname || '')
        .toLowerCase()
        .replace(/^\[|\]$/g, '')
        .replace(/\.$/, '');
    if (!hostname)
        return true;
    if (isLocalOrPrivateLiteralHost(hostname))
        return true;
    const port = url.port || (url.protocol === 'https:' ? '443' : url.protocol === 'http:' ? '80' : '');
    const rules = mergeNoProxyLists(DEFAULT_NO_PROXY_LIST, noProxyList);
    for (const rule of rules) {
        if (matchNoProxyRule(hostname, port, rule))
            return true;
    }
    return false;
}
function readWindowsRegistrySystemProxy() {
    try {
        const out = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'], { encoding: 'utf8', timeout: 1500, windowsHide: true });
        const enableMatch = out.match(/^\s*ProxyEnable\s+REG_DWORD\s+(0x[0-9a-f]+|\d+)/im);
        if (!enableMatch)
            return null;
        const enabledVal = Number.parseInt(enableMatch[1], enableMatch[1].startsWith('0x') ? 16 : 10);
        if (enabledVal !== 1)
            return null;
        const serverMatch = out.match(/^\s*ProxyServer\s+REG_(?:SZ|EXPAND_SZ)\s+(.+)$/im);
        const proxyUrl = parseWindowsProxyServer(serverMatch ? serverMatch[1] : '');
        if (!proxyUrl)
            return null;
        const overrideMatch = out.match(/^\s*ProxyOverride\s+REG_(?:SZ|EXPAND_SZ)\s+(.+)$/im);
        const noProxy = mergeNoProxyLists(DEFAULT_NO_PROXY_LIST, overrideMatch ? overrideMatch[1] : '');
        return { proxyUrl, noProxy, source: 'windows-registry' };
    }
    catch {
        return null;
    }
}
function readMacOsSystemProxy() {
    try {
        const out = execFileSync('scutil', ['--proxy'], { encoding: 'utf8', timeout: 1500, windowsHide: true });
        const getVal = (key) => {
            const m = out.match(new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, 'im'));
            return m ? m[1].trim() : '';
        };
        const parseProto = (enableKey, hostKey, portKey) => {
            if (getVal(enableKey) !== '1')
                return '';
            const host = getVal(hostKey);
            const port = getVal(portKey);
            if (!host || !port)
                return '';
            return normalizeSingleProxyEndpoint(`${host}:${port}`, 'http');
        };
        const proxyUrl = parseProto('HTTPSEnable', 'HTTPSProxy', 'HTTPSPort') ||
            parseProto('HTTPEnable', 'HTTPProxy', 'HTTPPort');
        if (!proxyUrl)
            return null;
        const exceptions = [];
        const exBlock = out.match(/ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)\}/i);
        if (exBlock) {
            for (const line of exBlock[1].split(/\r?\n/)) {
                const item = line.match(/^\s*\d+\s*:\s*(.+)$/);
                if (item && item[1])
                    exceptions.push(item[1].trim());
            }
        }
        return {
            proxyUrl,
            noProxy: mergeNoProxyLists(DEFAULT_NO_PROXY_LIST, exceptions),
            source: 'macos-scutil',
        };
    }
    catch {
        return null;
    }
}
function readExplicitEnvProxy(env) {
    if (!env || typeof env !== 'object')
        return null;
    const raw = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || '';
    const autoInjected = autoInjectedProxyMap.get(env);
    if (autoInjected && raw === autoInjected) {
        return null;
    }
    const proxyUrl = parseWindowsProxyServer(raw);
    if (!proxyUrl)
        return null;
    const rawNoProxy = env.NO_PROXY || env.no_proxy || '';
    return {
        proxyUrl,
        noProxy: mergeNoProxyLists(DEFAULT_NO_PROXY_LIST, rawNoProxy),
        source: 'env',
    };
}
/**
 * 探测当前系统有效 HTTP/HTTPS 代理配置：
 * 1. 优先保留用户显式设置的环境变量代理；
 * 2. Windows 自动读取 `HKCU\...\Internet Settings`（ProxyEnable=1）；
 * 3. macOS 自动读取 `scutil --proxy`；
 * 4. 带有 30 秒 TTL 缓存，永不抛异常。
 */
export function detectSystemProxy({ force = false, env = process.env, platform = process.platform } = {}) {
    const fromEnv = readExplicitEnvProxy(env);
    if (fromEnv)
        return fromEnv;
    const isDefaultTarget = env === process.env && platform === process.platform;
    const now = Date.now();
    if (isDefaultTarget &&
        !force &&
        cachedSystemProxy &&
        now - cachedSystemProxyAt < SYSTEM_PROXY_CACHE_TTL_MS) {
        return {
            proxyUrl: cachedSystemProxy.proxyUrl,
            noProxy: [...cachedSystemProxy.noProxy],
            source: cachedSystemProxy.source,
        };
    }
    let detected = null;
    if (platform === 'win32') {
        detected = readWindowsRegistrySystemProxy();
    }
    else if (platform === 'darwin') {
        detected = readMacOsSystemProxy();
    }
    const result = detected || {
        proxyUrl: '',
        noProxy: [...DEFAULT_NO_PROXY_LIST],
        source: 'none',
    };
    if (isDefaultTarget) {
        cachedSystemProxy = {
            proxyUrl: result.proxyUrl,
            noProxy: [...result.noProxy],
            source: result.source,
        };
        cachedSystemProxyAt = now;
    }
    return result;
}
export function resetSystemProxyCache() {
    cachedSystemProxy = null;
    cachedSystemProxyAt = 0;
}
/**
 * 将系统代理安全写入目标环境变量对象（默认 `process.env` 或子进程 `env`）：
 * - 不覆盖用户显式设置的 `HTTP_PROXY`/`HTTPS_PROXY`；
 * - 始终将 `127.0.0.1,localhost,::1,*.local` 写入 `NO_PROXY`；
 * - 若系统代理已关闭且此前由本模块自动写入，则自动清理残留变量。
 */
export function applySystemProxyToEnv(targetEnv = process.env, { includeNodeUseEnvProxy = true, force = false, detected = null, } = {}) {
    if (!targetEnv || typeof targetEnv !== 'object') {
        return { applied: false, proxyUrl: '', source: 'none' };
    }
    const explicitEnv = readExplicitEnvProxy(targetEnv);
    if (explicitEnv) {
        const mergedNoProxy = mergeNoProxyLists(DEFAULT_NO_PROXY_LIST, targetEnv.NO_PROXY || targetEnv.no_proxy || '').join(',');
        targetEnv.NO_PROXY = mergedNoProxy;
        targetEnv.no_proxy = mergedNoProxy;
        if (includeNodeUseEnvProxy && !targetEnv.NODE_USE_ENV_PROXY) {
            targetEnv.NODE_USE_ENV_PROXY = '1';
        }
        return { applied: false, proxyUrl: explicitEnv.proxyUrl, source: 'env' };
    }
    const info = detected || detectSystemProxy({ force, env: targetEnv });
    if (info?.proxyUrl) {
        const mergedNoProxy = mergeNoProxyLists(DEFAULT_NO_PROXY_LIST, info.noProxy || [], targetEnv.NO_PROXY || targetEnv.no_proxy || '').join(',');
        targetEnv.HTTP_PROXY = info.proxyUrl;
        targetEnv.HTTPS_PROXY = info.proxyUrl;
        targetEnv.http_proxy = info.proxyUrl;
        targetEnv.https_proxy = info.proxyUrl;
        targetEnv.NO_PROXY = mergedNoProxy;
        targetEnv.no_proxy = mergedNoProxy;
        if (includeNodeUseEnvProxy && !targetEnv.NODE_USE_ENV_PROXY) {
            targetEnv.NODE_USE_ENV_PROXY = '1';
        }
        autoInjectedProxyMap.set(targetEnv, info.proxyUrl);
        return { applied: true, proxyUrl: info.proxyUrl, source: info.source };
    }
    const prevAuto = autoInjectedProxyMap.get(targetEnv);
    if (prevAuto) {
        for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) {
            if (targetEnv[key] === prevAuto)
                delete targetEnv[key];
        }
        autoInjectedProxyMap.delete(targetEnv);
    }
    return { applied: false, proxyUrl: '', source: 'none' };
}
