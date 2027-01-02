import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.basename(path.dirname(here)) === '.hakimi-cache' ? path.resolve(here, '../..') : here;
const cacheDir = path.join(root, '.hakimi-cache');
const stateFile = path.join(cacheDir, 'vision-state.json');

// Derive real ~/.gemini paths from extension's own location because Hakimi plugin sandbox overrides os.homedir().
const hakimiDataDir = path.resolve(root, '..', '..');
const geminiDir = path.resolve(hakimiDataDir, '..');
const mcpPluginDir = path.basename(geminiDir).toLowerCase() === '.gemini'
  ? path.join(geminiDir, 'config', 'plugins', 'screen-vision')
  : path.join(os.homedir(), '.gemini', 'config', 'plugins', 'screen-vision');
const mcpPython = path.join(mcpPluginDir, '.venv', 'Scripts', 'python.exe');
const mcpServerPy = path.join(mcpPluginDir, 'server.py');
const mcpStatePointer = path.join(mcpPluginDir, 'state-path.txt');
const mcpBundleDir = path.join(root, 'mcp-bundle');
const hakimiConfigPath = fs.existsSync(path.join(hakimiDataDir, 'config.json'))
  ? path.join(hakimiDataDir, 'config.json')
  : path.join(os.homedir(), '.gemini', 'agy-hakimipara', 'config.json');

function copyDirRecursive(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

async function installOrRepairMcp() {
  if (!fs.existsSync(mcpBundleDir)) {
    throw new Error('缺少内置 mcp-bundle 模板目录，请重新安装本扩展。');
  }
  copyDirRecursive(mcpBundleDir, mcpPluginDir);
  // Align state file path between extension and MCP server, and initialize state file for fail-closed lock.
  fs.writeFileSync(mcpStatePointer, stateFile + '\n', 'utf8');
  if (!fs.existsSync(stateFile)) {
    saveState();
  }

  if (!fs.existsSync(mcpPython)) {
    await execFileAsync('python', ['-m', 'venv', path.join(mcpPluginDir, '.venv')], {
      timeout: 60_000,
      windowsHide: true,
    });
  }

  let depsOk = false;
  try {
    await execFileAsync(mcpPython, ['-c', 'import mcp, mss, PIL'], {
      timeout: 15_000,
      windowsHide: true,
    });
    depsOk = true;
  } catch {}

  if (!depsOk) {
    await execFileAsync(mcpPython, ['-m', 'pip', 'install', '--quiet', 'mcp', 'mss', 'pillow'], {
      timeout: 180_000,
      windowsHide: true,
    });
  }

  if (fs.existsSync(hakimiConfigPath)) {
    const raw = fs.readFileSync(hakimiConfigPath, 'utf8').replace(/^\uFEFF/, '');
    const cfg = JSON.parse(raw);
    cfg.security = cfg.security && typeof cfg.security === 'object' ? cfg.security : {};
    const list = Array.isArray(cfg.security.allowedExternalMcpServers)
      ? cfg.security.allowedExternalMcpServers
      : [];
    if (!list.includes('screen-vision_capture')) {
      list.push('screen-vision_capture');
      cfg.security.allowedExternalMcpServers = list;
      const tmp = hakimiConfigPath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, hakimiConfigPath);
    }
  }
}

const DEFAULT_STATE = {
  enabled: false,
  autoPeekOverride: null, // null = follow config.autoPeek, true/false = explicit override
  lastAutoPeekAt: 0,
  targetMode: 'monitor', // 'monitor' | 'window'
  monitor: 1,
  windowTitle: '',
  maxWidth: 1280,
  allowedGroups: [],
  revokedGroups: [],
  updatedAt: 0,
};

let state = { ...DEFAULT_STATE };
let cachedMonitors = [];
let cachedWindows = [];

