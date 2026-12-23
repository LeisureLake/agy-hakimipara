import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SENSITIVE_RE } from '../sensitive.js';
import { evaluateReplyGuard } from '../v2-hybrid-speedup.js';
import { resolveTurnImageCallerContext } from '../imagegen-guard.js';
import { validateRouteSessionTarget } from '../platform-key.js';
import { extractVideoFromSocialUrl, isSsrfBlockedError } from '../social-video-extractor.js';
import { resolveFfmpeg, syncLiveFfmpegPathFromDisk } from '../voice-core.js';

const PRE_SEND_IMAGE_ERR_RE = /(?:找不到|不存在|缺失|损坏|为空|目录之外|禁止访问|未配置|未设置|未选中|未启用|无法读取|空图|不支持|格式|不能为空|下载.*失败|网络图片.*失败|Codex.*失败|未生成|unsafe|invalid|unsupported|ENOTFOUND|ECONNREFUSED)/i;
const AMBIGUOUS_SEND_ERR_RE = /(?:超时|timeout|timed?\s*out|ETIMEDOUT|AbortError|ONEBOT_RECONFIGURED|ONEBOT_RESET|ONEBOT_CLOSED|WebSocket 已断开|已断开|socket|ECONNRESET|EPIPE)/i;

export function shouldRollbackImageQuota(err, { qqSendStarted = false } = {}) {
  if (!qqSendStarted) return true;
  if (!err || typeof err !== 'object') return false;
  if (err._notSentOverWs === true) return true;
  const code = String(err.code || '').trim();
  if (code === 'ONEBOT_RECONFIGURED' || code === 'ONEBOT_RESET' || code === 'ONEBOT_CLOSED' || code === 'ETIMEDOUT' || code === 'ABORT_ERR') return false;
  const msg = String(err.message ?? err ?? '');
  if (AMBIGUOUS_SEND_ERR_RE.test(msg)) return false;
  return PRE_SEND_IMAGE_ERR_RE.test(msg);
}

export function reserveImagegenGuardOrReject(ctx, canonicalKey, body, sendJson) {
  const guard = ctx.refImageStore?.imagegenGuard;
  if (!guard || typeof guard.reserve !== 'function') return { allowed: true, reservation: null };
  const st = ctx.socialV2?.conversations?.get?.(canonicalKey) || null;
  const caller = resolveTurnImageCallerContext({
    st, cfg: ctx.cfg || {}, sessionKey: canonicalKey,
    isOwnerSession: typeof ctx.isOwnerSession === 'function' ? Boolean(ctx.isOwnerSession(canonicalKey)) : false,
    replyToMessageId: body?.replyToMessageId, atUserId: body?.atUserId,
  });
  const res = guard.reserve({ sessionKey: canonicalKey, callerUserId: caller.userId, isOwner: caller.isOwner });
  if (!res.allowed) {
    ctx.log?.(`[imagegen-guard] 拦截生图 ${canonicalKey} (${res.code || 'blocked'}): ${res.error}`);
    const payload = { ok: false, error: res.error, code: res.code };
    if (res.retryAfterSeconds > 0) payload.retryAfterSeconds = res.retryAfterSeconds;
    sendJson(payload, res.status || 429);
  }
  return res;
}

export function reserveGroupImageQuotaSync(ctx, kind, id, key, hasAt = false) {
  if (kind !== 'group') return { allowed: true, committed: false, reservation: null };
  if (hasAt) {
    const preAt = ctx.botPermissions.evaluate({ action: 'atMention', actorRole: 'autonomous', groupId: String(id), sessionKey: key, atCount: 1, commit: false });
    if (!preAt.allowed) return { allowed: false, reason: preAt.reason, committed: false, reservation: null };
  }
  const pImg = ctx.botPermissions.evaluate({ action: 'sendImage', actorRole: 'autonomous', groupId: String(id), sessionKey: key, commit: true });
  if (!pImg.allowed) return { allowed: false, reason: pImg.reason, committed: false, reservation: null };
  if (hasAt) ctx.botPermissions.evaluate({ action: 'atMention', actorRole: 'autonomous', groupId: String(id), sessionKey: key, atCount: 1, commit: true });
  return { allowed: true, committed: true, reservation: pImg.reservation || null };
}

