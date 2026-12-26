import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { appendStoreLog, loadStore, updateStore } from './store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.join(__dirname, 'scripts');
const WIN_PROBE_PS1 = path.join(SCRIPTS_DIR, 'win-probe.ps1');
const QQ_HELPER_PS1 = path.join(SCRIPTS_DIR, 'qq-login-helper.ps1');
const SNOWLUMA_SILENT_PS1 = path.join(SCRIPTS_DIR, 'launch-snowluma-silent.ps1');

let activeRunPromise = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function execFileAsync(file, args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
        ...options,
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          error: err ? err.message : null,
        });
      },
    );
  });
}

function extractLastJson(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function isTcpPortOpen(port, host = '127.0.0.1', timeoutMs = 350) {
  return new Promise((resolve) => {
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      resolve(false);
      return;
    }
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    const socket = net.createConnection({ port: p, host });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

export function checkHttpReachable(urlStr, timeoutMs = 500) {
  return new Promise((resolve) => {
    try {
      const req = http.get(urlStr, { timeout: timeoutMs }, (res) => {
        res.resume();
        resolve({ ok: true, statusCode: res.statusCode || 200 });
      });
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, statusCode: 0, error: 'timeout' });
      });
      req.on('error', (err) => {
        resolve({ ok: false, statusCode: 0, error: err.message });
      });
    } catch (err) {
      resolve({ ok: false, statusCode: 0, error: err.message });
    }
  });
}

function checkOneBotHttpStatus(urlStr, timeoutMs = 1200) {
  return new Promise((resolve) => {
    try {
      const req = http.get(urlStr, { timeout: timeoutMs }, (res) => {
        const code = res.statusCode || 0;
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (body.length < 4096) body += chunk;
        });
        res.on('end', () => {
          if (code === 401 || code === 403) {
            resolve({ ok: true, statusCode: code, reportedOffline: false });
            return;
          }
          if (code >= 200 && code < 300) {
            let reportedOffline = false;
            try {
              const parsed = JSON.parse(body);
              if (parsed?.data && parsed.data.online === false) {
                reportedOffline = true;
              }
            } catch {}
            resolve({ ok: true, statusCode: code, reportedOffline });
            return;
          }
          resolve({ ok: false, statusCode: code, reportedOffline: false, error: `HTTP ${code}` });
        });
      });
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, statusCode: 0, reportedOffline: false, error: 'timeout' });
      });
      req.on('error', (err) => {
        resolve({ ok: false, statusCode: 0, reportedOffline: false, error: err.message });
      });
    } catch (err) {
      resolve({ ok: false, statusCode: 0, reportedOffline: false, error: err.message });
    }
  });
}

export function detectSnowLumaActiveAccounts(dirPath) {
  if (!dirPath) return { ok: false, logFile: '', activeUins: [], activeAccounts: [] };
  const logsDir = path.join(dirPath, 'logs');
  let files = [];
  try {
    files = fs.readdirSync(logsDir)
      .filter((n) => /^snowluma-\d{4}-\d{2}-\d{2}\.log$/i.test(n))
      .sort()
      .reverse();
  } catch {
    return { ok: false, logFile: '', activeUins: [], activeAccounts: [] };
  }
  if (files.length === 0) {
    return { ok: false, logFile: '', activeUins: [], activeAccounts: [] };
  }

  const MAX_TAIL_BYTES = 512 * 1024;
  const latestFile = path.join(logsDir, files[0]);
  let text = '';
  try {
    const st = fs.statSync(latestFile);
    const size = st.size;
    const readSize = Math.min(size, MAX_TAIL_BYTES);
    const start = Math.max(0, size - readSize);
    const fd = fs.openSync(latestFile, 'r');
    try {
      const buf = Buffer.alloc(readSize);
      fs.readSync(fd, buf, 0, readSize, start);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { ok: false, logFile: latestFile, activeUins: [], activeAccounts: [] };
  }

  const activeSet = new Set();
  const nickByUin = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine) continue;
    if (rawLine.includes('[App] SnowLuma starting')) {
      activeSet.clear();
      continue;
    }
    let m = rawLine.match(/\[Hook\]\s+login detected:\s+PID=\d+\s+UIN=(\d+)/i);
    if (m) { activeSet.add(m[1]); continue; }
    m = rawLine.match(/\[(?:Bridge|OneBot)\]\s+session started:\s+UIN=(\d+)/i);
    if (m) { activeSet.add(m[1]); continue; }
    m = rawLine.match(/\[(?:Bridge|OneBot)\]\s+session closed:\s+UIN=(\d+)/i);
    if (m) { activeSet.delete(m[1]); continue; }
    m = rawLine.match(/\[Bridge\]\s+self info[^:]*:\s+UIN=(\d+)\b.*?nickname=(.+)$/i);
    if (m) {
      const nick = String(m[2] || '').trim();
      if (nick) nickByUin.set(m[1], nick);
    }
  }

  const activeUins = [...activeSet];
  const activeAccounts = activeUins.map((uin) => ({
    uin,
    nickname: nickByUin.get(uin) || '',
  }));
  return {
    ok: true,
    logFile: files[0],
    activeUins,
    activeAccounts,
  };
}

export async function probeSnowLumaQuick(slCfg = {}) {
  const webuiUrl = slCfg.webuiUrl || `http://127.0.0.1:${slCfg.webuiPort || 5099}`;
  const httpPort = Number(slCfg.onebotHttpPort) || 3000;
  const wsPort = Number(slCfg.onebotWsPort) || 3001;
  const httpStatusUrl = `http://127.0.0.1:${httpPort}/get_status`;

  const [web, obHttp, obWs] = await Promise.all([
    checkHttpReachable(webuiUrl, 1200),
    checkOneBotHttpStatus(httpStatusUrl, 1200),
    isTcpPortOpen(wsPort, '127.0.0.1', 700),
  ]);

  const webuiOk = Boolean(web.ok && web.statusCode >= 200 && web.statusCode < 500);
  return {
    webuiOk,
    webuiStatus: web.statusCode || 0,
    onebotHttpOk: Boolean(obHttp.ok),
    onebotHttpStatus: obHttp.statusCode || 0,
    onebotWsOk: Boolean(obWs),
    reportedOffline: Boolean(obHttp.reportedOffline),
  };
}

