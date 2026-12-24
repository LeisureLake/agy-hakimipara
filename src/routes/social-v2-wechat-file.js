import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SENSITIVE_RE } from '../sensitive.js';
import { evaluateReplyGuard } from '../v2-hybrid-speedup.js';
import { resolveTurnImageCallerContext } from '../imagegen-guard.js';
import { validateRouteSessionTarget } from '../platform-key.js';
import { extractVideoFromSocialUrl, isSsrfBlockedError } from '../social-video-extractor.js';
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
const BILI_DIGEST_TASK_TTL_MS = 10 * 60_000;
const BILI_DIGEST_TASK_MAX_ENTRIES = 200;
const biliDigestTasks = new Map();

function pruneBiliDigestTasks(now = Date.now()) {
  for (const [tid, rec] of biliDigestTasks.entries()) {
    if (!rec || (now - (rec.updatedAt || rec.startedAt || 0)) > BILI_DIGEST_TASK_TTL_MS) {
      biliDigestTasks.delete(tid);
    }
  }
  while (biliDigestTasks.size > BILI_DIGEST_TASK_MAX_ENTRIES) {
    const oldest = biliDigestTasks.keys().next().value;
    if (!oldest) break;
    biliDigestTasks.delete(oldest);
  }
}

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
    try {
      const u = new URL(raw);
      return { bvid: '', aid: '', page, canonicalUrl: `${u.origin}${u.pathname}${partSuffix}`.slice(0, 360) };
    } catch {
      return null;
    }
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

