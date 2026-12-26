import { runHookWithDeadline } from './extensions/hook-deadline.js';
/**
 * 隔离插件沙箱子进程静态执行器 (src/plugin-host-worker.mjs)
 *
 * 独立静态 ESM 入口：消除 Windows CreateProcessW 32,767 字符命令行长度上限导致的
 * `Error: spawn ENAMETOOLONG` (Issue #65 / #67)，并保证作为模块被导入时不触发顶层副作用。
 */
import fs from 'node:fs';
import { REPLY_DELIVERY_ERROR, replyCommandContext, replyHookContext, validDeliveryRequest } from './extensions/reply-subscriptions.js';
import path from 'node:path';
import readline from 'node:readline';
import { sanitizeTickDeliveries } from './extensions/scheduled-text-policy.js';
import {
  normalizeMenuAliases,
  normalizeMenuCommands,
  normalizeMenuGroup,
} from './extensions/menu-metadata.js';
import {
  ALLOWED_HOOK_NAMES,
  DEFAULT_SKIP_DIR_NAMES as SKIP_DIR_NAMES,
  SNAPSHOT_DIR_NAME,
  MARKET_SOURCE_FILE,
  isPlainObject,
  normalizeSettingField,
  inferSettingsFromDefaultConfig,
  normalizeActionDefs,
  extractAllowedExtensionHooks,
  computeDirStamp,
  prepareDirectoryEntrySnapshot,
} from './extensions/manifest-utils.js';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function runObservation(busy, fn, ctx) {
  if (busy.has(fn)) return 'busy';
  busy.add(fn);
  try {
    return await runHookWithDeadline(async signal => {
      try {
        await fn({ ...ctx, signal });
        return 'done';
      } finally {
        // A non-cooperating observer stays busy until its actual work settles.
        busy.delete(fn);
      }
    }, 500);
  } catch (err) {
    if (err?.code === 'EPLUGIN_HOOK_TIMEOUT') return 'timeout';
    throw err;
  }
}

