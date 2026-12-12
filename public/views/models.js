// ── 模型与思考强度配置 ──────────────────────────────────────────────────────
let currentBackend = 'agy-cli';
let currentLiveModel = '';
let currentLiveEffort = '';
let currentActiveTurns = 0;
let lastKnownStatus = null;

function formatModelBadge(model, effort) {
  const m = String(model || '').trim();
  const e = String(effort || '').trim();
  if (!m) return '模型未指定';
  return e && e !== 'none' ? `${m} · ${e}` : m;
}

function updateLiveModelChip(model, effort) {
  if (model) currentLiveModel = String(model);
  if (effort !== undefined) currentLiveEffort = String(effort);
  const chip = document.getElementById('liveCurrentModel');
  if (chip) chip.textContent = formatModelBadge(currentLiveModel, currentLiveEffort);
}

function updateLiveActiveBadge(count) {
  const n = Math.max(0, Number(count) || 0);
  currentActiveTurns = n;
  const badge = document.getElementById('liveActiveCount');
  if (badge) {
    badge.textContent = String(n);
    badge.classList.toggle('live-busy', n > 0);
    badge.title = n > 0 ? `${n} 个回合正在思考中` : '当前无活跃回合';
  }
}

function applyBackendBranding(status) {
  const isAgy = (status?.backend || currentBackend) === 'agy-cli';
  const useClientLs = isAgy && status?.agy?.backend === 'client-ls';
  const brandSub = document.getElementById('brandSubtitle');
  const bottomSub = document.getElementById('sidebarBottomSub');
  const metricLabel = document.getElementById('metricDshLabel');
  const dshTitle = document.getElementById('engineSectionTitle');
  if (brandSub) brandSub.textContent = useClientLs ? 'By Bilibili 陆嘉静 · 内置引擎' : 'By Bilibili 陆嘉静 · AGY 引擎';
  if (bottomSub) bottomSub.innerHTML = '<span class="local-dot"></span>' + (useClientLs ? 'QQ ↔ 客户端内置引擎' : 'QQ ↔ AGY 独立引擎');
  if (metricLabel) metricLabel.textContent = useClientLs ? 'Antigravity 内置引擎' : 'AGY 推理引擎';
  if (dshTitle) dshTitle.textContent = '模型与思考强度';
}

const MS_EFFORT_DEFS = [
  { id: 'low',    icon: '⚡', title: '低 · Low',    desc: '直觉秒回 · 高频水群闲聊' },
  { id: 'medium', icon: '⚖️', title: '中 · Medium', desc: '均衡推荐 · 兼顾网感与速度' },
  { id: 'high',   icon: '🧠', title: '高 · High（🐢 重型慢速）',   desc: '深度思考 · 群聊较慢（适合复杂查证）' },
  { id: 'xhigh',  icon: '🌌', title: '极高 · XHigh（🐢 重型慢速）', desc: '超深推演 · 群聊很慢（旗舰高难预算）' },
  { id: 'max',    icon: '🔥', title: '最大 · Max',   desc: '满血极限思考预算' },
];

const MS_FAMILY_DESCRIPTIONS = {
  'gemini-4-neon': '旗舰高频群聊主力 · 反应敏锐懂梗',
  'gemini-4-carbon': '全能深度均衡 · 长上下文最稳',
  'gemini-4-argon': '严谨逻辑推理 · 深度事实核查',
  'gemini-4-hydrogen': '高性价比全能主力 · 日常挂机推荐',
  'gemini-3.8-flash': '轻量极速秒回 · 日常挂机最省',
  'claude-opus-5-5': '殿堂级细腻文笔 · 极高活人角色感',
  'claude-sonnet-5-5': '自然灵动口语 · 均衡角色扮演',
  'gemini-pro-orchestrator-neon': '多步任务编排路由 · Neon 内核',
  'gemini-pro-orchestrator': '多步任务编排路由 · Carbon 内核',
  'gemini-pro-orchestrator-argon': '多步任务编排路由 · Argon 内核',
  'gpt-oss-120b': '120B 开源大参数对话模型',
};

let msFamilies = [];
let msSelectedBaseId = '';
let msSelectedEffort = 'medium';
let msVendorFilter = 'all';
let msAdvertisedEfforts = ['low', 'medium', 'high', 'xhigh'];

const GEMINI_LOGO_SVG = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><clipPath id="g"><path d="M12 1C12.35 6.8 17.2 11.65 23 12C17.2 12.35 12.35 17.2 12 23C11.65 17.2 6.8 12.35 1 12C6.8 11.65 11.65 6.8 12 1Z"/></clipPath><radialGradient id="gr" cx=".5" cy=".08" r=".65"><stop offset="0" stop-color="#EA4335"/><stop offset="1" stop-color="#EA4335" stop-opacity="0"/></radialGradient><radialGradient id="gy" cx=".08" cy=".5" r=".65"><stop offset="0" stop-color="#FBBC04"/><stop offset="1" stop-color="#FBBC04" stop-opacity="0"/></radialGradient><radialGradient id="gg" cx=".5" cy=".92" r=".65"><stop offset="0" stop-color="#34A853"/><stop offset="1" stop-color="#34A853" stop-opacity="0"/></radialGradient><radialGradient id="gb" cx=".92" cy=".5" r=".65"><stop offset="0" stop-color="#4285F4"/><stop offset="1" stop-color="#4285F4" stop-opacity="0"/></radialGradient></defs><g clip-path="url(#g)"><rect width="24" height="24" fill="#4285F4"/><rect width="24" height="24" fill="url(#gy)"/><rect width="24" height="24" fill="url(#gg)"/><rect width="24" height="24" fill="url(#gr)"/><rect width="24" height="24" fill="url(#gb)"/></g></svg>');
const CLAUDE_LOGO_SVG = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#D97757" stroke-width="1.9" stroke-linecap="round"><path d="M12 2.2V8.2M12 15.8V21.8M2.2 12H8.2M15.8 12H21.8M5.1 5.1L9.3 9.3M14.7 14.7L18.9 18.9M18.9 5.1L14.7 9.3M9.3 14.7L5.1 18.9M8.3 3.1L10.5 8.5M13.5 15.5L15.7 20.9M20.9 8.3L15.5 10.5M8.5 13.5L3.1 15.7M15.7 3.1L13.5 8.5M10.5 15.5L8.3 20.9M20.9 15.7L15.5 13.5M8.5 10.5L3.1 8.3"/></svg>');

const MS_VENDOR_LOGOS = {
  gemini: GEMINI_LOGO_SVG,
  claude: CLAUDE_LOGO_SVG,
};

