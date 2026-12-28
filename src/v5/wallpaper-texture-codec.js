import zlib from 'node:zlib';
// ── 纯 Node PKGV + LZ4 + TEXB0001..0004 解包与 DXT1/3/5 -> PNG 转换器 ──────
class BinaryReader {
    buf;
    pos;
    constructor(buf, offset = 0) {
        this.buf = buf;
        this.pos = offset;
    }
    rem() {
        return this.buf.length - this.pos;
    }
    i32() {
        if (this.rem() < 4)
            throw new Error('EOF i32');
        const v = this.buf.readInt32LE(this.pos);
        this.pos += 4;
        return v;
    }
    u32() {
        if (this.rem() < 4)
            throw new Error('EOF u32');
        const v = this.buf.readUInt32LE(this.pos);
        this.pos += 4;
        return v;
    }
    sizedString(maxLen = 2048) {
        const len = this.i32();
        if (len < 0 || len > maxLen || this.rem() < len)
            throw new Error(`Invalid sizedString len=${len}`);
        const s = this.buf.subarray(this.pos, this.pos + len).toString('utf8');
        this.pos += len;
        return s;
    }
    nstring(maxLen = 32) {
        const endLimit = Math.min(this.buf.length, this.pos + maxLen);
        let nul = -1;
        for (let i = this.pos; i < endLimit; i += 1) {
            if (this.buf[i] === 0) {
                nul = i;
                break;
            }
        }
        if (nul < 0)
            throw new Error('Unterminated nstring');
        const s = this.buf.subarray(this.pos, nul).toString('ascii');
        this.pos = nul + 1;
        return s;
    }
    bytes(n) {
        if (n < 0 || this.rem() < n)
            throw new Error(`EOF bytes(${n})`);
        const slice = this.buf.subarray(this.pos, this.pos + n);
        this.pos += n;
        return slice;
    }
}
export function parsePkgArchive(pkgBuf) {
    if (!Buffer.isBuffer(pkgBuf) || pkgBuf.length < 16) {
        throw new Error('无效的 PKGV 容器数据');
    }
    const r = new BinaryReader(pkgBuf, 0);
    const magic = r.sizedString(32);
    if (!magic.startsWith('PKGV')) {
        throw new Error(`未知的 PKG 魔数: ${magic.slice(0, 12)}`);
    }
    const count = r.i32();
    if (count < 0 || count > 100_000) {
        throw new Error(`PKGV 条目数量异常: ${count}`);
    }
    const rawEntries = [];
    for (let i = 0; i < count; i += 1) {
        const entryPath = r.sizedString(2048).replace(/\\/g, '/').replace(/^\/+/, '');
        const relOffset = r.u32();
        const length = r.u32();
        rawEntries.push({ path: entryPath, relOffset, length });
    }
    const dataBase = r.pos;
    const entries = [];
    for (const ent of rawEntries) {
        const absStart = dataBase + ent.relOffset;
        const absEnd = absStart + ent.length;
        if (ent.length > 0 &&
            absStart >= dataBase &&
            absEnd <= pkgBuf.length &&
            ent.length <= 256 * 1024 * 1024) {
            entries.push({
                path: ent.path,
                offset: absStart,
                length: ent.length,
                slice: () => pkgBuf.subarray(absStart, absEnd),
            });
        }
    }
    return { magic, entries };
}
export function lz4DecompressBlock(src, uncompressedLen) {
    if (uncompressedLen < 0 || uncompressedLen > 128 * 1024 * 1024) {
        throw new Error(`LZ4 目标体积超限: ${uncompressedLen}`);
    }
    const dst = Buffer.allocUnsafe(uncompressedLen);
    let sPos = 0;
    let dPos = 0;
    while (sPos < src.length) {
        const token = src[sPos++];
        let litLen = token >>> 4;
        if (litLen === 15) {
            let b;
            do {
                if (sPos >= src.length)
                    throw new Error('LZ4 literal length EOF');
                b = src[sPos++];
                litLen += b;
            } while (b === 255);
        }
        if (sPos + litLen > src.length || dPos + litLen > dst.length) {
            throw new Error('LZ4 literal copy overflow');
        }
        src.copy(dst, dPos, sPos, sPos + litLen);
        sPos += litLen;
        dPos += litLen;
        if (sPos >= src.length)
            break;
        if (sPos + 2 > src.length)
            throw new Error('LZ4 offset EOF');
        const offset = src.readUInt16LE(sPos);
        sPos += 2;
        if (offset === 0 || offset > dPos)
            throw new Error('LZ4 invalid match offset');
        let matchLen = (token & 0x0f) + 4;
        if ((token & 0x0f) === 15) {
            let b;
            do {
                if (sPos >= src.length)
                    throw new Error('LZ4 match length EOF');
                b = src[sPos++];
                matchLen += b;
            } while (b === 255);
        }
        if (dPos + matchLen > dst.length)
            throw new Error('LZ4 match copy overflow');
        let mPos = dPos - offset;
        for (let i = 0; i < matchLen; i += 1) {
            dst[dPos++] = dst[mPos++];
        }
    }
    if (dPos !== uncompressedLen) {
        return dst.subarray(0, dPos);
    }
    return dst;
}
function sniffEncodedImage(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 16)
        return null;
    if (buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a) {
        const width = buf.length >= 24 ? buf.readUInt32BE(16) : 0;
        const height = buf.length >= 24 ? buf.readUInt32BE(20) : 0;
        return { mime: 'image/png', ext: '.png', width, height };
    }
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        return { mime: 'image/jpeg', ext: '.jpg', width: 0, height: 0 };
    }
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
        return { mime: 'image/webp', ext: '.webp', width: 0, height: 0 };
    }
    return null;
}
function sniffMp4Magic(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 16)
        return false;
    return buf.subarray(4, 8).toString('ascii') === 'ftyp';
}
function unpackRgb565(c) {
    const r5 = (c >>> 11) & 0x1f;
    const g6 = (c >>> 5) & 0x3f;
    const b5 = c & 0x1f;
    return [(r5 << 3) | (r5 >>> 2), (g6 << 2) | (g6 >>> 4), (b5 << 3) | (b5 >>> 2)];
}
function decodeDxt1(src, width, height) {
    const out = Buffer.alloc(width * height * 4);
    const blocksX = Math.ceil(width / 4);
    const blocksY = Math.ceil(height / 4);
    let off = 0;
    for (let by = 0; by < blocksY; by += 1) {
        for (let bx = 0; bx < blocksX; bx += 1) {
            if (off + 8 > src.length)
                return out;
            const c0 = src.readUInt16LE(off);
            const c1 = src.readUInt16LE(off + 2);
            const bits = src.readUInt32LE(off + 4);
            off += 8;
            const [r0, g0, b0] = unpackRgb565(c0);
            const [r1, g1, b1] = unpackRgb565(c1);
            const palette = [
                [r0, g0, b0, 255],
                [r1, g1, b1, 255],
                c0 > c1
                    ? [Math.round((2 * r0 + r1) / 3), Math.round((2 * g0 + g1) / 3), Math.round((2 * b0 + b1) / 3), 255]
                    : [Math.round((r0 + r1) / 2), Math.round((g0 + g1) / 2), Math.round((b0 + b1) / 2), 255],
                c0 > c1
                    ? [Math.round((r0 + 2 * r1) / 3), Math.round((g0 + 2 * g1) / 3), Math.round((b0 + 2 * b1) / 3), 255]
                    : [0, 0, 0, 0],
            ];
            for (let py = 0; py < 4; py += 1) {
                const y = by * 4 + py;
                if (y >= height)
                    continue;
                for (let px = 0; px < 4; px += 1) {
                    const x = bx * 4 + px;
                    if (x >= width)
                        continue;
                    const idx = (bits >>> (2 * (py * 4 + px))) & 0x03;
                    const dstIdx = (y * width + x) * 4;
                    const col = palette[idx];
                    out[dstIdx] = col[0];
                    out[dstIdx + 1] = col[1];
                    out[dstIdx + 2] = col[2];
                    out[dstIdx + 3] = col[3];
                }
            }
        }
    }
    return out;
}
function decodeDxt3(src, width, height) {
    const out = Buffer.alloc(width * height * 4);
    const blocksX = Math.ceil(width / 4);
    const blocksY = Math.ceil(height / 4);
    let off = 0;
    for (let by = 0; by < blocksY; by += 1) {
        for (let bx = 0; bx < blocksX; bx += 1) {
            if (off + 16 > src.length)
                return out;
            const alphaLo = src.readUInt32LE(off);
            const alphaHi = src.readUInt32LE(off + 4);
            const c0 = src.readUInt16LE(off + 8);
            const c1 = src.readUInt16LE(off + 10);
            const bits = src.readUInt32LE(off + 12);
            off += 16;
            const [r0, g0, b0] = unpackRgb565(c0);
            const [r1, g1, b1] = unpackRgb565(c1);
            const palette = [
                [r0, g0, b0],
                [r1, g1, b1],
                [Math.round((2 * r0 + r1) / 3), Math.round((2 * g0 + g1) / 3), Math.round((2 * b0 + b1) / 3)],
                [Math.round((r0 + 2 * r1) / 3), Math.round((g0 + 2 * g1) / 3), Math.round((b0 + 2 * b1) / 3)],
            ];
            for (let py = 0; py < 4; py += 1) {
                const y = by * 4 + py;
                if (y >= height)
                    continue;
                for (let px = 0; px < 4; px += 1) {
                    const x = bx * 4 + px;
                    if (x >= width)
                        continue;
                    const pIdx = py * 4 + px;
                    const a4 = pIdx < 8 ? (alphaLo >>> (pIdx * 4)) & 0x0f : (alphaHi >>> ((pIdx - 8) * 4)) & 0x0f;
                    const cIdx = (bits >>> (2 * pIdx)) & 0x03;
                    const dstIdx = (y * width + x) * 4;
                    out[dstIdx] = palette[cIdx][0];
                    out[dstIdx + 1] = palette[cIdx][1];
                    out[dstIdx + 2] = palette[cIdx][2];
                    out[dstIdx + 3] = (a4 << 4) | a4;
                }
            }
        }
    }
    return out;
}
function decodeDxt5(src, width, height) {
    const out = Buffer.alloc(width * height * 4);
    const blocksX = Math.ceil(width / 4);
    const blocksY = Math.ceil(height / 4);
    let off = 0;
    for (let by = 0; by < blocksY; by += 1) {
        for (let bx = 0; bx < blocksX; bx += 1) {
            if (off + 16 > src.length)
                return out;
            const a0 = src[off];
            const a1 = src[off + 1];
            const alphaBits = BigInt(src.readUInt16LE(off + 2)) | (BigInt(src.readUInt32LE(off + 4)) << 16n);
            const alphas = new Uint8Array(8);
            alphas[0] = a0;
            alphas[1] = a1;
            if (a0 > a1) {
                for (let i = 1; i <= 6; i += 1)
                    alphas[i + 1] = Math.round(((7 - i) * a0 + i * a1) / 7);
            }
            else {
                for (let i = 1; i <= 4; i += 1)
                    alphas[i + 1] = Math.round(((5 - i) * a0 + i * a1) / 5);
                alphas[6] = 0;
                alphas[7] = 255;
            }
            const c0 = src.readUInt16LE(off + 8);
            const c1 = src.readUInt16LE(off + 10);
            const bits = src.readUInt32LE(off + 12);
            off += 16;
            const [r0, g0, b0] = unpackRgb565(c0);
            const [r1, g1, b1] = unpackRgb565(c1);
            const palette = [
                [r0, g0, b0],
                [r1, g1, b1],
                [Math.round((2 * r0 + r1) / 3), Math.round((2 * g0 + g1) / 3), Math.round((2 * b0 + b1) / 3)],
                [Math.round((r0 + 2 * r1) / 3), Math.round((g0 + 2 * g1) / 3), Math.round((b0 + 2 * b1) / 3)],
            ];
            for (let py = 0; py < 4; py += 1) {
                const y = by * 4 + py;
                if (y >= height)
                    continue;
                for (let px = 0; px < 4; px += 1) {
                    const x = bx * 4 + px;
                    if (x >= width)
                        continue;
                    const pIdx = py * 4 + px;
                    const aIdx = Number((alphaBits >> BigInt(3 * pIdx)) & 0x07n);
                    const cIdx = (bits >>> (2 * pIdx)) & 0x03;
                    const dstIdx = (y * width + x) * 4;
                    out[dstIdx] = palette[cIdx][0];
                    out[dstIdx + 1] = palette[cIdx][1];
                    out[dstIdx + 2] = palette[cIdx][2];
                    out[dstIdx + 3] = alphas[aIdx];
                }
            }
        }
    }
    return out;
}
function cropRgba(rgba, srcW, srcH, dstW, dstH) {
    if (srcW === dstW && srcH === dstH)
        return rgba;
    const w = Math.min(srcW, dstW);
    const h = Math.min(srcH, dstH);
    const out = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y += 1) {
        const srcStart = y * srcW * 4;
        rgba.copy(out, y * w * 4, srcStart, srcStart + w * 4);
    }
    return out;
}
function paethPredictor(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc)
        return a;
    if (pb <= pc)
        return b;
    return c;
}
/**
 * 采样估算标准 PNG（RGBA / Gray+Alpha）的真实不透明像素占比，修复内嵌透明前景 PNG 被误判为 1.0 的问题（Issue #55 Bug A）。
 */
