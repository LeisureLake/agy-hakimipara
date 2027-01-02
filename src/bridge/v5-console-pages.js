const host = globalThis;
import { allowsBackground } from '../v5/lite-runtime-mode.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { evaluateQuotaBrake } from './quota-brake.js';
import { readConsoleHtmlCached } from '../console-template-assembler.js';
import { syncLiveFfmpegPathFromDisk } from '../voice-core.js';
import { botConfigStore } from '../bot-credentials.js';
import { platforms } from '../chat-bots.js';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { boundPortOf, getCachedConsoleIndexPayload, ifNoneMatchHit, selectPrecompressedConsolePayload, negotiateGzipPayload, } from './v5-console-response.js';
export function serveConsolePage({ req, url, SECURITY_HEADERS, CODE_ROOT, getConsoleAssetVer, isSidecarReq, boundBridgePort, tokenEq, runtimeSidecarToken, getConsoleToken, res, }) {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const pageHeaders = {
            ...SECURITY_HEADERS,
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-cache, no-store, must-revalidate',
        };
        try {
            let html = readConsoleHtmlCached(CODE_ROOT);
            const verSuffix = encodeURIComponent(getConsoleAssetVer());
            html = html
                .replace(/href="(\/styles\/[a-z0-9-]+\.css)(?:\?[^"]*)?"/gi, `href="$1?v=${verSuffix}"`)
                .replace(/src="(\/views\/[a-z0-9-]+\.js)(?:\?[^"]*)?"/gi, `src="$1?v=${verSuffix}"`);
            if (isSidecarReq) {
                const bootPayload = JSON.stringify({
                    embedded: true,
                    bridgePort: boundBridgePort,
                }).replace(/</g, '\\u003c');
                const bootScript = `<script src="/preload.js"></script>\n<script>window.__CAT_SIDECAR__=${bootPayload};</script>`;
                html = html.replace('<head>', () => `<head>\n${bootScript}`);
                const urlTok = String(url.searchParams.get('sidecarToken') ?? url.searchParams.get('token') ?? '').trim();
                if (urlTok && tokenEq(urlTok, runtimeSidecarToken)) {
                    pageHeaders['set-cookie'] =
                        `__cat_sidecar_tok=${encodeURIComponent(runtimeSidecarToken)}; HttpOnly; SameSite=Strict; Path=/`;
                }
            }
            else {
                const liveConsoleTok = typeof getConsoleToken === 'function' ? String(getConsoleToken() || '').trim() : '';
                const urlConsoleTok = String(url.searchParams.get('token') ?? '').trim();
                if (liveConsoleTok && urlConsoleTok && tokenEq(urlConsoleTok, liveConsoleTok)) {
                    pageHeaders['set-cookie'] =
                        `__cat_console_tok=${encodeURIComponent(liveConsoleTok)}; HttpOnly; SameSite=Strict; Path=/`;
                }
            }
            const entry = getCachedConsoleIndexPayload(html, `${verSuffix}:${isSidecarReq ? 1 : 0}:${boundBridgePort}`);
            const hasSetCookie = Boolean(pageHeaders['set-cookie']);
            const cacheHeaders = hasSetCookie
                ? pageHeaders
                : { ...pageHeaders, 'cache-control': 'no-cache, must-revalidate', etag: entry.etag };
            if (!hasSetCookie && ifNoneMatchHit(req.headers['if-none-match'], entry)) {
                res.writeHead(304, { ...cacheHeaders, vary: 'Accept-Encoding' });
                res.end();
                return true;
            }
            const { body: htmlOut, encoding } = selectPrecompressedConsolePayload(req, entry);
            res.writeHead(200, {
                ...cacheHeaders,
                vary: 'Accept-Encoding',
                ...(encoding ? { 'content-encoding': encoding } : {}),
            });
            res.end(htmlOut);
        }
        catch {
            res.writeHead(500, pageHeaders);
            res.end('控制台页面缺失：public/console.html');
        }
        return true;
    }
    if (req.method === 'GET' && (url.pathname === '/pet' || url.pathname === '/pet.html')) {
        const petHeaders = {
            ...SECURITY_HEADERS,
            ...(isSidecarReq ? {} : { 'X-Frame-Options': 'SAMEORIGIN' }),
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-cache, no-store, must-revalidate',
        };
        try {
            let petHtml = fs.readFileSync(path.join(CODE_ROOT, 'public', 'pet.html'), 'utf8');
            const verSuffix = encodeURIComponent(getConsoleAssetVer());
            petHtml = petHtml.replace(/src="(\/views\/[a-z0-9-]+\.js)(?:\?[^"]*)?"/gi, `src="$1?v=${verSuffix}"`);
            const { body: petOut, gzipped: petGz } = negotiateGzipPayload(req, petHtml, 1024);
            res.writeHead(200, {
                ...petHeaders,
                vary: 'Accept-Encoding',
                ...(petGz ? { 'content-encoding': 'gzip' } : {}),
            });
            res.end(petOut);
        }
        catch {
            res.writeHead(500, petHeaders);
            res.end('桌宠页面缺失：public/pet.html');
        }
        return true;
    }
    return false;
}
export async function serveStatus({ readRoleState, getDshReady, getIsAgyBackend, getApi, req, sendJson, socialV2, isAgyEngineReady, PLUGIN_VERSION, getClosedAgentPreset, onebotHealthSnapshot, wechatHealthSnapshot, STATE_DIR, probeFfmpegExecutable, runtimeMetrics, silenceJudge, getState, resolveSessionPlatform, biliClient, biliRuntime, boundBridgePort, ROOT, getConsoleAssetVer, getLocalVersionInfo, CODE_ROOT, readActivityTail, }, cfg, currentMode) {
    const rs = readRoleState();
    const dshReady = getDshReady();
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({
            mode: currentMode,
            role: rs.role ?? null,
            roleMode: rs.mode ?? 'active',
            dshReady,
            socialV2Paused: socialV2.paused,
        });
        return;
    }
    const isAgyBackend = getIsAgyBackend();
    const api = getApi();
    let agyStatus = null;
    if (isAgyBackend) {
        try {
            await api.refreshClientLsStatus?.({ force: false });
        }
        catch (cause) {
            fallbackChannel.publish('bridge.console-server-runtime:fallback:createConsoleHttpServer.refreshClientLsStatus', cause);
        }
        agyStatus = (api.getLiveStatusAsync ? await api.getLiveStatusAsync() : api.getLiveStatus?.()) ?? null;
    }
    const agyReady = isAgyBackend ? isAgyEngineReady(agyStatus) : false;
    if (agyStatus)
        agyStatus.engineReady = agyReady;
    const consoleAssetVer = getConsoleAssetVer();
    const status = {
        version: PLUGIN_VERSION,
        backend: cfg.backend,
        mode: currentMode,
        closedAgentPreset: getClosedAgentPreset(),
        role: rs.role ?? null,
        roleMode: rs.mode ?? 'active',
        dshReady: isAgyBackend ? dshReady || agyReady : dshReady,
        dshConnected: isAgyBackend ? agyReady : dshReady,
        agy: agyStatus,
        ownerQQ: cfg.ownerQQ ?? null,
        adminQQs: cfg.adminQQs ?? [],
        accessMode: cfg.accessMode === 'blacklist' ? 'blacklist' : 'whitelist',
        groupAccessMode: (cfg.groupAccessMode ?? cfg.accessMode) === 'blacklist' ? 'blacklist' : 'whitelist',
        privateAccessMode: (cfg.privateAccessMode ?? cfg.accessMode) === 'blacklist' ? 'blacklist' : 'whitelist',
        allowGroups: cfg.allow?.groups ?? [],
        allowPrivate: cfg.allow?.private ?? [],
        denyGroups: cfg.deny?.groups ?? [],
        denyPrivate: cfg.deny?.private ?? [],
        socialV2Paused: socialV2.paused,
        onebot: onebotHealthSnapshot(),
        wechat: wechatHealthSnapshot(),
        ...(() => {
            const liveFfmpegPath = syncLiveFfmpegPathFromDisk(cfg, STATE_DIR ? path.dirname(STATE_DIR) : '');
            const ffmpegInfo = probeFfmpegExecutable({
                ffmpegPath: liveFfmpegPath || null,
                extraRoots: [cfg.wechat?.whaleWebhook?.managedLauncher?.installDir || ''],
            });
            return {
                ffmpeg: ffmpegInfo,
                observability: {
                    ...runtimeMetrics.getSnapshot({
                        silenceJudgeStats: silenceJudge.getStats(),
                        onebot: { ...onebotHealthSnapshot(), mode: cfg.onebot?.mode || 'hybrid' },
                        agy: agyStatus,
                        ffmpeg: ffmpegInfo,
                        sseClients: host.__catActiveLiveSseStreams?.size || 0,
                        sqliteDbPath: path.join(STATE_DIR, 'memory-v2.sqlite'),
                        activeSessions: countSessions(getState().sessions, resolveSessionPlatform),
                    }),
                    quotaBrake: evaluateQuotaBrake({
                        stateDir: STATE_DIR,
                        config: cfg?.socialV2?.wake?.quotaBrake ?? null,
                    }),
                },
            };
        })(),
        bilibili: {
            ...(await biliClient.getStatus({
                verifyOnline: false,
                dailyCommentLimit: cfg.bilibili?.dailyCommentLimit ?? 10,
            })),
            enabled: Boolean(cfg.bilibili?.enabled),
            ownerMid: cfg.bilibili?.ownerMid || '',
            ownerName: cfg.bilibili?.ownerName || '主人',
            pollerRunning: biliRuntime.running,
            lastPollAt: biliRuntime.lastPollAt,
        },
        consolePort: boundBridgePort,
        reverseWsUrl: `ws://127.0.0.1:${boundBridgePort}${cfg.onebot?.reversePath || '/onebot/v11/ws'}`,
        sidecarMode: Boolean(process.env.QQ_CAT_SIDECAR_MODE),
        dataDir: ROOT,
        uiAssetVer: consoleAssetVer,
        consoleAssetVer,
        pluginVersion: await getLocalVersionInfo(CODE_ROOT),
        activity: await readActivityTail(100),
    };
    sendJson(status);
    return;
}
export function listenConsoleServer(deps, server) {
    const { ROOT, port, getConsoleToken, probeExistingBridgePort, getCfg, getBot, getWechatBot, setConsoleServerRef, genericAdapter, readConfigObject, atomicWriteJson, releaseLock, log, } = deps;
    setConsoleServerRef(server);
    server.on('upgrade', (req, socket, head) => {
        try {
            const wechatBot = getWechatBot();
            const bot = getBot();
            if (!wechatBot?.handleUpgrade?.(req, socket, head) &&
                !bot.handleUpgrade(req, socket, head) &&
                !(allowsBackground() && genericAdapter.handleUpgrade(req, socket, head))) {
                socket.destroy();
            }
        }
        catch {
            try {
                socket.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('bridge.console-server-runtime:cleanup:listenConsoleServer.destroy', cause);
            }
        }
    });
    server.once('listening', () => {
        if (!allowsBackground())
            return;
        for (const key of platforms) {
            try {
                const file = path.join(ROOT, 'state', key + '-bot.json');
                if (fs.existsSync(file))
                    genericAdapter.bots.apply(key, botConfigStore({ readConfigObject, atomicWriteJson }).load(file, key));
            }
            catch {
                log('[bots] ' + key + ' 配置读取失败，未启动');
            }
        }
    });
    server.once('close', () => genericAdapter.bots?.close());
    server.listen(port, '127.0.0.1', () => {
        const actual = boundPortOf(server) ?? port;
        if (allowsBackground())
            deps.desktopPetRuntime?.bindServerPort?.(actual, (boundP) => {
                const u = new URL(`http://127.0.0.1:${boundP}/pet`);
                const liveTok = typeof getConsoleToken === 'function' ? String(getConsoleToken() || '').trim() : '';
                if (liveTok)
                    u.searchParams.set('token', liveTok);
                u.searchParams.set('mode', 'popup');
                return u.toString();
            });
        log(`本地桥接与反向 WS 网关已启动：http://127.0.0.1:${actual} (反向 WS: ws://127.0.0.1:${actual}${getCfg().onebot?.reversePath || '/onebot/v11/ws'})`);
    });
    server.on('error', (error) => {
        log(`桥接端口服务错误: ${error?.message ?? error}`);
        if (error?.code === 'EADDRINUSE') {
            if (process.env.QQ_CAT_SIDECAR_MODE) {
                const probe = probeExistingBridgePort(port, async (pRes) => {
                    pRes.resume();
                    if (pRes.statusCode === 200 || pRes.statusCode === 401 || pRes.statusCode === 403) {
                        log(`⚠️ 检测到固定桥接端口 ${port} 已有本桥接实例在线，退出当前重复 Sidecar 后端实例以防止双活竞争`);
                        await releaseLock();
                        process.exit(0);
                        return;
                    }
                    log(`⚠️ 固定桥接端口 ${port} 已被外部程序占用，自动改为系统分配空闲端口运行（可在控制台修改 consolePort）`);
                    server.listen(0, '127.0.0.1');
                });
                probe.on('error', () => {
                    log(`⚠️ 固定桥接端口 ${port} 已被占用，自动改为系统分配空闲端口运行（可在控制台修改 consolePort）`);
                    server.listen(0, '127.0.0.1');
                });
                probe.on('timeout', () => {
                    probe.destroy();
                });
                return;
            }
            console.error(`[bridge] 桥接端口 ${port} 已被占用（可能已有实例在运行），退出。`);
            process.exit(2);
        }
        process.exit(1);
    });
    return attachSidecar(server, port, getWechatBot, getBot, log);
}
function attachSidecar(server, port, getWechatBot, getBot, log) {
    const sidecarPort = parseInt(process.env.QQ_CAT_SIDECAR_PORT || '', 10);
    let sidecarServer = null;
    if (Number.isFinite(sidecarPort) && sidecarPort > 0 && sidecarPort !== port) {
        sidecarServer = http.createServer((req, res) => {
            req.__isSidecarPort = true;
            server.emit('request', req, res);
        });
        sidecarServer.on('upgrade', (req, socket, head) => {
            try {
                const wechatBot = getWechatBot();
                const bot = getBot();
                if (!wechatBot?.handleUpgrade?.(req, socket, head) && !bot.handleUpgrade(req, socket, head))
                    socket.destroy();
            }
            catch {
                try {
                    socket.destroy();
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.console-server-runtime:cleanup:listenConsoleServer.destroy', cause);
                }
            }
        });
        sidecarServer.listen(sidecarPort, '127.0.0.1', () => {
            log(`Antigravity 客户端内嵌面板服务已就绪：http://127.0.0.1:${sidecarPort}`);
        });
        sidecarServer.on('error', (err) => {
            log(`Sidecar 面板监听异常: ${err?.message ?? err}`);
        });
    }
    host.__qqCatCloseConsoleServers = () => {
        for (const listener of [sidecarServer, server]) {
            if (!listener)
                continue;
            try {
                listener.closeAllConnections?.();
            }
            catch {
                log('控制台连接未能全部断开，将继续关闭监听器');
            }
            try {
                listener.close();
            }
            catch {
                log('控制台监听器关闭失败，请检查端口占用');
            }
        }
    };
    return server;
}
function countSessions(sessions, resolve) {
    const keys = new Set();
    for (const key of Object.keys(sessions || {})) {
        const resolved = /^(?:group|private):/.test(key) ? resolve?.(key) : undefined;
        keys.add(resolved?.ok && resolved.key ? resolved.key : key);
    }
    return keys.size;
}
