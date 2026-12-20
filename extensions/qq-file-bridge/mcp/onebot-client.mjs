import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_USER_CONFIG_PATH = path.join(
  os.homedir(),
  '.gemini',
  'qq-file-bridge',
  'config.json',
);
export const DEFAULT_HAKIMIPARA_CONFIG_PATH = path.join(
  os.homedir(),
  '.gemini',
  'agy-hakimipara',
  'config.json',
);

const DEFAULT_TIMEOUTS = {
  status: 10_000,
  list: 15_000,
  transfer: 120_000,
};

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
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

function expandHomeDir(raw, homeDir = os.homedir()) {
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

function normalizeUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

function normalizeQQId(val) {
  if (val === undefined || val === null) return '';
  const str = String(val).trim();
  return /^\d{5,15}$/.test(str) ? str : '';
}

function isValidPort(port) {
  const n = Number(port);
  return Number.isInteger(n) && n > 0 && n <= 65535;
}

function isLoopbackHost(host) {
  const h = String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function maskConfigFileName(fileName) {
  return String(fileName || '').replace(/\d{5,15}/g, '***');
}

function collectCandidateConfigDirs(baseDir, homeDir = os.homedir()) {
  const dirs = [];
  const seen = new Set();
  const pushIfExists = (p) => {
    const clean = expandHomeDir(p, homeDir);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    if (fs.existsSync(clean) && fs.statSync(clean).isDirectory()) {
      seen.add(key);
      dirs.push(clean);
    }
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
 * Inspects a directory for known OneBot v11 framework HTTP server configs:
 * - NapCat: onebot11_*.json (`network.httpServers`)
 * - Lagrange.OneBot: appsettings.json (`Implementations` with `Type: "Http"`)
 * - LLOneBot / LuckyLilliaBot: config_*.json / config.json (`ob11.connect` or `ob11.enableHttp`/`ob11.httpPort`)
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

    // 2. Lagrange.OneBot: appsettings.json
    for (const fileName of entries.filter((f) => /^appsettings(?:\.[^.]+)?\.json$/i.test(f))) {
      const parsed = readJsonSafe(path.join(dir, fileName));
      const impls = parsed?.Implementations;
      if (!Array.isArray(impls)) continue;

      for (const impl of impls) {
        if (!impl || typeof impl !== 'object') continue;
        const typeStr = String(impl.Type || '').trim().toLowerCase();
        if (typeStr !== 'http') continue;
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

    // 3. LLOneBot / LuckyLilliaBot: config_*.json or config.json
    for (const fileName of entries.filter((f) => /^config(?:_.*)?\.json$/i.test(f))) {
      const parsed = readJsonSafe(path.join(dir, fileName));
      const ob11 = parsed?.ob11;
      if (!ob11 || typeof ob11 !== 'object') continue;

      // LLOneBot v4+ `ob11.connect` array
      if (Array.isArray(ob11.connect)) {
        for (const conn of ob11.connect) {
          if (!conn || conn.enable !== true) continue;
          const connType = String(conn.type || '').trim().toLowerCase();
          if (connType !== 'http') continue;
          if (!isValidPort(conn.port)) continue;
          const host = normalizeConnectHost(conn.host);
          const candidate = {
            url: `http://${host}:${Number(conn.port)}`,
            token:
              typeof conn.token === 'string'
                ? conn.token
                : typeof ob11.token === 'string'
                  ? ob11.token
                  : '',
            source: `llonebot:${maskConfigFileName(fileName)}`,
            backendHint: 'llonebot',
          };
          if (isLoopbackHost(host)) return candidate;
          if (!fallback) fallback = candidate;
        }
      }

      // LLOneBot v3 `ob11.enableHttp` + `ob11.httpPort`
      if (ob11.enableHttp === true && isValidPort(ob11.httpPort)) {
        const host = normalizeConnectHost(ob11.httpHost || '127.0.0.1');
        const candidate = {
          url: `http://${host}:${Number(ob11.httpPort)}`,
          token:
            typeof ob11.token === 'string'
              ? ob11.token
              : typeof parsed.token === 'string'
                ? parsed.token
                : '',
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
 * Resolves OneBot v11 HTTP endpoint, Bearer token, and default ownerQQ at runtime.
 * Priority:
 *  1. Explicit overrides / env vars (`QQ_FILE_BRIDGE_ONEBOT_*`, legacy `QQ_FILE_BRIDGE_NAPCAT_*`)
 *  2. User config `~/.gemini/qq-file-bridge/config.json` (`onebot*`, legacy `napcat*`)
 *  3. `agy-hakimipara/config.json` (`onebot.httpUrl` + `onebot.accessToken`, `ownerQQ`)
 *  4. Optional framework config discovery (`onebotConfigDir` / `onebot.launcher.cwd`:
 *     NapCat `onebot11_*.json`, Lagrange `appsettings.json`, LLOneBot `config_*.json`)
 *
 * Note: Callers MUST NEVER expose `onebotToken` in logs, errors, or tool outputs.
 */
export function resolveRuntimeConfig(overrides = {}) {
  const effectiveHome = overrides.homeDir
    ? path.resolve(String(overrides.homeDir))
    : os.homedir();
  const userCfgPath =
    overrides.userConfigPath ||
    path.join(effectiveHome, '.gemini', 'qq-file-bridge', 'config.json');
  const userCfg = readJsonSafe(userCfgPath) || {};
  const hakimiCfgPath =
    overrides.hakimiparaConfigPath ||
    (overrides.hakimiparaDataDir
      ? path.join(path.resolve(String(overrides.hakimiparaDataDir)), 'config.json')
      : path.join(effectiveHome, '.gemini', 'agy-hakimipara', 'config.json'));
  const hakimiparaCfg = readJsonSafe(hakimiCfgPath);

  // Build candidate framework config dirs (only consulted as fallback if URL/token not already set)
  const explicitConfigDir = expandHomeDir(
    overrides.onebotConfigDir ||
      overrides.napcatConfigDir ||
      process.env.QQ_FILE_BRIDGE_ONEBOT_CONFIG_DIR ||
      process.env.QQ_FILE_BRIDGE_NAPCAT_CONFIG_DIR ||
      userCfg.onebotConfigDir ||
      userCfg.napcatConfigDir ||
      '',
    effectiveHome,
  );

  let discoveredFramework = null;
  if (explicitConfigDir) {
    discoveredFramework = discoverOneBotFromDir(explicitConfigDir, effectiveHome);
  }
  if (!discoveredFramework && hakimiparaCfg) {
    for (const dir of discoverConfigDirsFromHakimiConfig(hakimiparaCfg, effectiveHome)) {
      const found = discoverOneBotFromDir(dir, effectiveHome);
      if (found) {
        discoveredFramework = found;
        break;
      }
    }
  }

  // 1-4: Resolve OneBot HTTP URL
  const overrideUrl = normalizeUrl(
    overrides.onebotUrl || overrides.onebotHttpUrl || overrides.napcatUrl || '',
  );
  const envUrl = normalizeUrl(
    process.env.QQ_FILE_BRIDGE_ONEBOT_URL || process.env.QQ_FILE_BRIDGE_NAPCAT_URL || '',
  );
  const userUrl = normalizeUrl(
    userCfg.onebotHttpUrl || userCfg.onebotUrl || userCfg.napcatUrl || userCfg.napcatHttpUrl || '',
  );
  const hakimiHttpUrl = normalizeUrl(hakimiparaCfg?.onebot?.httpUrl || '');

  let onebotUrl = '';
  let onebotSource = 'unconfigured';
  if (overrideUrl) {
    onebotUrl = overrideUrl;
    onebotSource = 'override';
  } else if (envUrl) {
    onebotUrl = envUrl;
    onebotSource = 'env';
  } else if (userUrl) {
    onebotUrl = userUrl;
    onebotSource = 'user-config';
  } else if (hakimiHttpUrl) {
    onebotUrl = hakimiHttpUrl;
    onebotSource = 'agy-hakimipara-config';
  } else if (discoveredFramework?.url) {
    onebotUrl = normalizeUrl(discoveredFramework.url);
    onebotSource = discoveredFramework.source;
  }

  // 1-4: Resolve OneBot Bearer Token
  const tokenFilePath = expandHomeDir(
    overrides.onebotTokenFile ||
      overrides.napcatTokenFile ||
      process.env.QQ_FILE_BRIDGE_ONEBOT_TOKEN_FILE ||
      process.env.QQ_FILE_BRIDGE_NAPCAT_TOKEN_FILE ||
      userCfg.onebotTokenFile ||
      userCfg.napcatTokenFile ||
      '',
    effectiveHome,
  );
  const fileToken = tokenFilePath ? readTokenFileSafe(tokenFilePath) : '';

  const customTokenEnvName = String(
    overrides.onebotTokenEnv ||
      overrides.napcatTokenEnv ||
      userCfg.onebotTokenEnv ||
      userCfg.napcatTokenEnv ||
      '',
  ).trim();
  const customEnvToken =
    customTokenEnvName && /^[A-Za-z_][A-Za-z0-9_]*$/.test(customTokenEnvName)
      ? process.env[customTokenEnvName]
      : undefined;

  const overrideToken =
    typeof overrides.onebotToken === 'string'
      ? overrides.onebotToken
      : typeof overrides.napcatToken === 'string'
        ? overrides.napcatToken
        : undefined;

  const envToken =
    process.env.QQ_FILE_BRIDGE_ONEBOT_TOKEN !== undefined
      ? process.env.QQ_FILE_BRIDGE_ONEBOT_TOKEN
      : process.env.QQ_FILE_BRIDGE_NAPCAT_TOKEN !== undefined
        ? process.env.QQ_FILE_BRIDGE_NAPCAT_TOKEN
        : undefined;

  const userToken =
    typeof userCfg.onebotToken === 'string' && userCfg.onebotToken
      ? userCfg.onebotToken
      : typeof userCfg.napcatToken === 'string' && userCfg.napcatToken
        ? userCfg.napcatToken
        : '';

  const hakimiToken =
    typeof hakimiparaCfg?.onebot?.httpAccessToken === 'string' &&
    hakimiparaCfg.onebot.httpAccessToken.trim()
      ? hakimiparaCfg.onebot.httpAccessToken.trim()
      : typeof hakimiparaCfg?.onebot?.accessToken === 'string' &&
          hakimiparaCfg.onebot.accessToken.trim()
        ? hakimiparaCfg.onebot.accessToken.trim()
        : '';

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
  } else if (userToken) {
    onebotToken = userToken;
    tokenSource = 'user-config';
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
  const envOwner = normalizeQQId(process.env.QQ_FILE_BRIDGE_OWNER_QQ);
  const overrideOwner = normalizeQQId(overrides.ownerQQ);
  const cfgOwner = normalizeQQId(userCfg.ownerQQ);
  if (overrideOwner) {
    ownerQQ = overrideOwner;
    ownerSource = 'override';
  } else if (envOwner) {
    ownerQQ = envOwner;
    ownerSource = 'env';
  } else if (cfgOwner) {
    ownerQQ = cfgOwner;
    ownerSource = 'user-config';
  } else {
    const discoveredOwner = normalizeQQId(hakimiparaCfg?.ownerQQ);
    if (discoveredOwner) {
      ownerQQ = discoveredOwner;
      ownerSource = 'agy-hakimipara-config';
    }
  }

  const maxBytesRaw =
    overrides.maxFileBytes ??
    (process.env.QQ_FILE_BRIDGE_MAX_BYTES
      ? Number(process.env.QQ_FILE_BRIDGE_MAX_BYTES)
      : undefined) ??
    userCfg.maxFileBytes;
  const maxFileBytes =
    Number.isFinite(maxBytesRaw) && maxBytesRaw > 0
      ? Math.floor(maxBytesRaw)
      : 50 * 1024 * 1024;

  const downloadsDir = expandHomeDir(
    overrides.downloadsDir ||
      process.env.QQ_FILE_BRIDGE_DOWNLOADS_DIR ||
      userCfg.downloadsDir ||
      path.join(effectiveHome, '.gemini', 'qq-file-bridge', 'downloads'),
    effectiveHome,
  );

  return {
    onebotUrl,
    onebotToken,
    onebotSource,
    tokenSource,
    ownerQQ,
    ownerSource,
    maxFileBytes,
    downloadsDir,
    onebotConfigDir: explicitConfigDir,
  };
}

function sanitizeErrorText(text, token) {
  let out = String(text || '');
  if (token && token.length >= 4) {
    out = out.split(token).join('[REDACTED]');
  }
  return out;
}

export function isActionUnsupportedError(err) {
  if (!err) return false;
  if (err.httpStatus === 404 || err.retcode === 1404) return true;
  const msg = String(err.message || err).toLowerCase();
  return (
    msg.includes('1404') ||
    msg.includes('http 404') ||
    msg.includes('not found') ||
    msg.includes('unsupported') ||
    msg.includes('unknown action') ||
    msg.includes('action not') ||
    msg.includes('不支持') ||
    msg.includes('未实现')
  );
}

export class OneBotClient {
  constructor(overrides = {}) {
    this.overrides = overrides;
  }

  _getConfig() {
    return resolveRuntimeConfig(this.overrides);
  }

  /**
   * Returns a non-sensitive summary suitable for tool outputs and diagnostics.
   */
  getSafeConfigSummary() {
    const cfg = this._getConfig();
    return {
      onebot_url: cfg.onebotUrl || null,
      onebot_configured: Boolean(cfg.onebotUrl),
      onebot_source: cfg.onebotSource,
      has_token: Boolean(cfg.onebotToken),
      token_source: cfg.tokenSource,
      default_owner_qq: cfg.ownerQQ || null,
      owner_source: cfg.ownerSource,
      max_file_bytes: cfg.maxFileBytes,
      downloads_dir: cfg.downloadsDir,
    };
  }

  async callAction(action, params = {}, { timeoutMs = DEFAULT_TIMEOUTS.list } = {}) {
    const cfg = this._getConfig();
    if (!cfg.onebotUrl) {
      throw new Error(
        'OneBot v11 HTTP endpoint not configured or discovered. Set QQ_FILE_BRIDGE_ONEBOT_URL, configure ~/.gemini/qq-file-bridge/config.json, or configure onebot.httpUrl in ~/.gemini/agy-hakimipara/config.json.',
      );
    }

    const endpoint = `${cfg.onebotUrl}/${encodeURIComponent(action)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (cfg.onebotToken) {
      headers.Authorization = `Bearer ${cfg.onebotToken}`;
    }

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(params ?? {}),
        signal: controller.signal,
      });

      const bodyText = await response.text();
      let payload = null;
      try {
        payload = bodyText ? JSON.parse(bodyText) : null;
      } catch {
        payload = null;
      }

      if (!response.ok) {
        const detail = payload?.message || payload?.wording || bodyText.slice(0, 200);
        const err = new Error(
          sanitizeErrorText(
            `OneBot HTTP ${response.status} on ${action}: ${detail || response.statusText}`,
            cfg.onebotToken,
          ),
        );
        err.httpStatus = response.status;
        if (typeof payload?.retcode === 'number') err.retcode = payload.retcode;
        throw err;
      }

      if (
        payload &&
        (payload.status === 'failed' ||
          (typeof payload.retcode === 'number' && payload.retcode !== 0))
      ) {
        const detail = payload.message || payload.wording || `retcode=${payload.retcode}`;
        const err = new Error(
          sanitizeErrorText(`OneBot ${action} failed: ${detail}`, cfg.onebotToken),
        );
        if (typeof payload.retcode === 'number') err.retcode = payload.retcode;
        throw err;
      }

      return payload && Object.prototype.hasOwnProperty.call(payload, 'data')
        ? payload.data
        : payload;
    } catch (err) {
      if (err?.name === 'AbortError') {
        const timeoutErr = new Error(`OneBot ${action} timed out after ${timeoutMs}ms`);
        timeoutErr.isTimeout = true;
        throw timeoutErr;
      }
      const wrapped = new Error(sanitizeErrorText(err?.message || String(err), cfg.onebotToken));
      if (err?.httpStatus !== undefined) wrapped.httpStatus = err.httpStatus;
      if (err?.retcode !== undefined) wrapped.retcode = err.retcode;
      throw wrapped;
    } finally {
      clearTimeout(timer);
    }
  }

  getStatus() {
    return this.callAction('get_status', {}, { timeoutMs: DEFAULT_TIMEOUTS.status });
  }

  getVersionInfo() {
    return this.callAction('get_version_info', {}, { timeoutMs: DEFAULT_TIMEOUTS.status });
  }

  getFriendMsgHistory({ user_id, message_seq = 0, count = 20, reverseOrder = true }) {
    return this.callAction(
      'get_friend_msg_history',
      {
        user_id: String(user_id),
        message_seq,
        count,
        reverseOrder,
      },
      { timeoutMs: DEFAULT_TIMEOUTS.list },
    );
  }

  getGroupMsgHistory({ group_id, message_seq = 0, count = 20, reverseOrder = true }) {
    return this.callAction(
      'get_group_msg_history',
      {
        group_id: String(group_id),
        message_seq,
        count,
        reverseOrder,
      },
      { timeoutMs: DEFAULT_TIMEOUTS.list },
    );
  }

  getGroupRootFiles({ group_id, file_count = 50 }) {
    return this.callAction(
      'get_group_root_files',
      {
        group_id: String(group_id),
        file_count,
      },
      { timeoutMs: DEFAULT_TIMEOUTS.list },
    );
  }

  getMsg({ message_id }) {
    return this.callAction(
      'get_msg',
      { message_id: Number.isFinite(Number(message_id)) ? Number(message_id) : message_id },
      { timeoutMs: DEFAULT_TIMEOUTS.list },
    );
  }

  getFile({ file_id, file }) {
    const params = {};
    if (file_id) params.file_id = String(file_id);
    if (file) params.file = String(file);
    return this.callAction('get_file', params, { timeoutMs: DEFAULT_TIMEOUTS.transfer });
  }

  getPrivateFileUrl({ file_id }) {
    return this.callAction(
      'get_private_file_url',
      { file_id: String(file_id) },
      { timeoutMs: DEFAULT_TIMEOUTS.list },
    );
  }

  getGroupFileUrl({ group_id, file_id, busid }) {
    const params = { group_id: String(group_id), file_id: String(file_id) };
    if (busid !== undefined && busid !== null && String(busid).trim() !== '') {
      params.busid = Number.isFinite(Number(busid)) ? Number(busid) : busid;
    }
    return this.callAction('get_group_file_url', params, { timeoutMs: DEFAULT_TIMEOUTS.list });
  }

  uploadPrivateFile({ user_id, file, name, upload_file = true }) {
    return this.callAction(
      'upload_private_file',
      {
        user_id: String(user_id),
        file: String(file),
        name: String(name),
        upload_file,
      },
      { timeoutMs: DEFAULT_TIMEOUTS.transfer },
    );
  }

  uploadGroupFile({ group_id, file, name, folder, folder_id, upload_file = true }) {
    const params = {
      group_id: String(group_id),
      file: String(file),
      name: String(name),
      upload_file,
    };
    if (folder) params.folder = String(folder);
    if (folder_id) params.folder_id = String(folder_id);
    return this.callAction('upload_group_file', params, {
      timeoutMs: DEFAULT_TIMEOUTS.transfer,
    });
  }

  sendPrivateMsg({ user_id, message }) {
    return this.callAction(
      'send_private_msg',
      {
        user_id: String(user_id),
        message,
      },
      { timeoutMs: DEFAULT_TIMEOUTS.transfer },
    );
  }

  sendGroupMsg({ group_id, message }) {
    return this.callAction(
      'send_group_msg',
      {
        group_id: String(group_id),
        message,
      },
      { timeoutMs: DEFAULT_TIMEOUTS.transfer },
    );
  }

  /**
   * Universal OneBot v11 file send fallback chain:
   * 1. Primary: `upload_private_file` / `upload_group_file` with raw local path
   * 2. Fallback 1: If rejected (e.g. path format), retry with `file:///` URI
   * 3. Fallback 2: If backend reports `upload_*_file` unsupported (404 / 1404 / not found),
   *    fall back to `send_private_msg` / `send_group_msg` with a `file` message segment.
   */
  async sendFileWithFallback({ chatType, targetId, realPath, name, folder }) {
    const fileUrl = pathToFileURL(realPath).href;
    const doUpload = (fileArg) =>
      chatType === 'group'
        ? this.uploadGroupFile({
            group_id: targetId,
            file: fileArg,
            name,
            folder: folder || undefined,
          })
        : this.uploadPrivateFile({
            user_id: targetId,
            file: fileArg,
            name,
          });

    const doSendSegment = () => {
      const segments = [{ type: 'file', data: { file: fileUrl, name } }];
      return chatType === 'group'
        ? this.sendGroupMsg({ group_id: targetId, message: segments })
        : this.sendPrivateMsg({ user_id: targetId, message: segments });
    };

    try {
      const result = await doUpload(realPath);
      return { result, method: 'upload_file' };
    } catch (primaryErr) {
      if (isActionUnsupportedError(primaryErr)) {
        const result = await doSendSegment();
        return { result, method: 'send_msg_file_segment' };
      }

      // Fallback 1: retry upload_*_file with file:/// URI
      try {
        const result = await doUpload(fileUrl);
        return { result, method: 'upload_file_uri' };
      } catch (uriErr) {
        if (isActionUnsupportedError(uriErr)) {
          const result = await doSendSegment();
          return { result, method: 'send_msg_file_segment' };
        }
        throw uriErr;
      }
    }
  }
}
