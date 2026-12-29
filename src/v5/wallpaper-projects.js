import { Worker, parentPort, workerData } from 'node:worker_threads';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { IMAGE_EXT_MIMES, VIDEO_EXT_MIMES, resolveFencedPath, validateCustomWallpaperFolder, discoverPrismStatus, discoverSteamWallpaperDirs, } from './wallpaper-sources.js';
import { readJsonFileLenient } from './wallpaper-sources.js';
const naturalCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
function weColorToHex(rawColor) {
    const s = String(rawColor || '').trim();
    if (/^#[0-9a-fA-F]{6}$/.test(s))
        return s.toUpperCase();
    const parts = s
        .split(/[\s,]+/)
        .map(Number)
        .filter(Number.isFinite);
    if (parts.length >= 3) {
        const isFloat = parts.every((v) => v >= 0 && v <= 1.001) && s.includes('.');
        const toByte = (v) => Math.max(0, Math.min(255, Math.round(isFloat ? v * 255 : v)));
        return `#${[toByte(parts[0]), toByte(parts[1]), toByte(parts[2])]
            .map((b) => b.toString(16).padStart(2, '0'))
            .join('')
            .toUpperCase()}`;
    }
    return '#669DF6';
}
function mapSlideSwitchIntervalSec(rawVal) {
    const n = Number(rawVal);
    if (!Number.isFinite(n) || n <= 0)
        return 30;
    const table = { 1: 10, 2: 30, 3: 60, 4: 300, 5: 1800 };
    if (table[n])
        return table[n];
    return Math.max(5, Math.min(1800, Math.round(n)));
}
function findPreviewInDir(projectDir, declaredPreview = '') {
    if (declaredPreview) {
        const p = resolveFencedPath(projectDir, declaredPreview);
        if (p)
            return p;
    }
    for (const candidate of [
        'preview.jpg',
        'preview.gif',
        'preview.png',
        'preview.webp',
        'preview.jpeg',
        'thumb.jpg',
        'thumb.png',
    ]) {
        const p = resolveFencedPath(projectDir, candidate);
        if (p)
            return p;
    }
    return '';
}
function collectSlidesFromDir(baseDir, subDir, maxFrames = 500) {
    const out = [];
    const visit = (dir, depth) => {
        if (depth > 3 || out.length >= maxFrames)
            return;
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        entries.sort((a, b) => naturalCollator.compare(a.name, b.name));
        for (const ent of entries) {
            if (out.length >= maxFrames)
                break;
            if (ent.name.startsWith('.'))
                continue;
            const rel = path.relative(baseDir, path.join(dir, ent.name));
            const fenced = resolveFencedPath(baseDir, rel);
            if (!fenced)
                continue;
            if (ent.isDirectory()) {
                visit(fenced, depth + 1);
            }
            else if (ent.isFile()) {
                const ext = path.extname(ent.name).toLowerCase();
                if (IMAGE_EXT_MIMES[ext] && !/^preview\.|^thumb\./i.test(ent.name)) {
                    out.push(fenced);
                }
            }
        }
    };
    visit(subDir, 0);
    return out;
}
function collectPresetSlides(proj, projectDir) {
    // 解析多图幻灯片 preset
    const slidesAbs = [];
    if (proj.preset && typeof proj.preset === 'object') {
        const rawList = Array.isArray(proj.preset)
            ? proj.preset
            : Array.isArray(proj.preset.files)
                ? proj.preset.files
                : Object.values(proj.preset);
        for (const item of rawList) {
            if (typeof item !== 'string')
                continue;
            const ext = path.extname(item).toLowerCase();
            if (!IMAGE_EXT_MIMES[ext])
                continue;
            const resolved = resolveFencedPath(projectDir, item);
            if (resolved && !slidesAbs.includes(resolved))
                slidesAbs.push(resolved);
            if (slidesAbs.length >= 500)
                break;
        }
        if (slidesAbs.length === 0 && typeof proj.preset.customdirectory === 'string') {
            const sub = resolveFencedPath(projectDir, proj.preset.customdirectory);
            if (sub)
                slidesAbs.push(...collectSlidesFromDir(projectDir, sub, 500));
        }
    }
    return slidesAbs;
}
export function inspectWeProjectDir(projectDir, { idPrefix = 'ws', folderId = '', source = 'workshop' } = {}) {
    const projPath = resolveFencedPath(projectDir, 'project.json');
    if (!projPath)
        return null;
    const proj = readJsonFileLenient(projPath);
    if (!proj || typeof proj !== 'object')
        return null;
    const rawType = String(proj.type || '')
        .trim()
        .toLowerCase();
    if (rawType === 'application' || rawType === 'wallpaper_application')
        return null;
    const rawFile = typeof proj.file === 'string' ? proj.file.trim() : '';
    const fileExt = rawFile ? path.extname(rawFile).toLowerCase() : '';
    const previewAbs = findPreviewInDir(projectDir, typeof proj.preview === 'string' ? proj.preview : '');
    const slidesAbs = collectPresetSlides(proj, projectDir);
    let kind;
    let primaryAbs = rawFile ? resolveFencedPath(projectDir, rawFile) : null;
    let scenePkgAbs = null;
    let webEntryRel = '';
    if (slidesAbs.length > 1) {
        kind = 'slideshow';
        primaryAbs = slidesAbs[0];
    }
    else if (rawType === 'video' || VIDEO_EXT_MIMES[fileExt]) {
        if (!primaryAbs)
            return null;
        kind = 'video';
    }
    else if (rawType === 'web' || fileExt === '.html' || fileExt === '.htm') {
        const entryAbs = rawFile ? primaryAbs : resolveFencedPath(projectDir, 'index.html');
        if (!entryAbs)
            return null;
        kind = 'web';
        primaryAbs = entryAbs;
        webEntryRel = path.relative(fs.realpathSync(projectDir), entryAbs).replace(/\\/g, '/');
    }
    else if (IMAGE_EXT_MIMES[fileExt] ||
        slidesAbs.length === 1 ||
        ((rawType === 'image' || rawType === 'preset') && (primaryAbs || slidesAbs.length === 1))) {
        primaryAbs = slidesAbs[0] || primaryAbs;
        if (!primaryAbs)
            return null;
        kind = 'image';
    }
    else {
        // Scene 壁纸（定位 scene.pkg / gifscene.pkg 或目录内主视频/主图）
        kind = 'scene';
        for (const pkgName of ['scene.pkg', 'gifscene.pkg']) {
            const candidatePkg = resolveFencedPath(projectDir, pkgName);
            if (candidatePkg) {
                scenePkgAbs = candidatePkg;
                break;
            }
        }
        if (!scenePkgAbs && primaryAbs && path.extname(primaryAbs).toLowerCase() === '.pkg') {
            scenePkgAbs = primaryAbs;
        }
        if (!scenePkgAbs && !previewAbs && !primaryAbs)
            return null;
    }
    const inspectPrimaryAsset = () => {
        const statTarget = primaryAbs || scenePkgAbs || previewAbs || projPath;
        let fileSize = 0;
        let updatedAt = 0;
        try {
            const st = fs.statSync(statTarget);
            fileSize = st.size || 0;
            updatedAt = Math.round(st.mtimeMs || 0);
        }
        catch (cause) {
            fallbackChannel.publish('wallpaper-engine:lookup:inspectWeProjectDir.statSync', cause);
        }
        const baseId = folderId || path.basename(projectDir);
        const id = idPrefix ? `${idPrefix}-${baseId}` : baseId;
        const title = String(proj.title || baseId)
            .trim()
            .slice(0, 160) || baseId;
        const tags = Array.isArray(proj.tags)
            ? proj.tags
                .map((t) => String(t || '').trim())
                .filter(Boolean)
                .slice(0, 16)
            : [];
        const rawProps = proj?.general?.properties && typeof proj.general.properties === 'object' ? proj.general.properties : {};
        const wireProps = {};
        for (const [k, v] of Object.entries(rawProps)) {
            if (v && typeof v === 'object' && 'value' in v) {
                wireProps[k] = v.value;
            }
        }
        const schemeColor = weColorToHex(rawProps?.schemecolor?.value ?? proj.schemecolor);
        const slideIntervalSec = kind === 'slideshow'
            ? mapSlideSwitchIntervalSec(proj?.preset?.imageswitchtimes ?? rawProps?.imageswitchtimes?.value)
            : 0;
        return {
            id,
            title,
            kind,
            source,
            workshopId: source === 'workshop' ? String(baseId) : '',
            tags,
            schemeColor,
            fileSize,
            slideCount: kind === 'slideshow' ? slidesAbs.length : 0,
            slideIntervalSec,
            hasPreview: Boolean(previewAbs || (kind === 'image' && primaryAbs) || (kind === 'slideshow' && slidesAbs[0])),
            updatedAt,
            wireProps,
            _fs: {
                projectDir: fs.realpathSync(projectDir),
                primaryAbs,
                previewAbs: previewAbs || (kind === 'image' ? primaryAbs : kind === 'slideshow' ? slidesAbs[0] : ''),
                slidesAbs,
                scenePkgAbs,
                webEntryRel,
            },
        };
    };
    return inspectPrimaryAsset();
}
function makeHashId(prefix, absPath) {
    const h = crypto.createHash('sha1').update(absPath).digest('hex').slice(0, 12);
    return `${prefix}-${h}`;
}
function appendMediaFile(items, ent, fenced, source) {
    const ext = path.extname(ent.name).toLowerCase();
    const isImg = Boolean(IMAGE_EXT_MIMES[ext]);
    const isVid = Boolean(VIDEO_EXT_MIMES[ext]);
    if (!isImg && !isVid)
        return;
    let st;
    try {
        st = fs.statSync(fenced);
    }
    catch {
        return;
    }
    let title = path.basename(ent.name, ext);
    let customId = makeHashId(source, fenced);
    const sidecarMeta = readJsonFileLenient(`${fenced}.meta.json`);
    if (sidecarMeta && typeof sidecarMeta === 'object') {
        if (typeof sidecarMeta.title === 'string' && sidecarMeta.title.trim()) {
            title = sidecarMeta.title.trim().slice(0, 160);
        }
        if (typeof sidecarMeta.id === 'string' && /^[A-Za-z0-9_-]{3,120}$/.test(sidecarMeta.id.trim())) {
            customId = sidecarMeta.id.trim();
        }
    }
    items.push({
        id: customId,
        title,
        kind: isVid ? 'video' : 'image',
        source,
        workshopId: '',
        tags: [],
        schemeColor: '#669DF6',
        fileSize: st.size || 0,
        slideCount: 0,
        slideIntervalSec: 0,
        hasPreview: isImg,
        updatedAt: Math.round(st.mtimeMs || 0),
        wireProps: {},
        _fs: {
            projectDir: path.dirname(fenced),
            primaryAbs: fenced,
            previewAbs: isImg ? fenced : '',
            slidesAbs: [],
            scenePkgAbs: null,
            webEntryRel: '',
        },
    });
}
export function scanCustomFolderItems(folderPath, { source = 'local', maxItems = 400 } = {}) {
    const items = [];
    if (!folderPath || !fs.existsSync(folderPath))
        return items;
    let rootReal;
    try {
        rootReal = fs.realpathSync(folderPath);
    }
    catch {
        return items;
    }
    // 若该目录本身就是一个 WE 工程目录
    if (fs.existsSync(path.join(rootReal, 'project.json'))) {
        const single = inspectWeProjectDir(rootReal, {
            idPrefix: source,
            folderId: crypto.createHash('sha1').update(rootReal).digest('hex').slice(0, 10),
            source,
        });
        if (single)
            items.push(single);
        return items;
    }
    const visit = (dir, depth) => {
        if (depth > 3 || items.length >= maxItems)
            return;
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        entries.sort((a, b) => naturalCollator.compare(a.name, b.name));
        for (const ent of entries) {
            if (items.length >= maxItems)
                break;
            if (ent.name.startsWith('.') || ent.name.endsWith('.meta.json'))
                continue;
            const rel = path.relative(rootReal, path.join(dir, ent.name));
            const fenced = resolveFencedPath(rootReal, rel);
            if (!fenced)
                continue;
            if (ent.isDirectory()) {
                if (fs.existsSync(path.join(fenced, 'project.json'))) {
                    const projItem = inspectWeProjectDir(fenced, {
                        idPrefix: source,
                        folderId: crypto.createHash('sha1').update(fenced).digest('hex').slice(0, 10),
                        source,
                    });
                    if (projItem)
                        items.push(projItem);
                }
                else {
                    // 若子文件夹是纯图片相册（无子目录、无视频、且含 >=2 张图片），自动聚合成多图轮播壁纸
                    let subEntries = [];
                    try {
                        subEntries = fs.readdirSync(fenced, { withFileTypes: true });
                    }
                    catch (cause) {
                        fallbackChannel.publish('wallpaper-engine:lookup:visit.readdirSync', cause);
                    }
                    let hasSubDirOrVideo = false;
                    const albumImgs = [];
                    for (const se of subEntries) {
                        if (se.name.startsWith('.') || se.name.endsWith('.meta.json'))
                            continue;
                        if (se.isDirectory()) {
                            hasSubDirOrVideo = true;
                            break;
                        }
                        if (se.isFile()) {
                            const sExt = path.extname(se.name).toLowerCase();
                            if (VIDEO_EXT_MIMES[sExt]) {
                                hasSubDirOrVideo = true;
                                break;
                            }
                            if (IMAGE_EXT_MIMES[sExt]) {
                                const subRel = path.relative(rootReal, path.join(fenced, se.name));
                                const imgAbs = resolveFencedPath(rootReal, subRel);
                                if (imgAbs)
                                    albumImgs.push({ name: se.name, abs: imgAbs });
                            }
                        }
                    }
                    if (!hasSubDirOrVideo && albumImgs.length >= 2) {
                        albumImgs.sort((a, b) => naturalCollator.compare(a.name, b.name));
                        const slidesAbs = albumImgs.slice(0, 500).map((x) => x.abs);
                        let totalBytes = 0;
                        let latestMtime = 0;
                        for (const sAbs of slidesAbs) {
                            try {
                                const st = fs.statSync(sAbs);
                                totalBytes += st.size || 0;
                                if (st.mtimeMs > latestMtime)
                                    latestMtime = st.mtimeMs;
                            }
                            catch (cause) {
                                fallbackChannel.publish('wallpaper-engine:lookup:visit.statSync', cause);
                            }
                        }
                        items.push({
                            id: makeHashId(source, fenced),
                            title: ent.name.slice(0, 160),
                            kind: 'slideshow',
                            source,
                            workshopId: '',
                            tags: [],
                            schemeColor: '#669DF6',
                            fileSize: totalBytes,
                            slideCount: slidesAbs.length,
                            slideIntervalSec: 30,
                            hasPreview: true,
                            updatedAt: Math.round(latestMtime),
                            wireProps: {},
                            _fs: {
                                projectDir: fenced,
                                primaryAbs: slidesAbs[0],
                                previewAbs: slidesAbs[0],
                                slidesAbs,
                                scenePkgAbs: null,
                                webEntryRel: '',
                            },
                        });
                    }
                    else {
                        visit(fenced, depth + 1);
                    }
                }
            }
            else if (ent.isFile()) {
                appendMediaFile(items, ent, fenced, source);
            }
        }
    };
    visit(rootReal, 0);
    return items;
}
export function createScanner({ stateDir, explicitSteamRoots, explicitPrismDataDir, homeDir, }) {
    let cachedItems = [];
    let itemMap = new Map();
    let lastScanAt = 0;
    let lastSteamInfo = {
        detected: false,
        libraryRoots: [],
        workshopDirs: [],
        projectDirs: [],
    };
    let lastFoldersSig = '';
    function scan({ customFolders = [], force = false } = {}) {
        const prismInfo = discoverPrismStatus({ explicitDataDir: explicitPrismDataDir, homeDir });
        const mergedFolders = [...new Set([...customFolders, ...(prismInfo.customFolders || [])])];
        const foldersSig = mergedFolders.join('|');
        const now = Date.now();
        if (!force && lastScanAt > 0 && now - lastScanAt < 15_000 && foldersSig === lastFoldersSig) {
            return { items: cachedItems, steam: lastSteamInfo, prism: prismInfo };
        }
        const steam = discoverSteamWallpaperDirs({ explicitSteamRoots, homeDir });
        const nextItems = [];
        const nextMap = new Map();
        const addItem = (it) => {
            if (!it || !it.id || nextMap.has(it.id))
                return;
            nextMap.set(it.id, it);
            nextItems.push(it);
        };
        // 1. Prism 上传目录（保证 Prism 当前自定义上传壁纸也能一键同步）
        if (prismInfo.uploadDir) {
            for (const it of scanCustomFolderItems(prismInfo.uploadDir, { source: 'prism', maxItems: 300 })) {
                addItem(it);
            }
        }
        // Workshop and local projects share traversal but keep independent limits.
        const folders = [
            ...steam.workshopDirs.map(dir => ({ dir, source: 'workshop', limit: 2500 })),
            ...steam.projectDirs.map(project => ({ ...project, limit: 2800 })),
        ];
        for (const { dir, source, limit } of folders) {
            let entries;
            try {
                entries = fs.readdirSync(dir, { withFileTypes: true });
            }
            catch {
                continue;
            }
            for (const ent of entries) {
                if (!ent.isDirectory() || ent.name.startsWith('.'))
                    continue;
                const it = inspectWeProjectDir(path.join(dir, ent.name), {
                    idPrefix: source === 'workshop' ? 'ws' : source, folderId: ent.name, source,
                });
                if (it)
                    addItem(it);
                if (nextItems.length >= limit)
                    break;
            }
        }
        // 4. 用户自定义本地目录与 Prism 自定义目录
        for (const folder of mergedFolders) {
            const check = validateCustomWallpaperFolder(folder, { disallowDirs: [stateDir] });
            if (!check.ok)
                continue;
            for (const it of scanCustomFolderItems(check.path, { source: 'local', maxItems: 400 })) {
                addItem(it);
                if (nextItems.length >= 3000)
                    break;
            }
        }
        nextItems.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        cachedItems = nextItems;
        itemMap = nextMap;
        lastScanAt = now;
        lastSteamInfo = steam;
        lastFoldersSig = foldersSig;
        return { items: cachedItems, steam, prism: prismInfo };
    }
    let pending;
    let snapshot;
    function scanAsync({ customFolders = [], force = false } = {}) {
        const key = JSON.stringify(customFolders);
        if (pending?.key === key)
            return pending.result;
        if (!force && !pending && snapshot?.key === key && cachedItems === snapshot.value.items && Date.now() - lastScanAt < 15000)
            return Promise.resolve(snapshot.value);
        const config = { stateDir, explicitSteamRoots, explicitPrismDataDir, homeDir };
        const start = () => scanInWorker(config, customFolders);
        const job = pending ? pending.result.then(start, start) : start();
        const result = job.then(value => {
            if (pending?.result === result) {
                cachedItems = value.items;
                itemMap = new Map(value.items.map(item => [item.id, item]));
                lastSteamInfo = value.steam;
                lastFoldersSig = [...new Set([...customFolders, ...(value.prism.customFolders || [])])].join('|');
                lastScanAt = Date.now();
                snapshot = { key, value };
            }
            return value;
        }).finally(() => { if (pending?.result === result)
            pending = undefined; });
        pending = { key, result };
        return result;
    }
    function getItemById(id, { customFolders = [] } = {}) {
        const cleanId = String(id || '').trim();
        if (!cleanId)
            return null;
        if (!lastScanAt) {
            scan({ customFolders });
        }
        else if (!itemMap.has(cleanId)) {
            scan({ customFolders, force: false });
            if (!itemMap.has(cleanId) && customFolders.length > 0) {
                const prismInfo = discoverPrismStatus({ explicitDataDir: explicitPrismDataDir, homeDir });
                const nextSig = [...new Set([...customFolders, ...(prismInfo.customFolders || [])])].join('|');
                if (nextSig !== lastFoldersSig)
                    scan({ customFolders, force: true });
            }
        }
        return itemMap.get(cleanId) || null;
    }
    return {
        scan, scanAsync,
        getItemById,
        get itemMap() {
            return itemMap;
        },
        get cachedItems() {
            return cachedItems;
        },
    };
}
function scanInWorker(config, customFolders) {
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), { execArgv: [], workerData: { wallpaperJob: true, config, customFolders } });
        const timeout = setTimeout(() => { void worker.terminate(); }, 30000);
        let result;
        worker.once('message', (data) => { result = data; });
        worker.once('error', reject);
        worker.once('exit', code => {
            clearTimeout(timeout);
            if (code === 0 && result)
                resolve(result);
            else
                reject(Error('壁纸扫描中断'));
        });
    });
}
if (parentPort && workerData?.wallpaperJob === true) {
    const { config, customFolders } = workerData;
    parentPort.postMessage(createScanner(config).scan({ customFolders, force: true }));
}
