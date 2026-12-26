import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const STORE_SUBDIR = '.hakimi-autostart-launcher';
export const STORE_FILE_NAME = 'store.json';
export const BOOT_LOCK_FILE = 'last-boot.json';

function firstExistingPath(candidates, fallback = '') {
  for (const p of candidates) {
    if (!p) continue;
    try {
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  return fallback;
}

export function detectDefaultPaths() {
  const home = os.homedir();
  const normHome = home.replace(/\\/g, '/').replace(/\/+$/, '');
  const realHome = process.env.USERPROFILE && !process.env.USERPROFILE.includes('plugin-sandbox-home')
    ? process.env.USERPROFILE
    : (/\/state\/plugin-sandbox-home$/i.test(normHome)
      ? path.resolve(home, '..', '..', '..', '..')
      : home);
  const snowlumaCandidates = [
    path.join(realHome, '.gemini', 'antigravity', 'scratch', 'SnowLuma'),
  ];
  const qqCandidates = [
    'C:\\Program Files\\Tencent\\QQNT\\QQ.exe',
    'D:\\Program Files\\Tencent\\QQNT\\QQ.exe',
    'C:\\Program Files (x86)\\Tencent\\QQNT\\QQ.exe',
  ];
  const wechatCandidates = [
    'C:\\Program Files\\Tencent\\Weixin\\Weixin.exe',
    'D:\\Program Files\\Tencent\\Weixin\\Weixin.exe',
    'C:\\Program Files\\Tencent\\WeChat\\WeChat.exe',
    'D:\\Program Files\\Tencent\\WeChat\\WeChat.exe',
  ];

  return {
    snowlumaDir: firstExistingPath(snowlumaCandidates, ''),
    qqExe: firstExistingPath(qqCandidates, 'C:\\Program Files\\Tencent\\QQNT\\QQ.exe'),
    wechatExe: firstExistingPath(wechatCandidates, 'C:\\Program Files\\Tencent\\Weixin\\Weixin.exe'),
  };
}

export function resolveStoreDir() {
  const base = os.homedir() || os.tmpdir();
  return path.join(base, STORE_SUBDIR);
}

export function createDefaultWatchdogConfig() {
  return {
    enabled: false,
    intervalSec: 60,
    failThreshold: 3,
    cooldownSec: 180,
    maxRestartsPerWindow: 3,
    windowMinutes: 10,
    startupGraceSec: 25,
    monitorSnowluma: true,
    monitorQQ: true,
    monitorWechat: true,
    crossNotifyEnabled: false,
    notifyQQTarget: '',
    notifyWechatTarget: '',
    notifyOnAction: true,
  };
}

function sanitizeSessionTarget(raw, expectedPlatform) {
  const s = String(raw ?? '').trim().slice(0, 80);
  if (!s) return '';
  const re = expectedPlatform === 'qq'
    ? /^qq:(?:private|group):\d{3,20}$/
    : /^wechat:(?:private|group):\d{3,20}$/;
  return re.test(s) ? s : '';
}

export function sanitizeWatchdogConfig(raw = {}) {
  const def = createDefaultWatchdogConfig();
  const src = isPlainObject(raw) ? raw : {};
  const clampInt = (v, min, max, fallback) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  };
  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : def.enabled,
    intervalSec: clampInt(src.intervalSec, 15, 600, def.intervalSec),
    failThreshold: clampInt(src.failThreshold, 1, 10, def.failThreshold),
    cooldownSec: clampInt(src.cooldownSec, 30, 1800, def.cooldownSec),
    maxRestartsPerWindow: clampInt(src.maxRestartsPerWindow, 1, 10, def.maxRestartsPerWindow),
    windowMinutes: clampInt(src.windowMinutes, 2, 60, def.windowMinutes),
    startupGraceSec: clampInt(src.startupGraceSec, 5, 180, def.startupGraceSec),
    monitorSnowluma: src.monitorSnowluma !== undefined ? Boolean(src.monitorSnowluma) : def.monitorSnowluma,
    monitorQQ: src.monitorQQ !== undefined ? Boolean(src.monitorQQ) : def.monitorQQ,
    monitorWechat: src.monitorWechat !== undefined ? Boolean(src.monitorWechat) : def.monitorWechat,
    crossNotifyEnabled: src.crossNotifyEnabled !== undefined ? Boolean(src.crossNotifyEnabled) : def.crossNotifyEnabled,
    notifyQQTarget: src.notifyQQTarget !== undefined ? sanitizeSessionTarget(src.notifyQQTarget, 'qq') : def.notifyQQTarget,
    notifyWechatTarget: src.notifyWechatTarget !== undefined ? sanitizeSessionTarget(src.notifyWechatTarget, 'wechat') : def.notifyWechatTarget,
    notifyOnAction: src.notifyOnAction !== undefined ? Boolean(src.notifyOnAction) : def.notifyOnAction,
  };
}

