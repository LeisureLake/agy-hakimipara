function modelNode(id) {
  return document.getElementById(id);
}
// ── 模型与思考强度配置 ──────────────────────────────────────────────────────
let currentBackend = 'agy-cli';
let currentLiveModel = '';
let currentLiveEffort = '';
let currentActiveTurns = 0;
let lastKnownStatus = null;
let msActiveProvider = '';
const MS_EFFORT_DEFS = [
  { id: 'low', paths: ['M13 2 4 14h7l-1 8 9-12h-7l1-8z'], title: '低', badge: '', desc: '秒回，适合日常闲聊' },
  {
    id: 'medium',
    paths: ['M4.5 17.5a8.5 8.5 0 1 1 15 0', 'M12 16.5V9.5', 'M10.5 16.5a1.5 1.5 0 1 0 3 0'],
    title: '中',
    badge: '',
    desc: '均衡，推荐默认',
  },
  {
    id: 'high',
    paths: ['M9 18h6', 'M10 21h4', 'M12 3a6 6 0 0 0-3.8 10.6c.7.6 1.3 1.4 1.5 2.4h4.6c.2-1 .8-1.8 1.5-2.4A6 6 0 0 0 12 3Z'],
    title: '高',
    badge: '慢速',
    desc: '深度思考，群聊较慢',
  },
  {
    id: 'xhigh',
    paths: ['m12 2.5 2.1 5.4 5.4 2.1-5.4 2.1-2.1 5.4-2.1-5.4-5.4-2.1 5.4-2.1 2.1-5.4Z', 'M19 16v4', 'M17 18h4'],
    title: '极高',
    badge: '慢速',
    desc: '最深推演，群聊很慢',
  },
  {
    id: 'max',
    paths: ['M3 18h18', 'M4.5 15 7 7l5 4 5-4 2.5 8H4.5Z'],
    title: '最大',
    badge: '',
    desc: '极限思考预算',
  },
];
function buildEffortSfGlyph(paths) {
  const ns = 'http://www.w3.org/2000/svg';
  const mk = (tag) => (typeof document.createElementNS === 'function' ? document.createElementNS(ns, tag) : document.createElement(tag));
  const svg = mk('svg');
  if (svg.classList && svg.classList.add) svg.classList.add('lg-sf-ico');
  if (svg.setAttribute) {
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.75');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
  }
  for (const d of paths || []) {
    const p = mk('path');
    if (p.setAttribute) p.setAttribute('d', d);
    if (svg.appendChild) svg.appendChild(p);
  }
  return svg;
}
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
const GEMINI_LOGO_SVG =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><clipPath id="g"><path d="M12 1C12.35 6.8 17.2 11.65 23 12C17.2 12.35 12.35 17.2 12 23C11.65 17.2 6.8 12.35 1 12C6.8 11.65 11.65 6.8 12 1Z"/></clipPath><radialGradient id="gr" cx=".5" cy=".08" r=".65"><stop offset="0" stop-color="#EA4335"/><stop offset="1" stop-color="#EA4335" stop-opacity="0"/></radialGradient><radialGradient id="gy" cx=".08" cy=".5" r=".65"><stop offset="0" stop-color="#FBBC04"/><stop offset="1" stop-color="#FBBC04" stop-opacity="0"/></radialGradient><radialGradient id="gg" cx=".5" cy=".92" r=".65"><stop offset="0" stop-color="#34A853"/><stop offset="1" stop-color="#34A853" stop-opacity="0"/></radialGradient><radialGradient id="gb" cx=".92" cy=".5" r=".65"><stop offset="0" stop-color="#4285F4"/><stop offset="1" stop-color="#4285F4" stop-opacity="0"/></radialGradient></defs><g clip-path="url(#g)"><rect width="24" height="24" fill="#4285F4"/><rect width="24" height="24" fill="url(#gy)"/><rect width="24" height="24" fill="url(#gg)"/><rect width="24" height="24" fill="url(#gr)"/><rect width="24" height="24" fill="url(#gb)"/></g></svg>',
  );
