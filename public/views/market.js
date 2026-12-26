// ── 独立一级「插件商店」页面、本地插件安装与 GitHub MOD 仓库发布台控制器 (public/views/market.js) ─────
var marketState;
var marketTab;
var marketFilterMod;
var marketSort;
var marketQuery;
var marketSearchComposing;
var marketLoadError;
var marketBusy;
var marketListRequest;
var marketHighlightPluginId;
var MARKET_TAB_ORDER;
var HIDDEN_PLUGINS_STORAGE_KEY;
var extGuideCache;
var extPanelHtmlCache;
var __extPanelEntries;
var __extPanelMsgBound;
var __lastExtensionsPayload;
var MARKET_FALLBACK_MODULES;
var MKT_ICO;
var modPublishState;

function ensureMarketVarsInit() {
  if (marketState === undefined) marketState = null;
  if (!marketTab) marketTab = 'browse';
  if (marketFilterMod === undefined) marketFilterMod = '';
  if (!marketSort) marketSort = 'default';
  if (marketQuery === undefined) marketQuery = '';
  if (marketSearchComposing === undefined) marketSearchComposing = false;
  if (marketLoadError === undefined) marketLoadError = '';
  if (marketBusy === undefined) marketBusy = false;
  if (marketHighlightPluginId === undefined) marketHighlightPluginId = '';
  if (!Array.isArray(MARKET_TAB_ORDER)) MARKET_TAB_ORDER = ['browse', 'installed', 'source'];
  if (!HIDDEN_PLUGINS_STORAGE_KEY) HIDDEN_PLUGINS_STORAGE_KEY = 'agy-hakimipara-hidden-plugins';
  if (!(extGuideCache instanceof Map)) extGuideCache = new Map();
  if (!(extPanelHtmlCache instanceof Map)) extPanelHtmlCache = new Map();
  if (!Array.isArray(__extPanelEntries)) __extPanelEntries = [];
  if (__extPanelMsgBound === undefined) __extPanelMsgBound = false;
  if (__lastExtensionsPayload === undefined) __lastExtensionsPayload = null;
  if (!modPublishState || typeof modPublishState !== 'object') {
    modPublishState = { currentId: '', lastInspected: null, busy: false };
  }
  if (!(window.__installedExtensionsMap instanceof Map)) window.__installedExtensionsMap = new Map();
  if (!window.__extSchedulerState) window.__extSchedulerState = { enabled: false, allowedExtensions: [], maxAllowed: 8 };
  if (!window.__extCapsuleAliases || typeof window.__extCapsuleAliases !== 'object') {
    window.__extCapsuleAliases = Object.create(null);
  }
  if (!Array.isArray(MARKET_FALLBACK_MODULES)) {
    MARKET_FALLBACK_MODULES = [
      { id: 'daily', label: '日常工作台', description: '运行总览、实时围观、猫猫形象、长期记忆及日常效率类插件胶囊' },
      { id: 'behavior', label: '聊天行为', description: '发言模式、黑话词库、接梗互动与聊天节奏类插件胶囊' },
      { id: 'channels', label: '接入与频道', description: '机器人接入、群聊白名单、多平台频道与外部订阅桥接类插件胶囊' },
      { id: 'ops', label: '管理与运维', description: '令牌与花费、访问与安全、巡检备份、诊断工具及未归类插件胶囊' },
    ];
  }
  if (!MKT_ICO) {
    MKT_ICO = Object.freeze({
      download: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>',
      upload: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16"/></svg>',
      send: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>',
      package: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="M12 12v9"/><path d="m4 7.5 8 4.5 8-4.5"/></svg>',
      upgrade: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m8.5 11.5 3.5-3.5 3.5 3.5M12 8v8"/></svg>',
      refresh: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
      sliders: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="18" r="2"/></svg>',
      compass: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polygon points="16.2 7.8 14.1 14.1 7.8 16.2 9.9 9.9 16.2 7.8"/></svg>',
      globe: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/><path d="M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18"/></svg>',
      puzzle: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><path d="M17 14v6M14 17h6"/></svg>',
      shield: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 4.8-3.4 8-8 9-4.6-1-8-4.2-8-9V6z"/><path d="m9 12 2 2 4-4"/></svg>',
      warn: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m10.3 3.9-8.1 14a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3l-8.1-14a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4.5M12 17h.01"/></svg>',
      terminal: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17l5.5-5L4 7"/><path d="M12.5 19H20"/></svg>',
      bolt: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/></svg>',
    });
  }
}

ensureMarketVarsInit();

function isPublishablePluginItem(ext) {
  const id = String(ext?.id || '').trim().toLowerCase();
  if (!id || id.startsWith('test-') || id.startsWith('_') || id.startsWith('.')) return false;
  return !ext?.placeholder;
}

function cssAttrEsc(val) {
  const str = String(val ?? '');
  if (typeof CSS !== 'undefined' && CSS && typeof CSS.escape === 'function') return CSS.escape(str);
  return str.replace(/["\\]/g, '\\$&');
}

function resolveMarketPluginVisualIcon(ext, fallbackKey = 'puzzle') {
  ensureMarketVarsInit();
  const logic = globalThis.SidebarNavLogic;
  if (logic && typeof logic.resolvePluginIconKey === 'function' && typeof logic.renderPluginIconSvg === 'function') {
    const key = logic.resolvePluginIconKey(ext);
    return {
      key,
      svg: logic.renderPluginIconSvg(key, 'lg-sf-ico'),
    };
  }
  const fb = MKT_ICO[fallbackKey] ? fallbackKey : 'puzzle';
  return { key: fb, svg: MKT_ICO[fb] };
}

function patchMarketHtml(el, nextHtml) {
  if (!el) return false;
  if (typeof window.patchHtmlIfChanged === 'function' && el.childNodes) {
    return window.patchHtmlIfChanged(el, nextHtml);
  }
  const html = String(nextHtml ?? '');
  if (el.__mktHtmlSig === html && el.innerHTML !== '') return false;
  el.__mktHtmlSig = html;
  el.innerHTML = html;
  return true;
}

function renderMarketEmptyState({ icon = 'tray', title = '暂无插件', hint = '', compact = true } = {}) {
  if (typeof window.renderAppleEmptyState === 'function') {
    return window.renderAppleEmptyState({ icon, title, hint, compact });
  }
  const t = esc(title);
  const h = hint ? `<span class="apple-empty-hint">${esc(hint)}</span>` : '';
  return `<div class="apple-empty-state${compact ? ' is-compact' : ''}" role="status"><div class="apple-empty-copy"><span class="apple-empty-title">${t}</span>${h}</div></div>`;
}

function upgradeMarketDynamicControls(rootEl) {
  if (!rootEl) return;
  if (typeof window.scanAuroraSelects === 'function') {
    window.scanAuroraSelects(rootEl);
  } else if (typeof window.upgradeAuroraSelect === 'function' && typeof rootEl.querySelectorAll === 'function') {
    for (const sel of rootEl.querySelectorAll('select')) {
      window.upgradeAuroraSelect(sel);
    }
  }
  if (typeof window.__lgMonochromeIcons?.normalizeSubtree === 'function') {
    window.__lgMonochromeIcons.normalizeSubtree(rootEl);
  }
}

function normalizeMarketTabKey(tab) {
  ensureMarketVarsInit();
  const raw = String(tab || '').trim();
  if (raw === 'all' || raw === 'current') return 'browse';
  return MARKET_TAB_ORDER.includes(raw) ? raw : 'browse';
}

function getMarketTabButtons(track) {
  const root = track || document.getElementById('marketMainTabs');
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  return Array.from(root.querySelectorAll('.v2-main-tab')).filter((btn) => (
    Boolean(btn?.dataset?.marketTab || btn?.getAttribute?.('data-market-tab'))
  ));
}

function closestDatasetEl(startEl, stopEl, propName) {
  let cur = startEl;
  while (cur && cur !== stopEl) {
    if (cur.dataset && Object.hasOwn(cur.dataset, propName)) return cur;
    cur = cur.parentElement || null;
  }
  return null;
}

function ensureMarketTabsMounted() {
  const track = document.getElementById('marketMainTabs');
  if (!track || track.__lgSeg || typeof window.mountLiquidSegmented !== 'function') return track;
  window.mountLiquidSegmented(track, {
    itemSelector: '.v2-main-tab',
    activeClass: 'is-active',
    onPick: (btn) => {
      const nextKey = btn?.dataset?.marketTab || btn?.getAttribute?.('data-market-tab') || 'browse';
      setMarketTab(nextKey, { animate: true });
    },
  });
  return track;
}

function readHiddenPluginIds() {
  try {
    const raw = typeof safeStorageGet === 'function'
      ? safeStorageGet(HIDDEN_PLUGINS_STORAGE_KEY)
      : window.localStorage.getItem(HIDDEN_PLUGINS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.map((x) => String(x || '').trim()).filter(Boolean) : []);
  } catch {
    return new Set();
  }
}

function writeHiddenPluginIds(setObj) {
  const arr = [...(setObj instanceof Set ? setObj : new Set())].filter(Boolean);
  const val = JSON.stringify(arr);
  try {
    if (typeof safeStorageSet === 'function') safeStorageSet(HIDDEN_PLUGINS_STORAGE_KEY, val);
    else window.localStorage.setItem(HIDDEN_PLUGINS_STORAGE_KEY, val);
  } catch {}
}

window.readHiddenPluginIds = readHiddenPluginIds;
window.__getExtensionMarketList = function __getExtensionMarketList() {
  ensureMarketVarsInit();
  return Array.isArray(marketState?.list) ? marketState.list : [];
};

window.setPluginCapsuleHidden = function setPluginCapsuleHidden(extId, hidden, opts) {
  const clean = String(extId || '').trim();
  if (!clean) return false;
  const set = readHiddenPluginIds();
  if (hidden) set.add(clean);
  else set.delete(clean);
  writeHiddenPluginIds(set);
  if (!opts || !opts.skipRemoteSync) {
    window.__catSidebarPrefs?.scheduleSync?.(120);
  }
  if (__lastExtensionsPayload && typeof renderExtensionsTable === 'function') {
    renderExtensionsTable(__lastExtensionsPayload);
  } else {
    window.syncInstalledExtensionsData?.(__lastExtensionsPayload || { extensions: [...window.__installedExtensionsMap.values()] });
  }
  if (typeof currentConsolePage === 'string' && currentConsolePage === `ext:${clean}`) {
    window.renderExtensionCapsulePage?.(clean);
  }
  if ((!opts || !opts.silent) && typeof showConsoleToast === 'function') {
    showConsoleToast(hidden ? `已将「${clean}」移入侧边栏「已隐藏插件」` : `已恢复显示「${clean}」侧边栏胶囊`);
  }
  return Boolean(hidden);
};

const EXT_SCHED_API='/api/extensions/scheduler';
const getExtSched=()=>window.__extSchedulerState||{enabled:false,allowedExtensions:[],maxAllowed:8};
const setExtSched=(s)=>{if(s&&typeof s==='object'){window.__extSchedulerState={enabled:s.enabled===true,allowedExtensions:Array.isArray(s.allowedExtensions)?[...s.allowedExtensions]:[],maxAllowed:Number(s.maxAllowed)||8};window.__extSchedulerLoaded=1;}};
const loadExtSched=(cb)=>{
  if(window.__extSchedulerLoaded||typeof api!=='function')return;
  if(!window.__extSchedulerLoading)window.__extSchedulerLoading=Promise.resolve(api(EXT_SCHED_API)).then((r)=>{if(r?.ok&&r.scheduler){setExtSched(r.scheduler);return true;}return false;}).catch(()=>false).finally(()=>{window.__extSchedulerLoading=null;});
  if(typeof cb==='function')window.__extSchedulerLoading.then((ok)=>{if(ok)cb();});
};
let __extSchedSaveChain=Promise.resolve();
async function saveExtSched(el,body,ok,msg,err){
  el.disabled=true;
  const run=async()=>{
    try{const r=await api(EXT_SCHED_API,'POST',body);if(!r?.ok){err?.();return uiAlert(r?.error||'操作失败');}setExtSched(r.scheduler);ok();showConsoleToast(msg);}
    catch(e){err?.();return uiAlert(e?.message||'操作失败');}
    finally{el.disabled=false;}
  };
  const task=__extSchedSaveChain.then(run,run);
  __extSchedSaveChain=task.catch(()=>{});
  return task;
}

window.syncInstalledExtensionsData = function syncInstalledExtensionsData(data) {
  setExtSched(data?.scheduler);
  if (data && Array.isArray(data.extensions)) {
    __lastExtensionsPayload = data;
  }
  const list = Array.isArray(data?.extensions)
    ? data.extensions
    : [...window.__installedExtensionsMap.values()];
  const map = new Map();
  const aliases = Object.create(null);
  const reservedPages = typeof consolePages === 'object' && consolePages ? consolePages : {};
  const reservedAliases = typeof consolePageAliases === 'object' && consolePageAliases ? consolePageAliases : {};
  for (const ext of list) {
    if (!ext || !ext.id) continue;
    map.set(ext.id, ext);
    const capId = String(ext.capsuleId || '').trim();
    if (capId && !Object.hasOwn(reservedPages, capId) && !Object.hasOwn(reservedAliases, capId)) {
      aliases[capId] = `ext:${ext.id}`;
    }
  }
  window.__installedExtensionsMap = map;
  window.__extCapsuleAliases = aliases;
  if (typeof window.syncSidebarPluginCapsules === 'function') {
    window.syncSidebarPluginCapsules(list, readHiddenPluginIds());
  }
  if (typeof currentConsolePage === 'string' && currentConsolePage.startsWith('ext:')) {
    const viewingId = currentConsolePage.slice(4);
    if (map.has(viewingId)) {
      window.renderExtensionCapsulePage?.(viewingId);
    } else if (typeof setConsolePage === 'function') {
      setConsolePage('overview');
    }
  }
};

function buildExtensionSettingsHtml(ext, { idPrefix = 'ext_cfg_' } = {}) {
  const id = esc(ext.id);
  const settings = Array.isArray(ext.settings) ? ext.settings : [];
  const cfg = ext.config && typeof ext.config === 'object' ? ext.config : {};
  const maskedMap = ext.secretConfigured && typeof ext.secretConfigured === 'object' ? ext.secretConfigured : {};

  if (settings.length > 0) {
    const fieldsHtml = settings.map((s) => {
      const k = esc(s.key);
      const val = cfg[s.key];
      const fieldId = `${idPrefix}${id}_${k}`;
      const descHtml = s.description ? `<div class="meta u-mt-4">${esc(s.description)}</div>` : '';
      if (s.type === 'boolean') {
        return `<div class="ext-field-row is-bool">
          <div class="ext-field-copy"><label for="${fieldId}" class="ext-field-label">${esc(s.label)}</label>${descHtml}</div>
          <div class="ext-field-ctrl"><label class="v2-switch"><input type="checkbox" id="${fieldId}" data-ext-field="${k}" data-ext-type="boolean"${val === true ? ' checked' : ''}><span class="v2-switch-slider"></span></label></div>
        </div>`;
      }
      if (s.type === 'select') {
        const optsHtml = (Array.isArray(s.options) ? s.options : []).map((o) => {
          const ov = String(o.value ?? '');
          return `<option value="${esc(ov)}"${String(val ?? '') === ov ? ' selected' : ''}>${esc(o.label ?? ov)}</option>`;
        }).join('');
        return `<div class="ext-field-row">
          <div class="ext-field-copy"><label for="${fieldId}" class="ext-field-label">${esc(s.label)}</label>${descHtml}</div>
          <div class="ext-field-ctrl"><select id="${fieldId}" data-ext-field="${k}" data-ext-type="select" class="ext-field-input u-flex-1">${optsHtml}</select></div>
        </div>`;
      }
      if (s.type === 'textarea') {
        return `<div class="ext-field-row is-stack">
          <div class="ext-field-copy"><label for="${fieldId}" class="ext-field-label">${esc(s.label)}</label>${descHtml}</div>
          <div class="ext-field-ctrl"><textarea id="${fieldId}" data-ext-field="${k}" data-ext-type="textarea" rows="3" placeholder="${esc(s.placeholder || '')}" class="ext-field-input">${esc(val ?? '')}</textarea></div>
        </div>`;
      }
      if (s.type === 'number') {
        const minAttr = s.min !== undefined ? ` min="${esc(s.min)}"` : '';
        const maxAttr = s.max !== undefined ? ` max="${esc(s.max)}"` : '';
        const stepAttr = s.step !== undefined ? ` step="${esc(s.step)}"` : '';
        return `<div class="ext-field-row">
          <div class="ext-field-copy"><label for="${fieldId}" class="ext-field-label">${esc(s.label)}</label>${descHtml}</div>
          <div class="ext-field-ctrl"><input type="number" id="${fieldId}" data-ext-field="${k}" data-ext-type="number" value="${esc(val ?? 0)}"${minAttr}${maxAttr}${stepAttr} class="ext-field-input"></div>
        </div>`;
      }
      const isMasked = s.type === 'password' || s.secret === true;
      const inputType = isMasked ? 'password' : 'text';
      const ph = isMasked && maskedMap[s.key]
        ? '已配置（留空则保持不变）'
        : (s.placeholder || (isMasked ? '输入凭据…' : ''));
      return `<div class="ext-field-row">
        <div class="ext-field-copy"><label for="${fieldId}" class="ext-field-label">${esc(s.label)}${isMasked && maskedMap[s.key] ? ' <span class="pill g">已配</span>' : ''}</label>${descHtml}</div>
        <div class="ext-field-ctrl"><input type="${inputType}" id="${fieldId}" data-ext-field="${k}" data-ext-type="${inputType}" value="${isMasked ? '' : esc(val ?? '')}" placeholder="${esc(ph)}" autocomplete="off" class="ext-field-input"></div>
      </div>`;
    }).join('');
    return `<div class="ext-subpanel">
      <div class="ext-subpanel-head">
        <strong>${MKT_ICO.sliders}插件设置（实时生效）</strong>
        <button type="button" class="small primary" data-ext-save-cfg="${id}">保存设置</button>
      </div>
      <div class="ext-field-list" data-ext-form="${id}">${fieldsHtml}</div>
    </div>`;
  }
  const rawJsonText = JSON.stringify(cfg || {}, null, 2);
  return `<div class="ext-subpanel">
    <div class="ext-subpanel-head">
      <strong>${MKT_ICO.sliders}自定义 JSON 配置</strong>
      <button type="button" class="small primary" data-ext-save-json="${id}">保存 JSON 配置</button>
    </div>
    <textarea rows="4" data-ext-json-input="${id}" spellcheck="false" class="ext-json-textarea">${esc(rawJsonText)}</textarea>
  </div>`;
}

function buildExtensionActionsHtml(ext) {
  const id = esc(ext.id);
  const actions = (Array.isArray(ext.actions) ? ext.actions : []).filter((a) => !a?.hidden);
  if (!actions.length) return '';
  return `<div class="ext-subpanel">
    <div class="ext-subpanel-head"><strong>${MKT_ICO.bolt}快捷调试动作</strong></div>
    <div class="row" style="gap:8px;flex-wrap:wrap">
      ${actions.map((a) => `<button type="button" class="small" data-ext-action="${id}" data-ext-action-id="${esc(a.id)}" title="${esc(a.description || a.id)}">${esc(a.label || a.id)}</button>`).join('')}
    </div>
  </div>`;
}

function buildExtensionCommandHtml(ext) {
  const id = esc(ext.id);
  const cmds = Array.isArray(ext.commands) ? ext.commands : [];
  if (!cmds.length) return '';
  return `<div class="ext-subpanel">
    <div class="ext-subpanel-head"><strong>${MKT_ICO.terminal}试跑斜杠命令</strong></div>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
      <input type="text" data-ext-test-input="${id}" value="${esc(cmds[0])}" placeholder="输入测试指令，例如 ${esc(cmds[0])} 参数" style="flex:1;min-width:200px">
      <button type="button" class="small primary" data-ext-test-run="${id}">试跑</button>
    </div>
  </div>`;
}

function bindExtensionDetailControls(containerEl, { onAfterAction } = {}) {
  if (!containerEl) return;
  upgradeMarketDynamicControls(containerEl);

  containerEl.querySelectorAll('[data-ext-save-cfg]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = btn.dataset.extSaveCfg;
    const form = containerEl.querySelector(`[data-ext-form="${cssAttrEsc(id)}"]`);
    const outEl = containerEl.querySelector(`[data-ext-debug-out="${cssAttrEsc(id)}"]`);
    if (!form) return;
    const patch = {};
    form.querySelectorAll('[data-ext-field]').forEach((el) => {
      const k = el.dataset.extField;
      const t = el.dataset.extType;
      if (t === 'boolean') patch[k] = Boolean(el.checked);
      else if (t === 'number') patch[k] = Number(el.value);
      else if (t === 'password') {
        const s = String(el.value || '').trim();
        if (s) patch[k] = s;
      } else {
        patch[k] = el.value;
      }
    });
    btn.disabled = true;
    try {
      const r = await api('/api/extensions/config', 'POST', { id, config: patch });
      if (r?.ok) {
        if (typeof renderExtensionsTable === 'function') renderExtensionsTable(r);
        showConsoleToast(r.hookError ? `设置已保存，但回调报错：${r.hookError}` : `扩展 ${id} 设置已保存并生效`);
      } else if (outEl) {
        outEl.textContent = r?.error || '保存失败';
        outEl.className = 'meta err';
      }
    } finally {
      btn.disabled = false;
    }
  }));

  containerEl.querySelectorAll('[data-ext-save-json]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = btn.dataset.extSaveJson;
    const ta = containerEl.querySelector(`[data-ext-json-input="${cssAttrEsc(id)}"]`);
    const outEl = containerEl.querySelector(`[data-ext-debug-out="${cssAttrEsc(id)}"]`);
    if (!ta) return;
    let parsed;
    try {
      parsed = JSON.parse(ta.value || '{}');
    } catch (err) {
      if (outEl) { outEl.textContent = 'JSON 格式无效：' + (err?.message ?? err); outEl.className = 'meta err'; }
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      if (outEl) { outEl.textContent = '配置顶层必须是 JSON 对象 {...}'; outEl.className = 'meta err'; }
      return;
    }
    btn.disabled = true;
    try {
      const r = await api('/api/extensions/config', 'POST', { id, config: parsed, replaceAll: true });
      if (r?.ok) {
        if (typeof renderExtensionsTable === 'function') renderExtensionsTable(r);
        showConsoleToast(`扩展 ${id} JSON 配置已保存`);
      } else if (outEl) {
        outEl.textContent = r?.error || '保存失败';
        outEl.className = 'meta err';
      }
    } finally {
      btn.disabled = false;
    }
  }));

  containerEl.querySelectorAll('[data-ext-action]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = btn.dataset.extAction;
    const action = btn.dataset.extActionId;
    const outEl = containerEl.querySelector(`[data-ext-debug-out="${cssAttrEsc(id)}"]`);
    btn.disabled = true;
    if (outEl) { outEl.textContent = `正在执行 ${action}…`; outEl.className = 'meta'; }
    try {
      const r = await api('/api/extensions/action', 'POST', { id, action });
      if (outEl) {
        const resultText = typeof r?.result === 'string' ? r.result : JSON.stringify(r?.result ?? null, null, 2);
        if (r?.ok) {
          outEl.textContent = `动作「${action}」完成 (${r.elapsedMs ?? 0}ms)：\n${resultText}`;
          outEl.className = 'meta ok';
        } else {
          outEl.textContent = `动作「${action}」失败：${r?.error || '未知错误'}`;
          outEl.className = 'meta err';
        }
      }
      if (typeof onAfterAction === 'function') await onAfterAction(id, action, r);
    } finally {
      btn.disabled = false;
    }
  }));

  containerEl.querySelectorAll('[data-ext-test-run]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = btn.dataset.extTestRun;
    const inp = containerEl.querySelector(`[data-ext-test-input="${cssAttrEsc(id)}"]`);
    const outEl = containerEl.querySelector(`[data-ext-debug-out="${cssAttrEsc(id)}"]`);
    const text = inp?.value?.trim() || '';
    if (!text) return;
    btn.disabled = true;
    if (outEl) { outEl.textContent = `正在试跑 ${text}…`; outEl.className = 'meta'; }
    try {
      const r = await api('/api/extensions/test-command', 'POST', { id, text });
      if (outEl) {
        if (r?.ok) {
          outEl.textContent = `试跑成功 (${r.elapsedMs ?? 0}ms · handled=${Boolean(r.handled)})：\n${r.reply || JSON.stringify(r.rawResult ?? null)}`;
          outEl.className = 'meta ok';
        } else {
          outEl.textContent = `试跑失败：${r?.error || '未知错误'}`;
          outEl.className = 'meta err';
        }
      }
    } finally {
      btn.disabled = false;
    }
  }));
}

