import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import net from 'node:net';
import { fallbackChannel } from './proxy-discovery.js';
const PROXY_HTTP_AGENTS = new Map();
const PROXY_TLS_TUNNEL_POOL = new Map();
const PROXY_TLS_IDLE_TTL_MS = 30_000;
const PROXY_TLS_MAX_PER_KEY = 6;
const PROXY_TLS_MAX_TOTAL = 32;
let proxyTlsPoolHits = 0;
let proxyTlsPoolMisses = 0;
let proxyTlsPoolReleases = 0;
export function getHttpProxyKeepAliveAgent(proxyParsed) {
    const isHttpsProxy = proxyParsed.protocol === 'https:';
    const key = `${proxyParsed.protocol}//${proxyParsed.host}`;
    let agent = PROXY_HTTP_AGENTS.get(key);
    if (!agent) {
        const Mod = isHttpsProxy ? https : http;
        agent = new Mod.Agent({
            keepAlive: true,
            maxSockets: 16,
            maxFreeSockets: 8,
            keepAliveMsecs: 15_000,
        });
        PROXY_HTTP_AGENTS.set(key, agent);
    }
    return agent;
}
function totalIdleProxyTlsSockets() {
    let sum = 0;
    for (const list of PROXY_TLS_TUNNEL_POOL.values())
        sum += list.length;
    return sum;
}
function evictProxyTlsEntry(poolKey, entry, destroySockets = true) {
    const list = PROXY_TLS_TUNNEL_POOL.get(poolKey);
    if (list) {
        const idx = list.indexOf(entry);
        if (idx >= 0)
            list.splice(idx, 1);
        if (list.length === 0)
            PROXY_TLS_TUNNEL_POOL.delete(poolKey);
    }
    if (entry.idleTimer) {
        clearTimeout(entry.idleTimer);
        entry.idleTimer = null;
    }
    if (entry.onDead) {
        try {
            entry.tlsSocket?.removeListener('close', entry.onDead);
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:evictProxyTlsEntry.removeListener', cause);
        }
        try {
            entry.tlsSocket?.removeListener('error', entry.onDead);
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:evictProxyTlsEntry.removeListener', cause);
        }
        try {
            entry.tlsSocket?.removeListener('end', entry.onDead);
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:evictProxyTlsEntry.removeListener', cause);
        }
        try {
            entry.tunnelSocket?.removeListener('close', entry.onDead);
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:evictProxyTlsEntry.removeListener', cause);
        }
        try {
            entry.tunnelSocket?.removeListener('error', entry.onDead);
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:evictProxyTlsEntry.removeListener', cause);
        }
    }
    if (destroySockets) {
        try {
            entry.tlsSocket?.destroy();
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:evictProxyTlsEntry.destroy', cause);
        }
        try {
            entry.tunnelSocket?.destroy();
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:evictProxyTlsEntry.destroy', cause);
        }
    }
}
export function acquirePooledProxyTlsSocket(poolKey) {
    const list = PROXY_TLS_TUNNEL_POOL.get(poolKey);
    while (list && list.length > 0) {
        const entry = list.pop();
        if (list.length === 0)
            PROXY_TLS_TUNNEL_POOL.delete(poolKey);
        evictProxyTlsEntry(poolKey, entry, false);
        const { tlsSocket, tunnelSocket } = entry;
        if (tlsSocket &&
            !tlsSocket.destroyed &&
            tlsSocket.writable &&
            tlsSocket.readable &&
            tunnelSocket &&
            !tunnelSocket.destroyed) {
            proxyTlsPoolHits += 1;
            return { tlsSocket, tunnelSocket, reused: true };
        }
        try {
            tlsSocket?.destroy();
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:acquirePooledProxyTlsSocket.destroy', cause);
        }
        try {
            tunnelSocket?.destroy();
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:acquirePooledProxyTlsSocket.destroy', cause);
        }
    }
    proxyTlsPoolMisses += 1;
    return null;
}
export function releasePooledProxyTlsSocket(poolKey, tlsSocket, tunnelSocket) {
    if (!poolKey ||
        !tlsSocket ||
        tlsSocket.destroyed ||
        !tlsSocket.writable ||
        !tlsSocket.readable ||
        !tunnelSocket ||
        tunnelSocket.destroyed) {
        try {
            tlsSocket?.destroy();
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:releasePooledProxyTlsSocket.destroy', cause);
        }
        try {
            tunnelSocket?.destroy();
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:releasePooledProxyTlsSocket.destroy', cause);
        }
        return false;
    }
    while (totalIdleProxyTlsSockets() >= PROXY_TLS_MAX_TOTAL) {
        const oldestKey = PROXY_TLS_TUNNEL_POOL.keys().next().value;
        const oldestList = oldestKey ? PROXY_TLS_TUNNEL_POOL.get(oldestKey) : null;
        if (!oldestList || oldestList.length === 0)
            break;
        evictProxyTlsEntry(oldestKey, oldestList[0], true);
    }
    let list = PROXY_TLS_TUNNEL_POOL.get(poolKey);
    if (!list) {
        list = [];
        PROXY_TLS_TUNNEL_POOL.set(poolKey, list);
    }
    while (list.length >= PROXY_TLS_MAX_PER_KEY) {
        evictProxyTlsEntry(poolKey, list[0], true);
    }
    tlsSocket.removeAllListeners('error');
    const entry = { tlsSocket, tunnelSocket, idleTimer: null, onDead: null };
    entry.onDead = () => evictProxyTlsEntry(poolKey, entry, true);
    entry.idleTimer = setTimeout(() => evictProxyTlsEntry(poolKey, entry, true), PROXY_TLS_IDLE_TTL_MS);
    entry.idleTimer.unref?.();
    tlsSocket.once('close', entry.onDead);
    tlsSocket.once('error', entry.onDead);
    tlsSocket.once('end', entry.onDead);
    tunnelSocket.once('close', entry.onDead);
    tunnelSocket.once('error', entry.onDead);
    tlsSocket.unref?.();
    tunnelSocket.unref?.();
    list.push(entry);
    proxyTlsPoolReleases += 1;
    return true;
}
export function getProxyTunnelPoolStats() {
    return {
        idleHttpsSockets: totalIdleProxyTlsSockets(),
        originBuckets: PROXY_TLS_TUNNEL_POOL.size,
        httpProxyAgents: PROXY_HTTP_AGENTS.size,
        hits: proxyTlsPoolHits,
        misses: proxyTlsPoolMisses,
        releases: proxyTlsPoolReleases,
    };
}
export function clearProxyTunnelPool() {
    for (const [k, list] of [...PROXY_TLS_TUNNEL_POOL.entries()]) {
        for (const entry of [...list]) {
            evictProxyTlsEntry(k, entry, true);
        }
    }
    PROXY_TLS_TUNNEL_POOL.clear();
    for (const agent of PROXY_HTTP_AGENTS.values()) {
        try {
            agent.destroy();
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:clearProxyTunnelPool.destroy', cause);
        }
    }
    PROXY_HTTP_AGENTS.clear();
    proxyTlsPoolHits = 0;
    proxyTlsPoolMisses = 0;
    proxyTlsPoolReleases = 0;
}
