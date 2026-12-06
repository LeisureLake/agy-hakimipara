// ── 人格管理 ────────────────────────────────────────────────────────────────
// 人格提示词 = roles/<名称>.md，桥接每条消息注入，保存即生效。
let roleEditorState = { mode: 'new', name: '' };
let roleCache = [];
let roleInjectMax = 6000;

function setRoleMsg(text, ok) {
  const el = document.getElementById('roleCreateMsg');
  el.textContent = text;
  el.className = ok === undefined ? 'meta' : (ok ? 'meta ok' : 'meta err');
}

function renderRoleEditor() {
  const editing = roleEditorState.mode === 'edit';
  document.getElementById('roleEditorMeta').textContent = editing
    ? `正在编辑「${roleEditorState.name}」：改完点「保存修改」；改名字会同时重命名文件。`
    : '当前是「新建」模式：填好名称与内容后点「新建人格」；名称与已有的人格同名则会改为保存修改。';
  document.getElementById('roleCreate').textContent = editing ? '保存修改' : '新建人格';
}

const ROLE_MODE_TAG_V2_RE = /[\[〔（(]\s*(?:二代|2\s*代|v2|reserved2)\s*[\]〕）)]/gi;
const ROLE_MODE_TAG_V1_RE = /[\[〔（(]\s*(?:一代|1\s*代|v1|reserved)\s*[\]〕）)]/gi;
const GEN1_ROLE_MATCH_RE = /\[SILENT\]|空格分隔|按空格|用空格|空格分句|空格代表|自动转发|回复会自动|输出\s*\[SILENT\]/gi;

function detectRoleHeadingModeClient(heading) {
  ROLE_MODE_TAG_V2_RE.lastIndex = 0;
  if (ROLE_MODE_TAG_V2_RE.test(heading)) return 'v2';
  ROLE_MODE_TAG_V1_RE.lastIndex = 0;
  if (ROLE_MODE_TAG_V1_RE.test(heading)) return 'v1';
  return 'all';
}

function stripRoleHeadingTagsClient(heading) {
  return String(heading)
    .replace(ROLE_MODE_TAG_V2_RE, '')
    .replace(ROLE_MODE_TAG_V1_RE, '')
    .replace(/[ \t]+$/, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function inspectRoleV2FilterClient(text, maxChars) {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
  const rawLines = normalized.split('\n');
  const limit = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 ? Number(maxChars) : Infinity;

  let currentMode = 'all';
  let currentHeading = '(开头部分)';
  let inExampleSection = false;
  let keptChars = 0;
  let offset = 0;

  const lines = [];
  const filteredLines = [];
  let gen1DirectiveCount = 0;
  let v1SectionLineCount = 0;
  let overLimitLineCount = 0;

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    const lineStart = offset;
    const lineEnd = offset + line.length;
    offset = lineEnd + 1;
    const lineNumber = i + 1;

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      currentMode = detectRoleHeadingModeClient(heading[2]);
      currentHeading = stripRoleHeadingTagsClient(heading[2]) || '(未命名小节)';
      if (currentMode === 'v1') {
        inExampleSection = false;
      } else if (/^##\s*.*回复示例/.test(`${heading[1]} ${currentHeading}`)) {
        inExampleSection = true;
      } else if (inExampleSection && /^#{1,2}\s/.test(line)) {
        inExampleSection = false;
      }
    }

    if (currentMode === 'v1') {
      const entry = { lineNumber, line, lineStart, lineEnd, status: 'v1_section', matches: [], sectionHeading: currentHeading };
      lines.push(entry);
      if (line.trim()) {
        v1SectionLineCount += 1;
        filteredLines.push(entry);
      }
      continue;
    }

    const effectiveLine = heading ? `${heading[1]} ${currentHeading}` : line;
    const nextChars = keptChars + effectiveLine.length + (keptChars > 0 ? 1 : 0);
    if (keptChars >= limit) {
      const entry = { lineNumber, line, lineStart, lineEnd, status: 'over_limit', matches: [], sectionHeading: currentHeading };
      lines.push(entry);
      if (line.trim()) {
        overLimitLineCount += 1;
        filteredLines.push(entry);
      }
      continue;
    }

    const matches = !inExampleSection ? [...line.matchAll(GEN1_ROLE_MATCH_RE)].map((m) => m[0]) : [];
    if (matches.length > 0) {
      const entry = { lineNumber, line, lineStart, lineEnd, status: 'gen1_directive', matches, sectionHeading: currentHeading };
      lines.push(entry);
      gen1DirectiveCount += 1;
      filteredLines.push(entry);
      keptChars = nextChars;
      continue;
    }

    keptChars = nextChars;
    lines.push({ lineNumber, line, lineStart, lineEnd, status: 'keep', matches: [], sectionHeading: currentHeading });
  }

  return { lines, filteredLines, gen1DirectiveCount, v1SectionLineCount, overLimitLineCount };
}

