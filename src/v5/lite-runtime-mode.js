// A bridge process has one transport owner. Only a fresh boot can acquire
// different capabilities. In-place settings reloads must not resume old jobs.
let active;
let closing = false;
export function activateBridgeMode(lite) {
    if (active !== undefined || closing)
        throw Error('桥接进程已初始化运行模式');
    active = lite === true;
}
export function stopBridgeMode() {
    if (active !== undefined)
        closing = true;
}
export function allowsBackground() {
    return !closing && active !== true;
}
const suspended = new Set([
    '/api/generic/v1/message', '/api/wechat/action', '/api/wechat/whale/launcher/action',
    '/api/wechat/whale/refresh-contacts', '/api/pet/toggle', '/api/pet/open',
    '/api/pet/float-action', '/api/pet/events', '/api/pet/chat',
]);
export function suspendedByMode(pathname) {
    return !allowsBackground() && suspended.has(pathname);
}
export function runtimeModeStatus(value) {
    const saved = value === true;
    const lite = active === true;
    return { active: lite, saved, pending: saved !== lite, closing };
}
