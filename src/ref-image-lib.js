import { fallbackChannel } from './runtime-error-telemetry.js';
/**
 * AGY 生图工作室 —— 四分类参考图库、主角自设图秒认与双引擎生图库 (src/ref-image-lib.js)
 *
 * 1. 托管四分类参考图库（character 人物 / outfit 服饰 / scene 场景 / prop 道具），支持别名标签自动匹配；
 * 2. 支持指定 1 张「猫猫本人主设图」（默认沿用插件内置 cat-avatar.png），并预压 <= 256px 缩略图常驻内存；
 * 3. 提供纯本地零 Token 看图门控（按会话只随图附带一次、宽屏/长图截图自动跳过）；
 * 4. 支持 OpenAI 兼容 /v1/images 接口生图与多参考图编辑（与本机 Codex CLI 生图并存）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createImagegenGuard } from './imagegen-guard.js';
import { record, MIME_TO_EXT, clampPriority, normalizeStoredEntry, defaultAtomicWriteJson, isStandaloneTokenMatch, MAX_REF_IMAGE_BYTES, MAX_REF_IMAGE_COUNT, DEFAULT_MAX_REF_MATCH, REF_IMAGE_CATEGORIES, REF_CATEGORY_LABELS, DEFAULT_STUDIO_CONFIG, sanitizeRefText, normalizeRefCategory, normalizeRefTags, isInsideDir, detectRefImageMime, normalizeStudioConfig, shouldAttachSelfRefForMessage, } from './v5/ref-image-settings.js';
export { MAX_REF_IMAGE_BYTES, MAX_REF_IMAGE_COUNT, DEFAULT_MAX_REF_MATCH, REF_IMAGE_CATEGORIES, REF_CATEGORY_LABELS, DEFAULT_STUDIO_CONFIG, sanitizeRefText, normalizeRefCategory, normalizeRefTags, isInsideDir, detectRefImageMime, normalizeStudioConfig, shouldAttachSelfRefForMessage, };
export { DEFAULT_OPENAI_COMPAT_IMAGE_BASE_URL, probeOpenAiCompatModels, generateImageViaOpenAiCompat, validateLocalComfyUiUrl, buildComfyUiWorkflow, probeLocalComfyUi, generateImageViaComfyUi, } from './v5/ref-image-studio.js';
export const OUTFIT_EXTRACT_STYLES = Object.freeze({
    flatlay: {
        label: '平铺拆解图',
        desc: 'overhead studio flat-lay garment photography on pure seamless white (#FFFFFF) background, neatly arranged clothing items with crisp folds and clear silhouette',
    },
    sheet: {
        label: '服装设定图',
        desc: 'clean anime/illustration fashion design reference sheet on pure seamless white (#FFFFFF) background, front garment presentation isolating all clothing layers clearly',
    },
    mannequin: {
        label: '无头人台展示',
        desc: 'invisible ghost mannequin product studio shot on pure seamless white (#FFFFFF) background, three-dimensional tailored garment silhouette with zero human body parts',
    },
});
/**
 * 构建“一键扒衣 / 提取服饰”提示词：剥离原图人物与背景，生成纯白底无人物服装参考图。
 */
export function buildOutfitExtractionPrompt({ style = 'flatlay', includeAccessories = true, extraHint = '', } = {}) {
    const styleKey = Object.hasOwn(OUTFIT_EXTRACT_STYLES, style) ? style : 'flatlay';
    const spec = OUTFIT_EXTRACT_STYLES[styleKey];
    const accLine = includeAccessories
        ? 'Include all visible clothing layers, shoes, socks, headwear, ribbons, belts, bags, and outfit accessories neatly laid out together.'
        : 'Focus strictly on the main garments (top, bottom, dress, outerwear) and omit unrelated props or accessories.';
    const cleanExtra = sanitizeRefText(extraHint, 180);
    return [
        'Extract ONLY the outfit and clothing worn by the character in the reference image.',
        'Completely remove the person, face, head, hair, skin, body, hands, pose, and original background.',
        `Render as a ${spec.desc}.`,
        accLine,
        'Faithfully preserve exact colors, patterns, fabric textures, seams, trim, emblems, and proportions from the reference outfit.',
        'Pure white background, no text labels, no watermarks, no borders, no human anatomy.',
        cleanExtra ? `Additional requirement: ${cleanExtra}.` : '',
    ]
        .filter(Boolean)
        .join(' ');
}
/**
 * 构建用于注入主模型上下文的本地画图参考图提示块。
 * 无命中时返回空字符串，零额外 Token 开销。
 */