window.buildExtensionSettingsHtml = buildExtensionSettingsHtml;
window.buildExtensionActionsHtml = buildExtensionActionsHtml;
window.buildExtensionCommandHtml = buildExtensionCommandHtml;
window.bindExtensionDetailControls = bindExtensionDetailControls;

function renderSetupGuideHtml(ext, state) {
  const id = esc(ext.id);
  if (!ext.hasSetupGuide) return '';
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
  if (!guide) return '';

  const checksHtml = (guide.checks || []).map((c) => {
    const badgeCls = c.status === 'ok' ? 'g' : (c.status === 'warn' ? 'y' : (c.status === 'missing' ? 'r' : 'b'));
    const badgeTxt = c.status === 'ok' ? '就绪' : (c.status === 'warn' ? '可选' : (c.status === 'missing' ? '未配置' : '提示'));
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
  }).join('');

  const stepsHtml = (guide.steps || []).map((st, idx) => {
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
      ${(actBtn || linkBtn) ? `<div class="row" style="gap:8px;flex-wrap:wrap;margin-top:4px">${actBtn}${linkBtn}</div>` : ''}
    </div>`;
  }).join('');

  const linksHtml = (guide.links || []).length > 0
    ? `<div class="ext-guide-links">${guide.links.map((lk) => (
        `<a class="pill b" href="${esc(lk.url)}" target="_blank" rel="noopener noreferrer">${esc(lk.label)}${lk.license ? ` (${esc(lk.license)})` : ''} ↗</a>`
      )).join('')}</div>`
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
      if (typeof showConsoleToast === 'function') showConsoleToast('🌐 已在系统默认浏览器打开本地页面');
      return { ok: true, url: cleanUrl };
    }
  } catch {}
  let copied = false;
  try {
    if (typeof copyTextWithFallback === 'function') copied = await copyTextWithFallback(cleanUrl);
    else if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(cleanUrl);
      copied = true;
    }
  } catch {}
  try { window.open?.(cleanUrl, '_blank', 'noopener,noreferrer'); } catch {}
  if (typeof showConsoleToast === 'function') {
    showConsoleToast(copied ? `🌐 已复制本地地址到剪贴板：${cleanUrl}` : `🌐 请在浏览器打开：${cleanUrl}`);
  }
  return { ok: copied, url: cleanUrl, fallback: true };
}

function ensureExtensionPanelMessageBridge() {
  ensureMarketVarsInit();
  if (__extPanelMsgBound || typeof window.addEventListener !== 'function') return;
  __extPanelMsgBound = true;
  window.addEventListener('message', (ev) => {
    const data = ev?.data;
    if (!data || typeof data !== 'object') return;
    const type = String(data.type || '');
    if (type !== 'hakimi-ext-action' && type !== 'hakimi-ext-open-url' && type !== 'hakimi-ext-resize') return;
    __extPanelEntries = __extPanelEntries.filter((entry) => Boolean(entry?.iframe?.isConnected !== false));
    const entry = __extPanelEntries.find((item) => item?.iframe?.contentWindow && ev.source === item.iframe.contentWindow);
    if (!entry) return;

    const replyToIframe = (payload) => {
      try {
        entry.iframe.contentWindow?.postMessage(payload, '*');
      } catch {}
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
        replyToIframe({ type: 'hakimi-ext-open-result', reqId: data.reqId, ok: Boolean(res?.ok), error: res?.error || '' });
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
    }).then((r) => {
      replyToIframe({
        type: 'hakimi-ext-result',
        reqId: data.reqId,
        ok: Boolean(r?.ok),
        result: r?.result,
        error: r?.error || '',
      });
    }).catch((err) => {
      replyToIframe({
        type: 'hakimi-ext-result',
        reqId: data.reqId,
        ok: false,
        error: err?.message || String(err),
      });
    });
  });
}

async function mountExtensionSandboxedPanel(hostEl, { force = false } = {}) {
  ensureMarketVarsInit();
  if (!hostEl) return;
  const extId = String(hostEl.dataset?.extPanelHost || '').trim();
  const panelAction = String(hostEl.dataset?.extPanelAction || '').trim();
  if (!extId || !/^[a-zA-Z0-9_-]{1,48}$/.test(panelAction)) return;
  if (!force && hostEl.dataset.extPanelMounted === '1' && hostEl.querySelector?.('iframe')) return;

  const rawHeight = Number(hostEl.dataset?.extPanelHeight);
  const panelHeight = Number.isFinite(rawHeight) ? Math.max(320, Math.min(1200, Math.round(rawHeight))) : 740;
  const cacheKey = `${extId}:${panelAction}`;
  const reqSeq = String((Number(hostEl.dataset.extPanelSeq || '0') || 0) + 1);
  hostEl.dataset.extPanelSeq = reqSeq;

  let html = !force ? (extPanelHtmlCache.get(cacheKey) || '') : '';
  if (!html) {
    try {
      const r = await api('/api/extensions/action', 'POST', { id: extId, action: panelAction });
      if (hostEl.dataset.extPanelSeq !== reqSeq) return;
      if (!r?.ok) {
        hostEl.innerHTML = `<div class="meta err">交互面板加载失败：${esc(r?.error || '未知错误')}</div>`;
        return;
      }
      html = typeof r?.result === 'string'
        ? r.result
        : (typeof r?.result?.html === 'string' ? r.result.html : '');
      if (!html) {
        hostEl.innerHTML = '<div class="meta err">插件未返回有效的交互面板 HTML 内容</div>';
        return;
      }
      if (html.length > 512 * 1024) {
        hostEl.innerHTML = '<div class="meta err">插件交互面板体积超过 512KB 安全上限，已阻止渲染</div>';
        return;
      }
      extPanelHtmlCache.set(cacheKey, html);
    } catch (err) {
      if (hostEl.dataset.extPanelSeq !== reqSeq) return;
      hostEl.innerHTML = `<div class="meta err">交互面板加载异常：${esc(err?.message || err)}</div>`;
      return;
    }
  }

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
  if (typeof hostEl.replaceChildren === 'function') hostEl.replaceChildren(iframe);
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
  if (!clean) return;
  const cur = extGuideCache.get(clean);
  if (cur?.loading) return;
  if (cur?.guide && !force) return;
  const request = { loading: true, guide: null, error: '' };
  extGuideCache.set(clean, request);
  try {
    const r = await api(`/api/extensions/setup-guide?id=${encodeURIComponent(clean)}`);
    if (extGuideCache.get(clean) !== request) return;
    if (r?.ok) {
      extGuideCache.set(clean, { loading: false, guide: r.guide || null, error: '' });
    } else {
      extGuideCache.set(clean, { loading: false, guide: null, error: r?.error || '读取初始化引导失败' });
    }
  } catch (err) {
    if (extGuideCache.get(clean) !== request) return;
    extGuideCache.set(clean, { loading: false, guide: null, error: err?.message ?? String(err) });
  }
  const slot = document.querySelector(`#extCapsulePage [data-ext-guide-slot="${cssAttrEsc(clean)}"]`);
  const ext = window.__installedExtensionsMap.get(clean);
  if (slot && ext) {
    slot.innerHTML = renderSetupGuideHtml(ext, extGuideCache.get(clean));
    bindSetupGuideEvents(slot);
  }
}

function bindSetupGuideEvents(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll('[data-ext-panel-host]').forEach((hostEl) => {
    void mountExtensionSandboxedPanel(hostEl);
  });
  rootEl.querySelectorAll('[data-ext-panel-refresh]').forEach((btn) => btn.addEventListener('click', () => {
    const id = btn.dataset.extPanelRefresh || '';
    const hostEl = rootEl.querySelector(`[data-ext-panel-host="${cssAttrEsc(id)}"]`);
    if (hostEl) void mountExtensionSandboxedPanel(hostEl, { force: true });
  }));
  rootEl.querySelectorAll('a.ext-guide-extlink[href], .ext-guide-links a[href]').forEach((a) => {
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
    if (!cmd) return;
    let copied = false;
    if (typeof copyTextWithFallback === 'function') copied = await copyTextWithFallback(cmd);
    else if (navigator.clipboard?.writeText) {
      try { await navigator.clipboard.writeText(cmd); copied = true; } catch {}
    }
    if (copied && typeof showConsoleToast === 'function') showConsoleToast('已复制命令到剪贴板');
  }));
  rootEl.querySelectorAll('[data-ext-guide-action]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = btn.dataset.extGuideAction;
    const action = btn.dataset.extActionId;
    const outEl = rootEl.querySelector(`[data-ext-guide-out="${cssAttrEsc(id)}"]`);
    btn.disabled = true;
    if (outEl) { outEl.textContent = `正在执行 ${action}（下载类操作可能需要数秒至数十秒）…`; outEl.className = 'meta'; }
    try {
      const r = await api('/api/extensions/action', 'POST', { id, action });
      if (outEl) {
        const resultText = typeof r?.result === 'string'
          ? r.result
          : (r?.result?.message || JSON.stringify(r?.result ?? null, null, 2));
        if (r?.ok) {
          outEl.textContent = resultText;
          outEl.className = 'meta ok';
        } else {
          outEl.textContent = `失败：${r?.error || '未知错误'}`;
          outEl.className = 'meta err';
        }
      }
      await fetchExtensionSetupGuide(id, { force: true });
    } finally {
      btn.disabled = false;
    }
  }));
}

