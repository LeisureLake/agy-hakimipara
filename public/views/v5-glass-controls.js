function syncCcVSliderVisual(input) {
    if (!input)
        return;
    var wrap = input.closest ? input.closest('.cc-vslider') : null;
    if (!wrap)
        return;
    var min = Number(input.min);
    if (!Number.isFinite(min))
        min = 0;
    var max = Number(input.max);
    if (!Number.isFinite(max) || max <= min)
        max = 100;
    var val = Number(input.value);
    if (!Number.isFinite(val))
        val = min;
    var pct = Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100));
    if (wrap.style && wrap.style.setProperty) {
        wrap.style.setProperty('--cc-pct', pct.toFixed(2) + '%');
    }
    if (wrap.classList)
        wrap.classList.toggle('is-disabled', Boolean(input.disabled));
}
function initCcVerticalSliders() {
    if (!document.querySelectorAll)
        return;
    var nodes = document.querySelectorAll('.cc-vslider');
    for (var ci = 0; ci < nodes.length; ci++) {
        (function (wrap) {
            if (!wrap || wrap.__ccSliderBound)
                return;
            wrap.__ccSliderBound = true;
            const trackEl = wrap.querySelector('.cc-vslider-track');
            const inputEl = wrap.querySelector('input[type="range"]');
            if (!trackEl || !inputEl)
                return;
            const track = trackEl, input = inputEl;
            try {
                var proto = Object.getPrototypeOf(input);
                var valDesc = (proto && Object.getOwnPropertyDescriptor(proto, 'value')) ||
                    (typeof HTMLInputElement !== 'undefined' &&
                        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value'));
                if (valDesc && typeof valDesc.get === 'function' && typeof valDesc.set === 'function') {
                    Object.defineProperty(input, 'value', {
                        configurable: true,
                        enumerable: true,
                        get: function () {
                            return valDesc.get.call(this);
                        },
                        set: function (v) {
                            valDesc.set.call(this, v);
                            syncCcVSliderVisual(this);
                        },
                    });
                }
                var disDesc = (proto && Object.getOwnPropertyDescriptor(proto, 'disabled')) ||
                    (typeof HTMLInputElement !== 'undefined' &&
                        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'disabled'));
                if (disDesc && typeof disDesc.get === 'function' && typeof disDesc.set === 'function') {
                    Object.defineProperty(input, 'disabled', {
                        configurable: true,
                        enumerable: true,
                        get: function () {
                            return disDesc.get.call(this);
                        },
                        set: function (v) {
                            disDesc.set.call(this, v);
                            syncCcVSliderVisual(this);
                        },
                    });
                }
            }
            catch (e) {
                globalThis.noteFallback?.('liquid-glass:fallback:initCcVerticalSliders.getPrototypeOf');
            }
            syncCcVSliderVisual(input);
            input.addEventListener('input', function () {
                syncCcVSliderVisual(input);
            });
            input.addEventListener('change', function () {
                syncCcVSliderVisual(input);
            });
            var dragging = false;
            function applyClientY(clientY) {
                if (input.disabled)
                    return;
                var r = track.getBoundingClientRect();
                if (!r || r.height <= 4)
                    return;
                var ratio = Math.max(0, Math.min(1, (r.bottom - clientY) / r.height));
                var min = Number(input.min);
                if (!Number.isFinite(min))
                    min = 0;
                var max = Number(input.max);
                if (!Number.isFinite(max) || max <= min)
                    max = 100;
                var step = Number(input.step);
                if (!Number.isFinite(step) || step <= 0)
                    step = 1;
                var raw = min + ratio * (max - min);
                var stepped = Math.round((raw - min) / step) * step + min;
                var decimals = (String(step).split('.')[1] || '').length;
                var clamped = Math.max(min, Math.min(max, Number(stepped.toFixed(decimals))));
                if (String(clamped) !== String(input.value)) {
                    input.value = String(clamped);
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                }
                else {
                    syncCcVSliderVisual(input);
                }
            }
            track.addEventListener('pointerdown', function (ev) {
                if (input.disabled || ev.button === 2)
                    return;
                dragging = true;
                window.__lgRangeDragging = true;
                if (wrap.classList)
                    wrap.classList.add('is-dragging');
                if (track.setPointerCapture && ev.pointerId !== undefined) {
                    try {
                        track.setPointerCapture(ev.pointerId);
                    }
                    catch (e) {
                        globalThis.noteFallback?.('liquid-glass:fallback:initCcVerticalSliders.setPointerCapture');
                    }
                }
                applyClientY(ev.clientY);
                ev.preventDefault();
            });
            track.addEventListener('pointermove', function (ev) {
                if (!dragging)
                    return;
                applyClientY(ev.clientY);
                ev.preventDefault();
            });
            function endDrag(ev) {
                if (!dragging)
                    return;
                dragging = false;
                window.__lgRangeDragging = false;
                if (wrap.classList)
                    wrap.classList.remove('is-dragging');
                if (track.releasePointerCapture && ev && ev.pointerId !== undefined) {
                    try {
                        track.releasePointerCapture(ev.pointerId);
                    }
                    catch (e) {
                        globalThis.noteFallback?.('liquid-glass:cleanup:endDrag.releasePointerCapture');
                    }
                }
                input.dispatchEvent(new Event('change', { bubbles: true }));
            }
            track.addEventListener('pointerup', endDrag);
            track.addEventListener('pointercancel', endDrag);
        })(nodes[ci]);
    }
}
function createPrismFilter(SVG_NS, computeDropletRimTripletScales) {
    function ensureDropletSvgDefsHost() {
        var svg = document.getElementById('lgSvgDefs');
        if (!svg || typeof document.createElementNS !== 'function')
            return null;
        var defs = svg.querySelector ? svg.querySelector('defs') : null;
        if (!defs || (defs.tagName && String(defs.tagName).toLowerCase() !== 'defs')) {
            defs = document.createElementNS(SVG_NS, 'defs');
            if (svg.appendChild)
                svg.appendChild(defs);
        }
        return defs;
    }
    function createDropletPrismFilterNode(fid, pw, ph, mapUrl, achromatic = false) {
        var defs = ensureDropletSvgDefsHost();
        if (!defs || typeof document.createElementNS !== 'function')
            return null;
        var sc = computeDropletRimTripletScales();
        var mk = function (tag, attrs) {
            var n = document.createElementNS(SVG_NS, tag);
            for (var k in attrs) {
                if (Object.prototype.hasOwnProperty.call(attrs, k))
                    n.setAttribute(k, String(attrs[k]));
            }
            return n;
        };
        // 严格采用像素级 userSpaceOnUse 显式宽高（规避 1×1 #lgSvgDefs 视口下 feImage width="100%" 坍缩为 1px 的浏览器规范陷阱）
        var flt = mk('filter', {
            id: fid,
            x: '0',
            y: '0',
            width: String(pw),
            height: String(ph),
            filterUnits: 'userSpaceOnUse',
            primitiveUnits: 'userSpaceOnUse',
            'color-interpolation-filters': 'sRGB',
        });
        var feImg = mk('feImage', {
            x: '0',
            y: '0',
            width: String(pw),
            height: String(ph),
            preserveAspectRatio: 'none',
            result: 'dispMap',
        });
        feImg.setAttribute('href', mapUrl);
        if (typeof feImg.setAttributeNS === 'function')
            feImg.setAttributeNS('http://www.w3.org/1999/xlink', 'href', mapUrl);
        var elG = mk('feDisplacementMap', {
            in: 'SourceGraphic',
            in2: 'dispMap',
            xChannelSelector: 'R',
            yChannelSelector: 'G',
            scale: sc.g.toFixed(2),
            ...(achromatic ? {} : { result: 'dispG' }),
        });
        if (achromatic) {
            // 纯净消色差单通道曲边斯涅尔折射（2 节点极速管线，保留真实凸水滴折射感且零红青色散开销）
            flt.appendChild(feImg);
            flt.appendChild(elG);
            defs.appendChild(flt);
            return {
                id: fid,
                filterEl: flt,
                feImg: feImg,
                elR: null,
                elG: elG,
                elB: null,
                pw: pw,
                ph: ph,
                mapKey: '',
            };
        }
        var elR = mk('feDisplacementMap', {
            in: 'SourceGraphic',
            in2: 'dispMap',
            xChannelSelector: 'R',
            yChannelSelector: 'G',
            scale: sc.r.toFixed(2),
            result: 'dispR',
        });
        var elB = mk('feDisplacementMap', {
            in: 'SourceGraphic',
            in2: 'dispMap',
            xChannelSelector: 'R',
            yChannelSelector: 'G',
            scale: sc.b.toFixed(2),
            result: 'dispB',
        });
        var onlyR = mk('feComposite', { in: 'dispR', in2: 'dispB', operator: 'out', result: 'onlyR' });
        var fringeR = mk('feColorMatrix', {
            in: 'onlyR',
            type: 'matrix',
            values: '0 0 0 0 1  0 0 0 0 0.22  0 0 0 0 0.34  0 0 0 0.96 0',
            result: 'fringeR',
        });
        var onlyB = mk('feComposite', { in: 'dispB', in2: 'dispR', operator: 'out', result: 'onlyB' });
        var fringeB = mk('feColorMatrix', {
            in: 'onlyB',
            type: 'matrix',
            values: '0 0 0 0 0.02  0 0 0 0 0.82  0 0 0 0 1  0 0 0 0.96 0',
            result: 'fringeB',
        });
        var merge = mk('feMerge', {});
        merge.appendChild(mk('feMergeNode', { in: 'fringeR' }));
        merge.appendChild(mk('feMergeNode', { in: 'fringeB' }));
        merge.appendChild(mk('feMergeNode', { in: 'dispG' }));
        flt.appendChild(feImg);
        flt.appendChild(elR);
        flt.appendChild(elG);
        flt.appendChild(elB);
        flt.appendChild(onlyR);
        flt.appendChild(fringeR);
        flt.appendChild(onlyB);
        flt.appendChild(fringeB);
        flt.appendChild(merge);
        defs.appendChild(flt);
        return {
            id: fid,
            filterEl: flt,
            feImg: feImg,
            elR: elR,
            elG: elG,
            elB: elB,
            pw: pw,
            ph: ph,
            mapKey: '',
        };
    }
    return createDropletPrismFilterNode;
}
function createDropletFilters({ SVG_NS, opts, dropletRimMapCache, generateDropletSquircleRimMapUrl, computeDropletRimTripletScales, }) {
    function ensureDropletRimMap(w, h, rPx) {
        // 按 24px × 8px 分桶预热缓存位移贴图 PNG（滑行途中 0ms 零 Canvas toDataURL 编码开销）
        var qw = Math.max(48, Math.min(720, Math.round((Number(w) || 96) / 24) * 24));
        var qh = Math.max(24, Math.min(160, Math.round((Number(h) || 32) / 8) * 8));
        var qr = Math.max(6, Math.min(Math.floor(Math.min(qw, qh) * 0.5), Math.round((Number(rPx) || 14) / 4) * 4));
        var cKey = Math.round(opts.curvature * 20);
        var key = qw + 'x' + qh + 'r' + qr + 'c' + cKey;
        var hit = dropletRimMapCache.get(key);
        if (hit)
            return hit;
        var mapUrl = generateDropletSquircleRimMapUrl(qw, qh, qr, opts.curvature);
        if (!mapUrl)
            return null;
        if (dropletRimMapCache.size >= 48) {
            dropletRimMapCache.delete(dropletRimMapCache.keys().next().value);
        }
        var entry = { key: key, url: mapUrl, qw: qw, qh: qh, qr: qr };
        dropletRimMapCache.set(key, entry);
        return entry;
    }
    return {
        ensureDropletRimMap,
        createDropletPrismFilterNode: createPrismFilter(SVG_NS, computeDropletRimTripletScales),
    };
}
