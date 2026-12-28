class PetSessionState {
    leaving = 0;
    running = true;
    settings = {
        language: 'en',
        size: 'm',
        hidden: false,
        muted: false,
        animation: 'balanced',
        followCursor: true,
        quotaHoverDelayMs: 650,
        position: null,
    };
    ui = {};
    updateState = { phase: 'idle' };
    updateCard = null;
    desktopState = { supported: false };
    deskCard = null;
    hudRows = [];
    scale = 0;
    pixelRatio = 0;
    screenRatio = 0;
    spriteW = 0;
    spriteH = 0;
    x = 0;
    y = 0;
    vx = 0;
    vy = 0;
    lastStageLeft = '';
    lastStageTop = '';
    dragging = null;
    current = null;
    previous = null;
    fade = 1;
    fadeStart = 0;
    wantedPose = null;
    anchor = null;
    docked = null;
    lastKeyAt = -1e9;
    lastPointerAt = performance.now();
    systemIdleMs = null;
    speech = null;
    speechQueue = [];
    hoverTimer = 0;
    modelChoices = [];
    usage = null;
    panelTab = 'pet';
    panelBody = null;
    tabButtons = {};
    chatState = { messages: [], busy: false, model: '' };
    chatBuilt = null;
    lookArmed = false;
    capturing = false;
    chatSpot = null;
    shownModel = '';
    captureTimer = 0;
    unhideTimer = 0;
    rub = 0;
    lastRub = { x: 0, y: 0, at: 0 };
    sulking = false;
    shakeFlips = 0;
    shakeSign = 0;
    shakeClock = 0;
    pointerX = -1e4;
    pointerY = -1e4;
    raf = 0;
    lastMessageAt = performance.now();
}
function createPetVisibility(pet) {
    const { root, host, desk, hud, hit, t, send, stage } = pet.base;
    const { state } = pet;
    // ---- Desktop window: mouse, focus and its tray --------------------------------------------
    // Over the desktop the OS decides who gets the mouse. She catches it only over herself and her
    // panels; with the menu or settings open she catches every click, so one outside closes them.
    let interactive = false;
    // A hidden stage is never hit, but her chat or settings may still be open while she hides.
    function overHer(px, py) {
        const element = root.elementFromPoint(px, py);
        return !!element && element !== host && root.contains(element);
    }
    let desktopFocus;
    function syncDesktop() {
        if (!desk)
            return;
        const element = root.elementFromPoint(state.pointerX, state.pointerY);
        // A window that stops catching the mouse never hears it leave, so the status panel closes here.
        if (!state.dragging &&
            (state.hoverTimer || hud.classList.contains('show')) &&
            element !== hit &&
            !(element && hud.contains(element))) {
            clearTimeout(state.hoverTimer);
            state.hoverTimer = 0;
            pet.hud.hideHud();
        }
        const want = !!state.dragging ||
            pet.hud.menuOpen() ||
            pet.hud.panelOpen() ||
            overHer(state.pointerX, state.pointerY);
        if (want !== interactive) {
            interactive = want;
            desk.setInteractive(want);
        }
        const focus = pet.hud.chatOpen() || pet.hud.panelOpen();
        if (focus !== desktopFocus) {
            desktopFocus = focus;
            desk.setFocus(focus);
        }
    }
    function trayLabels() {
        desk?.setLabels({
            show: t('tray_show'),
            hide: t('tray_hide'),
            chat: t('tray_chat'),
            settings: t('tray_settings'),
            display: t('tray_display'),
            pause: t('tray_pause'),
        });
    }
    function patch(change) {
        state.settings = { ...state.settings, ...change, ai: { ...state.settings.ai, ...change.ai } };
        applyVisibility();
        pet.layout.applySize();
        send({ type: 'settings', patch: change });
    }
    // Her own hide ends on time, not at the next message: those can be far apart while agents work.
    let desktopHidden;
    function applyVisibility() {
        const hidden = !!(state.settings.hidden ||
            (state.settings.hiddenUntil && Date.now() < state.settings.hiddenUntil));
        stage.style.display = hidden ? 'none' : 'block';
        if (hidden) {
            pet.speech.closeBubble();
            pet.hud.hideHud();
        }
        clearTimeout(state.unhideTimer);
        if (!state.settings.hidden && state.settings.hiddenUntil > Date.now())
            state.unhideTimer = setTimeout(applyVisibility, Math.min(2 ** 31 - 1, state.settings.hiddenUntil - Date.now() + 50));
        // The tray offers to show her while she hides, even though her window is still up.
        if (desk && hidden !== desktopHidden) {
            desktopHidden = hidden;
            desk.setHidden(hidden);
        }
        syncDesktop();
    }
    return { patch, syncDesktop, applyVisibility, trayLabels };
}
function createPetTouch(pet) {
    const { animator, send, fx, STAGE } = pet.base;
    const { state } = pet;
    // ---- Touch: pokes, pats, shakes, a short temper -----------------------------------------
    let annoyance = 0, pettedUntil = 0;
    const inHead = (py) => py < state.y - state.spriteH * 0.06;
    function petted() {
        const now = performance.now();
        if (state.sulking) {
            state.sulking = false;
            annoyance = 0;
            animator.clearOverride('sulk');
            animator.override('coaxed', 1700, () => animator.override('forgiven', 2200));
            send({ type: 'touch', kind: 'coax' });
            return;
        }
        if (now > pettedUntil)
            send({ type: 'touch', kind: 'pet' });
        pettedUntil = now + 2400;
        animator.override('petted', 2400);
        if (Math.random() < 0.5)
            fx.burst('hearts', STAGE.cx, 400, 3);
        annoyance = Math.max(0, annoyance - 1.5);
    }
    function poked(head) {
        if (head) {
            petted();
            return;
        }
        if (state.sulking) {
            animator.play('recoil');
            return;
        }
        annoyance += 1;
        if (annoyance >= 7) {
            state.sulking = true;
            animator.override('sulk', 14000, () => {
                state.sulking = false;
                annoyance = 0;
            });
            send({ type: 'touch', kind: 'sulk' });
        }
        else if (annoyance >= 5.5) {
            animator.override('redhot', 2400);
            fx.burst('steam', STAGE.cx, 400);
            send({ type: 'touch', kind: 'redhot' });
        }
        else if (annoyance >= 4) {
            animator.override('puffed', 2600);
            animator.play('squish');
            send({ type: 'touch', kind: 'puffed' });
        }
        else if (annoyance >= 2.5) {
            animator.override('annoyed', 2200);
            animator.play('shake');
            send({ type: 'touch', kind: 'annoyed' });
        }
        else {
            animator.override('surprised', 1100);
            animator.play('gasp');
            send({ type: 'touch', kind: 'poke' });
        }
    }
    return { petted, poked, inHead };
}
function createPetPointer(pet) {
    const { listen, desk, send, home } = pet.base;
    const { state } = pet;
    listen(window, 'pointermove', (event) => {
        state.pointerX = event.clientX;
        state.pointerY = event.clientY;
        state.lastPointerAt = performance.now();
        pet.visibility.syncDesktop();
    }, { passive: true, capture: true });
    // Over the desktop she sees the cursor wherever it is, through the window's own polling.
    desk?.onCursor((point) => {
        if (point.x !== state.pointerX || point.y !== state.pointerY)
            state.lastPointerAt = performance.now();
        state.pointerX = point.x;
        state.pointerY = point.y;
        state.systemIdleMs = Number.isFinite(point.idleMs) ? point.idleMs : state.systemIdleMs;
        pet.visibility.syncDesktop();
    });
    desk?.onCommand((name) => {
        if (name === 'chat')
            pet.chatWindow.openChat();
        else if (name === 'settings')
            pet.panel.openPanel();
        else if (name === 'pause')
            send({ type: 'desktop', action: 'pause' });
        else if (name === 'unhide')
            pet.visibility.patch({ hidden: false, hiddenUntil: 0 });
    });
    desk?.onDisplay((id) => send({ type: 'settings', patch: { desktopDisplay: id } }));
    // Only the time of the keystroke is ever used; the key itself is never read.
    listen(window, 'keydown', () => {
        state.lastKeyAt = performance.now();
    }, { passive: true, capture: true });
    listen(window, 'resize', () => {
        pet.layout.applySize();
        pet.layout.settle();
        if (pet.hud.chatOpen())
            pet.chatWindow.placeChat();
    }, { passive: true });
    // Tell the sidecar when nobody is looking, so she does not spend tokens on an empty room.
    // In the side pane she is a frame of the app and cannot see focus or typing anywhere else, so
    // she reports being in view and leaves idleness to the agents' activity. On the desktop she is
    // always in view, and the system's own idle time says whether anyone is there.
    const presence = () => send({
        type: 'presence',
        visible: !document.hidden,
        focused: home === 'pane' ? !document.hidden : home === 'desktop' ? !document.hidden : document.hasFocus(),
        idleMs: home === 'pane'
            ? null
            : home === 'desktop'
                ? state.systemIdleMs
                : Math.round(performance.now() - Math.max(state.lastPointerAt, state.lastKeyAt)),
        language: navigator.language,
    });
    listen(document, 'visibilitychange', presence);
    listen(window, 'focus', presence);
    listen(window, 'blur', presence);
    const presenceTimer = setInterval(presence, 15000);
    return { presenceTimer, presence };
}
