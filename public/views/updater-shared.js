function hookLgSliderReactiveProps(input) {
  if (!input || input._lgValueHooked) return;
  input._lgValueHooked = true;
  try {
    const proto = Object.getPrototypeOf(input);
    const valDesc =
      (proto && Object.getOwnPropertyDescriptor(proto, 'value')) ||
      (typeof HTMLInputElement !== 'undefined' && Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value'));
    if (valDesc && typeof valDesc.get === 'function' && typeof valDesc.set === 'function') {
      Object.defineProperty(input, 'value', {
        configurable: true,
        enumerable: true,
        get() {
          return valDesc.get.call(this);
        },
        set(v) {
          valDesc.set.call(this, v);
          setLgSliderPct(this);
        },
      });
    }
    const disDesc =
      (proto && Object.getOwnPropertyDescriptor(proto, 'disabled')) ||
      (typeof HTMLInputElement !== 'undefined' && Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'disabled'));
    if (disDesc && typeof disDesc.get === 'function' && typeof disDesc.set === 'function') {
      Object.defineProperty(input, 'disabled', {
        configurable: true,
        enumerable: true,
        get() {
          return disDesc.get.call(this);
        },
        set(v) {
          disDesc.set.call(this, v);
          const wrap = this.closest?.('.lg-lens-slider');
          if (wrap) wrap.classList.toggle('is-disabled', Boolean(v));
        },
      });
    }
  } catch {
    globalThis.noteFallback?.('updater-shared:fallback:hookLgSliderReactiveProps.getPrototypeOf');
  }
}
var lgSliderResizeObs = null;
function syncLgSliderWidth(wrap, { useRect = false } = {}) {
  if (!wrap || !wrap.style?.setProperty) return;
  let w = 0;
  if (!useRect) {
    w = Number(wrap.clientWidth) || Number(wrap.offsetWidth) || 0;
  }
  if (w <= 4 && typeof wrap.getBoundingClientRect === 'function') {
    const r = wrap.getBoundingClientRect();
    if (r && Number.isFinite(r.width) && r.width > 4) w = r.width;
  }
  if (w <= 4) w = Number(wrap.clientWidth) || Number(wrap.offsetWidth) || 0;
  if (w > 4) wrap.style.setProperty('--slider-w', w.toFixed(2) + 'px');
  else if (!wrap.style.getPropertyValue?.('--slider-w')) wrap.style.setProperty('--slider-w', '200px');
}
function observeLgSliderWidth(wrap) {
  if (!wrap || wrap._lgWidthObserved) return;
  wrap._lgWidthObserved = true;
  if (typeof ResizeObserver === 'function') {
    if (!lgSliderResizeObs) {
      lgSliderResizeObs = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const cr = entry.contentRect;
          if (cr && Number.isFinite(cr.width) && cr.width > 4 && typeof entry.target?.style?.setProperty === 'function') {
            entry.target.style.setProperty('--slider-w', cr.width.toFixed(2) + 'px');
          } else {
            syncLgSliderWidth(entry.target);
          }
        }
      });
    }
    try {
      lgSliderResizeObs.observe(wrap);
    } catch {
      globalThis.noteFallback?.('updater-shared:fallback:observeLgSliderWidth.observe');
    }
  }
}
function ensureLgThumbMirror(thumb) {
  if (!thumb) return;
  const hasMirror = Array.isArray(thumb.children)
    ? thumb.children.some((c) => c?.classList?.contains?.('lg-lens-mirror'))
    : Boolean(thumb.querySelector?.('.lg-lens-mirror'));
  if (hasMirror) return;
  const mirror = document.createElement('div');
  mirror.className = 'lg-lens-mirror';
  mirror.setAttribute?.('aria-hidden', 'true');
  const mirrorFill = document.createElement('div');
  mirrorFill.className = 'lg-lens-mirror-fill';
  mirror.appendChild(mirrorFill);
  if (thumb.firstChild && typeof thumb.insertBefore === 'function') {
    thumb.insertBefore(mirror, thumb.firstChild);
  } else {
    thumb.appendChild(mirror);
  }
}
function upgradeLgGlassSliders(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  const inputs = root.querySelectorAll('input[type="range"].lg-slider');
  const layoutProps = ['width', 'minWidth', 'maxWidth', 'flex', 'flexGrow', 'flexShrink', 'flexBasis'];
  const upgradedWraps = [];
  inputs.forEach((input) => {
    hookLgSliderReactiveProps(input);
    if (input.parentElement?.classList?.contains('lg-lens-slider')) {
      const existingWrap = input.parentElement;
      existingWrap.classList.toggle('is-disabled', Boolean(input.disabled));
      let thumb =
        (Array.isArray(existingWrap.children) && existingWrap.children.find((c) => c?.classList?.contains?.('lg-lens-thumb'))) ||
        existingWrap.querySelector?.('.lg-lens-thumb');
      if (!thumb) {
        const track = document.createElement('div');
        track.className = 'lg-lens-track';
        const fill = document.createElement('div');
        fill.className = 'lg-lens-fill';
        track.appendChild(fill);
        thumb = document.createElement('div');
        thumb.className = 'lg-lens-thumb';
        ensureLgThumbMirror(thumb);
        const refract = document.createElement('div');
        refract.className = 'lg-lens-refract';
        thumb.appendChild(refract);
        existingWrap.insertBefore(track, input);
        existingWrap.insertBefore(thumb, input);
      } else {
        ensureLgThumbMirror(thumb);
      }
      setLgSliderPct(input);
      upgradedWraps.push(existingWrap);
      return;
    }
    const wrap = document.createElement('div');
    wrap.className = 'lg-lens-slider';
    if (input.style) {
      for (const prop of layoutProps) {
        const val = input.style[prop];
        if (val) {
          wrap.style[prop] = val;
          input.style[prop] = '';
        }
      }
    }
    wrap.classList.toggle('is-disabled', Boolean(input.disabled));
    const track = document.createElement('div');
    track.className = 'lg-lens-track';
    const fill = document.createElement('div');
    fill.className = 'lg-lens-fill';
    track.appendChild(fill);
    const thumb = document.createElement('div');
    thumb.className = 'lg-lens-thumb';
    ensureLgThumbMirror(thumb);
    const refract = document.createElement('div');
    refract.className = 'lg-lens-refract';
    thumb.appendChild(refract);
    input.parentNode.insertBefore(wrap, input);
    wrap.append(track, thumb, input);
    setLgSliderPct(input);
    upgradedWraps.push(wrap);
  });
  // 全部 DOM 节点批量挂载完成后再统一读取一次宽度并挂载观察器，彻底消除 26 次写-读交替强制重排
  for (const w of upgradedWraps) {
    syncLgSliderWidth(w);
    observeLgSliderWidth(w);
  }
}
function setLgSliderPct(el) {
  if (!el) return;
  const min = el.min !== '' && el.min != null ? Number(el.min) : 0;
  const max = el.max !== '' && el.max != null ? Number(el.max) : 100;
  const rawVal = Number(el.value);
  const val = Number.isFinite(rawVal) ? rawVal : 0;
  const pct = max > min ? Math.min(100, Math.max(0, ((val - min) / (max - min)) * 100)) : 0;
  const pctStr = pct.toFixed(2) + '%';
  const ratioStr = (pct / 100).toFixed(4);
  el.style?.setProperty?.('--pct', pctStr);
  el.style?.setProperty?.('--pct-ratio', ratioStr);
  const wrap = el.closest?.('.lg-lens-slider') || (el.parentElement?.classList?.contains('lg-lens-slider') ? el.parentElement : null);
  if (wrap) {
    const isDis = Boolean(el.disabled);
    if (wrap._lgLastPctStr !== pctStr) {
      wrap._lgLastPctStr = pctStr;
      wrap.style.setProperty('--pct', pctStr);
      wrap.style.setProperty('--pct-ratio', ratioStr);
    }
    if (wrap._lgLastDisabled !== isDis) {
      wrap._lgLastDisabled = isDis;
      wrap.classList.toggle('is-disabled', isDis);
    }
    if (typeof window !== 'undefined' && window.__lgSliderEngine?.syncValue) {
      window.__lgSliderEngine.syncValue(wrap, el);
    }
  }
}
// ── Apple Liquid Glass 果冻折射透镜滑块 60fps Hooke 物理引擎（v3.5.0-beta.27 P2-1: 110ms/330ms 非对称临界阻尼成形消融 + 滞后 gelSpring + 归一化动量倾斜 + 指数橡皮筋越界阻尼）──
function bindRangeMotion(engine) {
  const { releaseAllActive } = engine;
  engine.bindHover();
  document.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    const host = engine.getHost(e.target);
    if (!host || host.input.disabled) return;
    syncLgSliderWidth(host.wrap, { useRect: true });
    const st = engine.getState(host.wrap, host.input);
    st.snapRect = host.wrap.getBoundingClientRect?.() || null;
    st.lastCommittedVal = String(host.input.value ?? '');
    st.pointerId = e.pointerId ?? null;
    st.mouseHoverNoButtonAt = 0;
    try {
      if (e.pointerId !== undefined && typeof host.input.setPointerCapture === 'function') {
        host.input.setPointerCapture(e.pointerId);
      }
    } catch {
      globalThis.noteFallback?.('updater-shared:fallback:setPointerCapture');
    }
    engine.activeDragHost = host;
    if (typeof window !== 'undefined') window.__lgRangeDragging = true;
    engine.pressedSet.add(host.wrap);
    st.active = true;
    st.tOverX = 0;
    st.lastVal = Number(host.input.value) || 0;
    st.lastInputTs = performance.now();
    st.lastSubsiding = false;
    host.wrap.classList.remove('is-subsiding');
    host.wrap.classList.add('is-active');
    engine.syncTargets(st);
    engine.kick(host.wrap);
  });
  window.addEventListener(
    'pointermove',
    (e) => {
      // 嵌入式 WebView / iframe 中拖出边界松手可能丢失 pointerup，检测到鼠标左键已松开 (buttons & 1 === 0) 时立即解除粘连拖拽
      if (e.pointerType === 'mouse' && typeof e.buttons === 'number' && (e.buttons & 1) === 0) {
        if (engine.activeDragHost || engine.pressedSet.size > 0) {
          releaseAllActive();
        }
        const hoverHost = engine.getHost(e.target);
        if (hoverHost && !hoverHost.input.disabled) {
          const hst = engine.getState(hoverHost.wrap, hoverHost.input);
          hst.mouseHoverNoButtonAt = performance.now();
          if (!hst.active) hst.lastCommittedVal = String(hoverHost.input.value ?? '');
        }
        return;
      }
      if (!engine.activeDragHost) return;
      const { wrap, input } = engine.activeDragHost;
      const st = engine.states.get(wrap);
      if (!st || !st.active || !wrap.isConnected || input.disabled) return;
      if (engine.isBypassed()) return;
      const rect = st.snapRect || wrap.getBoundingClientRect?.();
      if (!rect || rect.width <= 4) return;
      const relX = e.clientX - rect.left;
      let excess = 0;
      let sign = 0;
      if (relX < 0) {
        excess = -relX;
        sign = -1;
      } else if (relX > rect.width) {
        excess = relX - rect.width;
        sign = 1;
      }
      const nextOver = excess > 0 ? sign * engine.MAX_OVER_PX * (1 - Math.exp(-excess / engine.OVER_TAU_PX)) : 0;
      if (Math.abs(nextOver - st.tOverX) > 0.02) {
        st.tOverX = nextOver;
        if (sign < 0) engine.setWrapVar(wrap, st, '--track-origin-x', '100%');
        else if (sign > 0) engine.setWrapVar(wrap, st, '--track-origin-x', '0%');
        engine.syncTargets(st);
        engine.kick(wrap);
      }
    },
    { passive: true },
  );
  bindRangeRelease(engine);
}
function bindRangeRelease(engine) {
  const { releaseAllActive } = engine;
  window.addEventListener('pointerup', releaseAllActive);
  window.addEventListener('pointercancel', releaseAllActive);
  window.addEventListener('blur', releaseAllActive);
  document.addEventListener('lostpointercapture', releaseAllActive);
  document.addEventListener(
    'input',
    (e) => {
      const host = engine.getHost(e.target);
      if (!host) return;
      const st = engine.getState(host.wrap, host.input);
      const now = performance.now();
      // 阻断 Chromium/Blink 原生 range 在丢失 mouseup 后未按左键仍跟随鼠标移动（自动吸附）的异常 input 事件
      if (!engine.activeDragHost && !st.active && e.isTrusted !== false && now - (st.mouseHoverNoButtonAt || 0) < 120 && now - engine.lastKeyNavTs > 260) {
        const restoreVal = st.lastCommittedVal;
        if (restoreVal !== '' && restoreVal !== undefined) {
          host.input.value = restoreVal;
        }
        try {
          host.input.disabled = true;
          host.input.disabled = false;
          host.input.blur?.();
        } catch {
          globalThis.noteFallback?.('updater-shared:fallback:blur');
        }
        setLgSliderPct(host.input);
        e.stopImmediatePropagation?.();
        return;
      }
      st.lastCommittedVal = String(host.input.value ?? '');
      setLgSliderPct(host.input);
      const min = Number(host.input.min);
      const max = Number(host.input.max);
      const lo = Number.isFinite(min) ? min : 0;
      const hi = Number.isFinite(max) ? max : 100;
      const span = hi > lo ? hi - lo : 100;
      const cur = Number(host.input.value) || 0;
      const normDelta = (cur - st.lastVal) / span;
      const absNorm = Math.abs(normDelta);
      const dtIn = Math.max(0.008, (now - (st.lastInputTs || now)) / 1000);
      st.lastVal = cur;
      st.lastInputTs = now;
      if (absNorm > 0.00001 && !engine.isBypassed()) {
        const pctStep = absNorm * 100;
        const normSpeed = Math.min(6.5, absNorm / dtIn);
        const dir = normDelta > 0 ? -1 : 1;
        if (!engine.isNoMagnetic()) {
          st.tGel = Math.min(0.22, st.tGel + 0.055 + pctStep * 0.006 + normSpeed * 0.02);
          st.vGel += Math.min(2.4, 0.42 + pctStep * 0.14 + normSpeed * 0.28);
          st.vSkew += dir * Math.min(135, 24 + pctStep * 10.5 + normSpeed * 18);
        }
        engine.kick(host.wrap);
      }
    },
    true,
  );
  if (typeof window !== 'undefined') {
    window.__lgSliderEngine = {
      getState: (wrap) => engine.states.get(wrap),
      isRunning: () => engine.rafId !== 0,
      activeCount: () => engine.activeSet.size,
      releaseAll: releaseAllActive,
      syncValue: (wrap, input) => {
        const st = engine.states.get(wrap);
        if (!st || st.active || engine.activeDragHost?.wrap === wrap) return;
        st.lastCommittedVal = String(input?.value ?? '');
        st.lastVal = Number(input?.value) || 0;
      },
    };
  }
  upgradeLgGlassSliders(document);
}
bindRangeMotion(new RangeMotion());
function collectWakeSlidersPayload(forceSyncMode = true) {
  const probSlider = document.getElementById('v2ProbSlider');
  const hourSlider = document.getElementById('v2HourLimitSlider');
  const stickerSlider = document.getElementById('v2StickerProbSlider');
  const concSlider = document.getElementById('v2ConcurrencySlider');
  if (!probSlider || !hourSlider) return null;
  const prob = Number((Number(probSlider.value) / 100).toFixed(2));
  const hourLimit = Math.max(5, Math.min(60, Math.round(Number(hourSlider.value) || 12)));
  const stickerProb = stickerSlider ? Math.min(1, Math.max(0, Number((Number(stickerSlider.value) / 100).toFixed(2)))) : null;
  const syncMergedStickerProb = stickerProb === 0 && document.documentElement?.dataset?.devMode !== '1';
  if (syncMergedStickerProb) {
    const pctStr = String(Math.round(stickerProb * 100));
    const privEl = document.getElementById('v2ScPrivStickerProb');
    const grpEl = document.getElementById('v2ScGroupStickerProb');
    if (privEl) privEl.value = pctStr;
    if (grpEl) grpEl.value = pctStr;
    syncSmartChimeSliderLabels();
  }
  const concVal =
    concSlider && concSlider.value !== ''
      ? (() => {
          const raw = Number(concSlider.value);
          if (!Number.isFinite(raw)) return 2;
          const r = Math.round(raw);
          return r <= 0 ? 0 : Math.min(16, Math.max(1, r));
        })()
      : null;
  return {
    prob,
    hourLimit,
    stickerProb,
    concVal,
    body: {
      wake: {
        recommendedProbability: prob,
        maxWakePerHour: hourLimit,
      },
      ...(stickerProb !== null ? { sticker: { sendProbability: stickerProb } } : {}),
      ...(syncMergedStickerProb ? { smartChime: { privateAutoStickerProb: stickerProb, groupAutoStickerProb: stickerProb } } : {}),
      ...(concVal !== null ? { maxConcurrentTurns: concVal } : {}),
      activePreset: '',
      forceSyncSessions: forceSyncMode,
    },
  };
}
let __v2WakeSlidersAutoSaveTimer = null;
function cancelWakeSlidersAutoSave() {
  if (__v2WakeSlidersAutoSaveTimer) {
    clearTimeout(__v2WakeSlidersAutoSaveTimer);
    __v2WakeSlidersAutoSaveTimer = null;
  }
}
if (typeof window !== 'undefined') window.__cancelWakeSlidersAutoSave = cancelWakeSlidersAutoSave;
document.getElementById('v2ProbSlider')?.addEventListener('change', scheduleWakeSlidersAutoSave);
document.getElementById('v2HourLimitSlider')?.addEventListener('change', scheduleWakeSlidersAutoSave);
document.getElementById('v2StickerProbSlider')?.addEventListener('change', scheduleWakeSlidersAutoSave);
document.getElementById('v2ConcurrencySlider')?.addEventListener('change', scheduleWakeSlidersAutoSave);
(function bindSmartChimeControls() {
  const sliderIds = ['v2ScChimeProb', 'v2ScTopicThreshold', 'v2ScPrivVoiceProb', 'v2ScGroupVoiceProb', 'v2ScPrivStickerProb', 'v2ScGroupStickerProb'];
  const numIds = [
    'v2ScCooldownSec',
    'v2ScNonOwnerHourlyCap',
    'v2ScStreakMax',
    'v2ScStreakWindowSec',
    'v2ScBurstMax',
    'v2ScBurstWindowSec',
    'v2ScNoOwnerBrake',
    'v2ScAutoVoiceMaxChars',
    'v2ScNightStart',
    'v2ScNightEnd',
  ];
  let saveTimer = null;
  const scheduleQuickSave = () => {
    if (typeof window !== 'undefined' && window.__v2HydratingForm) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      saveTimer = null;
      try {
        const scPayload = collectSmartChimeFormPayload();
        const r = await api('/api/socialV2/config', 'POST', { smartChime: scPayload, activePreset: '' });
        if (r && r.ok) {
          const resolvedPreset = typeof r?.config?.activePreset === 'string' ? r.config.activePreset : '';
          if (typeof syncV2PresetCards === 'function') syncV2PresetCards(resolvedPreset);
          else if (typeof markV2ManualPresetState === 'function') markV2ManualPresetState();
          if (typeof window !== 'undefined' && window.__lgAppleMotion?.showAutoSaveWhisper) {
            window.__lgAppleMotion.showAutoSaveWhisper('section-social-v2');
          }
          const msgEl = document.getElementById('v2SliderMsg');
          if (msgEl) {
            msgEl.textContent = '✅ 智能插话与语音设置已自动保存';
            msgEl.className = 'meta ok';
          }
        }
      } catch {
        globalThis.noteFallback?.('updater-shared:fallback:scheduleQuickSave.collectSmartChimeFormPayload');
      }
    }, 280);
  };
  for (const sid of sliderIds) {
    const el = document.getElementById(sid);
    if (!el) continue;
    el.addEventListener('input', syncSmartChimeSliderLabels);
    el.addEventListener('change', scheduleQuickSave);
  }
  for (const nid of numIds) {
    document.getElementById(nid)?.addEventListener('change', scheduleQuickSave);
  }
  document.getElementById('v2AutoAsrEnabled')?.addEventListener('change', scheduleQuickSave);
  syncSmartChimeSliderLabels();
})();
document.getElementById('v2ApplyWakeSlidersBtn')?.addEventListener('click', async function () {
  if (__v2WakeSlidersAutoSaveTimer) {
    clearTimeout(__v2WakeSlidersAutoSaveTimer);
    __v2WakeSlidersAutoSaveTimer = null;
  }
  const snap = collectWakeSlidersPayload('all');
  const msgEl = document.getElementById('v2SliderMsg');
  if (!snap) return;
  this.disabled = true;
  if (msgEl) {
    msgEl.textContent = '重置单群微调并同步全群中…';
    msgEl.className = 'meta';
  }
  try {
    const r = await api('/api/socialV2/config', 'POST', {
      ...snap.body,
      smartChime: collectSmartChimeFormPayload(),
    });
    if (r && r.ok) {
      if (typeof loadV2Config === 'function') await loadV2Config({ preserveFocused: true });
      if (typeof markV2ManualPresetState === 'function') markV2ManualPresetState();
      else if (typeof syncV2PresetCards === 'function') syncV2PresetCards('');
      if (typeof renderV2WakeMonitor === 'function') void renderV2WakeMonitor();
      const countText = r.forceSyncedCount ? `，已统一刷新 ${r.forceSyncedCount} 个存量会话（含重置单群微调）` : '';
      const stkText = snap.stickerProb !== null ? ` · 表情 ${Math.round(snap.stickerProb * 100)}%` : '';
      const concText = snap.concVal !== null ? (snap.concVal === 0 ? ' · 并发 无限制' : ` · 并发 ${snap.concVal} 路`) : '';
      const riskWarn = snap.concVal !== null && (snap.concVal === 0 || snap.concVal > 2) ? '（注意上游限流与额度消耗）' : '';
      if (msgEl) {
        msgEl.textContent = `✅ 已同步全群：${Math.round(snap.prob * 100)}% / 每小时 ${snap.hourLimit} 次${stkText}${concText}${countText}`;
        msgEl.className = 'meta ok';
      }
      showConsoleToast(`✅ 已同步到全部群会话（${Math.round(snap.prob * 100)}%，上限 ${snap.hourLimit} 次/时${stkText}${concText}）${riskWarn}`);
    } else {
      if (msgEl) {
        msgEl.textContent = '❌ ' + (r?.error || '保存失败');
        msgEl.className = 'meta err';
      }
    }
  } catch (err) {
    if (msgEl) {
      msgEl.textContent = '❌ ' + (err?.message ?? err);
      msgEl.className = 'meta err';
    }
  } finally {
    this.disabled = false;
  }
});
// Prevent a contact-list response already in flight from resurrecting cleared entries.
const contactCacheViewEpoch = { qq: 0, wechat: 0 };
function invalidateContactCacheView(platform, scope) {
  contactCacheViewEpoch[platform]++;
  const drop = (map) => {
    for (const [key, entry] of map) {
      const entryPlatform = entry?.platform || (String(key).startsWith('wechat:') ? 'wechat' : 'qq');
      if (entryPlatform === platform) map.delete(key);
    }
  };
  if (scope !== 'contacts') drop(obLoadedGroupsMeta);
  if (scope !== 'groups') drop(obLoadedFriendsMeta);
  if (typeof evaluateObQuotaRisk === 'function') evaluateObQuotaRisk();
  if (typeof renderUnifiedSessionsTable === 'function') renderUnifiedSessionsTable();
}
const contactCachePanelVersion = new WeakMap();
function renderContactCacheState(panel, paused) {
  const platform = panel.dataset.contactCachePanel;
  const state = paused?.[platform];
  const el = panel.querySelector('[data-contact-cache-state]');
  if (el && state) {
    el.textContent = `好友同步：${state.contacts ? '已暂停' : '开启'}；群聊同步：${state.groups ? '已暂停' : '开启'}。`;
  }
}
document.querySelectorAll('[data-contact-cache-panel]').forEach((panel) => {
  panel.addEventListener('toggle', async () => {
    if (!panel.open) return;
    const version = contactCachePanelVersion.get(panel) || 0;
    try {
      const result = await api('/api/contacts/cache');
      if (result?.ok && version === (contactCachePanelVersion.get(panel) || 0)) renderContactCacheState(panel, result.paused);
    } catch {
      globalThis.noteFallback?.('updater-shared:fallback:api');
    }
  });
});
async function handleContactCacheAction(button) {
  const panel = button.closest('[data-contact-cache-panel]');
  const platform = panel?.dataset.contactCachePanel;
  const scopeEl = panel?.querySelector('[data-contact-cache-scope]');
  const status = panel?.querySelector('[data-contact-cache-status]');
  const scope = scopeEl?.value;
  const action = button.dataset.contactCacheAction;
  if (
    !panel ||
    (platform !== 'qq' && platform !== 'wechat') ||
    (scope !== 'all' && scope !== 'contacts' && scope !== 'groups') ||
    !action ||
    !['clear', 'resume'].includes(action) ||
    panel.getAttribute('aria-busy') === 'true'
  )
    return;
  const label = platform === 'qq' ? 'QQ' : '微信';
  const range = { all: '好友和群聊', contacts: '好友', groups: '群聊' }[scope];
  const controls = Array.from(panel.querySelectorAll('button, select'));
  panel.setAttribute('aria-busy', 'true');
  for (const control of controls) control.disabled = true;
  try {
    if (action === 'clear' && !(await uiConfirm(`清理插件本地的 ${label}${range}缓存，并暂停同步？不会修改好友关系、群成员身份、聊天记录、身份绑定或白名单。`)))
      return;
    const result = await api(`/api/contacts/cache/${action}`, 'POST', { platform, scope });
    if (!result?.ok) throw new Error(result?.error || '操作未完成');
    contactCachePanelVersion.set(panel, (contactCachePanelVersion.get(panel) || 0) + 1);
    renderContactCacheState(panel, result.paused);
    if (action === 'clear') invalidateContactCacheView(platform, scope);
    if (platform === 'wechat' && typeof loadWechatDiscoveredChats === 'function') {
      // The paged endpoint only reads local data; don't request a full sync.
      void loadWechatDiscoveredChats({ page: 1 });
    }
    if (status) status.textContent = action === 'clear' ? `已清理 ${label}${range}缓存并暂停同步。` : `已恢复 ${label}${range}同步，可手动重新拉取名单。`;
  } catch (error) {
    if (status) status.textContent = `操作失败：${error?.message || '请重试'}`;
  } finally {
    panel.removeAttribute('aria-busy');
    for (const control of controls) control.disabled = false;
  }
}
document.querySelectorAll('[data-contact-cache-action]').forEach((button) => {
  button.addEventListener('click', () => void handleContactCacheAction(button));
});
async function fetchContactsQuietly({ manual = false } = {}) {
  return requestContactCache(manual);
}
function bindUpdateDialog(ui) {
  const { openBtn, notifyOwnerChk } = ui;
  openBtn.addEventListener('click', async () => {
    document.getElementById('lgVolumetric')?.classList?.remove('is-playing');
    if (!ui.updateInProgress) ui.resetUpdateProgress();
    if (ui.cachedLocal) {
      ui.renderLocalInfo(ui.cachedLocal);
    } else if (typeof lastKnownStatus === 'object' && lastKnownStatus?.pluginVersion) {
      ui.renderLocalInfo(lastKnownStatus.pluginVersion, lastKnownStatus.dataDir);
    }
    ui.overlay.classList.add('open');
    if (!ui.cachedLocal) {
      try {
        const st = await api('/api/status');
        if (st?.pluginVersion) ui.renderLocalInfo(st.pluginVersion, st.dataDir);
      } catch {
        globalThis.noteFallback?.('updater-shared:fallback:initPluginSelfUpdater.api');
      }
    }
    if (!ui.updateInProgress) void ui.runUpdateCheck({ silent: false });
  });
  ui.closeBtn.addEventListener('click', () => ui.overlay.classList.remove('open'));
  ui.overlay.addEventListener('click', (ev) => {
    if (ev.target === ui.overlay) ui.overlay.classList.remove('open');
  });
  ui.checkBtn.addEventListener('click', () => {
    if (!ui.updateInProgress) ui.resetUpdateProgress();
    void ui.runUpdateCheck({ silent: false });
  });
  ui.bannerDetailBtn?.addEventListener('click', () => openBtn.click());
  ui.bannerApplyBtn?.addEventListener('click', () => {
    ui.overlay.classList.add('open');
    if (!ui.updateInProgress && ui.remoteBranchAvailable) ui.applyBtn.click();
  });
  ui.bannerDismissBtn?.addEventListener('click', () => {
    if (ui.currentRemoteUpdateKey) ui.saveDismissedUpdateKey(ui.currentRemoteUpdateKey);
    if (ui.bannerEl) ui.bannerEl.hidden = true;
    if (typeof showConsoleToast === 'function') {
      showConsoleToast('已隐藏此版本横幅（右上角更新按钮仍保留提示）');
    }
  });
  notifyOwnerChk?.addEventListener('change', async () => {
    const enabled = Boolean(notifyOwnerChk.checked);
    try {
      const r = await api('/api/system/update-notify-config', 'POST', { notifyOwnerQQ: enabled });
      if (r?.ok && typeof showConsoleToast === 'function') {
        showConsoleToast(enabled ? '📩 已开启新版本 QQ 私聊提醒' : '🔕 已关闭新版本 QQ 私聊提醒');
      }
    } catch {
      globalThis.noteFallback?.('updater-shared:fallback:initPluginSelfUpdater.api');
    }
  });
}
async function waitForBridgeRestart(ui, r, displayPct) {
  // 等待旧子进程退出并由守护器拉起新版桥接进程（校验 bootId 变化）后自动刷新页面，消除前端旧缓存
  const prevBootId = String(r.previousBootId || '').trim();
  let restarted = false;
  for (let i = 0; i < 20; i += 1) {
    await new Promise((res) => setTimeout(res, 1000));
    if (displayPct < 99) {
      displayPct = Math.min(99, displayPct + 1);
      ui.setUpdateProgress(displayPct, '等待新版桥接进程上线…', { state: 'running', step: 'restart' });
    }
    try {
      const verRes = await api('/api/system/version');
      const nextBootId = String(verRes?.bootId || '').trim();
      const isNewProcess = prevBootId && nextBootId ? nextBootId !== prevBootId : i >= 4;
      if (verRes?.ok && verRes.local && isNewProcess) {
        if (verRes.updaterConfig) ui.syncChannelUi(verRes.updaterConfig);
        ui.renderLocalInfo(verRes.local);
        ui.openBtn.classList.remove('has-update');
        ui.badgeDot.hidden = true;
        if (ui.bannerEl) ui.bannerEl.hidden = true;
        ui.btnLabel.textContent = `v${verRes.local.version}${verRes.local.channel === 'beta' ? '·β' : ''}${verRes.local.shortSha ? ' (' + verRes.local.shortSha + ')' : ''}`;
        ui.setUpdateProgress(100, `热重启完成（v${verRes.local.version}），正在刷新界面…`, {
          state: 'done',
          step: 'restart',
        });
        ui.statusMsgEl.textContent = `✅ 热重启完成！当前已运行最新版 v${verRes.local.version} (${verRes.local.shortSha || ''})，正在自动刷新控制台…`;
        showConsoleToast('🎉 插件已完成在线热更新，正在自动刷新界面…');
        const canReloadInPlace = typeof window.__catMcpReloadInPlace === 'function';
        if (!canReloadInPlace) {
          await refresh();
        }
        restarted = true;
        setTimeout(() => {
          if (typeof window.__catMcpReloadInPlace === 'function') {
            Promise.resolve()
              .then(() => window.__catMcpReloadInPlace())
              .catch((reloadErr) => {
                void refresh();
                if (typeof showConsoleToast === 'function') {
                  showConsoleToast('⚠️ 内嵌界面原地刷新失败，后端已升至新版，可重开左侧控制台标签页：' + (reloadErr?.message ?? reloadErr));
                }
              });
            return;
          }
          if (window.__CAT_MCP_APP__) {
            void refresh();
            return;
          }
          try {
            if (/^https?:$/i.test(window.location.protocol)) {
              const nextUrl = new URL(window.location.href);
              nextUrl.searchParams.set('_upd', String(Date.now()));
              window.location.replace(nextUrl.toString());
            } else {
              window.location.reload();
            }
          } catch {
            try {
              window.location.reload();
            } catch {
              globalThis.noteFallback?.('updater-shared:fallback:initPluginSelfUpdater.reload');
            }
          }
        }, 650);
        break;
      }
    } catch {
      globalThis.noteFallback?.('updater-shared:cleanup:initPluginSelfUpdater.remove');
    }
  }
  if (!restarted) {
    ui.setUpdateProgress(99, '新版文件已就绪，请稍候手动刷新确认状态', { state: 'running', step: 'restart' });
  }
}
(function initPluginSelfUpdater() {
  const dialog = new UpdateDialog();
  dialog.bindChannels();
  bindUpdateDialog(dialog);
  dialog.bindActions();
  dialog.watch();
})();
// 按钮点击跳转绑定（包含新插入的向导按钮）
document.querySelectorAll('[data-view]').forEach((button) => {
  if (button.__catViewBound) return;
  button.__catViewBound = true;
  button.addEventListener('click', () => {
    setConsolePage(button.dataset.view, { focus: true, target: button.dataset.target });
  });
});
// 首次加载时若无指定 hash 且尚未完成首次接入，自动展示「机器人接入」向导
// 注意：src/mcp-console-app.js 会将全部 /views/*.js 合并进单个经典 IIFE，跨文件/跨段落被提升函数提前访问的状态必须使用 var 提前初始化，严禁触发 let/const TDZ ReferenceError。
var biliFormLoaded = false;
var biliActiveQrId = '';
var biliQrPollTimer = null;
var pollBusy = false;
var smListReqSeq = 0;
var stickerMgrPage = 1;
var stickerMgrReqSeq = 0;
var stickerMgrLastData = null;
var stickerMgrSelectedIds = new Set();
var stickerMgrQueryTimer = null;
var stickerDataUrlCache = new Map();
var refImagePendingDataUrl = '';
var refImagePendingFileName = '';
var refImageCurrentFilterCat = 'all';
var refImageLastPayload = {
  items: [],
  total: 0,
  enabledCount: 0,
};
var refOutfitSourceRefId = '';
var refOutfitPendingDataUrl = '';
var refOutfitPendingFileName = '';
var refOutfitPreviewPayload = null;
var refImageDataUrlCache = new Map();
var REF_CAT_LABEL_MAP = {
  character: '🧑 人物',
  outfit: '👗 服饰',
  scene: '🏞️ 场景',
  prop: '🎒 道具',
};
setConsolePage(location.hash.slice(1) || 'overview', { updateHash: false });
loadOnboardingConfig().then(() => {
  if (!location.hash && !obAutoRedirectDone) {
    obAutoRedirectDone = true;
    const hasOwnerOrGroup = Boolean(document.getElementById('obOwnerQQ').value.trim()) || Boolean(document.getElementById('obAllowGroups').value.trim());
    if (!hasOwnerOrGroup) {
      // A late setup response must not move the active target between hover and press.
      const openSetup = () => {
        if (!location.hash && !window.__lgNavDragging && currentConsolePage === 'overview') {
          setConsolePage('onboarding', { updateHash: false });
        }
      };
      const hovered = document.querySelector?.('#mainNav .nav-item.active:hover');
      if (hovered) {
        hovered.addEventListener('pointerleave', openSetup, { once: true });
      } else {
        openSetup();
      }
    }
  }
});
async function runPeriodicConsolePoll() {
  if (document.hidden || pollBusy) return;
  pollBusy = true;
  try {
    const tasks = [refresh()];
    if (currentConsolePage === 'overview' && typeof refreshOverviewLivePreview === 'function') {
      tasks.push(refreshOverviewLivePreview());
    }
    if (currentConsolePage === 'overview' || currentConsolePage === 'sessions' || currentConsolePage === 'live') {
      tasks.push(refreshSessions());
    }
    if (currentConsolePage === 'slang' && typeof refreshSlang === 'function') {
      tasks.push(refreshSlang());
    }
    if (currentConsolePage === 'persona') tasks.push(refreshRoles());
    if (currentConsolePage === 'bilibili' && typeof refreshBiliAdmin === 'function') tasks.push(refreshBiliAdmin({ fillForm: false }));
    await Promise.allSettled(tasks);
  } finally {
    pollBusy = false;
  }
}
document.getElementById('refreshRolesBtn')?.addEventListener('click', async () => {
  await refreshRoles({ force: true });
  showConsoleToast('已刷新人格角色卡列表');
});
