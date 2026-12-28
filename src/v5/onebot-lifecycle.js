import { fallbackChannel } from '../runtime-error-telemetry.js';
import { normalizeOneBotConfig } from './onebot-presets.js';
import { isMap } from './onebot-requests.js';
import { normalizeIncomingOneBotPayload } from './onebot-messages.js';
/**
 * 运行时热更新配置（控制台点保存后立即切换连接，无需重启进程）
 */
export async function reconfigure(nextOptions = {}) {
    const { preset, mode, url: wsUrl, httpUrl, reversePath, accessToken, httpAccessToken, tokenInQuery } = this;
    const norm = normalizeOneBotConfig(nextOptions, {
        preset,
        mode,
        wsUrl,
        httpUrl,
        reversePath,
        accessToken,
        httpAccessToken,
        tokenInQuery,
    });
    const { accessToken: priorWs, reversePath: prevReversePath, httpUrl: prevHttpUrl, httpAccessToken: priorHttp, } = this;
    const wasConnected = this.isConnected;
    this.preset = norm.preset;
    this.mode = norm.mode;
    this.url = norm.wsUrl;
    this.httpUrl = norm.httpUrl;
    this.reversePath = norm.reversePath;
    const { accessToken: nextWs, httpAccessToken: nextHttp } = norm;
    this.accessToken = nextWs;
    this.httpAccessToken = nextHttp;
    this.tokenInQuery = norm.tokenInQuery;
    if (nextOptions.strictReversePath !== undefined) {
        this.strictReversePath = Boolean(nextOptions.strictReversePath);
    }
    this.lastError = null;
    // 清理旧的正向连接与反向连接，立即释放挂起请求，使新配置和鉴权即时生效
    if (this._reconnectTimer) {
        clearTimeout(this._reconnectTimer);
        this._reconnectTimer = null;
    }
    this._reconnectAttempts = 0;
    const reverseAuthChanged = priorWs !== this.accessToken || prevReversePath !== this.reversePath;
    const httpChanged = prevHttpUrl !== this.httpUrl || priorHttp !== this.httpAccessToken;
    const keepReverseClients = this.mode === 'ws-reverse' && !reverseAuthChanged && this._reverseClients.size > 0;
    if (httpChanged) {
        this._httpEpoch += 1;
        this._rejectAllPending(new Error('OneBot HTTP 兜底配置已切换，已中止旧请求'), 'ONEBOT_RECONFIGURED');
    }
    if (!keepReverseClients) {
        this.peerImplementation = null;
        this.selfInfo = null;
        this._connectionEpoch += 1;
        this._rejectAllPending(new Error('OneBot 配置已切换，已中止旧请求'), 'ONEBOT_RECONFIGURED');
    }
    this._connectPromise = null;
    let disconnectReason = 'reconfigure';
    if (this._forwardConn) {
        const old = this._forwardConn;
        this._forwardConn = null;
        this._forwardPeer = null;
        if (keepReverseClients) {
            this._connectionEpoch += 1;
        }
        try {
            old.removeAllListeners?.('message');
        }
        catch (cause) {
            fallbackChannel.publish('onebot-client:cleanup:reconfigure.removeAllListeners', cause);
        }
        try {
            old.close(1000, 'reconfigure');
        }
        catch (cause) {
            fallbackChannel.publish('onebot-client:cleanup:reconfigure.close', cause);
        }
    }
    if ((this.mode !== 'ws-reverse' || reverseAuthChanged) && this._reverseClients.size > 0) {
        const closeReason = this.mode !== 'ws-reverse' ? 'mode-switched' : 'auth-rotated';
        disconnectReason = closeReason;
        for (const c of [...this._reverseClients]) {
            this._reverseClients.delete(c);
            try {
                c.conn.removeAllListeners?.('message');
            }
            catch (cause) {
                fallbackChannel.publish('onebot-client:cleanup:reconfigure.removeAllListeners', cause);
            }
            try {
                c.conn.close(1000, closeReason);
            }
            catch (cause) {
                fallbackChannel.publish('onebot-client:cleanup:reconfigure.close', cause);
            }
        }
    }
    if (wasConnected && !this.isConnected) {
        this.emit('close', { code: 1000, reason: disconnectReason });
    }
    this._closedByUser = false;
    if (this.mode !== 'ws-reverse') {
        let timer = null;
        try {
            await Promise.race([
                this.connect(),
                new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error('OneBot 连接建连超时（25s）')), 25_000);
                }),
            ]);
        }
        catch (err) {
            this.lastError = err?.message ?? String(err);
        }
        finally {
            if (timer)
                clearTimeout(timer);
        }
    }
    return {
        ...this.activeTransportSummary,
        lastError: this.lastError,
        self: this.selfInfo,
        implementation: this.peerImplementation,
    };
}
/**
 * 清理旧连接方式：断开现有正/反向连接，中止自动重连并清空地址、令牌与身份缓存
 */
