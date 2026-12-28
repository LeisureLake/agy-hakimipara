import { decodeJpegToRgba } from '../wallpaper/jpeg-decoder.js';
import zlib from 'node:zlib';
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
function paeth(a, b, c) {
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
function readPngChunks(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 33)
        return null;
    for (let i = 0; i < 8; i += 1) {
        if (buf[i] !== PNG_SIG[i])
            return null;
    }
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    const bitDepth = buf[24];
    const colorType = buf[25];
    const compression = buf[26];
    const filterMethod = buf[27];
    const interlace = buf[28];
    if (width <= 0 || height <= 0 || width > 8192 || height > 8192)
        return null;
    if (compression !== 0 || filterMethod !== 0 || interlace !== 0)
        return null;
    if (bitDepth !== 8 && bitDepth !== 16)
        return null;
    if (colorType === 3 && bitDepth !== 8)
        return null;
    const channelsByType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
    const channels = channelsByType[colorType];
    if (!channels)
        return null;
    const bytesPerSample = bitDepth === 16 ? 2 : 1;
    const bpp = channels * bytesPerSample;
    const stride = width * bpp;
    const expectedRaw = (stride + 1) * height;
    if (expectedRaw > 160 * 1024 * 1024)
        return null;
    let plte = null;
    let trns = null;
    const idatParts = [];
    let off = 8;
    while (off + 12 <= buf.length) {
        const chunkLen = buf.readUInt32BE(off);
        const chunkType = buf.subarray(off + 4, off + 8).toString('ascii');
        const dataStart = off + 8;
        const dataEnd = dataStart + chunkLen;
        if (dataEnd + 4 > buf.length)
            break;
        if (chunkType === 'PLTE') {
            plte = buf.subarray(dataStart, dataEnd);
        }
        else if (chunkType === 'tRNS') {
            trns = buf.subarray(dataStart, dataEnd);
        }
        else if (chunkType === 'IDAT') {
            idatParts.push(buf.subarray(dataStart, dataEnd));
        }
        else if (chunkType === 'IEND') {
            break;
        }
        off = dataEnd + 4;
    }
    if (!idatParts.length)
        return null;
    if (colorType === 3 && (!plte || plte.length < 3))
        return null;
    let raw;
    try {
        raw = zlib.inflateSync(Buffer.concat(idatParts));
    }
    catch {
        return null;
    }
    if (!raw || raw.length < expectedRaw)
        return null;
    return { width, height, stride, colorType, trns, bitDepth, raw, bpp, plte };
}
function unfilterRow(raw, rowStart, stride, bpp, prevRow, curRow) {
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
            curRow[i] = (raw[srcStart + i] + paeth(left, up, upLeft)) & 0xff;
        }
    }
    else {
        return null;
    }
    return true;
}
/**
 * 纯 JS 解码标准无隔行 PNG（支持 8/16-bit Grayscale、RGB、Indexed PLTE+tRNS、Gray+Alpha、RGBA）为紧密 RGBA Buffer。
 * 若格式不受支持或数据损坏，返回 null 以便上层安全降级。
 */
