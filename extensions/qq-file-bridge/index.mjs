import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveRuntimeConfig } from './mcp/onebot-client.mjs';

const EXTENSION_META = {
  id: 'qq-file-bridge',
  name: 'QQ 文件桥 · 双向收发',
  version: '0.3.1',
  description:
    '通用 OneBot v11 QQ 文件双向收发扩展，兼容 NapCat / LLOneBot / Lagrange / OpenQQ / SnowLuma 等任意标准 OneBot v11 正向 HTTP 后端，内置零依赖自包含 MCP 服务、0-Token 斜杠命令与控制台内嵌沙箱面板。',
  module: 'channels',
  capsuleId: 'qq-file-bridge',
  capsuleLabel: 'QQ 文件桥',
  tags: ['QQ文件', 'OneBot', 'NapCat', 'LLOneBot', 'Lagrange', 'MCP'],
  author: 'HAKIMI☆PARA Community',
  license: 'MIT',
  homepage: 'https://github.com/LeisureLake/agy-hakimipara',
  api: 1,
  capabilities: ['filesystem', 'network', 'onebot', 'external-mcp'],
};

const DEFAULT_TOKEN_ENV_NAME = 'QQ_FILE_BRIDGE_ONEBOT_TOKEN';
const FILE_TOPIC_RE =
  /(?:发个?文件|传个?文件|发给我|收文件|下载文件|群文件|qq文件|file.?bridge|qq_send_file|qq_download_file|qq_list_recent_files|上传文件|发附件)/i;

function resolveExtensionRoot(extensionDir = '') {
  if (extensionDir && fs.existsSync(extensionDir)) {
    return path.resolve(extensionDir);
  }
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(moduleDir.replace(/[\\/]\.hakimi-cache[\\/][^\\/]+$/, ''));
}

function resolveBaseDirs(extensionDir = '') {
  const extRoot = resolveExtensionRoot(extensionDir);
  const fallbackHome = os.homedir();
  let realHomeDir = fallbackHome;
  let geminiDir = path.join(fallbackHome, '.gemini');
  let hakimiparaDataDir = path.join(geminiDir, 'agy-hakimipara');

  const parentDir = path.dirname(extRoot);
  if (path.basename(parentDir).toLowerCase() === 'extensions') {
    const candidateHakimiDir = path.dirname(parentDir);
    if (fs.existsSync(path.join(candidateHakimiDir, 'config.json'))) {
      hakimiparaDataDir = candidateHakimiDir;
      const candidateGemini = path.dirname(candidateHakimiDir);
      if (path.basename(candidateGemini).toLowerCase() === '.gemini') {
        geminiDir = candidateGemini;
        realHomeDir = path.dirname(candidateGemini);
      }
    }
  }

  return {
    extRoot,
    realHomeDir,
    geminiDir,
    hakimiparaDataDir,
    hakimiparaConfigPath: path.join(hakimiparaDataDir, 'config.json'),
    userConfigPath: path.join(geminiDir, 'qq-file-bridge', 'config.json'),
    defaultDownloadsDir: path.join(geminiDir, 'qq-file-bridge', 'downloads'),
  };
}

function expandHomeDir(raw, homeDir = os.homedir()) {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (value === '~') return homeDir;
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(homeDir, value.slice(2));
  }
  return path.resolve(value);
}

function collapseHomeDir(absPath, homeDir = os.homedir()) {
  const clean = String(absPath || '').trim();
  if (!clean) return '';
  if (clean === homeDir) return '~';
  if (clean.startsWith(`${homeDir}${path.sep}`)) {
    return `~/${clean.slice(homeDir.length + 1).replace(/\\/g, '/')}`;
  }
  return clean;
}

function normalizeUrl(raw) {
  return String(raw || '').trim().replace(/\/+$/, '');
}

