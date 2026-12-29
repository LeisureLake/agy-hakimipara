const memUiState = {
  topTab: 'starmap',
  filter: 'all',
  search: '',
  groupId: '',
  sort: 'affinity',
  selectedKey: '',
  innerTab: 'profile',
  tracesSubTab: 'recall',
  previewMode: 'both',
  factsQuery: '',
  factsCat: '',
  selectedGroupScope: 'global',
  eventsGroup: '',
  affStageFilter: '',
  affLockedOnly: false,
  affGroupId: '',
  affSearch: '',
  affData: null,
  draftTags: [],
  draftAliases: [],
  draftJokes: [],
  draftArchivedJokes: [],
  memberDetail: null,
  groupDetail: null,
  conflicts: [],
  overview: null,
  animateNextDetail: false,
  animateSubOnly: false,
  animateNextGroup: false,
  detailReqSeq: 0,
  pendingDetailKey: '',
  groupReqSeq: 0,
};
function animateMemPane(paneEl, subOnly = false) {
  if (!paneEl || typeof staggerRevealCards !== 'function') return;
  const subCards = Array.from(paneEl.querySelectorAll('.mem-sub-section, .mem-glass-card'));
  const targets = subOnly ? subCards : [paneEl, ...subCards];
  staggerRevealCards(targets, { baseDelay: 0, stepMs: 50, maxDelay: 250, sortVisual: false });
}
function getFilteredMemProfiles() {
  const rawProfs = Array.isArray(memUiState.overview?.profiles) ? memUiState.overview.profiles : [];
  const selected = normalizeMemGroupId(memUiState.groupId);
  const filter = memUiState.filter;
  // 先匹配原始作用域，再按同人合并，避免从微信结果打开或编辑 QQ 档案。
  const matching = rawProfs.filter((p) => {
    const gid = normalizeMemGroupId(p.groupId);
    if (selected && gid !== selected) return false;
    const wc = isMemWechat(p);
    const priv = isMemPrivate(gid);
    if (filter === 'friends') return !wc && (priv || p.isFriend);
    if (filter === 'wechat_friends') return wc && (priv || p.isFriend);
    if (filter === 'qq_groups') return gid && !wc && !priv;
    if (filter === 'wechat_groups') return gid && wc && !priv;
    if (filter === 'dm') return Boolean(p.hasDm);
    return true;
  });
  const baseList = selected ? matching : mergeProfilesByUser(matching, ['friends', 'wechat_friends', 'dm'].includes(filter));
  const q = memUiState.search.trim().toLowerCase();
  const filtered = baseList.filter((p) => {
    if (memUiState.filter === 'summary' && !String(p.summary || p.dmSummary || '').trim()) return false;
    if (memUiState.filter === 'tags' && !(Array.isArray(p.tags) && p.tags.length > 0)) return false;
    if (q) {
      const hay =
        `${p.remark || ''} ${p.nickname || ''} ${p.qqNickname || ''} ${p.userId || ''} ${p.groupId || ''} ${p.groupName || ''} ${p._mergedScopeLabel || ''} ${p.summary || ''} ${p.dmSummary || ''} ${(p.tags || []).join(' ')} ${(p.aliases || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  filtered.sort((a, b) => {
    if (memUiState.sort === 'recent') return (Number(b.lastSeenAt) || 0) - (Number(a.lastSeenAt) || 0);
    if (memUiState.sort === 'messages') return (Number(b.msgCount) || 0) - (Number(a.msgCount) || 0);
    return (Number(b.affinity) || 0) - (Number(a.affinity) || 0) || (Number(b.msgCount) || 0) - (Number(a.msgCount) || 0);
  });
  return filtered;
}
var __memTabFetchAt = {};
var __memTabHydrateTimer = 0;
var __memSearchDebounceTimer = 0;
var __affSearchDebounceTimer = 0;
function renderRecallExplainBoxHtml(title, exp, openByDefault = true) {
  if (!exp || !exp.ok) return '';
  const selected = Array.isArray(exp.selected) ? exp.selected : [];
  const rejected = Array.isArray(exp.rejected) ? exp.rejected : [];
  const allRows = [...selected, ...rejected];
  const gatePill = !exp.query
    ? '<span class="meta">🕒 无关键词默认预览（按重要度与新鲜度排序）</span>'
    : exp.gatedByChitchat
      ? '<span class="mem-explain-pill is-sup">⚡ 闲聊门控短路（仅保留 ★5 置顶核心）</span>'
      : `<span class="meta">证据门槛 C ≥ ${exp.thresholdC ?? 0.25}</span>`;
  if (!allRows.length) {
    return `<details class="mem-explain-details"${openByDefault ? ' open' : ''}><summary><span>🔍 ${esc(title)}</span> ${gatePill} <span class="meta">（候选池为空）</span></summary><div class="meta" style="margin-top:6px">当前作用域尚无候选 L1 记忆事实。</div></details>`;
  }
  const pillForRow = (row) => {
    if (row.status === 'selected') {
      if (row.reasonCode === 'pinned_core') return '<span class="mem-explain-pill is-pin">📌 核心入选</span>';
      if (row.reasonCode === 'default_recency') return '<span class="mem-explain-pill is-pin">🕒 默认入选</span>';
      return '<span class="mem-explain-pill is-hit">✅ 证据入选</span>';
    }
    if (row.reasonCode === 'dm_isolated' || row.reasonCode === 'other_group_isolated') {
      return '<span class="mem-explain-pill is-iso">🔒 隔离拦截</span>';
    }
    if (row.reasonCode === 'habit_review_match') {
      return '<span class="mem-explain-pill is-skip">匹配 · 待核对</span>';
    }
    if (row.reasonCode === 'superseded') {
      return '<span class="mem-explain-pill is-sup">♻️ 已被取代</span>';
    }
    return '<span class="mem-explain-pill is-skip">⏭ 未入选</span>';
  };
  const trs = allRows
    .slice(0, 18)
    .map((row) => {
      const keyTag = row.factKey ? ` <code style="font-size:11px">${esc(row.factKey)}</code>` : '';
      const clarityBadges = formatMemClarityBadgeHtml(row);
      const hitsNote = (Number(row.hits) || 1) > 1 ? ` <span class="meta" title="累计印证/回想升温次数">×${Number(row.hits)}</span>` : '';
      const retVal = Number(row.retentionScore ?? row.decay ?? 1);
      const termsStr = Array.isArray(row.matchedTerms) && row.matchedTerms.length ? ` · 词:${esc(row.matchedTerms.slice(0, 4).join('/'))}` : '';
      return (
        `<tr>` +
        `<td>${pillForRow(row)}</td>` +
        `<td style="white-space:nowrap"><b>#${row.id}</b> ★${row.importance || 3}${hitsNote}</td>` +
        `<td><span class="mem-cat-pill">${esc(row.category || '其他')}</span> ${clarityBadges}${keyTag} ${esc(String(row.content || '').slice(0, 68))}</td>` +
        `<td style="white-space:nowrap;font-variant-numeric:tabular-nums" title="时间衰减=${Number(row.decay ?? 1).toFixed(2)} · 综合保留度=${retVal.toFixed(2)}">C=<b>${Number(row.evidenceC || 0).toFixed(2)}</b> · 保=${retVal.toFixed(2)}</td>` +
        `<td class="meta">${esc(row.reason || '')}${termsStr}</td>` +
        `</tr>`
      );
    })
    .join('');
  return (
    `<details class="mem-explain-details"${openByDefault ? ' open' : ''}>` +
    `<summary><span>🔍 ${esc(title)}（入选 ${selected.length} / 排除 ${rejected.length}）</span> ${gatePill}</summary>` +
    `<div class="mem-explain-table-wrap"><table class="mem-explain-table"><thead><tr><th>裁决</th><th>ID/权重</th><th>记忆内容与清晰度</th><th>证据 C / 保留度</th><th>白盒入选与落选原因</th></tr></thead><tbody>${trs}</tbody></table></div>` +
    `</details>`
  );
}
async function runSelectedMemberPreview(p) {
  const wrap = document.getElementById('memPreviewResultBox');
  const qEl = document.getElementById('memPreviewQuery');
  if (!wrap || !p) return;
  const targetKey = profileKey(p);
  const seq = ++memPreviewReqSeq;
  wrap.innerHTML = '<div class="mem-empty-hint">正在执行双通道召回预览与白盒诊断…</div>';
  try {
    const qs = new URLSearchParams({
      scope: memScopeKey(p),
      speakerId: p.userId,
      query: qEl?.value?.trim() || '',
      mode: memUiState.previewMode,
    });
    const r = await api('/api/memory-v2/preview?' + qs.toString());
    if (seq !== memPreviewReqSeq || memUiState.selectedKey !== targetKey) return;
    const liveWrap = document.getElementById('memPreviewResultBox');
    if (!liveWrap) return;
    const emptyTip = '（当前未命中高于证据门槛且可注入的记忆，闲聊短句将自动短路省 Token）';
    if (memUiState.previewMode === 'both') {
      liveWrap.innerHTML =
        `<div class="mem-preview-dual">
        <div><div class="meta" style="margin-bottom:6px">👥 群聊上下文注入预览（严格屏蔽私聊记忆）</div><pre class="mem-preview-pre">${esc(r?.groupPrompt || emptyTip)}</pre></div>
        <div><div class="meta" style="margin-bottom:6px">🔒 私聊上下文注入预览（含私聊专属与公开记忆）</div><pre class="mem-preview-pre">${esc(r?.dmPrompt || emptyTip)}</pre></div>
      </div>` +
        renderRecallExplainBoxHtml('群聊白盒召回诊断（为何想起 / 为何落选）', r?.groupExplain, true) +
        renderRecallExplainBoxHtml('私聊白盒召回诊断（含私聊专属记忆）', r?.dmExplain, false);
    } else if (memUiState.previewMode === 'dm') {
      liveWrap.innerHTML =
        `<pre class="mem-preview-pre">${esc(r?.dmPrompt || emptyTip)}</pre>` +
        renderRecallExplainBoxHtml('私聊白盒召回诊断（为何想起 / 为何落选）', r?.dmExplain || r?.explain, true);
    } else {
      liveWrap.innerHTML =
        `<pre class="mem-preview-pre">${esc(r?.groupPrompt || emptyTip)}</pre>` +
        renderRecallExplainBoxHtml('群聊白盒召回诊断（为何想起 / 为何落选）', r?.groupExplain || r?.explain, true);
    }
  } catch {
    if (seq !== memPreviewReqSeq || memUiState.selectedKey !== targetKey) return;
    const liveWrap = document.getElementById('memPreviewResultBox');
    if (liveWrap) liveWrap.innerHTML = '<div class="mem-empty-hint">预览失败，请检查桥接连接。</div>';
  }
}
function selectMemoryProfile(key) {
  memUiState.selectedKey = key;
  memUiState.memberDetail = null;
  memUiState.detailReqSeq++;
  memUiState.pendingDetailKey = '';
}
function buildMemberView(p, preserveDrafts) {
  const det = memUiState.memberDetail;
  const detMatches = det && det.profile ? String(det.profile.groupId) === String(p.groupId) && String(det.profile.userId) === String(p.userId) : false;
  const prof =
    det && detMatches
      ? {
          ...p,
          ...det.profile,
          linkedIdentity: det.profile.linkedIdentity || p.linkedIdentity,
          nickname: cleanRealNick(det.profile.nickname) || cleanRealNick(p.nickname) || p.qqNickname || p.userId,
          msgCount: Math.max(Number(p.msgCount) || 0, Number(det.profile.msgCount) || 0),
          interactionCount: Math.max(Number(p.interactionCount) || 0, Number(det.profile.interactionCount) || 0),
          affinity: Number.isFinite(Number(det.profile.affinity)) ? Number(det.profile.affinity) : Number(p.affinity) || 0,
          affinityLocked: Boolean(det.profile.affinityLocked),
          affinityNote: det.profile.affinityNote || '',
          lastSeenAt: Math.max(Number(p.lastSeenAt) || 0, Number(det.profile.lastSeenAt) || 0),
        }
      : p;
  const matchedDetail = detMatches ? det : null;
  const affectionLogs = Array.isArray(matchedDetail?.affectionLogs) ? matchedDetail.affectionLogs : [];
  const publicFacts = Array.isArray(matchedDetail?.publicFacts) ? matchedDetail.publicFacts : [];
  const renderMemberDetails = () => {
    const dmFacts = Array.isArray(matchedDetail?.dmFacts) ? matchedDetail.dmFacts : [];
    const archivedFacts = Array.isArray(matchedDetail?.archivedFacts) ? matchedDetail.archivedFacts : [];
    const relations = Array.isArray(matchedDetail?.relations) ? matchedDetail.relations : [];
    const recalls = Array.isArray(matchedDetail?.recalls) ? matchedDetail.recalls : [];
    const audits = Array.isArray(matchedDetail?.audits) ? matchedDetail.audits : [];
    const events = Array.isArray(matchedDetail?.events) ? matchedDetail.events : [];
    if (!preserveDrafts) {
      memUiState.draftTags = Array.isArray(prof.tags) ? [...prof.tags] : [];
      memUiState.draftAliases = Array.isArray(prof.aliases) ? [...prof.aliases] : [];
      memUiState.draftJokes = Array.isArray(prof.jokes) ? [...prof.jokes] : [];
      memUiState.draftArchivedJokes = Array.isArray(prof.archivedJokes) ? [...prof.archivedJokes] : [];
    }
    const uidDisplay = String(prof.userId || '').startsWith('name:') ? '仅昵称索引' : prof.userId;
    const scopeKey = memScopeKey(prof);
    const scopeLabel = memScopeLabel(prof);
    const platformLabel = isMemWechat(prof) ? '微信' : 'QQ';
    const isPrivProf = isMemPrivate(prof.groupId);
    // Preserve the platform-specific group identifier used by the legacy private memory form.
    // prettier-ignore
    const dmGroupId = String(prof.groupId || '').toLowerCase().startsWith('wechat:') ? 'wechat:private' : 'private';
    const titleName = memDisplayTitle(prof);
    const origNick = cleanDisplayName(prof.qqNickname) || cleanDisplayName(prof.nickname);
    const remark = cleanDisplayName(prof.remark);
    const showOrigNick = Boolean(remark && origNick && remark !== origNick);
    return {
      prof,
      det,
      detMatches,
      affectionLogs,
      publicFacts,
      dmFacts,
      archivedFacts,
      relations,
      recalls,
      audits,
      events,
      uidDisplay,
      scopeKey,
      scopeLabel,
      platformLabel,
      isPrivProf,
      dmGroupId,
      titleName,
      origNick,
      showOrigNick,
    };
  };
  return renderMemberDetails();
}
function bindMemberWrites({ prof, scopeKey, dmGroupId }, reloadMember) {
  document.getElementById('memSaveProfileBtn')?.addEventListener('click', async () => {
    const payload = {
      groupId: prof.groupId,
      userId: prof.userId,
      nickname: document.getElementById('memEditNickname')?.value?.trim() || prof.nickname,
      relation: document.getElementById('memEditRelation')?.value?.trim() || '',
      summary: document.getElementById('memEditSummary')?.value?.trim() || '',
      aliases: memUiState.draftAliases,
      tags: memUiState.draftTags,
      jokes: memUiState.draftJokes,
      dmNickname: document.getElementById('memEditDmNickname')?.value?.trim() || '',
      dmRelation: document.getElementById('memEditDmRelation')?.value?.trim() || '',
      dmSummary: document.getElementById('memEditDmSummary')?.value?.trim() || '',
      affinity: document.getElementById('memEditAffInput') ? Number(document.getElementById('memEditAffInput').value) : undefined,
      affinityLocked: document.getElementById('memEditAffLocked') ? Boolean(document.getElementById('memEditAffLocked').checked) : undefined,
      affinityNote: document.getElementById('memEditAffNote') ? document.getElementById('memEditAffNote').value.trim() : undefined,
    };
    let r = await api('/api/memory-v2/profile', 'POST', payload);
    if (r?.restoreRequired) {
      if (!(await uiConfirm('该成员的私聊档案已隐藏。确定恢复并保存当前修改吗？'))) return;
      r = await api('/api/memory-v2/profile', 'POST', { ...payload, restorePrivate: true });
    }
    if (!r?.ok) return showConsoleToast(r?.error || '⚠️ 保存失败');
    showConsoleToast(r.warning || '✅ 已保存公开与私聊立体画像档案');
    reloadMember({ preserveDrafts: false });
  });
  document.getElementById('memQuickGroupFactBtn')?.addEventListener('click', async () => {
    const inp = document.getElementById('memQuickGroupFactInput');
    const content = inp?.value?.trim() || '';
    const category = document.getElementById('memPubFactCat')?.value || '其他';
    if (!content) return;
    const r = await api('/api/memory-v2/fact', 'POST', {
      scope: scopeKey,
      category,
      ownerUid: prof.userId,
      visibility: 'public',
      content,
      importance: 4,
    });
    if (r?.ok) {
      inp.value = '';
      showConsoleToast(r.conflictCreated ? '⚠ 已写入公开事实（检测到潜在冲突，请到冲突裁决查看）' : '✅ 已写入公开事实');
      reloadMember();
    } else {
      showConsoleToast('⚠️ 未写入：' + (r?.reason || '未通过质量门控（4~500 字）'));
    }
  });
  document.getElementById('memAddDmFactBtn')?.addEventListener('click', async () => {
    const inp = document.getElementById('memDmFactInput');
    const content = inp?.value?.trim() || '';
    if (!content) return;
    const r = await api('/api/memory-v2/fact', 'POST', {
      scope: `${dmGroupId}:${prof.userId}`,
      category: '隐私',
      ownerUid: prof.userId,
      visibility: 'dm',
      content,
      importance: 4,
    });
    if (r?.ok) {
      inp.value = '';
      showConsoleToast('🔒 已写入私聊专属事实（群聊严格不可见）');
      reloadMember();
    } else {
      showConsoleToast('⚠️ 未写入：' + (r?.reason || '未通过质量门控（4~500 字）'));
    }
  });
}
function ensureMemProfileListDelegation(profList) {
  if (!profList || profList.__memSelectDelegated) return;
  profList.__memSelectDelegated = true;
  profList.addEventListener('click', (ev) => {
    const btn = ev.target?.closest?.('[data-mem-select]');
    if (!btn || !profList.contains(btn)) return;
    const nextKey = btn.dataset.memSelect;
    if (!nextKey) return;
    selectMemoryProfile(nextKey);
    memUiState.animateNextDetail = true;
    memUiState.animateSubOnly = false;
    profList.querySelectorAll('[data-mem-select]').forEach((itemBtn) => {
      itemBtn.classList.toggle('is-selected', itemBtn.dataset.memSelect === nextKey);
    });
    const visibleProfs = getFilteredMemProfiles();
    const targetProf = visibleProfs.find((item) => profileKey(item) === nextKey);
    if (targetProf) {
      renderMemDetailPane(targetProf, true);
    } else {
      renderMemDetailPane(null, false);
    }
  });
}
function renderMemMemberList({ skipDetailRender = false } = {}) {
  const profList = document.getElementById('memV2ProfileList');
  if (!profList) return;
  ensureMemProfileListDelegation(profList);
  const visible = getFilteredMemProfiles();
  if (!visible.length) {
    selectMemoryProfile('');
    profList.__memRenderedSig = '';
    profList.innerHTML = '<div class="mem-empty-hint">当前筛选条件下暂无匹配的群友画像。</div>';
    renderMemDetailPane(null, false);
    return;
  }
  if (!visible.some((p) => profileKey(p) === memUiState.selectedKey)) {
    selectMemoryProfile(profileKey(visible[0]));
  }
  const nextSig = visible
    .map((p) => {
      const key = profileKey(p);
      const tagStr = p.tags?.length ? p.tags.slice(0, 3).join(',') : '';
      return `${key}:${memAvatarUid(p.userId, p)}:${memScopeLabel(p)}:${p._mergedScopeLabel || ''}:${p.groupName || ''}:${memDisplayTitle(p)}:${p.msgCount || 0}:${p.affinity ?? ''}:${p.affinityLocked ? 1 : 0}:${p.factCount || 0}:${p.remark || ''}:${p.isFriend ? 1 : 0}:${p.hasDm ? 1 : 0}:${p.isOwnerMerged ? 1 : 0}:${p.isAffectionMerged ? 1 : 0}:${tagStr}:${(p.summary || '').slice(0, 24)}:${(p.dmSummary || '').slice(0, 24)}`;
    })
    .join('|');
  if (profList.__memRenderedSig === nextSig && profList.children && profList.children.length === visible.length) {
    profList.querySelectorAll('[data-mem-select]').forEach((itemBtn) => {
      itemBtn.classList.toggle('is-selected', itemBtn.dataset.memSelect === memUiState.selectedKey);
    });
    if (!skipDetailRender) renderMemDetailPane(null, true);
    return;
  }
  const prevScrollTop = profList.scrollTop;
  profList.__memRenderedSig = nextSig;
  profList.innerHTML = visible
    .map((p) => {
      const key = profileKey(p);
      const active = key === memUiState.selectedKey;
      const titleName = memDisplayTitle(p);
      const origNick = cleanRealNick(p.qqNickname) || cleanRealNick(p.nickname);
      const uidText = String(p.userId || '').startsWith('name:') ? '仅昵称' : p.userId;
      const tagStr = p.tags?.length
        ? p.tags
            .slice(0, 3)
            .map((t) => `#${t}`)
            .join(' ')
        : '';
      const snippet =
        p.summary ||
        p.dmSummary ||
        tagStr ||
        (p.isFriend && !p.msgCount ? `${isMemWechat(p) ? '微信' : 'QQ'} 好友（可点击补充公开/私聊印象）` : '暂无摘要与标签，点击右侧可编辑');
      const subParts = [
        p.remark && origNick && p.remark !== origNick ? `昵称:${origNick}` : '',
        uidText,
        memScopeLabel(p),
        p.factCount ? `${p.factCount} 事实` : '',
      ].filter(Boolean);
      return `<button type="button" class="mem-member-item${active ? ' is-selected' : ''}" data-mem-select="${esc(key)}">
      ${renderMemAvatarHtml(p.userId, titleName, false, p)}
      <div class="mem-member-body">
        <div class="mem-member-top">
          <div class="mem-member-name-row">
            <span class="mem-member-name">${esc(titleName)}</span>
          </div>
          <span class="mem-member-msgcnt">${p.msgCount || 0} 条</span>
        </div>
        <div class="mem-member-badges" style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:4px">
          ${renderAffectionBadgeHtml(p.affinity, Boolean(p.affinityLocked), true)}
          ${p.isOwnerMerged ? '<span class="mem-cat-pill apple-badge-amber">👑 互通</span>' : p.isAffectionMerged ? '<span class="mem-cat-pill apple-badge-blue">🔗 互通</span>' : ''}
          ${p.remark ? '<span class="mem-remark-badge">备注</span>' : ''}
          ${p.isFriend && !p.remark ? '<span class="mem-friend-badge">好友</span>' : ''}
          ${p.hasDm ? '<span class="mem-remark-badge">私聊</span>' : ''}
        </div>
        <div class="mem-member-sub">${esc(subParts.join(' · '))}</div>
        <div class="mem-member-snippet">${esc(snippet)}</div>
      </div>
    </button>`;
    })
    .join('');
  const usersTabVisible = memUiState.topTab === 'users';
  if (usersTabVisible || !window.__CAT_SIDECAR__?.mcpApp) {
    profList.__memAvatarsDeferred = false;
    bindAvatarFallbacks(profList);
  } else {
    profList.__memAvatarsDeferred = true;
  }
  profList.scrollTop = prevScrollTop;
  if (!skipDetailRender) {
    if (usersTabVisible) {
      profList.__memDetailDeferred = false;
      renderMemDetailPane(null, true);
    } else {
      profList.__memDetailDeferred = true;
    }
  }
}
function renderMemDetailPane(overrideProfile = null, fetchDetail = true, preserveDrafts = false) {
  const pane = memNode('memDetailPane');
  if (!pane) return;
  const p = overrideProfile || getFilteredMemProfiles().find((item) => profileKey(item) === memUiState.selectedKey);
  if (!p) {
    pane.innerHTML = `<div class="mem-empty-detail"><div class="mem-empty-orb" aria-hidden="true">🧠</div><div class="mem-empty-title">在左侧选择一位群友或好友</div><div class="meta">查看与编辑群聊公开档案、私聊隔离记忆、人物关系图谱、历史归档、召回与变更审计及双栏注入预览。</div></div>`;
    return;
  }
  const view = buildMemberView(p, preserveDrafts);
  mountMemberView(pane, view, memberTabHtml(view));
  bindMemberManagement(view);
  bindMemberTab(pane, view);
  if (fetchDetail && !view.detMatches && memUiState.pendingDetailKey !== profileKey(p)) {
    void fetchSelectedMemberDetail(view.prof);
  }
}
function formatMemScopeOption(gid, names = {}, fallback = '') {
  if (!gid) return fallback || '';
  if (gid === 'private') return 'QQ 私聊';
  if (gid === 'wechat:private') return '微信私聊';
  const wc = gid.startsWith('wechat:');
  const bare = wc ? gid.slice('wechat:'.length) : gid;
  const platform = wc ? 'wechat' : 'qq';
  const scoped = (p) => names?.[`${p}:${bare}`] || names?.[`${p}:group:${bare}`];
  const name = scoped(platform) || (!scoped(wc ? 'qq' : 'wechat') && names?.[bare]) || fallback;
  return `[${wc ? '微信群' : 'QQ群'}] ${name ? `${name} (${bare})` : bare}`;
}
function collectMemScopes(...sources) {
  const groups = new Set(['private', 'wechat:private']);
  const names = {};
  const add = (value) => groups.add(normalizeMemGroupId(value));
  for (const source of sources) {
    Object.assign(names, source?.groupNames);
    for (const g of Array.isArray(source?.groups) ? source.groups : []) add(g);
    for (const p of Array.isArray(source?.profiles) ? source.profiles : []) {
      add(p?.groupId);
      for (const s of Array.isArray(p?.mergedScopes) ? p.mergedScopes : []) add(s?.groupId);
      for (const g of Array.isArray(p?.mergedGroupIds) ? p.mergedGroupIds : []) add(g);
    }
  }
  groups.delete('');
  return { groups, names };
}
const PERM_UI_ACTIONS = [
  ['sendText', '发送文本消息', false],
  ['atMention', '@ 提及群友', false],
  ['sendSticker', '发送收藏表情', false],
  ['sendImage', '发送 / 生成图片', false],
  ['sendPoke', '发送 QQ 拍一拍', false],
  ['emojiLike', '消息贴表情回应', false],
  ['deleteMsg', '撤回自发消息', false],
  ['sendForward', '打包合并转发', false],
  ['webSearch', '只读联网搜索', false],
  ['sendVoice', '发送 TTS / 语音条', false],
  ['shareMusic', '点歌 / 分享音乐卡片', false],
  ['collectSticker', '偷图收藏群表情', false],
  ['fetchExternalMedia', '抓取外链媒体（防 SSRF）', false],
  ['readBilibili', '解析 B 站视频 / 分镜', false],
  ['trpgRoll', 'TRPG 跑团投骰', false],
  ['manageReminders', '创建 / 管理持久化提醒', false],
  ['atAll', '@ 全体成员', true],
  ['kickMember', '踢出群成员', true],
  ['muteMember', '禁言群成员', true],
  ['setGroupCard', '修改群名片 / 头衔', true],
  ['approveGroupJoin', '自动审批入群请求', true],
  ['approveFriendAdd', '自动审批好友申请', true],
  ['postQzone', '发布 / 互动 QQ 空间说说', true],
];
function memNode(id) {
  return document.getElementById(id);
}
function isPermActionDisabledInSocialV2(act, v2Cfg) {
  if (!v2Cfg || typeof v2Cfg !== 'object') return false;
  const tools = v2Cfg.tools && typeof v2Cfg.tools === 'object' ? v2Cfg.tools : null;
  switch (act) {
    case 'sendText':
      return Boolean(
        tools && tools.sendMessage === false && tools.sendGroup === false && tools.sendPrivate === false && tools.reply === false && tools.sendBurst === false,
      );
    case 'sendSticker':
      return Boolean((v2Cfg.sticker ?? v2Cfg.stickers)?.enabled === false || (tools && tools.sendSticker === false));
    case 'sendPoke':
      return Boolean(tools && tools.sendPoke === false);
    case 'emojiLike':
      return Boolean(tools && tools.reactEmoji === false);
    case 'deleteMsg':
      return Boolean(tools && tools.recallMessage === false);
    case 'sendForward':
      return Boolean((v2Cfg.longForward ?? v2Cfg.longReplyForward)?.enabled === false);
    case 'sendVoice':
      return Boolean(tools && tools.sendVoice === false);
    default:
      return false;
  }
}
let botPermCache = null;
let botPermSaving = false;
let botPermLoad = null;
function setBotPermStatus(message, status = '') {
  const msgEl = memNode('permSaveMsg');
  if (!msgEl) return;
  msgEl.textContent = message;
  msgEl.className = status ? 'meta ' + status : 'meta';
}
function syncBotPermControls() {
  const btn = memNode('permSaveBtn');
  if (btn) btn.disabled = !botPermCache || Boolean(botPermLoad) || botPermSaving;
  const retry = memNode('permRetryBtn');
  if (retry) retry.hidden = Boolean(botPermCache || botPermLoad);
}
/**
 * 判断某项 QQ 动作是否已在「发言模式」中被全局关闭，用于矩阵中提示跨页工具状态。
 */
