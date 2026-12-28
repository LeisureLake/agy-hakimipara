function v2ToolLogCell(value, tool) {
    const text = value == null ? '' : String(value);
    if (!text)
        return '<span class="meta">-</span>';
    const summary = tool ? summarizeToolArgs(tool, text) : text;
    const short = summary.length > 100 ? summary.slice(0, 100) + '…' : summary;
    return `<span class="tool-log-cell" data-full="${esc(text)}" data-short="${esc(short)}" title="点击查看完整 JSON">${esc(short)}</span>`;
}
function renderV2ToolLog(entries) {
    const box = document.getElementById('v2ToolLogOutput');
    const list = entries || [];
    if (!list.length) {
        patchHtmlIfChanged(box, renderAppleEmptyState({ icon: 'tray', title: '暂无工具调用记录' }));
        return;
    }
    let html = '<table><tr><th>时间</th><th>会话 key</th><th>工具名</th><th>状态</th><th>参数</th><th>错误信息</th></tr>';
    for (const e of list) {
        const time = e.time ? new Date(e.time).toLocaleString() : '-';
        const key = esc(e.key || '');
        const tool = esc(e.tool || '-');
        const status = v2ToolLogStatus(e);
        const params = e.type === 'call' ? v2ToolLogCell(e.args, e.tool) : '<span class="meta">-</span>';
        const error = e.type === 'result' ? v2ToolLogCell(e.error) : '<span class="meta">-</span>';
        html += `<tr><td>${esc(time)}</td><td>${key}</td><td>${tool}</td><td>${status}</td><td>${params}</td><td>${error}</td></tr>`;
    }
    html += '</table>';
    box.innerHTML = html;
}
function loadV2ToolLog() {
    return api('/api/socialV2/tool-log?limit=200')
        .then((r) => {
        renderV2ToolLog(r.entries || []);
    })
        .catch(() => {
        renderV2ToolLog([]);
    });
}
document.getElementById('v2ToolLogOutput').addEventListener('click', (ev) => {
    const cell = ev.target.closest('.tool-log-cell');
    if (!cell)
        return;
    const full = cell.dataset.full;
    const short = cell.dataset.short;
    if (cell.classList.contains('expanded')) {
        cell.classList.remove('expanded');
        cell.textContent = short;
    }
    else {
        cell.classList.add('expanded');
        cell.textContent = full;
    }
});
function renderV2Memory() { }
function loadV2Memory() { }
// 发言模式保存栏：仅在 data-v2-config-scope 范围内有未保存修改时浮出
function animateSaveBarFlag(bar, cls, on) {
    if (!bar || !bar.classList)
        return;
    const wasVisible = bar.classList.contains('is-dirty') || bar.classList.contains('is-saved');
    if (on) {
        if (bar.__lgCloseTimer) {
            clearTimeout(bar.__lgCloseTimer);
            bar.__lgCloseTimer = 0;
        }
        bar.classList.remove('is-closing');
        bar.classList.add(cls);
        return;
    }
    bar.classList.remove(cls);
    const stillVisible = bar.classList.contains('is-dirty') || bar.classList.contains('is-saved');
    if (wasVisible && !stillVisible) {
        const root = document.documentElement;
        const variant = root?.dataset?.themeVariant || '';
        const skipAnim = Boolean(root?.classList?.contains('spring-reduced-motion') ||
            variant === 'google-dark' ||
            variant === 'google-light');
        if (skipAnim) {
            bar.classList.remove('is-closing');
            return;
        }
        bar.classList.add('is-closing');
        if (bar.__lgCloseTimer)
            clearTimeout(bar.__lgCloseTimer);
        bar.__lgCloseTimer = setTimeout(() => {
            bar.__lgCloseTimer = 0;
            bar.classList.remove('is-closing');
        }, 185);
    }
}
if (typeof window !== 'undefined') {
    window.__lgAnimateSaveBarFlag = animateSaveBarFlag;
}
const v2Dirty = new Set();
const V2_SELF_SAVING_CONTROL_IDS = new Set([
    'v2PreSleepWaitCardMin',
    'v2PreSleepWaitMin',
    'v2MessageMergeWaitSec',
    'v2PrivateMergeWaitCardSec',
    'v2MessageMergeMaxWaitSec',
    'v2GroupWelcomeMode',
    'v2GroupWelcomeTemplate',
    'v2RepeatChainThreshold',
    'v2RepeatChainMaxChars',
    'v2RepeatChainAllowInAtOnly',
    'v2LockAgentWakeOverride',
]);
let __v2ScopedAutoSaveTimer = null;
function syncV2SaveBar() {
    if (typeof window !== 'undefined' && window.HakimiStore)
        window.HakimiStore.markDirty('social-v2', v2Dirty.size > 0);
    const bar = document.getElementById('v2SaveBar');
    const hint = document.getElementById('v2DirtyHint');
    if (!bar)
        return;
    const showFailureBar = v2AutoSaveFailed && v2Dirty.size > 0;
    animateSaveBarFlag(bar, 'is-dirty', showFailureBar);
    if (hint) {
        hint.textContent = showFailureBar ? `自动保存失败（${v2Dirty.size} 项待重试）` : '';
    }
    updateV2PromptOverheadCard();
}
function cancelScopedV2AutoSave() {
    if (__v2ScopedAutoSaveTimer) {
        clearTimeout(__v2ScopedAutoSaveTimer);
        __v2ScopedAutoSaveTimer = null;
    }
}
if (typeof window !== 'undefined')
    window.__cancelScopedV2AutoSave = cancelScopedV2AutoSave;
