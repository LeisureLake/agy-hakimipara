import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import {} from '@modelcontextprotocol/sdk/types.js';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureRuntimeInitialized, resolveDataDir, CODE_ROOT, resolveNodeRuntimeExecutable } from './runtime-paths.js';
import { readConsoleDiskFingerprint, isPortOpen, isChildCliConsoleMcp, readConsoleToken, getBridgePort, getPluginVersion } from './v5/console-config.js';
import {
  isCodeDirMutating,
  readLiveSidecarGuardian,
  computeBridgeCodeFingerprint,
  probeBridgeVersionInfo,
  isVerifiedBridgeLockPid,
  recycleRunningBridge,
  evaluateMcpBootBridgeAction,
  claimBridgeOwner,
} from './bridge-lifecycle.js';
import { fallbackChannel, launchSystemBrowserUrl } from './v5/console-browser.js';
import { spawn } from 'node:child_process';
import { compactJsPreservingTemplates, compactHtmlPreservingBlocks } from './mcp-console-compactor.js';
import { readConsoleHtmlCached } from './console-template-assembler.js';
import { lifecycleScript, connectionScript, resultScript, queueScript, browserScript, reloadScript } from './v5/console-adapter.js';
import { deduplicateInlineSvgIcons, inlineConsoleStyles, packConsoleSections, packDeveloperKitJson } from './v5/console-sections.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerConsoleResources, registerConsoleEntry, registerBrowserActions } from './v5/console-tools.js';
import { z } from 'zod';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
export { CONSOLE_APP_URI, STABLE_HAKIMI_APP_URI } from './v5/console-tools.js';
export { readConsoleDiskFingerprint, isChildCliConsoleMcp } from './v5/console-config.js';
export { validateExternalHttpUrl, resolveWindowsDefaultBrowserExe, launchSystemBrowserUrl } from './v5/console-browser.js';
const require = createRequire(import.meta.url);
export const MAX_MCP_PROXY_FRAME_BYTES = 3 * 1024 * 1024;
export function guardMcpProxyToolPayload(res, maxBytes = MAX_MCP_PROXY_FRAME_BYTES) {
  const serialized = JSON.stringify(res);
  const byteLen = Buffer.byteLength(serialized, 'utf8');
  if (byteLen > maxBytes) {
    const tooLargeRes = {
      ok: false,
      status: 413,
      json: {
        ok: false,
        tooLargeForMcp: true,
        bytes: byteLen,
        maxBytes,
        error: `返回体 (${(byteLen / (1024 * 1024)).toFixed(1)} MB) 超过客户端内嵌 MCP 通道安全上限，已拦截防断连；请改用分块传输或在系统浏览器打开控制台`,
      },
    };
    const safeText = JSON.stringify(tooLargeRes);
    return {
      content: [{ type: 'text', text: safeText }],
      structuredContent: tooLargeRes,
    };
  }
  return {
    content: [
      {
        type: 'text',
        text: serialized.length > 65536 ? JSON.stringify({ ok: Boolean(res?.ok), status: res?.status ?? 200, _via: 'structuredContent' }) : serialized,
      },
    ],
    structuredContent: res,
  };
}
const SELF_MODULE_PATH = fileURLToPath(import.meta.url);
const IS_HOT_IMPORT = import.meta.url.includes('?');
const IS_MAIN_CONSOLE_MCP = (() => {
  if (!process.argv[1] || IS_HOT_IMPORT) return false;
  const entryPath = path.resolve(process.argv[1]);
  if (import.meta.url === pathToFileURL(entryPath).href) return true;
  try {
    return fs.realpathSync(entryPath) === fs.realpathSync(SELF_MODULE_PATH);
  } catch {
    return false;
  }
})();
if (!IS_HOT_IMPORT && process.argv[2] !== '--check-imports') {
  ensureRuntimeInitialized(resolveDataDir());
}
let cachedExtAppsIife = null;
let spawnInFlight = null;
let initialMcpBootReconciled = false;
let hasClaimedCurrentBridge = false;
let activeRpcCount = 0;
let lastRpcActivityAt = Date.now();
export function withTrackedRpc(fn) {
  return async (...args) => {
    activeRpcCount += 1;
    lastRpcActivityAt = Date.now();
    try {
      return await fn(...args);
    } finally {
      activeRpcCount = Math.max(0, activeRpcCount - 1);
      lastRpcActivityAt = Date.now();
    }
  };
}
const BOOT_DISK_FINGERPRINT = readConsoleDiskFingerprint(CODE_ROOT);
let hotDelegatedSha = '';
let hotDelegatedPromise = null;
async function loadHotDiskSelfModule() {
  if (IS_HOT_IMPORT || isCodeDirMutating(CODE_ROOT)) return null;
  const cur = readConsoleDiskFingerprint(CODE_ROOT);
  if (!cur.version || !cur.selfSha || cur.selfSha === BOOT_DISK_FINGERPRINT.selfSha) {
    return null;
  }
  if (hotDelegatedPromise && hotDelegatedSha === cur.selfSha) {
    return hotDelegatedPromise;
  }
  hotDelegatedSha = cur.selfSha;
  const hotUrl = `${pathToFileURL(SELF_MODULE_PATH).href}?hot=${cur.selfSha}`;
  hotDelegatedPromise = import(hotUrl).catch((err) => {
    if (hotDelegatedSha === cur.selfSha) {
      hotDelegatedSha = '';
      hotDelegatedPromise = null;
    }
    throw err;
  });
  return hotDelegatedPromise;
}
export async function buildLatestMcpConsoleHtml() {
  try {
    const hotMod = await loadHotDiskSelfModule();
    if (hotMod && typeof hotMod.buildMcpConsoleHtml === 'function') {
      return hotMod.buildMcpConsoleHtml();
    }
  } catch (cause) {
    fallbackChannel.publish('mcp-console-app:lookup:buildLatestMcpConsoleHtml.loadHotDiskSelfModule', cause);
  }
  return buildMcpConsoleHtml();
}
export function createConsoleDriftWatchdog({
  bootFingerprint = BOOT_DISK_FINGERPRINT,
  readFingerprint = () => readConsoleDiskFingerprint(CODE_ROOT),
  getActiveCount = () => activeRpcCount,
  getLastActivityAt = () => lastRpcActivityAt,
  isUpdateInProgress = () => isCodeDirMutating(CODE_ROOT),
  nowFn = () => Date.now(),
  idleGraceMs = 12_000,
  minSettleTicks = 2,
  onRecycle = async () => {},
} = {}) {
  let stableKey = '';
  let stableTicks = 0;
  let recycled = false;
  return {
    async check() {
      if (recycled) return { action: 'already_recycled', driftKey: stableKey };
      if (isUpdateInProgress()) {
        stableKey = '';
        stableTicks = 0;
        return { action: 'deferred_updating' };
      }
      const cur = readFingerprint() || {};
      if (!cur.version || !cur.selfSha) {
        return { action: 'incomplete_disk' };
      }
      const verChanged = Boolean(bootFingerprint?.version) && cur.version !== bootFingerprint.version;
      const shaChanged = Boolean(bootFingerprint?.selfSha) && cur.selfSha !== bootFingerprint.selfSha;
      if (!verChanged && !shaChanged) {
        stableKey = '';
        stableTicks = 0;
        return { action: 'none' };
      }
      const key = `${cur.version}:${cur.selfSha}`;
      if (key === stableKey) {
        stableTicks += 1;
      } else {
        stableKey = key;
        stableTicks = 1;
      }
      if (stableTicks < minSettleTicks) {
        return { action: 'settling', driftKey: key, ticks: stableTicks };
      }
      const busy = Number(getActiveCount()) > 0;
      const idleMs = Math.max(0, Number(nowFn()) - Number(getLastActivityAt()));
      if (busy || idleMs < idleGraceMs) {
        return { action: 'deferred_active', driftKey: key, busy, idleMs };
      }
      recycled = true;
      await onRecycle({ boot: bootFingerprint, current: cur, idleMs });
      return { action: 'recycled', driftKey: key, idleMs };
    },
  };
}
function isConsoleDiskDrifted() {
  const cur = readConsoleDiskFingerprint(CODE_ROOT) || {};
  if (!cur.version || !cur.selfSha) return false;
  const verChanged = Boolean(BOOT_DISK_FINGERPRINT?.version) && cur.version !== BOOT_DISK_FINGERPRINT.version;
  const shaChanged = Boolean(BOOT_DISK_FINGERPRINT?.selfSha) && cur.selfSha !== BOOT_DISK_FINGERPRINT.selfSha;
  return verChanged || shaChanged;
}
async function reconcileExistingBridge(port, curDir, stateDir, shouldReconcileOwner) {
  let guardian;
  if (await isPortOpen(port)) {
    const tok = readConsoleToken();
    const diskFp = computeBridgeCodeFingerprint(CODE_ROOT);
    const verInfo = await probeBridgeVersionInfo({ port, consoleToken: tok, timeoutMs: 1400 });
    if (isCodeDirMutating(CODE_ROOT)) return port;
    guardian = readLiveSidecarGuardian(stateDir);
    if (shouldReconcileOwner) {
      if (!verInfo || verInfo.ok !== true) {
        if (isVerifiedBridgeLockPid(curDir).verified) {
          if (isCodeDirMutating(CODE_ROOT)) return port;
          await recycleRunningBridge({
            port,
            dataDir: curDir,
            consoleToken: tok,
            isPortOpenFn: (p) => isPortOpen(p),
          });
          hasClaimedCurrentBridge = false;
        }
      } else {
        const decision = evaluateMcpBootBridgeAction({
          diskCodeFingerprint: diskFp,
          bridgeVersionInfo: verInfo,
          mcpPid: process.pid,
          mcpParentPid: process.ppid,
          liveSidecarGuardian: guardian,
        });
        if (decision.action === 'wait_restarting') {
          for (let i = 0; i < 18; i += 1) {
            await new Promise((r) => setTimeout(r, 140));
            if (!(await isPortOpen(port))) break;
          }
        } else if (decision.action === 'recycle') {
          if (isCodeDirMutating(CODE_ROOT)) return port;
          await recycleRunningBridge({
            port,
            dataDir: curDir,
            consoleToken: tok,
            isPortOpenFn: (p) => isPortOpen(p),
          });
          hasClaimedCurrentBridge = false;
        }
      }
    } else if (verInfo?.ok && verInfo.codeFingerprint && diskFp && verInfo.codeFingerprint !== diskFp) {
      if (isCodeDirMutating(CODE_ROOT)) return port;
      await recycleRunningBridge({
        port,
        dataDir: curDir,
        consoleToken: tok,
        isPortOpenFn: (p) => isPortOpen(p),
      });
      hasClaimedCurrentBridge = false;
    }
    if (IS_MAIN_CONSOLE_MCP) initialMcpBootReconciled = true;
    if (await isPortOpen(port)) {
      if (IS_MAIN_CONSOLE_MCP && !isConsoleDiskDrifted()) {
        const claimed = await claimBridgeOwner({
          port,
          consoleToken: readConsoleToken(),
          kind: 'mcp-console',
          pid: process.pid,
          ppid: process.ppid,
          codeRoot: CODE_ROOT,
        });
        hasClaimedCurrentBridge = Boolean(claimed?.ok);
      }
      return port;
    }
  }
}
/**
 * 确保本地桥接主进程 (src/bridge.js) 已在后台运行，并在插件/MCP 服务重载时协同完成单次桥接热重启。
 */
