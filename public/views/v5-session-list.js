/**
 * 用已拉取的好友列表填充管理员下拉框，并与手填输入框保持同步。
 */
function renderOwnerPicker() {
    const wrap = document.getElementById('obOwnerPickerWrap');
    const sel = document.getElementById('obOwnerPicker');
    if (!wrap || !sel)
        return;
    const friends = typeof obLoadedFriendsMeta !== 'undefined' && obLoadedFriendsMeta instanceof Map
        ? [...obLoadedFriendsMeta.values()].filter((f) => f && f.platform !== 'wechat')
        : [];
    if (!friends.length) {
        wrap.hidden = true;
        return;
    }
    const cur = String(document.getElementById('obOwnerQQ')?.value || '').trim();
    const nameOf = (f) => String(f.remark || f.nickname || '').trim();
    friends.sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'zh-CN'));
    const opts = ['<option value="">从好友中选择管理员…</option>'];
    let found = false;
    for (const f of friends) {
        const uid = String(f.user_id || '').trim();
        if (!uid)
            continue;
        if (uid === cur)
            found = true;
        const label = f.remark && f.nickname && f.remark !== f.nickname ? `${f.remark}（${f.nickname}）` : nameOf(f) || '好友';
        opts.push(`<option value="${esc(uid)}">${esc(label)} · ${esc(uid)}</option>`);
    }
    if (cur && !found)
        opts.splice(1, 0, `<option value="${esc(cur)}">当前：${esc(cur)}（不在好友列表）</option>`);
    const sig = opts.join('');
    if (sel.dataset.sig !== sig) {
        sel.innerHTML = sig;
        sel.dataset.sig = sig;
    }
    if (sel.value !== cur)
        sel.value = cur;
    wrap.hidden = false;
}
function applyOwnerFromPicker(uid) {
    if (!/^\d+$/.test(uid))
        return;
    const ownerEl = document.getElementById('obOwnerQQ');
    if (ownerEl)
        ownerEl.value = uid;
    const pSet = readDraftIdSetSafe('obAllowPrivate');
    pSet.add(uid);
    writeDraftIdSetSafe('obAllowPrivate', pSet);
    if (typeof syncWlSaveBar === 'function')
        syncWlSaveBar();
    if (typeof evaluateObQuotaRisk === 'function')
        evaluateObQuotaRisk();
    renderUnifiedSessionsTable();
    syncDrawerWhitelistButton();
    showConsoleToast(`已将 ${uid} 设为管理员并加入私聊白名单，请点击底部「保存白名单」生效`);
}
document.getElementById('obOwnerPicker')?.addEventListener('change', function () {
    if (this.value)
        applyOwnerFromPicker(this.value);
});
function writeDraftIdSetSafe(inputId, idSet) {
    if (typeof writeCsvIdSet === 'function') {
        writeCsvIdSet(inputId, idSet);
        return;
    }
    const el = document.getElementById(inputId);
    if (el)
        el.value = [...idSet].join(', ');
}
function draftSetHasSessionTarget(set, platform, kind, rawId) {
    if (!(set instanceof Set) || !rawId)
        return false;
    const normPlat = platform === 'wechat' ? 'wechat' : 'qq';
    for (const raw of set) {
        const tok = parseWhitelistDraftToken(raw, kind);
        if (!tok || tok.rawId !== rawId)
            continue;
        if (tok.explicitKind && tok.explicitKind !== kind)
            continue;
        if (tok.platform === 'any' || tok.platform === normPlat)
            return true;
    }
    return false;
}
function toggleKeyInWhitelistDraft(key, nextChecked) {
    const parsed = parseUnifiedSessionKey(key);
    if (!parsed || parsed.isBili || (parsed.kind !== 'group' && parsed.kind !== 'private'))
        return;
    if (parsed.platform !== 'qq' && parsed.platform !== 'wechat')
        return;
    const rawId = parsed.rawId;
    if (!/^\d+$/.test(rawId))
        return;
    const isBl = isBlacklistAccessModeUi(parsed.kind);
    const inputId = isBl
        ? parsed.kind === 'group'
            ? 'obDenyGroups'
            : 'obDenyPrivate'
        : parsed.kind === 'group'
            ? 'obAllowGroups'
            : 'obAllowPrivate';
    const set = readDraftIdSetSafe(inputId);
    const inSet = draftSetHasSessionTarget(set, parsed.platform, parsed.kind, rawId);
    const currentlyAllowed = isBl ? !inSet : inSet;
    const enable = typeof nextChecked === 'boolean' ? nextChecked : !currentlyAllowed;
    const shouldAddToSet = isBl ? !enable : enable;
    if (shouldAddToSet) {
        if (parsed.platform === 'wechat') {
            set.add(`wechat:${parsed.kind}:${rawId}`);
        }
        else if (hasPeerPlatformEntity('qq', parsed.kind, rawId)) {
            set.add(`qq:${parsed.kind}:${rawId}`);
        }
        else {
            set.add(rawId);
        }
    }
    else {
        let removedBare = false;
        for (const entry of [...set]) {
            const tok = parseWhitelistDraftToken(entry, parsed.kind);
            if (!tok || tok.rawId !== rawId)
                continue;
            if (tok.explicitKind && tok.explicitKind !== parsed.kind)
                continue;
            if (tok.platform === parsed.platform) {
                set.delete(entry);
            }
            else if (tok.platform === 'any') {
                set.delete(entry);
                removedBare = true;
            }
        }
        if (removedBare && hasPeerPlatformEntity(parsed.platform, parsed.kind, rawId)) {
            const peer = parsed.platform === 'wechat' ? 'qq' : 'wechat';
            set.add(`${peer}:${parsed.kind}:${rawId}`);
        }
    }
    writeDraftIdSetSafe(inputId, set);
    if (typeof syncWlSaveBar === 'function')
        syncWlSaveBar();
    if (typeof evaluateObQuotaRisk === 'function')
        evaluateObQuotaRisk();
    if (!patchUnifiedSessionRowToggleInPlace(key, enable)) {
        renderUnifiedSessionsTable();
    }
    syncDrawerWhitelistButton();
}
function maybeSwitchSessionsFilterForEmptySetup() {
    if (sessFilterUserTouched)
        return;
    const gSet = readDraftIdSetSafe('obAllowGroups');
    const pSet = readDraftIdSetSafe('obAllowPrivate');
    const hasAnyEnabled = gSet.size > 0 || pSet.size > 0 || sessionListCache.length > 0;
    const hasContacts = (obLoadedGroupsMeta && obLoadedGroupsMeta.size > 0) ||
        (typeof obLoadedFriendsMeta !== 'undefined' && obLoadedFriendsMeta.size > 0);
    if (!hasAnyEnabled && hasContacts) {
        sessUiFilter = 'all';
    }
}
/**
 * 合并活跃会话、草稿白名单与机器人拉取的群/好友元数据为统一列表项。
 */
