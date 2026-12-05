/**
 * 统一热插拔扩展加载器 (src/extensions-loader.js)
 *
 * 允许用户在 `<DATA_DIR>/extensions/` 放入独立 `.mjs` / `.js` 扩展插件文件，
 * 实现自动热重载、自定义 `/` 命令拦截（0-Token 秒回）以及安全隔离的消息/唤醒/回复生命周期钩子。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HOOK_TIMEOUT_MS = 3000;

const EXAMPLE_EXTENSION_SOURCE = `// 示例热插拔扩展模板：将本文件重命名为 ping.mjs 即可自动热加载生效！
export default {
  id: 'example-ping',
  name: '示例 Ping 扩展',
  version: '1.0.0',
  description: '收到 /ping 时直接 0-Token 秒回 pong（可自由改名扩展实现自定义指令与消息过滤）。',
  commands: {
    '/ping': async ({ sessionKey }) => ({
      handled: true,
      reply: \`pong! (来自热插拔扩展 · \${sessionKey})\`,
    }),
  },
  hooks: {
    // onMessage: async ({ sessionKey, text }) => ({ block: false }),
    // onBeforeWake: async ({ sessionKey, reason }) => ({ skip: false }),
    // onAfterReply: async ({ sessionKey, text }) => {},
  },
};
`;

function withTimeout(promise, ms, label) {
  let timer = null;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timeout (${ms}ms)`)), ms);
      timer.unref?.();
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function normalizeExtensionDef(rawMod, fileName) {
  const def = rawMod && typeof rawMod.default === 'object' ? rawMod.default : rawMod;
  if (!def || typeof def !== 'object') return null;
  const fallbackId = fileName.replace(/\.(?:mjs|js|cjs)$/i, '');
  const id = String(def.id || fallbackId).trim().replace(/[^\w.-]/g, '_');
  if (!id) return null;

  const commands = {};
  if (def.commands && typeof def.commands === 'object') {
    for (const [cmd, fn] of Object.entries(def.commands)) {
      const cleanCmd = String(cmd || '').trim();
      if (cleanCmd && typeof fn === 'function') {
        commands[cleanCmd] = fn;
      }
    }
  }

  const hooks = {};
  const rawHooks = def.hooks && typeof def.hooks === 'object' ? def.hooks : def;
  for (const hookName of ['onMessage', 'onBeforeWake', 'onAfterReply']) {
    if (typeof rawHooks?.[hookName] === 'function') {
      hooks[hookName] = rawHooks[hookName];
    }
  }

  return {
    id,
    name: String(def.name || id).trim().slice(0, 60),
    version: String(def.version || '1.0.0').trim().slice(0, 24),
    description: String(def.description || '').trim().slice(0, 200),
    commands,
    hooks,
  };
}

/**
 * 创建热插拔扩展管理器。
 * @param {object} opts
 */
