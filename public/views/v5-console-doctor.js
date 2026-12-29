async function triggerDoctorFix(fixAction, btnEl = null) {
    const orig = btnEl ? btnEl.textContent : '';
    if (btnEl) {
        btnEl.disabled = true;
        btnEl.textContent = '修复中…';
    }
    try {
        const res = await api('/api/doctor/fix', 'POST', { action: fixAction });
        if (res?.ok) {
            showConsoleToast(`✅ ${res.message || '自愈操作已完成'}`);
            await runConsoleDoctor({ manual: false });
        }
        else {
            showConsoleToast('❌ 修复失败：' + (res?.error || '未知错误'));
        }
    }
    catch (err) {
        showConsoleToast('❌ 修复请求失败：' + (err?.message ?? err));
    }
    finally {
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.textContent = orig;
        }
    }
}
async function runConsoleDoctor({ manual = false } = {}) {
    const box = presetNode('doctorReportBox');
    const scoreBanner = presetNode('doctorScoreBanner');
    const btn = presetNode('runDoctorBtn');
    const timeEl = presetNode('doctorCheckedAt');
    if (!box)
        return;
    const origLabel = btn ? btn.textContent : '立即全面体检';
    if (btn) {
        btn.disabled = true;
        btn.textContent = '正在体检…';
    }
    if (manual) {
        box.innerHTML = '<div class="meta">正在逐项检测本机链路、端口冲突、沙箱隔离与客户端 MCP 状态…</div>';
    }
    try {
        const minSpin = manual ? new Promise((resolve) => setTimeout(resolve, 220)) : Promise.resolve();
        const [r] = await Promise.all([api('/api/doctor'), minSpin]);
        if (!r || !Array.isArray(r.checks)) {
            const errorText = r?.error || '未知错误';
            box.innerHTML = `<div class="meta err">体检接口异常：${esc(errorText)}</div>`;
            if (manual)
                showConsoleToast('❌ 体检失败：' + (r?.error || '未知错误'));
            return;
        }
        lastDoctorReportCache = r;
        let okCount = 0;
        let warnCount = 0;
        let failCount = 0;
        for (const c of r.checks) {
            if (c.status === 'ok')
                okCount += 1;
            else if (c.status === 'warn')
                warnCount += 1;
            else
                failCount += 1;
        }
        const reportedScore = Number(r.score);
        const score = Number.isFinite(reportedScore)
            ? Number(r.score)
            : Math.max(0, Math.round(((okCount + warnCount * 0.6) / Math.max(1, r.checks.length)) * 100));
        if (scoreBanner) {
            const scoreCls = failCount > 0 ? 'r' : warnCount > 0 ? 'b' : 'g';
            const healthLabel = failCount > 0 ? '需处理异常' : warnCount > 0 ? '运行良好（有优化建议）' : '全链路健康';
            const durText = Number.isFinite(Number(r.durationMs)) ? ` · 耗时 ${r.durationMs}ms` : '';
            scoreBanner.hidden = false;
            scoreBanner.innerHTML =
                `<div class="wake-monitor-top">` +
                    `<div><strong>健康度评分：<span style="font-size:16px;color:var(--accent)">${score} / 100</span></strong>` +
                    `<span class="meta" style="margin-left:8px">Node ${esc(r.nodeVersion || '')}${esc(durText)}</span></div>` +
                    `<div style="display:flex;gap:6px;flex-wrap:wrap">` +
                    `<span class="pill ${scoreCls}">${healthLabel}</span>` +
                    `<span class="pill g">${okCount} 正常</span>` +
                    (warnCount ? `<span class="pill b">${warnCount} 注意</span>` : '') +
                    (failCount ? `<span class="pill r">${failCount} 异常</span>` : '') +
                    `</div></div>` +
                    `<div class="meta" style="margin-top:4px">${esc(r.summary || `已完成 ${r.checks.length} 项环境与架构体检`)}</div>`;
        }
        box.innerHTML = r.checks
            .map((c, idx) => {
            const pillCls = c.status === 'ok' ? 'g' : c.status === 'warn' ? 'b' : 'r';
            const pillText = c.status === 'ok' ? '正常' : c.status === 'warn' ? '注意' : '异常';
            const titleText = c.title || c.name || `检查项 #${idx + 1}`;
            const summaryText = c.detail || c.summary || '';
            const latBadge = Number.isFinite(Number(c.latencyMs)) && Number(c.latencyMs) > 0
                ? `<span class="pill">${Number(c.latencyMs)}ms</span>`
                : '';
            const qa = c.quickAction && typeof c.quickAction === 'object' ? c.quickAction : null;
            let actionHtml = '';
            if (qa && qa.type === 'fix' && qa.fixAction) {
                actionHtml = `<button type="button" class="small primary" data-doc-fix="${esc(qa.fixAction)}">${esc(qa.label || '一键修复')}</button>`;
            }
            else if (qa && qa.type === 'jump' && qa.page) {
                actionHtml = `<button type="button" class="small" data-doc-jump-page="${esc(qa.page)}" data-doc-jump-target="${esc(qa.target || '')}">${esc(qa.label || '前往设置')}</button>`;
            }
            return (`<div class="wake-monitor-item">` +
                `<div class="wake-monitor-top"><strong>${esc(titleText)}</strong><div style="display:flex;gap:6px;align-items:center">${latBadge}${actionHtml}<span class="pill ${pillCls}">${pillText}</span></div></div>` +
                `<div class="meta">${esc(summaryText)}</div>` +
                (c.advice
                    ? `<div class="meta" style="color:var(--accent);margin-top:3px">建议：${esc(c.advice)}</div>`
                    : '') +
                `</div>`);
        })
            .join('');
        box.querySelectorAll('[data-doc-fix]').forEach((fixBtn) => {
            fixBtn.addEventListener('click', () => void triggerDoctorFix(fixBtn.dataset.docFix, fixBtn));
        });
        box.querySelectorAll('[data-doc-jump-page]').forEach((jmpBtn) => {
            jmpBtn.addEventListener('click', () => {
                const page = jmpBtn.dataset.docJumpPage;
                const target = jmpBtn.dataset.docJumpTarget;
                if (typeof setConsolePage === 'function' && page) {
                    setConsolePage(page, { focus: true });
                }
                if (target) {
                    setTimeout(() => {
                        presetNode(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    }, 80);
                }
            });
        });
        if (timeEl) {
            const nowStr = new Date().toLocaleTimeString('zh-CN', { hour12: false });
            timeEl.textContent = `更新于 ${nowStr}（${score}分 · ${okCount}/${r.checks.length} 正常）`;
        }
        if (typeof window.staggerRevealCards === 'function') {
            window.staggerRevealCards(box.querySelectorAll('.wake-monitor-item'), {
                baseDelay: 15,
                stepMs: 28,
                maxDelay: 240,
            });
        }
        if (manual) {
            showConsoleToast(`${failCount ? '⚠️' : '✅'} 体检完成（${score}/100）：${okCount} 正常，${warnCount} 注意，${failCount} 异常`);
        }
    }
    catch (err) {
        box.innerHTML = `<div class="meta err">体检请求失败：${esc(err?.message ?? err)}</div>`;
        if (manual)
            showConsoleToast('❌ 体检请求失败：' + (err?.message ?? err));
    }
    finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = origLabel || '立即全面体检';
        }
    }
}
presetNode('runDoctorBtn')?.addEventListener('click', () => void runConsoleDoctor({ manual: true }));
presetNode('doctorAutoHealBtn')?.addEventListener('click', function () {
    void triggerDoctorFix('auto_heal', this);
});
presetNode('doctorCopyReportBtn')?.addEventListener('click', async () => {
    if (!lastDoctorReportCache || !Array.isArray(lastDoctorReportCache.checks)) {
        await runConsoleDoctor({ manual: false });
    }
    const rep = lastDoctorReportCache;
    if (!rep || !Array.isArray(rep.checks)) {
        showConsoleToast('⚠️ 暂无可复制的体检报告');
        return;
    }
    const lines = [
        `### AGY哈基米 · 环境与架构体检报告 (${rep.score ?? '-'} / 100)`,
        `- 时间：${rep.checkedAt || new Date().toISOString()} · Node ${rep.nodeVersion || ''} · 耗时 ${rep.durationMs ?? 0}ms`,
        `- 结论：${redactDoctorText(rep.summary || '')}`,
        '',
        ...rep.checks.map((c) => {
            const icon = c.status === 'ok' ? '✅' : c.status === 'warn' ? '⚠️' : '❌';
            const adv = c.advice ? ` （建议：${redactDoctorText(c.advice)}）` : '';
            return `- ${icon} **${c.title || c.name}**：${redactDoctorText(c.detail || c.summary || '')}${adv}`;
        }),
    ];
    if (await copyTextWithFallback(lines.join('\n'))) {
        showConsoleToast('📋 已复制脱敏后的 Markdown 体检报告');
    }
    else {
        showConsoleToast('⚠️ 面板剪贴板受限，请重试');
    }
});
void runConsoleDoctor({ manual: false });
document.querySelectorAll('#obMcpAllowRulesList [data-copy-mcp-rule]').forEach((btn) => {
    btn.addEventListener('click', async () => {
        const rule = btn.getAttribute('data-copy-mcp-rule') || '';
        const msgEl = presetNode('obCopyMcpRulesMsg');
        const codeEl = btn.closest('.ob-copy-box')?.querySelector('.ob-mcp-rule-code');
        if (await copyTextWithFallback(rule)) {
            btn.textContent = '✅ 已复制';
            if (msgEl) {
                msgEl.textContent = `✅ 已复制 ${rule}，粘贴到 Antigravity 设置 → Permissions → MCP 添加为 Allow 即可。`;
                msgEl.className = 'meta ok';
            }
            showConsoleToast(`✅ 已复制 ${rule}`);
        }
        else {
            selectElementText(codeEl);
            if (msgEl) {
                msgEl.textContent = `⚠️ 面板剪贴板受限，已为你自动选中 ${rule}，直接按 Ctrl+C 复制即可。`;
                msgEl.className = 'meta err';
            }
            showConsoleToast(`已选中 ${rule}，请按 Ctrl+C 复制`);
        }
    });
});
presetNode('obCopyMcpRulesBtn')?.addEventListener('click', async () => {
    const rulesText = 'agy-hakimipara_onebot/*\nagy-hakimipara_onebot-host/*\nagy-hakimipara_web-search-safe/*';
    const msgEl = presetNode('obCopyMcpRulesMsg');
    if (await copyTextWithFallback(rulesText)) {
        if (msgEl) {
            msgEl.textContent =
                '✅ 已复制全部 3 条规则！请前往 Antigravity 设置 → Permissions → MCP 中逐条添加为 Allow。';
            msgEl.className = 'meta ok';
        }
        showConsoleToast('✅ 已复制 3 条客户端 MCP Allow 放行规则');
    }
    else {
        if (msgEl) {
            msgEl.textContent = '⚠️ 面板剪贴板受限，可点击上方各行「复制」按钮选中单条规则后按 Ctrl+C 复制。';
            msgEl.className = 'meta err';
        }
    }
});
presetNode('obMarkMcpDoneBtn')?.addEventListener('click', () => {
    const nextDone = !isObMcpAllowDone();
    setObMcpAllowDone(nextDone);
    renderObMcpChecklistItem();
    showConsoleToast(nextDone ? '✅ 已确认 MCP 放行规则（清单项已折叠）' : '已重新展开 MCP 放行规则');
});
async function saveOneBotLauncherConfig() {
    const msgEl = presetNode('obLauncherMsg');
    const body = {
        enabled: Boolean(presetNode('obLauncherEnabled')?.checked),
        autoRestart: Boolean(presetNode('obLauncherAutoRestart')?.checked),
        executablePath: presetNode('obLauncherPath')?.value?.trim() || '',
        args: presetNode('obLauncherArgs')?.value?.trim() || '',
        cwd: presetNode('obLauncherCwd')?.value?.trim() || '',
    };
    const r = await api('/api/onebot/launcher/config', 'POST', body);
    if (r?.ok) {
        renderOneBotLauncher(r, { fillForm: true });
        if (msgEl) {
            msgEl.textContent = '✅ 托管配置已保存';
            msgEl.className = 'meta ok';
        }
        showConsoleToast('✅ 协议端后台托管配置已保存');
        return true;
    }
    if (msgEl) {
        msgEl.textContent = '❌ ' + (r?.error || '保存失败');
        msgEl.className = 'meta err';
    }
    showConsoleToast('❌ ' + (r?.error || '保存失败'));
    return false;
}
async function runOneBotLauncherAction(action, triggerBtn) {
    const msgEl = presetNode('obLauncherMsg');
    if (triggerBtn)
        triggerBtn.disabled = true;
    try {
        if (action === 'start' || action === 'restart') {
            await saveOneBotLauncherConfig();
        }
        const r = await api('/api/onebot/launcher/action', 'POST', { action });
        if (r?.ok) {
            renderOneBotLauncher(r, { fillForm: false });
            const labelMap = {
                start: '已在后台无黑窗拉起协议端',
                stop: '已停止后台协议端',
                restart: '已重启协议端',
                clear_logs: '已清空接管日志',
            };
            if (msgEl) {
                msgEl.textContent = '✅ ' + (labelMap[action] || '操作成功');
                msgEl.className = 'meta ok';
            }
            showConsoleToast('✅ ' + (labelMap[action] || '操作成功'));
        }
        else {
            if (msgEl) {
                msgEl.textContent = '❌ ' + (r?.error || '操作失败');
                msgEl.className = 'meta err';
            }
            showConsoleToast('❌ ' + (r?.error || '操作失败'));
        }
    }
    finally {
        if (triggerBtn)
            triggerBtn.disabled = false;
    }
}
presetNode('obLauncherSaveBtn')?.addEventListener('click', () => void saveOneBotLauncherConfig());
presetNode('obLauncherStartBtn')?.addEventListener('click', function () {
    void runOneBotLauncherAction('start', this);
});
presetNode('obLauncherRestartBtn')?.addEventListener('click', function () {
    void runOneBotLauncherAction('restart', this);
});
presetNode('obLauncherStopBtn')?.addEventListener('click', function () {
    void runOneBotLauncherAction('stop', this);
});
presetNode('obLauncherRefreshBtn')?.addEventListener('click', () => void loadOneBotLauncherPanel({ fillForm: false }));
presetNode('obLauncherClearLogBtn')?.addEventListener('click', function () {
    void runOneBotLauncherAction('clear_logs', this);
});
