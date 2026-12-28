/** Anonymous, read-only public media transport. Every redirect gets its own validated address. */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
function ipv4FromLast32(lower) {
    const parts = String(lower || '').split(':');
    if (parts.length < 2)
        return null;
    const last = parts[parts.length - 1];
    const secondLast = parts[parts.length - 2];
    if (/^\d+\.\d+\.\d+\.\d+$/.test(last))
        return last;
    if (/^[0-9a-f]{1,4}$/.test(secondLast) && /^[0-9a-f]{1,4}$/.test(last)) {
        const num = (parseInt(secondLast, 16) << 16) + parseInt(last, 16);
        return `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
    }
    return null;
}
export function parseEmbeddedIpv4(h) {
    const lower = String(h || '')
        .toLowerCase()
        .replace(/^\[|\]$/g, '');
    if (!lower.includes(':'))
        return null;
    const dotted = lower.match(/(\d+\.\d+\.\d+\.\d+)$/);
    if (dotted)
        return dotted[1];
    const m = lower.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (m) {
        const num = (parseInt(m[1], 16) << 16) + parseInt(m[2], 16);
        return `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
    }
    // 兼容 ::ffff:0:7f00:1、::ffff:0:c0a8:101、::c0a8:101 等非规范 IPv4-mapped/compatible 写法。
    if (lower.startsWith('::ffff:') || lower.startsWith('::')) {
        const embedded = ipv4FromLast32(lower);
        if (embedded)
            return embedded;
    }
    // NAT64 前缀（64:ff9b::/96 与 64:ff9b:1::/48）内嵌 IPv4，例如 64:ff9b::c0a8:101 -> 192.168.1.1
    if (lower.startsWith('64:ff9b')) {
        const embedded = ipv4FromLast32(lower);
        if (embedded)
            return embedded;
    }
    const nat64 = lower.match(/^64:ff9b:(?:::)?(?:([0-9a-f]{1,4}):([0-9a-f]{1,4})|(\d+\.\d+\.\d+\.\d+))$/i);
    if (nat64) {
        if (nat64[3])
            return nat64[3];
        const num = (parseInt(nat64[1], 16) << 16) + parseInt(nat64[2], 16);
        return `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
    }
    return null;
}
function expandIpv6Groups(rawIp) {
    let clean = String(rawIp || '')
        .toLowerCase()
        .replace(/^\[|\]$/g, '');
    const zoneIdx = clean.indexOf('%');
    if (zoneIdx >= 0)
        clean = clean.slice(0, zoneIdx);
    if (!clean.includes(':'))
        return null;
    // 若末尾是 dotted IPv4，转换为最后两组 16-bit hex
    const dotted = clean.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
    if (dotted) {
        const octets = dotted[2].split('.').map(Number);
        if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
            return null;
        const hi = ((octets[0] << 8) | octets[1]).toString(16);
        const lo = ((octets[2] << 8) | octets[3]).toString(16);
        clean = `${dotted[1]}${hi}:${lo}`;
    }
    const halves = clean.split('::');
    if (halves.length > 2)
        return null;
    const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
    const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
    const missing = 8 - (left.length + right.length);
    if (halves.length === 1 && missing !== 0)
        return null;
    if (halves.length === 2 && missing < 0)
        return null;
    const full = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right];
    if (full.length !== 8)
        return null;
    const nums = [];
    for (const g of full) {
        if (!/^[0-9a-f]{1,4}$/i.test(g))
            return null;
        nums.push(parseInt(g, 16));
    }
    return nums;
}
export function isPrivateIp(ip) {
    let h = String(ip || '')
        .toLowerCase()
        .replace(/^\[|\]$/g, '');
    const family = net.isIP(h);
    // DNS 返回值也必须是有效 IP；不能把非法地址当成公网地址。
    if (!family || h.includes('%'))
        return true;
    if (family === 6)
        h = new URL(`http://[${h}]/`).hostname.slice(1, -1);
    if (net.isIP(h) === 4) {
        const parts = h.split('.').map(Number);
        // Azure WireServer 看起来是公网 IPv4，但在 Azure VM 内指向平台服务。
        // IPv4-mapped / NAT64 / 6to4 同样会递归到这里，不能只在 URL 字面量处拦截。
        if (h === '168.63.129.16')
            return true;
        if (parts[0] === 10)
            return true;
        if (parts[0] === 127)
            return true;
        if (parts[0] === 0)
            return true;
        if (parts[0] === 169 && parts[1] === 254)
            return true;
        if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
            return true;
        if (parts[0] === 192 && parts[1] === 168)
            return true;
        if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127)
            return true;
        if (parts[0] === 198 && parts[1] >= 18 && parts[1] <= 19)
            return true;
        if (parts[0] === 192 && parts[1] === 0 && parts[2] === 0)
            return true;
        if (parts[0] >= 224)
            return true;
        return false;
    }
    if (net.isIP(h) === 6) {
        if (h === '::' || h === '::1')
            return true;
        if (h.startsWith('fc') || h.startsWith('fd'))
            return true;
        if (/^fe[89ab]/.test(h))
            return true;
        if (h.startsWith('fec') || h.startsWith('fed') || h.startsWith('fee') || h.startsWith('fef'))
            return true;
        // 本地 NAT64 前缀的 IPv4 位布局不等同 /96；整个本地前缀均不可供公网抓取。
        if (h.startsWith('64:ff9b:1:'))
            return true;
        if (h.startsWith('2001:db8'))
            return true;
        if (h.startsWith('2001:2:') || h.startsWith('2001:10:') || h.startsWith('2001:20:'))
            return true;
        if (h.startsWith('ff'))
            return true;
        const groups = expandIpv6Groups(h);
        if (!groups)
            return true;
        // RFC 6666 Discard-Only (100::/64)
        if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0)
            return true;
        // Teredo 隧道 (2001::/32)：可封装任意内网地址或反射，禁止公网抓取
        if (groups[0] === 0x2001 && groups[1] === 0x0000)
            return true;
        // 6to4 隧道 (2002::/16)：无论是否经过 RFC 5952 零压缩，展开后精准提取内嵌 IPv4
        if (groups[0] === 0x2002) {
            const num = (groups[1] << 16) + groups[2];
            const ipv4 = `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
            if (isPrivateIp(ipv4))
                return true;
        }
        // 统一展开检查 IPv4-compatible (::/96)、IPv4-mapped (::ffff:0:0/96)、
        // IPv4-translated (::ffff:0:0:0/96) 与 NAT64 well-known (64:ff9b::/96)，彻底免疫 RFC 5952 零压缩绕过
        const isIpv4Compat = groups[0] === 0 &&
            groups[1] === 0 &&
            groups[2] === 0 &&
            groups[3] === 0 &&
            groups[4] === 0 &&
            groups[5] === 0;
        const isIpv4Mapped = groups[0] === 0 &&
            groups[1] === 0 &&
            groups[2] === 0 &&
            groups[3] === 0 &&
            groups[4] === 0 &&
            groups[5] === 0xffff;
        const isIpv4Trans = groups[0] === 0 &&
            groups[1] === 0 &&
            groups[2] === 0 &&
            groups[3] === 0 &&
            groups[4] === 0xffff &&
            groups[5] === 0;
        const isNat64Wk = groups[0] === 0x0064 &&
            groups[1] === 0xff9b &&
            groups[2] === 0 &&
            groups[3] === 0 &&
            groups[4] === 0 &&
            groups[5] === 0;
        if (isIpv4Compat || isIpv4Mapped || isIpv4Trans || isNat64Wk) {
            const num = (groups[6] << 16) + groups[7];
            const ipv4 = `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
            return isPrivateIp(ipv4);
        }
        const embedded = parseEmbeddedIpv4(h);
        if (embedded)
            return isPrivateIp(embedded);
        return false;
    }
    return true;
}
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