export function decodePngToRgba(buf) {
    const chunks = readPngChunks(buf);
    if (!chunks)
        return null;
    const { width, height, stride, colorType, trns, bitDepth, raw, bpp, plte } = chunks;
    const out = Buffer.allocUnsafe(width * height * 4);
    let prevRow = new Uint8Array(stride);
    let curRow = new Uint8Array(stride);
    const trnsGray = colorType === 0 && trns && trns.length >= 2
        ? bitDepth === 16
            ? trns.readUInt16BE(0)
            : trns.readUInt16BE(0) & 0xff
        : -1;
    const trnsRgb = colorType === 2 && trns && trns.length >= 6
        ? [
            bitDepth === 16 ? trns.readUInt16BE(0) : trns.readUInt16BE(0) & 0xff,
            bitDepth === 16 ? trns.readUInt16BE(2) : trns.readUInt16BE(2) & 0xff,
            bitDepth === 16 ? trns.readUInt16BE(4) : trns.readUInt16BE(4) & 0xff,
        ]
        : null;
    for (let y = 0; y < height; y += 1) {
        const rowStart = y * (stride + 1);
        if (!unfilterRow(raw, rowStart, stride, bpp, prevRow, curRow))
            return null;
        const dstRowOff = y * width * 4;
        if (colorType === 6 && bitDepth === 8) {
            out.set(curRow, dstRowOff);
        }
        else if (colorType === 2 && bitDepth === 8) {
            for (let x = 0; x < width; x += 1) {
                const s = x * 3;
                const d = dstRowOff + x * 4;
                const r = curRow[s];
                const g = curRow[s + 1];
                const b = curRow[s + 2];
                out[d] = r;
                out[d + 1] = g;
                out[d + 2] = b;
                out[d + 3] = trnsRgb && r === trnsRgb[0] && g === trnsRgb[1] && b === trnsRgb[2] ? 0 : 255;
            }
        }
        else if (colorType === 4 && bitDepth === 8) {
            for (let x = 0; x < width; x += 1) {
                const g = curRow[x * 2];
                const a = curRow[x * 2 + 1];
                const d = dstRowOff + x * 4;
                out[d] = g;
                out[d + 1] = g;
                out[d + 2] = g;
                out[d + 3] = a;
            }
        }
        else if (colorType === 0 && bitDepth === 8) {
            for (let x = 0; x < width; x += 1) {
                const g = curRow[x];
                const d = dstRowOff + x * 4;
                out[d] = g;
                out[d + 1] = g;
                out[d + 2] = g;
                out[d + 3] = trnsGray >= 0 && g === trnsGray ? 0 : 255;
            }
        }
        else if (colorType === 3) {
            const palCount = Math.floor(plte.length / 3);
            for (let x = 0; x < width; x += 1) {
                const idx = curRow[x];
                const d = dstRowOff + x * 4;
                if (idx < palCount) {
                    out[d] = plte[idx * 3];
                    out[d + 1] = plte[idx * 3 + 1];
                    out[d + 2] = plte[idx * 3 + 2];
                    out[d + 3] = trns && idx < trns.length ? trns[idx] : 255;
                }
                else {
                    out[d] = 0;
                    out[d + 1] = 0;
                    out[d + 2] = 0;
                    out[d + 3] = 0;
                }
            }
        }
        else if (bitDepth === 16) {
            // 16-bit big-endian 采样高字节降采样至 8-bit
            for (let x = 0; x < width; x += 1) {
                const s = x * bpp;
                const d = dstRowOff + x * 4;
                if (colorType === 6) {
                    out[d] = curRow[s];
                    out[d + 1] = curRow[s + 2];
                    out[d + 2] = curRow[s + 4];
                    out[d + 3] = curRow[s + 6];
                }
                else if (colorType === 2) {
                    const r16 = (curRow[s] << 8) | curRow[s + 1];
                    const g16 = (curRow[s + 2] << 8) | curRow[s + 3];
                    const b16 = (curRow[s + 4] << 8) | curRow[s + 5];
                    out[d] = curRow[s];
                    out[d + 1] = curRow[s + 2];
                    out[d + 2] = curRow[s + 4];
                    out[d + 3] = trnsRgb && r16 === trnsRgb[0] && g16 === trnsRgb[1] && b16 === trnsRgb[2] ? 0 : 255;
                }
                else if (colorType === 4) {
                    out[d] = curRow[s];
                    out[d + 1] = curRow[s];
                    out[d + 2] = curRow[s];
                    out[d + 3] = curRow[s + 2];
                }
                else {
                    const g16 = (curRow[s] << 8) | curRow[s + 1];
                    out[d] = curRow[s];
                    out[d + 1] = curRow[s];
                    out[d + 2] = curRow[s];
                    out[d + 3] = trnsGray >= 0 && g16 === trnsGray ? 0 : 255;
                }
            }
        }
        const tmp = prevRow;
        prevRow = curRow;
        curRow = tmp;
    }
    return { width, height, rgba: out };
}
export function createTextureLoader(entryMap, decodeTexBuffer) {
    const texCache = new Map();
    function loadTexRgba(texPath) {
        if (texCache.has(texPath))
            return texCache.get(texPath);
        const ent = entryMap.get(texPath);
        if (!ent) {
            texCache.set(texPath, null);
            return null;
        }
        let decoded;
        try {
            decoded = decodeTexBuffer(ent.slice());
        }
        catch {
            texCache.set(texPath, null);
            return null;
        }
        if (decoded.kind === 'video') {
            texCache.set(texPath, decoded);
            return decoded;
        }
        if (decoded.kind === 'rgba' && decoded.rgba) {
            const res = {
                kind: 'rgba',
                width: decoded.width,
                height: decoded.height,
                rgba: decoded.rgba,
                opaqueRatio: decoded.opaqueRatio,
            };
            texCache.set(texPath, res);
            return res;
        }
        if (decoded.kind === 'encoded' && decoded.ext === '.png' && decoded.buffer) {
            const pngDec = decodePngToRgba(decoded.buffer);
            if (pngDec) {
                const res = {
                    kind: 'rgba',
                    width: pngDec.width,
                    height: pngDec.height,
                    rgba: pngDec.rgba,
                    opaqueRatio: decoded.opaqueRatio,
                };
                texCache.set(texPath, res);
                return res;
            }
        }
        if (decoded.kind === 'encoded' && (decoded.ext === '.jpg' || decoded.ext === '.jpeg') && decoded.buffer) {
            const jpgDec = decodeJpegToRgba(decoded.buffer);
            if (jpgDec) {
                const res = {
                    kind: 'rgba',
                    width: jpgDec.width,
                    height: jpgDec.height,
                    rgba: jpgDec.rgba,
                    opaqueRatio: 1,
                };
                texCache.set(texPath, res);
                return res;
            }
        }
        const unsupported = {
            kind: 'unsupported_encoded',
            width: decoded.width || 0,
            height: decoded.height || 0,
            opaqueRatio: decoded.opaqueRatio ?? 1,
        };
        texCache.set(texPath, unsupported);
        return unsupported;
    }
    return loadTexRgba;
}
