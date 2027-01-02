import zlib from 'node:zlib';
import { MEDIA_DEFAULTS, clampInt, skipGifSubBlocks } from './image-plan.js';
// ── 纯 Node 零依赖 GIF 首帧 LZW 解码 → PNG 兜底编码（无 ffmpeg 环境下识别 GIF 动图与单帧 GIF） ──
const PNG_CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1)
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();
function pngCrc32(buf) {
    if (typeof zlib.crc32 === 'function')
        return zlib.crc32(buf) >>> 0;
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1)
        c = (PNG_CRC_TABLE[(c ^ buf.readUInt8(i)) & 0xff] ?? 0) ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}
function makePngChunk(typeAscii, dataBuf) {
    const len = dataBuf.length;
    const out = Buffer.allocUnsafe(12 + len);
    out.writeUInt32BE(len, 0);
    out.write(typeAscii, 4, 4, 'ascii');
    if (len > 0)
        dataBuf.copy(out, 8);
    out.writeUInt32BE(pngCrc32(out.subarray(4, 8 + len)), 8 + len);
    return out;
}
function encodeRgbaToPng(rgba, width, height) {
    const stride = width * 4;
    const raw = Buffer.allocUnsafe((stride + 1) * height);
    for (let y = 0; y < height; y += 1) {
        const rowOff = y * (stride + 1);
        raw[rowOff] = 0; // filter: None
        rgba.copy(raw, rowOff + 1, y * stride, (y + 1) * stride);
    }
    const ihdr = Buffer.allocUnsafe(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // color type: RGBA
    ihdr[10] = 0; // compression
    ihdr[11] = 0; // filter
    ihdr[12] = 0; // interlace
    const idat = zlib.deflateSync(raw, { level: 6 });
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        makePngChunk('IHDR', ihdr),
        makePngChunk('IDAT', idat),
        makePngChunk('IEND', Buffer.alloc(0)),
    ]);
}
function downscaleRgba(src, srcW, srcH, dstW, dstH) {
    if (srcW === dstW && srcH === dstH)
        return src;
    const dst = Buffer.allocUnsafe(dstW * dstH * 4);
    for (let y = 0; y < dstH; y += 1) {
        const sy = Math.min(srcH - 1, Math.floor(((y + 0.5) * srcH) / dstH));
        for (let x = 0; x < dstW; x += 1) {
            const sx = Math.min(srcW - 1, Math.floor(((x + 0.5) * srcW) / dstW));
            const si = (sy * srcW + sx) * 4;
            const di = (y * dstW + x) * 4;
            dst[di] = src.readUInt8(si);
            dst[di + 1] = src.readUInt8(si + 1);
            dst[di + 2] = src.readUInt8(si + 2);
            dst[di + 3] = src.readUInt8(si + 3);
        }
    }
    return dst;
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
function parsePngPlanes(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 33)
        return null;
    if (!(buf.readUInt8(0) === 0x89 &&
        buf.readUInt8(1) === 0x50 &&
        buf.readUInt8(2) === 0x4e &&
        buf.readUInt8(3) === 0x47))
        return null;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    let plte = null;
    let trns = null;
    const idats = [];
    let pos = 8;
    while (pos + 8 <= buf.length) {
        const len = buf.readUInt32BE(pos);
        const type = buf.toString('ascii', pos + 4, pos + 8);
        const dataStart = pos + 8;
        const dataEnd = dataStart + len;
        if (dataEnd + 4 > buf.length)
            break;
        const chunk = buf.subarray(dataStart, dataEnd);
        if (type === 'IHDR' && len >= 13) {
            width = chunk.readUInt32BE(0);
            height = chunk.readUInt32BE(4);
            bitDepth = chunk.readUInt8(8);
            colorType = chunk.readUInt8(9);
            interlace = chunk.readUInt8(12);
        }
        else if (type === 'PLTE') {
            plte = chunk;
        }
        else if (type === 'tRNS') {
            trns = chunk;
        }
        else if (type === 'IDAT') {
            idats.push(chunk);
        }
        else if (type === 'IEND') {
            break;
        }
        pos = dataEnd + 4;
    }
    if (!width || !height || bitDepth !== 8 || interlace !== 0 || !idats.length)
        return null;
    if (width * height > 32_000_000)
        return null;
    const bpp = colorType === 6
        ? 4
        : colorType === 2
            ? 3
            : colorType === 4
                ? 2
                : colorType === 0 || colorType === 3
                    ? 1
                    : 0;
    if (!bpp || (colorType === 3 && !plte))
        return null;
    return { width, height, idats, bpp, colorType, plte, trns };
}
/**
 * 纯内存零依赖 PNG (8-bit RGB/RGBA/Grayscale/Palette) 解码与降采样（无 ffmpeg 环境多图防溢出兜底）。
 */
