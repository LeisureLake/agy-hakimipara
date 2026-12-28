import { extractDouyinSecUid, isAllowedBrowserBinaryPath } from '../douyin-cdp.js';
export const DEFAULT_DOUYIN_CONFIG = Object.freeze({
    enabled: true,
    debugPort: 9322,
    browserPath: '',
    muteOnLaunch: true,
    silentMinimize: false,
    audioEnabled: true,
    allowedStartHour: 8,
    allowedEndHour: 23,
    sessionMinutes: 10,
    stepIntervalSec: 18,
    syncToSharedMemory: true,
    autoShareToGroup: false,
    allowedFriends: [],
    ownerSecUid: '',
    groupAtOnly: true,
    autoWatchSharedVideo: true,
    allowForwardVideo: false,
    dailyForwardLimit: 3,
    allowSparkGreeting: false,
    dailySparkLimit: 2,
    allowAutoReply: false,
    dailyReplyLimit: 20,
    replyPollIntervalSec: 25,
    allowPublicComment: false,
    dailyCommentLimit: 5,
});
function normalizeFriendList(raw) {
    const arr = Array.isArray(raw) ? raw : String(raw ?? '').split(/[,，\n\r]+/);
    const out = [];
    const seen = new Set();
    for (const item of arr) {
        const cleaned = cleanShortText(item, 40);
        if (!cleaned || seen.has(cleaned))
            continue;
        seen.add(cleaned);
        out.push(cleaned);
        if (out.length >= 10)
            break;
    }
    return out;
}
export function normalizeDouyinConfig(raw = {}) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const clampInt = (v, def, min, max) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
    };
    const rawBrowserPath = String(src.browserPath ?? '')
        .trim()
        .slice(0, 300);
    // 若指定了浏览器路径，必须符合白名单文件名或为空
    const safeBrowserPath = !rawBrowserPath || isAllowedBrowserBinaryPath(rawBrowserPath) ? rawBrowserPath : '';
    return {
        enabled: src.enabled !== false,
        debugPort: clampInt(src.debugPort, DEFAULT_DOUYIN_CONFIG.debugPort, 1024, 65535),
        browserPath: safeBrowserPath,
        muteOnLaunch: src.muteOnLaunch !== false,
        silentMinimize: src.silentMinimize === true,
        audioEnabled: src.audioEnabled !== false,
        allowedStartHour: clampInt(src.allowedStartHour, DEFAULT_DOUYIN_CONFIG.allowedStartHour, 0, 23),
        allowedEndHour: clampInt(src.allowedEndHour, DEFAULT_DOUYIN_CONFIG.allowedEndHour, 0, 23),
        sessionMinutes: clampInt(src.sessionMinutes, DEFAULT_DOUYIN_CONFIG.sessionMinutes, 1, 60),
        stepIntervalSec: clampInt(src.stepIntervalSec, DEFAULT_DOUYIN_CONFIG.stepIntervalSec, 8, 120),
        syncToSharedMemory: src.syncToSharedMemory !== false,
        autoShareToGroup: src.autoShareToGroup === true,
        allowedFriends: normalizeFriendList(src.allowedFriends),
        ownerSecUid: extractDouyinSecUid(src.ownerSecUid),
        groupAtOnly: src.groupAtOnly !== false,
        autoWatchSharedVideo: src.autoWatchSharedVideo !== false,
        allowForwardVideo: src.allowForwardVideo === true,
        dailyForwardLimit: clampInt(src.dailyForwardLimit, DEFAULT_DOUYIN_CONFIG.dailyForwardLimit, 1, 20),
        allowSparkGreeting: src.allowSparkGreeting === true,
        dailySparkLimit: clampInt(src.dailySparkLimit, DEFAULT_DOUYIN_CONFIG.dailySparkLimit, 1, 10),
        allowAutoReply: src.allowAutoReply === true,
        dailyReplyLimit: clampInt(src.dailyReplyLimit, DEFAULT_DOUYIN_CONFIG.dailyReplyLimit, 1, 100),
        replyPollIntervalSec: clampInt(src.replyPollIntervalSec, DEFAULT_DOUYIN_CONFIG.replyPollIntervalSec, 15, 180),
        allowPublicComment: src.allowPublicComment === true,
        dailyCommentLimit: clampInt(src.dailyCommentLimit, DEFAULT_DOUYIN_CONFIG.dailyCommentLimit, 1, 30),
    };
}
export function extractDouyinVideoId(urlOrId = '') {
    const s = String(urlOrId || '').trim();
    if (!s)
        return '';
    if (/^\d{6,30}$/.test(s))
        return s;
    const m = /\/video\/(\d{6,30})/i.exec(s) || /[?&]modal_id=(\d{6,30})/i.exec(s);
    return m ? m[1] : '';
}
/**
 * 获取当前北京时间的年-月-日及小时数。
 */
export function getBeijingDateParts(nowMs = Date.now()) {
    const shifted = new Date(Number(nowMs) + 8 * 3600_000);
    const yyyy = shifted.getUTCFullYear();
    const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(shifted.getUTCDate()).padStart(2, '0');
    return {
        dateStr: `${yyyy}-${mm}-${dd}`,
        hour: shifted.getUTCHours(),
        minute: shifted.getUTCMinutes(),
    };
}
/**
 * 校验当前北京时间是否处于允许刷抖音的时段窗口内（支持跨午夜，如 22 ~ 2）。
 */
export function isWithinBeijingWindow(cfg = DEFAULT_DOUYIN_CONFIG, nowMs = Date.now()) {
    const start = clampHour(cfg?.allowedStartHour, 8);
    const end = clampHour(cfg?.allowedEndHour, 23);
    const { hour } = getBeijingDateParts(nowMs);
    if (start === end)
        return true;
    if (start < end)
        return hour >= start && hour <= end;
    return hour >= start || hour <= end;
}
function clampHour(v, def) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(23, Math.max(0, Math.round(n))) : def;
}
export function cleanShortText(val, max = 140) {
    return String(val ?? '')
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max);
}
