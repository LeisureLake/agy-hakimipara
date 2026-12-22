/**
 * Universal OneBot v11 HTTP client for agy-multiturn.
 * Supports NapCat, LLOneBot, Lagrange.OneBot, OpenQQ, SnowLuma, etc.
 * Zero external dependencies; never leaks tokens or personal QQ numbers in logs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_TOKEN_ENV_NAME = 'AGY_MULTITURN_ONEBOT_TOKEN';

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function readTokenFileSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return '';
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > 4096) return '';
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return '';
  }
}

export function expandHomeDir(raw, homeDir = os.homedir()) {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (value === '~') return homeDir;
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(homeDir, value.slice(2));
  }
  return path.resolve(value);
}

function normalizeConnectHost(host) {
  const h = String(host || '').trim();
  if (!h || h === '0.0.0.0' || h === '::' || h === '[::]') {
    return '127.0.0.1';
  }
  return h;
}

export function normalizeUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

export function normalizeQQId(val) {
  if (val === undefined || val === null) return '';
  const str = String(val).trim();
  return /^\d{5,15}$/.test(str) ? str : '';
}

function isValidPort(port) {
  const n = Number(port);
  return Number.isInteger(n) && n > 0 && n <= 65535;
}

export function isLoopbackHost(host) {
  const h = String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

export function isAllowedLoopbackHttpUrl(rawUrl) {
  const clean = normalizeUrl(rawUrl);
  if (!clean) return false;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function maskConfigFileName(fileName) {
  return String(fileName || '').replace(/\d{5,15}/g, '***');
}

export function redactSecret(text, secret) {
  let out = String(text || '');
  if (secret && secret.length >= 4) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out;
}

function collectCandidateConfigDirs(baseDir, homeDir = os.homedir()) {
  const dirs = [];
  const seen = new Set();
  const pushIfExists = (p) => {
    const clean = expandHomeDir(p, homeDir);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    try {
      if (fs.existsSync(clean) && fs.statSync(clean).isDirectory()) {
        seen.add(key);
        dirs.push(clean);
      }
    } catch {}
  };
  if (baseDir) {
    pushIfExists(path.join(baseDir, 'config'));
    pushIfExists(baseDir);
  }
  return dirs;
}

function discoverConfigDirsFromHakimiConfig(hCfg, homeDir = os.homedir()) {
  if (!hCfg || typeof hCfg !== 'object') return [];
  const rawCandidates = [
    hCfg.onebotConfigDir,
    hCfg.napcatConfigDir,
    hCfg?.onebot?.configDir,
    hCfg?.onebot?.napcatConfigDir,
    hCfg?.napcat?.configDir,
    hCfg?.onebot?.launcher?.cwd,
    hCfg?.onebotLauncher?.configDir,
    hCfg?.onebotLauncher?.napcatDir,
    hCfg?.launcher?.napcatDir,
  ];
  const dirs = [];
  const seen = new Set();
  for (const raw of rawCandidates) {
    for (const d of collectCandidateConfigDirs(raw, homeDir)) {
      const key = d.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        dirs.push(d);
      }
    }
  }
  return dirs;
}

/**
 * Inspects a directory for NapCat, Lagrange.OneBot, or LLOneBot HTTP configs.
 */
