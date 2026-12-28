// @ts-check
/**
 * TTS 多凭据轮询池、缓存键隔离、智能断句、安全句柄限长读取与投递状态归并器 (src/voice/tts-pool-and-safety.js)
 *
 * 覆盖提案 13 / 14 / 15：
 * - 13: 多凭据轮询与分级冷却（401/402/403 冷却 30 分钟、429 按 Retry-After 15-300s 默认 60s、5xx 15s）+ 全参数缓存键隔离；
 * - 14: 保留 URL 后中文、按完整码点与最近短句边界截断 + 单句柄校验普通文件/拒符号链接/读前判超限；
 * - 15: 按 turnId 归并生成与投递状态（waiting_receipt / delivered / partial_delivery / fast_reply_failed / silent / unknown）。
 */
import { fallbackChannel } from '../runtime-error-telemetry.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
/**
 * TTS 多凭据轮询池 (13)。
 */
export function createTtsCredentialPool({ credentials = [], maxAttempts = 3, } = {}) {
    const unique = [];
    const seen = new Set();
    for (const raw of Array.isArray(credentials) ? credentials : []) {
        const key = String(raw || '').trim();
        if (!key || seen.has(key))
            continue;
        seen.add(key);
        unique.push({ slot: unique.length + 1, secret: key, cooldownUntil: 0, lastStatus: 'ok' });
    }
    let cursor = 0;
    function parseRetryAfterMs(retryAfterHeader) {
        if (retryAfterHeader == null || retryAfterHeader === '')
            return 60_000;
        const sec = Number(retryAfterHeader);
        if (Number.isFinite(sec) && sec > 0) {
            return Math.max(15_000, Math.min(300_000, Math.round(sec * 1000)));
        }
        const ts = Date.parse(String(retryAfterHeader));
        if (Number.isFinite(ts)) {
            return Math.max(15_000, Math.min(300_000, ts - Date.now()));
        }
        return 60_000;
    }
    function classifyTtsError(statusCode, errMessage = '') {
        const code = Number(statusCode) || 0;
        if (code === 401 || code === 402 || code === 403)
            return { rotatable: true, cooldownMs: 30 * 60_000, kind: 'auth_or_quota' };
        if (code === 429)
            return { rotatable: true, cooldownMs: 60_000, kind: 'rate_limit' };
        if (code >= 500 ||
            code === 0 ||
            /ETIMEDOUT|ECONNRESET|fetch failed|network/i.test(String(errMessage))) {
            return { rotatable: true, cooldownMs: 15_000, kind: 'transient' };
        }
        // 400 / 422 参数错误或内容拒绝：直接停止，不换凭据
        return { rotatable: false, cooldownMs: 0, kind: 'client_or_policy' };
    }
    function pickCandidates(nowMs = Date.now()) {
        if (unique.length === 0)
            return [];
        const cap = Math.min(unique.length, Math.max(1, Number(maxAttempts) || 3));
        const ordered = [];
        for (let i = 0; i < unique.length; i += 1) {
            const idx = (cursor + i) % unique.length;
            if (unique[idx].cooldownUntil <= nowMs) {
                ordered.push(unique[idx]);
            }
            if (ordered.length >= cap)
                break;
        }
        if (ordered.length > 0) {
            cursor = (cursor + 1) % unique.length;
        }
        return ordered;
    }
    function reportFailure(slotNumber, { statusCode = 0, retryAfter = '', errorMessage = '', nowMs = Date.now() } = {}) {
        const item = unique.find((x) => x.slot === slotNumber);
        const cls = classifyTtsError(statusCode, errorMessage);
        if (item && cls.rotatable) {
            const cd = Number(statusCode) === 429 ? parseRetryAfterMs(retryAfter) : cls.cooldownMs;
            item.cooldownUntil = nowMs + cd;
            item.lastStatus = cls.kind;
        }
        return cls;
    }
    function healthSnapshot(nowMs = Date.now()) {
        return unique.map((x) => ({
            slot: x.slot,
            available: x.cooldownUntil <= nowMs,
            cooldownRemainSec: Math.max(0, Math.ceil((x.cooldownUntil - nowMs) / 1000)),
            lastStatus: x.lastStatus,
        }));
    }
    return { size: () => unique.length, pickCandidates, reportFailure, healthSnapshot, classifyTtsError };
}
/**
 * 隔离的 TTS 短语缓存键 (13)：完整包含实际引擎、模型、语种、音色、参考音版本、语速与指令。
 */
