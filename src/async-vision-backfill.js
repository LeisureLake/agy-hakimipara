import { fallbackChannel } from './runtime-error-telemetry.js';
/**
 * 异步视觉记忆占位与后台慢队列回填引擎 (src/async-vision-backfill.js)
 *
 * 设计目标（对标异步视觉记忆流水线）：
 * 1. 主轮零阻塞 (`shouldDeferVisionToBackground`)：当群聊因随机插话/回复检查等非直接问图原因唤醒时，
 *    主唤醒链路不卡住等待下载大图，直接秒出回复；
 * 2. 潜水期/非点名群图片自动入队 (`buildVisionBackfillPayload`)：群友甩出大图或截图时，先在消息流与 L0 落轻量占位，
 *    同时投递持久化 `runtime.db` `slow` 通道任务 (`vision_backfill`)；
 * 3. 后台提炼与记忆回填 (`processVisionBackfillTask`)：在慢队列异步拉取媒体字节（走防 SSRF 固定 IP 管道），
 *    优先调用多模态辅助描述器提炼一句话客观画面摘要，无外部视觉模型时自动回退零 Token 图像几何/格式特征摘要，
 *    随后无缝回填到会话 `recentMessages` / `unread` 与 `sqliteMemory` L0，供下一轮对话自然引用。
 */
const DIRECT_IMAGE_QUESTION_RE = /看(?:看|一下|下)?(?:这|那|上面)?(?:张|个|幅)?(?:图|照片|截图|表情|画面|视频)|图(?:里|上|中|片里)|这(?:张|个)?图|拍得怎么样|帮我看|看得见吗|看[不得](?:见|到|清)|看得(?:见|到|清)|识图|缩略图|放大看|原图|识别一下|写的什么|报错|图片|照片|截图|看下这|看看这|表情|画的|上面写/i;
function hasImage(m) {
    return m?.media?.some((item) => (item?.kind || item?.type) === 'image') ||
        Boolean(m?.hasMedia && !m.media?.length);
}
function recentVisionMessages(messages) {
    return Array.isArray(messages) ? messages.slice(-6).filter(m => m && !m.isSelf && !m.recalled) : [];
}
function followsImage(reason, recent) {
    const last = recent.at(-1);
    if (last?.quotedMessageId && (hasImage(last) || /\[引用[^\]]*\[图片\d*\]/u.test(String(last.plain || last.text || '')) || recent.some(m => m !== last && m?.messageId != null && String(m.messageId) === String(last.quotedMessageId) && hasImage(m))))
        return true;
    const previous = recent.at(-2);
    if (!/^atMention(?:[:@]|$)/i.test(reason) || !hasImage(previous))
        return false;
    const elapsed = Number(last?.receivedAt) - Number(previous?.receivedAt);
    const text = String(last?.plain || last?.text || '').trim().replace(/^(?:@\S+\s*)+/u, '').trim();
    if (/^[?？!！。～~]*$/u.test(text))
        return elapsed >= 0 && elapsed <= 180_000;
    return Boolean(last?.userId) && String(last.userId) === String(previous?.userId) && elapsed >= 0 && elapsed <= 60_000 && text.length <= 24;
}
// Keep ordinary captions on the fast path even when they include an attachment.
function attachmentQuestion(reason, text, message) {
    if (!hasImage(message))
        return false;
    if (/^(?:@\S+\s*)?\[图片\d*\]$/u.test(text))
        return true;
    const caption = text.replace(/^@\S+\s+/u, '').replace(/\[图片\d*\]/gu, '').trim();
    return /^atMention(?:[:@]|$)/i.test(reason) &&
        /^这(?:个|张|幅)(?:呢|怎么样|咋样|是什么|是啥)[?？!！。]*$/u.test(caption);
}
// Classify the rendered message once for both prewarming and dispatch. Media
// markers come from the segment parser and are not requests to inspect an image.
export function classifyWakeVision({ isGroup = false, wakeReason = '', unreadMessages = [], } = {}) {
    const reason = String(wakeReason).trim();
    const direct = /^(?:(?:atMention|nameMention|quote|poke|bootstrap|fact_check(?:_auto)?|direct)\b|keyword:)/i.test(reason);
    const recent = recentVisionMessages(unreadMessages);
    const last = recent.at(-1);
    const plain = (m) => String(m?.plain || m?.text || '').trim();
    const explicitText = recent.some((m) => {
        const text = m.hasMedia ? plain(m).replace(/\[(?:图片\d*|表情(?:\d+|:[^\]]*)?)\]/gu, ' ') : plain(m);
        return DIRECT_IMAGE_QUESTION_RE.test(text);
    });
    // A bare image or an @ followed only by an image still needs visual context.
    const directAttachment = attachmentQuestion(reason, plain(last), last);
    // Poke notices are appended as their own row; only look one row back inside
    // the chosen snapshot, rather than scanning previous turns for an image.
    const pokeAfterImage = /^poke(?:[:@]|$)/i.test(reason) && /\[拍一拍\]/u.test(plain(last)) && hasImage(recent.at(-2));
    const directNamedImage = /^nameMention(?:[:@]|$)/i.test(reason) && hasImage(last);
    const imageQuestion = followsImage(reason, recent) || (explicitText && recent.some(hasImage));
    const explicit = Boolean(imageQuestion || directAttachment || pokeAfterImage || directNamedImage);
    // Active mode often classifies a direct image question as anyMessage. Keep
    // that trigger's other behavior unchanged, and never prefetch unrelated bare images.
    const activeImageQuestion = /^anyMessage(?:[:@]|$)/i.test(reason) && imageQuestion;
    return { explicit, defer: isGroup && !(activeImageQuestion || (direct && explicit)) };
}
// Keep enqueue and wake planning in sync: a disabled worker cannot replace foreground caching.
export function canBackfillVision(cfg) {
    const aux = cfg.semanticAux;
    return (cfg.socialV2?.fastPath?.asyncVisionBackfill !== false &&
        !!aux?.enabled &&
        String(aux.backend || '')
            .trim()
            .toLowerCase() === 'openai-compatible' &&
        Boolean(String(aux.openaiBaseUrl || '').trim()));
}
export function shouldDeferVisionToBackground(options) {
    return classifyWakeVision(options).defer;
}
/**
 * 判断入栈消息是否包含需要后台异步视觉回填的群图片（排除内置小黄脸 face 与已有文字释义的市场表情）。
 */
