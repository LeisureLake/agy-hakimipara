import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { WEB_ASSET_MIMES, resolveFencedPath } from './wallpaper-sources.js';
// ── Web 交互壁纸 Shim 注入与目录围栏打包器（HTTP 能力静态托管 + MCP srcdoc 回退） ──
function normalizeWebRelAssetKey(raw) {
    const s = String(raw || '')
        .trim()
        .split('#')[0]
        .split('?')[0]
        .replace(/\\/g, '/');
    if (!s)
        return '';
    const stripped = s.replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
    return stripped.toLowerCase();
}
const storagePolyfillJs = `
  try { void window.localStorage; } catch (e) {
    var makeMemStore = function(){
      var map = Object.create(null);
      return {
        get length(){ return Object.keys(map).length; },
        key: function(i){ var ks = Object.keys(map); return (i >= 0 && i < ks.length) ? ks[i] : null; },
        getItem: function(k){ var sk = String(k); return Object.prototype.hasOwnProperty.call(map, sk) ? map[sk] : null; },
        setItem: function(k, v){ map[String(k)] = String(v); },
        removeItem: function(k){ delete map[String(k)]; },
        clear: function(){ map = Object.create(null); }
      };
    };
    try { Object.defineProperty(window, 'localStorage', { value: makeMemStore(), configurable: true }); } catch (e2) {}
    try { Object.defineProperty(window, 'sessionStorage', { value: makeMemStore(), configurable: true }); } catch (e3) {}
  }`;
const mediaProxyJs = `  function patchMediaSrcProp(Proto){
    try {
      var desc = Object.getOwnPropertyDescriptor(Proto, 'src');
      if (!desc || !desc.set || !desc.configurable) return;
      Object.defineProperty(Proto, 'src', {
        configurable: true,
        enumerable: desc.enumerable,
        get: function(){ return desc.get.call(this); },
        set: function(v){
          var clean = normRelPath(v);
          if (!clean) return desc.set.call(this, v);
          var hit = lookupSyncAsset(clean);
          if (hit) return desc.set.call(this, hit);
          var el = this;
          el.__hakimiPendingSrc = clean;
          requestParentAsset(clean).then(function(resolved){
            if (resolved && el.__hakimiPendingSrc === clean) {
              try { desc.set.call(el, resolved); } catch (e) {}
            }
          });
        }
      });
    } catch (e) {}
  }
  patchMediaSrcProp(HTMLImageElement.prototype);
  patchMediaSrcProp(HTMLMediaElement.prototype);
  try {
    var origSetAttr = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function(name, val){
      var lname = String(name || '').toLowerCase();
      if (lname === 'src' && (this.tagName === 'IMG' || this.tagName === 'VIDEO' || this.tagName === 'AUDIO' || this.tagName === 'SOURCE')) {
        var clean = normRelPath(val);
        if (clean) {
          var hit = lookupSyncAsset(clean);
          if (hit) return origSetAttr.call(this, name, hit);
          var el = this;
          el.__hakimiPendingSrc = clean;
          requestParentAsset(clean).then(function(resolved){
            if (resolved && el.__hakimiPendingSrc === clean) {
              try { origSetAttr.call(el, name, resolved); } catch (e) {}
            }
          });
          return;
        }
      }
      return origSetAttr.call(this, name, val);
    };
  } catch (e) {}
  try {
    var cssBgDesc = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'backgroundImage');
    if (cssBgDesc && cssBgDesc.set && cssBgDesc.configurable) {
      Object.defineProperty(CSSStyleDeclaration.prototype, 'backgroundImage', {
        configurable: true,
        enumerable: cssBgDesc.enumerable,
        get: function(){ return cssBgDesc.get.call(this); },
        set: function(v){
          var str = String(v || '');
          var m = /url\\(\\s*(['"]?)([^'")]+)\\1\\s*\\)/i.exec(str);
          if (!m) return cssBgDesc.set.call(this, v);
          var clean = normRelPath(m[2]);
          if (!clean) return cssBgDesc.set.call(this, v);
          var hit = lookupSyncAsset(clean);
          if (hit) return cssBgDesc.set.call(this, str.replace(m[0], 'url("' + hit + '")'));
          var styleObj = this;
          requestParentAsset(clean).then(function(resolved){
            if (resolved) {
              try { cssBgDesc.set.call(styleObj, str.replace(m[0], 'url("' + resolved + '")')); } catch (e) {}
            }
          });
        }
      });
    }
  } catch (e) {}
  if (typeof window.fetch === 'function') {
    var origFetch = window.fetch.bind(window);
    window.fetch = function(input, init){
      var rawUrl = typeof input === 'string' ? input : (input && typeof input.url === 'string' ? input.url : '');
      var clean = normRelPath(rawUrl);
      if (!clean) return origFetch(input, init);
      return requestParentAsset(clean).then(function(resolved){
        if (!resolved) return origFetch(input, init);
        return origFetch(resolved, init);
      });
    };
  }`;
