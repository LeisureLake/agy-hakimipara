function wpNode(id) {
    return document.getElementById(id);
}
function wpFallback(reason) {
    globalThis.noteFallback?.('wallpaper-prism:' + reason);
}
class PrismGallery {
    root = document.documentElement;
    popStatusBadge = wpNode('wpPopStatusBadge');
    prismSyncBar = wpNode('wpPrismSyncBar');
    prismSyncTitle = wpNode('wpPrismSyncTitle');
    prismSyncSub = wpNode('wpPrismSyncSub');
    prismSyncBtn = wpNode('wpPrismSyncBtn');
    activeCard = wpNode('wpActiveCard');
    activeKindPill = wpNode('wpActiveKindPill');
    activeTitleEl = wpNode('wpActiveTitle');
    quickMuteBtn = wpNode('wpQuickMuteBtn');
    clearActiveBtn = wpNode('wpClearActiveBtn');
    passThroughRow = wpNode('wpPassThroughRow');
    passThroughChk = wpNode('wpPassThroughChk');
    openGalleryBtn = wpNode('wpOpenGalleryBtn');
    modal = wpNode('wpGalleryModal');
    modalSub = wpNode('wpModalSub');
    modalPrismSyncBtn = wpNode('wpModalPrismSyncBtn');
    rescanBtn = wpNode('wpRescanBtn');
    modalCloseBtn = wpNode('wpModalCloseBtn');
    kindTabs = wpNode('wpKindTabs');
    searchInput = wpNode('wpSearchInput');
    foldersCount = wpNode('wpFoldersCount');
    folderPathInput = wpNode('wpFolderPathInput');
    addFolderBtn = wpNode('wpAddFolderBtn');
    folderChips = wpNode('wpFolderChips');
    galleryGrid = wpNode('wpGalleryGrid');
    galleryEmpty = wpNode('wpGalleryEmpty');
    modalMuteChk = wpNode('wpModalMuteChk');
    volumeRange = wpNode('wpVolumeRange');
    volumeVal = wpNode('wpVolumeVal');
    pauseHiddenChk = wpNode('wpPauseHiddenChk');
    interactiveWebChk = wpNode('wpInteractiveWebChk');
    slideIntervalSelect = wpNode('wpSlideIntervalSelect');
    status = null;
    libraryItems = [];
    currentKindFilter = 'all';
    searchTimer = 0;
    generation = 0;
    activeObjectUrls = [];
    thumbObjectUrlMap = new Map();
    thumbQueue = [];
    thumbPending = 0;
    MCP_THUMB_CONCURRENCY = 3;
    slideshowTimer = 0;
    currentSlideIdx = 0;
    activeSlideshowRunner = null;
    currentSlideObjectUrl = '';
    degradedVideoPreview = false;
    lastRenderedSig = '';
    activeWebItemId = '';
    assetCache = new Map();
    pendingAssets = new Map();
    lastRenderedGallerySig = '';
    media = createWallpaperTransport({ activeObjectUrls: this.activeObjectUrls });
    async resolveMedia(itemId, slot, slideIndex, trackOnStage) {
        if (!this.media.isMcpRpcEnv()) {
            return { ok: true, url: this.media.buildDirectMediaUrl(itemId, slot, slideIndex) };
        }
        var normSlot = slot || 'primary';
        var baseApi = '/api/ui-prefs/wallpaper/media?id=' +
            encodeURIComponent(itemId) +
            '&slot=' +
            encodeURIComponent(normSlot) +
            (slideIndex !== undefined && slideIndex !== null
                ? '&index=' + encodeURIComponent(String(slideIndex))
                : '');
        var preferDataUrl = normSlot === 'preview' || normSlot === 'slide';
        return await this.media.fetchMcpChunkedBlobUrl(baseApi, trackOnStage, preferDataUrl);
    }
    ensureStageElements() {
        var layer = wpNode('customBgLayer');
        if (!layer)
            return null;
        var img = wpNode('customBgImg');
        if (!img) {
            img = document.createElement('img');
            img.id = 'customBgImg';
            img.className = 'custom-bg-img';
            img.alt = '';
            img.decoding = 'async';
            layer.insertBefore(img, layer.firstChild || null);
        }
        var video = wpNode('customBgVideo');
        if (!video) {
            video = document.createElement('video');
            video.id = 'customBgVideo';
            video.className = 'custom-bg-video';
            video.loop = true;
            video.muted = true;
            video.playsInline = true;
            video.setAttribute('playsinline', '');
            video.preload = 'auto';
            video.hidden = true;
            layer.appendChild(video);
        }
        var web = wpNode('customBgWebFrame');
        if (!web) {
            web = document.createElement('iframe');
            web.id = 'customBgWebFrame';
            web.className = 'custom-bg-web';
            web.setAttribute('sandbox', 'allow-scripts');
            web.setAttribute('referrerpolicy', 'no-referrer');
            web.setAttribute('tabindex', '-1');
            web.setAttribute('aria-hidden', 'true');
            web.hidden = true;
            layer.appendChild(web);
        }
        return { layer: layer, img: img, video: video, web: web };
    }
    stopSlideshowTimer() {
        if (this.slideshowTimer) {
            clearInterval(this.slideshowTimer);
            this.slideshowTimer = 0;
        }
    }
    teardownDynamicMediaOnly(options) {
        const { root } = this;
        var clearImg = Boolean(options && options.clearImg);
        this.stopSlideshowTimer();
        this.activeSlideshowRunner = null;
        this.currentSlideObjectUrl = '';
        this.degradedVideoPreview = false;
        this.media.revokeStageObjectUrls();
        delete root.dataset.prismPassthrough;
        delete root.dataset.wpWebInteractive;
        this.lastRenderedSig = '';
        this.activeWebItemId = '';
        this.assetCache.clear();
        this.pendingAssets.clear();
        const els = this.ensureStageElements();
        if (!els)
            return;
        if (els.video) {
            try {
                els.video.pause();
            }
            catch (e) {
                wpFallback('fallback:teardownDynamicMediaOnly.pause');
            }
            els.video.removeAttribute('src');
            try {
                els.video.load();
            }
            catch (e) {
                wpFallback('lookup:teardownDynamicMediaOnly.load');
            }
            els.video.hidden = true;
        }
        if (els.web) {
            els.web.onload = null;
            els.web.removeAttribute('srcdoc');
            els.web.removeAttribute('src');
            els.web.hidden = true;
        }
        if (els.img) {
            if (clearImg)
                els.img.removeAttribute('src');
            els.img.hidden = false;
        }
    }
    kindDisplayLabel(kind) {
        var map = {
            video: '视频',
            scene: 'SCENE',
            slideshow: '轮播',
            web: 'WEB',
            image: '图片',
        };
        return map[kind] || String(kind || '壁纸').toUpperCase();
    }
    syncStatusBadge(statusObj) {
        const { popStatusBadge } = this;
        const { activeItem } = statusObj;
        const wp = statusObj.wallpaper || {};
        if (popStatusBadge) {
            if (wp.mode === 'prism_sync') {
                popStatusBadge.textContent = '联动 Prism 中';
            }
            else if (wp.mode === 'item' && activeItem) {
                popStatusBadge.textContent = this.kindDisplayLabel(activeItem.kind) + ' · 已启用';
            }
            else if (statusObj.totalItems > 0) {
                popStatusBadge.textContent = '已发现 ' + statusObj.totalItems + ' 款壁纸';
            }
            else {
                popStatusBadge.textContent = '未启用';
            }
        }
    }
    syncControlsUi(statusObj) {
        const { prismSyncBar, prismSyncTitle, prismSyncSub, prismSyncBtn, modalPrismSyncBtn, passThroughRow, passThroughChk, activeCard, activeKindPill, activeTitleEl, quickMuteBtn, modalMuteChk, volumeRange, volumeVal, pauseHiddenChk, interactiveWebChk, slideIntervalSelect, modalSub, } = this;
        if (!statusObj)
            return;
        var wp = statusObj.wallpaper || {};
        var prism = statusObj.prism || {};
        var steam = statusObj.steam || {};
        const activeItem = statusObj.activeItem;
        var isDynamic = wp.mode === 'item' || wp.mode === 'prism_sync';
        this.syncStatusBadge(statusObj);
        if (prismSyncBar) {
            prismSyncBar.hidden = !prism.installed;
            prismSyncBar.classList.toggle('is-synced', wp.mode === 'prism_sync');
            if (prismSyncTitle) {
                prismSyncTitle.textContent = prism.running
                    ? 'agy-wallpaper-prism 运行中'
                    : '已检测到 agy-wallpaper-prism';
            }
            if (prismSyncSub) {
                var pName = prism.activeItem ? prism.activeItem.title : prism.activeWallpaperId || '暂未选定壁纸';
                prismSyncSub.textContent = '当前壁纸：' + pName;
            }
            if (prismSyncBtn) {
                prismSyncBtn.textContent = wp.mode === 'prism_sync' ? '已跟随' : '跟随 Prism';
                prismSyncBtn.classList.toggle('primary', wp.mode !== 'prism_sync');
            }
        }
        if (modalPrismSyncBtn) {
            modalPrismSyncBtn.hidden = !prism.installed;
            modalPrismSyncBtn.textContent = wp.mode === 'prism_sync' ? '✓ 正在跟随 Prism' : '跟随 Prism 当前壁纸';
        }
        if (passThroughRow) {
            passThroughRow.hidden = !(prism.installed && this.media.isAntigravityEmbedded());
            if (passThroughChk)
                passThroughChk.checked = wp.prismHostPassThrough !== false;
        }
        if (activeCard) {
            activeCard.hidden = !isDynamic;
            if (isDynamic) {
                if (activeKindPill) {
                    activeKindPill.textContent = activeItem ? this.kindDisplayLabel(activeItem.kind) : 'PRISM';
                }
                if (activeTitleEl) {
                    activeTitleEl.textContent = activeItem
                        ? activeItem.title
                        : wp.mode === 'prism_sync'
                            ? '宿主 Prism 壁纸透出中'
                            : '动态壁纸';
                }
                if (quickMuteBtn) {
                    var showAudio = (statusObj.resolvedMediaKind === 'video' && !this.degradedVideoPreview) ||
                        statusObj.resolvedMediaKind === 'web';
                    quickMuteBtn.hidden = !showAudio;
                    quickMuteBtn.textContent = wp.muted !== false ? '静音中' : '有声';
                }
            }
        }
        if (modalMuteChk)
            modalMuteChk.checked = wp.muted !== false;
        if (volumeRange) {
            const volume = Number(wp.volume);
            var pct = Math.round((Number.isFinite(volume) ? volume : 0.4) * 100);
            volumeRange.value = String(pct);
            if (typeof setLgSliderPct === 'function')
                setLgSliderPct(volumeRange);
            if (volumeVal)
                volumeVal.textContent = pct + '%';
        }
        if (pauseHiddenChk)
            pauseHiddenChk.checked = wp.pauseOnHidden !== false;
        if (interactiveWebChk)
            interactiveWebChk.checked = wp.interactiveWeb === true;
        if (slideIntervalSelect && wp.slideIntervalSec) {
            slideIntervalSelect.value = String(wp.slideIntervalSec);
        }
        if (modalSub) {
            var parts = [];
            parts.push(steam.detected ? 'Steam 创意工坊 (431960) 已连接' : '未检测到默认 Steam 创意工坊');
            if (prism.installed)
                parts.push('agy-wallpaper-prism 已就绪');
            parts.push('共 ' + (statusObj.totalItems || 0) + ' 款可用壁纸');
            modalSub.textContent = parts.join(' · ');
        }
    }
    formatBytesShort(bytes) {
        var n = Number(bytes) || 0;
        if (n <= 0)
            return '';
        if (n >= 1024 * 1024)
            return (n / (1024 * 1024)).toFixed(1) + ' MB';
        return Math.max(1, Math.round(n / 1024)) + ' KB';
    }
    renderFolderChips(folders) {
        const { foldersCount, folderChips } = this;
        var list = Array.isArray(folders) ? folders : [];
        if (foldersCount)
            foldersCount.textContent = '（' + list.length + ' 个目录）';
        if (!folderChips)
            return;
        folderChips.innerHTML = '';
        list.forEach((dir) => {
            var chip = document.createElement('span');
            chip.className = 'wp-folder-chip';
            var txt = document.createElement('span');
            txt.textContent = dir;
            var del = document.createElement('button');
            del.type = 'button';
            del.textContent = '✕';
            del.title = '移除该目录';
            del.addEventListener('click', () => {
                void this.dialog.removeCustomFolder(dir);
            });
            chip.appendChild(txt);
            chip.appendChild(del);
            folderChips.appendChild(chip);
        });
    }
    rememberThumbObjectUrl(itemId, srcUrl) {
        if (this.thumbObjectUrlMap.has(itemId)) {
            var prev = this.thumbObjectUrlMap.get(itemId);
            if (prev && prev !== srcUrl && String(prev).indexOf('blob:') === 0) {
                try {
                    URL.revokeObjectURL(prev);
                }
                catch (e) {
                    wpFallback('cleanup:rememberThumbObjectUrl.revokeObjectURL');
                }
            }
            this.thumbObjectUrlMap.delete(itemId);
        }
        this.thumbObjectUrlMap.set(itemId, srcUrl);
        while (this.thumbObjectUrlMap.size > 96) {
            var oldestKey = this.thumbObjectUrlMap.keys().next().value;
            var oldestUrl = this.thumbObjectUrlMap.get(oldestKey);
            this.thumbObjectUrlMap.delete(oldestKey);
            if (oldestUrl && String(oldestUrl).indexOf('blob:') === 0) {
                try {
                    URL.revokeObjectURL(oldestUrl);
                }
                catch (e) {
                    wpFallback('cleanup:rememberThumbObjectUrl.revokeObjectURL');
                }
            }
        }
    }
    showThumbFallback(thumbEl, fallbackLabel) {
        if (!thumbEl || thumbEl.querySelector('.wp-card-fallback'))
            return;
        var fb = document.createElement('span');
        fb.className = 'wp-card-fallback';
        fb.textContent = fallbackLabel || 'WALLPAPER';
        thumbEl.insertBefore(fb, thumbEl.firstChild || null);
    }
    pumpMcpThumbQueue() {
        const { modal } = this;
        while (this.thumbPending < this.MCP_THUMB_CONCURRENCY && this.thumbQueue.length > 0) {
            if (modal && modal.hidden) {
                this.thumbQueue.length = 0;
                return;
            }
            var task = this.thumbQueue.shift();
            if (!task || !task.imgEl || !task.imgEl.isConnected) {
                continue;
            }
            if (this.thumbObjectUrlMap.has(task.itemId)) {
                task.imgEl.src = this.thumbObjectUrlMap.get(task.itemId);
                task.imgEl.hidden = false;
                continue;
            }
            ((curTask) => {
                this.thumbPending += 1;
                this.resolveMedia(curTask.itemId, 'preview', null, false)
                    .then((r) => {
                    var u = r && r.ok ? r.url || r.dataUrl || r.objectUrl : '';
                    if (u) {
                        this.rememberThumbObjectUrl(curTask.itemId, u);
                        if (curTask.imgEl.isConnected) {
                            curTask.imgEl.src = u;
                            curTask.imgEl.hidden = false;
                        }
                    }
                    else if (curTask.imgEl.isConnected) {
                        var hostThumb = curTask.imgEl.parentNode;
                        curTask.imgEl.remove();
                        this.showThumbFallback(hostThumb, curTask.fallbackLabel);
                    }
                })
                    .catch(() => {
                    if (curTask.imgEl && curTask.imgEl.isConnected) {
                        var hostThumb = curTask.imgEl.parentNode;
                        curTask.imgEl.remove();
                        this.showThumbFallback(hostThumb, curTask.fallbackLabel);
                    }
                })
                    .finally(() => {
                    this.thumbPending = Math.max(0, this.thumbPending - 1);
                    this.pumpMcpThumbQueue();
                });
            })(task);
        }
    }
    attachThumbPreview(imgEl, item) {
        if (!item.hasPreview)
            return;
        if (!this.media.isMcpRpcEnv()) {
            imgEl.loading = 'lazy';
            imgEl.hidden = false;
            imgEl.src = this.media.buildDirectMediaUrl(item.id, 'preview');
            return;
        }
        if (this.thumbObjectUrlMap.has(item.id)) {
            imgEl.src = this.thumbObjectUrlMap.get(item.id);
            imgEl.hidden = false;
            return;
        }
        imgEl.hidden = true;
        this.thumbQueue.push({
            imgEl: imgEl,
            itemId: item.id,
            fallbackLabel: this.kindDisplayLabel(item.kind),
        });
    }
    async loadLibrary(forceRefresh) {
        const { searchInput } = this;
        if (typeof api !== 'function')
            return;
        try {
            var q = searchInput ? searchInput.value.trim() : '';
            var url = '/api/ui-prefs/wallpaper/library?kind=' +
                encodeURIComponent(this.currentKindFilter) +
                (q ? '&q=' + encodeURIComponent(q) : '') +
                (forceRefresh ? '&refresh=1' : '');
            var res = await api(url);
            if (!res || !res.ok)
                return;
            this.libraryItems = Array.isArray(res.items) ? res.items : [];
            this.renderFolderChips(res.customFolders || []);
            this.renderGalleryGrid(Boolean(forceRefresh));
        }
        catch (e) {
            wpFallback('fallback:loadLibrary.encodeURIComponent');
        }
    }
    bindLibrary() {
        const { rescanBtn, kindTabs, searchInput, addFolderBtn, folderPathInput, modalMuteChk, volumeRange, volumeVal, pauseHiddenChk, interactiveWebChk, slideIntervalSelect, } = this;
        if (rescanBtn) {
            rescanBtn.addEventListener('click', async () => {
                rescanBtn.disabled = true;
                try {
                    await this.dialog.refreshStatus(true);
                    await this.loadLibrary(true);
                    if (typeof showConsoleToast === 'function')
                        showConsoleToast('🔄 壁纸库扫描完成');
                }
                finally {
                    rescanBtn.disabled = false;
                }
            });
        }
        if (kindTabs) {
            kindTabs.addEventListener('click', (ev) => {
                const clicked = ev.target;
                var btn = clicked && clicked.closest ? clicked.closest('[data-wp-kind]') : null;
                if (!btn)
                    return;
                this.currentKindFilter = btn.getAttribute('data-wp-kind') || 'all';
                var allBtns = kindTabs.querySelectorAll('[data-wp-kind]');
                for (var i = 0; i < allBtns.length; i += 1) {
                    allBtns[i].classList.toggle('is-active', allBtns[i] === btn);
                }
                if (kindTabs.__lgSeg && typeof kindTabs.__lgSeg.sync === 'function')
                    kindTabs.__lgSeg.sync();
                void this.loadLibrary(false);
            });
        }
        if (searchInput) {
            searchInput.addEventListener('input', () => {
                if (this.searchTimer)
                    clearTimeout(this.searchTimer);
                this.searchTimer = setTimeout(() => {
                    void this.loadLibrary(false);
                }, 180);
            });
        }
        if (addFolderBtn)
            addFolderBtn.addEventListener('click', () => {
                void this.dialog.addCustomFolder();
            });
        if (folderPathInput) {
            folderPathInput.addEventListener('keydown', (ev) => {
                if (ev.key === 'Enter') {
                    ev.preventDefault();
                    void this.dialog.addCustomFolder();
                }
            });
        }
        if (modalMuteChk) {
            modalMuteChk.addEventListener('change', () => {
                void this.dialog.applyWallpaperPatch({ muted: modalMuteChk.checked });
            });
        }
        if (volumeRange) {
            volumeRange.addEventListener('input', () => {
                var pct = Math.max(0, Math.min(100, Number(volumeRange.value) || 0));
                if (typeof setLgSliderPct === 'function')
                    setLgSliderPct(volumeRange);
                if (volumeVal)
                    volumeVal.textContent = pct + '%';
                var vol = pct / 100;
                var vid = wpNode('customBgVideo');
                if (vid) {
                    vid.volume = vol;
                    if (pct > 0 && vid.muted) {
                        vid.muted = false;
                        if (modalMuteChk)
                            modalMuteChk.checked = false;
                    }
                }
                var curWp = this.status?.wallpaper || {};
                this.controls.applyLiveWebControls({
                    ...curWp,
                    volume: vol,
                    muted: pct > 0 ? false : curWp.muted !== false,
                });
            });
            volumeRange.addEventListener('change', () => {
                var pct = Math.max(0, Math.min(100, Number(volumeRange.value) || 0));
                void this.dialog.applyWallpaperPatch({ volume: pct / 100, ...(pct > 0 ? { muted: false } : {}) });
            });
        }
        if (pauseHiddenChk) {
            pauseHiddenChk.addEventListener('change', () => {
                void this.dialog.applyWallpaperPatch({ pauseOnHidden: pauseHiddenChk.checked });
            });
        }
        if (interactiveWebChk) {
            interactiveWebChk.addEventListener('change', () => {
                void this.dialog.applyWallpaperPatch({ interactiveWeb: interactiveWebChk.checked });
            });
        }
        if (slideIntervalSelect) {
            slideIntervalSelect.addEventListener('change', () => {
                void this.dialog.applyWallpaperPatch({ slideIntervalSec: Number(slideIntervalSelect.value) || 30 });
            });
        }
        document.addEventListener('visibilitychange', () => {
            var wp = this.status?.wallpaper;
            if (wp && (wp.mode === 'item' || wp.mode === 'prism_sync')) {
                this.controls.applyLiveVideoControls(wp);
                this.controls.applyLiveWebControls(wp);
            }
        });
    }
    bindAssetBridge() {
        // MCP srcdoc 沙盒内动态拼接相对资源（如轮播图/音画图）按需代理
        window.addEventListener('message', (ev) => {
            var d = ev && ev.data;
            if (!d || d.type !== 'hakimi-wp-asset-req')
                return;
            var web = wpNode('customBgWebFrame');
            if (!web || web.hidden || !web.contentWindow || ev.source !== web.contentWindow)
                return;
            var reqId = String(d.reqId || '');
            var relPath = String(d.path || '').trim();
            var itemId = this.activeWebItemId;
            var reply = (payload) => {
                try {
                    if (ev.source && typeof ev.source.postMessage === 'function') {
                        ev.source.postMessage(Object.assign({ type: 'hakimi-wp-asset-res', reqId: reqId }, payload), '*');
                    }
                }
                catch (e) {
                    wpFallback('notify:reply.postMessage');
                }
            };
            if (!reqId || !relPath || !itemId || typeof api !== 'function') {
                reply({ ok: false });
                return;
            }
            var cacheKey = itemId + '\u001f' + relPath.toLowerCase();
            if (this.assetCache.has(cacheKey)) {
                reply({ ok: true, url: this.assetCache.get(cacheKey) });
                return;
            }
            var pending = this.pendingAssets.get(cacheKey);
            if (!pending) {
                var assetUrl = '/api/ui-prefs/wallpaper/web-asset?id=' +
                    encodeURIComponent(itemId) +
                    '&path=' +
                    encodeURIComponent(relPath);
                pending = this.media
                    .fetchMcpChunkedBlobUrl(assetUrl, true, true)
                    .then((r) => {
                    var u = r && r.ok ? r.url || r.dataUrl || r.objectUrl : '';
                    if (u && this.activeWebItemId === itemId) {
                        this.assetCache.set(cacheKey, u);
                        while (this.assetCache.size > 64) {
                            var oldest = this.assetCache.keys().next().value;
                            if (oldest === undefined)
                                break;
                            this.assetCache.delete(oldest);
                        }
                    }
                    return u || '';
                })
                    .catch(() => {
                    return '';
                })
                    .finally(() => {
                    this.pendingAssets.delete(cacheKey);
                });
                this.pendingAssets.set(cacheKey, pending);
            }
            pending.then((resolvedUrl) => {
                if (this.activeWebItemId !== itemId) {
                    reply({ ok: false });
                    return;
                }
                reply(resolvedUrl ? { ok: true, url: resolvedUrl } : { ok: false });
            });
        });
    }
}
function createPrismEnvironment() {
    function isMcpRpcEnv() {
        return Boolean(window.__CAT_MCP_APP__ || (window.__CAT_SIDECAR__ && window.__CAT_SIDECAR__.mcpApp));
    }
    function isAntigravityEmbedded() {
        return Boolean(isMcpRpcEnv() || window.__CAT_SIDECAR__);
    }
    function buildDirectMediaUrl(itemId, slot, slideIndex) {
        var qs = 'id=' + encodeURIComponent(itemId) + '&slot=' + encodeURIComponent(slot || 'primary');
        if (slideIndex !== undefined && slideIndex !== null) {
            qs += '&index=' + encodeURIComponent(String(slideIndex));
        }
        var sidecarBoot = window.__CAT_SIDECAR__ || null;
        var locParams = null;
        try {
            locParams = new URLSearchParams(window.location.search || '');
        }
        catch (e) {
            wpFallback('lookup:buildDirectMediaUrl.URLSearchParams');
        }
        var consoleTok = (sidecarBoot && sidecarBoot.consoleToken && sidecarBoot.consoleToken !== 'mcp-app-managed'
            ? sidecarBoot.consoleToken
            : '') ||
            (typeof safeStorageGet === 'function'
                ? safeStorageGet('consoleToken') || safeStorageGet('qq_bridge_console_token')
                : '') ||
            ((!sidecarBoot || !sidecarBoot.embedded) && locParams ? locParams.get('token') || '' : '');
        var sidecarTok = (sidecarBoot && sidecarBoot.sidecarToken) ||
            (locParams ? locParams.get('sidecarToken') || '' : '') ||
            (sidecarBoot && sidecarBoot.embedded && locParams ? locParams.get('token') || '' : '');
        if (consoleTok) {
            qs += '&token=' + encodeURIComponent(consoleTok);
        }
        if (sidecarTok) {
            qs += '&sidecarToken=' + encodeURIComponent(sidecarTok);
        }
        return '/api/ui-prefs/wallpaper/media?' + qs;
    }
    return { isMcpRpcEnv, isAntigravityEmbedded, buildDirectMediaUrl };
}
function createWallpaperTransport({ activeObjectUrls }) {
    const { isMcpRpcEnv, isAntigravityEmbedded, buildDirectMediaUrl } = createPrismEnvironment();
    function revokeStageObjectUrls() {
        while (activeObjectUrls.length > 0) {
            var u = activeObjectUrls.pop();
            try {
                URL.revokeObjectURL(u);
            }
            catch (e) {
                wpFallback('cleanup:revokeStageObjectUrls.revokeObjectURL');
            }
        }
    }
    function base64ToUint8Array(b64) {
        var clean = String(b64 || '').replace(/\s+/g, '');
        var bin = atob(clean);
        var arr = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i += 1)
            arr[i] = bin.charCodeAt(i);
        return arr;
    }
    function blobToDataUrl(blob) {
        return new Promise((resolve, reject) => {
            if (typeof FileReader !== 'function') {
                reject(new Error('FileReader 不可用'));
                return;
            }
            var reader = new FileReader();
            reader.onload = () => {
                resolve(String(reader.result || ''));
            };
            reader.onerror = () => {
                reject(reader.error || new Error('DataURL 编码失败'));
            };
            reader.readAsDataURL(blob);
        });
    }
    async function fetchMcpChunkedBlobUrl(apiUrl, trackOnStage, preferDataUrl) {
        var meta = await api(apiUrl + (apiUrl.indexOf('?') >= 0 ? '&' : '?') + 'chunked=1');
        if (!meta || !meta.ok)
            return { ok: false, meta: meta };
        var mime = meta.mimeType || 'application/octet-stream';
        var wantDataUrl = Boolean(preferDataUrl || meta.mediaKind === 'image');
        if (typeof meta.inlineData === 'string' && meta.inlineData.length > 0) {
            var cleanInline = meta.inlineData.replace(/\s+/g, '');
            if (wantDataUrl) {
                var inlineDataUrl = 'data:' + mime + ';base64,' + cleanInline;
                return {
                    ok: true,
                    url: inlineDataUrl,
                    dataUrl: inlineDataUrl,
                    mimeType: mime,
                    mediaKind: meta.mediaKind,
                };
            }
            var inlineBlob = new Blob([base64ToUint8Array(cleanInline)], { type: mime });
            var inlineObjUrl = URL.createObjectURL(inlineBlob);
            if (trackOnStage !== false)
                activeObjectUrls.push(inlineObjUrl);
            return { ok: true, objectUrl: inlineObjUrl, mimeType: mime, mediaKind: meta.mediaKind };
        }
        var total = Number(meta.totalChunks) || 0;
        if (!meta.chunked || total <= 0)
            return { ok: false, meta: meta };
        if (wantDataUrl && total === 1) {
            var sep0 = apiUrl.indexOf('?') >= 0 ? '&' : '?';
            var cr0 = await api(apiUrl + sep0 + 'chunked=1&chunk=0');
            if (!cr0 || !cr0.ok || typeof cr0.data !== 'string') {
                throw new Error((cr0 && cr0.error) || '分块预览拉取失败');
            }
            var singleDataUrl = 'data:' + mime + ';base64,' + cr0.data.replace(/\s+/g, '');
            return {
                ok: true,
                url: singleDataUrl,
                dataUrl: singleDataUrl,
                mimeType: mime,
                mediaKind: meta.mediaKind,
            };
        }
        var parts = new Array(total);
        var nextIdx = 0;
        var failed = null;
        var workers = [];
        var concurrency = Math.min(trackOnStage === false ? 2 : 3, total);
        async function worker() {
            while (!failed) {
                var idx = nextIdx++;
                if (idx >= total)
                    break;
                var sep = apiUrl.indexOf('?') >= 0 ? '&' : '?';
                var cr = await api(apiUrl + sep + 'chunked=1&chunk=' + idx);
                if (!cr || !cr.ok || typeof cr.data !== 'string') {
                    failed = new Error((cr && cr.error) || '分块媒体拉取失败');
                    break;
                }
                parts[idx] = base64ToUint8Array(cr.data);
            }
        }
        for (var w = 0; w < concurrency; w += 1)
            workers.push(worker());
        await Promise.all(workers);
        if (failed)
            throw failed;
        var blob = new Blob(parts, { type: mime });
        if (wantDataUrl && total <= 24) {
            try {
                var multiDataUrl = await blobToDataUrl(blob);
                if (multiDataUrl) {
                    return {
                        ok: true,
                        url: multiDataUrl,
                        dataUrl: multiDataUrl,
                        mimeType: mime,
                        mediaKind: meta.mediaKind,
                    };
                }
            }
            catch (e) {
                wpFallback('fallback:fetchMcpChunkedBlobUrl.blobToDataUrl');
            }
        }
        var objUrl = URL.createObjectURL(blob);
        if (trackOnStage !== false)
            activeObjectUrls.push(objUrl);
        return { ok: true, objectUrl: objUrl, mimeType: mime, mediaKind: meta.mediaKind };
    }
    return {
        isMcpRpcEnv,
        isAntigravityEmbedded,
        buildDirectMediaUrl,
        revokeStageObjectUrls,
        base64ToUint8Array,
        fetchMcpChunkedBlobUrl,
    };
}
