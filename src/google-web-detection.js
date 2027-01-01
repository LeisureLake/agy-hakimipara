import { isIP } from 'node:net';
import { looksLikeImageBuffer } from './safe-fetch.js';

const ENDPOINT = 'https://vision.googleapis.com/v1/images:annotate';
// The request is JSON with inline base64. 6 MiB leaves room under the 10 MB JSON limit.
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_REPLY_CHARS = 900;

export class GoogleWebDetectionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GoogleWebDetectionError';
  }
}

function serviceError(code) {
  if ([7, 16, 401, 403].includes(code)) {
    return new GoogleWebDetectionError('Google 搜图未获授权，请管理员检查密钥和 Cloud Vision API 的启用状态。');
  }
  if ([8, 429].includes(code)) {
    return new GoogleWebDetectionError('Google 搜图请求受限，请稍后再试或检查配额。');
  }
  if ([3, 400].includes(code)) {
    return new GoogleWebDetectionError('Google 未接受搜图请求，请检查图片格式和密钥配置。');
  }
  return new GoogleWebDetectionError('Google 搜图暂时不可用，请稍后再试。');
}

async function readDetection(response) {
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw serviceError(response.status);
  }
  const tooLarge = new GoogleWebDetectionError('Google 搜图结果过大，请换张图片再试。');
  if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    void response.body?.cancel().catch(() => {});
    throw tooLarge;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) throw tooLarge;
    chunks.push(chunk);
  }
  const result = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))?.responses?.[0];
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw serviceError();
  if (result.error) throw serviceError(result.error.code);
  // An annotation with no results may omit webDetection entirely.
  return result.webDetection || {};
}

function cleanText(raw, key, limit) {
  if (typeof raw !== 'string' || (key && raw.includes(key))) return '';
  const value = raw.slice(0, 512)
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:amp|quot|apos|#39|nbsp);/gi, entity =>
      ({ '&amp;': '&', '&quot;': '"', '&apos;': "'", '&#39;': "'", '&nbsp;': ' ' })[entity.toLowerCase()])
    .replace(/&(?:#\w+|[a-z]+);/gi, ' ')
    .replace(/[\p{Cc}\p{Cf}<>\[\]]/gu, ' ')
    .replace(/@/g, '＠')
    .replace(/\s+/g, ' ').trim();
  if ((key && value.includes(key)) || /(?:[a-z]+:\/\/|www\.|CQ:)/i.test(value)) return '';
  return [...value].slice(0, limit).join('');
}

// Display only. Never follow links, resolve their hosts or forward the API key to them.
function resultUrl(raw, key) {
  if (typeof raw !== 'string' || raw.length > 400 || (key && raw.includes(key))
      || !/^https?:\/\//i.test(raw) || /[\s\p{Cc}\p{Cf}<>\[\]\\]/u.test(raw)) return '';
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/\.$/, '');
    if (url.username || url.password || url.port || isIP(host) || !host.includes('.')
        || /\.(localhost|local|internal|lan|home|arpa)$/i.test(host)) return '';
    url.hash = '';
    if (url.href.length > 400 || (key && url.href.includes(key))) return '';
    return url.href;
  } catch {
    return '';
  }
}

export function formatDetection(detection, key, limit, source) {
  const rows = field => Array.isArray(detection[field]) ? detection[field].slice(0, 20) : [];
  const hints = [...new Set([
    ...rows('bestGuessLabels').map(x => cleanText(x?.label, key, 30)),
    ...rows('webEntities').map(x => cleanText(x?.description, key, 30)),
  ].filter(Boolean))].slice(0, 3);
  let reply = hints.length ? source + ' · 可能相关：' + hints.join('、') : source;
  const seen = new Set();
  const note = '\n匹配结果仅供参考，无法确认首发出处。';
  const groups = [
    ['匹配网页', rows('pagesWithMatchingImages')],
    ['同图', rows('fullMatchingImages')],
    ['局部匹配', rows('partialMatchingImages')],
    ['相似图', rows('visuallySimilarImages')],
  ];
  // Keep a page and an image when both are available instead of filling the reply with mirrors.
  for (let round = 0; round < limit; round++) {
    for (const [label, items] of groups) {
      if (seen.size >= limit) break;
      while (items.length) {
        const item = items.shift();
        const url = resultUrl(item?.url, key);
        if (!url || seen.has(url)) continue;
        const title = cleanText(item.pageTitle, key, 52);
        const line = '\n' + label + (title ? ' · ' + title : '') + '\n' + url;
        if (reply.length + line.length + note.length > MAX_REPLY_CHARS) continue;
        reply += line;
        seen.add(url);
        break;
      }
    }
  }
  if (!seen.size && !hints.length) return null;
  return reply + (seen.size ? note : '\n没有找到可用的匹配链接，可以换一张更清晰的图片再试。');
}

export function validateSearchImage(buffer) {
  if (!Buffer.isBuffer(buffer) || !looksLikeImageBuffer(buffer)) {
    throw new GoogleWebDetectionError('请发送 JPEG、PNG、WebP 或 GIF 格式的图片。');
  }
  if (buffer.length > MAX_IMAGE_BYTES) throw new GoogleWebDetectionError('图片超过 6 MiB，请压缩后再试。');
}

export async function searchGoogleWeb({
  source = 'Google Cloud Vision',
  buffer, apiKey, timeoutMs = 15000, maxResults = 3, fetchImpl = globalThis.fetch,
} = {}) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!key || /\s/.test(key)) throw new GoogleWebDetectionError('请管理员先配置 Google 搜图密钥。');
  validateSearchImage(buffer);
  const limit = Math.min(10, Math.max(1, Math.round(Number(maxResults) || 3)));
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new GoogleWebDetectionError('Google 搜图超时，请稍后再试。'));
    }, Math.min(30000, Math.max(1, Math.round(Number(timeoutMs) || 15000))));
  });
  try {
    const response = await Promise.race([deadline, fetchImpl(ENDPOINT, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ requests: [{
        image: { content: buffer.toString('base64') },
        features: [{ type: 'WEB_DETECTION', maxResults: limit }],
      }] }),
    })]);
    const data = await Promise.race([deadline, readDetection(response)]);
    return formatDetection(data, key, limit, source)
      ?? source + ' 没有找到可用的匹配链接，可以换一张更清晰的图片再试。';
  } catch (error) {
    // Network errors and API error messages can contain secrets or request data.
    if (error instanceof GoogleWebDetectionError) throw error;
    throw serviceError();
  } finally {
    clearTimeout(timer);
  }
}