window.renderExtensionCapsulePage = function renderExtensionCapsulePage(extId, { forceGuide = false } = {}) {
  const pageEl = document.getElementById('extCapsulePage');
  if (!pageEl) return;
  const clean = String(extId || '').trim();
  const ext = window.__installedExtensionsMap.get(clean);
  if (!ext) {
    pageEl.innerHTML = `${renderMarketEmptyState({ icon: 'tray', title: `未找到插件「${clean}」`, hint: '该扩展可能已被卸载或移除', compact: true })}
      <div class="row u-mt-10"><button type="button" class="small primary" data-ext-cap-home="1">返回插件商店</button></div>`;
    pageEl.querySelector('[data-ext-cap-home]')?.addEventListener('click', () => setConsolePage?.('market'));
    return;
  }

  const id = esc(ext.id);
  const displayName = esc(ext.capsuleLabel || ext.name || ext.id);
  const hiddenNow = readHiddenPluginIds().has(ext.id);
  const statusPill = ext.loadFailed
    ? '<span class="pill r">加载失败</span>'
    : (ext.enabled ? '<span class="pill g">已启用</span>' : '<span class="pill y">已停用</span>');
  const hasOnTick = Array.isArray(ext.hooks) && ext.hooks.includes('onTick');
  const ss=getExtSched(),inAllow=Boolean(ss.allowedExtensions?.includes(ext.id)),sa=Boolean(ss.enabled&&inAllow);
  const schedLabel=sa?'定时调度已授权':(inAllow?'定时调度已入白名单（总开关关）':'定时调度未授权');
  const schedPill=(hasOnTick&&!ext.loadFailed)?`<span class="pill ${sa?'g':'y'}">${schedLabel}</span>`:'';
  const schedToggleBtn=(hasOnTick&&!ext.loadFailed)?`<button type="button" class="small${inAllow?'':' primary'}" data-ext-cap-sched="${id}" data-sched-next="${inAllow?0:1}">${inAllow?'关闭':'允许'}定时调度</button>`:'';
  const sourcePill = ext.source === 'market' ? '<span class="pill b">商店插件</span>' : '<span class="pill">本地扩展</span>';
  const hiddenPill = hiddenNow ? '<span class="pill y">已隐藏</span>' : '';
  const capsHtml = (Array.isArray(ext.capabilities) ? ext.capabilities : [])
    .map((c) => `<span class="pill">${esc(c)}</span>`).join('');
  const toggleBtnCls = ext.enabled ? 'small' : 'small primary';
  const publishBtn = isPublishablePluginItem(ext)
    ? `<button type="button" class="small" data-ext-cap-publish="${id}" title="打包并提交该插件到 GitHub MOD 仓库">${MKT_ICO.send}提交 MOD</button>`
    : '';
  const uninstallControls = `<label class="apple-check-chip" title="勾选后卸载时一并清除已保存的扩展配置与启停记录"><input type="checkbox" data-ext-cap-purge="${id}"><span>清除配置</span></label>
    <button type="button" class="small is-subtle-danger" data-ext-cap-remove="${id}" data-ext-local="${ext.source === 'market' ? '0' : '1'}">卸载</button>`;

  const guideState = ext.hasSetupGuide ? extGuideCache.get(ext.id) : null;
  const guideHtml = ext.hasSetupGuide
    ? `<div data-ext-guide-slot="${id}">${renderSetupGuideHtml(ext, guideState || { loading: ext.enabled && !ext.loadFailed })}</div>`
    : '';

  const bodyControls = ext.loadFailed
    ? `<div class="lg-callout-banner is-warn u-mt-8">加载错误：${esc(ext.lastError || '未知错误')}</div>`
    : (ext.enabled
        ? `<div class="ext-capsule-sections">
            ${guideHtml}
            ${buildExtensionSettingsHtml(ext, { idPrefix: 'ext_cap_cfg_' })}
            ${buildExtensionActionsHtml(ext)}
            ${buildExtensionCommandHtml(ext)}
            <div class="meta" data-ext-debug-out="${id}" style="white-space:pre-wrap;word-break:break-word"></div>
          </div>`
        : `<div class="u-mt-10">${renderMarketEmptyState({ icon: 'sparkle', title: '当前扩展处于停用状态', hint: '点击右上角「启用」按钮即可热加载并恢复功能', compact: true })}</div>`);

  const headIcon = resolveMarketPluginVisualIcon(ext, ext.source === 'local' ? 'terminal' : 'puzzle');
  pageEl.innerHTML = `
    <div class="ext-capsule-head">
      <div style="min-width:0;flex:1">
        <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
          <span class="ext-capsule-head-icon" data-ext-icon="${esc(headIcon.key)}" aria-hidden="true">${headIcon.svg}</span>
          <h2 class="u-m-0">${displayName}</h2>
          <code style="font-size:11.5px">${id}</code>
          <span class="meta">v${esc(ext.version || '1.0.0')}</span>
          <span class="pill b">${esc(ext.moduleLabel || '管理与运维')}</span>
          ${sourcePill}
          ${statusPill}
          ${schedPill}
          ${hiddenPill}
          ${capsHtml}
        </div>
        <div class="meta u-mt-6">${esc(ext.description || ext.fileName || '')}</div>
        <div class="meta u-mt-4">${ext.author ? `作者：${esc(ext.author)} · ` : ''}${ext.license ? `协议：${esc(ext.license)} · ` : ''}命中 ${Number(ext.hitCount) || 0} · 异常 ${Number(ext.errorCount) || 0}${ext.hookHealth?.runs ? ` · 钩子均耗 ${Number(ext.hookHealth.avgMs || 0)}ms (峰值 ${Number(ext.hookHealth.maxMs || 0)}ms)` : ''}</div>
      </div>
      <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
        <button type="button" class="small" data-ext-cap-market="1">返回插件商店</button>
        ${publishBtn}
        ${schedToggleBtn}
        <button type="button" class="small" data-ext-cap-hide="${id}" data-next-hidden="${hiddenNow ? '0' : '1'}">${hiddenNow ? '恢复胶囊' : '隐藏胶囊'}</button>
        ${uninstallControls}
        <button type="button" class="${toggleBtnCls}" data-ext-cap-toggle="${id}" data-ext-next="${ext.enabled ? '0' : '1'}" ${ext.loadFailed ? 'disabled' : ''}>${ext.enabled ? '停用' : '启用'}</button>
      </div>
    </div>
    ${bodyControls}`;

  pageEl.querySelector('[data-ext-cap-publish]')?.addEventListener('click', (ev) => {
    void openModPublishModal(ev.currentTarget.dataset.extCapPublish);
  });
  pageEl.querySelector('[data-ext-cap-hide]')?.addEventListener('click', (ev) => {
    const btn = ev.currentTarget;
    window.setPluginCapsuleHidden(btn.dataset.extCapHide, btn.dataset.nextHidden === '1');
  });
  pageEl.querySelector('[data-ext-cap-sched]')?.addEventListener('click', (ev) => {
    const b = ev.currentTarget, a = b.dataset.schedNext === '1';
    return saveExtSched(b, { id: b.dataset.extCapSched, allowed: a }, () => { if (typeof currentConsolePage === 'string' && currentConsolePage === `ext:${clean}`) window.renderExtensionCapsulePage?.(clean); }, `已${a ? '授权' : '取消'} ${clean} 定时调度`);
  });
  pageEl.querySelector('[data-ext-cap-toggle]')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    const enabled = btn.dataset.extNext === '1';
    btn.disabled = true;
    try {
      const r = await api('/api/extensions/toggle', 'POST', { id: btn.dataset.extCapToggle, enabled });
      if (r?.ok) {
        void refreshAfterMarketChange(r, [clean]);
        showConsoleToast(`扩展 ${clean} 已${enabled ? '启用' : '停用'}`);
      } else {
        await uiAlert(r?.error || '操作失败');
      }
    } finally {
      btn.disabled = false;
    }
  });
  pageEl.querySelector('[data-ext-cap-remove]')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    const purgeChk = pageEl.querySelector('[data-ext-cap-purge]');
    await uninstallMarketExtension(btn.dataset.extCapRemove, {
      purge: Boolean(purgeChk?.checked),
      allowLocal: btn.dataset.extLocal === '1',
    });
  });
  pageEl.querySelector('[data-ext-cap-market]')?.addEventListener('click', () => {
    setConsolePage?.('market', { focus: true });
  });

  bindExtensionDetailControls(pageEl, {
    onAfterAction: async () => {
      if (ext.hasSetupGuide) await fetchExtensionSetupGuide(ext.id, { force: true });
    },
  });
  const guideSlot = pageEl.querySelector(`[data-ext-guide-slot="${cssAttrEsc(ext.id)}"]`);
  if (guideSlot) {
    bindSetupGuideEvents(guideSlot);
  }
  if (ext.hasSetupGuide && ext.enabled && !ext.loadFailed && (forceGuide || !guideState)) {
    void fetchExtensionSetupGuide(ext.id, { force: forceGuide });
  }
  if(hasOnTick&&!ext.loadFailed)loadExtSched(()=>{if(currentConsolePage===`ext:${clean}`)window.renderExtensionCapsulePage?.(clean);});
};

function marketSourceText(info) {
  if (!info) return '读取中';
  if (info.fallbackUsed || info.origin === 'local' || info.sourceMode === 'local') {
    return info.fallbackUsed ? '本地内置源（自动兜底）' : '本地内置源';
  }
  if (info.sourceMode === 'gitee') return 'Gitee 镜像源';
  if (info.sourceMode === 'custom') return '自定义索引源';
  return 'GitHub 官方商店源';
}

