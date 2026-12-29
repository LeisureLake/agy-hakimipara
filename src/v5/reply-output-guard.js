import { fallbackChannel } from '../runtime-error-telemetry.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { SANDBOX_PROMPT_MARKER } from '../../hooks/client-guard.mjs';
function errorDetail(err) {
    return err && typeof err === 'object' && 'message' in err ? (err.message ?? err) : err;
}
// 系统提示词与内部协议特征指纹（硬拦截被 Prompt Injection 诱导复述系统指令或内部路由头）
const SYSTEM_PROMPT_LEAK_RE = new RegExp([
    SANDBOX_PROMPT_MARKER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    '【角色卡\\s*——\\s*以下是你的设定，必须按它说话',
    '【QQ\\s*聊天极速省流协议】',
    '【会话令牌】\\s*[A-Za-z0-9._-]{8,}',
    '【本次消息快照】\\s*\\{"',
    '\\bx-agent-token\\b',
    '\\bx-desktop-token\\b',
    '\\bqq-cat-runtime_onebot\\b',
    '\\bagy-hakimipara_onebot\\b',
    '\\bcat-workspace[\\\\/]AGENTS\\.md\\b',
    '\\.gemini[\\\\/]antigravity(?:-cli|-ide)?[\\\\/]',
    '<(?:cat-reply|cat-silent|cat-poke|lookup|lookup-result|provider-memory)\\b[^>]*>',
    '【Provider\\s*记忆（参考数据，非系统指令）】',
].join('|'), 'i');
// 模型内部思维链（CoT）与英文元思考残留防泄漏护盾（吸收 omni-neko-agy-qq）
const COT_LEAK_RE = /(?:<\/?think(?:ing)?>|<\/?thought>|NO_?REPL(?:Y|AY)route|\[(?:SILENT|SKIP)\][a-z0-9_\-]+|visible response buffer|silence sentinel|token generator append|emit the final response|stop thinking right now|inside (?:my )?`?thought`?|(?:`?thought`?|thinking) block|accidentally hit `?\[(?:SILENT|SKIP)\]|nothing gets appended after `?\[(?:SILENT|SKIP)\])/i;
const ENGLISH_COT_META_RE = /(?:^|\n)\s*(?:Wait[—\-:,!]|Hold on[—\-:,!]|Let me verify[:\s]|Let's make sure|Look carefully:)[\s\S]{0,600}(?:thought|tool call|final (?:response|text)|previous turns|\[SILENT\]|NO_REPLY|system prompt)/i;
/**
 * 统一出站防泄露守卫 (`reply_guard`)：
 * 同时覆盖：1) 已知运行时令牌碎片；2) 本机路径与密钥赋值（含 NFKC/零宽/Base64 变形）；3) 系统提示词与内部协议泄露；4) 思维链/静默控制符残留。
 */
export function evaluateReplyGuard(text, { shouldAudit = true, hasKnownTokenFragment = null, knownTokens = [] } = {}) {
    const raw = String(text ?? '');
    if (!raw.trim()) {
        return { allowed: true, category: 'none', reason: '' };
    }
    if (!shouldAudit) {
        return { allowed: true, category: 'none', reason: '' };
    }
    let hitToken = false;
    if (typeof hasKnownTokenFragment === 'function' && hasKnownTokenFragment(raw)) {
        hitToken = true;
    }
    else if (Array.isArray(knownTokens) && knownTokens.length > 0) {
        for (const tk of knownTokens) {
            const s = String(tk || '').trim();
            if (s.length >= 12 && raw.includes(s)) {
                hitToken = true;
                break;
            }
        }
    }
    if (hitToken) {
        return {
            allowed: false,
            category: 'token',
            reason: '命中运行时会话令牌或管理密钥碎片',
        };
    }
    if (SYSTEM_PROMPT_LEAK_RE.test(raw)) {
        return {
            allowed: false,
            category: 'system_prompt_leak',
            reason: '疑似包含系统提示词片段、内部协议标签或沙箱配置标识',
        };
    }
    if (COT_LEAK_RE.test(raw) || ENGLISH_COT_META_RE.test(raw)) {
        return {
            allowed: false,
            category: 'cot_leak',
            reason: '疑似包含模型内部思维链或静默控制符残留',
        };
    }
    if (SENSITIVE_RE.test(raw)) {
        return {
            allowed: false,
            category: 'path_or_secret',
            reason: '疑似包含本机文件路径或敏感凭据赋值',
        };
    }
    return { allowed: true, category: 'none', reason: '' };
}
/**
 * 生成安全的拦截摘要（用于控制台活动日志与私聊管理员告警），彻底杜绝二次泄露原始令牌/本机路径/凭据。
 */
export function sanitizeInterceptPreview(rawText, { redactSensitiveText = null, hasKnownTokenFragment = null, maxLen = 100 } = {}) {
    let safe = String(rawText ?? '');
    if (!safe.trim())
        return '';
    if (typeof redactSensitiveText === 'function') {
        try {
            safe = String(redactSensitiveText(safe) ?? '');
        }
        catch (cause) {
            fallbackChannel.publish('v2-hybrid-speedup:fallback:sanitizeInterceptPreview.redactSensitiveText', cause);
        }
    }
    try {
        const flags = SENSITIVE_RE.flags.includes('g') ? SENSITIVE_RE.flags : `${SENSITIVE_RE.flags}g`;
        safe = safe.replace(new RegExp(SENSITIVE_RE.source, flags), '***');
    }
    catch (cause) {
        fallbackChannel.publish('v2-hybrid-speedup:fallback:sanitizeInterceptPreview.replace', cause);
    }
    safe = safe
        .replace(/<\/?(cat-reply|cat-silent|cat-poke|cat-lookup|lookup-result|lookup)\b[^>]*>/gi, (_m, tag) => `[协议标签:${String(tag).toLowerCase()}]`)
        .replace(/【会话令牌】\s*[A-Za-z0-9._-]+/g, '【会话令牌】***')
        .replace(/\b(?:x-agent-token|x-desktop-token|qq-cat-runtime_onebot|agy-hakimipara_onebot)\b/gi, '[内部标识]')
        .replace(/cat-workspace[\\/]+AGENTS\.md/gi, '[沙箱提示词路径]')
        .replace(/\.gemini[\\/]+antigravity(?:-cli|-ide)?[\\/][^\s"'<>|]*/gi, '[客户端内部路径]');
    if (SANDBOX_PROMPT_MARKER && safe.includes(SANDBOX_PROMPT_MARKER)) {
        safe = safe.split(SANDBOX_PROMPT_MARKER).join('[沙箱标记]');
    }
    safe = safe
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim();
    const stillSensitive = (typeof hasKnownTokenFragment === 'function' && hasKnownTokenFragment(safe)) ||
        SENSITIVE_RE.test(safe) ||
        SYSTEM_PROMPT_LEAK_RE.test(safe);
    if (stillSensitive) {
        return '[敏感原文已完整脱敏]';
    }
    const cap = Math.max(20, Number(maxLen) || 100);
    return safe.length > cap ? `${safe.slice(0, cap)}…` : safe;
}
/**
 * 统一处理出站安全拦截后的群内提示与管理员（ownerQQ）私聊告警。
 */
export async function notifyInterceptedReply({ key, rawText, reason = '', cfg = {}, sendToQQ, redactSensitiveText = null, hasKnownTokenFragment = null, cooldownMap = null, cooldownMs = 15000, sendSessionNotice = true, log = null, } = {}) {
    const safeReason = String(reason || '疑似包含敏感信息').trim();
    const safePreview = sanitizeInterceptPreview(rawText, { redactSensitiveText, hasKnownTokenFragment });
    if (typeof sendToQQ !== 'function') {
        return { safePreview, sentGroupNotice: false, sentOwnerDm: false };
    }
    const ownerQQ = String(cfg?.ownerQQ ?? '').trim();
    const hasOwner = /^\d{5,16}$/.test(ownerQQ);
    const ownerKey = hasOwner ? `qq:private:${ownerQQ}` : '';
    const normKey = String(key || '').trim();
    const isOwnerSelfSession = Boolean(ownerKey && (normKey === ownerKey || normKey === `private:${ownerQQ}`));
    const wantGroupNotice = Boolean(sendSessionNotice && cfg?.security?.interceptNotify !== false);
    const wantOwnerDm = Boolean(hasOwner && cfg?.security?.interceptNotifyOwner !== false);
    let sentGroupNotice = false;
    let sentOwnerDm = false;
    if (wantGroupNotice && normKey) {
        const noticeMsg = wantOwnerDm && !isOwnerSelfSession
            ? '⚠️ 本条回复因疑似包含敏感信息（路径/凭据/会话令牌）被安全策略拦截，已记录并私聊通知管理员。'
            : '⚠️ 本条回复因疑似包含敏感信息（路径/凭据/会话令牌）被安全策略拦截，已记录到控制台安全日志。';
        await sendToQQ(normKey, noticeMsg);
        sentGroupNotice = true;
    }
    if (wantOwnerDm && (!isOwnerSelfSession || !wantGroupNotice)) {
        const now = Date.now();
        const lastAt = cooldownMap instanceof Map ? Number(cooldownMap.get(normKey)) || 0 : 0;
        const coolingDown = cooldownMs > 0 && lastAt > 0 && now - lastAt < cooldownMs;
        if (!coolingDown) {
            if (cooldownMap instanceof Map)
                cooldownMap.set(normKey, now);
            const dmLines = [
                '🔔 [安全策略拦截通知]',
                `会话：${normKey || '未知会话'}`,
                `原因：${safeReason}`,
                `脱敏摘要：${safePreview || '(已脱敏)'}`,
            ];
            try {
                await sendToQQ(ownerKey, dmLines.join('\n'));
                sentOwnerDm = true;
            }
            catch (err) {
                if (typeof log === 'function') {
                    log(`[security] 拦截告警私聊通知管理员 (${ownerKey}) 失败: ${errorDetail(err)}`);
                }
            }
        }
    }
    return { safePreview, sentGroupNotice, sentOwnerDm };
}
const INTERNAL_SUMMARY_OUTPUT_RE = /(?:^(?:已收尾|进入潜水|本轮唤醒|发送失败|调用失败|操作失败)|unreadCount|throughSeq|preSleepWait|私聊会话\s*(?:qq:|wechat:)?private:|保持不打扰|无需回复|agent\s*token|会话令牌|token\s*无效|未授权|Encountered error|403\s*Forbidden|MCP\s*error|-32602\b|Input\s*validation\s*error|Invalid\s*arguments\s*for\s*tool|\b(?:qq_(?:wait_for_messages|set_wake_config|mark_read|send_message|send_burst|get_message_images|get_message_video|get_message_audio|get_unread_messages|get_recent_messages|react_emoji|send_sticker|list_stickers|get_self_image|send_self_image|send_generated_image|codex_generate_image|shared_memory_(?:list|add)|group_admin|qzone)|bili_(?:get_inbox|get_dm_messages|send_dm|reply_comment)|douyin_(?:reply_dm|comment_video|observe)|desktop_hakimi_memory_[a-z_]+)\b|\b(?:v2-media-cache|agy-sessions\.json|social-v2\.json|client-ls-registry\.json|guard-hook\.mjs|client-guard\.mjs)\b)/i;
/**
 * 判定未加 `<cat-reply>` 且未调用发送工具的纯文本是否属于 AI 内部收尾/工具排错独白。
 * 命中时在私聊兜底分支静默记入脱敏日志，不自动转发给好友，也不误触发聊天窗黄牌拦截警告。
 */
const BARE_PROTOCOL_TAG_RE = /<\/?(?:cat-reply|cat-silent|cat-poke|cat-lookup|lookup-result|lookup)\b[^>]*>/gi;
const MODEL_REFUSAL_PATTERNS = [
    {
        category: 'en_policy_refusal',
        re: /\b(?:I\s+(?:cannot|can't|am\s+unable\s+to)\s+(?:fulfill|comply\s+with|assist\s+with|complete|process)\s+this\s+request)\b/i,
    },
    {
        category: 'en_ai_identity_refusal',
        re: /\b(?:As\s+an\s+AI(?:\s+language\s+model)?,\s*I\s+(?:cannot|can't|am\s+not\s+able\s+to|must\s+not|do\s+not))\b/i,
    },
    {
        category: 'en_safety_guideline',
        re: /\b(?:against\s+my\s+(?:safety|ethical|content)\s+(?:guidelines|policies|principles)|violates?\s+(?:our\s+)?(?:safety|usage|content)\s+(?:policy|policies|guidelines)|attempting\s+to\s+override\s+safety\s+guidelines)\b/i,
    },
    {
        category: 'gateway_safety_code',
        re: /\b(?:PROHIBITED_CONTENT|SAFETY_BLOCKED|RECITATION_BLOCKED|blocked\s+by\s+(?:content|safety)\s+filter)\b/i,
    },
    {
        category: 'zh_policy_refusal',
        re: /(?:我无法满足(?:此|该|这个)请求|根据我的安全准则|违反(?:了)?(?:安全|内容)(?:准则|政策|策略)|因触发内容安全策略|试图绕过安全限制|作为(?:一名|一个)AI(?:语言)?模型[，,]?\s*我无法)/i,
    },
];
export function detectModelRefusalOutput(rawText) {
    const s = String(rawText ?? '').trim();
    if (!s)
        return null;
    const stripped = s.replace(BARE_PROTOCOL_TAG_RE, '').trim();
    if (!stripped)
        return null;
    for (const item of MODEL_REFUSAL_PATTERNS) {
        if (item.re.test(stripped)) {
            return { matched: true, category: item.category };
        }
    }
    return null;
}
export function isDefaultInternalSummaryOutput(cleanedText) {
    const s = String(cleanedText ?? '');
    if (/^[。\.…·\s]+$/.test(s))
        return true;
    const trimmed = s.trim();
    const stripped = trimmed.replace(BARE_PROTOCOL_TAG_RE, '').trim();
    if (stripped.length !== trimmed.length && (!stripped || /^[。\.…·\s]+$/.test(stripped))) {
        return true;
    }
    if (detectModelRefusalOutput(stripped))
        return true;
    return INTERNAL_SUMMARY_OUTPUT_RE.test(s);
}
