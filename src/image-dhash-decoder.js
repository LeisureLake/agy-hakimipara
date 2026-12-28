import { sample, idct8x8, decodeScan, loadJpegTables, } from './v5/dhash-scan.js';
/**
 * 零外部依赖多格式图像 9x8 面积均值灰度解码器 (src/image-dhash-decoder.js)
 *
 * 为 dHash (64-bit 感知差值哈希) 在无 ffmpeg 环境下提供跨格式一致的像素级解码：
 * 1. PNG：支持 8-bit 灰度/RGB/灰度+Alpha/RGBA 及 1/2/4/8-bit PLTE 索引调色板 PNG；
 * 2. JPEG：纯 Node 内置 Baseline (SOF0/SOF1) 与 Progressive (SOF2) 8-bit Huffman + 2D IDCT 解码
 *    （支持 YCbCr 4:4:4 / 4:2:2 / 4:2:0、灰度、RGB/Adobe APP14、FF00 字节填充与 DRI 重启标记）；
 * 3. GIF：复用内置 LZW 首帧解码器提取首帧像素；
 * 4. BMP：支持 24/32-bit 未压缩位图；
 * 5. 系统原生兜底（WebP 等）：macOS 在缺少 ffmpeg 时可调用内置 /usr/bin/sips 转换后走内存解码。
 *
 * 所有格式统一采用与 `ffmpeg -vf scale=9:8:flags=area,format=gray` 一致的 9x8 面积均值下采样，
 * 确保同一张表情包跨 PNG / JPG / GIF 重压缩与缩放后 dHash 汉明距离稳定在 0~3 以内。
 */
import { fallbackChannel } from './runtime-error-telemetry.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { decodeGifFirstFrameToPng } from './media-normalize.js';
/**
 * 将任意宽高的单通道灰度平面 (Uint8Array) 按面积均值缩放到 9x8 (72 字节)。
 */