function updateSidebarMarketBadge() {
  const badge = document.getElementById('marketBadgeCount');
  const updateAllBtn = document.getElementById('marketUpdateAllBtn');
  if (!marketState) {
    if (badge) badge.hidden = true;
    if (updateAllBtn) updateAllBtn.hidden = true;
    return;
  }
  const updatesTotal = Number(marketState.updatesCount) || 0;
  const installedCount = (Array.isArray(marketState.list) ? marketState.list : []).filter((x) => x.installed).length;
  if (badge) {
    if (updatesTotal > 0) {
      badge.textContent = `${updatesTotal} 更新`;
      badge.classList.add('is-update');
      badge.hidden = false;
    } else if (installedCount > 0) {
      badge.textContent = `${installedCount}`;
      badge.classList.remove('is-update');
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
  }
  if (updateAllBtn) {
    updateAllBtn.hidden = updatesTotal === 0;
    updateAllBtn.innerHTML = `${MKT_ICO.upgrade}一键更新 (${updatesTotal})`;
  }
}

function formatMarketDownloads(n) {
  const num = Math.max(0, Number(n) || 0);
  if (num >= 10000) return `${(num / 1000).toFixed(1)}k`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(Math.round(num));
}

function getMarketItemDownloads(it) {
  return Math.max(0, Number(it?.downloads ?? it?.stats?.downloads) || 0);
}

function sortMarketItems(items, sortMode) {
  const arr = [...items];
  if (sortMode === 'downloads') {
    return arr.sort((a, b) => (getMarketItemDownloads(b) - getMarketItemDownloads(a))
      || ((Number(b?.likes ?? b?.stats?.likes) || 0) - (Number(a?.likes ?? a?.stats?.likes) || 0))
      || String(a?.name || a?.id || '').localeCompare(String(b?.name || b?.id || ''), 'zh-CN'));
  }
  if (sortMode === 'updated') {
    const tsOf = (x) => Date.parse(x?.updatedAt || x?.publishedAt || '') || 0;
    return arr.sort((a, b) => (tsOf(b) - tsOf(a)) || String(a?.name || a?.id || '').localeCompare(String(b?.name || b?.id || ''), 'zh-CN'));
  }
  if (sortMode === 'name') {
    return arr.sort((a, b) => String(a?.name || a?.id || '').localeCompare(String(b?.name || b?.id || ''), 'zh-CN'));
  }
  return arr;
}

function resolveMarketIconTone(id = '') {
  const s = String(id || '');
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = ((h * 31) + s.charCodeAt(i)) >>> 0;
  return String(h % 6);
}

const MARKET_LOCAL_IMAGE = /^\/api\/extensions\/market\/preview-image\?source=(?:installed|catalog)&id=[\w.-]+&key=[a-f0-9]{64}$/;
function isMarketPreviewImage(src) {
  if (typeof src === 'string' && MARKET_LOCAL_IMAGE.test(src)) return true;
  if (marketState?.sourceInfo?.allowRemoteImages === false) return false;
  if (typeof src !== 'string' || src.length > 400 || !/^https:\/\/[^/?#]/i.test(src) || /[\\<>"\s\x00-\x1f\x7f-\x9f]/.test(src)) return false;
  try {
    const url = new URL(src);
    return Boolean(url.hostname && !url.username && !url.password);
  } catch {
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

function resolveMarketMicroTag(item) {
  const hay = `${item?.name || ''} ${item?.description || ''} ${(item?.tags || []).join(' ')}`.toLowerCase();
  if (/0-token|零\s*token|零消耗|纯本地/.test(hay)) return '0-Token';
  if (item?.installed && item?.update) return `v${item.version || ''}`;
  const dl = getMarketItemDownloads(item);
  if (dl > 0) return `↓ ${formatMarketDownloads(dl)}`;
  if (item?.capsuleLabel) return '含面板';
  return '免费扩展';
}

function renderMarketEditorialCard(item, eyebrow) {
  const id = esc(item.id);
  const icon = resolveMarketPluginVisualIcon(item, 'puzzle');
  const tone = resolveMarketIconTone(item.id);
  const isHi = Boolean(marketHighlightPluginId && marketHighlightPluginId === item.id);
  const btn = item.blocked ? `<span class="meta err">${esc(item.blocked)}</span>`
    : (!item.installed ? `<button type="button" class="small primary market-get-pill" data-mkt-install="${id}"${marketBusy ? ' disabled' : ''}>获取</button>`
      : (item.update ? `<button type="button" class="small primary market-get-pill" data-mkt-install="${id}"${marketBusy ? ' disabled' : ''}>更新</button>`
        : `<button type="button" class="small primary market-get-pill" data-mkt-open-capsule="ext:${id}">打开</button>`));
  const bannerUrl = typeof item?.banner === 'string' && /^(https?:\/\/|data:image\/)/i.test(item.banner.trim()) ? item.banner.trim() : '';
  const stageVisual = bannerUrl
    ? `<img class="market-editorial-banner-img" src="${esc(bannerUrl)}" alt="" loading="lazy">`
    : `<div class="market-stage-ring" aria-hidden="true"></div><div class="market-stage-plinth" aria-hidden="true"></div><div class="market-stage-icon" data-mkt-icon="${esc(icon.key)}" data-mkt-tone="${tone}" aria-hidden="true">${renderMarketIconInner(item, icon)}</div>`;
  const subText = String(item.description || '一键安装即自动挂载至侧边栏胶囊').replace(/\s+/g, ' ').trim();
  const metaText = `${esc(item.moduleLabel || '精选扩展')}${item.author ? ` · ${esc(item.author)}` : ''}`;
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
  const sub = String(item.description || item.moduleLabel || '管理与运维').replace(/\s+/g, ' ').trim();
  const btn = item.blocked ? `<span class="meta err">${esc(item.blocked)}</span>`
    : (!item.installed ? `<button type="button" class="small primary market-get-pill" data-mkt-install="${id}"${marketBusy ? ' disabled' : ''}>获取</button>`
      : (item.update ? `<button type="button" class="small primary market-get-pill" data-mkt-install="${id}"${marketBusy ? ' disabled' : ''}>更新</button>`
        : `<button type="button" class="small primary market-get-pill" data-mkt-open-capsule="ext:${id}">打开</button>`));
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
    if ((rank[r] || 0) > (rank[topRisk] || 0)) topRisk = r;
  }
  const tip = caps.map((c) => `${c.label || c.id}${c.description ? `：${c.description}` : ''}`).join('\n');
  const label = caps.length === 1
    ? esc(caps[0].label || caps[0].id)
    : `需 ${caps.length} 项权限`;
  return {
    risk: topRisk,
    count: caps.length,
    html: `<span class="market-cap-chip is-${esc(topRisk)}" title="${esc(tip)}">${label}</span>`,
    list: caps,
  };
}

function renderMarketCard(item, { showPublish = false, rank = 0 } = {}) {
  const id = esc(item.id);
  const capSummary = summarizeMarketCapabilities(item);
  const rankBadge = rank > 0 ? `<span class="market-rank-badge${rank <= 3 ? ` is-top-${rank}` : ''}" aria-label="第 ${rank} 名">${rank}</span>` : '';

  // 仅异常/撤回/本地同名显示状态小标，常规状态直接由右下角唯一主按钮表达，消除色彩噪声
  let alertPill = '';
  if (item.revokedReason) {
    alertPill = `<span class="pill r" title="${esc(item.revokedReason)}">已撤回</span>`;
  } else if (item.foreign) {
    alertPill = '<span class="pill y">本地同名</span>';
  } else if (item.installed && item.installedLoadFailed) {
    alertPill = '<span class="pill r">加载异常</span>';
  } else if (item.installed && !item.installedEnabled) {
    alertPill = '<span class="pill y">已停用</span>';
  }

  // Tahoe HIG 单主动作层级：卡片底栏最多 1 个 .primary 按钮并固定压轴居右，次要操作收进详情抽屉
  const actions = [];
  if (item.foreign) {
    actions.push(`<button type="button" class="small primary market-get-pill" data-mkt-open-capsule="ext:${id}">打开</button>`);
  } else if (item.blocked) {
    actions.push(`<span class="meta err">${esc(item.blocked)}</span>`);
  } else if (!item.installed) {
    actions.push(`<button type="button" class="small primary market-get-pill" data-mkt-install="${id}"${marketBusy ? ' disabled' : ''}>获取</button>`);
  } else if (item.update) {
    actions.push(`<button type="button" class="small primary market-get-pill" data-mkt-install="${id}"${marketBusy ? ' disabled' : ''}>更新</button>`);
  } else if (!item.installedEnabled) {
    actions.push(`<button type="button" class="small" data-mkt-toggle="${id}" data-next="1"${marketBusy ? ' disabled' : ''}>启用</button>`);
    actions.push(`<button type="button" class="small primary market-get-pill" data-mkt-open-capsule="ext:${id}">打开</button>`);
  } else {
    if (showPublish && isPublishablePluginItem(item)) {
      actions.push(`<button type="button" class="small" data-mkt-publish="${id}">${MKT_ICO.send}提交 MOD</button>`);
    }
    actions.push(`<button type="button" class="small primary market-get-pill" data-mkt-open-capsule="ext:${id}">打开</button>`);
  }

  const subText = String(item.description || [item.moduleLabel || '管理与运维', item.author || ''].filter(Boolean).join(' · ')).replace(/\s+/g, ' ').trim();
  const isHighlighted = Boolean(marketHighlightPluginId && marketHighlightPluginId === item.id);
  const cardIcon = resolveMarketPluginVisualIcon(item, 'puzzle');
  const tone = resolveMarketIconTone(item.id);
  const microTag = resolveMarketMicroTag(item);
  return `<article class="market-card is-store-row${item.installed ? ' is-installed' : ''}${isHighlighted ? ' is-highlighted' : ''}" data-mkt-card-id="${id}" data-mkt-detail-id="${id}" tabindex="0" role="group" aria-label="${esc(item.name)}">
    <div class="market-card-icon" data-mkt-icon="${esc(cardIcon.key)}" data-mkt-tone="${tone}" aria-hidden="true">${renderMarketIconInner(item, cardIcon)}</div>
    <div class="market-card-info">
      <div class="market-card-title-row">
        ${rankBadge}<strong class="market-card-title">${esc(item.name)}</strong>
        ${alertPill}
      </div>
      <div class="market-card-sub-row">
        <span class="market-card-subline">${esc(subText)}</span>
      </div>
    </div>
    <div class="market-card-foot">
      <span class="market-foot-actions">${actions.join('')}</span>
      <span class="market-cta-micro">${esc(microTag)}</span>
    </div>
  </article>`;
}

function renderLocalExtCard(ext) {
  const id = esc(ext.id);
  const localIcon = resolveMarketPluginVisualIcon({ ...ext, source: 'local' }, 'terminal');
  const stateBadge = ext.loadFailed
    ? '<span class="pill r">加载失败</span>'
    : (ext.enabled ? '' : '<span class="pill y">已停用</span>');
  const enableBtn = !ext.enabled
    ? `<button type="button" class="small" data-mkt-toggle="${id}" data-next="1"${marketBusy ? ' disabled' : ''}>启用</button>`
    : '';
  const publishBtn = isPublishablePluginItem(ext)
    ? `<button type="button" class="small" data-mkt-publish="${id}"${marketBusy ? ' disabled' : ''}>${MKT_ICO.send}提交 MOD</button>`
    : '';
  const isHighlighted = Boolean(marketHighlightPluginId && marketHighlightPluginId === ext.id);
  return `<article class="market-card is-installed${isHighlighted ? ' is-highlighted' : ''}" data-mkt-card-id="${id}" data-mkt-detail-id="${id}" data-mkt-detail-local="1">
    <div class="market-card-head">
      <div class="market-card-icon" data-mkt-icon="${esc(localIcon.key)}" aria-hidden="true">${renderMarketIconInner(ext, localIcon)}</div>
      <div class="market-card-info">
        <div class="market-card-title-row">
          <strong class="market-card-title">${esc(ext.name)}</strong>
          ${stateBadge}
        </div>
        <div class="market-card-sub-row">
          <span class="market-card-subline">${esc(ext.moduleLabel || '管理与运维')} · 本地安装</span>
        </div>
      </div>
    </div>
    <div class="market-card-desc">${esc(ext.description || ext.fileName || '本地自有扩展')}</div>
    <div class="market-card-foot">
      <span class="market-foot-meta">
        <span class="market-foot-ver">v${esc(ext.version || '1.0.0')}</span>
      </span>
      <span class="market-foot-actions">
        <button type="button" class="small is-subtle-danger" data-mkt-remove-local="${id}"${marketBusy ? ' disabled' : ''}>卸载</button>
        ${publishBtn}
        ${enableBtn}
        <button type="button" class="small primary" data-mkt-open-capsule="ext:${id}">打开</button>
      </span>
    </div>
  </article>`;
}

function renderInstalledCompactRow(entry, { isLocal = false } = {}) {
  const id = esc(entry.id);
  const enabled = isLocal ? Boolean(entry.enabled) : Boolean(entry.installedEnabled);
  const failed = isLocal ? Boolean(entry.loadFailed) : Boolean(entry.installedLoadFailed);
  const ver = isLocal ? (entry.version || '1.0.0') : (entry.installed || entry.version || '1.0.0');
  const icon = resolveMarketPluginVisualIcon(isLocal ? { ...entry, source: 'local' } : entry, isLocal ? 'terminal' : 'puzzle');
  const sourceLabel = isLocal ? '本地' : '商店';
  const statusTag = failed ? '<span class="pill r">加载异常</span>' : (entry.update ? `<span class="pill b">可升级 v${esc(entry.version)}</span>` : '');
  const primaryBtn = (!isLocal && entry.update)
    ? `<button type="button" class="small primary" data-mkt-install="${id}"${marketBusy ? ' disabled' : ''}>${MKT_ICO.upgrade}更新</button>`
    : `<button type="button" class="small primary" data-mkt-open-capsule="ext:${id}">打开</button>`;
  const extraBtns = [];
  if (isLocal) {
    extraBtns.push(`<button type="button" class="small is-subtle-danger" data-mkt-remove-local="${id}"${marketBusy ? ' disabled' : ''}>卸载</button>`);
  }
  if (isPublishablePluginItem(entry)) {
    extraBtns.push(`<button type="button" class="small" data-mkt-publish="${id}"${marketBusy ? ' disabled' : ''}>提交 MOD</button>`);
  }
  return `<div class="market-installed-row" data-mkt-card-id="${id}" data-mkt-detail-id="${id}"${isLocal ? ' data-mkt-detail-local="1"' : ''}>
    <div class="market-row-icon" data-mkt-icon="${esc(icon.key)}" data-mkt-tone="${resolveMarketIconTone(entry.id)}" aria-hidden="true">${renderMarketIconInner(entry, icon)}</div>
    <div class="market-row-main">
      <div class="market-row-title-line">
        <strong class="market-row-name">${esc(entry.name || entry.id)}</strong>
        <span class="meta">v${esc(ver)} · ${sourceLabel} · ${esc(entry.moduleLabel || '管理与运维')}</span>
        ${statusTag}
      </div>
      <div class="market-row-desc">${esc(entry.description || entry.fileName || '')}</div>
    </div>
    <div class="market-card-foot">
      <label class="v2-switch market-row-switch" title="${enabled ? '停用插件' : '启用插件'}">
        <input type="checkbox" role="switch" data-mkt-switch="${id}"${enabled ? ' checked' : ''}${marketBusy ? ' disabled' : ''} aria-label="切换 ${esc(entry.name || entry.id)} 启用状态">
        <span></span>
      </label>
      ${extraBtns.join('')}
      ${primaryBtn}
    </div>
  </div>`;
}

function openMarketDetailDrawer(pluginId, opts = {}) {
  if (typeof window.__catOpenMarketDetailDrawer === 'function') {
    window.__catOpenMarketDetailDrawer(pluginId, opts);
  }
}

function ensureMarketBodyScaffold(body) {
  if (!body) return null;
  if (body.__mktScaffold && body.__mktScaffold.searchInput?.parentElement) {
    return body.__mktScaffold;
  }

  const panelBrowse = document.createElement('div');
  panelBrowse.className = 'market-subpanel';
  panelBrowse.setAttribute('data-market-panel', 'browse');

  const toolbar = document.createElement('div');
  toolbar.className = 'market-toolbar';

  const chipsEl = document.createElement('div');
  chipsEl.id = 'mktModuleChips';
  chipsEl.className = 'market-module-chips sess-filter-tabs';
  chipsEl.setAttribute('role', 'tablist');
  chipsEl.setAttribute('aria-label', '按模块筛选插件');

  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.id = 'mktSearchInput';
  searchInput.className = 'market-search-input';
  searchInput.value = marketQuery;
  searchInput.setAttribute('placeholder', '搜索插件名称、胶囊名、ID 或标签…');
  searchInput.setAttribute('aria-label', '搜索插件');

  const sortSelect = document.createElement('select');
  sortSelect.id = 'mktSortSelect';
  sortSelect.className = 'market-sort-select';
  sortSelect.setAttribute('aria-label', '插件排序方式');
  sortSelect.innerHTML = '<option value="default">排序：默认分区</option><option value="downloads">排序：按下载量排名</option><option value="updated">排序：最近更新</option><option value="name">排序：名称 A-Z</option>';
  sortSelect.value = marketSort || 'default';
  sortSelect.addEventListener('change', () => {
    marketSort = sortSelect.value || 'default';
    if (body.__mktScaffold) renderMarketBrowseGrid(body.__mktScaffold);
  });

  const browseGridWrap = document.createElement('div');
  browseGridWrap.id = 'mktBrowseGridWrap';
  browseGridWrap.className = 'market-browse-wrap';

  const controlsEl = document.createElement('div');
  controlsEl.className = 'market-toolbar-controls';
  controlsEl.append(sortSelect, searchInput);

  toolbar.append(chipsEl, controlsEl);
  panelBrowse.append(toolbar, browseGridWrap);

  const panelInstalled = document.createElement('div');
  panelInstalled.id = 'mktInstalledPanel';
  panelInstalled.className = 'market-subpanel';
  panelInstalled.setAttribute('data-market-panel', 'installed');
  panelInstalled.hidden = true;

  const panelSource = document.createElement('div');
  panelSource.id = 'mktSourcePanel';
  panelSource.className = 'market-subpanel';
  panelSource.setAttribute('data-market-panel', 'source');
  panelSource.hidden = true;

  body.replaceChildren(panelBrowse, panelInstalled, panelSource);

  searchInput.addEventListener('compositionstart', () => {
    marketSearchComposing = true;
  });
  searchInput.addEventListener('compositionend', (ev) => {
    marketSearchComposing = false;
    const nextVal = String(ev?.target?.value ?? searchInput.value ?? '');
    if (nextVal !== marketQuery) {
      marketQuery = nextVal;
      if (body.__mktScaffold) renderMarketBrowseGrid(body.__mktScaffold);
    }
  });
  searchInput.addEventListener('input', (ev) => {
    if (ev?.isComposing || marketSearchComposing) return;
    marketQuery = String(ev?.target?.value ?? searchInput.value ?? '');
    if (body.__mktScaffold) renderMarketBrowseGrid(body.__mktScaffold);
  });

  if (!body.__mktDelegated) {
    body.__mktDelegated = true;
    body.addEventListener('click', async (ev) => {
      const target = ev?.target;
      if (!target) return;

      const sortBtn = closestDatasetEl(target, body, 'mktSetSort');
      if (sortBtn) {
        marketSort = sortBtn.dataset.mktSetSort || 'default';
        const sel = document.getElementById('mktSortSelect');
        if (sel) sel.value = marketSort;
        if (body.__mktScaffold) renderMarketBrowseGrid(body.__mktScaffold);
        return;
      }

      const modBtn = closestDatasetEl(target, body, 'mktMod');
      if (modBtn) {
        setMarketModuleFilter(modBtn.dataset.mktMod || '', body.__mktScaffold);
        return;
      }

      const openBtn = closestDatasetEl(target, body, 'mktOpenCapsule');
      if (openBtn) {
        const cid = openBtn.dataset.mktOpenCapsule;
        if (cid && typeof setConsolePage === 'function') {
          setConsolePage(cid, { focus: true });
        }
        return;
      }

      const publishBtn = closestDatasetEl(target, body, 'mktPublish');
      if (publishBtn && !publishBtn.disabled) {
        void openModPublishModal(publishBtn.dataset.mktPublish);
        return;
      }

      const openLocalModalBtn = closestDatasetEl(target, body, 'mktOpenLocalModal');
      if (openLocalModalBtn && !openLocalModalBtn.disabled) {
        openLocalInstallModal();
        return;
      }

      const openPubHubBtn = closestDatasetEl(target, body, 'mktOpenPublishHub');
      if (openPubHubBtn && !openPubHubBtn.disabled) {
        void openModPublishModal('');
        return;
      }

      const installBtn = closestDatasetEl(target, body, 'mktInstall');
      if (installBtn && !installBtn.disabled) {
        void installMarketExtension(installBtn.dataset.mktInstall);
        return;
      }

      const removeLocalBtn = closestDatasetEl(target, body, 'mktRemoveLocal');
      if (removeLocalBtn && !removeLocalBtn.disabled) {
        void uninstallMarketExtension(removeLocalBtn.dataset.mktRemoveLocal, { allowLocal: true });
        return;
      }

      const removeBtn = closestDatasetEl(target, body, 'mktRemove');
      if (removeBtn && !removeBtn.disabled) {
        void uninstallMarketExtension(removeBtn.dataset.mktRemove);
        return;
      }

      const cfgBtn = closestDatasetEl(target, body, 'mktCfg');
      if (cfgBtn) {
        const id = cfgBtn.dataset.mktCfg;
        if (typeof window.openExtensionSettingsInOps === 'function') {
          window.openExtensionSettingsInOps(id);
        }
        return;
      }

      const toggleBtn = closestDatasetEl(target, body, 'mktToggle');
      if (toggleBtn && !toggleBtn.disabled) {
        const id = toggleBtn.dataset.mktToggle;
        const enabled = toggleBtn.dataset.next === '1';
        toggleBtn.disabled = true;
        try {
          const r = await api('/api/extensions/toggle', 'POST', { id, enabled });
          if (r?.ok) {
            await refreshAfterMarketChange(r, [id]);
            showConsoleToast(`扩展 ${id} 已${enabled ? '启用' : '停用'}`);
          } else {
            await uiAlert(r?.error || '操作失败');
          }
        } finally {
          toggleBtn.disabled = false;
        }
        return;
      }

      const quickPathBtn = target.id === 'mktQuickLocalInstallBtn' ? target : target.closest?.('#mktQuickLocalInstallBtn');
      if (quickPathBtn && !quickPathBtn.disabled) {
        const localPath = document.getElementById('mktQuickLocalPath')?.value?.trim() || '';
        if (!localPath) {
          openLocalInstallModal();
          return;
        }
        await installLocalExtension({ localPath });
        return;
      }

      const saveSourceBtn = target.id === 'mktSaveSourceBtn' ? target : target.closest?.('#mktSaveSourceBtn');
      if (saveSourceBtn && !saveSourceBtn.disabled) {
        const sourceMode = document.getElementById('mktSourceMode')?.value || 'auto';
        const registryUrl = document.getElementById('mktRegistryUrl')?.value || '';
        const allowRemoteImages = document.getElementById('mktAllowRemoteImages')?.checked;
        const r = await api('/api/extensions/market/config', 'POST', { sourceMode, registryUrl, allowRemoteImages });
        if (!r?.ok) {
          await uiAlert(r?.error || '保存失败');
          return;
        }
        if (body.__mktScaffold?.panelSource) body.__mktScaffold.panelSource.__mktSourceSig = '';
        await refreshAfterMarketChange(r, [], { force: true });
        showConsoleToast('已切换插件市场索引源');
        return;
      }

      const scaffoldBtn = target.id === 'mktCreateScaffoldBtn' ? target : target.closest?.('#mktCreateScaffoldBtn');
      if (scaffoldBtn && !scaffoldBtn.disabled) {
        const id = document.getElementById('mktNewId')?.value?.trim() || '';
        const name = document.getElementById('mktNewName')?.value?.trim() || '';
        const module = document.getElementById('mktNewModule')?.value || 'ops';
        const description = document.getElementById('mktNewDesc')?.value?.trim() || '';
        const msgEl = document.getElementById('mktScaffoldMsg');
        const r = await api('/api/extensions/scaffold', 'POST', { id, name, module, description });
        if (!r?.ok) {
          if (msgEl) {
            msgEl.textContent = r?.error || '生成失败';
            msgEl.className = 'meta err';
          }
          return;
        }
        marketHighlightPluginId = r.id;
        await refreshAfterMarketChange(r, [r.id]);
        showConsoleToast(`已创建并加载扩展 ${r.id}`);
        setMarketTab('installed', { animate: true });
        return;
      }

      const navEl = closestDatasetEl(target, body, 'mktCarouselDir');
      if (navEl?.dataset?.mktCarouselDir) {
        const wrap = navEl.closest?.('.market-editorial-wrap');
        const track = wrap?.querySelector?.('.market-editorial-track');
        if (track) {
          const dir = Number(navEl.dataset.mktCarouselDir) || 1;
          const cardW = track.querySelector('.market-editorial-card')?.offsetWidth || 420;
          track.scrollBy({ left: dir * (cardW + 18) * 2, behavior: 'smooth' });
        }
        return;
      }

      // 点击卡片或已安装行空白处打开右侧详情抽屉（排除按钮/开关/链接点击）
      if (!target.closest?.('button, input, label, select, a')) {
        const detailHost = closestDatasetEl(target, body, 'mktDetailId');
        if (detailHost?.dataset?.mktDetailId) {
          openMarketDetailDrawer(detailHost.dataset.mktDetailId, { isLocal: detailHost.dataset.mktDetailLocal === '1' });
        }
      }
    });
    body.addEventListener('change', async (ev) => {
      const sw = ev?.target?.closest?.('input[data-mkt-switch]');
      if (!sw || sw.disabled) return;
      const id = sw.dataset.mktSwitch;
      const enabled = Boolean(sw.checked);
      sw.disabled = true;
      try {
        const r = await api('/api/extensions/toggle', 'POST', { id, enabled });
        if (r?.ok) {
          await refreshAfterMarketChange(r, [id]);
          showConsoleToast(`扩展 ${id} 已${enabled ? '启用' : '停用'}`);
        } else {
          sw.checked = !enabled;
          await uiAlert(r?.error || '操作失败');
        }
      } finally {
        sw.disabled = false;
      }
    });
  }

  const sc = {
    panelBrowse,
    toolbar,
    chipsEl,
    searchInput,
    browseGridWrap,
    panelInstalled,
    panelSource,
  };
  body.__mktScaffold = sc;
  return sc;
}

function getMarketModulesMeta() {
  return Array.isArray(marketState?.modulesMeta) && marketState.modulesMeta.length
    ? marketState.modulesMeta
    : MARKET_FALLBACK_MODULES;
}

function setMarketModuleFilter(nextMod, sc) {
  const normalized = String(nextMod || '').trim();
  const changed = marketFilterMod !== normalized;
  if (!changed) return;
  marketFilterMod = normalized;
  const targetSc = sc || document.getElementById('marketBody')?.__mktScaffold;
  if (targetSc) {
    renderMarketBrowseChips(targetSc, { animate: true });
    renderMarketBrowseGrid(targetSc);
    if (typeof window.animateSubPanel === 'function' && targetSc.browseGridWrap) {
      window.animateSubPanel(targetSc.browseGridWrap);
    }
  }
}

function ensureMarketModuleChipsMounted(chipsEl) {
  if (!chipsEl || chipsEl.__lgSeg || typeof window.mountLiquidSegmented !== 'function') return chipsEl;
  window.mountLiquidSegmented(chipsEl, {
    itemSelector: '.mkt-mod-tab',
    activeClass: 'is-active',
    onPick: (btn) => {
      const modId = btn?.dataset?.mktMod ?? btn?.getAttribute?.('data-mkt-mod') ?? '';
      setMarketModuleFilter(modId);
    },
  });
  return chipsEl;
}

function isMarketZeroTokenItem(it) {
  const hay = `${it?.name || ''} ${it?.description || ''} ${(it?.tags || []).join(' ')}`.toLowerCase();
  return /0-token|零\s*token|零消耗|纯本地/.test(hay);
}

function syncMarketSectionHeading() {
  const h2 = document.getElementById('marketSectionTitle');
  if (!h2) return;
  if (marketTab === 'installed') h2.textContent = '更新与已安装';
  else if (marketTab === 'source') h2.textContent = '源与开发';
  else if (marketFilterMod === '__zero_token__') h2.textContent = '0-Token 省流';
  else h2.textContent = '探索';
}

function renderMarketBrowseChips(sc, { animate = false } = {}) {
  const chipsEl = sc?.chipsEl;
  if (!chipsEl) return;
  const allItems = Array.isArray(marketState?.list) ? marketState.list : [];
  const zeroCount = allItems.filter(isMarketZeroTokenItem).length;
  const mods = getMarketModulesMeta();
  const specs = [
    { id: '', label: `全部 (${allItems.length})` },
    ...(zeroCount > 0 ? [{ id: '__zero_token__', label: `0-Token (${zeroCount})` }] : []),
    ...mods.map((m) => ({
      id: String(m.id || ''),
      label: `${m.label} (${marketState?.byModuleCounts?.[m.id]?.total || 0})`,
    })),
  ];

  const existingBtns = Array.from(chipsEl.querySelectorAll('.mkt-mod-tab'));
  const sameShape = existingBtns.length === specs.length
    && existingBtns.every((b, idx) => (b.dataset?.mktMod ?? '') === specs[idx].id);

  if (!sameShape) {
    for (const oldBtn of existingBtns) {
      try { oldBtn.remove(); } catch {}
    }
    for (const sp of specs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sess-filter-tab mkt-mod-tab';
      btn.dataset.mktMod = sp.id;
      btn.setAttribute('data-mkt-mod', sp.id);
      btn.setAttribute('role', 'tab');
      chipsEl.appendChild(btn);
    }
  }

  const currentBtns = Array.from(chipsEl.querySelectorAll('.mkt-mod-tab'));
  currentBtns.forEach((btn, idx) => {
    const sp = specs[idx];
    if (!sp) return;
    if (btn.textContent !== sp.label) btn.textContent = sp.label;
    const active = marketFilterMod === sp.id;
    btn.classList.toggle('is-active', active);
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
    btn.setAttribute('tabindex', active ? '0' : '-1');
  });

  const wasMounted = Boolean(chipsEl.__lgSeg);
  ensureMarketModuleChipsMounted(chipsEl);
  chipsEl.__lgSeg?.sync?.({ immediate: Boolean(!wasMounted || !animate) });
}

function renderMarketBrowseGrid(sc) {
  if (!sc?.browseGridWrap) return;
  if (!marketState) {
    const emptyHtml = marketLoadError
      ? renderMarketEmptyState({ icon: 'shield', title: '读取插件商店失败', hint: marketLoadError, compact: true })
      : renderMarketSkeletonGrid(6);
    patchMarketHtml(sc.browseGridWrap, emptyHtml);
    return;
  }
  const allItems = Array.isArray(marketState.list) ? marketState.list : [];
  const q = marketQuery.trim().toLowerCase();
  syncMarketSectionHeading();
  const filtered = allItems.filter((it) => {
    if (marketFilterMod === '__zero_token__') {
      if (!isMarketZeroTokenItem(it)) return false;
    } else if (marketFilterMod && it.module !== marketFilterMod) {
      return false;
    }
    if (!q) return true;
    const hay = `${it.id} ${it.name} ${it.description} ${(it.tags || []).join(' ')} ${it.moduleLabel} ${it.capsuleLabel || ''}`.toLowerCase();
    return hay.includes(q);
  });
  let html = '';
  if (!filtered.length) {
    html = renderMarketEmptyState({ icon: 'sparkle', title: '没有匹配的插件', hint: '尝试切换模块筛选或清空搜索关键词', compact: true });
  } else if (!marketFilterMod && !q && (!marketSort || marketSort === 'default')) {
    // 精选浏览模式：Mac App Store 双卡巨幅舞台海报轮播 + 纵向 1-2-3 排行 + 有可用更新 + 无边框三列分区
    const sections = [];
    const pinnedIds = ['hakimi-autostart-launcher', 'anti-prompt-injector', 'hakimi-qq-call', 'media-parser'];
    const featuredList = filtered.filter((it) => it.featured === true && !it.blocked);
    const heroPool = featuredList.length >= 3 ? featuredList : (filtered.filter((it) => !it.blocked).length ? filtered.filter((it) => !it.blocked) : filtered);
    if (heroPool.length) {
      const editorialItems = [];
      const picked = new Set();
      for (const pid of pinnedIds) {
        const hit = filtered.find((it) => it.id === pid && !it.blocked);
        if (hit && !picked.has(hit.id)) {
          picked.add(hit.id);
          editorialItems.push(hit);
        }
      }
      const startIdx = Math.floor(Date.now() / 3600000) % heroPool.length;
      for (let i = 0; i < heroPool.length && editorialItems.length < 4; i++) {
        const cand = heroPool[(startIdx + i) % heroPool.length];
        if (!picked.has(cand.id)) {
          picked.add(cand.id);
          editorialItems.push(cand);
        }
      }
      const eyebrows = ['编辑精选', '安全必装', '重磅推荐', '0-Token 热门'];
      sections.push(`<div class="market-editorial-wrap"><button type="button" class="market-edge-arrow is-prev" data-mkt-carousel-dir="-1" aria-label="向左滑动精选海报"><svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg></button><div class="market-editorial-track" role="region" aria-label="精选推荐海报">${editorialItems.map((it, idx) => renderMarketEditorialCard(it, eyebrows[idx] || '精选扩展')).join('')}</div><button type="button" class="market-edge-arrow is-next" data-mkt-carousel-dir="1" aria-label="向右滑动精选海报"><svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg></button></div>`);
    }
    const topRanked = sortMarketItems(filtered, 'downloads').slice(0, 9);
    if (topRanked.length) {
      sections.push(`<div class="market-section"><div class="market-section-head"><h3>热门下载排行</h3><button type="button" class="text-button" data-mkt-set-sort="downloads">查看全部 →</button></div><div class="market-chart-grid is-top9">${topRanked.map((it, idx) => renderMarketChartRow(it, idx + 1)).join('')}</div></div>`);
    }
    const updatable = filtered.filter((it) => Boolean(it.installed && it.update));
    if (updatable.length) {
      sections.push(`<div class="market-section">
        <div class="market-section-head"><h3>有可用更新</h3><span class="meta">${updatable.length} 个</span></div>
        <div class="market-grid">${updatable.map((it) => renderMarketCard(it)).join('')}</div>
      </div>`);
    }
    const mods = getMarketModulesMeta();
    const seenIds = new Set(updatable.map((it) => it.id));
    for (const m of mods) {
      const groupItems = filtered.filter((it) => !seenIds.has(it.id) && it.module === m.id);
      if (!groupItems.length) continue;
      groupItems.forEach((it) => seenIds.add(it.id));
      sections.push(`<div class="market-section">
        <div class="market-section-head"><h3>${esc(m.label)}</h3><span class="meta">${groupItems.length} 个</span></div>
        <div class="market-grid">${groupItems.map((it) => renderMarketCard(it)).join('')}</div>
      </div>`);
    }
    const rest = filtered.filter((it) => !seenIds.has(it.id));
    if (rest.length) {
      sections.push(`<div class="market-section">
        <div class="market-section-head"><h3>更多扩展</h3><span class="meta">${rest.length} 个</span></div>
        <div class="market-grid">${rest.map((it) => renderMarketCard(it)).join('')}</div>
      </div>`);
    }
    html = sections.join('');
  } else {
    const ordered = sortMarketItems(filtered, marketSort || 'default');
    html = marketSort === 'downloads'
      ? `<div class="market-section"><div class="market-section-head"><h3>完整下载排行榜</h3><span class="meta">共 ${ordered.length} 个插件</span></div><div class="market-chart-grid">${ordered.map((it, idx) => renderMarketChartRow(it, idx + 1)).join('')}</div></div>`
      : `<div class="market-grid">${ordered.map((it) => renderMarketCard(it)).join('')}</div>`;
  }
  patchMarketHtml(sc.browseGridWrap, html);
  window.__catLoadMarketImages?.(sc.browseGridWrap);
}

function renderHookDiagnostics(items) {
  if (!items?.length) return '';
  const names = { onMessage:'消息', onBeforeWake:'唤醒前', onAfterReply:'回复后', onTick:'后台任务', onMessageSummary:'消息摘要' };
  const now = Date.now();
  const rows = items.map(({id, hookHealth:h, tickHealth:t}) => {
    const until = Math.max(h?.slowRetryAt || 0, t?.retryAt || 0);
    const stages = (h?.stages || []).map(s => esc(names[s.name] || '其他') + ' ' + Number(s.p50) + ' / ' + Number(s.p95) + '（' + Number(s.count) + ' 次）');
    return '<tr><td>' + esc(id) + '</td><td>' + (stages.join('<br>') || '—') + '</td><td>'
      + (Number(h?.slowCount) || 0) + ' / ' + (Number(h?.timeouts) || 0) + '</td><td>'
      + (until > now ? '后台冷却剩余 ' + Math.ceil((until-now)/1000) + ' 秒' : '无冷却') + '</td></tr>';
  });
  return '<details><summary>逐插件钩子耗时与冷却状态</summary><div style="overflow:auto"><table><thead><tr><th>插件</th><th>最近 128 次内 P50 / P95（ms）</th><th>累计慢调用 / 超时</th><th>刷新时状态</th></tr></thead><tbody>'
    + rows.join('') + '</tbody></table></div></details>';
}

function renderPluginDiagnostics(stats) {
  const d = stats?.diagnostics;
  const chat = stats?.chatDiagnostics;
  const names = { onMessage: '消息', onBeforeWake: '唤醒前', command: '命令' };
  const waitHtml = chat ? `<div class="meta">聊天等待 · P50 / P95（ms）</div>
    <div>${chat.stages.map(s => `${names[s.name] || '其他'} ${Number(s.p50)} / ${Number(s.p95)}（${Number(s.count)} 次）`).join(' · ') || '暂无样本'}</div>
    <div class="meta">后台观察 · 等待 ${Number(chat.queued)} · 执行 ${Number(chat.active)} · 完成 ${Number(chat.completed)} · 丢弃 ${Number(chat.dropped)} · 超时 ${Number(chat.timeouts)} · 异常 ${Number(chat.errors)}</div>` : '';
  if (!d) return waitHtml ? `<section class="market-diagnostics">${waitHtml}<button type="button" class="small" data-refresh-diagnostics>刷新诊断</button></section>` : '';
  const labels = { ready: '运行中', recovering: '恢复中', backoff: '恢复失败，稍后重试',
    idle: '空闲', offline: '离线，下次调用时恢复', closed: '已关闭', failed: '加载失败' };
  const hostRows = (d.hosts || []).map(h => {
    const r = h.resources;
    const usage = r ? `${(Number(r.rss) / 1048576).toFixed(1)} MiB · CPU ${Number(r.cpuMs)} ms` : '暂无采样';
    return `<tr><td>${h.name === 'shared' ? '共享宿主' : '编曲工坊'}</td>
      <td>${labels[h.state] || '未知'}</td><td>${Number(h.pid) || '—'}</td>
      <td>${Number(h.pending)}</td><td>${Number(h.timeouts)} / ${Number(h.recoveries)}</td><td>${usage}</td></tr>`;
  }).join('');
  const rows = [...d.plugins].sort((a, b) => b.p95 - a.p95);
  return `<section class="market-diagnostics">
    <div><strong>插件运行诊断</strong> · ${labels[d.state] || '未知'}
      <button type="button" class="small" data-refresh-diagnostics>刷新诊断</button></div>
    <div class="meta">在途 ${Number(d.pending)} · 宿主超时 ${Number(d.timeouts)} · 自动恢复 ${Number(d.recoveries)} · 恢复失败 ${Number(d.failures)}</div>
    ${d.preparing || d.draining ? `<div class="meta">新进程准备中 ${Number(d.preparing || 0)} · 等待旧进程完成请求 ${Number(d.draining || 0)}</div>` : ''}
    ${hostRows ? `<table><thead><tr><th>进程</th><th>状态</th><th>PID</th><th>在途</th><th>超时 / 恢复</th><th>内存与累计 CPU</th></tr></thead>
      <tbody>${hostRows}</tbody></table>
      <div class="meta">最近一次调用返回时采样，仅统计宿主进程，不含外部渲染程序。</div>` : ''}
    ${waitHtml}
    ${rows.length ? `<table><thead><tr><th>插件</th><th>样本</th><th>异常</th><th>P50 (ms)</th><th>P95 (ms)</th></tr></thead>
      <tbody>${rows.map(r => `<tr><td>${esc(r.id)}</td><td>${Number(r.count)}</td><td>${Number(r.errors)}</td><td>${Number(r.p50)}</td><td>${Number(r.p95)}</td></tr>`).join('')}</tbody></table>` : ''}
    <div class="meta">每个插件最近 128 次已完成调用，含抛出异常的调用。宿主超时单独统计。</div>
  </section>`;
}

function renderExtensionSchedulerCard(){
  const s=getExtSched(),al=s.allowedExtensions||[],as=new Set(al),im=window.__installedExtensionsMap;
  const te=im instanceof Map?[...im.values()].filter((e)=>e?.hooks?.includes('onTick')):[];
  const st=al.filter((id)=>!te.some((e)=>e.id===id));
  if(!te.length&&!st.length)return '';
  const chip=(id,lb,ck)=>`<label class="apple-check-chip"><input type="checkbox" data-ext-sched-item="${esc(id)}"${ck?' checked':''}><span>${esc(lb)}</span></label>`;
  const ch=[...te.map((e)=>chip(e.id,e.capsuleLabel||e.name||e.id,as.has(e.id))),...st.map((id)=>chip(id,`${id}（失效）`,1))].join('');
  return `<section class="market-diagnostics" data-ext-scheduler-card="1"><div class="row" style="justify-content:space-between;flex-wrap:wrap"><div class="row"><strong>定时调度</strong><span class="pill ${s.enabled?'g':'y'}">${s.enabled?'已开启':'已关闭'}</span></div><button type="button" class="small${s.enabled?'':' primary'}" data-ext-sched-master="1" data-sched-next="${s.enabled?0:1}">${s.enabled?'关闭':'开启'}总开关</button></div><div class="meta u-mt-4">白名单可推主人私聊纯文本（2次/时·6次/天·上限${s.maxAllowed||8}·即时生效）</div><div class="row u-mt-8" style="gap:8px;flex-wrap:wrap">${ch}</div></section>`;
}

function renderMarketInstalledPanel(sc) {
  if (!sc?.panelInstalled) return;
  if (!marketState) {
    const emptyHtml = marketLoadError
      ? renderMarketEmptyState({ icon: 'shield', title: '读取已安装列表失败', hint: marketLoadError, compact: true })
      : renderMarketEmptyState({ icon: 'clock', title: '正在读取已安装扩展…', compact: true });
    patchMarketHtml(sc.panelInstalled, emptyHtml);
    return;
  }
  const allItems = Array.isArray(marketState.list) ? marketState.list : [];
  const mktInstalled = allItems.filter((it) => Boolean(it.installed));
  const updatable = mktInstalled.filter((it) => Boolean(it.update));
  const upToDate = mktInstalled.filter((it) => !it.update);
  const localExts = Array.isArray(marketState.localExtensions) ? marketState.localExtensions : [];
  syncMarketSectionHeading();
  const htmlParts = [
    renderPluginDiagnostics(marketState.stats),
    renderHookDiagnostics(marketState.stats?.hookDiagnostics),
    renderExtensionSchedulerCard(),
    `<div class="row" style="justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
      <div class="meta">商店已装：<b>${mktInstalled.length}</b> 个${updatable.length ? `（<b>${updatable.length}</b> 个待更新）` : ''} · 本地自有扩展：<b>${localExts.length}</b> 个</div>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <button type="button" class="small" data-mkt-open-local-modal="1">${MKT_ICO.upload}本地安装自有插件</button>
        <button type="button" class="small" data-mkt-open-publish-hub="1">${MKT_ICO.send}打包提交到 GitHub MOD 仓库</button>
      </div>
    </div>`,
  ];
  if (updatable.length) {
    htmlParts.push(`<div class="market-section"><div class="market-section-head"><h3>待更新 (${updatable.length})</h3><button type="button" class="text-button" data-mkt-update-all-inline="1">全部更新 →</button></div><div class="market-installed-list">${updatable.map((it) => renderInstalledCompactRow(it, { isLocal: false })).join('')}</div></div>`);
  }
  if (upToDate.length || localExts.length) {
    htmlParts.push(`<div class="market-section"><div class="market-section-head"><h3>已安装 (${upToDate.length + localExts.length})</h3><span class="meta">直接拨动开关启停扩展</span></div><div class="market-installed-list">
      ${localExts.map((ext) => renderInstalledCompactRow(ext, { isLocal: true })).join('')}
      ${upToDate.map((it) => renderInstalledCompactRow(it, { isLocal: false })).join('')}
    </div></div>`);
  } else if (!updatable.length) {
    htmlParts.push(renderMarketEmptyState({
      icon: 'tray',
      title: '尚未安装任何扩展插件',
      hint: '可点击右上角「本地安装插件」导入你自己的插件，或在「精选插件」一键获取社区扩展',
      compact: true,
    }));
  }
  patchMarketHtml(sc.panelInstalled, htmlParts.join(''));
  window.__catLoadMarketImages?.(sc.panelInstalled);
  sc.panelInstalled.querySelector?.('[data-mkt-update-all-inline]')?.addEventListener('click', () => {
    void updateAllMarketExtensions();
  });
  const mb=sc.panelInstalled.querySelector?.('[data-ext-sched-master]');
  if(mb)mb.onclick=()=>{const en=mb.dataset.schedNext==='1';return saveExtSched(mb,{enabled:en},()=>renderMarketInstalledPanel(sc),`调度已${en?'开启':'关闭'}`);};
  for(const c of sc.panelInstalled.querySelectorAll?.('[data-ext-sched-item]')||[]){
    c.onchange=()=>{const id=c.dataset.extSchedItem,a=!!c.checked;return saveExtSched(c,{id,allowed:a},()=>renderMarketInstalledPanel(sc),`已${a?'授权':'取消'} ${id}`,()=>{c.checked=!a;});};
  }
  const refresh = sc.panelInstalled.querySelector?.('[data-refresh-diagnostics]');
  if (refresh) refresh.onclick = async () => {
    const snapshot = marketState;
    refresh.disabled = true;
    try {
      const result = await api('/api/extensions');
      if (snapshot !== marketState) return;
      if (!result?.ok) throw new Error(result?.error || '刷新诊断失败');
      snapshot.stats = result.stats;
      setExtSched(result.scheduler);
      renderMarketInstalledPanel(sc);
    } catch (err) {
      showConsoleToast(err.message);
    } finally {
      refresh.disabled = false;
    }
  };
  if(window.__installedExtensionsMap?.size)loadExtSched(()=>{if(currentConsolePage==='market')renderMarketInstalledPanel(sc);});
}

function renderMarketSourcePanel(sc) {
  if (!sc?.panelSource) return;
  syncMarketSectionHeading();
  const cfg = marketState?.sourceInfo || {};
  const mods = getMarketModulesMeta();
  const sig = JSON.stringify([
    cfg.sourceMode || 'auto',
    cfg.registryUrl || '',
    cfg.allowRemoteImages !== false,
    Boolean(cfg.fallbackUsed),
    cfg.fallbackReason || '',
    mods.map((m) => `${m.id}:${m.label}`),
  ]);
  if (sc.panelSource.__mktSourceSig === sig && sc.panelSource.innerHTML !== '') return;
  sc.panelSource.__mktSourceSig = sig;

  const modOpts = mods.map((m) => `<option value="${esc(m.id)}">${esc(m.label)} (${esc(m.id)})</option>`).join('');
  sc.panelSource.innerHTML = `<div class="market-dev-grid">
    <div class="market-dev-card">
      <h4 class="u-m-0">${MKT_ICO.upload}本地安装自有插件</h4>
      <div class="meta">支持拖拽上传 <code>.zip</code> 压缩包、单个 <code>.mjs / .js</code> 脚本或整个插件目录，也可直接粘贴本机路径安装；自动扫描敏感权限并热加载挂载胶囊。</div>
      <label for="mktQuickLocalPath">本机插件路径（可选快捷导入）</label>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <input type="text" id="mktQuickLocalPath" class="u-flex-1-min180" placeholder="例如 ~/my-plugin 或留空打开拖拽面板">
        <button type="button" class="small" id="mktQuickLocalInstallBtn">路径导入</button>
      </div>
      <div class="row u-mt-8" style="gap:8px;flex-wrap:wrap">
        <button type="button" class="small primary" data-mkt-open-local-modal="1">${MKT_ICO.upload}打开文件 / 文件夹拖拽安装器</button>
      </div>
    </div>

    <div class="market-dev-card">
      <h4 class="u-m-0">${MKT_ICO.send}提交已装插件到 GitHub MOD 仓库</h4>
      <div class="meta">把任意已安装并调试好的插件一键补齐标准清单、静态安全体检、生成确定性 <code>&lt;id&gt;-v&lt;version&gt;.zip</code>，直连提交到 <code>LeisureLake/agy-hakimipara</code> 的 <code>mods-registry</code> 分支。</div>
      <div class="meta u-mt-4">• <b>社区投稿</b>：自动 Fork 并创建带安全审计表的 Pull Request（或免 Token 网页投稿）<br>• <b>仓库维护者</b>：一键直推 <code>mods-registry</code> 立即更新索引上架商店</div>
      <div class="row u-mt-8" style="gap:8px;flex-wrap:wrap">
        <button type="button" class="small primary" data-mkt-open-publish-hub="1">${MKT_ICO.send}打开发布与投稿工作台</button>
      </div>
    </div>

    <div class="market-dev-card">
      <h4 class="u-m-0">${MKT_ICO.globe}插件市场索引源</h4>
      <div class="meta">默认「自动」优先读取你的 GitHub 官方商店源，离线或网络异常时自动无感回退本地内置源。</div>
      <label for="mktSourceMode">索引模式</label>
      <select id="mktSourceMode">
        <option value="auto"${cfg.sourceMode === 'auto' ? ' selected' : ''}>自动（远端优先，失败自动兜底本地源）</option>
        <option value="github"${cfg.sourceMode === 'github' ? ' selected' : ''}>GitHub 官方商店源 (LeisureLake)</option>
        <option value="local"${cfg.sourceMode === 'local' ? ' selected' : ''}>仅本地内置源 (market-catalog)</option>
        <option value="gitee"${cfg.sourceMode === 'gitee' ? ' selected' : ''}>Gitee 国内镜像</option>
        <option value="custom"${cfg.sourceMode === 'custom' ? ' selected' : ''}>自定义索引 URL</option>
      </select>
      <label for="mktRegistryUrl">自定义索引 URL（选填）</label>
      <input type="url" id="mktRegistryUrl" value="${esc(cfg.registryUrl || '')}" placeholder="https://.../index.json">
      <label class="row"><input type="checkbox" id="mktAllowRemoteImages"${cfg.allowRemoteImages !== false ? ' checked' : ''}>加载外部图标和预览图</label>
      <div class="meta">浏览时，外部图片服务器可以看到你的 IP 地址和访问时间。关闭后仍可查看本地包内图片。</div>
      ${cfg.fallbackUsed ? `<div class="meta">当前已自动回退至本地内置源（${esc(cfg.fallbackReason || '远端暂不可达')}）</div>` : ''}
      <div class="row u-mt-8" style="gap:8px">
        <button type="button" class="small primary" id="mktSaveSourceBtn">保存并刷新索引</button>
      </div>
    </div>

    <div class="market-dev-card">
      <h4 class="u-m-0">${MKT_ICO.puzzle}新建本地插件模板</h4>
      <div class="meta">在数据目录生成包含 <code>extension.json</code>、<code>index.mjs</code>、<code>README.md</code>、<code>LICENSE</code> 的标准目录插件并自动热加载。</div>
      <label for="mktNewId">插件 ID *（小写字母开头，含小写字母/数字/-）</label>
      <input type="text" id="mktNewId" placeholder="例如 my-cool-helper">
      <label for="mktNewName">胶囊显示名称 *</label>
      <input type="text" id="mktNewName" placeholder="例如 群聊实用小助手">
      <label for="mktNewModule">归属侧边栏模块 *</label>
      <select id="mktNewModule">${modOpts}</select>
      <label for="mktNewDesc">功能简介</label>
      <input type="text" id="mktNewDesc" placeholder="一句话描述插件用途">
      <div class="row u-mt-8" style="gap:8px;align-items:center">
        <button type="button" class="small primary" id="mktCreateScaffoldBtn">一键生成并热加载</button>
        <span class="meta" id="mktScaffoldMsg"></span>
      </div>
    </div>
  </div>`;
  upgradeMarketDynamicControls(sc.panelSource);
}

function renderMarketPanelsContent(sc) {
  if (!sc) return;
  if (!marketSearchComposing && document.activeElement !== sc.searchInput && sc.searchInput.value !== marketQuery) {
    sc.searchInput.value = marketQuery;
  }
  renderMarketBrowseChips(sc);
  renderMarketBrowseGrid(sc);
  renderMarketInstalledPanel(sc);
  renderMarketSourcePanel(sc);
}

function setMarketTab(targetTab, { animate = true, keepHighlight = false } = {}) {
  const nextTab = normalizeMarketTabKey(targetTab);
  const prevTab = normalizeMarketTabKey(marketTab);
  const body = document.getElementById('marketBody');
  const sc = body ? ensureMarketBodyScaffold(body) : null;
  const track = ensureMarketTabsMounted();

  if (!keepHighlight) marketHighlightPluginId = '';
  marketTab = nextTab;

  for (const btn of getMarketTabButtons(track)) {
    const key = btn.dataset?.marketTab || btn.getAttribute?.('data-market-tab') || '';
    const active = key === nextTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  }

  const fromIdx = MARKET_TAB_ORDER.indexOf(prevTab);
  const toIdx = MARKET_TAB_ORDER.indexOf(nextTab);
  const motion = {
    dir: toIdx >= fromIdx ? 1 : -1,
    span: Math.max(1, Math.abs(toIdx - fromIdx)),
    changed: prevTab !== nextTab,
  };
  const marketSec = document.getElementById('section-market');
  const onMarketPage = (typeof currentConsolePage === 'string' && currentConsolePage === 'market')
    || Boolean(marketSec && !marketSec.hidden);
  const canAnimate = Boolean(animate && motion.changed && onMarketPage && sc);

  if (!motion.changed && sc) {
    const curPanel = [sc.panelBrowse, sc.panelInstalled, sc.panelSource].find((el) => el.dataset?.marketPanel === nextTab);
    if (curPanel && !curPanel.hidden) {
      renderMarketPanelsContent(sc);
      return;
    }
  }

  if (motion.changed || !track?.__lgSeg) {
    track?.__lgSeg?.sync?.({ immediate: !canAnimate });
  }

  if (!sc) return;
  renderMarketPanelsContent(sc);

  const panels = [sc.panelBrowse, sc.panelInstalled, sc.panelSource];
  const prevEls = panels.filter((el) => el.dataset?.marketPanel === prevTab);
  const nextEls = panels.filter((el) => el.dataset?.marketPanel === nextTab);
  const applyVisibility = () => {
    for (const el of panels) {
      el.hidden = el.dataset?.marketPanel !== nextTab;
    }
  };

  if (canAnimate && typeof window.transitionSubTabPanels === 'function') {
    window.transitionSubTabPanels({
      prevEls,
      nextEls,
      dir: motion.dir,
      span: motion.span,
      hostCard: marketSec,
      animate: true,
      applyVisibility,
    });
  } else {
    applyVisibility();
  }
}

function renderMarketPage() {
  const body = document.getElementById('marketBody');
  const pill = document.getElementById('marketSourcePill');
  const revokedEl = document.getElementById('marketRevokedBanner');
  const track = ensureMarketTabsMounted();
  const source = marketState?.sourceInfo;
  if (pill && source) {
    const stale = source.stale === true;
    pill.textContent = marketSourceText(source) + (stale ? ' · 缓存已过期' : '');
    const hint = source.refreshing && !marketLoadError ? '已请求后台更新。' : '';
    pill.title = stale ? `${hint}点「刷新索引」重新获取列表。` : '';
  }
  if (!body) return;

  marketTab = normalizeMarketTabKey(marketTab);

  if (revokedEl) {
    const rev = Array.isArray(marketState?.revoked) ? marketState.revoked : [];
    if (rev.length > 0) {
      revokedEl.hidden = false;
      revokedEl.innerHTML = `${MKT_ICO.warn}<b>检测到已安装插件存在安全撤回公告：</b>${rev.map((r) => `${esc(r.name || r.id)} v${esc(r.version)}（${esc(r.reason)}）`).join('；')}，建议立即卸载。`;
    } else {
      revokedEl.hidden = true;
      revokedEl.textContent = '';
    }
  }

  for (const btn of getMarketTabButtons(track)) {
    const key = btn.dataset?.marketTab || btn.getAttribute?.('data-market-tab') || '';
    const active = key === marketTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  track?.__lgSeg?.sync?.({ immediate: true });

  const sc = ensureMarketBodyScaffold(body);
  renderMarketPanelsContent(sc);
  for (const el of [sc.panelBrowse, sc.panelInstalled, sc.panelSource]) {
    el.hidden = el.dataset?.marketPanel !== marketTab;
  }

  if (marketHighlightPluginId && typeof body.querySelector === 'function') {
    const targetCard = body.querySelector(`[data-mkt-card-id="${cssAttrEsc(marketHighlightPluginId)}"]`);
    if (targetCard && targetCard.scrollIntoView) {
      targetCard.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }
}

function refreshExtensionMarket({ force = false } = {}) {
  const pending = marketListRequest;
  if (pending && pending.installed === __lastExtensionsPayload && (!force || pending.force)) {
    return pending.promise;
  }
  const request = { force, installed: __lastExtensionsPayload };
  marketListRequest = request;
  request.promise = readMarketSnapshot(request);
  return request.promise;
}

async function readMarketSnapshot(request) {
  try {
    const r = await api(request.force ? '/api/extensions/market/list?force=1' : '/api/extensions/market/list');
    if (marketListRequest !== request) return;
    if (r?.ok) {
      marketLoadError = '';
      marketState = r;
      if (Array.isArray(r.extensions)) window.syncInstalledExtensionsData?.(r);
      updateSidebarMarketBadge();
    } else {
      marketLoadError = r?.error || '读取插件商店失败';
    }
  } catch (err) {
    if (marketListRequest === request) marketLoadError = err?.message || String(err);
  } finally {
    if (marketListRequest === request) {
      marketListRequest = null;
      if (typeof currentConsolePage === 'string' && currentConsolePage === 'market') renderMarketPage();
    }
  }
}

function refreshAfterMarketChange(result, changedIds = [], { force = false } = {}) {
  marketListRequest = null;
  for (const id of changedIds) extGuideCache.delete(id);
  if (Array.isArray(result?.extensions) && typeof renderExtensionsTable === 'function') {
    renderExtensionsTable(result);
  }
  return refreshExtensionMarket({ force });
}

async function postMarketWithProgress(path, body) {
  const wrap = document.getElementById('marketProgressWrap');
  const textEl = document.getElementById('marketProgressText');
  const pctEl = document.getElementById('marketProgressPct');
  const fillEl = document.getElementById('marketProgressFill');
  if (textEl) textEl.textContent = '准备中…';
  if (pctEl) pctEl.textContent = '0%';
  if (fillEl) fillEl.style.width = '0%';
  if (wrap) wrap.hidden = false;

  let active = true;
  let timer;
  const tick = async () => {
    if (!active) return;
    try {
      const r = await api('/api/extensions/market/progress');
      const p = r?.progress;
      if (!active || !p) return;
      const stageMap = { index: '校验索引', download: '下载安装包', install: '校验并解压', start: '热加载插件' };
      const batchTxt = p.batch ? `(${p.batch.index}/${p.batch.total}) ` : '';
      let pct = p.stage === 'index' ? 15 : (p.stage === 'install' ? 75 : (p.stage === 'start' ? 92 : 40));
      if (p.stage === 'download' && p.total > 0) {
        pct = Math.max(20, Math.min(70, Math.round((p.received / p.total) * 50) + 20));
      }
      if (textEl) textEl.textContent = `${batchTxt}${p.name || p.id} · ${stageMap[p.stage] || '处理中'}…`;
      if (pctEl) pctEl.textContent = `${pct}%`;
      if (fillEl) fillEl.style.width = `${pct}%`;
    } catch {
      // 进度读取失败不应打断安装
    } finally {
      if (active) timer = setTimeout(tick, 350);
    }
  };
  timer = setTimeout(tick, 350);
  try {
    return await api(path, 'POST', body);
  } finally {
    active = false;
    clearTimeout(timer);
    if (wrap) wrap.hidden = true;
  }
}

async function runMarketOperation(operation) {
  if (marketBusy) return;
  marketBusy = true;
  const updateBtn = document.getElementById('marketUpdateAllBtn');
  try {
    if (updateBtn) updateBtn.disabled = true;
    renderMarketPage();
    await operation();
  } catch (err) {
    await uiAlert(`商店操作异常：${err?.message || String(err)}`);
  } finally {
    marketBusy = false;
    if (updateBtn) updateBtn.disabled = false;
    renderMarketPage();
  }
}

function setMarketInstallSpinning(id, spinning) {
  if (!id || typeof document === 'undefined') return;
  for (const btn of document.querySelectorAll(`[data-mkt-install="${cssAttrEsc(id)}"]`)) {
    btn.classList.toggle('is-installing', Boolean(spinning));
    btn.setAttribute('aria-busy', spinning ? 'true' : 'false');
  }
}

async function installMarketExtension(id) {
  if (!id || marketBusy) return;
  setMarketInstallSpinning(id, true);
  try {
    await runMarketOperation(async () => {
      const install = (confirmCapabilities, approvalId) => postMarketWithProgress('/api/extensions/market/install', { id, confirmCapabilities, approvalId });
      let r = await install(false);
      if (r?.needConfirm) {
        const caps = (r.capabilityDetails || []).map((c) => `• ${c.label}：${c.description}`).join('\n');
        const ok = await uiConfirm(`插件「${r.name || id}」v${r.version} 声明了以下运行权限：\n\n${caps}\n\n确认信任并安装该插件吗？`);
        if (!ok) return;
        r = await install(true, r.approvalId);
      }
      if (!r?.ok) {
        await uiAlert(r?.error || r?.message || '安装失败');
        return;
      }
      await refreshAfterMarketChange(r, [id]);
      showConsoleToast(r.message || `已安装 ${id}`);
    });
  } finally {
    setMarketInstallSpinning(id, false);
  }
}

async function uninstallMarketExtension(id, { purge = false, allowLocal = false } = {}) {
  if (!id) return;
  await runMarketOperation(async () => {
    const shouldPurge = Boolean(purge);
    const kindLabel = allowLocal ? '本地扩展' : '商店插件';
    const confirmMsg = shouldPurge
      ? `确认卸载${kindLabel}「${id}」并清除已保存配置？\n\n插件源码将安全归档到 extensions/.trash/，同时清理该插件的配置与启停记录。`
      : `确认卸载${kindLabel}「${id}」？\n\n插件源码将安全归档到 extensions/.trash/，已保存的配置将保留以便日后重装恢复。`;
    if (!await uiConfirm(confirmMsg)) return;
    const reqBody = allowLocal ? { id, purge: shouldPurge, allowLocal: true } : { id, purge: shouldPurge };
    const r = await api('/api/extensions/market/remove', 'POST', reqBody);
    if (!r?.ok) {
      await uiAlert(r?.error || r?.message || '卸载失败');
      return;
    }
    await refreshAfterMarketChange(r, [id]);
    if (typeof currentConsolePage === 'string' && currentConsolePage === `ext:${id}` && typeof setConsolePage === 'function') {
      setConsolePage('market', { focus: true });
    }
    showConsoleToast(r.message || `已卸载 ${id}`);
  });
}

async function updateAllMarketExtensions() {
  await runMarketOperation(async () => {
    const r = await postMarketWithProgress('/api/extensions/market/update-all', {});
    const updatedIds = Array.isArray(r?.updated) ? r.updated.map((item) => item.id) : [];
    await refreshAfterMarketChange(r, updatedIds);
    const summary = r?.message || r?.error || (r?.ok ? '已完成一键更新' : '部分插件更新失败');
    const detail = r?.failed?.[0] || r?.skipped?.[0];
    showConsoleToast(detail ? `${summary} · ${detail.name || detail.id}：${detail.message}` : summary);
  });
}

// ── 本地安装自有插件（支持 .zip / 单 .mjs / 文件夹 / 拖拽目录 / 本机路径） ─────

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, sub);
  }
  return typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
}

function shouldSkipBrowserUploadPath(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm) return true;
  const segs = norm.split('/').filter(Boolean);
  if (!segs.length) return true;
  for (let i = 0; i < segs.length - 1; i += 1) {
    const s = segs[i];
    if (s === 'node_modules' || s === '.git' || s === '__MACOSX' || s === '.trash' || s.startsWith('.')) {
      return true;
    }
  }
  const base = segs[segs.length - 1];
  return base === '.DS_Store' || base === 'Thumbs.db' || base.startsWith('._');
}

async function buildPayloadFromBrowserFiles(fileRecords) {
  if (!Array.isArray(fileRecords) || fileRecords.length === 0) {
    throw new Error('未选择任何插件文件');
  }
  if (fileRecords.length === 1 && /\.zip$/i.test(fileRecords[0].file?.name || fileRecords[0].relPath || '')) {
    const f = fileRecords[0].file;
    const buf = await f.arrayBuffer();
    return {
      fileName: f.name,
      zipBase64: arrayBufferToBase64(buf),
    };
  }
  const files = [];
  for (const rec of fileRecords) {
    const f = rec.file;
    const rel = String(rec.relPath || f?.webkitRelativePath || f?.name || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!f || !rel || shouldSkipBrowserUploadPath(rel)) continue;
    const buf = await f.arrayBuffer();
    files.push({
      path: rel,
      contentBase64: arrayBufferToBase64(buf),
    });
  }
  if (!files.length) {
    throw new Error('所选目录中未找到有效的插件源码文件');
  }
  return {
    fileName: fileRecords[0].relPath || fileRecords[0].file?.name || '',
    files,
  };
}

async function extractDroppedFileRecords(dataTransfer) {
  const items = Array.from(dataTransfer?.items || []);
  const webkitEntries = items
    .map((it) => (typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null))
    .filter(Boolean);

  if (webkitEntries.some((e) => e.isDirectory)) {
    const collected = [];
    const readEntry = async (entry, prefix = '') => {
      if (entry.isFile) {
        const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (shouldSkipBrowserUploadPath(relPath)) return;
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
        collected.push({ relPath, file });
      } else if (entry.isDirectory) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '__MACOSX' || entry.name.startsWith('.')) {
          return;
        }
        const dirPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
        const reader = entry.createReader();
        while (true) {
          const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
          if (!batch || batch.length === 0) break;
          for (const child of batch) {
            await readEntry(child, dirPrefix);
          }
        }
      }
    };
    for (const rootEntry of webkitEntries) {
      await readEntry(rootEntry, '');
    }
    return collected;
  }

  return Array.from(dataTransfer?.files || []).map((file) => ({
    relPath: file.webkitRelativePath || file.name,
    file,
  }));
}