function highlightRoleLineMatchesHtml(line, cls) {
  const src = String(line ?? '');
  let out = '';
  let last = 0;
  GEN1_ROLE_MATCH_RE.lastIndex = 0;
  for (const m of src.matchAll(GEN1_ROLE_MATCH_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) out += esc(src.slice(last, idx));
    out += `<span class="${cls}">${esc(m[0])}</span>`;
    last = idx + m[0].length;
  }
  if (last < src.length) out += esc(src.slice(last));
  return out;
}

function syncRoleEditorBackdropScroll() {
  const ta = document.getElementById('newRoleContent');
  const bd = document.getElementById('newRoleBackdrop');
  if (!ta || !bd) return;
  bd.scrollTop = ta.scrollTop;
  bd.scrollLeft = ta.scrollLeft;
}

function jumpToRoleEditorLine(lineStart, lineEnd) {
  const ta = document.getElementById('newRoleContent');
  if (!ta) return;
  ta.focus({ preventScroll: false });
  ta.setSelectionRange(lineStart, lineEnd);
  const beforeText = ta.value.slice(0, lineStart);
  const lineIndex = beforeText.split('\n').length - 1;
  const approxLineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 21.25;
  ta.scrollTop = Math.max(0, lineIndex * approxLineHeight - ta.clientHeight * 0.35);
  syncRoleEditorBackdropScroll();
}

function renderRoleEditorBackdrop(report) {
  const bd = document.getElementById('newRoleBackdrop');
  if (!bd) return;
  const html = report.lines.map((item) => {
    if (item.status === 'gen1_directive') {
      return `<span class="role-hl-filtered">${highlightRoleLineMatchesHtml(item.line, 'role-hl-match')}</span>`;
    }
    if (item.status === 'v1_section') {
      return item.line ? `<span class="role-hl-v1sec">${esc(item.line)}</span>` : '';
    }
    if (item.status === 'over_limit') {
      return item.line ? `<span class="role-hl-overlimit">${esc(item.line)}</span>` : '';
    }
    return esc(item.line);
  }).join('\n') + '\n';
  bd.innerHTML = html;
  syncRoleEditorBackdropScroll();
}

