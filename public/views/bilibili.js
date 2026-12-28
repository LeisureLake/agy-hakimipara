// ── Bilibili 扫码连接与配置交互控制器 ──────────────────────────────────────
function splitBiliRoamTargetInput(raw = '') {
    return String(raw || '')
        .split(/[,，;；\r\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
}
function normalizeBiliRoamTokenClient(rawTok = '') {
    const cleaned = String(rawTok || '')
        .replace(/\s*[：:]\s*/g, ':')
        .trim();
    let m;
    if ((m = /^(qq|wechat):(?:group|g|群):(\d{1,20})$/i.exec(cleaned)))
        return `${m[1].toLowerCase()}:group:${m[2]}`;
    if ((m = /^(qq|wechat):(?:private|p|私聊|好友):(\d{1,20})$/i.exec(cleaned)))
        return `${m[1].toLowerCase()}:private:${m[2]}`;
    if ((m = /^(?:微信群):(\d{1,20})$/i.exec(cleaned)))
        return `wechat:group:${m[1]}`;
    if ((m = /^(?:微信私聊|微信好友):(\d{1,20})$/i.exec(cleaned)))
        return `wechat:private:${m[1]}`;
    if ((m = /^(?:group|g|群|qq群):(\d{1,20})$/i.exec(cleaned)))
        return `group:${m[1]}`;
    if ((m = /^(?:private|p|qq|私聊|好友):(\d{1,20})$/i.exec(cleaned)))
        return `private:${m[1]}`;
    if (/^(?:bili-dm|bili|dm|b站私信|私信)$/i.exec(cleaned))
        return 'bili-dm';
    if ((m = /^(?:bili-dm|bili|dm|b站私信):(\d{1,20})$/i.exec(cleaned)))
        return `bili-dm:${m[1]}`;
    return cleaned;
}
function matchBiliShareCandidate(target) {
    if (!target || !Array.isArray(biliShareCandidatesCache) || !biliShareCandidatesCache.length)
        return null;
    const exact = biliShareCandidatesCache.find((c) => c.key === target);
    if (exact)
        return exact;
    if (/^(?:group|private):\d{1,20}$/.test(target)) {
        return biliShareCandidatesCache.find((c) => c.key === `qq:${target}`) || null;
    }
    return null;
}
function labelForBiliShareTarget(target) {
    if (target === 'bili-dm')
        return 'B站主人私信 (bili-dm)';
    if (target.startsWith('bili-dm:'))
        return `B站私信 (${target.slice(8)})`;
    const hit = matchBiliShareCandidate(target);
    if (hit)
        return hit.label;
    return target;
}
function renderBiliTargetPicker(candidates = []) {
    biliShareCandidatesCache = Array.isArray(candidates) ? candidates : [];
    const picker = biliNode('biliRoamTargetPicker');
    if (!picker)
        return;
    const nextSig = biliShareCandidatesCache.map((item) => `${item.key}=${item.label || item.key}`).join('\n');
    if (picker.dataset.optSig === nextSig)
        return;
    const prevVal = picker.value;
    const opts = ['<option value="">-- 从白名单选择 QQ 群 / 私聊 / B 站私信 --</option>'];
    for (const item of biliShareCandidatesCache) {
        opts.push(`<option value="${esc(item.key)}">${esc(item.label || item.key)}</option>`);
    }
    opts.push('<option value="bili-dm">B站主人私信 (bili-dm)</option>');
    picker.innerHTML = opts.join('');
    picker.dataset.optSig = nextSig;
    if (prevVal && Array.from(picker.options).some((o) => o.value === prevVal)) {
        picker.value = prevVal;
    }
}
function renderBiliTargetChips() {
    const input = biliNode('biliRoamShareTarget');
    const box = biliNode('biliRoamTargetChips');
    if (!input || !box)
        return;
    const tokens = splitBiliRoamTargetInput(input.value);
    if (!tokens.length) {
        box.innerHTML = '<span class="meta">当前未指定 QQ 目标（留空将默认尝试发往主人 B 站私信）</span>';
        return;
    }
    const seen = new Set();
    const chips = [];
    const sessionTargetRe = /^(?:(?:qq|wechat):)?(?:group|private):\d{1,20}$/;
    for (const tok of tokens) {
        const norm = normalizeBiliRoamTokenClient(tok);
        if (!norm || seen.has(norm))
            continue;
        seen.add(norm);
        const isKnown = norm === 'bili-dm' || /^bili-dm:\d{1,20}$/.test(norm) || sessionTargetRe.test(norm);
        const inWhitelist = !biliShareCandidatesCache.length || !sessionTargetRe.test(norm) || Boolean(matchBiliShareCandidate(norm));
        const toneClass = !isKnown ? 'pill r' : !inWhitelist ? 'pill y' : 'pill g';
        const suffix = !isKnown ? ' (格式无效)' : !inWhitelist ? ' (不在白名单)' : '';
        chips.push(`<span class="${toneClass}" style="display:inline-flex;align-items:center;gap:5px;padding:3px 9px;font-size:12px">` +
            `<span>${esc(labelForBiliShareTarget(norm))}${esc(suffix)}</span>` +
            `<button type="button" data-bili-rm-target="${esc(tok)}" aria-label="移除目标" style="background:none;border:none;color:inherit;cursor:pointer;padding:0 2px;font-weight:700;line-height:1">×</button>` +
            `</span>`);
    }
    box.innerHTML = chips.join('');
    box.querySelectorAll('[data-bili-rm-target]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const rmNorm = normalizeBiliRoamTokenClient(btn.dataset.biliRmTarget || '');
            const kept = splitBiliRoamTargetInput(input.value)
                .map(normalizeBiliRoamTokenClient)
                .filter((x) => x && x !== rmNorm);
            input.value = [...new Set(kept)].join(', ');
            renderBiliTargetChips();
        });
    });
}
function renderBiliStatusCard(data) {
    if (Array.isArray(data?.qqShareTargets)) {
        renderBiliTargetPicker(data.qqShareTargets);
        renderBiliTargetChips();
    }
    const st = data?.status || {};
    const cfg = data?.config || {};
    const poller = data?.poller || {};
    renderBiliNavBadge({ loggedIn: Boolean(st.loggedIn), enabled: Boolean(cfg.enabled) });
    const card = document.getElementById('biliAccountCard');
    const nameEl = document.getElementById('biliAccountName');
    const badgeEl = document.getElementById('biliAccountBadge');
    const relBadgeEl = document.getElementById('biliRelationBadge');
    const metaEl = document.getElementById('biliAccountMeta');
    const avatarImg = document.getElementById('biliAvatarImg');
    const avatarFallback = document.getElementById('biliAvatarFallback');
    const logoutBtn = document.getElementById('biliLogoutBtn');
    const qrStartBtn = document.getElementById('biliQrStartBtn');
    const diagEl = document.getElementById('biliPollerDiag');
    if (!card || !nameEl)
        return;
    const authSec = document.getElementById('section-bili-auth');
    if (authSec)
        authSec.classList.toggle('is-connected-compact', Boolean(st.loggedIn && st.account));
    if (st.loggedIn && st.account) {
        card.classList.remove('is-offline');
        // Only the QR workflow may close an active scan.
        const cookieDet = authSec?.querySelector?.('details.settings-group');
        if (cookieDet)
            cookieDet.open = false;
        const acc = st.account;
        nameEl.textContent = `${acc.uname || 'B站用户'} (UID: ${acc.mid})`;
        badgeEl.textContent = `Lv.${acc.level || 0} · 已连接`;
        badgeEl.className = 'pill g';
        qrStartBtn.textContent = '切换账号扫码';
        logoutBtn.hidden = false;
        const firstChar = Array.from(String(acc.uname || 'B'))[0] || 'B';
        avatarFallback.textContent = firstChar;
        if (acc.face) {
            avatarImg.onerror = () => {
                avatarImg.hidden = true;
            };
            if (avatarImg.src !== acc.face)
                avatarImg.src = acc.face;
            avatarImg.hidden = false;
        }
        else {
            avatarImg.hidden = true;
        }
        if (st.relation && st.relation.ok) {
            relBadgeEl.hidden = false;
            relBadgeEl.textContent = st.relation.mutual ? '与主人已互关' : st.relation.label;
            relBadgeEl.className = st.relation.mutual ? 'pill g' : 'pill y';
        }
        else {
            relBadgeEl.hidden = true;
        }
        const quotaUsed = st.quota ? `${st.quota.commentsUsed}/${st.quota.commentsLimit}` : '0/10';
        const ffmpegInfo = st.capabilities?.ffmpegAvailable
            ? ' ｜ FFmpeg 九宫格抽帧：已就绪'
            : ' ｜ 画面解析：封面省流模式';
        const banInfo = st.ban?.active
            ? ` ｜ 风控退避保护中（剩余 ${st.ban.minutesLeft} 分钟）`
            : ' ｜ 风控健康度：正常';
        metaEl.textContent = `今日公开评论配额：${quotaUsed}${acc.money !== undefined ? ` ｜ 硬币：${acc.money}` : ''}${ffmpegInfo}${banInfo}`;
    }
    else {
        if (authSec)
            authSec.classList.remove('is-connected-compact');
        card.classList.add('is-offline');
        const pending = st.credentials?.present && !st.expired;
        nameEl.textContent = st.expired ? 'B站登录态已过期' : pending ? 'B站登录状态待验证' : '尚未连接 B 站账号';
        badgeEl.textContent = st.expired ? '需重登' : pending ? '待验证' : '未登录';
        badgeEl.className = st.expired ? 'pill r' : 'pill';
        relBadgeEl.hidden = true;
        avatarImg.hidden = true;
        avatarFallback.innerHTML =
            '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6.5" width="18" height="13" rx="2.4"/><path d="m8 2.8 4 3.7 4-3.7"/></svg>';
        qrStartBtn.textContent = '生成扫码二维码';
        logoutBtn.hidden = !st.credentials?.present;
        metaEl.textContent =
            st.onlineError ||
                (pending && '请点击验证登录状态') ||
                '点击右侧「生成扫码二维码」，用手机哔哩哔哩 App 扫一扫即可连接（凭据仅存本机 state/，绝不外传）。';
    }
    if (diagEl) {
        const parts = [];
        const hasInboxListen = cfg.listenDm !== false || Boolean(cfg.listenMentions);
        parts.push(`B 站联动总开关：${cfg.enabled ? '已开启' : '已关闭（QQ 内解析 B 站视频亦不可用）'}`);
        parts.push(`后台收件箱监听：${!cfg.enabled ? '未启用' : hasInboxListen ? (poller.running ? '运行中' : '待启动') : '仅看片模式（未勾选私信/通知监听）'}`);
        const roamQuotaLabel = Number(cfg.roamDailyMax) === 0
            ? `今日已逛 ${st.capabilities?.roamUsedToday || 0} 次 / 不设限`
            : `今日 ${st.capabilities?.roamUsedToday || 0}/${cfg.roamDailyMax} 次`;
        parts.push(`自主逛片：${cfg.roamEnabled ? `已开启 (${cfg.roamWindow}, ${roamQuotaLabel}${cfg.roamCommentEnabled ? ' · 含主动留评' : ''})` : '已关闭'}`);
        const digestMaxSec = Number(cfg.digestForwardMaxVideoSec ?? 300);
        const digestVidLabel = cfg.digestForwardIncludeVideo !== false
            ? digestMaxSec > 0
                ? `（含MP4≤${digestMaxSec}s）`
                : '（含MP4不限时）'
            : '（仅文字链接）';
        parts.push(`省流打包转发：${cfg.digestForwardEnabled ? `已开启${digestVidLabel}` : '已关闭'}`);
        if (poller.lastPollAt) {
            parts.push(`最近巡检：${new Date(poller.lastPollAt).toLocaleTimeString('zh-CN', { hour12: false })}`);
        }
        if (poller.lastError) {
            parts.push(`最近提示：${poller.lastError}`);
        }
        diagEl.textContent = parts.join(' · ');
    }
}
function fillBiliConfigForm(cfg = {}) {
    biliNode('biliOwnerMid').value = cfg.ownerMid || '';
    biliNode('biliOwnerName').value = cfg.ownerName || '主人';
    biliNode('biliAllowMids').value = Array.isArray(cfg.allowMids)
        ? cfg.allowMids.join(', ')
        : '';
    biliMemberBindingsState = Array.isArray(cfg.memberBindings) ? cfg.memberBindings.map((b) => ({ ...b })) : [];
    renderBiliMemberBindingsList();
    if (!biliJoinedGroupsCache.length)
        void loadBiliJoinedGroupsForBinding();
    biliNode('biliEnabled').checked = Boolean(cfg.enabled);
    biliNode('biliListenDm').checked = cfg.listenDm !== false;
    biliNode('biliListenMentions').checked = Boolean(cfg.listenMentions);
    biliNode('biliAllowSendDm').checked = cfg.allowSendDm !== false;
    biliNode('biliAllowPublicComment').checked = Boolean(cfg.allowPublicComment);
    const digestFwdChk = biliNode('biliDigestForwardEnabled');
    if (digestFwdChk)
        digestFwdChk.checked = Boolean(cfg.digestForwardEnabled);
    const digestFwdVidChk = biliNode('biliDigestForwardIncludeVideo');
    if (digestFwdVidChk)
        digestFwdVidChk.checked = cfg.digestForwardIncludeVideo !== false;
    const digestFwdMaxEl = biliNode('biliDigestForwardMaxVideoSec');
    if (digestFwdMaxEl)
        digestFwdMaxEl.value = String(cfg.digestForwardMaxVideoSec ?? 300);
    biliNode('biliPollSec').value = String(cfg.pollIntervalSec || 25);
    biliNode('biliDailyCommentLimit').value = String(cfg.dailyCommentLimit ?? 10);
    biliNode('biliRoamEnabled').checked = Boolean(cfg.roamEnabled);
    biliNode('biliRoamWindow').value = cfg.roamWindow || '20:00-23:30';
    biliNode('biliRoamDailyMax').value = String(cfg.roamDailyMax ?? 5);
    const targets = Array.isArray(cfg.roamShareTargets) && cfg.roamShareTargets.length
        ? cfg.roamShareTargets.join(', ')
        : cfg.roamShareTarget || '';
    biliNode('biliRoamShareTarget').value = targets;
    const coverChk = biliNode('biliRoamShareCover');
    if (coverChk)
        coverChk.checked = cfg.roamShareCover !== false;
    const roamCommentChk = biliNode('biliRoamCommentEnabled');
    if (roamCommentChk)
        roamCommentChk.checked = Boolean(cfg.roamCommentEnabled);
    biliNode('biliRoamKeywords').value = Array.isArray(cfg.roamKeywords)
        ? cfg.roamKeywords.join(', ')
        : '哈基米, 猫咪, 鬼畜';
    biliNode('biliRoamBlacklist').value = Array.isArray(cfg.roamBlacklist)
        ? cfg.roamBlacklist.join(', ')
        : '带货, 擦边, 标题党, 纯搬运';
    renderBiliTargetChips();
    biliFormLoaded = true;
}
window.__allViewsBootstrapped = true;
(function scheduleInitialConsoleBoot() {
    if (window.__initialConsoleBootScheduled)
        return;
    window.__initialConsoleBootScheduled = true;
    const runInitialConsoleBoot = () => {
        refresh();
        refreshDshModel();
        if (typeof ensurePageBootLoaded === 'function')
            ensurePageBootLoaded(currentConsolePage);
        if (currentConsolePage === 'sessions' && typeof hydrateSessionsSettingsTab === 'function')
            hydrateSessionsSettingsTab();
    };
    if (typeof document !== 'undefined' &&
        document.readyState === 'loading' &&
        typeof document.addEventListener === 'function') {
        document.addEventListener('DOMContentLoaded', runInitialConsoleBoot, { once: true });
    }
    else if (typeof queueMicrotask === 'function') {
        queueMicrotask(runInitialConsoleBoot);
    }
    else {
        Promise.resolve().then(runInitialConsoleBoot);
    }
})();
var periodicPollTimer = null;
var usagePollTimer = null;
var __catPeriodicConsolePollBusy = false;
function runPeriodicUsagePoll() {
    if (document.hidden || currentConsolePage !== 'usage')
        return;
    refreshUsage();
    refreshUsageChart();
    refreshUsageRecent();
}
async function runUnifiedPeriodicTick() {
    if (document.hidden || __catPeriodicConsolePollBusy)
        return;
    __catPeriodicConsolePollBusy = true;
    try {
        await Promise.resolve(runPeriodicConsolePoll());
        if (currentConsolePage === 'usage') {
            runPeriodicUsagePoll();
        }
    }
    finally {
        __catPeriodicConsolePollBusy = false;
    }
}
function stopPeriodicTimers() {
    if (periodicPollTimer) {
        clearInterval(periodicPollTimer);
        periodicPollTimer = null;
    }
    if (usagePollTimer) {
        clearInterval(usagePollTimer);
        usagePollTimer = null;
    }
}
function startPeriodicTimers() {
    if (document.hidden)
        return;
    if (!periodicPollTimer) {
        periodicPollTimer = setInterval(runUnifiedPeriodicTick, 4000);
    }
}
startPeriodicTimers();
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        stopPeriodicTimers();
        teardownLiveStream();
    }
    else {
        startPeriodicTimers();
        if (currentConsolePage === 'live')
            ensureLiveStream();
        void runPeriodicConsolePoll();
        runPeriodicUsagePoll();
    }
});
window.addEventListener('pagehide', () => {
    stopPeriodicTimers();
    teardownLiveStream();
});
window.addEventListener('beforeunload', () => {
    stopPeriodicTimers();
    teardownLiveStream();
});
// 主题切换（液态玻璃 / 清透磨砂 / 省电简洁，均支持深/浅色）+ 单调柔和整页过渡 + 自定义背景图片管理
function wallpaperSettings(ui) {
    function saveBgPrefs() {
        try {
            localStorage.setItem(ui.BG_PREFS_KEY, JSON.stringify(ui.bgPrefs));
        }
        catch (e) {
            globalThis.noteFallback?.('bilibili:fallback:saveBgPrefs.setItem');
        }
    }
    var SAFE_LOCALSTORAGE_BG_MAX_CHARS = 2400000;
    function isMcpEmbeddedEnv() {
        return Boolean(window.__CAT_MCP_APP__ || (window.__CAT_SIDECAR__ && window.__CAT_SIDECAR__.mcpApp));
    }
    const { ensureBgLayerImg, dataUrlToBlobSafe } = createBackgroundElements();
    function inferImageMimeFromFile(file) {
        var mime = file && file.type ? String(file.type).toLowerCase().trim() : '';
        if (mime === 'image/jpg')
            mime = 'image/jpeg';
        if (ui.ALLOWED_BG_MIMES.indexOf(mime) !== -1)
            return mime;
        var name = file && file.name ? String(file.name).toLowerCase().trim() : '';
        if (/\.png$/i.test(name))
            return 'image/png';
        if (/\.(?:jpe?g)$/i.test(name))
            return 'image/jpeg';
        if (/\.webp$/i.test(name))
            return 'image/webp';
        if (/\.gif$/i.test(name))
            return 'image/gif';
        return mime;
    }
    return Object.assign(ui, { isMcpEmbeddedEnv, dataUrlToBlobSafe, ensureBgLayerImg, SAFE_LOCALSTORAGE_BG_MAX_CHARS, inferImageMimeFromFile,
        saveBgPrefs });
}
function wallpaperPreview(ui) {
    const { bgPreviewImg, bgPreviewWrap, bgEmptyWrap, bgResetBtn } = ui;
    function applyCustomBgUrl(sourceOrUrl, labelText, fallbackDataUrl) {
        var renderUrl = '';
        var fallbackUrl = typeof fallbackDataUrl === 'string' ? fallbackDataUrl : '';
        if (sourceOrUrl) {
            if (typeof Blob !== 'undefined' && sourceOrUrl instanceof Blob) {
                if (!ui.isMcpEmbeddedEnv() && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                    try {
                        renderUrl = URL.createObjectURL(sourceOrUrl);
                    }
                    catch (e) {
                        renderUrl = '';
                    }
                }
                if (!renderUrl && fallbackUrl)
                    renderUrl = fallbackUrl;
            }
            else if (typeof sourceOrUrl === 'string') {
                fallbackUrl = fallbackUrl || sourceOrUrl;
                if (!ui.isMcpEmbeddedEnv() &&
                    sourceOrUrl.indexOf('data:image/') === 0 &&
                    typeof URL !== 'undefined' &&
                    typeof URL.createObjectURL === 'function') {
                    var convertedBlob = ui.dataUrlToBlobSafe(sourceOrUrl);
                    if (convertedBlob) {
                        try {
                            renderUrl = URL.createObjectURL(convertedBlob);
                        }
                        catch (e) {
                            renderUrl = '';
                        }
                    }
                }
                if (!renderUrl)
                    renderUrl = sourceOrUrl;
            }
        }
        if (ui.currentObjectUrl && ui.currentObjectUrl !== renderUrl && ui.currentObjectUrl.indexOf('blob:') === 0) {
            try {
                URL.revokeObjectURL(ui.currentObjectUrl);
            }
            catch (e) {
                globalThis.noteFallback?.('bilibili:cleanup:applyCustomBgUrl.revokeObjectURL');
            }
        }
        ui.currentObjectUrl = renderUrl || null;
        ui.hasCustomBg = Boolean(renderUrl);
        ui.root.style.removeProperty('--custom-bg-image');
        const bgImg = ui.ensureBgLayerImg();
        if (ui.hasCustomBg) {
            if (bgImg) {
                bgImg.onerror = function () {
                    if (fallbackUrl && bgImg.src !== fallbackUrl) {
                        bgImg.onerror = null;
                        bgImg.src = fallbackUrl;
                        if (bgPreviewImg)
                            bgPreviewImg.src = fallbackUrl;
                    }
                };
                bgImg.src = renderUrl;
            }
            ui.root.dataset.hasCustomBg = '1';
            if (bgPreviewImg)
                bgPreviewImg.src = renderUrl;
            if (bgPreviewWrap)
                bgPreviewWrap.hidden = false;
            if (bgEmptyWrap)
                bgEmptyWrap.hidden = true;
            if (ui.bgMetaTag)
                ui.bgMetaTag.textContent = labelText || ui.bgPrefs.fileName || '已启用';
            if (bgResetBtn)
                bgResetBtn.disabled = false;
        }
        else {
            if (bgImg) {
                bgImg.onerror = null;
                bgImg.removeAttribute('src');
            }
            delete ui.root.dataset.hasCustomBg;
            if (bgPreviewImg)
                bgPreviewImg.removeAttribute('src');
            if (bgPreviewWrap)
                bgPreviewWrap.hidden = true;
            if (bgEmptyWrap)
                bgEmptyWrap.hidden = false;
            if (bgResetBtn)
                bgResetBtn.disabled = true;
        }
    }
    return Object.assign(ui, { applyCustomBgUrl });
}
function bindAppearanceSliders(ui) {
    const { bgPrefs, applyBgPrefsToDom, saveBgPrefs, scheduleSyncUiPrefsToBackend } = ui;
    function bind(range, field, min, max, fallback = 0) {
        range?.addEventListener('input', () => {
            ui.uiPrefsEditGen += 1;
            bgPrefs[field] = Math.max(min, Math.min(max, Math.round(Number(range.value) || fallback)));
            applyBgPrefsToDom();
            saveBgPrefs();
            scheduleSyncUiPrefsToBackend(250);
        });
    }
    bind(ui.bgBlurRange, 'blur', 0, 24);
    bind(ui.bgScrimRange, 'scrim', 0, 85);
    if (ui.bgBlurResetBtn) {
        ui.bgBlurResetBtn.addEventListener('click', function (ev) {
            ev.preventDefault();
            ev.stopPropagation();
            if (bgPrefs.blur === ui.DEFAULT_BG_BLUR)
                return;
            ui.uiPrefsEditGen += 1;
            bgPrefs.blur = ui.DEFAULT_BG_BLUR;
            applyBgPrefsToDom();
            saveBgPrefs();
            scheduleSyncUiPrefsToBackend(0);
            if (typeof showConsoleToast === 'function') {
                showConsoleToast('已恢复默认背景虚化 (' + ui.DEFAULT_BG_BLUR + ' px)');
            }
        });
    }
    if (ui.bgScrimResetBtn) {
        ui.bgScrimResetBtn.addEventListener('click', function (ev) {
            ev.preventDefault();
            ev.stopPropagation();
            if (bgPrefs.scrim === ui.DEFAULT_BG_SCRIM)
                return;
            ui.uiPrefsEditGen += 1;
            bgPrefs.scrim = ui.DEFAULT_BG_SCRIM;
            applyBgPrefsToDom();
            saveBgPrefs();
            scheduleSyncUiPrefsToBackend(0);
            if (typeof showConsoleToast === 'function') {
                showConsoleToast('已恢复默认背景遮罩浓度 (' + ui.DEFAULT_BG_SCRIM + '%)');
            }
        });
    }
    if (ui.bgParamsResetBtn) {
        ui.bgParamsResetBtn.addEventListener('click', function () {
            if (bgPrefs.blur === ui.DEFAULT_BG_BLUR && bgPrefs.scrim === ui.DEFAULT_BG_SCRIM)
                return;
            ui.uiPrefsEditGen += 1;
            bgPrefs.blur = ui.DEFAULT_BG_BLUR;
            bgPrefs.scrim = ui.DEFAULT_BG_SCRIM;
            applyBgPrefsToDom();
            saveBgPrefs();
            scheduleSyncUiPrefsToBackend(0);
            if (typeof showConsoleToast === 'function') {
                showConsoleToast('已恢复默认背景虚化与遮罩浓度');
            }
        });
    }
    bind(ui.cardAlphaRange, 'cardOpacity', 36, 90, 62);
    bind(ui.frostedBlurRange, 'frostedBlur', 0, 40);
    bind(ui.simpleAlphaRange, 'simpleCardOpacity', 20, 100, 92);
    if (ui.bgFitTabs) {
        ui.bgFitTabs.addEventListener('click', function (ev) {
            var btn = ev.target && ev.target.closest
                ? ev.target.closest('[data-bg-fit]')
                : null;
            if (!btn)
                return;
            var fit = btn.getAttribute('data-bg-fit');
            if (fit === 'cover' || fit === 'contain') {
                ui.uiPrefsEditGen += 1;
                bgPrefs.fit = fit;
                applyBgPrefsToDom();
                saveBgPrefs();
                scheduleSyncUiPrefsToBackend(250);
            }
        });
    }
}
function loadAppearance(ui) {
    const { bgPrefs } = ui;
    ui.applyBgPrefsToDom();
    var initialBgGen = ui.uiBgEditGen;
    var localBgBootPromise = ui.loadPersistedBgData();
    localBgBootPromise.then(function (stored) {
        var wpCachedActive = false;
        try {
            wpCachedActive = localStorage.getItem('agy-hakimipara-wp-active') === '1';
        }
        catch (e) {
            globalThis.noteFallback?.('bilibili:lookup:getItem');
        }
        if (wpCachedActive || !stored || ui.uiBgEditGen !== initialBgGen || ui.hasCustomBg)
            return;
        if (typeof stored === 'string' || (typeof Blob !== 'undefined' && stored instanceof Blob)) {
            ui.applyCustomBgUrl(stored, bgPrefs.fileName);
        }
    });
    // 启动时优先从后端 /api/ui-prefs 回水同步；若后端尚无持久化记录且本地已有旧缓存，则自动无感迁移至后端
    if (typeof api === 'function') {
        var bootPrefsGen = ui.uiPrefsEditGen;
        var bootBgGen = ui.uiBgEditGen;
        var bootSidebarGen = window.__catSidebarPrefs && typeof window.__catSidebarPrefs.getEditGen === 'function'
            ? window.__catSidebarPrefs.getEditGen()
            : 0;
        api('/api/ui-prefs')
            .then(function (r) {
            if (!r || !r.ok)
                return;
            var dynamicWpActive = Boolean(r.wallpaper && (r.wallpaper.mode === 'item' || r.wallpaper.mode === 'prism_sync'));
            if (r.persisted || r.hasCustomBg || dynamicWpActive) {
                if (ui.uiPrefsEditGen === bootPrefsGen && (r.prefs || r.optics)) {
                    ui.applyHydratedPrefsFromBackend(r.prefs, r.optics);
                }
                var curSidebarGen = window.__catSidebarPrefs && typeof window.__catSidebarPrefs.getEditGen === 'function'
                    ? window.__catSidebarPrefs.getEditGen()
                    : 0;
                if (curSidebarGen === bootSidebarGen && r.sidebar) {
                    ui.applyHydratedSidebarFromBackend(r.sidebar);
                }
                if (dynamicWpActive) {
                    if (window.__catWallpaperStage && typeof window.__catWallpaperStage.hydrateFromBoot === 'function') {
                        window.__catWallpaperStage.hydrateFromBoot(r.wallpaper);
                    }
                    return;
                }
                if (r.hasCustomBg) {
                    var fetchBgFn = typeof window.__catFetchChunkedImageDataUrl === 'function'
                        ? function () {
                            return window.__catFetchChunkedImageDataUrl('/api/ui-prefs/bg?chunked=1');
                        }
                        : function () {
                            return api('/api/ui-prefs/bg');
                        };
                    return fetchBgFn().then(function (bgRes) {
                        if (ui.uiBgEditGen !== bootBgGen)
                            return;
                        if (bgRes && bgRes.ok && bgRes.hasBg && bgRes.dataUrl) {
                            ui.uiBgEditGen += 1;
                            if (bgRes.fileName && !bgPrefs.fileName) {
                                bgPrefs.fileName = String(bgRes.fileName).slice(0, 120);
                                ui.saveBgPrefs();
                            }
                            ui.applyCustomBgUrl(bgRes.dataUrl, bgRes.fileName || bgPrefs.fileName);
                            void ui.persistBgData(bgRes.dataUrl);
                        }
                    });
                }
                if (ui.uiBgEditGen === bootBgGen && ui.hasCustomBg) {
                    ui.uiBgEditGen += 1;
                    ui.applyCustomBgUrl(null, '');
                    void ui.clearPersistedBgData();
                }
                return;
            }
            // 后端尚无记录：若本地缓存已有旧版主题/滑块/光学参数/侧边栏布局或自定义壁纸，自动迁移上传到后端
            return localBgBootPromise.then(ui.storedBgToDataUrl).then(function (localDataUrl) {
                var validBg = typeof localDataUrl === 'string' &&
                    /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i.test(localDataUrl) &&
                    ui.estimateDataUrlBytes(localDataUrl) > 0 &&
                    ui.estimateDataUrlBytes(localDataUrl) <= ui.MAX_CUSTOM_BG_BYTES;
                var initOptics = ui.collectUiOpticsPayload();
                var curSidebarGenNow = window.__catSidebarPrefs && typeof window.__catSidebarPrefs.getEditGen === 'function'
                    ? window.__catSidebarPrefs.getEditGen()
                    : 0;
                var initSidebar = ui.hadInitialLocalSidebarCache && curSidebarGenNow === bootSidebarGen
                    ? ui.collectUiSidebarPayload()
                    : undefined;
                if (validBg && ui.uiBgEditGen === bootBgGen) {
                    var bgPayload = {
                        dataUrl: localDataUrl,
                        fileName: bgPrefs.fileName || '自定义背景',
                        prefs: ui.collectUiPrefsPayload(),
                    };
                    if (initOptics)
                        bgPayload.optics = initOptics;
                    if (initSidebar)
                        bgPayload.sidebar = initSidebar;
                    return api('/api/ui-prefs/bg', 'POST', bgPayload);
                }
                if ((ui.hadInitialLocalAppearanceCache && ui.uiPrefsEditGen === bootPrefsGen) || initSidebar) {
                    var prefsPayload = {};
                    if (ui.hadInitialLocalAppearanceCache && ui.uiPrefsEditGen === bootPrefsGen) {
                        prefsPayload.prefs = ui.collectUiPrefsPayload();
                        if (initOptics)
                            prefsPayload.optics = initOptics;
                    }
                    if (initSidebar)
                        prefsPayload.sidebar = initSidebar;
                    return api('/api/ui-prefs', 'POST', prefsPayload);
                }
            });
        })
            .catch(error => { if (error?.name !== 'AbortError')
            globalThis.noteFallback?.('bilibili:write:uiPreferences'); });
    }
}
(function setupAppearance() {
    const inputs = appearanceInputs();
    const sync = appearanceSync(inputs);
    const appearance = applyAppearance(sync);
    const theme = themeFade(appearance);
    bindTheme(theme);
    const settings = wallpaperSettings(theme);
    const sliders = wallpaperSliders(settings);
    const preview = wallpaperPreview(sliders);
    bindWallpaperRestore(preview);
    const cache = wallpaperCache(preview);
    const upload = wallpaperUpload(cache);
    bindWallpaper(upload);
    bindAppearanceSliders(upload);
    const hydration = hydrateAppearance(upload);
    loadAppearance(hydration);
})();
function createWallpaperDatabase(settings) {
    const { BG_DB_NAME, BG_STORE_NAME, BG_FALLBACK_KEY, BG_RECORD_KEY, SAFE_LOCALSTORAGE_BG_MAX_CHARS } = settings;
    function openBgDb() {
        return new Promise(function (resolve, reject) {
            if (typeof indexedDB === 'undefined')
                return reject(new Error('no-idb'));
            try {
                var req = indexedDB.open(BG_DB_NAME, 1);
                req.onupgradeneeded = function () {
                    var db = req.result;
                    if (!db.objectStoreNames.contains(BG_STORE_NAME)) {
                        db.createObjectStore(BG_STORE_NAME);
                    }
                };
                req.onsuccess = function () {
                    resolve(req.result);
                };
                req.onerror = function () {
                    reject(req.error || new Error('idb-open-error'));
                };
            }
            catch (err) {
                reject(err);
            }
        });
    }
    function readLocalFallbackBg() {
        try {
            return localStorage.getItem(BG_FALLBACK_KEY) || null;
        }
        catch (e) {
            return null;
        }
    }
    function persistBgData(blobOrDataUrl, fallbackDataUrl) {
        var fallbackStr = typeof blobOrDataUrl === 'string'
            ? blobOrDataUrl
            : typeof fallbackDataUrl === 'string'
                ? fallbackDataUrl
                : '';
        return openBgDb()
            .then(function (db) {
            return new Promise(function (resolve, reject) {
                try {
                    var tx = db.transaction(BG_STORE_NAME, 'readwrite');
                    tx.objectStore(BG_STORE_NAME).put(blobOrDataUrl, BG_RECORD_KEY);
                    tx.oncomplete = function () {
                        try {
                            db.close();
                        }
                        catch (e) {
                            globalThis.noteFallback?.('bilibili:cleanup:persistBgData.close');
                        }
                        resolve(true);
                    };
                    tx.onerror = function () {
                        try {
                            db.close();
                        }
                        catch (e) {
                            globalThis.noteFallback?.('bilibili:cleanup:persistBgData.close');
                        }
                        reject(tx.error || new Error('idb-put-error'));
                    };
                    tx.onabort = function () {
                        try {
                            db.close();
                        }
                        catch (e) {
                            globalThis.noteFallback?.('bilibili:cleanup:persistBgData.close');
                        }
                        reject(tx.error || new Error('idb-put-abort'));
                    };
                }
                catch (txErr) {
                    try {
                        db.close();
                    }
                    catch (e) {
                        globalThis.noteFallback?.('bilibili:cleanup:persistBgData.close');
                    }
                    reject(txErr);
                }
            });
        })
            .catch(function () {
            if (fallbackStr && fallbackStr.length < SAFE_LOCALSTORAGE_BG_MAX_CHARS) {
                try {
                    localStorage.setItem(BG_FALLBACK_KEY, fallbackStr);
                }
                catch (e) {
                    globalThis.noteFallback?.('bilibili:fallback:persistBgData.setItem');
                }
            }
        });
    }
    return { openBgDb, readLocalFallbackBg, persistBgData };
}
function createBackgroundElements() {
    function ensureBgLayerImg() {
        var existing = document.getElementById('customBgImg');
        if (existing)
            return existing;
        var layer = document.getElementById('customBgLayer');
        if (!layer || !document.createElement)
            return null;
        var img = document.createElement('img');
        img.id = 'customBgImg';
        img.className = 'custom-bg-img';
        img.alt = '';
        img.decoding = 'async';
        layer.insertBefore(img, layer.firstChild || null);
        return img;
    }
    function dataUrlToBlobSafe(dataUrl) {
        if (typeof dataUrl !== 'string' ||
            dataUrl.indexOf('data:image/') !== 0 ||
            typeof Blob === 'undefined' ||
            typeof atob !== 'function') {
            return null;
        }
        var commaIdx = dataUrl.indexOf(',');
        if (commaIdx < 0)
            return null;
        try {
            var meta = dataUrl.slice(5, commaIdx);
            var mime = meta.split(';')[0] || 'image/png';
            var b64 = dataUrl.slice(commaIdx + 1).replace(/\s+/g, '');
            var binStr = atob(b64);
            var bytes = new Uint8Array(binStr.length);
            for (var i = 0; i < binStr.length; i += 1)
                bytes[i] = binStr.charCodeAt(i);
            return new Blob([bytes], { type: mime });
        }
        catch (e) {
            return null;
        }
    }
    return { ensureBgLayerImg, dataUrlToBlobSafe };
}
function clearRemoteWallpaper() {
    api('/api/ui-prefs/bg/clear', 'POST', {}).catch(() => globalThis.noteFallback?.('bilibili:cleanup:clearRemoteWallpaper'));
}
