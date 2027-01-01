import { formatDetection, GoogleWebDetectionError, validateSearchImage } from './google-web-detection.js';
import { proxyAwareFetch } from './system-proxy.js';

const TRACE = 'https://api.trace.moe/search?anilistInfo&cutBorders=1';
const SAUCE = 'https://saucenao.com/search.php';
const MAX_RESPONSE_BYTES = 1024 * 1024;
const post = (url, init) => proxyAwareFetch(url, init, { fallbackDirect: false });
const limit = n => Math.min(5, Math.max(1, Math.round(Number(n) || 3)));
const extension = buffer => ({ 137: 'png', 255: 'jpeg', 71: 'gif', 82: 'webp' })[buffer[0]];

// Bound decoded bytes even if the server omits Content-Length. Never forward
// server errors, request URLs, thumbnails or filenames into a QQ conversation.
async function readJson(response) {
  if (!response.ok || response.redirected || Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    void response.body?.cancel().catch(() => {});
    throw new Error();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) throw new Error();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
}

async function request({ fetchImpl = post, timeoutMs = 15000, current = () => true }, url, init) {
  if (!current()) return null;
  const source = url === TRACE ? 'trace.moe' : 'SauceNAO';
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error());
    }, Math.min(30000, Math.max(1, Number(timeoutMs) || 15000)));
  });
  try {
    const response = await Promise.race([deadline, fetchImpl(url, {
      ...init, method: 'POST', redirect: 'error', signal: controller.signal,
    })]);
    if (!current()) {
      controller.abort();
      void response.body?.cancel().catch(() => {});
      return null;
    }
    const data = await Promise.race([deadline, readJson(response)]);
    if (!current()) return null;
    if (url === TRACE) {
      if (data?.error || !Array.isArray(data?.result)) throw new Error();
      return data.result;
    }
    if (![0, '0'].includes(data?.header?.status) || !Array.isArray(data?.results)) throw new Error();
    return data.results;
  } catch {
    if (!current()) return null;
    throw new GoogleWebDetectionError(source + (controller.signal.aborted
      ? ' 搜图超时，请稍后再试。' : ' 搜图暂时不可用，请稍后再试。'));
  } finally {
    clearTimeout(timer);
  }
}

function sceneTitle({ anilist, similarity, episode, from }) {
  const names = anilist.title;
  const name = [names?.native, names?.romaji, names?.english].find(s => typeof s === 'string' && s.trim());
  const parts = [name || '动画', '相似度 ' + (similarity * 100).toFixed(1) + '%'];
  if (Number.isSafeInteger(episode) && episode > 0) parts.push('第 ' + episode + ' 集');
  if (Number.isFinite(from) && from >= 0 && from < 86400) {
    parts.push(Math.floor(from / 60) + ':' + String(Math.floor(from % 60)).padStart(2, '0'));
  }
  return parts.join(' · ');
}

export async function searchTraceMoe(options = {}) {
  const { buffer, maxResults } = options;
  validateSearchImage(buffer);
  // Anonymous search. Never attach a key belonging to another provider.
  const results = await request(options, TRACE, {
    headers: { 'Content-Type': 'image/' + extension(buffer) }, body: buffer,
  });
  if (!results) return null;
  const pagesWithMatchingImages = [];
  for (const scene of results.slice(0, 20)) {
    const anime = scene?.anilist;
    if (anime?.isAdult !== false || !Number.isSafeInteger(anime.id) || anime.id <= 0
        || !Number.isFinite(scene.similarity) || scene.similarity < 0.90 || scene.similarity > 1) continue;
    pagesWithMatchingImages.push({ url: 'https://anilist.co/anime/' + anime.id, pageTitle: sceneTitle(scene) });
  }
  const redaction = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
  return formatDetection({ pagesWithMatchingImages }, redaction, limit(maxResults), 'trace.moe · 动画场景候选');
}

// Only canonical HTTPS artwork pages from selected illustration indexes. Do not
// relay CDN images, arbitrary ext_urls, redirect parameters, or adult indexes.
function artworkUrl(index, raw, key) {
  if (typeof raw !== 'string' || raw.length > 400 || raw.includes(key)
      || !/^https:\/\//i.test(raw) || /[\s\\\p{Cc}\p{Cf}]/u.test(raw)) return '';
  let u;
  try { u = new URL(raw); } catch { return ''; }
  if (u.username || u.password || u.port) return '';
  const { hostname, pathname } = u;
  if (index === 5 && ['pixiv.net', 'www.pixiv.net'].includes(hostname)) {
    const id = pathname === '/member_illust.php' ? u.searchParams.get('illust_id')
      : /^\/(?:en\/)?artworks\/(\d+)\/?$/.exec(pathname)?.[1];
    if (/^[1-9]\d{0,14}$/.test(id)) return 'https://www.pixiv.net/artworks/' + id;
  }
  if (index === 8 && hostname === 'seiga.nicovideo.jp' && /^\/seiga\/im\d+$/.test(pathname)) return u.origin + pathname;
  if (index === 39 && ['www.artstation.com', 'artstation.com'].includes(hostname)
      && /^\/artwork\/[a-z0-9_-]+\/?$/i.test(pathname)) return u.origin + pathname;
  if (index === 34 && hostname === 'www.deviantart.com'
      && /^\/[a-z0-9_-]+\/art\/[a-z0-9_-]+-\d+\/?$/i.test(pathname)) return u.origin + pathname;
  return '';
}

export async function searchSauceNao(options = {}) {
  const { buffer, apiKey, maxResults } = options;
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!/^[\x21-\x7e]{1,256}$/.test(key)) throw new GoogleWebDetectionError('请管理员先配置 SauceNAO 密钥。');
  validateSearchImage(buffer);
  const ext = extension(buffer);
  // proxyAwareFetch serializes native FormData and sets the matching boundary.
  const body = new FormData();
  body.set('api_key', key);
  body.set('output_type', '2');
  body.set('hide', '3');
  body.set('db', '999');
  body.set('numres', '10');
  body.set('file', new Blob([buffer], { type: 'image/' + ext }), 'image.' + ext);
  const results = await request(options, SAUCE, { body });
  if (!results) return null;
  const pagesWithMatchingImages = [];
  for (const item of results.slice(0, 20)) {
    const { header, data } = item || {};
    if (![0, '0', false].includes(header?.hidden) || !Array.isArray(data?.ext_urls)) continue;
    if (data.isAdult || data.nsfw || (data.rating != null && !['safe', 's', 'general', 'g'].includes(data.rating))) continue;
    if (!['string', 'number'].includes(typeof header.index_id) || !/^(?:5|8|34|39)$/.test(header.index_id)) continue;
    if (!['string', 'number'].includes(typeof header.similarity)) continue;
    if (!/^\d{1,3}(?:\.\d+)?$/.test(header.similarity)) continue;
    const score = Number(header.similarity);
    if (score < 85 || score > 100) continue;
    const url = data.ext_urls.slice(0, 5).map(raw => artworkUrl(Number(header.index_id), raw, key)).find(Boolean);
    if (!url) continue;
    const title = [data.title, data.member_name || data.author_name || data.creator]
      .filter(s => typeof s === 'string' && s.trim()).join(' · ');
    if (/r[- ]?18|nsfw|explicit|成人向|成人限定/i.test(title)) continue;
    pagesWithMatchingImages.push({ url, pageTitle: '相似度 ' + score.toFixed(1) + '%' + (title ? ' · ' + title : '') });
  }
  return formatDetection({ pagesWithMatchingImages }, key, limit(maxResults), 'SauceNAO · 插画候选');
}
