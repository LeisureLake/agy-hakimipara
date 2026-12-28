// ── 管理员私聊主动搭话 · 独立二级调试页 ─────────────────────────────────────
const ownerProactiveStatusApi = '/api/socialV2/owner-proactive/status';
const ownerProactiveActionApi = '/api/socialV2/owner-proactive/action';
let ownerProactivePageVersion = 0;
let ownerProactiveLastStatus = null;
let ownerProactiveTickTimer = null;
let ownerProactivePollTimer = null;
let ownerProactiveFormHydrated = false;
function fillOwnerSchedule(sched) {
    try {
        const tierList = document.getElementById('v2OpTierList');
        const slotList = document.getElementById('v2OpSlotList');
        if (tierList) {
            const keys = [
                ['high', '高档'],
                ['mid', '中档'],
                ['low', '低档'],
            ];
            tierList.innerHTML = keys
                .map(([k, defLabel]) => {
                const t = sched.tiers?.[k] || {};
                const minM = Math.max(1, Math.round((Number(t.minMs) || 60000) / 60000));
                const maxM = Math.max(minM, Math.round((Number(t.maxMs) || minM * 60000) / 60000));
                return (`<div class="v2-op-tier-row" data-op-tier="${k}">` +
                    `<strong>${esc(t.label || defLabel)}</strong>` +
                    `<label class="v2-op-inline-field"><span>最小间隔(分)</span><input type="number" data-tier-field="minMin" min="1" max="720" value="${minM}"></label>` +
                    `<label class="v2-op-inline-field"><span>最大间隔(分)</span><input type="number" data-tier-field="maxMin" min="1" max="720" value="${maxM}"></label>` +
                    `</div>`);
            })
                .join('');
        }
        if (slotList) {
            const slots = Array.isArray(sched.slots) ? sched.slots : [];
            slotList.innerHTML = slots
                .map((s, idx) => {
                const opts = [
                    ['sleep', '休眠'],
                    ['low', '低档'],
                    ['mid', '中档'],
                    ['high', '高档'],
                ]
                    .map(([v, label]) => `<option value="${v}"${s.tier === v ? ' selected' : ''}>${label}</option>`)
                    .join('');
                return (`<div class="v2-op-slot-row" data-op-slot="${idx}">` +
                    `<label class="v2-op-inline-field"><span>时段 ${idx + 1} 名称</span><input type="text" data-slot-field="name" value="${esc(s.name || '')}"></label>` +
                    `<label class="v2-op-inline-field"><span>开始(时)</span><input type="number" data-slot-field="startHour" min="0" max="23" value="${Number(s.startHour) || 0}"></label>` +
                    `<label class="v2-op-inline-field"><span>结束(时)</span><input type="number" data-slot-field="endHour" min="0" max="24" value="${Number(s.endHour) || 0}"></label>` +
                    `<label class="v2-op-inline-field"><span>权重档位</span><select data-slot-field="tier">${opts}</select></label>` +
                    `</div>`);
            })
                .join('');
        }
        const allowBotEl = document.getElementById('v2OpAllowBotAdjust');
        if (allowBotEl)
            allowBotEl.checked = sched.allowBotAdjustSlots !== false;
        const setVal = (id, v) => {
            const el = document.getElementById(id);
            if (el)
                el.value = String(v);
        };
        setVal('v2OpPreferredPlatform', sched.preferredPlatform || 'last_active');
        setVal('v2OpAlarmLowRepeatMin', sched.alarms?.lowRepeatMin ?? 20);
        setVal('v2OpAlarmMidRepeatMin', sched.alarms?.midRepeatMin ?? 15);
        setVal('v2OpAlarmHighDelayMin', sched.alarms?.highDelayMin ?? 30);
        setVal('v2OpAlarmHighRepeatMin', sched.alarms?.highRepeatMin ?? 10);
        setVal('v2OpAlarmMaxNag', sched.alarms?.maxNagCount ?? 3);
        setVal('v2OpCooldownMin', Math.round((Number(sched.cooldownMs) || 0) / 60000));
        setVal('v2OpSleepAlarmHours', sched.sleepAlarmHours ?? 6);
        setVal('v2OpDaytimeUnlockHours', sched.daytimeUnlockHours ?? 2);
        setVal('v2OpDaytimeUnlockTier', sched.daytimeUnlockTier || 'low');
        setVal('v2OpMaxUnanswered', sched.maxUnanswered ?? 2);
    }
    finally {
        if (typeof window !== 'undefined')
            window.__opHydratingForm = false;
    }
}
function collectOwnerProactiveScheduleFromForm() {
    const prev = ownerProactiveLastStatus?.schedule || {};
    const tiers = { ...(prev.tiers || {}), sleep: { label: '休眠', minMs: 0, maxMs: 0 } };
    document.querySelectorAll('#v2OpTierList [data-op-tier]').forEach((row) => {
        const k = row.dataset.opTier;
        const defMin = k === 'high' ? 75 : k === 'low' ? 180 : 120;
        const minM = Math.max(1, Number(row.querySelector('[data-tier-field="minMin"]')?.value) || defMin);
        const maxM = Math.max(minM, Number(row.querySelector('[data-tier-field="maxMin"]')?.value) || minM);
        tiers[k] = {
            label: prev.tiers?.[k]?.label || (k === 'high' ? '高档' : k === 'low' ? '低档' : '中档'),
            minMs: Math.round(minM * 60000),
            maxMs: Math.round(maxM * 60000),
        };
    });
    const slots = [];
    document.querySelectorAll('#v2OpSlotList [data-op-slot]').forEach((row) => {
        slots.push({
            name: String(row.querySelector('[data-slot-field="name"]')?.value || '').trim() ||
                '自定义时段',
            startHour: Math.min(23, Math.max(0, Math.round(Number(row.querySelector('[data-slot-field="startHour"]')?.value) || 0))),
            endHour: Math.min(24, Math.max(0, Math.round(Number(row.querySelector('[data-slot-field="endHour"]')?.value) || 0))),
            tier: row.querySelector('[data-slot-field="tier"]')?.value || 'mid',
        });
    });
    return {
        preferredPlatform: document.getElementById('v2OpPreferredPlatform')?.value ||
            prev.preferredPlatform ||
            'last_active',
        allowBotAdjustSlots: document.getElementById('v2OpAllowBotAdjust')?.checked !== false,
        cooldownMs: Math.max(0, Math.round((Number(document.getElementById('v2OpCooldownMin')?.value) || 0) * 60000)),
        sleepAlarmHours: Math.max(0.5, Number(document.getElementById('v2OpSleepAlarmHours')?.value) || 6),
        daytimeUnlockHours: Math.max(0.5, Number(document.getElementById('v2OpDaytimeUnlockHours')?.value) || 2),
        daytimeUnlockTier: document.getElementById('v2OpDaytimeUnlockTier')?.value || 'low',
        maxUnanswered: Math.max(1, Math.round(Number(document.getElementById('v2OpMaxUnanswered')?.value) || 2)),
        goodnightKeywords: prev.goodnightKeywords,
        alarms: {
            lowRepeatMin: Math.max(1, Math.round(Number(document.getElementById('v2OpAlarmLowRepeatMin')?.value) || 20)),
            midRepeatMin: Math.max(1, Math.round(Number(document.getElementById('v2OpAlarmMidRepeatMin')?.value) || 15)),
            highDelayMin: Math.max(1, Math.round(Number(document.getElementById('v2OpAlarmHighDelayMin')?.value) || 30)),
            highRepeatMin: Math.max(1, Math.round(Number(document.getElementById('v2OpAlarmHighRepeatMin')?.value) || 10)),
            maxNagCount: Math.max(1, Math.round(Number(document.getElementById('v2OpAlarmMaxNag')?.value) || 3)),
        },
        tiers,
        slots,
    };
}
function stopOwnerProactiveTimers() {
    if (ownerProactiveTickTimer) {
        clearInterval(ownerProactiveTickTimer);
        ownerProactiveTickTimer = null;
    }
    if (window.HakimiPollScheduler && typeof window.HakimiPollScheduler.unregister === 'function') {
        window.HakimiPollScheduler.unregister('owner-proactive-status');
    }
    if (ownerProactivePollTimer) {
        clearInterval(ownerProactivePollTimer);
        ownerProactivePollTimer = null;
    }
}
async function fetchOwnerProactiveStatus({ hydrateForm = false, version = ownerProactivePageVersion } = {}) {
    const r = await api(ownerProactiveStatusApi);
    if (version !== ownerProactivePageVersion)
        return null;
    if (!r?.ok)
        throw new Error(r?.error || '读取状态失败');
    ownerProactiveLastStatus = r;
    renderOwnerProactiveLiveCards(r);
    if (hydrateForm || !ownerProactiveFormHydrated) {
        hydrateOwnerProactiveForm(r.schedule);
        ownerProactiveFormHydrated = true;
    }
    return r;
}
async function openOwnerProactivePage({ focusSection = 'owner' } = {}) {
    const version = ++ownerProactivePageVersion;
    const fpVersion = ++friendProactivePageVersion;
    ownerProactiveFormHydrated = false;
    const hub = document.getElementById('v2FeatureHub');
    const gpPage = document.getElementById('v2GroupProactivePage');
    const mcPage = document.getElementById('v2MusicConfigPage');
    const page = document.getElementById('v2OwnerProactivePage');
    if (!hub || !page)
        return;
    if (gpPage)
        gpPage.hidden = true;
    if (mcPage)
        mcPage.hidden = true;
    hub.hidden = true;
    page.hidden = false;
    const ownerDd = document.getElementById('v2OpOwnerDropdown');
    const friendDd = document.getElementById('v2OpFriendDropdown');
    if (focusSection === 'friend') {
        if (friendDd)
            friendDd.open = true;
        if (ownerDd)
            ownerDd.open = false;
    }
    else {
        if (ownerDd)
            ownerDd.open = true;
    }
    document.getElementById('v2OwnerProactiveBack')?.focus({ preventScroll: true });
    window.animateSubPanel?.(page);
    stopOwnerProactiveTimers();
    void fetchFriendProactivePage(fpVersion).catch((err) => {
        const statusEl = document.getElementById('v2FpStatus');
        if (fpVersion === friendProactivePageVersion && statusEl) {
            statusEl.textContent = '读取失败：' + (err?.message ?? err);
        }
    });
    try {
        await fetchOwnerProactiveStatus({ hydrateForm: true, version });
    }
    catch (err) {
        const hint = document.getElementById('v2OpStatusHint');
        if (hint)
            hint.textContent = '读取状态失败：' + (err?.message ?? err);
    }
    if (version !== ownerProactivePageVersion)
        return;
    let __catOwnerProactivePollBusy = false;
    const isOwnerProactiveVisible = () => canPollOwnerProactive(page);
    ownerProactiveTickTimer = setInterval(() => {
        if (ownerProactiveLastStatus && isOwnerProactiveVisible())
            renderOwnerProactiveLiveCards(ownerProactiveLastStatus);
    }, 1000);
    const runOwnerProactivePollTick = () => {
        if (!isOwnerProactiveVisible() || __catOwnerProactivePollBusy)
            return;
        __catOwnerProactivePollBusy = true;
        return Promise.resolve(fetchOwnerProactiveStatus({ hydrateForm: false, version }))
            .catch(error => { if (error?.name !== 'AbortError')
            globalThis.noteFallback?.('v5-owner-status:poll:proactiveStatus'); })
            .finally(() => {
            __catOwnerProactivePollBusy = false;
        });
    };
    if (window.HakimiPollScheduler && typeof window.HakimiPollScheduler.register === 'function') {
        window.HakimiPollScheduler.register('owner-proactive-status', runOwnerProactivePollTick, {
            intervalMs: 5000,
            pages: ['social-v2', 'v2'],
            immediate: false,
        });
    }
    else {
        ownerProactivePollTimer = setInterval(runOwnerProactivePollTick, 5000);
    }
}
function closeOwnerProactivePage(restoreFocus = true) {
    ++ownerProactivePageVersion;
    stopOwnerProactiveTimers();
    const page = document.getElementById('v2OwnerProactivePage');
    const hub = document.getElementById('v2FeatureHub');
    if (page)
        page.hidden = true;
    if (hub)
        hub.hidden = false;
    if (restoreFocus && hub) {
        renderV2FeatureHub();
        window.animateSubPanel?.(hub);
        hub.querySelector('[data-open-proactive-owner]')?.focus({ preventScroll: true });
    }
}
