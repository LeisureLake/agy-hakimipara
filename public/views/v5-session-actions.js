// 试发走 /api/voice/send（操作者通道，凭控制台令牌），与 CLI 同一条路径 ——
// 所以这里能验证「白名单 / 时长体积上限 / 限流 / 文件名审计」是不是真的生效。
let voiceEntries = [];
let voiceLibraryLoaded = false;
// 只在首次进入/手动刷新时拉取：语音库会逐个 ffprobe 探测时长，放进 3 秒轮询会白白压网关。
async function loadVoiceLibrary(force) {
    if (voiceLibraryLoaded && force !== true)
        return;
    const box = document.getElementById('voiceList');
    const msg = document.getElementById('voiceMsg');
    try {
        const r = await api('/api/voice/list?probe=1');
        voiceEntries = Array.isArray(r.voices) ? r.voices : [];
        voiceLibraryLoaded = true;
        if (!voiceEntries.length) {
            box.innerHTML = '语音库是空的：把音频文件放进 <code>audio/</code> 后点「刷新语音库」。';
            return;
        }
        const limits = r.limits || {};
        box.innerHTML =
            '共 ' +
                voiceEntries.length +
                ' 个（上限：' +
                (limits.maxSeconds || '?') +
                ' 秒 / ' +
                Math.round((limits.maxBytes || 0) / 1024 / 1024) +
                ' MiB / ' +
                (limits.maxPerMinute || '?') +
                ' 每分钟）：<br>' +
                voiceEntries
                    .map((v, i) => {
                    const bad = v.ok === false;
                    // v.name / v.error / v.detail 来自语音库的文件名与探测结果，属于**外部数据**：
                    // 语音库目录里放一个名为 `x<img src=x onerror=...>.mp3` 的文件即可注入脚本
                    // （CSP 允许 unsafe-inline，拦不住内联事件处理器）。所有插值都必须过 esc()。
                    return ('<label style="display:block;margin:2px 0">' +
                        '<input type="radio" name="voicePick" value="' +
                        i +
                        '"' +
                        (i === 0 ? ' checked' : '') +
                        '> ' +
                        '<code>' +
                        esc(v.name) +
                        '</code> ' +
                        (bad ? '❌ ' + esc(v.error || '不可用') : esc(v.detail || '')) +
                        '</label>');
                })
                    .join('');
    }
    catch (error) {
        box.textContent = '加载失败：' + (error instanceof Error ? error.message : error);
    }
    if (msg)
        msg.textContent = '';
}
async function sendVoiceFromConsole() {
    const msg = document.getElementById('voiceMsg');
    const target = document.getElementById('voiceSendTarget').value.trim();
    const dryRun = document.getElementById('voiceSendDryRun').checked;
    const pick = document.querySelector('input[name="voicePick"]:checked');
    if (!target) {
        msg.textContent = '❌ 请填发送目标（如 group:100005）';
        msg.className = 'meta err';
        return;
    }
    if (!pick) {
        msg.textContent = '❌ 先刷新语音库并选中一个音频';
        msg.className = 'meta err';
        return;
    }
    const entry = voiceEntries[Number(pick.value)];
    msg.textContent = '发送中…';
    msg.className = 'meta';
    try {
        const r = await api('/api/voice/send', 'POST', { target, file: entry.name, dryRun });
        if (r.dryRun) {
            msg.textContent = '✅ 校验通过（未发送）：' + (r.detail || '');
            msg.className = 'meta ok';
        }
        else if (r.ok) {
            msg.textContent =
                '✅ 已发出 messageId=' +
                    (r.messageId ?? '?') +
                    (r.detail ? '（' + r.detail + '）' : '') +
                    (r.verified ? '，已回读校验为语音段' : '，未能回读校验');
            msg.className = 'meta ok';
        }
        else {
            msg.textContent = '❌ ' + (r.error || '失败');
            msg.className = 'meta err';
        }
    }
    catch (error) {
        msg.textContent = '❌ ' + (error instanceof Error ? error.message : error);
        msg.className = 'meta err';
    }
}
// ── 持久化每日闹钟与定时提醒管理 ─────────────────────────────────────────────
function renderRemindersList() {
    const badge = document.getElementById('v2RemCountBadge');
    if (badge)
        badge.textContent = remindersCache.length ? `· 共 ${remindersCache.length} 条` : '· 暂无';
    const box = document.getElementById('remListBody');
    if (!box)
        return;
    if (!remindersCache.length) {
        box.innerHTML =
            '<div class="meta">当前尚未设置任何持久化闹钟；在 QQ 聊天中直接告诉哈基米“每天 07:30 叫我起床”即可自动写入，也可在下方展开手动补录。</div>';
        return;
    }
    const typeLabels = { daily: '每天', weekdays: '工作日', once: '单次' };
    box.replaceChildren();
    for (const rem of remindersCache) {
        const row = document.createElement('div');
        row.style.cssText =
            'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:10px;border:1px solid var(--border-subtle);background:var(--surface-sunken);margin-bottom:8px';
        const left = document.createElement('div');
        left.style.cssText = 'flex:1;min-width:min(220px,100%)';
        const targetName = typeof getLiveSessionDisplayName === 'function' ? getLiveSessionDisplayName(rem.key) : '';
        const titleLine = document.createElement('div');
        titleLine.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px';
        const schedBadge = rem.scheduleType === 'once' && rem.date
            ? `${typeLabels.once} ${rem.date} ${rem.time}`
            : `${typeLabels[rem.scheduleType] || rem.scheduleType} ${rem.time}`;
        titleLine.innerHTML =
            `<span class="pill ${rem.enabled ? 'g' : ''}">${rem.enabled ? '✅ 启用中' : '⏸ 已暂停'}</span>` +
                `<b>${esc(schedBadge)}</b>` +
                `<code>${esc(targetName ? `${targetName} (${rem.key})` : rem.key)}</code>` +
                (rem.speakVoice ? '<span class="pill b">🎙️ 语音</span>' : '') +
                `<span class="meta">来源:${rem.createdBy === 'agent' ? '对话创建' : '控制台'} · 已触发 ${Number(rem.triggerCount) || 0} 次</span>`;
        const msgDiv = document.createElement('div');
        msgDiv.textContent = rem.message;
        left.append(titleLine, msgDiv);
        const actions = document.createElement('div');
        actions.className = 'row';
        actions.style.gap = '6px';
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'small';
        toggleBtn.textContent = rem.enabled ? '⏸ 暂停' : '▶ 启用';
        toggleBtn.addEventListener('click', async () => {
            toggleBtn.disabled = true;
            try {
                const r = await api('/api/reminders/toggle', 'POST', { id: rem.id, enabled: !rem.enabled });
                if (r?.ok) {
                    remindersCache = Array.isArray(r.reminders) ? r.reminders : remindersCache;
                    renderRemindersList();
                }
            }
            finally {
                toggleBtn.disabled = false;
            }
        });
        const testBtn = document.createElement('button');
        testBtn.type = 'button';
        testBtn.className = 'small';
        testBtn.textContent = '🔔 测试触发';
        testBtn.addEventListener('click', async () => {
            testBtn.disabled = true;
            try {
                const r = await api('/api/reminders/trigger', 'POST', { id: rem.id });
                const okMsg = r?.deliveryState === 'queued_in_bridge'
                    ? '⏳ 闹钟已暂存到桥接离线队列（等待引擎就绪）'
                    : '✅ 闹钟已由 AI 引擎接单执行（QQ 实际送达以会话消息为准）';
                showConsoleToast(r?.ok ? okMsg : '❌ ' + (r?.error || r?.reason || '触发失败'));
            }
            finally {
                testBtn.disabled = false;
            }
        });
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'small is-subtle-danger';
        delBtn.textContent = '删除';
        delBtn.addEventListener('click', async () => {
            delBtn.disabled = true;
            try {
                const r = await api('/api/reminders/delete', 'POST', { id: rem.id });
                if (r?.ok) {
                    remindersCache = Array.isArray(r.reminders)
                        ? r.reminders
                        : remindersCache.filter((x) => x.id !== rem.id);
                    renderRemindersList();
                    showConsoleToast('🗑 已删除该闹钟');
                }
            }
            finally {
                delBtn.disabled = false;
            }
        });
        actions.append(toggleBtn, testBtn, delBtn);
        row.append(left, actions);
        box.appendChild(row);
    }
}
async function refreshReminders() {
    const box = document.getElementById('remListBody');
    if (!box)
        return;
    const seq = ++remReqSeq;
    try {
        const r = await api('/api/reminders');
        if (seq !== remReqSeq || !r?.ok)
            return;
        remindersCache = Array.isArray(r.reminders) ? r.reminders : [];
        renderRemindersList();
    }
    catch {
        globalThis.noteFallback?.('sessions:fallback:refreshReminders.api');
    }
}
document.getElementById('remRefreshBtn')?.addEventListener('click', () => void refreshReminders());
document.getElementById('remKeyPicker')?.addEventListener('change', function () {
    const keyInput = document.getElementById('remKeyInput');
    if (keyInput && this.value)
        keyInput.value = this.value;
});
document.getElementById('remScheduleType')?.addEventListener('change', function () {
    const dateEl = document.getElementById('remDateInput');
    if (dateEl)
        dateEl.hidden = this.value !== 'once';
});
document.getElementById('remAddBtn')?.addEventListener('click', async function () {
    const msgEl = document.getElementById('remMsg');
    const key = document.getElementById('remKeyInput')?.value?.trim() || '';
    const scheduleType = document.getElementById('remScheduleType')?.value || 'daily';
    const time = document.getElementById('remTimeInput')?.value || '';
    const date = scheduleType === 'once'
        ? document.getElementById('remDateInput')?.value || ''
        : '';
    const message = document.getElementById('remMessageInput')?.value?.trim() || '';
    const speakVoice = Boolean(document.getElementById('remSpeakVoice')?.checked);
    if (!key || !time || !message) {
        if (msgEl) {
            msgEl.textContent = '❌ 请填写目标会话、时间与提醒内容';
            msgEl.className = 'meta err';
        }
        return;
    }
    this.disabled = true;
    try {
        const r = await api('/api/reminders/add', 'POST', { key, scheduleType, time, date, message, speakVoice });
        if (r?.ok) {
            remindersCache = Array.isArray(r.reminders) ? r.reminders : remindersCache;
            renderRemindersList();
            const inp = document.getElementById('remMessageInput');
            if (inp)
                inp.value = '';
            if (msgEl) {
                msgEl.textContent = '✅ 已保存持久化闹钟（重启不丢失）';
                msgEl.className = 'meta ok';
            }
            showConsoleToast('✅ 闹钟已保存');
        }
        else if (msgEl) {
            msgEl.textContent = '❌ ' + (r?.error || '添加失败');
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
