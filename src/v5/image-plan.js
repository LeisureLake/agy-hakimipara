/** 默认值集中一处，bridge.js 只做 config 覆盖（见 modelMediaLimits）。 */
export const MEDIA_DEFAULTS = Object.freeze({
    // 交给 DSH 的单张图片原始字节上限。DSH 的炸栈线是 ≈3.20 MiB，
    // 这里取 1 MiB：留 3 倍余量，顺带把 token 成本压一个数量级（1 MiB 图 ≈ 1.33 MB base64）。
    maxModelBytes: 1024 * 1024,
    // 长边上限：手机直出 4000×3000 缩到 1280 后约 150–250 KB，肉眼描述完全够用。
    maxLongEdge: 1280,
    // 动图抽几帧：6 帧正好 3×2，超过 9 帧拼图会小到看不清单帧。
    gifFrames: 6,
    // 每一格的目标宽度（px）：240 一格，3×2 拼图约 736×492，实测 92 KB。
    gifTile: 240,
    // 单张 ffmpeg 调用的硬超时。实测 200 帧 GIF 拼图 269 ms、4K 重编码 < 1 s，25 s 是兜底。
    timeoutMs: 25000,
});
/** 硬上限：不管 config 怎么写，都不允许超过 DSH 的实测炸栈线下沿。 */
export const HARD_MAX_MODEL_BYTES = Math.floor(3.0 * 1024 * 1024);
// ── 格式探测（纯函数，可单测） ────────────────────────────────────────────
export const clampInt = (value, min, max, fallback) => {
    const n = Number(value);
    if (!Number.isFinite(n))
        return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
};
/** GIF 子块链跳过：每个子块首字节是长度，0 结束。返回新游标（越界返回 -1）。 */
export function skipGifSubBlocks(buf, pos) {
    let p = pos;
    let guard = 0;
    while (p < buf.length) {
        const size = buf.readUInt8(p);
        p += 1;
        if (size === 0)
            return p;
        p += size;
        if (++guard > 1_000_000)
            return -1;
    }
    return -1;
}
/**
 * 解析 GIF 的帧数与总时长（以及是否有透明帧）。
 *
 * 为什么不直接问 ffprobe：a) ffmpeg 可能没装，而「这是动图，N 帧」这句话就算没 ffmpeg
 * 也要能告诉模型；b) 每次看图都 spawn 一次 ffprobe 是白花的时间（这里纯内存解析）。
 * GIF 的块结构很实在：0x2C = 图像描述符（一帧），0x21 0xF9 = 图形控制扩展（带 delay）。
 */
