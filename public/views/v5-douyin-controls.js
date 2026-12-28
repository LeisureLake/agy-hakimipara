douyinField('dyOpenBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const orig = this.textContent;
    this.textContent = '⏳ 正在启动浏览器…';
    setDouyinFeedback('pending', `⏳ ${nowTimeStr()} 正在拉起专用抖音浏览器…`);
    try {
        const r = await api('/api/douyin/open', 'POST', { pauseOnOpen: true });
        if (r?.ok) {
            if (r.previewBase64)
                renderDouyinPreviewFrame(r.previewBase64, r.mimeType);
            setDouyinFeedback('ok', `🌐 ${nowTimeStr()} 已打开专用抖音浏览器（入口视频默认暂停）`);
            showConsoleToast('🌐 已打开专用抖音浏览器（入口视频默认暂停，请按需扫码登录）');
            await refreshDouyinAdmin({ fillForm: false });
        }
        else {
            setDouyinFeedback('err', `❌ ${nowTimeStr()} 打开失败：${r?.error || '未知错误'}`);
            showConsoleToast('❌ ' + (r?.error || '打开失败'));
        }
    }
    catch (err) {
        setDouyinFeedback('err', `❌ ${nowTimeStr()} 打开异常：${err?.message ?? err}`);
        showConsoleToast('❌ ' + (err?.message ?? err));
    }
    finally {
        this.disabled = false;
        this.textContent = orig;
    }
});
douyinField('dyCloseBtn')?.addEventListener('click', async function () {
    const epoch = beginDouyinWatchAction();
    this.disabled = true;
    try {
        await api('/api/douyin/close', 'POST', {});
        if (epoch !== dyWatchEpoch)
            return;
        setDouyinFeedback('warn', `⏹ ${nowTimeStr()} 已关闭专用抖音浏览器`);
        showConsoleToast('⏹ 已关闭专用抖音浏览器');
        await refreshDouyinAdmin({ fillForm: false });
    }
    finally {
        this.disabled = false;
    }
});
douyinField('dyPrevBtn')?.addEventListener('click', function () {
    void runDouyinAction('previous', {}, this);
});
douyinField('dyPlayBtn')?.addEventListener('click', function () {
    void runDouyinAction('play', {}, this);
});
douyinField('dyPauseBtn')?.addEventListener('click', function () {
    void runDouyinAction('pause', {}, this);
});
douyinField('dyNextBtn')?.addEventListener('click', function () {
    void runDouyinAction('next', {}, this);
});
douyinField('dyMuteToggleBtn')?.addEventListener('click', function () {
    void runDouyinAction(dyLastMuted ? 'unmute' : 'mute', {}, this);
});
douyinField('dyObserveBtn')?.addEventListener('click', function () {
    void runDouyinAction('observe', { seconds: 3, frames: 6 }, this);
});
douyinField('dyListenBtn')?.addEventListener('click', function () {
    void runDouyinAction('listen', { seconds: 8 }, this);
});
douyinField('dyMinimizeBtn')?.addEventListener('click', function () {
    void runDouyinAction('minimize', {}, this);
});
douyinField('dyRestoreBtn')?.addEventListener('click', function () {
    void runDouyinAction('restore', {}, this);
});
douyinField('dySnapFrameBtn')?.addEventListener('click', () => void pullDouyinLiveFrame({ silent: false }));
douyinField('dySearchBtn')?.addEventListener('click', function () {
    const q = douyinField('dySearchInput')?.value?.trim() || '';
    if (!q) {
        showConsoleToast('请输入搜索关键词');
        return;
    }
    void runDouyinAction('search', { query: q }, this);
});
douyinField('dyOpenLiveBtn')?.addEventListener('click', function () {
    const url = douyinField('dyLiveUrlInput')?.value?.trim() || '';
    if (!url) {
        showConsoleToast('请先粘贴抖音或 B 站直播间链接');
        return;
    }
    void runDouyinAction('open_live', { url }, this);
});
douyinField('dyLiveUrlInput')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
        ev.preventDefault();
        douyinField('dyOpenLiveBtn')?.click();
    }
});
douyinField('dySaveCfgBtn')?.addEventListener('click', function () {
    void saveDouyinConfig(this);
});
douyinField('dySaveSocialBtn')?.addEventListener('click', function () {
    void saveDouyinConfig(this);
});
douyinField('dyLoadContactsBtn')?.addEventListener('click', function () {
    void runDouyinAction('contacts', {}, this);
});
douyinField('dyPollChatBtn')?.addEventListener('click', function () {
    void runDouyinAction('poll_chat', {}, this);
});
douyinField('dyClearPauseBtn')?.addEventListener('click', async function () {
    await runDouyinAction('clear_pause', {}, this);
});
douyinField('dyTestForwardBtn')?.addEventListener('click', function () {
    const recipientName = douyinField('dyTestFriendInput')?.value?.trim() || '';
    if (!recipientName) {
        showConsoleToast('请先填写白名单好友昵称');
        return;
    }
    void runDouyinAction('forward', { recipientName }, this);
});
douyinField('dyTestSparkBtn')?.addEventListener('click', function () {
    const recipientName = douyinField('dyTestFriendInput')?.value?.trim() || '';
    const text = douyinField('dyTestSparkText')?.value?.trim() || '';
    if (!recipientName) {
        showConsoleToast('请先填写白名单好友昵称');
        return;
    }
    void runDouyinAction('spark', { recipientName, text }, this);
});
douyinField('dyTestCommentBtn')?.addEventListener('click', function () {
    const text = douyinField('dyTestCommentInput')?.value?.trim() || '';
    if (!text) {
        showConsoleToast('请先填写公开评论内容');
        return;
    }
    void runDouyinAction('comment', { text }, this);
});
douyinField('dyReportBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    try {
        const r = await api('/api/douyin/report/generate', 'POST', {});
        const box = douyinField('dyReportBox');
        if (r?.ok && r.report && box) {
            box.textContent = r.report.markdown || '';
            box.hidden = false;
            setDouyinFeedback('ok', `📝 ${nowTimeStr()} 已生成今日观看日报（共 ${r.report.count || 0} 条记录）`);
            showConsoleToast(`📝 已生成今日观看日报（共 ${r.report.count || 0} 条记录）`);
        }
    }
    finally {
        this.disabled = false;
    }
});
