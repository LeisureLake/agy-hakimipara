import { drawingRequest } from '../bridge/background-drawing.js';
import { usesBackgroundDrawing } from './ref-image-settings.js';
import { resolveMessageImages } from './inspect-contracts.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { ImageRateLimitError } from '../image-send-limits.js';
import { precheckImageBudgetOrReject, reserveImagegenGuardOrReject, shouldRollbackImageQuota, } from './image-quota-policy.js';
import { reserveGroupImageQuotaSync } from './routes-social-v2-wechat-file-services.js';
import fs from 'node:fs';
import path from 'node:path';
import { managedStudio, renderStudio } from './studio-fallback.js';
import { generateImageViaComfyUi, generateImageViaOpenAiCompat } from '../ref-image-lib.js';
import { mimeFromBuffer } from './media-formats.js';
import { sendImageCaptionIfAny } from '../generated-preview.js';
import { validateRouteSessionTarget } from '../platform-key.js';
// A detached request does not inherit the foreground tool's HTTP deadline.
const BACKGROUND_TIMEOUT_MS = 600_000;

export async function postSocialV2CodexGenerateImage({ readBody, sendJson, req, ctx, drawings, renderers }) {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const promptText = String(body.prompt ?? '').trim();
    if (!key || !promptText) {
        sendJson({ ok: false, error: 'key 和 prompt 不能为空' }, 400);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('sendGeneratedImage')) {
        sendJson({ ok: false, error: '工具未启用：生图发送已关闭' }, 403);
        return true;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
        return true;
    }
    if (!req.headers['x-agent-token']) {
        sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403);
        return true;
    }
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    const { kind, id, platform } = target;
    const canonicalKey = target.key || key;
    if (!ctx.modeAllowed(canonicalKey, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (ctx.shouldBlockSilentReply(canonicalKey)) {
        sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403);
        return true;
    }
    let origin;
    const studio = drawings && platform === 'qq' ? ctx.refImageStore?.getStudioConfig?.({ maskSecret: false }) : null;
    if (usesBackgroundDrawing(studio, canonicalKey)) {
        if ((studio.provider === 'openai-compat' && !studio.apiKey) || (studio.provider === 'comfyui' && !studio.comfyuiBaseUrl)) {
            sendJson({ ok: false, error: '请先配置所选生图接口' }, 400);
            return true;
        }
        if (!ctx.v2ToolEnabled('codexGenerateImage')) {
            sendJson({ ok: false, error: '工具未启用：工作室生图已关闭' }, 403);
            return true;
        }
        try {
            origin = drawingRequest(ctx, canonicalKey, body);
            referenceMessageIds(body);
        }
        catch (error) {
            sendJson({ ok: false, error: error.message }, 400);
            return true;
        }
        const existing = drawings.existing(origin);
        if (existing) {
            sendJson(existing);
            return true;
        }
    }
    const igGuardRes = reserveImagegenGuardOrReject(ctx, canonicalKey, body, sendJson, origin?.caller);
    if (!igGuardRes.allowed) {
        (ctx.decisionTrace || globalThis.__hakimiDecisionTrace)?.record?.({
            key: canonicalKey,
            category: 'image',
            outcome: 'blocked',
            stage: 'imagegen_guard',
            reason: '命中生图工作室配额或冷却限制',
            detail: promptText.slice(0, 80),
            actionHint: { label: '调整生图工作室限流', view: 'persona', targetId: 'section-image-studio' },
        });
        return true;
    }
    // Count ongoing renders before reserving a group send. A failed job does not start a cooldown.
    if (origin && precheckImageBudgetOrReject({
        ctx, canonicalKey, id, promptText, igGuardRes, sendJson,
    }))
        return true;
    const hasCodexAt = body.atUserId !== undefined && body.atUserId !== null && String(body.atUserId).trim() !== '';
    const codexReserve = reserveGroupImageQuotaSync(ctx, kind, id, canonicalKey, hasCodexAt);
    if (!codexReserve.allowed) {
        if (igGuardRes.reservation)
            ctx.refImageStore?.imagegenGuard?.rollback?.(igGuardRes.reservation);
        (ctx.decisionTrace || globalThis.__hakimiDecisionTrace)?.record?.({
            key: canonicalKey,
            category: 'image',
            outcome: 'blocked',
            stage: 'group_image_quota',
            reason: codexReserve.reason || '命中群图片配额限制',
            detail: promptText.slice(0, 80),
            actionHint: {
                label: '调整群聊图片权限',
                view: 'sessions',
                targetId: 'section-bot-permissions',
            },
        });
        sendJson({ ok: false, error: codexReserve.reason }, 403);
        return true;
    }
    if (!origin && precheckImageBudgetOrReject({
        ctx: ctx,
        canonicalKey,
        kind,
        id,
        promptText,
        igGuardRes,
        codexReserve,
        sendJson,
    }))
        return true;
    const input = { ctx, body, key, canonicalKey, kind, id, promptText, igGuardRes, codexReserve, renderers };
    if (origin) {
        let receipt;
        try {
            receipt = queueDrawing(drawings, origin, { ...input, studio });
        }
        catch (error) {
            rollbackImageRequest(input, error, false);
            ctx.log(`[codex-imagegen] 后台接单失败 ${key}`);
            sendJson({ ok: false, error: '后台画图未能接单，请检查会话与状态目录' }, 500);
            return true;
        }
        sendJson(receipt);
        return true;
    }
    try {
        const active = () => Boolean(req.headers['x-agent-token']) && ctx.agentTokenOk(key, req.headers['x-agent-token']) &&
            ctx.v2SessionAllowed(key) && ctx.v2ToolEnabled('sendGeneratedImage') && !ctx.shouldBlockSilentReply(canonicalKey);
        sendJson(await runImageRequest(input, active));
    }
    catch (error) {
        if (error instanceof ImageRateLimitError) {
            sendJson({ ok: false, error: error.message, retryAfterSeconds: error.retryAfterSeconds }, 429);
            return true;
        }
        ctx.log(`[codex-imagegen] 失败 ${key}:`, error?.message ?? error);
        sendJson({ ok: false, error: `Codex 生图发送失败：${error?.message ?? error}` }, 500, {
            safeError: true,
        });
    }
    return true;
}
// Detach from the HTTP request and its per-turn token. Keep the original target
// and reference context even if another turn starts before the render completes.
function queueDrawing(drawings, origin, input) {
    input.reply = origin.reply;
    input.referenceText = referenceContext(input.ctx, input.canonicalKey, input.promptText);
    input.turnRefIds = origin.referenceIds;
    return drawings.start(origin,
        input.body.startMessage, job => runImageRequest(input, job.active, job));
}
function referenceMessageIds(body) {
    const ids = Array.isArray(body.referenceMessageIds)
        ? [...new Set(body.referenceMessageIds.map(x => String(x ?? '').trim()).filter(Boolean))]
        : [];
    if (ids.length > 3)
        throw Error('一次最多指定三张原图');
    return ids;
}
async function messageReferences({ ctx, key, body, kind, id }) {
    const ids = referenceMessageIds(body);
    const refs = [];
    for (const ref of ids) {
        const items = await resolveMessageImages(ctx, key, kind, id, ref);
        const images = items.length ? await ctx.fetchMediaData(items.slice(0, 2), { sessionKey: key }) : [];
        const usable = images.filter(image => image?.data);
        if (!usable.length)
            throw Error('未找到可用的引用图片，请重新发送原图后再编辑');
        if (refs.length + usable.length > 3)
            throw Error('一次最多指定三张原图');
        for (const image of usable) {
            const buffer = Buffer.from(image.data, 'base64');
            if (!buffer.length)
                throw Error('引用图片为空，请重新发送原图后再编辑');
            refs.push({ buffer, mimeType: image.mimeType || 'image/jpeg' });
        }
    }
    return refs;
}
function rollbackImageRequest({ ctx, canonicalKey, id, igGuardRes, codexReserve }, error, qqSendStarted) {
    if (igGuardRes.reservation && (!qqSendStarted || shouldRollbackImageQuota(error, { qqSendStarted }))) {
        ctx.refImageStore?.imagegenGuard?.rollback?.(igGuardRes.reservation);
    }
    if (codexReserve.committed && shouldRollbackImageQuota(error, { qqSendStarted })) {
        ctx.botPermissions.releaseImageQuota?.({
            groupId: String(id),
            sessionKey: canonicalKey,
            reservation: codexReserve.reservation,
        });
    }
}
async function runImageRequest(request, active, job) {
    const { ctx, body, key, canonicalKey, kind, id, promptText } = request;
    const { studio = renderStudio, openai = generateImageViaOpenAiCompat, comfy = generateImageViaComfyUi } = request.renderers ?? {};
    let outFile = '';
    let qqSendStarted = false;
    try {
        job?.check();
        const refBuffers = await messageReferences(request);
        const messageCount = refBuffers.length;
        const { studioCfg, appliedRefImages, requiredTags } = await matchStudioReferences(request, refBuffers);
        const requiredReferenceCount = messageCount + requiredTags;
        if (!active())
            throw new Error('生图请求已取消');
        const useComfyUiStudio = studioCfg?.provider === 'comfyui' && Boolean(studioCfg.comfyuiBaseUrl);
        const useOpenAiStudio = studioCfg?.provider === 'openai-compat' && Boolean(studioCfg.apiKey);
        const currentStudio = () => ctx.refImageStore?.getStudioConfig?.({ maskSecret: false });
        if (job) {
            // Do not redirect an accepted request or use credentials revoked during reference I/O.
            const current = currentStudio();
            const fields = ['provider', 'apiKey', 'apiBaseUrl', 'model', 'comfyuiBaseUrl', 'vertexModel', 'fallbackCli', 'fallbackApi'];
            if (!current || fields.some(field => current[field] !== studioCfg[field]))
                throw new DOMException('生图接口已变化', 'AbortError');
            job.generating();
        }
        // Both CLI chat modes work without a desktop host. This only selects the
        // transport for an AGY step, never the studio provider or fallback order.
        const nativeCli = job && ['agy-cli', 'codex-cli'].includes(ctx.cfg.agy?.backendMode)
            ? { agy: ctx.cfg.agy, root: ctx.ROOT } : undefined;
        const genRes = useComfyUiStudio
            ? await comfy({
                baseUrl: studioCfg.comfyuiBaseUrl,
                checkpoint: studioCfg.comfyuiCheckpoint || '',
                negativePrompt: studioCfg.comfyuiNegativePrompt,
                steps: studioCfg.comfyuiSteps,
                cfg: studioCfg.comfyuiCfg,
                workflowJson: studioCfg.comfyuiWorkflowJson || '',
                prompt: promptText,
                referenceImages: refBuffers, requiredReferenceCount,
                shape: String(body.shape || '1:1 square').trim(),
                outputDir: path.join(ctx.ROOT, 'cat-workspace', 'codex-out'),
                timeoutMs: job ? BACKGROUND_TIMEOUT_MS : 180_000,
            })
            : useOpenAiStudio
                ? await openai({
                    baseUrl: studioCfg.apiBaseUrl,
                    authToken: studioCfg.apiKey,
                    model: studioCfg.model || 'gpt-image-2.6-flare',
                    prompt: promptText,
                    referenceImages: refBuffers, requiredReferenceCount,
                    shape: String(body.shape || '1:1 square').trim(),
                    outputDir: path.join(ctx.ROOT, 'cat-workspace', 'codex-out'),
                    timeoutMs: job ? BACKGROUND_TIMEOUT_MS : 160_000,
                })
                : await studio(job || managedStudio(studioCfg) ? studioCfg : { provider: 'codex' }, {
                    prompt: promptText,
                    referenceImages: refBuffers, requiredReferenceCount,
                    shape: String(body.shape || '1:1 square').trim(),
                    transparent: Boolean(body.transparent),
                    outputDir: path.join(ctx.ROOT, 'cat-workspace', 'codex-out'),
                    timeoutMs: job ? BACKGROUND_TIMEOUT_MS : 160_000,
                }, active, currentStudio, nativeCli);
        outFile = genRes.outputPath;
        const used = genRes.usedReferenceCount ?? refBuffers.length;
        if (used < requiredReferenceCount)
            throw Error('原图未完整传入，本次不发送');
        appliedRefImages.splice(Math.max(0, used - messageCount));
        if (!active())
            throw new Error('生图请求已取消');
        job?.preparingDelivery();
        if (!job)
            qqSendStarted = true;
        const sendRes = await ctx.sendGeneratedImageV2(canonicalKey, outFile, {
            replyToMessageId: request.reply || body.replyToMessageId,
            atUserId: body.atUserId,
            ...(job ? {
                drawingSlot: job.slot,
                beforeDelivery: () => { job.sending(); qqSendStarted = true; },
                afterDelivery: job.delivered,
            } : {}),
        });
        if (job && !/^-?[1-9]\d*$/.test(String(sendRes?.messageId ?? '')))
            throw new Error('QQ 未返回有效的图片消息 ID');
        const engineLabel = useComfyUiStudio ? '本地 ComfyUI' : useOpenAiStudio ? 'OpenAI 兼容接口' : String('engine' in genRes ? genRes.engine : 'Codex');
        ctx.log(`[codex-imagegen] 已通过 ${engineLabel} 生成并发送图片 ${key} (${Math.round(genRes.elapsedMs / 1000)}s, ${Math.round(genRes.bytes / 1024)}KB${appliedRefImages.length ? `, 自动命中参考图=${appliedRefImages.map((x) => x.name).join('/')}` : ''})`);
        ctx.appendActivity(`${key} [reserved2] 发送 ${engineLabel} 生成图片`);
        const captionSent = (!job || (active() && ctx.v2ToolEnabled('sendMessage'))) && await sendImageCaptionIfAny(ctx, {
            canonicalKey,
            key,
            kind,
            id,
            rawCaption: body.caption ?? '',
        });
        return {
            ok: true,
            key,
            messageId: 'messageId' in sendRes ? sendRes.messageId : undefined,
            elapsedMs: genRes.elapsedMs,
            referenceCount: used,
            matchedRefImages: appliedRefImages,
            ...(captionSent ? { captionSent: true } : {}),
        };
    }
    catch (error) {
        rollbackImageRequest(request, error, qqSendStarted);
        throw error;
    }
    finally {
        if (outFile) {
            try {
                await fs.promises.unlink(outFile);
            }
            catch (cause) {
                fallbackChannel.publish('routes.social-v2-media:cleanup:handleSocialV2MediaRoutes.unlinkSync', cause);
            }
        }
    }
}
function referenceContext(ctx, canonicalKey, promptText) {
    const stForRef = typeof ctx.getSocialV2State === 'function' ? ctx.getSocialV2State(canonicalKey) : null;
    const recentUserTexts = Array.isArray(stForRef?.recentMessages)
        ? stForRef.recentMessages
            .filter((m) => m && !m.isSelf)
            .slice(-3)
            .map((m) => String(m.plain || m.text || '').trim())
            .filter(Boolean)
        : [];
    return [promptText, ...recentUserTexts].filter(Boolean).join('\n');
}
async function matchStudioReferences({ ctx, body, canonicalKey, promptText, studio, referenceText, turnRefIds }, refBuffers) {
    const studioCfg = studio ?? ctx.refImageStore?.getStudioConfig?.({ maskSecret: false });
    const appliedRefImages = [];
    const explicitTagIdsTop = Array.isArray(body.referenceTagIds)
        ? body.referenceTagIds.map((x) => String(x ?? '').trim()).filter(Boolean)
        : [];
    if (refBuffers.length < 3 &&
        ctx.refImageStore &&
        (body.disableAutoRef !== true || explicitTagIdsTop.length > 0)) {
        const baseText = referenceText ?? referenceContext(ctx, canonicalKey, promptText);
        const roleName = typeof ctx.resolveSessionRole === 'function'
            ? String(ctx.resolveSessionRole(canonicalKey) || '').trim()
            : '';
        const selfDisp = typeof ctx.getSelfDisplayName === 'function' ? String(ctx.getSelfDisplayName() || '').trim() : '';
        const selfNames = [roleName, selfDisp].filter((s) => s.length >= 2);
        const lowerBase = baseText.toLowerCase();
        const wantSelfRef = explicitTagIdsTop.length === 0 && body.disableAutoRef !== true &&
            (selfNames.some((n) => lowerBase.includes(n.toLowerCase())) ||
                /画(?:一?[张幅个下点]*(?:你自己|自己|你|本人|自画像|头像)|你|自己|本人|自画像)|(?:把|给)(?:你自己|自己|你|本人)画|你(?:自己|本人|的)?(?:自拍|照片|写真|穿搭|衣服|样子|形象|立绘|头像)|自拍|自设|本人|自画像|看看你|(?:拍|发|来|整)一?[张幅个](?:照|照片|自拍|写真)|穿搭|衣服|此刻|现在|在哪|日常|照片|cat|猫猫|哈基米|基米/i.test(baseText));
        // Reuse the exact IDs seen at wake (including schedule matches), but
        // still resolve them through the live library to respect disabled entries.
        const useTurnRefs = body.disableAutoRef !== true && !explicitTagIdsTop.length && turnRefIds?.length;
        // The built-in avatar is a virtual reference, not a library entry.
        const builtinId = '__builtin_self_avatar__';
        const useBuiltin = useTurnRefs && turnRefIds.includes(builtinId);
        const needScheduleLink = !useTurnRefs && ctx.agyDailySchedule && wantSelfRef;
        const linkText = needScheduleLink ? String(ctx.agyDailySchedule?.getActiveStudioLinkText() || '') : '';
        const matchText = body.disableAutoRef === true ? '' : [baseText, linkText].filter(Boolean).join('\n');
        const explicitTagIds = useTurnRefs ? turnRefIds.filter(id => id !== builtinId) : explicitTagIdsTop;
        let pinnedSelfId = '';
        if ((useBuiltin || wantSelfRef) && studioCfg?.autoSelfRefInImages !== false && refBuffers.length < 3) {
            const selfEntry = !useBuiltin && typeof ctx.refImageStore.getSelfEntry === 'function' ? ctx.refImageStore.getSelfEntry() : null;
            if (selfEntry?.id) {
                try {
                    const selfData = await ctx.refImageStore.readFileBuffer(selfEntry.id, { async: true });
                    refBuffers.push({
                        buffer: selfData.buffer,
                        mimeType: selfData.mimeType || 'image/png',
                        label: selfEntry.name,
                        note: selfEntry.note || '本人主设参考图，人物外貌特征请严格以此图为准',
                    });
                    pinnedSelfId = selfEntry.id;
                    appliedRefImages.push({
                        id: selfEntry.id,
                        name: selfEntry.name,
                        isSelf: true,
                        matchedTags: ['⭐本人主设'],
                    });
                }
                catch (selfErrValue) {
                    const selfErr = selfErrValue;
                    ctx.log(`[codex-imagegen] 读取本人主设图 ${selfEntry.id} 失败: ${selfErr?.message ?? selfErr}`);
                }
            }
            else if (typeof ctx.resolveSelfAvatarPath === 'function') {
                const fallbackAvatar = String(ctx.resolveSelfAvatarPath() || '').trim();
                if (fallbackAvatar) {
                    try {
                        const avatarBuf = await fs.promises.readFile(fallbackAvatar);
                        if (avatarBuf.length > 0 && avatarBuf.length <= 8 * 1024 * 1024) {
                            refBuffers.push({
                                buffer: avatarBuf,
                                mimeType: mimeFromBuffer(avatarBuf) || 'image/png',
                                label: '默认猫猫本人主设',
                                note: '未上传自定义主设图时默认沿用内置形象，人物外貌特征请严格以此图为准',
                            });
                            appliedRefImages.push({
                                id: builtinId,
                                name: '默认猫猫本人主设',
                                isSelf: true,
                                matchedTags: ['⭐本人默认主设'],
                            });
                        }
                    }
                    catch (cause) {
                        if (cause.code !== 'ENOENT') {
                            fallbackChannel.publish('routes.social-v2-media:lookup:handleSocialV2MediaRoutes.readFileSync', cause);
                        }
                    }
                }
            }
        }
        const matchedRefs = ctx.refImageStore.matchByText(matchText, {
            maxCount: Math.max(0, 3 - refBuffers.length + (pinnedSelfId ? 1 : 0)),
            explicitIds: explicitTagIds,
        });
        for (const m of matchedRefs) {
            if (refBuffers.length >= 3)
                break;
            if (pinnedSelfId && m.id === pinnedSelfId)
                continue;
            try {
                const fileData = await ctx.refImageStore.readFileBuffer(m.id, { async: true });
                refBuffers.push({
                    buffer: fileData.buffer,
                    mimeType: fileData.mimeType || 'image/png',
                    label: m.name,
                    note: m.note,
                });
                appliedRefImages.push({
                    id: m.id,
                    name: m.name,
                    matchedTags: Array.isArray(m.matchedTags) ? m.matchedTags : [],
                });
            }
            catch (refErrValue) {
                const refErr = refErrValue;
                ctx.log(`[codex-imagegen] 跳过无效本地参考图 ${m.id}: ${refErr?.message ?? refErr}`);
            }
        }
    }
    const required = new Set(explicitTagIdsTop);
    if ([...required].some(id => !appliedRefImages.some(m => m.id === id))) {
        throw Error('指定参考图未能全部读取，请检查参考图库和数量');
    }
    return { studioCfg, appliedRefImages, requiredTags: required.size };
}
