// The compositor already has the glyphs, icons and live wallpaper. Sample that
// small rectangle directly so we never need a second label tree or a GPU readback.
function glassLensEnabled(env) {
    return !env.reducedMotion && !env.isGoogleDarkTheme() && !env.isReducedTransparencyActive();
}
function bindNavigationLens(env, opts, mapFor) {
    const desktop = window.matchMedia?.('(min-width: 861px)');
    const canRefract = typeof CSS !== 'undefined' && CSS.supports?.('backdrop-filter', 'url(#lg-lens-thumb-filter)');
    let lens;
    let filter;
    let lastKey = '';
    let lastWidth = 0;
    let lastHeight = 0;
    function prepare(w, h) {
        if (!lens || !canRefract || env.isEmbeddedClientPanel() || opts.svgScale <= 0)
            return;
        const info = mapFor(w, h, h / 2);
        if (!info)
            return;
        const key = [info.key, opts.refract, opts.disp].join('/');
        if (key === lastKey)
            return;
        // The segment filter uses transparent glyph masks. For an opaque backdrop
        // reuse the RGB channel combiner from the range control instead.
        if (!filter) {
            const source = document.getElementById('lg-lens-thumb-filter');
            if (!source?.parentElement)
                return;
            filter = source.cloneNode(true);
            filter.id = 'lg-navigation-refraction';
            filter.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
            filter.setAttribute('primitiveUnits', 'userSpaceOnUse');
            source.parentElement.appendChild(filter);
        }
        const image = filter.querySelector('feImage');
        if (!image)
            return;
        image.setAttribute('width', String(info.qw));
        image.setAttribute('height', String(info.qh));
        image.setAttribute('href', info.url);
        const bend = Math.min(16, 6 + 4 * opts.refract);
        const dispersion = Math.min(5, opts.disp * 9);
        filter.querySelectorAll('feDisplacementMap').forEach((node, index) => {
            node.setAttribute('scale', String(bend + dispersion * (index - 1)));
        });
        lastKey = key;
        lastWidth = info.qw;
        lastHeight = info.qh;
        lens.style.width = lastWidth + 'px';
        lens.style.height = lastHeight + 'px';
        lens.style.backdropFilter = 'url(#lg-navigation-refraction) saturate(115%)';
    }
    window.__paintNavLens = (nav, x, y, w, h, scale, lift) => {
        if (!desktop?.matches || !glassLensEnabled(env) || document.hidden || lift <= 0 || w < 1 || h < 1) {
            if (lens && !lens.hidden) {
                lens.hidden = true;
                lens.style.opacity = '0';
            }
            return;
        }
        if (!lens) {
            lens = document.createElement('span');
            lens.className = 'nav-glass-lens';
            lens.setAttribute('aria-hidden', 'true');
            lens.hidden = true;
            nav.appendChild(lens);
        }
        // Lock the map for the entire gesture, even when the spring stretches.
        if (lens.hidden) {
            if (!env.isLowPowerHardware && opts.svgScale > 0)
                prepare(w, h + 4);
            else {
                lastKey = '';
                lens.style.backdropFilter = '';
            }
            if (!lastWidth) {
                lastWidth = Math.round(w);
                lastHeight = Math.round(h);
                lens.style.width = lastWidth + 'px';
                lens.style.height = lastHeight + 'px';
            }
            lens.hidden = false;
        }
        const width = w * scale;
        const height = h * scale + 4 * lift;
        const left = x + (w - width) / 2;
        const top = y + (h - height) / 2;
        lens.style.transform = 'translate3d(' + left.toFixed(2) + 'px,' + top.toFixed(2) + 'px,0) scale(' +
            (width / lastWidth).toFixed(4) + ',' + (height / lastHeight).toFixed(4) + ')';
        lens.style.opacity = lift.toFixed(3);
    };
}
let setupDropletLens;
{
    let env;
    let opts;
    // ── 1b. Apple iOS 26 滑动水滴曲边标题透镜折射与 RGB 光谱色散引擎 (Takramer Cloned Inset Lens + Squircle Snell Bezel 3-Pass feDisplacementMap) ──
    // 仅在滑块按压/拖拽/飞跃跨档期间激活：中心平坦区 0px 位移零色散清晰放大 (最高 1.055x)，四周 ~12px 凸超椭圆弧边对途经标题字形执行真实斯涅尔曲边拉伸与红/青光谱分离，静止态 0% GPU 开销。
    const SVG_NS = 'http://www.w3.org/2000/svg';
    let dropletRimMapCache = new Map();
    let dropletRimFilterCache = new Map();
    let dropletCutoutSvgCache = new Map();
    let dropletTrackLensMap = new WeakMap();
    let dropletTrackFilterSeq = 0;
    function computeDropletRimTripletScales() {
        if (opts.svgScale <= 0)
            return { r: 0, g: 0, b: 0, delta: 0 };
        var dispGain = Math.max(0, opts.disp / 0.32);
        var base = (10.6 + opts.refract * 5.0) * (0.74 + opts.curvature * 0.26);
        var delta = Math.min(14.6, 6.1 * dispGain);
        return {
            r: Math.max(0, base - delta),
            g: Math.max(0, base),
            b: Math.max(0, base + delta),
            delta: delta,
        };
    }
    function refreshDropletRimFilterScales() {
        var sc = computeDropletRimTripletScales();
        dropletRimFilterCache.forEach(function (entry) {
            if (entry.elR)
                entry.elR.setAttribute('scale', sc.r.toFixed(2));
            if (entry.elG)
                entry.elG.setAttribute('scale', sc.g.toFixed(2));
            if (entry.elB)
                entry.elB.setAttribute('scale', sc.b.toFixed(2));
        });
    }
    let generateDropletSquircleRimMapUrl = window.__lgOpticsMath && window.__lgOpticsMath.generateDropletSquircleRimMapUrl;
    let ensureDropletRimMap;
    let createDropletPrismFilterNode;
    function ensureDropletRimFilter(w, h, rPx, trackRec, achromatic = false) {
        var pw = Math.max(16, Math.round(Number(w) || 96));
        var ph = Math.max(14, Math.round(Number(h) || 32));
        var mapInfo = ensureDropletRimMap(pw, ph, rPx);
        if (!mapInfo || !mapInfo.url)
            return '';
        // v3.5.0-beta.40: 按 24px × 8px 分桶锁定 SVG <filter>/<feImage> 像素尺寸，彻底根除变宽二级滑块每帧销毁重建 8 节点 CPU 滤镜图
        var bw = mapInfo.qw;
        var bh = mapInfo.qh;
        if (trackRec && typeof trackRec === 'object') {
            var tf = trackRec.trackFilter;
            if (!tf) {
                var trackFid = 'lg-droplet-prism-track-' + ++dropletTrackFilterSeq;
                tf = createDropletPrismFilterNode(trackFid, bw, bh, mapInfo.url, achromatic);
                if (!tf)
                    return '';
                tf.mapKey = mapInfo.key;
                trackRec.trackFilter = tf;
                dropletRimFilterCache.set(trackFid, tf);
            }
            else {
                if (tf.pw !== bw || tf.ph !== bh) {
                    tf.filterEl.setAttribute('width', String(bw));
                    tf.filterEl.setAttribute('height', String(bh));
                    tf.feImg.setAttribute('width', String(bw));
                    tf.feImg.setAttribute('height', String(bh));
                    tf.pw = bw;
                    tf.ph = bh;
                }
                if (tf.mapKey !== mapInfo.key) {
                    tf.feImg.setAttribute('href', mapInfo.url);
                    if (typeof tf.feImg.setAttributeNS === 'function')
                        tf.feImg.setAttributeNS('http://www.w3.org/1999/xlink', 'href', mapInfo.url);
                    tf.mapKey = mapInfo.key;
                }
            }
            return tf.id;
        }
        var cached = dropletRimFilterCache.get(mapInfo.key);
        if (cached)
            return cached.id;
        var fid = 'lg-droplet-prism-' + mapInfo.key;
        var created = createDropletPrismFilterNode(fid, bw, bh, mapInfo.url);
        if (!created)
            return '';
        created.mapKey = mapInfo.key;
        dropletRimFilterCache.set(mapInfo.key, created);
        return fid;
    }
    function getDropletCutoutSvgVar(w, h, rPx) {
        // 16px × 8px 分桶缓存，彻底避免弹簧形变每帧解码新的 SVG mask 纹理
        var qw = Math.max(32, Math.round((Number(w) || 96) / 16) * 16);
        var qh = Math.max(24, Math.round((Number(h) || 32) / 8) * 8);
        var qr = Math.max(6, Math.min(Math.floor(Math.min(qw, qh) * 0.5), Math.round((Number(rPx) || 14) / 2) * 2));
        var key = qw + 'x' + qh + 'r' + qr;
        var hit = dropletCutoutSvgCache.get(key);
        if (hit)
            return hit;
        if (dropletCutoutSvgCache.size >= 40) {
            dropletCutoutSvgCache.delete(dropletCutoutSvgCache.keys().next().value);
        }
        var svgStr = '<svg xmlns="http://www.w3.org/2000/svg" width="' +
            qw +
            '" height="' +
            qh +
            '" viewBox="0 0 ' +
            qw +
            ' ' +
            qh +
            '"><rect width="' +
            qw +
            '" height="' +
            qh +
            '" rx="' +
            qr +
            '" ry="' +
            qr +
            '" fill="#000"/></svg>';
        var val = 'url("data:image/svg+xml,' + encodeURIComponent(svgStr) + '")';
        dropletCutoutSvgCache.set(key, val);
        return val;
    }
    function clearTrackCutouts(rec) {
        if (!rec)
            return;
        if (rec.itemBoxes && rec.itemBoxes.length) {
            for (var bi = 0; bi < rec.itemBoxes.length; bi++) {
                var bx = rec.itemBoxes[bi];
                bx.cx = '';
                bx.cy = '';
                bx.cw = '';
                bx.ch = '';
            }
        }
        if (!rec.maskedItems || !rec.maskedItems.size)
            return;
        rec.maskedItems.forEach(function (it) {
            if (!it)
                return;
            if (it.classList && it.classList.remove)
                it.classList.remove('is-lg-under-droplet');
            if (it.style && it.style.removeProperty) {
                it.style.removeProperty('--cut-x');
                it.style.removeProperty('--cut-y');
                it.style.removeProperty('--cut-w');
                it.style.removeProperty('--cut-h');
            }
        });
        rec.maskedItems.clear();
    }
    function syncDropletTextLens(track, cfg) {
        if (!track || typeof document.createElement !== 'function')
            return;
        var active = Boolean(cfg?.active && glassLensEnabled(env));
        var rec = dropletTrackLensMap.get(track);
        if (!active) {
            if (rec) {
                rec.wasActive = false;
                if (rec.isLiveClass) {
                    rec.isLiveClass = false;
                    if (rec.lens && rec.lens.classList)
                        rec.lens.classList.remove('is-live');
                    if (track.classList && track.classList.remove)
                        track.classList.remove('is-rim-lens-active');
                }
                clearTrackCutouts(rec);
                // 保留已缓存的 itemBoxes 与镜像 scene，避免下次点击首帧重复销毁并克隆整条侧边栏 20+ 个 SVG 按钮
            }
            return;
        }
        var w = Number(cfg.w) || 0;
        var h = Number(cfg.h) || 0;
        if (w < 16 || h < 14)
            return;
        var x = Number(cfg.x) || 0;
        var y = Number(cfg.y) || 0;
        var sx = Math.max(0.6, Number(cfg.sx) || 1);
        var sy = Math.max(0.6, Number(cfg.sy) || 1);
        var skewDeg = Number(cfg.skewDeg) || 0;
        var radiusPx = Math.max(6, Math.min(Math.min(w, h) * 0.5, Number(cfg.radiusPx) || 16));
        var filterW = Number(cfg.filterW) || w;
        var filterH = Number(cfg.filterH) || h;
        if (!rec) {
            var lens = document.createElement('span');
            lens.className = 'lg-droplet-lens';
            if (lens.setAttribute)
                lens.setAttribute('aria-hidden', 'true');
            var viewport = document.createElement('span');
            viewport.className = 'lg-droplet-viewport';
            var scene = document.createElement('span');
            scene.className = 'lg-droplet-scene';
            viewport.appendChild(scene);
            lens.appendChild(viewport);
            rec = {
                lens: lens,
                viewport: viewport,
                scene: scene,
                filterId: '',
                cutoutVar: '',
                wasActive: false,
                layoutSig: '',
                trackW: 0,
                trackH: 0,
                lastW: -1,
                lastH: -1,
                lastR: '',
                lastLensTf: '',
                lastSceneTf: '',
                isLiveClass: false,
                itemCount: 0,
                itemBoxes: [],
                maskedItems: new Set(),
            };
            dropletTrackLensMap.set(track, rec);
        }
        if (rec.lens.parentElement !== track && typeof track.appendChild === 'function') {
            track.appendChild(rec.lens);
        }
        // 仅在单次手势/弹簧滑行首帧测量一次轨道几何，动画帧内 0 次 offsetLeft/offsetWidth 读取（彻底消灭 Forced Synchronous Reflow）
        if (!rec.wasActive) {
            const items = cfg.items ?? [];
            var tw = Number(track.offsetWidth) || w;
            var th = Number(track.offsetHeight) || h;
            var firstTxt = items[0] ? String(items[0].textContent || '').slice(0, 12) : '';
            var lastTxt = items.length > 1 ? String(items[items.length - 1].textContent || '').slice(0, 12) : '';
            var sig = items.length + ':' + tw + 'x' + th + ':' + firstTxt + ':' + lastTxt;
            if (rec.layoutSig !== sig || !rec.itemBoxes.length) {
                rec.scene.style.width = tw + 'px';
                rec.scene.style.height = th + 'px';
                var built = measureAndRebuildDropletScene(rec.scene, items, track);
                rec.itemCount = built.count;
                rec.itemBoxes = built.boxes;
                rec.trackW = tw;
                rec.trackH = th;
                rec.layoutSig = sig;
            }
            rec.wasActive = true;
        }
        if (rec.itemCount <= 0) {
            rec.isLiveClass = false;
            rec.lens.classList.remove('is-live');
            clearTrackCutouts(rec);
            return;
        }
        positionLens(track, rec, w, h, x, y, sx, sy, filterW, filterH, radiusPx, skewDeg, cfg.lift ?? 1);
    }
    function positionLens(track, rec, w, h, x, y, sx, sy, filterW, filterH, radiusPx, skewDeg, lift) {
        // v3.5.0-beta.40: 将 .lg-droplet-lens 布局宽高与 <feImage> 严格同步锁定在 24px × 8px 分桶尺寸，
        // 桶内亚像素插值全量折叠进 GPU compositor scale(effSx, effSy)，既保持左右双侧斯涅尔弧边 1:1 像素对齐，又实现桶内 0 次 layout/filter 变更
        var mapInfo = ensureDropletRimMap(filterW, filterH, radiusPx);
        var bw = mapInfo ? mapInfo.qw : Math.max(16, Math.round(w));
        var bh = mapInfo ? mapInfo.qh : Math.max(14, Math.round(h));
        if (rec.lastW !== bw) {
            rec.lens.style.width = bw + 'px';
            rec.lastW = bw;
        }
        if (rec.lastH !== bh) {
            rec.lens.style.height = bh + 'px';
            rec.lastH = bh;
        }
        var brx = (radiusPx * bw) / Math.max(1, w);
        var bry = (radiusPx * bh) / Math.max(1, h);
        var rKey = Math.round(brx * 5) + ':' + Math.round(bry * 5);
        if (rec.lastR !== rKey) {
            rec.lens.style.borderRadius = brx.toFixed(1) + 'px / ' + bry.toFixed(1) + 'px';
            rec.lastR = rKey;
        }
        var fid = ensureDropletRimFilter(bw, bh, radiusPx, rec, track.id === 'mainNav');
        if (fid) {
            if (rec.filterId !== fid) {
                rec.viewport.style.filter = 'url(#' + fid + ')';
                rec.viewport.classList.remove('is-css-prism-fallback');
                rec.filterId = fid;
            }
        }
        else {
            if (rec.filterId !== 'css-fallback') {
                rec.viewport.style.filter = '';
                rec.viewport.classList.add('is-css-prism-fallback');
                rec.filterId = 'css-fallback';
            }
        }
        var cx = x + w * 0.5;
        var cy = y + h * 0.5;
        var effSx = (w * sx) / bw;
        var effSy = (h * sy) / bh;
        var lx = cx - bw * 0.5;
        var ly = cy - bh * 0.5;
        var nextLensTf = 'translate3d(' +
            lx.toFixed(2) +
            'px,' +
            ly.toFixed(2) +
            'px,0) scale(' +
            effSx.toFixed(4) +
            ',' +
            effSy.toFixed(4) +
            ')' +
            (Math.abs(skewDeg) >= 0.02 ? ' skewX(' + skewDeg.toFixed(2) + 'deg)' : '');
        if (rec.lastLensTf !== nextLensTf) {
            rec.lastLensTf = nextLensTf;
            rec.lens.style.transform = nextLensTf;
        }
        // 中心锚定等比凸透镜微放大 (最高 1.055x) 并精确抵消桶缩放与果冻弹性形变/倾角
        var mag = 1 + 0.055 * Math.max(0, Math.min(1, lift));
        var invSx = mag / effSx;
        var invSy = mag / effSy;
        var txScene = bw * 0.5 - invSx * cx;
        var tyScene = bh * 0.5 - invSy * cy;
        var nextSceneTf = (Math.abs(skewDeg) >= 0.02 ? 'skewX(' + (-skewDeg).toFixed(2) + 'deg) ' : '') +
            'translate3d(' +
            txScene.toFixed(2) +
            'px,' +
            tyScene.toFixed(2) +
            'px,0) scale(' +
            invSx.toFixed(4) +
            ',' +
            invSy.toFixed(4) +
            ')';
        if (rec.lastSceneTf !== nextSceneTf) {
            rec.lastSceneTf = nextSceneTf;
            rec.scene.style.transform = nextSceneTf;
        }
        if (!rec.isLiveClass) {
            rec.isLiveClass = true;
            rec.lens.classList.add('is-live');
            if (track.classList && track.classList.add)
                track.classList.add('is-rim-lens-active');
        }
        // 纯内存 AABB 碰撞检测（0 DOM layout 读取）更新胶囊圆角 XOR 镂空坐标
        var visW = w * sx;
        var visH = h * sy;
        var visX = cx - visW * 0.5;
        var visY = cy - visH * 0.5;
        var visR = radiusPx * Math.min(sx, sy);
        var cutVar = getDropletCutoutSvgVar(visW, visH, visR);
        if (rec.cutoutVar !== cutVar && track.style && track.style.setProperty) {
            track.style.setProperty('--lg-cutout-svg', cutVar);
            rec.cutoutVar = cutVar;
        }
        maskGlassItems(rec, visX, visY, visW, visH);
    }
    setupDropletLens = function (settings, options) {
        env = settings;
        opts = options;
        ({ ensureDropletRimMap, createDropletPrismFilterNode } = createDropletFilters({
            SVG_NS,
            opts,
            dropletRimMapCache,
            generateDropletSquircleRimMapUrl,
            computeDropletRimTripletScales,
        }));
        bindNavigationLens(env, opts, ensureDropletRimMap);
        // 空闲时间片分批预热二级菜单全宽分段桶（96px ~ 480px）与侧边栏尺寸桶，确保任意二级标签首次滑动 0ms 零贴图编码卡顿
        if (typeof setTimeout === 'function' && glassLensEnabled(env) && !env.isLowPowerHardware) {
            var PREWARM_BUCKETS = [
                [96, 32, 16],
                [120, 32, 16],
                [144, 32, 16],
                [216, 32, 12],
                [216, 40, 20],
                [168, 32, 16],
                [192, 32, 16],
                [216, 32, 16],
                [240, 32, 16],
                [288, 32, 16],
                [336, 32, 16],
                [384, 32, 16],
                [480, 32, 16],
            ];
            var prewarmIdx = 0;
            var pumpPrewarmSlice = function () {
                try {
                    if (document.hidden || !glassLensEnabled(env))
                        return;
                    var end = Math.min(PREWARM_BUCKETS.length, prewarmIdx + 3);
                    for (; prewarmIdx < end; prewarmIdx++) {
                        var bk = PREWARM_BUCKETS[prewarmIdx];
                        ensureDropletRimMap(bk[0], bk[1], bk[2]);
                    }
                    if (prewarmIdx < PREWARM_BUCKETS.length) {
                        setTimeout(pumpPrewarmSlice, 22);
                    }
                }
                catch (e) {
                    globalThis.noteFallback?.('liquid-glass:fallback:pumpPrewarmSlice.isGoogleDarkTheme');
                }
            };
            setTimeout(pumpPrewarmSlice, 120);
        }
        window.__lgSyncDropletLens = syncDropletTextLens;
        window.__lgDropletTextOptics = {
            sync: syncDropletTextLens,
            ensureFilter: ensureDropletRimFilter,
            computeScales: computeDropletRimTripletScales,
            generateRimMapUrl: generateDropletSquircleRimMapUrl,
            getTrackRecord: function (track) {
                return dropletTrackLensMap.get(track) || null;
            },
        };
        return refreshDropletRimFilterScales;
    };
}
function cloneDropletVisualSubtree(node) {
    if (!node)
        return null;
    if (node.nodeType === 3) {
        return typeof document.createTextNode === 'function'
            ? document.createTextNode(node.textContent || '')
            : null;
    }
    if (node.nodeType && node.nodeType !== 1)
        return null;
    const element = node;
    let rawTag = String(element.tagName || '').toLowerCase();
    if (!rawTag)
        return null;
    if (rawTag === 'svg' || element.namespaceURI === SVG_NS) {
        if (typeof node.cloneNode !== 'function')
            return null;
        try {
            var svgClone = node.cloneNode(true);
            if (svgClone && typeof svgClone.removeAttribute === 'function')
                svgClone.removeAttribute('id');
            if (svgClone && typeof svgClone.querySelectorAll === 'function') {
                svgClone.querySelectorAll('[id]').forEach(function (n) {
                    n.removeAttribute('id');
                });
            }
            return svgClone;
        }
        catch (e) {
            return null;
        }
    }
    if (element.classList &&
        element.classList.contains &&
        (element.classList.contains('ms-check-dot') || element.classList.contains('sidebar-drawer-dot')))
        return null;
    let outTag = rawTag === 'strong' || rawTag === 'small' || rawTag === 'em' || rawTag === 'b' || rawTag === 'div'
        ? rawTag
        : 'span';
    let el = document.createElement(outTag);
    if (element.classList && element.classList.contains) {
        for (var ci = 0; ci < SAFE_VISUAL_CHILD_CLASSES.length; ci++) {
            var sc = SAFE_VISUAL_CHILD_CLASSES[ci];
            if (element.classList.contains(sc))
                el.classList.add(sc);
        }
    }
    let cNodes = node.childNodes;
    if (cNodes && cNodes.length > 0) {
        for (var i = 0; i < cNodes.length; i++) {
            var sub = cloneDropletVisualSubtree(cNodes[i]);
            if (sub && el.appendChild)
                el.appendChild(sub);
        }
    }
    else if (element.children && element.children.length > 0) {
        for (var j = 0; j < element.children.length; j++) {
            var subEl = cloneDropletVisualSubtree(element.children[j]);
            if (subEl && el.appendChild)
                el.appendChild(subEl);
        }
    }
    else if (node.textContent) {
        el.textContent = node.textContent;
    }
    return el;
}
function resolveOffsetWithinTrack(el, track) {
    let x = 0;
    let y = 0;
    let cur = el;
    let guard = 0;
    while (cur && cur !== track && guard < 8) {
        x += Number(cur.offsetLeft) || 0;
        y += Number(cur.offsetTop) || 0;
        var nextParent = cur.offsetParent;
        if (!nextParent ||
            !track ||
            (typeof track.contains === 'function' && nextParent !== track && !track.contains(nextParent))) {
            break;
        }
        cur = nextParent;
        guard += 1;
    }
    return { x: x, y: y };
}
function measureAndRebuildDropletScene(scene, items, track) {
    if (!scene)
        return { count: 0, boxes: [] };
    if (typeof scene.replaceChildren === 'function')
        scene.replaceChildren();
    else
        scene.innerHTML = '';
    let boxes = [];
    for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (!it ||
            it.hidden ||
            (it.style && it.style.display === 'none') ||
            (it.classList &&
                it.classList.contains('nav-item') &&
                it.closest &&
                it.closest('.nav-module-group.is-collapsed')))
            continue;
        var relPos = resolveOffsetWithinTrack(it, track);
        var ix = relPos.x;
        var iy = relPos.y;
        var iw = Number(it.offsetWidth) || 0;
        var ih = Number(it.offsetHeight) || 0;
        if (iw <= 0 || ih <= 0)
            continue;
        boxes.push({ el: it, x: ix, y: iy, w: iw, h: ih, cx: '', cy: '', cw: '', ch: '' });
        var clone = document.createElement('span');
        clone.className = 'lg-droplet-item';
        if (it.classList && it.classList.contains) {
            if (it.classList.contains('nav-item'))
                clone.classList.add('lg-di-nav');
            else if (it.classList.contains('nav-label'))
                clone.classList.add('lg-di-nav-label');
            else if (it.classList.contains('ms-effort-pill'))
                clone.classList.add('lg-di-effort');
            else if (it.classList.contains('sidebar-drawer-tab'))
                clone.classList.add('lg-di-drawer');
            else if (it.classList.contains('sess-filter-tab') || it.classList.contains('v2-op-tab')) {
                clone.classList.add('lg-di-seg');
                clone.classList.add('lg-di-sess');
            }
            else if ((it.dataset && it.dataset.obMode) ||
                (typeof it.hasAttribute === 'function' && it.hasAttribute('data-ob-mode'))) {
                clone.classList.add('lg-di-seg');
                clone.classList.add('lg-di-ob');
            }
            else
                clone.classList.add('lg-di-seg');
        }
        clone.style.left = ix + 'px';
        clone.style.top = iy + 'px';
        clone.style.width = iw + 'px';
        clone.style.height = ih + 'px';
        var cNodes = it.childNodes;
        var appended = false;
        if (cNodes && cNodes.length > 0) {
            for (var k = 0; k < cNodes.length; k++) {
                var ch = cloneDropletVisualSubtree(cNodes[k]);
                if (ch && clone.appendChild) {
                    clone.appendChild(ch);
                    appended = true;
                }
            }
        }
        else if (it.children && it.children.length > 0) {
            for (var m = 0; m < it.children.length; m++) {
                var ch2 = cloneDropletVisualSubtree(it.children[m]);
                if (ch2 && clone.appendChild) {
                    clone.appendChild(ch2);
                    appended = true;
                }
            }
        }
        if (!appended && it.textContent) {
            clone.textContent = it.textContent;
        }
        scene.appendChild(clone);
    }
    return { count: boxes.length, boxes: boxes };
}
// ── 控制中心竖向粗胶囊滑块（.cc-vslider）1:1 跟手拖拽与数值柱高同步 ──
