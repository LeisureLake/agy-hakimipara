/**
 * 插件商店卡片渲染、排序与格式化纯辅助函数 (public/views/market-cards.js)
 *
 * 从 public/views/market.js 拆分出来，保持全部全局函数名不变以兼容现有调用与 VM 测试。
 */
const MARKET_LOCAL_IMAGE = /^\/api\/extensions\/market\/preview-image\?source=(?:installed|catalog)&id=[\w.-]+&key=[a-f0-9]{64}$/;
function formatMarketDownloads(n) {
    const num = Math.max(0, Number(n) || 0);
    if (num >= 10000)
        return `${(num / 1000).toFixed(1)}k`;
    if (num >= 1000)
        return `${(num / 1000).toFixed(1)}k`;
    return String(Math.round(num));
}
function getMarketItemDownloads(it) {
    return Math.max(0, Number(it?.downloads ?? it?.stats?.downloads) || 0);
}
function sortMarketItems(items, sortMode) {
    const arr = [...items];
    if (sortMode === 'downloads') {
        return arr.sort((a, b) => getMarketItemDownloads(b) - getMarketItemDownloads(a) ||
            (Number(b?.likes ?? b?.stats?.likes) || 0) - (Number(a?.likes ?? a?.stats?.likes) || 0) ||
            String(a?.name || a?.id || '').localeCompare(String(b?.name || b?.id || ''), 'zh-CN'));
    }
    if (sortMode === 'updated') {
        const tsOf = (x) => Date.parse(x?.updatedAt || x?.publishedAt || '') || 0;
        return arr.sort((a, b) => tsOf(b) - tsOf(a) || String(a?.name || a?.id || '').localeCompare(String(b?.name || b?.id || ''), 'zh-CN'));
    }
    if (sortMode === 'name') {
        return arr.sort((a, b) => String(a?.name || a?.id || '').localeCompare(String(b?.name || b?.id || ''), 'zh-CN'));
    }
    return arr;
}
function resolveMarketIconTone(id = '') {
    const s = String(id || '');
    let h = 0;
    for (let i = 0; i < s.length; i += 1)
        h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return String(h % 6);
}
function isMarketPreviewImage(src) {
    if (typeof src === 'string' && MARKET_LOCAL_IMAGE.test(src))
        return true;
    if (typeof marketState !== 'undefined' && marketState?.sourceInfo?.allowRemoteImages === false)
        return false;
    if (typeof src !== 'string' ||
        src.length > 400 ||
        !/^https:\/\/[^/?#]/i.test(src) ||
        /[\\<>"\s\x00-\x1f\x7f-\x9f]/.test(src))
        return false;
    try {
        const url = new URL(src);
        return Boolean(url.hostname && !url.username && !url.password);
    }
    catch {
        return false;
    }
}
function marketImageAttribute(src, escape = esc) {
    return `${MARKET_LOCAL_IMAGE.test(src) ? 'data-mkt-preview' : 'src'}="${escape(src)}"`;
}
function renderMarketIconInner(item, iconObj) {
    if (isMarketPreviewImage(item?.icon)) {
        return `<img class="market-custom-icon-img" ${marketImageAttribute(item.icon)} alt="" loading="lazy" referrerpolicy="no-referrer">${iconObj?.svg || ''}`;
    }
    return iconObj?.svg || '';
}
function renderMarketSkeletonGrid(count = 6) {
    return `<div class="market-skeleton-grid" aria-hidden="true">${Array.from({ length: count }, () => '<div class="market-skeleton-card"><div class="market-sk-head"><div class="market-sk-ico"></div><div class="market-sk-lines"><div class="skeleton-line is-mid"></div><div class="skeleton-line is-short"></div></div></div><div class="skeleton-line is-full"></div><div class="skeleton-line is-short"></div></div>').join('')}</div>`;
}
function marketLocalVersionLabel(item) {
    const local = marketState?.localExtensions?.find(ext => ext.id === item.id);
    const localVersion = local?.version && !local.loadFailed ? `本地 v${local.version}` : '本地版本未知';
    return `${localVersion} · 商店 v${item.version}`;
}
function renderMarketLocalButton(item) {
    return `<button type="button" class="small primary market-get-pill" data-mkt-open-capsule="ext:${esc(item.id)}">打开本地版</button>`;
}
function resolveMarketMicroTag(item) {
    const hay = `${item?.name || ''} ${item?.description || ''} ${(item?.tags || []).join(' ')}`.toLowerCase();
    if (/0-token|零\s*token|零消耗|纯本地/.test(hay))
        return '0-Token';
    if (item?.installed && item?.update)
        return `v${item.version || ''}`;
    const dl = getMarketItemDownloads(item);
    if (dl > 0)
        return `↓ ${formatMarketDownloads(dl)}`;
    if (item?.capsuleLabel)
        return '含面板';
    return '免费扩展';
}
function renderMarketEditorialCard(item, eyebrow) {
    const id = esc(item.id);
    const icon = resolveMarketPluginVisualIcon(item, 'puzzle');
    const tone = resolveMarketIconTone(item.id);
    const isHi = Boolean(typeof marketHighlightPluginId !== 'undefined' &&
        marketHighlightPluginId &&
        marketHighlightPluginId === item.id);
    const busy = typeof marketBusy !== 'undefined' && marketBusy;
    const btn = item.foreign ? renderMarketLocalButton(item) : item.blocked
        ? `<span class="meta err">${esc(item.blocked)}</span>`
        : !item.installed
            ? `<button type="button" class="small primary market-get-pill" data-mkt-install="${id}"${busy ? ' disabled' : ''}>获取</button>`
            : item.update
                ? `<button type="button" class="small primary market-get-pill" data-mkt-install="${id}"${busy ? ' disabled' : ''}>更新</button>`
                : `<button type="button" class="small primary market-get-pill" data-mkt-open-capsule="ext:${id}">打开</button>`;
    const bannerUrl = typeof item?.banner === 'string' && /^(https?:\/\/|data:image\/)/i.test(item.banner.trim())
        ? item.banner.trim()
        : '';
    const stageVisual = bannerUrl
        ? `<img class="market-editorial-banner-img" src="${esc(bannerUrl)}" alt="" loading="lazy">`
        : `<div class="market-stage-ring" aria-hidden="true"></div><div class="market-stage-plinth" aria-hidden="true"></div><div class="market-stage-icon" data-mkt-icon="${esc(icon.key)}" data-mkt-tone="${tone}" aria-hidden="true">${renderMarketIconInner(item, icon)}</div>`;
    const subText = String(item.description || '一键安装即自动挂载至侧边栏胶囊')
        .replace(/\s+/g, ' ')
        .trim();
    const metaText = item.foreign ? esc(marketLocalVersionLabel(item))
        : `${esc(item.moduleLabel || '精选扩展')}${item.author ? ` · ${esc(item.author)}` : ''}`;
    return `<article class="market-editorial-card${isHi ? ' is-highlighted' : ''}" data-mkt-card-id="${id}" data-mkt-detail-id="${id}" tabindex="0" role="group" aria-label="${esc(item.name)}">
    <div class="market-editorial-head">
      <span class="market-editorial-eyebrow">${esc(eyebrow)}</span>
      <h3 class="market-editorial-title">${esc(item.name)}</h3>
      <p class="market-editorial-sub">${esc(subText)}</p>
    </div>
    <div class="market-editorial-stage" data-mkt-tone="${tone}">
      <div class="market-stage-canvas">${stageVisual}</div>
      <div class="market-editorial-dock">
        <div class="market-hero-mini-icon" data-mkt-icon="${esc(icon.key)}" data-mkt-tone="${tone}" aria-hidden="true">${renderMarketIconInner(item, icon)}</div>
        <div class="market-hero-mini-info"><strong>${esc(item.name)}</strong><span>${metaText}</span></div>
        <div class="market-card-foot market-chart-cta">${btn}<span class="market-cta-micro">${esc(resolveMarketMicroTag(item))}</span></div>
      </div>
    </div>
  </article>`;
}
function renderMarketChartRow(item, rank) {
    const id = esc(item.id);
    const icon = resolveMarketPluginVisualIcon(item, 'puzzle');
    const tone = resolveMarketIconTone(item.id);
    const sub = item.foreign ? marketLocalVersionLabel(item) : String(item.description || item.moduleLabel || '管理与运维')
        .replace(/\s+/g, ' ')
        .trim();
    const busy = typeof marketBusy !== 'undefined' && marketBusy;
    const btn = item.foreign ? renderMarketLocalButton(item) : item.blocked
        ? `<span class="meta err">${esc(item.blocked)}</span>`
        : !item.installed
            ? `<button type="button" class="small primary market-get-pill" data-mkt-install="${id}"${busy ? ' disabled' : ''}>获取</button>`
            : item.update
                ? `<button type="button" class="small primary market-get-pill" data-mkt-install="${id}"${busy ? ' disabled' : ''}>更新</button>`
                : `<button type="button" class="small primary market-get-pill" data-mkt-open-capsule="ext:${id}">打开</button>`;
    return `<div class="market-chart-row" data-mkt-card-id="${id}" data-mkt-detail-id="${id}"><div class="market-chart-icon" data-mkt-icon="${esc(icon.key)}" data-mkt-tone="${tone}" aria-hidden="true">${renderMarketIconInner(item, icon)}</div><span class="market-chart-rank${rank <= 3 ? ` is-top-${rank}` : ''}">${rank}</span><div class="market-chart-info"><strong class="market-chart-name">${esc(item.name)}</strong><span class="market-chart-sub">${esc(sub)}</span></div><div class="market-card-foot market-chart-cta">${btn}<span class="market-cta-micro">${esc(resolveMarketMicroTag(item))}</span></div></div>`;
}
function summarizeMarketCapabilities(item) {
    const caps = Array.isArray(item?.capabilityDetails) ? item.capabilityDetails : [];
    if (!caps.length) {
        return {
            risk: 'safe',
            count: 0,
            html: `<span class="market-cap-chip is-safe">${MKT_ICO.shield}无敏感权限</span>`,
            list: [],
        };
    }
    const rank = { high: 3, medium: 2, low: 1 };
    let topRisk = 'low';
    for (const c of caps) {
        const r = String(c?.risk || 'medium');
        if ((rank[r] || 0) > (rank[topRisk] || 0))
            topRisk = r;
    }
    const tip = caps.map((c) => `${c.label || c.id}${c.description ? `：${c.description}` : ''}`).join('\n');
    const label = caps.length === 1 ? esc(caps[0].label || caps[0].id) : `需 ${caps.length} 项权限`;
    return {
        risk: topRisk,
        count: caps.length,
        html: `<span class="market-cap-chip is-${esc(topRisk)}" title="${esc(tip)}">${label}</span>`,
        list: caps,
    };
}
