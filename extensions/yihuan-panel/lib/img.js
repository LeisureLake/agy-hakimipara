// 卡片里的图片：远程图 → data URL
//
// 为什么必须内联：核心的 card-render.js 会把页面里所有非 data:/about:/blob: 的请求
// 直接 cancel（防远程依赖把截图拖超时）。所以 <img src="https://…"> 一定是空白，
// 图必须在渲染前就取回来、缩好、变成 data URL 塞进 HTML。
//
// 缩放借 Electron 的 nativeImage（主进程同步可用，不需要开窗口）：
// 立绘原图 100KB+ 一张，抽卡图里十几张就是几 MB，缩到 96px 宽后每张 ~10KB。

import crypto from 'node:crypto';

let fetchImpl = (...a) => globalThis.fetch(...a);
let nativeImage = null;
let electronTried = false;

export function imgInit({ fetch: f } = {}) {
  if (typeof f === 'function') fetchImpl = f;
}

async function loadNativeImage() {
  if (electronTried) return nativeImage;
  electronTried = true;
  try {
    const mod = await import('electron');
    nativeImage = mod?.nativeImage ?? null;
  } catch {
    nativeImage = null;
  }
  return nativeImage;
}

const memo = new Map(); // url|width -> dataURL | null
const LIMIT = 6;
const MAX_DATA_URL = 120 * 1024; // 单张图上限定：超过就不塞（见函数注释）
const RAW_INLINE_MAX = 24 * 1024; // 没有 nativeImage 时，只有很小的图才原样内联
let running = 0;
const waiting = [];

function acquire() {
  if (running < LIMIT) {
    running += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiting.push(resolve));
}

function release() {
  running -= 1;
  const next = waiting.shift();
  if (next) {
    running += 1;
    next();
  }
}

function mimeOf(url) {
  const u = String(url).toLowerCase();
  if (u.endsWith('.webp')) return 'image/webp';
  if (u.endsWith('.jpg') || u.endsWith('.jpeg')) return 'image/jpeg';
  return 'image/png';
}

/**
 * 远程图 → data URL（缩到指定宽度）。
 * 拿不到 / 解不开 / 太大就返回 null，模板会用占位块，不会把整张卡片拖垮。
 * 「太大」的门槛是 120KB：正常缩到 88px 只有 10KB 左右；超过说明没缩成（没有 nativeImage
 * 时退回原始字节），这种一律不塞进 HTML —— 一张几 MB 的 data URL 会让渲染直接超时。
 */
export async function imageDataUrl(url, width = 96) {
  const src = String(url ?? '').trim();
  if (!src) return null;
  const key = `${src}|${width}`;
  if (memo.has(key)) return memo.get(key);

  await acquire();
  try {
    const res = await fetchImpl(src, { headers: { 'user-agent': 'okhttp/4.12.0' } });
    if (!res.ok) {
      memo.set(key, null);
      return null;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const ni = await loadNativeImage();
    if (ni && typeof ni.createFromBuffer === 'function') {
      const img = ni.createFromBuffer(buf);
      if (img && !img.isEmpty()) {
        const size = img.getSize();
        const out = size.width > width ? img.resize({ width, quality: 'good' }) : img;
        const dataUrl = out.toDataURL();
        const cap = width >= 200 ? 240 * 1024 : MAX_DATA_URL; // 大图（立绘）放宽
        if (dataUrl && dataUrl.startsWith('data:image/') && dataUrl.length <= cap) {
          memo.set(key, dataUrl);
          return dataUrl;
        }
      }
    }
    // 没有 Electron（headless）时兜底：只内联很小的图。
    // 门槛给得很紧（24KB）：原尺寸立绘 100KB+ 内联进去，一张卡几十张图就把 HTML 顶到几 MB，
    // data URL 导航会直接卡住。宁可显示占位块，也不要一张渲染超时的长图。
    if (buf.length <= RAW_INLINE_MAX) {
      const dataUrl = `data:${mimeOf(src)};base64,${buf.toString('base64')}`;
      if (dataUrl.length <= RAW_INLINE_MAX) {
        memo.set(key, dataUrl);
        return dataUrl;
      }
    }
    memo.set(key, null);
    return null;
  } catch {
    memo.set(key, null);
    return null;
  } finally {
    release();
  }
}

/** 批量取图，保持顺序；失败项为 null。 */
export async function imagesFor(urls, width = 96) {
  return Promise.all((urls || []).map((u) => imageDataUrl(u, width)));
}

export function imageCacheKey(seed) {
  return crypto.createHash('md5').update(String(seed), 'utf8').digest('hex').slice(0, 8);
}
