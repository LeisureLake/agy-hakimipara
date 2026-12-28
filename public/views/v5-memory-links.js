let memIdentityLinksCache = { ownerPair: null, links: [], resolvedLinks: [] };
function renderMemIdentityLinksPanel(data = memIdentityLinksCache) {
    const bannerEl = memNode('memIdLinksOwnerBanner');
    const summaryMetaEl = memNode('memIdLinksSummaryMeta');
    const listEl = memNode('memIdLinkList');
    if (!bannerEl || !listEl)
        return;
    const op = data?.ownerPair || {};
    const links = Array.isArray(data?.links) ? data.links : [];
    const resolvedMap = new Map((Array.isArray(data?.resolvedLinks) ? data.resolvedLinks : [])
        .filter((x) => x && !x.isOwner)
        .map((x) => [x.id, x]));
    if (summaryMetaEl) {
        const activeCnt = links.filter((x) => x.enabled !== false).length;
        summaryMetaEl.textContent = op.dualConfigured
            ? `主人双端已自动互通 · 自定义绑定 ${activeCnt} 组`
            : `自定义绑定 ${activeCnt} 组`;
    }
    if (op.dualConfigured) {
        const resolvedSuffix = op.resolvedOwnerWechatUid && op.resolvedOwnerWechatUid !== op.ownerWechatId
            ? ` -> 会话ID ${op.resolvedOwnerWechatUid}`
            : '';
        bannerEl.textContent = `主人双端已自动绑定互通：QQ ${op.ownerQQ} <-> 微信 ${op.ownerWechatId}${resolvedSuffix}（自动共享好感度、人物档案、长期记忆与私密共享账本）。下方可额外绑定同时使用 QQ 与微信的好友或群友，群聊场景依然严格隔离私聊隐私。`;
    }
    else {
        bannerEl.textContent = `提示：在「基础设置」配置管理员 QQ 并在「微信桥接」配置主人微信 ID 后，主人双端将自动互通（当前 QQ: ${op.ownerQQ || '未填'} · 微信: ${op.ownerWechatId || '未填'}）。下方可绑定其他双平台好友或群友。`;
    }
    if (!links.length) {
        listEl.innerHTML =
            '<div class="mem-empty-hint">暂无自定义跨平台好友绑定。填写好友的 QQ 号与微信会话 ID（或微信备注）即可合并其好感度、人物画像与长期记忆。</div>';
        return;
    }
    withPreservedScroll(listEl, () => {
        listEl.innerHTML = links
            .map((item) => {
            const res = resolvedMap.get(item.id);
            const resolvedUid = res?.wechat || res?.wechatUid || '';
            const wxInfo = resolvedUid && resolvedUid !== item.wechat
                ? `${esc(item.wechat)} (已解析 ${esc(resolvedUid)})`
                : resolvedUid
                    ? esc(item.wechat)
                    : `${esc(item.wechat)} (待首次微信会话自动解析)`;
            const titleLabel = item.label ? `<b>${esc(item.label)}</b> · ` : '';
            return (`<div class="row" data-id-link-row="${esc(item.id)}" style="justify-content:space-between;align-items:center;padding:8px 10px;border-radius:10px;background:var(--surface-2,rgba(128,128,128,0.08));gap:10px;flex-wrap:wrap;font-size:12px">` +
                `<div style="min-width:200px;flex:1">${titleLabel}QQ <code>${esc(item.qq)}</code> &lt;-&gt; 微信 <code>${wxInfo}</code></div>` +
                `<div class="row" style="gap:6px;flex:0 0 auto">` +
                `<button type="button" class="small" data-id-link-edit="${esc(item.id)}">填入编辑</button>` +
                `<button type="button" class="small is-subtle-danger" data-id-link-del="${esc(item.id)}">解除绑定</button>` +
                `</div>` +
                `</div>`);
        })
            .join('');
    });
}
function renderMemIdentityContactDatalists(availableContacts) {
    const qqDl = memNode('memIdLinkQqDatalist');
    const wxDl = memNode('memIdLinkWxDatalist');
    const qqList = Array.isArray(availableContacts?.qq) ? availableContacts.qq : [];
    const wxList = Array.isArray(availableContacts?.wechat) ? availableContacts.wechat : [];
    if (qqDl) {
        qqDl.innerHTML = qqList
            .map((c) => `<option value="${esc(c.id)}">${esc(c.name)} (${esc(c.id)})</option>`)
            .join('');
    }
    if (wxDl) {
        wxDl.innerHTML = wxList
            .map((c) => `<option value="${esc(c.id)}">${esc(c.name)} (${esc(c.id)})</option>`)
            .join('');
    }
}
let memIdentityLinksReqSeq = 0;
let memIdentityLinksLastAutoLabel = '';
async function loadMemIdentityLinksPanel() {
    const listEl = memNode('memIdLinkList');
    if (!listEl)
        return;
    const bannerEl = memNode('memIdLinksOwnerBanner');
    const reqSeq = ++memIdentityLinksReqSeq;
    try {
        const r = await api('/api/memory-v2/identity-links');
        if (reqSeq !== memIdentityLinksReqSeq) {
            // 旧 GET 的绑定列表可能已过期，但联系人候选若尚未填充仍可安全补入
            if (r?.ok && r.availableContacts && !memIdentityLinksCache?.availableContacts) {
                memIdentityLinksCache = { ...(memIdentityLinksCache || {}), availableContacts: r.availableContacts };
                renderMemIdentityContactDatalists(r.availableContacts);
            }
            return;
        }
        if (!r?.ok) {
            if (bannerEl)
                bannerEl.textContent = `读取跨平台绑定关系失败：${r?.error || '请稍后重试'}`;
            return;
        }
        memIdentityLinksCache = r;
        renderMemIdentityLinksPanel(r);
        renderMemIdentityContactDatalists(r.availableContacts);
    }
    catch (err) {
        if (reqSeq !== memIdentityLinksReqSeq)
            return;
        if (bannerEl)
            bannerEl.textContent = `读取跨平台绑定关系失败：${err?.message ?? err}`;
    }
}
memNode('memIdLinkLabelInput')?.addEventListener('input', () => {
    memIdentityLinksLastAutoLabel = '';
});
for (const [inpId, plat] of [
    ['memIdLinkQqInput', 'qq'],
    ['memIdLinkWxInput', 'wechat'],
]) {
    memNode(inpId)?.addEventListener('change', (ev) => {
        const lblEl = memNode('memIdLinkLabelInput');
        if (!lblEl)
            return;
        const curLbl = lblEl.value.trim();
        if (curLbl && curLbl !== memIdentityLinksLastAutoLabel)
            return;
        const val = String(ev.target?.value || '').trim();
        if (!val)
            return;
        const list = memIdentityLinksCache?.availableContacts?.[plat] || [];
        const hit = list.find((c) => String(c.id) === val);
        const nextLabel = String(hit?.remark || hit?.nick || '').trim();
        if (nextLabel) {
            lblEl.value = nextLabel;
            memIdentityLinksLastAutoLabel = nextLabel;
        }
    });
}
memNode('memIdLinkAddBtn')?.addEventListener('click', async (ev) => {
    const btnEl = ev.currentTarget;
    const qqEl = memNode('memIdLinkQqInput');
    const wxEl = memNode('memIdLinkWxInput');
    const lblEl = memNode('memIdLinkLabelInput');
    const msgEl = memNode('memIdLinkStatusMsg');
    const qq = String(qqEl?.value || '').trim();
    const wechat = String(wxEl?.value || '').trim();
    const label = String(lblEl?.value || '').trim();
    if (!qq || !wechat) {
        if (msgEl)
            msgEl.textContent = '请同时填写 QQ 号与微信会话 ID / 备注';
        return;
    }
    const opSeq = ++memIdentityLinksReqSeq;
    if (btnEl)
        btnEl.disabled = true;
    try {
        const r = await api('/api/memory-v2/identity-links', 'POST', {
            action: 'upsert',
            item: { qq, wechat, label, enabled: true },
        });
        if (!r?.ok)
            throw new Error(r?.error || '保存失败');
        if (opSeq === memIdentityLinksReqSeq) {
            memIdentityLinksCache = {
                ...r,
                availableContacts: r.availableContacts || memIdentityLinksCache?.availableContacts,
            };
            renderMemIdentityLinksPanel(memIdentityLinksCache);
            if (qqEl)
                qqEl.value = '';
            if (wxEl)
                wxEl.value = '';
            if (lblEl)
                lblEl.value = '';
            memIdentityLinksLastAutoLabel = '';
            if (msgEl)
                msgEl.textContent = '已保存跨平台绑定并完成好感度双向同步';
            if (!memIdentityLinksCache?.availableContacts)
                void loadMemIdentityLinksPanel();
        }
        void refreshSqliteMemoryOverview();
    }
    catch (err) {
        if (msgEl)
            msgEl.textContent = '保存失败：' + (err?.message ?? err);
    }
    finally {
        if (btnEl)
            btnEl.disabled = false;
    }
});
memNode('memIdLinkList')?.addEventListener('click', async (ev) => {
    const editBtn = ev.target.closest('[data-id-link-edit]');
    if (editBtn) {
        const id = editBtn.getAttribute('data-id-link-edit');
        const found = (memIdentityLinksCache.links || []).find((x) => x.id === id);
        if (found) {
            const qqEl = memNode('memIdLinkQqInput');
            const wxEl = memNode('memIdLinkWxInput');
            const lblEl = memNode('memIdLinkLabelInput');
            if (qqEl)
                qqEl.value = found.qq || '';
            if (wxEl)
                wxEl.value = found.wechat || '';
            if (lblEl)
                lblEl.value = found.label || '';
            memIdentityLinksLastAutoLabel = '';
        }
        return;
    }
    const delBtn = ev.target.closest('[data-id-link-del]');
    if (delBtn) {
        const id = delBtn.getAttribute('data-id-link-del');
        const msgEl = memNode('memIdLinkStatusMsg');
        const opSeq = ++memIdentityLinksReqSeq;
        delBtn.disabled = true;
        try {
            const r = await api('/api/memory-v2/identity-links', 'POST', { action: 'delete', id });
            if (!r?.ok)
                throw new Error(r?.error || '解除失败');
            if (opSeq === memIdentityLinksReqSeq) {
                memIdentityLinksCache = {
                    ...r,
                    availableContacts: r.availableContacts || memIdentityLinksCache?.availableContacts,
                };
                renderMemIdentityLinksPanel(memIdentityLinksCache);
                if (msgEl)
                    msgEl.textContent = '已解除该跨平台绑定';
                if (!memIdentityLinksCache?.availableContacts)
                    void loadMemIdentityLinksPanel();
            }
            void refreshSqliteMemoryOverview();
        }
        catch (err) {
            if (msgEl)
                msgEl.textContent = '解除失败：' + (err?.message ?? err);
        }
        finally {
            delBtn.disabled = false;
        }
    }
});
let memLinkedGroupsCache = { linkedGroups: [], availableGroups: [] };
function resetMemLinkedGroupsForm() {
    const setVal = (id, v) => {
        const el = memNode(id);
        if (el)
            el.value = String(v);
    };
    const setChk = (id, v) => {
        const el = memNode(id);
        if (el)
            el.checked = Boolean(v);
    };
    setVal('memLgEditId', '');
    setVal('memLgSourceInput', '');
    setVal('memLgTargetInput', '');
    setVal('memLgDirectionSelect', 'both');
    setVal('memLgLabelInput', '');
    setVal('memLgMaxFactsInput', '3');
    setVal('memLgMaxCharsInput', '240');
    setVal('memLgCooldownInput', '30');
    setChk('memLgShareSlangChk', true);
    setChk('memLgIncludeRecentChk', false);
    setChk('memLgInheritLinksChk', true);
    setVal('memLgNotePrioritySelect', 'manual_only');
    setVal('memLgAliasesInput', '');
    const saveBtn = memNode('memLgSaveBtn');
    if (saveBtn)
        saveBtn.textContent = '保存联动规则';
    const rstBtn = memNode('memLgResetBtn');
    if (rstBtn)
        rstBtn.hidden = true;
}
function renderMemLinkedGroupsPanel(data) {
    const listEl = memNode('memLgList');
    if (!listEl)
        return;
    const rules = Array.isArray(data?.linkedGroups) ? data.linkedGroups : [];
    const avail = Array.isArray(data?.availableGroups) ? data.availableGroups : [];
    const unresolved = Array.isArray(data?.unresolved) ? data.unresolved : [];
    const candidates = Array.isArray(data?.candidateMatches) ? data.candidateMatches : [];
    const groupLabelMap = new Map(avail.map((g) => [g.scope, g.label]));
    const candBar = memNode('memLgCandidatesBar');
    if (candBar) {
        if (candidates.length) {
            candBar.hidden = false;
            candBar.innerHTML =
                '💡 发现双端同名好友候选（点击一键填入别名框）：' +
                    candidates
                        .slice(0, 6)
                        .map((c) => `<button type="button" class="small" style="margin:2px 4px" data-lg-cand-qq="${esc(c.qqUserId)}" data-lg-cand-wx="${esc(c.wxUserId)}" data-lg-cand-name="${esc(c.displayName)}">${esc(c.displayName)} (QQ:${esc(c.qqUserId)})</button>`)
                        .join('');
        }
        else {
            candBar.hidden = true;
            candBar.innerHTML = '';
        }
    }
    const dl = memNode('memLgGroupScopeDatalist');
    if (dl) {
        dl.innerHTML = avail
            .map((g) => `<option value="${esc(g.scope)}">${esc(g.label || g.scope)}</option>`)
            .join('');
    }
    const sumMeta = memNode('memLinkedGroupsSummaryMeta');
    if (sumMeta) {
        const activeCnt = rules.filter((r) => r.enabled !== false).length;
        sumMeta.textContent = rules.length
            ? `已配置 ${rules.length} 组（启用 ${activeCnt} 组）· 受控互通公开事实与黑话`
            : '按方向、条数与字符预算受控互通群聊事实与黑话';
    }
    if (!rules.length) {
        listEl.innerHTML =
            '<div class="meta">当前尚未配置跨平台联动群规则。填写上方两个群聊作用域即可开启群间记忆共享。</div>';
        return;
    }
    const dirArrow = (d) => d === 'source_to_target' ? '→ (单向)' : d === 'target_to_source' ? '← (单向)' : '↔ (双向)';
    listEl.innerHTML = rules
        .map((item) => {
        const srcText = groupLabelMap.get(item.sourceScope) || item.sourceScope;
        const dstText = groupLabelMap.get(item.targetScope) || item.targetScope;
        const badge = item.label ? `<span class="pill" style="margin-right:6px">${esc(item.label)}</span>` : '';
        const stateBadge = item.enabled !== false
            ? '<span class="pill" style="margin-right:6px">已启用</span>'
            : '<span class="pill" style="margin-right:6px;opacity:.65">已暂停</span>';
        const aliasCnt = Array.isArray(item.memberAliases) ? item.memberAliases.length : 0;
        const ruleUnres = unresolved.filter((u) => u.ruleId === item.id);
        const flags = [
            `最多 ${item.maxPeerFacts ?? 3} 条 / ${item.maxPeerChars ?? 240} 字`,
            `冷却 ${item.peerRepeatCooldownMin ?? 30}m`,
            item.shareSlang !== false ? '黑话互通' : '不传黑话',
            item.includePeerRecent ? '含近期原话' : '',
            item.inheritIdentityLinks !== false ? '继承同人绑定' : '',
            aliasCnt ? `成员别名 ${aliasCnt} 项` : '',
            ruleUnres.length ? `⚠️ 待解析微信ID(${ruleUnres.map((u) => u.wxUserId).join('/')})` : '',
        ]
            .filter(Boolean)
            .join(' · ');
        return (`<div class="row" style="justify-content:space-between;align-items:center;padding:8px 10px;border-radius:10px;background:var(--surface-2,rgba(127,127,127,.08));gap:8px;flex-wrap:wrap;${item.enabled === false ? 'opacity:.72' : ''}">` +
            `<div style="min-width:220px;flex:1">` +
            `<div>${stateBadge}${badge}<code>${esc(srcText)}</code> <b>${dirArrow(item.direction)}</b> <code>${esc(dstText)}</code></div>` +
            `<div class="meta" style="margin-top:3px">${esc(flags)}</div>` +
            `</div>` +
            `<div class="row" style="gap:6px;flex:0 0 auto">` +
            `<button type="button" class="small" data-lg-toggle="${esc(item.id)}">${item.enabled === false ? '启用' : '暂停'}</button>` +
            `<button type="button" class="small" data-lg-edit="${esc(item.id)}">编辑</button>` +
            `<button type="button" class="small is-subtle-danger" data-lg-del="${esc(item.id)}">删除</button>` +
            `</div>` +
            `</div>`);
    })
        .join('');
}
async function loadMemLinkedGroupsPanel() {
    if (!memNode('memLgList'))
        return;
    try {
        const r = await api('/api/memory-v2/linked-groups');
        if (!r?.ok)
            return;
        memLinkedGroupsCache = r;
        renderMemLinkedGroupsPanel(r);
    }
    catch {
        globalThis.noteFallback?.('memory-audit-wiki:fallback:loadMemLinkedGroupsPanel.api');
    }
}
memNode('memLinkedGroupsDetails')?.addEventListener('toggle', (ev) => {
    if (ev.currentTarget?.open)
        void loadMemLinkedGroupsPanel();
});
memNode('memLgResetBtn')?.addEventListener('click', () => {
    resetMemLinkedGroupsForm();
    const msgEl = memNode('memLgStatusMsg');
    if (msgEl)
        msgEl.textContent = '';
});
memNode('memLgSaveBtn')?.addEventListener('click', async () => {
    const msgEl = memNode('memLgStatusMsg');
    const editId = String(memNode('memLgEditId')?.value || '').trim();
    const sourceScope = String(memNode('memLgSourceInput')?.value || '').trim();
    const targetScope = String(memNode('memLgTargetInput')?.value || '').trim();
    if (!sourceScope || !targetScope) {
        if (msgEl)
            msgEl.textContent = '请同时填写源群与目标群作用域';
        return;
    }
    const existing = editId ? (memLinkedGroupsCache.linkedGroups || []).find((x) => x.id === editId) : null;
    const item = {
        ...(editId ? { id: editId } : {}),
        enabled: existing ? existing.enabled !== false : true,
        label: String(memNode('memLgLabelInput')?.value || '').trim(),
        sourceScope,
        targetScope,
        direction: String(memNode('memLgDirectionSelect')?.value || 'both'),
        maxPeerFacts: Number(memNode('memLgMaxFactsInput')?.value) || 3,
        maxPeerChars: Number(memNode('memLgMaxCharsInput')?.value) || 240,
        peerRepeatCooldownMin: Number(memNode('memLgCooldownInput')?.value ?? 30),
        shareSlang: memNode('memLgShareSlangChk')?.checked !== false,
        includePeerRecent: Boolean(memNode('memLgIncludeRecentChk')?.checked),
        inheritIdentityLinks: memNode('memLgInheritLinksChk')?.checked !== false,
        aliasNotePriority: String(memNode('memLgNotePrioritySelect')?.value || 'manual_only'),
        memberAliases: parseMemLgAliasesText(memNode('memLgAliasesInput')?.value || ''),
    };
    try {
        const r = await api('/api/memory-v2/linked-groups', 'POST', { action: 'upsert', item });
        if (!r?.ok)
            throw new Error(r?.error || '保存失败');
        memLinkedGroupsCache = r;
        renderMemLinkedGroupsPanel(r);
        resetMemLinkedGroupsForm();
        if (msgEl)
            msgEl.textContent = '✅ 联动群记忆共享规则已保存并热生效';
    }
    catch (err) {
        if (msgEl)
            msgEl.textContent = '保存失败：' + (err?.message ?? err);
    }
});
memNode('memLgList')?.addEventListener('click', async (ev) => {
    const msgEl = memNode('memLgStatusMsg');
    const toggleBtn = ev.target.closest('[data-lg-toggle]');
    if (toggleBtn) {
        const id = toggleBtn.getAttribute('data-lg-toggle');
        try {
            const r = await api('/api/memory-v2/linked-groups', 'POST', { action: 'toggle', id });
            if (!r?.ok)
                throw new Error(r?.error || '切换失败');
            memLinkedGroupsCache = r;
            renderMemLinkedGroupsPanel(r);
            if (msgEl)
                msgEl.textContent = '已更新联动规则启用状态';
        }
        catch (err) {
            if (msgEl)
                msgEl.textContent = '切换失败：' + (err?.message ?? err);
        }
        return;
    }
    const editBtn = ev.target.closest('[data-lg-edit]');
    if (editBtn) {
        const id = editBtn.getAttribute('data-lg-edit');
        const found = (memLinkedGroupsCache.linkedGroups || []).find((x) => x.id === id);
        if (found) {
            const setVal = (eid, v) => {
                const el = memNode(eid);
                if (el)
                    el.value = String(v ?? '');
            };
            const setChk = (eid, v) => {
                const el = memNode(eid);
                if (el)
                    el.checked = Boolean(v);
            };
            setVal('memLgEditId', found.id);
            setVal('memLgSourceInput', found.sourceScope);
            setVal('memLgTargetInput', found.targetScope);
            setVal('memLgDirectionSelect', found.direction || 'both');
            setVal('memLgLabelInput', found.label || '');
            setVal('memLgMaxFactsInput', found.maxPeerFacts ?? 3);
            setVal('memLgMaxCharsInput', found.maxPeerChars ?? 240);
            setVal('memLgCooldownInput', found.peerRepeatCooldownMin ?? 30);
            setChk('memLgShareSlangChk', found.shareSlang !== false);
            setChk('memLgIncludeRecentChk', Boolean(found.includePeerRecent));
            setChk('memLgInheritLinksChk', found.inheritIdentityLinks !== false);
            setVal('memLgNotePrioritySelect', found.aliasNotePriority || 'manual_only');
            setVal('memLgAliasesInput', formatMemLgAliasesText(found.memberAliases));
            const saveBtn = memNode('memLgSaveBtn');
            if (saveBtn)
                saveBtn.textContent = '更新联动规则';
            const rstBtn = memNode('memLgResetBtn');
            if (rstBtn)
                rstBtn.hidden = false;
            if (msgEl)
                msgEl.textContent = '正在编辑规则：' + (found.label || `${found.sourceScope} ↔ ${found.targetScope}`);
        }
        return;
    }
    const delBtn = ev.target.closest('[data-lg-del]');
    if (delBtn) {
        const id = delBtn.getAttribute('data-lg-del');
        try {
            const r = await api('/api/memory-v2/linked-groups', 'POST', { action: 'delete', id });
            if (!r?.ok)
                throw new Error(r?.error || '删除失败');
            memLinkedGroupsCache = r;
            renderMemLinkedGroupsPanel(r);
            if (String(memNode('memLgEditId')?.value || '') === id)
                resetMemLinkedGroupsForm();
            if (msgEl)
                msgEl.textContent = '已删除该联动群规则';
        }
        catch (err) {
            if (msgEl)
                msgEl.textContent = '删除失败：' + (err?.message ?? err);
        }
    }
});
memNode('memLgCandidatesBar')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-lg-cand-qq]');
    if (!btn)
        return;
    const ta = memNode('memLgAliasesInput');
    if (!ta)
        return;
    const line = `${btn.getAttribute('data-lg-cand-qq')},${btn.getAttribute('data-lg-cand-wx')},${btn.getAttribute('data-lg-cand-name')}`;
    ta.value = ta.value.trim() ? `${ta.value.trim()}\n${line}` : line;
});
