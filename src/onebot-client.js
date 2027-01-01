import { fallbackChannel } from './runtime-error-telemetry.js';
import { ONEBOT_MODES, ONEBOT_PRESETS, createOneBotDiscoveryTools, } from './onebot/presets-and-local-discovery.js';
import { normalizeGroupSendRecoveryConfig } from './onebot/group-send-recovery.js'; /**
 * 通用 OneBot v11 协议适配器（零第三方私有依赖，基于 Node.js 原生模块实现 RFC 6455）
 *
 * 支持主流标准 OneBot v11 机器人框架：
 *   - NapCatQQ
 *   - Lagrange.OneBot
 *   - LLOneBot / LuckyLilliaBot
 *   - OpenShamrock / go-cqhttp / 其他 OneBot v11 实现
 *
 * 支持三种连接模式并可在运行时热切换（无需重启进程）：
 *   1. ws-reverse（反向 WebSocket，推荐）：
 *      桥接在本地 HTTP 服务上挂载 WebSocket 升级端点（默认 /onebot/v11/ws），
 *      机器人框架作为客户端主动连入，免去在机器人侧额外开放端口与跨域配置。
 *   2. ws（正向 WebSocket）：
 *      桥接主动连接机器人框架开放的 WebSocket 服务端（如 ws://127.0.0.1:3001），
 *      事件接收与 API 动作调用复用同一条全双工 WebSocket。
 *   3. hybrid（正向 WebSocket + HTTP API）：
 *      WebSocket 接收实时事件并优先调用动作，失败或未就绪时自动回退至 HTTP POST /<action>。
 */
