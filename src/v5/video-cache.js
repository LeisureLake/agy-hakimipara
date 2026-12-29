import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto, { createHash } from 'node:crypto';
import { LOCAL_VIDEO_POLICY_DEFAULTS, localVideoClipModeRank, LOCAL_VIDEO_FILE_RE } from './media-codec.js';
export function atomicWriteBuffer(targetPath, buffer) {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    if (fs.existsSync(targetPath) && fs.lstatSync(targetPath).isSymbolicLink()) {
        throw new Error('拒绝写入符号链接路径');
    }
    const tmp = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
        fs.writeFileSync(tmp, buffer, { mode: 0o600 });
        fs.renameSync(tmp, targetPath);
    }
    catch (err) {
        try {
            fs.unlinkSync(tmp);
        }
        catch (cause) {
            fallbackChannel.publish('native-media:cleanup:atomicWriteBuffer.unlinkSync', cause);
        }
        throw err;
    }
}
function atomicWriteJson(filePath, data) {
    atomicWriteBuffer(filePath, Buffer.from(JSON.stringify(data, null, 2), 'utf8'));
}
export function buildLocalVideoCacheFileName(contentHash, clipMode = 'full', ext = '.mp4') {
    const safeExt = ext === '.webm' || ext === '.mov' ? ext : '.mp4';
    const suffix = clipMode && clipMode !== 'full' ? `:${clipMode}` : '';
    const hash = createHash('sha1')
        .update(`local:${String(contentHash)}${suffix}`)
        .digest('hex')
        .slice(0, 16);
    return `vid_${hash}${safeExt}`;
}
export function buildMessageRefKey(sessionKey, messageId) {
    const sk = String(sessionKey || '').trim();
    const mid = String(messageId ?? '').trim();
    if (!sk || !mid)
        return '';
    return `${sk}#${mid}`;
}
let localVideoCacheMemo = {
    cacheFile: '',
    mtimeMs: -1,
    size: -1,
    nextExpiryAt: 0,
    filePaths: [],
    snapshot: null,
};
function cloneLocalVideoCacheSnapshot(snapshot) {
    const entriesOut = {};
    const srcEntries = snapshot?.entries && typeof snapshot.entries === 'object' ? snapshot.entries : {};
    for (const [k, v] of Object.entries(srcEntries)) {
        if (!v || typeof v !== 'object')
            continue;
        entriesOut[k] = {
            ...v,
            ...(v.watchedBySessions && typeof v.watchedBySessions === 'object'
                ? { watchedBySessions: { ...v.watchedBySessions } }
                : {}),
            ...(Array.isArray(v.messageRefs) ? { messageRefs: [...v.messageRefs] } : {}),
        };
    }
    const msgIndexOut = {};
    const srcIdx = snapshot?.messageIndex && typeof snapshot.messageIndex === 'object' ? snapshot.messageIndex : {};
    for (const [rk, arr] of Object.entries(srcIdx)) {
        if (Array.isArray(arr))
            msgIndexOut[rk] = [...arr];
    }
    return { entries: entriesOut, messageIndex: msgIndexOut };
}
function updateLocalVideoCacheMemo(cacheFile, snapshot) {
    try {
        const st = fs.statSync(cacheFile);
        let nextExpiryAt = Infinity;
        const filePaths = [];
        for (const item of Object.values(snapshot?.entries || {})) {
            if (!item || typeof item !== 'object')
                continue;
            const noteExp = Number(item.noteExpiresAt || item.expiresAt) || 0;
            if (noteExp > 0 && noteExp < nextExpiryAt)
                nextExpiryAt = noteExp;
            if (item.filePath) {
                filePaths.push(item.filePath);
                const fileExp = Number(item.fileExpiresAt) || 0;
                if (fileExp > 0 && fileExp < nextExpiryAt)
                    nextExpiryAt = fileExp;
            }
        }
        localVideoCacheMemo = {
            cacheFile,
            mtimeMs: st.mtimeMs,
            size: st.size,
            nextExpiryAt,
            filePaths,
            snapshot: cloneLocalVideoCacheSnapshot(snapshot),
        };
    }
    catch {
        if (localVideoCacheMemo.cacheFile === cacheFile) {
            localVideoCacheMemo = {
                cacheFile: '',
                mtimeMs: -1,
                size: -1,
                nextExpiryAt: 0,
                filePaths: [],
                snapshot: null,
            };
        }
    }
}
function readMemoizedSnapshot(cacheFile, nowMs) {
    let fileStat = null;
    try {
        fileStat = fs.statSync(cacheFile);
    }
    catch {
        fileStat = null;
    }
    if (!fileStat) {
        if (localVideoCacheMemo.cacheFile === cacheFile) {
            localVideoCacheMemo = {
                cacheFile: '',
                mtimeMs: -1,
                size: -1,
                nextExpiryAt: 0,
                filePaths: [],
                snapshot: null,
            };
        }
        return { entries: {}, messageIndex: {} };
    }
    if (localVideoCacheMemo.snapshot &&
        localVideoCacheMemo.cacheFile === cacheFile &&
        localVideoCacheMemo.mtimeMs === fileStat.mtimeMs &&
        localVideoCacheMemo.size === fileStat.size &&
        nowMs < localVideoCacheMemo.nextExpiryAt &&
        localVideoCacheMemo.filePaths.every((fpItem) => fs.existsSync(fpItem))) {
        return cloneLocalVideoCacheSnapshot(localVideoCacheMemo.snapshot);
    }
    return null;
}
export function loadAndPruneLocalVideoCache({ stateDir, noteTtlMs = LOCAL_VIDEO_POLICY_DEFAULTS.watchNoteTtlMs, fileTtlMs = LOCAL_VIDEO_POLICY_DEFAULTS.videoFileTtlMs, nowMs = Date.now(), }) {
    const cacheFile = path.join(stateDir, 'local-video-cache.json');
    const memo = readMemoizedSnapshot(cacheFile, nowMs);
    if (memo)
        return memo;
    let raw = null;
    try {
        raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    }
    catch {
        raw = null;
    }
    const rawEntries = raw && typeof raw === 'object' && raw.entries && typeof raw.entries === 'object' ? raw.entries : {};
    const rawMsgIndex = raw && typeof raw === 'object' && raw.messageIndex && typeof raw.messageIndex === 'object'
        ? raw.messageIndex
        : {};
    const activeList = [];
    let dirty = false;
    const unlinkCachedVideo = (fp) => {
        if (fp && LOCAL_VIDEO_FILE_RE.test(path.basename(fp))) {
            try {
                fs.unlinkSync(fp);
            }
            catch (cause) {
                if (cause?.code === 'ENOENT')
                    return;
                fallbackChannel.publish('native-media:cleanup:unlinkCachedVideo.unlinkSync', cause);
            }
        }
    };
    for (const [key, item] of Object.entries(rawEntries)) {
        if (!item || typeof item !== 'object') {
            dirty = true;
            continue;
        }
        const noteExp = Number(item.noteExpiresAt || item.expiresAt) ||
            (Number(item.lastWatchedAt || item.createdAt) || 0) + noteTtlMs;
        if (!noteExp || noteExp <= nowMs) {
            dirty = true;
            unlinkCachedVideo(item.filePath);
            continue;
        }
        const nextItem = {
            ...item,
            clipMode: ['head-tail-5m', 'head-tail-15m'].includes(item.clipMode ?? '') ? item.clipMode : 'full',
            noteExpiresAt: noteExp,
            expiresAt: noteExp,
        };
        if (nextItem.filePath) {
            const fileExp = Number(nextItem.fileExpiresAt) ||
                (Number(nextItem.fileCreatedAt || nextItem.createdAt) || 0) + fileTtlMs;
            const expired = !fileExp || fileExp <= nowMs;
            if (expired || !fs.existsSync(nextItem.filePath)) {
                dirty = true;
                if (expired)
                    unlinkCachedVideo(nextItem.filePath);
                nextItem.filePath = '';
                nextItem.bytes = 0;
                nextItem.fileExpiresAt = 0;
            }
            else {
                nextItem.fileExpiresAt = fileExp;
            }
        }
        activeList.push([key, nextItem]);
    }
    activeList.sort((a, b) => Number(b[1].lastWatchedAt || b[1].createdAt || 0) - Number(a[1].lastWatchedAt || a[1].createdAt || 0));
    const keptEntries = {};
    let totalBytes = 0;
    let keptCount = 0;
    for (const [key, item] of activeList) {
        if (keptCount >= LOCAL_VIDEO_POLICY_DEFAULTS.cacheMaxEntries) {
            dirty = true;
            unlinkCachedVideo(item.filePath);
            continue;
        }
        const fileSize = item.filePath ? Number(item.bytes) || 0 : 0;
        if (fileSize > 0 && totalBytes + fileSize > LOCAL_VIDEO_POLICY_DEFAULTS.cacheMaxBytes) {
            // 超出本地视频容量上限时仅清理较旧视频文件，保留 3 天看片笔记
            dirty = true;
            unlinkCachedVideo(item.filePath);
            item.filePath = '';
            item.bytes = 0;
            item.fileExpiresAt = 0;
        }
        keptEntries[key] = item;
        if (item.filePath)
            totalBytes += fileSize;
        keptCount += 1;
    }
    const keptMsgIndex = {};
    for (const [refKey, hashes] of Object.entries(rawMsgIndex)) {
        const arr = (Array.isArray(hashes) ? hashes : [hashes])
            .map((h) => String(h || '').trim())
            .filter((h) => h && Boolean(keptEntries[h]));
        if (arr.length > 0) {
            keptMsgIndex[refKey] = [...new Set(arr)];
            if (!Array.isArray(hashes) || arr.length !== hashes.length)
                dirty = true;
        }
        else {
            dirty = true;
        }
    }
    const resultSnapshot = { entries: keptEntries, messageIndex: keptMsgIndex };
    if (dirty) {
        try {
            atomicWriteJson(cacheFile, { version: 1, entries: keptEntries, messageIndex: keptMsgIndex });
        }
        catch (cause) {
            fallbackChannel.publish('native-media:write:loadAndPruneLocalVideoCache.atomicWriteJson', cause);
        }
    }
    updateLocalVideoCacheMemo(cacheFile, resultSnapshot);
    return cloneLocalVideoCacheSnapshot(resultSnapshot);
}
function saveLocalVideoCache(stateDir, cacheObj) {
    const cacheFile = path.join(stateDir, 'local-video-cache.json');
    const normalized = {
        entries: cacheObj?.entries && typeof cacheObj.entries === 'object' ? cacheObj.entries : {},
        messageIndex: cacheObj?.messageIndex && typeof cacheObj.messageIndex === 'object' ? cacheObj.messageIndex : {},
    };
    atomicWriteJson(cacheFile, {
        version: 1,
        ...normalized,
    });
    updateLocalVideoCacheMemo(cacheFile, normalized);
}
/**
 * 写前重读合并 local-video-cache.json：单次事件循环内无 await 同步读取最新落盘快照并合并，
 * 确保双槽并行压制完成时不会用压制前的旧快照互相覆盖对方刚写入的条目与 messageIndex。
 */
