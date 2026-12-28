import zlib from 'node:zlib';
// ── 零依赖纯 Node.js 标准 ZIP 构建与自校验器 (PKZIP 2.0, UTF-8) ──────────────
const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let k = 0; k < 8; k += 1) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[i] = c >>> 0;
    }
    return table;
})();
function crc32Buffer(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
        c = (CRC32_TABLE[(c ^ buf.readUInt8(i)) & 0xff] ?? 0) ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}
export function buildDeterministicZipBuffer(entries) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    const dosTime = 0x0000;
    const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
    for (const item of entries) {
        const relPath = String(item.path || '')
            .replace(/\\/g, '/')
            .replace(/^\/+/, '');
        if (!relPath || relPath.includes('..')) {
            throw new Error(`非法 ZIP 条目路径: ${item.path}`);
        }
        const nameBuf = Buffer.from(relPath, 'utf8');
        const rawBuf = Buffer.isBuffer(item.data) ? item.data : Buffer.from(String(item.data ?? ''), 'utf8');
        const crc = crc32Buffer(rawBuf);
        const storeOnly = item.store === true || /\.(?:webp|png|jpe?g|gif|zip)$/i.test(relPath);
        const deflated = storeOnly ? rawBuf : zlib.deflateRawSync(rawBuf, { level: 9 });
        const useDeflate = !storeOnly && deflated.length < rawBuf.length;
        const compBuf = useDeflate ? deflated : rawBuf;
        const method = useDeflate ? 8 : 0;
        const flags = 0x0800;
        const localHdr = Buffer.alloc(30);
        localHdr.writeUInt32LE(0x04034b50, 0);
        localHdr.writeUInt16LE(20, 4);
        localHdr.writeUInt16LE(flags, 6);
        localHdr.writeUInt16LE(method, 8);
        localHdr.writeUInt16LE(dosTime, 10);
        localHdr.writeUInt16LE(dosDate, 12);
        localHdr.writeUInt32LE(crc, 14);
        localHdr.writeUInt32LE(compBuf.length, 18);
        localHdr.writeUInt32LE(rawBuf.length, 22);
        localHdr.writeUInt16LE(nameBuf.length, 26);
        localHdr.writeUInt16LE(0, 28);
        localParts.push(localHdr, nameBuf, compBuf);
        const centHdr = Buffer.alloc(46);
        centHdr.writeUInt32LE(0x02014b50, 0);
        centHdr.writeUInt16LE(20, 4);
        centHdr.writeUInt16LE(20, 6);
        centHdr.writeUInt16LE(flags, 8);
        centHdr.writeUInt16LE(method, 10);
        centHdr.writeUInt16LE(dosTime, 12);
        centHdr.writeUInt16LE(dosDate, 14);
        centHdr.writeUInt32LE(crc, 16);
        centHdr.writeUInt32LE(compBuf.length, 20);
        centHdr.writeUInt32LE(rawBuf.length, 24);
        centHdr.writeUInt16LE(nameBuf.length, 28);
        centHdr.writeUInt16LE(0, 30);
        centHdr.writeUInt16LE(0, 32);
        centHdr.writeUInt16LE(0, 34);
        centHdr.writeUInt16LE(0, 36);
        centHdr.writeUInt16LE(0, 38);
        centHdr.writeUInt32LE(offset, 42);
        centralParts.push(centHdr, nameBuf);
        offset += localHdr.length + nameBuf.length + compBuf.length;
    }
    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);
    return Buffer.concat([...localParts, centralBuf, eocd]);
}
export function readZipEntriesFromBuffer(zipBuf) {
    if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 22) {
        throw new Error('无效的 ZIP 数据');
    }
    let eocdPos = -1;
    for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65557); i -= 1) {
        if (zipBuf.readUInt32LE(i) === 0x06054b50) {
            eocdPos = i;
            break;
        }
    }
    if (eocdPos < 0)
        throw new Error('找不到 ZIP EOCD 结尾签名');
    const totalEntries = zipBuf.readUInt16LE(eocdPos + 10);
    const centralOffset = zipBuf.readUInt32LE(eocdPos + 16);
    const out = new Map();
    let ptr = centralOffset;
    for (let idx = 0; idx < totalEntries; idx += 1) {
        if (zipBuf.readUInt32LE(ptr) !== 0x02014b50) {
            throw new Error('损坏的 ZIP Central Directory 头');
        }
        const method = zipBuf.readUInt16LE(ptr + 10);
        const compSize = zipBuf.readUInt32LE(ptr + 20);
        const uncompSize = zipBuf.readUInt32LE(ptr + 24);
        const nameLen = zipBuf.readUInt16LE(ptr + 28);
        const extraLen = zipBuf.readUInt16LE(ptr + 30);
        const commentLen = zipBuf.readUInt16LE(ptr + 32);
        const localOffset = zipBuf.readUInt32LE(ptr + 42);
        const entryName = zipBuf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
        ptr += 46 + nameLen + extraLen + commentLen;
        if (zipBuf.readUInt32LE(localOffset) !== 0x04034b50) {
            throw new Error(`损坏的 ZIP Local Header (${entryName})`);
        }
        const lNameLen = zipBuf.readUInt16LE(localOffset + 26);
        const lExtraLen = zipBuf.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + lNameLen + lExtraLen;
        const compSlice = zipBuf.subarray(dataStart, dataStart + compSize);
        const rawData = method === 0
            ? Buffer.from(compSlice)
            : method === 8
                ? zlib.inflateRawSync(compSlice)
                : (() => {
                    throw new Error(`不支持的压缩算法 ${method}`);
                })();
        if (rawData.length !== uncompSize) {
            throw new Error(`解压后字节数不一致 (${entryName})`);
        }
        out.set(entryName, rawData);
    }
    return out;
}
