import { extractDouyinSecUid, classifyDouyinConversationId, IM_DOM_HELPERS_JS, sleep, CdpSessionClient, } from '../douyin/cdp-helpers-and-capture.js';
import { typeTextWithMentions, dispatchTrustedCdpClick } from './douyin-input.js';
export function createContacts({ ensureChatPageSession, getPageStateForSession, ensureConnectedPage, getPageState, }) {
    async function listChatContacts() {
        const s = await ensureChatPageSession({ openPopupIfMissing: true });
        const state = await getPageStateForSession(s);
        if (state?.captchaDetected || state?.loginRequired) {
            return {
                ok: false,
                blocked: true,
                uncertain: true,
                state,
                error: state.captchaDetected
                    ? '检测到安全验证弹窗，请先手动完成'
                    : '请先在专用浏览器登录抖音后再读取联系人',
            };
        }
        const rawProfiles = await s.evalJs(`(async () => {
      ${IM_DOM_HELPERS_JS}
      const rows = await waitForConversationRows({ includeContactExtras: true, minSize: 2, maxWaitMs: 2400 });
      const out = [];
      const seen = new Set();
      for (const r of rows) {
        const txt = String(r.name || '').trim();
        if (!txt || txt.length > 50) continue;
        const dedupeKey = r.conversationId || r.secUid || txt;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        out.push({
          name: txt,
          baseName: r.baseName || txt,
          secUid: r.secUid || '',
          conversationId: r.conversationId || '',
          convType: r.convType || '',
        });
        if (out.length >= 40) break;
      }
      return out;
    })()`, { timeoutMs: 12000 });
        const contactProfiles = Array.isArray(rawProfiles) ? rawProfiles : [];
        const contacts = contactProfiles.map((p) => p.name).filter(Boolean);
        return { ok: true, contacts, contactProfiles, state };
    }
    async function forwardCurrentVideo(recipientName = '') {
        const targetName = String(recipientName || '').trim();
        if (!targetName) {
            return { ok: false, uncertain: true, error: '转发好友昵称不能为空' };
        }
        const s = await ensureConnectedPage();
        const state = await getPageState();
        if (state?.captchaDetected || state?.loginRequired) {
            return {
                ok: false,
                blocked: true,
                uncertain: true,
                state,
                error: '当前页面触发登录或安全验证，已取消转发',
            };
        }
        const res = await s.evalJs(`(async () => {
      const target = ${JSON.stringify(targetName)};
      const shareBtn = document.querySelector('[data-e2e="video-share-container"], [data-e2e="feed-active-video"] [class*="share"], [aria-label*="分享"]');
      if (shareBtn && typeof shareBtn.click === 'function') {
        shareBtn.click();
        await new Promise((r) => setTimeout(r, 700));
      }
      const candidates = Array.from(document.querySelectorAll([
        '[class*="share-panel"] li',
        '[class*="share-panel"] [role="button"]',
        '[class*="share-modal"] [class*="item"]',
        '[data-e2e*="share"] [class*="friend"]'
      ].join(', '))).filter((el) => {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
        const txt = String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
        return txt === target || txt.split('\\n').some((line) => line.trim() === target);
      });
      if (candidates.length === 0) {
        return { ok: false, uncertain: true, reason: 'contact_not_found', error: '未在分享面板精确找到好友：' + target };
      }
      if (candidates.length > 1) {
        return { ok: false, uncertain: true, reason: 'ambiguous_contact', error: '分享面板匹配到多个同名好友，已取消转发：' + target };
      }
      candidates[0].click();
      await new Promise((r) => setTimeout(r, 350));
      const sendBtn = Array.from(document.querySelectorAll('[class*="share"] button, [class*="modal"] button'))
        .find((b) => /^(?:发送|分享)$/.test(String(b.innerText || '').trim()) && !b.disabled);
      if (sendBtn) {
        sendBtn.click();
        await new Promise((r) => setTimeout(r, 500));
      }
      return { ok: true };
    })()`, { timeoutMs: 12000 });
        if (!res?.ok) {
            return {
                ok: false,
                uncertain: true,
                reason: res?.reason || 'forward_failed',
                error: res?.error || '转发失败',
                state,
            };
        }
        const afterState = await getPageState().catch(() => state);
        if (afterState?.captchaDetected || afterState?.loginRequired) {
            return {
                ok: false,
                blocked: true,
                uncertain: true,
                state: afterState,
                error: '点击转发后出现登录或验证弹窗，结果不确定，已熔断停止自动外发',
            };
        }
        return { ok: true, recipient: targetName, state: afterState };
    }
    return { listChatContacts, forwardCurrentVideo };
}
async function prepareRecipient(s, targetName, targetSecUid, targetConvId) {
    let prep = await s.evalJs(`(async () => {
      ${IM_DOM_HELPERS_JS}
      const target = ${JSON.stringify(targetName)};
      const wantUid = ${JSON.stringify(targetSecUid)};
      const wantConv = ${JSON.stringify(targetConvId)};
      const allRows = await waitForConversationRows({ includeContactExtras: false, minSize: 4, maxWaitMs: 2400 });
      let rows = wantConv ? allRows.filter((r) => r.conversationId === wantConv) : [];
      if (!rows.length && wantUid) rows = allRows.filter((r) => r.secUid === wantUid);
      if (!rows.length && target) {
        rows = allRows.filter((r) => r.name === target);
        if (!rows.length) rows = allRows.filter((r) => matchConversationName(r, target));
      }
      if (rows.length === 0) {
        return { ok: false, uncertain: true, reason: 'contact_not_found', error: '未在私信列表精确找到好友：' + (target || wantUid || wantConv) };
      }
      if (rows.length > 1) {
        return { ok: false, uncertain: true, reason: 'ambiguous_contact', error: '私信列表存在多个同名联系人，已取消发送：' + (target || wantUid || wantConv) };
      }
      const hit = rows[0];
      const sidebarRight = Math.max(0, Math.round(hit.rect?.right || 0));
      const expectedTitle = hit.name || target;
      const sw = await openConversationRow(hit, { expectedName: expectedTitle, sidebarRight });
      let headerConvType = hit.convType || '';
      const headerInfo = sw.headerInfo || readActiveChatHeader(sidebarRight);
      if (headerInfo.text && !headerConvType && /[（(]\\d{1,5}[)）]\\s*$/.test(headerInfo.text)) {
        headerConvType = 'group';
      }
      if (!sw.headerMatched) {
        return {
          ok: false,
          uncertain: true,
          reason: 'header_mismatch',
          needCdpClick: Boolean(sw.canCdpClick),
          clickX: sw.clickX || 0,
          clickY: sw.clickY || 0,
          sidebarRight,
          expectedTitle,
          actualName: hit.name || target,
          secUid: hit.secUid || '',
          conversationId: hit.conversationId || '',
          convType: headerConvType,
          error: '打开后会话标题核验不一致（当前：' + headerInfo.text + '，预期：' + expectedTitle + '），已熔断防发错人',
        };
      }
      let input = resolveEditableInput(sidebarRight);
      if (!input) {
        await new Promise((r) => setTimeout(r, 380));
        input = resolveEditableInput(sidebarRight);
      }
      if (!input) {
        return { ok: false, uncertain: true, reason: 'input_not_found', error: '未定位到私信输入框' };
      }
      focusEditableInput(input);
      return {
        ok: true,
        actualName: hit.name || target,
        secUid: hit.secUid || '',
        conversationId: hit.conversationId || '',
        convType: headerConvType,
        sidebarRight,
      };
    })()`, { userGesture: true, timeoutMs: 15000 });
    if (!prep?.ok && prep?.needCdpClick && prep.clickX > 0 && prep.clickY > 0) {
        const cdpClicked = await dispatchTrustedCdpClick(s, prep.clickX, prep.clickY).catch(() => false);
        if (cdpClicked) {
            await sleep(320);
            prep = await s
                .evalJs(`(async () => {
          ${IM_DOM_HELPERS_JS}
          const sidebarRight = ${Number(prep.sidebarRight) || 0};
          const expectedTitle = ${JSON.stringify(prep.expectedTitle || targetName)};
          let headerInfo = readActiveChatHeader(sidebarRight);
          const deadline = Date.now() + 720;
          while (Date.now() < deadline && headerInfo.text && expectedTitle && !isChatHeaderMatching(headerInfo, expectedTitle)) {
            await new Promise((r) => setTimeout(r, 120));
            headerInfo = readActiveChatHeader(sidebarRight);
          }
          let headerConvType = ${JSON.stringify(prep.convType || '')};
          if (headerInfo.text) {
            if (!headerConvType && /[（(]\\d{1,5}[)）]\\s*$/.test(headerInfo.text)) headerConvType = 'group';
            if (expectedTitle && headerInfo.text.length <= 55 && !isChatHeaderMatching(headerInfo, expectedTitle)) {
              return {
                ok: false,
                uncertain: true,
                reason: 'header_mismatch',
                error: '打开后会话标题核验不一致（当前：' + headerInfo.text + '，预期：' + expectedTitle + '），已熔断防发错人',
              };
            }
          }
          let input = resolveEditableInput(sidebarRight);
          if (!input) {
            await new Promise((r) => setTimeout(r, 320));
            input = resolveEditableInput(sidebarRight);
          }
          if (!input) {
            return { ok: false, uncertain: true, reason: 'input_not_found', error: '未定位到私信输入框' };
          }
          focusEditableInput(input);
          return {
            ok: true,
            actualName: ${JSON.stringify(prep.actualName || targetName)},
            secUid: ${JSON.stringify(prep.secUid || '')},
            conversationId: ${JSON.stringify(prep.conversationId || '')},
            convType: headerConvType,
            sidebarRight,
          };
        })()`, { userGesture: true, timeoutMs: 8000 })
                .catch(() => prep);
        }
    }
    return prep;
}
export function createSender({ ensureChatPageSession, getPageStateForSession }) {
    async function sendDirectMessage(recipientName = '', messageText = '', opts = {}) {
        const targetName = String(recipientName || '').trim();
        const targetSecUid = extractDouyinSecUid(opts?.targetSecUid || '');
        const targetConvId = String(opts?.conversationId || '').trim();
        const text = String(messageText || '').trim();
        if ((!targetName && !targetSecUid && !targetConvId) || !text) {
            return { ok: false, uncertain: true, error: '私信收件人与发送内容均不能为空' };
        }
        const s = await ensureChatPageSession({ openPopupIfMissing: true });
        const state = await getPageStateForSession(s);
        if (state?.captchaDetected || state?.loginRequired) {
            return {
                ok: false,
                blocked: true,
                uncertain: true,
                state,
                error: '当前页面触发登录或安全验证，已取消发送私信',
            };
        }
        const prep = await prepareRecipient(s, targetName, targetSecUid, targetConvId);
        if (!prep?.ok) {
            return {
                ok: false,
                uncertain: true,
                reason: prep?.reason || 'dm_prep_failed',
                error: prep?.error || '打开私信会话失败',
                state,
            };
        }
        const effectiveConvType = classifyDouyinConversationId(prep.conversationId || targetConvId) ||
            prep.convType ||
            String(opts?.convType || '');
        const sidebarRight = Number(prep.sidebarRight) || 0;
        await sleep(350 + Math.floor(Math.random() * 401));
        const mentionRes = await typeTextWithMentions(s, text, {
            mentions: opts?.mentions,
            allowPopup: effectiveConvType !== 'private',
        });
        await sleep(240);
        const probeSnippet = text
            .replace(/@\{([^@{}\r\n]{1,60})\}/g, '$1')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 12);
        const hasResidualDraft = (draftText) => {
            const rem = String(draftText || '')
                .replace(/\s+/g, ' ')
                .trim();
            if (!rem)
                return false;
            if (!probeSnippet)
                return true;
            return rem.includes(probeSnippet) || probeSnippet.includes(rem);
        };
        const clickAttempt = await s
            .evalJs(`(async () => {
      ${IM_DOM_HELPERS_JS}
      const clicked = clickMsgSendButton(${sidebarRight});
      if (clicked) {
        await new Promise((r) => setTimeout(r, 280));
      }
      const draft = readEditableInputDraft(resolveEditableInput(${sidebarRight}));
      return { clicked, draft };
    })()`, { userGesture: true, timeoutMs: 6000 })
            .catch(() => ({ clicked: false, draft: '' }));
        if (!clickAttempt?.clicked || hasResidualDraft(clickAttempt?.draft)) {
            await s
                .evalJs(`(() => {
        ${IM_DOM_HELPERS_JS}
        const input = resolveEditableInput(${sidebarRight});
        if (input) focusEditableInput(input);
        return Boolean(input);
      })()`, { awaitPromise: false, userGesture: true, timeoutMs: 3000 })
                .catch(() => false);
            await s.send('Input.dispatchKeyEvent', {
                type: 'keyDown',
                key: 'Enter',
                code: 'Enter',
                text: '\r',
                unmodifiedText: '\r',
                windowsVirtualKeyCode: 13,
                nativeVirtualKeyCode: 13,
            });
            await s.send('Input.dispatchKeyEvent', {
                type: 'keyUp',
                key: 'Enter',
                code: 'Enter',
                windowsVirtualKeyCode: 13,
                nativeVirtualKeyCode: 13,
            });
            await sleep(360);
            const draftAfterEnter = await s
                .evalJs(`(() => {
        ${IM_DOM_HELPERS_JS}
        return readEditableInputDraft(resolveEditableInput(${sidebarRight}));
      })()`, { awaitPromise: false, timeoutMs: 3000 })
                .catch(() => '');
            if (hasResidualDraft(draftAfterEnter)) {
                const failState = await getPageStateForSession(s).catch(() => state);
                return {
                    ok: false,
                    uncertain: true,
                    reason: 'send_not_cleared',
                    error: '私信发送后输入框内容仍未清空，可能未成功发出，已中止防止误报成功',
                    state: failState,
                };
            }
        }
        await sleep(500);
        const afterState = await getPageStateForSession(s).catch(() => state);
        if (afterState?.captchaDetected || afterState?.loginRequired) {
            return {
                ok: false,
                blocked: true,
                uncertain: true,
                state: afterState,
                error: '发送私信后出现登录或验证弹窗，结果不确定，已熔断停止',
            };
        }
        return {
            ok: true,
            recipient: prep.actualName || targetName,
            secUid: prep.secUid || '',
            conversationId: prep.conversationId || targetConvId,
            convType: effectiveConvType,
            resolvedMentions: mentionRes.resolvedMentions,
            degradedMentions: mentionRes.degradedMentions,
            state: afterState,
        };
    }
    return sendDirectMessage;
}
export function createComment({ ensureConnectedPage, getPageState }) {
    async function postVideoComment(commentText = '', opts = {}) {
        const text = String(commentText || '').trim();
        if (!text) {
            return { ok: false, uncertain: true, error: '评论内容不能为空' };
        }
        const s = await ensureConnectedPage();
        const state = await getPageState();
        if (state?.captchaDetected || state?.loginRequired) {
            return {
                ok: false,
                blocked: true,
                uncertain: true,
                state,
                error: '当前页面触发登录或安全验证，已取消发评论',
            };
        }
        const prep = await s.evalJs(`(async () => {
      const findInput = () => {
        const selectors = [
          '[data-e2e="comment-input"] [contenteditable="true"]',
          '.comment-input-inner-container [contenteditable="true"]',
          '[placeholder*="评论"]',
          '[data-e2e="comment-input"] textarea'
        ];
        for (const sel of selectors) {
          for (const el of document.querySelectorAll(sel)) {
            const r = el.getBoundingClientRect();
            if (r.width > 20 && r.height > 10) return el;
          }
        }
        return null;
      };
      let input = findInput();
      if (!input) {
        const icon = document.querySelector('[data-e2e="feed-comment-icon"], [aria-label*="评论"]');
        if (icon && typeof icon.click === 'function') {
          icon.click();
          await new Promise((r) => setTimeout(r, 800));
          input = findInput();
        }
      }
      if (!input) {
        return { ok: false, uncertain: true, reason: 'comment_input_not_found', error: '未找到公开评论输入框' };
      }
      input.focus();
      if (typeof input.click === 'function') input.click();
      return { ok: true };
    })()`, { timeoutMs: 10000 });
        if (!prep?.ok) {
            return {
                ok: false,
                uncertain: true,
                reason: prep?.reason || 'comment_prep_failed',
                error: prep?.error || '打开评论框失败',
                state,
            };
        }
        const mentionRes = await typeTextWithMentions(s, text, {
            mentions: opts?.mentions,
            allowPopup: true,
        });
        await sleep(250);
        const clicked = await s
            .evalJs(`(() => {
      const btn = document.querySelector('[data-e2e="comment-submit"], .comment-submit-btn')
        || Array.from(document.querySelectorAll('[class*="comment"] button'))
          .find((b) => /^(?:发送|评论|发布)$/.test(String(b.innerText || '').trim()) && !b.disabled);
      if (btn && typeof btn.click === 'function') {
        btn.click();
        return true;
      }
      return false;
    })()`, { timeoutMs: 5000 })
            .catch(() => false);
        if (!clicked) {
            await s.send('Input.dispatchKeyEvent', {
                type: 'keyDown',
                key: 'Enter',
                code: 'Enter',
                windowsVirtualKeyCode: 13,
                nativeVirtualKeyCode: 13,
            });
            await s.send('Input.dispatchKeyEvent', {
                type: 'keyUp',
                key: 'Enter',
                code: 'Enter',
                windowsVirtualKeyCode: 13,
                nativeVirtualKeyCode: 13,
            });
        }
        await sleep(800);
        const afterState = await getPageState().catch(() => state);
        if (afterState?.captchaDetected || afterState?.loginRequired) {
            return {
                ok: false,
                blocked: true,
                uncertain: true,
                state: afterState,
                error: '发送评论后触发登录或验证弹窗，结果不确定，已熔断停止',
            };
        }
        return {
            ok: true,
            resolvedMentions: mentionRes.resolvedMentions,
            degradedMentions: mentionRes.degradedMentions,
            state: afterState,
        };
    }
    return postVideoComment;
}
