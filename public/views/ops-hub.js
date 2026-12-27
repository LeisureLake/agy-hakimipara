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
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const escHtml = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const safeApi = (url, method = 'GET', body = undefined) => {
    if (typeof api === 'function') return api(url, method, body);
    const opts = { method, headers: {} };
    if (body !== undefined) {
      opts.headers['content-type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(url, opts).then((r) => r.json());
  };

  const notify = (msg) => {
    if (typeof showConsoleToast === 'function') showConsoleToast(msg);
  };

  const CAT_LABEL = {
    wake: '唤醒',
    image: '生图',
    voice: '语音',
    task: '任务',
  };
  const OUTCOME_LABEL = {
    blocked: '已拦截',
    degraded: '已降级',
    passed: '已触发',
    error: '失败',
  };

  const fmtTime = (ts) => {
    const d = new Date(Number(ts) || Date.now());
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  };

  function jumpToHint(hint) {
    if (!hint || !hint.view) return;
    if (typeof setConsolePage === 'function') {
      setConsolePage(hint.view);
    }
    if (hint.targetId) {
      setTimeout(() => {
        const el = document.getElementById(hint.targetId);
        if (el) {
          el.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
          el.classList?.add('ops-highlight-pulse');
          setTimeout(() => el.classList?.remove('ops-highlight-pulse'), 1800);
        }
      }, 120);
    }
  }

  // ── 1. 二维码按需懒加载（配合 MCP 单文件瘦身） ──────────────────────
  const lazyAssetLoaded = new Set();
  async function hydrateLazyFeedbackQr() {
    const imgs = document.querySelectorAll('img[data-cat-lazy-asset]');
    for (const img of imgs) {
      const name = img.getAttribute('data-cat-lazy-asset');
      if (!name || lazyAssetLoaded.has(name)) continue;
      lazyAssetLoaded.add(name);
      try {
        const r = await safeApi(`/api/console/asset?name=${encodeURIComponent(name)}`);
        if (r?.ok && r.dataUri) {
          document.querySelectorAll(`img[data-cat-lazy-asset="${name}"]`).forEach((node) => {
            node.src = r.dataUri;
            node.removeAttribute('data-cat-lazy-asset');
          });
        } else {
          lazyAssetLoaded.delete(name);
        }
      } catch {
        lazyAssetLoaded.delete(name);
      }
    }
  }
  document.addEventListener('click', (ev) => {
    if (ev.target?.closest?.('#openFeedbackBtn')) {
      void hydrateLazyFeedbackQr();
    }
  });

  // ── 2. 活跃回合 + 配额栏 + 决策追踪面板（实时围观） ─────────────────
  let activeDecisionCat = '';
  let opsPollTimer = null;

  function renderActiveTurnsAndQuotas(data) {
    const turnsWrap = document.getElementById('liveActiveTurnsWrap');
    const quotaEl = document.getElementById('liveQuotaBadge');
    if (turnsWrap) {
      const turns = Array.isArray(data?.activeTurns) ? data.activeTurns : [];
      if (!turns.length) {
        turnsWrap.innerHTML = '<span class="meta">当前无运行中长任务</span>';
      } else {
        turnsWrap.innerHTML = turns.map((t) => {
          const tag = t.taskType === 'fact_check' ? '求真' : (t.taskType === 'remote_task' ? '派活' : '回复');
          return `<span class="ops-turn-pill"><span class="ops-turn-dot"></span><strong>${escHtml(tag)}</strong> ${escHtml(t.label || t.key)} <small>${Number(t.elapsedSec) || 0}s</small>${t.canAbort ? ` <button type="button" class="ops-turn-abort" data-ops-abort-key="${escHtml(t.key)}" title="中止该回合">×</button>` : ''}</span>`;
        }).join('');
      }
    }
    if (quotaEl && data?.quotas) {
      const img = data.quotas.image || {};
      const imgCap = Number(img.limitHourPerSession) || 0;
      const imgText = imgCap > 0 ? `生图 ${Number(img.usedHour) || 0}/${imgCap}/时` : `生图 ${Number(img.usedHour) || 0}/不限`;
      const vc = data.quotas.voice || {};
      const vcCap = Number(vc.limitHour) || 0;
      const vcText = vcCap > 0 ? `语音上限 ${vcCap}/时` : '语音不限';
      quotaEl.textContent = `${imgText} · ${vcText}`;
    }
  }

  function renderDecisionPanel(data) {
    const countEl = document.getElementById('liveDecisionCount');
    const listEl = document.getElementById('liveDecisionList');
    const summary = data?.summary || {};
    const entries = Array.isArray(data?.entries) ? data.entries : [];
    if (countEl) {
      const alertCnt = (Number(summary.blocked) || 0) + (Number(summary.degraded) || 0) + (Number(summary.error) || 0);
      countEl.textContent = alertCnt > 0 ? String(alertCnt) : '0';
    }
    if (!listEl) return;
    if (!entries.length) {
      listEl.innerHTML = '<div class="meta ops-empty-hint">暂无拦截或降级记录；当群消息被静音/沉默判官拦截、生图触发限流或语音超时降级时，会自动记录在这里。</div>';
      return;
    }
    listEl.innerHTML = entries.map((e, idx) => {
      const cat = CAT_LABEL[e.category] || e.category;
      const out = OUTCOME_LABEL[e.outcome] || e.outcome;
      const outCls = `is-${e.outcome || 'blocked'}`;
      const hintBtn = e.actionHint?.label
        ? `<button type="button" class="small ops-jump-btn" data-ops-hint-idx="${idx}">${escHtml(e.actionHint.label)} →</button>`
        : '';
      return `<div class="ops-decision-row ${outCls}">
        <div class="ops-decision-main">
          <span class="ops-decision-time">${fmtTime(e.ts)}</span>
          <span class="ops-pill ${outCls}">${escHtml(cat)} · ${escHtml(out)}</span>
          ${e.key ? `<span class="ops-decision-key">${escHtml(e.key)}</span>` : ''}
          <span class="ops-decision-reason">${escHtml(e.reason || e.stage || '未知原因')}</span>
        </div>
        <div class="ops-decision-side">${hintBtn}</div>
      </div>`;
    }).join('');
    listEl._lastEntries = entries;
  }

  async function refreshLiveOpsBar({ includeDecisions = true } = {}) {
    try {
      const tasks = [safeApi('/api/ops/active-turns-and-quotas')];
      if (includeDecisions) {
        const qs = activeDecisionCat ? `?category=${encodeURIComponent(activeDecisionCat)}&limit=30` : '?limit=30';
        tasks.push(safeApi(`/api/ops/decisions${qs}`));
      }
      const [opsRes, decRes] = await Promise.allSettled(tasks);
      if (opsRes.status === 'fulfilled' && opsRes.value?.ok) {
        renderActiveTurnsAndQuotas(opsRes.value);
      }
      if (includeDecisions && decRes?.status === 'fulfilled' && decRes.value?.ok) {
        renderDecisionPanel(decRes.value);
      }
    } catch {}
  }

  document.getElementById('liveDecisionToggleBtn')?.addEventListener('click', () => {
    const panel = document.getElementById('liveDecisionPanel');
    if (!panel) return;
    panel.hidden = !panel.hidden;
    if (!panel.hidden) void refreshLiveOpsBar({ includeDecisions: true });
  });
  document.getElementById('liveDecisionRefreshBtn')?.addEventListener('click', () => {
    void refreshLiveOpsBar({ includeDecisions: true });
  });
  document.getElementById('liveDecisionClearBtn')?.addEventListener('click', async () => {
    const r = await safeApi('/api/ops/decisions/clear', 'POST', {});
    if (r?.ok) {
      notify('已清空决策追踪记录');
      void refreshLiveOpsBar({ includeDecisions: true });
    }
  });
  document.getElementById('liveQuotaResetBtn')?.addEventListener('click', async () => {
    const r = await safeApi('/api/ops/quotas/reset', 'POST', { scope: 'all' });
    if (r?.ok) {
      notify(`✅ 已清零内存发送限流冷却（重置 ${Number(r.clearedImage) || 0} 个会话）`);
      void refreshLiveOpsBar({ includeDecisions: false });
    } else {
      notify('❌ 清零失败：' + (r?.error || '未知错误'));
    }
  });
  document.getElementById('liveDecisionFilters')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-ops-cat]');
    if (!btn) return;
    activeDecisionCat = btn.dataset.opsCat || '';
    document.querySelectorAll('#liveDecisionFilters button[data-ops-cat]').forEach((b) => {
      b.classList.toggle('is-active', b === btn);
    });
    void refreshLiveOpsBar({ includeDecisions: true });
  });
  document.getElementById('liveDecisionList')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-ops-hint-idx]');
    if (!btn) return;
    const listEl = document.getElementById('liveDecisionList');
    const entry = listEl?._lastEntries?.[Number(btn.dataset.opsHintIdx)];
    if (entry?.actionHint) jumpToHint(entry.actionHint);
  });
  document.getElementById('liveActiveTurnsWrap')?.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button[data-ops-abort-key]');
    if (!btn) return;
    const key = btn.dataset.opsAbortKey;
    if (!key) return;
    btn.disabled = true;
    try {
      const r = await safeApi('/api/live/abort', 'POST', { key });
      notify(r?.ok ? `已中止 ${key} 当前回合` : `中止失败：${r?.error || '未知错误'}`);
      void refreshLiveOpsBar({ includeDecisions: false });
    } catch (err) {
      notify('中止失败：' + (err?.message ?? err));
    } finally {
      btn.disabled = false;
    }
  });

  // ── 3. 单群 / 单好友一页式工作台抽屉增强 ────────────────────────────
  let lastDrawerKey = '';
  async function loadSessionWorkspaceIntoDrawer(key) {
    if (!key) return;
    const styleEl = document.getElementById('sdGroupStyleSummary');
    const memEl = document.getElementById('sdMemoryFacts');
    const decEl = document.getElementById('sdDecisionList');
    const modelSel = document.getElementById('sdModelSelect');
    const flagEl = document.getElementById('sdFeatureFlagsSummary');
    try {
      const r = await safeApi(`/api/ops/session-workspace?key=${encodeURIComponent(key)}`);
      if (!r?.ok) return;
      if (modelSel) {
        modelSel.replaceChildren();
        const defOpt = document.createElement('option');
        defOpt.value = '';
        defOpt.textContent = `跟随全局默认${r.globalModel ? ` (${r.globalModel})` : ''}`;
        modelSel.appendChild(defOpt);
        const catalogSel = document.getElementById('modelSelect');
        const seen = new Set();
        if (catalogSel?.options) {
          for (const opt of catalogSel.options) {
            if (!opt.value || seen.has(opt.value)) continue;
            seen.add(opt.value);
            const o = document.createElement('option');
            o.value = opt.value;
            o.textContent = opt.textContent || opt.value;
            modelSel.appendChild(o);
          }
        }
        const curModel = r.modelOverride?.model || '';
        if (curModel && !seen.has(curModel)) {
          const o = document.createElement('option');
          o.value = curModel;
          o.textContent = curModel;
          modelSel.appendChild(o);
        }
        modelSel.value = curModel;
      }
      if (styleEl) {
        const gs = r.groupStyleSummary || { count: 0, sampleRules: [] };
        styleEl.textContent = gs.count > 0
          ? `已启用 ${gs.count} 条画风规则：${gs.sampleRules.join('；')}`
          : '暂无分群专属画风规则';
      }
      if (memEl) {
        const ms = r.memorySummary || { factsCount: 0, recentFacts: [] };
        if (!ms.recentFacts?.length) {
          memEl.innerHTML = '<span class="meta">暂无该会话长期记忆条目</span>';
        } else {
          memEl.innerHTML = ms.recentFacts.map((f) => `<div class="ops-mini-fact">• ${escHtml(f)}</div>`).join('');
        }
      }
      if (flagEl && r.featureFlags) {
        const f = r.featureFlags;
        flagEl.textContent = `语音:${f.ttsEnabled ? '开' : '关'} · 生图:${f.imageToolEnabled ? '开' : '关'} · 复读:${f.repeatChainEnabled ? (f.repeatChainAllowInAtOnly ? '仅@群亦开' : '开') : '关'} · 桌游:${f.tabletopEnabled ? '开' : '关'}`;
      }
      if (decEl) {
        const list = Array.isArray(r.recentDecisions) ? r.recentDecisions : [];
        if (!list.length) {
          decEl.innerHTML = '<span class="meta">近期无拦截或降级记录</span>';
        } else {
          decEl.innerHTML = list.map((e) => `<div class="ops-mini-dec is-${escHtml(e.outcome)}"><span>${fmtTime(e.ts)}</span> <strong>[${escHtml(CAT_LABEL[e.category] || e.category)}·${escHtml(OUTCOME_LABEL[e.outcome] || e.outcome)}]</strong> ${escHtml(e.reason || e.stage)}</div>`).join('');
        }
      }
    } catch {}
  }

  document.getElementById('sdModelSelect')?.addEventListener('change', async function () {
    const key = lastDrawerKey || (typeof activeSessionDrawerKey !== 'undefined' ? activeSessionDrawerKey : '');
    if (!key) return;
    const model = this.value;
    try {
      const r = await safeApi('/api/engine/session-model', 'POST', model ? { key, model } : { key, inherit: true });
      const msgEl = document.getElementById('sdRoleMsg');
      if (r?.ok) {
        if (msgEl) msgEl.textContent = model ? `✅ 专属模型已设为 ${model}` : '✅ 已恢复跟随全局模型';
        notify(model ? `已保存 ${key} 专属模型` : `已恢复 ${key} 全局模型`);
      } else if (msgEl) {
        msgEl.textContent = `❌ 保存失败：${r?.error || '未知错误'}`;
      }
    } catch (err) {
      notify('❌ 模型覆写失败：' + (err?.message ?? err));
    }
  });

  document.getElementById('sdJumpStyleBtn')?.addEventListener('click', () => {
    if (typeof closeSessionDetailDrawer === 'function') closeSessionDetailDrawer();
    jumpToHint({ view: 'persona', targetId: 'section-group-styles' });
  });
  document.getElementById('sdJumpMemoryBtn')?.addEventListener('click', () => {
    if (typeof closeSessionDetailDrawer === 'function') closeSessionDetailDrawer();
    jumpToHint({ view: 'memory' });
  });

  // 监听会话抽屉开启：从 #sdSub 文本或全局变量捕获当前会话 key 并聚合拉取单群上下文
  const drawerEl = document.getElementById('sessionDetailDrawer');
  if (drawerEl && typeof MutationObserver !== 'undefined') {
    const obs = new MutationObserver(() => {
      if (drawerEl.hidden || !drawerEl.classList.contains('is-open')) return;
      const subText = String(document.getElementById('sdSub')?.textContent || '').trim();
      const key = subText.split('·')[0].trim();
      if (key && key !== '—') {
        lastDrawerKey = key;
        void loadSessionWorkspaceIntoDrawer(key);
      }
    });
    obs.observe(drawerEl, { attributes: true, attributeFilter: ['class', 'hidden'] });
  }

  // 允许在「实时围观」活跃会话芯片上右键/双击直接打开单群一页式抽屉
  document.getElementById('liveSessionChips')?.addEventListener('dblclick', (ev) => {
    const btn = ev.target.closest('button.live-session-chip');
    if (!btn || typeof openSessionDetailDrawer !== 'function') return;
    const title = String(btn.getAttribute('title') || '');
    const m = title.match(/(?:qq|wechat|telegram|discord):(?:group|private):[a-z0-9_@.-]+/i);
    if (m?.[0]) void openSessionDetailDrawer(m[0]);
  });

  // ── 4. 设置与维护页：配置快照回滚与脱敏换机迁移包 ────────────────────
  async function loadConfigSnapshots() {
    const wrap = document.getElementById('opsSnapshotList');
    if (!wrap) return;
    try {
      const r = await safeApi('/api/ops/config-snapshots');
      const list = Array.isArray(r?.snapshots) ? r.snapshots : [];
      if (!list.length) {
        wrap.innerHTML = '<div class="meta">暂无自动快照；每次在控制台保存配置前会自动留存最近 5 份。</div>';
        return;
      }
      wrap.innerHTML = list.map((s) => {
        const dt = new Date(Number(s.createdAt) || Date.now()).toLocaleString('zh-CN', { hour12: false });
        const sum = s.summary || {};
        const desc = `白名单群 ${Number(sum.allowGroupsCount) || 0} · 模型 ${escHtml(sum.model || '默认')} · 角色 ${escHtml(sum.role || '默认')}`;
        return `<div class="ops-snap-row">
          <div>
            <strong>${escHtml(dt)}</strong> <span class="ops-pill">${escHtml(s.reason || 'auto')}</span>
            <div class="meta">${desc} · ${(Number(s.bytes) / 1024).toFixed(1)} KB</div>
          </div>
          <button type="button" class="small" data-ops-restore-id="${escHtml(s.id)}">一键回滚</button>
        </div>`;
      }).join('');
    } catch {
      wrap.innerHTML = '<div class="meta err">读取快照失败</div>';
    }
  }

  document.getElementById('opsSnapshotRefreshBtn')?.addEventListener('click', () => {
    void loadConfigSnapshots();
  });
  document.getElementById('opsSnapshotList')?.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button[data-ops-restore-id]');
    if (!btn) return;
    const id = btn.dataset.opsRestoreId;
    if (!id) return;
    if (!window.confirm('确认回滚 config.json 到该历史快照？（系统会先自动备份当前配置）')) return;
    btn.disabled = true;
    const msgEl = document.getElementById('opsMigrationMsg');
    try {
      const r = await safeApi('/api/ops/config-snapshots/restore', 'POST', { id });
      if (r?.ok) {
        if (msgEl) msgEl.textContent = `✅ 已回滚至快照 ${id}，建议刷新相关页面查看最新配置`;
        notify('✅ 配置已回滚到历史快照');
        void loadConfigSnapshots();
      } else if (msgEl) {
        msgEl.textContent = `❌ 回滚失败：${r?.error || '未知错误'}`;
      }
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('opsMigrationExportBtn')?.addEventListener('click', async () => {
    const includeSecrets = document.getElementById('opsMigIncludeSecrets')?.checked === true;
    const includeRoles = document.getElementById('opsMigIncludeRoles')?.checked !== false;
    const includeSlang = document.getElementById('opsMigIncludeSlang')?.checked !== false;
    const msgEl = document.getElementById('opsMigrationMsg');
    try {
      const r = await safeApi('/api/ops/migration/export', 'POST', { includeSecrets, includeRoles, includeSlang });
      if (!r?.ok || !r.bundle) throw new Error(r?.error || '导出失败');
      const jsonStr = JSON.stringify(r.bundle, null, 2);
      const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `agy-hakimipara-migration-${stamp}${includeSecrets ? '-with-secrets' : '-safe'}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      const strippedCnt = Array.isArray(r.bundle.strippedFields) ? r.bundle.strippedFields.length : 0;
      if (msgEl) msgEl.textContent = `✅ 已导出迁移包（已自动剥离 ${strippedCnt} 项${includeSecrets ? '本机路径' : '敏感密钥/本机路径'}）`;
      notify('✅ 迁移包已导出');
    } catch (err) {
      if (msgEl) msgEl.textContent = `❌ 导出失败：${err?.message ?? err}`;
    }
  });

  document.getElementById('opsMigrationImportFile')?.addEventListener('change', async function () {
    const file = this.files?.[0];
    if (!file) return;
    const msgEl = document.getElementById('opsMigrationMsg');
    try {
      const text = await file.text();
      const bundle = JSON.parse(text);
      const r = await safeApi('/api/ops/migration/import', 'POST', {
        bundle,
        applyConfig: true,
        applyRoles: true,
        applySlang: true,
        mergeSecretsFromCurrent: true,
      });
      if (!r?.ok) throw new Error(r?.error || '导入失败');
      if (msgEl) msgEl.textContent = `✅ 导入完成（已保留本机密钥与路径 · 角色卡 ${r.appliedRoles || 0} 份 · 黑话${r.appliedSlang ? '已更新' : '未变'}）`;
      notify('✅ 迁移包导入成功');
      void loadConfigSnapshots();
    } catch (err) {
      if (msgEl) msgEl.textContent = `❌ 导入失败：${err?.message ?? err}`;
    } finally {
      this.value = '';
    }
  });

  // 启动轻量化轮询（仅在停留在「实时围观」页时刷新活跃回合与配额）
  function startOpsLoop() {
    if (opsPollTimer) clearInterval(opsPollTimer);
    opsPollTimer = setInterval(() => {
      const liveSec = document.getElementById('section-live');
      if (liveSec && !liveSec.hidden && liveSec.offsetParent !== null) {
        const panel = document.getElementById('liveDecisionPanel');
        void refreshLiveOpsBar({ includeDecisions: Boolean(panel && !panel.hidden) });
      }
    }, 4000);
  }
  startOpsLoop();
  setTimeout(() => {
    void refreshLiveOpsBar({ includeDecisions: true });
    void loadConfigSnapshots();
  }, 800);

  window.__hakimiOpsHub = {
    refreshLiveOpsBar,
    loadConfigSnapshots,
    loadSessionWorkspaceIntoDrawer,
  };

  // ── 5. Mac App Store 插件详情右侧抽屉（从 market.js 抽离，保持主模块轻量） ──
  let activeMktDetailId = '';
  let mktDetailHideTimer = null;
  let mktFullDetailId = '';
  let mktSavedScrollY = 0;

  // 包内图片使用控制台的鉴权与分块传输，避免把令牌或文件路径拼入 img.src。
  const marketImageRequests = new Map();
  const marketImageLoading = new WeakMap();
  function loadMarketImage(img) {
    const existing = marketImageLoading.get(img);
    if (existing) return existing;
    const url = img.dataset.mktPreview;
    if (!url || !MARKET_LOCAL_IMAGE.test(url)) return Promise.resolve();
    delete img.dataset.mktPreview;
    const task = (async () => {
      try {
        let pending = marketImageRequests.get(url);
        if (!pending) {
          pending = window.__catFetchChunkedImageDataUrl(url).finally(() => marketImageRequests.delete(url));
          marketImageRequests.set(url, pending);
        }
        const result = await pending;
        if (!img.isConnected) return;
        if (result?.ok && /^data:image\/(?:png|jpeg|webp|gif);base64,/.test(result.dataUrl)) {
          img.src = result.dataUrl;
          return;
        }
      } catch {}
      if (img.isConnected) img.dataset.mktPreview = url;
      if (img.classList?.contains?.('market-custom-icon-img')) img.remove();
    })().finally(() => marketImageLoading.delete(img));
    marketImageLoading.set(img, task);
    return task;
  }

  window.__catLoadMarketImages = (root) => {
    root.__marketImageObserver?.disconnect();
    const images = root.querySelectorAll?.('img[data-mkt-preview]');
    if (!images?.length) return;
    if (typeof IntersectionObserver !== 'function') {
      images.forEach(loadMarketImage);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        void loadMarketImage(entry.target);
      }
    }, { rootMargin: '160px' });
    root.__marketImageObserver = observer;
    images.forEach((img) => observer.observe(img));
  };

  // 自定义图标解码或网络失败时移除图片，显示旁边已有的内置 SVG。
  document.addEventListener('error', (event) => {
    if (event.target?.matches?.('img.market-custom-icon-img')) event.target.remove();
  }, true);

  const MARKET_ZOOMABLE_SRC = /^(?:https:\/\/|data:image\/(?:png|jpeg|webp|gif);base64,)/i;
  let mktLightboxReturnFocus = null;
  let mktLightboxOpenSeq = 0;

  function ensureMktImageLightboxDom() {
    if (!document.body) return null;
    let box = document.getElementById('marketImageLightbox');
    if (box) return box;
    box = document.createElement('div');
    box.id = 'marketImageLightbox';
    box.className = 'market-img-lightbox';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', '预览大图');
    box.hidden = true;
    box.innerHTML = '<button type="button" class="market-img-lightbox-close" id="mktLightboxCloseBtn" aria-label="关闭大图预览" title="关闭 (Esc)"><svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button><figure class="market-img-lightbox-stage"><img id="mktLightboxImg" class="market-img-lightbox-img" alt="" referrerpolicy="no-referrer"><figcaption class="market-img-lightbox-bar"><span id="mktLightboxCaption">预览大图</span><span class="market-img-lightbox-hint">点击空白处或按 Esc 关闭</span></figcaption></figure>';
    document.body.appendChild(box);
    box.addEventListener('click', (ev) => {
      if (ev.target === box || ev.target?.closest?.('#mktLightboxCloseBtn') || ev.target?.id === 'mktLightboxImg') {
        closeMarketImageLightbox();
      }
    });
    return box;
  }

  function isMarketLightboxOpen() {
    const box = document.getElementById('marketImageLightbox');
    return Boolean(box && !box.hidden);
  }

  function closeMarketImageLightbox() {
    mktLightboxOpenSeq += 1;
    const box = document.getElementById('marketImageLightbox');
    if (!box || box.hidden) return;
    box.classList.remove('is-open');
    box.hidden = true;
    const img = box.querySelector('#mktLightboxImg');
    if (img) img.removeAttribute?.('src');
    const prev = mktLightboxReturnFocus;
    mktLightboxReturnFocus = null;
    if (prev && prev.isConnected) prev.focus?.();
  }
  window.__catCloseMarketLightbox = closeMarketImageLightbox;

  async function openMarketImageLightbox(zoomEl) {
    if (!zoomEl) return;
    const img = zoomEl.tagName === 'IMG' ? zoomEl : zoomEl.querySelector?.('img');
    if (!img) return;
    const seq = ++mktLightboxOpenSeq;
    const inflight = marketImageLoading.get(img);
    if (inflight) {
      await inflight;
    } else if (!img.getAttribute?.('src') && !img.src && img.dataset?.mktPreview) {
      await loadMarketImage(img);
    }
    const marketSection = document.getElementById('section-market');
    if (seq !== mktLightboxOpenSeq || img.isConnected === false || (marketSection?.hidden && !activeMktDetailId)) return;
    const src = String(img.currentSrc || img.getAttribute?.('src') || img.src || '').trim();
    if (!MARKET_ZOOMABLE_SRC.test(src)) return;
    const box = ensureMktImageLightboxDom();
    if (!box) return;
    const fullImg = box.querySelector('#mktLightboxImg');
    const caption = box.querySelector('#mktLightboxCaption');
    const alt = String(img.getAttribute?.('alt') || img.alt || '预览大图').trim();
    if (fullImg) {
      fullImg.src = src;
      fullImg.alt = alt;
    }
    if (caption) caption.textContent = alt;
    mktLightboxReturnFocus = zoomEl;
    box.hidden = false;
    box.classList.add('is-open');
    box.querySelector('#mktLightboxCloseBtn')?.focus?.();
  }

  function handleMktZoomKeydown(ev) {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const zoomEl = ev.target?.closest?.('[data-mkt-zoomable]');
    if (!zoomEl) return;
    ev.preventDefault?.();
    void openMarketImageLightbox(zoomEl);
  }

  function closeMktFullDetailPage() {
    closeMarketImageLightbox();
    if (!mktFullDetailId) return;
    mktFullDetailId = '';
    const page = document.getElementById('marketDetailPage');
    const body = document.getElementById('marketBody');
    const head = document.querySelector('#section-market > .market-page-head');
    if (page) {
      page.classList.remove('is-open');
      page.hidden = true;
    }
    if (body) body.hidden = false;
    if (head) head.hidden = false;
    if (typeof window !== 'undefined' && mktSavedScrollY > 0) {
      const y = mktSavedScrollY;
      mktSavedScrollY = 0;
      requestAnimationFrame(() => window.scrollTo?.({ top: y, behavior: 'instant' }));
    }
  }

  function closeMktDetailDrawer() {
    closeMarketImageLightbox();
    activeMktDetailId = '';
    const drawer = document.getElementById('marketDetailDrawer');
    const backdrop = document.getElementById('marketDetailBackdrop');
    if (!drawer) return;
    drawer.classList.remove('is-open');
    backdrop?.classList.remove('is-open');
    clearTimeout(mktDetailHideTimer);
    mktDetailHideTimer = setTimeout(() => {
      if (!activeMktDetailId && drawer) drawer.hidden = true;
    }, 240);
  }

  function marketMenuCommands(item) {
    return Array.isArray(item?.menuCommands)
      ? item.menuCommands.filter((entry) => typeof entry?.cmd === 'string' && entry.cmd.trim()).slice(0, 12)
      : [];
  }

  // 只解析用法后缀。指令本身可能含 /、竖线或括号，方括号内也可以嵌套枚举和说明。
  function marketTriggerText(cmd, suffix) {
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
      if (!closers.length && '|｜(（'.includes(ch)) break;
      if (!closers.length && ch === '-' && /\s/.test(suffix[i - 1]) && /\s/.test(suffix[i + 1])) break;
      if (!closers.length && ch === '/') {
        // 「 / 」和「[选项]/别名」分隔用法，<成功>/<失败>、1/2 等参数要原样保留。
        const prev = suffix[i - 1] || '', next = suffix[i + 1] || '';
        if (/\s/.test(prev) && /\s/.test(next)) break;
        if ((i === 0 || prev === ']') && /[\p{L}\p{N}_]/u.test(next)) break;
        // 缩短 [甲]/[乙] 时，连接符也随可选参数一起移除。
        if (prev === ']' || next === '[') {
          full += ch;
          continue;
        }
      }
      if (pairs[ch]) {
        if (!closers.length && ch === '<') requiredStart = i;
        closers.push(pairs[ch]);
      } else if ('])）>'.includes(ch)) {
        if (!closers.length) return cmd;
        if (closers.pop() !== ch) return shortTrigger();
        // 只把完整闭合的顶层尖括号参数计入短形式，内部枚举整体保留。
        if (!closers.length && requiredStart >= 0) {
          required += suffix.slice(requiredStart, i + 1);
          requiredStart = -1;
        }
      } else if (!closers.length) required += ch;
      full += ch;
    }
    const first = cmd + full.trimEnd();
    return !closers.length && first.length <= 16 ? first : shortTrigger();
  }

  function extractMarketTriggerInfo(item, commands = marketMenuCommands(item)) {
    const entry = commands.find((c) => !c.ownerOnly) || commands[0];
    if (entry) {
      const cmd = entry.cmd.trim();
      const usage = typeof entry.usage === 'string' ? entry.usage.trim() : '';
      const display = usage.startsWith(cmd) ? marketTriggerText(cmd, usage.slice(cmd.length)) : cmd;
      return { cmd: display, usage, mode: 'chat', ownerOnly: Boolean(entry.ownerOnly), isSlash: /^[/!]/.test(cmd) };
    }
    const desc = String(item?.description || '');
    const cmdMatch = desc.match(/(?:^|[\s（(「『，,、])(\/[\u4e00-\u9fa5a-zA-Z0-9_-]{1,12}|\.[\u4e00-\u9fa5a-zA-Z0-9_-]{1,10})/);
    const kwMatch = desc.match(/[「『]([\u4e00-\u9fa5a-zA-Z0-9_/\s]{2,10})[」』]/);
    const cmd = cmdMatch?.[1] || kwMatch?.[1]?.trim();
    if (cmd) return { cmd, mode: 'chat', isSlash: /^[/!]/.test(cmd) };
    return { cmd: '', mode: item?.capsuleLabel ? 'panel' : 'auto' };
  }

  function renderMarketPreview(item, { commands, trigger, tone, tags, isZeroToken }) {
    const screenshots = Array.isArray(item.screenshots) ? item.screenshots.filter(isMarketPreviewImage).slice(0, 4) : [];
    const chat = [];
    for (const msg of Array.isArray(item.previewChat) ? item.previewChat : []) {
      if (msg?.role !== 'user' && msg?.role !== 'bot') continue;
      const text = typeof msg.text === 'string' ? msg.text.trim() : '';
      const image = isMarketPreviewImage(msg.image) ? msg.image : '';
      if (text || image) chat.push({ role: msg.role, sender: msg.sender, text, image });
      if (chat.length === 6) break;
    }
    if (!chat.length && !screenshots.length) {
      const name = item.name || item.id;
      const description = String(item.description || '安装后即可在控制台或群聊中使用。');
      const prompt = trigger.cmd
        ? (trigger.isSlash || trigger.ownerOnly ? trigger.cmd : `@哈基米 ${trigger.cmd}`)
        : `开启「${name}」试试看`;
      chat.push(
        { role: 'user', sender: trigger.ownerOnly ? '管理员' : '群友', text: prompt },
        { role: 'bot', text: `已响应「${name}」：${description.slice(0, 88)}${description.length > 88 ? '…' : ''}` },
      );
    }

    const cards = [];
    if (chat.length) {
      const bubbles = chat.map(({ role, sender, text, image }) => {
        const label = (typeof sender === 'string' && sender.trim()) || (role === 'user' ? '群友' : '哈基米');
        const picture = image
          ? `<img class="market-pv-chat-img" loading="lazy" ${marketImageAttribute(image, escHtml)} alt="${escHtml(label)}发送的图片" referrerpolicy="no-referrer" data-mkt-zoomable="1" title="点击查看大图" role="button" tabindex="0">`
          : '';
        return `<div class="market-pv-bubble is-${role}"><span class="market-pv-sender">${escHtml(label)}</span><div class="market-pv-msg">${escHtml(text)}${picture}</div></div>`;
      }).join('');
      cards.push(`<div class="market-preview-card is-chat" data-mkt-tone="${tone}">
        <div class="market-pv-chrome"><span class="market-pv-dots"><i></i><i></i><i></i></span><span class="market-pv-title">群聊 / 私聊触发预览</span></div>
        <div class="market-pv-chat-stage">${bubbles}</div>
      </div>`);
    }
    screenshots.forEach((src, i) => {
      cards.push(`<div class="market-preview-shot" data-mkt-zoomable="1" title="点击查看大图" role="button" tabindex="0"><img ${marketImageAttribute(src, escHtml)} alt="${escHtml(item.name)} 预览 ${i + 1}" loading="lazy" referrerpolicy="no-referrer"></div>`);
    });

    const tagChips = (tags.length ? tags.slice(0, 5) : [item.moduleLabel || '扩展插件', isZeroToken ? '0-Token' : '一键即用'])
      .map((t) => `<span class="market-pv-tag">${escHtml(t)}</span>`).join('');
    const commandRows = commands.slice(0, 5).map(({ cmd, usage, desc, ownerOnly }) => {
      const hint = typeof usage === 'string' ? usage.trim() : '';
      const example = hint && !hint.startsWith(cmd) ? `${cmd} · ${hint}` : hint || cmd;
      return `<li><code>${escHtml(example)}</code>${ownerOnly ? '<span class="market-pv-tag">仅管理员</span>' : ''}${desc ? `<span class="market-pv-command-desc">${escHtml(desc)}</span>` : ''}</li>`;
    }).join('');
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

  function ensureMktDetailDrawerDom() {
    if (!document.body) return null;
    let drawer = document.getElementById('marketDetailDrawer');
    let backdrop = document.getElementById('marketDetailBackdrop');
    if (drawer && backdrop) return { drawer, backdrop };
    backdrop = document.createElement('div');
    backdrop.id = 'marketDetailBackdrop';
    backdrop.className = 'sess-drawer-backdrop';
    backdrop.addEventListener('click', closeMktDetailDrawer);
    drawer = document.createElement('aside');
    drawer.id = 'marketDetailDrawer';
    drawer.className = 'sess-drawer market-detail-drawer is-wide';
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-modal', 'true');
    drawer.setAttribute('aria-labelledby', 'mktDetailTitle');
    drawer.hidden = true;
    drawer.innerHTML = '<div class="sess-drawer-head"><div style="min-width:0;flex:1"><h3 id="mktDetailTitle" style="margin:0 0 2px;font-size:16px">插件详情</h3><div class="meta" id="mktDetailSub">—</div></div><div class="market-drawer-head-ops"><button type="button" class="small market-drawer-expand-btn" id="mktDetailExpandBtn" title="展开为全宽详情大屏"><svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg><span>全屏查看</span></button><button type="button" class="icon-button sess-drawer-close" id="mktDetailCloseBtn" aria-label="关闭插件详情"><svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button></div></div><div class="sess-drawer-body" id="mktDetailBody"></div>';
    document.body.append(backdrop, drawer);
    drawer.querySelector('#mktDetailCloseBtn')?.addEventListener('click', closeMktDetailDrawer);
    drawer.querySelector('#mktDetailExpandBtn')?.addEventListener('click', () => {
      const targetId = activeMktDetailId;
      const isLoc = drawer.dataset.mktIsLocal === '1';
      if (targetId) openMktFullDetailPage(targetId, { isLocal: isLoc });
    });

    drawer.addEventListener('click', (ev) => {
      const target = ev?.target;
      if (!target) return;
      const zoomEl = target.closest?.('[data-mkt-zoomable]');
      if (zoomEl) {
        void openMarketImageLightbox(zoomEl);
        return;
      }
      if (target.closest?.('[data-mkt-expand-full]')) {
        const targetId = activeMktDetailId;
        const isLoc = drawer.dataset.mktIsLocal === '1';
        if (targetId) openMktFullDetailPage(targetId, { isLocal: isLoc });
        return;
      }
      const copyEl = target.closest?.('[data-mkt-copy-cmd]');
      if (copyEl?.dataset?.mktCopyCmd) {
        const txt = copyEl.dataset.mktCopyCmd;
        if (navigator?.clipboard?.writeText) {
          void navigator.clipboard.writeText(txt).then(() => notify(`已复制触发词：${txt}`)).catch(() => notify(`触发词：${txt}`));
        } else {
          notify(`触发词：${txt}`);
        }
        return;
      }
      const related = target.closest?.('[data-mkt-jump-detail]');
      if (related?.dataset?.mktJumpDetail) {
        window.__catOpenMarketDetailDrawer?.(related.dataset.mktJumpDetail);
        return;
      }
      const actBtn = target.closest?.('[data-mkt-install],[data-mkt-open-capsule],[data-mkt-toggle],[data-mkt-publish],[data-mkt-remove-local]');
      if (!actBtn) return;
      if (actBtn.dataset.mktOpenCapsule && typeof setConsolePage === 'function') {
        closeMktDetailDrawer();
        setConsolePage(actBtn.dataset.mktOpenCapsule, { focus: true });
        return;
      }
      if (actBtn.dataset.mktInstall && typeof installMarketExtension === 'function') {
        void installMarketExtension(actBtn.dataset.mktInstall).then(() => {
          if (activeMktDetailId) window.__catOpenMarketDetailDrawer?.(activeMktDetailId);
        });
        return;
      }
      if (actBtn.dataset.mktPublish && typeof openModPublishModal === 'function') {
        closeMktDetailDrawer();
        void openModPublishModal(actBtn.dataset.mktPublish);
        return;
      }
      if (actBtn.dataset.mktRemoveLocal && typeof uninstallMarketExtension === 'function') {
        closeMktDetailDrawer();
        void uninstallMarketExtension(actBtn.dataset.mktRemoveLocal, { allowLocal: true });
        return;
      }
      if (actBtn.dataset.mktToggle) {
        const id = actBtn.dataset.mktToggle;
        const enabled = actBtn.dataset.next === '1';
        actBtn.disabled = true;
        void safeApi('/api/extensions/toggle', 'POST', { id, enabled }).then(async (r) => {
          if (r?.ok) {
            if (typeof refreshAfterMarketChange === 'function') await refreshAfterMarketChange(r, [id]);
            notify(`扩展 ${id} 已${enabled ? '启用' : '停用'}`);
            if (activeMktDetailId === id) window.__catOpenMarketDetailDrawer?.(id);
          } else {
            notify(`❌ 操作失败：${r?.error || '未知错误'}`);
          }
        }).finally(() => { actBtn.disabled = false; });
      }
    });

    drawer.addEventListener('keydown', handleMktZoomKeydown);

    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Tab' && isMarketLightboxOpen()) {
        ev.preventDefault?.();
        document.getElementById('marketImageLightbox')?.querySelector?.('#mktLightboxCloseBtn')?.focus?.();
        return;
      }
      if (ev.key === 'Escape') {
        if (isMarketLightboxOpen()) closeMarketImageLightbox();
        else if (activeMktDetailId) closeMktDetailDrawer();
        else if (mktFullDetailId) closeMktFullDetailPage();
      }
    });
    return { drawer, backdrop };
  }

  function ensureMktFullPageDom() {
    const section = document.getElementById('section-market');
    if (!section) return null;
    let page = document.getElementById('marketDetailPage');
    if (page) return page;
    page = document.createElement('div');
    page.id = 'marketDetailPage';
    page.className = 'market-detail-page';
    page.hidden = true;
    section.appendChild(page);
    page.addEventListener('click', (ev) => {
      const target = ev?.target;
      if (!target) return;
      const zoomEl = target.closest?.('[data-mkt-zoomable]');
      if (zoomEl) {
        void openMarketImageLightbox(zoomEl);
        return;
      }
      if (target.closest?.('[data-mkt-detail-back]')) {
        closeMktFullDetailPage();
        return;
      }
      const copyEl = target.closest?.('[data-mkt-copy-cmd]');
      if (copyEl?.dataset?.mktCopyCmd) {
        const txt = copyEl.dataset.mktCopyCmd;
        if (navigator?.clipboard?.writeText) {
          void navigator.clipboard.writeText(txt).then(() => notify(`已复制触发词：${txt}`)).catch(() => notify(`触发词：${txt}`));
        } else {
          notify(`触发词：${txt}`);
        }
        return;
      }
      const related = target.closest?.('[data-mkt-jump-detail]');
      if (related?.dataset?.mktJumpDetail) {
        openMktFullDetailPage(related.dataset.mktJumpDetail);
        return;
      }
      const actBtn = target.closest?.('[data-mkt-install],[data-mkt-open-capsule],[data-mkt-toggle],[data-mkt-publish],[data-mkt-remove-local]');
      if (!actBtn) return;
      if (actBtn.dataset.mktOpenCapsule && typeof setConsolePage === 'function') {
        closeMktFullDetailPage();
        setConsolePage(actBtn.dataset.mktOpenCapsule, { focus: true });
        return;
      }
      if (actBtn.dataset.mktInstall && typeof installMarketExtension === 'function') {
        void installMarketExtension(actBtn.dataset.mktInstall).then(() => {
          if (mktFullDetailId) openMktFullDetailPage(mktFullDetailId);
        });
        return;
      }
      if (actBtn.dataset.mktPublish && typeof openModPublishModal === 'function') {
        closeMktFullDetailPage();
        void openModPublishModal(actBtn.dataset.mktPublish);
        return;
      }
      if (actBtn.dataset.mktRemoveLocal && typeof uninstallMarketExtension === 'function') {
        closeMktFullDetailPage();
        void uninstallMarketExtension(actBtn.dataset.mktRemoveLocal, { allowLocal: true });
        return;
      }
      if (actBtn.dataset.mktToggle) {
        const id = actBtn.dataset.mktToggle;
        const enabled = actBtn.dataset.next === '1';
        actBtn.disabled = true;
        void safeApi('/api/extensions/toggle', 'POST', { id, enabled }).then(async (r) => {
          if (r?.ok) {
            if (typeof refreshAfterMarketChange === 'function') await refreshAfterMarketChange(r, [id]);
            notify(`扩展 ${id} 已${enabled ? '启用' : '停用'}`);
            if (mktFullDetailId === id) openMktFullDetailPage(id);
          } else {
            notify(`❌ 操作失败：${r?.error || '未知错误'}`);
          }
        }).finally(() => { actBtn.disabled = false; });
      }
    });
    page.addEventListener('keydown', handleMktZoomKeydown);
    document.getElementById('marketMainTabs')?.addEventListener('click', () => {
      if (mktFullDetailId) closeMktFullDetailPage();
    });
    return page;
  }

  function buildMarketDetailViewData(pluginId, { isLocal = false } = {}) {
    if (!pluginId || typeof marketState === 'undefined' || !marketState) return null;
    const allItems = Array.isArray(marketState.list) ? marketState.list : [];
    const localExts = Array.isArray(marketState.localExtensions) ? marketState.localExtensions : [];
    const item = isLocal
      ? (localExts.find((x) => x.id === pluginId) || allItems.find((x) => x.id === pluginId))
      : (allItems.find((x) => x.id === pluginId) || localExts.find((x) => x.id === pluginId));
    if (!item) return null;
    const isLocalOnly = Boolean(isLocal && !allItems.some((x) => x.id === pluginId));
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
    const commands = marketMenuCommands(item);
    const trigger = extractMarketTriggerInfo(item, commands);
    const verDisplay = item.installed || item.version || '1.0.0';
    const actionBtns = [];
    if (!installed && !item.blocked && !item.foreign) {
      actionBtns.push(`<button type="button" class="primary market-detail-cta" data-mkt-install="${id}">获取并安装</button>`);
    } else {
      if (!isLocalOnly && item.update) {
        actionBtns.push(`<button type="button" class="primary market-detail-cta" data-mkt-install="${id}">更新至 v${escHtml(item.version)}</button>`);
        actionBtns.push(`<button type="button" class="small" data-mkt-open-capsule="ext:${id}">打开面板</button>`);
      } else {
        actionBtns.push(`<button type="button" class="primary market-detail-cta" data-mkt-open-capsule="ext:${id}">打开面板</button>`);
      }
      actionBtns.push(`<button type="button" class="small" data-mkt-toggle="${id}" data-next="${enabled ? '0' : '1'}">${enabled ? '停用' : '启用'}</button>`);
      if (typeof isPublishablePluginItem === 'function' && isPublishablePluginItem(item)) {
        actionBtns.push(`<button type="button" class="small" data-mkt-publish="${id}">提交 MOD</button>`);
      }
      if (isLocalOnly) {
        actionBtns.push(`<button type="button" class="small is-subtle-danger" data-mkt-remove-local="${id}">卸载</button>`);
      }
    }
    const ribbonCells = [
      `<div class="market-ribbon-cell"><span class="market-ribbon-k">排行榜</span><strong class="market-ribbon-v">${rankNum > 0 ? `#${rankNum}` : '新上架'}</strong><span class="market-ribbon-s">${dl > 0 ? `↓ ${dl} 次下载` : escHtml(item.moduleLabel || '商店扩展')}</span></div>`,
      `<div class="market-ribbon-cell"><span class="market-ribbon-k">模型开销</span><strong class="market-ribbon-v${isZeroToken ? ' is-safe' : ''}">${isZeroToken ? '0-Token' : '按需'}</strong><span class="market-ribbon-s">${isZeroToken ? '纯本地省流' : '智能协同'}</span></div>`,
      trigger.cmd
        ? `<button type="button" class="market-ribbon-cell is-clickable" data-mkt-copy-cmd="${escHtml(trigger.cmd)}" title="${escHtml(trigger.usage || trigger.cmd)}"><span class="market-ribbon-k">触发指令</span><strong class="market-ribbon-v is-accent${trigger.cmd.length > 6 ? ' is-compact' : ''}">${escHtml(trigger.cmd)}</strong><span class="market-ribbon-s">点击复制</span></button>`
        : `<div class="market-ribbon-cell"><span class="market-ribbon-k">使用方式</span><strong class="market-ribbon-v">${item.capsuleLabel ? '面板' : '自动'}</strong><span class="market-ribbon-s">${item.capsuleLabel ? '侧边栏直达' : '后台静默运行'}</span></div>`,
      `<div class="market-ribbon-cell"><span class="market-ribbon-k">权限安全</span><strong class="market-ribbon-v${caps.length === 0 ? ' is-safe' : ''}">${caps.length === 0 ? '零风险' : `${caps.length} 项`}</strong><span class="market-ribbon-s">${caps.length === 0 ? '无敏感权限' : '见下方隐私声明'}</span></div>`,
      `<div class="market-ribbon-cell"><span class="market-ribbon-k">开发者</span><strong class="market-ribbon-v is-compact">${escHtml(item.author || '社区作者')}</strong><span class="market-ribbon-s">${escHtml(item.license || 'MIT')} 协议</span></div>`,
      `<div class="market-ribbon-cell"><span class="market-ribbon-k">版本</span><strong class="market-ribbon-v">v${escHtml(verDisplay)}</strong><span class="market-ribbon-s">${item.update ? `可升 v${escHtml(item.version)}` : (installed ? '已安装' : '最新版本')}</span></div>`,
    ];
    const galleryHtml = renderMarketPreview(item, { commands, trigger, tone, tags, isZeroToken });
    const capRows = caps.length
      ? caps.map((c) => `<div class="market-detail-cap-card"><span class="market-cap-chip is-${escHtml(c.risk || 'medium')}">${escHtml(c.label || c.id)}</span><span class="meta">${escHtml(c.description || '声明使用该能力')}</span></div>`).join('')
      : '<div class="market-detail-cap-card is-safe-card"><span class="market-cap-chip is-safe">无敏感权限</span><span class="meta">仅在安全沙箱内运行，不读写本地敏感文件，也不发起未声明网络请求。</span></div>';
    const shortSubline = `${item.moduleLabel || '管理与运维'}${item.author ? ` · ${item.author}` : ''}${item.capsuleLabel ? ` · 胶囊：${item.capsuleLabel}` : ''}`;
    return { item, allItems, id, icon, tone, iconInner, actionBtns, ribbonCells, galleryHtml, capRows, shortSubline };
  }

  function openMktFullDetailPage(pluginId, { isLocal = false } = {}) {
    const page = ensureMktFullPageDom();
    const d = buildMarketDetailViewData(pluginId, { isLocal });
    if (!page || !d) return;
    closeMktDetailDrawer();
    if (!mktFullDetailId) {
      mktSavedScrollY = typeof window !== 'undefined' ? (window.scrollY || document.documentElement?.scrollTop || 0) : 0;
    }
    mktFullDetailId = d.item.id;
    const peers = d.allItems.filter((x) => x.id !== d.item.id && x.module === d.item.module).slice(0, 6);
    const peersHtml = peers.length
      ? `<section class="market-detail-section"><h3>同模块更多推荐</h3><div class="market-detail-peers">${peers.map((p) => {
          const pIcon = typeof resolveMarketPluginVisualIcon === 'function' ? resolveMarketPluginVisualIcon(p, 'puzzle') : { key: 'puzzle', svg: '' };
          const pTone = typeof resolveMarketIconTone === 'function' ? resolveMarketIconTone(p.id) : '0';
          const pInner = typeof renderMarketIconInner === 'function' ? renderMarketIconInner(p, pIcon) : pIcon.svg;
          return `<div class="market-chart-row" data-mkt-jump-detail="${escHtml(p.id)}"><div class="market-chart-icon" data-mkt-icon="${escHtml(pIcon.key)}" data-mkt-tone="${pTone}" aria-hidden="true">${pInner}</div><div class="market-chart-info"><strong class="market-chart-name">${escHtml(p.name)}</strong><span class="market-chart-sub">${escHtml(p.description || p.moduleLabel || '')}</span></div><button type="button" class="small primary market-get-pill" data-mkt-jump-detail="${escHtml(p.id)}">查看</button></div>`;
        }).join('')}</div></section>`
      : '';
    page.innerHTML = `
      <div class="market-detail-topbar">
        <button type="button" class="market-detail-back-btn" data-mkt-detail-back aria-label="返回插件商店">
          <svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>
          <span>插件商店</span>
        </button>
      </div>
      <header class="market-detail-header">
        <div class="market-detail-appicon" data-mkt-icon="${escHtml(d.icon.key)}" data-mkt-tone="${d.tone}" aria-hidden="true">${d.iconInner}</div>
        <div class="market-detail-headcopy">
          <h2 class="market-detail-title">${escHtml(d.item.name || d.item.id)}</h2>
          <p class="market-detail-subtitle">${escHtml(d.shortSubline)}</p>
          <div class="market-detail-actions">${d.actionBtns.join('')}</div>
        </div>
      </header>
      <div class="market-info-ribbon" role="list" aria-label="插件核心指标">${d.ribbonCells.join('')}</div>
      <section class="market-detail-section"><h3>效果预览</h3><div class="market-preview-gallery">${d.galleryHtml}</div></section>
      <section class="market-detail-section"><h3>功能简介</h3><p class="market-detail-desc">${escHtml(d.item.description || '暂无详细简介')}</p></section>
      <section class="market-detail-section"><h3>隐私与权限说明</h3><div class="market-detail-cap-grid">${d.capRows}</div></section>
      ${peersHtml}`;
    window.__catLoadMarketImages(page);
    const body = document.getElementById('marketBody');
    const head = document.querySelector('#section-market > .market-page-head');
    if (body) body.hidden = true;
    if (head) head.hidden = true;
    page.hidden = false;
    requestAnimationFrame(() => {
      page.classList.add('is-open');
      if (typeof window !== 'undefined') window.scrollTo?.({ top: 0, behavior: 'instant' });
    });
  }

  window.__catOpenMarketDetailDrawer = function openMarketDetailDrawerViaHub(pluginId, { isLocal = false } = {}) {
    const dom = ensureMktDetailDrawerDom();
    const d = buildMarketDetailViewData(pluginId, { isLocal });
    if (!dom || !d) return;

    activeMktDetailId = d.item.id;
    dom.drawer.dataset.mktIsLocal = isLocal ? '1' : '0';
    const titleEl = document.getElementById('mktDetailTitle');
    const subEl = document.getElementById('mktDetailSub');
    const bodyEl = document.getElementById('mktDetailBody');
    if (titleEl) titleEl.textContent = d.item.name || d.item.id;
    if (subEl) subEl.textContent = `${d.item.moduleLabel || '管理与运维'} · v${d.item.installed || d.item.version || '1.0.0'}${d.item.author ? ` · ${d.item.author}` : ''}`;

    if (bodyEl) {
      bodyEl.innerHTML = `<div class="market-detail-drawer-wrap">
        <header class="market-detail-header">
          <div class="market-detail-appicon is-expandable" data-mkt-expand-full="1" title="点击展开全宽大屏" data-mkt-icon="${escHtml(d.icon.key)}" data-mkt-tone="${d.tone}" aria-hidden="true">${d.iconInner}</div>
          <div class="market-detail-headcopy">
            <h2 class="market-detail-title">${escHtml(d.item.name || d.item.id)}</h2>
            <p class="market-detail-subtitle">${escHtml(d.shortSubline)}</p>
            <div class="market-detail-actions">${d.actionBtns.join('')}</div>
          </div>
        </header>
        <div class="market-info-ribbon" role="list" aria-label="插件核心指标">${d.ribbonCells.join('')}</div>
        <section class="market-detail-section"><h3>效果预览</h3><div class="market-preview-gallery">${d.galleryHtml}</div></section>
        <section class="market-detail-section"><h3>功能简介</h3><p class="market-detail-desc">${escHtml(d.item.description || '暂无详细简介')}</p></section>
        <section class="market-detail-section"><h3>隐私与权限说明</h3><div class="market-detail-cap-grid">${d.capRows}</div></section>
      </div>`;
      window.__catLoadMarketImages(bodyEl);
      bodyEl.scrollTop = 0;
    }

    clearTimeout(mktDetailHideTimer);
    dom.drawer.hidden = false;
    requestAnimationFrame(() => {
      dom.drawer.classList.add('is-open');
      dom.backdrop.classList.add('is-open');
    });
  };

  // ── 6. 左侧边栏各模块分组折叠/展开（点击分组标题收起，自动记忆到 localStorage） ──
  (function initSidebarGroupCollapse() {
    const navEl = document.getElementById('mainNav');
    if (!navEl) return;
    const STORAGE_KEY = 'agy-hakimipara-collapsed-nav-groups';
    let collapsed = new Set();
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      if (Array.isArray(saved)) collapsed = new Set(saved.map(String));
    } catch {}
    const save = () => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...collapsed])); } catch {}
    };
    const enhance = () => {
      for (const group of navEl.querySelectorAll('.nav-module-group[data-nav-module]')) {
        const modId = group.getAttribute('data-nav-module') || '';
        const label = group.querySelector(':scope > .nav-label');
        if (!modId || !label) continue;
        if (!label.dataset.collapseBound) {
          label.dataset.collapseBound = '1';
          label.setAttribute('role', 'button');
          label.setAttribute('tabindex', '0');
          if (!label.querySelector('.nav-group-chevron')) {
            const chev = document.createElement('span');
            chev.className = 'nav-group-chevron';
            chev.setAttribute('aria-hidden', 'true');
            chev.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
            label.appendChild(chev);
          }
          const syncNavThumbDuringTransition = (containsActive) => {
            const clr = () => window.__lgSyncDropletLens?.(navEl, { active: false, items: null });
            clr();
            if (typeof window.syncPrimaryNavThumb !== 'function') return;
            if (containsActive) {
              window.syncPrimaryNavThumb({ immediate: false });
              setTimeout(() => { clr(); window.syncPrimaryNavThumb?.({ immediate: true }); }, 270);
              return;
            }
            const t0 = performance.now();
            const step = (t) => { window.syncPrimaryNavThumb({ immediate: true }); if (t - t0 < 280) requestAnimationFrame(step); };
            requestAnimationFrame(step);
          };
          const toggle = () => {
            const itemsEl = group.querySelector(':scope > .nav-module-items');
            const next = !group.classList.contains('is-collapsed');
            const containsActive = Boolean(group.querySelector('.nav-item.active'));
            label.setAttribute('aria-expanded', String(!next));
            if (next) collapsed.add(modId);
            else collapsed.delete(modId);
            save();
            if (!itemsEl) {
              group.classList.toggle('is-collapsed', next);
              window.syncPrimaryNavThumb?.({ immediate: !containsActive });
              return;
            }
            // 清理上一次未完成的过渡定时器和内联锁定，防快速连点卡高度截断子项
            if (itemsEl.__collapseTimer) {
              clearTimeout(itemsEl.__collapseTimer);
              itemsEl.__collapseTimer = 0;
            }
            if (next) {
              const curH = itemsEl.getBoundingClientRect().height || itemsEl.scrollHeight;
              itemsEl.style.height = `${curH}px`;
              itemsEl.style.overflow = 'hidden';
              void itemsEl.offsetHeight;
              group.classList.add('is-collapsed');
              itemsEl.style.height = '0px';
              syncNavThumbDuringTransition(containsActive);
              itemsEl.__collapseTimer = setTimeout(() => {
                itemsEl.__collapseTimer = 0;
                if (group.classList.contains('is-collapsed')) {
                  itemsEl.style.height = '';
                  itemsEl.style.overflow = '';
                }
                window.syncPrimaryNavThumb?.({ immediate: true });
              }, 270);
            } else {
              group.classList.remove('is-collapsed');
              itemsEl.style.overflow = 'hidden';
              const fromH = itemsEl.getBoundingClientRect().height || 0;
              itemsEl.style.height = 'auto';
              const targetH = itemsEl.scrollHeight;
              itemsEl.style.height = `${fromH}px`;
              void itemsEl.offsetHeight;
              itemsEl.style.height = `${targetH}px`;
              syncNavThumbDuringTransition(containsActive);
              itemsEl.__collapseTimer = setTimeout(() => {
                itemsEl.__collapseTimer = 0;
                if (!group.classList.contains('is-collapsed')) {
                  itemsEl.style.height = '';
                  itemsEl.style.overflow = '';
                }
                window.syncPrimaryNavThumb?.({ immediate: true });
              }, 270);
            }
          };
          label.addEventListener('click', toggle);
          label.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              toggle();
            }
          });
        }
        const isCol = collapsed.has(modId);
        group.classList.toggle('is-collapsed', isCol);
        label.setAttribute('aria-expanded', String(!isCol));
      }
    };
    enhance();
    requestAnimationFrame(() => window.syncPrimaryNavThumb?.({ immediate: true }));
  })();
})();
