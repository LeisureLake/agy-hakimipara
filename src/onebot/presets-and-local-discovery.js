import { fallbackChannel } from '../runtime-error-telemetry.js';
/**
 * OneBot v11 框架接入预设清单、在线连接探测与本机零配置扫描器
 * (src/onebot/presets-and-local-discovery.js)
 *
 * 从 src/onebot-client.js 无环拆出，通过依赖注入绑定 normalizeOneBotConfig 与 OneBotClient。
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
export function createOneBotDiscoveryTools({ normalizeOneBotConfig, OneBotClient, }) {
    /**
     * 在线测试任意候选 OneBot 配置（供控制台「测试连接」按钮使用，不影响当前运行实例）
     */
    async function probeOneBotConnection(candidate = {}, currentBot = null) {
        const norm = normalizeOneBotConfig(candidate);
        const startedAt = Date.now();
        // 若测试的是当前正在监听的反向 WS 模式，直接通过已连入的反向连接探测
        if (norm.mode === 'ws-reverse') {
            if (!currentBot || currentBot.mode !== 'ws-reverse' || !currentBot.isConnected) {
                return {
                    ok: false,
                    mode: 'ws-reverse',
                    latencyMs: Date.now() - startedAt,
                    hint: `当前反向 WebSocket 监听就绪（路径 ${norm.reversePath}），尚未检测到机器人连入。请先在机器人框架（NapCat / LLOneBot / Lagrange）中填写反向 WS 地址并启用。`,
                };
            }
            try {
                const login = await currentBot.getLoginInfo({ timeoutMs: 5000 });
                let version = null;
                let status = null;
                try {
                    version = await currentBot.getVersionInfo({ timeoutMs: 4000 });
                }
                catch (cause) {
                    fallbackChannel.publish('onebot.presets-and-local-discovery:fallback:probeOneBotConnection.getVersionInfo', cause);
                }
                try {
                    status = await currentBot.getStatus({ timeoutMs: 4000 });
                }
                catch (cause) {
                    fallbackChannel.publish('onebot.presets-and-local-discovery:fallback:probeOneBotConnection.getStatus', cause);
                }
                return {
                    ok: true,
                    mode: 'ws-reverse',
                    latencyMs: Date.now() - startedAt,
                    self: login,
                    version,
                    status,
                };
            }
            catch (err) {
                return {
                    ok: false,
                    mode: 'ws-reverse',
                    latencyMs: Date.now() - startedAt,
                    error: err?.message ?? String(err),
                };
            }
        }
        // 临时拨号测试正向 WS 和可选 HTTP
        const temp = new OneBotClient({
            ...norm,
            reconnect: false,
            requestTimeoutMs: 6000,
        });
        temp.on('error', () => { });
        try {
            await temp.connect();
            const login = await temp.getLoginInfo({ timeoutMs: 5000 });
            let version = null;
            let status = null;
            try {
                version = await temp.getVersionInfo({ timeoutMs: 4000 });
            }
            catch (cause) {
                fallbackChannel.publish('onebot.presets-and-local-discovery:fallback:probeOneBotConnection.getVersionInfo', cause);
            }
            try {
                status = await temp.getStatus({ timeoutMs: 4000 });
            }
            catch (cause) {
                fallbackChannel.publish('onebot.presets-and-local-discovery:fallback:probeOneBotConnection.getStatus', cause);
            }
            let httpReachable = null;
            if (norm.mode === 'hybrid' && norm.httpUrl) {
                try {
                    const httpRes = await temp.requestViaHttp('get_login_info', {}, { timeoutMs: 4000 });
                    httpReachable = httpRes?.status === 'ok' && httpRes?.retcode === 0;
                }
                catch (httpErr) {
                    httpReachable = false;
                    return {
                        ok: true,
                        partialWarning: `正向 WebSocket 连接成功，但附加的 HTTP API (${norm.httpUrl}) 测试失败：${httpErr?.message ?? httpErr}。可直接切换为「正向 WebSocket（单端口）」模式或修正 HTTP 端口。`,
                        mode: norm.mode,
                        latencyMs: Date.now() - startedAt,
                        self: login,
                        version,
                        status,
                        httpReachable,
                    };
                }
            }
            return {
                ok: true,
                mode: norm.mode,
                latencyMs: Date.now() - startedAt,
                self: login,
                version,
                status,
                httpReachable,
            };
        }
        catch (err) {
            return {
                ok: false,
                mode: norm.mode,
                latencyMs: Date.now() - startedAt,
                error: err?.message ?? String(err),
            };
        }
        finally {
            temp.close(1000, 'probe-done');
        }
    }
    return {
        probeOneBotConnection,
        inspectLocalOneBotConfigFile,
        discoverLocalOneBotConfig,
    };
}
/**
 * 只读解析本机已安装的 OneBot 框架配置文件（支持 OpenQQ / SnowLuma / LLOneBot / Lagrange）。
 * 仅在操作者于控制台主动点击「从本机配置文件导入」时运行，不修改外部文件，也不将任何路径写入代码库。
 */