export function areaAverageGrayTo9x8(gray, width, height) {
    if (!gray || width <= 0 || height <= 0 || gray.length < width * height)
        return null;
    const out = new Uint8Array(72);
    for (let gy = 0; gy < 8; gy += 1) {
        const y0f = (gy * height) / 8;
        const y1f = ((gy + 1) * height) / 8;
        const yStart = Math.max(0, Math.floor(y0f));
        const yEnd = Math.min(height, Math.max(yStart + 1, Math.ceil(y1f)));
        for (let gx = 0; gx < 9; gx += 1) {
            const x0f = (gx * width) / 9;
            const x1f = ((gx + 1) * width) / 9;
            const xStart = Math.max(0, Math.floor(x0f));
            const xEnd = Math.min(width, Math.max(xStart + 1, Math.ceil(x1f)));
            // 对超大分辨率图片限制单格采样步长以保持亚毫秒耗时
            const yStep = Math.max(1, Math.floor((yEnd - yStart) / 32));
            const xStep = Math.max(1, Math.floor((xEnd - xStart) / 32));
            let sum = 0;
            let weightSum = 0;
            for (let y = yStart; y < yEnd; y += yStep) {
                const wy = yStep === 1 ? Math.min(y + 1, y1f) - Math.max(y, y0f) : 1;
                if (wy <= 0)
                    continue;
                const rowBase = y * width;
                for (let x = xStart; x < xEnd; x += xStep) {
                    const wx = xStep === 1 ? Math.min(x + 1, x1f) - Math.max(x, x0f) : 1;
                    if (wx <= 0)
                        continue;
                    const w = wx * wy;
                    sum += sample(gray, rowBase + x) * w;
                    weightSum += w;
                }
            }
            out[gy * 9 + gx] = weightSum > 0 ? Math.min(255, Math.max(0, Math.round(sum / weightSum))) : 0;
        }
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
function indexedPngGray(width, height, plte, trns, bitDepth, idatChunks, maxOutputLength) {
    if (!plte || ![1, 2, 4, 8].includes(bitDepth))
        return null;
    const rowBytes = Math.ceil((width * bitDepth) / 8);
    const raw = zlib.inflateSync(Buffer.concat(idatChunks), { maxOutputLength });
    if (raw.length < (rowBytes + 1) * height)
        return null;
    const pixels = new Uint8Array(width * height);
    let prevRow = new Uint8Array(rowBytes);
    const palEntries = Math.floor(plte.length / 3);
    for (let y = 0; y < height; y += 1) {
        const rowOffset = y * (rowBytes + 1);
        const filter = sample(raw, rowOffset);
        const curRow = new Uint8Array(rowBytes);
        for (let x = 0; x < rowBytes; x += 1) {
            const val = sample(raw, rowOffset + 1 + x);
            const a = x >= 1 ? sample(curRow, x - 1) : 0;
            const b = sample(prevRow, x);
            const c = x >= 1 ? sample(prevRow, x - 1) : 0;
            if (filter === 0)
                curRow[x] = val;
            else if (filter === 1)
                curRow[x] = (val + a) & 0xff;
            else if (filter === 2)
                curRow[x] = (val + b) & 0xff;
            else if (filter === 3)
                curRow[x] = (val + ((a + b) >> 1)) & 0xff;
            else if (filter === 4)
                curRow[x] = (val + paethPredictor(a, b, c)) & 0xff;
            else
                return null;
        }
        for (let px = 0; px < width; px += 1) {
            let idx = 0;
            if (bitDepth === 8)
                idx = sample(curRow, px);
            else if (bitDepth === 4)
                idx = (sample(curRow, px >> 1) >> ((1 - (px & 1)) * 4)) & 0x0f;
            else if (bitDepth === 2)
                idx = (sample(curRow, px >> 2) >> ((3 - (px & 3)) * 2)) & 0x03;
            else
                idx = (sample(curRow, px >> 3) >> (7 - (px & 7))) & 0x01;
            if (idx >= palEntries) {
                pixels[y * width + px] = 255;
            }
            else {
                const alpha = trns && idx < trns.length ? sample(trns, idx) : 255;
                const r = sample(plte, idx * 3);
                const g = sample(plte, idx * 3 + 1);
                const bl = sample(plte, idx * 3 + 2);
                const lum = 0.299 * r + 0.587 * g + 0.114 * bl;
                // 透明背景统一按白色底混合，避免 PNG 透明边转白底 JPG 后边缘色阶翻转
                pixels[y * width + px] = Math.round((lum * alpha + 255 * (255 - alpha)) / 255);
            }
        }
        prevRow = curRow;
    }
    return areaAverageGrayTo9x8(pixels, width, height);
}
/**
 * 纯 Node 解码 PNG 为 9x8 面积均值灰度矩阵（支持 8-bit 灰度/RGB/GA/RGBA 与 1/2/4/8-bit PLTE 索引图）。
 */
export function tryDecodePngTo9x8Gray(buf, { maxOutputLength = 32 * 1024 * 1024 } = {}) {
    if (!Buffer.isBuffer(buf) || buf.length < 33)
        return null;
    if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47)
        return null;
    try {
        let pos = 8;
        let width = 0;
        let height = 0;
        let bitDepth = 0;
        let colorType = 0;
        let interlace = 0;
        let plte = null;
        let trns = null;
        const idatChunks = [];
        while (pos + 8 <= buf.length) {
            const len = buf.readUInt32BE(pos);
            const type = buf.toString('ascii', pos + 4, pos + 8);
            const dataStart = pos + 8;
            const dataEnd = dataStart + len;
            if (dataEnd + 4 > buf.length)
                break;
            if (type === 'IHDR' && len >= 13) {
                width = buf.readUInt32BE(dataStart);
                height = buf.readUInt32BE(dataStart + 4);
                bitDepth = buf.readUInt8(dataStart + 8);
                colorType = buf.readUInt8(dataStart + 9);
                interlace = buf.readUInt8(dataStart + 12);
            }
            else if (type === 'PLTE') {
                plte = buf.subarray(dataStart, dataEnd);
            }
            else if (type === 'tRNS') {
                trns = buf.subarray(dataStart, dataEnd);
            }
            else if (type === 'IDAT') {
                idatChunks.push(buf.subarray(dataStart, dataEnd));
            }
            else if (type === 'IEND') {
                break;
            }
            pos = dataEnd + 4;
        }
        if (!width ||
            !height ||
            width > 8192 ||
            height > 8192 ||
            width * height > 20_000_000 ||
            interlace !== 0 ||
            idatChunks.length === 0) {
            return null;
        }
        if (colorType === 3) {
            return indexedPngGray(width, height, plte, trns, bitDepth, idatChunks, maxOutputLength);
        }
        if (bitDepth !== 8 && bitDepth !== 16)
            return null;
        const channelsMap = { 0: 1, 2: 3, 4: 2, 6: 4 };
        const ch = channelsMap[colorType];
        if (!ch)
            return null;
        const bytesPerSample = bitDepth === 16 ? 2 : 1;
        const bpp = ch * bytesPerSample;
        const stride = width * bpp;
        const raw = zlib.inflateSync(Buffer.concat(idatChunks), { maxOutputLength });
        if (raw.length < (stride + 1) * height)
            return null;
        const pixels = new Uint8Array(width * height);
        let prevRow = new Uint8Array(stride);
        for (let y = 0; y < height; y += 1) {
            const rowOffset = y * (stride + 1);
            const filter = sample(raw, rowOffset);
            const curRow = new Uint8Array(stride);
            for (let x = 0; x < stride; x += 1) {
                const val = sample(raw, rowOffset + 1 + x);
                const a = x >= bpp ? sample(curRow, x - bpp) : 0;
                const b = sample(prevRow, x);
                const c = x >= bpp ? sample(prevRow, x - bpp) : 0;
                if (filter === 0)
                    curRow[x] = val;
                else if (filter === 1)
                    curRow[x] = (val + a) & 0xff;
                else if (filter === 2)
                    curRow[x] = (val + b) & 0xff;
                else if (filter === 3)
                    curRow[x] = (val + ((a + b) >> 1)) & 0xff;
                else if (filter === 4)
                    curRow[x] = (val + paethPredictor(a, b, c)) & 0xff;
                else
                    return null;
            }
            for (let px = 0; px < width; px += 1) {
                const idx = px * bpp;
                let lum = 0;
                if (ch === 1) {
                    lum = sample(curRow, idx);
                }
                else if (ch === 2) {
                    const g = sample(curRow, idx);
                    const al = sample(curRow, idx + bytesPerSample);
                    lum = Math.round((g * al + 255 * (255 - al)) / 255);
                }
                else if (ch === 3) {
                    lum = Math.round(0.299 * sample(curRow, idx) +
                        0.587 * sample(curRow, idx + bytesPerSample) +
                        0.114 * sample(curRow, idx + 2 * bytesPerSample));
                }
                else {
                    const r = sample(curRow, idx);
                    const g = sample(curRow, idx + bytesPerSample);
                    const bl = sample(curRow, idx + 2 * bytesPerSample);
                    const al = sample(curRow, idx + 3 * bytesPerSample);
                    const rawLum = 0.299 * r + 0.587 * g + 0.114 * bl;
                    lum = Math.round((rawLum * al + 255 * (255 - al)) / 255);
                }
                pixels[y * width + px] = lum;
            }
            prevRow = curRow;
        }
        return areaAverageGrayTo9x8(pixels, width, height);
    }
    catch {
        return null;
    }
}
function rasterizeJpeg(components, quantTables, width, height, maxH, maxV) {
    const reconstructPlane = (comp) => {
        if (!comp.blocks)
            return null;
        const qt = quantTables[comp.tq];
        if (!qt)
            return null;
        const planeW = comp.blocksX * 8;
        const planeH = comp.blocksY * 8;
        const plane = new Uint8Array(planeW * planeH);
        const dequant = new Float32Array(64);
        const blockPixels = new Uint8Array(64);
        for (let by = 0; by < comp.blocksY; by += 1) {
            for (let bx = 0; bx < comp.blocksX; bx += 1) {
                const bOff = (by * comp.blocksX + bx) * 64;
                for (let i = 0; i < 64; i += 1) {
                    dequant[i] = sample(comp.blocks, bOff + i) * sample(qt, i);
                }
                idct8x8(dequant, blockPixels);
                const py0 = by * 8;
                const px0 = bx * 8;
                for (let r = 0; r < 8; r += 1) {
                    const dstRow = (py0 + r) * planeW + px0;
                    const srcRow = r * 8;
                    for (let col = 0; col < 8; col += 1) {
                        plane[dstRow + col] = sample(blockPixels, srcRow + col);
                    }
                }
            }
        }
        const cropW = Math.min(planeW, Math.ceil((width * comp.h) / maxH));
        const cropH = Math.min(planeH, Math.ceil((height * comp.v) / maxV));
        return { plane, planeW, cropW, cropH };
    };
    const isRgb = components.length === 3 && components[1].keepCoeffs && components[2].keepCoeffs;
    if (isRgb) {
        const rPl = reconstructPlane(components[0]);
        const gPl = reconstructPlane(components[1]);
        const bPl = reconstructPlane(components[2]);
        if (!rPl || !gPl || !bPl)
            return null;
        const gray = new Uint8Array(width * height);
        for (let y = 0; y < height; y += 1) {
            const ry = Math.min(rPl.cropH - 1, Math.floor((y * components[0].v) / maxV));
            const gy = Math.min(gPl.cropH - 1, Math.floor((y * components[1].v) / maxV));
            const by = Math.min(bPl.cropH - 1, Math.floor((y * components[2].v) / maxV));
            for (let x = 0; x < width; x += 1) {
                const rx = Math.min(rPl.cropW - 1, Math.floor((x * components[0].h) / maxH));
                const gx = Math.min(gPl.cropW - 1, Math.floor((x * components[1].h) / maxH));
                const bx = Math.min(bPl.cropW - 1, Math.floor((x * components[2].h) / maxH));
                const r = sample(rPl.plane, ry * rPl.planeW + rx);
                const g = sample(gPl.plane, gy * gPl.planeW + gx);
                const bl = sample(bPl.plane, by * bPl.planeW + bx);
                gray[y * width + x] = Math.round(0.299 * r + 0.587 * g + 0.114 * bl);
            }
        }
        return areaAverageGrayTo9x8(gray, width, height);
    }
    const yPl = reconstructPlane(components[0]);
    if (!yPl)
        return null;
    if (yPl.cropW === yPl.planeW) {
        return areaAverageGrayTo9x8(yPl.plane, yPl.cropW, yPl.cropH);
    }
    const cropped = new Uint8Array(yPl.cropW * yPl.cropH);
    for (let y = 0; y < yPl.cropH; y += 1) {
        const srcOff = y * yPl.planeW;
        cropped.set(yPl.plane.subarray(srcOff, srcOff + yPl.cropW), y * yPl.cropW);
    }
    return areaAverageGrayTo9x8(cropped, yPl.cropW, yPl.cropH);
}
/**
 * 纯 Node 内置 JPEG 解码器（支持 Baseline SOF0/SOF1 与 Progressive SOF2），输出 9x8 面积均值灰度矩阵。
 */
export function tryDecodeJpegTo9x8Gray(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 24)
        return null;
    if (buf[0] !== 0xff || buf[1] !== 0xd8)
        return null;
    try {
        const quantTables = [null, null, null, null];
        const dcTables = [null, null, null, null];
        const acTables = [null, null, null, null];
        let width = 0;
        let height = 0;
        let progressive = false;
        let components = null;
        let compById = new Map();
        let maxH = 1;
        let maxV = 1;
        let mcuCols = 0;
        let mcuRows = 0;
        let restartInterval = 0;
        let adobeTransform = -1;
        let hasJfif = false;
        let decodedAnyScan = false;
        let pos = 2;
        while (pos + 2 <= buf.length) {
            if (buf[pos] !== 0xff) {
                pos += 1;
                continue;
            }
            while (pos < buf.length && buf[pos] === 0xff)
                pos += 1;
            if (pos >= buf.length)
                break;
            const marker = buf.readUInt8(pos++);
            if (marker === 0xd9)
                break; // EOI
            if (marker === 0x00 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7))
                continue;
            if (pos + 2 > buf.length)
                break;
            const segLen = buf.readUInt16BE(pos);
            if (segLen < 2 || pos + segLen > buf.length)
                break;
            const segStart = pos + 2;
            const segEnd = pos + segLen;
            if (marker === 0xe0 && segLen >= 16 && buf.toString('ascii', segStart, segStart + 5) === 'JFIF\0') {
                hasJfif = true;
            }
            else if (marker === 0xee &&
                segLen >= 14 &&
                buf.toString('ascii', segStart, segStart + 5) === 'Adobe') {
                adobeTransform = buf.readUInt8(segStart + 11);
            }
            else if (marker === 0xdd && segLen >= 4) {
                restartInterval = buf.readUInt16BE(segStart);
            }
            else if (marker === 0xdb || marker === 0xc4) {
                if (!loadJpegTables(buf, marker, segStart, segEnd, quantTables, { dcTables, acTables }))
                    return null;
            }
            else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
                const precision = buf.readUInt8(segStart);
                if (precision !== 8)
                    return null;
                height = buf.readUInt16BE(segStart + 1);
                width = buf.readUInt16BE(segStart + 3);
                const nf = buf.readUInt8(segStart + 5);
                if (!width || !height || width > 8192 || height > 8192 || width * height > 20_000_000)
                    return null;
                if (nf !== 1 && nf !== 3 && nf !== 4)
                    return null;
                if (segStart + 6 + nf * 3 > segEnd)
                    return null;
                progressive = marker === 0xc2;
                components = [];
                compById = new Map();
                maxH = 1;
                maxV = 1;
                for (let i = 0; i < nf; i += 1) {
                    const cid = buf.readUInt8(segStart + 6 + i * 3);
                    const hv = buf.readUInt8(segStart + 7 + i * 3);
                    const h = hv >> 4;
                    const v = hv & 0x0f;
                    const tq = buf.readUInt8(segStart + 8 + i * 3);
                    if (!h || !v || h > 4 || v > 4 || tq > 3)
                        return null;
                    if (h > maxH)
                        maxH = h;
                    if (v > maxV)
                        maxV = v;
                    const comp = { index: i, id: cid, h, v, tq, blocksX: 0, blocksY: 0, blocks: null };
                    components.push(comp);
                    compById.set(cid, comp);
                }
                mcuCols = Math.ceil(width / (maxH * 8));
                mcuRows = Math.ceil(height / (maxV * 8));
                const isRgbSpace = components.length === 3 &&
                    !hasJfif &&
                    (adobeTransform === 0 ||
                        (components[0].id === 82 && components[1].id === 71 && components[2].id === 66));
                for (let i = 0; i < components.length; i += 1) {
                    const c = components[i];
                    c.blocksX = mcuCols * c.h;
                    c.blocksY = mcuRows * c.v;
                    c.keepCoeffs = i === 0 || isRgbSpace;
                    c.blocks = c.keepCoeffs ? new Int16Array(c.blocksX * c.blocksY * 64) : null;
                }
            }
            else if (marker === 0xda) {
                if (!components)
                    return null;
                const next = decodeScan(buf, segStart, segEnd, {
                    dcTables,
                    acTables,
                    compById,
                    maxH,
                    maxV,
                    width,
                    height,
                    mcuCols,
                    mcuRows,
                    progressive,
                    restartInterval,
                    decodedAnyScan,
                });
                if (next === null)
                    return null;
                pos = next;
                decodedAnyScan = true;
                continue;
            }
            pos = segEnd;
        }
        if (!components || !decodedAnyScan || !components[0]?.blocks)
            return null;
        return rasterizeJpeg(components, quantTables, width, height, maxH, maxV);
    }
    catch {
        return null;
    }
}
/**
 * 纯 Node 解码 GIF 首帧为 9x8 面积均值灰度矩阵。
 */