export async function stopHungSnowLuma(dirPath) {
  if (process.platform !== 'win32' || !dirPath) {
    return { ok: true, killedPids: [] };
  }
  const ps = [
    "$ErrorActionPreference='SilentlyContinue'",
    "$dir = [string]$env:HAKIMI_SL_DIR",
    "if ([string]::IsNullOrWhiteSpace($dir)) { '{\"ok\":true,\"killedPids\":[]}'; exit 0 }",
    "$sep = [string][char]92",
    "$dirNorm = $dir.Trim().Replace('/', $sep).TrimEnd([char[]]@($sep, '/'))",
    "if (-not $dirNorm -or $dirNorm -match '^[A-Za-z]:$') { '{\"ok\":true,\"killedPids\":[]}'; exit 0 }",
    "$dirPrefix = $dirNorm + $sep",
    "$killed = @()",
    "$procs = Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" -ErrorAction SilentlyContinue",
    "foreach ($p in $procs) {",
    "  $exe = [string]$p.ExecutablePath",
    "  $cmd = [string]$p.CommandLine",
    "  $exeNorm = if ($exe) { $exe.Replace('/', $sep) } else { '' }",
    "  $cmdNorm = if ($cmd) { $cmd.Replace('/', $sep) } else { '' }",
    "  $matchExe = $exeNorm -and $exeNorm.StartsWith($dirPrefix, [System.StringComparison]::OrdinalIgnoreCase)",
    "  $matchCmd = $false",
    "  if ($cmdNorm) {",
    "    $tokens = New-Object System.Collections.Generic.List[string]",
    "    $sb = New-Object System.Text.StringBuilder",
    "    $inSingle = $false",
    "    $inDouble = $false",
    "    $hasTok = $false",
    "    for ($i = 0; $i -lt $cmdNorm.Length; $i++) {",
    "      $ch = $cmdNorm[$i]",
    "      if ($inSingle) {",
    "        if ($ch -eq [char]39) { $inSingle = $false } else { [void]$sb.Append($ch) }",
    "      } elseif ($inDouble) {",
    "        if ($ch -eq [char]34) { $inDouble = $false } else { [void]$sb.Append($ch) }",
    "      } elseif ($ch -eq [char]39) {",
    "        $inSingle = $true",
    "        $hasTok = $true",
    "      } elseif ($ch -eq [char]34) {",
    "        $inDouble = $true",
    "        $hasTok = $true",
    "      } elseif ([char]::IsWhiteSpace($ch)) {",
    "        if ($hasTok) {",
    "          [void]$tokens.Add($sb.ToString())",
    "          [void]$sb.Clear()",
    "          $hasTok = $false",
    "        }",
    "      } else {",
    "        [void]$sb.Append($ch)",
    "        $hasTok = $true",
    "      }",
    "    }",
    "    if ($hasTok) { [void]$tokens.Add($sb.ToString()) }",
    "    $evalFlags = @('-e','--eval','-p','--print')",
    "    $valFlags = @('-r','--require','--import','--loader','--experimental-loader','--env-file','--env-file-if-exists','--conditions','-C','--input-type','--title','--max-old-space-size','--inspect','--inspect-brk','--watch-path','--dns-result-order','--redirect-warnings','--diagnostic-dir','--heapsnapshot-signal','--openssl-config','--icu-data-dir','--cpu-prof-dir','--heap-prof-dir')",
    "    $entryArg = ''",
    "    for ($ti = 1; $ti -lt $tokens.Count; $ti++) {",
    "      $tk = $tokens[$ti]",
    "      if ($tk -eq '--') {",
    "        if (($ti + 1) -lt $tokens.Count) { $entryArg = $tokens[$ti + 1] }",
    "        break",
    "      }",
    "      if ($tk.StartsWith('-')) {",
    "        $flagName = if ($tk.IndexOf('=') -ge 0) { $tk.Substring(0, $tk.IndexOf('=')) } else { $tk }",
    "        if ($evalFlags -contains $flagName) { $entryArg = ''; break }",
    "        if (($tk.IndexOf('=') -lt 0) -and ($valFlags -contains $tk)) { $ti++ }",
    "        continue",
    "      }",
    "      $entryArg = $tk",
    "      break",
    "    }",
    "    if ($entryArg -and [System.IO.Path]::IsPathRooted($entryArg)) {",
    "      try { $entryArg = [System.IO.Path]::GetFullPath($entryArg) } catch {}",
    "    }",
    "    if ($entryArg -and $entryArg.StartsWith($dirPrefix, [System.StringComparison]::OrdinalIgnoreCase) -and $entryArg.EndsWith($sep + 'index.mjs', [System.StringComparison]::OrdinalIgnoreCase)) {",
    "      $matchCmd = $true",
    "    }",
    "  }",
    "  if ($matchExe -or $matchCmd) {",
    "    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue",
    "    $killed += [int]$p.ProcessId",
    "  }",
    "}",
    "@{ ok = $true; killedPids = $killed } | ConvertTo-Json -Compress",
  ].join('\n');
  const res = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
    {
      timeout: 10000,
      env: { ...process.env, HAKIMI_SL_DIR: String(dirPath) },
    },
  );
  const parsed = extractLastJson(res.stdout);
  return parsed && typeof parsed === 'object' ? parsed : { ok: res.ok, killedPids: [] };
}

export async function sendDesktopNotification(title, message) {
  if (process.platform !== 'win32') return { ok: false };
  const ps = [
    "$ErrorActionPreference='SilentlyContinue'",
    "$t = [string]$env:HAKIMI_TOAST_TITLE",
    "$m = [string]$env:HAKIMI_TOAST_MSG",
    "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null",
    "$tmpl = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
    "$nodes = $tmpl.GetElementsByTagName('text')",
    "$nodes.Item(0).AppendChild($tmpl.CreateTextNode($t)) > $null",
    "$nodes.Item(1).AppendChild($tmpl.CreateTextNode($m)) > $null",
    "$toast = [Windows.UI.Notifications.ToastNotification]::new($tmpl)",
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Windows PowerShell').Show($toast)",
    "'{\"ok\":true}'",
  ].join('; ');
  const res = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
    {
      timeout: 8000,
      env: {
        ...process.env,
        HAKIMI_TOAST_TITLE: String(title || '哈基米自愈提醒').slice(0, 80),
        HAKIMI_TOAST_MSG: String(message || '').slice(0, 240),
      },
    },
  );
  return { ok: res.ok };
}

function resolveHakimiDataDir() {
  const candidates = [];
  if (process.env.QQ_CAT_DATA_DIR) {
    candidates.push(path.resolve(process.env.QQ_CAT_DATA_DIR));
  }
  const home = os.homedir();
  const normHome = home.replace(/\\/g, '/').replace(/\/+$/, '');
  if (/\/state\/plugin-sandbox-home$/i.test(normHome)) {
    candidates.push(path.resolve(home, '..', '..'));
  }
  if (process.env.USERPROFILE && !process.env.USERPROFILE.includes('plugin-sandbox-home')) {
    candidates.push(path.join(process.env.USERPROFILE, '.gemini', 'agy-hakimipara'));
  }
  candidates.push(path.join(home, '.gemini', 'agy-hakimipara'));
  candidates.push(path.resolve(home, '..', '..'));
  for (const dir of candidates) {
    try {
      if (dir && fs.existsSync(path.join(dir, 'state', 'console-token'))) return dir;
    } catch {}
  }
  return candidates[0] || path.join(home, '.gemini', 'agy-hakimipara');
}

function readConsoleEndpoint() {
  const dataDir = resolveHakimiDataDir();
  let port = 3120;
  try {
    const cfgRaw = fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(cfgRaw);
    const p = Number(parsed?.consolePort);
    if (Number.isInteger(p) && p > 0 && p <= 65535) port = p;
  } catch {}
  let token = '';
  try {
    token = fs.readFileSync(path.join(dataDir, 'state', 'console-token'), 'utf8').trim();
  } catch {}
  return { port, token };
}