function renderRoleFilterDetail(report) {
  const panel = document.getElementById('roleFilterDetail');
  if (!panel) return;
  if (!report.filteredLines.length) {
    panel.hidden = true;
    panel.className = 'role-filter-panel';
    panel.innerHTML = '';
    return;
  }
  panel.hidden = false;
  const legacyCount = report.gen1DirectiveCount + report.v1SectionLineCount;
  const hasOverLimit = report.overLimitLineCount > 0;
  panel.className = hasOverLimit ? 'role-filter-panel' : 'role-filter-panel is-info';

  const summaryParts = [];
  if (report.v1SectionLineCount) summaryParts.push(`${report.v1SectionLineCount} 行旧版小节`);
  if (report.gen1DirectiveCount) summaryParts.push(`${report.gen1DirectiveCount} 行旧版指令`);
  if (report.overLimitLineCount) summaryParts.push(`${report.overLimitLineCount} 行超出上限被截断`);

  const removeBtnHtml = legacyCount
    ? `<button type="button" class="small ${hasOverLimit ? 'danger' : 'primary'}" id="roleRemoveGen1LinesBtn">🧹 一键清理 ${legacyCount} 行旧版遗留内容</button>`
    : '';

  const listHtml = report.filteredLines.map((item) => {
    let badgeText = '旧版指令（已跳过）';
    let badgeCls = '';
    let contentHtml = highlightRoleLineMatchesHtml(item.line.trim(), 'role-filter-kw');
    if (item.status === 'v1_section') {
      badgeText = '旧版小节（已跳过）';
      badgeCls = ' v1sec';
      contentHtml = esc(item.line.trim());
    } else if (item.status === 'over_limit') {
      badgeText = '超上限截断';
      badgeCls = ' overlimit';
      contentHtml = esc(item.line.trim());
    }
    return `<button type="button" class="role-filter-item" data-line-start="${item.lineStart}" data-line-end="${item.lineEnd}">`
      + `<span class="role-filter-lineno">第 ${item.lineNumber} 行</span>`
      + `<span class="role-filter-badge${badgeCls}">${badgeText}</span>`
      + `<span class="role-filter-text">${contentHtml}</span>`
      + `</button>`;
  }).join('');

  const headText = hasOverLimit
    ? `🔴 存在不生效/被截断内容（${summaryParts.join('，')}）——点击任意条目可定位修改`
    : `💡 检测到旧版遗留配置（${summaryParts.join('，')}，运行时已自动忽略）——点击可定位或点右侧一键清理`;

  panel.innerHTML = `<div class="role-filter-head">`
    + `<span>${esc(headText)}</span>`
    + removeBtnHtml
    + `</div><div class="role-filter-list">${listHtml}</div>`;

  panel.querySelectorAll('.role-filter-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      jumpToRoleEditorLine(Number(btn.dataset.lineStart) || 0, Number(btn.dataset.lineEnd) || 0);
    });
  });

  const removeBtn = document.getElementById('roleRemoveGen1LinesBtn');
  if (removeBtn) {
    removeBtn.addEventListener('click', () => {
      const ta = document.getElementById('newRoleContent');
      if (!ta) return;
      const latest = inspectRoleV2FilterClient(ta.value, roleInjectMax);
      const removedCount = latest.gen1DirectiveCount + latest.v1SectionLineCount;
      const nextText = latest.lines
        .filter((item) => item.status !== 'gen1_directive' && item.status !== 'v1_section')
        .map((item) => {
          const hm = /^(#{1,6})\s+(.*)$/.exec(item.line);
          if (!hm) return item.line;
          const cleanHead = stripRoleHeadingTagsClient(hm[2]);
          return cleanHead ? `${hm[1]} ${cleanHead}` : item.line;
        })
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trimEnd() + '\n';
      ta.value = nextText;
      updateRoleEditorWarnings();
      setRoleMsg(`🧹 已清理 ${removedCount} 行旧版遗留内容，点击「保存修改」或「保存并设为当前人格」生效`, true);
    });
  }
}

function roleEditorWarnings(text) {
  const value = String(text ?? '');
  const warns = [];
  if (value.length > roleInjectMax) {
    warns.push(`超出注入上限：当前 ${value.length} 字符，只有前 ${roleInjectMax} 字符会进入提示词（多余 ${value.length - roleInjectMax} 字符不会生效）`);
  }
  return warns;
}

function updateRoleEditorWarnings() {
  const ta = document.getElementById('newRoleContent');
  if (!ta) return;
  const report = inspectRoleV2FilterClient(ta.value, roleInjectMax);
  const warns = roleEditorWarnings(ta.value, report);
  document.getElementById('roleEditorWarnings').textContent = warns.length ? '⚠️ ' + warns.join('；') : '';
  renderRoleEditorBackdrop(report);
  renderRoleFilterDetail(report);
}