export function resetConnection(options = {}) {
    const norm = normalizeOneBotConfig({
        preset: options.preset || 'napcat-reverse',
        mode: 'ws-reverse',
        wsUrl: '',
        httpUrl: '',
        reversePath: '/onebot/v11/ws',
        accessToken: '',
        httpAccessToken: '',
        tokenInQuery: false,
        silenceWarnMs: options.silenceWarnMs,
    });
    const wasConnected = this.isConnected;
    this._closedByUser = true;
    if (this._reconnectTimer) {
        clearTimeout(this._reconnectTimer);
        this._reconnectTimer = null;
    }
    this._reconnectAttempts = 0;
    this._connectionEpoch += 1;
    this._httpEpoch += 1;
    this._rejectAllPending(new Error('OneBot 连接配置已清理重置'), 'ONEBOT_RESET');
    this._connectPromise = null;
    if (this._forwardConn) {
        const old = this._forwardConn;
        this._forwardConn = null;
        this._forwardPeer = null;
        try {
            old.removeAllListeners?.('message');
        }
        catch (cause) {
            fallbackChannel.publish('onebot-client:cleanup:resetConnection.removeAllListeners', cause);
        }
        try {
            old.close(1000, 'reset');
        }
        catch (cause) {
            fallbackChannel.publish('onebot-client:cleanup:resetConnection.close', cause);
        }
    }
    if (this._reverseClients.size > 0) {
        for (const entry of [...this._reverseClients]) {
            this._reverseClients.delete(entry);
            try {
                entry.conn.removeAllListeners?.('message');
            }
            catch (cause) {
                fallbackChannel.publish('onebot-client:cleanup:resetConnection.removeAllListeners', cause);
            }
            try {
                entry.conn.close(1000, 'reset');
            }
            catch (cause) {
                fallbackChannel.publish('onebot-client:cleanup:resetConnection.close', cause);
            }
        }
    }
    if (wasConnected && !this.isConnected) {
        this.emit('close', { code: 1000, reason: 'reset' });
    }
    this.preset = norm.preset;
    this.mode = norm.mode;
    this.url = norm.wsUrl;
    this.httpUrl = norm.httpUrl;
    this.reversePath = norm.reversePath;
    this.accessToken = '';
    this.httpAccessToken = '';
    this.tokenInQuery = false;
    this.peerImplementation = null;
    this.selfInfo = null;
    this.lastError = null;
    return {
        onebot: norm,
        transport: {
            ...this.activeTransportSummary,
            lastError: null,
            self: null,
            implementation: null,
        },
    };
}
export function close(code = 1000, reason = 'normal') {
    const wasConnected = this.isConnected;
    this._closedByUser = true;
    this._connectionEpoch += 1;
    this._connectPromise = null;
    if (this._pingTimer) {
        clearInterval(this._pingTimer);
        this._pingTimer = null;
    }
    if (this._reconnectTimer) {
        clearTimeout(this._reconnectTimer);
        this._reconnectTimer = null;
    }
    this._rejectAllPending(new Error('OneBot 客户端已关闭'), 'ONEBOT_CLOSED');
    if (this._forwardConn) {
        const c = this._forwardConn;
        this._forwardConn = null;
        this._forwardPeer = null;
        try {
            c.removeAllListeners?.('message');
        }
        catch (cause) {
            fallbackChannel.publish('onebot-client:cleanup:close.removeAllListeners', cause);
        }
        try {
            c.close(code, reason);
        }
        catch (cause) {
            fallbackChannel.publish('onebot-client:cleanup:close', cause);
        }
    }
    for (const entry of [...this._reverseClients]) {
        this._reverseClients.delete(entry);
        try {
            entry.conn.removeAllListeners?.('message');
        }
        catch (cause) {
            fallbackChannel.publish('onebot-client:cleanup:close.removeAllListeners', cause);
        }
        try {
            entry.conn.close(code, reason);
        }
        catch (cause) {
            fallbackChannel.publish('onebot-client:cleanup:close', cause);
        }
    }
    if (wasConnected && !this.isConnected) {
        this.emit('close', { code, reason });
    }
}
export function _emitError(err) {
    if (this._closedByUser &&
        (err?.code === 'ECONNRESET' || err?.code === 'EPIPE'))
        return;
    if (this.listenerCount('error') > 0) {
        this.emit('error', err);
    }
}
export function _bindForwardConn(conn) {
    const connEpoch = this._connectionEpoch;
    const peer = {
        peerId: `fwd-${++this._peerSeq}`,
        conn,
        role: 'universal',
        selfId: '',
        verifiedSelfId: '',
    };
    this._forwardPeer = peer;
    conn.on('message', (data) => this._handleIncomingRaw(data, connEpoch, peer));
    conn.on('error', (err) => this._emitError(err));
    conn.on('close', (info) => {
        if (this._forwardConn !== conn)
            return;
        this._forwardConn = null;
        this._forwardPeer = null;
        this._rejectAllPending(new Error('OneBot WebSocket 已断开'));
        this.emit('close', info);
        if (!this._closedByUser && this.reconnect && this.mode !== 'ws-reverse') {
            this._scheduleReconnect();
        }
    });
}
export function _handleIncomingRaw(raw, connEpoch = this._connectionEpoch, sourcePeer = null) {
    if (this._closedByUser || connEpoch !== this._connectionEpoch)
        return;
    const str = typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8');
    this.emit('raw', str);
    let parsed;
    try {
        parsed = JSON.parse(str);
    }
    catch {
        return;
    }
    if (!parsed || typeof parsed !== 'object')
        return;
    // 1) API 动作回执（含 echo 字段）
    if (parsed.echo !== undefined && parsed.echo !== null && typeof parsed.post_type !== 'string') {
        const key = typeof parsed.echo === 'object' ? JSON.stringify(parsed.echo) : String(parsed.echo);
        const pending = this._pending.get(key);
        if (pending) {
            if (pending.peerId && (!sourcePeer?.peerId || pending.peerId !== sourcePeer.peerId)) {
                return;
            }
            this._pending.delete(key);
            clearTimeout(pending.timer);
            pending.resolve(parsed);
        }
        return;
    }
    // 2) OneBot 事件包（message / notice / request / meta_event）
    if (typeof parsed.post_type === 'string') {
        if (sourcePeer && !this.isEventPeerMatched(sourcePeer, parsed))
            return;
        void this._dispatchEvent(parsed, connEpoch, sourcePeer).catch((err) => this._emitError(err));
    }
}
export async function _dispatchEvent(event, connEpoch = this._connectionEpoch, sourcePeer = null) {
    if (this._closedByUser || connEpoch !== this._connectionEpoch)
        return;
    if (sourcePeer) {
        if (!this.isEventPeerMatched(sourcePeer, event))
            return;
        Object.defineProperty(event, '_peer', {
            value: {
                peerId: sourcePeer.peerId || '',
                role: sourcePeer.role || 'universal',
                selfId: String(sourcePeer.verifiedSelfId || sourcePeer.selfId || '').trim(),
            },
            enumerable: false,
            configurable: true,
            writable: true,
        });
    }
    normalizeIncomingOneBotPayload(event);
    let idx = -1;
    const next = async () => {
        if (this._closedByUser || connEpoch !== this._connectionEpoch)
            return;
        if (sourcePeer && !this.isEventPeerMatched(sourcePeer, event))
            return;
        idx += 1;
        const mw = this._middlewares[idx];
        if (!mw)
            return;
        await mw(event, next);
    };
    await next();
    if (this._closedByUser || connEpoch !== this._connectionEpoch)
        return;
    if (sourcePeer && !this.isEventPeerMatched(sourcePeer, event))
        return;
    this.emit('event', event);
}
export async function _refreshPeerMetadata(expectedSock = null) {
    const startEpoch = this._connectionEpoch;
    const pinnedSock = expectedSock || this._pickActionSocket();
    const pinnedPeer = pinnedSock ? this._getPeerByConn(pinnedSock) : this._getActiveActionPeer();
    const [loginRes, verRes] = await Promise.allSettled([
        this.getLoginInfo({ timeoutMs: 3500 }),
        this.getVersionInfo({ timeoutMs: 3500 }),
    ]);
    if (this._closedByUser || this._connectionEpoch !== startEpoch)
        return;
    if (pinnedSock && this._pickActionSocket() !== pinnedSock)
        return;
    if (pinnedPeer && this._getActiveActionPeer()?.peerId !== pinnedPeer.peerId)
        return;
    if (loginRes.status === 'fulfilled' && isMap(loginRes.value)) {
        const loginUid = loginRes.value.user_id != null ? String(loginRes.value.user_id).trim() : '';
        const handSelf = String(pinnedPeer?.selfId || '').trim();
        if (handSelf && loginUid && handSelf !== loginUid) {
            // 握手声称身份与登录回执矛盾，拒绝写入不一致身份
            return;
        }
        if (pinnedPeer && loginUid) {
            pinnedPeer.verifiedSelfId = loginUid;
        }
        this.selfInfo = {
            user_id: loginRes.value.user_id,
            nickname: loginRes.value.nickname || '',
        };
    }
    if (verRes.status === 'fulfilled' && isMap(verRes.value)) {
        this.peerImplementation = {
            app_name: String(verRes.value.app_name || verRes.value.nt_protocol || 'OneBot v11'),
            app_version: String(verRes.value.app_version || verRes.value.version || ''),
            protocol_version: String(verRes.value.protocol_version || 'v11'),
        };
    }
}
export function _sendHeartbeatPing() {
    const now = Date.now();
    const staleMs = 90_000;
    if (this._forwardConn?.readyState === 1) {
        if (this._forwardConn.lastInboundAt && now - this._forwardConn.lastInboundAt > staleMs) {
            try {
                this._forwardConn.socket?.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('onebot-client:cleanup:_sendHeartbeatPing.destroy', cause);
            }
        }
        else {
            this._forwardConn.ping?.();
        }
    }
    for (const c of [...this._reverseClients]) {
        if (c.conn?.readyState === 1) {
            if (c.conn.lastInboundAt && now - c.conn.lastInboundAt > staleMs) {
                try {
                    c.conn.socket?.destroy();
                }
                catch (cause) {
                    fallbackChannel.publish('onebot-client:cleanup:_sendHeartbeatPing.destroy', cause);
                }
            }
            else {
                c.conn.ping?.();
            }
        }
    }
}
