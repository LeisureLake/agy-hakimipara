import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveFfmpeg } from './voice-core.js';
import { MEDIA_DEFAULTS, HARD_MAX_MODEL_BYTES, clampInt, sniffImage, LONG_IMAGE_DEFAULTS, computeLongImageSlicePlan, planNormalization, planAnimation, } from './v5/image-plan.js';
import { shrinkPngInPureNode, decodeGifFirstFrameToPng } from './v5/image-decode.js';
import { runFfmpeg, makeTempWorkspace, cleanupWorkspaceAsync, pickOutputExt, readIfExists, } from './v5/image-tools.js';
// 媒体归一化：把「QQ 给我们的原始图片」压成「DSH 与模型真能吃下的形状」。
//
// ── 为什么需要这一层（2026-10-18 审计结论，见 docs/audits/AUDIT_2026-10-18_MEDIA_AND_WATERMARK.md）
//
// ① 体积悬崖：DSH 的 MCP 图片入口会用正则校验 base64
//    （dsh-mcp-client 的 CANONICAL_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:…)?$/）。
//    这条正则在长输入上会压爆 V8 的 regexp 回溯栈，实测：
//        base64 ≥ 4,474,880 字符（原始字节 ≥ 3.20 MiB）→ RangeError: Maximum call stack size exceeded
//    而 DSH 把这个异常原样降级成 `[image unavailable: image/gif; Maximum call stack size exceeded; …]`
//    —— 模型只看到一行错误，图一个字节都没进上下文。
//    桥接侧的抓取上限（socialV2.media.maxBytes，默认 8 MiB）远在这条线之上，
//    于是「3.2–8 MiB 的图」就成了「桥接认为合法、DSH 必然拒绝」的死区。
//
// ② 动图变单帧：DSH 的 canPassThroughNormalization() 显式排除 image/gif，
//    一律交给 sharp 归一化，而 sharp 默认只解 page 0 —— 一张 48 帧、4.8 MB 的动图，
//    模型最终只看到「第 1 帧压成的 12 KB 静态 JPEG」，而且上下文里没有任何「这是动图」的提示。
//    模型于是只能瞎猜（实测会话里它连着两次给出的解释都是错的）。
//
// ── 本模块的取舍
//
// · **只动喂给模型的那一份**。收集表情（add_custom_face）必须用原始字节，
//   所以归一化只接在 fetchMediaData / resolveMediaList / sticker-image 这些「给模型看」的出口，
//   不去改 fetchOneBotImage / fetchFaceMedia 的返回值。
// · **动图抽帧拼图**而不是发多张图：一条消息 5 张图 = 5 次 DSH admission + 5 份 token，
//   而 3×2 拼图信息密度更高、只算一张图（实测 4.83 MB / 200 帧 → 92 KB / 269 ms）。
// · **能不动就不动**：小图（≤ maxModelBytes 且长边够小）原样放行，零延迟。
// · **ffmpeg 缺失也不硬塞**：超线又压不动的，宁可回一句「太大，看不了」，也不发注定被 DSH 丢掉
//   的字节（那样模型只会看到一行看不懂的错误）。
//
// 依赖：只用 node 内置 + voice-core 的 resolveFfmpeg（ffmpeg 定位的唯一实现）。
// 子进程一律 `stdio: 'ignore'` + 写文件：受限沙箱里 pipe 会 EPERM（见 voice-core.js 开头的说明）。
export { MEDIA_DEFAULTS, sniffImage, LONG_IMAGE_DEFAULTS, computeLongImageSlicePlan, planNormalization, planAnimation, shrinkPngInPureNode, decodeGifFirstFrameToPng, };
function inspectModelImage(buf, mimeType, opts) {
    const bytes = Buffer.isBuffer(buf) ? buf.length : 0;
    if (!bytes)
        return { ok: false, error: '图片字节为空' };
    if (opts.enabled === false)
        return { ok: true, buffer: buf, mimeType, note: '' };
    const info = sniffImage(buf);
    const longPlan = info && !info.animated ? computeLongImageSlicePlan(info.width, info.height) : null;
    const rawSliceIdx = opts.sliceIndex;
    const hasExplicitSlice = rawSliceIdx !== undefined && rawSliceIdx !== null && String(rawSliceIdx).trim() !== '';
    let explicitSliceIdx = null;
    if (hasExplicitSlice) {
        const parsedSlice = Number(rawSliceIdx);
        if (!Number.isInteger(parsedSlice) || parsedSlice < 1) {
            return { ok: false, error: 'sliceIndex 必须是 >= 1 的正整数（1 表示第 1 段）' };
        }
        if (!longPlan) {
            if (parsedSlice > 1) {
                return {
                    ok: false,
                    error: `该图片（${info ? `${info.width}×${info.height}` : '普通尺寸'}）不是超长图，无需分段（仅支持不传 sliceIndex 或传 sliceIndex=1）`,
                    isLongImage: false,
                    ...(info ? { originalSize: { width: info.width, height: info.height } } : {}),
                    sliceCount: 1,
                };
            }
        }
        else if (info && parsedSlice > longPlan.sliceCount) {
            return {
                ok: false,
                error: `sliceIndex=${parsedSlice} 超出该超长图总段数（原图 ${info.width}×${info.height} 共切分为 ${longPlan.sliceCount} 段，有效范围 1~${longPlan.sliceCount}）`,
                isLongImage: true,
                originalSize: { width: info.width, height: info.height },
                aspectRatio: longPlan.aspectRatio,
                sliceAxis: longPlan.axis,
                sliceCount: longPlan.sliceCount,
                sliceOverlapPx: longPlan.overlapPx,
            };
        }
        else {
            explicitSliceIdx = parsedSlice;
        }
    }
    const targetSlice = longPlan
        ? explicitSliceIdx !== null
            ? longPlan.slices[explicitSliceIdx - 1]
            : opts.autoSliceLongImage === true
                ? longPlan.slices[0]
                : null
        : null;
    const longMeta = longPlan && info
        ? {
            isLongImage: true,
            originalSize: { width: info.width, height: info.height },
            aspectRatio: longPlan.aspectRatio,
            sliceAxis: longPlan.axis,
            sliceCount: longPlan.sliceCount,
            sliceOverlapPx: longPlan.overlapPx,
            ...(targetSlice
                ? {
                    sliceIndex: targetSlice.sliceIndex,
                    autoSlicedFirstPage: explicitSliceIdx === null && opts.autoSliceLongImage === true,
                    hasMoreSlices: targetSlice.sliceIndex < longPlan.sliceCount,
                    nextSliceIndex: targetSlice.sliceIndex < longPlan.sliceCount ? targetSlice.sliceIndex + 1 : null,
                    sliceRange: {
                        axis: longPlan.axis,
                        startPx: targetSlice.startPx,
                        endPx: targetSlice.endPx,
                        totalPx: longPlan.longEdge,
                    },
                }
                : {}),
        }
        : explicitSliceIdx === 1 && info
            ? {
                isLongImage: false,
                originalSize: { width: info.width, height: info.height },
                sliceCount: 1,
                sliceIndex: 1,
            }
            : {};
    const formatLongNote = (baseNote, outW = 0, outH = 0, outBytes = 0) => {
        if (!longPlan || !info)
            return baseNote;
        if (targetSlice) {
            const axisLabel = longPlan.axis === 'vertical' ? '纵向' : '横向';
            const sizeTail = outW > 0 && outH > 0 ? ` → ${outW}×${outH} ${(outBytes / 1024).toFixed(0)}KB` : '';
            return `超长图 ${info.width}×${info.height}（长宽比 ${longPlan.aspectRatio}:1）高清切片第 ${targetSlice.sliceIndex}/${longPlan.sliceCount} 段 [${axisLabel} ${targetSlice.startPx}~${targetSlice.endPx}px，重叠 ${longPlan.overlapPx}px]${sizeTail}`;
        }
        return `${baseNote ? `${baseNote}；` : ''}⚠️ 超长图 ${info.width}×${info.height}（长宽比 ${longPlan.aspectRatio}:1）已被等比缩略，切勿盲猜模糊小字，可传 sliceIndex=1..${longPlan.sliceCount} 分段高清读取`;
    };
    return { buf, mimeType, opts, info, bytes, targetSlice, formatLongNote, longMeta };
}
const animationGuide = '这是单张动图，按时间顺序理解连续动作，回复和备注不要提及六格、几格、拼图、网格或抽帧。';
async function renderAnimationVideo(job, sampleFrames) {
    const { dir, ffmpeg, inFile, info, opts, maxBytes } = job;
    if (!opts.preferAnimatedVideo || !ffmpeg || info.durationMs < 400 || !['gif', 'webp'].includes(info.format))
        return null;
    const output = path.join(dir, 'animation.mp4');
    const filter = "fps=12,scale='min(480,iw)':'min(480,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,format=yuv420p";
    const result = await runFfmpeg(ffmpeg, [
        '-nostdin', '-v', 'error', '-y', '-i', inFile, '-map', '0:v:0', '-an', '-t', '15',
        '-vf', filter, '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '28',
        '-fs', String(maxBytes + 1), '-movflags', '+faststart', output,
    ], { timeoutMs: Math.min(opts.timeoutMs || MEDIA_DEFAULTS.timeoutMs, 1500) });
    if (!result.ok)
        return null;
    const buffer = await fs.promises.readFile(output).catch(() => null);
    if (!buffer || buffer.length > maxBytes || buffer.toString('ascii', 4, 8) !== 'ftyp')
        return null;
    const seconds = Math.min(15, info.durationMs / 1000);
    const recommendedFps = Math.min(6, Math.max(0.25, Math.min(6, sampleFrames) / seconds));
    return { ok: true, buffer, mimeType: 'video/mp4', mediaType: 'animated_gif_video',
        recommendedFps: Number(recommendedFps.toFixed(3)), note: animationGuide };
}
async function renderAnimation(job) {
    const { info, opts, maxBytes, dir, ffmpeg, inFile, errFile, bytes, buf, maxLongEdge, mimeType } = job;
    const layout = planAnimation(info, opts);
    const clip = await renderAnimationVideo(job, layout.sampleFrames);
    if (clip)
        return clip;
    const baseTile = clampInt(opts.gifTile, 64, 400, MEDIA_DEFAULTS.gifTile);
    const tileTiers = maxBytes <= 96 * 1024
        ? [
            { tile: Math.min(baseTile, maxBytes <= 48 * 1024 ? 140 : 180), q: '6' },
            { tile: 112, q: '10' },
        ]
        : [
            { tile: baseTile, q: '4' },
            { tile: Math.max(96, Math.round(baseTile * 0.68)), q: '7' },
        ];
    let run = { ok: false, error: '' };
    for (let tIdx = 0; tIdx < tileTiers.length; tIdx += 1) {
        const tier = tileTiers[tIdx];
        if (!tier)
            continue;
        const outFile = path.join(dir, `strip-${tIdx}.jpg`);
        const vf = `fps=${layout.fps},scale=${tier.tile}:-1:flags=lanczos,` +
            `tile=${layout.cols}x${layout.rows}:padding=4:margin=4:color=white`;
        run = await runFfmpeg(ffmpeg, [
            '-v',
            'error',
            '-y',
            '-i',
            inFile,
            '-filter_complex',
            `[0:v]${vf}[out]`,
            '-map',
            '[out]',
            '-frames:v',
            '1',
            '-q:v',
            tier.q,
            outFile,
        ], { timeoutMs: opts.timeoutMs, errFile });
        const out = run.ok ? readIfExists(outFile) : null;
        if (out && out.length <= maxBytes) {
            const seconds = (layout.durationMs / 1000).toFixed(1);
            return {
                ok: true,
                buffer: out,
                mimeType: 'image/jpeg',
                mediaType: 'animated_gif_sheet', isContactSheet: true,
                // 这段文字会原样出现在工具结果里（外面还会再包一层括号），所以**不要用嵌套括号**。
                note: `${animationGuide}动图 ${layout.totalFrames} 帧/${seconds}s，已抽 ${layout.sampleFrames} 帧拼成 ${layout.cols}×${layout.rows} 网格，行优先 左上→右下；原图 ${(bytes / 1024 / 1024).toFixed(2)}MB`,
            };
        }
        if (!run.ok)
            break;
    }
    // 无 ffmpeg 或抽帧失败（含 >1MB 大动图）：优先使用纯 Node 内置 GIF 解码器提取首帧 PNG，避免透传原生 image/gif 或直接拒发。
    if (info.format === 'gif') {
        const firstFrame = decodeGifFirstFrameToPng(buf, {
            maxLongEdge: Math.min(maxLongEdge, maxBytes <= 96 * 1024 ? 360 : 720),
            maxBytes,
        });
        if (firstFrame && firstFrame.buffer.length <= maxBytes) {
            return {
                ok: true,
                buffer: firstFrame.buffer,
                mimeType: 'image/png',
                mediaType: 'animated_gif_still',
                note: `${animationGuide}仅有首帧 PNG ${firstFrame.width}×${firstFrame.height}，请勿猜测后续动作。`,
            };
        }
    }
    if (bytes <= maxBytes && info.format !== 'gif') {
        return {
            ok: true,
            buffer: buf,
            mimeType: mimeType || `image/${info.format}`,
            mediaType: 'animated_gif_source',
            note: `${animationGuide}按原图提供`,
        };
    }
    return {
        ok: false,
        error: `动图 ${(bytes / 1024 / 1024).toFixed(2)}MB 无法压缩（${run.ok ? '输出仍超限' : run.error}）`,
    };
}
async function renderStatic(job) {
    const { info, targetSlice, maxLongEdge, maxBytes, dir, inFile, ffmpeg, opts, errFile, bytes, formatLongNote, longMeta, } = job; // action === 'shrink' 或 gif-static 兜底：静态图（或超长图单段切片）降采样 + 重编码，最多试五轮。
    const baseOutExt = info.format === 'gif' ? '.png' : pickOutputExt(info);
    const srcW = targetSlice ? targetSlice.cropW : info.width;
    const srcH = targetSlice ? targetSlice.cropH : info.height;
    const cropFilterPrefix = targetSlice
        ? `crop=${targetSlice.cropW}:${targetSlice.cropH}:${targetSlice.cropX}:${targetSlice.cropY},`
        : '';
    let edge = maxLongEdge;
    let lastError = '';
    const isTightMultiBudget = maxBytes <= 48 * 1024;
    const minEdgeFloor = isTightMultiBudget ? 160 : maxBytes <= 96 * 1024 ? 192 : 320;
    const maxAttempts = isTightMultiBudget ? 5 : 4;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const forceTightJpeg = baseOutExt === '.png' &&
            info.format !== 'gif' &&
            (maxBytes <= 96 * 1024 || Boolean(targetSlice)) &&
            attempt >= 1;
        const outExt = forceTightJpeg ? '.jpg' : baseOutExt;
        const scale = Math.min(1, edge / Math.max(srcW, srcH));
        const width = Math.max(2, Math.round(srcW * scale) & ~1);
        const height = Math.max(2, Math.round(srcH * scale) & ~1);
        const outFile = path.join(dir, `out-${attempt}${outExt}`);
        const qStep = Boolean(targetSlice) && baseOutExt === '.png' && attempt >= 1 ? attempt - 1 : attempt;
        const jpegQ = String((isTightMultiBudget ? 5 : 3) + qStep * 3);
        const args = forceTightJpeg
            ? [
                '-v',
                'error',
                '-y',
                '-i',
                inFile,
                '-filter_complex',
                `color=white:s=${width}x${height}:d=1[bg];[0:v]${cropFilterPrefix}scale=${width}:${height}:flags=lanczos[fg];[bg][fg]overlay=format=auto,format=yuv420p[out]`,
                '-map',
                '[out]',
                '-frames:v',
                '1',
                '-q:v',
                String((isTightMultiBudget ? 6 : 5) + qStep * 3),
                outFile,
            ]
            : [
                '-v',
                'error',
                '-y',
                '-i',
                inFile,
                '-vf',
                `${cropFilterPrefix}scale=${width}:${height}:flags=lanczos`,
                ...(outExt === '.jpg' ? ['-q:v', jpegQ] : []),
                outFile,
            ];
        const run = await runFfmpeg(ffmpeg, args, { timeoutMs: opts.timeoutMs, errFile });
        if (!run.ok) {
            lastError = run.error;
            break;
        }
        const out = readIfExists(outFile);
        if (out && out.length <= maxBytes) {
            const baseNote = `原图 ${info.width}×${info.height} ${(bytes / 1024).toFixed(0)}KB → ${width}×${height} ${(out.length / 1024).toFixed(0)}KB`;
            return {
                ok: true,
                buffer: out,
                mimeType: outExt === '.jpg' ? 'image/jpeg' : 'image/png',
                note: formatLongNote(baseNote, width, height, out.length),
                ...longMeta,
            };
        }
        lastError = '压缩后仍超限';
        // 超长图切片首轮满分辨率 (1152px) 超出字节上限时，第 2 轮先保持原 1152px 满分辨率步进 JPEG 质量，不提前损失横向文字像素
        if (!(Boolean(targetSlice) && attempt === 0)) {
            edge = Math.max(minEdgeFloor, Math.round(edge * (targetSlice ? 0.85 : 0.68)));
        }
    }
    return renderFallback(job, minEdgeFloor, lastError, isTightMultiBudget);
}
async function renderFallback(job, minEdgeFloor, lastError, isTightMultiBudget) {
    const { info, buf, maxBytes, longMeta, targetSlice, maxLongEdge, bytes, formatLongNote, opts, dir, inFile, mimeType, } = job; // 压不动或无 ffmpeg：GIF 走内置首帧解码；PNG 走内置纯 Node 区域裁剪+降采样；macOS JPEG/WebP 走系统原生 sips 兜底。
    if (info.format === 'gif') {
        const fallbackPng = decodeGifFirstFrameToPng(buf, { maxLongEdge: minEdgeFloor, maxBytes });
        if (fallbackPng && fallbackPng.buffer.length <= maxBytes) {
            return {
                ok: true,
                buffer: fallbackPng.buffer,
                mimeType: 'image/png',
                note: `GIF 转码未生效：${(lastError || '缺少 ffmpeg').replace(/[()（）]/g, ' ')}，已由内置解码器提取首帧 PNG ${fallbackPng.width}×${fallbackPng.height}`,
                ...longMeta,
            };
        }
        return {
            ok: false,
            error: `GIF 动图无法转换为 PNG（${lastError || '内置解码器不支持该 GIF 结构，建议安装 ffmpeg'}）`,
        };
    }
    if (info.format === 'png') {
        const pureEdgeCap = targetSlice ? Math.min(maxLongEdge, 1152) : Math.min(maxLongEdge, 640);
        const purePng = shrinkPngInPureNode(buf, {
            maxLongEdge: pureEdgeCap,
            maxBytes,
            cropRect: targetSlice,
        });
        if (purePng && purePng.buffer.length <= maxBytes) {
            const baseNote = `原图 ${info.width}×${info.height} ${(bytes / 1024).toFixed(0)}KB → ${purePng.width}×${purePng.height} ${(purePng.buffer.length / 1024).toFixed(0)}KB`;
            return {
                ok: true,
                buffer: purePng.buffer,
                mimeType: 'image/png',
                note: formatLongNote(baseNote, purePng.width, purePng.height, purePng.buffer.length),
                ...longMeta,
            };
        }
    }
    if (!opts.ffmpegPath && process.platform === 'darwin' && await fs.promises.access('/usr/bin/sips').then(() => true, () => false)) {
        let sipsEdge = Math.min(maxLongEdge, isTightMultiBudget ? 560 : 800);
        for (let sAttempt = 0; sAttempt < 4; sAttempt += 1) {
            const sipsOut = path.join(dir, `sips-${sAttempt}.jpg`);
            const sipsQ = String(Math.max(25, (isTightMultiBudget ? 58 : 72) - sAttempt * 12));
            const sRun = await runFfmpeg('/usr/bin/sips', [
                '-Z',
                String(sipsEdge),
                '-s',
                'format',
                'jpeg',
                '-s',
                'formatOptions',
                sipsQ,
                inFile,
                '--out',
                sipsOut,
            ], { timeoutMs: opts.timeoutMs });
            if (!sRun.ok)
                break;
            const sOut = readIfExists(sipsOut);
            if (sOut && sOut.length <= maxBytes) {
                const sInfo = sniffImage(sOut);
                const sw = sInfo?.width || sipsEdge;
                const sh = sInfo?.height || sipsEdge;
                const baseNote = `原图 ${info.width}×${info.height} ${(bytes / 1024).toFixed(0)}KB → ${sw}×${sh} ${(sOut.length / 1024).toFixed(0)}KB`;
                return {
                    ok: true,
                    buffer: sOut,
                    mimeType: 'image/jpeg',
                    note: targetSlice
                        ? `${baseNote}；⚠️ 当前缺少 ffmpeg 无法精确竖切分段，建议安装 ffmpeg 获得高清分段效果`
                        : formatLongNote(baseNote, sw, sh, sOut.length),
                    ...longMeta,
                };
            }
            sipsEdge = Math.max(minEdgeFloor, Math.round(sipsEdge * 0.68));
        }
    }
    const sha8 = createHash('sha256').update(buf).digest('hex').slice(0, 8);
    if (bytes <= maxBytes)
        return { ok: true, buffer: buf, mimeType, note: `压缩失败（${lastError}），按原图提供#${sha8}` };
    return {
        ok: false,
        error: `${(bytes / 1024 / 1024).toFixed(2)}MB 压不到 ${(maxBytes / 1024).toFixed(0)}KB 以内（${lastError}）`,
    };
}
// ── 主入口 ──────────────────────────────────────────────────────────────
/**
 * 把一张图整理成「可以安全交给 DSH / 模型」的形态。
 *
 * @param buf       原始字节
 * @param mimeType  调用方已知的 MIME（可能与实际不符，以字节探测为准）
 * @param opts      { maxModelBytes, maxLongEdge, gifFrames, gifTile, enabled, ffmpegPath, tmpDir, label, timeoutMs }
 * @returns {Promise<{ok:boolean, buffer?:Buffer, mimeType?:string, note?:string, error?:string, skipped?:boolean}>}
 *   ok=false 只在「超大且压不动」时出现；调用方应把它变成一句可读的失败原因，而不是发空图。
 */
