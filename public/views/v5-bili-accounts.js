function biliNode(id) { return document.getElementById(id); }
function renderBiliNavBadge(biliSummary) {
    const navBadge = biliNode('navBiliBadge');
    if (!navBadge)
        return;
    if (biliSummary && biliSummary.loggedIn) {
        navBadge.textContent = biliSummary.enabled ? '监听中' : '已连接';
    }
    else {
        navBadge.textContent = '扫码';
    }
}
function stopBiliQrPollLoop() {
    if (biliQrPollTimer) {
        clearInterval(biliQrPollTimer);
        biliQrPollTimer = null;
    }
}
var biliShareCandidatesCache = globalThis.biliShareCandidatesCache || [];
var biliMemberBindingsState = [];
var biliJoinedGroupsCache = [];
var biliGroupMembersCache = [];
function renderBiliMemberBindingsList() {
    const box = biliNode('biliMemberBindingsList');
    if (!box)
        return;
    if (!Array.isArray(biliMemberBindingsState) || biliMemberBindingsState.length === 0) {
        box.textContent = '当前尚未绑定 B 站好友与群友对应关系。';
        return;
    }
    box.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'row';
    wrap.style.cssText = 'gap:6px;flex-wrap:wrap';
    biliMemberBindingsState.forEach((b, idx) => {
        const chip = document.createElement('span');
        chip.className = 'pill';
        chip.style.cssText = 'display:inline-flex;align-items:center;gap:6px';
        const plat = b.platform === 'wechat' ? '微信群' : 'QQ群';
        const grp = b.groupName ? `${b.groupName}(${b.groupId})` : b.groupId;
        const nick = b.nickname ? `${b.nickname}(${b.userId})` : b.userId;
        const txt = document.createElement('span');
        txt.textContent = `UID:${b.mid} ↔ [${plat} ${grp}] ${nick}`;
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'small';
        delBtn.style.cssText = 'padding:0 6px;min-height:20px;line-height:18px';
        delBtn.textContent = '解绑';
        delBtn.addEventListener('click', () => {
            biliMemberBindingsState.splice(idx, 1);
            renderBiliMemberBindingsList();
        });
        chip.appendChild(txt);
        chip.appendChild(delBtn);
        wrap.appendChild(chip);
    });
    box.appendChild(wrap);
}
async function loadBiliJoinedGroupsForBinding() {
    const sel = biliNode('biliBindGroupSelect');
    if (!sel)
        return;
    try {
        const r = await api('/api/bili/admin/joined-groups');
        if (!r?.ok || !Array.isArray(r.groups))
            return;
        biliJoinedGroupsCache = r.groups;
        const prevVal = sel.value;
        sel.innerHTML = '<option value="">选择已加入的群…</option>';
        for (const g of r.groups) {
            const opt = document.createElement('option');
            opt.value = `${g.platform}:${g.groupId}`;
            opt.textContent = g.label || `${g.groupName} (${g.groupId})`;
            opt.dataset.groupName = g.groupName || '';
            sel.appendChild(opt);
        }
        if (prevVal && Array.from(sel.options).some((o) => o.value === prevVal)) {
            sel.value = prevVal;
        }
    }
    catch {
        globalThis.noteFallback?.('bilibili:fallback:loadBiliJoinedGroupsForBinding.api');
    }
}
async function loadBiliGroupMembersForBinding(compositeGroupVal) {
    const memSel = biliNode('biliBindMemberSelect');
    if (!memSel)
        return;
    if (!compositeGroupVal || !compositeGroupVal.includes(':')) {
        memSel.innerHTML = '<option value="">先选择群后再选群友…</option>';
        biliGroupMembersCache = [];
        return;
    }
    const [platform, groupId] = compositeGroupVal.split(':');
    memSel.innerHTML = '<option value="">正在加载群友…</option>';
    try {
        const r = await api(`/api/bili/admin/group-members?platform=${encodeURIComponent(platform)}&groupId=${encodeURIComponent(groupId)}`);
        const list = Array.isArray(r?.members) ? r.members : [];
        biliGroupMembersCache = list;
        memSel.innerHTML = list.length
            ? '<option value="">选择对应群友…</option>'
            : '<option value="">未读到在线群成员（确认 OneBot 在线或群内已有发言记录）</option>';
        for (const m of list) {
            const opt = document.createElement('option');
            opt.value = m.userId;
            opt.textContent = m.label || `${m.displayName || m.userId} (${m.userId})`;
            opt.dataset.nickname = m.displayName || m.card || m.nickname || '';
            memSel.appendChild(opt);
        }
    }
    catch {
        memSel.innerHTML = '<option value="">加载群成员失败</option>';
    }
}
async function refreshBiliAdmin({ verify = false, fillForm = false } = {}) {
    try {
        const r = await api(`/api/bili/admin/status${verify ? '?verify=1' : ''}`);
        if (r && r.ok) {
            renderBiliStatusCard(r);
            if (fillForm && r.config)
                fillBiliConfigForm(r.config);
        }
        return r;
    }
    catch (err) {
        return { ok: false, error: err?.message ?? String(err) };
    }
}
async function startBiliQrFlow() {
    const stage = biliNode('biliQrStage');
    const img = biliNode('biliQrImg');
    const title = biliNode('biliQrStatusTitle');
    const hint = biliNode('biliQrStatusHint');
    const startBtn = biliNode('biliQrStartBtn');
    const refreshBtn = biliNode('biliQrRefreshBtn');
    const metaEl = biliNode('biliAccountMeta');
    stopBiliQrPollLoop();
    biliActiveQrId = '';
    const prevLabel = startBtn ? startBtn.textContent : '生成扫码二维码';
    if (startBtn) {
        startBtn.disabled = true;
        startBtn.textContent = '正在生成…';
    }
    if (refreshBtn)
        refreshBtn.disabled = true;
    try {
        const r = await api('/api/bili/admin/qr/start', 'POST', {});
        if (!r || !r.ok || !r.image) {
            const errMsg = r?.error || '生成二维码失败';
            if (metaEl)
                metaEl.textContent = '❌ ' + errMsg;
            showConsoleToast('❌ ' + errMsg);
            return;
        }
        const scanId = r.id;
        biliActiveQrId = r.id;
        img.src = r.image;
        title.textContent = '请使用手机哔哩哔哩 App 扫描二维码';
        hint.textContent = '打开 B 站 App →「我的」右上角扫一扫 → 在手机上点击确认登录（有效期 3 分钟）';
        stage.hidden = false;
        if (typeof animateSubPanel === 'function')
            animateSubPanel(stage);
        stage.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        biliQrPollTimer = setInterval(async () => {
            if (document.hidden || currentConsolePage !== 'bilibili' || !biliActiveQrId)
                return;
            try {
                const p = await api('/api/bili/admin/qr/poll', 'POST', { id: scanId });
                if (scanId !== biliActiveQrId)
                    return;
                if (!p.ok) {
                    title.textContent = '扫码状态异常';
                    hint.textContent = p.error || '请点击重新生成';
                    stopBiliQrPollLoop();
                    return;
                }
                if (p.status === 'scanned') {
                    title.textContent = '📱 已扫码！请在手机上点击「确认登录」';
                    hint.textContent = '等待手机端确认授权中…';
                }
                else if (p.status === 'expired') {
                    title.textContent = '⌛ 二维码已过期';
                    hint.textContent = '请点击下方「重新生成」获取新二维码';
                    stopBiliQrPollLoop();
                }
                else if (p.status === 'success') {
                    stopBiliQrPollLoop();
                    biliActiveQrId = '';
                    stage.hidden = true;
                    showConsoleToast(`🎉 B站扫码成功：${p.account?.uname || ''} (UID:${p.account?.mid || ''})`);
                    await refreshBiliAdmin({ verify: true, fillForm: !biliFormLoaded });
                }
                else if (p.status === 'error' || p.status === 'cancelled') {
                    title.textContent = '扫码已结束';
                    hint.textContent = p.error || '请点击重新生成';
                    stopBiliQrPollLoop();
                }
            }
            catch {
                globalThis.noteFallback?.('bilibili:cleanup:startBiliQrFlow.stopBiliQrPollLoop');
            }
        }, 2200);
    }
    catch (err) {
        const errMsg = '二维码生成失败：' + (err?.message ?? err);
        if (metaEl)
            metaEl.textContent = '❌ ' + errMsg;
        showConsoleToast('❌ ' + errMsg);
    }
    finally {
        if (startBtn) {
            startBtn.disabled = false;
            startBtn.textContent = prevLabel;
        }
        if (refreshBtn)
            refreshBtn.disabled = false;
    }
}
biliNode('biliQrStartBtn')?.addEventListener('click', startBiliQrFlow);
biliNode('biliQrRefreshBtn')?.addEventListener('click', startBiliQrFlow);
biliNode('biliQrCancelBtn')?.addEventListener('click', async () => {
    stopBiliQrPollLoop();
    const id = biliActiveQrId;
    biliActiveQrId = '';
    biliNode('biliQrStage').hidden = true;
    if (id) {
        try {
            await api('/api/bili/admin/qr/cancel', 'POST', { id });
        }
        catch {
            globalThis.noteFallback?.('bilibili:fallback:api');
        }
    }
});
biliNode('biliVerifyBtn')?.addEventListener('click', async () => {
    const r = await refreshBiliAdmin({ verify: true, fillForm: !biliFormLoaded });
    if (r?.ok && r.status?.loggedIn) {
        showConsoleToast(`✅ B站在线校验正常：${r.status.account?.uname} (UID:${r.status.account?.mid})`);
    }
    else {
        showConsoleToast(r?.status?.onlineError || '当前尚未登录 B 站账号');
    }
});
biliNode('biliLogoutBtn')?.addEventListener('click', async () => {
    const ok = await uiConfirm('确定要退出当前连接的 B 站账号并清除本机保存的登录凭据吗？');
    if (!ok)
        return;
    stopBiliQrPollLoop();
    biliActiveQrId = '';
    biliNode('biliQrStage').hidden = true;
    await api('/api/bili/admin/logout', 'POST', {});
    await refreshBiliAdmin({ verify: false, fillForm: false });
    showConsoleToast('已退出 B 站账号');
});
biliNode('biliSaveCookieBtn')?.addEventListener('click', async () => {
    const msgEl = biliNode('biliCookieMsg');
    const rawCookie = biliNode('biliRawCookie').value.trim();
    const sessdata = biliNode('biliSessdata').value.trim();
    const bili_jct = biliNode('biliJct').value.trim();
    msgEl.textContent = '正在向 B 站校验凭据…';
    msgEl.className = 'meta';
    try {
        const r = await api('/api/bili/admin/cookie', 'POST', { rawCookie, sessdata, bili_jct });
        if (r.ok && r.account) {
            biliNode('biliRawCookie').value = '';
            biliNode('biliSessdata').value = '';
            biliNode('biliJct').value = '';
            msgEl.textContent = `✅ 已验证并登录：${r.account.uname} (UID: ${r.account.mid})`;
            msgEl.className = 'meta ok';
            await refreshBiliAdmin({ verify: true, fillForm: !biliFormLoaded });
        }
        else {
            msgEl.textContent = '❌ ' + (r.error || 'Cookie 验证失败');
            msgEl.className = 'meta err';
        }
    }
    catch (err) {
        msgEl.textContent = '❌ ' + (err?.message ?? err);
        msgEl.className = 'meta err';
    }
});
biliNode('biliRoamTargetAddBtn')?.addEventListener('click', () => {
    const picker = biliNode('biliRoamTargetPicker');
    const input = biliNode('biliRoamShareTarget');
    if (!picker || !input)
        return;
    const val = String(picker.value || '').trim();
    if (!val) {
        showConsoleToast('请先在下拉框选择一个白名单 QQ 群 / 私聊或 B 站私信');
        return;
    }
    const cur = splitBiliRoamTargetInput(input.value).map(normalizeBiliRoamTokenClient).filter(Boolean);
    if (!cur.includes(val))
        cur.push(val);
    input.value = [...new Set(cur)].join(', ');
    picker.value = '';
    renderBiliTargetChips();
});
biliNode('biliRoamShareTarget')?.addEventListener('input', () => {
    renderBiliTargetChips();
});
async function saveBiliConfig(msgEl) {
    if (msgEl) {
        msgEl.textContent = '保存中…';
        msgEl.className = 'meta';
    }
    try {
        const rawShareStr = biliNode('biliRoamShareTarget').value.trim();
        const rawShareList = splitBiliRoamTargetInput(rawShareStr);
        const payload = {
            ownerMid: biliNode('biliOwnerMid').value.trim(),
            ownerName: biliNode('biliOwnerName').value.trim() || '主人',
            allowMids: biliNode('biliAllowMids').value.trim(),
            memberBindings: biliMemberBindingsState.map((b) => ({ ...b })),
            enabled: biliNode('biliEnabled').checked,
            listenDm: biliNode('biliListenDm').checked,
            listenMentions: biliNode('biliListenMentions').checked,
            allowSendDm: biliNode('biliAllowSendDm').checked,
            allowPublicComment: biliNode('biliAllowPublicComment').checked,
            digestForwardEnabled: Boolean(biliNode('biliDigestForwardEnabled')?.checked),
            digestForwardIncludeVideo: Boolean(biliNode('biliDigestForwardIncludeVideo')?.checked ?? true),
            digestForwardMaxVideoSec: (() => {
                const raw = biliNode('biliDigestForwardMaxVideoSec')?.value?.trim() ??
                    '';
                return raw === '' ? 300 : Number(raw);
            })(),
            pollIntervalSec: Number(biliNode('biliPollSec').value) || 25,
            dailyCommentLimit: biliNode('biliDailyCommentLimit').value.trim() === ''
                ? 10
                : Number(biliNode('biliDailyCommentLimit').value),
            roamEnabled: biliNode('biliRoamEnabled').checked,
            roamWindow: biliNode('biliRoamWindow').value.trim() || '20:00-23:30',
            roamDailyMax: biliNode('biliRoamDailyMax').value.trim() === ''
                ? 5
                : Number(biliNode('biliRoamDailyMax').value),
            roamShareTarget: rawShareStr,
            roamShareTargets: rawShareList,
            roamShareCover: Boolean(biliNode('biliRoamShareCover')?.checked ?? true),
            roamCommentEnabled: Boolean(biliNode('biliRoamCommentEnabled')?.checked),
            roamKeywords: biliNode('biliRoamKeywords').value.trim(),
            roamBlacklist: biliNode('biliRoamBlacklist').value.trim(),
        };
        const r = await api('/api/bili/admin/config', 'POST', { config: payload });
        if (r.ok) {
            renderBiliStatusCard(r);
            fillBiliConfigForm(r.config);
            if (msgEl) {
                msgEl.textContent = r.warn ? `✅ 已保存 · ⚠️ ${r.warn}` : '✅ 已保存并立即生效';
                msgEl.className = r.warn ? 'meta warn' : 'meta ok';
            }
            showConsoleToast(r.warn ? '已保存配置（请注意警告提示）' : '已保存 B 站接入配置');
        }
        else {
            if (msgEl) {
                msgEl.textContent = '❌ ' + (r.error || '保存失败');
                msgEl.className = 'meta err';
            }
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = '❌ ' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
}
biliNode('biliBindGroupSelect')?.addEventListener('change', function () {
    void loadBiliGroupMembersForBinding(this.value);
});
biliNode('biliBindRefreshGroupsBtn')?.addEventListener('click', async () => {
    await loadBiliJoinedGroupsForBinding();
    const curGrp = biliNode('biliBindGroupSelect')?.value || '';
    if (curGrp)
        await loadBiliGroupMembersForBinding(curGrp);
    if (typeof showConsoleToast === 'function')
        showConsoleToast('已刷新群与群友列表');
});
biliNode('biliBindMemberSelect')?.addEventListener('change', function () {
    const nickInput = biliNode('biliBindNickInput');
    const selOpt = this.options?.[this.selectedIndex];
    if (nickInput && selOpt?.dataset?.nickname && !nickInput.value.trim()) {
        nickInput.value = selOpt.dataset.nickname;
    }
});
biliNode('biliBindAddBtn')?.addEventListener('click', () => {
    const grpSel = biliNode('biliBindGroupSelect');
    const memSel = biliNode('biliBindMemberSelect');
    const midEl = biliNode('biliBindMidInput');
    const nickEl = biliNode('biliBindNickInput');
    const grpVal = String(grpSel?.value || '').trim();
    const userId = String(memSel?.value || '').trim();
    const mid = String(midEl?.value || '').trim();
    const ownerMid = String(biliNode('biliOwnerMid')?.value || '').trim();
    if (!grpVal || !grpVal.includes(':')) {
        showConsoleToast('⚠️ 请先选择一个已加入的群');
        return;
    }
    if (!userId) {
        showConsoleToast('⚠️ 请选择要绑定的群友');
        return;
    }
    if (!/^[1-9]\d{0,19}$/.test(mid)) {
        showConsoleToast('⚠️ 请输入有效的 B 站数字 UID');
        return;
    }
    if (ownerMid && mid === ownerMid) {
        showConsoleToast('⚠️ 该 UID 与主人 B 站 UID 相同，无需作为普通群友绑定');
        return;
    }
    const [platform, groupId] = grpVal.split(':');
    const grpOpt = grpSel.options?.[grpSel.selectedIndex];
    const memOpt = memSel.options?.[memSel.selectedIndex];
    const groupName = String(grpOpt?.dataset?.groupName || '').trim();
    const nickname = String(nickEl?.value || '').trim() || String(memOpt?.dataset?.nickname || '').trim() || userId;
    const existingIdx = biliMemberBindingsState.findIndex((x) => String(x.mid) === mid);
    const entry = { mid, platform, groupId, groupName, userId, nickname };
    if (existingIdx >= 0)
        biliMemberBindingsState[existingIdx] = entry;
    else
        biliMemberBindingsState.push(entry);
    const allowEl = biliNode('biliAllowMids');
    if (allowEl) {
        const curMids = allowEl.value
            .split(/[\s,，;；]+/)
            .map((s) => s.trim())
            .filter(Boolean);
        if (!curMids.includes(mid)) {
            curMids.push(mid);
            allowEl.value = curMids.join(', ');
        }
    }
    if (midEl)
        midEl.value = '';
    if (nickEl)
        nickEl.value = '';
    renderBiliMemberBindingsList();
    void saveBiliConfig(biliNode('biliSaveConfigMsg'));
});
biliNode('biliSaveConfigBtn')?.addEventListener('click', () => {
    void saveBiliConfig(biliNode('biliSaveConfigMsg'));
});
biliNode('biliSaveRoamBtn')?.addEventListener('click', () => {
    void saveBiliConfig(biliNode('biliSaveRoamMsg'));
});
biliNode('biliRoamCommentEnabled')?.addEventListener('change', function () {
    const pubChk = biliNode('biliAllowPublicComment');
    if (this.checked && pubChk && !pubChk.checked) {
        showConsoleToast('⚠️ 请同步勾选上方「允许发表公开 B 站评论/回复」总开关并保存，否则主动留评不会实际触发');
    }
});
biliNode('biliTestDmBtn')?.addEventListener('click', async () => {
    const msgEl = biliNode('biliTestDmMsg');
    const toMid = biliNode('biliTestDmMid').value.trim() ||
        biliNode('biliOwnerMid').value.trim();
    const text = biliNode('biliTestDmText').value.trim();
    msgEl.textContent = '发送中…';
    msgEl.className = 'meta';
    try {
        const r = await api('/api/bili/admin/test-dm', 'POST', { toMid, text });
        if (r.ok) {
            msgEl.textContent = `✅ 已送达 UID:${r.toMid}（回执: ${(r.receipts || []).join(', ')}）`;
            msgEl.className = 'meta ok';
        }
        else {
            msgEl.textContent = '❌ ' + (r.error || '发送失败');
            msgEl.className = 'meta err';
        }
    }
    catch (err) {
        msgEl.textContent = '❌ ' + (err?.message ?? err);
        msgEl.className = 'meta err';
    }
});
biliNode('biliRoamNowBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const msgEl = biliNode('biliRoamNowMsg');
    msgEl.textContent = '⏳ 正在按选题偏好静默搜片并唤醒哈基米品鉴…';
    msgEl.className = 'meta';
    try {
        const r = await api('/api/bili/admin/roam-now', 'POST', {});
        if (!r.ok) {
            msgEl.textContent = '❌ ' + (r.error || '试逛失败');
            msgEl.className = 'meta err';
        }
        else if (!r.triggered) {
            msgEl.textContent = `ℹ️ 未触发新分享（原因：${r.reason || '暂无未看过的候选视频'}）`;
            msgEl.className = 'meta';
        }
        else if (!r.deliveredTo && r.warn) {
            msgEl.textContent = `⚠️ 已挑出《${r.title}》(${r.bvid}) · ${r.warn}`;
            msgEl.className = 'meta warn';
        }
        else {
            const covNote = Array.isArray(r.coverSentTargets) && r.coverSentTargets.length
                ? `（开口分享时自动附封面：${r.coverSentTargets.join(', ')}）`
                : '';
            const warnNote = r.warn ? ` · ⚠️ ${r.warn}` : '';
            msgEl.textContent = `✅ 已刷到《${r.title}》(${r.bvid})，已投递给 ${r.deliveredTo}${covNote}${warnNote}！可前往「实时围观」查看`;
            msgEl.className = r.warn ? 'meta warn' : 'meta ok';
        }
    }
    catch (err) {
        msgEl.textContent = '❌ ' + (err?.message ?? err);
        msgEl.className = 'meta err';
    }
    finally {
        this.disabled = false;
    }
});
biliNode('biliPreviewBtn')?.addEventListener('click', async function () {
    const target = biliNode('biliPreviewTarget').value.trim();
    const visualMode = biliNode('biliPreviewVisualMode')?.value || 'auto';
    const msgEl = biliNode('biliPreviewMsg');
    const outEl = biliNode('biliPreviewOutput');
    const visWrap = biliNode('biliPreviewVisualWrap');
    const visImg = biliNode('biliPreviewVisualImg');
    const visCap = biliNode('biliPreviewVisualCaption');
    if (!target) {
        msgEl.textContent = '❌ 请输入 BV 号或视频链接';
        msgEl.className = 'meta err';
        return;
    }
    this.disabled = true;
    msgEl.textContent =
        visualMode === 'grid'
            ? '⏳ 正在拉取视频并调用本机 FFmpeg 抽取 3×3 九宫格雪碧图…'
            : '⏳ 正在拉取视频信息、画面、字幕与热评…';
    msgEl.className = 'meta';
    outEl.hidden = true;
    if (visWrap)
        visWrap.hidden = true;
    try {
        const r = await api(`/api/bili/admin/video-preview?target=${encodeURIComponent(target)}&visual=${encodeURIComponent(visualMode)}`);
        if (!r.ok) {
            msgEl.textContent = '❌ ' + (r.error || '解析失败');
            msgEl.className = 'meta err';
            return;
        }
        msgEl.textContent = `✅ 解析成功：${r.bvid}（时长 ${r.durationText}${r.visual ? ' · ' + r.visual.note : ''}）`;
        msgEl.className = 'meta ok';
        if (visWrap && visImg && r.visual?.base64 && r.visual?.mimeType) {
            visImg.src = `data:${r.visual.mimeType};base64,${r.visual.base64}`;
            if (visCap)
                visCap.textContent = `${r.visual.note}（约 ${Math.round((r.visual.bytes || 0) / 1024)} KB，仅占 1 张多模态图 Token）`;
            visWrap.hidden = false;
        }
        const lines = [
            `【标题】${r.title}`,
            `【UP主】${r.owner?.name} (UID: ${r.owner?.mid})  ｜  播放 ${r.stat?.view} · 弹幕 ${r.stat?.danmaku} · 点赞 ${r.stat?.like} · 硬币 ${r.stat?.coin}`,
            r.desc ? `【简介】${r.desc.slice(0, 220)}${r.desc.length > 220 ? '…' : ''}` : '',
            r.subtitle
                ? `\n【字幕 (${r.subtitle.lanDoc || r.subtitle.lan}, 共 ${r.subtitle.totalLines} 行)】\n` +
                    r.subtitle.lines.slice(0, 8).join('\n')
                : '\n【字幕】（该视频暂无公开 CC/AI 字幕轨道，已自动启用视觉画面模式兜底）',
            Array.isArray(r.comments) && r.comments.length
                ? `\n【热门评论 (${r.comments.length} 条)】\n` +
                    r.comments
                        .slice(0, 5)
                        .map((c, idx) => `${idx + 1}. [♥${c.like}] ${c.uname}：${c.message}`)
                        .join('\n')
                : '',
        ].filter(Boolean);
        outEl.textContent = lines.join('\n');
        outEl.hidden = false;
    }
    catch (err) {
        msgEl.textContent = '❌ ' + (err?.message ?? err);
        msgEl.className = 'meta err';
    }
    finally {
        this.disabled = false;
    }
});