function splitModelAndEffort(rawId, rawName = '') {
  const id = String(rawId || '').trim();
  const m = id.match(/^(.*?)-(low|medium|high|xhigh|max)$/i);
  const baseId = m ? m[1] : id;
  const suffixEffort = m ? m[2].toLowerCase() : '';
  // Strip trailing " (Low)" / " (Medium)" / " (High)" / " (XHigh)" / " - High" from display name!
  let cleanName = String(rawName || baseId)
    .replace(/\s*[\(\[（【]\s*(?:low|medium|high|xhigh|max|低|中|高|极高|最大)\s*[\)\]）】]\s*$/i, '')
    .replace(/\s+-\s+(?:low|medium|high|xhigh|max)\s*$/i, '')
    .trim();
  if (!cleanName) cleanName = baseId;
  const lowBase = baseId.toLowerCase();
  let vendor = 'other';
  let vendorIcon = '';
  let vendorText = '◎ 其他';
  if (lowBase.includes('gemini')) {
    vendor = 'gemini';
    if (lowBase.includes('orchestrator')) {
      vendorText = '◎ Orchestrator';
    } else {
      vendorIcon = 'gemini';
      vendorText = 'Google';
    }
  } else if (lowBase.includes('claude')) {
    vendor = 'claude';
    vendorIcon = 'claude';
    vendorText = 'Anthropic';
  } else if (lowBase.includes('gpt')) {
    vendor = 'other';
    vendorText = '◇ GPT';
  }
  return { id, baseId, suffixEffort, cleanName, vendor, vendorIcon, vendorText, vendorLabel: vendorText };
}

function buildModelFamilies(models, currentFullModel) {
  const map = new Map();
  const list = Array.isArray(models) ? models.filter((x) => x && x.id) : [];
  for (const item of list) {
    if (String(item.id || '').trim().toLowerCase() === 'gemini-pro-orchestrator-argon') continue;
    const sp = splitModelAndEffort(item.id, item.name);
    let fam = map.get(sp.baseId);
    if (!fam) {
      fam = {
        baseId: sp.baseId,
        cleanName: sp.cleanName,
        vendor: sp.vendor,
        vendorIcon: sp.vendorIcon,
        vendorText: sp.vendorText,
        vendorLabel: sp.vendorLabel,
        desc: MS_FAMILY_DESCRIPTIONS[sp.baseId.toLowerCase()] || String(item.group || '通用对话与推理模型'),
        variants: {},
        standaloneId: '',
      };
      map.set(sp.baseId, fam);
    }
    if (sp.suffixEffort) {
      fam.variants[sp.suffixEffort] = sp.id;
    } else {
      fam.standaloneId = sp.id;
    }
  }
  const curSp = splitModelAndEffort(currentFullModel, currentFullModel);
  // 仅当后端尚未返回任何可用模型清单（离线空表）时才用当前配置模型兜底；
  // 若已拿到当前账号真实可用模型列表，绝不把已下架或无权限的旧模型伪造成「自定义模型」卡片误导用户！
  if (list.length === 0 && curSp.baseId && !map.has(curSp.baseId)) {
    const extraFam = {
      baseId: curSp.baseId,
      cleanName: curSp.cleanName,
      vendor: curSp.vendor,
      vendorIcon: curSp.vendorIcon,
      vendorText: curSp.vendorText,
      vendorLabel: curSp.vendorLabel,
      desc: '当前配置模型',
      variants: curSp.suffixEffort ? { [curSp.suffixEffort]: curSp.id } : {},
      standaloneId: curSp.suffixEffort ? '' : curSp.id,
    };
    map.set(curSp.baseId, extraFam);
  }
  return [...map.values()];
}

function getStandaloneSupportedEfforts(fam) {
  const id = String(fam?.baseId || '').toLowerCase();
  if (id.includes('neon') || id.includes('hydrogen')) {
    return ['low', 'medium', 'high', 'xhigh'];
  }
  return ['low', 'medium', 'high'];
}

function getFamilySupportedEfforts(fam) {
  if (!fam) return ['low', 'medium', 'high', 'xhigh'];
  const varKeys = Object.keys(fam.variants || {});
  if (varKeys.length > 0) return varKeys;
  return getStandaloneSupportedEfforts(fam);
}

function resolveModelFamilyRoute(baseId, desiredEffort = 'medium') {
  const fam = msFamilies.find((f) => f.baseId === baseId) || msFamilies[0] || null;
  let finalModelId = baseId || '';
  let finalEffort = String(desiredEffort || 'medium').trim().toLowerCase();
  if (!finalEffort || finalEffort === 'none') finalEffort = 'medium';
  if (fam) {
    const varKeys = Object.keys(fam.variants || {});
    if (varKeys.length > 0) {
      if (!fam.variants[finalEffort]) {
        const order = (finalEffort === 'max' || finalEffort === 'xhigh')
          ? ['xhigh', 'high', 'medium', 'low', 'max']
          : (finalEffort === 'low' ? ['low', 'medium', 'high', 'xhigh', 'max'] : ['medium', 'high', 'low', 'xhigh', 'max']);
        finalEffort = order.find((k) => Boolean(fam.variants[k])) || varKeys[0];
      }
      finalModelId = fam.variants[finalEffort];
    } else {
      const allowed = getStandaloneSupportedEfforts(fam);
      if (!allowed.includes(finalEffort)) {
        finalEffort = allowed.includes('high') && finalEffort === 'xhigh' ? 'high' : 'medium';
      }
      finalModelId = fam.standaloneId || fam.baseId;
    }
  }
  return { fam, modelId: finalModelId, effort: finalEffort };
}

function syncResolvedModelInputs() {
  const resolved = resolveModelFamilyRoute(msSelectedBaseId, msSelectedEffort);
  msSelectedEffort = resolved.effort;
  const finalModelId = resolved.modelId;
  const finalEffort = resolved.effort;
  const hidModel = document.getElementById('dshModelSelect');
  const hidEffort = document.getElementById('dshEffortSelect');
  const prevEl = document.getElementById('msResolvedIdPreview');
  if (hidModel) hidModel.value = finalModelId;
  if (hidEffort) hidEffort.value = finalEffort;
  if (prevEl) {
    prevEl.textContent = finalModelId ? `${finalModelId} (effort=${finalEffort})` : '—';
  }
}

const __reducedMotionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

