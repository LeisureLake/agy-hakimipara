// Only used in loops over validated dimensions, 8x8 blocks and fixed lookup tables.
export function sample(values, index) {
    return values[index];
}
const ZIGZAG_TO_NATURAL = new Uint8Array([
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7,
    14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46,
    53, 60, 61, 54, 47, 55, 62, 63,
]);
// 预计算 8x8 IDCT 余弦基表：C(u) * cos((2x + 1) * u * pi / 16)
const IDCT_COS = (() => {
    const table = new Float32Array(64);
    const invSqrt2 = Math.SQRT1_2;
    for (let x = 0; x < 8; x += 1) {
        for (let u = 0; u < 8; u += 1) {
            const cu = u === 0 ? invSqrt2 : 1;
            table[x * 8 + u] = cu * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
        }
    }
    return table;
})();
function buildJpegHuffmanTable(lengths, symbols) {
    const minCode = new Int32Array(17);
    const maxCode = new Int32Array(17).fill(-1);
    const valPtr = new Int32Array(17);
    let code = 0;
    let symIdx = 0;
    for (let bits = 1; bits <= 16; bits += 1) {
        const count = sample(lengths, bits - 1);
        if (count > 0) {
            valPtr[bits] = symIdx;
            minCode[bits] = code;
            code += count;
            maxCode[bits] = code - 1;
            symIdx += count;
        }
        code <<= 1;
    }
    // 8-bit 快速查找表加速最常见短码
    const fastBits = new Uint8Array(256);
    const fastSym = new Uint8Array(256);
    let p = 0;
    let hc = 0;
    for (let bits = 1; bits <= 8; bits += 1) {
        const count = sample(lengths, bits - 1);
        for (let i = 0; i < count; i += 1) {
            const sym = sample(symbols, p++);
            const shift = 8 - bits;
            const base = hc << shift;
            const span = 1 << shift;
            for (let j = 0; j < span; j += 1) {
                fastBits[base + j] = bits;
                fastSym[base + j] = sym;
            }
            hc += 1;
        }
        hc <<= 1;
    }
    return { minCode, maxCode, valPtr, symbols, fastBits, fastSym };
}
export function idct8x8(dequantBlock, out8x8) {
    const tmp = new Float32Array(64);
    for (let y = 0; y < 8; y += 1) {
        const rowOff = y * 8;
        const c0 = sample(dequantBlock, rowOff);
        const c1 = sample(dequantBlock, rowOff + 1);
        const c2 = sample(dequantBlock, rowOff + 2);
        const c3 = sample(dequantBlock, rowOff + 3);
        const c4 = sample(dequantBlock, rowOff + 4);
        const c5 = sample(dequantBlock, rowOff + 5);
        const c6 = sample(dequantBlock, rowOff + 6);
        const c7 = sample(dequantBlock, rowOff + 7);
        if (c1 === 0 && c2 === 0 && c3 === 0 && c4 === 0 && c5 === 0 && c6 === 0 && c7 === 0) {
            const dc = c0 * Math.SQRT1_2;
            for (let x = 0; x < 8; x += 1)
                tmp[rowOff + x] = dc;
            continue;
        }
        for (let x = 0; x < 8; x += 1) {
            const cosOff = x * 8;
            tmp[rowOff + x] =
                c0 * sample(IDCT_COS, cosOff) +
                    c1 * sample(IDCT_COS, cosOff + 1) +
                    c2 * sample(IDCT_COS, cosOff + 2) +
                    c3 * sample(IDCT_COS, cosOff + 3) +
                    c4 * sample(IDCT_COS, cosOff + 4) +
                    c5 * sample(IDCT_COS, cosOff + 5) +
                    c6 * sample(IDCT_COS, cosOff + 6) +
                    c7 * sample(IDCT_COS, cosOff + 7);
        }
    }
    for (let x = 0; x < 8; x += 1) {
        const r0 = sample(tmp, x);
        const r1 = sample(tmp, 8 + x);
        const r2 = sample(tmp, 16 + x);
        const r3 = sample(tmp, 24 + x);
        const r4 = sample(tmp, 32 + x);
        const r5 = sample(tmp, 40 + x);
        const r6 = sample(tmp, 48 + x);
        const r7 = sample(tmp, 56 + x);
        for (let y = 0; y < 8; y += 1) {
            const cosOff = y * 8;
            const v = 0.25 *
                (r0 * sample(IDCT_COS, cosOff) +
                    r1 * sample(IDCT_COS, cosOff + 1) +
                    r2 * sample(IDCT_COS, cosOff + 2) +
                    r3 * sample(IDCT_COS, cosOff + 3) +
                    r4 * sample(IDCT_COS, cosOff + 4) +
                    r5 * sample(IDCT_COS, cosOff + 5) +
                    r6 * sample(IDCT_COS, cosOff + 6) +
                    r7 * sample(IDCT_COS, cosOff + 7)) +
                128;
            out8x8[y * 8 + x] = v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
        }
    }
}
function createReader(buf, segEnd, scanComps) {
    let scanPos = segEnd;
    let bitBuf = 0;
    let bitCnt = 0;
    let markerHit = 0;
    const fillBits = (need) => {
        while (bitCnt < need) {
            if (markerHit) {
                bitBuf = (bitBuf << 8) | 0xff;
                bitCnt += 8;
                continue;
            }
            if (scanPos >= buf.length) {
                markerHit = 0xd9;
                bitBuf = (bitBuf << 8) | 0xff;
                bitCnt += 8;
                continue;
            }
            const b = buf.readUInt8(scanPos++);
            if (b === 0xff) {
                let nextPos = scanPos;
                while (nextPos < buf.length && buf[nextPos] === 0xff)
                    nextPos += 1;
                if (nextPos >= buf.length) {
                    scanPos = nextPos;
                    markerHit = 0xd9;
                    bitBuf = (bitBuf << 8) | 0xff;
                    bitCnt += 8;
                    continue;
                }
                const m = buf.readUInt8(nextPos);
                if (m === 0x00) {
                    scanPos = nextPos + 1;
                    bitBuf = (bitBuf << 8) | 0xff;
                    bitCnt += 8;
                }
                else {
                    // 停在 0xFF 标记处，留给外层段循环或 RST 同步消费
                    scanPos -= 1;
                    markerHit = m;
                    bitBuf = (bitBuf << 8) | 0xff;
                    bitCnt += 8;
                }
            }
            else {
                bitBuf = (bitBuf << 8) | b;
                bitCnt += 8;
            }
        }
    };
    const readBits = (n) => {
        if (n === 0)
            return 0;
        if (bitCnt < n)
            fillBits(n);
        bitCnt -= n;
        return (bitBuf >>> bitCnt) & ((1 << n) - 1);
    };
    const receiveExtend = (n) => {
        if (n === 0)
            return 0;
        const v = readBits(n);
        return v < 1 << (n - 1) ? v - ((1 << n) - 1) : v;
    };
    const decodeHuff = (tab) => {
        if (!tab)
            throw new Error('missing huffman table');
        if (bitCnt < 8)
            fillBits(8);
        const peek8 = (bitBuf >>> (bitCnt - 8)) & 0xff;
        const fb = sample(tab.fastBits, peek8);
        if (fb > 0) {
            bitCnt -= fb;
            return sample(tab.fastSym, peek8);
        }
        let code = peek8;
        bitCnt -= 8;
        for (let len = 9; len <= 16; len += 1) {
            if (bitCnt < 1)
                fillBits(1);
            bitCnt -= 1;
            code = (code << 1) | ((bitBuf >>> bitCnt) & 1);
            if (code <= sample(tab.maxCode, len)) {
                return sample(tab.symbols, sample(tab.valPtr, len) + (code - sample(tab.minCode, len)));
            }
        }
        throw new Error('bad huffman code');
    };
    let eobRun = 0;
    const consumeRestart = () => {
        bitBuf = 0;
        bitCnt = 0;
        markerHit = 0;
        if (scanPos + 1 < buf.length && buf[scanPos] === 0xff) {
            let p = scanPos;
            while (p < buf.length && buf[p] === 0xff)
                p += 1;
            if (p < buf.length && buf.readUInt8(p) >= 0xd0 && buf.readUInt8(p) <= 0xd7) {
                scanPos = p + 1;
            }
        }
        for (const sc of scanComps)
            sc.dcPred = 0;
        eobRun = 0;
    };
    return {
        get position() {
            return scanPos;
        },
        readBits,
        decodeHuff,
        receiveExtend,
        consumeRestart,
        get eob() {
            return eobRun;
        },
        set eob(v) {
            eobRun = v;
        },
    };
}
function createBlocks(reader, { dcTables, acTables }, ss, se, al) {
    const { readBits, decodeHuff, receiveExtend } = reader;
    const decodeBlockBaseline = (sc, dstArr, dstOff) => {
        const dcTab = dcTables[sc.td];
        const acTab = acTables[sc.ta];
        const s = decodeHuff(dcTab);
        const diff = receiveExtend(s);
        sc.dcPred += diff;
        if (dstArr)
            dstArr[dstOff] = sc.dcPred;
        let k = 1;
        while (k < 64) {
            const rs = decodeHuff(acTab);
            const r = rs >> 4;
            const sz = rs & 0x0f;
            if (sz === 0) {
                if (r === 15) {
                    k += 16;
                    continue;
                }
                break;
            }
            k += r;
            if (k >= 64)
                break;
            const val = receiveExtend(sz);
            if (dstArr)
                dstArr[dstOff + sample(ZIGZAG_TO_NATURAL, k)] = val;
            k += 1;
        }
    };
    const decodeBlockProgDcFirst = (sc, dstArr, dstOff) => {
        const s = decodeHuff(dcTables[sc.td]);
        const diff = receiveExtend(s);
        sc.dcPred += diff;
        if (dstArr)
            dstArr[dstOff] = sc.dcPred << al;
    };
    const decodeBlockProgDcRefine = (dstArr, dstOff) => {
        const bit = readBits(1);
        if (dstArr && bit)
            dstArr[dstOff] |= 1 << al;
    };
    const decodeBlockProgAcFirst = (sc, dstArr, dstOff) => {
        if (reader.eob > 0) {
            reader.eob -= 1;
            return;
        }
        const acTab = acTables[sc.ta];
        let k = ss;
        while (k <= se) {
            const rs = decodeHuff(acTab);
            const r = rs >> 4;
            const sz = rs & 0x0f;
            if (sz === 0) {
                if (r < 15) {
                    reader.eob = (1 << r) + readBits(r) - 1;
                    break;
                }
                k += 16;
                continue;
            }
            k += r;
            if (k > se)
                break;
            const val = receiveExtend(sz) << al;
            if (dstArr)
                dstArr[dstOff + sample(ZIGZAG_TO_NATURAL, k)] = val;
            k += 1;
        }
    };
    const decodeBlockProgAcRefine = (sc, dstArr, dstOff) => {
        const p1 = 1 << al;
        const m1 = -1 << al;
        const acTab = acTables[sc.ta];
        let k = ss;
        const refineNonZero = () => {
            if (!dstArr)
                return;
            const idx = dstOff + sample(ZIGZAG_TO_NATURAL, k);
            const cur = dstArr[idx];
            if (cur !== 0 && readBits(1)) {
                if (cur > 0)
                    dstArr[idx] += p1;
                else
                    dstArr[idx] += m1;
            }
        };
        if (reader.eob === 0) {
            while (k <= se) {
                const rs = decodeHuff(acTab);
                let r = rs >> 4;
                const sz = rs & 0x0f;
                let newVal = 0;
                if (sz === 0) {
                    if (r < 15) {
                        reader.eob = (1 << r) + readBits(r);
                        break;
                    }
                }
                else {
                    if (sz !== 1)
                        return;
                    newVal = readBits(1) ? p1 : m1;
                }
                while (k <= se) {
                    const hasCoef = dstArr ? dstArr[dstOff + sample(ZIGZAG_TO_NATURAL, k)] !== 0 : false;
                    if (hasCoef) {
                        refineNonZero();
                    }
                    else {
                        if (r === 0)
                            break;
                        r -= 1;
                    }
                    k += 1;
                }
                if (newVal !== 0 && k <= se && dstArr) {
                    dstArr[dstOff + sample(ZIGZAG_TO_NATURAL, k)] = newVal;
                }
                k += 1;
            }
        }
        if (reader.eob > 0) {
            while (k <= se) {
                if (dstArr && dstArr[dstOff + sample(ZIGZAG_TO_NATURAL, k)] !== 0) {
                    refineNonZero();
                }
                k += 1;
            }
            reader.eob -= 1;
        }
    };
    return {
        decodeBlockBaseline,
        decodeBlockProgDcFirst,
        decodeBlockProgDcRefine,
        decodeBlockProgAcFirst,
        decodeBlockProgAcRefine,
    };
}
export function loadJpegTables(buf, marker, segStart, segEnd, quantTables, { dcTables, acTables }) {
    if (marker === 0xdb) {
        let p = segStart;
        while (p < segEnd) {
            const pqTq = buf.readUInt8(p++);
            const precision = pqTq >> 4;
            const tq = pqTq & 0x0f;
            if (tq > 3)
                return null;
            const qt = new Int32Array(64);
            if (precision === 0) {
                if (p + 64 > segEnd)
                    return null;
                for (let i = 0; i < 64; i += 1)
                    qt[sample(ZIGZAG_TO_NATURAL, i)] = buf.readUInt8(p++);
            }
            else {
                if (p + 128 > segEnd)
                    return null;
                for (let i = 0; i < 64; i += 1) {
                    qt[sample(ZIGZAG_TO_NATURAL, i)] = buf.readUInt16BE(p);
                    p += 2;
                }
            }
            quantTables[tq] = qt;
        }
    }
    else if (marker === 0xc4) {
        let p = segStart;
        while (p + 17 <= segEnd) {
            const tcTh = buf.readUInt8(p++);
            const tc = tcTh >> 4;
            const th = tcTh & 0x0f;
            if (th > 3 || (tc !== 0 && tc !== 1))
                return null;
            const lengths = new Uint8Array(16);
            let totalSyms = 0;
            for (let i = 0; i < 16; i += 1) {
                lengths[i] = buf.readUInt8(p++);
                totalSyms += sample(lengths, i);
            }
            if (p + totalSyms > segEnd)
                return null;
            const symbols = new Uint8Array(buf.subarray(p, p + totalSyms));
            p += totalSyms;
            const table = buildJpegHuffmanTable(lengths, symbols);
            if (tc === 0)
                dcTables[th] = table;
            else
                acTables[th] = table;
        }
    }
    return true;
}
export function decodeScan(buf, segStart, segEnd, frame) {
    const { compById, maxH, maxV, width, height, mcuCols, mcuRows, progressive, restartInterval } = frame;
    let { decodedAnyScan } = frame;
    const ns = buf.readUInt8(segStart);
    if (ns < 1 || ns > 4 || segStart + 1 + ns * 2 + 3 > segEnd)
        return null;
    const scanComps = [];
    for (let i = 0; i < ns; i += 1) {
        const cid = buf.readUInt8(segStart + 1 + i * 2);
        const tdTa = buf.readUInt8(segStart + 2 + i * 2);
        const comp = compById.get(cid);
        if (!comp)
            return null;
        scanComps.push({
            comp,
            td: tdTa >> 4,
            ta: tdTa & 0x0f,
            dcPred: 0,
        });
    }
    const ss = buf.readUInt8(segStart + 1 + ns * 2);
    const se = buf.readUInt8(segStart + 2 + ns * 2);
    const ahAl = buf.readUInt8(segStart + 3 + ns * 2);
    const ah = ahAl >> 4;
    const al = ahAl & 0x0f;
    const reader = createReader(buf, segEnd, scanComps);
    const { consumeRestart } = reader;
    const { decodeBlockBaseline, decodeBlockProgDcFirst, decodeBlockProgDcRefine, decodeBlockProgAcFirst, decodeBlockProgAcRefine, } = createBlocks(reader, frame, ss, se, al);
    const scratch = new Int16Array(64);
    try {
        let mcuCount = 0;
        let nextRestart = restartInterval > 0 ? restartInterval : Infinity;
        if (ns === 1) {
            const sc = scanComps[0];
            const c = sc.comp;
            const visBlocksX = Math.ceil((width * c.h) / (maxH * 8));
            const visBlocksY = Math.ceil((height * c.v) / (maxV * 8));
            for (let by = 0; by < visBlocksY; by += 1) {
                const row = by * c.blocksX;
                for (let bx = 0; bx < visBlocksX; bx += 1) {
                    if (mcuCount === nextRestart) {
                        nextRestart += restartInterval;
                        consumeRestart();
                    }
                    const dstArr = c.blocks;
                    const dstOff = dstArr ? (row + bx) * 64 : 0;
                    if (!progressive)
                        decodeBlockBaseline(sc, dstArr || scratch, dstOff);
                    else if (ss === 0 && ah === 0)
                        decodeBlockProgDcFirst(sc, dstArr, dstOff);
                    else if (ss === 0 && ah > 0)
                        decodeBlockProgDcRefine(dstArr, dstOff);
                    else if (ss > 0 && ah === 0)
                        decodeBlockProgAcFirst(sc, dstArr, dstOff);
                    else
                        decodeBlockProgAcRefine(sc, dstArr, dstOff);
                    mcuCount += 1;
                }
            }
        }
        else {
            for (let my = 0; my < mcuRows; my += 1) {
                for (let mx = 0; mx < mcuCols; mx += 1) {
                    if (mcuCount === nextRestart) {
                        nextRestart += restartInterval;
                        consumeRestart();
                    }
                    for (let ci = 0; ci < ns; ci += 1) {
                        const sc = scanComps[ci];
                        const c = sc.comp;
                        const dstArr = c.blocks;
                        for (let vy = 0; vy < c.v; vy += 1) {
                            const by = my * c.v + vy;
                            const row = by * c.blocksX;
                            for (let hx = 0; hx < c.h; hx += 1) {
                                const bx = mx * c.h + hx;
                                const dstOff = dstArr ? (row + bx) * 64 : 0;
                                if (!progressive)
                                    decodeBlockBaseline(sc, dstArr || scratch, dstOff);
                                else if (ss === 0 && ah === 0)
                                    decodeBlockProgDcFirst(sc, dstArr, dstOff);
                                else if (ss === 0 && ah > 0)
                                    decodeBlockProgDcRefine(dstArr, dstOff);
                                else if (ss > 0 && ah === 0)
                                    decodeBlockProgAcFirst(sc, dstArr, dstOff);
                                else
                                    decodeBlockProgAcRefine(sc, dstArr, dstOff);
                            }
                        }
                    }
                    mcuCount += 1;
                }
            }
        }
        decodedAnyScan = true;
    }
    catch {
        // Progressive 后续精细化扫描若遇截断，只要首轮亮度已解出仍可正常产出 9x8 缩略图
        if (!decodedAnyScan)
            return null;
    }
    return reader.position;
}
