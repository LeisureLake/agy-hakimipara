function renderBuiltinHeartPanel(payload) {
    const badge = document.getElementById('hhBadge');
    const moodEl = document.getElementById('hhMood');
    const thoughtEl = document.getElementById('hhThought');
    const dreamEl = document.getElementById('hhDream');
    const wishEl = document.getElementById('hhWishes');
    const diaryEl = document.getElementById('hhDiary');
    const cfg = payload?.config || {};
    const st = payload?.state || null;
    if (badge) {
        if (cfg.enabled === false) {
            badge.textContent = '已关闭';
        }
        else if (st) {
            badge.textContent = st.enabled ? `已启用 (${payload.activeCount || 1})` : '已暂停';
        }
        else {
            badge.textContent = '已就绪（待私聊）';
        }
    }
    if (moodEl) {
        moodEl.textContent = st?.mood?.name
            ? `${st.mood.name}${st.mood.carryoverFrom ? `（承接${st.mood.carryoverFrom}）` : ''}`
            : '—';
    }
    if (thoughtEl)
        thoughtEl.textContent = st?.thought || '—';
    if (dreamEl)
        dreamEl.textContent = st?.dream || '暂无';
    if (wishEl)
        wishEl.textContent = (st?.wishes || []).join('、') || '暂无';
    if (diaryEl) {
        const recent = Array.isArray(st?.diary) ? st.diary.slice(0, 2) : [];
        diaryEl.textContent = recent.length
            ? recent.map((d) => `${d.day}：${String(d.line || '').replace(/\s+/g, ' ')}`).join(' ｜ ')
            : cfg.enabled === false
                ? '已关闭哈基米之心，重新勾选「启用哈基米之心」并保存即可恢复。'
                : st
                    ? '跨日后自动整理第一篇心情手记。'
                    : '默认已自动启用，无需发 /心 开启，在主人私聊聊天即可自动积累情绪与手记。';
    }
    const setChk = (id, v) => {
        const el = document.getElementById(id);
        if (el)
            el.checked = Boolean(v);
    };
    const setVal = (id, v) => {
        const el = document.getElementById(id);
        if (el)
            el.value = String(v);
    };
    setChk('hhEnabled', cfg.enabled !== false);
    setChk('hhHints', cfg.hints !== false);
    setChk('hhDreams', cfg.dreams !== false);
    setChk('hhShare', cfg.share === true);
    setChk('hhMuted', cfg.proactiveMuted === true);
    setChk('hhDndEnabled', cfg.dndEnabled !== false);
    setVal('hhDndStart', cfg.dndStartHour ?? 23);
    setVal('hhDndEnd', cfg.dndEndHour ?? 7);
    setVal('hhMaxDaily', cfg.maxProactivePerDay ?? 1);
}
/**
 * 内置「哈基米之心 3.0」原生控制台视图 (public/views/hakimi-heart-panel.js)
 */
(function initBuiltinHakimiHeartPanel() {
    if (typeof document === 'undefined')
        return;
    let loaded = false;
    async function apiCall(url, method = 'GET', body) {
        const fn = typeof api === 'function'
            ? api
            : typeof window !== 'undefined' && typeof window.api === 'function'
                ? window.api
                : null;
        if (fn)
            return fn(url, method, body);
        const res = await fetch(url, {
            method,
            credentials: 'same-origin',
            ...(body !== undefined
                ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
                : {}),
        });
        return res.json();
    }
    async function refreshHeart() {
        const msgEl = document.getElementById('hhStatusMsg');
        try {
            const data = await apiCall('/api/hakimi-heart/state', 'GET');
            if (data?.ok) {
                loaded = true;
                renderBuiltinHeartPanel(data);
                if (msgEl && String(msgEl.textContent || '').startsWith('读取失败'))
                    msgEl.textContent = '';
            }
            else if (msgEl) {
                msgEl.textContent = `读取失败：${data?.error || '未知错误'}`;
            }
        }
        catch (err) {
            if (msgEl)
                msgEl.textContent = `读取失败：${err instanceof Error ? err.message : err}`;
        }
    }
    async function saveHeartConfig() {
        const msgEl = document.getElementById('hhStatusMsg');
        const body = {
            enabled: document.getElementById('hhEnabled')?.checked !== false,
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
            const data = await apiCall('/api/hakimi-heart/settings', 'POST', body);
            if (data?.ok) {
                if (msgEl)
                    msgEl.textContent = '✅ 已保存哈基米之心设置。';
                await refreshHeart();
            }
            else if (msgEl) {
                msgEl.textContent = `保存失败：${data?.error || '未知错误'}`;
            }
        }
        catch (err) {
            if (msgEl)
                msgEl.textContent = `保存失败：${err instanceof Error ? err.message : err}`;
        }
    }
    function bindHeartUi() {
        const drawer = document.getElementById('memBuiltinHeartDrawer');
        if (!drawer || drawer.dataset.bound === '1')
            return;
        drawer.dataset.bound = '1';
        drawer.addEventListener('toggle', () => {
            if (drawer.open && !loaded)
                void refreshHeart();
        });
        document.getElementById('btnHhRefresh')?.addEventListener('click', () => {
            void refreshHeart();
        });
        document.getElementById('btnHhSave')?.addEventListener('click', () => {
            void saveHeartConfig();
        });
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindHeartUi);
    }
    else {
        bindHeartUi();
    }
})();
