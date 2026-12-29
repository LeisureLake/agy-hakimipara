'use strict';
/**
 * 系统健康与长期运行诊断前端视图 (public/views/stability-observability.js)
 * 对应 P5-5 可观测性与 P5-6 长期挂机稳定性监控面板。
 */
if (typeof document !== 'undefined') {
    let lastDiagnostics = null;
    const { renderStabilityDiagnostics } = (function createDiagnosticsRenderer() {
        function fmtUptime(sec) {
            const s = Math.max(0, Math.round(Number(sec) || 0));
            if (s < 60)
                return `${s}s`;
            const m = Math.floor(s / 60);
            if (m < 60)
                return `${m}m`;
            const h = Math.floor(m / 60);
            const remM = m % 60;
            return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${remM}m`;
        }
        function renderStabilityDiagnostics(diag) {
            if (!diag || typeof diag !== 'object')
                return;
            lastDiagnostics = diag;
            const badge = document.getElementById('ovStabBadge');
            const memEl = document.getElementById('ovStabMem');
            const growthEl = document.getElementById('ovStabGrowth');
            const loopEl = document.getElementById('ovStabLoop');
            const sqlEl = document.getElementById('ovStabSqlite');
            const silEl = document.getElementById('ovStabSilence');
            const plugEl = document.getElementById('ovStabPlugins');
            const upEl = document.getElementById('ovStabUptime');
            const mh = diag.memoryHealth;
            const latest = mh?.latest;
            const warns = Array.isArray(mh?.warnings) ? mh.warnings : [];
            const hasWarnings = warns.length > 0;
            if (badge) {
                badge.textContent = hasWarnings ? `预警 (${warns.length})` : '健康';
                badge.style.color = hasWarnings ? 'var(--warn, #d97706)' : 'var(--ok, #16a34a)';
            }
            if (memEl && latest)
                memEl.textContent = `${latest.rssMiB} / ${latest.heapUsedMiB} MiB`;
            if (growthEl && mh) {
                const sign = mh.heapGrowthMiB >= 0 ? '+' : '';
                growthEl.textContent = `${sign}${mh.heapGrowthMiB} MiB (${mh.sampleCount} 样本)`;
            }
            if (loopEl && latest)
                loopEl.textContent = `${latest.eventLoopP95Ms} ms`;
            if (sqlEl) {
                if (diag.sqliteHealth) {
                    sqlEl.textContent = diag.sqliteHealth.ok
                        ? `正常 (WAL ${diag.sqliteHealth.walCheckpointed ?? 0}/${diag.sqliteHealth.walLog ?? 0})`
                        : `异常: ${diag.sqliteHealth.error || 'check_failed'}`;
                }
                else {
                    sqlEl.textContent = '待自检';
                }
            }
            if (silEl) {
                const sj = diag.silenceJudgeStats;
                if (sj && typeof sj.totalEvaluated === 'number') {
                    silEl.textContent = `${sj.actuallyBlocked || 0} / ${sj.totalEvaluated} (${sj.mode || 'shadow'})`;
                }
                else {
                    silEl.textContent = '—';
                }
            }
            if (plugEl) {
                const ps = diag.pluginStats;
                if (ps && typeof ps === 'object') {
                    const activeCnt = Number(ps.activePlugins ?? ps.loadedCount ?? ps.active ?? 0);
                    const throttled = Number(ps.throttledCount ?? ps.quotaRejected ?? ps.busyCount ?? 0);
                    plugEl.textContent = `${activeCnt} 个活跃 · 限流 ${throttled}`;
                }
                else {
                    plugEl.textContent = '正常';
                }
            }
            if (upEl)
                upEl.textContent = fmtUptime(diag.uptimeSec);
            const hintEl = hasWarnings ? document.getElementById('ovStabHint') : null;
            if (hintEl) {
                hintEl.textContent = `⚠️ 检测到运行预警：${warns.join('，')}。可点击「复制脱敏诊断 JSON」用于排查。`;
            }
        }
        return { renderStabilityDiagnostics };
    })();
    const { fetchStabilityDiagnostics, loadQuickModels } = (function createDiagnosticsLoader() {
        async function fetchStabilityDiagnostics(maintain = false) {
            const hintEl = document.getElementById('ovStabHint');
            try {
                const qs = maintain ? '?maintain=1' : '';
                const apiFn = typeof api === 'function' ? api : typeof window.api === 'function' ? window.api : null;
                const fn = apiFn
                    ? (u) => apiFn(u, 'GET')
                    : async (u) => (await fetch(u, { credentials: 'same-origin' })).json();
                const res = await fn(`/api/system/stability-diagnostics${qs}`);
                if (res?.ok && res.diagnostics) {
                    renderStabilityDiagnostics(res.diagnostics);
                    if (maintain && hintEl) {
                        hintEl.textContent = `✅ 已完成 SQLite 完整性自检与 WAL 清理（${new Date().toLocaleTimeString()}）。`;
                    }
                }
            }
            catch (err) {
                if (hintEl)
                    hintEl.textContent = `获取诊断信息失败：${err?.message || err}`;
            }
        }
        async function loadQuickModels() {
            try {
                const apiFn = typeof api === 'function' ? api : typeof window.api === 'function' ? window.api : null;
                const fn = apiFn
                    ? (u) => apiFn(u, 'GET')
                    : async (u) => (await fetch(u, { credentials: 'same-origin' })).json();
                const res = await fn('/api/socialV2/config');
                const fp = res?.config?.fastPath || {};
                const oai = document.getElementById('ovQuickModelOpenai');
                const gem = document.getElementById('ovQuickModelGemini');
                if (oai && !oai.value)
                    oai.value = String(fp.openaiQuickModel || '');
                if (gem && !gem.value)
                    gem.value = String(fp.geminiQuickModel || '');
            }
            catch {
                globalThis.noteFallback?.('stability-observability:fallback:loadQuickModels.fn');
            }
        }
        return { fetchStabilityDiagnostics, loadQuickModels };
    })();
    function bindStabilityUi() {
        const drawer = document.getElementById('ovStabilityDiagDrawer');
        if (!drawer || drawer.dataset.bound === '1')
            return;
        drawer.dataset.bound = '1';
        drawer.addEventListener('toggle', () => {
            if (drawer.open && !lastDiagnostics) {
                void fetchStabilityDiagnostics(false);
                void loadQuickModels();
            }
        });
        document.getElementById('btnOvSaveQuickModels')?.addEventListener('click', async () => {
            const hintEl = document.getElementById('ovStabHint');
            const oaiVal = String(document.getElementById('ovQuickModelOpenai')?.value || '').trim();
            const gemVal = String(document.getElementById('ovQuickModelGemini')?.value || '').trim();
            try {
                const payload = { fastPath: { openaiQuickModel: oaiVal, geminiQuickModel: gemVal } };
                const apiFn = typeof api === 'function' ? api : typeof window.api === 'function' ? window.api : null;
                const res = apiFn
                    ? await apiFn('/api/socialV2/config', 'POST', payload)
                    : await (await fetch('/api/socialV2/config', {
                        method: 'POST',
                        credentials: 'same-origin',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payload),
                    })).json();
                if (res?.ok && hintEl) {
                    hintEl.textContent = `✅ 已保存按轮轻量模型配置（OpenAI: ${oaiVal || '关闭'} / Gemini: ${gemVal || '关闭'}）。`;
                }
            }
            catch (err) {
                if (hintEl)
                    hintEl.textContent = `保存轻量模型失败：${err?.message || err}`;
            }
        });
        document.getElementById('btnOvStabRefresh')?.addEventListener('click', () => {
            void fetchStabilityDiagnostics(false);
        });
        document.getElementById('btnOvStabMaintain')?.addEventListener('click', () => {
            void fetchStabilityDiagnostics(true);
        });
        document.getElementById('btnOvStabCopy')?.addEventListener('click', async () => {
            const hintEl = document.getElementById('ovStabHint');
            if (!lastDiagnostics)
                await fetchStabilityDiagnostics(false);
            if (!lastDiagnostics)
                return;
            const text = JSON.stringify(lastDiagnostics, null, 2);
            try {
                await navigator.clipboard?.writeText?.(text);
                if (hintEl)
                    hintEl.textContent = `✅ 已复制脱敏诊断包（${text.length} 字符，已剥离密钥与本机路径）。`;
            }
            catch {
                if (hintEl)
                    hintEl.textContent = `脱敏诊断包已生成（${text.length} 字符），请检查剪贴板权限。`;
            }
        });
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindStabilityUi);
    }
    else {
        bindStabilityUi();
    }
}
