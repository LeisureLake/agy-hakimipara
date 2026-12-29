import { fallbackChannel } from '../runtime-error-telemetry.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { normalizeDouyinConfig, isWithinBeijingWindow, cleanShortText } from './douyin-policy.js';
function normalizeDecision(llmOut) {
    const act = ['next', 'continue', 'search', 'stop'].includes(llmOut.action) ? llmOut.action : 'next';
    return {
        action: act,
        query: cleanShortText(llmOut.query, 60),
        topic: cleanShortText(llmOut.topic, 30),
        signal: ['like', 'dislike', 'neutral'].includes(llmOut.signal) ? llmOut.signal : 'neutral',
        comment: cleanShortText(llmOut.comment, 140),
        worthSharing: Boolean(llmOut.worthSharing),
    };
}
function createStep(session, stopAutonomousWatch) {
    const { runtime, getConfig, clock, cdp, decideFn, state, getRoleName, log, recordObservation, onShareToMemory } = session;
    let activeStepEpoch = null;
    let decisionPending = false;
    function watchObservation(state, decision) {
        return {
            url: state?.canonicalUrl || state?.url || '',
            title: state?.title || state?.pageTitle || '',
            author: state?.author || '',
            danmaku: state?.danmaku || [],
            topic: decision.topic,
            signal: decision.signal,
            comment: decision.comment,
        };
    }
    async function runOneWatchStep(nowMs = Date.now()) {
        if (!runtime.running)
            return;
        if (nowMs >= runtime.expiresAt) {
            await stopAutonomousWatch('本轮限时已到', { pauseBrowser: true });
            return;
        }
        const cfg = normalizeDouyinConfig(getConfig());
        if (!isWithinBeijingWindow(cfg, nowMs)) {
            await stopAutonomousWatch(`已超出每日允许刷抖音时段 (${cfg.allowedStartHour}:00~${cfg.allowedEndHour}:59)`, {
                pauseBrowser: true,
            });
            return;
        }
        const epoch = clock.watchStartEpoch;
        const isCurrent = () => runtime.running && epoch === clock.watchStartEpoch;
        if (activeStepEpoch === epoch)
            return;
        activeStepEpoch = epoch;
        try {
            const obs = await cdp.observeVideo({ seconds: 3, frames: 6 });
            if (!isCurrent())
                return;
            runtime.lastStepAt = Date.now();
            runtime.lastState = obs?.state || null;
            if (obs?.storyboardBase64) {
                runtime.lastStoryboardBase64 = obs.storyboardBase64;
            }
            if (obs?.state?.captchaDetected || obs?.state?.loginRequired) {
                const reason = obs.state.captchaDetected
                    ? '检测到抖音安全验证/滑块，已停止自主观看，请在专用浏览器手动完成后再继续'
                    : '检测到抖音登录弹窗，已停止自主观看，请先在专用浏览器扫码登录';
                await stopAutonomousWatch(reason, { pauseBrowser: true });
                return;
            }
            let decision = {
                action: 'next',
                query: '',
                topic: '',
                signal: 'neutral',
                comment: '',
                worthSharing: false,
            };
            if (typeof decideFn === 'function') {
                // 停止不会撤销已发出的请求。跨轮共用一个决策名额，忙时留给下次调度。
                if (decisionPending)
                    return;
                decisionPending = true;
                try {
                    const topTopics = state.interests
                        .slice(0, 6)
                        .map((i) => i.topic)
                        .join('、') || '暂无';
                    const llmOut = await decideFn({
                        roleName: getRoleName(),
                        topTopics,
                        state: obs.state || {},
                        storyboardBase64: obs.storyboardBase64 || '',
                    });
                    if (!isCurrent())
                        return;
                    if (llmOut && typeof llmOut === 'object') {
                        decision = normalizeDecision(llmOut);
                    }
                }
                catch (err) {
                    if (!isCurrent())
                        return;
                    log(`[douyin-watch] 轻量决策失败，回退默认切下一条: ${err?.message ?? err}`);
                }
                finally {
                    decisionPending = false;
                }
            }
            if (!isCurrent())
                return;
            runtime.lastDecision = decision;
            runtime.stepsDone += 1;
            const recorded = recordObservation(watchObservation(obs?.state, decision));
            if (decision.worthSharing &&
                cfg.syncToSharedMemory &&
                typeof onShareToMemory === 'function' &&
                recorded &&
                !SENSITIVE_RE.test(recorded.title) &&
                !SENSITIVE_RE.test(recorded.comment)) {
                const summary = `刷抖音看到「${recorded.title.slice(0, 48)}」${recorded.author ? `(${recorded.author})` : ''}：${recorded.comment || '挺有意思的'}`;
                try {
                    await onShareToMemory(summary, recorded);
                }
                catch (cause) {
                    fallbackChannel.publish('douyin-watch:fallback:runOneWatchStep.onShareToMemory', cause);
                }
                if (!isCurrent())
                    return;
            }
            if (decision.action === 'stop') {
                await stopAutonomousWatch('模型判断本轮观看已够，主动结束观看', { pauseBrowser: true });
            }
            else if (decision.action === 'search' && decision.query) {
                const sr = await cdp.search(decision.query);
                if (isCurrent() && sr?.results?.length > 0) {
                    await cdp.openVideo({ index: 0 });
                }
            }
            else if (decision.action === 'continue') {
                await cdp.play().catch((cause) => fallbackChannel.publish('v5.douyin-playback:fallback:runOneWatchStep.play', cause));
            }
            else {
                await cdp.nextVideo();
            }
        }
        catch (err) {
            if (!isCurrent())
                return;
            runtime.lastError = String(err?.message ?? err).slice(0, 180);
            log(`[douyin-watch] 观看步骤异常: ${runtime.lastError}`);
            if (/未找到|无法连接|标签页/.test(runtime.lastError)) {
                await stopAutonomousWatch(`浏览器连接中断：${runtime.lastError}`, { pauseBrowser: false });
            }
        }
        finally {
            if (activeStepEpoch === epoch)
                activeStepEpoch = null;
        }
    }
    return runOneWatchStep;
}
export function createPlayback(session) {
    const { clock, cdp, runtime, getConfig, getWatchSnapshot, log, state, generateDailyReport } = session;
    const runOneWatchStep = createStep(session, stopAutonomousWatch);
    let loopTimer = null;
    let starting = null;
    async function pauseForStop(epoch) {
        try {
            const result = await cdp.pause({ onlyIfConnected: true });
            if (result?.paused === true && result.ok !== false) {
                // 调用方取得自己的确认，只有仍在等待它的那次停止才能更新共享状态。
                if (epoch === clock.watchStartEpoch && runtime.pauseStatus === 'unconfirmed')
                    runtime.pauseStatus = 'confirmed';
                return 'confirmed';
            }
        }
        catch (cause) {
            fallbackChannel.publish('douyin-watch:fallback:pauseForStop.pause', cause);
        } // 断线或执行失败时保留未确认状态。
        return 'unconfirmed';
    }
    async function startAutonomousWatch(nowMs = Date.now()) {
        const cfg = normalizeDouyinConfig(getConfig());
        if (!cfg.enabled) {
            throw new Error('刷抖音功能已在设置中关闭');
        }
        if (!isWithinBeijingWindow(cfg, nowMs)) {
            throw new Error(`当前不在每日允许刷抖音时段内（北京时间 ${cfg.allowedStartHour}:00 ~ ${cfg.allowedEndHour}:59）`);
        }
        if (runtime.running) {
            return getWatchSnapshot();
        }
        if (starting) {
            return starting.promise;
        }
        ++clock.watchStartEpoch;
        const launch = { cancelled: null, pauseAt: null };
        const cancelledResult = async () => {
            if (launch.pauseAt !== clock.watchStartEpoch)
                return launch.cancelled;
            return { ...launch.cancelled, pauseStatus: await pauseForStop(launch.pauseAt) };
        };
        launch.promise = (async () => {
            try {
                await cdp.ensureBrowserReady({
                    openHome: true,
                    pauseOnOpen: false,
                    mute: cfg.muteOnLaunch,
                    minimize: cfg.silentMinimize,
                });
            }
            catch (err) {
                if (launch.cancelled)
                    return cancelledResult();
                throw err;
            }
            if (launch.cancelled)
                return cancelledResult();
            await cdp.play().catch((cause) => fallbackChannel.publish('v5.douyin-playback:fallback:startAutonomousWatch.play', cause));
            if (launch.cancelled)
                return cancelledResult();
            if (loopTimer) {
                clearInterval(loopTimer);
                loopTimer = null;
            }
            runtime.running = true;
            ++clock.watchRevision;
            runtime.startedAt = nowMs;
            runtime.expiresAt = nowMs + cfg.sessionMinutes * 60_000;
            runtime.stepsDone = 0;
            runtime.stopReason = '';
            runtime.pauseStatus = 'not_requested';
            runtime.lastError = '';
            const intervalMs = Math.max(8000, cfg.stepIntervalSec * 1000);
            loopTimer = setInterval(() => {
                void runOneWatchStep();
            }, intervalMs);
            loopTimer.unref?.();
            log(`[douyin-watch] 已开始有限自主刷抖音（单轮上限 ${cfg.sessionMinutes} 分钟，间隔 ${cfg.stepIntervalSec} 秒）`);
            void runOneWatchStep(nowMs);
            return getWatchSnapshot();
        })();
        starting = launch;
        try {
            return await launch.promise;
        }
        finally {
            if (starting === launch)
                starting = null;
        }
    }
    async function stopAutonomousWatch(reason = '管理员手动停止', { pauseBrowser = true } = {}) {
        const launch = starting;
        starting = null;
        const wasRunning = runtime.running;
        // 重复停止不撤销正在启动的那一轮已排队的暂停。
        if (wasRunning || launch)
            ++clock.watchStartEpoch;
        if (loopTimer) {
            clearInterval(loopTimer);
            loopTimer = null;
        }
        runtime.running = false;
        ++clock.watchRevision;
        runtime.stopReason = String(reason || '');
        runtime.pauseStatus = (wasRunning || launch) && pauseBrowser ? 'unconfirmed' : 'not_requested';
        // 桥接退出也会走这里。空闲时不碰浏览器，观看中也只暂停已有的播放页。
        const pause = wasRunning && pauseBrowser && cdp ? pauseForStop(clock.watchStartEpoch) : null;
        if (wasRunning && state.history.length > 0) {
            try {
                generateDailyReport();
            }
            catch (cause) {
                fallbackChannel.publish('douyin-watch:fallback:stopAutonomousWatch.generateDailyReport', cause);
            }
        }
        if (wasRunning) {
            log(`[douyin-watch] 已停止自主刷抖音: ${runtime.stopReason}`);
        }
        // 在等待浏览器前固定本次回执，避免混入下一次停止或新一轮的状态。
        const receipt = getWatchSnapshot();
        if (launch && !wasRunning) {
            launch.cancelled = receipt;
            if (pauseBrowser && cdp)
                launch.pauseAt = clock.watchStartEpoch;
        }
        if (pause)
            receipt.pauseStatus = await pause;
        return receipt;
    }
    return { runOneWatchStep, startAutonomousWatch, stopAutonomousWatch };
}
export function createAudioCapture({ getConfig, cdp, runtime }) {
    async function listenCurrentVideo({ seconds = 8 } = {}) {
        const cfg = normalizeDouyinConfig(getConfig());
        if (!cfg.enabled) {
            throw new Error('刷抖音功能已在设置中关闭');
        }
        if (!cfg.audioEnabled) {
            throw new Error('听视频对白采集已在设置中关闭');
        }
        const cap = await cdp.captureVideoAudio({ seconds });
        if (cap?.state)
            runtime.lastState = cap.state;
        if (!cap?.ok)
            return cap;
        runtime.lastAudio = {
            filePath: cap.filePath,
            fileName: cap.fileName,
            mimeType: cap.mimeType,
            bytes: cap.bytes,
            durationSec: cap.durationSec,
            capturedAt: Date.now(),
        };
        return cap;
    }
    return listenCurrentVideo;
}
