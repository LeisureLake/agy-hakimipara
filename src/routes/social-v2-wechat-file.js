import { recordReplySuccess } from '../reply-completion.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripHiddenProactiveTags } from '../owner-proactive.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { evaluateReplyGuard, hasExplicitBiliDigestIntent } from '../v2-hybrid-speedup.js';
import { resolveTurnImageCallerContext } from '../imagegen-guard.js';
import { validateRouteSessionTarget } from '../platform-key.js';
import { extractVideoFromSocialUrl, isSsrfBlockedError } from '../social-video-extractor.js';
import { LOCAL_VIDEO_POLICY_DEFAULTS, prepareLocalVideoWithCache } from '../native-media.js';
import { resolveFfmpeg, syncLiveFfmpegPathFromDisk } from '../voice-core.js';
import { normalizeBiliConfig } from '../bili-client.js';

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

const BILI_DIGEST_BV_RE = /\b(BV[0-9A-Za-z]{10})\b/;
const BILI_DIGEST_AV_RE = /(?:\/av|\bav|[?&]aid=)(\d{1,16})\b/i;
const BILI_DIGEST_SHORT_URL_RE = /^https?:\/\/(?:[\w-]+\.)?(?:b23\.tv|bili2233\.cn|bilibili\.com)\/[^\s"'<>]+$/i;

function parseBiliDigestTarget(rawTarget = '') {
  const raw = String(rawTarget ?? '').trim();
  if (!raw) return null;
  const pageMatch = /[?&]p=(\d{1,4})\b/i.exec(raw);
  const page = pageMatch ? Math.max(1, Number(pageMatch[1]) || 1) : 1;
  const partSuffix = page > 1 ? `?p=${page}` : '';
  const bvMatch = BILI_DIGEST_BV_RE.exec(raw);
  if (bvMatch) {
    const bvid = `BV${bvMatch[1].slice(2)}`;
    return { bvid, aid: '', page, canonicalUrl: `https://www.bilibili.com/video/${bvid}${partSuffix}` };
  }
  const avMatch = BILI_DIGEST_AV_RE.exec(raw);
  if (avMatch) {
    const aid = avMatch[1];
    return { bvid: '', aid, page, canonicalUrl: `https://www.bilibili.com/video/av${aid}${partSuffix}` };
  }
  if (BILI_DIGEST_SHORT_URL_RE.test(raw)) {
    return { bvid: '', aid: '', page, canonicalUrl: raw.slice(0, 360) };
  }
  return null;
}

function formatDurationClock(secRaw) {
  const sec = Math.max(0, Math.round(Number(secRaw) || 0));
  if (!sec) return '';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function parseDurationClockToSec(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.round(raw);
  const s = String(raw ?? '').trim();
  if (!s) return 0;
  if (/^\d+$/.test(s)) return Math.round(Number(s));
  const parts = s.split(':').map((p) => Number(p.trim()));
  if (parts.length === 2 && parts.every((n) => Number.isFinite(n) && n >= 0)) {
    return Math.round(parts[0] * 60 + parts[1]);
  }
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n) && n >= 0)) {
    return Math.round(parts[0] * 3600 + parts[1] * 60 + parts[2]);
  }
  return 0;
}

