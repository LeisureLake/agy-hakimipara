document.getElementById('v2OwnerProactiveBack')?.addEventListener('click', () => closeOwnerProactivePage());
document.getElementById('v2OpRefreshBtn')?.addEventListener('click', async () => {
    try {
        await fetchOwnerProactiveStatus({ hydrateForm: true });
        showConsoleToast('✅ 已刷新作息与闹钟状态');
    }
    catch (err) {
        showConsoleToast('❌ 刷新失败：' + (err?.message ?? err));
    }
});
document.getElementById('v2OpPreferredPlatform')?.addEventListener('change', async (ev) => {
    const preferredPlatform = ev.target.value || 'last_active';
    try {
        const r = await api('/api/socialV2/config', 'POST', { proactive: { ownerSchedule: { preferredPlatform } } });
        if (!r?.ok)
            throw new Error(r?.error || '保存失败');
        await fetchOwnerProactiveStatus({ hydrateForm: false });
        showConsoleToast('已更新主动关怀首选平台');
    }
    catch (err) {
        showConsoleToast('首选平台保存失败：' + (err?.message ?? err));
    }
});
function setOwnerProactiveSubTab(tabName) {
    document.querySelectorAll('#v2OpTabs [data-op-tab]').forEach((b) => {
        const active = b.dataset.opTab === tabName;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('#v2OwnerProactivePage [data-op-panel]').forEach((p) => {
        p.hidden = p.dataset.opPanel !== tabName;
    });
    document.getElementById('v2OpTabs')?.__lgSeg?.sync?.();
}
document.getElementById('v2OpTabs')?.addEventListener('click', (ev) => {
    const btn = ev.target?.closest?.('[data-op-tab]');
    if (!btn)
        return;
    setOwnerProactiveSubTab(btn.dataset.opTab);
});
let __opAutoSaveTimer = null;
async function saveOwnerProactiveScheduleFromUi({ silentToast = false } = {}) {
    const msg1 = document.getElementById('v2OpSaveMsg');
    const msg2 = document.getElementById('v2OpAlarmSaveMsg');
    const pendingTxt = silentToast ? '自动保存中…' : '保存中…';
    if (msg1)
        msg1.textContent = pendingTxt;
    if (msg2)
        msg2.textContent = pendingTxt;
    try {
        const ownerSchedule = collectOwnerProactiveScheduleFromForm();
        const r = await api('/api/socialV2/config', 'POST', { proactive: { ownerSchedule } });
        if (!r?.ok)
            throw new Error(r?.error || '保存失败');
        const st = await fetchOwnerProactiveStatus({ hydrateForm: !silentToast });
        const covWarnTxt = st?.coverage && !st.coverage.ok ? '（注意：24小时时段存在漏配或重叠，请查看上方黄字提示）' : '';
        const doneTxt = `✅ 已自动保存并立即重排${covWarnTxt}`;
        if (msg1)
            msg1.textContent = doneTxt;
        if (msg2)
            msg2.textContent = doneTxt;
        if (typeof window !== 'undefined' && window.__lgAppleMotion?.showAutoSaveWhisper) {
            window.__lgAppleMotion.showAutoSaveWhisper('section-social-v2');
        }
        if (!silentToast || covWarnTxt) {
            showConsoleToast(covWarnTxt ? '⚠️ 已保存，但 6 时段存在漏配或重叠' : '✅ 配置已保存并立即生效');
        }
    }
    catch (err) {
        const errTxt = '❌ 保存失败：' + (err?.message ?? err);
        if (msg1)
            msg1.textContent = errTxt;
        if (msg2)
            msg2.textContent = errTxt;
        showConsoleToast(errTxt);
    }
}
document.getElementById('v2OwnerProactivePage')?.addEventListener('change', (ev) => {
    if (typeof window !== 'undefined' && (window.__opHydratingForm || window.__v2HydratingForm))
        return;
    const t = ev?.target;
    if (!t || !t.matches || !t.matches('input,select,textarea'))
        return;
    if (t.id === 'v2OpMasterSwitch' || t.id === 'v2OpPreferredPlatform')
        return;
    if (__opAutoSaveTimer)
        clearTimeout(__opAutoSaveTimer);
    __opAutoSaveTimer = setTimeout(() => {
        __opAutoSaveTimer = null;
        void saveOwnerProactiveScheduleFromUi({ silentToast: true });
    }, 360);
});
document.getElementById('v2OpResetDefaultBtn')?.addEventListener('click', async () => {
    if (!(await uiConfirm('确定恢复默认 6 时段作息权重与三档闹钟设置？')))
        return;
    try {
        const r = await api(ownerProactiveActionApi, 'POST', { action: 'reset_default_schedule' });
        if (!r?.ok)
            throw new Error(r?.error || '恢复失败');
        if (r.status) {
            ownerProactiveLastStatus = r.status;
            renderOwnerProactiveLiveCards(r.status);
            hydrateOwnerProactiveForm(r.status.schedule);
        }
        else {
            await fetchOwnerProactiveStatus({ hydrateForm: true });
        }
        showConsoleToast('✅ 已恢复默认作息与闹钟设置');
    }
    catch (err) {
        showConsoleToast('❌ 恢复默认失败：' + (err?.message ?? err));
    }
});
document.getElementById('v2OwnerProactivePage')?.addEventListener('click', async (ev) => {
    if (ev.target?.closest?.('[data-op-save]')) {
        void saveOwnerProactiveScheduleFromUi();
        return;
    }
    const cancelBtn = ev.target?.closest?.('[data-op-cancel-alarm]');
    if (cancelBtn) {
        const alarmId = cancelBtn.dataset.opCancelAlarm;
        cancelBtn.disabled = true;
        try {
            const r = await api(ownerProactiveActionApi, 'POST', { action: 'cancel_alarm', alarmId });
            if (!r?.ok)
                throw new Error(r?.error || '取消失败');
            if (r.status) {
                ownerProactiveLastStatus = r.status;
                renderOwnerProactiveLiveCards(r.status);
            }
            else {
                await fetchOwnerProactiveStatus({ hydrateForm: false });
            }
            showConsoleToast('✅ 已结束该事件闹钟');
        }
        catch (err) {
            showConsoleToast('❌ 结束闹钟失败：' + (err?.message ?? err));
        }
        finally {
            cancelBtn.disabled = false;
        }
        return;
    }
    const btn = ev.target?.closest?.('[data-op-action]');
    if (!btn)
        return;
    const action = btn.dataset.opAction;
    const msg = document.getElementById('v2OpActionMsg');
    btn.disabled = true;
    if (msg)
        msg.textContent = '执行中…';
    try {
        const r = await api(ownerProactiveActionApi, 'POST', { action });
        if (!r?.ok)
            throw new Error(r?.error || r?.reason || '执行失败');
        if (r.status) {
            ownerProactiveLastStatus = r.status;
            renderOwnerProactiveLiveCards(r.status);
        }
        else {
            await fetchOwnerProactiveStatus({ hydrateForm: false });
        }
        const labels = {
            reschedule: '已重新随机排期',
            run_check_now: r.triggered ? '已唤醒模型自主思考' : `本次未唤醒（${r.reason || '不满足条件'}）`,
            force_trigger: '已强制唤醒模型思考',
            enter_sleep: '已开启休眠并设早安催醒闹钟',
            cancel_sleep: '已取消休眠并恢复 6 时段循环',
            wake_reset: '已重置全部状态并重新排期',
            clear_logs: '已清空运行日志',
        };
        const text = labels[action] || '执行成功';
        if (msg)
            msg.textContent = '✅ ' + text;
        showConsoleToast('✅ ' + text);
    }
    catch (err) {
        if (msg)
            msg.textContent = '❌ ' + (err?.message ?? err);
        showConsoleToast('❌ ' + (err?.message ?? err));
    }
    finally {
        btn.disabled = false;
    }
});
document.getElementById('v2GroupProactiveList')?.addEventListener('change', (ev) => {
    const input = ev.target.closest('[data-proactive-group]');
    if (!input)
        return;
    const write = saveProactiveGroup(input);
    proactiveGroupWrites.add(write);
    void write.finally(() => proactiveGroupWrites.delete(write));
});
document.getElementById('v2HubFilters')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-hub-filter]');
    if (!btn)
        return;
    v2HubFilter = btn.dataset.hubFilter;
    renderV2FeatureHub({ animate: true });
});
document.getElementById('v2HubSearch')?.addEventListener('input', (ev) => {
    v2HubQuery = String(ev.target.value || '')
        .trim()
        .toLowerCase();
    renderV2FeatureHub();
});
document.getElementById('v2RemindersDetails')?.addEventListener('toggle', function () {
    if (this.open && typeof refreshReminders === 'function')
        void refreshReminders();
});
// 新人欢迎的模式与模板已移入功能卡片：修改后单独即时保存。
for (const id of ['v2GroupWelcomeMode', 'v2GroupWelcomeTemplate']) {
    document.getElementById(id)?.addEventListener('change', async () => {
        if (typeof window !== 'undefined' && window.__v2HydratingForm)
            return;
        try {
            const r = await api('/api/socialV2/config', 'POST', {
                groupWelcome: {
                    mode: document.getElementById('v2GroupWelcomeMode')?.value === 'ai'
                        ? 'ai'
                        : 'template',
                    template: (document.getElementById('v2GroupWelcomeTemplate')?.value || '').trim() ||
                        '欢迎 {name} 进群玩呀~',
                },
                activePreset: '',
            });
            if (r?.ok)
                markV2ManualPresetState();
            showConsoleToast(r?.ok ? '✅ 新人欢迎设置已自动保存' : '❌ 保存失败：' + (r?.error || '未知错误'));
        }
        catch (err) {
            showConsoleToast('❌ 保存失败：' + (err?.message ?? err));
        }
    });
}
// 对话合并等待期、独立私聊防抢话等待期与最长等待秒数：边界修正后单独即时保存，卡片框与高级设置框双向联动。
for (const id of [
    'v2MessageMergeWaitSec',
    'v2PrivateMergeWaitCardSec',
    'v2PrivateMergeWaitSec',
    'v2MessageMergeMaxWaitSec',
]) {
    document.getElementById(id)?.addEventListener('change', async (ev) => {
        if (typeof window !== 'undefined' && window.__v2HydratingForm)
            return;
        const waitEl = document.getElementById('v2MessageMergeWaitSec');
        const privCardEl = document.getElementById('v2PrivateMergeWaitCardSec');
        const privAdvEl = document.getElementById('v2PrivateMergeWaitSec');
        const maxEl = document.getElementById('v2MessageMergeMaxWaitSec');
        if (!waitEl || !maxEl)
            return;
        let waitSec = Number(waitEl.value);
        if (!Number.isFinite(waitSec))
            waitSec = 2;
        waitSec = Math.min(30, Math.max(0.5, Math.round(waitSec * 10) / 10));
        const privSrcEl = ev?.target?.id === 'v2PrivateMergeWaitSec' ? privAdvEl : privCardEl || privAdvEl;
        let privSec = Number(privSrcEl?.value);
        if (!Number.isFinite(privSec) || privSec <= 0)
            privSec = 0.6;
        privSec = Math.min(30, Math.max(0.2, Math.round(privSec * 10) / 10));
        let maxSec = Number(maxEl.value);
        if (!Number.isFinite(maxSec))
            maxSec = 10;
        maxSec = Math.min(60, Math.max(Math.max(waitSec, 1), Math.round(maxSec)));
        waitEl.value = String(waitSec);
        if (privCardEl)
            privCardEl.value = String(privSec);
        if (privAdvEl)
            privAdvEl.value = String(privSec);
        maxEl.value = String(maxSec);
        try {
            const r = await api('/api/socialV2/config', 'POST', {
                wake: {
                    messageMergeWaitMs: Math.round(waitSec * 1000),
                    privateMessageMergeWaitMs: Math.round(privSec * 1000),
                    messageMergeMaxWaitMs: Math.round(maxSec * 1000),
                },
                activePreset: '',
            });
            if (r?.ok)
                markV2ManualPresetState();
            showConsoleToast(r?.ok
                ? `✅ 合并与防抢话已自动保存（群聊 ${waitSec}s / 私聊 ${privSec}s / 最长 ${maxSec}s）`
                : '❌ 保存失败：' + (r?.error || '未知错误'));
        }
        catch (err) {
            showConsoleToast('❌ 保存失败：' + (err?.message ?? err));
        }
    });
}
// 高级参数里直接改源开关时，同步刷新功能卡片状态。
document.getElementById('section-social-v2')?.addEventListener('change', (ev) => {
    if (ev.target?.closest?.('#v2FeatureHub, #v2GroupProactivePage, #v2OwnerProactivePage, #v2MusicConfigPage'))
        return;
    if (ev.target?.type === 'checkbox')
        renderV2FeatureHub();
});
// 阻止折叠下拉框标题栏中的开关点击触发展开/收起，并手动切换内部开关状态
document.getElementById('v2OwnerProactivePage')?.addEventListener('click', (ev) => {
    const swLabel = ev.target?.closest?.('label[data-stop-summary-toggle]');
    if (!swLabel)
        return;
    ev.preventDefault();
    ev.stopPropagation();
    const inp = swLabel.querySelector('input[type="checkbox"]');
    if (!inp || inp.disabled || inp.__lgSaving)
        return;
    inp.checked = !inp.checked;
    window.__lgToggleEngine?.syncInput?.(inp);
    inp.dispatchEvent(new Event('change', { bubbles: true }));
});
