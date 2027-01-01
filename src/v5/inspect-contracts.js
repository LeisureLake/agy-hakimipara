/** 多图同条消息紧凑内联原始字节总预算（78 KB raw ≈ 104 KB base64），留足余量防止触发 Antigravity 客户端 ~145 KB 截断落盘。 */
export const MULTI_IMAGE_INLINE_MCP_BYTES = 78 * 1024;
/**
 * 创建二代贴图、语音、长等待、工具日志、记忆、转发与媒体发送路由处理器。
 * @param {object} ctx - 共享桥接上下文
 */
export function resolveVideoCallerIsOwner(ctx, sessionKey, agentToken) {
    if (!agentToken && ctx.currentMode !== 'reserved2')
        return true;
    if (agentToken && typeof ctx.isOwnerAgentToken === 'function' && ctx.isOwnerAgentToken(agentToken))
        return true;
    if (typeof ctx.isOwnerChatSessionKey === 'function' && ctx.isOwnerChatSessionKey(sessionKey))
        return true;
    if (typeof ctx.isOwnerSessionKey === 'function' && ctx.isOwnerSessionKey(sessionKey))
        return true;
    return false;
}
export function expandForwardScopeKeys(ctx, rawKey, targetKey = '') {
    const seeds = [
        String(rawKey || '').trim(),
        String(targetKey || '').trim(),
        typeof ctx?.canonicalV2Key === 'function' ? String(ctx.canonicalV2Key(rawKey) || '').trim() : '',
        targetKey && typeof ctx?.canonicalV2Key === 'function' ? String(ctx.canonicalV2Key(targetKey) || '').trim() : '',
    ].filter(Boolean);
    const out = new Set(seeds);
    for (const k of seeds) {
        if (/^(?:group|private):/i.test(k)) {
            out.add(`qq:${k}`);
        }
        else if (/^qq:(?:group|private):/i.test(k)) {
            out.add(k.slice(3));
        }
    }
    return [...out];
}
export function limitMcpWait(backend, ms) {
    return ['client-ls', 'agy-cli'].includes(String(backend)) ? Math.min(ms, 150_000) : ms;
}
/** Only an authorized QQ route can fall back to verified network or archived media. */
export async function resolveMessageImages(ctx, key, kind, id, ref) {
    const local = ctx.findMessageMedia(key, ref);
    if (local?.length)
        return local;
    if (!/^(?:qq:)?(?:private|group):[1-9]\d*$/.test(key) || !/^-?[1-9]\d*$/.test(String(ref)) ||
        typeof ctx.resolveReplyInfo !== 'function')
        return [];
    const reply = await ctx.resolveReplyInfo(kind, id, ref, null, 'qq');
    return reply?.media ?? [];
}