async function openRoleForEdit(name, { scrollToEditor = false } = {}) {
  setRoleMsg('读取中…');
  try {
    const res = await api('/api/roles/content?name=' + encodeURIComponent(name));
    if (!res.ok) { setRoleMsg(res.error || '读取失败', false); return; }
    document.getElementById('newRoleName').value = name;
    document.getElementById('newRoleContent').value = res.content;
    const roleInp = document.getElementById('roleInput');
    if (roleInp) roleInp.value = name;
    roleEditorState = { mode: 'edit', name };
    renderRoleEditor();
    updateRoleEditorWarnings();
    const details = document.getElementById('roleEditorDetails');
    if (details) details.open = true;
    document.querySelectorAll('#roleList .persona-item').forEach((el) => {
      el.classList.toggle('editing', el.dataset.roleName === name);
    });
    setRoleMsg(`已载入「${name}」（${res.chars} 字符），修改后点左侧按钮保存`, true);
    void loadRoleSnapshots(name);
    if (scrollToEditor && details) {
      details.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      document.getElementById('newRoleContent').focus({ preventScroll: true });
    }
  } catch (err) {
    setRoleMsg('读取失败：' + (err?.message ?? err), false);
  }
}

async function applyActiveRole(name) {
  try {
    const r = await api('/api/role', 'POST', { role: name || null });
    if (!r.ok) {
      setRoleMsg('❌ ' + (r.error || '切换人格失败'), false);
      showConsoleToast('❌ ' + (r.error || '切换人格失败'));
      return false;
    }
    const msg = name ? `✅ 已启用人格「${name}」（下一条消息生效）` : '✅ 已停用角色扮演';
    setRoleMsg(msg, true);
    showConsoleToast(msg);
    await Promise.all([refreshRoles(), refresh()]);
    return true;
  } catch (err) {
    setRoleMsg('❌ ' + (err?.message ?? err), false);
    return false;
  }
}

function resetRoleForm() {
  document.getElementById('newRoleName').value = '';
  document.getElementById('newRoleContent').value = '';
  roleEditorState = { mode: 'new', name: '' };
  document.querySelectorAll('#roleList .persona-item').forEach((el) => el.classList.remove('editing'));
  renderRoleEditor();
  updateRoleEditorWarnings();
  clearRoleSnapshotsView('选择编辑某个人格后查看历史版本（每次保存前自动留档，最多保留 20 份）。');
  setRoleMsg('已切回新建人格模式');
}

const SNAPSHOT_REASON_LABELS = {
  before_update: '保存前留档',
  before_delete: '删除前留档',
  before_rollback: '回滚前留档',
};

function clearRoleSnapshotsView(hint = '') {
  const cnt = document.getElementById('roleSnapshotsCount');
  const box = document.getElementById('roleSnapshotsList');
  if (cnt) cnt.textContent = '';
  if (box) box.innerHTML = `<span class="meta">${esc(hint || '暂无历史快照')}</span>`;
}

