// ── 长期记忆 Dock：主栏保留 5 个高频视图，排障与透视类工具收进「更多」液态玻璃弹出菜单 ──
var MEM_MORE_TABS = new Set(['conflicts', 'recalls', 'wiki', 'events', 'dlq']);
/** 根据当前视图同步「更多」按钮的选中态与标签文案 */
function syncMemMoreTabState(tab) {
    const moreBtn = memNode('memTabMore');
    const label = memNode('memTabMoreLabel');
    if (!moreBtn)
        return;
    const inMore = MEM_MORE_TABS.has(tab);
    moreBtn.classList.toggle('is-active', inMore);
    moreBtn.setAttribute('aria-selected', inMore ? 'true' : 'false');
    if (label) {
        const item = inMore
            ? document.querySelector(`#memMoreMenu [data-mem-top="${tab}"], [data-mem-top="${tab}"].mem-more-item`)
            : null;
        const text = item
            ? Array.from(item.childNodes || [])
                .filter((n) => n.nodeType === 3)
                .map((n) => n.textContent)
                .join('')
                .trim()
            : '';
        label.textContent = text || '更多';
    }
}
/** 「更多」按钮角标：冲突或死信积压时亮起琥珀小圆点 */
function syncMemMoreBadge() {
    const dot = memNode('memTabMoreDot');
    if (!dot)
        return;
    const num = (id) => Number(String(memNode(id)?.textContent || '0').replace(/[^\d]/g, '')) || 0;
    dot.hidden = !(num('memTabConflictsCnt') > 0 || num('memTabDlqCnt') > 0);
}
/** 展开 / 收起「更多」弹出菜单，锚定在按钮正上方（Dock 在底部）或正下方 */
function toggleMemMoreMenu(force) {
    const menu = memNode('memMoreMenu');
    const moreBtn = memNode('memTabMore');
    if (!menu || !moreBtn)
        return;
    const open = typeof force === 'boolean' ? force : menu.hidden;
    if (!open) {
        if (menu.hidden)
            return;
        menu.classList.remove('is-open');
        moreBtn.setAttribute('aria-expanded', 'false');
        menu.hidden = true;
        return;
    }
    if (menu.parentElement !== document.body)
        document.body.appendChild(menu);
    syncMemMoreBadge();
    menu.hidden = false;
    const r = moreBtn.getBoundingClientRect();
    const mw = menu.offsetWidth || 220;
    const mh = menu.offsetHeight || 240;
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    const left = Math.max(8, Math.min(vw - mw - 8, r.left + r.width / 2 - mw / 2));
    const placeAbove = r.top - mh - 12 > 8 && r.top > vh / 2;
    const top = placeAbove ? r.top - mh - 12 : Math.min(vh - mh - 8, r.bottom + 10);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    menu.dataset.side = placeAbove ? 'above' : 'below';
    menu.style.setProperty('--mem-more-origin-x', `${Math.round(r.left + r.width / 2 - left)}px`);
    moreBtn.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => menu.classList.add('is-open'));
    const active = menu.querySelector('.mem-more-item.is-active') ||
        menu.querySelector('.mem-more-item');
    active?.focus?.({ preventScroll: true });
}
window.toggleMemMoreMenu = toggleMemMoreMenu;
(function initMemMoreMenu() {
    const moreBtn = memNode('memTabMore');
    const menu = memNode('memMoreMenu');
    if (!moreBtn || !menu)
        return;
    moreBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        toggleMemMoreMenu();
    });
    document.addEventListener('pointerdown', (ev) => {
        if (menu.hidden)
            return;
        if (menu.contains(ev.target) || moreBtn.contains(ev.target))
            return;
        toggleMemMoreMenu(false);
    }, true);
    document.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape' && !menu.hidden) {
            toggleMemMoreMenu(false);
            moreBtn.focus?.();
        }
    });
    window.addEventListener('resize', () => toggleMemMoreMenu(false));
    document.addEventListener('scroll', (ev) => {
        if (menu.hidden || menu.contains(ev.target))
            return;
        toggleMemMoreMenu(false);
    }, { passive: true, capture: true });
    menu.addEventListener('keydown', (ev) => {
        if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp')
            return;
        const list = Array.from(menu.querySelectorAll('.mem-more-item'));
        const idx = list.indexOf(document.activeElement);
        const next = list[(idx + (ev.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length];
        ev.preventDefault();
        next?.focus?.();
    });
    if (typeof MutationObserver === 'function') {
        new MutationObserver(syncMemMoreBadge).observe(menu, {
            subtree: true,
            childList: true,
            characterData: true,
        });
    }
    syncMemMoreBadge();
    syncMemMoreTabState(memUiState.topTab || 'starmap');
})();
function bindMemberManagement({ prof, isPrivProf, dmGroupId }) {
    const runMemberConsolidate = async (btn, targetGroupId, scopeTitle, forceOverwrite) => {
        if (!btn || btn.disabled)
            return;
        const prevText = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'AI 深度整理中…';
        try {
            const r = await api('/api/memory-v2/member-consolidate', 'POST', {
                groupId: targetGroupId,
                userId: prof.userId,
                forceOverwrite: Boolean(forceOverwrite),
            });
            if (r?.ok) {
                const parts = [];
                if (r.relationUpdated)
                    parts.push('关系已更新');
                if (r.summaryUpdated)
                    parts.push('摘要已更新');
                if (r.aliasesAdded)
                    parts.push(`别名 +${r.aliasesAdded}`);
                if (r.tagsAdded)
                    parts.push(`标签 +${r.tagsAdded}`);
                if (r.dirtyTagsRemoved)
                    parts.push(`清脏词 -${r.dirtyTagsRemoved}`);
                if (r.factsAdded)
                    parts.push(`事实 +${r.factsAdded}`);
                if (r.jokesAdded)
                    parts.push(`梗 +${r.jokesAdded}`);
                if (r.relationsAdded)
                    parts.push(`关系网 +${r.relationsAdded}`);
                const modeLabel = r.mode === 'llm' ? 'AI 深度归纳' : '本地增强规则';
                const isDmTarget = isMemPrivate(targetGroupId);
                const emptyHint = r.noEvents
                    ? isDmTarget
                        ? '暂无私聊互动记录'
                        : '暂无近期发言记录'
                    : '画像已是最新';
                const detail = parts.length ? parts.join(' · ') : emptyHint;
                const fallbackTip = r.llmFallbackReason
                    ? `（AI 通道暂不可用，已回退规则：${r.llmFallbackReason.slice(0, 42)}）`
                    : '';
                showConsoleToast(r.warning || `⚡ ${scopeTitle}整理完成（${modeLabel}）：${detail}${fallbackTip}`);
                if (memUiState.selectedKey !== profileKey(prof)) {
                    void refreshSqliteMemoryOverview({ skipDetailRender: true });
                    return;
                }
                memUiState.memberDetail = null;
                await refreshSqliteMemoryOverview({ skipDetailRender: true });
                if (typeof fetchSelectedMemberDetail === 'function') {
                    await fetchSelectedMemberDetail(prof);
                }
            }
            else {
                showConsoleToast('⚠️ ' + (r?.error || '请先保存一次该成员档案后再执行整理'));
            }
        }
        finally {
            if (btn.isConnected) {
                btn.disabled = false;
                btn.textContent = prevText;
            }
        }
    };
    const consBtn = memNode('memConsolidateBtn');
    consBtn?.addEventListener('click', (ev) => void runMemberConsolidate(consBtn, prof.groupId, isPrivProf ? '私聊画像' : '群聊画像', ev?.shiftKey));
    const consDmBtn = memNode('memConsolidateDmBtn');
    consDmBtn?.addEventListener('click', (ev) => void runMemberConsolidate(consDmBtn, dmGroupId, '私聊画像', ev?.shiftKey));
    const delBtn = memNode('memDeleteProfileBtn');
    delBtn?.addEventListener('click', async () => {
        if (delBtn.dataset.armed !== '1') {
            delBtn.dataset.armed = '1';
            delBtn.textContent = '⚠ 再次点击确认删除';
            setTimeout(() => {
                if (delBtn.isConnected) {
                    delBtn.dataset.armed = '';
                    delBtn.textContent = '🗑 删除档案';
                }
            }, 3000);
            return;
        }
        const scopes = Array.isArray(prof._scopes) && prof._scopes.length > 1
            ? prof._scopes.map((s) => ({ groupId: s.groupId, userId: s.userId || prof.userId }))
            : [{ groupId: prof.groupId, userId: prof.userId }];
        const r = await api('/api/memory-v2/profile-delete', 'POST', {
            groupId: prof.groupId,
            userId: prof.userId,
            scopes,
            cascade: true,
        });
        if (r?.ok || r?.deletedRow) {
            showConsoleToast(r.ok
                ? `🗑 已删除该成员档案与关联记忆（${scopes.length} 个作用域）`
                : '⚠️ 档案已删除，但未能保存好友隐藏状态');
            if (memUiState.selectedKey === profileKey(prof))
                selectMemoryProfile('');
            void refreshSqliteMemoryOverview({ force: true });
        }
        else {
            showConsoleToast(r?.error || '⚠️ 删除未生效或档案已不存在');
        }
    });
}
function bindMemberAffection(prof, reloadMember) {
    const affSl = memNode('memEditAffSlider');
    const affIn = memNode('memEditAffInput');
    const affLk = memNode('memEditAffLocked');
    const syncDetailAffPreview = (val) => {
        const num = Math.min(100, Math.max(-20, Math.round((Number(val) || 0) * 10) / 10));
        const stObj = resolveAffectionStageUi(num);
        const badgeEl = memNode('memDetailAffBadge');
        const hintEl = memNode('memDetailAffHint');
        const fillEl = memNode('memDetailAffBarFill');
        if (badgeEl)
            badgeEl.innerHTML = renderAffectionBadgeHtml(num, Boolean(affLk?.checked), true);
        if (hintEl)
            hintEl.textContent = stObj.hint;
        if (fillEl) {
            fillEl.style.width = `${computeAffBarPctUi(num)}%`;
            fillEl.style.background = stObj.color;
        }
    };
    affSl?.addEventListener('input', () => {
        if (affIn)
            affIn.value = affSl.value;
        syncDetailAffPreview(affSl.value);
    });
    affIn?.addEventListener('input', () => {
        if (affSl)
            affSl.value = affIn.value;
        syncDetailAffPreview(affIn.value);
    });
    affLk?.addEventListener('change', () => {
        syncDetailAffPreview(affIn ? affIn.value : prof.affinity);
    });
    memNode('memSaveAffQuickBtn')?.addEventListener('click', async function () {
        this.disabled = true;
        try {
            const score = Number(memNode('memEditAffInput')?.value ?? prof.affinity);
            const trustVal = Number(memNode('memEditTrustInput')?.value ?? prof.trust ?? 0);
            const intimacyVal = Number(memNode('memEditIntimacyInput')?.value ??
                prof.intimacy ??
                0);
            const locked = Boolean(memNode('memEditAffLocked')?.checked);
            const note = memNode('memEditAffNote')?.value?.trim() || '';
            const r = await api('/api/memory-v2/affection/set', 'POST', {
                groupId: prof.groupId,
                userId: prof.userId,
                nickname: prof.nickname,
                affinity: score,
                trust: trustVal,
                intimacy: intimacyVal,
                locked,
                note,
                reason: note || '画像页手动调整好感',
            });
            if (r?.ok) {
                showConsoleToast(`💗 已更新好感度为 ${r.afterScore}（信任 ${r.trust ?? trustVal} / 亲密 ${r.intimacy ?? intimacyVal}）【${r.stage?.label || ''}】${r.locked ? ' 🔒已锁定' : ''}`);
                reloadMember();
            }
            else {
                showConsoleToast('❌ ' + (r?.error || '保存好感度失败'));
            }
        }
        finally {
            this.disabled = false;
        }
    });
    memNode('memClearImprintBtn')?.addEventListener('click', async function () {
        this.disabled = true;
        try {
            const r = await api('/api/memory-v2/affection/set', 'POST', {
                groupId: prof.groupId,
                userId: prof.userId,
                nickname: prof.nickname,
                clearImprint: true,
                reason: '控制台手动清除情绪烙印',
            });
            if (r?.ok) {
                showConsoleToast('🧹 已清除当前短时情绪烙印');
                reloadMember();
            }
            else {
                showConsoleToast('❌ ' + (r?.error || '清除失败'));
            }
        }
        finally {
            this.disabled = false;
        }
    });
    memNode('memEvalAffBtn')?.addEventListener('click', async function () {
        this.disabled = true;
        const orig = this.textContent;
        this.textContent = '⏳ 评估中…';
        try {
            const r = await api('/api/memory-v2/affection/eval', 'POST', {
                groupId: prof.groupId,
                userId: prof.userId,
            });
            if (r?.ok && r.result) {
                const sign = (r.result.appliedDelta || 0) > 0 ? '+' : '';
                const dampTip = r.result.damped && r.result.damperNote ? `（${r.result.damperNote}）` : '';
                showConsoleToast(`✨ AI 评估完成：${r.result.beforeScore} → ${r.result.afterScore} (${sign}${r.result.appliedDelta || 0})${dampTip} · ${r.evaluation?.reason || ''}`);
                reloadMember();
            }
            else {
                showConsoleToast('⚠️ ' + (r?.error || '评估未完成'));
            }
        }
        finally {
            this.disabled = false;
            this.textContent = orig;
        }
    });
}
function bindMemberJokes(prof) {
    memNode('memJokesList')?.addEventListener('click', async (ev) => {
        const btn = ev.target?.closest?.('[data-joke-archive], [data-joke-rm]');
        if (!btn || btn.disabled)
            return;
        const idx = Number(btn.dataset.jokeArchive ?? btn.dataset.jokeRm);
        if (!Number.isInteger(idx) || idx < 0 || idx >= memUiState.draftJokes.length)
            return;
        btn.disabled = true;
        const archivedItem = memUiState.draftJokes[idx];
        const nextJokes = memUiState.draftJokes.filter((_, i) => i !== idx);
        const curArch = Array.isArray(memUiState.draftArchivedJokes) ? memUiState.draftArchivedJokes : [];
        const nextArchived = [archivedItem, ...curArch.filter((x) => x !== archivedItem)];
        try {
            await persistDraftJokesAndRefresh(prof, nextJokes, '📦 已归档共同梗，可在「关系与归档」中恢复', nextArchived);
        }
        finally {
            if (btn.isConnected)
                btn.disabled = false;
        }
    });
    const addJokeFromInput = async () => {
        const inp = memNode('memNewJokeInput');
        const addBtn = memNode('memAddJokeBtn');
        const v = inp?.value?.trim().slice(0, 60);
        if (!v)
            return;
        if (memUiState.draftJokes.includes(v)) {
            if (inp)
                inp.value = '';
            return;
        }
        if (addBtn)
            addBtn.disabled = true;
        try {
            const nextJokes = [...memUiState.draftJokes, v];
            const curArch = Array.isArray(memUiState.draftArchivedJokes) ? memUiState.draftArchivedJokes : [];
            const nextArchived = curArch.includes(v) ? curArch.filter((x) => x !== v) : undefined;
            const ok = await persistDraftJokesAndRefresh(prof, nextJokes, '已添加共同梗并保存', nextArchived);
            if (ok && inp)
                inp.value = '';
        }
        finally {
            if (addBtn)
                addBtn.disabled = false;
        }
    };
    memNode('memAddJokeBtn')?.addEventListener('click', () => {
        void addJokeFromInput();
    });
    memNode('memNewJokeInput')?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
            ev.preventDefault();
            void addJokeFromInput();
        }
    });
}
function drawStarNodes({ ctx, isDark, nowMs }, nodeDrawList, scale) {
    for (const item of nodeDrawList) {
        const { nd, isHovered, isSelected, isSearchHit, dimmed, dimWeight } = item;
        const baseColor = starmapNodeColor(nd, isDark);
        const fullAlpha = Math.min(1, Math.max(0.48, Number(nd.brightness) || 0.88));
        const alpha = fullAlpha - (fullAlpha - 0.18) * (dimWeight || 0);
        const focused = isSelected || isHovered;
        const springMult = Number.isFinite(nd._renderScale) ? nd._renderScale : isSelected ? 1.26 : isHovered ? 1.16 : 1;
        const r = Math.max(2.5, (Number(nd.radius) || 6) * springMult);
        ctx.save();
        ctx.globalAlpha = alpha;
        // 柔和恒星光晕
        if (!dimmed || isSearchHit) {
            const glowR = r * (nd.type === 'group' ? 2.85 : nd.isOwner ? 2.75 : isSelected ? 2.6 : 2.25);
            const grad = ctx.createRadialGradient(nd.x, nd.y, r * 0.22, nd.x, nd.y, glowR);
            grad.addColorStop(0, baseColor);
            grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
            ctx.save();
            ctx.globalAlpha = alpha * (focused ? 0.62 : 0.46);
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(nd.x, nd.y, glowR, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
        if (nd.type === 'member') {
            const avatarImg = r * scale >= 6.2 ? ensureStarmapAvatarImage(memAvatarUid(nd.userId, nd)) : null;
            if (avatarImg) {
                ctx.save();
                ctx.beginPath();
                ctx.arc(nd.x, nd.y, r, 0, Math.PI * 2);
                ctx.closePath();
                ctx.clip();
                ctx.drawImage(avatarImg, nd.x - r, nd.y - r, r * 2, r * 2);
                ctx.restore();
            }
            else {
                ctx.fillStyle = baseColor;
                ctx.beginPath();
                ctx.arc(nd.x, nd.y, r, 0, Math.PI * 2);
                ctx.fill();
                if (r >= 7.5) {
                    const initChar = String(nd.label || nd.userId || '?')
                        .trim()
                        .slice(0, 1)
                        .toUpperCase();
                    ctx.font = `600 ${Math.round(r * 0.92)}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.fillStyle = '#ffffff';
                    ctx.fillText(initChar, nd.x, nd.y + 0.5);
                }
            }
            // 六阶好感度外环 + 主人双金环
            ctx.lineWidth = nd.isOwner ? 2.6 : 2.05;
            ctx.strokeStyle = baseColor;
            ctx.beginPath();
            ctx.arc(nd.x, nd.y, r + 0.8, 0, Math.PI * 2);
            ctx.stroke();
            if (nd.isOwner) {
                ctx.save();
                ctx.setLineDash([3, 2.5]);
                ctx.lineWidth = 1.3;
                ctx.strokeStyle = '#fde68a';
                ctx.beginPath();
                ctx.arc(nd.x, nd.y, r + 4.2, 0, Math.PI * 2);
                ctx.stroke();
                ctx.restore();
                ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText('👑', nd.x, nd.y - r - 4);
            }
        }
        else if (nd.type === 'group') {
            ctx.fillStyle = baseColor;
            ctx.beginPath();
            ctx.arc(nd.x, nd.y, r, 0, Math.PI * 2);
            ctx.fill();
            ctx.lineWidth = 2.1;
            ctx.strokeStyle = '#fef3c7';
            ctx.stroke();
            ctx.font = `${Math.max(11, Math.round(r * 0.88))}px -apple-system, BlinkMacSystemFont, sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(nd.groupId === 'global' ? '🌐' : '🐾', nd.x, nd.y + 0.5);
        }
        else if (nd.type === 'fact' && (Number(nd.importance) || 3) >= 5) {
            ctx.fillStyle = baseColor;
            drawStarmapDiamond(ctx, nd.x, nd.y, r);
            ctx.fill();
        }
        else if (nd.type === 'wiki') {
            ctx.fillStyle = baseColor;
            const s = r * 1.65;
            ctx.beginPath();
            if (typeof ctx.roundRect === 'function') {
                ctx.roundRect(nd.x - s * 0.5, nd.y - s * 0.5, s, s, 3.5);
            }
            else {
                ctx.rect(nd.x - s * 0.5, nd.y - s * 0.5, s, s);
            }
            ctx.fill();
        }
        else {
            ctx.fillStyle = baseColor;
            ctx.beginPath();
            ctx.arc(nd.x, nd.y, r, 0, Math.PI * 2);
            ctx.fill();
            if (nd.noInject) {
                ctx.lineWidth = 1.4;
                ctx.strokeStyle = '#e0e7ff';
                ctx.stroke();
            }
        }
        if (focused || isSearchHit) {
            const selR = r + (nd.isOwner ? 6.2 : 3.8);
            ctx.lineWidth = isSelected ? 2.2 : 1.6;
            ctx.strokeStyle = isSearchHit ? '#f59e0b' : isDark ? '#ffffff' : '#2563eb';
            ctx.beginPath();
            ctx.arc(nd.x, nd.y, selR, 0, Math.PI * 2);
            ctx.stroke();
            if (isSelected) {
                ctx.save();
                const rot = (nowMs * 0.0012) % (Math.PI * 2);
                ctx.translate(nd.x, nd.y);
                ctx.rotate(rot);
                ctx.setLineDash([4.5, 4.5]);
                ctx.lineWidth = 1.25;
                ctx.strokeStyle = baseColor;
                ctx.beginPath();
                ctx.arc(0, 0, selR + 4.2, 0, Math.PI * 2);
                ctx.stroke();
                ctx.restore();
            }
        }
        ctx.restore();
    }
}
function drawStarLabels({ ctx, isDark }, nodeDrawList, scale, edgeLabelCandidates) {
    // 4. 独立标签碰撞避让层（深空高对比星辰白字 + 宇宙墨蓝描边）
    const placedLabelBoxes = [];
    const tryReserveLabelBox = (cx, bottomY, textW, textH, force = false) => {
        const padX = 4 / Math.max(0.4, scale);
        const padY = 2.5 / Math.max(0.4, scale);
        const box = {
            x1: cx - textW * 0.5 - padX,
            y1: bottomY - textH - padY,
            x2: cx + textW * 0.5 + padX,
            y2: bottomY + padY,
        };
        if (!force) {
            for (const prev of placedLabelBoxes) {
                if (box.x1 < prev.x2 && box.x2 > prev.x1 && box.y1 < prev.y2 && box.y2 > prev.y1) {
                    return false;
                }
            }
        }
        placedLabelBoxes.push(box);
        return true;
    };
    const paintLabels = () => {
        const nodeLabelCandidates = [];
        for (const item of nodeDrawList) {
            const { nd, isHovered, isSelected, isSearchHit, dimmed } = item;
            if (!nd.label)
                continue;
            const isCoreMember = nd.type === 'member' && (nd.isOwner || (Number(nd.affinity) || 0) >= 35 || (Number(nd.msgCount) || 0) >= 12);
            const showLabel = nd.type === 'group' ||
                isHovered ||
                isSelected ||
                isSearchHit ||
                isCoreMember ||
                (nd.type === 'member' && scale >= 0.84) ||
                ((nd.type === 'fact' || nd.type === 'wiki') && scale >= 1.35 && !dimmed);
            if (!showLabel)
                continue;
            const isFocused = isHovered || isSelected || isSearchHit;
            const prio = isFocused
                ? 4000
                : nd.type === 'group'
                    ? 3000
                    : nd.type === 'member'
                        ? (nd.isOwner ? 2000 : 1000) +
                            Math.max(0, Number(nd.affinity) || 0) * 5 +
                            Math.min(200, Number(nd.msgCount) || 0)
                        : 100;
            const baseR = Number(nd.radius) || 6;
            const curMult = Number.isFinite(nd._renderScale) ? nd._renderScale : isHovered || isSelected ? 1.22 : 1;
            nodeLabelCandidates.push({
                nd,
                isFocused,
                dimmed,
                prio,
                baseR,
                r: baseR * curMult,
            });
        }
        return nodeLabelCandidates;
    };
    const nodeLabelCandidates = paintLabels();
    nodeLabelCandidates.sort((a, b) => b.prio - a.prio);
    for (const item of nodeLabelCandidates) {
        const { nd, isFocused, dimmed, baseR, r } = item;
        ctx.save();
        ctx.font = `${nd.type === 'group' ? '600 12px' : isFocused ? '600 11.5px' : '500 11px'} -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        const lbl = nd.label.length > 16 ? `${nd.label.slice(0, 15)}…` : nd.label;
        const reserveTy = nd.y + baseR + 13.5;
        const ty = nd.y + r + 13.5;
        const tw = ctx.measureText(lbl).width;
        const th = nd.type === 'group' ? 12 : 11;
        if (!tryReserveLabelBox(nd.x, reserveTy, tw, th, isFocused || nd.type === 'group')) {
            ctx.restore();
            continue;
        }
        ctx.lineWidth = 3.1;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = isDark ? 'rgba(4, 7, 20, 0.92)' : 'rgba(255, 255, 255, 0.94)';
        ctx.strokeText(lbl, nd.x, ty);
        ctx.fillStyle = dimmed
            ? isDark
                ? 'rgba(148, 163, 184, 0.42)'
                : 'rgba(100, 116, 139, 0.45)'
            : isDark
                ? isFocused
                    ? '#ffffff'
                    : nd.type === 'group'
                        ? '#fef3c7'
                        : '#f1f5f9'
                : isFocused
                    ? '#020617'
                    : nd.type === 'group'
                        ? '#92400e'
                        : '#0f172a';
        ctx.fillText(lbl, nd.x, ty);
        ctx.restore();
    }
    edgeLabelCandidates.sort((a, b) => Number(b.isFocusEdge) - Number(a.isFocusEdge));
    for (const el of edgeLabelCandidates) {
        ctx.save();
        ctx.font = '10.5px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        const ty = el.my - 4;
        const tw = ctx.measureText(el.label).width;
        if (!tryReserveLabelBox(el.mx, ty, tw, 11, false)) {
            ctx.restore();
            continue;
        }
        ctx.lineWidth = 2.8;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = isDark ? 'rgba(4, 7, 20, 0.92)' : 'rgba(255, 255, 255, 0.94)';
        ctx.strokeText(el.label, el.mx, ty);
        ctx.fillStyle = isDark
            ? el.kind === 'shared_topic'
                ? '#e9d5ff'
                : '#fbcfe8'
            : el.kind === 'shared_topic'
                ? '#6d28d9'
                : '#be185d';
        ctx.fillText(el.label, el.mx, ty);
        ctx.restore();
    }
}
