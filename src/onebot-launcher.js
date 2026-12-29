import { fallbackChannel } from './runtime-error-telemetry.js';
/**
 * OneBot 协议端（SnowLuma / NapCat / OpenQQ 等）后台静默托管启动器 (src/onebot-launcher.js)
 *
 * 零外部依赖：
 * - 使用 `windowsHide: true` 在后台拉起用户配置的本地协议端，消除常驻黑窗防误触
 * - 实时接管 `stdout` / `stderr` 输出到环形内存日志（供控制台展示），带异常退避自重启与熔断
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn as nodeSpawn } from 'node:child_process';
export const DEFAULT_ONEBOT_LAUNCHER_CONFIG = Object.freeze({
    enabled: false,
    executablePath: '',
    args: '',
    cwd: '',
    autoRestart: true,
});
function sanitizeFsPath(raw = '') {
    const rawStr = String(raw ?? '');
    if (/[\0\r\n\u0001-\u001f\u007f]/.test(rawStr))
        return '';
    const s = rawStr.trim().slice(0, 400);
    if (!s)
        return '';
    if (/^(?:\\\\|\/\/)/.test(s))
        return '';
    return s;
}
export function normalizeOneBotLauncherConfig(raw = {}, existing = DEFAULT_ONEBOT_LAUNCHER_CONFIG) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const prev = existing && typeof existing === 'object' ? existing : DEFAULT_ONEBOT_LAUNCHER_CONFIG;
    return {
        enabled: src.enabled !== undefined ? Boolean(src.enabled) : Boolean(prev.enabled),
        executablePath: src.executablePath !== undefined
            ? sanitizeFsPath(src.executablePath)
            : sanitizeFsPath(prev.executablePath),
        args: String(src.args !== undefined ? src.args : (prev.args ?? ''))
            .replace(/[\0\r\n\u0001-\u001f\u007f]+/g, ' ')
            .trim()
            .slice(0, 500),
        cwd: src.cwd !== undefined ? sanitizeFsPath(src.cwd) : sanitizeFsPath(prev.cwd),
        autoRestart: src.autoRestart !== undefined ? Boolean(src.autoRestart) : prev.autoRestart !== false,
    };
}
/**
 * 解析命令行参数字符串（支持双引号与单引号包裹路径）。
 */