export function pickBackfillableImages(mediaList = []) {
    if (!Array.isArray(mediaList) || mediaList.length === 0)
        return [];
    return mediaList
        .filter((m) => {
        if (!m || typeof m !== 'object')
            return false;
        if (m.kind !== 'image')
            return false;
        // 已有明确语义摘要的表情（如 [动画表情:开心]）无需重复后台视觉提炼
        const sum = String(m.summary || '').trim();
        if (sum && !/^\[?(?:图片|动画表情|表情)\]?$/i.test(sum))
            return false;
        return Boolean(m.url || m.file || m.fileId);
    })
        .slice(0, 2);
}
/**
 * 零 Token 纯本地图像几何与格式特征描述兜底器（耗时 <0.1ms）。
 */
export function classifyImageGeometry({ mimeType = '', byteLength = 0, width = 0, height = 0 } = {}) {
    const mime = String(mimeType || '').toLowerCase();
    const kb = Math.max(1, Math.round((Number(byteLength) || 0) / 1024));
    const w = Number(width) || 0;
    const h = Number(height) || 0;
    if (mime.includes('gif')) {
        return w && h ? `GIF动图(${w}×${h}, ${kb}KB)` : `GIF动图(${kb}KB)`;
    }
    if (w > 0 && h > 0) {
        const ratio = w / h;
        if (h >= 1600 && ratio <= 0.52)
            return `竖屏长截图(${w}×${h}, ${kb}KB)`;
        if (w >= 1200 && ratio >= 1.55)
            return `横屏宽图/电脑截图(${w}×${h}, ${kb}KB)`;
        if (w <= 360 && h <= 360 && Math.abs(ratio - 1) <= 0.25)
            return `方图表情包(${w}×${h})`;
        return `图片(${w}×${h}, ${kb}KB)`;
    }
    return `图片(${kb}KB)`;
}
/**
 * 执行单条后台视觉回填慢任务：拉取图片 → 多模态描述（或几何特征兜底） → 回填会话上下文与 SQLite 记忆。
 */
export async function processVisionBackfillTask({ payload = {}, fetchMediaFn = null, getImageDimensionsFn = null, describeImageFn = null, onBackfillComplete = null, } = {}) {
    const key = String(payload?.key || '').trim();
    const messageId = payload?.messageId != null ? String(payload.messageId) : '';
    const seq = Number(payload?.seq) || 0;
    const sender = String(payload?.sender || '群友')
        .trim()
        .slice(0, 32);
    const userId = String(payload?.userId || '').trim();
    const contextText = String(payload?.contextText || '')
        .trim()
        .slice(0, 120);
    const items = Array.isArray(payload?.items) ? payload.items.slice(0, 2) : [];
    if (!key || items.length === 0 || typeof fetchMediaFn !== 'function') {
        return { ok: false, skipped: true, retryable: false, reason: 'missing_media_or_fetcher' };
    }
    const fetched = await fetchMediaFn(items, { sessionKey: key });
    const validList = (Array.isArray(fetched) ? fetched : []).filter((x) => Boolean(x?.data && x?.mimeType));
    if (validList.length === 0) {
        return { ok: false, retryable: true, reason: 'media_fetch_empty' };
    }
    const descriptions = [];
    let usedLlmVision = false;
    for (const img of validList.slice(0, 2)) {
        const buf = Buffer.from(img.data, 'base64');
        let dims = { width: 0, height: 0 };
        if (typeof getImageDimensionsFn === 'function') {
            try {
                const d = getImageDimensionsFn(buf, img.mimeType);
                if (d?.width && d?.height)
                    dims = d;
            }
            catch (cause) {
                fallbackChannel.publish('async-vision-backfill:fallback:processVisionBackfillTask.getImageDimensionsFn', cause);
            }
        }
        let caption = '';
        if (typeof describeImageFn === 'function') {
            try {
                const llmDesc = await describeImageFn({
                    base64Data: img.data,
                    mimeType: img.mimeType,
                    width: dims.width,
                    height: dims.height,
                    sender,
                    contextText,
                });
                if (typeof llmDesc === 'string' && llmDesc.trim()) {
                    caption = llmDesc.replace(/\s+/g, ' ').trim().slice(0, 110);
                    usedLlmVision = true;
                }
            }
            catch (cause) {
                fallbackChannel.publish('async-vision-backfill:fallback:processVisionBackfillTask.describeImageFn', cause);
            }
        }
        if (!caption) {
            caption = classifyImageGeometry({
                mimeType: img.mimeType,
                byteLength: buf.length,
                width: dims.width,
                height: dims.height,
            });
        }
        descriptions.push(caption);
    }
    const summary = descriptions.join('；');
    if (typeof onBackfillComplete === 'function' && summary) {
        await onBackfillComplete({
            key,
            messageId,
            seq,
            sender,
            userId,
            summary,
            usedLlmVision,
        });
    }
    return {
        ok: true,
        key,
        messageId,
        seq,
        summary,
        usedLlmVision,
    };
}
