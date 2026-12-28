function createPetLifecycle(pet) {
    const { animator, abort, disposeArt, rig, fx, host, desk } = pet.base;
    const { state } = pet;
    function leave() {
        if (state.leaving)
            return;
        state.leaving = performance.now() + 1250;
        pet.speech.closeBubble();
        pet.hud.hideHud();
        pet.chatWindow.closeChat();
        pet.menu.closeMenu();
        pet.dialog.closePanel();
        animator.override('bye', 1400);
        animator.play('leave');
    }
    function dispose() {
        if (!state.running)
            return;
        state.running = false;
        cancelAnimationFrame(state.raf);
        clearInterval(pet.pointer.presenceTimer);
        clearTimeout(state.hoverTimer);
        clearTimeout(state.captureTimer);
        clearTimeout(state.unhideTimer);
        abort.abort();
        disposeArt();
        rig.destroy();
        fx.clear();
        host.remove();
        if (desk) {
            desk.setInteractive(false);
            desk.setFocus(false);
        }
    }
    return { dispose, leave };
}
function createPetPackets(pet) {
    const { receiveArt, animator, hud, fx, STAGE } = pet.base;
    const { state } = pet;
    function receive(message) {
        state.lastMessageAt = performance.now();
        switch (message.t) {
            case 'hello':
                state.settings = { ...state.settings, ...message.settings };
                state.ui = message.ui || state.ui;
                pet.layout.applySize();
                pet.layout.placeInitial();
                pet.visibility.applyVisibility();
                pet.visibility.trayLabels();
                break;
            case 'settings':
                state.settings = { ...state.settings, ...message.settings };
                state.ui = message.ui || state.ui;
                pet.dialog.rerenderPanel();
                if (pet.hud.chatOpen())
                    pet.messages.renderChat();
                pet.layout.applySize();
                pet.visibility.applyVisibility();
                pet.visibility.trayLabels();
                break;
            case 'art':
                receiveArt(message.name, message.data);
                break;
            case 'update':
                state.updateState = message.update || state.updateState;
                pet.update.renderUpdate();
                pet.tabs.markTabs();
                break;
            case 'desktop':
                state.desktopState = message.desktop || state.desktopState;
                pet.desktop.renderDesktop();
                pet.tabs.markTabs();
                if (pet.hud.panelOpen() && state.panelTab === 'desktop' && !state.desktopState.supported)
                    pet.tabs.showTab('pet');
                break;
            case 'chat':
                pet.submit.receiveChat(message.chat || {});
                break;
            case 'captured':
                pet.submit.captured();
                break;
            case 'command':
                if (message.name === 'chat')
                    pet.chatWindow.openChat();
                else if (message.name === 'settings')
                    pet.panel.openPanel();
                break;
            case 'facts':
                if (!state.sulking)
                    animator.setState(message.state);
                animator.setMood({
                    quota: message.quota || 'ok',
                    late: !!message.late,
                    stashLevel: message.stashLevel ?? null,
                    stashLabel: message.stashLabel || '',
                    subagents: message.subagents || 0,
                });
                state.hudRows = message.hud || [];
                if (hud.classList.contains('show')) {
                    pet.hud.renderHud();
                    pet.hud.placeHud();
                }
                break;
            case 'react':
                if (message.state && !state.sulking && !state.dragging && !state.docked)
                    animator.override(message.state, message.ms || 2600);
                if (message.gesture)
                    for (const name of [].concat(message.gesture))
                        animator.play(name);
                if (message.burst)
                    for (const name of [].concat(message.burst))
                        fx.burst(name, STAGE.cx, 400);
                break;
            case 'say':
                if (state.settings.muted && !message.force)
                    break;
                state.speechQueue.push({
                    text: message.text,
                    mood: message.mood,
                    ai: message.ai,
                    ms: message.ms,
                    queuedAt: performance.now(),
                });
                if (state.speechQueue.length > 2)
                    state.speechQueue.shift();
                break;
            case 'models':
                state.modelChoices = message.models || state.modelChoices;
                state.usage = message.usage || state.usage;
                if (pet.hud.chatOpen())
                    pet.messages.renderChat();
                break;
            case 'heartbeat':
                pet.visibility.applyVisibility();
                break;
            case 'bye':
                pet.lifecycle.leave();
                break;
            default:
                break;
        }
    }
    return { receive };
}
function movePet(pet, dt) {
    const { lerp, animator, fx, STAGE } = pet.base;
    const { state } = pet;
    if (state.dragging && state.dragging.moved) {
        const goalX = state.dragging.px - state.dragging.offsetX, goalY = state.dragging.py - state.dragging.offsetY;
        const nextX = lerp(state.x, goalX, 1 - Math.exp(-dt * 24)), nextY = lerp(state.y, goalY, 1 - Math.exp(-dt * 24));
        state.vx = (nextX - state.x) / Math.max(dt, 0.001);
        state.vy = (nextY - state.y) / Math.max(dt, 0.001);
        state.x = nextX;
        state.y = nextY;
        state.shakeClock += dt;
        const sign = Math.sign(state.vx);
        if (Math.abs(state.vx) > 700 && sign && sign !== state.shakeSign) {
            state.shakeSign = sign;
            state.shakeFlips++;
            state.shakeClock = 0;
        }
        if (state.shakeClock > 0.6)
            state.shakeFlips = 0;
    }
    else if (!state.dragging && !state.docked) {
        // Thrown: no gravity here, just drag and soft walls.
        state.x += state.vx * dt;
        state.y += state.vy * dt;
        const friction = Math.exp(-dt * 2.6);
        state.vx *= friction;
        state.vy *= friction;
        const minX = state.spriteW * 0.22, maxX = pet.layout.viewW() - state.spriteW * 0.22, minY = state.spriteH * 0.2, maxY = pet.layout.viewH() - state.spriteH * 0.2;
        let bumped = 0;
        if (state.x < minX) {
            bumped = Math.abs(state.vx);
            state.x = minX;
            state.vx = Math.abs(state.vx) * 0.55;
        }
        if (state.x > maxX) {
            bumped = Math.abs(state.vx);
            state.x = maxX;
            state.vx = -Math.abs(state.vx) * 0.55;
        }
        if (state.y < minY) {
            bumped = Math.max(bumped, Math.abs(state.vy));
            state.y = minY;
            state.vy = Math.abs(state.vy) * 0.55;
        }
        if (state.y > maxY) {
            bumped = Math.max(bumped, Math.abs(state.vy));
            state.y = maxY;
            state.vy = -Math.abs(state.vy) * 0.55;
        }
        if (bumped > 420) {
            animator.play('squish');
            if (animator.state !== 'dizzy')
                animator.override('oops', 800);
            fx.burst('dust', STAGE.cx, 400, 6);
        }
        if (Math.abs(state.vx) < 2)
            state.vx = 0;
        if (Math.abs(state.vy) < 2)
            state.vy = 0;
    }
}
function createPetAnimation(pet) {
    const { rand, send, host, stage, animator, hud, desk, options } = pet.base;
    const { state } = pet; // ---- Frame loop -----------------------------------------------------------------------
    let lastFrame = performance.now(), clock = rand(0, 100);
    let saveTimer = 0, savedAt = { x: -1, y: -1 };
    function savePosition() {
        savedAt = { x: state.x, y: state.y };
        state.anchor = { x: state.x / pet.layout.viewW(), y: state.y / pet.layout.viewH() };
        state.settings[pet.layout.positionKey] = state.docked
            ? { ...state.anchor, dock: state.docked }
            : state.anchor;
        send({ type: 'settings', patch: { [pet.layout.positionKey]: state.settings[pet.layout.positionKey] } });
    }
    function frame(now) {
        state.raf = requestAnimationFrame(frame);
        if (!host.isConnected) {
            pet.lifecycle.dispose();
            return;
        }
        if (document.hidden || stage.style.display === 'none') {
            lastFrame = now;
            return;
        }
        const lively = animator.busy || state.dragging || Math.hypot(state.vx, state.vy) > 3 || state.speech || state.fade < 1;
        const fpsCap = state.settings.animation === 'saver' ? 20 : state.settings.animation === 'smooth' || lively ? 60 : 30;
        if (now - lastFrame < 1000 / fpsCap - 2)
            return;
        const dt = Math.min(0.05, (now - lastFrame) / 1000);
        lastFrame = now;
        clock += dt;
        if (!state.anchor)
            pet.layout.settle();
        movePet(pet, dt);
        positionPetStage(pet);
        // Persist where she was left, once she has settled.
        if (!state.dragging &&
            !state.vx &&
            !state.vy &&
            (Math.abs(state.x - savedAt.x) > 1 || Math.abs(state.y - savedAt.y) > 1)) {
            saveTimer += dt;
            if (saveTimer > 0.6) {
                saveTimer = 0;
                savePosition();
            }
        }
        // Docked at a window edge she watches from the wall, peeking out as the cursor nears.
        if (state.docked && !state.dragging) {
            // Only over the part of her that shows: about 290 art pixels out from the wall, 360 once she
            // leans out, so the cursor has to leave what it can see before she hides again.
            const peeking = animator.state === `dock${state.docked === 'left' ? 'Left' : 'Right'}Peek`;
            const reach = (peeking ? 380 : 310) * state.scale;
            const near = Math.abs(state.pointerX - state.x) < reach &&
                Math.abs(state.pointerY - state.y) < state.spriteH * 0.5 &&
                now - state.lastPointerAt < 2000;
            const dockState = `dock${state.docked === 'left' ? 'Left' : 'Right'}${near ? 'Peek' : ''}`;
            animator.override(dockState, 1200);
        }
        drawPet(pet, dt, clock, now);
        pet.speech.stepSpeech(dt, now);
        if (state.speech)
            pet.speech.placeBubble();
        if (hud.classList.contains('show'))
            pet.hud.placeHud();
        // She moves under a still cursor too: the window must start or stop catching the mouse.
        if (desk && (lively || state.dragging))
            pet.visibility.syncDesktop();
        // Sidecar gone: say goodbye instead of haunting the window.
        if (!options.standalone && now - state.lastMessageAt > 90000 && !state.leaving)
            pet.lifecycle.leave();
        if (state.leaving && now > state.leaving)
            pet.lifecycle.dispose();
    }
    return { savePosition, frame };
}
function drawPet(pet, dt, clock, now) {
    const { animator, lerp, clamp, FADE_MS, rig, fx, MARGIN, bodyCtx, bodyCanvas, backCanvas, glCanvas, frontCanvas, } = pet.base;
    const { state } = pet;
    const frameData = animator.update(dt, clock, { vx: state.vx, vy: state.vy });
    const { P } = frameData;
    pet.art.usePose(frameData.poseName);
    // She watches the cursor when it is active, the keyboard while you type.
    if (state.settings.followCursor) {
        const fresh = now - state.lastPointerAt < 3500;
        if (fresh && !['sleeping', 'sulk', 'exhausted'].includes(frameData.activeName)) {
            const dx = (state.pointerX - state.x) / 420, dy = (state.pointerY - (state.y - state.spriteH * 0.2)) / 340;
            const weight = frameData.activeName === 'idle' ? 1 : 0.35;
            P.lookX = lerp(P.lookX, clamp(dx, -1, 1), weight);
            P.lookY = lerp(P.lookY, clamp(dy, -1, 1), weight);
            P.head += clamp(dx, -1, 1) * 0.04 * weight;
        }
    }
    if (now - state.lastKeyAt < 1600 && frameData.activeName === 'idle')
        P.lookY = lerp(P.lookY, 0.85, 0.75);
    // Wall-clock, not frame count: a slow frame must not stretch the overlap into a ghost.
    if (state.fade < 1) {
        state.fade = Math.min(1, (now - state.fadeStart) / FADE_MS);
        if (state.fade >= 1)
            state.previous = null;
    }
    rig.draw(state.current, state.previous, state.fade, P, clock, frameData.blink, state.pixelRatio, state.scale);
    const fxLayers = fx.draw(dt, clock, state.scale * state.pixelRatio, MARGIN * state.scale * state.pixelRatio, {
        shiftX: P.shiftX,
        shiftY: P.shiftY,
        bob: P.bob,
        sleeping: frameData.sleeping,
    });
    if (bodyCtx && bodyCanvas.width > 0 && bodyCanvas.height > 0) {
        bodyCtx.clearRect(0, 0, bodyCanvas.width, bodyCanvas.height);
        if (fxLayers?.hasBack)
            bodyCtx.drawImage(backCanvas, 0, 0);
        bodyCtx.drawImage(glCanvas, 0, 0);
        if (fxLayers?.hasFront)
            bodyCtx.drawImage(frontCanvas, 0, 0);
    }
}
