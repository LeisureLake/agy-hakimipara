function createPetDialog(pet) {
    const { panel, listen } = pet.base;
    const { state } = pet;
    // Rebuilt in place, keeping the tab and how far it was scrolled.
    function rerenderPanel() {
        if (!pet.hud.panelOpen())
            return;
        const scroll = state.panelBody?.scrollTop || 0;
        pet.panel.openPanel();
        if (state.panelBody)
            state.panelBody.scrollTop = scroll;
    }
    function closePanel() {
        if (pet.hud.panelOpen()) {
            panel.classList.remove('show');
            pet.visibility.syncDesktop();
        }
    }
    // Typing in the form must not reach the app's keyboard shortcuts or composer.
    for (const type of ['keydown', 'keyup', 'keypress'])
        listen(panel, type, (event) => {
            event.stopPropagation();
            if (event.key === 'Escape')
                closePanel();
        });
    return { closePanel, rerenderPanel };
}
function createPetPanel(pet) {
    const { panel, make, button, t, listen, clamp, send } = pet.base;
    const { state } = pet;
    function openPanel(focus) {
        panel.replaceChildren();
        const s = state.settings, ai = state.settings.ai || {};
        if (pet.tabs.TABS.some(([key]) => key === focus))
            state.panelTab = focus;
        const head = make('div', 'panel-head', panel);
        make('b', '', head).textContent = state.ui.settings_title || 'Hagemi settings';
        const close = button('panel-close', head, '×', pet.dialog.closePanel);
        close.setAttribute('aria-label', state.ui.close || 'Close');
        const strip = make('div', 'tabs', panel);
        strip.setAttribute('role', 'tablist');
        state.panelBody = make('div', 'panel-body', panel);
        state.tabButtons = {};
        for (const [key, icon, label, fallback] of pet.tabs.TABS) {
            const tab = button('tab', strip);
            tab.setAttribute('role', 'tab');
            make('span', 'tab-icon', tab).textContent = icon;
            make('span', 'tab-label', tab).textContent = t(label, fallback);
            const pane = make('div', 'pane', state.panelBody);
            pane.setAttribute('role', 'tabpanel');
            tab.addEventListener('click', () => pet.tabs.showTab(key));
            state.tabButtons[key] = { tab, pane };
        }
        // Arrow keys move between tabs, as in any tab bar.
        listen(strip, 'keydown', (event) => {
            const order = pet.tabs.TABS.map(([key]) => key).filter((key) => !state.tabButtons[key].tab.hidden);
            const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
            if (!step)
                return;
            event.preventDefault();
            pet.tabs.showTab(order[(order.indexOf(state.panelTab) + step + order.length) % order.length], true);
        });
        const controls = createPetControls(pet);
        const { check, field } = controls;
        fillPetOptions(pet, controls, s);
        // AI
        const into = state.tabButtons.ai.pane;
        controls.setPane(into);
        field(state.ui.ai_enabled || 'Use AI', check(ai.enabled, (value) => pet.visibility.patch({ ai: { enabled: value } })));
        fillPetModels(pet, controls, ai, into);
        fillPetLimits(pet, controls, ai, into);
        fillPetAbout(pet, controls, s);
        pet.tabs.markTabs();
        pet.tabs.showTab(state.panelTab);
        const wasOpen = pet.hud.panelOpen();
        panel.classList.add('show');
        if (!wasOpen) {
            const width = panel.offsetWidth, height = panel.offsetHeight;
            const left = state.x + state.spriteW * 0.5 + width + 10 < pet.layout.viewW()
                ? state.x + state.spriteW * 0.5
                : Math.max(8, state.x - state.spriteW * 0.5 - width);
            panel.style.transform = `translate3d(${clamp(left, 8, pet.layout.viewW() - width - 8)}px, ${clamp(state.y - height / 2, 8, Math.max(8, pet.layout.viewH() - height - 8))}px, 0)`;
        }
        send({ type: 'panelOpened' });
        pet.visibility.syncDesktop();
    }
    return { openPanel };
}
function createPetControls(pet) {
    const { make } = pet.base;
    const { state } = pet;
    // Each control goes into the tab being filled.
    let into = state.tabButtons.pet.pane;
    const section = (title) => {
        make('div', 'panel-section', into).textContent = title;
    };
    const field = (label, control) => {
        const row = make('label', 'field', into);
        make('span', '', row).textContent = label;
        row.appendChild(control);
    };
    const select = (value, options, onChange) => {
        const control = document.createElement('select');
        for (const [key, text] of options) {
            const option = document.createElement('option');
            option.value = key;
            option.textContent = text;
            control.appendChild(option);
        }
        control.value = String(value);
        control.addEventListener('change', () => onChange(control.value));
        return control;
    };
    const check = (value, onChange) => {
        const control = document.createElement('input');
        control.type = 'checkbox';
        control.checked = !!value;
        control.addEventListener('change', () => onChange(control.checked));
        return control;
    };
    const number = (value, min, max, onChange) => {
        const control = document.createElement('input');
        control.type = 'number';
        control.min = String(min);
        control.max = String(max);
        control.value = String(value);
        control.addEventListener('change', () => onChange(Number(control.value)));
        return control;
    };
    return {
        section,
        field,
        select,
        check,
        number,
        setPane(pane) {
            into = pane;
        },
    };
}
function fillPetOptions(pet, controls, s) {
    const { state } = pet;
    const { field, select, check, number } = controls; // Pet
    field(state.ui.language || 'Language', select(s.language, [
        ['auto', state.ui.language_auto],
        ['en', state.ui.language_en],
        ['zhs', state.ui.language_zhs],
    ], (value) => pet.visibility.patch({ language: value })));
    field(state.ui.size || 'Size', select(s.size, [
        ['xs', state.ui.size_xs],
        ['s', state.ui.size_s],
        ['m', state.ui.size_m],
        ['l', state.ui.size_l],
        ['xl', state.ui.size_xl],
    ], (value) => pet.visibility.patch({ size: value })));
    field(state.ui.animation || 'Animation', select(s.animation, [
        ['smooth', state.ui.animation_smooth],
        ['balanced', state.ui.animation_balanced],
        ['saver', state.ui.animation_saver],
    ], (value) => pet.visibility.patch({ animation: value })));
    field(state.ui.chattiness || 'Chattiness', select(s.chattiness, [
        ['quiet', state.ui.chattiness_quiet],
        ['normal', state.ui.chattiness_normal],
        ['chatty', state.ui.chattiness_chatty],
    ], (value) => pet.visibility.patch({ chattiness: value })));
    field(state.ui.followCursor || 'Watch the cursor', check(s.followCursor, (value) => pet.visibility.patch({ followCursor: value })));
    field(state.ui.quotaHoverDelayMs || 'Quota hover delay (ms, 0 = instant)', number(s.quotaHoverDelayMs, 0, 10000, (value) => pet.visibility.patch({ quotaHoverDelayMs: value })));
    field(state.ui.mute || 'Mute comments', check(s.muted, (value) => pet.visibility.patch({ muted: value })));
}
function fillPetModels(pet, controls, ai, into) {
    const { make, button, listen, panel } = pet.base;
    const { state } = pet;
    const { section, select } = controls; // Her models, tried in order: the first answers, and each next one takes over when it fails.
    const list = Array.isArray(ai.models) && ai.models.length ? ai.models : [];
    const setList = (next) => {
        pet.visibility.patch({ ai: { models: next } });
        pet.dialog.rerenderPanel();
    };
    section(state.ui.ai_models || 'Models, tried in order');
    const rows = make('div', 'model-list', into);
    // Dragged into order. The row follows the pointer and the list commits on release; with the
    // keyboard, Alt+Up and Alt+Down move the focused row.
    const rank = () => Array.from(rows.querySelectorAll('.model-row')).forEach((row, index) => {
        row.firstChild.textContent = String(index + 1);
    });
    const order = () => Array.from(rows.querySelectorAll('.model-row')).map((row) => row.dataset.model);
    list.forEach((label) => {
        const row = make('div', 'model-row', rows);
        row.dataset.model = label;
        row.tabIndex = 0;
        row.title = state.ui.ai_model_drag || 'Drag to reorder';
        row.setAttribute('aria-label', label);
        make('span', 'model-rank', row);
        const name = make('span', 'model-name', row);
        name.textContent = label;
        if (state.modelChoices.length && !state.modelChoices.includes(label))
            row.classList.add('unknown');
        make('span', 'model-grip', row).textContent = '⠿';
        const remove = button('model-btn', row, '×', () => setList(list.filter((other) => other !== label)));
        remove.disabled = list.length < 2;
        remove.title = state.ui.ai_model_remove || 'Remove';
        remove.setAttribute('aria-label', `${remove.title}: ${label}`);
        let drag = null;
        listen(row, 'pointerdown', (event) => {
            if (event.button !== 0 || list.length < 2 || event.target.closest('button'))
                return;
            event.preventDefault();
            row.setPointerCapture(event.pointerId);
            drag = { id: event.pointerId, startY: event.clientY, top: row.offsetTop };
            row.classList.add('dragging');
        });
        listen(row, 'pointermove', (event) => {
            if (!drag || event.pointerId !== drag.id)
                return;
            // Swap with a neighbour once the row passes its middle, then keep following the pointer.
            const centre = drag.top + event.clientY - drag.startY + row.offsetHeight / 2;
            const middle = (other) => other.offsetTop + other.offsetHeight / 2;
            const after = () => row.nextElementSibling?.classList.contains('model-row') ? row.nextElementSibling : null;
            // Neighbours move around the dragged row: moving the row itself would drop its pointer capture.
            while (row.previousElementSibling && centre < middle(row.previousElementSibling))
                rows.insertBefore(row.previousElementSibling, row.nextElementSibling);
            while (after() && centre > middle(after()))
                rows.insertBefore(after(), row);
            row.style.transform = `translateY(${drag.top + event.clientY - drag.startY - row.offsetTop}px)`;
            rank();
        });
        const drop = (event) => {
            if (!drag || event.pointerId !== drag.id)
                return;
            drag = null;
            row.classList.remove('dragging');
            row.style.transform = '';
            const next = order();
            if (next.join('\n') !== list.join('\n'))
                setList(next);
        };
        listen(row, 'pointerup', drop);
        listen(row, 'pointercancel', drop);
        listen(row, 'keydown', (event) => {
            const step = event.altKey && { ArrowUp: -1, ArrowDown: 1 }[event.key];
            const index = list.indexOf(label);
            if (!step || !list[index + step])
                return;
            event.preventDefault();
            const next = [...list];
            [next[index], next[index + step]] = [next[index + step], next[index]];
            setList(next);
            // The panel was rebuilt: keep the keyboard on the row that moved.
            Array.from(panel.querySelectorAll('.model-row'))
                .find((other) => other.dataset.model === label)
                ?.focus();
        });
    });
    rank();
    const addable = state.modelChoices.filter((label) => !list.includes(label));
    if (addable.length && list.length < 8) {
        const add = select('', [['', state.ui.ai_model_add || '+ Add a model…'], ...addable.map((label) => [label, label])], (value) => {
            if (value)
                setList([...list, value]);
        });
        add.className = 'model-add';
        rows.appendChild(add);
    }
}
function fillPetLimits(pet, controls, ai, into) {
    const { make } = pet.base;
    const { state } = pet;
    const { section, field, select, check, number } = controls;
    field(state.ui.ai_fallbackToOthers || 'If all of these fail, try other Gemini models', check(ai.fallbackToOthers !== false, (value) => pet.visibility.patch({ ai: { fallbackToOthers: value } })));
    field(state.ui.ai_contextLevel || 'What she can see', select(ai.contextLevel, [
        ['minimal', state.ui.context_minimal],
        ['titles', state.ui.context_titles],
        ['snippets', state.ui.context_snippets],
    ], (value) => pet.visibility.patch({ ai: { contextLevel: value } })));
    field(state.ui.ai_minIntervalMin || 'Minutes between', number(ai.minIntervalMin, 1, 1440, (value) => pet.visibility.patch({ ai: { minIntervalMin: value } })));
    field(state.ui.ai_maxPerHour || 'Max per hour', number(ai.maxPerHour, 0, 60, (value) => pet.visibility.patch({ ai: { maxPerHour: value } })));
    field(state.ui.ai_maxPerDay || 'Max per day', number(ai.maxPerDay, 0, 500, (value) => pet.visibility.patch({ ai: { maxPerDay: value } })));
    field(state.ui.ai_dailyTokenBudget || 'Daily token budget', number(ai.dailyTokenBudget, 0, 500000, (value) => pet.visibility.patch({ ai: { dailyTokenBudget: value } })));
    field(state.ui.ai_pauseBelowQuota || 'Stop below quota %', number(Math.round((ai.pauseBelowQuota ?? 0.1) * 100), 0, 100, (value) => pet.visibility.patch({ ai: { pauseBelowQuota: value / 100 } })));
    field(state.ui.ai_onlyWhenFocused || 'Only when focused', check(ai.onlyWhenFocused, (value) => pet.visibility.patch({ ai: { onlyWhenFocused: value } })));
    const persona = document.createElement('textarea');
    persona.rows = 2;
    persona.maxLength = 600;
    persona.value = ai.personaExtra || '';
    persona.addEventListener('change', () => pet.visibility.patch({ ai: { personaExtra: persona.value } }));
    field(state.ui.ai_personaExtra || 'Extra persona notes', persona);
    if (state.usage) {
        section(state.ui.section_usage || 'Usage today');
        make('div', 'panel-note', into).textContent = (state.ui.usage || '{calls} AI comments, about {tokens} tokens')
            .replace('{calls}', String(state.usage.calls))
            .replace('{tokens}', String(state.usage.tokens));
    }
}
function fillPetAbout(pet, controls, s) {
    const { make } = pet.base;
    const { state } = pet;
    const { section, field, check } = controls; // Desktop
    state.deskCard = make('div', 'desk-card', state.tabButtons.desktop.pane);
    pet.desktop.renderDesktop();
    // About: updates, then credits
    const into = state.tabButtons.about.pane;
    controls.setPane(into);
    state.updateCard = make('div', 'update-card', into);
    pet.update.renderUpdate();
    field(state.ui.autoCheckUpdates, check(s.autoCheckUpdates, (value) => pet.visibility.patch({ autoCheckUpdates: value })));
    field(state.ui.autoInstallUpdates || 'Auto-update new releases', check(s.autoInstallUpdates, (value) => pet.visibility.patch({ autoInstallUpdates: value })));
    section(state.ui.section_licenses || 'Credits and licenses');
    for (const key of ['license_code', 'license_art', 'license_inspired', 'license_fan'])
        make('div', 'panel-note', into).textContent = state.ui[key] || '';
    const links = make('div', 'panel-note', into);
    if (state.updateState.repoUrl) {
        const hLink = make('a', 'panel-link', links);
        hLink.href = state.updateState.repoUrl;
        hLink.target = '_blank';
        hLink.rel = 'noopener noreferrer';
        hLink.textContent =
            state.ui.license_link_hagemi || state.updateState.repoSlug || state.updateState.repoUrl;
    }
    for (const [key, href] of [
        ['license_link_crosspet', 'https://github.com/lokicorvus/crosspet'],
        ['license_link_art', 'https://creativecommons.org/licenses/by-nc-sa/4.0/'],
    ]) {
        const link = make('a', 'panel-link', links);
        link.href = href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = state.ui[key] || href;
    }
}
