/**
 * 微信 4.x 网关：管理员指令、入站多模态图片提取与扩展管理器（斜杠命令 + onMessage 钩子）分发器
 * (src/whale/extension-and-admin-dispatch.js)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_VISION_IMAGE_BYTES,
  detectImageFormatFromBytes,
} from './id-store-and-config.js';

export function extractVisionImageCandidate(item, { isLoopback = false } = {}) {
  if (!item) return { ok: false, code: 'invalid_image', error: '缺少 image 数据' };
  if (typeof item === 'string') {
    const trimmed = item.trim();
    if (!trimmed) return { ok: false, code: 'invalid_image', error: '缺少 image base64 数据' };
    const stripped = trimmed
      .replace(/^base64:\/\//i, '')
      .replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '')
      .replace(/\s+/g, '');
    const buf = Buffer.from(stripped, 'base64');
    if (!buf.length || buf.length > MAX_VISION_IMAGE_BYTES) {
      return { ok: false, status: 413, code: 'image_too_large', error: '图片体积超出 12MB 限制' };
    }
    const fmt = detectImageFormatFromBytes(buf);
    if (!fmt) {
      return { ok: false, status: 400, code: 'unsupported_format', error: '仅支持 PNG/JPEG/GIF/WebP 图片' };
    }
    return { ok: true, buf, fmt };
  }
  if (typeof item !== 'object') {
    return { ok: false, status: 400, code: 'invalid_image', error: '无效的 image 字段类型' };
  }
  const rawB64 = String(
    item.image ?? item.image_base64 ?? item.imageBase64 ?? item.base64 ?? item.data ?? '',
  ).trim();
  if (rawB64) {
    return extractVisionImageCandidate(rawB64, { isLoopback });
  }
  const rawLocalPath = isLoopback
    ? String(item.image_path ?? item.imagePath ?? item.file_path ?? item.filePath ?? item.path ?? '').trim()
    : '';
  if (rawLocalPath && !rawLocalPath.includes('\0') && /\.(?:png|jpe?g|gif|webp)$/i.test(rawLocalPath)) {
    try {
      const resolved = /^file:\/\//i.test(rawLocalPath) ? fileURLToPath(rawLocalPath) : path.resolve(rawLocalPath);
      const lst = fs.lstatSync(resolved);
      if (!lst.isFile() || lst.isSymbolicLink()) {
        return { ok: false, status: 400, code: 'invalid_image_path', error: '本地图片文件不存在或非普通文件' };
      }
      if (lst.size <= 0 || lst.size > MAX_VISION_IMAGE_BYTES) {
        return { ok: false, status: 413, code: 'image_too_large', error: '图片体积超出 12MB 限制' };
      }
      const buf = fs.readFileSync(resolved);
      const fmt = detectImageFormatFromBytes(buf);
      if (!fmt) {
        return { ok: false, status: 400, code: 'unsupported_format', error: '仅支持 PNG/JPEG/GIF/WebP 图片' };
      }
      return { ok: true, buf, fmt };
    } catch {
      return { ok: false, status: 400, code: 'invalid_image_path', error: '读取本地微信临时图片失败' };
    }
  }
  return { ok: false, status: 400, code: 'invalid_image', error: '缺少 image base64 数据' };
}

export function extractInboundWebhookImages(body, { isLoopback = false, maxCount = 3 } = {}) {
  if (!body || typeof body !== 'object') return [];
  const candidates = [];
  const directB64 = body.image ?? body.image_base64 ?? body.imageBase64;
  const directPath = body.image_path ?? body.imagePath;
  if (directB64 || directPath) {
    candidates.push({ image: directB64, image_path: directPath });
  }
  for (const listField of [body.images, body.media]) {
    if (!Array.isArray(listField)) continue;
    for (const entry of listField) {
      if (candidates.length >= maxCount) break;
      if (typeof entry === 'string') {
        if (/\.(?:png|jpe?g|gif|webp)$/i.test(entry) && (entry.includes('/') || entry.includes('\\'))) {
          candidates.push({ image_path: entry });
        } else {
          candidates.push(entry);
        }
      } else if (entry && typeof entry === 'object') {
        candidates.push(entry);
      }
    }
  }
  const out = [];
  for (const cand of candidates) {
    if (out.length >= maxCount) break;
    const parsed = extractVisionImageCandidate(cand, { isLoopback });
    if (parsed.ok) out.push(parsed);
  }
  return out;
}

export function tryHandleWhaleOwnerAdminCommand(text, { sessionKey, isOwnerSpeaker }, deps) {
  if (!isOwnerSpeaker) return null;
  const trimmed = String(text || '').trim();
  if (!trimmed.startsWith('/')) return null;

  const {
    idStore,
    readRoleState,
    writeRoleState,
    resolveSessionRole,
    sanitizeRoleName,
    roleFilePath,
    getCurrentMode,
    isOnline,
    getApi,
    genericWakeCounter,
    learnerCollectors,
    getSocialV2State,
    saveSocialV2State,
  } = deps;

  if (/^\/status\s*$/i.test(trimmed)) {
    const rs = readRoleState() || {};
    const counts = idStore.counts();
    const modeNow = getCurrentMode();
    const onlineTag = isOnline() ? '在线' : '待心跳';
    const reply = `AGY哈基米微信 4.x 网关运行正常 | 模式=${modeNow} | 角色=${rs.role || '默认'} (${rs.mode || 'active'}) | 桥状态=${onlineTag} | 已映射 ${counts.groups} 群 / ${counts.friends} 好友`;
    return { ok: true, action: 'reply', commandType: 'admin', reply, bubbles: [reply] };
  }

  if (/^\/(?:reset|new)\s*$/i.test(trimmed)) {
    const turnSessionId = `whale-wx:${sessionKey}`;
    const api = getApi();
    try { Promise.resolve(api?.stopSessionWork?.(turnSessionId)).catch(() => {}); } catch {}
    let rotated = false;
    try { rotated = Boolean(api?.rotateSessionConversation?.(turnSessionId, 'manual_reset')); } catch {}
    genericWakeCounter.delete(turnSessionId);
    learnerCollectors.delete(turnSessionId);
    const st = typeof getSocialV2State === 'function' ? getSocialV2State(sessionKey) : null;
    if (st) {
      if (Array.isArray(st.recentMessages)) st.recentMessages.length = 0;
      if (Array.isArray(st.unread)) st.unread.length = 0;
      try { saveSocialV2State({ key: sessionKey }); } catch {}
    }
    const reply = `已重置当前微信会话的 AI 上下文与近期对话记忆${rotated ? '（底层会话已换新）' : ''}。`;
    return { ok: true, action: 'reply', commandType: 'admin', reply, bubbles: [reply] };
  }

  if (/^\/silent\s*$/i.test(trimmed) && typeof writeRoleState === 'function') {
    const rs = readRoleState() || {};
    writeRoleState(rs.role, 'silent');
    const reply = '已开启静默模式（普通群消息暂停回复）。';
    return { ok: true, action: 'reply', commandType: 'admin', reply, bubbles: [reply] };
  }

  if (/^\/active\s*$/i.test(trimmed) && typeof writeRoleState === 'function') {
    const rs = readRoleState() || {};
    writeRoleState(rs.role, 'active');
    const reply = '已恢复活跃对话模式。';
    return { ok: true, action: 'reply', commandType: 'admin', reply, bubbles: [reply] };
  }

  const roleMatch = /^\/role(?:\s+(.+))?$/i.exec(trimmed);
  if (roleMatch && typeof writeRoleState === 'function') {
    const arg = String(roleMatch[1] || '').trim();
    const rs = readRoleState() || {};
    if (!arg) {
      const cur = resolveSessionRole(sessionKey) || rs.role || '默认小猫';
      const reply = `当前生效角色卡：${cur}`;
      return { ok: true, action: 'reply', commandType: 'admin', reply, bubbles: [reply] };
    }
    if (arg.toLowerCase() === 'off') {
      writeRoleState(null, rs.mode);
      genericWakeCounter.delete(`whale-wx:${sessionKey}`);
      const reply = '已关闭全局角色卡，恢复默认猫猫设定。';
      return { ok: true, action: 'reply', commandType: 'admin', reply, bubbles: [reply] };
    }
    const cleanRole = sanitizeRoleName(arg);
    if (!cleanRole || (typeof roleFilePath === 'function' && !fs.existsSync(roleFilePath(cleanRole)))) {
      const reply = `未找到角色卡「${arg}」，请先在哈基米控制台检查角色名称。`;
      return { ok: true, action: 'reply', commandType: 'admin', reply, bubbles: [reply] };
    }
    writeRoleState(cleanRole, rs.mode);
    genericWakeCounter.delete(`whale-wx:${sessionKey}`);
    const reply = `已切换角色卡为「${cleanRole}」。`;
    return { ok: true, action: 'reply', commandType: 'admin', reply, bubbles: [reply] };
  }

  return null;
}

export async function dispatchWhaleExtensionInbound({
  extensionManager,
  extCtx,
  effectiveText,
  msgId,
  isGroup,
  groupNumId,
  senderNumId,
  senderName,
  isOwnerSpeaker,
  activeChatRecord,
  cfg,
}, {
  rememberMsgId,
  recordConversationHistory,
  enqueueAsyncTextMessage,
  appendActivity,
  runtimeState,
  log,
}) {
  const selfName = cfg?.wechat?.selfName || '我';
  const recordExtHistoryEntries = (records, { includeUserMessage = true } = {}) => {
    if (includeUserMessage) {
      recordConversationHistory({
        sessionKey: extCtx.sessionKey,
        isGroup,
        groupNumId,
        senderNumId,
        senderName,
        text: effectiveText,
        isOwner: isOwnerSpeaker,
        isDirectToBot: true,
        isSelf: false,
      });
    }
    for (const rec of records) {
      const summary = String(rec?.historySummary || rec?.reply || '').trim();
      if (!summary) continue;
      recordConversationHistory({
        sessionKey: extCtx.sessionKey,
        isGroup,
        groupNumId,
        senderNumId: 'self',
        senderName: selfName,
        text: summary,
        isOwner: false,
        isDirectToBot: false,
        isSelf: true,
      });
    }
  };

  let extraPromptText = '';
  if (extensionManager) {
    if (typeof extensionManager.runCommand === 'function' && String(effectiveText || '').trim().startsWith('/')) {
      try {
        const extCmd = await extensionManager.runCommand(effectiveText, extCtx);
        if (extCmd?.handled) {
          if (msgId) rememberMsgId(msgId);
          const extReply = String(extCmd.reply ?? '').trim();
          const extBubbles = Array.isArray(extCmd.bubbles) && extCmd.bubbles.length
            ? extCmd.bubbles.map((b) => String(b || '').trim()).filter(Boolean)
            : (extReply ? [extReply] : []);
          if (extCmd.recordToHistory === true) {
            recordExtHistoryEntries(
              [{ extensionId: extCmd.extensionId, reply: extReply || extBubbles.join('\n'), historySummary: extCmd.historySummary }],
              { includeUserMessage: extCmd.recordUserMessage !== false },
            );
          }
          if (extBubbles.length) runtimeState.totalReplied += 1;
          appendActivity?.(`${extCtx.sessionKey} [ext:${extCmd.extensionId || 'cmd'}] ${senderName}：${String(effectiveText).slice(0, 60)}`);
          return {
            handled: true,
            outcome: {
              status: 200,
              payload: {
                ok: true,
                action: extBubbles.length ? 'reply' : 'ignore',
                commandType: 'extension',
                reply: extReply || extBubbles.join('\n'),
                bubbles: extBubbles,
              },
            },
          };
        }
      } catch (err) {
        log(`[whale-wechat] 扩展命令执行异常: ${err?.message ?? err}`);
      }
    }

    if (typeof extensionManager.runHook === 'function') {
      try {
        const hookRes = await extensionManager.runHook('onMessage', extCtx);
        if (hookRes && typeof hookRes === 'object') {
          const isBlocked = Boolean(
            hookRes.blocked || hookRes.block || hookRes.handled || hookRes.skipAI || hookRes.skipAi,
          );
          const repliesList = Array.isArray(hookRes.replies)
            ? hookRes.replies
            : (hookRes.reply ? [{ reply: hookRes.reply, recordToHistory: hookRes.recordToHistory }] : []);
          const replyBubbles = repliesList
            .map((r) => String(r?.reply ?? '').trim())
            .filter(Boolean);
          const historyRecords = Array.isArray(hookRes.historyRecords) && hookRes.historyRecords.length > 0
            ? hookRes.historyRecords
            : repliesList.filter((r) => r?.recordToHistory === true);
          if (Array.isArray(hookRes.extraPrompts) && hookRes.extraPrompts.length > 0) {
            extraPromptText = hookRes.extraPrompts
              .map((p) => String(p?.text ?? p ?? '').trim())
              .filter(Boolean)
              .join('\n')
              .slice(0, 1200);
          }

          if (isBlocked) {
            if (msgId) rememberMsgId(msgId);
            if (historyRecords.length > 0) {
              const wantUser = historyRecords.some((r) => r?.recordUserMessage !== false);
              recordExtHistoryEntries(historyRecords, { includeUserMessage: wantUser });
            } else if (hookRes.recordToHistory === true) {
              recordExtHistoryEntries(
                replyBubbles.map((r) => ({ reply: r })),
                { includeUserMessage: true },
              );
            }
            if (replyBubbles.length) runtimeState.totalReplied += 1;
            const joined = replyBubbles.join('\n');
            appendActivity?.(`${extCtx.sessionKey} [ext:hook] ${senderName}：${String(effectiveText).slice(0, 60)}${joined ? ` -> ${joined.slice(0, 50)}` : ''}`);
            return {
              handled: true,
              outcome: {
                status: 200,
                payload: {
                  ok: true,
                  action: replyBubbles.length ? 'reply' : 'ignore',
                  reply: joined,
                  bubbles: replyBubbles,
                  reason: 'extension_on_message',
                },
              },
            };
          }

          // 未阻断 AI 时：异步入队旁路扩展回复并写入其扩展历史摘要（用户消息留待主流程统一记录）
          for (const rb of replyBubbles) {
            try { enqueueAsyncTextMessage({ target: activeChatRecord, text: rb }); } catch {}
          }
          if (historyRecords.length > 0) {
            recordExtHistoryEntries(historyRecords, { includeUserMessage: false });
          }
        }
      } catch (err) {
        log(`[whale-wechat] 扩展 onMessage 钩子异常: ${err?.message ?? err}`);
      }
    }
  }

  if (String(effectiveText || '').trim().startsWith('/') && !isOwnerSpeaker) {
    if (msgId) rememberMsgId(msgId);
    return {
      handled: true,
      outcome: {
        status: 200,
        payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'non_owner_slash_ignored' },
      },
    };
  }

  return { handled: false, extraPromptText };
}
