import {
  loadStore,
  sanitizeCustomItem,
  shouldTriggerBootAutoStart,
  updateStore,
} from './store.mjs';
import { probeEnvironment, runLaunchItems } from './launcher.mjs';
import { renderLauncherPanelHtml } from './panel.mjs';

// ── 默认关闭自启和 QQ 自动登录。启用后可启动本机程序、运行脚本、读写配置并访问网络，请只添加可信目标。可随 AGY 哈基米控制台启动并行拉起 ──
// 仅在真实控制台插件沙箱 (QQ_CAT_PLUGIN_SANDBOX=1) 内触发，避免静态审计或单测误启动本机程序
if (process.env.QQ_CAT_PLUGIN_SANDBOX === '1') {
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
}

export default {
  id: 'hakimi-autostart-launcher',
  name: '伴随自启 · 全家桶极速启动器',
  version: '1.0.1',
  description: '默认关闭自启和 QQ 自动登录。启用后可启动本机程序、运行脚本、读写配置并访问网络，请只添加可信目标。可随 AGY 哈基米控制台启动并行拉起 SnowLuma、QQ（支持自动登录）、新版微信（Weixin 4.x）及任意自定义程序/脚本/网页，内置可视化管理面板与毫秒级状态探针。',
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
      description: '允许主人在聊天中发送 /自启状态 或 /一键启动 快捷操控。',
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
        return st;
      });
    },
  },

  commands: {
    '/自启状态': async ({ isOwner, config }) => {
      if (config?.allowChatCommand === false || !isOwner) {
        return { handled: false };
      }
      const st = loadStore();
      const pr = await probeEnvironment(st);
      const lines = [
        `🚀 全家桶自启状态（随控制台自启: ${st.autoStartOnBoot ? '开' : '关'}）`,
        `- SnowLuma: ${pr.builtins.snowluma.webuiListening ? '在线 (5099)' : '离线'}`,
        `- QQ: ${pr.builtins.qq.state}`,
        `- 微信: ${pr.builtins.wechat.state}`,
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
  },

  async setupGuide() {
    const st = loadStore();
    const pr = await probeEnvironment(st);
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
          label: '新版微信 (Weixin 4.x)',
          status: pr.builtins.wechat.running ? 'ok' : (pr.builtins.wechat.exists ? 'warn' : 'missing'),
          detail: `当前状态：${pr.builtins.wechat.state}`,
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
        return { ok: true, store, probe };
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
