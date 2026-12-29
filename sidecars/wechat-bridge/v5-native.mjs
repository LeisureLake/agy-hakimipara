import { debuglog } from 'node:util';
const traceFallback = debuglog('hakimi');
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../sidecars/wechat-bridge');
const WIN_UIA_SCRIPT = path.join(__dirname, 'win-uia.ps1');
const MAC_AX_SCRIPT = path.join(__dirname, 'mac-ax.applescript');
const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const describe = (err) => (err instanceof Error ? err.message : String(err));
// A native driver can report a partial send. Carry its receipt through the
// failure envelope so a caller can distinguish it from a safe-to-retry error.
export function partialReceipt(error) {
    if (!isRecord(error) || error.partial !== true)
        return null;
    const id = Number(error.message_id);
    return {
        partial: true,
        textSent: error.textSent === true,
        imageSent: error.imageSent === true,
        ...(Number.isSafeInteger(id) && id > 0 ? { message_id: id } : {}),
    };
}
class NativeState {
    selfName;
    execFileFn;
    onDiscoveredChats;
    log;
    lastErrorAt = 0;
    lastError = '';
    primed = false;
    busy = false;
    seenHashes = new Set();
    constructor(opts) {
        this.selfName = opts.selfName ?? '我';
        this.execFileFn = opts.execFileFn ?? execFileAsync;
        this.onDiscoveredChats = opts.onDiscoveredChats ?? null;
        this.log = opts.log ?? null;
    }
    seedKnownChats() {
        return [];
    }
    pollError(err) {
        const now = Date.now(), msg = describe(err).trim();
        if (msg && (msg !== this.lastError || now - this.lastErrorAt > 30000)) {
            this.lastError = msg;
            this.lastErrorAt = now;
            this.log?.('[wechat-bridge] 轮询异常: ' + msg);
        }
    }
}
function execFileAsync(bin, args, options = {}) {
    return new Promise((resolve, reject) => {
        execFile(bin, args, { windowsHide: true, maxBuffer: 4 * 1024 * 1024, ...options }, (err, stdout, stderr) => {
            if (err) {
                const msg = String(stderr || err.message || err).trim();
                reject(new Error(msg));
                return;
            }
            resolve(String(stdout || ''));
        });
    });
}
export async function checkNativeEnvironment(mode = 'auto') {
    const effective = mode === 'auto'
        ? process.platform === 'win32'
            ? 'win'
            : process.platform === 'darwin'
                ? 'mac'
                : 'unsupported'
        : mode;
    if (effective === 'win' && process.platform === 'win32') {
        try {
            const out = await execFileAsync('powershell.exe', [
                '-NoProfile',
                '-NonInteractive',
                '-ExecutionPolicy',
                'Bypass',
                '-File',
                WIN_UIA_SCRIPT,
                '-Action',
                'check',
            ], { timeout: 15000 });
            const parsed = JSON.parse(out.trim());
            return { nodeVersion: process.versions.node, mode: 'win', ...parsed };
        }
        catch (err) {
            return {
                ok: true,
                platform: process.platform,
                nodeVersion: process.versions.node,
                mode: 'win',
                ...(describe(err).includes('about_Execution_Policies')
                    ? { reason: 'execution_policy', hint: '系统策略禁止运行微信 UIA 脚本，原生驱动未就绪。' }
                    : {}),
                nativeEngine: 'dotnet-uia',
                nativeReady: false,
                wechatRunning: false,
                wechatProcess: '',
                error: describe(err),
            };
        }
    }
    if (effective === 'mac' && process.platform === 'darwin') {
        try {
            const out = await execFileAsync('osascript', [MAC_AX_SCRIPT, 'check'], { timeout: 5000 });
            const parsed = JSON.parse(out.trim());
            return { nodeVersion: process.versions.node, mode: 'mac', ...parsed };
        }
        catch (err) {
            return {
                ok: true,
                platform: process.platform,
                nodeVersion: process.versions.node,
                mode: 'mac',
                nativeEngine: 'macos-ax',
                nativeReady: false,
                wechatRunning: false,
                wechatProcess: 'WeChat.app',
                error: describe(err),
            };
        }
    }
    return {
        ok: true,
        platform: process.platform,
        nodeVersion: process.versions.node,
        mode: effective,
        nativeEngine: effective === 'mock' ? 'mock' : 'none',
        nativeReady: effective === 'mock',
        wechatRunning: false,
        wechatProcess: '',
        note: '微信桌面本地桥仅支持 Windows (.NET UIA) 与 macOS (Accessibility)',
    };
}
class WinUiaDriver extends NativeState {
    watchCsv;
    accountName;
    sendRunner;
    seenQueue = [];
    lastSessionRaw = new Map();
    recentSent = [];
    lastSelfImageSendAt = 0;
    lastSelfImageSendStartAt = 0;
    lastSelfImageSendEndAt = 0;
    _sendQueue = Promise.resolve();
    _sending = false;
    constructor(opts = {}) {
        super(opts);
        this.watchCsv = opts.watchCsv ?? '';
        this.accountName = String(opts.accountName || '').trim();
        this.sendRunner = opts.sendRunner ?? null;
    }
    _stripSessionBadge(raw) {
        return String(raw || '').replace(/\|\d*$/, '');
    }
    _normEcho(s) {
        return String(s || '')
            .replace(/\s+/g, ' ')
            .trim();
    }
    _stripScopePrefix(chatKeyOrName) {
        const s = String(chatKeyOrName || '').trim();
        const pipe = s.indexOf('|');
        return pipe >= 0 ? s.slice(pipe + 1).trim() : s;
    }
    _extractWindowIdFromKey(chatKeyOrName) {
        const s = String(chatKeyOrName || '').trim();
        const m = /^((?:main|detached):-?\d+)\|/.exec(s);
        return m ? m[1] : '';
    }
    _selfSentScopeKey(chatKeyOrName, accountName = '') {
        const cleanChat = String(chatKeyOrName || '').trim();
        const cleanAcc = String(accountName || this.accountName || '').trim();
        if (!cleanChat)
            return '';
        if (cleanAcc && !cleanChat.includes('|'))
            return `${cleanAcc}|${cleanChat}`;
        return cleanChat;
    }
    _recordSelfSent(chatKeyOrName, text, { isMedia = false, accountName = '', windowId = '', chatName = '', msgId = '' } = {}) {
        const now = Date.now();
        const norm = this._normEcho(text);
        const scopeKey = this._selfSentScopeKey(chatKeyOrName, accountName);
        if (!norm || !scopeKey)
            return;
        const bareChatName = String(chatName || '').trim() || this._stripScopePrefix(chatKeyOrName);
        const cleanAcc = String(accountName || this.accountName || '').trim();
        const cleanWin = String(windowId || '').trim() || this._extractWindowIdFromKey(chatKeyOrName);
        const baseId = msgId || `${now}_${this.recentSent.length}`;
        this.recentSent.push({
            ts: now,
            chatKey: scopeKey,
            chatName: bareChatName,
            accountId: cleanAcc,
            windowId: cleanWin,
            text: norm,
            isMedia: Boolean(isMedia),
            msgId: baseId,
            consumed: false,
            seenEchoFps: new Set(),
        });
        if (!isMedia && String(text || '').includes('\n')) {
            for (const line of String(text).split(/\r?\n/)) {
                const ln = this._normEcho(line);
                if (ln && ln.length >= 2) {
                    this.recentSent.push({
                        ts: now,
                        chatKey: scopeKey,
                        chatName: bareChatName,
                        accountId: cleanAcc,
                        windowId: cleanWin,
                        text: ln,
                        isMedia: false,
                        msgId: `${baseId}_ln`,
                        consumed: false,
                        seenEchoFps: new Set(),
                    });
                }
            }
        }
        if (this.recentSent.length > 160) {
            this.recentSent = this.recentSent.slice(-120);
        }
    }
    _remember(fp) {
        if (this.seenHashes.has(fp))
            return false;
        if (this.seenQueue.length >= 800) {
            const oldest = this.seenQueue.shift();
            this.seenHashes.delete(oldest);
        }
        this.seenQueue.push(fp);
        this.seenHashes.add(fp);
        return true;
    }
    _isSelfSent(chatKeyOrName, txt, { senderName = '', chatName = '', accountName = '', windowId = '', msgFp = '' } = {}) {
        const now = Date.now();
        const clean = this._normEcho(txt);
        if (!clean)
            return false;
        const cleanSender = String(senderName || '').trim();
        const displayChat = String(chatName || '').trim() || this._stripScopePrefix(chatKeyOrName);
        // 若来信自带明确且不同于机器人和会话展示名的发送者（如群聊他人发言），绝不当成自发回弹
        if (cleanSender && cleanSender !== this.selfName && cleanSender !== displayChat && cleanSender !== '我') {
            return false;
        }
        const cleanAcc = String(accountName || this.accountName || '').trim();
        const cleanWin = String(windowId || '').trim() || this._extractWindowIdFromKey(chatKeyOrName);
        const scopeKey = this._selfSentScopeKey(chatKeyOrName, accountName);
        // 文字保留 30 分钟防止跨分钟/跨午夜时钟跳变引发旧回复回弹；图片/表情占位保留 45 秒避免挡住用户稍后发的新图
        this.recentSent = this.recentSent.filter((x) => now - x.ts <= (x.isMedia ? 45000 : 1800000));
        const hasEllipsis = /(?:\.{3}|…)$/.test(clean);
        const stripped = clean.replace(/(?:\.{3}|…)+$/, '').trim();
        for (const x of this.recentSent) {
            if (cleanAcc && x.accountId && x.accountId !== cleanAcc)
                continue;
            if (cleanWin && x.windowId && x.windowId !== cleanWin)
                continue;
            const sameTarget = x.chatKey === scopeKey || (x.chatName && x.chatName === displayChat);
            if (!sameTarget)
                continue;
            // msgFp 已匹配过同一个回弹：静态重复轮询继续屏蔽；若是新的来信指纹且该次发出已被消费一次，则放行对方回复相同短句
            if (msgFp && x.seenEchoFps?.has(msgFp))
                return true;
            if (msgFp && x.consumed)
                continue;
            const exactMatch = x.text === clean;
            const ellipsisMatch = !x.isMedia &&
                hasEllipsis &&
                stripped.length >= 6 &&
                x.text.length > stripped.length &&
                x.text.startsWith(stripped);
            if (exactMatch || ellipsisMatch) {
                if (msgFp && x.seenEchoFps) {
                    x.seenEchoFps.add(msgFp);
                    x.consumed = true;
                }
                return true;
            }
        }
        return false;
    }
    async pollIncoming() {
        if (this.busy || this._sending)
            return [];
        this.busy = true;
        try {
            const args = [
                '-NoProfile',
                '-NonInteractive',
                '-ExecutionPolicy',
                'Bypass',
                '-File',
                WIN_UIA_SCRIPT,
                '-Action',
                'poll',
            ];
            if (this.accountName)
                args.push('-AccountName', this.accountName);
            if (this.watchCsv)
                args.push('-WatchCsv', this.watchCsv);
            const rawOut = await this.execFileFn('powershell.exe', args, { timeout: 6000 });
            const parsed = JSON.parse(rawOut.trim() || '[]');
            const rows = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : [];
            if (rows.length === 0)
                return [];
            return this.processIncomingRows(rows);
        }
        catch (err) {
            this.pollError(err);
            return [];
        }
        finally {
            this.busy = false;
        }
    }
    processIncomingRows(rows) {
        const trimOptionalString = (value) => typeof value === 'string' ? value.trim() : '';
        const incoming = [];
        const discovered = new Map();
        for (let rowIdx = 0; rowIdx < rows.length; rowIdx += 1) {
            const item = rows[rowIdx];
            if (!isRecord(item) ||
                typeof item.chatName !== 'string' ||
                !item.chatName ||
                typeof item.text !== 'string' ||
                !item.text)
                continue;
            const sender = String(item.senderName || item.chatName);
            const resolvedChatKey = String(item.chatKey || item.chatName);
            const resolvedAcc = trimOptionalString(item.accountId) || this.accountName;
            const resolvedWin = trimOptionalString(item.windowId);
            if ((!this.primed || !this.lastSessionRaw.has(resolvedChatKey)) && this.onDiscoveredChats) {
                const dk = `${item.isGroup ? 'g' : 'p'}:${resolvedChatKey}`;
                if (!discovered.has(dk)) {
                    discovered.set(dk, {
                        chatKey: resolvedChatKey,
                        chatName: item.chatName,
                        isGroup: Boolean(item.isGroup),
                        accountId: resolvedAcc,
                        windowId: resolvedWin,
                    });
                }
            }
            const curSummary = String(item.rawSummary || item.text);
            if (item.source === 'session') {
                if (/你已被移出群聊|你将不再接收此群聊消息/.test(String(item.text))) {
                    this.lastSessionRaw.delete(resolvedChatKey);
                    continue;
                }
                const prev = this.lastSessionRaw.get(resolvedChatKey);
                this.lastSessionRaw.set(resolvedChatKey, curSummary);
                if (!this.primed || prev === curSummary)
                    continue;
                if (prev === undefined) {
                    const hasUnreadSignal = Boolean(item.isAtMe) ||
                        /\|\d+\+?$|\d+条新消息$|\[(?:\d+条|有人@我|有全体消息)\]/.test(String(curSummary));
                    const isPassiveTailShift = !hasUnreadSignal && rows.length >= 20 && rowIdx >= rows.length - 3;
                    if (isPassiveTailShift)
                        continue;
                }
                else if (this._stripSessionBadge(prev) === this._stripSessionBadge(curSummary) &&
                    curSummary.endsWith('|')) {
                    // 点开会话消除未读角标（群名|正文|1 -> 群名|正文|）时正文未变，跳过防重复入队
                    continue;
                }
            }
            const fpSeed = `${item.source}:${resolvedChatKey}:${item.senderName}:${curSummary}`;
            const fp = crypto.createHash('sha1').update(fpSeed).digest('hex');
            if (item.senderName === this.selfName ||
                this._isSelfSent(resolvedChatKey, item.text, {
                    senderName: sender,
                    chatName: item.chatName,
                    accountName: resolvedAcc,
                    windowId: resolvedWin,
                    msgFp: fp,
                }))
                continue;
            if (!this.primed) {
                this._remember(fp);
                continue;
            }
            if (this._remember(fp)) {
                incoming.push({
                    chatKey: resolvedChatKey,
                    chatName: item.chatName,
                    accountId: resolvedAcc,
                    windowId: resolvedWin,
                    isGroup: Boolean(item.isGroup),
                    isAtMe: Boolean(item.isAtMe),
                    senderId: sender,
                    senderName: sender,
                    text: item.text,
                    ts: Math.floor(Date.now() / 1000),
                    tsMs: Number.isFinite(Number(item.tsMs)) ? Number(item.tsMs) : Date.now(),
                    isImageLike: Boolean(item.isImageLike),
                    isImageMessage: Boolean(item.isImageMessage),
                    ...(typeof item.attachmentAccountId === 'string' && item.attachmentAccountId.trim()
                        ? { attachmentAccountId: item.attachmentAccountId.trim() }
                        : {}),
                    ...(typeof item.attachmentChatHash === 'string' && /^[0-9a-f]{32}$/i.test(item.attachmentChatHash)
                        ? { attachmentChatHash: item.attachmentChatHash.toLowerCase() }
                        : {}),
                    ...(typeof item.attachmentFileName === 'string' && item.attachmentFileName.trim()
                        ? { attachmentFileName: item.attachmentFileName.trim() }
                        : {}),
                });
            }
        }
        if (this.onDiscoveredChats && discovered.size > 0) {
            try {
                this.onDiscoveredChats([...discovered.values()]);
            }
            catch {
                traceFallback('sidecars.wechat-bridge.bridge:fallback:pollIncoming.onDiscoveredChats');
            }
        }
        if (!this.primed) {
            this.primed = true;
            return [];
        }
        return incoming;
    }
    async sendMessage(chatName, text, images = [], options = {}) {
        const run = () => this._sendMessageOnce(chatName, text, images, options);
        const task = this._sendQueue.then(run, run);
        this._sendQueue = task.catch(() => traceFallback('wechat-bridge.v5-native:cleanup:advanceSendQueue'));
        return task;
    }
    async _sendMessageOnce(chatName, text, images = [], options = {}) {
        const imgs = Array.isArray(images) ? images : [];
        const accountName = String(options?.accountName || this.accountName || '').trim();
        const chatKey = String(options?.chatKey || chatName || '').trim();
        const windowId = String(options?.windowId || '').trim() || this._extractWindowIdFromKey(chatKey);
        this._sending = true;
        const imgSendStart = imgs.length > 0 ? Date.now() : 0;
        try {
            let res;
            if (this.sendRunner) {
                res = await this.sendRunner({ chatName, chatKey, text, images: imgs, accountName, windowId });
            }
            else {
                const args = [
                    '-STA',
                    '-NoProfile',
                    '-NonInteractive',
                    '-ExecutionPolicy',
                    'Bypass',
                    '-File',
                    WIN_UIA_SCRIPT,
                    '-Action',
                    'send',
                    '-ChatName',
                    chatName,
                ];
                if (accountName)
                    args.push('-AccountName', accountName);
                if (windowId)
                    args.push('-WindowId', windowId);
                if (text)
                    args.push('-TextBase64', Buffer.from(String(text), 'utf8').toString('base64'));
                if (imgs.length > 0)
                    args.push('-ImagesJsonBase64', Buffer.from(JSON.stringify(imgs), 'utf8').toString('base64'));
                const out = await this.execFileFn('powershell.exe', args, { timeout: 12000 });
                res = JSON.parse(String(out || '').trim() || '{}');
            }
            if (res?.partial && res?.textSent && text) {
                const msgId = Number(res.message_id) || Date.now();
                this._recordSelfSent(chatKey, text, {
                    isMedia: false,
                    accountName,
                    windowId,
                    chatName,
                    msgId: String(msgId),
                });
                const partialErr = new Error(res.error || `微信图文仅文字部分发出，图片发送失败: ${chatName}`);
                partialErr.partial = true;
                partialErr.textSent = true;
                partialErr.imageSent = Boolean(res.imageSent);
                partialErr.message_id = msgId;
                throw partialErr;
            }
            if (!res?.ok)
                throw new Error(res?.error || `微信发送失败: ${chatName}`);
            const msgId = Number(res.message_id) || Date.now();
            // 仅在真正发送成功后登记自发过滤记录，避免失败发送污染去重状态
            if (text)
                this._recordSelfSent(chatKey, text, {
                    isMedia: false,
                    accountName,
                    windowId,
                    chatName,
                    msgId: String(msgId),
                });
            if (imgs.length > 0) {
                const imgSendEnd = Date.now();
                this.lastSelfImageSendStartAt = imgSendStart || imgSendEnd;
                this.lastSelfImageSendEndAt = imgSendEnd;
                this.lastSelfImageSendAt = imgSendEnd;
                this._recordSelfSent(chatKey, '[图片]', {
                    isMedia: true,
                    accountName,
                    windowId,
                    chatName,
                    msgId: `${msgId}_img`,
                });
                this._recordSelfSent(chatKey, '[动画表情]', {
                    isMedia: true,
                    accountName,
                    windowId,
                    chatName,
                    msgId: `${msgId}_emo`,
                });
            }
            return { message_id: msgId, channel: res.channel || 'uia' };
        }
        finally {
            this._sending = false;
        }
    }
}
export class MockWeChatDriver {
    queue;
    seq;
    constructor() {
        this.queue = [
            {
                chatKey: 'wx_group_demo',
                chatName: '测试微信群',
                isGroup: true,
                senderId: 'wxid_alice',
                senderName: 'Alice',
                text: '哈基米在微信吗',
                ts: Math.floor(Date.now() / 1000),
            },
        ];
        this.seq = 10000;
    }
    seedKnownChats() {
        return [
            ['wx_group_demo', '测试微信群', true],
            ['wxid_alice', 'Alice', false],
        ];
    }
    async pollIncoming() {
        const out = this.queue.splice(0, this.queue.length);
        return out;
    }
    async sendMessage(chatName, text, images = [], { isGroup = false } = {}) {
        this.seq += 1;
        const rec = {
            message_id: this.seq,
            chatName,
            text,
            images,
            isGroup,
            ts: Math.floor(Date.now() / 1000),
        };
        console.log(JSON.stringify({ mock_sent: rec }));
        return { message_id: this.seq };
    }
}
export { WinUiaDriver, MAC_AX_SCRIPT, execFileAsync, NativeState };