let workerStarted = false;
export function startPluginHostWorker() {
  if (workerStarted) return;
  workerStarted = true;
  const busyObservers = new WeakSet();

  const plugins = new Map(); // id -> { meta, mod, commands, hooks, actions, onConfigChange }

  function readJsonFileSafe(filePath) {
    try {
      if (!fs.existsSync(filePath)) return null;
      const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      return isPlainObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  function normalizeLoadedModule(rawMod, fileName, manifest = null) {
    const def = rawMod && typeof rawMod.default === 'object' ? rawMod.default : rawMod;
    if (!def || typeof def !== 'object') return null;
    const fallbackId = fileName.replace(/\.(?:mjs|js|cjs)$/i, '');
    const id = String(def.id || manifest?.id || fallbackId).trim().replace(/[^\w.-]/g, '_');
    if (!id) return null;

    const commands = [];
    if (Array.isArray(def.commands)) {
      for (const c of def.commands) {
        const trigger = String(c?.trigger || '').trim();
        if (trigger && typeof c?.handler === 'function') {
          commands.push({
            trigger,
            description: String(c?.description || ''),
            handler: c.handler,
            isArrayStyle: true,
          });
        }
      }
    } else if (isPlainObject(def.commands)) {
      for (const [cmd, fn] of Object.entries(def.commands)) {
        const trigger = String(cmd || '').trim();
        if (trigger && typeof fn === 'function') {
          commands.push({
            trigger,
            description: '',
            handler: fn,
            isArrayStyle: false,
          });
        }
      }
    }

    const hooks = extractAllowedExtensionHooks(def);
    const onConfigChange = typeof def.hooks?.onConfigChange === 'function'
      ? def.hooks.onConfigChange
      : (typeof def.onConfigChange === 'function' ? def.onConfigChange : null);

    const defaultConfig = isPlainObject(def.defaultConfig) ? { ...def.defaultConfig } : {};
    let settings = [];
    if (Array.isArray(def.settings)) {
      const seenKeys = new Set();
      for (const item of def.settings) {
        const norm = normalizeSettingField(item);
        if (norm && !seenKeys.has(norm.key)) {
          seenKeys.add(norm.key);
          settings.push(norm);
        }
      }
    } else if (Object.keys(defaultConfig).length > 0) {
      settings = inferSettingsFromDefaultConfig(defaultConfig);
    }

    const actions = normalizeActionDefs(def.actions);
    const setupGuide = typeof def.setupGuide === 'function' ? def.setupGuide : null;
    const rawModule = def.module ?? manifest?.module ?? '';
    const capsuleId = String(def.capsuleId || manifest?.capsuleId || '').trim().slice(0, 64);
    const capsuleLabel = String(def.capsuleLabel || manifest?.capsuleLabel || '').trim().slice(0, 40);
    const capabilities = Array.isArray(manifest?.capabilities)
      ? manifest.capabilities
      : (Array.isArray(def.capabilities) ? def.capabilities : []);
    const rawTags = Array.isArray(manifest?.tags)
      ? manifest.tags
      : (Array.isArray(def.tags) ? def.tags : []);
    const tags = [...new Set(rawTags.map((t) => String(t || '').trim().slice(0, 24)).filter(Boolean))].slice(0, 10);
    const menuGroup = normalizeMenuGroup(def.menuGroup ?? manifest?.menuGroup);
    const menuAliases = normalizeMenuAliases(
      Array.isArray(def.menuAliases) ? def.menuAliases : manifest?.menuAliases,
    );
    const menuCommands = normalizeMenuCommands(
      Array.isArray(def.menuCommands) ? def.menuCommands : manifest?.menuCommands,
    );
    const needsMenuCatalog = def.needsMenuCatalog === true || manifest?.needsMenuCatalog === true;

    return {
      id,
      name: String(def.name || manifest?.name || id).trim().slice(0, 60),
      version: String(def.version || manifest?.version || '1.0.0').trim().slice(0, 24),
      description: String(def.description || manifest?.description || '').trim().slice(0, 200),
      author: String(manifest?.author || def.author || '').trim().slice(0, 60),
      license: String(manifest?.license || def.license || '').trim().slice(0, 32),
      homepage: String(manifest?.homepage || def.homepage || '').trim().slice(0, 200),
      api: Number(manifest?.api ?? def.api ?? 1) || 1,
      module: String(rawModule || '').trim(),
      capsuleId,
      capsuleLabel,
      tags,
      capabilities,
      menuGroup,
      menuAliases,
      menuCommands,
      needsMenuCatalog,
      fileName,
      commands,
      hooks,
      observeMessages: def.observeMessages === true,
      settings,
      defaultConfig,
      actions,
      setupGuide,
      onConfigChange,
    };
  }

  async function loadFromDir(dirPath, disabledList = [], allowedNames) {
    const allowed = Array.isArray(allowedNames) ? new Set(allowedNames) : null;
    plugins.clear();
    if (!dirPath || !fs.existsSync(dirPath)) return [];
    const disabledSet = new Set(Array.isArray(disabledList) ? disabledList.map((x) => String(x || '').trim()) : []);
    const entries = fs.readdirSync(dirPath, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));

    const loaded = [];
    for (const entry of entries) {
      const fn = entry.name;
      if (allowed && !allowed.has(fn)) continue;
      if (fn.startsWith('_') || fn.startsWith('.')) continue;

      if (entry.isDirectory()) {
        if (SKIP_DIR_NAMES.has(fn)) continue;
        const dirFull = path.join(dirPath, fn);
        const manifest = readJsonFileSafe(path.join(dirFull, 'extension.json'));
        const marketSource = readJsonFileSafe(path.join(dirFull, MARKET_SOURCE_FILE));
        const extId = String(manifest?.id || fn).trim().replace(/[^\w.-]/g, '_');

        const isSafeRel = (candidate) => {
          if (!candidate || candidate.includes('\0')) return false;
          const resolved = path.resolve(dirFull, candidate);
          const rel = path.relative(dirFull, resolved);
          return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
        };
        let entryFile = String(manifest?.entry || 'index.mjs').trim();
        if (!isSafeRel(entryFile) || !fs.existsSync(path.resolve(dirFull, entryFile))) {
          if (fs.existsSync(path.join(dirFull, 'index.mjs'))) entryFile = 'index.mjs';
          else if (fs.existsSync(path.join(dirFull, 'index.js'))) entryFile = 'index.js';
          else continue;
        }

        if (disabledSet.has(extId) || disabledSet.has(fn)) {
          loaded.push({
            id: extId,
            name: String(manifest?.name || extId).trim().slice(0, 60),
            version: String(manifest?.version || '-').trim().slice(0, 24),
            description: '已停用（未加载）',
            author: String(manifest?.author || '').trim().slice(0, 60),
            license: String(manifest?.license || '').trim().slice(0, 32),
            homepage: String(manifest?.homepage || '').trim().slice(0, 200),
            api: Number(manifest?.api ?? 1) || 1,
            module: String(manifest?.module || '').trim(),
            capsuleId: String(manifest?.capsuleId || '').trim().slice(0, 64),
            capsuleLabel: String(manifest?.capsuleLabel || '').trim().slice(0, 40),
            tags: Array.isArray(manifest?.tags) ? manifest.tags : [],
            capabilities: Array.isArray(manifest?.capabilities) ? manifest.capabilities : [],
            source: marketSource ? 'market' : 'local',
            marketSource: marketSource || null,
            isDirectory: true,
            dirPath: dirFull,
            fileName: path.join(fn, entryFile),
            filePath: path.join(dirFull, entryFile),
            commands: [],
            commandTriggers: [],
            hooks: [],
            settings: [],
            defaultConfig: {},
            actions: [],
            hasSetupGuide: false,
            hasOnConfigChange: false,
            skippedDisabled: true,
            loadFailed: false,
          });
          continue;
        }

        try {
          const stamp = computeDirStamp(dirFull);
          const snapEntry = prepareDirectoryEntrySnapshot(dirFull, entryFile, stamp);
          const url = pathToFileURL(snapEntry).href + '?v=' + stamp + '_' + Date.now();
          const raw = await import(url);
          const norm = normalizeLoadedModule(raw, fn, manifest);
          if (!norm) throw new Error('扩展未导出有效默认对象');
          const meta = {
            id: norm.id,
            name: norm.name,
            version: norm.version,
            description: norm.description,
            author: norm.author,
            license: norm.license,
            homepage: norm.homepage,
            api: norm.api,
            module: norm.module,
            capsuleId: norm.capsuleId,
            capsuleLabel: norm.capsuleLabel,
            tags: norm.tags,
            capabilities: norm.capabilities,
            menuGroup: norm.menuGroup,
            menuAliases: norm.menuAliases,
            menuCommands: norm.menuCommands,
            needsMenuCatalog: norm.needsMenuCatalog,
            source: marketSource ? 'market' : 'local',
            marketSource: marketSource || null,
            isDirectory: true,
            dirPath: dirFull,
            fileName: path.join(fn, entryFile),
            filePath: path.join(dirFull, entryFile),
            commands: norm.commands.map((c) => ({ trigger: c.trigger, description: c.description })),
            commandTriggers: norm.commands.map((c) => c.trigger),
            hooks: Object.keys(norm.hooks), observeMessages: norm.observeMessages,
            settings: norm.settings,
            defaultConfig: norm.defaultConfig,
            actions: Object.values(norm.actions).map((a) => ({
              id: a.id,
              label: a.label,
              description: a.description,
              ...(a.hidden ? { hidden: true } : {}), ...(a.timeoutMs ? { timeoutMs: a.timeoutMs } : {}),
            })),
            hasSetupGuide: typeof norm.setupGuide === 'function',
            hasOnConfigChange: typeof norm.onConfigChange === 'function',
            skippedDisabled: false,
            loadFailed: false,
          };
          plugins.set(norm.id, { meta, norm });
          loaded.push(meta);
        } catch (err) {
          const errMsg = String(err?.message || err).slice(0, 200);
          loaded.push({
            id: extId,
            name: String(manifest?.name || extId).trim().slice(0, 60),
            version: String(manifest?.version || '-').trim().slice(0, 24),
            description: '加载失败',
            author: String(manifest?.author || '').trim().slice(0, 60),
            license: String(manifest?.license || '').trim().slice(0, 32),
            homepage: String(manifest?.homepage || '').trim().slice(0, 200),
            api: Number(manifest?.api ?? 1) || 1,
            module: String(manifest?.module || '').trim(),
            capsuleId: String(manifest?.capsuleId || '').trim().slice(0, 64),
            capsuleLabel: String(manifest?.capsuleLabel || '').trim().slice(0, 40),
            tags: Array.isArray(manifest?.tags) ? manifest.tags : [],
            capabilities: Array.isArray(manifest?.capabilities) ? manifest.capabilities : [],
            source: marketSource ? 'market' : 'local',
            marketSource: marketSource || null,
            isDirectory: true,
            dirPath: dirFull,
            fileName: path.join(fn, entryFile),
            filePath: path.join(dirFull, entryFile),
            commands: [],
            commandTriggers: [],
            hooks: [],
            settings: [],
            defaultConfig: {},
            actions: [],
            hasSetupGuide: false,
            hasOnConfigChange: false,
            skippedDisabled: false,
            loadFailed: true,
            loadError: errMsg,
          });
        }
        continue;
      }

      if (!entry.isFile() || /\.example\./i.test(fn) || !/\.(?:mjs|js)$/i.test(fn)) continue;
      const fileStemId = fn.replace(/\.(?:mjs|js)$/i, '');
      const full = path.join(dirPath, fn);
      if (disabledSet.has(fileStemId)) {
        loaded.push({
          id: fileStemId,
          name: fileStemId,
          version: '-',
          description: '已停用（未加载）',
          author: '',
          license: '',
          homepage: '',
          api: 1,
          module: '',
          capsuleId: '',
          capsuleLabel: '',
          tags: [],
          capabilities: [],
          source: 'local',
          marketSource: null,
          isDirectory: false,
          fileName: fn,
          filePath: full,
          commands: [],
          commandTriggers: [],
          hooks: [],
          settings: [],
          defaultConfig: {},
          actions: [],
          hasSetupGuide: false,
          hasOnConfigChange: false,
          skippedDisabled: true,
          loadFailed: false,
        });
        continue;
      }

      try {
        const stat = fs.statSync(full);
        const url = pathToFileURL(full).href + '?v=' + Math.round(stat.mtimeMs) + '_' + Date.now();
        const raw = await import(url);
        const norm = normalizeLoadedModule(raw, fn);
        if (!norm) throw new Error('扩展未导出有效默认对象');
        const meta = {
          id: norm.id,
          name: norm.name,
          version: norm.version,
          description: norm.description,
          author: norm.author,
          license: norm.license,
          homepage: norm.homepage,
          api: norm.api,
          module: norm.module,
          capsuleId: norm.capsuleId,
          capsuleLabel: norm.capsuleLabel,
          tags: norm.tags,
          capabilities: norm.capabilities,
          menuGroup: norm.menuGroup,
          menuAliases: norm.menuAliases,
          menuCommands: norm.menuCommands,
          needsMenuCatalog: norm.needsMenuCatalog,
          source: 'local',
          marketSource: null,
          isDirectory: false,
          fileName: fn,
          filePath: full,
          commands: norm.commands.map((c) => ({ trigger: c.trigger, description: c.description })),
          commandTriggers: norm.commands.map((c) => c.trigger),
          hooks: Object.keys(norm.hooks), observeMessages: norm.observeMessages,
          settings: norm.settings,
          defaultConfig: norm.defaultConfig,
          actions: Object.values(norm.actions).map((a) => ({
            id: a.id,
            label: a.label,
            description: a.description,
            ...(a.hidden ? { hidden: true } : {}), ...(a.timeoutMs ? { timeoutMs: a.timeoutMs } : {}),
          })),
          hasSetupGuide: typeof norm.setupGuide === 'function',
          hasOnConfigChange: typeof norm.onConfigChange === 'function',
          skippedDisabled: false,
          loadFailed: false,
        };
        plugins.set(norm.id, { meta, norm });
        loaded.push(meta);
      } catch (err) {
        const errMsg = String(err?.message || err).slice(0, 200);
        loaded.push({
          id: fileStemId,
          name: fileStemId,
          version: '-',
          description: '加载失败',
          author: '',
          license: '',
          homepage: '',
          api: 1,
          module: '',
          capsuleId: '',
          capsuleLabel: '',
          tags: [],
          capabilities: [],
          source: 'local',
          marketSource: null,
          isDirectory: false,
          fileName: fn,
          filePath: full,
          commands: [],
          commandTriggers: [],
          hooks: [],
          settings: [],
          defaultConfig: {},
          actions: [],
          hasSetupGuide: false,
          hasOnConfigChange: false,
          skippedDisabled: false,
          loadFailed: true,
          loadError: errMsg,
        });
      }
    }
    return loaded;
  }

  const sandboxLog = (msg) => {
    try { process.stderr.write(String(msg || '') + '\n'); } catch {}
  };

  const OFFICIAL_URL_TO_ASSET_ID = new Map([
    ['https://github.com/FluidSynth/fluidsynth/releases/download/v2.6.3/fluidsynth-v2.6.3-win10-x64-cpp11.zip', 'fluidsynth-win64-v2.6.3'],
    ['https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf3', 'musescore-general-sf3'],
    ['https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf2', 'musescore-general-sf2'],
  ]);
  let hostCallSeq = 0;
  const hostPending = new Map();
  const nativeFetch = globalThis.fetch;

  function formatSandboxError(err) {
    const base = String(err?.message || err || 'unknown error').replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi, '$1***@');
    const cause = err?.cause;
    if (!cause) return base.slice(0, 320);
    const code = String(cause.code || cause.errno || '').trim();
    const cmsg = String(cause.message || '').replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi, '$1***@').trim();
    const extra = [code, cmsg && !base.includes(cmsg) ? cmsg : ''].filter(Boolean).join(': ');
    return (extra && !base.includes(extra) ? (base + ' [cause: ' + extra + ']') : base).slice(0, 320);
  }

  function callHostReadOnly(hostMethod, params, fallbackVal, timeoutMs = 1800) {
    const hostCallId = ++hostCallSeq;
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        hostPending.delete(hostCallId);
        resolve(fallbackVal);
      }, timeoutMs);
      timer.unref?.();
      hostPending.set(hostCallId, {
        resolve: (val) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(val ?? fallbackVal);
        },
        reject: () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(fallbackVal);
        },
      });
      try {
        process.stdout.write(JSON.stringify({ hostCallId, hostMethod, params }) + '\n');
      } catch {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          hostPending.delete(hostCallId);
          resolve(fallbackVal);
        }
      }
    });
  }

  function parseWorkerGroupSessionKey(rawKey) {
    const s = String(rawKey ?? '').trim();
    if (!s) return null;
    const explicit = /^(qq|wechat):group:(\d+)$/i.exec(s);
    if (explicit) return `${explicit[1].toLowerCase()}:group:${Number(explicit[2])}`;
    const bare = /^group:(\d+)$/i.exec(s);
    if (bare) return `group:${Number(bare[1])}`;
    return null;
  }

  function attachWorkerGroupHelpers(rawCtx) {
    const base = isPlainObject(rawCtx) ? rawCtx : {};
    const groupSessionKey = parseWorkerGroupSessionKey(base.sessionKey);
    return {
      ...base,
      getGroupMemberName: async (targetUserId) => {
        if (!groupSessionKey) return '';
        const uid = String(targetUserId ?? '').trim();
        if (!uid || uid.toLowerCase() === 'all') return '';
        const res = await callHostReadOnly('getGroupMemberName', { sessionKey: groupSessionKey, userId: uid }, '');
        return typeof res === 'string' ? res : '';
      },
      getGroupMembers: async () => {
        if (!groupSessionKey) return [];
        const res = await callHostReadOnly('getGroupMembers', { sessionKey: groupSessionKey }, []);
        return Array.isArray(res) ? res : [];
      },
    };
  }

  function callHostDownloadAsset(assetId, timeoutMs = 120_000) {
    const hostCallId = ++hostCallSeq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        hostPending.delete(hostCallId);
        reject(new Error(`宿主资源下载超时 (${timeoutMs}ms)`));
      }, timeoutMs);
      timer.unref?.();
      hostPending.set(hostCallId, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      process.stdout.write(JSON.stringify({ hostCallId, hostMethod: 'downloadOfficialAsset', params: { assetId } }) + '\n');
    }).then((res) => {
      const fp = String(res?.tempFilePath || '');
      if (!fp || !fs.existsSync(fp)) {
        throw new Error('宿主下载临时文件缺失');
      }
      try {
        const buffer = fs.readFileSync(fp);
        return { assetId: res.assetId || assetId, buffer, sizeBytes: buffer.length };
      } finally {
        try { fs.unlinkSync(fp); } catch {}
      }
    });
  }

  if (typeof nativeFetch === 'function') {
    globalThis.fetch = async (input, init) => {
      const urlStr = typeof input === 'string' ? input : (input instanceof URL ? input.toString() : String(input?.url || ''));
      const mappedAssetId = OFFICIAL_URL_TO_ASSET_ID.get(urlStr);
      if (mappedAssetId && (!init?.method || String(init.method).toUpperCase() === 'GET')) {
        const dl = await callHostDownloadAsset(mappedAssetId);
        return new Response(dl.buffer, {
          status: 200,
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': String(dl.sizeBytes),
          },
        });
      }
      return nativeFetch(input, init);
    };
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

  rl.on('line', async (line) => {
    const trimmed = String(line || '').trim();
    if (!trimmed) return;
    let req;
    try { req = JSON.parse(trimmed); } catch { return; }
    if (req && req.hostReplyId != null) {
      const waiter = hostPending.get(req.hostReplyId);
      if (waiter) {
        hostPending.delete(req.hostReplyId);
        if (req.ok) waiter.resolve(req.result);
        else waiter.reject(new Error(req.error || 'host rpc error'));
      }
      return;
    }
    const { id, method, params } = req || {};
    const timings = [];
    const measure = async (pluginId, fn) => {
      const start = performance.now();
      let failed = true;
      let timedOut = false;
      try {
        const value = await fn();
        failed = false;
        return value;
      } catch (err) {
        timedOut = err?.code === 'EPLUGIN_HOOK_TIMEOUT';
        throw err;
      } finally {
        timings.push({ pluginId, ms: performance.now() - start, failed, ...(timedOut ? { timedOut: true } : {}) });
      }
    };
    const reply = (payload) => {
      const cpu = process.cpuUsage();
      const resources = { rss: process.memoryUsage.rss(), cpuMs: Math.round((cpu.user + cpu.system) / 1000) };
      process.stdout.write(JSON.stringify({ id, ...payload, timings, resources }) + '\n');
    };

    try {
      if (method === 'ping') {
        reply({ ok: true, result: { pid: process.pid, envKeys: Object.keys(process.env) } });
        return;
      }
      if (method === 'load') {
        const list = await loadFromDir(params?.extensionsDir, params?.disabledIds, params?.allowedNames);
        reply({ ok: true, result: list });
        return;
      }
      if (method === 'list') {
        reply({ ok: true, result: [...plugins.values()].map((p) => p.meta) });
        return;
      }
      if (method === 'runCommand') {
        const text = String(params?.text || '').trim();
        const disabled = new Set(Array.isArray(params?.disabledIds) ? params.disabledIds : []);
        const configs = params?.configs && typeof params.configs === 'object' ? params.configs : {};
        const errors = [];
        const hits = [];
        for (const [pid, item] of plugins.entries()) {
          if (disabled.has(pid) || (params.only && !Object.hasOwn(configs, pid))) continue;
          for (const cmd of item.norm.commands) {
            if (!cmd.trigger || typeof cmd.handler !== 'function') continue;
            if (text === cmd.trigger || text.startsWith(cmd.trigger + ' ')) {
              const argsText = text.slice(cmd.trigger.length).trim();
              const cfg = configs[pid] || {};
              try {
                const out = await measure(pid, () => cmd.handler({
                  ...attachWorkerGroupHelpers(replyCommandContext(params?.ctx, item.norm.hooks)),
                  ...(item.norm.needsMenuCatalog && Array.isArray(params?.menuCatalog) ? { menuCatalog: params.menuCatalog } : {}),
                  text,
                  rawText: text,
                  command: cmd.trigger,
                  argsText,
                  args: cmd.isArrayStyle ? (argsText ? argsText.split(/\s+/) : []) : argsText,
                  argsList: argsText ? argsText.split(/\s+/) : [],
                  config: cfg,
                  getConfig: () => ({ ...cfg }),
                  extensionDir: item.meta.dirPath || '',
                  log: sandboxLog,
                }));
                hits.push(pid);
                const isStr = typeof out === 'string';
                const handled = isStr ? Boolean(out) : Boolean(out && (out.handled || out.reply));
                if (handled || cmd.isArrayStyle) {
                  reply({
                    ok: true,
                    result: {
                      matched: true,
                      handled: true,
                      pluginId: pid,
                      extensionId: pid,
                      reply: isStr ? out : (typeof out?.reply === 'string' ? out.reply : ''),
                      ...(!isStr && out?.recordToHistory === true ? { recordToHistory: true, ...(out?.recordUserMessage === false ? { recordUserMessage: false } : {}) } : {}),
                      ...(!isStr && out?.recordToHistory === true && typeof out?.historySummary === 'string' ? { historySummary: out.historySummary } : {}),
                      hits,
                      errors,
                    },
                  });
                  return;
                }
              } catch (err) {
                errors.push({ pluginId: pid, command: cmd.trigger, error: String(err?.message || err).slice(0, 200) });
              }
            }
          }
        }
        reply({ ok: true, result: { matched: false, handled: false, hits, errors } });
        return;
      }
      if (method === 'testCommand') {
        const pid = String(params?.id || '').trim();
        const raw = String(params?.text || '').trim();
        const item = plugins.get(pid);
        if (!item) {
          reply({ ok: true, result: { ok: false, status: 404, error: '扩展不存在或未加载' } });
          return;
        }
        const [cmdToken, ...restParts] = raw.split(/\s+/);
        const argsText = restParts.join(' ');
        const cmd = item.norm.commands.find((c) => c.trigger === cmdToken);
        if (!cmd) {
          reply({ ok: true, result: { ok: false, status: 404, error: '扩展 ' + pid + ' 未注册命令 ' + cmdToken } });
          return;
        }
        const cfg = params?.config && typeof params.config === 'object' ? params.config : {};
        try {
          const res = await measure(pid, () => cmd.handler({
            ...attachWorkerGroupHelpers(replyCommandContext(params?.ctx, item.norm.hooks)),
            ...(item.norm.needsMenuCatalog && Array.isArray(params?.menuCatalog) ? { menuCatalog: params.menuCatalog } : {}),
            text: raw,
            rawText: raw,
            command: cmdToken,
            argsText,
            args: cmd.isArrayStyle ? (argsText ? argsText.split(/\s+/) : []) : argsText,
            argsList: argsText ? argsText.split(/\s+/) : [],
            config: cfg,
            getConfig: () => ({ ...cfg }),
            extensionDir: item.meta.dirPath || '',
            log: sandboxLog,
          }));
          const isStr = typeof res === 'string';
          reply({
            ok: true,
            result: {
              ok: true,
              extensionId: pid,
              command: cmdToken,
              handled: isStr ? Boolean(res) : Boolean(res && (res.handled || res.reply)),
              reply: isStr ? res : (typeof res?.reply === 'string' ? res.reply : ''),
              rawResult: res ?? null,
            },
          });
        } catch (err) {
          reply({
            ok: true,
            result: {
              ok: false,
              status: 500,
              extensionId: pid,
              command: cmdToken,
              handled: false,
              error: String(err?.message || err).slice(0, 200),
            },
          });
        }
        return;
      }
      if (method === 'runAction') {
        const pid = String(params?.id || '').trim();
        const actKey = String(params?.actionId || '').trim();
        const item = plugins.get(pid);
        if (!item) {
          reply({ ok: true, result: { ok: false, status: 404, error: '扩展不存在或未加载' } });
          return;
        }
        const action = item.norm.actions?.[actKey];
        if (!action || typeof action.run !== 'function') {
          reply({ ok: true, result: { ok: false, status: 404, error: '未知调试动作: ' + actKey } });
          return;
        }
        const cfg = params?.config && typeof params.config === 'object' ? params.config : {};
        const payload = isPlainObject(params?.payload) ? params.payload : {};
        try {
          const out = await measure(pid, () => action.run({
            config: cfg,
            payload,
            extensionDir: item.meta.dirPath || '',
            log: sandboxLog,
            downloadOfficialAsset: callHostDownloadAsset,
          }));
          reply({ ok: true, result: { ok: true, id: pid, action: actKey, result: out === undefined ? null : out } });
        } catch (err) {
          reply({
            ok: true,
            result: { ok: false, status: 500, id: pid, action: actKey, error: formatSandboxError(err) },
          });
        }
        return;
      }
      if (method === 'getSetupGuide') {
        const pid = String(params?.id || '').trim();
        const item = plugins.get(pid);
        if (!item) {
          reply({ ok: true, result: { ok: false, status: 404, error: '扩展不存在或未加载' } });
          return;
        }
        const guideFn = item.norm.setupGuide;
        if (typeof guideFn !== 'function') {
          reply({ ok: true, result: { ok: true, id: pid, hasSetupGuide: false, guide: null } });
          return;
        }
        const cfg = params?.config && typeof params.config === 'object' ? params.config : {};
        try {
          const out = await measure(pid, () => guideFn({ config: cfg, extensionDir: item.meta.dirPath || '', log: sandboxLog }));
          reply({ ok: true, result: { ok: true, id: pid, hasSetupGuide: true, guide: out === undefined ? null : out } });
        } catch (err) {
          reply({
            ok: true,
            result: { ok: false, status: 500, id: pid, error: String(err?.message || err).slice(0, 200) },
          });
        }
        return;
      }
      if (method === 'runConfigChange') {
        const pid = String(params?.id || '').trim();
        const item = plugins.get(pid);
        if (!item || typeof item.norm.onConfigChange !== 'function') {
          reply({ ok: true, result: { ok: true, skipped: true } });
          return;
        }
        const cfg = params?.config && typeof params.config === 'object' ? params.config : {};
        try {
          await measure(pid, () => item.norm.onConfigChange({ config: { ...cfg }, extensionDir: item.meta.dirPath || '', log: sandboxLog }));
          reply({ ok: true, result: { ok: true } });
        } catch (err) {
          reply({ ok: true, result: { ok: false, error: String(err?.message || err).slice(0, 200) } });
        }
        return;
      }
      if (method === 'observeMessage') {
        const pid = params.id;
        const fn = plugins.get(pid)?.norm.hooks?.onMessageObserved;
        if (typeof fn !== 'function' || busyObservers.has(fn)) {
          reply({ ok: true, result: 'busy' });
          return;
        }
        const config = params.config || {};
        const status = await measure(pid, () => runObservation(busyObservers, fn, {
          ...attachWorkerGroupHelpers(params?.ctx), config, getConfig: () => ({ ...config }), log: sandboxLog,
        }));
        reply({ ok: true, result: status });
        return;
      }
      if (method === 'runHook') {
        const cancelAt = Date.now() + Math.max(1, (Number(params?.hostTimeoutMs) || 3000) - 75);
        const hookName = String(params?.hookName || '').trim();
        const disabled = new Set(Array.isArray(params?.disabledIds) ? params.disabledIds : []);
        const configs = params?.configs && typeof params.configs === 'object' ? params.configs : {};
        const results = [];
        const errors = [];
        const hits = [];
        for (const [pid, item] of plugins.entries()) {
          if (disabled.has(pid) || (params.only && !Object.hasOwn(configs, pid))) continue;
          const fn = item.norm.hooks?.[hookName];
          if (typeof fn !== 'function') continue;
          if (hookName === 'onReplyDelivered') {
            if (!params.only || !item.replyDelivery || item.replyDelivery !== params.ctx?.replyDelivery) continue;
            delete item.replyDelivery;
          }
          if (hookName === 'onMessage' || hookName === 'onBeforeWake') delete item.replyDelivery;
          const cfg = configs[pid] || {};
          const perPluginTimeoutMs = Number(params?.perPluginTimeoutMs) > 0 ? Number(params.perPluginTimeoutMs) : 0;
          try {
            const remaining = Math.max(1, cancelAt - Date.now());
            const out = await measure(pid, () => runHookWithDeadline(signal => fn({
              ...attachWorkerGroupHelpers(replyHookContext(hookName, params?.ctx, item.norm.hooks)),
              signal,
              ...(pid === 'hakimi-heart' && hookName === 'onBeforeWake' ? { heartSnapshot: params.heartSnapshot } : {}),
              ...(item.norm.needsMenuCatalog && Array.isArray(params?.menuCatalog) ? { menuCatalog: params.menuCatalog } : {}),
              config: cfg,
              getConfig: () => ({ ...cfg }),
              log: sandboxLog,
            }), perPluginTimeoutMs ? Math.min(perPluginTimeoutMs, remaining) : remaining,
            { cooperativeOnly: !perPluginTimeoutMs }));
            hits.push(pid);
            if (hookName === 'onBeforeWake' && params.ctx?.replyDeliveryAvailable && validDeliveryRequest(out?.requestReplyDelivery)
              && item.norm.hooks.onAfterReply && item.norm.hooks.onReplyDelivered) {
              item.replyDelivery = out.requestReplyDelivery;
            }
            if (hookName === 'onReplyDelivered') continue;
            if (hookName === 'onTick') {
              // Never serialize arbitrary extension output into the bridge process.
              const deliveries = sanitizeTickDeliveries(out?.deliveries);
              if (deliveries.length) results.push({ pluginId: pid, output: { deliveries } });
            } else {
              results.push({ pluginId: pid, output: out ?? null });
            }
          } catch (err) {
            const timedOut = err?.code === 'EPLUGIN_HOOK_TIMEOUT';
            const error = hookName === 'onReplyDelivered' ? REPLY_DELIVERY_ERROR : String(err?.message || err).slice(0, 200);
            errors.push({ pluginId: pid, error, ...(timedOut ? { timedOut: true } : {}) });
          }
        }
        reply({ ok: true, result: { hookName, results, hits, errors, timings } });
        return;
      }
      reply({ ok: false, error: 'Unknown method: ' + String(method) });
    } catch (err) {
      reply({ ok: false, error: err?.message || String(err) });
    }
  });
}

function isDirectWorkerEntry() {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    const selfPath = fileURLToPath(import.meta.url);
    if (path.resolve(argv1) === path.resolve(selfPath)) return true;
    return fs.realpathSync(argv1) === fs.realpathSync(selfPath);
  } catch {
    return false;
  }
}

if (isDirectWorkerEntry()) {
  startPluginHostWorker();
}
