let toastTimer;
function showConsoleToast(message) {
  const toast = document.getElementById('consoleToast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4200);
}
// ── 全局界面卡片交错缓出级联弹出引擎（Staggered Card Cascade Engine）──────────────
const __staggerTimers = new WeakMap();
const isStreamlinedMotionTheme = () => document.documentElement.dataset.themeVariant === 'google-dark';

function staggerRevealCards(nodeList, { baseDelay = 0, stepMs = 50, maxDelay = 480, sortVisual = true } = {}) {
  if (__reducedMotionQuery && __reducedMotionQuery.matches) return;
  if (!nodeList) return;
  // Google 暗色：保留轻量级联，但压到 32ms 间隔 / 160ms 上限，避免大量合成层同时入场
  if (isStreamlinedMotionTheme()) {
    stepMs = Math.min(stepMs, 32);
    maxDelay = Math.min(maxDelay, 160);
    baseDelay = Math.min(baseDelay, 160);
  }
  let items = Array.from(nodeList).filter((el) => el && !el.hidden && el.offsetParent !== null);
  if (!items.length) return;

  if (sortVisual && items.length > 1) {
    const measured = items.map((el) => {
      const r = el.getBoundingClientRect();
      return { el, row: Math.round(r.top / 24), left: r.left };
    });
    measured.sort((a, b) => (a.row !== b.row ? a.row - b.row : a.left - b.left));
    items = measured.map((m) => m.el);
  }

  for (const el of items) {
    const prevTimer = __staggerTimers.get(el);
    if (prevTimer) clearTimeout(prevTimer);
    el.classList.remove('is-stagger-pop');
    el.style.removeProperty('--stagger-delay');
  }
  // 强制轻量 reflow，确保连续重复点击同一导航/刷新按钮时动画从 0% 重新干脆弹出
  void document.body.offsetWidth;

  items.forEach((el, idx) => {
    const delay = Math.min(maxDelay, baseDelay + idx * stepMs);
    el.style.setProperty('--stagger-delay', `${delay}ms`);
    el.classList.add('is-stagger-pop');

    const cleanup = () => {
      const t = __staggerTimers.get(el);
      if (t) {
        clearTimeout(t);
        __staggerTimers.delete(el);
      }
      el.classList.remove('is-stagger-pop');
      el.style.removeProperty('--stagger-delay');
    };
    el.addEventListener('animationend', cleanup, { once: true });
    __staggerTimers.set(el, setTimeout(cleanup, delay + 460));
  });
}
window.staggerRevealCards = staggerRevealCards;

function triggerPageCardCascade(page) {
  if (__reducedMotionQuery && __reducedMotionQuery.matches) return;
  const streamlined = isStreamlinedMotionTheme();
  const heading = document.querySelector('.page-heading');
  if (heading) {
    heading.style.animation = 'none';
    void heading.offsetWidth;
    heading.style.animation = '';
  }

  const topCards = [];
  if (page === 'overview') {
    const banner = document.getElementById('onboardingQuickBanner');
    if (banner && !banner.hidden) topCards.push(banner);
    document.querySelectorAll('#overviewSummary:not([hidden]) > .metric').forEach((m) => topCards.push(m));
  }
  document.querySelectorAll(`section.card[data-page="${page}"]:not([hidden])`).forEach((sec) => {
    topCards.push(sec);
  });

  // 按屏幕真实视觉流排定主卡片弹出次序
  const measuredTop = topCards
    .filter((el) => el.offsetParent !== null)
    .map((el) => {
      const r = el.getBoundingClientRect();
      return { el, row: Math.round(r.top / 24), left: r.left };
    })
    .sort((a, b) => (a.row !== b.row ? a.row - b.row : a.left - b.left));

  staggerRevealCards(
    measuredTop.map((x) => x.el),
    streamlined
      ? { baseDelay: 0, stepMs: 32, maxDelay: 160, sortVisual: false }
      : { baseDelay: 0, stepMs: 45, maxDelay: 320, sortVisual: false }
  );

  // Google 暗色只做顶层标题与主卡片的一轮轻量入场，跳过大量细碎子按钮的级联动画
  if (streamlined) return;

  // 二级子卡片矩阵紧随所属大卡片之后级联交错弹出
  measuredTop.forEach((entry, pIdx) => {
    const sec = entry.el;
    if (!sec.matches || !sec.matches('section.card')) return;
    const parentStart = Math.min(260, pIdx * 45) + 45;
    const subCards = sec.querySelectorAll(
      '#usageSummary > .metric, .mode-row > button, #msModelGrid .ms-model-card, #msEffortTrack, #obPresetGrid .ob-preset-card, .ob-mode-tabs > button, #roleList .persona-item'
    );
    if (subCards.length > 0) {
      staggerRevealCards(subCards, { baseDelay: parentStart, stepMs: 28, maxDelay: 390, sortVisual: true });
    }
  });
}
window.triggerPageCardCascade = triggerPageCardCascade;

// ── 二级菜单核心控制器：纯 CSS transition 双向可打断 <details> 抽屉平滑开合 + 二级子面板联动缓出 ──
const __detailsState = new WeakMap();
const __subPanelTimers = new WeakMap();

function animateSubPanel(el) {
  if (!el || el.hidden || (__reducedMotionQuery && __reducedMotionQuery.matches)) return;
  const prev = __subPanelTimers.get(el);
  if (prev) clearTimeout(prev);
  el.classList.remove('is-subpanel-pop');
  void el.offsetWidth;
  el.classList.add('is-subpanel-pop');
  const done = () => {
    const t = __subPanelTimers.get(el);
    if (t) {
      clearTimeout(t);
      __subPanelTimers.delete(el);
    }
    el.classList.remove('is-subpanel-pop');
  };
  el.addEventListener('animationend', done, { once: true });
  __subPanelTimers.set(el, setTimeout(done, 400));
}
window.animateSubPanel = animateSubPanel;

document.addEventListener('click', (ev) => {
  if (__reducedMotionQuery && __reducedMotionQuery.matches) return;
  const summary = ev.target && ev.target.closest ? ev.target.closest('details > summary') : null;
  if (!summary) return;
  const det = summary.parentElement;
  if (!det || det.tagName !== 'DETAILS') return;
  const content = det.querySelector(':scope > .settings-content, :scope > .live-block-thinking-body, :scope > .live-tool-detail');
  if (!content) return;

  ev.preventDefault();
  const prev = __detailsState.get(det);
  if (prev && prev.timer) clearTimeout(prev.timer);

  const isClosing = det.open && !det.classList.contains('is-closing');
  const clearInline = () => {
    content.style.transition = '';
    content.style.height = '';
    content.style.opacity = '';
    content.style.transform = '';
    content.style.overflow = '';
  };

  const fastMotion = isStreamlinedMotionTheme();
  if (isClosing) {
    const startH = content.offsetHeight;
    det.classList.add('is-closing');
    content.style.overflow = 'hidden';
    content.style.transition = 'none';
    content.style.height = `${startH}px`;
    content.style.opacity = '1';
    content.style.transform = 'translate3d(0, 0, 0)';
    void content.offsetHeight;
    const dur = fastMotion ? 115 : 260;
    content.style.transition = fastMotion
      ? `height ${dur}ms cubic-bezier(0.2, 0, 0, 1), opacity ${dur}ms ease`
      : 'height 0.26s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.20s ease, transform 0.26s cubic-bezier(0.16, 1, 0.3, 1)';
    content.style.height = '0px';
    content.style.opacity = '0';
    if (!fastMotion) content.style.transform = 'translate3d(0, -6px, 0)';

    const timer = setTimeout(() => {
      det.open = false;
      det.classList.remove('is-closing');
      clearInline();
      __detailsState.delete(det);
    }, dur + 15);
    __detailsState.set(det, { timer });
  } else {
    const curH = det.open ? content.offsetHeight : 0;
    det.classList.remove('is-closing');
    det.open = true;
    content.style.transition = 'none';
    content.style.height = 'auto';
    const endH = content.scrollHeight;
    content.style.overflow = 'hidden';
    content.style.height = `${curH}px`;
    content.style.opacity = curH > 0 ? '0.7' : '0';
    if (!fastMotion) content.style.transform = 'translate3d(0, -6px, 0)';
    void content.offsetHeight;
    const dur = fastMotion ? 130 : 340;
    content.style.transition = fastMotion
      ? `height ${dur}ms cubic-bezier(0.2, 0, 0, 1), opacity ${dur}ms ease`
      : 'height 0.34s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.26s ease, transform 0.34s cubic-bezier(0.16, 1, 0.3, 1)';
    content.style.height = `${endH}px`;
    content.style.opacity = '1';
    content.style.transform = 'translate3d(0, 0, 0)';

    const timer = setTimeout(() => {
      clearInline();
      __detailsState.delete(det);
    }, dur + 15);
    __detailsState.set(det, { timer });

    if (!fastMotion) {
      const innerCards = det.querySelectorAll('.v2-tool-item');
      if (innerCards.length > 0) {
        staggerRevealCards(Array.from(innerCards).slice(0, 32), { baseDelay: 15, stepMs: 18, maxDelay: 340, sortVisual: true });
      } else if (det.classList.contains('settings-group')) {
        const rows = det.querySelectorAll(':scope > .settings-content > .row, :scope > .settings-content > pre, :scope > .settings-content > .tool-log-table');
        staggerRevealCards(Array.from(rows).slice(0, 14), { baseDelay: 15, stepMs: 24, maxDelay: 280, sortVisual: false });
      }
    }
  }
});
const consolePageAliases = {
  whitelist: 'sessions',
  roles: 'persona',
  role: 'persona',
  mem: 'memory',
  v2: 'social-v2',
  v1: 'social-v1',
  bili: 'bilibili',
  dy: 'douyin',
};
function normalizeConsolePage(page) {
  const raw = String(page || '').trim();
  const mapped = Object.hasOwn(consolePageAliases, raw) ? consolePageAliases[raw] : raw;
  return Object.hasOwn(consolePages, mapped) ? mapped : 'overview';
}
window.setConsolePage = setConsolePage;

function setConsolePage(page, { updateHash = true, focus = false, target = '' } = {}) {
  page = normalizeConsolePage(page);
  currentConsolePage = page;
  document.querySelectorAll('[data-page]').forEach(el => { el.hidden = el.dataset.page !== page; });
  document.querySelectorAll('#mainNav [data-view]').forEach(button => {
    const selected = button.dataset.view === page;
    button.classList.toggle('active', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  document.getElementById('breadcrumbPage').textContent = consolePages[page][0];
  document.getElementById('pageTitle').textContent = consolePages[page][0];
  document.getElementById('pageDescription').textContent = consolePages[page][2];
  document.title = consolePages[page][0] + ' · AGY哈基米控制台';
  if (updateHash && location.hash !== '#' + page) history.pushState({}, '', '#' + page);
  closeConsoleSearch();
  // 触发当前页面所有顶层卡片与二级子卡片波浪式交错缓出弹出
  triggerPageCardCascade(page);
  if (page === 'overview') {
    requestAnimationFrame(() => syncLiquidEffortThumb({ immediate: true }));
    if (typeof loadOnboardingConfig === 'function') void loadOnboardingConfig();
    void refreshOverviewCostMetric();
  }
  if (page === 'slang') requestAnimationFrame(syncSlangTabIndicator);
  if (page === 'persona' && typeof refreshRoles === 'function') {
    void refreshRoles({ force: true });
  }
  if (page === 'memory') {
    if (typeof refreshSqliteMemoryOverview === 'function') void refreshSqliteMemoryOverview();
    if (typeof refreshSharedMemory === 'function') void refreshSharedMemory({ fillForm: !smFormInitialized });
  }
  if (page === 'access') {
    if (typeof loadBotPermissions === 'function') void loadBotPermissions();
    if (typeof loadGenericChannelConfig === 'function') void loadGenericChannelConfig();
  }
  if (page === 'operations' && typeof refreshExtensionsPanel === 'function') {
    void refreshExtensionsPanel();
  }
  if (page === 'bilibili' && typeof refreshBiliAdmin === 'function') void refreshBiliAdmin({ fillForm: !biliFormLoaded });
  if (page !== 'bilibili' && typeof stopBiliQrPollLoop === 'function') stopBiliQrPollLoop();
  if (page === 'douyin' && typeof refreshDouyinAdmin === 'function') void refreshDouyinAdmin({ fillForm: !dyFormLoaded });
  if (page === 'sessions') {
    if (typeof loadOnboardingConfig === 'function') void loadOnboardingConfig();
    if (typeof refreshSessions === 'function') void refreshSessions();
    if (!wlContactsAutoFetched && typeof fetchContactsQuietly === 'function') {
      wlContactsAutoFetched = true;
      void fetchContactsQuietly({ manual: false });
    }
    requestAnimationFrame(() => { if (typeof syncSessTabIndicators === 'function') syncSessTabIndicators({ immediate: true }); });
  }
  // 语音库与唤醒监控按需加载：进入发言模式页时才探测。
  if (page === 'social-v2') {
    if (typeof loadVoiceLibrary === 'function') loadVoiceLibrary();
    if (typeof renderV2WakeMonitor === 'function') void renderV2WakeMonitor();
    if (typeof loadSilenceJudge === 'function') void loadSilenceJudge();
    if (!cgFormInitialized && typeof refreshSessions === 'function') void refreshSessions();
  }
  if (page === 'persona') {
    requestAnimationFrame(() => {
      document.getElementById('personaMainTabs')?.__lgSeg?.sync({ immediate: true });
    });
  }
  if (page === 'onboarding' && typeof loadOnboardingConfig === 'function') loadOnboardingConfig();
  // 实时围观仅在 live 页且前台可见时建立 SSE 流，切离页面立即释放连接，杜绝占满 Chromium 同源 6 连接上限。
  if (page === 'live' && !document.hidden && typeof ensureLiveStream === 'function') {
    ensureLiveStream();
    if (typeof scheduleLiveAutoScroll === 'function') scheduleLiveAutoScroll();
  } else if (page !== 'live' && typeof teardownLiveStream === 'function') {
    teardownLiveStream();
  }
  if (focus) {
    document.getElementById('mainContent').focus({ preventScroll: true });
    document.getElementById(target || 'mainContent')?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
}
document.querySelectorAll('[data-view]').forEach(button => {
  button.__catViewBound = true;
  button.addEventListener('click', () => {
    setConsolePage(button.dataset.view, { focus: true, target: button.dataset.target });
  });
});
window.addEventListener('hashchange', () => {
  const raw = location.hash.slice(1);
  if (!raw || Object.hasOwn(consolePages, raw) || Object.hasOwn(consolePageAliases, raw)) {
    setConsolePage(raw, { updateHash: false });
  }
});
document.querySelector('.skip-link').addEventListener('click', event => {
  event.preventDefault();
  document.getElementById('mainContent').focus();
  document.getElementById('mainContent').scrollIntoView({ block: 'start', behavior: 'instant' });
});
function formatObsMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '—';
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 1 : 2)}s` : `${Math.round(n)}ms`;
}
function formatObsUptime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h ${m}m ${r}s`;
  if (m > 0) return `${m}m ${r}s`;
  return `${r}s`;
}
function renderObservabilityCard(obs) {
  if (!obs || typeof obs !== 'object') return;
  const upEl = document.getElementById('obsUptimeText');
  const ratioEl = document.getElementById('obsReplyRatio');
  const ratioDetEl = document.getElementById('obsReplyDetail');
  const latEl = document.getElementById('obsLatencyMain');
  const latDetEl = document.getElementById('obsLatencyDetail');
  const memEl = document.getElementById('obsMemoryMain');
  const memDetEl = document.getElementById('obsMemoryDetail');
  const modBox = document.getElementById('obsModulesGrid');

  if (upEl) upEl.textContent = `运行时长 ${formatObsUptime(obs.uptimeSec)}`;
  const t = obs.turns || {};
  const totalTurns = Number(t.totalTurns) || 0;
  const judgeBlocked = Number(t.judgeBlocked) || 0;
  if (ratioEl) {
    if (t.replyRatePct != null) {
      ratioEl.textContent = `${t.replyRatePct}% / ${t.diveRatePct}%`;
      ratioEl.classList.remove('is-empty');
    } else {
      ratioEl.textContent = '—';
      ratioEl.classList.add('is-empty');
    }
  }
  if (ratioDetEl) {
    ratioDetEl.textContent = (totalTurns === 0 && judgeBlocked === 0)
      ? '重启后还没有完成的回合，跑完一轮就会出数据'
      : `发言 ${t.replied || 0} · 潜水 ${t.silent || 0} · 判官拦截 ${judgeBlocked}`;
  }

  const lat = obs.latency || {};
  if (latEl) {
    if (lat.sampleCount > 0) {
      latEl.textContent = `${formatObsMs(lat.p50Ms)} / ${formatObsMs(lat.p95Ms)}`;
      latEl.classList.remove('is-empty');
    } else {
      latEl.textContent = '—';
      latEl.classList.add('is-empty');
    }
  }
  if (latDetEl) {
    latDetEl.textContent = lat.sampleCount > 0
      ? `均值 ${formatObsMs(lat.avgMs)} · 最近 ${lat.sampleCount} 轮`
      : '暂无延迟样本';
  }

  const mem = obs.memory || {};
  if (memEl) memEl.textContent = `RSS ${Number(mem.rssMb || 0).toFixed(1)} MB`;
  if (memDetEl) {
    memDetEl.textContent = `Heap ${Number(mem.heapUsedMb || 0).toFixed(1)} / ${Number(mem.heapTotalMb || 0).toFixed(1)} MB · SQLite ${mem.sqliteSizeKb || 0} KB`;
  }

  if (modBox) {
    modBox.className = 'obs-dots';
    modBox.removeAttribute('style');
    const mods = Array.isArray(obs.modules) ? obs.modules : [];
    if (!mods.length) {
      modBox.innerHTML = '<span class="meta">暂无模块状态</span>';
      return;
    }
    modBox.innerHTML = mods.map((m) => (
      `<span class="obs-dot ${m.ok ? '' : 'bad'}" title="${esc(m.state)}（${esc(m.detail || '')}）"><i></i><b>${esc(m.name)}</b>${esc(m.state)}</span>`
    )).join('');
  }
}

function setSidebarMonitorRow(rowId, dotId, nameId, valId, name, state, valText) {
  const row = document.getElementById(rowId);
  const dot = document.getElementById(dotId);
  const nameEl = document.getElementById(nameId);
  const valEl = document.getElementById(valId);
  if (nameEl && name != null) nameEl.textContent = String(name);
  if (valEl && valText != null) valEl.textContent = String(valText);
  if (dot) {
    dot.className = 'sm-ico' + (state ? ' ' + state : '');
  }
  if (row) {
    row.classList.toggle('is-err', state === 'err');
    row.classList.toggle('is-warn', state === 'warn');
  }
}

let bridgeUptimeBaseSec = null;
let bridgeUptimeSyncedAtMs = 0;
let bridgeUptimeTicker = null;

function getLiveBridgeUptimeSec() {
  if (bridgeUptimeBaseSec === null) return null;
  return bridgeUptimeBaseSec + Math.max(0, Math.floor((Date.now() - bridgeUptimeSyncedAtMs) / 1000));
}

function tickBridgeUptimeDisplay() {
  if (document.hidden) return;
  const sec = getLiveBridgeUptimeSec();
  if (sec === null) return;
  const formatted = formatObsUptime(sec);
  const smVal = document.getElementById('smValBridge');
  if (smVal && smVal.textContent !== formatted) smVal.textContent = formatted;
  const obsUp = document.getElementById('obsUptimeText');
  if (obsUp) {
    const nextObs = `运行时长 ${formatted}`;
    if (obsUp.textContent !== nextObs) obsUp.textContent = nextObs;
  }
}

function syncBridgeUptimeClock(uptimeSec) {
  if (uptimeSec == null || !Number.isFinite(Number(uptimeSec))) {
    bridgeUptimeBaseSec = null;
    if (bridgeUptimeTicker) {
      clearInterval(bridgeUptimeTicker);
      bridgeUptimeTicker = null;
    }
    return;
  }
  bridgeUptimeBaseSec = Math.max(0, Math.floor(Number(uptimeSec)));
  bridgeUptimeSyncedAtMs = Date.now();
  if (!bridgeUptimeTicker) {
    bridgeUptimeTicker = setInterval(tickBridgeUptimeDisplay, 1000);
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) tickBridgeUptimeDisplay();
});

function setSidebarMonitorPill(state, text) {
  const pill = document.getElementById('smPill');
  const titleEl = document.getElementById('smTitle');
  if (pill) pill.className = 'sm-pill' + (state ? ' ' + state : '');
  if (titleEl) titleEl.textContent = text;
}

function renderSidebarServiceMonitor(status) {
  const leadDot = document.getElementById('smLeadDot');
  const titleEl = document.getElementById('smTitle');
  if (!leadDot || !titleEl) return;

  if (!status || typeof status !== 'object') {
    syncBridgeUptimeClock(null);
    setSidebarMonitorPill('err', '离线');
    setSidebarMonitorRow('smRowOnebot', 'smDotOnebot', 'smNameOnebot', 'smValOnebot', 'OneBot', 'err', '未知');
    setSidebarMonitorRow('smRowEngine', 'smDotEngine', 'smNameEngine', 'smValEngine', 'AGY 引擎', 'err', '离线');
    setSidebarMonitorRow('smRowBridge', 'smDotBridge', 'smNameBridge', 'smValBridge', 'Bridge', 'err', '已断开');
    return;
  }

  // 1. OneBot 客户端状态
  const ob = status.onebot || {};
  const obName = ob.implementation?.app_name ? String(ob.implementation.app_name) : 'OneBot';
  const obState = (ob.connected && !ob.degraded) ? 'ok' : (ob.connected && ob.degraded ? 'warn' : 'err');
  const obVal = obState === 'ok' ? '在线' : (obState === 'warn' ? '告警' : '离线');
  setSidebarMonitorRow('smRowOnebot', 'smDotOnebot', 'smNameOnebot', 'smValOnebot', obName, obState, obVal);

  // 2. 推理引擎状态
  const isAgy = (status.backend || currentBackend) === 'agy-cli';
  const agy = status.agy || {};
  const useClientLs = isAgy && agy.backend === 'client-ls';
  const ready = status.dshReady !== undefined ? Boolean(status.dshReady) : Boolean(status.dshConnected);
  const engineReady = isAgy
    ? (agy.engineReady !== undefined
      ? Boolean(agy.engineReady)
      : (useClientLs ? Boolean(agy.clientLsConnected) : (agy.binaryExists !== undefined ? Boolean(agy.binaryExists) : ready)))
    : ready;
  const activeTurns = Number.isFinite(Number(agy.activeTurns)) ? Number(agy.activeTurns) : 0;
  const engName = isAgy ? (useClientLs ? 'AGY 内置' : 'AGY CLI') : '推理引擎';
  const engState = engineReady ? 'ok' : 'err';
  const engVal = engineReady ? (activeTurns > 0 ? `思考中 (${activeTurns})` : '运行中') : '未就绪';
  setSidebarMonitorRow('smRowEngine', 'smDotEngine', 'smNameEngine', 'smValEngine', engName, engState, engVal);

  // 3. Bridge 桥接运行状态与运行时长
  const uptimeSec = status.observability?.uptimeSec;
  syncBridgeUptimeClock(uptimeSec);
  const liveSec = getLiveBridgeUptimeSec();
  const bridgeVal = liveSec != null ? formatObsUptime(liveSec) : '运行中';
  setSidebarMonitorRow('smRowBridge', 'smDotBridge', 'smNameBridge', 'smValBridge', 'Bridge', 'ok', bridgeVal);

  // 顶部总览结论
  const states = [obState, engState, 'ok'];
  if (states.includes('err')) {
    setSidebarMonitorPill('err', '异常');
  } else if (states.includes('warn')) {
    setSidebarMonitorPill('warn', '告警');
  } else {
    setSidebarMonitorPill('ok', '正常');
  }
}

document.getElementById('sidebarServiceMonitor')?.addEventListener('click', () => {
  if (typeof setActivePage === 'function') setActivePage('overview');
});

let lastOverviewCostFetchAt = 0;

async function refreshOverviewCostMetric({ force = false } = {}) {
  const costEl = document.getElementById('metricOverviewCost');
  const hintEl = document.getElementById('metricOverviewCostHint');
  if (!costEl || !hintEl) return;
  const now = Date.now();
  if (!force && lastOverviewCostFetchAt > 0 && now - lastOverviewCostFetchAt < 10_000) return;
  lastOverviewCostFetchAt = now;
  try {
    const r = await api('/api/tokens/summary?limit=1');
    const t = r?.totals || {};
    const sym = r?.symbol || '$';
    const costText = typeof usageMoney === 'function'
      ? usageMoney(t.cost, sym)
      : `${sym}${Number(t.cost || 0).toFixed(2)}`;
    const pctText = typeof usagePct === 'function'
      ? usagePct(t.cacheHitRate)
      : `${(Number(t.cacheHitRate || 0) * 100).toFixed(1)}%`;
    costEl.textContent = costText;
    hintEl.textContent = `缓存命中 ${pctText} ↗`;
  } catch {
    if (costEl.textContent === '—') hintEl.textContent = '查看用量详情 ↗';
  }
}

function updateOverview(status, modeLabel) {
  lastKnownStatus = status;
  if (status.backend) currentBackend = String(status.backend);
  const isAgy = currentBackend === 'agy-cli';
  applyBackendBranding(status);
  const connection = document.getElementById('statusText');
  const metricDsh = document.getElementById('metricDsh');
  const metricDshHint = document.getElementById('metricDshHint');
  const ready = status.dshReady !== undefined ? Boolean(status.dshReady) : Boolean(status.dshConnected);
  if (isAgy) {
    const agy = status.agy || {};
    const useClientLs = agy.backend === 'client-ls';
    const agyReady = agy.engineReady !== undefined
      ? Boolean(agy.engineReady)
      : (useClientLs ? Boolean(agy.clientLsConnected) : (agy.binaryExists !== undefined ? Boolean(agy.binaryExists) : ready));
    const activeTurns = Number.isFinite(Number(agy.activeTurns)) ? Number(agy.activeTurns) : currentActiveTurns;
    updateLiveActiveBadge(activeTurns);
    if (agy.defaultModel) updateLiveModelChip(agy.defaultModel, agy.defaultEffort);
    if (!agyReady) {
      connection.textContent = useClientLs ? '客户端引擎未连接' : 'AGY CLI 未就绪';
      connection.className = 'status-badge offline';
      metricDsh.textContent = '未就绪';
      metricDsh.className = 'err';
      metricDshHint.textContent = useClientLs
        ? '请保持 Google Antigravity 客户端窗口开启，或在接入页切换引擎'
        : '未检测到 agy CLI，推荐在「机器人接入」页切换为客户端内置引擎';
    } else if (activeTurns > 0) {
      connection.textContent = `${useClientLs ? '客户端引擎' : 'AGY CLI'} 思考中 (${activeTurns})`;
      connection.className = 'status-badge online';
      metricDsh.textContent = `思考中 (${activeTurns})`;
      metricDsh.className = 'ok';
      metricDshHint.textContent = `${agy.defaultModel || currentLiveModel || 'Antigravity'} · ${activeTurns} 个活跃回合`;
    } else {
      connection.textContent = useClientLs ? '客户端引擎就绪' : 'AGY CLI (Ultra) 就绪';
      connection.className = 'status-badge online';
      metricDsh.textContent = useClientLs ? '内置引擎就绪' : 'AGY CLI 就绪';
      metricDsh.className = 'ok';
      metricDshHint.textContent = `${agy.defaultModel || currentLiveModel || 'Antigravity'} · ${useClientLs ? '免 CLI 直连' : '随时响应'}`;
    }
    if (currentConsolePage === 'live' && !document.hidden && typeof ensureLiveStream === 'function') ensureLiveStream();
  } else {
    connection.textContent = ready ? '推理引擎已连接' : '推理引擎未连接';
    connection.className = 'status-badge ' + (ready ? 'online' : 'offline');
    metricDsh.textContent = ready ? '已连接' : '未连接';
    metricDsh.className = ready ? 'ok' : 'err';
    metricDshHint.textContent = ready ? '桥接状态已同步' : '请检查客户端推理引擎状态';
  }
  if (typeof syncLiveInjectWhitelist === 'function') {
    syncLiveInjectWhitelist(status.allowGroups || [], status.allowPrivate || []);
  }
  const obStatus = status.onebot || status.onebot;
  renderOnebotHealth(obStatus);
  renderObservabilityCard(status.observability);
  if (typeof renderBiliNavBadge === 'function') renderBiliNavBadge(status.bilibili);
  if (typeof evaluateObQuotaRisk === 'function') evaluateObQuotaRisk();
  const banner = document.getElementById('onboardingQuickBanner');
  if (banner) {
    const hasAllow = ((status.allowGroups || []).length > 0) || ((status.allowPrivate || []).length > 0) || Boolean(status.ownerQQ);
    const obConn = Boolean(obStatus && obStatus.connected);
    banner.hidden = obConn && hasAllow;
    const bannerBtn = document.getElementById('onboardingBannerBtn');
    if (!obConn) {
      document.getElementById('onboardingBannerTitle').textContent = '🔌 第一步：接入你的 OneBot v11 机器人（NapCat / LLOneBot / Lagrange）';
      document.getElementById('onboardingBannerDesc').textContent = status.reverseWsUrl
        ? `推荐直接在机器人客户端添加反向 WebSocket 地址：${status.reverseWsUrl}，或点击右侧按钮进入向导配置。`
        : '点击右侧按钮打开可视化接入向导，支持反向/正向 WebSocket 热切换与一键测试。';
      if (bannerBtn) {
        bannerBtn.dataset.view = 'onboarding';
        bannerBtn.textContent = '打开接入向导 →';
      }
    } else if (!hasAllow) {
      document.getElementById('onboardingBannerTitle').textContent = '✅ OneBot 机器人已连上！还差最后一步：勾选白名单群或管理员 QQ';
      document.getElementById('onboardingBannerDesc').textContent = '为安全起见默认不响应未授权群聊，点击右侧按钮直接勾选要让猫猫进驻的 QQ 群。';
      if (bannerBtn) {
        bannerBtn.dataset.view = 'sessions';
        bannerBtn.dataset.target = 'section-sessions';
        bannerBtn.textContent = '前往勾选白名单 →';
      }
    }
  }
  const ovRole = document.getElementById('metricOverviewRole');
  const ovRoleHint = document.getElementById('metricOverviewRoleHint');
  if (ovRole) ovRole.textContent = status.role || '默认人格';
  if (ovRoleHint) {
    const stateText = status.roleMode === 'silent' ? '已静默' : '发言中';
    ovRoleHint.textContent = `${stateText} · 切换角色 ↗`;
  }
  if (currentConsolePage === 'overview' || lastOverviewCostFetchAt === 0) {
    void refreshOverviewCostMetric();
  }
  document.getElementById('accessSummary').textContent = '管理员 ' + (status.ownerQQ || '未设置') + ' · ' + (status.allowGroups || []).length + ' 个白名单群 · ' + (status.allowPrivate || []).length + ' 位白名单好友';
  document.getElementById('lastUpdated').textContent = '状态同步于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
  document.getElementById('connectionAlert').hidden = true;
  const silent = status.roleMode === 'silent';
  for (const [id, active] of [['silentOn', silent], ['silentOff', !silent]]) {
    const button = document.getElementById(id);
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  renderSidebarServiceMonitor(status);
}
function setConnectionError(error) {
  document.getElementById('statusText').className = 'status-badge offline';
  document.getElementById('metricDsh').textContent = '连接中断';
  document.getElementById('metricDsh').className = 'err';
  document.getElementById('metricDshHint').textContent = '当前状态可能已过期';
  // 上游健康也一起过期：桥接都联系不上时，别让上一次的 OneBot 网关 结论继续挂着。
  document.getElementById('metricOnebot').textContent = '未知';
  document.getElementById('metricOnebot').className = '';
  document.getElementById('metricOnebotHint').textContent = '当前状态可能已过期';
  document.getElementById('onebotWarn').style.display = 'none';
  const alert = document.getElementById('connectionAlert');
  alert.textContent = error.message === '未授权' ? '访问令牌无效或已取消输入。请使用启动日志中的控制台链接重新打开。' : '无法连接桥接服务，当前显示的是上次同步结果。请检查桥接是否运行，或刷新页面重试。';
  alert.hidden = false;
  renderSidebarServiceMonitor(null);
}
document.getElementById('refreshConsole').addEventListener('click', async function () {
  if (!(await uiConfirm('确定重启插件后台服务吗？\n白名单、角色卡与猫猫记忆均会完整保留。'))) return;
  this.disabled = true;
  if (typeof showConsoleToast === 'function') {
    showConsoleToast('🔄 正在重启插件后台…');
  }
  try {
    try {
      await api('/api/restart?recycle=1', 'POST', {});
    } catch {}
    await new Promise((r) => setTimeout(r, 1200));
    let restarted = false;
    for (let i = 0; i < 18; i += 1) {
      try {
        const st = await api('/api/status');
        if (st?.ok !== false) {
          restarted = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 800));
    }
    if (restarted) {
      if (typeof window.triggerPageCardCascade === 'function') {
        window.triggerPageCardCascade(currentConsolePage);
      }
      const tasks = [refresh(), refreshSessions(), refreshPending(), refreshSocialStatus(), refreshV2Activity(), refreshDshModel(false), refreshOverviewCostMetric({ force: true })];
      if (currentConsolePage === 'persona') {
        tasks.push(refreshRoles({ force: true }));
        if (typeof refreshSharedMemory === 'function') tasks.push(refreshSharedMemory({ fillForm: false }));
      }
      if (currentConsolePage === 'memory' && typeof refreshSqliteMemoryOverview === 'function') {
        tasks.push(refreshSqliteMemoryOverview());
      }
      if (currentConsolePage === 'sessions') {
        if (typeof loadOnboardingConfig === 'function') tasks.push(loadOnboardingConfig());
        if (typeof fetchContactsQuietly === 'function') tasks.push(fetchContactsQuietly({ manual: false }));
      }
      if (currentConsolePage === 'bilibili' && typeof refreshBiliAdmin === 'function') tasks.push(refreshBiliAdmin({ verify: true, fillForm: false }));
      if (currentConsolePage === 'douyin' && typeof refreshDouyinAdmin === 'function') tasks.push(refreshDouyinAdmin({ fillForm: false }));
      if (currentConsolePage === 'live' && typeof refreshLiveStatus === 'function') tasks.push(refreshLiveStatus());
      await Promise.allSettled(tasks);
      if (typeof showConsoleToast === 'function') {
        showConsoleToast('✅ 插件已重启完成');
      }
    } else if (typeof showConsoleToast === 'function') {
      showConsoleToast('⚠️ 重启指令已发送，后台仍在启动中，请稍候片刻');
    }
  } finally {
    this.disabled = false;
  }
});

// Attach real accessible names to the original form controls, including paired min/max inputs.
document.querySelectorAll('input,select,textarea').forEach(input => {
  if (input.labels?.length || input.hasAttribute('aria-label')) return;
  let label = input.previousElementSibling;
  while (label && label.tagName !== 'LABEL') label = label.previousElementSibling;
  if (label) {
    const siblings = [];
    let next = label.nextElementSibling;
    while (next && next.tagName !== 'LABEL') {
      if (next.matches('input,select,textarea')) siblings.push(next);
      next = next.nextElementSibling;
    }
    input.setAttribute('aria-label', label.textContent.trim() + (siblings.length > 1 ? (siblings.indexOf(input) === 0 ? '（下限）' : '（上限）') : ''));
  } else {
    const names = { consoleTokenInput: '新的控制台访问令牌', closedPreset: '封闭 Agent 预设', tsKind: '测试消息目标类型', sStateKey: '一代仿真会话', v2SessionSelect: '发言模式白名单会话', slangLimitCand: '候选词显示数量', slangLimitConfirmed: '已确认词显示数量', slangLimitRejected: '已拒绝词显示数量', dshModelSelect: '模型选择', dshEffortSelect: '思考强度', liveSessionFilter: '实时围观会话筛选', liveInjectSelect: '插话目标会话选择', liveInjectKey: '插话目标会话 key', liveInjectText: '管理员插话指令' };
    input.setAttribute('aria-label', names[input.id] || input.placeholder || input.closest('section')?.querySelector('h2')?.textContent || '设置');
  }
});
const primaryActions = ['roleSet','roleCreate','socialSave','v2ConfigSave','v2ConfigSaveTop','secSave','consoleTokenSave','tsSend','slangAdd','slangConfigSave','slangModalDirectConfirm','dshEffortSave','liveInjectSend'];
primaryActions.forEach(id => document.getElementById(id)?.classList.add('primary'));
document.querySelectorAll('.meta[id$="Msg"], .meta[id$="Msg2"]').forEach(el => el.setAttribute('role','status'));
document.getElementById('section-mode').querySelector('h2').dataset.note = '选择后即时生效';
document.getElementById('section-activity').querySelector('h2').dataset.note = '每 3 秒自动同步';

const searchInput = document.getElementById('consoleSearch');
const searchResults = document.getElementById('searchResults');
const featureIndex = [];
document.querySelectorAll('section[data-page]').forEach(section => {
  if (section.style.display === 'none') return;
  const page = section.dataset.page;
  const secTitle = section.querySelector('h2')?.textContent || section.querySelector('strong')?.textContent || page;
  featureIndex.push({ page, label: secTitle, target: section });
  section.querySelectorAll('details.settings-group>summary,input,textarea,select').forEach(el => {
    if (el.closest('[hidden]')) return;
    const det = el.closest('details.settings-group');
    if (det && (det.hidden || det.style.display === 'none')) return;
    let label = el.tagName === 'SUMMARY' ? el.textContent : (el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.placeholder);
    if (label) featureIndex.push({ page, label: label.trim(), target: el });
  });
});
function closeConsoleSearch() { searchResults.hidden = true; searchInput.setAttribute('aria-expanded','false'); }
searchInput.addEventListener('input', () => {
  const query = searchInput.value.trim().toLowerCase();
  searchResults.replaceChildren();
  if (!query) return closeConsoleSearch();
  const matches = featureIndex.filter(entry => ((consolePages[entry.page]?.[0] || entry.page) + entry.label + entry.target.id).toLowerCase().includes(query)).slice(0,12);
  if (!matches.length) { const empty = document.createElement('p'); empty.textContent = '未找到匹配功能，试试「唤醒」「白名单」或「表情」。'; searchResults.append(empty); }
  matches.forEach(entry => {
    const button = document.createElement('button');
    const title = document.createElement('span'); title.textContent = entry.label;
    const caption = document.createElement('small'); caption.textContent = consolePages[entry.page]?.[0] || entry.page;
    button.append(title,caption);
    button.addEventListener('click', () => {
      setConsolePage(entry.page);
      let ancestor = entry.target.closest('details');
      while (ancestor) { ancestor.open = true; ancestor = ancestor.parentElement.closest('details'); }
      if (entry.target.closest('.slang-panel')) {
        const panels = { slangPanelCandidate: 'candidate', slangPanelConfirmed: 'confirmed', slangPanelRejected: 'rejected' };
        setSlangTab(panels[entry.target.closest('.slang-panel').id]);
      }
      entry.target.scrollIntoView({ block:'center', behavior:'instant' });
      if (!entry.target.hasAttribute('tabindex') && !entry.target.matches('input,textarea,select,button,summary')) entry.target.tabIndex = -1;
      entry.target.focus({ preventScroll:true });
      entry.target.classList.add('search-highlight');
      setTimeout(() => entry.target.classList.remove('search-highlight'), 2000);
    });
    searchResults.append(button);
  });
  searchResults.hidden = false;
  searchInput.setAttribute('aria-expanded','true');
});
searchInput.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeConsoleSearch();
  if ((event.key === 'ArrowDown' || event.key === 'Enter') && !searchResults.hidden) { event.preventDefault(); searchResults.querySelector('button')?.focus(); }
});
document.addEventListener('click', event => { if (!event.target.closest('.search-wrap')) closeConsoleSearch(); });
searchResults.addEventListener('keydown', event => { if (event.key === 'Escape') { closeConsoleSearch(); searchInput.focus(); } });

