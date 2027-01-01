import { recordReplySuccess } from '../reply-completion.js';
import { sessionSendConfig } from '../send-limits.js';
import { ImageRateLimitError } from '../image-send-limits.js';
import { createWaitAndInspectRoutes } from './social-v2-wait-and-inspect.js';
import { precheckImageBudgetOrReject } from './console-ops-hub.js';
import { handleExtractAndSendVideoRoute, handleSendBiliDigestForwardRoute, handleWechatSendFileRoute, reserveGroupImageQuotaSync, reserveImagegenGuardOrReject, shouldRollbackImageQuota } from './social-v2-wechat-file.js';
/** 二代社交贴图/语音与媒体发送 HTTP 路由模块 (src/routes/social-v2-media.js) */
import fs from 'node:fs';
import path from 'node:path';
import { handleExtDeliverVoiceRoute } from './route-guards.js';
import { generateImageWithCodex } from '../codex-imagegen.js';
import { generateImageViaComfyUi, generateImageViaOpenAiCompat } from '../ref-image-lib.js';
import { getImageDimensions, mimeFromBuffer, mimeFromUrl } from '../bridge/media-pipeline.js';
import { truncateText } from '../md-to-plain.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { normalizeGeneratedTaskSessionKey, sendImageCaptionIfAny, verifyGeneratedImageResend } from '../generated-preview.js';
import { evaluateReplyGuard, extractAndStripHakimiScoreBlocks, resolveTurnComposerOwnerContext, sniffWakePromptIntents } from '../v2-hybrid-speedup.js';
import { refreshClientLsOnebotMcp } from '../client-ls-runner.js';
import { evaluateStickerTurnGate, filterStickerEntries, formatStickerList, stickerForScope } from '../sticker-lib.js';
import { DOUBAO_TTS_VOICES, EDGE_TTS_VOICES, GOOGLECLOUD_TTS_VOICES, maskTtsConfig, normalizeTtsConfig, synthesizeSpeech } from '../tts-engine.js';
import { describeAudio, inspectAudio, listAudioFiles, parseTargetKey, resolveAudioProcessing } from '../send-voice-lib.js';
import { normalizeSmartChimeConfig } from '../group-enhancements.js';
import { validateRouteSessionTarget } from '../platform-key.js';
export function createSocialV2MediaRoutes(ctx) {
  const handleWaitAndInspectRoutes = createWaitAndInspectRoutes(ctx);
  let lastForcedAgentStickerSync = 0; // AI 强制刷新表情库的最小间隔保护
  return async function handleSocialV2MediaRoutes(req, res, url, { readBody, sendJson, closedAgentMedia = false }) {
    if (req.method === 'GET' && url.pathname === '/api/socialV2/sticker-image') {
      if (!ctx.stickerEnabled()) { sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return true; }
      const key = String(url.searchParams.get('key') ?? '').trim();
      const stickerId = String(url.searchParams.get('stickerId') ?? '').trim();
      if (!key || !stickerId) { sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400); return true; }
      if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('getStickerImage')) { sendJson({ ok: false, error: '工具未启用：qq_get_sticker_image' }, 403); return true; }
      try {
        const entry = stickerForScope(await ctx.getStickerImageData(stickerId, key), key, {
          shareCollectedAcrossGroups: ctx.cfg?.socialV2?.sticker?.collect?.shareAcrossGroups === true,
        });
        if (!entry) {
          sendJson({ ok: false, error: `找不到表情 ${stickerId}` }, 404);
          return true;
        }
        const fetched = await ctx.readStickerImageBuffer(entry);
        const dims = getImageDimensions(fetched.buffer);
        if (dims && dims.width * dims.height > ctx.MAX_MEDIA_PIXELS) {
          sendJson({ ok: false, error: `表情图片像素超限（${dims.width}x${dims.height}），已拒绝` }, 400);
          return true;
        }
        const mimeType = mimeFromBuffer(fetched.buffer) || mimeFromUrl(entry.url);
        const prep = await ctx.toModelMedia(fetched.buffer, mimeType, `收藏表情 ${entry.id}`);
        if (!prep.ok) {
          sendJson({ ok: false, error: `表情图片无法提供给模型：${prep.error}` }, 413);
          return true;
        }
        sendJson({
          ok: true,
          key,
          sticker: {
            id: entry.id,
            desc: entry.desc || '',
            localNote: entry.localNote || '',
            tags: entry.tags || [],
            url: entry.url,
            md5: entry.md5
          },
          image: { mimeType: prep.mimeType, data: prep.buffer.toString('base64') },
          ...(prep.note ? { note: prep.note } : {})
        });
      } catch (error) {
        sendJson({ ok: false, error: `获取表情图片失败：${error?.message ?? error}` }, 500);
      }
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/socialV2/self-image') {
      const key = String(url.searchParams.get('key') ?? '').trim();
      if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
      if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('getSelfImage')) { sendJson({ ok: false, error: '工具未启用：qq_get_self_image' }, 403); return true; }
      const selfPath = ctx.resolveSelfAvatarPath();
      try {
        if (!fs.existsSync(selfPath)) { sendJson({ ok: false, error: '未找到猫猫形象图片 assets/cat-avatar.png' }, 404); return true; }
        const buf = fs.readFileSync(selfPath);
        const mimeType = mimeFromBuffer(buf) || 'image/png';
        sendJson({ ok: true, key, image: { mimeType, data: buf.toString('base64') } });
      } catch (error) {
        sendJson({ ok: false, error: `读取 AI 形象图片失败：${error?.message ?? error}` }, 500);
      }
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/send-self-image') {
      const body = await readBody();
      const key = String(body.key ?? '').trim();
      if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
      if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('sendSelfImage')) { sendJson({ ok: false, error: '工具未启用：qq_send_self_image' }, 403); return true; }
      if (ctx.currentMode !== 'reserved2') { sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403); return true; }
      if (!req.headers['x-agent-token']) { sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return true; }
      const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
      if (!target.ok) { sendJson({ ok: false, error: target.error }, target.status); return true; }
      const { kind, id, platform } = target;
      const canonicalKey = target.key || key;
      if (!ctx.modeAllowed(canonicalKey, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
      }
      if (ctx.shouldBlockSilentReply(canonicalKey)) { sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403); return true; }
      const imgReserve = reserveGroupImageQuotaSync(ctx, kind, id, canonicalKey, false);
      if (!imgReserve.allowed) { sendJson({ ok: false, error: imgReserve.reason }, 403); return true; }
      const qqSendStarted = true;
      try {
        const result = await ctx.sendSelfImageV2(key);
        sendJson({ ok: true, key, messageId: result.messageId });
      } catch (error) {
        if (imgReserve.committed && shouldRollbackImageQuota(error, { qqSendStarted })) {
          ctx.botPermissions.releaseImageQuota?.({ groupId: String(id), sessionKey: key, reservation: imgReserve.reservation });
        }
        sendJson({ ok: false, error: `发送形象图片失败：${error?.message ?? error}` }, 500);
      }
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/send-generated-image') {
      const body = await readBody();
      const key = String(body.key ?? '').trim();
      const imagePath = String((body.previewOnly === true ? body.previewPath : body.imagePath) ?? '').trim();
      if (!key || !imagePath) { sendJson({ ok: false, error: 'key 和 imagePath 不能为空' }, 400); return true; }
      if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('sendGeneratedImage')) { sendJson({ ok: false, error: '工具未启用：qq_send_generated_image' }, 403); return true; }
      if (ctx.currentMode !== 'reserved2') { sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403); return true; }
      if (!req.headers['x-agent-token']) { sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return true; }
      const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
      if (!target.ok) { sendJson({ ok: false, error: target.error }, target.status); return true; }
      const { kind, id, platform } = target;
      const canonicalKey = target.key || key;
      if (!ctx.modeAllowed(canonicalKey, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
      }
      if (ctx.shouldBlockSilentReply(canonicalKey)) { sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403); return true; }
      if (body.previewOnly === true) {
        try {
          const preview = await ctx.sendGeneratedImageV2(canonicalKey, imagePath, { previewOnly: true });
          sendJson({ ok: true, ...preview });
        } catch {
          sendJson({ ok: false, error: '仅能预览当前会话十分钟内生成的有效图片（最多 4 MB）' }, 403);
        }
        return true;
      }
      let resendAuth = null;
      let activeGenUserIds = [];
      let activeImageTaskId = '';
      {
        const nowMs = Number(body?._nowMs) > 0 ? Number(body._nowMs) : Date.now();
        const bareKey = normalizeGeneratedTaskSessionKey(canonicalKey);
        const rawLease = ctx.activeTurnReadOnlyLeases?.get?.(canonicalKey) || ctx.activeTurnReadOnlyLeases?.get?.(bareKey) || null;
        const validLease = rawLease && rawLease.expiresAt > nowMs ? rawLease : null;
        activeGenUserIds = Array.isArray(validLease?.imageGenUserIds) ? [...validLease.imageGenUserIds] : [];
        activeImageTaskId = String(validLease?.imageTaskId || '');
        const stConv = ctx.socialV2?.conversations?.get?.(canonicalKey) || ctx.socialV2?.conversations?.get?.(bareKey) || null;
        let isDeliveryOnly = Boolean(
          body?.resendOnly === true
          || validLease?.deliveryOnly
          || (validLease?.enforceActionGate && Array.isArray(validLease.allowedCategories)
            && validLease.allowedCategories.includes('imageSend') && !validLease.allowedCategories.includes('imageGen')),
        );
        let requesterUserIds = Array.isArray(validLease?.imageDeliveryUserIds) ? [...validLease.imageDeliveryUserIds] : [];
        if (!validLease && !isDeliveryOnly && kind === 'group' && Array.isArray(stConv?.unread) && stConv.unread.length > 0) {
          const unreadSniff = sniffWakePromptIntents({ unreadMessages: stConv.unread });
          if (unreadSniff.needsImageDelivery && !unreadSniff.needsImageGen) {
            isDeliveryOnly = true;
            requesterUserIds = unreadSniff.imageDeliveryUserIds || [];
          }
        } else if (isDeliveryOnly && requesterUserIds.length === 0 && Array.isArray(stConv?.unread) && stConv.unread.length > 0) {
          requesterUserIds = sniffWakePromptIntents({ unreadMessages: stConv.unread }).imageDeliveryUserIds || [];
        }
        if (isDeliveryOnly) {
          const ownerQq = String(ctx.cfg?.ownerQQ ?? ctx.cfg?.ownerQq ?? ctx.cfg?.socialV2?.ownerQQ ?? '').trim();
          const adminQqs = [
            ...(Array.isArray(ctx.cfg?.adminQQs) ? ctx.cfg.adminQQs : []),
            ...(Array.isArray(ctx.cfg?.socialV2?.adminQQs) ? ctx.cfg.socialV2.adminQQs : []),
          ].map((x) => String(x).trim()).filter(Boolean);
          const isOwnerCaller = Boolean(
            (typeof ctx.isOwnerSession === 'function' && ctx.isOwnerSession(canonicalKey))
            || requesterUserIds.some((uid) => (ownerQq && uid === ownerQq) || adminQqs.includes(uid) || (typeof ctx.isOwnerUser === 'function' && ctx.isOwnerUser(uid, platform))),
          );
          const preCheck = verifyGeneratedImageResend({
            key: canonicalKey,
            requesterUserIds,
            isOwner: isOwnerCaller,
            now: nowMs,
          });
          if (!preCheck.allowed) {
            sendJson({ ok: false, error: preCheck.error, code: preCheck.code }, preCheck.status || 403);
            return true;
          }
          resendAuth = { enabled: true, requesterUserIds, isOwner: isOwnerCaller, now: nowMs };
        }
      }
      const igGuardRes = reserveImagegenGuardOrReject(ctx, canonicalKey, body, sendJson);
      if (!igGuardRes.allowed) return true;
      const hasGenAt = body.atUserId !== undefined && body.atUserId !== null && String(body.atUserId).trim() !== '';
      const genReserve = reserveGroupImageQuotaSync(ctx, kind, id, canonicalKey, hasGenAt);
      if (!genReserve.allowed) {
        if (igGuardRes.reservation) ctx.refImageStore?.imagegenGuard?.rollback?.(igGuardRes.reservation);
        sendJson({ ok: false, error: genReserve.reason }, 403);
        return true;
      }
      const qqSendStarted = true;
      try {
        const result = await ctx.sendGeneratedImageV2(canonicalKey, imagePath, {
          replyToMessageId: body.replyToMessageId,
          atUserId: body.atUserId,
          requesterUserIds: activeGenUserIds,
          imageTaskId: activeImageTaskId,
          ...(resendAuth ? { resendAuth } : {}),
        });
        ctx.log(`[generated-image] 已发送生成图片 ${key}: ${path.basename(imagePath)}`);
        ctx.appendActivity(`${key} [reserved2] 发送 AI 生成图片`);
        const captionSent = await sendImageCaptionIfAny(ctx, { canonicalKey, key, kind, id, rawCaption: body.caption });
        sendJson({ ok: true, key, messageId: result.messageId, ...(captionSent ? { captionSent: true } : {}) });
      } catch (error) {
        if (igGuardRes.reservation && shouldRollbackImageQuota(error, { qqSendStarted })) {
          ctx.refImageStore?.imagegenGuard?.rollback?.(igGuardRes.reservation);
        }
        if (genReserve.committed && shouldRollbackImageQuota(error, { qqSendStarted })) {
          ctx.botPermissions.releaseImageQuota?.({ groupId: String(id), sessionKey: canonicalKey, reservation: genReserve.reservation });
        }
        if (error?.status === 403) {
          sendJson({ ok: false, error: error.message, ...(error.code ? { code: error.code } : {}) }, 403);
          return true;
        }
        if (error instanceof ImageRateLimitError) {
          sendJson({ ok: false, error: error.message, retryAfterSeconds: error.retryAfterSeconds }, 429);
          return true;
        }
        sendJson({ ok: false, error: `发送生成图片失败：${error?.message ?? error}` }, 500);
      }
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/send-web-image') {
      const body = await readBody();
      const key = String(body.key ?? '').trim();
      const imageUrl = String(body.imageUrl ?? body.url ?? '').trim();
      const fallbackUrl = String(body.fallbackUrl ?? '').trim();
      const caption = typeof body.caption === 'string' ? body.caption.trim() : '';
      if (!key || !imageUrl) { sendJson({ ok: false, error: 'key 和 imageUrl 不能为空' }, 400); return true; }
      if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('sendWebImage')) { sendJson({ ok: false, error: '工具未启用：qq_send_web_image' }, 403); return true; }
      if (ctx.currentMode !== 'reserved2') { sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403); return true; }
      if (!req.headers['x-agent-token']) { sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return true; }
      const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
      if (!target.ok) { sendJson({ ok: false, error: target.error }, target.status); return true; }
      const { kind, id, platform } = target;
      const canonicalKey = target.key || key;
      if (!ctx.modeAllowed(canonicalKey, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
      }
      if (ctx.shouldBlockSilentReply(canonicalKey)) { sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403); return true; }
      if (caption) {
        const capGuard = evaluateReplyGuard(caption, {
          shouldAudit: ctx.shouldAuditKey ? ctx.shouldAuditKey(canonicalKey) : true,
          hasKnownTokenFragment: ctx.hasKnownTokenFragment,
        });
        if (!capGuard.allowed || SENSITIVE_RE.test(caption)) {
          sendJson({ ok: false, error: `安全审计拦截：配文包含疑似敏感凭据或违规内容（${capGuard.reason || 'sensitive_pattern'}），已拒绝发送` }, 403);
          return true;
        }
      }
      const st = ctx.getSocialV2State(canonicalKey);
      const hasWebAt = body.atUserId !== undefined && body.atUserId !== null && String(body.atUserId).trim() !== '';
      const webReserve = reserveGroupImageQuotaSync(ctx, kind, id, canonicalKey, hasWebAt);
      if (!webReserve.allowed) { sendJson({ ok: false, error: webReserve.reason }, 403); return true; }
      let actualReplyToMessageId = null;
      let qqSendStarted = false;
      try {
        if (body.replyToMessageId !== undefined && body.replyToMessageId !== null && String(body.replyToMessageId).trim() !== '') {
          const resolved = await ctx.resolveReplyTargetV2(st, kind, id, String(body.replyToMessageId).trim());
          if (!resolved) {
            if (webReserve.committed) {
              ctx.botPermissions.releaseImageQuota?.({ groupId: String(id), sessionKey: canonicalKey, reservation: webReserve.reservation });
            }
            sendJson({ ok: false, error: `找不到要引用的消息 ${body.replyToMessageId}` }, 400);
            return true;
          }
          actualReplyToMessageId = resolved.messageId;
        }
        qqSendStarted = true;
        const result = await ctx.sendWebImageV2(canonicalKey, {
          imageUrl,
          fallbackUrl,
          replyToMessageId: actualReplyToMessageId,
          atUserId: body.atUserId,
          caption,
        });
        const now = Date.now();
        const recentText = caption ? `[图片] ${caption.slice(0, 160)}` : '[网络图片]';
        st.recentMessages.push({
          ...(result.messageId != null ? { messageId: String(result.messageId) } : {}),
          sender: '我',
          text: recentText,
          plain: recentText,
          quoteTargetIsSelf: false,
          isOwner: false,
          ownerLabel: '',
          isSelf: true,
          media: [],
          hasMedia: false,
          forwardIds: [],
          hasForward: false,
          time: now,
        });
        const rLim = Number(ctx.cfg.socialV2?.context?.recentLimit) || 100;
        if (st.recentMessages.length > rLim) st.recentMessages.splice(0, st.recentMessages.length - rLim);
        recordReplySuccess(st, now);
        st.preSleepWaitSatisfiedAt = 0;
        st.preSleepWaitObservedAt = 0;
        st.preSleepWaitAccumMs = 0;
        let autoMarkedRead = false;
        let markedCount = 0;
        if (body.throughSeq !== undefined && body.throughSeq !== null) {
          try {
            const reqSeq = ctx.requestedReadThroughSeqV2(st, body, true);
            markedCount = ctx.acknowledgeMessagesV2(st, reqSeq);
            const canAutoFinish = !(ctx.isSleepingConfigV2(st.wakeConfig) && ctx.preSleepWaitBlockedV2(st, key));
            if (canAutoFinish) {
              if (!st.wakeConfig.infinite && !st.wakeConfig.sleepUntil) st.wakeConfig.infinite = true;
              ctx.ensureWakeableV2(st, { key });
              st.wakeConfig.confirmedAt = Date.now();
              st.wakeConfig.confirmedBy = 'send_web_image_through_seq';
              ctx.cancelReplyCheckV2(key);
              ctx.markReadCalledKeys.add(key);
              autoMarkedRead = true;
            }
          } catch {}
        }
        ctx.saveSocialV2State();
        ctx.log(`[web-image] 已发送网络图片 ${key}: ${result.usedUrl.slice(0, 90)}${result.usedFallback ? ' (fallback)' : ''}`);
        ctx.appendActivity(`${key} [reserved2] 发送网络图片${caption ? '：' + caption.slice(0, 40) : ''}`);
        sendJson({
          ok: true,
          key,
          messageId: result.messageId,
          usedFallback: result.usedFallback,
          bytes: result.bytes,
          ...(autoMarkedRead ? {
            markedRead: true,
            markedCount,
            unreadCount: st.unread.length,
            turnCompleted: true,
            nextAction: '图片已发出且已读收尾已一步完成，无需再调用 qq_mark_read，请立即结束回复。',
          } : {}),
        });
      } catch (error) {
        if (webReserve.committed && shouldRollbackImageQuota(error, { qqSendStarted })) {
          ctx.botPermissions.releaseImageQuota?.({ groupId: String(id), sessionKey: canonicalKey, reservation: webReserve.reservation });
        }
        if (error instanceof ImageRateLimitError) {
          sendJson({ ok: false, error: error.message, retryAfterSeconds: error.retryAfterSeconds }, 429);
          return true;
        }
        sendJson({ ok: false, error: `发送网络图片失败：${error?.message ?? error}` }, 400);
      }
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/codex-generate-image') {
      const body = await readBody();
      const key = String(body.key ?? '').trim();
      const promptText = String(body.prompt ?? '').trim();
      if (!key || !promptText) { sendJson({ ok: false, error: 'key 和 prompt 不能为空' }, 400); return true; }
      if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('sendGeneratedImage')) { sendJson({ ok: false, error: '工具未启用：生图发送已关闭' }, 403); return true; }
      if (ctx.currentMode !== 'reserved2') { sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403); return true; }
      if (!req.headers['x-agent-token']) { sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return true; }
      const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
      if (!target.ok) { sendJson({ ok: false, error: target.error }, target.status); return true; }
      const { kind, id, platform } = target;
      const canonicalKey = target.key || key;
      if (!ctx.modeAllowed(canonicalKey, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
      }
      if (ctx.shouldBlockSilentReply(canonicalKey)) { sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403); return true; }
      const igGuardRes = reserveImagegenGuardOrReject(ctx, canonicalKey, body, sendJson);
      if (!igGuardRes.allowed) { (ctx.decisionTrace || globalThis.__hakimiDecisionTrace)?.record?.({ key: canonicalKey, category: 'image', outcome: 'blocked', stage: 'imagegen_guard', reason: '命中生图工作室配额或冷却限制', detail: promptText.slice(0, 80), actionHint: { label: '调整生图工作室限流', view: 'persona', targetId: 'section-image-studio' } }); return true; }
      const hasCodexAt = body.atUserId !== undefined && body.atUserId !== null && String(body.atUserId).trim() !== '';
      const codexReserve = reserveGroupImageQuotaSync(ctx, kind, id, canonicalKey, hasCodexAt);
      if (!codexReserve.allowed) { if (igGuardRes.reservation) ctx.refImageStore?.imagegenGuard?.rollback?.(igGuardRes.reservation); (ctx.decisionTrace || globalThis.__hakimiDecisionTrace)?.record?.({ key: canonicalKey, category: 'image', outcome: 'blocked', stage: 'group_image_quota', reason: codexReserve.reason || '命中群图片配额限制', detail: promptText.slice(0, 80), actionHint: { label: '调整群聊图片权限', view: 'sessions', targetId: 'section-bot-permissions' } }); sendJson({ ok: false, error: codexReserve.reason }, 403); return true; }
      if (precheckImageBudgetOrReject({ ctx, canonicalKey, kind, id, promptText, igGuardRes, codexReserve, sendJson })) return true;
      let outFile = '';
      let qqSendStarted = false;
      try {
        const refIds = Array.isArray(body.referenceMessageIds)
          ? body.referenceMessageIds.map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, 3)
          : [];
        const refBuffers = [];
        for (const refId of refIds) {
          let mediaItems = ctx.findMessageMedia(key, refId);
          if (!mediaItems.length && typeof ctx.resolveReplyInfo === 'function' && /^-?[1-9]\d*$/.test(refId)) {
            try {
              const remoteReply = await ctx.resolveReplyInfo(kind, id, refId, ctx.selfUserId ?? null, platform);
              if (Array.isArray(remoteReply?.media) && remoteReply.media.length > 0) {
                mediaItems = remoteReply.media;
              }
            } catch {}
          }
          if (mediaItems.length > 0) {
            const fetchedList = await ctx.fetchMediaData(mediaItems.slice(0, 2));
            for (const img of fetchedList) {
              if (img?.data) {
                refBuffers.push({
                  buffer: Buffer.from(img.data, 'base64'),
                  mimeType: img.mimeType || 'image/jpeg',
                });
              }
              if (refBuffers.length >= 3) break;
            }
          }
          if (refBuffers.length >= 3) break;
        }
        if (refIds.length > 0 && refBuffers.length === 0) {
          if (igGuardRes.reservation) ctx.refImageStore?.imagegenGuard?.rollback?.(igGuardRes.reservation);
          if (codexReserve.committed) {
            ctx.botPermissions.releaseImageQuota?.({ groupId: String(id), sessionKey: canonicalKey, reservation: codexReserve.reservation });
          }
          ctx.log(`[codex-imagegen] 取消盲画 ${key}: 未找到引用消息(${refIds.join(',')})中的可用参考图片`);
          sendJson({
            ok: false,
            error: `未找到引用消息（${refIds.join(', ')}）中的可用参考图片（可能原消息不含图片，或历史生成图已超过保留期被清理），已取消本次生图以避免盲画；请重新发送原图后再编辑。`,
          }, 400);
          return true;
        }
        const studioCfg = ctx.refImageStore?.getStudioConfig?.({ maskSecret: false });
        const appliedRefImages = [];
        const explicitTagIdsTop = Array.isArray(body.referenceTagIds)
          ? body.referenceTagIds.map((x) => String(x ?? '').trim()).filter(Boolean)
          : [];
        if (refBuffers.length < 3 && ctx.refImageStore && (body.disableAutoRef !== true || explicitTagIdsTop.length > 0)) {
          const stForRef = typeof ctx.getSocialV2State === 'function' ? ctx.getSocialV2State(canonicalKey) : null;
          const recentUserTexts = Array.isArray(stForRef?.recentMessages)
            ? stForRef.recentMessages
                .filter((m) => m && !m.isSelf)
                .slice(-3)
                .map((m) => String(m.plain || m.text || '').trim())
                .filter(Boolean)
            : [];
          const baseText = [promptText, ...recentUserTexts].filter(Boolean).join('\n');
          const roleName = typeof ctx.resolveSessionRole === 'function' ? String(ctx.resolveSessionRole(canonicalKey) || '').trim() : '';
          const selfDisp = typeof ctx.getSelfDisplayName === 'function' ? String(ctx.getSelfDisplayName() || '').trim() : '';
          const selfNames = [roleName, selfDisp].filter((s) => s.length >= 2);
          const lowerBase = baseText.toLowerCase();
          const wantSelfRef = body.disableAutoRef !== true && (selfNames.some((n) => lowerBase.includes(n.toLowerCase()))
            || /画(?:一?[张幅个下点]*(?:你自己|自己|你|本人|自画像|头像)|你|自己|本人|自画像)|(?:把|给)(?:你自己|自己|你|本人)画|你(?:自己|本人|的)?(?:自拍|照片|写真|穿搭|衣服|样子|形象|立绘|头像)|自拍|自设|本人|自画像|看看你|(?:拍|发|来|整)一?[张幅个](?:照|照片|自拍|写真)|穿搭|衣服|此刻|现在|在哪|日常|照片|cat|猫猫|哈基米|基米/i.test(baseText));
          const needScheduleLink = ctx.agyDailySchedule && wantSelfRef;
          const linkText = needScheduleLink ? String(ctx.agyDailySchedule.getActiveStudioLinkText() || '') : '';
          const matchText = body.disableAutoRef === true ? '' : [baseText, linkText].filter(Boolean).join('\n');
          const explicitTagIds = explicitTagIdsTop;
          let pinnedSelfId = '';
          if (wantSelfRef && studioCfg?.autoSelfRefInImages !== false && refBuffers.length < 3) {
            const selfEntry = typeof ctx.refImageStore.getSelfEntry === 'function' ? ctx.refImageStore.getSelfEntry() : null;
            if (selfEntry?.id) {
              try {
                const selfData = ctx.refImageStore.readFileBuffer(selfEntry.id);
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
              } catch (selfErr) {
                ctx.log(`[codex-imagegen] 读取本人主设图 ${selfEntry.id} 失败: ${selfErr?.message ?? selfErr}`);
              }
            } else if (typeof ctx.resolveSelfAvatarPath === 'function') {
              const fallbackAvatar = String(ctx.resolveSelfAvatarPath() || '').trim();
              if (fallbackAvatar && fs.existsSync(fallbackAvatar)) {
                try {
                  const avatarBuf = fs.readFileSync(fallbackAvatar);
                  if (avatarBuf.length > 0 && avatarBuf.length <= 8 * 1024 * 1024) {
                    refBuffers.push({
                      buffer: avatarBuf,
                      mimeType: mimeFromBuffer(avatarBuf) || 'image/png',
                      label: '默认猫猫本人主设',
                      note: '未上传自定义主设图时默认沿用内置形象，人物外貌特征请严格以此图为准',
                    });
                    appliedRefImages.push({
                      id: '__builtin_self_avatar__',
                      name: '默认猫猫本人主设',
                      isSelf: true,
                      matchedTags: ['⭐本人默认主设'],
                    });
                  }
                } catch {}
              }
            }
          }
          const matchedRefs = ctx.refImageStore.matchByText(matchText, {
            maxCount: Math.max(0, 3 - refBuffers.length + (pinnedSelfId ? 1 : 0)),
            explicitIds: explicitTagIds,
          });
          for (const m of matchedRefs) {
            if (refBuffers.length >= 3) break;
            if (pinnedSelfId && m.id === pinnedSelfId) continue;
            try {
              const fileData = ctx.refImageStore.readFileBuffer(m.id);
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
            } catch (refErr) {
              ctx.log(`[codex-imagegen] 跳过无效本地参考图 ${m.id}: ${refErr?.message ?? refErr}`);
            }
          }
        }
        const useComfyUiStudio = studioCfg?.provider === 'comfyui' && Boolean(studioCfg.comfyuiBaseUrl);
        const useOpenAiStudio = studioCfg?.provider === 'openai-compat' && Boolean(studioCfg.apiKey);
        const genRes = useComfyUiStudio
          ? await generateImageViaComfyUi({
              baseUrl: studioCfg.comfyuiBaseUrl,
              checkpoint: studioCfg.comfyuiCheckpoint || '',
              negativePrompt: studioCfg.comfyuiNegativePrompt,
              steps: studioCfg.comfyuiSteps,
              cfg: studioCfg.comfyuiCfg,
              workflowJson: studioCfg.comfyuiWorkflowJson || '',
              prompt: promptText,
              referenceImages: refBuffers,
              shape: String(body.shape || '1:1 square').trim(),
              outputDir: path.join(ctx.ROOT, 'cat-workspace', 'codex-out'),
              timeoutMs: 180_000,
            })
          : (useOpenAiStudio
            ? await generateImageViaOpenAiCompat({
                baseUrl: studioCfg.apiBaseUrl,
                authToken: studioCfg.apiKey,
                model: studioCfg.model || 'gpt-image-2.6-flare',
                prompt: promptText,
                referenceImages: refBuffers,
                shape: String(body.shape || '1:1 square').trim(),
                outputDir: path.join(ctx.ROOT, 'cat-workspace', 'codex-out'),
                timeoutMs: 160_000,
              })
            : await generateImageWithCodex({
                prompt: promptText,
                referenceImages: refBuffers,
                shape: String(body.shape || '1:1 square').trim(),
                transparent: Boolean(body.transparent),
                outputDir: path.join(ctx.ROOT, 'cat-workspace', 'codex-out'),
                timeoutMs: 160_000,
              }));
        outFile = genRes.outputPath;
        qqSendStarted = true;
        const sendRes = await ctx.sendGeneratedImageV2(canonicalKey, outFile, {
          replyToMessageId: body.replyToMessageId,
          atUserId: body.atUserId,
        });
        const engineLabel = useComfyUiStudio ? '本地 ComfyUI' : (useOpenAiStudio ? 'OpenAI 兼容接口' : 'Codex');
        ctx.log(`[codex-imagegen] 已通过 ${engineLabel} 生成并发送图片 ${key} (${Math.round(genRes.elapsedMs / 1000)}s, ${Math.round(genRes.bytes / 1024)}KB${appliedRefImages.length ? `, 自动命中参考图=${appliedRefImages.map((x) => x.name).join('/')}` : ''})`);
        ctx.appendActivity(`${key} [reserved2] 发送 ${engineLabel} 生成图片`);
        const captionSent = await sendImageCaptionIfAny(ctx, { canonicalKey, key, kind, id, rawCaption: body.caption });
        sendJson({
          ok: true,
          key,
          messageId: sendRes.messageId,
          elapsedMs: genRes.elapsedMs,
          referenceCount: refBuffers.length,
          matchedRefImages: appliedRefImages,
          ...(captionSent ? { captionSent: true } : {}),
        });
      } catch (error) {
        if (igGuardRes.reservation && (!qqSendStarted || shouldRollbackImageQuota(error, { qqSendStarted }))) {
          ctx.refImageStore?.imagegenGuard?.rollback?.(igGuardRes.reservation);
        }
        if (codexReserve.committed && shouldRollbackImageQuota(error, { qqSendStarted })) {
          ctx.botPermissions.releaseImageQuota?.({ groupId: String(id), sessionKey: canonicalKey, reservation: codexReserve.reservation });
        }
        if (error instanceof ImageRateLimitError) {
          sendJson({ ok: false, error: error.message, retryAfterSeconds: error.retryAfterSeconds }, 429);
          return true;
        }
        ctx.log(`[codex-imagegen] 失败 ${key}:`, error?.message ?? error);
        sendJson({ ok: false, error: `Codex 生图发送失败：${error?.message ?? error}` }, 500, { safeError: true });
      } finally {
        if (outFile) {
          try { fs.unlinkSync(outFile); } catch {}
        }
      }
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/sticker-note') {
      if (!ctx.stickerEnabled()) { sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return true; }
      const body = await readBody();
      const key = String(body.key ?? '').trim();
      const stickerId = String(body.stickerId ?? '').trim();
      if (!key || !stickerId) { sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400); return true; }
      if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('stickerNote')) { sendJson({ ok: false, error: '工具未启用：qq_sticker_note' }, 403); return true; }
      const note = body.note !== undefined && body.note !== null ? String(body.note).trim().slice(0, 200) : undefined;
      const tags = body.tags !== undefined && body.tags !== null ? (Array.isArray(body.tags) ? body.tags.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 20) : []) : undefined;
      const usage = body.usage !== undefined && body.usage !== null ? String(body.usage).trim().slice(0, 200) : undefined;
      const entry = ctx.applyStickerNoteV2(stickerId, note, tags, usage, key);
      if (!entry) { sendJson({ ok: false, error: `找不到表情 ${stickerId} 或无权访问该表情` }, 404); return true; }
      ctx.log(`[sticker] 更新表情本地认知 ${key}: ${entry.id}`);
      sendJson({ ok: true, key, sticker: stickerForScope(entry, key) });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/sticker-remark') {
      if (!ctx.stickerEnabled()) { sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return true; }
      const body = await readBody();
      const key = String(body.key ?? '').trim();
      const stickerId = String(body.stickerId ?? '').trim();
      if (!key || !stickerId) { sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400); return true; }
      if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('setStickerRemark')) { sendJson({ ok: false, error: '工具未启用：qq_set_sticker_remark' }, 403); return true; }
      try {
        const entry = await ctx.setStickerRemarkV2(stickerId, String(body.remark ?? ''), key);
        ctx.log(`[sticker] 修改 QQ 收藏表情备注 ${key}: ${entry.id} -> ${entry.desc}`);
        sendJson({ ok: true, key, sticker: stickerForScope(entry, key) });
      } catch (error) {
        sendJson({ ok: false, error: `修改备注失败：${error?.message ?? error}` }, error?.statusCode || 500);
      }
      return true;
    }
    if (req.method === 'POST' && (url.pathname === '/api/voice/send' || url.pathname === '/api/send/voice')) {
      const body = await readBody();
      const agentToken = String(req.headers['x-agent-token'] ?? '').trim();
      const isAgentCall = Boolean(agentToken) || req.headers['x-agent-call'] !== undefined;
      const voice = ctx.voiceCfg();
      if (isAgentCall) {
        sendJson({
          ok: false,
          error: 'AI 请改用 /api/socialV2/send-voice（带 key + token），禁止使用操作者语音发送通道'
        }, 403);
        return true;
      }
      const key = String(body.target ?? body.key ?? '').trim();
      const parsedTarget = parseTargetKey(key);
      if (!parsedTarget) { sendJson({ ok: false, error: 'target 格式应为 group:群号 或 private:QQ号' }, 400); return true; }
      if (!ctx.modeAllowed(key, parsedTarget.kind, Number(parsedTarget.id), ctx.cfg, ctx.currentMode)) {
        const a = ctx.cfg.allow ?? {};
        sendJson({
          ok: false,
          error: `目标 ${key} 不在白名单内（config.json allow.groups / allow.private：群 ${(a.groups ?? []).join(', ') || '空'}；私聊 ${(a.private ?? []).join(', ') || '空'}）`
        }, 403);
        return true;
      }
      let resolved;
      try {
        resolved = ctx.resolveVoicePathForOperator(body.file ?? body.path ?? '');
      } catch (error) {
        sendJson({ ok: false, error: error?.message ?? String(error) }, 400);
        return true;
      }
      try {
        resolveAudioProcessing({
          volume: body.volume ?? voice.defaultVolume,
          normalize: body.normalize === true,
          loudness: body.loudness ?? voice.loudness
        });
      } catch (error) {
        sendJson({ ok: false, error: error.message }, 400);
        return true;
      }
      const probe = await inspectAudio(resolved.path, { maxBytes: voice.maxBytes, maxSeconds: voice.maxSeconds });
      if (!probe.ok) { sendJson({ ok: false, error: probe.error }, 400); return true; }
      const preview = {
        key,
        file: resolved.path,
        via: resolved.via,
        bytes: probe.size,
        duration: probe.duration,
        codec: probe.codec,
        detail: describeAudio(probe),
        warnings: probe.warnings ?? [],
        limits: { maxSeconds: voice.maxSeconds, maxBytes: voice.maxBytes, maxPerMinute: voice.maxPerMinute, maxPerHour: voice.maxPerHour }
      };
      if (body.dryRun === true) { sendJson({ ok: true, dryRun: true, ...preview }); return true; }
      const now = Date.now();
      try {
        ctx.voiceBudgetCheck('operator:cli', voice);
        const sent = await ctx.sendVoiceV2(key, resolved.path, {
          guard: false,
          audit: true,
          audio: {
            volume: body.volume ?? voice.defaultVolume,
            normalize: body.normalize === true,
            loudness: body.loudness ?? voice.loudness
          }
        });
        ctx.voiceBudgetCommit('operator:cli', now);
        ctx.log(`[voice] (操作者) ${key} 已发送语音 ${path.basename(resolved.path)} (${sent.detail}${sent.audioMode === 'original' ? '' : '，' + sent.audioProcessing}, messageId=${sent.messageId ?? '?'})`);
        ctx.appendActivity(`${key} [voice] (操作者) 发送语音 ${path.basename(resolved.path)} (${sent.detail})`);
        const verification = body.verify === false ? null : await ctx.verifyVoiceMessageSent(sent.messageId);
        let readbackText = null;
        if (body.readback === true && sent.messageId) {
          try {
            const rb = await ctx.bot.call('fetch_ptt_text', { message_id: String(sent.messageId) }, { timeoutMs: 30000 });
            readbackText = rb?.text ?? '';
          } catch (error) {
            ctx.log(`[voice] 转写回读失败：${error?.message ?? error}`);
          }
        }
        sendJson({
          ok: true,
          ...preview,
          messageId: sent.messageId,
          verified: verification?.confirmed === true,
          readback: readbackText,
          audioProcessing: sent.audioProcessing,
          volume: sent.volume,
          loudness: sent.loudness
        });
      } catch (error) {
        if (error instanceof ctx.VoiceRateLimitError) {
          sendJson({ ok: false, error: error.message }, 429);
          return true;
        }
        sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
      }
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/ext-deliver-voice') {
      return handleExtDeliverVoiceRoute(req, ctx, { readBody, sendJson });
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/send-voice') {
      const body = await readBody();
      const token = String(body.token ?? req.headers['x-agent-token'] ?? '').trim();
      const key = String(body.key ?? body.target ?? '').trim();
      const voice = ctx.voiceCfg();
      if (!voice.enabled) { sendJson({ ok: false, error: '语音功能已关闭' }, 403); return true; }
      if (!key) { sendJson({ ok: false, error: 'key 不能为空（格式 group:群号 或 private:QQ号）' }, 400); return true; }
      if (ctx.currentMode !== 'reserved2') { sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403); return true; }
      if (!token) { sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return true; }
      if (!ctx.agentTokenOk(key, token)) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
      if (!ctx.v2ToolEnabled('sendVoice')) { sendJson({ ok: false, error: '工具未启用：qq_send_voice' }, 403); return true; }
      if (!ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (ctx.shouldBlockSilentReply(key)) { sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403); return true; }
      const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
      if (!target.ok) { sendJson({ ok: false, error: target.error }, target.status); return true; }
      const { kind, id, platform } = target;
      if (platform === 'wechat') {
        sendJson({ ok: false, error: '微信通道暂不支持发送 QQ 语音条' }, 400);
        return true;
      }
      if (typeof ctx.modeAllowed === 'function' && !ctx.modeAllowed(key, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
      }
      if (kind === 'group' && typeof ctx.botPermissions?.evaluate === 'function') {
        const pVoicePre = ctx.botPermissions.evaluate({
          action: 'sendVoice',
          actorRole: 'autonomous',
          groupId: String(id),
          sessionKey: key,
          commit: false,
        });
        if (!pVoicePre.allowed) {
          sendJson({ ok: false, error: pVoicePre.reason || '权限矩阵禁止发送语音' }, 403);
          return true;
        }
      }
      let resolved;
      try {
        resolved = ctx.resolveVoicePathForV2(body.voice ?? body.file ?? '');
      } catch (error) {
        sendJson({ ok: false, error: error?.message ?? String(error) }, 400);
        return true;
      }
      try {
        ctx.voiceBudgetCheck(key, voice);
        if (body.dryRun === true) {
          const probe = await inspectAudio(resolved.path, { maxBytes: voice.maxBytes, maxSeconds: voice.maxSeconds });
          if (!probe.ok) { sendJson({ ok: false, error: probe.error }, 400); return true; }
          sendJson({ ok: true, dryRun: true, key, file: resolved.path, detail: describeAudio(probe) });
          return true;
        }
        if (kind === 'group' && typeof ctx.botPermissions?.evaluate === 'function') {
          const pVoiceCommit = ctx.botPermissions.evaluate({
            action: 'sendVoice',
            actorRole: 'autonomous',
            groupId: String(id),
            sessionKey: key,
            commit: true,
          });
          if (!pVoiceCommit.allowed) {
            sendJson({ ok: false, error: pVoiceCommit.reason || '权限矩阵禁止发送语音' }, 403);
            return true;
          }
        }
        const sent = await ctx.sendVoiceForV2(key, body.voice ?? body.file, {
          label: body.label ? String(body.label).slice(0, 100) : '',
          verify: body.verify,
          readback: body.readback === true,
          audio: (body.volume !== undefined || body.normalize === true || body.loudness !== undefined)
            ? { volume: body.volume, normalize: body.normalize === true, loudness: body.loudness }
            : null
        });
        sendJson({
          ok: true,
          key,
          messageId: sent.messageId,
          file: path.basename(sent.file),
          detail: sent.detail,
          audioProcessing: sent.audioProcessing,
          verified: sent.verification?.confirmed === true,
          readback: sent.readback,
          warnings: sent.warnings
        });
      } catch (error) {
        if (error instanceof ctx.VoiceRateLimitError) {
          sendJson({ ok: false, error: error.message }, 429);
          return true;
        }
        sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
      }
      return true;
    }
    if (url.pathname === '/api/voice/tts/config') {
      if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该语音合成管理接口仅控制台管理员可用' }, 403);
        return true;
      }
      const normFn = typeof ctx.normalizeTtsConfig === 'function' ? ctx.normalizeTtsConfig : normalizeTtsConfig;
      const maskFn = typeof ctx.maskTtsConfig === 'function' ? ctx.maskTtsConfig : maskTtsConfig;
      if (req.method === 'GET') {
        const cur = normFn(ctx.cfg?.socialV2?.voice?.tts ?? {});
        const allowAiSpeakTool = ctx.cfg?.socialV2?.tools?.sendVoice === true;
        const scCur = normalizeSmartChimeConfig(ctx.cfg?.socialV2?.smartChime ?? {});
        const autoVoice = {
          privateAutoVoiceProb: scCur.privateAutoVoiceProb,
          groupAutoVoiceProb: scCur.groupAutoVoiceProb,
          autoVoiceMaxChars: scCur.autoVoiceMaxChars,
        };
        sendJson({
          ok: true,
          allowAiSpeakTool,
          autoVoice,
          config: { ...maskFn(cur), allowAiSpeakTool },
          voices: ctx.EDGE_TTS_VOICES || EDGE_TTS_VOICES,
          doubaoVoices: ctx.DOUBAO_TTS_VOICES || DOUBAO_TTS_VOICES,
          googlecloudVoices: ctx.GOOGLECLOUD_TTS_VOICES || GOOGLECLOUD_TTS_VOICES,
        });
        return true;
      }
      if (req.method === 'POST') {
        const body = await readBody();
        const incoming = (body && typeof body.config === 'object' && body.config) ? body.config : body;
        const rawAllowTool = typeof body?.allowAiSpeakTool === 'boolean'
          ? body.allowAiSpeakTool
          : (typeof incoming?.allowAiSpeakTool === 'boolean' ? incoming.allowAiSpeakTool : undefined);
        const rawAutoVoice = (body && typeof body.autoVoice === 'object' && body.autoVoice)
          ? body.autoVoice
          : ((incoming && typeof incoming.autoVoice === 'object' && incoming.autoVoice) ? incoming.autoVoice : null);
        const prev = normFn(ctx.cfg?.socialV2?.voice?.tts ?? {});
        const nextTts = normFn(incoming, prev);
        const prevSendVoiceTool = ctx.cfg?.socialV2?.tools?.sendVoice === true;
        const configFile = path.join(ctx.ROOT, 'config.json');
        const file = ctx.readConfigObject(configFile);
        file.socialV2 = file.socialV2 && typeof file.socialV2 === 'object' ? file.socialV2 : {};
        file.socialV2.voice = file.socialV2.voice && typeof file.socialV2.voice === 'object' ? file.socialV2.voice : {};
        if (nextTts.enabled === true) file.socialV2.voice.enabled = true;
        file.socialV2.voice.tts = nextTts;
        if (typeof rawAllowTool === 'boolean') {
          file.socialV2.tools = file.socialV2.tools && typeof file.socialV2.tools === 'object' ? file.socialV2.tools : {};
          file.socialV2.tools.sendVoice = rawAllowTool;
        }
        if (rawAutoVoice) {
          file.socialV2.smartChime = normalizeSmartChimeConfig(rawAutoVoice, file.socialV2.smartChime ?? ctx.cfg?.socialV2?.smartChime ?? {});
        }
        ctx.atomicWriteJson(configFile, file);
        ctx.cfg.socialV2 = ctx.cfg.socialV2 && typeof ctx.cfg.socialV2 === 'object' ? ctx.cfg.socialV2 : {};
        ctx.cfg.socialV2.voice = ctx.cfg.socialV2.voice && typeof ctx.cfg.socialV2.voice === 'object' ? ctx.cfg.socialV2.voice : {};
        if (nextTts.enabled === true) ctx.cfg.socialV2.voice.enabled = true;
        ctx.cfg.socialV2.voice.tts = nextTts;
        if (typeof rawAllowTool === 'boolean') {
          ctx.cfg.socialV2.tools = ctx.cfg.socialV2.tools && typeof ctx.cfg.socialV2.tools === 'object' ? ctx.cfg.socialV2.tools : {};
          ctx.cfg.socialV2.tools.sendVoice = rawAllowTool;
        }
        if (rawAutoVoice) {
          ctx.cfg.socialV2.smartChime = file.socialV2.smartChime;
        }
        const scNext = normalizeSmartChimeConfig(ctx.cfg?.socialV2?.smartChime ?? {});
        const autoVoice = {
          privateAutoVoiceProb: scNext.privateAutoVoiceProb,
          groupAutoVoiceProb: scNext.groupAutoVoiceProb,
          autoVoiceMaxChars: scNext.autoVoiceMaxChars,
        };
        const nextSendVoiceTool = ctx.cfg?.socialV2?.tools?.sendVoice === true;
        if (prevSendVoiceTool !== nextSendVoiceTool) {
          void refreshClientLsOnebotMcp({
            fetchImpl: ctx.fetchImpl || fetch,
            log: ctx.log || (() => {}),
          }).catch(() => {});
        }
        ctx.log?.(`控制台：已保存 TTS 语音配置 (enabled=${nextTts.enabled}, allowSpeakTool=${nextSendVoiceTool}, spontaneous=${nextTts.spontaneousSpeak}, privAuto=${autoVoice.privateAutoVoiceProb}, groupAuto=${autoVoice.groupAutoVoiceProb}, engine=${nextTts.engine})`);
        sendJson({
          ok: true,
          allowAiSpeakTool: nextSendVoiceTool,
          autoVoice,
          config: { ...maskFn(nextTts), allowAiSpeakTool: nextSendVoiceTool },
          voices: ctx.EDGE_TTS_VOICES || EDGE_TTS_VOICES,
          doubaoVoices: ctx.DOUBAO_TTS_VOICES || DOUBAO_TTS_VOICES,
          googlecloudVoices: ctx.GOOGLECLOUD_TTS_VOICES || GOOGLECLOUD_TTS_VOICES,
        });
        return true;
      }
    }
    if (req.method === 'POST' && url.pathname === '/api/voice/tts/preview') {
      if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '试听接口仅控制台管理员可用' }, 403);
        return true;
      }
      const body = await readBody();
      const normFn = typeof ctx.normalizeTtsConfig === 'function' ? ctx.normalizeTtsConfig : normalizeTtsConfig;
      const synthFn = typeof ctx.synthesizeSpeech === 'function' ? ctx.synthesizeSpeech : synthesizeSpeech;
      const prev = normFn(ctx.cfg?.socialV2?.voice?.tts ?? {});
      const draft = (body && typeof body.config === 'object' && body.config) ? body.config : {};
      const merged = normFn({ ...draft, enabled: true }, prev);
      const previewText = String(body?.text || '主人好呀，这是一条测试语音，听起来自然吗？').trim();
      const previewRoleName = String(body?.roleName || '').trim().slice(0, 64);
      try {
        const cacheDir = path.join(ctx.STATE_DIR, 'voice-cache');
        const res = await synthFn({ text: previewText, config: merged, roleName: previewRoleName, cacheDir, log: ctx.log });
        const buf = fs.readFileSync(res.filePath);
        try { fs.unlinkSync(res.filePath); } catch {}
        sendJson({
          ok: true,
          mimeType: res.mimeType,
          audioBase64: buf.toString('base64'),
          bytes: res.bytes,
          engineUsed: res.engineUsed,
          roleName: res.roleName || '',
          hasRoleBinding: Boolean(res.hasRoleBinding),
          cleanText: res.cleanText,
        });
      } catch (error) {
        sendJson({ ok: false, error: `语音试听失败：${error?.message ?? error}` }, 400);
      }
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/speak') {
      const body = await readBody();
      const token = String(body.token ?? req.headers['x-agent-token'] ?? '').trim();
      const key = String(body.key ?? body.target ?? '').trim();
      const text = String(body.text ?? '').trim();
      const instructions = typeof body.instructions === 'string' ? body.instructions.trim().slice(0, 300) : '';
      const throughSeq = body.throughSeq ?? null;
      if (!key) { sendJson({ ok: false, error: 'key 不能为空（格式 group:群号 或 private:QQ号）' }, 400); return true; }
      if (!text) { sendJson({ ok: false, error: '语音内容 text 不能为空' }, 400); return true; }
      if (ctx.currentMode !== 'reserved2') { sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403); return true; }
      if (!token) { sendJson({ ok: false, error: 'reserved2 模式发送语音必须携带 agent token' }, 403); return true; }
      if (!ctx.agentTokenOk(key, token)) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
      if (!ctx.v2ToolEnabled('sendVoice')) { sendJson({ ok: false, error: '工具未启用：qq_speak' }, 403); return true; }
      if (!ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (ctx.shouldBlockSilentReply(key)) { sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403); return true; }
      const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
      if (!target.ok) { sendJson({ ok: false, error: target.error }, target.status); return true; }
      if (target.platform === 'wechat') {
        sendJson({ ok: false, error: '微信通道暂不支持发送 QQ 语音条' }, 400);
        return true;
      }
      if (typeof ctx.modeAllowed === 'function' && !ctx.modeAllowed(key, target.kind, target.id, ctx.cfg, ctx.currentMode, target.platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
      }
      const needGroupVoicePerm = target.kind === 'group' && typeof ctx.botPermissions?.evaluate === 'function';
      if (needGroupVoicePerm) {
        const pVoicePre = ctx.botPermissions.evaluate({
          action: 'sendVoice',
          actorRole: 'autonomous',
          groupId: String(target.id),
          sessionKey: key,
          commit: false,
        });
        if (!pVoicePre.allowed) {
          sendJson({ ok: false, error: pVoicePre.reason || '权限矩阵禁止发送语音' }, 403);
          return true;
        }
      }
      let voicePermCommitted = false;
      const commitGroupVoicePerm = () => {
        if (!needGroupVoicePerm || voicePermCommitted) return;
        const pVoiceCommit = ctx.botPermissions.evaluate({
          action: 'sendVoice',
          actorRole: 'autonomous',
          groupId: String(target.id),
          sessionKey: key,
          commit: true,
        });
        if (!pVoiceCommit.allowed) {
          const permErr = new Error(pVoiceCommit.reason || '权限矩阵禁止发送语音');
          permErr.httpStatus = 403;
          permErr.code = 'PERMISSION_DENIED';
          throw permErr;
        }
        voicePermCommitted = true;
      };
      try {
        const res = await ctx.speakVoiceV2(key, text, { throughSeq, instructions, onBeforeSend: commitGroupVoicePerm });
        if (needGroupVoicePerm && !voicePermCommitted && res?.ok && !res?.deduplicated) {
          commitGroupVoicePerm();
        }
        sendJson(res);
      } catch (error) {
        if (error?.httpStatus === 403) {
          sendJson({ ok: false, error: error.message }, 403);
          return true;
        }
        if (error instanceof ctx.VoiceRateLimitError) {
          sendJson({ ok: false, error: error.message }, 429);
          return true;
        }
        sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
      }
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/send-sticker') {
      if (!ctx.stickerEnabled()) { sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return true; }
      const body = await readBody();
      const key = String(body.key ?? '').trim();
      const stickerId = String(body.stickerId ?? '').trim();
      const caption = String(body.message ?? body.caption ?? '').trim();
      const replyToMessageId = body.replyToMessageId;
      const atUserId = body.atUserId ?? null;
      if (!key || !stickerId) { sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400); return true; }
      if (caption) {
        sendJson({ ok: false, error: '表情消息不能附带文字；请先用 qq_send_message / qq_reply 把想说的话作为单独气泡发送，再单独 qq_send_sticker 发表情' }, 400);
        return true;
      }
      if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('sendSticker')) { sendJson({ ok: false, error: '工具未启用：qq_send_sticker' }, 403); return true; }
      if (ctx.currentMode !== 'reserved2' && !closedAgentMedia) { sendJson({ ok: false, error: '该接口仅 reserved2 或管理员私聊模式可用' }, 403); return true; }
      if (!req.headers['x-agent-token']) { sendJson({ ok: false, error: '发送表情必须携带 agent token' }, 403); return true; }
      const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
      if (!target.ok) { sendJson({ ok: false, error: target.error }, target.status); return true; }
      const { kind, id, platform } = target;
      if (!ctx.modeAllowed(key, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
      }
      if (kind === 'private' && atUserId) { sendJson({ ok: false, error: '私聊不需要 @' }, 400); return true; }
      if (ctx.shouldBlockSilentReply(key)) { sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403); return true; }
      if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '' && !/^-?[1-9]\d*$/.test(String(replyToMessageId).trim())) {
        sendJson({ ok: false, error: 'replyToMessageId 必须是非零整数（消息 id 可能为负数）' }, 400);
        return true;
      }
      let quotedInfo = null;
      let actualReplyToMessageId = replyToMessageId;
      if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
        const stForReply = ctx.getSocialV2State(key);
        const resolved = await ctx.resolveReplyTargetV2(stForReply, kind, id, String(replyToMessageId).trim(), platform);
        if (!resolved) {
          sendJson({ ok: false, error: '无法解析被引用消息，请确认 message id 正确且属于当前会话（可用 qq_get_message_detail 查看）' }, 400);
          return true;
        }
        quotedInfo = resolved.info;
        actualReplyToMessageId = resolved.messageId;
      }
      const hasStickerAt = kind === 'group' && atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '';
      if (hasStickerAt) {
        const pAtPre = ctx.botPermissions.evaluate({ action: 'atMention', actorRole: 'autonomous', groupId: String(id), sessionKey: key, atCount: 1, commit: false });
        if (!pAtPre.allowed) { sendJson({ ok: false, error: pAtPre.reason }, 403); return true; }
      }
      const sendCfg = sessionSendConfig(ctx.cfg, key, ctx.isOwnerChatSessionKey);
      const now = Date.now();
      try {
        const st = ctx.getSocialV2State(key);
        const stickerGate = evaluateStickerTurnGate(st, ctx.cfg.socialV2?.sticker?.sendProbability);
        if (!stickerGate.allowed) {
          ctx.log(`[sticker] 工具发送表情被概率门控略过 ${key}: ${stickerId} (prob=${Math.round(stickerGate.probability * 100)}%)`);
          sendJson({
            ok: true,
            key,
            sent: 0,
            failed: 0,
            skippedByProbability: true,
            probability: stickerGate.probability,
            nextAction: '本次表情未命中控制台设定的表情包发送概率，已由网关自动略过。请勿再次调用 qq_send_sticker 重试；若本轮尚未发送文字且需要回应对方，请改用 qq_send_message 发送文字回复，否则直接调用 qq_mark_read 结束本轮。',
          });
          return true;
        }
        const maxPerMinute = Number(sendCfg.maxSendPerMinute) || 0;
        const maxPerHour = Number(sendCfg.maxSendPerHour) || 0;
        const recentMinute = (st.sendTimes || []).filter((t) => now - t < 60000).length;
        const recentHour = (st.sendTimes || []).filter((t) => now - t < 3600000).length;
        if ((maxPerMinute > 0 && recentMinute + 1 > maxPerMinute) || (maxPerHour > 0 && recentHour + 1 > maxPerHour)) {
          sendJson({ ok: false, error: '发送频率超限，请稍后再试' }, 429);
          return true;
        }
        if (hasStickerAt) {
          const pAtCommit = ctx.botPermissions.evaluate({ action: 'atMention', actorRole: 'autonomous', groupId: String(id), sessionKey: key, atCount: 1, commit: true });
          if (!pAtCommit.allowed) { sendJson({ ok: false, error: pAtCommit.reason }, 403); return true; }
        }
        st.sendTimes.push(now);
        if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
        const sent = await ctx.sendStickerV2(key, stickerId, {
          replyToMessageId: actualReplyToMessageId,
          atUserId
        });
        const label = sent.entry?.desc || sent.entry?.localNote || '表情包';
        const text = `[表情包:${label}]`;
        st.recentMessages.push({
          messageId: sent.messageId ? String(sent.messageId) : null,
          sender: '我',
          text: truncateText(text, 200),
          plain: truncateText(text, 200),
          quoteTargetIsSelf: false,
          isOwner: false,
          ownerLabel: '',
          isSelf: true,
          media: [],
          hasMedia: false,
          forwardIds: [],
          hasForward: false,
          sticker: { id: sent.entry?.id || stickerId, desc: sent.entry?.desc || '', localNote: sent.entry?.localNote || '' },
          time: Date.now()
        });
        const recentLimit = Number(ctx.cfg.socialV2?.context?.recentLimit) || 100;
        if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
        recordReplySuccess(st, now);
        st.preSleepWaitSatisfiedAt = 0;
        st.preSleepWaitObservedAt = 0;
        st.preSleepWaitAccumMs = 0;
        ctx.saveSocialV2State();
        ctx.scheduleReplyCheckV2(key);
        ctx.log(`[sticker] 工具发送表情 ${key}: ${sent.entry?.id || stickerId}`);
        ctx.appendActivity(`${key} [sticker] 工具发送表情：${label}`);
        sendJson({ ok: true, key, sticker: sent.entry, sent: 1, failed: 0, quoted: quotedInfo });
      } catch (error) {
      const st = ctx.getSocialV2State(key);
        const idx = st.sendTimes.indexOf(now);
        if (idx >= 0) st.sendTimes.splice(idx, 1);
        if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
        ctx.saveSocialV2State();
        ctx.log(`[sticker] 工具发送表情失败 ${key}: ${error?.message ?? error}`);
        sendJson({ ok: false, error: `发送表情失败：${error?.message ?? error}` }, 500);
      }
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/collect-sticker') {
      if (!ctx.stickerEnabled()) { sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return true; }
      const body = await readBody();
      const key = String(body.key ?? '').trim();
      const messageRef = String(body.messageId ?? body.seq ?? '').trim();
      const imageUrl = String(body.imageUrl ?? '').trim();
      const fallbackUrl = String(body.fallbackUrl ?? '').trim();
      const imageIndex = Number.isFinite(Number(body.imageIndex)) ? Math.max(0, Math.round(Number(body.imageIndex))) : 0;
      const compress = body.compress === true;
      const maxEdge = Number(body.maxEdge) || 0;
      const tags = Array.isArray(body.tags) ? body.tags : [];
      const remark = String(body.remark ?? '').trim();
      const usage = typeof body.usage === 'string' ? body.usage.trim().slice(0, 200) : '';
      if (!key || (!messageRef && !imageUrl)) {
        sendJson({ ok: false, error: 'key 不能为空，且必须提供 messageId/seq 或 imageUrl 之一' }, 400);
        return true;
      }
      if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('collectSticker')) { sendJson({ ok: false, error: '工具未启用：qq_collect_sticker' }, 403); return true; }
      const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
      if (!target.ok) { sendJson({ ok: false, error: target.error }, target.status); return true; }
      const st = ctx.getSocialV2State(key);
      const collectCfg = ctx.cfg.socialV2?.sticker?.collect ?? {};
      if (collectCfg.enabled === false) { sendJson({ ok: false, error: 'AI 收藏表情功能已关闭' }, 403); return true; }
      const now = Date.now();
      const maxPerMinute = Math.max(0, Number(collectCfg.maxPerMinute) || 0);
      const maxPerHour = Math.max(0, Number(collectCfg.maxPerHour) || 0);
      const recentMinute = (st.stickerCollectTimes || []).filter((t) => now - t < 60000).length;
      const recentHour = (st.stickerCollectTimes || []).filter((t) => now - t < 3600000).length;
      if ((maxPerMinute > 0 && recentMinute + 1 > maxPerMinute) || (maxPerHour > 0 && recentHour + 1 > maxPerHour)) {
        sendJson({ ok: false, error: '收藏表情太频繁了，请过一会儿再偷图' }, 429);
        return true;
      }
      st.stickerCollectTimes = st.stickerCollectTimes || [];
      st.stickerCollectTimes.push(now);
      if (st.stickerCollectTimes.length > 500) st.stickerCollectTimes = st.stickerCollectTimes.slice(-500);
      try {
        const result = await ctx.collectStickerV2(key, {
          messageId: messageRef,
          imageIndex,
          imageUrl,
          fallbackUrl,
          remark,
          tags,
          usage,
          compress,
          maxEdge,
        });
        if (result.deduplicated) {
          const dupSlotIdx = st.stickerCollectTimes.indexOf(now);
          if (dupSlotIdx >= 0) st.stickerCollectTimes.splice(dupSlotIdx, 1);
        }
        ctx.saveSocialV2State();
        ctx.log(`[sticker] AI ${result.deduplicated ? '收藏命中已有库存(跳过重复上传)' : '收藏表情'} ${key}: ${result.emojiId} (${result.via || 'unknown'})${result.remark ? '（备注：' + result.remark + '）' : ''}${result.compressNote ? ' [' + result.compressNote + ']' : ''}`);
        ctx.appendActivity(`${key} [sticker] AI ${result.deduplicated ? '复用已有表情' : '收藏表情'}：${result.remark || result.emojiId}`);
        sendJson({
          ok: true,
          key,
          sticker: result.entry,
          emojiId: result.emojiId,
          remark: result.remark,
          compressed: Boolean(result.compressed),
          compressNote: result.compressNote || '',
          via: result.via || 'qq_official',
          deduplicated: Boolean(result.deduplicated),
          ...(result.deduplicated ? { note: `库存中已存在同款或高度相似表情（id=${result.emojiId}），已自动跳过重复上传并复用已有收藏` } : {}),
          ...(result.duplicateOf ? { duplicateOf: result.duplicateOf } : {}),
          ...(result.matchReason ? { matchReason: result.matchReason } : {}),
          ...(result.matchDistance !== undefined ? { matchDistance: result.matchDistance } : {}),
        });
      } catch (error) {
        const idx = st.stickerCollectTimes.indexOf(now);
        if (idx >= 0) st.stickerCollectTimes.splice(idx, 1);
        if (st.stickerCollectTimes.length > 500) st.stickerCollectTimes = st.stickerCollectTimes.slice(-500);
        ctx.saveSocialV2State();
        ctx.log(`[sticker] AI 收藏表情失败 ${key}: ${error?.message ?? error}`);
        sendJson({ ok: false, error: `收藏表情失败：${error?.message ?? error}` }, 500);
      }
      return true;
    }
    if (req.method === 'GET' && (url.pathname === '/api/socialV2/voices' || url.pathname === '/api/voice/list')) {
      const key = String(url.searchParams.get('key') ?? '').trim();
      const voice = ctx.voiceCfg();
      const agentCall = Boolean(req.headers['x-agent-token']);
      if (agentCall && !voice.enabled) { sendJson({ ok: false, error: '语音功能已关闭' }, 403); return true; }
      if (agentCall && !key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
      if (agentCall && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
      if (agentCall && !ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (agentCall && !ctx.v2ToolEnabled('sendVoice')) { sendJson({ ok: false, error: '工具未启用：qq_send_voice' }, 403); return true; }
      const wantProbe = url.searchParams.get('probe') !== '0';
      try {
        const targetFiles = listAudioFiles(voice.dir).slice(0, 100);
        const items = new Array(targetFiles.length);
        let probeCursor = 0;
        const workerCount = Math.min(wantProbe ? 6 : 1, Math.max(1, targetFiles.length));
        await Promise.all(Array.from({ length: workerCount }, async () => {
          while (probeCursor < targetFiles.length) {
            const idx = probeCursor++;
            const f = targetFiles[idx];
            const entry = { name: path.relative(voice.dir, f).split(path.sep).join('/') };
            if (wantProbe) {
              const info = await inspectAudio(f, { maxBytes: voice.maxBytes, maxSeconds: voice.maxSeconds });
              entry.ok = info.ok;
              entry.bytes = info.size;
              entry.detail = info.ok ? describeAudio(info) : null;
              entry.seconds = info.duration ?? null;
              if (!info.ok) entry.error = info.error;
            }
            items[idx] = entry;
          }
        }));
        sendJson({
          ok: true,
          key: key || null,
          dir: agentCall ? undefined : voice.dir,
          count: items.length,
          voices: items,
          limits: { maxSeconds: voice.maxSeconds, maxBytes: voice.maxBytes, maxPerMinute: voice.maxPerMinute, maxPerHour: voice.maxPerHour },
          hint: items.length
            ? '用 qq_send_voice 传 name 即可把其中一个当语音发出去'
            : (agentCall ? '语音库为空：请让管理员先把音频放进语音库' : `语音库为空：把音频文件放进 ${voice.dir} 后重试`)
        });
      } catch (error) {
        sendJson({ ok: false, error: `读取语音库失败：${error?.message ?? error}` }, 500);
      }
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/socialV2/sticker-list') {
      if (!ctx.stickerEnabled()) { sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return true; }
      const key = String(url.searchParams.get('key') ?? '').trim();
      const query = String(url.searchParams.get('query') ?? '').trim();
      const pack = String(url.searchParams.get('pack') ?? '').trim();
      const isAgent = Boolean(req.headers['x-agent-token']);
      const compact = isAgent || url.searchParams.get('compact') === 'true' || url.searchParams.get('compact') === '1';
      const maxCount = Math.max(1, Number(ctx.cfg.socialV2?.sticker?.maxListCount) || 250);
      const rawCount = url.searchParams.get('count') ?? url.searchParams.get('limit');
      const count = compact
        ? Math.min(Math.min(maxCount, 40), Math.max(1, Number(rawCount) || (query ? 15 : 20)))
        : Math.min(500, Math.max(1, Math.min(Number(rawCount) || 30, maxCount)));
      const force = false;
      if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
      if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('listStickers')) { sendJson({ ok: false, error: '工具未启用：qq_list_stickers' }, 403); return true; }
      try {
        const synced = await ctx.syncStickerLibrary(force);
        const shareCollectedAcrossGroups = ctx.cfg.socialV2?.sticker?.collect?.shareAcrossGroups === true;
        const visible = typeof ctx.getVisibleStickerEntries === 'function'
          ? ctx.getVisibleStickerEntries(synced?.entries ?? ctx.stickerEntries, key)
          : filterStickerEntries(synced?.entries ?? ctx.stickerEntries, { includeBuiltin: ctx.cfg.socialV2?.sticker?.includeBuiltinStickers !== false, currentKey: key, shareCollectedAcrossGroups });
        const vectorScores = (query && ctx.stickerVectorIndex?.queryStickerVectorScores)
          ? await ctx.stickerVectorIndex.queryStickerVectorScores(query, { timeoutMs: 1200 })
          : null;
        const list = formatStickerList(visible, query, count, key, compact
          ? { pack, compact: true, maxChars: 6000, shareCollectedAcrossGroups, vectorScores }
          : { pack, shareCollectedAcrossGroups, vectorScores });
        const vectorStats = (!compact && ctx.stickerVectorIndex?.getStats) ? ctx.stickerVectorIndex.getStats(visible) : undefined;
        sendJson({ ok: true, key, ...list, ...(vectorStats ? { vectorStats } : {}), syncedAt: synced?.syncedAt ?? ctx.stickerSyncedAt, fromCache: synced?.fromCache ?? false });
      } catch (error) {
        sendJson({ ok: false, error: `获取表情列表失败：${error?.message ?? error}` }, 500);
      }
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/sticker-list') {
      if (!ctx.stickerEnabled()) { sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return true; }
      const body = await readBody();
      const key = String(body.key ?? '').trim();
      const query = String(body.query ?? '').trim();
      const pack = String(body.pack ?? '').trim();
      const isAgent = Boolean(req.headers['x-agent-token']);
      const compact = isAgent || body.compact === true;
      const maxCount = Math.max(1, Number(ctx.cfg.socialV2?.sticker?.maxListCount) || 250);
      const rawCount = body.count ?? body.limit;
      const count = compact
        ? Math.min(Math.min(maxCount, 40), Math.max(1, Number(rawCount) || (query ? 15 : 20)))
        : Math.min(500, Math.max(1, Math.min(Number(rawCount) || 30, maxCount)));
      let force = body.refresh === true;
      if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
      if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('listStickers')) { sendJson({ ok: false, error: '工具未启用：qq_list_stickers' }, 403); return true; }
      if (req.headers['x-agent-token'] && force) {
        const now = Date.now();
        if (now - lastForcedAgentStickerSync < 10000) force = false;
        else lastForcedAgentStickerSync = now;
      }
      try {
        const synced = await ctx.syncStickerLibrary(force);
        const shareCollectedAcrossGroups = ctx.cfg.socialV2?.sticker?.collect?.shareAcrossGroups === true;
        const visible = typeof ctx.getVisibleStickerEntries === 'function'
          ? ctx.getVisibleStickerEntries(synced?.entries ?? ctx.stickerEntries, key)
          : filterStickerEntries(synced?.entries ?? ctx.stickerEntries, { includeBuiltin: ctx.cfg.socialV2?.sticker?.includeBuiltinStickers !== false, currentKey: key, shareCollectedAcrossGroups });
        const vectorScores = (query && ctx.stickerVectorIndex?.queryStickerVectorScores)
          ? await ctx.stickerVectorIndex.queryStickerVectorScores(query, { timeoutMs: 1200 })
          : null;
        const list = formatStickerList(visible, query, count, key, compact
          ? { pack, compact: true, maxChars: 6000, shareCollectedAcrossGroups, vectorScores }
          : { pack, shareCollectedAcrossGroups, vectorScores });
        const vectorStats = (!compact && ctx.stickerVectorIndex?.getStats) ? ctx.stickerVectorIndex.getStats(visible) : undefined;
        sendJson({ ok: true, key, ...list, ...(vectorStats ? { vectorStats } : {}), syncedAt: synced?.syncedAt ?? ctx.stickerSyncedAt, fromCache: synced?.fromCache ?? false });
      } catch (error) {
        sendJson({ ok: false, error: `获取表情列表失败：${error?.message ?? error}` }, 500);
      }
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/compose-music') {
      const body = await readBody();
      const key = String(body?.key ?? '').trim();
      if (!key) { sendJson({ ok: false, code: 'missing_key', error: 'key 不能为空' }, 400); return true; }
      const headerTok = req.headers['x-agent-token'] !== undefined ? String(req.headers['x-agent-token'] || '').trim() : '';
      const effectiveTok = headerTok || String(body?.token ?? '').trim();
      if (!effectiveTok) { sendJson({ ok: false, code: 'missing_token', error: 'reserved2 模式必须携带会话令牌 token' }, 403); return true; }
      if (!ctx.agentTokenOk(key, effectiveTok)) { sendJson({ ok: false, code: 'invalid_token', error: 'agent token 无效' }, 403); return true; }
      if (ctx.currentMode !== 'reserved2') { sendJson({ ok: false, code: 'wrong_mode', error: '该接口仅 reserved2 模式可用' }, 403); return true; }
      if (!ctx.v2SessionAllowed(key)) { sendJson({ ok: false, code: 'session_not_allowed', error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (!ctx.v2ToolEnabled('composeMusic')) { sendJson({ ok: false, code: 'tool_disabled', error: '工具未启用：qq_compose_music' }, 403); return true; }
      const target = validateRouteSessionTarget(key, body?.platform ?? body?.channel, ctx);
      if (!target.ok) { sendJson({ ok: false, code: 'invalid_target', error: target.error }, target.status); return true; }
      const { kind, id, platform } = target;
      const canonicalKey = target.key || key;
      if (!ctx.modeAllowed(canonicalKey, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, code: 'session_not_allowed', error: '目标不在当前模式允许范围内' }, 403);
        return true;
      }
      if (!ctx.extensionManager || typeof ctx.extensionManager.runAction !== 'function') {
        sendJson({ ok: false, code: 'extension_unavailable', error: '扩展管理器未初始化，无法调用 AI 编曲工坊' }, 503);
        return true;
      }
      const st = ctx.getSocialV2State(canonicalKey);
      const isOwnerPrivate = typeof ctx.isOwnerChatSessionKey === 'function'
        ? Boolean(ctx.isOwnerChatSessionKey(canonicalKey))
        : (kind === 'private' && String(ctx.cfg?.ownerQQ || '').trim() !== '' && String(id) === String(ctx.cfg.ownerQQ).trim());
      const liveTurnOwner = (st?.lastWakeOwnerCtx && (Date.now() - (Number(st.lastWakeOwnerCtx.at) || 0)) < 15 * 60_000)
        ? st.lastWakeOwnerCtx
        : resolveTurnComposerOwnerContext({ st, cfg: ctx.cfg, key: canonicalKey, isOwnerSession: isOwnerPrivate });
      const rawReplyText = typeof body?.replyText === 'string' ? extractAndStripHakimiScoreBlocks(body.replyText).cleanText.trim() : '';
      if (rawReplyText) {
        const guard = evaluateReplyGuard(rawReplyText, {
          shouldAudit: ctx.shouldAuditKey ? ctx.shouldAuditKey(canonicalKey) : true,
          hasKnownTokenFragment: ctx.hasKnownTokenFragment,
        });
        if (!guard.allowed || SENSITIVE_RE.test(rawReplyText)) {
          sendJson({ ok: false, code: 'reply_blocked', error: `安全审计拦截：附带回复包含疑似敏感内容（${guard.reason || 'sensitive_pattern'}）` }, 403);
          return true;
        }
      }
      const actRes = await ctx.extensionManager.runAction('fluidsynth-composer', 'composeScore', {
        score: body?.score,
        sessionKey: canonicalKey,
        isOwner: Boolean(liveTurnOwner?.isOwner),
        callerUserId: String(liveTurnOwner?.triggerUserId || ''),
        waitRender: body?.waitRender !== false,
      });
      if (!actRes?.ok) {
        const status = actRes?.status || 400;
        sendJson({
          ok: false,
          code: status === 404 ? 'composer_not_installed' : (status === 403 ? 'composer_disabled' : 'composer_action_error'),
          error: actRes?.error || '调用 AI 编曲工坊失败，请确认已在扩展市场安装并启用 fluidsynth-composer',
        }, status);
        return true;
      }
      const inner = actRes.result && typeof actRes.result === 'object' ? actRes.result : { ok: true, code: 'ok' };
      if (inner.ok === false) {
        const httpCode = inner.code === 'forbidden_not_owner' ? 403 : (inner.code === 'engine_not_ready' ? 503 : 400);
        sendJson({ ...inner, key: canonicalKey }, httpCode);
        return true;
      }
      let replySent = false;
      if (rawReplyText && !ctx.shouldBlockSilentReply?.(canonicalKey)) {
        const permOk = kind !== 'group' || !ctx.botPermissions
          ? true
          : Boolean(ctx.botPermissions.evaluate({ action: 'sendText', actorRole: 'autonomous', groupId: String(id), sessionKey: canonicalKey, commit: true })?.allowed);
        if (permOk && typeof ctx.sendMessagesV2 === 'function') {
          const cleanBubble = truncateText(rawReplyText, Math.max(80, Number(sessionSendConfig(ctx.cfg, canonicalKey, ctx.isOwnerChatSessionKey).maxMessageChars) || 500));
          const sent = await ctx.sendMessagesV2(canonicalKey, [cleanBubble], [400]);
          ctx.recordSentMessagesV2?.(canonicalKey, sent);
          replySent = Array.isArray(sent) && sent.length > 0;
        }
      }
      let markedRead = false;
      let markedCount = 0;
      const doneTs = Date.now();
      if (st) {
        recordReplySuccess(st, doneTs);
      }
      const composeSid = ctx.state?.sessions?.[canonicalKey] || ctx.state?.sessions?.[key];
      if (composeSid) {
        (ctx.sendToolSucceededSessions ?? ctx.getSendToolSucceededSessions?.())?.add?.(composeSid);
      }
      if (body?.throughSeq !== undefined && body?.throughSeq !== null && st && typeof ctx.acknowledgeMessagesV2 === 'function') {
        try {
          const reqSeq = typeof ctx.requestedReadThroughSeqV2 === 'function'
            ? ctx.requestedReadThroughSeqV2(st, { throughSeq: body.throughSeq }, true)
            : Number(body.throughSeq);
          if (Number.isFinite(reqSeq) && reqSeq > 0) {
            markedCount = ctx.acknowledgeMessagesV2(st, reqSeq);
            ctx.cancelReplyCheckV2?.(canonicalKey);
            ctx.getMarkReadCalledKeys?.()?.add(canonicalKey);
            markedRead = true;
          }
        } catch {}
      }
      ctx.saveSocialV2State?.({ key: canonicalKey });
      ctx.appendActivity?.(`${canonicalKey} [AI编曲工坊] 《${inner.title || '新曲目'}》 (${inner.code || 'ok'})`);
      sendJson({
        ...inner,
        ok: true,
        key: canonicalKey,
        replySent,
        markedRead,
        markedCount,
      });
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/stickers') {
      const query = String(url.searchParams.get('query') ?? '').trim();
      const pack = String(url.searchParams.get('pack') ?? '').trim();
      const maxCount = Math.max(1, Number(ctx.cfg.socialV2?.sticker?.maxListCount) || 250);
      const rawCount = url.searchParams.get('count') ?? url.searchParams.get('limit');
      const count = Math.min(500, Math.max(1, Math.min(Number(rawCount) || 30, maxCount)));
      try {
        const synced = await ctx.syncStickerLibrary(false);
        const visible = typeof ctx.getVisibleStickerEntries === 'function'
          ? ctx.getVisibleStickerEntries(synced?.entries ?? ctx.stickerEntries)
          : filterStickerEntries(synced?.entries ?? ctx.stickerEntries, { includeBuiltin: ctx.cfg.socialV2?.sticker?.includeBuiltinStickers !== false });
        const list = formatStickerList(visible, query, count, '', { pack });
        sendJson({ ok: true, ...list, syncedAt: synced?.syncedAt ?? ctx.stickerSyncedAt, fromCache: synced?.fromCache ?? false, writable: ctx.stickerStoreWritable });
      } catch (error) {
        sendJson({ ok: false, error: `获取表情失败：${error?.message ?? error}` }, 500);
      }
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/stickers/sync') {
      try {
        const synced = await ctx.syncStickerLibrary(true);
        sendJson({ ok: true, total: synced?.entries?.length ?? ctx.stickerEntries.length, syncedAt: synced?.syncedAt ?? ctx.stickerSyncedAt });
      } catch (error) {
        sendJson({ ok: false, error: `同步表情失败：${error?.message ?? error}` }, 500);
      }
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/stickers/note') {
      const body = await readBody();
      const stickerId = String(body.stickerId ?? '').trim();
      const note = body.note !== undefined && body.note !== null ? String(body.note).trim().slice(0, 200) : undefined;
      const tags = body.tags !== undefined && body.tags !== null ? (Array.isArray(body.tags) ? body.tags.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 20) : []) : undefined;
      const usage = body.usage !== undefined && body.usage !== null ? String(body.usage).trim().slice(0, 200) : undefined;
      if (!stickerId) { sendJson({ ok: false, error: 'stickerId 不能为空' }, 400); return true; }
      const entry = ctx.applyStickerNoteV2(stickerId, note, tags, usage);
      if (!entry) { sendJson({ ok: false, error: `找不到表情 ${stickerId}` }, 404); return true; }
      sendJson({ ok: true, sticker: entry });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/stickers/remark') {
      const body = await readBody();
      const stickerId = String(body.stickerId ?? '').trim();
      if (!stickerId) { sendJson({ ok: false, error: 'stickerId 不能为空' }, 400); return true; }
      try {
        const entry = await ctx.setStickerRemarkV2(stickerId, String(body.remark ?? ''));
        sendJson({ ok: true, sticker: entry });
      } catch (error) {
        sendJson({ ok: false, error: `修改备注失败：${error?.message ?? error}` }, 500);
      }
      return true;
    }
    if (await handleWechatSendFileRoute(ctx, req, url, { readBody, sendJson, reserveGroupImageQuotaSync })) return true;
    if (await handleExtractAndSendVideoRoute(ctx, req, url, { readBody, sendJson, reserveGroupImageQuotaSync, res })) return true;
    if (await handleSendBiliDigestForwardRoute(ctx, req, url, { readBody, sendJson, reserveGroupImageQuotaSync })) return true;
    return await handleWaitAndInspectRoutes(req, res, url, { readBody, sendJson, closedAgentMedia });
  };
}
