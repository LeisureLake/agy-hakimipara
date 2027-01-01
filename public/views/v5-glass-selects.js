'use strict';
// ── Auroraqua-UI 冰态果冻自定义下拉升级引擎 (无侵入兼容所有动态/静态 <select>) ──
{
    let activeMenu = null;
    let activeTrigger = null;
    let activeSelect = null;
    const scrollParents = [];
    const selectValueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    function closeAuroraSelectMenu(opts) {
        var closingMenu = activeMenu;
        var closingTrigger = activeTrigger;
        activeMenu = null;
        activeTrigger = null;
        activeSelect = null;
        scrollParents.length = 0;
        if (closingTrigger) {
            closingTrigger.classList.remove('is-open');
            closingTrigger.setAttribute('aria-expanded', 'false');
        }
        if (closingMenu) {
            var popCtrl = window.__lgPopover;
            if (popCtrl && typeof popCtrl.close === 'function') {
                popCtrl.close(closingMenu, closingTrigger, {
                    removeOnFinish: true,
                    immediate: Boolean(opts && opts.immediate),
                });
            }
            else if (closingMenu.parentNode) {
                closingMenu.parentNode.removeChild(closingMenu);
            }
        }
    }
    function syncTriggerFromSelect(selectEl, wrapper, trigger, labelEl) {
        if (!selectEl || !wrapper || !trigger || !labelEl)
            return;
        var idx = selectEl.selectedIndex;
        var opts = selectEl.options || [];
        var opt = idx >= 0 && opts[idx] ? opts[idx] : opts[0] || null;
        labelEl.textContent = opt ? opt.textContent : '请选择…';
        trigger.disabled = Boolean(selectEl.disabled);
        wrapper.hidden = Boolean(selectEl.hidden);
        wrapper.style.display = selectEl.style.display === 'none' ? 'none' : '';
    }
    function positionMenu(trigger, menu) {
        var r = trigger.getBoundingClientRect();
        var vw = window.innerWidth;
        var vh = window.innerHeight;
        var w = Math.max(r.width, 164);
        if (w > vw - 16)
            w = vw - 16;
        var left = Math.min(Math.max(8, r.left), Math.max(8, vw - w - 8));
        menu.style.width = Math.round(w) + 'px';
        menu.style.left = Math.round(left) + 'px';
        var spaceBelow = vh - r.bottom - 10;
        var spaceAbove = r.top - 10;
        var menuH = Math.min(276, menu.scrollHeight || 200);
        if (spaceBelow < Math.min(menuH, 170) && spaceAbove > spaceBelow) {
            menu.style.maxHeight = Math.max(120, Math.min(276, spaceAbove)) + 'px';
            menu.style.top = 'auto';
            menu.style.bottom = Math.round(vh - r.top + 6) + 'px';
            menu.style.transformOrigin = 'bottom center';
        }
        else {
            menu.style.maxHeight = Math.max(120, Math.min(276, spaceBelow)) + 'px';
            menu.style.bottom = 'auto';
            menu.style.top = Math.round(r.bottom + 6) + 'px';
            menu.style.transformOrigin = 'top center';
        }
    }
    function openAuroraSelectMenu(selectEl, trigger, labelEl, wrapper) {
        if (activeTrigger === trigger) {
            closeAuroraSelectMenu();
            return;
        }
        closeAuroraSelectMenu({ immediate: true });
        if (selectEl.disabled)
            return;
        var menu = document.createElement('div');
        menu.className = 'aq-select-menu';
        menu.setAttribute('role', 'listbox');
        function appendOptionBtn(opt) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'aq-select-option' + (opt.selected ? ' is-selected' : '');
            b.disabled = Boolean(opt.disabled);
            b.setAttribute('role', 'option');
            b.setAttribute('aria-selected', opt.selected ? 'true' : 'false');
            b.dataset.optIdx = String(opt.index);
            var txt = document.createElement('span');
            txt.textContent = opt.textContent;
            b.appendChild(txt);
            if (opt.selected) {
                b.insertAdjacentHTML('beforeend', '<svg class="aq-select-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5L6.5 11.5L12.5 4.5"/></svg>');
            }
            b.addEventListener('click', function () {
                if (opt.disabled)
                    return;
                selectEl.selectedIndex = opt.index;
                syncTriggerFromSelect(selectEl, wrapper, trigger, labelEl);
                closeAuroraSelectMenu();
                selectEl.dispatchEvent(new Event('input', { bubbles: true }));
                selectEl.dispatchEvent(new Event('change', { bubbles: true }));
                trigger.focus();
            });
            menu.appendChild(b);
        }
        Array.from(selectEl.children).forEach(function (child) {
            if (child.tagName === 'OPTGROUP') {
                var gl = document.createElement('div');
                gl.className = 'aq-select-group-label';
                gl.textContent = child.label || '';
                menu.appendChild(gl);
                Array.from(child.children).forEach(function (sub) {
                    if (sub.tagName === 'OPTION')
                        appendOptionBtn(sub);
                });
            }
            else if (child.tagName === 'OPTION') {
                appendOptionBtn(child);
            }
        });
        document.body.appendChild(menu);
        positionMenu(wrapper, menu);
        // The press spring moves the button visually. Compare scroll offsets, not transformed bounds.
        for (let element = wrapper; element; element = element.parentElement) {
            scrollParents.push({ element, top: element.scrollTop, left: element.scrollLeft });
        }
        trigger.classList.add('is-open');
        trigger.setAttribute('aria-expanded', 'true');
        activeMenu = menu;
        activeTrigger = trigger;
        activeSelect = selectEl;
        var selBtn = menu.querySelector('.aq-select-option.is-selected');
        if (selBtn)
            menu.scrollTop = Math.max(0, selBtn.offsetTop - (menu.clientHeight - selBtn.offsetHeight) / 2);
    }
    function upgradeAuroraSelect(selectEl) {
        if (!selectEl || selectEl.tagName !== 'SELECT' || selectEl.multiple || selectEl.dataset.aqSkip === '1')
            return;
        if (selectEl.dataset.aqUpgraded === '1') {
            if (typeof selectEl.__aqSync === 'function')
                selectEl.__aqSync();
            return;
        }
        if (!selectEl.parentNode)
            return;
        selectEl.dataset.aqUpgraded = '1';
        var wrapper = document.createElement('div');
        wrapper.className = 'aq-select';
        ['u-flex-1', 'u-flex-1-min180', 'u-flex-1-min220', 'u-flex-2', 'u-w-auto'].forEach(function (cls) {
            if (selectEl.classList && selectEl.classList.contains(cls)) {
                wrapper.classList.add(cls);
            }
        });
        ['width', 'minWidth', 'maxWidth', 'flex', 'flexGrow', 'flexShrink', 'flexBasis'].forEach(function (k) {
            if (selectEl.style[k])
                wrapper.style[k] = selectEl.style[k];
        });
        if (selectEl.style.fontSize) {
            // keep trigger readable
        }
        var trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'aq-select-trigger';
        trigger.setAttribute('aria-haspopup', 'listbox');
        trigger.setAttribute('aria-expanded', 'false');
        var ariaLbl = selectEl.getAttribute('aria-label');
        if (ariaLbl)
            trigger.setAttribute('aria-label', ariaLbl);
        var labelEl = document.createElement('span');
        labelEl.className = 'aq-select-label';
        trigger.appendChild(labelEl);
        if (typeof trigger.insertAdjacentHTML === 'function') {
            trigger.insertAdjacentHTML('beforeend', '<svg class="aq-select-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>');
        }
        else {
            var chev = document.createElement('svg');
            chev.className = 'aq-select-chevron';
            trigger.appendChild(chev);
        }
        if (typeof selectEl.parentNode.insertBefore === 'function') {
            selectEl.parentNode.insertBefore(wrapper, selectEl);
        }
        else if (typeof selectEl.parentNode.prepend === 'function') {
            selectEl.parentNode.prepend(wrapper);
        }
        else {
            selectEl.parentNode.appendChild(wrapper);
        }
        wrapper.appendChild(trigger);
        wrapper.appendChild(selectEl);
        selectEl.classList.add('aq-native-select');
        selectEl.tabIndex = -1;
        var syncFn = function () {
            wrapper.hidden = Boolean(selectEl.hidden);
            syncTriggerFromSelect(selectEl, wrapper, trigger, labelEl);
        };
        selectEl.__aqSync = syncFn;
        syncFn();
        if (selectValueDesc && selectValueDesc.configurable) {
            try {
                Object.defineProperty(selectEl, 'value', {
                    configurable: true,
                    get: function () {
                        return selectValueDesc.get.call(this);
                    },
                    set: function (v) {
                        selectValueDesc.set.call(this, v);
                        syncFn();
                    },
                });
            }
            catch {
                globalThis.noteFallback?.('liquid-glass-enhancers:fallback:upgradeAuroraSelect.defineProperty');
            }
        }
        selectEl.addEventListener('change', syncFn);
        trigger.addEventListener('click', function (ev) {
            ev.stopPropagation();
            openAuroraSelectMenu(selectEl, trigger, labelEl, wrapper);
        });
        trigger.addEventListener('keydown', function (ev) {
            if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                if (activeTrigger !== trigger)
                    openAuroraSelectMenu(selectEl, trigger, labelEl, wrapper);
                else if (activeMenu) {
                    var first = activeMenu.querySelector('.aq-select-option:not(:disabled)');
                    if (first)
                        first.focus();
                }
            }
        });
        var selObs = new MutationObserver(function () {
            syncFn();
            if (activeSelect === selectEl && activeMenu)
                closeAuroraSelectMenu();
        });
        selObs.observe(selectEl, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['disabled', 'hidden', 'style'],
        });
    }
    function scanAuroraSelects(root) {
        var scope = root || document;
        if (!scope.querySelectorAll)
            return;
        scope.querySelectorAll('select').forEach(upgradeAuroraSelect);
    }
    function observeAuroraSelects() {
        document.addEventListener('pointerdown', function (ev) {
            if (!activeMenu)
                return;
            if (activeMenu.contains(ev.target) ||
                (activeTrigger && activeTrigger.contains(ev.target)))
                return;
            closeAuroraSelectMenu();
        });
        document.addEventListener('keydown', function (ev) {
            if (ev.key === 'Escape' && activeMenu) {
                var tr = activeTrigger;
                closeAuroraSelectMenu();
                if (tr)
                    tr.focus();
            }
        });
        window.addEventListener('resize', function () {
            closeAuroraSelectMenu({ immediate: true });
        }, { passive: true });
        document.addEventListener('scroll', function (ev) {
            if (!activeMenu)
                return;
            if (ev.target && activeMenu.contains(ev.target))
                return;
            // A queued notification can arrive after opening, even during a layout change.
            const wrapper = activeTrigger?.parentElement;
            if (wrapper?.isConnected && scrollParents.every(({ element, top, left }) => element.scrollTop === top && element.scrollLeft === left)) {
                positionMenu(wrapper, activeMenu);
                return;
            }
            closeAuroraSelectMenu({ immediate: true });
        }, { capture: true, passive: true });
        scanAuroraSelects(document);
        var scanRaf = 0;
        var rootObs = new MutationObserver(function (mutations) {
            if (scanRaf)
                return;
            var hasSelect = false;
            for (var i = 0; i < mutations.length && !hasSelect; i++) {
                var added = mutations[i].addedNodes;
                if (!added)
                    continue;
                for (var j = 0; j < added.length; j++) {
                    var n = added[j];
                    if (n && n.nodeType === 1) {
                        if (n.tagName === 'SELECT' || (n.querySelector && n.querySelector('select'))) {
                            hasSelect = true;
                            break;
                        }
                    }
                }
            }
            if (!hasSelect)
                return;
            scanRaf = requestAnimationFrame(function () {
                scanRaf = 0;
                scanAuroraSelects(document);
            });
        });
        if (document.body) {
            rootObs.observe(document.body, { childList: true, subtree: true });
        }
        window.upgradeAuroraSelect = upgradeAuroraSelect;
        window.scanAuroraSelects = scanAuroraSelects;
    }
    observeAuroraSelects();
}
