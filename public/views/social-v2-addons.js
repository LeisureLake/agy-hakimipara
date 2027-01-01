// ── 发言模式扩展二级页与玩法插件（音乐点歌 / TRPG 骰娘 / 基米求真 / QQ 空间，自 social-v2.js 拆分解耦） ──
// ── 网易云 / QQ 音乐听歌与点歌 · 独立二级设置页 ─────────────────────────────
function formatSheetAttrSummary(card = {}) {
    const attrPairs = Object.entries(card.attrs || {}).map(([k, v]) => `${k}:${v}`);
    const macroPairs = Object.entries(card.macros || {}).map(([k, v]) => `&${k}=${v}`);
    const merged = [...attrPairs, ...macroPairs];
    return merged.length ? merged.join(' · ') : '（空卡）';
}
const TRPG_SPEAKER_PALETTE = [
    '#2563eb',
    '#059669',
    '#d97706',
    '#7c3aed',
    '#db2777',
    '#0891b2',
    '#4f46e5',
    '#b45309',
];
function pickTrpgSpeakerColor(name = '') {
    let h = 0;
    const s = String(name || '');
    for (let i = 0; i < s.length; i += 1)
        h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    return TRPG_SPEAKER_PALETTE[Math.abs(h) % TRPG_SPEAKER_PALETTE.length];
}
// ── QQ 空间物理级分组热插拔面板控制 ──────────────────────────────────────────
let __qzFormHydrated = false;
let __qzCookieDirty = false;
let __qzEditSeq = 0;
function renderQzoneBadges(data) {
    const cfg = data.config || {};
    const cred = data.credential || {};
    const mcpBadge = document.getElementById('qzMcpBadge');
    if (mcpBadge) {
        const active = Boolean(data.mcpToolActive ?? cfg.enabled);
        mcpBadge.textContent = active ? '🟢 MCP：已挂载 qq_qzone' : '⏸ MCP：物理卸载 (0 Schema)';
        mcpBadge.className = active ? 'pill g' : 'pill';
    }
    const authBadge = document.getElementById('qzAuthBadge');
    if (authBadge) {
        authBadge.textContent = cred.ready
            ? `🔑 凭据就绪 (${cred.uin || cred.mode || 'ok'})`
            : `凭据通道：${cfg.cookieMode || 'onebot'}`;
        authBadge.className = cred.ready ? 'pill g' : 'pill';
    }
}
function renderQzoneEngineLimits(cliOnly = false, cliMedia = false) {
    const notice = document.getElementById('qzCliOnlyNotice');
    if (notice) {
        notice.hidden = !cliOnly;
        notice.textContent = cliMedia
            ? '主模型撰写和巡检通过本机 agy-cli 运行。请确认已登录，原生配图还需 image-generator，失败时沿用已选策略。'
            : '当前空间 CLI 功能不可用。请检查桥接版本、任务目录和机器人接入中的 agy CLI 路径。旧选项可取消。';
    }
    for (const id of ['qzPostAgent', 'qzPostNativeImage', 'qzBrowseMain']) {
        const field = document.getElementById(id);
        if (!field)
            continue;
        // Existing opt-ins must stay visible and revocable on a CLI-only server.
        field.disabled = cliOnly && !cliMedia && !field.checked;
        if (cliOnly)
            field.setAttribute('aria-describedby', 'qzCliOnlyNotice');
        else
            field.removeAttribute('aria-describedby');
        window.__lgToggleEngine?.syncInput?.(field);
    }
}
function renderQzoneSnapshot(data = {}, { fillForm = false } = {}) {
    const cfg = data.config || {};
    const ledger = data.ledger || {};
    renderQzoneBadges(data);
    const clearBtn = document.getElementById('qzClearPauseBtn');
    if (clearBtn)
        clearBtn.hidden = !ledger.pausedReason;
    const sumEl = document.getElementById('qzLedgerSummary');
    if (sumEl) {
        const pausePart = ledger.pausedReason ? ` · ⚠️ 熔断：${ledger.pausedReason}` : '';
        sumEl.textContent = `今日账本 (${ledger.dateStr || '-'})：说说 ${ledger.posts ?? 0}/${cfg.dailyPostLimit ?? 3} · 互动 ${ledger.interactions ?? 0}/${cfg.dailyInteractLimit ?? 20} · 已刷动态 ${ledger.browsedCount ?? 0}（去重池 ${ledger.seenCount ?? 0}）· 日程定时已发：${ledger.autoPostedToday ? '是' : '否'}${pausePart}`;
    }
    if (fillForm) {
        if (typeof window !== 'undefined')
            window.__qzHydratingForm = true;
        try {
            const setChk = (id, v) => {
                const el = document.getElementById(id);
                if (el) {
                    el.checked = Boolean(v);
                    if (typeof window !== 'undefined')
                        window.__lgToggleEngine?.syncInput?.(el);
                }
            };
            const setVal = (id, v) => {
                const el = document.getElementById(id);
                if (el && v !== undefined)
                    el.value = String(v);
            };
            setChk('qzEnabled', cfg.enabled === true);
            setChk('qzAllowAutoSchedulePost', cfg.allowAutoSchedulePost === true);
            setChk('qzLinkStudioSelfie', cfg.linkStudioSelfie !== false);
            setVal('qzPostImageMode', cfg.postImageMode || (cfg.linkStudioSelfie === false ? 'none' : 'dynamic'));
            setChk('qzAutoBrowseEnabled', cfg.autoBrowseEnabled === true);
            setChk('qzFallbackLikeOnAuxError', cfg.fallbackLikeOnAuxError === true);
            setChk('qzRecordSightings', cfg.recordSightingsToSharedMemory !== false);
            setChk('qzReplyToCommentsEnabled', cfg.replyToCommentsEnabled === true);
            setVal('qzCookieMode', cfg.cookieMode || 'onebot');
            setVal('qzDailyPostLimit', cfg.dailyPostLimit ?? 3);
            setVal('qzMinPostIntervalMin', cfg.minPostIntervalMin ?? 30);
            setVal('qzDailyInteractLimit', cfg.dailyInteractLimit ?? 20);
            setChk('qzPostAgent', cfg.postAgent === true);
            setChk('qzPostNativeImage', cfg.postNativeImage === true);
            setChk('qzPostGalleryFallback', cfg.postGalleryFallback === true);
            setChk('qzPostSchedule', cfg.postSchedule !== false);
            setChk('qzPostPublic', cfg.postPublic === true);
            setChk('qzBrowseVision', cfg.browseVision === true);
            setChk('qzBrowseMain', cfg.browseMain === true);
            setVal('qzAutoPostHour', cfg.autoPostHour ?? 20);
            setVal('qzFriendFilterMode', cfg.friendFilterMode || 'all');
            setVal('qzInteractStrategy', cfg.interactStrategy || 'like_and_comment');
            setVal('qzCommentProbability', cfg.commentProbability ?? 0.35);
            setVal('qzBrowseActiveHours', cfg.browseActiveHours || '09:00-23:00');
            setVal('qzBrowseMinIntervalMin', cfg.browseMinIntervalMin ?? 30);
            setVal('qzBrowseMaxIntervalMin', cfg.browseMaxIntervalMin ?? 90);
            setVal('qzBrowseBatchSize', cfg.browseBatchSize ?? 5);
            setVal('qzMaxRepliesPerFeed', cfg.maxRepliesPerFeed ?? 2);
            setVal('qzFriendWhitelist', Array.isArray(cfg.friendWhitelist) ? cfg.friendWhitelist.join(', ') : cfg.friendWhitelist || '');
            setVal('qzFriendBlacklist', Array.isArray(cfg.friendBlacklist) ? cfg.friendBlacklist.join(', ') : cfg.friendBlacklist || '');
            setVal('qzManualCookie', cfg.manualCookie || '');
            setVal('qzWebhookUrl', cfg.webhookUrl || '');
            __qzFormHydrated = true;
            __qzCookieDirty = false;
        }
        finally {
            if (typeof window !== 'undefined')
                window.__qzHydratingForm = false;
        }
    }
    renderQzoneEngineLimits(data.cliOnly, data.cliMedia);
}
async function refreshQzoneBrowseHistory(selectedId, requestId) {
    return window.qzoneBrowseHistoryPanel?.refresh(selectedId, requestId);
}
async function loadQzoneStatus({ fillForm = false, verify = false } = {}) {
    const editSeq = __qzEditSeq;
    if (fillForm &&
        document.getElementById('section-v2-qzone')?.hidden === false &&
        (typeof currentV2AddonTab === 'undefined' || currentV2AddonTab === 'section-v2-qzone')) {
        void refreshQzoneBrowseHistory();
    }
    try {
        const r = await api(verify ? '/api/qzone/status?verify=1' : '/api/qzone/status');
        if (r?.ok)
            renderQzoneSnapshot(r, { fillForm: Boolean(fillForm && editSeq === __qzEditSeq) });
    }
    catch {
        globalThis.noteFallback?.('social-v2-addons:fallback:loadQzoneStatus.api');
    }
}
let __qzAutoSaveTimer = null;
function qzoneNumber(id, fallback) {
    const field = document.getElementById(id);
    return Number(field?.value ?? fallback);
}
async function saveQzoneConfigFromUi({ silentToast = false } = {}) {
    if (silentToast && (!__qzFormHydrated || document.getElementById('section-v2-qzone')?.hidden)) {
        return;
    }
    const saveBtn = document.getElementById('qzSaveConfigBtn');
    if (saveBtn)
        saveBtn.disabled = true;
    const msgEl = document.getElementById('qzStatusMsg');
    const editSeq = __qzEditSeq;
    try {
        const manualVal = document.getElementById('qzManualCookie')?.value ?? '';
        const maxRepliesRaw = document.getElementById('qzMaxRepliesPerFeed')?.value;
        const payload = {
            enabled: Boolean(document.getElementById('qzEnabled')?.checked),
            allowAutoSchedulePost: Boolean(document.getElementById('qzAllowAutoSchedulePost')?.checked),
            linkStudioSelfie: Boolean(document.getElementById('qzLinkStudioSelfie')?.checked),
            postImageMode: document.getElementById('qzPostImageMode')?.value || 'dynamic',
            autoBrowseEnabled: Boolean(document.getElementById('qzAutoBrowseEnabled')?.checked),
            fallbackLikeOnAuxError: Boolean(document.getElementById('qzFallbackLikeOnAuxError')?.checked),
            recordSightingsToSharedMemory: Boolean(document.getElementById('qzRecordSightings')?.checked),
            replyToCommentsEnabled: Boolean(document.getElementById('qzReplyToCommentsEnabled')?.checked),
            cookieMode: document.getElementById('qzCookieMode')?.value || 'onebot',
            dailyPostLimit: qzoneNumber('qzDailyPostLimit', 3),
            minPostIntervalMin: qzoneNumber('qzMinPostIntervalMin', 30),
            dailyInteractLimit: qzoneNumber('qzDailyInteractLimit', 20),
            postAgent: document.getElementById('qzPostAgent')?.checked === true,
            postNativeImage: document.getElementById('qzPostNativeImage')?.checked === true,
            postGalleryFallback: document.getElementById('qzPostGalleryFallback')?.checked === true,
            postSchedule: document.getElementById('qzPostSchedule')?.checked === true,
            postPublic: document.getElementById('qzPostPublic')?.checked === true,
            browseVision: document.getElementById('qzBrowseVision')?.checked === true,
            browseMain: document.getElementById('qzBrowseMain')?.checked === true,
            autoPostHour: qzoneNumber('qzAutoPostHour', 20),
            friendFilterMode: document.getElementById('qzFriendFilterMode')?.value || 'all',
            interactStrategy: document.getElementById('qzInteractStrategy')?.value || 'like_and_comment',
            commentProbability: qzoneNumber('qzCommentProbability', 0.35),
            browseActiveHours: document.getElementById('qzBrowseActiveHours')?.value?.trim() ||
                '09:00-23:00',
            browseMinIntervalMin: qzoneNumber('qzBrowseMinIntervalMin', 30),
            browseMaxIntervalMin: qzoneNumber('qzBrowseMaxIntervalMin', 90),
            browseBatchSize: qzoneNumber('qzBrowseBatchSize', 5),
            maxRepliesPerFeed: maxRepliesRaw === '' || maxRepliesRaw === undefined ? 2 : Number(maxRepliesRaw),
            friendWhitelist: document.getElementById('qzFriendWhitelist')?.value?.trim() || '',
            friendBlacklist: document.getElementById('qzFriendBlacklist')?.value?.trim() || '',
            webhookUrl: document.getElementById('qzWebhookUrl')?.value?.trim() || '',
        };
        if (!silentToast || __qzCookieDirty || manualVal === '******') {
            payload.manualCookie = manualVal;
        }
        const r = await api('/api/qzone/config', 'POST', { config: payload });
        if (!r?.ok)
            throw new Error(r?.error || '保存失败');
        renderQzoneSnapshot(r, { fillForm: editSeq === __qzEditSeq });
        const refreshNote = r.mcpRefreshed ? '（MCP 热插拔已刷新）' : '';
        if (msgEl) {
            msgEl.textContent = `✅ 已自动保存${refreshNote}`;
            msgEl.className = 'meta ok';
        }
        if (typeof window !== 'undefined' && window.__lgAppleMotion?.showAutoSaveWhisper) {
            window.__lgAppleMotion.showAutoSaveWhisper('section-v2-qzone');
        }
        if (!silentToast || r.mcpRefreshed)
            showConsoleToast(`✅ QQ 空间配置已保存${refreshNote}`);
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = '❌ ' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
    finally {
        if (saveBtn)
            saveBtn.disabled = false;
    }
}
document.getElementById('qzManualCookie')?.addEventListener('keydown', () => {
    __qzCookieDirty = true;
});
document.getElementById('qzManualCookie')?.addEventListener('paste', () => {
    __qzCookieDirty = true;
});
document.getElementById('qzManualCookie')?.addEventListener('input', function () {
    if (typeof document !== 'undefined' && document.activeElement === this)
        __qzCookieDirty = true;
});
document.getElementById('qzSaveConfigBtn')?.addEventListener('click', function () {
    if (__qzAutoSaveTimer) {
        clearTimeout(__qzAutoSaveTimer);
        __qzAutoSaveTimer = null;
    }
    void saveQzoneConfigFromUi({ silentToast: false });
});
for (const id of [
    'qzEnabled',
    'qzAllowAutoSchedulePost',
    'qzLinkStudioSelfie',
    'qzPostImageMode',
    'qzAutoBrowseEnabled',
    'qzFallbackLikeOnAuxError',
    'qzRecordSightings',
    'qzReplyToCommentsEnabled',
    'qzCookieMode',
    'qzDailyPostLimit',
    'qzMinPostIntervalMin',
    'qzDailyInteractLimit',
    'qzPostAgent',
    'qzPostNativeImage',
    'qzPostGalleryFallback',
    'qzPostSchedule',
    'qzPostPublic',
    'qzBrowseVision',
    'qzBrowseMain',
    'qzAutoPostHour',
    'qzFriendFilterMode',
    'qzInteractStrategy',
    'qzCommentProbability',
    'qzBrowseActiveHours',
    'qzBrowseMinIntervalMin',
    'qzBrowseMaxIntervalMin',
    'qzBrowseBatchSize',
    'qzMaxRepliesPerFeed',
    'qzFriendWhitelist',
    'qzFriendBlacklist',
    'qzManualCookie',
    'qzWebhookUrl',
]) {
    document.getElementById(id)?.addEventListener('change', (ev) => {
        if (ev)
            ev.__v2AutoSaveHandled = true;
        if (typeof window !== 'undefined' && (window.__qzHydratingForm || window.__v2HydratingForm))
            return;
        if (!__qzFormHydrated || document.getElementById('section-v2-qzone')?.hidden)
            return;
        __qzEditSeq += 1;
        if (id === 'qzLinkStudioSelfie') {
            const modeEl = document.getElementById('qzPostImageMode');
            const chkEl = document.getElementById('qzLinkStudioSelfie');
            if (modeEl && chkEl) {
                if (!chkEl.checked)
                    modeEl.value = 'none';
                else if (modeEl.value === 'none')
                    modeEl.value = 'dynamic';
            }
        }
        else if (id === 'qzPostImageMode') {
            const modeEl = document.getElementById('qzPostImageMode');
            const chkEl = document.getElementById('qzLinkStudioSelfie');
            if (modeEl && chkEl)
                chkEl.checked = modeEl.value !== 'none';
        }
        if (id === 'qzManualCookie' && !__qzCookieDirty)
            return;
        if (__qzAutoSaveTimer)
            clearTimeout(__qzAutoSaveTimer);
        __qzAutoSaveTimer = setTimeout(() => {
            __qzAutoSaveTimer = null;
            void saveQzoneConfigFromUi({ silentToast: true });
        }, 300);
    });
}
document.getElementById('qzTestCookieBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const msgEl = document.getElementById('qzStatusMsg');
    try {
        const r = await api('/api/qzone/test-cookie', 'POST', {});
        if (!r?.ok)
            throw new Error(r?.error || '获取 Cookie 失败');
        if (msgEl) {
            msgEl.textContent = `✅ Cookie 有效 (QQ=${r.uin}, 来源=${r.source || r.mode})`;
            msgEl.className = 'meta ok';
        }
        await loadQzoneStatus({ fillForm: false });
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = '❌ ' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('qzListFriendFeedsBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const msgEl = document.getElementById('qzStatusMsg');
    try {
        const r = await api('/api/qzone/action', 'POST', {
            action: 'list_friend_feeds',
            count: 5,
            applyFilter: true,
        });
        if (!r?.ok)
            throw new Error(r?.error || '读取好友动态失败');
        const first = Array.isArray(r.feeds) && r.feeds[0]
            ? `最新：${r.feeds[0].nickname || r.feeds[0].uin}「${String(r.feeds[0].content || '').slice(0, 28)}」`
            : '暂无好友动态';
        if (msgEl) {
            msgEl.textContent = `已读取 ${r.feeds?.length ?? 0} 条好友动态（${first}）`;
            msgEl.className = 'meta ok';
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = String(err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
async function runQzoneBrowseNow() {
    const buttons = ['qzAutoBrowseNowBtn', 'qzHistoryBrowse']
        .map((id) => document.getElementById(id))
        .filter((b) => Boolean(b));
    if (buttons.some((button) => button.disabled))
        return;
    for (const button of buttons)
        button.disabled = true;
    const msgEl = document.getElementById('qzStatusMsg');
    const panel = window.qzoneBrowseHistoryPanel;
    panel?.status('正在刷空间，等待本轮互动完成…');
    let selectedId;
    let pendingId;
    try {
        pendingId = Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16).padStart(8, '0')).join('');
        const r = await api('/api/qzone/action', 'POST', { action: 'auto_browse_now', requestId: pendingId });
        // 同一请求直连重试仅返回回执，保留 pendingId 由 finally 接续查询。
        if (r?.receipt)
            return;
        selectedId = r?.historyRunId;
        if (r?.ok || r?.skipped || r?.statusCode === 409 || selectedId)
            pendingId = null;
        if (!r?.ok)
            throw new Error(r?.error || '试刷好友动态失败');
        const message = `已巡逻 ${r.inspected ?? 0} 条动态（点赞 ${r.liked ?? 0}，评论 ${r.commented ?? 0}）` +
            (r.paused ? '，触发风控，已暂停' : '');
        if (msgEl) {
            msgEl.textContent = message;
            msgEl.className = r.paused ? 'meta err' : 'meta ok';
        }
        panel?.status(message + (selectedId ? '' : '，本轮未新增历史'), r.paused);
    }
    catch (err) {
        const message = pendingId ? '本次结果未确认，请查看围观面板。' : String(err?.message ?? err);
        if (msgEl) {
            msgEl.textContent = message;
            msgEl.className = 'meta err';
        }
        panel?.status(message, true);
    }
    finally {
        try {
            if (selectedId || pendingId) {
                const matched = await refreshQzoneBrowseHistory(selectedId, pendingId);
                if (pendingId && matched && msgEl) {
                    msgEl.textContent = '已找到本次试刷记录，请查看围观面板。';
                    msgEl.className = 'meta ok';
                }
            }
            await loadQzoneStatus({ fillForm: false });
        }
        finally {
            for (const button of buttons)
                button.disabled = false;
        }
    }
}
document.getElementById('qzAutoBrowseNowBtn')?.addEventListener('click', runQzoneBrowseNow);
document.getElementById('qzHistoryBrowse')?.addEventListener('click', runQzoneBrowseNow);
document.getElementById('qzListFeedsBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const msgEl = document.getElementById('qzStatusMsg');
    try {
        const r = await api('/api/qzone/action', 'POST', { action: 'list_feeds', count: 3 });
        if (!r?.ok)
            throw new Error(r?.error || '读取说说失败');
        const first = Array.isArray(r.feeds) && r.feeds[0] ? `最新：${r.feeds[0].content.slice(0, 32)}` : '暂无说说';
        if (msgEl) {
            msgEl.textContent = `✅ 读取到 ${r.feeds?.length ?? 0} 条说说（${first}）`;
            msgEl.className = 'meta ok';
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = '❌ ' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('qzClearPauseBtn')?.addEventListener('click', async function () {
    await api('/api/qzone/clear-pause', 'POST', {});
    await loadQzoneStatus({ fillForm: false });
    showConsoleToast('🔓 已解除空间风控熔断');
});
document.getElementById('qzQuickPostBtn')?.addEventListener('click', async function () {
    const input = document.getElementById('qzQuickPostInput');
    const content = String(input?.value || '').trim();
    if (!content) {
        showConsoleToast('请先输入说说内容');
        return;
    }
    this.disabled = true;
    const msgEl = document.getElementById('qzStatusMsg');
    try {
        const r = await api('/api/qzone/action', 'POST', { action: 'publish', content });
        if (!r?.ok)
            throw new Error(r?.error || '发布失败');
        if (input)
            input.value = '';
        if (msgEl) {
            msgEl.textContent = `✅ 已发布说说 (tid=${r.tid || 'ok'})`;
            msgEl.className = 'meta ok';
        }
        await loadQzoneStatus({ fillForm: false });
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = '❌ ' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('qzAutoPostNowBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const msgEl = document.getElementById('qzStatusMsg');
    try {
        const r = await api('/api/qzone/action', 'POST', { action: 'auto_post_now' });
        if (!r?.ok)
            throw new Error(r?.error || '试发日程说说失败');
        if (msgEl) {
            msgEl.textContent = `✅ 已发日程说说：${String(r.content || '').slice(0, 36)}`;
            msgEl.className = 'meta ok';
        }
        await loadQzoneStatus({ fillForm: false });
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = '❌ ' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
void loadQzoneStatus({ fillForm: true });
// 结束前蹲守观察时长：边界修正后单独即时保存，卡片框与高级设置框双向联动。
for (const id of ['v2PreSleepWaitCardMin', 'v2PreSleepWaitMin']) {
    document.getElementById(id)?.addEventListener('change', async (ev) => {
        if (typeof window !== 'undefined' && window.__v2HydratingForm)
            return;
        let minVal = Number(ev.target?.value);
        if (!Number.isFinite(minVal) || minVal <= 0)
            minVal = 5;
        minVal = Math.min(30, Math.max(0.5, Math.round(minVal * 10) / 10));
        syncPreSleepWaitUi(minVal);
        try {
            const r = await api('/api/socialV2/config', 'POST', {
                wake: { preSleepWaitMs: Math.round(minVal * 60000) },
                activePreset: '',
            });
            if (r?.ok)
                markV2ManualPresetState();
            showConsoleToast(r?.ok
                ? `✅ 结束前蹲守时长已设为 ${formatPreSleepHintText(minVal)}`
                : '❌ 保存失败：' + (r?.error || '未知错误'));
        }
        catch (err) {
            showConsoleToast('❌ 保存失败：' + (err?.message ?? err));
        }
    });
}
document.getElementById('v2HubBody')?.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-open-proactive-groups]'))
        void openProactiveGroups();
    if (ev.target.closest('[data-open-proactive-owner]'))
        void openOwnerProactivePage();
    if (ev.target.closest('[data-open-proactive-friends]'))
        void openFriendProactivePage();
    if (ev.target.closest('[data-open-music-config]') &&
        typeof openMusicConfigPage === 'function')
        void openMusicConfigPage();
    if (ev.target.closest('[data-open-tts-studio]') &&
        typeof setConsolePage === 'function') {
        setConsolePage('persona', { focus: true, target: 'section-voice-tts' });
        if (typeof setPersonaMainTab === 'function')
            setPersonaMainTab('voice');
    }
});
