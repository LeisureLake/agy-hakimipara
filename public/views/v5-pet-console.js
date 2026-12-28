function renderPetFloatStatus(fl) {
    if (!fl?.ok)
        return;
    const masterChkEl = companionNode('petMasterEnableCheckbox');
    syncPetOverlayCompositorGuard(masterChkEl ? masterChkEl.checked : true, fl);
    const pill = companionNode('petFloatRuntimePill');
    const head = companionNode('petFloatHeadline');
    const desc = companionNode('petFloatDesc');
    const primaryBtn = companionNode('petFloatPrimaryBtn');
    const mirrorBtn = companionNode('petFloatMirrorSetupBtn');
    const pauseBtn = companionNode('petFloatPauseBtn');
    const scBadge = companionNode('petShortcutBadge');
    const artInstalled = renderPetArtwork(fl);
    if (scBadge && fl.shortcutHint)
        scBadge.textContent = fl.shortcutHint;
    const desk = fl.sidecar?.desktop || {};
    const installed = Boolean(fl.electronInstalled || desk.installed);
    const installing = Boolean(desk.installing);
    const floating = Boolean(desk.running && fl.sidecar?.where === 'desktop') || Boolean(desk.running);
    const curSize = fl.sidecar?.settings?.size || 'm';
    document.querySelectorAll('#petFloatSizeGroup [data-pet-size]').forEach((b) => {
        const on = b.dataset.petSize === curSize;
        b.classList.toggle('primary', on);
        b.classList.toggle('is-active', on);
    });
    companionNode('petFloatSizeGroup')?.__lgSeg?.sync?.({ immediate: true });
    if (installing) {
        const prog = desk.progress || {};
        const pct = prog.total > 0 ? Math.min(99, Math.round((prog.received / prog.total) * 100)) : 0;
        const phaseMap = {
            download: `正在下载悬浮运行时 ${pct}%`,
            verify: '正在校验 SHA-256…',
            unpack: '正在解压安装…',
        };
        const label = phaseMap[prog.phase] || '正在安装悬浮运行时…';
        if (pill) {
            setPetElTextKeepSvg(pill, label);
            pill.className = 'pill y';
        }
        if (head)
            setPetElTextKeepSvg(head, label);
        if (primaryBtn) {
            primaryBtn.disabled = true;
            setPetElTextKeepSvg(primaryBtn, label);
        }
        if (mirrorBtn)
            mirrorBtn.hidden = true;
        if (pauseBtn)
            pauseBtn.hidden = true;
        if (!petFloatPollTimer) {
            let __catPetFloatPollBusy = false;
            petFloatPollTimer = setInterval(() => {
                if (currentPersonaTab !== 'pet' ||
                    (typeof currentConsolePage !== 'undefined' && currentConsolePage !== 'persona')) {
                    clearInterval(petFloatPollTimer ?? undefined);
                    petFloatPollTimer = null;
                    return;
                }
                if (!canPollPetStatus(__catPetFloatPollBusy))
                    return;
                __catPetFloatPollBusy = true;
                void api('/api/pet/float-status')
                    .then((res) => {
                    renderPetFloatStatus(res);
                    if (!res?.sidecar?.desktop?.installing && petFloatPollTimer) {
                        clearInterval(petFloatPollTimer ?? undefined);
                        petFloatPollTimer = null;
                    }
                })
                    .catch(error => { if (error?.name !== 'AbortError')
                    globalThis.noteFallback?.('v5-pet-console:poll:floatingPet'); })
                    .finally(() => {
                    __catPetFloatPollBusy = false;
                });
            }, 1500);
        }
        return;
    }
    if (primaryBtn)
        primaryBtn.disabled = false;
    if (floating) {
        if (pill) {
            setPetElTextKeepSvg(pill, '已飘在桌面上');
            pill.className = 'pill g';
        }
        if (head)
            setPetElTextKeepSvg(head, `哈基米正在桌面上飘着陪你（按 ${fl.shortcutHint || 'Ctrl+Alt+H'} 一键隐藏/唤出）`);
        if (desc)
            desc.textContent =
                '鼠标穿过空白区域直达下层窗口；拖她会飘、甩她会反弹、塞到屏幕边缘会探头；右键她或点右侧按钮即可和她聊天或打开设置分页。';
        if (primaryBtn)
            setPetElTextKeepSvg(primaryBtn, '重新唤到最前');
        if (mirrorBtn)
            mirrorBtn.hidden = true;
        if (pauseBtn)
            pauseBtn.hidden = false;
    }
    else if (installed) {
        if (pill) {
            setPetElTextKeepSvg(pill, artInstalled ? '悬浮就绪（侧栏待命）' : '待下载立绘包 (~6.4MB)');
            pill.className = 'pill';
        }
        if (head)
            setPetElTextKeepSvg(head, '桌面透明置顶悬浮运行时已就绪');
        if (desc) {
            desc.textContent = artInstalled
                ? `点击右侧「让她飘到桌面上」即可跳出窗口浮在所有应用之上，支持 ${fl.shortcutHint || 'Ctrl+Alt+H'} 一键隐藏与截图看屏幕。`
                : 'Electron 悬浮引擎已就绪；点击右侧「下载立绘并飘到桌面上」自动补齐 6.4MB 立绘包即可跳到桌面！';
        }
        if (primaryBtn)
            setPetElTextKeepSvg(primaryBtn, artInstalled ? '让她飘到桌面上' : '下载立绘并飘到桌面上');
        if (mirrorBtn)
            mirrorBtn.hidden = artInstalled;
        if (pauseBtn)
            pauseBtn.hidden = true;
    }
    else {
        if (pill) {
            setPetElTextKeepSvg(pill, '待安装桌面悬浮 (~110MB)');
            pill.className = 'pill';
        }
        if (head)
            setPetElTextKeepSvg(head, '让她直接飘到桌面上（浮在所有应用之上）');
        if (primaryBtn)
            setPetElTextKeepSvg(primaryBtn, artInstalled ? '安装并飘到桌面上' : '一键下载全部并飘到桌面');
        if (mirrorBtn)
            mirrorBtn.hidden = false;
        if (pauseBtn)
            pauseBtn.hidden = true;
    }
}
const DEFAULT_HAGEMI_UPSTREAM_URL = ['https:/', 'github.com', 'KCFindstr', 'hagemi-pet-agy'].join('/');
function applyPetMasterSwitchDomState(isEnabled, snap = null, floatSnap = null) {
    syncPetOverlayCompositorGuard(Boolean(isEnabled), floatSnap);
    const masterChk = companionNode('petMasterEnableCheckbox');
    const masterTitle = companionNode('petMasterEnableTitle');
    const masterBar = companionNode('petMasterBar');
    const workspace = companionNode('petActiveWorkspace');
    const disabledNotice = companionNode('petDisabledNotice');
    const frame = companionNode('petPreviewFrame');
    const mcpInline = companionNode('petMcpInlineStage');
    const runtimePill = companionNode('petFloatRuntimePill');
    const statusPill = companionNode('petConsoleStatusPill');
    const repoLink = companionNode('petOpenUpstreamRepoLink');
    if (repoLink && !repoLink.getAttribute('href')) {
        repoLink.setAttribute('href', floatSnap?.upstreamRepoUrl || DEFAULT_HAGEMI_UPSTREAM_URL);
    }
    if (masterChk)
        masterChk.checked = Boolean(isEnabled);
    if (masterTitle) {
        masterTitle.innerHTML = isEnabled
            ? '<span class="lg-status-dot is-ok" aria-hidden="true"></span>启用哈基米悬浮桌宠（总开关）'
            : '<span class="lg-status-dot is-idle" aria-hidden="true"></span>哈基米悬浮桌宠已关闭（开启后立即唤醒）';
    }
    if (masterBar) {
        masterBar.classList.toggle('is-dormant', !isEnabled);
    }
    if (!isEnabled) {
        if (petFloatPollTimer) {
            clearInterval(petFloatPollTimer ?? undefined);
            petFloatPollTimer = null;
        }
        if (workspace)
            workspace.hidden = true;
        if (disabledNotice)
            disabledNotice.hidden = false;
        if (frame) {
            if (frame.getAttribute('src') && frame.getAttribute('src') !== 'about:blank') {
                frame.setAttribute('src', 'about:blank');
            }
            frame.hidden = true;
            frame.style.display = 'none';
        }
        if (mcpInline) {
            mcpInline.hidden = true;
            mcpInline.style.display = 'none';
        }
        if (runtimePill) {
            setPetElTextKeepSvg(runtimePill, '桌宠总开关已关闭');
            runtimePill.className = 'pill';
        }
        if (statusPill) {
            setPetElTextKeepSvg(statusPill, '已休眠关闭');
            statusPill.className = 'pill';
        }
        return;
    }
    if (workspace)
        workspace.hidden = false;
    if (disabledNotice)
        disabledNotice.hidden = true;
    const embedUrl = buildPetEmbedOrPopupUrl('embed');
    if (embedUrl) {
        if (mcpInline) {
            mcpInline.hidden = true;
            mcpInline.style.display = 'none';
        }
        if (frame) {
            frame.hidden = false;
            frame.style.display = 'block';
            if (frame.getAttribute('src') !== embedUrl) {
                frame.setAttribute('src', embedUrl);
            }
        }
    }
    else {
        if (frame) {
            frame.hidden = true;
            frame.style.display = 'none';
        }
        if (mcpInline) {
            mcpInline.hidden = false;
            mcpInline.style.display = 'flex';
        }
        void loadMcpCrossPetPose('idle');
    }
    void snap;
}
async function loadDesktopPetConsolePanel() {
    const repoLink = companionNode('petOpenUpstreamRepoLink');
    if (repoLink && !repoLink.getAttribute('href')) {
        repoLink.setAttribute('href', DEFAULT_HAGEMI_UPSTREAM_URL);
    }
    try {
        const [snap, floatSnap] = await Promise.all([
            api('/api/pet/status'),
            api('/api/pet/float-status').catch(() => null),
        ]);
        if (!snap?.ok)
            return;
        const cfg = snap.config || {};
        const isEnabled = cfg.enabled !== false;
        if (floatSnap?.upstreamRepoUrl && repoLink) {
            repoLink.setAttribute('href', floatSnap.upstreamRepoUrl);
        }
        if (floatSnap?.upstreamBaselineVersion) {
            const upPill = companionNode('petUpstreamVersionPill');
            if (upPill && !upPill.dataset.checked) {
                upPill.textContent = `上游基线 Hagemi v${floatSnap.upstreamBaselineVersion}`;
            }
        }
        applyPetMasterSwitchDomState(isEnabled, snap, floatSnap);
        if (isEnabled && floatSnap?.ok)
            renderPetFloatStatus(floatSnap);
        const setVal = (id, v) => {
            const el = companionNode(id);
            if (el && v !== undefined)
                el.value = String(v);
        };
        const setChk = (id, v) => {
            const el = companionNode(id);
            if (el)
                el.checked = Boolean(v);
        };
        setVal('petSkinSelect', cfg.skin || 'crosspet-hagemi');
        setVal('petCustomNameInput', cfg.petName || '');
        setVal('petFpsInput', cfg.fps || 12);
        setVal('petScaleInput', cfg.scale || 1);
        const fpsLbl = companionNode('petFpsVal');
        if (fpsLbl)
            fpsLbl.textContent = String(cfg.fps || 12);
        const scaleLbl = companionNode('petScaleVal');
        if (scaleLbl)
            scaleLbl.textContent = Number(cfg.scale || 1)
                .toFixed(2)
                .replace(/\.00$/, '.0');
        setChk('petFocusCheckbox', cfg.focusMode === true);
        setChk('petVoiceCheckbox', cfg.voiceEnabled === true);
        setChk('petSyncMemoryCheckbox', cfg.syncMemoryWithChat !== false);
        setChk('petFollowOwnerRoleCheckbox', cfg.followOwnerPrivateRole !== false);
        setChk('petMirrorBubbleCheckbox', cfg.mirrorCrossChannelBubble !== false);
        const mcpTitle = companionNode('petMcpInlineTitle');
        if (mcpTitle)
            mcpTitle.textContent = `${snap.displayName || '哈基米猫娘'}（CrossPet 立绘舞台）`;
        const mcpEmo = companionNode('petMcpInlineEmotion');
        if (mcpEmo)
            mcpEmo.textContent = `${snap.emotion || 'confident'}`;
        if (snap.lastBubble?.text) {
            const mcpBub = companionNode('petMcpInlineBubble');
            if (mcpBub)
                mcpBub.textContent = snap.lastBubble.text;
        }
        const statusPill = companionNode('petConsoleStatusPill');
        if (statusPill && isEnabled) {
            statusPill.className = 'pill g';
            setPetElTextKeepSvg(statusPill, cfg.focusMode ? '专注免打扰中' : `${snap.displayName || '哈基米'} · ${snap.workStatus || 'idle'}`);
        }
        const interopPill = companionNode('petConsoleInteropPill');
        if (interopPill && snap.interop) {
            const ch = ['桌面桌宠'];
            if (snap.interop.ownerQqConfigured)
                ch.push(`QQ(${snap.interop.ownerQq})`);
            if (snap.interop.ownerWechatConfigured)
                ch.push(`微信(${snap.interop.ownerWechatId})`);
            setPetElTextKeepSvg(interopPill, snap.interop.syncEnabled ? `猫的记忆互通：${ch.join(' ↔ ')}` : '桌宠独立记忆');
            interopPill.className = snap.interop.syncEnabled ? 'pill g' : 'pill';
        }
    }
    catch {
        globalThis.noteFallback?.('persona-companion-and-pet:fallback:loadDesktopPetConsolePanel.all');
    }
}
function bindPetArtwork() {
    companionNode('petFpsInput')?.addEventListener('input', function () {
        const el = companionNode('petFpsVal');
        if (el)
            el.textContent = this.value;
    });
    companionNode('petScaleInput')?.addEventListener('input', function () {
        const el = companionNode('petScaleVal');
        if (el)
            el.textContent = Number(this.value).toFixed(2).replace(/\.00$/, '.0');
    });
    const handleArtPackDownload = async (useMirror = false) => {
        const msg = companionNode('petConsoleMsg');
        const btn1 = companionNode('petArtInstallBtn');
        const btn2 = companionNode('petArtMirrorBtn');
        const pill = companionNode('petArtPackPill');
        if (btn1)
            btn1.disabled = true;
        if (btn2)
            btn2.disabled = true;
        if (pill) {
            pill.textContent = '⏳ 正在下载校验立绘包…';
            pill.className = 'pill y';
        }
        if (msg) {
            msg.textContent = useMirror
                ? '⚡ 正在通过 CDN 加速按需拉取 CrossPet 分层立绘包 (~6.4MB)…'
                : '⏳ 正在从 sticker-packs 分支按需下载并校验 CrossPet 分层立绘包 (~6.4MB)…';
            msg.className = 'meta';
        }
        try {
            const r = await api('/api/pet/art-pack/install', 'POST', { useMirror });
            if (r?.ok) {
                petCrossPetDataUrlCache.clear();
                if (msg) {
                    msg.textContent = `✅ CrossPet 分层立绘包已安装就绪（共 ${r.installedWebpCount || 238} 张 WebP，SHA-256 校验通过）！`;
                    msg.className = 'meta ok';
                }
                await loadDesktopPetConsolePanel();
                void loadMcpCrossPetPose('idle');
            }
            else if (msg) {
                msg.textContent = `❌ 下载立绘包失败：${r?.error || '未知错误'}`;
                msg.className = 'meta err';
            }
        }
        catch (err) {
            if (msg) {
                msg.textContent = `❌ 下载立绘包失败：${err?.message ?? err}`;
                msg.className = 'meta err';
            }
        }
        finally {
            if (btn1)
                btn1.disabled = false;
            if (btn2)
                btn2.disabled = false;
            const fl = await api('/api/pet/float-status').catch(() => null);
            if (fl?.ok)
                renderPetFloatStatus(fl);
        }
    };
    companionNode('petArtInstallBtn')?.addEventListener('click', () => {
        void handleArtPackDownload(false);
    });
    companionNode('petArtMirrorBtn')?.addEventListener('click', () => {
        void handleArtPackDownload(true);
    });
    companionNode('petArtUninstallBtn')?.addEventListener('click', async function () {
        const msg = companionNode('petConsoleMsg');
        this.disabled = true;
        try {
            const r = await api('/api/pet/art-pack/uninstall', 'POST', {});
            if (r?.ok) {
                petCrossPetDataUrlCache.clear();
                const freedMb = ((r.freedBytes || 0) / 1024 / 1024).toFixed(1);
                if (msg) {
                    msg.textContent = `🗑 已卸载 CrossPet 立绘包（释放 ${freedMb}MB 空间），预览舞台已平滑切回内置轻量矢量外观。`;
                    msg.className = 'meta ok';
                }
                await loadDesktopPetConsolePanel();
            }
            else if (msg) {
                msg.textContent = `❌ 卸载失败：${r?.error || '未知错误'}`;
                msg.className = 'meta err';
            }
        }
        catch (err) {
            if (msg) {
                msg.textContent = `❌ 卸载失败：${err?.message ?? err}`;
                msg.className = 'meta err';
            }
        }
        finally {
            this.disabled = false;
        }
    });
    return handleArtPackDownload;
}
function bindPetFloatActions(handleArtPackDownload) {
    const runFloatAction = async (action, extra = {}, okText = '') => {
        const msg = companionNode('petConsoleMsg');
        try {
            const r = await api('/api/pet/float-action', 'POST', { action, ...extra });
            if (r?.ok) {
                petCrossPetDataUrlCache.clear();
                if (msg && okText) {
                    msg.textContent = okText;
                    msg.className = 'meta ok';
                }
                const fl = await api('/api/pet/float-status').catch(() => null);
                if (fl?.ok)
                    renderPetFloatStatus(fl);
            }
            else if (msg) {
                msg.textContent = `❌ ${r?.error || '操作失败'}`;
                msg.className = 'meta err';
            }
            return r;
        }
        catch (err) {
            if (msg) {
                msg.textContent = `❌ ${err?.message ?? err}`;
                msg.className = 'meta err';
            }
            return null;
        }
    };
    companionNode('petFloatPrimaryBtn')?.addEventListener('click', async function () {
        this.disabled = true;
        try {
            const fl = await api('/api/pet/float-status').catch(() => null);
            if (fl?.electronInstalled) {
                await runFloatAction('resume', {}, '🪟 哈基米已飘到桌面上啦！（试试拖动她或右键和她聊天）');
            }
            else {
                await runFloatAction('setup', {}, '⏳ 已按需准备立绘包并开始后台下载校验官方 Electron 悬浮运行时，完成后将自动飘到桌面上…');
            }
        }
        finally {
            this.disabled = false;
        }
    });
    companionNode('petFloatMirrorSetupBtn')?.addEventListener('click', async function () {
        this.disabled = true;
        try {
            const mirrorUrl = `${'ht'}${'tps'}://npmmirror.com/mirrors/electron/`;
            const fl = await api('/api/pet/float-status').catch(() => null);
            if (fl?.electronInstalled && !fl?.artInstalled) {
                await handleArtPackDownload(true);
                await runFloatAction('resume', {}, '🪟 立绘包已通过 CDN 加速就绪，哈基米已飘到桌面上啦！');
            }
            else {
                await runFloatAction('setup', { mirror: mirrorUrl, useMirror: true }, '⚡ 已使用国内镜像开始极速下载安装立绘包与悬浮运行时…');
            }
        }
        finally {
            this.disabled = false;
        }
    });
    companionNode('petFloatPauseBtn')?.addEventListener('click', () => {
        void runFloatAction('pause', {}, '📥 哈基米挥挥手收回侧边栏啦');
    });
    companionNode('petFloatChatBtn')?.addEventListener('click', () => {
        void runFloatAction('chat', {}, '💬 已在桌面悬浮哈基米旁打开聊天框（点 📷 可让她看你的屏幕）');
    });
    companionNode('petFloatSettingsBtn')?.addEventListener('click', () => {
        void runFloatAction('settings', {}, '⚙️ 已打开桌面悬浮哈基米设置分页');
    });
    companionNode('petFloatCompactBtn')?.addEventListener('click', () => {
        void loadMcpCrossPetPose('compact');
        void runFloatAction('compact_demo', {}, '🧳 哈基米坐上行李箱开始压缩上下文啦！');
    });
    companionNode('petFloatSizeGroup')?.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-pet-size]');
        if (!btn)
            return;
        const size = btn.dataset.petSize;
        document.querySelectorAll('#petFloatSizeGroup [data-pet-size]').forEach((b) => {
            b.classList.toggle('primary', b === btn);
            b.classList.toggle('is-active', b === btn);
        });
        companionNode('petFloatSizeGroup')?.__lgSeg?.sync?.();
        void runFloatAction('patch_settings', { patch: { size } }, `📏 已将桌面悬浮桌宠大小切换为 ${size.toUpperCase()}`);
    });
    companionNode('petMcpPoseBar')?.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-mcp-pose]');
        if (!btn)
            return;
        const pose = btn.dataset.mcpPose;
        document.querySelectorAll('#petMcpPoseBar [data-mcp-pose]').forEach((b) => {
            b.classList.toggle('primary', b === btn);
        });
        void loadMcpCrossPetPose(pose);
    });
    companionNode('petOpenPopupBtn')?.addEventListener('click', async function () {
        const msg = companionNode('petConsoleMsg');
        this.disabled = true;
        try {
            const r = await api('/api/pet/open', 'POST', {});
            if (r?.ok) {
                if (msg) {
                    msg.textContent =
                        r.launchMode === 'electron-desktop-float' ? '🪟 哈基米已直接飘到桌面上啦！' : '🐾 已弹出桌宠预览小窗';
                    msg.className = 'meta ok';
                }
                return;
            }
        }
        catch {
            globalThis.noteFallback?.('persona-companion-and-pet:fallback:initDesktopPetConsoleActions.api');
        }
        finally {
            this.disabled = false;
        }
        const popUrl = buildPetEmbedOrPopupUrl('popup');
        if (popUrl) {
            window.open(popUrl, 'hakimi_gemini_pet', 'width=380,height=520,menubar=no,toolbar=no,location=no,status=no');
        }
        else if (msg) {
            msg.textContent = '终端执行 npm run pet:setup 即可一键安装桌面透明悬浮桌宠';
            msg.className = 'meta';
        }
    });
}
function bindInlinePetChat() {
    const sendInlineMcpPetChat = async () => {
        const input = companionNode('petMcpChatInput');
        const btn = companionNode('petMcpChatSendBtn');
        const bub = companionNode('petMcpInlineBubble');
        const emo = companionNode('petMcpInlineEmotion');
        const text = input?.value?.trim() || '';
        if (!text)
            return;
        if (input)
            input.value = '';
        if (btn) {
            btn.disabled = true;
            btn.textContent = '思考…';
        }
        if (bub)
            bub.textContent = `🧑‍💻 大号猫猫：${text}\n💭 哈基米思考中…`;
        void loadMcpCrossPetPose('thinking');
        try {
            const r = await api('/api/pet/chat', 'POST', { text });
            if (r?.ok) {
                if (bub)
                    bub.textContent = r.reply || '喵呜～';
                if (emo)
                    emo.textContent = `✨ ${r.emotion || 'confident'}`;
                const poseMap = {
                    shocked: 'surprised',
                    curious: 'asking',
                    sleepy: 'yawn',
                    confident: 'happy',
                };
                void loadMcpCrossPetPose(poseMap[r.emotion] || 'happy');
            }
            else if (bub) {
                bub.textContent = `❌ ${r?.error || '对话失败'}`;
                void loadMcpCrossPetPose('oops');
            }
        }
        catch (err) {
            if (bub)
                bub.textContent = `❌ ${err?.message ?? err}`;
            void loadMcpCrossPetPose('oops');
        }
        finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = '发送';
            }
        }
    };
    companionNode('petMcpChatSendBtn')?.addEventListener('click', () => {
        void sendInlineMcpPetChat();
    });
    companionNode('petMcpChatInput')?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
            ev.preventDefault();
            void sendInlineMcpPetChat();
        }
    });
    companionNode('petCopyCliBtn')?.addEventListener('click', async () => {
        const msg = companionNode('petConsoleMsg');
        try {
            await navigator.clipboard.writeText('npm run pet:setup');
            if (msg) {
                msg.textContent = '✅ 已复制安装命令 npm run pet:setup';
                msg.className = 'meta ok';
            }
        }
        catch {
            if (msg) {
                msg.textContent = '终端执行：npm run pet:setup';
                msg.className = 'meta';
            }
        }
    });
}
function bindPetControls() {
    companionNode('petMasterEnableCheckbox')?.addEventListener('change', async function () {
        const want = this.checked;
        this.disabled = true;
        const msg = companionNode('petConsoleMsg');
        try {
            const r = await api('/api/pet/toggle', 'POST', { enabled: want, resumeDesktop: want });
            if (r?.ok) {
                applyPetMasterSwitchDomState(r.enabled, r.status, null);
                if (typeof showConsoleToast === 'function') {
                    showConsoleToast(r.enabled ? '🟢 已开启哈基米悬浮桌宠' : '💤 已彻底关闭哈基米桌宠（悬浮窗与后台探针已休眠）');
                }
                if (msg && r.enabled) {
                    msg.textContent = '✅ 已唤醒哈基米桌宠';
                    msg.className = 'meta ok';
                }
                await loadDesktopPetConsolePanel();
            }
            else {
                this.checked = !want;
                if (typeof showConsoleToast === 'function') {
                    showConsoleToast('❌ ' + (r?.error || '切换桌宠开关失败'));
                }
            }
        }
        catch (err) {
            this.checked = !want;
            if (typeof showConsoleToast === 'function') {
                showConsoleToast('❌ ' + (err?.message ?? err));
            }
        }
        finally {
            this.disabled = false;
        }
    });
    companionNode('petCheckUpstreamBtn')?.addEventListener('click', async function () {
        this.disabled = true;
        setPetElTextKeepSvg(this, '检查中…');
        const upPill = companionNode('petUpstreamVersionPill');
        const installBtn = companionNode('petInstallUpstreamBtn');
        const repoLink = companionNode('petOpenUpstreamRepoLink');
        const msg = companionNode('petConsoleMsg');
        try {
            const r = await api('/api/pet/upstream-check');
            if (r && r.phase === 'available') {
                if (upPill) {
                    upPill.dataset.checked = '1';
                    upPill.className = 'pill y';
                    upPill.textContent = `原作者有更新 v${r.latestVersion || 'new'} (当前 v${r.currentVersion || '0.2.5'})`;
                }
                if (installBtn) {
                    installBtn.hidden = !r.canInstall;
                    installBtn.dataset.targetVer = r.latestVersion || '';
                    setPetElTextKeepSvg(installBtn, r.latestVersion ? `一键更新到 v${r.latestVersion}` : '一键更新桌宠');
                }
                if (repoLink && (r.releaseUrl || r.repoUrl)) {
                    repoLink.setAttribute('href', (r.releaseUrl || r.repoUrl));
                    repoLink.textContent = `↗ 查看原作者 v${r.latestVersion || ''} 发布页`;
                }
                const tip = `发现原作者仓库 (${r.repoSlug || 'KCFindstr/hagemi-pet-agy'}) 新版 v${r.latestVersion || ''}，可点击「一键更新」智能无损合并（自动保留三端记忆互通）。`;
                if (msg) {
                    msg.textContent = tip;
                    msg.className = 'meta ok';
                }
                if (typeof showConsoleToast === 'function')
                    showConsoleToast(tip);
            }
            else if (r && r.ok) {
                if (installBtn)
                    installBtn.hidden = true;
                if (upPill) {
                    upPill.dataset.checked = '1';
                    upPill.className = 'pill g';
                    upPill.textContent = `已对齐原作者最新 v${r.latestVersion || r.currentVersion || '0.2.5'}`;
                }
                if (repoLink && r.repoUrl)
                    repoLink.setAttribute('href', r.repoUrl);
                const tip = `桌宠内核已对齐原作者 ${r.repoSlug || 'KCFindstr/hagemi-pet-agy'} 最新版 (v${r.latestVersion || r.currentVersion || '0.2.5'})`;
                if (msg) {
                    msg.textContent = tip;
                    msg.className = 'meta ok';
                }
                if (typeof showConsoleToast === 'function')
                    showConsoleToast(tip);
            }
            else {
                const errTip = '暂时无法连接 GitHub 检查原作者仓库，可点击右侧链接访问';
                if (msg) {
                    msg.textContent = errTip;
                    msg.className = 'meta err';
                }
                if (typeof showConsoleToast === 'function')
                    showConsoleToast(errTip);
            }
        }
        catch (err) {
            if (typeof showConsoleToast === 'function') {
                showConsoleToast(String(err?.message ?? err));
            }
        }
        finally {
            this.disabled = false;
            setPetElTextKeepSvg(this, '检查原作者更新');
        }
    });
}
function bindPetInstallation() {
    companionNode('petInstallUpstreamBtn')?.addEventListener('click', async function () {
        this.disabled = true;
        const targetVer = this.dataset.targetVer || '';
        setPetElTextKeepSvg(this, '智能合并升级中…');
        const upPill = companionNode('petUpstreamVersionPill');
        const msg = companionNode('petConsoleMsg');
        try {
            const r = await api('/api/pet/upstream-install', 'POST', {});
            if (r && r.ok && (r.phase === 'installed' || r.phase === 'current')) {
                const newVer = r.currentVersion || targetVer || 'latest';
                this.hidden = true;
                if (upPill) {
                    upPill.dataset.checked = '1';
                    upPill.className = 'pill g';
                    upPill.textContent = `已升级至原作者 v${newVer}`;
                }
                const tip = `桌宠已一键合并升级至 v${newVer}（三端猫的记忆互通与液态玻璃渲染已无损保留），正在自动重启桌宠…`;
                if (msg) {
                    msg.textContent = tip;
                    msg.className = 'meta ok';
                }
                if (typeof showConsoleToast === 'function')
                    showConsoleToast(tip);
                setTimeout(() => {
                    void loadDesktopPetConsolePanel();
                }, 2200);
            }
            else {
                const errTip = r?.reason === 'merge_conflict'
                    ? '该跨代版本涉及互通接口大改，已自动保护拦截，请通过插件右上角在线更新获取适配版。'
                    : '桌宠一键更新失败，请检查 GitHub 网络后重试。';
                if (msg) {
                    msg.textContent = errTip;
                    msg.className = 'meta err';
                }
                if (typeof showConsoleToast === 'function')
                    showConsoleToast(errTip);
            }
        }
        catch (err) {
            const errTip = '桌宠一键更新失败：' + (err?.message ?? err);
            if (msg) {
                msg.textContent = errTip;
                msg.className = 'meta err';
            }
            if (typeof showConsoleToast === 'function')
                showConsoleToast(errTip);
        }
        finally {
            this.disabled = false;
            setPetElTextKeepSvg(this, targetVer ? `一键更新到 v${targetVer}` : '一键更新桌宠');
        }
    });
    companionNode('petRefreshConsoleBtn')?.addEventListener('click', () => {
        void loadDesktopPetConsolePanel();
    });
    companionNode('petSaveConfigBtn')?.addEventListener('click', async function () {
        this.disabled = true;
        const msg = companionNode('petConsoleMsg');
        try {
            const payload = {
                enabled: companionNode('petMasterEnableCheckbox')?.checked !== false,
                skin: companionNode('petSkinSelect')?.value || 'crosspet-hagemi',
                petName: companionNode('petCustomNameInput')?.value?.trim() || '',
                fps: Number(companionNode('petFpsInput')?.value) || 12,
                scale: Number(companionNode('petScaleInput')?.value) || 1,
                focusMode: companionNode('petFocusCheckbox')?.checked === true,
                voiceEnabled: companionNode('petVoiceCheckbox')?.checked === true,
                syncMemoryWithChat: companionNode('petSyncMemoryCheckbox')?.checked !== false,
                followOwnerPrivateRole: companionNode('petFollowOwnerRoleCheckbox')?.checked !== false,
                mirrorCrossChannelBubble: companionNode('petMirrorBubbleCheckbox')?.checked !== false,
            };
            const r = await api('/api/pet/config', 'POST', { config: payload });
            if (r?.ok) {
                if (msg) {
                    msg.textContent = '✅ 桌宠跨端记忆互通与免打扰设置已保存';
                    msg.className = 'meta ok';
                }
                await loadDesktopPetConsolePanel();
            }
            else if (msg) {
                msg.textContent = '❌ ' + (r?.error || '保存失败');
                msg.className = 'meta err';
            }
        }
        catch (err) {
            if (msg) {
                msg.textContent = '❌ ' + (err?.message ?? err);
                msg.className = 'meta err';
            }
        }
        finally {
            this.disabled = false;
        }
    });
}
bindPetFloatActions(bindPetArtwork());
bindInlinePetChat();
bindPetControls();
bindPetInstallation();
(function initPersonaMainTabs() {
    const tabs = companionNode('personaMainTabs');
    if (!tabs)
        return;
    tabs.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-persona-tab]');
        if (btn)
            setPersonaMainTab(btn.dataset.personaTab);
    });
    if (typeof mountLiquidSegmented === 'function') {
        const seg = mountLiquidSegmented(tabs, {
            itemSelector: '[data-persona-tab]',
            activeClass: 'is-active',
            onPick: (btn) => setPersonaMainTab(btn.dataset.personaTab),
        });
        if (seg)
            requestAnimationFrame(() => seg.sync({ immediate: true }));
    }
    setPersonaMainTab(currentPersonaTab, { animate: false });
})();
