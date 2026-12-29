export const WECHAT_BRIDGE_V5 = true;
/** Optional desktop bridge with explicit plain-image sharing or a caller-provided media reader. */
import { debuglog } from 'node:util';
const traceFallback = debuglog('hakimi');
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const __dirname = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../sidecars/wechat-bridge');
const BRIDGE_VERSION = (() => {
    try {
        const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8'));
        if (pkg?.version)
            return String(pkg.version);
    }
    catch {
        traceFallback('sidecars.wechat-bridge.bridge:lookup:parse');
    }
    return '2.3.0';
})();
const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const describe = (err) => (err instanceof Error ? err.message : String(err));
import { partialReceipt, NativeState, WinUiaDriver, MockWeChatDriver, execFileAsync, MAC_AX_SCRIPT, checkNativeEnvironment, } from '../../sidecars/wechat-bridge/v5-native.mjs';
import { attachmentCandidates, parseCliArgs, imageByteLimit as MAX_IMAGE_BYTES, attachmentScope, WeChatIdMap, parseOneBotMessage, plainImageSuffix, readPlainImage, readOutgoingImage, } from '../../sidecars/wechat-bridge/v5-protocol.mjs';
export { parseCliArgs, MockWeChatDriver, checkNativeEnvironment, WeChatIdMap, parseOneBotMessage, plainImageSuffix, readPlainImage, };
class MacAxDriver extends NativeState {
    watchSet;
    discoveredKeys = new Set();
    recentSent = [];
    constructor(opts = {}) {
        super(opts);
        this.watchSet = new Set((opts.watchCsv || '')
            .split(/[,，;\r\n]+/)
            .map((s) => s.trim())
            .filter(Boolean));
    }
    async pollIncoming() {
        if (this.busy)
            return [];
        this.busy = true;
        try {
            const rawOut = await this.execFileFn('osascript', [MAC_AX_SCRIPT, 'poll'], { timeout: 5000 });
            const data = JSON.parse(rawOut.trim() || '[]');
            if (!data || !data.window || !Array.isArray(data.items))
                return [];
            const winName = String(data.window).trim();
            const discovered = new Map();
            const registerDiscovered = (rawName) => {
                const cleanName = String(rawName || '').trim();
                if (!cleanName || cleanName === '微信' || cleanName === 'WeChat')
                    return;
                if (this.watchSet.size > 0 && !this.watchSet.has(cleanName))
                    return;
                const isGrp = /\(\d+\)$|（\d+）$/.test(cleanName);
                const chatTitle = cleanName.replace(/\s*(?:\(\d+\)|（\d+）)$/, '').trim() || cleanName;
                const dk = `${isGrp ? 'g' : 'p'}:${chatTitle}`;
                if (!this.discoveredKeys.has(dk) && !discovered.has(dk)) {
                    this.discoveredKeys.add(dk);
                    discovered.set(dk, { chatKey: chatTitle, chatName: chatTitle, isGroup: isGrp });
                }
            };
            registerDiscovered(winName);
            if (Array.isArray(data.sessions)) {
                for (const s of data.sessions)
                    registerDiscovered(s);
            }
            if (this.onDiscoveredChats && discovered.size > 0) {
                try {
                    this.onDiscoveredChats([...discovered.values()]);
                }
                catch {
                    traceFallback('sidecars.wechat-bridge.bridge:fallback:pollIncoming.onDiscoveredChats');
                }
            }
            const cleanWinTitle = winName.replace(/\s*(?:\(\d+\)|（\d+）)$/, '').trim() || winName;
            const winIsGroup = /\(\d+\)$|（\d+）$/.test(winName);
            if (this.watchSet.size > 0 && !this.watchSet.has(winName) && !this.watchSet.has(cleanWinTitle))
                return [];
            const incoming = [];
            for (const txt of data.items.slice(-5)) {
                const clean = String(txt || '').trim();
                if (!clean)
                    continue;
                if (this.recentSent.some((x) => Date.now() - x.ts <= 15000 && x.text === clean))
                    continue;
                const fp = crypto.createHash('sha1').update(`${cleanWinTitle}:${clean}`).digest('hex');
                if (!this.primed) {
                    if (!this.seenHashes.has(fp)) {
                        this.seenHashes.add(fp);
                        while (this.seenHashes.size > 2000) {
                            const oldest = this.seenHashes.values().next().value;
                            if (oldest === undefined)
                                break;
                            this.seenHashes.delete(oldest);
                        }
                    }
                    continue;
                }
                if (!this.seenHashes.has(fp)) {
                    this.seenHashes.add(fp);
                    while (this.seenHashes.size > 2000) {
                        const oldest = this.seenHashes.values().next().value;
                        if (oldest === undefined)
                            break;
                        this.seenHashes.delete(oldest);
                    }
                    incoming.push({
                        chatKey: cleanWinTitle,
                        chatName: cleanWinTitle,
                        isGroup: winIsGroup,
                        senderId: cleanWinTitle,
                        senderName: cleanWinTitle,
                        text: clean,
                        ts: Math.floor(Date.now() / 1000),
                    });
                }
            }
            if (!this.primed) {
                this.primed = true;
                return [];
            }
            return incoming;
        }
        catch (err) {
            this.pollError(err);
            return [];
        }
        finally {
            this.busy = false;
        }
    }
    async sendMessage(chatName, text) {
        if (!text)
            return { message_id: Date.now() };
        await this.execFileFn('osascript', [MAC_AX_SCRIPT, 'send', chatName, String(text)], {
            timeout: 10000,
        });
        this.recentSent = this.recentSent.filter((x) => Date.now() - x.ts <= 15000);
        this.recentSent.push({ ts: Date.now(), text: text.trim() });
        return { message_id: Date.now(), channel: 'macos-ax' };
    }
}
const openSocket = (url, opts) => {
    const load = createRequire(import.meta.url);
    const WebSocket = load('ws');
    return new WebSocket(url, opts);
};
const asSelfId = (id) => (/^\d+$/.test(id) ? Number(id) : 990000001);
const MAX_FRAME_BYTES = 32 * 1024 * 1024;
export class OneBotReverseWsClient {
    url;
    options;
    socket = null;
    heartbeat = null;
    reconnect = null;
    backoff = 1000;
    active = false;
    interval;
    constructor(url, options) {
        this.url = url;
        this.options = options;
        const parsed = new URL(url);
        if (!['ws:', 'wss:'].includes(parsed.protocol))
            throw Error('仅支持 ws 或 wss 地址');
        this.interval = Math.max(3000, Number(options.heartbeatMs) || 15000);
    }
    get connected() {
        return this.active && this.socket?.readyState === 1;
    }
    start() {
        if (this.active)
            return;
        this.active = true;
        this.connect();
    }
    stop() {
        this.active = false;
        if (this.reconnect)
            clearTimeout(this.reconnect);
        this.reconnect = null;
        if (this.heartbeat)
            clearInterval(this.heartbeat);
        this.heartbeat = null;
        const socket = this.socket;
        this.socket = null;
        socket?.close();
    }
    close() {
        this.stop();
    }
    sendJson(data) {
        if (!this.connected)
            return false;
        try {
            this.socket?.send(JSON.stringify(data));
            return true;
        }
        catch {
            this.socket?.close();
            return false;
        }
    }
    meta(kind) {
        this.sendJson({
            time: Math.floor(Date.now() / 1000),
            self_id: asSelfId(this.options.selfId),
            post_type: 'meta_event',
            meta_event_type: kind,
            ...(kind === 'heartbeat'
                ? { status: { online: true, good: true }, interval: this.interval }
                : { sub_type: 'connect' }),
        });
    }
    retry() {
        if (!this.active || this.reconnect)
            return;
        this.reconnect = setTimeout(() => {
            this.reconnect = null;
            this.connect();
        }, this.backoff);
        this.backoff = Math.min(30000, Math.round(this.backoff * 1.8));
    }
    connect() {
        if (!this.active || this.socket)
            return;
        const headers = {
            'X-Self-ID': this.options.selfId,
            'X-Client-Role': 'Universal',
        };
        if (this.options.authSecret?.trim())
            headers.Authorization = 'Bearer ' + this.options.authSecret.trim();
        let socket;
        try {
            socket = (this.options.socketFactory ?? openSocket)(this.url, {
                headers,
                maxPayload: MAX_FRAME_BYTES,
                handshakeTimeout: 15000,
            });
        }
        catch {
            this.options.log('[wechat-bridge] 无法连接网关，将重试');
            this.retry();
            return;
        }
        this.socket = socket;
        socket.on('open', () => {
            if (socket !== this.socket || !this.active)
                return;
            this.backoff = 1000;
            this.meta('lifecycle');
            this.heartbeat = setInterval(() => this.meta('heartbeat'), this.interval);
            this.options.onConnect();
        });
        socket.on('close', () => {
            if (socket !== this.socket)
                return;
            this.socket = null;
            if (this.heartbeat)
                clearInterval(this.heartbeat);
            this.heartbeat = null;
            this.retry();
        });
        socket.on('error', () => {
            if (socket === this.socket)
                this.options.log('[wechat-bridge] 网关连接异常');
        });
        socket.on('message', (data, binary) => {
            if (socket !== this.socket || !this.connected)
                return;
            if (Buffer.byteLength(data) > MAX_FRAME_BYTES) {
                socket.close(1009, 'frame too large');
                return;
            }
            if (!binary)
                void this.dispatch(socket, String(data));
        });
    }
    async dispatch(socket, raw) {
        let msg;
        try {
            msg = JSON.parse(raw);
        }
        catch {
            return;
        }
        if (!isRecord(msg) || typeof msg.action !== 'string' || !msg.action)
            return;
        const { echo } = msg;
        try {
            const data = await this.options.onAction({
                action: msg.action,
                params: isRecord(msg.params) ? msg.params : {},
                echo,
            });
            if (socket === this.socket)
                this.sendJson({ status: 'ok', retcode: 0, data, echo });
        }
        catch (err) {
            if (socket === this.socket)
                this.sendJson({
                    status: 'failed',
                    retcode: 1400,
                    data: partialReceipt(err),
                    message: describe(err),
                    wording: describe(err),
                    echo,
                });
        }
    }
}
class WeChatOneBotBridge {
    stateDir;
    tempDir;
    idMap;
    driver;
    selfId;
    selfName;
    pollMs;
    ws;
    log;
    readMedia;
    plainImageDir;
    imageCache = new Map();
    seenImagePaths = new Set();
    _testWeChatFilesRoots;
    _wxFilesRootsCache = null;
    _wxFilesRootsAt = 0;
    storedBytes = 0;
    msgSeq;
    _pollTimer = null;
    pruning = null;
    // pollIncoming consumes a batch. Do not poll again until the socket has
    // accepted every item from it. An explicit stop discards the previous session.
    pending = [];
    unsent = null;
    generation = 0;
    flushing = false;
    get _tempPruneTimer() {
        return this.pruning;
    }
    _pruneTempImages() {
        try {
            if (!fs.lstatSync(this.tempDir).isDirectory())
                return;
            const cutoff = Date.now() - 3600000;
            for (const entry of fs.readdirSync(this.tempDir, { withFileTypes: true })) {
                if (!entry.isFile() || !/^wx_img_[a-f0-9]{12}[.](gif|webp|png|jpg)$/.test(entry.name))
                    continue;
                const p = path.join(this.tempDir, entry.name);
                try {
                    if (fs.lstatSync(p).mtimeMs < cutoff)
                        fs.unlinkSync(p);
                }
                catch {
                    // A concurrent sender or cleaner may have already removed this file.
                    continue;
                }
            }
        }
        catch {
            traceFallback('sidecars.wechat-bridge.bridge:cleanup:_pruneTempImages.unlinkSync');
        }
    }
    expireMedia() {
        for (const [key, item] of this.imageCache) {
            if (this.storedBytes <= 32 * 1024 * 1024 && this.imageCache.size <= 128 && Date.now() - item.at < 30 * 60000)
                break;
            this.storedBytes -= item.buffer.length;
            this.imageCache.delete(key);
        }
    }
    async _getWeChatFilesRoots() {
        if (process.platform !== 'win32')
            return [];
        const now = Date.now();
        if (this._wxFilesRootsCache && now - this._wxFilesRootsAt < 300000) {
            return this._wxFilesRootsCache;
        }
        const candidates = [];
        try {
            const out = await execFileAsync('powershell.exe', [
                '-NoProfile',
                '-NonInteractive',
                '-Command',
                "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; (Get-ItemProperty -Path 'HKCU:\\Software\\Tencent\\WeChat' -Name FileSavePath -ErrorAction SilentlyContinue).FileSavePath",
            ], { timeout: 4000 });
            const raw = String(out || '').trim();
            if (raw && raw !== 'MyDocument:') {
                candidates.push(path.join(raw, 'WeChat Files'), raw);
            }
        }
        catch {
            traceFallback('sidecars.wechat-bridge.bridge:fallback:_getWeChatFilesRoots.execFileAsync');
        }
        candidates.push(path.join(os.homedir(), 'Documents', 'WeChat Files'));
        const roots = [];
        for (const c of [...new Set(candidates)]) {
            try {
                if (fs.statSync(c, { throwIfNoEntry: false })?.isDirectory())
                    roots.push(c);
            }
            catch {
                traceFallback('sidecars.wechat-bridge.bridge:lookup:_getWeChatFilesRoots.statSync');
            }
        }
        this._wxFilesRootsCache = roots;
        this._wxFilesRootsAt = now;
        return roots;
    }
    async _resolveMsgAttachDatImage(msg) {
        if (process.platform !== 'win32' && !this._testWeChatFilesRoots)
            return null;
        if (!(this.driver instanceof WinUiaDriver) && !this._testWeChatFilesRoots)
            return null;
        const isExplicitBound = msg.isImageMessage === true;
        const isSingleAccFallback = !isExplicitBound && msg.isImageLike === true;
        if (!isExplicitBound && !isSingleAccFallback)
            return null;
        const roots = Array.isArray(this._testWeChatFilesRoots)
            ? this._testWeChatFilesRoots
            : await this._getWeChatFilesRoots();
        if (roots.length === 0)
            return null;
        const now = Number(msg.tsMs) || (Number(msg.ts) ? Number(msg.ts) * 1000 : Date.now());
        const winDriver = this.driver instanceof WinUiaDriver ? this.driver : null;
        const sendStart = Number(winDriver?.lastSelfImageSendStartAt) || 0;
        const sendEnd = Number(winDriver?.lastSelfImageSendEndAt) || Number(winDriver?.lastSelfImageSendAt) || 0;
        const isWithinSelfSendWindow = (mtimeMs) => {
            if (sendStart > 0 && sendEnd >= sendStart) {
                return mtimeMs >= sendStart - 500 && mtimeMs <= sendEnd + 1500;
            }
            if (sendEnd > 0) {
                return Math.abs(mtimeMs - sendEnd) < 4000;
            }
            return false;
        };
        const scope = attachmentScope(msg, roots, now, isExplicitBound);
        if (!scope)
            return null;
        const { accountId } = scope;
        const orderedCandidates = attachmentCandidates(scope, this.seenImagePaths, isExplicitBound, isSingleAccFallback, now, isWithinSelfSendWindow);
        if (!orderedCandidates)
            return null;
        for (const cand of orderedCandidates) {
            try {
                const raw = fs.readFileSync(cand.full);
                const decoded = decodeWeChatDat(raw);
                if (!decoded)
                    continue;
                this.seenImagePaths.add(cand.full);
                if (this.seenImagePaths.size > 400) {
                    const first = this.seenImagePaths.values().next().value;
                    if (first)
                        this.seenImagePaths.delete(first);
                }
                const hash = crypto.createHash('sha1').update(decoded.buffer).digest('hex').slice(0, 10);
                const ref = `wximg_${Date.now()}_${hash}.${decoded.ext}`;
                const ts = Date.now();
                this.imageCache.set(ref, {
                    buffer: decoded.buffer,
                    ext: decoded.ext,
                    accountId,
                    chatKey: msg.chatKey || msg.chatName || '',
                    at: ts,
                    ts,
                });
                this.storedBytes += decoded.buffer.length;
                this.expireMedia();
                return ref;
            }
            catch {
                traceFallback('sidecars.wechat-bridge.bridge:write:_resolveMsgAttachDatImage.delete');
            }
        }
        return null;
    }
    async _resolveIncomingImageForMessage(msg) {
        if (this.readMedia || (this.plainImageDir && msg.attachmentFileName)) {
            try {
                const buffer = this.readMedia
                    ? await this.readMedia({ ...msg })
                    : readPlainImage(this.plainImageDir, msg.attachmentFileName || '');
                if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_IMAGE_BYTES) {
                    this.log('[wechat-bridge] 授权媒体源未提供可用图片，请检查导出文件、格式和 16 MB 大小限制');
                    return null;
                }
                const ts = Date.now();
                const key = 'wximg_' + crypto.randomUUID() + (plainImageSuffix(buffer) ?? '');
                this.imageCache.set(key, {
                    buffer: Buffer.from(buffer),
                    at: ts,
                    ts,
                    accountId: msg.attachmentAccountId || '',
                    chatKey: msg.chatKey || msg.chatName || '',
                });
                this.storedBytes += buffer.length;
                this.expireMedia();
                return key;
            }
            catch {
                this.log('[wechat-bridge] 媒体读取失败，保留占位文本');
                return null;
            }
        }
        if (this.plainImageDir) {
            this.log('[wechat-bridge] 未提供授权导出目录中的图片文件名，保留占位文本');
            return null;
        }
        return this._resolveMsgAttachDatImage(msg);
    }
    constructor({ wsUrl, authSecret = '', stateDir, driver, selfId = '990000001', selfName = '微信哈基米', pollMs = 800, readMedia, plainImageDir = '', weChatFilesRoots = null, log = console.log, socketFactory, }) {
        this.stateDir = path.resolve(stateDir);
        fs.mkdirSync(this.stateDir, { recursive: true });
        this.tempDir = path.join(this.stateDir, 'wechat-temp-images');
        this.readMedia = readMedia;
        this.plainImageDir = plainImageDir.trim() ? path.resolve(plainImageDir.trim()) : '';
        this._testWeChatFilesRoots = Array.isArray(weChatFilesRoots)
            ? weChatFilesRoots.map((x) => String(x || '').trim()).filter(Boolean)
            : null;
        this.log = log;
        this.idMap = new WeChatIdMap(path.join(this.stateDir, 'wechat-id-map.json'));
        this.driver = driver;
        this.selfId = String(selfId || '990000001').trim() || '990000001';
        this.selfName = String(selfName || '微信哈基米').trim() || '微信哈基米';
        this.pollMs = Math.max(250, Number(pollMs) || 800);
        // 用当前 Unix 秒时间戳作起点，防止重启微信桥后 message_id 重置回 1001 被 social-v2 当成历史重复消息丢弃
        this.msgSeq = Math.floor(Date.now() / 1000);
        this._pollTimer = null;
        for (const [k, name, isGroup] of this.driver.seedKnownChats?.() || []) {
            this.idMap.toNumeric(k, name, { isGroup });
        }
        if (!this.driver.onDiscoveredChats) {
            this.driver.onDiscoveredChats = (chats) => {
                let added = 0;
                for (const c of Array.isArray(chats) ? chats : []) {
                    if (!c?.chatKey)
                        continue;
                    const prefix = c.isGroup ? 'g:' : 'p:';
                    const scoped = String(c.chatKey).startsWith('g:') || String(c.chatKey).startsWith('p:')
                        ? c.chatKey
                        : `${prefix}${c.chatKey}`;
                    const existed = this.idMap.byKey.has(scoped);
                    this.idMap.toNumeric(c.chatKey, c.chatName, {
                        isGroup: Boolean(c.isGroup),
                        accountId: c.accountId || '',
                        windowId: c.windowId || '',
                    });
                    if (!existed)
                        added += 1;
                }
                if (chats?.length) {
                    this.log(`[wechat-bridge] 首次扫描识别 ${chats.length} 个活跃会话（新增登记 ${added} 个）`);
                }
            };
        }
        this.ws = new OneBotReverseWsClient(wsUrl, {
            authSecret,
            socketFactory,
            selfId: this.selfId,
            onAction: (req) => this.handleAction(req),
            onConnect: () => {
                this.log('[wechat-bridge] 已连接主网关');
                void this.flushOnce();
            },
            log: this.log,
        });
    }
    async handleAction(req) {
        const action = String(req.action || '').trim();
        const params = req.params && typeof req.params === 'object' ? req.params : {};
        if (action === 'get_login_info') {
            return {
                user_id: /^\d+$/.test(this.selfId) ? Number(this.selfId) : 990000001,
                nickname: this.selfName,
            };
        }
        if (action === 'get_status')
            return { online: true, good: true };
        if (action === 'get_version_info') {
            return { app_name: 'hakimi-wechat-bridge', app_version: BRIDGE_VERSION, protocol_version: 'v11' };
        }
        if (action === 'get_group_list')
            return this.idMap.listGroups();
        if (action === 'get_friend_list')
            return this.idMap.listFriends();
        if (action === 'get_group_info') {
            const rec = this.idMap.fromNumeric(params.group_id);
            return {
                group_id: Number(params.group_id) || 0,
                group_name: String(rec?.name || params.group_id || ''),
                member_count: 0,
                max_member_count: 500,
            };
        }
        if (action === 'get_stranger_info') {
            const rec = this.idMap.fromNumeric(params.user_id);
            return {
                user_id: Number(params.user_id) || 0,
                nickname: String(rec?.name || params.user_id || ''),
            };
        }
        if (action === 'get_group_member_list')
            return [];
        if (action === 'get_image') {
            const ref = String(params.file || '').trim();
            this.expireMedia();
            const hit = this.imageCache.get(ref);
            if (hit && hit.buffer) {
                return {
                    file: ref,
                    base64: `base64://${hit.buffer.toString('base64')}`,
                };
            }
            throw new Error(`未找到微信图片缓存: ${ref}`);
        }
        if (action === 'send_group_msg' || action === 'send_private_msg' || action === 'send_msg') {
            const msgType = String(params.message_type || '').toLowerCase();
            const isGroup = action === 'send_group_msg' || (action === 'send_msg' && (msgType === 'group' || Boolean(params.group_id)));
            const targetId = isGroup ? params.group_id : params.user_id;
            const rec = this.idMap.fromNumeric(targetId);
            if (!rec) {
                throw new Error(`未找到数字 ID ${targetId} 对应的微信会话（需先收到该会话消息建立映射）`);
            }
            let skipped = 0;
            const { text, images } = parseOneBotMessage(params.message, this.tempDir, ref => readOutgoingImage(this.plainImageDir, ref), () => { skipped += 1; });
            if (skipped && !text)
                throw Error('微信图片不可用或格式不支持，且无文字可发送，消息未发送');
            if (!text && !images.length)
                return { message_id: ++this.msgSeq };
            const send = () => this.driver.sendMessage(rec.name || rec.key, text, images, {
                isGroup,
                chatKey: rec.key,
                accountName: rec.accountId || this.driver.accountName || '',
                windowId: rec.windowId || '',
            });
            const warn = (outcome) => {
                if (skipped)
                    this.log('[wechat-bridge] 跳过 ' + skipped + ' 张不可用或格式不支持的图片，文字' + outcome);
            };
            let res;
            try {
                res = await send();
                if (isRecord(res) && (res.ok === false || res.partial === true)) {
                    throw Object.assign(new Error('微信驱动报告消息未完整发送'), partialReceipt(res));
                }
            }
            catch (err) {
                warn(partialReceipt(err)?.textSent ? '已发出，驱动报告部分失败' : '发送失败');
                throw err;
            }
            warn('已提交给驱动');
            return { message_id: Number(res?.message_id) || ++this.msgSeq };
        }
        throw new Error(`微信本地桥暂不支持 OneBot 动作: ${action}`);
    }
    async flushOnce() {
        if (this.flushing || !this.ws.connected)
            return;
        const generation = this.generation;
        this.flushing = true;
        try {
            await this.emitPending(generation);
        }
        catch {
            this.log('[wechat-bridge] 事件处理失败');
        }
        finally {
            if (generation === this.generation)
                this.flushing = false;
        }
    }
    async emitPending(generation) {
        if (!this.pending.length) {
            const list = await this.driver.pollIncoming();
            if (generation !== this.generation)
                return;
            for (const message of list)
                this.pending.push(message);
        }
        while (this.pending.length && this.ws.connected) {
            let payload;
            try {
                payload = this.unsent ?? await this.incomingPayload(this.pending[0]);
            }
            catch {
                if (generation !== this.generation)
                    return;
                this.log('[wechat-bridge] 无法转换单条入站消息，继续处理余下队列');
                this.pending.shift();
                continue;
            }
            if (generation !== this.generation)
                return;
            // Legacy adapters return void on success. Keep the exact payload for
            // retries when an adapter explicitly refuses a write or throws.
            this.unsent = payload;
            if (this.ws.sendJson(payload) === false || generation !== this.generation)
                return;
            this.unsent = null;
            this.pending.shift();
        }
    }
    async incomingPayload(m) {
        const selfNum = /^\d+$/.test(this.selfId) ? Number(this.selfId) : 990000001;
        const chatNum = m.isGroup
            ? this.idMap.toNumeric(m.chatKey, m.chatName, {
                isGroup: true,
                accountId: m.accountId || '',
                windowId: m.windowId || '',
            })
            : 0;
        const senderNum = this.idMap.toNumeric(m.senderId || m.senderName, m.senderName, {
            isGroup: false,
            accountId: m.accountId || '',
            windowId: m.windowId || '',
        });
        const segments = [];
        let rawMsg = m.text;
        const hasAtSelfName = Boolean(this.selfName && String(m.text || '').includes(`@${this.selfName}`));
        if (m.isGroup && (m.isAtMe === true || hasAtSelfName)) {
            segments.push({ type: 'at', data: { qq: String(selfNum) } });
        }
        const canResolveAttachment = (m.isImageMessage === true &&
            Boolean(String(m.attachmentAccountId || '').trim()) &&
            Boolean(String(m.attachmentChatHash || '').trim())) ||
            Boolean(m.isImageLike) ||
            Boolean(m.isImageMessage);
        if (canResolveAttachment) {
            let imgRef = await this._resolveIncomingImageForMessage(m);
            if (!imgRef &&
                this.driver instanceof WinUiaDriver &&
                !this._testWeChatFilesRoots &&
                !this.readMedia &&
                !this.plainImageDir) {
                await new Promise((r) => setTimeout(r, 250));
                imgRef = await this._resolveIncomingImageForMessage(m);
            }
            const strippedText = String(m.text || '')
                .replace(/\[图片\]/g, '')
                .trim();
            if (strippedText)
                segments.push({ type: 'text', data: { text: strippedText } });
            if (imgRef) {
                segments.push({ type: 'image', data: { file: imgRef, summary: '[图片]' } });
                rawMsg = strippedText ? `${strippedText} [CQ:image,file=${imgRef}]` : `[CQ:image,file=${imgRef}]`;
            }
            else if (!strippedText) {
                segments.push({ type: 'text', data: { text: '[图片]' } });
            }
        }
        else {
            segments.push({ type: 'text', data: { text: m.text } });
        }
        if (m.isGroup &&
            (m.isAtMe === true || hasAtSelfName) &&
            !String(rawMsg || '').includes(`[CQ:at,qq=${selfNum}]`)) {
            rawMsg = `[CQ:at,qq=${selfNum}] ${rawMsg}`.trim();
        }
        const payload = {
            time: Number(m.ts) || Math.floor(Date.now() / 1000),
            self_id: selfNum,
            post_type: 'message',
            message_type: m.isGroup ? 'group' : 'private',
            sub_type: m.isGroup ? 'normal' : 'friend',
            message_id: ++this.msgSeq,
            user_id: senderNum,
            message: segments,
            raw_message: rawMsg,
            font: 0,
            sender: {
                user_id: senderNum,
                nickname: m.senderName,
                card: m.isGroup ? m.senderName : '',
            },
            ...(m.isGroup ? { group_id: chatNum, group_name: m.chatName } : {}),
        };
        return payload;
    }
    start() {
        if (this._pollTimer)
            return;
        this._pruneTempImages();
        this.pruning = setInterval(() => {
            this._pruneTempImages();
            this.expireMedia();
        }, 1800000);
        this.pruning.unref();
        this.ws.start();
        this._pollTimer = setInterval(() => {
            void this.flushOnce();
        }, this.pollMs);
    }
    stop() {
        this.generation++;
        this.flushing = false;
        this.pending.length = 0;
        this.unsent = null;
        if (this._pollTimer)
            clearInterval(this._pollTimer);
        if (this.pruning)
            clearInterval(this.pruning);
        this.pruning = null;
        this.imageCache.clear();
        this.storedBytes = 0;
        this._pollTimer = null;
        this.ws.stop();
    }
}
export async function main() {
    const args = parseCliArgs(process.argv.slice(2));
    if (args.checkEnv) {
        const envObj = await checkNativeEnvironment(args.mode);
        console.log(JSON.stringify(envObj));
        return;
    }
    let secretVal = String(args.wsCred || '').trim();
    if (!secretVal && args.configFile) {
        try {
            const parsed = JSON.parse(fs.readFileSync(args.configFile, 'utf8'));
            const ob = parsed?.onebot;
            if (ob && typeof ob === 'object') {
                secretVal = String(ob.accessToken || ob.token || '').trim();
            }
        }
        catch {
            traceFallback('sidecars.wechat-bridge.bridge:lookup:main.parse');
        }
    }
    const effectiveMode = args.mode === 'auto'
        ? process.platform === 'win32'
            ? 'win'
            : process.platform === 'darwin'
                ? 'mac'
                : 'unsupported'
        : args.mode;
    let driver;
    if (effectiveMode === 'mock') {
        driver = new MockWeChatDriver();
    }
    else if (effectiveMode === 'win') {
        if (process.platform !== 'win32') {
            console.error('[wechat-bridge] win 模式仅支持 Windows 平台');
            process.exit(1);
        }
        driver = new WinUiaDriver({
            selfName: args.selfName,
            watchCsv: args.watch,
            log: (m) => console.log(m),
        });
    }
    else if (effectiveMode === 'mac') {
        if (process.platform !== 'darwin') {
            console.error('[wechat-bridge] mac 模式仅支持 macOS 平台');
            process.exit(1);
        }
        driver = new MacAxDriver({
            selfName: args.selfName,
            watchCsv: args.watch,
            log: (m) => console.log(m),
        });
    }
    else {
        console.error(`[wechat-bridge] 当前系统 (${process.platform}) 不支持微信桌面桥接（仅支持 Windows 与 macOS）`);
        process.exit(1);
    }
    const bridge = new WeChatOneBotBridge({
        wsUrl: args.wsUrl,
        authSecret: secretVal,
        stateDir: args.stateDir,
        driver,
        selfId: args.selfId,
        selfName: args.selfName,
        pollMs: args.pollMs,
        plainImageDir: args.plainImageDir,
    });
    bridge.start();
    const shutdown = () => {
        bridge.stop();
        process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}
export { WinUiaDriver, MacAxDriver, WeChatOneBotBridge };
/** 解码微信本地单字节 XOR 缓存图片（兼容未加密明文图片）。 */
export function decodeWeChatDat(input) {
    if (!Buffer.isBuffer(input) || input.length < 16 || input.length > MAX_IMAGE_BYTES)
        return null;
    const sigs = [
        { ext: 'jpg', bytes: [0xff, 0xd8, 0xff] },
        { ext: 'png', bytes: [0x89, 0x50, 0x4e, 0x47] },
        { ext: 'gif', bytes: [0x47, 0x49, 0x46, 0x38] },
        { ext: 'webp', bytes: [0x52, 0x49, 0x46, 0x46] },
    ];
    for (const s of sigs) {
        const key = input[0] ^ s.bytes[0];
        let ok = true;
        for (let i = 1; i < s.bytes.length; i += 1) {
            if ((input[i] ^ key) !== s.bytes[i]) {
                ok = false;
                break;
            }
        }
        if (!ok)
            continue;
        if (s.ext === 'webp') {
            const webpTag = [0x57, 0x45, 0x42, 0x50];
            let wOk = true;
            for (let i = 0; i < 4; i += 1) {
                if ((input[8 + i] ^ key) !== webpTag[i]) {
                    wOk = false;
                    break;
                }
            }
            if (!wOk)
                continue;
        }
        if (key === 0)
            return { buffer: input, ext: s.ext };
        const out = Buffer.allocUnsafe(input.length);
        for (let i = 0; i < input.length; i += 1)
            out[i] = input[i] ^ key;
        return { buffer: out, ext: s.ext };
    }
    return null;
}
const isEntry = (() => {
    if (!process.argv[1])
        return false;
    const selfPath = path.resolve(fileURLToPath(import.meta.url));
    const entryPath = path.resolve(process.argv[1]);
    if (entryPath === selfPath)
        return true;
    try {
        return fs.realpathSync(entryPath) === fs.realpathSync(selfPath);
    }
    catch {
        return false;
    }
})();
if (isEntry) {
    main().catch((err) => {
        console.error(describe(err));
        process.exit(1);
    });
}