const CLAUDE_LOGO_SVG =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#D97757" stroke-width="1.9" stroke-linecap="round"><path d="M12 2.2V8.2M12 15.8V21.8M2.2 12H8.2M15.8 12H21.8M5.1 5.1L9.3 9.3M14.7 14.7L18.9 18.9M18.9 5.1L14.7 9.3M9.3 14.7L5.1 18.9M8.3 3.1L10.5 8.5M13.5 15.5L15.7 20.9M20.9 8.3L15.5 10.5M8.5 13.5L3.1 15.7M15.7 3.1L13.5 8.5M10.5 15.5L8.3 20.9M20.9 15.7L15.5 13.5M8.5 10.5L3.1 8.3"/></svg>',
  );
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
function getModelFamilyShortType(sp, groupLabel = '') {
  const low = `${sp?.baseId || ''} ${sp?.cleanName || ''}`.toLowerCase();
  if (sp?.vendor === 'gemini' || low.includes('gemini') || low.includes('orchestrator')) return 'Gemini';
  if (sp?.vendor === 'claude' || low.includes('claude')) return 'Claude';
  if (low.includes('gpt') || /\bo[134](?:-|\b)/.test(low)) return 'GPT';
  if (low.includes('deepseek')) return 'DeepSeek';
  if (low.includes('qwen')) return 'Qwen';
  if (low.includes('glm')) return 'GLM';
  const g = String(groupLabel || '').trim();
  return g && g !== '通用对话与推理模型' ? g : 'API';
}
function buildModelFamilies(models, currentFullModel) {
  const map = new Map();
  const externalActive = isExternalEngineActive();
  const list = Array.isArray(models) ? models.filter((x) => x && x.id) : [];
  for (const item of list) {
    const rawLow = String(item.id || '')
      .trim()
      .toLowerCase();
    if (!externalActive && (rawLow === 'gemini-pro-orchestrator-argon' || /^gpt(?:-|_|$)/.test(rawLow) || rawLow.includes('gpt-oss'))) continue;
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
        familyType: getModelFamilyShortType(sp, item.group),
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
  // 外部 API 直连模式下若当前填写的自定义模型不在 /models 列表中，也保留该卡片便于切换。
  const allowFallbackCard = externalActive
    ? Boolean(curSp.baseId && !map.has(curSp.baseId))
    : Boolean(list.length === 0 && curSp.baseId && !/^gpt(?:-|_|$)|gpt-oss/i.test(curSp.baseId) && !map.has(curSp.baseId));
  if (allowFallbackCard) {
    const extraFam = {
      baseId: curSp.baseId,
      cleanName: curSp.cleanName,
      vendor: curSp.vendor,
      vendorIcon: curSp.vendorIcon,
      vendorText: curSp.vendorText,
      vendorLabel: curSp.vendorLabel,
      familyType: getModelFamilyShortType(curSp),
      desc: '当前配置模型',
      variants: curSp.suffixEffort ? { [curSp.suffixEffort]: curSp.id } : {},
      standaloneId: curSp.suffixEffort ? '' : curSp.id,
    };
    map.set(curSp.baseId, extraFam);
  }
  return [...map.values()];
}
function getEffectiveEngineMode(status) {
  const s = status || lastKnownStatus;
  const fromStatus = String(s?.agy?.backend || s?.agy?.backendMode || '').trim();
  if (fromStatus === 'openai-compat' || fromStatus === 'gemini-api' || fromStatus === 'client-ls' || fromStatus === 'agy-cli') {
    return fromStatus;
  }
  if (msActiveProvider === 'openai-compat' || msActiveProvider === 'gemini-api') {
    return msActiveProvider;
  }
  return fromStatus;
}
function externalEffortLabel(ext) {
  return globalThis.HakimiReasoning?.resolve(ext)?.label || '';
}
function getQuotaFallbackMeta(status) {
  const s = status || lastKnownStatus;
  const agy = s?.agy || {};
  const isAgy = (s?.backend || currentBackend) === 'agy-cli';
  const active = Boolean(isAgy && agy.quotaFallbackActive);
  const backend = String(agy.quotaFallbackBackend || agy.backend || '').trim();
  const reason = String(agy.quotaFallbackReason || '').trim();
  const ext = agy.externalApi || {};
  const providerLabel = backend === 'gemini-api' ? 'Gemini API' : globalThis.HakimiReasoning?.provider(ext.openaiBaseUrl) || 'OpenAI API';
  const effort = backend === 'openai-compat' ? externalEffortLabel(ext) : '';
  const model = backend === 'gemini-api' ? String(ext.geminiModel || agy.defaultModel || '').trim() : String(ext.openaiModel || agy.defaultModel || '').trim();
  const quotaPercent =
    agy.quotaPercent !== null && agy.quotaPercent !== undefined && Number.isFinite(Number(agy.quotaPercent)) ? Number(agy.quotaPercent) : null;
  const quotaThresholdPercent = Number.isFinite(Number(agy.quotaThresholdPercent)) ? Number(agy.quotaThresholdPercent) : 0;
  return { active, backend, reason, providerLabel, model, effort, quotaPercent, quotaThresholdPercent };
}
function isExternalEngineActive(status) {
  const s = status || lastKnownStatus;
  if (getQuotaFallbackMeta(s).active) return false;
  const configured = String(s?.agy?.backendMode || '').trim();
  if (configured === 'openai-compat' || configured === 'gemini-api') return true;
  if (configured === 'auto' || configured === 'client-ls' || configured === 'agy-cli') return false;
  const mode = getEffectiveEngineMode(s);
  return mode === 'openai-compat' || mode === 'gemini-api';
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
  let finalEffort = String(desiredEffort || 'medium')
    .trim()
    .toLowerCase();
  if (!finalEffort || finalEffort === 'none') finalEffort = 'medium';
  if (fam) {
    const varKeys = Object.keys(fam.variants || {});
    if (varKeys.length > 0) {
      if (!fam.variants[finalEffort]) {
        const order =
          finalEffort === 'max' || finalEffort === 'xhigh'
            ? ['xhigh', 'high', 'medium', 'low', 'max']
            : finalEffort === 'low'
              ? ['low', 'medium', 'high', 'xhigh', 'max']
              : ['medium', 'high', 'low', 'xhigh', 'max'];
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
  let effort =
    sp.suffixEffort ||
    String(rawEffort || msGlobalModelState.effort || 'medium')
      .trim()
      .toLowerCase();
  if (!effort || effort === 'none') effort = 'medium';
  const effortDef = MS_EFFORT_DEFS.find((d) => d.id === effort);
  const effortTitle = effortDef ? effortDef.title : effort;
  const effortShort = MS_EFFORT_SHORT_LABELS[effort] || effort;
  const shortName = formatShortModelName(cleanName);
  return {
    rawModel,
    baseId: sp.baseId,
    cleanName,
    shortName,
    effort,
    effortTitle,
    effortShort,
    summary: `${cleanName} · ${effortShort}`,
    shortSummary: `${shortName} · ${effortTitle}`,
  };
}
function formatShortModelName(cleanName) {
  const s = String(cleanName || '').trim();
  if (!s) return '未指定';
  const orch = /^Orchestrator\s*\(([^)]+)\)$/i.exec(s);
  if (orch) return `Orch · ${orch[1].trim()}`;
  return (
    s
      .replace(/^Gemini\s+[\d.]+\s+/i, '')
      .replace(/^Claude\s+/i, '')
      .trim() || s
  );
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
      return {
        model: ov.model.trim(),
        effort: String(ov.effort || '')
          .trim()
          .toLowerCase(),
      };
    }
  }
  return null;
}
function getEffectiveModelForKey(key, explicitOverride = null) {
  const ov = explicitOverride && typeof explicitOverride === 'object' && explicitOverride.model ? explicitOverride : findSessionModelOverrideClient(key);
  const effectiveModel = ov?.model || msGlobalModelState.model || '';
  const effectiveEffort = ov?.effort || msGlobalModelState.effort || 'medium';
  const { effort, ...parts } = getModelDisplayParts(effectiveModel, effectiveEffort);
  return {
    isCustom: Boolean(ov),
    model: effectiveModel,
    effort,
    ...parts,
  };
}
const MS_CONFIG_GRID_COLS = 5;
function renderModelStudioUI({ reason = 'init' } = {}) {
  const grid = modelNode('msModelGrid');
  const track = modelNode('msEffortTrack');
  const hint = modelNode('msEffortSupportHint');
  const prevEl = modelNode('msResolvedIdPreview');
  const beforePreview = prevEl ? prevEl.textContent : '';
  if (!grid || !track) return;
  syncResolvedModelInputs();
  const curFam = msFamilies.find((f) => f.baseId === msSelectedBaseId) || null;
  renderModelChoices(grid, reason);
  // 思考强度独立成一行（不与 Anthropic 模型卡挤在同一行）
  const effortRow = document.querySelector('#section-engine .ms-effort-row');
  if (effortRow && effortRow.style) {
    effortRow.style.gridColumn = '1 / -1';
    effortRow.classList.remove('is-inline');
  }
  // 2. 原地复用或渲染独立思考程度档位卡
  const famVarKeys = curFam ? Object.keys(curFam.variants) : [];
  const isStandaloneOnly = Boolean(curFam && famVarKeys.length === 0);
  const standaloneEfforts = curFam ? getStandaloneSupportedEfforts(curFam) : ['low', 'medium', 'high', 'xhigh'];
  const activeSupportedKeys = !curFam ? ['low', 'medium', 'high', 'xhigh'] : isStandaloneOnly ? standaloneEfforts : famVarKeys;
  if (hint) {
    const extMode = getEffectiveEngineMode();
    const nextHint = curFam && isExternalEngineActive() ? `${extMode === 'gemini-api' ? 'Gemini API' : 'OpenAI 兼容 API'} 直连 · 由服务端决定` : '';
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
    Boolean(thumbEl) && existingPills.length === effortsToRender.length && existingPills.every((el, idx) => el.dataset.effortId === effortsToRender[idx].id);
  if (sameEffortLayout) {
    existingPills.forEach((pill, idx) => {
      const def = effortsToRender[idx];
      const supported = activeSupportedKeys.includes(def.id);
      const selected = msSelectedEffort === def.id && supported;
      pill.classList.toggle('is-selected', selected);
      pill.disabled = !supported;
      pill.setAttribute('aria-checked', String(selected));
      pill.title = supported ? def.desc : '当前模型未开放';
    });
  } else {
    const controls = [];
    thumbEl = document.createElement('div');
    thumbEl.className = 'ms-lg-thumb';
    thumbEl.setAttribute('aria-hidden', 'true');
    controls.push(thumbEl);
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
      const headWrap = document.createElement('span');
      headWrap.className = 'ms-effort-head';
      headWrap.appendChild(buildEffortSfGlyph(def.paths));
      const titleSpan = document.createElement('span');
      titleSpan.textContent = def.title;
      headWrap.appendChild(titleSpan);
      if (def.badge) {
        const badgeSpan = document.createElement('span');
        badgeSpan.className = 'ms-effort-badge';
        badgeSpan.textContent = def.badge;
        headWrap.appendChild(badgeSpan);
      }
      st.appendChild(headWrap);
      // Apple 分段控件：仅保留短标签，说明收进悬停提示与无障碍标签
      pill.title = supported ? def.desc : '当前模型未开放';
      pill.setAttribute('aria-label', `${def.title}：${def.desc}`);
      pill.append(st);
      pill.addEventListener('click', () => {
        if (track.__suppressNextClick) {
          track.__suppressNextClick = false;
          return;
        }
        if (pill.disabled) return;
        const changedEffort = msSelectedEffort !== def.id;
        msSelectedEffort = def.id;
        renderModelStudioUI({ reason: 'select-effort' });
        if (changedEffort && typeof window.autoSaveModelSelection === 'function') {
          window.autoSaveModelSelection();
        }
      });
      controls.push(pill);
    }
    track.replaceChildren(...controls);
  }
  // 驱动 Apple 液态玻璃水滴滑块二阶弹簧定位与拉伸形变
  syncLiquidEffortThumb({ immediate: reason === 'init' && !track.__lgThumbReady });
  if ((reason === 'select-model' || reason === 'select-effort') && prevEl && prevEl.textContent !== beforePreview) {
    if (typeof window.animateSubPanel === 'function') window.animateSubPanel(prevEl);
  }
}
function rankModelChoices() {
  const getModelStrengthRank = (fam) => {
    const id = `${fam?.baseId || ''} ${fam?.cleanName || ''}`.toLowerCase();
    const isOrch = id.includes('orchestrator');
    if (fam?.vendor === 'gemini' || isOrch) {
      if (!isOrch && id.includes('hydrogen')) return 10;
      if (!isOrch && id.includes('helium')) return 15;
      if (!isOrch && id.includes('flash')) return 18;
      if (!isOrch && id.includes('neon')) return 20;
      if (!isOrch && id.includes('carbon')) return 30;
      if (!isOrch && id.includes('argon')) return 35;
      if (isOrch && id.includes('neon')) return 40;
      if (isOrch && id.includes('carbon')) return 50;
      if (isOrch) return 55;
      return 60;
    }
    if (fam?.vendor === 'claude') {
      if (id.includes('haiku')) return 10;
      if (id.includes('sonnet')) return 20;
      if (id.includes('opus')) return 30;
      return 40;
    }
    return 50;
  };
  const groupDefs = [
    {
      key: 'google',
      label: 'Google / Orchestrator',
      match: (f) =>
        f.vendor === 'gemini' ||
        String(f.baseId || '')
          .toLowerCase()
          .includes('orchestrator'),
    },
    { key: 'anthropic', label: 'Anthropic', match: (f) => f.vendor === 'claude' },
    {
      key: 'other',
      label: '其他模型',
      match: (f) =>
        f.vendor !== 'gemini' &&
        f.vendor !== 'claude' &&
        !String(f.baseId || '')
          .toLowerCase()
          .includes('orchestrator'),
    },
  ];
  const groupedRows = [];
  for (const gd of groupDefs) {
    const items = msFamilies.filter(gd.match).sort((a, b) => getModelStrengthRank(a) - getModelStrengthRank(b));
    if (items.length > 0) groupedRows.push({ key: gd.key, label: gd.label, items });
  }
  const orderedFams = groupedRows.flatMap((g) => g.items);
  const maxGroupCols = Math.min(8, Math.max(5, ...groupedRows.map((g) => g.items.length)));
  return { orderedFams, groupedRows, maxGroupCols };
}
function renderModelChoices(grid, reason) {
  // 合并 Google / Orchestrator 为单行，各组按从弱到强排序（Hydrogen -> Helium -> Neon -> Carbon -> Orchestrator）
  msVendorFilter = 'all';
  const { orderedFams, groupedRows, maxGroupCols } = rankModelChoices();
  const layoutSig = `${maxGroupCols}#` + groupedRows.map((g) => `${g.key}:${g.items.map((x) => x.baseId).join(',')}`).join('|');
  const existingCards = Array.from(grid.querySelectorAll('button.ms-model-card'));
  const sameModelLayout =
    orderedFams.length > 0 &&
    grid.dataset.vendorFilter === layoutSig &&
    existingCards.length === orderedFams.length &&
    existingCards.every((el, idx) => el.dataset.baseId === orderedFams[idx].baseId);
  if (!orderedFams.length) {
    delete grid.dataset.vendorFilter;
    grid.innerHTML = window.__msCatalogLoaded ? '<div class="meta">该分类下暂无可选模型</div>' : '<div class="meta">正在读取可用基座模型库…</div>';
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
    grid.dataset.vendorFilter = layoutSig;
    for (const grp of groupedRows) {
      const grpWrap = document.createElement('div');
      grpWrap.className = 'ms-vendor-group';
      grpWrap.style.gridColumn = '1 / -1';
      const grpHead = document.createElement('div');
      grpHead.className = 'ms-vendor-group-head';
      grpHead.textContent = grp.label;
      grpWrap.appendChild(grpHead);
      const grpGrid = document.createElement('div');
      grpGrid.className = 'ms-vendor-group-grid';
      grpGrid.dataset.cols = String(Math.min(Math.max(grp.items.length, 1), 8));
      grpGrid.style.setProperty('--ms-grid-cols', String(maxGroupCols));
      for (const fam of grp.items) {
        const isSel = fam.baseId === msSelectedBaseId;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.baseId = fam.baseId;
        btn.className = 'ms-model-card' + (isSel ? ' is-selected' : '');
        btn.title = fam.desc ? `${fam.cleanName} — ${fam.desc}` : fam.cleanName;
        btn.setAttribute('role', 'radio');
        btn.setAttribute('aria-checked', String(isSel));
        const top = document.createElement('div');
        top.className = 'ms-card-top';
        const mName = document.createElement('div');
        mName.className = 'ms-model-name';
        mName.textContent = fam.cleanName;
        const chk = document.createElement('span');
        chk.className = 'ms-check-dot';
        chk.setAttribute('aria-hidden', 'true');
        chk.textContent = '✓';
        top.append(mName, chk);
        const mDesc = document.createElement('div');
        mDesc.className = 'ms-model-desc';
        mDesc.textContent = fam.familyType || getModelFamilyShortType(fam);
        btn.append(top, mDesc);
        btn.addEventListener('click', () => {
          const changedModel = msSelectedBaseId !== fam.baseId;
          msSelectedBaseId = fam.baseId;
          renderModelStudioUI({ reason: changedModel ? 'select-model' : 'reselect-model' });
          if (changedModel && typeof window.autoSaveModelSelection === 'function') {
            window.autoSaveModelSelection();
          }
        });
        grpGrid.appendChild(btn);
      }
      grpWrap.appendChild(grpGrid);
      grid.appendChild(grpWrap);
    }
  }
}
// ── Apple iOS 26 / Kyant0 液态玻璃水滴滑块物理引擎（2D 二阶胡克弹簧 + pressProgress 鼓起浮升 + 速度耦合拉伸倾斜 + 指数橡皮筋边界阻尼）──
const __lgSlider = {
  pendingDragFn: null,
  lastTransform: '',
  ready: false,
  raf: 0,
  lastT: 0,
  pressed: false,
  dragging: false,
  pressP: 0,
  vPress: 0,
  gelX: 0,
  vGelX: 0,
  gelY: 0,
  vGelY: 0,
  skew: 0,
  vSkew: 0,
  overRatio: 0,
  x: 0,
  y: 0,
  w: 0,
  h: 0,
  vx: 0,
  vy: 0,
  vw: 0,
  vh: 0,
  tx: 0,
  ty: 0,
  tw: 0,
  th: 0,
  liveBaseW: 0,
  liveBaseH: 0,
  lastPaintW: -1,
  lastPaintH: -1,
  lastBorderRadius: '',
  lastLiveClass: false,
  lastVars: Object.create(null),
  cachedPills: null,
  cachedChildCount: -1,
  isBypassed() {
    const root = document.documentElement;
    if (Boolean(__reducedMotionQuery && __reducedMotionQuery.matches)) return true;
    if (!root) return false;
    if (root.classList?.contains('spring-reduced-motion')) return true;
    const variant = root.dataset ? root.dataset.themeVariant : root.getAttribute?.('data-theme-variant');
    return typeof variant === 'string' && variant.startsWith('google-');
  },
  isNoMagnetic() {
    const root = document.documentElement;
    return Boolean(root && ((root.dataset && root.dataset.noMagnetic === '1') || root.getAttribute?.('data-no-magnetic') === '1'));
  },
};
function stepLiquidEffortThumb(now) {
  if (typeof __lgSlider.pendingDragFn === 'function') {
    const fn = __lgSlider.pendingDragFn;
    __lgSlider.pendingDragFn = null;
    fn();
  }
  const track = modelNode('msEffortTrack');
  const thumb = getEffortThumbEl(track);
  if (!track || !thumb || track.offsetParent === null) {
    __lgSlider.raf = 0;
    return;
  }
  if (__lgSlider.isBypassed()) {
    __lgSlider.x = __lgSlider.tx;
    __lgSlider.y = __lgSlider.ty;
    __lgSlider.w = __lgSlider.tw;
    __lgSlider.h = __lgSlider.th;
    __lgSlider.vx = 0;
    __lgSlider.vy = 0;
    __lgSlider.vw = 0;
    __lgSlider.vh = 0;
    __lgSlider.pressP = 0;
    __lgSlider.vPress = 0;
    __lgSlider.gelX = 0;
    __lgSlider.vGelX = 0;
    __lgSlider.gelY = 0;
    __lgSlider.vGelY = 0;
    __lgSlider.skew = 0;
    __lgSlider.vSkew = 0;
    __lgSlider.overRatio = 0;
    __lgSlider.lastLiveClass = false;
    track.classList?.remove?.('is-droplet-live');
    setEffortTrackVar(track, '--seg-press-p', '0');
    setEffortTrackVar(track, '--seg-gel', '0');
    setEffortTrackVar(track, '--seg-skew', '0deg');
    setEffortTrackVar(track, '--seg-chroma', '0');
    const restW = Math.max(20, __lgSlider.w);
    const restH = Math.max(20, __lgSlider.h);
    __lgSlider.liveBaseW = restW;
    __lgSlider.liveBaseH = restH;
    __lgSlider.lastPaintW = restW;
    __lgSlider.lastPaintH = restH;
    if (__lgSlider.lastBorderRadius !== '') {
      thumb.style.borderRadius = '';
      __lgSlider.lastBorderRadius = '';
    }
    thumb.style.width = `${restW.toFixed(2)}px`;
    thumb.style.height = `${restH.toFixed(2)}px`;
    const restTf = `translate3d(${__lgSlider.x.toFixed(2)}px, ${__lgSlider.y.toFixed(2)}px, 0) scale(1, 1)`;
    if (__lgSlider.lastTransform !== restTf) {
      thumb.style.transform = restTf;
      __lgSlider.lastTransform = restTf;
    }
    if (typeof window.__lgSyncDropletLens === 'function') window.__lgSyncDropletLens(track, { active: false });
    __lgSlider.raf = 0;
    return;
  }
  const rawDt = (now - __lgSlider.lastT) / 1000;
  __lgSlider.lastT = now;
  const dt = Math.min(0.032, Math.max(0.001, rawDt || 0.016));
  const subDt = dt * 0.25;
  // v3.5.0-beta.54: 点选跳档升级为近似临界阻尼弹簧 (k=465, c=37.5, zeta=0.87)，~24 帧丝滑着陆零尾端颤动
  const k = __lgSlider.dragging ? 780 : 465;
  const c = __lgSlider.dragging ? 42 : 37.5;
  const glideSpan = Math.max(28, (__lgSlider.tw || __lgSlider.w || 80) * 0.52);
  const glideP = Math.min(0.92, Math.hypot(__lgSlider.x - __lgSlider.tx, __lgSlider.y - __lgSlider.ty) / glideSpan);
  const tPress = __lgSlider.pressed || __lgSlider.dragging ? 1 : glideP > 0.06 ? glideP : 0;
  const noMag = __lgSlider.isNoMagnetic();
  for (let s = 0; s < 4; s += 1) {
    __lgSlider.vx += (-k * (__lgSlider.x - __lgSlider.tx) - c * __lgSlider.vx) * subDt;
    __lgSlider.x += __lgSlider.vx * subDt;
    __lgSlider.vy += (-k * (__lgSlider.y - __lgSlider.ty) - c * __lgSlider.vy) * subDt;
    __lgSlider.y += __lgSlider.vy * subDt;
    __lgSlider.vw += (-k * (__lgSlider.w - __lgSlider.tw) - c * __lgSlider.vw) * subDt;
    __lgSlider.w += __lgSlider.vw * subDt;
    __lgSlider.vh += (-k * (__lgSlider.h - __lgSlider.th) - c * __lgSlider.vh) * subDt;
    __lgSlider.h += __lgSlider.vh * subDt;
    const kPress = tPress > __lgSlider.pressP ? 1850 : 210;
    const cPress = tPress > __lgSlider.pressP ? 86.0 : 29.0;
    __lgSlider.vPress += (-kPress * (__lgSlider.pressP - tPress) - cPress * __lgSlider.vPress) * subDt;
    __lgSlider.pressP += __lgSlider.vPress * subDt;
    const tGelX = noMag ? 0 : Math.min(0.145, Math.abs(__lgSlider.vx) * 0.000125);
    const tGelY = noMag ? 0 : Math.min(0.095, Math.abs(__lgSlider.vy) * 0.000095);
    __lgSlider.vGelX += (-240 * (__lgSlider.gelX - tGelX) - 31.0 * __lgSlider.vGelX) * subDt;
    __lgSlider.gelX += __lgSlider.vGelX * subDt;
    __lgSlider.vGelY += (-240 * (__lgSlider.gelY - tGelY) - 31.0 * __lgSlider.vGelY) * subDt;
    __lgSlider.gelY += __lgSlider.vGelY * subDt;
    const tSkew = noMag ? 0 : Math.max(-9.5, Math.min(9.5, -__lgSlider.vx * 0.0062 - __lgSlider.overRatio * 4.2));
    __lgSlider.vSkew += (-340 * (__lgSlider.skew - tSkew) - 21 * __lgSlider.vSkew) * subDt;
    __lgSlider.skew += __lgSlider.vSkew * subDt;
  }
  const { speedX, speedY, targetSkewNow } = paintEffortThumb(track, thumb, noMag);
  settleEffortThumb(track, thumb, speedX, speedY, targetSkewNow, tPress);
}