export function estimatePngOpaqueRatio(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 33)
        return 1;
    if (buf[0] !== 0x89 ||
        buf[1] !== 0x50 ||
        buf[2] !== 0x4e ||
        buf[3] !== 0x47 ||
        buf[4] !== 0x0d ||
        buf[5] !== 0x0a ||
        buf[6] !== 0x1a ||
        buf[7] !== 0x0a) {
        return 1;
    }
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    const bitDepth = buf[24];
    const colorType = buf[25];
    const interlace = buf[28];
    if (width <= 0 || height <= 0 || width > 8192 || height > 8192)
        return 1;
    // 仅带 Alpha 通道（4=Gray+Alpha, 6=RGBA）可能含透明前景；其余格式视为不透明
    if (colorType !== 4 && colorType !== 6)
        return 1;
    if (bitDepth !== 8 || interlace !== 0)
        return 1;
    const bpp = colorType === 6 ? 4 : 2;
    const stride = width * bpp;
    const expectedRaw = (stride + 1) * height;
    if (expectedRaw > 140 * 1024 * 1024)
        return 1;
    const idatParts = [];
    let off = 8;
    while (off + 12 <= buf.length) {
        const chunkLen = buf.readUInt32BE(off);
        const chunkType = buf.subarray(off + 4, off + 8).toString('ascii');
        const dataStart = off + 8;
        const dataEnd = dataStart + chunkLen;
        if (dataEnd + 4 > buf.length)
            break;
        if (chunkType === 'IDAT') {
            idatParts.push(buf.subarray(dataStart, dataEnd));
        }
        else if (chunkType === 'IEND') {
            break;
        }
        off = dataEnd + 4;
    }
    if (!idatParts.length)
        return 1;
    let raw;
    try {
        raw = zlib.inflateSync(Buffer.concat(idatParts));
    }
    catch {
        return 1;
    }
    if (!raw || raw.length < expectedRaw)
        return 1;
    const stepX = Math.max(1, Math.floor(width / 64));
    const stepY = Math.max(1, Math.floor(height / 64));
    let prevRow = new Uint8Array(stride);
    let curRow = new Uint8Array(stride);
    let total = 0;
    let opaque = 0;
    const alphaOff = bpp - 1;
    for (let y = 0; y < height; y += 1) {
        const rowStart = y * (stride + 1);
        const filter = raw[rowStart];
        const srcStart = rowStart + 1;
        if (filter === 0) {
            curRow.set(raw.subarray(srcStart, srcStart + stride));
        }
        else if (filter === 1) {
            for (let i = 0; i < stride; i += 1) {
                const left = i >= bpp ? curRow[i - bpp] : 0;
                curRow[i] = (raw[srcStart + i] + left) & 0xff;
            }
        }
        else if (filter === 2) {
            for (let i = 0; i < stride; i += 1) {
                curRow[i] = (raw[srcStart + i] + prevRow[i]) & 0xff;
            }
        }
        else if (filter === 3) {
            for (let i = 0; i < stride; i += 1) {
                const left = i >= bpp ? curRow[i - bpp] : 0;
                const up = prevRow[i];
                curRow[i] = (raw[srcStart + i] + ((left + up) >>> 1)) & 0xff;
            }
        }
        else if (filter === 4) {
            for (let i = 0; i < stride; i += 1) {
                const left = i >= bpp ? curRow[i - bpp] : 0;
                const up = prevRow[i];
                const upLeft = i >= bpp ? prevRow[i - bpp] : 0;
                curRow[i] = (raw[srcStart + i] + paethPredictor(left, up, upLeft)) & 0xff;
            }
        }
        else {
            return 1;
        }
        if (y % stepY === 0) {
            for (let x = 0; x < width; x += stepX) {
                total += 1;
                if (curRow[x * bpp + alphaOff] >= 128)
                    opaque += 1;
            }
        }
        const tmp = prevRow;
        prevRow = curRow;
        curRow = tmp;
    }
    return total > 0 ? opaque / total : 1;
}
function estimateRgbaOpaqueRatio(rgba, width, height) {
    if (!rgba || width <= 0 || height <= 0)
        return 1;
    const stepX = Math.max(1, Math.floor(width / 64));
    const stepY = Math.max(1, Math.floor(height / 64));
    let total = 0;
    let opaque = 0;
    for (let y = 0; y < height; y += stepY) {
        for (let x = 0; x < width; x += stepX) {
            total += 1;
            if (rgba[(y * width + x) * 4 + 3] >= 128)
                opaque += 1;
        }
    }
    return total > 0 ? opaque / total : 1;
}
const CRC32_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let k = 0; k < 8; k += 1) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        t[i] = c >>> 0;
    }
    return t;
})();
function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
        c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}
