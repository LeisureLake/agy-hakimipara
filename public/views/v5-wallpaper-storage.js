function bindWallpaperRestore(a) {
  window.__catRestoreStaticCustomBg = function() {
    var c = typeof window.__catFetchChunkedImageDataUrl === "function" ? function() {
      return window.__catFetchChunkedImageDataUrl("/api/ui-prefs/bg?chunked=1");
    } : function() {
      return typeof api === "function" ? api("/api/ui-prefs/bg") : Promise.resolve(null);
    };
    return c().then(function(o) {
      if (o && o.ok && o.hasBg && o.dataUrl) {
        a.applyCustomBgUrl(o.dataUrl, o.fileName || a.bgPrefs.fileName || "自定义背景");
        return true;
      }
      a.applyCustomBgUrl(null, "");
      return false;
    }).catch(function() {
      a.applyCustomBgUrl(null, "");
      return false;
    });
  };
}
function wallpaperCache(a) {
  const { persistBgData: c, clearPersistedBgData: o, loadPersistedBgData: t, estimateDataUrlBytes: e, storedBgToDataUrl: l, normalizeImageFile: d } = createBiliBackground({
    BG_DB_NAME: a.BG_DB_NAME,
    BG_STORE_NAME: a.BG_STORE_NAME,
    BG_FALLBACK_KEY: a.BG_FALLBACK_KEY,
    BG_RECORD_KEY: a.BG_RECORD_KEY,
    SAFE_LOCALSTORAGE_BG_MAX_CHARS: a.SAFE_LOCALSTORAGE_BG_MAX_CHARS,
    MAX_CUSTOM_BG_BYTES: a.MAX_CUSTOM_BG_BYTES,
    ALLOWED_BG_MIMES: a.ALLOWED_BG_MIMES,
    dataUrlToBlobSafe: a.dataUrlToBlobSafe,
    inferImageMimeFromFile: a.inferImageMimeFromFile
  });
  return Object.assign(a, {
    normalizeImageFile: d,
    persistBgData: c,
    clearPersistedBgData: o,
    loadPersistedBgData: t,
    storedBgToDataUrl: l,
    estimateDataUrlBytes: e
  });
}
function wallpaperUpload(a) {
  function c(o) {
    a.normalizeImageFile(o).then(function(t) {
      var e = ++a.uiBgEditGen;
      a.uiPrefsEditGen += 1;
      var l = String(o.name || "自定义背景").slice(0, 120);
      a.bgPrefs.fileName = l;
      a.saveBgPrefs();
      a.applyCustomBgUrl(t.source, a.bgPrefs.fileName, t.dataUrl);
      var d = a.persistBgData(t.stored, t.dataUrl);
      var f = typeof api === "function" ? api("/api/ui-prefs/bg", "POST", {
        dataUrl: t.dataUrl,
        fileName: l,
        prefs: a.collectUiPrefsPayload()
      }).catch(function(n) {
        return { ok: false, error: n && n.message ? n.message : "背景同步失败" };
      }) : Promise.resolve({ ok: true });
      return Promise.all([d, f]).then(function(n) {
        if (e !== a.uiBgEditGen)
          return;
        var r = n[1];
        if (r && r.ok === false) {
          a.bgPrefs.fileName = "";
          a.saveBgPrefs();
          a.applyCustomBgUrl(null, "");
          a.clearPersistedBgData();
          if (typeof showConsoleToast === "function") {
            showConsoleToast("❌ " + (r.error || "背景图片校验未通过"));
          }
          return;
        }
        if (window.__catWallpaperStage && typeof window.__catWallpaperStage.onStaticUploadApplied === "function") {
          window.__catWallpaperStage.onStaticUploadApplied();
        }
        if (typeof showConsoleToast === "function") {
          var i = a.getCurrentStyleMode() === "frosted" ? "背景图片已更新，已与清透磨砂融合" : "背景图片已应用 · 可在面板内切换「清透磨砂」获得通透质感";
          showConsoleToast(i);
        }
      });
    }).catch(function(t) {
      if (typeof showConsoleToast === "function") {
        showConsoleToast(t && t.message ? t.message : "背景图片上传失败");
      }
    });
  }
  return Object.assign(a, { handleBgFile: c });
}
function hydrateAppearance(a) {
  const { bgPrefs: c } = a;
  function o(e) {
    if (!e || typeof e !== "object" || Array.isArray(e))
      return;
    window.__hydratedUiSidebar = e;
    if (window.__catSidebarPrefs && typeof window.__catSidebarPrefs.applyFromRemote === "function") {
      window.__catSidebarPrefs.applyFromRemote(e);
    }
  }
  function t(e, l) {
    if (l && typeof l === "object") {
      window.__hydratedUiOptics = l;
      if (window.__lgOptics && typeof window.__lgOptics.applyFromRemote === "function") {
        window.__lgOptics.applyFromRemote(l);
      }
    }
    if (!e || typeof e !== "object")
      return;
    if (Number.isFinite(Number(e.blur)))
      c.blur = Math.max(0, Math.min(24, Math.round(Number(e.blur))));
    if (Number.isFinite(Number(e.scrim)))
      c.scrim = Math.max(0, Math.min(85, Math.round(Number(e.scrim))));
    if (Number.isFinite(Number(e.cardOpacity)))
      c.cardOpacity = Math.max(36, Math.min(90, Math.round(Number(e.cardOpacity))));
    if (Number.isFinite(Number(e.frostedBlur)))
      c.frostedBlur = Math.max(0, Math.min(40, Math.round(Number(e.frostedBlur))));
    if (Number.isFinite(Number(e.simpleCardOpacity)))
      c.simpleCardOpacity = Math.max(20, Math.min(100, Math.round(Number(e.simpleCardOpacity))));
    if (e.fit === "contain" || e.fit === "cover")
      c.fit = e.fit;
    if (typeof e.fileName === "string")
      c.fileName = e.fileName.slice(0, 120);
    a.saveBgPrefs();
    a.applyBgPrefsToDom();
    var d = e.styleMode === "frosted" || e.styleMode === "simple" ? e.styleMode : "liquid";
    var f = e.theme === "light" ? "light" : "dark";
    a.applyThemeState(d, f, true, { skipRemoteSync: true });
  }
  return Object.assign(a, { applyHydratedPrefsFromBackend: t, applyHydratedSidebarFromBackend: o });
}
function createBiliBackground(a) {
  const { openBgDb: c, readLocalFallbackBg: o, persistBgData: t } = createWallpaperDatabase(a);
  const { BG_FALLBACK_KEY: e, BG_STORE_NAME: l, BG_RECORD_KEY: d } = a;
  function f() {
    try {
      localStorage.removeItem(e);
    } catch (r) {
      globalThis.noteFallback?.("bilibili:cleanup:clearPersistedBgData.removeItem");
    }
    return c().then(function(r) {
      return new Promise(function(i) {
        try {
          var g = r.transaction(l, "readwrite");
          g.objectStore(l).delete(d);
          g.oncomplete = function() {
            try {
              r.close();
            } catch (u) {
              globalThis.noteFallback?.("bilibili:cleanup:clearPersistedBgData.close");
            }
            i();
          };
          g.onerror = function() {
            try {
              r.close();
            } catch (u) {
              globalThis.noteFallback?.("bilibili:cleanup:clearPersistedBgData.close");
            }
            i();
          };
          g.onabort = function() {
            try {
              r.close();
            } catch (u) {
              globalThis.noteFallback?.("bilibili:cleanup:clearPersistedBgData.close");
            }
            i();
          };
        } catch (u) {
          try {
            r.close();
          } catch (p) {
            globalThis.noteFallback?.("bilibili:cleanup:clearPersistedBgData.close");
          }
          i();
        }
      });
    }).catch(() => globalThis.noteFallback?.("v5-wallpaper-storage:cleanup:removeBackground"));
  }
  function n() {
    return c().then(function(r) {
      return new Promise(function(i) {
        try {
          var g = r.transaction(l, "readonly");
          var u = g.objectStore(l).get(d);
          u.onsuccess = function() {
            try {
              r.close();
            } catch (p) {
              globalThis.noteFallback?.("bilibili:cleanup:loadPersistedBgData.close");
            }
            i(u.result || o());
          };
          u.onerror = function() {
            try {
              r.close();
            } catch (p) {
              globalThis.noteFallback?.("bilibili:cleanup:loadPersistedBgData.close");
            }
            i(o());
          };
          g.onabort = function() {
            try {
              r.close();
            } catch (p) {
              globalThis.noteFallback?.("bilibili:cleanup:loadPersistedBgData.close");
            }
            i(o());
          };
        } catch (p) {
          try {
            r.close();
          } catch (s) {
            globalThis.noteFallback?.("bilibili:cleanup:loadPersistedBgData.close");
          }
          i(o());
        }
      });
    }).catch(function() {
      return o();
    });
  }
  return { persistBgData: t, clearPersistedBgData: f, loadPersistedBgData: n, ...createWallpaperConverter(a) };
}
function createWallpaperConverter(a) {
  const { inferImageMimeFromFile: c, ALLOWED_BG_MIMES: o, MAX_CUSTOM_BG_BYTES: t, dataUrlToBlobSafe: e } = a;
  function l(n) {
    if (typeof n !== "string")
      return 0;
    var r = n.indexOf(",");
    if (r < 0)
      return 0;
    var i = n.slice(r + 1).replace(/\s+/g, "");
    if (!i)
      return 0;
    var g = i.slice(-2) === "==" ? 2 : i.slice(-1) === "=" ? 1 : 0;
    return Math.max(0, Math.floor(i.length * 3 / 4) - g);
  }
  function d(n) {
    if (!n)
      return Promise.resolve("");
    if (typeof n === "string")
      return Promise.resolve(n);
    if (typeof Blob !== "undefined" && n instanceof Blob) {
      return new Promise(function(r) {
        try {
          var i = new FileReader();
          i.onload = function() {
            r(typeof i.result === "string" ? i.result : "");
          };
          i.onerror = function() {
            r("");
          };
          i.readAsDataURL(n);
        } catch (g) {
          r("");
        }
      });
    }
    return Promise.resolve("");
  }
  function f(n) {
    return new Promise(function(r, i) {
      var g = c(n);
      if (!n || o.indexOf(g) === -1) {
        return i(new Error("仅支持 PNG / JPG / WebP / GIF 格式的背景图片"));
      }
      if (g === "image/gif" && n.size > t) {
        return i(new Error("GIF 动态背景图片不能超过 8MB，请压缩后再上传"));
      }
      if (n.size > 20 * 1024 * 1024) {
        return i(new Error("图片体积超过 20MB，请压缩后再上传"));
      }
      var u = typeof Blob !== "undefined" && n instanceof Blob ? n : null;
      var p = new FileReader();
      p.onerror = function() {
        i(new Error("读取图片文件失败"));
      };
      p.onload = function() {
        var s = String(p.result || "");
        var B = l(s);
        if (g === "image/gif") {
          if (B > t) {
            return i(new Error("GIF 动态背景图片不能超过 8MB，请压缩后再上传"));
          }
          return r({ stored: u || s, dataUrl: s, source: u || s });
        }
        if (n.size <= 1.8 * 1024 * 1024 && B <= t) {
          return r({ stored: u || s, dataUrl: s, source: u || s });
        }
        var h = new Image();
        h.onload = function() {
          var S = 2560;
          var _ = h.naturalWidth || h.width;
          var w = h.naturalHeight || h.height;
          if (!_ || !w || _ <= S && w <= S && B <= t) {
            return r({ stored: u || s, dataUrl: s, source: u || s });
          }
          var F = Math.min(1, S / Math.max(_, w));
          var E = Math.max(1, Math.round(_ * F));
          var k = Math.max(1, Math.round(w * F));
          try {
            var y = document.createElement("canvas");
            y.width = E;
            y.height = k;
            var T = y.getContext("2d");
            T.drawImage(h, 0, 0, E, k);
            var A = function(m, D) {
              var v = D || e(m);
              r({
                stored: v || m,
                dataUrl: m,
                source: v || m
              });
            };
            var b = y.toDataURL("image/webp", 0.9);
            var M = "image/webp";
            var U = 0.9;
            if (!b || b.indexOf("data:image/") !== 0) {
              b = y.toDataURL("image/jpeg", 0.9);
              M = "image/jpeg";
            }
            if (l(b) > t) {
              b = y.toDataURL("image/jpeg", 0.78);
              M = "image/jpeg";
              U = 0.78;
            }
            if (l(b) > t) {
              return i(new Error("自定义背景图片压缩后仍超过 8MB，请更换或裁剪后再上传"));
            }
            if (typeof y.toBlob === "function") {
              y.toBlob(function(m) {
                A(b, m && m.size <= t ? m : null);
              }, M, U);
              return;
            }
            A(b, null);
          } catch (m) {
            if (B > t) {
              return i(new Error("自定义背景图片不能超过 8MB，请压缩后再上传"));
            }
            r({ stored: u || s, dataUrl: s, source: u || s });
          }
        };
        h.onerror = function() {
          if (B > t) {
            return i(new Error("自定义背景图片不能超过 8MB，请压缩后再上传"));
          }
          r({ stored: u || s, dataUrl: s, source: u || s });
        };
        h.src = s;
      };
      p.readAsDataURL(n);
    });
  }
  return { estimateDataUrlBytes: l, storedBgToDataUrl: d, normalizeImageFile: f };
}
function createAppearanceReaders() {
  function a() {
    try {
      return Boolean(localStorage.getItem("agy-hakimipara-sidebar-mode") !== null || localStorage.getItem("agy-hakimipara-sidebar-order") !== null || localStorage.getItem("agy-hakimipara-sidebar-expanded") !== null || localStorage.getItem("agy-hakimipara-sidebar-drawer-module") !== null || localStorage.getItem("agy-hakimipara-hidden-plugins") !== null || localStorage.getItem("agy-hakimipara-hidden-plugins-collapsed") !== null);
    } catch (t) {
      return false;
    }
  }
  function c() {
    if (window.__lgOptics && typeof window.__lgOptics.get === "function") {
      return window.__lgOptics.get();
    }
    try {
      var t = JSON.parse(localStorage.getItem("agy-hakimi-optics") || "null");
      if (t && typeof t === "object")
        return t;
    } catch (e) {
      globalThis.noteFallback?.("bilibili:lookup:collectUiOpticsPayload.parse");
    }
    return void 0;
  }
  function o() {
    if (window.__catSidebarPrefs && typeof window.__catSidebarPrefs.get === "function") {
      return window.__catSidebarPrefs.get();
    }
    try {
      var t = localStorage.getItem("agy-hakimipara-sidebar-mode");
      var e = localStorage.getItem("agy-hakimipara-sidebar-drawer-module");
      var l = localStorage.getItem("agy-hakimipara-hidden-plugins-collapsed");
      var d = JSON.parse(localStorage.getItem("agy-hakimipara-sidebar-order") || "null");
      var f = JSON.parse(localStorage.getItem("agy-hakimipara-sidebar-expanded") || "null");
      var n = JSON.parse(localStorage.getItem("agy-hakimipara-hidden-plugins") || "null");
      return {
        mode: t === "drawer" ? "drawer" : "list",
        activeDrawerModule: e || "daily",
        hiddenPluginsCollapsed: l !== "0",
        orderByModule: d && typeof d === "object" && !Array.isArray(d) ? d : {},
        expandedByModule: f && typeof f === "object" && !Array.isArray(f) ? f : {},
        hiddenPlugins: Array.isArray(n) ? n : []
      };
    } catch (r) {
      globalThis.noteFallback?.("bilibili:lookup:collectUiSidebarPayload.getItem");
    }
    return void 0;
  }
  return { hasLegacyLocalSidebarCache: a, collectUiOpticsPayload: c, collectUiSidebarPayload: o };
}