function scheduleScopedV2AutoSave(delayMs = 300) {
    if (__v2ScopedAutoSaveTimer)
        clearTimeout(__v2ScopedAutoSaveTimer);
    __v2ScopedAutoSaveTimer = setTimeout(async () => {
        __v2ScopedAutoSaveTimer = null;
        const ok = await saveV2Config({ silentAutoSave: true });
        if (ok) {
            v2Dirty.clear();
        }
        syncV2SaveBar();
    }, delayMs);
}
function onV2ConfigEdit(ev) {
    if (ev && ev.type === 'change')
        ev.__v2AutoSaveHandled = true;
    if (typeof window !== 'undefined' && (window.__v2HydratingForm || window.__cgHydratingForm))
        return;
    const el = ev.target;
    if (!el || !el.closest || !el.closest('#section-social-v2'))
        return;
    if (!el.matches('input,select,textarea'))
        return;
    if (el.dataset?.noAutosave === '1')
        return;
    if (V2_SELF_SAVING_CONTROL_IDS.has(el.id)) {
        updateV2PromptOverheadCard();
        return;
    }
    if (el.closest('#cgEditPanel, .wake-slider-bar, #v2SmartChimeSection, #v2FeatureHub, #v2GroupProactivePage, #v2OwnerProactivePage, #v2MusicConfigPage, #v2PresetEditorBar')) {
        updateV2PromptOverheadCard();
        return;
    }
    if (el.closest('[data-v2-config-scope]')) {
        if (el.id === 'v2RecProb') {
            const ps = document.getElementById('v2ProbSlider');
            if (ps)
                ps.value = String(Math.min(30, Math.max(0, Math.round((Number(el.value) || 0) * 100))));
        }
        else if (el.id === 'v2MaxWakeHour') {
            const hs = document.getElementById('v2HourLimitSlider');
            if (hs)
                hs.value = String(Math.min(60, Math.max(5, Math.round(Number(el.value) || 12))));
        }
        else if (el.id === 'v2StickerSendProb') {
            const ss = document.getElementById('v2StickerProbSlider');
            if (ss)
                ss.value = String(Math.min(100, Math.max(0, Math.round((Number(el.value) || 0) * 100))));
        }
        v2Dirty.add(el.id || el.dataset.v2Tool || el.name || 'v2');
        updateV2PromptOverheadCard();
        const type = String(el.type || '').toLowerCase();
        const isImmediateControl = el.tagName === 'SELECT' || type === 'checkbox' || type === 'radio' || type === 'range';
        if (ev.type === 'input' && isImmediateControl)
            return;
        scheduleScopedV2AutoSave(ev.type === 'input' ? 550 : 280);
    }
    else {
        updateV2PromptOverheadCard();
    }
}
document.getElementById('section-social-v2')?.addEventListener('input', onV2ConfigEdit);
document.getElementById('section-social-v2')?.addEventListener('change', onV2ConfigEdit);
async function saveV2ConfigAndClear() {
    if (__v2ScopedAutoSaveTimer) {
        clearTimeout(__v2ScopedAutoSaveTimer);
        __v2ScopedAutoSaveTimer = null;
    }
    const ok = await saveV2Config();
    if (ok) {
        v2Dirty.clear();
        v2AutoSaveFailed = false;
        const bar = document.getElementById('v2SaveBar');
        animateSaveBarFlag(bar, 'is-saved', true);
        syncV2SaveBar();
        setTimeout(() => {
            animateSaveBarFlag(bar, 'is-saved', false);
            const msg = document.getElementById('v2ConfigMsg');
            if (msg)
                msg.textContent = '';
        }, 1600);
    }
    else {
        syncV2SaveBar();
    }
}
document.getElementById('v2ConfigSave').addEventListener('click', saveV2ConfigAndClear);
document.getElementById('v2ConfigSaveTop').addEventListener('click', saveV2ConfigAndClear);
document.getElementById('v2ConfigRevert')?.addEventListener('click', async () => {
    if (__v2ScopedAutoSaveTimer) {
        clearTimeout(__v2ScopedAutoSaveTimer);
        __v2ScopedAutoSaveTimer = null;
    }
    v2Dirty.clear();
    v2AutoSaveFailed = false;
    await loadV2Config();
    syncV2SaveBar();
    showConsoleToast('↩ 已重新读取并恢复已保存参数');
});
document.getElementById('voiceRefreshBtn').addEventListener('click', () => loadVoiceLibrary(true));
document.getElementById('voiceSendBtn').addEventListener('click', sendVoiceFromConsole);
async function refreshV2Activity() {
    try {
        const r = await api('/api/socialV2/activity');
        const el = document.getElementById('v2ActivityStatus');
        el.textContent = r.paused ? '已暂停' : '运行中';
        el.className = 'v2-run-pill ' + (r.paused ? 'err' : 'ok');
        const pauseBtn = document.getElementById('v2PauseBtn');
        const resumeBtn = document.getElementById('v2ResumeBtn');
        if (pauseBtn)
            pauseBtn.hidden = !!r.paused;
        if (resumeBtn)
            resumeBtn.hidden = !r.paused;
    }
    catch {
        globalThis.noteFallback?.('social-v2:fallback:refreshV2Activity.api');
    }
}
document.getElementById('v2PauseBtn').addEventListener('click', async () => {
    await api('/api/socialV2/activity', 'POST', { paused: true });
    refreshV2Activity();
});
document.getElementById('v2ResumeBtn').addEventListener('click', async () => {
    await api('/api/socialV2/activity', 'POST', { paused: false });
    refreshV2Activity();
});
document.getElementById('v2ResetBtn')?.addEventListener('click', async () => {
    if (!(await uiConfirm('确定重置二代 AI 状态？\n将清空所有二代会话、唤醒配置、未读消息和定时器；工具调用日志会保留。')))
        return;
    const r = await api('/api/socialV2/reset', 'POST', {});
    const msg = document.getElementById('v2ConfigMsg');
    const txt = r.ok ? '✅ 已重置二代状态' : '❌ ' + (r.error || '失败');
    if (msg) {
        msg.textContent = txt;
        msg.className = r.ok ? 'meta ok' : 'meta err';
    }
    if (typeof showConsoleToast === 'function')
        showConsoleToast(txt);
    refreshV2Activity();
    if (typeof refreshSessions === 'function')
        void refreshSessions();
});
document.getElementById('v2FeedbackLoad').addEventListener('click', async () => {
    const r = await api('/api/socialV2/feedback');
    document.getElementById('v2FeedbackOutput').textContent = JSON.stringify(r.entries || [], null, 2);
});
document.getElementById('v2FeedbackClear').addEventListener('click', async () => {
    if (!(await uiConfirm('确定清空全部 AI 反馈？')))
        return;
    const r = await api('/api/socialV2/feedback-clear', 'POST', {});
    const msg = document.getElementById('v2FeedbackMsg');
    msg.textContent = r.ok ? '✅ 已清空' : '❌ ' + (r.error || '失败');
    msg.className = r.ok ? 'meta ok' : 'meta err';
    if (r.ok)
        document.getElementById('v2FeedbackOutput').textContent = '（空）';
});
document.getElementById('v2ToolLogLoad').addEventListener('click', async () => {
    const msg = document.getElementById('v2ToolLogMsg');
    msg.textContent = '';
    await loadV2ToolLog();
});
document.getElementById('v2ToolLogClear').addEventListener('click', async () => {
    if (!(await uiConfirm('确定清空全部工具调用日志？')))
        return;
    const r = await api('/api/socialV2/tool-log/clear', 'POST', {});
    const msg = document.getElementById('v2ToolLogMsg');
    msg.textContent = r.ok ? '✅ 已清空' : '❌ ' + (r.error || '失败');
    msg.className = r.ok ? 'meta ok' : 'meta err';
    renderV2ToolLog([]);
});
