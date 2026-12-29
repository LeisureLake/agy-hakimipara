import { absolute, cleanText, publicWeiboStreams } from './social-video-format.js';
import { ssrfSafeRequest } from './public-video-request.js';
export function collectWeiboStatusDescriptor(status) {
    if (!status || typeof status !== 'object' || status.is_pay || status.is_drm)
        return null;
    let fid = '';
    for (const post of [status, status.retweeted_status]) {
        if (!post || typeof post !== 'object')
            continue;
        const streams = publicWeiboStreams(post, (value) => {
            const raw = value.trim();
            if (!/^(?:https?:)?\/\//i.test(raw))
                return '';
            return absolute(raw, 'https://weibo.com/');
        });
        if (!streams)
            continue;
        if (streams.fid) {
            fid ||= streams.fid;
            continue;
        }
        const title = cleanText(String(post.raw_text || post.text || post.page_info?.content2 || post.page_info?.page_title || ''));
        return {
            platform: 'weibo',
            title,
            author: String(post.user?.screen_name || '').trim(),
            durationSec: streams.durationSec,
            urls: streams.urls,
        };
    }
    return fid ? { fid } : null;
}
function unavailable() {
    throw new Error('未提供可用的公开微博视频');
}
function restricted(item) {
    const visibility = item.visible;
    if (visibility && typeof visibility === 'object' && 'type' in visibility && Number(visibility.type) !== 0)
        return true;
    return ['is_pay', 'is_drm', 'is_private', 'deleted', 'requires_login', 'is_deleted'].some(key => item[key] === true || Number(item[key]) > 0);
}
// Only a successful public post with incomplete metadata may use another public representation.
function inspectStatus(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        unavailable();
    const post = value;
    const parts = [post, post.retweeted_status].flatMap(item => [item, item?.page_info, item?.page_info?.media_info]);
    if (parts.some(item => item && restricted(item)))
        unavailable();
    return collectWeiboStatusDescriptor(post);
}
async function readPost(url, opts) {
    const response = await ssrfSafeRequest(url, { ...opts, maxBytes: 2 * 1024 * 1024, followRedirects: false });
    if (response.statusCode !== 200)
        throw new Error('微博公开内容不可用 (HTTP ' + response.statusCode + ')');
    return response.buffer.toString('utf8');
}
function detailStatus(html) {
    const metadata = /\$render_data\s*=\s*(\[[\s\S]*?\])\s*\[0\]\s*\|\|\s*\{\}/.exec(html);
    if (!metadata) {
        if (/<form[^>]*login|type=["']password|login_required|需要登录|仅自己可见/i.test(html))
            unavailable();
        return null;
    }
    const array = JSON.parse(metadata[1]);
    if (!Array.isArray(array) || !array.length)
        return null;
    return inspectStatus(array[0]?.status);
}
export async function resolvePublicWeiboStatus(id, opts) {
    const key = encodeURIComponent(id);
    const mobile = await readPost('https://m.weibo.cn/statuses/show?id=' + key, opts);
    const payload = JSON.parse(mobile);
    if (payload?.ok !== undefined && Number(payload.ok) !== 1)
        unavailable();
    const first = inspectStatus(payload?.data);
    if (first)
        return first;
    const detail = await readPost('https://m.weibo.cn/detail/' + key, opts);
    const embedded = detailStatus(detail);
    if (embedded)
        return embedded;
    const desktop = await readPost('https://weibo.com/ajax/statuses/show?id=' + key, opts);
    const record = JSON.parse(desktop);
    if (record?.error || record?.error_code || record?.ok === 0)
        unavailable();
    const last = inspectStatus(record);
    if (!last)
        throw new Error('公开微博未提供可用的视频地址');
    return last;
}
