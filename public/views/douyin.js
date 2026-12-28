function douyinField(id) {
    return document.getElementById(id);
}
// ── 刷抖音（专用 Edge/Chrome CDP + 实时监视画面 + 故事板/听对白 + 静默最小化 + 站内受控社交） ──
var dyFormLoaded = Boolean(globalThis.dyFormLoaded);
var dyConfigSaveEpoch = globalThis.dyConfigSaveEpoch || 0;
var dyLastConnected = Boolean(globalThis.dyLastConnected);
var dyLastPaused = globalThis.dyLastPaused !== undefined ? globalThis.dyLastPaused : true;
var dyPlaybackStale = false;
var dyLastMuted = Boolean(globalThis.dyLastMuted);
var dyHasPreviewFrame = Boolean(globalThis.dyHasPreviewFrame);
var dyFrameBusy = Boolean(globalThis.dyFrameBusy);
var dyActionBusy = Boolean(globalThis.dyActionBusy);
var dyCenterFlashTimer = globalThis.dyCenterFlashTimer || null;
// 启停回执只属于发起它的操作。实时画面还会被手动操作或更新的播放状态取代。
var dyWatchEpoch = globalThis.dyWatchEpoch || 0;
var dyFrameEpoch = globalThis.dyFrameEpoch || 0;
var dyWatchRunning = Boolean(globalThis.dyWatchRunning);
var dyPendingFirstFrame = null;
var dyServerWatchEpoch = -1;
function beginDouyinWatchAction() {
    dyServerWatchEpoch = -1;
    ++dyFrameEpoch;
    return ++dyWatchEpoch;
}
function formatDouyinSec(sec) {
    const n = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(n / 60);
    const s = n % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
function nowTimeStr() {
    return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}
function renderDouyinNavBadge(data) {
    const badge = douyinField('navDouyinBadge');
    if (!badge)
        return;
    if (data?.watch?.running === null) {
        badge.textContent = '待确认';
    }
    else if (data?.watch?.running) {
        badge.textContent = '刷片中';
    }
    else if (data?.runtime?.connected) {
        const playing = data?.runtime?.state?.hasVideo && data?.runtime?.state?.paused === false;
        if (playing)
            badge.textContent = '播放中';
        else
            badge.textContent = data?.runtime?.windowState === 'minimized' ? '后台待命' : '已就绪';
    }
    else {
        badge.textContent = '空闲';
    }
}
function renderDouyinAudioResult(audio) {
    const box = douyinField('dyAudioResultBox');
    if (!box)
        return;
    if (!audio || !audio.filePath) {
        box.hidden = true;
        return;
    }
    const kb = Math.max(1, Math.round((Number(audio.bytes) || 0) / 1024));
    box.innerHTML = [
        `<div><b>🔊 最近录制音轨：</b>${esc(audio.durationSec || 8)} 秒 (${esc(kb)} KB) · <code>${esc(audio.filePath)}</code></div>`,
        '<div class="meta">对话中的 Gemini 可直接通过 <code>read_file</code> 原生收听此音轨的人物对白、语调与背景音。</div>',
    ].join('');
    box.hidden = false;
}
function douyinStopText(watch) {
    const result = watch.pauseStatus === 'confirmed'
        ? '停止时视频已暂停'
        : watch.pauseStatus === 'not_requested'
            ? '未请求暂停'
            : '视频暂停未确认';
    return '自主观看已停止 · ' + result;
}
function douyinStatusStamp() {
    return { action: dyWatchEpoch, frame: dyFrameEpoch, watch: dyServerWatchEpoch };
}
function renderDouyinStatus(data, { fillForm = false, since } = {}) {
    const cfg = data?.config || {};
    const rt = data?.runtime || {};
    const watch = data?.watch || {};
    if (since && since.action !== dyWatchEpoch)
        return;
    // 有其他采样先返回时，旧的完整刷新不能倒退轮次。独立刷新仍可在桥接重启后重新校准。
    const newerSample = since && (since.frame !== dyFrameEpoch || since.watch !== dyServerWatchEpoch);
    if (newerSample && (!Number.isSafeInteger(watch.epoch) || watch.epoch < dyServerWatchEpoch))
        return;
    if (Number.isSafeInteger(watch.epoch)) {
        if (watch.epoch < dyServerWatchEpoch)
            ++dyWatchEpoch;
        dyServerWatchEpoch = watch.epoch;
    }
    renderDouyinNavBadge(data);
    const st = rt.state || null;
    const ledger = watch.ledger || {};
    dyLastWindowState = rt.windowState || 'normal';
    updateDouyinRemoteButtonStates(rt, st);
    renderDouyinConnection(rt);
    const metaEl = douyinField('dyBrowserMeta');
    if (metaEl) {
        const avail = rt.browserAvailable
            ? `本机可用浏览器：${rt.browserName}`
            : '未自动探测到 Edge/Chrome，请在下方手动指定路径';
        const errPart = rt.lastError ? ` · 上次提示：${rt.lastError}` : '';
        metaEl.textContent = `${avail} · 独立资料目录已启用${errPart}`;
    }
    renderDouyinWatchBadge(watch);
    const winBadge = douyinField('dyWindowBadge');
    if (winBadge) {
        winBadge.textContent = watch.withinBeijingWindow
            ? `当前在允许时段内 (${cfg.allowedStartHour ?? 8}:00~${cfg.allowedEndHour ?? 23}:59)`
            : `当前不在允许时段内 (${cfg.allowedStartHour ?? 8}:00~${cfg.allowedEndHour ?? 23}:59)`;
        winBadge.className = watch.withinBeijingWindow ? 'pill g' : 'pill y';
    }
    if (typeof renderDouyinSocialStatus === "function")
        renderDouyinSocialStatus(watch, cfg, ledger);
    renderDouyinPlayback(st, watch, rt);
    if (fillForm || !dyFormLoaded)
        fillDouyinConfigForm(cfg);
}
function renderDouyinPlayback(st, watch, rt) {
    const vidEl = douyinField('dyCurrentVideoInfo');
    if (vidEl) {
        if (st && (st.url || st.title)) {
            const parts = buildDouyinMediaInfoParts(st);
            if (watch.lastDecision?.comment) {
                parts.push(`<div><b>猫猫点评：</b>${esc(watch.lastDecision.comment)}</div>`);
            }
            vidEl.innerHTML = parts.join('');
        }
        else {
            vidEl.textContent = watch.stopReason
                ? `当前未连接视频页（上次停止原因：${watch.stopReason}）`
                : '尚未连接到抖音页面。点击「打开专用抖音浏览器」即可读取实时标题、作者与可见弹幕。';
        }
    }
    const sbWrap = douyinField('dyStoryboardWrap');
    const sbImg = douyinField('dyStoryboardImg');
    const sbCap = douyinField('dyStoryboardCaption');
    if (sbWrap && sbImg) {
        const b64 = watch.lastStoryboardBase64;
        if (b64) {
            sbImg.src = `data:image/jpeg;base64,${b64}`;
            if (sbCap)
                sbCap.textContent = `6 格故事板快照 · 步骤 #${watch.stepsDone || 0}`;
            sbWrap.hidden = false;
        }
        else {
            sbWrap.hidden = true;
        }
    }
    renderDouyinAudioResult(watch.lastAudio);
    // 若已连接页面且尚未拉过首帧实时画面，自动静默拉取一帧显示在监视屏中
    if (rt.connected && st?.hasVideo && !dyHasPreviewFrame) {
        if (dyFrameBusy)
            dyPendingFirstFrame = dyFrameEpoch;
        else
            void pullDouyinLiveFrame({ silent: true });
    }
    if (typeof renderDouyinHistory === "function")
        renderDouyinHistory(watch);
}
async function pullDouyinLiveFrame({ silent = true, lite = false } = {}) {
    if (dyFrameBusy)
        return;
    const epoch = dyFrameEpoch;
    dyFrameBusy = true;
    const btn = douyinField('dySnapFrameBtn');
    if (!silent && btn) {
        btn.disabled = true;
        btn.textContent = '⏳ 抓帧中…';
    }
    try {
        const r = await api('/api/douyin/action', 'POST', {
            action: 'frame',
            lite,
            onlyIfConnected: silent,
            maxWidth: lite ? 440 : 560,
        });
        if (epoch !== dyFrameEpoch)
            return;
        if (r?.ok && r.result) {
            if (Number.isSafeInteger(r.watch?.epoch) && r.watch.epoch < dyServerWatchEpoch)
                return;
            applyDouyinWatchState(r.watch);
            if (r.result.skipped === 'disconnected') {
                updateDouyinRemoteButtonStates({ connected: false }, null);
                renderDouyinConnection({ connected: false });
                renderDouyinNavBadge({ watch: { running: dyWatchRunning } });
                const current = douyinField('dyCurrentVideoInfo');
                if (current)
                    current.textContent = '播放页未连接';
                return;
            }
            if (r.result.previewBase64) {
                renderDouyinPreviewFrame(r.result.previewBase64, r.result.mimeType, { flash: !lite });
            }
            if (r.result.state) {
                applyDouyinLiveStateOnly(r.result.state);
            }
            if (!silent) {
                setDouyinFeedback('ok', `✅ ${nowTimeStr()} 已刷新当前实时画面`);
                showConsoleToast('📺 已刷新插件内实时预览画面');
            }
        }
        else if (!silent) {
            setDouyinFeedback('err', `❌ ${nowTimeStr()} 刷新画面失败：${r?.error || '未连接浏览器'}`);
            showConsoleToast('❌ ' + (r?.error || '刷新画面失败'));
        }
    }
    catch (err) {
        if (!silent) {
            setDouyinFeedback('err', `❌ ${nowTimeStr()} 刷新画面异常：${err?.message ?? err}`);
        }
    }
    finally {
        dyFrameBusy = false;
        if (!silent && btn) {
            btn.disabled = false;
            btn.textContent = '🔄 刷新画面';
        }
        // 合并忙碌期间的首帧请求。只为仍有效的页面补拉一次，启停或断线后作废。
        const retry = dyPendingFirstFrame === dyFrameEpoch;
        dyPendingFirstFrame = null;
        if (retry && dyLastConnected && !dyHasPreviewFrame)
            void pullDouyinLiveFrame({ silent: true });
    }
}
async function refreshDouyinAdmin({ fillForm = false } = {}) {
    const since = douyinStatusStamp();
    try {
        const r = await api('/api/douyin/status');
        if (r?.ok)
            renderDouyinStatus(r, { fillForm, since });
    }
    catch {
        globalThis.noteFallback?.('douyin:fallback:refreshDouyinAdmin.api');
    }
}
var DOUYIN_ACTION_LABELS = {
    play: '▶ 播放视频',
    pause: '⏸ 暂停视频',
    previous: '⏮ 切换上一条',
    next: '⏭ 切换下一条',
    mute: '🔇 设为静音',
    unmute: '🔊 取消静音',
    observe: '📸 抓取 6 格故事板（采样 3 秒）',
    listen: '🔊 录制 8 秒视频原声对白',
    minimize: '🔽 静默最小化窗口',
    restore: '🔼 还原浏览器窗口',
    search: '🔎 搜索抖音视频',
    open_video: '🎬 打开指定视频',
    open_live: '📡 只读进入直播间',
    contacts: '📋 读取可见私信联系人',
    forward: '📤 转发当前视频',
    spark: '✨ 发送续火花问候',
    comment: '💬 发表公开评论',
    reply_dm: '💬 发送抖音私信回复',
    poll_chat: '🔎 巡检白名单未读私信',
    clear_pause: '🔓 解除外发熔断暂停',
};
async function runDouyinAction(action, extra = {}, triggerBtn = null) {
    if (dyActionBusy && ['play', 'pause', 'next', 'previous', 'observe', 'listen'].includes(action)) {
        return null;
    }
    dyActionBusy = true;
    ++dyFrameEpoch;
    const label = DOUYIN_ACTION_LABELS[action] || action;
    const prevBtnText = triggerBtn ? triggerBtn.textContent : '';
    if (triggerBtn) {
        triggerBtn.disabled = true;
        triggerBtn.textContent = `⏳ ${label.replace(/^[^\s]+\s*/, '')}…`;
    }
    setDouyinFeedback('pending', `⏳ ${nowTimeStr()} 正在执行「${label}」…`);
    try {
        const r = await api('/api/douyin/action', 'POST', { action, ...extra });
        if (r && r.ok) {
            const res = r.result || {};
            if (res.previewBase64) {
                renderDouyinPreviewFrame(res.previewBase64, res.mimeType);
            }
            const shortTitle = String(res.title || res.state?.title || '')
                .trim()
                .slice(0, 28);
            const titleSuffix = shortTitle ? ` · 《${shortTitle}》` : '';
            const timeSuffix = res.duration || res.state?.duration
                ? ` (${formatDouyinSec(res.currentTime ?? res.state?.currentTime)} / ${formatDouyinSec(res.duration ?? res.state?.duration)})`
                : '';
            if (action === 'play') {
                const actuallyPlaying = res.paused === false;
                flashMonitorCenterIcon('▶');
                const msg = actuallyPlaying
                    ? `🟢 ${nowTimeStr()} 已开始播放${titleSuffix}${timeSuffix}`
                    : `⚠️ ${nowTimeStr()} 已发送播放指令，但页面仍处于暂停态（请检查是否有弹窗拦截）`;
                setDouyinFeedback(actuallyPlaying ? 'ok' : 'warn', msg);
                showConsoleToast(actuallyPlaying ? `▶ 开始播放${titleSuffix}` : '⚠️ 页面视频仍处于暂停态，请检查浏览器弹窗');
                if (actuallyPlaying) {
                    dyLastConnected = true;
                    dyLastPaused = false;
                    setTimeout(() => {
                        kickDouyinLiveSync();
                    }, 80);
                }
            }
            else if (action === 'pause') {
                flashMonitorCenterIcon('⏸');
                setDouyinFeedback('warn', `🟡 ${nowTimeStr()} 已暂停播放${titleSuffix}${timeSuffix}`);
                showConsoleToast(`⏸ 已暂停播放${timeSuffix}`);
            }
            else {
                showDouyinActionResult(action, label, res, titleSuffix, timeSuffix);
            }
            await refreshDouyinAdmin({ fillForm: false });
            return r;
        }
        const errMsg = r?.error || '未知错误（请先点击“打开专用抖音浏览器”）';
        setDouyinFeedback('err', `❌ ${nowTimeStr()} 「${label}」失败：${errMsg}`);
        showConsoleToast('❌ 操作失败：' + errMsg);
        await refreshDouyinAdmin({ fillForm: false });
        return null;
    }
    catch (err) {
        const errMsg = err?.message ?? String(err);
        setDouyinFeedback('err', `❌ ${nowTimeStr()} 「${label}」异常：${errMsg}`);
        showConsoleToast('❌ ' + errMsg);
        await refreshDouyinAdmin({ fillForm: false }).catch(error => { if (error?.name !== 'AbortError')
            globalThis.noteFallback?.('douyin:refresh:adminAfterFailure'); });
        return null;
    }
    finally {
        dyActionBusy = false;
        if (triggerBtn) {
            triggerBtn.disabled = false;
            triggerBtn.textContent = prevBtnText;
        }
    }
}
function setDouyinFeedback(tone, text) {
    const bar = douyinField('dyActionFeedback');
    if (!bar)
        return;
    bar.textContent = text;
    if (tone === 'pending' || tone === 'ok' || tone === 'warn' || tone === 'err') {
        bar.dataset.tone = tone;
    }
    else {
        delete bar.dataset.tone;
    }
}
function flashMonitorCenterIcon(symbol) {
    const wrap = douyinField('dyLiveCenterFlash');
    const icon = douyinField('dyLiveCenterIcon');
    if (!wrap || !icon)
        return;
    icon.textContent = symbol;
    wrap.style.opacity = '1';
    clearTimeout(dyCenterFlashTimer ?? undefined);
    dyCenterFlashTimer = setTimeout(() => {
        wrap.style.opacity = '0';
    }, 520);
}
function renderDouyinPreviewFrame(base64, mimeType = 'image/jpeg', { flash = true } = {}) {
    if (!base64)
        return;
    const img = douyinField('dyLiveFrameImg');
    const ph = douyinField('dyLivePlaceholder');
    const tsEl = douyinField('dyLiveFrameTime');
    const monitor = douyinField('dyLiveMonitor');
    if (img) {
        img.src = `data:${mimeType || 'image/jpeg'};base64,${base64}`;
        img.hidden = false;
    }
    if (ph)
        ph.hidden = true;
    if (tsEl) {
        tsEl.textContent = `画面 ${nowTimeStr()}`;
        tsEl.hidden = false;
    }
    if (monitor && flash) {
        monitor.style.borderColor = 'rgba(16,185,129,0.65)';
        monitor.style.boxShadow = '0 0 0 2px rgba(16,185,129,0.18)';
        setTimeout(() => {
            monitor.style.borderColor = 'rgba(148,163,184,0.24)';
            monitor.style.boxShadow = 'none';
        }, 320);
    }
    dyHasPreviewFrame = true;
}
function updateDouyinRemoteButtonStates(rt, st, { stale = false } = {}) {
    ++dyFrameEpoch;
    const connected = Boolean(rt?.connected);
    const hasVid = !!st?.hasVideo;
    if (connected && dyPlaybackStale && (!hasVid || typeof st.paused !== 'boolean'))
        return;
    // 保留原有的自动预览节奏，但上次采样不能用来决定下一次点按的方向。
    const paused = stale ? dyLastPaused : st?.paused !== false;
    const muted = stale ? dyLastMuted : Boolean(st?.muted);
    dyPlaybackStale = stale;
    dyLastConnected = connected;
    dyLastPaused = paused;
    dyLastMuted = muted;
    if (typeof renderDouyinButtons === "function")
        renderDouyinButtons(rt, connected, hasVid, paused, muted);
    const monitor = douyinField('dyLiveMonitor');
    if (monitor)
        monitor.title = stale ? '请先刷新画面，或使用播放、暂停按钮' : '点击画面可快捷切换 播放 / 暂停';
    const pill = douyinField('dyLiveOverlayPill');
    if (pill) {
        if (!connected) {
            pill.textContent = '播放页未连接';
            pill.dataset.tone = 'muted';
        }
        else if (stale) {
            pill.textContent = '上次采样 · ' + pill.textContent + ' · 当前状态未知';
            pill.dataset.tone = 'muted';
        }
        else if (st?.isLive) {
            const livePlatformLabel = st.livePlatform === 'bilibili' ? 'B站直播' : '抖音直播';
            pill.textContent = `LIVE · ${livePlatformLabel} · ${paused ? '已暂停' : '直播中'}${muted ? ' · 静音' : ''}`;
            pill.dataset.tone = paused ? 'amber' : 'red';
        }
        else if (!hasVid) {
            pill.textContent = '页面已连接（等待视频）';
            pill.dataset.tone = 'blue';
        }
        else if (!paused) {
            pill.textContent = `播放中${muted ? ' · 静音' : ''} · ${formatDouyinSec(st.currentTime)} / ${formatDouyinSec(st.duration)}`;
            pill.dataset.tone = 'emerald';
        }
        else {
            pill.textContent = `已暂停${muted ? ' · 静音' : ''} · ${formatDouyinSec(st.currentTime)} / ${formatDouyinSec(st.duration)}`;
            pill.dataset.tone = 'amber';
        }
    }
    const progWrap = douyinField('dyProgressWrap');
    const progFill = douyinField('dyProgressFill');
    const curEl = douyinField('dyTimeCurrent');
    const durEl = douyinField('dyTimeDuration');
    if (progWrap) {
        if (connected && hasVid && !st?.isLive) {
            progWrap.hidden = false;
            const cur = Number(st.currentTime) || 0;
            const dur = Number(st.duration) || 0;
            const pct = dur > 0 ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;
            if (progFill)
                progFill.style.width = `${pct.toFixed(1)}%`;
            if (curEl)
                curEl.textContent = formatDouyinSec(cur);
            if (durEl)
                durEl.textContent = formatDouyinSec(dur);
        }
        else {
            progWrap.hidden = true;
        }
    }
    if (!connected) {
        dyHasPreviewFrame = false;
        const img = douyinField('dyLiveFrameImg');
        const ph = douyinField('dyLivePlaceholder');
        const tsEl = douyinField('dyLiveFrameTime');
        if (img)
            img.hidden = true;
        if (ph)
            ph.hidden = false;
        if (tsEl)
            tsEl.hidden = true;
    }
}
function buildDouyinMediaInfoParts(st) {
    const parts = [];
    if (st.isLive) {
        const platName = st.livePlatform === 'bilibili' ? 'B站直播' : '抖音直播';
        const roomPart = st.liveRoomId ? ` · 房间 #${esc(st.liveRoomId)}` : '';
        const liveStatus = st.liveEnded
            ? '<span class="apple-fg-muted" style="font-weight:600">⏹ 暂未开播/已下播</span>'
            : st.paused
                ? '<span class="apple-fg-amber" style="font-weight:600">⏸ 已暂停</span>'
                : '<span class="apple-fg-red" style="font-weight:600">🔴 直播中</span>';
        parts.push(`<div><span class="pill apple-badge-red">🔴 ${platName}</span> <span class="pill apple-badge-emerald">🛡️ 只读</span>${roomPart}</div>`);
        parts.push(`<div><b>标题：</b>${esc(st.title || st.pageTitle || '未知直播间')}</div>`);
        parts.push(`<div><b>主播：</b>${esc(st.author || '未知主播')} · <b>状态：</b>${liveStatus}${st.muted ? '（静音）' : ''}</div>`);
    }
    else {
        parts.push(`<div><b>标题：</b>${esc(st.title || st.pageTitle || '未知标题')}</div>`);
        parts.push(`<div><b>作者：</b>${esc(st.author || '未知')} · <b>播放：</b>${st.paused ? '<span class="apple-fg-amber" style="font-weight:600">⏸ 已暂停</span>' : '<span class="apple-fg-emerald" style="font-weight:600">▶ 播放中</span>'}${st.muted ? '（静音）' : ''} · ${formatDouyinSec(st.currentTime)} / ${formatDouyinSec(st.duration)}</div>`);
    }
    if (st.canonicalUrl)
        parts.push(`<div><b>链接：</b>${esc(st.canonicalUrl)}</div>`);
    if (Array.isArray(st.danmaku) && st.danmaku.length) {
        const danmakuLabel = st.isLive ? '最新公屏弹幕' : '可见弹幕';
        parts.push(`<div><b>${danmakuLabel}：</b>${esc(st.danmaku.slice(0, st.isLive ? 8 : 6).join(' / '))}</div>`);
    }
    if (st.captchaDetected)
        parts.push('<div class="apple-fg-amber">⚠️ 检测到安全验证弹窗，请在专用浏览器手动完成后继续</div>');
    if (st.loginRequired)
        parts.push('<div class="apple-fg-amber">⚠️ 检测到登录提示，请在专用浏览器手动扫码登录</div>');
    return parts;
}
function applyDouyinLiveStateOnly(st) {
    if (!st || typeof st !== 'object')
        return;
    const runtime = { connected: true, windowState: dyLastWindowState, state: st };
    if (!dyLastConnected)
        renderDouyinConnection(runtime);
    updateDouyinRemoteButtonStates(runtime, st);
    renderDouyinNavBadge({ runtime, watch: { running: dyWatchRunning } });
    const vidEl = douyinField('dyCurrentVideoInfo');
    if (vidEl && (st.url || st.title)) {
        vidEl.innerHTML = buildDouyinMediaInfoParts(st).join('');
    }
}
var dyLastWindowState = globalThis.dyLastWindowState || 'normal';
function renderDouyinWatchBadge(watch) {
    dyWatchRunning = Boolean(watch.running);
    const badge = douyinField('dyWatchBadge');
    if (!badge)
        return;
    if (watch.running) {
        const min = Math.floor((watch.remainSec || 0) / 60);
        const sec = (watch.remainSec || 0) % 60;
        badge.textContent = `自主观看中 · 剩余 ${min}分${String(sec).padStart(2, '0')}秒`;
        badge.className = 'pill g';
    }
    else {
        badge.textContent = watch.stopReason ? '上次操作 · ' + douyinStopText(watch) : '空闲';
        badge.className = watch.stopReason ? 'pill y' : 'pill';
    }
}
function renderDouyinConnection(rt) {
    const browserSec = douyinField('section-douyin-browser');
    if (browserSec)
        browserSec.classList.toggle('is-connected-compact', Boolean(rt.connected));
    const connBadge = douyinField('dyConnBadge');
    if (connBadge) {
        if (rt.connected) {
            const winText = rt.windowState === 'minimized' ? ' · 已最小化' : '';
            connBadge.textContent = rt.debugPort
                ? `已连接 (${rt.browserName || 'Edge/Chrome'} :${rt.debugPort}${winText})`
                : '已连接' + winText;
            connBadge.className = 'pill g';
        }
        else {
            connBadge.textContent = '未连接';
            connBadge.className = 'pill';
        }
    }
}
// 帧和停止后的核对可能乱序到达。只比较本次操作以来的服务端轮次。
function applyDouyinWatchState(watch, receipt) {
    if (typeof watch?.running !== 'boolean' ||
        !Number.isSafeInteger(watch.epoch) ||
        watch.epoch < dyServerWatchEpoch ||
        watch.epoch < 0 ||
        !Number.isFinite(watch.remainSec) ||
        watch.remainSec < 0)
        return;
    dyServerWatchEpoch = watch.epoch;
    renderDouyinWatchBadge(!watch.running && receipt ? receipt : watch);
    renderDouyinNavBadge({
        watch,
        runtime: {
            connected: dyLastConnected,
            windowState: dyLastWindowState,
            state: { hasVideo: !dyPlaybackStale && !dyLastPaused, paused: dyLastPaused },
        },
    });
}
function fillDouyinConfigForm(cfg) {
    dyFormLoaded = true;
    const setChk = (id, v) => {
        const el = douyinField(id);
        if (el)
            el.checked = Boolean(v);
    };
    const setVal = (id, v) => {
        const el = douyinField(id);
        if (el && v !== undefined)
            el.value = String(v);
    };
    setChk('dyEnabled', cfg.enabled !== false);
    setChk('dyMuteOnLaunch', cfg.muteOnLaunch !== false);
    setChk('dySilentMinimize', cfg.silentMinimize === true);
    setChk('dyAudioEnabled', cfg.audioEnabled !== false);
    setChk('dySyncSharedMem', cfg.syncToSharedMemory !== false);
    setVal('dyAllowedStartHour', cfg.allowedStartHour ?? 8);
    setVal('dyAllowedEndHour', cfg.allowedEndHour ?? 23);
    setVal('dySessionMinutes', cfg.sessionMinutes ?? 10);
    setVal('dyStepIntervalSec', cfg.stepIntervalSec ?? 18);
    setVal('dyDebugPort', cfg.debugPort ?? 9322);
    setVal('dyBrowserPath', cfg.browserPath || '');
    setVal('dyAllowedFriends', Array.isArray(cfg.allowedFriends) ? cfg.allowedFriends.join(', ') : '');
    setVal('dyOwnerSecUid', cfg.ownerSecUid || '');
    setChk('dyGroupAtOnly', cfg.groupAtOnly !== false);
    setChk('dyAutoWatchSharedVideo', cfg.autoWatchSharedVideo !== false);
    setChk('dyAllowForwardVideo', cfg.allowForwardVideo === true);
    setVal('dyDailyForwardLimit', cfg.dailyForwardLimit ?? 3);
    setChk('dyAllowSparkGreeting', cfg.allowSparkGreeting === true);
    setVal('dyDailySparkLimit', cfg.dailySparkLimit ?? 2);
    setChk('dyAllowAutoReply', cfg.allowAutoReply === true);
    setVal('dyDailyReplyLimit', cfg.dailyReplyLimit ?? 20);
    setVal('dyReplyPollIntervalSec', cfg.replyPollIntervalSec ?? 25);
    setChk('dyAllowPublicComment', cfg.allowPublicComment === true);
    setVal('dyDailyCommentLimit', cfg.dailyCommentLimit ?? 5);
}
async function saveDouyinConfig(triggerBtn) {
    const saveEpoch = ++dyConfigSaveEpoch;
    if (triggerBtn)
        triggerBtn.disabled = true;
    const msgEl = douyinField('dyConfigMsg');
    try {
        const body = {
            enabled: Boolean(douyinField('dyEnabled')?.checked),
            muteOnLaunch: Boolean(douyinField('dyMuteOnLaunch')?.checked),
            silentMinimize: Boolean(douyinField('dySilentMinimize')?.checked),
            audioEnabled: Boolean(douyinField('dyAudioEnabled')?.checked),
            syncToSharedMemory: Boolean(douyinField('dySyncSharedMem')?.checked),
            allowedStartHour: Number(douyinField('dyAllowedStartHour')?.value ?? 8),
            allowedEndHour: Number(douyinField('dyAllowedEndHour')?.value ?? 23),
            sessionMinutes: Number(douyinField('dySessionMinutes')?.value ?? 10),
            stepIntervalSec: Number(douyinField('dyStepIntervalSec')?.value ?? 18),
            debugPort: Number(douyinField('dyDebugPort')?.value ?? 9322),
            browserPath: douyinField('dyBrowserPath')?.value?.trim() || '',
            allowedFriends: douyinField('dyAllowedFriends')?.value || '',
            ownerSecUid: douyinField('dyOwnerSecUid')?.value?.trim() || '',
            groupAtOnly: Boolean(douyinField('dyGroupAtOnly')?.checked),
            autoWatchSharedVideo: Boolean(douyinField('dyAutoWatchSharedVideo')?.checked),
            allowForwardVideo: Boolean(douyinField('dyAllowForwardVideo')?.checked),
            dailyForwardLimit: Number(douyinField('dyDailyForwardLimit')?.value ?? 3),
            allowSparkGreeting: Boolean(douyinField('dyAllowSparkGreeting')?.checked),
            dailySparkLimit: Number(douyinField('dyDailySparkLimit')?.value ?? 2),
            allowAutoReply: Boolean(douyinField('dyAllowAutoReply')?.checked),
            dailyReplyLimit: Number(douyinField('dyDailyReplyLimit')?.value ?? 20),
            replyPollIntervalSec: Number(douyinField('dyReplyPollIntervalSec')?.value ?? 25),
            allowPublicComment: Boolean(douyinField('dyAllowPublicComment')?.checked),
            dailyCommentLimit: Number(douyinField('dyDailyCommentLimit')?.value ?? 5),
        };
        const since = douyinStatusStamp();
        const r = await api('/api/douyin/config', 'POST', body);
        // 两个保存按钮共用一份表单，只有最近发起的保存可以回填或提示。
        if (saveEpoch !== dyConfigSaveEpoch)
            return;
        if (r?.ok) {
            // 保存结果中的配置已经过服务端校正，即使随附的观看快照过期也应回填。
            if (r.config)
                fillDouyinConfigForm(r.config);
            renderDouyinStatus(r, { since });
            if (msgEl) {
                msgEl.textContent = '✅ 已保存';
                msgEl.className = 'meta ok';
            }
            setDouyinFeedback('ok', `✅ ${nowTimeStr()} 刷抖音设置已保存`);
            showConsoleToast('✅ 刷抖音设置已保存');
        }
        else {
            if (msgEl) {
                msgEl.textContent = '❌ ' + (r?.error || '保存失败');
                msgEl.className = 'meta err';
            }
            setDouyinFeedback('err', `❌ ${nowTimeStr()} 保存失败：${r?.error || '未知错误'}`);
            showConsoleToast('❌ ' + (r?.error || '保存失败'));
        }
    }
    finally {
        if (triggerBtn)
            triggerBtn.disabled = false;
    }
}
douyinField('dyRefreshBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    try {
        await refreshDouyinAdmin({ fillForm: false });
        if (dyLastConnected) {
            await pullDouyinLiveFrame({ silent: true });
        }
        setDouyinFeedback('ok', `🔄 ${nowTimeStr()} 已刷新浏览器连接与视频状态`);
        showConsoleToast('🔄 状态与画面已刷新');
    }
    finally {
        this.disabled = false;
    }
});
// 点击插件内的实时视频监视屏本身，即可像真实播放器一样快捷切换 播放 / 暂停
douyinField('dyLiveMonitor')?.addEventListener('click', () => {
    if (!dyLastConnected) {
        showConsoleToast('请先点击「🌐 打开专用抖音浏览器」');
        return;
    }
    if (dyPlaybackStale) {
        showConsoleToast('播放状态未知，请刷新画面或直接使用播放、暂停按钮');
        return;
    }
    void runDouyinAction(dyLastPaused ? 'play' : 'pause');
});
douyinField('dyStartWatchBtn')?.addEventListener('click', async function () {
    const epoch = beginDouyinWatchAction();
    this.disabled = true;
    try {
        const r = await api('/api/douyin/watch/start', 'POST', {});
        if (epoch !== dyWatchEpoch)
            return;
        if (r?.ok) {
            // 启动期间点击停止时，宿主会正常返回已停止的快照。
            if (r.watch?.running === false) {
                renderDouyinWatchBadge(r.watch);
                return;
            }
            setDouyinFeedback('ok', `▶ ${nowTimeStr()} 已启动有限自主刷抖音`);
            showConsoleToast('▶ 已开始有限自主刷抖音');
            await refreshDouyinAdmin({ fillForm: false });
        }
        else {
            setDouyinFeedback('err', `❌ ${nowTimeStr()} 启动自主观看失败：${r?.error || '未知错误'}`);
            showConsoleToast('❌ ' + (r?.error || '启动失败'));
        }
    }
    catch (err) {
        if (epoch !== dyWatchEpoch)
            return;
        showConsoleToast('❌ ' + (err?.message ?? err));
    }
    finally {
        this.disabled = false;
    }
});
douyinField('dyStopWatchBtn')?.addEventListener('click', async function () {
    const epoch = beginDouyinWatchAction();
    this.disabled = true;
    let receipt;
    try {
        const r = await api('/api/douyin/watch/stop', 'POST', {});
        if (epoch !== dyWatchEpoch)
            return;
        if (!r?.ok || r.watch?.running !== false)
            throw new Error(r?.error || '未能确认自主观看已停止');
        receipt = r.watch;
    }
    catch (err) {
        if (epoch !== dyWatchEpoch)
            return;
        setDouyinFeedback('err', `❌ ${nowTimeStr()} ${err?.message ?? err}`);
        showConsoleToast('❌ ' + (err?.message ?? err));
        return;
    }
    finally {
        this.disabled = false;
    }
    // 停止生效前的帧和刷新不能证明当前状态。先交付回执，不让核对阻塞操作。
    const checkEpoch = beginDouyinWatchAction();
    dyWatchRunning = null;
    renderDouyinNavBadge({ watch: { running: null } });
    const badge = douyinField('dyWatchBadge');
    if (badge) {
        badge.textContent = '当前观看状态未确认';
        badge.className = 'pill y';
    }
    if (dyLastConnected && !dyPlaybackStale) {
        updateDouyinRemoteButtonStates({ connected: true, windowState: dyLastWindowState }, null, { stale: true });
    }
    const text = douyinStopText(receipt);
    const message = `⏹ ${nowTimeStr()} 上次操作 · ${text}`;
    setDouyinFeedback('warn', message);
    showConsoleToast('⏹ ' + text);
    // 只核对一次内存状态。超时或失败时保留待确认，或沿用期间收到的更新帧。
    let timer;
    try {
        const current = await Promise.race([
            api('/api/douyin/watch/state'),
            new Promise((resolve) => {
                timer = setTimeout(() => resolve(null), 2000);
            }),
        ]);
        if (checkEpoch !== dyWatchEpoch || !current?.ok)
            return;
        applyDouyinWatchState(current.watch, receipt);
        if (dyWatchRunning && douyinField('dyActionFeedback')?.textContent === message) {
            setDouyinFeedback('warn', message + ' · 新一轮自主观看中');
        }
    }
    catch {
        globalThis.noteFallback?.('douyin:fallback:race');
    }
    finally {
        clearTimeout(timer);
    }
});
// 自适应高频串行实时画面同步循环（仅停留在「刷抖音」页且视频正在播放时高速拉帧，暂停或切页时零请求退避）
var dyLiveSyncTimer = globalThis.dyLiveSyncTimer || null;
function shouldSyncDouyinLive() {
    if (document.visibilityState === 'hidden')
        return false;
    if (typeof currentConsolePage !== 'undefined' && currentConsolePage !== 'douyin')
        return false;
    const autoChk = douyinField('dyAutoLiveFrame');
    if (autoChk && !autoChk.checked)
        return false;
    return Boolean(dyLastConnected && !dyLastPaused);
}
function scheduleDouyinLiveSync(delayMs = 140) {
    if (dyLiveSyncTimer)
        clearTimeout(dyLiveSyncTimer);
    dyLiveSyncTimer = setTimeout(() => {
        void runDouyinLiveSyncTick();
    }, Math.max(0, Number(delayMs) || 0));
}
function kickDouyinLiveSync() {
    if (shouldSyncDouyinLive()) {
        scheduleDouyinLiveSync(40);
    }
}
async function runDouyinLiveSyncTick() {
    dyLiveSyncTimer = null;
    if (!shouldSyncDouyinLive()) {
        scheduleDouyinLiveSync(900);
        return;
    }
    if (dyFrameBusy || dyActionBusy) {
        scheduleDouyinLiveSync(160);
        return;
    }
    await pullDouyinLiveFrame({ silent: true, lite: true });
    const nextInterval = window.__CAT_MCP_APP__ ? 350 : 140;
    scheduleDouyinLiveSync(shouldSyncDouyinLive() ? nextInterval : 900);
}
douyinField('dyAutoLiveFrame')?.addEventListener('change', () => {
    kickDouyinLiveSync();
});
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible')
        kickDouyinLiveSync();
});
scheduleDouyinLiveSync(400);