function makePngChunk(typeAscii, dataBuf) {
    const typeBuf = Buffer.from(typeAscii, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(dataBuf.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, dataBuf])), 0);
    return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}
export function encodeRgbaToPng(rgba, width, height) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;
    const stride = width * 4;
    const rawScanlines = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y += 1) {
        const dstOff = y * (stride + 1);
        rawScanlines[dstOff] = 0; // filter: None
        rgba.copy(rawScanlines, dstOff + 1, y * stride, (y + 1) * stride);
    }
    const compressed = zlib.deflateSync(rawScanlines, { level: 6 });
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        makePngChunk('IHDR', ihdr),
        makePngChunk('IDAT', compressed),
        makePngChunk('IEND', Buffer.alloc(0)),
    ]);
}
export function decodeTexBuffer(texBuf) {
    const r = new BinaryReader(texBuf, 0);
    const texv = r.nstring(16);
    if (!texv.startsWith('TEXV'))
        throw new Error('Invalid TEXV header');
    const texi = r.nstring(16);
    if (!texi.startsWith('TEXI'))
        throw new Error('Invalid TEXI header');
    const format = r.i32();
    const flags = r.i32();
    const texWidth = r.i32();
    const texHeight = r.i32();
    const imgWidth = r.i32() || texWidth;
    const imgHeight = r.i32() || texHeight;
    r.u32(); // unk
    const texb = r.nstring(16);
    if (!texb.startsWith('TEXB'))
        throw new Error('Invalid TEXB header');
    const containerVer = Number(texb.slice(4)) || 1;
    const imageCount = r.i32();
    if (imageCount < 1)
        throw new Error('Empty TEXB');
    if (containerVer >= 3) {
        r.i32(); // freeImageFormat
    }
    let isVideoMp4 = false;
    if (containerVer >= 4) {
        isVideoMp4 = r.i32() === 1;
    }
    const mipCount = r.i32();
    if (mipCount < 1 || mipCount > 64)
        throw new Error(`Invalid mipCount=${mipCount}`);
    const mipW = r.i32();
    const mipH = r.i32();
    let lz4Flag = 0;
    let decompressedSize = 0;
    if (containerVer >= 2) {
        lz4Flag = r.i32();
        decompressedSize = r.i32();
    }
    const byteCount = r.i32();
    if (byteCount <= 0 || byteCount > 128 * 1024 * 1024)
        throw new Error('Invalid TEX mip byteCount');
    let payload = r.bytes(byteCount);
    if (lz4Flag === 1 && decompressedSize > 0) {
        payload = lz4DecompressBlock(payload, decompressedSize);
    }
    if (isVideoMp4 || (flags & 0x20) !== 0 || sniffMp4Magic(payload)) {
        if (sniffMp4Magic(payload)) {
            return {
                kind: 'video',
                mime: 'video/mp4',
                ext: '.mp4',
                buffer: Buffer.from(payload),
                width: imgWidth,
                height: imgHeight,
                opaqueRatio: 1,
            };
        }
        throw new Error('Unsupported video texture payload');
    }
    const encoded = sniffEncodedImage(payload);
    if (encoded) {
        const buf = Buffer.from(payload);
        const opaqueRatio = encoded.ext === '.png' ? estimatePngOpaqueRatio(buf) : 1;
        return {
            kind: 'encoded',
            mime: encoded.mime,
            ext: encoded.ext,
            buffer: buf,
            width: encoded.width || imgWidth || mipW,
            height: encoded.height || imgHeight || mipH,
            opaqueRatio,
        };
    }
    if (mipW <= 0 || mipH <= 0 || mipW > 8192 || mipH > 8192) {
        throw new Error(`Invalid mip dimensions ${mipW}x${mipH}`);
    }
    let rgba;
    if (format === 0) {
        if (payload.length < mipW * mipH * 4)
            throw new Error('Short RGBA8888 payload');
        rgba = payload.subarray(0, mipW * mipH * 4);
    }
    else if (format === 7) {
        rgba = decodeDxt1(payload, mipW, mipH);
    }
    else if (format === 6) {
        rgba = decodeDxt3(payload, mipW, mipH);
    }
    else if (format === 4) {
        rgba = decodeDxt5(payload, mipW, mipH);
    }
    else if (format === 8) {
        if (payload.length < mipW * mipH * 2)
            throw new Error('Short RG88 payload');
        rgba = Buffer.allocUnsafe(mipW * mipH * 4);
        for (let i = 0, p = 0; i < mipW * mipH; i += 1, p += 2) {
            const luma = payload[p];
            const alpha = payload[p + 1];
            const o = i * 4;
            rgba[o] = luma;
            rgba[o + 1] = luma;
            rgba[o + 2] = luma;
            rgba[o + 3] = alpha;
        }
    }
    else if (format === 9) {
        if (payload.length < mipW * mipH)
            throw new Error('Short R8 payload');
        rgba = Buffer.allocUnsafe(mipW * mipH * 4);
        for (let i = 0; i < mipW * mipH; i += 1) {
            const luma = payload[i];
            const o = i * 4;
            rgba[o] = luma;
            rgba[o + 1] = luma;
            rgba[o + 2] = luma;
            rgba[o + 3] = 255;
        }
    }
    else {
        throw new Error(`Unsupported TEX pixel format=${format}`);
    }
    const targetW = Math.min(mipW, Math.max(1, imgWidth));
    const targetH = Math.min(mipH, Math.max(1, imgHeight));
    const cropped = cropRgba(rgba, mipW, mipH, targetW, targetH);
    const opaqueRatio = estimateRgbaOpaqueRatio(cropped, targetW, targetH);
    return {
        kind: 'rgba',
        mime: 'image/png',
        ext: '.png',
        rgba: cropped,
        width: targetW,
        height: targetH,
        opaqueRatio,
        materialize: () => encodeRgbaToPng(cropped, targetW, targetH),
    };
}