async function loadRoleSnapshots(name) {
  const cnt = document.getElementById('roleSnapshotsCount');
  const box = document.getElementById('roleSnapshotsList');
  if (!box || !name) return;
  try {
    const r = await api('/api/roles/snapshots?name=' + encodeURIComponent(name));
    if (!r?.ok) {
      clearRoleSnapshotsView('读取历史快照失败');
      return;
    }
    const list = Array.isArray(r.snapshots) ? r.snapshots : [];
    if (cnt) cnt.textContent = list.length ? `（${list.length} 份）` : '（暂无）';
    if (!list.length) {
      clearRoleSnapshotsView(`「${name}」暂无历史快照；后续每次保存或修改前会自动留档一份。`);
      return;
    }
    box.replaceChildren();
    for (const snap of list) {
      const row = document.createElement('div');
      row.className = 'sm-entry-item';
      const left = document.createElement('div');
      left.style.flex = '1';
      left.style.minWidth = '200px';
      const timeStr = snap.savedAt ? new Date(snap.savedAt).toLocaleString('zh-CN', { hour12: false }) : '未知时间';
      const reasonStr = SNAPSHOT_REASON_LABELS[snap.reason] || snap.reason || '留档';
      const head = document.createElement('div');
      head.style.display = 'flex';
      head.style.gap = '6px';
      head.style.flexWrap = 'wrap';
      head.style.alignItems = 'center';
      head.style.marginBottom = '3px';
      head.innerHTML = `<span class="pill b">${esc(reasonStr)}</span><span class="meta">${esc(timeStr)} · ${esc(snap.chars)} 字符</span>`;
      const prev = document.createElement('div');
      prev.className = 'meta';
      prev.textContent = snap.preview || '(空)';
      left.append(head, prev);

      const rbBtn = document.createElement('button');
      rbBtn.type = 'button';
      rbBtn.className = 'small';
      rbBtn.textContent = '↩ 恢复此版本';
      rbBtn.addEventListener('click', async () => {
        if (!(await uiConfirm(`确定将「${name}」回滚至 ${timeStr} 的历史快照（当前版本会先自动备份）？`))) return;
        const rr = await api('/api/roles/rollback', 'POST', { name, snapshotId: snap.id });
        if (!rr?.ok) {
          showConsoleToast('❌ ' + (rr?.error || '回滚失败'));
          return;
        }
        const ta = document.getElementById('newRoleContent');
        if (ta) ta.value = rr.content || '';
        updateRoleEditorWarnings();
        setRoleMsg(`✅ 已将「${name}」恢复到 ${timeStr} 的快照`, true);
        showConsoleToast(`✅ 已回滚「${name}」至历史快照`);
        void loadRoleSnapshots(name);
        if (typeof refreshRoles === 'function') void refreshRoles({ force: true });
      });

      row.append(left, rbBtn);
      box.appendChild(row);
    }
  } catch {
    clearRoleSnapshotsView('读取历史快照失败');
  }
}

let lastRolesRenderSig = '';
async function refreshRoles({ force = false } = {}) {
  try {
    const r = await api('/api/roles');
    if (r.limits?.injectMaxChars) {
      roleInjectMax = Number(r.limits.injectMaxChars) || roleInjectMax;
      const input = document.getElementById('roleInjectMax');
      if (input && document.activeElement !== input) input.value = String(roleInjectMax);
    }
    const names = Array.isArray(r.roles) ? r.roles : [];
    roleCache = Array.isArray(r.summaries) && r.summaries.length === names.length
      ? r.summaries
      : names.map((name) => ({ name, chars: 0, bytes: 0, excerpt: '', truncated: false }));
    const nextSig = JSON.stringify({
      current: r.current || '',
      editMode: roleEditorState.mode,
      editName: roleEditorState.name || '',
      injectMax: roleInjectMax,
      items: roleCache.map((it) => [it.name, it.chars, it.bytes, it.excerpt, it.truncated, it.hasModeTags, it.injectedV1, it.injectedV2]),
    });
    const box = document.getElementById('roleList');
    if (!force && nextSig === lastRolesRenderSig && box && box.children.length > 0) {
      const hint = document.getElementById('roleListHint');
      if (hint) hint.textContent = roleCache.length ? `共 ${roleCache.length} 个 · 当前启用：${r.current || '无'}` : '';
      return;
    }
    lastRolesRenderSig = nextSig;
    box.replaceChildren();
    if (!roleCache.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML = '<strong>还没有人格</strong><p>在「编辑 / 新建人格提示词」里填名称与内容，点「新建人格」创建第一个。</p>';
      box.appendChild(empty);
    }
    for (const role of roleCache) {
      const isCurrent = role.name === r.current;
      const isEditing = roleEditorState.mode === 'edit' && roleEditorState.name === role.name;
      const item = document.createElement('div');
      item.className = 'persona-item' + (isCurrent ? ' active' : '') + (isEditing ? ' editing' : '');
      item.dataset.roleName = role.name;
      const head = document.createElement('span');
      head.className = 'persona-item-head';
      const title = document.createElement('strong');
      title.textContent = role.name;
      head.appendChild(title);
      if (isCurrent) {
        const badge = document.createElement('span');
        badge.className = 'persona-badge';
        badge.textContent = '✓ 当前启用中';
        head.appendChild(badge);
      }
      if (role.truncated) {
        const badge = document.createElement('span');
        badge.className = 'persona-badge warn';
        badge.textContent = '超出上限';
        badge.title = `有效内容 ${role.charsV2 ?? role.chars} 字符，超出上限 ${roleInjectMax}`;
        head.appendChild(badge);
      }
      const meta = document.createElement('small');
      const injection = `注入 ${role.injectedV2 ?? role.chars} 字符`;
      meta.textContent = `共 ${role.chars} 字符 · ${injection}${role.excerpt ? ' · ' + role.excerpt : ''}`;

      const actions = document.createElement('div');
      actions.className = 'persona-item-actions';
      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = isCurrent ? 'small' : 'small primary';
      applyBtn.textContent = isCurrent ? '停用此人格' : '⚡ 启用此人格';
      applyBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        applyActiveRole(isCurrent ? null : role.name);
      });

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'small';
      editBtn.textContent = '✎\uFE0E 编辑内容';
      editBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openRoleForEdit(role.name, { scrollToEditor: true });
      });

      actions.append(applyBtn, editBtn);
      item.append(head, meta, actions);
      item.addEventListener('click', () => openRoleForEdit(role.name, { scrollToEditor: true }));
      box.appendChild(item);
    }
    if (!window.__rolesInitialStaggered && currentConsolePage === 'persona' && typeof window.staggerRevealCards === 'function') {
      window.__rolesInitialStaggered = true;
      window.staggerRevealCards(box.querySelectorAll('.persona-item'), { baseDelay: 40, stepMs: 42 });
    }
    const hint = document.getElementById('roleListHint');
    if (hint) hint.textContent = roleCache.length ? `共 ${roleCache.length} 个 · 当前启用：${r.current || '无'}` : '';
    renderRoleEditor();
    // 首次进入页面时默认预载当前启用角色的内容到编辑器，点开就能直接改
    if (roleEditorState.mode === 'new' && !document.getElementById('newRoleName').value && r.current && names.includes(r.current)) {
      void openRoleForEdit(r.current, { scrollToEditor: false });
    }
  } catch (error) {
    document.getElementById('roleList').textContent = '加载失败：' + (error?.message ?? error);
  }
}