export function parseLaunchArgs(rawArgs = '') {
    const s = String(rawArgs ?? '').trim();
    if (!s)
        return [];
    const tokens = [];
    let cur = '';
    let quote = '';
    for (let i = 0; i < s.length; i += 1) {
        const ch = s[i];
        if (quote) {
            if (ch === quote) {
                quote = '';
            }
            else {
                cur += ch;
            }
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
        }
        else if (/\s/.test(ch)) {
            if (cur) {
                tokens.push(cur);
                cur = '';
                if (tokens.length >= 32)
                    break;
            }
        }
        else {
            cur += ch;
        }
    }
    if (cur && tokens.length < 32)
        tokens.push(cur);
    return tokens;
}
function createLaunchState() {
    return {
        child: null,
        startedAt: 0,
        stopVersion: 0,
        lastExitCode: null,
        lastError: '',
        manualStop: false,
        restartTimer: null,
        restartStreak: 0,
    };
}
function createLaunchStatus(state, getConfig) {
    const logs = [];
    const MAX_LOG_LINES = 200;
    function appendLog(stream, text) {
        const clean = String(text ?? '').replace(/\r/g, '');
        if (!clean)
            return;
        for (const rawLine of clean.split('\n')) {
            const line = rawLine.trimEnd();
            if (!line)
                continue;
            logs.push({ ts: Date.now(), stream, text: line.slice(0, 400) });
            if (logs.length > MAX_LOG_LINES)
                logs.shift();
        }
    }
    function isRunning() {
        return Boolean(state.child && state.child.exitCode === null && !state.child.killed);
    }
    function getStatus() {
        const cfg = normalizeOneBotLauncherConfig(getConfig?.());
        const running = isRunning();
        return {
            running,
            pid: running ? state.child?.pid || null : null,
            startedAt: running ? state.startedAt : 0,
            lastExitCode: state.lastExitCode,
            lastError: state.lastError,
            restartStreak: state.restartStreak,
            executableExists: Boolean(cfg.executablePath &&
                (() => {
                    try {
                        return fs.statSync(cfg.executablePath).isFile();
                    }
                    catch {
                        return false;
                    }
                })()),
            logCount: logs.length,
        };
    }
    function getLogs(limit = 120) {
        const lim = Math.min(MAX_LOG_LINES, Math.max(1, Math.round(Number(limit) || 120)));
        return logs.slice(-lim);
    }
    function clearLogs() {
        logs.length = 0;
        return { ok: true };
    }
    return { appendLog, isRunning, getStatus, getLogs, clearLogs };
}
function createStarter(state, status, { getConfig, log, spawnImpl }) {
    const { isRunning, getStatus, appendLog } = status;
    const crashTimes = [];
    async function start({ manual = false } = {}) {
        if (isRunning()) {
            return { ok: true, alreadyRunning: true, status: getStatus() };
        }
        if (state.restartTimer) {
            clearTimeout(state.restartTimer);
            state.restartTimer = null;
        }
        const cfg = normalizeOneBotLauncherConfig(getConfig?.());
        if (!cfg.executablePath) {
            const msg = '未配置协议端可执行文件路径（例如 SnowLuma / NapCat 主程序）';
            state.lastError = msg;
            throw new Error(msg);
        }
        const stopVersion = state.stopVersion;
        const executable = await fs.promises.stat(cfg.executablePath).catch((cause) => {
            fallbackChannel.publish('onebot-launcher:lookup:start.stat', cause);
            return null;
        });
        if (!executable?.isFile()) {
            const msg = `协议端可执行文件不存在：${cfg.executablePath}`;
            state.lastError = msg;
            throw new Error(msg);
        }
        const workDir = cfg.cwd && await fs.promises.stat(cfg.cwd).then((s) => s.isDirectory(), () => false)
            ? cfg.cwd
            : path.dirname(cfg.executablePath);
        if (stopVersion !== state.stopVersion)
            throw new Error('启动期间收到停止请求，已取消启动');
        if (isRunning())
            return { ok: true, alreadyRunning: true, status: getStatus() };
        state.manualStop = false;
        state.lastError = '';
        const quoteWinCmdArg = (s) => `"${String(s).replace(/"/g, '""')}"`;
        const argv = parseLaunchArgs(cfg.args);
        const isWinBatch = process.platform === 'win32' && /\.(?:bat|cmd)$/i.test(cfg.executablePath);
        const spawnBin = isWinBatch ? process.env.ComSpec || 'cmd.exe' : cfg.executablePath;
        const spawnArgs = isWinBatch
            ? ['/d', '/s', '/c', `"${[cfg.executablePath, ...argv].map(quoteWinCmdArg).join(' ')}"`]
            : argv;
        const isNodeScript = !isWinBatch && argv.length > 0 && /\.(?:mjs|cjs|js)$/i.test(argv[0]);
        const execBase = path.basename(spawnBin.replace(/\\/g, '/')).toLowerCase();
        const needsElectronNodeEnv = isNodeScript && execBase !== 'node' && execBase !== 'node.exe';
        const proc = spawnImpl(spawnBin, spawnArgs, {
            cwd: workDir,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
            ...(needsElectronNodeEnv ? { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } } : {}),
            ...(isWinBatch ? { windowsVerbatimArguments: true } : {}),
        });
        state.child = proc;
        state.startedAt = Date.now();
        state.lastExitCode = null;
        if (manual)
            state.restartStreak = 0;
        appendLog('sys', `[launcher] 已无黑窗后台拉起协议端 (PID=${proc.pid || '?'}): ${path.basename(cfg.executablePath)}`);
        log(`[onebot-launcher] 已后台静默拉起协议端 (${path.basename(cfg.executablePath)}, PID=${proc.pid || '?'}, windowsHide=true)`);
        proc.stdout?.setEncoding?.('utf8');
        proc.stdout?.on('data', (chunk) => appendLog('stdout', chunk));
        proc.stderr?.setEncoding?.('utf8');
        proc.stderr?.on('data', (chunk) => appendLog('stderr', chunk));
        proc.on('error', (err) => {
            state.lastError = String(err?.message ?? err).slice(0, 200);
            appendLog('stderr', `[launcher] 启动异常: ${state.lastError}`);
            log(`[onebot-launcher] 启动异常: ${state.lastError}`);
        });
        proc.on('close', (code, signal) => {
            if (state.child === proc)
                state.child = null;
            state.lastExitCode = code;
            const livedMs = Date.now() - state.startedAt;
            appendLog('sys', `[launcher] 协议端进程已退出 (code=${code ?? 'null'}, signal=${signal || 'none'}, 运行 ${Math.round(livedMs / 1000)}s)`);
            if (state.manualStop)
                return;
            const latestCfg = normalizeOneBotLauncherConfig(getConfig?.());
            if (!latestCfg.enabled || !latestCfg.autoRestart)
                return;
            const now = Date.now();
            while (crashTimes.length > 0 && now - crashTimes[0] > 120_000)
                crashTimes.shift();
            crashTimes.push(now);
            if (crashTimes.length >= 5) {
                state.lastError = '协议端 2 分钟内连续退出 5 次，已触发防循环保护停止自动拉起';
                appendLog('stderr', `[launcher] ⚠️ ${state.lastError}`);
                log(`[onebot-launcher] ⚠️ ${state.lastError}`);
                return;
            }
            state.restartStreak += 1;
            const delayMs = Math.min(20_000, 3000 * Math.pow(2, Math.min(3, state.restartStreak - 1)));
            appendLog('sys', `[launcher] 将在 ${Math.round(delayMs / 1000)} 秒后自动拉起协议端…`);
            state.restartTimer = setTimeout(() => {
                state.restartTimer = null;
                void start({ manual: false }).catch((cause) => fallbackChannel.publish('onebot-launcher:fallback:start.start', cause));
            }, delayMs);
            state.restartTimer.unref?.();
        });
        return { ok: true, status: getStatus() };
    }
    return start;
}
export function createOneBotLauncher({ getConfig = () => DEFAULT_ONEBOT_LAUNCHER_CONFIG, log = () => { }, spawnImpl = nodeSpawn, } = {}) {
    const state = createLaunchState();
    const status = createLaunchStatus(state, getConfig);
    const { getStatus, getLogs, clearLogs, appendLog } = status;
    const start = createStarter(state, status, { getConfig, log, spawnImpl });
    async function stop() {
        state.stopVersion++;
        state.manualStop = true;
        if (state.restartTimer) {
            clearTimeout(state.restartTimer);
            state.restartTimer = null;
        }
        const target = state.child;
        if (!target || target.exitCode !== null) {
            state.child = null;
            return { ok: true, stopped: true, status: getStatus() };
        }
        const pid = target.pid;
        appendLog('sys', `[launcher] 正在停止后台协议端 (PID=${pid})…`);
        await new Promise((resolve) => {
            let settled = false;
            const done = () => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                resolve();
            };
            target.once('close', done);
            const timer = setTimeout(() => {
                try {
                    target.kill('SIGKILL');
                }
                catch (cause) {
                    fallbackChannel.publish('onebot-launcher:cleanup:stop.kill', cause);
                }
                done();
            }, 3200);
            timer.unref?.();
            if (process.platform === 'win32' && pid) {
                try {
                    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {
                        if (!settled && target.exitCode === null) {
                            try {
                                target.kill('SIGKILL');
                            }
                            catch (cause) {
                                fallbackChannel.publish('onebot-launcher:cleanup:stop.kill', cause);
                            }
                        }
                    });
                    return;
                }
                catch (cause) {
                    fallbackChannel.publish('onebot-launcher:fallback:stop.execFile', cause);
                }
            }
            try {
                target.kill('SIGTERM');
            }
            catch (cause) {
                fallbackChannel.publish('onebot-launcher:cleanup:stop.kill', cause);
            }
        });
        state.child = null;
        return { ok: true, stopped: true, status: getStatus() };
    }
    async function restart() {
        await stop();
        return start({ manual: true });
    }
    return {
        start,
        stop,
        restart,
        getStatus,
        getLogs,
        clearLogs,
    };
}
