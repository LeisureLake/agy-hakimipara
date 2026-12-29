/** Shared address classification. No DNS, proxy, or transport dependency. */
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
    if (family === 4) {
        const parts = h.split('.').map(Number);
        // Azure WireServer 看起来是公网 IPv4，但在 Azure VM 内指向平台服务。
        // IPv4-mapped / NAT64 / 6to4 同样会递归到这里，不能只在 URL 字面量处拦截。
        if (h === '168.63.129.16')
            return true;
        if ([0, 10, 127].includes(parts[0]))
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
    if (family === 6) {
        if (h === '::' || h === '::1')
            return true;
        if (/^(?:f[cd]|fe[89a-f])/.test(h))
            return true;
        // 本地 NAT64 前缀的 IPv4 位布局不等同 /96；整个本地前缀均不可供公网抓取。
        if (h.startsWith('64:ff9b:1:'))
            return true;
        if (h.startsWith('2001:db8'))
            return true;
        if (/^2001:(?:2|10|20):/.test(h))
            return true;
        if (h.startsWith('ff'))
            return true;
        const groups = expandIpv6Groups(h);
        if (!groups)
            return true;
        // RFC 6666 Discard-Only (100::/64)
        if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0)
            return true;
        return classifyEmbeddedAddress(groups, h);
    }
    return true;
}
function classifyEmbeddedAddress(groups, h) {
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
