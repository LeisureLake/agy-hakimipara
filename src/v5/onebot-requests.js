export const isMap = (val) => val !== null && typeof val === 'object';
const NATIVE_BOOT_FETCH = globalThis.fetch;
import { normalizeIncomingOneBotPayload } from './onebot-messages.js';
import { classifyGroupSendError, createConfirmedGroupMessageRegistry, normalizeGroupSendRecoveryConfig, probeGroupSendRecovery, } from '../onebot/group-send-recovery.js';
export class OneBotApiError extends Error {
    retcode;
    wording;
    response;
    constructor(response, action = '') {
        const code = response?.retcode ?? -1;
        const wording = response?.wording || response?.msg || response?.message || '';
        super(`OneBot ${action || 'API'} 失败 (retcode=${code})${wording ? `: ${wording}` : ''}`);
        this.name = 'OneBotApiError';
        this.retcode = code;
        this.wording = wording;
        this.response = response;
    }
}
// ── OneBot v11 动作调用（WS 优先 + HTTP 自动兜底） ─────────────────────────
export function _getActiveActionPeer() {
    if (this.mode !== 'ws-reverse' && this._forwardConn?.readyState === 1) {
        return (this._forwardPeer || {
            peerId: 'fwd-active',
            conn: this._forwardConn,
            role: 'universal',
            selfId: '',
            verifiedSelfId: '',
        });
    }
    const list = [...this._reverseClients].filter((c) => c.conn.readyState === 1);
    // 优先挑选最新连入的 api 或 universal 通道（含正向未连时的反向容错接管）
    const apiCapable = list.filter((c) => c.role === 'universal' || c.role === 'api');
    if (apiCapable.length > 0)
        return apiCapable[apiCapable.length - 1];
    return null;
}
export function _getPeerByConn(conn) {
    if (!conn)
        return null;
    if (this._forwardConn === conn)
        return this._forwardPeer;
    for (const c of this._reverseClients) {
        if (c.conn === conn)
            return c;
    }
    return null;
}
export function getActivePeerIdentity() {
    const p = this._getActiveActionPeer();
    if (!p)
        return null;
    return {
        peerId: p.peerId || '',
        role: p.role || 'universal',
        selfId: String(p.verifiedSelfId || p.selfId || '').trim(),
    };
}
/**
 * 校验入站事件来源 peer 是否与当前活动账号/API 通道匹配。
 * 规则：
 * - 非活跃的旧 universal/api peer 必须拦截（防止 A 账号推送事件走 B 账号 API 回复）；
 * - 拆分 event peer 必须明确声明且匹配当前活动 API peer 的 selfId；
 * - 同一连接上若握手/登录 selfId 与帧内 self_id 矛盾，一律拦截。
 */
