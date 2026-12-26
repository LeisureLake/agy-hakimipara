/**
 * 内置「哈基米之心 3.0」原生控制台视图 (public/views/hakimi-heart-panel.js)
 */
(function initBuiltinHakimiHeartPanel() {
  if (typeof document === 'undefined') return;
  let loaded = false;

  async function apiCall(url, opts) {
    if (typeof window.api === 'function') return window.api(url, opts);
    const res = await fetch(url, { credentials: 'same-origin', ...(opts || {}) });
    return res.json();
  }

  function renderHeart(payload) {
    const badge = document.getElementById('hhBadge');
    const moodEl = document.getElementById('hhMood');
    const thoughtEl = document.getElementById('hhThought');
    const dreamEl = document.getElementById('hhDream');
    const wishEl = document.getElementById('hhWishes');
    const diaryEl = document.getElementById('hhDiary');
    const cfg = payload?.config || {};
    const st = payload?.state || null;

    if (badge) {
      badge.textContent = st ? (st.enabled ? `已启用 (${payload.activeCount || 1})` : '已暂停') : '未开启';
    }
    if (moodEl) {
      moodEl.textContent = st?.mood?.name
        ? `${st.mood.name}${st.mood.carryoverFrom ? `（承接${st.mood.carryoverFrom}）` : ''}`
        : '—';
    }
    if (thoughtEl) thoughtEl.textContent = st?.thought || '—';
    if (dreamEl) dreamEl.textContent = st?.dream || '暂无';
    if (wishEl) wishEl.textContent = (st?.wishes || []).join('、') || '暂无';
    if (diaryEl) {
      const recent = Array.isArray(st?.diary) ? st.diary.slice(0, 2) : [];
      diaryEl.textContent = recent.length
        ? recent.map((d) => `${d.day}：${String(d.line || '').replace(/\s+/g, ' ')}`).join(' ｜ ')
        : (st ? '跨日后自动整理第一篇心情手记。' : '在主人私聊发送 /心 开启 即可启用内置哈基米之心（免装 MOD）。');
    }

    const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = String(v); };
    setChk('hhHints', cfg.hints !== false);
    setChk('hhDreams', cfg.dreams !== false);
    setChk('hhShare', cfg.share === true);
    setChk('hhMuted', cfg.proactiveMuted === true);
    setChk('hhDndEnabled', cfg.dndEnabled !== false);
    setVal('hhDndStart', cfg.dndStartHour ?? 23);
    setVal('hhDndEnd', cfg.dndEndHour ?? 7);
    setVal('hhMaxDaily', cfg.maxProactivePerDay ?? 1);
  }

  async function refreshHeart() {
    const msgEl = document.getElementById('hhStatusMsg');
    try {
      const data = await apiCall('/api/hakimi-heart/state');
      if (data?.ok) {
        loaded = true;
        renderHeart(data);
      }
    } catch (err) {
      if (msgEl) msgEl.textContent = `读取失败：${err?.message || err}`;
    }
  }

  async function saveHeartConfig() {
    const msgEl = document.getElementById('hhStatusMsg');
    const body = {
      hints: Boolean(document.getElementById('hhHints')?.checked),
      dreams: Boolean(document.getElementById('hhDreams')?.checked),
      share: Boolean(document.getElementById('hhShare')?.checked),
      proactiveMuted: Boolean(document.getElementById('hhMuted')?.checked),
      dndEnabled: Boolean(document.getElementById('hhDndEnabled')?.checked),
      dndStartHour: Number(document.getElementById('hhDndStart')?.value ?? 23),
      dndEndHour: Number(document.getElementById('hhDndEnd')?.value ?? 7),
      maxProactivePerDay: Number(document.getElementById('hhMaxDaily')?.value ?? 1),
    };
    try {
      const data = await apiCall('/api/hakimi-heart/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (data?.ok && msgEl) {
        msgEl.textContent = '✅ 已保存哈基米之心设置。';
      }
    } catch (err) {
      if (msgEl) msgEl.textContent = `保存失败：${err?.message || err}`;
    }
  }

  function bindHeartUi() {
    const drawer = document.getElementById('memBuiltinHeartDrawer');
    if (!drawer || drawer.dataset.bound === '1') return;
    drawer.dataset.bound = '1';
    drawer.addEventListener('toggle', () => {
      if (drawer.open && !loaded) void refreshHeart();
    });
    document.getElementById('btnHhRefresh')?.addEventListener('click', () => { void refreshHeart(); });
    document.getElementById('btnHhSave')?.addEventListener('click', () => { void saveHeartConfig(); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindHeartUi);
  } else {
    bindHeartUi();
  }
})();
