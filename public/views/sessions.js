function fmtCtxTokens(n) {
    const v = Number(n) || 0;
    if (v <= 0)
        return '0 (新会话)';
    if (v >= 1000)
        return (v / 1000).toFixed(1) + 'k';
    return String(v);
}
function getSessionContextMeter(session, fallbackGuard) {
    const guard = session.effectiveContextGuard || fallbackGuard;
    const enabled = guard.enabled !== false;
    const tok = Number(session.context?.lastPromptTokens) || 0;
    const maxTok = Number(guard.maxContextTokens) || 80000;
    const maxTurns = Number(guard.maxTurnsPerConv) || 25;
    const pct = enabled ? Math.min(100, Math.round((tok / maxTok) * 100)) : 0;
    const overTok = enabled && tok >= maxTok;
    const warnTok = enabled && !overTok && tok >= maxTok * 0.75;
    return { enabled, tok, maxTok, maxTurns, pct, overTok, warnTok };
}
let sessionListCache = [];
let sessionWakeMapCache = new Map();
let sessionRoleOverridesCache = {};
let sessionWakeOverridesCache = {};
let allRoleNamesCache = [];
let globalRoleNameCache = '';
let globalPromptHintsCache = { participationHintEnabled: true, proactiveHintEnabled: true };
let sessionHintOverridesCache = {};
let lastContextGuardCache = {
    maxContextTokens: 80000,
    maxTurnsPerConv: 25,
    idleResetMinutes: 30,
    carryoverMessages: 14,
    enabled: true,
};
let activeSessionDrawerKey = '';
let sessUiFilter = 'enabled';
let sessFilterUserTouched = false;
let sessSearchQuery = '';
let sessUiKind = 'group';
let sessKindUserTouched = false;
window.openSessionsForWechatWhitelist = function openSessionsForWechatWhitelist() {
    sessUiFilter = 'all';
    sessFilterUserTouched = true;
    document.querySelectorAll('#sessFilterTabs button[data-sess-filter]').forEach((b) => {
        const on = b.dataset.sessFilter === 'all';
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', String(on));
    });
    document.getElementById('sessFilterTabs')?.__lgSeg?.sync?.();
    if (typeof fetchContactsQuietly === 'function')
        void fetchContactsQuietly({ manual: false });
    if (typeof renderUnifiedSessionsTable === 'function')
        renderUnifiedSessionsTable();
};
function rowMatchesKind(row, kind) {
    return kind === 'group' ? row.kind === 'group' : row.kind !== 'group';
}
function parseWhitelistDraftToken(rawToken, defaultKind) {
    const s = String(rawToken || '').trim();
    if (!s)
        return null;
    if (/^\d+$/.test(s)) {
        return { platform: 'any', kind: defaultKind || '', rawId: s, token: s };
    }
    const m = /^(qq|wechat):(?:(group|private):)?(\d+)$/i.exec(s);
    if (!m)
        return null;
    const platform = m[1].toLowerCase();
    const explicitKind = m[2] ? m[2].toLowerCase() : '';
    const rawId = m[3];
    const token = explicitKind ? `${platform}:${explicitKind}:${rawId}` : `${platform}:${rawId}`;
    return { platform, kind: explicitKind || defaultKind || '', explicitKind, rawId, token };
}
function readDraftIdSetSafe(inputId) {
    if (typeof parseCsvIdSet === 'function')
        return parseCsvIdSet(inputId);
    const el = document.getElementById(inputId);
    const out = new Set();
    for (const part of String(el?.value || '').split(/[,，\s]+/)) {
        const p = parseWhitelistDraftToken(part);
        if (p)
            out.add(p.token);
    }
    return out;
}
function parseUnifiedSessionKey(rawKey) {
    const k = String(rawKey || '').trim();
    if (!k)
        return null;
    if (k.startsWith('bili-')) {
        return { isBili: true, platform: 'bili', kind: 'bili', rawId: k, key: k, mapKey: k, hasPlatformPrefix: true };
    }
    const mPlat = /^(qq|wechat):(group|private):(\S+)$/i.exec(k);
    if (mPlat) {
        const platform = mPlat[1].toLowerCase();
        const kind = mPlat[2].toLowerCase();
        const rawId = mPlat[3];
        const normKey = `${platform}:${kind}:${rawId}`;
        return { isBili: false, platform, kind, rawId, key: normKey, mapKey: normKey, hasPlatformPrefix: true };
    }
    const mBare = /^(group|private):(\S+)$/i.exec(k);
    if (mBare) {
        const kind = mBare[1].toLowerCase();
        const rawId = mBare[2];
        const normKey = `${kind}:${rawId}`;
        return {
            isBili: false,
            platform: 'qq',
            kind,
            rawId,
            key: normKey,
            mapKey: `qq:${kind}:${rawId}`,
            hasPlatformPrefix: false,
        };
    }
    return { isBili: false, platform: 'qq', kind: 'group', rawId: k, key: k, mapKey: k, hasPlatformPrefix: false };
}
function hasPeerPlatformEntity(platform, kind, rawId) {
    const peer = platform === 'wechat' ? 'qq' : 'wechat';
    const peerMapKey = `${peer}:${kind}:${rawId}`;
    for (const s of sessionListCache) {
        if (parseUnifiedSessionKey(s?.key)?.mapKey === peerMapKey)
            return true;
    }
    if (kind === 'group' && typeof obLoadedGroupsMeta !== 'undefined' && obLoadedGroupsMeta instanceof Map) {
        if (obLoadedGroupsMeta.has(`${peer}:${rawId}`) || obLoadedGroupsMeta.has(`${peer}:group:${rawId}`))
            return true;
        if (peer === 'qq' && obLoadedGroupsMeta.has(rawId))
            return true;
    }
    if (kind === 'private' && typeof obLoadedFriendsMeta !== 'undefined' && obLoadedFriendsMeta instanceof Map) {
        if (obLoadedFriendsMeta.has(`${peer}:${rawId}`) || obLoadedFriendsMeta.has(`${peer}:private:${rawId}`))
            return true;
        if (peer === 'qq' && obLoadedFriendsMeta.has(rawId))
            return true;
    }
    return false;
}
function getEffectiveAccessModeUi(kind = '') {
    if (kind === 'group') {
        const el = document.getElementById('obGroupAccessMode') ||
            document.getElementById('obAccessMode');
        return el?.value === 'blacklist' ? 'blacklist' : 'whitelist';
    }
    if (kind === 'private') {
        const el = document.getElementById('obPrivateAccessMode') ||
            document.getElementById('obAccessMode');
        return el?.value === 'blacklist' ? 'blacklist' : 'whitelist';
    }
    const gMode = getEffectiveAccessModeUi('group');
    const pMode = getEffectiveAccessModeUi('private');
    if (sessUiKind === 'group')
        return gMode;
    if (sessUiKind === 'private')
        return pMode;
    return gMode === 'blacklist' && pMode === 'blacklist' ? 'blacklist' : 'whitelist';
}
function isBlacklistAccessModeUi(kind = '') {
    return getEffectiveAccessModeUi(kind) === 'blacklist';
}
function patchUnifiedSessionRowToggleInPlace(key, enable) {
    if (sessUiFilter !== 'all')
        return false;
    const box = document.getElementById('sessionList');
    if (!box)
        return false;
    const rows = Array.from(box.querySelectorAll('tr.sess-row[data-session-key]'));
    const tr = rows.find((el) => el.dataset.sessionKey === key);
    if (!tr)
        return false;
    const everyRow = buildUnifiedTargetRows();
    const target = everyRow.find((r) => r.key === key);
    if (!target || target.session)
        return false;
    const kindCounts = {
        group: everyRow.filter((r) => rowMatchesKind(r, 'group')).length,
        private: everyRow.filter((r) => rowMatchesKind(r, 'private')).length,
    };
    const allRows = everyRow.filter((r) => rowMatchesKind(r, sessUiKind));
    const enabledCount = allRows.filter((r) => r.inEnabledBucket).length;
    syncSessFilterTabsUi({ enabled: enabledCount, disabled: allRows.length - enabledCount, all: allRows.length }, kindCounts);
    tr.classList.toggle('is-disabled', !enable);
    const sw = tr.querySelector('label.v2-switch');
    if (sw)
        sw.title = isBlacklistAccessModeUi(target.kind)
            ? enable
                ? '准入开启（点击拉黑拦截）'
                : '已拉黑拦截（点击解除拉黑）'
            : enable
                ? '白名单已开启（点击关闭）'
                : '未加入白名单（点击开启）';
    const inp = tr.querySelector('[data-wl-toggle-key]');
    if (inp) {
        if (inp.checked !== enable)
            inp.checked = enable;
        inp.setAttribute('aria-checked', enable ? 'true' : 'false');
    }
    const tds = tr.querySelectorAll('td');
    if (tds[2]) {
        tds[2].innerHTML = enable
            ? '<span class="meta">未激活（收到首条消息后建立）</span>'
            : '<span class="meta">未启用</span>';
    }
    if (tds[3] && !target.v2State) {
        tds[3].innerHTML = enable
            ? '<span class="pill b">待激活</span>'
            : '<span class="pill" style="opacity:.68">未启用</span>';
    }
    __lastUnifiedSessionsHtml = '';
    return true;
}
function collectSessionTargets(draftGroups, draftPrivate, draftDenyGroups, draftDenyPrivate, draftAdmins) {
    const map = new Map();
    const ensureRow = (rawKey) => {
        const parsed = parseUnifiedSessionKey(rawKey);
        if (!parsed)
            return null;
        let row = map.get(parsed.mapKey);
        if (!row) {
            row = {
                key: parsed.key,
                platform: parsed.platform,
                kind: parsed.kind,
                rawId: parsed.rawId,
                isBili: parsed.isBili,
                hasPlatformPrefix: parsed.hasPlatformPrefix,
                session: null,
                groupMeta: null,
                friendMeta: null,
            };
            map.set(parsed.mapKey, row);
        }
        else if (parsed.hasPlatformPrefix && !row.hasPlatformPrefix) {
            // 裸 key 与带平台前缀的 qq: key 合并时，优先升级为带平台的规范 key
            row.key = parsed.key;
            row.hasPlatformPrefix = true;
        }
        return { row, parsed };
    };
    for (const s of sessionListCache) {
        if (!s || !s.key)
            continue;
        const res = ensureRow(s.key);
        if (!res)
            continue;
        const { row, parsed } = res;
        if (s.bili)
            row.isBili = true;
        const prevAt = Number(row.session?.context?.lastTurnEndedAt || row.session?.updatedAt || 0);
        const nextAt = Number(s?.context?.lastTurnEndedAt || s?.updatedAt || 0);
        const prevHasPrefix = Boolean(parseUnifiedSessionKey(row.session?.key)?.hasPlatformPrefix);
        if (!row.session || nextAt > prevAt || (nextAt === prevAt && parsed.hasPlatformPrefix && !prevHasPrefix)) {
            row.session = s;
        }
    }
    for (const gid of draftGroups) {
        const tok = parseWhitelistDraftToken(gid, 'group');
        if (!tok || (tok.explicitKind && tok.explicitKind !== 'group'))
            continue;
        const plat = tok.platform === 'wechat' ? 'wechat' : 'qq';
        ensureRow(`${plat}:group:${tok.rawId}`);
    }
    const appendDraftTargets = () => {
        for (const uid of draftPrivate) {
            const tok = parseWhitelistDraftToken(uid, 'private');
            if (!tok || (tok.explicitKind && tok.explicitKind !== 'private'))
                continue;
            const plat = tok.platform === 'wechat' ? 'wechat' : 'qq';
            ensureRow(`${plat}:private:${tok.rawId}`);
        }
        for (const gid of draftDenyGroups) {
            const tok = parseWhitelistDraftToken(gid, 'group');
            if (!tok || (tok.explicitKind && tok.explicitKind !== 'group'))
                continue;
            ensureRow(`${tok.platform === 'wechat' ? 'wechat' : 'qq'}:group:${tok.rawId}`);
        }
        for (const uid of draftDenyPrivate) {
            const tok = parseWhitelistDraftToken(uid, 'private');
            if (!tok || (tok.explicitKind && tok.explicitKind !== 'private'))
                continue;
            ensureRow(`${tok.platform === 'wechat' ? 'wechat' : 'qq'}:private:${tok.rawId}`);
        }
        for (const adm of draftAdmins) {
            if (/^\d+$/.test(adm))
                ensureRow(`qq:private:${adm}`);
        }
        if (obLoadedGroupsMeta instanceof Map) {
            for (const [gid, g] of obLoadedGroupsMeta.entries()) {
                const gidStr = String(gid || '').trim();
                const plat = g?.platform === 'wechat' || gidStr.startsWith('wechat:') ? 'wechat' : 'qq';
                const cleanId = gidStr.replace(/^(?:qq|wechat):(?:group:)?/i, '');
                const res = ensureRow(`${plat}:group:${cleanId}`);
                if (res)
                    res.row.groupMeta = g;
            }
        }
        if (typeof obLoadedFriendsMeta !== 'undefined' && obLoadedFriendsMeta instanceof Map) {
            for (const [uid, f] of obLoadedFriendsMeta.entries()) {
                const uidStr = String(uid || '').trim();
                const plat = f?.platform === 'wechat' || uidStr.startsWith('wechat:') ? 'wechat' : 'qq';
                const cleanId = uidStr.replace(/^(?:qq|wechat):(?:private:)?/i, '');
                const res = ensureRow(`${plat}:private:${cleanId}`);
                if (res)
                    res.row.friendMeta = f;
            }
        }
        return map;
    };
    return appendDraftTargets();
}
function syncContextGuardSlidersUi() {
    const fmt = (id, labelId, formatFn) => {
        const el = document.getElementById(id);
        const lbl = document.getElementById(labelId);
        if (!el)
            return;
        const val = Number(el.value) || 0;
        if (lbl)
            lbl.textContent = formatFn(val);
        if (typeof setLgSliderPct === 'function')
            setLgSliderPct(el);
    };
    fmt('cgMaxTokens', 'cgMaxTokensVal', (v) => fmtCtxTokens(v));
    fmt('cgMaxTurns', 'cgMaxTurnsVal', (v) => `${v} 轮`);
    fmt('cgIdleMinutes', 'cgIdleMinutesVal', (v) => (v <= 0 ? '关闭' : `${v} 分钟`));
    fmt('cgCarryover', 'cgCarryoverVal', (v) => (v <= 0 ? '不接力' : `${v} 条`));
    fmt('cgPrivMaxTokens', 'cgPrivMaxTokensVal', (v) => fmtCtxTokens(v));
    fmt('cgPrivMaxTurns', 'cgPrivMaxTurnsVal', (v) => `${v} 轮`);
    fmt('cgPrivCarryover', 'cgPrivCarryoverVal', (v) => (v <= 0 ? '不接力' : `${v} 条`));
    const privEnabled = Boolean(document.getElementById('cgPrivateEnabled')?.checked);
    const privFields = document.getElementById('cgPrivateOverrideFields');
    if (privFields) {
        privFields.hidden = !privEnabled;
        privFields.querySelectorAll('input, select').forEach((inp) => {
            inp.disabled = !privEnabled;
        });
    }
}
[
    'cgMaxTokens',
    'cgMaxTurns',
    'cgIdleMinutes',
    'cgCarryover',
    'cgPrivMaxTokens',
    'cgPrivMaxTurns',
    'cgPrivCarryover',
].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', syncContextGuardSlidersUi);
});
document.getElementById('cgPrivateEnabled')?.addEventListener('change', syncContextGuardSlidersUi);
/**
 * 为护栏滑块读数绑定点击/回车原地数字输入，提交后自动夹逼并同步滑块推杆。
 */
