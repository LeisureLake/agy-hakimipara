import { fallbackChannel } from '../runtime-error-telemetry.js';
import { isAllowedDouyinPageUrl, normalizeDouyinVideoUrl, normalizeLiveRoomUrl, sleep, PICK_ACTIVE_VIDEO_JS, buildStoryboardCaptureExpr, buildSingleFrameCaptureExpr, buildLiteFrameCaptureExpr, buildAudioCaptureExpr, saveCapturedAudio, } from '../douyin/cdp-helpers-and-capture.js';
export function createNavigation(runtime, pages) {
    const { ensureConnectedPage, getPageState } = pages;
    async function navigateAndWait(targetUrl, waitMs = 2200) {
        if (!isAllowedDouyinPageUrl(targetUrl)) {
            throw new Error('安全拦截：专用浏览器仅允许访问 douyin.com 与 live.bilibili.com 域名');
        }
        const s = await ensureConnectedPage();
        await s.send('Page.navigate', { url: targetUrl });
        await sleep(waitMs);
        return getPageState();
    }
    async function openLiveRoom({ url } = {}) {
        const parsed = normalizeLiveRoomUrl(url);
        if (!parsed) {
            throw new Error('仅支持打开抖音直播（https://live.douyin.com/<房间号>）或 B 站直播（https://live.bilibili.com/<房间号>）链接');
        }
        const s = await ensureConnectedPage();
        await s.send('Page.navigate', { url: parsed.url });
        await sleep(2600);
        await s
            .evalJs(`(async () => {
      const active = ${PICK_ACTIVE_VIDEO_JS};
      if (!active) return { hasVideo: false };
      const tryPlayRace = (ms) => Promise.race([
        Promise.resolve().then(() => active.play()).then(() => 'ok').catch(() => 'err'),
        new Promise((r) => setTimeout(() => r('timeout'), ms)),
      ]);
      await tryPlayRace(1500);
      if (active.paused && !active.muted) {
        try { active.muted = true; } catch {}
        await tryPlayRace(800);
      }
      return { hasVideo: true, paused: Boolean(active.paused), muted: Boolean(active.muted) };
    })()`, { userGesture: true, timeoutMs: 5000 })
            .catch(() => null);
        const state = await getPageState();
        return {
            ok: true,
            readOnly: true,
            platform: parsed.platform,
            roomId: parsed.roomId,
            url: parsed.url,
            state,
        };
    }
    async function search(query) {
        const q = String(query ?? '')
            .trim()
            .slice(0, 120);
        if (!q)
            throw new Error('搜索关键词不能为空');
        const url = `https://www.douyin.com/search/${encodeURIComponent(q)}?type=video`;
        const s = await ensureConnectedPage();
        await s.send('Page.navigate', { url });
        await sleep(2800);
        const items = await s.evalJs(`(() => {
      const anchors = Array.from(document.querySelectorAll('a[href*="/video/"]'));
      const seen = new Set();
      const out = [];
      for (const a of anchors) {
        const m = /^https:\\/\\/(?:www\\.)?douyin\\.com\\/video\\/(\\d+)/i.exec(a.href || '');
        if (!m) continue;
        const cleanUrl = 'https://www.douyin.com/video/' + m[1];
        if (seen.has(cleanUrl)) continue;
        seen.add(cleanUrl);
        const card = a.closest('li, [class*="search"], [data-e2e*="scroll"]') || a.parentElement;
        const text = String((card && card.innerText) || a.innerText || '').replace(/\\s+/g, ' ').trim();
        out.push({
          index: out.length,
          videoId: m[1],
          url: cleanUrl,
          title: text.slice(0, 140) || ('抖音视频 ' + m[1]),
        });
        if (out.length >= 10) break;
      }
      return out;
    })()`);
        runtime.lastSearchResults = Array.isArray(items) ? items : [];
        const state = await getPageState().catch(() => ({ url }));
        return {
            ok: true,
            query: q,
            count: runtime.lastSearchResults.length,
            results: runtime.lastSearchResults,
            state,
        };
    }
    async function openVideo({ index, url } = {}) {
        let targetUrl = '';
        if (url !== undefined && String(url).trim()) {
            targetUrl = normalizeDouyinVideoUrl(url);
            if (!targetUrl) {
                throw new Error('仅支持打开 https://www.douyin.com/video/<数字ID> 公开作品链接');
            }
        }
        else if (index !== undefined && Number.isInteger(Number(index))) {
            const hit = runtime.lastSearchResults[Number(index)];
            if (!hit || !hit.url) {
                throw new Error(`搜索结果中不存在 index=${index}（当前缓存 ${runtime.lastSearchResults.length} 条，请先执行搜索）`);
            }
            targetUrl = hit.url;
        }
        else {
            throw new Error('请提供搜索结果 index 或公开视频 url');
        }
        return navigateAndWait(targetUrl);
    }
    return { openLiveRoom, search, openVideo };
}
export function createSwitching(pages, { ensurePlayableVideoInPage }) {
    const { ensureConnectedPage, getPageState } = pages;
    async function pressKey(key, code, keyCode) {
        const s = await ensureConnectedPage();
        await s
            .evalJs('window.focus(); document.body && document.body.click && (document.activeElement === document.body || true); true;')
            .catch((cause) => fallbackChannel.publish('v5.douyin-video:fallback:pressKey.evalJs', cause));
        await s.send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key,
            code,
            windowsVirtualKeyCode: keyCode,
            nativeVirtualKeyCode: keyCode,
        });
        await s.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key,
            code,
            windowsVirtualKeyCode: keyCode,
            nativeVirtualKeyCode: keyCode,
        });
        await sleep(1200);
        return getPageState();
    }
    async function switchVideoByDomOrKey(direction = 'next') {
        const isNext = direction !== 'prev';
        const sel = isNext
            ? '[data-e2e="video-switch-next-arrow"], .xgplayer-playswitch-next'
            : '[data-e2e="video-switch-prev-arrow"], .xgplayer-playswitch-prev';
        const s = await ensureConnectedPage();
        await ensurePlayableVideoInPage(s);
        const clicked = await s
            .evalJs(`(() => {
      const vh = window.innerHeight || 800;
      const els = Array.from(document.querySelectorAll(${JSON.stringify(sel)})).filter((el) => {
        if (String(el.className || '').includes('disabled')) return false;
        const r = el.getBoundingClientRect();
        return r.width > 5 && r.height > 5 && r.bottom > 0 && r.top < vh;
      });
      if (!els.length) return false;
      els[0].click();
      return true;
    })()`, { userGesture: true })
            .catch(() => false);
        if (clicked) {
            await sleep(1100);
            return getPageState();
        }
        return isNext ? pressKey('ArrowDown', 'ArrowDown', 40) : pressKey('ArrowUp', 'ArrowUp', 38);
    }
    async function nextVideo() {
        return switchVideoByDomOrKey('next');
    }
    async function previousVideo() {
        return switchVideoByDomOrKey('prev');
    }
    return { nextVideo, previousVideo };
}
export function createPlayer(runtime, pages, { ensurePlayableVideoInPage }) {
    const { ensureConnectedPage, getPageState } = pages;
    async function pause({ onlyIfConnected = false } = {}) {
        // 停止清理不能为暂停而拉起浏览器、打开标签或在读取状态时重连。
        const s = onlyIfConnected ? runtime.session : await ensureConnectedPage();
        if (onlyIfConnected && (!s || s.closed))
            return;
        const paused = await s.evalJs(`(() => {
      const videos = Array.from(document.querySelectorAll('video'));
      for (const video of videos) { try { video.pause(); } catch {} }
      return videos.length > 0 && videos.every(video => video.paused === true);
    })()`, { userGesture: true });
        if (onlyIfConnected)
            return { paused: paused === true };
        await sleep(120);
        return getPageState();
    }
    async function play() {
        const s = await ensureConnectedPage();
        await ensurePlayableVideoInPage(s);
        const playRes = await s.evalJs(`(async () => {
      const active = ${PICK_ACTIVE_VIDEO_JS};
      if (!active) return { hasVideo: false, paused: true };
      for (const v of document.querySelectorAll('video')) {
        if (v !== active && !v.paused) {
          try { v.pause(); } catch {}
        }
      }
      const tryPlayRace = (ms) => Promise.race([
        Promise.resolve().then(() => active.play()).then(() => 'ok').catch(() => 'err'),
        new Promise((r) => setTimeout(() => r('timeout'), ms)),
      ]);
      await tryPlayRace(1500);
      if (active.paused) {
        const host = active.closest('.xgplayer') || document;
        const selectors = [
          '.xgplayer-play[data-state="pause"]',
          '.xgplayer-start',
          'xg-start',
          'xg-play',
          '[data-e2e="feed-active-video"] .xgplayer-play',
        ];
        for (const sel of selectors) {
          const btn = host.querySelector(sel) || document.querySelector(sel);
          if (btn && typeof btn.click === 'function') {
            try { btn.click(); } catch {}
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 180));
      }
      if (active.paused && !active.muted) {
        try { active.muted = true; } catch {}
        await tryPlayRace(800);
      }
      return { hasVideo: true, paused: Boolean(active.paused), muted: Boolean(active.muted) };
    })()`, { userGesture: true, timeoutMs: 8000 });
        if (!playRes || playRes.paused !== false) {
            await s
                .send('Input.dispatchKeyEvent', {
                type: 'keyDown',
                key: ' ',
                code: 'Space',
                windowsVirtualKeyCode: 32,
                nativeVirtualKeyCode: 32,
            }, 3000)
                .catch((cause) => fallbackChannel.publish('v5.douyin-video:notify:play.send', cause));
            await s
                .send('Input.dispatchKeyEvent', {
                type: 'keyUp',
                key: ' ',
                code: 'Space',
                windowsVirtualKeyCode: 32,
                nativeVirtualKeyCode: 32,
            }, 3000)
                .catch((cause) => fallbackChannel.publish('v5.douyin-video:notify:play.send', cause));
        }
        await sleep(250);
        return getPageState();
    }
    async function setMuted(muted = true) {
        const s = await ensureConnectedPage();
        const flag = Boolean(muted);
        await s.evalJs(`(() => {
      document.querySelectorAll("video").forEach(v => { v.muted = ${flag ? 'true' : 'false'}; });
      return true;
    })()`, { userGesture: true });
        return getPageState();
    }
    return { pause, play, setMuted };
}
export function createPreview(runtime, { ensureConnectedPage, getPageStateForSession }) {
    async function capturePreviewFrame({ maxWidth = 560, lite = false, onlyIfConnected = false } = {}) {
        // 自动抓帧只用已有连接。不能因为上一次抓帧超时而在回读时重新启动浏览器。
        const s = onlyIfConnected ? runtime.session : await ensureConnectedPage();
        const disconnected = { ok: true, skipped: 'disconnected' };
        const lostSession = () => onlyIfConnected && (!s || s.closed || s !== runtime.session);
        if (lostSession())
            return disconnected;
        const readState = () => getPageStateForSession(onlyIfConnected ? s : null);
        if (lite) {
            let cap = null;
            try {
                cap = await s.evalJs(buildLiteFrameCaptureExpr(maxWidth ?? 440, 0.62), {
                    awaitPromise: false,
                    timeoutMs: 3000,
                });
            }
            catch (cause) {
                fallbackChannel.publish('douyin-cdp:fallback:capturePreviewFrame.evalJs', cause);
            }
            if (lostSession())
                return disconnected;
            if (cap?.ok && cap.base64) {
                return {
                    ok: true,
                    state: cap.state || null,
                    previewBase64: cap.base64,
                    mimeType: 'image/jpeg',
                    lite: true,
                    fallbackScreenshot: false,
                    capturedAt: Date.now(),
                };
            }
            let previewBase64 = '';
            let fallbackScreenshot = false;
            if (runtime.windowState !== 'minimized') {
                const shot = await s
                    .send('Page.captureScreenshot', { format: 'jpeg', quality: 60 }, 2500)
                    .catch(() => null);
                if (shot?.data) {
                    previewBase64 = String(shot.data);
                    fallbackScreenshot = true;
                }
            }
            if (lostSession())
                return disconnected;
            const fallbackState = cap?.state || (await readState().catch(() => null));
            if (lostSession())
                return disconnected;
            return {
                ok: true,
                state: fallbackState,
                previewBase64,
                mimeType: 'image/jpeg',
                lite: true,
                fallbackScreenshot,
                capturedAt: Date.now(),
            };
        }
        let state;
        try {
            state = await readState();
        }
        catch (err) {
            if (lostSession())
                return disconnected;
            throw err;
        }
        if (lostSession())
            return disconnected;
        let cap = null;
        try {
            cap = await s.evalJs(buildSingleFrameCaptureExpr(maxWidth), { timeoutMs: 5000 });
        }
        catch (cause) {
            fallbackChannel.publish('douyin-cdp:fallback:capturePreviewFrame.evalJs', cause);
        }
        if (lostSession())
            return disconnected;
        let previewBase64 = cap?.ok && cap.base64 ? cap.base64 : '';
        let fallbackScreenshot = false;
        if (!previewBase64 && runtime.windowState !== 'minimized') {
            const shot = await s
                .send('Page.captureScreenshot', { format: 'jpeg', quality: 66 }, 3000)
                .catch(() => null);
            if (shot?.data) {
                previewBase64 = String(shot.data);
                fallbackScreenshot = true;
            }
        }
        if (lostSession())
            return disconnected;
        return {
            ok: true,
            state,
            previewBase64,
            mimeType: 'image/jpeg',
            fallbackScreenshot,
            capturedAt: Date.now(),
        };
    }
    return capturePreviewFrame;
}
export function createCapture({ mediaCacheDir }, pages) {
    const { ensureConnectedPage, getPageState } = pages;
    async function observeVideo({ seconds = 3, frames = 6 } = {}) {
        const s = await ensureConnectedPage();
        const state = await getPageState();
        let cap = null;
        try {
            cap = await s.evalJs(buildStoryboardCaptureExpr(seconds, frames), { timeoutMs: 25000 });
        }
        catch (cause) {
            fallbackChannel.publish('douyin-cdp:fallback:observeVideo.evalJs', cause);
        }
        let storyboardBase64 = cap?.ok && cap.base64 ? cap.base64 : '';
        let frameCount = cap?.ok ? Number(cap.frameCount) || 1 : 0;
        let fallbackScreenshot = false;
        if (!storyboardBase64) {
            const shot = await s.send('Page.captureScreenshot', { format: 'jpeg', quality: 72 }, 15000);
            storyboardBase64 = String(shot?.data || '');
            frameCount = 1;
            fallbackScreenshot = true;
        }
        return {
            ok: true,
            state,
            storyboardBase64,
            mimeType: 'image/jpeg',
            frameCount,
            fallbackScreenshot,
        };
    }
    async function captureVideoAudio({ seconds = 8 } = {}) {
        const safeSec = Math.min(10, Math.max(1, Math.round(Number(seconds) || 8)));
        const s = await ensureConnectedPage();
        const state = await getPageState();
        if (state?.captchaDetected || state?.loginRequired) {
            return {
                ok: false,
                blocked: true,
                state,
                error: state.captchaDetected
                    ? '检测到抖音安全验证/滑块，已停止采集音轨，请先手动完成后重试'
                    : '检测到抖音登录提示，已停止采集音轨，请先手动扫码登录后重试',
            };
        }
        const cap = await s.evalJs(buildAudioCaptureExpr(safeSec), {
            timeoutMs: (safeSec + 12) * 1000,
        });
        if (!cap?.ok || !cap.base64) {
            return {
                ok: false,
                reason: cap?.reason || 'audio_capture_failed',
                state,
                error: `采集当前视频音轨失败：${cap?.reason || '当前页面未输出可录制音轨'}`,
            };
        }
        return saveCapturedAudio(mediaCacheDir, cap.base64, safeSec, state);
    }
    return { observeVideo, captureVideoAudio };
}
