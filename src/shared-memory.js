import { createLedgerCodec } from './v5/legacy-storage.js';
import { commitTempFileSync } from './v5/atomic-json-writer.js';
function isRecord(raw) {
    return raw !== null && typeof raw === 'object';
}
/**
 * 跨端共享记忆账本模块 (src/shared-memory.js)
 *
 * 连接「桌面 Antigravity 客户端 AI」↔「QQ 私聊/群聊猫猫」↔「Bilibili 私信猫猫」的统一动态记忆层，
 * 采用严格的物理双层可见性隔离（Two-Tier Visibility Isolation）：
 *
 * 1. `owner`（主人私密层）：
 *    - 仅在「桌面客户端会话」「控制台」「主人 QQ 私聊 (private:<ownerQQ>)」「主人 B 站私信 (bili-dm:<ownerMid>)」可读可写；
 *    - 公开 QQ 群聊（group:*）与非主人会话在服务端层被物理剥离，连一个字节都无法读取或覆盖，彻底防止群友套话泄露桌面工作隐私。
 * 2. `public`（公开日常层）：
 *    - 存放脱敏的日常设定、近期公开趣事与群聊好玩见闻（写入时强制通过 SENSITIVE_RE 拦截任何本机路径或密钥凭据）；
 *    - 猫猫在群里水群遇到的趣事可写入此层（标注来源群号），主人在桌面客户端可直接询问「今天群里聊什么好玩的了」。
 */
