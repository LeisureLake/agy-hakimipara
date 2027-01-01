import tls from 'node:tls';
import net from 'node:net';
import https from 'node:https';
import http from 'node:http';
import { fallbackChannel, DEFAULT_NO_PROXY_LIST, parseWindowsProxyServer, mergeNoProxyLists, detectSystemProxy, shouldBypassProxy, } from './v5/proxy-discovery.js';
import { getHttpProxyKeepAliveAgent, acquirePooledProxyTlsSocket, releasePooledProxyTlsSocket, clearProxyTunnelPool, } from './v5/proxy-pool.js';
import { Readable } from 'node:stream';
export { DEFAULT_NO_PROXY_LIST, parseWindowsProxyServer, parseNoProxyList, shouldBypassProxy, detectSystemProxy, resetSystemProxyCache, applySystemProxyToEnv, } from './v5/proxy-discovery.js';
export { getProxyTunnelPoolStats, clearProxyTunnelPool } from './v5/proxy-pool.js';
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUSES = new Set([204, 205, 304]);
function encodeProxyAuthorization(proxyParsed) {
    if (!proxyParsed.username && !proxyParsed.password)
        return '';
    const user = decodeURIComponent(proxyParsed.username || '');
    const pass = decodeURIComponent(proxyParsed.password || '');
    return `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
}
/**
 * 向 HTTP/HTTPS 代理发送 CONNECT 隧道握手并返回建立好的底层 socket。
 */
export function openProxyTunnel({ proxyUrl, targetHost, targetPort, timeoutMs = 8000, signal = null, }) {
    return new Promise((resolve, reject) => {
        let proxyParsed;
        try {
            proxyParsed = new URL(String(proxyUrl || '').trim());
        }
        catch {
            reject(new Error('代理地址格式无效'));
            return;
        }
        const cleanTargetHost = String(targetHost || '').replace(/^\[|\]$/g, '');
        const portNum = Number(targetPort) || 443;
        const authority = `${net.isIP(cleanTargetHost) === 6 ? `[${cleanTargetHost}]` : cleanTargetHost}:${portNum}`;
        const proxyMod = proxyParsed.protocol === 'https:' ? https : http;
        const headers = { Host: authority };
        const proxyAuth = encodeProxyAuthorization(proxyParsed);
        if (proxyAuth)
            headers['Proxy-Authorization'] = proxyAuth;
        let settled = false;
        let req = null;
        let timer = null;
        const cleanup = () => {
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }
            if (signal) {
                try {
                    signal.removeEventListener('abort', onAbort);
                }
                catch (cause) {
                    fallbackChannel.publish('system-proxy:cleanup:cleanup.removeEventListener', cause);
                }
            }
        };
        const fail = (err, markProxyTransport = true) => {
            if (settled)
                return;
            settled = true;
            cleanup();
            if (markProxyTransport && err && typeof err === 'object') {
                err.isProxyConnectError = true;
            }
            try {
                req?.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('system-proxy:cleanup:fail.destroy', cause);
            }
            reject(err);
        };
        const onAbort = () => {
            fail(new DOMException('The operation was aborted.', 'AbortError'), false);
        };
        if (signal?.aborted) {
            onAbort();
            return;
        }
        if (signal) {
            signal.addEventListener('abort', onAbort, { once: true });
        }
        timer = setTimeout(() => {
            fail(new Error(`连接代理超时(${timeoutMs}ms): ${proxyParsed.host}`));
        }, Math.max(500, Number(timeoutMs) || 8000));
        try {
            req = proxyMod.request({
                host: proxyParsed.hostname.replace(/^\[|\]$/g, ''),
                port: Number(proxyParsed.port) || (proxyParsed.protocol === 'https:' ? 443 : 80),
                method: 'CONNECT',
                path: authority,
                headers,
                agent: false,
            });
        }
        catch (err) {
            fail(err);
            return;
        }
        req.on('connect', (res, socket, head) => {
            if (settled) {
                try {
                    socket?.destroy();
                }
                catch (cause) {
                    fallbackChannel.publish('system-proxy:cleanup:openProxyTunnel.destroy', cause);
                }
                return;
            }
            if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
                try {
                    socket?.destroy();
                }
                catch (cause) {
                    fallbackChannel.publish('system-proxy:cleanup:openProxyTunnel.destroy', cause);
                }
                fail(new Error(`代理 CONNECT 握手失败 (HTTP ${res.statusCode})`));
                return;
            }
            settled = true;
            cleanup();
            if (head && head.length > 0 && socket) {
                socket.unshift(head);
            }
            resolve(socket);
        });
        req.on('error', (err) => fail(err));
        req.end();
    });
}
function normalizeInitHeaders(rawHeaders) {
    const out = {};
    if (!rawHeaders)
        return out;
    const h = new Headers(rawHeaders);
    h.forEach((value, key) => {
        out[key] = value;
    });
    return out;
}
export async function normalizeBodyWithContentType(body) {
    if (body === undefined || body === null)
        return { buffer: null, contentType: '' };
    if (typeof body === 'string')
        return { buffer: Buffer.from(body, 'utf8'), contentType: '' };
    if (Buffer.isBuffer(body))
        return { buffer: body, contentType: '' };
    if (body instanceof ArrayBuffer)
        return { buffer: Buffer.from(body), contentType: '' };
    if (ArrayBuffer.isView(body)) {
        return { buffer: Buffer.from(body.buffer, body.byteOffset, body.byteLength), contentType: '' };
    }
    const tag = Reflect.get(body, Symbol.toStringTag);
    if ((typeof FormData !== 'undefined' && body instanceof FormData) ||
        tag === 'FormData' ||
        (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) ||
        tag === 'URLSearchParams') {
        const encoded = new Response(body);
        const contentType = encoded.headers.get('content-type') || '';
        const buffer = Buffer.from(await encoded.arrayBuffer());
        return { buffer, contentType };
    }
    if ('arrayBuffer' in body && typeof body.arrayBuffer === 'function') {
        const contentType = typeof body.type === 'string' ? body.type : '';
        return { buffer: Buffer.from(await body.arrayBuffer()), contentType };
    }
    if (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream) {
        const encoded = new Response(body);
        return { buffer: Buffer.from(await encoded.arrayBuffer()), contentType: '' };
    }
    return { buffer: Buffer.from(String(body), 'utf8'), contentType: '' };
}
function incomingHeadersToFetchHeaders(rawHeaders) {
    const headers = new Headers();
    if (!rawHeaders || typeof rawHeaders !== 'object')
        return headers;
    for (const [k, v] of Object.entries(rawHeaders)) {
        if (v === undefined)
            continue;
        if (Array.isArray(v)) {
            for (const item of v)
                headers.append(k, String(item));
        }
        else {
            headers.set(k, String(v));
        }
    }
    return headers;
}
async function prepareProxyRequest(targetUrl, init, proxyUrl) {
    const proxyParsed = new URL(proxyUrl);
    const method = String(init?.method || 'GET').toUpperCase();
    const signal = init?.signal || null;
    if (signal?.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
    }
    const reqHeaders = normalizeInitHeaders(init?.headers);
    if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'connection')) {
        reqHeaders.connection = 'close';
    }
    const { buffer: bodyBuf, contentType: autoContentType } = method === 'GET' || method === 'HEAD'
        ? { buffer: null, contentType: '' }
        : await normalizeBodyWithContentType(init?.body);
    if (autoContentType && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-type')) {
        reqHeaders['content-type'] = autoContentType;
    }
    if (bodyBuf && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-length')) {
        reqHeaders['content-length'] = String(bodyBuf.byteLength);
    }
    return { targetUrl, proxyUrl, proxyParsed, method, signal, reqHeaders, bodyBuf };
}
function sendPlainHttp({ targetUrl, proxyParsed, method, signal, reqHeaders, bodyBuf }) {
    const proxyAuth = encodeProxyAuthorization(proxyParsed);
    if (proxyAuth && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'proxy-authorization')) {
        reqHeaders['proxy-authorization'] = proxyAuth;
    }
    if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'host')) {
        reqHeaders.host = targetUrl.host;
    }
    const proxyMod = proxyParsed.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
        let settled = false;
        let req = null;
        let activeRes = null;
        const cleanup = () => {
            if (signal) {
                try {
                    signal.removeEventListener('abort', onAbort);
                }
                catch (cause) {
                    fallbackChannel.publish('system-proxy:cleanup:cleanup.removeEventListener', cause);
                }
            }
        };
        const fail = (err, markProxyTransport = false) => {
            if (settled)
                return;
            settled = true;
            cleanup();
            if (markProxyTransport && err && typeof err === 'object') {
                err.isProxyConnectError = true;
            }
            try {
                req?.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('system-proxy:cleanup:fail.destroy', cause);
            }
            reject(err);
        };
        const onAbort = () => {
            const abortErr = new DOMException('The operation was aborted.', 'AbortError');
            if (!settled) {
                fail(abortErr, false);
                return;
            }
            cleanup();
            try {
                activeRes?.destroy(abortErr);
            }
            catch (cause) {
                fallbackChannel.publish('system-proxy:cleanup:onAbort.destroy', cause);
            }
            try {
                req?.destroy(abortErr);
            }
            catch (cause) {
                fallbackChannel.publish('system-proxy:cleanup:onAbort.destroy', cause);
            }
        };
        if (signal)
            signal.addEventListener('abort', onAbort, { once: true });
        try {
            req = proxyMod.request({
                host: proxyParsed.hostname.replace(/^\[|\]$/g, ''),
                port: Number(proxyParsed.port) || (proxyParsed.protocol === 'https:' ? 443 : 80),
                method,
                path: targetUrl.toString(),
                headers: { connection: 'keep-alive', ...reqHeaders },
                agent: getHttpProxyKeepAliveAgent(proxyParsed),
            }, (res) => {
                if (settled) {
                    res.resume();
                    return;
                }
                settled = true;
                const fetchHeaders = incomingHeadersToFetchHeaders(res.headers);
                const status = res.statusCode || 200;
                const isNullBody = method === 'HEAD' || NULL_BODY_STATUSES.has(status);
                let bodyStream = null;
                if (isNullBody) {
                    res.resume();
                    cleanup();
                }
                else {
                    activeRes = res;
                    bodyStream = Readable.toWeb(res);
                    res.once('end', cleanup);
                    res.once('close', cleanup);
                }
                if (signal?.aborted && !isNullBody) {
                    onAbort();
                }
                const response = new Response(bodyStream, {
                    status,
                    statusText: res.statusMessage || '',
                    headers: fetchHeaders,
                });
                resolve(response);
            });
        }
        catch (err) {
            fail(err, true);
            return;
        }
        req.on('error', (err) => fail(err, true));
        if (bodyBuf)
            req.write(bodyBuf);
        req.end();
    });
}
function describeTunnel({ targetUrl, proxyUrl, reqHeaders }) {
    // HTTPS 目标：优先从 Keep-Alive CONNECT+TLS 隧道池获取热连接，未命中再新建 CONNECT 隧道与端到端 TLS 握手
    const cleanHost = targetUrl.hostname.replace(/^\[|\]$/g, '');
    const targetPort = Number(targetUrl.port) || 443;
    const poolKey = `${proxyUrl}|${cleanHost}:${targetPort}`;
    const callerClose = String(reqHeaders?.connection || '').toLowerCase() === 'close';
    return { cleanHost, targetPort, poolKey, callerClose };
}
async function attemptHttpsOverProxy({ targetUrl, proxyUrl, method, signal, reqHeaders, bodyBuf }, { cleanHost, targetPort, poolKey, callerClose }, allowPooled) {
    const pooled = !callerClose && allowPooled ? acquirePooledProxyTlsSocket(poolKey) : null;
    const tunnelSocket = pooled
        ? pooled.tunnelSocket
        : await openProxyTunnel({
            proxyUrl,
            targetHost: cleanHost,
            targetPort,
            timeoutMs: 8000,
            signal,
        });
    return requestOnTunnel({
        targetUrl,
        method,
        signal,
        reqHeaders,
        bodyBuf,
        cleanHost,
        targetPort,
        poolKey,
        callerClose,
        pooled,
        tunnelSocket,
    });
}
function requestOnTunnel({ targetUrl, method, signal, reqHeaders, bodyBuf, cleanHost, targetPort, poolKey, callerClose, pooled, tunnelSocket, }) {
    return new Promise((resolve, reject) => {
        let req = null;
        let tlsSocket = pooled ? pooled.tlsSocket : null;
        tunnelSocket?.setMaxListeners?.(0);
        if (pooled) {
            tlsSocket?.setMaxListeners?.(0);
            tlsSocket.ref?.();
            tunnelSocket.ref?.();
        }
        const lifecycle = trackTunnel({
            pooled,
            signal,
            tunnelSocket,
            reject,
            getRequest: () => req,
            getSocket: () => tlsSocket,
        });
        const { onReqTlsError, onAbort, fail } = lifecycle;
        if (signal?.aborted) {
            onAbort();
            return;
        }
        if (signal)
            signal.addEventListener('abort', onAbort, { once: true });
        try {
            if (!tlsSocket) {
                tlsSocket = tls.connect({
                    socket: tunnelSocket,
                    host: cleanHost,
                    servername: !net.isIP(cleanHost) ? cleanHost : undefined,
                    rejectUnauthorized: true,
                });
                tlsSocket.setMaxListeners?.(0);
            }
            tlsSocket.on('error', onReqTlsError);
            req = https.request({
                host: cleanHost,
                port: targetPort,
                method,
                path: targetUrl.pathname + targetUrl.search,
                headers: {
                    host: targetUrl.host,
                    connection: 'keep-alive',
                    ...reqHeaders,
                },
                createConnection: () => tlsSocket,
            }, (res) => {
                receiveTunnelResponse(res, lifecycle, { method, signal, callerClose, poolKey, tlsSocket, tunnelSocket }, resolve);
            });
            req.on('error', (err) => fail(err));
            if (bodyBuf)
                req.write(bodyBuf);
            req.end();
        }
        catch (err) {
            fail(err);
        }
    });
}
function trackTunnel({ pooled, signal, tunnelSocket, reject, getRequest, getSocket, }) {
    let settled = false;
    let activeRes = null;
    const onReqTlsError = (err) => fail(err);
    const cleanup = () => {
        const tlsSocket = getSocket();
        if (signal) {
            try {
                signal.removeEventListener('abort', onAbort);
            }
            catch (cause) {
                fallbackChannel.publish('system-proxy:cleanup:cleanup.removeEventListener', cause);
            }
        }
        try {
            tlsSocket?.removeListener?.('error', onReqTlsError);
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:cleanup.removeListener', cause);
        }
    };
    const fail = (err) => {
        if (settled)
            return;
        settled = true;
        cleanup();
        if (pooled && !signal?.aborted) {
            err = Object.assign(err instanceof Error ? err : new Error(String(err)), { __pooledSocketStale: true });
        }
        try {
            getRequest()?.destroy();
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:fail.destroy', cause);
        }
        try {
            getSocket()?.destroy();
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:fail.destroy', cause);
        }
        try {
            tunnelSocket?.destroy();
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:fail.destroy', cause);
        }
        reject(err);
    };
    const onAbort = () => {
        const abortErr = new DOMException('The operation was aborted.', 'AbortError');
        if (!settled) {
            fail(abortErr);
            return;
        }
        cleanup();
        try {
            activeRes?.destroy(abortErr);
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:onAbort.destroy', cause);
        }
        try {
            getRequest()?.destroy(abortErr);
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:onAbort.destroy', cause);
        }
        try {
            getSocket()?.destroy();
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:onAbort.destroy', cause);
        }
        try {
            tunnelSocket?.destroy();
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:onAbort.destroy', cause);
        }
    };
    return {
        onReqTlsError,
        onAbort,
        fail,
        cleanup,
        get settled() {
            return settled;
        },
        set settled(value) {
            settled = value;
        },
        set activeRes(value) {
            activeRes = value;
        },
    };
}
function receiveTunnelResponse(res, lifecycle, { method, signal, callerClose, poolKey, tlsSocket, tunnelSocket, }, resolve) {
    const { onAbort, cleanup } = lifecycle;
    let finished = false;
    if (lifecycle.settled) {
        res.resume();
        return;
    }
    lifecycle.settled = true;
    const fetchHeaders = incomingHeadersToFetchHeaders(res.headers);
    const status = res.statusCode || 200;
    const isNullBody = method === 'HEAD' || NULL_BODY_STATUSES.has(status);
    const serverClose = /\bclose\b/i.test(String(res.headers?.connection || ''));
    const finishSockets = (fromEnd = false) => {
        if (finished)
            return;
        finished = true;
        cleanup();
        const canReuse = fromEnd &&
            !callerClose &&
            !serverClose &&
            !signal?.aborted &&
            (isNullBody || (res.complete && !res.destroyed));
        if (canReuse) {
            releasePooledProxyTlsSocket(poolKey, tlsSocket, tunnelSocket);
        }
        else {
            try {
                tlsSocket?.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('system-proxy:cleanup:finishSockets.destroy', cause);
            }
            try {
                tunnelSocket?.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('system-proxy:cleanup:finishSockets.destroy', cause);
            }
        }
    };
    let bodyStream = null;
    if (isNullBody) {
        res.resume();
        finishSockets(true);
    }
    else {
        lifecycle.activeRes = res;
        bodyStream = Readable.toWeb(res);
        res.once('end', () => finishSockets(true));
        res.once('close', () => finishSockets(false));
    }
    if (signal?.aborted && !isNullBody) {
        onAbort();
    }
    const response = new Response(bodyStream, {
        status,
        statusText: res.statusMessage || '',
        headers: fetchHeaders,
    });
    resolve(response);
}
// Non-idempotent uploads use the environment populated at bridge startup. Never
// probe the OS on this path, replay a POST on tunnel failure or follow a redirect.
export async function uploadHttpsOnce(url, init) {
    if (init.method !== 'POST')
        throw new Error('Expected single HTTPS upload');
    return requestHttpsOnce(url, init);
}
function uploadProxy(target) {
    const env = process.env;
    const raw = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy;
    const exclusions = mergeNoProxyLists(DEFAULT_NO_PROXY_LIST, env.NO_PROXY || env.no_proxy || '');
    if (!raw || shouldBypassProxy(target, exclusions))
        return null;
    const proxy = parseWindowsProxyServer(raw);
    if (!proxy)
        throw new Error('Invalid upload proxy');
    return proxy;
}
export async function requestHttpsOnce(url, init, current = () => true) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || !['POST', 'GET'].includes(init.method ?? '') || init.redirect !== 'error')
        throw new Error('Expected single HTTPS request');
    if (!current() || init.signal?.aborted)
        throw new DOMException('Cancelled', 'AbortError');
    const proxy = uploadProxy(target);
    if (!proxy)
        return fetch(url, init);
    const request = await prepareProxyRequest(target, init, proxy);
    if (!current() || init.signal?.aborted)
        throw new DOMException('Cancelled', 'AbortError');
    const res = await attemptHttpsOverProxy(request, describeTunnel(request), false);
    if (res.status < 300 || res.status >= 400)
        return res;
    await res.body?.cancel();
    throw new Error('Upload redirect refused');
}
async function sendSingleProxiedHttpRequest(targetUrl, init, proxyUrl) {
    const request = await prepareProxyRequest(targetUrl, init, proxyUrl);
    if (targetUrl.protocol === 'http:')
        return sendPlainHttp(request);
    const tunnel = describeTunnel(request);
    const { signal } = request;
    try {
        return await attemptHttpsOverProxy(request, tunnel, true);
    }
    catch (err) {
        if (err?.__pooledSocketStale && !signal?.aborted) {
            return attemptHttpsOverProxy(request, tunnel, false);
        }
        throw err;
    }
}
function stripSensitiveCrossOriginHeaders(headersObj) {
    if (!headersObj || typeof headersObj !== 'object')
        return {};
    const next = {};
    for (const [k, v] of Object.entries(headersObj)) {
        const lk = k.toLowerCase();
        if (lk === 'authorization' || lk === 'cookie' || lk === 'proxy-authorization')
            continue;
        next[k] = v;
    }
    return next;
}
export function isLocalProxyUnreachableError(input) {
    const err = input;
    if (!err || err.isProxyConnectError !== true)
        return false;
    const code = String(err.code || err.cause?.code || '')
        .trim()
        .toUpperCase();
    return (code === 'ECONNREFUSED' || code === 'ENETUNREACH' || code === 'EHOSTUNREACH' || code === 'EADDRNOTAVAIL');
}
function isTransientProxyTunnelError(input) {
    const err = input;
    if (!err || isLocalProxyUnreachableError(err))
        return false;
    const name = String(err.name || '');
    if (name === 'AbortError' || name === 'TimeoutError')
        return false;
    const code = String(err.code || err.cause?.code || '')
        .trim()
        .toUpperCase();
    if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ETIMEDOUT' || code === 'UND_ERR_SOCKET') {
        return true;
    }
    const msg = `${String(err.message || '')} ${String(err.cause?.message || '')}`;
    return /socket hang up|ECONNRESET|unexpected end of file|连接代理超时|代理 CONNECT 握手失败 \(HTTP 50[234]\)/i.test(msg);
}
/**
 * 代理感知 Fetch：
 * - 若命中本地回环/内网/NO_PROXY 或未开启系统代理，直接走原生 `fetch`；
 * - 若开启系统代理（含 Windows 注册表 / macOS scutil / 环境变量），自动经代理转发；
 * - 若代理隧道发生瞬时抖动（如 ECONNRESET / 502 / CONNECT 超时），清理连接池后仍走代理重试 1 次，绝不盲目回退被墙直连；
 * - 仅当本机代理端口本身拒绝连接（ECONNREFUSED，即代理软件已退出但系统代理开关未关）时，才平滑回退原生 `fetch`。
 */
export async function proxyAwareFetch(inputUrl, init = {}, { proxyUrl: explicitProxyUrl = '', noProxy: explicitNoProxy = null, fallbackDirect = true, directFetch = fetch, } = {}) {
    let currentUrl;
    try {
        currentUrl =
            inputUrl instanceof URL ? new URL(inputUrl.toString()) : new URL(String(inputUrl || '').trim());
    }
    catch {
        return directFetch(inputUrl, init);
    }
    let activeProxyUrl = '';
    let activeNoProxy = DEFAULT_NO_PROXY_LIST;
    if (explicitProxyUrl) {
        activeProxyUrl = parseWindowsProxyServer(explicitProxyUrl);
        activeNoProxy = explicitNoProxy
            ? mergeNoProxyLists(DEFAULT_NO_PROXY_LIST, explicitNoProxy)
            : DEFAULT_NO_PROXY_LIST;
    }
    else {
        const detected = detectSystemProxy();
        activeProxyUrl = detected.proxyUrl;
        activeNoProxy = explicitNoProxy ? mergeNoProxyLists(detected.noProxy, explicitNoProxy) : detected.noProxy;
    }
    if (!activeProxyUrl || shouldBypassProxy(currentUrl, activeNoProxy)) {
        return directFetch(currentUrl.toString(), init);
    }
    const redirectMode = String(init?.redirect || 'follow').toLowerCase();
    let curInit = { ...(init || {}) };
    let hops = 0;
    while (true) {
        let res;
        try {
            res = await sendSingleProxiedHttpRequest(currentUrl, curInit, activeProxyUrl);
        }
        catch (err) {
            if (!curInit?.signal?.aborted && isTransientProxyTunnelError(err)) {
                clearProxyTunnelPool();
                await new Promise((r) => setTimeout(r, 250));
                if (!curInit?.signal?.aborted) {
                    try {
                        res = await sendSingleProxiedHttpRequest(currentUrl, curInit, activeProxyUrl);
                    }
                    catch (retryErr) {
                        if (fallbackDirect && isLocalProxyUnreachableError(retryErr) && !curInit?.signal?.aborted) {
                            return directFetch(currentUrl.toString(), curInit);
                        }
                        throw retryErr;
                    }
                }
                else {
                    throw err;
                }
            }
            else if (fallbackDirect && isLocalProxyUnreachableError(err) && !curInit?.signal?.aborted) {
                return directFetch(currentUrl.toString(), curInit);
            }
            else {
                throw err;
            }
        }
        if (!REDIRECT_STATUSES.has(res.status)) {
            return res;
        }
        if (redirectMode === 'manual')
            return res;
        const failOnRedirect = redirectMode === 'error';
        const location = failOnRedirect ? null : res.headers.get('location');
        if (!failOnRedirect && !location)
            return res;
        try {
            await res.body?.cancel();
        }
        catch (cause) {
            fallbackChannel.publish('system-proxy:cleanup:proxyAwareFetch.cancel', cause);
        }
        if (failOnRedirect)
            throw new TypeError(`Unexpected redirect (${res.status}) for ${currentUrl.toString()}`);
        if (hops >= 5)
            throw new TypeError('redirect count exceeded');
        hops += 1;
        const nextUrl = new URL(location, currentUrl);
        if (nextUrl.origin !== currentUrl.origin) {
            curInit = {
                ...curInit,
                headers: stripSensitiveCrossOriginHeaders(normalizeInitHeaders(curInit.headers)),
            };
        }
        if (res.status === 303 ||
            ((res.status === 301 || res.status === 302) && String(curInit.method || 'GET').toUpperCase() === 'POST')) {
            curInit = {
                ...curInit,
                method: 'GET',
            };
            delete curInit.body;
        }
        currentUrl = nextUrl;
        if (shouldBypassProxy(currentUrl, activeNoProxy)) {
            return directFetch(currentUrl.toString(), curInit);
        }
    }
}
