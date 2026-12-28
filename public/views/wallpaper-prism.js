// Static wallpaper controls also run on pages without the gallery script.
const WP_ACTIVE_CACHE_KEY = 'agy-hakimipara-wp-active';
const WallpaperController =
  typeof PrismGallery === 'undefined'
    ? undefined
    : class PrismController extends PrismGallery {
        async fetchWebBundleForEnv(itemId, myGen) {
          var baseApi = '/api/ui-prefs/wallpaper/web-bundle?id=' + encodeURIComponent(itemId);
          if (!this.media.isMcpRpcEnv()) {
            return await api(baseApi);
          }
          var meta = await api(baseApi + '&chunked=1');
          if (myGen !== this.generation) return { ok: false, aborted: true };
          if (!meta || !meta.ok) return meta || { ok: false, error: 'Web 壁纸元数据读取失败' };
          if (typeof meta.html === 'string') return meta;
          var total = Math.max(1, Number(meta.totalChunks) || 1);
          var parts = new Array(total);
          var totalByteLen = 0;
          for (var idx = 0; idx < total; idx += 1) {
            if (myGen !== this.generation) return { ok: false, aborted: true };
            var cr = await api(baseApi + '&chunked=1&chunk=' + idx);
            if (myGen !== this.generation) return { ok: false, aborted: true };
            if (!cr || !cr.ok || typeof cr.data !== 'string') {
              return cr || { ok: false, error: 'Web 壁纸分块拉取失败' };
            }
            var bytes = this.media.base64ToUint8Array(cr.data);
            parts[idx] = bytes;
            totalByteLen += bytes.length;
          }
          var merged = new Uint8Array(totalByteLen);
          var offset = 0;
          for (var j = 0; j < parts.length; j += 1) {
            merged.set(parts[j], offset);
            offset += parts[j].length;
          }
          var html = '';
          if (typeof TextDecoder === 'function') {
            html = new TextDecoder('utf-8').decode(merged);
          } else {
            var blob = new Blob([merged], { type: 'text/html;charset=utf-8' });
            html = await blob.text();
          }
          return { ok: true, id: meta.id || itemId, title: meta.title || '', html: html };
        }
        async applyDegradedPreviewFallback(activeItem, els, myGen, msg) {
          const { quickMuteBtn, root } = this;
          if (activeItem && activeItem.hasPreview) {
            var fallbackImg = await this.resolveMedia(activeItem.id, 'preview');
            if (myGen !== this.generation) {
              this.controls.revokeOrphanObjectUrl(fallbackImg);
              return;
            }
            if (fallbackImg && fallbackImg.ok) {
              this.degradedVideoPreview = true;
              if (quickMuteBtn) quickMuteBtn.hidden = true;
              els.img.src = fallbackImg.url || fallbackImg.objectUrl;
              els.img.hidden = false;
              els.video.hidden = true;
              els.web.hidden = true;
              root.dataset.hasCustomBg = '1';
            }
          }
          if (msg && typeof showConsoleToast === 'function') {
            showConsoleToast('ℹ️ ' + msg);
          }
        }
        async renderStageFromStatus(statusObj) {
          const { root } = this;
          if (!statusObj || !statusObj.ok) return;
          this.status = statusObj;
          var wp = statusObj.wallpaper || {};
          var prism = statusObj.prism || {};
          const activeItem = statusObj.activeItem;
          var mediaKind = statusObj.resolvedMediaKind || 'none';
          this.syncControlsUi(statusObj);
          var isDynamicMode = wp.mode === 'item' || wp.mode === 'prism_sync';
          try {
            if (isDynamicMode) localStorage.setItem(WP_ACTIVE_CACHE_KEY, '1');
            else localStorage.removeItem(WP_ACTIVE_CACHE_KEY);
          } catch (e) {
            wpFallback('cleanup:renderStageFromStatus.removeItem');
          }
          if (!isDynamicMode) {
            this.teardownDynamicMediaOnly();
            return;
          }
          // Antigravity 内嵌环境且开启 Prism 宿主透出时：直接透明化根画布，零重复解码透出宿主动态壁纸
          if (wp.mode === 'prism_sync' && wp.prismHostPassThrough !== false && this.media.isAntigravityEmbedded() && prism.installed && prism.skinEnabled) {
            var passSig = 'passthrough:' + (prism.activeWallpaperId || '');
            if (this.lastRenderedSig !== passSig) {
              this.teardownDynamicMediaOnly();
              this.lastRenderedSig = passSig;
            }
            root.dataset.prismPassthrough = '1';
            delete root.dataset.hasCustomBg;
            var bgResetBtn = wpNode('customBgResetBtn');
            if (bgResetBtn) bgResetBtn.disabled = false;
            return;
          }
          delete root.dataset.prismPassthrough;
          if (!activeItem) {
            this.teardownDynamicMediaOnly();
            return;
          }
          var nextSig = [wp.mode, activeItem.id, mediaKind].join('|');
          if (nextSig === this.lastRenderedSig) {
            if (mediaKind === 'web') {
              if (wp.interactiveWeb === true) root.dataset.wpWebInteractive = '1';
              else delete root.dataset.wpWebInteractive;
              this.controls.applyLiveWebControls(wp);
            } else if (mediaKind === 'video') {
              this.controls.applyLiveVideoControls(wp);
            } else if (mediaKind === 'slideshow' && this.activeSlideshowRunner) {
              this.activeSlideshowRunner.reschedule(wp);
            }
            return;
          }
          var myGen = ++this.generation;
          this.teardownDynamicMediaOnly();
          this.lastRenderedSig = nextSig;
          const els = this.ensureStageElements();
          if (!els) return;
          this.controls.updatePopoverPreviewForWallpaper(activeItem, wp);
          const frame = { activeItem, els, myGen, wp };
          if (mediaKind === 'web') return this.renderWeb(frame);
          if (mediaKind === 'video') return this.renderVideo(frame);
          if (mediaKind === 'slideshow') return this.renderSlideshow(frame);
          return this.renderImage(frame);
        }
        async renderWeb({ activeItem, els, myGen, wp }) {
          const { root } = this;
          // 浏览器与 Sidecar 优先走能力隔离静态站点（完整保留所有相对/动态 JS 资源与 Range 流），MCP 内嵌环境回退分块 srcdoc + 按需资源代理
          if (!this.media.isMcpRpcEnv()) {
            try {
              var entryRes = await api('/api/ui-prefs/wallpaper/web-entry?id=' + encodeURIComponent(activeItem.id));
              if (myGen !== this.generation) return;
              if (entryRes && entryRes.ok && entryRes.entryUrl) {
                this.activeWebItemId = activeItem.id;
                els.img.removeAttribute('src');
                els.img.hidden = true;
                els.video.hidden = true;
                delete root.dataset.lgWebglWp;
                els.web.onload = () => {
                  if (myGen !== this.generation) return;
                  this.controls.applyLiveWebControls(this.status?.wallpaper || wp);
                };
                els.web.removeAttribute('srcdoc');
                els.web.src = entryRes.entryUrl;
                els.web.hidden = false;
                if (wp.interactiveWeb === true) root.dataset.wpWebInteractive = '1';
                else delete root.dataset.wpWebInteractive;
                root.dataset.hasCustomBg = '1';
                if (typeof window.__lgSyncWallpaperSurface === 'function') window.__lgSyncWallpaperSurface();
                return;
              }
            } catch (e) {
              wpFallback('cleanup:renderStageFromStatus.removeAttribute');
            }
            if (myGen !== this.generation) return;
          }
          var bundleRes = await this.fetchWebBundleForEnv(activeItem.id, myGen);
          if (myGen !== this.generation || (bundleRes && bundleRes.aborted)) return;
          if (!bundleRes || !bundleRes.ok || !bundleRes.html) {
            if (bundleRes && bundleRes.tooLargeForMcp) {
              await this.applyDegradedPreviewFallback(activeItem, els, myGen, bundleRes.error);
              return;
            }
            if (typeof showConsoleToast === 'function') {
              showConsoleToast('❌ ' + ((bundleRes && bundleRes.error) || 'Web 壁纸加载失败'));
            }
            return;
          }
          this.activeWebItemId = activeItem.id;
          els.img.removeAttribute('src');
          els.img.hidden = true;
          els.video.hidden = true;
          delete root.dataset.lgWebglWp;
          els.web.onload = () => {
            if (myGen !== this.generation) return;
            this.controls.applyLiveWebControls(this.status?.wallpaper || wp);
          };
          els.web.removeAttribute('src');
          els.web.srcdoc = bundleRes.html;
          els.web.hidden = false;
          if (wp.interactiveWeb === true) root.dataset.wpWebInteractive = '1';
          else delete root.dataset.wpWebInteractive;
          root.dataset.hasCustomBg = '1';
          if (typeof window.__lgSyncWallpaperSurface === 'function') window.__lgSyncWallpaperSurface();
          return;
        }
        async renderVideo({ activeItem, els, myGen, wp }) {
          const { root } = this;
          var vidRes = await this.resolveMedia(activeItem.id, 'primary');
          if (myGen !== this.generation) {
            this.controls.revokeOrphanObjectUrl(vidRes);
            return;
          }
          if (!vidRes || !vidRes.ok) {
            if (vidRes && vidRes.meta && vidRes.meta.tooLargeForMcp && activeItem.hasPreview) {
              await this.applyDegradedPreviewFallback(activeItem, els, myGen, vidRes.meta.error);
              return;
            }
            return;
          }
          els.img.removeAttribute('src');
          els.img.hidden = true;
          els.web.hidden = true;
          delete root.dataset.lgWebglWp;
          els.video.src = vidRes.url || vidRes.objectUrl;
          els.video.hidden = false;
          root.dataset.hasCustomBg = '1';
          if (typeof window.__lgSyncWallpaperSurface === 'function') window.__lgSyncWallpaperSurface();
          this.controls.applyLiveVideoControls(wp);
          return;
        }
        async renderSlideshow({ activeItem, els, myGen, wp }) {
          const { root } = this;
          var totalSlides = Math.max(1, Number(activeItem.slideCount) || 1);
          this.currentSlideIdx = 0;
          const showSlide = async (idx) => {
            if (!activeItem || !els) return;
            try {
              var slRes = await this.resolveMedia(activeItem.id, 'slide', idx);
              if (myGen !== this.generation || !slRes || !slRes.ok) {
                this.controls.revokeOrphanObjectUrl(slRes);
                return;
              }
              var prevSlideObj = this.currentSlideObjectUrl;
              this.currentSlideObjectUrl = slRes.objectUrl && slRes.objectUrl.indexOf('blob:') === 0 ? slRes.objectUrl : '';
              els.video.hidden = true;
              els.web.hidden = true;
              els.img.hidden = false;
              els.img.src = slRes.url || slRes.objectUrl;
              root.dataset.hasCustomBg = '1';
              if (prevSlideObj && prevSlideObj !== this.currentSlideObjectUrl) {
                this.controls.revokeOrphanObjectUrl({ objectUrl: prevSlideObj });
              }
            } catch (e) {
              wpFallback('cleanup:showSlide.revokeOrphanObjectUrl');
            }
          };
          const armSlideshowInterval = (curWp) => {
            if (!activeItem) return;
            this.stopSlideshowTimer();
            if (totalSlides <= 1) return;
            var intervalSec = Math.max(5, Number(curWp && curWp.slideIntervalSec) || Number(activeItem.slideIntervalSec) || 30);
            this.slideshowTimer = setInterval(() => {
              var latestWp = this.status?.wallpaper || curWp || {};
              if (document.hidden && latestWp.pauseOnHidden !== false) return;
              this.currentSlideIdx = (this.currentSlideIdx + 1) % totalSlides;
              void showSlide(this.currentSlideIdx);
            }, intervalSec * 1000);
          };
          this.activeSlideshowRunner = { reschedule: armSlideshowInterval };
          await showSlide(0);
          if (myGen !== this.generation || totalSlides <= 1) return;
          armSlideshowInterval(wp);
          return;
        }
        async renderImage({ activeItem, els, myGen }) {
          const { root } = this;
          // image 或静态纹理型 scene
          var imgRes = await this.resolveMedia(activeItem.id, 'primary');
          if (myGen !== this.generation) {
            this.controls.revokeOrphanObjectUrl(imgRes);
            return;
          }
          if (!imgRes || !imgRes.ok) {
            if (imgRes && imgRes.meta && imgRes.meta.tooLargeForMcp && activeItem.hasPreview) {
              await this.applyDegradedPreviewFallback(activeItem, els, myGen, imgRes.meta.error);
            }
            return;
          }
          els.video.hidden = true;
          els.web.hidden = true;
          els.img.hidden = false;
          els.img.src = imgRes.url || imgRes.objectUrl;
          root.dataset.hasCustomBg = '1';
        }
        getSelectedGalleryId() {
          var wp = this.status?.wallpaper || {};
          return wp.mode === 'item' ? wp.itemId || '' : wp.mode === 'prism_sync' && this.status?.activeItem ? this.status.activeItem.id || '' : '';
        }
        computeGalleryItemsSig(items) {
          if (!Array.isArray(items) || !items.length) return '';
          return items
            .map((it) => {
              return [it.id || '', it.title || '', it.kind || '', it.source || '', it.fileSize || 0, it.slideCount || 0, it.hasPreview ? 1 : 0].join('\u001f');
            })
            .join('\n');
        }
        syncGallerySelectionUi = function syncGallerySelectionUi() {
          const { galleryGrid } = this;
          if (!galleryGrid) return;
          var selectedId = this.getSelectedGalleryId();
          var prismActiveId = this.status?.prism?.activeWallpaperId || '';
          var itemById = new Map();
          for (var i = 0; i < this.libraryItems.length; i += 1) {
            itemById.set(this.libraryItems[i].id, this.libraryItems[i]);
          }
          var cards = galleryGrid.querySelectorAll('.wp-card[data-wp-id]');
          for (var c = 0; c < cards.length; c += 1) {
            var card = cards[c];
            var cid = card.dataset.wpId || '';
            card.classList.toggle('is-selected', Boolean(selectedId && cid === selectedId));
            var badges = card.querySelector('.wp-card-badges');
            if (badges) {
              var it = itemById.get(cid);
              var isPrismNow = Boolean((prismActiveId && cid === prismActiveId) || (!prismActiveId && it && it.isPrismActive));
              var pBadge = badges.querySelector('.wp-card-badge.is-prism');
              if (isPrismNow && !pBadge) {
                pBadge = document.createElement('span');
                pBadge.className = 'wp-card-badge is-prism';
                pBadge.textContent = 'Prism 当前';
                badges.appendChild(pBadge);
              } else if (!isPrismNow && pBadge) {
                pBadge.remove();
              }
            }
          }
        }.bind(this);
        renderGalleryGrid(forceRebuild) {
          const { galleryGrid, galleryEmpty } = this;
          if (!galleryGrid) return;
          var nextSig = this.computeGalleryItemsSig(this.libraryItems);
          if (!forceRebuild && nextSig === this.lastRenderedGallerySig && galleryGrid.children.length === this.libraryItems.length) {
            if (galleryEmpty) galleryEmpty.hidden = this.libraryItems.length > 0;
            this.syncGallerySelectionUi();
            return;
          }
          var gridWrap = galleryGrid.parentElement;
          var prevScrollTop = gridWrap ? gridWrap.scrollTop : 0;
          this.lastRenderedGallerySig = nextSig;
          this.thumbQueue.length = 0;
          galleryGrid.innerHTML = '';
          var selectedId = this.getSelectedGalleryId();
          if (!this.libraryItems.length) {
            if (galleryEmpty) galleryEmpty.hidden = false;
            return;
          }
          if (galleryEmpty) galleryEmpty.hidden = true;
          this.libraryItems.forEach((item) => {
            var card = document.createElement('button');
            card.type = 'button';
            card.dataset.wpId = item.id;
            card.className = 'wp-card' + (item.id === selectedId ? ' is-selected' : '');
            card.addEventListener('click', () => {
              void this.dialog.applyWallpaperPatch({ mode: 'item', itemId: item.id }, '已应用壁纸：' + item.title);
            });
            var thumb = document.createElement('div');
            thumb.className = 'wp-card-thumb';
            var pendingImg = null;
            if (item.hasPreview) {
              var img = document.createElement('img');
              img.alt = '';
              img.decoding = 'async';
              img.onerror = () => {
                var hostThumb = img.parentNode;
                img.remove();
                this.showThumbFallback(hostThumb, this.kindDisplayLabel(item.kind));
              };
              pendingImg = img;
              thumb.appendChild(img);
            } else {
              this.showThumbFallback(thumb, this.kindDisplayLabel(item.kind));
            }
            var badges = document.createElement('div');
            badges.className = 'wp-card-badges';
            var kindBadge = document.createElement('span');
            kindBadge.className = 'wp-card-badge';
            kindBadge.textContent = this.kindDisplayLabel(item.kind) + (item.slideCount > 1 ? ' · ' + item.slideCount + 'P' : '');
            badges.appendChild(kindBadge);
            if (item.isPrismActive) {
              var pBadge = document.createElement('span');
              pBadge.className = 'wp-card-badge is-prism';
              pBadge.textContent = 'Prism 当前';
              badges.appendChild(pBadge);
            }
            thumb.appendChild(badges);
            var info = document.createElement('div');
            info.className = 'wp-card-info';
            var titleEl = document.createElement('div');
            titleEl.className = 'wp-card-title';
            titleEl.textContent = item.title;
            var subEl = document.createElement('div');
            subEl.className = 'wp-card-sub';
            var srcMap = {
              workshop: '创意工坊',
              prism: 'Prism 库',
              local: '本地目录',
              defaultprojects: '官方内置',
              myprojects: '自建工程',
            };
            var sizeTxt = this.formatBytesShort(item.fileSize);
            subEl.textContent = (srcMap[item.source] || item.source) + (sizeTxt ? ' · ' + sizeTxt : '');
            info.appendChild(titleEl);
            info.appendChild(subEl);
            card.appendChild(thumb);
            card.appendChild(info);
            galleryGrid.appendChild(card);
            if (pendingImg) {
              this.attachThumbPreview(pendingImg, item);
            }
          });
          if (gridWrap && prevScrollTop > 0) {
            gridWrap.scrollTop = prevScrollTop;
          }
          this.pumpMcpThumbQueue();
        }
        bindPrism() {
          const { openGalleryBtn, modalCloseBtn, modal, prismSyncBtn, root, modalPrismSyncBtn, passThroughChk, quickMuteBtn, clearActiveBtn } = this;
          // 事件绑定
          if (openGalleryBtn) openGalleryBtn.addEventListener('click', this.dialog.openModal);
          if (modalCloseBtn) modalCloseBtn.addEventListener('click', this.dialog.closeModal);
          if (modal) {
            modal.addEventListener('click', (ev) => {
              if (ev.target === modal) this.dialog.closeModal();
            });
          }
          document.addEventListener('keydown', (ev) => {
            if (ev.key === 'Escape' && modal && !modal.hidden) this.dialog.closeModal();
          });
          if (prismSyncBtn) {
            prismSyncBtn.addEventListener('click', () => {
              var curMode = this.status?.wallpaper?.mode;
              var nextMode = curMode === 'prism_sync' ? 'none' : 'prism_sync';
              if (nextMode === 'none') {
                this.generation += 1;
                this.teardownDynamicMediaOnly({ clearImg: true });
                delete root.dataset.hasCustomBg;
              }
              void this.dialog
                .applyWallpaperPatch({ mode: nextMode }, nextMode === 'prism_sync' ? '✨ 已开启跟随 agy-wallpaper-prism 当前壁纸' : '已取消跟随 Prism 壁纸')
                .then(() => {
                  if (nextMode === 'none' && typeof window.__catRestoreStaticCustomBg === 'function') {
                    void window.__catRestoreStaticCustomBg();
                  }
                });
            });
          }
          if (modalPrismSyncBtn) {
            modalPrismSyncBtn.addEventListener('click', () => {
              void this.dialog.applyWallpaperPatch({ mode: 'prism_sync' }, '✨ 已开启跟随 agy-wallpaper-prism 当前壁纸');
            });
          }
          if (passThroughChk) {
            passThroughChk.addEventListener('change', () => {
              void this.dialog.applyWallpaperPatch({ prismHostPassThrough: passThroughChk.checked });
            });
          }
          if (quickMuteBtn) {
            quickMuteBtn.addEventListener('click', () => {
              var curMuted = !(this.status?.wallpaper?.muted === false);
              void this.dialog.applyWallpaperPatch({ muted: !curMuted });
            });
          }
          if (clearActiveBtn) {
            clearActiveBtn.addEventListener('click', () => {
              this.generation += 1;
              this.teardownDynamicMediaOnly({ clearImg: true });
              delete root.dataset.hasCustomBg;
              void this.dialog.applyWallpaperPatch({ mode: 'none', itemId: '' }, '已停用动态壁纸').then(() => {
                if (typeof window.__catRestoreStaticCustomBg === 'function') {
                  void window.__catRestoreStaticCustomBg();
                }
              });
            });
          }
        }
        installStage() {
          // 打开主题弹窗时刷新一次探测状态（以便刚启动 Prism 后立即看到联动条）
          var themeHubBtn = wpNode('simpleModeToggle');
          if (themeHubBtn) {
            themeHubBtn.addEventListener('click', () => {
              setTimeout(() => {
                var bgPop = wpNode('bgSettingsPopover');
                if (bgPop && !bgPop.hidden) void this.dialog.refreshStatus(false);
              }, 40);
            });
          }
          // 首次后台静默拉取探测状态（显示「已发现 N 款壁纸」或 Prism 联动入口）
          setTimeout(() => {
            void this.dialog.refreshStatus(false);
          }, 120);
        }
        controls = createVideoWallpaper({
          activeObjectUrls: this.activeObjectUrls,
          thumbObjectUrlMap: this.thumbObjectUrlMap,
          isMcpRpcEnv: this.media.isMcpRpcEnv,
          buildDirectMediaUrl: this.media.buildDirectMediaUrl,
          resolveMedia: this.resolveMedia.bind(this),
          rememberThumbObjectUrl: this.rememberThumbObjectUrl.bind(this),
        });
        dialog = createWallpaperDialog({
          modal: this.modal,
          renderStageFromStatus: this.renderStageFromStatus.bind(this),
          syncGallerySelectionUi: this.syncGallerySelectionUi,
          folderPathInput: this.folderPathInput,
          renderFolderChips: this.renderFolderChips.bind(this),
          loadLibrary: this.loadLibrary.bind(this),
          kindTabs: this.kindTabs,
          volumeRange: this.volumeRange,
        });
        start() {
          this.bindPrism();
          this.bindLibrary();
          this.bindAssetBridge();
          this.installStage();
        }
      };
