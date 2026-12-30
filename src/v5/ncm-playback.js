import { fallbackChannel } from '../runtime-error-telemetry.js';
export function createProcessMonitor(runtime, queryWindowsClientAndSmtc, leaveRoom) {
    const { cfg, state, pushLog, platformOverride, idleFallbackPollMs, onSoloClientOpened, onClientStopped } = runtime;
    let alivePollTimer = null;
    let fallbackIdlePollTimer = null;
    let soloNotifyTimer = null;
    let idlePollInFlight = false;
    let alivePollInFlight = false;
    let hookGeneration = 0;
    function stopAlivePoll() {
        if (alivePollTimer) {
            clearInterval(alivePollTimer);
            alivePollTimer = null;
        }
    }
    function stopFallbackIdlePoll() {
        if (fallbackIdlePollTimer) {
            clearInterval(fallbackIdlePollTimer);
            fallbackIdlePollTimer = null;
        }
    }
    function handleDetectedClientStarted(now = Date.now(), initialTrack = null) {
        const wasRunning = state.clientRunning;
        state.clientRunning = true;
        if (initialTrack)
            state.localTrack = initialTrack;
        if (!wasRunning) {
            const gen = hookGeneration;
            state.clientStartedAt = now;
            startRunningAlivePoll();
            // 稍等 3 秒看是否读到 SMTC 曲目，并决定是否触发“主人独自打开网易云”客观事实通知
            if (soloNotifyTimer)
                clearTimeout(soloNotifyTimer);
            soloNotifyTimer = setTimeout(async () => {
                soloNotifyTimer = null;
                if (gen !== hookGeneration || !cfg().enabled || !cfg().processHookEnabled)
                    return;
                const info = await queryWindowsClientAndSmtc(() => gen === hookGeneration);
                if (gen !== hookGeneration)
                    return;
                state.localTrack = info.track;
                if (!cfg().notifyOnSoloOpen)
                    return;
                if (state.room?.active)
                    return; // 已经在一起听中不重复打扰
                const cdMs = cfg().soloOpenCooldownMin * 60 * 1000;
                if (state.lastSoloNotifyAt > 0 && Date.now() - state.lastSoloNotifyAt < cdMs)
                    return;
                state.lastSoloNotifyAt = Date.now();
                pushLog(`进程探测触发：主人打开了网易云客户端${info.track?.title ? `（正在播放：${info.track.title}）` : ''}`);
                if (typeof onSoloClientOpened === 'function') {
                    void onSoloClientOpened({ openedAt: now, track: info.track });
                }
            }, 3000);
            soloNotifyTimer.unref?.();
        }
    }
    function startFallbackIdlePoll() {
        if (fallbackIdlePollTimer)
            return;
        const interval = Math.max(50, Number(idleFallbackPollMs) || 30_000);
        fallbackIdlePollTimer = setInterval(async () => {
            if (platformOverride !== 'win32' || !cfg().enabled || !cfg().processHookEnabled) {
                stopFallbackIdlePoll();
                return;
            }
            if (state.clientRunning || idlePollInFlight)
                return;
            const gen = hookGeneration;
            idlePollInFlight = true;
            try {
                const info = await queryWindowsClientAndSmtc(() => gen === hookGeneration);
                if (gen !== hookGeneration || !cfg().enabled || !cfg().processHookEnabled)
                    return;
                if (info?.running) {
                    handleDetectedClientStarted(Date.now(), info.track);
                }
            }
            finally {
                idlePollInFlight = false;
            }
        }, interval);
        fallbackIdlePollTimer.unref?.();
    }
    function startRunningAlivePoll() {
        if (alivePollTimer)
            return;
        // 仅在检测到 cloudmusic.exe 启动后，才每 10 秒检查一次存活与 SMTC 状态
        alivePollTimer = setInterval(async () => {
            if (alivePollInFlight)
                return;
            const gen = hookGeneration;
            alivePollInFlight = true;
            try {
                const info = await queryWindowsClientAndSmtc(() => gen === hookGeneration);
                if (gen !== hookGeneration)
                    return;
                state.localTrack = info.track;
                if (!info.running) {
                    state.clientRunning = false;
                    state.localTrack = null;
                    stopAlivePoll();
                    pushLog('检测到本机网易云客户端已关闭 -> 停止运行期存活监控');
                    if (cfg().autoStopOnClientExit && state.room?.active) {
                        await leaveRoom('本机网易云客户端已关闭');
                    }
                    if (typeof onClientStopped === 'function')
                        onClientStopped();
                }
            }
            finally {
                alivePollInFlight = false;
            }
        }, 10 * 1000);
        alivePollTimer.unref?.();
    }
    function startProcessHook() {
        stopProcessHook();
        if (platformOverride !== 'win32' || !cfg().enabled || !cfg().processHookEnabled)
            return;
        const gen = hookGeneration;
        // 直接使用轻量 Get-Process 低频探测，避免创建 WMI WITHIN 事件订阅引发 WmiPrvSE.exe 高占用与强杀泄漏僵尸订阅
        void queryWindowsClientAndSmtc(() => gen === hookGeneration)
            .then((initInfo) => {
            if (gen !== hookGeneration || !cfg().enabled || !cfg().processHookEnabled)
                return;
            if (initInfo?.running) {
                state.clientRunning = true;
                state.clientStartedAt = Date.now();
                state.localTrack = initInfo.track;
                startRunningAlivePoll();
            }
        })
            .catch((cause) => fallbackChannel.publish('v5.ncm-playback:fallback:startProcessHook.then', cause));
        startFallbackIdlePoll();
    }
    function stopProcessHook() {
        hookGeneration += 1;
        stopAlivePoll();
        stopFallbackIdlePoll();
        if (soloNotifyTimer) {
            clearTimeout(soloNotifyTimer);
            soloNotifyTimer = null;
        }
    }
    return { startProcessHook, stopProcessHook };
}
