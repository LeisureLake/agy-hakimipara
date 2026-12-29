import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import tls from 'node:tls';
import { proxyAwareFetch, openProxyTunnel, detectSystemProxy, shouldBypassProxy } from './system-proxy.js';
import { fallbackChannel, isPrivateIp, isTrustedProxyPeer, isLoopbackHostOrIp } from './v5/fetch-addresses.js';
import { StringDecoder } from 'node:string_decoder';
export { isPrivateIp, isTrustedProxyPeer } from './v5/fetch-addresses.js';
const dnsLookup = dns.promises.lookup;
function withTimeout(promise, ms, label) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`操作超时(${ms}ms)：${label}`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
/**
 * 把校验过的地址排成「尝试顺序」。
 *
 * 为什么不能只取第一个：DNS 返回顺序是**轮转/不确定**的，而本机常常只有 IPv4 出口。
 * QQ 的表情 CDN（gxh.vip.qq.com / p.qpic.cn / multimedia.nt.qq.com.cn）和
 * raw.githubusercontent.com 都同时有 AAAA/A 记录 —— 抢到第一个 AAAA 的那次请求会一路
 * 连到 20 秒超时，其余请求正常，于是表现为「**部分**表情包/图片/网页时好时坏」。
 * 这里优先 IPv4，并把两个族交替排布：v4 全部不可用时还能试 v6（v6-only 主机同理）。
 * @param {{address: string, family: number}[]} addresses
 * @returns {string[]} 地址字符串（已按尝试顺序排列）
 */