export async function normalizeImageForModel(buf, mimeType, opts = {}) {
    const image = inspectModelImage(buf, mimeType, opts);
    if (image.ok !== undefined)
        return image;
    const { info, bytes, targetSlice, longMeta, formatLongNote } = image;
    let plan = planNormalization(info, bytes, opts);
    if (!plan && targetSlice) {
        plan = {
            action: 'shrink',
            maxBytes: clampInt(opts.maxModelBytes, 16 * 1024, HARD_MAX_MODEL_BYTES, MEDIA_DEFAULTS.maxModelBytes),
            maxLongEdge: clampInt(opts.maxLongEdge, 192, 2048, MEDIA_DEFAULTS.maxLongEdge),
            bytes,
            longEdge: Math.max(targetSlice.cropW, targetSlice.cropH),
        };
    }
    if (!plan) {
        // 原样放行：这是绝大多数情况（小图），零额外延迟。
        return {
            ok: true,
            buffer: buf,
            mimeType: mimeType || (info ? `image/${info.format === 'jpeg' ? 'jpeg' : info.format}` : 'image/jpeg'),
            note: formatLongNote(''),
            ...longMeta,
        };
    }
    if (plan.action === 'reject') {
        return { ok: false, error: plan.reason, skipped: true, ...longMeta };
    }
    if (!info)
        return { ok: false, error: 'Unknown image format' };
    const maxBytes = plan.maxBytes;
    const maxLongEdge = plan.maxLongEdge;
    // 单帧静态 GIF：优先走纯内存零依赖首帧 PNG 转换（零子进程开销，彻底避免向模型原样透传 image/gif）
    if (plan.action === 'gif-static') {
        const decoded = decodeGifFirstFrameToPng(buf, { maxLongEdge, maxBytes });
        if (decoded && decoded.buffer.length <= maxBytes) {
            return {
                ok: true,
                buffer: decoded.buffer,
                mimeType: 'image/png',
                note: '',
            };
        }
    }
    const ffmpeg = resolveFfmpeg({ ffmpegPath: opts.ffmpegPath ?? null });
    const dir = makeTempWorkspace(opts.tmpDir);
    try {
        const errFile = path.join(dir, 'ffmpeg-err.log');
        const inExt = info.format === 'jpeg' ? '.jpg' : `.${info.format}`;
        const inFile = path.join(dir, `in${inExt}`);
        await fs.promises.writeFile(inFile, buf);
        const job = { ...image, info, maxBytes, maxLongEdge, ffmpeg, dir, inFile, errFile };
        return await (plan.action === 'animate' ? renderAnimation(job) : renderStatic(job));
    }
    finally {
        await cleanupWorkspaceAsync(dir);
    }
}
function stickerGifTiers(limit) {
    const tiers = [720, 480, 360].filter(edge => limit > edge)
        .map(edge => ({ edge: Math.min(limit, edge === 720 ? 3840 : edge === 480 ? 720 : 480), fps: 14, colors: 128 }));
    return tiers.concat([
        { edge: Math.min(limit, 360), fps: 12, colors: 128 },
        { edge: Math.min(limit, 280), fps: 10, colors: 96 },
        { edge: Math.min(limit, 220), fps: 8, colors: 64 },
    ]);
}
function stickerBytes(animated, opts) {
    const base = clampInt(opts.maxBytes, 65536, 6 * 1024 * 1024, 900 * 1024);
    return animated && Number(opts.gifMaxBytes) > 0 ? clampInt(opts.gifMaxBytes, 65536, 10 * 1024 * 1024, base) : base;
}
async function compressAnimatedSticker({ gifMaxEdge, dir, ffmpeg, inFile, opts, maxBytes, bytes, buf, mimeFromFmt, extFromFmt, }) {
    const tiers = stickerGifTiers(gifMaxEdge);
    let smallestBuf = null;
    let lastError = '';
    for (let i = 0; i < tiers.length; i += 1) {
        const tier = tiers[i];
        if (!tier)
            continue;
        const outFile = path.join(dir, `out-${i}.gif`);
        const vf = `fps=${tier.fps},scale='min(${tier.edge},iw)':'min(${tier.edge},ih)':force_original_aspect_ratio=decrease:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=${tier.colors}:reserve_transparent=1[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5`;
        const run = await runFfmpeg(ffmpeg, ['-v', 'error', '-y', '-i', inFile, '-vf', vf, outFile], {
            timeoutMs: opts.timeoutMs,
        });
        if (!run.ok) {
            lastError = run.error;
            continue;
        }
        const out = readIfExists(outFile);
        if (!out) {
            lastError = '输出为空';
            continue;
        }
        if (!smallestBuf || out.length < smallestBuf.length)
            smallestBuf = out;
        if (out.length <= maxBytes) {
            return {
                ok: true,
                buffer: out,
                mimeType: 'image/gif',
                ext: '.gif',
                compressed: true,
                originalBytes: bytes,
                finalBytes: out.length,
                note: `动图已压缩 ${(bytes / 1024).toFixed(0)}KB → ${(out.length / 1024).toFixed(0)}KB（${tier.edge}px / ${tier.fps}fps）`,
            };
        }
    }
    if (smallestBuf && smallestBuf.length < bytes && smallestBuf.length <= Math.max(maxBytes, 4.5 * 1024 * 1024)) {
        return {
            ok: true,
            buffer: smallestBuf,
            mimeType: 'image/gif',
            ext: '.gif',
            compressed: true,
            originalBytes: bytes,
            finalBytes: smallestBuf.length,
            note: `动图已尽最大压缩 ${(bytes / 1024).toFixed(0)}KB → ${(smallestBuf.length / 1024).toFixed(0)}KB（将存入本地库）`,
        };
    }
    if (bytes <= Math.max(maxBytes, 5 * 1024 * 1024)) {
        return {
            ok: true,
            buffer: buf,
            mimeType: mimeFromFmt,
            ext: extFromFmt,
            compressed: false,
            originalBytes: bytes,
            finalBytes: bytes,
            note: `未压缩，按原图保留（${lastError || 'ffmpeg 不可用'}）`,
        };
    }
    return {
        ok: false,
        error: `动图 ${(bytes / 1024 / 1024).toFixed(2)}MB 压缩失败（${lastError || '仍超过上限'}）`,
    };
}
/**
 * 专门把图片或动态 GIF 压缩到适合 QQ 表情/本地表情库的大小（保持动画，不拼静图）。
 *
 * @param buf 原始图片字节
 * @param opts { maxBytes = 900 * 1024, maxEdge = 512, gifMaxEdge = 360, force = false, ffmpegPath = null, tmpDir = null, timeoutMs = 25000 }
 */