// ── 仿真提示词管理 ──────────────────────────────────────────────────────────
let simPromptOriginal = '';
let simPromptPreset = 'qq-chat-v2';

function setSimMsg(text, ok) {
  const el = document.getElementById('simPromptMsg');
  el.textContent = text;
  el.className = ok === undefined ? 'meta' : (ok ? 'meta ok' : 'meta err');
}

function setSimEditing(editing) {
  const area = document.getElementById('simPromptText');
  area.readOnly = !editing;
  area.classList.toggle('editing', editing);
  document.getElementById('simPromptEdit').disabled = editing;
  document.getElementById('simPromptSave').disabled = !editing;
  document.getElementById('simPromptCancel').disabled = !editing;
}

async function refreshSimPrompt() {
  simPromptPreset = document.getElementById('simPromptPreset').value || 'qq-chat-v2';
  setSimMsg('读取中…');
  try {
    const r = await api('/api/preset/sim-prompt?preset=' + encodeURIComponent(simPromptPreset));
    const area = document.getElementById('simPromptText');
    if (!r.ok) {
      area.value = '';
      setSimMsg(r.error || '读取失败', false);
      document.getElementById('simPromptStatus').textContent = '不可用';
      return;
    }
    simPromptOriginal = r.content;
    area.value = r.content;
    setSimEditing(false);
    setSimMsg('');
    const status = r.status || {};
    document.getElementById('simPromptStatus').textContent =
      `${status.label || simPromptPreset} · ${r.chars} 字符${status.installed ? ' · 已同步生效' : ' · 待同步'}`;
    document.getElementById('simPromptWarnings').textContent = (r.warnings || []).length
      ? '⚠️ ' + r.warnings.join('；') : '';
    document.getElementById('simPromptRestart').textContent =
      '改动保存后自动同步至隔离工作区提示词；新建会话立即采用新版，正在进行的 QQ 会话重置上下文后即可生效。';
  } catch (error) {
    setSimMsg('读取失败：' + (error?.message ?? error), false);
  }
}