export function buildRefImagePromptHint(matchedItems, { provider = 'agy-native', background = false } = {}) {
    if (!Array.isArray(matchedItems) || matchedItems.length === 0)
        return '';
    const validItems = matchedItems.filter(Boolean);
    if (validItems.length === 0)
        return '';
    const isAgyNative = provider === 'agy-native';
    const refPaths = validItems.map((item) => String(item.filePath || '').trim()).filter(Boolean);
    const hasSelfRef = validItems.some((item) => item.isSelf === true);
    const lines = background ? ['【工作室参考图】由后台自动匹配并附带，画图只用 qq_codex_generate_image。'] : [
        isAgyNative
            ? '【AGY 生图工作室·本地参考图（标签已自动命中）】当前对话关键词命中了以下参考图；调用 `generate_image` 时**必须**在参数 `ImagePaths` 数组中原样传入下方本地路径（若调用 AGY 原生 `image-generator` 子代理，也必须把对应本地路径与参考说明明确传给它并要求其传 `ImagePaths`，必要时可先用 `view_file`/`read_file` 查看参考图确认细节），成图后必须立即调用 `qq_send_generated_image` 把图片发出去（绝对不能只口头回复画好了）：'
            : '【AGY 生图工作室·本地参考图（标签已自动命中）】当前对话关键词命中了以下参考图；请**优先直接调用 `qq_codex_generate_image`**（宿主会自动附带下方生图工作室参考图并按所选生图引擎一步生成发出；若改用 `generate_image` 或 AGY 原生 `image-generator` 子代理，必须显式传入 `ImagePaths` 本地路径并在成图后立即调用 `qq_send_generated_image` 发出）：',
    ];
    for (let i = 0; i < validItems.length; i += 1) {
        const item = validItems[i];
        if (!item)
            continue;
        const catLabel = REF_CATEGORY_LABELS[item.category] || '人物';
        const selfTag = item.isSelf ? '·⭐本人' : '';
        const tagPart = Array.isArray(item.matchedTags) && item.matchedTags.length > 0
            ? ` [命中: ${item.matchedTags.join(', ')}]`
            : '';
        const notePart = item.note ? ` — 参考说明：${item.note}` : '';
        const pathPart = item.filePath ? `（本地路径: ${item.filePath}）` : '';
        lines.push(`${i + 1}. [${catLabel}${selfTag}] ${item.name}${tagPart}${pathPart}${notePart}`);
    }
    if (!background && isAgyNative && refPaths.length > 0) {
        lines.push(`→ 必填参考图参数：ImagePaths: ${JSON.stringify(refPaths)}`);
    }
    if (hasSelfRef) {
        lines.push('⚠️【本人外貌最高优先级】上方含「⭐本人」主设参考图：画你自己/自拍/日常形象时，人物外貌特征（发色、发型、耳朵、瞳色、五官与体型特征）**必须严格以「⭐本人」参考图画面为准**；若顶部【角色卡】文字中的外貌描写与参考图不一致，一律以参考图为准，严禁在生图 Prompt 中照抄与参考图冲突的旧外貌设定文字！');
    }
    return lines.join('\n');
}
function createIndex({ refDir, indexFile, writeJson, log, cache, }) {
    function resolveEntryFile(file) {
        const base = path.basename(String(file || '').trim());
        if (!base)
            return '';
        const abs = path.resolve(refDir, base);
        if (!isInsideDir(refDir, abs))
            return '';
        return abs;
    }
    function normalizeIndex(parsed) {
        const rawList = Array.isArray(parsed)
            ? parsed
            : record(parsed) && Array.isArray(parsed.items)
                ? parsed.items
                : [];
        const out = [];
        const seen = new Set();
        let seenSelf = false;
        for (const item of rawList) {
            const norm = normalizeStoredEntry(item);
            if (!norm || seen.has(norm.id))
                continue;
            if (norm.isSelf) {
                if (seenSelf)
                    norm.isSelf = false;
                else
                    seenSelf = true;
            }
            seen.add(norm.id);
            out.push(norm);
        }
        return out;
    }
    async function resolveImageEntry(id) {
        const targetId = sanitizeRefText(id, 64);
        if (!targetId)
            throw new Error('缺少参考图 id');
        const entries = normalizeIndex(JSON.parse(await fs.promises.readFile(indexFile, 'utf8')));
        const entry = entries.find((item) => item.id === targetId);
        if (!entry)
            throw new Error('找不到参考图 ' + targetId);
        const file = resolveEntryFile(entry.file);
        if (!file || !isInsideDir(refDir, file))
            throw new Error('无效的参考图路径');
        return { file, entry };
    }
    async function resolveImageFile(id) {
        const { file, entry } = await resolveImageEntry(id);
        return { path: file, mimeType: entry.mimeType || 'image/png' };
    }
    function loadRawEntries() {
        if (!fs.existsSync(indexFile))
            return [];
        try {
            const parsed = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
            return normalizeIndex(parsed);
        }
        catch (err) {
            log(`[ref-images] 读取索引失败，已安全回退为空列表: ${err instanceof Error ? err.message : err}`);
            return [];
        }
    }
    function persistEntries(entries) {
        fs.mkdirSync(refDir, { recursive: true });
        writeJson(indexFile, {
            version: 2,
            updatedAt: new Date().toISOString(),
            items: entries,
        });
    }
    function list() {
        return loadRawEntries().map((entry) => {
            const filePath = resolveEntryFile(entry.file);
            let missing = true;
            try {
                missing = !(filePath && fs.statSync(filePath, { throwIfNoEntry: false })?.isFile());
            }
            catch {
                missing = true;
            }
            return {
                ...entry,
                missing,
            };
        });
    }
    function getSelfEntry() {
        const entries = loadRawEntries();
        const hit = entries.find((e) => e.enabled !== false && e.isSelf === true);
        if (!hit)
            return null;
        const abs = resolveEntryFile(hit.file);
        if (!abs || !fs.existsSync(abs))
            return null;
        return { ...hit, filePath: abs };
    }
    function setSelf(id = '') {
        const targetId = sanitizeRefText(id, 64);
        const entries = loadRawEntries();
        let matched = null;
        if (targetId) {
            matched = entries.find((e) => e.id === targetId);
            if (!matched)
                throw new Error(`找不到参考图 ${targetId}`);
        }
        const now = new Date().toISOString();
        for (const e of entries) {
            if (matched && e.id === matched.id) {
                e.category = 'character';
                e.isSelf = true;
                e.enabled = true;
                e.updatedAt = now;
            }
            else if (e.isSelf) {
                e.isSelf = false;
                e.updatedAt = now;
            }
        }
        persistEntries(entries);
        cache.thumbCacheSig = '';
        cache.thumbCachePayload = null;
        return {
            ok: true,
            selfId: matched ? matched.id : '',
            entry: matched ? { ...matched, missing: false } : null,
        };
    }
    return { list, getSelfEntry, setSelf, resolveImageFile, resolveImageEntry, resolveEntryFile, loadRawEntries, persistEntries };
}
function createStudioConfig(refDir, studioCfgFile) {
    function getStudioConfig({ maskSecret = false } = {}) {
        let raw = {};
        try {
            if (fs.existsSync(studioCfgFile)) {
                raw = JSON.parse(fs.readFileSync(studioCfgFile, 'utf8'));
            }
        }
        catch (cause) {
            fallbackChannel.publish('ref-image-lib:lookup:getStudioConfig.parse', cause);
        }
        const norm = normalizeStudioConfig(raw, DEFAULT_STUDIO_CONFIG);
        if (!maskSecret)
            return norm;
        return {
            ...norm,
            apiKey: '',
            hasApiKey: Boolean(norm.apiKey),
        };
    }
    function updateStudioConfig(patch = {}, { clearApiKey = false } = {}) {
        const prev = getStudioConfig({ maskSecret: false });
        const src = patch && typeof patch === 'object' && !Array.isArray(patch) ? { ...patch } : {};
        if (clearApiKey) {
            src.apiKey = '';
        }
        else if (src.apiKey !== undefined && String(src.apiKey || '').trim() === '') {
            delete src.apiKey;
        }
        const next = normalizeStudioConfig(src, prev);
        fs.mkdirSync(refDir, { recursive: true });
        defaultAtomicWriteJson(studioCfgFile, next, { mode: 0o600 });
        return {
            ...next,
            apiKey: '',
            hasApiKey: Boolean(next.apiKey),
        };
    }
    return { getStudioConfig, updateStudioConfig };
}
function createThumbCache(cache, { getSelfEntry }) {
    async function getSelfThumbCache({ fallbackFilePath = '', compressFn = null } = {}) {
        const selfEntry = getSelfEntry();
        const targetPath = selfEntry?.filePath || (fallbackFilePath ? path.resolve(fallbackFilePath) : '');
        if (!targetPath)
            return null;
        let stat;
        try {
            stat = await fs.promises.stat(targetPath);
        }
        catch {
            return null;
        }
        if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_REF_IMAGE_BYTES)
            return null;
        const sig = `${targetPath}:${Math.round(stat.mtimeMs)}:${stat.size}`;
        if (cache.thumbCacheSig === sig && cache.thumbCachePayload) {
            return cache.thumbCachePayload;
        }
        const rawBuf = await fs.promises.readFile(targetPath);
        if (rawBuf.length !== stat.size)
            return null;
        let outBuf = rawBuf;
        let outMime = detectRefImageMime(rawBuf) || 'image/png';
        if (typeof compressFn === 'function') {
            try {
                const comp = await compressFn(rawBuf, {
                    maxBytes: 48 * 1024,
                    maxEdge: 256,
                    gifMaxEdge: 256,
                    force: true,
                });
                if (comp?.ok && Buffer.isBuffer(comp.buffer) && comp.buffer.length > 0) {
                    outBuf = comp.buffer;
                    outMime = comp.mimeType || detectRefImageMime(comp.buffer) || outMime;
                }
            }
            catch (cause) {
                fallbackChannel.publish('ref-image-lib:fallback:getSelfThumbCache.compressFn', cause);
            }
        }
        // 缺失压缩工具时若原图也超过 512KB 则不再硬塞进对话省 Token 预算
        if (outBuf.length > 512 * 1024) {
            return null;
        }
        cache.thumbCacheSig = sig;
        cache.thumbCachePayload = {
            mimeType: outMime,
            data: outBuf.toString('base64'),
            bytes: outBuf.length,
            name: selfEntry?.name || '默认猫猫形象',
        };
        return cache.thumbCachePayload;
    }
    return getSelfThumbCache;
}
function createReferenceWriter(refDir, cache, { loadRawEntries, resolveEntryFile, persistEntries }) {
    function add({ name, category = 'character', isSelf = false, tags, note, dataBase64, fileName = '', priority = 0, enabled = true, } = {}) {
        const rawB64 = String(dataBase64 ?? '').trim();
        if (!rawB64) {
            throw new Error('缺少图片数据 dataBase64');
        }
        const stripped = rawB64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
        const buf = Buffer.from(stripped, 'base64');
        if (!Buffer.isBuffer(buf) || buf.length === 0) {
            throw new Error('图片解码失败，请上传有效的图片文件');
        }
        if (buf.length > MAX_REF_IMAGE_BYTES) {
            throw new Error(`单张参考图不能超过 ${Math.round(MAX_REF_IMAGE_BYTES / (1024 * 1024))}MB`);
        }
        const mimeType = detectRefImageMime(buf);
        if (!mimeType || !Object.hasOwn(MIME_TO_EXT, mimeType)) {
            throw new Error('仅支持 PNG、JPEG、WEBP 格式图片');
        }
        const entries = loadRawEntries();
        if (entries.length >= MAX_REF_IMAGE_COUNT) {
            throw new Error(`参考图数量已达上限 (${MAX_REF_IMAGE_COUNT} 张)，请先清理不用的图片`);
        }
        const cleanTags = normalizeRefTags(tags);
        const fallbackName = sanitizeRefText(path.basename(String(fileName || ''), path.extname(String(fileName || ''))), 60);
        const cleanName = sanitizeRefText(name, 60) || fallbackName || cleanTags[0] || '参考图';
        const cleanNote = sanitizeRefText(note, 240);
        const normCategory = isSelf === true ? 'character' : normalizeRefCategory(category, 'character');
        const id = `ref_${crypto.randomBytes(6).toString('hex')}`;
        const storedFile = `${id}${MIME_TO_EXT[mimeType]}`;
        const absFile = resolveEntryFile(storedFile);
        if (!absFile) {
            throw new Error('生成参考图文件路径失败');
        }
        fs.mkdirSync(refDir, { recursive: true });
        fs.writeFileSync(absFile, buf);
        const now = new Date().toISOString();
        const markSelf = isSelf === true && normCategory === 'character';
        if (markSelf) {
            for (const e of entries) {
                if (e.isSelf) {
                    e.isSelf = false;
                    e.updatedAt = now;
                }
            }
        }
        const entry = {
            id,
            file: storedFile,
            name: cleanName,
            category: normCategory,
            isSelf: markSelf,
            tags: cleanTags,
            note: cleanNote,
            priority: clampPriority(priority),
            enabled: markSelf ? true : enabled !== false,
            mimeType,
            bytes: buf.length,
            createdAt: now,
            updatedAt: now,
        };
        try {
            entries.unshift(entry);
            persistEntries(entries);
        }
        catch (err) {
            try {
                if (fs.existsSync(absFile))
                    fs.unlinkSync(absFile);
            }
            catch (cause) {
                fallbackChannel.publish('ref-image-lib:cleanup:add.unlinkSync', cause);
            }
            throw err;
        }
        if (markSelf) {
            cache.thumbCacheSig = '';
            cache.thumbCachePayload = null;
        }
        return { ...entry, missing: false };
    }
    return add;
}
function createReferenceEditor(refDir, cache, { loadRawEntries, resolveImageEntry, resolveEntryFile, persistEntries }) {
    function update(id, patch = {}) {
        const targetId = sanitizeRefText(id, 64);
        if (!targetId)
            throw new Error('缺少参考图 id');
        const entries = loadRawEntries();
        const idx = entries.findIndex((e) => e.id === targetId);
        if (idx < 0)
            throw new Error(`找不到参考图 ${targetId}`);
        const cur = entries[idx];
        if (!cur)
            throw new Error(targetId);
        const now = new Date().toISOString();
        const nextName = patch.name !== undefined ? sanitizeRefText(patch.name, 60) || cur.name : cur.name;
        let nextCategory = patch.category !== undefined ? normalizeRefCategory(patch.category, cur.category) : cur.category;
        let nextSelf = cur.isSelf;
        if (patch.isSelf === true) {
            nextCategory = 'character';
            nextSelf = true;
            for (let i = 0; i < entries.length; i += 1) {
                const item = entries[i];
                if (i !== idx && item?.isSelf) {
                    entries[i] = { ...item, isSelf: false, updatedAt: now };
                }
            }
        }
        else if (patch.isSelf === false || nextCategory !== 'character') {
            nextSelf = false;
        }
        const nextTags = patch.tags !== undefined ? normalizeRefTags(patch.tags) : cur.tags;
        const nextNote = patch.note !== undefined ? sanitizeRefText(patch.note, 240) : cur.note;
        const nextPriority = patch.priority !== undefined ? clampPriority(patch.priority) : cur.priority;
        const nextEnabled = nextSelf ? true : patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled;
        const updated = {
            ...cur,
            name: nextName,
            category: nextCategory,
            isSelf: nextSelf,
            tags: nextTags,
            note: nextNote,
            priority: nextPriority,
            enabled: nextEnabled,
            updatedAt: now,
        };
        entries[idx] = updated;
        persistEntries(entries);
        if (cur.isSelf || nextSelf) {
            cache.thumbCacheSig = '';
            cache.thumbCachePayload = null;
        }
        const abs = resolveEntryFile(updated.file);
        const missing = !(abs && fs.existsSync(abs));
        return { ...updated, missing };
    }
    function remove(id) {
        const targetId = sanitizeRefText(id, 64);
        if (!targetId)
            throw new Error('缺少参考图 id');
        const entries = loadRawEntries();
        const idx = entries.findIndex((e) => e.id === targetId);
        if (idx < 0)
            throw new Error(`找不到参考图 ${targetId}`);
        const [removed] = entries.splice(idx, 1);
        if (!removed)
            throw new Error(targetId);
        persistEntries(entries);
        if (removed.isSelf) {
            cache.thumbCacheSig = '';
            cache.thumbCachePayload = null;
        }
        let removedFile = false;
        const abs = resolveEntryFile(removed.file);
        if (abs && isInsideDir(refDir, abs)) {
            try {
                if (fs.existsSync(abs)) {
                    fs.unlinkSync(abs);
                    removedFile = true;
                }
            }
            catch (cause) {
                fallbackChannel.publish('ref-image-lib:cleanup:remove.unlinkSync', cause);
            }
        }
        return { ok: true, id: targetId, removedFile };
    }
    function checkedImage(entry, abs, buffer) {
        const targetId = entry.id;
        if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
            throw new Error(`参考图文件为空 (${targetId})`);
        }
        if (buffer.length > MAX_REF_IMAGE_BYTES) {
            throw new Error(`参考图体积超出限制 (${targetId})`);
        }
        const mimeType = detectRefImageMime(buffer) || entry.mimeType || 'image/png';
        return { buffer, mimeType, filePath: abs, entry };
    }
    async function readImageAsync(id) {
        const { file, entry } = await resolveImageEntry(id);
        const stat = await fs.promises.stat(file);
        if (stat.size > MAX_REF_IMAGE_BYTES)
            throw new Error(`参考图体积超出限制 (${entry.id})`);
        return checkedImage(entry, file, await fs.promises.readFile(file));
    }
    function readFileBuffer(id, options) {
        if (options?.async)
            return readImageAsync(id);
        const targetId = sanitizeRefText(id, 64);
        if (!targetId)
            throw new Error('缺少参考图 id');
        const entry = loadRawEntries().find((e) => e.id === targetId);
        if (!entry)
            throw new Error(`找不到参考图 ${targetId}`);
        const abs = resolveEntryFile(entry.file);
        if (!abs || !isInsideDir(refDir, abs) || !fs.existsSync(abs)) {
            throw new Error(`参考图文件不存在 (${targetId})`);
        }
        return checkedImage(entry, abs, fs.readFileSync(abs));
    }
    return { update, remove, readFileBuffer };
}
function createMatcher({ loadRawEntries, resolveEntryFile }) {
    function matchByText(text, { maxCount = DEFAULT_MAX_REF_MATCH, explicitIds = [], } = {}) {
        const limit = Math.max(0, Math.min(10, Number(maxCount) || 0));
        if (limit <= 0)
            return [];
        const all = loadRawEntries();
        const byId = new Map(all.map((e) => [e.id, e]));
        const selected = [];
        const selectedIds = new Set();
        const tryPush = (entry, matchedTags = []) => {
            if (!entry || entry.enabled === false || selectedIds.has(entry.id))
                return false;
            const abs = resolveEntryFile(entry.file);
            if (!abs || !fs.existsSync(abs))
                return false;
            selectedIds.add(entry.id);
            selected.push({
                ...entry,
                filePath: abs,
                matchedTags,
            });
            return true;
        };
        if (Array.isArray(explicitIds)) {
            for (const rawId of explicitIds) {
                if (selected.length >= limit)
                    break;
                const cid = sanitizeRefText(rawId, 64);
                if (!cid)
                    continue;
                const entry = byId.get(cid);
                if (entry)
                    tryPush(entry, ['手动指定']);
            }
        }
        if (selected.length >= limit)
            return selected;
        const cleanText = String(text ?? '').trim();
        if (!cleanText)
            return selected;
        const textLower = cleanText.toLowerCase();
        const candidates = [];
        for (const entry of all) {
            if (entry.enabled === false || selectedIds.has(entry.id))
                continue;
            const abs = resolveEntryFile(entry.file);
            if (!abs || !fs.existsSync(abs))
                continue;
            const multiHits = [];
            const singleCandidateHits = [];
            const tokens = [...(Array.isArray(entry.tags) ? entry.tags : [])];
            if (entry.name && !tokens.some((t) => t.toLowerCase() === entry.name.toLowerCase())) {
                tokens.push(entry.name);
            }
            for (const tok of tokens) {
                const t = String(tok || '').trim();
                if (!t)
                    continue;
                const tLower = t.toLowerCase();
                const codeUnits = Array.from(t).length;
                if (codeUnits <= 1) {
                    if (textLower.includes(tLower)) {
                        singleCandidateHits.push({ tag: t, standalone: isStandaloneTokenMatch(textLower, tLower) });
                    }
                }
                else if (textLower.includes(tLower)) {
                    multiHits.push(t);
                }
            }
            const matchedTags = [...multiHits];
            const hasAnyMulti = multiHits.length > 0;
            const standaloneSingles = singleCandidateHits.filter((h) => h.standalone).map((h) => h.tag);
            const totalPotential = multiHits.length + singleCandidateHits.length;
            if (standaloneSingles.length > 0) {
                matchedTags.push(...standaloneSingles);
            }
            else if (singleCandidateHits.length > 0 && (hasAnyMulti || totalPotential >= 2)) {
                matchedTags.push(...singleCandidateHits.map((h) => h.tag));
            }
            if (matchedTags.length === 0)
                continue;
            const maxLen = matchedTags.reduce((m, s) => Math.max(m, Array.from(s).length), 0);
            const score = matchedTags.length * 10 + maxLen + clampPriority(entry.priority) * 0.1;
            candidates.push({ entry, abs, matchedTags, score });
        }
        candidates.sort((a, b) => b.score - a.score || b.entry.priority - a.entry.priority);
        for (const c of candidates) {
            if (selected.length >= limit)
                break;
            tryPush(c.entry, c.matchedTags);
        }
        return selected;
    }
    return matchByText;
}
/**
 * 创建受控 AGY 生图工作室参考图库实例（数据保存在 `<rootDir>/state/ref-images/`）。
 */
