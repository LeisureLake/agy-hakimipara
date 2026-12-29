function renderOverviewPresetDetails(cfg, paused, extra = {}) {
    const nameEl = document.getElementById('ovPresetName');
    const dotEl = document.getElementById('ovPresetDot');
    const metaEl = document.getElementById('ovPresetMeta');
    const toolsEl = document.getElementById('ovPresetTools');
    const quotaTextEl = document.getElementById('ovPresetQuotaText');
    const quotaFillEl = document.getElementById('ovPresetQuotaFill');
    if (!nameEl || !dotEl || !metaEl)
        return;
    if (!cfg || typeof cfg !== 'object') {
        dotEl.className = paused ? 'ov-dot is-err' : 'ov-dot is-idle';
        if (paused)
            nameEl.textContent = '已暂停';
        return;
    }
    const w = cfg.wake || {};
    const pa = cfg.proactive || {};
    const stk = cfg.sticker || {};
    const ttsOn = cfg.voice?.tts?.enabled === true;
    const stkOn = stk.enabled !== false;
    const kmOn = cfg.kaomoji?.enabled === true;
    const paOn = pa.enabled === true;
    const waitOn = w.preSleepWaitEnabled === true;
    const slangCfg = extra.slang || __ovLastSocialV2Slang || {};
    const slangOn = Boolean(slangCfg.autoExtract || slangCfg.autoResearch);
    const probPct = Math.round(Number(w.recommendedProbability ?? 0.05) * 100);
    const hourCap = Number(w.maxWakePerHour ?? 12);
    nameEl.textContent = detectOverviewPresetLabel(cfg);
    if (paused || cfg.enabled === false) {
        dotEl.className = 'ov-dot is-err';
    }
    else {
        dotEl.className = 'ov-dot is-ok';
    }
    metaEl.textContent = `接话 ${probPct}% · 限 ${hourCap}次/时`;
    metaEl.title = `随机接话概率 ${probPct}%，每小时最多唤醒 ${hourCap} 次`;
    if (toolsEl) {
        const vals = cfg.tools && typeof cfg.tools === 'object' ? Object.values(cfg.tools) : [];
        const total = vals.length;
        const onCount = vals.reduce((count, enabled) => count + Number(enabled === true), 0);
        toolsEl.textContent = total > 0 ? `工具 ${onCount}/${total}` : '工具 —';
        toolsEl.title = total > 0 ? `已开启 ${onCount} / ${total} 个工具` : '';
    }
    const capPairs = [
        ['表情包', stkOn],
        ['颜文字', kmOn],
        ['语音', ttsOn],
        ['冒泡', paOn],
        ['黑话', slangOn],
        ['蹲守', waitOn],
    ];
    const onCaps = capPairs.filter(([, on]) => on).map(([label]) => label);
    const sumCapEl = document.getElementById('ovPresetSummary');
    if (sumCapEl) {
        sumCapEl.textContent = `已开 ${onCaps.length} 项能力`;
        sumCapEl.title = onCaps.length ? `已开启：${onCaps.join('、')}` : '未开启附加表达能力';
    }
    const wh = extra.wakeHourly || __ovLastWakeHourly;
    if (quotaTextEl && quotaFillEl) {
        if (wh && typeof wh === 'object') {
            const used = Number(wh.usedMax) || 0;
            const limit = Number(wh.limit) || hourCap;
            quotaTextEl.textContent = limit > 0 ? `本小时唤醒 ${used}/${limit}` : `本小时唤醒 ${used} 次`;
            quotaTextEl.title = `单会话过去 1 小时最高 ${used} 次，全部会话共 ${Number(wh.usedTotal) || 0} 次`;
            const pct = limit > 0 ? Math.min(100, Math.max(0, Math.round((used / limit) * 100))) : 0;
            quotaFillEl.style.width = `${pct}%`;
            quotaFillEl.className =
                'ov-quota-fill' +
                    (limit > 0 && used >= limit ? ' is-full' : limit > 0 && used / limit >= 0.8 ? ' is-warn' : '');
        }
        else {
            quotaTextEl.textContent = hourCap > 0 ? `本小时上限 ${hourCap} 次` : '本小时唤醒 —';
            quotaFillEl.style.width = '0%';
            quotaFillEl.className = 'ov-quota-fill';
        }
    }
}
function formatOvRelativeTime(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0)
        return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - n) / 1000));
    if (diffSec < 60)
        return '刚刚有消息';
    if (diffSec < 3600)
        return `${Math.floor(diffSec / 60)}分钟前有消息`;
    if (diffSec < 86400)
        return `${Math.floor(diffSec / 3600)}小时前有消息`;
    return `${Math.floor(diffSec / 86400)}天前有消息`;
}
function setOvChannelRowState(chipId, dotId, detailId, label, text, tone, fullTip = '') {
    const dot = document.getElementById(dotId);
    const chip = document.getElementById(chipId);
    const detail = document.getElementById(detailId);
    if (dot)
        dot.className = `ov-dot ${tone || 'is-idle'}`;
    if (detail)
        detail.textContent = String(text || '—');
    if (chip)
        chip.title = `${label}：${fullTip || text || '—'}（点击配置）`;
}
function renderOverviewMemoryTile(memOv) {
    const mainEl = document.getElementById('ovMemoryMain');
    const metaEl = document.getElementById('ovMemoryMeta');
    const stateEl = document.getElementById('ovMemoryState');
    const dotEl = document.getElementById('ovMemoryDot');
    const fFacts = document.getElementById('ovMemFlagFacts');
    const fWiki = document.getElementById('ovMemFlagWiki');
    const fEvents = document.getElementById('ovMemFlagEvents');
    if (!mainEl)
        return;
    const ov = memOv && typeof memOv === 'object'
        ? memOv
        : typeof memUiState !== 'undefined' && memUiState?.overview
            ? memUiState.overview
            : null;
    if (!ov || typeof ov !== 'object')
        return;
    const c = ov.counts || {};
    const rawList = Array.isArray(ov.profiles) ? ov.profiles : [];
    let profilesCount = Number(c.l2 || 0);
    if (rawList.length) {
        profilesCount =
            typeof mergeProfilesByUser === 'function' ? mergeProfilesByUser(rawList).length : rawList.length;
    }
    const factsCount = Number(c.l1 || 0);
    const wikiCount = Number(c.wikiPages || 0);
    const eventsCount = Number(c.l0 || 0);
    const dmCount = Number(c.dmProfiles || 0);
    const conflictsCount = Number(c.conflicts || 0);
    const dlqCount = Number(c.dlqPending || 0);
    mainEl.textContent = `${profilesCount} 画像`;
    if (stateEl) {
        stateEl.textContent = conflictsCount > 0 ? `待裁决 ${conflictsCount}` : `星图 ${profilesCount + factsCount}`;
    }
    if (metaEl) {
        metaEl.textContent = dlqCount > 0 ? `待重试 ${dlqCount}` : `私聊 ${dmCount}`;
    }
    if (dotEl) {
        dotEl.className = dlqCount > 0 ? 'ov-dot is-err' : conflictsCount > 0 ? 'ov-dot is-active' : 'ov-dot is-ok';
    }
    if (fFacts) {
        fFacts.textContent = `事实 ${factsCount}`;
        fFacts.classList.toggle('is-on', factsCount > 0);
    }
    if (fWiki) {
        fWiki.textContent = `Wiki ${wikiCount}`;
        fWiki.classList.toggle('is-on', wikiCount > 0);
    }
    if (fEvents) {
        const evShort = eventsCount >= 10000 ? `${(eventsCount / 1000).toFixed(1)}k` : String(eventsCount);
        fEvents.textContent = `事件 ${evShort}`;
        fEvents.classList.toggle('is-on', eventsCount > 0);
    }
    const navCnt = document.getElementById('navMemoryCount');
    if (navCnt && (navCnt.textContent === '—' || !navCnt.textContent)) {
        navCnt.textContent = String(profilesCount);
    }
}
function renderOverviewChannelsTile(status, douyinData, ncmData) {
    const sumEl = document.getElementById('ovChannelsSummary');
    const st = status && typeof status === 'object' ? status : {};
    const bili = st.bilibili || {};
    let biliText = '未登录';
    let biliTip = '未登录';
    let biliTone = 'is-idle';
    if (bili.loggedIn) {
        const base = bili.enabled ? '监听中' : '已连接';
        const q = bili.quota;
        biliText = base;
        biliTip =
            q && Number.isFinite(Number(q.commentsLimit))
                ? `${base} · 评论 ${Number(q.commentsUsed || 0)}/${Number(q.commentsLimit)}`
                : base;
        biliTone = 'is-ok';
    }
    setOvChannelRowState('ovChBiliChip', 'ovChBiliDot', 'ovChBiliDetail', 'B站', biliText, biliTone, biliTip);
    let dyText = '空闲';
    let dyTone = 'is-idle';
    if (douyinData && typeof douyinData === 'object') {
        if (douyinData.watch?.running) {
            dyText = '刷片中';
            dyTone = 'is-active is-pulse';
        }
        else if (douyinData.runtime?.connected) {
            const playing = douyinData.runtime?.state?.hasVideo && douyinData.runtime?.state?.paused === false;
            if (playing) {
                dyText = '播放中';
                dyTone = 'is-active is-pulse';
            }
            else {
                dyText = douyinData.runtime?.windowState === 'minimized' ? '待命' : '已就绪';
                dyTone = 'is-ok';
            }
        }
    }
    else {
        const navDy = document.getElementById('navDouyinBadge')?.textContent?.trim();
        if (navDy) {
            dyText = navDy === '后台待命' ? '待命' : navDy;
            if (navDy === '刷片中' || navDy === '播放中')
                dyTone = 'is-active is-pulse';
            else if (navDy === '已就绪' || navDy === '后台待命')
                dyTone = 'is-ok';
        }
    }
    const renderAuxiliaryChannels = () => {
        setOvChannelRowState('ovChDouyinChip', 'ovChDouyinDot', 'ovChDouyinDetail', '抖音', dyText, dyTone);
        const wc = st.wechat || {};
        let wcText = '去接入';
        let wcTip = '去接入 →';
        let wcTone = 'is-idle';
        if (wc.enabled) {
            if (wc.connected) {
                const rel = wc.lastPacketAt > 0 ? formatOvRelativeTime(wc.lastPacketAt) : '';
                wcText = '已连接';
                wcTip = rel ? `已连接 · ${rel}` : '已连接';
                wcTone = 'is-ok';
            }
            else {
                wcText = '待连接';
                wcTip = '待连接';
                wcTone = 'is-idle';
            }
        }
        setOvChannelRowState('ovChWechatChip', 'ovChWechatDot', 'ovChWechatDetail', '微信', wcText, wcTone, wcTip);
        const navWx = document.getElementById('navWechatBadge');
        if (navWx) {
            navWx.textContent = wc.enabled ? (wc.connected ? '已连' : '待连') : '未连';
        }
        let ncmText = '未登录';
        let ncmTip = '未扫码登录';
        let ncmTone = 'is-idle';
        if (ncmData && typeof ncmData === 'object') {
            const room = ncmData.room;
            const inRoom = Boolean(room && room.active);
            const playing = Boolean(inRoom && room.playing);
            const trackName = room?.track?.name ? String(room.track.name) : '';
            if (ncmData.loggedIn) {
                if (playing) {
                    ncmText = '听歌中';
                    ncmTip = trackName ? `听歌中 · ${trackName}` : '一起听播放中';
                    ncmTone = 'is-active is-pulse';
                }
                else if (inRoom) {
                    ncmText = '在房';
                    ncmTip = trackName ? `在房待命 · ${trackName}` : '一起听房间待命';
                    ncmTone = 'is-ok';
                }
                else {
                    ncmText = '已登录';
                    ncmTip = ncmData.profile?.nickname ? `已登录 · ${ncmData.profile.nickname}` : '已登录空闲';
                    ncmTone = 'is-ok';
                }
            }
            const navNcm = document.getElementById('navNcmBadge');
            if (navNcm) {
                navNcm.textContent = !ncmData.loggedIn ? '扫码' : playing ? '听歌中' : inRoom ? '在房' : '空闲';
            }
        }
        else {
            const navNcmText = document.getElementById('navNcmBadge')?.textContent?.trim();
            if (navNcmText && navNcmText !== '扫码') {
                ncmText = navNcmText === '空闲' ? '已登录' : navNcmText;
                ncmTip = ncmText;
                ncmTone = navNcmText === '听歌中' ? 'is-active is-pulse' : 'is-ok';
            }
        }
        setOvChannelRowState('ovChNcmChip', 'ovChNcmDot', 'ovChNcmDetail', '网易云', ncmText, ncmTone, ncmTip);
        const activeCount = [biliTone, dyTone, wcTone, ncmTone].filter((t) => t !== 'is-idle').length;
        if (sumEl)
            sumEl.textContent = activeCount > 0 ? `${activeCount} / 4 活跃` : '均空闲';
    };
    renderAuxiliaryChannels();
}
function setOvCapSwitch(id, checked) {
    const el = document.getElementById(id);
    if (!el || el.__ovSaving)
        return;
    const next = Boolean(checked);
    if (el.checked !== next) {
        el.checked = next;
        el.setAttribute('aria-checked', String(next));
        window.__lgToggleEngine?.syncInput?.(el);
    }
}
function renderOverviewCapabilitiesCard(cfg, slangCfg) {
    if (!document.getElementById('ovCapabilitiesGrid'))
        return;
    const c = cfg && typeof cfg === 'object' ? cfg : {};
    const sc = slangCfg && typeof slangCfg === 'object' ? slangCfg : {};
    const stkOn = c.sticker?.enabled !== false;
    const stkPct = Math.round(Math.min(1, Math.max(0, Number(c.sticker?.sendProbability ?? 1))) * 100);
    setOvCapSwitch('ovCapToggleSticker', stkOn);
    const stkSub = document.getElementById('ovCapSubSticker');
    if (stkSub)
        stkSub.textContent = stkOn ? `已开启 · 频率 ${stkPct}%` : '已关闭';
    const kmOn = c.kaomoji?.enabled === true;
    const kmPct = Math.round(Math.min(1, Math.max(0, Number(c.kaomoji?.sendProbability ?? 0.3))) * 100);
    setOvCapSwitch('ovCapToggleKaomoji', kmOn);
    const kmSub = document.getElementById('ovCapSubKaomoji');
    if (kmSub)
        kmSub.textContent = kmOn ? `已开启 · 频率 ${kmPct}%` : '已关闭';
    const ttsOn = c.voice?.tts?.enabled === true;
    const ttsEngine = String(c.voice?.tts?.engine || 'edge');
    const ttsAuto = Boolean(c.voice?.tts?.spontaneousSpeak === true ||
        (Number(c.smartChime?.privateAutoVoiceProb) || 0) > 0 ||
        (Number(c.smartChime?.groupAutoVoiceProb) || 0) > 0);
    setOvCapSwitch('ovCapToggleTts', ttsOn);
    const ttsSub = document.getElementById('ovCapSubTts');
    if (ttsSub)
        ttsSub.textContent = ttsOn ? `已开启 · ${ttsEngine}${ttsAuto ? ' · 自主开口' : ''}` : '已关闭';
    const paOn = c.proactive?.enabled === true;
    const paMin = Math.max(1, Math.round((Number(c.proactive?.checkIntervalMinMs) || 1800000) / 60000));
    const paMax = Math.max(paMin, Math.round((Number(c.proactive?.checkIntervalMaxMs) || 5400000) / 60000));
    setOvCapSwitch('ovCapToggleProactive', paOn);
    const paSub = document.getElementById('ovCapSubProactive');
    if (paSub)
        paSub.textContent = paOn ? `已开启 · 每 ${paMin}~${paMax} 分` : '已关闭';
    const slangOn = Boolean(sc.enabled !== false && (sc.autoExtract || sc.autoResearch));
    setOvCapSwitch('ovCapToggleSlang', slangOn);
    const slangSub = document.getElementById('ovCapSubSlang');
    if (slangSub)
        slangSub.textContent = slangOn ? '已开启 · 自动学习群聊黑话' : '已关闭';
    const ownerPaOn = c.proactive?.ownerPrivateEnabled === true;
    setOvCapSwitch('ovCapToggleProactiveOwner', ownerPaOn);
    const ownerPaSub = document.getElementById('ovCapSubProactiveOwner');
    if (ownerPaSub)
        ownerPaSub.textContent = ownerPaOn ? '已开启 · 主人私聊冷场搭话' : '已关闭';
    const fcOn = c.factCheck?.enabled === true;
    setOvCapSwitch('ovCapToggleFactCheck', fcOn);
    const fcSub = document.getElementById('ovCapSubFactCheck');
    if (fcSub)
        fcSub.textContent = fcOn ? '已开启 · 联网核验辟谣' : '已关闭';
    const burstOn = c.send?.burstEnabled === true;
    setOvCapSwitch('ovCapToggleBurst', burstOn);
    const burstSub = document.getElementById('ovCapSubBurst');
    if (burstSub)
        burstSub.textContent = burstOn ? '已开启 · 拟人分条发送' : '已关闭';
}
function bindOverviewCapabilitiesToggles(speech) {
    const specs = [
        {
            id: 'ovCapToggleSticker',
            label: '表情包',
            syncEl: 'v2StickerEnabled',
            makeBody: (on) => ({ sticker: { enabled: on }, activePreset: '' }),
        },
        {
            id: 'ovCapToggleKaomoji',
            label: '颜文字',
            syncEl: 'kaomojiEnabled',
            makeBody: (on) => ({ kaomoji: { enabled: on }, activePreset: '' }),
        },
        speech,
        {
            id: 'ovCapToggleProactive',
            label: '群聊冒泡',
            syncEl: 'v2ProactiveEnabled',
            makeBody: (on) => ({ proactive: { enabled: on }, activePreset: '' }),
        },
        {
            id: 'ovCapToggleProactiveOwner',
            label: '私聊主动搭话',
            syncEl: 'v2ProactiveOwnerPrivate',
            makeBody: (on) => ({ proactive: { ownerPrivateEnabled: on }, activePreset: '' }),
        },
        {
            id: 'ovCapToggleFactCheck',
            label: '基米求真',
            syncEl: 'v2FcEnabled',
            makeBody: (on) => ({ factCheck: { enabled: on }, activePreset: '' }),
        },
        {
            id: 'ovCapToggleBurst',
            label: '多条连发',
            syncEl: 'v2BurstEnabled',
            makeBody: (on) => ({ send: { burstEnabled: on }, activePreset: '' }),
        },
    ];
    for (const s of specs) {
        const el = document.getElementById(s.id);
        if (!el || el.__ovBound)
            continue;
        el.__ovBound = true;
        el.addEventListener('change', async function () {
            const on = Boolean(this.checked);
            this.__ovSaving = true;
            this.disabled = true;
            try {
                const r = await api('/api/socialV2/config', 'POST', s.makeBody(on));
                if (!r || !r.ok)
                    throw new Error(r?.error || '保存失败');
                if (r.config)
                    __ovLastSocialV2Config = r.config;
                const formEl = document.getElementById(s.syncEl);
                if (formEl)
                    formEl.checked = on;
                if (s.id === 'ovCapToggleTts' && on) {
                    for (const sel of ['#v2TtsAllowSpeakTool', '#v2Tools [data-v2-tool="sendVoice"]']) {
                        const auxEl = document.querySelector(sel);
                        if (auxEl) {
                            auxEl.checked = true;
                            window.__lgToggleEngine?.syncInput?.(auxEl);
                        }
                    }
                }
                renderOverviewPresetTile(__ovLastSocialV2Config, Boolean(lastKnownStatus?.socialV2Paused), {
                    slang: __ovLastSocialV2Slang,
                    wakeHourly: __ovLastWakeHourly,
                });
                renderOverviewCapabilitiesCard(__ovLastSocialV2Config, __ovLastSocialV2Slang);
                if (typeof renderV2FeatureHub === 'function')
                    renderV2FeatureHub();
                if (typeof showConsoleToast === 'function') {
                    showConsoleToast(`${on ? '✅ 已开启' : '⏸ 已关闭'}「${s.label}」`);
                }
            }
            catch (err) {
                this.checked = !on;
                this.setAttribute('aria-checked', String(!on));
                window.__lgToggleEngine?.syncInput?.(this);
                if (typeof showConsoleToast === 'function') {
                    showConsoleToast('❌ 切换失败：' + (err?.message ?? err));
                }
            }
            finally {
                this.__ovSaving = false;
                this.disabled = false;
            }
        });
    }
    const slangEl = document.getElementById('ovCapToggleSlang');
    if (slangEl && !slangEl.__ovBound) {
        slangEl.__ovBound = true;
        slangEl.addEventListener('change', async function () {
            const on = Boolean(this.checked);
            this.__ovSaving = true;
            this.disabled = true;
            try {
                const r = await api('/api/slang/config', 'POST', { enabled: on, autoExtract: on, autoResearch: on });
                if (!r || !r.ok)
                    throw new Error(r?.error || '保存失败');
                __ovLastSocialV2Slang = {
                    ...(__ovLastSocialV2Slang || {}),
                    ...(r.config || { enabled: on, autoExtract: on, autoResearch: on }),
                };
                for (const [fid, val] of [
                    ['slangEnabled', on],
                    ['slangAutoExtract', on],
                    ['slangAutoResearch', on],
                ]) {
                    const fe = document.getElementById(fid);
                    if (fe)
                        fe.checked = val;
                }
                if (typeof window.syncV2HubSlangCfg === 'function')
                    window.syncV2HubSlangCfg(__ovLastSocialV2Slang);
                renderOverviewPresetTile(__ovLastSocialV2Config, Boolean(lastKnownStatus?.socialV2Paused), {
                    slang: __ovLastSocialV2Slang,
                    wakeHourly: __ovLastWakeHourly,
                });
                renderOverviewCapabilitiesCard(__ovLastSocialV2Config, __ovLastSocialV2Slang);
                if (typeof showConsoleToast === 'function') {
                    showConsoleToast(`${on ? '✅ 已开启' : '⏸ 已关闭'}「黑话学习」`);
                }
            }
            catch (err) {
                this.checked = !on;
                this.setAttribute('aria-checked', String(!on));
                window.__lgToggleEngine?.syncInput?.(this);
                if (typeof showConsoleToast === 'function') {
                    showConsoleToast('❌ 切换失败：' + (err?.message ?? err));
                }
            }
            finally {
                this.__ovSaving = false;
                this.disabled = false;
            }
        });
    }
}
async function updateOverviewCards(status, { force = false } = {}) {
    const paused = Boolean(status?.socialV2Paused);
    if (__ovLastSocialV2Config) {
        renderOverviewPresetTile(__ovLastSocialV2Config, paused, {
            slang: __ovLastSocialV2Slang,
            wakeHourly: __ovLastWakeHourly,
        });
        renderOverviewCapabilitiesCard(__ovLastSocialV2Config, __ovLastSocialV2Slang);
    }
    renderOverviewMemoryTile(__ovLastMemOverview);
    renderOverviewChannelsTile(status, __ovLastDouyinStatus, __ovLastNcmStatus);
    const now = Date.now();
    if (__ovExtrasInFlight || document.hidden)
        return;
    if (!force && __ovExtrasFetchAt > 0 && now - __ovExtrasFetchAt < 15_000)
        return;
    __ovExtrasFetchAt = now;
    __ovExtrasInFlight = true;
    try {
        const [cfgSettled, dySettled, ncmSettled, memSettled] = await Promise.allSettled([
            api('/api/socialV2/config'),
            api('/api/douyin/status'),
            api('/api/ncm/status'),
            api('/api/memory-v2/overview'),
        ]);
        if (cfgSettled.status === 'fulfilled' && cfgSettled.value?.config) {
            __ovLastSocialV2Config = cfgSettled.value.config;
            if (cfgSettled.value.slang)
                __ovLastSocialV2Slang = cfgSettled.value.slang;
            if (cfgSettled.value.wakeHourly)
                __ovLastWakeHourly = cfgSettled.value.wakeHourly;
            renderOverviewPresetTile(__ovLastSocialV2Config, Boolean(lastKnownStatus?.socialV2Paused), {
                slang: __ovLastSocialV2Slang,
                wakeHourly: __ovLastWakeHourly,
            });
            renderOverviewCapabilitiesCard(__ovLastSocialV2Config, __ovLastSocialV2Slang);
            renderClientLsSpeedupPanel(lastKnownStatus?.observability?.clientLsSpeedup || null, __ovLastSocialV2Config);
        }
        if (dySettled.status === 'fulfilled' && dySettled.value?.ok) {
            __ovLastDouyinStatus = dySettled.value;
        }
        if (ncmSettled.status === 'fulfilled' && ncmSettled.value?.ok) {
            __ovLastNcmStatus = ncmSettled.value;
        }
        if (memSettled.status === 'fulfilled' && memSettled.value?.ok) {
            __ovLastMemOverview = memSettled.value;
            renderOverviewMemoryTile(__ovLastMemOverview);
        }
        renderOverviewChannelsTile(lastKnownStatus || status, __ovLastDouyinStatus, __ovLastNcmStatus);
    }
    finally {
        __ovExtrasInFlight = false;
    }
}
