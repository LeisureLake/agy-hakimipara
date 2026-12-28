const proactiveGroupsApi = '/api/whitelist/proactive-groups';
const proactiveGroupWrites = new Set();
let proactiveGroupPageVersion = 0;
async function openProactiveGroups() {
    const version = ++proactiveGroupPageVersion;
    const hub = document.getElementById('v2FeatureHub');
    const page = document.getElementById('v2GroupProactivePage');
    const status = document.getElementById('v2GroupProactiveStatus');
    const list = document.getElementById('v2GroupProactiveList');
    const opPage = document.getElementById('v2OwnerProactivePage');
    const mcPage = document.getElementById('v2MusicConfigPage');
    if (!hub || !page || !status || !list)
        return;
    if (opPage) {
        stopOwnerProactiveTimers();
        opPage.hidden = true;
    }
    if (mcPage)
        mcPage.hidden = true;
    hub.hidden = true;
    page.hidden = false;
    list.replaceChildren();
    status.textContent = '正在读取群白名单…';
    document.getElementById('v2GroupProactiveBack')?.focus({ preventScroll: true });
    window.animateSubPanel?.(page);
    try {
        await Promise.allSettled([...proactiveGroupWrites]);
        const r = await api(proactiveGroupsApi);
        if (version !== proactiveGroupPageVersion)
            return;
        if (!r?.ok)
            throw new Error(r?.error || '读取失败');
        if (!Array.isArray(r.groups) || !r.groups.length) {
            status.textContent = '群白名单为空。请先到「群聊与好友」添加白名单群聊。';
            return;
        }
        status.textContent = r.masterEnabled
            ? '只在下方已开启的群里主动冒泡（即时保存生效）。'
            : '总开关已关闭。可预先选群，打开「群聊主动冒泡」总开关后生效。';
        list.innerHTML = r.groups
            .map(({ id, name, enabled }) => `<div class="v2-feat${enabled ? '' : ' is-off'}"><div class="v2-feat-main"><strong>${esc(name || '群 ' + id)}</strong>` +
            `<div class="v2-feat-desc">${esc(name ? `群号 ${id}` : id)}</div>` +
            `</div><label class="v2-switch" title="${enabled ? '点击关闭' : '点击开启'}"><input type="checkbox" role="switch" aria-checked="${enabled ? 'true' : 'false'}" data-proactive-group="${esc(id)}" aria-label="${esc((name || '群') + ' ' + id + ' 主动冒泡')}"${enabled ? ' checked' : ''}><span></span></label></div>`)
            .join('');
        window.staggerRevealCards?.(Array.from(list.children).slice(0, 24), {
            baseDelay: 0,
            stepMs: 20,
            maxDelay: 180,
        });
    }
    catch (err) {
        if (version === proactiveGroupPageVersion)
            status.textContent = '读取群白名单失败：' + (err?.message ?? err);
    }
}
function closeProactiveGroups(restoreFocus = true) {
    ++proactiveGroupPageVersion;
    const page = document.getElementById('v2GroupProactivePage');
    const hub = document.getElementById('v2FeatureHub');
    if (page)
        page.hidden = true;
    if (hub)
        hub.hidden = false;
    if (restoreFocus && hub) {
        window.animateSubPanel?.(hub);
        hub.querySelector('[data-open-proactive-groups]')?.focus({ preventScroll: true });
    }
}
async function saveProactiveGroup(input) {
    if (input.__lgSaving)
        return;
    const enabled = input.checked;
    input.__lgSaving = true;
    const swWrap = input.closest('label.v2-switch');
    swWrap?.classList.add('is-toggle-saving');
    if (swWrap)
        swWrap.title = enabled ? '点击关闭' : '点击开启';
    input.setAttribute('aria-checked', String(enabled));
    input.closest('.v2-feat')?.classList.toggle('is-off', !enabled);
    try {
        const r = await api(proactiveGroupsApi, 'POST', { groupId: input.dataset.proactiveGroup, enabled });
        if (!r?.ok)
            throw new Error(r?.error || '保存失败');
        showConsoleToast(enabled ? '✅ 已开启该群主动冒泡' : '⏸ 已关闭该群主动冒泡');
    }
    catch (err) {
        input.checked = !enabled;
        input.setAttribute('aria-checked', String(!enabled));
        if (swWrap)
            swWrap.title = !enabled ? '点击关闭' : '点击开启';
        input.closest('.v2-feat')?.classList.toggle('is-off', enabled);
        window.__lgToggleEngine?.syncInput?.(input);
        showConsoleToast('❌ 分群主动冒泡保存失败：' + (err?.message ?? err));
    }
    finally {
        input.__lgSaving = false;
        swWrap?.classList.remove('is-toggle-saving');
    }
}
document.getElementById('v2GroupProactiveBack')?.addEventListener('click', () => closeProactiveGroups());
// ── 好友私聊主动搭话 · 按人独立配置二级页 ──────────────────────────────────
const friendProactiveApi = '/api/socialV2/friend-proactive';
let friendProactivePageVersion = 0;
function formatFpTime(ts) {
    if (!ts)
        return '暂无';
    const d = new Date(Number(ts));
    if (Number.isNaN(d.getTime()))
        return '暂无';
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function renderFriendProactivePage(data) {
    const masterSw = document.getElementById('v2FpMasterSwitch');
    const badge = document.getElementById('v2FpCountBadge');
    const statusEl = document.getElementById('v2FpStatus');
    const selectEl = document.getElementById('v2FpFriendSelect');
    const listEl = document.getElementById('v2FpList');
    if (!listEl)
        return;
    const masterOn = data?.masterEnabled === true;
    const items = Array.isArray(data?.items) ? data.items : [];
    const available = Array.isArray(data?.availableFriends) ? data.availableFriends : [];
    if (masterSw) {
        masterSw.checked = masterOn;
        masterSw.setAttribute('aria-checked', String(masterOn));
        window.__lgToggleEngine?.syncInput?.(masterSw);
    }
    const srcEl = document.getElementById('v2ProactiveFriendPrivate');
    if (srcEl)
        srcEl.checked = masterOn;
    const activeCount = items.filter((it) => it?.config?.enabled === true).length;
    if (badge) {
        badge.textContent = `${activeCount}/${items.length} 位已启用`;
        badge.className = 'v2-op-badge' + (masterOn && activeCount > 0 ? ' is-mid' : '');
    }
    if (statusEl) {
        statusEl.textContent = !items.length
            ? '当前列表为空（默认仅主动私聊主人）。如需让猫猫主动找某位好友搭话，请先在上方添加该好友并设置其独立参数。'
            : masterOn
                ? '总开关已开启：以下每位好友将按各自独立参数与防骚扰上限检查主动搭话机会。'
                : '总开关当前已关闭：可先添加并调好每位好友的独立参数，打开右上角总开关后立即生效。';
    }
    if (selectEl) {
        const prevVal = selectEl.value;
        selectEl.innerHTML =
            '<option value="">从好友列表选择…</option>' +
                available.map((f) => `<option value="${esc(f.key)}">${esc(f.name)} (${esc(f.id)})</option>`).join('');
        if (prevVal && available.some((f) => f.key === prevVal))
            selectEl.value = prevVal;
    }
    if (!items.length) {
        listEl.innerHTML =
            '<div class="meta lg-inset-box" style="padding:14px;text-align:center">暂无手动添加的好友（默认仅主动私聊主人）。</div>';
        return;
    }
    listEl.innerHTML = items
        .map((item) => {
        const c = item.config || {};
        const rt = item.runtime || {};
        const minMin = Math.max(1, Math.round((Number(c.checkIntervalMinMs) || 1800000) / 60000));
        const maxMin = Math.max(minMin, Math.round((Number(c.checkIntervalMaxMs) || 5400000) / 60000));
        const idleMin = Math.max(1, Math.round((Number(c.idleThresholdMs) || 900000) / 60000));
        const prob = Number.isFinite(Number(c.probability)) ? Number(c.probability) : 0.3;
        const maxUnans = Number.isFinite(Number(c.maxUnanswered)) ? Number(c.maxUnanswered) : 2;
        const nightQuiet = c.nightQuiet !== false;
        const remark = String(c.remark || '');
        const title = item.name ? `${item.name} (${item.id})` : `QQ ${item.id}`;
        const unansText = maxUnans > 0 ? `${rt.unanswered || 0} / ${maxUnans}` : `${rt.unanswered || 0}（不限）`;
        const isPausedByUnans = maxUnans > 0 && (rt.unanswered || 0) >= maxUnans;
        const warnBadge = !item.allowed
            ? '<span class="v2-op-badge is-paused" title="该好友当前不在私聊准入范围内，无法发送私聊">未在私聊准入内</span>'
            : isPausedByUnans
                ? '<span class="v2-op-badge is-sleep">连续未回暂停中</span>'
                : '';
        const accessNotice = !item.allowed
            ? '<div class="meta" style="padding:8px 10px;border-radius:8px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.35);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">' +
                '<span>⚠️ 该好友当前不在私聊白名单 / 准入范围内，主动搭话与私聊回复均不会发出。</span>' +
                '<button type="button" class="small" data-fp-action="open_access">前往「群聊与白名单」放行 →</button>' +
                '</div>'
            : '';
        return (`<div class="lg-inset-box v2-fp-card${c.enabled ? '' : ' is-off'}" data-fp-key="${esc(item.key)}" style="padding:12px 14px;display:flex;flex-direction:column;gap:10px">` +
            `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">` +
            `<strong style="font-size:13.5px">${esc(title)}</strong>` +
            `<span class="meta">${esc(item.platform === 'wechat' ? '微信' : 'QQ')}</span>` +
            warnBadge +
            `<label class="v2-switch" style="margin-left:auto" title="${c.enabled ? '关闭该好友主动搭话' : '开启该好友主动搭话'}"><input type="checkbox" role="switch" data-fp-field="enabled"${c.enabled ? ' checked' : ''} aria-label="${esc(title)} 主动搭话开关"><span></span></label>` +
            `</div>` +
            accessNotice +
            `<div class="meta" style="display:flex;gap:14px;flex-wrap:wrap">` +
            `<span>上次对方发信：${esc(formatFpTime(rt.lastIncomingAt))}</span>` +
            `<span>连续未回：<b>${esc(unansText)}</b></span>` +
            `<span>下次检查：${esc(rt.nextCheckAt ? formatFpTime(rt.nextCheckAt) : masterOn && c.enabled ? '待排程' : '未启用')}</span>` +
            `</div>` +
            `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:8px;align-items:end">` +
            `<label class="meta" style="display:flex;flex-direction:column;gap:4px">最小间隔(分)<input type="number" min="1" max="1440" data-fp-field="minMin" value="${minMin}"></label>` +
            `<label class="meta" style="display:flex;flex-direction:column;gap:4px">最大间隔(分)<input type="number" min="1" max="1440" data-fp-field="maxMin" value="${maxMin}"></label>` +
            `<label class="meta" style="display:flex;flex-direction:column;gap:4px">安静阈值(分)<input type="number" min="1" max="1440" data-fp-field="idleMin" value="${idleMin}"></label>` +
            `<label class="meta" style="display:flex;flex-direction:column;gap:4px">触发概率(0~1)<input type="number" min="0" max="1" step="0.05" data-fp-field="probability" value="${prob}"></label>` +
            `<label class="meta" style="display:flex;flex-direction:column;gap:4px">连续未回上限(0不限)<input type="number" min="0" max="10" step="1" data-fp-field="maxUnanswered" value="${maxUnans}"></label>` +
            `<label class="apple-check-chip" style="height:34px;justify-content:center" title="23:00-08:00 跳过不打扰"><input type="checkbox" data-fp-field="nightQuiet"${nightQuiet ? ' checked' : ''}><span>夜间免打扰</span></label>` +
            `</div>` +
            `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">` +
            `<input type="text" data-fp-field="remark" maxlength="120" value="${esc(remark)}" placeholder="可选备注：对该好友的称呼或主动搭话提示（如：叫他阿明，平时聊游戏）" style="flex:1 1 220px" />` +
            `<button type="button" class="small primary" data-fp-action="save">保存参数</button>` +
            `<button type="button" class="small" data-fp-action="check_now" title="忽略随机概率立即尝试触发一次该好友的主动搭话检查">立即测试</button>` +
            `<button type="button" class="small" data-fp-action="reset_cooldown">重置未回</button>` +
            `<button type="button" class="small" data-fp-action="remove" style="color:var(--danger,#ef4444)">移出</button>` +
            `</div>` +
            `</div>`);
    })
        .join('');
}
async function fetchFriendProactivePage(version = friendProactivePageVersion) {
    const r = await api(friendProactiveApi);
    if (version !== friendProactivePageVersion)
        return null;
    if (!r?.ok)
        throw new Error(r?.error || '读取失败');
    renderFriendProactivePage(r);
    return r;
}
async function openFriendProactivePage() {
    return openOwnerProactivePage({ focusSection: 'friend' });
}
function closeFriendProactivePage(restoreFocus = true) {
    ++friendProactivePageVersion;
    return closeOwnerProactivePage(restoreFocus);
}
document.getElementById('v2FpRefreshBtn')?.addEventListener('click', async () => {
    try {
        await fetchFriendProactivePage();
        showConsoleToast('✅ 已刷新好友主动搭话列表');
    }
    catch (err) {
        showConsoleToast('❌ 刷新失败：' + (err?.message ?? err));
    }
});
document.getElementById('v2FpMasterSwitch')?.addEventListener('change', async (ev) => {
    const input = ev.target;
    if (input.__lgSaving)
        return;
    const enabled = input.checked;
    input.__lgSaving = true;
    const swWrap = input.closest('label.v2-switch');
    swWrap?.classList.add('is-toggle-saving');
    try {
        const r = await api(friendProactiveApi, 'POST', { action: 'master', enabled });
        if (!r?.ok)
            throw new Error(r?.error || '保存失败');
        renderFriendProactivePage(r);
        showConsoleToast(enabled ? '✅ 已开启好友私聊主动搭话总开关' : '⏸ 已关闭好友私聊主动搭话总开关');
    }
    catch (err) {
        input.checked = !enabled;
        window.__lgToggleEngine?.syncInput?.(input);
        showConsoleToast('❌ 保存失败：' + (err?.message ?? err));
    }
    finally {
        input.__lgSaving = false;
        swWrap?.classList.remove('is-toggle-saving');
    }
});
document.getElementById('v2FpAddBtn')?.addEventListener('click', async () => {
    const sel = document.getElementById('v2FpFriendSelect');
    const inp = document.getElementById('v2FpManualQq');
    const raw = String(inp?.value || '').trim() || String(sel?.value || '').trim();
    if (!raw) {
        showConsoleToast('请先选择好友或输入 QQ 号');
        return;
    }
    try {
        const r = await api(friendProactiveApi, 'POST', { action: 'upsert', key: raw });
        if (!r?.ok)
            throw new Error(r?.error || '添加失败');
        if (inp)
            inp.value = '';
        if (sel)
            sel.value = '';
        renderFriendProactivePage(r);
        const cleanId = raw.replace(/^(?:qq|wechat):(?:private:)?/i, '');
        const addedItem = Array.isArray(r.items)
            ? r.items.find((it) => it && (it.key === raw || it.id === cleanId))
            : null;
        if (addedItem && !addedItem.allowed) {
            showConsoleToast('⚠️ 已添加好友，但该好友不在私聊白名单/准入内，请先到「群聊与白名单」放行后才会生效');
        }
        else {
            showConsoleToast('✅ 已添加好友并创建独立配置');
        }
    }
    catch (err) {
        showConsoleToast('❌ 添加失败：' + (err?.message ?? err));
    }
});
document.getElementById('v2FpList')?.addEventListener('change', async (ev) => {
    const sw = ev.target.closest('input[data-fp-field="enabled"]');
    if (!sw)
        return;
    const card = sw.closest('.v2-fp-card');
    const key = card?.dataset?.fpKey;
    if (!card || !key)
        return;
    try {
        const r = await api(friendProactiveApi, 'POST', { action: 'upsert', key, config: collectFpCardConfig(card) });
        if (!r?.ok)
            throw new Error(r?.error || '保存失败');
        renderFriendProactivePage(r);
        showConsoleToast(sw.checked ? '✅ 已开启该好友主动搭话' : '⏸ 已关闭该好友主动搭话');
    }
    catch (err) {
        sw.checked = !sw.checked;
        showConsoleToast('❌ 保存失败：' + (err?.message ?? err));
    }
});
document.getElementById('v2FpList')?.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button[data-fp-action]');
    if (!btn)
        return;
    const card = btn.closest('.v2-fp-card');
    const key = card?.dataset?.fpKey;
    const action = btn.dataset.fpAction;
    if (action === 'open_access') {
        if (typeof setConsolePage === 'function')
            setConsolePage('sessions', { focus: true, target: 'section-sessions' });
        return;
    }
    if (!card || !key)
        return;
    btn.disabled = true;
    try {
        if (action === 'save') {
            const r = await api(friendProactiveApi, 'POST', {
                action: 'upsert',
                key,
                config: collectFpCardConfig(card),
            });
            if (!r?.ok)
                throw new Error(r?.error || '保存失败');
            renderFriendProactivePage(r);
            showConsoleToast('✅ 已保存该好友的独立参数');
        }
        else if (action === 'remove') {
            const r = await api(friendProactiveApi, 'POST', { action: 'remove', key });
            if (!r?.ok)
                throw new Error(r?.error || '移除失败');
            renderFriendProactivePage(r);
            showConsoleToast('已将该好友移出主动搭话列表');
        }
        else if (action === 'reset_cooldown') {
            const r = await api(friendProactiveApi, 'POST', { action: 'reset_cooldown', key });
            if (!r?.ok)
                throw new Error(r?.error || '重置失败');
            renderFriendProactivePage(r);
            showConsoleToast('✅ 已重置该好友的未回冷却计数');
        }
        else if (action === 'check_now') {
            const r = await api(friendProactiveApi, 'POST', { action: 'check_now', key, force: true });
            if (r?.items)
                renderFriendProactivePage(r);
            if (!r?.ok)
                throw new Error(r?.error || r?.actionResult?.error || '触发失败');
            showConsoleToast('✅ 已触发该好友的一次主动搭话检查');
        }
    }
    catch (err) {
        showConsoleToast('❌ 操作失败：' + (err?.message ?? err));
    }
    finally {
        btn.disabled = false;
    }
});
window.openFriendProactivePage = openFriendProactivePage;
window.closeFriendProactivePage = closeFriendProactivePage;