function installWallpaperStage() {
  const controller = WallpaperController ? new WallpaperController() : null;
  controller?.start();
  const reset = (mode) => {
    if (controller) {
      controller.generation++;
      controller.teardownDynamicMediaOnly();
    } else {
      const { dataset } = document.documentElement;
      delete dataset.prismPassthrough;
      delete dataset.wpWebInteractive;
    }
    try {
      localStorage.removeItem(WP_ACTIVE_CACHE_KEY);
    } catch {
      globalThis.noteFallback?.('wallpaper-prism:cleanup:reset.removeItem');
    }
    if (controller?.status?.wallpaper) {
      controller.status.wallpaper.mode = mode;
      controller.status.wallpaper.itemId = '';
      controller.syncControlsUi(controller.status);
    }
  };
  window.__catWallpaperStage = {
    hydrateFromBoot: () => {
      void controller?.dialog.refreshStatus(false);
    },
    onStaticUploadApplied: () => reset('upload'),
    onResetToDefault: () => reset('none'),
  };
  setInterval(() => {
    if (!document.hidden && controller?.status?.wallpaper?.mode === 'prism_sync') void controller.dialog.refreshStatus(false);
  }, 6000);
}
installWallpaperStage();
function createVideoWallpaper({ activeObjectUrls, thumbObjectUrlMap, isMcpRpcEnv, buildDirectMediaUrl, resolveMedia, rememberThumbObjectUrl }) {
  function revokeOrphanObjectUrl(res) {
    var u = res && res.objectUrl;
    if (!u || typeof u !== 'string' || u.indexOf('blob:') !== 0) return;
    var idx = activeObjectUrls.indexOf(u);
    if (idx >= 0) activeObjectUrls.splice(idx, 1);
    try {
      URL.revokeObjectURL(u);
    } catch (e) {
      wpFallback('cleanup:revokeOrphanObjectUrl.revokeObjectURL');
    }
  }
  function applyLiveWebControls(wp) {
    var web = wpNode('customBgWebFrame');
    if (!web || web.hidden || !web.contentWindow) return;
    var muted = wp.muted !== false;
    var vol = Number.isFinite(Number(wp.volume)) ? Math.max(0, Math.min(1, Number(wp.volume))) : 0.4;
    var paused = Boolean(document.hidden && wp.pauseOnHidden !== false);
    try {
      web.contentWindow.postMessage({ type: 'hakimi-wp-control', muted: muted, volume: vol, paused: paused }, '*');
    } catch (e) {
      wpFallback('notify:applyLiveWebControls.postMessage');
    }
  }
  function setImgSrcIfChanged(imgEl, nextSrc) {
    if (!imgEl || !nextSrc) return;
    if (imgEl.dataset.wpSrc === nextSrc && imgEl.getAttribute('src')) return;
    imgEl.dataset.wpSrc = nextSrc;
    imgEl.src = nextSrc;
  }
  function updatePopoverPreviewForWallpaper(activeItem, wp) {
    const bgPreviewWrap = wpNode('customBgPreview');
    const bgPreviewImg = wpNode('customBgPreviewImg');
    const bgEmptyWrap = wpNode('customBgEmpty');
    var bgMetaTag = wpNode('customBgMeta');
    var bgResetBtn = wpNode('customBgResetBtn');
    if (activeItem) {
      if (bgResetBtn) bgResetBtn.disabled = false;
      if (bgMetaTag) {
        var prefix = wp.mode === 'prism_sync' ? 'Prism 同步 · ' : '';
        bgMetaTag.textContent = prefix + activeItem.title;
      }
      if (activeItem.hasPreview && bgPreviewImg && bgPreviewWrap && bgEmptyWrap) {
        if (!isMcpRpcEnv()) {
          setImgSrcIfChanged(bgPreviewImg, buildDirectMediaUrl(activeItem.id, 'preview'));
          bgPreviewWrap.hidden = false;
          bgEmptyWrap.hidden = true;
        } else if (thumbObjectUrlMap.has(activeItem.id)) {
          setImgSrcIfChanged(bgPreviewImg, thumbObjectUrlMap.get(activeItem.id));
          bgPreviewWrap.hidden = false;
          bgEmptyWrap.hidden = true;
        } else {
          resolveMedia(activeItem.id, 'preview', null, false)
            .then((r) => {
              var u = r && r.ok ? r.url || r.dataUrl || r.objectUrl : '';
              if (u) {
                rememberThumbObjectUrl(activeItem.id, u);
                setImgSrcIfChanged(bgPreviewImg, u);
                bgPreviewWrap.hidden = false;
                bgEmptyWrap.hidden = true;
              }
            })
            .catch(() => wpFallback('fallback:preview'));
        }
      }
    }
  }
  function applyLiveVideoControls(wp) {
    var video = wpNode('customBgVideo');
    if (!video || video.hidden) return;
    var muted = wp.muted !== false;
    var vol = Number.isFinite(Number(wp.volume)) ? Math.max(0, Math.min(1, Number(wp.volume))) : 0.4;
    var rate = Number.isFinite(Number(wp.playbackRate)) ? Math.max(0.5, Math.min(2.0, Number(wp.playbackRate))) : 1.0;
    video.muted = muted;
    video.volume = vol;
    video.playbackRate = rate;
    if (document.hidden && wp.pauseOnHidden !== false) {
      try {
        video.pause();
      } catch (e) {
        wpFallback('fallback:applyLiveVideoControls.pause');
      }
    } else {
      var p = video.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          // 浏览器策略拦截有声自动播放时，平滑回退静音播放
          video.muted = true;
          try {
            video.play().catch(() => wpFallback('fallback:mutedPlayback'));
          } catch (e) {
            wpFallback('fallback:applyLiveVideoControls.catch');
          }
        });
      }
    }
  }
  return {
    revokeOrphanObjectUrl,
    applyLiveWebControls,
    updatePopoverPreviewForWallpaper,
    applyLiveVideoControls,
  };
}
function createWallpaperDialog({
  modal,
  renderStageFromStatus,
  syncGallerySelectionUi,
  folderPathInput,
  renderFolderChips,
  loadLibrary,
  kindTabs,
  volumeRange,
}) {
  async function refreshStatus(forceScan) {
    if (typeof api !== 'function') return;
    try {
      var st = await api('/api/ui-prefs/wallpaper/status' + (forceScan ? '?refresh=1' : ''));
      if (st && st.ok) {
        await renderStageFromStatus(st);
        if (modal && !modal.hidden) syncGallerySelectionUi();
      }
    } catch (e) {
      wpFallback('fallback:refreshStatus.renderStageFromStatus');
    }
  }
  async function applyWallpaperPatch(patch, toastMsg) {
    if (typeof api !== 'function') return;
    try {
      var res = await api('/api/ui-prefs/wallpaper/apply', 'POST', patch);
      if (!res || !res.ok) {
        if (typeof showConsoleToast === 'function') {
          showConsoleToast('❌ ' + ((res && res.error) || '壁纸应用失败'));
        }
        return;
      }
      await renderStageFromStatus(res);
      if (modal && !modal.hidden) syncGallerySelectionUi();
      if (toastMsg && typeof showConsoleToast === 'function') {
        showConsoleToast(toastMsg);
      }
    } catch (err) {
      if (typeof showConsoleToast === 'function') {
        showConsoleToast('❌ ' + ((err && err.message) || '壁纸应用失败'));
      }
    }
  }
  async function addCustomFolder() {
    if (!folderPathInput || typeof api !== 'function') return;
    var val = folderPathInput.value.trim();
    if (!val) return;
    try {
      var res = await api('/api/ui-prefs/wallpaper/folders', 'POST', {
        action: 'add',
        folderPath: val,
      });
      if (!res || !res.ok) {
        if (typeof showConsoleToast === 'function') {
          showConsoleToast('❌ ' + ((res && res.error) || '添加目录失败'));
        }
        return;
      }
      folderPathInput.value = '';
      renderFolderChips(res.customFolders);
      await refreshStatus(false);
      await loadLibrary(false);
      if (typeof showConsoleToast === 'function') {
        showConsoleToast('✅ 已添加目录，当前共发现 ' + res.totalItems + ' 款壁纸');
      }
    } catch (err) {
      if (typeof showConsoleToast === 'function') {
        showConsoleToast('❌ ' + ((err && err.message) || '添加目录失败'));
      }
    }
  }
  async function removeCustomFolder(dir) {
    if (typeof api !== 'function') return;
    try {
      var res = await api('/api/ui-prefs/wallpaper/folders', 'POST', {
        action: 'remove',
        folderPath: dir,
      });
      if (!res || !res.ok) return;
      renderFolderChips(res.customFolders);
      await refreshStatus(false);
      await loadLibrary(false);
    } catch (e) {
      wpFallback('lookup:removeCustomFolder.loadLibrary');
    }
  }
  function openModal() {
    if (!modal) return;
    var bgPop = wpNode('bgSettingsPopover');
    if (bgPop && !bgPop.hidden) {
      if (window.__lgPopover && typeof window.__lgPopover.close === 'function') {
        window.__lgPopover.close(bgPop, wpNode('simpleModeToggle'));
      } else {
        bgPop.hidden = true;
      }
    }
    modal.hidden = false;
    if (typeof upgradeLgGlassSliders === 'function') upgradeLgGlassSliders(modal);
    if (volumeRange && typeof setLgSliderPct === 'function') setLgSliderPct(volumeRange);
    if (kindTabs && kindTabs.__lgSeg && typeof kindTabs.__lgSeg.sync === 'function') {
      requestAnimationFrame(() => {
        kindTabs.__lgSeg.sync({ immediate: true });
      });
    }
    void refreshStatus(false);
    void loadLibrary(false);
  }
  function closeModal() {
    if (modal) modal.hidden = true;
  }
  return { refreshStatus, applyWallpaperPatch, addCustomFolder, removeCustomFolder, openModal, closeModal };
}
