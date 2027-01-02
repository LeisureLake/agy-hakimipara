function opsNode(id) {
    return document.getElementById(id);
}
function createOpsServices() {
    const escHtml = (s) => String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    const safeApi = (url, method = 'GET', body) => {
        if (typeof api === 'function')
            return api(url, method, body);
        const opts = { method, headers: {} };
        if (body !== undefined) {
            opts.headers['content-type'] = 'application/json';
            opts.body = JSON.stringify(body);
        }
        return fetch(url, opts).then((r) => r.json());
    };
    const notify = (msg) => {
        if (typeof showConsoleToast === 'function')
            showConsoleToast(msg);
    };
    return { escHtml, safeApi, notify };
}
// Reuse one control set so unsaved edits and reboot progress survive opening
// and closing Appearance. The maintenance panel remains accessible independently.
function attachLiteCard(onMove) {
    const pop = document.querySelector('#bgSettingsPopover');
    const slot = document.querySelector('#ccLiteSlot');
    const card = document.querySelector('#liteRuntimeCard');
    if (!pop || !slot || !card?.parentNode || typeof MutationObserver !== 'function')
        return;
    const anchor = document.createComment('lite-runtime');
    card.before(anchor);
    const place = () => {
        if (pop.hidden)
            anchor.after(card);
        else
            slot.appendChild(card);
        onMove();
    };
    new MutationObserver(place).observe(pop, { attributes: true, attributeFilter: ['hidden'] });
    place();
    return card;
}
// 旧版“极简纯聊”是持久化的侧栏预设，与桥接进程的运行模式独立。
function minimalSidebarRecovery() {
    const prefs = typeof window === 'undefined' ? null : window.__catSidebarPrefs;
    const logic = globalThis.SidebarNavLogic;
    if (!prefs || !logic)
        return;
    const { hiddenViews = [], disabledFeatures = [] } = prefs.get();
    const keep = logic.MINIMAL_SIDEBAR_VISIBLE_VIEWS;
    const builtin = new Set(logic.BUILTIN_SIDEBAR_ITEMS.map(item => item.id));
    const hidden = new Set(hiddenViews);
    if (!Array.from(builtin).every(id => hidden.has(id) !== keep.includes(id)))
        return;
    const remaining = hiddenViews.filter(id => !builtin.has(id) || disabledFeatures.includes(id));
    if (remaining.length < hiddenViews.length) {
        return () => prefs.setHiddenAndDisabled(remaining, disabledFeatures, null);
    }
}
function bindLiteMode({ safeApi }) {
    if (typeof document.querySelector !== 'function')
        return;
    const field = document.querySelector('#liteRuntime');
    const status = document.querySelector('#liteRuntimeState');
    const save = document.querySelector('#liteRuntimeSave');
    const restart = document.querySelector('#liteRuntimeRestart');
    const reload = document.querySelector('#liteRuntimeReload');
    if (!field || !status || !save || !restart || !reload)
        return;
    let card;
    const endpoint = '/api/system/lite-runtime';
    const compact = () => card?.parentElement?.id === 'ccLiteSlot';
    const label = (lite) => lite ? (compact() ? '极简模式' : '轻量模式') : '完整模式';
    let saved = false;
    let active = false;
    let dirty = false;
    const configureReload = (allowRestore) => {
        const restore = allowRestore && minimalSidebarRecovery();
        reload.textContent = restore ? '恢复侧栏' : '重新读取';
        reload.title = restore ? '显示内置菜单，保留已关闭的功能和插件偏好' : '';
        reload.onclick = restore ? () => minimalSidebarRecovery()?.() : () => void run('reload');
        return restore ? '侧栏仍精简' : '切换后需重启';
    };
    const paint = () => {
        const pending = active !== saved;
        card?.classList.toggle('lite-pending', dirty || pending);
        restart.textContent = compact() ? '重启生效' : '保存并重启桥接';
        const hint = configureReload(compact() && !dirty && !pending && !active);
        const current = '当前为' + label(active);
        const message = dirty ? '选择尚未保存' : pending ? '已保存' + label(saved) : hint;
        status.textContent = current + '，' + message + (pending && !compact() ? '，重启后生效' : '');
        field.title = compact() ? '自动保存，重启后生效。极简模式暂停桌宠、扩展及非 QQ 后台服务。' : '';
    };
    card = attachLiteCard(() => {
        if (!reload.disabled && !field.disabled)
            paint();
    });
    const render = (mode) => {
        if (!mode.ok || typeof mode.active !== 'boolean' || typeof mode.saved !== 'boolean') {
            throw Error(mode.error || '无法读取桥接运行状态');
        }
        field.checked = saved = mode.saved;
        active = mode.active;
        if (typeof window !== 'undefined')
            window.__catSidebarPrefs?.setRuntimeLite?.(active);
        dirty = false;
        paint();
    };
    const waitForBoot = async (previous) => {
        const deadline = Date.now() + 30000;
        while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 900));
            const fresh = await safeApi(endpoint).catch(() => null);
            if (fresh?.ok && fresh.bootId && fresh.bootId !== previous.bootId) {
                render(fresh);
                if (field.checked !== previous.saved || fresh.active !== previous.saved || fresh.pending)
                    throw Error('重连后模式不符，请核对配置');
                return;
            }
        }
        throw Error('未确认新进程上线，请检查桥接日志或手动启动后重新读取');
    };
    const run = async (action) => {
        if (reload.disabled)
            return;
        reload.disabled = field.disabled = save.disabled = restart.disabled = true;
        const requested = field.checked;
        const needsWrite = action !== 'reload' && (dirty || action === 'save');
        card?.classList.remove('lite-error');
        status.textContent = needsWrite ? '正在保存…' : '正在核对运行状态…';
        let loaded = false;
        try {
            const mode = needsWrite ? await safeApi(endpoint, 'POST', { liteRuntime: requested }) :
                await safeApi(endpoint);
            render(mode);
            if (action !== 'reload' && mode.saved !== requested)
                throw Error('已保存的模式与选择不符');
            loaded = true;
            if (action !== 'restart' || active === saved)
                return;
            const response = await safeApi('/api/restart?recycle=1', 'POST', {});
            if (!response.ok)
                throw Error(response.error || '模式已保存，重启失败');
            status.textContent = '已保存，正在等待桥接重启…';
            await waitForBoot(mode);
        }
        catch (e) {
            field.checked = saved;
            dirty = false;
            loaded = false;
            configureReload(false);
            card?.classList.add('lite-error');
            status.textContent = (e instanceof Error ? e.message : '操作失败') + '。请重新读取。';
        }
        finally {
            field.disabled = save.disabled = restart.disabled = !loaded;
            reload.disabled = false;
        }
    };
    field.onchange = () => {
        dirty = field.checked !== saved;
        if (compact() && dirty)
            void run('save');
        else
            paint();
    };
    save.onclick = () => void run('save');
    restart.onclick = async (ev) => {
        const desired = field.checked;
        if (window.__catTouchClicks?.has(ev) && !await uiConfirm('确认保存模式并重启桥接？正在进行的对话可能中断。'))
            return;
        if (field.checked === desired && !restart.disabled)
            await run('restart');
    };
    if (typeof window !== 'undefined')
        window.addEventListener?.('cat:sidebar-visibility-changed', () => {
            if (compact() && !reload.disabled && !field.disabled)
                paint();
        });
    void run('reload');
}
function bindMarketLightbox(load) {
    let generation = 0;
    let current;
    window.__catCloseMarketLightbox = () => {
        generation++;
        current?.close();
    };
    document.addEventListener?.('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ')
            return;
        const image = event.target?.closest?.('img[data-mkt-expand]');
        if (!image)
            return;
        event.preventDefault();
        if (!event.repeat)
            image.click();
    });
    document.addEventListener?.('click', async (event) => {
        const button = event.target?.closest?.('[data-mkt-expand]');
        if (!button)
            return;
        const source = button.tagName === 'IMG' ? button : button.querySelector('img');
        if (!source || current?.open)
            return;
        const ticket = ++generation;
        if (source.dataset.mktPreview)
            await load(source);
        if (ticket !== generation || !source.isConnected || !source.naturalWidth)
            return;
        const src = source.currentSrc || source.src;
        if (!/^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(src) && !isMarketPreviewImage(src))
            return;
        const dialog = document.createElement('dialog');
        current = dialog;
        dialog.className = 'market-lightbox';
        dialog.setAttribute('aria-label', source.alt || '预览大图');
        const image = document.createElement('img');
        image.alt = source.alt;
        image.referrerPolicy = 'no-referrer';
        image.src = src;
        const close = document.createElement('button');
        close.type = 'button';
        close.textContent = '关闭';
        close.onclick = () => dialog.close();
        dialog.onclick = (e) => { if (e.target === dialog || e.target === image)
            dialog.close(); };
        dialog.onkeydown = (e) => {
            if (e.key === 'Escape')
                e.stopPropagation();
            if (e.key === 'Tab') {
                e.preventDefault();
                close.focus();
            }
        };
        dialog.onclose = () => {
            dialog.remove();
            if (current === dialog)
                current = undefined;
            if (ticket === generation && button.isConnected)
                button.focus({ preventScroll: true });
        };
        dialog.append(image, close);
        document.body.append(dialog);
        dialog.showModal();
    });
}
function bindMarketImages() {
    // 包内图片使用控制台的鉴权与分块传输，避免把令牌或文件路径拼入 img.src。
    const marketImageRequests = new Map();
    const loading = new WeakMap();
    function loadMarketImage(img) {
        const pending = loading.get(img);
        if (pending)
            return pending;
        const url = img.dataset.mktPreview;
        if (!url || !MARKET_LOCAL_IMAGE.test(url))
            return Promise.resolve();
        // 预览与点击共享下载、解码过程。失败时保留本地标识供再次点击。
        const task = fetchPreview(img, url).finally(() => loading.delete(img));
        loading.set(img, task);
        return task;
    }
    async function fetchPreview(img, url) {
        try {
            let pending = marketImageRequests.get(url);
            if (!pending) {
                pending = window.__catFetchChunkedImageDataUrl(url).finally(() => marketImageRequests.delete(url));
                marketImageRequests.set(url, pending);
            }
            const result = await pending;
            if (!img.isConnected)
                return;
            if (result?.ok && /^data:image\/(?:png|jpeg|webp|gif);base64,/.test(result.dataUrl)) {
                img.src = result.dataUrl;
                img.loading = 'eager';
                await img.decode?.();
                delete img.dataset.mktPreview;
                return;
            }
        }
        catch {
            globalThis.noteFallback?.('ops-hub:fallback:loadMarketImage.finally');
        }
        if (img.classList.contains('market-custom-icon-img'))
            img.remove();
    }
    bindMarketLightbox(loadMarketImage);
    window.__catLoadMarketImages = (root) => {
        root.__marketImageObserver?.disconnect();
        const images = root.querySelectorAll?.('img[data-mkt-preview]');
        if (!images?.length)
            return;
        if (typeof IntersectionObserver !== 'function') {
            images.forEach(loadMarketImage);
            return;
        }
        const observer = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                if (!entry.isIntersecting)
                    continue;
                observer.unobserve(entry.target);
                void loadMarketImage(entry.target);
            }
        }, { rootMargin: '160px' });
        root.__marketImageObserver = observer;
        images.forEach((img) => observer.observe(img));
    };
    // 自定义图标解码或网络失败时移除图片，显示旁边已有的内置 SVG。
    document.addEventListener('error', (event) => {
        if (event.target?.matches?.('img.market-custom-icon-img'))
            event.target.remove();
    }, true);
}
// ── 5. Mac App Store 插件详情右侧抽屉（从 market.js 抽离，保持主模块轻量） ──
class OpsMarketDetails {
    services;
    constructor(services) {
        this.services = services;
    }
    activeMktDetailId = '';
    mktDetailHideTimer = null;
    mktFullDetailId = '';
    mktSavedScrollY = 0;
    closeMktFullDetailPage() {
        if (!this.mktFullDetailId)
            return;
        window.__catCloseMarketLightbox?.();
        this.mktFullDetailId = '';
        const page = opsNode('marketDetailPage');
        const body = opsNode('marketBody');
        const head = document.querySelector('#section-market > .market-page-head');
        if (page) {
            page.classList.remove('is-open');
            page.hidden = true;
        }
        if (body)
            body.hidden = false;
        if (head)
            head.hidden = false;
        if (typeof window !== 'undefined' && this.mktSavedScrollY > 0) {
            const y = this.mktSavedScrollY;
            this.mktSavedScrollY = 0;
            requestAnimationFrame(() => window.scrollTo?.({ top: y, behavior: 'instant' }));
        }
    }
    closeMktDetailDrawer = () => {
        window.__catCloseMarketLightbox?.();
        this.activeMktDetailId = '';
        const drawer = opsNode('marketDetailDrawer');
        const backdrop = opsNode('marketDetailBackdrop');
        if (!drawer)
            return;
        drawer.classList.remove('is-open');
        backdrop?.classList.remove('is-open');
        clearTimeout(this.mktDetailHideTimer ?? undefined);
        this.mktDetailHideTimer = setTimeout(() => {
            if (!this.activeMktDetailId && drawer)
                drawer.hidden = true;
        }, 240);
    };
    ensureMktDetailDrawerDom() {
        if (!document.body)
            return null;
        let drawer = opsNode('marketDetailDrawer');
        let backdrop = opsNode('marketDetailBackdrop');
        if (drawer && backdrop)
            return { drawer, backdrop };
        backdrop = document.createElement('div');
        backdrop.id = 'marketDetailBackdrop';
        backdrop.className = 'sess-drawer-backdrop';
        backdrop.addEventListener('click', this.closeMktDetailDrawer);
        drawer = document.createElement('aside');
        drawer.id = 'marketDetailDrawer';
        drawer.className = 'sess-drawer market-detail-drawer is-wide';
        drawer.setAttribute('role', 'dialog');
        drawer.setAttribute('aria-modal', 'true');
        drawer.setAttribute('aria-labelledby', 'mktDetailTitle');
        drawer.hidden = true;
        drawer.innerHTML =
            '<div class="sess-drawer-head"><div style="min-width:0;flex:1"><h3 id="mktDetailTitle" style="margin:0 0 2px;font-size:16px">插件详情</h3><div class="meta" id="mktDetailSub">—</div></div><div class="market-drawer-head-ops"><button type="button" class="small market-drawer-expand-btn" id="mktDetailExpandBtn" title="展开为全宽详情大屏"><svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg><span>全屏查看</span></button><button type="button" class="icon-button sess-drawer-close" id="mktDetailCloseBtn" aria-label="关闭插件详情"><svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button></div></div><div class="sess-drawer-body" id="mktDetailBody"></div>';
        document.body.append(backdrop, drawer);
        drawer.querySelector('#mktDetailCloseBtn')?.addEventListener('click', this.closeMktDetailDrawer);
        drawer.querySelector('#mktDetailExpandBtn')?.addEventListener('click', () => {
            const targetId = this.activeMktDetailId;
            const isLoc = drawer.dataset.mktIsLocal === '1';
            if (targetId)
                this.openMktFullDetailPage(targetId, { isLocal: isLoc });
        });
        drawer.addEventListener('click', (ev) => {
            const target = ev?.target;
            if (!target)
                return;
            if (target.closest?.('[data-mkt-expand-full]')) {
                const targetId = this.activeMktDetailId;
                const isLoc = drawer.dataset.mktIsLocal === '1';
                if (targetId)
                    this.openMktFullDetailPage(targetId, { isLocal: isLoc });
                return;
            }
            this.handleAction(target, false);
        });
        document.addEventListener('keydown', (ev) => {
            if (ev.key === 'Escape') {
                if (this.activeMktDetailId)
                    this.closeMktDetailDrawer();
                else if (this.mktFullDetailId)
                    this.closeMktFullDetailPage();
            }
        });
        return { drawer, backdrop };
    }
    ensureMktFullPageDom() {
        const section = opsNode('section-market');
        if (!section)
            return null;
        let page = opsNode('marketDetailPage');
        if (page)
            return page;
        page = document.createElement('div');
        page.id = 'marketDetailPage';
        page.className = 'market-detail-page';
        page.hidden = true;
        section.appendChild(page);
        page.addEventListener('click', (ev) => {
            const target = ev?.target;
            if (!target)
                return;
            if (target.closest?.('[data-mkt-detail-back]')) {
                this.closeMktFullDetailPage();
                return;
            }
            this.handleAction(target, true);
        });
        opsNode('marketMainTabs')?.addEventListener('click', () => {
            if (this.mktFullDetailId)
                this.closeMktFullDetailPage();
        });
        return page;
    }
    handleAction(target, fullPage) {
        const { notify, safeApi } = this.services;
        const close = () => (fullPage ? this.closeMktFullDetailPage() : this.closeMktDetailDrawer());
        const currentId = () => (fullPage ? this.mktFullDetailId : this.activeMktDetailId);
        const open = (id) => fullPage ? this.openMktFullDetailPage(id) : window.__catOpenMarketDetailDrawer?.(id);
        const copyEl = target.closest?.('[data-mkt-copy-cmd]');
        if (copyEl?.dataset?.mktCopyCmd) {
            const txt = copyEl.dataset.mktCopyCmd;
            if (navigator?.clipboard?.writeText) {
                void navigator.clipboard
                    .writeText(txt)
                    .then(() => notify(`已复制触发词：${txt}`))
                    .catch(() => notify(`触发词：${txt}`));
            }
            else {
                notify(`触发词：${txt}`);
            }
            return;
        }
        const related = target.closest?.('[data-mkt-jump-detail]');
        if (related?.dataset?.mktJumpDetail) {
            open(related.dataset.mktJumpDetail);
            return;
        }
        const actBtn = target.closest?.('[data-mkt-install],[data-mkt-open-capsule],[data-mkt-toggle],[data-mkt-publish],[data-mkt-remove-local]');
        if (!actBtn)
            return;
        if (actBtn.dataset.mktOpenCapsule && typeof setConsolePage === 'function') {
            close();
            setConsolePage(actBtn.dataset.mktOpenCapsule, { focus: true });
            return;
        }
        if (actBtn.dataset.mktInstall && typeof installMarketExtension === 'function') {
            void installMarketExtension(actBtn.dataset.mktInstall).then(() => {
                const current = currentId();
                if (current)
                    open(current);
            });
            return;
        }
        if (actBtn.dataset.mktPublish && typeof openModPublishModal === 'function') {
            close();
            void openModPublishModal(actBtn.dataset.mktPublish);
            return;
        }
        if (actBtn.dataset.mktRemoveLocal && typeof uninstallMarketExtension === 'function') {
            close();
            void uninstallMarketExtension(actBtn.dataset.mktRemoveLocal, { allowLocal: true });
            return;
        }
        if (actBtn.dataset.mktToggle) {
            const id = actBtn.dataset.mktToggle;
            const enabled = actBtn.dataset.next === '1';
            actBtn.disabled = true;
            void safeApi('/api/extensions/toggle', 'POST', { id, enabled })
                .then(async (r) => {
                if (r?.ok) {
                    if (typeof refreshAfterMarketChange === 'function')
                        await refreshAfterMarketChange(r, [id]);
                    notify(`扩展 ${id} 已${enabled ? '启用' : '停用'}`);
                    if (currentId() === id)
                        open(id);
                }
                else {
                    notify(`❌ 操作失败：${r?.error || '未知错误'}`);
                }
            })
                .finally(() => {
                actBtn.disabled = false;
            });
        }
    }
    buildMarketDetailViewData(pluginId, { isLocal = false } = {}) {
        const { escHtml } = this.services;
        if (!pluginId || typeof marketState === 'undefined' || !marketState)
            return null;
        const allItems = Array.isArray(marketState.list) ? marketState.list : [];
        const localExts = Array.isArray(marketState.localExtensions) ? marketState.localExtensions : [];
        const listed = allItems.find((x) => x.id === pluginId);
        const item = !isLocal && listed ? listed : localExts.find((x) => x.id === pluginId) || listed;
        if (!item)
            return null;
        const isLocalOnly = isLocal && localExts.includes(item);
        const id = escHtml(item.id);
        const icon = typeof resolveMarketPluginVisualIcon === 'function'
            ? resolveMarketPluginVisualIcon(isLocalOnly ? { ...item, source: 'local' } : item, isLocalOnly ? 'terminal' : 'puzzle')
            : { key: 'puzzle', svg: '' };
        const tone = typeof resolveMarketIconTone === 'function' ? resolveMarketIconTone(item.id) : '0';
        const iconInner = typeof renderMarketIconInner === 'function' ? renderMarketIconInner(item, icon) : icon.svg;
        const caps = Array.isArray(item.capabilityDetails) ? item.capabilityDetails : [];
        const tags = Array.isArray(item.tags) ? item.tags : [];
        const dl = Math.max(0, Number(item.downloads ?? item.stats?.downloads) || 0);
        const installed = isLocalOnly || Boolean(item.installed);
        const enabled = isLocalOnly ? Boolean(item.enabled) : Boolean(item.installedEnabled);
        const sortedByDl = typeof sortMarketItems === 'function' ? sortMarketItems(allItems, 'downloads') : allItems;
        const rankIdx = sortedByDl.findIndex((x) => x.id === item.id);
        const rankNum = rankIdx >= 0 ? rankIdx + 1 : 0;
        const hay = `${item.name || ''} ${item.description || ''} ${tags.join(' ')}`.toLowerCase();
        const isZeroToken = /0-token|零\s*token|零消耗|纯本地/.test(hay);
        const commands = this.marketMenuCommands(item);
        const trigger = this.extractMarketTriggerInfo(item, commands);
        const verDisplay = item.installed || item.version || '1.0.0';
        const actionBtns = [];
        if (!installed && !item.blocked && !item.foreign) {
            actionBtns.push(`<button type="button" class="primary market-detail-cta" data-mkt-install="${id}">获取并安装</button>`);
        }
        else {
            if (!isLocalOnly && item.update) {
                actionBtns.push(`<button type="button" class="primary market-detail-cta" data-mkt-install="${id}">更新至 v${escHtml(item.version)}</button>`);
                actionBtns.push(`<button type="button" class="small" data-mkt-open-capsule="ext:${id}">打开面板</button>`);
            }
            else {
                actionBtns.push(`<button type="button" class="primary market-detail-cta" data-mkt-open-capsule="ext:${id}">${listed?.foreign ? '打开本地版' : '打开面板'}</button>`);
            }
            actionBtns.push(`<button type="button" class="small" data-mkt-toggle="${id}" data-next="${enabled ? '0' : '1'}">${enabled ? '停用' : '启用'}</button>`);
            if (typeof isPublishablePluginItem === 'function' && isPublishablePluginItem(item)) {
                actionBtns.push(`<button type="button" class="small" data-mkt-publish="${id}">提交 MOD</button>`);
            }
            if (isLocalOnly) {
                actionBtns.push(`<button type="button" class="small is-subtle-danger" data-mkt-remove-local="${id}">卸载</button>`);
            }
        }
        const buildMarketRibbons = () => ([
            `<div class="market-ribbon-cell"><span class="market-ribbon-k">排行榜</span><strong class="market-ribbon-v">${rankNum > 0 ? `#${rankNum}` : '新上架'}</strong><span class="market-ribbon-s">${dl > 0 ? `↓ ${dl} 次下载` : escHtml(item.moduleLabel || '商店扩展')}</span></div>`,
            `<div class="market-ribbon-cell"><span class="market-ribbon-k">模型开销</span><strong class="market-ribbon-v${isZeroToken ? ' is-safe' : ''}">${isZeroToken ? '0-Token' : '按需'}</strong><span class="market-ribbon-s">${isZeroToken ? '纯本地省流' : '智能协同'}</span></div>`,
            trigger.cmd
                ? `<button type="button" class="market-ribbon-cell is-clickable" data-mkt-copy-cmd="${escHtml(trigger.cmd)}" title="${escHtml(trigger.usage || trigger.cmd)}"><span class="market-ribbon-k">触发指令</span><strong class="market-ribbon-v is-accent${trigger.cmd.length > 6 ? ' is-compact' : ''}">${escHtml(trigger.cmd)}</strong><span class="market-ribbon-s">点击复制</span></button>`
                : `<div class="market-ribbon-cell"><span class="market-ribbon-k">使用方式</span><strong class="market-ribbon-v">${item.capsuleLabel ? '面板' : '自动'}</strong><span class="market-ribbon-s">${item.capsuleLabel ? '侧边栏直达' : '后台静默运行'}</span></div>`,
            `<div class="market-ribbon-cell"><span class="market-ribbon-k">权限安全</span><strong class="market-ribbon-v${caps.length === 0 ? ' is-safe' : ''}">${caps.length === 0 ? '零风险' : `${caps.length} 项`}</strong><span class="market-ribbon-s">${caps.length === 0 ? '无敏感权限' : '见下方隐私声明'}</span></div>`,
            `<div class="market-ribbon-cell"><span class="market-ribbon-k">开发者</span><strong class="market-ribbon-v is-compact">${escHtml(item.author || '社区作者')}</strong><span class="market-ribbon-s">${escHtml(item.license || 'MIT')} 协议</span></div>`,
            `<div class="market-ribbon-cell"><span class="market-ribbon-k">${listed?.foreign ? (isLocalOnly ? '本地版本' : '商店版本') : '版本'}</span><strong class="market-ribbon-v">v${escHtml(verDisplay)}</strong><span class="market-ribbon-s">${listed?.foreign ? '本地同名' : item.update ? `可升 v${escHtml(item.version)}` : installed ? '已安装' : '最新版本'}</span></div>`,
        ]);
        const ribbonCells = buildMarketRibbons();
        const galleryHtml = this.renderMarketPreview(item, { commands, trigger, tone, tags, isZeroToken });
        const capRows = caps.length
            ? caps
                .map((c) => `<div class="market-detail-cap-card"><span class="market-cap-chip is-${escHtml(c.risk || 'medium')}">${escHtml(c.label || c.id)}</span><span class="meta">${escHtml(c.description || '声明使用该能力')}</span></div>`)
                .join('')
            : '<div class="market-detail-cap-card is-safe-card"><span class="market-cap-chip is-safe">无敏感权限</span><span class="meta">仅在安全沙箱内运行，不读写本地敏感文件，也不发起未声明网络请求。</span></div>';
        const shortSubline = `${item.moduleLabel || '管理与运维'}${item.author ? ` · ${item.author}` : ''}${item.capsuleLabel ? ` · 胶囊：${item.capsuleLabel}` : ''}`;
        return {
            item,
            allItems,
            id,
            icon,
            tone,
            iconInner,
            actionBtns,
            ribbonCells,
            galleryHtml,
            capRows,
            shortSubline,
            localNotice: listed?.foreign ? marketLocalVersionLabel(listed) : '',
        };
    }
    renderDetail(d, drawer = false) {
        const { escHtml } = this.services;
        const expand = drawer ? ' data-mkt-expand-full="1" title="点击展开全宽大屏"' : '';
        return `<header class="market-detail-header">
        <div class="market-detail-appicon${drawer ? ' is-expandable' : ''}"${expand} data-mkt-icon="${escHtml(d.icon.key)}" data-mkt-tone="${d.tone}" aria-hidden="true">${d.iconInner}</div>
        <div class="market-detail-headcopy">
          <h2 class="market-detail-title">${escHtml(d.item.name || d.item.id)}</h2>
          <p class="market-detail-subtitle">${escHtml(d.shortSubline)}</p>
          ${d.localNotice ? `<p class="meta">${escHtml(d.localNotice)}。为保留本地修改，商店不会自动覆盖同名插件。</p>` : ''}
          <div class="market-detail-actions">${d.actionBtns.join('')}</div>
        </div>
      </header>
      <div class="market-info-ribbon" role="list" aria-label="插件核心指标">${d.ribbonCells.join('')}</div>
      <section class="market-detail-section"><h3>效果预览</h3><div class="market-preview-gallery">${d.galleryHtml}</div></section>
      <section class="market-detail-section"><h3>功能简介</h3><p class="market-detail-desc">${escHtml(d.item.description || '暂无详细简介')}</p></section>
      <section class="market-detail-section"><h3>隐私与权限说明</h3><div class="market-detail-cap-grid">${d.capRows}</div></section>`;
    }
    openMktFullDetailPage(pluginId, { isLocal = false } = {}) {
        const { escHtml } = this.services;
        const page = this.ensureMktFullPageDom();
        const d = this.buildMarketDetailViewData(pluginId, { isLocal });
        if (!page || !d)
            return;
        this.closeMktDetailDrawer();
        if (!this.mktFullDetailId) {
            this.mktSavedScrollY =
                typeof window !== 'undefined' ? window.scrollY || document.documentElement?.scrollTop || 0 : 0;
        }
        this.mktFullDetailId = d.item.id;
        const peers = d.allItems.filter((x) => x.id !== d.item.id && x.module === d.item.module).slice(0, 6);
        const peersHtml = peers.length
            ? `<section class="market-detail-section"><h3>同模块更多推荐</h3><div class="market-detail-peers">${peers
                .map((p) => {
                const pIcon = typeof resolveMarketPluginVisualIcon === 'function'
                    ? resolveMarketPluginVisualIcon(p, 'puzzle')
                    : { key: 'puzzle', svg: '' };
                const pTone = typeof resolveMarketIconTone === 'function' ? resolveMarketIconTone(p.id) : '0';
                const pInner = typeof renderMarketIconInner === 'function' ? renderMarketIconInner(p, pIcon) : pIcon.svg;
                return `<div class="market-chart-row" data-mkt-jump-detail="${escHtml(p.id)}"><div class="market-chart-icon" data-mkt-icon="${escHtml(pIcon.key)}" data-mkt-tone="${pTone}" aria-hidden="true">${pInner}</div><div class="market-chart-info"><strong class="market-chart-name">${escHtml(p.name)}</strong><span class="market-chart-sub">${escHtml(p.description || p.moduleLabel || '')}</span></div><button type="button" class="small primary market-get-pill" data-mkt-jump-detail="${escHtml(p.id)}">查看</button></div>`;
            })
                .join('')}</div></section>`
            : '';
        page.innerHTML = `
      <div class="market-detail-topbar">
        <button type="button" class="market-detail-back-btn" data-mkt-detail-back aria-label="返回插件商店">
          <svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>
          <span>插件商店</span>
        </button>
      </div>
      ${this.renderDetail(d)}
      ${peersHtml}`;
        window.__catLoadMarketImages(page);
        const body = opsNode('marketBody');
        const head = document.querySelector('#section-market > .market-page-head');
        if (body)
            body.hidden = true;
        if (head)
            head.hidden = true;
        page.hidden = false;
        requestAnimationFrame(() => {
            page.classList.add('is-open');
            if (typeof window !== 'undefined')
                window.scrollTo?.({ top: 0, behavior: 'instant' });
        });
    }
    openDrawer = (pluginId, { isLocal = false } = {}) => {
        const dom = this.ensureMktDetailDrawerDom();
        const d = this.buildMarketDetailViewData(pluginId, { isLocal });
        if (!dom || !d)
            return;
        this.activeMktDetailId = d.item.id;
        dom.drawer.dataset.mktIsLocal = isLocal ? '1' : '0';
        const titleEl = opsNode('mktDetailTitle');
        const subEl = opsNode('mktDetailSub');
        const bodyEl = opsNode('mktDetailBody');
        if (titleEl)
            titleEl.textContent = d.item.name || d.item.id;
        if (subEl)
            subEl.textContent = `${d.item.moduleLabel || '管理与运维'} · v${d.item.installed || d.item.version || '1.0.0'}${d.item.author ? ` · ${d.item.author}` : ''}`;
        if (bodyEl) {
            bodyEl.innerHTML = `<div class="market-detail-drawer-wrap">
        ${this.renderDetail(d, true)}
      </div>`;
            window.__catLoadMarketImages(bodyEl);
            bodyEl.scrollTop = 0;
        }
        clearTimeout(this.mktDetailHideTimer ?? undefined);
        dom.drawer.hidden = false;
        requestAnimationFrame(() => {
            dom.drawer.classList.add('is-open');
            dom.backdrop.classList.add('is-open');
        });
    };
    marketMenuCommands(item) {
        return Array.isArray(item?.menuCommands)
            ? item.menuCommands.filter((entry) => typeof entry?.cmd === 'string' && entry.cmd.trim()).slice(0, 12)
            : [];
    }
    // 只解析用法后缀。指令本身可能含 /、竖线或括号，方括号内也可以嵌套枚举和说明。
    marketTriggerText(cmd, suffix) {
        const pairs = { '[': ']', '(': ')', '（': '）', '<': '>' };
        const closers = [];
        let requiredStart = -1;
        let full = '', required = '';
        const shortTrigger = () => {
            const short = cmd + required.replace(/\s+/g, ' ').trimEnd();
            return short.length <= 18 ? short : cmd;
        };
        for (let i = 0; i < suffix.length; i++) {
            const ch = suffix[i];
            if (!closers.length && '|｜(（'.includes(ch))
                break;
            if (!closers.length && ch === '-' && /\s/.test(suffix[i - 1]) && /\s/.test(suffix[i + 1]))
                break;
            if (!closers.length && ch === '/') {
                // 「 / 」和「[选项]/别名」分隔用法，<成功>/<失败>、1/2 等参数要原样保留。
                const prev = suffix[i - 1] || '', next = suffix[i + 1] || '';
                if (/\s/.test(prev) && /\s/.test(next))
                    break;
                if ((i === 0 || prev === ']') && /[\p{L}\p{N}_]/u.test(next))
                    break;
                // 缩短 [甲]/[乙] 时，连接符也随可选参数一起移除。
                if (prev === ']' || next === '[') {
                    full += ch;
                    continue;
                }
            }
            if (pairs[ch]) {
                if (!closers.length && ch === '<')
                    requiredStart = i;
                closers.push(pairs[ch]);
            }
            else if ('])）>'.includes(ch)) {
                if (!closers.length)
                    return cmd;
                if (closers.pop() !== ch)
                    return shortTrigger();
                // 只把完整闭合的顶层尖括号参数计入短形式，内部枚举整体保留。
                if (!closers.length && requiredStart >= 0) {
                    required += suffix.slice(requiredStart, i + 1);
                    requiredStart = -1;
                }
            }
            else if (!closers.length)
                required += ch;
            full += ch;
        }
        const first = cmd + full.trimEnd();
        return !closers.length && first.length <= 16 ? first : shortTrigger();
    }
    extractMarketTriggerInfo(item, commands = this.marketMenuCommands(item)) {
        const entry = commands.find((c) => !c.ownerOnly) || commands[0];
        if (entry) {
            const cmd = entry.cmd.trim();
            const usage = typeof entry.usage === 'string' ? entry.usage.trim() : '';
            const display = usage.startsWith(cmd) ? this.marketTriggerText(cmd, usage.slice(cmd.length)) : cmd;
            return {
                cmd: display,
                usage,
                mode: 'chat',
                ownerOnly: Boolean(entry.ownerOnly),
                isSlash: /^[/!]/.test(cmd),
            };
        }
        const desc = String(item?.description || '');
        const cmdMatch = desc.match(/(?:^|[\s（(「『，,、])(\/[\u4e00-\u9fa5a-zA-Z0-9_-]{1,12}|\.[\u4e00-\u9fa5a-zA-Z0-9_-]{1,10})/);
        const kwMatch = desc.match(/[「『]([\u4e00-\u9fa5a-zA-Z0-9_/\s]{2,10})[」』]/);
        const cmd = cmdMatch?.[1] || kwMatch?.[1]?.trim();
        if (cmd)
            return { cmd, mode: 'chat', isSlash: /^[/!]/.test(cmd) };
        return { cmd: '', mode: item?.capsuleLabel ? 'panel' : 'auto' };
    }
    renderMarketPreview(item, { commands, trigger, tone, tags, isZeroToken, }) {
        const { escHtml } = this.services;
        const screenshots = Array.isArray(item.screenshots)
            ? item.screenshots.filter(isMarketPreviewImage).slice(0, 4)
            : [];
        const chat = [];
        for (const msg of Array.isArray(item.previewChat) ? item.previewChat : []) {
            if (msg?.role !== 'user' && msg?.role !== 'bot')
                continue;
            const text = typeof msg.text === 'string' ? msg.text.trim() : '';
            const image = isMarketPreviewImage(msg.image) ? msg.image : '';
            if (text || image)
                chat.push({ role: msg.role, sender: msg.sender, text, image });
            if (chat.length === 6)
                break;
        }
        if (!chat.length && !screenshots.length) {
            const name = item.name || item.id;
            const description = String(item.description || '安装后即可在控制台或群聊中使用。');
            const prompt = trigger.cmd
                ? trigger.isSlash || trigger.ownerOnly
                    ? trigger.cmd
                    : `@哈基米 ${trigger.cmd}`
                : `开启「${name}」试试看`;
            chat.push({ role: 'user', sender: trigger.ownerOnly ? '管理员' : '群友', text: prompt }, {
                role: 'bot',
                text: `已响应「${name}」：${description.slice(0, 88)}${description.length > 88 ? '…' : ''}`,
            });
        }
        const cards = [];
        if (chat.length) {
            const bubbles = chat
                .map(({ role, sender, text, image }) => {
                const label = (typeof sender === 'string' && sender.trim()) || (role === 'user' ? '群友' : '哈基米');
                const picture = image
                    ? `<img class="market-pv-chat-img" loading="lazy" role="button" tabindex="0" data-mkt-expand aria-haspopup="dialog" title="点击查看大图" ${marketImageAttribute(image, escHtml)} alt="${escHtml(label)}发送的图片" referrerpolicy="no-referrer">`
                    : '';
                return `<div class="market-pv-bubble is-${role}"><span class="market-pv-sender">${escHtml(label)}</span><div class="market-pv-msg">${escHtml(text)}${picture}</div></div>`;
            })
                .join('');
            cards.push(`<div class="market-preview-card is-chat" data-mkt-tone="${tone}">
        <div class="market-pv-chrome"><span class="market-pv-dots"><i></i><i></i><i></i></span><span class="market-pv-title">群聊 / 私聊触发预览</span></div>
        <div class="market-pv-chat-stage">${bubbles}</div>
      </div>`);
        }
        screenshots.forEach((src, i) => {
            cards.push(`<button type="button" class="market-preview-shot" data-mkt-expand aria-haspopup="dialog" title="点击查看大图"><img ${marketImageAttribute(src, escHtml)} alt="${escHtml(item.name)} 预览 ${i + 1}" loading="lazy" referrerpolicy="no-referrer"></button>`);
        });
        const tagChips = (tags.length ? tags.slice(0, 5) : [item.moduleLabel || '扩展插件', isZeroToken ? '0-Token' : '一键即用'])
            .map((t) => `<span class="market-pv-tag">${escHtml(t)}</span>`)
            .join('');
        const commandRows = commands
            .slice(0, 5)
            .map(({ cmd, usage, desc, ownerOnly }) => {
            const hint = typeof usage === 'string' ? usage.trim() : '';
            const example = hint && !hint.startsWith(cmd) ? `${cmd} · ${hint}` : hint || cmd;
            return `<li><code>${escHtml(example)}</code>${ownerOnly ? '<span class="market-pv-tag">仅管理员</span>' : ''}${desc ? `<span class="market-pv-command-desc">${escHtml(desc)}</span>` : ''}</li>`;
        })
            .join('');
        cards.push(`<div class="market-preview-card is-panel" data-mkt-tone="${tone}">
      <div class="market-pv-chrome"><span class="market-pv-dots"><i></i><i></i><i></i></span><span class="market-pv-title">控制台挂载与能力概览</span></div>
      <div class="market-pv-panel-stage">
        <div class="market-pv-mount-row"><span class="market-pv-k">挂载位置</span><strong>左侧边栏 → ${escHtml(item.moduleLabel || '管理与运维')}${item.capsuleLabel ? ` → ${escHtml(item.capsuleLabel)}` : ''}</strong></div>
        <div class="market-pv-mount-row"><span class="market-pv-k">插件标识</span><code>${escHtml(item.id)}</code></div>
        <div class="market-pv-mount-row"><span class="market-pv-k">核心标签</span><div class="market-pv-tags">${tagChips}</div></div>
        ${commandRows ? `<div class="market-pv-mount-row"><span class="market-pv-k">常用指令</span><ul class="market-pv-commands">${commandRows}</ul></div>` : ''}
      </div>
    </div>`);
        return cards.join('');
    }
}
/**
 * 控制台运维中心前端交互模块 (public/views/ops-hub.js)
 *
 * 集中驱动：
 * 1. 「为什么没回 / 没画图 / 没发语音」可视化决策追踪卡 + 一键跳转配置
 * 2. 正在执行的后台回合脉冲胶囊（一键中止）+ 实时限流配额进度条（一键清零冷却）
 * 3. 单群 / 单好友一页式抽屉增强（专属模型覆写、分群画风/记忆速览、本群决策轨迹）
 * 4. 设置与维护页：最近 5 次自动配置快照回滚 + 脱敏换机迁移包导出/导入
 * 5. MCP 单文件瘦身：官方反馈二维码按需懒加载
 */
(function initConsoleOpsHub() {
    if (typeof window === 'undefined' || typeof document === 'undefined')
        return;
    const services = createOpsServices();
    if (typeof initOpsPanels === 'function')
        initOpsPanels(services);
    bindLiteMode(services);
    bindMarketImages();
    window.__catOpenMarketDetailDrawer = new OpsMarketDetails(services).openDrawer;
    if (typeof initSidebarGroupCollapse === 'function')
        initSidebarGroupCollapse();
})();
