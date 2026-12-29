'use strict';
// ── 网易云接入 · 动态黑胶播放器、同步歌词、小号扫码与一起听面板 ────────────────
{
    const byId = (id) => document.getElementById(id);
    window.__ncmFormLoaded = false;
    let ncmLastSnap = null;
    let ncmQrPollTimer = null;
    let ncmActiveUnikey = '';
    let qrGeneration = 0;
    let statusRead = null;
    let ncmTickTimer = null;
    function fmtMmSs(sec) {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const m = Math.floor(s / 60);
        return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    }
    function stopNcmQrPoll() {
        qrGeneration++;
        ncmActiveUnikey = '';
        if (ncmQrPollTimer) {
            clearInterval(ncmQrPollTimer);
            ncmQrPollTimer = null;
        }
    }
    function renderNcmStage(snap) {
        if (!snap)
            return;
        const navBadge = byId('navNcmBadge');
        const stageBadge = byId('ncmStageBadge');
        const hookBadge = byId('ncmClientHookBadge');
        const vinyl = byId('ncmVinylDisc');
        const coverImg = byId('ncmCoverImg');
        const fallback = byId('ncmVinylFallback');
        const titleEl = byId('ncmTrackTitle');
        const artistEl = byId('ncmTrackArtist');
        const fillEl = byId('ncmProgressFill');
        const curEl = byId('ncmTimeCur');
        const durEl = byId('ncmTimeDur');
        const pillsEl = byId('ncmTrackCardPills');
        const lyricsEl = byId('ncmLyricsBox');
        const room = snap.room;
        const inRoom = Boolean(room && room.active);
        const playing = Boolean(inRoom && room.playing);
        if (navBadge) {
            if (!snap.loggedIn)
                navBadge.textContent = '扫码';
            else if (playing)
                navBadge.textContent = '听歌中';
            else if (inRoom)
                navBadge.textContent = '在房';
            else
                navBadge.textContent = '空闲';
        }
        if (stageBadge) {
            stageBadge.textContent = playing
                ? '一起听 · 播放中'
                : inRoom
                    ? '一起听 · 已暂停'
                    : snap.clientRunning
                        ? '本机网易云运行中'
                        : '未在房间';
            stageBadge.className = 'v2-op-badge' + (playing ? ' is-high' : inRoom ? ' is-mid' : '');
        }
        if (hookBadge) {
            hookBadge.textContent = snap.clientRunning
                ? '本机网易云运行中（10s 监控）'
                : snap.config?.processHookEnabled
                    ? '进程钩子静默待命'
                    : '进程钩子已关';
            hookBadge.className = 'v2-op-badge' + (snap.clientRunning ? ' is-mid' : '');
        }
        if (vinyl)
            vinyl.classList.toggle('is-playing', playing || Boolean(snap.localTrack?.playing));
        const showTitle = (inRoom && room.name) || snap.localTrack?.title || '暂未播放歌曲';
        const showArtist = inRoom && room.artist
            ? `${room.artist}${room.album ? ` · ${room.album}` : ''}`
            : snap.localTrack?.artist || '开启一起听或在 QQ 发送网易云链接后，这里会实时展示歌曲与滚动歌词';
        const updateRoomStage = () => {
            if (titleEl)
                titleEl.textContent = showTitle;
            if (artistEl)
                artistEl.textContent = showArtist;
            if (coverImg && fallback) {
                const dataUrl = inRoom ? String(room.coverDataUrl || '') : '';
                if (dataUrl) {
                    if (coverImg.getAttribute('data-sid') !== String(room.songId || '')) {
                        coverImg.setAttribute('data-sid', String(room.songId || ''));
                        coverImg.src = dataUrl;
                    }
                    coverImg.hidden = false;
                    fallback.hidden = true;
                }
                else {
                    coverImg.hidden = true;
                    fallback.hidden = false;
                }
            }
            const dur = Number(room?.durationSec || 0);
            let pos = Number(room?.positionSec || 0);
            if (playing && room?.positionSyncedAt) {
                pos += (Date.now() - room.positionSyncedAt) / 1000;
                if (dur > 0)
                    pos = Math.min(dur, pos);
            }
            if (curEl)
                curEl.textContent = fmtMmSs(pos);
            if (durEl)
                durEl.textContent = fmtMmSs(dur);
            if (fillEl)
                fillEl.style.width = dur > 0 ? `${Math.min(100, Math.max(0, (pos / dur) * 100)).toFixed(1)}%` : '0%';
            if (pillsEl) {
                const card = room?.cachedCard;
                if (card) {
                    pillsEl.innerHTML = [
                        '<span class="v2-op-badge is-mid">已缓存 Song ID · 0 音频消耗</span>',
                        card.style ? `<span class="v2-op-badge">${esc(card.style)}</span>` : '',
                        card.mood ? `<span class="v2-op-badge is-high">${esc(card.mood)}</span>` : '',
                    ].join('');
                }
                else if (inRoom && room.songId) {
                    pillsEl.innerHTML = '<span class="v2-op-badge">未缓存听感卡片</span>';
                }
                else {
                    pillsEl.innerHTML = '';
                }
            }
            if (lyricsEl) {
                const win = Array.isArray(snap.lyrics?.window) ? snap.lyrics.window : [];
                if (win.length) {
                    lyricsEl.innerHTML = win
                        .map((l) => `<div class="ncm-lyric-line${l.isCurrent ? ' is-current' : ''}">${esc(l.text)}</div>`)
                        .join('');
                }
                else {
                    lyricsEl.innerHTML = '<div class="ncm-lyric-line is-empty">等待同步播放进度与逐字歌词…</div>';
                }
            }
            renderNcmAccount(snap, room, inRoom);
        };
        updateRoomStage();
    }
    function renderNcmAccount(snap, room, inRoom) {
        const accEl = byId('ncmAccountStatus');
        const accSec = byId('section-ncm-account');
        const qrStage = byId('ncmQrStage');
        const logoutBtn = byId('ncmLogoutBtn');
        const leaveBtn = byId('ncmRoomLeaveBtn');
        const inviteEl = byId('ncmRoomInviteRow');
        if (accEl) {
            accEl.textContent = snap.loggedIn
                ? `已登录小号：${snap.account?.nickname || '网易云用户'}（UID ${snap.account?.userId || ''} · ${snap.account?.vipType ? 'VIP' : '非 VIP'}）`
                : '尚未登录网易云小号（请使用独立小号扫码，避免主号风控）。';
        }
        if (accSec)
            accSec.classList.toggle('is-connected-compact', Boolean(snap.loggedIn));
        if (qrStage && snap.loggedIn && !ncmActiveUnikey)
            qrStage.hidden = true;
        if (logoutBtn)
            logoutBtn.hidden = !snap.loggedIn;
        if (leaveBtn)
            leaveBtn.hidden = !inRoom;
        if (inviteEl) {
            if (inRoom && room.inviteUrl) {
                inviteEl.hidden = false;
                inviteEl.innerHTML = `当前房间：<code>${esc(room.roomId)}</code> · 邀请链接：<code>${esc(room.inviteUrl)}</code>`;
            }
            else {
                inviteEl.hidden = true;
            }
        }
        if (typeof currentConsolePage === 'string' &&
            currentConsolePage === 'ncm' &&
            typeof window.syncActivePageSubTabs === 'function') {
            window.syncActivePageSubTabs('ncm');
        }
        const cardsGrid = byId('ncmCardsGrid');
        if (cardsGrid) {
            const list = Array.isArray(snap.recentCards) ? snap.recentCards : [];
            if (!list.length) {
                cardsGrid.innerHTML =
                    '<div class="meta">暂无已缓存的听感卡片（听过的 Song ID 会自动永久保存在这里）</div>';
            }
            else {
                cardsGrid.innerHTML = list
                    .map((c) => `<div class="ncm-song-card">` +
                    `<strong>${esc(c.name || 'Song ' + c.songId)}</strong>` +
                    `<div class="meta">${esc(c.artist || '')} · ID ${esc(c.songId)}</div>` +
                    `<div class="meta">${esc([c.style, c.mood, c.rhythm].filter(Boolean).join(' / ') || '已缓存')}</div>` +
                    (c.summary
                        ? `<div style="font-size:12px;color:var(--text-secondary)">${esc(c.summary)}</div>`
                        : '') +
                    `</div>`)
                    .join('');
            }
        }
        const logsBox = byId('ncmLogsBox');
        if (logsBox) {
            const logs = Array.isArray(snap.logs) ? snap.logs : [];
            logsBox.textContent = logs.length
                ? logs.map((x) => (typeof x === 'string' ? x : x.text || x)).join('\n')
                : '暂无运行日志';
        }
    }
    const { refreshNcmAdmin, applyNcmStatus } = (function createNcmRequests() {
        function hydrateNcmForm(cfg) {
            if (!cfg)
                return;
            const setCk = (id, v) => {
                const el = byId(id);
                if (el)
                    el.checked = Boolean(v);
            };
            const setVal = (id, v) => {
                const el = byId(id);
                if (el)
                    el.value = String(v);
            };
            setCk('ncmCfgEnabled', cfg.enabled);
            setCk('ncmCfgHook', cfg.processHookEnabled);
            setCk('ncmCfgSoloOpen', cfg.notifyOnSoloOpen);
            setCk('ncmCfgAutoStop', cfg.autoStopOnClientExit);
            setCk('ncmCfgAutoLink', cfg.autoReactOnLink);
            setVal('ncmCfgClientPath', cfg.clientPath || '');
            setVal('ncmCfgSoloCdMin', cfg.soloOpenCooldownMin ?? 30);
            setVal('ncmCfgDebounceSec', cfg.trackChangeDebounceSec ?? 15);
            setVal('ncmCfgListenClipSec', cfg.listenClipSec ?? 0);
        }
        function applyNcmStatus(snap) {
            statusRead = null;
            ncmLastSnap = snap;
            renderNcmStage(snap);
        }
        function refreshNcmAdmin({ fillForm = false } = {}) {
            if (statusRead) {
                statusRead.fillForm ||= fillForm;
                return statusRead.promise;
            }
            const request = (statusRead = { fillForm });
            request.promise = Promise.resolve()
                .then(() => api('/api/ncm/status'))
                .then((r) => {
                if (statusRead !== request || !r?.ok)
                    return;
                applyNcmStatus(r);
                if (request.fillForm || !window.__ncmFormLoaded) {
                    hydrateNcmForm(r.config);
                    window.__ncmFormLoaded = true;
                }
            })
                .catch(error => { if (error?.name !== 'AbortError')
                globalThis.noteFallback?.('ncm:refresh:musicForm'); })
                .finally(() => {
                if (statusRead === request)
                    statusRead = null;
            });
            return request.promise;
        }
        return { refreshNcmAdmin, applyNcmStatus };
    })();
    window.refreshNcmAdmin = refreshNcmAdmin;
    // 本地平滑进度条推进（仅在 ncm 页可见时）
    const runNcmStageTick = () => {
        if (!document.hidden &&
            typeof currentConsolePage !== 'undefined' &&
            currentConsolePage === 'ncm' &&
            ncmLastSnap?.room?.playing) {
            renderNcmStage(ncmLastSnap);
        }
    };
    if (typeof window !== 'undefined' && window.HakimiPollScheduler?.register) {
        window.HakimiPollScheduler.register('ncm-stage-tick', runNcmStageTick, { intervalMs: 1000, pages: ['ncm'] });
    }
    else {
        if (ncmTickTimer)
            clearInterval(ncmTickTimer);
        ncmTickTimer = setInterval(runNcmStageTick, 1000);
    }
    (function bindNcmAccounts() {
        byId('ncmRefreshBtn')?.addEventListener('click', () => {
            void refreshNcmAdmin({ fillForm: true });
            showConsoleToast('✅ 已刷新网易云状态');
        });
        byId('ncmQrStartBtn')?.addEventListener('click', async () => {
            const stage = byId('ncmQrStage');
            const img = byId('ncmQrImg');
            const title = byId('ncmQrTitle');
            const hint = byId('ncmQrHint');
            stopNcmQrPoll();
            const generation = qrGeneration;
            if (stage)
                stage.hidden = true;
            try {
                const r = await api('/api/ncm/qr/create', 'POST', {});
                if (generation !== qrGeneration)
                    return;
                if (!r?.ok || !r.unikey)
                    throw new Error(r?.error || '生成二维码失败');
                ncmActiveUnikey = r.unikey;
                if (img && r.image)
                    img.src = r.image;
                if (title)
                    title.textContent = '请使用网易云小号手机 App 扫码';
                if (hint)
                    hint.textContent = '扫码后在手机点击确认，页面会自动完成绑定。';
                if (stage)
                    stage.hidden = false;
                let ncmQrPollBusy = false;
                ncmQrPollTimer = setInterval(async () => {
                    if (generation !== qrGeneration || !ncmActiveUnikey || ncmQrPollBusy)
                        return;
                    if (document.hidden || (typeof currentConsolePage !== 'undefined' && currentConsolePage !== 'ncm'))
                        return;
                    ncmQrPollBusy = true;
                    try {
                        const p = await api('/api/ncm/qr/check', 'POST', { unikey: ncmActiveUnikey });
                        if (generation !== qrGeneration)
                            return;
                        if (p?.loggedIn) {
                            stopNcmQrPoll();
                            statusRead = null;
                            if (stage)
                                stage.hidden = true;
                            showConsoleToast('✅ 网易云小号登录成功');
                            void refreshNcmAdmin({ fillForm: false });
                        }
                        else if (p?.code === 800) {
                            stopNcmQrPoll();
                            if (title)
                                title.textContent = '二维码已过期，请重新点击生成';
                        }
                        else if (p?.code === 802 && title) {
                            title.textContent = '已扫码，请在手机端点击确认登录…';
                        }
                    }
                    catch {
                        globalThis.noteFallback?.('ncm:cleanup:stopNcmQrPoll');
                    }
                    finally {
                        ncmQrPollBusy = false;
                    }
                }, 2500);
            }
            catch (err) {
                if (generation === qrGeneration)
                    showConsoleToast('❌ 生成扫码二维码失败：' + (err?.message ?? err));
            }
        });
        byId('ncmLogoutBtn')?.addEventListener('click', async () => {
            if (!(await uiConfirm('确定退出网易云小号登录？')))
                return;
            stopNcmQrPoll();
            const r = await api('/api/ncm/logout', 'POST', {});
            if (r?.status) {
                applyNcmStatus(r.status);
            }
            showConsoleToast('✅ 已退出网易云小号');
        });
        byId('ncmRoomJoinBtn')?.addEventListener('click', async () => {
            const input = byId('ncmRoomInput')?.value || '';
            const msg = byId('ncmActionMsg');
            if (msg)
                msg.textContent = '正在连接一起听房间…';
            try {
                const r = await api('/api/ncm/room/join', 'POST', { input });
                if (!r?.ok)
                    throw new Error(r?.error || '操作失败');
                if (r.status) {
                    applyNcmStatus(r.status);
                }
                if (msg)
                    msg.textContent = r.inviteUrl ? `✅ 已进入房间，邀请链接已显示在上方` : '✅ 已进入一起听房间';
                showConsoleToast('✅ 已进入网易云一起听房间');
            }
            catch (err) {
                if (msg)
                    msg.textContent = '❌ ' + (err?.message ?? err);
                showConsoleToast('❌ ' + (err?.message ?? err));
            }
        });
        byId('ncmRoomLeaveBtn')?.addEventListener('click', async () => {
            const r = await api('/api/ncm/room/leave', 'POST', {});
            if (r?.status) {
                applyNcmStatus(r.status);
            }
            showConsoleToast('✅ 已退出一起听房间');
        });
        byId('ncmQueueAddBtn')?.addEventListener('click', async () => {
            const query = byId('ncmQueueInput')?.value?.trim() || '';
            if (!query)
                return showConsoleToast('请先输入歌名或歌手');
            const r = await api('/api/ncm/queue', 'POST', { action: 'add', query });
            if (r?.ok) {
                if (r.status) {
                    applyNcmStatus(r.status);
                }
                showConsoleToast(`✅ 已推歌：${r.song?.name || query}`);
            }
            else {
                showConsoleToast('❌ 推歌失败：' + (r?.error || '未知错误'));
            }
        });
    })();
    (function bindNcmPlayback() {
        byId('ncmQueueNextBtn')?.addEventListener('click', async () => {
            const r = await api('/api/ncm/queue', 'POST', { action: 'next' });
            if (r?.ok)
                showConsoleToast('⏭ 已发送切歌指令');
            else
                showConsoleToast('❌ 切歌失败：' + (r?.error || '未知错误'));
        });
        byId('ncmLinkTestBtn')?.addEventListener('click', async () => {
            const text = byId('ncmLinkTestInput')?.value?.trim() || '';
            const msg = byId('ncmActionMsg');
            if (!text)
                return showConsoleToast('请粘贴网易云歌曲链接');
            if (msg)
                msg.textContent = '正在解析歌曲与歌词…';
            try {
                const r = await api('/api/ncm/link/preview', 'POST', { text });
                if (!r?.ok)
                    throw new Error(r?.error || '解析失败');
                if (msg) {
                    msg.textContent = `✅ 《${r.detail?.name}》- ${r.detail?.artist}（${r.cached ? '命中 Song ID 缓存 · 0 音频消耗' : r.audioNote || r.mode}，歌词 ${r.lyricsCount} 行）`;
                }
                void refreshNcmAdmin({ fillForm: false });
            }
            catch (err) {
                if (msg)
                    msg.textContent = '❌ ' + (err?.message ?? err);
            }
        });
        byId('ncmSaveCfgBtn')?.addEventListener('click', async () => {
            const msg = byId('ncmSaveCfgMsg');
            if (msg)
                msg.textContent = '保存中…';
            try {
                const payload = {
                    enabled: byId('ncmCfgEnabled')?.checked === true,
                    clientPath: byId('ncmCfgClientPath')?.value?.trim() || '',
                    processHookEnabled: byId('ncmCfgHook')?.checked === true,
                    notifyOnSoloOpen: byId('ncmCfgSoloOpen')?.checked === true,
                    autoStopOnClientExit: byId('ncmCfgAutoStop')?.checked === true,
                    autoReactOnLink: byId('ncmCfgAutoLink')?.checked === true,
                    soloOpenCooldownMin: Number(byId('ncmCfgSoloCdMin')?.value) || 30,
                    trackChangeDebounceSec: Number(byId('ncmCfgDebounceSec')?.value) || 15,
                    listenClipSec: String(byId('ncmCfgListenClipSec')?.value ?? '').trim() === ''
                        ? 0
                        : Number(byId('ncmCfgListenClipSec')?.value),
                };
                const r = await api('/api/ncm/config', 'POST', payload);
                if (!r?.ok)
                    throw new Error(r?.error || '保存失败');
                if (r.status) {
                    applyNcmStatus(r.status);
                }
                if (msg)
                    msg.textContent = '✅ 已保存并同步进程事件钩子';
                showConsoleToast('✅ 网易云设置已保存');
            }
            catch (err) {
                if (msg)
                    msg.textContent = '❌ ' + (err?.message ?? err);
            }
        });
        byId('ncmClearLogsBtn')?.addEventListener('click', async () => {
            const r = await api('/api/ncm/logs/clear', 'POST', {});
            if (r?.status) {
                applyNcmStatus(r.status);
            }
            showConsoleToast('✅ 已清空网易云运行日志');
        });
        // 启动时轻量拉取一次以更新左侧导航角标
        setTimeout(() => {
            void refreshNcmAdmin({ fillForm: false });
        }, 1500);
    })();
}