function consoleApiRequest(pathname, { method = 'GET', body = null, timeoutMs = 4500 } = {}) {
  const { port, token } = readConsoleEndpoint();
  if (!token) {
    return Promise.resolve({ ok: false, statusCode: 0, error: 'console_token_missing' });
  }
  const payload = body !== null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
  return new Promise((resolve) => {
    try {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: pathname,
          method,
          timeout: timeoutMs,
          headers: {
            'x-console-token': token,
            ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
          },
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            if (raw.length < 65536) raw += chunk;
          });
          res.on('end', () => {
            const code = res.statusCode || 0;
            let json = null;
            try { json = JSON.parse(raw); } catch {}
            resolve({
              ok: code >= 200 && code < 300,
              statusCode: code,
              data: json,
              error: code >= 200 && code < 300 ? null : (json?.error || `HTTP ${code}`),
            });
          });
        },
      );
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, statusCode: 0, error: 'timeout' });
      });
      req.on('error', (err) => {
        resolve({ ok: false, statusCode: 0, error: err.message });
      });
      if (payload) req.write(payload);
      req.end();
    } catch (err) {
      resolve({ ok: false, statusCode: 0, error: err.message });
    }
  });
}

export async function probeWechatBridgeStatus() {
  const res = await consoleApiRequest('/api/wechat/whale/status', { method: 'GET', timeoutMs: 3000 });
  if (!res.ok || !res.data) {
    return {
      ok: false,
      consoleReachable: false,
      online: false,
      launcherRunning: false,
      wechatPid: 0,
      accountOk: false,
      heartbeatAgeSec: -1,
      error: res.error || 'unreachable',
    };
  }
  const d = res.data;
  const hb = Number(d.lastHeartbeatAt) || 0;
  const heartbeatAgeSec = hb > 0 ? Math.max(0, Math.round((Date.now() - hb) / 100) / 10) : -1;
  return {
    ok: true,
    consoleReachable: true,
    online: Boolean(d.online),
    launcherRunning: Boolean(d.launcher?.running),
    wechatPid: Number(d.wechatPid) || 0,
    accountOk: d.accountOk !== false,
    accountWhy: String(d.accountWhy || ''),
    heartbeatAgeSec,
    error: null,
  };
}

export async function restartWhaleBridge() {
  const res = await consoleApiRequest('/api/wechat/whale/launcher/action', {
    method: 'POST',
    body: { action: 'restart' },
    timeoutMs: 15000,
  });
  return {
    ok: Boolean(res.ok),
    error: res.error || null,
  };
}

export async function sendCrossPlatformAlert({ targetKey, message }) {
  const key = String(targetKey || '').trim();
  const isWechat = key.startsWith('wechat:');
  const isQq = key.startsWith('qq:');
  if (!isWechat && !isQq) {
    return { ok: false, error: 'invalid_target_key' };
  }
  const platform = isWechat ? 'wechat' : 'qq';
  const cleanMsg = isWechat
    ? String(message || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 420)
    : String(message || '').trim().slice(0, 600);
  if (!cleanMsg) {
    return { ok: false, error: 'empty_message' };
  }
  const injectText = `请将下面【待发送原文】原封不动地直接发送到当前会话（不要改写、不要增删内容、不要额外评论，${isWechat ? '保持单行不要加换行符，' : ''}直接调用发送工具发出去）：\n\n${cleanMsg}`;
  const res = await consoleApiRequest('/api/live/inject', {
    method: 'POST',
    body: { key, platform, text: injectText },
    timeoutMs: 12000,
  });
  return {
    ok: Boolean(res.ok),
    platform,
    targetKey: key,
    error: res.error || null,
  };
}

// ── 梯子（代理）检测 + 绕过代理直连 OneBot 发消息（断开 Google 仍可独立运行） ──

function readOneBotEndpoint() {
  const dataDir = resolveHakimiDataDir();
  let httpUrl = '';
  let token = '';
  let ownerQQ = '';
  try {
    const cfgRaw = fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(cfgRaw);
    const ob = parsed?.onebot || {};
    httpUrl = String(ob.httpUrl || '').trim().replace(/\/+$/, '');
    token = String(ob.httpAccessToken || ob.accessToken || '').trim();
    if (parsed?.ownerQQ !== undefined && parsed?.ownerQQ !== null) {
      ownerQQ = String(parsed.ownerQQ).trim();
    }
  } catch {}
  if (!httpUrl) {
    try {
      const st = loadStore();
      const port = Number(st?.builtins?.snowluma?.onebotHttpPort) || 3000;
      httpUrl = `http://127.0.0.1:${port}`;
    } catch {
      httpUrl = 'http://127.0.0.1:3000';
    }
  }
  return { httpUrl, token, ownerQQ };
}

function sanitizeOneBotPublicUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    u.username = '';
    u.password = '';
    const sensitiveKeys = new Set([
      'access_token',
      'token',
      'authorization',
      'auth',
      'key',
      'api_key',
      'secret',
      'password',
      'passwd',
    ]);
    for (const k of [...u.searchParams.keys()]) {
      if (sensitiveKeys.has(k.toLowerCase())) {
        u.searchParams.delete(k);
      }
    }
    const out = u.toString();
    return u.pathname === '/' && !u.search && !u.hash ? out.replace(/\/$/, '') : out;
  } catch {
    return s.replace(/\/\/[^/@\s]+@/, '//');
  }
}

function isLoopbackHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h) return false;
  if (h === 'localhost' || h === '::1') return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(h)) return true;
  if (/^::ffff:127(?:\.\d{1,3}){3}$/.test(h)) return true;
  if (/^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(h)) return true;
  return false;
}

export function getOneBotPublicInfo() {
  const ep = readOneBotEndpoint();
  return {
    httpUrl: sanitizeOneBotPublicUrl(ep.httpUrl),
    hasToken: Boolean(ep.token),
    ownerQQ: ep.ownerQQ,
  };
}

/**
 * 绕过一切环境变量与系统代理，直接调用本地 OneBot v11 HTTP 接口发送私聊消息。
 * 完全不依赖 Google / Antigravity LLM，断梯子时只要本地 OneBot 与国内 QQ 在线即可发出报警。
 */