export async function handleSendBiliDigestForwardRoute(ctx, req, url, { readBody, sendJson, reserveGroupImageQuotaSync }) {
  if (req.method === 'GET' && url.pathname === '/api/socialV2/bili-digest-status') {
    pruneBiliDigestTasks();
    const key = String(url.searchParams.get('key') ?? '').trim();
    const taskId = String(url.searchParams.get('taskId') ?? '').trim();
    if (!key || !taskId) {
      sendJson({ ok: false, error: 'key 和 taskId 不能为空' }, 400);
      return true;
    }
    if (ctx.currentMode !== 'reserved2') {
      sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
      return true;
    }
    const token = String(req.headers['x-agent-token'] ?? '').trim();
    if (!token || !ctx.agentTokenOk(key, token)) {
      sendJson({ ok: false, error: 'agent token 无效或缺失' }, 403);
      return true;
    }
    if (!ctx.v2SessionAllowed(key)) {
      sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
      return true;
    }
    const target = validateRouteSessionTarget(key, url.searchParams.get('platform') ?? url.searchParams.get('channel'), ctx);
    if (!target.ok) {
      sendJson({ ok: false, error: target.error }, target.status);
      return true;
    }
    const canonicalKey = target.key || key;
    const task = biliDigestTasks.get(taskId);
    if (!task || task.key !== canonicalKey) {
      sendJson({ ok: false, error: '未找到对应的省流转发任务或已过期' }, 404);
      return true;
    }
    sendJson({
      ok: true,
      taskId: task.taskId,
      key: task.key,
      status: task.status,
      startedAt: task.startedAt,
      updatedAt: task.updatedAt,
      ...(task.result ? { result: task.result } : {}),
      ...(task.error ? { error: task.error } : {}),
    });
    return true;
  }

  if (req.method !== 'POST' || url.pathname !== '/api/socialV2/send-bili-digest-forward') return false;
  pruneBiliDigestTasks();
  const body = await readBody();
  const key = String(body?.key ?? '').trim();
  const rawTarget = String(body?.target ?? body?.url ?? body?.bvid ?? '').trim();
  const summary = String(body?.summary ?? body?.digest ?? body?.text ?? '').trim().slice(0, 2400);
  if (!key || !rawTarget || !summary) {
    sendJson({ ok: false, error: 'key、target（B站 BV/链接）和 summary（省流总结）不能为空' }, 400);
    return true;
  }
  const hasReplyParam = body?.replyToMessageId !== undefined && body?.replyToMessageId !== null && String(body.replyToMessageId).trim() !== '';
  const hasAtParam = body?.atUserId !== undefined && body?.atUserId !== null && String(body.atUserId).trim() !== '';
  if (hasReplyParam || hasAtParam) {
    sendJson({ ok: false, error: '合并转发消息不支持 replyToMessageId 或 atUserId 参数' }, 400);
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
  if (ctx.shouldBlockSilentReply?.(canonicalKey)) {
    sendJson({ ok: false, error: '静默模式已开启，当前不允许向会话发送消息' }, 403);
    return true;
  }

  const parsedTarget = parseBiliDigestTarget(rawTarget);
  if (!parsedTarget) {
    sendJson({ ok: false, error: '无法识别有效的 B 站视频 BV 号、av 号或链接' }, 400);
    return true;
  }

  const shouldAudit = ctx.shouldAuditKey ? ctx.shouldAuditKey(canonicalKey) : true;
  const summaryGuard = evaluateReplyGuard(summary, {
    shouldAudit,
    hasKnownTokenFragment: ctx.hasKnownTokenFragment,
  });
  if (!summaryGuard.allowed || SENSITIVE_RE.test(summary)) {
    sendJson({ ok: false, error: `安全审计拦截：省流总结包含疑似敏感内容（${summaryGuard.reason || 'sensitive_pattern'}）` }, 403);
    return true;
  }

  const makeGuardBlockedErr = (msg) => {
    const err = new Error(msg);
    err.code = 'SEND_GUARD_BLOCKED';
    err.statusCode = 403;
    return err;
  };
  const capturedGuard = typeof ctx.captureSendGuard === 'function'
    ? ctx.captureSendGuard(canonicalKey, { ai: true, explicitAllow: true })
    : null;
  const initialSessionId = ctx.state?.sessions?.[canonicalKey] || ctx.state?.sessions?.[key] || '';
  const assertDigestSendAllowed = () => {
    if (capturedGuard) {
      try {
        capturedGuard();
      } catch (err) {
        if (err && typeof err === 'object' && !err.code) err.code = 'SEND_GUARD_BLOCKED';
        if (err && typeof err === 'object' && !err.statusCode) err.statusCode = 403;
        throw err;
      }
    }
    if (ctx.currentMode !== 'reserved2') throw makeGuardBlockedErr('发送已取消：当前模式已不再是 reserved2');
    if (ctx.socialV2?.paused) throw makeGuardBlockedErr('发送已取消：二代 AI 已暂停');
    if (!ctx.v2SessionAllowed(key)) throw makeGuardBlockedErr('发送已取消：目标会话已不在允许范围内');
    if (!ctx.agentTokenOk(key, token)) throw makeGuardBlockedErr('发送已取消：会话令牌已失效');
    if (ctx.shouldBlockSilentReply?.(canonicalKey)) throw makeGuardBlockedErr('发送已取消：静默模式已开启');
    const liveBili = normBili(ctx.cfg?.bilibili);
    if (!liveBili.enabled || !liveBili.digestForwardEnabled) {
      throw makeGuardBlockedErr('发送已取消：B 站省流打包合并转发开关已关闭');
    }
    if (initialSessionId) {
      const curSid = ctx.state?.sessions?.[canonicalKey] || ctx.state?.sessions?.[key] || '';
      if (curSid !== initialSessionId) throw makeGuardBlockedErr('发送已取消：会话已重置');
    }
  };

  if (platform !== 'wechat' && kind === 'group' && ctx.botPermissions?.evaluate) {
    const pFwd = ctx.botPermissions.evaluate({
      action: 'sendForward',
      actorRole: 'autonomous',
      groupId: String(id),
      sessionKey: canonicalKey,
      commit: true,
    });
    if (!pFwd.allowed) {
      sendJson({ ok: false, error: pFwd.reason || '当前群聊不允许发送合并转发消息' }, 403);
      return true;
    }
  }

  const rawBudgetMs = Number(body?.timeoutMs);
  const reqBudgetMs = Number.isFinite(rawBudgetMs) && rawBudgetMs > 0
    ? Math.min(240_000, Math.max(50, Math.round(rawBudgetMs)))
    : 155_000;
  const startedAt = Date.now();
  const deadlineAt = startedAt + reqBudgetMs;

  const wantVideo = (bCfg.digestForwardIncludeVideo !== false) && (body?.includeVideo !== false);
  const maxVideoSec = Number.isFinite(Number(bCfg.digestForwardMaxVideoSec))
    ? Math.max(0, Math.round(Number(bCfg.digestForwardMaxVideoSec)))
    : 300;
  let title = String(body?.title ?? '').trim().slice(0, 120);
  let author = String(body?.author ?? '').trim().slice(0, 48);
  const displayDurationText = String(body?.durationText ?? '').trim().slice(0, 24);
  let trustedDurationSec = 0;
  let bvid = parsedTarget.bvid;
  let videoFilePath = '';
  let videoReusedFromCache = false;
  let videoSkippedReason = '';

  const cacheObj = ctx.biliClient?.getVideoCache?.();
  const cachedEntry = findCachedBiliVideoEntry(cacheObj, parsedTarget);
  if (cachedEntry) {
    if (!bvid && cachedEntry.bvid) bvid = String(cachedEntry.bvid);
    if (!title && cachedEntry.title) title = String(cachedEntry.title).trim().slice(0, 120);
    if (!author && cachedEntry.ownerName) author = String(cachedEntry.ownerName).trim().slice(0, 48);
    if (Number(cachedEntry.durationSec) > 0) trustedDurationSec = Math.round(Number(cachedEntry.durationSec));
  }

  if ((wantVideo || !title || !author || !displayDurationText) && trustedDurationSec <= 0 && typeof ctx.biliClient?.readVideo === 'function') {
    try {
      const meta = await ctx.biliClient.readVideo(parsedTarget.canonicalUrl, {
        page: parsedTarget.page,
        visual: 'none',
        includeSubtitles: false,
        includeComments: false,
      });
      if (!bvid && meta?.bvid) bvid = String(meta.bvid);
      if (!title && meta?.title) title = String(meta.title).trim().slice(0, 120);
      if (!author && meta?.owner?.name) author = String(meta.owner.name).trim().slice(0, 48);
      const metaDurRaw = Number(meta?.durationSec ?? meta?.duration);
      if (metaDurRaw > 0) trustedDurationSec = Math.round(metaDurRaw);
    } catch {}
  }

  let durationText = trustedDurationSec > 0 ? formatDurationClock(trustedDurationSec) : displayDurationText;

  if (wantVideo && maxVideoSec > 0 && trustedDurationSec > maxVideoSec) {
    videoSkippedReason = `视频时长 ${durationText || formatDurationClock(trustedDurationSec)} (${trustedDurationSec}s) 超过省流搬运上限 ${maxVideoSec}s，已仅打包链接与省流总结`;
  } else if (wantVideo) {
    const cachedFileExists = Boolean(cachedEntry?.filePath && fs.existsSync(cachedEntry.filePath));
    const cachedIsNative = cachedFileExists && cachedEntry.transcoded !== true;
    const cachedDurationVerified = maxVideoSec === 0 || (trustedDurationSec > 0 && trustedDurationSec <= maxVideoSec);
    if (cachedIsNative && cachedDurationVerified) {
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
          maxDurationSec: maxVideoSec,
          page: parsedTarget.page,
          deadlineAt,
          fetchFn: ctx.socialVideoFetchFn || null,
          lookupFn: ctx.socialVideoLookupFn || undefined,
        });
        if (!title && extracted?.title) title = String(extracted.title).trim().slice(0, 120);
        if (!author && extracted?.author) author = String(extracted.author).trim().slice(0, 48);
        if (Number(extracted?.durationSec) > 0) {
          trustedDurationSec = Math.round(Number(extracted.durationSec));
          durationText = formatDurationClock(trustedDurationSec);
        }
        if (maxVideoSec > 0 && trustedDurationSec > maxVideoSec) {
          videoFilePath = '';
          videoSkippedReason = `视频时长 ${durationText || formatDurationClock(trustedDurationSec)} (${trustedDurationSec}s) 超过省流搬运上限 ${maxVideoSec}s，已仅打包链接与省流总结`;
        } else if (maxVideoSec > 0 && trustedDurationSec <= 0) {
          videoFilePath = '';
          videoSkippedReason = '无法核验视频真实时长，受省流时长上限保护已仅打包链接与省流总结';
        } else if (extracted?.filePath && fs.existsSync(extracted.filePath)) {
          videoFilePath = String(extracted.filePath);
        }
      } catch (err) {
        if (err?.code === 'VIDEO_TOO_LONG') {
          if (!title && err.title) title = String(err.title).trim().slice(0, 120);
          if (!author && err.author) author = String(err.author).trim().slice(0, 48);
          if (Number(err.durationSec) > 0) {
            trustedDurationSec = Math.round(Number(err.durationSec));
            durationText = formatDurationClock(trustedDurationSec);
          }
          videoFilePath = '';
          videoSkippedReason = `视频时长 ${durationText || formatDurationClock(trustedDurationSec)} (${trustedDurationSec}s) 超过省流搬运上限 ${maxVideoSec}s，已仅打包链接与省流总结`;
        } else if (cachedFileExists && (maxVideoSec === 0 || (trustedDurationSec > 0 && trustedDurationSec <= maxVideoSec))) {
          videoFilePath = String(cachedEntry.filePath);
          videoReusedFromCache = true;
        } else {
          videoSkippedReason = String(err?.message ?? err).slice(0, 160);
        }
      }
    }
  }

  try {
    assertDigestSendAllowed();
  } catch (guardErr) {
    sendJson({ ok: false, error: guardErr?.message ?? String(guardErr) }, 403);
    return true;
  }

  const headerForAudit = [
    title ? `📺 ${title}${durationText ? `（${durationText}）` : ''}` : (durationText ? `📺 B 站视频（${durationText}）` : '📺 B 站视频'),
    author ? `UP主：${author}` : '',
    `链接：${parsedTarget.canonicalUrl}`,
  ].filter(Boolean).join('\n');
  const outgoingText = `${headerForAudit}\n\n📝 省流总结\n${summary}`;
  const rawFieldsText = [title, author, durationText, parsedTarget.canonicalUrl, summary].filter(Boolean).join('\n');
  const outgoingGuard = evaluateReplyGuard(outgoingText, {
    shouldAudit,
    hasKnownTokenFragment: ctx.hasKnownTokenFragment,
  });
  const fieldsGuard = evaluateReplyGuard(rawFieldsText, {
    shouldAudit,
    hasKnownTokenFragment: ctx.hasKnownTokenFragment,
  });
  if (!outgoingGuard.allowed || !fieldsGuard.allowed || SENSITIVE_RE.test(outgoingText) || SENSITIVE_RE.test(rawFieldsText)) {
    const reason = outgoingGuard.reason || fieldsGuard.reason || 'sensitive_pattern';
    sendJson({ ok: false, error: `安全审计拦截：省流消息包含疑似敏感内容（${reason}）` }, 403);
    return true;
  }

  if (platform === 'wechat' && !ctx.whaleWechatAdapter?.isTransportReady?.()) {
    sendJson({ ok: false, error: '发送 B 站省流合并转发失败：微信 4.x 外部桥当前未在线，无法发送省流总结' }, 500);
    return true;
  }

  let quotaRes = { allowed: true, committed: false, reservation: null };
  if (wantVideo && videoFilePath && kind === 'group' && typeof reserveGroupImageQuotaSync === 'function' && ctx.botPermissions?.evaluate) {
    quotaRes = reserveGroupImageQuotaSync(ctx, kind, id, canonicalKey, false);
    if (!quotaRes.allowed) {
      videoFilePath = '';
      videoReusedFromCache = false;
      videoSkippedReason = quotaRes.reason || '群媒体发送策略限制附带视频，已仅打包链接与省流总结';
    }
  }

  const releaseQuotaIfCommitted = () => {
    if (quotaRes.committed) {
      quotaRes.committed = false;
      ctx.botPermissions?.releaseImageQuota?.({ groupId: String(id), sessionKey: canonicalKey, reservation: quotaRes.reservation });
    }
  };

  const finalizeDelivery = (delivery) => {
    if (delivery.partialSuccess && !delivery.videoSendAmbiguous) {
      releaseQuotaIfCommitted();
    }
    const summaryLine = `[已发送 B 站省流合并转发${title ? '：' + title.slice(0, 48) : (bvid ? ' ' + bvid : '')}${delivery.videoIncluded ? '（含视频）' : (delivery.partialSuccess ? '（仅文字，视频发送失败）' : '')}]`;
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
            st.wakeConfig.confirmedBy = 'send_bili_digest_forward_through_seq';
          }
          ctx.cancelReplyCheckV2?.(canonicalKey);
          ctx.markReadCalledKeys?.add(canonicalKey);
          autoMarkedRead = true;
        }
      } catch {}
    }
    ctx.saveSocialV2State?.({ key: canonicalKey });
    ctx.log?.(`[bili-digest] 已发送 B 站省流合并转发 ${canonicalKey} (${bvid || parsedTarget.canonicalUrl}, mode=${delivery.mode}${videoReusedFromCache ? ', cacheHit' : ''}${videoSkippedReason ? `, videoSkipped=${videoSkippedReason}` : ''}${delivery.videoError ? `, videoError=${delivery.videoError}` : ''})`);
    ctx.appendActivity?.(`${canonicalKey} [bili_digest] 省流合并转发 ${bvid || parsedTarget.canonicalUrl}${delivery.videoIncluded ? '（含视频）' : ''}`);
    return {
      ok: true,
      key: canonicalKey,
      bvid,
      url: parsedTarget.canonicalUrl,
      mode: delivery.mode,
      deliveryState: delivery.deliveryState || 'sent',
      videoIncluded: Boolean(delivery.videoIncluded),
      videoEmbeddedInForward: Boolean(delivery.videoEmbeddedInForward),
      videoReusedFromCache,
      durationSec: trustedDurationSec,
      maxVideoSec,
      ...(delivery.partialSuccess ? { partialSuccess: true } : {}),
      ...(delivery.videoError ? { videoError: delivery.videoError } : {}),
      ...(delivery.videoSendAmbiguous ? { videoSendAmbiguous: true } : {}),
      ...(delivery.queuedActionId ? { queuedActionId: delivery.queuedActionId } : {}),
      ...(videoSkippedReason ? { videoSkippedReason } : {}),
      messageId: delivery.messageId ?? null,
      ...(delivery.videoMessageId != null ? { videoMessageId: delivery.videoMessageId } : {}),
      ...(autoMarkedRead ? { markedRead: true, markedCount, unreadCount: st.unread.length, turnCompleted: true } : {}),
    };
  };

  if (platform === 'wechat') {
    try {
      assertDigestSendAllowed();
      ctx.whaleWechatAdapter.enqueueAsyncTextMessage(canonicalKey, outgoingText);
      let videoIncluded = false;
      let queuedActionId = null;
      let partialSuccess = false;
      let videoError = '';
      if (videoFilePath && wantVideo) {
        try {
          assertDigestSendAllowed();
          const cleanTitle = String(title || bvid || 'bilibili').replace(/[\\/:*?"<>|\r\n]+/g, '_').trim().slice(0, 48) || 'bilibili';
          const qRes = await ctx.whaleWechatAdapter.enqueueFileSend(canonicalKey, videoFilePath, { fileName: `${cleanTitle}.mp4` });
          queuedActionId = qRes?.actionId ?? null;
          videoIncluded = true;
        } catch (fileErr) {
          releaseQuotaIfCommitted();
          partialSuccess = true;
          videoError = String(fileErr?.message ?? fileErr).slice(0, 200);
        }
      }
      const delivery = {
        messageId: null,
        queuedActionId,
        mode: videoIncluded ? 'wechat_text_plus_video' : (partialSuccess ? 'wechat_text_only_video_failed' : 'wechat_text_only'),
        deliveryState: 'queued',
        videoIncluded,
        videoEmbeddedInForward: false,
        partialSuccess,
        ...(videoError ? { videoError } : {}),
      };
      sendJson(finalizeDelivery(delivery));
    } catch (err) {
      releaseQuotaIfCommitted();
      const status = err?.statusCode || (err?.code === 'SEND_GUARD_BLOCKED' ? 403 : 500);
      sendJson({ ok: false, error: `发送 B 站省流合并转发失败：${err?.message ?? err}` }, status);
    }
    return true;
  }

  const taskId = `bdig_${crypto.randomBytes(8).toString('hex')}`;
  const taskRec = {
    taskId,
    key: canonicalKey,
    status: 'in_progress',
    startedAt,
    updatedAt: startedAt,
    result: null,
    error: '',
  };
  biliDigestTasks.set(taskId, taskRec);

  const deliveryPromise = Promise.resolve().then(() => ctx.sendBiliDigestForwardV2(canonicalKey, {
    url: parsedTarget.canonicalUrl,
    bvid,
    title,
    author,
    durationText,
    summary,
    videoFilePath,
    includeVideo: Boolean(videoFilePath && wantVideo),
    assertSendAllowed: assertDigestSendAllowed,
    deadlineAt,
  })).then((delivery) => {
    const payload = finalizeDelivery({ ...delivery, deliveryState: 'sent' });
    taskRec.status = 'completed';
    taskRec.updatedAt = Date.now();
    taskRec.result = payload;
    return { kind: 'ok', payload };
  }, (err) => {
    if (shouldRollbackImageQuota(err, { qqSendStarted: true })) {
      releaseQuotaIfCommitted();
    }
    const errMsg = String(err?.message ?? err);
    const status = err?.statusCode || (err?.code === 'SEND_GUARD_BLOCKED' ? 403 : 500);
    taskRec.status = 'failed';
    taskRec.updatedAt = Date.now();
    taskRec.error = errMsg;
    return { kind: 'err', errMsg, status };
  });

  const waitBudgetMs = Math.max(50, deadlineAt - Date.now());
  let timer = null;
  const raceRes = await Promise.race([
    deliveryPromise,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve({ kind: 'pending' }), waitBudgetMs);
      timer.unref?.();
    }),
  ]);
  if (timer) clearTimeout(timer);

  if (raceRes.kind === 'pending') {
    sendJson({
      ok: true,
      pending: true,
      deliveryState: 'in_progress',
      taskId,
      key: canonicalKey,
      note: '省流合并转发投递仍在进行中，请勿重复调用发送',
    }, 202);
    return true;
  }
  if (raceRes.kind === 'err') {
    sendJson({ ok: false, error: `发送 B 站省流合并转发失败：${raceRes.errMsg}` }, raceRes.status);
    return true;
  }
  sendJson(raceRes.payload);
  return true;
}