function isAllowedLoopbackHttpUrl(rawUrl) {
  const clean = normalizeUrl(rawUrl);
  if (!clean) return false;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

function normalizeQQId(val) {
  const str = String(val ?? '').trim();
  return /^\d{5,15}$/.test(str) ? str : '';
}

function clampMaxFileMb(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 50;
  return Math.max(1, Math.min(200, Math.floor(n)));
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '未知大小';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function redactSecret(text, secret) {
  const msg = String(text || '');
  if (secret && secret.length >= 4) {
    return msg.split(secret).join('[REDACTED]');
  }
  return msg;
}

function resolveBundledMcpDir(extensionDir = '') {
  if (extensionDir) {
    const candidate = path.join(extensionDir, 'mcp');
    if (fs.existsSync(path.join(candidate, 'mcp-server.mjs'))) {
      return candidate;
    }
  }
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const cleanDir = moduleDir.replace(/[\\/]\.hakimi-cache[\\/][^\\/]+$/, '');
  const candidate = path.join(cleanDir, 'mcp');
  if (fs.existsSync(path.join(candidate, 'mcp-server.mjs'))) {
    return candidate;
  }
  return path.join(moduleDir, 'mcp');
}

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function buildRuntimeOverrides(config = {}, baseDirs = {}) {
  const overrides = {
    homeDir: baseDirs.realHomeDir || os.homedir(),
    userConfigPath: baseDirs.userConfigPath,
    hakimiparaConfigPath: baseDirs.hakimiparaConfigPath,
  };
  const explicitUrl = normalizeUrl(config?.onebotHttpUrl || config?.napcatHttpUrl || '');
  if (explicitUrl) {
    overrides.onebotHttpUrl = explicitUrl;
  }
  const tokenEnv = String(config?.onebotTokenEnv || config?.napcatTokenEnv || '').trim();
  if (tokenEnv) {
    overrides.onebotTokenEnv = tokenEnv;
  }
  const tokenFile = String(config?.onebotTokenFile || config?.napcatTokenFile || '').trim();
  if (tokenFile) {
    overrides.onebotTokenFile = tokenFile;
  }
  const configDir = String(config?.onebotConfigDir || config?.napcatConfigDir || '').trim();
  if (configDir) {
    overrides.onebotConfigDir = configDir;
  }
  const ownerQQ = normalizeQQId(config?.ownerQQ);
  if (ownerQQ) {
    overrides.ownerQQ = ownerQQ;
  }
  if (config?.maxFileMb !== undefined && config?.maxFileMb !== null && config?.maxFileMb !== '') {
    overrides.maxFileBytes = clampMaxFileMb(config.maxFileMb) * 1024 * 1024;
  }
  const downloadsDir = String(config?.downloadsDir || '').trim();
  if (downloadsDir) {
    overrides.downloadsDir = downloadsDir;
  }
  return overrides;
}

function listRecentDownloadedFiles(downloadsDir, limit = 12) {
  const items = [];
  if (!downloadsDir || !fs.existsSync(downloadsDir)) return items;
  try {
    const entries = fs.readdirSync(downloadsDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile() || ent.name.startsWith('.')) continue;
      const full = path.join(downloadsDir, ent.name);
      try {
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        items.push({
          name: ent.name,
          sizeBytes: st.size,
          sizeLabel: formatBytes(st.size),
          mtimeMs: Math.round(st.mtimeMs),
          mtimeIso: new Date(st.mtimeMs).toISOString(),
        });
      } catch {
        // Skip unreadable entry
      }
    }
  } catch {
    return [];
  }
  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return items.slice(0, Math.max(1, Math.min(30, limit)));
}

function inspectEnvironment({ config = {}, extensionDir = '' } = {}) {
  const baseDirs = resolveBaseDirs(extensionDir);
  const bundledMcpDir = resolveBundledMcpDir(extensionDir);
  const mcpServerPath = path.join(bundledMcpDir, 'mcp-server.mjs');
  const onebotClientPath = path.join(bundledMcpDir, 'onebot-client.mjs');
  const fileOpsPath = path.join(bundledMcpDir, 'file-ops.mjs');
  const bundledReady =
    fs.existsSync(mcpServerPath) &&
    fs.existsSync(onebotClientPath) &&
    fs.existsSync(fileOpsPath);

  const userCfg = readJsonSafe(baseDirs.userConfigPath);
  const runtime = resolveRuntimeConfig(buildRuntimeOverrides(config, baseDirs));

  const onebotHttpUrl = normalizeUrl(runtime.onebotUrl);
  const onebotUrlValid = isAllowedLoopbackHttpUrl(onebotHttpUrl);
  const tokenEnvName =
    String(
      config?.onebotTokenEnv || config?.napcatTokenEnv || DEFAULT_TOKEN_ENV_NAME,
    ).trim() || DEFAULT_TOKEN_ENV_NAME;
  const tokenFilePath = expandHomeDir(
    config?.onebotTokenFile ||
      config?.napcatTokenFile ||
      userCfg?.onebotTokenFile ||
      userCfg?.napcatTokenFile ||
      '',
    baseDirs.realHomeDir,
  );
  const tokenFileExists = Boolean(tokenFilePath && fs.existsSync(tokenFilePath));
  const onebotConfigDir = expandHomeDir(
    config?.onebotConfigDir ||
      config?.napcatConfigDir ||
      userCfg?.onebotConfigDir ||
      userCfg?.napcatConfigDir ||
      '',
    baseDirs.realHomeDir,
  );
  const onebotConfigDirExists = Boolean(onebotConfigDir && fs.existsSync(onebotConfigDir));
  const maxFileMb = clampMaxFileMb(
    config?.maxFileMb ?? Math.round((runtime.maxFileBytes || 50 * 1024 * 1024) / (1024 * 1024)),
  );
  const downloadsDir = runtime.downloadsDir || baseDirs.defaultDownloadsDir;
  const recentDownloads = listRecentDownloadedFiles(downloadsDir, 10);

  return {
    bundledMcpDir,
    mcpServerPath,
    bundledReady,
    realHomeDir: baseDirs.realHomeDir,
    hakimiparaConfigPath: baseDirs.hakimiparaConfigPath,
    userConfigPath: baseDirs.userConfigPath,
    defaultDownloadsDir: baseDirs.defaultDownloadsDir,
    userConfigDisplay: collapseHomeDir(baseDirs.userConfigPath, baseDirs.realHomeDir),
    userConfigExists: Boolean(userCfg),
    onebotHttpUrl,
    onebotSource: runtime.onebotSource,
    onebotUrlValid,
    tokenEnvName,
    tokenFilePath,
    tokenFileExists,
    hasResolvedToken: Boolean(runtime.onebotToken),
    tokenSource: runtime.tokenSource,
    onebotConfigDir,
    onebotConfigDirExists,
    ownerQQ: runtime.ownerQQ,
    ownerQQConfigured: Boolean(runtime.ownerQQ),
    maxFileMb,
    maxFileBytes: maxFileMb * 1024 * 1024,
    downloadsDir,
    downloadsDirDisplay: collapseHomeDir(downloadsDir, baseDirs.realHomeDir),
    downloadsCount: recentDownloads.length,
  };
}

function buildMcpSnippet(env) {
  const mcpEnv = {
    QQ_FILE_BRIDGE_ONEBOT_URL: env.onebotHttpUrl || 'http://127.0.0.1:3000',
    QQ_FILE_BRIDGE_MAX_BYTES: String(env.maxFileBytes),
  };
  if (env.tokenFilePath) {
    mcpEnv.QQ_FILE_BRIDGE_ONEBOT_TOKEN_FILE = env.tokenFilePath;
  } else {
    mcpEnv[env.tokenEnvName] = '<若 OneBot HTTP 开启了 Token，请替换为本机 Token；无 Token 可删除此行>';
  }
  if (env.onebotConfigDir) {
    mcpEnv.QQ_FILE_BRIDGE_ONEBOT_CONFIG_DIR = env.onebotConfigDir;
  }
  if (env.downloadsDir && env.downloadsDir !== env.defaultDownloadsDir) {
    mcpEnv.QQ_FILE_BRIDGE_DOWNLOADS_DIR = env.downloadsDir;
  }

  return {
    mcpServers: {
      'qq-file-bridge': {
        command: 'node',
        args: [env.mcpServerPath],
        env: mcpEnv,
      },
    },
  };
}

async function callOneBotEndpoint(env, config, endpoint, body = {}, timeoutMs = 8_000) {
  if (!env.onebotHttpUrl) {
    return {
      ok: false,
      error:
        '未自动发现本机 OneBot v11 HTTP 地址，请启用正向 HTTP Server 或在插件设置中填写回环地址（例如 http://127.0.0.1:3000）',
    };
  }
  if (!env.onebotUrlValid) {
    return {
      ok: false,
      error: '基于安全策略，仅允许连接本机回环地址（127.0.0.1 / localhost / ::1）',
    };
  }

  const runtime = resolveRuntimeConfig(buildRuntimeOverrides(config, env));
  const token = runtime.onebotToken || '';
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  try {
    const resp = await fetch(`${env.onebotHttpUrl}/${endpoint.replace(/^\/+/, '')}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await resp.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    const latencyMs = Date.now() - startedAt;
    if (!resp.ok) {
      return {
        ok: false,
        httpStatus: resp.status,
        latencyMs,
        error: `OneBot HTTP 返回状态码 ${resp.status}（请检查端口或 Token 是否正确）`,
      };
    }
    if (
      payload &&
      (payload.status === 'failed' ||
        (typeof payload.retcode === 'number' && payload.retcode !== 0))
    ) {
      return {
        ok: false,
        retcode: payload.retcode,
        latencyMs,
        error: `OneBot ${endpoint} 返回失败：${redactSecret(payload.message || payload.wording || `retcode=${payload.retcode}`, token)}`,
      };
    }
    const data =
      payload && Object.prototype.hasOwnProperty.call(payload, 'data') ? payload.data : payload;
    return { ok: true, data, latencyMs };
  } catch (err) {
    const rawMsg = err?.name === 'AbortError' ? `连接超时 (${timeoutMs}ms)` : String(err?.message || err);
    return { ok: false, error: `无法连接本机 OneBot v11 HTTP：${redactSecret(rawMsg, token)}` };
  } finally {
    clearTimeout(timer);
  }
}

async function probeOneBotStatusAndVersion(env, config, timeoutMs = 8_000) {
  const [statusRes, versionRes] = await Promise.all([
    callOneBotEndpoint(env, config, 'get_status', {}, timeoutMs),
    callOneBotEndpoint(env, config, 'get_version_info', {}, timeoutMs).catch(() => ({ ok: false })),
  ]);
  const backend =
    versionRes?.ok && versionRes.data
      ? {
          appName: versionRes.data.app_name || '',
          appVersion: versionRes.data.app_version || '',
          protocolVersion: versionRes.data.protocol_version || '',
        }
      : null;
  const backendLabel = backend?.appName
    ? `${backend.appName}${backend.appVersion ? ` ${backend.appVersion}` : ''}`
    : 'OneBot v11';
  return { statusRes, backend, backendLabel };
}

function extractFilesFromMessages(messages, limit = 5) {
  const out = [];
  if (!Array.isArray(messages)) return out;
  for (let i = messages.length - 1; i >= 0 && out.length < limit; i -= 1) {
    const msg = messages[i];
    const segs = Array.isArray(msg?.message) ? msg.message : [];
    for (const seg of segs) {
      if (seg?.type !== 'file' || !seg.data) continue;
      const name = String(seg.data.file || seg.data.name || seg.data.file_name || '未命名文件').trim();
      const size = Number(seg.data.file_size ?? seg.data.size ?? -1);
      out.push({
        name: name.slice(0, 80),
        sizeLabel: size >= 0 ? formatBytes(size) : '未知大小',
        messageId: msg?.message_id ?? '',
      });
      if (out.length >= limit) break;
    }
  }
  return out;
}

function parseSessionTarget(sessionKey, fallbackOwnerQQ) {
  const raw = String(sessionKey || '').trim();
  const groupMatch = raw.match(/group[:_](\d{5,15})/i);
  if (groupMatch) return { chatType: 'group', targetId: groupMatch[1] };
  const privateMatch = raw.match(/(?:private|user|friend)[:_](\d{5,15})/i);
  if (privateMatch) return { chatType: 'private', targetId: privateMatch[1] };
  if (fallbackOwnerQQ) return { chatType: 'private', targetId: fallbackOwnerQQ };
  return { chatType: 'private', targetId: '' };
}

async function handleFilesSlashCommand(ctx) {
  const cfg = ctx?.config || {};
  if (cfg.enableSlashCommand === false) {
    return { handled: false };
  }

  const isConsoleTest =
    String(ctx?.sessionKey || '') === 'console:test' && String(ctx?.userId || '') === '0';
  const isPrivileged = Boolean(
    isConsoleTest ||
      ctx?.isOwner ||
      ctx?.isAdmin ||
      ctx?.isOwnerSession ||
      ctx?.role === 'owner' ||
      ctx?.role === 'admin',
  );
  if (cfg.slashOwnerOnly !== false && !isPrivileged) {
    return {
      handled: true,
      reply: '🔒 /files 命令当前仅限主人或管理员使用（0-Token 安全门控）。',
    };
  }

  const parts = Array.isArray(ctx?.argsList)
    ? ctx.argsList
    : String(ctx?.argsText || ctx?.args || '')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
  const sub = String(parts[0] || 'help').trim().toLowerCase();
  const env = inspectEnvironment({ config: cfg, extensionDir: ctx?.extensionDir || '' });

  if (sub === 'help' || sub === 'h' || sub === '?') {
    return {
      handled: true,
      reply: [
        `📁 QQ 文件桥 0-Token 命令帮助 (v${EXTENSION_META.version} · 通用 OneBot v11)`,
        '• /files status — 检测本机 OneBot v11 后端版本与 MCP 就绪状态',
        '• /files recent [数量] — 查看当前会话近期收到的文件（默认 5 条）',
        '• /files downloads — 查看本地下载暂存目录最近文件',
        '• /files help — 显示本帮助（也支持别名 /qqfile）',
      ].join('\n'),
    };
  }

  if (sub === 'downloads' || sub === 'dl' || sub === 'local') {
    const items = listRecentDownloadedFiles(env.downloadsDir, 8);
    if (items.length === 0) {
      return {
        handled: true,
        reply: `📂 下载暂存目录 (${env.downloadsDirDisplay}) 暂无已下载文件。`,
      };
    }
    const lines = items.map((it, idx) => `${idx + 1}. ${it.name} (${it.sizeLabel})`);
    return {
      handled: true,
      reply: `📂 最近下载文件（${env.downloadsDirDisplay}）：\n${lines.join('\n')}`,
    };
  }

  if (sub === 'status' || sub === 'ping') {
    const { statusRes, backendLabel } = await probeOneBotStatusAndVersion(env, cfg, 2_000);
    const onebotLine = statusRes.ok
      ? `✅ ${backendLabel} 在线 (online=${Boolean(statusRes.data?.online)}, good=${Boolean(statusRes.data?.good)}, ${statusRes.latencyMs}ms)`
      : `⚠️ 未连通 (${statusRes.error})`;
    return {
      handled: true,
      reply: [
        `📁 QQ 文件桥状态 (v${EXTENSION_META.version})`,
        `• 内置 MCP：${env.bundledReady ? '✅ 就绪' : '❌ 缺失'}`,
        `• OneBot 后端：${onebotLine}`,
        `• 地址来源：${env.onebotSource} · 鉴权来源：${env.tokenSource}`,
        `• 单文件上限：${env.maxFileMb} MB · 本地暂存：${env.downloadsCount} 个文件`,
      ].join('\n'),
    };
  }

  if (sub === 'recent' || sub === 'list') {
    const requested = Number(parts[1]);
    const limit = Number.isFinite(requested) ? Math.max(1, Math.min(10, Math.floor(requested))) : 5;
    const target = parseSessionTarget(ctx?.sessionKey, env.ownerQQ);
    if (!target.targetId) {
      return {
        handled: true,
        reply: '⚠️ 无法识别当前会话目标，请在插件设置中填写默认私聊目标 QQ 号后再试。',
      };
    }
    const endpoint =
      target.chatType === 'group' ? 'get_group_msg_history' : 'get_friend_msg_history';
    const body =
      target.chatType === 'group'
        ? { group_id: Number(target.targetId), count: 25 }
        : { user_id: Number(target.targetId), count: 25 };
    const res = await callOneBotEndpoint(env, cfg, endpoint, body, 2_200);
    if (!res.ok) {
      if (target.chatType === 'group') {
        const rootRes = await callOneBotEndpoint(
          env,
          cfg,
          'get_group_root_files',
          { group_id: Number(target.targetId), file_count: limit },
          2_200,
        );
        if (rootRes.ok && Array.isArray(rootRes.data?.files) && rootRes.data.files.length > 0) {
          const lines = rootRes.data.files
            .slice(0, limit)
            .map((rf, idx) => `${idx + 1}. ${rf.file_name || '未命名文件'} (${formatBytes(rf.file_size)})`);
          return {
            handled: true,
            reply: `📎 当前群根目录近期文件（后端不支持历史消息接口，已回退群文件列表）：\n${lines.join('\n')}`,
          };
        }
      }
      return {
        handled: true,
        reply: `⚠️ 当前 OneBot 后端查询近期文件失败：${res.error}（仍可通过 MCP 传入 file_id / message_id 直接下载）`,
      };
    }
    const messages = Array.isArray(res.data?.messages) ? res.data.messages : [];
    const files = extractFilesFromMessages(messages, limit);
    if (files.length === 0) {
      return { handled: true, reply: '📭 最近 25 条会话消息中未找到文件记录。' };
    }
    const lines = files.map((f, idx) => `${idx + 1}. ${f.name} (${f.sizeLabel})`);
    return {
      handled: true,
      reply: `📎 当前会话近期文件（共 ${files.length} 个）：\n${lines.join('\n')}`,
    };
  }

  return {
    handled: true,
    reply: `未知子命令「${sub}」。请使用 /files status、/files recent、/files downloads 或 /files help。`,
  };
}

function buildSandboxPanelHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>QQ 文件桥 · 通用 OneBot v11 控制台</title>
  <style>
    :root {
      color-scheme: dark light;
      --bg: #0f172a;
      --card: #1e293b;
      --card-border: #334155;
      --text: #f1f5f9;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --accent-bg: rgba(56, 189, 248, 0.14);
      --ok: #34d399;
      --ok-bg: rgba(52, 211, 153, 0.14);
      --warn: #fbbf24;
      --warn-bg: rgba(251, 191, 36, 0.14);
      --err: #f87171;
      --err-bg: rgba(248, 113, 113, 0.14);
      --code-bg: #020617;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #f8fafc;
        --card: #ffffff;
        --card-border: #e2e8f0;
        --text: #0f172a;
        --muted: #64748b;
        --accent: #0284c7;
        --accent-bg: rgba(2, 132, 199, 0.1);
        --ok: #059669;
        --ok-bg: rgba(5, 150, 105, 0.1);
        --warn: #d97706;
        --warn-bg: rgba(217, 119, 6, 0.12);
        --err: #dc2626;
        --err-bg: rgba(220, 38, 38, 0.1);
        --code-bg: #f1f5f9;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      font-size: 13px;
      line-height: 1.5;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
      flex-wrap: wrap;
    }
    .title-wrap { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .title { font-size: 16px; font-weight: 700; margin: 0; }
    .badge {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      background: var(--accent-bg);
      color: var(--accent);
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      background: var(--warn-bg);
      color: var(--warn);
    }
    .pill.ok { background: var(--ok-bg); color: var(--ok); }
    .pill.err { background: var(--err-bg); color: var(--err); }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
      gap: 10px;
      margin-bottom: 14px;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--card-border);
      border-radius: 10px;
      padding: 12px;
    }
    .stat-label { font-size: 11px; color: var(--muted); margin-bottom: 4px; }
    .stat-val { font-size: 13px; font-weight: 600; word-break: break-all; }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 14px;
    }
    button {
      border: 1px solid var(--card-border);
      background: var(--card);
      color: var(--text);
      border-radius: 8px;
      padding: 7px 12px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: opacity 0.15s ease;
    }
    button.primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #ffffff;
    }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    .banner {
      display: none;
      padding: 9px 12px;
      border-radius: 8px;
      margin-bottom: 12px;
      font-size: 12px;
    }
    .banner.show { display: block; }
    .banner.ok { background: var(--ok-bg); color: var(--ok); }
    .banner.err { background: var(--err-bg); color: var(--err); }
    .section-title {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 13px;
      font-weight: 700;
      margin: 0 0 8px 0;
    }
    pre {
      margin: 0;
      padding: 10px;
      border-radius: 8px;
      background: var(--code-bg);
      border: 1px solid var(--card-border);
      overflow-x: auto;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11.5px;
      max-height: 220px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }
    th, td {
      text-align: left;
      padding: 6px 8px;
      border-bottom: 1px solid var(--card-border);
    }
    th { color: var(--muted); font-weight: 600; font-size: 11px; }
    .empty { color: var(--muted); font-size: 12px; padding: 8px 0; }
    .two-col {
      display: grid;
      grid-template-columns: 1fr;
      gap: 12px;
    }
  </style>
</head>
<body>
  <div class="header">
    <div class="title-wrap">
      <h1 class="title">QQ 文件桥 · 双向收发控制台</h1>
      <span class="badge">v${EXTENSION_META.version} · 通用 OneBot v11 · 沙箱隔离</span>
    </div>
    <span id="statusPill" class="pill">检测中...</span>
  </div>

  <div id="banner" class="banner"></div>

  <div class="grid">
    <div class="card">
      <div class="stat-label">内置 MCP 服务</div>
      <div id="stMcp" class="stat-val">-</div>
    </div>
    <div class="card">
      <div class="stat-label">OneBot v11 回环地址</div>
      <div id="stUrl" class="stat-val">-</div>
    </div>
    <div class="card">
      <div class="stat-label">鉴权来源（已脱敏）</div>
      <div id="stToken" class="stat-val">-</div>
    </div>
    <div class="card">
      <div class="stat-label">单文件上限 / 暂存数</div>
      <div id="stLimit" class="stat-val">-</div>
    </div>
  </div>

  <div class="toolbar">
    <button id="btnRefresh" class="primary">刷新状态</button>
    <button id="btnPing">测试 OneBot 连通</button>
    <button id="btnSync">同步非敏感配置给 MCP</button>
    <button id="btnSnippet">生成 MCP 片段</button>
  </div>

  <div class="two-col">
    <div class="card">
      <div class="section-title">
        <span>Antigravity mcp_config.json 配置片段</span>
        <button id="btnCopy" style="padding:4px 9px;font-size:11px;">复制 JSON</button>
      </div>
      <pre id="snippetBox">点击「生成 MCP 片段」加载配置...</pre>
    </div>

    <div class="card">
      <div class="section-title">
        <span>本地下载暂存目录</span>
        <span id="dlDirHint" class="stat-label" style="margin:0;"></span>
      </div>
      <div id="dlContainer" class="empty">加载中...</div>
    </div>
  </div>

  <script>
    (function () {
      let seq = 0;
      let latestSnippetText = '';
      const pending = new Map();

      window.addEventListener('message', (ev) => {
        const d = ev.data || {};
        if (d.type === 'hakimi-ext-result' && pending.has(d.reqId)) {
          const resolve = pending.get(d.reqId);
          pending.delete(d.reqId);
          resolve(d);
        }
      });

      function callAction(action, payload) {
        return new Promise((resolve) => {
          const reqId = 'qqfb_' + (++seq);
          pending.set(reqId, resolve);
          window.parent.postMessage({ type: 'hakimi-ext-action', reqId, action, payload: payload || {} }, '*');
        });
      }

      function notifyResize() {
        const h = Math.max(360, Math.min(1150, document.body.scrollHeight + 28));
        window.parent.postMessage({ type: 'hakimi-ext-resize', height: h }, '*');
      }

      function escapeHtml(str) {
        return String(str || '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
      }

      function showBanner(ok, text) {
        const el = document.getElementById('banner');
        el.className = 'banner show ' + (ok ? 'ok' : 'err');
        el.textContent = text;
        notifyResize();
      }

      function setPill(mode, text) {
        const el = document.getElementById('statusPill');
        el.className = 'pill ' + (mode || '');
        el.textContent = text;
      }

      async function loadStatus() {
        const res = await callAction('checkConfig');
        if (!res.ok || !res.result || res.result.ok === false) {
          setPill('err', '配置检查失败');
          showBanner(false, res.error || res.result?.error || '无法读取配置');
          return;
        }
        const d = res.result.data || {};
        document.getElementById('stMcp').textContent = d.bundledReady ? '已就绪 (4 个工具)' : '缺失';
        document.getElementById('stUrl').textContent = d.onebotUrlValid ? d.onebotHttpUrl : '未配置或非回环';
        document.getElementById('stToken').textContent = d.hasResolvedToken ? d.tokenSource : '无 Token / 未设置';
        document.getElementById('stLimit').textContent = (d.maxFileMb || 50) + ' MB · ' + (d.downloadsCount || 0) + ' 个文件';
        setPill(d.bundledReady && d.onebotUrlValid ? 'ok' : '', d.bundledReady && d.onebotUrlValid ? '环境就绪' : '待配置');
      }

      async function loadDownloads() {
        const res = await callAction('listDownloads');
        const box = document.getElementById('dlContainer');
        if (!res.ok || !res.result || res.result.ok === false) {
          box.innerHTML = '<div class="empty">读取暂存目录失败</div>';
          notifyResize();
          return;
        }
        const d = res.result.data || {};
        document.getElementById('dlDirHint').textContent = d.downloadsDirDisplay || '';
        const items = Array.isArray(d.files) ? d.files : [];
        if (items.length === 0) {
          box.innerHTML = '<div class="empty">暂无已下载的 QQ 文件。可在聊天中发送 /files status 或调用 MCP qq_download_file。</div>';
          notifyResize();
          return;
        }
        const rows = items.map((it) => {
          const dt = String(it.mtimeIso || '').replace('T', ' ').slice(0, 19);
          return '<tr><td>' + escapeHtml(it.name) + '</td><td>' + escapeHtml(it.sizeLabel) + '</td><td>' + escapeHtml(dt) + '</td></tr>';
        }).join('');
        box.innerHTML = '<table><thead><tr><th>文件名</th><th>大小</th><th>更新时间 (UTC)</th></tr></thead><tbody>' + rows + '</tbody></table>';
        notifyResize();
      }

      async function loadSnippet() {
        const res = await callAction('showMcpSnippet');
        const box = document.getElementById('snippetBox');
        if (!res.ok || !res.result || res.result.ok === false) {
          box.textContent = '生成失败：' + (res.error || res.result?.error || '未知错误');
          return;
        }
        latestSnippetText = JSON.stringify(res.result.mcpJsonSnippet, null, 2);
        box.textContent = latestSnippetText;
        notifyResize();
      }

      document.getElementById('btnRefresh').onclick = async () => {
        await Promise.all([loadStatus(), loadDownloads()]);
        showBanner(true, '已刷新插件状态与暂存文件列表');
      };

      document.getElementById('btnPing').onclick = async () => {
        setPill('', '正在测试 OneBot...');
        const res = await callAction('testOneBotConnection');
        if (res.ok && res.result && res.result.ok) {
          const backendName = res.result.data?.backend?.appName || 'OneBot v11';
          setPill('ok', backendName + ' 在线');
          showBanner(true, res.result.message || 'OneBot v11 连通成功');
        } else {
          setPill('err', 'OneBot 未连通');
          showBanner(false, res.error || res.result?.error || 'OneBot v11 连接失败');
        }
      };

      document.getElementById('btnSync').onclick = async () => {
        const res = await callAction('writeUserBridgeConfig');
        if (res.ok && res.result && res.result.ok) {
          showBanner(true, res.result.message || '已同步非敏感配置');
          await loadStatus();
        } else {
          showBanner(false, res.error || res.result?.error || '同步失败');
        }
      };

      document.getElementById('btnSnippet').onclick = async () => {
        await loadSnippet();
        showBanner(true, '已生成不含真实密钥的标准 MCP 配置片段');
      };

      document.getElementById('btnCopy').onclick = async () => {
        if (!latestSnippetText) await loadSnippet();
        if (!latestSnippetText) return;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(latestSnippetText);
            showBanner(true, '已复制到剪贴板');
            return;
          }
        } catch {}
        const ta = document.createElement('textarea');
        ta.value = latestSnippetText;
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand('copy');
          showBanner(true, '已复制到剪贴板');
        } catch {
          showBanner(false, '沙箱内剪贴板受限，请手动选中上方代码块复制');
        }
        document.body.removeChild(ta);
      };

      Promise.all([loadStatus(), loadSnippet(), loadDownloads()]).then(notifyResize);
    })();
  <\/script>
</body>
</html>`;
}

export const extension = {
  ...EXTENSION_META,

  settings: [
    {
      key: 'onebotHttpUrl',
      label: 'OneBot v11 HTTP 地址（留空自动发现）',
      type: 'text',
      default: '',
      placeholder: '留空自动发现，或填写如 http://127.0.0.1:3000',
      description:
        '留空时自动从 ~/.gemini/qq-file-bridge/config.json、agy-hakimipara 配置或 NapCat / Lagrange / LLOneBot 本地配置中发现本机 OneBot v11 正向 HTTP 地址；填写则显式覆盖（仅允许回环地址）。',
    },
    {
      key: 'onebotTokenEnv',
      label: 'OneBot Token 环境变量名（可选）',
      type: 'text',
      default: DEFAULT_TOKEN_ENV_NAME,
      placeholder: '默认 QQ_FILE_BRIDGE_ONEBOT_TOKEN',
      description:
        '可选：若 OneBot HTTP 启用了 Bearer Token，建议存放在系统环境变量中并在此填变量名（向后兼容 QQ_FILE_BRIDGE_NAPCAT_TOKEN）。',
    },
    {
      key: 'onebotTokenFile',
      label: 'OneBot Token 文件路径（可选）',
      type: 'text',
      default: '',
      placeholder: '可选：存放单行 Token 的本机文件路径',
      description:
        '可选：从本机只读文件读取 Bearer Token（优先级低于环境变量，绝不在界面或日志中回显）。',
    },
    {
      key: 'onebotConfigDir',
      label: 'OneBot 框架配置目录（可选 · 自动发现）',
      type: 'text',
      default: '',
      placeholder: '可选：NapCat config/、Lagrange 目录或 LLOneBot 配置目录',
      description:
        '留空则优先使用上方 HTTP 地址或 agy-hakimipara 的 onebot.httpUrl；填写后 MCP 可自动解析 NapCat (onebot11_*.json)、Lagrange (appsettings.json) 或 LLOneBot (config_*.json)。',
    },
    {
      key: 'ownerQQ',
      label: '默认私聊目标 QQ 号（可选）',
      type: 'text',
      default: '',
      placeholder: '留空则由 MCP 自动读取 agy-hakimipara 配置中的主人 QQ',
      description: '调用 qq_list_recent_files / qq_send_file 或 /files recent 未指定目标时的默认私聊 QQ。',
    },
    {
      key: 'maxFileMb',
      label: '单文件传输大小上限 (MB)',
      type: 'number',
      default: 50,
      min: 1,
      max: 200,
      step: 1,
      description: '限制上传与下载（含 base64 内联与 URL 流式）的单文件最大体积（1–200 MB，默认 50 MB）。',
    },
    {
      key: 'downloadsDir',
      label: '下载暂存目录（可选）',
      type: 'text',
      default: '',
      placeholder: '留空默认 ~/.gemini/qq-file-bridge/downloads',
      description: '从 QQ 接收并下载的文件统一落盘至此目录，供 Antigravity 读取。',
    },
    {
      key: 'enableSlashCommand',
      label: '启用 0-Token 斜杠命令 (/files, /qqfile)',
      type: 'boolean',
      default: true,
      description: '在进入大模型前直接响应 /files 与 /qqfile 命令，用于零 Token 查看后端状态、近期文件与暂存列表。',
    },
    {
      key: 'slashOwnerOnly',
      label: '斜杠命令仅限主人/管理员',
      type: 'boolean',
      default: true,
      description: '开启后仅主人或管理员可触发 /files 与 /qqfile，避免群内普通成员探测本机文件桥状态。',
    },
    {
      key: 'enableTopicWakeHint',
      label: '按话题按需注入文件桥指引',
      type: 'boolean',
      default: true,
      description: '仅在主人私聊提及 QQ 文件收发相关话题时注入简短 MCP 工具指引，普通闲聊 0 额外 Token。',
    },
  ],

  commands: {
    '/files': handleFilesSlashCommand,
    '/qqfile': handleFilesSlashCommand,
  },

  hooks: {
    onBeforeWake: async ({ isOwnerSession, recentUserText, config }) => {
      if (config?.enableTopicWakeHint === false) return {};
      if (!isOwnerSession || !FILE_TOPIC_RE.test(String(recentUserText || ''))) {
        return {};
      }
      const maxMb = clampMaxFileMb(config?.maxFileMb);
      return {
        extraPrompt: `[qq-file-bridge] 主人提及 QQ 文件收发：优先使用 MCP 工具 qq_list_recent_files / qq_download_file / qq_send_file（单文件上限 ${maxMb}MB，严禁上传敏感凭据文件）。`,
      };
    },

    onConfigChange: async ({ config, log }) => {
      const url = normalizeUrl(config?.onebotHttpUrl || config?.napcatHttpUrl || '');
      if (url && !isAllowedLoopbackHttpUrl(url) && typeof log === 'function') {
        log('[qq-file-bridge] 警告：OneBot v11 HTTP 地址仅允许本机回环地址 (127.0.0.1 / localhost / ::1)');
      }
    },
  },

  setupGuide({ config, extensionDir }) {
    const env = inspectEnvironment({ config, extensionDir });
    return {
      title: `QQ 文件桥 · 通用 OneBot v11 与 Antigravity MCP 接入引导 (v${EXTENSION_META.version})`,
      summary:
        env.bundledReady && env.onebotUrlValid
          ? '内置 MCP 服务、0-Token 斜杠命令与本机 OneBot v11 回环地址已就绪！兼容 NapCat / LLOneBot / Lagrange / OpenQQ / SnowLuma，可在下方可视化沙箱面板中一键检测后端版本与连通性。'
          : '请先在你的 OneBot v11 后端（NapCat / LLOneBot / Lagrange / OpenQQ / SnowLuma 等）中启用正向 HTTP Server，并在插件设置中填写回环地址（如 http://127.0.0.1:3000）。',
      notice:
        '安全与隐私说明：本插件绝不在日志、配置摘要或 MCP 片段中输出真实 Token；文件上传内置敏感路径黑名单与符号链接校验，HTTP 下载内置 SSRF 内网拦截；内嵌面板运行于无 same-origin 沙箱 iframe 中，物理隔离控制台 Token。',
      panelAction: 'renderPanel',
      panelTitle: 'QQ 文件桥 · 可视化控制台',
      panelHeight: 680,
      checks: [
        {
          id: 'bundled-mcp',
          label: '内置 MCP 服务源码 (mcp/mcp-server.mjs)',
          status: env.bundledReady ? 'ok' : 'missing',
          detail: env.bundledReady ? env.mcpServerPath : `缺少内置 MCP 文件：${env.bundledMcpDir}`,
        },
        {
          id: 'onebot-http',
          label: 'OneBot v11 本机正向 HTTP 地址',
          status: env.onebotUrlValid ? 'ok' : 'missing',
          detail: env.onebotUrlValid
            ? `已指向 ${env.onebotHttpUrl} · 单文件上限 ${env.maxFileMb} MB`
            : '请在插件设置填写有效的本机回环地址（如 http://127.0.0.1:3000）',
          actionId: env.onebotUrlValid ? 'testOneBotConnection' : '',
          actionLabel: '测试 OneBot 连通性',
        },
        {
          id: 'token-source',
          label: 'OneBot HTTP 鉴权配置（可选）',
          status: env.hasResolvedToken || env.tokenFileExists ? 'ok' : 'info',
          detail: env.hasResolvedToken
            ? `已检测到可用鉴权来源 (${env.tokenSource}，值已脱敏隐藏)`
            : `未检测到 Token（若本机 OneBot 未开启 Token 可忽略；否则请配置环境变量 ${env.tokenEnvName} 或 Token 文件）`,
        },
        {
          id: 'bridge-config',
          label: '独立 MCP 配置文件 (~/.gemini/qq-file-bridge/config.json)',
          status: env.userConfigExists ? 'ok' : 'info',
          detail: env.userConfigExists
            ? `已存在 ${env.userConfigDisplay}`
            : '可选：点击右侧可将当前非敏感配置写入独立配置文件供 MCP 读取',
          actionId: 'writeUserBridgeConfig',
          actionLabel: '同步非敏感配置给 MCP',
        },
      ],
      steps: [
        {
          title: '第 1 步：在 OneBot v11 后端启用正向 HTTP Server',
          detail:
            '在 NapCat / LLOneBot / Lagrange.OneBot / OpenQQ / SnowLuma 等任意标准 OneBot v11 实现中启用本地正向 HTTP 服务，监听 127.0.0.1（如端口 3000 或 5700），按需设置 Access Token。',
        },
        {
          title: '第 2 步：在插件设置中保存地址并测试连通性',
          detail:
            '在下方插件设置中确认 OneBot v11 HTTP 地址与单文件大小上限（MB），保存后点击「测试 OneBot 连通性」自动识别后端版本（get_version_info + get_status）。',
          actionId: 'testOneBotConnection',
          actionLabel: '测试 OneBot 连通性',
        },
        {
          title: '第 3 步：复制 MCP 配置片段并接入 Antigravity',
          detail:
            '点击下方按钮生成标准 mcp_config.json 片段，手动合并到 Antigravity MCP 配置并刷新服务；也可在 QQ 中发送 /files status 零 Token 自检。',
          actionId: 'showMcpSnippet',
          actionLabel: '生成 MCP 配置片段',
        },
      ],
      links: [
        {
          label: 'AGY哈基米控制台仓库与插件规范',
          url: 'https://github.com/LeisureLake/agy-hakimipara/blob/main/docs/guides/EXTENSION_AUTHORING.md',
        },
        {
          label: 'OneBot v11 标准协议文档',
          url: 'https://github.com/botuniverse/onebot-11',
        },
      ],
    };
  },

  actions: {
    checkConfig: {
      label: '检查当前配置',
      description: '检测内置 MCP 文件、本机 OneBot v11 HTTP 配置、鉴权来源与下载目录（不输出任何密钥）',
      run: async ({ config, extensionDir }) => {
        const env = inspectEnvironment({ config, extensionDir });
        return {
          ok: true,
          message: [
            `内置 MCP: ${env.bundledReady ? '就绪' : '缺失'}`,
            `OneBot 地址: ${env.onebotUrlValid ? env.onebotHttpUrl : '未配置或非回环地址'}`,
            `鉴权来源: ${env.tokenSource}`,
            `上限: ${env.maxFileMb} MB`,
          ].join(' · '),
          data: {
            version: EXTENSION_META.version,
            bundledReady: env.bundledReady,
            mcpServerPath: env.mcpServerPath,
            onebotHttpUrl: env.onebotHttpUrl || null,
            onebotSource: env.onebotSource,
            onebotUrlValid: env.onebotUrlValid,
            tokenEnvName: env.tokenEnvName,
            hasResolvedToken: env.hasResolvedToken,
            tokenSource: env.tokenSource,
            tokenFileConfigured: Boolean(env.tokenFilePath),
            tokenFileExists: env.tokenFileExists,
            onebotConfigDirConfigured: Boolean(env.onebotConfigDir),
            onebotConfigDirExists: env.onebotConfigDirExists,
            ownerQQConfigured: env.ownerQQConfigured,
            maxFileMb: env.maxFileMb,
            downloadsDir: env.downloadsDirDisplay,
            downloadsCount: env.downloadsCount,
            userConfigExists: env.userConfigExists,
          },
        };
      },
    },

    testOneBotConnection: {
      label: '测试 OneBot 连通性',
      description: '调用本机 OneBot v11 POST /get_status 与 /get_version_info 验证在线状态并识别后端实现',
      timeoutMs: 12_000,
      run: async ({ config, extensionDir }) => {
        const env = inspectEnvironment({ config, extensionDir });
        const { statusRes, backend, backendLabel } = await probeOneBotStatusAndVersion(
          env,
          config,
          8_000,
        );
        if (!statusRes.ok) {
          return { ok: false, error: statusRes.error };
        }
        const online = Boolean(statusRes.data?.online);
        const good = Boolean(statusRes.data?.good);
        return {
          ok: true,
          message: `${backendLabel} 连通成功：online=${online}, good=${good} (${statusRes.latencyMs}ms)`,
          data: {
            onebotHttpUrl: env.onebotHttpUrl,
            onebotSource: env.onebotSource,
            backend,
            online,
            good,
            latencyMs: statusRes.latencyMs,
            tokenSource: env.tokenSource,
          },
        };
      },
    },

    showMcpSnippet: {
      label: '生成 MCP 配置片段',
      description: '输出可复制到 Antigravity mcp_config.json 的标准配置片段（不含真实密钥）',
      run: async ({ config, extensionDir }) => {
        const env = inspectEnvironment({ config, extensionDir });
        if (!env.bundledReady) {
          return { ok: false, error: `插件内置 MCP 服务缺失：${env.mcpServerPath}` };
        }
        const snippet = buildMcpSnippet(env);
        return {
          ok: true,
          message: '请将下方 mcpJsonSnippet 合并到你的 Antigravity mcp_config.json 中并刷新 MCP 服务：',
          mcpServerPath: env.mcpServerPath,
          mcpJsonSnippet: snippet,
        };
      },
    },

    writeUserBridgeConfig: {
      label: '同步非敏感配置给 MCP',
      description: '将当前地址、大小上限与下载目录写入 ~/.gemini/qq-file-bridge/config.json（绝不写入明文 Token）',
      run: async ({ config, extensionDir }) => {
        const env = inspectEnvironment({ config, extensionDir });
        if (env.onebotHttpUrl && !env.onebotUrlValid) {
          return {
            ok: false,
            error: 'OneBot v11 HTTP 地址仅允许本机回环地址（127.0.0.1 / localhost / ::1）',
          };
        }
        const existing = readJsonSafe(env.userConfigPath) || {};
        const nextCfg = {
          ...existing,
          maxFileBytes: env.maxFileBytes,
          downloadsDir: env.downloadsDir,
        };
        const resolvedUrl = env.onebotHttpUrl || existing.onebotHttpUrl || existing.napcatUrl || '';
        if (resolvedUrl) nextCfg.onebotHttpUrl = resolvedUrl;
        if (env.onebotConfigDir) nextCfg.onebotConfigDir = env.onebotConfigDir;
        if (env.tokenFilePath) nextCfg.onebotTokenFile = env.tokenFilePath;
        if (env.tokenEnvName && env.tokenEnvName !== DEFAULT_TOKEN_ENV_NAME) {
          nextCfg.onebotTokenEnv = env.tokenEnvName;
        }
        const ownerQQ = normalizeQQId(config?.ownerQQ);
        if (ownerQQ) nextCfg.ownerQQ = ownerQQ;

        fs.mkdirSync(path.dirname(env.userConfigPath), { recursive: true });
        const tmpPath = `${env.userConfigPath}.tmp`;
        fs.writeFileSync(tmpPath, `${JSON.stringify(nextCfg, null, 2)}\n`, 'utf8');
        fs.renameSync(tmpPath, env.userConfigPath);

        return {
          ok: true,
          message: `已同步非敏感配置到 ${env.userConfigDisplay}`,
          configPath: env.userConfigDisplay,
        };
      },
    },

    listDownloads: {
      label: '列出本地下载暂存文件',
      description: '供内嵌沙箱面板读取近期下载的 QQ 文件列表',
      hidden: true,
      run: async ({ config, extensionDir }) => {
        const env = inspectEnvironment({ config, extensionDir });
        const files = listRecentDownloadedFiles(env.downloadsDir, 15);
        return {
          ok: true,
          data: {
            downloadsDirDisplay: env.downloadsDirDisplay,
            count: files.length,
            files,
          },
        };
      },
    },

    renderPanel: {
      label: '渲染内嵌沙箱面板 HTML',
      description: '返回物理隔离于 <iframe sandbox="allow-scripts"> 的自包含可视化控制台页面',
      hidden: true,
      run: async () => ({
        ok: true,
        html: buildSandboxPanelHtml(),
      }),
    },
  },
};

export default extension;
