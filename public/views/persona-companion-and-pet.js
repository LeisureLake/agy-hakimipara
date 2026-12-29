function companionNode(id) {
  return document.getElementById(id);
}
// ── 动态二维心情与每日生活日程 ──────────────────────────────────────────────
let compFormLoaded = false;
function renderCompanionState(data, { fillForm = false } = {}) {
  const mood = data?.mood || {};
  const cfg = data?.config || {};
  const sch = data?.schedule || {};
  const badge = companionNode('compMoodBadge');
  if (badge) {
    badge.textContent = `${mood.icon || '😌'} ${mood.label || '平静自然'}${mood.isLateNight ? ' · 🌙深夜时段' : ''}`;
    if (mood.color) badge.style.borderColor = mood.color;
  }
  const reasonEl = companionNode('compMoodReason');
  if (reasonEl) {
    const tonePart = mood.toneHint ? `语气倾向：${mood.toneHint}` : '';
    const srcPart = mood.lastReason ? `最近波动原因：${mood.lastReason}` : '';
    reasonEl.textContent = [tonePart, srcPart].filter(Boolean).join(' ｜ ') || '按日常节奏运转中';
  }
  const valence = Number(mood.valence);
  const arousal = Number(mood.arousal);
  const v = Number.isFinite(valence) ? valence : 12;
  const a = Number.isFinite(arousal) ? arousal : 48;
  const vVal = companionNode('compValenceVal');
  const vBar = companionNode('compValenceBar');
  const aVal = companionNode('compArousalVal');
  const aBar = companionNode('compArousalBar');
  if (vVal) vVal.textContent = v >= 0 ? `+${v}` : String(v);
  if (vBar) vBar.style.width = `${Math.min(100, Math.max(0, Math.round(((v + 100) / 200) * 100)))}%`;
  if (aVal) aVal.textContent = String(a);
  if (aBar) aBar.style.width = `${Math.min(100, Math.max(0, Math.round(a)))}%`;
  if (fillForm || !compFormLoaded) {
    compFormLoaded = true;
    const setChk = (id, flag) => {
      const el = companionNode(id);
      if (el) el.checked = Boolean(flag);
    };
    setChk('compMoodEnabled', cfg.moodEnabled !== false);
    setChk('compScheduleEnabled', cfg.scheduleEnabled !== false);
    setChk('compInjectPrompt', cfg.injectPrompt !== false);
    const pools = cfg.customSlotPools && typeof cfg.customSlotPools === 'object' ? cfg.customSlotPools : {};
    document.querySelectorAll('[data-comp-slot-pool]').forEach((inp) => {
      const k = inp.dataset.compSlotPool;
      if (k && document.activeElement !== inp) inp.value = Array.isArray(pools[k]) ? pools[k].join(' ｜ ') : '';
    });
  }
  const dateEl = companionNode('compScheduleDate');
  if (dateEl) dateEl.textContent = sch.dateStr || '--';
  const realEl = companionNode('compRealActNote');
  if (realEl) {
    realEl.textContent = sch.realActivityActive && sch.realActivity?.activity ? `🔥 实时动态覆盖中：${sch.realActivity.activity}` : '';
  }
  const listEl = companionNode('compScheduleList');
  if (listEl) {
    const slots = Array.isArray(sch.slots) ? sch.slots : [];
    const curIdx = Number.isInteger(sch.currentSlotIndex) ? sch.currentSlotIndex : -1;
    listEl.innerHTML = slots.length
      ? slots
          .map((s, idx) => {
            const isCur = idx === curIdx;
            const border = isCur ? '1.5px solid rgba(16,185,129,0.72)' : '1px solid rgba(148,163,184,0.18)';
            const bg = isCur ? 'rgba(16,185,129,0.10)' : 'rgba(148,163,184,0.06)';
            return (
              `<div style="padding:8px 10px;border-radius:10px;border:${border};background:${bg}">` +
              `<div style="font-size:12px;font-weight:600">${isCur ? '🟢 此刻 · ' : ''}${esc(s.label)} <span class="meta">(${esc(s.rangeText)})</span></div>` +
              `<div class="meta" style="margin-top:4px">${esc(s.activity)}</div>` +
              `</div>`
            );
          })
          .join('')
      : '<span class="meta">暂无今日日程</span>';
  }
  const previewEl = companionNode('compPromptPreview');
  if (previewEl) {
    previewEl.textContent = data?.promptPreview ? `唤醒实际注入预览：${data.promptPreview}` : '当前已关闭唤醒注入，不会向对话追加心情与日常行。';
  }
}
async function refreshCompanionState({ fillForm = false } = {}) {
  if (typeof loadAgySchedule === 'function') void loadAgySchedule({ fillForm });
  try {
    const r = await api('/api/companion/status');
    if (r?.ok) renderCompanionState(r, { fillForm });
  } catch {
    globalThis.noteFallback?.('persona-companion-and-pet:fallback:refreshCompanionState.api');
  }
}
document.querySelectorAll('[data-comp-preset]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const preset = btn.dataset.compPreset || 'calm';
    btn.disabled = true;
    try {
      const r = await api('/api/companion/mood', 'POST', { preset });
      if (r?.ok) {
        renderCompanionState(r, { fillForm: false });
        showConsoleToast(`已调整心情为「${r.mood?.label || preset}」`);
      }
    } finally {
      btn.disabled = false;
    }
  });
});
companionNode('compSaveCfgBtn')?.addEventListener('click', async function () {
  const msgEl = companionNode('compCfgMsg');
  this.disabled = true;
  if (msgEl) {
    msgEl.textContent = '保存中…';
    msgEl.className = 'meta';
  }
  try {
    const customSlotPools = {};
    document.querySelectorAll('[data-comp-slot-pool]').forEach((inp) => {
      const k = inp.dataset.compSlotPool;
      const items = String(inp.value || '')
        .split(/[|\n｜;；]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (k && items.length) customSlotPools[k] = items;
    });
    const payload = {
      moodEnabled: Boolean(companionNode('compMoodEnabled')?.checked),
      scheduleEnabled: Boolean(companionNode('compScheduleEnabled')?.checked),
      injectPrompt: Boolean(companionNode('compInjectPrompt')?.checked),
      customSlotPools,
    };
    const r = await api('/api/companion/config', 'POST', { config: payload });
    if (r?.ok) {
      renderCompanionState(r, { fillForm: true });
      if (msgEl) {
        msgEl.textContent = '✅ 已保存并立即生效';
        msgEl.className = 'meta ok';
      }
      showConsoleToast('✅ 已保存心情与生活轨迹配置');
    } else if (msgEl) {
      msgEl.textContent = '❌ ' + (r?.error || '保存失败');
      msgEl.className = 'meta err';
    }
  } finally {
    this.disabled = false;
  }
});
companionNode('compRegenScheduleBtn')?.addEventListener('click', async function () {
  this.disabled = true;
  try {
    const r = await api('/api/companion/schedule/regenerate', 'POST', {});
    if (r?.ok) {
      renderCompanionState(r, { fillForm: false });
      showConsoleToast('📅 已重新生成今日生活日程');
    }
  } finally {
    this.disabled = false;
  }
});
// ── 「人设与声线」顶部液态分段导航切换与记忆 ────────────────────────────────
const PERSONA_TAB_KEY = 'hakimi_persona_tab';
let currentPersonaTab = 'role';
try {
  const savedTab = localStorage.getItem(PERSONA_TAB_KEY);
  if (['role', 'studio', 'voice', 'mood', 'style', 'stickers', 'pet'].includes(savedTab)) currentPersonaTab = savedTab;
} catch {
  globalThis.noteFallback?.('persona-companion-and-pet:lookup:getItem');
}
var __personaLazyTimer = 0;
var __personaTabFetchAt = { studio: 0, mood: 0, stickers: 0, pet: 0 };
function buildPetEmbedOrPopupUrl(mode = 'embed') {
  if (window.__CAT_MCP_APP__ || !/^https?:$/i.test(window.location.protocol || '')) {
    return '';
  }
  try {
    const u = new URL('/pet', window.location.origin);
    const sidecarBoot = window.__CAT_SIDECAR__ || null;
    const qs = new URLSearchParams(window.location.search);
    const consoleTok =
      (sidecarBoot && sidecarBoot.consoleToken) ||
      (typeof safeStorageGet === 'function' ? safeStorageGet('consoleToken') || safeStorageGet('qq_bridge_console_token') : '') ||
      (!sidecarBoot?.embedded ? qs.get('token') : '') ||
      '';
    const sidecarTok = (sidecarBoot && sidecarBoot.sidecarToken) || qs.get('sidecarToken') || (sidecarBoot?.embedded ? qs.get('token') : '') || '';
    if (consoleTok) u.searchParams.set('token', consoleTok);
    if (sidecarTok) u.searchParams.set('sidecarToken', sidecarTok);
    u.searchParams.set('mode', mode);
    return u.toString();
  } catch {
    return '';
  }
}
let petFloatPollTimer = null;
const petCrossPetDataUrlCache = new Map();
async function loadMcpCrossPetPose(poseName = 'idle') {
  const img = companionNode('petMcpCrossPetImg');
  if (!img) return;
  const file = `${poseName}.webp`;
  img.dataset.pose = poseName;
  if (petCrossPetDataUrlCache.has(file)) {
    img.hidden = false;
    img.src = petCrossPetDataUrlCache.get(file);
    return;
  }
  try {
    const loader = typeof window.__catFetchChunkedImageDataUrl === 'function' ? window.__catFetchChunkedImageDataUrl : (u) => api(u);
    const r = await loader(`/api/pet/crosspet-art?name=${encodeURIComponent(file)}&format=json`);
    if (r?.ok && r.dataUrl) {
      petCrossPetDataUrlCache.set(file, r.dataUrl);
      if (img.dataset.pose === poseName) {
        img.hidden = false;
        img.src = r.dataUrl;
      }
    } else if (r?.notInstalled) {
      img.hidden = true;
    }
  } catch {
    globalThis.noteFallback?.('persona-companion-and-pet:lookup:loadMcpCrossPetPose.loader');
  }
}
function setPetElTextKeepSvg(el, text) {
  if (!el) return;
  const svg = el.querySelector('svg.lg-sf-ico');
  if (svg) {
    const clone = svg.cloneNode(true);
    el.textContent = '';
    el.append(clone, document.createTextNode(text));
  } else {
    el.textContent = text;
  }
}
function isEmbeddedConsoleFrame() {
  try {
    if (typeof window === 'undefined') return false;
    if (window.__CAT_SIDECAR__ || window.__CAT_MCP_APP__) return true;
    if (window.top && window.self !== window.top) return true;
    if (typeof navigator !== 'undefined' && /Electron/i.test(navigator.userAgent || '')) return true;
    return false;
  } catch {
    return true;
  }
}
function syncPetOverlayCompositorGuard(_enabled, _float) {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  if (!root?.dataset) return;
  // 凡运行于 Antigravity 客户端内嵌环境（cat_studio Electron <webview>、MCP App <iframe> 或客户端主窗口），
  // 无论内置桌宠或外部独立 hagemi-pet 插件是否开启，统一保持合成防线常驻，仅在外部系统浏览器全屏打开时放开原生 backdrop-filter
  root.dataset.petOverlay = isEmbeddedConsoleFrame() ? '1' : '0';
}
function renderPetArtwork(fl) {
  const artPill = companionNode('petArtPackPill');
  const artDesc = companionNode('petArtPackDesc');
  const artInstallBtn = companionNode('petArtInstallBtn');
  const artMirrorBtn = companionNode('petArtMirrorBtn');
  const artUninstallBtn = companionNode('petArtUninstallBtn');
  const art = fl.artPack || {};
  const artInstalled = Boolean(fl.artInstalled || art.installed);
  if (artPill) {
    if (fl.artInstalling) {
      artPill.textContent = '正在下载立绘包…';
      artPill.className = 'pill y';
    } else if (artInstalled) {
      const mb = art.bytesOnDisk ? `${(art.bytesOnDisk / 1024 / 1024).toFixed(1)}MB` : '6.4MB';
      artPill.textContent =
        art.source === 'shared-local' ? `已就绪（复用本机缓存 · ${art.installedWebpCount || 238} 张）` : `已安装 (${art.installedWebpCount || 238} 张 · ${mb})`;
      artPill.className = 'pill g';
    } else {
      artPill.textContent = '未下载（当前内置轻量矢量兜底）';
      artPill.className = 'pill';
    }
  }
  if (artDesc) {
    artDesc.textContent = artInstalled
      ? 'CrossPet 分层立绘包已保存在本地独立数据目录，后续插件在线热更新无需重复下载。'
      : '主更新包仅含轻量代码（确保日常在线升级秒级完成）；首次使用桌宠可在此单独下载 CrossPet 分层立绘包（约 6.4MB，SHA-256 校验，随时可卸载）。';
  }
  if (artInstallBtn) artInstallBtn.hidden = artInstalled || Boolean(fl.artInstalling);
  if (artMirrorBtn) artMirrorBtn.hidden = artInstalled || Boolean(fl.artInstalling);
  if (artUninstallBtn) artUninstallBtn.hidden = !art.canUninstall || Boolean(fl.artInstalling);
  return artInstalled;
}
function setPersonaMainTab(tab, { animate = true } = {}) {
  const valid = ['role', 'studio', 'voice', 'mood', 'style', 'stickers', 'pet'];
  const prevTab = currentPersonaTab || 'role';
  currentPersonaTab = valid.includes(tab) ? tab : 'role';
  const onPersonaPage = typeof currentConsolePage === 'string' && currentConsolePage === 'persona';
  const motion =
    typeof window.resolveTabDirection === 'function'
      ? window.resolveTabDirection(valid, prevTab, currentPersonaTab)
      : { dir: 1, span: 1, changed: prevTab !== currentPersonaTab };
  try {
    localStorage.setItem(PERSONA_TAB_KEY, currentPersonaTab);
  } catch {
    globalThis.noteFallback?.('persona-companion-and-pet:fallback:setPersonaMainTab.setItem');
  }
  document.querySelectorAll('#personaMainTabs [data-persona-tab]').forEach((btn) => {
    const active = btn.dataset.personaTab === currentPersonaTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  // Read-Before-Write：先在面板 DOM 显隐变更前读取几何位置启动滑块，杜绝强制同步重排
  const seg = companionNode('personaMainTabs')?.__lgSeg;
  if (seg && typeof seg.sync === 'function') {
    seg.sync();
  }
  const allPanels = Array.from(document.querySelectorAll('[data-persona-panel]'));
  const prevPanels = allPanels.filter((p) => !p.hidden && !p.classList.contains('persona-tab-hidden'));
  const nextPanels = [];
  const applyDom = () => {
    allPanels.forEach((panel) => {
      const k = panel.dataset.personaPanel;
      const visible = k === currentPersonaTab;
      panel.classList.toggle('persona-tab-hidden', !visible);
      if (k === 'studio' || k === 'voice' || k === 'mood' || k === 'stickers' || k === 'pet') {
        panel.classList.add('span-all');
      }
      if (visible) nextPanels.push(panel);
    });
  };
  if (animate && onPersonaPage && motion.changed && typeof window.transitionSubTabPanels === 'function') {
    window.transitionSubTabPanels({
      prevEls: prevPanels,
      nextEls: () => nextPanels,
      dir: motion.dir,
      span: motion.span,
      animate: true,
      applyVisibility: applyDom,
    });
  } else {
    applyDom();
  }
  if (currentPersonaTab === 'voice' && typeof syncTtsEnginePanels === 'function') {
    syncTtsEnginePanels();
  }
  // 大数据量子面板（生图参考图 / 日程时间轴 / 36 卡片表情库 / 悬浮桌宠）：45s 内已就绪则跳过重复拉取，首次进入错峰至 190ms 滑块着陆后挂载，确保滑块与面板切换 120fps 满帧零阻塞
  if (typeof __personaLazyTimer === 'number' && __personaLazyTimer) {
    clearTimeout(__personaLazyTimer);
    __personaLazyTimer = 0;
  }
  const targetTabNow = currentPersonaTab;
  const runPanelHydration = () => {
    __personaLazyTimer = 0;
    if (currentPersonaTab !== targetTabNow) return;
    const nowTs = Date.now();
    if (currentPersonaTab === 'studio' && typeof loadRefImages === 'function') {
      if (nowTs - (__personaTabFetchAt.studio || 0) > 45000) {
        __personaTabFetchAt.studio = nowTs;
        void loadRefImages();
      }
    } else if (targetTabNow === 'mood' && typeof loadAgySchedule === 'function') {
      if (nowTs - (__personaTabFetchAt.mood || 0) > 45000) {
        __personaTabFetchAt.mood = nowTs;
        void loadAgySchedule();
      }
    } else if (targetTabNow === 'stickers') {
      const hasStickerData = typeof stickerMgrLastData !== 'undefined' && Boolean(stickerMgrLastData);
      if (!hasStickerData || nowTs - (__personaTabFetchAt.stickers || 0) > 45000) {
        __personaTabFetchAt.stickers = nowTs;
        if (typeof loadStickerManager === 'function') void loadStickerManager();
        if (typeof loadKaomojiConfig === 'function') void loadKaomojiConfig();
      }
    } else if (targetTabNow === 'pet' && typeof loadDesktopPetConsolePanel === 'function') {
      void loadDesktopPetConsolePanel();
    }
  };
  if (animate && onPersonaPage && motion.changed) {
    __personaLazyTimer = setTimeout(runPanelHydration, 190);
  } else {
    runPanelHydration();
  }
}
(function initPetOverlayCompositorGuard() {
  syncPetOverlayCompositorGuard();
})();