export function shrinkPngInPureNode(buf, { maxLongEdge = 640, maxBytes = 64 * 1024, cropRect = null, opaque = false } = {}) {
    const planes = parsePngPlanes(buf);
    if (!planes)
        return null;
    const { width, height, idats, bpp, colorType, plte, trns } = planes;
    const cx = cropRect ? Math.max(0, Math.min(width - 1, Math.round(Number(cropRect.cropX) || 0))) : 0;
    const cy = cropRect ? Math.max(0, Math.min(height - 1, Math.round(Number(cropRect.cropY) || 0))) : 0;
    const cw = cropRect
        ? Math.max(1, Math.min(width - cx, Math.round(Number(cropRect.cropW) || width)))
        : width;
    const ch = cropRect
        ? Math.max(1, Math.min(height - cy, Math.round(Number(cropRect.cropH) || height)))
        : height;
    const reconRows = cy + ch;
    let inflated;
    try {
        const limit = 96 * 1024 * 1024;
        const maxOutputLength = opaque ? Math.min(limit, height * (width * bpp + 1)) : limit;
        inflated = zlib.inflateSync(Buffer.concat(idats), { maxOutputLength });
    }
    catch {
        return null;
    }
    const stride = width * bpp;
    if (inflated.length < reconRows * (stride + 1))
        return null;
    let prevRow = Buffer.alloc(stride);
    let currRow = Buffer.alloc(stride);
    const rgba = Buffer.allocUnsafe(cw * ch * 4);
    for (let y = 0; y < reconRows; y += 1) {
        const srcOff = y * (stride + 1);
        const filter = inflated.readUInt8(srcOff);
        if (filter === 0) {
            inflated.copy(currRow, 0, srcOff + 1, srcOff + 1 + stride);
        }
        else {
            for (let x = 0; x < stride; x += 1) {
                const rawByte = inflated.readUInt8(srcOff + 1 + x);
                const left = x >= bpp ? currRow.readUInt8(x - bpp) : 0;
                const up = prevRow.readUInt8(x);
                const upLeft = x >= bpp ? prevRow.readUInt8(x - bpp) : 0;
                let val = rawByte;
                if (filter === 1)
                    val = (rawByte + left) & 0xff;
                else if (filter === 2)
                    val = (rawByte + up) & 0xff;
                else if (filter === 3)
                    val = (rawByte + ((left + up) >> 1)) & 0xff;
                else if (filter === 4)
                    val = (rawByte + paethPredictor(left, up, upLeft)) & 0xff;
                else
                    return null;
                currRow[x] = val;
            }
        }
        if (y >= cy) {
            const outRow = y - cy;
            if (colorType === 6) {
                currRow.copy(rgba, outRow * cw * 4, cx * 4, (cx + cw) * 4);
            }
            else {
                for (let rx = 0; rx < cw; rx += 1) {
                    const px = cx + rx;
                    const di = (outRow * cw + rx) * 4;
                    if (colorType === 2) {
                        const si = px * 3;
                        rgba[di] = currRow.readUInt8(si);
                        rgba[di + 1] = currRow.readUInt8(si + 1);
                        rgba[di + 2] = currRow.readUInt8(si + 2);
                        rgba[di + 3] = 255;
                    }
                    else if (colorType === 4) {
                        const g = currRow.readUInt8(px * 2);
                        rgba[di] = g;
                        rgba[di + 1] = g;
                        rgba[di + 2] = g;
                        rgba[di + 3] = currRow.readUInt8(px * 2 + 1);
                    }
                    else if (colorType === 0) {
                        const g = currRow.readUInt8(px);
                        rgba[di] = g;
                        rgba[di + 1] = g;
                        rgba[di + 2] = g;
                        rgba[di + 3] = 255;
                    }
                    else {
                        const idx = currRow.readUInt8(px);
                        const pi = idx * 3;
                        rgba[di] = plte?.[pi] ?? 0;
                        rgba[di + 1] = plte?.[pi + 1] ?? 0;
                        rgba[di + 2] = plte?.[pi + 2] ?? 0;
                        rgba[di + 3] = trns && idx < trns.length ? trns.readUInt8(idx) : 255;
                    }
                }
            }
        }
        const tmp = prevRow;
        prevRow = currRow;
        currRow = tmp;
    }
    if (opaque) {
        for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
    }
    let edge = clampInt(maxLongEdge, 96, 2048, 640);
    for (let attempt = 0; attempt < 6; attempt += 1) {
        const scale = Math.min(1, edge / Math.max(cw, ch));
        const outW = Math.max(1, Math.round(cw * scale));
        const outH = Math.max(1, Math.round(ch * scale));
        const scaled = downscaleRgba(rgba, cw, ch, outW, outH);
        const png = encodeRgbaToPng(scaled, outW, outH);
        if (png.length <= maxBytes || edge <= 96) {
            return png.length <= maxBytes ? { buffer: png, width: outW, height: outH } : null;
        }
        edge = Math.max(96, Math.round(edge * 0.68));
    }
    return null;
}
function lzwDecodeGifIndices(minCodeSize, data, pixelCount) {
    if (minCodeSize < 2 || minCodeSize > 11 || pixelCount <= 0)
        return null;
    const MAX_CODES = 4096;
    const clearCode = 1 << minCodeSize;
    const eoiCode = clearCode + 1;
    const prefix = new Int32Array(MAX_CODES);
    const suffix = new Uint8Array(MAX_CODES);
    const stack = new Uint8Array(MAX_CODES + 1);
    const out = new Uint8Array(pixelCount);
    let codeSize = minCodeSize + 1;
    let codeMask = (1 << codeSize) - 1;
    let avail = clearCode + 2;
    let oldCode = -1;
    let firstChar = 0;
    for (let i = 0; i < clearCode; i += 1) {
        prefix[i] = -1;
        suffix[i] = i & 0xff;
    }
    let bitBuf = 0;
    let bitCnt = 0;
    let bytePos = 0;
    let outPos = 0;
    while (outPos < pixelCount) {
        while (bitCnt < codeSize && bytePos < data.length) {
            bitBuf |= data.readUInt8(bytePos) << bitCnt;
            bitCnt += 8;
            bytePos += 1;
        }
        if (bitCnt < codeSize)
            break;
        const code = bitBuf & codeMask;
        bitBuf >>>= codeSize;
        bitCnt -= codeSize;
        if (code === clearCode) {
            codeSize = minCodeSize + 1;
            codeMask = (1 << codeSize) - 1;
            avail = clearCode + 2;
            oldCode = -1;
            continue;
        }
        if (code === eoiCode)
            break;
        if (oldCode === -1) {
            if (code >= clearCode)
                return null;
            out[outPos++] = suffix[code] ?? 0;
            oldCode = code;
            firstChar = code;
            continue;
        }
        let inCode = code;
        let sp = 0;
        if (code >= avail) {
            if (code > avail)
                break;
            stack[sp++] = firstChar;
            inCode = oldCode;
        }
        while (inCode >= clearCode) {
            if (sp >= MAX_CODES || inCode < 0 || inCode >= MAX_CODES)
                return null;
            stack[sp++] = suffix[inCode] ?? 0;
            inCode = prefix[inCode] ?? 0;
        }
        if (inCode < 0 || inCode >= clearCode)
            return null;
        firstChar = suffix[inCode] ?? 0;
        stack[sp++] = firstChar;
        while (sp > 0 && outPos < pixelCount) {
            out[outPos++] = stack[--sp] ?? 0;
        }
        if (avail < MAX_CODES) {
            prefix[avail] = oldCode;
            suffix[avail] = firstChar;
            avail += 1;
            if ((avail & codeMask) === 0 && avail < MAX_CODES) {
                codeSize += 1;
                codeMask = (1 << codeSize) - 1;
            }
        }
        oldCode = code;
    }
    return outPos > 0 ? out : null;
}
/**
 * 纯内存解码 GIF 第 1 帧并编码为 PNG（零外部依赖，兼容任意体积 GIF 动图与透明帧）。
 */
