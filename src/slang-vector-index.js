import { createVectorSync, createVectorQueries } from './v5/vector-index.js';
import { normalizeToFloat32, dotNormalized, resolveActiveModel, } from './v5/vector-math.js';
// @ts-check
/**
 * 群聊黑话情境向量语义索引 (src/slang-vector-index.js)
 *
 * 复用现有 `semanticAux.embedText`（支持本地 Ollama / OpenAI 兼容 / local-hash）：
 * - 对已确认黑话的 `content + meaning + usage` 增量构建归一化 Float32Array 向量缓存；
 * - 持久化至 `<stateDir>/slang-embeddings.json`，按 sha1 内容指纹增量更新，每 25 条让出事件循环；
 * - 提供同步零阻塞 `getSlangVectorScoresSync(query)` 供唤醒提示词热路径使用，未开启或超时静默降级返回 null。
 */
import fs from 'node:fs';
import path from 'node:path';
function slangEmbedText(entry) {
    if (!entry || typeof entry !== 'object')
        return '';
    return [entry.content || '', entry.meaning || '', entry.usage || '']
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 240);
}
export function createSlangVectorIndex({ stateDir = '', indexFile = '', getCfg = () => ({}), semanticAux = null, } = {}) {
    const filePath = indexFile
        ? path.resolve(String(indexFile))
        : stateDir
            ? path.join(path.resolve(String(stateDir)), 'slang-embeddings.json')
            : '';
    let loadedSig = '';
    let loadedModel = '';
    let loadedDim = 0;
    /** @type {Array<{id: string, vec: Float32Array}>} */
    let loadedEntries = [];
    function reloadIndexIfNeeded() {
        if (!filePath)
            return false;
        try {
            if (!fs.existsSync(filePath)) {
                loadedSig = '';
                loadedModel = '';
                loadedDim = 0;
                loadedEntries = [];
                return false;
            }
            const st = fs.statSync(filePath);
            const sig = `${st.mtimeMs}:${st.size}`;
            if (sig === loadedSig)
                return loadedEntries.length > 0;
            const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            const model = String(raw?.model || '').trim();
            const next = [];
            let dim = 0;
            if (raw?.items && typeof raw.items === 'object' && !Array.isArray(raw.items)) {
                for (const [id, vec] of Object.entries(raw.items)) {
                    const norm = normalizeToFloat32(vec);
                    if (!norm)
                        continue;
                    if (!dim)
                        dim = norm.length;
                    if (norm.length !== dim)
                        continue;
                    next.push({ id: String(id), vec: norm });
                }
            }
            loadedSig = sig;
            loadedModel = model;
            loadedDim = dim;
            loadedEntries = next;
            return loadedEntries.length > 0;
        }
        catch {
            loadedSig = '';
            loadedEntries = [];
            return false;
        }
    }
    function isReadyModel() {
        const active = resolveActiveModel(typeof getCfg === 'function' ? getCfg() : {});
        if (!active || !semanticAux || typeof semanticAux.embedText !== 'function')
            return '';
        if (!reloadIndexIfNeeded())
            return '';
        if (loadedModel && loadedModel !== active)
            return '';
        return active;
    }
    function scoreWithVec(qVec) {
        if (!qVec || !loadedEntries.length || qVec.length !== loadedDim)
            return null;
        const out = new Map();
        for (const item of loadedEntries) {
            const sim = dotNormalized(qVec, item.vec);
            if (sim > 0)
                out.set(item.id, sim);
        }
        return out.size > 0 ? out : null;
    }
    const queries = createVectorQueries(semanticAux, isReadyModel, scoreWithVec);
    const syncMissingSlangEmbeddings = createVectorSync(filePath, {
        reload: reloadIndexIfNeeded,
        model: () => loadedModel,
        refresh() {
            loadedSig = '';
            reloadIndexIfNeeded();
        },
    }, { getCfg, semanticAux }, {
        defaultLimit: 30,
        yieldEvery: 25,
        eligible: (e) => e.status === 'confirmed',
        textOf: slangEmbedText,
        diagnostic: (stage, action) => 'slang-vector-index:' + stage + ':syncMissingSlangEmbeddings.' + action,
    });
    return {
        querySlangVectorScores: queries.query,
        getSlangVectorScoresSync: queries.getSync,
        syncMissingSlangEmbeddings,
        clearCache() {
            queries.clear();
            loadedSig = '';
            loadedEntries = [];
        },
    };
}