export function createDefaultProxyMonitorConfig() {
  return {
    enabled: false,
    intervalSec: 60,
    failThreshold: 3,
    timeoutSec: 5,
    checkUrl: 'https://www.google.com/generate_204',
    targetQQ: '',
    notifyDesktop: true,
    downMessage: '⚠️ 梯子已断开，无法连接 Google 服务，请及时处理',
    upMessage: '✅ 梯子已恢复',
  };
}

export function sanitizeProxyMonitorConfig(raw = {}) {
  const def = createDefaultProxyMonitorConfig();
  const src = isPlainObject(raw) ? raw : {};
  const clampInt = (v, min, max, fallback) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  };
  const qqRaw = src.targetQQ !== undefined ? String(src.targetQQ ?? '').trim() : def.targetQQ;
  const targetQQ = /^[1-9]\d{4,12}$/.test(qqRaw) ? qqRaw : '';
  const urlRaw = src.checkUrl !== undefined ? String(src.checkUrl ?? '').trim() : def.checkUrl;
  const checkUrl = /^https?:\/\/[^\s]+$/i.test(urlRaw) ? urlRaw.slice(0, 300) : def.checkUrl;
  const downRaw = src.downMessage !== undefined ? String(src.downMessage ?? '').trim() : def.downMessage;
  const upRaw = src.upMessage !== undefined ? String(src.upMessage ?? '').trim() : def.upMessage;
  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : def.enabled,
    intervalSec: clampInt(src.intervalSec, 15, 600, def.intervalSec),
    failThreshold: clampInt(src.failThreshold, 1, 10, def.failThreshold),
    timeoutSec: clampInt(src.timeoutSec, 2, 30, def.timeoutSec),
    checkUrl,
    targetQQ,
    notifyDesktop: src.notifyDesktop !== undefined ? Boolean(src.notifyDesktop) : def.notifyDesktop,
    downMessage: (downRaw || def.downMessage).slice(0, 300),
    upMessage: (upRaw || def.upMessage).slice(0, 300),
  };
}