import http from 'node:http';
// prettier-ignore
const ONEBOT_HTTP_KEEPALIVE_AGENT = new http.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 15_000 });
// prettier-ignore
const ONEBOT_HTTPS_KEEPALIVE_AGENT = new https.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 15_000 });
export function postOneBotJsonKeepAlive(targetUrl, bodyStr, headers, timeoutMs, { requestFn = null } = {}) {
    return new Promise((resolve, reject) => {
        let parsedUrl;
        try {
            parsedUrl = new URL(targetUrl);
        }
        catch (err) {
            reject(err);
            return;
        }
        let settled = false;
        let response = null;
        let timer = null;
        const finish = (err, value) => {
            if (settled)
                return;
            settled = true;
            if (timer)
                clearTimeout(timer);
            if (err)
                reject(err);
            else
                resolve(value);
        };
        const isHttps = parsedUrl.protocol === 'https:';
        const transport = isHttps ? https : http;
        const doRequest = typeof requestFn === 'function' ? requestFn : transport.request.bind(transport);
        const req = doRequest(parsedUrl, {
            method: 'POST',
            agent: requestFn ? false : isHttps ? ONEBOT_HTTPS_KEEPALIVE_AGENT : ONEBOT_HTTP_KEEPALIVE_AGENT,
            headers: {
                ...headers,
                'content-length': Buffer.byteLength(bodyStr),
            },
        }, (res) => {
            response = res;
            const chunks = [];
            res.on('data', (c) => {
                if (!settled)
                    chunks.push(c);
            });
            res.on('error', (err) => finish(err));
            res.on('aborted', () => finish(new Error('OneBot HTTP 响应中途断开 (aborted)')));
            res.on('close', () => {
                if (!res.complete)
                    finish(new Error('OneBot HTTP 响应连接中途断开'));
            });
            res.on('end', () => {
                if (settled)
                    return;
                const rawText = Buffer.concat(chunks).toString('utf8');
                finish(null, {
                    ok: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300,
                    status: res.statusCode || 0,
                    json: async () => JSON.parse(rawText),
                });
            });
        });
        timer = setTimeout(() => {
            const err = new Error(`OneBot HTTP 请求超时 (${timeoutMs}ms)`);
            err.code = 'ONEBOT_TIMEOUT';
            finish(err);
            req.destroy(err);
            response?.destroy();
        }, timeoutMs);
        timer.unref?.();
        req.on('error', (err) => finish(err));
        req.on('close', () => {
            if (!response && !settled)
                finish(new Error('OneBot HTTP 请求连接提前关闭'));
        });
        req.end(bodyStr);
    });
}
import https from 'node:https';
import crypto from 'node:crypto';
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const ONEBOT_SUFFIXES = new Set(['', '/universal', '/api', '/event']);
const LEGACY_ONEBOT_ROOTS = new Set(['/onebot', '/qqbot']);
export { ONEBOT_MODES, ONEBOT_PRESETS };
export { text, image, sticker, record, reply, at, face, executeOneBotPoke, resolveGroupPokeTargetUid, parseCqCodeToSegments, normalizeMessage, } from './v5/onebot-messages.js';
export { OneBotApiError } from './v5/onebot-requests.js';
import { SocketFrames } from './v5/onebot-frames.js';
import { OneBotActions } from './v5/onebot-actions.js';
import { reconfigure, resetConnection, close, _emitError, _bindForwardConn, _handleIncomingRaw, _dispatchEvent, _refreshPeerMetadata, _sendHeartbeatPing, } from './v5/onebot-lifecycle.js';
import { _getActiveActionPeer, _getPeerByConn, getActivePeerIdentity, isEventPeerMatched, _pickActionSocket, requestViaWs, requestViaHttp, request, call, } from './v5/onebot-requests.js';
class Rfc6455Connection extends SocketFrames {
    configureSocket(socket) {
        socket.setNoDelay?.(true);
        socket.setKeepAlive?.(true, 15_000);
    }
}
function dialWebSocketOnce(rawUrl, { accessToken = '', tokenInQuery = false, timeoutMs = 10000 } = {}) {
    return new Promise((resolve, reject) => {
        let parsed;
        try {
            parsed = new URL(String(rawUrl));
        }
        catch {
            reject(new Error(`无效的 WebSocket URL: ${rawUrl}`));
            return;
        }
        const isSecure = parsed.protocol === 'wss:' || parsed.protocol === 'https:';
        const mod = isSecure ? https : http;
        if (tokenInQuery && accessToken && !parsed.searchParams.has('access_token')) {
            parsed.searchParams.set('access_token', accessToken);
        }
        const key = crypto.randomBytes(16).toString('base64');
        const expectedAccept = crypto
            .createHash('sha1')
            .update(key + WS_GUID)
            .digest('base64');
        const headers = {
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            'Sec-WebSocket-Version': '13',
            'Sec-WebSocket-Key': key,
            ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        };
        let settled = false;
        const req = mod.request({
            protocol: isSecure ? 'https:' : 'http:',
            hostname: parsed.hostname,
            port: parsed.port || (isSecure ? 443 : 80),
            path: `${parsed.pathname || '/'}${parsed.search || ''}`,
            method: 'GET',
            headers,
            timeout: timeoutMs,
        });
        const fail = (err) => {
            if (settled)
                return;
            settled = true;
            try {
                req.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('onebot-client:cleanup:fail.destroy', cause);
            }
            reject(err);
        };
        req.on('upgrade', (res, socket, head) => {
            if (settled) {
                try {
                    socket.destroy();
                }
                catch (cause) {
                    fallbackChannel.publish('onebot-client:cleanup:dialWebSocketOnce.destroy', cause);
                }
                return;
            }
            const accept = String(res.headers['sec-websocket-accept'] || '').trim();
            if (accept !== expectedAccept) {
                settled = true;
                try {
                    socket.destroy();
                }
                catch (cause) {
                    fallbackChannel.publish('onebot-client:cleanup:dialWebSocketOnce.destroy', cause);
                }
                reject(new Error('OneBot WebSocket 握手校验失败（Sec-WebSocket-Accept 不匹配）'));
                return;
            }
            settled = true;
            resolve(new Rfc6455Connection(socket, { isServer: false, head }));
        });
        req.on('response', (res) => {
            res.resume();
            const status = res.statusCode || 0;
            const hint = status === 401 || status === 403
                ? '（Access Token 鉴权被拒绝，请检查机器人端与桥接的 Token 是否一致）'
                : status === 200 || status === 404
                    ? '（目标端口返回普通 HTTP 响应而非 WebSocket，请确认填的是 WS 端口而非 HTTP 端口）'
                    : '';
            fail(Object.assign(new Error(`WebSocket 升级失败 HTTP ${status}${hint}`), { status }));
        });
        req.on('timeout', () => fail(new Error(`连接 OneBot WebSocket 超时 (${timeoutMs}ms)`)));
        req.on('error', (err) => fail(err));
        req.end();
    });
}
async function dialWebSocket(rawUrl, { accessToken = '', tokenInQuery = false, timeoutMs = 10000 } = {}) {
    try {
        return await dialWebSocketOnce(rawUrl, { accessToken, tokenInQuery, timeoutMs });
    }
    catch (err) {
        // 兼容仅识别 URL Query `?access_token=` 而不识别 Authorization Bearer 头的部分 OneBot 实现（如旧版 go-cqhttp / Shamrock）
        if (!tokenInQuery &&
            accessToken &&
            (err?.status === 401 || err?.status === 403)) {
            return await dialWebSocketOnce(rawUrl, { accessToken, tokenInQuery: true, timeoutMs });
        }
        throw err;
    }
}
function safeTokenEquals(expected, provided) {
    const exp = Buffer.from(String(expected ?? ''), 'utf8');
    const got = Buffer.from(String(provided ?? ''), 'utf8');
    if (exp.length !== got.length)
        return false;
    return crypto.timingSafeEqual(exp, got);
}
function extractRequestToken(req, parsedUrl) {
    const auth = String(req.headers?.authorization || '').trim();
    if (auth) {
        const m = /^(?:Bearer|Token)\s+(.+)$/i.exec(auth);
        return (m ? m[1] : auth).trim();
    }
    const fromQuery = parsedUrl?.searchParams?.get('access_token') || parsedUrl?.searchParams?.get('token') || '';
    return String(fromQuery).trim();
}
import { normalizeOneBotConfig } from './v5/onebot-presets.js';
export { normalizeOneBotConfig };
/**
 * 通用 OneBot v11 客户端与反向网关适配器
 */
