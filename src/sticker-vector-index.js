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
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_QUERY_CACHE = 128;

function stickerEmbeddingText(entry) {
  if (!entry || typeof entry !== 'object') return '';
  return [
    entry.desc || entry.remark || '',
    entry.localNote || entry.note || '',
    entry.usage || '',
    ...(Array.isArray(entry.tags) ? entry.tags : []),
  ].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 240);
}

function hashTextShort(text) {
  return crypto.createHash('sha1').update(String(text || ''), 'utf8').digest('hex').slice(0, 12);
}

function normalizeToFloat32(vec) {
  if (!Array.isArray(vec) || vec.length === 0) return null;
  const arr = new Float32Array(vec.length);
  let normSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    const v = Number(vec[i]);
    if (!Number.isFinite(v)) return null;
    arr[i] = v;
    normSq += v * v;
  }
  if (normSq <= 0) return null;
  const inv = 1 / Math.sqrt(normSq);
  for (let i = 0; i < arr.length; i += 1) arr[i] *= inv;
  return arr;
}

function dotNormalized(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += a[i] * b[i];
  return sum;
}

function resolveActiveEmbeddingModel(cfg) {
  const sa = cfg?.semanticAux;
  if (!sa || sa.embeddingEnabled !== true) return '';
  if (sa.embeddingBackend === 'local-hash') return 'local-hash-256d';
  return String(sa.embeddingModel || 'text-embedding-3-small').trim();
}

