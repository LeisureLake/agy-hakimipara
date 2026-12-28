import { fallbackChannel } from '../runtime-error-telemetry.js';
import { parseMentionSegments, IM_DOM_HELPERS_JS, sleep, CdpSessionClient, } from '../douyin/cdp-helpers-and-capture.js';
async function pickMention(s, seg) {
    let picked = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
        await sleep(220);
        picked = await s
            .evalJs(`(() => {
          ${IM_DOM_HELPERS_JS}
          const wantName = ${JSON.stringify(seg.name)};
          const wantUid = ${JSON.stringify(seg.secUid || '')};
          const sels = [
            '[data-e2e*="mention"] li',
            '[data-e2e*="mention"] [role="option"]',
            '[class*="mention-list"] [class*="item"]',
            '[class*="mention"] li',
            '[class*="at-list"] [class*="item"]',
            '[class*="at-panel"] [class*="item"]',
            '[role="listbox"] [role="option"]'
          ].join(', ');
          const nodes = Array.from(document.querySelectorAll(sels)).filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 16 && r.height > 12;
          });
          if (!nodes.length) return { popupOpen: false, matched: 0 };
          const exactHits = [];
          for (const node of nodes) {
            const fm = extractFiberMeta(node);
            const nameEl = node.querySelector('[class*="name"], [class*="Name"], [class*="nick"], [class*="Nick"], [class*="title"], [class*="Title"]') || node;
            const label = String(nameEl.innerText || nameEl.textContent || '').split('\\n')[0].replace(/^@+/, '').trim();
            if ((wantUid && fm.secUid && fm.secUid === wantUid) || label === wantName) {
              exactHits.push(node);
            }
          }
          if (exactHits.length === 1) {
            activateImElement(exactHits[0], { scroll: true });
            return { popupOpen: true, matched: 1, clicked: true };
          }
          return { popupOpen: true, matched: exactHits.length, clicked: false };
        })()`, { awaitPromise: false, userGesture: true, timeoutMs: 3500 })
            .catch(() => null);
        if (picked?.clicked)
            break;
        if (picked?.popupOpen && picked.matched > 1)
            break;
    }
    return picked;
}
export async function typeTextWithMentions(s, rawText, { mentions = [], allowPopup = true } = {}) {
    const segments = parseMentionSegments(rawText, mentions);
    const hasMention = segments.some((seg) => seg.type === 'mention');
    if (!hasMention) {
        await s.send('Input.insertText', { text: String(rawText ?? '') });
        return { resolvedMentions: [], degradedMentions: [] };
    }
    const resolvedMentions = [];
    const degradedMentions = [];
    const sendEsc = async () => {
        await s
            .send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'Escape',
            code: 'Escape',
            windowsVirtualKeyCode: 27,
            nativeVirtualKeyCode: 27,
        })
            .catch((cause) => fallbackChannel.publish('v5.douyin-input:notify:sendEsc.send', cause));
        await s
            .send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'Escape',
            code: 'Escape',
            windowsVirtualKeyCode: 27,
            nativeVirtualKeyCode: 27,
        })
            .catch((cause) => fallbackChannel.publish('v5.douyin-input:notify:sendEsc.send', cause));
    };
    for (const seg of segments) {
        if (seg.type === 'text') {
            if (seg.text)
                await s.send('Input.insertText', { text: seg.text });
            continue;
        }
        if (!allowPopup) {
            await s.send('Input.insertText', { text: `@${seg.name} ` });
            degradedMentions.push(seg.name);
            continue;
        }
        const beforeLen = await s
            .evalJs('(() => { const el = document.activeElement; return el ? String(el.value ?? el.innerText ?? el.textContent ?? "").length : 0; })()', { awaitPromise: false, timeoutMs: 2500 })
            .catch(() => 0);
        await s
            .send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'Shift',
            code: 'ShiftLeft',
            modifiers: 8,
            windowsVirtualKeyCode: 16,
            nativeVirtualKeyCode: 16,
        })
            .catch((cause) => fallbackChannel.publish('v5.douyin-input:notify:typeTextWithMentions.send', cause));
        await s
            .send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: '@',
            code: 'Digit2',
            text: '@',
            unmodifiedText: '2',
            modifiers: 8,
            windowsVirtualKeyCode: 50,
            nativeVirtualKeyCode: 50,
        })
            .catch((cause) => fallbackChannel.publish('v5.douyin-input:notify:typeTextWithMentions.send', cause));
        await s
            .send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: '@',
            code: 'Digit2',
            modifiers: 8,
            windowsVirtualKeyCode: 50,
            nativeVirtualKeyCode: 50,
        })
            .catch((cause) => fallbackChannel.publish('v5.douyin-input:notify:typeTextWithMentions.send', cause));
        await s
            .send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'Shift',
            code: 'ShiftLeft',
            modifiers: 0,
            windowsVirtualKeyCode: 16,
            nativeVirtualKeyCode: 16,
        })
            .catch((cause) => fallbackChannel.publish('v5.douyin-input:notify:typeTextWithMentions.send', cause));
        await sleep(70);
        const afterAtLen = await s
            .evalJs('(() => { const el = document.activeElement; return el ? String(el.value ?? el.innerText ?? el.textContent ?? "").length : 0; })()', { awaitPromise: false, timeoutMs: 2500 })
            .catch(() => beforeLen);
        if (afterAtLen <= beforeLen) {
            await s.send('Input.insertText', { text: '@' });
        }
        await s
            .evalJs(`(() => {
        const el = document.activeElement;
        if (el) el.dispatchEvent(new InputEvent('input', { bubbles: true, data: '@', inputType: 'insertText' }));
        return true;
      })()`, { awaitPromise: false, timeoutMs: 2000 })
            .catch((cause) => fallbackChannel.publish('v5.douyin-input:fallback:typeTextWithMentions.evalJs', cause));
        await sleep(140);
        await s.send('Input.insertText', { text: seg.name });
        await s
            .evalJs(`(() => {
        const el = document.activeElement;
        if (el) el.dispatchEvent(new InputEvent('input', { bubbles: true, data: ${JSON.stringify(seg.name)}, inputType: 'insertText' }));
        return true;
      })()`, { awaitPromise: false, timeoutMs: 2000 })
            .catch((cause) => fallbackChannel.publish('v5.douyin-input:fallback:typeTextWithMentions.evalJs', cause));
        const picked = await pickMention(s, seg);
        if (picked?.clicked) {
            resolvedMentions.push(seg.name);
            await sleep(150);
        }
        else {
            if (picked?.popupOpen) {
                await sendEsc();
                await sleep(90);
            }
            await s.send('Input.insertText', { text: ' ' });
            degradedMentions.push(seg.name);
        }
    }
    return { resolvedMentions, degradedMentions };
}
export async function dispatchTrustedCdpClick(s, x, y) {
    const px = Math.round(Number(x) || 0);
    const py = Math.round(Number(y) || 0);
    if (px <= 0 || py <= 0)
        return false;
    await s
        .send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: px,
        y: py,
        button: 'none',
        buttons: 0,
    }, 3000)
        .catch((cause) => fallbackChannel.publish('v5.douyin-input:notify:dispatchTrustedCdpClick.send', cause));
    await s.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: px,
        y: py,
        button: 'left',
        buttons: 1,
        clickCount: 1,
    }, 3000);
    await sleep(35);
    await s.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: px,
        y: py,
        button: 'left',
        buttons: 0,
        clickCount: 1,
    }, 3000);
    return true;
}