export function buildIsolatedTtsCacheKey({ engine = '', model = '', language = '', voiceId = '', refVersion = '', speed = 1, instruction = '', text = '', } = {}) {
    const normalized = JSON.stringify([
        String(engine || '')
            .trim()
            .toLowerCase(),
        String(model || '')
            .trim()
            .toLowerCase(),
        String(language || '')
            .trim()
            .toLowerCase(),
        String(voiceId || '').trim(),
        String(refVersion || '').trim(),
        Number.isFinite(Number(speed)) ? Number(speed).toFixed(2) : '1.00',
        String(instruction || '').trim(),
        String(text || '').trim(),
    ]);
    return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 32);
}
/**
 * TTS 文本清洗与智能短句边界截断 (14)：
 * - 精准剥离 ASCII URL，绝不连带吞掉紧邻其后的中文；
 * - 清除零宽字符、合并重复标点、按完整 Unicode 码点限长并优先在最近完整短句边界截断。
 */
export function cleanAndBoundTtsText(rawText = '', { maxChars = 180, preferSentenceBoundary = true } = {}) {
    let s = String(rawText ?? '')
        .replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '')
        .replace(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g, ' ')
        .replace(/([。！？!?…]){2,}/g, '$1')
        .replace(/([，,；;]){2,}/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
    const limit = Math.max(10, Math.round(Number(maxChars) || 180));
    const cps = Array.from(s);
    if (cps.length <= limit)
        return s;
    const sliced = cps.slice(0, limit).join('');
    if (preferSentenceBoundary) {
        const minKeep = Math.floor(limit * 0.45);
        const matches = [...sliced.matchAll(/[。！？!?；;，,]/g)];
        for (let i = matches.length - 1; i >= 0; i -= 1) {
            const endPos = (matches[i].index ?? 0) + 1;
            if (Array.from(sliced.slice(0, endPos)).length >= minKeep) {
                return sliced.slice(0, endPos).trim();
            }
        }
    }
    return sliced.trim();
}
/**
 * 单句柄安全限长读取普通文件 (14)：
 * - 拒绝符号链接与非普通文件；
 * - 从同一文件描述符 fstat 校验大小后按需分配并完整读取，短读即抛错，始终关闭句柄。
 */
export function readBoundedRegularFileSync(filePath, maxBytes = 16 * 1024 * 1024) {
    const target = String(filePath || '').trim();
    if (!target)
        throw new Error('empty_file_path');
    const lst = fs.lstatSync(target);
    if (lst.isSymbolicLink())
        throw new Error('symlink_not_allowed');
    const fd = fs.openSync(target, 'r');
    try {
        const st = fs.fstatSync(fd);
        if (!st.isFile())
            throw new Error('not_regular_file');
        const limit = Math.max(1, Number(maxBytes) || 16 * 1024 * 1024);
        if (st.size > limit) {
            throw new Error(`file_too_large:${st.size}>${limit}`);
        }
        const buf = Buffer.alloc(st.size);
        let offset = 0;
        while (offset < st.size) {
            const n = fs.readSync(fd, buf, offset, st.size - offset, offset);
            if (n <= 0)
                throw new Error('short_read');
            offset += n;
        }
        return buf;
    }
    finally {
        try {
            fs.closeSync(fd);
        }
        catch (cause) {
            fallbackChannel.publish('voice.tts-pool-and-safety:cleanup:readBoundedRegularFileSync.closeSync', cause);
        }
    }
}
/**
 * 控制台实时与回放共用的单回合投递状态归并器 (15)。
 */
export function reduceTurnDeliveryState(events = []) {
    const list = Array.isArray(events) ? events : [];
    if (list.length === 0)
        return { state: 'unknown', confirmedCount: 0, failedCount: 0 };
    let hasGeneratedReply = false;
    let isSilent = false;
    let confirmedCount = 0;
    let failedCount = 0;
    for (const ev of list) {
        if (!ev || typeof ev !== 'object')
            continue;
        const type = String(ev.type || '').toLowerCase();
        if (type === 'fast_reply' || type === 'message_sent') {
            const cnt = Array.isArray(ev.entries) ? ev.entries.length : Math.max(1, Number(ev.count) || 1);
            confirmedCount += cnt;
        }
        else if (type === 'fast_reply_failed' || type === 'send_failed') {
            failedCount += Math.max(1, Number(ev.count) || 1);
        }
        else if (type === 'turn_silent') {
            isSilent = true;
        }
        else if (type === 'turn_end') {
            if (ev.silent === true)
                isSilent = true;
            else if (ev.hasReply === true)
                hasGeneratedReply = true;
        }
    }
    if (confirmedCount > 0 && failedCount > 0) {
        return { state: 'partial_delivery', confirmedCount, failedCount };
    }
    if (confirmedCount > 0) {
        return { state: 'delivered', confirmedCount, failedCount: 0 };
    }
    if (failedCount > 0) {
        return { state: 'fast_reply_failed', confirmedCount: 0, failedCount };
    }
    if (isSilent) {
        return { state: 'silent', confirmedCount: 0, failedCount: 0 };
    }
    if (hasGeneratedReply) {
        return { state: 'waiting_receipt', confirmedCount: 0, failedCount: 0 };
    }
    return { state: 'unknown', confirmedCount: 0, failedCount: 0 };
}
