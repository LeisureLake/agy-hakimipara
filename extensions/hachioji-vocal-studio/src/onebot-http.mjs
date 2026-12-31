import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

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

function isValidPort(port) {
  const n = Number(port);
  return Number.isInteger(n) && n > 0 && n <= 65535;
}

function normalizeConnectHost(host) {
  const h = String(host || '').trim();
  if (!h || h === '0.0.0.0' || h === '::' || h === '[::]') {
    return '127.0.0.1';
  }
  return h;
}

function isLoopbackHost(host) {
  const h = String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function maskConfigFileName(fileName) {
  return String(fileName || '').replace(/\d{5,15}/g, '***');
}

function expandHomeDir(raw, homeDir) {
  const value = String(raw || '').trim();
  if (!value) return '';
  const baseHome = homeDir || os.homedir();
  if (value === '~') return baseHome;
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(baseHome, value.slice(2));
  }
  return path.resolve(value);
}

function validateLoopbackUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, url: '', error: '未配置 OneBot HTTP 地址' };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, url: '', error: `OneBot HTTP 地址格式无效：${trimmed}` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, url: '', error: 'OneBot HTTP 地址仅支持 http/https 协议' };
  }
  const host = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host)) {
    return {
      ok: false,
      url: '',
      error: `安全限制：OneBot HTTP 仅允许本机回环地址 (127.0.0.1 / localhost / ::1)，已拒绝 ${host}`,
    };
  }
  const cleanUrl = parsed.toString().replace(/\/+$/, '');
  return { ok: true, url: cleanUrl, error: '' };
}

function collectCandidateConfigDirs(baseDir, homeDir) {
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
    } catch {
      // ignore inaccessible path
    }
  };
  if (baseDir) {
    pushIfExists(path.join(baseDir, 'config'));
    pushIfExists(baseDir);
  }
  return dirs;
}

export function discoverOneBotFromDir(configDir, homeDir) {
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
          token: typeof srv.token === 'string' ? srv.token.trim() : '',
          source: `napcat:${maskConfigFileName(fileName)}`,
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
          token: typeof impl.AccessToken === 'string' ? impl.AccessToken.trim() : '',
          source: `lagrange:${maskConfigFileName(fileName)}`,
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
            token: typeof conn.token === 'string'
              ? conn.token.trim()
              : (typeof ob11.token === 'string' ? ob11.token.trim() : ''),
            source: `llonebot:${maskConfigFileName(fileName)}`,
          };
          if (isLoopbackHost(host)) return candidate;
          if (!fallback) fallback = candidate;
        }
      }

      if (ob11.enableHttp === true && isValidPort(ob11.httpPort)) {
        const host = normalizeConnectHost(ob11.httpHost || '127.0.0.1');
        const candidate = {
          url: `http://${host}:${Number(ob11.httpPort)}`,
          token: typeof ob11.token === 'string'
            ? ob11.token.trim()
            : (typeof parsed.token === 'string' ? parsed.token.trim() : ''),
          source: `llonebot:${maskConfigFileName(fileName)}`,
        };
        if (isLoopbackHost(host)) return candidate;
        if (!fallback) fallback = candidate;
      }
    }
  }

  return fallback;
}

function readHostConfigObject(paths) {
  const candidates = [];
  if (paths?.dataDir) {
    candidates.push(path.join(paths.dataDir, 'config.json'));
  }
  if (paths?.runtimeDir) {
    candidates.push(path.join(path.dirname(paths.runtimeDir), 'config.json'));
  }

  const seen = new Set();
  for (const cfgPath of candidates) {
    const resolved = path.resolve(cfgPath);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    const parsed = readJsonSafe(resolved);
    if (parsed && typeof parsed === 'object') {
      return { cfg: parsed, filePath: resolved };
    }
  }
  return { cfg: null, filePath: '' };
}

function readBridgeConfigObject(paths) {
  const candidates = [];
  if (paths?.dataDir) {
    candidates.push(path.join(path.dirname(paths.dataDir), 'qq-file-bridge', 'config.json'));
  }
  if (paths?.runtimeDir) {
    const dataParent = path.dirname(path.dirname(paths.runtimeDir));
    candidates.push(path.join(dataParent, 'qq-file-bridge', 'config.json'));
  }
  candidates.push(path.join(os.homedir(), '.gemini', 'qq-file-bridge', 'config.json'));

  const seen = new Set();
  for (const cfgPath of candidates) {
    const resolved = path.resolve(cfgPath);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    const parsed = readJsonSafe(resolved);
    if (parsed && typeof parsed === 'object') {
      return { cfg: parsed, filePath: resolved };
    }
  }
  return { cfg: null, filePath: '' };
}