export function decodeGifFirstFrameToPng(buf, { maxLongEdge = MEDIA_DEFAULTS.maxLongEdge, maxBytes = MEDIA_DEFAULTS.maxModelBytes } = {}) {
    if (!Buffer.isBuffer(buf) || buf.length < 14)
        return null;
    const hdr = buf.toString('ascii', 0, 6);
    if (hdr !== 'GIF87a' && hdr !== 'GIF89a')
        return null;
    const screenW = buf.readUInt16LE(6);
    const screenH = buf.readUInt16LE(8);
    if (!screenW || !screenH || screenW > 8192 || screenH > 8192 || screenW * screenH > 16_000_000)
        return null;
    const packed = buf.readUInt8(10);
    let pos = 13;
    let gct = null;
    if (packed & 0x80) {
        const gctBytes = 3 * (2 << (packed & 0x07));
        if (pos + gctBytes > buf.length)
            return null;
        gct = buf.subarray(pos, pos + gctBytes);
        pos += gctBytes;
    }
    let transIdx = -1;
    let guard = 0;
    while (pos >= 0 && pos < buf.length && ++guard < 100_000) {
        const block = buf.readUInt8(pos++);
        if (block === 0x3b)
            break;
        if (block === 0x21) {
            if (pos >= buf.length)
                break;
            const label = buf.readUInt8(pos++);
            if (label === 0xf9 && pos + 5 <= buf.length && buf.readUInt8(pos) === 4) {
                const gcePacked = buf.readUInt8(pos + 1);
                transIdx = gcePacked & 0x01 ? buf.readUInt8(pos + 4) : -1;
            }
            pos = skipGifSubBlocks(buf, pos);
            continue;
        }
        const readFirstFrame = () => {
            if (pos + 9 > buf.length)
                return null;
            const left = buf.readUInt16LE(pos);
            const top = buf.readUInt16LE(pos + 2);
            const fw = buf.readUInt16LE(pos + 4);
            const fh = buf.readUInt16LE(pos + 6);
            const ip = buf.readUInt8(pos + 8);
            pos += 9;
            if (!fw || !fh || fw * fh > 16_000_000)
                return null;
            let palette = gct;
            if (ip & 0x80) {
                const lctBytes = 3 * (2 << (ip & 0x07));
                if (pos + lctBytes > buf.length)
                    return null;
                palette = buf.subarray(pos, pos + lctBytes);
                pos += lctBytes;
            }
            if (!palette || pos >= buf.length)
                return null;
            const minCodeSize = buf.readUInt8(pos++);
            const chunks = [];
            while (pos < buf.length) {
                const sz = buf.readUInt8(pos++);
                if (sz === 0)
                    break;
                if (pos + sz > buf.length)
                    return null;
                chunks.push(buf.subarray(pos, pos + sz));
                pos += sz;
            }
            const indices = lzwDecodeGifIndices(minCodeSize, Buffer.concat(chunks), fw * fh);
            if (!indices)
                return null;
            const interlaced = Boolean(ip & 0x40);
            const canvasW = Math.max(screenW, Math.min(8192, left + fw));
            const canvasH = Math.max(screenH, Math.min(8192, top + fh));
            const rgba = Buffer.alloc(canvasW * canvasH * 4, 0);
            const rowMap = new Int32Array(fh);
            if (interlaced) {
                let srcRow = 0;
                for (const [start, step] of [
                    [0, 8],
                    [4, 8],
                    [2, 4],
                    [1, 2],
                ]) {
                    for (let y = start; y < fh; y += step)
                        rowMap[srcRow++] = y;
                }
            }
            else {
                for (let y = 0; y < fh; y += 1)
                    rowMap[y] = y;
            }
            const palCount = Math.floor(palette.length / 3);
            for (let sy = 0; sy < fh; sy += 1) {
                const dy = top + (rowMap[sy] ?? 0);
                if (dy < 0 || dy >= canvasH)
                    continue;
                for (let sx = 0; sx < fw; sx += 1) {
                    const dx = left + sx;
                    if (dx < 0 || dx >= canvasW)
                        continue;
                    const idx = indices[sy * fw + sx] ?? 0;
                    if (idx === transIdx || idx >= palCount)
                        continue;
                    const di = (dy * canvasW + dx) * 4;
                    const pi = idx * 3;
                    rgba[di] = palette.readUInt8(pi);
                    rgba[di + 1] = palette.readUInt8(pi + 1);
                    rgba[di + 2] = palette.readUInt8(pi + 2);
                    rgba[di + 3] = 255;
                }
            }
            let edge = clampInt(maxLongEdge, 128, 2048, MEDIA_DEFAULTS.maxLongEdge);
            for (let attempt = 0; attempt < 4; attempt += 1) {
                const scale = Math.min(1, edge / Math.max(canvasW, canvasH));
                const outW = Math.max(1, Math.round(canvasW * scale));
                const outH = Math.max(1, Math.round(canvasH * scale));
                const scaled = downscaleRgba(rgba, canvasW, canvasH, outW, outH);
                const png = encodeRgbaToPng(scaled, outW, outH);
                if (png.length <= maxBytes || edge <= 160) {
                    return { buffer: png, width: outW, height: outH };
                }
                edge = Math.max(160, Math.round(edge * 0.68));
            }
            return null;
        };
        if (block === 0x2c) {
            return readFirstFrame();
        }
        break;
    }
    return null;
}