function collectLocalInstallModalOverrides() {
  const overrideModule = document.getElementById('localInstallOverrideModule')?.value?.trim() || '';
  const overrideId = document.getElementById('localInstallOverrideId')?.value?.trim() || '';
  const overrideName = document.getElementById('localInstallOverrideName')?.value?.trim() || '';
  const author = document.getElementById('localInstallOverrideAuthor')?.value?.trim() || '';
  return {
    ...(overrideModule ? { overrideModule } : {}),
    ...(overrideId ? { overrideId } : {}),
    ...(overrideName ? { overrideName } : {}),
    ...(author ? { author } : {}),
  };
}

function setLocalInstallStatus(text, isErr = false) {
  const el = document.getElementById('localInstallStatusMsg');
  if (!el) return;
  el.textContent = String(text || '');
  el.className = isErr ? 'meta err u-mt-8' : 'meta u-mt-8';
}

function openLocalInstallModal() {
  const ov = document.getElementById('localInstallModalOverlay');
  if (!ov) return;
  setLocalInstallStatus('');
  upgradeMarketDynamicControls(ov);
  ov.classList.add('open');
}

function closeLocalInstallModal() {
  document.getElementById('localInstallModalOverlay')?.classList?.remove('open');
}

async function installLocalExtension(payload) {
  if (!payload || typeof payload !== 'object') return null;
  let finalResult = null;
  await runMarketOperation(async () => {
    setLocalInstallStatus(payload.remoteUrl ? '正在拉取并校验远端 / PR 插件包…' : '正在校验并准备本地插件包…');
    let overwrite = false;
    let approvalId = '';
    let r = await postMarketWithProgress('/api/extensions/market/install-local', {
      ...payload,
      confirmCapabilities: false,
      overwrite: false,
    });

    if (r?.needOverwrite) {
      const okOverwrite = await uiConfirm(
        r.message || `本地已存在同名插件「${r.id}」，确认用当前本地包覆盖并保留现有配置吗？`,
      );
      if (!okOverwrite) {
        setLocalInstallStatus('已取消覆盖安装');
        return;
      }
      overwrite = true;
      approvalId = r.approvalId || '';
      r = await postMarketWithProgress('/api/extensions/market/install-local', {
        approvalId,
        overwrite: true,
        confirmCapabilities: false,
      });
    }

    if (r?.needConfirm) {
      const caps = (r.capabilityDetails || []).map((c) => `• ${c.label || c.id}：${c.description || ''}`).join('\n');
      const undeclaredHint = Array.isArray(r.undeclaredCapabilities) && r.undeclaredCapabilities.length > 0
        ? `\n\n（注：静态扫描自动识别并补齐了代码使用的权限：${r.undeclaredCapabilities.join(', ')}）`
        : '';
      const okCap = await uiConfirm(
        `本地插件「${r.name || r.id}」v${r.version || '1.0.0'} 需要以下运行权限：\n\n${caps}${undeclaredHint}\n\n确认信任并安装该本地插件吗？`,
      );
      if (!okCap) {
        setLocalInstallStatus('已取消权限授权');
        return;
      }
      r = await postMarketWithProgress('/api/extensions/market/install-local', {
        approvalId: r.approvalId || approvalId,
        overwrite,
        confirmCapabilities: true,
      });
    }

    if (!r?.ok) {
      const errMsg = r?.error || r?.message || '本地安装失败';
      setLocalInstallStatus(errMsg, true);
      await uiAlert(errMsg);
      return;
    }

    finalResult = r;
    setLocalInstallStatus('');
    closeLocalInstallModal();
    marketHighlightPluginId = r.id || '';
    if (typeof setConsolePage === 'function' && currentConsolePage !== 'market') {
      setConsolePage('market', { focus: true });
    }
    await refreshAfterMarketChange(r, r.id ? [r.id] : []);
    setMarketTab('installed', { animate: true, keepHighlight: true });
    showConsoleToast(r.message || `本地插件 ${r.id} 安装成功`);
  });
  return finalResult;
}