export function discoverOneBotFromDir(configDir, homeDir = os.homedir()) {
  const dirs = collectCandidateConfigDirs(configDir, homeDir);
  let fallback = null;

  for (const dir of dirs) {
    let entries;
    try {
      entries = fs.readdirSync(dir).sort();
    } catch {
      continue;
    }

    // 1. NapCat: onebot11_*.json
    for (const fileName of entries.filter((f) => /^onebot11_.*\.json$/i.test(f))) {
      const parsed = readJsonSafe(path.join(dir, fileName));
      const servers = parsed?.network?.httpServers;
      if (!Array.isArray(servers)) continue;
      for (const srv of servers) {
        if (!srv || srv.enable !== true || !isValidPort(srv.port)) continue;
        const host = normalizeConnectHost(srv.host);
        const candidate = {
          url: `http://${host}:${Number(srv.port)}`,
          token: typeof srv.token === 'string' ? srv.token : '',
          source: `napcat:${maskConfigFileName(fileName)}`,
          backendHint: 'napcat',
        };
        if (isLoopbackHost(host)) return candidate;
        if (!fallback) fallback = candidate;
      }
    }

    // 2. Lagrange.OneBot: appsettings*.json
    for (const fileName of entries.filter((f) => /^appsettings(?:\.[^.]+)?\.json$/i.test(f))) {
      const parsed = readJsonSafe(path.join(dir, fileName));
      const impls = parsed?.Implementations;
      if (!Array.isArray(impls)) continue;
      for (const impl of impls) {
        if (!impl || typeof impl !== 'object') continue;
        if (String(impl.Type || '').trim().toLowerCase() !== 'http') continue;
        if (impl.Enable === false || !isValidPort(impl.Port)) continue;
        const host = normalizeConnectHost(impl.Host);
        const candidate = {
          url: `http://${host}:${Number(impl.Port)}`,
          token: typeof impl.AccessToken === 'string' ? impl.AccessToken : '',
          source: `lagrange:${maskConfigFileName(fileName)}`,
          backendHint: 'lagrange',
        };
        if (isLoopbackHost(host)) return candidate;
        if (!fallback) fallback = candidate;
      }
    }

    // 3. LLOneBot / LuckyLilliaBot: config*.json
    for (const fileName of entries.filter((f) => /^config(?:_.*)?\.json$/i.test(f))) {
      const parsed = readJsonSafe(path.join(dir, fileName));
      const ob11 = parsed?.ob11;
      if (!ob11 || typeof ob11 !== 'object') continue;

      if (Array.isArray(ob11.connect)) {
        for (const conn of ob11.connect) {
          if (!conn || conn.enable !== true) continue;
          if (String(conn.type || '').trim().toLowerCase() !== 'http') continue;
          if (!isValidPort(conn.port)) continue;
          const host = normalizeConnectHost(conn.host);
          const candidate = {
            url: `http://${host}:${Number(conn.port)}`,
            token:
              typeof conn.token === 'string'
                ? conn.token
                : (typeof ob11.token === 'string' ? ob11.token : ''),
            source: `llonebot:${maskConfigFileName(fileName)}`,
            backendHint: 'llonebot',
          };
          if (isLoopbackHost(host)) return candidate;
          if (!fallback) fallback = candidate;
        }
      }

      if (ob11.enableHttp === true && isValidPort(ob11.httpPort)) {
        const host = normalizeConnectHost(ob11.httpHost || '127.0.0.1');
        const candidate = {
          url: `http://${host}:${Number(ob11.httpPort)}`,
          token:
            typeof ob11.token === 'string'
              ? ob11.token
              : (typeof parsed.token === 'string' ? parsed.token : ''),
          source: `llonebot:${maskConfigFileName(fileName)}`,
          backendHint: 'llonebot',
        };
        if (isLoopbackHost(host)) return candidate;
        if (!fallback) fallback = candidate;
      }
    }
  }

  return fallback;
}

/**
 * Resolves OneBot v11 HTTP endpoint, Bearer token, and ownerQQ.
 */
