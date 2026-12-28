/**
 * 内置离线成语词典懒加载入口 (src/idiom-data.mjs)
 *
 * 词典数据采用 Node.js 原生 Brotli 压缩存储于同目录 `idiom-data.json.br`
 * （衍生自 pwxcoo/chinese-xinhua, MIT License，共 30,895 条，体积约 2.17 MB）。
 * 仅在首次调用 `getIdiomMap()` 时按需同步解压并构建无原型链字典（Object.create(null)），
 * 未开启成语解析功能时零启动解析开销、零常驻内存。
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
export const IDIOM_COUNT = 30895;
const DATA_BR_URL = new URL('./idiom-data.json.br', import.meta.url);
let cachedMap = null;
export function isIdiomMapLoaded() {
    return cachedMap !== null;
}
export function getIdiomMap() {
    if (cachedMap)
        return cachedMap;
    const brBuf = fs.readFileSync(DATA_BR_URL);
    const parsed = JSON.parse(zlib.brotliDecompressSync(brBuf).toString('utf8'));
    const safeMap = Object.create(null);
    if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
            if (k === '__proto__' || k === 'constructor' || k === 'prototype')
                continue;
            safeMap[k] = v;
        }
    }
    cachedMap = safeMap;
    return cachedMap;
}