function extractPathFromWsUrl(rawUrl, fallback = '/onebot/v11/ws') {
    try {
        const u = new URL(String(rawUrl));
        const p = (u.pathname || '').replace(/\/+$/, '');
        return p || fallback;
    }
    catch {
        return fallback;
    }
}
function parseOneBotConfigFileEntry(file, preferredPreset = '') {
    let parsed;
    try {
        parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    }
    catch {
        return null;
    }
    if (!parsed || typeof parsed !== 'object')
        return null;
    const baseName = path.basename(file).toLowerCase();
    const wantReverse = /reverse$/i.test(String(preferredPreset || ''));
    const wantForward = /forward$/i.test(String(preferredPreset || ''));
    let mtimeMs = 0;
    try {
        mtimeMs = fs.statSync(file).mtimeMs || 0;
    }
    catch (cause) {
        fallbackChannel.publish('onebot.presets-and-local-discovery:lookup:parseOneBotConfigFileEntry.statSync', cause);
    }
    const source = { file, parsed, wantReverse, wantForward, baseName, mtimeMs };
    return (readOpenQQ(source) ??
        readLagrange(source) ??
        readLiteLoader(source) ??
        readNetwork(source) ??
        readFlatConfig(source));
}
function readOpenQQ({ baseName, parsed, wantReverse, wantForward, file, mtimeMs, }) {
    // 1) OpenQQ: config/openqq.json
    if (baseName === 'openqq.json' ||
        (parsed.version === 1 && parsed.ws && typeof parsed.qqRoot === 'string')) {
        const wsHost = !parsed.ws?.host || parsed.ws.host === '0.0.0.0' ? '127.0.0.1' : parsed.ws.host;
        const wsPort = Number(parsed.ws?.port) || 3001;
        const httpEnabled = Boolean(parsed.http?.enabled);
        const httpHost = !parsed.http?.host || parsed.http.host === '0.0.0.0' ? '127.0.0.1' : parsed.http.host;
        const httpPort = Number(parsed.http?.port) || 5700;
        const wsEnabled = parsed.ws?.enabled !== false;
        const revList = Array.isArray(parsed.reverseWs) ? parsed.reverseWs : [];
        const revItem = revList.find((x) => x?.enabled !== false) || revList[0] || null;
        const topTok = String(parsed.accessToken ?? '').trim();
        if ((wantReverse && !wantForward) || (!wsEnabled && revItem)) {
            return {
                ok: true,
                framework: 'OpenQQ',
                preset: 'openqq-reverse',
                mode: 'ws-reverse',
                wsUrl: `ws://${wsHost}:${wsPort}`,
                httpUrl: httpEnabled ? `http://${httpHost}:${httpPort}` : '',
                reversePath: revItem?.url ? extractPathFromWsUrl(revItem.url, '/onebot/v11/ws') : '/onebot/v11/ws',
                accessToken: String(revItem?.token ?? topTok).trim(),
                httpAccessToken: '',
                fileName: path.basename(file),
                mtimeMs,
            };
        }
        return {
            ok: true,
            framework: 'OpenQQ',
            preset: wsEnabled ? 'openqq-forward' : 'openqq-reverse',
            mode: wsEnabled ? (httpEnabled ? 'hybrid' : 'ws') : 'ws-reverse',
            wsUrl: `ws://${wsHost}:${wsPort}`,
            httpUrl: httpEnabled ? `http://${httpHost}:${httpPort}` : '',
            accessToken: topTok,
            httpAccessToken: '',
            fileName: path.basename(file),
            mtimeMs,
        };
    }
    return null;
}
function readLagrange({ parsed, wantReverse, file, mtimeMs }) {
    // 2) Lagrange.OneBot: appsettings.json (`Implementations: [ForwardWebSocket, Http, ReverseWebSocket]`)
    if (Array.isArray(parsed.Implementations)) {
        const fwd = parsed.Implementations.find((x) => x?.Type === 'ForwardWebSocket');
        const httpImpl = parsed.Implementations.find((x) => x?.Type === 'Http');
        const rev = parsed.Implementations.find((x) => x?.Type === 'ReverseWebSocket');
        if ((wantReverse && rev) || (!fwd && rev)) {
            const suffix = String(rev.Suffix || '').trim();
            return {
                ok: true,
                framework: 'Lagrange.OneBot',
                preset: 'lagrange-reverse',
                mode: 'ws-reverse',
                wsUrl: 'ws://127.0.0.1:8081',
                httpUrl: '',
                reversePath: suffix && suffix !== '/' ? suffix : '/onebot/v11/ws',
                accessToken: String(rev.AccessToken ?? '').trim(),
                httpAccessToken: '',
                fileName: path.basename(file),
                mtimeMs,
            };
        }
        if (fwd || httpImpl) {
            const wsHost = !fwd?.Host || fwd.Host === '0.0.0.0' || fwd.Host === '*' ? '127.0.0.1' : fwd.Host;
            const wsPort = Number(fwd?.Port) || 8081;
            const wsSuffix = String(fwd?.Suffix || '').trim();
            const wsTok = String(fwd?.AccessToken ?? '').trim();
            const httpHost = !httpImpl?.Host || httpImpl.Host === '0.0.0.0' || httpImpl.Host === '*' ? '127.0.0.1' : httpImpl.Host;
            const httpPort = Number(httpImpl?.Port) || 8080;
            const httpSuffix = String(httpImpl?.Suffix || '').trim();
            const httpTok = String(httpImpl?.AccessToken ?? '').trim();
            return {
                ok: true,
                framework: 'Lagrange.OneBot',
                preset: 'lagrange-forward',
                mode: fwd && httpImpl ? 'hybrid' : 'ws',
                wsUrl: fwd
                    ? `ws://${wsHost}:${wsPort}${wsSuffix && wsSuffix !== '/' ? wsSuffix : ''}`
                    : 'ws://127.0.0.1:8081',
                httpUrl: httpImpl
                    ? `http://${httpHost}:${httpPort}${httpSuffix && httpSuffix !== '/' ? httpSuffix : ''}`
                    : '',
                accessToken: wsTok || httpTok,
                httpAccessToken: httpImpl && httpTok && httpTok !== wsTok ? httpTok : '',
                fileName: path.basename(file),
                mtimeMs,
            };
        }
    }
    return null;
}
function readLiteLoader({ parsed, wantReverse, file, mtimeMs }) {
    // 3) LLOneBot / LuckyLilliaBot: LiteLoaderQQNT `config_<QQ>.json` (`ob11` schema)
    if (parsed.ob11 && typeof parsed.ob11 === 'object') {
        const ob11 = parsed.ob11;
        const tok = String(ob11.token ?? parsed.token ?? '').trim();
        const wsEnabled = ob11.enableWs !== false;
        const httpEnabled = Boolean(ob11.enableHttp);
        const revEnabled = Boolean(ob11.enableWsReverse || ob11.reverseWs?.enable);
        const revUrls = Array.isArray(ob11.wsReverseUrls)
            ? ob11.wsReverseUrls
            : Array.isArray(ob11.reverseWs?.urls)
                ? ob11.reverseWs.urls
                : [];
        const wsPort = Number(ob11.wsPort) || 3001;
        const httpPort = Number(ob11.httpPort) || 3000;
        if ((wantReverse && revEnabled) || (!wsEnabled && revEnabled)) {
            return {
                ok: true,
                framework: 'LLOneBot',
                preset: 'llonebot-reverse',
                mode: 'ws-reverse',
                wsUrl: `ws://127.0.0.1:${wsPort}`,
                httpUrl: httpEnabled ? `http://127.0.0.1:${httpPort}` : '',
                reversePath: revUrls[0] ? extractPathFromWsUrl(revUrls[0], '/onebot/v11/ws') : '/onebot/v11/ws',
                accessToken: tok,
                httpAccessToken: '',
                fileName: path.basename(file),
                mtimeMs,
            };
        }
        return {
            ok: true,
            framework: 'LLOneBot',
            preset: 'llonebot-forward',
            mode: httpEnabled ? 'hybrid' : 'ws',
            wsUrl: `ws://127.0.0.1:${wsPort}`,
            httpUrl: httpEnabled ? `http://127.0.0.1:${httpPort}` : '',
            accessToken: tok,
            httpAccessToken: '',
            fileName: path.basename(file),
            mtimeMs,
        };
    }
    return null;
}
function readNetwork({ parsed, baseName, file, wantReverse, mtimeMs }) {
    // 4) NapCatQQ v4 (`network.{websocketServers, websocketClients, httpServers}`) & SnowLuma v2 (`networks.{wsServers, wsClients, httpServers}`)
    const netObj = parsed.network && typeof parsed.network === 'object'
        ? parsed.network
        : parsed.networks && typeof parsed.networks === 'object'
            ? parsed.networks
            : null;
    if (netObj) {
        const isNapCatSchema = Boolean(parsed.network) ||
            Array.isArray(netObj.websocketServers) ||
            Array.isArray(netObj.websocketClients) ||
            /^onebot11_/i.test(baseName) ||
            /napcat/i.test(file);
        const isSnowDir = !isNapCatSchema || /snowluma/i.test(file);
        const wsServers = Array.isArray(netObj.websocketServers)
            ? netObj.websocketServers
            : Array.isArray(netObj.wsServers)
                ? netObj.wsServers
                : [];
        const httpServers = Array.isArray(netObj.httpServers) ? netObj.httpServers : [];
        const wsClients = Array.isArray(netObj.websocketClients)
            ? netObj.websocketClients
            : Array.isArray(netObj.wsClients)
                ? netObj.wsClients
                : [];
        const enabledWsSrv = wsServers.find((x) => x?.enable !== false && x?.enabled !== false) || null;
        const enabledHttpSrv = httpServers.find((x) => x?.enable !== false && x?.enabled !== false) || null;
        const enabledWsClient = wsClients.find((x) => x?.enable !== false && x?.enabled !== false) || null;
        // 若用户选了反向预设，或该配置仅开启了反向客户端（NapCat 默认常见配置）
        if ((wantReverse && enabledWsClient) ||
            (!enabledWsSrv &&
                !(enabledHttpSrv?.enableWebsocket || enabledHttpSrv?.enableWebSocket) &&
                enabledWsClient)) {
            const revTok = String(enabledWsClient.token ?? enabledWsClient.accessToken ?? '').trim();
            return {
                ok: true,
                framework: isNapCatSchema && !/snowluma/i.test(file) ? 'NapCatQQ' : 'SnowLuma',
                preset: 'napcat-reverse',
                mode: 'ws-reverse',
                wsUrl: 'ws://127.0.0.1:3001',
                httpUrl: '',
                reversePath: enabledWsClient.url
                    ? extractPathFromWsUrl(enabledWsClient.url, '/onebot/v11/ws')
                    : '/onebot/v11/ws',
                accessToken: revTok,
                httpAccessToken: '',
                fileName: path.basename(file),
                mtimeMs,
            };
        }
        const wsSrv = enabledWsSrv ||
            (enabledHttpSrv && (enabledHttpSrv.enableWebsocket || enabledHttpSrv.enableWebSocket)
                ? enabledHttpSrv
                : wsServers[0]) ||
            null;
        const httpSrv = enabledHttpSrv || (wsServers.length === 0 ? httpServers[0] : null);
        const describeWebsocketServer = () => {
            const wsHost = !wsSrv?.host || wsSrv.host === '0.0.0.0' ? '127.0.0.1' : wsSrv.host;
            const wsPort = Number(wsSrv?.port) || 3001;
            const wsPath = wsSrv?.path && wsSrv.path !== '/' ? String(wsSrv.path) : '';
            const wsTok = String(wsSrv?.accessToken ?? wsSrv?.token ?? '').trim();
            const httpHost = !httpSrv?.host || httpSrv.host === '0.0.0.0' ? '127.0.0.1' : httpSrv.host;
            const httpPort = Number(httpSrv?.port) || 3000;
            const httpPath = httpSrv?.path && httpSrv.path !== '/' ? String(httpSrv.path) : '';
            const httpTok = String(httpSrv?.accessToken ?? httpSrv?.token ?? '').trim();
            const fwName = isNapCatSchema && !/snowluma/i.test(file) ? 'NapCatQQ' : isSnowDir ? 'SnowLuma' : 'SnowLuma / NapCat';
            const presetName = fwName === 'NapCatQQ' ? 'napcat-forward' : 'snowluma-forward';
            return {
                ok: true,
                framework: fwName,
                preset: presetName,
                mode: wsSrv && httpSrv ? 'hybrid' : 'ws',
                wsUrl: wsSrv ? `ws://${wsHost}:${wsPort}${wsPath}` : 'ws://127.0.0.1:3001',
                httpUrl: httpSrv ? `http://${httpHost}:${httpPort}${httpPath}` : '',
                accessToken: wsTok || httpTok,
                httpAccessToken: httpSrv && httpTok && httpTok !== wsTok ? httpTok : '',
                fileName: path.basename(file),
                mtimeMs,
            };
        };
        if (wsSrv || httpSrv) {
            return describeWebsocketServer();
        }
        // 检测到 NapCat / SnowLuma v4 network 结构但尚未添加任何可用网络节点：禁止穿透到 flat 兜底误判成 SnowLuma。
        const fwUnconf = isNapCatSchema && !/snowluma/i.test(file) ? 'NapCatQQ' : 'SnowLuma / OneBot';
        return {
            ok: false,
            unconfigured: true,
            framework: fwUnconf,
            fileName: path.basename(file),
            mtimeMs,
            error: `已检测到 ${fwUnconf} 配置文件（${path.basename(file)}），但其中尚未启用任何 OneBot 网络服务。请先在机器人 WebUI 的「网络配置」里新建正向 WebSocket 服务器或反向 WebSocket 客户端后再点导入。`,
        };
    }
    return null;
}
function readFlatConfig({ parsed, baseName, file, mtimeMs }) {
    // 5) Flat SnowLuma / LLOneBot / OneBot onebot_*.json schema
    const obNode = parsed.onebot && typeof parsed.onebot === 'object' ? parsed.onebot : parsed;
    const tok = String(obNode.access_token ?? obNode.accessToken ?? obNode.token ?? parsed.token ?? '').trim();
    const httpTok = String(obNode.http_access_token ?? obNode.httpAccessToken ?? '').trim();
    const wsPort = Number(obNode.ws_port ?? obNode.wsPort ?? obNode.websocket_port ?? obNode?.ws?.port ?? 3001) || 3001;
    const httpPort = Number(obNode.http_port ?? obNode.httpPort ?? obNode?.http?.port ?? 3000) || 3000;
    const wsUrlExplicit = typeof obNode.ws_url === 'string' ? obNode.ws_url : typeof obNode.wsUrl === 'string' ? obNode.wsUrl : '';
    const httpUrlExplicit = typeof obNode.http_url === 'string'
        ? obNode.http_url
        : typeof obNode.httpUrl === 'string'
            ? obNode.httpUrl
            : '';
    if (baseName.startsWith('onebot') || tok || obNode.ws_port || obNode.http_port) {
        return {
            ok: true,
            framework: 'SnowLuma / OneBot',
            preset: 'snowluma-forward',
            mode: 'hybrid',
            wsUrl: wsUrlExplicit || `ws://127.0.0.1:${wsPort}`,
            httpUrl: httpUrlExplicit || `http://127.0.0.1:${httpPort}`,
            accessToken: tok,
            httpAccessToken: httpTok && httpTok !== tok ? httpTok : '',
            fileName: path.basename(file),
            mtimeMs,
        };
    }
    return null;
}
function collectCandidateConfigFiles(customPath = '') {
    const candidates = [];
    const seen = new Set();
    const trimmed = String(customPath ?? '')
        .trim()
        .replace(/^["']|["']$/g, '');
    const pushIfFile = (p, known) => {
        try {
            const abs = path.resolve(p);
            const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
            if (seen.has(key))
                return;
            if ((known ?? fs.statSync(abs, { throwIfNoEntry: false }))?.isFile()) {
                seen.add(key);
                candidates.push(abs);
            }
        }
        catch (cause) {
            fallbackChannel.publish('onebot.presets-and-local-discovery:lookup:pushIfFile.statSync', cause);
        }
    };
    const scanJsonPattern = (dir, re) => {
        try {
            if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory())
                return;
            const files = fs
                .readdirSync(dir)
                .filter((f) => re.test(f))
                .flatMap((name) => {
                const file = path.join(dir, name);
                const stat = fs.statSync(file, { throwIfNoEntry: false });
                return stat?.isFile() ? [{ file, stat }] : [];
            })
                .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
            for (const { file, stat } of files)
                pushIfFile(file, stat);
        }
        catch (cause) {
            fallbackChannel.publish('onebot.presets-and-local-discovery:lookup:scanJsonPattern.statSync', cause);
        }
    };
    const scanDirForConfigs = (dir) => {
        try {
            const abs = path.resolve(dir);
            if (!fs.statSync(abs, { throwIfNoEntry: false })?.isDirectory())
                return;
            scanJsonPattern(path.join(abs, 'config'), /^(?:onebot|config_).*\.json$/i);
            scanJsonPattern(path.join(abs, 'napcat', 'config'), /^onebot.*\.json$/i);
            scanJsonPattern(path.join(abs, 'data'), /^config_.*\.json$/i);
            pushIfFile(path.join(abs, 'config', 'openqq.json'));
            pushIfFile(path.join(abs, 'openqq.json'));
            pushIfFile(path.join(abs, 'appsettings.json'));
            scanJsonPattern(abs, /^(?:onebot|config_).*\.json$/i);
        }
        catch (cause) {
            fallbackChannel.publish('onebot.presets-and-local-discovery:lookup:scanDirForConfigs.statSync', cause);
        }
    };
    if (trimmed) {
        pushIfFile(trimmed);
        scanDirForConfigs(trimmed);
        return candidates;
    }
    const home = os.homedir();
    const botDirRe = /^(?:snowluma|napcat|openqq|llonebot|luckylilliabot|lagrange)(?:[-_.\s].*)?$/i;
    const liteLoaderRoots = [
        process.env.LITELOADERQQNT_PROFILE ? path.resolve(process.env.LITELOADERQQNT_PROFILE) : '',
        path.join(home, 'Documents', 'LiteLoaderQQNT'),
    ].filter((x) => !!x);
    const commonRoots = [
        ...liteLoaderRoots.flatMap((ll) => [
            path.join(ll, 'data', 'LLOneBot'),
            path.join(ll, 'data', 'LuckyLilliaBot'),
            path.join(ll, 'plugins', 'NapCat'),
        ]),
        path.join(home, 'NapCat'),
        path.join(home, 'Desktop', 'NapCat'),
        path.join(home, 'SnowLuma'),
        path.join(home, 'Desktop', 'SnowLuma'),
        path.join(home, 'OpenQQ'),
        path.join(home, 'Desktop', 'OpenQQ'),
        path.join(home, 'Downloads', 'OpenQQ'),
        path.join(home, 'Lagrange'),
        path.join(home, 'Desktop', 'Lagrange'),
        process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'SnowLuma') : '',
        process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'SnowLuma') : '',
        process.env.APPDATA ? path.join(process.env.APPDATA, 'SnowLuma') : '',
    ].filter((x) => !!x);
    if (process.platform === 'win32') {
        for (const drive of ['C:', 'D:', 'E:', 'F:']) {
            commonRoots.push(`${drive}\\NapCat`, `${drive}\\Programs\\NapCat`, `${drive}\\SnowLuma`, `${drive}\\Programs\\SnowLuma`, `${drive}\\Program Files\\SnowLuma`, `${drive}\\OpenQQ`, `${drive}\\Programs\\OpenQQ`, `${drive}\\Lagrange`);
            try {
                for (const top of fs.readdirSync(`${drive}\\`, { withFileTypes: true })) {
                    if (!top.isDirectory() ||
                        top.name.startsWith('$') ||
                        top.name === 'Windows' ||
                        top.name === 'System Volume Information')
                        continue;
                    const d1 = path.join(`${drive}\\`, top.name);
                    if (botDirRe.test(top.name)) {
                        commonRoots.push(d1);
                    }
                    try {
                        for (const sub of fs.readdirSync(d1, { withFileTypes: true })) {
                            if (!sub.isDirectory())
                                continue;
                            if (botDirRe.test(sub.name)) {
                                commonRoots.push(path.join(d1, sub.name));
                            }
                        }
                    }
                    catch (cause) {
                        fallbackChannel.publish('onebot.presets-and-local-discovery:lookup:collectCandidateConfigFiles.readdirSync', cause);
                    }
                }
            }
            catch (cause) {
                fallbackChannel.publish('onebot.presets-and-local-discovery:lookup:collectCandidateConfigFiles.readdirSync', cause);
            }
        }
    }
    for (const r of commonRoots)
        scanDirForConfigs(r);
    return candidates;
}
function matchesPreferredPreset(entry, preferredPreset = '') {
    const p = String(preferredPreset || '').toLowerCase();
    if (!p)
        return false;
    if (p.startsWith('snowluma'))
        return entry.framework === 'SnowLuma' || entry.preset === 'snowluma-forward';
    if (p.startsWith('napcat'))
        return entry.framework === 'NapCatQQ' || /napcat/i.test(entry.framework);
    if (p.startsWith('llonebot'))
        return entry.framework === 'LLOneBot';
    if (p.startsWith('openqq'))
        return entry.framework === 'OpenQQ';
    if (p.startsWith('lagrange'))
        return entry.framework === 'Lagrange.OneBot';
    return entry.preset === p;
}
function isLocalTcpPortOpen(rawUrl, timeoutMs = 250) {
    return new Promise((resolve) => {
        let host = '127.0.0.1';
        let port = 0;
        try {
            const u = new URL(String(rawUrl));
            host = u.hostname || '127.0.0.1';
            port = Number(u.port) || 0;
        }
        catch {
            resolve(false);
            return;
        }
        if (!port) {
            resolve(false);
            return;
        }
        const sock = net.createConnection({ host, port });
        let done = false;
        const finish = (ok) => {
            if (done)
                return;
            done = true;
            try {
                sock.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('onebot.presets-and-local-discovery:cleanup:finish.destroy', cause);
            }
            resolve(ok);
        };
        sock.setTimeout(timeoutMs);
        sock.on('connect', () => finish(true));
        sock.on('timeout', () => finish(false));
        sock.on('error', () => finish(false));
    });
}
function inspectLocalOneBotConfigFile(customPath = '', { preferredPreset = '' } = {}) {
    const trimmed = String(customPath ?? '').trim();
    const parsedEntries = collectCandidateConfigFiles(trimmed)
        .map((f) => parseOneBotConfigFileEntry(f, preferredPreset))
        .filter((x) => !!x);
    const validEntries = parsedEntries.filter((e) => e.ok === true);
    if (validEntries.length > 0) {
        validEntries.sort((a, b) => {
            const aMatch = matchesPreferredPreset(a, preferredPreset) ? 1 : 0;
            const bMatch = matchesPreferredPreset(b, preferredPreset) ? 1 : 0;
            if (aMatch !== bMatch)
                return bMatch - aMatch;
            return (b.mtimeMs || 0) - (a.mtimeMs || 0);
        });
        const best = { ...validEntries[0] };
        delete best.mtimeMs;
        return best;
    }
    return describeMissingConfig(parsedEntries, trimmed);
}
function describeMissingConfig(parsedEntries, trimmed) {
    const unconfigured = parsedEntries.filter((e) => !e.ok && e.unconfigured);
    if (unconfigured.length > 0) {
        unconfigured.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
        const first = unconfigured[0];
        return { ok: false, framework: first.framework, fileName: first.fileName, error: first.error };
    }
    return {
        ok: false,
        error: trimmed
            ? '未在该路径下找到可识别的配置文件（支持 OpenQQ 的 openqq.json、SnowLuma/NapCat/LLOneBot 的 onebot_*.json、Lagrange 的 appsettings.json）'
            : '未在默认目录扫描到配置文件，请在输入框粘贴你的机器人安装目录或配置文件路径后再点导入',
    };
}
/**
 * 异步增强版本机配置发现：同时结合「当前选中的预设卡片」与「端口实时在线状态」挑选最佳配置。
 */