function findCachedBiliVideoEntry(cacheObj, parsedTarget) {
  const entries = (cacheObj && typeof cacheObj === 'object' && cacheObj.entries && typeof cacheObj.entries === 'object')
    ? cacheObj.entries
    : {};
  const targetPage = parsedTarget.page || 1;
  for (const item of Object.values(entries)) {
    if (!item || typeof item !== 'object') continue;
    if (Number(item.page || 1) !== targetPage) continue;
    if (parsedTarget.bvid && String(item.bvid || '').toLowerCase() === parsedTarget.bvid.toLowerCase()) {
      return item;
    }
    if (parsedTarget.aid && String(item.aid || '') === String(parsedTarget.aid)) {
      return item;
    }
  }
  return null;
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
        recordReplySuccess(st, now);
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

export async function handleExtractAndSendVideoRoute(ctx, req, url, { readBody, sendJson, reserveGroupImageQuotaSync, res = null }) {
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

  if (sendToChat && platform === 'wechat' && !ctx.whaleWechatAdapter?.isTransportReady?.()) {
    sendJson({ ok: false, error: '微信 4.x 外部桥当前未在线，无法发送提取的视频文件' }, 503);
    return true;
  }

  const abortCtrl = new AbortController();
  const onReqClosed = () => {
    if (req?.complete === true && !req?.aborted && !req?.socket?.destroyed) return;
    if (!res?.writableEnded && !abortCtrl.signal.aborted) {
      abortCtrl.abort(new Error('client_disconnected'));
    }
  };
  const onResClosed = () => {
    if (!res?.writableEnded && !abortCtrl.signal.aborted) {
      abortCtrl.abort(new Error('client_disconnected'));
    }
  };
  req?.on?.('close', onReqClosed);
  res?.on?.('close', onResClosed);
  const cleanupDisconnectListeners = () => {
    req?.off?.('close', onReqClosed);
    res?.off?.('close', onResClosed);
  };

  let extracted;
  let resolvedFfmpeg = '';
  try {
    const liveFfmpegPath = syncLiveFfmpegPathFromDisk(ctx.cfg, ctx.ROOT);
    const extraRoot = String(ctx.cfg?.wechat?.whaleWebhook?.managedLauncher?.installDir || '').trim();
    resolvedFfmpeg = resolveFfmpeg({
      ffmpegPath: process.env.FFMPEG_PATH || liveFfmpegPath || ctx.cfg?.socialV2?.voice?.ffmpegPath || null,
      extraRoots: extraRoot ? [extraRoot] : [],
    }) || '';
    extracted = await extractVideoFromSocialUrl(videoUrl, {
      stateDir: ctx.STATE_DIR,
      ffmpegPath: resolvedFfmpeg,
      fetchFn: ctx.socialVideoFetchFn || null,
      lookupFn: ctx.socialVideoLookupFn || undefined,
    });
  } catch (err) {
    cleanupDisconnectListeners();
    if (abortCtrl.signal.aborted) return true;
    const status = isSsrfBlockedError(err) ? 403 : (err?.code === 'VIDEO_TOO_LARGE' ? 413 : 502);
    sendJson({ ok: false, error: `外链视频提取失败：${err?.message ?? err}` }, status);
    return true;
  }

  if (abortCtrl.signal.aborted) {
    cleanupDisconnectListeners();
    return true;
  }

  if (!sendToChat) {
    try {
      const isOwner = (typeof ctx.isOwnerAgentToken === 'function' && Boolean(ctx.isOwnerAgentToken(token)))
        || (typeof ctx.isOwnerSession === 'function' && Boolean(ctx.isOwnerSession(canonicalKey)));
      const watchMsgId = `ext_${extracted.cacheKey || path.basename(extracted.filePath, path.extname(extracted.filePath))}`;
      const prepared = await prepareLocalVideoWithCache({
        sourceFilePath: extracted.filePath,
        stateDir: ctx.STATE_DIR,
        sessionKey: canonicalKey,
        messageId: watchMsgId,
        isOwner,
        forceRewatch: true,
        durationSec: Number(extracted.durationSec) || 0,
        ffmpegPath: resolvedFfmpeg,
        targetMaxBytes: LOCAL_VIDEO_POLICY_DEFAULTS.targetMaxBytes,
        signal: abortCtrl.signal,
      });
      if (abortCtrl.signal.aborted || prepared?.aborted) return true;
      if (!prepared?.ok || !prepared.filePath) {
        sendJson({
          ok: false,
          error: `外链视频观看准备失败：${prepared?.error || '超出 14MB 原生观看上限'}`,
        }, 413);
        return true;
      }
      ctx.appendActivity?.(`${canonicalKey} [video_extract] 已解析 ${extracted.platform} 视频供查看`);
      sendJson({
        ok: true,
        sent: false,
        key: canonicalKey,
        platform: extracted.platform,
        title: extracted.title,
        author: extracted.author,
        durationSec: prepared.durationSec || extracted.durationSec,
        sizeBytes: prepared.bytes,
        rawSizeBytes: extracted.sizeBytes,
        filePath: prepared.filePath,
        cached: Boolean(extracted.cached && prepared.cached),
        transcoded: Boolean(prepared.transcoded),
        clipMode: prepared.clipMode || 'full',
        videoKey: prepared.videoKey || '',
      });
      return true;
    } finally {
      cleanupDisconnectListeners();
    }
  }

  const WECHAT_FILE_SEND_MAX_BYTES = 50 * 1024 * 1024;
  let wechatVideoPath = extracted.filePath;
  let wechatVideoBytes = Number(extracted.sizeBytes) || 0;
  if (platform === 'wechat') {
    if (!wechatVideoBytes && wechatVideoPath) {
      try { wechatVideoBytes = fs.statSync(wechatVideoPath).size; } catch {}
    }
    if (wechatVideoBytes > WECHAT_FILE_SEND_MAX_BYTES) {
      if (!resolvedFfmpeg) {
        cleanupDisconnectListeners();
        sendJson({
          ok: false,
          error: `提取的视频体积 (${Math.round(wechatVideoBytes / 1024 / 1024)}MB) 超过微信 50MB 文件投递上限，且未检测到 ffmpeg 无法自动压缩`,
        }, 413);
        return true;
      }
      const wxPrep = await prepareLocalVideoWithCache({
        sourceFilePath: extracted.filePath,
        stateDir: ctx.STATE_DIR,
        sessionKey: canonicalKey,
        messageId: `wxsend_${extracted.cacheKey || path.basename(extracted.filePath, path.extname(extracted.filePath))}`,
        isOwner: true,
        forceRewatch: true,
        durationSec: Number(extracted.durationSec) || 0,
        ffmpegPath: resolvedFfmpeg,
        targetMaxBytes: 45 * 1024 * 1024,
        signal: abortCtrl.signal,
      });
      if (abortCtrl.signal.aborted || wxPrep?.aborted) {
        cleanupDisconnectListeners();
        return true;
      }
      if (!wxPrep?.ok || !wxPrep.filePath || wxPrep.bytes > WECHAT_FILE_SEND_MAX_BYTES) {
        cleanupDisconnectListeners();
        sendJson({
          ok: false,
          error: `提取的视频体积超过微信 50MB 投递上限且自动压缩失败：${wxPrep?.error || '超出 50MB'}`,
        }, 413);
        return true;
      }
      wechatVideoPath = wxPrep.filePath;
      wechatVideoBytes = wxPrep.bytes;
    }
  }

  const quotaRes = typeof reserveGroupImageQuotaSync === 'function'
    ? reserveGroupImageQuotaSync(ctx, kind, id, canonicalKey, Boolean(body?.atUserId))
    : { allowed: true, committed: false };
  if (!quotaRes.allowed) {
    cleanupDisconnectListeners();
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
      const actualExt = path.extname(wechatVideoPath) || '.mp4';
      const qRes = await ctx.whaleWechatAdapter.enqueueFileSend(canonicalKey, wechatVideoPath, { fileName: `${cleanTitle}${actualExt}` });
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
      recordReplySuccess(st, now);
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
      sizeBytes: platform === 'wechat' ? wechatVideoBytes : extracted.sizeBytes,
      filePath: platform === 'wechat' ? wechatVideoPath : extracted.filePath,
      cached: extracted.cached,
      ...(autoMarkedRead ? { markedRead: true, markedCount, unreadCount: st.unread.length, turnCompleted: true } : {}),
    });
  } catch (err) {
    if (quotaRes.committed) {
      ctx.botPermissions?.releaseImageQuota?.({ groupId: String(id), sessionKey: canonicalKey, reservation: quotaRes.reservation });
    }
    sendJson({ ok: false, error: `发送提取视频失败：${err?.message ?? err}` }, 500);
  } finally {
    cleanupDisconnectListeners();
  }
  return true;
}

const BILI_DIGEST_TASK_TTL_MS = 15 * 60 * 1000;
const BILI_DIGEST_STUCK_IN_PROGRESS_TTL_MS = 30 * 60 * 1000;
const BILI_DIGEST_TASK_MAX = 128;
export const biliDigestTasks = new Map();
const biliDigestInFlight = new Map();

export function pruneBiliDigestTasks(now = Date.now()) {
  for (const [tid, entry] of biliDigestTasks.entries()) {
    const ageMs = now - (entry.updatedAt || entry.startedAt || 0);
    if (entry.status !== 'in_progress' && ageMs > BILI_DIGEST_TASK_TTL_MS) {
      biliDigestTasks.delete(tid);
    } else if (entry.status === 'in_progress' && ageMs > BILI_DIGEST_STUCK_IN_PROGRESS_TTL_MS) {
      biliDigestTasks.delete(tid);
    }
  }
  while (biliDigestTasks.size > BILI_DIGEST_TASK_MAX) {
    let victimKey = '';
    for (const [tid, entry] of biliDigestTasks.entries()) {
      if (entry.status !== 'in_progress') {
        victimKey = tid;
        break;
      }
    }
    if (!victimKey) {
      victimKey = biliDigestTasks.keys().next().value || '';
    }
    if (!victimKey) break;
    biliDigestTasks.delete(victimKey);
  }
}

