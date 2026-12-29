import { debuglog } from 'node:util';
const traceFallback = debuglog('hakimi');
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const GROUP_ID_BASE = 700_000_001;
const FRIEND_ID_BASE = 800_000_001;
const CQ_RE = /\[CQ:([a-zA-Z0-9_]+)(?:,([^\]]*))?\]/g;
function decodeCqText(s = '') {
    return String(s)
        .replaceAll('&amp;', '&')
        .replaceAll('&#91;', '[')
        .replaceAll('&#93;', ']')
        .replaceAll('&#44;', ',');
}
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
/** Recognize ordinary image headers only. No container or protected format is interpreted. */
export function plainImageSuffix(buffer) {
    if (buffer.length > MAX_IMAGE_BYTES)
        return null;
    if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
        return '.png';
    if (buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255])))
        return '.jpg';
    const sig = buffer.subarray(0, 6).toString('latin1');
    if (sig === 'GIF87a' || sig === 'GIF89a')
        return '.gif';
    if (sig.startsWith('RIFF') && buffer.subarray(8, 12).toString('latin1') === 'WEBP')
        return '.webp';
    return null;
}
function localImagePath(ref) {
    // A Windows drive prefix is not a URL scheme. The caller still checks the
    // resolved parent directory, file type, size, links and image signature.
    if (process.platform === 'win32' && /^[a-z]:[\\/]/i.test(ref))
        return ref;
    if (!ref.startsWith('file://'))
        return /^[a-z][a-z0-9+.-]+:/i.test(ref) ? '' : ref;
    try {
        const url = new URL(ref);
        if (url.hostname && url.hostname !== 'localhost')
            return '';
        return fileURLToPath(url);
    }
    catch {
        return '';
    }
}
/** Only an exact filename in an explicitly opted-in export directory is accepted.
 * No history scans or inference from nearby files or times. */