export function mergeAndSaveLocalVideoCache(stateDir, { noteTtlMs, fileTtlMs, nowMs } = {}, mutateFn) {
    const latest = loadAndPruneLocalVideoCache({ stateDir, noteTtlMs, fileTtlMs, nowMs });
    if (typeof mutateFn === 'function') {
        mutateFn(latest);
    }
    saveLocalVideoCache(stateDir, latest);
    return latest;
}
function cachedVideoSize(entry, nowMs, targetMaxBytes) {
    if (!entry.filePath || !(Number(entry.fileExpiresAt) > nowMs))
        return 0;
    try {
        const st = fs.lstatSync(entry.filePath, { throwIfNoEntry: false });
        if (!st?.isFile() || (targetMaxBytes && st.size > targetMaxBytes))
            return 0;
        return st.size;
    }
    catch (cause) {
        fallbackChannel.publish('native-media:lookup:cachedVideoSize', cause);
        return 0;
    }
}
function needsForwardPreview(entry, messageId) {
    return /^fwd_/i.test(String(messageId || '')) &&
        !entry.watchNote && Array.isArray(entry.messageRefs) &&
        entry.messageRefs.length > 0 && entry.messageRefs.every(ref => /#fwd[:_]/i.test(String(ref)));
}
function watchedResponse({ entry, videoKey, durationSec, fullLimitSec, nowMs, noteExp }, hasFreshFile) {
    const fileExp = hasFreshFile ? Number(entry.fileExpiresAt) : 0;
    return {
        ok: true,
        mode: 'cached-watched',
        videoKey,
        clipMode: entry.clipMode || 'full',
        durationSec,
        fullLimitSec,
        alreadyWatched: true,
        cached: true,
        fileCached: hasFreshFile,
        watchCount: Number(entry.watchCount) || 1,
        watchedAt: new Date(Number(entry.lastWatchedAt || entry.createdAt || nowMs)).toISOString(),
        noteExpiresAt: new Date(noteExp).toISOString(),
        expiresAt: new Date(noteExp).toISOString(),
        ...(fileExp ? { fileExpiresAt: new Date(fileExp).toISOString() } : {}),
        bytes: hasFreshFile ? Number(entry.bytes) || 0 : 0,
        watchNote: String(entry.watchNote || ''),
        noteUpdatedAt: entry.noteUpdatedAt ? new Date(Number(entry.noteUpdatedAt)).toISOString() : '',
        note: entry.watchNote
            ? '命中3天看片笔记缓存：该视频近期已看过，直接参考 watchNote 看片笔记互动即可，无需重复调用 read_file 观看'
            : '命中3天观看记录缓存：该视频近期已看过，无需重复调用 read_file 观看；仅当明确要求重看画面细节时传 forceRewatch=true',
    };
}
function rewatchResponse({ entry, videoKey, durationSec, fullLimitSec, nowMs }, bytes, noteTtlMs, sessionKey, cacheObj, stateDir) {
    const nextNoteExp = nowMs + noteTtlMs;
    entry.watchCount = (Number(entry.watchCount) || 1) + 1;
    entry.lastWatchedAt = nowMs;
    entry.noteExpiresAt = nextNoteExp;
    entry.expiresAt = nextNoteExp;
    if (sessionKey) {
        entry.watchedBySessions = { ...(entry.watchedBySessions || {}), [String(sessionKey)]: nowMs };
    }
    if (cacheObj && stateDir)
        saveLocalVideoCache(stateDir, cacheObj);
    return {
        ok: true,
        mode: 'native',
        videoKey,
        clipMode: entry.clipMode || 'full',
        durationSec,
        fullLimitSec,
        filePath: entry.filePath,
        mimeType: entry.mimeType || 'video/mp4',
        bytes,
        cached: true,
        fromCache: true,
        fileCached: true,
        alreadyWatched: true,
        rewatching: true,
        transcoded: Boolean(entry.transcoded),
        watchCount: entry.watchCount,
        watchNote: String(entry.watchNote || ''),
        fileExpiresAt: new Date(Number(entry.fileExpiresAt)).toISOString(),
        noteExpiresAt: new Date(nextNoteExp).toISOString(),
        expiresAt: new Date(nextNoteExp).toISOString(),
        note: '命中1天本地视频缓存（免重复拉取），可直接调用 read_file 原生重看',
    };
}
export function evaluateCachedEntryHit({ entry, videoKey, isOwner = false, forceRewatch = false, sessionKey = '', messageId = '', groupFullMaxSec = LOCAL_VIDEO_POLICY_DEFAULTS.groupFullMaxSec, ownerFullMaxSec = LOCAL_VIDEO_POLICY_DEFAULTS.ownerFullMaxSec, targetMaxBytes = LOCAL_VIDEO_POLICY_DEFAULTS.targetMaxBytes, noteTtlMs = LOCAL_VIDEO_POLICY_DEFAULTS.watchNoteTtlMs, nowMs = Date.now(), cacheObj = null, stateDir = '', }) {
    if (!entry || typeof entry !== 'object')
        return null;
    const noteExp = Number(entry.noteExpiresAt || entry.expiresAt) || 0;
    if (!(noteExp > nowMs && Number(entry.watchCount) >= 1))
        return null;
    const fullLimitSec = isOwner ? ownerFullMaxSec : groupFullMaxSec;
    const durationSec = Math.max(0, Number(entry.durationSec) || 0);
    const requested = durationSec > fullLimitSec ? (isOwner ? 'head-tail-15m' : 'head-tail-5m') : 'full';
    if (localVideoClipModeRank(entry.clipMode || 'full') < localVideoClipModeRank(requested))
        return null;
    const bytes = cachedVideoSize(entry, nowMs, targetMaxBytes);
    const clip = { entry, videoKey, durationSec, fullLimitSec, noteExp, nowMs };
    if (!forceRewatch && !(bytes && needsForwardPreview(entry, messageId)))
        return watchedResponse(clip, bytes > 0);
    if (!bytes)
        return null;
    return rewatchResponse(clip, bytes, noteTtlMs, sessionKey, cacheObj, stateDir);
}
/**
 * 零拉流预检：根据 sessionKey + messageId 查询 3 天看片笔记或 1 天本地缓存（命中即省去 OneBot 拉流）。
 */
export function lookupLocalVideoCacheByMessage({ stateDir, sessionKey = '', messageId = '', expectedCount = 0, isOwner = false, forceRewatch = false, noteTtlMs = LOCAL_VIDEO_POLICY_DEFAULTS.watchNoteTtlMs, fileTtlMs = LOCAL_VIDEO_POLICY_DEFAULTS.videoFileTtlMs, groupFullMaxSec = LOCAL_VIDEO_POLICY_DEFAULTS.groupFullMaxSec, ownerFullMaxSec = LOCAL_VIDEO_POLICY_DEFAULTS.ownerFullMaxSec, targetMaxBytes = LOCAL_VIDEO_POLICY_DEFAULTS.targetMaxBytes, nowMs = Date.now(), } = {}) {
    if (!stateDir)
        return null;
    const refKey = buildMessageRefKey(sessionKey, messageId);
    if (!refKey)
        return null;
    const minCount = Math.max(0, Math.round(Number(expectedCount) || 0));
    const cacheObj = loadAndPruneLocalVideoCache({ stateDir, noteTtlMs, fileTtlMs, nowMs });
    const hashes = cacheObj.messageIndex[refKey];
    if (!Array.isArray(hashes) || hashes.length === 0 || (minCount > 0 && hashes.length < minCount))
        return null;
    const results = [];
    for (let i = 0; i < hashes.length; i += 1) {
        const h = hashes[i];
        const entry = cacheObj.entries[h];
        const hit = evaluateCachedEntryHit({
            entry,
            videoKey: h,
            isOwner,
            forceRewatch,
            sessionKey,
            messageId,
            groupFullMaxSec,
            ownerFullMaxSec,
            targetMaxBytes,
            noteTtlMs,
            nowMs,
            cacheObj,
            stateDir,
        });
        if (!hit)
            return null;
        results.push({ index: i + 1, ...hit });
    }
    return results.length ? results : null;
}
/**
 * 保存本地视频 3 天看片笔记（与 B 站 bili_read_video(saveNote) 保持完全一致）。
 */
export function saveLocalVideoWatchNote({ stateDir, sessionKey = '', messageId = '', videoKey = '', note = '', noteTtlMs = LOCAL_VIDEO_POLICY_DEFAULTS.watchNoteTtlMs, fileTtlMs = LOCAL_VIDEO_POLICY_DEFAULTS.videoFileTtlMs, nowMs = Date.now(), } = {}) {
    const cleanNote = String(note || '')
        .replace(/\r\n/g, '\n')
        .trim()
        .slice(0, LOCAL_VIDEO_POLICY_DEFAULTS.watchNoteMaxChars);
    if (!cleanNote) {
        throw new Error('看片笔记内容不能为空');
    }
    if (!stateDir) {
        throw new Error('未指定状态目录 stateDir');
    }
    const cacheObj = loadAndPruneLocalVideoCache({ stateDir, noteTtlMs, fileTtlMs, nowMs });
    const refKey = buildMessageRefKey(sessionKey, messageId);
    let targetHash = String(videoKey || '').trim();
    if (!targetHash &&
        refKey &&
        Array.isArray(cacheObj.messageIndex[refKey]) &&
        cacheObj.messageIndex[refKey].length > 0) {
        targetHash = cacheObj.messageIndex[refKey][0];
    }
    if (!targetHash && messageId) {
        // 兼容只传 messageId 或转发索引时从各条目 messageRefs 反查
        for (const [k, item] of Object.entries(cacheObj.entries)) {
            if (Array.isArray(item?.messageRefs) &&
                item.messageRefs.some((r) => r === refKey || r.endsWith(`#${messageId}`))) {
                targetHash = k;
                break;
            }
        }
    }
    if (!targetHash) {
        throw new Error('未找到对应的本地视频观看记录，请先调用 qq_get_message_video 观看后再保存笔记');
    }
    const prev = cacheObj.entries[targetHash];
    const noteExpiresAt = nowMs + noteTtlMs;
    const nextEntry = {
        ...(prev || {}),
        key: targetHash,
        contentHash: targetHash,
        clipMode: ['head-tail-5m', 'head-tail-15m'].includes(prev?.clipMode ?? '') ? prev.clipMode : 'full',
        createdAt: Number(prev?.createdAt) || nowMs,
        lastWatchedAt: Number(prev?.lastWatchedAt) || nowMs,
        watchCount: Math.max(1, Number(prev?.watchCount) || 1),
        watchNote: cleanNote,
        noteUpdatedAt: nowMs,
        noteExpiresAt,
        expiresAt: noteExpiresAt,
        watchedBySessions: {
            ...(prev?.watchedBySessions || {}),
            ...(sessionKey ? { [String(sessionKey)]: nowMs } : {}),
        },
        messageRefs: [
            ...new Set([
                ...(Array.isArray(prev?.messageRefs) ? prev.messageRefs : []),
                ...(refKey ? [refKey] : []),
            ]),
        ].slice(-20),
    };
    cacheObj.entries[targetHash] = nextEntry;
    if (refKey) {
        const existingList = Array.isArray(cacheObj.messageIndex[refKey]) ? cacheObj.messageIndex[refKey] : [];
        cacheObj.messageIndex[refKey] = [...new Set([targetHash, ...existingList])];
    }
    saveLocalVideoCache(stateDir, cacheObj);
    return {
        ok: true,
        key: targetHash,
        videoKey: targetHash,
        clipMode: nextEntry.clipMode,
        watchNote: cleanNote,
        noteUpdatedAt: new Date(nowMs).toISOString(),
        noteExpiresAt: new Date(noteExpiresAt).toISOString(),
        fileCached: Boolean(nextEntry.filePath && Number(nextEntry.fileExpiresAt) > nowMs && fs.existsSync(nextEntry.filePath)),
        ...(Number(nextEntry.fileExpiresAt) > nowMs
            ? { fileExpiresAt: new Date(Number(nextEntry.fileExpiresAt)).toISOString() }
            : {}),
    };
}
