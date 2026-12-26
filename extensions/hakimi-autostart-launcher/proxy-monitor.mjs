import { appendStoreLog, loadStore, sanitizeProxyMonitorConfig } from './store.mjs';
import {
  checkGoogleConnectivity,
  getOneBotPublicInfo,
  sendDesktopNotification,
  sendDirectOneBotPrivateMessage,
} from './launcher.mjs';

const TEST_ALERT_MSG = '🔔 [全家桶自启 · 梯子监控测试] 小号报警通道正常！本消息绕过系统代理直连本地 OneBot 发送，断开 Google 时同样可用。';

export function createProxyMonitor({
  loadStoreFn = loadStore,
  appendLogFn = appendStoreLog,
  checkFn = checkGoogleConnectivity,
  sendQqFn = sendDirectOneBotPrivateMessage,
  notifyFn = sendDesktopNotification,
  getOneBotInfoFn = getOneBotPublicInfo,
  nowFn = () => Date.now(),
  logFn = null,
} = {}) {
  let timer = null;
  let warmupTimer = null;
  let checking = false;
  let checkingGen = 0;
  let stopped = false;
  let generation = 0;

  let totalChecks = 0;
  let consecutiveFailures = 0;
  let isDown = false;
  let alertSent = false;
  let alertSentTarget = '';
  let pendingRecovery = false;
  let pendingRecoveryTarget = '';
  let trackedTargetQQ = '';
  let lastCheckAt = 0;
  let lastOkAt = 0;
  let lastDownAt = 0;
  let lastStatusCode = 0;
  let lastLatencyMs = 0;
  let lastViaProxy = '';
  let lastError = '';
  let lastSummary = '尚未执行梯子连通检测';

  function emitLog(level, message) {
    try { appendLogFn(level, 'proxy', message); } catch {}
    try { logFn?.(`[hakimi-autostart] [proxy] ${message}`); } catch {}
  }

  function resolveTargetQQ(cfg) {
    return String(cfg?.targetQQ || getOneBotInfoFn()?.ownerQQ || '').trim();
  }

  function syncRecipient(resolvedTargetQQ) {
    if (trackedTargetQQ && resolvedTargetQQ !== trackedTargetQQ) {
      emitLog('info', `检测到告警接收人变更 (${trackedTargetQQ} → ${resolvedTargetQQ || '未配置'})，已重置告警/恢复通知状态`);
      alertSent = false;
      alertSentTarget = '';
      pendingRecovery = false;
      pendingRecoveryTarget = '';
    }
    trackedTargetQQ = resolvedTargetQQ;
  }

  function getStatus() {
    const store = loadStoreFn();
    const cfg = sanitizeProxyMonitorConfig(store?.proxyMonitor);
    const ob = getOneBotInfoFn();
    const targetQQResolved = String(cfg.targetQQ || ob.ownerQQ || '').trim();
    return {
      enabled: cfg.enabled,
      running: Boolean(timer || warmupTimer) && !stopped,
      checking,
      config: cfg,
      targetQQResolved,
      onebotHttpUrl: ob.httpUrl,
      totalChecks,
      consecutiveFailures,
      isDown,
      alertSent: Boolean(alertSent && alertSentTarget && alertSentTarget === targetQQResolved),
      pendingRecovery: Boolean(pendingRecovery && pendingRecoveryTarget && pendingRecoveryTarget === targetQQResolved),
      lastCheckAt,
      lastOkAt,
      lastDownAt,
      lastStatusCode,
      lastLatencyMs,
      lastViaProxy,
      lastError,
      lastSummary,
    };
  }

  async function notifyAlert({ cfg, targetQQ, message, toastTitle, shouldSend = null }) {
    if (shouldSend && !shouldSend()) {
      return { ok: false, skipped: true, error: 'stale_run' };
    }
    const finalTargetQQ = String(targetQQ || resolveTargetQQ(cfg)).trim();
    const qqRes = await sendQqFn({ userId: finalTargetQQ, message, timeoutMs: 8000 });
    if (shouldSend && !shouldSend()) {
      return { ...qqRes, skipped: true };
    }
    if (qqRes?.ok) {
      emitLog('ok', `已通过 OneBot(直连) 发送私聊给 ${qqRes.targetQQ} (message_id=${qqRes.messageId}): ${message}`);
    } else {
      emitLog('error', `OneBot(直连) 发送失败: ${qqRes?.error || '未知错误'}`);
    }
    if (cfg.notifyDesktop) {
      try {
        void Promise.resolve(notifyFn(toastTitle, message)).catch(() => {});
      } catch {}
    }
    return qqRes;
  }

  async function checkNow({ manual = false } = {}) {
    if (checking) {
      return { ok: true, skipped: true, reason: 'busy', status: getStatus() };
    }
    const store = loadStoreFn();
    const cfg = sanitizeProxyMonitorConfig(store?.proxyMonitor);
    if (!manual && !cfg.enabled) {
      return { ok: true, skipped: true, reason: 'disabled', status: getStatus() };
    }

    const runGen = generation;
    const isStale = () => stopped || runGen !== generation;

    checking = true;
    checkingGen = runGen;
    const nowMs = nowFn();
    try {
      const res = await checkFn({
        url: cfg.checkUrl,
        timeoutMs: cfg.timeoutSec * 1000,
      });
      if (isStale()) {
        return { ok: true, skipped: true, reason: 'stale', status: getStatus() };
      }

      const latestCfg = sanitizeProxyMonitorConfig(loadStoreFn()?.proxyMonitor);
      if (!manual && !latestCfg.enabled) {
        return { ok: true, skipped: true, reason: 'disabled', status: getStatus() };
      }

      totalChecks += 1;
      lastCheckAt = nowMs;

      const resolvedTargetQQ = resolveTargetQQ(latestCfg);
      syncRecipient(resolvedTargetQQ);

      lastStatusCode = res.statusCode || 0;
      lastLatencyMs = res.latencyMs || 0;
      lastViaProxy = res.viaProxy || '';
      lastError = res.error || '';

      const modeText = lastViaProxy ? `系统代理 ${lastViaProxy}` : '直连/TUN';

      if (res.ok) {
        const wasDown = isDown;
        const prevFailures = consecutiveFailures;
        const needRecoveryForCurrent =
          (isDown && alertSent && alertSentTarget === resolvedTargetQQ) ||
          (pendingRecovery && pendingRecoveryTarget === resolvedTargetQQ);

        // 网络探测已成功：立即恢复网络状态并重置当前断连周期
        lastOkAt = nowMs;
        isDown = false;
        consecutiveFailures = 0;
        alertSent = false;
        alertSentTarget = '';

        if (wasDown) {
          emitLog('info', `检测到 Google 已恢复连通 (HTTP ${lastStatusCode}, ${lastLatencyMs}ms, ${modeText})`);
        }

        if (needRecoveryForCurrent) {
          pendingRecovery = true;
          pendingRecoveryTarget = resolvedTargetQQ;
          const sendRes = await notifyAlert({
            cfg: latestCfg,
            targetQQ: resolvedTargetQQ,
            message: latestCfg.upMessage,
            toastTitle: '梯子已恢复',
            shouldSend: () => !isStale(),
          });
          if (isStale()) {
            return { ok: true, skipped: true, reason: 'stale', status: getStatus() };
          }
          const currentTargetAfterSend = resolveTargetQQ(sanitizeProxyMonitorConfig(loadStoreFn()?.proxyMonitor));
          if (currentTargetAfterSend !== resolvedTargetQQ) {
            syncRecipient(currentTargetAfterSend);
            return { ok: true, skipped: false, reachable: true, result: res, status: getStatus() };
          }
          if (sendRes?.ok) {
            pendingRecovery = false;
            pendingRecoveryTarget = '';
            lastSummary = `Google 已恢复连通（HTTP ${lastStatusCode}, ${lastLatencyMs}ms, ${modeText}），已通知大号`;
          } else {
            lastSummary = `Google 已恢复连通（HTTP ${lastStatusCode}, ${lastLatencyMs}ms, ${modeText}），恢复通知发送失败，将在下次探测成功时重试`;
          }
        } else if (wasDown) {
          lastSummary = `Google 已恢复连通（HTTP ${lastStatusCode}, ${lastLatencyMs}ms, ${modeText}）`;
        } else if (prevFailures > 0) {
          lastSummary = `Google 连通正常（偶发失败 ${prevFailures} 次已清零，${lastLatencyMs}ms, ${modeText}）`;
          emitLog('info', lastSummary);
        } else {
          lastSummary = `Google 连通正常（HTTP ${lastStatusCode}, ${lastLatencyMs}ms, ${modeText}）`;
        }
        return { ok: true, skipped: false, reachable: true, result: res, status: getStatus() };
      }

      // Check failed
      consecutiveFailures += 1;
      const errText = res.error || `HTTP ${res.statusCode || 0}`;
      emitLog('warn', `Google 检测失败 (${consecutiveFailures}/${latestCfg.failThreshold}, ${modeText}): ${errText}`);

      if (consecutiveFailures >= latestCfg.failThreshold) {
        const becameDown = !isDown;
        isDown = true;
        if (becameDown) lastDownAt = nowMs;
        // 进入新一轮断连判定时，清理旧周期遗留的恢复待重试状态
        pendingRecovery = false;
        pendingRecoveryTarget = '';

        const alreadyAlertedThisTarget = alertSent && alertSentTarget === resolvedTargetQQ;
        if (!alreadyAlertedThisTarget) {
          emitLog('error', `连续失败 ${consecutiveFailures} 次，判定梯子已断开，准备绕过代理通知大号...`);
          const sendRes = await notifyAlert({
            cfg: latestCfg,
            targetQQ: resolvedTargetQQ,
            message: latestCfg.downMessage,
            toastTitle: '梯子已断开',
            shouldSend: () => !isStale(),
          });
          if (isStale()) {
            return { ok: true, skipped: true, reason: 'stale', status: getStatus() };
          }
          const currentTargetAfterSend = resolveTargetQQ(sanitizeProxyMonitorConfig(loadStoreFn()?.proxyMonitor));
          if (currentTargetAfterSend !== resolvedTargetQQ) {
            syncRecipient(currentTargetAfterSend);
            return { ok: true, skipped: false, reachable: false, result: res, status: getStatus() };
          }
          if (sendRes?.ok) {
            alertSent = true;
            alertSentTarget = resolvedTargetQQ;
            lastSummary = `梯子已断开（连续失败 ${consecutiveFailures} 次：${errText}），已通知大号`;
          } else {
            lastSummary = `梯子已断开（连续失败 ${consecutiveFailures} 次：${errText}），报警发送失败，下轮重试`;
          }
        } else {
          lastSummary = `梯子仍断开（连续失败 ${consecutiveFailures} 次：${errText}），已报警防刷屏`;
        }
      } else {
        lastSummary = `检测波动（失败 ${consecutiveFailures}/${latestCfg.failThreshold}：${errText}）`;
      }
      return { ok: true, skipped: false, reachable: false, result: res, status: getStatus() };
    } catch (err) {
      if (isStale()) {
        return { ok: true, skipped: true, reason: 'stale', status: getStatus() };
      }
      const msg = `梯子检测异常: ${err?.message || String(err)}`;
      lastError = msg;
      lastSummary = msg;
      emitLog('error', msg);
      return { ok: false, skipped: false, reachable: false, error: msg, status: getStatus() };
    } finally {
      if (checkingGen === runGen) {
        checking = false;
      }
    }
  }

  async function sendTestAlert() {
    const store = loadStoreFn();
    const cfg = sanitizeProxyMonitorConfig(store?.proxyMonitor);
    const res = await notifyAlert({
      cfg,
      targetQQ: resolveTargetQQ(cfg),
      message: TEST_ALERT_MSG,
      toastTitle: '梯子监控测试',
    });
    if (res?.ok) {
      return {
        ok: true,
        message: `测试报警已通过 OneBot(直连) 发送给 ${res.targetQQ} (message_id=${res.messageId})`,
        result: res,
        status: getStatus(),
      };
    }
    return {
      ok: false,
      error: res?.error || 'OneBot 直连发送失败',
      result: res,
      status: getStatus(),
    };
  }

  function resetState() {
    generation += 1;
    checking = false;
    consecutiveFailures = 0;
    isDown = false;
    alertSent = false;
    alertSentTarget = '';
    pendingRecovery = false;
    pendingRecoveryTarget = '';
    lastError = '';
    lastSummary = '已手动重置梯子监控状态与失败计数';
    emitLog('info', lastSummary);
    return getStatus();
  }

  function reschedule() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (stopped) return;
    const store = loadStoreFn();
    const cfg = sanitizeProxyMonitorConfig(store?.proxyMonitor);
    if (!cfg.enabled) {
      if (warmupTimer) {
        clearTimeout(warmupTimer);
        warmupTimer = null;
      }
      generation += 1;
      checking = false;
      return;
    }
    timer = setInterval(() => {
      void checkNow({ manual: false }).catch(() => {});
    }, cfg.intervalSec * 1000);
    timer.unref?.();
  }

  function start() {
    if (stopped) return;
    const store = loadStoreFn();
    const cfg = sanitizeProxyMonitorConfig(store?.proxyMonitor);
    if (!cfg.enabled) {
      lastSummary = '梯子（代理）断连监控已关闭';
      return;
    }
    if (warmupTimer) clearTimeout(warmupTimer);
    warmupTimer = setTimeout(() => {
      warmupTimer = null;
      void checkNow({ manual: false }).catch(() => {});
    }, 8000);
    warmupTimer.unref?.();
    reschedule();
    lastSummary = `监控中（每 ${cfg.intervalSec}s 检测 Google，连续失败 ${cfg.failThreshold} 次直连 OneBot 报警）`;
  }

  function stop() {
    stopped = true;
    generation += 1;
    checking = false;
    if (warmupTimer) {
      clearTimeout(warmupTimer);
      warmupTimer = null;
    }
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function refreshSchedule() {
    stopped = false;
    reschedule();
    const store = loadStoreFn();
    const cfg = sanitizeProxyMonitorConfig(store?.proxyMonitor);
    syncRecipient(resolveTargetQQ(cfg));
    lastSummary = cfg.enabled
      ? `监控中（每 ${cfg.intervalSec}s 检测 Google，连续失败 ${cfg.failThreshold} 次直连 OneBot 报警）`
      : '梯子（代理）断连监控已关闭';
  }

  return {
    start,
    stop,
    checkNow,
    sendTestAlert,
    resetState,
    refreshSchedule,
    getStatus,
  };
}
