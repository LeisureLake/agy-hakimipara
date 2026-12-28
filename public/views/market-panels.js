function renderSetupGuideHtml(ext, state) {
    const id = esc(ext.id);
    if (!ext.hasSetupGuide)
        return '';
    if (!ext.enabled || ext.loadFailed) {
        return `<div class="ext-guide-card">
      ${renderMarketEmptyState({ icon: 'shield', title: '扩展尚未就绪', hint: '请先启用扩展并确保加载正常后，再使用交互式环境引导', compact: true })}
    </div>`;
    }
    if (!state || state.loading) {
        return `<div class="ext-guide-card">
      <div class="ext-subpanel-head">
        <strong>${MKT_ICO.compass}初始化与环境检测引导</strong>
        <span class="meta">正在检测运行环境…</span>
      </div>
    </div>`;
    }
    if (state.error) {
        return `<div class="ext-guide-card">
      <div class="ext-subpanel-head">
        <strong>${MKT_ICO.compass}初始化与环境检测引导</strong>
        <button type="button" class="small" data-ext-guide-refresh="${id}">${MKT_ICO.refresh}重试</button>
      </div>
      <div class="meta err u-mt-6">${esc(state.error)}</div>
    </div>`;
    }
    const guide = state.guide;
    if (!guide)
        return '';
    const checksHtml = (guide.checks || [])
        .map((c) => {
        const badgeCls = c.status === 'ok' ? 'g' : c.status === 'warn' ? 'y' : c.status === 'missing' ? 'r' : 'b';
        const badgeTxt = c.status === 'ok' ? '就绪' : c.status === 'warn' ? '可选' : c.status === 'missing' ? '未配置' : '提示';
        const actBtn = c.actionId
            ? `<button type="button" class="small primary" data-ext-guide-action="${id}" data-ext-action-id="${esc(c.actionId)}">${esc(c.actionLabel || '立即配置')}</button>`
            : '';
        return `<div class="ext-guide-check">
      <div class="ext-guide-check-main">
        <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap">
          <span class="pill ${badgeCls}">${badgeTxt}</span>
          <strong>${esc(c.label)}</strong>
        </div>
        ${c.detail ? `<div class="meta">${esc(c.detail)}</div>` : ''}
      </div>
      ${actBtn}
    </div>`;
    })
        .join('');
    const stepsHtml = (guide.steps || [])
        .map((st, idx) => {
        const cmdHtml = st.command
            ? `<div class="ext-guide-cmd"><code>${esc(st.command)}</code><button type="button" class="small" data-ext-guide-copy="${esc(st.command)}">复制</button></div>`
            : '';
        const actBtn = st.actionId
            ? `<button type="button" class="small primary" data-ext-guide-action="${id}" data-ext-action-id="${esc(st.actionId)}">${esc(st.actionLabel || '一键执行')}</button>`
            : '';
        const linkBtn = st.url
            ? `<a class="small ext-guide-extlink" href="${esc(st.url)}" target="_blank" rel="noopener noreferrer">${esc(st.urlLabel || '查看文档')} ↗</a>`
            : '';
        return `<div class="ext-guide-step">
      <div class="ext-guide-step-title"><span class="ext-guide-num">${idx + 1}</span><span>${esc(st.title || `步骤 ${idx + 1}`)}</span></div>
      ${st.detail ? `<div class="meta">${esc(st.detail)}</div>` : ''}
      ${cmdHtml}
      ${actBtn || linkBtn ? `<div class="row" style="gap:8px;flex-wrap:wrap;margin-top:4px">${actBtn}${linkBtn}</div>` : ''}
    </div>`;
    })
        .join('');
    const linksHtml = (guide.links || []).length > 0
        ? `<div class="ext-guide-links">${guide
            .links.map((lk) => `<a class="pill b" href="${esc(lk.url)}" target="_blank" rel="noopener noreferrer">${esc(lk.label)}${lk.license ? ` (${esc(lk.license)})` : ''} ↗</a>`)
            .join('')}</div>`
        : '';
    const panelHtml = guide.panelAction
        ? `<div class="ext-subpanel u-mt-8">
      <div class="ext-subpanel-head">
        <strong>${MKT_ICO.puzzle}${esc(guide.panelTitle || ext.name || id)}</strong>
        <button type="button" class="small" data-ext-panel-refresh="${id}" data-ext-panel-action="${esc(guide.panelAction)}">${MKT_ICO.refresh}刷新面板</button>
      </div>
      <div data-ext-panel-host="${id}" data-ext-panel-action="${esc(guide.panelAction)}" data-ext-panel-height="${Number(guide.panelHeight) || 740}">
        <div class="meta">正在加载插件交互面板…</div>
      </div>
    </div>`
        : '';
    return `<div class="ext-guide-card">
    <div class="ext-subpanel-head">
      <strong>${MKT_ICO.compass}${esc(guide.title || '初始化引导')}</strong>
      <button type="button" class="small" data-ext-guide-refresh="${id}">${MKT_ICO.refresh}刷新检测</button>
    </div>
    ${guide.summary ? `<div class="meta">${esc(guide.summary)}</div>` : ''}
    ${guide.notice ? `<div class="ext-guide-notice">${esc(guide.notice)}</div>` : ''}
    ${panelHtml}
    ${checksHtml ? `<div class="ext-guide-checks">${checksHtml}</div>` : ''}
    ${stepsHtml ? `<div class="ext-guide-steps">${stepsHtml}</div>` : ''}
    ${linksHtml}
    <div class="meta" data-ext-guide-out="${id}" style="white-space:pre-wrap;word-break:break-word"></div>
  </div>`;
}
async function openExtensionLoopbackUrl(targetUrl) {
    const cleanUrl = String(targetUrl || '').trim();
    if (!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]|::1)(?::\d+)?\//i.test(cleanUrl)) {
        return { ok: false, error: '仅允许打开本机回环地址' };
    }
    try {
        const br = await api('/api/open-browser', 'POST', { url: cleanUrl });
        if (br?.ok && (!br.url || br.url === cleanUrl)) {
            if (typeof showConsoleToast === 'function')
                showConsoleToast('🌐 已在系统默认浏览器打开本地页面');
            return { ok: true, url: cleanUrl };
        }
    }
    catch {
        globalThis.noteFallback?.('market-panels:fallback:openExtensionLoopbackUrl.api');
    }
    let copied = false;
    try {
        if (typeof copyTextWithFallback === 'function')
            copied = await copyTextWithFallback(cleanUrl);
        else if (navigator?.clipboard?.writeText) {
            await navigator.clipboard.writeText(cleanUrl);
            copied = true;
        }
    }
    catch {
        globalThis.noteFallback?.('market-panels:write:openExtensionLoopbackUrl.writeText');
    }
    try {
        window.open?.(cleanUrl, '_blank', 'noopener,noreferrer');
    }
    catch {
        globalThis.noteFallback?.('market-panels:fallback:openExtensionLoopbackUrl.open');
    }
    if (typeof showConsoleToast === 'function') {
        showConsoleToast(copied ? `🌐 已复制本地地址到剪贴板：${cleanUrl}` : `🌐 请在浏览器打开：${cleanUrl}`);
    }
    return { ok: copied, url: cleanUrl, fallback: true };
}
function ensureExtensionPanelMessageBridge() {
    ensureMarketVarsInit();
    if (__extPanelMsgBound || typeof window.addEventListener !== 'function')
        return;
    __extPanelMsgBound = true;
    window.addEventListener('message', (ev) => {
        const data = ev?.data;
        if (!data || typeof data !== 'object')
            return;
        const type = String(data.type || '');
        if (type !== 'hakimi-ext-action' && type !== 'hakimi-ext-open-url' && type !== 'hakimi-ext-resize')
            return;
        __extPanelEntries = __extPanelEntries.filter((entry) => Boolean(entry?.iframe?.isConnected !== false));
        const entry = __extPanelEntries.find((item) => item?.iframe?.contentWindow && ev.source === item.iframe.contentWindow);
        if (!entry)
            return;
        const replyToIframe = (payload) => {
            try {
                entry.iframe.contentWindow?.postMessage(payload, '*');
            }
            catch {
                globalThis.noteFallback?.('market-panels:notify:replyToIframe.postMessage');
            }
        };
        if (type === 'hakimi-ext-resize') {
            const rawH = Number(data.height);
            if (Number.isFinite(rawH)) {
                const clampedH = Math.max(320, Math.min(1200, Math.round(rawH)));
                entry.iframe.style.height = `${clampedH}px`;
            }
            return;
        }
        if (type === 'hakimi-ext-open-url') {
            void openExtensionLoopbackUrl(data.url).then((res) => {
                replyToIframe({
                    type: 'hakimi-ext-open-result',
                    reqId: data.reqId,
                    ok: Boolean(res?.ok),
                    error: res?.error || '',
                });
            });
            return;
        }
        const action = String(data.action || '').trim();
        if (!/^[a-zA-Z0-9_-]{1,48}$/.test(action)) {
            replyToIframe({ type: 'hakimi-ext-result', reqId: data.reqId, ok: false, error: '非法的扩展动作名' });
            return;
        }
        void api('/api/extensions/action', 'POST', {
            id: entry.extId,
            action,
            payload: data.payload,
        })
            .then((r) => {
            replyToIframe({
                type: 'hakimi-ext-result',
                reqId: data.reqId,
                ok: Boolean(r?.ok),
                result: r?.result,
                error: r?.error || '',
            });
        })
            .catch((err) => {
            replyToIframe({
                type: 'hakimi-ext-result',
                reqId: data.reqId,
                ok: false,
                error: err?.message || String(err),
            });
        });
    });
}
function invalidateMarketPanels(ids, force) {
    // Swap the map so requests started before an update cannot refill it.
    if (!force && !ids.length)
        return;
    const next = new Map();
    if (!force) {
        for (const [key, html] of extPanelHtmlCache) {
            if (!ids.some((id) => key.startsWith(id + ':')))
                next.set(key, html);
        }
    }
    extPanelHtmlCache = next;
}
async function mountExtensionSandboxedPanel(hostEl, { force = false } = {}) {
    ensureMarketVarsInit();
    if (!hostEl)
        return;
    const extId = String(hostEl.dataset?.extPanelHost || '').trim();
    const panelAction = String(hostEl.dataset?.extPanelAction || '').trim();
    if (!extId || !/^[a-zA-Z0-9_-]{1,48}$/.test(panelAction))
        return;
    if (!force && hostEl.dataset.extPanelMounted === '1' && hostEl.querySelector?.('iframe'))
        return;
    const rawHeight = Number(hostEl.dataset?.extPanelHeight);
    const panelHeight = Number.isFinite(rawHeight) ? Math.max(320, Math.min(1200, Math.round(rawHeight))) : 740;
    const cacheKey = `${extId}:${panelAction}`;
    const reqSeq = String((Number(hostEl.dataset.extPanelSeq || '0') || 0) + 1);
    hostEl.dataset.extPanelSeq = reqSeq;
    const cache = extPanelHtmlCache;
    let html = !force ? cache.get(cacheKey) || '' : '';
    if (!html) {
        try {
            const r = await api('/api/extensions/action', 'POST', { id: extId, action: panelAction });
            if (hostEl.dataset.extPanelSeq !== reqSeq || hostEl.isConnected === false)
                return;
            if (!r?.ok) {
                hostEl.innerHTML = `<div class="meta err">交互面板加载失败：${esc(r?.error || '未知错误')}</div>`;
                return;
            }
            html = typeof r?.result === 'string' ? r.result : typeof r?.result?.html === 'string' ? r.result.html : '';
            if (!html) {
                hostEl.innerHTML = '<div class="meta err">插件未返回有效的交互面板 HTML 内容</div>';
                return;
            }
            if (html.length > 512 * 1024) {
                hostEl.innerHTML = '<div class="meta err">插件交互面板体积超过 512KB 安全上限，已阻止渲染</div>';
                return;
            }
        }
        catch (err) {
            if (hostEl.dataset.extPanelSeq !== reqSeq)
                return;
            hostEl.innerHTML = `<div class="meta err">交互面板加载异常：${esc(String(err?.message || err))}</div>`;
            return;
        }
    }
    cache.delete(cacheKey);
    cache.set(cacheKey, html);
    while (cache.size > 12)
        cache.delete(cache.keys().next().value);
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.setAttribute('title', `${extId} 沙箱交互面板`);
    if (iframe.style) {
        iframe.style.width = '100%';
        iframe.style.height = `${panelHeight}px`;
        iframe.style.border = '0';
        iframe.style.borderRadius = '14px';
        iframe.style.display = 'block';
        iframe.style.background = 'transparent';
    }
    iframe.srcdoc = html;
    if (typeof hostEl.replaceChildren === 'function')
        hostEl.replaceChildren(iframe);
    else {
        hostEl.innerHTML = '';
        hostEl.appendChild(iframe);
    }
    hostEl.dataset.extPanelMounted = '1';
    __extPanelEntries = __extPanelEntries.filter((e) => e?.iframe && e.iframe.isConnected !== false && e.extId !== extId);
    __extPanelEntries.push({ extId, iframe });
    ensureExtensionPanelMessageBridge();
}
async function fetchExtensionSetupGuide(extId, { force = false } = {}) {
    const clean = String(extId || '').trim();
    if (!clean)
        return;
    const cur = extGuideCache.get(clean);
    if (cur?.loading)
        return;
    if (cur?.guide && !force)
        return;
    const request = { loading: true, guide: null, error: '' };
    extGuideCache.set(clean, request);
    try {
        const r = await api(`/api/extensions/setup-guide?id=${encodeURIComponent(clean)}`);
        if (extGuideCache.get(clean) !== request)
            return;
        if (r?.ok) {
            extGuideCache.set(clean, { loading: false, guide: r.guide || null, error: '' });
        }
        else {
            extGuideCache.set(clean, { loading: false, guide: null, error: r?.error || '读取初始化引导失败' });
        }
    }
    catch (err) {
        if (extGuideCache.get(clean) !== request)
            return;
        extGuideCache.set(clean, {
            loading: false,
            guide: null,
            error: err?.message ?? String(err),
        });
    }
    const slot = document.querySelector(`#extCapsulePage [data-ext-guide-slot="${cssAttrEsc(clean)}"]`);
    const ext = window.__installedExtensionsMap.get(clean);
    if (slot && ext) {
        slot.innerHTML = renderSetupGuideHtml(ext, extGuideCache.get(clean));
        bindSetupGuideEvents(slot);
    }
}
function bindSetupGuideEvents(rootEl) {
    if (!rootEl)
        return;
    rootEl.querySelectorAll('[data-ext-panel-host]').forEach((hostEl) => {
        void mountExtensionSandboxedPanel(hostEl);
    });
    rootEl.querySelectorAll('[data-ext-panel-refresh]').forEach((btn) => btn.addEventListener('click', () => {
        const id = btn.dataset.extPanelRefresh || '';
        const hostEl = rootEl.querySelector(`[data-ext-panel-host="${cssAttrEsc(id)}"]`);
        if (hostEl)
            void mountExtensionSandboxedPanel(hostEl, { force: true });
    }));
    rootEl
        .querySelectorAll('a.ext-guide-extlink[href], .ext-guide-links a[href]')
        .forEach((a) => {
        const rawHref = String(a.getAttribute('href') || '').trim();
        if (/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]|::1)(?::\d+)?\//i.test(rawHref)) {
            a.addEventListener('click', (ev) => {
                ev.preventDefault();
                void openExtensionLoopbackUrl(rawHref);
            });
        }
    });
    rootEl.querySelectorAll('[data-ext-guide-refresh]').forEach((btn) => btn.addEventListener('click', () => {
        void fetchExtensionSetupGuide(btn.dataset.extGuideRefresh, { force: true });
    }));
    rootEl.querySelectorAll('[data-ext-guide-copy]').forEach((btn) => btn.addEventListener('click', async () => {
        const cmd = btn.dataset.extGuideCopy || '';
        if (!cmd)
            return;
        let copied = false;
        if (typeof copyTextWithFallback === 'function')
            copied = await copyTextWithFallback(cmd);
        else if (navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(cmd);
                copied = true;
            }
            catch {
                globalThis.noteFallback?.('market-panels:write:bindSetupGuideEvents.writeText');
            }
        }
        if (copied && typeof showConsoleToast === 'function')
            showConsoleToast('已复制命令到剪贴板');
    }));
    rootEl.querySelectorAll('[data-ext-guide-action]').forEach((btn) => btn.addEventListener('click', async () => {
        const id = btn.dataset.extGuideAction;
        const action = btn.dataset.extActionId;
        const outEl = rootEl.querySelector(`[data-ext-guide-out="${cssAttrEsc(id)}"]`);
        btn.disabled = true;
        if (outEl) {
            outEl.textContent = `正在执行 ${action}（下载类操作可能需要数秒至数十秒）…`;
            outEl.className = 'meta';
        }
        try {
            const r = await api('/api/extensions/action', 'POST', { id, action });
            if (outEl) {
                const resultText = typeof r?.result === 'string'
                    ? r.result
                    : r?.result?.message || JSON.stringify(r?.result ?? null, null, 2);
                if (r?.ok) {
                    outEl.textContent = resultText;
                    outEl.className = 'meta ok';
                }
                else {
                    outEl.textContent = `失败：${r?.error || '未知错误'}`;
                    outEl.className = 'meta err';
                }
            }
            await fetchExtensionSetupGuide(id, { force: true });
        }
        finally {
            btn.disabled = false;
        }
    }));
}
