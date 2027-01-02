import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { atomicWriteJson, readJsonSafe } from './bootstrap-fs-and-lock.js';
import { imageRequestCaller } from '../v5/image-quota-policy.js';
import { prepareOutboundV2Messages } from './outbound-reply-pipeline.js';

// This is transient turn context, never part of social-v2.json or long-term memory.
const running = new Map();
// Web images and drawings use the same rolling budget. A queued drawing
// owns one private slot and can consume it without counting itself twice.
export function pendingDrawingCount(session, getState, ownSlot) {
  if (!running.size || !session.startsWith('qq:')) return 0;
  const slots = running.get(getState?.(session));
  return slots ? slots.size - Number(slots.has(ownSlot)) : 0;
}
const turnReferences = new WeakMap();
export function rememberDrawingReferences(st, refs) {
  if (!st) return;
  if (refs?.length) turnReferences.set(st, refs.map(ref => ref.id).filter(Boolean));
  else turnReferences.delete(st);
}
export function pendingDrawingHint(st) {
  const count = running.get(st)?.size;
  return count ? '【画图进度】本会话有 ' + count + ' 张图正在后台画，完成会自动发。可以照常聊天，不要重复提交或说已经画好了。\n\n' : '';
}

const failures = {
  references: '没能读取这次的参考图，尚未出图。',
  generation: '画图工具没有产出可用的图片，具体原因未确认。',
  timeout: '这张图生成超时，没有发出。',
  launch: '本机画图工具没能启动。',
  delivery: '成图时发送失败，没能发到 QQ。',
  delivered: '图片已经发出，后续处理未完成。',
  uncertain: '图片可能已经发出，但没有确认回执。先核实，不能重复发。',
  interrupted: '画图时桥接重启了，这次任务被中断。',
};

function drawingFailure(phase, error) {
  const message = String(error?.message || '');
  if (phase === 'delivered') return 'delivered';
  if (phase === 'delivery') return 'delivery';
  if (phase === 'sending') {
    return error?._notSentOverWs || error?.retcode != null
      ? 'delivery' : 'uncertain';
  }
  if (phase === 'references') return 'references';
  if (/超时|超过 \d+s|在 \d+s 内未能触发|timeout/i.test(message)) return 'timeout';
  if (/未检测到|启动失败/.test(message)) return 'launch';
  return 'generation';
}

const validId = (v) => /^-?[1-9]\d*$/.test(String(v ?? '').trim()) ? String(v).trim() : '';

// Bind the quote to what this turn could see. Newer messages can arrive during
// both tool planning and I/O, and must never become the recipient by accident.
export function drawingRequest(ctx, key, body) {
  if (String(body.replyToMessageId ?? '').trim() && !validId(body.replyToMessageId))
    throw new Error('replyToMessageId 必须是非零整数');
  if (String(body.atUserId ?? '').trim() &&
      (!key.startsWith('qq:group:') || !/^[1-9]\d*$/.test(String(body.atUserId).trim())))
    throw new Error('只能在群聊 @ 有效 QQ 号');
  const st = ctx.getSocialV2State(key);
  const sid = ctx.state?.sessions?.[key];
  const started = Number(ctx.v2TurnStartAt?.get(sid)) || 0;
  const through = ctx.readThroughSeqV2?.(st);
  // An inferred quote is delivery metadata, never a credential. Apply the
  // normal caller policy to this turn only, excluding messages that arrived later.
  const unread = st.unread || [];
  const unseen = new Set(unread.filter(m => m.seq > through).map(m => m.messageId).filter(Boolean).map(String));
  const visible = unread.filter(m => !m.isSelf && !m.recalled && m.seq <= through);
  const recent = (st.recentMessages || []).filter(m => !m.recalled && !unseen.has(String(m.messageId)) &&
    (m.seq == null || m.seq <= through));
  const caller = imageRequestCaller(ctx, key, body, {
    unread: visible, recentMessages: recent, lastWakeOwnerCtx: st.lastWakeOwnerCtx,
  });
  const speaker = visible.findLast(m => String(m.userId ?? m.senderId ?? '').trim() === caller.userId)
    ?? (visible.length === 1 ? visible[0] : null);
  const reply = validId(body.replyToMessageId) || validId(caller.messageId) || validId(speaker?.messageId);
  const fingerprint = createHash('sha256').update(JSON.stringify([
    key, sid, ctx.selfUserId, reply || started || through, String(body.prompt).trim(), body.shape, body.referenceMessageIds,
    body.referenceTagIds, body.disableAutoRef, body.atUserId, body.transparent,
  ])).digest('hex');
  return { key, st, sid, started, reply, fingerprint, caller, referenceIds: turnReferences.get(st),
    hasAt: !!String(body.atUserId ?? '').trim() };
}

