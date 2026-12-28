// ── 人格管理 ────────────────────────────────────────────────────────────────
// 人格提示词 = roles/<名称>.md，桥接每条消息注入，保存即生效。
let roleEditorState = { mode: 'new', name: '' };
let roleCache = [];
let roleInjectMax = 6000;
function setRoleMsg(text, ok) {
    const el = document.getElementById('roleCreateMsg');
    el.textContent = text;
    el.className = ok === undefined ? 'meta' : ok ? 'meta ok' : 'meta err';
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
    if (ROLE_MODE_TAG_V2_RE.test(heading))
        return 'v2';
    ROLE_MODE_TAG_V1_RE.lastIndex = 0;
    if (ROLE_MODE_TAG_V1_RE.test(heading))
        return 'v1';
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
function detectLeadingFrontmatterEndClient(rawLines) {
    if (!Array.isArray(rawLines) || rawLines.length < 3 || rawLines[0].trim() !== '---')
        return -1;
    let hasKey = false;
    for (let i = 1; i < Math.min(rawLines.length, 65); i += 1) {
        const t = rawLines[i].trim();
        if (t === '---')
            return hasKey ? i : -1;
        if (!t || t.startsWith('#'))
            continue;
        if (/^[A-Za-z_][A-Za-z0-9_-]*\s*:/.test(t)) {
            hasKey = true;
            continue;
        }
        if (/^-\s+/.test(t) && hasKey)
            continue;
        return -1;
    }
    return -1;
}
function inspectRoleV2FilterClient(text, maxChars) {
    const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
    const rawLines = normalized.split('\n');
    const limit = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 ? Number(maxChars) : Infinity;
    const fmEndIdx = detectLeadingFrontmatterEndClient(rawLines);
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
        if (fmEndIdx >= 0 && i <= fmEndIdx) {
            lines.push({
                lineNumber,
                line,
                lineStart,
                lineEnd,
                status: 'frontmatter',
                matches: [],
                sectionHeading: '(YAML Frontmatter)',
            });
            continue;
        }
        const heading = /^(#{1,6})\s+(.*)$/.exec(line);
        if (heading) {
            currentMode = detectRoleHeadingModeClient(heading[2]);
            currentHeading = stripRoleHeadingTagsClient(heading[2]) || '(未命名小节)';
            if (currentMode === 'v1') {
                inExampleSection = false;
            }
            else if (/^##\s*.*回复示例/.test(`${heading[1]} ${currentHeading}`)) {
                inExampleSection = true;
            }
            else if (inExampleSection && /^#{1,2}\s/.test(line)) {
                inExampleSection = false;
            }
        }
        if (currentMode === 'v1') {
            const entry = {
                lineNumber,
                line,
                lineStart,
                lineEnd,
                status: 'v1_section',
                matches: [],
                sectionHeading: currentHeading,
            };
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
            const entry = {
                lineNumber,
                line,
                lineStart,
                lineEnd,
                status: 'over_limit',
                matches: [],
                sectionHeading: currentHeading,
            };
            lines.push(entry);
            if (line.trim()) {
                overLimitLineCount += 1;
                filteredLines.push(entry);
            }
            continue;
        }
        const matches = !inExampleSection ? [...line.matchAll(GEN1_ROLE_MATCH_RE)].map((m) => m[0]) : [];
        if (matches.length > 0) {
            const entry = {
                lineNumber,
                line,
                lineStart,
                lineEnd,
                status: 'gen1_directive',
                matches,
                sectionHeading: currentHeading,
            };
            lines.push(entry);
            gen1DirectiveCount += 1;
            filteredLines.push(entry);
            keptChars = nextChars;
            continue;
        }
        keptChars = nextChars;
        lines.push({
            lineNumber,
            line,
            lineStart,
            lineEnd,
            status: 'keep',
            matches: [],
            sectionHeading: currentHeading,
        });
    }
    return { lines, filteredLines, gen1DirectiveCount, v1SectionLineCount, overLimitLineCount, keptChars };
}
function roleEditorWarnings(text, report) {
    const value = String(text ?? '');
    const effectiveReport = report || inspectRoleV2FilterClient(value, Infinity);
    const bodyLen = effectiveReport.lines
        .filter((item) => item.status !== 'frontmatter' && item.status !== 'v1_section')
        .map((item) => item.line)
        .join('\n')
        .trim().length;
    const warns = [];
    if (bodyLen > roleInjectMax) {
        warns.push(`超出注入上限：有效正文 ${bodyLen} 字符，只有前 ${roleInjectMax} 字符会进入提示词（多余 ${bodyLen - roleInjectMax} 字符不会生效）`);
    }
    return warns;
}
let roleLorebookEntries = [];
let roleLorebookEditingUid = null;
const LORE_LOGIC_LABELS = {
    0: '全部包含',
    1: '不全包含',
    2: '全部排除',
    3: '任一包含',
};
function clearRoleLorebookView(hint = '') {
    roleLorebookEntries = [];
    roleLorebookEditingUid = null;
    const cnt = document.getElementById('roleLorebookCount');
    const box = document.getElementById('roleLorebookList');
    const msg = document.getElementById('loreStatusMsg');
    if (cnt)
        cnt.textContent = '';
    if (msg)
        msg.textContent = '选择或保存角色后即可管理专属世界书';
    if (box)
        box.innerHTML = `<span class="meta">${esc(hint || '暂无世界书词条')}</span>`;
}
function resolveCurrentLoreRoleName() {
    return roleEditorState.mode === 'edit' && roleEditorState.name
        ? roleEditorState.name
        : document.getElementById('newRoleName')?.value?.trim() || '';
}
function renderRoleLorebookList(roleName) {
    const cnt = document.getElementById('roleLorebookCount');
    const box = document.getElementById('roleLorebookList');
    if (!box)
        return;
    const list = Array.isArray(roleLorebookEntries) ? roleLorebookEntries : [];
    const enabledCnt = list.filter((e) => e.enabled !== false).length;
    if (cnt)
        cnt.textContent = list.length ? `（${enabledCnt}/${list.length} 条启用）` : '（暂无）';
    if (!list.length) {
        box.innerHTML = `<span class="meta">「${esc(roleName)}」暂无专属世界书词条；可在上方添加关键词按需唤醒设定，或直接导入带世界书的 SillyTavern 角色卡。</span>`;
        return;
    }
    withPreservedScroll(box, () => {
        box.innerHTML = list
            .map((ent, idx) => {
            const keys = Array.isArray(ent.key) ? ent.key.join(', ') : String(ent.key || '');
            const secKeys = Array.isArray(ent.keysecondary) && ent.keysecondary.length
                ? ` · 条件(${LORE_LOGIC_LABELS[ent.selectiveLogic] || '全部包含'}): ${ent.keysecondary.join(', ')}`
                : '';
            const sticky = Number(ent.sticky) >= 0 ? Number(ent.sticky) : 2;
            const on = ent.enabled !== false;
            const stPill = on ? '<span class="pill g">启用</span>' : '<span class="pill">已停用</span>';
            return (`<div class="v20-row-item" data-lore-idx="${idx}">` +
                `<div style="flex:1;min-width:200px">` +
                `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">${stPill}<strong>${esc(keys || '未填关键词')}</strong><span class="meta">余温 ${sticky} 轮${esc(secKeys)}</span></div>` +
                `<div class="meta" style="margin-top:3px;white-space:pre-wrap;overflow-wrap:anywhere">${esc(String(ent.content || '').slice(0, 180))}</div>` +
                `</div>` +
                `<div class="row" style="gap:6px;flex-shrink:0">` +
                `<button type="button" class="small" data-lore-act="edit" data-lore-idx="${idx}">编辑</button>` +
                `<button type="button" class="small" data-lore-act="toggle" data-lore-idx="${idx}">${on ? '停用' : '启用'}</button>` +
                `<button type="button" class="small is-subtle-danger" data-lore-act="delete" data-lore-idx="${idx}">移除</button>` +
                `</div></div>`);
        })
            .join('');
    });
}
async function persistRoleLorebook(roleName, nextEntries, toastMsg = '') {
    const msg = document.getElementById('loreStatusMsg');
    const r = await api('/api/roles/lorebook', 'POST', { role: roleName, entries: nextEntries });
    if (!r?.ok) {
        if (msg) {
            msg.textContent = r?.error || '保存世界书失败';
            msg.className = 'meta err';
        }
        showConsoleToast(r?.error || '保存世界书失败');
        return false;
    }
    roleLorebookEntries = Array.isArray(r.entries) ? r.entries : nextEntries;
    renderRoleLorebookList(roleName);
    if (msg) {
        msg.textContent = `已保存「${roleName}」世界书（共 ${roleLorebookEntries.length} 条）`;
        msg.className = 'meta ok';
    }
    if (toastMsg)
        showConsoleToast(toastMsg);
    return true;
}
const roleAvatarDataUrlCache = new Map();
const roleAvatarInflightMap = new Map();
let roleAvatarCacheBust = 0;
function invalidateRoleAvatarCache(roleName = '') {
    roleAvatarCacheBust += 1;
    if (!roleName) {
        roleAvatarDataUrlCache.clear();
        return;
    }
    for (const k of Array.from(roleAvatarDataUrlCache.keys())) {
        if (k === roleName || k.startsWith(roleName + '::')) {
            roleAvatarDataUrlCache.delete(k);
        }
    }
}
function buildRoleAvatarSrc(roleName, avatarVer = '') {
    const sidecarObj = typeof window !== 'undefined' ? window.__CAT_SIDECAR__ || null : null;
    const token = (sidecarObj && sidecarObj.consoleToken) ||
        (typeof safeStorageGet === 'function' ? safeStorageGet('consoleToken') : '') ||
        '';
    const q = new URLSearchParams({ name: String(roleName || '') });
    if (avatarVer)
        q.set('v', String(avatarVer));
    if (token)
        q.set('token', token);
    return '/api/roles/avatar?' + q.toString();
}
function roleAvatarInitial(label) {
    const clean = String(label || '').trim();
    if (!clean)
        return '卡';
    const cp = Array.from(clean)[0];
    return (cp || '卡').toUpperCase();
}
function bindRoleAvatarImg(imgEl, fallbackEl, roleName, avatarFile = '') {
    if (!imgEl || !roleName || !avatarFile) {
        if (imgEl) {
            imgEl.hidden = true;
            imgEl.removeAttribute('src');
        }
        if (fallbackEl) {
            fallbackEl.hidden = false;
            fallbackEl.textContent = roleAvatarInitial(roleName);
        }
        return;
    }
    const cacheKey = `${roleName}::${avatarFile}::${roleAvatarCacheBust}`;
    imgEl.dataset.roleAvatarKey = cacheKey;
    const showLoaded = (srcUrl) => {
        if (imgEl.dataset.roleAvatarKey !== cacheKey)
            return;
        imgEl.src = srcUrl;
        imgEl.hidden = false;
        if (fallbackEl)
            fallbackEl.hidden = true;
    };
    const showFallback = () => {
        if (imgEl.dataset.roleAvatarKey !== cacheKey)
            return;
        imgEl.hidden = true;
        if (fallbackEl) {
            fallbackEl.hidden = false;
            fallbackEl.textContent = roleAvatarInitial(roleName);
        }
    };
    const cached = roleAvatarDataUrlCache.get(cacheKey);
    if (cached) {
        showLoaded(cached);
        return;
    }
    const loadViaJsonApi = () => {
        if (imgEl.dataset.fallbackTried === cacheKey) {
            showFallback();
            return;
        }
        imgEl.dataset.fallbackTried = cacheKey;
        const chunkFetcher = (typeof window !== 'undefined' && window.__catFetchChunkedImageDataUrl) ||
            (typeof fetchChunkedImageDataUrl === 'function' ? fetchChunkedImageDataUrl : null);
        const jsonUrl = `/api/roles/avatar?name=${encodeURIComponent(roleName)}&format=json`;
        let task = roleAvatarInflightMap.get(cacheKey);
        if (!task) {
            task = (chunkFetcher ? chunkFetcher(jsonUrl) : api(jsonUrl)).finally(() => {
                roleAvatarInflightMap.delete(cacheKey);
            });
            roleAvatarInflightMap.set(cacheKey, task);
        }
        void task
            .then((r) => {
            if (r?.ok && r.dataUrl) {
                if (roleAvatarDataUrlCache.size >= 80) {
                    const oldest = roleAvatarDataUrlCache.keys().next().value;
                    if (oldest !== undefined)
                        roleAvatarDataUrlCache.delete(oldest);
                }
                roleAvatarDataUrlCache.set(cacheKey, r.dataUrl);
                showLoaded(r.dataUrl);
            }
            else {
                showFallback();
            }
        })
            .catch(() => {
            showFallback();
        });
    };
    if (typeof window !== 'undefined' && window.__CAT_SIDECAR__) {
        loadViaJsonApi();
        return;
    }
    imgEl.onerror = () => loadViaJsonApi();
    imgEl.onload = () => {
        if (imgEl.dataset.roleAvatarKey === cacheKey) {
            imgEl.hidden = false;
            if (fallbackEl)
                fallbackEl.hidden = true;
        }
    };
    imgEl.src = buildRoleAvatarSrc(roleName, `${avatarFile}-${roleAvatarCacheBust}`);
}
function extractYamlNameFromMarkdownClient(mdText, fallbackStem) {
    const norm = String(mdText ?? '')
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n');
    const lines = norm.split('\n');
    const endIdx = detectLeadingFrontmatterEndClient(lines);
    if (endIdx > 0) {
        for (let i = 1; i < endIdx; i += 1) {
            const m = /^name\s*:\s*(.+)$/.exec(lines[i].trim());
            if (m) {
                const rawVal = m[1]
                    .trim()
                    .replace(/^["']|["']$/g, '')
                    .trim();
                if (rawVal)
                    return rawVal;
            }
        }
    }
    return fallbackStem || '导入角色';
}
document.getElementById('roleImportCardBtn')?.addEventListener('click', () => {
    document.getElementById('roleImportCardInput')?.click();
});
document.getElementById('roleImportCardInput')?.addEventListener('change', async function () {
    const file = this.files && this.files[0];
    this.value = '';
    if (!file)
        return;
    if (file.size > 12 * 1024 * 1024) {
        showConsoleToast('角色卡文件过大（上限 12MB）');
        return;
    }
    const btn = document.getElementById('roleImportCardBtn');
    if (btn)
        btn.disabled = true;
    setRoleMsg(`正在解析角色卡「${file.name}」…`);
    try {
        if (/\.(md|markdown)$/i.test(file.name) || file.type === 'text/markdown') {
            const text = await file.text();
            const stem = file.name.replace(/\.(md|markdown)$/i, '').replace(/^card\.[A-Za-z0-9-]+$/i, '');
            const rawName = extractYamlNameFromMarkdownClient(text, stem);
            const safeName = String(rawName || '导入角色')
                .trim()
                .replace(/[^\p{L}\p{N}_-]+/gu, '-')
                .replace(/-+/g, '-')
                .replace(/^-|-$/g, '')
                .slice(0, 40) || '导入角色';
            const r = await api('/api/roles', 'POST', { name: safeName, content: text });
            if (!r?.ok) {
                setRoleMsg(r?.error || '导入 Markdown 角色卡失败', false);
                showConsoleToast(r?.error || '导入 Markdown 角色卡失败');
                return;
            }
            showConsoleToast(`已导入 YAML/Markdown 角色卡「${safeName}」`);
            await refreshRoles({ force: true });
            await openRoleForEdit(safeName, { scrollToEditor: true });
            return;
        }
        const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('读取文件失败'));
            reader.readAsDataURL(file);
        });
        const r = await api('/api/roles/import-card', 'POST', { data: dataUrl, overwrite: true });
        if (!r?.ok) {
            setRoleMsg(r?.error || '导入角色卡失败', false);
            showConsoleToast(r?.error || '导入角色卡失败');
            return;
        }
        invalidateRoleAvatarCache(r.role);
        if (r.selfRefSync?.synced)
            notifySelfRefSynced();
        const loreTip = r.loreEntriesSaved > 0 ? `（含内嵌世界书 ${r.loreEntriesSaved} 条）` : '';
        showConsoleToast(`已导入角色卡「${r.role}」${loreTip}`);
        await refreshRoles({ force: true });
        await openRoleForEdit(r.role, { scrollToEditor: true });
        if (r.loreEntriesSaved > 0) {
            const loreDet = document.getElementById('roleLorebookDetails');
            if (loreDet)
                loreDet.open = true;
        }
    }
    catch (err) {
        setRoleMsg('导入失败：' + (err?.message ?? err), false);
        showConsoleToast('导入失败：' + (err?.message ?? err));
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
});
let lastRolesRenderSig = '';
async function refreshRoles({ force = false } = {}) {
    if (typeof refreshCompanionState === 'function') {
        void refreshCompanionState({ fillForm: !compFormLoaded });
    }
    if (typeof refreshGroupStyles === 'function') {
        void refreshGroupStyles();
    }
    try {
        const r = await api('/api/roles');
        if (r.limits?.injectMaxChars) {
            roleInjectMax = Number(r.limits.injectMaxChars) || roleInjectMax;
            const input = document.getElementById('roleInjectMax');
            if (input && document.activeElement !== input)
                input.value = String(roleInjectMax);
        }
        const names = Array.isArray(r.roles) ? r.roles : [];
        if (r.overrides && typeof r.overrides === 'object' && typeof sessionRoleOverridesCache !== 'undefined') {
            sessionRoleOverridesCache = r.overrides;
        }
        const activeOverrides = r.overrides && typeof r.overrides === 'object' ? r.overrides : {};
        roleCache =
            Array.isArray(r.summaries) && r.summaries.length === names.length
                ? r.summaries
                : names.map((name) => ({ name, chars: 0, bytes: 0, excerpt: '', truncated: false }));
        if (roleEditorState.mode === 'edit' && roleEditorState.name) {
            refreshRoleEditorAvatarBar(roleEditorState.name);
        }
        refreshRoleTrialSessionBar(roleEditorState.mode === 'edit' ? roleEditorState.name : '');
        const nextSig = JSON.stringify({
            current: r.current || '',
            overrides: activeOverrides,
            editMode: roleEditorState.mode,
            editName: roleEditorState.name || '',
            injectMax: roleInjectMax,
            avatarBust: roleAvatarCacheBust,
            items: roleCache.map((it) => [
                it.name,
                it.chars,
                it.bytes,
                it.excerpt,
                it.truncated,
                it.hasModeTags,
                it.injectedV1,
                it.injectedV2,
                it.avatar || '',
                Boolean(it.hasAvatar),
                it.tagline || '',
                it.version || '',
                Array.isArray(it.tags) ? it.tags.join(',') : '',
            ]),
        });
        const box = document.getElementById('roleList');
        const pillEl = document.getElementById('personaActiveRolePill');
        if (pillEl) {
            pillEl.textContent = r.current ? `当前：${r.current}` : '当前：未启用角色';
            pillEl.className = r.current ? 'pill g' : 'pill';
        }
        if (!force && nextSig === lastRolesRenderSig && box && box.children.length > 0) {
            const hint = document.getElementById('roleListHint');
            if (hint)
                hint.textContent = roleCache.length ? `共 ${roleCache.length} 个 · 当前启用：${r.current || '无'}` : '';
            return;
        }
        lastRolesRenderSig = nextSig;
        box.replaceChildren();
        if (!roleCache.length) {
            const empty = document.createElement('div');
            empty.className = 'empty-state';
            empty.innerHTML =
                '<strong>还没有人格</strong><p>可打开「人格集市 (agy-soul)」一键领养官方/社区角色卡，或在下方新建人格。</p>';
            box.appendChild(empty);
        }
        appendRoleCards(r, activeOverrides, box);
        if (!window.__rolesInitialStaggered &&
            currentConsolePage === 'persona' &&
            typeof window.staggerRevealCards === 'function') {
            window.__rolesInitialStaggered = true;
            window.staggerRevealCards(box.querySelectorAll('.persona-item'), { baseDelay: 40, stepMs: 42 });
        }
        const hint = document.getElementById('roleListHint');
        if (hint)
            hint.textContent = roleCache.length ? `共 ${roleCache.length} 个 · 当前启用：${r.current || '无'}` : '';
        renderRoleEditor();
        // 仅在首次进入页面时默认预载当前启用角色到编辑器；手动点击清空/新建后不被 4 秒轮询覆盖
        if (!window.__initialRolePreloaded &&
            roleEditorState.mode === 'new' &&
            !document.getElementById('newRoleName').value &&
            r.current &&
            names.includes(r.current)) {
            window.__initialRolePreloaded = true;
            void openRoleForEdit(r.current, { scrollToEditor: false });
        }
        else if (names.length > 0) {
            window.__initialRolePreloaded = true;
        }
    }
    catch (error) {
        document.getElementById('roleList').textContent = '加载失败：' + (error?.message ?? error);
    }
}
// ── 结构化灵魂锚点 (anchor) 快捷栏与 YAML Frontmatter 双向同步 ──────────────────
function parseRoleYamlQuickFieldsClient(rawMd) {
    const norm = String(rawMd ?? '')
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n');
    const lines = norm.split('\n');
    const endIdx = detectLeadingFrontmatterEndClient(lines);
    const out = {
        hasFrontmatter: endIdx > 0,
        endIdx,
        lines,
        fields: { anchor: '', tagline: '', tags: '', author: '', license: '', avatarCredit: '' },
        rawKeys: [],
        extraMap: {},
    };
    if (endIdx <= 0)
        return out;
    for (let i = 1; i < endIdx; i += 1) {
        const line = lines[i];
        const m = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line);
        if (!m)
            continue;
        const key = m[1];
        let val = m[2].trim();
        if (!val) {
            const listItems = [];
            let j = i + 1;
            while (j < endIdx && /^\s*-\s+/.test(lines[j])) {
                listItems.push(lines[j].replace(/^\s*-\s+/, '')
                    .trim()
                    .replace(/^["']|["']$/g, ''));
                j += 1;
            }
            if (listItems.length) {
                val = listItems.join(', ');
                i = j - 1;
            }
        }
        else if (val.startsWith('[') && val.endsWith(']')) {
            val = val
                .slice(1, -1)
                .split(',')
                .map((x) => x.trim().replace(/^["']|["']$/g, ''))
                .filter(Boolean)
                .join(', ');
        }
        else if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            try {
                val = val.startsWith('"') ? JSON.parse(val) : val.slice(1, -1).replace(/''/g, "'");
            }
            catch {
                val = val.slice(1, -1);
            }
        }
        out.rawKeys.push(key);
        out.extraMap[key] = val;
        if (Object.hasOwn(out.fields, key)) {
            out.fields[key] = String(val ?? '');
        }
    }
    return out;
}
function formatYamlScalarClient(val) {
    const s = String(val ?? '').trim();
    if (!s)
        return '""';
    if (/[:#\[\]{}&*!|>'"%@`]|^[-?]|\n/.test(s) || /^\s|\s$/.test(s)) {
        return JSON.stringify(s);
    }
    return s;
}
function canPollPetStatus(busy) {
    return !document.hidden && !busy;
}
