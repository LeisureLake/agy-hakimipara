export const imageLimitDefaults = Object.freeze({
    maxImagesPerMinute: 2,
    maxImagesPerHour: 10,
    ownerMaxImagesPerMinute: null,
    ownerMaxImagesPerHour: null,
});
export function validImageLimit(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
export class ImageRateLimitError extends Error {
    retryAfterSeconds;
    _notSentOverWs;
    constructor(period, limit, retryAfterSeconds) {
        super(`生图和网图共用发送额度（每${period}最多 ${limit} 张），请在 ${retryAfterSeconds} 秒后重试。`);
        this.retryAfterSeconds = retryAfterSeconds;
        this._notSentOverWs = true;
    }
}
// Success times are chronological. If limits were lowered, more than one
// entry may need to expire. Both sliding windows must be clear before retry.
export function checkImageRateLimit(times, send = {}, owner = false, now = Date.now()) {
    const limit = (key, override) => owner && validImageLimit(override)
        ? override
        : validImageLimit(send[key])
            ? send[key]
            : imageLimitDefaults[key];
    const minute = limit('maxImagesPerMinute', send.ownerMaxImagesPerMinute);
    const hour = limit('maxImagesPerHour', send.ownerMaxImagesPerHour);
    const wait = (count, windowMs) => count && times.length >= count ? times[times.length - count] + windowMs - now : 0;
    const minWait = wait(minute, 60_000);
    const hourWait = wait(hour, 3_600_000);
    const seconds = Math.ceil(Math.max(minWait, hourWait) / 1000);
    if (seconds > 0) {
        const hourly = hourWait > minWait;
        throw new ImageRateLimitError(hourly ? '小时' : '分钟', hourly ? hour : minute, seconds);
    }
}