function parseGif(buf) {
    if (buf.length < 13)
        return null;
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    const packed = buf.readUInt8(10);
    let pos = 13;
    if (packed & 0x80)
        pos += 3 * (2 << (packed & 0x07)); // 全局颜色表
    let frames = 0;
    let durationCs = 0;
    let alpha = false;
    let delayCs = 0;
    let guard = 0;
    while (pos >= 0 && pos < buf.length) {
        if (++guard > 5_000_000)
            break;
        const block = buf.readUInt8(pos);
        pos += 1;
        if (block === 0x3b)
            break; // trailer
        if (block === 0x21) {
            if (pos >= buf.length)
                break;
            const label = buf.readUInt8(pos);
            pos += 1;
            if (label === 0xf9 && pos + 4 <= buf.length) {
                // 块长(1) 打包位(1) delay(2) 透明色索引(1) 终结符(1)
                const size = buf.readUInt8(pos);
                if (size >= 4 && pos + 4 < buf.length) {
                    const gcePacked = buf.readUInt8(pos + 1);
                    delayCs = buf.readUInt16LE(pos + 2);
                    if (gcePacked & 0x01)
                        alpha = true;
                }
            }
            pos = skipGifSubBlocks(buf, pos);
            continue;
        }
        if (block === 0x2c) {
            if (pos + 9 > buf.length)
                break;
            const descPacked = buf.readUInt8(pos + 8);
            pos += 9;
            if (descPacked & 0x80)
                pos += 3 * (2 << (descPacked & 0x07)); // 局部颜色表
            pos += 1; // LZW 最小码长
            pos = skipGifSubBlocks(buf, pos);
            frames += 1;
            durationCs += delayCs || 0;
            delayCs = 0;
            continue;
        }
        break; // 解析不了就别硬猜
    }
    return {
        width,
        height,
        frames: Math.max(1, frames),
        durationMs: durationCs > 0 ? durationCs * 10 : 0,
        alpha,
    };
}
/** WebP：解析尺寸，并识别动图（ANIM 块 / ANMF 帧块）。 */
function parseWebp(buf) {
    if (buf.length < 30)
        return null;
    const fourcc = buf.toString('ascii', 12, 16);
    let width = 0;
    let height = 0;
    if (fourcc === 'VP8X') {
        width = 1 + buf.readUInt8(24) + (buf.readUInt8(25) << 8) + (buf.readUInt8(26) << 16);
        height = 1 + buf.readUInt8(27) + (buf.readUInt8(28) << 8) + (buf.readUInt8(29) << 16);
    }
    else if (fourcc === 'VP8L') {
        const b = [buf.readUInt8(21), buf.readUInt8(22), buf.readUInt8(23), buf.readUInt8(24)];
        width = 1 + (((b[1] & 0x3f) << 8) | b[0]);
        height = 1 + (((b[3] & 0x0f) << 10) | (b[2] << 2) | ((b[1] & 0xc0) >> 6));
    }
    else if (fourcc === 'VP8 ') {
        width = buf.readUInt16LE(26) & 0x3fff;
        height = buf.readUInt16LE(28) & 0x3fff;
    }
    else {
        return null;
    }
    // 动图：RIFF 里出现 ANIM（动画头）与若干个 ANMF（帧）。只数块头，不解析负载。
    let frames = 0, durationMs = 0;
    let pos = 12;
    let guard = 0;
    while (pos + 8 <= buf.length && ++guard < 1_000_000) {
        const id = buf.toString('ascii', pos, pos + 4);
        const size = buf.readUInt32LE(pos + 4);
        if (pos + 8 + size > buf.length)
            break;
        if (id === 'ANMF' && size >= 16) {
            frames += 1;
            durationMs += buf.readUIntLE(pos + 20, 3);
        }
        pos += 8 + size + (size & 1);
    }
    const alpha = fourcc === 'VP8X' ? (buf.readUInt8(20) & 0x10) !== 0 : true;
    return { width, height, frames: Math.max(1, frames), durationMs, alpha };
}
function parsePng(buf) {
    if (buf.length < 26)
        return null;
    const colorType = buf.readUInt8(25);
    return {
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
        frames: 1,
        durationMs: 0,
        alpha: colorType === 4 || colorType === 6,
    };
}
function parseJpeg(buf) {
    let offset = 2;
    while (offset + 9 < buf.length) {
        if (buf.readUInt8(offset) !== 0xff) {
            offset += 1;
            continue;
        }
        const marker = buf.readUInt8(offset + 1);
        if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
            offset += 2;
            continue;
        }
        const len = buf.readUInt16BE(offset + 2);
        if (len < 2)
            return null;
        // SOF0–SOF15（排除 DHT C4 / JPG C8 / DAC CC）
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
            return {
                width: buf.readUInt16BE(offset + 7),
                height: buf.readUInt16BE(offset + 5),
                frames: 1,
                durationMs: 0,
                alpha: false,
            };
        }
        offset += 2 + len;
    }
    return null;
}
/**
 * 从字节里认出格式/尺寸/帧数。
 *
 * @returns null（认不出）或
 *   { format:'gif'|'png'|'jpeg'|'webp', width, height, frames, durationMs, animated, alpha }
 */
export function sniffImage(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 12)
        return null;
    let format = null;
    let parsed = null;
    if (buf.readUInt8(0) === 0x89 &&
        buf.readUInt8(1) === 0x50 &&
        buf.readUInt8(2) === 0x4e &&
        buf.readUInt8(3) === 0x47) {
        format = 'png';
        parsed = parsePng(buf);
    }
    else if (buf.readUInt8(0) === 0xff && buf.readUInt8(1) === 0xd8 && buf.readUInt8(2) === 0xff) {
        format = 'jpeg';
        parsed = parseJpeg(buf);
    }
    else if (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a') {
        format = 'gif';
        parsed = parseGif(buf);
    }
    else if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
        format = 'webp';
        parsed = parseWebp(buf);
    }
    if (!format || !parsed || !parsed.width || !parsed.height)
        return null;
    return {
        format,
        width: parsed.width,
        height: parsed.height,
        frames: Math.max(1, parsed.frames || 1),
        durationMs: parsed.durationMs || 0,
        animated: (parsed.frames || 1) > 1,
        alpha: !!parsed.alpha,
    };
}
// ── 决策（纯函数，可单测） ────────────────────────────────────────────────
/**
 * 要不要动这张图？返回 null = 原样放行。
 *
 * @param info sniffImage() 的结果（null 表示认不出 → 一律放行，交给下游）
 * @param bytes 原始字节数
 * @param limits 归一化上限
 */
export const LONG_IMAGE_DEFAULTS = Object.freeze({
    aspectThreshold: 3.0,
    minLongEdge: 1600,
    maxSlices: 24,
});
/**
 * 超长图（聊天记录/网页长截图/横向长卷）智能切片规划：
 * 当长宽比 > 3.0 且长边 > 1600px 时，按短边比例计算单段跨度并保留 80~120px 重叠区防止截断文字行。
 */