export class OneBotClient extends OneBotActions {
    static WS_CONGESTION_BYPASS_BYTES;
    static HYBRID_FAST_HTTP_ACTIONS;
    static SAFE_HTTP_FALLBACK_READ_ACTIONS;
    preset;
    mode;
    url;
    httpUrl;
    reversePath;
    accessToken;
    httpAccessToken;
    tokenInQuery;
    requestTimeoutMs;
    reconnect;
    strictReversePath;
    allowReverseFallback;
    lastError;
    _echoSeq;
    _peerSeq;
    _connectionEpoch;
    _httpEpoch;
    _pending;
    _middlewares;
    _forwardConn;
    _forwardPeer;
    _connectPromise;
    _reconnectTimer;
    _reconnectAttempts;
    _lastNudgeAt;
    _closedByUser;
    _reverseClients;
    _pingTimer;
    peerImplementation;
    selfInfo;
    constructor(options = {}) {
        super();
        const norm = normalizeOneBotConfig(options);
        this.preset = norm.preset;
        this.mode = norm.mode;
        this.url = norm.wsUrl;
        this.httpUrl = norm.httpUrl;
        this.reversePath = norm.reversePath;
        this.accessToken = norm.accessToken;
        this.httpAccessToken = norm.httpAccessToken;
        this.tokenInQuery = norm.tokenInQuery;
        this.groupSendRecovery = normalizeGroupSendRecoveryConfig(options.groupSendRecovery);
        this.requestTimeoutMs = Number(options.requestTimeoutMs) > 0 ? Number(options.requestTimeoutMs) : 30_000;
        this.reconnect = options.reconnect !== false;
        this.strictReversePath = Boolean(options.strictReversePath);
        this.allowReverseFallback = options.allowReverseFallback !== false;
        this.lastError = null;
        this._echoSeq = 0;
        this._peerSeq = 0;
        this._connectionEpoch = 0;
        this._httpEpoch = 0;
        this._pending = new Map();
        this._middlewares = [];
        this._forwardConn = null;
        this._forwardPeer = null;
        this._connectPromise = null;
        this._reconnectTimer = null;
        this._reconnectAttempts = 0;
        this._lastNudgeAt = 0;
        this._closedByUser = false;
        // 反向 WebSocket 客户端集合：每个元素 { conn, role: 'universal'|'api'|'event', selfId, remoteAddress, connectedAt }
        this._reverseClients = new Set();
        this._pingTimer = setInterval(() => this._sendHeartbeatPing(), 25_000);
        this._pingTimer.unref?.();
        // 最近探测到的协议实现信息（如 NapCat.Onebot / Lagrange.OneBot / LLOneBot）
        this.peerImplementation = null;
        this.selfInfo = null;
    }
    get transportPolicy() {
        return OneBotClient;
    }
    get postOneBotJson() {
        return postOneBotJsonKeepAlive;
    }
    _hasOpenReverseClient() {
        for (const c of this._reverseClients) {
            if (c.conn.readyState === 1)
                return true;
        }
        return false;
    }
    get isConnected() {
        if (this.mode === 'ws-reverse')
            return this._hasOpenReverseClient();
        return this._forwardConn?.readyState === 1 || this._hasOpenReverseClient();
    }
    get activeTransportSummary() {
        if (this.mode === 'ws-reverse' || (this._forwardConn?.readyState !== 1 && this._hasOpenReverseClient())) {
            const openList = [...this._reverseClients].filter((c) => c.conn.readyState === 1);
            return {
                mode: 'ws-reverse',
                connected: openList.length > 0,
                endpoint: this.reversePath,
                clients: openList.length,
                roles: [...new Set(openList.map((c) => c.role))],
                ...(this.mode !== 'ws-reverse' ? { fallback: true } : {}),
            };
        }
        return {
            mode: this.mode,
            connected: this._forwardConn?.readyState === 1,
            endpoint: this.url,
            httpUrl: this.httpUrl || null,
        };
    }
    // ── 事件订阅（100% 兼容桥接原有订阅接口） ───────────────────────────────────
    onEvent(listener) {
        this.on('event', listener);
        return () => this.off('event', listener);
    }
    use(middleware) {
        this._middlewares.push(middleware);
        return () => {
            const idx = this._middlewares.indexOf(middleware);
            if (idx >= 0)
                this._middlewares.splice(idx, 1);
        };
    }
    when(predicate, handler) {
        return this.use(async (event, next) => {
            if (predicate(event)) {
                await handler(event);
            }
            await next();
        });
    }
    onPrivateMessage(handler) {
        return this.when((ev) => (ev?.post_type === 'message' || ev?.post_type === 'message_sent') && ev?.message_type === 'private', handler);
    }
    onGroupMessage(handler) {
        return this.when((ev) => (ev?.post_type === 'message' || ev?.post_type === 'message_sent') && ev?.message_type === 'group', handler);
    }
    onNotice(typeOrHandler, handler) {
        if (typeof typeOrHandler === 'string') {
            return this.when((ev) => ev?.post_type === 'notice' && ev?.notice_type === typeOrHandler, handler);
        }
        return this.when((ev) => ev?.post_type === 'notice', typeOrHandler);
    }
    onBotStatus(handler) {
        return this.when((ev) => ev?.post_type === 'notice' &&
            ev?.notice_type === 'bot_status' &&
            (ev?.sub_type === 'online' || ev?.sub_type === 'offline'), handler);
    }
    // ── 连接管理与热切换 ───────────────────────────────────────────────────────
    async connect() {
        this._closedByUser = false;
        if (this.mode === 'ws-reverse') {
            // 反向模式下由 HTTP server upgrade 被动接收机器人连接，不主动外连
            return;
        }
        if (!this.url) {
            throw new Error('未配置正向 WebSocket 地址 (onebot.wsUrl)');
        }
        if (this._forwardConn?.readyState === 1)
            return;
        if (this._connectPromise)
            return this._connectPromise;
        let connPromise;
        connPromise = (async () => {
            try {
                const conn = await dialWebSocket(this.url, {
                    accessToken: this.accessToken,
                    tokenInQuery: this.tokenInQuery,
                    timeoutMs: 10_000,
                });
                // 若连接握手期间用户又切了配置或关闭了客户端，立即丢弃并销毁过期连接，避免半开 socket 残留或触发旧重连。
                if (this._closedByUser || this._connectPromise !== connPromise) {
                    try {
                        conn.close(1000, this._closedByUser ? 'closed' : 'superseded');
                    }
                    catch (cause) {
                        fallbackChannel.publish('onebot-client:cleanup:connect.close', cause);
                    }
                    try {
                        conn.socket.destroy();
                    }
                    catch (cause) {
                        fallbackChannel.publish('onebot-client:cleanup:connect.destroy', cause);
                    }
                    return;
                }
                this._forwardConn = conn;
                this._reconnectAttempts = 0;
                this.lastError = null;
                this._bindForwardConn(conn);
                this.emit('open', { mode: this.mode, url: this.url, peerId: this._forwardPeer?.peerId || '' });
                await this._refreshPeerMetadata(conn);
            }
            catch (err) {
                if (this._closedByUser || this._connectPromise !== connPromise)
                    return;
                this._forwardConn = null;
                this.lastError = err?.message ?? String(err);
                this._emitError(err);
                if (!this._closedByUser && this.reconnect && this.mode !== 'ws-reverse') {
                    this._scheduleReconnect();
                }
                throw err;
            }
            finally {
                if (this._connectPromise === connPromise) {
                    this._connectPromise = null;
                }
            }
        })();
        this._connectPromise = connPromise;
        return connPromise;
    }
    /**
     * 挂载到 HTTP Server 的 `upgrade` 事件，处理反向 WebSocket 连入。
     * @returns {boolean} 若路径匹配并已接管该 socket 则返回 true
     */
    handleUpgrade(req, socket, head) {
        const isReverseMode = this.mode === 'ws-reverse';
        if (this._closedByUser)
            return false;
        if (!isReverseMode && (this._forwardConn?.readyState === 1 || this.allowReverseFallback === false))
            return false;
        let parsedUrl;
        try {
            parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
        }
        catch {
            return false;
        }
        const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';
        const base = this.reversePath.replace(/\/+$/, '') || '/onebot/v11/ws';
        const configuredPath = pathname.startsWith(base) && ONEBOT_SUFFIXES.has(pathname.slice(base.length));
        if (!configuredPath) {
            if (this.strictReversePath)
                return false;
            const hasOneBotHeaders = isReverseMode && Boolean(req.headers['x-self-id'] || req.headers['x-client-role']);
            const isOneBotPath = LEGACY_ONEBOT_ROOTS.has(pathname) || pathname.startsWith('/onebot/');
            if (!isOneBotPath && !hasOneBotHeaders)
                return false;
        }
        // 校验是否为本机或允许的来源（OneBot 反向连接默认校验 Token）
        if (this.accessToken) {
            const provided = extractRequestToken(req, parsedUrl);
            if (!provided || !safeTokenEquals(this.accessToken, provided)) {
                socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\nUnauthorized OneBot Token\r\n');
                socket.destroy();
                this._emitError(new Error('反向 WebSocket 连入被拒绝：Access Token 不匹配 (401)'));
                return true;
            }
        }
        else {
            const peerAddr = String(req?.socket?.remoteAddress || '')
                .trim()
                .toLowerCase();
            const isLoopbackPeer = !peerAddr || peerAddr === '127.0.0.1' || peerAddr === '::1' || peerAddr === '::ffff:127.0.0.1';
            if (!isLoopbackPeer && this.allowUnauthenticatedRemoteReverseWs !== true) {
                socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\nReverse OneBot WS requires accessToken for non-loopback peers\r\n');
                socket.destroy();
                this._emitError(new Error(`反向 WebSocket 安全拦截：未配置 Access Token 时拒绝非本机回环连入 (${peerAddr})`));
                return true;
            }
        }
        const wsKey = String(req.headers['sec-websocket-key'] || '').trim();
        if (!wsKey) {
            socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\nMissing Sec-WebSocket-Key\r\n');
            socket.destroy();
            return true;
        }
        const accept = crypto
            .createHash('sha1')
            .update(wsKey + WS_GUID)
            .digest('base64');
        socket.write('HTTP/1.1 101 Switching Protocols\r\n' +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            `Sec-WebSocket-Accept: ${accept}\r\n` +
            '\r\n');
        const rawRole = String(req.headers['x-client-role'] || '')
            .trim()
            .toLowerCase();
        let role = 'universal';
        if (rawRole === 'api' || pathname.endsWith('/api'))
            role = 'api';
        else if (rawRole === 'event' || pathname.endsWith('/event'))
            role = 'event';
        const selfId = String(req.headers['x-self-id'] || '').trim();
        const wasConnected = this.isConnected;
        const conn = new Rfc6455Connection(socket, { isServer: true, head });
        const entry = {
            peerId: `rev-${++this._peerSeq}`,
            conn,
            role,
            selfId,
            verifiedSelfId: '',
            pathname,
            remoteAddress: socket.remoteAddress || '127.0.0.1',
            connectedAt: Date.now(),
        };
        const connEpoch = this._connectionEpoch;
        this._reverseClients.add(entry);
        // 反向容错连入后暂停正向重试定时器，避免后台继续空撞端口
        if (this._reconnectTimer) {
            clearTimeout(this._reconnectTimer);
            this._reconnectTimer = null;
        }
        this._reconnectAttempts = 0;
        conn.on('message', (data) => this._handleIncomingRaw(data, connEpoch, entry));
        conn.on('error', (err) => this._emitError(err));
        conn.on('close', (info) => {
            if (!this._reverseClients.delete(entry))
                return;
            this._rejectPendingForPeer(entry.peerId, new Error('OneBot 反向 WebSocket 连接已断开'));
            if (!this.isConnected) {
                this._rejectAllPending(new Error('OneBot 反向 WebSocket 连接已断开'));
                this.emit('close', info);
                if (!this._closedByUser && this.reconnect && this.mode !== 'ws-reverse') {
                    this._scheduleReconnect();
                }
            }
        });
        if (!wasConnected || role === 'universal' || role === 'api') {
            this.emit('open', { mode: 'ws-reverse', path: pathname, role, selfId, peerId: entry.peerId });
            if (role === 'universal' || role === 'api') {
                void this._refreshPeerMetadata(conn);
            }
        }
        return true;
    }
    reconfigure(nextOptions = {}) {
        return reconfigure.call(this, nextOptions);
    }
    resetConnection(options = {}) {
        return resetConnection.call(this, options);
    }
    close(code = 1000, reason = 'normal') {
        return close.call(this, code, reason);
    }
    _getActiveActionPeer() {
        return _getActiveActionPeer.call(this);
    }
    _getPeerByConn(conn) {
        return _getPeerByConn.call(this, conn);
    }
    getActivePeerIdentity() {
        return getActivePeerIdentity.call(this);
    }
    isEventPeerMatched(sourcePeer, event = null) {
        return isEventPeerMatched.call(this, sourcePeer, event);
    }
    _pickActionSocket() {
        return _pickActionSocket.call(this);
    }
    requestViaWs(conn, action, params = {}, options = {}) {
        return requestViaWs.call(this, conn, action, params, options);
    }
    requestViaHttp(action, params = {}, options = {}) {
        return requestViaHttp.call(this, action, params, options);
    }
    request(action, params = {}, options = {}) {
        return request.call(this, action, params, options);
    }
    call(action, params = {}, options = {}) {
        return call.call(this, action, params, options);
    }
    _emitError(err) {
        return _emitError.call(this, err);
    }
    _bindForwardConn(conn) {
        return _bindForwardConn.call(this, conn);
    }
    _handleIncomingRaw(raw, connEpoch = this._connectionEpoch, sourcePeer = null) {
        return _handleIncomingRaw.call(this, raw, connEpoch, sourcePeer);
    }
    _dispatchEvent(event, connEpoch = this._connectionEpoch, sourcePeer = null) {
        return _dispatchEvent.call(this, event, connEpoch, sourcePeer);
    }
    _refreshPeerMetadata(expectedSock = null) {
        return _refreshPeerMetadata.call(this, expectedSock);
    }
    _sendHeartbeatPing() {
        return _sendHeartbeatPing.call(this);
    }
    _rejectPendingForPeer(peerId, err, reasonCode = 'ONEBOT_PEER_DISCONNECTED') {
        if (!peerId)
            return;
        if (err && typeof err === 'object' && !err.code) {
            err.code = reasonCode;
        }
        for (const [key, p] of [...this._pending.entries()]) {
            if (p.peerId === peerId) {
                clearTimeout(p.timer);
                this._pending.delete(key);
                p.reject(err);
            }
        }
    }
    _isLoopbackForwardUrl() {
        try {
            const host = new URL(String(this.url || '')).hostname.toLowerCase();
            return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
        }
        catch {
            return false;
        }
    }
    /**
     * 外部状态探活或控制台打开时触发一次带节流的即时重连，
     * 避免手动启动 NapCat 后继续等待退避定时器。
     */
    nudgeReconnect(minIntervalMs = 800) {
        if (this._closedByUser ||
            !this.reconnect ||
            this.mode === 'ws-reverse' ||
            this.isConnected ||
            this._connectPromise ||
            !this.url) {
            return false;
        }
        const now = Date.now();
        if (now - this._lastNudgeAt < Math.max(200, Number(minIntervalMs) || 800))
            return false;
        this._lastNudgeAt = now;
        if (this._reconnectTimer) {
            clearTimeout(this._reconnectTimer);
            this._reconnectTimer = null;
        }
        this._reconnectAttempts = 0;
        void this.connect().catch((cause) => fallbackChannel.publish('onebot-client:fallback:nudgeReconnect.connect', cause));
        return true;
    }
    _scheduleReconnect() {
        if (this._reconnectTimer || this._closedByUser || this.mode === 'ws-reverse' || this.isConnected)
            return;
        // 本机回环连接上限缩短为 3 秒，确保手动启动 NapCat 后可快速自动连上
        const maxDelay = this._isLoopbackForwardUrl() ? 3_000 : 30_000;
        const delay = Math.min(maxDelay, 1000 * 2 ** Math.min(this._reconnectAttempts, 5));
        this._reconnectAttempts += 1;
        this._reconnectTimer = setTimeout(() => {
            this._reconnectTimer = null;
            if (this._closedByUser || this.mode === 'ws-reverse' || this.isConnected)
                return;
            void this.connect().catch((cause) => fallbackChannel.publish('onebot-client:fallback:_scheduleReconnect.connect', cause));
        }, delay);
        this._reconnectTimer.unref?.();
    }
    _rejectAllPending(err, reasonCode = 'ONEBOT_DISCONNECTED') {
        if (err && typeof err === 'object' && !err.code) {
            err.code = reasonCode;
        }
        for (const [, p] of this._pending.entries()) {
            clearTimeout(p.timer);
            p.reject(err);
        }
        this._pending.clear();
    }
}
OneBotClient.WS_CONGESTION_BYPASS_BYTES = 64 * 1024;
OneBotClient.HYBRID_FAST_HTTP_ACTIONS = new Set([
    'send_group_msg',
    'send_private_msg',
    'send_msg',
    'send_group_forward_msg',
    'send_private_forward_msg',
    'delete_msg',
    'set_msg_emoji_like',
]);
OneBotClient.SAFE_HTTP_FALLBACK_READ_ACTIONS = new Set([
    'get_login_info',
    'get_status',
    'get_version_info',
    'get_group_list',
    'get_friend_list',
    'get_group_info',
    'get_group_member_list',
    'get_group_member_info',
    'get_stranger_info',
    'get_msg',
    'get_forward_msg',
    'get_image',
    'get_record',
    'fetch_custom_face',
    'fetch_custom_face_detail',
    'fetch_ptt_text',
]);
const _onebotDiscoveryTools = createOneBotDiscoveryTools({ normalizeOneBotConfig, OneBotClient });
export const probeOneBotConnection = _onebotDiscoveryTools.probeOneBotConnection;
export const inspectLocalOneBotConfigFile = _onebotDiscoveryTools.inspectLocalOneBotConfigFile;
export const discoverLocalOneBotConfig = _onebotDiscoveryTools.discoverLocalOneBotConfig;
