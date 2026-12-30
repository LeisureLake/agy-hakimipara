/**
 * 控制台全局功能搜索、动态扩展检索与 Portal 弹层定位模块 (public/views/console-search.js)
 *
 * 自 public/views/router.js 拆分解耦，同时修复原地热重载 (document.write) 下 window resize/scroll 监听与孤儿 Portal 节点泄漏。
 */
const searchInput = document.getElementById('consoleSearch');
const searchResults = document.getElementById('searchResults');
if (searchResults && typeof document !== 'undefined' && document.body) {
    document.querySelectorAll('body > #searchResults').forEach((staleEl) => {
        if (staleEl !== searchResults)
            staleEl.remove();
    });
    if (searchResults.parentElement !== document.body) {
        document.body.appendChild(searchResults);
    }
}
function positionConsoleSearchResults() {
    if (!searchResults || !searchInput)
        return;
    const anchor = searchInput.closest('.search-wrap') || searchInput;
    const rect = anchor.getBoundingClientRect();
    if (!rect || rect.width <= 0)
        return;
    const maxW = Math.min(rect.width, Math.max(260, window.innerWidth - 24));
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - maxW - 12));
    searchResults.style.position = 'fixed';
    searchResults.style.top = `${Math.round(rect.bottom + 8)}px`;
    searchResults.style.left = `${Math.round(left)}px`;
    searchResults.style.right = 'auto';
    searchResults.style.width = `${Math.round(maxW)}px`;
    searchResults.style.zIndex = '90';
}
function isConsoleSearchOpen() {
    return Boolean(searchResults &&
        !searchResults.hidden &&
        !(searchResults.classList && searchResults.classList.contains('is-pop-closing')));
}
if (typeof window !== 'undefined') {
    if (typeof window.__catConsoleSearchReposition === 'function') {
        window.removeEventListener('resize', window.__catConsoleSearchReposition);
        window.removeEventListener('scroll', window.__catConsoleSearchReposition, true);
    }
    window.__catConsoleSearchReposition = () => {
        if (isConsoleSearchOpen())
            positionConsoleSearchResults();
    };
    window.addEventListener('resize', window.__catConsoleSearchReposition, { passive: true });
    window.addEventListener('scroll', window.__catConsoleSearchReposition, { passive: true, capture: true });
}
const featureIndex = [];
// Standalone search views can load without the router.
const searchControlLabels = typeof indexConsoleLabels === 'function' ? indexConsoleLabels() : {
    get: (control) => control.labels?.[0],
};
document.querySelectorAll('section[data-page]').forEach((section) => {
    if (section.style.display === 'none')
        return;
    const page = section.dataset.page;
    const secTitle = section.querySelector('h2')?.textContent || section.querySelector('strong')?.textContent || page;
    const secDevOnly = Boolean(section.closest('[data-dev-only="1"]'));
    featureIndex.push({
        page,
        label: secTitle,
        target: section,
        devOnly: secDevOnly,
        synonyms: buildSearchSynonyms(secTitle),
    });
    section
        .querySelectorAll('details.settings-group>summary,input,textarea,select')
        .forEach((el) => {
        const hid = el.closest('[hidden]');
        if (hid && hid !== section && !hid.hasAttribute('data-v2-panel') && !hid.classList.contains('mem-panel'))
            return;
        const det = el.closest('details.settings-group');
        if (det && (det.hidden || det.style.display === 'none'))
            return;
        const label = el.tagName === 'SUMMARY'
            ? el.textContent
            : el.getAttribute('aria-label') || searchControlLabels.get(el)?.textContent || el.placeholder;
        if (!label)
            return;
        const cleanLabel = label.trim();
        const rawGroup = el.tagName !== 'SUMMARY' ? det?.querySelector(':scope > summary')?.textContent : '';
        const groupLabel = rawGroup ? rawGroup.replace(/（[^）]*）/g, '').trim() : '';
        const devOnly = Boolean(el.closest('[data-dev-only="1"], #v2PanelAdvanced'));
        featureIndex.push({
            page,
            label: cleanLabel,
            groupLabel,
            devOnly,
            synonyms: buildSearchSynonyms(`${cleanLabel} ${groupLabel} ${secTitle}`),
            target: el,
        });
    });
});
const openUpdaterSearchBtn = document.getElementById('openUpdaterBtn');
if (openUpdaterSearchBtn) {
    featureIndex.push({
        page: 'operations',
        label: '插件版本与在线升级控制（含 Beta 尝鲜版独立开关）',
        target: openUpdaterSearchBtn,
        openUpdaterModal: true,
    });
}
function syncConsoleSearchHighlight(btn, immediate = false) {
    if (!searchResults)
        return;
    const hl = searchResults.querySelector('.lg-search-hl');
    if (!hl)
        return;
    if (!btn || !searchResults.contains(btn)) {
        hl.classList.remove('is-active');
        return;
    }
    const y = Number(btn.offsetTop) || 0;
    const h = Number(btn.offsetHeight) || 36;
    if (immediate || !hl.classList.contains('is-active')) {
        hl.classList.add('is-snap');
    }
    else {
        hl.classList.remove('is-snap');
    }
    hl.style.height = `${h}px`;
    hl.style.transform = `translate3d(0, ${y}px, 0)`;
    hl.classList.add('is-active');
}
function closeConsoleSearch(opts) {
    if (!searchResults || !searchInput)
        return;
    searchInput.setAttribute('aria-expanded', 'false');
    const popCtrl = typeof window !== 'undefined' ? window.__lgPopover : null;
    if (popCtrl && typeof popCtrl.close === 'function') {
        popCtrl.close(searchResults, searchInput, { immediate: Boolean(opts && opts.immediate) });
    }
    else {
        searchResults.hidden = true;
    }
}
if (typeof window !== 'undefined') {
    window.closeConsoleSearch = closeConsoleSearch;
    window.isConsoleSearchOpen = isConsoleSearchOpen;
}
const EXT_SEARCH_MODULE_LABELS = {
    daily: '日常与人格',
    behavior: '群聊与行为',
    channels: '渠道与连接',
    ops: '管理与运维',
};
function resolveSearchModuleLabel(modId) {
    const clean = String(modId || 'ops')
        .trim()
        .toLowerCase();
    const fromLogic = globalThis.SidebarNavLogic?.getModuleMeta?.(clean)?.label;
    return fromLogic || EXT_SEARCH_MODULE_LABELS[clean] || '管理与运维';
}
function extensionCommandLabels(commands) {
    const labels = [];
    if (!Array.isArray(commands))
        return labels;
    for (const item of commands) {
        const label = String(typeof item === 'string' ? item : item?.command || item?.name || '').trim();
        if (label)
            labels.push(label);
    }
    return labels;
}
function developerSearchResults(query) {
    if (!query || !'插件开发 开发我的插件 插件自检 sdk mod 投稿'.includes(query.toLowerCase()))
        return [];
    return [{ page: 'market', label: '插件开发者中心', caption: '模板 · SDK · 自检与投稿', onSelect: () => void openDeveloperCenter() }];
}
function collectDynamicExtensionSearchMatches(query) {
    const primaryEntries = developerSearchResults(query);
    const settingEntries = [];
    const installedMap = window.__installedExtensionsMap instanceof Map
        ? window.__installedExtensionsMap
        : new Map();
    for (const ext of installedMap.values()) {
        if (!ext || !ext.id)
            continue;
        const extId = String(ext.id).trim();
        const titleLabel = String(ext.capsuleLabel || ext.name || extId).trim();
        const modLabel = resolveSearchModuleLabel(ext.module);
        const cmds = extensionCommandLabels(ext.commands);
        const tags = Array.isArray(ext.tags) ? ext.tags.map((t) => String(t || '').trim()).filter(Boolean) : [];
        const hay = [
            '已装插件',
            '插件胶囊',
            modLabel,
            extId,
            ext.name,
            ext.capsuleLabel,
            ext.capsuleId,
            ext.description,
            ...cmds,
            ...tags,
        ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
        if (hay.includes(query)) {
            const matchedCmd = cmds.find((c) => c.toLowerCase().includes(query));
            primaryEntries.push({
                page: `ext:${extId}`,
                label: matchedCmd ? `${titleLabel} (${matchedCmd})` : titleLabel,
                caption: `已装插件 · ${modLabel}`,
                onSelect: () => {
                    setConsolePage(`ext:${extId}`, { focus: true });
                },
            });
        }
        const settings = Array.isArray(ext.settings) ? ext.settings : [];
        for (const s of settings) {
            if (!s || !s.key)
                continue;
            const sKey = String(s.key).trim();
            const sLabel = String(s.label || sKey).trim();
            const sHay = ['插件设置', titleLabel, ext.name, extId, sKey, sLabel, s.description, s.placeholder]
                .filter(Boolean)
                .join(' ')
                .toLowerCase();
            if (!sHay.includes(query))
                continue;
            settingEntries.push({
                page: `ext:${extId}`,
                label: `${titleLabel} · ${sLabel}`,
                caption: '插件设置',
                onSelect: () => {
                    setConsolePage(`ext:${extId}`, { focus: true });
                    const fieldId = `ext_cap_cfg_${extId}_${sKey}`;
                    const rawEl = document.getElementById(fieldId);
                    if (!rawEl)
                        return;
                    const aqBtn = rawEl.parentElement?.querySelector?.('.aq-select-btn');
                    const focusEl = rawEl.classList?.contains('aq-native-hidden') && aqBtn ? aqBtn : rawEl;
                    const rowEl = rawEl.closest?.('.ext-field-row') || focusEl;
                    rowEl.scrollIntoView?.({ block: 'center', behavior: 'instant' });
                    focusEl.focus?.({ preventScroll: true });
                    rowEl.classList?.add?.('search-highlight');
                    setTimeout(() => rowEl.classList?.remove?.('search-highlight'), 2000);
                },
            });
        }
    }
    const marketList = typeof window.__getExtensionMarketList === 'function' ? window.__getExtensionMarketList() : [];
    if (Array.isArray(marketList)) {
        for (const item of marketList) {
            if (!item || !item.id)
                continue;
            const itemId = String(item.id).trim();
            if (!itemId || installedMap.has(itemId))
                continue;
            const modLabel = resolveSearchModuleLabel(item.module);
            const cmds = extensionCommandLabels(item.commands);
            const tags = Array.isArray(item.tags) ? item.tags.map((t) => String(t || '').trim()).filter(Boolean) : [];
            const mktHay = [
                '插件商店',
                '扩展市场',
                modLabel,
                itemId,
                item.name,
                item.capsuleLabel,
                item.summary,
                item.description,
                item.author,
                ...cmds,
                ...tags,
            ]
                .filter(Boolean)
                .join(' ')
                .toLowerCase();
            if (!mktHay.includes(query))
                continue;
            const baseName = String(item.name || itemId).trim();
            primaryEntries.push({
                page: 'market',
                label: item.version ? `${baseName} (v${item.version})` : baseName,
                caption: `插件商店 · ${item.installed ? '已安装' : '可获取'}`,
                onSelect: () => {
                    if (typeof window.openExtensionMarket === 'function') {
                        window.openExtensionMarket({ tab: 'browse', module: '', highlightId: itemId });
                    }
                    else {
                        setConsolePage('market', { focus: true });
                    }
                },
            });
        }
    }
    return { primaryEntries, settingEntries };
}
if (searchInput && searchResults) {
    searchInput.addEventListener('input', () => {
        const query = searchInput.value.trim().toLowerCase();
        if (!query)
            return closeConsoleSearch();
        const popCtrl = typeof window !== 'undefined' ? window.__lgPopover : null;
        if (popCtrl && typeof popCtrl.cancelClose === 'function')
            popCtrl.cancelClose(searchResults);
        searchResults.replaceChildren();
        const staticHits = featureIndex.filter((entry) => {
            const pageTitle = consolePages[entry.page]?.[0] || entry.page;
            const hay = `${pageTitle} ${entry.groupLabel || ''} ${entry.label} ${entry.synonyms || ''} ${entry.target?.id || ''}`.toLowerCase();
            return hay.includes(query);
        });
        const staticSections = staticHits.filter((entry) => entry.target?.tagName === 'SECTION');
        const staticControls = staticHits.filter((entry) => entry.target?.tagName !== 'SECTION');
        const dynHits = collectDynamicExtensionSearchMatches(query);
        const matches = [
            ...staticSections,
            ...dynHits.primaryEntries,
            ...dynHits.settingEntries,
            ...staticControls,
        ].slice(0, 12);
        if (!matches.length) {
            const empty = document.createElement('p');
            empty.textContent = '未找到匹配功能，试试「唤醒」「白名单」或「插件商店」。';
            searchResults.append(empty);
        }
        else {
            const hl = document.createElement('div');
            hl.className = 'lg-search-hl';
            hl.setAttribute('aria-hidden', 'true');
            searchResults.append(hl);
        }
        const devOn = isDevModeActive();
        matches.forEach((entry, idx) => {
            const button = document.createElement('button');
            button.type = 'button';
            if (idx === 0)
                button.classList.add('is-search-active');
            const title = document.createElement('span');
            title.textContent = entry.label;
            const caption = document.createElement('small');
            const baseCap = entry.caption || (entry.openUpdaterModal ? '升级控制面板' : consolePages[entry.page]?.[0] || entry.page);
            const withGroup = entry.groupLabel && !entry.caption ? `${baseCap} · ${entry.groupLabel}` : baseCap;
            caption.textContent = entry.devOnly && !devOn ? `${withGroup} · 需开启开发者模式` : withGroup;
            button.append(title, caption);
            button.addEventListener('click', () => {
                if (typeof entry.onSelect === 'function') {
                    closeConsoleSearch();
                    entry.onSelect();
                    return;
                }
                if (entry.openUpdaterModal) {
                    closeConsoleSearch();
                    openUpdaterSearchBtn?.click();
                    return;
                }
                if (entry.devOnly && !isDevModeActive() && typeof window.setConsoleDevMode === 'function') {
                    window.setConsoleDevMode(true);
                }
                const hostSec = entry.target.closest('section[id]');
                setConsolePage(entry.page, { target: hostSec ? hostSec.id : entry.target.id || '' });
                const personaPanel = entry.target.closest('[data-persona-panel]');
                if (personaPanel && typeof setPersonaMainTab === 'function') {
                    setPersonaMainTab(personaPanel.dataset.personaPanel);
                }
                const v2Panel = entry.target.closest('[data-v2-panel]');
                if (v2Panel && typeof setV2MainTab === 'function') {
                    setV2MainTab(v2Panel.dataset.v2Panel);
                }
                else if ((hostSec?.id === 'section-v2-factcheck' ||
                    hostSec?.id === 'section-v2-trpg' ||
                    hostSec?.id === 'section-v2-tabletop' ||
                    hostSec?.id === 'section-v2-qzone' ||
                    hostSec?.id === 'section-v2-idiom') &&
                    typeof setV2MainTab === 'function') {
                    if (typeof setV2AddonTab === 'function')
                        setV2AddonTab(hostSec.id, { animate: false });
                    setV2MainTab('addons');
                }
                if (hostSec && typeof window.revealSectionInSubTabs === 'function') {
                    window.revealSectionInSubTabs(entry.page, hostSec.id);
                }
                let ancestor = entry.target.closest('details');
                while (ancestor) {
                    ancestor.open = true;
                    ancestor = ancestor.parentElement.closest('details');
                }
                if (entry.target.closest('.slang-panel')) {
                    const panels = {
                        slangPanelCandidate: 'candidate',
                        slangPanelConfirmed: 'confirmed',
                        slangPanelRejected: 'rejected',
                    };
                    setSlangTab(panels[entry.target.closest('.slang-panel').id]);
                }
                closeConsoleSearch();
                const highlightEl = entry.target.closest('.setting-row, .wake-slider-item, .sc-slider-cell, .ov-cap-row, .lg-inset-row, .row') || entry.target;
                highlightEl.scrollIntoView({ block: 'center', behavior: 'instant' });
                if (!entry.target.hasAttribute('tabindex') &&
                    !entry.target.matches('input,textarea,select,button,summary'))
                    entry.target.tabIndex = -1;
                entry.target.focus({ preventScroll: true });
                highlightEl.classList.remove('search-highlight');
                void highlightEl.offsetWidth;
                highlightEl.classList.add('search-highlight');
                setTimeout(() => highlightEl.classList.remove('search-highlight'), 2000);
            });
            searchResults.append(button);
        });
        positionConsoleSearchResults();
        if (popCtrl && typeof popCtrl.open === 'function') {
            popCtrl.open(searchResults, searchInput);
        }
        else {
            searchResults.hidden = false;
        }
        searchInput.setAttribute('aria-expanded', 'true');
        const firstBtn = searchResults.querySelector('button');
        if (firstBtn)
            syncConsoleSearchHighlight(firstBtn, true);
    });
    const activateResult = (event) => {
        const btn = event.target?.closest?.('button');
        if (!btn || !searchResults.contains(btn))
            return;
        searchResults
            .querySelectorAll('button.is-search-active')
            .forEach((b) => b.classList.remove('is-search-active'));
        btn.classList.add('is-search-active');
        syncConsoleSearchHighlight(btn, false);
    };
    searchResults.addEventListener('pointerover', activateResult);
    searchResults.addEventListener('focusin', activateResult);
    searchInput.addEventListener('keydown', (event) => {
        if (event.key === 'Escape')
            closeConsoleSearch();
        if ((event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter') && isConsoleSearchOpen()) {
            const items = Array.from(searchResults.querySelectorAll('button'));
            if (!items.length)
                return;
            event.preventDefault();
            const target = event.key === 'ArrowUp' ? items[items.length - 1] : items[0];
            target.focus();
            if (event.key === 'Enter')
                target.click();
        }
    });
    document.addEventListener('click', (event) => {
        if (!event.target.closest('.search-wrap') &&
            !(searchResults && searchResults.contains(event.target))) {
            closeConsoleSearch();
        }
    });
    searchResults.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            closeConsoleSearch();
            searchInput.focus();
            return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const items = Array.from(searchResults.querySelectorAll('button'));
            if (!items.length)
                return;
            event.preventDefault();
            const curIdx = items.indexOf(document.activeElement);
            const nextIdx = event.key === 'ArrowDown' ? (curIdx + 1) % items.length : curIdx <= 0 ? items.length - 1 : curIdx - 1;
            items[nextIdx].focus();
        }
    });
}
if (typeof window !== 'undefined' && window.HakimiViews && typeof window.HakimiViews.register === 'function') {
    window.HakimiViews.register('console-search', {
        loadedAt: Date.now(),
    }, { allowOverride: true });
}
