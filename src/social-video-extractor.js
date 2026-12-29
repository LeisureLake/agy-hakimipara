import { fallbackChannel } from './runtime-error-telemetry.js';
/** Standalone entry. This binding points straight to the anonymous public media path. */
export { DEFAULT_MAX_EXTRACT_VIDEO_BYTES, SOCIAL_VIDEO_LINK_RE, parseDirectVideoExtractCommand, extractFirstVideoCandidateUrl, isSsrfBlockedError, validatePublicTargetUrl, ssrfSafeRequest, sniffVideoContainer, extractPublicVideo as extractVideoFromSocialUrl, } from './v5/public-video-engine.js';
function readPostLink(source, depth) {
    const empty = { fid: '', statusId: '' };
    if (depth > 4)
        return empty;
    let url;
    try {
        url = new URL(source);
    }
    catch {
        return empty;
    }
    const embedded = url.searchParams.get('url') || url.searchParams.get('u') || '';
    if (/^https?:\/\//i.test(embedded) && embedded !== source) {
        const inner = readPostLink(embedded, depth + 1);
        if (inner.fid || inner.statusId)
            return inner;
    }
    let location = url.pathname + url.search;
    try {
        location = decodeURIComponent(location);
    }
    catch (cause) {
        fallbackChannel.publish('social-video-extractor:lookup:readPostLink.decodeURIComponent', cause);
    }
    const fid = /(\d{4}:[0-9a-zA-Z]{10,40})/.exec(location)?.[1];
    if (fid)
        return { fid, statusId: '' };
    const detail = /\/(?:detail|status|statuses)\/([0-9A-Za-z]{6,24})/.exec(url.pathname)?.[1];
    if (detail)
        return { fid: '', statusId: detail };
    const post = /^\/(?:u\/)?\d+\/([0-9A-Za-z]{6,24})(?:\/|$)/.exec(url.pathname)?.[1];
    if (post && !/^(?:profile|home|fans|follow)$/i.test(post))
        return { fid: '', statusId: post };
    return empty;
}
export function parseWeiboUrlIdentifiers(urlStr = '') {
    return readPostLink(urlStr, 0);
}
