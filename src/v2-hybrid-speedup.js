/**
 * 二代混合极速回复、统一出站防泄露守卫、动态域限只读 MCP、宿主 `<lookup/>` 代查、意图懒加载与弹性预洗白轮转引擎
 * (src/v2-hybrid-speedup.js)
 *
 * 核心能力：
 * 1. 混合双轨单轮极速出站信封解析 (`parseV2FastEnvelope`)：支持 `<cat-reply>` / `<cat-silent/>` / `<lookup/>`
 *    （同时兼容 `<reply>` / `<silent/>`），无需工具往返即可 1 轮完成发言+配表情+推进已读水位；
 * 2. 宿主只读代查闭环 (`executeHostLookup`)：模型输出 `<lookup type="memory|history|wiki|slang" query="..."/>` 时，
 *    宿主在本地按当前 `key` 严格隔离检索并注入单轮有界 `<lookup-result>` 续写（每唤醒回合最多 1 次，零越权、防死循环）；
 * 3. 统一出站防泄露守卫 (`evaluateReplyGuard`)：在宿主侧硬拦截本机路径、凭据赋值、已知会话/控制台令牌碎片，
 *    以及系统提示词/沙箱标记/内部协议原文泄露；
 * 4. 动态意图感知只读域限 MCP (`resolveTurnReadOnlyPolicy` + `evaluateScopedMcpAccess`)：
 *    普通群聊默认开启 `scopedReadOnlyMcp: 'auto'`，日常闲聊彻底收走 `qq_send_message` 等写工具（防 Prompt Injection 诱导刷屏），
 *    仅在 `sniffWakePromptIntents` 嗅探到画图/语音/点歌/闹钟/拍一拍/偷表情或主人私聊时按需放行对应动作工具；
 * 5. 第 16 轮后台静默预洗白摘要 + 第 20 轮零延迟弹性换会话 + K-LRU 活跃群会话池 (`createElasticRolloverManager`)；
 * 6. `social-v2.json` 异步单飞防抖原子落盘器 (`createAsyncAtomicJsonWriter`)。
 */
export { evaluateReplyGuard, sanitizeInterceptPreview, notifyInterceptedReply, detectModelRefusalOutput, isDefaultInternalSummaryOutput, } from './v5/reply-output-guard.js';
export { resolveTurnReadOnlyPolicy, computeTurnReadOnlyLeaseMs, evaluateScopedMcpAccess, } from './v5/turn-access-policy.js';
export { parseV2FastEnvelope, extractSafeSentencePrefix, ALLOWED_DEFERRED_STREAM_ATTRS, extractStreamableFastReplyPrefix, } from './v5/fast-envelope.js';
export { executeHostLookup, executeHostLookupAsync } from './v5/host-lookup.js';
export { BILI_DIGEST_REQUEST_RE, hasExplicitBiliWatchIntent, hasExplicitBiliDigestIntent, hasLocalVideoInMessages, hasExplicitLocalVideoWatchIntent, buildLocalVideoTurnPromptLine, COMPOSE_MUSIC_INTENT_RE, sniffWakePromptIntents, syncWakeImageTaskLease, wakeSpeaker, } from './v5/wake-intents.js';
export { buildLocalPreWashSummary, createElasticRolloverManager, createAsyncAtomicJsonWriter, extractAndStripHakimiScoreBlocks, resolveTurnComposerOwnerContext, } from './v5/turn-rollover.js';