export function createRefImageStore({ rootDir, atomicWriteJson, getRootCfg = () => ({}), log = () => { }, } = {}) {
    if (!rootDir) {
        throw new Error('createRefImageStore 缺少 rootDir 参数');
    }
    const refDir = path.resolve(rootDir, 'state', 'ref-images');
    const indexFile = path.join(refDir, 'index.json');
    const studioCfgFile = path.join(refDir, 'studio-config.json');
    const writeJson = typeof atomicWriteJson === 'function' ? atomicWriteJson : defaultAtomicWriteJson;
    const cache = { thumbCacheSig: '', thumbCachePayload: null };
    const index = createIndex({ refDir, indexFile, writeJson, log, cache });
    const { list, getSelfEntry, setSelf, resolveImageFile } = index;
    const { getStudioConfig, updateStudioConfig } = createStudioConfig(refDir, studioCfgFile);
    const getSelfThumbCache = createThumbCache(cache, index);
    const add = createReferenceWriter(refDir, cache, index);
    const { update, remove, readFileBuffer } = createReferenceEditor(refDir, cache, index);
    const matchByText = createMatcher(index);
    const imagegenGuard = createImagegenGuard({
        getConfig: () => getStudioConfig({ maskSecret: false }).imagegenGuard,
        getRootCfg,
    });
    return {
        refDir,
        indexFile,
        studioCfgFile,
        list,
        getSelfEntry,
        setSelf,
        getStudioConfig,
        updateStudioConfig,
        imagegenGuard,
        getSelfThumbCache,
        add,
        update,
        remove,
        readFileBuffer,
        resolveImageFile,
        matchByText,
    };
}