function buildUnifiedTargetRows() {
    const draftGroups = readDraftIdSetSafe('obAllowGroups');
    const draftPrivate = readDraftIdSetSafe('obAllowPrivate');
    const draftDenyGroups = readDraftIdSetSafe('obDenyGroups');
    const draftDenyPrivate = readDraftIdSetSafe('obDenyPrivate');
    const draftOwner = String(document.getElementById('obOwnerQQ')?.value || '').trim();
    const draftAdmins = readDraftIdSetSafe('obAdminQQs');
    const isGroupBlMode = isBlacklistAccessModeUi('group');
    const isPrivateBlMode = isBlacklistAccessModeUi('private');
    const map = collectSessionTargets(draftGroups, draftPrivate, draftDenyGroups, draftDenyPrivate, draftAdmins);
    const rows = [];
    for (const row of map.values()) {
        const s = row.session;
        const g = row.groupMeta;
        const f = row.friendMeta;
        const isQqPrivate = row.kind === 'private' && row.platform !== 'wechat';
        const isPrimaryOwner = (isQqPrivate && Boolean(draftOwner) && row.rawId === draftOwner) ||
            Boolean(s?.owner);
        const isSecondaryAdmin = isQqPrivate && !isPrimaryOwner && draftAdmins.has(row.rawId);
        const isOwner = isPrimaryOwner;
        const isDenied = !row.isBili &&
            draftSetHasSessionTarget(row.kind === 'group' ? draftDenyGroups : draftDenyPrivate, row.platform, row.kind, row.rawId);
        const whitelisted = row.isBili
            ? true
            : isDenied
                ? false
                : isPrimaryOwner || isSecondaryAdmin
                    ? true
                    : (row.kind === 'group' ? isGroupBlMode : isPrivateBlMode)
                        ? true
                        : draftSetHasSessionTarget(row.kind === 'group' ? draftGroups : draftPrivate, row.platform, row.kind, row.rawId);
        const inEnabledBucket = whitelisted || Boolean(s);
        let displayName = String(s?.displayName || '').trim();
        if (!displayName && row.kind === 'group' && g?.group_name)
            displayName = String(g.group_name).trim();
        if (!displayName && row.kind === 'private' && f)
            displayName = String(f.remark || f.nickname || '').trim();
        if (!displayName && typeof getLiveSessionDisplayName === 'function') {
            displayName = String(getLiveSessionDisplayName(row.key) ||
                (!row.isBili ? getLiveSessionDisplayName(`${row.kind}:${row.rawId}`) : '') ||
                '').trim();
        }
        const nickname = String(s?.nickname || f?.nickname || '').trim();
        const remark = String(s?.remark || f?.remark || '').trim();
        const memberCount = Number(g?.member_count) || 0;
        const v2State = sessionWakeMapCache.get(row.key) ||
            (!row.isBili ? sessionWakeMapCache.get(`${row.kind}:${row.rawId}`) : null);
        const lastSpokeAt = Number(v2State?.lastAiReplyAt) || Number(s?.context?.lastTurnEndedAt) || 0;
        rows.push({
            ...row,
            whitelisted,
            inEnabledBucket,
            isOwner,
            isSecondaryAdmin,
            displayName,
            nickname,
            remark,
            memberCount,
            v2State,
            lastSpokeAt,
        });
    }
    rows.sort((a, b) => {
        if (a.inEnabledBucket !== b.inEnabledBucket)
            return a.inEnabledBucket ? -1 : 1;
        if (a.whitelisted !== b.whitelisted)
            return a.whitelisted ? -1 : 1;
        if (a.isOwner !== b.isOwner)
            return a.isOwner ? -1 : 1;
        if (Boolean(a.session) !== Boolean(b.session))
            return a.session ? -1 : 1;
        if (a.lastSpokeAt !== b.lastSpokeAt)
            return b.lastSpokeAt - a.lastSpokeAt;
        if (a.kind !== b.kind) {
            const order = { group: 0, private: 1, bili: 2 };
            return (order[a.kind] ?? 9) - (order[b.kind] ?? 9);
        }
        if (a.memberCount !== b.memberCount)
            return b.memberCount - a.memberCount;
        return (a.displayName || a.rawId).localeCompare(b.displayName || b.rawId, 'zh-CN');
    });
    return rows;
}
function updateContextGuardSummary(cg) {
    const el = document.getElementById('cgSummaryText');
    if (!el || !cg || typeof cg !== 'object')
        return;
    if (cg.enabled === false) {
        el.textContent = '已关闭（持久会话将持续累积历史上下文）';
        return;
    }
    const idleMin = Number(cg.idleResetMinutes ?? 30);
    const idleText = idleMin > 0 ? ` · 空闲 ${idleMin} 分钟换新` : '';
    const priv = cg.privateOverride;
    const privText = priv && priv.enabled
        ? ` · 私聊独立 ${fmtCtxTokens(priv.maxContextTokens || 120000)}/${Number(priv.maxTurnsPerConv) || 35}轮`
        : '';
    el.textContent = `上限 ${fmtCtxTokens(cg.maxContextTokens || 80000)} · ${Number(cg.maxTurnsPerConv) || 25} 轮${idleText} · 接力 ${Number(cg.carryoverMessages ?? 14)} 条${privText}`;
}
/**
 * 同步上下文瘦身护栏各液态玻璃滑动条的读数标签与进度位置。
 */