export function createStickerVectorIndex({
  stateDir = '',
  indexFile = '',
  getCfg = () => ({}),
  semanticAux = null,
  log = () => {},
} = {}) {
  const filePath = indexFile
    ? path.resolve(String(indexFile))
    : (stateDir ? path.join(path.resolve(String(stateDir)), 'sticker-embeddings.json') : '');

  let loadedSig = '';
  let loadedModel = '';
  let loadedDim = 0;
  let loadedEntries = []; // [{ id: string, vec: Float32Array }]
  let loadedHashes = new Map(); // id -> textHash
  const queryVecCache = new Map(); // cacheKey -> Float32Array
  const inFlight = new Map(); // cacheKey -> Promise<Float32Array | null>
  let syncInFlight = null;

  function reloadIndexIfNeeded() {
    if (!filePath) return false;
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
      if (sig === loadedSig) return loadedEntries.length > 0;
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const model = String(raw?.model || '').trim();
      const nextEntries = [];
      let dim = 0;
      const pushVec = (id, vec) => {
        const cleanId = String(id || '').trim();
        if (!cleanId) return;
        const norm = normalizeToFloat32(vec);
        if (!norm) return;
        if (!dim) dim = norm.length;
        if (norm.length !== dim) return;
        nextEntries.push({ id: cleanId, vec: norm });
      };
      if (Array.isArray(raw?.items)) {
        for (const item of raw.items) pushVec(item?.id, item?.vector || item?.embedding);
      } else if (raw?.items && typeof raw.items === 'object') {
        for (const [id, vec] of Object.entries(raw.items)) pushVec(id, vec);
      } else if (raw?.vectors && typeof raw.vectors === 'object') {
        for (const [id, vec] of Object.entries(raw.vectors)) pushVec(id, vec);
      }
      loadedSig = sig;
      loadedModel = model;
      loadedDim = dim;
      loadedEntries = nextEntries;
      loadedHashes = new Map(
        raw?.hashes && typeof raw.hashes === 'object' ? Object.entries(raw.hashes) : [],
      );
      return loadedEntries.length > 0;
    } catch (err) {
      log(`[sticker-vector] 读取表情向量索引失败，已静默降级: ${err?.message ?? err}`);
      loadedSig = '';
      loadedModel = '';
      loadedDim = 0;
      loadedEntries = [];
      return false;
    }
  }

  function isReadyForActiveModel() {
    const cfg = typeof getCfg === 'function' ? getCfg() : {};
    const activeModel = resolveActiveEmbeddingModel(cfg);
    if (!activeModel || !semanticAux || typeof semanticAux.embedText !== 'function') return '';
    if (!reloadIndexIfNeeded()) return '';
    if (loadedModel && loadedModel !== activeModel) return '';
    return activeModel;
  }

  function scoreWithQueryVec(qVec) {
    if (!qVec || !loadedEntries.length || qVec.length !== loadedDim) return null;
    const scores = new Map();
    for (const item of loadedEntries) {
      const sim = dotNormalized(qVec, item.vec);
      if (sim > 0) scores.set(item.id, sim);
    }
    return scores.size > 0 ? scores : null;
  }

  function getCachedQueryVec(cacheKey) {
    if (!queryVecCache.has(cacheKey)) return null;
    const val = queryVecCache.get(cacheKey);
    queryVecCache.delete(cacheKey);
    queryVecCache.set(cacheKey, val);
    return val;
  }

  function setCachedQueryVec(cacheKey, vec) {
    queryVecCache.delete(cacheKey);
    queryVecCache.set(cacheKey, vec);
    while (queryVecCache.size > MAX_QUERY_CACHE) {
      const oldest = queryVecCache.keys().next().value;
      if (oldest === undefined) break;
      queryVecCache.delete(oldest);
    }
  }

  async function queryStickerVectorScores(query = '', { timeoutMs = 1200 } = {}) {
    const q = String(query || '').trim();
    if (!q) return null;
    const activeModel = isReadyForActiveModel();
    if (!activeModel) return null;
    const cacheKey = `${activeModel}\0${q.toLowerCase().slice(0, 160)}`;
    const cached = getCachedQueryVec(cacheKey);
    if (cached) return scoreWithQueryVec(cached);

    let pending = inFlight.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        try {
          const res = await semanticAux.embedText(q.slice(0, 240), {
            timeoutMs: Math.max(100, Math.min(5000, Number(timeoutMs) || 1200)),
          });
          const vec = Array.isArray(res) ? res : (Array.isArray(res?.vector) ? res.vector : null);
          const norm = normalizeToFloat32(vec);
          if (norm) setCachedQueryVec(cacheKey, norm);
          return norm;
        } catch {
          return null;
        } finally {
          inFlight.delete(cacheKey);
        }
      })();
      inFlight.set(cacheKey, pending);
    }
    const qVec = await pending;
    return qVec ? scoreWithQueryVec(qVec) : null;
  }

  function getStickerVectorScoresSync(query = '') {
    const q = String(query || '').trim();
    if (!q) return null;
    const activeModel = isReadyForActiveModel();
    if (!activeModel) return null;
    const cacheKey = `${activeModel}\0${q.toLowerCase().slice(0, 160)}`;
    const cached = getCachedQueryVec(cacheKey);
    if (cached) return scoreWithQueryVec(cached);
    // 热路径零阻塞：未命中时后台异步预热，本次直接回退原词法逻辑
    void queryStickerVectorScores(q, { timeoutMs: 1200 }).catch(() => {});
    return null;
  }

  async function syncMissingStickerEmbeddings(entries = [], { maxPerRun = 20, timeoutMs = 2000 } = {}) {
    if (!filePath || !Array.isArray(entries) || entries.length === 0) {
      return { processed: 0, embedded: 0, skipped: 0, failed: 0 };
    }
    const cfg = typeof getCfg === 'function' ? getCfg() : {};
    const activeModel = resolveActiveEmbeddingModel(cfg);
    if (!activeModel || !semanticAux || typeof semanticAux.embedText !== 'function') {
      return { processed: 0, embedded: 0, skipped: 0, failed: 0 };
    }
    if (syncInFlight) return syncInFlight;
    const run = (async () => {
      await Promise.resolve();
      reloadIndexIfNeeded();
        const existingItems = Object.create(null);
        const existingHashes = Object.create(null);
        if (loadedModel === activeModel && fs.existsSync(filePath)) {
          try {
            const disk = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            if (disk?.items && typeof disk.items === 'object' && !Array.isArray(disk.items)) {
              Object.assign(existingItems, disk.items);
            }
            if (disk?.hashes && typeof disk.hashes === 'object') {
              Object.assign(existingHashes, disk.hashes);
            }
          } catch {}
        }
        const limit = Math.max(1, Math.min(200, Number(maxPerRun) || 20));
        const toEmbed = [];
        let skipped = 0;
        for (const e of entries) {
          if (!e || e.disabled === true || !e.id) continue;
          const text = stickerEmbeddingText(e);
          if (!text) { skipped += 1; continue; }
          const h = hashTextShort(text);
          if (Array.isArray(existingItems[e.id]) && existingItems[e.id].length > 0 && existingHashes[e.id] === h) {
            skipped += 1;
            continue;
          }
          toEmbed.push({ id: String(e.id), text, hash: h });
          if (toEmbed.length >= limit) break;
        }
        if (toEmbed.length === 0) {
          return { processed: 0, embedded: 0, skipped, failed: 0 };
        }
        let embedded = 0;
        let failed = 0;
        for (const item of toEmbed) {
          try {
            const res = await semanticAux.embedText(item.text, {
              timeoutMs: Math.max(200, Math.min(8000, Number(timeoutMs) || 2000)),
            });
            const vec = Array.isArray(res) ? res : (Array.isArray(res?.vector) ? res.vector : null);
            if (Array.isArray(vec) && vec.length > 0) {
              existingItems[item.id] = vec.map((n) => Number(Number(n).toFixed(6)) || 0);
              existingHashes[item.id] = item.hash;
              embedded += 1;
            } else {
              failed += 1;
            }
          } catch {
            failed += 1;
          }
        }
        if (embedded > 0) {
          fs.mkdirSync(path.dirname(filePath), { recursive: true });
          const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
          try {
            fs.writeFileSync(tmp, JSON.stringify({
              model: activeModel,
              updatedAt: Date.now(),
              items: existingItems,
              hashes: existingHashes,
            }), 'utf8');
            fs.renameSync(tmp, filePath);
          } finally {
            try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
          }
          loadedSig = '';
          reloadIndexIfNeeded();
        }
        return { processed: toEmbed.length, embedded, skipped, failed };
    })().finally(() => {
      if (syncInFlight === run) syncInFlight = null;
    });
    syncInFlight = run;
    return run;
  }

  function getStats(entries = []) {
    const cfg = typeof getCfg === 'function' ? getCfg() : {};
    const activeModel = resolveActiveEmbeddingModel(cfg);
    if (!activeModel) {
      return { enabled: false, model: '', totalStickers: Array.isArray(entries) ? entries.length : 0, embeddedStickers: 0, missingStickers: Array.isArray(entries) ? entries.length : 0 };
    }
    reloadIndexIfNeeded();
    const list = Array.isArray(entries) ? entries.filter((e) => e && e.disabled !== true && e.id) : [];
    const embeddedIds = new Set(loadedModel === activeModel ? loadedEntries.map((x) => x.id) : []);
    let embeddedStickers = 0;
    for (const e of list) {
      if (embeddedIds.has(String(e.id))) embeddedStickers += 1;
    }
    return {
      enabled: true,
      model: activeModel,
      totalStickers: list.length,
      embeddedStickers,
      missingStickers: Math.max(0, list.length - embeddedStickers),
    };
  }

  return {
    queryStickerVectorScores,
    getStickerVectorScoresSync,
    syncMissingStickerEmbeddings,
    getStats,
    clearCache: () => {
      queryVecCache.clear();
      inFlight.clear();
      loadedSig = '';
      loadedEntries = [];
      loadedHashes.clear();
    },
  };
}