function inferHomeDirFromPaths(paths) {
  if (paths?.dataDir) {
    const geminiDir = path.dirname(path.resolve(paths.dataDir));
    if (path.basename(geminiDir).toLowerCase() === '.gemini') {
      return path.dirname(geminiDir);
    }
  }
  return os.homedir();
}

function collectFrameworkDirs(hostCfg, bridgeCfg, homeDir) {
  const rawDirs = [];
  if (bridgeCfg) {
    rawDirs.push(bridgeCfg.onebotConfigDir, bridgeCfg.napcatConfigDir);
  }
  if (hostCfg) {
    rawDirs.push(
      hostCfg.onebotConfigDir,
      hostCfg.napcatConfigDir,
      hostCfg?.onebot?.configDir,
      hostCfg?.onebot?.napcatConfigDir,
      hostCfg?.napcat?.configDir,
      hostCfg?.onebot?.launcher?.cwd,
      hostCfg?.onebotLauncher?.configDir,
      hostCfg?.onebotLauncher?.napcatDir,
      hostCfg?.launcher?.napcatDir,
    );
    const exePath = String(hostCfg?.onebot?.launcher?.executablePath || '').trim();
    if (exePath) {
      rawDirs.push(path.dirname(exePath));
    }
  }

  const dirs = [];
  const seen = new Set();
  for (const raw of rawDirs) {
    const expanded = expandHomeDir(raw, homeDir);
    if (!expanded) continue;
    const key = expanded.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    dirs.push(expanded);
  }
  return dirs;
}

export function resolveOneBotConfig(config, paths) {
  const cfg = config && typeof config === 'object' ? config : {};
  const homeDir = inferHomeDirFromPaths(paths);
  const { cfg: hostCfg } = readHostConfigObject(paths);
  const { cfg: bridgeCfg } = readBridgeConfigObject(paths);

  let httpUrl = String(
    cfg.onebotHttpUrl
      || process.env.HACHIOJI_ONEBOT_HTTP_URL
      || process.env.MIKU_ONEBOT_HTTP_URL
      || process.env.QQ_FILE_BRIDGE_ONEBOT_URL
      || process.env.AGY_MULTITURN_ONEBOT_URL
      || '',
  ).trim();
  let accessToken = String(
    cfg.onebotAccessToken
      || process.env.HACHIOJI_ONEBOT_ACCESS_TOKEN
      || process.env.MIKU_ONEBOT_ACCESS_TOKEN
      || process.env.QQ_FILE_BRIDGE_ONEBOT_TOKEN
      || process.env.AGY_MULTITURN_ONEBOT_TOKEN
      || '',
  ).trim();
  let source = httpUrl ? 'extension-config' : '';

  if (!httpUrl && hostCfg) {
    const ob = hostCfg.onebot && typeof hostCfg.onebot === 'object' ? hostCfg.onebot : {};
    const hostUrl = String(
      ob.httpUrl || ob.http_url || ob.apiUrl || hostCfg.onebotHttpUrl || '',
    ).trim();
    if (hostUrl) {
      httpUrl = hostUrl;
      source = 'hakimipara:config.json';
      if (!accessToken) {
        accessToken = String(
          ob.httpAccessToken || ob.accessToken || ob.token || ob.httpToken || '',
        ).trim();
      }
    }
  }

  if (!httpUrl && bridgeCfg) {
    const bridgeUrl = String(
      bridgeCfg.onebotHttpUrl || bridgeCfg.onebotUrl || bridgeCfg.napcatUrl || '',
    ).trim();
    if (bridgeUrl) {
      httpUrl = bridgeUrl;
      source = 'qq-file-bridge:config.json';
      if (!accessToken) {
        const tokenFile = expandHomeDir(
          bridgeCfg.onebotTokenFile || bridgeCfg.napcatTokenFile || '',
          homeDir,
        );
        accessToken = String(
          bridgeCfg.onebotToken
            || bridgeCfg.napcatToken
            || bridgeCfg.token
            || readTokenFileSafe(tokenFile)
            || '',
        ).trim();
      }
    }
  }

  let discovered = null;
  if (!httpUrl || !accessToken) {
    for (const dir of collectFrameworkDirs(hostCfg, bridgeCfg, homeDir)) {
      const found = discoverOneBotFromDir(dir, homeDir);
      if (found) {
        discovered = found;
        break;
      }
    }
  }

  if (!httpUrl && discovered?.url) {
    httpUrl = discovered.url;
    source = discovered.source;
  }
  if (!accessToken && discovered?.token) {
    accessToken = discovered.token;
  }
  if (!accessToken && hostCfg?.onebot) {
    accessToken = String(
      hostCfg.onebot.httpAccessToken
        || hostCfg.onebot.accessToken
        || hostCfg.onebot.token
        || '',
    ).trim();
  }

  const checked = validateLoopbackUrl(httpUrl);
  if (!checked.ok) {
    return {
      ok: false,
      httpUrl: '',
      accessToken: '',
      source,
      error: checked.error,
    };
  }

  return {
    ok: true,
    httpUrl: checked.url,
    accessToken,
    source,
    error: '',
  };
}

