import { formatDetection, GoogleWebDetectionError, imageExtension, readSearchJson, validateSearchImage } from './google-web-detection.js';
import { uploadHttpsOnce } from './system-proxy.js';
const TRACE = 'https://api.trace.moe/search?anilistInfo';
const SAUCE = 'https://saucenao.com/search.php';
const limit = (n) => Math.min(5, Math.max(1, Math.round(Number(n) || 3)));
function row(x) {
    return !!x && typeof x === 'object' && !Array.isArray(x);
}
function candidates(data, url) {
    if (!row(data))
        throw new Error();
    if (url === TRACE) {
        if (data.error || !Array.isArray(data.result))
            throw new Error();
        return data.result.slice(0, 20).filter(row);
    }
    if (!row(data.header) || (data.header.status !== 0 && data.header.status !== '0') || !Array.isArray(data.results))
        throw new Error();
    return data.results.slice(0, 20).filter(row);
}
async function request({ cutBorders: optionsCut, fetchImpl = uploadHttpsOnce, current = () => true, timeoutMs, signal }, url, init) {
    if (signal?.aborted || !current())
        return null;
    const source = url === TRACE ? 'trace.moe' : 'SauceNAO';
    const controller = new AbortController();
    const deadline = Promise.withResolvers();
    const stop = () => { controller.abort(); deadline.reject(new Error()); };
    const timer = setTimeout(stop, Math.min(30000, Math.max(1, Number(timeoutMs) || 15000)));
    signal?.addEventListener('abort', stop, { once: true });
    try {
        const response = Promise.resolve(fetchImpl(url === TRACE && optionsCut ? TRACE + '&cutBorders=1' : url, {
            ...init, method: 'POST', redirect: 'error', signal: controller.signal,
        })).then(res => {
            if (!current())
                controller.abort();
            return readSearchJson(res, controller.signal, 1024 * 1024);
        });
        const data = await Promise.race([deadline.promise, response]);
        return current() ? candidates(data, url) : null;
    }
    catch {
        if (signal?.aborted || !current())
            return null;
        throw new GoogleWebDetectionError(source + (controller.signal.aborted
            ? ' 搜图超时，请稍后再试。' : ' 搜图暂时不可用，请稍后再试。'));
    }
    finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
    }
}
function sceneTitle({ episode, from }, similarity, title) {
    const names = row(title) ? title : {};
    const name = [names.native, names.romaji, names.english].find(s => typeof s === 'string' && s.trim());
    const parts = [name || '动画', '相似度 ' + (similarity * 100).toFixed(1) + '%'];
    if (typeof episode === 'number' && Number.isSafeInteger(episode) && episode > 0)
        parts.push('第 ' + episode + ' 集');
    if (typeof from === 'number' && from >= 0 && from < 86400) {
        parts.push(Math.floor(from / 60) + ':' + String(Math.floor(from % 60)).padStart(2, '0'));
    }
    return parts.join(' · ');
}
function animeMatch(scene) {
    const { anilist: anime, similarity } = scene;
    if (!row(anime) || anime.isAdult !== false || typeof anime.id !== 'number' || !Number.isSafeInteger(anime.id) || anime.id <= 0)
        return [];
    if (typeof similarity !== 'number' || !(similarity >= 0.9 && similarity <= 1))
        return [];
    return [{ url: 'https://anilist.co/anime/' + anime.id, pageTitle: sceneTitle(scene, similarity, anime.title) }];
}
export async function searchTraceMoe(options = {}) {
    const { buffer, maxResults } = options;
    validateSearchImage(buffer);
    const results = await request(options, TRACE, {
        headers: { 'Content-Type': 'image/' + imageExtension(buffer) }, body: buffer,
    });
    if (!results)
        return null;
    const redaction = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
    return formatDetection({ pagesWithMatchingImages: results.flatMap(animeMatch) }, redaction, limit(maxResults), 'trace.moe · 动画场景候选');
}
function pixivPage(u) {
    const id = u.pathname === '/member_illust.php' ? u.searchParams.get('illust_id')
        : /^\/(?:en\/)?artworks\/(\d+)\/?$/.exec(u.pathname)?.[1];
    return id && /^[1-9]\d{0,14}$/.test(id) ? 'https://www.pixiv.net/artworks/' + id : '';
}
function canonicalPage(index, u) {
    const { hostname, pathname } = u;
    if (index === 5 && ['pixiv.net', 'www.pixiv.net'].includes(hostname))
        return pixivPage(u);
    if (index === 8 && hostname === 'seiga.nicovideo.jp' && /^\/seiga\/im\d+$/.test(pathname))
        return u.origin + pathname;
    if (index === 39 && ['www.artstation.com', 'artstation.com'].includes(hostname)
        && /^\/artwork\/[a-z0-9_-]+\/?$/i.test(pathname))
        return u.origin + pathname;
    if (index === 34 && hostname === 'www.deviantart.com'
        && /^\/[a-z0-9_-]+\/art\/[a-z0-9_-]+-\d+\/?$/i.test(pathname))
        return u.origin + pathname;
    return '';
}
function artworkUrl(index, raw, key) {
    if (typeof raw !== 'string' || raw.length > 400 || raw.includes(key)
        || !/^https:\/\/[^/@?#]+\//i.test(raw) || /[\s\\\p{Cc}\p{Cf}]/u.test(raw) || !URL.canParse(raw))
        return '';
    const u = new URL(raw);
    return u.username || u.password || u.port ? '' : canonicalPage(index, u);
}
function validScore(header) {
    const { hidden, similarity, index_id: index } = header;
    if (hidden !== 0 && hidden !== '0' && hidden !== false)
        return null;
    if ((typeof index !== 'string' && typeof index !== 'number') || !/^(?:5|8|34|39)$/.test(String(index)))
        return null;
    if ((typeof similarity !== 'string' && typeof similarity !== 'number') || !/^\d{1,3}(?:\.\d+)?$/.test(String(similarity)))
        return null;
    const score = Number(similarity);
    return score >= 85 && score <= 100 ? score : null;
}
function illustration({ header, data }, key) {
    if (!row(header) || !row(data) || !Array.isArray(data.ext_urls))
        return [];
    if (data.isAdult || data.nsfw || (data.rating != null && !['safe', 's', 'general', 'g'].some(r => r === data.rating)))
        return [];
    const score = validScore(header);
    if (!score)
        return [];
    const url = data.ext_urls.slice(0, 5).map(raw => artworkUrl(Number(header.index_id), raw, key)).find(Boolean);
    if (!url)
        return [];
    const title = [data.title, data.member_name || data.author_name || data.creator]
        .filter(s => typeof s === 'string' && s.trim()).join(' · ');
    if (/r[- ]?18|nsfw|explicit|成人向|成人限定/i.test(title))
        return [];
    return [{ url, pageTitle: '相似度 ' + score.toFixed(1) + '%' + (title ? ' · ' + title : '') }];
}
export async function searchSauceNao(options = {}) {
    const { buffer, apiKey, maxResults } = options;
    const key = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!/^[\x21-\x7e]{1,256}$/.test(key))
        throw new GoogleWebDetectionError('请管理员先配置 SauceNAO 密钥。');
    validateSearchImage(buffer);
    const ext = imageExtension(buffer);
    const body = new FormData();
    body.set('api_key', key);
    body.set('output_type', '2');
    body.set('hide', '3');
    body.set('db', '999');
    body.set('numres', '10');
    body.set('file', new Blob([buffer], { type: 'image/' + ext }), 'image.' + ext);
    const results = await request(options, SAUCE, { body });
    if (!results)
        return null;
    const pagesWithMatchingImages = results.flatMap(item => illustration(item, key));
    return formatDetection({ pagesWithMatchingImages }, key, limit(maxResults), 'SauceNAO · 插画候选');
}