function renderPermGroupOverrides(groupsObj = {}) {
  const listEl = memNode('permGroupOverridesList');
  if (!listEl) return;
  const entries = Object.entries(groupsObj || {});
  if (!entries.length) {
    listEl.textContent = '当前未设置单群独立覆写（所有白名单群均遵循上方全局细粒度权限表）。';
    return;
  }
  listEl.innerHTML =
    '已配置单群覆写：' +
    entries
      .map(([gid, map]) => {
        const summary = Object.entries(map || {})
          .map(([k, v]) => `${k}=${v ? '开' : '关'}`)
          .join(', ');
        return `<span class="pill" style="margin:2px 4px">群 ${esc(gid)}（${esc(summary)}）<button type="button" class="text-button" data-perm-rm-group="${esc(gid)}" style="margin-left:4px;padding:0">×</button></span>`;
      })
      .join('');
  listEl.querySelectorAll('[data-perm-rm-group]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!botPermCache || botPermLoad) return;
      const rmGid = btn.dataset.permRmGroup;
      const nextGroups = { ...(botPermCache?.groups || {}) };
      delete nextGroups[rmGid];
      const r = await api('/api/permissions', 'POST', { replaceGroups: true, groups: nextGroups });
      if (r?.ok) {
        showConsoleToast(`已移除群 ${rmGid} 的独立权限覆写`);
        void loadBotPermissions();
      }
    });
  });
}
function loadBotPermissions({ ifNeeded = false } = {}) {
  const box = memNode('permMatrixTable');
  if (!box || (ifNeeded && botPermCache)) return;
  if (botPermLoad) return botPermLoad;
  if (!botPermCache) setBotPermStatus('正在读取权限设置…');
  botPermLoad = readBotPermissions(box).finally(() => {
    botPermLoad = null;
    syncBotPermControls();
  });
  syncBotPermControls();
  return botPermLoad;
}
async function readBotPermissions(box) {
  try {
    const [r, v2Res] = await Promise.all([api('/api/permissions'), api('/api/socialV2/config').catch(() => null)]);
    if (!r?.ok || !r.config) throw new Error('读取权限设置失败');
    const lim = r.config.limits || {};
    memNode('permLimitImages').value = lim.maxImagesPerTurn ?? 2;
    memNode('permLimitAts').value = lim.maxAtsPerMessage ?? 3;
    memNode('permLimitPokeSec').value = lim.pokeCooldownSec ?? 60;
    const v2Cfg = v2Res && v2Res.config ? v2Res.config : null;
    const g = r.config.global || {};
    const autoCfg = r.config.roles?.autonomous || {};
    const ownerCfg = r.config.roles?.owner || {};
    const memberCfg = r.config.roles?.member || {};
    const rowsHtml = PERM_UI_ACTIONS.map(([act, label, isHighRisk]) => {
      const defaultBool = !isHighRisk;
      const gVal = typeof g[act] === 'boolean' ? g[act] : defaultBool;
      const autoVal = typeof autoCfg[act] === 'boolean' ? autoCfg[act] : gVal;
      const allowed = isHighRisk ? gVal === true && autoVal === true : gVal !== false && autoVal !== false;
      const checked = allowed ? 'checked' : '';
      const toolOff = isPermActionDisabledInSocialV2(act, v2Cfg);
      const riskBadge = isHighRisk ? ' <span class="pill r" style="margin-left:6px;font-size:11px">高危默认关</span>' : '';
      const badgeHtml = toolOff
        ? ' <span class="pill" style="margin-left:6px;opacity:.78;font-size:11px;font-weight:500" title="已在「发言模式 → 功能与工具开关」中关闭">工具已关闭</span>'
        : '';
      const roleInfo = isHighRisk
        ? `<span class="meta">主人:${ownerCfg[act] === true ? '放行' : '锁死'} · 群友:${memberCfg[act] === true ? '放行' : '锁死'}</span>`
        : `<span class="meta">常规交互动作</span>`;
      return (
        `<tr${toolOff ? ' style="opacity:.72"' : ''}>` +
        `<td><b>${esc(label)}</b> <code style="font-size:11px">${esc(act)}</code>${riskBadge}${badgeHtml}</td>` +
        `<td>${roleInfo}</td>` +
        `<td><label><input type="checkbox" data-perm-global="${esc(act)}" data-perm-risk="${isHighRisk ? '1' : '0'}" ${checked}> ${isHighRisk ? '允许执行（谨慎）' : '网关放行'}</label></td>` +
        `</tr>`
      );
    }).join('');
    box.innerHTML = `<table class="table"><thead><tr><th>动作项（共 ${PERM_UI_ACTIONS.length} 项细粒度开关）</th><th>分级策略</th><th>网关总闸（热生效）</th></tr></thead><tbody>${rowsHtml}</tbody></table>`;
    renderPermGroupOverrides(r.config.groups || {});
    if (!botPermCache) setBotPermStatus('');
    botPermCache = r.config;
  } catch {
    botPermCache = null;
    box.textContent = '未能读取权限表。';
    memNode('permGroupOverridesList')?.replaceChildren();
    setBotPermStatus('读取权限设置失败，请重试。', 'err');
  }
}
memNode('permRetryBtn')?.addEventListener('click', () => void loadBotPermissions());
function collectBotPermissionChanges() {
  const byAction = new Map(Array.from(document.querySelectorAll('#permMatrixTable [data-perm-global]'), (el) => [el.dataset.permGlobal, el]));
  if (!PERM_UI_ACTIONS.every(([act]) => byAction.has(act))) {
    setBotPermStatus('权限表未完整加载，请重新进入控制台。', 'err');
    return;
  }
  const globalPatch = {};
  const autoPatch = {};
  const ownerPatch = {};
  const memberPatch = {};
  for (const [act, , isRisk] of PERM_UI_ACTIONS) {
    const el = byAction.get(act);
    globalPatch[act] = el.checked;
    autoPatch[act] = el.checked;
    if (isRisk) {
      ownerPatch[act] = el.checked;
      memberPatch[act] = false; // 高危动作对普通群友触发恒保持锁死防注入越权
    }
  }
  const gid = memNode('permGroupOverrideId')?.value?.replace(/\D/g, '') || '';
  const groupsPatch = {};
  if (gid) {
    groupsPatch[gid] = {
      sendImage: memNode('permGroupSendImage')?.checked !== false,
      sendPoke: memNode('permGroupSendPoke')?.checked !== false,
      atAll: memNode('permGroupAtAll')?.checked === true,
      muteMember: memNode('permGroupMuteMember')?.checked === true,
      kickMember: memNode('permGroupKickMember')?.checked === true,
    };
  }
  return {
    gid,
    payload: {
      global: globalPatch,
      roles: { owner: ownerPatch, member: memberPatch, autonomous: autoPatch },
      groups: groupsPatch,
      limits: {
        maxImagesPerTurn: Math.max(0, Number(memNode('permLimitImages')?.value) || 0),
        maxAtsPerMessage: Math.max(0, Number(memNode('permLimitAts')?.value) || 0),
        pokeCooldownSec: Math.max(0, Number(memNode('permLimitPokeSec')?.value) || 0),
      },
    },
  };
}
memNode('permSaveBtn')?.addEventListener('click', async () => {
  if (!botPermCache || botPermLoad || botPermSaving) return;
  const changes = collectBotPermissionChanges();
  if (!changes) return;
  const { gid, payload } = changes;
  botPermSaving = true;
  syncBotPermControls();
  try {
    const r = await api('/api/permissions', 'POST', payload);
    if (!r?.ok) {
      setBotPermStatus('❌ ' + (r?.error || '保存失败'), 'err');
      return;
    }
    const count = PERM_UI_ACTIONS.length;
    setBotPermStatus(gid ? `✅ 已保存 ${count} 项权限表并覆写群 ${gid}` : `✅ ${count} 项三维权限矩阵已保存生效`, 'ok');
    showConsoleToast(`✅ ${count} 项细粒度动作权限表已保存`);
    void loadBotPermissions();
  } catch {
    setBotPermStatus('❌ 保存失败', 'err');
  } finally {
    botPermSaving = false;
    syncBotPermControls();
  }
});
// 好感度阶段与徽章纯格式化函数已拆至 public/views/memory-formatters.js
function syncMemScopeSelect(id, field, { groups, names }, count = false) {
  const sel = document.getElementById(id);
  if (!sel) return;
  const selected = normalizeMemGroupId(memUiState[field]);
  const html =
    `<option value="">全部范围${count ? ` (${groups.size})` : ''}</option>` +
    [...groups].map((g) => `<option value="${esc(g)}">${esc(formatMemScopeOption(g, names))}</option>`).join('');
  patchHtmlIfChanged(sel, html);
  sel.value = groups.has(selected) ? selected : '';
  memUiState[field] = sel.value;
}
function syncMemGroupDropdowns(r) {
  const scopes = collectMemScopes(r);
  syncMemScopeSelect('memGroupFilter', 'groupId', scopes, true);
  syncMemScopeSelect('memEventsGroupFilter', 'eventsGroup', scopes);
}
async function loadMemAffectionTab({ fillConfig = false } = {}) {
  const wrap = document.getElementById('affTableWrap');
  if (!wrap) return;
  const seq = ++memAffReqSeq;
  try {
    const qs = new URLSearchParams();
    const groupId = normalizeMemGroupId(memUiState.affGroupId);
    if (groupId) qs.set('groupId', groupId);
    if (memUiState.affStageFilter) qs.set('stage', memUiState.affStageFilter);
    if (memUiState.affLockedOnly) qs.set('locked', '1');
    if (memUiState.affSearch.trim()) qs.set('q', memUiState.affSearch.trim());
    const r = await api('/api/memory-v2/affection' + (qs.toString() ? `?${qs.toString()}` : ''));
    if (seq !== memAffReqSeq || !r?.ok) return;
    memUiState.affData = r;
    // 好感度响应可能已按组、阶段或搜索词过滤，仍保留总览中的范围。
    const scopes = collectMemScopes(memUiState.overview, r);
    if (groupId) scopes.groups.add(groupId);
    syncMemScopeSelect('affGroupFilter', 'affGroupId', scopes);
    fillAffectionSettings(r, fillConfig);
    renderAffectionStages(r);
    renderAffectionTable(wrap, r, scopes);
    renderAffectionLogs(r);
  } catch {
    globalThis.noteFallback?.('memory:lookup:loadMemAffectionTab.URLSearchParams');
  }
}
function fillAffectionSettings(r, fillConfig) {
  // 仅首次或显式刷新时填充阻尼参数表单，防止搜索/切群冲掉用户未保存的编辑
  if (fillConfig || !memAffConfigLoaded) {
    const ac = r.config || {};
    const setChk = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.checked = Boolean(v);
    };
    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el && v !== undefined) el.value = String(v);
    };
    setChk('affCfgEnabled', ac.enabled !== false);
    setChk('affCfgLlmEval', ac.llmEvalEnabled !== false);
    setChk('affCfgInjectStyle', ac.injectPromptStyle !== false);
    setChk('affCfgAutoBg', ac.autoBackgroundEval === true);
    setChk('affCfgMergeOwner', ac.mergeOwnerAffection !== false);
    setChk('affCfgMergeAllUsers', ac.mergeAllUserAffection !== false);
    setChk('affCfgMoodLink', ac.moodLinkEnabled !== false);
    setChk('affCfgAntiSpam', ac.antiSpamDiminish !== false);
    setChk('affCfgDecayEnabled', ac.decayEnabled !== false);
    setVal('affCfgHighThreshold', ac.highDamperThreshold ?? 40);
    setVal('affCfgHighMultiplier', ac.highDamperMultiplier ?? 0.5);
    setVal('affCfgSpiralLimit', ac.negativeSpiralLimit ?? 2);
    setVal('affCfgDailyMaxDrop', ac.dailyMaxDrop ?? 12);
    setVal('affCfgWarmupCap', ac.passiveWarmupCap ?? 24);
    setVal('affCfgDecayGraceDays', ac.decayGraceDays ?? 7);
    setVal('affCfgDecayDailyRate', ac.decayDailyRate ?? 0.35);
    setVal('affCfgDecayFloor', ac.decayFloor ?? 20);
    memAffConfigLoaded = true;
  }
}
function renderAffectionTable(wrap, r, scopes) {
  // 渲染 MaiBot 风格好感度管理表格
  const profs = Array.isArray(r.profiles) ? r.profiles : [];
  if (!profs.length) {
    patchHtmlIfChanged(wrap, '<div class="mem-empty-hint">当前筛选条件下暂无成员好感度条目。</div>');
  } else {
    const rowsHtml = profs
      .map((p, idx) => {
        const title = memDisplayTitle(p);
        const merged = Array.isArray(p.mergedScopes) && p.mergedScopes.length > 1 ? p.mergedScopes : [];
        const scopeText = memScopeSummary(merged, scopes.names) || memScopeLabel(p, scopes.names);
        const scopeTitle = merged.map((s) => memScopeLabel(s, scopes.names)).join('、');
        const score = Math.min(100, Math.max(-20, Math.round((Number(p.affinity) || 0) * 10) / 10));
        const trustScore = Math.min(100, Math.max(0, Math.round((Number(p.trust) || 0) * 10) / 10));
        const intimacyScore = Math.min(100, Math.max(0, Math.round((Number(p.intimacy) || 0) * 10) / 10));
        const comp = p.compositeProfile && p.compositeProfile.label ? p.compositeProfile : null;
        const stObj = resolveAffectionStageUi(score);
        const barPct = computeAffBarPctUi(score);
        const rowId = `affRow_${idx}`;
        const impTag = p.activeImprint && p.activeImprint.label ? `<span class="mem-cat-pill apple-badge-pink">🫧 ${esc(p.activeImprint.label)}</span>` : '';
        return `<tr data-aff-gid="${esc(p.groupId)}" data-aff-uid="${esc(p.userId)}" data-aff-nick="${esc(title)}" id="${rowId}">
          <td style="min-width:170px">
            <div style="display:flex;align-items:center;gap:8px">
              ${renderMemAvatarHtml(p.userId, title, false, p)}
              <div style="min-width:0">
                <div style="font-weight:600;display:flex;align-items:center;gap:4px;flex-wrap:wrap">${esc(title)}${p.isOwnerMerged ? '<span class="mem-cat-pill apple-badge-amber">👑 合并互通</span>' : p.isAffectionMerged ? '<span class="mem-cat-pill apple-badge-blue">🔗 跨群互通</span>' : ''}</div>
                <div class="meta"${scopeTitle ? ` title="已合并作用域：${esc(scopeTitle)}"` : ''}>${esc(p.userId)} · ${esc(scopeText)}${Number(p.streakDays) >= 2 ? ` · 🔥${Number(p.streakDays)}天` : ''}</div>
                ${impTag ? `<div style="margin-top:2px">${impTag}</div>` : ''}
              </div>
            </div>
          </td>
          <td style="min-width:135px" data-aff-cell-badge>
            <div>${renderAffectionBadgeHtml(score, Boolean(p.affinityLocked), true)}</div>
            <div class="meta" style="margin-top:3px">${comp ? `${comp.icon || ''} ${esc(comp.label)} · ` : ''}信任 ${trustScore} · 亲密 ${intimacyScore}</div>
          </td>
          <td style="min-width:265px">
            <div style="display:flex;align-items:center;gap:6px">
              <input type="range" class="lg-slider" min="-20" max="100" step="0.5" value="${score}" data-aff-slider style="flex:1;min-width:100px">
              <input type="number" min="-20" max="100" step="0.5" value="${score}" data-aff-num style="width:66px">
            </div>
            <div style="display:flex;align-items:center;gap:6px;margin-top:4px;flex-wrap:wrap">
              <label class="meta">信任 <input type="number" min="0" max="100" step="0.5" value="${trustScore}" data-aff-trust style="width:54px"></label>
              <label class="meta">亲密 <input type="number" min="0" max="100" step="0.5" value="${intimacyScore}" data-aff-intimacy style="width:54px"></label>
            </div>
            <div style="height:5px;border-radius:999px;background:rgba(148,163,184,0.2);overflow:hidden;margin-top:4px">
              <div data-aff-bar style="height:100%;width:${barPct}%;background:${stObj.color}"></div>
            </div>
          </td>
          <td style="min-width:130px">
            <input type="text" value="${esc(p.affinityNote || '')}" data-aff-note placeholder="备注/原因(可选)" style="width:100%">
          </td>
          <td style="white-space:nowrap">
            <div class="row" style="gap:4px;flex-wrap:nowrap">
              <button type="button" class="small" data-aff-lock-btn data-locked="${p.affinityLocked ? '1' : '0'}" title="锁定后跳过一切 AI 自动加减分">${p.affinityLocked ? '🔒 已锁' : '🔓 锁定'}</button>
              <button type="button" class="small primary" data-aff-save-btn>💾 保存</button>
              <button type="button" class="small" data-aff-eval-btn title="由 AI 结合近期聊天记录评估好感">✨ AI评估</button>
              <button type="button" class="small" data-aff-jump-btn title="跳转到该成员完整记忆档案">📂</button>
            </div>
          </td>
        </tr>`;
      })
      .join('');
    const nextTableHtml = `<table class="table"><thead><tr><th>成员 / 作用域</th><th>三维关系画像</th><th>好感 / 信任 / 亲密调整</th><th>备注</th><th>锁定与操作</th></tr></thead><tbody>${rowsHtml}</tbody></table>`;
    if (patchHtmlIfChanged(wrap, nextTableHtml)) {
      bindAvatarFallbacks(wrap);
      if (typeof upgradeLgGlassSliders === 'function') upgradeLgGlassSliders(wrap);
      wrap.querySelectorAll('tr[data-aff-uid]').forEach((row) => bindAffectionTableRow(row));
    }
  }
}
