function createPetUpdate(pet) {
    const { make, button, send } = pet.base;
    const { state } = pet;
    function renderUpdate() {
        if (!state.updateCard)
            return;
        state.updateCard.replaceChildren();
        const title = make('div', 'update-title', state.updateCard);
        make('span', 'update-paw', title).textContent = '🐾';
        make('b', '', title).textContent = state.ui.update_title;
        const version = [
            state.updateState.currentVersion && `v${state.updateState.currentVersion}`,
            state.updateState.currentSha?.slice(0, 7),
        ]
            .filter(Boolean)
            .join(' · ');
        if (version)
            make('span', 'update-version', title).textContent = version;
        const status = make('div', 'panel-note update-status', state.updateCard);
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'polite');
        status.textContent = state.ui[`update_status_${state.updateState.phase}`] || state.ui.update_status_idle;
        if (['available', 'manual'].includes(state.updateState.phase) &&
            (state.updateState.latestVersion || state.updateState.latestSha)) {
            status.textContent += ` (${state.updateState.latestVersion ? `v${state.updateState.latestVersion}` : state.updateState.latestSha.slice(0, 7)})`;
        }
        if (state.updateState.reason)
            make('div', 'panel-note update-reason', state.updateCard).textContent =
                state.ui[`update_reason_${state.updateState.reason}`] || '';
        const action = button('update-button', state.updateCard);
        const install = state.updateState.phase === 'available' && state.updateState.canInstall;
        const targetVer = state.updateState.latestVersion || state.updateState.latestSha?.slice(0, 7) || '';
        const installLabel = pet.desktop
            .fillIn(state.ui.update_install || '✨ One-click update to v{version}', {
            version: targetVer,
        })
            .replace(/\s+v$/, '');
        action.textContent = install
            ? installLabel
            : state.updateState.phase === 'checking'
                ? state.ui.update_checking
                : state.updateState.phase === 'installing'
                    ? state.ui.update_installing
                    : state.updateState.phase === 'installed'
                        ? state.ui.update_installed
                        : state.ui.update_check;
        action.disabled = ['checking', 'installing', 'installed'].includes(state.updateState.phase);
        action.addEventListener('click', () => send({ type: install ? 'update_install' : 'update_check' }));
        if (install) {
            button('update-button soft', state.updateCard, state.ui.update_recheck || state.ui.update_check || '🐾 Check again', () => send({ type: 'update_check' }));
        }
        const upstreamHref = state.updateState.phase === 'available'
            ? state.updateState.releaseUrl || state.updateState.repoUrl || ''
            : state.updateState.repoUrl || '';
        if (upstreamHref) {
            const repoLink = make('a', 'update-button soft', state.updateCard);
            repoLink.href = upstreamHref;
            repoLink.target = '_blank';
            repoLink.rel = 'noopener noreferrer';
            repoLink.style.display = 'block';
            repoLink.style.boxSizing = 'border-box';
            repoLink.style.textAlign = 'center';
            repoLink.style.textDecoration = 'none';
            repoLink.textContent =
                state.updateState.phase === 'available'
                    ? state.ui.update_open_release || '↗ View Upstream Release'
                    : state.ui.update_open_repo || '↗ Author Repo';
        }
    }
    // The floating desktop window: what it is doing, and the one button that moves it along.
    return { renderUpdate };
}
function createPetDesktop(pet) {
    const { make, t, button, send, root, home, desk } = pet.base;
    const { state } = pet;
    function renderDesktop() {
        if (!state.deskCard)
            return;
        state.deskCard.replaceChildren();
        state.deskCard.style.display = state.desktopState.supported ? '' : 'none';
        if (!state.desktopState.supported)
            return;
        const title = make('div', 'update-title', state.deskCard);
        make('span', 'update-paw', title).textContent = '🪟';
        make('b', '', title).textContent = t('section_desktop', 'Floating desktop pet');
        const status = make('div', 'panel-note update-status', state.deskCard);
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'polite');
        const action = (label, what, soft) => button(`update-button${soft ? ' soft' : ''}`, state.deskCard, label, () => send({ type: 'desktop', action: what }));
        const shortcut = () => {
            if (!shortcutKeys)
                return;
            const hint = make('div', 'desk-hint', state.deskCard);
            const [before, after = ''] = t('desktop_shortcut', 'Show or hide me: {key}').split('{key}');
            hint.append(before);
            make('kbd', '', hint).textContent = shortcutKeys;
            hint.append(after);
        };
        const { installed, enabled, running, connected, installing, progress, error } = state.desktopState;
        if (installing) {
            const phase = progress?.phase || 'download';
            const percent = progress?.total ? Math.round((progress.received / progress.total) * 100) : 0;
            status.textContent =
                phase === 'download'
                    ? fillIn(t('desktop_downloading', 'Downloading… {percent}%'), { percent })
                    : t(`desktop_${phase === 'verify' ? 'verifying' : 'unpacking'}`, '…');
            const bar = make('div', 'desk-progress', state.deskCard);
            make('span', '', bar).style.width = `${phase === 'download' ? Math.max(4, percent) : 100}%`;
            return;
        }
        if (!installed) {
            status.textContent =
                error === 'setup_failed'
                    ? t('desktop_error_setup')
                    : t('desktop_intro', 'Let me float anywhere on your desktop, over every app.');
            action(error === 'setup_failed'
                ? t('desktop_retry', 'Try again')
                : t('desktop_setup', '✨ Set up floating pet'), 'setup');
            make('div', 'desk-hint', state.deskCard).textContent = t('desktop_setup_size', '');
            if (state.desktopState.setupCommand) {
                make('div', 'desk-hint', state.deskCard).textContent = t('desktop_or_run', 'Or run this in a terminal:');
                const row = make('div', 'desk-cmd', state.deskCard);
                const code = make('code', '', row);
                code.textContent = state.desktopState.setupCommand;
                const copy = button('', row, t('desktop_copy', 'Copy'), async () => {
                    try {
                        await navigator.clipboard.writeText(state.desktopState.setupCommand);
                    }
                    catch {
                        const range = document.createRange();
                        range.selectNodeContents(code);
                        const selection = root.getSelection ? root.getSelection() : window.getSelection();
                        selection?.removeAllRanges();
                        selection?.addRange(range);
                    }
                    copy.textContent = t('desktop_copied', 'Copied!');
                    setTimeout(() => {
                        copy.textContent = t('desktop_copy', 'Copy');
                    }, 1600);
                });
            }
            return;
        }
        if (error === 'crashed') {
            status.textContent = t('desktop_error_crashed');
            action(t('desktop_retry', 'Try again'), 'resume');
            return;
        }
        if (enabled) {
            status.textContent =
                running && (connected || home === 'desktop') ? t('desktop_running') : t('desktop_starting');
            action(t('desktop_back', 'Back to the side pane'), 'pause', true);
            shortcut();
            return;
        }
        status.textContent = t('desktop_paused');
        action(t('desktop_float', 'Float on the desktop'), 'resume');
    }
    // The show/hide shortcut as the keyboard prints it. The desktop window says which one it got;
    // elsewhere the first choice is shown.
    const keyLabel = (accelerator) => !accelerator
        ? ''
        : /Mac/i.test(navigator.platform)
            ? accelerator.replace('Control', '⌃').replace('Alt', '⌥').replace('Shift', '⇧').replace(/\+/g, '')
            : accelerator.replace('Control', 'Ctrl');
    let shortcutKeys = keyLabel('Control+Alt+H');
    desk
        ?.shortcut?.()
        .then((accelerator) => {
        shortcutKeys = keyLabel(accelerator);
        renderDesktop();
    })
        .catch(() => globalThis.console?.debug?.('pet:refresh:shortcutKeys'));
    const fillIn = (template, vars) => String(template).replace(/\{(\w+)\}/g, (whole, key) => vars[key] === undefined ? whole : String(vars[key]));
    return { fillIn, renderDesktop };
}
function createPetTabs(pet) {
    const { state } = pet;
    // The settings, in tabs of a size that fits a narrow pane. It remembers the tab it was left on.
    const TABS = [
        ['pet', '🐾', 'tab_pet', 'Pet'],
        ['ai', '✨', 'tab_ai', 'AI'],
        ['desktop', '🪟', 'tab_desktop', 'Desktop'],
        ['about', '💜', 'tab_about', 'About'],
    ];
    function showTab(name, focusTab) {
        if (name === 'desktop' && !state.desktopState.supported)
            name = 'pet';
        state.panelTab = name;
        for (const [key, entry] of Object.entries(state.tabButtons)) {
            const on = key === name;
            entry.tab.setAttribute('aria-selected', String(on));
            entry.tab.tabIndex = on ? 0 : -1;
            entry.pane.hidden = !on;
            if (on && focusTab)
                entry.tab.focus();
        }
        if (state.panelBody)
            state.panelBody.scrollTop = 0;
    }
    // The little dot on a tab that has news: an update is ready.
    function markTabs() {
        if (state.tabButtons.about)
            state.tabButtons.about.tab.dataset.news = String(state.updateState.phase === 'available');
        if (state.tabButtons.desktop)
            state.tabButtons.desktop.tab.hidden = !state.desktopState.supported;
    }
    return { TABS, showTab, markTabs };
}
