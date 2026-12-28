function versionParts(value) {
    return String(value || '')
        .split('-', 1)[0]
        .split('.')
        .map(Number);
}
/**
 * 扩展市场与发布器共用的无环底层 ZIP 解包/打包与版本比较工具 (src/extension-zip.js)
 *
 * 独立为纯叶子模块（零业务上层依赖），彻底消除 extension-market <-> extension-publisher <-> market-remote-import 循环引用。
 */
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
export const MARKET_SCHEMA_VERSION = 1;
export const EXTENSION_API_VERSION = 1;
export const ID_RE = /^[a-z][a-z0-9-]{1,39}$/;
export const MAX_ZIP_BYTES = 20 * 1024 * 1024;
export const MAX_UNPACKED_BYTES = 50 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 500;
export function compareVersions(a, b) {
    const x = versionParts(a), y = versionParts(b);
    for (let i = 0; i < 3; i += 1) {
        if ((x[i] || 0) !== (y[i] || 0))
            return (x[i] || 0) > (y[i] || 0) ? 1 : -1;
    }
    return 0;
}
export function safeZipPath(name) {
    if (typeof name !== 'string' || !name)
        return false;
    if (name.includes('\\') || name.includes('\0') || name.startsWith('/') || /^[a-zA-Z]:/.test(name)) {
        return false;
    }
    const trimmed = name.endsWith('/') ? name.slice(0, -1) : name;
    if (!trimmed)
        return false;
    return trimmed.split('/').every((seg) => Boolean(seg) && seg !== '.' && seg !== '..');
}
export function readZipBuffer(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 22) {
        throw new Error('不是有效的 zip');
    }
    let end = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i -= 1) {
        if (buf.readUInt32LE(i) === 0x06054b50) {
            end = i;
            break;
        }
    }
    if (end < 0)
        throw new Error('不是有效的 zip');
    const count = buf.readUInt16LE(end + 10);
    if (count > MAX_ZIP_ENTRIES)
        throw new Error(`zip 文件数量超过上限 (${MAX_ZIP_ENTRIES})`);
    let p = buf.readUInt32LE(end + 16);
    const files = new Map();
    let total = 0;
    for (let i = 0; i < count; i += 1) {
        if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) {
            throw new Error('zip 目录损坏');
        }
        const flags = buf.readUInt16LE(p + 8);
        const method = buf.readUInt16LE(p + 10);
        const crc = buf.readUInt32LE(p + 16);
        const packed = buf.readUInt32LE(p + 20);
        const size = buf.readUInt32LE(p + 24);
        const nameLen = buf.readUInt16LE(p + 28);
        const extraLen = buf.readUInt16LE(p + 30);
        const commentLen = buf.readUInt16LE(p + 32);
        const externalAttr = buf.readUInt32LE(p + 38);
        const local = buf.readUInt32LE(p + 42);
        if (p + 46 + nameLen > buf.length)
            throw new Error('zip 文件名越界');
        const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
        p += 46 + nameLen + extraLen + commentLen;
        if (flags & 1)
            throw new Error('zip 不能加密');
        if (((externalAttr >>> 16) & 0o170000) === 0o120000) {
            throw new Error(`zip 不允许包含符号链接：${name}`);
        }
        if (name.endsWith('/'))
            continue;
        if (!safeZipPath(name))
            throw new Error(`zip 里有不安全的路径：${name}`);
        if (method !== 0 && method !== 8)
            throw new Error(`zip 用了不支持的压缩方式：${name}`);
        total += size;
        if (total > MAX_UNPACKED_BYTES)
            throw new Error('解压后体积超过上限');
        if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) {
            throw new Error('zip 文件头损坏');
        }
        const localNameLen = buf.readUInt16LE(local + 26);
        const localExtraLen = buf.readUInt16LE(local + 28);
        const start = local + 30 + localNameLen + localExtraLen;
        if (start + packed > buf.length)
            throw new Error(`zip 数据越界：${name}`);
        const raw = buf.subarray(start, start + packed);
        const data = method === 8 ? inflateRawSync(raw, { maxOutputLength: MAX_UNPACKED_BYTES }) : Buffer.from(raw);
        if (data.length !== size || crc32(data) >>> 0 !== crc) {
            throw new Error(`zip 校验失败：${name}`);
        }
        files.set(name, data);
    }
    return files;
}
export function createZipBuffer(entriesInput) {
    const entries = entriesInput instanceof Map
        ? [...entriesInput.entries()]
        : Array.isArray(entriesInput)
            ? entriesInput
            : Object.entries(entriesInput || {});
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    for (const [rawName, rawContent] of entries) {
        const name = String(rawName || '').replace(/\\/g, '/');
        if (!safeZipPath(name) || name.endsWith('/')) {
            throw new Error(`非法的 zip 条目路径：${rawName}`);
        }
        const nameBuf = Buffer.from(name, 'utf8');
        const dataBuf = Buffer.isBuffer(rawContent)
            ? rawContent
            : Buffer.from(String(rawContent ?? ''), 'utf8');
        const crc = crc32(dataBuf) >>> 0;
        const deflated = deflateRawSync(dataBuf);
        const useDeflate = deflated.length < dataBuf.length;
        const method = useDeflate ? 8 : 0;
        const bodyBuf = useDeflate ? deflated : dataBuf;
        const localHdr = Buffer.alloc(30);
        localHdr.writeUInt32LE(0x04034b50, 0);
        localHdr.writeUInt16LE(20, 4);
        localHdr.writeUInt16LE(0x0800, 6);
        localHdr.writeUInt16LE(method, 8);
        localHdr.writeUInt16LE(0, 10);
        localHdr.writeUInt16LE(0, 12);
        localHdr.writeUInt32LE(crc, 14);
        localHdr.writeUInt32LE(bodyBuf.length, 18);
        localHdr.writeUInt32LE(dataBuf.length, 22);
        localHdr.writeUInt16LE(nameBuf.length, 26);
        localHdr.writeUInt16LE(0, 28);
        localParts.push(localHdr, nameBuf, bodyBuf);
        const centralHdr = Buffer.alloc(46);
        centralHdr.writeUInt32LE(0x02014b50, 0);
        centralHdr.writeUInt16LE(20, 4);
        centralHdr.writeUInt16LE(20, 6);
        centralHdr.writeUInt16LE(0x0800, 8);
        centralHdr.writeUInt16LE(method, 10);
        centralHdr.writeUInt16LE(0, 12);
        centralHdr.writeUInt16LE(0, 14);
        centralHdr.writeUInt32LE(crc, 16);
        centralHdr.writeUInt32LE(bodyBuf.length, 20);
        centralHdr.writeUInt32LE(dataBuf.length, 24);
        centralHdr.writeUInt16LE(nameBuf.length, 28);
        centralHdr.writeUInt16LE(0, 30);
        centralHdr.writeUInt16LE(0, 32);
        centralHdr.writeUInt16LE(0, 34);
        centralHdr.writeUInt16LE(0, 36);
        centralHdr.writeUInt32LE(0, 38);
        centralHdr.writeUInt32LE(offset, 42);
        centralParts.push(centralHdr, nameBuf);
        offset += localHdr.length + nameBuf.length + bodyBuf.length;
    }
    const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralSize, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);
    return Buffer.concat([...localParts, ...centralParts, eocd]);
}
