import { fallbackChannel } from './runtime-error-telemetry.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compositeScenePkgEntries, decodePngToRgba, decodeJpegToRgba } from './wallpaper/scene-compositor.js';
import { WALLPAPER_MODES, WALLPAPER_KINDS, IMAGE_EXT_MIMES, VIDEO_EXT_MIMES, WEB_ASSET_MIMES, DEFAULT_WALLPAPER_PREFS, normalizeWallpaperPrefs, parseLenientJson, resolveFencedPath, validateCustomWallpaperFolder, discoverPrismStatus, parseLibraryFoldersVdf, discoverSteamWallpaperDirs, } from './v5/wallpaper-sources.js';
import { inspectWeProjectDir, scanCustomFolderItems } from './v5/wallpaper-projects.js';
import { parsePkgArchive, lz4DecompressBlock, estimatePngOpaqueRatio, encodeRgbaToPng, decodeTexBuffer, } from './v5/wallpaper-texture-codec.js';
import { buildWebWallpaperShimHtml, injectWebWallpaperShimIntoHtml, bundleWebWallpaperHtml, } from './v5/wallpaper-web-shim.js';
import { createScanner } from './v5/wallpaper-projects.js';
/**
 * 纯 Node 零依赖 Wallpaper Engine (431960) & agy-wallpaper-prism 联动壁纸引擎 (src/wallpaper-engine.js)
 *
 * 兼容协议与能力说明（参考 MIT 开源项目 azwosile/agy-wallpaper-prism 的跨平台目录与二进制格式约定独立实现）：
 * 1. 自动探测本机 agy-wallpaper-prism 插件数据目录、存活状态与当前激活壁纸，支持一键跟随同步与内嵌宿主透明透出；
 * 2. 原生解析 Valve libraryfolders.vdf（v1 / v2）并扫描 Steam Wallpaper Engine 创意工坊 (431960)、默认工程与用户自定义目录；
 * 3. 全格式支持：image（静态/动图）、video（MP4/WebM 等）、slideshow（多图自然排序轮播）、
 *    scene（纯 Node 解包 PKGV 容器 + LZ4 + TEXB0001..0004 内嵌图与 RGBA8888/DXT1/DXT3/DXT5 转 PNG，自动过滤半透明遮罩层）、
 *    web（目录围栏沙盒化单文件 HTML 打包 + Wallpaper Engine 属性与音频频谱兼容 Shim）。
 */