function fillContextGuardForm(cg) {
    if (!cg || typeof cg !== 'object')
        return;
    if (typeof window !== 'undefined')
        window.__cgHydratingForm = true;
    try {
        lastContextGuardCache = cg;
        const cold = document.getElementById('cgColdGroup');
        if (cold && document.activeElement !== cold)
            cold.checked = cg.coldGroupRotation === true;
        const warm = document.getElementById('cgWarmGroup');
        const groupsOnly = document.getElementById('cgQQGroupsOnly');
        if (groupsOnly && document.activeElement !== groupsOnly)
            groupsOnly.checked = cg.qqGroupsOnly === true;
        if (warm && document.activeElement !== warm)
            warm.checked = cg.warmGroupGrace === true;
        const elEn = document.getElementById('cgEnabled');
        if (elEn && document.activeElement !== elEn)
            elEn.checked = cg.enabled !== false;
        const setNum = (id, val) => {
            const el = document.getElementById(id);
            if (!el || document.activeElement === el)
                return;
            const num = Number(val);
            if (Number.isFinite(num)) {
                if (el.max !== '' && num > Number(el.max))
                    el.max = String(num);
                if (el.min !== '' && num < Number(el.min))
                    el.min = String(num);
                el.value = String(num);
            }
        };
        setNum('cgMaxTokens', cg.maxContextTokens || 80000);
        setNum('cgMaxTurns', cg.maxTurnsPerConv || 25);
        setNum('cgIdleMinutes', cg.idleResetMinutes ?? 30);
        setNum('cgCarryover', cg.carryoverMessages ?? 14);
        const priv = cg.privateOverride && typeof cg.privateOverride === 'object' ? cg.privateOverride : {};
        const privEn = document.getElementById('cgPrivateEnabled');
        if (privEn && document.activeElement !== privEn)
            privEn.checked = Boolean(priv.enabled);
        setNum('cgPrivMaxTokens', priv.maxContextTokens || 120000);
        setNum('cgPrivMaxTurns', priv.maxTurnsPerConv || 35);
        setNum('cgPrivCarryover', priv.carryoverMessages ?? 16);
        const privMode = document.getElementById('cgPrivCompressMode');
        if (privMode && document.activeElement !== privMode) {
            privMode.value =
                priv.compressMode === 'zero_token' || priv.compressMode === 'auto' ? priv.compressMode : 'auto';
        }
        cgFormInitialized = true;
        updateContextGuardSummary(cg);
        syncContextGuardSlidersUi();
    }
    finally {
        if (typeof window !== 'undefined')
            window.__cgHydratingForm = false;
    }
}
function fmtRelativeTs(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0)
        return '—';
    const ago = Math.max(0, Date.now() - n);
    if (typeof fmtAgoMs === 'function')
        return fmtAgoMs(ago) + '前';
    const min = Math.round(ago / 60000);
    return min < 1 ? '刚刚' : `${min} 分钟前`;
}
function renderSessionWakeCell(st) {
    if (!st || typeof st !== 'object')
        return '<span class="meta">—</span>';
    const wc = st.wakeConfig || {};
    const tr = wc.triggers || {};
    const isActiveAll = wc.mode === 'active' || tr.anyMessage === true;
    let pill = isActiveAll ? '<span class="pill r">活跃</span>' : '<span class="pill g">潜水</span>';
    let sub = '';
    if (!isActiveAll && wc.sleepUntil) {
        const remain = new Date(wc.sleepUntil).getTime() - Date.now();
        if (Number.isFinite(remain) && remain > 0) {
            const sec = Math.max(1, Math.round(remain / 1000));
            sub = sec >= 60 ? `${Math.round(sec / 60)}m 倒计时` : `${sec}s 倒计时`;
        }
    }
    const hrCnt = Number(st.wakesLastHour) || 0;
    const subParts = [sub, hrCnt > 0 ? `本小时 ${hrCnt} 次` : ''].filter(Boolean);
    return (pill +
        (subParts.length
            ? `<div class="meta" style="font-size:11px;margin-top:2px">${esc(subParts.join(' · '))}</div>`
            : ''));
}
let __lastUnifiedSessionsHtml = '';
function ensureSessionListDelegation(box) {
    if (!box || box.__catSessDelegated)
        return;
    box.__catSessDelegated = true;
    box.addEventListener('change', (ev) => {
        const input = ev.target?.closest?.('[data-wl-toggle-key]');
        if (!input)
            return;
        input.setAttribute('aria-checked', String(input.checked));
        toggleKeyInWhitelistDraft(input.dataset.wlToggleKey, input.checked);
    });
    bindSessionClicks(box);
}
function sessionPageWindow(previous, filter, count) {
    const size = 50;
    const pages = Math.max(1, Math.ceil(count / size));
    const index = previous?.filter === filter ? Math.max(0, Math.min(previous.index, pages - 1)) : 0;
    return { filter, index, pages, start: index * size, end: (index + 1) * size };
}
function renderUnifiedSessionsTableCore() {
    const box = document.getElementById('sessionList');
    if (!box)
        return;
    ensureSessionListDelegation(box);
    const cg = lastContextGuardCache || { maxContextTokens: 80000, maxTurnsPerConv: 25 };
    renderOwnerPicker();
    const everyRow = buildUnifiedTargetRows();
    const kindCounts = {
        group: everyRow.filter((r) => rowMatchesKind(r, 'group')).length,
        private: everyRow.filter((r) => rowMatchesKind(r, 'private')).length,
    };
    if (!sessKindUserTouched && kindCounts[sessUiKind] === 0) {
        const other = sessUiKind === 'group' ? 'private' : 'group';
        if (kindCounts[other] > 0)
            sessUiKind = other;
    }
    const allRows = everyRow.filter((r) => rowMatchesKind(r, sessUiKind));
    const enabledCount = allRows.filter((r) => r.inEnabledBucket).length;
    const disabledCount = allRows.length - enabledCount;
    syncSessFilterTabsUi({ enabled: enabledCount, disabled: disabledCount, all: allRows.length }, kindCounts);
    const kindName = sessUiKind === 'group' ? '群聊' : '好友';
    const q = sessSearchQuery.trim().toLowerCase();
    const filtered = allRows.filter((r) => {
        if (sessUiFilter === 'enabled' && !r.inEnabledBucket)
            return false;
        if (sessUiFilter === 'disabled' && r.inEnabledBucket)
            return false;
        if (!q)
            return true;
        const hay = `${r.displayName} ${r.nickname} ${r.remark} ${r.rawId} ${r.key}`.toLowerCase();
        return hay.includes(q);
    });
    let nextHtml = '';
    const page = (box.sessionPage = sessionPageWindow(box.sessionPage, JSON.stringify([sessUiKind, sessUiFilter, q]), filtered.length));
    const sfUsers = '<svg class="lg-sf-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>';
    const sfLock = '<svg class="lg-sf-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
    const sfSearch = '<svg class="lg-sf-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg>';
    if (!allRows.length) {
        nextHtml = `<div class="empty-state"><div class="empty-state-icon">${sfUsers}</div><strong>暂无${kindName}数据</strong><div class="empty-state-desc">从机器人一键拉取群聊与好友列表，或展开下方手动填入群号 / 私聊 QQ 号。</div><div class="empty-state-actions"><button type="button" class="small primary" data-trigger-click="obLoadContactsBtn">从机器人拉取群与好友</button></div></div>`;
    }
    else if (!filtered.length) {
        if (!q && sessUiFilter === 'enabled' && disabledCount > 0) {
            nextHtml = `<div class="empty-state"><div class="empty-state-icon">${sfLock}</div><strong>当前尚未启用任何${kindName}白名单</strong><div class="empty-state-desc">已同步到 ${disabledCount} 个${kindName}，开启行首开关并保存即可生效。</div><div class="empty-state-actions"><button type="button" class="small primary" id="sessEmptyShowAllBtn">查看全部 ${allRows.length} 个${kindName} →</button></div></div>`;
        }
        else {
            nextHtml = `<div class="empty-state"><div class="empty-state-icon">${sfSearch}</div><strong>没有匹配的条目</strong><div class="empty-state-desc">试试切换上方「已启用 / 未启用 / 全部」筛选或清空搜索关键词。</div></div>`;
        }
    }
    if (nextHtml) {
        if (__lastUnifiedSessionsHtml !== nextHtml) {
            __lastUnifiedSessionsHtml = nextHtml;
            box.innerHTML = nextHtml;
        }
        return;
    }
    const useGenericAccessHeader = sessUiKind === 'group'
        ? isBlacklistAccessModeUi('group')
        : sessUiKind === 'private'
            ? isBlacklistAccessModeUi('private')
            : isBlacklistAccessModeUi('group') || isBlacklistAccessModeUi('private');
    let html = `<table><tr><th style="width:68px">${useGenericAccessHeader ? '准入' : '白名单'}</th><th>会话 / 名称</th><th>上下文水位</th><th>唤醒状态</th><th>最近发言</th><th>操作</th></tr>`;
    for (const x of filtered.slice(page.start, page.end)) {
        html += renderSessionRow(x, cg);
    }
    const pager = page.pages <= 1
        ? ''
        : `<nav class="session-pager" aria-label="会话分页">
    <button type="button" class="small" data-session-page="${page.index - 1}" ${page.index === 0 ? 'disabled' : ''}>上一页</button>
    <span>第 ${page.index + 1} / ${page.pages} 页 · 共 ${filtered.length} 个会话</span>
    <button type="button" class="small" data-session-page="${page.index + 1}" ${page.index + 1 === page.pages ? 'disabled' : ''}>下一页</button>
  </nav>`;
    const finalTableHtml = html + '</table>' + pager;
    if (__lastUnifiedSessionsHtml !== finalTableHtml) {
        __lastUnifiedSessionsHtml = finalTableHtml;
        box.innerHTML = finalTableHtml;
    }
}
function sessionBadges(x) {
    const typeTag = x.isBili
        ? '<span class="pill b">B站</span>'
        : x.kind === 'private'
            ? '<span class="pill b">私聊</span>'
            : '<span class="pill g">群</span>';
    const ownerTag = x.isOwner
        ? ' <span class="pill r">主管理员</span>'
        : x.isSecondaryAdmin
            ? ' <span class="pill y">副管理员</span>'
            : '';
    const customRole = sessionRoleOverridesCache[x.key] || '';
    const roleTag = customRole
        ? ` <span class="pill b" style="font-size:11px;padding:1px 6px" title="本会话专属人设">${esc(customRole)}</span>`
        : '';
    return { typeTag, ownerTag, roleTag };
}
function renderSessionRow(x, cg) {
    const s = x.session;
    const { typeTag, ownerTag, roleTag } = sessionBadges(x);
    const wakeOv = x.kind === 'group' ? resolveWakeOverrideEntry(x.key) : null;
    const wakeBadgeMap = {
        at_only: '<span class="pill y" style="font-size:11px;padding:1px 6px" title="本群已锁定：仅@唤醒">仅@</span>',
        eco: '<span class="pill" style="font-size:11px;padding:1px 6px" title="本群活跃度：极简省流">省流</span>',
        balanced: '<span class="pill g" style="font-size:11px;padding:1px 6px" title="本群活跃度：日常均衡">均衡</span>',
        lively: '<span class="pill r" style="font-size:11px;padding:1px 6px" title="本群活跃度：活跃群聊">活跃</span>',
    };
    const wakeOvTag = wakeOv?.preset && wakeBadgeMap[wakeOv.preset] ? ` ${wakeBadgeMap[wakeOv.preset]}` : '';
    const countNote = x.kind === 'group' && x.memberCount > 0
        ? ` <span class="meta" style="font-size:12px">(${x.memberCount}人)</span>`
        : '';
    const nickNote = x.kind === 'private' && x.remark && x.nickname && x.remark !== x.nickname
        ? ` <span class="meta" style="font-size:12px">(${esc(x.nickname)})</span>`
        : '';
    const mainTitle = x.displayName
        ? `<strong>${esc(x.displayName)}</strong>${countNote}${nickNote} ${typeTag}${ownerTag}${roleTag}${wakeOvTag}`
        : `<strong>${esc(x.rawId)}</strong>${countNote} ${typeTag}${ownerTag}${roleTag}${wakeOvTag}`;
    const escapedKey = esc(x.key);
    const subParts = [escapedKey];
    if (s?.sessionId)
        subParts.push(`<code>${esc(s.sessionId)}</code>`);
    const subHtml = subParts.join(' · ');
    const compactLabel = x.displayName ? `${x.displayName} (${x.key})` : x.key;
    const rowIsBl = isBlacklistAccessModeUi(x.kind);
    const wlTitle = rowIsBl
        ? x.whitelisted
            ? '准入开启（点击拉黑拦截）'
            : '已拉黑拦截（点击解除拉黑）'
        : x.whitelisted
            ? '白名单已开启（点击关闭）'
            : '未加入白名单（点击开启）';
    const wlCell = x.isBili
        ? '<span class="pill b" title="B 站通道独立管理">B站</span>'
        : `<label class="v2-switch" title="${wlTitle}"><input type="checkbox" role="switch" aria-checked="${x.whitelisted ? 'true' : 'false'}" data-wl-toggle-key="${escapedKey}"${x.whitelisted ? ' checked' : ''} aria-label="切换 ${esc(compactLabel)} 准入"><span></span></label>`;
    let ctxCell = '';
    if (s) {
        const ctx = s.context || {};
        const { enabled, tok, maxTok, maxTurns, pct, overTok, warnTok } = getSessionContextMeter(s, cg);
        const meterCls = overTok ? ' over' : warnTok ? ' warn' : '';
        const offNote = !x.whitelisted
            ? ` <span class="pill" style="font-size:11px;opacity:.8">${rowIsBl ? '已拉黑' : '白名单已关'}</span>`
            : '';
        const overBadge = overTok ? ' <span class="pill r" style="font-size:11px;padding:1px 6px">超限</span>' : '';
        const limitLabel = enabled ? ` / ${esc(fmtCtxTokens(maxTok))}${overBadge}` : ' · 护栏未启用';
        const tokLine = `<span>${esc(fmtCtxTokens(tok))}${limitLabel}</span>` +
            `<span class="meta" style="margin-left:6px">第 ${Number(ctx.convTurns) || 0}${enabled ? `/${maxTurns}` : ''} 轮` +
            (ctx.rotationCount ? ` · 换新 ${Number(ctx.rotationCount)} 次` : '') +
            '</span>' +
            offNote;
        ctxCell = `<div>${tokLine}</div><div class="sess-meter"><div class="sess-meter-fill${meterCls}" style="width:${pct}%"></div></div>`;
    }
    else if (x.whitelisted) {
        ctxCell = '<span class="meta">未激活（收到首条消息后建立）</span>';
    }
    else {
        ctxCell = '<span class="meta">未启用</span>';
    }
    let wakeCell = '';
    if (x.v2State) {
        wakeCell = renderSessionWakeCell(x.v2State);
    }
    else if (s) {
        wakeCell = '<span class="meta">—</span>';
    }
    else if (x.whitelisted) {
        wakeCell = '<span class="pill b">待激活</span>';
    }
    else {
        wakeCell = '<span class="pill" style="opacity:.68">未启用</span>';
    }
    const actionBtns = [];
    if (x.kind === 'private' && x.platform !== 'wechat' && !x.isOwner && /^\d+$/.test(x.rawId)) {
        actionBtns.push(`<button type="button" class="small" data-set-owner="${esc(x.rawId)}" title="设为管理员 QQ 并加入私聊白名单">设为管理员</button>`);
    }
    if (s) {
        actionBtns.push(`<button type="button" class="small" data-compact-key="${escapedKey}" data-compact-label="${esc(compactLabel)}" title="归档旧长上下文，保留猫猫记忆、角色卡与近期前情">瘦身</button>`);
    }
    actionBtns.push(`<button type="button" class="small sess-detail-chevron" data-detail-key="${escapedKey}" aria-label="打开会话详情" title="查看并配置此会话详情"><span aria-hidden="true">›</span></button>`);
    const rowCls = [
        'sess-row',
        activeSessionDrawerKey === x.key ? 'is-active' : '',
        !x.whitelisted && !s ? 'is-disabled' : '',
    ]
        .filter(Boolean)
        .join(' ');
    return (`<tr class="${rowCls}" data-session-key="${esc(x.key)}">` +
        `<td>${wlCell}</td>` +
        `<td>${mainTitle}<div class="meta" style="font-size:11px">${subHtml}</div></td>` +
        `<td>${ctxCell}</td>` +
        `<td>${wakeCell}</td>` +
        `<td><span class="meta">${esc(fmtRelativeTs(x.lastSpokeAt))}</span></td>` +
        `<td style="white-space:nowrap">${actionBtns.join(' ')}</td>` +
        '</tr>');
}
let sessionDrawerHideTimer = 0;
function closeSessionDetailDrawer() {
    activeSessionDrawerKey = '';
    const drawer = document.getElementById('sessionDetailDrawer');
    const backdrop = document.getElementById('sessionDrawerBackdrop');
    backdrop?.classList.remove('is-open');
    if (drawer) {
        clearTimeout(sessionDrawerHideTimer);
        drawer.classList.remove('is-open');
        const root = document.documentElement;
        const variant = root?.dataset?.themeVariant || '';
        const immediate = Boolean(root?.classList?.contains('spring-reduced-motion') ||
            variant === 'google-dark' ||
            variant === 'google-light');
        if (immediate) {
            drawer.hidden = true;
        }
        else {
            if (typeof window.__lgYieldWebglForTransition === 'function')
                window.__lgYieldWebglForTransition(265);
            sessionDrawerHideTimer = setTimeout(() => {
                if (!activeSessionDrawerKey)
                    drawer.hidden = true;
            }, 280);
        }
    }
    document
        .querySelectorAll('#sessionList tr.sess-row')
        .forEach((tr) => tr.classList.remove('is-active'));
}
function renderDrawerContextInfo(key) {
    const targetParsed = parseUnifiedSessionKey(key);
    const item = sessionListCache.find((x) => x.key === key) ||
        (targetParsed
            ? sessionListCache.find((x) => parseUnifiedSessionKey(x?.key)?.mapKey === targetParsed.mapKey)
            : null);
    const detailEl = document.getElementById('sdCtxDetail');
    const meterEl = document.getElementById('sdCtxMeter');
    const rotEl = document.getElementById('sdRotationNote');
    const compactBtn = document.getElementById('sdCompactBtn');
    const resetBtn = document.getElementById('sdResetBtn');
    if (compactBtn)
        compactBtn.disabled = !item;
    if (resetBtn)
        resetBtn.disabled = !item;
    if (!item) {
        if (detailEl)
            detailEl.textContent = '未激活会话（收到首条消息或点击上方「立即唤醒」后建立；下方初始提示词可提前预设）';
        if (meterEl) {
            meterEl.style.width = '0%';
            meterEl.className = 'sess-meter-fill';
        }
        if (rotEl)
            rotEl.textContent = '最近换新原因：尚未建立会话';
        return;
    }
    const ctx = item.context || {};
    const cg = lastContextGuardCache || { maxContextTokens: 80000, maxTurnsPerConv: 25 };
    const { enabled, tok, maxTok, maxTurns, pct, overTok, warnTok } = getSessionContextMeter(item, cg);
    if (detailEl) {
        const limitLabel = enabled ? ` / 上限 ${fmtCtxTokens(maxTok)}（${pct}%）` : ' · 护栏未启用';
        detailEl.textContent = `当前 ${fmtCtxTokens(tok)}${limitLabel} · 第 ${Number(ctx.convTurns) || 0}${enabled ? `/${maxTurns}` : ''} 轮 · 累计换新 ${Number(ctx.rotationCount) || 0} 次`;
    }
    if (meterEl) {
        meterEl.style.width = `${pct}%`;
        meterEl.className = 'sess-meter-fill' + (overTok ? ' over' : warnTok ? ' warn' : '');
    }
    if (rotEl) {
        rotEl.textContent = ctx.lastRotationReason
            ? `最近换新原因：${ctx.lastRotationReason}`
            : '最近换新原因：尚无换新记录';
    }
}
function resolveWakeOverrideEntry(key) {
    const k = String(key || '').trim();
    if (!k || !sessionWakeOverridesCache || typeof sessionWakeOverridesCache !== 'object')
        return null;
    if (sessionWakeOverridesCache[k])
        return sessionWakeOverridesCache[k];
    if (!k.includes(':', k.indexOf(':') + 1)) {
        const qqKey = `qq:${k}`;
        if (sessionWakeOverridesCache[qqKey])
            return sessionWakeOverridesCache[qqKey];
    }
    return null;
}
function syncDrawerWakePresetSelect(key) {
    const wrap = document.getElementById('sdWakePresetWrap');
    const sel = document.getElementById('sdWakePresetSelect');
    const isGroup = /^(?:(?:qq|wechat):)?group:/i.test(String(key || ''));
    if (wrap)
        wrap.hidden = !isGroup;
    if (!sel || !isGroup)
        return;
    const ov = resolveWakeOverrideEntry(key);
    sel.value = ov?.preset || 'inherit';
}
document.getElementById('sdWakePresetSelect')?.addEventListener('change', async function () {
    const key = activeSessionDrawerKey;
    const msgEl = document.getElementById('sdWakePresetMsg');
    if (!key)
        return;
    const preset = this.value || 'inherit';
    this.disabled = true;
    try {
        const r = await api('/api/socialV2/session-wake', 'POST', { key, preset });
        if (r?.ok) {
            if (r.overrides && typeof r.overrides === 'object')
                sessionWakeOverridesCache = r.overrides;
            const tip = preset === 'inherit'
                ? '✅ 已恢复本群跟随全局活跃度'
                : `✅ 本群活跃度已设为「${this.options[this.selectedIndex]?.textContent?.split('（')[0] || preset}」并立即生效`;
            if (activeSessionDrawerKey === key && msgEl) {
                msgEl.textContent = tip;
                msgEl.className = 'meta ok';
            }
            showConsoleToast(tip);
            await refreshSessions();
            if (activeSessionDrawerKey === key)
                void loadSessionDrawerData(key);
        }
        else if (activeSessionDrawerKey === key && msgEl) {
            msgEl.textContent = '❌ ' + (r?.error || '保存失败');
            msgEl.className = 'meta err';
        }
    }
    catch (err) {
        if (activeSessionDrawerKey === key && msgEl) {
            msgEl.textContent = '❌ ' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
let remindersCache = [];
let remReqSeq = 0;
function syncReminderKeyPicker() {
    const picker = document.getElementById('remKeyPicker');
    const keyInput = document.getElementById('remKeyInput');
    if (!picker)
        return;
    const rows = typeof buildUnifiedTargetRows === 'function' ? buildUnifiedTargetRows() : [];
    const prev = picker.value;
    picker.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = '-- 快捷选择群聊或好友 --';
    picker.appendChild(placeholder);
    for (const r of rows) {
        if (!r?.key || r.key.startsWith('bili-'))
            continue;
        const opt = document.createElement('option');
        opt.value = r.key;
        opt.textContent = `${r.displayName ? `${r.displayName} (${r.key})` : r.key}${r.whitelisted ? '' : ' [未入白名单]'}`;
        picker.appendChild(opt);
    }
    if (prev && rows.some((r) => r.key === prev))
        picker.value = prev;
    if (keyInput && !keyInput.value.trim()) {
        const firstPriv = rows.find((r) => r.whitelisted && parseUnifiedSessionKey(r.key)?.kind === 'private');
        if (firstPriv)
            keyInput.value = firstPriv.key;
    }
}