export function sendDirectOneBotPrivateMessage({ userId, message, timeoutMs = 8000 } = {}) {
  const ep = readOneBotEndpoint();
  const targetStr = String(userId || ep.ownerQQ || '').trim();
  const cleanMsg = String(message || '').trim().slice(0, 800);
  if (!/^[1-9]\d{4,12}$/.test(targetStr)) {
    return Promise.resolve({ ok: false, error: `无效的目标 QQ 号: ${targetStr || '未配置'}` });
  }
  if (!cleanMsg) {
    return Promise.resolve({ ok: false, error: '消息内容不能为空' });
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(ep.httpUrl);
    parsedUrl.pathname = `${parsedUrl.pathname.replace(/\/+$/, '')}/send_private_msg`;
  } catch {
    return Promise.resolve({ ok: false, error: `无效的 OneBot HTTP 地址: ${sanitizeOneBotPublicUrl(ep.httpUrl)}` });
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return Promise.resolve({ ok: false, error: `不支持的 OneBot 协议: ${parsedUrl.protocol}` });
  }
  if (parsedUrl.protocol === 'http:' && !isLoopbackHost(parsedUrl.hostname)) {
    return Promise.resolve({
      ok: false,
      error: `拒绝向非回环地址 (${parsedUrl.hostname}) 使用明文 HTTP 发送 OneBot 消息，请改用 HTTPS`,
    });
  }
  const safePublicUrl = sanitizeOneBotPublicUrl(ep.httpUrl);
  const client = parsedUrl.protocol === 'https:' ? https : http;
  const effectiveTimeoutMs = Math.max(2000, Number(timeoutMs) || 8000);
  const payload = Buffer.from(
    JSON.stringify({ user_id: Number(targetStr), message: cleanMsg }),
    'utf8',
  );
  const headers = {
    'content-type': 'application/json',
    'content-length': payload.length,
    ...(ep.token ? { authorization: `Bearer ${ep.token}` } : {}),
  };

  return new Promise((resolve) => {
    let settled = false;
    let req = null;
    let resRef = null;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimer);
      if (!res?.ok) {
        try { resRef?.destroy(); } catch {}
        try { req?.destroy(); } catch {}
      }
      resolve(res);
    };
    const totalTimer = setTimeout(() => {
      finish({ ok: false, statusCode: 0, error: 'onebot_timeout' });
    }, effectiveTimeoutMs);
    try {
      req = client.request(
        {
          protocol: parsedUrl.protocol,
          hostname: parsedUrl.hostname,
          port: parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80),
          path: parsedUrl.pathname + parsedUrl.search,
          method: 'POST',
          agent: false, // 强制直连，不复用或走任何代理 agent
          headers,
          timeout: effectiveTimeoutMs,
        },
        (res) => {
          resRef = res;
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            if (raw.length < 32768) raw += chunk;
          });
          res.on('aborted', () => {
            finish({ ok: false, statusCode: res.statusCode || 0, error: 'onebot_response_aborted' });
          });
          res.on('error', (err) => {
            finish({ ok: false, statusCode: res.statusCode || 0, error: err?.message || 'onebot_response_error' });
          });
          res.on('close', () => {
            if (!settled && !res.complete) {
              finish({ ok: false, statusCode: res.statusCode || 0, error: 'onebot_response_closed_early' });
            }
          });
          res.on('end', () => {
            const code = res.statusCode || 0;
            const trimmed = raw.trim();
            if (!trimmed) {
              finish({ ok: false, statusCode: code, error: `OneBot 响应为空 (HTTP ${code})` });
              return;
            }
            let json = null;
            try {
              json = JSON.parse(trimmed);
            } catch {
              finish({ ok: false, statusCode: code, error: `OneBot 响应不是有效 JSON (HTTP ${code})` });
              return;
            }
            if (!json || typeof json !== 'object' || Array.isArray(json)) {
              finish({ ok: false, statusCode: code, error: `OneBot 响应格式异常 (HTTP ${code})` });
              return;
            }
            if (code < 200 || code >= 300) {
              finish({ ok: false, statusCode: code, error: json.wording || json.message || `HTTP ${code}` });
              return;
            }
            const hasOkStatus = json.status === 'ok';
            const hasOkRetcode = json.retcode === 0;
            const badStatus = json.status !== undefined && json.status !== 'ok';
            const badRetcode = json.retcode !== undefined && json.retcode !== 0;
            if (badStatus || badRetcode || (!hasOkStatus && !hasOkRetcode)) {
              finish({
                ok: false,
                statusCode: code,
                error: `OneBot 响应未确认成功 (status=${json.status ?? 'missing'}, retcode=${json.retcode ?? 'missing'}): ${json.wording || json.message || ''}`.trim(),
              });
              return;
            }
            finish({
              ok: true,
              statusCode: code,
              targetQQ: targetStr,
              messageId: json?.data?.message_id ?? null,
              httpUrl: safePublicUrl,
            });
          });
        },
      );
      req.on('timeout', () => {
        finish({ ok: false, statusCode: 0, error: 'onebot_timeout' });
      });
      req.on('error', (err) => {
        finish({ ok: false, statusCode: 0, error: err?.message || String(err) });
      });
      req.on('close', () => {
        if (!settled && !resRef) {
          finish({ ok: false, statusCode: 0, error: 'onebot_connection_closed' });
        }
      });
      req.write(payload);
      req.end();
    } catch (err) {
      finish({ ok: false, statusCode: 0, error: err?.message || String(err) });
    }
  });
}

function parseProxyServerString(rawServer, { allowMapping = true, targetProtocol = 'https:' } = {}) {
  const s = String(rawServer || '').trim();
  if (!s) return '';
  let picked = s;
  const hasExplicitScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
  if (allowMapping && !hasExplicitScheme) {
    const parts = s.split(';').map((x) => x.trim()).filter(Boolean);
    const hasHttpMapping = parts.some((part) => /^https?\s*=/i.test(part));
    const allProtocolMappings = parts.length > 0 && parts.every((part) => /^(?:https?|ftp|socks\d*)\s*=/i.test(part));
    if (hasHttpMapping || allProtocolMappings) {
      const map = {};
      for (const part of parts) {
        const m = part.match(/^(https?|ftp|socks\d*)\s*=\s*(.+)$/i);
        if (m) {
          map[m[1].toLowerCase()] = m[2].trim();
        }
      }
      if (targetProtocol === 'http:') {
        picked = map.http || map.https || '';
      } else {
        picked = map.https || map.http || '';
      }
      if (!picked && map.socks) {
        picked = /^[a-z][a-z0-9+.-]*:\/\//i.test(map.socks) ? map.socks : `socks://${map.socks}`;
      }
    }
  }
  if (!picked) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(picked)) {
    picked = `http://${picked}`;
  }
  try {
    const u = new URL(picked);
    if (!u.hostname) return '';
    return u.toString();
  } catch {
    return '';
  }
}

async function resolveCurrentSystemProxy(targetUrlStr) {
  let targetProtocol = 'https:';
  try {
    targetProtocol = new URL(targetUrlStr).protocol;
  } catch {}
  const envRaw = String(
    targetProtocol === 'http:'
      ? (process.env.HTTP_PROXY || process.env.http_proxy || process.env.ALL_PROXY || process.env.all_proxy || process.env.HTTPS_PROXY || process.env.https_proxy || '')
      : (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || process.env.ALL_PROXY || process.env.all_proxy || ''),
  ).trim();
  if (envRaw) {
    const noProxy = String(process.env.NO_PROXY || process.env.no_proxy || '').trim();
    if (noProxy) {
      try {
        const host = new URL(targetUrlStr).hostname.toLowerCase();
        const bypassed = noProxy.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)
          .some((rule) => rule === '*' || host === rule || (rule.startsWith('.') && host.endsWith(rule)) || host.endsWith(`.${rule}`));
        if (bypassed) return '';
      } catch {}
    }
    const parsedEnv = parseProxyServerString(envRaw, { allowMapping: false, targetProtocol });
    if (parsedEnv) return parsedEnv;
  }

  if (process.platform !== 'win32') return '';
  const res = await execFileAsync(
    'reg.exe',
    ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
    { timeout: 2500 },
  );
  if (!res.ok || !res.stdout) return '';
  const enableMatch = res.stdout.match(/^\s*ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/im);
  const enabled = enableMatch ? parseInt(enableMatch[1], 16) === 1 : false;
  if (!enabled) return '';
  const serverMatch = res.stdout.match(/^\s*ProxyServer\s+REG_SZ\s+(.+)$/im);
  if (!serverMatch) return '';
  return parseProxyServerString(serverMatch[1], { allowMapping: true, targetProtocol });
}