export { compositeScenePkgEntries, decodePngToRgba, decodeJpegToRgba };
export { WALLPAPER_MODES, WALLPAPER_KINDS, IMAGE_EXT_MIMES, VIDEO_EXT_MIMES, WEB_ASSET_MIMES, DEFAULT_WALLPAPER_PREFS, normalizeWallpaperPrefs, parseLenientJson, resolveFencedPath, validateCustomWallpaperFolder, discoverPrismStatus, parseLibraryFoldersVdf, discoverSteamWallpaperDirs, inspectWeProjectDir, scanCustomFolderItems, parsePkgArchive, lz4DecompressBlock, estimatePngOpaqueRatio, encodeRgbaToPng, decodeTexBuffer, buildWebWallpaperShimHtml, injectWebWallpaperShimIntoHtml, bundleWebWallpaperHtml, };
const MASK_OR_HELPER_TOKENS = [
    '/masks/',
    '_mask',
    'mask',
    'flow',
    'wave',
    'noise',
    'lut',
    'distort',
    'warp',
    'vortex',
    'glow',
    'neon',
    'strip',
    'bulb',
    'led',
    'combined',
    'isometric',
    'lens',
    'flare',
    'prism',
    'diffract',
    'black',
    'overlay',
    'waterripple',
    'waterflow',
    'phase',
    'normal',
    'foliagesway',
    'cursorripple',
    'particle',
];
const SCENE_COMPOSITE_MASK_TOKENS = [
    '/masks/',
    'effects/',
    '_mask.tex',
    'models/util/',
    'materials/util/',
    '/util/',
    'flowmap',
    'waterripple',
    'waterflow',
    'cursorripple',
    'foliagesway',
    'opacitymask',
    'blendmask',
];
function isLikelyMaskOrHelperPath(entryPath) {
    const lower = String(entryPath || '').toLowerCase();
    return MASK_OR_HELPER_TOKENS.some((tok) => lower.includes(tok));
}
function isSceneCompositeMaskPath(entryPath) {
    const lower = String(entryPath || '').toLowerCase();
    return SCENE_COMPOSITE_MASK_TOKENS.some((tok) => lower.includes(tok));
}
function resolveSceneObjectVisible(raw, wireProps) {
    if (raw === false)
        return false;
    if (raw === true || raw === undefined || raw === null)
        return true;
    if (typeof raw === 'object') {
        if ('user' in raw &&
            typeof raw.user === 'string' &&
            wireProps &&
            Object.prototype.hasOwnProperty.call(wireProps, raw.user)) {
            const userVal = wireProps[raw.user];
            if (typeof userVal === 'boolean')
                return userVal;
            if (typeof userVal === 'number')
                return userVal !== 0;
            if (typeof userVal === 'string') {
                const lv = userVal.trim().toLowerCase();
                if (lv === 'false' || lv === '0')
                    return false;
                if (lv === 'true' || lv === '1')
                    return true;
            }
        }
        if ('value' in raw)
            return resolveSceneObjectVisible(raw.value, wireProps);
    }
    return true;
}
function normalizePkgRelPath(p) {
    return String(p || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .toLowerCase();
}
/**
 * 解析 scene.pkg 中的 scene.json 与 materials/*.json，提取每个纹理的图层顺序与可见性元数据（Issue #55 Bug B）。
 */
function buildSceneTextureHints(entries, wireProps = null) {
    const hints = {
        orderByTex: new Map(),
        hiddenTex: new Set(),
        hasSolidBaseLayer: false,
        visibleImageLayerCount: 0,
    };
    try {
        const entryMap = new Map();
        for (const ent of entries) {
            entryMap.set(normalizePkgRelPath(ent.path), ent);
        }
        const sceneEnt = entryMap.get('scene.json');
        if (!sceneEnt)
            return hints;
        const sceneJson = JSON.parse(sceneEnt.slice().toString('utf8'));
        const objects = Array.isArray(sceneJson?.objects) ? sceneJson.objects : [];
        let layerRank = 0;
        for (const obj of objects) {
            if (!obj || typeof obj !== 'object')
                continue;
            const isVisible = resolveSceneObjectVisible(obj.visible, wireProps);
            const imgModelRef = typeof obj.image === 'string' ? normalizePkgRelPath(obj.image) : '';
            if (!imgModelRef)
                continue;
            if (imgModelRef.includes('solidlayer')) {
                if (isVisible && layerRank === 0)
                    hints.hasSolidBaseLayer = true;
                layerRank += 1;
                continue;
            }
            const modelEnt = entryMap.get(imgModelRef);
            if (!modelEnt) {
                layerRank += 1;
                continue;
            }
            let modelJson = null;
            try {
                modelJson = JSON.parse(modelEnt.slice().toString('utf8'));
            }
            catch (cause) {
                fallbackChannel.publish('wallpaper-engine:lookup:buildSceneTextureHints.parse', cause);
            }
            const matRef = typeof modelJson?.material === 'string' ? normalizePkgRelPath(modelJson.material) : '';
            const matEnt = matRef ? entryMap.get(matRef) : null;
            if (!matEnt) {
                layerRank += 1;
                continue;
            }
            let matJson = null;
            try {
                matJson = JSON.parse(matEnt.slice().toString('utf8'));
            }
            catch (cause) {
                fallbackChannel.publish('wallpaper-engine:lookup:buildSceneTextureHints.parse', cause);
            }
            const passes = Array.isArray(matJson?.passes) ? matJson.passes : [];
            const texRefs = [];
            for (const pass of passes) {
                if (Array.isArray(pass?.textures)) {
                    for (const t of pass.textures) {
                        if (typeof t === 'string' && t.trim())
                            texRefs.push(t.trim());
                    }
                }
            }
            if (isVisible && texRefs.length > 0)
                hints.visibleImageLayerCount += 1;
            for (const rawTex of texRefs) {
                const clean = normalizePkgRelPath(rawTex).replace(/\.tex$/i, '');
                const candidates = [`materials/${clean}.tex`, `${clean}.tex`];
                for (const c of candidates) {
                    if (!isVisible) {
                        hints.hiddenTex.add(c);
                    }
                    else if (!hints.orderByTex.has(c)) {
                        hints.orderByTex.set(c, layerRank);
                    }
                }
            }
            layerRank += 1;
        }
    }
    catch (cause) {
        fallbackChannel.publish('wallpaper-engine:lookup:buildSceneTextureHints.parse', cause);
    }
    return hints;
}
const sceneResolutionMemo = new Map();
const SCENE_MEMO_MAX_ENTRIES = 128;
function rememberSceneResolution(memoKey, result) {
    if (!memoKey)
        return result;
    if (sceneResolutionMemo.has(memoKey))
        sceneResolutionMemo.delete(memoKey);
    sceneResolutionMemo.set(memoKey, result);
    while (sceneResolutionMemo.size > SCENE_MEMO_MAX_ENTRIES) {
        const oldest = sceneResolutionMemo.keys().next().value;
        if (oldest === undefined)
            break;
        sceneResolutionMemo.delete(oldest);
    }
    return result;
}
export function pruneWallpaperCacheDir(cacheDir, { keepPath = '', maxFiles = 24, maxTotalBytes = 256 * 1024 * 1024 } = {}) {
    if (!cacheDir || !fs.existsSync(cacheDir))
        return { removed: 0, remaining: 0, totalBytes: 0 };
    const keepResolved = keepPath ? path.resolve(keepPath) : '';
    let entries = [];
    try {
        for (const name of fs.readdirSync(cacheDir)) {
            if (!name.startsWith('scene_'))
                continue;
            const full = path.join(cacheDir, name);
            try {
                const st = fs.statSync(full);
                if (!st.isFile())
                    continue;
                entries.push({ full: path.resolve(full), size: st.size, mtimeMs: st.mtimeMs });
            }
            catch (cause) {
                fallbackChannel.publish('wallpaper-engine:lookup:pruneWallpaperCacheDir.statSync', cause);
            }
        }
    }
    catch {
        return { removed: 0, remaining: 0, totalBytes: 0 };
    }
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
    let totalBytes = entries.reduce((sum, e) => sum + e.size, 0);
    let removed = 0;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
        const remaining = entries.length - removed;
        if (remaining <= maxFiles && totalBytes <= maxTotalBytes)
            break;
        const ent = entries[i];
        if (keepResolved && ent.full === keepResolved)
            continue;
        try {
            fs.unlinkSync(ent.full);
            totalBytes = Math.max(0, totalBytes - ent.size);
            removed += 1;
        }
        catch (cause) {
            fallbackChannel.publish('wallpaper-engine:cleanup:pruneWallpaperCacheDir.unlinkSync', cause);
        }
    }
    return { removed, remaining: entries.length - removed, totalBytes };
}
function resolveTextureMedia(entries, item, hasPreview, previewAbs, skipRawTexFor3d, writeAndCache) {
    const sceneHints = skipRawTexFor3d ? null : buildSceneTextureHints(entries, item.wireProps || null);
    // 2. 扫描 .tex 纹理：结合真实不透明占比、scene.json 底层顺序与压缩体积（信息熵）综合选出主背景
    let bestOpaque = null;
    let bestTransparentFallback = null;
    if (sceneHints) {
        for (const ent of entries) {
            const relLower = normalizePkgRelPath(ent.path);
            if (!relLower.endsWith('.tex'))
                continue;
            if (isLikelyMaskOrHelperPath(relLower))
                continue;
            if (sceneHints.hiddenTex.has(relLower) && !sceneHints.orderByTex.has(relLower))
                continue;
            let decoded;
            try {
                decoded = decodeTexBuffer(ent.slice());
            }
            catch {
                continue;
            }
            if (decoded.kind === 'video') {
                return writeAndCache('.mp4', decoded.buffer, 'video/mp4', 'video');
            }
            const w = decoded.width || 256;
            const h = decoded.height || 256;
            const aspect = Math.max(w / Math.max(1, h), h / Math.max(1, w));
            const baseScore = w * h * (w >= 512 || h >= 512 ? 2 : 1) * (aspect > 4 ? 0.25 : 1);
            // prettier-ignore
            const payloadBytes = decoded.kind === 'encoded' ? (decoded.buffer?.length || 0) : (ent.length || 0);
            const layerRank = sceneHints.orderByTex.get(relLower) ?? 9999;
            if (decoded.opaqueRatio < 0.25) {
                if (!bestTransparentFallback || baseScore > bestTransparentFallback.score) {
                    bestTransparentFallback = { decoded, score: baseScore, payloadBytes, layerRank };
                }
                continue;
            }
            const opacityMult = decoded.opaqueRatio >= 0.9
                ? 1.0
                : decoded.opaqueRatio >= 0.72
                    ? 0.55
                    : decoded.opaqueRatio >= 0.5
                        ? 0.22
                        : 0.06;
            // 底层优先加权（scene.json 中越靠前的背景图层权重略高）
            const layerMult = layerRank === 0 ? 1.18 : layerRank <= 2 ? 1.08 : 1.0;
            // 信息量/体积微权（在同分辨率同不透明度平局时，数 MB 真背景稳定胜过几十 KB 局部遮挡层）
            const bytesBonus = 1 + Math.min(0.28, Math.log10(Math.max(1, payloadBytes / 1024)) * 0.08);
            const score = baseScore * opacityMult * layerMult * bytesBonus;
            if (!bestOpaque) {
                bestOpaque = { decoded, score, payloadBytes, layerRank };
            }
            else {
                const relDiff = Math.abs(score - bestOpaque.score) / Math.max(1, bestOpaque.score);
                const isBetter = score > bestOpaque.score * 1.005 ||
                    (relDiff <= 0.005 &&
                        (layerRank < bestOpaque.layerRank ||
                            (layerRank === bestOpaque.layerRank && payloadBytes > bestOpaque.payloadBytes)));
                if (isBetter) {
                    bestOpaque = { decoded, score, payloadBytes, layerRank };
                }
            }
        }
    }
    // 若 scene.json 为纯色底 + 多部件拆分场景且没有任何一张高不透明主底图，优先回退到完整成品预览图避免只显示碎片
    const shouldPreferPreview = Boolean(!skipRawTexFor3d &&
        hasPreview &&
        bestOpaque &&
        bestOpaque.decoded.opaqueRatio < 0.72 &&
        sceneHints &&
        (sceneHints.hasSolidBaseLayer || sceneHints.visibleImageLayerCount >= 3));
    const chosen = skipRawTexFor3d || shouldPreferPreview
        ? null
        : bestOpaque || (!previewAbs ? bestTransparentFallback : null);
    if (chosen) {
        const buf = chosen.decoded.kind === 'rgba' ? chosen.decoded.materialize() : chosen.decoded.buffer;
        return writeAndCache(chosen.decoded.ext, buf, chosen.decoded.mime, 'image');
    }
    return undefined;
}
export function resolveScenePrimaryMedia(item, cacheDir) {
    if (!item || !item._fs)
        return null;
    const { projectDir, primaryAbs, previewAbs, scenePkgAbs } = item._fs;
    if (primaryAbs && fs.existsSync(primaryAbs)) {
        const ext = path.extname(primaryAbs).toLowerCase();
        if (VIDEO_EXT_MIMES[ext])
            return { filePath: primaryAbs, mime: VIDEO_EXT_MIMES[ext], mediaKind: 'video' };
        if (IMAGE_EXT_MIMES[ext])
            return { filePath: primaryAbs, mime: IMAGE_EXT_MIMES[ext], mediaKind: 'image' };
    }
    let memoKey = '';
    if (scenePkgAbs && fs.existsSync(scenePkgAbs) && cacheDir) {
        fs.mkdirSync(cacheDir, { recursive: true });
        let pkgStat;
        try {
            pkgStat = fs.statSync(scenePkgAbs);
        }
        catch {
            pkgStat = null;
        }
        if (pkgStat && pkgStat.size <= 384 * 1024 * 1024) {
            let prevStat = null;
            if (previewAbs && fs.existsSync(previewAbs)) {
                try {
                    prevStat = fs.statSync(previewAbs);
                }
                catch {
                    prevStat = null;
                }
            }
            // v5 缓存键：支持内嵌 JPEG .tex 多层合成、RG88/R8 纹理、图层旋转/对齐/父子层级与精准遮罩过滤，自动淘汰旧 v4 缺层缓存
            const cacheKey = crypto
                .createHash('sha1')
                .update(`v5:${scenePkgAbs}:${pkgStat.size}:${pkgStat.mtimeMs}`)
                .digest('hex')
                .slice(0, 16);
            memoKey = `v5:${cacheDir}:${cacheKey}:${previewAbs || ''}:${prevStat?.mtimeMs || 0}`;
            if (sceneResolutionMemo.has(memoKey)) {
                const memoHit = sceneResolutionMemo.get(memoKey);
                if (!memoHit || (memoHit.filePath && fs.existsSync(memoHit.filePath))) {
                    return memoHit ?? null;
                }
                sceneResolutionMemo.delete(memoKey);
            }
            for (const [ext, mime, mediaKind] of [
                ['.mp4', 'video/mp4', 'video'],
                ['.webm', 'video/webm', 'video'],
                ['.png', 'image/png', 'image'],
                ['.jpg', 'image/jpeg', 'image'],
                ['.webp', 'image/webp', 'image'],
            ]) {
                const cached = path.join(cacheDir, `scene_${cacheKey}${ext}`);
                if (fs.existsSync(cached))
                    return rememberSceneResolution(memoKey, { filePath: cached, mime, mediaKind });
            }
            const writeAndCache = (ext, buf, mime, mediaKind) => {
                const outPath = path.join(cacheDir, `scene_${cacheKey}${ext}`);
                fs.writeFileSync(outPath, buf);
                pruneWallpaperCacheDir(cacheDir, { keepPath: outPath });
                return rememberSceneResolution(memoKey, { filePath: outPath, mime, mediaKind });
            };
            try {
                const pkgBuf = fs.readFileSync(scenePkgAbs);
                const { entries } = parsePkgArchive(pkgBuf);
                // 1. 优先检查包内直接视频文件
                for (const ent of entries) {
                    const ext = path.extname(ent.path).toLowerCase();
                    if (ext === '.mp4' || ext === '.webm') {
                        return writeAndCache(ext, ent.slice(), VIDEO_EXT_MIMES[ext], 'video');
                    }
                }
                // 1.5 多图层 Scene 画家算法 RGBA Alpha 合成（含 JPEG .tex、旋转/对齐/父子层级与 3D 场景识别）
                const hasPreview = Boolean(prevStat);
                const composited = compositeScenePkgEntries(entries, {
                    decodeTexBuffer,
                    encodeRgbaToPng,
                    isLikelyMaskOrHelperPath: isSceneCompositeMaskPath,
                    hasPreviewFallback: hasPreview,
                    wireProps: item.wireProps || null,
                });
                if (composited?.kind === 'video' && composited.buffer) {
                    return writeAndCache('.mp4', composited.buffer, 'video/mp4', 'video');
                }
                if (composited?.kind === 'composited' && composited.pngBuffer) {
                    return writeAndCache('.png', composited.pngBuffer, 'image/png', 'image');
                }
                // 3D 透视场景在存在高清 preview 时直接跳过原始 3D UV 贴图提取，直接回退完整成品预览图
                const skipRawTexFor3d = composited?.kind === 'unsupported_3d' && hasPreview;
                const textureMedia = resolveTextureMedia(entries, item, hasPreview, previewAbs, skipRawTexFor3d, writeAndCache);
                if (textureMedia !== undefined)
                    return textureMedia;
            }
            catch (cause) {
                fallbackChannel.publish('wallpaper-engine:write:resolveScenePrimaryMedia.writeAndCache', cause);
            }
        }
    }
    // 3. 回退工程目录内散落视频或高清预览图
    if (projectDir && fs.existsSync(projectDir)) {
        try {
            for (const name of fs.readdirSync(projectDir)) {
                const ext = path.extname(name).toLowerCase();
                if (VIDEO_EXT_MIMES[ext]) {
                    const fenced = resolveFencedPath(projectDir, name);
                    if (fenced)
                        return rememberSceneResolution(memoKey, {
                            filePath: fenced,
                            mime: VIDEO_EXT_MIMES[ext],
                            mediaKind: 'video',
                        });
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('wallpaper-engine:lookup:resolveScenePrimaryMedia.readdirSync', cause);
        }
    }
    if (previewAbs && fs.existsSync(previewAbs)) {
        const ext = path.extname(previewAbs).toLowerCase();
        return rememberSceneResolution(memoKey, {
            filePath: previewAbs,
            mime: IMAGE_EXT_MIMES[ext] || 'image/jpeg',
            mediaKind: 'image',
        });
    }
    return rememberSceneResolution(memoKey, null);
}
// ── 内存索引与多源聚合库管理器 ─────────────────────────────────────────────
function createMediaResolver(cacheDir) {
    function resolveMediaTarget(item, { slot = 'primary', slideIndex = 0 } = {}) {
        if (!item || !item._fs)
            return null;
        if (slot === 'preview') {
            if (item._fs.previewAbs && fs.existsSync(item._fs.previewAbs)) {
                const ext = path.extname(item._fs.previewAbs).toLowerCase();
                return {
                    filePath: item._fs.previewAbs,
                    mime: IMAGE_EXT_MIMES[ext] || 'image/jpeg',
                    mediaKind: 'image',
                };
            }
            if (item.kind === 'scene') {
                const resolved = resolveScenePrimaryMedia(item, cacheDir);
                if (resolved && resolved.mediaKind === 'image')
                    return resolved;
            }
            return null;
        }
        if (slot === 'slide' || item.kind === 'slideshow') {
            const list = item._fs.slidesAbs || [];
            if (!list.length)
                return null;
            const idx = (((Number(slideIndex) || 0) % list.length) + list.length) % list.length;
            const fp = list[idx];
            const ext = path.extname(fp).toLowerCase();
            return {
                filePath: fp,
                mime: IMAGE_EXT_MIMES[ext] || 'image/jpeg',
                mediaKind: 'image',
                slideIndex: idx,
                slideCount: list.length,
            };
        }
        if (item.kind === 'image') {
            const fp = item._fs.primaryAbs;
            if (!fp || !fs.existsSync(fp))
                return null;
            const ext = path.extname(fp).toLowerCase();
            return { filePath: fp, mime: IMAGE_EXT_MIMES[ext] || 'image/jpeg', mediaKind: 'image' };
        }
        if (item.kind === 'video') {
            const fp = item._fs.primaryAbs;
            if (!fp || !fs.existsSync(fp))
                return null;
            const ext = path.extname(fp).toLowerCase();
            return { filePath: fp, mime: VIDEO_EXT_MIMES[ext] || 'video/mp4', mediaKind: 'video' };
        }
        if (item.kind === 'scene') {
            return resolveScenePrimaryMedia(item, cacheDir);
        }
        return null;
    }
    return resolveMediaTarget;
}
export function createWallpaperCatalogManager({ stateDir, explicitSteamRoots = null, explicitPrismDataDir = '', homeDir = os.homedir(), }) {
    const cacheDir = path.join(stateDir, 'wallpaper-cache');
    const resolver = createScanner({ stateDir, explicitSteamRoots, explicitPrismDataDir, homeDir });
    const { scan, getItemById } = resolver;
    const resolveMediaTarget = createMediaResolver(cacheDir);
    function matchesPrismWallpaperId(item, rawPrismId) {
        if (!item || !rawPrismId)
            return false;
        const targetId = String(rawPrismId).trim();
        if (!targetId)
            return false;
        if (item.id === targetId)
            return true;
        const strippedWs = targetId.replace(/^(?:ws-|workshop:)/i, '');
        if (item.workshopId && item.workshopId === strippedWs)
            return true;
        if (item.id === `ws-${strippedWs}`)
            return true;
        if (item.source === 'prism') {
            const strippedUp = targetId.replace(/^(?:upload:|up-)/i, '');
            const primaryBase = item._fs?.primaryAbs ? path.basename(item._fs.primaryAbs) : '';
            const primaryStem = primaryBase ? path.basename(primaryBase, path.extname(primaryBase)) : '';
            if ((primaryBase && (primaryBase === targetId || primaryBase === strippedUp)) ||
                (primaryStem && (primaryStem === targetId || primaryStem === strippedUp))) {
                return true;
            }
        }
        return false;
    }
    function serializePublicItem(item, prismActiveId = '') {
        if (!item)
            return null;
        const isPrismActive = matchesPrismWallpaperId(item, prismActiveId);
        return {
            id: item.id,
            title: item.title,
            kind: item.kind,
            source: item.source,
            workshopId: item.workshopId || '',
            tags: item.tags || [],
            schemeColor: item.schemeColor || '#669DF6',
            fileSize: item.fileSize || 0,
            slideCount: item.slideCount || 0,
            slideIntervalSec: item.slideIntervalSec || 0,
            hasPreview: Boolean(item.hasPreview),
            updatedAt: item.updatedAt || 0,
            isPrismActive,
        };
    }
    function resolvePrismActiveItem(prismInfo, mapRef = resolver.itemMap, listRef = resolver.cachedItems) {
        const targetId = String(prismInfo?.activeWallpaperId || '').trim();
        if (!targetId)
            return null;
        if (mapRef.has(targetId))
            return mapRef.get(targetId);
        const strippedWs = targetId.replace(/^(?:ws-|workshop:)/i, '');
        if (mapRef.has(`ws-${strippedWs}`))
            return mapRef.get(`ws-${strippedWs}`);
        return listRef.find((it) => matchesPrismWallpaperId(it, targetId)) || null;
    }
    return {
        cacheDir,
        scan,
        getItemById,
        resolvePrismActiveItem,
        serializePublicItem,
        resolveMediaTarget,
    };
}