export function createExtensionManager({ extensionsDir = '', stateDir = '', log = () => {} } = {}) {
  const extDir = path.resolve(extensionsDir || path.join(stateDir || process.cwd(), 'extensions'));
  const stateFile = stateDir ? path.join(path.resolve(stateDir), 'extensions-state.json') : '';
  const disabledIds = new Set();
  const registry = new Map(); // id -> record
  let watcher = null;
  let reloadTimer = null;
  let reloadChain = Promise.resolve();

  function loadDisabledState() {
    disabledIds.clear();
    if (!stateFile) return;
    try {
      if (!fs.existsSync(stateFile)) return;
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8').replace(/^\uFEFF/, ''));
      if (Array.isArray(raw?.disabled)) {
        for (const id of raw.disabled) {
          const clean = String(id || '').trim();
          if (clean) disabledIds.add(clean);
        }
      }
    } catch {}
  }

  function saveDisabledState() {
    if (!stateFile) return;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(
        stateFile,
        `${JSON.stringify({ updatedAt: Date.now(), disabled: [...disabledIds].sort() }, null, 2)}\n`,
        { encoding: 'utf8', mode: 0o600 },
      );
    } catch (err) {
      log(`[extensions] 保存扩展启停状态失败: ${err?.message ?? err}`);
    }
  }

  function ensureDirAndTemplate() {
    fs.mkdirSync(extDir, { recursive: true });
    const tplPath = path.join(extDir, '_example-ping.example.mjs');
    if (!fs.existsSync(tplPath)) {
      try {
        fs.writeFileSync(tplPath, EXAMPLE_EXTENSION_SOURCE, 'utf8');
      } catch {}
    }
  }

  async function doReload() {
    ensureDirAndTemplate();
    loadDisabledState();
    const prevStats = new Map();
    for (const [id, rec] of registry.entries()) {
      prevStats.set(id, {
        errorCount: rec.errorCount || 0,
        lastError: rec.lastError || '',
        hitCount: rec.hitCount || 0,
      });
    }

    const nextMap = new Map();
    let entries = [];
    try {
      entries = fs.readdirSync(extDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch (err) {
      log(`[extensions] 读取扩展目录失败: ${err?.message ?? err}`);
      return list();
    }

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const fn = entry.name;
      if (fn.startsWith('_') || fn.startsWith('.') || /\.example\./i.test(fn)) continue;
      if (!/\.(?:mjs|js)$/i.test(fn)) continue;

      const fullPath = path.join(extDir, fn);
      let mtimeMs = Date.now();
      try {
        mtimeMs = Math.round(fs.statSync(fullPath).mtimeMs) || Date.now();
      } catch {}

      try {
        const href = `${pathToFileURL(fullPath).href}?t=${mtimeMs}`;
        const mod = await import(href);
        const norm = normalizeExtensionDef(mod, fn);
        if (!norm) {
          throw new Error('扩展未导出有效默认对象');
        }
        const prev = prevStats.get(norm.id);
        nextMap.set(norm.id, {
          ...norm,
          fileName: fn,
          filePath: fullPath,
          loadedAt: Date.now(),
          enabled: !disabledIds.has(norm.id),
          errorCount: prev?.errorCount || 0,
          lastError: prev?.lastError || '',
          hitCount: prev?.hitCount || 0,
          loadFailed: false,
        });
      } catch (err) {
        const failId = fn.replace(/\.(?:mjs|js)$/i, '');
        const msg = String(err?.message || err).slice(0, 200);
        log(`[extensions] 加载扩展 ${fn} 失败: ${msg}`);
        nextMap.set(failId, {
          id: failId,
          name: failId,
          version: '-',
          description: '加载失败',
          fileName: fn,
          filePath: fullPath,
          commands: {},
          hooks: {},
          loadedAt: Date.now(),
          enabled: false,
          errorCount: (prevStats.get(failId)?.errorCount || 0) + 1,
          lastError: msg,
          hitCount: prevStats.get(failId)?.hitCount || 0,
          loadFailed: true,
        });
      }
    }

    registry.clear();
    for (const [k, v] of nextMap.entries()) {
      registry.set(k, v);
    }
    return list();
  }

  async function reload() {
    reloadChain = reloadChain.then(() => doReload(), () => doReload());
    return reloadChain;
  }

  async function init() {
    return reload();
  }

  function startWatch() {
    if (watcher) return;
    ensureDirAndTemplate();
    try {
      watcher = fs.watch(extDir, (_eventType, fileName) => {
        const fn = String(fileName || '');
        if (fn && (fn.startsWith('_') || fn.startsWith('.') || /\.example\./i.test(fn))) return;
        if (reloadTimer) clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => {
          reloadTimer = null;
          void reload().catch(() => {});
        }, 200);
        reloadTimer.unref?.();
      });
      watcher.unref?.();
    } catch (err) {
      log(`[extensions] 启动热监听失败: ${err?.message ?? err}`);
    }
  }

  function stopWatch() {
    if (reloadTimer) {
      clearTimeout(reloadTimer);
      reloadTimer = null;
    }
    if (watcher) {
      try { watcher.close(); } catch {}
      watcher = null;
    }
  }

  function list() {
    return [...registry.values()].map((r) => ({
      id: r.id,
      name: r.name,
      version: r.version,
      description: r.description,
      fileName: r.fileName,
      enabled: !disabledIds.has(r.id) && !r.loadFailed,
      loadFailed: Boolean(r.loadFailed),
      commands: Object.keys(r.commands || {}),
      hooks: Object.keys(r.hooks || {}),
      errorCount: r.errorCount || 0,
      lastError: r.lastError || '',
      hitCount: r.hitCount || 0,
      loadedAt: r.loadedAt || 0,
    }));
  }

  function setEnabled(id, enabled) {
    const clean = String(id || '').trim();
    const rec = registry.get(clean);
    if (!rec) return { ok: false, error: '扩展不存在' };
    if (enabled) disabledIds.delete(clean);
    else disabledIds.add(clean);
    rec.enabled = Boolean(enabled) && !rec.loadFailed;
    saveDisabledState();
    return { ok: true, id: clean, enabled: rec.enabled };
  }

  async function runCommand(text, ctx = {}) {
    const raw = String(text ?? '').trim();
    if (!raw.startsWith('/')) return { handled: false };
    const [cmdToken, ...restParts] = raw.split(/\s+/);
    const argsText = restParts.join(' ');
    for (const rec of registry.values()) {
      if (rec.loadFailed || disabledIds.has(rec.id)) continue;
      const handler = rec.commands?.[cmdToken];
      if (typeof handler !== 'function') continue;
      try {
        const res = await withTimeout(
          handler({ ...ctx, command: cmdToken, args: argsText, rawText: raw }),
          HOOK_TIMEOUT_MS,
          `ext:${rec.id}:${cmdToken}`,
        );
        rec.hitCount = (rec.hitCount || 0) + 1;
        if (res && (res.handled || res.reply)) {
          return {
            handled: true,
            extensionId: rec.id,
            reply: typeof res.reply === 'string' ? res.reply : '',
          };
        }
      } catch (err) {
        rec.errorCount = (rec.errorCount || 0) + 1;
        rec.lastError = String(err?.message || err).slice(0, 200);
        log(`[extensions] 命令 ${cmdToken} 执行异常 (${rec.id}): ${rec.lastError}`);
      }
    }
    return { handled: false };
  }

  async function runHook(hookName, ctx = {}) {
    let blocked = false;
    let skip = false;
    const replies = [];
    for (const rec of registry.values()) {
      if (rec.loadFailed || disabledIds.has(rec.id)) continue;
      const fn = rec.hooks?.[hookName];
      if (typeof fn !== 'function') continue;
      try {
        const res = await withTimeout(fn(ctx), HOOK_TIMEOUT_MS, `ext:${rec.id}:${hookName}`);
        rec.hitCount = (rec.hitCount || 0) + 1;
        if (res && typeof res === 'object') {
          if (res.block === true) blocked = true;
          if (res.skip === true) skip = true;
          if (typeof res.reply === 'string' && res.reply.trim()) {
            replies.push({ extensionId: rec.id, reply: res.reply.trim() });
          }
        }
      } catch (err) {
        rec.errorCount = (rec.errorCount || 0) + 1;
        rec.lastError = String(err?.message || err).slice(0, 200);
        log(`[extensions] 钩子 ${hookName} 执行异常 (${rec.id}): ${rec.lastError}`);
      }
    }
    return { blocked, skip, replies };
  }

  function getStats() {
    const items = list();
    return {
      extensionsDir: extDir,
      total: items.length,
      enabledCount: items.filter((x) => x.enabled).length,
      errorTotal: items.reduce((acc, x) => acc + (Number(x.errorCount) || 0), 0),
    };
  }

  return {
    extensionsDir: extDir,
    init,
    reload,
    startWatch,
    stopWatch,
    list,
    setEnabled,
    runCommand,
    runHook,
    getStats,
  };
}