function pulseElementClass(el, cls = 'is-just-selected', dur = 600) {
  if (!el || (__reducedMotionQuery && __reducedMotionQuery.matches)) return;
  if (el.__msPulseTimer) clearTimeout(el.__msPulseTimer);
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
  el.__msPulseTimer = setTimeout(() => {
    el.classList.remove(cls);
    el.__msPulseTimer = null;
  }, dur);
}

function renderModelStudioUI({ reason = 'init' } = {}) {
  const grid = document.getElementById('msModelGrid');
  const track = document.getElementById('msEffortTrack');
  const hint = document.getElementById('msEffortSupportHint');
  const prevEl = document.getElementById('msResolvedIdPreview');
  const beforePreview = prevEl ? prevEl.textContent : '';
  if (!grid || !track) return;

  syncResolvedModelInputs();
  const curFam = msFamilies.find((f) => f.baseId === msSelectedBaseId) || null;

  // 自动隐藏当前账号根本没有可用模型的厂商筛选胶囊（例如仅开放 4h 的学生账号直接隐藏 Claude / 其他胶囊）
  const presentVendors = new Set(msFamilies.map((f) => f.vendor));
  document.querySelectorAll('#msVendorTabs [data-ms-vendor]').forEach((tabBtn) => {
    const v = tabBtn.dataset.msVendor || 'all';
    if (v === 'all') {
      tabBtn.hidden = false;
    } else {
      tabBtn.hidden = !presentVendors.has(v);
    }
  });
  if (msVendorFilter !== 'all' && !presentVendors.has(msVendorFilter)) {
    msVendorFilter = 'all';
    document.querySelectorAll('#msVendorTabs [data-ms-vendor]').forEach((b) => {
      b.classList.toggle('active', b.dataset.msVendor === 'all');
    });
  }

  // 1. 按厂商分组分行（第一排 Gemini、第二排 Claude、若有其他则第三排）；点选模型时原地复用 DOM 保留动效
  const vendorOrder = msVendorFilter === 'all' ? ['gemini', 'claude', 'other'] : [msVendorFilter];
  const groupedRows = [];
  for (const v of vendorOrder) {
    const items = msFamilies.filter((f) => f.vendor === v);
    if (items.length > 0) groupedRows.push({ vendor: v, items });
  }
  const orderedFams = groupedRows.flatMap((g) => g.items);
  const existingCards = Array.from(grid.querySelectorAll('button.ms-model-card'));
  const sameModelLayout =
    orderedFams.length > 0 &&
    grid.dataset.vendorFilter === msVendorFilter &&
    existingCards.length === orderedFams.length &&
    existingCards.every((el, idx) => el.dataset.baseId === orderedFams[idx].baseId);

  if (!orderedFams.length) {
    delete grid.dataset.vendorFilter;
    grid.innerHTML = window.__msCatalogLoaded
      ? '<div class="meta">该分类下暂无可选模型</div>'
      : '<div class="meta">⏳ 正在读取可用基座模型库…</div>';
  } else if (sameModelLayout) {
    existingCards.forEach((btn, idx) => {
      const fam = orderedFams[idx];
      const isSel = fam.baseId === msSelectedBaseId;
      const wasSel = btn.classList.contains('is-selected');
      btn.classList.toggle('is-selected', isSel);
      btn.setAttribute('aria-checked', String(isSel));
      if (isSel && (!wasSel || reason === 'select-model')) {
        pulseElementClass(btn, 'is-just-selected', 620);
      }
    });
  } else {
    grid.replaceChildren();
    grid.dataset.vendorFilter = msVendorFilter;
    for (const group of groupedRows) {
      const rowEl = document.createElement('div');
      rowEl.className = 'ms-vendor-row';
      rowEl.dataset.vendorRow = group.vendor;
      for (const fam of group.items) {
        const varCount = Object.keys(fam.variants).length;
        const isSel = fam.baseId === msSelectedBaseId;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.baseId = fam.baseId;
        btn.className = 'ms-model-card' + (isSel ? ' is-selected' : '');
        btn.setAttribute('role', 'radio');
        btn.setAttribute('aria-checked', String(isSel));

        const top = document.createElement('div');
        top.className = 'ms-card-top';
        const vTag = document.createElement('span');
        vTag.className = 'ms-vendor-tag ' + fam.vendor;
        const logoUrl = fam.vendorIcon ? MS_VENDOR_LOGOS[fam.vendorIcon] : '';
        if (logoUrl) {
          const logoImg = document.createElement('img');
          logoImg.className = 'ms-vendor-logo';
          logoImg.src = logoUrl;
          logoImg.alt = '';
          logoImg.setAttribute('aria-hidden', 'true');
          const labelSpan = document.createElement('span');
          labelSpan.textContent = fam.vendorText || fam.vendorLabel;
          vTag.append(logoImg, labelSpan);
        } else {
          vTag.textContent = fam.vendorText || fam.vendorLabel;
        }
        const rightWrap = document.createElement('span');
        rightWrap.className = 'ms-card-top-right';
        const tHint = document.createElement('span');
        tHint.className = 'ms-tier-hint';
        const tierCount = varCount > 0 ? varCount : getStandaloneSupportedEfforts(fam).length;
        tHint.textContent = `${tierCount} 档思考可选`;
        const chk = document.createElement('span');
        chk.className = 'ms-check-dot';
        chk.setAttribute('aria-hidden', 'true');
        chk.textContent = '✓';
        rightWrap.append(tHint, chk);
        top.append(vTag, rightWrap);

        const mName = document.createElement('div');
        mName.className = 'ms-model-name';
        mName.textContent = fam.cleanName;

        const mDesc = document.createElement('div');
        mDesc.className = 'ms-model-desc';
        mDesc.textContent = fam.desc;

        btn.append(top, mName, mDesc);
        btn.addEventListener('click', () => {
          const changedModel = msSelectedBaseId !== fam.baseId;
          msSelectedBaseId = fam.baseId;
          renderModelStudioUI({ reason: changedModel ? 'select-model' : 'reselect-model' });
        });
        rowEl.appendChild(btn);
      }
      grid.appendChild(rowEl);
    }
  }

  // 2. 原地复用或渲染独立思考程度档位卡
  const famVarKeys = curFam ? Object.keys(curFam.variants) : [];
  const isStandaloneOnly = Boolean(curFam && famVarKeys.length === 0);
  const standaloneEfforts = curFam ? getStandaloneSupportedEfforts(curFam) : ['low', 'medium', 'high', 'xhigh'];
  const activeSupportedKeys = !curFam
    ? ['low', 'medium', 'high', 'xhigh']
    : (isStandaloneOnly ? standaloneEfforts : famVarKeys);

  if (hint) {
    const nextHint = curFam
      ? `「${curFam.cleanName}」支持独立切换 ${activeSupportedKeys.map((k) => k.toUpperCase()).join(' / ')} 思考档位`
      : '';
    if (hint.textContent !== nextHint) {
      hint.textContent = nextHint;
      if (reason === 'select-model' && typeof window.animateSubPanel === 'function') {
        window.animateSubPanel(hint);
      }
    }
  }

  // Max 档仅在模型自身真实具备 -max 变体时展示；Orchestrator (Neon) 支持 4 档，Orchestrator (Carbon) 支持 3 档
  const effortsToRender = MS_EFFORT_DEFS.filter((def) => def.id !== 'max' || famVarKeys.includes('max'));
  track.style.setProperty('--ms-eff-cols', String(effortsToRender.length));

  let thumbEl = track.querySelector(':scope > .ms-lg-thumb');
  const existingPills = Array.from(track.querySelectorAll('button.ms-effort-pill'));
  const sameEffortLayout =
    Boolean(thumbEl) &&
    existingPills.length === effortsToRender.length &&
    existingPills.every((el, idx) => el.dataset.effortId === effortsToRender[idx].id);

  if (sameEffortLayout) {
    existingPills.forEach((pill, idx) => {
      const def = effortsToRender[idx];
      const supported = activeSupportedKeys.includes(def.id);
      const selected = msSelectedEffort === def.id && supported;
      pill.classList.toggle('is-selected', selected);
      pill.disabled = !supported;
      pill.setAttribute('aria-checked', String(selected));
      const sm = pill.querySelector('small');
      if (sm) sm.textContent = supported ? def.desc : '🔒 当前模型未开放';
    });
  } else {
    track.replaceChildren();
    thumbEl = document.createElement('div');
    thumbEl.className = 'ms-lg-thumb';
    thumbEl.setAttribute('aria-hidden', 'true');
    track.appendChild(thumbEl);

    for (const def of effortsToRender) {
      const supported = activeSupportedKeys.includes(def.id);
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.dataset.effortId = def.id;
      const selected = msSelectedEffort === def.id && supported;
      pill.className = 'ms-effort-pill' + (selected ? ' is-selected' : '');
      pill.disabled = !supported;
      pill.setAttribute('role', 'radio');
      pill.setAttribute('aria-checked', String(selected));

      const st = document.createElement('strong');
      st.textContent = `${def.icon} ${def.title}`;
      const sm = document.createElement('small');
      sm.textContent = supported ? def.desc : '🔒 当前模型未开放';
      pill.append(st, sm);
      pill.addEventListener('click', () => {
        if (track.__suppressNextClick) {
          track.__suppressNextClick = false;
          return;
        }
        if (pill.disabled) return;
        msSelectedEffort = def.id;
        renderModelStudioUI({ reason: 'select-effort' });
      });
      track.appendChild(pill);
    }
  }

  // 驱动 Apple 液态玻璃水滴滑块二阶弹簧定位与拉伸形变
  syncLiquidEffortThumb({ immediate: reason === 'init' && !track.__lgThumbReady });

  if ((reason === 'select-model' || reason === 'select-effort') && prevEl && prevEl.textContent !== beforePreview) {
    if (typeof window.animateSubPanel === 'function') window.animateSubPanel(prevEl);
  }
}