function orderAddresses(addresses) {
    const v4 = addresses.filter((item) => Number(item?.family) === 4).map((item) => item.address);
    const v6 = addresses.filter((item) => Number(item?.family) === 6).map((item) => item.address);
    const ordered = [];
    const max = Math.max(v4.length, v6.length);
    for (let i = 0; i < max; i += 1) {
        if (v4[i])
            ordered.push(v4[i]);
        if (v6[i])
            ordered.push(v6[i]);
    }
    return ordered;
}
const DOH_ENDPOINTS = ['https://223.5.5.5/resolve', 'https://223.6.6.6/resolve', 'https://dns.alidns.com/resolve'];
const DOH_CACHE_TTL_MS = 60_000;
const dohCache = new Map();
// hostname -> { expiresAt, addresses }
async function resolveViaDoh(hostname) {
    const now = Date.now();
    const cached = dohCache.get(hostname);
    if (cached && cached.expiresAt > now) {
        return cached.addresses;
    }
    for (const endpoint of DOH_ENDPOINTS) {
        try {
            const res = await proxyAwareFetch(`${endpoint}?name=${encodeURIComponent(hostname)}&type=A`, {
                headers: { accept: 'application/dns-json' },
                signal: AbortSignal.timeout(3500)
            });
            if (!res.ok)
                continue;
            const data = await res.json();
            const answers = Array.isArray(data?.Answer) ? data.Answer : [];
            const ips = [];
            for (const ans of answers) {
                if (ans?.type !== 1)
                    continue;
                const ip = String(ans.data ?? '').trim();
                if (net.isIP(ip) === 4 && !ips.includes(ip))
                    ips.push(ip);
            }
            if (ips.length > 0) {
                const addresses = ips.map((address) => ({ address, family: 4 }));
                if (dohCache.size >= 500) {
                    for (const [k, v] of dohCache.entries()) {
                        if (v.expiresAt <= now)
                            dohCache.delete(k);
                    }
                    while (dohCache.size >= 500) {
                        const oldestKey = dohCache.keys().next().value;
                        if (oldestKey === undefined)
                            break;
                        dohCache.delete(oldestKey);
                    }
                }
                dohCache.set(hostname, { expiresAt: now + DOH_CACHE_TTL_MS, addresses });
                return addresses;
            }
        }
        catch (cause) {
            // 尝试下一个 DoH 端点
            fallbackChannel.publish('safe-fetch:write:resolveViaDoh.delete', cause);
        }
    }
    return [];
}
/** 解析主机名并校验**全部**解析结果，返回可尝试的地址列表（IPv4 优先）。 */
export async function resolveSafeAddresses(hostname) {
    const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!h)
        throw new Error('主机名为空');
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) {
        throw new Error('禁止访问内网/本机地址');
    }
    if (net.isIP(h)) {
        if (isPrivateIp(h))
            throw new Error('禁止访问内网/本机地址');
        return [h];
    }
    let addresses;
    try {
        addresses = await withTimeout(dnsLookup(h, { all: true, verbatim: true }), 5000, `DNS 解析 ${h}`);
    }
    catch (error) {
        throw new Error(`域名解析失败：${error?.message ?? error}`);
    }
    if (!addresses.length)
        throw new Error('域名没有解析结果');
    if (addresses.some(({ address }) => /^198\.(?:18|19)\./.test(String(address || '')))) {
        const dohAddresses = await resolveViaDoh(h);
        if (dohAddresses.length > 0) {
            addresses = dohAddresses;
        }
    }
    for (const { address } of addresses) {
        if (isPrivateIp(address)) {
            if (/^198\.(?:18|19)\./.test(address)) {
                throw new Error('域名解析到 198.18.0.0/15 保留地址，已阻止；这可能是 Clash/mihomo 的 fake-ip。'
                    + '请使用返回真实公网 IP 的 DNS（如 redir-host），或按代理的 fake-ip-filter 规则让该域名返回真实地址。'
                    + '私有/保留地址不会被放行');
            }
            throw new Error('域名解析到内网/本机地址，已阻止');
        }
    }
    const ordered = orderAddresses(addresses);
    return ordered.length ? ordered : [addresses[0].address];
}
export async function resolveSafeHost(hostname) {
    const [first] = await resolveSafeAddresses(hostname);
    return first;
}
export async function validateFetchUrl(raw, opts = {}) {
    let url;
    try {
        url = new URL(String(raw ?? '').trim());
    }
    catch {
        throw new Error('URL 无效');
    }
    if (!['http:', 'https:'].includes(url.protocol))
        throw new Error('仅允许 http/https');
    if (url.username || url.password)
        throw new Error('URL 不能包含凭据');
    if (opts.httpsOnly && url.protocol !== 'https:')
        throw new Error('仅允许 HTTPS');
    if (opts.allowHostname && !opts.allowHostname(url.hostname))
        throw new Error('图片域名不在允许列表');
    // 可选端口白名单：默认不限（保持既有调用方行为），走公网抓取的入口显式传入。
    //
    // 为什么需要：SSRF 防护只判定"地址是不是内网"，不判定"端口是不是该服务的端口"。
    // 一个**公网可达**的非常规端口（比如某内网服务通过端口映射暴露在 8081/9200）在
    // 地址判定看来是合法的，于是能被拿来探测。端口白名单把"能抓什么"收窄到
    // 常规 Web 端口，与地址判定互补。
    if (Array.isArray(opts.allowPorts) && opts.allowPorts.length) {
        const port = url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80);
        if (!Number.isInteger(port) || !opts.allowPorts.includes(port)) {
            throw new Error(`端口 ${port} 不在允许列表（${opts.allowPorts.join('/')}）内，已阻止`);
        }
    }
    const addresses = await resolveSafeAddresses(url.hostname);
    return { url, ip: addresses[0], addresses };
}
const REQUEST_TIMEOUT_MS = 20000;
// 多地址时的单次尝试预算：够一次 TCP+TLS+首字节，又不至于让「第一个地址是坏的 IPv6」
// 把整个 20 秒总预算耗光。
const ATTEMPT_TIMEOUT_MS = 8000;
const MAX_ADDRESS_ATTEMPTS = 4;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
function validateLimit(value, name) {
    if (!Number.isSafeInteger(value) || value <= 0)
        throw new Error(`${name} 必须为正整数`);
}
function buildSafeRequestHeaders(url, binary) {
    return {
        host: url.host,
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
        accept: binary ? 'image/*,*/*;q=0.8' : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9',
    };
}
function attachSafeResponseHandler({ limit, binary, attemptStartedAt, totalBudgetMs, armTimer, setResponse, getRequest, fail, done, isSettled, }) {
    return (res) => {
        setResponse(res);
        // 收到响应头说明建连成功，改用剩余总预算完成正文下载，避免多 IP 站点在响应流阶段被 8s 建连预算重复腰斩
        const bodyBudgetMs = Math.max(1000, totalBudgetMs - (Date.now() - attemptStartedAt));
        armTimer(bodyBudgetMs);
        try {
            getRequest()?.setTimeout?.(bodyBudgetMs);
        }
        catch (cause) {
            fallbackChannel.publish('safe-fetch:fallback:attachSafeResponseHandler.setTimeout', cause);
        }
        res.on('error', (error) => fail(error, true));
        res.on('aborted', () => fail(new Error('响应体读取中断'), true));
        res.on('close', () => {
            if (!res.complete)
                fail(new Error('响应体读取中断'), true);
        });
        if (isSettled()) {
            res.destroy();
            return;
        }
        const statusCode = res.statusCode || 0;
        if (REDIRECT_STATUSES.has(statusCode)) {
            done({ statusCode, redirect: String(res.headers.location || '') });
            // 不下载重定向正文：攻击者可以发送无限正文消耗连接和带宽。
            res.destroy();
            return;
        }
        const chunks = [];
        const decoder = binary ? null : new StringDecoder('utf8');
        let size = 0;
        const appendText = (text) => {
            const points = Array.from(text);
            const remaining = limit - size;
            chunks.push(points.slice(0, remaining).join(''));
            size += Math.min(points.length, remaining);
            if (size >= limit) {
                done({ statusCode, body: chunks.join(''), truncated: true });
                res.destroy();
            }
        };
        res.on('data', (chunk) => {
            if (isSettled())
                return;
            if (!binary) {
                appendText(decoder.write(chunk));
                return;
            }
            size += chunk.length;
            if (size > limit) {
                fail(new Error(`图片超过大小限制（${limit} 字节）`), false);
                res.destroy();
                return;
            }
            chunks.push(chunk);
        });
        res.on('end', () => {
            if (isSettled())
                return;
            if (binary)
                done({ statusCode, buffer: Buffer.concat(chunks) });
            else {
                appendText(decoder.end());
                done({ statusCode, body: chunks.join(''), truncated: false });
            }
        });
    };
}
/**
 * 创建固定单公网 IP 的底层 `dns.lookup` 回调：
 * 确保 Node `net.Socket` / `https.request` 绝不触发二次系统 DNS 解析（彻底免疫 DNS Rebinding TOCTOU）。
 */
