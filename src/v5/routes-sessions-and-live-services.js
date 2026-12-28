export function requestSnapshot(ctx) {
    const cfg = ctx.cfg;
    const state = ctx.state;
    const currentMode = ctx.currentMode;
    const isAgyBackend = Boolean(ctx.isAgyBackend);
    const api = ctx.api;
    const ROOT = ctx.ROOT;
    const readConfigObject = ctx.readConfigObject;
    const atomicWriteJson = ctx.atomicWriteJson;
    const log = ctx.log;
    const appendActivity = ctx.appendActivity;
    const withTimeout = ctx.withTimeout;
    const unwrap = ctx.unwrap;
    const DSH_CONTROL_TIMEOUT_MS = ctx.DSH_CONTROL_TIMEOUT_MS;
    return {
        ctx,
        state,
        isAgyBackend,
        api,
        cfg,
        ROOT,
        readConfigObject,
        atomicWriteJson,
        log,
        appendActivity,
        withTimeout,
        unwrap,
        currentMode,
        DSH_CONTROL_TIMEOUT_MS,
    };
}
