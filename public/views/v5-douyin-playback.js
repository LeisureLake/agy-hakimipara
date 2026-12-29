function renderDouyinSocialStatus(watch, cfg, ledger) {
    const chatPollerBadge = douyinField('dyChatPollerBadge');
    if (chatPollerBadge) {
        const cp = watch.chatPoller || {};
        if (cfg.enabled && cfg.allowAutoReply && cp.running) {
            chatPollerBadge.textContent = `🟢 私信聊天监听中 (${cfg.replyPollIntervalSec ?? 25}s)`;
            chatPollerBadge.className = 'pill g';
        }
        else if (cfg.allowAutoReply && ledger.pausedReason) {
            chatPollerBadge.textContent = '⚠️ 私信监听已熔断';
            chatPollerBadge.className = 'pill y';
        }
        else if (cfg.allowAutoReply) {
            chatPollerBadge.textContent = '⏸ 私信监听待命中（请填白名单）';
            chatPollerBadge.className = 'pill y';
        }
        else {
            chatPollerBadge.textContent = '⏹ 私信监听：已关闭';
            chatPollerBadge.className = 'pill';
        }
    }
    const pauseBadge = douyinField('dySocialPauseBadge');
    const clearPauseBtn = douyinField('dyClearPauseBtn');
    if (pauseBadge) {
        if (ledger.pausedReason) {
            pauseBadge.textContent = '⚠️ 已熔断暂停';
            pauseBadge.className = 'pill y';
        }
        else {
            pauseBadge.textContent = '账本正常';
            pauseBadge.className = 'pill g';
        }
    }
    if (clearPauseBtn) {
        clearPauseBtn.hidden = !ledger.pausedReason;
    }
    const ledgerBox = douyinField('dyLedgerSummary');
    if (ledgerBox) {
        const lines = [
            `<b>今日账本 (${esc(ledger.dateStr || '--')})：</b>` +
                `转发 ${ledger.forwards || 0}/${cfg.dailyForwardLimit ?? 3} · ` +
                `续火花 ${ledger.sparks || 0}/${cfg.dailySparkLimit ?? 2} · ` +
                `私信回复 ${ledger.replies || 0}/${cfg.dailyReplyLimit ?? 20} · ` +
                `公开评论 ${ledger.comments || 0}/${cfg.dailyCommentLimit ?? 5}（累计已评 ${ledger.commentedCount || 0} 条视频）`,
        ];
        if (ledger.pausedReason) {
            lines.push(`<div class="apple-fg-amber">⚠️ 熔断原因：${esc(ledger.pausedReason)}</div>`);
        }
        const recs = Array.isArray(ledger.records) ? ledger.records.slice(0, 5) : [];
        if (recs.length) {
            lines.push('<div class="meta">最近外发：' +
                recs
                    .map((r) => {
                    const who = r.recipient || r.videoId || '';
                    return `${esc(r.type)}:${esc(who)}`;
                })
                    .join(' | ') +
                '</div>');
        }
        ledgerBox.innerHTML = lines.join('');
    }
}
function renderDouyinHistory(watch) {
    const intBox = douyinField('dyInterestsBox');
    if (intBox) {
        const interests = Array.isArray(watch.interests) ? watch.interests : [];
        intBox.innerHTML = interests.length
            ? `<b>兴趣画像：</b>${interests.map((it) => `<span class="mem-tag-chip">${esc(it.topic)} (${it.score})</span>`).join(' ')}`
            : '暂无积累兴趣标签，观看后自动根据停留与点评沉淀。';
    }
    const histBox = douyinField('dyHistoryList');
    if (histBox) {
        const hist = Array.isArray(watch.history) ? watch.history : [];
        histBox.innerHTML = hist.length
            ? hist
                .map((h) => {
                const t = h.ts ? new Date(h.ts).toLocaleTimeString('zh-CN', { hour12: false }) : '';
                const sig = h.signal === 'like' ? '👍' : h.signal === 'dislike' ? '⏭️' : '👀';
                return `<div style="padding:6px 0;border-bottom:1px solid rgba(148,163,184,0.16)"><div>${sig} <b>${esc(h.title)}</b>${h.author ? ` · ${esc(h.author)}` : ''} <span class="meta">${esc(t)}</span></div>${h.comment ? `<div class="meta">感想：${esc(h.comment)}</div>` : ''}${h.url ? `<div class="meta">${esc(h.url)}</div>` : ''}</div>`;
            })
                .join('')
            : '<span class="meta">暂无观看记录</span>';
    }
}
function renderDouyinButtons(rt, connected, hasVid, paused, muted) {
    const playBtn = douyinField('dyPlayBtn');
    const pauseBtn = douyinField('dyPauseBtn');
    const muteBtn = douyinField('dyMuteToggleBtn');
    const minBtn = douyinField('dyMinimizeBtn');
    const setBtnLabelKeepSvg = (btn, text) => {
        if (!btn)
            return;
        const svg = btn.querySelector('svg.lg-sf-ico');
        if (svg) {
            const clone = svg.cloneNode(true);
            btn.textContent = '';
            btn.append(clone, document.createTextNode(text));
        }
        else {
            btn.textContent = text;
        }
    };
    if (playBtn) {
        const isPlaying = Boolean(connected && hasVid && !paused);
        setBtnLabelKeepSvg(playBtn, isPlaying ? '播放中' : '播放');
        playBtn.classList.toggle('is-active', isPlaying);
        playBtn.style.borderColor = '';
        playBtn.style.background = '';
    }
    if (pauseBtn) {
        const isPausedState = Boolean(connected && hasVid && paused);
        setBtnLabelKeepSvg(pauseBtn, isPausedState ? '已暂停' : '暂停');
        pauseBtn.classList.toggle('is-active', isPausedState);
        pauseBtn.style.borderColor = '';
        pauseBtn.style.background = '';
    }
    if (muteBtn) {
        setBtnLabelKeepSvg(muteBtn, muted ? '已静音' : '静音切换');
        muteBtn.classList.toggle('is-active', muted);
    }
    if (minBtn) {
        minBtn.textContent = rt?.windowState === 'minimized' ? '已最小化' : '静默最小化';
    }
}
function showDouyinActionResult(action, label, res, titleSuffix, timeSuffix) {
    if (action === 'next') {
        flashMonitorCenterIcon('⏭');
        setDouyinFeedback('ok', `⏭ ${nowTimeStr()} 已切换到下一条${titleSuffix}${timeSuffix}`);
        showConsoleToast(`⏭ 已切到下一条${titleSuffix}`);
    }
    else if (action === 'previous') {
        flashMonitorCenterIcon('⏮');
        setDouyinFeedback('ok', `⏮ ${nowTimeStr()} 已切换到上一条${titleSuffix}${timeSuffix}`);
        showConsoleToast(`⏮ 已切回上一条${titleSuffix}`);
    }
    else if (action === 'mute' || action === 'unmute') {
        const [icon, feedback, toast] = action === 'mute'
            ? ['🔇', '已将视频静音', '已静音']
            : ['🔊', '已恢复视频声音', '已取消静音'];
        flashMonitorCenterIcon(icon);
        setDouyinFeedback('ok', `${icon} ${nowTimeStr()} ${feedback}${titleSuffix}`);
        showConsoleToast(`${icon} ${toast}`);
    }
    else if (action === 'observe' && res.storyboardBase64) {
        const frameCount = res.frameCount || 1;
        const sbWrap = douyinField('dyStoryboardWrap');
        const sbImg = douyinField('dyStoryboardImg');
        const sbCap = douyinField('dyStoryboardCaption');
        if (sbWrap && sbImg) {
            sbImg.src = `data:${res.mimeType || 'image/jpeg'};base64,${res.storyboardBase64}`;
            if (sbCap)
                sbCap.textContent = `${nowTimeStr()} 抓取 ${frameCount} 格${res.fallbackScreenshot ? '（页面截图兜底）' : '（视频故事板）'}`;
            sbWrap.hidden = false;
        }
        renderDouyinPreviewFrame(res.storyboardBase64, res.mimeType);
        setDouyinFeedback('ok', `📸 ${nowTimeStr()} 已抓取 ${frameCount} 格故事板画面${titleSuffix}`);
        showConsoleToast(`📸 已抓取 ${frameCount} 格故事板`);
    }
    else if (action === 'listen') {
        renderDouyinAudioResult(res);
        setDouyinFeedback('ok', `🔊 ${nowTimeStr()} 已录制 ${res.durationSec || 8} 秒原声音轨落盘 (${Math.max(1, Math.round((res.bytes || 0) / 1024))} KB)`);
        showConsoleToast('🔊 音轨已录制落盘，可供 Gemini 原生收听');
    }
    else if (action === 'minimize') {
        setDouyinFeedback('ok', `🔽 ${nowTimeStr()} 专用浏览器已静默最小化（仍可在右侧实时画面中监看）`);
        showConsoleToast('🔽 已静默最小化专用浏览器窗口');
    }
    else if (action === 'restore') {
        setDouyinFeedback('ok', `🔼 ${nowTimeStr()} 已还原专用浏览器窗口到桌面`);
        showConsoleToast('🔼 已还原专用浏览器窗口');
    }
    else if (action === 'contacts') {
        const hint = douyinField('dyContactsHint');
        const contacts = Array.isArray(res.contacts) ? res.contacts : [];
        if (hint) {
            hint.innerHTML = contacts.length
                ? '<b>可见联系人（点击添加到白名单）：</b>' +
                    contacts
                        .map((name) => `<button type="button" class="small" style="margin:2px 4px 2px 0" data-dy-add-friend="${esc(name)}">+ ${esc(name)}</button>`)
                        .join('')
                : '未在当前页面读到私信联系人，请先在专用浏览器中登录并打开私信列表。';
            hint.querySelectorAll('[data-dy-add-friend]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const input = douyinField('dyAllowedFriends');
                    if (!input)
                        return;
                    const cur = String(input.value || '')
                        .split(/[,，\n]+/)
                        .map((s) => s.trim())
                        .filter(Boolean);
                    const name = btn.dataset.dyAddFriend || '';
                    if (name && !cur.includes(name) && cur.length < 10) {
                        cur.push(name);
                        input.value = cur.join(', ');
                    }
                });
            });
        }
        setDouyinFeedback('ok', `📋 ${nowTimeStr()} 读取到 ${contacts.length} 位可见联系人`);
        showConsoleToast(`📋 读取到 ${contacts.length} 位可见联系人`);
    }
    else if (action === 'search' && res.results) {
        const box = douyinField('dySearchResults');
        const list = res.results;
        if (box) {
            box.innerHTML = list.length
                ? list
                    .slice(0, 6)
                    .map((item) => `<div style="margin-top:4px"><button type="button" class="small" data-dy-open-idx="${item.index}">打开</button> ${esc(item.title)}</div>`)
                    .join('')
                : '未找到可见视频结果，请确认专用浏览器已完成抖音登录/验证。';
            box.querySelectorAll('[data-dy-open-idx]').forEach((btn) => {
                btn.addEventListener('click', () => void runDouyinAction('open_video', { index: Number(btn.dataset.dyOpenIdx) }, btn));
            });
        }
        setDouyinFeedback('ok', `🔎 ${nowTimeStr()} 搜索完成，找到 ${list.length} 条可见视频`);
        showConsoleToast(`🔎 找到 ${list.length} 条视频`);
    }
    else if (action === 'open_live') {
        const platText = (res.platform || res.state?.livePlatform) === 'bilibili' ? 'B站直播' : '抖音直播';
        const roomId = res.roomId || res.state?.liveRoomId;
        const roomSuffix = roomId ? ` #${roomId}` : '';
        setDouyinFeedback('ok', `📡 ${nowTimeStr()} 已只读进入${platText}${roomSuffix}${titleSuffix}`);
        showConsoleToast(`📡 已只读进入${platText}${roomSuffix}`);
        dyLastConnected = true;
        dyLastPaused = res.state?.paused !== false;
        setTimeout(() => {
            kickDouyinLiveSync();
        }, 80);
    }
    else if (action === 'poll_chat') {
        const scanned = res.scanned || 0;
        const handled = res.handled || 0;
        const msg = res.connected === false
            ? `ℹ️ ${nowTimeStr()} 专用浏览器尚未连接，跳过本次私信巡检`
            : `🔎 ${nowTimeStr()} 巡检完成：命中 ${scanned} 条未读，触发回复 ${handled} 条`;
        setDouyinFeedback('ok', msg);
        showConsoleToast(res.connected === false
            ? '专用浏览器未开启'
            : `🔎 命中 ${scanned} 条未读 / 回复 ${handled} 条`);
    }
    else {
        setDouyinFeedback('ok', `✅ ${nowTimeStr()} 「${label}」执行成功`);
        showConsoleToast(`✅ ${label}完成`);
    }
}