export function parseSessionKey(sessionKey) {
  const raw = String(sessionKey || '').trim();
  if (!raw) return null;

  const groupMatch = raw.match(/^(?:qq:)?(?:group|g):(\d+)$/i);
  if (groupMatch) {
    return { type: 'group', id: groupMatch[1] };
  }

  const privateMatch = raw.match(/^(?:qq:)?(?:private|user|dm|p):(\d+)$/i);
  if (privateMatch) {
    return { type: 'private', id: privateMatch[1] };
  }

  return null;
}

export function escapeCqText(text) {
  return String(text ?? '').replace(/\[CQ:/gi, '&#91;CQ:');
}

async function callOneBotApi(obCfg, endpoint, body, timeoutMs = 20_000) {
  const checked = validateLoopbackUrl(obCfg?.httpUrl);
  if (!checked.ok) {
    return { ok: false, data: null, error: checked.error };
  }

  const url = `${checked.url}/${String(endpoint).replace(/^\/+/, '')}`;
  const headers = { 'Content-Type': 'application/json' };
  if (obCfg?.accessToken) {
    headers.Authorization = `Bearer ${obCfg.accessToken}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }

    if (!res.ok) {
      return {
        ok: false,
        data: json,
        error: `HTTP ${res.status}: ${(json?.message || text || res.statusText).slice(0, 180)}`,
      };
    }

    if (json && typeof json === 'object') {
      const failed = json.status === 'failed'
        || (typeof json.retcode === 'number' && json.retcode !== 0);
      if (failed) {
        return {
          ok: false,
          data: json,
          error: String(json.wording || json.message || `OneBot retcode=${json.retcode}`),
        };
      }
    }

    return { ok: true, data: json, error: '' };
  } catch (err) {
    return {
      ok: false,
      data: null,
      error: err?.name === 'AbortError'
        ? `OneBot 请求超时 (${timeoutMs}ms)`
        : String(err?.message || err),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function sendText(obCfg, sessionKey, text) {
  const target = parseSessionKey(sessionKey);
  if (!target) {
    return { ok: false, messageId: null, error: `无法解析会话标识：${sessionKey}` };
  }

  const safeText = escapeCqText(text);
  const endpoint = target.type === 'group' ? 'send_group_msg' : 'send_private_msg';
  const payload = target.type === 'group'
    ? { group_id: Number(target.id), message: safeText }
    : { user_id: Number(target.id), message: safeText };

  const resp = await callOneBotApi(obCfg, endpoint, payload, 15_000);
  if (!resp.ok) {
    return { ok: false, messageId: null, error: resp.error };
  }

  return { ok: true, messageId: resp.data?.data?.message_id ?? null, error: '' };
}

function validateAudioFile(filePath) {
  const resolvedFile = path.resolve(String(filePath || ''));
  if (!resolvedFile || !fs.existsSync(resolvedFile)) {
    return { ok: false, resolvedFile: '', size: 0, error: '音频文件不存在' };
  }
  const stat = fs.statSync(resolvedFile);
  if (!stat.isFile() || stat.size <= 0) {
    return { ok: false, resolvedFile: '', size: 0, error: '音频文件为空或无效' };
  }
  if (stat.size > MAX_AUDIO_BYTES) {
    return {
      ok: false,
      resolvedFile: '',
      size: stat.size,
      error: `音频体积 ${(stat.size / (1024 * 1024)).toFixed(1)} MB 超过 20 MB 限制`,
    };
  }
  return { ok: true, resolvedFile, size: stat.size, error: '' };
}

function sanitizeDisplayName(displayName, fallbackPath) {
  const base = String(displayName || path.basename(fallbackPath) || 'vocal-cover.mp3')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .trim();
  const safe = base || 'vocal-cover.mp3';
  return safe.toLowerCase().endsWith('.mp3') ? safe : `${safe}.mp3`;
}

export async function sendVoiceRecord(obCfg, sessionKey, filePath) {
  const target = parseSessionKey(sessionKey);
  if (!target) {
    return { ok: false, method: '', error: `无法解析会话标识：${sessionKey}` };
  }

  const checkedFile = validateAudioFile(filePath);
  if (!checkedFile.ok) {
    return { ok: false, method: '', error: checkedFile.error };
  }

  let base64Audio = '';
  try {
    base64Audio = fs.readFileSync(checkedFile.resolvedFile).toString('base64');
  } catch (err) {
    return { ok: false, method: '', error: `读取语音文件失败：${err?.message || err}` };
  }

  const msgEndpoint = target.type === 'group' ? 'send_group_msg' : 'send_private_msg';
  const recordSegments = [
    {
      type: 'record',
      data: { file: `base64://${base64Audio}` },
    },
  ];
  const voicePayload = target.type === 'group'
    ? { group_id: Number(target.id), message: recordSegments }
    : { user_id: Number(target.id), message: recordSegments };

  const voiceRes = await callOneBotApi(obCfg, msgEndpoint, voicePayload, 60_000);
  if (voiceRes.ok) {
    return { ok: true, method: 'voice', error: '' };
  }
  return { ok: false, method: '', error: voiceRes.error };
}