export function createDefaultStoreData() {
  const detected = detectDefaultPaths();
  return {
    schemaVersion: 1,
    autoStartOnBoot: false,
    bootDelayMs: 1200,
    bootCooldownSec: 60,
    watchdog: createDefaultWatchdogConfig(),
    proxyMonitor: createDefaultProxyMonitorConfig(),
    builtins: {
      snowluma: {
        enabled: true,
        dirPath: detected.snowlumaDir,
        entryScript: 'index.mjs',
        checkScript: 'check-node-version.cjs',
        webuiUrl: 'http://127.0.0.1:5099',
        webuiPort: 5099,
        onebotHttpPort: 3000,
        onebotWsPort: 3001,
        readyTimeoutMs: 25000,
      },
      qq: {
        enabled: true,
        exePath: detected.qqExe,
        targetUin: '',
        targetNickname: '',
        autoClickLogin: false,
        readyTimeoutMs: 40000,
        waitForUserConfirmMs: 8000,
      },
      wechat: {
        enabled: true,
        exePath: detected.wechatExe,
        readyTimeoutMs: 20000,
      },
    },
    customItems: [],
    lastRun: null,
    logs: [],
  };
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function mergeDeep(base, patch) {
  if (!isPlainObject(base)) return patch;
  const out = { ...base };
  if (!isPlainObject(patch)) return out;
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (isPlainObject(v) && isPlainObject(base[k])) {
      out[k] = mergeDeep(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function sanitizeCustomItem(raw, fallbackId = '') {
  const kindRaw = String(raw?.kind || 'exe').trim().toLowerCase();
  const kind = ['exe', 'script', 'url'].includes(kindRaw) ? kindRaw : 'exe';
  const idClean = String(raw?.id || fallbackId || `custom-${Date.now().toString(36)}`)
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 40) || `custom-${Date.now().toString(36)}`;
  const portNum = Number(raw?.healthPort);
  const delayNum = Number(raw?.delayMs);
  return {
    id: idClean,
    name: String(raw?.name || '未命名启动项').trim().slice(0, 48) || '未命名启动项',
    icon: String(raw?.icon || (kind === 'url' ? '🌐' : kind === 'script' ? '⚡' : '🚀')).trim().slice(0, 4),
    kind,
    enabled: raw?.enabled !== false,
    target: String(raw?.target || '').trim().slice(0, 500),
    args: String(raw?.args || '').trim().slice(0, 400),
    cwd: String(raw?.cwd || '').trim().slice(0, 400),
    processName: String(raw?.processName || '').trim().slice(0, 80),
    healthPort: Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : 0,
    hidden: Boolean(raw?.hidden),
    delayMs: Number.isFinite(delayNum) ? Math.max(0, Math.min(30000, Math.round(delayNum))) : 0,
  };
}

export function loadStore() {
  const dir = resolveStoreDir();
  const filePath = path.join(dir, STORE_FILE_NAME);
  const defaults = createDefaultStoreData();
  try {
    if (!fs.existsSync(filePath)) {
      saveStore(defaults);
      return defaults;
    }
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    const merged = mergeDeep(defaults, parsed);
    merged.watchdog = sanitizeWatchdogConfig(parsed?.watchdog);
    merged.proxyMonitor = sanitizeProxyMonitorConfig(parsed?.proxyMonitor);
    merged.customItems = Array.isArray(parsed?.customItems)
      ? parsed.customItems.slice(0, 50).map((item, idx) => sanitizeCustomItem(item, `custom-${idx + 1}`))
      : [];
    merged.logs = Array.isArray(parsed?.logs) ? parsed.logs.slice(-120) : [];
    return merged;
  } catch {
    return defaults;
  }
}

export function saveStore(data) {
  const dir = resolveStoreDir();
  const filePath = path.join(dir, STORE_FILE_NAME);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
  return data;
}

export function updateStore(mutator) {
  const current = loadStore();
  const next = mutator(current) || current;
  return saveStore(next);
}

export function appendStoreLog(level, stepId, message) {
  const entry = {
    ts: new Date().toISOString(),
    level: level || 'info',
    stepId: stepId || 'system',
    message: String(message || '').slice(0, 400),
  };
  try {
    updateStore((st) => {
      st.logs = [...(Array.isArray(st.logs) ? st.logs : []), entry].slice(-120);
      return st;
    });
  } catch {}
  return entry;
}

export function shouldTriggerBootAutoStart(cooldownSec = 60) {
  const dir = resolveStoreDir();
  const lockPath = path.join(dir, BOOT_LOCK_FILE);
  const now = Date.now();
  const cooldownMs = Math.max(10, Number(cooldownSec) || 60) * 1000;
  try {
    if (fs.existsSync(lockPath)) {
      const prev = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      const elapsed = now - Number(prev?.at || 0);
      if (elapsed >= 0 && elapsed < cooldownMs) {
        return false;
      }
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(lockPath, JSON.stringify({ at: now, pid: process.pid }), 'utf8');
    return true;
  } catch {
    return true;
  }
}