export function tryDecodeGifTo9x8Gray(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 14)
        return null;
    if (buf[0] !== 0x47 || buf[1] !== 0x49 || buf[2] !== 0x46 || buf[3] !== 0x38)
        return null;
    try {
        const decoded = decodeGifFirstFrameToPng(buf, { maxLongEdge: 144, maxBytes: 2 * 1024 * 1024 });
        if (!decoded?.buffer)
            return null;
        return tryDecodePngTo9x8Gray(decoded.buffer);
    }
    catch {
        return null;
    }
}
/**
 * 纯 Node 解码 24/32-bit 未压缩 BMP 为 9x8 面积均值灰度矩阵。
 */
export function tryDecodeBmpTo9x8Gray(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 54)
        return null;
    if (buf[0] !== 0x42 || buf[1] !== 0x4d)
        return null;
    try {
        const pixelOffset = buf.readUInt32LE(10);
        const dibSize = buf.readUInt32LE(14);
        if (dibSize < 40)
            return null;
        const width = buf.readInt32LE(18);
        const rawHeight = buf.readInt32LE(22);
        const topDown = rawHeight < 0;
        const height = Math.abs(rawHeight);
        const bpp = buf.readUInt16LE(28);
        const compression = buf.readUInt32LE(30);
        if (width <= 0 || height <= 0 || width > 8192 || height > 8192)
            return null;
        if ((bpp !== 24 && bpp !== 32) || (compression !== 0 && compression !== 3))
            return null;
        const bytesPerPixel = bpp >> 3;
        const rowStride = (width * bytesPerPixel + 3) & ~3;
        if (pixelOffset + rowStride * height > buf.length)
            return null;
        const gray = new Uint8Array(width * height);
        for (let y = 0; y < height; y += 1) {
            const srcY = topDown ? y : height - 1 - y;
            const rowBase = pixelOffset + srcY * rowStride;
            for (let x = 0; x < width; x += 1) {
                const p = rowBase + x * bytesPerPixel;
                const bl = buf.readUInt8(p);
                const g = buf.readUInt8(p + 1);
                const r = buf.readUInt8(p + 2);
                const al = bytesPerPixel === 4 ? buf.readUInt8(p + 3) : 255;
                const lum = 0.299 * r + 0.587 * g + 0.114 * bl;
                gray[y * width + x] =
                    bytesPerPixel === 4 && al < 255 && al > 0
                        ? Math.round((lum * al + 255 * (255 - al)) / 255)
                        : Math.round(lum);
            }
        }
        return areaAverageGrayTo9x8(gray, width, height);
    }
    catch {
        return null;
    }
}
const MACOS_SIPS_BIN = '/usr/bin/sips';
function hasMacosSips() {
    return process.platform === 'darwin' && fs.existsSync(MACOS_SIPS_BIN);
}
/**
 * macOS 无 ffmpeg 时通过内置 sips 解码 WebP 等图片为 9x8 灰度矩阵（同步版）。
 */