export function resolveOneBotConfig(overrides = {}) {
  const effectiveHome = overrides.homeDir
    ? path.resolve(String(overrides.homeDir))
    : os.homedir();
  const bridgeCfgPath =
    overrides.bridgeConfigPath ||
    path.join(effectiveHome, '.gemini', 'qq-file-bridge', 'config.json');
  const bridgeCfg = readJsonSafe(bridgeCfgPath) || {};
  const hakimiCfgPath =
    overrides.hakimiparaConfigPath ||
    (overrides.hakimiparaDataDir
      ? path.join(path.resolve(String(overrides.hakimiparaDataDir)), 'config.json')
      : path.join(effectiveHome, '.gemini', 'agy-hakimipara', 'config.json'));
  const hakimiCfg = readJsonSafe(hakimiCfgPath);

  const explicitConfigDir = expandHomeDir(
    overrides.onebotConfigDir ||
      process.env.AGY_MULTITURN_ONEBOT_CONFIG_DIR ||
      process.env.QQ_FILE_BRIDGE_ONEBOT_CONFIG_DIR ||
      bridgeCfg.onebotConfigDir ||
      '',
    effectiveHome,
  );

  let discoveredFramework = null;
  if (explicitConfigDir) {
    discoveredFramework = discoverOneBotFromDir(explicitConfigDir, effectiveHome);
  }
  if (!discoveredFramework && hakimiCfg) {
    for (const dir of discoverConfigDirsFromHakimiConfig(hakimiCfg, effectiveHome)) {
      const found = discoverOneBotFromDir(dir, effectiveHome);
      if (found) {
        discoveredFramework = found;
        break;
      }
    }
  }

  const overrideUrl = normalizeUrl(overrides.onebotHttpUrl || overrides.onebotUrl || '');
  const envUrl = normalizeUrl(
    process.env.AGY_MULTITURN_ONEBOT_URL ||
      process.env.QQ_FILE_BRIDGE_ONEBOT_URL ||
      process.env.QQ_FILE_BRIDGE_NAPCAT_URL ||
      '',
  );
  const bridgeUrl = normalizeUrl(
    bridgeCfg.onebotHttpUrl || bridgeCfg.onebotUrl || bridgeCfg.napcatUrl || '',
  );
  const hakimiUrl = normalizeUrl(hakimiCfg?.onebot?.httpUrl || '');

  let onebotUrl = '';
  let onebotSource = 'unconfigured';
  if (overrideUrl) {
    onebotUrl = overrideUrl;
    onebotSource = 'settings';
  } else if (envUrl) {
    onebotUrl = envUrl;
    onebotSource = 'env';
  } else if (bridgeUrl) {
    onebotUrl = bridgeUrl;
    onebotSource = 'qq-file-bridge-config';
  } else if (hakimiUrl) {
    onebotUrl = hakimiUrl;
    onebotSource = 'agy-hakimipara-config';
  } else if (discoveredFramework?.url) {
    onebotUrl = normalizeUrl(discoveredFramework.url);
    onebotSource = discoveredFramework.source;
  }

  const tokenFilePath = expandHomeDir(
    overrides.onebotTokenFile ||
      process.env.AGY_MULTITURN_ONEBOT_TOKEN_FILE ||
      process.env.QQ_FILE_BRIDGE_ONEBOT_TOKEN_FILE ||
      bridgeCfg.onebotTokenFile ||
      '',
    effectiveHome,
  );
  const fileToken = tokenFilePath ? readTokenFileSafe(tokenFilePath) : '';

  const customTokenEnvName = String(
    overrides.onebotTokenEnv || bridgeCfg.onebotTokenEnv || '',
  ).trim();
  const customEnvToken =
    customTokenEnvName && /^[A-Za-z_][A-Za-z0-9_]*$/.test(customTokenEnvName)
      ? process.env[customTokenEnvName]
      : undefined;

  const overrideToken = typeof overrides.onebotToken === 'string' ? overrides.onebotToken : undefined;
  const envToken =
    process.env.AGY_MULTITURN_ONEBOT_TOKEN !== undefined
      ? process.env.AGY_MULTITURN_ONEBOT_TOKEN
      : process.env.QQ_FILE_BRIDGE_ONEBOT_TOKEN !== undefined
        ? process.env.QQ_FILE_BRIDGE_ONEBOT_TOKEN
        : undefined;
  const bridgeToken =
    typeof bridgeCfg.onebotToken === 'string' && bridgeCfg.onebotToken
      ? bridgeCfg.onebotToken
      : (typeof bridgeCfg.napcatToken === 'string' ? bridgeCfg.napcatToken : '');
  const hakimiToken =
    typeof hakimiCfg?.onebot?.httpAccessToken === 'string' && hakimiCfg.onebot.httpAccessToken.trim()
      ? hakimiCfg.onebot.httpAccessToken.trim()
      : (typeof hakimiCfg?.onebot?.accessToken === 'string' && hakimiCfg.onebot.accessToken.trim()
        ? hakimiCfg.onebot.accessToken.trim()
        : '');

  let onebotToken = '';
  let tokenSource = 'none';
  if (overrideToken !== undefined) {
    onebotToken = overrideToken;
    tokenSource = onebotToken ? 'override' : 'none';
  } else if (envToken !== undefined) {
    onebotToken = envToken;
    tokenSource = onebotToken ? 'env' : 'none';
  } else if (typeof customEnvToken === 'string' && customEnvToken.trim()) {
    onebotToken = customEnvToken.trim();
    tokenSource = `env:${customTokenEnvName}`;
  } else if (fileToken) {
    onebotToken = fileToken;
    tokenSource = 'token-file';
  } else if (bridgeToken) {
    onebotToken = bridgeToken;
    tokenSource = 'qq-file-bridge-config';
  } else if (hakimiToken && onebotSource === 'agy-hakimipara-config') {
    onebotToken = hakimiToken;
    tokenSource = 'agy-hakimipara-config';
  } else if (discoveredFramework?.token) {
    onebotToken = discoveredFramework.token;
    tokenSource = discoveredFramework.source;
  } else if (hakimiToken) {
    onebotToken = hakimiToken;
    tokenSource = 'agy-hakimipara-config';
  }

  let ownerQQ = '';
  let ownerSource = 'unconfigured';
  const overrideOwner = normalizeQQId(overrides.ownerQQ);
  const envOwner = normalizeQQId(
    process.env.AGY_MULTITURN_OWNER_QQ || process.env.QQ_FILE_BRIDGE_OWNER_QQ,
  );
  const bridgeOwner = normalizeQQId(bridgeCfg.ownerQQ);
  const hakimiOwner = normalizeQQId(hakimiCfg?.ownerQQ);
  if (overrideOwner) {
    ownerQQ = overrideOwner;
    ownerSource = 'settings';
  } else if (envOwner) {
    ownerQQ = envOwner;
    ownerSource = 'env';
  } else if (bridgeOwner) {
    ownerQQ = bridgeOwner;
    ownerSource = 'qq-file-bridge-config';
  } else if (hakimiOwner) {
    ownerQQ = hakimiOwner;
    ownerSource = 'agy-hakimipara-config';
  }

  return {
    onebotUrl,
    onebotUrlValid: isAllowedLoopbackHttpUrl(onebotUrl),
    onebotToken,
    hasToken: Boolean(onebotToken),
    onebotSource,
    tokenSource,
    ownerQQ,
    ownerSource,
    onebotConfigDir: explicitConfigDir,
  };
}