// Keyboard support for the existing editor dialog without replacing its save flow.
let modalPreviousFocus;
const slangOverlay = document.getElementById('slangModalOverlay');
new MutationObserver(() => {
  if (slangOverlay.classList.contains('open')) {
    modalPreviousFocus = document.activeElement;
    document.getElementById('slangModalMeaning').focus();
  } else modalPreviousFocus?.focus();
}).observe(slangOverlay, { attributes:true, attributeFilter:['class'] });
slangOverlay.addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); closeSlangModal(); }
  if (event.key === 'Tab') {
    const controls = [...slangOverlay.querySelectorAll('button,input,textarea,select')].filter(el => !el.disabled && el.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
});
const tokenToggle = document.createElement('button');
tokenToggle.id = 'consoleTokenToggle'; tokenToggle.className = 'small'; tokenToggle.textContent = '显示令牌'; tokenToggle.type = 'button'; tokenToggle.setAttribute('aria-pressed','false');
tokenToggle.addEventListener('click', () => {
  const input = document.getElementById('consoleTokenInput');
  const visible = input.type === 'password';
  input.type = visible ? 'text' : 'password';
  tokenToggle.textContent = visible ? '隐藏令牌' : '显示令牌';
  tokenToggle.setAttribute('aria-pressed',String(visible));
});
document.getElementById('consoleTokenInput').after(tokenToggle);
