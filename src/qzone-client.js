import { createQzoneServices } from './v5/qzone-client-services.js';
export { normalizeQzoneConfig, maskQzoneConfig, computeQzoneGtk, parseQzoneCookieString, } from './v5/qzone-client-services.js';
import { createFeedReader } from './v5/qzone-feed-reader.js';
import { createQzoneActions } from './v5/qzone-actions.js';
/**
 * QQ 空间（Qzone）说说发布、动态读取与互动客户端 (src/qzone-client.js)
 *
 * 设计要点：
 * - 物理级分组热插拔：默认 enabled=false（0 MCP 工具、0 Schema 开销）；开启后仅暴露单聚合工具 `qq_qzone`
 * - 多凭据通道：优先复用 OneBot v11 `get_cookies({ domain: "qzone.qq.com" })` 自动换算 `g_tk`，支持手动 Cookie 与外部 Webhook 网关兜底
 * - 纵深安全护栏：出站正文 `evaluateReplyGuard` + `SENSITIVE_RE`、配图白名单 `realpath` 校验、私聊记忆物理隔离、`state/qzone-state.json` 频控账本。
 */
export { DEFAULT_QZONE_CONFIG, normalizeQzoneUinList, normalizeQzoneActiveHours, isWithinQzoneActiveHours, isQzoneFriendAllowed, extractFeeds3JsItems, parseQzoneFriendFeedsPayload, parseQzoneJsonp, isAllowedQzoneImagePath, filterPublicSafeMemoriesForQzone, } from './v5/qzone-content.js';
export function createQzoneClient(options = {}) {
    const services = createQzoneServices(options);
    const { resolveCredentials, browseHistory, invalidateCookieCache, getLedgerSummary, peekPostWindow, clearLedgerPause, getStatusSnapshot, hasSeenFeed, hasFeedInteraction, hasUnconfirmedBrowse, hasBrowseReply, markFeedSeen, trackFeedForReplies, getTrackedFeeds, untrackFeed, hasRepliedComment, markCommentReplied, validateOutboundQzoneText, guardBrowseSend, } = services;
    const { listFeeds, listFriendFeeds, listFeedComments } = createFeedReader(services);
    const { publishEmotion, likeFeed, commentFeed, removeFeed } = createQzoneActions(services);
    async function executeAction(payload = {}, nowMs = Date.now()) {
        const act = String(payload?.action || 'status')
            .trim()
            .toLowerCase();
        if (act === 'status') {
            const snap = await getStatusSnapshot({ verifyCookie: true }, nowMs);
            return { ok: true, ...snap };
        }
        if (act === 'list_feeds' || act === 'feeds')
            return listFeeds(payload, nowMs);
        if (act === 'list_friend_feeds' || act === 'friend_feeds')
            return listFriendFeeds(payload, nowMs);
        if (act === 'publish' || act === 'post')
            return publishEmotion(payload, nowMs);
        if (act === 'like')
            return likeFeed(payload, nowMs);
        if (act === 'comment' || act === 'reply_comment')
            return commentFeed(payload, nowMs);
        if (act === 'list_comments')
            return listFeedComments(payload, nowMs);
        if (act === 'delete' || act === 'remove')
            return removeFeed(payload, nowMs);
        return {
            ok: false,
            statusCode: 400,
            reason: 'unknown_action',
            error: `不支持的 qq_qzone action: ${act}`,
        };
    }
    return {
        resolveCredentials,
        browseHistory,
        invalidateCookieCache,
        getLedgerSummary,
        peekPostWindow,
        clearLedgerPause,
        getStatusSnapshot,
        hasSeenFeed,
        hasFeedInteraction,
        hasUnconfirmedBrowse,
        hasBrowseReply,
        markFeedSeen,
        trackFeedForReplies,
        getTrackedFeeds,
        untrackFeed,
        hasRepliedComment,
        markCommentReplied,
        validateOutboundQzoneText,
        listFeeds,
        listFriendFeeds,
        listFeedComments,
        publishEmotion,
        likeFeed: guardBrowseSend('like', likeFeed),
        commentFeed: guardBrowseSend('comment', commentFeed),
        deleteFeed: removeFeed,
        executeAction,
    };
}