export function tryDecodeWithSystemToolSync(buf, ext = '.webp') {
    if (!hasMacosSips() || !Buffer.isBuffer(buf) || buf.length < 12)
        return null;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-sips-'));
    const inFile = path.join(tmpDir, `in${ext || '.webp'}`);
    const outFile = path.join(tmpDir, 'out.png');
    try {
        fs.writeFileSync(inFile, buf);
        const res = spawnSync(MACOS_SIPS_BIN, ['-Z', '128', '-s', 'format', 'png', inFile, '--out', outFile], {
            stdio: 'ignore',
            timeout: 5000,
        });
        if (res.status === 0 && fs.existsSync(outFile)) {
            return tryDecodePngTo9x8Gray(fs.readFileSync(outFile));
        }
    }
    catch (cause) {
        fallbackChannel.publish('image-dhash-decoder:write:tryDecodeWithSystemToolSync.writeFileSync', cause);
    }
    finally {
        try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
        catch (cause) {
            fallbackChannel.publish('image-dhash-decoder:cleanup:tryDecodeWithSystemToolSync.rmSync', cause);
        }
    }
    return null;
}
/**
 * macOS 无 ffmpeg 时通过内置 sips 解码 WebP 等图片为 9x8 灰度矩阵（异步版）。
 */
