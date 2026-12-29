function wpNode(f) {
  return document.getElementById(f);
}
function wpFallback(f) {
  globalThis.noteFallback?.("wallpaper-prism:" + f);
}
class PrismGallery {
  root = document.documentElement;
  popStatusBadge = wpNode("wpPopStatusBadge");
  prismSyncBar = wpNode("wpPrismSyncBar");
  prismSyncTitle = wpNode("wpPrismSyncTitle");
  prismSyncSub = wpNode("wpPrismSyncSub");
  prismSyncBtn = wpNode("wpPrismSyncBtn");
  activeCard = wpNode("wpActiveCard");
  activeKindPill = wpNode("wpActiveKindPill");
  activeTitleEl = wpNode("wpActiveTitle");
  quickMuteBtn = wpNode("wpQuickMuteBtn");
  clearActiveBtn = wpNode("wpClearActiveBtn");
  passThroughRow = wpNode("wpPassThroughRow");
  passThroughChk = wpNode("wpPassThroughChk");
  openGalleryBtn = wpNode("wpOpenGalleryBtn");
  modal = wpNode("wpGalleryModal");
  modalSub = wpNode("wpModalSub");
  modalPrismSyncBtn = wpNode("wpModalPrismSyncBtn");
  rescanBtn = wpNode("wpRescanBtn");
  modalCloseBtn = wpNode("wpModalCloseBtn");
  kindTabs = wpNode("wpKindTabs");
  searchInput = wpNode("wpSearchInput");
  foldersCount = wpNode("wpFoldersCount");
  folderPathInput = wpNode("wpFolderPathInput");
  addFolderBtn = wpNode("wpAddFolderBtn");
  folderChips = wpNode("wpFolderChips");
  galleryGrid = wpNode("wpGalleryGrid");
  galleryEmpty = wpNode("wpGalleryEmpty");
  modalMuteChk = wpNode("wpModalMuteChk");
  volumeRange = wpNode("wpVolumeRange");
  volumeVal = wpNode("wpVolumeVal");
  pauseHiddenChk = wpNode("wpPauseHiddenChk");
  interactiveWebChk = wpNode("wpInteractiveWebChk");
  slideIntervalSelect = wpNode("wpSlideIntervalSelect");
  status = null;
  libraryItems = [];
  currentKindFilter = "all";
  searchTimer = 0;
  generation = 0;
  activeObjectUrls = [];
  thumbObjectUrlMap = /* @__PURE__ */ new Map();
  thumbQueue = [];
  thumbPending = 0;
  MCP_THUMB_CONCURRENCY = 3;
  slideshowTimer = 0;
  currentSlideIdx = 0;
  activeSlideshowRunner = null;
  currentSlideObjectUrl = "";
  degradedVideoPreview = false;
  lastRenderedSig = "";
  activeWebItemId = "";
  assetCache = /* @__PURE__ */ new Map();
  pendingAssets = /* @__PURE__ */ new Map();
  lastRenderedGallerySig = "";
  media = createWallpaperTransport({ activeObjectUrls: this.activeObjectUrls });
  async resolveMedia(e, t, i, a) {
    if (!this.media.isMcpRpcEnv()) {
      return { ok: true, url: this.media.buildDirectMediaUrl(e, t, i) };
    }
    var l = t || "primary";
    var o = "/api/ui-prefs/wallpaper/media?id=" + encodeURIComponent(e) + "&slot=" + encodeURIComponent(l) + (i !== void 0 && i !== null ? "&index=" + encodeURIComponent(String(i)) : "");
    var d = l === "preview" || l === "slide";
    return await this.media.fetchMcpChunkedBlobUrl(o, a, d);
  }
  ensureStageElements() {
    var e = wpNode("customBgLayer");
    if (!e)
      return null;
    var t = wpNode("customBgImg");
    if (!t) {
      t = document.createElement("img");
      t.id = "customBgImg";
      t.className = "custom-bg-img";
      t.alt = "";
      t.decoding = "async";
      e.insertBefore(t, e.firstChild || null);
    }
    var i = wpNode("customBgVideo");
    if (!i) {
      i = document.createElement("video");
      i.id = "customBgVideo";
      i.className = "custom-bg-video";
      i.loop = true;
      i.muted = true;
      i.playsInline = true;
      i.setAttribute("playsinline", "");
      i.preload = "auto";
      i.hidden = true;
      e.appendChild(i);
    }
    var a = wpNode("customBgWebFrame");
    if (!a) {
      a = document.createElement("iframe");
      a.id = "customBgWebFrame";
      a.className = "custom-bg-web";
      a.setAttribute("sandbox", "allow-scripts");
      a.setAttribute("referrerpolicy", "no-referrer");
      a.setAttribute("tabindex", "-1");
      a.setAttribute("aria-hidden", "true");
      a.hidden = true;
      e.appendChild(a);
    }
    return { layer: e, img: t, video: i, web: a };
  }
  stopSlideshowTimer() {
    if (this.slideshowTimer) {
      clearInterval(this.slideshowTimer);
      this.slideshowTimer = 0;
    }
  }
  teardownDynamicMediaOnly(e) {
    const { root: t } = this;
    var i = Boolean(e && e.clearImg);
    this.stopSlideshowTimer();
    this.activeSlideshowRunner = null;
    this.currentSlideObjectUrl = "";
    this.degradedVideoPreview = false;
    this.media.revokeStageObjectUrls();
    delete t.dataset.prismPassthrough;
    delete t.dataset.wpWebInteractive;
    this.lastRenderedSig = "";
    this.activeWebItemId = "";
    this.assetCache.clear();
    this.pendingAssets.clear();
    const a = this.ensureStageElements();
    if (!a)
      return;
    if (a.video) {
      try {
        a.video.pause();
      } catch (l) {
        wpFallback("fallback:teardownDynamicMediaOnly.pause");
      }
      a.video.removeAttribute("src");
      try {
        a.video.load();
      } catch (l) {
        wpFallback("lookup:teardownDynamicMediaOnly.load");
      }
      a.video.hidden = true;
    }
    if (a.web) {
      a.web.onload = null;
      a.web.removeAttribute("srcdoc");
      a.web.removeAttribute("src");
      a.web.hidden = true;
    }
    if (a.img) {
      if (i)
        a.img.removeAttribute("src");
      a.img.hidden = false;
    }
  }
  kindDisplayLabel(e) {
    var t = {
      video: "视频",
      scene: "SCENE",
      slideshow: "轮播",
      web: "WEB",
      image: "图片"
    };
    return t[e] || String(e || "壁纸").toUpperCase();
  }
  syncStatusBadge(e) {
    const { popStatusBadge: t } = this;
    const { activeItem: i } = e;
    const a = e.wallpaper || {};
    if (t) {
      if (a.mode === "prism_sync") {
        t.textContent = "联动 Prism 中";
      } else if (a.mode === "item" && i) {
        t.textContent = this.kindDisplayLabel(i.kind) + " · 已启用";
      } else if (e.totalItems > 0) {
        t.textContent = "已发现 " + e.totalItems + " 款壁纸";
      } else {
        t.textContent = "未启用";
      }
    }
  }
  syncControlsUi(e) {
    const { prismSyncBar: t, prismSyncTitle: i, prismSyncSub: a, prismSyncBtn: l, modalPrismSyncBtn: o, passThroughRow: d, passThroughChk: s, activeCard: c, activeKindPill: u, activeTitleEl: r, quickMuteBtn: n, modalMuteChk: h, volumeRange: p, volumeVal: v, pauseHiddenChk: g, interactiveWebChk: M, slideIntervalSelect: w, modalSub: I } = this;
    if (!e)
      return;
    var m = e.wallpaper || {};
    var b = e.prism || {};
    var B = e.steam || {};
    const k = e.activeItem;
    var y = m.mode === "item" || m.mode === "prism_sync";
    this.syncStatusBadge(e);
    if (t) {
      t.hidden = !b.installed;
      t.classList.toggle("is-synced", m.mode === "prism_sync");
      if (i) {
        i.textContent = b.running ? "agy-wallpaper-prism 运行中" : "已检测到 agy-wallpaper-prism";
      }
      if (a) {
        var E = b.activeItem ? b.activeItem.title : b.activeWallpaperId || "暂未选定壁纸";
        a.textContent = "当前壁纸：" + E;
      }
      if (l) {
        l.textContent = m.mode === "prism_sync" ? "已跟随" : "跟随 Prism";
        l.classList.toggle("primary", m.mode !== "prism_sync");
      }
    }
    if (o) {
      o.hidden = !b.installed;
      o.textContent = m.mode === "prism_sync" ? "✓ 正在跟随 Prism" : "跟随 Prism 当前壁纸";
    }
    if (d) {
      d.hidden = !(b.installed && this.media.isAntigravityEmbedded());
      if (s)
        s.checked = m.prismHostPassThrough !== false;
    }
    if (c) {
      c.hidden = !y;
      if (y) {
        if (u) {
          u.textContent = k ? this.kindDisplayLabel(k.kind) : "PRISM";
        }
        if (r) {
          r.textContent = k ? k.title : m.mode === "prism_sync" ? "宿主 Prism 壁纸透出中" : "动态壁纸";
        }
        if (n) {
          var R = e.resolvedMediaKind === "video" && !this.degradedVideoPreview || e.resolvedMediaKind === "web";
          n.hidden = !R;
          n.textContent = m.muted !== false ? "静音中" : "有声";
        }
      }
    }
    if (h)
      h.checked = m.muted !== false;
    if (p) {
      const U = Number(m.volume);
      var L = Math.round((Number.isFinite(U) ? U : 0.4) * 100);
      p.value = String(L);
      if (typeof setLgSliderPct === "function")
        setLgSliderPct(p);
      if (v)
        v.textContent = L + "%";
    }
    if (g)
      g.checked = m.pauseOnHidden !== false;
    if (M)
      M.checked = m.interactiveWeb === true;
    if (w && m.slideIntervalSec) {
      w.value = String(m.slideIntervalSec);
    }
    if (I) {
      var C = [];
      C.push(B.detected ? "Steam 创意工坊 (431960) 已连接" : "未检测到默认 Steam 创意工坊");
      if (b.installed)
        C.push("agy-wallpaper-prism 已就绪");
      C.push("共 " + (e.totalItems || 0) + " 款可用壁纸");
      I.textContent = C.join(" · ");
    }
  }
  formatBytesShort(e) {
    var t = Number(e) || 0;
    if (t <= 0)
      return "";
    if (t >= 1024 * 1024)
      return (t / (1024 * 1024)).toFixed(1) + " MB";
    return Math.max(1, Math.round(t / 1024)) + " KB";
  }
  renderFolderChips(e) {
    const { foldersCount: t, folderChips: i } = this;
    var a = Array.isArray(e) ? e : [];
    if (t)
      t.textContent = "（" + a.length + " 个目录）";
    if (!i)
      return;
    i.innerHTML = "";
    a.forEach((l) => {
      var o = document.createElement("span");
      o.className = "wp-folder-chip";
      var d = document.createElement("span");
      d.textContent = l;
      var s = document.createElement("button");
      s.type = "button";
      s.textContent = "✕";
      s.title = "移除该目录";
      s.addEventListener("click", () => {
        void this.dialog.removeCustomFolder(l);
      });
      o.appendChild(d);
      o.appendChild(s);
      i.appendChild(o);
    });
  }
  rememberThumbObjectUrl(e, t) {
    if (this.thumbObjectUrlMap.has(e)) {
      var i = this.thumbObjectUrlMap.get(e);
      if (i && i !== t && String(i).indexOf("blob:") === 0) {
        try {
          URL.revokeObjectURL(i);
        } catch (o) {
          wpFallback("cleanup:rememberThumbObjectUrl.revokeObjectURL");
        }
      }
      this.thumbObjectUrlMap.delete(e);
    }
    this.thumbObjectUrlMap.set(e, t);
    while (this.thumbObjectUrlMap.size > 96) {
      var a = this.thumbObjectUrlMap.keys().next().value;
      var l = this.thumbObjectUrlMap.get(a);
      this.thumbObjectUrlMap.delete(a);
      if (l && String(l).indexOf("blob:") === 0) {
        try {
          URL.revokeObjectURL(l);
        } catch (o) {
          wpFallback("cleanup:rememberThumbObjectUrl.revokeObjectURL");
        }
      }
    }
  }
  showThumbFallback(e, t) {
    if (!e || e.querySelector(".wp-card-fallback"))
      return;
    var i = document.createElement("span");
    i.className = "wp-card-fallback";
    i.textContent = t || "WALLPAPER";
    e.insertBefore(i, e.firstChild || null);
  }
  pumpMcpThumbQueue() {
    const { modal: e } = this;
    while (this.thumbPending < this.MCP_THUMB_CONCURRENCY && this.thumbQueue.length > 0) {
      if (e && e.hidden) {
        this.thumbQueue.length = 0;
        return;
      }
      var t = this.thumbQueue.shift();
      if (!t || !t.imgEl || !t.imgEl.isConnected) {
        continue;
      }
      if (this.thumbObjectUrlMap.has(t.itemId)) {
        t.imgEl.src = this.thumbObjectUrlMap.get(t.itemId);
        t.imgEl.hidden = false;
        continue;
      }
      ((i) => {
        this.thumbPending += 1;
        this.resolveMedia(i.itemId, "preview", null, false).then((a) => {
          var l = a && a.ok ? a.url || a.dataUrl || a.objectUrl : "";
          if (l) {
            this.rememberThumbObjectUrl(i.itemId, l);
            if (i.imgEl.isConnected) {
              i.imgEl.src = l;
              i.imgEl.hidden = false;
            }
          } else if (i.imgEl.isConnected) {
            var o = i.imgEl.parentNode;
            i.imgEl.remove();
            this.showThumbFallback(o, i.fallbackLabel);
          }
        }).catch(() => {
          if (i.imgEl && i.imgEl.isConnected) {
            var a = i.imgEl.parentNode;
            i.imgEl.remove();
            this.showThumbFallback(a, i.fallbackLabel);
          }
        }).finally(() => {
          this.thumbPending = Math.max(0, this.thumbPending - 1);
          this.pumpMcpThumbQueue();
        });
      })(t);
    }
  }
  attachThumbPreview(e, t) {
    if (!t.hasPreview)
      return;
    if (!this.media.isMcpRpcEnv()) {
      e.loading = "lazy";
      e.hidden = false;
      e.src = this.media.buildDirectMediaUrl(t.id, "preview");
      return;
    }
    if (this.thumbObjectUrlMap.has(t.id)) {
      e.src = this.thumbObjectUrlMap.get(t.id);
      e.hidden = false;
      return;
    }
    e.hidden = true;
    this.thumbQueue.push({
      imgEl: e,
      itemId: t.id,
      fallbackLabel: this.kindDisplayLabel(t.kind)
    });
  }
  async loadLibrary(e) {
    const { searchInput: t } = this;
    if (typeof api !== "function")
      return;
    try {
      var i = t ? t.value.trim() : "";
      var a = "/api/ui-prefs/wallpaper/library?kind=" + encodeURIComponent(this.currentKindFilter) + (i ? "&q=" + encodeURIComponent(i) : "") + (e ? "&refresh=1" : "");
      var l = await api(a);
      if (!l || !l.ok)
        return;
      this.libraryItems = Array.isArray(l.items) ? l.items : [];
      this.renderFolderChips(l.customFolders || []);
      this.renderGalleryGrid(Boolean(e));
    } catch (o) {
      wpFallback("fallback:loadLibrary.encodeURIComponent");
    }
  }
  bindLibrary() {
    const { rescanBtn: e, kindTabs: t, searchInput: i, addFolderBtn: a, folderPathInput: l, modalMuteChk: o, volumeRange: d, volumeVal: s, pauseHiddenChk: c, interactiveWebChk: u, slideIntervalSelect: r } = this;
    if (e) {
      e.addEventListener("click", async () => {
        e.disabled = true;
        try {
          await this.dialog.refreshStatus(true);
          await this.loadLibrary(true);
          if (typeof showConsoleToast === "function")
            showConsoleToast("🔄 壁纸库扫描完成");
        } finally {
          e.disabled = false;
        }
      });
    }
    if (t) {
      t.addEventListener("click", (n) => {
        const h = n.target;
        var p = h && h.closest ? h.closest("[data-wp-kind]") : null;
        if (!p)
          return;
        this.currentKindFilter = p.getAttribute("data-wp-kind") || "all";
        var v = t.querySelectorAll("[data-wp-kind]");
        for (var g = 0; g < v.length; g += 1) {
          v[g].classList.toggle("is-active", v[g] === p);
        }
        if (t.__lgSeg && typeof t.__lgSeg.sync === "function")
          t.__lgSeg.sync();
        void this.loadLibrary(false);
      });
    }
    if (i) {
      i.addEventListener("input", () => {
        if (this.searchTimer)
          clearTimeout(this.searchTimer);
        this.searchTimer = setTimeout(() => {
          void this.loadLibrary(false);
        }, 180);
      });
    }
    if (a)
      a.addEventListener("click", () => {
        void this.dialog.addCustomFolder();
      });
    if (l) {
      l.addEventListener("keydown", (n) => {
        if (n.key === "Enter") {
          n.preventDefault();
          void this.dialog.addCustomFolder();
        }
      });
    }
    if (o) {
      o.addEventListener("change", () => {
        void this.dialog.applyWallpaperPatch({ muted: o.checked });
      });
    }
    if (d) {
      d.addEventListener("input", () => {
        var n = Math.max(0, Math.min(100, Number(d.value) || 0));
        if (typeof setLgSliderPct === "function")
          setLgSliderPct(d);
        if (s)
          s.textContent = n + "%";
        var h = n / 100;
        var p = wpNode("customBgVideo");
        if (p) {
          p.volume = h;
          if (n > 0 && p.muted) {
            p.muted = false;
            if (o)
              o.checked = false;
          }
        }
        var v = this.status?.wallpaper || {};
        this.controls.applyLiveWebControls({
          ...v,
          volume: h,
          muted: n > 0 ? false : v.muted !== false
        });
      });
      d.addEventListener("change", () => {
        var n = Math.max(0, Math.min(100, Number(d.value) || 0));
        void this.dialog.applyWallpaperPatch({ volume: n / 100, ...n > 0 ? { muted: false } : {} });
      });
    }
    if (c) {
      c.addEventListener("change", () => {
        void this.dialog.applyWallpaperPatch({ pauseOnHidden: c.checked });
      });
    }
    if (u) {
      u.addEventListener("change", () => {
        void this.dialog.applyWallpaperPatch({ interactiveWeb: u.checked });
      });
    }
    if (r) {
      r.addEventListener("change", () => {
        void this.dialog.applyWallpaperPatch({ slideIntervalSec: Number(r.value) || 30 });
      });
    }
    document.addEventListener("visibilitychange", () => {
      var n = this.status?.wallpaper;
      if (n && (n.mode === "item" || n.mode === "prism_sync")) {
        this.controls.applyLiveVideoControls(n);
        this.controls.applyLiveWebControls(n);
      }
    });
  }
  bindAssetBridge() {
    window.addEventListener("message", (e) => {
      var t = e && e.data;
      if (!t || t.type !== "hakimi-wp-asset-req")
        return;
      var i = wpNode("customBgWebFrame");
      if (!i || i.hidden || !i.contentWindow || e.source !== i.contentWindow)
        return;
      var a = String(t.reqId || "");
      var l = String(t.path || "").trim();
      var o = this.activeWebItemId;
      var d = (r) => {
        try {
          if (e.source && typeof e.source.postMessage === "function") {
            e.source.postMessage(Object.assign({ type: "hakimi-wp-asset-res", reqId: a }, r), "*");
          }
        } catch (n) {
          wpFallback("notify:reply.postMessage");
        }
      };
      if (!a || !l || !o || typeof api !== "function") {
        d({ ok: false });
        return;
      }
      var s = o + "" + l.toLowerCase();
      if (this.assetCache.has(s)) {
        d({ ok: true, url: this.assetCache.get(s) });
        return;
      }
      var c = this.pendingAssets.get(s);
      if (!c) {
        var u = "/api/ui-prefs/wallpaper/web-asset?id=" + encodeURIComponent(o) + "&path=" + encodeURIComponent(l);
        c = this.media.fetchMcpChunkedBlobUrl(u, true, true).then((r) => {
          var n = r && r.ok ? r.url || r.dataUrl || r.objectUrl : "";
          if (n && this.activeWebItemId === o) {
            this.assetCache.set(s, n);
            while (this.assetCache.size > 64) {
              var h = this.assetCache.keys().next().value;
              if (h === void 0)
                break;
              this.assetCache.delete(h);
            }
          }
          return n || "";
        }).catch(() => {
          return "";
        }).finally(() => {
          this.pendingAssets.delete(s);
        });
        this.pendingAssets.set(s, c);
      }
      c.then((r) => {
        if (this.activeWebItemId !== o) {
          d({ ok: false });
          return;
        }
        d(r ? { ok: true, url: r } : { ok: false });
      });
    });
  }
}
function createPrismEnvironment() {
  function f() {
    return Boolean(window.__CAT_MCP_APP__ || window.__CAT_SIDECAR__ && window.__CAT_SIDECAR__.mcpApp);
  }
  function e() {
    return Boolean(f() || window.__CAT_SIDECAR__);
  }
  function t(i, a, l) {
    var o = "id=" + encodeURIComponent(i) + "&slot=" + encodeURIComponent(a || "primary");
    if (l !== void 0 && l !== null) {
      o += "&index=" + encodeURIComponent(String(l));
    }
    var d = window.__CAT_SIDECAR__ || null;
    var s = null;
    try {
      s = new URLSearchParams(window.location.search || "");
    } catch (r) {
      wpFallback("lookup:buildDirectMediaUrl.URLSearchParams");
    }
    var c = (d && d.consoleToken && d.consoleToken !== "mcp-app-managed" ? d.consoleToken : "") || (typeof safeStorageGet === "function" ? safeStorageGet("consoleToken") || safeStorageGet("qq_bridge_console_token") : "") || ((!d || !d.embedded) && s ? s.get("token") || "" : "");
    var u = d && d.sidecarToken || (s ? s.get("sidecarToken") || "" : "") || (d && d.embedded && s ? s.get("token") || "" : "");
    if (c) {
      o += "&token=" + encodeURIComponent(c);
    }
    if (u) {
      o += "&sidecarToken=" + encodeURIComponent(u);
    }
    return "/api/ui-prefs/wallpaper/media?" + o;
  }
  return { isMcpRpcEnv: f, isAntigravityEmbedded: e, buildDirectMediaUrl: t };
}
function createWallpaperTransport({ activeObjectUrls: f }) {
  const { isMcpRpcEnv: e, isAntigravityEmbedded: t, buildDirectMediaUrl: i } = createPrismEnvironment();
  function a() {
    while (f.length > 0) {
      var s = f.pop();
      try {
        URL.revokeObjectURL(s);
      } catch (c) {
        wpFallback("cleanup:revokeStageObjectUrls.revokeObjectURL");
      }
    }
  }
  function l(s) {
    var c = String(s || "").replace(/\s+/g, "");
    var u = atob(c);
    var r = new Uint8Array(u.length);
    for (var n = 0; n < u.length; n += 1)
      r[n] = u.charCodeAt(n);
    return r;
  }
  function o(s) {
    return new Promise((c, u) => {
      if (typeof FileReader !== "function") {
        u(new Error("FileReader 不可用"));
        return;
      }
      var r = new FileReader();
      r.onload = () => {
        c(String(r.result || ""));
      };
      r.onerror = () => {
        u(r.error || new Error("DataURL 编码失败"));
      };
      r.readAsDataURL(s);
    });
  }
  async function d(s, c, u) {
    var r = await api(s + (s.indexOf("?") >= 0 ? "&" : "?") + "chunked=1");
    if (!r || !r.ok)
      return { ok: false, meta: r };
    var n = r.mimeType || "application/octet-stream";
    var h = Boolean(u || r.mediaKind === "image");
    if (typeof r.inlineData === "string" && r.inlineData.length > 0) {
      var p = r.inlineData.replace(/\s+/g, "");
      if (h) {
        var v = "data:" + n + ";base64," + p;
        return {
          ok: true,
          url: v,
          dataUrl: v,
          mimeType: n,
          mediaKind: r.mediaKind
        };
      }
      var g = new Blob([l(p)], { type: n });
      var M = URL.createObjectURL(g);
      if (c !== false)
        f.push(M);
      return { ok: true, objectUrl: M, mimeType: n, mediaKind: r.mediaKind };
    }
    var w = Number(r.totalChunks) || 0;
    if (!r.chunked || w <= 0)
      return { ok: false, meta: r };
    if (h && w === 1) {
      var I = s.indexOf("?") >= 0 ? "&" : "?";
      var m = await api(s + I + "chunked=1&chunk=0");
      if (!m || !m.ok || typeof m.data !== "string") {
        throw new Error(m && m.error || "分块预览拉取失败");
      }
      var b = "data:" + n + ";base64," + m.data.replace(/\s+/g, "");
      return {
        ok: true,
        url: b,
        dataUrl: b,
        mimeType: n,
        mediaKind: r.mediaKind
      };
    }
    var B = new Array(w);
    var k = 0;
    var y = null;
    var E = [];
    var R = Math.min(c === false ? 2 : 3, w);
    async function L() {
      while (!y) {
        var P = k++;
        if (P >= w)
          break;
        var _ = s.indexOf("?") >= 0 ? "&" : "?";
        var S = await api(s + _ + "chunked=1&chunk=" + P);
        if (!S || !S.ok || typeof S.data !== "string") {
          y = new Error(S && S.error || "分块媒体拉取失败");
          break;
        }
        B[P] = l(S.data);
      }
    }
    for (var C = 0; C < R; C += 1)
      E.push(L());
    await Promise.all(E);
    if (y)
      throw y;
    var U = new Blob(B, { type: n });
    if (h && w <= 24) {
      try {
        var T = await o(U);
        if (T) {
          return {
            ok: true,
            url: T,
            dataUrl: T,
            mimeType: n,
            mediaKind: r.mediaKind
          };
        }
      } catch (P) {
        wpFallback("fallback:fetchMcpChunkedBlobUrl.blobToDataUrl");
      }
    }
    var A = URL.createObjectURL(U);
    if (c !== false)
      f.push(A);
    return { ok: true, objectUrl: A, mimeType: n, mediaKind: r.mediaKind };
  }
  return {
    isMcpRpcEnv: e,
    isAntigravityEmbedded: t,
    buildDirectMediaUrl: i,
    revokeStageObjectUrls: a,
    base64ToUint8Array: l,
    fetchMcpChunkedBlobUrl: d
  };
}
