function createPetArt(pet) {
    const { poses, building, requestArt, decode, rig, POSE_CACHE, fx, hit, animator } = pet.base;
    const { state } = pet;
    async function ensurePose(name) {
        if (poses.has(name))
            return poses.get(name);
        if (building.has(name))
            return building.get(name);
        const job = (async () => {
            const info = HAGEMI.rigData[name];
            if (!info)
                return null;
            const files = await Promise.all([
                requestArt(name),
                info.blink ? requestArt(`blink/${name}`) : null,
                ...['tail', 'under', 'cut'].map((layer) => (info.tailRect ? requestArt(`${layer}/${name}`) : null)),
            ]);
            if (!files[0] || !state.running)
                return null;
            const results = await Promise.allSettled(files.map((file) => file && decode(file)));
            let pose;
            try {
                if (!state.running)
                    return null;
                const layers = results.map((result) => {
                    if (result.status === 'rejected')
                        throw result.reason;
                    return result.value;
                });
                pose = rig.buildPose(name, ...layers, info);
            }
            finally {
                for (const result of results) {
                    if (result.status === 'fulfilled')
                        result.value?.close();
                }
            }
            poses.set(name, pose);
            // Keep only the poses in recent use on the GPU; the compressed art stays in memory.
            if (poses.size > POSE_CACHE)
                for (const [other, value] of poses) {
                    if (value !== state.current && value !== state.previous && other !== state.wantedPose) {
                        rig.freePose(value);
                        poses.delete(other);
                        break;
                    }
                }
            return pose;
        })().finally(() => building.delete(name));
        building.set(name, job);
        return job;
    }
    async function preloadClones() {
        const art = await requestArt('idle');
        if (!art || !state.running)
            return;
        const image = await createImageBitmap(art, {
            resizeWidth: 222,
            resizeHeight: 256,
            resizeQuality: 'high',
        });
        if (state.running)
            fx.setCloneImage(image);
        else
            image.close();
    }
    function usePose(name) {
        if (state.wantedPose === name || !name)
            return;
        state.wantedPose = name;
        ensurePose(name).then((pose) => {
            if (!pose || state.wantedPose !== name || state.current === pose)
                return;
            state.previous = state.current;
            state.current = pose;
            // Her clickable outline follows the pose. The browser does the hit-testing, so it works
            // even where a plugin's iframe would swallow the page's own pointer events.
            hit.style.clipPath = pose.clipPath;
            state.fade = state.previous ? 0 : 1;
            state.fadeStart = performance.now();
            if (state.previous)
                animator.play('pop');
        });
    }
    // A small cut-out of a pose on a canvas: her face for the chat header, or all of her.
    async function portrait(canvas, name, face) {
        const blob = await requestArt(name), info = HAGEMI.rigData[name];
        if (!blob || !info || !state.running)
            return;
        const bitmap = await createImageBitmap(blob);
        try {
            if (!state.running)
                return;
            const ratio = Math.min(2, window.devicePixelRatio || 1), width = canvas.clientWidth || 40, height = canvas.clientHeight || 40;
            canvas.width = Math.round(width * ratio);
            canvas.height = Math.round(height * ratio);
            const ctx = canvas.getContext('2d');
            ctx.imageSmoothingQuality = 'high';
            if (face && info.eyes) {
                const [[ax, ay], [bx, by]] = info.eyes, gap = Math.max(50, Math.hypot(bx - ax, by - ay)), size = gap * 3.3;
                ctx.drawImage(bitmap, (ax + bx) / 2 - size / 2, (ay + by) / 2 - size * 0.75, size, size, 0, 0, canvas.width, canvas.height);
            }
            else {
                const fit = Math.min(canvas.width / bitmap.width, canvas.height / bitmap.height);
                ctx.drawImage(bitmap, (canvas.width - bitmap.width * fit) / 2, canvas.height - bitmap.height * fit, bitmap.width * fit, bitmap.height * fit);
            }
        }
        finally {
            bitmap.close();
        }
    }
    return { portrait, usePose, preloadClones };
}
function createPetLayout(pet) {
    const { SIZES, STAGE, MARGIN, stage, hit, bodyCanvas, rig, fx, clamp, home } = pet.base;
    const { state } = pet;
    function applySize() {
        const height = SIZES[state.settings.size] || SIZES.m;
        state.scale = height / STAGE.h;
        state.screenRatio = window.devicePixelRatio || 1;
        state.pixelRatio = Math.min(2, state.screenRatio);
        state.spriteW = 500 * state.scale;
        state.spriteH = height;
        // The canvases are sized in whole screen pixels and shown at exactly that size: a canvas
        // stretched even a fraction of a pixel is resampled by the browser and goes soft.
        const pixelW = Math.ceil((STAGE.w + MARGIN * 2) * state.scale * state.pixelRatio), pixelH = Math.ceil((STAGE.h + MARGIN * 2) * state.scale * state.pixelRatio);
        stage.style.width = `${pixelW / state.pixelRatio}px`;
        stage.style.height = `${pixelH / state.pixelRatio}px`;
        hit.style.left = `${MARGIN * state.scale}px`;
        hit.style.top = `${MARGIN * state.scale}px`;
        hit.style.width = `${STAGE.w * state.scale}px`;
        hit.style.height = `${state.spriteH}px`;
        if (bodyCanvas.width !== pixelW || bodyCanvas.height !== pixelH) {
            bodyCanvas.width = pixelW;
            bodyCanvas.height = pixelH;
        }
        rig.resize(pixelW, pixelH);
        fx.resize(pixelW, pixelH);
        keepInBounds();
    }
    const viewW = () => window.innerWidth, viewH = () => window.innerHeight;
    function keepInBounds() {
        if (state.docked) {
            state.x = state.docked === 'left' ? 0 : viewW();
            state.y = clamp(state.y, state.spriteH * 0.3, Math.max(state.spriteH * 0.3, viewH() - state.spriteH * 0.3));
            return;
        }
        const marginX = state.spriteW * 0.22, marginY = state.spriteH * 0.2;
        state.x = clamp(state.x, marginX, Math.max(marginX, viewW() - marginX));
        state.y = clamp(state.y, marginY, Math.max(marginY, viewH() - marginY));
    }
    // Her spot is kept as a fraction of the window: a hidden window measures zero when she
    // arrives, and a resize should carry her along rather than strand her.
    // The side pane, the app window and the desktop are different shapes, so each remembers its own spot.
    const positionKey = home === 'desktop' ? 'desktopPosition' : home === 'pane' ? 'panelPosition' : 'position';
    function placeInitial() {
        const p = state.settings[positionKey];
        state.anchor = p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
        state.docked = p && (p.dock === 'left' || p.dock === 'right') ? p.dock : null;
        settle();
    }
    function settle() {
        if (viewW() < 8 || viewH() < 8)
            return;
        if (!state.anchor)
            state.anchor = {
                x: home === 'pane' ? 0.5 : 1 - (state.spriteW * 0.7) / viewW(),
                y: 1 - (state.spriteH * 0.62) / viewH(),
            };
        state.x = state.anchor.x * viewW();
        state.y = state.anchor.y * viewH();
        keepInBounds();
    }
    return { viewW, viewH, applySize, keepInBounds, settle, positionKey, placeInitial };
}
function createPetSpeech(pet) {
    const { bubble, clamp, bubbleText, bubbleMark, animator, listen } = pet.base;
    const { state } = pet;
    // ---- Bubble ---------------------------------------------------------------------------
    function placeBubble() {
        const width = bubble.offsetWidth, height = bubble.offsetHeight;
        const headX = state.docked === 'left'
            ? state.x + state.spriteW * 0.26
            : state.docked === 'right'
                ? state.x - state.spriteW * 0.26
                : state.x, top = state.y - state.spriteH * 0.52;
        let left = clamp(headX - width / 2, 8, pet.layout.viewW() - width - 8), topPx = top - height - 4, side = 'above';
        if (topPx < 6) {
            const roomRight = pet.layout.viewW() - (state.x + state.spriteW * 0.5);
            if (roomRight > width + 12) {
                left = state.x + state.spriteW * 0.46;
                side = 'right';
            }
            else {
                left = Math.max(8, state.x - state.spriteW * 0.46 - width);
                side = 'left';
            }
            topPx = clamp(state.y - state.spriteH * 0.38, 6, pet.layout.viewH() - height - 6);
        }
        bubble.style.transform = `translate3d(${left}px, ${topPx}px, 0)`;
        bubble.dataset.side = side;
        bubble.style.setProperty('--tail-x', `${clamp(headX - left, 18, width - 18)}px`);
    }
    function startSpeech(item) {
        const cjk = /[㐀-鿿぀-ヿ]/.test(item.text);
        state.speech = {
            ...item,
            chars: Array.from(item.text),
            shown: 0,
            clock: 0,
            step: cjk ? 0.042 : 0.019,
            finished: 0,
            hold: item.ms || clamp(1900 + item.text.length * (cjk ? 110 : 48), 2900, 9500),
        };
        bubbleText.textContent = '';
        bubbleMark.textContent = item.ai ? '✦' : '';
        bubble.classList.add('show');
        placeBubble();
        const mood = HAGEMI.MOODS[item.mood];
        if (mood &&
            !state.sulking &&
            !state.dragging &&
            !state.docked &&
            !HAGEMI.STATES[animator.state]?.keepPose)
            animator.override(mood, state.speech.hold + 600);
        animator.setTalking(true);
    }
    function stepSpeech(dt, now) {
        if (!state.speech) {
            // Keep quiet while someone is typing, then speak.
            if (state.speechQueue.length &&
                (now - state.lastKeyAt > 1400 || now - state.speechQueue[0].queuedAt > 12000))
                startSpeech(state.speechQueue.shift());
            return;
        }
        if (state.speech.shown < state.speech.chars.length) {
            state.speech.clock += dt;
            while (state.speech.clock >= state.speech.step && state.speech.shown < state.speech.chars.length) {
                state.speech.clock -= state.speech.step;
                state.speech.shown++;
            }
            bubbleText.textContent = state.speech.chars.slice(0, state.speech.shown).join('');
            placeBubble();
            if (state.speech.shown >= state.speech.chars.length) {
                state.speech.finished = now;
                animator.setTalking(false);
            }
        }
        else if (!bubble.matches(':hover') && now - state.speech.finished > state.speech.hold) {
            closeBubble();
        }
    }
    function closeBubble() {
        state.speech = null;
        animator.setTalking(false);
        bubble.classList.remove('show');
    }
    listen(bubble, 'click', closeBubble);
    return { closeBubble, stepSpeech, placeBubble };
}
function createPetHud(pet) {
    const { hud, make, clamp, menu, panel, chat, animator, home, t, send } = pet.base;
    const { state } = pet;
    // ---- HUD ------------------------------------------------------------------------------
    function renderHud() {
        hud.replaceChildren();
        for (const row of state.hudRows) {
            if (row.kind === 'head') {
                make('div', 'head', hud).textContent = row.label;
                continue;
            }
            if (row.kind === 'tiles') {
                const tiles = make('div', 'tiles', hud);
                for (const tile of row.tiles || []) {
                    const cell = make('div', 'tile', tiles);
                    make('b', 'tile-value', cell).textContent = tile.value;
                    make('span', 'tile-label', cell).textContent = tile.label;
                }
                continue;
            }
            // A head-less group, like the agents, sits under a hairline instead.
            if (row.kind === 'rule') {
                make('div', 'rule', hud);
                continue;
            }
            const line = make('div', 'row', hud);
            make('span', 'label', line).textContent = row.label;
            if (row.level != null) {
                const meter = make('span', 'meter', line);
                const fill = make('span', 'fill', meter);
                fill.style.width = `${Math.round(row.level * 100)}%`;
                fill.dataset.tone = row.tone || (row.level < 0.1 ? 'bad' : row.level < 0.25 ? 'warn' : 'ok');
            }
            make('span', 'value', line).textContent = row.value;
        }
    }
    function placeHud() {
        const width = hud.offsetWidth, height = hud.offsetHeight;
        const left = clamp(state.x - width / 2, 8, pet.layout.viewW() - width - 8);
        const below = state.y + state.spriteH * 0.52 + 6;
        const top = below + height < pet.layout.viewH()
            ? below
            : clamp(state.y - state.spriteH * 0.52 - height - 6, 6, pet.layout.viewH() - height - 6);
        hud.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    }
    const menuOpen = () => menu.classList.contains('show'), panelOpen = () => panel.classList.contains('show'), chatOpen = () => chat.classList.contains('show');
    function showHud() {
        if (state.hudRows.length && !state.dragging && !menuOpen() && !panelOpen()) {
            renderHud();
            hud.classList.add('show');
            placeHud();
            animator.setMood({ showStash: true });
        }
    }
    function hideHud() {
        hud.classList.remove('show');
        animator.setMood({ showStash: false });
    }
    // ---- Menu -----------------------------------------------------------------------------
    // The desktop window, as the menu and settings offer it: float, come back, or set it up.
    function floatAction() {
        if (home === 'desktop')
            return {
                icon: '🏠',
                label: t('menu_back', 'Back to the side pane'),
                run: () => send({ type: 'desktop', action: 'pause' }),
            };
        if (!state.desktopState.supported)
            return null;
        if (state.desktopState.installed && state.desktopState.enabled && state.desktopState.running)
            return null;
        if (state.desktopState.installed)
            return {
                icon: '🪟',
                label: t('menu_float', 'Float on the desktop'),
                run: () => send({ type: 'desktop', action: 'resume' }),
            };
        return {
            icon: '🪟',
            label: `${t('menu_float', 'Float on the desktop')}…`,
            run: () => pet.panel.openPanel('desktop'),
        };
    }
    return { hideHud, floatAction, menuOpen, panelOpen, chatOpen, showHud, placeHud, renderHud };
}
function createPetArtCache(send) {
    let disposed = false;
    const blobs = new Map(), pendingArt = new Map();
    function requestArt(name) {
        if (disposed)
            return Promise.resolve(null);
        if (blobs.has(name))
            return Promise.resolve(blobs.get(name));
        if (pendingArt.has(name))
            return pendingArt.get(name).promise;
        let resolve;
        const promise = new Promise((done) => {
            resolve = done;
        });
        pendingArt.set(name, { promise, resolve });
        try {
            send({ type: 'art', name });
        }
        catch (error) {
            pendingArt.delete(name);
            resolve(null);
            throw error;
        }
        return promise;
    }
    function receiveArt(name, data) {
        if (disposed)
            return;
        const entry = pendingArt.get(name);
        let blob = null;
        try {
            if (data) {
                const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
                blob = new Blob([bytes], { type: 'image/webp' });
                blobs.set(name, blob);
            }
        }
        finally {
            pendingArt.delete(name);
            entry?.resolve(blob);
        }
    }
    function disposeArt() {
        disposed = true;
        for (const entry of pendingArt.values())
            entry.resolve(null);
        pendingArt.clear();
        blobs.clear();
    }
    return { requestArt, receiveArt, disposeArt };
}