function buildAssetProxy(assetsMapJson) {
    return `
  var preInlinedAssets = ${assetsMapJson} || {};
  var assetCache = Object.create(null);
  var assetPending = Object.create(null);
  var assetReqSeq = 0;
  function normRelPath(raw){
    var s = String(raw || '').trim().split('#')[0].split('?')[0].replace(/\\\\/g, '/');
    if (!s || /^(?:data:|blob:|https?:|\\/\\/|javascript:|about:)/i.test(s)) return '';
    return s.replace(/^(?:\\.\\/)+/, '').replace(/^\\/+/, '');
  }
  function lookupSyncAsset(raw){
    var clean = normRelPath(raw);
    if (!clean) return '';
    var key = clean.toLowerCase();
    if (assetCache[key]) return assetCache[key];
    if (preInlinedAssets[key]) {
      assetCache[key] = preInlinedAssets[key];
      return assetCache[key];
    }
    try {
      var decKey = decodeURIComponent(clean).toLowerCase();
      if (assetCache[decKey]) return assetCache[decKey];
      if (preInlinedAssets[decKey]) {
        assetCache[decKey] = preInlinedAssets[decKey];
        return assetCache[decKey];
      }
    } catch (e) {}
    return '';
  }
  function requestParentAsset(raw){
    var clean = normRelPath(raw);
    if (!clean) return Promise.resolve('');
    var syncHit = lookupSyncAsset(clean);
    if (syncHit) return Promise.resolve(syncHit);
    var key = clean.toLowerCase();
    if (assetPending[key]) return assetPending[key];
    var p = new Promise(function(resolve){
      var reqId = 'wpa_' + (++assetReqSeq);
      var done = false;
      var timer = setTimeout(function(){
        if (done) return;
        done = true;
        delete assetPending[key];
        resolve('');
      }, 15000);
      function onMsg(ev){
        var d = ev && ev.data;
        if (!d || d.type !== 'hakimi-wp-asset-res' || d.reqId !== reqId) return;
        window.removeEventListener('message', onMsg);
        clearTimeout(timer);
        if (done) return;
        done = true;
        delete assetPending[key];
        if (d.ok && typeof d.url === 'string' && d.url) {
          assetCache[key] = d.url;
          resolve(d.url);
        } else {
          resolve('');
        }
      }
      window.addEventListener('message', onMsg);
      try {
        window.parent.postMessage({ type: 'hakimi-wp-asset-req', reqId: reqId, path: clean }, '*');
      } catch (e) {
        window.removeEventListener('message', onMsg);
        clearTimeout(timer);
        done = true;
        delete assetPending[key];
        resolve('');
      }
    });
    assetPending[key] = p;
    return p;
  }
${mediaProxyJs}`;
}
function imageHelpers(srcdocProxy) {
    const corsImageHelperJs = !srcdocProxy
        ? `
  function isLocalSiteAssetRef(u){
    if (typeof u !== 'string') return false;
    var s = u.trim();
    if (!s) return false;
    if (s.indexOf('/api/ui-prefs/wallpaper/web-site/') === 0) return true;
    return !/^(?:data:|blob:|https?:|\\/\\/|javascript:|about:)/i.test(s);
  }
  try {
    var imgSrcDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    if (imgSrcDesc && imgSrcDesc.set && imgSrcDesc.configurable) {
      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        configurable: true,
        enumerable: imgSrcDesc.enumerable,
        get: function(){ return imgSrcDesc.get.call(this); },
        set: function(v){
          if (isLocalSiteAssetRef(v) && !this.getAttribute('crossorigin')) {
            try { this.crossOrigin = 'anonymous'; } catch (e) {}
          }
          return imgSrcDesc.set.call(this, v);
        }
      });
    }
    var origSetAttrCors = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function(name, val){
      if (this && this.tagName === 'IMG' && String(name || '').toLowerCase() === 'src' && isLocalSiteAssetRef(val) && !this.getAttribute('crossorigin')) {
        try { this.crossOrigin = 'anonymous'; } catch (e) {}
      }
      return origSetAttrCors.call(this, name, val);
    };
  } catch (e) {}`
        : '';
    return corsImageHelperJs;
}
export function buildWebWallpaperShimHtml(item, { srcdocProxy = false, inlineAssets = null } = {}) {
    const wireJson = JSON.stringify(item?.wireProps || {}).replace(/</g, '\\u003c');
    const assetsMapJson = srcdocProxy && inlineAssets && typeof inlineAssets === 'object'
        ? JSON.stringify(inlineAssets)
            .replace(/</g, '\\u003c')
            .replace(/<\/script/gi, '<\\/script')
        : 'null';
    const corsImageHelperJs = imageHelpers(srcdocProxy);
    const srcdocAssetProxyJs = srcdocProxy ? buildAssetProxy(assetsMapJson) : '';
    // 注意：background:#0b0f19 仅写在 html 上，绝不覆盖 body，避免 body 背景遮盖 z-index:-1/-999 的壁纸背景图层
    return `<style>html{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#0b0f19}body{margin:0;padding:0;width:100%;height:100%;overflow:hidden}</style>
<script>
(function(){
  var initProps = ${wireJson};
  var wrappedProps = {};
  Object.keys(initProps).forEach(function(k){ wrappedProps[k] = { value: initProps[k] }; });${storagePolyfillJs}${corsImageHelperJs}${srcdocAssetProxyJs}
  var audioCbs = [];
  var trackedAudios = [];
  var wpState = { muted: true, volume: 0.4, paused: false };
  var propListenerRef = null;
  var lastAppliedListener = null;
  function deliverUserProperties(listener){
    if (!listener || typeof listener.applyUserProperties !== 'function') return;
    if (lastAppliedListener === listener) return;
    lastAppliedListener = listener;
    try { listener.applyUserProperties(wrappedProps); } catch (e) {}
  }
  try {
    Object.defineProperty(window, 'wallpaperPropertyListener', {
      configurable: true,
      enumerable: true,
      get: function(){ return propListenerRef; },
      set: function(next){
        propListenerRef = next;
        lastAppliedListener = null;
        if (next && typeof next.applyUserProperties === 'function' && document.readyState !== 'loading') {
          setTimeout(function(){ deliverUserProperties(propListenerRef); }, 0);
        }
      }
    });
  } catch (e) {}
  function applyToMedia(el){
    if (!el) return;
    try {
      el.muted = wpState.muted;
      el.volume = wpState.volume;
      if (wpState.paused) { try { el.pause(); } catch (e) {} }
    } catch (e) {}
  }
  if (typeof window.Audio === 'function') {
    var NativeAudio = window.Audio;
    window.Audio = function(src){
      var inst = src === undefined ? new NativeAudio() : new NativeAudio(src);
      applyToMedia(inst);
      if (trackedAudios.length < 32) trackedAudios.push(inst);
      return inst;
    };
    window.Audio.prototype = NativeAudio.prototype;
  }
  function syncMediaNodes(){
    try {
      var nodes = document.querySelectorAll('audio,video');
      for (var i = 0; i < nodes.length; i++) applyToMedia(nodes[i]);
      for (var j = 0; j < trackedAudios.length; j++) applyToMedia(trackedAudios[j]);
    } catch (e) {}
  }
  window.addEventListener('message', function(ev){
    var d = ev && ev.data;
    if (!d || d.type !== 'hakimi-wp-control') return;
    if (typeof d.muted === 'boolean') wpState.muted = d.muted;
    if (typeof d.volume === 'number' && isFinite(d.volume)) wpState.volume = Math.max(0, Math.min(1, d.volume));
    var prevPaused = wpState.paused;
    if (typeof d.paused === 'boolean') wpState.paused = d.paused;
    syncMediaNodes();
    if (prevPaused !== wpState.paused && window.wallpaperPropertyListener && typeof window.wallpaperPropertyListener.setPaused === 'function') {
      try { window.wallpaperPropertyListener.setPaused(wpState.paused); } catch (e) {}
    }
  });
  document.addEventListener('play', function(ev){
    var el = ev && ev.target;
    if (!el || (el.tagName !== 'AUDIO' && el.tagName !== 'VIDEO')) return;
    el.muted = wpState.muted;
    el.volume = wpState.volume;
  }, true);
  window.wallpaperRegisterAudioListener = function(cb){
    if (typeof cb === 'function') audioCbs.push(cb);
  };
  window.wallpaperRegisterMediaStatusListener = function(){};
  window.wallpaperRegisterMediaPropertiesListener = function(){};
  window.wallpaperRegisterMediaThumbnailListener = function(){};
  window.wallpaperRegisterMediaTimelineListener = function(){};
  window.wallpaperRegisterMediaPlaybackListener = function(){};
  window.wallpaperRequestRandomFileForProperty = function(){};
  setInterval(function(){
    if (!audioCbs.length || document.hidden || wpState.paused) return;
    var t = Date.now() / 650;
    var arr = new Array(128);
    for (var i = 0; i < 128; i++) {
      var phase = (i % 64) / 64;
      arr[i] = Math.max(0.01, 0.06 + 0.04 * Math.sin(t + phase * 6.283));
    }
    for (var j = 0; j < audioCbs.length; j++) {
      try { audioCbs[j](arr); } catch (e) {}
    }
  }, 66);
  window.addEventListener('DOMContentLoaded', function(){
    syncMediaNodes();
    deliverUserProperties(window.wallpaperPropertyListener);
  });
})();
</script>`;
}
export function injectWebWallpaperShimIntoHtml(rawHtml, item, { srcdocProxy = false, inlineAssets = null } = {}) {
    let html = String(rawHtml || '').replace(/^\uFEFF/, '');
    // 移除可能阻断本机能力地址或内联脚本的旧版 meta CSP
    html = html.replace(/<meta[^>]+http-equiv\s*=\s*(['"]?)content-security-policy\1[^>]*>/gi, '');
    const weShim = buildWebWallpaperShimHtml(item, { srcdocProxy, inlineAssets });
    if (/<head\b[^>]*>/i.test(html)) {
        html = html.replace(/<head\b[^>]*>/i, (m) => `${m}\n${weShim}`);
    }
    else {
        html = `${weShim}\n${html}`;
    }
    return html;
}
function createAssetInliner(projectDir, maxTotalBytes, usedBytes) {
    const inlineAssetAsDataUri = (baseDir, rawRef, { asDataUri = true } = {}) => {
        const cleanRef = String(rawRef || '')
            .trim()
            .split('#')[0]
            .split('?')[0];
        if (!cleanRef || /^(?:data:|blob:|https?:|\/\/|javascript:)/i.test(cleanRef))
            return null;
        const candidates = [cleanRef];
        try {
            const decoded = decodeURIComponent(cleanRef);
            if (decoded && decoded !== cleanRef)
                candidates.push(decoded);
        }
        catch (cause) {
            fallbackChannel.publish('wallpaper-engine:lookup:inlineAssetAsDataUri.decodeURIComponent', cause);
        }
        let fenced = null;
        for (const refCandidate of candidates) {
            const relToProject = path.relative(projectDir, path.resolve(baseDir, refCandidate));
            const resolved = resolveFencedPath(projectDir, relToProject);
            if (resolved) {
                fenced = resolved;
                break;
            }
        }
        if (!fenced)
            return null;
        const ext = path.extname(fenced).toLowerCase();
        const mime = WEB_ASSET_MIMES[ext] || 'application/octet-stream';
        let st;
        try {
            st = fs.statSync(fenced);
        }
        catch {
            return null;
        }
        const estimatedBytes = asDataUri ? Math.ceil((st.size * 4) / 3) + mime.length + 16 : st.size;
        if (!st.isFile() || st.size <= 0 || usedBytes + estimatedBytes > maxTotalBytes)
            return null;
        const buf = fs.readFileSync(fenced);
        usedBytes += estimatedBytes;
        return {
            fenced,
            mime,
            buf,
            dataUri: asDataUri ? `data:${mime};base64,${buf.toString('base64')}` : '',
        };
    };
    const rewriteCssUrls = (cssText, cssDir) => cssText.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, _quote, ref) => {
        const inlined = inlineAssetAsDataUri(cssDir, ref, { asDataUri: true });
        return inlined ? `url("${inlined.dataUri}")` : full;
    });
    return { inlineAssetAsDataUri, rewriteCssUrls, isFull: () => usedBytes >= maxTotalBytes };
}
export function bundleWebWallpaperHtml(item, { maxTotalBytes = 18 * 1024 * 1024 } = {}) {
    if (!item || item.kind !== 'web' || !item._fs?.primaryAbs) {
        throw new Error('该条目不是有效的 Web 网页壁纸');
    }
    const projectDir = item._fs.projectDir && fs.existsSync(item._fs.projectDir)
        ? fs.realpathSync(item._fs.projectDir)
        : item._fs.projectDir;
    const entryAbs = fs.existsSync(item._fs.primaryAbs)
        ? fs.realpathSync(item._fs.primaryAbs)
        : item._fs.primaryAbs;
    const entryDir = path.dirname(entryAbs);
    let html = fs.readFileSync(entryAbs, 'utf8').replace(/^\uFEFF/, '');
    const { inlineAssetAsDataUri, rewriteCssUrls, isFull } = createAssetInliner(projectDir, maxTotalBytes, Buffer.byteLength(html, 'utf8'));
    // 移除可能阻断内联 data: 资源的旧版 meta CSP
    html = html.replace(/<meta[^>]+http-equiv\s*=\s*(['"]?)content-security-policy\1[^>]*>/gi, '');
    // 内联本地 <link rel="stylesheet" href="...">
    html = html.replace(/<link\b([^>]*?)>/gi, (full, attrs) => {
        if (!/\brel\s*=\s*(['"]?)stylesheet\1/i.test(attrs))
            return full;
        const hrefMatch = /\bhref\s*=\s*(['"])([^'"]+)\1/i.exec(attrs);
        if (!hrefMatch)
            return full;
        const inlined = inlineAssetAsDataUri(entryDir, hrefMatch[2], { asDataUri: false });
        if (!inlined)
            return full;
        const cssText = rewriteCssUrls(inlined.buf.toString('utf8'), path.dirname(inlined.fenced)).replace(/<\/style/gi, '<\\/style');
        return `<style>\n${cssText}\n</style>`;
    });
    // 内联页面内 <style> 中的 url(...)
    html = html.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_m, attrs, body) => `<style${attrs}>${rewriteCssUrls(body, entryDir)}</style>`);
    // 内联本地 <script src="...">
    const collectedScripts = [];
    html = html.replace(/<script\b([^>]*?)\bsrc\s*=\s*(['"])([^'"]+)\2([^>]*)>\s*<\/script>/gi, (full, pre, _q, srcRef, post) => {
        const inlined = inlineAssetAsDataUri(entryDir, srcRef, { asDataUri: false });
        if (!inlined)
            return full;
        const typeMatch = `${pre} ${post}`;
        const isModule = /\btype\s*=\s*(['"]?)module\1/i.test(typeMatch);
        const jsText = inlined.buf.toString('utf8').replace(/<\/script/gi, '<\\/script');
        collectedScripts.push(jsText);
        return `<script${isModule ? ' type="module"' : ''}>\n${jsText}\n</script>`;
    });
    // 收集原始内联 <script> 中的相对资源字面量，便于 MCP srcdoc 环境下无闪屏直接命中
    const inlineScriptRe = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
    let sm;
    while ((sm = inlineScriptRe.exec(html)) !== null) {
        if (sm[1])
            collectedScripts.push(sm[1]);
    }
    // 内联本地 <img src="..."> / <video src="..."> / <source src="...">
    html = html.replace(/(<(?:img|video|audio|source)\b[^>]*?\bsrc\s*=\s*(['"]))([^'"]+)(\2)/gi, (full, prefix, _q, srcRef, suffix) => {
        const inlined = inlineAssetAsDataUri(entryDir, srcRef, { asDataUri: true });
        return inlined ? `${prefix}${inlined.dataUri}${suffix}` : full;
    });
    // 预内联 JS 中显式引用的静态相对资源（剩余动态拼接资源交由 srcdocProxy 按需拉取）
    const inlineAssets = {};
    let preInlineCount = 0;
    const jsAssetLitRe = /(['"`])([^'"`\r\n]{1,180}\.(?:png|jpe?g|webp|gif|svg|avif|bmp|mp4|webm|json|mp3|ogg|wav|flac|lrc|woff2|woff|ttf))\1/gi;
    for (const scriptBody of collectedScripts) {
        if (preInlineCount >= 64 || isFull())
            break;
        jsAssetLitRe.lastIndex = 0;
        let m;
        while ((m = jsAssetLitRe.exec(scriptBody)) !== null) {
            if (preInlineCount >= 64 || isFull())
                break;
            const rawRef = m[2];
            const normKey = normalizeWebRelAssetKey(rawRef);
            if (!normKey || inlineAssets[normKey])
                continue;
            const inlined = inlineAssetAsDataUri(entryDir, rawRef, { asDataUri: true });
            if (inlined && inlined.dataUri) {
                inlineAssets[normKey] = inlined.dataUri;
                preInlineCount += 1;
            }
        }
    }
    return injectWebWallpaperShimIntoHtml(html, item, {
        srcdocProxy: true,
        inlineAssets: preInlineCount > 0 ? inlineAssets : null,
    });
}