export async function tryDecodeWithSystemToolAsync(buf, ext = '.webp') {
    if (!hasMacosSips() || !Buffer.isBuffer(buf) || buf.length < 12)
        return null;
    let tmpDir = '';
    try {
        tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hakimi-sips-'));
        const inFile = path.join(tmpDir, `in${ext || '.webp'}`);
        const outFile = path.join(tmpDir, 'out.png');
        await fs.promises.writeFile(inFile, buf);
        const ok = await new Promise((resolve) => {
            let settled = false;
            const child = spawn(MACOS_SIPS_BIN, ['-Z', '128', '-s', 'format', 'png', inFile, '--out', outFile], {
                stdio: 'ignore',
            });
            const timer = setTimeout(() => {
                if (settled)
                    return;
                settled = true;
                try {
                    child.kill('SIGKILL');
                }
                catch (cause) {
                    fallbackChannel.publish('image-dhash-decoder:cleanup:tryDecodeWithSystemToolAsync.kill', cause);
                }
                resolve(false);
            }, 5000);
            const finish = (v) => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                resolve(v);
            };
            child.once('error', () => finish(false));
            child.once('close', (code) => finish(code === 0));
        });
        if (ok) {
            const pngBuf = await fs.promises.readFile(outFile).catch(() => null);
            if (pngBuf)
                return tryDecodePngTo9x8Gray(pngBuf);
        }
    }
    catch (cause) {
        fallbackChannel.publish('image-dhash-decoder:write:tryDecodeWithSystemToolAsync.writeFile', cause);
    }
    finally {
        if (tmpDir)
            await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch((cause) => fallbackChannel.publish('image-dhash-decoder:fallback:tryDecodeWithSystemToolAsync.rm', cause));
    }
    return null;
}
/**
 * 纯内存零子进程快速解码（PNG / JPEG / GIF / BMP），失败返回 null。
 */
export function tryDecodePureJsTo9x8Gray(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 12)
        return null;
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
        return tryDecodePngTo9x8Gray(buf);
    }
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        return tryDecodeJpegTo9x8Gray(buf);
    }
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
        return tryDecodeGifTo9x8Gray(buf);
    }
    if (buf[0] === 0x42 && buf[1] === 0x4d) {
        return tryDecodeBmpTo9x8Gray(buf);
    }
    return null;
}
