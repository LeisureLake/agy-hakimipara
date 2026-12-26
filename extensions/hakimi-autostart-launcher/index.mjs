import {
  loadStore,
  sanitizeCustomItem,
  sanitizeProxyMonitorConfig,
  sanitizeWatchdogConfig,
  shouldTriggerBootAutoStart,
  updateStore,
} from './store.mjs';
import { probeEnvironment, probeWechatBridgeStatus, runLaunchItems } from './launcher.mjs';
import { renderLauncherPanelHtml } from './panel.mjs';
import { createWatchdog } from './watchdog.mjs';
import { createProxyMonitor } from './proxy-monitor.mjs';

const watchdog = createWatchdog({
  logFn: (msg) => {
    try { console.error(msg); } catch {}
  },
});

const proxyMonitor = createProxyMonitor({
  logFn: (msg) => {
    try { console.error(msg); } catch {}
  },
});

// ── 随 AGY 哈基米控制台启动自动并行拉起 & 启动掉线自愈看门狗 / 梯子断连监控 ──
// 仅在真实控制台插件沙箱 (QQ_CAT_PLUGIN_SANDBOX=1) 内触发，避免静态审计或单测误启动本机程序
if (process.env.QQ_CAT_PLUGIN_SANDBOX === '1') {
  try {
    globalThis.__hakimiAutostartWatchdogStop?.();
    globalThis.__hakimiAutostartWatchdogStop = () => {
      watchdog.stop();
      proxyMonitor.stop();
    };
  } catch {}
  try {
    const bootStore = loadStore();
    if (bootStore.autoStartOnBoot && shouldTriggerBootAutoStart(bootStore.bootCooldownSec)) {
      const delayMs = Math.max(0, Math.min(15000, Number(bootStore.bootDelayMs) || 1200));
      const timer = setTimeout(() => {
        void runLaunchItems({ targetId: 'all', trigger: 'boot' }).catch(() => {});
      }, delayMs);
      timer.unref?.();
    }
  } catch {}
  try {
    watchdog.start();
  } catch {}
  try {
    proxyMonitor.start();
  } catch {}
}