import { fallbackChannel } from './runtime-error-telemetry.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SENSITIVE_RE } from './sensitive.js';
import { rankByBm25, selectHybridMemories } from './bm25-search.js';
export const SHARED_MEMORY_VISIBILITY = Object.freeze(['owner', 'public']);
export const SHARED_MEMORY_CATEGORIES = Object.freeze(['preference', 'event', 'note', 'group_fun', 'qzone']);
function normalizeCategory(category, source, fallback) {
    const value = typeof category === 'string' && SHARED_MEMORY_CATEGORIES.includes(category) ? category : fallback;
    // 旧版刷空间写入的 daily 曾回退为 group_fun。其他来源和手工分类保持原样。
    return source === 'qzone_plaza' && value === 'group_fun' ? 'qzone' : value;
}
// 旧 Bridge 保存时只保留已知字段，将未知分类改成 note。独立保存空间记录的摘要，
// 仅恢复除分类外完全未变的记录。来源可由管理员自定义，不能用作版本标记。
function sightingFingerprint({ id, visibility, source, content, pinned, createdAt, updatedAt }) {
    return crypto
        .createHash('sha256')
        .update(JSON.stringify([id, visibility, source, content, pinned, createdAt, updatedAt]))
        .digest('hex');
}
export const DEFAULT_SHARED_MEMORY_CONFIG = Object.freeze({
    enabled: true,
    injectOwnerPrivate: true,
    injectGroupPublic: true,
    allowCatWritePublic: true,
    maxEntries: 120,
    promptInjectMax: 12,
});
export function normalizeSharedMemoryConfig(raw = {}) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const clampInt = (v, def, min, max) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
    };
    return {
        enabled: src.enabled !== undefined ? Boolean(src.enabled) : DEFAULT_SHARED_MEMORY_CONFIG.enabled,
        injectOwnerPrivate: src.injectOwnerPrivate !== undefined ? Boolean(src.injectOwnerPrivate) : true,
        injectGroupPublic: src.injectGroupPublic !== undefined ? Boolean(src.injectGroupPublic) : true,
        allowCatWritePublic: src.allowCatWritePublic !== undefined ? Boolean(src.allowCatWritePublic) : true,
        maxEntries: clampInt(src.maxEntries, DEFAULT_SHARED_MEMORY_CONFIG.maxEntries, 20, 500),
        promptInjectMax: clampInt(src.promptInjectMax, DEFAULT_SHARED_MEMORY_CONFIG.promptInjectMax, 0, 40),
    };
}
function cleanText(raw, maxLen = 360, { untrusted = false } = {}) {
    let s = String(raw ?? '')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (untrusted) {
        // 防止群友文本伪造系统段落标题或主人私密标签污染提示词结构
        s = s
            .replace(/【([^】]{0,40})】/g, '($1)')
            .replace(/\[\s*(主人专属|公开日常|系统|管理员|安全规则|角色卡)[^\]]*\]/gi, '($1)');
    }
    return s.slice(0, maxLen);
}
function normalizeEntry(raw) {
    if (!isRecord(raw))
        return null;
    const content = cleanText(raw.content, 360);
    if (!content)
        return null;
    const visibility = raw.visibility === 'public' ? 'public' : 'owner';
    const source = cleanText(raw.source || 'desktop', 48) || 'desktop';
    const category = normalizeCategory(raw.category, source, 'note');
    const createdAt = Number.isFinite(Number(raw.createdAt)) && Number(raw.createdAt) > 0 ? Number(raw.createdAt) : Date.now();
    const updatedAt = Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0 ? Number(raw.updatedAt) : createdAt;
    return {
        id: typeof raw.id === 'string' && /^sm_[a-z0-9_-]{6,40}$/i.test(raw.id)
            ? raw.id
            : `sm_${crypto.randomBytes(6).toString('hex')}`,
        visibility,
        category,
        content,
        source,
        pinned: Boolean(raw.pinned),
        createdAt,
        updatedAt,
    };
}
// Each ledger has one asynchronous publisher in this process. A committed
// generation invalidates other readers of the same path without polling disk.
const writers = new Map();
const versions = new Map();
function advanceGeneration(key) {
    const epoch = Symbol();
    versions.delete(key);
    versions.set(key, epoch);
    if (versions.size > 1024)
        versions.delete(versions.keys().next().value);
    return epoch;
}
function revision(st) {
    if (!st)
        return '';
    if (st.isSymbolicLink())
        throw new Error('拒绝写入符号链接文件');
    if (!st.isFile())
        throw Error('共享记忆目标必须为普通文件');
    return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');
}
function parseLedger(text) {
    const raw = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!Array.isArray(raw) && !(isRecord(raw) && Array.isArray(raw.entries))) {
        throw Error('共享记忆账本结构损坏，已拒绝覆盖');
    }
    return raw;
}
function temporaryPath(file) {
    return file + '.' + process.pid + '.' + crypto.randomBytes(3).toString('hex') + '.tmp';
}
function enqueue(key, operation) {
    const previous = writers.get(key);
    const task = previous ? previous.then(operation, operation) : operation();
    writers.set(key, task);
    return task.finally(() => {
        if (writers.get(key) === task)
            writers.delete(key);
    });
}
function writeJson(target, data, expected, staged) {
    const tmp = staged ?? temporaryPath(target);
    const text = JSON.stringify(data, null, 2) + '\n';
    const checkExpected = () => {
        const current = revision(fs.lstatSync(target, { bigint: true, throwIfNoEntry: false }));
        if (expected !== undefined && current !== expected)
            throw Error('共享记忆已变更，请刷新后重试');
    };
    try {
        if (!staged)
            fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
        checkExpected();
        commitTempFileSync(tmp, target, text, { mode: 0o600, allowInPlace: !staged, beforeInPlace: checkExpected });
    }
    catch (error) {
        if (!staged && error.code !== 'EEXIST') {
            try {
                fs.unlinkSync(tmp);
            }
            catch (cause) {
                fallbackChannel.publish('shared-memory:cleanup:writeJson.unlinkSync', cause);
            }
        }
        throw error;
    }
}
function indexFor(entries) {
    const fingerprints = entries.filter((e) => e.category === 'qzone').map(sightingFingerprint);
    return { version: 1, fingerprints };
}
async function legacyIndex(indexPath) {
    try {
        const stat = await fs.promises.lstat(indexPath);
        if (!stat.isFile() || stat.size > 64 * 1024)
            return null;
        const data = JSON.parse(await fs.promises.readFile(indexPath, 'utf8'));
        if (isRecord(data) && data.version === 1 && Array.isArray(data.fingerprints))
            return new Set(data.fingerprints);
    }
    catch (cause) {
        fallbackChannel.publish('shared-memory:lookup:legacyIndex', cause);
    }
    return null;
}
async function stage(target, data) {
    const tmp = temporaryPath(target);
    try {
        await fs.promises.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
        return tmp;
    }
    catch (error) {
        if (error.code !== 'EEXIST')
            await fs.promises.rm(tmp, { force: true });
        throw error;
    }
}
function enforceCapacity(entries, maxEntries) {
    const cap = Math.max(20, Number(maxEntries) || 120);
    // 配额隔离保护：群聊来源（group:*）最多只允许占用总容量的 40%（至少 8 条），
    // 彻底防止活跃大群高频记录趣事把主人的未置顶 owner 私密记忆挤出账本！
    const maxGroupPool = Math.max(8, Math.floor(cap * 0.4));
    const isGroupSourced = (e) => !e.pinned && /^(?:(?:qq|wechat):)?group:/i.test(String(e.source || ''));
    const groupItems = entries.filter(isGroupSourced).sort((a, b) => b.updatedAt - a.updatedAt);
    const keptGroupIds = new Set(groupItems.slice(0, maxGroupPool).map((e) => e.id));
    const poolFiltered = entries.filter((e) => !isGroupSourced(e) || keptGroupIds.has(e.id));
    if (poolFiltered.length <= cap) {
        return poolFiltered.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
    }
    const pinned = poolFiltered.filter((e) => e.pinned);
    const ownerUnpinned = poolFiltered
        .filter((e) => !e.pinned && e.visibility === 'owner')
        .sort((a, b) => b.updatedAt - a.updatedAt);
    const publicUnpinned = poolFiltered
        .filter((e) => !e.pinned && e.visibility !== 'owner')
        .sort((a, b) => b.updatedAt - a.updatedAt);
    // 容量满时优先淘汰公开/群聊未置顶条目，最大限度保护主人私密记忆
    const keepUnpinnedCount = Math.max(0, cap - pinned.length);
    const mergedUnpinned = [...ownerUnpinned, ...publicUnpinned].slice(0, keepUnpinnedCount);
    return [...pinned, ...mergedUnpinned]
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
        .slice(0, cap);
}
function createSharedStorage({ filePath = '', getConfig = () => DEFAULT_SHARED_MEMORY_CONFIG, } = {}) {
    if (!filePath)
        throw new Error('shared-memory filePath is required');
    const codec = createLedgerCodec(normalizeEntry, sightingFingerprint);
    const absolute = path.resolve(filePath);
    const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute;
    let seen;
    let loadedRevision;
    function committed(entries) {
        cache = entries;
        loadedRevision = undefined;
        seen = advanceGeneration(key);
    }
    let cache = null;
    /** 群聊来源写入限频窗口：source -> number[] (timestamps) */
    const groupWriteBuckets = new Map();
    const GROUP_WRITE_WINDOW_MS = 180_000;
    const GROUP_WRITE_MAX_PER_WINDOW = 2;
    const QZONE_SIGHTING_MAX_PER_WINDOW = 20;
    const indexPath = `${filePath}.qzone-index.json`;
    function readSightingIndex() {
        try {
            const stat = fs.lstatSync(indexPath);
            if (!stat.isFile() || stat.size > 64 * 1024)
                return null;
            const data = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
            if (isRecord(data) && data.version === 1 && Array.isArray(data.fingerprints))
                return new Set(data.fingerprints);
        }
        catch (cause) {
            /* 缺失或不可读的兼容索引不影响主账本 */
            fallbackChannel.publish('shared-memory:lookup:readSightingIndex.lstatSync', cause);
        }
        return null;
    }
    function loadAll(writing = false) {
        if (!writing && cache && seen === versions.get(key))
            return cache;
        try {
            const stat = fs.statSync(filePath, { bigint: true, throwIfNoEntry: false });
            const stamp = revision(stat);
            seen = versions.get(key) ?? advanceGeneration(key);
            if (cache && loadedRevision === stamp)
                return cache;
            const raw = stat ? parseLedger(fs.readFileSync(filePath, 'utf8')) : { entries: [], qzoneIndexVersion: 1 };
            cache = codec.decode(raw, readSightingIndex);
            loadedRevision = stamp;
        }
        catch (cause) {
            // Never overwrite an unreadable ledger, even if the backup fails.
            if (writing)
                throw cause;
            try {
                fs.copyFileSync(filePath, filePath + '.corrupt.' + Date.now() + '.bak', fs.constants.COPYFILE_EXCL);
            }
            catch (backupError) {
                fallbackChannel.publish('shared-memory:write:loadAll.copyFileSync', backupError);
            }
            cache = [];
            loadedRevision = undefined;
        }
        return cache;
    }
    function saveAll(entries) {
        if (!loadedRevision)
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
        writeJson(filePath, codec.encode(entries), loadedRevision);
        committed(entries);
        const index = indexFor(entries);
        if (index.fingerprints.length || fs.existsSync(indexPath)) {
            try {
                writeJson(indexPath, index);
            }
            catch (cause) {
                fallbackChannel.publish('shared-memory:write:saveAll.writeJson', cause);
            }
        }
    }
    async function prepare() {
        const st = await fs.promises.lstat(filePath, { bigint: true }).catch((error) => {
            if (error.code !== 'ENOENT')
                throw error;
            return undefined;
        });
        const stamp = revision(st);
        if (cache && loadedRevision === stamp)
            return { stamp, draft: codec, entries: cache };
        const draft = createLedgerCodec(normalizeEntry, sightingFingerprint);
        const raw = st ? parseLedger(await fs.promises.readFile(filePath, 'utf8')) : { entries: [], qzoneIndexVersion: 1 };
        const index = !isRecord(raw) || raw.qzoneIndexVersion == null ? await legacyIndex(indexPath) : null;
        const entries = draft.decode(raw, () => index);
        return { stamp, draft, entries };
    }
    async function publish(entries, { stamp, draft }, buckets) {
        if (!stamp)
            await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
        const main = await stage(filePath, draft.encode(entries));
        let index;
        try {
            const info = indexFor(entries);
            try {
                if (info.fingerprints.length || await fs.promises.lstat(indexPath).catch(() => null))
                    index = await stage(indexPath, info);
            }
            catch (cause) {
                fallbackChannel.publish('shared-memory:write:index-stage', cause);
            }
            // No await between checking the revision, replacing the ledger and
            // updating the in-process cache. Synchronous callers may have won.
            writeJson(filePath, null, stamp, main);
            committed(entries);
            for (const [source, bucket] of buckets)
                groupWriteBuckets.set(source, bucket);
            if (index) {
                try {
                    writeJson(indexPath, null, undefined, index);
                    index = undefined;
                }
                catch (cause) {
                    fallbackChannel.publish('shared-memory:write:index-swap', cause);
                }
            }
        }
        catch (error) {
            await fs.promises.rm(main, { force: true });
            throw error;
        }
        finally {
            if (index)
                await fs.promises.rm(index, { force: true })
                    .catch(error => fallbackChannel.publish('shared-memory:cleanup:index', error));
        }
    }
    return {
        key, prepare, publish, loadAll,
        getConfig,
        groupWriteBuckets,
        GROUP_WRITE_WINDOW_MS,
        GROUP_WRITE_MAX_PER_WINDOW,
        QZONE_SIGHTING_MAX_PER_WINDOW,
        enforceCapacity,
        inherit: codec.inherit,
        saveAll,
    };
}
function createMemoryQuery({ loadAll }) {
    /**
     * 按调用主体权限列出共享记忆：
     * - canReadOwner === true（桌面客户端 / 控制台 / 主人 QQ 私聊 / 主人 B 站私信）：可读 owner + public
     * - canReadOwner === false（公开 QQ 群聊 / 普通私聊）：物理过滤仅返回 public
     */
    function query({ canReadOwner = false, visibility = 'all', category = 'all', keyword = '', limit = 50, } = {}) {
        const all = loadAll();
        const rawKw = String(keyword || '').trim();
        const kw = rawKw.toLowerCase();
        const maxOut = Math.min(200, Math.max(1, Number(limit) || 50));
        const scopeFiltered = all.filter((item) => {
            if (!canReadOwner && item.visibility !== 'public')
                return false;
            if (visibility === 'owner' || visibility === 'public') {
                if (item.visibility !== visibility)
                    return false;
            }
            if (category && category !== 'all' && item.category !== category)
                return false;
            return true;
        });
        if (!kw) {
            scopeFiltered.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
            return {
                totalVisible: scopeFiltered.length,
                items: scopeFiltered.slice(0, maxOut).map((x) => ({ ...x })),
            };
        }
        // 混合检索：精确子串匹配排最前，同时通过 BM25 二元分词召回多词/近义相关记忆
        const exactHits = [];
        const exactIds = new Set();
        for (const item of scopeFiltered) {
            if (`${item.content} ${item.source} ${item.category}`.toLowerCase().includes(kw)) {
                exactHits.push(item);
                exactIds.add(item.id);
            }
        }
        exactHits.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
        const bm25Candidates = scopeFiltered.filter((item) => !exactIds.has(item.id));
        const bm25Hits = rankByBm25(bm25Candidates, rawKw, {
            getText: (it) => `${it.content} ${it.category} ${it.source}`,
            minScore: 0.12,
        }).map((r) => r.item);
        const combined = [...exactHits, ...bm25Hits];
        return {
            totalVisible: combined.length,
            items: combined.slice(0, maxOut).map((x) => ({ ...x })),
        };
    }
    return { query };
}
function createMemoryWriter({ getConfig, loadAll, groupWriteBuckets, GROUP_WRITE_WINDOW_MS, GROUP_WRITE_MAX_PER_WINDOW, QZONE_SIGHTING_MAX_PER_WINDOW, enforceCapacity, inherit, saveAll, }) {
    /**
     * 新增或去重更新共享记忆：
     * - 若 canWriteOwner === false（来自群聊），强制降级锁定为 visibility='public' 且禁止置顶；
     * - 任何 visibility='public' 内容若命中 SENSITIVE_RE（含本地路径/密钥），若允许写 owner 则自动转入 owner 私密层，否则直接拒绝！
     */
    function upsert({ content, visibility = 'owner', category = 'note', source = 'desktop', pinned = false, canWriteOwner = false, } = {}) {
        const cfg = normalizeSharedMemoryConfig(getConfig());
        if (cfg.enabled === false) {
            return { ok: false, skipped: true, reason: 'shared_memory_disabled' };
        }
        const cleaned = cleanText(content, 360, { untrusted: !canWriteOwner });
        if (!cleaned) {
            throw new Error('记忆内容不能为空');
        }
        let finalVis = visibility === 'public' ? 'public' : 'owner';
        if (!canWriteOwner) {
            if (!cfg.allowCatWritePublic) {
                throw new Error('当前已关闭群聊写入共享记忆权限');
            }
            finalVis = 'public';
        }
        let downgradedToOwner = false;
        if (finalVis === 'public' && SENSITIVE_RE.test(cleaned)) {
            if (canWriteOwner) {
                finalVis = 'owner';
                downgradedToOwner = true;
            }
            else {
                throw new Error('安全拦截：公开记忆不可包含本地路径或敏感凭据');
            }
        }
        const finalPinned = canWriteOwner ? Boolean(pinned) : false;
        const finalSource = cleanText(source || 'desktop', 48) || 'desktop';
        const finalCat = normalizeCategory(category, finalSource, canWriteOwner ? 'note' : 'group_fun');
        if (!canWriteOwner && finalCat === 'qzone' && finalSource !== 'qzone_plaza') {
            throw new Error('普通聊天会话不能写入空间见闻');
        }
        const now = Date.now();
        const list = [...loadAll(true)];
        const dupIdx = list.findIndex(
        // 空间动态与群聊可能恰好同文，不能通过去重改写彼此的来源和分类。
        (e) => e.visibility === finalVis &&
            (e.category === 'qzone') === (finalCat === 'qzone') &&
            e.content.toLowerCase() === cleaned.toLowerCase());
        let groupBucketForCommit = null;
        if (!canWriteOwner && dupIdx < 0) {
            const isInternalQzoneSighting = finalSource === 'qzone_plaza' && finalCat === 'qzone';
            const maxPerWindow = isInternalQzoneSighting ? QZONE_SIGHTING_MAX_PER_WINDOW : GROUP_WRITE_MAX_PER_WINDOW;
            const bucket = (groupWriteBuckets.get(finalSource) || []).filter((ts) => now - ts < GROUP_WRITE_WINDOW_MS);
            if (bucket.length >= maxPerWindow) {
                throw new Error(isInternalQzoneSighting ? '空间见闻短时间内写入过于频繁，请稍后再试' : '当前群聊短时间内记录共享记忆过于频繁，请稍后再记');
            }
            groupBucketForCommit = bucket;
        }
        let record;
        let updatedExisting = false;
        if (dupIdx >= 0) {
            updatedExisting = true;
            record = {
                ...list[dupIdx],
                category: finalCat,
                source: finalSource,
                pinned: finalPinned || list[dupIdx].pinned,
                updatedAt: now,
            };
            inherit(list[dupIdx], record);
            list[dupIdx] = record;
        }
        else {
            record = {
                id: `sm_${crypto.randomBytes(6).toString('hex')}`,
                visibility: finalVis,
                category: finalCat,
                content: cleaned,
                source: finalSource,
                pinned: finalPinned,
                createdAt: now,
                updatedAt: now,
            };
            list.unshift(record);
        }
        const trimmed = enforceCapacity(list, cfg.maxEntries);
        if (!trimmed.some((e) => e && e.id === record.id)) {
            const allPinned = trimmed.length >= cfg.maxEntries && trimmed.every((e) => e?.pinned);
            throw new Error(allPinned
                ? '共享记忆条目已达上限且全为置顶条目，无法写入新记忆'
                : '共享记忆条目已达容量上限（已被更高优先级的主人或置顶记忆占满），无法写入新的公开记忆');
        }
        saveAll(trimmed);
        if (groupBucketForCommit) {
            groupBucketForCommit.push(now);
            groupWriteBuckets.set(finalSource, groupBucketForCommit);
        }
        return {
            ok: true,
            entry: { ...record },
            updatedExisting,
            downgradedToOwner,
        };
    }
    return { upsert };
}
function createMemoryEditor({ getConfig, loadAll, saveAll, inherit }) {
    function updateById(id, patch = {}, { canWriteOwner = false } = {}) {
        const cfg = normalizeSharedMemoryConfig(getConfig());
        const targetId = String(id || '').trim();
        const list = [...loadAll(true)];
        const idx = list.findIndex((e) => e.id === targetId);
        if (idx < 0)
            throw new Error('未找到对应的共享记忆条目');
        const cur = list[idx];
        if (cur.visibility === 'owner' && !canWriteOwner) {
            throw new Error('无权修改主人私密记忆');
        }
        if (!canWriteOwner && (cur.category === 'qzone' || patch.category === 'qzone')) {
            throw new Error('普通聊天会话不能修改空间见闻');
        }
        if (!canWriteOwner && !cfg.allowCatWritePublic) {
            throw new Error('控制台已关闭聊天侧改写公开共享记忆权限');
        }
        const nextVis = patch.visibility !== undefined ? (patch.visibility === 'public' ? 'public' : 'owner') : cur.visibility;
        if (nextVis === 'owner' && !canWriteOwner) {
            throw new Error('无权设置为主人私密记忆');
        }
        const nextContent = patch.content !== undefined
            ? cleanText(patch.content, 360, { untrusted: !canWriteOwner })
            : cur.content;
        if (!nextContent)
            throw new Error('记忆内容不能为空');
        if (nextVis === 'public' && SENSITIVE_RE.test(nextContent)) {
            throw new Error('公开日常记忆不能包含疑似路径或凭据文本');
        }
        const updated = {
            ...cur,
            content: nextContent,
            visibility: nextVis,
            category: normalizeCategory(patch.category, cur.source, cur.category),
            pinned: patch.pinned !== undefined && canWriteOwner ? Boolean(patch.pinned) : cur.pinned,
            updatedAt: Date.now(),
        };
        inherit(cur, updated);
        list[idx] = updated;
        saveAll(list);
        return { ok: true, entry: { ...updated } };
    }
    function removeById(id, { canWriteOwner = false } = {}) {
        const targetId = String(id || '').trim();
        const list = loadAll(true);
        const hit = list.find((e) => e.id === targetId);
        if (!hit)
            return { ok: false, error: '未找到该记忆条目' };
        if (hit.visibility === 'owner' && !canWriteOwner) {
            return { ok: false, error: '无权删除主人私密记忆' };
        }
        const next = list.filter((e) => e !== hit);
        saveAll(next);
        return { ok: true, removed: { ...hit } };
    }
    function clear({ visibility = 'all', category = 'all', canWriteOwner = false } = {}) {
        if (!canWriteOwner)
            throw new Error('仅主人或控制台可批量清空共享记忆');
        if ((visibility !== 'all' && !SHARED_MEMORY_VISIBILITY.includes(visibility)) ||
            (category !== 'all' && !SHARED_MEMORY_CATEGORIES.includes(category))) {
            return { ok: false, removedCount: 0, error: '共享记忆筛选范围无效，未清空任何记录' };
        }
        const list = loadAll(true);
        const matchTarget = (e) => (visibility === 'all' || e.visibility === visibility) &&
            (category === 'all' || e.category === category);
        const next = list.filter((e) => !matchTarget(e));
        const removedCount = list.length - next.length;
        saveAll(next);
        return { ok: true, removedCount };
    }
    return { updateById, removeById, clear };
}
function createRouteWriter(store) {
    function mutate(apply) {
        return enqueue(store.key, async () => {
            const revision = await store.prepare();
            const buckets = new Map(store.groupWriteBuckets);
            let next;
            const draft = {
                ...store, groupWriteBuckets: buckets, inherit: revision.draft.inherit,
                loadAll: () => revision.entries,
                saveAll: (rows) => { next = rows; },
            };
            const result = apply({ ...createMemoryWriter(draft), ...createMemoryEditor(draft) });
            if (next)
                await store.publish(next, revision, buckets);
            return result;
        });
    }
    return {
        upsert: (...args) => mutate(api => api.upsert(...args)),
        updateById: (...args) => mutate(api => api.updateById(...args)),
        removeById: (...args) => mutate(api => api.removeById(...args)),
        clear: (...args) => mutate(api => api.clear(...args)),
    };
}
// Re-decoding a ledger creates fresh entry objects. Only tokenization depends
// on the text alone. Keep anonymous keys for the current ledger, never entry
// metadata, permissions or rankings (even if legacy IDs collide).
function createTokenKeys() {
    let previous;
    let keys = new Map();
    return (rows) => {
        if (previous?.deref() !== rows) {
            const next = new Map();
            for (const row of rows)
                next.set(row.content, keys.get(row.content) ?? {});
            keys = next;
            previous = new WeakRef(rows);
        }
        return (entry) => keys.get(entry.content);
    };
}
export function createSharedMemoryStore(options = {}) {
    const store = createSharedStorage(options);
    const tokenKeys = createTokenKeys();
    const memoryQuery = createMemoryQuery(store);
    const memoryWriter = createMemoryWriter(store);
    const memoryEditor = createMemoryEditor(store);
    const { getConfig, loadAll } = store;
    const { query } = memoryQuery;
    const { upsert } = memoryWriter;
    const { updateById, removeById, clear } = memoryEditor;
    /**
     * 生成唤醒注入提示词片段（严格按目标会话身份过滤可见性）
     * @param {{ isOwnerSession: boolean, isGroupSession: boolean }} ctx
     */
    function buildPromptInjection({ isOwnerSession = false, isGroupSession = false, contextQuery = '', onlyRelevant = false, } = {}) {
        const cfg = normalizeSharedMemoryConfig(getConfig());
        if (!cfg.enabled || cfg.promptInjectMax <= 0)
            return '';
        if (isOwnerSession && !cfg.injectOwnerPrivate)
            return '';
        if (isGroupSession && !cfg.injectGroupPublic)
            return '';
        if (!isOwnerSession && !isGroupSession)
            return '';
        const rows = loadAll();
        const getDocumentKey = tokenKeys(rows);
        const visiblePool = rows.filter((item) => {
            if (!isOwnerSession && item.visibility !== 'public')
                return false;
            return true;
        });
        if (!visiblePool.length)
            return '';
        const cleanQuery = String(contextQuery || '').trim();
        if (onlyRelevant && !cleanQuery)
            return '';
        const items = selectHybridMemories(visiblePool, {
            queryText: cleanQuery,
            limit: cfg.promptInjectMax,
            getText: (it) => it.content,
            getDocumentKey,
            isPinned: onlyRelevant ? () => false : (it) => Boolean(it.pinned),
            getTime: (it) => Number(it.updatedAt) || 0,
            ...(cleanQuery
                ? {
                    chitchatGate: true,
                    minEvidenceC: onlyRelevant ? 0.32 : 0.28,
                    skipRecencyFillOnNonEmptyQuery: true,
                }
                : {}),
        });
        if (!items.length)
            return '';
        const catLabel = {
            preference: '偏好/约定',
            event: '近期动态',
            note: '记忆',
            group_fun: '群聊见闻',
            qzone: '空间见闻',
        };
        const lines = items.map((it) => {
            const tag = it.visibility === 'owner' ? '[主人专属]' : '[公开日常]';
            const cName = catLabel[it.category] || '记忆';
            return `- ${tag}(${cName}) ${it.content}`;
        });
        const header = isOwnerSession
            ? '【跨端共享记忆（与桌面端、桌宠及主人私聊实时互通，可直接承接以下背景；当前聊天会话读写共享记忆请用 qq_shared_memory_list / qq_shared_memory_add，勿调 desktop_*；收到新科普/纠错答复“记好了”前请调 qq_shared_memory_add 落盘）】'
            : '【跨端日常记忆（仅公开日常部分，可自然融入群聊，勿刻意背诵；记录群聊趣事请用 qq_shared_memory_add，勿调 desktop_*）】';
        return `${header}\n${lines.join('\n')}\n\n`;
    }
    return {
        query,
        routeWrites: createRouteWriter(store),
        upsert,
        updateById,
        removeById,
        clear,
        buildPromptInjection,
    };
}
