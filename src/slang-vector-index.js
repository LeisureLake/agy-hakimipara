// @ts-check
/**
 * 群聊黑话情境向量语义索引 (src/slang-vector-index.js)
 *
 * 复用现有 `semanticAux.embedText`（支持本地 Ollama / OpenAI 兼容 / local-hash）：
 * - 对已确认黑话的 `content + meaning + usage` 增量构建归一化 Float32Array 向量缓存；
 * - 持久化至 `<stateDir>/slang-embeddings.json`，按 sha1 内容指纹增量更新，每 25 条让出事件循环；
 * - 提供同步零阻塞 `getSlangVectorScoresSync(query)` 供唤醒提示词热路径使用，未开启或超时静默降级返回 null。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_QUERY_CACHE = 128;

function slangEmbedText(entry) {
  if (!entry || typeof entry !== 'object') return '';
  return [entry.content || '', entry.meaning || '', entry.usage || '']
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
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

function resolveActiveModel(cfg) {
  const sa = cfg?.semanticAux;
  if (!sa || sa.embeddingEnabled !== true) return '';
  if (sa.embeddingBackend === 'local-hash') return 'local-hash-256d';
  return String(sa.embeddingModel || 'text-embedding-3-small').trim();
}

export function createSlangVectorIndex({
  stateDir = '',
  indexFile = '',
  getCfg = () => ({}),
  semanticAux = null,
} = {}) {
  const filePath = indexFile
    ? path.resolve(String(indexFile))
    : (stateDir ? path.join(path.resolve(String(stateDir)), 'slang-embeddings.json') : '');

  let loadedSig = '';
  let loadedModel = '';
  let loadedDim = 0;
  /** @type {Array<{id: string, vec: Float32Array}>} */
  let loadedEntries = [];
  /** @type {Map<string, Float32Array>} */
  const queryVecCache = new Map();
  /** @type {Map<string, Promise<Float32Array | null>>} */
  const inFlight = new Map();
  /** @type {Promise<{processed: number, embedded: number, skipped: number, failed: number}> | null} */
  let syncInFlight = null;

  function reloadIndexIfNeeded() {
    if (!filePath) return false;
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
      if (sig === loadedSig) return loadedEntries.length > 0;
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const model = String(raw?.model || '').trim();
      const next = [];
      let dim = 0;
      if (raw?.items && typeof raw.items === 'object' && !Array.isArray(raw.items)) {
        for (const [id, vec] of Object.entries(raw.items)) {
          const norm = normalizeToFloat32(vec);
          if (!norm) continue;
          if (!dim) dim = norm.length;
          if (norm.length !== dim) continue;
          next.push({ id: String(id), vec: norm });
        }
      }
      loadedSig = sig;
      loadedModel = model;
      loadedDim = dim;
      loadedEntries = next;
      return loadedEntries.length > 0;
    } catch {
      loadedSig = '';
      loadedEntries = [];
      return false;
    }
  }

  function isReadyModel() {
    const active = resolveActiveModel(typeof getCfg === 'function' ? getCfg() : {});
    if (!active || !semanticAux || typeof semanticAux.embedText !== 'function') return '';
    if (!reloadIndexIfNeeded()) return '';
    if (loadedModel && loadedModel !== active) return '';
    return active;
  }

  function scoreWithVec(qVec) {
    if (!qVec || !loadedEntries.length || qVec.length !== loadedDim) return null;
    const out = new Map();
    for (const item of loadedEntries) {
      const sim = dotNormalized(qVec, item.vec);
      if (sim > 0) out.set(item.id, sim);
    }
    return out.size > 0 ? out : null;
  }

  async function querySlangVectorScores(query = '', { timeoutMs = 1200 } = {}) {
    const q = String(query || '').trim();
    if (!q) return null;
    const activeModel = isReadyModel();
    if (!activeModel) return null;
    const cacheKey = `${activeModel}\0${q.toLowerCase().slice(0, 160)}`;
    if (queryVecCache.has(cacheKey)) {
      const hit = queryVecCache.get(cacheKey);
      queryVecCache.delete(cacheKey);
      if (hit) queryVecCache.set(cacheKey, hit);
      return scoreWithVec(hit);
    }
    let pending = inFlight.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        try {
          const res = await semanticAux.embedText(q.slice(0, 240), {
            timeoutMs: Math.max(100, Math.min(5000, Number(timeoutMs) || 1200)),
          });
          const vec = Array.isArray(res) ? res : (Array.isArray(res?.vector) ? res.vector : null);
          const norm = normalizeToFloat32(vec);
          if (norm) {
            queryVecCache.set(cacheKey, norm);
            while (queryVecCache.size > MAX_QUERY_CACHE) {
              const oldest = queryVecCache.keys().next().value;
              if (oldest === undefined) break;
              queryVecCache.delete(oldest);
            }
          }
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
    return qVec ? scoreWithVec(qVec) : null;
  }

  function getSlangVectorScoresSync(query = '') {
    const q = String(query || '').trim();
    if (!q) return null;
    const activeModel = isReadyModel();
    if (!activeModel) return null;
    const cacheKey = `${activeModel}\0${q.toLowerCase().slice(0, 160)}`;
    if (queryVecCache.has(cacheKey)) {
      const hit = queryVecCache.get(cacheKey);
      queryVecCache.delete(cacheKey);
      if (hit) queryVecCache.set(cacheKey, hit);
      return scoreWithVec(hit);
    }
    void querySlangVectorScores(q, { timeoutMs: 1200 }).catch(() => {});
    return null;
  }

  async function syncMissingSlangEmbeddings(entries = [], { maxPerRun = 30, timeoutMs = 2000 } = {}) {
    if (!filePath || !Array.isArray(entries) || entries.length === 0) {
      return { processed: 0, embedded: 0, skipped: 0, failed: 0 };
    }
    const activeModel = resolveActiveModel(typeof getCfg === 'function' ? getCfg() : {});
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
          if (disk?.items && typeof disk.items === 'object' && !Array.isArray(disk.items)) Object.assign(existingItems, disk.items);
          if (disk?.hashes && typeof disk.hashes === 'object') Object.assign(existingHashes, disk.hashes);
        } catch {}
      }
      const limit = Math.max(1, Math.min(200, Number(maxPerRun) || 30));
      const toEmbed = [];
      let skipped = 0;
      for (const e of entries) {
        if (!e || e.status !== 'confirmed' || !e.id) continue;
        const text = slangEmbedText(e);
        if (!text) { skipped += 1; continue; }
        const h = hashTextShort(text);
        if (Array.isArray(existingItems[e.id]) && existingItems[e.id].length > 0 && existingHashes[e.id] === h) {
          skipped += 1;
          continue;
        }
        toEmbed.push({ id: String(e.id), text, hash: h });
        if (toEmbed.length >= limit) break;
      }
      if (toEmbed.length === 0) return { processed: 0, embedded: 0, skipped, failed: 0 };
      let embedded = 0;
      let failed = 0;
      for (let i = 0; i < toEmbed.length; i += 1) {
        if (i > 0 && i % 25 === 0) await new Promise((r) => setImmediate(r));
        const item = toEmbed[i];
        try {
          const res = await semanticAux.embedText(item.text, { timeoutMs: Math.max(200, Math.min(8000, Number(timeoutMs) || 2000)) });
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
          fs.writeFileSync(tmp, JSON.stringify({ model: activeModel, updatedAt: Date.now(), items: existingItems, hashes: existingHashes }), 'utf8');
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

  return {
    querySlangVectorScores,
    getSlangVectorScoresSync,
    syncMissingSlangEmbeddings,
    clearCache: () => {
      queryVecCache.clear();
      inFlight.clear();
      loadedSig = '';
      loadedEntries = [];
    },
  };
}
