import { createVectorSync, createVectorQueries } from './v5/vector-index.js';
import { normalizeToFloat32, dotNormalized, resolveActiveModel, } from './v5/vector-math.js';
/**
 * 表情包本地向量语义索引与 LRU 查询缓存 (src/sticker-vector-index.js)
 *
 * 复用现有 `semanticAux`（OpenAI 兼容 `/embeddings` 或 local-hash），零额外第三方依赖：
 * - 读取 `<stateDir>/sticker-embeddings.json` 并按文件 mtimeMs:size 自动热重载，常驻归一化 Float32Array 缓存；
 * - 维护 128 条 query 向量 LRU 缓存与 in-flight 去重；
 * - 任何配置未开启、索引缺失、模型不匹配或请求超时场景均静默降级返回 null，绝不阻塞聊天主链路；
 * - 提供异步 `queryStickerVectorScores(query, { timeoutMs })`（供 `/api/socialV2/sticker-list`）与
 *   同步零阻塞 `getStickerVectorScoresSync(query)`（供唤醒提示词热路径，未命中时后台预热）。
 */
import fs from 'node:fs';
import path from 'node:path';
function stickerEmbeddingText(entry) {
    if (!entry || typeof entry !== 'object')
        return '';
    return [
        entry.desc || entry.remark || '',
        entry.localNote || entry.note || '',
        entry.usage || '',
        ...(Array.isArray(entry.tags) ? entry.tags : []),
    ]
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 240);
}
export function createStickerVectorIndex({ stateDir = '', indexFile = '', getCfg = () => ({}), semanticAux = null, log = () => { }, } = {}) {
    const filePath = indexFile
        ? path.resolve(String(indexFile))
        : stateDir
            ? path.join(path.resolve(String(stateDir)), 'sticker-embeddings.json')
            : '';
    let loadedSig = '';
    let loadedModel = '';
    let loadedDim = 0;
    let loadedEntries = []; // [{ id: string, vec: Float32Array }]
    function reloadIndexIfNeeded() {
        if (!filePath)
            return false;
        try {
            if (!fs.existsSync(filePath)) {
                if (loadedSig) {
                    loadedSig = '';
                    loadedModel = '';
                    loadedDim = 0;
                    loadedEntries = [];
                }
                return false;
            }
            const st = fs.statSync(filePath);
            const sig = `${st.mtimeMs}:${st.size}`;
            if (sig === loadedSig)
                return loadedEntries.length > 0;
            const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            const model = String(raw?.model || '').trim();
            const nextEntries = [];
            let dim = 0;
            const pushVec = (id, vec) => {
                const cleanId = String(id || '').trim();
                if (!cleanId)
                    return;
                const norm = normalizeToFloat32(vec);
                if (!norm)
                    return;
                if (!dim)
                    dim = norm.length;
                if (norm.length !== dim)
                    return;
                nextEntries.push({ id: cleanId, vec: norm });
            };
            if (Array.isArray(raw?.items)) {
                for (const item of raw.items)
                    pushVec(item?.id, item?.vector || item?.embedding);
            }
            else if (raw?.items && typeof raw.items === 'object') {
                for (const [id, vec] of Object.entries(raw.items))
                    pushVec(id, vec);
            }
            else if (raw?.vectors && typeof raw.vectors === 'object') {
                for (const [id, vec] of Object.entries(raw.vectors))
                    pushVec(id, vec);
            }
            loadedSig = sig;
            loadedModel = model;
            loadedDim = dim;
            loadedEntries = nextEntries;
            return loadedEntries.length > 0;
        }
        catch (err) {
            log(`[sticker-vector] 读取表情向量索引失败，已静默降级: ${err instanceof Error ? err.message : String(err)}`);
            loadedSig = '';
            loadedModel = '';
            loadedDim = 0;
            loadedEntries = [];
            return false;
        }
    }
    function isReadyForActiveModel() {
        const cfg = typeof getCfg === 'function' ? getCfg() : {};
        const activeModel = resolveActiveModel(cfg);
        if (!activeModel || !semanticAux || typeof semanticAux.embedText !== 'function')
            return '';
        if (!reloadIndexIfNeeded())
            return '';
        if (loadedModel && loadedModel !== activeModel)
            return '';
        return activeModel;
    }
    function scoreWithQueryVec(qVec) {
        if (!qVec || !loadedEntries.length || qVec.length !== loadedDim)
            return null;
        const scores = new Map();
        for (const item of loadedEntries) {
            const sim = dotNormalized(qVec, item.vec);
            if (sim > 0)
                scores.set(item.id, sim);
        }
        return scores.size > 0 ? scores : null;
    }
    function getStats(entries = []) {
        const cfg = typeof getCfg === 'function' ? getCfg() : {};
        const activeModel = resolveActiveModel(cfg);
        if (!activeModel) {
            return {
                enabled: false,
                model: '',
                totalStickers: Array.isArray(entries) ? entries.length : 0,
                embeddedStickers: 0,
                missingStickers: Array.isArray(entries) ? entries.length : 0,
            };
        }
        reloadIndexIfNeeded();
        const list = Array.isArray(entries) ? entries.filter((e) => e && e.disabled !== true && e.id) : [];
        const embeddedIds = new Set(loadedModel === activeModel ? loadedEntries.map((x) => x.id) : []);
        let embeddedStickers = 0;
        for (const e of list) {
            if (embeddedIds.has(String(e.id)))
                embeddedStickers += 1;
        }
        return {
            enabled: true,
            model: activeModel,
            totalStickers: list.length,
            embeddedStickers,
            missingStickers: Math.max(0, list.length - embeddedStickers),
        };
    }
    const queries = createVectorQueries(semanticAux, isReadyForActiveModel, scoreWithQueryVec);
    const syncMissingStickerEmbeddings = createVectorSync(filePath, {
        reload: reloadIndexIfNeeded,
        model: () => loadedModel,
        refresh() {
            loadedSig = '';
            reloadIndexIfNeeded();
        },
    }, { getCfg, semanticAux }, {
        defaultLimit: 20,
        eligible: (e) => e.disabled !== true,
        textOf: stickerEmbeddingText,
        diagnostic: (stage, action) => 'sticker-vector-index:' + stage + ':syncMissingStickerEmbeddings.' + action,
    });
    return {
        queryStickerVectorScores: queries.query,
        getStickerVectorScoresSync: queries.getSync,
        syncMissingStickerEmbeddings,
        getStats,
        clearCache() {
            queries.clear();
            loadedSig = '';
            loadedEntries = [];
        },
    };
}