export function computeLongImageSlicePlan(width, height, opts = {}) {
    const w = Math.round(Number(width) || 0);
    const h = Math.round(Number(height) || 0);
    if (!(w > 0 && h > 0))
        return null;
    const shortEdge = Math.min(w, h);
    const longEdge = Math.max(w, h);
    const aspectThreshold = Number(opts.aspectThreshold) > 1.5 ? Number(opts.aspectThreshold) : LONG_IMAGE_DEFAULTS.aspectThreshold;
    const minLongEdge = Number(opts.minLongEdge) > 400 ? Math.round(Number(opts.minLongEdge)) : LONG_IMAGE_DEFAULTS.minLongEdge;
    const maxSlices = clampInt(opts.maxSlices, 2, 40, LONG_IMAGE_DEFAULTS.maxSlices);
    const rawRatio = longEdge / shortEdge;
    if (rawRatio <= aspectThreshold || longEdge <= minLongEdge)
        return null;
    const axis = h >= w ? 'vertical' : 'horizontal';
    const aspectRatio = Number(rawRatio.toFixed(2));
    const overlapPx = Math.min(Math.max(16, Math.floor(longEdge / 6)), Math.round(Math.max(80, Math.min(120, shortEdge * 0.14))));
    let span = Math.round(Math.max(1152, Math.min(2200, shortEdge * 1.9)));
    if (span >= longEdge)
        return null;
    const minSpanForCap = Math.ceil((longEdge + (maxSlices - 1) * overlapPx) / maxSlices);
    if (minSpanForCap > span)
        span = minSpanForCap;
    const slices = [];
    let start = 0;
    while (start < longEdge && slices.length < maxSlices) {
        let end = Math.min(longEdge, start + span);
        // 若剩余尾巴不足 overlapPx * 1.5 或已达最后一段上限，直接并入当前末段避免产生窄碎条
        if (longEdge - end > 0 &&
            (longEdge - end <= Math.round(overlapPx * 1.5) || slices.length === maxSlices - 1)) {
            end = longEdge;
        }
        const segLen = end - start;
        slices.push({
            sliceIndex: slices.length + 1,
            startPx: start,
            endPx: end,
            cropX: axis === 'horizontal' ? start : 0,
            cropY: axis === 'vertical' ? start : 0,
            cropW: axis === 'horizontal' ? segLen : w,
            cropH: axis === 'vertical' ? segLen : h,
        });
        if (end >= longEdge)
            break;
        start = end - overlapPx;
    }
    if (slices.length <= 1)
        return null;
    return {
        isLongImage: true,
        axis,
        width: w,
        height: h,
        shortEdge,
        longEdge,
        aspectRatio,
        overlapPx,
        sliceSpanPx: span,
        sliceCount: slices.length,
        slices,
    };
}
export function planNormalization(info, bytes, limits = {}) {
    const maxBytes = clampInt(limits.maxModelBytes, 16 * 1024, HARD_MAX_MODEL_BYTES, MEDIA_DEFAULTS.maxModelBytes);
    const maxLongEdge = clampInt(limits.maxLongEdge, 192, 2048, MEDIA_DEFAULTS.maxLongEdge);
    if (!info) {
        // 认不出的格式：能放就放（下游 mimeFromBuffer 会兜底），太大就拒绝——绝不硬塞。
        return bytes > maxBytes ? { action: 'reject', reason: `未知图片格式且 ${bytes} 字节超过上限` } : null;
    }
    if (info.animated) {
        return { action: 'animate', maxBytes, maxLongEdge };
    }
    // 单帧静态 GIF 亦需统一转为 PNG：agy-cli 等内置多模态通道不接受原生 image/gif，原样放行会导致看图失败。
    if (info.format === 'gif') {
        return { action: 'gif-static', maxBytes, maxLongEdge };
    }
    const longEdge = Math.max(info.width, info.height);
    if (bytes <= maxBytes && longEdge <= maxLongEdge)
        return null;
    return { action: 'shrink', maxBytes, maxLongEdge, bytes, longEdge };
}
/** 动图拼图布局：帧数 → { cols, rows, fps, sampleFrames }。纯函数。 */
export function planAnimation(info, limits = {}) {
    const wanted = clampInt(limits.gifFrames, 2, 12, MEDIA_DEFAULTS.gifFrames);
    const frames = Math.max(1, info?.frames || 1);
    // 帧比想要的多才有意思抽帧；帧本来就少就全用上（不重复填充没信息量的格子）。
    const sample = Math.min(wanted, frames);
    // 布局偏好：6→3×2、9→3×3、8→4×2（都填满），其余按接近正方形算。
    const layouts = {
        2: [2, 1],
        3: [3, 1],
        4: [2, 2],
        5: [3, 2],
        6: [3, 2],
        7: [4, 2],
        8: [4, 2],
        9: [3, 3],
        10: [5, 2],
        11: [4, 3],
        12: [4, 3],
    };
    const layout = layouts[sample] ?? [
        Math.ceil(Math.sqrt(sample)),
        Math.ceil(sample / Math.ceil(Math.sqrt(sample))),
    ];
    const [cols, rows] = layout;
    // fps 必须让 ffmpeg 恰好产出 sample 帧；时长未知时按每帧 100 ms 估（QQ 表情的常见默认）。
    const durationMs = info && info.durationMs > 0 ? info.durationMs : frames * 100;
    const seconds = Math.max(0.05, durationMs / 1000);
    const fps = Math.min(30, Math.max(0.05, Number((sample / seconds).toFixed(4))));
    return { cols, rows, fps, sampleFrames: sample, totalFrames: frames, durationMs };
}
