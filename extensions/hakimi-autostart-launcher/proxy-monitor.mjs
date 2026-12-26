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
  let stopped = false;
  let epoch = 0;
  let lastAlertTargetQQ = '';

  let totalChecks = 0;
  let consecutiveFailures = 0;
  let isDown = false;
  let alertSent = false;
  let pendingRecoveryAlert = false;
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

  function getStatus() {
    const store = loadStoreFn();
    const cfg = sanitizeProxyMonitorConfig(store?.proxyMonitor);
    const ob = getOneBotInfoFn();
    return {
      enabled: cfg.enabled,
      running: Boolean(timer || warmupTimer) && !stopped,
      checking,
      config: cfg,
      targetQQResolved: cfg.targetQQ || ob.ownerQQ || '',
      onebotHttpUrl: ob.httpUrl,
      totalChecks,
      consecutiveFailures,
      isDown,
      alertSent,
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

  async function notifyAlert({ cfg, message, toastTitle, isCurrent = () => true }) {
    if (!isCurrent()) return { ok: false, cancelled: true };
    const targetQQ = cfg.targetQQ || getOneBotInfoFn().ownerQQ || '';
    const qqRes = await sendQqFn({ userId: targetQQ, message, timeoutMs: 8000 });
    if (qqRes?.ok) {
      emitLog('ok', `已通过 OneBot(直连) 发送私聊给 ${qqRes.targetQQ} (message_id=${qqRes.messageId}): ${message}`);
    } else {
      emitLog('error', `OneBot(直连) 发送失败: ${qqRes?.error || '未知错误'}`);
    }
    if (cfg.notifyDesktop && isCurrent()) {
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

    checking = true;
    const myEpoch = epoch;
    const nowMs = nowFn();
    totalChecks += 1;
    lastCheckAt = nowMs;
    try {
      const res = await checkFn({
        url: cfg.checkUrl,
        timeoutMs: cfg.timeoutSec * 1000,
      });
      if (stopped || myEpoch !== epoch) {
        return { ok: true, skipped: true, reason: 'cancelled', status: getStatus() };
      }
      const isCurrent = () => !stopped && myEpoch === epoch && JSON.stringify(sanitizeProxyMonitorConfig(loadStoreFn()?.proxyMonitor)) === JSON.stringify(cfg);
      const latest = sanitizeProxyMonitorConfig(loadStoreFn()?.proxyMonitor);
      if (JSON.stringify(latest) !== JSON.stringify(cfg) || (!manual && !latest.enabled)) {
        return { ok: true, skipped: true, reason: 'cancelled', status: getStatus() };
      }
      if (manual) {
        // Manual connectivity checks are read-only; the explicit test-alert button sends.
        return { ok: true, skipped: false, reachable: Boolean(res.ok), result: res, status: { ...getStatus(), checking: false, lastSummary: res.ok ? '本次手动检测连通' : '本次手动检测失败' } };
      }
      const curTargetQQ = cfg.targetQQ || getOneBotInfoFn().ownerQQ || '';
      if (curTargetQQ && lastAlertTargetQQ && curTargetQQ !== lastAlertTargetQQ) {
        alertSent = false;
        pendingRecoveryAlert = false;
      }
      lastAlertTargetQQ = curTargetQQ;
      lastStatusCode = res.statusCode || 0;
      lastLatencyMs = res.latencyMs || 0;
      lastViaProxy = res.viaProxy || '';
      lastError = res.error || '';

      const modeText = lastViaProxy ? `系统代理 ${lastViaProxy}` : '直连/TUN';

      if (res.ok) {
        lastOkAt = nowMs;
        if (isDown || pendingRecoveryAlert) {
          const wasDown = isDown;
          isDown = false;
          consecutiveFailures = 0;
          if (wasDown) {
            emitLog('info', `检测到 Google 已恢复连通 (HTTP ${lastStatusCode}, ${lastLatencyMs}ms, ${modeText})`);
          }
          if (alertSent || pendingRecoveryAlert) {
            const sendRes = await notifyAlert({
              cfg,
              message: cfg.upMessage,
              toastTitle: '梯子已恢复',
              isCurrent,
            });
            if (!isCurrent()) return { ok: true, skipped: true, reason: 'cancelled', status: getStatus() };
            if (sendRes?.ok) {
              alertSent = false;
              pendingRecoveryAlert = false;
              lastSummary = `Google 已恢复连通（HTTP ${lastStatusCode}, ${lastLatencyMs}ms, ${modeText}），已通知大号`;
            } else {
              alertSent = false;
              pendingRecoveryAlert = true;
              lastSummary = `Google 已恢复连通，但恢复通知发送失败，将在下次检测重试`;
            }
          } else {
            lastSummary = `Google 已恢复连通（HTTP ${lastStatusCode}, ${lastLatencyMs}ms, ${modeText}）`;
          }
        } else if (consecutiveFailures > 0) {
          const prev = consecutiveFailures;
          consecutiveFailures = 0;
          lastSummary = `Google 连通正常（偶发失败 ${prev} 次已清零，${lastLatencyMs}ms, ${modeText}）`;
          emitLog('info', lastSummary);
        } else {
          lastSummary = `Google 连通正常（HTTP ${lastStatusCode}, ${lastLatencyMs}ms, ${modeText}）`;
        }
        return { ok: true, skipped: false, reachable: true, result: res, status: getStatus() };
      }

      // Check failed
      consecutiveFailures += 1;
      const errText = res.error || `HTTP ${res.statusCode || 0}`;
      emitLog('warn', `Google 检测失败 (${consecutiveFailures}/${cfg.failThreshold}, ${modeText}): ${errText}`);

      if (consecutiveFailures >= cfg.failThreshold) {
        const becameDown = !isDown;
        isDown = true;
        if (becameDown) lastDownAt = nowMs;
        if (!alertSent) {
          emitLog('error', `连续失败 ${consecutiveFailures} 次，判定梯子已断开，准备绕过代理通知大号...`);
          const sendRes = await notifyAlert({
            cfg,
            message: cfg.downMessage,
            toastTitle: '梯子已断开',
            isCurrent,
          });
          if (!isCurrent()) return { ok: true, skipped: true, reason: 'cancelled', status: getStatus() };
          if (sendRes?.ok) {
            alertSent = true;
            lastSummary = `梯子已断开（连续失败 ${consecutiveFailures} 次：${errText}），已通知大号`;
          } else {
            lastSummary = `梯子已断开（连续失败 ${consecutiveFailures} 次：${errText}），报警发送失败，下轮重试`;
          }
        } else {
          lastSummary = `梯子仍断开（连续失败 ${consecutiveFailures} 次：${errText}），已报警防刷屏`;
        }
      } else {
        lastSummary = `检测波动（失败 ${consecutiveFailures}/${cfg.failThreshold}：${errText}）`;
      }
      return { ok: true, skipped: false, reachable: false, result: res, status: getStatus() };
    } catch (err) {
      const msg = `梯子检测异常: ${err?.message || String(err)}`;
      lastError = msg;
      lastSummary = msg;
      emitLog('error', msg);
      return { ok: false, skipped: false, reachable: false, error: msg, status: getStatus() };
    } finally {
      checking = false;
    }
  }

  async function sendTestAlert() {
    const store = loadStoreFn();
    const cfg = sanitizeProxyMonitorConfig(store?.proxyMonitor);
    const res = await notifyAlert({
      cfg,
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
    epoch += 1;
    consecutiveFailures = 0;
    isDown = false;
    alertSent = false;
    pendingRecoveryAlert = false;
    lastAlertTargetQQ = '';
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
    if (!cfg.enabled) return;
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
    epoch += 1;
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
    epoch += 1;
    reschedule();
    const store = loadStoreFn();
    const cfg = sanitizeProxyMonitorConfig(store?.proxyMonitor);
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