export async function handleWechatSendFileRoute(ctx, req, url, { readBody, sendJson, reserveGroupImageQuotaSync }) {
  if (req.method !== 'POST' || url.pathname !== '/api/socialV2/wechat-send-file') return false;
  const body = await readBody();
      const key = String(body?.key ?? '').trim();
      let rawFilePath = String(body?.filePath ?? body?.path ?? '').trim();
      const caption = typeof body?.caption === 'string' ? body.caption.trim().slice(0, 300) : '';
      if (!key || !rawFilePath) { sendJson({ ok: false, error: 'key 和 filePath 不能为空' }, 400); return true; }
      if (ctx.currentMode !== 'reserved2') { sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403); return true; }
      const token = String(req.headers['x-agent-token'] ?? body?.token ?? '').trim();
      if (!token) { sendJson({ ok: false, error: 'reserved2 模式发送文件必须携带 agent token' }, 403); return true; }
      if (!ctx.agentTokenOk(key, token)) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
      if (!ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
      if (!ctx.v2ToolEnabled('sendGeneratedImage')) { sendJson({ ok: false, error: '工具未启用：本地文件/图片发送已关闭' }, 403); return true; }
      if (ctx.socialV2.paused) { sendJson({ ok: false, error: '二代 AI 已暂停，不能发送文件' }, 403); return true; }
      const target = validateRouteSessionTarget(key, body?.platform ?? body?.channel, ctx);
      if (!target.ok) { sendJson({ ok: false, error: target.error }, target.status); return true; }
      const { kind, id, platform } = target;
      const canonicalKey = target.key || key;
      if (platform !== 'wechat') { sendJson({ ok: false, error: 'wechat_send_file 仅支持微信会话（wechat:group:* 或 wechat:private:*）' }, 400); return true; }
      if (!ctx.whaleWechatAdapter?.isTransportReady?.()) {
        sendJson({ ok: false, error: '微信 4.x 外部桥当前未在线，无法投递本地文件' }, 503);
        return true;
      }
      if (!ctx.modeAllowed(canonicalKey, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
      }
      if (ctx.shouldBlockSilentReply(canonicalKey)) { sendJson({ ok: false, error: '静默模式已开启，当前不允许发送文件' }, 403); return true; }
      if (rawFilePath.includes('\0')) { sendJson({ ok: false, error: '非法文件路径' }, 400); return true; }
      if (/^file:\/\//i.test(rawFilePath)) {
        try {
          const u = new URL(rawFilePath);
          let p = decodeURIComponent(u.pathname || '');
          if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(p)) p = p.slice(1);
          rawFilePath = p;
        } catch {
          sendJson({ ok: false, error: '无效的 file:// 地址' }, 400);
          return true;
        }
      }
      const candidateHomes = [os.homedir()];
      const activeBotHome = String(ctx.cfg?.agy?.botAgyHome || process.env.BOT_AGY_HOME || '').trim();
      if (activeBotHome) candidateHomes.push(path.resolve(ctx.ROOT, activeBotHome));
      const toRealRoot = (p) => {
        const abs = path.resolve(p);
        try { return fs.existsSync(abs) ? fs.realpathSync(abs) : abs; } catch { return abs; }
      };
      const brainRoots = [...new Set(candidateHomes)].flatMap((hDir) =>
        ['antigravity', 'antigravity-cli', 'antigravity-ide'].flatMap((d) => {
          const raw = path.resolve(hDir, '.gemini', d, 'brain');
          return [...new Set([raw, toRealRoot(raw)])];
        }),
      );
      const catWsRoots = [...new Set([path.resolve(ctx.ROOT, 'cat-workspace'), toRealRoot(path.join(ctx.ROOT, 'cat-workspace'))])];
      const mediaCacheRoots = [...new Set([path.resolve(ctx.STATE_DIR, 'media-cache'), toRealRoot(path.join(ctx.STATE_DIR, 'media-cache'))])];
      const isInside = (base, tgt) => {
        const rel = path.relative(base, tgt);
        return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
      };
      const isAllowedFile = (tgt) => (
        catWsRoots.some((r) => isInside(r, tgt))
        || mediaCacheRoots.some((r) => isInside(r, tgt))
        || (brainRoots.some((r) => isInside(r, tgt)) && !tgt.split(/[\\/]+/).includes('.system_generated'))
      );
      const cleanedRelPath = String(rawFilePath).replace(/^(?:\.[\\/]+)?cat-workspace[\\/]+/i, '');
      const resolvedPath = path.isAbsolute(rawFilePath) ? path.resolve(rawFilePath) : path.resolve(catWsRoots[0], cleanedRelPath);
      if (!isAllowedFile(resolvedPath) || !fs.existsSync(resolvedPath)) {
        sendJson({ ok: false, error: '拒绝发送：文件不存在或不在受控工作区目录（cat-workspace / brain / media-cache）内' }, 403);
        return true;
      }
      const realPath = fs.realpathSync(resolvedPath);
      if (!isAllowedFile(realPath)) {
        sendJson({ ok: false, error: '拒绝发送：文件真实路径超出受控安全目录' }, 403);
        return true;
      }
      const baseName = path.basename(realPath);
      if (/\.(?:env|pem|key|pfx|p12|sqlite|sqlite3|db|wal|shm)$/i.test(baseName)
        || /(?:^|[._-])(?:token|secret|credential|password|config\.json|sessions\.json|console-token)/i.test(baseName)) {
        sendJson({ ok: false, error: '安全护栏拦截：禁止发送疑似包含凭据、配置或状态数据库的文件' }, 403);
        return true;
      }
      const stFile = fs.statSync(realPath);
      if (!stFile.isFile() || stFile.size <= 0) { sendJson({ ok: false, error: '目标不是有效的非空文件' }, 400); return true; }
      if (stFile.size > 25 * 1024 * 1024) { sendJson({ ok: false, error: '文件体积超过 25MB 上限' }, 413); return true; }
      if (/\.(?:txt|md|json|ya?ml|csv|log|js|mjs|cjs|ts|py|html?|xml|ini|toml|sh|bat|ps1)$/i.test(baseName) && stFile.size <= 512 * 1024) {
        const txtSample = fs.readFileSync(realPath, 'utf8');
        const fileGuard = evaluateReplyGuard(txtSample, {
          shouldAudit: ctx.shouldAuditKey ? ctx.shouldAuditKey(canonicalKey) : true,
          hasKnownTokenFragment: ctx.hasKnownTokenFragment,
        });
        if (!fileGuard.allowed || SENSITIVE_RE.test(txtSample)) {
          sendJson({ ok: false, error: `安全审计拦截：待发送文本文件包含疑似敏感凭据（${fileGuard.reason || 'sensitive_pattern'}）` }, 403);
          return true;
        }
      }
      if (caption) {
        const capGuard = evaluateReplyGuard(caption, {
          shouldAudit: ctx.shouldAuditKey ? ctx.shouldAuditKey(canonicalKey) : true,
          hasKnownTokenFragment: ctx.hasKnownTokenFragment,
        });
        if (!capGuard.allowed || SENSITIVE_RE.test(caption)) {
          sendJson({ ok: false, error: `安全审计拦截：配文包含疑似敏感内容（${capGuard.reason || 'sensitive_pattern'}）` }, 403);
          return true;
        }
      }
      const fileReserve = reserveGroupImageQuotaSync(ctx, kind, id, canonicalKey, false);
      if (!fileReserve.allowed) { sendJson({ ok: false, error: fileReserve.reason }, 403); return true; }
      try {
        const displayFileName = String(body?.fileName || baseName).replace(/[\\/:*?"<>|\r\n]+/g, '_').trim().slice(0, 96) || baseName;
        const queuedFile = await ctx.whaleWechatAdapter.enqueueFileSend(canonicalKey, realPath, { fileName: displayFileName });
        if (caption) {
          ctx.whaleWechatAdapter.enqueueAsyncTextMessage(canonicalKey, caption);
        }
        const st = ctx.getSocialV2State(canonicalKey);
        const now = Date.now();
        const recentText = `[文件:${displayFileName}]${caption ? ' ' + caption.slice(0, 120) : ''}`;
        st.recentMessages.push({
          messageId: queuedFile.actionId,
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
        st.lastAiReplyAt = now;
        st.lastActionAt = now;
        st.wakeConfig.noActionCount = 0;
        const sid = ctx.state?.sessions?.[canonicalKey] || ctx.state?.sessions?.[key];
        if (sid) ctx.sendToolSucceededSessions?.add(sid);
        let autoMarkedRead = false;
        let markedCount = 0;
        if (body?.throughSeq !== undefined && body?.throughSeq !== null && String(body.throughSeq).trim() !== '') {
          try {
            const reqSeq = ctx.requestedReadThroughSeqV2(st, body, true);
            markedCount = ctx.acknowledgeMessagesV2(st, reqSeq);
            const canAutoFinish = !(ctx.isSleepingConfigV2(st.wakeConfig) && ctx.preSleepWaitBlockedV2(st, canonicalKey));
            if (canAutoFinish) {
              if (!st.wakeConfig.infinite && !st.wakeConfig.sleepUntil) st.wakeConfig.infinite = true;
              ctx.ensureWakeableV2(st, { key: canonicalKey });
              st.wakeConfig.confirmedAt = now;
              st.wakeConfig.confirmedBy = 'wechat_send_file_through_seq';
              ctx.cancelReplyCheckV2(canonicalKey);
              ctx.markReadCalledKeys.add(canonicalKey);
              autoMarkedRead = true;
            }
          } catch {}
        }
        ctx.saveSocialV2State({ key: canonicalKey });
        ctx.log(`[whale-wechat] 已入队发送微信文件 ${canonicalKey}: ${displayFileName} (${Math.round(queuedFile.bytes / 1024)}KB)`);
        ctx.appendActivity(`${canonicalKey} [reserved2] 发送微信文件：${displayFileName}`);
        sendJson({
          ok: true,
          key: canonicalKey,
          actionId: queuedFile.actionId,
          fileName: displayFileName,
          bytes: queuedFile.bytes,
          ...(caption ? { captionSent: true } : {}),
          ...(autoMarkedRead ? { markedRead: true, markedCount, unreadCount: st.unread.length, turnCompleted: true } : {}),
        });
      } catch (err) {
        if (fileReserve.committed) {
          ctx.botPermissions.releaseImageQuota?.({ groupId: String(id), sessionKey: canonicalKey, reservation: fileReserve.reservation });
        }
        sendJson({ ok: false, error: `发送微信文件失败：${err?.message ?? err}` }, err?.statusCode || 500);
      }
      return true;
}

export async function handleExtractAndSendVideoRoute(ctx, req, url, { readBody, sendJson, reserveGroupImageQuotaSync }) {
  if (req.method !== 'POST' || url.pathname !== '/api/socialV2/extract-and-send-video') return false;
  const body = await readBody();
  const key = String(body?.key ?? '').trim();
  const videoUrl = String(body?.url ?? body?.videoUrl ?? '').trim();
  const sendToChat = body?.sendToChat !== false;
  const caption = typeof body?.caption === 'string' ? body.caption.trim().slice(0, 300) : '';
  if (!key || !videoUrl) { sendJson({ ok: false, error: 'key 和 url 不能为空' }, 400); return true; }
  if (ctx.currentMode !== 'reserved2') { sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403); return true; }
  const token = String(req.headers['x-agent-token'] ?? body?.token ?? '').trim();
  if (!token || !ctx.agentTokenOk(key, token)) { sendJson({ ok: false, error: 'agent token 无效或缺失' }, 403); return true; }
  if (!ctx.v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
  if (typeof ctx.v2ToolEnabled === 'function' && !ctx.v2ToolEnabled('sendExtractedVideo')) {
    sendJson({ ok: false, error: '工具未启用：外链视频提取发群 (sendExtractedVideo) 已在控制台关闭' }, 403);
    return true;
  }
  if (ctx.socialV2?.paused) { sendJson({ ok: false, error: '二代 AI 已暂停，不能提取或发送视频' }, 403); return true; }
  const target = validateRouteSessionTarget(key, body?.platform ?? body?.channel, ctx);
  if (!target.ok) { sendJson({ ok: false, error: target.error }, target.status); return true; }
  const { kind, id, platform } = target;
  const canonicalKey = target.key || key;
  if (!ctx.modeAllowed(canonicalKey, kind, id, ctx.cfg, ctx.currentMode, platform)) {
    sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
    return true;
  }
  if (sendToChat && ctx.shouldBlockSilentReply?.(canonicalKey)) {
    sendJson({ ok: false, error: '静默模式已开启，当前不允许向会话发送视频' }, 403);
    return true;
  }
  if (caption) {
    const capGuard = evaluateReplyGuard(caption, {
      shouldAudit: ctx.shouldAuditKey ? ctx.shouldAuditKey(canonicalKey) : true,
      hasKnownTokenFragment: ctx.hasKnownTokenFragment,
    });
    if (!capGuard.allowed || SENSITIVE_RE.test(caption)) {
      sendJson({ ok: false, error: `安全审计拦截：配文包含疑似敏感内容（${capGuard.reason || 'sensitive_pattern'}）` }, 403);
      return true;
    }
  }

  let extracted;
  try {
    const liveFfmpegPath = syncLiveFfmpegPathFromDisk(ctx.cfg, ctx.ROOT);
    const extraRoot = String(ctx.cfg?.wechat?.whaleWebhook?.managedLauncher?.installDir || '').trim();
    const resolvedFfmpeg = resolveFfmpeg({
      ffmpegPath: process.env.FFMPEG_PATH || liveFfmpegPath || ctx.cfg?.socialV2?.voice?.ffmpegPath || null,
      extraRoots: extraRoot ? [extraRoot] : [],
    });
    extracted = await extractVideoFromSocialUrl(videoUrl, {
      stateDir: ctx.STATE_DIR,
      ffmpegPath: resolvedFfmpeg || '',
      fetchFn: ctx.socialVideoFetchFn || null,
      lookupFn: ctx.socialVideoLookupFn || undefined,
    });
  } catch (err) {
    const status = isSsrfBlockedError(err) ? 403 : (err?.code === 'VIDEO_TOO_LARGE' ? 413 : 502);
    sendJson({ ok: false, error: `外链视频提取失败：${err?.message ?? err}` }, status);
    return true;
  }

  if (!sendToChat) {
    ctx.appendActivity?.(`${canonicalKey} [video_extract] 已解析 ${extracted.platform} 视频供查看`);
    sendJson({
      ok: true,
      sent: false,
      key: canonicalKey,
      platform: extracted.platform,
      title: extracted.title,
      author: extracted.author,
      durationSec: extracted.durationSec,
      sizeBytes: extracted.sizeBytes,
      filePath: extracted.filePath,
      cached: extracted.cached,
    });
    return true;
  }

  const quotaRes = typeof reserveGroupImageQuotaSync === 'function'
    ? reserveGroupImageQuotaSync(ctx, kind, id, canonicalKey, Boolean(body?.atUserId))
    : { allowed: true, committed: false };
  if (!quotaRes.allowed) {
    sendJson({ ok: false, error: quotaRes.reason }, 403);
    return true;
  }

  try {
    let messageId = null;
    if (platform === 'wechat') {
      if (!ctx.whaleWechatAdapter?.isTransportReady?.()) {
        throw new Error('微信 4.x 外部桥当前未在线，无法发送提取的视频文件');
      }
      const cleanTitle = String(extracted.title || extracted.platform || 'video').replace(/[\\/:*?"<>|\r\n]+/g, '_').trim().slice(0, 48) || 'video';
      const actualExt = path.extname(extracted.filePath) || '.mp4';
      const qRes = await ctx.whaleWechatAdapter.enqueueFileSend(canonicalKey, extracted.filePath, { fileName: `${cleanTitle}${actualExt}` });
      messageId = qRes?.actionId || null;
      if (caption) ctx.whaleWechatAdapter.enqueueAsyncTextMessage(canonicalKey, caption);
    } else {
      let actualReplyId = body?.replyToMessageId;
      if (actualReplyId !== undefined && actualReplyId !== null && String(actualReplyId).trim() !== '' && typeof ctx.resolveReplyTargetV2 === 'function') {
        const stForReply = ctx.getSocialV2State?.(canonicalKey);
        const resolved = await ctx.resolveReplyTargetV2(stForReply, kind, id, String(actualReplyId).trim()).catch(() => null);
        if (resolved?.messageId != null) actualReplyId = resolved.messageId;
      }
      const sentRes = await ctx.sendExtractedVideoV2(canonicalKey, extracted.filePath, {
        caption,
        replyToMessageId: actualReplyId,
        atUserId: body?.atUserId,
      });
      messageId = sentRes?.messageId ?? null;
    }

    const summaryLine = `[已提取并发送${extracted.platform}视频${extracted.title ? '：' + extracted.title.slice(0, 48) : ''}]${caption ? ' ' + caption.slice(0, 80) : ''}`;
    ctx.recordSentMessagesV2?.(canonicalKey, [summaryLine]);
    const st = ctx.getSocialV2State?.(canonicalKey);
    const now = Date.now();
    if (st) {
      st.lastAiReplyAt = now;
      st.lastActionAt = now;
      if (st.wakeConfig) st.wakeConfig.noActionCount = 0;
    }
    const sid = ctx.state?.sessions?.[canonicalKey] || ctx.state?.sessions?.[key];
    if (sid) ctx.sendToolSucceededSessions?.add(sid);

    let autoMarkedRead = false;
    let markedCount = 0;
    if (st && body?.throughSeq !== undefined && body?.throughSeq !== null && String(body.throughSeq).trim() !== '') {
      try {
        const reqSeq = ctx.requestedReadThroughSeqV2(st, body, true);
        markedCount = ctx.acknowledgeMessagesV2(st, reqSeq);
        const canAutoFinish = !(ctx.isSleepingConfigV2?.(st.wakeConfig) && ctx.preSleepWaitBlockedV2?.(st, canonicalKey));
        if (canAutoFinish) {
          if (st.wakeConfig && !st.wakeConfig.infinite && !st.wakeConfig.sleepUntil) st.wakeConfig.infinite = true;
          ctx.ensureWakeableV2?.(st, { key: canonicalKey });
          if (st.wakeConfig) {
            st.wakeConfig.confirmedAt = now;
            st.wakeConfig.confirmedBy = 'extract_and_send_video_through_seq';
          }
          ctx.cancelReplyCheckV2?.(canonicalKey);
          ctx.markReadCalledKeys?.add(canonicalKey);
          autoMarkedRead = true;
        }
      } catch {}
    }
    ctx.saveSocialV2State?.({ key: canonicalKey });
    ctx.log?.(`[video-extract] 已提取并发送 ${extracted.platform} 视频 ${canonicalKey} (${Math.round(extracted.sizeBytes / 1024)}KB)`);
    ctx.appendActivity?.(`${canonicalKey} [video_extract] 提取并发送 ${extracted.platform} 视频${extracted.title ? '：' + extracted.title.slice(0, 40) : ''}`);
    sendJson({
      ok: true,
      sent: true,
      key: canonicalKey,
      messageId,
      platform: extracted.platform,
      title: extracted.title,
      author: extracted.author,
      durationSec: extracted.durationSec,
      sizeBytes: extracted.sizeBytes,
      filePath: extracted.filePath,
      cached: extracted.cached,
      ...(autoMarkedRead ? { markedRead: true, markedCount, unreadCount: st.unread.length, turnCompleted: true } : {}),
    });
  } catch (err) {
    if (quotaRes.committed) {
      ctx.botPermissions?.releaseImageQuota?.({ groupId: String(id), sessionKey: canonicalKey, reservation: quotaRes.reservation });
    }
    sendJson({ ok: false, error: `发送提取视频失败：${err?.message ?? err}` }, 500);
  }
  return true;
}