/**
 * Neutralizes raw CQ codes so arbitrary model text cannot inject CQ actions.
 */
export function neutralizeCqCodes(text) {
  return String(text ?? '').replace(/\[CQ:/gi, '[CQ：');
}

/**
 * Splits a long reply into QQ-safe chunks on paragraph/line boundaries.
 */
export function chunkMessageForQQ(text, maxChunkChars = 1500) {
  const limit = Math.max(200, Math.min(4000, Number(maxChunkChars) || 1500));
  const clean = neutralizeCqCodes(String(text ?? '').replace(/\r\n/g, '\n')).trim();
  if (!clean) return [];
  if (clean.length <= limit) return [clean];

  const chunks = [];
  let remaining = clean;
  while (remaining.length > limit) {
    const window = remaining.slice(0, limit);
    let cut = window.lastIndexOf('\n\n');
    if (cut < Math.floor(limit * 0.45)) cut = window.lastIndexOf('\n');
    if (cut < Math.floor(limit * 0.45)) {
      const punct = Math.max(
        window.lastIndexOf('。'),
        window.lastIndexOf('！'),
        window.lastIndexOf('？'),
        window.lastIndexOf('. '),
      );
      if (punct >= Math.floor(limit * 0.45)) cut = punct + 1;
    }
    if (cut < Math.floor(limit * 0.3)) cut = limit;
    const part = remaining.slice(0, cut).trim();
    if (part) chunks.push(part);
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export async function callOneBotAction(
  overrides = {},
  action = '',
  params = {},
  { timeoutMs = 10_000, fetchImpl = fetch } = {},
) {
  const cfg = overrides._resolved ? overrides : resolveOneBotConfig(overrides);
  if (!cfg.onebotUrl) {
    return {
      ok: false,
      error: '未发现本机 OneBot v11 HTTP 地址，请启用正向 HTTP Server 或在插件设置填写回环地址',
    };
  }
  if (!cfg.onebotUrlValid) {
    return {
      ok: false,
      error: '基于安全策略，仅允许连接本机回环地址（127.0.0.1 / localhost / ::1）',
    };
  }

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (cfg.onebotToken) {
    headers.Authorization = `Bearer ${cfg.onebotToken}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  try {
    const resp = await fetchImpl(
      `${cfg.onebotUrl}/${encodeURIComponent(String(action).replace(/^\/+/, ''))}`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(params ?? {}),
        signal: controller.signal,
      },
    );
    const bodyText = await resp.text();
    let payload = null;
    try {
      payload = bodyText ? JSON.parse(bodyText) : null;
    } catch {
      payload = null;
    }
    const latencyMs = Date.now() - startedAt;
    if (!resp.ok) {
      return {
        ok: false,
        httpStatus: resp.status,
        latencyMs,
        error: redactSecret(
          `OneBot HTTP ${resp.status} (${action}): ${payload?.message || payload?.wording || resp.statusText}`,
          cfg.onebotToken,
        ),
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
        error: redactSecret(
          `OneBot ${action} failed: ${payload.message || payload.wording || `retcode=${payload.retcode}`}`,
          cfg.onebotToken,
        ),
      };
    }
    const data =
      payload && Object.prototype.hasOwnProperty.call(payload, 'data') ? payload.data : payload;
    return { ok: true, data, latencyMs };
  } catch (err) {
    const rawMsg =
      err?.name === 'AbortError' ? `请求超时 (${timeoutMs}ms)` : String(err?.message || err);
    return {
      ok: false,
      error: redactSecret(`无法连接 OneBot v11 HTTP：${rawMsg}`, cfg.onebotToken),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function getStatusAndVersion(
  overrides = {},
  { timeoutMs = 6_000, fetchImpl = fetch } = {},
) {
  const cfg = resolveOneBotConfig(overrides);
  const resolved = { ...cfg, _resolved: true };
  if (!cfg.onebotUrl || !cfg.onebotUrlValid) {
    return {
      ok: false,
      url: cfg.onebotUrl || null,
      urlValid: cfg.onebotUrlValid,
      source: cfg.onebotSource,
      tokenSource: cfg.tokenSource,
      hasToken: cfg.hasToken,
      backend: null,
      backendLabel: 'OneBot v11',
      online: false,
      good: false,
      latencyMs: 0,
      error: !cfg.onebotUrl
        ? '未自动发现 OneBot v11 HTTP 地址'
        : 'OneBot 地址必须为本机回环地址',
    };
  }

  const [statusRes, versionRes] = await Promise.all([
    callOneBotAction(resolved, 'get_status', {}, { timeoutMs, fetchImpl }),
    callOneBotAction(resolved, 'get_version_info', {}, { timeoutMs, fetchImpl }).catch(() => ({
      ok: false,
    })),
  ]);

  const backend =
    versionRes?.ok && versionRes.data
      ? {
          appName: String(versionRes.data.app_name || ''),
          appVersion: String(versionRes.data.app_version || ''),
          protocolVersion: String(versionRes.data.protocol_version || ''),
        }
      : null;
  const backendLabel = backend?.appName
    ? `${backend.appName}${backend.appVersion ? ` ${backend.appVersion}` : ''}`
    : 'OneBot v11';

  if (!statusRes.ok) {
    return {
      ok: false,
      url: cfg.onebotUrl,
      urlValid: cfg.onebotUrlValid,
      source: cfg.onebotSource,
      tokenSource: cfg.tokenSource,
      hasToken: cfg.hasToken,
      backend,
      backendLabel,
      online: false,
      good: false,
      latencyMs: statusRes.latencyMs || 0,
      error: statusRes.error,
    };
  }

  return {
    ok: true,
    url: cfg.onebotUrl,
    urlValid: cfg.onebotUrlValid,
    source: cfg.onebotSource,
    tokenSource: cfg.tokenSource,
    hasToken: cfg.hasToken,
    backend,
    backendLabel,
    online: Boolean(statusRes.data?.online),
    good: Boolean(statusRes.data?.good),
    latencyMs: statusRes.latencyMs || 0,
    error: '',
  };
}

export async function sendPrivateMsg(
  overrides = {},
  { userId, message, maxChunkChars = 1500, fetchImpl = fetch, timeoutMs = 15_000 } = {},
) {
  const uid = normalizeQQId(userId);
  if (!uid) return { ok: false, error: '无效的私聊目标 QQ 号' };
  const chunks = chunkMessageForQQ(message, maxChunkChars);
  if (chunks.length === 0) return { ok: true, sentCount: 0 };

  const cfg = { ...resolveOneBotConfig(overrides), _resolved: true };
  let sentCount = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    const res = await callOneBotAction(
      cfg,
      'send_private_msg',
      { user_id: Number(uid), message: chunks[i] },
      { timeoutMs, fetchImpl },
    );
    if (!res.ok) return { ok: false, sentCount, error: res.error };
    sentCount += 1;
    if (i + 1 < chunks.length) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return { ok: true, sentCount };
}

export async function sendGroupMsg(
  overrides = {},
  { groupId, message, maxChunkChars = 1500, fetchImpl = fetch, timeoutMs = 15_000 } = {},
) {
  const gid = normalizeQQId(groupId);
  if (!gid) return { ok: false, error: '无效的群聊目标群号' };
  const chunks = chunkMessageForQQ(message, maxChunkChars);
  if (chunks.length === 0) return { ok: true, sentCount: 0 };

  const cfg = { ...resolveOneBotConfig(overrides), _resolved: true };
  let sentCount = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    const res = await callOneBotAction(
      cfg,
      'send_group_msg',
      { group_id: Number(gid), message: chunks[i] },
      { timeoutMs, fetchImpl },
    );
    if (!res.ok) return { ok: false, sentCount, error: res.error };
    sentCount += 1;
    if (i + 1 < chunks.length) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return { ok: true, sentCount };
}

export async function sendToTarget(
  overrides = {},
  { kind, id, text, maxChunkChars = 1500, fetchImpl = fetch } = {},
) {
  if (kind === 'group') {
    return sendGroupMsg(overrides, { groupId: id, message: text, maxChunkChars, fetchImpl });
  }
  return sendPrivateMsg(overrides, { userId: id, message: text, maxChunkChars, fetchImpl });
}
