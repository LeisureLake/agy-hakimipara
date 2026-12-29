import crypto from 'node:crypto';
import { extractDouyinSecUid, IM_DOM_HELPERS_JS, sleep, CdpSessionClient, } from '../douyin/cdp-helpers-and-capture.js';
import { dispatchTrustedCdpClick } from './douyin-input.js';
async function readTarget(s, t, safeSelfName, log) {
    const selfLiteral = JSON.stringify(safeSelfName);
    let stepRes = await s
        .evalJs(`(async () => {
        ${IM_DOM_HELPERS_JS}
        const targetSpec = ${JSON.stringify(t)};
        const selfNick = ${selfLiteral};
        const rows = scanConversationRows({ includeContactExtras: false, minSize: 10, selfNick });
        let hit = targetSpec.conversationId ? rows.find((r) => r.conversationId === targetSpec.conversationId) : null;
        if (!hit && targetSpec.secUid) hit = rows.find((r) => r.secUid === targetSpec.secUid);
        if (!hit && targetSpec.rawName) {
          hit = rows.find((r) => r.name === targetSpec.rawName) || rows.find((r) => matchConversationName(r, targetSpec.rawName));
        }
        if (!hit) return { ok: false, reason: 'row_disappeared' };
        const sidebarRight = Math.max(0, Math.round(hit.rect?.right || targetSpec.sidebarRight || 0));
        const expectedTitle = hit.name || targetSpec.rawName || '';
        const sw = await openConversationRow(hit, { expectedName: expectedTitle, sidebarRight });
        if (!sw.headerMatched) {
          return {
            ok: false,
            headerMismatch: true,
            needCdpClick: Boolean(sw.canCdpClick),
            clickX: sw.clickX || 0,
            clickY: sw.clickY || 0,
            sidebarRight,
            expectedTitle,
            currentHeader: sw.headerInfo?.text || '',
          };
        }
        let convType = targetSpec.convType || hit.convType || '';
        const headerInfo = sw.headerInfo || readActiveChatHeader(sidebarRight);
        if (!convType && /[（(]\\d{1,5}[)）]\\s*$/.test(headerInfo.text)) convType = 'group';
        const msgs = scanActiveChatMessages({ sidebarRight, selfNick });
        return { ok: true, convType, msgs };
      })()`, { userGesture: true, timeoutMs: 8000 })
        .catch(() => null);
    if (!stepRes?.ok &&
        stepRes?.headerMismatch &&
        stepRes.needCdpClick &&
        stepRes.clickX > 0 &&
        stepRes.clickY > 0) {
        const cdpClicked = await dispatchTrustedCdpClick(s, stepRes.clickX, stepRes.clickY).catch(() => false);
        if (cdpClicked) {
            await sleep(320);
            stepRes = await s
                .evalJs(`(async () => {
            ${IM_DOM_HELPERS_JS}
            const sidebarRight = ${Number(stepRes.sidebarRight) || 0};
            const expectedTitle = ${JSON.stringify(stepRes.expectedTitle || t.rawName || '')};
            const selfNick = ${selfLiteral};
            let headerInfo = readActiveChatHeader(sidebarRight);
            const deadline = Date.now() + 720;
            while (Date.now() < deadline && headerInfo.text && expectedTitle && !isChatHeaderMatching(headerInfo, expectedTitle)) {
              await new Promise((r) => setTimeout(r, 120));
              headerInfo = readActiveChatHeader(sidebarRight);
            }
            if (expectedTitle && headerInfo.text && headerInfo.text.length <= 55 && !isChatHeaderMatching(headerInfo, expectedTitle)) {
              return { ok: false, headerMismatch: true, currentHeader: headerInfo.text };
            }
            let convType = ${JSON.stringify(t.convType || '')};
            if (!convType && /[（(]\\d{1,5}[)）]\\s*$/.test(headerInfo.text)) convType = 'group';
            const msgs = scanActiveChatMessages({ sidebarRight, selfNick });
            return { ok: true, convType, msgs };
          })()`, { userGesture: true, timeoutMs: 6000 })
                .catch(() => stepRes);
        }
    }
    if (!stepRes?.ok) {
        if (stepRes?.headerMismatch) {
            log(`[douyin-cdp] 巡检私信切换会话标题不一致（当前: ${stepRes.currentHeader || '未知'}, 目标: ${t.name}），已跳过防止串读`);
        }
        return null;
    }
    const msgs = Array.isArray(stepRes.msgs) ? stepRes.msgs : [];
    const recent = msgs.slice(-6);
    const lastMsg = recent[recent.length - 1];
    if (!lastMsg || lastMsg.fromMe)
        return null;
    let incomingMentionsSelf = Boolean(t.previewMentionsSelf || lastMsg.mentionsSelf);
    let latestSharedVideoId = lastMsg.sharedVideoId || '';
    for (let i = recent.length - 1; i >= 0; i -= 1) {
        if (recent[i].fromMe)
            break;
        if (recent[i].mentionsSelf)
            incomingMentionsSelf = true;
        if (!latestSharedVideoId && recent[i].sharedVideoId)
            latestSharedVideoId = recent[i].sharedVideoId;
    }
    const convType = stepRes.convType ||
        (t.conversationId.startsWith('0:2:') ? 'group' : t.conversationId.startsWith('0:1:') ? 'private' : '');
    return {
        recipientName: t.name,
        secUid: t.secUid,
        conversationId: t.conversationId,
        convType,
        senderName: lastMsg.senderName || (convType === 'group' ? '' : t.name),
        senderSecUid: lastMsg.secUid || (convType === 'group' ? '' : t.secUid),
        mentionsSelf: incomingMentionsSelf,
        sharedVideoId: latestSharedVideoId,
        unreadCount: t.unreadCount,
        timeText: t.timeText,
        latestMessage: lastMsg.text,
        recentMessages: recent,
    };
}
export function createInbox(runtime, pages) {
    const { log } = runtime;
    const { probeCdpVersion, ensureChatPageSession, getPageStateForSession, getPageState } = pages;
    async function readUnreadDirectMessages({ allowedNames = [], allowedSecUids = [], selfName = '', maxOpen = 2, } = {}) {
        const cleanAllowed = Array.isArray(allowedNames)
            ? [...new Set(allowedNames.map((x) => String(x || '').trim()).filter(Boolean))]
            : [];
        const cleanSecUids = Array.isArray(allowedSecUids)
            ? [...new Set(allowedSecUids.map((x) => extractDouyinSecUid(x)).filter(Boolean))]
            : [];
        if ((!runtime.session || runtime.session.closed) &&
            (!runtime.chatSession || runtime.chatSession.closed)) {
            const ver = await probeCdpVersion(800);
            if (!ver) {
                return { ok: true, connected: false, items: [] };
            }
        }
        if (!cleanAllowed.length && !cleanSecUids.length) {
            const activeSess = runtime.chatSession && !runtime.chatSession.closed ? runtime.chatSession : runtime.session;
            const state = activeSess
                ? await getPageStateForSession(activeSess).catch(() => null)
                : await getPageState().catch(() => null);
            return { ok: true, connected: true, items: [], state };
        }
        const s = await ensureChatPageSession({ openPopupIfMissing: true });
        const state = await getPageStateForSession(s);
        if (state?.captchaDetected || state?.loginRequired) {
            return {
                ok: false,
                blocked: true,
                connected: true,
                state,
                items: [],
                error: state.captchaDetected
                    ? '检测到安全验证弹窗，已暂停巡检私信'
                    : '专用浏览器尚未登录抖音，无法巡检私信',
            };
        }
        const safeMaxOpen = Math.min(5, Math.max(1, Math.round(Number(maxOpen) || 2)));
        const safeSelfName = String(selfName || '')
            .trim()
            .slice(0, 40);
        const unreadTargets = await s
            .evalJs(`(async () => {
      ${IM_DOM_HELPERS_JS}
      const allowedList = ${JSON.stringify(cleanAllowed)};
      const allowedSet = new Set(allowedList);
      const allowedBaseSet = new Set(allowedList.map((n) => cleanConversationBaseName(n)).filter(Boolean));
      const allowedUidSet = new Set(${JSON.stringify(cleanSecUids)});
      const selfNick = ${JSON.stringify(safeSelfName)};
      const rows = await waitForConversationRows({ includeContactExtras: false, minSize: 10, selfNick, maxWaitMs: 2200 });
      if (!rows.length) return [];

      const targets = [];
      for (const rowInfo of rows) {
        const name = rowInfo.name;
        const baseName = rowInfo.baseName;
        const isAllowed = (name && allowedSet.has(name))
          || (baseName && allowedBaseSet.has(baseName))
          || (rowInfo.secUid && allowedUidSet.has(rowInfo.secUid));
        if (!isAllowed) continue;
        const { hasUnread, unreadCount } = detectRowUnread(rowInfo.el, rowInfo);
        if (!hasUnread) continue;
        const rowText = String(rowInfo.el.innerText || rowInfo.el.textContent || '');
        const previewMentionsSelf = Boolean(rowInfo.mentionsSelf || /\\[有人@你\\]|\\[@我\\]/.test(rowText));
        const timeNode = rowInfo.el.querySelector('[class*="time"], [class*="Time"], [data-e2e*="time"]');
        const timeText = timeNode ? String(timeNode.innerText || timeNode.textContent || '').trim().slice(0, 30) : '';
        targets.push({
          name: name || rowInfo.secUid,
          rawName: name || '',
          secUid: rowInfo.secUid || '',
          conversationId: rowInfo.conversationId || '',
          convType: rowInfo.convType || '',
          previewMentionsSelf,
          unreadCount,
          timeText,
          sidebarRight: Math.max(0, Math.round(rowInfo.rect?.right || 0)),
        });
        if (targets.length >= ${safeMaxOpen}) break;
      }
      return targets;
    })()`, { timeoutMs: 10000 })
            .catch(() => []);
        const rawItems = [];
        for (const t of Array.isArray(unreadTargets) ? unreadTargets : []) {
            const item = await readTarget(s, t, safeSelfName, log);
            if (item)
                rawItems.push(item);
        }
        const items = (Array.isArray(rawItems) ? rawItems : []).map((it) => {
            const idAnchor = it.conversationId || it.secUid || it.recipientName;
            const fingerprint = crypto
                .createHash('sha1')
                .update(`${idAnchor}::${it.latestMessage}::${it.sharedVideoId || ''}::${it.timeText || ''}`)
                .digest('hex')
                .slice(0, 16);
            return { ...it, fingerprint };
        });
        return { ok: true, connected: true, items, state };
    }
    return readUnreadDirectMessages;
}