export function createPinnedLookup(pinnedIp) {
    const cleanIp = String(pinnedIp || '').replace(/^\[|\]$/g, '').trim();
    const family = net.isIP(cleanIp);
    if (!family || isPrivateIp(cleanIp)) {
        throw new Error(`非法或内网固定 IP，拒绝建连：${cleanIp || '<empty>'}`);
    }
    return (_hostname, options, callback) => {
        const cb = typeof options === 'function' ? options : callback;
        const opts = (options && typeof options === 'object') ? options : {};
        if (opts.all) {
            cb(null, [{ address: cleanIp, family }]);
        }
        else {
            cb(null, cleanIp, family);
        }
    };
}
/**
 * 用**一个**已校验的地址发起一次尝试，保留原始 Host/SNI（禁止重新解析 DNS），
 * 并在 Socket 建连瞬间二次校验对端 `remoteAddress`，构成「预解析校验 + Lookup 固定 + Socket 对端核验」三重防 SSRF 锁。
 * 返回 `{ok:true,result}` 或 `{ok:false,error,retryable}`；retryable 只标记网络层失败
 * （连接失败/超时/正文中断），大小与图片签名等策略性拒绝不重试。
 */
function checkConnectedPeer(req, forceRawDirectSocket, attemptOpts, fail, onProxy) {
    req.on('socket', (sock) => {
        const verifyPeer = () => {
            const peer = String(sock?.remoteAddress || sock?._parent?.remoteAddress || '').trim();
            const peerPort = Number(sock?.remotePort || sock?._parent?.remotePort || 0);
            if (peer && isPrivateIp(peer)) {
                if (!forceRawDirectSocket && isTrustedProxyPeer(peer, peerPort, attemptOpts?.proxyPeerOpts)) {
                    onProxy();
                    return;
                }
                const ssrfErr = new Error(`SSRF Socket 对端地址拦截：检测到非公网连接目标 ${peer}`);
                fail(ssrfErr, false);
                try {
                    sock.destroy(ssrfErr);
                }
                catch (cause) {
                    fallbackChannel.publish('safe-fetch:cleanup:verifyPeer.destroy', cause);
                }
                try {
                    req?.destroy(ssrfErr);
                }
                catch (cause) {
                    fallbackChannel.publish('safe-fetch:cleanup:verifyPeer.destroy', cause);
                }
            }
        };
        if (sock.remoteAddress || sock?._parent?.remoteAddress)
            verifyPeer();
        sock.once('connect', verifyPeer);
        sock.once('secureConnect', verifyPeer);
    });
}
function attemptOnce(url, address, limit, binary, headerBudgetMs, totalBudgetMs = headerBudgetMs, attemptOpts = {}) {
    return new Promise((resolve) => {
        const signal = attemptOpts?.signal || null;
        if (signal?.aborted) {
            resolve({ ok: false, error: new Error('请求已取消'), retryable: false, hijackedByProxy: false });
            return;
        }
        const attemptStartedAt = Date.now();
        const forceRawDirectSocket = attemptOpts?.forceRawDirectSocket === true;
        let hijackedByProxy = false;
        let settled = false;
        let req;
        let response;
        let rawSocket = null;
        let timer = null;
        const onAbort = () => {
            const error = new Error('请求已取消');
            fail(error, false);
            req?.destroy(error);
            response?.destroy();
            try {
                rawSocket?.destroy(error);
            }
            catch (cause) {
                fallbackChannel.publish('safe-fetch:cleanup:onAbort.destroy', cause);
            }
        };
        const armTimer = (ms) => {
            if (timer)
                clearTimeout(timer);
            timer = setTimeout(() => {
                const error = new Error(`请求超时：${url.hostname}`);
                fail(error, true);
                req?.destroy(error);
                response?.destroy();
                try {
                    rawSocket?.destroy(error);
                }
                catch (cause) {
                    fallbackChannel.publish('safe-fetch:cleanup:armTimer.destroy', cause);
                }
            }, Math.max(500, ms));
        };
        const settle = (outcome) => {
            if (settled)
                return;
            settled = true;
            if (timer)
                clearTimeout(timer);
            if (signal) {
                try {
                    signal.removeEventListener('abort', onAbort);
                }
                catch (cause) {
                    fallbackChannel.publish('safe-fetch:cleanup:settle.removeEventListener', cause);
                }
            }
            resolve(outcome);
        };
        const fail = (error, retryable) => settle({ ok: false, error: error, retryable: retryable === true, hijackedByProxy });
        const done = (result) => settle({ ok: true, result: { ...result, pinnedIp: address } });
        if (signal) {
            try {
                signal.addEventListener('abort', onAbort, { once: true });
            }
            catch (cause) {
                fallbackChannel.publish('safe-fetch:fallback:attemptOnce.addEventListener', cause);
            }
        }
        armTimer(headerBudgetMs);
        const mod = url.protocol === 'https:' ? https : http;
        const hostname = url.hostname.replace(/^\[|\]$/g, '');
        const targetPort = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
        const servername = url.protocol === 'https:' && !net.isIP(hostname) ? hostname : undefined;
        let pinnedLookup;
        try {
            pinnedLookup = createPinnedLookup(address);
        }
        catch (pinErr) {
            fail(pinErr, false);
            return;
        }
        const onResponse = attachSafeResponseHandler({
            limit,
            binary,
            attemptStartedAt,
            totalBudgetMs,
            armTimer,
            setResponse: (res) => { response = res; },
            getRequest: () => req,
            fail,
            done,
            isSettled: () => settled,
        });
        try {
            const baseHeaders = buildSafeRequestHeaders(url, binary);
            const reqOpts = {
                hostname: address,
                port: targetPort,
                path: url.pathname + url.search,
                method: 'GET',
                headers: forceRawDirectSocket ? { ...baseHeaders, connection: 'close' } : baseHeaders,
                servername,
                rejectUnauthorized: url.protocol === 'https:',
                timeout: headerBudgetMs,
            };
            if (forceRawDirectSocket) {
                reqOpts.createConnection = () => {
                    rawSocket = url.protocol === 'https:'
                        ? tls.connect({
                            host: address,
                            port: targetPort,
                            lookup: pinnedLookup,
                            servername,
                            rejectUnauthorized: true,
                        })
                        : net.connect({
                            host: address,
                            port: targetPort,
                            lookup: pinnedLookup,
                        });
                    rawSocket.on('error', (err) => fail(err, true));
                    return rawSocket;
                };
            }
            else {
                reqOpts.lookup = pinnedLookup;
                reqOpts.agent = false;
            }
            req = mod.request(reqOpts, onResponse);
            checkConnectedPeer(req, forceRawDirectSocket, attemptOpts, fail, () => { hijackedByProxy = true; });
            req.on('timeout', () => {
                const error = new Error(`请求超时：${url.hostname}`);
                fail(error, true);
                req?.destroy(error);
                response?.destroy();
            });
            req.on('error', (error) => fail(error, true));
            req.end();
        }
        catch (error) {
            fail(error, true);
            req?.destroy();
        }
    });
}
/**
 * 在直连全部公网地址失败后（目标已通过 SSRF 校验且非内网/回环），通过系统 HTTP 代理补试一次。
 */