function bindContextGuardEditableValues() {
    const pairs = [
        ['cgMaxTokens', 'cgMaxTokensVal', true],
        ['cgMaxTurns', 'cgMaxTurnsVal', false],
        ['cgIdleMinutes', 'cgIdleMinutesVal', false],
        ['cgCarryover', 'cgCarryoverVal', false],
        ['cgPrivMaxTokens', 'cgPrivMaxTokensVal', true],
        ['cgPrivMaxTurns', 'cgPrivMaxTurnsVal', false],
        ['cgPrivCarryover', 'cgPrivCarryoverVal', false],
    ];
    const parseInputNum = (raw, allowK) => {
        const s = String(raw || '').trim();
        if (!s)
            return NaN;
        if (allowK && /k$/i.test(s)) {
            const base = Number(s.slice(0, -1).trim());
            return Number.isFinite(base) ? base * 1000 : NaN;
        }
        return Number(s);
    };
    for (const [sliderId, labelId, allowK] of pairs) {
        const label = document.getElementById(labelId);
        if (!label || label.dataset.cgEditableBound === '1')
            continue;
        label.dataset.cgEditableBound = '1';
        const openEditor = () => {
            const slider = document.getElementById(sliderId);
            if (!slider || label.hidden)
                return;
            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'cg-inline-num-input';
            input.setAttribute('inputmode', allowK ? 'decimal' : 'numeric');
            input.setAttribute('aria-label', `${sliderId} 数值输入`);
            input.value = String(slider.value || '');
            label.hidden = true;
            label.parentNode?.insertBefore(input, label.nextSibling);
            input.focus();
            input.select();
            let done = false;
            const finish = (commit) => {
                if (done)
                    return;
                done = true;
                if (commit) {
                    const parsed = parseInputNum(input.value, allowK);
                    if (Number.isFinite(parsed)) {
                        const prevVal = String(slider.value || '');
                        const minV = slider.min !== '' ? Number(slider.min) : -Infinity;
                        const maxV = slider.max !== '' ? Number(slider.max) : Infinity;
                        const clamped = Math.round(Math.min(maxV, Math.max(minV, parsed)));
                        slider.value = String(clamped);
                        syncContextGuardSlidersUi();
                        if (String(clamped) !== prevVal) {
                            slider.dispatchEvent(new Event('change', { bubbles: true }));
                        }
                    }
                }
                input.remove();
                label.hidden = false;
            };
            input.addEventListener('blur', () => finish(true));
            input.addEventListener('keydown', (ev) => {
                if (ev.key === 'Enter') {
                    ev.preventDefault();
                    finish(true);
                }
                else if (ev.key === 'Escape') {
                    ev.preventDefault();
                    finish(false);
                }
            });
        };
        label.addEventListener('click', openEditor);
        label.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                openEditor();
            }
        });
    }
}
syncContextGuardSlidersUi();
bindContextGuardEditableValues();
function syncSessFilterTabsUi(counts, kindCounts) {
    const kindWrap = document.getElementById('sessKindTabs');
    if (kindWrap && kindCounts) {
        const kindLabels = {
            group: `群聊 ${kindCounts.group}`,
            private: `好友 ${kindCounts.private}`,
        };
        kindWrap.querySelectorAll('[data-sess-kind]').forEach((btn) => {
            const k = btn.dataset.sessKind;
            const active = k === sessUiKind;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-selected', String(active));
            if (kindLabels[k])
                btn.textContent = kindLabels[k];
        });
    }
    const searchEl = document.getElementById('sessSearchInput');
    if (searchEl)
        searchEl.placeholder = sessUiKind === 'group' ? '搜索群名或群号…' : '搜索好友备注、昵称或 QQ 号…';
    const wrap = document.getElementById('sessFilterTabs');
    if (!wrap)
        return;
    const labels = {
        enabled: `已启用 ${counts.enabled}`,
        disabled: `未启用 ${counts.disabled}`,
        all: `全部 ${counts.all}`,
    };
    wrap.querySelectorAll('[data-sess-filter]').forEach((btn) => {
        const key = btn.dataset.sessFilter;
        const active = key === sessUiFilter;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
        if (labels[key])
            btn.textContent = labels[key];
    });
    syncSessTabIndicators();
}
function renderUnifiedSessionsTable() {
    renderUnifiedSessionsTableCore();
    if (sessAnimateNextRender) {
        sessAnimateNextRender = false;
        const box = document.getElementById('sessionList');
        if (box)
            animateSessListEnter(box);
    }
}
let sessAnimateNextRender = false;
var sessTransitionDir = 1;
/**
 * 切换分类/筛选后按水滴滑块移动方向执行空间同向凝结滑入，避免整表瞬间替换的生硬感。
 */