async function discoverLocalOneBotConfig(customPath = '', { preferredPreset = '' } = {}) {
    const trimmed = String(customPath ?? '').trim();
    const parsedEntries = collectCandidateConfigFiles(trimmed)
        .map((f) => parseOneBotConfigFileEntry(f, preferredPreset))
        .filter((x) => !!x);
    const validEntries = parsedEntries.filter((e) => e.ok === true);
    if (validEntries.length === 0) {
        return describeMissingConfig(parsedEntries, trimmed);
    }
    const enriched = await Promise.all(validEntries.map(async (entry) => ({
        entry,
        preferred: matchesPreferredPreset(entry, preferredPreset) ? 1 : 0,
        live: (await isLocalTcpPortOpen(entry.wsUrl)) ? 1 : 0,
    })));
    enriched.sort((a, b) => {
        // 若指定了路径，直接按预设匹配 + 最新修改时间；未指定路径自动扫描时，优先挑选正在运行且匹配当前预设的实例
        if (!trimmed &&
            a.preferred !== b.preferred &&
            (a.live === b.live || (a.preferred && a.live) || (b.preferred && b.live))) {
            return b.preferred - a.preferred;
        }
        if (!trimmed && a.live !== b.live)
            return b.live - a.live;
        if (a.preferred !== b.preferred)
            return b.preferred - a.preferred;
        return (b.entry.mtimeMs || 0) - (a.entry.mtimeMs || 0);
    });
    const best = { ...enriched[0].entry, portListening: Boolean(enriched[0].live) };
    delete best.mtimeMs;
    return best;
}
export { ONEBOT_MODES, ONEBOT_PRESETS } from '../v5/onebot-presets.js';