export function readPlainImage(directory, ref) {
    try {
        return readCheckedImage(directory, ref);
    }
    catch {
        return null;
    }
}
class ImagePolicyError extends Error {
}
function deniedImage() {
    throw new ImagePolicyError('微信图片未获授权，消息未发送');
}
function readCheckedImage(directory, ref) {
    const local = localImagePath(ref);
    if (!directory || !local || /^[\\/]{2}/.test(local))
        deniedImage();
    const configured = path.resolve(directory);
    const candidate = path.resolve(configured, local);
    if (path.relative(configured, path.dirname(candidate)) !== '' || path.basename(candidate).includes(':'))
        deniedImage();
    if (!['', '.tmp', '.png', '.jpg', '.jpeg', '.gif', '.webp'].includes(path.extname(local).toLowerCase()))
        deniedImage();
    try {
        const dir = fs.realpathSync.native(configured);
        const target = path.join(dir, path.basename(candidate));
        const link = fs.lstatSync(target);
        if (!link.isFile() || link.nlink !== 1)
            deniedImage();
        if (link.size > MAX_IMAGE_BYTES)
            throw new ImagePolicyError('微信图片过大，消息未发送');
        if (link.size < 3)
            return null;
        const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
        try {
            const st = fs.fstatSync(fd);
            if (st.dev !== link.dev || st.ino !== link.ino || !st.isFile() || st.size !== link.size || st.nlink !== 1)
                deniedImage();
            const data = Buffer.alloc(st.size);
            for (let n = 0; n < data.length;) {
                const chunk = fs.readSync(fd, data, n, data.length - n, n);
                if (!chunk)
                    return null;
                n += chunk;
            }
            const ext = path.extname(candidate).toLowerCase().replace('.jpeg', '.jpg');
            const actual = plainImageSuffix(data);
            return actual && (!ext || ext === '.tmp' || actual === ext) ? data : null;
        }
        finally {
            fs.closeSync(fd);
        }
    }
    catch (err) {
        if (err instanceof ImagePolicyError)
            throw err;
        if (isRecord(err) && err.code === 'ENOENT')
            return null;
        deniedImage();
    }
}
// Keep the same local path scope as the parser. For delivery, stage validated
// bytes so the driver never needs to reopen the original user-supplied path.
export function readOutgoingImage(directory, ref) {
    if (/^https?:\/\//i.test(ref))
        return null;
    const local = localImagePath(ref);
    if (!local || /^[\\/]{2}/.test(local))
        deniedImage();
    if (directory)
        return readCheckedImage(directory, ref);
    const candidate = path.resolve(local);
    return readCheckedImage(path.dirname(candidate), candidate);
}
export function parseOneBotMessage(message, tempDir = os.tmpdir(), localReader, onImageRejected) {
    const texts = [];
    const images = [];
    let pendingBytes = 0;
    const tryImage = (refRaw) => {
        const ref = String(refRaw || '').trim();
        if (!ref)
            return;
        const direct = !localReader && !ref.startsWith('base64://') ? localImagePath(ref) : '';
        if (direct && /^[\\/]{2}/.test(direct))
            return;
        const tempImage = direct && ['', '.tmp'].includes(path.extname(direct).toLowerCase());
        if (ref.startsWith('base64://') || localReader || tempImage) {
            const raw = ref.startsWith('base64://') ? ref.slice('base64://'.length).trim() : null;
            if (raw !== null && raw.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4)
                throw Error('微信图片过大');
            const buf = raw !== null
                ? Buffer.from(raw, 'base64')
                : localReader
                    ? localReader(ref)
                    : readPlainImage(path.dirname(path.resolve(direct)), path.resolve(direct));
            if (buf && buf.length > MAX_IMAGE_BYTES)
                throw Error('微信图片过大');
            const ext = buf && plainImageSuffix(buf);
            if (!buf || !ext) {
                if (localReader && !onImageRejected)
                    throw Error('图片未获授权、不可用或格式不支持');
                return;
            }
            pendingBytes += buf.length;
            if (pendingBytes > MAX_IMAGE_BYTES)
                throw Error('单条消息的微信图片总大小超过限制');
            fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
            if (fs.lstatSync(tempDir).isSymbolicLink())
                throw Error('微信临时图片目录无效');
            const hash = crypto.createHash('md5').update(buf).digest('hex').slice(0, 12);
            const fp = path.join(tempDir, 'wx_img_' + hash + ext);
            const temp = path.join(tempDir, 'wx_write_' + crypto.randomUUID() + '.tmp');
            try {
                fs.writeFileSync(temp, buf, { flag: 'wx', mode: 0o600 });
                fs.renameSync(temp, fp);
            }
            finally {
                fs.rmSync(temp, { force: true });
            }
            images.push(fp);
            return;
        }
        // Ordinary local image paths retain their original ref after validation.
        try {
            const file = localImagePath(ref);
            if (!file || /^[\\/]{2}/.test(file))
                return;
            const abs = path.resolve(file);
            if (readPlainImage(path.dirname(abs), abs))
                images.push(abs);
        }
        catch {
            traceFallback('sidecars.wechat-bridge.bridge:lookup:materializeImage.readPlainImage');
        }
    };
    // A missing or malformed image is recoverable. Policy errors propagate above.
    const materializeImage = (ref) => {
        const before = images.length;
        tryImage(ref);
        if (images.length === before)
            onImageRejected?.();
    };
    if (Array.isArray(message)) {
        for (const seg of message) {
            if (!isRecord(seg))
                continue;
            const segType = String(seg.type || '')
                .trim()
                .toLowerCase();
            const data = isRecord(seg.data) ? seg.data : {};
            if (segType === 'text') {
                const t = String(data.text || '');
                if (t)
                    texts.push(t);
            }
            else if (segType === 'at') {
                const target = String(data.name || data.qq || '').trim();
                if (target === 'all')
                    texts.push('@所有人 ');
                else if (target)
                    texts.push(`@${target} `);
            }
            else if (segType === 'image' || segType === 'sticker') {
                materializeImage(data.file || data.url || '');
            }
            else if (segType === 'record') {
                const fallback = String(data.text || '').trim();
                if (fallback)
                    texts.push(fallback);
            }
        }
        return { text: texts.join('').trim(), images };
    }
    const raw = String(message || '');
    let pos = 0;
    for (const m of raw.matchAll(CQ_RE)) {
        if (m.index > pos)
            texts.push(decodeCqText(raw.slice(pos, m.index)));
        const cqType = String(m[1] || '').toLowerCase();
        const paramsRaw = String(m[2] || '');
        const kv = Object.create(null);
        for (const part of paramsRaw.split(',')) {
            const idx = part.indexOf('=');
            if (idx > 0) {
                kv[part.slice(0, idx).trim()] = decodeCqText(part.slice(idx + 1));
            }
        }
        if (cqType === 'image') {
            materializeImage(kv.file || kv.url || '');
        }
        else if (cqType === 'at') {
            const qq = kv.qq || '';
            if (qq === 'all')
                texts.push('@所有人 ');
            else if (qq)
                texts.push(`@${kv.name || qq} `);
        }
        pos = m.index + m[0].length;
    }
    if (pos < raw.length)
        texts.push(decodeCqText(raw.slice(pos)));
    return { text: texts.join('').trim(), images };
}
// On Windows a short-lived reader can deny rename. Never truncate the current
// mapping or unlink it as a fallback. Keep this synchronous API bounded to 150 ms of backoff.
function replaceMappingFile(temp, target) {
    for (let attempt = 0;; attempt++) {
        try {
            fs.renameSync(temp, target);
            return;
        }
        catch (error) {
            const code = isRecord(error) ? String(error.code) : '';
            if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(code))
                throw error;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * (2 ** attempt));
        }
    }
}
export class WeChatIdMap {
    source = {};
    path;
    nextGroup = GROUP_ID_BASE;
    nextFriend = FRIEND_ID_BASE;
    byKey = new Map();
    byId = new Map();
    constructor(stateFile) {
        this.path = path.resolve(stateFile);
        this._load();
    }
    _load() {
        if (!fs.existsSync(this.path))
            return;
        try {
            const raw = JSON.parse(fs.readFileSync(this.path, 'utf8'));
            if (!isRecord(raw))
                throw Error('微信 ID 映射格式错误');
            this.source = raw;
            this.nextGroup = Math.max(GROUP_ID_BASE, Number(raw.nextGroupId) || GROUP_ID_BASE);
            this.nextFriend = Math.max(FRIEND_ID_BASE, Number(raw.nextFriendId) || FRIEND_ID_BASE);
            const entries = isRecord(raw.entries) ? raw.entries : {};
            for (const [k, item] of Object.entries(entries)) {
                if (!isRecord(item))
                    continue;
                const numId = Number(item.id);
                if (!Number.isSafeInteger(numId))
                    continue;
                const isGroup = Boolean(item.is_group);
                const rec = {
                    ...item,
                    id: numId,
                    platform: 'wechat',
                    sessionKey: isGroup ? `wechat:group:${numId}` : `wechat:private:${numId}`,
                    key: String(item.key || k),
                    scopedKey: String(k),
                    name: String(item.name || item.key || k),
                    is_group: isGroup,
                    accountId: String(item.accountId || ''),
                    windowId: String(item.windowId || ''),
                };
                this.byKey.set(String(k), rec);
                this.byId.set(numId, rec);
                if (isGroup && numId >= this.nextGroup)
                    this.nextGroup = numId + 1;
                if (!isGroup && numId >= this.nextFriend)
                    this.nextFriend = numId + 1;
            }
        }
        catch (err) {
            throw new Error('微信 ID 映射读取失败，未覆盖原文件', { cause: err });
        }
    }
    _save(pending, nextGroupId = this.nextGroup, nextFriendId = this.nextFriend) {
        fs.mkdirSync(path.dirname(this.path), { recursive: true });
        const entries = {
            ...(isRecord(this.source.entries) ? this.source.entries : {}),
            ...Object.fromEntries(this.byKey),
            ...(pending ? { [pending.scopedKey]: pending } : {}),
        };
        const payload = {
            ...this.source,
            nextGroupId,
            nextFriendId,
            entries,
        };
        const tmp = this.path + '.' + crypto.randomUUID() + '.tmp';
        try {
            fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: 'utf8', flag: 'wx' });
            replaceMappingFile(tmp, this.path);
        }
        catch (error) {
            if (!isRecord(error) || error.code !== 'EEXIST') {
                try {
                    fs.rmSync(tmp, { force: true });
                }
                catch {
                    traceFallback('wechat-id-map:temp-cleanup');
                }
            }
            throw error;
        }
    }
    toNumeric(wxKey, displayName = '', { isGroup = false, accountId = '', windowId = '' } = {}) {
        const cleanKey = String(wxKey || '').trim();
        if (!cleanKey)
            throw new Error('wxKey 不能为空');
        const prefix = isGroup ? 'g:' : 'p:';
        const scopedKey = cleanKey.startsWith('g:') || cleanKey.startsWith('p:') ? cleanKey : `${prefix}${cleanKey}`;
        const cleanName = String(displayName || cleanKey).trim() || cleanKey;
        const cleanAcc = String(accountId || '').trim();
        const cleanWin = String(windowId || '').trim();
        const existing = this.byKey.get(scopedKey);
        if (existing) {
            const next = {
                ...existing,
                platform: 'wechat',
                sessionKey: isGroup ? `wechat:group:${existing.id}` : `wechat:private:${existing.id}`,
                name: cleanName,
                accountId: cleanAcc || existing.accountId,
                windowId: cleanWin || existing.windowId,
            };
            if (existing.platform !== next.platform || existing.sessionKey !== next.sessionKey ||
                existing.name !== next.name || existing.accountId !== next.accountId || existing.windowId !== next.windowId) {
                this._save(next);
                Object.assign(existing, next);
            }
            return existing.id;
        }
        const numId = isGroup ? this.nextGroup : this.nextFriend;
        const rec = {
            id: numId,
            platform: 'wechat',
            sessionKey: isGroup ? `wechat:group:${numId}` : `wechat:private:${numId}`,
            key: cleanKey,
            scopedKey,
            name: cleanName,
            is_group: Boolean(isGroup),
            accountId: cleanAcc,
            windowId: cleanWin,
        };
        // Publish the ID and advance its counter only once the atomic replacement succeeds.
        this._save(rec, this.nextGroup + Number(Boolean(isGroup)), this.nextFriend + Number(!isGroup));
        if (isGroup)
            this.nextGroup++;
        else
            this.nextFriend++;
        this.byKey.set(scopedKey, rec);
        this.byId.set(numId, rec);
        return numId;
    }
    fromNumeric(numId) {
        const n = Number(numId);
        if (!Number.isSafeInteger(n))
            return null;
        const rec = this.byId.get(n);
        return rec ? { ...rec } : null;
    }
    listGroups() {
        const out = [];
        for (const rec of this.byKey.values()) {
            if (rec.is_group) {
                out.push({
                    group_id: rec.id,
                    group_name: rec.name || rec.key,
                    platform: 'wechat',
                    session_key: rec.sessionKey || `wechat:group:${rec.id}`,
                    member_count: 0,
                    max_member_count: 500,
                });
            }
        }
        return out;
    }
    listFriends() {
        const out = [];
        for (const rec of this.byKey.values()) {
            if (!rec.is_group) {
                const name = rec.name || rec.key;
                out.push({
                    user_id: rec.id,
                    nickname: name,
                    remark: name,
                    platform: 'wechat',
                    session_key: rec.sessionKey || `wechat:private:${rec.id}`,
                });
            }
        }
        return out;
    }
}
export function attachmentScope(msg, roots, now, isExplicitBound) {
    const dt = new Date(now);
    const ym = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    const isSafeSegment = (s) => Boolean(s) && s !== '.' && s !== '..' && !/[\\/]/.test(s) && !s.includes('\0');
    let accountId = String(msg.attachmentAccountId || '').trim();
    let chatHash = String(msg.attachmentChatHash || '').trim();
    const exactFileName = String(msg.attachmentFileName || '').trim();
    const scopedDirs = [];
    if (isExplicitBound) {
        if (!isSafeSegment(accountId) || !isSafeSegment(chatHash) || !/^[0-9a-f]{32}$/i.test(chatHash)) {
            return null;
        }
        for (const root of roots) {
            const msgAttachChat = path.join(root, accountId, 'FileStorage', 'MsgAttach', chatHash);
            const imgYm = path.join(msgAttachChat, 'Image', ym);
            const thYm = path.join(msgAttachChat, 'Thumb', ym);
            try {
                if (fs.statSync(imgYm, { throwIfNoEntry: false })?.isDirectory()) {
                    scopedDirs.push({ dir: imgYm, priority: 2, chatHash });
                }
            }
            catch {
                traceFallback('sidecars.wechat-bridge.bridge:lookup:_resolveMsgAttachDatImage.statSync');
            }
            try {
                if (fs.statSync(thYm, { throwIfNoEntry: false })?.isDirectory()) {
                    scopedDirs.push({ dir: thYm, priority: 1, chatHash });
                }
            }
            catch {
                traceFallback('sidecars.wechat-bridge.bridge:lookup:_resolveMsgAttachDatImage.statSync');
            }
        }
    }
    else {
        // 单账号本机安全兜底：仅当 WeChat Files 下真实含 MsgAttach 的账号目录严格等于 1 个且不跨多会话目录时启用
        if (accountId || chatHash)
            return null;
        const attachAccounts = [];
        for (const root of roots) {
            let entries = [];
            try {
                entries = fs.readdirSync(root, { withFileTypes: true });
            }
            catch {
                continue;
            }
            for (const ent of entries) {
                if (!ent.isDirectory())
                    continue;
                const maDir = path.join(root, ent.name, 'FileStorage', 'MsgAttach');
                try {
                    if (fs.statSync(maDir, { throwIfNoEntry: false })?.isDirectory()) {
                        attachAccounts.push({ acc: ent.name, maDir });
                    }
                }
                catch {
                    traceFallback('sidecars.wechat-bridge.bridge:lookup:_resolveMsgAttachDatImage.statSync');
                }
            }
        }
        if (attachAccounts.length !== 1)
            return null;
        accountId = attachAccounts[0].acc;
        let hashDirs = [];
        try {
            hashDirs = fs.readdirSync(attachAccounts[0].maDir, { withFileTypes: true });
        }
        catch {
            return null;
        }
        for (const hd of hashDirs) {
            if (!hd.isDirectory() || !/^[0-9a-f]{32}$/i.test(hd.name))
                continue;
            const base = path.join(attachAccounts[0].maDir, hd.name);
            const imgYm = path.join(base, 'Image', ym);
            const thYm = path.join(base, 'Thumb', ym);
            try {
                if (fs.statSync(imgYm, { throwIfNoEntry: false })?.isDirectory()) {
                    scopedDirs.push({ dir: imgYm, priority: 2, chatHash: hd.name });
                }
            }
            catch {
                traceFallback('sidecars.wechat-bridge.bridge:lookup:_resolveMsgAttachDatImage.statSync');
            }
            try {
                if (fs.statSync(thYm, { throwIfNoEntry: false })?.isDirectory()) {
                    scopedDirs.push({ dir: thYm, priority: 1, chatHash: hd.name });
                }
            }
            catch {
                traceFallback('sidecars.wechat-bridge.bridge:lookup:_resolveMsgAttachDatImage.statSync');
            }
        }
    }
    if (scopedDirs.length === 0)
        return null;
    return { accountId, scopedDirs, exactFileName, isSafeSegment };
}
export const imageByteLimit = MAX_IMAGE_BYTES;
export function attachmentCandidates({ scopedDirs, exactFileName, isSafeSegment }, seenImagePaths, isExplicitBound, isSingleAccFallback, now, isWithinSelfSendWindow) {
    const candidates = [];
    for (const { dir, priority, chatHash: dirHash } of scopedDirs) {
        if (exactFileName && isExplicitBound) {
            if (!isSafeSegment(exactFileName) || !exactFileName.endsWith('.dat'))
                continue;
            const exactFull = path.join(dir, exactFileName);
            if (seenImagePaths.has(exactFull))
                continue;
            try {
                const st = fs.statSync(exactFull);
                if (!st.isFile() || st.size < 64 || st.size > 8 * 1024 * 1024)
                    continue;
                candidates.push({
                    full: exactFull,
                    stem: exactFileName.replace(/(?:_t)?\.dat$/i, ''),
                    mtimeMs: st.mtimeMs,
                    size: st.size,
                    priority,
                    chatHash: dirHash,
                });
            }
            catch {
                traceFallback('sidecars.wechat-bridge.bridge:lookup:_resolveMsgAttachDatImage.statSync');
            }
            continue;
        }
        let files = [];
        try {
            files = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            continue;
        }
        for (const f of files) {
            if (!f.isFile() || !f.name.endsWith('.dat'))
                continue;
            const full = path.join(dir, f.name);
            if (seenImagePaths.has(full))
                continue;
            try {
                const st = fs.statSync(full);
                if (st.size < 64 || st.size > 8 * 1024 * 1024)
                    continue;
                const ageMs = now - st.mtimeMs;
                if (ageMs < -5000 || ageMs > 15000)
                    continue;
                if (isWithinSelfSendWindow(st.mtimeMs))
                    continue;
                candidates.push({
                    full,
                    stem: f.name.replace(/(?:_t)?\.dat$/i, ''),
                    mtimeMs: st.mtimeMs,
                    size: st.size,
                    priority,
                    chatHash: dirHash,
                });
            }
            catch {
                traceFallback('sidecars.wechat-bridge.bridge:lookup:_resolveMsgAttachDatImage.statSync');
            }
        }
    }
    if (candidates.length === 0)
        return null;
    if (isSingleAccFallback) {
        const distinctHashes = new Set(candidates.map((c) => c.chatHash));
        if (distinctHashes.size !== 1)
            return null;
    }
    // 分级唯一校验：Image 原图(priority=2) 与 Thumb 缩略图(priority=1) 可能用不同 MD5 文件名，优先唯一原图
    const pickLevel = (tierList) => {
        if (tierList.length === 0)
            return [];
        const stems = new Set(tierList.map((c) => c.stem));
        if (!exactFileName && stems.size !== 1)
            return null;
        return [...tierList].sort((a, b) => b.mtimeMs - a.mtimeMs);
    };
    const origTier = candidates.filter((c) => c.priority === 2);
    const thumbTier = candidates.filter((c) => c.priority === 1);
    let orderedCandidates = null;
    if (origTier.length > 0) {
        orderedCandidates = pickLevel(origTier);
        if (orderedCandidates === null)
            return null;
    }
    else {
        orderedCandidates = pickLevel(thumbTier);
        if (!orderedCandidates)
            return null;
    }
    return orderedCandidates;
}
export function parseCliArgs(argv, env = process.env) {
    const envVal = (k) => String(env[k] || '');
    const out = {
        wsUrl: envVal('ONEBOT_WS_URL') || 'ws://127.0.0.1:3120/onebot/v11/ws',
        wsCred: envVal('ONEBOT_ACCESS_TOKEN'),
        configFile: '',
        stateDir: path.join(os.homedir(), '.gemini', 'hakimi-wechat-bridge'),
        mode: 'auto',
        pollMs: 800,
        selfId: '990000001',
        selfName: '微信哈基米',
        watch: '',
        plainImageDir: envVal('WECHAT_PLAIN_IMAGE_DIR'),
        checkEnv: false,
    };
    for (let i = 0; i < argv.length; i += 1) {
        const a = argv[i];
        if (a === '--check-env')
            out.checkEnv = true;
        else if (a === '--ws-url')
            out.wsUrl = argv[++i] || out.wsUrl;
        else if (a === '--token')
            out.wsCred = argv[++i] || '';
        else if (a === '--config-file')
            out.configFile = argv[++i] || '';
        else if (a === '--state-dir')
            out.stateDir = argv[++i] || out.stateDir;
        else if (a === '--mode')
            out.mode = argv[++i] || 'auto';
        else if (a === '--poll-ms')
            out.pollMs = Number(argv[++i]) || 800;
        else if (a === '--self-id')
            out.selfId = argv[++i] || '990000001';
        else if (a === '--self-name')
            out.selfName = argv[++i] || '微信哈基米';
        else if (a === '--plain-image-dir')
            out.plainImageDir = argv[++i] || '';
        else if (a === '--watch')
            out.watch = argv[++i] || '';
    }
    return out;
}
