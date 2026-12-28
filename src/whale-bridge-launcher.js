import { fallbackChannel } from './runtime-error-telemetry.js';
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/**
 * 外部微信 4.x 桥接软件（whale_girl / Webrige）本机自动探测与无窗托管启动器
 * (src/whale-bridge-launcher.js)
 *
 * 净室（Clean-Room）进程级外部托管实现，零外部仓库代码复制：
 * 1. 用户自行在电脑安装独立的 `whale_girl` 或 `Webrige` 发行包；
 * 2. 本模块只读扫描常见安装目录与卸载注册表项，识别其内置的 Python 运行时、bridge 模块入口与
 *    wechatauto 驱动版本（如 Webrige 自带的 1.3.0.2 支持微信 4.2.0.53）；
 * 3. 在哈基米自己的 `<STATE_DIR>/whale-bridge-managed/` 隔离沙箱内生成桥接 `config.json` 与净室引导脚本，
 *    绝不修改用户原软件安装目录中的任何文件；
 * 4. 通过 `WHALE_BOT_URL` 与 `WHALE_BOT_TOKEN` 环境变量直拉外部 Python `bridge` 进程连入哈基米网关，
 *    绕过外部软件自带的启动器外壳与命名管道，完整保留零焦点后台发送（bg_sender）、表情包、图片/文件发送与语音转写，
 *    并对退出码 7（微信重启/切号）与意外退出提供自动退避自愈及脱敏实时日志。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const MAX_LOG_LINES = 300;
const CRASH_WINDOW_MS = 120_000;
const MAX_CRASHES_IN_WINDOW = 5;
const EXIT_WECHAT_RESTART = 7;
import { buildHakimiBridgeBootstrapPy } from './v5/whale-bootstrap.js';
import { inspectExternalBridgeDir, detectExternalWechatBridges, } from './v5/whale-installations.js';
export { buildHakimiBridgeBootstrapPy, inspectExternalBridgeDir, detectExternalWechatBridges };
export const DEFAULT_WHALE_MANAGED_LAUNCHER_CONFIG = Object.freeze({
    autoStart: false,
    autoRestart: true,
    installDir: '',
    installPath: '',
    preferredFlavor: 'auto', // 'auto' | 'webrige' | 'whale_girl'
    account: '',
    dbDir: '',
    backgroundSend: true,
    zeroFocusSend: true,
    stickersEnabled: true,
    voiceEnabled: true,
});
export function normalizeWhaleManagedLauncherConfig(raw = {}, existing = DEFAULT_WHALE_MANAGED_LAUNCHER_CONFIG) {
    const src = isRecord(raw) ? raw : {};
    const prev = isRecord(existing) ? existing : DEFAULT_WHALE_MANAGED_LAUNCHER_CONFIG;
    const pickBool = (k, def) => src[k] !== undefined ? Boolean(src[k]) : prev[k] !== undefined ? Boolean(prev[k]) : def;
    const pickStr = (k, maxLen = 400) => String(src[k] !== undefined ? src[k] : (prev[k] ?? ''))
        .replace(/[\r\n\0]/g, '')
        .trim()
        .slice(0, maxLen);
    const rawInstallDir = src.installDir !== undefined
        ? src.installDir
        : src.installPath !== undefined
            ? src.installPath
            : (prev.installDir ?? prev.installPath ?? '');
    const installDir = String(rawInstallDir)
        .replace(/[\r\n\0]/g, '')
        .trim()
        .slice(0, 520);
    const backgroundSend = src.backgroundSend !== undefined
        ? Boolean(src.backgroundSend)
        : src.zeroFocusSend !== undefined
            ? Boolean(src.zeroFocusSend)
            : prev.backgroundSend !== undefined
                ? Boolean(prev.backgroundSend)
                : prev.zeroFocusSend !== undefined
                    ? Boolean(prev.zeroFocusSend)
                    : true;
    const stickersEnabled = src.stickersEnabled !== undefined
        ? Boolean(src.stickersEnabled)
        : src.enableSticker !== undefined
            ? Boolean(src.enableSticker)
            : prev.stickersEnabled !== undefined
                ? Boolean(prev.stickersEnabled)
                : true;
    const voiceEnabled = src.voiceEnabled !== undefined
        ? Boolean(src.voiceEnabled)
        : src.enableVoice !== undefined
            ? Boolean(src.enableVoice)
            : prev.voiceEnabled !== undefined
                ? Boolean(prev.voiceEnabled)
                : true;
    const rawFlavor = pickStr('preferredFlavor', 32).toLowerCase();
    const preferredFlavor = ['auto', 'webrige', 'whale_girl'].includes(rawFlavor) ? rawFlavor : 'auto';
    return {
        autoStart: pickBool('autoStart', false),
        autoRestart: pickBool('autoRestart', true),
        installDir,
        installPath: installDir,
        preferredFlavor,
        account: pickStr('account', 96),
        dbDir: pickStr('dbDir', 520),
        backgroundSend,
        zeroFocusSend: backgroundSend,
        stickersEnabled,
        voiceEnabled,
    };
}
export function createWhaleBridgeLauncher({ stateDir, getWhaleConfig = () => ({}), getWechatConfig = () => ({}), getOwnerWxids = () => [], getBotEndpointUrl = () => '', redactText = (s) => String(s || ''), extraSearchDirs = [], includeSystemScan = true, spawnImpl = spawn, log = () => { }, }) {
    const managedRoot = path.resolve(stateDir, 'whale-bridge-managed');
    const managedDataDir = path.join(managedRoot, 'data');
    const managedConfigFile = path.join(managedDataDir, 'config.json');
    const stickerOutboxDir = path.join(managedRoot, 'stickers-outbox');
    const fileOutboxDir = path.join(managedRoot, 'files-outbox');
    const bootScriptPath = path.join(managedRoot, 'hakimi_bridge_boot.py');
    const service = new ManagedBridge({
        stateDir,
        redactText,
        getWhaleConfig,
        extraSearchDirs,
        includeSystemScan,
        getWechatConfig,
        getOwnerWxids,
        getBotEndpointUrl,
        spawnImpl,
        log,
    }, managedRoot, managedDataDir, stickerOutboxDir, fileOutboxDir, managedConfigFile, bootScriptPath);
    return {
        managedRoot,
        stickerOutboxDir,
        fileOutboxDir,
        detect: service.detect.bind(service),
        detectInstallations: service.detectInstallations.bind(service),
        inspectExternalBridgeDir,
        start: service.start.bind(service),
        stop: service.stop.bind(service),
        restart: service.restart.bind(service),
        clearLogs: service.clearLogs.bind(service),
        getLogs: service.getLogs.bind(service),
        getStatus: service.getStatus.bind(service),
    };
}
class ManagedBridge {
    options;
    managedRoot;
    managedDataDir;
    stickerOutboxDir;
    fileOutboxDir;
    managedConfigFile;
    bootScriptPath;
    constructor(options, managedRoot, managedDataDir, stickerOutboxDir, fileOutboxDir, managedConfigFile, bootScriptPath) {
        this.options = options;
        this.managedRoot = managedRoot;
        this.managedDataDir = managedDataDir;
        this.stickerOutboxDir = stickerOutboxDir;
        this.fileOutboxDir = fileOutboxDir;
        this.managedConfigFile = managedConfigFile;
        this.bootScriptPath = bootScriptPath;
    }
    child = null;
    desiredRunning = false;
    stoppingPromise = null;
    restartTimer = null;
    crashTimestamps = [];
    activeInstall = null;
    status = {
        running: false,
        pid: null,
        startedAt: null,
        lastExitAt: null,
        lastExitCode: null,
        lastSignal: null,
        lastError: '',
        restartCount: 0,
        wechatRestartRecoveries: 0,
    };
    logRing = [];
    pushLog(stream, line) {
        const { redactText } = this.options;
        const clean = redactText(String(line ?? '').replace(/\r$/, '')).slice(0, 800);
        if (!clean.trim())
            return;
        this.logRing.push({
            ts: Date.now(),
            stream,
            text: clean,
        });
        if (this.logRing.length > MAX_LOG_LINES) {
            this.logRing.splice(0, this.logRing.length - MAX_LOG_LINES);
        }
    }
    clearRestartTimer() {
        if (this.restartTimer) {
            clearTimeout(this.restartTimer);
            this.restartTimer = null;
        }
    }
    ensureManagedDirs() {
        fs.mkdirSync(this.managedDataDir, { recursive: true, mode: 0o700 });
        fs.mkdirSync(this.stickerOutboxDir, { recursive: true, mode: 0o700 });
        fs.mkdirSync(this.fileOutboxDir, { recursive: true, mode: 0o700 });
    }
    readManagedLauncherCfg() {
        const { getWhaleConfig } = this.options;
        const wCfg = getWhaleConfig() || {};
        return normalizeWhaleManagedLauncherConfig(wCfg.managedLauncher);
    }
    detectInstallations({ customDir = '' } = {}) {
        const { extraSearchDirs, includeSystemScan } = this.options;
        const mCfg = this.readManagedLauncherCfg();
        const effCustom = String(customDir || mCfg.installDir || '').trim();
        return detectExternalWechatBridges({
            customDir: effCustom,
            preferredFlavor: mCfg.preferredFlavor,
            extraSearchDirs,
            includeSystemScan,
        });
    }
    writeManagedBridgeFiles(selectedInstall, wCfg, mCfg) {
        const { getWechatConfig, getOwnerWxids } = this.options;
        this.ensureManagedDirs();
        const wxCfg = getWechatConfig() || {};
        const selfName = String(wxCfg.selfName || '微信哈基米').trim() || '微信哈基米';
        const ownerWxids = (Array.isArray(getOwnerWxids()) ? getOwnerWxids() : [])
            .map((x) => String(x || '').trim())
            .filter(Boolean);
        const bridgeCfgPayload = {
            gateway: {
                wechat: {
                    enabled: true,
                    inboundToken: String(wCfg.inboundToken || ''),
                },
            },
            persona: {
                name: selfName,
                aliases: [selfName],
                master: {
                    wxids: ownerWxids,
                },
            },
            wechat: {
                account: mCfg.account || '',
                dbDir: mCfg.dbDir || '',
                accountGuard: Boolean(mCfg.account),
                backgroundSend: mCfg.backgroundSend !== false,
                bgSend: {
                    enabled: mCfg.backgroundSend !== false,
                    fallback: true,
                },
                keyboardFallback: true,
                pipelineWorkers: 4,
                lowBatteryPercent: 0,
            },
            chat: {
                messageSettleMs: 380,
                groupMaxBatchWaitMs: 1800,
            },
            care: {
                enabled: true,
                quietAfterMinutes: 20,
            },
            features: {
                stickers: mCfg.stickersEnabled !== false,
                pat: true,
                vision: true,
            },
            vision: {
                enabled: true,
            },
            sticker: {
                dir: this.stickerOutboxDir,
                collectReceived: false,
            },
            voice: {
                enabled: mCfg.voiceEnabled !== false,
            },
        };
        fs.writeFileSync(this.managedConfigFile, `${JSON.stringify(bridgeCfgPayload, null, 2)}\n`, {
            encoding: 'utf8',
            mode: 0o600,
        });
        fs.writeFileSync(this.bootScriptPath, buildHakimiBridgeBootstrapPy(), {
            encoding: 'utf8',
            mode: 0o700,
        });
        return {
            managedConfigFile: this.managedConfigFile,
            bootScriptPath: this.bootScriptPath,
            selectedInstall,
        };
    }
    attachStreamLines(readable, streamName) {
        if (!readable)
            return;
        let buf = '';
        readable.setEncoding?.('utf8');
        readable.on('data', (chunk) => {
            buf += String(chunk);
            const parts = buf.split(/\n/);
            buf = parts.pop() ?? '';
            for (const line of parts)
                this.pushLog(streamName, line);
        });
        readable.on('end', () => {
            if (buf) {
                this.pushLog(streamName, buf);
                buf = '';
            }
        });
    }
    async start({ manual = false, consolePort = 3120 } = {}) {
        const { getWhaleConfig, getBotEndpointUrl, spawnImpl, log } = this.options;
        this.clearRestartTimer();
        const wCfg = getWhaleConfig() || {};
        const mCfg = this.readManagedLauncherCfg();
        if (!wCfg.enabled) {
            this.status.lastError = '请先勾选启用「微信 4.x / Docker Webhook 兼容网关」后再启动托管桥';
            return { ok: false, error: this.status.lastError, status: this.getStatus() };
        }
        if (!wCfg.inboundToken || String(wCfg.inboundToken).length < 12) {
            this.status.lastError = '网关尚未生成有效桥接鉴权令牌（inboundToken），请先保存一次网关配置';
            return { ok: false, error: this.status.lastError, status: this.getStatus() };
        }
        if (this.child && this.status.running) {
            return { ok: true, alreadyRunning: true, status: this.getStatus() };
        }
        const candidates = this.detectInstallations();
        if (mCfg.installDir && !candidates.some((c) => c.isCustomMatch)) {
            const inspected = inspectExternalBridgeDir(mCfg.installDir);
            if (!inspected) {
                this.status.lastError = `指定的安装目录无效（未找到内置 Python 与 bridge 模块）：${mCfg.installDir}`;
                return { ok: false, error: this.status.lastError, status: this.getStatus() };
            }
            candidates.unshift(inspected);
        }
        const chosen = candidates[0] || null;
        if (!chosen) {
            this.status.lastError =
                '未在本机自动探测到 whale_girl 或 Webrige 安装目录，请先安装其中任意一款软件或手动填入其目录路径';
            return { ok: false, error: this.status.lastError, status: this.getStatus() };
        }
        const botUrl = String(getBotEndpointUrl({ consolePort }) || '').trim();
        if (!botUrl) {
            this.status.lastError = '无法解析本机 WHALE_BOT_URL 接入地址';
            return { ok: false, error: this.status.lastError, status: this.getStatus() };
        }
        if (manual)
            this.crashTimestamps = [];
        this.desiredRunning = true;
        this.activeInstall = chosen;
        this.writeManagedBridgeFiles(chosen, wCfg, mCfg);
        let proc;
        try {
            proc = spawnImpl(chosen.pythonExe, ['-u', this.bootScriptPath], {
                cwd: this.managedRoot,
                windowsHide: true,
                stdio: ['pipe', 'pipe', 'pipe'],
                env: {
                    ...process.env,
                    PYTHONIOENCODING: 'utf-8',
                    PYTHONUTF8: '1',
                    WHALE_BOT_URL: botUrl,
                    WHALE_BOT_TOKEN: String(wCfg.inboundToken),
                    WHALE_DATA_HOME: this.managedDataDir,
                    WHALE_ROOT: this.managedRoot,
                    WHALE_CONFIG_PATH: this.managedConfigFile,
                    WHALE_CONTROL_STDIN: '1',
                    HAKIMI_INSTALL_ROOT: chosen.installRoot,
                    HAKIMI_BRIDGE_PARENT: chosen.bridgeParentDir,
                    HAKIMI_BRIDGE_PKG: chosen.bridgePkgDir,
                    HAKIMI_MANAGED_ROOT: this.managedRoot,
                    HAKIMI_BG_SEND: mCfg.backgroundSend !== false ? '1' : '0',
                },
            });
        }
        catch (caught) {
            const err = caught instanceof Error ? caught : new Error(String(caught));
            this.status.running = false;
            this.status.pid = null;
            this.status.lastError = `启动外部微信 4.x 桥失败: ${err?.message ?? err}`;
            this.pushLog('sys', this.status.lastError);
            log(`[whale-launcher] ${this.status.lastError}`);
            return { ok: false, error: this.status.lastError, status: this.getStatus() };
        }
        this.child = proc;
        this.status.running = true;
        this.status.pid = proc.pid ?? null;
        this.status.startedAt = Date.now();
        this.status.lastError = '';
        const verNote = chosen.wechatautoVersion ? ` · wechatauto ${chosen.wechatautoVersion}` : '';
        this.pushLog('sys', `已托管拉起 ${chosen.label} 微信 4.x 桥 (PID=${proc.pid ?? '?'}${verNote}) -> ${botUrl}`);
        log(`[whale-launcher] 已后台托管拉起 ${chosen.label} (PID=${proc.pid ?? '?'}${verNote}, dir=${chosen.installRoot})`);
        this.attachStreamLines(proc.stdout, 'out');
        this.attachStreamLines(proc.stderr, 'err');
        this.watchProcess(proc, consolePort);
        return { ok: true, selectedInstall: chosen, status: this.getStatus() };
    }
    watchProcess(proc, consolePort) {
        const { log, getWhaleConfig } = this.options;
        proc.on('error', (err) => {
            this.status.lastError = `进程运行错误: ${err?.message ?? err}`;
            this.pushLog('err', this.status.lastError);
            log(`[whale-launcher] ${this.status.lastError}`);
        });
        proc.on('exit', (code, signal) => {
            if (this.child === proc)
                this.child = null;
            this.status.running = false;
            this.status.pid = null;
            this.status.lastExitAt = Date.now();
            this.status.lastExitCode = code;
            this.status.lastSignal = signal || null;
            this.pushLog('sys', `外部微信 4.x 桥已退出 (code=${code ?? 'null'}, signal=${signal ?? 'none'})`);
            const latestWhaleCfg = getWhaleConfig() || {};
            const latestManagedCfg = this.readManagedLauncherCfg();
            if (!this.desiredRunning || !latestWhaleCfg.enabled || latestManagedCfg.autoRestart === false) {
                return;
            }
            // 退出码 7 为外部桥检测到微信重启或切换账号的主动重连信号，不计入崩溃熔断
            if (code === EXIT_WECHAT_RESTART) {
                this.status.wechatRestartRecoveries += 1;
                this.pushLog('sys', '检测到微信客户端重启/切号信号 (exit=7)，2.5s 后自动重连微信 4.x 桥…');
                this.clearRestartTimer();
                this.restartTimer = setTimeout(() => {
                    this.restartTimer = null;
                    if (this.desiredRunning)
                        void this.start({ manual: false, consolePort });
                }, 2500);
                this.restartTimer.unref?.();
                return;
            }
            const now = Date.now();
            this.crashTimestamps = this.crashTimestamps.filter((t) => now - t < CRASH_WINDOW_MS);
            this.crashTimestamps.push(now);
            if (this.crashTimestamps.length > MAX_CRASHES_IN_WINDOW) {
                this.desiredRunning = false;
                this.status.lastError =
                    '外部微信 4.x 桥在 2 分钟内连续退出超过 5 次，已暂停自动重启（请确认桌面微信 4.x 已登录且版本受支持）';
                this.pushLog('err', this.status.lastError);
                log(`[whale-launcher] ${this.status.lastError}`);
                return;
            }
            const delayMs = Math.min(20_000, 2000 * this.crashTimestamps.length);
            this.status.restartCount += 1;
            this.pushLog('sys', `将在 ${Math.round(delayMs / 1000)}s 后自动重启微信 4.x 桥（第 ${this.status.restartCount} 次）…`);
            this.clearRestartTimer();
            this.restartTimer = setTimeout(() => {
                this.restartTimer = null;
                if (this.desiredRunning)
                    void this.start({ manual: false, consolePort });
            }, delayMs);
            this.restartTimer.unref?.();
        });
    }
    async stop() {
        this.desiredRunning = false;
        this.clearRestartTimer();
        if (!this.child) {
            this.status.running = false;
            this.status.pid = null;
            return { ok: true, alreadyStopped: true, status: this.getStatus() };
        }
        if (this.stoppingPromise)
            return this.stoppingPromise;
        const proc = this.child;
        const pid = proc.pid;
        this.pushLog('sys', `正在平滑关闭托管微信 4.x 桥 (PID=${pid ?? '?'})…`);
        this.stoppingPromise = new Promise((resolve) => {
            let settled = false;
            const finish = () => {
                if (settled)
                    return;
                settled = true;
                this.stoppingPromise = null;
                this.status.running = false;
                this.status.pid = null;
                resolve({ ok: true, status: this.getStatus() });
            };
            proc.once('exit', finish);
            try {
                if (proc.stdin && !proc.stdin.destroyed) {
                    proc.stdin.write('{"type":"shutdown"}\n');
                    proc.stdin.end();
                }
            }
            catch (cause) {
                fallbackChannel.publish('whale-bridge-launcher:write:stop.write', cause);
            }
            const killFallback = setTimeout(() => {
                if (settled)
                    return;
                try {
                    if (process.platform === 'win32' && pid) {
                        const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
                            windowsHide: true,
                            stdio: 'ignore',
                        });
                        killer.on('error', () => {
                            try {
                                proc.kill();
                            }
                            catch (cause) {
                                fallbackChannel.publish('whale-bridge-launcher:cleanup:stop.kill', cause);
                            }
                        });
                    }
                    else {
                        proc.kill('SIGTERM');
                    }
                }
                catch (cause) {
                    fallbackChannel.publish('whale-bridge-launcher:cleanup:stop.kill', cause);
                }
            }, 1800);
            killFallback.unref?.();
            const hardDeadline = setTimeout(() => {
                if (!settled) {
                    try {
                        proc.kill('SIGKILL');
                    }
                    catch (cause) {
                        fallbackChannel.publish('whale-bridge-launcher:cleanup:stop.kill', cause);
                    }
                    finish();
                }
            }, 4500);
            hardDeadline.unref?.();
        });
        return this.stoppingPromise;
    }
    async restart({ consolePort = 3120 } = {}) {
        await this.stop();
        this.crashTimestamps = [];
        return this.start({ manual: true, consolePort });
    }
    clearLogs() {
        this.logRing.length = 0;
        return { ok: true };
    }
    getLogs(maxLines = 160) {
        const lim = Math.max(1, Math.min(MAX_LOG_LINES, Number(maxLines) || 160));
        return this.logRing.slice(-lim);
    }
    detect({ customPath = '', customDir = '' } = {}) {
        const candidates = this.detectInstallations({ customDir: String(customPath || customDir || '').trim() });
        return {
            ok: candidates.length > 0,
            preferred: candidates[0] || null,
            candidates,
        };
    }
    getStatus({ includeLogs = true, probeInstalls = false } = {}) {
        this.ensureManagedDirs();
        const mCfg = this.readManagedLauncherCfg();
        const detectedList = probeInstalls
            ? this.detectInstallations()
            : this.activeInstall
                ? [this.activeInstall]
                : [];
        const currentInst = this.activeInstall || detectedList[0] || null;
        return {
            config: mCfg,
            running: Boolean(this.child && this.status.running),
            pid: this.status.pid,
            startedAt: this.status.startedAt,
            lastExitAt: this.status.lastExitAt,
            lastExitCode: this.status.lastExitCode,
            lastSignal: this.status.lastSignal,
            lastError: this.status.lastError,
            restartCount: this.status.restartCount,
            wechatRestartRecoveries: this.status.wechatRestartRecoveries,
            activeInstall: currentInst,
            activeFlavor: currentInst?.flavor || '',
            activeDriverVersion: currentInst?.wechatautoVersion || '',
            activeInstallRoot: currentInst?.installRoot || '',
            activePythonExe: currentInst?.pythonExe || '',
            managedStateDir: this.managedRoot,
            ...(probeInstalls
                ? {
                    detectedInstalls: detectedList,
                    detected: {
                        ok: detectedList.length > 0,
                        preferred: detectedList[0] || null,
                        candidates: detectedList,
                    },
                }
                : {}),
            managedDirs: {
                stickerOutboxDir: this.stickerOutboxDir,
                fileOutboxDir: this.fileOutboxDir,
            },
            logCount: this.logRing.length,
            ...(includeLogs ? { logs: this.getLogs(160) } : {}),
        };
    }
}