function checkHttpsViaHttpProxy(targetUrl, proxyUrl, timeoutMs) {
  const startedAt = Date.now();
  const targetPort = Number(targetUrl.port) || 443;
  const isHttpsProxy = proxyUrl.protocol === 'https:';
  const proxyClient = isHttpsProxy ? https : http;
  const proxyHost = proxyUrl.hostname;
  const proxyPort = Number(proxyUrl.port) || (isHttpsProxy ? 443 : 80);
  const reqPath = `${targetUrl.pathname || '/'}${targetUrl.search || ''}`;

  return new Promise((resolve) => {
    let settled = false;
    let connectReq = null;
    let tunnelSocket = null;
    let tlsSocket = null;
    let innerReq = null;
    let innerResRef = null;
    const finish = (out) => {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimer);
      try { innerResRef?.destroy(); } catch {}
      try { innerReq?.destroy(); } catch {}
      try { tlsSocket?.destroy(); } catch {}
      try { tunnelSocket?.destroy(); } catch {}
      try { connectReq?.destroy(); } catch {}
      resolve({ ...out, latencyMs: Date.now() - startedAt, viaProxy: proxyUrl.host });
    };
    const totalTimer = setTimeout(() => finish({ ok: false, statusCode: 0, error: 'timeout' }), timeoutMs);

    try {
      const headers = { Host: `${targetUrl.hostname}:${targetPort}` };
      if (proxyUrl.username) {
        const auth = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password || '')}`;
        headers['Proxy-Authorization'] = `Basic ${Buffer.from(auth).toString('base64')}`;
      }
      connectReq = proxyClient.request({
        hostname: proxyHost,
        port: proxyPort,
        method: 'CONNECT',
        path: `${targetUrl.hostname}:${targetPort}`,
        headers,
        agent: false,
        timeout: timeoutMs,
      });
      connectReq.on('timeout', () => finish({ ok: false, statusCode: 0, error: 'timeout' }));
      connectReq.on('error', (err) => finish({ ok: false, statusCode: 0, error: `proxy_error: ${err?.message || err}` }));
      connectReq.on('connect', (res, socket) => {
        tunnelSocket = socket;
        socket.on('error', (err) => finish({ ok: false, statusCode: 0, error: `tunnel_error: ${err?.message || err}` }));
        if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
          socket.destroy();
          finish({ ok: false, statusCode: res.statusCode || 0, error: `proxy_connect_http_${res.statusCode}` });
          return;
        }
        tlsSocket = tls.connect({
          socket,
          servername: targetUrl.hostname,
        });
        tlsSocket.on('error', (err) => finish({ ok: false, statusCode: 0, error: `tls_error: ${err?.message || err}` }));
        tlsSocket.once('secureConnect', () => {
          if (settled) return;
          const remainingMs = Math.max(800, timeoutMs - (Date.now() - startedAt));
          innerReq = https.request({
            hostname: targetUrl.hostname,
            port: targetPort,
            path: reqPath,
            method: 'GET',
            createConnection: () => tlsSocket,
            headers: {
              'User-Agent': 'Mozilla/5.0 HakimiProxyMonitor/1.2',
              'Cache-Control': 'no-cache',
              Connection: 'close',
            },
            timeout: remainingMs,
          }, (innerRes) => {
            innerResRef = innerRes;
            innerRes.on('error', () => {});
            const code = innerRes.statusCode || 0;
            if (code === 204 || code === 200) {
              finish({ ok: true, statusCode: code, error: null });
            } else {
              finish({ ok: false, statusCode: code, error: `HTTP ${code}` });
            }
          });
          innerReq.on('timeout', () => finish({ ok: false, statusCode: 0, error: 'timeout' }));
          innerReq.on('error', (err) => finish({ ok: false, statusCode: 0, error: err?.message || String(err) }));
          innerReq.end();
        });
      });
      connectReq.end();
    } catch (err) {
      finish({ ok: false, statusCode: 0, error: err?.message || String(err) });
    }
  });
}

function checkHttpViaProxy(targetUrl, proxyUrl, timeoutMs) {
  const startedAt = Date.now();
  const isHttpsProxy = proxyUrl.protocol === 'https:';
  const proxyClient = isHttpsProxy ? https : http;
  const proxyPort = Number(proxyUrl.port) || (isHttpsProxy ? 443 : 80);

  return new Promise((resolve) => {
    let settled = false;
    let req = null;
    let resRef = null;
    const finish = (out) => {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimer);
      try { resRef?.destroy(); } catch {}
      try { req?.destroy(); } catch {}
      resolve({ ...out, latencyMs: Date.now() - startedAt, viaProxy: proxyUrl.host });
    };
    const totalTimer = setTimeout(() => finish({ ok: false, statusCode: 0, error: 'timeout' }), timeoutMs);

    try {
      const headers = {
        Host: targetUrl.host,
        'User-Agent': 'Mozilla/5.0 HakimiProxyMonitor/1.2',
        'Cache-Control': 'no-cache',
        Connection: 'close',
      };
      if (proxyUrl.username) {
        const auth = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password || '')}`;
        headers['Proxy-Authorization'] = `Basic ${Buffer.from(auth).toString('base64')}`;
      }
      req = proxyClient.request(
        {
          hostname: proxyUrl.hostname,
          port: proxyPort,
          path: targetUrl.toString(),
          method: 'GET',
          agent: false,
          timeout: timeoutMs,
          headers,
        },
        (res) => {
          resRef = res;
          res.on('error', () => {});
          const code = res.statusCode || 0;
          if (code === 204 || code === 200) {
            finish({ ok: true, statusCode: code, error: null });
          } else {
            finish({ ok: false, statusCode: code, error: `HTTP ${code}` });
          }
        },
      );
      req.on('timeout', () => finish({ ok: false, statusCode: 0, error: 'timeout' }));
      req.on('error', (err) => finish({ ok: false, statusCode: 0, error: `proxy_error: ${err?.message || err}` }));
      req.end();
    } catch (err) {
      finish({ ok: false, statusCode: 0, error: err?.message || String(err) });
    }
  });
}