function requestPlainProxy(url, proxyParsed, baseHeaders, onResponse) {
    const headers = { ...baseHeaders, connection: 'keep-alive' };
    if (proxyParsed.username || proxyParsed.password) {
        const auth = Buffer.from(`${decodeURIComponent(proxyParsed.username || '')}:${decodeURIComponent(proxyParsed.password || '')}`, 'utf8').toString('base64');
        headers['proxy-authorization'] = `Basic ${auth}`;
    }
    const isHttpsProxy = proxyParsed.protocol === 'https:';
    const proxyMod = isHttpsProxy ? https : http;
    if (!globalThis.__hakimiSafeProxyAgents) {
        globalThis.__hakimiSafeProxyAgents = {
            http: new http.Agent({ keepAlive: true, maxSockets: 16, keepAliveMsecs: 15_000 }),
            https: new https.Agent({ keepAlive: true, maxSockets: 16, keepAliveMsecs: 15_000 }),
        };
    }
    return proxyMod.request({
        host: proxyParsed.hostname.replace(/^\[|\]$/g, ''),
        port: Number(proxyParsed.port) || (isHttpsProxy ? 443 : 80),
        path: url.toString(),
        method: 'GET',
        headers,
        agent: isHttpsProxy ? globalThis.__hakimiSafeProxyAgents.https : globalThis.__hakimiSafeProxyAgents.http,
    }, onResponse);
}
async function attemptViaSystemProxy(url, proxyUrl, limit, binary, headerBudgetMs, totalBudgetMs = headerBudgetMs) {
    let proxyParsed;
    try {
        proxyParsed = new URL(proxyUrl);
    }
    catch (err) {
        return { ok: false, error: err, retryable: false };
    }
    const attemptStartedAt = Date.now();
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const targetPort = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
    let tunnelSocket = null;
    if (url.protocol === 'https:') {
        try {
            tunnelSocket = await openProxyTunnel({
                proxyUrl,
                targetHost: hostname,
                targetPort,
                timeoutMs: headerBudgetMs,
            });
        }
        catch (err) {
            return { ok: false, error: err, retryable: true };
        }
    }
    return new Promise((resolve) => {
        let settled = false;
        let req;
        let response;
        let tlsSocket = null;
        let timer = null;
        const armTimer = (ms) => {
            if (timer)
                clearTimeout(timer);
            timer = setTimeout(() => {
                const error = new Error(`代理请求超时：${url.hostname}`);
                fail(error, true);
                req?.destroy(error);
                response?.destroy();
                try {
                    tlsSocket?.destroy();
                }
                catch (cause) {
                    fallbackChannel.publish('safe-fetch:cleanup:armTimer.destroy', cause);
                }
                try {
                    tunnelSocket?.destroy();
                }
                catch (cause) {
                    fallbackChannel.publish('safe-fetch:cleanup:armTimer.destroy', cause);
                }
            }, Math.max(500, ms));
        };
        const settle = (outcome) => {
            if (settled)
                return;
            settled = true;
            if (timer)
                clearTimeout(timer);
            try {
                tlsSocket?.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('safe-fetch:cleanup:settle.destroy', cause);
            }
            try {
                tunnelSocket?.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('safe-fetch:cleanup:settle.destroy', cause);
            }
            resolve(outcome);
        };
        const fail = (error, retryable) => settle({ ok: false, error: error, retryable: retryable === true });
        const done = (result) => settle({ ok: true, result });
        armTimer(Math.max(1000, totalBudgetMs - (Date.now() - attemptStartedAt)));
        const onResponse = attachSafeResponseHandler({
            limit,
            binary,
            attemptStartedAt,
            totalBudgetMs,
            armTimer,
            setResponse: (res) => { response = res; },
            getRequest: () => req,
            fail,
            done,
            isSettled: () => settled,
        });
        try {
            const baseHeaders = buildSafeRequestHeaders(url, binary);
            if (url.protocol === 'https:') {
                const headers = { ...baseHeaders, connection: 'close' };
                tlsSocket = tls.connect({
                    socket: tunnelSocket,
                    host: hostname,
                    servername: !net.isIP(hostname) ? hostname : undefined,
                    rejectUnauthorized: true,
                });
                tlsSocket.on('error', (error) => fail(error, true));
                req = https.request({
                    host: hostname,
                    port: targetPort,
                    path: url.pathname + url.search,
                    method: 'GET',
                    headers,
                    createConnection: () => tlsSocket,
                }, onResponse);
            }
            else {
                req = requestPlainProxy(url, proxyParsed, baseHeaders, onResponse);
            }
            req.on('error', (error) => fail(error, true));
            req.end();
        }
        catch (error) {
            fail(error, true);
            try {
                req?.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('safe-fetch:cleanup:attemptViaSystemProxy.destroy', cause);
            }
            try {
                tlsSocket?.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('safe-fetch:cleanup:attemptViaSystemProxy.destroy', cause);
            }
            try {
                tunnelSocket?.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('safe-fetch:cleanup:attemptViaSystemProxy.destroy', cause);
            }
        }
    });
}
/**
 * 依次尝试已校验的地址（IPv4 优先，见 orderAddresses）。
 *
 * 单地址时沿用原来的「整个 20 秒总预算」，多地址时才启用单次尝试预算与失败切换：
 * 这样「只有一个地址、对方慢慢滴流」仍然会等满总时限（由总 deadline 兜底），
 * 而「第一个地址是坏的 IPv6」不会再白等 20 秒。
 * 所有直连地址均因网络层失败时，若系统代理开启且目标不在直连名单内，自动走系统代理补试一次。
 */
