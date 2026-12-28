import { fallbackChannel } from '../runtime-error-telemetry.js';
export { fallbackChannel };
/**
 * 创建 Bilibili 路由处理器。
 * @param {object} ctx
 */
export function createBiliServices(ctx, checkReply) {
    const { getCfg, ROOT, readConfigObject, atomicWriteJson, biliClient, BiliAuthError, normalizeBiliConfig, getBiliShareCandidates, isSessionAllowedInCurrentMode, biliRuntime, scheduleBiliWatch, triggerBiliRoamShare, getAllowedBiliMids, isOwnerAgentToken, resolveAgentTokenIdentity, verifyDesktopOwnerCall, resolveBiliStickerFilePath, SENSITIVE_RE, hasKnownTokenFragment = () => false, redactSensitiveText = (s) => String(s ?? ''), redactKnownTokensOnly = (s) => String(s ?? ''), appendActivity, log, } = ctx;
    const triggerBiliMcpRefresh = () => {
        const fn = ctx.refreshClientLsOnebotMcp ||
            ((opts) => import('../client-ls-runner.js').then((m) => m.refreshClientLsOnebotMcp?.(opts)));
        Promise.resolve(fn({ log, ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}) })).catch(() => {
            fallbackChannel.publish('routes.bilibili:fallback:refreshMcp');
        });
    };
    return {
        ctx,
        triggerBiliMcpRefresh,
        getCfg,
        ROOT,
        readConfigObject,
        atomicWriteJson,
        biliClient,
        BiliAuthError,
        normalizeBiliConfig,
        getBiliShareCandidates,
        isSessionAllowedInCurrentMode,
        biliRuntime,
        scheduleBiliWatch,
        triggerBiliRoamShare,
        getAllowedBiliMids,
        isOwnerAgentToken,
        resolveAgentTokenIdentity,
        verifyDesktopOwnerCall,
        resolveBiliStickerFilePath,
        SENSITIVE_RE,
        guardOutbound: (message) => {
            const hasLiveTok = Boolean(hasKnownTokenFragment(message));
            const guard = checkReply(message, { shouldAudit: true, hasKnownTokenFragment });
            return { hasLiveTok, guard };
        },
        redactSensitiveText,
        redactKnownTokensOnly,
        appendActivity,
        log,
    };
}
