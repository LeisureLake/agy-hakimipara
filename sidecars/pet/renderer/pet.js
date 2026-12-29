// The pet's presence on screen: stage, pose loading, drag and throw, petting, bubble, menu, chat
// and the bridge to the sidecar. It all lives in a closed shadow root so the app's UI is untouched.
// It runs in four homes: over the app window (CDP), in the side pane, in the floating desktop
// window, and on the rehearsal stage.
HAGEMI.boot = async function boot(send, options = {}) {
    const state = new PetSessionState();
    const base = createPetBase(send, options, state, () => runtime.lifecycle.dispose());
    if (!base)
        return null;
    const runtime = new PetRuntime(base, state);
    return createPetMount(runtime);
};
function createPetShell(options) {
    const { clamp, lerp, rand } = HAGEMI.util;
    const { STAGE, MARGIN } = HAGEMI;
    const SIZES = { xs: 130, s: 175, m: 225, l: 295, xl: 380 };
    const HOST_ID = 'hagemi-pet-host';
    const FADE_MS = 120;
    const POSE_CACHE = 10;
    const home = options.desktop
        ? 'desktop'
        : options.embedded
            ? 'pane'
            : options.standalone
                ? 'preview'
                : 'window';
    // The desktop window's own doors (desktop/preload.cjs): cursor, mouse, focus and screenshots.
    const desk = home === 'desktop' ? window.hagemiDesktop || null : null;
    // Only the side pane cannot see the screen: it is a frame inside the app.
    const canLook = home !== 'pane';
    document.getElementById(HOST_ID)?.remove();
    const host = document.createElement('div');
    host.id = HOST_ID;
    host.dataset.home = home;
    host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483000;';
    const root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(HAGEMI.css);
    root.adoptedStyleSheets = [sheet];
    const make = (tag, className, parent = root) => {
        const element = document.createElement(tag);
        if (className)
            element.className = className;
        parent.appendChild(element);
        return element;
    };
    const button = (className, parent, label, onClick) => {
        const element = make('button', className, parent);
        element.type = 'button';
        if (label != null)
            element.textContent = label;
        if (onClick)
            element.addEventListener('click', onClick);
        return element;
    };
    const stage = make('div', 'stage');
    // Composite in the browser. Copying WebGL into software 2D each frame leaks
    // shared sections on long-running Electron 45 transparent windows (#371).
    const backCanvas = make('canvas', '', stage);
    const glCanvas = make('canvas', 'layer', stage);
    const frontCanvas = make('canvas', '', stage);
    // Keep the software renderer independent: a canvas bound to WebGL cannot switch to 2D.
    const spriteCanvas = document.createElement('canvas');
    for (const plane of [backCanvas, frontCanvas, spriteCanvas])
        plane.classList.add('layer');
    const hit = make('div', 'hit', stage);
    // Nothing to catch until her first pose brings its outline.
    hit.style.clipPath = 'polygon(0 0, 0 0, 0 0)';
    const bubble = make('div', 'bubble');
    const bubbleMark = make('span', 'mark', bubble);
    const bubbleText = make('span', 'text', bubble);
    const hud = make('div', 'hud');
    const chat = make('div', 'chat');
    chat.setAttribute('role', 'dialog');
    const menu = make('div', 'menu');
    menu.setAttribute('role', 'menu');
    const panel = make('div', 'panel');
    panel.setAttribute('role', 'dialog');
    return {
        POSE_CACHE,
        hit,
        SIZES,
        STAGE,
        MARGIN,
        stage,
        clamp,
        home,
        bubble,
        bubbleText,
        bubbleMark,
        hud,
        make,
        menu,
        panel,
        chat,
        button,
        host,
        root,
        desk,
        canLook,
        rand,
        lerp,
        FADE_MS,
        backCanvas,
        glCanvas,
        spriteCanvas,
        frontCanvas,
    };
}
// Hosts without WebGL2 can still play painted poses, blinking, position and
// crossfades. The original full sprite already contains its uncut tail.
function createPetSpriteRig(canvas) {
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof OffscreenCanvas !== 'function' || typeof ctx.save !== 'function')
        return null;
    const { STAGE, MARGIN, util: { clamp } } = HAGEMI;
    // Decode jobs close their ImageBitmaps immediately after buildPose.
    function retain(image) {
        const bitmap = new OffscreenCanvas(image.width, image.height);
        bitmap.getContext('2d').drawImage(image, 0, 0);
        return bitmap;
    }
    return {
        buildPose(name, image, blink, _tail, _under, _cut, info) {
            const offsetX = offsetFor(name, info);
            const alpha = alphaGrid(image);
            const pose = {
                name, width: image.width, height: image.height, offsetX, alpha,
                clipPath: HAGEMI.silhouette(alpha, offsetX), sprite: retain(image),
            };
            if (blink && info.blink)
                pose.eyelids = { bitmap: retain(blink), at: info.blink };
            return pose;
        },
        opaqueAt: petOpaqueAt,
        resize(width, height) {
            if (canvas.width !== width)
                canvas.width = width;
            if (canvas.height !== height)
                canvas.height = height;
        },
        draw(current, previous, fade, P, _t, blink, pixelRatio, scale) {
            const k = pixelRatio * scale;
            ctx.resetTransform();
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.setTransform(k, 0, 0, k, 0, 0);
            ctx.translate(MARGIN + STAGE.cx + P.shiftX, MARGIN + 400 + P.bob + P.shiftY);
            ctx.rotate(P.rot);
            ctx.translate(-STAGE.cx, -400);
            if (previous && 'sprite' in previous && fade < 1) {
                ctx.globalAlpha = P.opacity * clamp((1 - fade) * 2.2, 0, 1);
                ctx.drawImage(previous.sprite, previous.offsetX, 0);
            }
            if (current && 'sprite' in current) {
                ctx.globalAlpha = P.opacity * clamp(fade * 1.8, 0, 1);
                ctx.drawImage(current.sprite, current.offsetX, 0);
                if (current.eyelids && fade >= 1) {
                    const { bitmap, at } = current.eyelids;
                    ctx.globalAlpha = P.opacity * blink;
                    ctx.drawImage(bitmap, current.offsetX + at[0], at[1]);
                }
            }
        },
        freePose(pose) {
            if (!('sprite' in pose))
                return;
            pose.sprite.width = 0;
            if (pose.eyelids)
                pose.eyelids.bitmap.width = 0;
        },
        destroy() {
            canvas.width = 0;
        },
    };
}
function createPetBase(send, options, state, dispose) {
    const shell = createPetShell(options);
    const { glCanvas, frontCanvas, backCanvas } = shell;
    const glRig = HAGEMI.createRig(glCanvas, () => {
        if (state.running) {
            dispose();
            send({ type: 'remount' });
        }
    });
    const rig = glRig ?? createPetSpriteRig(shell.spriteCanvas);
    if (!rig) {
        send({ type: 'error', message: 'webgl2-unavailable' });
        return null;
    }
    if (!glRig) {
        glCanvas.replaceWith(shell.spriteCanvas);
        shell.glCanvas = shell.spriteCanvas;
    }
    const fx = HAGEMI.createFx(backCanvas, frontCanvas);
    const animator = HAGEMI.createAnimator(fx);
    const abort = new AbortController();
    const listen = (target, type, handler, extra = {}) => target.addEventListener(type, handler, { signal: abort.signal, ...extra });
    const t = (key, fallback = '') => state.ui[key] || fallback;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    animator.setReducedMotion(reducedMotion.matches);
    listen(reducedMotion, 'change', () => animator.setReducedMotion(reducedMotion.matches));
    // ---- Art: requested over the sidecar bridge, one pose at a time --------------------------
    const { requestArt, receiveArt, disposeArt } = createPetArtCache(send);
    const poses = new Map(), building = new Map();
    const decode = (blob) => createImageBitmap(blob, { premultiplyAlpha: 'premultiply' });
    return {
        ...shell,
        send,
        options,
        poses,
        building,
        requestArt,
        decode,
        rig,
        fx,
        animator,
        listen,
        t,
        abort,
        disposeArt,
        receiveArt,
    };
}
class PetRuntime {
    base;
    state;
    art;
    layout;
    speech;
    hud;
    menu;
    update;
    desktop;
    tabs;
    panel;
    dialog;
    chat;
    chatWindow;
    messages;
    submit;
    visibility;
    touch;
    drag;
    pointer;
    animation;
    lifecycle;
    packets;
    constructor(base, state) {
        this.base = base;
        this.state = state;
        this.art = createPetArt(this);
        this.layout = createPetLayout(this);
        this.speech = createPetSpeech(this);
        this.hud = createPetHud(this);
        this.menu = createPetMenu(this);
        this.update = createPetUpdate(this);
        this.desktop = createPetDesktop(this);
        this.tabs = createPetTabs(this);
        this.panel = createPetPanel(this);
        this.dialog = createPetDialog(this);
        this.chat = createPetChat(this);
        this.chatWindow = createPetChatWindow(this);
        this.messages = createPetMessages(this);
        this.submit = createPetSubmit(this);
        this.visibility = createPetVisibility(this);
        this.touch = createPetTouch(this);
        this.drag = createPetDrag(this);
        this.pointer = createPetPointer(this);
        this.animation = createPetAnimation(this);
        this.lifecycle = createPetLifecycle(this);
        this.packets = createPetPackets(this);
    }
}
function createPetMenu(pet) {
    const { menu, button, make, t, send, clamp, listen, host, root, panel } = pet.base;
    const { state } = pet;
    function openMenu(px, py) {
        // The status panel would open behind the menu once the hover delay ran out.
        clearTimeout(state.hoverTimer);
        pet.hud.hideHud();
        menu.replaceChildren();
        const item = (icon, label, action, { checked, lead } = {}) => {
            const entry = button(`item${lead ? ' lead' : ''}`, menu, null, () => {
                closeMenu();
                action();
            });
            entry.setAttribute('role', checked === undefined ? 'menuitem' : 'menuitemcheckbox');
            if (checked !== undefined)
                entry.setAttribute('aria-checked', String(!!checked));
            make('span', 'icon', entry).textContent = icon;
            entry.appendChild(document.createTextNode(label));
            if (checked)
                make('span', 'check', entry).textContent = '✓';
        };
        const segments = (icon, choices, chosen, pick) => {
            const row = make('div', 'seg', menu);
            make('span', 'icon', row).textContent = icon;
            for (const [key, label] of choices) {
                const choice = button('', row, label, () => {
                    pick(key);
                    openMenu(px, py);
                });
                choice.setAttribute('aria-pressed', String(key === chosen));
            }
        };
        const divider = () => make('div', 'divider', menu);
        item('💬', t('chat_menu', 'Chat with Hagemi…'), () => pet.chatWindow.openChat(), { lead: true });
        item('🗨️', t('talk', 'Say something'), () => send({ type: 'talk' }));
        item('🤚', t('pat', 'Pat her head'), () => pet.touch.petted());
        divider();
        segments('🌐', [
            ['en', 'EN'],
            ['zhs', '中文'],
            ['auto', t('language_auto_short', 'Auto')],
        ], state.settings.language, (value) => pet.visibility.patch({ language: value }));
        segments('📏', [
            ['xs', t('size_xs', 'Tiny')],
            ['s', t('size_s', 'Small')],
            ['m', t('size_m', 'Medium')],
            ['l', t('size_l', 'Large')],
            ['xl', t('size_xl', 'Huge')],
        ], state.settings.size, (value) => pet.visibility.patch({ size: value }));
        divider();
        const float = pet.hud.floatAction();
        if (float)
            item(float.icon, float.label, float.run);
        item('🔇', t('mute', 'Mute comments'), () => pet.visibility.patch({ muted: !state.settings.muted }), {
            checked: !!state.settings.muted,
        });
        item('✨', t('ai', 'AI comments'), () => pet.visibility.patch({ ai: { enabled: !state.settings.ai?.enabled } }), {
            checked: !!state.settings.ai?.enabled,
        });
        item('💤', t('hide', 'Hide for 1 hour'), () => pet.visibility.patch({ hiddenUntil: Date.now() + 3600000 }));
        divider();
        item('⚙️', t('settings', 'Settings…'), () => pet.panel.openPanel());
        // The labels carry their own emoji for older menus; here it moves into the icon column.
        const updateLabel = ((state.updateState.phase === 'available' ? state.ui.update_available_menu : state.ui.update_menu) ||
            'Check for updates…').replace(/^\p{Extended_Pictographic}️?\s*/u, '');
        item(state.updateState.phase === 'available' ? '✨' : '🐾', updateLabel, () => {
            pet.panel.openPanel('about');
            // A check is cached for a minute, so a click after a recent one does not ask GitHub again.
            if (['idle', 'current', 'error'].includes(state.updateState.phase))
                send({ type: 'update_check' });
        });
        menu.classList.add('show');
        const width = menu.offsetWidth, height = menu.offsetHeight;
        menu.style.transform = `translate3d(${clamp(px, 6, pet.layout.viewW() - width - 6)}px, ${clamp(py, 6, pet.layout.viewH() - height - 6)}px, 0)`;
        pet.visibility.syncDesktop();
    }
    function closeMenu() {
        if (pet.hud.menuOpen()) {
            menu.classList.remove('show');
            pet.visibility.syncDesktop();
        }
    }
    // A closed shadow root hides its insides from the window, so clicks are told apart in two places:
    // the window only sees clicks elsewhere in the app, and the root sees which of her parts was hit.
    // The chat stays open on purpose: you may want to read code while talking.
    listen(window, 'pointerdown', (event) => {
        if (!event.composedPath().includes(host)) {
            closeMenu();
            pet.dialog.closePanel();
        }
    }, { capture: true });
    listen(root, 'pointerdown', (event) => {
        const path = event.composedPath();
        if (!path.includes(menu))
            closeMenu();
        if (!path.includes(panel) && !path.includes(menu))
            pet.dialog.closePanel();
    }, { capture: true });
    // ---- Settings -------------------------------------------------------------------------
    // Settings live on the pet: the app offers plugins no way to open a pane on demand.
    return { closeMenu, openMenu };
}
function createPetDrag(pet) {
    const { listen, hit, host, animator, send } = pet.base;
    const { state } = pet;
    let lastClickAt = 0;
    listen(hit, 'pointerdown', (event) => {
        if (event.button !== 0)
            return;
        event.preventDefault();
        hit.setPointerCapture(event.pointerId);
        clearTimeout(state.hoverTimer);
        host.dataset.dragging = '1';
        state.dragging = {
            id: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            offsetX: event.clientX - state.x,
            offsetY: event.clientY - state.y,
            moved: false,
            at: performance.now(),
            px: event.clientX,
            py: event.clientY,
        };
        pet.speech.closeBubble();
        pet.hud.hideHud();
        pet.visibility.syncDesktop();
    });
    listen(hit, 'pointermove', (event) => {
        if (!state.dragging || event.pointerId !== state.dragging.id)
            return;
        if (!state.dragging.moved &&
            Math.hypot(event.clientX - state.dragging.startX, event.clientY - state.dragging.startY) > 4) {
            state.dragging.moved = true;
            if (state.docked) {
                // Pulled out of the wall: she pops back to full size under the cursor.
                state.dragging.offsetX = 0;
                state.dragging.offsetY = 0;
                state.docked = null;
            }
            animator.override('dragged', 1e9);
            send({ type: 'touch', kind: 'grab' });
        }
        state.dragging.px = event.clientX;
        state.dragging.py = event.clientY;
    });
    const endDrag = (event) => {
        if (!state.dragging || (event.pointerId !== undefined && event.pointerId !== state.dragging.id))
            return;
        const now = performance.now(), wasDrag = state.dragging.moved, heldAt = state.dragging.at, startY = state.dragging.startY;
        state.dragging = null;
        delete host.dataset.dragging;
        if (wasDrag) {
            animator.clearOverride('dragged');
            if (state.shakeFlips >= 4) {
                animator.override('dizzy', 3200);
                send({ type: 'touch', kind: 'shaken' });
            }
            else if (state.x < state.spriteW * 0.2 || state.x > pet.layout.viewW() - state.spriteW * 0.2) {
                state.docked = state.x < state.spriteW * 0.2 ? 'left' : 'right';
                state.vx = state.vy = 0;
                pet.layout.keepInBounds();
                pet.animation.savePosition();
            }
            else if (Math.hypot(state.vx, state.vy) > 1100) {
                animator.override('surprised', 700);
            }
            state.shakeFlips = 0;
        }
        else if (now - heldAt < 400) {
            const isDouble = now - lastClickAt < 320;
            lastClickAt = now;
            if (isDouble) {
                animator.override('gift', 1200);
                send({ type: 'talk' });
            }
            else {
                pet.touch.poked(pet.touch.inHead(startY));
            }
        }
        pet.visibility.syncDesktop();
    };
    listen(hit, 'pointerup', endDrag);
    listen(hit, 'pointercancel', endDrag);
    listen(hit, 'contextmenu', (event) => {
        event.preventDefault();
        pet.menu.openMenu(event.clientX, event.clientY);
    });
    listen(hit, 'pointerenter', () => {
        clearTimeout(state.hoverTimer);
        if (state.settings.quotaHoverDelayMs === 0)
            pet.hud.showHud();
        else
            state.hoverTimer = setTimeout(pet.hud.showHud, state.settings.quotaHoverDelayMs);
    });
    listen(hit, 'pointerleave', () => {
        clearTimeout(state.hoverTimer);
        pet.hud.hideHud();
    });
    listen(hit, 'pointermove', (event) => {
        // A slow back-and-forth over her head is a pat.
        if (state.dragging || !pet.touch.inHead(event.clientY))
            return;
        const now = performance.now();
        if (now - state.lastRub.at > 420) {
            state.rub = 0;
            state.lastRub = { x: event.clientX, y: event.clientY, at: now };
        }
        state.rub += Math.hypot(event.clientX - state.lastRub.x, event.clientY - state.lastRub.y);
        state.lastRub = { x: event.clientX, y: event.clientY, at: now };
        if (state.rub > 260) {
            state.rub = 120;
            pet.touch.petted();
        }
    });
}
function createPetMount(pet) {
    const { host, send, home, animator } = pet.base;
    const { state } = pet;
    document.documentElement.appendChild(host);
    pet.layout.applySize();
    pet.layout.placeInitial();
    pet.art.usePose('idle');
    pet.art.preloadClones();
    state.raf = requestAnimationFrame(pet.animation.frame);
    pet.pointer.presence();
    send({ type: 'ready', host: home });
    return {
        receive: pet.packets.receive,
        dispose: pet.lifecycle.dispose,
        animator,
        openChat: pet.chatWindow.openChat,
        openPanel: pet.panel.openPanel,
        get position() {
            return { x: state.x, y: state.y };
        },
    };
}
// Keep canvas placement with shell creation so the updater can verify both together.
function positionPetStage(pet) {
    const { state } = pet;
    const { stage, STAGE, MARGIN } = pet.base;
    // A window dragged to a screen with another scale need not resize, so the scale is checked here.
    const ratio = window.devicePixelRatio || 1, snap = (value) => Math.round(value * ratio) / ratio;
    if (ratio !== state.screenRatio)
        pet.layout.applySize();
    // Placed on whole screen pixels via 2D fixed offsets so Chromium does not promote a 600x600
    // 3D compositor surface over underlying backdrop-filter glass panels.
    const nextStageLeft = `${snap(state.x - (STAGE.w / 2 + MARGIN) * state.scale)}px`;
    const nextStageTop = `${snap(state.y - (STAGE.h / 2 + MARGIN) * state.scale)}px`;
    if (nextStageLeft !== state.lastStageLeft) {
        state.lastStageLeft = nextStageLeft;
        stage.style.left = nextStageLeft;
    }
    if (nextStageTop !== state.lastStageTop) {
        state.lastStageTop = nextStageTop;
        stage.style.top = nextStageTop;
    }
}