export default {
  id: 'hakimi-autostart-launcher',
  name: '伴随自启 · 全家桶极速启动器',
  version: '1.2.1',
  description: '随 AGY 哈基米控制台启动自动并行拉起 SnowLuma、QQ（支持自动登录）、新版微信（Weixin 4.x）及任意自定义程序/脚本/网页，内置掉线自愈看门狗、梯子（代理）断连直连 OneBot 报警监控、可视化管理面板与毫秒级状态探针。',
  module: 'ops',
  capsuleId: 'hakimi-autostart-launcher',
  capsuleLabel: '全家桶自启',
  author: 'HAKIMI☆PARA Community',
  license: 'MIT',
  api: 1,
  minPluginVersion: '4.1.6',
  capabilities: ['process', 'filesystem', 'network'],

  settings: [
    {
      key: 'autoStartOnBoot',
      label: '随控制台启动自动拉起全家桶',
      type: 'boolean',
      default: false,
      description: '开启后，每次运行 AGY 哈基米控制台将自动并行启动已启用的内置项与自定义项。',
    },
    {
      key: 'bootDelayMs',
      label: '开机自启延迟 (毫秒)',
      type: 'number',
      default: 1200,
      min: 0,
      max: 15000,
      description: '控制台加载插件后等待多少毫秒再拉起程序（默认 1200ms）。',
    },
    {
      key: 'allowChatCommand',
      label: '允许主人通过聊天指令触发',
      type: 'boolean',
      default: true,
      description: '允许主人在聊天中发送 /自启状态、/一键启动、/巡检自愈、/梯子状态、/测梯子 快捷操控。',
    },
    {
      key: 'watchdogEnabled',
      label: '启用掉线自愈看门狗',
      type: 'boolean',
      default: false,
      description: '运行期定期轻探 SnowLuma 与 QQ/微信，发现退出或端口假死时自动清理残留并重启（带冷却与熔断防风控）。',
    },
    {
      key: 'watchdogIntervalSec',
      label: '看门狗巡检间隔 (秒)',
      type: 'number',
      default: 45,
      min: 15,
      max: 600,
      description: '健康状态下仅做纯 Node 端口探测（0 PowerShell 开销），默认每 45 秒一次。',
    },
    {
      key: 'proxyMonitorEnabled',
      label: '启用梯子（代理）断连监控',
      type: 'boolean',
      default: false,
      description: '定期检测 Google generate_204（跟随系统代理/TUN），连续失败后绕过代理直连本地 OneBot 用小号通知大号，断开 Google 仍可独立报警。',
    },
    {
      key: 'proxyMonitorIntervalSec',
      label: '梯子检测间隔 (秒)',
      type: 'number',
      default: 60,
      min: 15,
      max: 600,
      description: '默认每 60 秒检测一次，连续失败 3 次判定为断开。',
    },
  ],

  hooks: {
    onConfigChange({ config }) {
      if (!config || typeof config !== 'object') return;
      updateStore((st) => {
        if (typeof config.autoStartOnBoot === 'boolean') {
          st.autoStartOnBoot = config.autoStartOnBoot;
        }
        if (Number.isFinite(Number(config.bootDelayMs))) {
          st.bootDelayMs = Math.max(0, Math.min(15000, Math.round(Number(config.bootDelayMs))));
        }
        const wdPatch = {};
        if (typeof config.watchdogEnabled === 'boolean') wdPatch.enabled = config.watchdogEnabled;
        if (Number.isFinite(Number(config.watchdogIntervalSec))) wdPatch.intervalSec = Number(config.watchdogIntervalSec);
        if (Object.keys(wdPatch).length > 0) {
          st.watchdog = sanitizeWatchdogConfig({ ...st.watchdog, ...wdPatch });
        }
        const pmPatch = {};
        if (typeof config.proxyMonitorEnabled === 'boolean') pmPatch.enabled = config.proxyMonitorEnabled;
        if (Number.isFinite(Number(config.proxyMonitorIntervalSec))) pmPatch.intervalSec = Number(config.proxyMonitorIntervalSec);
        if (Object.keys(pmPatch).length > 0) {
          st.proxyMonitor = sanitizeProxyMonitorConfig({ ...st.proxyMonitor, ...pmPatch });
        }
        return st;
      });
      watchdog.refreshSchedule();
      proxyMonitor.refreshSchedule();
    },
  },

  commands: {
    '/自启状态': async ({ isOwner, config }) => {
      if (config?.allowChatCommand === false || !isOwner) {
        return { handled: false };
      }
      const st = loadStore();
      const [pr, wcBridge] = await Promise.all([
        probeEnvironment(st),
        probeWechatBridgeStatus(),
      ]);
      const wd = watchdog.getStatus();
      const pm = proxyMonitor.getStatus();
      const lines = [
        `🚀 全家桶自启状态（随控制台自启: ${st.autoStartOnBoot ? '开' : '关'}）`,
        `- SnowLuma: ${pr.builtins.snowluma.webuiListening ? `在线 (${st.builtins.snowluma.webuiPort || 5099})` : '离线'}`,
        `- QQ: ${pr.builtins.qq.state}`,
        `- 微信: ${pr.builtins.wechat.state} | Whale桥接: ${wcBridge.consoleReachable ? (wcBridge.online ? '在线' : '离线') : '不可达'}`,
        `- 看门狗: ${wd.enabled ? (wd.circuitOpen ? '已熔断' : `守护中(${wd.config.intervalSec}s)`) : '已关闭'} | 互通知: ${wd.config.crossNotifyEnabled ? '开' : '关'}`,
        `- 梯子监控: ${pm.enabled ? (pm.isDown ? '已断开' : `监控中(${pm.config.intervalSec}s)`) : '已关闭'} | ${pm.lastSummary}`,
        `- 摘要: ${wd.lastSummary}`,
        `- 自定义项: ${(st.customItems || []).filter((x) => x.enabled).length} 个已启用`,
      ];
      return { handled: true, reply: lines.join('\n') };
    },
    '/一键启动': async ({ isOwner, config, log }) => {
      if (config?.allowChatCommand === false || !isOwner) {
        return { handled: false };
      }
      const res = await runLaunchItems({ targetId: 'all', trigger: 'chat', log });
      return { handled: true, reply: `⚡ ${res.message}` };
    },
    '/巡检自愈': async ({ isOwner, config }) => {
      if (config?.allowChatCommand === false || !isOwner) {
        return { handled: false };
      }
      const res = await watchdog.tick({ manual: true, immediate: true });
      return { handled: true, reply: `🛡️ ${res.status?.lastSummary || (res.healthy ? '全链路正常' : '巡检完成')}` };
    },
    '/梯子状态': async ({ isOwner, config }) => {
      if (config?.allowChatCommand === false || !isOwner) {
        return { handled: false };
      }
      const pm = proxyMonitor.getStatus();
      const lastCk = pm.lastCheckAt ? new Date(pm.lastCheckAt).toTimeString().slice(0, 8) : '尚未检测';
      return {
        handled: true,
        reply: [
          `🌐 梯子监控: ${pm.enabled ? (pm.isDown ? '已断开' : '监控中') : '已关闭'}（每 ${pm.config.intervalSec}s，连续 ${pm.config.failThreshold} 次报警）`,
          `- 最近检测: ${lastCk} | 连续失败: ${pm.consecutiveFailures} | 已报警: ${pm.alertSent ? '是' : '否'}`,
          `- 摘要: ${pm.lastSummary}`,
        ].join('\n'),
      };
    },
    '/测梯子': async ({ isOwner, config }) => {
      if (config?.allowChatCommand === false || !isOwner) {
        return { handled: false };
      }
      const res = await proxyMonitor.checkNow({ manual: true });
      return { handled: true, reply: `🌐 ${res.status?.lastSummary || '检测完成'}` };
    },
  },

  async setupGuide() {
    const st = loadStore();
    const [pr, wcBridge] = await Promise.all([
      probeEnvironment(st),
      probeWechatBridgeStatus(),
    ]);
    const customEnabled = (st.customItems || []).filter((x) => x.enabled).length;
    return {
      title: '伴随自启 · 全家桶极速启动台',
      summary: `当前随控制台自启：${st.autoStartOnBoot ? '已开启' : '已关闭'}（延迟 ${st.bootDelayMs}ms），已启用自定义项 ${customEnabled} 个。可在下方可视化面板中一键启动、编辑路径或自由增删自定义程序/脚本/网页。`,
      panelAction: 'renderPanel',
      panelTitle: '全家桶自启与自定义启动管理台',
      panelHeight: 760,
      checks: [
        {
          id: 'snowluma',
          label: 'SnowLuma 机器人核心',
          status: pr.builtins.snowluma.webuiListening ? 'ok' : (pr.builtins.snowluma.exists ? 'warn' : 'missing'),
          detail: pr.builtins.snowluma.webuiListening
            ? `WebUI (${st.builtins.snowluma.webuiPort}) 在线`
            : (st.builtins.snowluma.dirPath || '未配置目录'),
        },
        {
          id: 'qq',
          label: 'QQ 客户端 (QQNT)',
          status: pr.builtins.qq.running ? 'ok' : (pr.builtins.qq.exists ? 'warn' : 'missing'),
          detail: `当前状态：${pr.builtins.qq.state}`,
        },
        {
          id: 'wechat',
          label: '新版微信 (Weixin 4.x) / Whale 桥接',
          status: (pr.builtins.wechat.running && (!wcBridge.consoleReachable || wcBridge.online)) ? 'ok' : (pr.builtins.wechat.exists ? 'warn' : 'missing'),
          detail: `客户端：${pr.builtins.wechat.state} · Whale桥接：${wcBridge.consoleReachable ? (wcBridge.online ? '在线' : '离线') : '不可达'}`,
        },
        {
          id: 'watchdog',
          label: '掉线自愈看门狗',
          status: (() => {
            const wd = watchdog.getStatus();
            if (!wd.enabled) return 'warn';
            return wd.circuitOpen ? 'missing' : 'ok';
          })(),
          detail: (() => {
            const wd = watchdog.getStatus();
            return wd.enabled ? `${wd.config.intervalSec}s 巡检 · ${wd.lastSummary}` : '已关闭';
          })(),
        },
        {
          id: 'proxyMonitor',
          label: '梯子（代理）断连监控',
          status: (() => {
            const pm = proxyMonitor.getStatus();
            if (!pm.enabled) return 'warn';
            return pm.isDown ? 'missing' : 'ok';
          })(),
          detail: (() => {
            const pm = proxyMonitor.getStatus();
            return pm.enabled ? `${pm.config.intervalSec}s 检测 · ${pm.lastSummary}` : '已关闭';
          })(),
        },
      ],
    };
  },

  actions: {
    renderPanel: {
      label: '渲染交互式管理面板',
      hidden: true,
      run: async () => ({
        ok: true,
        html: renderLauncherPanelHtml(),
      }),
    },

    getState: {
      label: '读取启动器配置与实时探针',
      hidden: true,
      timeoutMs: 15_000,
      run: async () => {
        const store = loadStore();
        const probe = await probeEnvironment(store);
        return { ok: true, store, probe, watchdog: watchdog.getStatus(), proxyMonitor: proxyMonitor.getStatus() };
      },
    },

    updateProxyMonitorConfig: {
      label: '更新梯子（代理）断连监控配置',
      hidden: true,
      run: async ({ payload }) => {
        const store = updateStore((st) => {
          st.proxyMonitor = sanitizeProxyMonitorConfig({ ...st.proxyMonitor, ...(payload || {}) });
          return st;
        });
        proxyMonitor.refreshSchedule();
        return { ok: true, store, proxyMonitor: proxyMonitor.getStatus() };
      },
    },

    checkProxyNow: {
      label: '🌐 立即检测梯子（Google）连通性',
      description: '跟随当前系统代理/TUN 检测一次 Google generate_204',
      timeoutMs: 35_000,
      run: async () => {
        const res = await proxyMonitor.checkNow({ manual: true });
        const store = loadStore();
        return { ...res, store, proxyMonitor: res.status };
      },
    },

    testProxyAlert: {
      label: '🔔 测试梯子断开报警（直连 OneBot）',
      description: '绕过系统代理直接调用本地 OneBot HTTP 接口用小号向大号发测试消息',
      timeoutMs: 15_000,
      run: async () => {
        const res = await proxyMonitor.sendTestAlert();
        const store = loadStore();
        return { ...res, store, proxyMonitor: res.status };
      },
    },

    resetProxyState: {
      label: '重置梯子监控状态与计数',
      hidden: true,
      run: async () => {
        const status = proxyMonitor.resetState();
        const store = loadStore();
        return { ok: true, store, proxyMonitor: status };
      },
    },

    updateWatchdogConfig: {
      label: '更新掉线自愈看门狗配置',
      hidden: true,
      run: async ({ payload }) => {
        const store = updateStore((st) => {
          st.watchdog = sanitizeWatchdogConfig({ ...st.watchdog, ...(payload || {}) });
          return st;
        });
        watchdog.refreshSchedule();
        return { ok: true, store, watchdog: watchdog.getStatus() };
      },
    },

    runWatchdogNow: {
      label: '🛡️ 立即执行掉线巡检与自愈',
      description: '立刻检测 SnowLuma 与 QQ 状态；如发现异常则按规则清理残留并尝试自动重启',
      timeoutMs: 60_000,
      run: async ({ payload }) => {
        const immediate = payload?.immediate !== false;
        const res = await watchdog.tick({ manual: true, immediate });
        const store = loadStore();
        const probe = await probeEnvironment(store);
        return { ...res, store, probe, watchdog: res.status };
      },
    },

    resetWatchdogCircuit: {
      label: '重置看门狗熔断与失败计数',
      hidden: true,
      run: async () => {
        const status = watchdog.resetCircuit('all');
        const store = loadStore();
        return { ok: true, store, watchdog: status };
      },
    },

    runAll: {
      label: '⚡ 一键并行启动全部已启用项',
      description: '并行拉起 SnowLuma、QQ、新版微信及所有已启用的自定义项',
      timeoutMs: 60_000,
      run: async ({ log }) => runLaunchItems({ targetId: 'all', trigger: 'manual', log }),
    },

    runOne: {
      label: '单独启动指定项',
      hidden: true,
      timeoutMs: 45_000,
      run: async ({ payload, log }) => {
        const id = String(payload?.id || '').trim();
        if (!id) throw new Error('缺少启动项 id');
        return runLaunchItems({ targetId: id, trigger: 'manual', log });
      },
    },

    updateBootConfig: {
      label: '更新伴随自启开关与延迟',
      hidden: true,
      run: async ({ payload }) => {
        const store = updateStore((st) => {
          if (typeof payload?.autoStartOnBoot === 'boolean') {
            st.autoStartOnBoot = payload.autoStartOnBoot;
          }
          if (Number.isFinite(Number(payload?.bootDelayMs))) {
            st.bootDelayMs = Math.max(0, Math.min(15000, Math.round(Number(payload.bootDelayMs))));
          }
          return st;
        });
        return { ok: true, store };
      },
    },

    updateBuiltin: {
      label: '更新内置启动项配置',
      hidden: true,
      run: async ({ payload }) => {
        const id = String(payload?.id || '').trim();
        const patch = payload?.patch && typeof payload.patch === 'object' ? payload.patch : {};
        if (!['snowluma', 'qq', 'wechat'].includes(id)) {
          throw new Error(`未知内置项: ${id}`);
        }
        const store = updateStore((st) => {
          st.builtins[id] = { ...st.builtins[id], ...patch };
          return st;
        });
        return { ok: true, store };
      },
    },

    saveCustomItem: {
      label: '新增或修改自定义启动项',
      hidden: true,
      run: async ({ payload }) => {
        const id = String(payload?.id || '').trim();
        const store = updateStore((st) => {
          const list = Array.isArray(st.customItems) ? [...st.customItems] : [];
          const idx = id ? list.findIndex((x) => x.id === id) : -1;
          if (idx >= 0 && payload?.patch && !payload?.item) {
            list[idx] = sanitizeCustomItem({ ...list[idx], ...payload.patch }, list[idx].id);
          } else if (idx >= 0) {
            list[idx] = sanitizeCustomItem({ ...list[idx], ...(payload?.item || {}), id }, id);
          } else {
            list.push(sanitizeCustomItem(payload?.item || {}, id));
          }
          st.customItems = list.slice(0, 50);
          return st;
        });
        return { ok: true, store };
      },
    },

    deleteCustomItem: {
      label: '删除自定义启动项',
      hidden: true,
      run: async ({ payload }) => {
        const id = String(payload?.id || '').trim();
        const store = updateStore((st) => {
          st.customItems = (st.customItems || []).filter((x) => x.id !== id);
          return st;
        });
        return { ok: true, store };
      },
    },

    moveCustomItem: {
      label: '调整自定义启动项排序',
      hidden: true,
      run: async ({ payload }) => {
        const id = String(payload?.id || '').trim();
        const dir = Number(payload?.dir) < 0 ? -1 : 1;
        const store = updateStore((st) => {
          const list = [...(st.customItems || [])];
          const idx = list.findIndex((x) => x.id === id);
          const nextIdx = idx + dir;
          if (idx >= 0 && nextIdx >= 0 && nextIdx < list.length) {
            const [item] = list.splice(idx, 1);
            list.splice(nextIdx, 0, item);
          }
          st.customItems = list;
          return st;
        });
        return { ok: true, store };
      },
    },

    clearLogs: {
      label: '清空运行日志',
      hidden: true,
      run: async () => {
        const store = updateStore((st) => {
          st.logs = [];
          return st;
        });
        return { ok: true, store };
      },
    },
  },
};
