import path from 'node:path';
import os from 'node:os';
import { isAllowedDouyinPageUrl, DOUYIN_CHAT_POPUP_URL, selectDouyinCdpTarget, WS_DEBUG_KEY, IM_DOM_HELPERS_JS, DOUYIN_HOME_URL, sleep, CdpSessionClient, PICK_ACTIVE_VIDEO_JS, PAGE_STATE_EXPR } from '../douyin/cdp-helpers-and-capture.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
export { fallbackChannel };
export function createBrowserRuntime({ stateDir = '', getConfig = () => ({}), fetchImpl = fetch, log = () => { }, } = {}) {
    const profileDir = path.join(stateDir || os.tmpdir(), 'douyin-browser-profile');
    const mediaCacheDir = path.join(stateDir || os.tmpdir(), 'media-cache');
    return {
        profileDir,
        mediaCacheDir,
        getConfig,
        fetchImpl,
        log,
        session: null,
        lastPageId: '',
        chatSession: null,
        lastChatPageId: '',
        lastSearchResults: [],
        launchedBySelf: false,
        launchedChildPid: 0,
        windowState: 'normal',
        lastError: '',
    };
}
export function createBrowserTransport(runtime) {
    const { getConfig, fetchImpl } = runtime;
    function getDebugPort() {
        const p = Number(getConfig()?.debugPort);
        return Number.isInteger(p) && p >= 1024 && p <= 65535 ? p : 9322;
    }
    function baseHttpUrl() {
        return `http://127.0.0.1:${getDebugPort()}`;
    }
    async function probeCdpVersion(timeoutMs = 1200) {
        try {
            const res = await fetchImpl(`${baseHttpUrl()}/json/version`, {
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (!res || !res.ok)
                return null;
            return await res.json();
        }
        catch {
            return null;
        }
    }
    async function listTargets() {
        const res = await fetchImpl(`${baseHttpUrl()}/json/list`, {
            signal: AbortSignal.timeout(3000),
        });
        if (!res || !res.ok)
            return [];
        const json = await res.json();
        return Array.isArray(json) ? json : [];
    }
    async function applyWindowState(targetSession, targetId, nextState = 'minimized') {
        const normalized = nextState === 'minimized' ? 'minimized' : 'normal';
        const win = await targetSession.send('Browser.getWindowForTarget', { targetId }, 5000);
        if (!win || !Number.isInteger(win.windowId)) {
            throw new Error('未能定位专用浏览器窗口句柄');
        }
        await targetSession.send('Browser.setWindowBounds', {
            windowId: win.windowId,
            bounds: { windowState: normalized },
        }, 5000);
        runtime.windowState = normalized;
        return { ok: true, windowId: win.windowId, windowState: normalized };
    }
    async function openNewDouyinTab(targetUrl) {
        if (!isAllowedDouyinPageUrl(targetUrl))
            return null;
        const endpoint = `${baseHttpUrl()}/json/new?${encodeURIComponent(targetUrl)}`;
        for (const method of ['PUT', 'GET']) {
            const res = await fetchImpl(endpoint, {
                method,
                signal: AbortSignal.timeout(5000),
            }).catch(() => null);
            if (res && res.ok) {
                const created = await res.json().catch(() => null);
                if (created && typeof created === 'object')
                    return created;
            }
            if (res && res.status !== 405 && res.status !== 404)
                break;
        }
        return null;
    }
    async function connectChatSessionToTarget(target) {
        const wsUrl = target && target[WS_DEBUG_KEY];
        if (!wsUrl)
            return null;
        if (!runtime.chatSession || runtime.chatSession.wsUrl !== wsUrl || runtime.chatSession.closed) {
            if (runtime.chatSession)
                runtime.chatSession.close();
            runtime.chatSession = new CdpSessionClient(wsUrl);
            await runtime.chatSession.connect();
            await runtime.chatSession.send('Page.enable').catch((cause) => fallbackChannel.publish('v5.douyin-cdp-services:notify:connectChatSessionToTarget.send', cause));
            await runtime.chatSession.send('Runtime.enable').catch((cause) => fallbackChannel.publish('v5.douyin-cdp-services:notify:connectChatSessionToTarget.send', cause));
        }
        runtime.lastChatPageId = target.id || '';
        return runtime.chatSession;
    }
    return {
        probeCdpVersion,
        listTargets,
        getDebugPort,
        applyWindowState,
        openNewDouyinTab,
        connectChatSessionToTarget,
    };
}
export function createPages(runtime, lifecycle, ensureBrowserReady) {
    const { probeCdpVersion, listTargets, applyWindowState, openNewDouyinTab, connectChatSessionToTarget } = lifecycle;
    async function setWindowState(nextState = 'minimized') {
        const s = await ensureConnectedPage();
        if (!runtime.lastPageId) {
            const targets = await listTargets();
            const target = selectDouyinCdpTarget(targets, {
                role: 'media',
                preferredId: runtime.lastPageId,
                allowChatFallback: true,
            });
            if (target?.id)
                runtime.lastPageId = target.id;
        }
        if (!runtime.lastPageId) {
            throw new Error('未找到可控制窗口的抖音页面目标');
        }
        return applyWindowState(s, runtime.lastPageId, nextState);
    }
    async function ensureConnectedPage() {
        if (runtime.session && !runtime.session.closed)
            return runtime.session;
        await ensureBrowserReady({ openHome: true, pauseOnOpen: false });
        return runtime.session;
    }
    async function getPageStateForSession(targetSession = null) {
        const s = targetSession || (await ensureConnectedPage());
        const state = await s.evalJs(PAGE_STATE_EXPR);
        return {
            ok: true,
            ...(state && typeof state === 'object' ? state : {}),
            lastSearchCount: runtime.lastSearchResults.length,
        };
    }
    async function getPageState() {
        return getPageStateForSession();
    }
    async function ensureChatPageSession({ openPopupIfMissing = true } = {}) {
        const ver = await probeCdpVersion(800);
        if (!ver) {
            if (!openPopupIfMissing)
                return null;
            await ensureBrowserReady({ openHome: true, pauseOnOpen: false });
        }
        let targets = await listTargets().catch(() => []);
        let chatTarget = selectDouyinCdpTarget(targets, { role: 'chat', preferredId: runtime.lastChatPageId });
        if (chatTarget && chatTarget[WS_DEBUG_KEY]) {
            return connectChatSessionToTarget(chatTarget);
        }
        if (runtime.chatSession) {
            runtime.chatSession.close();
            runtime.chatSession = null;
            runtime.lastChatPageId = '';
        }
        const mediaSess = runtime.session && !runtime.session.closed
            ? runtime.session
            : openPopupIfMissing
                ? await ensureConnectedPage()
                : null;
        if (mediaSess) {
            const hasInlineIm = await mediaSess
                .evalJs(`(() => {
        ${IM_DOM_HELPERS_JS}
        return scanConversationRows({ includeContactExtras: false, minSize: 4 }).length > 0;
      })()`, { awaitPromise: false, timeoutMs: 3000 })
                .catch(() => false);
            if (hasInlineIm)
                return mediaSess;
            const mediaState = await mediaSess
                .evalJs(PAGE_STATE_EXPR, { timeoutMs: 3500 })
                .catch(() => null);
            if (mediaState?.captchaDetected || mediaState?.loginRequired) {
                return mediaSess;
            }
        }
        if (!openPopupIfMissing)
            return mediaSess;
        const opened = await openNewDouyinTab(DOUYIN_CHAT_POPUP_URL);
        let openedTarget = opened && opened[WS_DEBUG_KEY] ? opened : null;
        if (!openedTarget) {
            targets = await listTargets().catch(() => []);
            openedTarget = selectDouyinCdpTarget(targets, { role: 'chat', preferredId: opened?.id || '' });
        }
        if (openedTarget && openedTarget[WS_DEBUG_KEY]) {
            const cs = await connectChatSessionToTarget(openedTarget);
            await sleep(1100);
            return cs;
        }
        if (mediaSess) {
            await mediaSess
                .evalJs(`(() => {
        ${IM_DOM_HELPERS_JS}
        const entry = queryAllNodes(DY_IM_SEL.imEntry)[0];
        if (entry) { activateImElement(entry, { scroll: false }); return true; }
        return false;
      })()`, { awaitPromise: false, userGesture: true, timeoutMs: 3000 })
                .catch(() => false);
            await sleep(900);
            targets = await listTargets().catch(() => []);
            chatTarget = selectDouyinCdpTarget(targets, { role: 'chat', preferredId: runtime.lastChatPageId });
            if (chatTarget && chatTarget[WS_DEBUG_KEY]) {
                return connectChatSessionToTarget(chatTarget);
            }
        }
        return mediaSess;
    }
    return {
        ensureBrowserReady,
        probeCdpVersion,
        setWindowState,
        getPageState,
        ensureConnectedPage,
        getPageStateForSession,
        ensureChatPageSession,
    };
}
export function createVideoPlayback() {
    async function ensurePlayableVideoInPage(s) {
        const isLivePage = await s
            .evalJs('location.hostname === "live.douyin.com" || location.hostname === "live.bilibili.com"', {
            awaitPromise: false,
            timeoutMs: 2500,
        })
            .catch(() => false);
        const hasPlayable = await s
            .evalJs(`(() => {
      const v = ${PICK_ACTIVE_VIDEO_JS};
      return Boolean(v && (v.readyState >= 1 || v.videoWidth > 0 || v.currentSrc));
    })()`, { awaitPromise: false, timeoutMs: 3000 })
            .catch(() => false);
        if (isLivePage || hasPlayable)
            return Boolean(hasPlayable);
        const clicked = await s
            .evalJs(`(() => {
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      const isVisible = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 16 && r.height > 16 && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
      };
      const clickTarget = (el) => {
        if (!el) return false;
        const inner = el.querySelector('a, img, [class*="cover"]') || el;
        if (typeof inner.click === 'function') {
          inner.click();
          return true;
        }
        if (typeof el.click === 'function') {
          el.click();
          return true;
        }
        return false;
      };
      const cardSelectors = [
        '.discover-video-card-item',
        'a[href*="/video/"]',
        '[data-e2e="scroll-list"] li',
        '[class*="video-card"]',
      ];
      for (const sel of cardSelectors) {
        for (const el of document.querySelectorAll(sel)) {
          if (isVisible(el) && clickTarget(el)) return 'card:' + sel;
        }
      }
      const navCandidates = Array.from(document.querySelectorAll('a, button, span, div'));
      for (const el of navCandidates) {
        if (!isVisible(el)) continue;
        if (String(el.innerText || '').trim() === '推荐' && el.children.length <= 2) {
          if (clickTarget(el)) return 'nav:recommend';
        }
      }
      return '';
    })()`, { awaitPromise: false, userGesture: true, timeoutMs: 4000 })
            .catch(() => '');
        if (clicked) {
            await sleep(1600);
            for (let i = 0; i < 5; i += 1) {
                const ready = await s
                    .evalJs(`(() => {
          const v = ${PICK_ACTIVE_VIDEO_JS};
          return Boolean(v && (v.readyState >= 2 || v.videoWidth > 0));
        })()`, { awaitPromise: false, timeoutMs: 3000 })
                    .catch(() => false);
                if (ready)
                    return true;
                await sleep(400);
            }
        }
        await s.send('Page.navigate', { url: DOUYIN_HOME_URL }).catch((cause) => fallbackChannel.publish('v5.douyin-cdp-services:notify:ensurePlayableVideoInPage.send', cause));
        await sleep(2200);
        return s
            .evalJs(`(() => {
      const v = ${PICK_ACTIVE_VIDEO_JS};
      return Boolean(v && (v.readyState >= 1 || v.videoWidth > 0 || v.currentSrc));
    })()`, { awaitPromise: false, timeoutMs: 3000 })
            .catch(() => false);
    }
    return { ensurePlayableVideoInPage };
}
