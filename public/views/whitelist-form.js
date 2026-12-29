function whitelistField(id) {
    return document.getElementById(id);
}
/**
 * 同步服务端白名单快照；若当前没有未保存草稿，则同步刷新输入框。
 */
function trimmedWhitelistIds(values, exclude = '') {
    const ids = [];
    if (!Array.isArray(values))
        return ids;
    for (const raw of values) {
        const id = String(raw).trim();
        if (id && id !== exclude)
            ids.push(id);
    }
    return ids;
}
function applySavedWhitelistSnapshot(w) {
    if (!w || typeof w !== 'object')
        return;
    const ownerStr = w.ownerQQ != null ? String(w.ownerQQ).trim() : '';
    const admArr = trimmedWhitelistIds(w.adminQQs, ownerStr);
    const accessMode = w.accessMode === 'blacklist' ? 'blacklist' : 'whitelist';
    const groupAccessMode = (w.groupAccessMode ?? accessMode) === 'blacklist' ? 'blacklist' : 'whitelist';
    const privateAccessMode = (w.privateAccessMode ?? accessMode) === 'blacklist' ? 'blacklist' : 'whitelist';
    const gArr = trimmedWhitelistIds(w.allow?.groups);
    const pArr = trimmedWhitelistIds(w.allow?.private);
    const dgArr = Array.isArray(w.deny?.groups ?? wlSavedState.denyGroups ?? [])
        ? trimmedWhitelistIds(w.deny?.groups)
        : [...(wlSavedState.denyGroups || [])];
    const dpArr = Array.isArray(w.deny?.private ?? wlSavedState.denyPrivates ?? [])
        ? trimmedWhitelistIds(w.deny?.private)
        : [...(wlSavedState.denyPrivates || [])];
    wlSavedState = {
        ownerQQ: ownerStr,
        adminQQs: new Set(admArr),
        accessMode,
        groupAccessMode,
        privateAccessMode,
        groups: new Set(gArr),
        privates: new Set(pArr),
        denyGroups: new Set(dgArr),
        denyPrivates: new Set(dpArr),
        loaded: true,
    };
    if (!wlDraftDirty) {
        const ownerEl = whitelistField('obOwnerQQ');
        const admEl = whitelistField('obAdminQQs');
        const modeEl = whitelistField('obAccessMode');
        const gModeEl = whitelistField('obGroupAccessMode');
        const pModeEl = whitelistField('obPrivateAccessMode');
        const gEl = whitelistField('obAllowGroups');
        const pEl = whitelistField('obAllowPrivate');
        const dgEl = whitelistField('obDenyGroups');
        const dpEl = whitelistField('obDenyPrivate');
        if (ownerEl && document.activeElement !== ownerEl)
            ownerEl.value = ownerStr;
        if (admEl && document.activeElement !== admEl)
            admEl.value = admArr.join(', ');
        if (modeEl)
            modeEl.value = accessMode;
        if (gModeEl && document.activeElement !== gModeEl)
            gModeEl.value = groupAccessMode;
        if (pModeEl && document.activeElement !== pModeEl)
            pModeEl.value = privateAccessMode;
        if (gEl && document.activeElement !== gEl)
            gEl.value = gArr.join(', ');
        if (pEl && document.activeElement !== pEl)
            pEl.value = pArr.join(', ');
        if (dgEl && document.activeElement !== dgEl)
            dgEl.value = dgArr.join(', ');
        if (dpEl && document.activeElement !== dpEl)
            dpEl.value = dpArr.join(', ');
    }
}
function setsEqual(a, b) {
    if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size)
        return false;
    for (const item of a) {
        if (!b.has(item))
            return false;
    }
    return true;
}
function computeWlDirty() {
    if (!wlSavedState.loaded)
        return false;
    const curOwner = String(whitelistField('obOwnerQQ')?.value || '').trim();
    const curAdmins = new Set([...parseCsvIdSet('obAdminQQs')].filter((x) => x !== curOwner));
    const curGroupMode = (whitelistField('obGroupAccessMode') || whitelistField('obAccessMode'))?.value === 'blacklist'
        ? 'blacklist'
        : 'whitelist';
    const curPrivateMode = (whitelistField('obPrivateAccessMode') || whitelistField('obAccessMode'))?.value === 'blacklist'
        ? 'blacklist'
        : 'whitelist';
    const curGroups = parseCsvIdSet('obAllowGroups');
    const curPrivates = parseCsvIdSet('obAllowPrivate');
    const curDenyGroups = parseCsvIdSet('obDenyGroups');
    const curDenyPrivates = parseCsvIdSet('obDenyPrivate');
    return (curOwner !== wlSavedState.ownerQQ ||
        curGroupMode !== (wlSavedState.groupAccessMode || wlSavedState.accessMode || 'whitelist') ||
        curPrivateMode !== (wlSavedState.privateAccessMode || wlSavedState.accessMode || 'whitelist') ||
        !setsEqual(curAdmins, wlSavedState.adminQQs || new Set()) ||
        !setsEqual(curGroups, wlSavedState.groups) ||
        !setsEqual(curPrivates, wlSavedState.privates) ||
        !setsEqual(curDenyGroups, wlSavedState.denyGroups || new Set()) ||
        !setsEqual(curDenyPrivates, wlSavedState.denyPrivates || new Set()));
}
function syncWlSaveBar() {
    const bar = document.getElementById('wlSaveBar');
    const hint = document.getElementById('wlDirtyHint');
    const dirty = computeWlDirty();
    wlDraftDirty = dirty;
    if (!bar)
        return;
    if (typeof window !== 'undefined' && typeof window.__lgAnimateSaveBarFlag === 'function') {
        window.__lgAnimateSaveBarFlag(bar, 'is-dirty', dirty);
    }
    else {
        bar.classList.toggle('is-dirty', dirty);
    }
    if (dirty && hint) {
        const gBl = (whitelistField('obGroupAccessMode') || whitelistField('obAccessMode'))?.value === 'blacklist';
        const pBl = (whitelistField('obPrivateAccessMode') || whitelistField('obAccessMode'))?.value === 'blacklist';
        const gCnt = parseCsvIdSet(gBl ? 'obDenyGroups' : 'obAllowGroups').size;
        const pCnt = parseCsvIdSet(pBl ? 'obDenyPrivate' : 'obAllowPrivate').size;
        const curOwner = String(whitelistField('obOwnerQQ')?.value || '').trim();
        const admCnt = [...parseCsvIdSet('obAdminQQs')].filter((x) => x !== curOwner).length;
        const gText = gBl ? `群黑名单（拉黑 ${gCnt} 群）` : `群白名单（启用 ${gCnt} 群）`;
        const pText = pBl ? `私聊黑名单（拉黑 ${pCnt} 人）` : `私聊白名单（启用 ${pCnt} 人）`;
        hint.textContent = `准入设置有未保存修改（${gText} · ${pText}${curOwner ? ` · 主管 ${curOwner}` : ''}${admCnt ? ` · 副管 ${admCnt} 人` : ''}）`;
    }
}
function revertWhitelistDraft() {
    const ownerEl = whitelistField('obOwnerQQ');
    const admEl = whitelistField('obAdminQQs');
    const modeEl = whitelistField('obAccessMode');
    const gModeEl = whitelistField('obGroupAccessMode');
    const pModeEl = whitelistField('obPrivateAccessMode');
    const gEl = whitelistField('obAllowGroups');
    const pEl = whitelistField('obAllowPrivate');
    const dgEl = whitelistField('obDenyGroups');
    const dpEl = whitelistField('obDenyPrivate');
    if (ownerEl)
        ownerEl.value = wlSavedState.ownerQQ || '';
    if (admEl)
        admEl.value = [...(wlSavedState.adminQQs || [])].join(', ');
    if (modeEl)
        modeEl.value = wlSavedState.accessMode || 'whitelist';
    if (gModeEl)
        gModeEl.value = wlSavedState.groupAccessMode || wlSavedState.accessMode || 'whitelist';
    if (pModeEl)
        pModeEl.value = wlSavedState.privateAccessMode || wlSavedState.accessMode || 'whitelist';
    if (gEl)
        gEl.value = [...wlSavedState.groups].join(', ');
    if (pEl)
        pEl.value = [...wlSavedState.privates].join(', ');
    if (dgEl)
        dgEl.value = [...(wlSavedState.denyGroups || [])].join(', ');
    if (dpEl)
        dpEl.value = [...(wlSavedState.denyPrivates || [])].join(', ');
    wlDraftDirty = false;
    syncWlSaveBar();
    if (typeof evaluateObQuotaRisk === 'function')
        evaluateObQuotaRisk();
    if (typeof renderUnifiedSessionsTable === 'function')
        renderUnifiedSessionsTable();
    if (typeof syncDrawerWhitelistButton === 'function')
        syncDrawerWhitelistButton();
    showConsoleToast('↩ 已恢复未保存的准入与管理员修改');
}
async function saveWhitelistChanges() {
    const saveBtn = document.getElementById('wlSaveBtn');
    const legacyBtn = document.getElementById('obSaveWhitelistBtn');
    const barMsg = document.getElementById('wlSaveMsg');
    const legacyMsg = document.getElementById('obWhitelistMsg');
    if (saveBtn)
        saveBtn.disabled = true;
    if (legacyBtn)
        legacyBtn.disabled = true;
    const splitIds = (v) => String(v || '')
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    const ownerRaw = String(whitelistField('obOwnerQQ')?.value || '').trim();
    const adminQQsList = splitIds(whitelistField('obAdminQQs')?.value);
    const groupAccessMode = (whitelistField('obGroupAccessMode') || whitelistField('obAccessMode'))?.value === 'blacklist'
        ? 'blacklist'
        : 'whitelist';
    const privateAccessMode = (whitelistField('obPrivateAccessMode') || whitelistField('obAccessMode'))?.value === 'blacklist'
        ? 'blacklist'
        : 'whitelist';
    const accessMode = groupAccessMode === privateAccessMode ? groupAccessMode : wlSavedState.accessMode || 'whitelist';
    const groupsList = splitIds(whitelistField('obAllowGroups')?.value);
    const privateList = splitIds(whitelistField('obAllowPrivate')?.value);
    const denyGroupsList = splitIds(whitelistField('obDenyGroups')?.value);
    const denyPrivateList = splitIds(whitelistField('obDenyPrivate')?.value);
    const payload = {
        ownerQQ: ownerRaw || null,
        adminQQs: adminQQsList,
        accessMode,
        groupAccessMode,
        privateAccessMode,
        allow: { groups: groupsList, private: privateList },
        deny: { groups: denyGroupsList, private: denyPrivateList },
    };
    try {
        const r = await api('/api/whitelist', 'POST', payload);
        if (r && r.ok) {
            wlDraftDirty = false;
            applySavedWhitelistSnapshot({
                ownerQQ: r.ownerQQ !== undefined ? r.ownerQQ : ownerRaw || null,
                adminQQs: r.adminQQs || adminQQsList,
                accessMode: r.accessMode || accessMode,
                groupAccessMode: r.groupAccessMode || groupAccessMode,
                privateAccessMode: r.privateAccessMode || privateAccessMode,
                allow: r.allow || { groups: groupsList, private: privateList },
                deny: r.deny || { groups: denyGroupsList, private: denyPrivateList },
            });
            if (typeof renderV2WakeMonitor === 'function')
                void renderV2WakeMonitor();
            const bar = document.getElementById('wlSaveBar');
            if (bar) {
                if (typeof window !== 'undefined' && typeof window.__lgAnimateSaveBarFlag === 'function') {
                    window.__lgAnimateSaveBarFlag(bar, 'is-saved', true);
                }
                else {
                    bar.classList.add('is-saved');
                }
            }
            syncWlSaveBar();
            if (barMsg) {
                barMsg.textContent = '✅ 白名单与管理员已保存生效';
                barMsg.className = 'meta ok';
            }
            if (legacyMsg) {
                legacyMsg.textContent = '✅ 白名单与管理员已保存生效';
                legacyMsg.className = 'meta ok';
            }
            if (bar) {
                setTimeout(() => {
                    if (typeof window !== 'undefined' && typeof window.__lgAnimateSaveBarFlag === 'function') {
                        window.__lgAnimateSaveBarFlag(bar, 'is-saved', false);
                    }
                    else {
                        bar.classList.remove('is-saved');
                    }
                    if (barMsg)
                        barMsg.textContent = '';
                }, 1600);
            }
            showConsoleToast('✅ 白名单与管理员已保存');
            await refresh();
            if (typeof loadOnboardingConfig === 'function')
                void loadOnboardingConfig();
            if (typeof renderUnifiedSessionsTable === 'function')
                renderUnifiedSessionsTable();
            if (typeof syncDrawerWhitelistButton === 'function')
                syncDrawerWhitelistButton();
        }
        else {
            const errText = '❌ ' + (r?.error || '保存失败');
            if (barMsg) {
                barMsg.textContent = errText;
                barMsg.className = 'meta err';
            }
            if (legacyMsg) {
                legacyMsg.textContent = errText;
                legacyMsg.className = 'meta err';
            }
            showConsoleToast(errText);
        }
    }
    catch (err) {
        const errText = '❌ ' + (err?.message ?? err);
        if (barMsg) {
            barMsg.textContent = errText;
            barMsg.className = 'meta err';
        }
        if (legacyMsg) {
            legacyMsg.textContent = errText;
            legacyMsg.className = 'meta err';
        }
    }
    finally {
        if (saveBtn)
            saveBtn.disabled = false;
        if (legacyBtn)
            legacyBtn.disabled = false;
    }
}
document
    .getElementById('obLoadContactsBtn')
    ?.addEventListener('click', () => void fetchContactsQuietly({ manual: true }));
document.getElementById('obSaveWhitelistBtn')?.addEventListener('click', () => void saveWhitelistChanges());
document.getElementById('wlSaveBtn')?.addEventListener('click', () => void saveWhitelistChanges());
document.getElementById('wlRevertBtn')?.addEventListener('click', revertWhitelistDraft);
[
    'obOwnerQQ',
    'obAdminQQs',
    'obAllowGroups',
    'obAllowPrivate',
    'obDenyGroups',
    'obDenyPrivate',
    'obAccessMode',
    'obGroupAccessMode',
    'obPrivateAccessMode',
].forEach((inputId) => {
    const el = document.getElementById(inputId);
    if (!el)
        return;
    const evtName = el.tagName === 'SELECT' ? 'change' : 'input';
    el.addEventListener(evtName, () => {
        syncWlSaveBar();
        if (typeof evaluateObQuotaRisk === 'function')
            evaluateObQuotaRisk();
        if (typeof renderUnifiedSessionsTable === 'function')
            renderUnifiedSessionsTable();
        if (typeof syncDrawerWhitelistButton === 'function')
            syncDrawerWhitelistButton();
    });
});