async function handleBrowserFileInstall(fileRecords) {
  try {
    setLocalInstallStatus('正在读取所选插件文件…');
    const filePayload = await buildPayloadFromBrowserFiles(fileRecords);
    const overrides = collectLocalInstallModalOverrides();
    await installLocalExtension({ ...filePayload, ...overrides });
  } catch (err) {
    const msg = err?.message || String(err);
    setLocalInstallStatus(msg, true);
    await uiAlert(msg);
  }
}

function isRemoteExtensionSpecClient(raw) {
  const txt = String(raw || '').trim();
  return /^(?:pr\s*[:#]?\s*\d+|#\d+|[a-z]+:\/\/)/i.test(txt);
}

async function openExtensionMarket({ tab = 'browse', module = '', highlightId = '' } = {}) {
  if (tab) marketTab = normalizeMarketTabKey(tab);
  if (module !== undefined) marketFilterMod = module;
  marketHighlightPluginId = highlightId || '';
  if (typeof setConsolePage === 'function' && currentConsolePage !== 'market') {
    setConsolePage('market', { focus: true });
  }
  renderMarketPage();
  await refreshExtensionMarket({ force: false });
}

window.openExtensionMarket = openExtensionMarket;
window.refreshExtensionMarket = refreshExtensionMarket;
window.uninstallMarketExtension = uninstallMarketExtension;
window.installLocalExtension = installLocalExtension;
window.openLocalInstallModal = openLocalInstallModal;
window.isRemoteExtensionSpecClient = isRemoteExtensionSpecClient;
window.renderMarketPage = renderMarketPage;
window.setMarketTab = setMarketTab;

ensureMarketTabsMounted();

document.getElementById('extOpenMarketBtn')?.addEventListener?.('click', () => {
  void openExtensionMarket({ tab: 'browse' });
});
document.getElementById('marketRefreshBtn')?.addEventListener?.('click', () => {
  void refreshExtensionMarket({ force: true });
});
document.getElementById('marketLocalInstallBtn')?.addEventListener?.('click', () => {
  openLocalInstallModal();
});
document.getElementById('marketOpenPublishBtn')?.addEventListener?.('click', () => {
  void openModPublishModal('');
});

// 本地安装弹窗事件绑定
document.getElementById('localInstallCloseTopBtn')?.addEventListener?.('click', closeLocalInstallModal);
document.getElementById('localInstallCancelBtn')?.addEventListener?.('click', closeLocalInstallModal);
document.getElementById('localInstallModalOverlay')?.addEventListener?.('click', (ev) => {
  if (ev.target?.id === 'localInstallModalOverlay') closeLocalInstallModal();
});
document.getElementById('localInstallPickFileBtn')?.addEventListener?.('click', (ev) => {
  ev.stopPropagation?.();
  const inp = document.getElementById('localInstallFileInput');
  if (inp) { inp.value = ''; inp.click(); }
});
document.getElementById('localInstallPickDirBtn')?.addEventListener?.('click', (ev) => {
  ev.stopPropagation?.();
  const inp = document.getElementById('localInstallDirInput');
  if (inp) { inp.value = ''; inp.click(); }
});
document.getElementById('localInstallFileInput')?.addEventListener?.('change', (ev) => {
  const files = Array.from(ev.target?.files || []);
  if (files.length) void handleBrowserFileInstall(files.map((file) => ({ relPath: file.name, file })));
});
document.getElementById('localInstallDirInput')?.addEventListener?.('change', (ev) => {
  const files = Array.from(ev.target?.files || []);
  if (files.length) void handleBrowserFileInstall(files.map((file) => ({ relPath: file.webkitRelativePath || file.name, file })));
});
document.getElementById('localInstallByPathBtn')?.addEventListener?.('click', () => {
  const specVal = document.getElementById('localInstallPathInput')?.value?.trim() || '';
  if (!specVal) {
    setLocalInstallStatus('请输入本机路径、pr:编号（如 pr:78）或 GitHub/HTTPS 插件链接', true);
    return;
  }
  const overrides = collectLocalInstallModalOverrides();
  if (isRemoteExtensionSpecClient(specVal)) {
    void installLocalExtension({ remoteUrl: specVal, ...overrides });
  } else {
    void installLocalExtension({ localPath: specVal, ...overrides });
  }
});

const __localDropZone = document.getElementById('localInstallDropZone');
if (__localDropZone) {
  __localDropZone.addEventListener?.('click', (ev) => {
    if (ev.target?.closest?.('button')) return;
    const inp = document.getElementById('localInstallFileInput');
    if (inp) { inp.value = ''; inp.click(); }
  });
  __localDropZone.addEventListener?.('dragover', (ev) => {
    ev.preventDefault?.();
    __localDropZone.classList?.add('is-dragover');
  });
  __localDropZone.addEventListener?.('dragleave', () => {
    __localDropZone.classList?.remove('is-dragover');
  });
  __localDropZone.addEventListener?.('drop', async (ev) => {
    ev.preventDefault?.();
    __localDropZone.classList?.remove('is-dragover');
    try {
      const records = await extractDroppedFileRecords(ev.dataTransfer);
      if (records.length) {
        await handleBrowserFileInstall(records);
      }
    } catch (err) {
      setLocalInstallStatus(err?.message || String(err), true);
    }
  });
}

const __marketSourcePill = document.getElementById('marketSourcePill');
if (__marketSourcePill) {
  if (__marketSourcePill.style) __marketSourcePill.style.cursor = 'pointer';
  __marketSourcePill.addEventListener?.('click', () => {
    void refreshExtensionMarket({ force: true });
  });
}
document.getElementById('marketUpdateAllBtn')?.addEventListener?.('click', updateAllMarketExtensions);
document.getElementById('marketMainTabs')?.addEventListener?.('click', (ev) => {
  const track = document.getElementById('marketMainTabs');
  const btn = ev.target?.closest?.('.v2-main-tab')
    || getMarketTabButtons(track).find((b) => b === ev.target || b.contains?.(ev.target));
  const tabKey = btn?.dataset?.marketTab || btn?.getAttribute?.('data-market-tab');
  if (!tabKey) return;
  setMarketTab(tabKey, { animate: true });
});

// 控制台就绪后轻量同步一次商店角标与已安装插件胶囊，不阻塞首屏渲染
setTimeout(() => {
  if (typeof refreshExtensionsPanel === 'function') {
    void refreshExtensionsPanel().then(() => {
      let rawHash = typeof location === 'object' && location.hash ? location.hash.slice(1).trim() : '';
      if (rawHash) {
        try { rawHash = decodeURIComponent(rawHash).trim(); } catch {}
      }
      if (!rawHash || typeof setConsolePage !== 'function') return;
      const isExtHash = rawHash.startsWith('ext:') || (window.__extCapsuleAliases && Object.hasOwn(window.__extCapsuleAliases, rawHash));
      if (isExtHash && (!currentConsolePage || currentConsolePage === 'overview')) {
        setConsolePage(rawHash, { updateHash: false });
      }
    });
  }
  void refreshExtensionMarket({ force: false });
}, 500);