export async function ensureBridgeRunning({ reloadOnOwnerChange = false } = {}) {
  const port = getBridgePort();
  if (isChildCliConsoleMcp()) return port;
  const mayOwnBridge = IS_MAIN_CONSOLE_MCP || reloadOnOwnerChange;
  const shouldReconcileOwner = reloadOnOwnerChange || (IS_MAIN_CONSOLE_MCP && !initialMcpBootReconciled);
  if (!shouldReconcileOwner && initialMcpBootReconciled && (await isPortOpen(port))) {
    if (IS_MAIN_CONSOLE_MCP && !hasClaimedCurrentBridge && !isConsoleDiskDrifted()) {
      hasClaimedCurrentBridge = true;
      void claimBridgeOwner({
        port,
        consoleToken: readConsoleToken(),
        kind: 'mcp-console',
        pid: process.pid,
        ppid: process.ppid,
        codeRoot: CODE_ROOT,
      }).catch(() => {
        hasClaimedCurrentBridge = false;
      });
    }
    return port;
  }
  if (!mayOwnBridge && (await isPortOpen(port))) {
    const tok = readConsoleToken();
    const diskFp = computeBridgeCodeFingerprint(CODE_ROOT);
    const verInfo = await probeBridgeVersionInfo({ port, consoleToken: tok, timeoutMs: 900 });
    if (!verInfo?.ok || !verInfo?.codeFingerprint || !diskFp || verInfo.codeFingerprint === diskFp) {
      return port;
    }
  }
  if (spawnInFlight) return spawnInFlight;
  if (isCodeDirMutating(CODE_ROOT)) return port;
  spawnInFlight = (async () => {
    try {
      const curDir = resolveDataDir();
      const stateDir = path.join(curDir, 'state');
      let guardian = readLiveSidecarGuardian(stateDir);
      if (guardian.alive && (!(await isPortOpen(port)) || Date.now() - Number(guardian.startedAt || 0) < 5500)) {
        for (let i = 0; i < 18; i += 1) {
          if (await isPortOpen(port)) {
            const v = await probeBridgeVersionInfo({
              port,
              consoleToken: readConsoleToken(),
              timeoutMs: 900,
            });
            if (v?.ok && v?.ownerState?.ownerKind === 'sidecar' && Number(v?.ownerState?.ownerPid) === guardian.pid) {
              break;
            }
          }
          await new Promise((r) => setTimeout(r, 160));
          guardian = readLiveSidecarGuardian(stateDir);
          if (!guardian.alive) break;
        }
      }
      const existing = await reconcileExistingBridge(port, curDir, stateDir, shouldReconcileOwner);
      if (existing !== undefined) return existing;
      if (isCodeDirMutating(CODE_ROOT)) return port;
      if (IS_MAIN_CONSOLE_MCP) initialMcpBootReconciled = true;
      guardian = readLiveSidecarGuardian(stateDir);
      if (guardian.alive) {
        for (let i = 0; i < 20; i += 1) {
          await new Promise((r) => setTimeout(r, 160));
          if (await isPortOpen(port)) {
            if (IS_MAIN_CONSOLE_MCP && !isConsoleDiskDrifted()) {
              const claimed = await claimBridgeOwner({
                port,
                consoleToken: readConsoleToken(),
                kind: 'mcp-console',
                pid: process.pid,
                ppid: process.ppid,
                codeRoot: CODE_ROOT,
              });
              hasClaimedCurrentBridge = Boolean(claimed?.ok);
            }
            return port;
          }
        }
      }
      if (isCodeDirMutating(CODE_ROOT)) return port;
      const bridgeScript = path.join(CODE_ROOT, 'src', 'bridge.js');
      const nodeRuntime = resolveNodeRuntimeExecutable();
      const claimAsMcpOwner = mayOwnBridge && !isConsoleDiskDrifted();
      const child = spawn(nodeRuntime.command, [bridgeScript], {
        cwd: curDir,
        env: {
          ...process.env,
          ...nodeRuntime.env,
          QQ_CAT_DATA_DIR: curDir,
          ...(claimAsMcpOwner
            ? {
                QQ_CAT_OWNER_KIND: 'mcp-console',
                QQ_CAT_OWNER_PID: String(process.pid),
                QQ_CAT_OWNER_PPID: String(process.ppid || 0),
                QQ_CAT_MCP_CONSOLE_PID: String(process.pid),
                QQ_CAT_MCP_CONSOLE_PPID: String(process.ppid || 0),
              }
            : {}),
        },
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      hasClaimedCurrentBridge = claimAsMcpOwner;
      for (let i = 0; i < 25; i += 1) {
        await new Promise((r) => setTimeout(r, 160));
        if (await isPortOpen(port)) return port;
      }
      return port;
    } finally {
      spawnInFlight = null;
    }
  })();
  return spawnInFlight;
}
/**
 * 将 @modelcontextprotocol/ext-apps 官方自包含 bundle 转换为同步经典 <script> IIFE，
 * 避免模块异步加载时序竞争，并完美兼容默认 `default-src 'none'` 内联脚本 CSP。
 */
export function getExtAppsInlineIife() {
  if (cachedExtAppsIife) return cachedExtAppsIife;
  const bundlePath = require.resolve('@modelcontextprotocol/ext-apps/app-with-deps');
  const rawCode = fs.readFileSync(bundlePath, 'utf8');
  const exportMatch = rawCode.match(/export\s*\{([^}]+)\}\s*;?\s*$/);
  if (!exportMatch) {
    throw new Error('Unexpected @modelcontextprotocol/ext-apps/app-with-deps export footer');
  }
  const mappings = exportMatch[1].split(',').map((item) => {
    const parts = item.trim().split(/\s+as\s+/);
    return parts.length === 2 ? `${JSON.stringify(parts[1].trim())}:${parts[0].trim()}` : `${JSON.stringify(parts[0].trim())}:${parts[0].trim()}`;
  });
  const body = compactJsPreservingTemplates(rawCode.slice(0, exportMatch.index), {
    tightOperators: true,
  }).replace(/<\/script/gi, '<\\/script');
  cachedExtAppsIife = `(function(){${body}\nglobalThis.__MCP_EXT_APPS__={${mappings.join(',')}};})();`;
  return cachedExtAppsIife;
}
let cachedMcpHtmlKey = '';
let cachedMcpHtmlBody = '';
/**
 * 构建自包含的 MCP App 单文件 HTML（动态读取最新 public/console.html 并注入 JSON-RPC 桥接层；按 UI 哈希 + 端口缓存）。
 */
export function buildMcpConsoleHtml() {
  const port = getBridgePort();
  const pluginVer = getPluginVersion();
  const uiHash = getConsoleUiHash();
  const cacheKey = `${uiHash}:${pluginVer}:${port}`;
  if (cachedMcpHtmlBody && cachedMcpHtmlKey === cacheKey) {
    return cachedMcpHtmlBody;
  }
  // Do not embed credential entry controls or their scripts in the MCP app.
  const rawHtml = readConsoleHtmlCached(CODE_ROOT).replace(/<!-- local-console -->[\s\S]*?<!-- \/local-console -->/g, '');
  const extAppsIife = getExtAppsInlineIife();
  const adapterScript = `
(function () {
  window.__CAT_MCP_APP__ = true;
  window.__BOOT_UI_HASH__ = ${JSON.stringify(uiHash)};
  window.__BOOT_PLUGIN_VERSION__ = ${JSON.stringify(pluginVer)};
  window.__CAT_SIDECAR__ = { embedded: true, mcpApp: true, consoleToken: 'mcp-app-managed', bridgePort: ${port} };

${lifecycleScript}  var BRIDGE_PORT = ${port};
  var CONNECT_TIMEOUT_MS = 4000;
  var OPEN_BROWSER_TIMEOUT_MS = 3000;

${connectionScript(pluginVer)}${resultScript}  // 严格遵守 Antigravity MCP App 单视图最多 4 个在途 serverTool 调用的限制（常规请求限流并发数为 2，为 api/status 预留 2 个高优探活槽位且不复用超时在途旧 Promise）
  var MAX_CONCURRENT = 2;
  var MAX_STATUS_CONCURRENT = 2;
  var MAX_TOTAL_INFLIGHT = 4;
  var inFlight = 0;
  var statusInFlight = 0;
  var queue = [];

  function isStatusProbeTask(task) {
    var m = String((task && task.args && task.args.method) || 'GET').toUpperCase();
    if (m !== 'GET') return false;
    var p = String((task && task.args && task.args.path) || '');
    while (p.charAt(0) === '/') p = p.slice(1);
    return p === 'api/status';
  }

  function isLowPriorityMediaTask(task) {
    var m = String((task && task.args && task.args.method) || 'GET').toUpperCase();
    if (m !== 'GET') return false;
    var p = String((task && task.args && task.args.path) || '');
    while (p.charAt(0) === '/') p = p.slice(1);
    return p.indexOf('api/memory-v2/avatar') === 0
      || p.indexOf('api/stickers/image') === 0
      || (p.indexOf('api/ui-prefs/wallpaper/media') === 0 && p.indexOf('slot=preview') !== -1);
  }

${queueScript}${browserScript}${reloadScript}})();`;
  const sdk = '<script>if(!window.__MCP_EXT_APPS__){' + String(extAppsIife).replace(/<\/script/gi, '<\\/script') + '}</script>';
  const adapter = '<script>' + compactJsPreservingTemplates(adapterScript).replace(/<\/script/gi, '<\\/script') + '</script>';
  let outHtml = deduplicateInlineSvgIcons(inlineConsoleStyles(compactHtmlPreservingBlocks(rawHtml), CODE_ROOT)).replace(
    '<head>',
    () => '<head>' + sdk + adapter,
  );
  outHtml = packConsoleSections(outHtml);
  // 将连续的 /views/*.js 合并包裹进单个经典 IIFE 作用域，避免 document.open/write 原地热重载时复用的 Window 全局词法环境报顶层 let/const 重复声明 SyntaxError。
  outHtml = outHtml.replace(/(?:<script\s+src="\/views\/[a-z0-9-]+\.js(?:\?[^"]*)?"(?:\s+defer)?\s*><\/script>\s*)+/gi, (block) => {
    const chunks = [];
    const tagRe = /<script\s+src="\/views\/([a-z0-9-]+\.js)(?:\?[^"]*)?"(?:\s+defer)?\s*><\/script>/gi;
    let m;
    while ((m = tagRe.exec(block)) !== null) {
      const fileName = m[1];
      const rawViewSrc = fs.readFileSync(path.join(CODE_ROOT, 'public', 'views', fileName), 'utf8');
      const viewSrc = fileName === 'market-developer.js' ? packDeveloperKitJson(rawViewSrc) : rawViewSrc;
      chunks.push(compactJsPreservingTemplates(viewSrc, { tightOperators: true }).replace(/<\/script/gi, '<\\/script'));
    }
    if (!chunks.length) return '';
    const inflateSections =
      'if(typeof window.__catTinyInflate==="function"){document.querySelectorAll("[data-mcp-html]").forEach(function(el){try{var b=Uint8Array.from(atob(el.dataset.mcpHtml),function(c){return c.charCodeAt(0);});el.innerHTML=new TextDecoder().decode(window.__catTinyInflate(b,new Uint8Array(Number(el.dataset.mcpSize))));delete el.dataset.mcpHtml;delete el.dataset.mcpSize;}catch(_){console.warn("Failed to restore console section",el.id)}});}';
    const postBoot = [
      '["is-light","is-dark"].forEach(function(c){var s=document.querySelector("img.feedback-qr-img."+c+":not([data-cat-qr-copy])");if(!s)return;document.querySelectorAll(\'img[data-cat-qr-copy="\'+c+\'"]\').forEach(function(t){t.src=s.src;t.removeAttribute("data-cat-qr-copy");});});',
      'if (typeof showConsoleToast === "function") window.showConsoleToast = showConsoleToast;',
      'window.__catMcpGetCurrentPage = function () { return typeof currentConsolePage === "string" ? currentConsolePage : ""; };',
      'if (window.__catMcpRestorePage && typeof setConsolePage === "function") { var __rp = window.__catMcpRestorePage; window.__catMcpRestorePage = ""; if (typeof obAutoRedirectDone !== "undefined") obAutoRedirectDone = true; setConsolePage(__rp, { updateHash: false }); }',
    ].join('\n');
    return `<script>\n(function () {\n${inflateSections}\n${chunks.join('\n;\n')}\n;\n${postBoot}\n})();\n</script>\n`;
  });
  try {
    const avatarBuf = fs.readFileSync(path.join(CODE_ROOT, 'assets', 'author-avatar.jpg'));
    const dataUri = `data:image/jpeg;base64,${avatarBuf.toString('base64')}`;
    outHtml = outHtml.replace(/\/author-avatar\.jpg(?:\?[^"'\s)]*)?/g, dataUri);
  } catch (cause) {
    fallbackChannel.publish('mcp-console-app:lookup:buildMcpConsoleHtml.readFileSync', cause);
  }
  // 反馈交流群二维码改由 /api/console/asset?name=feedback-qr-light|feedback-qr-dark 按需懒加载，节省 ~84 KB 首屏内联体积
  const placeholderSvg = 'data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27/%3E';
  outHtml = outHtml.replace(/src="\/feedback-qq-qr-light\.jpg(?:\?[^"]*)?"/g, `src="${placeholderSvg}" data-cat-lazy-asset="feedback-qr-light"`);
  outHtml = outHtml.replace(/src="\/feedback-qq-qr\.jpg(?:\?[^"]*)?"/g, `src="${placeholderSvg}" data-cat-lazy-asset="feedback-qr-dark"`);
  cachedMcpHtmlKey = cacheKey;
  cachedMcpHtmlBody = outHtml;
  return outHtml;
}
function getBridgeProxyTimeoutMs(cleanPath) {
  if (cleanPath.startsWith('api/system/update-apply')) return 300_000;
  if (cleanPath.startsWith('api/system/update-check') || cleanPath.includes('codex-generate-image')) return 120_000;
  return 30_000;
}
export function normalizeBridgeProxyPath(reqPath) {
  const raw = String(reqPath || '');
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) {
    return { ok: false, status: 403, error: 'Forbidden path' };
  }
  const trimmedRaw = raw.trim();
  if (trimmedRaw.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(trimmedRaw)) {
    return { ok: false, status: 403, error: 'Forbidden path' };
  }
  const stripped = trimmedRaw.replace(/^\/+/, '');
  let parsed;
  try {
    parsed = new URL(`/${stripped}`, 'http://127.0.0.1');
  } catch {
    return { ok: false, status: 403, error: 'Forbidden path' };
  }
  if (parsed.origin !== 'http://127.0.0.1') {
    return { ok: false, status: 403, error: 'Forbidden path' };
  }
  const normPath = parsed.pathname.toLowerCase();
  if (normPath === '/onebot' || normPath.startsWith('/onebot/') || /^\/+api\/novelai\//.test(normPath)) {
    return { ok: false, status: 403, error: 'Forbidden path' };
  }
  return { ok: true, cleanPath: parsed.pathname.replace(/^\/+/, '') + parsed.search };
}
export async function forwardToLocalBridgeLatest(opts) {
  try {
    const hotMod = await loadHotDiskSelfModule();
    if (hotMod && typeof hotMod.forwardToLocalBridge === 'function') {
      return await hotMod.forwardToLocalBridge(opts);
    }
  } catch (cause) {
    fallbackChannel.publish('mcp-console-app:lookup:forwardToLocalBridgeLatest.loadHotDiskSelfModule', cause);
  }
  return forwardToLocalBridge(opts);
}
export async function forwardToLocalBridge({ reqPath, method = 'GET', rawBody }) {
  const port = await ensureBridgeRunning();
  const token = readConsoleToken();
  const norm = normalizeBridgeProxyPath(reqPath);
  if (!norm.ok) {
    return {
      ok: false,
      status: norm.status || 403,
      json: { ok: false, error: norm.error || 'Forbidden path' },
    };
  }
  const { cleanPath } = norm;
  const url = `http://127.0.0.1:${port}/${cleanPath}`;
  const upperMethod = String(method || 'GET').toUpperCase();
  const headers = {};
  if (token) headers['x-console-token'] = token;
  if (upperMethod !== 'GET' && upperMethod !== 'HEAD') {
    headers['content-type'] = 'application/json';
  }
  try {
    const res = await fetch(url, {
      method: upperMethod,
      headers,
      ...(upperMethod !== 'GET' && upperMethod !== 'HEAD' && rawBody !== undefined ? { body: rawBody } : {}),
      signal: AbortSignal.timeout(getBridgeProxyTimeoutMs(cleanPath)),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { ok: res.ok, raw: text };
    }
    if (cleanPath.startsWith('api/restart') || cleanPath.startsWith('api/system/update-apply')) {
      hasClaimedCurrentBridge = false;
    }
    return {
      ok: res.ok,
      status: res.status,
      json,
    };
  } catch (err) {
    hasClaimedCurrentBridge = false;
    return {
      ok: false,
      status: 502,
      json: {
        ok: false,
        error: `连接本地哈基米桥接服务 (127.0.0.1:${port}) 失败: ${err?.message || err}`,
      },
    };
  }
}
export async function openExternalBrowserConsole({ clientHandlesOpen = false } = {}) {
  const port = await ensureBridgeRunning();
  // 优先直接委托正在运行的桥接进程以它内存中的真实 consoleToken 打开浏览器，100% 杜绝多目录令牌不一致！
  if (!clientHandlesOpen) {
    const bridgeOpen = await forwardToLocalBridge({
      reqPath: 'api/open-browser',
      method: 'POST',
      rawBody: '{}',
    });
    const opened = bridgeOpen?.json;
    if (bridgeOpen && bridgeOpen.ok && opened?.ok) {
      return { ...opened, openedByServer: true };
    }
  }
  const token = readConsoleToken();
  const url = token ? `http://127.0.0.1:${port}/?token=${encodeURIComponent(token)}` : `http://127.0.0.1:${port}/`;
  if (!clientHandlesOpen) {
    launchSystemBrowserUrl(url);
    return { ok: true, port, url, openedByServer: true };
  }
  return { ok: true, port, url, openedByServer: false };
}
let uiHashStatSig = '';
let uiHashCachedVal = '';
let uiHashLastCheckedAt = 0;
const UI_HASH_STAT_TTL_MS = 1500;
export function getConsoleUiHash({ force = false } = {}) {
  const now = Date.now();
  if (!force && uiHashCachedVal && now - uiHashLastCheckedAt < UI_HASH_STAT_TTL_MS) {
    return uiHashCachedVal;
  }
  try {
    const trackedFiles = [path.join(CODE_ROOT, 'public', 'console.html')];
    const mcpAppPath = path.join(CODE_ROOT, 'src', 'mcp-console-app.js');
    if (fs.existsSync(mcpAppPath)) trackedFiles.push(mcpAppPath);
    const partialsDir = path.join(CODE_ROOT, 'public', 'partials');
    if (fs.existsSync(partialsDir)) {
      for (const name of fs
        .readdirSync(partialsDir)
        .filter((f) => f.endsWith('.html'))
        .sort()) {
        trackedFiles.push(path.join(partialsDir, name));
      }
    }
    const stylesDir = path.join(CODE_ROOT, 'public', 'styles');
    if (fs.existsSync(stylesDir)) {
      for (const name of fs
        .readdirSync(stylesDir)
        .filter((f) => f.endsWith('.css'))
        .sort()) {
        trackedFiles.push(path.join(stylesDir, name));
      }
    }
    const viewsDir = path.join(CODE_ROOT, 'public', 'views');
    if (fs.existsSync(viewsDir)) {
      for (const name of fs
        .readdirSync(viewsDir)
        .filter((f) => f.endsWith('.js'))
        .sort()) {
        trackedFiles.push(path.join(viewsDir, name));
      }
    }
    const sigParts = [];
    for (const fp of trackedFiles) {
      const st = fs.statSync(fp);
      sigParts.push(`${fp}:${st.mtimeMs}:${st.size}`);
    }
    const nextSig = sigParts.join('|');
    uiHashLastCheckedAt = now;
    if (uiHashCachedVal && nextSig === uiHashStatSig) {
      return uiHashCachedVal;
    }
    const h = crypto.createHash('sha256');
    for (const fp of trackedFiles) {
      h.update(fs.readFileSync(fp));
    }
    const digest = h.digest('hex').slice(0, 8);
    uiHashStatSig = nextSig;
    uiHashCachedVal = digest;
    return digest;
  } catch {
    return 'v1';
  }
}
export function createConsoleMcpServer() {
  let avatarIcons = undefined;
  try {
    const jpgBuf = fs.readFileSync(path.join(CODE_ROOT, 'assets', 'author-avatar.jpg'));
    avatarIcons = [
      {
        src: `data:image/jpeg;base64,${jpgBuf.toString('base64')}`,
        mimeType: 'image/jpeg',
        sizes: ['128x128'],
      },
    ];
  } catch (cause) {
    fallbackChannel.publish('mcp-console-app:lookup:createConsoleMcpServer.readFileSync', cause);
  }
  const uiHash = getConsoleUiHash();
  const server = new McpServer({
    name: 'agy-hakimipara-console',
    version: getPluginVersion(),
    ...(avatarIcons ? { icons: avatarIcons } : {}),
  });
  const actions = {
    withTrackedRpc,
    buildLatestMcpConsoleHtml,
    forwardToLocalBridgeLatest,
    guardMcpProxyToolPayload,
    openExternalBrowserConsole,
  };
  registerConsoleResources(server, uiHash, actions);
  registerConsoleEntry(server, actions);
  server.registerTool(
    'qq_cat_get_console_html',
    {
      title: 'Get Latest Embedded Console HTML',
      description: 'Internal app-only helper to fetch the latest compiled console HTML for in-place UI hot reload.',
      inputSchema: z.object({}),
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    withTrackedRpc(async () => {
      const html = await buildLatestMcpConsoleHtml();
      const res = {
        ok: true,
        uiHash: getConsoleUiHash(),
        version: getPluginVersion(),
        html,
      };
      const serialized = JSON.stringify(res);
      return {
        content: [
          {
            type: 'text',
            text:
              serialized.length > 65536
                ? JSON.stringify({
                    ok: true,
                    uiHash: res.uiHash,
                    version: res.version,
                    _via: 'structuredContent',
                  })
                : serialized,
          },
        ],
        structuredContent: res,
      };
    }),
  );
  registerBrowserActions(server, actions);
  if (avatarIcons) {
    // SDK 1.x omits the tool icon when generating tools/list. Limit this adapter to that endpoint.
    const registry = server;
    registry.setToolRequestHandlers();
    const origListTools = registry.server._requestHandlers.get('tools/list');
    if (typeof origListTools === 'function') {
      registry.server._requestHandlers.set('tools/list', async (req, extra) => {
        const out = await origListTools(req, extra);
        if (out && Array.isArray(out.tools)) {
          for (const t of out.tools) {
            if (t && t.name === 'open_qq_cat_console') {
              t.icons = avatarIcons;
            }
          }
        }
        return out;
      });
    }
  }
  return server;
}
if (IS_MAIN_CONSOLE_MCP) {
  const server = createConsoleMcpServer();
  await server.connect(new StdioServerTransport());
  const exitOnStdioClose = () => process.exit(0);
  process.stdin?.on?.('end', exitOnStdioClose);
  process.stdin?.on?.('close', exitOnStdioClose);
}
if (IS_MAIN_CONSOLE_MCP && !isChildCliConsoleMcp()) {
  // 客户端启动/重载插件时协同自检桥接：若由 Sidecar 刚完成重启则直接挂载，若为无 Sidecar / 仅 MCP 重载则自动热重启旧 bridge.js
  setTimeout(() => {
    void ensureBridgeRunning({ reloadOnOwnerChange: true }).catch((cause) =>
      fallbackChannel.publish('mcp-console-app:fallback:background.ensureBridgeRunning', cause),
    );
  }, 800).unref?.();
  // 版本漂移空闲自愈：在线热更新后，活跃面板先通过 buildLatestMcpConsoleHtml 热加载磁盘最新桥接代码，
  // 待面板关闭/切走或宿主旧管道静默 >= 12s 后主动触发宿主刷新并干净退出，杜绝老 PID 跨版本长期滞留。
  const driftWatchdog = createConsoleDriftWatchdog({
    onRecycle: async () => {
      try {
        const { discoverClientLanguageServer, callClientLsRpc } = await import('./client-ls-runner.js');
        const ep = await discoverClientLanguageServer({ force: true, fetchImpl: fetch });
        if (ep) {
          await callClientLsRpc(ep, 'exa.language_server_pb.LanguageServerService/RefreshMcpServers', { serverName: 'agy-hakimipara_console' }, 1500, fetch);
        }
      } catch (cause) {
        fallbackChannel.publish('mcp-console-app:fallback:onRecycle.discoverClientLanguageServer', cause);
      }
      setTimeout(() => process.exit(0), 200).unref?.();
    },
  });
  setInterval(() => {
    void driftWatchdog.check().catch((cause) => fallbackChannel.publish('mcp-console-app:fallback:background.check', cause));
  }, 4000).unref?.();
}