export function isEventPeerMatched(sourcePeer, event = null) {
    if (!this.isConnected || this._closedByUser)
        return false;
    const evSelf = event?.self_id !== undefined && event?.self_id !== null && String(event.self_id).trim() !== ''
        ? String(event.self_id).trim()
        : '';
    if (this.mode !== 'ws-reverse' && this._forwardConn?.readyState === 1) {
        if (sourcePeer?.peerId && this._forwardPeer?.peerId && sourcePeer.peerId !== this._forwardPeer.peerId) {
            return false;
        }
        const fwdSelf = String(this._forwardPeer?.verifiedSelfId || '').trim();
        if (evSelf && fwdSelf && evSelf !== fwdSelf)
            return false;
        return true;
    }
    if (!sourcePeer || !sourcePeer.peerId) {
        // 仅用于测试脚本直接调用 _handleIncomingRaw 而不传 sourcePeer 的向后兼容场景
        return Boolean(this._getActiveActionPeer());
    }
    let entry = null;
    for (const c of this._reverseClients) {
        if (c.peerId === sourcePeer.peerId) {
            entry = c;
            break;
        }
    }
    if (!entry || entry.conn.readyState !== 1)
        return false;
    const handSelf = String(entry.selfId || '').trim();
    const verSelf = String(entry.verifiedSelfId || '').trim();
    // 握手 X-Self-ID 与登录回执 verifiedSelfId 同时存在时必须彼此一致
    if (handSelf && verSelf && handSelf !== verSelf) {
        return false;
    }
    const entrySelf = verSelf || handSelf;
    if (evSelf && entrySelf && evSelf !== entrySelf) {
        return false;
    }
    const activeApi = this._getActiveActionPeer();
    if (!activeApi) {
        // 当前没有 API peer 时（仅存在 event peer），要求至少自身握手/登录身份未矛盾（且存在一定身份信息或单通道正常行为）
        return true;
    }
    if (entry.peerId === activeApi.peerId) {
        return true;
    }
    // 多条反向连接并存时：只有明确标注 role==='event' 且拥有明确连接身份并与活动 API peer 完全一致的拆分通道才允许进入业务处理
    if (entry.role !== 'event') {
        return false;
    }
    const apiHandSelf = String(activeApi.selfId || '').trim();
    const apiVerSelf = String(activeApi.verifiedSelfId || '').trim();
    if (apiHandSelf && apiVerSelf && apiHandSelf !== apiVerSelf) {
        return false;
    }
    const apiSelf = apiVerSelf || apiHandSelf;
    if (!apiSelf || !entrySelf || apiSelf !== entrySelf) {
        return false;
    }
    return true;
}
export function _pickActionSocket() {
    const active = this._getActiveActionPeer();
    return active?.conn || null;
}
export async function requestViaWs(conn, action, params = {}, options = {}) {
    const echo = options.echo ?? `ob-${process.pid}-${++this._echoSeq}-${Date.now().toString(36)}`;
    const key = String(echo);
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : this.requestTimeoutMs;
    const targetPeer = this._getPeerByConn(conn);
    const promise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            this._pending.delete(key);
            reject(new Error(`OneBot WS 请求 ${action} 超时 (${timeoutMs}ms)`));
        }, timeoutMs);
        timer.unref?.();
        this._pending.set(key, { resolve, reject, timer, peerId: targetPeer?.peerId || '' });
    });
    try {
        conn.send(JSON.stringify({
            action,
            params: params ?? {},
            echo,
        }));
    }
    catch (err) {
        const p = this._pending.get(key);
        if (p) {
            clearTimeout(p.timer);
            this._pending.delete(key);
        }
        if (isMap(err))
            err._notSentOverWs = true;
        throw err;
    }
    return promise;
}
export async function requestViaHttp(action, params = {}, options = {}) {
    const base = String(options.httpUrl ?? this.httpUrl ?? '')
        .trim()
        .replace(/\/+$/, '');
    if (!base) {
        throw new Error(`OneBot 未就绪（WebSocket 未连接且未配置 HTTP API 备用地址，无法执行 ${action}）`);
    }
    const token = options.accessToken !== undefined
        ? String(options.accessToken)
        : this.httpAccessToken || this.accessToken;
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : this.requestTimeoutMs;
    const cleanAction = String(action).replace(/^\/+/, '');
    const reqHeaders = {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
    };
    const bodyStr = JSON.stringify(params ?? {});
    const useCustomFetch = typeof options.fetchImpl === 'function' || globalThis.fetch !== NATIVE_BOOT_FETCH;
    const res = useCustomFetch
        ? await (options.fetchImpl || fetch)(`${base}/${cleanAction}`, {
            method: 'POST',
            headers: reqHeaders,
            body: bodyStr,
            signal: AbortSignal.timeout(timeoutMs),
        })
        : await this.postOneBotJson(`${base}/${cleanAction}`, bodyStr, reqHeaders, timeoutMs);
    if (!res.ok) {
        const hint = res.status === 426
            ? '（HTTP 426：httpUrl 指向了 WebSocket 端口，请改为 OneBot HTTP API 端口或切换为纯 WebSocket 模式）'
            : res.status === 401 || res.status === 403
                ? '（HTTP 鉴权失败，请核对 Access Token）'
                : '';
        throw new Error(`OneBot HTTP ${cleanAction} 响应 ${res.status}${hint}`);
    }
    const body = await res.json().catch(() => null);
    if (!body || typeof body !== 'object') {
        throw new Error(`OneBot HTTP ${cleanAction} 返回了非 JSON 内容`);
    }
    return body;
}
/**
 * 发送一个 OneBot v11 动作并返回原始信封 `{ status, retcode, data, wording, echo }`
 */