// ── Apple iOS 26 液态玻璃水滴滑块物理引擎（2D 二阶胡克弹簧 + 速度耦合水滴拉长 + 无级拖拽吸附）──
const __lgSlider = {
  ready: false,
  raf: 0,
  lastT: 0,
  dragging: false,
  x: 0, y: 0, w: 0, h: 0,
  vx: 0, vy: 0, vw: 0, vh: 0,
  tx: 0, ty: 0, tw: 0, th: 0,
};

function stepLiquidEffortThumb(now) {
  const track = document.getElementById('msEffortTrack');
  const thumb = track && track.querySelector(':scope > .ms-lg-thumb');
  if (!track || !thumb || track.offsetParent === null) {
    __lgSlider.raf = 0;
    return;
  }

  const rawDt = (now - __lgSlider.lastT) / 1000;
  __lgSlider.lastT = now;
  const dt = Math.min(0.032, Math.max(0.001, rawDt || 0.016));
  const subDt = dt * 0.5;
  // 拖拽紧跟指针时采用高刚度跟手参数；松手/点选跳档时采用 iOS 经典柔韧过冲弹簧参数
  const k = __lgSlider.dragging ? 780 : 395;
  const c = __lgSlider.dragging ? 42 : 22.8;

  for (let s = 0; s < 2; s += 1) {
    __lgSlider.vx += (-k * (__lgSlider.x - __lgSlider.tx) - c * __lgSlider.vx) * subDt;
    __lgSlider.x += __lgSlider.vx * subDt;
    __lgSlider.vy += (-k * (__lgSlider.y - __lgSlider.ty) - c * __lgSlider.vy) * subDt;
    __lgSlider.y += __lgSlider.vy * subDt;
    __lgSlider.vw += (-k * (__lgSlider.w - __lgSlider.tw) - c * __lgSlider.vw) * subDt;
    __lgSlider.w += __lgSlider.vw * subDt;
    __lgSlider.vh += (-k * (__lgSlider.h - __lgSlider.th) - c * __lgSlider.vh) * subDt;
    __lgSlider.h += __lgSlider.vh * subDt;
  }

  // 速度耦合液态水滴拉伸形变（飞驰途中横向拉丝、纵向微收，拖拽按住时凸透镜浮起膨胀 4.5%）
  const speedX = Math.abs(__lgSlider.vx);
  const speedY = Math.abs(__lgSlider.vy);
  const dragBoost = __lgSlider.dragging ? 1.045 : 1.0;
  const sx = (1 + Math.min(0.115, speedX * 0.000105) - Math.min(0.045, speedY * 0.000075)) * dragBoost;
  const sy = (1 - Math.min(0.068, speedX * 0.000065) + Math.min(0.085, speedY * 0.000090)) * dragBoost;

  thumb.style.width = `${Math.max(20, __lgSlider.w).toFixed(2)}px`;
  thumb.style.height = `${Math.max(20, __lgSlider.h).toFixed(2)}px`;
  thumb.style.transform = `translate3d(${__lgSlider.x.toFixed(2)}px, ${__lgSlider.y.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;

  const settled =
    !__lgSlider.dragging &&
    Math.abs(__lgSlider.x - __lgSlider.tx) < 0.08 &&
    Math.abs(__lgSlider.y - __lgSlider.ty) < 0.08 &&
    Math.abs(__lgSlider.w - __lgSlider.tw) < 0.08 &&
    Math.abs(__lgSlider.h - __lgSlider.th) < 0.08 &&
    speedX < 0.8 &&
    speedY < 0.8;

  if (settled) {
    __lgSlider.x = __lgSlider.tx;
    __lgSlider.y = __lgSlider.ty;
    __lgSlider.w = __lgSlider.tw;
    __lgSlider.h = __lgSlider.th;
    __lgSlider.vx = 0; __lgSlider.vy = 0; __lgSlider.vw = 0; __lgSlider.vh = 0;
    thumb.style.width = `${__lgSlider.w.toFixed(2)}px`;
    thumb.style.height = `${__lgSlider.h.toFixed(2)}px`;
    thumb.style.transform = `translate3d(${__lgSlider.x.toFixed(2)}px, ${__lgSlider.y.toFixed(2)}px, 0) scale(1, 1)`;
    __lgSlider.raf = 0;
  } else {
    __lgSlider.raf = requestAnimationFrame(stepLiquidEffortThumb);
  }
}

function wakeLiquidEffortThumb() {
  if (!__lgSlider.raf) {
    __lgSlider.lastT = performance.now();
    __lgSlider.raf = requestAnimationFrame(stepLiquidEffortThumb);
  }
}

function syncLiquidEffortThumb({ immediate = false } = {}) {
  const track = document.getElementById('msEffortTrack');
  const thumb = track && track.querySelector(':scope > .ms-lg-thumb');
  const activePill = track && track.querySelector('button.ms-effort-pill.is-selected');
  if (!track || !thumb || !activePill) return;
  // 页面处于其他导航视图（hidden）时直接退出，由 ResizeObserver 与 setConsolePage('overview') 在重新可见时单次校准，严禁挂载递归 rAF
  if (track.offsetParent === null || activePill.offsetWidth === 0) return;

  const nx = activePill.offsetLeft;
  const ny = activePill.offsetTop;
  const nw = activePill.offsetWidth;
  const nh = activePill.offsetHeight;
  __lgSlider.tx = nx;
  __lgSlider.ty = ny;
  __lgSlider.tw = nw;
  __lgSlider.th = nh;

  const reduced = Boolean(__reducedMotionQuery && __reducedMotionQuery.matches);
  if (immediate || !track.__lgThumbReady || reduced) {
    track.__lgThumbReady = true;
    __lgSlider.x = nx; __lgSlider.y = ny; __lgSlider.w = nw; __lgSlider.h = nh;
    __lgSlider.vx = 0; __lgSlider.vy = 0; __lgSlider.vw = 0; __lgSlider.vh = 0;
    thumb.style.width = `${nw}px`;
    thumb.style.height = `${nh}px`;
    thumb.style.transform = `translate3d(${nx}px, ${ny}px, 0) scale(1, 1)`;
    return;
  }
  wakeLiquidEffortThumb();
}

(function bindLiquidEffortSliderInteractions() {
  const track = document.getElementById('msEffortTrack');
  if (!track) return;

  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      if (!__lgSlider.dragging) syncLiquidEffortThumb({ immediate: true });
    }).observe(track);
  }

  track.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    const enabledPills = Array.from(track.querySelectorAll('button.ms-effort-pill:not(:disabled)'));
    if (!enabledPills.length) return;
    const clickedPill = ev.target.closest('button.ms-effort-pill');
    if (clickedPill && clickedPill.disabled) return;

    const startClientX = ev.clientX;
    const startClientY = ev.clientY;
    let moved = false;

    const updateDragAt = (clientX, clientY) => {
      const tr = track.getBoundingClientRect();
      const scaleX = track.offsetWidth > 0 ? tr.width / track.offsetWidth : 1;
      const scaleY = track.offsetHeight > 0 ? tr.height / track.offsetHeight : 1;
      const relX = (clientX - tr.left) / (scaleX || 1);
      const relY = (clientY - tr.top) / (scaleY || 1);

      // 1. 先按指针 Y 坐标锁定最近的可用行（兼容窄屏 <= 680px 侧边栏 2x2 双行网格，防止滑入右侧禁用格时跨行跳回上一行）
      let bestRowTop = enabledPills[0].offsetTop;
      let minRowDistY = Infinity;
      for (const p of enabledPills) {
        const cy = p.offsetTop + p.offsetHeight * 0.5;
        const dy = Math.abs(relY - cy);
        if (dy < minRowDistY) {
          minRowDistY = dy;
          bestRowTop = p.offsetTop;
        }
      }
      const rowPills = enabledPills.filter((p) => Math.abs(p.offsetTop - bestRowTop) <= 10);
      const candidates = rowPills.length > 0 ? rowPills : enabledPills;

      // 2. 在当前行可用档位内匹配水平最近项，并按当前行的可用区间施加 0.2x 橡皮筋越界阻尼
      let nearest = candidates[0];
      let minDistX = Infinity;
      let rowMinLeft = Infinity;
      let rowMaxRight = -Infinity;
      for (const p of candidates) {
        const cx = p.offsetLeft + p.offsetWidth * 0.5;
        const dx = Math.abs(relX - cx);
        if (dx < minDistX) {
          minDistX = dx;
          nearest = p;
        }
        if (p.offsetLeft < rowMinLeft) rowMinLeft = p.offsetLeft;
        if (p.offsetLeft + p.offsetWidth > rowMaxRight) rowMaxRight = p.offsetLeft + p.offsetWidth;
      }

      const targetW = nearest.offsetWidth;
      const targetH = nearest.offsetHeight;
      const rawLeft = relX - targetW * 0.5;
      const maxAllowedLeft = Math.max(rowMinLeft, rowMaxRight - targetW);
      let clampedLeft = rawLeft;
      if (rawLeft < rowMinLeft) {
        clampedLeft = rowMinLeft - (rowMinLeft - rawLeft) * 0.2;
      } else if (rawLeft > maxAllowedLeft) {
        clampedLeft = maxAllowedLeft + (rawLeft - maxAllowedLeft) * 0.2;
      }
      const nearestCenterY = nearest.offsetTop + targetH * 0.5;
      const dampedTop = nearest.offsetTop + Math.max(-5, Math.min(5, (relY - nearestCenterY) * 0.14));

      __lgSlider.tx = clampedLeft;
      __lgSlider.ty = dampedTop;
      __lgSlider.tw = targetW;
      __lgSlider.th = targetH;
      wakeLiquidEffortThumb();

      const nextId = nearest.dataset.effortId;
      if (nextId && nextId !== msSelectedEffort) {
        msSelectedEffort = nextId;
        track.querySelectorAll('button.ms-effort-pill').forEach((b) => {
          const isSel = b === nearest;
          b.classList.toggle('is-selected', isSel);
          b.setAttribute('aria-checked', String(isSel));
        });
        syncResolvedModelInputs();
      }
    };

    const onMove = (mv) => {
      if (!moved && Math.hypot(mv.clientX - startClientX, mv.clientY - startClientY) > 4) {
        moved = true;
        __lgSlider.dragging = true;
        track.classList.add('is-dragging');
      }
      if (moved) {
        updateDragAt(mv.clientX, mv.clientY);
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      if (moved) {
        track.__suppressNextClick = true;
        setTimeout(() => { track.__suppressNextClick = false; }, 0);
        __lgSlider.dragging = false;
        track.classList.remove('is-dragging');
        syncLiquidEffortThumb({ immediate: false });
        const prevEl = document.getElementById('msResolvedIdPreview');
        if (prevEl && typeof window.animateSubPanel === 'function') window.animateSubPanel(prevEl);
      }
    };

    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
  });
})();

// 首帧立即预渲染液态玻璃思考强度滑块轨道，避免等待 CLI 模型列表期间空白
renderModelStudioUI({ reason: 'init' });

// Bind vendor filter tabs once
document.querySelectorAll('#msVendorTabs [data-ms-vendor]').forEach((tabBtn) => {
  tabBtn.addEventListener('click', () => {
    msVendorFilter = tabBtn.dataset.msVendor || 'all';
    document.querySelectorAll('#msVendorTabs [data-ms-vendor]').forEach((b) => {
      b.classList.toggle('active', b === tabBtn);
    });
    renderModelStudioUI();
    if (typeof window.staggerRevealCards === 'function') {
      window.staggerRevealCards(
        document.querySelectorAll('#msModelGrid .ms-model-card, #msEffortTrack'),
        { baseDelay: 0, stepMs: 36, maxDelay: 380 }
      );
    }
  });
});

let msGlobalModelState = { model: '', effort: 'medium', provider: 'antigravity' };
let msSessionModelOverrides = {};
let msSessionTargets = [];
let msSelectedScopeKey = '';

const MS_EFFORT_SHORT_LABELS = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
  none: '默认',
};

function getModelDisplayParts(fullModelId, rawEffort = '') {
  const rawModel = String(fullModelId || '').trim();
  const sp = splitModelAndEffort(rawModel, rawModel);
  const matchedFam = msFamilies.find((f) => f.baseId === sp.baseId);
  const cleanName = matchedFam?.cleanName || sp.cleanName || rawModel || '未指定';
  let effort = sp.suffixEffort || String(rawEffort || msGlobalModelState.effort || 'medium').trim().toLowerCase();
  if (!effort || effort === 'none') effort = 'medium';
  const effortDef = MS_EFFORT_DEFS.find((d) => d.id === effort);
  const effortTitle = effortDef ? effortDef.title : effort;
  const effortShort = MS_EFFORT_SHORT_LABELS[effort] || effort;
  return {
    rawModel,
    baseId: sp.baseId,
    cleanName,
    effort,
    effortTitle,
    effortShort,
    summary: `${cleanName} · ${effortShort}`,
  };
}

function findSessionModelOverrideClient(key) {
  const k = String(key || '').trim();
  if (!k || !msSessionModelOverrides || typeof msSessionModelOverrides !== 'object') return null;
  const cands = [k];
  const m = /^(qq|wechat):(group|private):(\d+)$/i.exec(k);
  if (m) {
    const canon = `${m[1].toLowerCase()}:${m[2].toLowerCase()}:${m[3]}`;
    if (!cands.includes(canon)) cands.push(canon);
    if (m[1].toLowerCase() === 'qq') {
      const bare = `${m[2].toLowerCase()}:${m[3]}`;
      if (!cands.includes(bare)) cands.push(bare);
    }
  } else if (/^(group|private):(\d+)$/i.test(k)) {
    const qqCanon = `qq:${k.toLowerCase()}`;
    if (!cands.includes(qqCanon)) cands.push(qqCanon);
  }
  for (const c of cands) {
    const ov = msSessionModelOverrides[c];
    if (ov && typeof ov === 'object' && typeof ov.model === 'string' && ov.model.trim()) {
      return { model: ov.model.trim(), effort: String(ov.effort || '').trim().toLowerCase() };
    }
  }
  return null;
}

function getEffectiveModelForKey(key, explicitOverride = null) {
  const ov = (explicitOverride && typeof explicitOverride === 'object' && explicitOverride.model)
    ? explicitOverride
    : findSessionModelOverrideClient(key);
  const effectiveModel = ov?.model || msGlobalModelState.model || '';
  const effectiveEffort = ov?.effort || msGlobalModelState.effort || 'medium';
  const parts = getModelDisplayParts(effectiveModel, effectiveEffort);
  return {
    isCustom: Boolean(ov),
    model: effectiveModel,
    effort: parts.effort,
    ...parts,
  };
}

function resolveChatTargetMetaInfo(targetOrKey) {
  const target = (targetOrKey && typeof targetOrKey === 'object')
    ? targetOrKey
    : (msSessionTargets.find((t) => t.key === targetOrKey) || null);
  const key = String(target?.key || targetOrKey || '').trim();
  const parsed = /^(qq|wechat):(group|private):(\d+)$/i.exec(key);
  const platform = target?.platform || (parsed ? parsed[1].toLowerCase() : 'qq');
  const kind = target?.kind || (parsed ? parsed[2].toLowerCase() : (/group/i.test(key) ? 'group' : 'private'));
  const rawId = target?.rawId || (parsed ? parsed[3] : key.replace(/^(?:qq|wechat):(?:group|private):/i, ''));
  let displayName = String(target?.displayName || '').trim();
  if (!displayName && typeof getLiveSessionDisplayName === 'function') {
    displayName = String(getLiveSessionDisplayName(key) || '').trim();
  }
  if (!displayName && kind === 'group' && typeof obLoadedGroupsMeta !== 'undefined' && obLoadedGroupsMeta instanceof Map) {
    const gm = obLoadedGroupsMeta.get(`${platform}:${rawId}`) || obLoadedGroupsMeta.get(rawId);
    if (gm?.group_name) displayName = String(gm.group_name).trim();
  }
  if (!displayName && kind === 'private' && typeof obLoadedFriendsMeta !== 'undefined' && obLoadedFriendsMeta instanceof Map) {
    const fm = obLoadedFriendsMeta.get(`${platform}:${rawId}`) || obLoadedFriendsMeta.get(rawId);
    if (fm) displayName = String(fm.remark || fm.nickname || '').trim();
  }
  return {
    key,
    platform,
    kind,
    rawId,
    owner: Boolean(target?.owner),
    displayName: displayName || (kind === 'group' ? `群 ${rawId}` : `好友 ${rawId}`),
    hasName: Boolean(displayName),
  };
}

function renderModelScopeSidebar() {
  const listEl = document.getElementById('msScopeTargetList');
  const countEl = document.getElementById('msScopeCount');
  if (!listEl) return;

  const mergedMap = new Map();
  for (const t of msSessionTargets) {
    if (t && t.key) mergedMap.set(t.key, t);
  }
  for (const ok of Object.keys(msSessionModelOverrides || {})) {
    if (!mergedMap.has(ok) && /^(?:(?:qq|wechat):)?(?:group|private):\d+$/i.test(ok)) {
      mergedMap.set(ok, { key: ok });
    }
  }
  const targets = [...mergedMap.values()];
  if (countEl) countEl.textContent = `${targets.length} 个聊天`;

  const globalParts = getModelDisplayParts(msGlobalModelState.model, msGlobalModelState.effort);
  const itemsHtml = [];
  itemsHtml.push(
    `<button type="button" class="ms-scope-item${!msSelectedScopeKey ? ' is-active' : ''}" data-ms-scope-key="" role="option" aria-selected="${!msSelectedScopeKey ? 'true' : 'false'}">`
    + `<div class="ms-scope-item-top"><span class="ms-scope-name">🌐 全局默认</span><span class="ms-scope-badge is-global">默认基线</span></div>`
    + `<div class="ms-scope-sub"><span>所有未单独指定的群聊与私聊</span><span class="ms-scope-model">${esc(globalParts.summary)}</span></div>`
    + `</button>`
  );

  if (!targets.length) {
    itemsHtml.push(`<div class="meta ms-scope-empty">暂无白名单群聊或私聊，接入机器人并保存白名单后会显示在这里。</div>`);
  } else {
    for (const t of targets) {
      const info = resolveChatTargetMetaInfo(t);
      const eff = getEffectiveModelForKey(info.key, t.override);
      const isActive = msSelectedScopeKey === info.key;
      const typeLabel = info.kind === 'group' ? '群聊' : (info.owner ? '主人私聊' : '私聊');
      const idLabel = info.kind === 'group' ? `群号 ${info.rawId}` : `QQ ${info.rawId}`;
      const platPrefix = info.platform === 'wechat' ? '微信 · ' : '';
      itemsHtml.push(
        `<button type="button" class="ms-scope-item${isActive ? ' is-active' : ''}" data-ms-scope-key="${esc(info.key)}" role="option" aria-selected="${isActive ? 'true' : 'false'}">`
        + `<div class="ms-scope-item-top"><span class="ms-scope-name" title="${esc(info.displayName)}">${esc(info.displayName)}</span>`
        + `<span class="ms-scope-badge${eff.isCustom ? ' is-custom' : ''}">${eff.isCustom ? '独立模型' : '跟随全局'}</span></div>`
        + `<div class="ms-scope-sub"><span>${esc(platPrefix + typeLabel)} · ${esc(idLabel)}</span><span class="ms-scope-model">${esc(eff.summary)}</span></div>`
        + `</button>`
      );
    }
  }

  listEl.innerHTML = itemsHtml.join('');
  listEl.querySelectorAll('[data-ms-scope-key]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextKey = String(btn.dataset.msScopeKey || '');
      selectModelStudioScope(nextKey, { animate: true });
    });
  });
}

function selectModelStudioScope(scopeKey, { animate = true } = {}) {
  const key = String(scopeKey || '').trim();
  msSelectedScopeKey = key;

  const scopeBadge = document.getElementById('msScopeActiveBadge');
  const resetBtn = document.getElementById('msScopeResetGlobal');
  const saveBtn = document.getElementById('dshEffortSave');
  const modelTextEl = document.getElementById('dshModelText');
  const effChipEl = document.getElementById('msActiveEffortChip');

  let activeModel = msGlobalModelState.model || '';
  let activeEffort = msGlobalModelState.effort || 'medium';

  if (key) {
    const info = resolveChatTargetMetaInfo(key);
    const eff = getEffectiveModelForKey(key);
    activeModel = eff.model || activeModel;
    activeEffort = eff.effort || activeEffort;
    if (scopeBadge) {
      const idText = info.kind === 'group' ? `群 ${info.rawId}` : `QQ ${info.rawId}`;
      scopeBadge.textContent = `${info.hasName ? `${info.displayName} (${idText})` : idText} · ${eff.isCustom ? '独立' : '跟随全局'}`;
      scopeBadge.className = `ms-chip${eff.isCustom ? ' accent' : ''}`;
      scopeBadge.hidden = false;
    }
    if (resetBtn) resetBtn.hidden = !eff.isCustom;
    if (saveBtn) saveBtn.textContent = '应用到此聊天';
  } else {
    if (scopeBadge) {
      scopeBadge.textContent = '🌐 全局默认';
      scopeBadge.className = 'ms-chip';
      scopeBadge.hidden = false;
    }
    if (resetBtn) resetBtn.hidden = true;
    if (saveBtn) saveBtn.textContent = '应用全局模型与思考程度';
  }

  const parts = getModelDisplayParts(activeModel, activeEffort);
  if (modelTextEl) modelTextEl.textContent = parts.cleanName || activeModel || '-';
  if (effChipEl) effChipEl.textContent = `思考：${parts.effortTitle}`;

  const sp = splitModelAndEffort(activeModel, activeModel);
  const hasMatchedBase = Boolean(sp.baseId && msFamilies.some((f) => f.baseId === sp.baseId));
  if (hasMatchedBase) msSelectedBaseId = sp.baseId;
  else if (!msSelectedBaseId && msFamilies[0]?.baseId) msSelectedBaseId = msFamilies[0].baseId;
  msSelectedEffort = parts.effort || 'medium';

  document.querySelectorAll('#msScopeTargetList [data-ms-scope-key]').forEach((el) => {
    const active = String(el.dataset.msScopeKey || '') === msSelectedScopeKey;
    el.classList.toggle('is-active', active);
    el.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  renderModelStudioUI({ reason: animate ? 'select-model' : 'init' });
}

function syncAllModelViews({ refreshWake = true } = {}) {
  renderModelScopeSidebar();
  selectModelStudioScope(msSelectedScopeKey, { animate: false });
  if (refreshWake && typeof renderV2WakeMonitor === 'function') {
    void renderV2WakeMonitor();
  }
}

async function saveSessionModelOverride(key, { model = '', effort = '', inherit = false } = {}) {
  const payload = inherit
    ? { key, inherit: true }
    : { key, model, reasoningEffort: effort };
  const r = await api('/api/engine/session-model', 'POST', payload);
  if (!r || !r.ok) {
    throw new Error(r?.error || '保存单聊模型失败');
  }
  if (r.sessionModelOverrides && typeof r.sessionModelOverrides === 'object') {
    msSessionModelOverrides = r.sessionModelOverrides;
  } else {
    if (inherit) delete msSessionModelOverrides[key];
    else msSessionModelOverrides[key] = { model: r.model || model, effort: r.reasoningEffort || effort };
  }
  const target = msSessionTargets.find((t) => t.key === (r.key || key));
  if (target) {
    target.override = inherit ? null : { model: r.model || model, effort: r.reasoningEffort || effort };
    target.effectiveModel = r.model || msGlobalModelState.model;
    target.effectiveEffort = r.reasoningEffort || msGlobalModelState.effort;
  }
  syncAllModelViews({ refreshWake: true });
  return r;
}

document.getElementById('msScopeResetGlobal')?.addEventListener('click', async function () {
  if (!msSelectedScopeKey) return;
  const msg = document.getElementById('dshEffortMsg');
  this.disabled = true;
  if (msg) {
    msg.textContent = '正在恢复跟随全局…';
    msg.className = 'meta';
  }
  try {
    const info = resolveChatTargetMetaInfo(msSelectedScopeKey);
    await saveSessionModelOverride(msSelectedScopeKey, { inherit: true });
    if (msg) {
      msg.textContent = `✅ 「${info.displayName}」已恢复跟随全局默认模型`;
      msg.className = 'meta ok';
    }
    if (typeof showConsoleToast === 'function') {
      showConsoleToast(`已将 ${info.displayName} 恢复跟随全局默认`);
    }
    pulseElementClass(document.getElementById('dshModelText'), 'is-ms-chip-pulse', 600);
    pulseElementClass(document.getElementById('msActiveEffortChip'), 'is-ms-chip-pulse', 600);
  } catch (err) {
    if (msg) {
      msg.textContent = '❌ ' + (err?.message || err);
      msg.className = 'meta err';
    }
  } finally {
    this.disabled = false;
  }
});

function populateDshModelSelect(models, currentModel, { stagger = false } = {}) {
  window.__msCatalogLoaded = true;
  msFamilies = buildModelFamilies(models, currentModel);
  const sp = splitModelAndEffort(currentModel, currentModel);
  const hasMatchedBase = Boolean(sp.baseId && msFamilies.some((f) => f.baseId === sp.baseId));
  msSelectedBaseId = hasMatchedBase ? sp.baseId : (msFamilies[0]?.baseId || '');
  if (sp.suffixEffort) {
    msSelectedEffort = sp.suffixEffort;
  }
  renderModelScopeSidebar();
  selectModelStudioScope(msSelectedScopeKey, { animate: false });
  if ((stagger || !window.__msInitialStaggered) && currentConsolePage === 'overview' && typeof window.staggerRevealCards === 'function') {
    window.__msInitialStaggered = true;
    window.staggerRevealCards(
      document.querySelectorAll('#msModelGrid .ms-model-card, #msEffortTrack'),
      { baseDelay: 20, stepMs: 36, maxDelay: 400 }
    );
  }
}

async function refreshDshModel(force = false, opts = {}) {
  const msgEl = document.getElementById('dshEffortMsg');
  try {
    const r = await api('/api/engine/model' + (force ? '?refresh=1' : ''));
    if (r.backend) currentBackend = String(r.backend);
    const isAgy = currentBackend === 'agy-cli';
    applyBackendBranding({ backend: currentBackend });

    const spActive = splitModelAndEffort(r.model || '', r.model || '');
    const activeEffort = spActive.suffixEffort || String(r.reasoningEffort || 'medium');

    document.getElementById('dshProviderText').textContent = r.provider || (isAgy ? 'antigravity' : '-');

    const models = Array.isArray(r.models) ? r.models : [];
    msAdvertisedEfforts = Array.isArray(r.options) && r.options.length ? r.options : ['low', 'medium', 'high', 'xhigh'];
    const normalizedEff = (!activeEffort || activeEffort === 'none') ? 'medium' : activeEffort;
    msGlobalModelState = {
      model: String(r.model || ''),
      effort: normalizedEff,
      provider: r.provider || (isAgy ? 'antigravity' : '-'),
    };
    msSessionModelOverrides = (r.sessionModelOverrides && typeof r.sessionModelOverrides === 'object')
      ? r.sessionModelOverrides
      : {};
    msSessionTargets = Array.isArray(r.sessionTargets) ? r.sessionTargets : [];
    if (
      msSelectedScopeKey
      && !msSessionTargets.some((t) => t.key === msSelectedScopeKey)
      && !findSessionModelOverrideClient(msSelectedScopeKey)
    ) {
      msSelectedScopeKey = '';
    }

    msSelectedEffort = normalizedEff;
    populateDshModelSelect(models, r.model);
    updateLiveModelChip(r.model || '', normalizedEff);

    const parts = [];
    parts.push(`已聚合为 ${msFamilies.length} 款独立基座大模型（底层共 ${models.length} 个档位路由）`);
    parts.push('全局默认修改对未单独指定模型的会话生效；右侧选择具体群聊/私聊可独立设置');
    document.getElementById('dshEffortNote').textContent = parts.join('；') + '。';
    document.getElementById('dshEffortSideEffect').textContent = '';

    if (!opts.keepMsg && msgEl) {
      msgEl.textContent = force ? `✅ 已刷新模型库（${msFamilies.length} 款基座模型）` : '';
      msgEl.className = force ? 'meta ok' : 'meta';
    }
    if (isAgy && currentConsolePage === 'live' && !document.hidden && typeof ensureLiveStream === 'function') ensureLiveStream();
    return r;
  } catch (error) {
    if (msgEl) {
      msgEl.textContent = '读取失败：' + (error?.message ?? error);
      msgEl.className = 'meta err';
    }
    return null;
  }
}

