function setSidebarMonitorRow(rowId, dotId, nameId, valId, name, state, valText) {
    const row = document.getElementById(rowId);
    const dot = document.getElementById(dotId);
    const nameEl = document.getElementById(nameId);
    const valEl = document.getElementById(valId);
    if (nameEl && name != null)
        nameEl.textContent = String(name);
    if (valEl && valText != null)
        valEl.textContent = String(valText);
    if (dot) {
        dot.className = 'sm-ico' + (state ? ' ' + state : '');
    }
    if (row) {
        row.classList.toggle('is-err', state === 'err');
        row.classList.toggle('is-warn', state === 'warn');
    }
}
let bridgeUptimeBaseSec = null;
let bridgeUptimeSyncedAtMs = 0;
let bridgeUptimeTicker = null;
function getLiveBridgeUptimeSec() {
    if (bridgeUptimeBaseSec === null)
        return null;
    return bridgeUptimeBaseSec + Math.max(0, Math.floor((Date.now() - bridgeUptimeSyncedAtMs) / 1000));
}
function tickBridgeUptimeDisplay() {
    if (document.hidden)
        return;
    const sec = getLiveBridgeUptimeSec();
    if (sec === null)
        return;
    const formatted = formatObsUptime(sec);
    const smVal = document.getElementById('smValBridge');
    if (smVal && smVal.textContent !== formatted)
        smVal.textContent = formatted;
    const obsUp = document.getElementById('obsUptimeText');
    if (obsUp && currentConsolePage === 'overview') {
        if (obsUp.textContent !== formatted)
            obsUp.textContent = formatted;
    }
}
function syncBridgeUptimeClock(uptimeSec) {
    if (uptimeSec == null || !Number.isFinite(Number(uptimeSec))) {
        bridgeUptimeBaseSec = null;
        if (bridgeUptimeTicker) {
            clearInterval(bridgeUptimeTicker);
            bridgeUptimeTicker = null;
        }
        return;
    }
    bridgeUptimeBaseSec = Math.max(0, Math.floor(Number(uptimeSec)));
    bridgeUptimeSyncedAtMs = Date.now();
    if (!document.hidden && !bridgeUptimeTicker) {
        bridgeUptimeTicker = setInterval(tickBridgeUptimeDisplay, 1000);
    }
}
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        if (bridgeUptimeTicker) {
            clearInterval(bridgeUptimeTicker);
            bridgeUptimeTicker = null;
        }
    }
    else if (bridgeUptimeBaseSec !== null) {
        tickBridgeUptimeDisplay();
        if (!bridgeUptimeTicker) {
            bridgeUptimeTicker = setInterval(tickBridgeUptimeDisplay, 1000);
        }
    }
});
function setSidebarMonitorPill(state, text) {
    const pill = document.getElementById('smPill');
    const titleEl = document.getElementById('smTitle');
    if (pill)
        pill.className = 'sm-pill' + (state ? ' ' + state : '');
    if (titleEl)
        titleEl.textContent = text;
}
function renderSidebarServiceMonitor(status) {
    const leadDot = document.getElementById('smLeadDot');
    const titleEl = document.getElementById('smTitle');
    if (!leadDot || !titleEl)
        return;
    if (!status || typeof status !== 'object') {
        syncBridgeUptimeClock(null);
        setSidebarMonitorPill('err', '离线');
        setSidebarMonitorRow('smRowOnebot', 'smDotOnebot', 'smNameOnebot', 'smValOnebot', 'OneBot', 'err', '未知');
        setSidebarMonitorRow('smRowEngine', 'smDotEngine', 'smNameEngine', 'smValEngine', 'AGY 引擎', 'err', '离线');
        setSidebarMonitorRow('smRowBridge', 'smDotBridge', 'smNameBridge', 'smValBridge', 'Bridge', 'err', '已断开');
        return;
    }
    // 1. OneBot 客户端状态
    const ob = status.onebot || {};
    const obName = ob.implementation?.app_name ? String(ob.implementation.app_name) : 'OneBot';
    const obState = ob.connected && !ob.degraded ? 'ok' : ob.connected && ob.degraded ? 'warn' : 'err';
    const obVal = obState === 'ok' ? '在线' : obState === 'warn' ? '告警' : '离线';
    setSidebarMonitorRow('smRowOnebot', 'smDotOnebot', 'smNameOnebot', 'smValOnebot', obName, obState, obVal);
    // 2. 推理引擎状态
    const isAgy = (status.backend || currentBackend) === 'agy-cli';
    const agy = status.agy || {};
    const agyMode = String(agy.backend || '').trim();
    const isOpenAi = isAgy && agyMode === 'openai-compat';
    const isGeminiApi = isAgy && agyMode === 'gemini-api';
    const quotaFallback = Boolean(isAgy && agy.quotaFallbackActive);
    const isDirectOpenAi = isOpenAi && !quotaFallback;
    const isDirectGeminiApi = isGeminiApi && !quotaFallback;
    const isThresholdFb = quotaFallback && String(agy.quotaFallbackReason || '') === 'threshold';
    const renderServiceBudget = () => {
        const fbPctSuffix = agy.quotaPercent !== null && agy.quotaPercent !== undefined && Number.isFinite(Number(agy.quotaPercent))
            ? ` (${Number(agy.quotaPercent)}%)`
            : '';
        const useClientLs = isAgy && !quotaFallback && agyMode === 'client-ls';
        const ready = status.dshReady !== undefined ? Boolean(status.dshReady) : Boolean(status.dshConnected);
        const engineReady = isAgy
            ? agy.engineReady !== undefined
                ? Boolean(agy.engineReady)
                : isOpenAi
                    ? Boolean(agy.externalApi?.openaiReady ?? agy.externalApi?.hasOpenaiApiKey)
                    : isGeminiApi
                        ? Boolean(agy.externalApi?.geminiReady ?? agy.externalApi?.hasGeminiApiKey)
                        : useClientLs
                            ? Boolean(agy.clientLsConnected)
                            : agy.binaryExists !== undefined
                                ? Boolean(agy.binaryExists)
                                : ready
            : ready;
        const activeTurns = Number.isFinite(Number(agy.activeTurns)) ? Number(agy.activeTurns) : 0;
        const engName = isAgy
            ? isDirectOpenAi
                ? 'OpenAI API'
                : isDirectGeminiApi
                    ? 'Gemini API'
                    : quotaFallback
                        ? agy.quotaFallbackBackend === 'gemini-api'
                            ? 'Gemini API'
                            : 'OpenAI API'
                        : useClientLs
                            ? 'AGY 内置'
                            : 'AGY CLI'
            : '推理引擎';
        const engState = engineReady ? 'ok' : 'err';
        const engVal = engineReady
            ? activeTurns > 0
                ? `${quotaFallback ? (isThresholdFb ? '接管中' : '兜底中') : '思考中'} (${activeTurns})`
                : quotaFallback
                    ? isThresholdFb
                        ? `阈值接管${fbPctSuffix}`
                        : '429 兜底中'
                    : '运行中'
            : '未就绪';
        setSidebarMonitorRow('smRowEngine', 'smDotEngine', 'smNameEngine', 'smValEngine', engName, engState, engVal);
        // 3. Bridge 桥接运行状态与运行时长
        const uptimeSec = status.observability?.uptimeSec;
        syncBridgeUptimeClock(uptimeSec);
        const liveSec = getLiveBridgeUptimeSec();
        const bridgeVal = liveSec != null ? formatObsUptime(liveSec) : '运行中';
        setSidebarMonitorRow('smRowBridge', 'smDotBridge', 'smNameBridge', 'smValBridge', 'Bridge', 'ok', bridgeVal);
        // 顶部总览结论
        const states = [obState, engState, 'ok'];
        if (states.includes('err')) {
            setSidebarMonitorPill('err', '异常');
        }
        else if (states.includes('warn')) {
            setSidebarMonitorPill('warn', '告警');
        }
        else {
            setSidebarMonitorPill('ok', '正常');
        }
    };
    renderServiceBudget();
}
let lastOverviewCostFetchAt = 0;
async function refreshOverviewCostMetric({ force = false } = {}) {
    const costEl = document.getElementById('metricOverviewCost');
    const hintEl = document.getElementById('metricOverviewCostHint');
    if (!costEl || !hintEl)
        return;
    const now = Date.now();
    if (!force && lastOverviewCostFetchAt > 0 && now - lastOverviewCostFetchAt < 10_000)
        return;
    lastOverviewCostFetchAt = now;
    try {
        const [sumSettled, seriesSettled] = await Promise.allSettled([
            api('/api/tokens/summary?limit=1'),
            api('/api/tokens/series?hours=24&buckets=48'),
        ]);
        if (sumSettled.status !== 'fulfilled' || !sumSettled.value) {
            throw new Error('summary failed');
        }
        const r = sumSettled.value;
        const t = r?.totals || {};
        const sym = r?.symbol || '$';
        const totalCostText = typeof usageMoney === 'function' ? usageMoney(t.cost, sym) : `${sym}${Number(t.cost || 0).toFixed(2)}`;
        const seriesRes = seriesSettled.status === 'fulfilled' ? seriesSettled.value : null;
        let todayCost = null;
        if (seriesRes && Array.isArray(seriesRes.buckets)) {
            const startOfDay = new Date();
            startOfDay.setHours(0, 0, 0, 0);
            const todayMs = startOfDay.getTime();
            let sum = 0;
            for (const b of seriesRes.buckets) {
                const bt = Number(b?.t);
                if (Number.isFinite(bt) && bt >= todayMs) {
                    sum += Number(b?.cost) || 0;
                }
            }
            todayCost = sum;
        }
        const todaySym = seriesRes?.symbol || sym;
        const todayCostText = todayCost !== null
            ? typeof usageMoney === 'function'
                ? usageMoney(todayCost, todaySym)
                : `${todaySym}${Number(todayCost).toFixed(2)}`
            : totalCostText;
        costEl.textContent = todayCostText;
        hintEl.textContent = `累计花费 ${totalCostText} ↗`;
    }
    catch {
        if (costEl.textContent === '—')
            hintEl.textContent = '查看用量详情 ↗';
    }
}
function renderBackendConnection(status, isAgy) {
    const connection = document.getElementById('statusText');
    const ready = status.dshReady !== undefined ? Boolean(status.dshReady) : Boolean(status.dshConnected);
    if (isAgy) {
        const agy = status.agy || {};
        const agyMode = String(agy.backend || '').trim();
        const isOpenAi = agyMode === 'openai-compat';
        const isGeminiApi = agyMode === 'gemini-api';
        const quotaFallback = Boolean(agy.quotaFallbackActive);
        const isDirectOpenAi = isOpenAi && !quotaFallback;
        const isDirectGeminiApi = isGeminiApi && !quotaFallback;
        const isThresholdFb = quotaFallback && String(agy.quotaFallbackReason || '') === 'threshold';
        const useClientLs = !quotaFallback && agyMode === 'client-ls';
        const extCfg = agy.externalApi || {};
        const activeModelDisplay = isOpenAi
            ? extCfg.openaiModel || agy.defaultModel || currentLiveModel || 'OpenAI API'
            : isGeminiApi
                ? extCfg.geminiModel || agy.defaultModel || currentLiveModel || 'Gemini API'
                : agy.defaultModel || currentLiveModel || 'Antigravity';
        const agyReady = agy.engineReady !== undefined
            ? Boolean(agy.engineReady)
            : isOpenAi
                ? Boolean(extCfg.openaiReady ?? extCfg.hasOpenaiApiKey)
                : isGeminiApi
                    ? Boolean(extCfg.geminiReady ?? extCfg.hasGeminiApiKey)
                    : useClientLs
                        ? Boolean(agy.clientLsConnected)
                        : agy.binaryExists !== undefined
                            ? Boolean(agy.binaryExists)
                            : ready;
        const renderActiveTurns = () => {
            const activeTurns = Number.isFinite(Number(agy.activeTurns)) ? Number(agy.activeTurns) : currentActiveTurns;
            updateLiveActiveBadge(activeTurns);
            const fallbackEffort = quotaFallback && isOpenAi ? externalEffortLabel(extCfg) : '';
            if (activeModelDisplay)
                updateLiveModelChip(activeModelDisplay, fallbackEffort || (isOpenAi || isGeminiApi ? 'none' : agy.defaultEffort));
            const activeEngineShort = isDirectOpenAi
                ? 'OpenAI API'
                : isDirectGeminiApi
                    ? 'Gemini API'
                    : quotaFallback
                        ? `${isThresholdFb ? '阈值接管' : '429 兜底'} · ${activeModelDisplay}`
                        : useClientLs
                            ? '客户端引擎'
                            : 'AGY CLI';
            const provEl = document.getElementById('dshProviderText');
            if (provEl)
                provEl.textContent = activeEngineShort;
            if (!agyReady) {
                connection.textContent = isOpenAi
                    ? 'OpenAI API 未配置'
                    : isGeminiApi
                        ? 'Gemini API 未配置'
                        : useClientLs
                            ? '客户端引擎未连接'
                            : 'AGY CLI 未就绪';
                connection.className = 'status-badge offline';
            }
            else if (activeTurns > 0) {
                connection.textContent = `${activeEngineShort} 思考中 (${activeTurns})`;
                connection.className = 'status-badge online';
            }
            else {
                const pctText = agy.quotaPercent !== null &&
                    agy.quotaPercent !== undefined &&
                    Number.isFinite(Number(agy.quotaPercent)) &&
                    Number(agy.quotaThresholdPercent) > 0
                    ? ` (剩余 ${Number(agy.quotaPercent)}% · 阈值 ${Number(agy.quotaThresholdPercent)}%)`
                    : '';
                connection.textContent = isDirectOpenAi
                    ? 'OpenAI 兼容 API 就绪'
                    : isDirectGeminiApi
                        ? 'Gemini 官方 API 就绪'
                        : quotaFallback
                            ? isThresholdFb
                                ? `阈值接管中 · ${activeModelDisplay}${pctText}`
                                : `额度兜底中 · ${activeModelDisplay}`
                            : useClientLs
                                ? '客户端引擎就绪'
                                : 'AGY CLI (Ultra) 就绪';
                connection.className = 'status-badge online';
            }
            if (currentConsolePage === 'live' && !document.hidden && typeof ensureLiveStream === 'function')
                ensureLiveStream();
        };
        renderActiveTurns();
    }
    else {
        connection.textContent = ready ? '推理引擎已连接' : '推理引擎未连接';
        connection.className = 'status-badge ' + (ready ? 'online' : 'offline');
    }
}
function updateOverview(status, _modeLabel) {
    lastKnownStatus = status;
    const pv = status?.pluginVersion && typeof status.pluginVersion === 'object' ? status.pluginVersion : null;
    const dispVer = String(pv?.displayVersion || status?.version || pv?.version || '').trim();
    if (dispVer) {
        const isBetaLoc = pv?.channel === 'beta' || /-(?:beta|alpha|rc|preview)\b/i.test(String(pv?.version || dispVer));
        const verTxt = isBetaLoc && !dispVer.toLowerCase().includes('beta') ? `v${dispVer}·β` : `v${dispVer}`;
        const brandBadge = document.getElementById('brandVerBadge');
        if (brandBadge)
            brandBadge.textContent = verTxt;
        const footerBadge = document.getElementById('footerVerBadge');
        if (footerBadge)
            footerBadge.textContent = verTxt;
        const updLabel = document.getElementById('updateBtnLabel');
        const openUpdBtn = document.getElementById('openUpdaterBtn');
        if (updLabel && !openUpdBtn?.classList.contains('has-update')) {
            updLabel.textContent = verTxt;
        }
    }
    if (status.backend)
        currentBackend = String(status.backend);
    const isAgy = currentBackend === 'agy-cli';
    applyBackendBranding(status);
    renderBackendConnection(status, isAgy);
    if (typeof syncLiveInjectWhitelist === 'function') {
        syncLiveInjectWhitelist(status.allowGroups || [], status.allowPrivate || []);
    }
    const obStatus = status.onebot || status.onebot;
    renderOnebotHealth(obStatus);
    renderObservabilityCard(status.observability);
    if (status.ffmpeg && typeof status.ffmpeg === 'object') {
        renderFfmpegCapabilityStatus(status.ffmpeg);
    }
    if (typeof renderBiliNavBadge === 'function')
        renderBiliNavBadge(status.bilibili);
    const wxWsEl = document.getElementById('wxDualWsUrl');
    if (wxWsEl && status.wechat?.wsUrl) {
        wxWsEl.textContent = String(status.wechat.wsUrl);
    }
    if (typeof evaluateObQuotaRisk === 'function')
        evaluateObQuotaRisk();
    const applyOverviewStatus = () => {
        const groupCount = status.allowGroups?.length ?? 0;
        const privateCount = status.allowPrivate?.length ?? 0;
        const banner = document.getElementById('onboardingQuickBanner');
        if (banner) {
            const hasAllow = groupCount > 0 || privateCount > 0 || Boolean(status.ownerQQ);
            const obConn = Boolean(obStatus && obStatus.connected);
            const needGuide = !(obConn && hasAllow);
            if (banner.dataset)
                banner.dataset.shouldShow = needGuide ? '1' : '0';
            banner.hidden = currentConsolePage !== 'overview' || !needGuide;
            const bannerBtn = document.getElementById('onboardingBannerBtn');
            if (!obConn) {
                document.getElementById('onboardingBannerTitle').textContent =
                    '🔌 第一步：接入你的 OneBot v11 机器人（NapCat / LLOneBot / Lagrange）';
                document.getElementById('onboardingBannerDesc').textContent = status.reverseWsUrl
                    ? `推荐直接在机器人客户端添加反向 WebSocket 地址：${status.reverseWsUrl}，或点击右侧按钮进入向导配置。`
                    : '点击右侧按钮打开可视化接入向导，支持反向/正向 WebSocket 热切换与一键测试。';
                if (bannerBtn) {
                    bannerBtn.dataset.view = 'onboarding';
                    bannerBtn.textContent = '打开接入向导 →';
                }
            }
            else if (!hasAllow) {
                document.getElementById('onboardingBannerTitle').textContent =
                    '✅ OneBot 机器人已连上！还差最后一步：勾选白名单群或管理员 QQ';
                document.getElementById('onboardingBannerDesc').textContent =
                    '为安全起见默认不响应未授权群聊，点击右侧按钮直接勾选要让猫猫进驻的 QQ 群。';
                if (bannerBtn) {
                    bannerBtn.dataset.view = 'sessions';
                    bannerBtn.dataset.target = 'section-sessions';
                    bannerBtn.textContent = '前往勾选白名单 →';
                }
            }
        }
        const ovRole = document.getElementById('metricOverviewRole');
        const ovRoleHint = document.getElementById('metricOverviewRoleHint');
        if (ovRole)
            ovRole.textContent = status.role || '默认人格';
        if (ovRoleHint) {
            const stateText = status.roleMode === 'silent' ? '已静默' : '发言中';
            ovRoleHint.textContent = `${stateText} · 切换角色 ↗`;
        }
        if (currentConsolePage === 'overview' || lastOverviewCostFetchAt === 0) {
            void refreshOverviewCostMetric();
        }
        if (currentConsolePage === 'overview' || __ovExtrasFetchAt === 0) {
            void refreshOverviewExtras(status);
        }
        document.getElementById('accessSummary').textContent =
            '管理员 ' +
                (status.ownerQQ || '未设置') +
                ' · ' +
                groupCount +
                ' 个白名单群 · ' +
                privateCount +
                ' 位白名单好友';
        document.getElementById('lastUpdated').textContent =
            '状态同步于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
        document.getElementById('connectionAlert').hidden = true;
        const silent = status.roleMode === 'silent';
        const silentToggle = document.getElementById('silentToggle');
        if (silentToggle)
            silentToggle.checked = silent;
        const silentSeg = document.getElementById('ovSilentSeg');
        if (silentSeg) {
            const mode = silent ? 'silent' : 'active';
            silentSeg.querySelectorAll('[data-silent-mode]').forEach((btn) => {
                const on = btn.getAttribute('data-silent-mode') === mode;
                btn.classList.toggle('is-active', on);
                btn.setAttribute('aria-selected', on ? 'true' : 'false');
            });
            if (typeof window.mountLiquidSegmented === 'function' && !silentSeg.__lgSeg) {
                window.mountLiquidSegmented(silentSeg, {
                    itemSelector: '[data-silent-mode]',
                    activeClass: 'is-active',
                    onPick: (btn) => {
                        if (btn && !btn.classList.contains('is-active'))
                            btn.click();
                    },
                });
            }
            silentSeg.__lgSeg?.sync?.();
        }
        const silentStateText = document.getElementById('silentStateText');
        if (silentStateText) {
            silentStateText.textContent = silent ? '已静默' : '正常接话';
            silentStateText.classList.toggle('is-silent', silent);
        }
        renderSidebarServiceMonitor(status);
    };
    applyOverviewStatus();
}
function setConnectionError(error) {
    document.getElementById('statusText').className = 'status-badge offline';
    // 上游健康与首屏静态占位文字同步降级，避免通道异常时界面仍停留在「读取中 / 检测中」
    const isMcpChannelErr = Boolean(window.__CAT_MCP_APP__ &&
        (error?.isMcpChannelError ||
            /内嵌|MCP|握手超时/i.test(String(error?.message || ''))));
    document.getElementById('metricOnebot').textContent = '未知';
    document.getElementById('metricOnebot').className = '';
    document.getElementById('metricOnebotHint').textContent = isMcpChannelErr
        ? '点击右上角 🌐 在浏览器打开控制台'
        : '当前状态可能已过期';
    const roleHint = document.getElementById('metricOverviewRoleHint');
    if (roleHint && /读取中/.test(roleHint.textContent || ''))
        roleHint.textContent = '等待连接恢复';
    const costHint = document.getElementById('metricOverviewCostHint');
    if (costHint && /读取中/.test(costHint.textContent || ''))
        costHint.textContent = '等待连接恢复';
    const ffmpegEl = document.getElementById('ovStatFfmpeg');
    if (ffmpegEl && /检测中/.test(ffmpegEl.textContent || ''))
        ffmpegEl.textContent = '未知';
    document.getElementById('onebotWarn').style.display = 'none';
    const alert = document.getElementById('connectionAlert');
    if (error?.message === '未授权') {
        alert.textContent = '访问令牌无效或已取消输入。请使用启动日志中的控制台链接重新打开。';
    }
    else if (isMcpChannelErr) {
        const port = Number(window.__CAT_SIDECAR__?.bridgePort) || 3120;
        alert.textContent = `客户端内嵌通道未响应，请点击右上角 🌐 在浏览器打开（http://127.0.0.1:${port}/），或关闭并重开左侧「AGY哈基米控制台」标签页。`;
    }
    else {
        alert.textContent = '无法连接桥接服务，当前显示的是上次同步结果。请检查桥接是否运行，或刷新页面重试。';
    }
    alert.hidden = false;
    renderSidebarServiceMonitor(null);
}