export async function request(action, params = {}, options = {}) {
    const startEpoch = this._connectionEpoch;
    const startHttpEpoch = this._httpEpoch;
    const cleanAction = String(action || '').replace(/^\/+/, '');
    const safeReadActions = this.transportPolicy.SAFE_HTTP_FALLBACK_READ_ACTIONS;
    const fastHttpActions = this.transportPolicy.HYBRID_FAST_HTTP_ACTIONS;
    const sock = this._pickActionSocket();
    if (sock && this.mode === 'hybrid' && this.httpUrl && options?.preferHttpWhenCongested !== false) {
        const pendingBytes = Number(sock?.socket?.writableLength ?? sock?.writableLength ?? 0);
        const threshold = Number(options?.wsCongestionBypassBytes) > 0
            ? Number(options.wsCongestionBypassBytes)
            : this.transportPolicy.WS_CONGESTION_BYPASS_BYTES;
        if (pendingBytes > threshold && (fastHttpActions.has(cleanAction) || safeReadActions.has(cleanAction))) {
            return await this.requestViaHttp(action, params, options);
        }
    }
    if (sock) {
        try {
            return await this.requestViaWs(sock, action, params, options);
        }
        catch (wsErr) {
            const abortedByLifecycle = this._connectionEpoch !== startEpoch ||
                this._httpEpoch !== startHttpEpoch ||
                this._closedByUser ||
                wsErr?.code === 'ONEBOT_RECONFIGURED' ||
                wsErr?.code === 'ONEBOT_RESET' ||
                wsErr?.code === 'ONEBOT_CLOSED';
            if (abortedByLifecycle) {
                throw wsErr;
            }
            // 已发出且非安全只读动作，结果未知时严禁自动 HTTP 重放（防止重复发消息/跨账号重放）
            if (!wsErr?._notSentOverWs && !safeReadActions.has(cleanAction)) {
                throw wsErr;
            }
            if (this.httpUrl) {
                return await this.requestViaHttp(action, params, options);
            }
            throw wsErr;
        }
    }
    // 若为正向模式且当前未连接，尝试快速重连一次，失败则走 HTTP 兜底
    if (this.mode !== 'ws-reverse' && !this._closedByUser) {
        let afterSock = null;
        try {
            if (this.httpUrl) {
                let fastTimer;
                await Promise.race([
                    this.connect(),
                    new Promise((_, rej) => {
                        fastTimer = setTimeout(() => {
                            const err = new Error('WS 快速重连超过 1.2s，切换 HTTP 热备投递');
                            err._notSentOverWs = true;
                            rej(err);
                        }, 1200);
                    }),
                ]).finally(() => clearTimeout(fastTimer));
            }
            else {
                await this.connect();
            }
            if (this._connectionEpoch !== startEpoch || this._httpEpoch !== startHttpEpoch || this._closedByUser) {
                const e = new Error('OneBot 连接已切换或关闭，已取消旧请求');
                e.code = 'ONEBOT_RECONFIGURED';
                throw e;
            }
            afterSock = this._pickActionSocket();
            if (afterSock) {
                return await this.requestViaWs(afterSock, action, params, options);
            }
        }
        catch (connErr) {
            const abortedByLifecycle = this._connectionEpoch !== startEpoch ||
                this._httpEpoch !== startHttpEpoch ||
                this._closedByUser ||
                connErr?.code === 'ONEBOT_RECONFIGURED' ||
                connErr?.code === 'ONEBOT_RESET' ||
                connErr?.code === 'ONEBOT_CLOSED';
            if (abortedByLifecycle) {
                throw connErr;
            }
            // 已通过重连后的 WS 发送且非安全只读动作，结果未知时严禁再用 HTTP 重放
            if (afterSock && !connErr?._notSentOverWs && !safeReadActions.has(cleanAction)) {
                throw connErr;
            }
            // 若配置了 httpUrl，允许通过 HTTP 兜底执行
        }
    }
    if (this._connectionEpoch !== startEpoch || this._httpEpoch !== startHttpEpoch || this._closedByUser) {
        const e = new Error('OneBot 连接已切换或关闭，已取消旧请求');
        e.code = 'ONEBOT_RECONFIGURED';
        throw e;
    }
    if (this.httpUrl) {
        return await this.requestViaHttp(action, params, options);
    }
    const modeHint = this.mode === 'ws-reverse'
        ? `当前为反向 WebSocket 模式，等待机器人在 ${this.reversePath} 连入`
        : `正向 WebSocket (${this.url}) 尚未连接`;
    throw new Error(`OneBot 尚未连接（${modeHint}），无法调用 ${action}`);
}
export async function call(action, params = {}, options = {}) {
    const startedAtMs = Date.now();
    try {
        const response = await this.request(action, params, options);
        const ok = response?.status === 'ok' ||
            response?.status === 'async' ||
            response?.retcode === 0 ||
            response?.retcode === 1;
        if (!ok || (typeof response?.retcode === 'number' && response.retcode !== 0 && response.retcode !== 1)) {
            throw new OneBotApiError(response, action);
        }
        const data = normalizeIncomingOneBotPayload(response.data);
        if (action === 'send_group_msg' &&
            isMap(data) &&
            data.message_id != null &&
            params?.group_id != null &&
            this.selfId) {
            this._groupSendRegistry ??= createConfirmedGroupMessageRegistry();
            this._groupSendRegistry.mark(this.selfId, params.group_id, data.message_id);
        }
        return data;
    }
    catch (err) {
        if (action === 'send_group_msg' && params?.group_id != null && options?.skipRecovery !== true) {
            const kind = classifyGroupSendError(isMap(err) ? err : { message: String(err) });
            if (kind === 'ambiguous') {
                this._groupSendRegistry ??= createConfirmedGroupMessageRegistry();
                const recoveryCfg = normalizeGroupSendRecoveryConfig(options?.groupSendRecovery ?? this.groupSendRecovery);
                const recovered = await probeGroupSendRecovery({
                    groupId: params.group_id,
                    sentMessage: params.message,
                    startedAtMs,
                    config: recoveryCfg,
                    registry: this._groupSendRegistry,
                    getSelfId: async () => {
                        if (this.selfId)
                            return String(this.selfId);
                        const info = await this.call('get_login_info', {}, { timeoutMs: 2000, skipRecovery: true }).catch(() => null);
                        if (isMap(info) && info.user_id)
                            this.selfId = String(info.user_id);
                        return this.selfId || '';
                    },
                    fetchHistory: ({ group_id, count, timeoutMs }) => this.call('get_group_msg_history', { group_id, count }, { timeoutMs, skipRecovery: true }),
                });
                if (recovered)
                    return recovered;
            }
        }
        throw err;
    }
}
