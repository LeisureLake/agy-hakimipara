import { bindControl } from '../v5/console-turn.js';
import { sniffWakePromptIntents } from './wake-intents.js';
import { evaluateScopedMcpAccess, resolveTurnReadOnlyPolicy } from '../v5/turn-access-policy.js';
export async function readLiveStatus(api) {
    return api.getLiveStatusAsync?.() ?? api.getLiveStatus();
}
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
export function consoleReplyMode(ctx, target, group) {
    if (ctx.currentMode !== 'reserved2')
        return 'legacy';
    const opts = ctx.cfg.socialV2?.fastPath;
    const external = ['gemini-api', 'openai-compat', 'codex-cli'].includes(ctx.cfg.agy?.backendMode ?? '');
    if (group && (opts?.enabled !== false || external))
        return 'tags';
    const key = ctx.canonicalV2Key?.(target) || target;
    const lease = ctx.activeTurnReadOnlyLeases?.get?.(key);
    const access = evaluateScopedMcpAccess({
        boundKey: key, requestedKey: key, toolName: 'qq_send_message',
        scopedReadOnlyMcp: opts?.scopedReadOnlyMcp ?? 'auto',
        denyWritesWithoutLease: opts?.denyWritesWithoutLease !== false,
        turnPolicy: lease && lease.expiresAt > Date.now() ? lease : null,
    });
    return access.allowed ? 'tools' : 'quiet';
}
export function consoleSendGuide(mode, key, header, ctx) {
    const bound = ctx.isCliProcessIdentityBound?.() && !header.includes('【会话令牌】');
    const readGuide = bound ? '若需调用本会话只读工具，参数 key="' + key + '"，可省略 token。' : '';
    if (mode === 'tags')
        return readGuide + '本次控制台请求不消费群未读。<cat-reply> 或 <cat-silent/> 均须标明 seq="0"，发言仅输出 <cat-reply seq="0">独立正文</cat-reply>，否则输出 <cat-silent seq="0"/>。由宿主核验并投递一次，不调用文本发送工具。';
    if (mode === 'quiet')
        return '当前仅供内部参考，保持静默，不调用任何发送工具。';
    if (mode === 'legacy')
        return '如果不需要发言，请不要输出会对外发送的内容。';
    const token = bound ? '，可省略 token' : '并带上会话令牌';
    return '文本不会自动发出。确需发言时仅调用一次 qq_send_message 或 qq_reply，参数 key="' + key + '"' + token + '。';
}
export function consoleOptions(ctx, target, mode, group, authorized, adminText = '') {
    if (mode === 'legacy')
        return {};
    const key = ctx.canonicalV2Key?.(target) || target;
    const owner = ctx.activeTurnReadOnlyLeases ?? ctx;
    const lease = ctx.activeTurnReadOnlyLeases?.get?.(key);
    const token = ctx.getSocialV2State(target).agentToken;
    const role = ctx.resolveSessionRole?.(target);
    const expires = Date.now() + 300000;
    // Only derive action grants from the local administrator's input. Never from chat,
    // the model response, a background notice or a previous turn's categories.
    const actions = group && adminText ? resolveTurnReadOnlyPolicy({
        isGroup: true, scopedReadOnlyMcp: true, intentSniff: sniffWakePromptIntents({ contextQuery: adminText }),
    }).allowedCategories : [];
    return { consoleControl: bindControl(owner, { mode, key, actions, current: () => Date.now() < expires && authorized() && ctx.getSocialV2State(target).agentToken === token &&
                ctx.resolveSessionRole?.(target) === role && consoleReplyMode(ctx, target, group) === mode &&
                ((mode !== 'tools' && !actions.length) || lease === ctx.activeTurnReadOnlyLeases?.get?.(key))
        }) };
}
export function markSilentNotice(ctx, sessionId) {
    const id = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    const queue = ctx.social.silentTurns;
    queue.set(sessionId, [...(queue.get(sessionId) ?? []), { id, ts: Date.now() }]);
    return () => {
        const next = (queue.get(sessionId) ?? []).filter((x) => x.id !== id);
        if (next.length)
            queue.set(sessionId, next);
        else
            queue.delete(sessionId);
    };
}