export async function compressImageForSticker(buf, opts = {}) {
    const bytes = Buffer.isBuffer(buf) ? buf.length : 0;
    if (!bytes)
        return { ok: false, error: '图片字节为空' };
    const info = sniffImage(buf);
    if (!info)
        return { ok: false, error: '不支持的图片格式（仅支持 PNG/JPEG/GIF/WebP）' };
    const maxBytes = stickerBytes(info.animated, opts);
    const maxEdge = clampInt(opts.maxEdge, 128, 7680, 512);
    const gifMaxEdge = clampInt(opts.gifMaxEdge, 128, 3840, 360);
    const force = Boolean(opts.force);
    const extFromFmt = info.format === 'jpeg' ? '.jpg' : `.${info.format}`;
    const mimeFromFmt = info.format === 'jpeg' ? 'image/jpeg' : `image/${info.format}`;
    const longEdge = Math.max(info.width, info.height);
    const edgeLimit = info.animated ? Math.min(3840, Math.round(gifMaxEdge * 1.5)) : Math.min(7680, Math.round(maxEdge * 1.5));
    if (!force && bytes <= maxBytes && longEdge <= edgeLimit) {
        return {
            ok: true,
            buffer: buf,
            mimeType: mimeFromFmt,
            ext: extFromFmt,
            compressed: false,
            originalBytes: bytes,
            finalBytes: bytes,
            note: '',
        };
    }
    const ffmpeg = resolveFfmpeg({ ffmpegPath: opts.ffmpegPath ?? null });
    const dir = makeTempWorkspace(opts.tmpDir);
    try {
        const inFile = path.join(dir, `in${extFromFmt}`);
        await fs.promises.writeFile(inFile, buf);
        if (info.animated) {
            return await compressAnimatedSticker({
                gifMaxEdge,
                dir,
                ffmpeg,
                inFile,
                opts,
                maxBytes,
                bytes,
                buf,
                mimeFromFmt,
                extFromFmt,
            });
        }
        // 静态图按是否透明选用 PNG 或 JPEG，最多三轮阶梯缩放
        const outExt = pickOutputExt(info);
        const outMime = outExt === '.jpg' ? 'image/jpeg' : 'image/png';
        let edge = Math.min(maxEdge, longEdge);
        let smallestBuf = null;
        let smallestDim = '';
        let lastError = '';
        for (let attempt = 0; attempt < 4; attempt += 1) {
            const scale = Math.min(1, edge / Math.max(info.width, info.height));
            const width = Math.max(2, Math.round(info.width * scale) & ~1);
            const height = Math.max(2, Math.round(info.height * scale) & ~1);
            const outFile = path.join(dir, `out-${attempt}${outExt}`);
            const args = ['-v', 'error', '-y', '-i', inFile, '-vf', `scale=${width}:${height}:flags=lanczos`];
            if (outExt === '.jpg')
                args.push('-q:v', String(4 + attempt * 3));
            args.push(outFile);
            const run = await runFfmpeg(ffmpeg, args, { timeoutMs: opts.timeoutMs });
            if (!run.ok) {
                lastError = run.error;
            }
            else {
                const out = readIfExists(outFile);
                if (out) {
                    if (!smallestBuf || out.length < smallestBuf.length) {
                        smallestBuf = out;
                        smallestDim = `${width}×${height}`;
                    }
                    if (out.length <= maxBytes) {
                        return {
                            ok: true,
                            buffer: out,
                            mimeType: outMime,
                            ext: outExt,
                            compressed: true,
                            originalBytes: bytes,
                            finalBytes: out.length,
                            note: `已压缩 ${info.width}×${info.height} ${(bytes / 1024).toFixed(0)}KB → ${width}×${height} ${(out.length / 1024).toFixed(0)}KB`,
                        };
                    }
                }
                lastError = '压缩后仍超限';
            }
            edge = Math.max(128, Math.round(edge * 0.72));
        }
        if (smallestBuf && smallestBuf.length < bytes && smallestBuf.length <= Math.max(maxBytes, 4.5 * 1024 * 1024)) {
            return {
                ok: true,
                buffer: smallestBuf,
                mimeType: outMime,
                ext: outExt,
                compressed: true,
                originalBytes: bytes,
                finalBytes: smallestBuf.length,
                note: `已尽量压缩至 ${smallestDim} ${(smallestBuf.length / 1024).toFixed(0)}KB（将存入本地库）`,
            };
        }
        if (bytes <= Math.max(maxBytes, 5 * 1024 * 1024)) {
            return {
                ok: true,
                buffer: buf,
                mimeType: mimeFromFmt,
                ext: extFromFmt,
                compressed: false,
                originalBytes: bytes,
                finalBytes: bytes,
                note: `未压缩，按原图保留（${lastError || 'ffmpeg 不可用'}）`,
            };
        }
        return {
            ok: false,
            error: `图片 ${(bytes / 1024 / 1024).toFixed(2)}MB 压缩失败（${lastError || '仍超过上限'}）`,
        };
    }
    finally {
        await cleanupWorkspaceAsync(dir);
    }
}
/** 供日志/提示用的一句话摘要（不含 base64）。 */
export function describeImage(buf) {
    const info = sniffImage(buf);
    if (!info)
        return `未知格式 ${buf?.length ?? 0}B`;
    const parts = [`${info.format} ${info.width}×${info.height}`, `${(buf.length / 1024).toFixed(0)}KB`];
    if (info.animated)
        parts.push(`动图 ${info.frames} 帧${info.durationMs ? `/${(info.durationMs / 1000).toFixed(1)}s` : ''}`);
    return parts.join(' ');
}
