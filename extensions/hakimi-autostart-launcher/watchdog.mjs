import { appendStoreLog, loadStore, sanitizeWatchdogConfig } from './store.mjs';
import {
  detectSnowLumaActiveAccounts,
  probeEnvironment,
  probeSnowLumaQuick,
  probeWechatBridgeStatus,
  restartWhaleBridge,
  runLaunchItems,
  sendCrossPlatformAlert,
  sendDesktopNotification,
  stopHungSnowLuma,
} from './launcher.mjs';

const NOTIFY_COOLDOWN_MS = 15 * 60 * 1000;
const CROSS_NOTIFY_COOLDOWN_MS = 10 * 60 * 1000;
const HOOK_DROP_EXTRA_THRESHOLD = 1;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createTargetState() {
  return {
    failCount: 0,
    restartTimes: [],
    lastRestartAt: 0,
    circuitOpen: false,
    circuitOpenedAt: 0,
    lastNotifyAt: 0,
    lastCrossNotifyAt: 0,
    lastReason: 'unknown',
    loginAttemptedForSession: false,
  };
}

function pruneWindow(times, nowMs, windowMs) {
  while (times.length > 0 && nowMs - times[0] > windowMs) {
    times.shift();
  }
}

export function createWatchdog({
  loadStoreFn = loadStore,
  appendLogFn = appendStoreLog,
  probeSnowLumaQuickFn = probeSnowLumaQuick,
  probeWechatBridgeFn = probeWechatBridgeStatus,
  detectAccountsFn = detectSnowLumaActiveAccounts,
  probeEnvFn = probeEnvironment,
  runLaunchFn = runLaunchItems,
  stopHungSnowLumaFn = stopHungSnowLuma,
  restartWhaleBridgeFn = restartWhaleBridge,
  notifyFn = sendDesktopNotification,
  crossNotifyFn = sendCrossPlatformAlert,
  sleepFn = sleep,
  nowFn = () => Date.now(),
  logFn = null,
} = {}) {
  let timer = null;
  let warmupTimer = null;
  let running = false;
  let stopped = false;

  let totalChecks = 0;
  let lastCheckAt = 0;
  let lastHealAt = 0;
  let lastSummary = '尚未执行掉线巡检';
  let lastQuick = null;
  let lastWechatBridge = null;
  let lastActiveAccounts = [];
  let lastQqState = 'unknown';
  let lastWechatState = 'unknown';

  const targets = {
    snowluma: createTargetState(),
    qq: createTargetState(),
    wechat: createTargetState(),
  };

  function emitLog(level, message) {
    try { appendLogFn(level, 'watchdog', message); } catch {}
    try { logFn?.(`[hakimi-autostart] [watchdog] ${message}`); } catch {}
  }

  function safeNotify(targetKey, title, body, nowMs, { force = false } = {}) {
    const st = targets[targetKey];
    if (!st) return;
    if (!force && nowMs - st.lastNotifyAt < NOTIFY_COOLDOWN_MS) return;
    st.lastNotifyAt = nowMs;
    try {
      void Promise.resolve(notifyFn(title, body)).catch(() => {});
    } catch {}
  }

  async function safeCrossNotify({
    sourceTarget,
    wd,
    nowMs,
    message,
    qqHealthy,
    wechatHealthy,
    force = false,
  }) {
    if (!wd.crossNotifyEnabled) return false;
    const st = targets[sourceTarget];
    if (!st) return false;
    if (!force && nowMs - st.lastCrossNotifyAt < CROSS_NOTIFY_COOLDOWN_MS) return false;

    // Cross-platform routing: QQ/SnowLuma drop -> notify via WeChat; WeChat drop -> notify via QQ
    const sendViaWechat = sourceTarget === 'snowluma' || sourceTarget === 'qq';
    const canSend = sendViaWechat ? wechatHealthy : qqHealthy;
    const targetKey = sendViaWechat ? wd.notifyWechatTarget : wd.notifyQQTarget;
    const channelLabel = sendViaWechat ? '微信' : 'QQ';

    if (!canSend || !targetKey) return false;
    st.lastCrossNotifyAt = nowMs;
    try {
      const res = await crossNotifyFn({ targetKey, message });
      if (res?.ok) {
        emitLog('info', `已通过${channelLabel} (${targetKey}) 发送掉线提醒`);
        return true;
      }
      emitLog('warn', `通过${channelLabel}发送掉线提醒失败：${res?.error || '未知错误'}`);
    } catch (err) {
      emitLog('warn', `通过${channelLabel}发送掉线提醒异常：${err?.message || String(err)}`);
    }
    return false;
  }

  function isInCooldown(tState, nowMs, cooldownMs) {
    return tState.lastRestartAt > 0 && nowMs - tState.lastRestartAt < cooldownMs;
  }

  async function checkAndRecordRestart(targetKey, targetLabel, nowMs, wd, healthFlags) {
    const tState = targets[targetKey];
    const windowMs = wd.windowMinutes * 60 * 1000;
    pruneWindow(tState.restartTimes, nowMs, windowMs);
    if (tState.restartTimes.length >= wd.maxRestartsPerWindow) {
      if (!tState.circuitOpen) {
        tState.circuitOpen = true;
        tState.circuitOpenedAt = nowMs;
        const msg = `${targetLabel} 在 ${wd.windowMinutes} 分钟内已自动重启 ${tState.restartTimes.length} 次，已触发熔断保护停止自动拉起，请人工检查`;
        emitLog('error', msg);
        safeNotify(targetKey, '哈基米掉线自愈熔断告警', msg, nowMs, { force: true });
        await safeCrossNotify({
          sourceTarget: targetKey,
          wd,
          nowMs,
          message: `【掉线熔断】${msg}`,
          ...healthFlags,
          force: true,
        });
      }
      return false;
    }
    tState.restartTimes.push(nowMs);
    tState.lastRestartAt = nowMs;
    return true;
  }

  function updateCircuitAutoRecovery(tState, nowMs, wd) {
    const windowMs = wd.windowMinutes * 60 * 1000;
    pruneWindow(tState.restartTimes, nowMs, windowMs);
    if (tState.circuitOpen && tState.restartTimes.length === 0) {
      tState.circuitOpen = false;
      tState.circuitOpenedAt = 0;
    }
  }

  function getStatus() {
    const store = loadStoreFn();
    const wd = sanitizeWatchdogConfig(store?.watchdog);
    const nowMs = nowFn();
    const windowMs = wd.windowMinutes * 60 * 1000;
    pruneWindow(targets.snowluma.restartTimes, nowMs, windowMs);
    pruneWindow(targets.qq.restartTimes, nowMs, windowMs);
    pruneWindow(targets.wechat.restartTimes, nowMs, windowMs);

    return {
      enabled: wd.enabled,
      running: Boolean(timer || warmupTimer) && !stopped,
      checking: running,
      config: wd,
      totalChecks,
      lastCheckAt,
      lastHealAt,
      lastSummary,
      lastQqState,
      lastWechatState,
      lastQuick,
      lastWechatBridge,
      lastActiveAccounts,
      circuitOpen: targets.snowluma.circuitOpen || targets.qq.circuitOpen || targets.wechat.circuitOpen,
      targets: {
        snowluma: {
          failCount: targets.snowluma.failCount,
          restartsInWindow: targets.snowluma.restartTimes.length,
          lastRestartAt: targets.snowluma.lastRestartAt,
          circuitOpen: targets.snowluma.circuitOpen,
          lastReason: targets.snowluma.lastReason,
        },
        qq: {
          failCount: targets.qq.failCount,
          restartsInWindow: targets.qq.restartTimes.length,
          lastRestartAt: targets.qq.lastRestartAt,
          circuitOpen: targets.qq.circuitOpen,
          lastReason: targets.qq.lastReason,
          waitingManual: targets.qq.loginAttemptedForSession,
        },
        wechat: {
          failCount: targets.wechat.failCount,
          restartsInWindow: targets.wechat.restartTimes.length,
          lastRestartAt: targets.wechat.lastRestartAt,
          circuitOpen: targets.wechat.circuitOpen,
          lastReason: targets.wechat.lastReason,
          waitingManual: targets.wechat.loginAttemptedForSession,
        },
      },
    };
  }

  function resetCircuit(target = 'all') {
    const keys = ['snowluma', 'qq', 'wechat'].includes(target) ? [target] : ['snowluma', 'qq', 'wechat'];
    for (const k of keys) {
      targets[k] = createTargetState();
    }
    lastSummary = '已手动重置看门狗计数与熔断状态';
    emitLog('info', lastSummary);
    return getStatus();
  }

  async function restartSnowLuma(store, wd, nowMs, reasonLabel, healthFlags) {
    const tState = targets.snowluma;
    const cooldownMs = wd.cooldownSec * 1000;
    if (isInCooldown(tState, nowMs, cooldownMs)) {
      const waitSec = Math.ceil((cooldownMs - (nowMs - tState.lastRestartAt)) / 1000);
      return `SnowLuma 冷却中（剩余 ${waitSec}s），暂不重复重启`;
    }
    if (!(await checkAndRecordRestart('snowluma', 'SnowLuma', nowMs, wd, healthFlags))) {
      return 'SnowLuma 已触发熔断保护，等待人工检查';
    }

    emitLog('warn', `检测到 SnowLuma 异常（${reasonLabel}），准备清理残留并自动重启…`);
    await safeCrossNotify({
      sourceTarget: 'snowluma',
      wd,
      nowMs,
      message: `【掉线告警】QQ/SnowLuma 掉线了（${reasonLabel}），正在尝试自动重启；如未恢复请回桌面控制台 → 全家桶自启 点击「立即检查/自愈」重启。`,
      ...healthFlags,
    });
    try {
      const cleanRes = await stopHungSnowLumaFn(store.builtins.snowluma.dirPath, store.builtins.snowluma.entryScript);
      if (cleanRes?.killedPids?.length) {
        emitLog('info', `已清理 SnowLuma 残留进程 PID=${cleanRes.killedPids.join(',')}`);
        await sleepFn(800);
      }
    } catch {}

    const runRes = await runLaunchFn({ targetId: 'snowluma', trigger: 'watchdog', log: logFn });
    tState.failCount = 0;
    if (runRes?.ok) {
      lastHealAt = nowMs;
      const msg = `SnowLuma 已自动重启恢复（原因：${reasonLabel}）`;
      emitLog('ok', msg);
      if (wd.notifyOnAction) {
        safeNotify('snowluma', '哈基米掉线自愈成功', msg, nowMs, { force: true });
      }
      return msg;
    }
    const errMsg = `SnowLuma 自动重启失败：${runRes?.message || '未知错误'}`;
    emitLog('error', errMsg);
    safeNotify('snowluma', '哈基米掉线自愈失败', errMsg, nowMs, { force: true });
    return errMsg;
  }

  async function restartQQ(wd, nowMs, reasonLabel, healthFlags) {
    const tState = targets.qq;
    const cooldownMs = wd.cooldownSec * 1000;
    if (isInCooldown(tState, nowMs, cooldownMs)) {
      const waitSec = Math.ceil((cooldownMs - (nowMs - tState.lastRestartAt)) / 1000);
      return `QQ 冷却中（剩余 ${waitSec}s），暂不重复拉起`;
    }
    if (!(await checkAndRecordRestart('qq', 'QQ', nowMs, wd, healthFlags))) {
      return 'QQ 已触发熔断保护，等待人工检查';
    }

    emitLog('warn', `检测到 QQ 异常（${reasonLabel}），正在尝试自动拉起…`);
    await safeCrossNotify({
      sourceTarget: 'qq',
      wd,
      nowMs,
      message: `【掉线告警】QQ 客户端异常（${reasonLabel}），正在尝试自动拉起；如需扫码或手动重启请在桌面控制台处理。`,
      ...healthFlags,
    });
    const runRes = await runLaunchFn({ targetId: 'qq', trigger: 'watchdog', log: logFn });
    tState.failCount = 0;
    const qqState = runRes?.probe?.builtins?.qq?.state;
    const qqStep = (runRes?.results || []).find((r) => r.id === 'qq');
    if (qqStep?.status === 'success' && qqState === 'logged_in_or_main') {
      lastHealAt = nowMs;
      const msg = `QQ 已自动恢复：${qqStep.message || '启动成功'}`;
      emitLog('ok', msg);
      if (wd.notifyOnAction) {
        safeNotify('qq', '哈基米 QQ 自愈成功', msg, nowMs, { force: true });
      }
      return msg;
    }
    if (qqStep?.status === 'warning' || qqState === 'login_or_compact' || (qqStep?.status === 'success' && qqState && qqState !== 'stopped')) {
      tState.loginAttemptedForSession = true;
      const msg = qqState === 'login_or_compact'
        ? `QQ 已拉起但停留在登录窗口，需人工确认：${qqStep?.message || '请检查登录窗口'}`
        : `QQ 已拉起但需人工确认：${qqStep?.message || '请检查登录窗口'}`;
      emitLog('warn', msg);
      safeNotify('qq', 'QQ 需要人工登录确认', msg, nowMs);
      await safeCrossNotify({
        sourceTarget: 'qq',
        wd,
        nowMs,
        message: `【需人工处理】${msg}，请在桌面端完成确认或重启。`,
        ...healthFlags,
        force: true,
      });
      return msg;
    }
    const errMsg = `QQ 自动拉起失败：${qqStep?.message || runRes?.message || '未知错误'}`;
    emitLog('error', errMsg);
    safeNotify('qq', 'QQ 自动拉起失败', errMsg, nowMs, { force: true });
    return errMsg;
  }

  async function healWechat(wd, nowMs, reasonLabel, mode, healthFlags) {
    const tState = targets.wechat;
    const cooldownMs = wd.cooldownSec * 1000;
    if (isInCooldown(tState, nowMs, cooldownMs)) {
      const waitSec = Math.ceil((cooldownMs - (nowMs - tState.lastRestartAt)) / 1000);
      return `微信冷却中（剩余 ${waitSec}s），暂不重复重启`;
    }
    if (!(await checkAndRecordRestart('wechat', '微信', nowMs, wd, healthFlags))) {
      return '微信已触发熔断保护，等待人工检查';
    }

    emitLog('warn', `检测到微信异常（${reasonLabel}），正在尝试自动恢复…`);
    await safeCrossNotify({
      sourceTarget: 'wechat',
      wd,
      nowMs,
      message: `【掉线告警】微信端掉线了（${reasonLabel}），看门狗正在自动恢复；你也可以回复 /巡检自愈 手动触发检查重启。`,
      ...healthFlags,
    });

    tState.failCount = 0;
    if (mode === 'whale_restart') {
      const whRes = await restartWhaleBridgeFn();
      if (whRes?.ok) {
        lastHealAt = nowMs;
        const msg = `微信 Whale 桥接已触发重启（原因：${reasonLabel}）`;
        emitLog('ok', msg);
        if (wd.notifyOnAction) {
          safeNotify('wechat', '哈基米微信自愈成功', msg, nowMs, { force: true });
        }
        return msg;
      }
      const errMsg = `微信 Whale 桥接重启失败：${whRes?.error || '未知错误'}`;
      emitLog('error', errMsg);
      safeNotify('wechat', '哈基米微信自愈失败', errMsg, nowMs, { force: true });
      return errMsg;
    }

    const runRes = await runLaunchFn({ targetId: 'wechat', trigger: 'watchdog', log: logFn });
    const wcStep = (runRes?.results || []).find((r) => r.id === 'wechat');
    if (wcStep?.status === 'success') {
      lastHealAt = nowMs;
      const msg = `微信已自动拉起：${wcStep.message || '启动成功'}`;
      emitLog('ok', msg);
      if (wd.notifyOnAction) {
        safeNotify('wechat', '哈基米微信自愈成功', msg, nowMs, { force: true });
      }
      return msg;
    }
    const errMsg = `微信自动拉起失败：${wcStep?.message || runRes?.message || '未知错误'}`;
    emitLog('error', errMsg);
    safeNotify('wechat', '哈基米微信自愈失败', errMsg, nowMs, { force: true });
    return errMsg;
  }

  async function tick({ manual = false, immediate = false } = {}) {
    if (running) {
      return { ok: true, skipped: true, reason: 'busy', status: getStatus() };
    }
    const store = loadStoreFn();
    const wd = sanitizeWatchdogConfig(store?.watchdog);
    if (!manual && !wd.enabled) {
      return { ok: true, skipped: true, reason: 'disabled', status: getStatus() };
    }

    const monitorSl = Boolean(wd.monitorSnowluma && store?.builtins?.snowluma?.enabled);
    const monitorQq = Boolean(wd.monitorQQ && store?.builtins?.qq?.enabled);
    const monitorWc = Boolean(wd.monitorWechat && store?.builtins?.wechat?.enabled);
    if (!monitorSl && !monitorQq && !monitorWc) {
      lastSummary = 'SnowLuma / QQ / 微信守护均未启用';
      return { ok: true, skipped: true, reason: 'no_targets', status: getStatus() };
    }

    running = true;
    const nowMs = nowFn();
    totalChecks += 1;
    lastCheckAt = nowMs;
    const actions = [];

    try {
      updateCircuitAutoRecovery(targets.snowluma, nowMs, wd);
      updateCircuitAutoRecovery(targets.qq, nowMs, wd);
      updateCircuitAutoRecovery(targets.wechat, nowMs, wd);

      // Fast path: pure Node HTTP + TCP checks (zero PowerShell overhead when healthy!)
      const [quick, wcBridge] = await Promise.all([
        (monitorSl || monitorQq || wd.crossNotifyEnabled)
          ? probeSnowLumaQuickFn(store.builtins.snowluma)
          : Promise.resolve({ webuiOk: true, onebotHttpOk: true, onebotWsOk: true, reportedOffline: false }),
        (monitorWc || wd.crossNotifyEnabled)
          ? probeWechatBridgeFn()
          : Promise.resolve({ ok: true, consoleReachable: true, online: true }),
      ]);
      lastQuick = quick;
      lastWechatBridge = wcBridge;

      const qqHealthy = Boolean(quick.webuiOk && quick.onebotHttpOk && quick.onebotWsOk && !quick.reportedOffline);
      const wechatHealthy = Boolean(wcBridge?.online);
      const healthFlags = { qqHealthy, wechatHealthy };

      const needQqCheck = (monitorSl || monitorQq) && !qqHealthy;
      const needWcCheck = monitorWc && !wechatHealthy;

      if (!needQqCheck && !needWcCheck && !manual) {
        targets.snowluma.failCount = 0;
        targets.snowluma.lastReason = 'healthy';
        targets.qq.failCount = 0;
        targets.qq.lastReason = 'healthy';
        targets.qq.loginAttemptedForSession = false;
        targets.wechat.failCount = 0;
        targets.wechat.lastReason = 'healthy';
        targets.wechat.loginAttemptedForSession = false;
        lastQqState = 'online_inferred';
        lastWechatState = 'online_inferred';
        lastSummary = '全链路正常（SnowLuma / QQ / 微信均在线）';
        return { ok: true, skipped: false, healthy: true, actions, status: getStatus() };
      }

      // Something looks degraded (or manual check requested): run full Windows probe
      const probe = await probeEnvFn(store);
      const qqInfo = probe?.builtins?.qq || { running: false, state: 'stopped' };
      const qqState = qqInfo.state || (qqInfo.running ? 'background_or_tray' : 'stopped');
      lastQqState = qqState;

      const wcInfo = probe?.builtins?.wechat || { running: false, state: 'stopped' };
      const wcState = wcInfo.state || (wcInfo.running ? 'running' : 'stopped');
      lastWechatState = wcState;

      // 1) Handle QQ state
      if (monitorQq) {
        if (qqState === 'stopped' || !qqInfo.running) {
          targets.qq.failCount += 1;
          targets.qq.lastReason = 'stopped';
          targets.qq.loginAttemptedForSession = false;
          if (immediate || targets.qq.failCount >= wd.failThreshold) {
            actions.push(await restartQQ(wd, nowMs, 'QQ 进程未运行', healthFlags));
          } else {
            actions.push(`QQ 未运行（失败计数 ${targets.qq.failCount}/${wd.failThreshold}）`);
          }
        } else if (qqState === 'login_or_compact') {
          targets.qq.failCount = 0;
          targets.qq.lastReason = 'login_window';
          if (!targets.qq.loginAttemptedForSession && store.builtins.qq.autoClickLogin) {
            targets.qq.loginAttemptedForSession = true;
            emitLog('warn', '检测到 QQ 停留在登录窗口，尝试自动点击登录一次…');
            const runRes = await runLaunchFn({ targetId: 'qq', trigger: 'watchdog', log: logFn });
            const qqStep = (runRes?.results || []).find((r) => r.id === 'qq');
            if (qqStep?.status === 'success') {
              lastHealAt = nowMs;
              const msg = `QQ 自动登录触发成功：${qqStep.message}`;
              emitLog('ok', msg);
              actions.push(msg);
            } else {
              const msg = `QQ 停留在登录窗口需人工确认：${qqStep?.message || '请扫码或点击登录'}`;
              emitLog('warn', msg);
              safeNotify('qq', 'QQ 需要人工登录确认', msg, nowMs);
              await safeCrossNotify({
                sourceTarget: 'qq',
                wd,
                nowMs,
                message: `【掉线告警】${msg}，请在桌面端确认登录或重启。`,
                ...healthFlags,
              });
              actions.push(msg);
            }
          } else {
            const msg = 'QQ 停留在登录窗口，等待人工确认（已避免重复点击/重启）';
            safeNotify('qq', 'QQ 需要人工登录确认', msg, nowMs);
            await safeCrossNotify({
              sourceTarget: 'qq',
              wd,
              nowMs,
              message: `【掉线告警】${msg}。`,
              ...healthFlags,
            });
            actions.push(msg);
          }
        } else {
          targets.qq.failCount = 0;
          targets.qq.loginAttemptedForSession = false;
          targets.qq.lastReason = qqState;
        }
      }

      // 2) Handle SnowLuma state
      if (monitorSl) {
        if (!quick.webuiOk) {
          targets.snowluma.failCount += 1;
          targets.snowluma.lastReason = 'webui_unreachable';
          if (immediate || targets.snowluma.failCount >= wd.failThreshold) {
            actions.push(await restartSnowLuma(store, wd, nowMs, `WebUI(${store.builtins.snowluma.webuiPort}) 无响应`, healthFlags));
          } else {
            actions.push(`SnowLuma WebUI 无响应（失败计数 ${targets.snowluma.failCount}/${wd.failThreshold}）`);
          }
        } else if (quick.reportedOffline) {
          targets.snowluma.failCount = 0;
          targets.snowluma.lastReason = 'qq_reported_offline';
          const msg = 'SnowLuma 在线，但 OneBot 报告 QQ 账号离线，已发通知提醒（不盲目重启）';
          emitLog('warn', msg);
          safeNotify('qq', '哈基米 QQ 账号离线提醒', 'SnowLuma 仍在运行，但 QQ 账号显示离线，请检查是否掉线或需要重新登录。', nowMs);
          await safeCrossNotify({
            sourceTarget: 'qq',
            wd,
            nowMs,
            message: '【掉线告警】SnowLuma 在线但 QQ 账号显示离线，请在桌面端检查是否需要重新登录或重启。',
            ...healthFlags,
          });
          actions.push(msg);
        } else if (
          (qqState === 'logged_in_or_main' || qqState === 'background_or_tray')
          && !quick.onebotHttpOk
          && !quick.onebotWsOk
        ) {
          const targetUin = String(store?.builtins?.qq?.targetUin || '').trim();
          const acctInfo = targetUin ? await Promise.resolve(detectAccountsFn(store.builtins.snowluma.dirPath)) : { ok: false, activeUins: [], activeAccounts: [] };
          lastActiveAccounts = Array.isArray(acctInfo?.activeAccounts) ? acctInfo.activeAccounts : [];
          const onlyOtherAccountsOnline = Boolean(
            targetUin
            && acctInfo?.ok
            && acctInfo.activeUins.length > 0
            && !acctInfo.activeUins.includes(targetUin),
          );
          if (onlyOtherAccountsOnline) {
            targets.snowluma.failCount = 0;
            targets.snowluma.lastReason = 'waiting_for_target_qq';
            targets.qq.lastReason = 'wrong_account_online';
            targets.qq.loginAttemptedForSession = true;
            const onlineDesc = lastActiveAccounts
              .map((a) => (a.nickname ? `${a.uin}(${a.nickname})` : a.uin))
              .join('、');
            const botLabel = store?.builtins?.qq?.targetNickname
              ? `${targetUin}(${store.builtins.qq.targetNickname})`
              : targetUin;
            const msg = `当前仅检测到非目标 QQ 在线：${onlineDesc}，机器人号 ${botLabel} 未登录（不误重启 SnowLuma）`;
            emitLog('warn', msg);
            safeNotify('qq', '机器人 QQ 小号未登录', msg, nowMs);
            await safeCrossNotify({
              sourceTarget: 'qq',
              wd,
              nowMs,
              message: `【掉线提醒】${msg}，请在电脑多开登录机器人小号。`,
              ...healthFlags,
            });
            actions.push(msg);
          } else {
            targets.snowluma.failCount += 1;
            targets.snowluma.lastReason = 'onebot_ports_down_while_qq_running';
            const hookThreshold = wd.failThreshold + HOOK_DROP_EXTRA_THRESHOLD;
            if (immediate || targets.snowluma.failCount >= hookThreshold) {
              actions.push(await restartSnowLuma(store, wd, nowMs, 'QQ 运行中但 OneBot 端口均离线', healthFlags));
            } else {
              actions.push(`OneBot 端口未监听（失败计数 ${targets.snowluma.failCount}/${hookThreshold}）`);
            }
          }
        } else if (quick.webuiOk && quick.onebotHttpOk && quick.onebotWsOk) {
          targets.snowluma.failCount = 0;
          targets.snowluma.lastReason = 'healthy';
        } else if (qqState === 'stopped' || qqState === 'login_or_compact') {
          targets.snowluma.failCount = 0;
          targets.snowluma.lastReason = 'waiting_for_qq';
        } else {
          targets.snowluma.lastReason = 'partial_degraded';
          actions.push(`SnowLuma 端口部分就绪（HTTP:${quick.onebotHttpOk ? '通' : '断'} / WS:${quick.onebotWsOk ? '通' : '断'}）`);
        }
      }

      // 3) Handle WeChat / Whale bridge state
      if (monitorWc) {
        if (wcState === 'stopped' || !wcInfo.running) {
          targets.wechat.failCount += 1;
          targets.wechat.lastReason = 'stopped';
          targets.wechat.loginAttemptedForSession = false;
          if (immediate || targets.wechat.failCount >= wd.failThreshold) {
            actions.push(await healWechat(wd, nowMs, '微信进程未运行', 'launch_wechat', healthFlags));
          } else {
            actions.push(`微信未运行（失败计数 ${targets.wechat.failCount}/${wd.failThreshold}）`);
          }
        } else if (wcState === 'login_window') {
          targets.wechat.failCount = 0;
          targets.wechat.lastReason = 'login_window';
          targets.wechat.loginAttemptedForSession = true;
          const msg = '微信停留在扫码登录界面，等待人工扫码确认';
          emitLog('warn', msg);
          safeNotify('wechat', '微信需要扫码登录', msg, nowMs);
          await safeCrossNotify({
            sourceTarget: 'wechat',
            wd,
            nowMs,
            message: '【掉线告警】微信停留在扫码登录界面，请在电脑上重新扫码登录（可发 /巡检自愈 查看状态）。',
            ...healthFlags,
          });
          actions.push(msg);
        } else if (wcBridge?.consoleReachable && !wcBridge.online) {
          targets.wechat.failCount += 1;
          targets.wechat.lastReason = 'whale_offline';
          targets.wechat.loginAttemptedForSession = false;
          const bridgeThreshold = wd.failThreshold + HOOK_DROP_EXTRA_THRESHOLD;
          if (immediate || targets.wechat.failCount >= bridgeThreshold) {
            actions.push(await healWechat(wd, nowMs, '微信进程在运行但 Whale 桥接离线', 'whale_restart', healthFlags));
          } else {
            actions.push(`微信 Whale 桥接离线（失败计数 ${targets.wechat.failCount}/${bridgeThreshold}）`);
          }
        } else if (!wcBridge?.consoleReachable) {
          targets.wechat.lastReason = 'console_unreachable';
          actions.push('控制台 API 暂不可达，跳过微信桥接重启判断');
        } else {
          targets.wechat.failCount = 0;
          targets.wechat.loginAttemptedForSession = false;
          targets.wechat.lastReason = 'healthy';
        }
      }

      if (actions.length === 0) {
        lastSummary = '全链路正常（SnowLuma / QQ / 微信均健康）';
      } else {
        lastSummary = actions.join('；');
      }

      return {
        ok: true,
        skipped: false,
        healthy: actions.length === 0,
        actions,
        status: getStatus(),
      };
    } catch (err) {
      const msg = `看门狗巡检异常：${err?.message || String(err)}`;
      lastSummary = msg;
      emitLog('error', msg);
      return { ok: false, skipped: false, error: msg, status: getStatus() };
    } finally {
      running = false;
    }
  }

  function reschedule() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (stopped) return;
    const store = loadStoreFn();
    const wd = sanitizeWatchdogConfig(store?.watchdog);
    if (!wd.enabled) return;
    timer = setInterval(() => {
      void tick({ manual: false }).catch(() => {});
    }, wd.intervalSec * 1000);
    timer.unref?.();
  }

  function start() {
    if (stopped) return;
    const store = loadStoreFn();
    const wd = sanitizeWatchdogConfig(store?.watchdog);
    if (!wd.enabled) {
      lastSummary = '掉线自愈看门狗已关闭';
      return;
    }
    if (warmupTimer) clearTimeout(warmupTimer);
    warmupTimer = setTimeout(() => {
      warmupTimer = null;
      void tick({ manual: false }).catch(() => {});
    }, wd.startupGraceSec * 1000);
    warmupTimer.unref?.();
    reschedule();
    lastSummary = `看门狗已启动（每 ${wd.intervalSec}s 巡检 QQ/SnowLuma/微信，连续失败 ${wd.failThreshold} 次触发自愈）`;
  }

  function stop() {
    stopped = true;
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
    const wd = sanitizeWatchdogConfig(store?.watchdog);
    lastSummary = wd.enabled
      ? `看门狗已更新（每 ${wd.intervalSec}s 巡检 QQ/SnowLuma/微信，连续失败 ${wd.failThreshold} 次触发自愈）`
      : '掉线自愈看门狗已关闭';
  }

  return {
    start,
    stop,
    tick,
    resetCircuit,
    refreshSchedule,
    getStatus,
  };
}
