import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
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
  return { pid: child.pid || 0, exePath };
}

async function openUrlOrShortcut(target) {
  const child = spawn('cmd.exe', ['/c', 'start', '', target], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  await confirmSpawn(child);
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

  if (cfg.autoClickLogin !== true || !/^[1-9][0-9]{4,11}$/.test(String(cfg.targetUin || ''))) {
    return {
      id: 'qq',
      status: 'success',
      durationMs: Date.now() - startedAt,
      message: 'QQ 已启动（未启用自动点击或账号无效，请手动登录）',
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
  } else if (ext === '.mjs' || ext === '.js' || ext === '.cjs') {
    const child = spawn(process.execPath, [item.target, ...args], {
      cwd: workDir,
      detached: true,
      stdio: 'ignore',
      windowsHide: Boolean(item.hidden),
    });
    await confirmSpawn(child);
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

    emitLog('info', 'system', trigger === 'boot' ? '⚡ 控制台已启动，开始自动并行拉起全家桶...' : `▶ 开始执行启动任务 (${targetId})`);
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

function confirmSpawn(child) {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