function checkUrlDirect(targetUrl, timeoutMs) {
  const startedAt = Date.now();
  const isHttps = targetUrl.protocol === 'https:';
  const client = isHttps ? https : http;
  return new Promise((resolve) => {
    let settled = false;
    let req = null;
    let resRef = null;
    const finish = (out) => {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimer);
      try { resRef?.destroy(); } catch {}
      try { req?.destroy(); } catch {}
      resolve({ ...out, latencyMs: Date.now() - startedAt, viaProxy: '' });
    };
    const totalTimer = setTimeout(() => finish({ ok: false, statusCode: 0, error: 'timeout' }), timeoutMs);
    try {
      req = client.request(
        {
          protocol: targetUrl.protocol,
          hostname: targetUrl.hostname,
          port: targetUrl.port || (isHttps ? 443 : 80),
          path: `${targetUrl.pathname || '/'}${targetUrl.search || ''}`,
          method: 'GET',
          agent: false,
          timeout: timeoutMs,
          headers: {
            'User-Agent': 'Mozilla/5.0 HakimiProxyMonitor/1.2',
            'Cache-Control': 'no-cache',
            Connection: 'close',
          },
        },
        (res) => {
          resRef = res;
          res.on('error', () => {});
          const code = res.statusCode || 0;
          if (code === 204 || code === 200) {
            finish({ ok: true, statusCode: code, error: null });
          } else {
            finish({ ok: false, statusCode: code, error: `HTTP ${code}` });
          }
        },
      );
      req.on('timeout', () => {
        finish({ ok: false, statusCode: 0, error: 'timeout' });
      });
      req.on('error', (err) => {
        finish({ ok: false, statusCode: 0, error: err?.message || String(err) });
      });
      req.end();
    } catch (err) {
      finish({ ok: false, statusCode: 0, error: err?.message || String(err) });
    }
  });
}

export async function checkGoogleConnectivity({
  url = 'https://www.google.com/generate_204',
  timeoutMs = 5000,
} = {}) {
  let targetUrl;
  try {
    targetUrl = new URL(String(url || 'https://www.google.com/generate_204').trim());
  } catch {
    return { ok: false, statusCode: 0, latencyMs: 0, viaProxy: '', error: `无效检测地址: ${url}` };
  }
  const safeTimeout = Math.max(1500, Math.min(30000, Number(timeoutMs) || 5000));
  let proxyStr = '';
  try {
    proxyStr = await resolveCurrentSystemProxy(targetUrl.toString());
  } catch {}

  if (proxyStr) {
    let proxyUrl;
    try {
      proxyUrl = new URL(proxyStr);
    } catch {
      return { ok: false, statusCode: 0, latencyMs: 0, viaProxy: '', error: `无效代理地址: ${proxyStr}` };
    }
    if (proxyUrl.protocol !== 'http:' && proxyUrl.protocol !== 'https:') {
      return { ok: false, statusCode: 0, latencyMs: 0, viaProxy: proxyUrl.host || '', error: `不支持的代理协议: ${proxyUrl.protocol}` };
    }
    if (targetUrl.protocol === 'https:') {
      return await checkHttpsViaHttpProxy(targetUrl, proxyUrl, safeTimeout);
    }
    if (targetUrl.protocol === 'http:') {
      return await checkHttpViaProxy(targetUrl, proxyUrl, safeTimeout);
    }
    return { ok: false, statusCode: 0, latencyMs: 0, viaProxy: proxyUrl.host || '', error: `不支持的检测协议: ${targetUrl.protocol}` };
  }
  return checkUrlDirect(targetUrl, safeTimeout);
}

function parseArgString(raw) {
  const str = String(raw || '').trim();
  if (!str) return [];
  const out = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (quote) {
      if (ch === quote) quote = '';
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function inferProcessName(item) {
  if (item.processName) {
    return item.processName.trim().replace(/\.exe$/i, '').toLowerCase();
  }
  if (item.kind === 'exe' && item.target) {
    const base = path.basename(item.target).replace(/\.exe$/i, '').trim();
    if (base) return base.toLowerCase();
  }
  return '';
}

function confirmSpawn(child) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      child.removeListener('spawn', onSpawn);
      child.removeListener('error', onError);
    };
    const onSpawn = () => {
      if (settled) return;
      settled = true;
      cleanup();
      child.on('error', () => {});
      resolve(child);
    };
    const onError = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    child.once('spawn', onSpawn);
    child.once('error', onError);
  });
}

async function launchDetachedExe(exePath, args = [], { cwd = '', hidden = false } = {}) {
  if (!fs.existsSync(exePath)) {
    throw new Error(`找不到可执行文件: ${exePath}`);
  }
  const workDir = cwd && fs.existsSync(cwd) ? cwd : path.dirname(exePath);
  const child = spawn(exePath, args, {
    cwd: workDir,
    detached: true,
    stdio: 'ignore',
    windowsHide: Boolean(hidden),
  });
  await confirmSpawn(child);
  child.unref();
  return { pid: child.pid || 0, exePath };
}

async function openUrlOrShortcut(target) {
  const child = spawn('cmd.exe', ['/c', 'start', '', target], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  await confirmSpawn(child);
  child.unref();
  return { pid: child.pid || 0, target };
}

async function runWinProbe(extraNames = []) {
  if (process.platform !== 'win32') {
    return {
      timestamp: new Date().toISOString(),
      qq: { running: false, count: 0, pids: [], state: 'stopped' },
      wechat: { running: false, count: 0, pids: [], state: 'stopped' },
      runningByName: {},
    };
  }
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    WIN_PROBE_PS1,
  ];
  const uniqueNames = [...new Set(extraNames.map((n) => String(n || '').trim()).filter(Boolean))];
  if (uniqueNames.length > 0) {
    args.push('-ExtraNames', uniqueNames.join(','));
  }
  const res = await execFileAsync('powershell.exe', args, { timeout: 10000 });
  const parsed = extractLastJson(res.stdout);
  if (!parsed) {
    return {
      timestamp: new Date().toISOString(),
      qq: { running: false, count: 0, pids: [], state: 'stopped' },
      wechat: { running: false, count: 0, pids: [], state: 'stopped' },
      runningByName: {},
      error: (res.stderr || res.error || '探测输出为空').trim(),
    };
  }
  return parsed;
}

export async function probeEnvironment(storeData = null) {
  const st = storeData || loadStore();
  const sl = st.builtins.snowluma;
  const qq = st.builtins.qq;
  const wc = st.builtins.wechat;
  const customItems = Array.isArray(st.customItems) ? st.customItems : [];

  const extraNames = customItems.map(inferProcessName).filter(Boolean);
  const portChecks = [
    isTcpPortOpen(sl.webuiPort || 5099),
    isTcpPortOpen(sl.onebotHttpPort || 3000),
    isTcpPortOpen(sl.onebotWsPort || 3001),
    ...customItems.map((it) => (it.healthPort ? isTcpPortOpen(it.healthPort) : Promise.resolve(false))),
  ];

  const [winProbe, portResults] = await Promise.all([
    runWinProbe(extraNames),
    Promise.all(portChecks),
  ]);

  const [slWeb, slHttp, slWs, ...customPorts] = portResults;
  const runningByName = winProbe.runningByName || {};

  const customStates = {};
  customItems.forEach((item, idx) => {
    const procKey = inferProcessName(item);
    const pids = procKey && Array.isArray(runningByName[procKey]) ? runningByName[procKey] : [];
    const portUp = Boolean(customPorts[idx]);
    const targetExists = item.kind === 'url'
      ? /^https?:\/\//i.test(item.target)
      : Boolean(item.target && fs.existsSync(item.target));
    customStates[item.id] = {
      running: pids.length > 0 || portUp,
      pids,
      portUp,
      targetExists,
    };
  });

  return {
    timestamp: new Date().toISOString(),
    platform: process.platform,
    builtins: {
      snowluma: {
        exists: Boolean(sl.dirPath && fs.existsSync(sl.dirPath)),
        running: Boolean(slWeb || slHttp || slWs),
        webuiListening: Boolean(slWeb),
        onebotHttpListening: Boolean(slHttp),
        onebotWsListening: Boolean(slWs),
      },
      qq: {
        exists: Boolean(qq.exePath && fs.existsSync(qq.exePath)),
        running: Boolean(winProbe.qq?.running),
        state: winProbe.qq?.state || 'stopped',
        pids: winProbe.qq?.pids || [],
      },
      wechat: {
        exists: Boolean(wc.exePath && fs.existsSync(wc.exePath)),
        running: Boolean(winProbe.wechat?.running),
        state: winProbe.wechat?.state || 'stopped',
        pids: winProbe.wechat?.pids || [],
      },
    },
    custom: customStates,
  };
}