async function requestOnce(url, addresses, limit, binary = false, reqOpts = {}) {
    if (reqOpts?.signal?.aborted)
        throw new Error('请求已取消');
    const list = (Array.isArray(addresses) ? addresses : [addresses]).filter(Boolean);
    if (!list.length)
        throw new Error(`没有可用地址：${url.hostname}`);
    const requestedTimeout = Number(reqOpts?.timeoutMs);
    const effectiveTimeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
        ? Math.min(120_000, Math.max(500, Math.round(requestedTimeout)))
        : REQUEST_TIMEOUT_MS;
    const deadline = Date.now() + effectiveTimeoutMs;
    let lastError = null;
    const attempts = Math.min(list.length, MAX_ADDRESS_ATTEMPTS);
    for (let i = 0; i < attempts; i += 1) {
        if (reqOpts?.signal?.aborted)
            throw new Error('请求已取消');
        const remaining = deadline - Date.now();
        if (remaining <= 250)
            break;
        const headerBudget = list.length === 1
            ? remaining
            : Math.min(ATTEMPT_TIMEOUT_MS, remaining);
        let outcome = await attemptOnce(url, list[i], limit, binary, headerBudget, remaining, reqOpts);
        if (outcome.ok)
            return outcome.result;
        const errMsg = String(outcome.error?.message || '');
        const hijackedToDeadLocalProxy = outcome.retryable && (outcome.hijackedByProxy
            || isLoopbackHostOrIp(outcome.error?.address || '')
            || /(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT).*(?:127\.0\.0\.1|::1|localhost)/i.test(errMsg));
        if (hijackedToDeadLocalProxy && !reqOpts?.forceRawDirectSocket) {
            const rawRemaining = deadline - Date.now();
            if (rawRemaining > 250) {
                const rawBudget = list.length === 1 ? rawRemaining : Math.min(ATTEMPT_TIMEOUT_MS, rawRemaining);
                outcome = await attemptOnce(url, list[i], limit, binary, rawBudget, rawRemaining, {
                    ...reqOpts,
                    forceRawDirectSocket: true,
                });
                if (outcome.ok)
                    return outcome.result;
            }
        }
        lastError = outcome.error;
        if (!outcome.retryable)
            throw outcome.error;
        if (i < attempts - 1) {
            // 换地址重试：只换连接目标，Host/SNI/路径全部不变（同一个站点）。
            continue;
        }
    }
    if (reqOpts?.signal?.aborted)
        throw new Error('请求已取消');
    const proxyInfo = reqOpts.forceRawDirectSocket ? null : detectSystemProxy();
    if (proxyInfo?.proxyUrl && !shouldBypassProxy(url, proxyInfo.noProxy)) {
        const proxyBudget = Math.max(ATTEMPT_TIMEOUT_MS, Math.min(effectiveTimeoutMs, deadline - Date.now() + ATTEMPT_TIMEOUT_MS));
        const proxyOutcome = await attemptViaSystemProxy(url, proxyInfo.proxyUrl, limit, binary, proxyBudget, proxyBudget);
        if (proxyOutcome.ok)
            return proxyOutcome.result;
        if (!proxyOutcome.retryable)
            throw proxyOutcome.error;
    }
    if (lastError && attempts > 1) {
        lastError.message = `${lastError.message}（已尝试 ${attempts} 个地址）`;
    }
    throw lastError ?? new Error(`请求失败：${url.hostname}`);
}
export async function safeFetch(urlString, maxChars = 50000, opts = {}) {
    validateLimit(maxChars, 'maxChars');
    const MAX_REDIRECTS = 5;
    let { url, addresses } = await validateFetchUrl(urlString, opts);
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
        const result = await requestOnce(url, addresses, maxChars);
        if ([301, 302, 303, 307, 308].includes(result.statusCode)) {
            if (!result.redirect)
                throw new Error(`重定向缺少 Location: ${result.statusCode}`);
            const next = new URL(result.redirect, url).toString();
            ({ url, addresses } = await validateFetchUrl(next, opts));
            continue;
        }
        const body = result.body || '';
        return {
            url: url.toString(),
            statusCode: result.statusCode,
            pinnedIp: result.pinnedIp || addresses[0] || '',
            truncated: result.truncated,
            body,
        };
    }
    throw new Error('重定向次数过多，已停止');
}
/** 仅接受 DSH 支持的四种图片格式：PNG/JPEG/GIF/WebP。 */
export function looksLikeImageBuffer(buf) {
    if (!buf || buf.length < 12)
        return false;
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
        return true;
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
        return true;
    if (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a')
        return true;
    if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50)
        return true;
    return false;
}
/** 抓取媒体字节并返回 Buffer（带 SSRF 防护；默认严格校验为图片，传入 requireImage: false 可抓取音视频流）。 */
export async function safeFetchBuffer(urlString, maxBytes = 8 * 1024 * 1024, opts = {}) {
    validateLimit(maxBytes, 'maxBytes');
    if (opts?.signal?.aborted)
        throw new Error('请求已取消');
    const MAX_REDIRECTS = 5;
    let { url, addresses } = await validateFetchUrl(urlString, opts);
    const reqOpts = {
        // 对不允许代理重新解析目标的媒体，只使用已校验的公网地址建立连接。
        ...(opts.directOnly ? { forceRawDirectSocket: true } : {}),
        ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
        ...(opts?.signal ? { signal: opts.signal } : {}),
        ...(opts?.proxyPeerOpts ? { proxyPeerOpts: opts.proxyPeerOpts } : {}),
    };
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
        const result = await requestOnce(url, addresses, maxBytes, true, reqOpts);
        if ([301, 302, 303, 307, 308].includes(result.statusCode)) {
            if (opts.followRedirects === false)
                throw new Error('此媒体请求不允许重定向');
            if (!result.redirect)
                throw new Error(`重定向缺少 Location: ${result.statusCode}`);
            const next = new URL(result.redirect, url).toString();
            ({ url, addresses } = await validateFetchUrl(next, opts));
            continue;
        }
        if (result.statusCode < 200 || result.statusCode >= 300) {
            throw new Error(`${opts.requireImage === false ? '媒体抓取失败' : '图片抓取失败'}：HTTP ${result.statusCode}`);
        }
        if (opts.requireImage !== false && !looksLikeImageBuffer(result.buffer)) {
            throw new Error(`抓取内容不是有效图片（PNG/JPEG/GIF/WebP）`);
        }
        if (!result.buffer)
            throw new Error('Empty buffer');
        return { url: url.toString(), statusCode: result.statusCode, pinnedIp: result.pinnedIp || addresses[0] || '', buffer: result.buffer };
    }
    throw new Error('重定向次数过多，已停止');
}
