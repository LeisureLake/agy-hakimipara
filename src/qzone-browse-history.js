function isMissing(err) {
    return err instanceof Error && 'code' in err && err.code === 'ENOENT';
}
/** 控制台专用的巡检历史。只接受白名单字段，不序列化网络响应、提示词或互动账本。 */
import { fallbackChannel } from './runtime-error-telemetry.js';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SENSITIVE_PATTERN, sensitiveTextForms } from './sensitive.js';
const MAX_RUNS = 30;
const MAX_ITEMS = 20;
const MAX_RAW_BYTES = 2048;
const HIDDEN = '[敏感内容已隐藏]';
const CREDENTIAL = /(?:cookie|authori[sz]ation|bearer\s+|(?:p[_-]?)?skey|g[_-]?tk|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?key|[?&;](?:sign(?:ature)?|auth|key|ticket|token|sid|sessionid|qzonetoken|psrf_qqunionid)=|(?:token|password|secret)["']?\s*[:=]|(?:^|[^\w])sk-[\w-]{6,}|https?:\/\/[^\s/?#@]+@|<!doctype\s+html|<html\b)/i;
function sensitive(value, known) {
    if (!value)
        return false;
    if (value.length > 16_384)
        return true;
    // 同时检查转义后的 JSON、百分号编码的查询参数和已登记的凭据片段。
    let decoded = value;
    for (let i = 0; i < 3; i++) {
        const next = decoded
            .replace(/(?:\\u00|\\x|%)([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
            .replace(/&#(x[\da-f]{1,2}|\d{1,3});/gi, (_, n) => String.fromCharCode(n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : +n));
        if (next === decoded)
            break;
        if (known?.(decoded) || CREDENTIAL.test(decoded))
            return true;
        decoded = next;
    }
    return sensitiveTextForms(decoded).some((s) => CREDENTIAL.test(s) || SENSITIVE_PATTERN.test(s) || known?.(s));
}
export function safeQzoneImageUrl(value, known) {
    if (typeof value !== 'string' || value.length > 1024 || !/^https?:\/\//i.test(value))
        return '';
    try {
        const url = new URL(value);
        const host = url.hostname.replace(/\.$/, '');
        if (!host.includes('.') ||
            /(?:^|\.)(?:localhost|local|internal)$|^[\d.]+$/i.test(host) ||
            url.username ||
            url.password ||
            url.hash)
            return '';
        if (sensitive(url.href, known))
            return '';
        return url.href.length <= 1024 ? url.href : '';
    }
    catch {
        return '';
    }
}
const count = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
const probability = (value) => typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null;
const select = (value, allowed, fallback = '') => typeof value === 'string' && allowed.includes(value) ? value : fallback;
const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const rows = (value, max) => Array.isArray(value) ? value.slice(0, max).filter(object) : [];
function normalizeRun(run, known, summaryOnly = false) {
    function text(value, max = 200) {
        if (typeof value !== 'string')
            return '';
        if (sensitive(value, known))
            return HIDDEN;
        return value.slice(0, max);
    }
    function modelTrace(raw) {
        const m = object(raw) ? raw : {};
        return {
            status: select(m.status, ['ok', 'error', 'disabled', 'unavailable'], 'not_run'),
            model: text(m.model, 100),
            latencyMs: count(m.latencyMs),
            decision: select(m.decision, ['like', 'comment', 'skip', 'reply']),
            reason: text(m.reason, 240),
            comment: text(m.comment, 240),
            sighting: text(m.sighting, 160),
            rawOutput: text(m.rawOutput, 2000),
            reasoning: text(m.reasoning, 2000),
            error: text(m.error),
        };
    }
    function item(raw, isReply = false) {
        const feed = {
            tid: text(raw.tid, 80),
            uin: text(raw.uin, 20),
            nickname: text(raw.nickname, 40),
            createdTime: count(raw.createdTime),
            createTimeText: text(raw.createTimeText, 40),
            content: text(raw.content, 360),
            imageCount: count(raw.imageCount),
            alreadyLiked: raw.alreadyLiked === true,
        };
        // 只取解析后的结构字段。保留原始键的路径用于排查，查询串和片段不落盘。
        const rawFeed = { ...feed };
        for (const k of ['unikey', 'curkey']) {
            const url = safeQzoneImageUrl(object(raw.rawFeed) ? raw.rawFeed[k] : undefined, known);
            if (url.startsWith('https://user.qzone.qq.com/') || url.startsWith('http://user.qzone.qq.com/')) {
                rawFeed[k] = url.split('?')[0];
            }
        }
        for (const k of ['curkey', 'unikey', 'content', 'nickname']) {
            if (Buffer.byteLength(JSON.stringify(rawFeed)) <= MAX_RAW_BYTES)
                break;
            delete rawFeed[k];
        }
        const images = Array.isArray(raw.imageUrls) ? raw.imageUrls.slice(0, 9) : [];
        return {
            ...feed,
            ...(isReply ? { commentId: text(raw.commentId, 80) } : {}),
            imageUrls: [...new Set(images.map((url) => safeQzoneImageUrl(url, known)).filter(Boolean))],
            allowCommentRoll: raw.allowCommentRoll === true,
            commentRoll: probability(raw.commentRoll),
            fallbackLike: raw.fallbackLike === true,
            seen: raw.seen === true,
            outcome: text(raw.outcome, 80),
            savedSighting: text(raw.savedSighting, 160),
            llm: modelTrace(raw.llm),
            actions: rows(raw.actions, 3)
                .filter((a) => typeof a.type === 'string' && ['like', 'comment', 'reply_comment'].includes(a.type))
                .map((a) => ({
                type: a.type,
                ok: a.ok === true,
                content: text(a.content, 240),
                uncertain: a.uncertain === true,
                error: text(a.error),
            })),
            rawFeed,
        };
    }
    const summary = {};
    for (const key of [
        'fetched',
        'inspected',
        'liked',
        'commented',
        'skipped',
        'errors',
        'repliedComments',
    ]) {
        summary[key] = count(run.summary?.[key]);
    }
    return {
        runId: run.runId,
        ts: count(run.ts),
        trigger: run.trigger === 'manual' ? 'manual' : 'auto',
        strategy: select(run.strategy, ['like_and_comment', 'like_only'], 'like_only'),
        commentProbability: probability(run.commentProbability) ?? 0,
        model: text(run.model, 220),
        summary,
        paused: run.paused === true,
        error: text(run.error),
        items: summaryOnly
            ? run.items
            : rows(run.items, MAX_ITEMS).map((row) => item(row)),
        commentReplies: summaryOnly
            ? run.commentReplies
            : rows(run.commentReplies, MAX_ITEMS).map((row) => item(row, true)),
    };
}
function briefItem({ rawFeed, llm, ...item }) {
    const { reasoning, rawOutput, ...brief } = llm;
    return { ...item, llm: brief };
}
export function createQzoneBrowseHistory({ stateDir, hasKnownTokenFragment, getSecrets, log, }) {
    const file = path.join(stateDir, 'qzone-browse-history.json');
    let cache;
    let generation = 0;
    // Bridge 已持有单实例锁，历史写入是同步的。只清理原子替换前异常退出留下的普通文件。
    function removeStaleWrites() {
        let entries;
        try {
            entries = fs.readdirSync(stateDir, { withFileTypes: true });
        }
        catch (err) {
            if (isMissing(err))
                return;
            throw err;
        }
        for (const entry of entries) {
            if (!entry.isFile() ||
                !/^qzone-browse-history\.json\.[1-9]\d{0,9}\.[a-f0-9]{12}\.tmp$/.test(entry.name))
                continue;
            try {
                fs.unlinkSync(path.join(stateDir, entry.name));
            }
            catch (err) {
                if (!isMissing(err))
                    throw err;
            }
        }
    }
    try {
        removeStaleWrites();
    }
    catch {
        log?.('[qzone-browse] 历史临时文件清理失败，清空时将重试');
    }
    function credentialCheck() {
        const keys = (getSecrets?.() || []).filter((key) => typeof key === 'string' && key.length >= 4);
        return (value) => hasKnownTokenFragment?.(value) || keys.some((key) => value.includes(key));
    }
    function readDisk(known) {
        let stored;
        try {
            const stat = fs.lstatSync(file);
            if (!stat.isFile())
                throw new Error('invalid history file');
            if (stat.size <= 48 * 1024 * 1024)
                stored = JSON.parse(fs.readFileSync(file, 'utf8'));
        }
        catch (err) {
            if (!isMissing(err) && !(err instanceof SyntaxError))
                throw err;
        }
        // 凭据校验器或文件系统异常不可当成空历史，否则后续写入会覆盖已有记录。
        const runs = object(stored) && stored.version === 1 ? rows(stored.runs, MAX_RUNS) : [];
        return runs
            .filter((r) => typeof r.runId === 'string' && /^qb_\d{1,16}_[a-f0-9]{4,32}$/.test(r.runId))
            .map((r) => normalizeRun(r, known));
    }
    function read({ runId, limit = MAX_RUNS, summaryOnly = false, known = credentialCheck(), } = {}) {
        // 首次加载后仍可能登记新凭据。每次重新检查即将返回或写盘的字段，
        // 摘要轮询跳过未返回的动态，避免反复扫描所有模型输出。
        if (!cache)
            cache = readDisk(known);
        else
            cache = cache.map((run, i) => i < limit && (!runId || run.runId === runId) ? normalizeRun(run, known, summaryOnly) : run);
        return cache;
    }
    function write(runs) {
        fs.mkdirSync(stateDir, { recursive: true });
        const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
        try {
            fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: Date.now(), runs }), {
                mode: 0o600,
                flag: 'wx',
            });
            fs.renameSync(tmp, file);
            cache = runs;
        }
        finally {
            try {
                fs.unlinkSync(tmp);
            }
            catch (cause) {
                fallbackChannel.publish('qzone-browse-history:cleanup:write.unlinkSync', cause);
            }
        }
    }
    return {
        get generation() {
            return generation;
        },
        // 原有试刷和读取动态接口也会返回昵称、互动文案等自由文本。仅在响应边界脱敏，
        // 不改动巡检器内部用于判断去重和发送的动态键。
        redactResult(result) {
            const known = credentialCheck();
            return JSON.parse(JSON.stringify(result, (_, value) => typeof value === 'string' && sensitive(value, known) ? HIDDEN : value));
        },
        append(record, startedAt = generation) {
            // 清空时一并作废仍在请求模型的旧轮次。
            const hasActivity = Boolean(record.forceRecord === true ||
                record.summary?.inspected ||
                record.summary?.errors ||
                record.summary?.repliedComments ||
                (Array.isArray(record.commentReplies) && record.commentReplies.length > 0));
            if (startedAt !== generation || !hasActivity)
                return null;
            const ts = count(record.ts) || Date.now();
            const runId = `qb_${ts}_${randomBytes(6).toString('hex')}`;
            const known = credentialCheck();
            const run = normalizeRun({ ...record, ts, runId }, known);
            write([run, ...read({ known }).slice(0, MAX_RUNS - 1)]);
            return runId;
        },
        list({ limit = 15, includeRaw = false, summaryOnly = false } = {}) {
            const size = Math.max(1, Math.min(MAX_RUNS, Math.floor(Number(limit)) || 15));
            const all = read({ limit: size, summaryOnly });
            const runs = all.slice(0, size).map(({ items, commentReplies, ...run }) => {
                if (summaryOnly)
                    return run;
                return {
                    ...run,
                    items: includeRaw ? items : items.map(briefItem),
                    commentReplies: includeRaw ? commentReplies : commentReplies.map(briefItem),
                };
            });
            return { runs: structuredClone(runs), total: all.length };
        },
        detail(runId) {
            return structuredClone(read({ runId }).find((run) => run.runId === runId) ?? null);
        },
        clear() {
            removeStaleWrites();
            write([]);
            generation++;
        },
    };
}
