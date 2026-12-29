function updateNode(id) { return document.getElementById(id); }
class UpdateDialog {
    openBtn = updateNode('openUpdaterBtn');
    btnLabel = updateNode('updateBtnLabel');
    badgeDot = updateNode('updateBadgeDot');
    overlay = updateNode('updateModalOverlay');
    localVerEl = updateNode('updLocalVer');
    localChannelBadgeEl = updateNode('updLocalChannelBadge');
    localMetaEl = updateNode('updLocalMeta');
    remoteTitleEl = updateNode('updRemoteBoxTitle');
    remoteVerEl = updateNode('updRemoteVer');
    remoteMetaEl = updateNode('updRemoteMeta');
    betaToggleChk = updateNode('updBetaEnabledChk');
    betaActiveBadgeEl = updateNode('updBetaActiveBadge');
    channelBranchHintEl = updateNode('updChannelBranchHint');
    betaBranchRowEl = updateNode('updBetaBranchRow');
    betaBranchInputEl = updateNode('updBetaBranchInput');
    saveBetaBranchBtn = updateNode('updSaveBetaBranchBtn');
    dataDirEl = updateNode('updDataDirHint');
    progressWrapEl = updateNode('updProgressWrap');
    progressStageEl = updateNode('updProgressStage');
    progressSpeedEl = updateNode('updProgressSpeed');
    progressPctEl = updateNode('updProgressPct');
    progressBarEl = updateNode('updProgressBar');
    progressFillEl = updateNode('updProgressFill');
    progressStepsEl = updateNode('updProgressSteps');
    statusMsgEl = updateNode('updStatusMsg');
    checkBtn = updateNode('updCheckBtn');
    applyBtn = updateNode('updApplyBtn');
    closeBtn = updateNode('updCloseBtn');
    bannerEl = updateNode('updateAlertBanner');
    bannerTitleEl = updateNode('updateBannerTitle');
    bannerDescEl = updateNode('updateBannerDesc');
    bannerApplyBtn = updateNode('updateBannerApplyBtn');
    bannerDetailBtn = updateNode('updateBannerDetailBtn');
    bannerDismissBtn = updateNode('updateBannerDismissBtn');
    notifyOwnerChk = updateNode('updNotifyOwnerChk');
    DISMISS_STORAGE_KEY = 'hakimi_dismissed_update_key';
    cachedLocal = null;
    updateInProgress = false;
    currentRemoteUpdateKey = '';
    lastToastedUpdateKey = '';
    lastUpdateCheckAt = 0;
    activeChannel = 'stable';
    stableBranchName = 'main';
    betaBranchName = 'beta';
    remoteBranchAvailable = true;
    readDismissedUpdateKey() {
        try {
            return String(localStorage.getItem(this.DISMISS_STORAGE_KEY) || '');
        }
        catch {
            return '';
        }
    }
    saveDismissedUpdateKey(k) {
        try {
            localStorage.setItem(this.DISMISS_STORAGE_KEY, String(k || ''));
        }
        catch {
            globalThis.noteFallback?.('updater-shared:fallback:saveDismissedUpdateKey.setItem');
        }
    }
    syncChannelUi(updCfg = null) {
        if (updCfg && typeof updCfg === 'object') {
            const betaOn = typeof updCfg.betaEnabled === 'boolean' ? updCfg.betaEnabled : updCfg.channel === 'beta';
            this.activeChannel = betaOn ? 'beta' : 'stable';
            this.stableBranchName = String(updCfg.branch || 'main').trim() || 'main';
            this.betaBranchName = String(updCfg.betaBranch || 'beta').trim() || 'beta';
            if (this.betaBranchInputEl && document.activeElement !== this.betaBranchInputEl) {
                this.betaBranchInputEl.value = this.betaBranchName;
            }
        }
        const isBeta = this.activeChannel === 'beta';
        const curBranch = isBeta ? this.betaBranchName : this.stableBranchName;
        if (this.betaToggleChk) {
            this.betaToggleChk.checked = isBeta;
            this.betaToggleChk.setAttribute('aria-checked', isBeta ? 'true' : 'false');
        }
        if (this.betaActiveBadgeEl) {
            this.betaActiveBadgeEl.hidden = !isBeta;
        }
        if (this.channelBranchHintEl) {
            this.channelBranchHintEl.innerHTML = isBeta
                ? `已开启 Beta 尝鲜版更新（当前跟踪分支：<code>${esc(curBranch)}</code>）；关闭此开关即可随时切回正式版 <code>${esc(this.stableBranchName)}</code>。`
                : `默认关闭（当前跟随稳定正式版 <code>${esc(curBranch)}</code>）；单独打开后将检查并升级 Beta 分支的抢先测试更新。`;
        }
        if (this.betaBranchRowEl) {
            this.betaBranchRowEl.hidden = !isBeta;
        }
        if (this.remoteTitleEl) {
            this.remoteTitleEl.textContent = isBeta
                ? `GitHub 远端最新 Beta 版 (${curBranch})`
                : `GitHub 远端最新版本 (${curBranch})`;
        }
    }
    UPD_STEP_ORDER = ['download', 'sync', 'mcp', 'restart'];
    mapBackendStageToStep(stage) {
        const s = String(stage || '').toLowerCase();
        if (s === 'prepare' || s === 'remote' || s === 'download')
            return 'download';
        if (s === 'verify' || s === 'sync' || s === 'deps' || s === 'finalize')
            return 'sync';
        if (s === 'mcp')
            return 'mcp';
        if (s === 'restart' || s === 'done')
            return 'restart';
        return '';
    }
    formatUpdSpeed(bps) {
        const n = Number(bps) || 0;
        if (n <= 0)
            return '0 B/s';
        if (n >= 1024 * 1024)
            return `${(n / (1024 * 1024)).toFixed(2)} MB/s`;
        if (n >= 1024)
            return `${Math.round(n / 1024)} KB/s`;
        return `${Math.round(n)} B/s`;
    }
    formatUpdBytes(bytes) {
        const n = Number(bytes) || 0;
        if (n <= 0)
            return '';
        if (n >= 1024 * 1024)
            return `${(n / (1024 * 1024)).toFixed(1)} MB`;
        if (n >= 1024)
            return `${Math.round(n / 1024)} KB`;
        return `${Math.round(n)} B`;
    }
    // 更新液态玻璃进度条数值、实时网速、阶段文案与 4 步进度指示点
    setUpdateProgress(percent, stageText, { state = 'running', step = '', speedText = '', stalled = false } = {}) {
        if (!this.progressWrapEl)
            return;
        const pct = Math.min(100, Math.max(0, Math.round(Number(percent) || 0)));
        this.progressWrapEl.hidden = false;
        if (this.progressStageEl && stageText)
            this.progressStageEl.textContent = stageText;
        if (this.progressSpeedEl) {
            if (speedText) {
                this.progressSpeedEl.textContent = speedText;
                this.progressSpeedEl.hidden = false;
                this.progressSpeedEl.classList.toggle('is-stalled', Boolean(stalled));
            }
            else {
                this.progressSpeedEl.textContent = '';
                this.progressSpeedEl.hidden = true;
                this.progressSpeedEl.classList.remove('is-stalled');
            }
        }
        if (this.progressPctEl)
            this.progressPctEl.textContent = `${pct}%`;
        if (this.progressBarEl)
            this.progressBarEl.setAttribute('aria-valuenow', String(pct));
        if (this.progressFillEl) {
            this.progressFillEl.style.width = `${pct}%`;
            this.progressFillEl.classList.toggle('is-done', state === 'done');
            this.progressFillEl.classList.toggle('is-error', state === 'error');
        }
        if (this.progressStepsEl) {
            const activeIdx = step ? this.UPD_STEP_ORDER.indexOf(step) : -1;
            this.progressStepsEl.querySelectorAll('[data-upd-step]').forEach((el) => {
                const idx = this.UPD_STEP_ORDER.indexOf(el.dataset.updStep);
                const isDone = state === 'done' || (activeIdx >= 0 && idx >= 0 && idx < activeIdx);
                const isActive = state === 'running' && activeIdx >= 0 && idx === activeIdx;
                el.classList.toggle('is-done', isDone);
                el.classList.toggle('is-active', isActive);
            });
        }
    }
    resetUpdateProgress() {
        if (!this.progressWrapEl)
            return;
        this.progressWrapEl.hidden = true;
        if (this.progressStageEl)
            this.progressStageEl.textContent = '准备更新…';
        if (this.progressSpeedEl) {
            this.progressSpeedEl.textContent = '';
            this.progressSpeedEl.hidden = true;
            this.progressSpeedEl.classList.remove('is-stalled');
        }
        if (this.progressPctEl)
            this.progressPctEl.textContent = '0%';
        if (this.progressBarEl)
            this.progressBarEl.setAttribute('aria-valuenow', '0');
        if (this.progressFillEl) {
            this.progressFillEl.style.width = '0%';
            this.progressFillEl.classList.remove('is-done', 'is-error');
        }
    }
    fmtVer(ver) {
        const clean = String(ver || '2.0.0')
            .trim()
            .replace(/^v/i, '')
            .split('+')[0];
        if (!clean)
            return '2.0';
        if (clean.includes('-'))
            return clean;
        const parts = clean.split('.');
        return parts.length === 3 && parts[2] === '0' ? parts[0] + '.' + parts[1] : clean || '2.0';
    }
    renderLocalInfo(info, dataDir) {
        if (!info)
            return;
        this.cachedLocal = info;
        const disp = info.displayVersion || this.fmtVer(info.version);
        const isLocalBeta = info.channel === 'beta' || /-(?:beta|alpha|rc|preview)\b/i.test(String(info.version || ''));
        const shaPart = info.shortSha ? ` · ${info.shortSha}` : '';
        this.localVerEl.textContent = `v${disp}${shaPart}`;
        if (this.localChannelBadgeEl) {
            this.localChannelBadgeEl.hidden = !isLocalBeta;
            this.localChannelBadgeEl.textContent = info.branch && info.branch !== 'main' ? `Beta · ${info.branch}` : 'Beta';
        }
        const brandVerTxt = isLocalBeta && !disp.toLowerCase().includes('beta') ? `v${disp}·β` : `v${disp}`;
        const brandBadge = updateNode('brandVerBadge');
        if (brandBadge)
            brandBadge.textContent = brandVerTxt;
        const footerBadge = updateNode('footerVerBadge');
        if (footerBadge)
            footerBadge.textContent = brandVerTxt;
        const msgBits = [];
        if (info.commitMessage)
            msgBits.push(info.commitMessage);
        if (info.commitDate)
            msgBits.push(new Date(info.commitDate).toLocaleString('zh-CN', { hour12: false }));
        this.localMetaEl.textContent = msgBits.join(' ｜ ') || info.repo || '本地安装';
        if (dataDir) {
            this.dataDirEl.textContent = `📂 独立数据目录（更新期间自动保护）：${dataDir}`;
        }
        if (!this.openBtn.classList.contains('has-update')) {
            this.btnLabel.textContent = brandVerTxt;
        }
    }
    async runUpdateCheck({ silent = false, channelOverride = '' } = {}) {
        const reqChannel = channelOverride === 'beta' || channelOverride === 'stable' ? channelOverride : '';
        if (!silent) {
            this.checkBtn.disabled = true;
            const chanText = (reqChannel || this.activeChannel) === 'beta' ? 'Beta 尝鲜通道' : '正式版通道';
            this.statusMsgEl.textContent = `⏳ 正在连接 GitHub 检查 ${chanText} 最新版本…`;
            this.statusMsgEl.className = 'meta';
        }
        try {
            const qs = reqChannel ? `?channel=${encodeURIComponent(reqChannel)}` : '';
            const r = await api(`/api/system/update-check${qs}`);
            if (!r || !r.ok)
                throw new Error(r?.error || '检查更新失败');
            this.lastUpdateCheckAt = Date.now();
            if (r.updaterConfig) {
                this.syncChannelUi(r.updaterConfig);
            }
            else if (r.channel) {
                this.activeChannel = r.channel === 'beta' ? 'beta' : 'stable';
                this.syncChannelUi();
            }
            this.renderLocalInfo(r.local);
            if (this.notifyOwnerChk) {
                this.notifyOwnerChk.checked = r.notifyOwnerQQ === true;
            }
            const isBetaChan = (r.channel || this.activeChannel) === 'beta';
            const chanPrefix = isBetaChan ? 'Beta ' : '';
            const locDisp = r.local?.displayVersion || this.fmtVer(r.local?.version);
            if (r.branchExists === false) {
                this.remoteBranchAvailable = false;
                this.currentRemoteUpdateKey = '';
                this.openBtn.classList.remove('has-update');
                this.badgeDot.hidden = true;
                if (this.bannerEl)
                    this.bannerEl.hidden = true;
                this.remoteVerEl.textContent = '暂未发布';
                const targetBr = r.branch || this.betaBranchName || 'beta';
                this.remoteMetaEl.textContent = `远端仓库尚未推送 ${targetBr} 分支`;
                this.applyBtn.disabled = true;
                this.applyBtn.textContent = `🧪 远端暂无 ${targetBr} 分支`;
                if (!silent) {
                    this.statusMsgEl.textContent = `🧪 远端仓库暂未开设或推送「${targetBr}」分支；后续将测试更新推送到该分支后即可在此一键尝鲜（随时可切回正式版）。`;
                    this.statusMsgEl.className = 'meta';
                }
                return;
            }
            this.remoteBranchAvailable = true;
            this.renderAvailable(r, silent, isBetaChan, chanPrefix, locDisp);
        }
        catch (err) {
            if (!silent) {
                this.statusMsgEl.textContent = '❌ 检查失败：' + (err?.message ?? err);
                this.statusMsgEl.className = 'meta err';
            }
        }
        finally {
            if (!silent)
                this.checkBtn.disabled = false;
        }
    }
    renderRemoteVersion(rem) {
        const remDisp = rem.displayVersion ? rem.displayVersion : rem.version ? this.fmtVer(rem.version) : '';
        const remVerLabel = remDisp ? `v${remDisp}` : '未知版本';
        this.remoteVerEl.textContent = `${remVerLabel}${rem.shortSha ? ' · ' + rem.shortSha : ''}`;
        const remBits = [];
        if (rem.commitMessage)
            remBits.push(rem.commitMessage);
        if (rem.commitDate)
            remBits.push(new Date(rem.commitDate).toLocaleString('zh-CN', { hour12: false }));
        this.remoteMetaEl.textContent = remBits.join(' ｜ ') || rem.repo || '';
        return remDisp;
    }
    renderAvailable(r, silent, isBetaChan, chanPrefix, locDisp) {
        if (!this.updateInProgress)
            this.applyBtn.disabled = false;
        const rem = r.remote || {};
        const remDisp = this.renderRemoteVersion(rem);
        if (r.hasUpdate) {
            const shortSha = rem.shortSha || '';
            this.currentRemoteUpdateKey = `${isBetaChan ? 'beta' : 'stable'}:${remDisp ? `v${remDisp}` : 'commit'}@${shortSha}`;
            this.openBtn.classList.add('has-update');
            this.badgeDot.hidden = false;
            this.btnLabel.textContent = remDisp
                ? isBetaChan
                    ? `发现 Beta v${remDisp}`
                    : r.versionBump
                        ? `发现新版 v${remDisp}`
                        : `发现更新 v${remDisp}`
                : `发现${chanPrefix}更新 (${rem.shortSha || '新提交'})`;
            this.applyBtn.textContent = remDisp
                ? `🚀 立即升级至 ${chanPrefix}v${remDisp} 并热重启`
                : `🚀 立即升级至最新 ${chanPrefix}版本并热重启`;
            const notifyAvailableUpdate = (activeBannerEl) => {
                const isDismissed = this.readDismissedUpdateKey() === this.currentRemoteUpdateKey;
                if (this.bannerTitleEl) {
                    this.bannerTitleEl.textContent = isBetaChan
                        ? `🧪 发现插件 Beta 尝鲜更新 ${remDisp ? `v${remDisp}` : ''}（${rem.shortSha || '最新测试提交'}）`
                        : remDisp
                            ? r.versionBump
                                ? `🚀 发现插件新版本 v${remDisp}（当前本机 v${locDisp}）`
                                : `🔔 发现 v${remDisp} 新补丁（${rem.shortSha || '最新提交'}）`
                            : `🔔 发现新提交（${rem.shortSha || '最新提交'}）`;
                }
                if (this.bannerDescEl) {
                    const summary = rem.commitMessage
                        ? `更新内容：${rem.commitMessage}`
                        : '点击右侧按钮即可一键无损热更新';
                    const datePart = rem.commitDate
                        ? ` · ${new Date(rem.commitDate).toLocaleString('zh-CN', { hour12: false })}`
                        : '';
                    this.bannerDescEl.textContent = `${summary}${datePart}（独立数据目录白名单与猫猫记忆 100% 保留）`;
                }
                activeBannerEl.hidden = isDismissed;
                if (!isDismissed &&
                    this.lastToastedUpdateKey !== this.currentRemoteUpdateKey &&
                    typeof showConsoleToast === 'function') {
                    this.lastToastedUpdateKey = this.currentRemoteUpdateKey;
                    showConsoleToast(isBetaChan
                        ? `🧪 发现 Beta 尝鲜版更新 ${remDisp ? `v${remDisp}` : `(${rem.shortSha || '最新'})`}，点击顶部横幅或右上角按钮即可体验！`
                        : remDisp
                            ? `🚀 发现插件新版本 v${remDisp}，点击顶部横幅或右上角按钮即可一键热更新！`
                            : `🚀 发现 GitHub 新提交 (${rem.shortSha || '最新'})，点击顶部横幅或右上角按钮即可一键热更新！`);
                }
            };
            if (this.bannerEl) {
                notifyAvailableUpdate(this.bannerEl);
            }
            if (!silent) {
                const summary = rem.commitMessage || '点击下方按钮即可一键无损升级';
                this.statusMsgEl.textContent = isBetaChan
                    ? `🧪 发现 Beta 尝鲜更新 ${remDisp ? `v${remDisp} ` : ''}(${shortSha})：${rem.commitMessage || '点击下方按钮即可一键升级尝鲜'}`
                    : remDisp
                        ? r.versionBump
                            ? `🔔 发现新版本 v${remDisp}：${summary}`
                            : `🔔 发现 v${remDisp} 新补丁 (${shortSha})：${summary}`
                        : `🔔 发现新提交 (${rem.shortSha || ''})：${summary}`;
                this.statusMsgEl.className = 'meta ok';
            }
        }
        else {
            this.currentRemoteUpdateKey = '';
            this.openBtn.classList.remove('has-update');
            this.badgeDot.hidden = true;
            if (this.bannerEl)
                this.bannerEl.hidden = true;
            const isLocBeta = this.cachedLocal?.channel === 'beta' ||
                /-(?:beta|alpha|rc|preview)\b/i.test(String(this.cachedLocal?.version || ''));
            this.btnLabel.textContent =
                isLocBeta && !locDisp.toLowerCase().includes('beta') ? `v${locDisp}·β` : `v${locDisp}`;
            if (r.canSwitchToStable) {
                this.applyBtn.textContent = remDisp ? `↩ 切回正式版 v${remDisp} 并热重启` : '↩ 切回正式版并热重启';
                if (!silent) {
                    this.statusMsgEl.textContent = `↩ 当前本机运行的是 Beta 测试版（v${locDisp}），点击下方按钮可一键无损切回稳定正式版${remDisp ? ` v${remDisp}` : ''}。`;
                    this.statusMsgEl.className = 'meta ok';
                }
            }
            else {
                this.applyBtn.textContent = isBetaChan ? '🔄 强制从 Beta 分支覆盖重装' : '🔄 强制从 GitHub 覆盖重装';
                if (!silent) {
                    this.statusMsgEl.textContent = r.aheadOfRemote
                        ? `✨ 当前本机版本 (v${locDisp}) 领先于远端 ${isBetaChan ? 'Beta' : '正式版'} 分支（本地新提交尚未推送）`
                        : `✅ 当前 v${locDisp} 已是 GitHub ${isBetaChan ? 'Beta 尝鲜通道' : '正式版通道'}最新版本！`;
                    this.statusMsgEl.className = 'meta ok';
                }
            }
        }
    }
    bindChannels() {
        const { betaToggleChk, saveBetaBranchBtn } = this;
        betaToggleChk?.addEventListener('change', async () => {
            if (this.updateInProgress) {
                betaToggleChk.checked = this.activeChannel === 'beta';
                return;
            }
            const enableBeta = Boolean(betaToggleChk.checked);
            const nextChannel = enableBeta ? 'beta' : 'stable';
            this.activeChannel = nextChannel;
            this.syncChannelUi();
            this.resetUpdateProgress();
            betaToggleChk.disabled = true;
            try {
                const saved = await api('/api/system/update-channel', 'POST', { betaEnabled: enableBeta });
                if (saved?.ok && saved.updaterConfig) {
                    this.syncChannelUi(saved.updaterConfig);
                    if (typeof showConsoleToast === 'function') {
                        showConsoleToast(enableBeta
                            ? `🧪 已开启 Beta 尝鲜版更新（跟踪分支: ${saved.updaterConfig.betaBranch}）`
                            : `🛡️ 已关闭 Beta 尝鲜版开关（恢复跟随正式版: ${saved.updaterConfig.branch}）`);
                    }
                }
            }
            catch (err) {
                if (typeof showConsoleToast === 'function') {
                    showConsoleToast('⚠️ 保存 Beta 开关失败：' + (err?.message ?? err));
                }
            }
            finally {
                betaToggleChk.disabled = false;
            }
            void this.runUpdateCheck({ silent: false, channelOverride: nextChannel });
        });
        saveBetaBranchBtn?.addEventListener('click', async () => {
            if (this.updateInProgress)
                return;
            const nextBetaBranch = String(this.betaBranchInputEl?.value || '').trim() || 'beta';
            saveBetaBranchBtn.disabled = true;
            try {
                const r = await api('/api/system/update-channel', 'POST', {
                    betaEnabled: true,
                    betaBranch: nextBetaBranch,
                });
                if (!r?.ok)
                    throw new Error(r?.error || '保存分支失败');
                this.syncChannelUi(r.updaterConfig);
                if (typeof showConsoleToast === 'function') {
                    showConsoleToast(`🧪 Beta 跟踪分支已更新为：${r.updaterConfig?.betaBranch || nextBetaBranch}`);
                }
                void this.runUpdateCheck({ silent: false, channelOverride: 'beta' });
            }
            catch (err) {
                this.statusMsgEl.textContent = '❌ ' + (err?.message ?? err);
                this.statusMsgEl.className = 'meta err';
            }
            finally {
                saveBetaBranchBtn.disabled = false;
            }
        });
    }
    bindActions() {
        this.applyBtn.addEventListener('click', async () => {
            if (!this.remoteBranchAvailable)
                return;
            this.updateInProgress = true;
            this.applyBtn.disabled = true;
            this.checkBtn.disabled = true;
            let displayPct = 6;
            let displayStage = 'download';
            let lastSeenBytes = 0;
            let lastServerDataAt = 0;
            let lastByteChangeAt = Date.now();
            const isBetaApply = this.activeChannel === 'beta';
            const targetApplyBranch = isBetaApply
                ? String(this.betaBranchInputEl?.value || '').trim() || this.betaBranchName || 'beta'
                : this.stableBranchName || 'main';
            this.setUpdateProgress(displayPct, `正在连接更新服务（${isBetaApply ? `Beta: ${targetApplyBranch}` : `正式版: ${targetApplyBranch}`}）…`, { state: 'running', step: 'download', speedText: '连接测速中…' });
            this.statusMsgEl.textContent = `⏳ 正在从 GitHub (${targetApplyBranch}) 下载最新代码、校验完整性并同步插件目录（约需 5~25 秒，请勿关闭）…`;
            this.statusMsgEl.className = 'meta';
            let pollStopped = false;
            let progressPollInFlight = false;
            const progressPollTimer = setInterval(async () => {
                if (pollStopped || progressPollInFlight || document.hidden)
                    return;
                progressPollInFlight = true;
                try {
                    const pr = await api('/api/system/update-progress');
                    const p = pr?.progress;
                    if (!p)
                        return;
                    const now = Date.now();
                    const backendPct = Number(p.percent) || 0;
                    const step = this.mapBackendStageToStep(p.stage) || displayStage;
                    displayStage = step;
                    const bytesNow = Number(p.downloadedBytes) || 0;
                    const srvDataAt = Number(p.lastDataAt) || 0;
                    if (bytesNow > lastSeenBytes || srvDataAt > lastServerDataAt) {
                        lastSeenBytes = Math.max(lastSeenBytes, bytesNow);
                        lastServerDataAt = Math.max(lastServerDataAt, srvDataAt);
                        lastByteChangeAt = now;
                    }
                    const isNetStage = p.stage === 'remote' || p.stage === 'download';
                    const stallMs = now - lastByteChangeAt;
                    const stalled = isNetStage && p.stage === 'download' && stallMs >= 6000;
                    if (backendPct > displayPct) {
                        displayPct = backendPct;
                    }
                    else if (p.stage === 'download' && !stalled && displayPct < 58 && Number(p.speedBps) > 0) {
                        displayPct += 1;
                    }
                    let speedText = '';
                    if (isNetStage) {
                        if (stalled) {
                            speedText = `0 B/s · 网络疑似停滞 (${Math.floor(stallMs / 1000)}s)`;
                        }
                        else if (Number(p.speedBps) > 0) {
                            const dlTxt = this.formatUpdBytes(bytesNow);
                            const totTxt = Number(p.totalBytes) > 0 ? this.formatUpdBytes(p.totalBytes) : '';
                            const sizeTxt = dlTxt ? (totTxt ? `${dlTxt} / ${totTxt}` : dlTxt) : '';
                            speedText = sizeTxt ? `${this.formatUpdSpeed(p.speedBps)} · ${sizeTxt}` : this.formatUpdSpeed(p.speedBps);
                        }
                        else {
                            speedText = '连接测速中…';
                        }
                    }
                    if (p.stage === 'error') {
                        this.setUpdateProgress(displayPct, p.detail || '更新失败', { state: 'error', step });
                    }
                    else {
                        this.setUpdateProgress(displayPct, p.detail || '正在处理更新…', {
                            state: 'running',
                            step,
                            speedText,
                            stalled,
                        });
                    }
                }
                catch {
                    globalThis.noteFallback?.('updater-shared:fallback:initPluginSelfUpdater.api');
                }
            }, 350);
            try {
                let r = await api('/api/system/update-apply', 'POST', {
                    restart: true,
                    async: true,
                    betaEnabled: this.activeChannel === 'beta',
                    channel: this.activeChannel,
                    branch: targetApplyBranch,
                });
                if (!r || !r.ok)
                    throw new Error(r?.error || '在线更新失败');
                // 异步受理模式：轮询 /api/system/update-progress 直至落盘完成、热重启或报错，彻底绕开 MCP SDK 60 秒单次工具调用超时
                if (r.accepted === true)
                    r = await this.waitForUpdate(r);
                pollStopped = true;
                clearInterval(progressPollTimer);
                displayPct = Math.max(displayPct, 96);
                this.setUpdateProgress(displayPct, '更新写入完成，正在平滑热重启…', { state: 'running', step: 'restart' });
                this.statusMsgEl.textContent = `🎉 已更新至 v${r.current?.version || '2.0.0'} (${r.current?.shortSha || ''})！正在等待后台桥接平滑热重启（约 3~5 秒）…`;
                this.statusMsgEl.className = 'meta ok';
                await waitForBridgeRestart(this, r, displayPct);
            }
            catch (err) {
                pollStopped = true;
                clearInterval(progressPollTimer);
                this.setUpdateProgress(Math.max(10, displayPct), '更新失败：' + (err?.message ?? err), {
                    state: 'error',
                    step: displayStage,
                });
                this.statusMsgEl.textContent = '❌ 更新失败：' + (err?.message ?? err);
                this.statusMsgEl.className = 'meta err';
            }
            finally {
                this.updateInProgress = false;
                this.applyBtn.disabled = !this.remoteBranchAvailable;
                this.checkBtn.disabled = false;
            }
        });
    }
    async waitForUpdate(r) {
        const asyncStartAt = Date.now();
        const maxAsyncWaitMs = 300_000;
        const acceptedBootId = String(r.previousBootId || '').trim();
        let resolvedFromAsync = null;
        while (!resolvedFromAsync && Date.now() - asyncStartAt < maxAsyncWaitMs) {
            await new Promise((res) => setTimeout(res, 500));
            try {
                const pr = await api('/api/system/update-progress');
                const p = pr?.progress;
                if (p) {
                    if (p.stage === 'error' || p.ok === false) {
                        throw new Error(p.error || p.detail || '在线更新失败');
                    }
                    if (p.stage === 'restart' || p.stage === 'done' || p.ok === true) {
                        resolvedFromAsync = {
                            ok: true,
                            current: p.result?.current || null,
                            previousBootId: p.result?.previousBootId || acceptedBootId,
                            restarting: p.result?.restarting !== false,
                        };
                        break;
                    }
                    // 若后台已快速重启，新进程内存中的 progress 为空闲态，则通过 bootId 变化确认已成功重启
                    if (p.running === false && p.stage === 'idle' && Date.now() - asyncStartAt > 2500) {
                        const verCheck = await api('/api/system/version').catch(() => null);
                        const nextBoot = String(verCheck?.bootId || '').trim();
                        if (verCheck?.ok && acceptedBootId && nextBoot && nextBoot !== acceptedBootId) {
                            resolvedFromAsync = {
                                ok: true,
                                current: verCheck.local || null,
                                previousBootId: acceptedBootId,
                                restarting: true,
                            };
                            break;
                        }
                    }
                }
            }
            catch (pollErr) {
                if (pollErr &&
                    !pollErr.isMcpChannelError &&
                    /在线更新失败|更新失败|校验|解压|拉取/.test(String(pollErr.message || ''))) {
                    throw pollErr;
                }
                // 桥接重启瞬态断连：检查是否已在重启窗口内，交由下方 bootId 等待循环收尾
                if (Date.now() - asyncStartAt > 4000) {
                    const verCheck = await api('/api/system/version').catch(() => null);
                    const nextBoot = String(verCheck?.bootId || '').trim();
                    if (verCheck?.ok && acceptedBootId && nextBoot && nextBoot !== acceptedBootId) {
                        resolvedFromAsync = {
                            ok: true,
                            current: verCheck.local || null,
                            previousBootId: acceptedBootId,
                            restarting: true,
                        };
                        break;
                    }
                }
            }
        }
        if (!resolvedFromAsync) {
            throw new Error('在线更新等待超时（超过 5 分钟），请检查网络或手动刷新查看状态');
        }
        return resolvedFromAsync;
    }
    watch() {
        // 控制台加载 2.5 秒后先展示本地版本，再静默检查一次远端是否有新提交，之后每 30 分钟定期复检
        setTimeout(async () => {
            try {
                const st = await api('/api/status');
                if (st?.pluginVersion)
                    this.renderLocalInfo(st.pluginVersion, st.dataDir);
            }
            catch {
                globalThis.noteFallback?.('updater-shared:fallback:initPluginSelfUpdater.api');
            }
            void this.runUpdateCheck({ silent: true });
        }, 2500);
        setInterval(() => {
            if (document.hidden || this.updateInProgress)
                return;
            void this.runUpdateCheck({ silent: true });
        }, 30 * 60 * 1000);
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && !this.updateInProgress && Date.now() - this.lastUpdateCheckAt > 30 * 60 * 1000) {
                void this.runUpdateCheck({ silent: true });
            }
        });
    }
}