function sanitizeParsedBiliTarget(parsed) {
  if (!parsed) return null;
  if (parsed.bvid || parsed.aid) return parsed;
  try {
    const u = new URL(parsed.canonicalUrl);
    if (u.username || u.password) return null;
    u.search = '';
    u.hash = '';
    if (parsed.page > 1) u.searchParams.set('p', String(parsed.page));
    return { ...parsed, canonicalUrl: u.toString().slice(0, 360) };
  } catch {
    return null;
  }
}

function finalizeDigestSessionAck(ctx, { key, canonicalKey, body, confirmedBy, summaryLine, now = Date.now() }) {
  if (summaryLine) ctx.recordSentMessagesV2?.(canonicalKey, [summaryLine]);
  const st = ctx.getSocialV2State?.(canonicalKey);
  if (st) {
    recordReplySuccess(st, now);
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
          st.wakeConfig.confirmedBy = confirmedBy;
        }
        ctx.cancelReplyCheckV2?.(canonicalKey);
        ctx.markReadCalledKeys?.add(canonicalKey);
        autoMarkedRead = true;
      }
    } catch {}
  }
  ctx.saveSocialV2State?.({ key: canonicalKey });
  return { st, autoMarkedRead, markedCount };
}

export async function handleSendBiliDigestForwardRoute(
  ctx,
  req,
  url,
  { readBody, sendJson, reserveGroupImageQuotaSync: routeReserveQuota = reserveGroupImageQuotaSync },
) {
  if (req.method !== 'POST' || url.pathname !== '/api/socialV2/send-bili-digest-forward') return false;
  const body = await readBody();
  const key = String(body?.key ?? '').trim();
  const queryTaskId = String(body?.taskId ?? '').trim();
  const videoOnly = body?.videoOnly === true;
  const rawTarget = String(body?.target ?? body?.url ?? body?.bvid ?? '').trim();
  const summary = stripHiddenProactiveTags(String(body?.summary ?? body?.digest ?? body?.text ?? '')).trim().slice(0, 2400);

  if (!key) {
    sendJson({ ok: false, error: 'key 不能为空' }, 400);
    return true;
  }
  if (ctx.currentMode !== 'reserved2') {
    sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
    return true;
  }
  const token = String(req.headers['x-agent-token'] ?? body?.token ?? '').trim();
  if (!token || !ctx.agentTokenOk(key, token)) {
    sendJson({ ok: false, error: 'agent token 无效或缺失' }, 403);
    return true;
  }
  if (!ctx.v2SessionAllowed(key)) {
    sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
    return true;
  }
  const target = validateRouteSessionTarget(key, body?.platform ?? body?.channel, ctx);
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

  pruneBiliDigestTasks();
  if (queryTaskId) {
    const existingTask = biliDigestTasks.get(queryTaskId);
    if (!existingTask || existingTask.key !== canonicalKey) {
      sendJson({ ok: false, error: '未找到当前会话对应的省流打包任务或任务已过期' }, 404);
      return true;
    }
    const pollWaitMs = Number.isFinite(Number(body?.waitBudgetMs))
      ? Math.max(0, Math.min(15_000, Math.round(Number(body.waitBudgetMs))))
      : 0;
    if (existingTask.status === 'in_progress' && existingTask.promise && pollWaitMs > 0) {
      await Promise.race([
        existingTask.promise.catch(() => {}),
        new Promise((r) => setTimeout(r, pollWaitMs)),
      ]);
    }
    if (existingTask.status === 'in_progress') {
      sendJson({
        ok: true,
        key: canonicalKey,
        taskId: existingTask.taskId,
        status: 'in_progress',
        pendingDelivery: true,
        target: existingTask.target,
        startedAt: existingTask.startedAt,
      }, 202);
      return true;
    }
    if (existingTask.status === 'failed') {
      sendJson({
        ok: false,
        key: canonicalKey,
        taskId: existingTask.taskId,
        status: 'failed',
        error: existingTask.error || '省流打包任务失败',
      }, existingTask.httpStatus || 500);
      return true;
    }
    sendJson({
      ...existingTask.payload,
      taskId: existingTask.taskId,
      status: existingTask.payload?.deliveryStatus === 'queued' ? 'queued' : 'completed',
      fromTaskQuery: true,
    }, existingTask.httpStatus || 200);
    return true;
  }

  if (!rawTarget || (!videoOnly && !summary)) {
    sendJson({ ok: false, error: videoOnly ? 'key 和 target（B站 BV/链接）不能为空' : 'key、target（B站 BV/链接）和 summary（省流总结）不能为空' }, 400);
    return true;
  }
  if (ctx.socialV2?.paused) {
    sendJson({ ok: false, error: '二代 AI 已暂停，不能发送省流合并转发' }, 403);
    return true;
  }
  const normBili = typeof ctx.normalizeBiliConfig === 'function' ? ctx.normalizeBiliConfig : normalizeBiliConfig;
  const bCfg = normBili(ctx.cfg?.bilibili);
  if (!bCfg.enabled) {
    sendJson({ ok: false, error: 'B 站联动总开关未开启，请在控制台「B 站接入」页开启「启用 B 站联动总开关」' }, 403);
    return true;
  }
  if (!bCfg.digestForwardEnabled) {
    sendJson({ ok: false, error: 'B 站省流打包合并转发未开启，请在控制台「B 站接入」页开启「允许 B 站省流打包合并转发」' }, 403);
    return true;
  }
  if (videoOnly && bCfg.digestForwardIncludeVideo === false) {
    sendJson({ ok: false, error: '控制台已关闭省流附带原视频，无法执行仅视频补发' }, 403);
    return true;
  }
  if (ctx.shouldBlockSilentReply?.(canonicalKey)) {
    sendJson({ ok: false, error: '静默模式已开启，当前不允许向会话发送消息' }, 403);
    return true;
  }

  const isOwnerCaller = Boolean(
    (typeof ctx.isOwnerAgentToken === 'function' && ctx.isOwnerAgentToken(token))
    || (typeof ctx.isOwnerChatSessionKey === 'function' && ctx.isOwnerChatSessionKey(canonicalKey))
    || (typeof ctx.isOwnerSession === 'function' && ctx.isOwnerSession(canonicalKey)),
  );
  const stPre = ctx.getSocialV2State?.(canonicalKey) || null;
  if (!isOwnerCaller) {
    const leaseMap = ctx.activeTurnReadOnlyLeases instanceof Map ? ctx.activeTurnReadOnlyLeases : null;
    const rawLease = leaseMap ? (leaseMap.get(canonicalKey) || leaseMap.get(key) || null) : null;
    const activeLease = (rawLease && (!rawLease.expiresAt || rawLease.expiresAt > Date.now())) ? rawLease : null;
    if (activeLease?.enforceActionGate) {
      const allowedCats = Array.isArray(activeLease.allowedCategories) ? activeLease.allowedCategories : [];
      if (!allowedCats.includes('biliDigest')) {
        sendJson({ ok: false, error: '当前回合未检测到明确的 B 站省流/总结打包请求，已按最小权限原则拒绝发送合并转发' }, 403);
        return true;
      }
    } else {
      const isExternalTurn = String(req.headers?.['x-hakimi-external-turn'] || '') === '1';
      const hasTurnMessages = Boolean(((stPre?.unread?.length || 0) + (stPre?.recentMessages?.length || 0)) > 0);
      if (isExternalTurn || ctx.enforceDigestTurnIntent === true || (leaseMap && hasTurnMessages)) {
        const selfNames = [
          typeof ctx.getSelfDisplayName === 'function' ? ctx.getSelfDisplayName() : '',
          ctx.cfg?.workspaceTitle || '',
        ].filter(Boolean);
        const hasDigestIntent = hasExplicitBiliDigestIntent({
          unreadMessages: stPre?.unread || [],
          recentMessages: stPre?.recentMessages || [],
          isPrivate: kind === 'private',
          isOwner: false,
          directedWake: true,
          allowRecentFallback: true,
          selfNames,
        });
        if (!hasDigestIntent) {
          sendJson({ ok: false, error: '当前会话未检测到明确的 B 站省流/总结请求，已拒绝自动打包合并转发' }, 403);
          return true;
        }
      }
    }
  }

  const parsedTarget = sanitizeParsedBiliTarget(parseBiliDigestTarget(rawTarget));
  if (!parsedTarget) {
    sendJson({ ok: false, error: '无法识别有效的 B 站视频 BV 号、av 号或链接' }, 400);
    return true;
  }

  let verifiedAtUserId = '';
  if (body?.atUserId !== undefined && body?.atUserId !== null && String(body.atUserId).trim() !== '') {
    if (platform === 'wechat') {
      sendJson({ ok: false, error: '微信省流通道不支持 QQ atUserId 参数' }, 400);
      return true;
    }
    if (kind === 'private') {
      sendJson({ ok: false, error: '私聊不支持 atUserId 点名' }, 400);
      return true;
    }
    verifiedAtUserId = String(body.atUserId).trim();
    if (!/^[1-9]\d{3,19}$/.test(verifiedAtUserId)) {
      sendJson({ ok: false, error: 'atUserId 必须是有效的正整数 QQ 号，且不能为 all' }, 400);
      return true;
    }
    if (ctx.botPermissions?.evaluate) {
      const preAt = ctx.botPermissions.evaluate({
        action: 'atMention',
        actorRole: 'autonomous',
        groupId: String(id),
        sessionKey: canonicalKey,
        atCount: 1,
        commit: false,
      });
      if (!preAt.allowed) {
        sendJson({ ok: false, error: preAt.reason || '当前群聊不允许 @ 提及群成员' }, 403);
        return true;
      }
    }
    if (typeof ctx.assertGroupMember === 'function') {
      const memberErr = await ctx.assertGroupMember(id, verifiedAtUserId, platform);
      if (memberErr) {
        sendJson({ ok: false, error: typeof memberErr === 'string' ? memberErr : '目标成员不在当前群聊内' }, 400);
        return true;
      }
    }
  }

  let verifiedReplyId = '';
  if (body?.replyToMessageId !== undefined && body?.replyToMessageId !== null && String(body.replyToMessageId).trim() !== '') {
    if (platform === 'wechat') {
      sendJson({ ok: false, error: '微信省流通道不支持 QQ replyToMessageId 引用参数' }, 400);
      return true;
    }
    verifiedReplyId = String(body.replyToMessageId).trim();
    if (!/^-?[1-9]\d*$/.test(verifiedReplyId)) {
      sendJson({ ok: false, error: 'replyToMessageId 必须是非零整数（消息 id 可能为负数）' }, 400);
      return true;
    }
    if (typeof ctx.resolveReplyTargetV2 === 'function') {
      let resolvedReply = null;
      try {
        resolvedReply = await ctx.resolveReplyTargetV2(stPre, kind, id, verifiedReplyId);
      } catch (replyErr) {
        sendJson({ ok: false, error: `无效的引用消息：${replyErr?.message ?? replyErr}` }, 400);
        return true;
      }
      if (!resolvedReply || resolvedReply.error) {
        sendJson({ ok: false, error: resolvedReply?.error || '找不到要引用的当前会话消息' }, 400);
        return true;
      }
      if (resolvedReply.messageId != null) verifiedReplyId = String(resolvedReply.messageId).trim();
    } else {
      const pool = [...(stPre?.unread || []), ...(stPre?.recentMessages || [])].filter(Boolean);
      if (pool.length > 0) {
        const hit = pool.find((m) => String(m?.messageId ?? '') === verifiedReplyId || String(m?.seq ?? '') === verifiedReplyId);
        if (!hit) {
          sendJson({ ok: false, error: '找不到要引用的当前会话消息（replyToMessageId 不属于当前会话）' }, 400);
          return true;
        }
        if (hit.messageId !== undefined && hit.messageId !== null && /^-?[1-9]\d*$/.test(String(hit.messageId).trim())) {
          verifiedReplyId = String(hit.messageId).trim();
        }
      }
    }
  }

  const shouldAudit = ctx.shouldAuditKey ? ctx.shouldAuditKey(canonicalKey) : true;
  const redactTokens = typeof ctx.redactKnownTokensOnly === 'function'
    ? (s) => String(ctx.redactKnownTokensOnly(s) ?? '')
    : (s) => String(s ?? '');
  const auditField = (val) => {
    const s = String(val ?? '');
    if (!s) return { allowed: true };
    const g = evaluateReplyGuard(s, { shouldAudit, hasKnownTokenFragment: ctx.hasKnownTokenFragment });
    if (!g.allowed) return { allowed: false, reason: g.reason || 'reply_guard' };
    if (shouldAudit && SENSITIVE_RE.test(s)) return { allowed: false, reason: 'sensitive_pattern' };
    return { allowed: true };
  };

  const callerTitle = stripHiddenProactiveTags(String(body?.title ?? '')).trim().slice(0, 120);
  const callerAuthor = stripHiddenProactiveTags(String(body?.author ?? '')).trim().slice(0, 48);
  const callerDurationText = stripHiddenProactiveTags(String(body?.durationText ?? '')).trim().slice(0, 24);
  for (const [fieldVal, fieldLabel] of [
    [summary, '省流总结'],
    [callerTitle, '视频标题'],
    [callerAuthor, '视频作者'],
    [callerDurationText, '视频时长'],
    [parsedTarget.canonicalUrl, '视频链接'],
  ]) {
    const check = auditField(fieldVal);
    if (!check.allowed) {
      sendJson({ ok: false, error: `安全审计拦截：${fieldLabel}包含疑似敏感内容（${check.reason}）` }, 403);
      return true;
    }
  }

  if (platform !== 'wechat' && kind === 'group' && ctx.botPermissions?.evaluate) {
    if (!videoOnly) {
      const pFwdPre = ctx.botPermissions.evaluate({
        action: 'sendForward',
        actorRole: 'autonomous',
        groupId: String(id),
        sessionKey: canonicalKey,
        commit: false,
      });
      if (!pFwdPre.allowed) {
        sendJson({ ok: false, error: pFwdPre.reason || '当前群聊不允许发送合并转发消息' }, 403);
        return true;
      }
    }
    if (verifiedAtUserId) {
      const pAtPre = ctx.botPermissions.evaluate({
        action: 'atMention',
        actorRole: 'autonomous',
        groupId: String(id),
        sessionKey: canonicalKey,
        atCount: 1,
        commit: false,
      });
      if (!pAtPre.allowed) {
        sendJson({ ok: false, error: pAtPre.reason || '当前群聊不允许 @ 提及群成员' }, 403);
        return true;
      }
    }
  }

  // 在进入耗时的 readVideo / extractVideoFromSocialUrl 之前捕获会话身份与发送守卫，投递前严格复核
  const capturedSessionId = ctx.state?.sessions?.[canonicalKey] || ctx.state?.sessions?.[key] || '';
  const preCapturedSendGuard = typeof ctx.captureSendGuard === 'function'
    ? ctx.captureSendGuard(canonicalKey, { ai: true, explicitAllow: true })
    : null;
  const assertRouteSendStillValid = () => {
    const fail = (msg) => {
      const e = new Error(msg);
      e._notSentOverWs = true;
      throw e;
    };
    if (ctx.currentMode !== 'reserved2') fail('运行模式已切换，已取消滞后的省流发送');
    if (ctx.socialV2?.paused) fail('二代 AI 已暂停，已取消滞后的省流发送');
    if (ctx.shouldBlockSilentReply?.(canonicalKey)) fail('会话已进入静默模式，已取消滞后的省流发送');
    if (!ctx.agentTokenOk(key, token)) fail('会话令牌已轮换或失效，已取消滞后的省流发送');
    const liveSid = ctx.state?.sessions?.[canonicalKey] || ctx.state?.sessions?.[key] || '';
    if (capturedSessionId && liveSid && liveSid !== capturedSessionId) {
      fail('会话已重置换新，已取消旧回合滞后的省流发送');
    }
    if (typeof preCapturedSendGuard === 'function') preCapturedSendGuard();
  };

  const inFlightSig = `${canonicalKey}::${parsedTarget.canonicalUrl}#p=${parsedTarget.page}::${videoOnly ? 'videoOnly' : 'full'}`;
  let taskRecord = biliDigestInFlight.get(inFlightSig) || null;
  const joinedExistingInFlight = Boolean(taskRecord);
  if (!taskRecord) {
    const taskId = `bd_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    taskRecord = {
      taskId,
      key: canonicalKey,
      target: parsedTarget.canonicalUrl,
      status: 'in_progress',
      startedAt: Date.now(),
      updatedAt: Date.now(),
      httpStatus: 200,
      payload: null,
      error: '',
      promise: null,
    };
    biliDigestTasks.set(taskId, taskRecord);
    biliDigestInFlight.set(inFlightSig, taskRecord);

    taskRecord.promise = (async () => {
      const wantVideo = videoOnly || ((bCfg.digestForwardIncludeVideo !== false) && (body?.includeVideo !== false));
      const maxVideoSec = Number.isFinite(Number(bCfg.digestForwardMaxVideoSec))
        ? Math.max(0, Math.round(Number(bCfg.digestForwardMaxVideoSec)))
        : 300;
      let title = redactTokens(callerTitle);
      let author = redactTokens(callerAuthor);
      let durationSec = 0;
      let bvid = parsedTarget.bvid;
      let videoFilePath = '';
      let videoReusedFromCache = false;
      let videoSkippedReason = '';

      const sanitizeFetchedField = (rawVal, maxLen) => {
        const cleaned = redactTokens(stripHiddenProactiveTags(String(rawVal ?? '')).trim().slice(0, maxLen));
        return auditField(cleaned).allowed ? cleaned : '';
      };

      const cacheObj = ctx.biliClient?.getVideoCache?.();
      const cachedEntry = findCachedBiliVideoEntry(cacheObj, parsedTarget);
      if (cachedEntry) {
        if (!bvid && cachedEntry.bvid) bvid = String(cachedEntry.bvid);
        if (!title && cachedEntry.title) title = sanitizeFetchedField(cachedEntry.title, 120);
        if (!author && cachedEntry.ownerName) author = sanitizeFetchedField(cachedEntry.ownerName, 48);
        if (Number(cachedEntry.durationSec) > 0) durationSec = Math.round(Number(cachedEntry.durationSec));
      }

      if ((durationSec <= 0 || !title || !author) && typeof ctx.biliClient?.readVideo === 'function') {
        try {
          const meta = await ctx.biliClient.readVideo(parsedTarget.canonicalUrl, {
            page: parsedTarget.page,
            visual: 'none',
            includeSubtitles: false,
            includeComments: false,
          });
          if (!bvid && meta?.bvid) bvid = String(meta.bvid);
          if (!title && meta?.title) title = sanitizeFetchedField(meta.title, 120);
          if (!author && meta?.owner?.name) author = sanitizeFetchedField(meta.owner.name, 48);
          if (!durationSec && Number(meta?.durationSec) > 0) durationSec = Math.round(Number(meta.durationSec));
        } catch {}
      }

      if (wantVideo && maxVideoSec > 0 && durationSec > maxVideoSec) {
        videoSkippedReason = `视频时长 ${formatDurationClock(durationSec)} (${durationSec}s) 超过省流搬运上限 ${maxVideoSec}s，已仅打包链接与省流总结`;
      } else if (wantVideo) {
        const cachedFileExists = Boolean(cachedEntry?.filePath && fs.existsSync(cachedEntry.filePath));
        const cachedDurationAllowed = !(maxVideoSec > 0 && (durationSec <= 0 || durationSec > maxVideoSec));
        const cachedIsNative = cachedFileExists && cachedEntry.transcoded !== true && cachedDurationAllowed;
        if (cachedIsNative) {
          videoFilePath = String(cachedEntry.filePath);
          videoReusedFromCache = true;
        } else {
          try {
            const liveFfmpegPath = syncLiveFfmpegPathFromDisk(ctx.cfg, ctx.ROOT);
            const extraRoot = String(ctx.cfg?.wechat?.whaleWebhook?.managedLauncher?.installDir || '').trim();
            const resolvedFfmpeg = resolveFfmpeg({
              ffmpegPath: process.env.FFMPEG_PATH || liveFfmpegPath || ctx.cfg?.socialV2?.voice?.ffmpegPath || null,
              extraRoots: extraRoot ? [extraRoot] : [],
            });
            const extracted = await extractVideoFromSocialUrl(parsedTarget.canonicalUrl, {
              stateDir: ctx.STATE_DIR,
              ffmpegPath: resolvedFfmpeg || '',
              page: parsedTarget.page,
              maxDurationSec: maxVideoSec,
              fetchFn: ctx.socialVideoFetchFn || null,
              lookupFn: ctx.socialVideoLookupFn || undefined,
            });
            if (!title && extracted?.title) title = sanitizeFetchedField(extracted.title, 120);
            if (!author && extracted?.author) author = sanitizeFetchedField(extracted.author, 48);
            if (!durationSec && Number(extracted?.durationSec) > 0) durationSec = Math.round(Number(extracted.durationSec));
            if (maxVideoSec > 0 && durationSec > maxVideoSec) {
              videoFilePath = '';
              videoSkippedReason = `视频时长 ${formatDurationClock(durationSec)} (${durationSec}s) 超过省流搬运上限 ${maxVideoSec}s，已仅打包链接与省流总结`;
            } else if (maxVideoSec > 0 && durationSec <= 0) {
              videoFilePath = '';
              videoSkippedReason = `无法确认视频真实时长（需不超过 ${maxVideoSec}s 上限），已仅打包链接与省流总结`;
            } else if (extracted?.filePath && fs.existsSync(extracted.filePath)) {
              videoFilePath = String(extracted.filePath);
            }
          } catch (err) {
            if (err?.code === 'VIDEO_TOO_LONG') {
              if (!title && err.title) title = sanitizeFetchedField(err.title, 120);
              if (!author && err.author) author = sanitizeFetchedField(err.author, 48);
              if (!durationSec && Number(err.durationSec) > 0) durationSec = Math.round(Number(err.durationSec));
              videoFilePath = '';
              videoSkippedReason = `视频时长 ${formatDurationClock(durationSec)} (${durationSec}s) 超过省流搬运上限 ${maxVideoSec}s，已仅打包链接与省流总结`;
            } else if (cachedFileExists && !(maxVideoSec > 0 && (durationSec <= 0 || durationSec > maxVideoSec))) {
              videoFilePath = String(cachedEntry.filePath);
              videoReusedFromCache = true;
            } else {
              videoSkippedReason = String(err?.message ?? err).slice(0, 160);
            }
          }
        }
      }

      if (wantVideo && videoFilePath && maxVideoSec > 0) {
        if (durationSec > maxVideoSec) {
          videoFilePath = '';
          videoReusedFromCache = false;
          videoSkippedReason = `视频时长 ${formatDurationClock(durationSec)} (${durationSec}s) 超过省流搬运上限 ${maxVideoSec}s，已仅打包链接与省流总结`;
        } else if (durationSec <= 0) {
          videoFilePath = '';
          videoReusedFromCache = false;
          videoSkippedReason = `无法确认视频真实时长（需不超过 ${maxVideoSec}s 上限），已仅打包链接与省流总结`;
        }
      }

      if (videoOnly && !videoFilePath) {
        const err = new Error(videoSkippedReason || '未能准备可补发的受控缓存视频文件');
        err.httpStatus = 422;
        throw err;
      }

      if (platform !== 'wechat' && kind === 'group' && ctx.botPermissions?.evaluate) {
        if (!videoOnly) {
          const pFwdCommit = ctx.botPermissions.evaluate({
            action: 'sendForward',
            actorRole: 'autonomous',
            groupId: String(id),
            sessionKey: canonicalKey,
            commit: true,
          });
          if (!pFwdCommit.allowed) {
            const fwdPermErr = new Error(pFwdCommit.reason || '当前群聊不允许发送合并转发消息');
            fwdPermErr.httpStatus = 403;
            throw fwdPermErr;
          }
        }
        if (verifiedAtUserId) {
          const pAtCommit = ctx.botPermissions.evaluate({
            action: 'atMention',
            actorRole: 'autonomous',
            groupId: String(id),
            sessionKey: canonicalKey,
            atCount: 1,
            commit: true,
          });
          if (!pAtCommit.allowed) {
            const atPermErr = new Error(pAtCommit.reason || '当前群聊不允许 @ 提及群成员');
            atPermErr.httpStatus = 403;
            throw atPermErr;
          }
        }
      }

      const durationText = durationSec > 0 ? formatDurationClock(durationSec) : redactTokens(callerDurationText);
      const safeSummary = redactTokens(summary);

      let mediaQuota = { allowed: true, committed: false, reservation: null };
      if (wantVideo && videoFilePath && kind === 'group' && typeof routeReserveQuota === 'function' && ctx.botPermissions?.evaluate) {
        mediaQuota = routeReserveQuota(ctx, kind, id, canonicalKey, false);
        if (!mediaQuota.allowed) {
          if (videoOnly) {
            const qErr = new Error(mediaQuota.reason || '当前群聊媒体发送策略或配额不允许发送视频');
            qErr.httpStatus = 403;
            throw qErr;
          }
          videoFilePath = '';
          videoReusedFromCache = false;
          videoSkippedReason = mediaQuota.reason || '当前群聊媒体发送配额已满，已仅打包链接与省流总结';
        }
      }
      let quotaReleased = false;
      const releaseMediaQuotaIfNeeded = () => {
        if (quotaReleased || !mediaQuota.committed) return;
        quotaReleased = true;
        ctx.botPermissions?.releaseImageQuota?.({
          groupId: String(id),
          sessionKey: canonicalKey,
          reservation: mediaQuota.reservation,
        });
      };

      if (platform === 'wechat') {
        if (!ctx.whaleWechatAdapter?.isTransportReady?.()) {
          releaseMediaQuotaIfNeeded();
          const offlineErr = new Error('微信 4.x 外部桥当前未在线，无法发送省流总结');
          offlineErr.httpStatus = 503;
          throw offlineErr;
        }
        const header = [
          title ? `📺 ${title}${durationText ? `（${durationText}）` : ''}` : (durationText ? `📺 B 站视频（${durationText}）` : '📺 B 站视频'),
          author ? `UP主：${author}` : '',
          `链接：${parsedTarget.canonicalUrl}`,
        ].filter(Boolean).join('\n');
        const outgoingText = `${header}\n\n📝 省流总结\n${safeSummary}`;
        if (!videoOnly) {
          const fullWxCheck = auditField(outgoingText);
          if (!fullWxCheck.allowed) {
            releaseMediaQuotaIfNeeded();
            const secErr = new Error(`安全审计拦截：微信省流完整消息包含疑似敏感内容（${fullWxCheck.reason}）`);
            secErr.httpStatus = 403;
            throw secErr;
          }
        }
        try {
          assertRouteSendStillValid();
        } catch (guardErr) {
          releaseMediaQuotaIfNeeded();
          guardErr.httpStatus = 409;
          throw guardErr;
        }

        const willQueueVideo = Boolean(videoFilePath && wantVideo);
        const ackState = {
          textDone: videoOnly,
          textOk: videoOnly,
          fileDone: !willQueueVideo,
          fileOk: false,
          finalized: false,
        };
        const reconcileWhaleReceipts = () => {
          if (ackState.finalized || !ackState.textDone || !ackState.fileDone) return;
          ackState.finalized = true;
          taskRecord.updatedAt = Date.now();
          if (ackState.textOk && (!willQueueVideo || ackState.fileOk)) {
            const line = videoOnly
              ? `[已投递微信 B 站省流补发视频${title ? '：' + title.slice(0, 48) : ''}]`
              : `[已投递微信 B 站省流总结${title ? '：' + title.slice(0, 48) : (bvid ? ' ' + bvid : '')}${willQueueVideo && ackState.fileOk ? '（含视频）' : ''}]`;
            const ackRes = finalizeDigestSessionAck(ctx, {
              key,
              canonicalKey,
              body,
              confirmedBy: 'send_bili_digest_forward_whale_ack',
              summaryLine: line,
            });
            if (taskRecord.payload) {
              taskRecord.payload = {
                ...taskRecord.payload,
                queued: false,
                pendingDelivery: false,
                deliveryStatus: 'delivered',
                videoIncluded: Boolean(willQueueVideo && ackState.fileOk),
                ...(ackRes.autoMarkedRead ? { markedRead: true, markedCount: ackRes.markedCount, unreadCount: ackRes.st?.unread?.length ?? 0, turnCompleted: true } : {}),
              };
            }
          } else if (ackState.textOk && willQueueVideo && !ackState.fileOk) {
            releaseMediaQuotaIfNeeded();
            const line = `[已投递微信 B 站省流文字总结（视频附件投递未完成）${title ? '：' + title.slice(0, 48) : ''}]`;
            ctx.recordSentMessagesV2?.(canonicalKey, [line]);
            const st = ctx.getSocialV2State?.(canonicalKey);
            if (st) {
              ctx.ensureWakeableV2?.(st, { key: canonicalKey });
              ctx.saveSocialV2State?.({ key: canonicalKey });
            }
            if (taskRecord.payload) {
              taskRecord.payload = {
                ...taskRecord.payload,
                queued: false,
                pendingDelivery: false,
                partialSuccess: true,
                canRetryVideoOnly: true,
                deliveryStatus: 'partial_delivered',
                videoIncluded: false,
                videoError: ackState.fileError || '微信外部桥文件投递失败或超时过期',
              };
            }
          } else {
            releaseMediaQuotaIfNeeded();
            const st = ctx.getSocialV2State?.(canonicalKey);
            if (st) {
              ctx.ensureWakeableV2?.(st, { key: canonicalKey });
              ctx.saveSocialV2State?.({ key: canonicalKey });
            }
            taskRecord.status = 'failed';
            taskRecord.httpStatus = 502;
            taskRecord.error = ackState.textError || ackState.fileError || '微信外部桥投递失败或超时过期';
          }
        };

        let textQueued = null;
        if (!videoOnly) {
          textQueued = ctx.whaleWechatAdapter.enqueueAsyncTextMessage(canonicalKey, outgoingText, {
            onReceipt: (r) => {
              ackState.textDone = true;
              ackState.textOk = Boolean(r?.ok);
              if (!r?.ok) ackState.textError = String(r?.error || r?.reason || 'text_delivery_failed');
              reconcileWhaleReceipts();
            },
          });
        }

        let fileQueued = null;
        let partialFileErr = '';
        if (willQueueVideo) {
          const cleanTitle = String(title || bvid || 'bilibili').replace(/[\\/:*?"<>|\r\n]+/g, '_').trim().slice(0, 48) || 'bilibili';
          try {
            assertRouteSendStillValid();
            fileQueued = await ctx.whaleWechatAdapter.enqueueFileSend(canonicalKey, videoFilePath, {
              fileName: `${cleanTitle}.mp4`,
              onReceipt: (r) => {
                ackState.fileDone = true;
                ackState.fileOk = Boolean(r?.ok);
                if (!r?.ok) ackState.fileError = String(r?.error || r?.reason || 'file_delivery_failed');
                reconcileWhaleReceipts();
              },
            });
          } catch (fileErr) {
            releaseMediaQuotaIfNeeded();
            if (videoOnly) throw fileErr;
            partialFileErr = String(fileErr?.message ?? fileErr).slice(0, 180);
            ackState.fileDone = true;
            ackState.fileOk = false;
            ackState.fileError = partialFileErr;
          }
        }

        const sid = ctx.state?.sessions?.[canonicalKey] || ctx.state?.sessions?.[key];
        if (sid) ctx.sendToolSucceededSessions?.add(sid);
        ctx.log?.(`[bili-digest] 已入队微信 B 站省流 ${canonicalKey} (${bvid || parsedTarget.canonicalUrl}, videoQueued=${Boolean(fileQueued)})`);
        ctx.appendActivity?.(`${canonicalKey} [bili_digest] 微信省流已入队待投递 ${bvid || parsedTarget.canonicalUrl}`);
        return {
          httpStatus: 200,
          payload: {
            ok: true,
            key: canonicalKey,
            taskId,
            bvid,
            url: parsedTarget.canonicalUrl,
            mode: videoOnly ? 'wechat_video_only_queued' : (fileQueued ? 'wechat_text_plus_video_queued' : 'wechat_text_only_queued'),
            queued: true,
            pendingDelivery: true,
            deliveryStatus: partialFileErr ? 'partial_queued' : 'queued',
            ...(partialFileErr ? { partialSuccess: true, canRetryVideoOnly: true, videoError: partialFileErr } : {}),
            videoQueued: Boolean(fileQueued),
            videoIncluded: false,
            videoEmbeddedInForward: false,
            videoReusedFromCache: Boolean(fileQueued && videoReusedFromCache),
            durationSec,
            maxVideoSec,
            ...(videoSkippedReason ? { videoSkippedReason } : {}),
            messageId: textQueued?.id ?? null,
            ...(fileQueued?.actionId ? { videoActionId: fileQueued.actionId } : {}),
            markedRead: false,
            turnCompleted: false,
          },
        };
      }

      let delivery;
      try {
        delivery = await ctx.sendBiliDigestForwardV2(canonicalKey, {
          url: parsedTarget.canonicalUrl,
          bvid,
          title,
          author,
          durationText,
          summary: safeSummary,
          videoFilePath,
          includeVideo: Boolean(videoFilePath && wantVideo),
          videoOnly,
          replyToMessageId: verifiedReplyId || undefined,
          atUserId: verifiedAtUserId || undefined,
          replyVerified: Boolean(verifiedReplyId),
          atPermissionChecked: Boolean(verifiedAtUserId),
          atMemberChecked: Boolean(verifiedAtUserId),
          sendGuard: assertRouteSendStillValid,
        });
      } catch (qqErr) {
        if (shouldRollbackImageQuota(qqErr, { qqSendStarted: true })) {
          releaseMediaQuotaIfNeeded();
        }
        throw qqErr;
      }

      if (!delivery.videoIncluded && !delivery.videoDeliveryAmbiguous) {
        releaseMediaQuotaIfNeeded();
      }

      const isPartial = delivery.partialSuccess === true;
      const summaryLine = videoOnly
        ? `[已补发 B 站省流原视频${title ? '：' + title.slice(0, 48) : (bvid ? ' ' + bvid : '')}]`
        : `[已发送 B 站省流合并转发${title ? '：' + title.slice(0, 48) : (bvid ? ' ' + bvid : '')}${delivery.videoIncluded ? '（含视频）' : (isPartial ? '（仅文字已达，视频未完成）' : '')}]`;
      const ackRes = finalizeDigestSessionAck(ctx, {
        key,
        canonicalKey,
        body: isPartial ? { ...body, throughSeq: undefined } : body,
        confirmedBy: 'send_bili_digest_forward_through_seq',
        summaryLine,
      });
      ctx.log?.(`[bili-digest] 已发送 B 站省流合并转发 ${canonicalKey} (${bvid || parsedTarget.canonicalUrl}, mode=${delivery.mode}${isPartial ? ', partialSuccess' : ''}${videoReusedFromCache ? ', cacheHit' : ''}${videoSkippedReason ? `, videoSkipped=${videoSkippedReason}` : ''})`);
      ctx.appendActivity?.(`${canonicalKey} [bili_digest] 省流合并转发 ${bvid || parsedTarget.canonicalUrl}${delivery.videoIncluded ? '（含视频）' : ''}`);
      return {
        httpStatus: 200,
        payload: {
          ok: true,
          key: canonicalKey,
          taskId,
          bvid,
          url: parsedTarget.canonicalUrl,
          mode: delivery.mode,
          queued: false,
          deliveryStatus: isPartial ? 'partial_delivered' : 'delivered',
          ...(isPartial ? {
            partialSuccess: true,
            canRetryVideoOnly: Boolean(delivery.canRetryVideoOnly),
            videoDeliveryAmbiguous: Boolean(delivery.videoDeliveryAmbiguous),
            ...(delivery.videoError ? { videoError: delivery.videoError } : {}),
          } : {}),
          videoIncluded: Boolean(delivery.videoIncluded),
          videoEmbeddedInForward: Boolean(delivery.videoEmbeddedInForward),
          videoReusedFromCache: Boolean(delivery.videoIncluded && videoReusedFromCache),
          durationSec,
          maxVideoSec,
          ...(videoSkippedReason ? { videoSkippedReason } : {}),
          messageId: delivery.messageId ?? null,
          ...(delivery.videoMessageId != null ? { videoMessageId: delivery.videoMessageId } : {}),
          ...(delivery.anchorMessageId != null ? { anchorMessageId: delivery.anchorMessageId } : {}),
          ...(ackRes.autoMarkedRead ? { markedRead: true, markedCount: ackRes.markedCount, unreadCount: ackRes.st?.unread?.length ?? 0, turnCompleted: true } : {}),
        },
      };
    })().then((res) => {
      taskRecord.status = 'completed';
      taskRecord.httpStatus = res.httpStatus || 200;
      taskRecord.payload = res.payload;
      taskRecord.updatedAt = Date.now();
      return res;
    }).catch((err) => {
      taskRecord.status = 'failed';
      taskRecord.httpStatus = err?.httpStatus || (err?._notSentOverWs ? 409 : 500);
      taskRecord.error = `发送 B 站省流合并转发失败：${err?.message ?? err}`;
      taskRecord.updatedAt = Date.now();
      throw err;
    }).finally(() => {
      if (biliDigestInFlight.get(inFlightSig) === taskRecord) {
        biliDigestInFlight.delete(inFlightSig);
      }
    });
  }

  const waitBudgetRaw = Number(body?.waitBudgetMs);
  const hasWaitBudget = Number.isFinite(waitBudgetRaw) && waitBudgetRaw > 0;
  const waitBudgetMs = hasWaitBudget ? Math.max(15, Math.min(235_000, Math.round(waitBudgetRaw))) : 0;

  try {
    if (hasWaitBudget) {
      const TIMEOUT_SENTINEL = Symbol('wait_budget_elapsed');
      const raced = await Promise.race([
        taskRecord.promise,
        new Promise((resolve) => setTimeout(() => resolve(TIMEOUT_SENTINEL), waitBudgetMs)),
      ]);
      if (raced === TIMEOUT_SENTINEL && taskRecord.status === 'in_progress') {
        sendJson({
          ok: true,
          key: canonicalKey,
          taskId: taskRecord.taskId,
          status: 'in_progress',
          pendingDelivery: true,
          target: taskRecord.target,
          startedAt: taskRecord.startedAt,
        }, 202);
        return true;
      }
    }
    const completed = await taskRecord.promise;
    let outPayload = completed.payload;
    if (
      joinedExistingInFlight
      && outPayload
      && !outPayload.queued
      && !outPayload.partialSuccess
      && body?.throughSeq !== undefined
      && body?.throughSeq !== null
      && String(body.throughSeq).trim() !== ''
    ) {
      const callerAck = finalizeDigestSessionAck(ctx, {
        key,
        canonicalKey,
        body,
        confirmedBy: 'send_bili_digest_forward_inflight_join_through_seq',
        summaryLine: '',
      });
      if (callerAck.autoMarkedRead) {
        outPayload = {
          ...outPayload,
          markedRead: true,
          markedCount: Math.max(Number(outPayload.markedCount) || 0, callerAck.markedCount),
          unreadCount: callerAck.st?.unread?.length ?? 0,
          turnCompleted: true,
        };
      }
    }
    sendJson(outPayload, completed.httpStatus || 200);
  } catch (err) {
    const status = taskRecord.httpStatus || err?.httpStatus || (err?._notSentOverWs ? 409 : 500);
    sendJson({ ok: false, taskId: taskRecord.taskId, error: `发送 B 站省流合并转发失败：${err?.message ?? err}` }, status);
  }
  return true;
}