async function launchSnowLumaStep(cfg, logFn) {
  const startedAt = Date.now();
  const webuiUrl = cfg.webuiUrl || `http://127.0.0.1:${cfg.webuiPort || 5099}`;
  const already = await checkHttpReachable(webuiUrl, 450);
  if (already.ok) {
    return {
      id: 'snowluma',
      status: 'success',
      durationMs: Date.now() - startedAt,
      message: `SnowLuma 已在线 (${webuiUrl})，自动跳过`,
    };
  }
  if (!cfg.dirPath || !fs.existsSync(cfg.dirPath)) {
    throw new Error(`SnowLuma 目录不存在: ${cfg.dirPath || '未配置'}`);
  }
  const bundledNode = path.join(cfg.dirPath, 'node.exe');
  const nodeBin = fs.existsSync(bundledNode) ? bundledNode : process.execPath;
  const entryScript = path.join(cfg.dirPath, cfg.entryScript || 'index.mjs');
  if (!fs.existsSync(entryScript)) {
    throw new Error(`找不到 SnowLuma 入口脚本: ${entryScript}`);
  }

  logFn('info', 'snowluma', `正在静默启动 SnowLuma: ${cfg.dirPath}`);
  const launchRes = await execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      SNOWLUMA_SILENT_PS1,
      '-NodeExe',
      nodeBin,
      '-EntryScript',
      entryScript,
      '-WorkDir',
      cfg.dirPath,
    ],
    { timeout: 15000 },
  );
  const parsed = extractLastJson(launchRes.stdout);
  if (!parsed || !parsed.ok) {
    throw new Error(`SnowLuma 静默启动失败: ${(launchRes.stderr || launchRes.stdout || launchRes.error || '').trim()}`);
  }

  const deadline = Date.now() + Math.max(5000, Number(cfg.readyTimeoutMs) || 25000);
  while (Date.now() <= deadline) {
    const check = await checkHttpReachable(webuiUrl, 450);
    if (check.ok) {
      return {
        id: 'snowluma',
        status: 'success',
        durationMs: Date.now() - startedAt,
        message: `SnowLuma 静默启动成功 (PID=${parsed.pid})，WebUI 已就绪`,
      };
    }
    await sleep(250);
  }
  throw new Error(`SnowLuma 启动超时，未能连接 ${webuiUrl}`);
}

async function launchQQStep(cfg, initialProbe, logFn) {
  const startedAt = Date.now();
  let qqInfo = initialProbe?.builtins?.qq;
  if (qqInfo?.running && qqInfo?.state === 'logged_in_or_main') {
    return {
      id: 'qq',
      status: 'success',
      durationMs: Date.now() - startedAt,
      message: 'QQ 已处于主界面登录状态，秒级跳过',
    };
  }
  if (!cfg.exePath || !fs.existsSync(cfg.exePath)) {
    throw new Error(`QQ 路径不存在: ${cfg.exePath || '未配置'}`);
  }

  const hasVisible = qqInfo?.state === 'logged_in_or_main' || qqInfo?.state === 'login_or_compact';
  if (!qqInfo?.running || !hasVisible) {
    logFn('info', 'qq', qqInfo?.running ? '正在唤起后台 QQ 窗口...' : `正在启动 QQNT: ${cfg.exePath}`);
    await launchDetachedExe(cfg.exePath);
    const deadline = Date.now() + Math.max(8000, Number(cfg.readyTimeoutMs) || 35000);
    while (Date.now() <= deadline) {
      const p = await runWinProbe();
      qqInfo = p.qq;
      if (qqInfo?.running && (qqInfo.state === 'logged_in_or_main' || qqInfo.state === 'login_or_compact')) {
        break;
      }
      await sleep(400);
    }
    if (!qqInfo?.running) {
      throw new Error('QQ 启动超时，未检测到运行窗口');
    }
    if (qqInfo.state === 'logged_in_or_main') {
      return {
        id: 'qq',
        status: 'success',
        durationMs: Date.now() - startedAt,
        message: 'QQ 已唤起并进入主界面',
      };
    }
    await sleep(300);
  }

  if (!cfg.autoClickLogin) {
    return {
      id: 'qq',
      status: 'success',
      durationMs: Date.now() - startedAt,
      message: 'QQ 已启动（已关闭自动点击登录）',
    };
  }

  const uiaArgs = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    QQ_HELPER_PS1,
    '-TargetUin',
    String(cfg.targetUin || ''),
    '-TargetNickname',
    String(cfg.targetNickname || ''),
    '-ClickLogin',
  ];
  const uiaRes = await execFileAsync('powershell.exe', uiaArgs, { timeout: 15000 });
  const uia = extractLastJson(uiaRes.stdout) || { status: 'unknown', message: 'QQ 界面检测完成' };
  if (uia.status === 'already_logged_in') {
    return {
      id: 'qq',
      status: 'success',
      durationMs: Date.now() - startedAt,
      message: 'QQ 已登录就绪',
    };
  }
  if (uia.status === 'clicked_login') {
    return {
      id: 'qq',
      status: 'success',
      durationMs: Date.now() - startedAt,
      message: `已自动触发 QQ 登录${cfg.targetNickname ? ` (${cfg.targetNickname})` : ''}`,
    };
  }
  return {
    id: 'qq',
    status: 'warning',
    durationMs: Date.now() - startedAt,
    message: uia.message || 'QQ 登录窗口已打开，请确认登录',
  };
}

async function launchWeChatStep(cfg, initialProbe, logFn) {
  const startedAt = Date.now();
  const wcInfo = initialProbe?.builtins?.wechat;
  if (wcInfo?.running) {
    return {
      id: 'wechat',
      status: 'success',
      durationMs: Date.now() - startedAt,
      message: `微信已在运行 (PID=${wcInfo.pids?.[0] || '?'})，自动跳过`,
    };
  }
  if (!cfg.exePath || !fs.existsSync(cfg.exePath)) {
    throw new Error(`微信路径不存在: ${cfg.exePath || '未配置'}`);
  }
  logFn('info', 'wechat', `正在快速启动新版微信: ${cfg.exePath}`);
  const res = await launchDetachedExe(cfg.exePath);
  await sleep(250);
  return {
    id: 'wechat',
    status: 'success',
    durationMs: Date.now() - startedAt,
    message: `已启动微信 (PID=${res.pid})`,
  };
}

