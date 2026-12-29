import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { isAllowedDouyinPageUrl, DOUYIN_CHAT_POPUP_URL, isDouyinChatPageUrl, normalizeDouyinVideoUrl, normalizeLiveRoomUrl, extractDouyinSecUid, classifyDouyinConversationId, normalizeMentionInputs, parseMentionSegments, isAllowedBrowserBinaryPath } from './douyin/cdp-helpers-and-capture.js';
import { fallbackChannel, createBrowserRuntime, createBrowserTransport, createPages, createVideoPlayback, } from './v5/douyin-cdp-services.js';
import path from 'node:path';
import { DOUYIN_IM_SELECTORS, buildDouyinImDomHelpersJs } from './douyin-im-dom.js';
import { selectDouyinCdpTarget, detectSystemBrowserBinary, CdpSessionClient, DOUYIN_HOME_URL, sleep, PAGE_STATE_EXPR } from './douyin/cdp-helpers-and-capture.js';
import { createNavigation, createSwitching, createPlayer, createPreview, createCapture, } from './v5/douyin-video.js';
import { createComment, createContacts, createSender } from './v5/douyin-social.js';
import { createInbox } from './v5/douyin-inbox.js';
export { DOUYIN_IM_SELECTORS, buildDouyinImDomHelpersJs };
export { isAllowedDouyinPageUrl, DOUYIN_CHAT_POPUP_URL, isDouyinChatPageUrl, selectDouyinCdpTarget, normalizeDouyinVideoUrl, normalizeLiveRoomUrl, extractDouyinSecUid, classifyDouyinConversationId, normalizeMentionInputs, parseMentionSegments, isAllowedBrowserBinaryPath, detectSystemBrowserBinary, };
function createBrowserLifecycle(runtime) {
    function confirmDetachedBrowserSpawn(child) {
        return new Promise((resolve, reject) => {
            child.once('error', reject);
            child.once('spawn', () => {
                child.unref();
                resolve();
            });
        });
    }
    function killPidSafely(pid, { graceful = false } = {}) {
        const num = Number(pid) || 0;
        if (!num)
            return;
        try {
            if (process.platform === 'win32') {
                const killer = spawn('taskkill', ['/F', '/T', '/PID', String(num)], {
                    stdio: 'ignore',
                    windowsHide: true,
                });
                killer.on('error', () => { });
                killer.unref();
            }
            else {
                process.kill(num, graceful ? 'SIGTERM' : 'SIGKILL');
            }
        }
        catch (cause) {
            fallbackChannel.publish('douyin-cdp:cleanup:killPidSafely.unref', cause);
        }
    }
    const onBridgeExitCleanup = () => {
        if (runtime.launchedBySelf && runtime.launchedChildPid) {
            killPidSafely(runtime.launchedChildPid, { graceful: true });
            runtime.launchedChildPid = 0;
            runtime.launchedBySelf = false;
        }
    };
    process.once('exit', onBridgeExitCleanup);
    return { ...createBrowserTransport(runtime), killPidSafely, confirmDetachedBrowserSpawn };
}
function createReadiness(runtime, lifecycle) {
    const { getConfig, log, profileDir } = runtime;
    const { killPidSafely, confirmDetachedBrowserSpawn, probeCdpVersion, listTargets, getDebugPort, applyWindowState, openNewDouyinTab, } = lifecycle;
    let ensureReadyInFlight = null;
    async function ensureBrowserReady(opts = {}) {
        if (ensureReadyInFlight)
            return ensureReadyInFlight;
        ensureReadyInFlight = ensureBrowserReadyInner(opts);
        try {
            return await ensureReadyInFlight;
        }
        finally {
            ensureReadyInFlight = null;
        }
    }
    async function ensureBrowserReadyInner({ openHome = true, pauseOnOpen = true, mute = false, minimize = false, } = {}) {
        let ver = await probeCdpVersion(1000);
        if (!ver) {
            const cfg = getConfig() || {};
            const browserBin = detectSystemBrowserBinary(cfg.browserPath || '');
            if (!browserBin) {
                const msg = '未在本机找到 Microsoft Edge 或 Google Chrome，请在设置中指定浏览器可执行文件路径';
                runtime.lastError = msg;
                throw new Error(msg);
            }
            await fs.promises.mkdir(profileDir, { recursive: true });
            const port = getDebugPort();
            const args = [
                `--remote-debugging-port=${port}`,
                `--user-data-dir=${profileDir}`,
                '--no-first-run',
                '--no-default-browser-check',
                '--disable-features=msEdgeTranslateUI',
                '--disable-backgrounding-occluded-windows',
                '--disable-renderer-backgrounding',
                '--disable-background-timer-throttling',
                '--autoplay-policy=no-user-gesture-required',
            ];
            if (mute || cfg.muteOnLaunch)
                args.push('--mute-audio');
            if (openHome)
                args.push(DOUYIN_HOME_URL);
            const child = spawn(browserBin, args, {
                detached: true,
                stdio: 'ignore',
                windowsHide: false,
            });
            try {
                await confirmDetachedBrowserSpawn(child);
            }
            catch (spawnErr) {
                const msg = `专用浏览器进程拉起失败 (${path.basename(browserBin)}): ${spawnErr?.message ?? spawnErr}`;
                runtime.lastError = msg;
                runtime.launchedBySelf = false;
                runtime.launchedChildPid = 0;
                throw new Error(msg);
            }
            child.on('error', () => { });
            runtime.launchedBySelf = true;
            runtime.launchedChildPid = Number(child.pid) || 0;
            for (let i = 0; i < 30; i += 1) {
                await sleep(500);
                ver = await probeCdpVersion(800);
                if (ver)
                    break;
            }
            if (!ver) {
                const msg = `专用浏览器启动后端口 127.0.0.1:${port} 未就绪，请检查调试端口是否被占用`;
                runtime.lastError = msg;
                if (runtime.launchedChildPid) {
                    killPidSafely(runtime.launchedChildPid);
                    runtime.launchedChildPid = 0;
                }
                runtime.launchedBySelf = false;
                throw new Error(msg);
            }
            log(`[douyin-cdp] 已启动专用浏览器 (${path.basename(browserBin)}, port=${port})`);
        }
        let targets = await listTargets();
        let target = selectDouyinCdpTarget(targets, {
            role: 'media',
            preferredId: runtime.lastPageId,
            allowChatFallback: false,
        });
        if (!target) {
            target = await openNewDouyinTab(DOUYIN_HOME_URL);
            if (!target) {
                targets = await listTargets();
                target = selectDouyinCdpTarget(targets, {
                    role: 'media',
                    preferredId: runtime.lastPageId,
                    allowChatFallback: true,
                });
            }
        }
        if (!target || !target.webSocketDebuggerUrl) {
            throw new Error('专用浏览器未找到可用的抖音标签页（非 douyin.com 标签已被安全隔离）');
        }
        if (!runtime.session || runtime.session.wsUrl !== target.webSocketDebuggerUrl || runtime.session.closed) {
            if (runtime.session)
                runtime.session.close();
            runtime.session = new CdpSessionClient(target.webSocketDebuggerUrl);
            await runtime.session.connect();
            await runtime.session.send('Page.enable').catch((cause) => fallbackChannel.publish('douyin-cdp:notify:ensureBrowserReadyInner.send', cause));
            await runtime.session.send('Runtime.enable').catch((cause) => fallbackChannel.publish('douyin-cdp:notify:ensureBrowserReadyInner.send', cause));
        }
        runtime.lastPageId = target.id;
        runtime.lastError = '';
        if (openHome && (!target.url || target.url === 'about:blank')) {
            await runtime.session.send('Page.navigate', { url: DOUYIN_HOME_URL });
            await sleep(1800);
        }
        if (pauseOnOpen) {
            await runtime.session
                .evalJs('document.querySelectorAll("video").forEach(v => { try { v.pause(); } catch {} }); true;')
                .catch((cause) => fallbackChannel.publish('douyin-cdp:fallback:ensureBrowserReadyInner.evalJs', cause));
        }
        const cfgAfter = getConfig() || {};
        if (minimize === true || cfgAfter.silentMinimize === true) {
            await applyWindowState(runtime.session, target.id, 'minimized').catch((cause) => fallbackChannel.publish('douyin-cdp:fallback:ensureBrowserReadyInner.applyWindowState', cause));
        }
        return {
            ok: true,
            port: getDebugPort(),
            browser: ver.Browser || '',
            targetUrl: target.url || DOUYIN_HOME_URL,
            windowState: runtime.windowState,
        };
    }
    return ensureBrowserReady;
}
function createStatus(runtime, lifecycle) {
    const { profileDir, getConfig } = runtime;
    const { killPidSafely, probeCdpVersion, listTargets, getDebugPort, connectChatSessionToTarget } = lifecycle;
    async function getRuntimeStatus() {
        const ver = await probeCdpVersion(600);
        const connected = Boolean(ver);
        let state = null;
        if (connected) {
            try {
                const targets = await listTargets();
                const target = selectDouyinCdpTarget(targets, {
                    role: 'media',
                    preferredId: runtime.lastPageId,
                    allowChatFallback: false,
                });
                if (target && target.webSocketDebuggerUrl) {
                    if (!runtime.session ||
                        runtime.session.wsUrl !== target.webSocketDebuggerUrl ||
                        runtime.session.closed) {
                        if (runtime.session)
                            runtime.session.close();
                        runtime.session = new CdpSessionClient(target.webSocketDebuggerUrl);
                        await runtime.session.connect(3000);
                        runtime.lastPageId = target.id;
                    }
                    state = await runtime.session
                        .evalJs(PAGE_STATE_EXPR, { timeoutMs: 3000 })
                        .catch(() => null);
                }
                else {
                    const chatTarget = selectDouyinCdpTarget(targets, {
                        role: 'chat',
                        preferredId: runtime.lastChatPageId,
                    });
                    const cs = chatTarget ? await connectChatSessionToTarget(chatTarget) : null;
                    if (cs) {
                        state = await cs.evalJs(PAGE_STATE_EXPR, { timeoutMs: 3000 }).catch(() => null);
                    }
                }
            }
            catch (cause) {
                fallbackChannel.publish('douyin-cdp:cleanup:getRuntimeStatus.close', cause);
            }
        }
        else {
            if (runtime.session) {
                runtime.session.close();
                runtime.session = null;
            }
            if (runtime.chatSession) {
                runtime.chatSession.close();
                runtime.chatSession = null;
            }
            runtime.lastPageId = '';
            runtime.lastChatPageId = '';
        }
        const browserBin = detectSystemBrowserBinary(getConfig()?.browserPath || '');
        return {
            connected,
            launchedBySelf: runtime.launchedBySelf,
            debugPort: getDebugPort(),
            browserAvailable: Boolean(browserBin),
            browserName: browserBin ? path.basename(browserBin) : '',
            profileDir,
            windowState: runtime.windowState,
            lastError: runtime.lastError,
            state,
        };
    }
    async function closeBrowser() {
        try {
            const activeCloseSess = runtime.session && !runtime.session.closed
                ? runtime.session
                : runtime.chatSession && !runtime.chatSession.closed
                    ? runtime.chatSession
                    : null;
            if (activeCloseSess) {
                await activeCloseSess.send('Browser.close', {}, 3000).catch((cause) => fallbackChannel.publish('douyin-cdp:cleanup:closeBrowser.send', cause));
            }
            else {
                const ver = await probeCdpVersion(800);
                if (ver?.webSocketDebuggerUrl) {
                    const tmp = new CdpSessionClient(ver.webSocketDebuggerUrl);
                    await tmp.connect(3000);
                    await tmp.send('Browser.close', {}, 3000).catch((cause) => fallbackChannel.publish('douyin-cdp:cleanup:closeBrowser.send', cause));
                    tmp.close();
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('douyin-cdp:notify:closeBrowser.send', cause);
        }
        if (runtime.session) {
            runtime.session.close();
            runtime.session = null;
        }
        if (runtime.chatSession) {
            runtime.chatSession.close();
            runtime.chatSession = null;
        }
        runtime.lastPageId = '';
        runtime.lastChatPageId = '';
        if (runtime.launchedChildPid) {
            killPidSafely(runtime.launchedChildPid);
            runtime.launchedChildPid = 0;
        }
        runtime.launchedBySelf = false;
        runtime.windowState = 'normal';
        return { ok: true };
    }
    return { getRuntimeStatus, closeBrowser };
}
/**
 * 原生 CDP 专用浏览器抖音控制器 (src/douyin-cdp.js)
 *
 * 零外部 Playwright/Puppeteer 依赖：直接通过 Node 22+ 原生 `fetch` + `WebSocket`
 * 连接在独立资料目录与回环调试端口启动的本机 Edge/Chrome 实例，提供：
 * - 专用浏览器拉起/复连/关闭（与日常浏览器资料完全物理隔离）
 * - 域名严格限制在 douyin.com（含登录/验证检测：检测到即暂停交还用户，绝不自动绕过）
 * - 搜索、打开作品链接、上/下一条、播放/暂停、静音切换
 * - 6 格视频抽帧故事板拼接（跨域受限时自动回退 CDP 页面截图）与可见弹幕读取
 * - 视频原声音轨录制落盘（供 Gemini 原生收听）与 CDP 原生窗口最小化/还原
 * - 受控站内社交操作（严格由上层白名单与每日账本护栏门控，遇验证/歧义立即中止）
 */
export function createDouyinCdpController(options = {}) {
    const runtime = createBrowserRuntime(options);
    const lifecycle = createBrowserLifecycle(runtime);
    const pages = createPages(runtime, lifecycle, createReadiness(runtime, lifecycle));
    const { ensureBrowserReady, setWindowState, getPageState } = pages;
    const { getRuntimeStatus, closeBrowser } = createStatus(runtime, lifecycle);
    const playback = createVideoPlayback();
    const { openLiveRoom, search, openVideo } = createNavigation(runtime, pages);
    const { nextVideo, previousVideo } = createSwitching(pages, playback);
    const { pause, play, setMuted } = createPlayer(runtime, pages, playback);
    const capturePreviewFrame = createPreview(runtime, pages);
    const { observeVideo, captureVideoAudio } = createCapture(runtime, pages);
    const { listChatContacts, forwardCurrentVideo } = createContacts(pages);
    const sendDirectMessage = createSender(pages);
    const readUnreadDirectMessages = createInbox(runtime, pages);
    const postVideoComment = createComment(pages);
    let pageLockTail = Promise.resolve();
    // Serialize complete page operations and keep the queue usable after a failed operation.
    function withPageLock(fn) {
        return (...args) => {
            const run = pageLockTail.then(() => fn(...args));
            pageLockTail = run.catch((cause) => fallbackChannel.publish('douyin-cdp:fallback:withPageLock', cause));
            return run;
        };
    }
    return {
        ensureBrowserReady,
        setWindowState,
        getRuntimeStatus,
        getPageState: withPageLock(getPageState),
        search: withPageLock(search),
        openVideo: withPageLock(openVideo),
        openLiveRoom: withPageLock(openLiveRoom),
        nextVideo: withPageLock(nextVideo),
        previousVideo: withPageLock(previousVideo),
        pause: withPageLock(pause),
        play: withPageLock(play),
        setMuted: withPageLock(setMuted),
        capturePreviewFrame: withPageLock(capturePreviewFrame),
        observeVideo: withPageLock(observeVideo),
        captureVideoAudio: withPageLock(captureVideoAudio),
        listChatContacts: withPageLock(listChatContacts),
        forwardCurrentVideo: withPageLock(forwardCurrentVideo),
        sendDirectMessage: withPageLock(sendDirectMessage),
        readUnreadDirectMessages: withPageLock(readUnreadDirectMessages),
        postVideoComment: withPageLock(postVideoComment),
        closeBrowser,
    };
}
