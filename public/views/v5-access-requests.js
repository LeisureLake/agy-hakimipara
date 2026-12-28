async function saveRemoteTaskConfig({ fromToggle = false } = {}) {
    const enabledEl = slangNode('rtEnabled');
    if (!enabledEl)
        return;
    const msg = slangNode('rtSaveMsg');
    if (msg) {
        msg.textContent = fromToggle
            ? enabledEl.checked
                ? '正在开启并热挂载 MCP…'
                : '正在物理断电并卸载 MCP…'
            : '保存中…';
        msg.className = 'meta';
    }
    const payload = {
        enabled: enabledEl.checked,
        model: slangNode('rtModel')?.value || 'pro',
        extraAllowedIds: (slangNode('rtExtraAllowedIds')?.value || '').trim(),
        ackText: (slangNode('rtAckText')?.value || '').trim(),
        allowWechat: slangNode('rtAllowWechat')?.checked === true,
        streamFirstBubble: slangNode('rtStreamFirstBubble')?.checked !== false,
        bootPrewarm: slangNode('rtBootPrewarm')?.checked !== false,
    };
    const r = await api('/api/remote-task/config', 'POST', payload);
    if (msg) {
        if (r.ok) {
            msg.textContent = r.config?.enabled
                ? `✅ 已开启远程派活${r.mcpRefreshed ? '（客户端 MCP 已热挂载）' : ''}`
                : `✅ 已物理关闭并断电清理${r.mcpRefreshed ? '（客户端 MCP 已热卸载）' : ''}`;
            msg.className = 'meta ok';
        }
        else {
            msg.textContent = '❌ ' + (r.error || '保存失败');
            msg.className = 'meta err';
        }
    }
    if (r.ok) {
        renderRemoteTaskStatus(r.config, r.status || {});
    }
}
slangNode('rtEnabled')?.addEventListener('change', () => {
    void saveRemoteTaskConfig({ fromToggle: true });
});
slangNode('rtSaveBtn')?.addEventListener('click', () => {
    void saveRemoteTaskConfig({ fromToggle: false });
});
slangNode('rtRefreshBtn')?.addEventListener('click', () => {
    void loadRemoteTaskPanel({ fillForm: false });
});
slangNode('rtPrewarmBtn')?.addEventListener('click', async () => {
    const msg = slangNode('rtSaveMsg');
    if (msg) {
        msg.textContent = '正在预热备用任务会话…';
        msg.className = 'meta';
    }
    const model = slangNode('rtModel')?.value || 'pro';
    const r = await api('/api/remote-task/prewarm', 'POST', { model });
    if (msg) {
        msg.textContent = r.ok
            ? `🔥 预热就绪 (${r.cascadeId?.slice(0, 12) || model})`
            : '⚠️ ' + (r.error || '未检测到运行中的桌面客户端 LS');
        msg.className = r.ok ? 'meta ok' : 'meta err';
    }
    void loadRemoteTaskPanel({ fillForm: false });
});
let __jrCachedItems = [];
let __jrCachedConfig = null;
function formatJrTime(ms) {
    const n = Number(ms) || 0;
    if (!n)
        return '—';
    try {
        return new Date(n).toLocaleString('zh-CN', {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        });
    }
    catch {
        return '—';
    }
}
function renderJoinRequestsBadge(cfg, counts = {}) {
    const badge = slangNode('jrStatusBadge');
    const bodyWrap = slangNode('jrConfigBody');
    const syncBtn = slangNode('jrSyncBtn');
    if (!badge)
        return;
    const enabled = cfg?.enabled === true;
    if (bodyWrap)
        bodyWrap.style.opacity = enabled ? '1' : '0.64';
    if (syncBtn)
        syncBtn.disabled = !enabled;
    const pendingCnt = Number(counts?.pending) || 0;
    if (!enabled) {
        badge.textContent = '物理已断电 · 0 拦截';
        badge.className = 'pill b';
    }
    else if (pendingCnt > 0) {
        badge.textContent = `待审批 ${pendingCnt} 条`;
        badge.className = 'pill r';
    }
    else {
        badge.textContent = `监听就绪 · 已处理 ${(Number(counts?.approved) || 0) + (Number(counts?.rejected) || 0)}`;
        badge.className = 'pill g';
    }
}
function renderJoinRequestsTable(items = [], enabled = false) {
    const box = slangNode('jrListContainer');
    if (!box)
        return;
    __jrCachedItems = Array.isArray(items) ? items : [];
    if (!enabled && __jrCachedItems.length === 0) {
        box.textContent = '当前处于物理关闭状态（OneBot request 事件零拦截，无后台轮询开销）。';
        return;
    }
    if (__jrCachedItems.length === 0) {
        box.textContent = '当前筛选条件下暂无入群 / 邀群 / 好友验证申请。';
        return;
    }
    const kindMap = {
        group_add: ['加群', 'pill b'],
        group_invite: ['邀群', 'pill'],
        friend_add: ['好友', 'pill g'],
    };
    const statusMap = {
        pending: ['待审批', 'pill b'],
        processing: ['处理中', 'pill'],
        approved: ['已同意', 'pill g'],
        rejected: ['已拒绝', 'pill r'],
        failed: ['失败可重试', 'pill r'],
        expired: ['已失效', 'pill'],
    };
    const srcLabel = {
        auto_rule: '规则自动',
        console: '控制台',
        console_batch: '控制台批量',
        owner_cmd: '私聊指令',
        external: '手机端收敛',
        sync: '离线同步',
    };
    const rowsHtml = __jrCachedItems
        .map((it) => {
        const [kText, kCls] = kindMap[it.reqKind] || [it.reqKind, 'pill'];
        const [sText, sCls] = statusMap[it.status] || [it.status, 'pill'];
        const targetLabel = it.reqKind === 'friend_add'
            ? '添加机器人为好友'
            : `${it.groupName ? `${esc(it.groupName)} ` : ''}(${esc(it.groupId || '—')})`;
        const qqLvl = it.qqLevel ?? it.userLevel;
        const lvlBadge = Number(qqLvl) > 0 ? ` <span class="meta">Lv.${Number(qqLvl)}</span>` : '';
        const invId = it.invitorId || it.inviterId || '';
        const inviterLine = invId ? `<div class="meta">邀请人: <code>${esc(invId)}</code></div>` : '';
        const detailNote = it.rejectReason || it.friendRemark || it.errorMsg || '';
        const decInfo = it.decisionSource || detailNote
            ? `<div class="meta">${esc(srcLabel[it.decisionSource] || it.decisionSource || '')}${detailNote ? `${it.decisionSource ? ' · ' : ''}${esc(detailNote)}` : ''}</div>`
            : '';
        const actBtns = it.status === 'pending' || it.status === 'failed'
            ? `<div class="row" style="gap:5px;flex-wrap:nowrap">` +
                `<button type="button" class="small primary" data-jr-approve="${Number(it.id)}" ${enabled ? '' : 'disabled'}>同意</button>` +
                `<button type="button" class="small is-subtle-danger" data-jr-reject="${Number(it.id)}" ${enabled ? '' : 'disabled'}>拒绝</button>` +
                `</div>`
            : '<span class="meta">—</span>';
        return (`<tr>` +
            `<td style="white-space:nowrap"><b>#${esc(it.shortCode || `J${it.id}`)}</b><div class="meta">${esc(formatJrTime(it.createdAt))}</div></td>` +
            `<td style="white-space:nowrap"><span class="${kCls}">${esc(kText)}</span></td>` +
            `<td><b>${esc(it.userName || it.nickname || it.userId)}</b>${lvlBadge}<div class="meta"><code>${esc(it.userId)}</code></div>${inviterLine}</td>` +
            `<td>${targetLabel}</td>` +
            `<td style="max-width:280px;white-space:pre-wrap;word-break:break-word">${it.comment ? esc(it.comment) : '<span class="meta">（无验证留言）</span>'}</td>` +
            `<td style="white-space:nowrap"><span class="${sCls}">${esc(sText)}</span>${decInfo}</td>` +
            `<td style="white-space:nowrap">${actBtns}</td>` +
            `</tr>`);
    })
        .join('');
    box.innerHTML = `<table class="table"><thead><tr><th>编号 / 时间</th><th>类型</th><th>申请人</th><th>目标群 / 好友</th><th>验证留言（纯文本隔离）</th><th>状态</th><th>操作</th></tr></thead><tbody>${rowsHtml}</tbody></table>`;
    box.querySelectorAll('[data-jr-approve]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const id = Number(btn.getAttribute('data-jr-approve'));
            if (!id)
                return;
            btn.disabled = true;
            const r = await api('/api/join-requests/decide', 'POST', { id, approve: true });
            const msg = slangNode('jrSaveMsg');
            if (msg) {
                msg.textContent = r.ok ? `✅ 已同意 #J${id}` : '⚠️ ' + (r.error || '操作失败');
                msg.className = r.ok ? 'meta ok' : 'meta err';
            }
            void loadJoinRequestsList();
        });
    });
    box.querySelectorAll('[data-jr-reject]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const id = Number(btn.getAttribute('data-jr-reject'));
            if (!id)
                return;
            const defReason = slangNode('jrDefaultRejectReason')?.value?.trim() || '';
            btn.disabled = true;
            const r = await api('/api/join-requests/decide', 'POST', { id, approve: false, reason: defReason });
            const msg = slangNode('jrSaveMsg');
            if (msg) {
                msg.textContent = r.ok ? `❌ 已拒绝 #J${id}` : '⚠️ ' + (r.error || '操作失败');
                msg.className = r.ok ? 'meta ok' : 'meta err';
            }
            void loadJoinRequestsList();
        });
    });
}
async function loadJoinRequestsList() {
    if (!slangNode('jrListContainer'))
        return;
    try {
        const qs = new URLSearchParams({ limit: '50' });
        const st = slangNode('jrFilterStatus')?.value ?? 'pending';
        const kd = slangNode('jrFilterKind')?.value ?? '';
        const q = slangNode('jrFilterSearch')?.value?.trim() ?? '';
        if (st)
            qs.set('status', st);
        if (kd)
            qs.set('reqKind', kd);
        if (q)
            qs.set('q', q);
        const r = await api(`/api/join-requests/list?${qs.toString()}`);
        if (!r || !r.ok)
            return;
        renderJoinRequestsBadge(__jrCachedConfig || { enabled: r.enabled }, r.counts || {});
        renderJoinRequestsTable(r.items || [], Boolean(r.enabled));
    }
    catch {
        globalThis.noteFallback?.('slang-security:lookup:loadJoinRequestsList.URLSearchParams');
    }
}
async function loadJoinRequestsPanel({ fillForm = true } = {}) {
    const enabledEl = slangNode('jrEnabled');
    if (!enabledEl)
        return;
    try {
        const r = await api('/api/join-requests/config');
        if (r && r.ok) {
            const cfg = r.config || {};
            __jrCachedConfig = cfg;
            if (fillForm) {
                enabledEl.checked = cfg.enabled === true;
                const setVal = (id, v) => {
                    const el = slangNode(id);
                    if (el)
                        el.value = v;
                };
                setVal('jrGroupMode', cfg.groupMode || 'manual');
                setVal('jrInviteMode', cfg.inviteMode || 'manual');
                setVal('jrFriendMode', cfg.friendMode || 'manual');
                setVal('jrMinQqLevel', String(cfg.minQqLevel ?? 0));
                setVal('jrApproveKeywords', Array.isArray(cfg.approveKeywords) ? cfg.approveKeywords.join(', ') : '');
                setVal('jrRejectKeywords', Array.isArray(cfg.rejectKeywords) ? cfg.rejectKeywords.join(', ') : '');
                setVal('jrDefaultRejectReason', cfg.defaultRejectReason || '');
                setVal('jrFriendRemarkTemplate', cfg.friendRemarkTemplate || '');
                const notifyEl = slangNode('jrNotifyOwner');
                if (notifyEl)
                    notifyEl.checked = cfg.notifyOwnerDm !== false;
                const syncEl = slangNode('jrSyncOnConnect');
                if (syncEl)
                    syncEl.checked = cfg.syncOnConnect !== false;
            }
            renderJoinRequestsBadge(cfg, r.counts || {});
        }
        await loadJoinRequestsList();
    }
    catch {
        globalThis.noteFallback?.('slang-security:lookup:loadJoinRequestsPanel.loadJoinRequestsList');
    }
}
window.loadJoinRequestsPanel = loadJoinRequestsPanel;
async function saveJoinRequestsConfig({ fromToggle = false } = {}) {
    const enabledEl = slangNode('jrEnabled');
    if (!enabledEl)
        return;
    const msg = slangNode('jrSaveMsg');
    if (msg) {
        msg.textContent = fromToggle ? (enabledEl.checked ? '正在开启审批监控…' : '正在物理关闭审批监控…') : '保存中…';
        msg.className = 'meta';
    }
    const splitKw = (id) => (slangNode(id)?.value || '')
        .split(/[,，\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    const payload = {
        enabled: enabledEl.checked,
        groupMode: slangNode('jrGroupMode')?.value || 'manual',
        inviteMode: slangNode('jrInviteMode')?.value || 'manual',
        friendMode: slangNode('jrFriendMode')?.value || 'manual',
        minQqLevel: Math.max(0, Number(slangNode('jrMinQqLevel')?.value) || 0),
        approveKeywords: splitKw('jrApproveKeywords'),
        rejectKeywords: splitKw('jrRejectKeywords'),
        defaultRejectReason: (slangNode('jrDefaultRejectReason')?.value || '').trim(),
        friendRemarkTemplate: (slangNode('jrFriendRemarkTemplate')?.value || '').trim(),
        notifyOwnerDm: slangNode('jrNotifyOwner')?.checked !== false,
        syncOnConnect: slangNode('jrSyncOnConnect')?.checked !== false,
    };
    const r = await api('/api/join-requests/config', 'POST', payload);
    if (msg) {
        msg.textContent = r.ok
            ? r.config?.enabled
                ? '✅ 已开启入群与好友审批监控'
                : '✅ 已物理关闭入群与好友审批监控'
            : '❌ ' + (r.error || '保存失败');
        msg.className = r.ok ? 'meta ok' : 'meta err';
    }
    if (r.ok) {
        __jrCachedConfig = r.config;
        renderJoinRequestsBadge(r.config, r.counts || {});
        void loadJoinRequestsList();
    }
}
slangNode('jrEnabled')?.addEventListener('change', () => {
    void saveJoinRequestsConfig({ fromToggle: true });
});
slangNode('jrSaveBtn')?.addEventListener('click', () => {
    void saveJoinRequestsConfig({ fromToggle: false });
});
slangNode('jrRefreshBtn')?.addEventListener('click', () => {
    void loadJoinRequestsList();
});
slangNode('jrSyncBtn')?.addEventListener('click', async () => {
    const msg = slangNode('jrSaveMsg');
    if (msg) {
        msg.textContent = '正在向 OneBot 拉取离线系统申请…';
        msg.className = 'meta';
    }
    const r = await api('/api/join-requests/sync', 'POST', {});
    if (msg) {
        msg.textContent = r.ok
            ? `🔄 对账完成：拉取 ${r.pulled ?? 0} 条，新增入库 ${r.added ?? 0} 条`
            : '⚠️ ' + (r.error || '同步失败');
        msg.className = r.ok ? 'meta ok' : 'meta err';
    }
    void loadJoinRequestsList();
});
slangNode('jrFilterStatus')?.addEventListener('change', () => void loadJoinRequestsList());
slangNode('jrFilterKind')?.addEventListener('change', () => void loadJoinRequestsList());
slangNode('jrFilterSearch')?.addEventListener('input', () => void loadJoinRequestsList());
slangNode('jrBatchApproveBtn')?.addEventListener('click', async () => {
    const pendingIds = __jrCachedItems.filter((it) => it.status === 'pending').map((it) => it.id);
    if (!pendingIds.length) {
        uiAlert('当前列表中没有待审批的申请');
        return;
    }
    if (!(await uiConfirm(`确定批量同意当前列表中的 ${pendingIds.length} 条待审申请吗？`)))
        return;
    const r = await api('/api/join-requests/batch', 'POST', { ids: pendingIds, approve: true });
    const msg = slangNode('jrSaveMsg');
    if (msg) {
        msg.textContent = r.ok
            ? `✅ 批量同意完成：成功 ${r.succeeded}/${r.total}`
            : '❌ ' + (r.error || '批量操作失败');
        msg.className = r.ok ? 'meta ok' : 'meta err';
    }
    void loadJoinRequestsList();
});
slangNode('jrBatchRejectBtn')?.addEventListener('click', async () => {
    const pendingIds = __jrCachedItems.filter((it) => it.status === 'pending').map((it) => it.id);
    if (!pendingIds.length) {
        uiAlert('当前列表中没有待审批的申请');
        return;
    }
    if (!(await uiConfirm(`确定批量拒绝当前列表中的 ${pendingIds.length} 条待审申请吗？`)))
        return;
    const defReason = slangNode('jrDefaultRejectReason')?.value?.trim() || '';
    const r = await api('/api/join-requests/batch', 'POST', { ids: pendingIds, approve: false, reason: defReason });
    const msg = slangNode('jrSaveMsg');
    if (msg) {
        msg.textContent = r.ok
            ? `❌ 批量拒绝完成：成功 ${r.succeeded}/${r.total}`
            : '❌ ' + (r.error || '批量操作失败');
        msg.className = r.ok ? 'meta ok' : 'meta err';
    }
    void loadJoinRequestsList();
});
slangNode('jrClearHandledBtn')?.addEventListener('click', async () => {
    const r = await api('/api/join-requests/clear', 'POST', { beforeDays: 0 });
    const msg = slangNode('jrSaveMsg');
    if (msg && r.ok) {
        msg.textContent = `🧹 已清理 ${r.deleted ?? 0} 条已处理历史记录`;
        msg.className = 'meta ok';
    }
    void loadJoinRequestsList();
});