async function launchCustomItemStep(item, initialProbe, logFn) {
  const startedAt = Date.now();
  if (!item.target) {
    throw new Error(`自定义项「${item.name}」未填写目标路径或网址`);
  }
  const state = initialProbe?.custom?.[item.id];
  if (state?.running) {
    return {
      id: item.id,
      status: 'success',
      durationMs: Date.now() - startedAt,
      message: `「${item.name}」已在运行，自动跳过`,
    };
  }
  if (item.delayMs > 0) {
    await sleep(item.delayMs);
  }

  if (item.kind === 'url') {
    if (!/^https?:\/\//i.test(item.target)) {
      throw new Error(`无效网址（须以 http:// 或 https:// 开头）: ${item.target}`);
    }
    logFn('info', item.id, `正在打开网页「${item.name}」: ${item.target}`);
    await openUrlOrShortcut(item.target);
    return {
      id: item.id,
      status: 'success',
      durationMs: Date.now() - startedAt,
      message: `已打开网页「${item.name}」`,
    };
  }

  if (!fs.existsSync(item.target)) {
    throw new Error(`找不到目标文件: ${item.target}`);
  }

  const args = parseArgString(item.args);
  const ext = path.extname(item.target).toLowerCase();
  const workDir = item.cwd && fs.existsSync(item.cwd) ? item.cwd : path.dirname(item.target);

  logFn('info', item.id, `正在启动「${item.name}」: ${item.target}`);
  if (ext === '.lnk') {
    await openUrlOrShortcut(item.target);
  } else if (item.kind === 'script' || ext === '.bat' || ext === '.cmd') {
    const child = spawn('cmd.exe', ['/c', item.target, ...args], {
      cwd: workDir,
      detached: true,
      stdio: 'ignore',
      windowsHide: Boolean(item.hidden),
    });
    await confirmSpawn(child);
    child.unref();
  } else if (ext === '.ps1') {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', item.target, ...args],
      {
        cwd: workDir,
        detached: true,
        stdio: 'ignore',
        windowsHide: Boolean(item.hidden),
      },
    );
    await confirmSpawn(child);
    child.unref();
  } else if (ext === '.mjs' || ext === '.js' || ext === '.cjs') {
    const child = spawn(process.execPath, [item.target, ...args], {
      cwd: workDir,
      detached: true,
      stdio: 'ignore',
      windowsHide: Boolean(item.hidden),
    });
    await confirmSpawn(child);
    child.unref();
  } else {
    await launchDetachedExe(item.target, args, { cwd: workDir, hidden: item.hidden });
  }

  if (item.healthPort > 0) {
    const deadline = Date.now() + 12000;
    while (Date.now() <= deadline) {
      if (await isTcpPortOpen(item.healthPort, '127.0.0.1', 350)) {
        return {
          id: item.id,
          status: 'success',
          durationMs: Date.now() - startedAt,
          message: `「${item.name}」已启动且端口 ${item.healthPort} 就绪`,
        };
      }
      await sleep(300);
    }
    return {
      id: item.id,
      status: 'warning',
      durationMs: Date.now() - startedAt,
      message: `「${item.name}」已拉起，但端口 ${item.healthPort} 暂未响应`,
    };
  }

  return {
    id: item.id,
    status: 'success',
    durationMs: Date.now() - startedAt,
    message: `已启动「${item.name}」`,
  };
}

export async function runLaunchItems({ targetId = 'all', trigger = 'manual', log = null } = {}) {
  if (activeRunPromise && targetId === 'all') {
    return activeRunPromise;
  }

  const execTask = (async () => {
    const startedAt = Date.now();
    const st = loadStore();
    const emitLog = (level, stepId, msg) => {
      appendStoreLog(level, stepId, msg);
      try { log?.(`[hakimi-autostart] [${stepId}] ${msg}`); } catch {}
    };

    emitLog('info', 'system', trigger === 'boot' ? '⚡ 控制台已启动，开始自动并行拉起全家桶...' : (trigger === 'watchdog' ? `🛡️ 看门狗触发自愈 (${targetId})` : `▶ 开始执行启动任务 (${targetId})`));
    const probe = await probeEnvironment(st);

    const tasks = [];
    const wrap = (id, fn) => async () => {
      try {
        const res = await fn();
        emitLog(res.status === 'warning' ? 'warn' : 'ok', id, res.message);
        return res;
      } catch (err) {
        const msg = err?.message || String(err);
        emitLog('error', id, msg);
        return { id, status: 'failed', durationMs: 0, message: msg };
      }
    };

    const include = (id, enabled) => (targetId === 'all' ? enabled : targetId === id);

    if (include('snowluma', st.builtins.snowluma.enabled)) {
      tasks.push(wrap('snowluma', () => launchSnowLumaStep(st.builtins.snowluma, emitLog)));
    }
    if (include('qq', st.builtins.qq.enabled)) {
      tasks.push(wrap('qq', () => launchQQStep(st.builtins.qq, probe, emitLog)));
    }
    if (include('wechat', st.builtins.wechat.enabled)) {
      tasks.push(wrap('wechat', () => launchWeChatStep(st.builtins.wechat, probe, emitLog)));
    }
    for (const item of st.customItems || []) {
      if (include(item.id, item.enabled)) {
        tasks.push(wrap(item.id, () => launchCustomItemStep(item, probe, emitLog)));
      }
    }

    if (tasks.length === 0) {
      const summary = {
        ok: true,
        trigger,
        targetId,
        durationMs: Date.now() - startedAt,
        results: [],
        message: '没有需要启动的启用项',
      };
      emitLog('warn', 'system', summary.message);
      return summary;
    }

    const results = await Promise.all(tasks.map((fn) => fn()));
    const failed = results.filter((r) => r.status === 'failed').length;
    const warned = results.filter((r) => r.status === 'warning').length;
    const durationMs = Date.now() - startedAt;
    const status = failed > 0 ? 'failed' : warned > 0 ? 'warning' : 'success';
    const message = `并行启动完成：成功 ${results.length - failed - warned}，提醒 ${warned}，失败 ${failed}（耗时 ${(durationMs / 1000).toFixed(1)}s）`;

    emitLog(failed > 0 ? 'error' : warned > 0 ? 'warn' : 'ok', 'system', message);

    const nextProbe = await probeEnvironment(st);
    const summary = {
      ok: failed === 0,
      status,
      trigger,
      targetId,
      finishedAt: new Date().toISOString(),
      durationMs,
      results,
      message,
      probe: nextProbe,
    };

    updateStore((cur) => {
      cur.lastRun = {
        status,
        trigger,
        targetId,
        finishedAt: summary.finishedAt,
        durationMs,
        message,
        results,
      };
      return cur;
    });

    return summary;
  })();

  if (targetId === 'all') {
    activeRunPromise = execTask.finally(() => {
      activeRunPromise = null;
    });
    return activeRunPromise;
  }
  return execTask;
}