function animateSessListEnter(box) {
    const dir = sessTransitionDir < 0 ? -1 : 1;
    box.classList.remove('is-lg-tab-enter');
    void box.offsetWidth;
    box.style.setProperty('--lg-tab-shift', `${dir * 13}px`);
    box.style.setProperty('--lg-tab-dir', String(dir));
    box.classList.add('is-lg-tab-enter');
    box.addEventListener('animationend', () => {
        box.classList.remove('is-lg-tab-enter');
        box.style.removeProperty('--lg-tab-shift');
        box.style.removeProperty('--lg-tab-dir');
    }, { once: true });
}
/**
 * 复用液态玻璃分段滑块组件（mountLiquidSegmented），为「群聊 / 好友」与「已启用 / 未启用 / 全部」
 * 提供弹簧水滴透镜与拖拽切换体验。
 */
function ensureSessLiquidTabs() {
    if (typeof mountLiquidSegmented !== 'function')
        return;
    const kindBar = document.getElementById('sessKindTabs');
    if (kindBar && !kindBar.__lgSeg) {
        mountLiquidSegmented(kindBar, {
            itemSelector: '[data-sess-kind]',
            activeClass: 'is-active',
            onPick: (btn) => {
                const nextKind = btn.dataset.sessKind === 'private' ? 'private' : 'group';
                if (typeof window.resolveTabDirection === 'function') {
                    sessTransitionDir = window.resolveTabDirection(['group', 'private'], sessUiKind, nextKind).dir;
                }
                sessUiKind = nextKind;
                sessKindUserTouched = true;
                sessAnimateNextRender = true;
                renderUnifiedSessionsTable();
            },
        });
    }
    const filterBar = document.getElementById('sessFilterTabs');
    if (filterBar && !filterBar.__lgSeg) {
        mountLiquidSegmented(filterBar, {
            itemSelector: '[data-sess-filter]',
            activeClass: 'is-active',
            onPick: (btn) => {
                const nextFilter = btn.dataset.sessFilter || 'enabled';
                if (typeof window.resolveTabDirection === 'function') {
                    sessTransitionDir = window.resolveTabDirection(['enabled', 'disabled', 'all'], sessUiFilter, nextFilter).dir;
                }
                sessUiFilter = nextFilter;
                sessFilterUserTouched = true;
                sessAnimateNextRender = true;
            },
        });
    }
}
window.ensureSessLiquidTabs = ensureSessLiquidTabs;
function syncSessTabIndicators({ immediate = false } = {}) {
    ensureSessLiquidTabs();
    ['sessKindTabs', 'sessFilterTabs'].forEach((id) => {
        const bar = document.getElementById(id);
        if (bar?.__lgSeg)
            bar.__lgSeg.sync({ immediate });
    });
}
window.addEventListener('resize', () => syncSessTabIndicators({ immediate: true }));
function bindSessionClicks(box) {
    box.addEventListener('click', async (ev) => {
        const nav = ev.target?.closest?.('[data-session-page]');
        if (nav && box.sessionPage) {
            box.sessionPage.index = Number(nav.dataset.sessionPage);
            renderUnifiedSessionsTable();
            box.scrollTop = 0;
            box.scrollIntoView?.({ block: 'nearest' });
            return;
        }
        const showAllBtn = ev.target?.closest?.('#sessEmptyShowAllBtn');
        if (showAllBtn) {
            sessUiFilter = 'all';
            sessFilterUserTouched = true;
            sessAnimateNextRender = true;
            renderUnifiedSessionsTable();
            return;
        }
        const ownerBtn = ev.target?.closest?.('[data-set-owner]');
        if (ownerBtn) {
            const uid = ownerBtn.dataset.setOwner;
            if (!uid)
                return;
            const ownerEl = document.getElementById('obOwnerQQ');
            if (ownerEl)
                ownerEl.value = uid;
            const pSet = readDraftIdSetSafe('obAllowPrivate');
            pSet.add(uid);
            writeDraftIdSetSafe('obAllowPrivate', pSet);
            if (typeof syncWlSaveBar === 'function')
                syncWlSaveBar();
            if (typeof evaluateObQuotaRisk === 'function')
                evaluateObQuotaRisk();
            renderUnifiedSessionsTable();
            syncDrawerWhitelistButton();
            showConsoleToast(`已将 ${uid} 设为管理员并加入私聊白名单，请点击底部「保存白名单」生效`);
            return;
        }
        const detailBtn = ev.target?.closest?.('[data-detail-key]');
        if (detailBtn) {
            const k = detailBtn.dataset.detailKey;
            if (k)
                void openSessionDetailDrawer(k);
            return;
        }
        const compactBtn = ev.target?.closest?.('[data-compact-key]');
        if (compactBtn) {
            const key = compactBtn.dataset.compactKey;
            const label = compactBtn.dataset.compactLabel || key;
            compactBtn.disabled = true;
            try {
                const r = await api('/api/context-guard/compact', 'POST', { key });
                if (r.ok) {
                    const item = (r.compacted || [])[0];
                    showConsoleToast(item
                        ? `🧹 ${label} 已无损瘦身（释放 ${fmtCtxTokens(item.prevTokens)} 上下文，记忆已保留）`
                        : `✨ ${label} 当前已是干净新会话，无需瘦身`);
                    await refreshSessions();
                    if (activeSessionDrawerKey === key)
                        void loadSessionDrawerData(key);
                }
                else {
                    uiAlert('❌ ' + (r.error || '瘦身失败'));
                }
            }
            finally {
                compactBtn.disabled = false;
            }
            return;
        }
        if (ev.target?.closest?.('button, label.v2-switch, input'))
            return;
        const tr = ev.target?.closest?.('tr.sess-row');
        if (tr?.dataset.sessionKey)
            void openSessionDetailDrawer(tr.dataset.sessionKey);
    });
}
async function refreshSessions() {
    try {
        const [sessRes, wakeRes, roleRes, cfgRes] = await Promise.allSettled([
            api('/api/sessions'),
            api('/api/socialV2/states'),
            api('/api/roles'),
            api('/api/socialV2/config'),
        ]);
        if (roleRes.status === 'fulfilled' && roleRes.value) {
            allRoleNamesCache = Array.isArray(roleRes.value.roles) ? roleRes.value.roles : [];
            globalRoleNameCache = String(roleRes.value.current || '');
            sessionRoleOverridesCache =
                roleRes.value.overrides && typeof roleRes.value.overrides === 'object' ? roleRes.value.overrides : {};
        }
        if (cfgRes.status === 'fulfilled' && cfgRes.value?.config?.wake) {
            const w = cfgRes.value.config.wake;
            sessionWakeOverridesCache =
                w.sessionWakeOverrides && typeof w.sessionWakeOverrides === 'object' ? w.sessionWakeOverrides : {};
        }
        if (sessRes.status !== 'fulfilled' || !sessRes.value)
            return;
        const s = sessRes.value;
        if (wakeRes.status === 'fulfilled' && Array.isArray(wakeRes.value?.conversations)) {
            const nextMap = new Map();
            for (const c of wakeRes.value.conversations) {
                if (c?.key)
                    nextMap.set(c.key, c);
            }
            sessionWakeMapCache = nextMap;
        }
        if (typeof applyLiveSessionNames === 'function' && Array.isArray(s?.sessions)) {
            const namePatch = {};
            for (const x of s.sessions) {
                if (x?.key && x?.displayName)
                    namePatch[x.key] = x.displayName;
            }
            applyLiveSessionNames(namePatch);
        }
        sessionListCache = Array.isArray(s.sessions) ? s.sessions : [];
        const cg = s.contextGuard || { maxContextTokens: 80000, maxTurnsPerConv: 25 };
        lastContextGuardCache = cg;
        if (!cgFormInitialized && s.contextGuard)
            fillContextGuardForm(s.contextGuard);
        else
            updateContextGuardSummary(cg);
        const metricEl = document.getElementById('metricSessions');
        if (metricEl)
            metricEl.textContent = String(sessionListCache.length);
        maybeSwitchSessionsFilterForEmptySetup();
        renderUnifiedSessionsTable();
        if (activeSessionDrawerKey)
            renderDrawerContextInfo(activeSessionDrawerKey);
        if (typeof syncReminderKeyPicker === 'function')
            syncReminderKeyPicker();
        if (typeof refreshReminders === 'function')
            void refreshReminders();
    }
    catch {
        globalThis.noteFallback?.('sessions:write:refreshSessions.updateContextGuardSummary');
    }
}
document.getElementById('sessionsRefreshBtn')?.addEventListener('click', () => {
    void refreshSessions();
    if (typeof fetchContactsQuietly === 'function')
        void fetchContactsQuietly({ manual: false });
});
document.getElementById('sessionsCompactAllBtn')?.addEventListener('click', () => {
    document.getElementById('cgCompactAllBtn')?.click();
});
document.getElementById('sessKindTabs')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-sess-kind]');
    if (!btn)
        return;
    sessUiKind = btn.dataset.sessKind === 'private' ? 'private' : 'group';
    sessKindUserTouched = true;
    sessAnimateNextRender = true;
    renderUnifiedSessionsTable();
});
document.getElementById('sessFilterTabs')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-sess-filter]');
    if (!btn)
        return;
    sessUiFilter = btn.dataset.sessFilter || 'enabled';
    sessFilterUserTouched = true;
    sessAnimateNextRender = true;
    renderUnifiedSessionsTable();
});
document.getElementById('sessSearchInput')?.addEventListener('input', function () {
    sessSearchQuery = this.value || '';
    renderUnifiedSessionsTable();
});