async function uploadMp3Only(obCfg, sessionKey, filePath, displayName) {
  const target = parseSessionKey(sessionKey);
  if (!target) {
    return { ok: false, method: '', error: `无法解析会话标识：${sessionKey}` };
  }

  const checkedFile = validateAudioFile(filePath);
  if (!checkedFile.ok) {
    return { ok: false, method: '', error: checkedFile.error };
  }

  const safeName = sanitizeDisplayName(displayName, checkedFile.resolvedFile);
  const uploadEndpoint = target.type === 'group' ? 'upload_group_file' : 'upload_private_file';
  const uploadPayload = target.type === 'group'
    ? { group_id: Number(target.id), file: checkedFile.resolvedFile, name: safeName }
    : { user_id: Number(target.id), file: checkedFile.resolvedFile, name: safeName };

  const uploadRes = await callOneBotApi(obCfg, uploadEndpoint, uploadPayload, 60_000);
  if (uploadRes.ok) {
    return { ok: true, method: 'file', error: '' };
  }
  return { ok: false, method: '', error: uploadRes.error };
}

export async function sendAudioFile(
  obCfg,
  sessionKey,
  filePath,
  displayName,
  { fallbackToVoice = true } = {},
) {
  const fileRes = await uploadMp3Only(obCfg, sessionKey, filePath, displayName);
  if (fileRes.ok || !fallbackToVoice) {
    return fileRes;
  }

  const voiceRes = await sendVoiceRecord(obCfg, sessionKey, filePath);
  if (voiceRes.ok) {
    return voiceRes;
  }

  return {
    ok: false,
    method: '',
    error: `文件上传失败 (${fileRes.error})；语音降级亦失败 (${voiceRes.error})`,
  };
}

export async function deliverCoverAudio(
  obCfg,
  sessionKey,
  filePath,
  displayName,
  { deliveryMode = 'auto', clipMode = 'chorus', fallback = true } = {},
) {
  const mode = String(deliveryMode || 'auto').trim().toLowerCase();
  const preferVoice = mode === 'voice' || (mode === 'auto' && clipMode !== 'full');

  if (preferVoice) {
    const voiceRes = await sendVoiceRecord(obCfg, sessionKey, filePath);
    if (voiceRes.ok || !fallback) {
      return voiceRes;
    }
    const fileRes = await uploadMp3Only(obCfg, sessionKey, filePath, displayName);
    if (fileRes.ok) {
      return fileRes;
    }
    return {
      ok: false,
      method: '',
      error: `语音条发送失败 (${voiceRes.error})；MP3 文件降级亦失败 (${fileRes.error})`,
    };
  }

  return sendAudioFile(obCfg, sessionKey, filePath, displayName, {
    fallbackToVoice: fallback,
  });
}

export function listHostQqTargets(paths = {}) {
  const dataDir = paths?.dataDir ? path.resolve(paths.dataDir) : '';
  const cfgPath = dataDir ? path.join(dataDir, 'config.json') : '';
  if (!cfgPath || !fs.existsSync(cfgPath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
    const targets = [];
    const seen = new Set();
    const pushTarget = (key, label, isOwner = false) => {
      if (!key || seen.has(key)) return;
      seen.add(key);
      targets.push({ key, label, isOwner });
    };

    const ownerQQ = String(raw?.ownerQQ || '').trim();
    if (/^\d{5,15}$/.test(ownerQQ)) {
      pushTarget(`private:${ownerQQ}`, `👤 主人 QQ (${ownerQQ})`, true);
    }

    const privList = Array.isArray(raw?.allow?.private) ? raw.allow.private : [];
    for (const item of privList) {
      const id = String(item || '').trim();
      if (/^\d{5,15}$/.test(id)) {
        pushTarget(`private:${id}`, `💬 私聊 (${id})`, id === ownerQQ);
      }
    }

    const grpList = Array.isArray(raw?.allow?.groups) ? raw.allow.groups : [];
    for (const item of grpList) {
      const id = String(item || '').trim();
      if (/^\d{5,15}$/.test(id)) {
        pushTarget(`group:${id}`, `👥 群聊 (${id})`, false);
      }
    }

    return targets;
  } catch {
    return [];
  }
}
