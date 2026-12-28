import net from 'node:net';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { detectSystemProxy } from '../system-proxy.js';
export { fallbackChannel };
import { parseEmbeddedIpv4 } from './public-video-request.js';
export { isPrivateIp } from './public-video-request.js';
const PROXY_ENV_KEYS = [
    'HTTPS_PROXY',
    'https_proxy',
    'HTTP_PROXY',
    'http_proxy',
    'ALL_PROXY',
    'all_proxy',
    'GLOBAL_AGENT_HTTPS_PROXY',
    'GLOBAL_AGENT_HTTP_PROXY',
    'GLOBAL_AGENT_ALL_PROXY',
    'ANTIGRAVITY_PROXY',
    'PROXY_URL',
];
let lastForcedProxyDetectAt = 0;
function normalizePeerIpForMatch(rawHostOrIp) {
    let h = String(rawHostOrIp || '')
        .trim()
        .toLowerCase()
        .replace(/^\[|\]$/g, '');
    if (!h)
        return '';
    const zoneIdx = h.indexOf('%');
    if (zoneIdx >= 0)
        h = h.slice(0, zoneIdx);
    const embedded = parseEmbeddedIpv4(h);
    if (embedded)
        return embedded;
    if (net.isIP(h) === 6) {
        try {
            return new URL(`http://[${h}]/`).hostname.slice(1, -1);
        }
        catch {
            return h;
        }
    }
    return h;
}
export function isLoopbackHostOrIp(hostOrIp) {
    const h = normalizePeerIpForMatch(hostOrIp);
    return h === 'localhost' || h === '::1' || h.startsWith('127.');
}
function parseProxyEndpointSpecs(rawVal) {
    const text = String(rawVal || '').trim();
    if (!text)
        return [];
    const out = [];
    const segments = text.includes(';') ? text.split(';') : [text];
    for (let seg of segments) {
        seg = seg.trim();
        if (!seg)
            continue;
        const eqIdx = seg.indexOf('=');
        if (eqIdx > 0 && !seg.slice(0, eqIdx).includes('://')) {
            seg = seg.slice(eqIdx + 1).trim();
        }
        if (!seg)
            continue;
        const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(seg) ? seg : `http://${seg}`;
        try {
            const u = new URL(withScheme);
            const host = normalizePeerIpForMatch(u.hostname);
            const defaultPort = u.protocol === 'https:' ? 443 : u.protocol.startsWith('socks') ? 1080 : 80;
            const port = u.port ? Number(u.port) : defaultPort;
            if (host && Number.isInteger(port) && port >= 1 && port <= 65535) {
                out.push({ host, port });
            }
        }
        catch (cause) {
            // ignore malformed proxy entry
            fallbackChannel.publish('safe-fetch:lookup:parseProxyEndpointSpecs.URL', cause);
        }
    }
    return out;
}
function collectConfiguredProxyEndpoints({ proxyUrls = null, detectProxy = detectSystemProxy, env = process.env, forceRefresh = false, } = {}) {
    const rawCandidates = [];
    if (Array.isArray(proxyUrls)) {
        rawCandidates.push(...proxyUrls);
    }
    else {
        try {
            const sys = typeof detectProxy === 'function' ? detectProxy(forceRefresh ? { force: true } : undefined) : null;
            if (sys?.proxyUrl)
                rawCandidates.push(sys.proxyUrl);
        }
        catch (cause) {
            fallbackChannel.publish('safe-fetch:fallback:collectConfiguredProxyEndpoints.detectProxy', cause);
        }
        if (env && typeof env === 'object') {
            for (const k of PROXY_ENV_KEYS) {
                if (env[k])
                    rawCandidates.push(env[k]);
            }
        }
    }
    const seen = new Set();
    const endpoints = [];
    for (const raw of rawCandidates) {
        for (const ep of parseProxyEndpointSpecs(raw)) {
            const key = `${ep.host}:${ep.port}`;
            if (!seen.has(key)) {
                seen.add(key);
                endpoints.push(ep);
            }
        }
    }
    return endpoints;
}
/**
 * 判断被外部代理注入（如 Antigravity 父进程 `--import` 代理 hook 或 `NODE_USE_ENV_PROXY`）
 * 接管的出站 Socket 对端 `(remoteAddress, remotePort)` 是否精确匹配当前已配置的本机/显式代理端点。
 *
 * 安全性前提：调用 `attemptOnce` 前 `validateFetchUrl` 与 `resolveSafeAddresses` 已对目标 URL
 * 及每一跳重定向完成公网域名/IP 校验；此处仅放行精确命中「已配置代理 Host + Port」的代理跳板连接，
 * 任何其他本机端口（如 3120/3000/6379）或未配置内网 IP 仍会被 SSRF 锁立即阻断。
 */
export function isTrustedProxyPeer(remoteAddress, remotePort, opts = {}) {
    const peerIp = normalizePeerIpForMatch(remoteAddress);
    const peerPort = Number(remotePort);
    if (!peerIp || !Number.isInteger(peerPort) || peerPort < 1 || peerPort > 65535) {
        return false;
    }
    const matchesEndpoints = (endpoints) => {
        for (const ep of endpoints) {
            if (ep.port !== peerPort)
                continue;
            if (isLoopbackHostOrIp(ep.host) && isLoopbackHostOrIp(peerIp))
                return true;
            if (ep.host === peerIp)
                return true;
        }
        return false;
    };
    if (matchesEndpoints(collectConfiguredProxyEndpoints({ ...opts, forceRefresh: false }))) {
        return true;
    }
    if (!Array.isArray(opts.proxyUrls) && Date.now() - lastForcedProxyDetectAt >= 2000) {
        lastForcedProxyDetectAt = Date.now();
        if (matchesEndpoints(collectConfiguredProxyEndpoints({ ...opts, forceRefresh: true }))) {
            return true;
        }
    }
    return false;
}
