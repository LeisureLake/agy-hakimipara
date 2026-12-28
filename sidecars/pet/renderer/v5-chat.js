function createPetChat(pet) {
    const { make, chat, listen, send, button, host } = pet.base;
    const { state } = pet;
    // ---- Chat -----------------------------------------------------------------------------
    function buildChat() {
        const head = make('div', 'chat-head', chat);
        const avatar = make('div', 'chat-avatar', head);
        const face = make('canvas', '', avatar);
        const dot = make('span', 'chat-dot', head);
        const who = make('div', 'chat-who', head);
        const name = make('div', 'chat-name', who);
        // The pill names who answers; it is also a picker, so another model can take over at once.
        const model = make('label', 'chat-model', who);
        const modelText = make('span', 'chat-model-text', model);
        make('span', 'chat-model-caret', model).textContent = '▾';
        const picker = make('select', 'chat-model-pick', model);
        listen(picker, 'change', () => {
            if (picker.value)
                send({ type: 'chat_model', model: picker.value });
        });
        const clear = button('chat-btn', head, '🧹', () => send({ type: 'chat_clear' }));
        const close = button('chat-btn close', head, '×', pet.chatWindow.closeChat);
        const log = make('div', 'chat-log', chat);
        log.setAttribute('aria-live', 'polite');
        const compose = make('div', 'chat-compose', chat);
        const tools = make('div', 'chat-tools', compose);
        const look = button('look', tools, '', () => {
            state.lookArmed = !state.lookArmed;
            pet.messages.renderChat();
            input.focus();
        });
        const hint = make('span', 'chat-hint', tools);
        const row = make('div', 'chat-row', compose);
        const input = make('textarea', '', row);
        input.rows = 1;
        input.maxLength = 2000;
        const go = button('send', row, null, pet.submit.submitChat);
        go.innerHTML =
            '<svg viewBox="0 0 24 24" aria-hidden="true"><ellipse cx="12" cy="15.6" rx="5.2" ry="4.4"/><ellipse cx="5.6" cy="10.2" rx="2.1" ry="2.6"/><ellipse cx="9.3" cy="6.2" rx="2.1" ry="2.7"/><ellipse cx="14.7" cy="6.2" rx="2.1" ry="2.7"/><ellipse cx="18.4" cy="10.2" rx="2.1" ry="2.6"/></svg>';
        // Enter sends, Shift+Enter breaks the line, and nothing sends mid-composition in an IME.
        listen(input, 'keydown', (event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                pet.submit.submitChat();
            }
        });
        listen(input, 'input', () => {
            input.style.height = 'auto';
            input.style.height = `${Math.min(110, input.scrollHeight)}px`;
            pet.chatWindow.renderChatControls();
        });
        for (const type of ['keydown', 'keyup', 'keypress'])
            listen(chat, type, (event) => {
                event.stopPropagation();
                if (event.key === 'Escape' && type === 'keydown')
                    pet.chatWindow.closeChat();
            });
        // Dragged by its header, so it can sit wherever it is least in the way.
        let drag = null;
        listen(head, 'pointerdown', (event) => {
            if (event.button !== 0 || event.target.closest?.('button, select'))
                return;
            head.setPointerCapture(event.pointerId);
            host.dataset.dragging = '1';
            drag = {
                id: event.pointerId,
                dx: event.clientX - (state.chatSpot?.left || 0),
                dy: event.clientY - (state.chatSpot?.top || 0),
            };
        });
        listen(head, 'pointermove', (event) => {
            if (!drag || event.pointerId !== drag.id)
                return;
            state.chatSpot = {
                left: Math.round(event.clientX - drag.dx),
                top: Math.round(event.clientY - drag.dy),
            };
            pet.chatWindow.placeChat();
        });
        const endDrag = () => {
            drag = null;
            delete host.dataset.dragging;
        };
        listen(head, 'pointerup', endDrag);
        listen(head, 'pointercancel', endDrag);
        pet.art.portrait(face, 'idle', true);
        return { avatar, dot, name, model, modelText, picker, clear, close, log, look, hint, input, go };
    }
    return { buildChat };
}
function createPetChatWindow(pet) {
    const { chat, clamp, desk, canLook, t } = pet.base;
    const { state } = pet;
    function placeChat() {
        const width = chat.offsetWidth, height = chat.offsetHeight;
        if (!state.chatSpot) {
            // Beside her when there is room, else above her, as in a narrow side pane.
            if (pet.layout.viewW() < width + state.spriteW * 0.9 + 24)
                state.chatSpot = {
                    left: (pet.layout.viewW() - width) / 2,
                    top: state.y - state.spriteH * 0.5 - height - 8,
                };
            else
                state.chatSpot = {
                    left: state.x + state.spriteW * 0.42 + width + 8 < pet.layout.viewW()
                        ? state.x + state.spriteW * 0.42
                        : state.x - state.spriteW * 0.42 - width,
                    top: state.y - height * 0.62,
                };
        }
        state.chatSpot = {
            left: clamp(state.chatSpot.left, 8, Math.max(8, pet.layout.viewW() - width - 8)),
            top: clamp(state.chatSpot.top, 8, Math.max(8, pet.layout.viewH() - height - 8)),
        };
        chat.style.transform = `translate3d(${state.chatSpot.left}px, ${state.chatSpot.top}px, 0)`;
    }
    function openChat() {
        state.chatBuilt ||= pet.chat.buildChat();
        pet.menu.closeMenu();
        pet.hud.hideHud();
        const wasOpen = pet.hud.chatOpen();
        chat.classList.add('show');
        pet.messages.renderChat();
        if (!wasOpen)
            placeChat();
        pet.visibility.syncDesktop();
        // Focus once the desktop window may take it.
        setTimeout(() => state.chatBuilt?.input.focus(), desk ? 60 : 0);
    }
    function closeChat() {
        if (!pet.hud.chatOpen())
            return;
        chat.classList.remove('show');
        pet.visibility.syncDesktop();
    }
    function renderChatControls() {
        const c = state.chatBuilt;
        const waiting = state.chatState.busy || state.capturing;
        c.look.disabled = !canLook || waiting;
        c.look.setAttribute('aria-pressed', String(state.lookArmed && canLook));
        c.look.textContent = t('chat_look', '📷 Look at screen');
        c.look.title = canLook ? t('chat_look_tip', '') : t('chat_look_unavailable', '');
        c.go.disabled = waiting || (!c.input.value.trim() && !state.lookArmed);
        c.go.title = t('chat_send', 'Send');
        c.go.setAttribute('aria-label', t('chat_send', 'Send'));
        c.input.placeholder = t('chat_placeholder', 'Say something to Hagemi…');
        c.clear.disabled = waiting || !state.chatState.messages.length;
        c.dot.dataset.busy = String(waiting);
    }
    return { openChat, closeChat, renderChatControls, placeChat };
}
function createPetMessages(pet) {
    const { t, make, canLook, button } = pet.base;
    const { state } = pet;
    function renderChat() {
        if (!state.chatBuilt)
            return;
        const c = state.chatBuilt;
        c.name.textContent = state.chatState.roleName || t('chat_title', 'Hagemi');
        c.clear.title = t('chat_clear', 'Clear');
        c.clear.setAttribute('aria-label', t('chat_clear', 'Clear'));
        c.close.title = t('close', 'Close');
        c.close.setAttribute('aria-label', t('close', 'Close'));
        c.hint.textContent = t('chat_hint', '');
        // The model that will answer, which changes by itself when one runs out.
        const model = state.chatState.model || '';
        c.modelText.textContent = `✦ ${model}`;
        c.model.title = t('chat_pick_model', 'Switch model');
        c.model.style.display = model ? '' : 'none';
        renderModelPicker(model);
        if (state.shownModel && model !== state.shownModel) {
            c.model.classList.remove('changed');
            void c.model.offsetWidth;
            c.model.classList.add('changed');
        }
        state.shownModel = model;
        const nearBottom = c.log.scrollHeight - c.log.scrollTop - c.log.clientHeight < 40;
        c.log.replaceChildren();
        if (!state.chatState.messages.length && !state.capturing) {
            const empty = make('div', 'chat-empty', c.log);
            pet.art.portrait(make('canvas', '', empty), 'happy', false);
            make('div', '', empty).textContent = t('chat_empty', 'Ask me anything, big cat!');
            const chips = make('div', 'chips', empty);
            for (const [key, look] of [
                ['chat_suggest_1', false],
                ['chat_suggest_2', false],
                ['chat_suggest_3', true],
            ]) {
                if (look && !canLook)
                    continue;
                button('chip', chips, t(key, ''), () => {
                    c.input.value = t(key, '');
                    state.lookArmed = look;
                    pet.submit.submitChat();
                });
            }
        }
        for (const message of state.chatState.messages) {
            if (message.role === 'model' && message.switchedFrom)
                make('div', 'note', c.log).textContent = pet.desktop.fillIn(t('chat_switched', '{from} is napping, so {to} answered'), { from: message.switchedFrom, to: message.model });
            if (message.role === 'error') {
                make('div', 'msg oops', c.log).textContent = `🙀 ${t(message.key, message.key)}`;
                continue;
            }
            const bubbleEl = make('div', `msg ${message.role === 'user' ? 'you' : 'her'}`, c.log);
            if (message.text)
                bubbleEl.append(message.text);
            if (message.look) {
                if (message.text)
                    bubbleEl.append(document.createElement('br'));
                make('span', 'badge', bubbleEl).textContent = t('chat_screen_badge', '📷 Screen attached');
            }
        }
        if (state.chatState.busy || state.capturing) {
            const typing = make('div', 'typing', c.log);
            for (let i = 0; i < 3; i++)
                make('span', '', typing);
            make('em', '', typing).textContent = state.capturing
                ? t('chat_peeking', 'Peeking at your screen…')
                : t('chat_thinking', 'Thinking…');
        }
        if (nearBottom || state.chatState.busy)
            c.log.scrollTop = c.log.scrollHeight;
        pet.chatWindow.renderChatControls();
    }
    // Her list first, in its order, then every other model the app offers. Rebuilt only when the
    // choices change, so a reply arriving does not close it while it is open.
    let pickerKey = '';
    function renderModelPicker(current) {
        const c = state.chatBuilt, listed = state.settings.ai?.models || [];
        const others = state.modelChoices.filter((label) => !listed.includes(label));
        const key = JSON.stringify([
            current,
            listed,
            others,
            state.ui.chat_pick_model,
            state.ui.chat_pick_others,
        ]);
        if (key === pickerKey)
            return;
        pickerKey = key;
        c.picker.replaceChildren();
        c.picker.setAttribute('aria-label', t('chat_pick_model', 'Switch model'));
        const option = (parent, label) => {
            const element = make('option', '', parent);
            element.value = label;
            element.textContent = label;
        };
        const mine = make('optgroup', '', c.picker);
        mine.label = t('chat_pick_mine', 'My models');
        for (const label of listed)
            option(mine, label);
        if (current && !listed.includes(current) && !others.includes(current))
            option(mine, current);
        if (others.length) {
            const rest = make('optgroup', '', c.picker);
            rest.label = t('chat_pick_others', 'Other models');
            for (const label of others)
                option(rest, label);
        }
        c.picker.value = current;
    }
    return { renderChat };
}
function createPetSubmit(pet) {
    const { canLook, send, desk, home, host, animator } = pet.base;
    const { state } = pet;
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
    async function submitChat() {
        const c = state.chatBuilt;
        const text = c.input.value.trim(), look = state.lookArmed && canLook;
        if (state.chatState.busy || state.capturing || (!text && !look))
            return;
        c.input.value = '';
        c.input.style.height = 'auto';
        state.lookArmed = false;
        if (!look) {
            send({ type: 'chat_send', text });
            return;
        }
        state.capturing = true;
        pet.messages.renderChat();
        try {
            if (desk) {
                // The desktop window fades itself out of the picture.
                const shot = await desk.capture().catch(() => null);
                send({ type: 'chat_send', text, image: shot?.data || null, look: true });
            }
            else if (home === 'window') {
                // Over the app window the sidecar takes the picture; she steps out of it first.
                host.style.visibility = 'hidden';
                await nextFrame();
                await nextFrame();
                await new Promise((resolve) => setTimeout(resolve, 60));
                state.captureTimer = setTimeout(captured, 4000);
                send({ type: 'chat_send', text, look: true });
                return;
            }
            else {
                send({ type: 'chat_send', text, look: true });
            }
        }
        finally {
            if (home !== 'window') {
                state.capturing = false;
                pet.messages.renderChat();
            }
        }
    }
    function captured() {
        clearTimeout(state.captureTimer);
        host.style.visibility = '';
        if (state.capturing) {
            state.capturing = false;
            pet.messages.renderChat();
        }
    }
    function receiveChat(next) {
        const wasBusy = state.chatState.busy;
        state.chatState = { messages: [], busy: false, model: '', ...next };
        if (state.chatState.busy && !wasBusy && !state.sulking && !state.dragging && !state.docked)
            animator.override('thinking', 90000);
        if (!state.chatState.busy && wasBusy) {
            animator.clearOverride('thinking');
            const last = state.chatState.messages.at(-1);
            if (last?.role === 'model') {
                if (!state.sulking && !state.dragging && !state.docked)
                    animator.override(HAGEMI.MOODS[last.mood] || 'happy', 2400);
                animator.play('hop');
                // Closed while she was thinking: she says it out loud instead.
                if (!pet.hud.chatOpen() && !state.settings.muted)
                    state.speechQueue.push({
                        text: Array.from(last.text).slice(0, 160).join(''),
                        mood: last.mood,
                        ai: true,
                        queuedAt: performance.now() - 2000,
                    });
            }
            else if (last?.role === 'error') {
                if (!state.sulking && !state.dragging && !state.docked)
                    animator.override('oops', 2000);
                animator.play('shiver');
            }
        }
        pet.messages.renderChat();
    }
    return { submitChat, receiveChat, captured };
}
