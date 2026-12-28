function bindWallpaperRestore(ui) {
    window.__catRestoreStaticCustomBg = function () {
        var fetchBgFn = typeof window.__catFetchChunkedImageDataUrl === 'function'
            ? function () {
                return window.__catFetchChunkedImageDataUrl('/api/ui-prefs/bg?chunked=1');
            }
            : function () {
                return typeof api === 'function' ? api('/api/ui-prefs/bg') : Promise.resolve(null);
            };
        return fetchBgFn()
            .then(function (bgRes) {
            if (bgRes && bgRes.ok && bgRes.hasBg && bgRes.dataUrl) {
                ui.applyCustomBgUrl(bgRes.dataUrl, bgRes.fileName || ui.bgPrefs.fileName || '自定义背景');
                return true;
            }
            ui.applyCustomBgUrl(null, '');
            return false;
        })
            .catch(function () {
            ui.applyCustomBgUrl(null, '');
            return false;
        });
    };
}
function wallpaperCache(ui) {
    const { persistBgData, clearPersistedBgData, loadPersistedBgData, estimateDataUrlBytes, storedBgToDataUrl, normalizeImageFile, } = createBiliBackground({
        BG_DB_NAME: ui.BG_DB_NAME,
        BG_STORE_NAME: ui.BG_STORE_NAME,
        BG_FALLBACK_KEY: ui.BG_FALLBACK_KEY,
        BG_RECORD_KEY: ui.BG_RECORD_KEY,
        SAFE_LOCALSTORAGE_BG_MAX_CHARS: ui.SAFE_LOCALSTORAGE_BG_MAX_CHARS,
        MAX_CUSTOM_BG_BYTES: ui.MAX_CUSTOM_BG_BYTES,
        ALLOWED_BG_MIMES: ui.ALLOWED_BG_MIMES,
        dataUrlToBlobSafe: ui.dataUrlToBlobSafe,
        inferImageMimeFromFile: ui.inferImageMimeFromFile,
    });
    return Object.assign(ui, { normalizeImageFile, persistBgData, clearPersistedBgData, loadPersistedBgData, storedBgToDataUrl,
        estimateDataUrlBytes });
}
function wallpaperUpload(ui) {
    function handleBgFile(file) {
        ui.normalizeImageFile(file)
            .then(function (res) {
            var myBgGen = ++ui.uiBgEditGen;
            ui.uiPrefsEditGen += 1;
            var nextName = String(file.name || '自定义背景').slice(0, 120);
            ui.bgPrefs.fileName = nextName;
            ui.saveBgPrefs();
            ui.applyCustomBgUrl(res.source, ui.bgPrefs.fileName, res.dataUrl);
            var localSave = ui.persistBgData(res.stored, res.dataUrl);
            var remoteSave = typeof api === 'function'
                ? api('/api/ui-prefs/bg', 'POST', {
                    dataUrl: res.dataUrl,
                    fileName: nextName,
                    prefs: ui.collectUiPrefsPayload(),
                }).catch(function (err) {
                    return { ok: false, error: err && err.message ? err.message : '背景同步失败' };
                })
                : Promise.resolve({ ok: true });
            return Promise.all([localSave, remoteSave]).then(function (results) {
                if (myBgGen !== ui.uiBgEditGen)
                    return;
                var remoteRes = results[1];
                if (remoteRes && remoteRes.ok === false) {
                    ui.bgPrefs.fileName = '';
                    ui.saveBgPrefs();
                    ui.applyCustomBgUrl(null, '');
                    ui.clearPersistedBgData();
                    if (typeof showConsoleToast === 'function') {
                        showConsoleToast('❌ ' + (remoteRes.error || '背景图片校验未通过'));
                    }
                    return;
                }
                if (window.__catWallpaperStage &&
                    typeof window.__catWallpaperStage.onStaticUploadApplied === 'function') {
                    window.__catWallpaperStage.onStaticUploadApplied();
                }
                if (typeof showConsoleToast === 'function') {
                    var tip = ui.getCurrentStyleMode() === 'frosted'
                        ? '背景图片已更新，已与清透磨砂融合'
                        : '背景图片已应用 · 可在面板内切换「清透磨砂」获得通透质感';
                    showConsoleToast(tip);
                }
            });
        })
            .catch(function (err) {
            if (typeof showConsoleToast === 'function') {
                showConsoleToast(err && err.message ? err.message : '背景图片上传失败');
            }
        });
    }
    return Object.assign(ui, { handleBgFile });
}
function hydrateAppearance(ui) {
    const { bgPrefs } = ui;
    function applyHydratedSidebarFromBackend(remoteSidebar) {
        if (!remoteSidebar || typeof remoteSidebar !== 'object' || Array.isArray(remoteSidebar))
            return;
        window.__hydratedUiSidebar = remoteSidebar;
        if (window.__catSidebarPrefs && typeof window.__catSidebarPrefs.applyFromRemote === 'function') {
            window.__catSidebarPrefs.applyFromRemote(remoteSidebar);
        }
    }
    function applyHydratedPrefsFromBackend(remotePrefs, remoteOptics) {
        if (remoteOptics && typeof remoteOptics === 'object') {
            window.__hydratedUiOptics = remoteOptics;
            if (window.__lgOptics && typeof window.__lgOptics.applyFromRemote === 'function') {
                window.__lgOptics.applyFromRemote(remoteOptics);
            }
        }
        if (!remotePrefs || typeof remotePrefs !== 'object')
            return;
        if (Number.isFinite(Number(remotePrefs.blur)))
            bgPrefs.blur = Math.max(0, Math.min(24, Math.round(Number(remotePrefs.blur))));
        if (Number.isFinite(Number(remotePrefs.scrim)))
            bgPrefs.scrim = Math.max(0, Math.min(85, Math.round(Number(remotePrefs.scrim))));
        if (Number.isFinite(Number(remotePrefs.cardOpacity)))
            bgPrefs.cardOpacity = Math.max(36, Math.min(90, Math.round(Number(remotePrefs.cardOpacity))));
        if (Number.isFinite(Number(remotePrefs.frostedBlur)))
            bgPrefs.frostedBlur = Math.max(0, Math.min(40, Math.round(Number(remotePrefs.frostedBlur))));
        if (Number.isFinite(Number(remotePrefs.simpleCardOpacity)))
            bgPrefs.simpleCardOpacity = Math.max(20, Math.min(100, Math.round(Number(remotePrefs.simpleCardOpacity))));
        if (remotePrefs.fit === 'contain' || remotePrefs.fit === 'cover')
            bgPrefs.fit = remotePrefs.fit;
        if (typeof remotePrefs.fileName === 'string')
            bgPrefs.fileName = remotePrefs.fileName.slice(0, 120);
        ui.saveBgPrefs();
        ui.applyBgPrefsToDom();
        var nextStyle = remotePrefs.styleMode === 'frosted' || remotePrefs.styleMode === 'simple' ? remotePrefs.styleMode : 'liquid';
        var nextTheme = remotePrefs.theme === 'light' ? 'light' : 'dark';
        ui.applyThemeState(nextStyle, nextTheme, true, { skipRemoteSync: true });
    }
    return Object.assign(ui, { applyHydratedPrefsFromBackend, applyHydratedSidebarFromBackend });
}
function createBiliBackground(settings) {
    const { openBgDb, readLocalFallbackBg, persistBgData } = createWallpaperDatabase(settings);
    const { BG_FALLBACK_KEY, BG_STORE_NAME, BG_RECORD_KEY } = settings;
    function clearPersistedBgData() {
        try {
            localStorage.removeItem(BG_FALLBACK_KEY);
        }
        catch (e) {
            globalThis.noteFallback?.('bilibili:cleanup:clearPersistedBgData.removeItem');
        }
        return openBgDb()
            .then(function (db) {
            return new Promise(function (resolve) {
                try {
                    var tx = db.transaction(BG_STORE_NAME, 'readwrite');
                    tx.objectStore(BG_STORE_NAME).delete(BG_RECORD_KEY);
                    tx.oncomplete = function () {
                        try {
                            db.close();
                        }
                        catch (e) {
                            globalThis.noteFallback?.('bilibili:cleanup:clearPersistedBgData.close');
                        }
                        resolve();
                    };
                    tx.onerror = function () {
                        try {
                            db.close();
                        }
                        catch (e) {
                            globalThis.noteFallback?.('bilibili:cleanup:clearPersistedBgData.close');
                        }
                        resolve();
                    };
                    tx.onabort = function () {
                        try {
                            db.close();
                        }
                        catch (e) {
                            globalThis.noteFallback?.('bilibili:cleanup:clearPersistedBgData.close');
                        }
                        resolve();
                    };
                }
                catch (txErr) {
                    try {
                        db.close();
                    }
                    catch (e) {
                        globalThis.noteFallback?.('bilibili:cleanup:clearPersistedBgData.close');
                    }
                    resolve();
                }
            });
        })
            .catch(() => globalThis.noteFallback?.('v5-wallpaper-storage:cleanup:removeBackground'));
    }
    function loadPersistedBgData() {
        return openBgDb()
            .then(function (db) {
            return new Promise(function (resolve) {
                try {
                    var tx = db.transaction(BG_STORE_NAME, 'readonly');
                    var req = tx.objectStore(BG_STORE_NAME).get(BG_RECORD_KEY);
                    req.onsuccess = function () {
                        try {
                            db.close();
                        }
                        catch (e) {
                            globalThis.noteFallback?.('bilibili:cleanup:loadPersistedBgData.close');
                        }
                        resolve(req.result || readLocalFallbackBg());
                    };
                    req.onerror = function () {
                        try {
                            db.close();
                        }
                        catch (e) {
                            globalThis.noteFallback?.('bilibili:cleanup:loadPersistedBgData.close');
                        }
                        resolve(readLocalFallbackBg());
                    };
                    tx.onabort = function () {
                        try {
                            db.close();
                        }
                        catch (e) {
                            globalThis.noteFallback?.('bilibili:cleanup:loadPersistedBgData.close');
                        }
                        resolve(readLocalFallbackBg());
                    };
                }
                catch (txErr) {
                    try {
                        db.close();
                    }
                    catch (e) {
                        globalThis.noteFallback?.('bilibili:cleanup:loadPersistedBgData.close');
                    }
                    resolve(readLocalFallbackBg());
                }
            });
        })
            .catch(function () {
            return readLocalFallbackBg();
        });
    }
    return { persistBgData, clearPersistedBgData, loadPersistedBgData, ...createWallpaperConverter(settings) };
}
function createWallpaperConverter(settings) {
    const { inferImageMimeFromFile, ALLOWED_BG_MIMES, MAX_CUSTOM_BG_BYTES, dataUrlToBlobSafe } = settings;
    function estimateDataUrlBytes(dataUrl) {
        if (typeof dataUrl !== 'string')
            return 0;
        var commaIdx = dataUrl.indexOf(',');
        if (commaIdx < 0)
            return 0;
        var b64 = dataUrl.slice(commaIdx + 1).replace(/\s+/g, '');
        if (!b64)
            return 0;
        var pad = b64.slice(-2) === '==' ? 2 : b64.slice(-1) === '=' ? 1 : 0;
        return Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
    }
    function storedBgToDataUrl(stored) {
        if (!stored)
            return Promise.resolve('');
        if (typeof stored === 'string')
            return Promise.resolve(stored);
        if (typeof Blob !== 'undefined' && stored instanceof Blob) {
            return new Promise(function (resolve) {
                try {
                    var r = new FileReader();
                    r.onload = function () {
                        resolve(typeof r.result === 'string' ? r.result : '');
                    };
                    r.onerror = function () {
                        resolve('');
                    };
                    r.readAsDataURL(stored);
                }
                catch (e) {
                    resolve('');
                }
            });
        }
        return Promise.resolve('');
    }
    function normalizeImageFile(file) {
        return new Promise(function (resolve, reject) {
            var mime = inferImageMimeFromFile(file);
            if (!file || ALLOWED_BG_MIMES.indexOf(mime) === -1) {
                return reject(new Error('仅支持 PNG / JPG / WebP / GIF 格式的背景图片'));
            }
            if (mime === 'image/gif' && file.size > MAX_CUSTOM_BG_BYTES) {
                return reject(new Error('GIF 动态背景图片不能超过 8MB，请压缩后再上传'));
            }
            if (file.size > 20 * 1024 * 1024) {
                return reject(new Error('图片体积超过 20MB，请压缩后再上传'));
            }
            var rawBlob = typeof Blob !== 'undefined' && file instanceof Blob ? file : null;
            var reader = new FileReader();
            reader.onerror = function () {
                reject(new Error('读取图片文件失败'));
            };
            reader.onload = function () {
                var dataUrl = String(reader.result || '');
                var rawBytes = estimateDataUrlBytes(dataUrl);
                if (mime === 'image/gif') {
                    if (rawBytes > MAX_CUSTOM_BG_BYTES) {
                        return reject(new Error('GIF 动态背景图片不能超过 8MB，请压缩后再上传'));
                    }
                    return resolve({ stored: rawBlob || dataUrl, dataUrl: dataUrl, source: rawBlob || dataUrl });
                }
                if (file.size <= 1.8 * 1024 * 1024 && rawBytes <= MAX_CUSTOM_BG_BYTES) {
                    return resolve({ stored: rawBlob || dataUrl, dataUrl: dataUrl, source: rawBlob || dataUrl });
                }
                var img = new Image();
                img.onload = function () {
                    var maxEdge = 2560;
                    var w = img.naturalWidth || img.width;
                    var h = img.naturalHeight || img.height;
                    if (!w || !h || (w <= maxEdge && h <= maxEdge && rawBytes <= MAX_CUSTOM_BG_BYTES)) {
                        return resolve({ stored: rawBlob || dataUrl, dataUrl: dataUrl, source: rawBlob || dataUrl });
                    }
                    var scale = Math.min(1, maxEdge / Math.max(w, h));
                    var tw = Math.max(1, Math.round(w * scale));
                    var th = Math.max(1, Math.round(h * scale));
                    try {
                        var canvas = document.createElement('canvas');
                        canvas.width = tw;
                        canvas.height = th;
                        var ctx = canvas.getContext('2d');
                        ctx.drawImage(img, 0, 0, tw, th);
                        var finalizeCompressed = function (compressedDataUrl, compressedBlob) {
                            var outBlob = compressedBlob || dataUrlToBlobSafe(compressedDataUrl);
                            resolve({
                                stored: outBlob || compressedDataUrl,
                                dataUrl: compressedDataUrl,
                                source: outBlob || compressedDataUrl,
                            });
                        };
                        var compressed = canvas.toDataURL('image/webp', 0.9);
                        var targetMime = 'image/webp';
                        var targetQuality = 0.9;
                        if (!compressed || compressed.indexOf('data:image/') !== 0) {
                            compressed = canvas.toDataURL('image/jpeg', 0.9);
                            targetMime = 'image/jpeg';
                        }
                        if (estimateDataUrlBytes(compressed) > MAX_CUSTOM_BG_BYTES) {
                            compressed = canvas.toDataURL('image/jpeg', 0.78);
                            targetMime = 'image/jpeg';
                            targetQuality = 0.78;
                        }
                        if (estimateDataUrlBytes(compressed) > MAX_CUSTOM_BG_BYTES) {
                            return reject(new Error('自定义背景图片压缩后仍超过 8MB，请更换或裁剪后再上传'));
                        }
                        if (typeof canvas.toBlob === 'function') {
                            canvas.toBlob(function (b) {
                                finalizeCompressed(compressed, b && b.size <= MAX_CUSTOM_BG_BYTES ? b : null);
                            }, targetMime, targetQuality);
                            return;
                        }
                        finalizeCompressed(compressed, null);
                    }
                    catch (err) {
                        if (rawBytes > MAX_CUSTOM_BG_BYTES) {
                            return reject(new Error('自定义背景图片不能超过 8MB，请压缩后再上传'));
                        }
                        resolve({ stored: rawBlob || dataUrl, dataUrl: dataUrl, source: rawBlob || dataUrl });
                    }
                };
                img.onerror = function () {
                    if (rawBytes > MAX_CUSTOM_BG_BYTES) {
                        return reject(new Error('自定义背景图片不能超过 8MB，请压缩后再上传'));
                    }
                    resolve({ stored: rawBlob || dataUrl, dataUrl: dataUrl, source: rawBlob || dataUrl });
                };
                img.src = dataUrl;
            };
            reader.readAsDataURL(file);
        });
    }
    return { estimateDataUrlBytes, storedBgToDataUrl, normalizeImageFile };
}
function createAppearanceReaders() {
    function hasLegacyLocalSidebarCache() {
        try {
            return Boolean(localStorage.getItem('agy-hakimipara-sidebar-mode') !== null ||
                localStorage.getItem('agy-hakimipara-sidebar-order') !== null ||
                localStorage.getItem('agy-hakimipara-sidebar-expanded') !== null ||
                localStorage.getItem('agy-hakimipara-sidebar-drawer-module') !== null ||
                localStorage.getItem('agy-hakimipara-hidden-plugins') !== null ||
                localStorage.getItem('agy-hakimipara-hidden-plugins-collapsed') !== null);
        }
        catch (e) {
            return false;
        }
    }
    function collectUiOpticsPayload() {
        if (window.__lgOptics && typeof window.__lgOptics.get === 'function') {
            return window.__lgOptics.get();
        }
        try {
            var saved = JSON.parse(localStorage.getItem('agy-hakimi-optics') || 'null');
            if (saved && typeof saved === 'object')
                return saved;
        }
        catch (e) {
            globalThis.noteFallback?.('bilibili:lookup:collectUiOpticsPayload.parse');
        }
        return undefined;
    }
    function collectUiSidebarPayload() {
        if (window.__catSidebarPrefs && typeof window.__catSidebarPrefs.get === 'function') {
            return window.__catSidebarPrefs.get();
        }
        try {
            var mode = localStorage.getItem('agy-hakimipara-sidebar-mode');
            var drawerMod = localStorage.getItem('agy-hakimipara-sidebar-drawer-module');
            var collapsedRaw = localStorage.getItem('agy-hakimipara-hidden-plugins-collapsed');
            var orderObj = JSON.parse(localStorage.getItem('agy-hakimipara-sidebar-order') || 'null');
            var expandedObj = JSON.parse(localStorage.getItem('agy-hakimipara-sidebar-expanded') || 'null');
            var hiddenArr = JSON.parse(localStorage.getItem('agy-hakimipara-hidden-plugins') || 'null');
            return {
                mode: mode === 'drawer' ? 'drawer' : 'list',
                activeDrawerModule: drawerMod || 'daily',
                hiddenPluginsCollapsed: collapsedRaw !== '0',
                orderByModule: orderObj && typeof orderObj === 'object' && !Array.isArray(orderObj) ? orderObj : {},
                expandedByModule: expandedObj && typeof expandedObj === 'object' && !Array.isArray(expandedObj) ? expandedObj : {},
                hiddenPlugins: Array.isArray(hiddenArr) ? hiddenArr : [],
            };
        }
        catch (e) {
            globalThis.noteFallback?.('bilibili:lookup:collectUiSidebarPayload.getItem');
        }
        return undefined;
    }
    return { hasLegacyLocalSidebarCache, collectUiOpticsPayload, collectUiSidebarPayload };
}
