function buildWhaleFallbackUrls() {
    const scheme = ['http:', ''].join('//');
    const portNum = Number(obBridgePort) || 3120;
    const localHost = ['127', '0', '0', '1'].join('.');
    const dockerHost = ['host', 'docker', 'internal'].join('.');
    return {
        localUrl: `${scheme}${localHost}:${portNum}/webhook/wechat`,
        dockerUrl: `${scheme}${dockerHost}:${portNum}/webhook/wechat`,
    };
}
function collectWhaleManagedLauncherFormPayload() {
    return {
        installPath: String(wechatFormControl('wxWhaleInstallPath')?.value || '').trim(),
        autoStart: Boolean(wechatFormControl('wxWhaleAutoStart')?.checked),
        zeroFocusSend: wechatFormControl('wxWhaleZeroFocus')
            ? Boolean(wechatFormControl('wxWhaleZeroFocus').checked)
            : true,
    };
}
function renderWhaleWechatPanel(whale, { fillForm = false } = {}) {
    if (!whale || typeof whale !== 'object')
        return;
    const wCfg = whale.config || {};
    const eps = whale.endpoints || {};
    const lSt = whale.launcher || {};
    const mCfg = wCfg.managedLauncher || lSt.config || {};
    const fb = buildWhaleFallbackUrls();
    const localUrlEl = wechatFormControl('wxWhaleLocalUrl');
    if (localUrlEl)
        localUrlEl.textContent = String(eps.localWebhookUrl || fb.localUrl);
    const dockerUrlEl = wechatFormControl('wxWhaleDockerUrl');
    if (dockerUrlEl) {
        const preferredDocker = wCfg.dedicatedPort >= 1024 && wCfg.dockerBindAll && eps.linuxDockerBridgeUrl
            ? eps.linuxDockerBridgeUrl
            : eps.dockerDesktopWebhookUrl || fb.dockerUrl;
        dockerUrlEl.textContent = String(preferredDocker);
    }
    const badgeEl = wechatFormControl('wxWhaleStatusBadge');
    if (badgeEl) {
        if (whale.online) {
            const kind = whale.bridgeKind === 'linux-docker' ? 'Docker 桥在线' : 'Windows 4.x 桥在线';
            badgeEl.textContent = whale.account ? `${kind} (${whale.account})` : kind;
            badgeEl.className = 'pill g';
        }
        else if (lSt.running) {
            badgeEl.textContent = '托管桥运行中 · 等待心跳';
            badgeEl.className = 'pill y';
        }
        else if (wCfg.enabled) {
            badgeEl.textContent = '已启用 · 等待桥心跳';
            badgeEl.className = 'pill y';
        }
        else {
            badgeEl.textContent = '未启用';
            badgeEl.className = 'pill';
        }
    }
    const launchBadgeEl = wechatFormControl('wxWhaleLauncherBadge');
    if (launchBadgeEl) {
        if (lSt.running) {
            const drvTag = lSt.activeDriverVersion ? ` · wechatauto ${lSt.activeDriverVersion}` : '';
            launchBadgeEl.textContent = `托管运行中 (PID ${lSt.pid || '?'}${drvTag})`;
            launchBadgeEl.className = 'pill g';
        }
        else if (lSt.lastError) {
            launchBadgeEl.textContent = '启动异常';
            launchBadgeEl.className = 'pill y';
        }
        else {
            launchBadgeEl.textContent = '未启动';
            launchBadgeEl.className = 'pill';
        }
    }
    const detectedInfoEl = wechatFormControl('wxWhaleDetectedInfo');
    if (detectedInfoEl) {
        const det = whale.detected || lSt.detected || null;
        if (lSt.running) {
            const flv = lSt.activeFlavor === 'webrige'
                ? 'Webrige'
                : lSt.activeFlavor === 'whale_girl'
                    ? 'whale_girl'
                    : lSt.activeFlavor || '外部桥';
            const drv = lSt.activeDriverVersion ? ` (wechatauto ${lSt.activeDriverVersion})` : '';
            const rootTxt = lSt.activeInstallRoot ? ` · 目录: ${lSt.activeInstallRoot}` : '';
            detectedInfoEl.textContent = `当前托管: ${flv}${drv}${rootTxt}`;
            detectedInfoEl.className = 'meta u-mt-6 ok';
        }
        else if (lSt.lastError) {
            detectedInfoEl.textContent = `托管启动异常: ${lSt.lastError}`;
            detectedInfoEl.className = 'meta u-mt-6 err';
        }
        else if (det && det.ok && det.preferred) {
            const p = det.preferred;
            const drv = p.driverVersion ? ` (wechatauto ${p.driverVersion})` : '';
            const extraCnt = Array.isArray(det.candidates) && det.candidates.length > 1
                ? `（共识别到 ${det.candidates.length} 个候选目录，已自动优选高版本驱动）`
                : '';
            detectedInfoEl.textContent = `已识别本机 4.x 桥: ${p.label || p.flavor}${drv} · ${p.installRoot}${extraCnt}`;
            detectedInfoEl.className = 'meta u-mt-6 ok';
        }
        else if (det && det.ok === false) {
            detectedInfoEl.textContent =
                '未在默认目录扫描到 Webrige 或 whale_girl；请先安装任一软件，或在下方粘贴其安装目录路径。';
            detectedInfoEl.className = 'meta u-mt-6 err';
        }
    }
    showWhaleDiagnostics(whale, wCfg, mCfg, fillForm);
}
function showWhaleDiagnostics(whale, wCfg, mCfg, fillForm) {
    if (Array.isArray(whale.logs)) {
        const logPre = wechatFormControl('wxWhaleLauncherLogs');
        if (logPre) {
            if (whale.logs.length > 0) {
                logPre.textContent = whale.logs
                    .map((l) => {
                    const t = l.ts ? new Date(l.ts).toLocaleTimeString('zh-CN', { hour12: false }) : '';
                    return `[${t}][${l.stream || 'out'}] ${l.text}`;
                })
                    .join('\n');
                logPre.scrollTop = logPre.scrollHeight;
            }
            else {
                logPre.textContent = '暂无托管微信 4.x 桥日志（点击「一键托管启动 4.x 桥」后在此实时显示脱敏输出）。';
            }
        }
    }
    const tokenHintEl = wechatFormControl('wxWhaleTokenHint');
    if (tokenHintEl) {
        if (wxWhalePlainTokenCache) {
            tokenHintEl.textContent = '已就绪：可直接点击右侧按钮复制令牌或一键复制启动命令。';
        }
        else if (wCfg.hasInboundToken && wCfg.inboundTokenPreview) {
            tokenHintEl.textContent = `当前已保存令牌：${wCfg.inboundTokenPreview}（如需查看完整明文可点「重新生成令牌」或填入自定义令牌保存）。`;
        }
        else {
            tokenHintEl.textContent = '独立于控制台管理令牌，首次勾选启用或一键托管启动时自动生成 40 位随机令牌。';
        }
    }
    const metaEl = wechatFormControl('wxWhaleRuntimeMeta');
    if (metaEl) {
        const parts = [];
        if (whale.online) {
            parts.push(`心跳正常${whale.wechatPid ? ` (PID ${whale.wechatPid})` : ''}`);
        }
        else if (whale.lastHeartbeatAt > 0) {
            parts.push('心跳已超时离线');
        }
        else {
            parts.push('尚未收到外部桥心跳');
        }
        parts.push(`已映射 ${Number(whale.mappedGroups) || 0} 群 / ${Number(whale.mappedFriends) || 0} 好友`);
        if (whale.totalInbound > 0) {
            parts.push(`收 ${whale.totalInbound} / 回 ${whale.totalReplied}`);
        }
        const ob = whale.outbox || {};
        const pendingTotal = (Number(ob.pendingStickers) || 0) +
            (Number(ob.pendingAsyncTexts) || 0) +
            (Number(ob.pendingCare) || 0) +
            (Number(ob.pendingBridgeActions) || 0) +
            (Number(ob.pendingPat) || 0);
        if (pendingTotal > 0) {
            parts.push(`待投递动作 ${pendingTotal}`);
        }
        if (whale.dedicatedServer?.listening) {
            parts.push(`隔离端口 ${whale.dedicatedServer.host}:${whale.dedicatedServer.port}`);
        }
        else if (whale.dedicatedServer?.error) {
            parts.push(`隔离端口异常: ${whale.dedicatedServer.error}`);
        }
        metaEl.textContent = parts.join(' · ');
    }
    if (fillForm || !wxWhaleFormLoaded) {
        wxWhaleFormLoaded = true;
        const enEl = wechatFormControl('wxWhaleEnabled');
        if (enEl)
            enEl.checked = wCfg.enabled === true;
        const atEl = wechatFormControl('wxWhaleRequireAt');
        if (atEl)
            atEl.checked = wCfg.groupRequireAt !== false;
        const bwEl = wechatFormControl('wxWhaleBypassWl');
        if (bwEl)
            bwEl.checked = wCfg.bypassWhitelist === true;
        const dpEl = wechatFormControl('wxWhaleDedicatedPort');
        if (dpEl)
            dpEl.value = wCfg.dedicatedPort > 0 ? String(wCfg.dedicatedPort) : '';
        const bindEl = wechatFormControl('wxWhaleDockerBindAll');
        if (bindEl)
            bindEl.checked = wCfg.dockerBindAll === true;
        const instPathEl = wechatFormControl('wxWhaleInstallPath');
        if (instPathEl && mCfg.installPath !== undefined)
            instPathEl.value = String(mCfg.installPath || '');
        const autoEl = wechatFormControl('wxWhaleAutoStart');
        if (autoEl)
            autoEl.checked = mCfg.autoStart === true;
        const zfEl = wechatFormControl('wxWhaleZeroFocus');
        if (zfEl)
            zfEl.checked = mCfg.zeroFocusSend !== false;
    }
}
async function refreshWhaleWechatStatus({ probeInstalls = false, logs = true } = {}) {
    try {
        const qs = `?probeInstalls=${probeInstalls ? '1' : '0'}&logs=${logs ? '1' : '0'}`;
        const r = await api(('/api/wechat/whale/status' + qs));
        if (r?.ok)
            renderWhaleWechatPanel(r, { fillForm: false });
    }
    catch {
        globalThis.noteFallback?.('onboarding-wechat:fallback:refreshWhaleWechatStatus.api');
    }
}
async function runWhaleManagedLauncherAction(action, triggerBtn) {
    const msgEl = wechatFormControl('wxWhaleMsg');
    if (triggerBtn)
        triggerBtn.disabled = true;
    if (msgEl) {
        const progressMap = {
            start: '正在托管启动微信 4.x 桥进程…',
            restart: '正在重启微信 4.x 桥进程…',
            stop: '正在停止托管微信 4.x 桥进程…',
            clear_logs: '正在清空日志…',
        };
        msgEl.textContent = progressMap[action] || '执行中…';
        msgEl.className = 'meta';
    }
    try {
        const managedLauncher = collectWhaleManagedLauncherFormPayload();
        const ownerWechatId = String(wechatFormControl('wxDualOwnerId')?.value || '').trim();
        const r = await api('/api/wechat/whale/launcher/action', 'POST', {
            action,
            installPath: managedLauncher.installPath,
            managedLauncher,
            ...(action === 'start' || action === 'restart' ? { ownerWechatId } : {}),
        });
        if (r?.generatedToken) {
            wxWhalePlainTokenCache = String(r.generatedToken);
            const tokInput = wechatFormControl('wxWhaleTokenInput');
            if (tokInput)
                tokInput.value = wxWhalePlainTokenCache;
        }
        if (r?.ok) {
            renderWhaleWechatPanel(r, { fillForm: action === 'start' || action === 'restart' });
            if (action === 'start' || action === 'restart') {
                const logDet = wechatFormControl('wxWhaleLauncherLogDetails');
                if (logDet)
                    logDet.open = true;
            }
            const doneMap = {
                start: '已在后台隔离拉起外部微信 4.x 桥进程',
                restart: '已重启外部微信 4.x 桥进程',
                stop: '已停止托管的微信 4.x 桥进程',
                clear_logs: '已清空托管微信 4.x 桥日志',
            };
            const doneTxt = doneMap[action] || '操作已完成';
            if (msgEl) {
                msgEl.textContent = doneTxt;
                msgEl.className = 'meta ok';
            }
            showConsoleToast(doneTxt);
            setTimeout(() => void refreshWhaleWechatStatus({ probeInstalls: false, logs: true }), 1600);
        }
        else {
            if (r && typeof r === 'object')
                renderWhaleWechatPanel(r, { fillForm: false });
            const errTxt = r?.error || '托管启动器操作失败';
            if (msgEl) {
                msgEl.textContent = errTxt;
                msgEl.className = 'meta err';
            }
            showConsoleToast(errTxt);
        }
    }
    catch (err) {
        const errTxt = err?.message ?? String(err);
        if (msgEl) {
            msgEl.textContent = errTxt;
            msgEl.className = 'meta err';
        }
        showConsoleToast(errTxt);
    }
    finally {
        if (triggerBtn)
            triggerBtn.disabled = false;
    }
}
async function saveWhaleWechatConfig({ regenerateToken = false } = {}) {
    const msgEl = wechatFormControl('wxWhaleMsg');
    if (msgEl) {
        msgEl.textContent = regenerateToken ? '正在重新生成令牌…' : '保存中…';
        msgEl.className = 'meta';
    }
    const tokInput = wechatFormControl('wxWhaleTokenInput');
    const typedToken = String(tokInput?.value || '').trim();
    const rawPort = String(wechatFormControl('wxWhaleDedicatedPort')?.value || '').trim();
    const payload = {
        enabled: regenerateToken ? true : Boolean(wechatFormControl('wxWhaleEnabled')?.checked),
        groupRequireAt: Boolean(wechatFormControl('wxWhaleRequireAt')?.checked),
        bypassWhitelist: Boolean(wechatFormControl('wxWhaleBypassWl')?.checked),
        dedicatedPort: rawPort ? Number(rawPort) : 0,
        dockerBindAll: Boolean(wechatFormControl('wxWhaleDockerBindAll')?.checked),
        ownerWechatId: String(wechatFormControl('wxDualOwnerId')?.value || '').trim(),
        managedLauncher: collectWhaleManagedLauncherFormPayload(),
        regenerateToken: Boolean(regenerateToken),
    };
    if (!regenerateToken && typedToken) {
        payload.inboundToken = typedToken;
    }
    const r = await api('/api/wechat/whale/config', 'POST', payload);
    if (r?.ok) {
        if (r.generatedToken) {
            wxWhalePlainTokenCache = String(r.generatedToken);
            if (tokInput)
                tokInput.value = wxWhalePlainTokenCache;
        }
        else if (typedToken) {
            wxWhalePlainTokenCache = typedToken;
        }
        renderWhaleWechatPanel(r, { fillForm: true });
        if (msgEl) {
            msgEl.textContent = r.generatedToken ? '已保存并生成新桥接令牌' : '微信 4.x 兼容网关配置已保存';
            msgEl.className = 'meta ok';
        }
        showConsoleToast(r.generatedToken ? '已生成并保存微信 4.x 桥接令牌' : '已保存微信 4.x 兼容网关配置');
        void loadWechatDualPanel({ fillForm: false });
        return;
    }
    if (msgEl) {
        msgEl.textContent = r?.error || '保存失败';
        msgEl.className = 'meta err';
    }
}
function currentWhaleTokenForCopy() {
    const typed = String(wechatFormControl('wxWhaleTokenInput')?.value || '').trim();
    return typed || wxWhalePlainTokenCache || '';
}
wechatFormControl('wxWhaleDetectBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const infoEl = wechatFormControl('wxWhaleDetectedInfo');
    const pathInput = wechatFormControl('wxWhaleInstallPath');
    const customPath = String(pathInput?.value || '').trim();
    if (infoEl) {
        infoEl.textContent = '正在扫描本机 Webrige / whale_girl 安装目录与驱动版本…';
        infoEl.className = 'meta u-mt-6';
    }
    try {
        const qs = customPath ? `?path=${encodeURIComponent(customPath)}` : '';
        const r = await api(('/api/wechat/whale/launcher/detect' + qs));
        if (r?.ok) {
            renderWhaleWechatPanel(r, { fillForm: false });
            const pref = r.detected?.preferred;
            if (pref && pathInput && !customPath) {
                pathInput.value = String(pref.installRoot || '');
            }
            if (pref) {
                showConsoleToast(`已识别 ${pref.label || pref.flavor}${pref.driverVersion ? ` (wechatauto ${pref.driverVersion})` : ''}`);
            }
            else {
                showConsoleToast('未扫描到 Webrige 或 whale_girl 安装目录');
            }
        }
        else if (infoEl) {
            infoEl.textContent = r?.error || '扫描失败';
            infoEl.className = 'meta u-mt-6 err';
        }
    }
    catch (err) {
        if (infoEl) {
            infoEl.textContent = err?.message ?? String(err);
            infoEl.className = 'meta u-mt-6 err';
        }
    }
    finally {
        this.disabled = false;
    }
});
wechatFormControl('wxWhaleLaunchStartBtn')?.addEventListener('click', function () {
    void runWhaleManagedLauncherAction('start', this);
});
wechatFormControl('wxWhaleLaunchRestartBtn')?.addEventListener('click', function () {
    void runWhaleManagedLauncherAction('restart', this);
});
wechatFormControl('wxWhaleLaunchStopBtn')?.addEventListener('click', function () {
    void runWhaleManagedLauncherAction('stop', this);
});
wechatFormControl('wxWhaleLaunchClearLogBtn')?.addEventListener('click', function () {
    void runWhaleManagedLauncherAction('clear_logs', this);
});
wechatFormControl('wxWhaleLaunchRefreshLogBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    try {
        await refreshWhaleWechatStatus({ probeInstalls: true, logs: true });
        showConsoleToast('已刷新微信 4.x 托管桥状态与日志');
    }
    finally {
        this.disabled = false;
    }
});
wechatFormControl('wxWhaleSaveBtn')?.addEventListener('click', () => void saveWhaleWechatConfig({ regenerateToken: false }));
wechatFormControl('wxWhaleRegenTokenBtn')?.addEventListener('click', () => void saveWhaleWechatConfig({ regenerateToken: true }));
wechatFormControl('wxWhaleToggleTokenBtn')?.addEventListener('click', function () {
    const inp = wechatFormControl('wxWhaleTokenInput');
    if (!inp)
        return;
    const nextType = inp.type === 'password' ? 'text' : 'password';
    inp.type = nextType;
    this.textContent = nextType === 'password' ? '显示' : '隐藏';
});
wechatFormControl('wxWhaleCopyTokenBtn')?.addEventListener('click', async () => {
    const tok = currentWhaleTokenForCopy();
    if (!tok) {
        showConsoleToast('当前令牌已脱敏隐藏，可点击「重新生成令牌」获取新明文令牌');
        return;
    }
    const ok = await copyTextWithFallback(tok);
    showConsoleToast(ok ? '已复制 WHALE_BOT_TOKEN 桥接鉴权令牌' : '自动复制失败，请点击「显示」后手动复制');
});
wechatFormControl('wxWhaleCopyLocalBtn')?.addEventListener('click', async () => {
    const u = (wechatFormControl('wxWhaleLocalUrl')?.textContent || '').trim();
    if (!u)
        return;
    const ok = await copyTextWithFallback(u);
    showConsoleToast(ok ? `已复制本机 WHALE_BOT_URL：${u}` : '自动复制失败，请手动选中地址复制');
});
wechatFormControl('wxWhaleCopyDockerBtn')?.addEventListener('click', async () => {
    const u = (wechatFormControl('wxWhaleDockerUrl')?.textContent || '').trim();
    if (!u)
        return;
    const ok = await copyTextWithFallback(u);
    showConsoleToast(ok ? `已复制 Docker 容器 WHALE_BOT_URL：${u}` : '自动复制失败，请手动选中地址复制');
});
wechatFormControl('wxWhaleCopyPsCmdBtn')?.addEventListener('click', async () => {
    const u = (wechatFormControl('wxWhaleLocalUrl')?.textContent || '').trim();
    const tok = currentWhaleTokenForCopy() || '<填入你的WHALE_BOT_TOKEN>';
    const cmd = `$env:WHALE_BOT_URL="${u}"; $env:WHALE_BOT_TOKEN="${tok}"; python -m bridge`;
    const ok = await copyTextWithFallback(cmd);
    showConsoleToast(ok ? '已复制 Windows PowerShell 微信 4.x 桥启动命令' : '复制失败，请手动复制地址与令牌');
});
wechatFormControl('wxWhaleCopyDockerEnvBtn')?.addEventListener('click', async () => {
    const u = (wechatFormControl('wxWhaleDockerUrl')?.textContent || '').trim();
    const tok = currentWhaleTokenForCopy() || '<填入你的WHALE_BOT_TOKEN>';
    const snippet = `-e WHALE_BOT_URL="${u}" -e WHALE_BOT_TOKEN="${tok}"`;
    const ok = await copyTextWithFallback(snippet);
    showConsoleToast(ok ? '已复制 Docker 容器桥环境变量参数' : '复制失败，请手动复制地址与令牌');
});
wechatFormControl('wxWhaleSyncContactsBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const msgEl = wechatFormControl('wxWhaleMsg');
    try {
        const r = await api('/api/wechat/whale/refresh-contacts', 'POST', {});
        if (r?.ok) {
            renderWhaleWechatPanel(r, { fillForm: false });
            if (msgEl) {
                msgEl.textContent = '已下发联系人同步指令，将在外部桥下次心跳（约 20 秒内）拉取';
                msgEl.className = 'meta ok';
            }
            showConsoleToast('已排队微信 4.x 联系人同步指令');
            setTimeout(() => void loadWechatDiscoveredChats({ page: 1 }), 21000);
        }
        else if (msgEl) {
            msgEl.textContent = r?.error || '下发同步指令失败';
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