function normalizeGroupList(raw) {
  const arr = Array.isArray(raw)
    ? raw
    : String(raw || '').split(/[\s,，;；]+/);
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const id = String(item ?? '').trim();
    if (/^\d{5,15}$/.test(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function loadState() {
  try {
    if (!fs.existsSync(stateFile)) return;
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    let autoPeekOverride = null;
    if (typeof raw?.autoPeekOverride === 'boolean') {
      autoPeekOverride = raw.autoPeekOverride;
    } else if (raw?.autoPeek === true) {
      autoPeekOverride = true;
    }
    state = {
      ...DEFAULT_STATE,
      enabled: raw?.enabled === true,
      autoPeekOverride,
      lastAutoPeekAt: Number(raw?.lastAutoPeekAt) || 0,
      targetMode: raw?.targetMode === 'window' ? 'window' : 'monitor',
      monitor: Number.isFinite(Number(raw?.monitor)) ? Math.max(0, Math.round(Number(raw.monitor))) : 1,
      windowTitle: String(raw?.windowTitle || '').trim().slice(0, 120),
      maxWidth: Number.isFinite(Number(raw?.maxWidth))
        ? Math.min(1920, Math.max(640, Math.round(Number(raw.maxWidth))))
        : 1280,
      allowedGroups: normalizeGroupList(raw?.allowedGroups),
      revokedGroups: normalizeGroupList(raw?.revokedGroups),
      updatedAt: Number(raw?.updatedAt) || 0,
    };
  } catch {}
}

function saveState() {
  fs.mkdirSync(cacheDir, { recursive: true });
  state.updatedAt = Date.now();
  const tmp = stateFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, stateFile);
}

function mutateState(mutator) {
  const snapshot = structuredClone(state);
  try {
    mutator();
    saveState();
  } catch (err) {
    state = snapshot;
    throw err;
  }
}

try {
  loadState();
} catch {}

function normalizeConfig(raw = {}) {
  const cd = Number(raw?.autoPeekCooldownMin);
  return {
    allowGroups: raw?.allowGroups === true,
    allowedGroupIds: normalizeGroupList(raw?.allowedGroupIds),
    autoPeek: raw?.autoPeek === true,
    autoPeekCooldownMin: Number.isFinite(cd) ? Math.min(120, Math.max(1, Math.round(cd))) : 5,
    injectMode: ['always', 'smart'].includes(String(raw?.injectMode || '')) ? String(raw.injectMode) : 'smart',
    maxWidth: Number.isFinite(Number(raw?.maxWidth))
      ? Math.min(1920, Math.max(640, Math.round(Number(raw.maxWidth))))
      : 1280,
  };
}

function resolveAutoPeek(cfg = null) {
  if (typeof state.autoPeekOverride === 'boolean') return state.autoPeekOverride;
  return Boolean(cfg?.autoPeek);
}

function getEffectiveAllowedGroups(cfg = {}) {
  const revoked = new Set(normalizeGroupList(state.revokedGroups));
  return normalizeGroupList([...(state.allowedGroups || []), ...(cfg?.allowedGroupIds || [])])
    .filter((gid) => !revoked.has(gid));
}

function checkMcpReady() {
  const serverExists = fs.existsSync(mcpServerPy);
  const pyExists = fs.existsSync(mcpPython);
  let whitelisted = false;
  let knownGroups = [];
  try {
    if (fs.existsSync(hakimiConfigPath)) {
      const cfg = JSON.parse(fs.readFileSync(hakimiConfigPath, 'utf8').replace(/^\uFEFF/, ''));
      const list = cfg?.security?.allowedExternalMcpServers;
      whitelisted = Array.isArray(list) && list.includes('screen-vision_capture');
      knownGroups = normalizeGroupList(cfg?.allow?.groups);
    }
  } catch {}
  return { serverExists, pyExists, whitelisted, knownGroups };
}

async function runVisionCli(action, payload = {}) {
  const pyExe = fs.existsSync(mcpPython) ? mcpPython : 'python';
  const args = [mcpServerPy, '--cli-json', action, JSON.stringify(payload)];
  const { stdout } = await execFileAsync(pyExe, args, {
    timeout: 12_000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
  return JSON.parse(String(stdout || '{}').trim() || '{}');
}

function getTargetLabel() {
  if (state.targetMode === 'window' && state.windowTitle) {
    return `指定窗口「${state.windowTitle}」`;
  }
  if (state.monitor === 0) return '全部显示器拼接';
  if (state.monitor === 1) return '主显示器 (#1)';
  return `副显示器 (#${state.monitor})`;
}

function getSnapshot(config = null) {
  const env = checkMcpReady();
  const cfg = config ? normalizeConfig(config) : null;
  const effectiveGroups = cfg ? getEffectiveAllowedGroups(cfg) : normalizeGroupList(state.allowedGroups);
  const allCandidateGroups = normalizeGroupList([...env.knownGroups, ...effectiveGroups]);
  return {
    enabled: state.enabled,
    autoPeek: resolveAutoPeek(cfg),
    autoPeekCooldownMin: cfg ? cfg.autoPeekCooldownMin : 5,
    targetMode: state.targetMode,
    monitor: state.monitor,
    windowTitle: state.windowTitle,
    maxWidth: state.maxWidth,
    targetLabel: getTargetLabel(),
    monitors: cachedMonitors,
    windows: cachedWindows,
    allowedGroups: effectiveGroups,
    knownGroups: allCandidateGroups,
    allowGroupsSwitch: cfg ? cfg.allowGroups : null,
    env,
    updatedAt: state.updatedAt,
  };
}

function isScreenTopic(text) {
  const s = String(text || '');
  return /看(?:一下|看|下)?(?:我(?:的)?)?(?:屏幕|电脑|桌面|画面|界面|窗口|报错|代码|游戏|视频)|截(?:个)?屏|帮我看|屏幕上|电脑上|在干嘛|看得到吗/i.test(s);
}

function hidden(label, run, extra = {}) {
  return { label, hidden: true, run, ...extra };
}

export default {
  id: 'screen-vision',
  name: '我会一直盯着你',
  version: '1.0.0',
  description: '让猫猫在主人授权后查看电脑屏幕或指定应用窗口，支持可视化预览与物理级隐私开关。',

  settings: [
    {
      key: 'autoPeek',
      label: '开启主动陪看模式（不叫也会偶尔瞄一眼）',
      type: 'boolean',
      default: false,
      description: '仅主人 QQ 私聊生效：猫猫主动唤醒或日常私聊时，即使你没提“看屏”，也会按冷却间隔偶尔顺手瞄一眼你屏幕并自然搭话/吐槽。',
    },
    {
      key: 'autoPeekCooldownMin',
      label: '主动陪看最小间隔（分钟）',
      type: 'number',
      default: 5,
      min: 1,
      max: 120,
      description: '防止连续聊天时每句话都截屏，两次自动瞄屏之间至少间隔这么多分钟（你主动叫它看屏不受限制）。',
    },
    {
      key: 'injectMode',
      label: '提示词注入模式',
      type: 'select',
      default: 'smart',
      options: [
        { value: 'smart', label: '智能（提到看屏/报错/界面时主动提醒猫猫可截屏）' },
        { value: 'always', label: '始终告知猫猫具备看屏能力（仅主人私聊）' },
      ],
    },
    {
      key: 'allowGroups',
      label: '启用群聊看屏白名单',
      type: 'boolean',
      default: false,
      description: '开启后，仅对上方可视化面板或下方白名单中勾选的指定群聊注入看屏提示词（白名单为空时不向任何群注入）。注意：白名单仅控制提示词注入，无法阻止非白名单会话下的 MCP 工具调用；不需要看屏时请关闭总开关。',
    },
    {
      key: 'allowedGroupIds',
      label: '群聊看屏白名单（群号，逗号分隔，可选）',
      type: 'text',
      default: '',
      description: '支持填多个群号（如 773188042, 564095027），也可直接在上方「屏幕视觉控制台」里点选群号。',
    },
    {
      key: 'maxWidth',
      label: '默认截图最大宽度（px）',
      type: 'number',
      default: 1280,
      min: 640,
      max: 1920,
    },
  ],

  commands: {
    '/看屏': async (ctx) => {
      if (ctx.isOwner !== true) return { handled: true };
      const arg = String(ctx.args || '').trim();
      if (/^(?:开启|打开|on|enable|1)$/i.test(arg)) {
        try {
          mutateState(() => {
            state.enabled = true;
          });
        } catch (err) {
          return { handled: true, reply: `❌ 开启失败（状态保存出错）：${err?.message || err}` };
        }
        return {
          handled: true,
          reply: `👀 屏幕视觉已开启（当前目标：${getTargetLabel()}）。现在你可以直接让我看你的屏幕或窗口啦！`,
        };
      }
      if (/^(?:关闭|暂停|停止|off|disable|0)$/i.test(arg)) {
        try {
          mutateState(() => {
            state.enabled = false;
          });
        } catch (err) {
          return { handled: true, reply: `❌ 关闭失败（状态未能写入磁盘，未确认物理锁定）：${err?.message || err}` };
        }
        return {
          handled: true,
          reply: '🙈 屏幕视觉已关闭，截屏服务已物理锁定，需要时发 /看屏 开启 即可恢复。',
        };
      }
      if (/^主屏$/i.test(arg)) {
        try {
          mutateState(() => {
            state.targetMode = 'monitor';
            state.monitor = 1;
            state.windowTitle = '';
          });
        } catch (err) {
          return { handled: true, reply: `❌ 切换目标失败：${err?.message || err}` };
        }
        return { handled: true, reply: '🖥️ 已切换看屏目标为：主显示器 (#1)。' };
      }
      const monMatch = /^(?:屏幕|显示器)\s*(\d+)$/i.exec(arg);
      if (monMatch) {
        const mon = Math.max(0, Number(monMatch[1]));
        try {
          mutateState(() => {
            state.targetMode = 'monitor';
            state.monitor = mon;
            state.windowTitle = '';
          });
        } catch (err) {
          return { handled: true, reply: `❌ 切换目标失败：${err?.message || err}` };
        }
        return { handled: true, reply: `🖥️ 已切换看屏目标为：${getTargetLabel()}。` };
      }
      const winMatch = /^窗口\s+(.+)$/i.exec(arg);
      if (winMatch) {
        const title = winMatch[1].trim().slice(0, 120);
        try {
          mutateState(() => {
            state.targetMode = 'window';
            state.windowTitle = title;
          });
        } catch (err) {
          return { handled: true, reply: `❌ 切换窗口目标失败：${err?.message || err}` };
        }
        return { handled: true, reply: `🪟 已锁定看屏目标为：${getTargetLabel()}。` };
      }
      const addGroupMatch = /^(?:加群|白名单加)\s*(\d{5,15})$/i.exec(arg);
      if (addGroupMatch) {
        const gid = addGroupMatch[1];
        try {
          mutateState(() => {
            state.allowedGroups = normalizeGroupList([...state.allowedGroups, gid]);
            state.revokedGroups = state.revokedGroups.filter((g) => g !== gid);
          });
        } catch (err) {
          return { handled: true, reply: `❌ 保存群白名单失败：${err?.message || err}` };
        }
        const eff = getEffectiveAllowedGroups(normalizeConfig(ctx.config));
        return { handled: true, reply: `✅ 已将群 ${gid} 加入看屏白名单（当前白名单：${eff.join(', ')}）。` };
      }
      const delGroupMatch = /^(?:删群|移除群|白名单删)\s*(\d{5,15})$/i.exec(arg);
      if (delGroupMatch) {
        const gid = delGroupMatch[1];
        try {
          mutateState(() => {
            state.allowedGroups = state.allowedGroups.filter((g) => g !== gid);
            state.revokedGroups = normalizeGroupList([...state.revokedGroups, gid]);
          });
        } catch (err) {
          return { handled: true, reply: `❌ 保存群白名单失败：${err?.message || err}` };
        }
        const eff = getEffectiveAllowedGroups(normalizeConfig(ctx.config));
        return { handled: true, reply: `🗑️ 已将群 ${gid} 移出看屏白名单（当前：${eff.join(', ') || '空'}）。` };
      }
      if (/^(?:陪看|开启陪看|自动看屏|autopeek)$/i.test(arg)) {
        try {
          mutateState(() => {
            state.enabled = true;
            state.autoPeekOverride = true;
          });
        } catch (err) {
          return { handled: true, reply: `❌ 开启主动陪看失败：${err?.message || err}` };
        }
        return {
          handled: true,
          reply: `👀 已开启「主动陪看」模式（目标：${getTargetLabel()}）。猫猫在主动唤醒或私聊时会偶尔瞄一眼你屏幕并自然搭话，随时可发 /看屏 停止陪看 关闭。`,
        };
      }
      if (/^(?:停止陪看|关闭陪看|退出陪看)$/i.test(arg)) {
        try {
          mutateState(() => {
            state.autoPeekOverride = false;
          });
        } catch (err) {
          return { handled: true, reply: `❌ 关闭主动陪看失败：${err?.message || err}` };
        }
        return { handled: true, reply: '已退出主动陪看模式，恢复为“你叫我才看屏幕”。' };
      }
      const env = checkMcpReady();
      const cfg = normalizeConfig(ctx.config);
      const effGroups = getEffectiveAllowedGroups(cfg);
      const autoPeekOn = resolveAutoPeek(cfg);
      return {
        handled: true,
        reply: [
          `👀 屏幕视觉状态：${state.enabled ? '已开启' : '已关闭'}`,
          `✨ 主动陪看：${autoPeekOn ? `已开启（冷却 ${cfg.autoPeekCooldownMin} 分钟）` : '已关闭（仅按需触发）'}`,
          `🎯 当前目标：${getTargetLabel()}`,
          `👥 群聊白名单：${cfg.allowGroups ? (effGroups.length ? effGroups.join(', ') : '已开开关但白名单为空') : '未启用（仅主人私聊）'}`,
          `🔌 MCP 放行：${env.whitelisted ? '已就绪' : '未放行'}`,
          '可用指令：/看屏 开启 | 关闭 | 陪看 | 停止陪看 | 主屏 | 窗口 <关键词> | 加群 <群号> | 删群 <群号>',
        ].join('\n'),
      };
    },
  },

  hooks: {
    onBeforeWake({ sessionKey, reason, unreadCount, recentUserText, isOwnerSession, config }) {
      loadState();
      if (!state.enabled) return;
      const cfg = normalizeConfig(config);
      const groupMatch = /^(?:qq:)?group:(\d+)$/.exec(String(sessionKey || ''));
      const isGroup = Boolean(groupMatch);
      if (isGroup) {
        if (!cfg.allowGroups) return;
        const gid = groupMatch[1];
        const allowedSet = new Set(getEffectiveAllowedGroups(cfg));
        if (!allowedSet.has(gid)) return;
      } else if (isOwnerSession === false) {
        return;
      }

      const targetHint = state.targetMode === 'window' && state.windowTitle
        ? `优先调用 screen-vision_capture 的 capture_window(title_substring="${state.windowTitle}", max_width=${cfg.maxWidth}) 只看主人指定的窗口。`
        : `可调用 screen-vision_capture 的 capture_screen(monitor=${state.monitor}, max_width=${cfg.maxWidth}) 查看主人电脑屏幕（如果主人提到特定软件，可先 list_windows 再 capture_window）。`;

      const asked = isScreenTopic(recentUserText);
      const autoPeekOn = !isGroup && resolveAutoPeek(cfg);
      const isProactiveWake = /proactive|idle|timer|startup/i.test(String(reason || '')) || unreadCount === 0;

      if (asked) {
        return {
          extraPrompt:
            `【主人已授权屏幕视觉】你可以调用本机 MCP 服务 screen-vision_capture 查看主人的电脑画面。` +
            `${targetHint} 看到画面后请用你平时的角色口吻自然回复，不要机械念参数。`,
        };
      }

      if (autoPeekOn) {
        const now = Date.now();
        const cooldownMs = cfg.autoPeekCooldownMin * 60_000;
        if (now - (state.lastAutoPeekAt || 0) < cooldownMs) return;
        state.lastAutoPeekAt = now;
        try {
          saveState();
        } catch {}
        if (isProactiveWake) {
          return {
            extraPrompt:
              `【主动陪看模式已开启】现在是你主动想起主人的时间。你可以顺手调用 screen-vision_capture 悄悄瞄一眼主人电脑上正在忙什么（${targetHint}）。` +
              `如果看到主人在打游戏、写代码、看视频或熬夜，可以像坐在旁边陪着一样自然吐槽或关心一句；如果没什么特别的，也可以不提画面或静静陪着。`,
          };
        }
        return {
          extraPrompt:
            `【主动陪看模式已开启】主人允许你在聊天时偶尔主动看一眼屏幕（${targetHint}）。` +
            `如果结合画面能让对话更有趣或更贴心，可以顺手瞄一眼再自然接话，不必机械播报画面细节。`,
        };
      }

      if (cfg.injectMode === 'always') {
        return {
          extraPrompt:
            `【主人已授权屏幕视觉】你可以调用本机 MCP 服务 screen-vision_capture 查看主人的电脑画面。` +
            `${targetHint} 看到画面后请用你平时的角色口吻自然回复，不要机械念参数。`,
        };
      }
    },
  },

  setupGuide() {
    loadState();
    const snap = getSnapshot();
    return {
      title: '我会一直盯着你 · 让猫猫看到你的电脑屏幕',
      summary:
        '通过本机 screen-vision_capture MCP 服务让猫猫按需查看主屏、副屏或单个应用窗口。默认处于关闭锁定状态，需手动开启；群白名单仅控制提示词注入（不能在工具层拦截调用），关闭总开关即物理拒绝 AI / MCP 截屏。',
      panelAction: 'panel',
      panelTitle: '我会一直盯着你',
      panelHeight: 780,
      checks: [
        {
          id: 'sv-switch',
          label: snap.enabled ? '屏幕视觉已开启' : '屏幕视觉已关闭（物理锁定）',
          status: snap.enabled ? 'ok' : 'warn',
          detail: `当前目标：${snap.targetLabel}（可在主人私聊发送 /看屏 开启 或 /看屏 关闭）`,
          actionId: 'toggleEnabled',
          actionLabel: snap.enabled ? '暂停看屏' : '开启看屏',
        },
        {
          id: 'sv-mcp',
          label: snap.env.whitelisted && snap.env.serverExists && snap.env.pyExists
            ? 'MCP 服务与白名单已就绪'
            : 'MCP 服务待初始化',
          status: snap.env.whitelisted && snap.env.serverExists && snap.env.pyExists ? 'ok' : 'warn',
          detail: snap.env.whitelisted && snap.env.serverExists && snap.env.pyExists
            ? 'screen-vision_capture 已安装并加入哈基米外部 MCP 白名单'
            : '点击右侧按钮可一键部署截屏 MCP 服务、安装 Python 依赖并放行白名单',
          actionId: snap.env.whitelisted && snap.env.serverExists && snap.env.pyExists ? 'refreshTargets' : 'installMcp',
          actionLabel: snap.env.whitelisted && snap.env.serverExists && snap.env.pyExists ? '扫描屏幕与窗口' : '一键安装截屏 MCP',
        },
      ],
    };
  },

  actions: {
    panel: hidden('打开屏幕视觉控制台', () => ({
      ok: true,
      html: fs.readFileSync(path.join(here, 'panel.html'), 'utf8'),
    })),
    status: hidden('读取屏幕视觉状态', ({ config }) => {
      loadState();
      return getSnapshot(config);
    }),
    toggleGroupWhitelist: hidden('切换群聊看屏白名单', ({ payload, config }) => {
      loadState();
      const gid = String(payload?.groupId || '').trim();
      if (!/^\d{5,15}$/.test(gid)) {
        return { ...getSnapshot(config), message: '群号格式无效（需 5-15 位数字）' };
      }
      const eff = getEffectiveAllowedGroups(normalizeConfig(config));
      const exists = eff.includes(gid);
      const nextAllow = payload?.allow !== undefined ? Boolean(payload.allow) : !exists;
      mutateState(() => {
        if (nextAllow) {
          state.allowedGroups = normalizeGroupList([...state.allowedGroups, gid]);
          state.revokedGroups = state.revokedGroups.filter((g) => g !== gid);
        } else {
          state.allowedGroups = state.allowedGroups.filter((g) => g !== gid);
          state.revokedGroups = normalizeGroupList([...state.revokedGroups, gid]);
        }
      });
      return {
        ...getSnapshot(config),
        message: nextAllow ? `✅ 已将群 ${gid} 加入看屏白名单` : `🗑️ 已将群 ${gid} 移出看屏白名单`,
      };
    }),
    installMcp: {
      label: '一键安装 / 修复截屏 MCP 服务',
      description: '自动部署内置截屏 MCP 插件、创建 .venv 安装依赖（mcp/mss/pillow）并放行哈基米白名单。',
      timeoutMs: 180_000,
      run: async ({ config }) => {
        await installOrRepairMcp();
        try {
          const res = await runVisionCli('list_all');
          cachedMonitors = Array.isArray(res?.monitors) ? res.monitors : [];
          cachedWindows = Array.isArray(res?.windows) ? res.windows : [];
        } catch {}
        return {
          ...getSnapshot(config),
          message: '✅ 截屏 MCP 服务与白名单已部署就绪！若为首次安装，重启一次 AGY 客户端即可让猫猫调用。',
        };
      },
    },
    toggleAutoPeek: {
      label: '开启 / 关闭主动陪看',
      description: '开启后，猫猫在主动唤醒或私聊时会按冷却间隔偶尔瞄一眼你的屏幕并自然搭话（仅主人私聊）。',
      run: ({ payload, config }) => {
        loadState();
        const currentOn = resolveAutoPeek(normalizeConfig(config));
        const next = payload?.autoPeek !== undefined ? Boolean(payload.autoPeek) : !currentOn;
        mutateState(() => {
          state.autoPeekOverride = next;
          if (next) state.enabled = true;
        });
        return {
          ...getSnapshot(config),
          message: next ? '✨ 已开启主动陪看模式（猫猫会偶尔瞄一眼你屏幕）' : '已关闭主动陪看模式（恢复为按需看屏）',
        };
      },
    },
    toggleEnabled: {
      label: '开启 / 关闭屏幕视觉',
      description: '切换物理级看屏开关，关闭后截屏 MCP 将直接拒绝调用。',
      run: ({ payload, config }) => {
        loadState();
        const nextEnabled = payload?.enabled !== undefined ? Boolean(payload.enabled) : !state.enabled;
        try {
          mutateState(() => {
            state.enabled = nextEnabled;
          });
        } catch (err) {
          throw new Error(`状态保存失败，未生效：${err?.message || err}`);
        }
        return {
          ...getSnapshot(config),
          message: state.enabled ? '👀 已开启屏幕视觉' : '🙈 已关闭屏幕视觉（截屏已物理锁定）',
        };
      },
    },
    setTarget: hidden('切换看屏目标', ({ payload, config }) => {
      loadState();
      mutateState(() => {
        if (payload?.targetMode === 'window') {
          state.targetMode = 'window';
          state.windowTitle = String(payload?.windowTitle || '').trim().slice(0, 120);
        } else {
          state.targetMode = 'monitor';
          state.monitor = Number.isFinite(Number(payload?.monitor)) ? Math.max(0, Math.round(Number(payload.monitor))) : 1;
          state.windowTitle = '';
        }
      });
      return {
        ...getSnapshot(config),
        message: `🎯 已切换目标为：${getTargetLabel()}`,
      };
    }),
    refreshTargets: {
      label: '扫描显示器与窗口',
      description: '刷新当前连接的显示器与可见桌面窗口列表。',
      timeoutMs: 12_000,
      run: async ({ config }) => {
        const res = await runVisionCli('list_all');
        cachedMonitors = Array.isArray(res?.monitors) ? res.monitors : [];
        cachedWindows = Array.isArray(res?.windows) ? res.windows : [];
        return {
          ...getSnapshot(config),
          message: `已扫描到 ${Math.max(0, cachedMonitors.length - 1)} 台显示器、${cachedWindows.length} 个可见窗口`,
        };
      },
    },
    capturePreview: hidden('截取实时预览图', async ({ config }) => {
      loadState();
      const payload = state.targetMode === 'window' && state.windowTitle
        ? { mode: 'window', title_substring: state.windowTitle, max_width: 960, quality: 75 }
        : { mode: 'monitor', monitor: state.monitor, max_width: 960, quality: 75 };
      const res = await runVisionCli('preview', payload);
      return {
        ...getSnapshot(config),
        preview: res,
        message: res?.ok ? (res.summary || '预览已更新') : (res?.error || '截屏失败'),
      };
    }, { timeoutMs: 12_000 }),
  },
};
