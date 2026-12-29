import { allowsBackground } from './lite-runtime-mode.js';
function whaleEnabled(enabled) {
    return allowsBackground() && enabled;
}
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { recordOperationFailure } from '../runtime-error-telemetry.js';
import { buildWhaleAdapterStatus, handleWhaleSendPermissionHttp, } from '../whale/send-permission-and-status.js';
import http from 'node:http';
import { formatEndpointUrl, isWhaleProtocolPath, maskWhaleWebhookConfig, } from '../whale/id-store-and-config.js';
import { handleWhaleVisionDescribeRequest } from '../whale/extension-and-admin-dispatch.js';
import { syncWhaleContactsBatch } from '../whale/parity-helpers.js';
function createHttpHandler(services, processInboundMessage) {
    const { visionRateTimestamps, describeImageFn, readWhaleConfig, verifyAuth, runtimeState, wechatHealth, getCfg, } = services;
    const handleVisionRequest = (body, { isLoopback = false } = {}) => handleWhaleVisionDescribeRequest(body, { isLoopback, visionRateTimestamps, describeImageFn });
    function heartbeatText(value, limit) {
        return String(value ?? '').trim().slice(0, limit);
    }
    async function handleHttpRequest(req, res, urlObj, { readBody, sendJson, isLoopback = false }) {
        const pathname = String(urlObj?.pathname || '').replace(/\/+$/, '') || '/';
        if (!isWhaleProtocolPath(pathname))
            return false;
        const wCfg = readWhaleConfig();
        const enabled = whaleEnabled(wCfg.enabled);
        if (req.method === 'GET' && pathname === '/healthz') {
            if (!enabled) {
                sendJson({ ok: false, up: false, service: 'agy-hakimipara', error: 'Whale 微信 4.x 兼容网关未开启' }, 503);
                return true;
            }
            sendJson({
                ok: true,
                up: true,
                service: 'whale-girl',
                compatHost: 'agy-hakimipara',
                pid: process.pid,
            }, 200);
            return true;
        }
        if (req.method === 'GET' && pathname === '/webhook/wechat') {
            if (!enabled) {
                sendJson({ ok: true, skipped: 'adapter_disabled' }, 200);
                return true;
            }
            const auth = verifyAuth(req, urlObj, { isLoopback });
            if (!auth.ok) {
                sendJson({ ok: false, error: auth.error }, auth.status || 401);
                return true;
            }
            sendJson({ ok: true, ready: true, service: 'agy-hakimipara' }, 200);
            return true;
        }
        if (req.method === 'POST' && pathname === '/api/bridge/heartbeat') {
            const auth = verifyAuth(req, urlObj, { isLoopback });
            if (!auth.ok) {
                sendJson({ ok: false, error: auth.error }, auth.status || 401);
                return true;
            }
            const body = await readBody();
            const now = Date.now();
            runtimeState.lastHeartbeatAt = now;
            runtimeState.wechatPid = Number(body?.wechat_pid ?? body?.wechatPid) || 0;
            runtimeState.windowMode = heartbeatText(body?.window ?? body?.windowMode, 64);
            runtimeState.account = heartbeatText(body?.account, 80);
            runtimeState.accountOk = body?.account_ok !== undefined ? Boolean(body.account_ok) : true;
            runtimeState.accountWhy = heartbeatText(body?.account_why, 120);
            runtimeState.local = body?.local !== undefined ? Boolean(body.local) : null;
            runtimeState.bridgeKind =
                runtimeState.windowMode.includes('atspi') ||
                    runtimeState.windowMode.includes('x11') ||
                    body?.platform === 'linux'
                    ? 'linux-docker'
                    : 'windows-4x';
            if (wechatHealth) {
                wechatHealth.lastPacketAt = now;
                wechatHealth.accountOnline = runtimeState.accountOk !== false;
                if (!wechatHealth.nickname) {
                    wechatHealth.nickname = String(body?.self_nick || getCfg()?.wechat?.selfName || '微信 4.x').trim();
                }
            }
            const refreshCmd = runtimeState.pendingContactsRefresh;
            runtimeState.pendingContactsRefresh = null;
            sendJson({
                ok: true,
                contactsRefresh: refreshCmd || null,
                serverTime: now,
            }, 200);
            return true;
        }
        return handleWebhookAction(services, processInboundMessage, handleVisionRequest, req, res, urlObj, { readBody, sendJson, isLoopback }, pathname, wCfg);
    }
    return handleHttpRequest;
}
async function handleWebhookAction(services, processInboundMessage, handleVisionRequest, req, res, urlObj, { readBody, sendJson, isLoopback = false }, pathname, wCfg) {
    const { verifyAuth, runtimeState, idStore, noteObservedGroupMember, sanitizeDisplayName, flushPendingContactsSync, log, findOutboxMatchedRecord, getCfg, getSocialV2, readRoleState, getCurrentMode, isOwnerUser, isCandidateAllowedByWhitelist, handleOutboxHttpRoutes, } = services;
    if (req.method === 'POST' && pathname === '/api/wechat/contacts/sync') {
        const auth = verifyAuth(req, urlObj, { isLoopback });
        if (!auth.ok) {
            sendJson({ ok: false, error: auth.error }, auth.status || 401);
            return true;
        }
        const body = await readBody({ maxBytes: 4_000_000 });
        const syncRes = syncWhaleContactsBatch({
            body,
            runtimeState,
            idStore,
            noteObservedGroupMember,
            sanitizeDisplayName: (v, limit) => sanitizeDisplayName(String(v ?? ''), limit),
            flushPendingContactsSync,
            log,
        });
        sendJson(syncRes, 200);
        return true;
    }
    if (req.method === 'POST' && pathname === '/webhook/wechat') {
        if (!whaleEnabled(wCfg.enabled)) {
            sendJson({ ok: true, skipped: 'adapter_disabled' }, 200);
            return true;
        }
        const auth = verifyAuth(req, urlObj, { isLoopback });
        if (!auth.ok) {
            sendJson({ ok: false, error: auth.error }, auth.status || 401);
            return true;
        }
        const body = await readBody({ maxBytes: 18_000_000 });
        const outcome = await processInboundMessage(body, wCfg, { isLoopback });
        sendJson(outcome.payload, outcome.status || 200, { safeError: true });
        return true;
    }
    if (req.method === 'POST' && pathname === '/api/vision') {
        const auth = verifyAuth(req, urlObj, { allowRecentLoopbackSession: true, isLoopback });
        if (!auth.ok) {
            sendJson({ ok: false, error: auth.error }, auth.status || 401);
            return true;
        }
        const body = await readBody({ maxBytes: 18_000_000 });
        const outcome = await handleVisionRequest(body, { isLoopback });
        sendJson(outcome.payload, outcome.status || 200, { safeError: true });
        return true;
    }
    if ((req.method === 'POST' || req.method === 'GET') && pathname === '/api/wechat/send-permission') {
        return handleWhaleSendPermissionHttp({
            req,
            urlObj,
            wCfg,
            isLoopback,
            verifyAuth,
            readBody,
            sendJson,
            idStore,
            findOutboxMatchedRecord,
            getCfg,
            getSocialV2,
            readRoleState,
            getCurrentMode,
            isOwnerUser,
            isCandidateAllowedByWhitelist,
        });
    }
    return handleOutboxHttpRoutes(req, urlObj, pathname, wCfg, { res, readBody, sendJson, isLoopback });
}
function createDedicatedServer(services, handleHttpRequest) {
    const { runtimeState, flushPendingContactsSync, closeOutboxWaiters, launcher, readWhaleConfig, log } = services;
    let dedicatedServer = null;
    async function stopDedicatedServer() {
        const srv = dedicatedServer;
        dedicatedServer = null;
        runtimeState.dedicatedServerListening = false;
        runtimeState.dedicatedServerPort = 0;
        runtimeState.dedicatedServerHost = '';
        if (!srv)
            return;
        await new Promise((resolve) => {
            let done = false;
            const finish = () => {
                if (done)
                    return;
                done = true;
                clearTimeout(forceTimer);
                resolve();
            };
            const forceTimer = setTimeout(() => {
                try {
                    srv.closeAllConnections?.();
                }
                catch (error) {
                    recordOperationFailure('whale', 'closeConnections', error);
                }
                finish();
            }, 2000);
            forceTimer.unref?.();
            try {
                srv.closeIdleConnections?.();
                srv.close(() => finish());
            }
            catch {
                finish();
            }
        });
    }
    async function stopAll() {
        try {
            flushPendingContactsSync();
        }
        catch (error) {
            recordOperationFailure('whale', 'flushContacts', error);
        }
        try {
            closeOutboxWaiters();
        }
        catch (error) {
            recordOperationFailure('whale', 'closeOutbox', error);
        }
        await Promise.allSettled([launcher.stop(), stopDedicatedServer()]);
    }
    const { handleDedicatedHttpRequest } = createDedicatedWebhook({ handleHttpRequest });
    async function syncDedicatedServer() {
        const wCfg = readWhaleConfig();
        const targetPort = whaleEnabled(wCfg.enabled) ? wCfg.dedicatedPort : 0;
        const targetHost = wCfg.dockerBindAll ? ['0', '0', '0', '0'].join('.') : ['127', '0', '0', '1'].join('.');
        if (!targetPort) {
            runtimeState.dedicatedServerError = '';
            await stopDedicatedServer();
            return { listening: false, port: 0 };
        }
        if (dedicatedServer &&
            runtimeState.dedicatedServerListening &&
            runtimeState.dedicatedServerPort === targetPort &&
            runtimeState.dedicatedServerHost === targetHost) {
            return { listening: true, port: targetPort, host: targetHost };
        }
        await stopDedicatedServer();
        runtimeState.dedicatedServerError = '';
        const srv = http.createServer((req, res) => {
            void handleDedicatedHttpRequest(req, res, targetPort);
        });
        return new Promise((resolve) => {
            srv.once('error', (err) => {
                runtimeState.dedicatedServerError = err?.message ?? String(err);
                runtimeState.dedicatedServerListening = false;
                log(`[whale-wechat] 专属监听端口 ${targetHost}:${targetPort} 启动失败: ${runtimeState.dedicatedServerError}`);
                resolve({ listening: false, port: targetPort, error: runtimeState.dedicatedServerError });
            });
            srv.listen(targetPort, targetHost, () => {
                dedicatedServer = srv;
                const address = srv.address();
                const actualPort = address && typeof address === 'object' ? address.port : targetPort;
                runtimeState.dedicatedServerListening = true;
                runtimeState.dedicatedServerPort = actualPort;
                runtimeState.dedicatedServerHost = targetHost;
                runtimeState.dedicatedServerError = '';
                log(`[whale-wechat] 已启动微信 4.x / Docker 专属隔离监听端口 ${formatEndpointUrl(targetHost, actualPort, '/webhook/wechat')}`);
                resolve({ listening: true, port: actualPort, host: targetHost });
            });
        });
    }
    return { stopAll, stopDedicatedServer, syncDedicatedServer, handleDedicatedHttpRequest };
}
export function createWhaleServer(services, processInboundMessage) {
    const handleHttpRequest = createHttpHandler(services, processInboundMessage);
    const { stopAll, stopDedicatedServer, syncDedicatedServer, handleDedicatedHttpRequest } = createDedicatedServer(services, handleHttpRequest);
    const { readWhaleConfig, idStore, resolveActivePort, isOnline, runtimeState, textOutboxQueue, stickerJobs, careOutboxQueue, bridgeActionQueue, launcher, virtualOneBotTransport, enqueueStickerOrImageBuffer, enqueueAsyncTextMessage, enqueueProactiveCare, enqueuePatAction, enqueueFileSend, requestContactsRefresh, } = services;
    function getStatus({ consolePort = 3120, probeInstalls = false } = {}) {
        return buildWhaleAdapterStatus({
            consolePort,
            probeInstalls,
            wCfg: readWhaleConfig(),
            idStore,
            resolveActivePort,
            formatEndpointUrl,
            maskWhaleWebhookConfig,
            isOnline,
            runtimeState,
            textOutboxQueue,
            stickerJobs,
            careOutboxQueue,
            bridgeActionQueue,
            launcher,
        });
    }
    return {
        idStore,
        launcher,
        isWhaleProtocolPath,
        readConfig: readWhaleConfig,
        isOnline,
        isTransportReady: () => Boolean(readWhaleConfig().enabled && (isOnline() || idStore.counts().total > 0)),
        asOneBotTransport: () => virtualOneBotTransport,
        hasMappedContacts: () => idStore.counts().total > 0,
        listGroups: () => idStore.listGroups(),
        listFriends: () => idStore.listFriends(),
        enqueueStickerOrImageBuffer,
        enqueueAsyncTextMessage,
        enqueueProactiveCare,
        enqueuePatAction,
        enqueueFileSend,
        getStatus,
        requestContactsRefresh,
        handleHttpRequest,
        handleDedicatedHttpRequest,
        syncDedicatedServer,
        stopDedicatedServer,
        stopAll,
    };
}
function createDedicatedWebhook({ handleHttpRequest, }) {
    async function handleDedicatedHttpRequest(req, res, targetPort = 3121) {
        const secHeaders = {
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
        };
        const sendJson = (obj, status = 200) => {
            if (res.headersSent || res.writableEnded || res.destroyed)
                return;
            res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...secHeaders });
            res.end(JSON.stringify(obj));
        };
        let urlObj;
        try {
            urlObj = new URL(req.url ?? '/', formatEndpointUrl('localhost', targetPort, '/'));
        }
        catch {
            sendJson({ ok: false, error: '无效请求地址' }, 400);
            return;
        }
        if (!isWhaleProtocolPath(urlObj.pathname)) {
            sendJson({ ok: false, error: '该专属端口仅开放微信桥接 Webhook 协议端点' }, 404);
            return;
        }
        if (req.headers?.origin) {
            sendJson({ ok: false, error: '拒绝浏览器跨域请求访问桥接网关' }, 403);
            return;
        }
        const remoteAddr = String(req.socket?.remoteAddress || '')
            .trim()
            .toLowerCase();
        const loopbackIp = ['127', '0', '0', '1'].join('.');
        const isLoopback = remoteAddr === loopbackIp || remoteAddr === '::1' || remoteAddr === `::ffff:${loopbackIp}`;
        const readBody = (opts) => new Promise((resolve, reject) => {
            const maxBytes = Number(opts?.maxBytes) > 0 ? Number(opts?.maxBytes) : 1_500_000;
            const chunks = [];
            let total = 0;
            let done = false;
            const fail = (code, msg) => {
                if (done)
                    return;
                done = true;
                const e = new Error(msg);
                e.statusCode = code;
                reject(e);
            };
            req.on('data', (c) => {
                if (done)
                    return;
                const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
                total += b.length;
                if (total > maxBytes) {
                    try {
                        req.destroy?.();
                    }
                    catch (cause) {
                        fallbackChannel.publish('whale-wechat-adapter:cleanup:readBody.destroy', cause);
                    }
                    fail(413, '请求体过大');
                    return;
                }
                chunks.push(b);
            });
            req.on('end', () => {
                if (done)
                    return;
                done = true;
                const raw = Buffer.concat(chunks).toString('utf8').trim();
                if (!raw) {
                    resolve({});
                    return;
                }
                try {
                    const parsed = JSON.parse(raw);
                    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                        const e = new Error('请求体必须是 JSON 对象');
                        e.statusCode = 400;
                        reject(e);
                        return;
                    }
                    resolve(parsed);
                }
                catch {
                    const e = new Error('非法 JSON');
                    e.statusCode = 400;
                    reject(e);
                }
            });
            req.on('error', () => fail(400, '读取请求体失败'));
        });
        try {
            const handled = await handleHttpRequest(req, res, urlObj, { readBody, sendJson, isLoopback });
            if (!handled)
                sendJson({ ok: false, error: 'not found' }, 404);
        }
        catch (caught) {
            const err = caught instanceof Error ? caught : new Error(String(caught));
            sendJson({ ok: false, error: err?.message ?? '内部处理异常' }, Number('statusCode' in err ? err.statusCode : 0) || 500);
        }
    }
    return { handleDedicatedHttpRequest };
}
