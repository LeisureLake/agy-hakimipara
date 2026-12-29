/** Anonymous, read-only public media transport. Every redirect gets its own validated address. */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { isPrivateIp } from './ip-classification.js';
export { isPrivateIp, parseEmbeddedIpv4 } from './ip-classification.js';
function blocked(message) {
    return Object.assign(new Error('安全拦截：' + message), { code: 'SSRF_BLOCKED' });
}
export function videoTooLarge(maxBytes) {
    return Object.assign(new Error('视频体积超过上限 (' + maxBytes + ' bytes)'), { code: 'VIDEO_TOO_LARGE' });
}
export async function validatePublicTargetUrl(raw, { lookupFn, dohResolveFn } = {}) {
    let url;
    try {
        url = new URL(raw.trim());
    }
    catch {
        throw new Error('无效的视频链接 URL');
    }
    if (!['https:', 'http:'].includes(url.protocol))
        throw blocked('仅支持 http/https 链接，拒绝协议：' + url.protocol);
    if (url.username || url.password)
        throw blocked('拒绝包含账号密码字段的 URL');
    if (url.port && url.port !== '80' && url.port !== '443')
        throw blocked('拒绝非标准端口 (' + url.port + ')');
    const host = url.hostname
        .toLowerCase()
        .replace(/^\[|\]$/g, '')
        .replace(/\.$/, '');
    if (!host || /(?:^|\.)(?:localhost|local|internal)$/.test(host))
        throw blocked('禁止访问内网或本地主机 (' + host + ')');
    let addresses;
    try {
        if (net.isIP(host))
            addresses = [host];
        else if (lookupFn)
            addresses = (await lookupFn(host, { all: true, verbatim: true })).map((entry) => entry.address);
        else
            addresses = await (await import('../safe-fetch.js')).resolveSafeAddresses(host);
        if (dohResolveFn && addresses.some((ip) => /^198\.(18|19)\./.test(ip))) {
            const publicRecords = await dohResolveFn(host);
            if (publicRecords.length)
                addresses = publicRecords.map((r) => r.address);
        }
    }
    catch (error) {
        if (error instanceof Error && /禁止访问|保留地址|内网|阻止/.test(error.message))
            throw blocked(error.message);
        throw error;
    }
    if (!addresses.length)
        throw new Error('域名解析无结果：' + host);
    if (addresses.some((address) => isPrivateIp(address)))
        throw blocked('域名 ' + host + ' 解析到了内网或保留地址');
    const pinnedIp = addresses.find((address) => net.isIPv4(address)) ?? addresses[0];
    return { url, pinnedIp, family: net.isIP(pinnedIp) };
}
const redirects = new Set([301, 302, 303, 307, 308]);
async function readStream(stream, limit) {
    const chunks = [];
    let size = 0;
    for await (const chunk of stream) {
        size += chunk.byteLength;
        if (size > limit)
            throw videoTooLarge(limit);
        chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
}
function readNative(target, limit, signal, method, headers, body) {
    const { url, pinnedIp } = target;
    const secure = url.protocol === 'https:';
    const name = url.hostname.replace(/^\[|\]$/g, '');
    const bodyBuf = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
    const reqHeaders = {
        host: url.host,
        accept: 'video/*, text/html, application/octet-stream',
        'accept-encoding': 'identity',
        ...(headers ?? {}),
    };
    if (bodyBuf && !reqHeaders['Content-Length'] && !reqHeaders['content-length']) {
        reqHeaders['Content-Length'] = String(bodyBuf.length);
    }
    return new Promise((resolve, reject) => {
        // Connect directly to the checked IP, retaining the original host for TLS and HTTP.
        const req = (secure ? https : http).request({
            hostname: pinnedIp,
            port: Number(url.port) || (secure ? 443 : 80),
            path: url.pathname + url.search,
            method,
            agent: false,
            signal,
            ...(secure && !net.isIP(name) ? { servername: name } : {}),
            headers: reqHeaders,
        }, (res) => {
            const statusCode = res.statusCode ?? 0;
            const location = res.headers.location ?? '';
            const resHeaders = { ...res.headers };
            if (redirects.has(statusCode)) {
                res.destroy();
                resolve({ statusCode, location, headers: resHeaders, buffer: Buffer.alloc(0) });
            }
            else if (Number(res.headers['content-length']) > limit) {
                res.destroy();
                reject(videoTooLarge(limit));
            }
            else {
                readStream(res, limit).then((buffer) => resolve({ statusCode, location, headers: resHeaders, buffer }), reject);
            }
        });
        req.on('error', reject);
        if (bodyBuf)
            req.write(bodyBuf);
        req.end();
    });
}
function collectResponseHeaders(headers) {
    const out = {};
    headers.forEach((value, key) => {
        out[key] = value;
    });
    const setCookies = headers.getSetCookie?.();
    if (Array.isArray(setCookies) && setCookies.length > 0)
        out['set-cookie'] = setCookies;
    return out;
}
async function readAdapter(fetchFn, url, maxBytes, timeoutMs, signal, method, headers, body) {
    const reqInit = {
        method,
        redirect: 'manual',
        credentials: 'omit',
        signal,
        maxBytes,
        timeoutMs,
        ...(headers ? { headers } : {}),
        ...(body != null ? { body: Buffer.isBuffer(body) ? new Uint8Array(body) : body } : {}),
    };
    const res = await fetchFn(url.href, reqInit);
    if (res instanceof Response) {
        const statusCode = res.status;
        const location = res.headers.get('location') ?? '';
        const resHeaders = collectResponseHeaders(res.headers);
        if (res.redirected || redirects.has(statusCode) || Number(res.headers.get('content-length')) > maxBytes) {
            await res.body?.cancel();
            if (res.redirected)
                throw blocked('媒体适配器需逐跳处理重定向');
            if (!redirects.has(statusCode))
                throw videoTooLarge(maxBytes);
            return { statusCode, location, headers: resHeaders, buffer: Buffer.alloc(0) };
        }
        const buffer = res.body ? await readStream(res.body, maxBytes) : Buffer.alloc(0);
        return { statusCode, location, headers: resHeaders, buffer };
    }
    const buffer = res.buffer ?? Buffer.from(res.body ?? '');
    if (buffer.length > maxBytes)
        throw videoTooLarge(maxBytes);
    const resHeaders = res.headers ?? {};
    const rawLoc = resHeaders.location ?? resHeaders.Location;
    const location = Array.isArray(rawLoc) ? (rawLoc[0] ?? '') : (rawLoc ?? '');
    return { statusCode: res.statusCode, location, headers: resHeaders, buffer };
}
export async function ssrfSafeRequest(raw, opts = {}) {
    const { fetchFn, maxBytes = 2 * 1024 * 1024, timeoutMs = 15000 } = opts;
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0)
        throw new RangeError('maxBytes 必须为正整数');
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    let current = raw;
    let curMethod = opts.method ?? 'GET';
    const curHeaders = opts.headers;
    let curBody = opts.body;
    for (let hop = 0; hop <= 6; hop++) {
        signal.throwIfAborted();
        const target = await validatePublicTargetUrl(current, opts);
        signal.throwIfAborted();
        const response = fetchFn
            ? await readAdapter(fetchFn, target.url, maxBytes, timeoutMs, signal, curMethod, curHeaders, curBody)
            : await readNative(target, maxBytes, signal, curMethod, curHeaders, curBody);
        signal.throwIfAborted();
        if (opts.followRedirects !== false && redirects.has(response.statusCode)) {
            if (!response.location)
                throw new Error('重定向缺少 Location');
            const next = new URL(response.location, target.url);
            if (next.hostname.toLowerCase() === 'passport.weibo.com') {
                const unwrapped = next.searchParams.get('url') || '';
                if (unwrapped && /^https?:\/\//i.test(unwrapped)) {
                    const valid = await validatePublicTargetUrl(unwrapped, opts);
                    return {
                        finalUrl: valid.url.href,
                        statusCode: 200,
                        location: '',
                        headers: response.headers,
                        buffer: Buffer.alloc(0),
                    };
                }
            }
            if (/^(?:passport|login|accounts)\./i.test(next.hostname))
                throw blocked('遇到身份验证页面，已停止公开媒体请求');
            current = next.href;
            if (response.statusCode === 303 ||
                ((response.statusCode === 301 || response.statusCode === 302) && curMethod === 'POST')) {
                curMethod = 'GET';
                curBody = undefined;
            }
            continue;
        }
        return { finalUrl: target.url.href, ...response };
    }
    throw new Error('重定向次数过多，已停止');
}