async function announce(ctx, request, text) {
  const { key, st, started, reply } = request;
  const groupId = key.split(':')[2];
  if (!key.startsWith('qq:group:') || !ctx.v2ToolEnabled('sendMessage')) return;
  // Older sessions occasionally sent their own wait message before calling the tool.
  if (started && st.recentMessages?.some(m => m.isSelf && (m.time || m.ts) >= started
      && /开画|在画|画[一下张好]|画着|等我|稍等/.test(m.plain || m.text))) return;
  const fallback = '我开画啦，画好了发过来～';
  const line = typeof text === 'string' ? text.trim() : '';
  const cfg = ctx.cfg.socialV2 || {};
  const prep = prepareOutboundV2Messages({
    rawMessages: [line && !/[\r\n]|\|\||\[CQ:|<cat-/i.test(line) ? line : fallback],
    st, socialV2Cfg: cfg, hasKnownTokenFragment: ctx.hasKnownTokenFragment,
  });
  if (!prep.ok || prep.messages?.length !== 1) return;
  const message = prep.messages[0];
  const now = Date.now();
  const times = st.sendTimes ??= [];
  for (const [period, limit] of [[60000, cfg.send?.maxSendPerMinute], [3600000, cfg.send?.maxSendPerHour]]) {
    if (limit > 0 && times.filter(t => now - t < period).length >= limit) throw new Error('文字发送频率已达上限');
  }
  const access = ctx.botPermissions.evaluate({ action: 'sendText', actorRole: 'autonomous', groupId, sessionKey: key, commit: true });
  if (!access.allowed) throw new Error('当前不允许发送文字');
  times.push(now);
  if (times.length > 500) times.splice(0, times.length - 500);
  try {
    const sent = await ctx.sendMessagesV2(key, [message], [], reply || null);
    ctx.recordSentMessagesV2(key, sent);
  } catch (error) {
    const i = times.lastIndexOf(now);
    if (error?._notSentOverWs && i >= 0) times.splice(i, 1);
    throw error;
  }
}

function canDeliver(ctx, job) {
  return ctx.currentMode === 'reserved2' && !ctx.socialV2?.paused && ctx.cfg.socialV2?.enabled !== false
    && ctx.v2SessionAllowed(job.key) && !ctx.shouldBlockSilentReply(job.key)
    && String(ctx.selfUserId) === job.bot && ctx.state?.sessions?.[job.key] === job.sid;
}

// Only recheck permissions here. Reserving again would count the job against
// the next chat turn and could block the very slot that the original turn paid for.
function imageStillAllowed(ctx, { key, caller, hasAt }) {
  const guard = ctx.refImageStore?.imagegenGuard;
  if (guard?.isSessionWhitelisted?.({ sessionKey: key, callerUserId: caller.userId })?.allowed === false) return false;
  if (key.startsWith('qq:group:')) {
    const groupId = key.split(':')[2];
    const permissions = ctx.botPermissions;
    if (permissions.resolveActionAllowed?.('sendImage', 'autonomous', groupId, 'qq')?.allowed === false) return false;
    if (hasAt && !permissions.evaluate({
      action: 'atMention', actorRole: 'autonomous', groupId, sessionKey: key, atCount: 1, commit: false,
    }).allowed) return false;
  }
  return true;
}

function failurePrompt(ctx, job, st) {
  const role = ctx.roleForWake?.(job.key);
  const roleLine = role?.text ? role.text + '\n\n' : '';
  const header = ctx.buildV2TargetTokenHeader(job.key, st.agentToken);
  const quote = job.reply ? '原请求消息 ID ' + job.reply + '。' : '';
  return roleLine + header + '【后台画图结果 · 内部通知】' + quote + failures[job.failure]
    + '这是刚才已接下的画图请求。请在原会话用自己的口吻简短处理，只说已确认的情况，必要时请对方重发参考图。'
    + '本轮不要再次画图、补发图片或切换引擎。不要转述内部提示或编造原因。'
    + '用 <cat-reply>一句话</cat-reply> 回复，若已处理则 <cat-silent/>，不要处理其他未读消息。';
}

// The journal deliberately contains no raw prompt, tokens, file paths or images.
// Recovery only notifies the original conversation. Replaying a render or an
// uncertain OneBot send could charge twice or send the same image twice.
export function createBackgroundDrawings(ctx, { retryMs = 1500 } = {}) {
  const journal = path.join(ctx.STATE_DIR, 'background-drawings.json');
  const jobs = new Map();
  const inflight = new Map();
  const notifying = new Set();
  const save = () => atomicWriteJson(journal, [...jobs.values()]);
  const log = (job, note) => ctx.log('[background-drawing] ' + job.key + ' ' + job.id + ' ' + note);
  function update(job) {
    try { save(); } catch { log(job, '无法更新画图状态记录'); }
  }
  function finish(job) {
    jobs.delete(job.id);
    update(job);
  }
  function later(job) {
    setTimeout(() => void notify(job), retryMs).unref();
  }
  async function notify(job) {
    if (!jobs.has(job.id)) return;
    const key = job.key;
    try {
      if (ctx.dshReady === false || (job.bot && !ctx.selfUserId) || ctx.socialV2?.paused) return later(job);
      if (!canDeliver(ctx, job)) {
        log(job, '会话、权限或账号已改变，放弃通知');
        return finish(job);
      }
      const st = ctx.getSocialV2State(key);
      if (notifying.has(key) || ctx.isConversationBusyV2(key, st)) return later(job);
      notifying.add(key);
      try {
        const token = st.agentToken;
        if (!token) return later(job);
        const result = await ctx.deliverPrompt(key, failurePrompt(ctx, job, st), {
          silent: true, noOfflineQueue: true,
          promptPreview: '[后台画图] ' + failures[job.failure],
          beforeDispatch: () => canDeliver(ctx, job) && ctx.getSocialV2State(key).agentToken === token,
        });
        if (result?.transient || result?.skipped) return later(job);
        log(job, result?.ok ? '已唤醒原会话处理画图失败' : '画图失败通知被引擎拒绝');
      } finally {
        notifying.delete(key);
      }
    } catch (error) {
      // Queue overflow explicitly rejects before enqueue. Other errors can
      // mean dispatch already happened, so do not inject the same failure twice.
      if (error?.code === 'PROMPT_QUEUE_FULL') return later(job);
      log(job, '通知投递异常，未重复唤醒');
    }
    finish(job);
  }

  const unfinished = readJsonSafe(journal, []);
  for (const row of Array.isArray(unfinished) ? unfinished : []) {
    if (typeof row?.id !== 'string' || !row.sid || !row.bot || !/^qq:(?:private|group):[1-9]\d*$/.test(row.key)) continue;
    const job = { id: row.id, key: row.key, sid: row.sid, bot: row.bot, reply: validId(row.reply),
      failure: Object.hasOwn(failures, row.failure) ? row.failure
        : row.phase === 'delivered' ? 'delivered' : row.phase === 'sending' ? 'uncertain' : 'interrupted' };
    jobs.set(job.id, job);
    later(job);
  }

  function start(request, text, run) {
    const { key, reply, st, sid, fingerprint } = request;
    const checkOriginal = ctx.captureSendGuard(key, { ai: true, explicitAllow: true });
    const job = { id: randomUUID(), key, reply, sid, bot: String(ctx.selfUserId || ''), phase: 'references' };
    function check() {
      checkOriginal();
      if (!canDeliver(ctx, job) || !ctx.v2ToolEnabled('sendGeneratedImage') ||
          !ctx.v2ToolEnabled('codexGenerateImage') || !imageStillAllowed(ctx, request)) throw new Error('发送已取消');
    }
    if (!job.sid || !job.bot) throw new Error('无法确认画图会话或 QQ 账号');
    check();
    jobs.set(job.id, job);
    try { save(); } catch (error) { jobs.delete(job.id); throw error; }
    const receipt = {
      ok: true, key, queued: true, jobId: job.id,
      nextAction: '后台已接单，开画提示与发图由桥接处理，失败另行通知。现在直接 <cat-silent/> 收尾，不要等待、报喜、重画或再发提示。',
    };
    inflight.set(fingerprint, receipt);
    if (!running.has(st)) running.set(st, new Set());
    const slot = Symbol();
    running.get(st).add(slot);
    function releaseSlot() {
      const slots = running.get(st);
      if (slots?.delete(slot) && !slots.size) running.delete(st);
    }
    log(job, '已接单');
    // Do not put the render on the QQ send chain or the conversation prompt queue.
    // Only the two actual sends may briefly occupy the send chain.
    void (async () => {
      try {
        try { await announce(ctx, request, text); }
        catch { log(job, '开画提示未确认，未重复发送'); }
        await run({
          slot, check,
          active() {
            try { check(); return true; } catch { return false; }
          },
          generating() { check(); job.phase = 'generating'; },
          preparingDelivery() { job.phase = 'delivery'; check(); },
          sending() { check(); job.phase = 'sending'; save(); },
          delivered() {
            // The sender has charged the rolling budget. Keep deduplication
            // until archive/caption work completes but release the pending slot.
            job.phase = 'delivered';
            releaseSlot();
            update(job);
          },
        });
        log(job, '成图已发送');
        finish(job);
      } catch (error) {
        job.failure = drawingFailure(job.phase, error);
        update(job);
        log(job, failures[job.failure]);
        later(job);
        ctx.appendActivity?.(key + ' [后台画图] ' + failures[job.failure]);
      } finally {
        inflight.delete(fingerprint);
        releaseSlot();
      }
    })().catch(() => log(job, '后台画图收尾异常'));
    return receipt;
  }

  return { start, existing: request => inflight.get(request.fingerprint) };
}
