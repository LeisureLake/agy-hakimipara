import crypto from 'node:crypto';
export function hashTextShort(text) {
    return crypto
        .createHash('sha1')
        .update(String(text || ''), 'utf8')
        .digest('hex')
        .slice(0, 12);
}
export function normalizeToFloat32(vec) {
    if (!Array.isArray(vec) || vec.length === 0)
        return null;
    const arr = new Float32Array(vec.length);
    let normSq = 0;
    for (let i = 0; i < vec.length; i += 1) {
        const v = Number(vec[i]);
        if (!Number.isFinite(v))
            return null;
        arr[i] = v;
        normSq += v * v;
    }
    if (normSq <= 0)
        return null;
    const inv = 1 / Math.sqrt(normSq);
    for (let i = 0; i < arr.length; i += 1)
        arr[i] = arr[i] * inv;
    return arr;
}
export function dotNormalized(a, b) {
    if (!a || !b || a.length !== b.length)
        return 0;
    let sum = 0;
    for (let i = 0; i < a.length; i += 1)
        sum += a[i] * b[i];
    return sum;
}
export function resolveActiveModel(cfg) {
    const sa = cfg?.semanticAux;
    if (!sa || sa.embeddingEnabled !== true)
        return '';
    if (sa.embeddingBackend === 'local-hash')
        return 'local-hash-256d';
    return String(sa.embeddingModel || 'text-embedding-3-small').trim();
}
export function currentVector(value, hash, expected) {
    return Array.isArray(value) && value.length > 0 && hash === expected;
}
export async function requestVector(client, text, timeoutMs) {
    const result = await client.embedText(text, { timeoutMs });
    return Array.isArray(result) ? result : Array.isArray(result?.vector) ? result.vector : null;
}
