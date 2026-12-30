import { randomUUID } from 'node:crypto';
import { createBillProjection } from './v5/bill-projection.js';
import { fallbackChannel } from './runtime-error-telemetry.js';
import { createReports } from './v5/ledger-reports.js';
export { BUCKET_LADDER_MS, pickBucketMs } from './v5/ledger-reports.js';
// Token 用量账本：把 DSH 会话事件里的 provider usage 落成「按会话 × 按回合」的可查明细，
// 并在读取时用价目表折算成金额。
//
// 为什么这样设计（三条约束决定了实现形态）：
//
// 1. **权威总量来自 DSH 的 tokenUsage 投影，不来自桥接自己累加。**
//    `session/follow` 的 snapshot 帧带 `projections.values.tokenUsage`，是**整条会话日志**的
//    累计桶（含桥接启动之前的历史）。桥接只补「基线之后」的增量，所以总量是精确的，
//    不需要重放全部历史。
//
// 2. **逐轮明细靠事件折叠，且必须幂等。**
//    snapshot 帧的 `records` 是最多 maxMessages 条历史事件，重连时会**重新下发**；
//    因此同一 (session, turn, step, retry) 的采样必须「后到覆盖先到」，而不是累加。
//    这与 DSH `dsh-token-meter` 的 tokenUsage 折叠语义一致：
//      - `assistant/message` / `assistant/attempt` 带 usage 时，同 (turn, step) 覆盖上一次采样；
//      - `llm/retry-started` 结束该覆盖作用域，于是重试的第二次请求**另算一次**（retry 轴 +1）。
//
// 3. **不能把唯一副本放在会被重连清空的内存里。**
//    `pumpMux` 的 finally 会清掉所有 per-turn Map（否则重连后回复会重复累加）。
//    所以每条采样一到就 append 到 JSONL 日志，内存只是它的投影。
//
// 存储：`state/token-usage.jsonl`，两种行：
//   {"k":"base", t, sid, key, seq, model, provider, b:{cacheMiss,cacheHit,cacheWrite,output,reasoning}}
//   {"k":"turn", t, sid, key, seq, turn, step, retry, model, provider, b:{...}}
// 行数超过上限时按内存态重写（自动去重 + 丢弃被覆盖的旧采样）。
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_PRICE_TABLE, ZERO_BUCKETS, addBuckets, normalizeUsage, priceUsage, totalTokensOf, } from './model-prices.js';
/** 采样键：同一回合同一步骤同一次重试只保留一条（后到覆盖先到）。 */
function sampleKeyOf(sessionId, turn, step, retry) {
    return `${sessionId}|${turn}|${step}|${retry}`;
}
/** 取最后一个包含 usage 的流式片段。 */
export function usageFromStream(stream) {
    if (!Array.isArray(stream))
        return undefined;
    for (let i = stream.length - 1; i >= 0; i -= 1) {
        const chunk = stream[i];
        if (chunk && typeof chunk === 'object' && chunk.usage !== undefined)
            return chunk.usage;
    }
    return undefined;
}
/**
 * 取一条会话事件携带的 provider usage（原始桶，未归一化）。
 * 与 DSH `usageOf(event)` 一致：assistant/message 优先用 data.usage，
 * 否则回落到 assistant/attempt / assistant/message 的 stream 尾部采样。
 */
export function usageOfEvent(event) {
    if (!event || typeof event !== 'object')
        return undefined;
    if (event.type === 'assistant/message' && event.data?.usage !== undefined)
        return event.data.usage;
    if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt')
        return undefined;
    return usageFromStream(event.data?.stream);
}
function createLedgerState({ file = '', log = () => { }, priceTable = DEFAULT_PRICE_TABLE, resolveKey, projection, maxLines = 20000, now = () => Date.now(), } = {}) {
    if (typeof file !== 'string' || !file)
        throw new Error('createTokenLedger: file is required');
    /** sessionId -> 最新一条投影基线 */
    const baselines = new Map();
    /** sampleKey -> 采样记录 */
    const samples = new Map();
    /** sessionId -> { turn, step, retry, seq }：重试轴，用于区分同一步骤的多次计费请求 */
    const retryAxis = new Map();
    /** sessionId -> 最近一次见到的会话 key（会话退役后仍可归属到原 QQ 会话） */
    const sessionKeys = new Map();
    /** sessionId -> 被淘汰（只剩累计值、无法再拆到某一轮）的采样汇总 */
    const evicted = new Map();
    /** sessionId -> 最近一次活动时间 */
    const sessionSeen = new Map();
    const progress = {
        evictedDirty: false /** 落盘行数（含被覆盖的旧采样），用于决定何时压缩 */,
        journalLines: 0,
        needsNewline: false,
        readBlocked: false,
        lastIngestAt: 0,
        lastCompactedAt: 0,
        droppedLines: 0,
    };
    function keyOf(sessionId) {
        let key;
        try {
            key = resolveKey?.(sessionId);
        }
        catch {
            key = undefined;
        }
        if (key) {
            sessionKeys.set(sessionId, key);
            return key;
        }
        return sessionKeys.get(sessionId);
    }
    /**
     * 被淘汰的累计桶是否已经被更**新的投影基线**整块覆盖。
     *
     * 为什么必须判断：基线（session/follow 快照的 tokenUsage）本身就是"整条会话日志"的
     * 权威累计，包含 seq <= asOfSeq 的全部事件；而淘汰桶没有 seq，旧代码无条件把它和基线
     * 相加 —— 一旦重连后拿到的基线覆盖了被淘汰的采样，这部分 token 与花费就被算了两遍
     * （实测 +33%，且只有 reset() 能清掉）。
     */
    function evictionCovered(entry) {
        if (!entry)
            return false;
        const base = baselines.get(entry.sessionId);
        const maxSeq = Number(entry.maxSeq);
        if (!base || !Number.isFinite(maxSeq) || maxSeq < 0)
            return false;
        return Number(base.seq) >= maxSeq;
    }
    return {
        projection: createBillProjection(samples, priceTable, projection, log),
        file,
        log,
        priceTable,
        maxLines,
        now,
        baselines,
        samples,
        retryAxis,
        sessionKeys,
        evicted,
        sessionSeen,
        progress,
        keyOf,
        evictionCovered,
    };
}
function loadLedger({ projection, sessionKeys, evicted, sessionSeen, baselines, samples, retryAxis, progress, file, log, }) {
    // ── 载入 ────────────────────────────────────────────────────────────────
    function applyRecord(record) {
        if (!record || typeof record !== 'object')
            return false;
        const sid = record.sid;
        if (typeof sid !== 'string' || !sid)
            return false;
        if (record.key)
            sessionKeys.set(sid, record.key);
        const seq = Number.isFinite(Number(record.seq)) ? Number(record.seq) : -1;
        const t = Number.isFinite(Number(record.t)) ? Number(record.t) : 0;
        const buckets = normalizeUsage(record.b);
        // 被淘汰的逐轮采样：只保留累计桶与花费，不保留回合归属。
        if (record.k === 'evict') {
            const prevEvicted = evicted.get(sid);
            if (prevEvicted && prevEvicted.dropped >= (Number(record.dropped) || 0))
                return false;
            evicted.set(sid, {
                sessionId: sid,
                key: record.key,
                buckets,
                cost: Number(record.cost) || 0,
                byTier: {
                    peak: Number(record.peak) || 0,
                    off: Number(record.off) || 0,
                },
                estimated: record.estimated === true,
                dropped: Number(record.dropped) || 0,
                maxSeq: Number.isFinite(Number(record.maxSeq)) ? Number(record.maxSeq) : -1,
            });
            if (t > (sessionSeen.get(sid) ?? 0))
                sessionSeen.set(sid, t);
            return true;
        }
        if (record.k === 'base') {
            const prev = baselines.get(sid);
            if (prev && prev.seq > seq)
                return false; // 旧基线不得覆盖新基线
            baselines.set(sid, {
                sessionId: sid,
                key: record.key,
                seq,
                t,
                model: record.model,
                provider: record.provider,
                buckets,
            });
            if (t > (sessionSeen.get(sid) ?? 0))
                sessionSeen.set(sid, t);
            return true;
        }
        if (record.k === 'turn') {
            const turn = Number(record.turn);
            const step = Number(record.step);
            const retry = Number.isFinite(Number(record.retry)) ? Number(record.retry) : 0;
            if (!Number.isFinite(turn) || !Number.isFinite(step))
                return false;
            const sk = sampleKeyOf(sid, turn, step, retry);
            const prev = samples.get(sk);
            // 幂等关键：只有 seq **严格更新**才允许覆盖。
            // 相等 seq 只可能是同一条事件的重放（重连时 snapshot 会重发），
            // 若放行「相等 seq 覆盖」，旧快照就能把新数据改小 —— 花费会凭空缩水。
            if (prev && seq >= 0 && prev.seq >= seq)
                return false;
            samples.set(sk, {
                sessionId: sid,
                key: record.key,
                seq,
                t,
                turn,
                step,
                retry,
                model: record.model,
                provider: record.provider,
                billCost: record.billCost,
                buckets,
            });
            const axis = retryAxis.get(sid);
            if (!axis || axis.seq <= seq)
                retryAxis.set(sid, { turn, step, retry, seq });
            if (t > (sessionSeen.get(sid) ?? 0))
                sessionSeen.set(sid, t);
            return true;
        }
        return false;
    }
    function restoreBill({ id, row }) {
        if (typeof id !== 'string' || !/^bill:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ||
            !row || typeof row.sessionKey !== 'string' || typeof row.model !== 'string' || row.turns !== 1 ||
            ![row.at, row.inputTokens, row.cacheReadTokens, row.cacheWriteTokens, row.outputTokens,
                row.reasoningTokens, row.estimatedCost].every(n => Number.isFinite(n) && n >= 0)) {
            throw Error('Invalid bill journal entry');
        }
        projection.unindexed.set(id, row);
    }
    function load() {
        baselines.clear();
        samples.clear();
        retryAxis.clear();
        sessionKeys.clear();
        sessionSeen.clear();
        progress.journalLines = 0;
        progress.droppedLines = 0;
        let raw;
        try {
            raw = fs.readFileSync(file, 'utf8');
        }
        catch (error) {
            if (error.code !== 'ENOENT') {
                progress.readBlocked = true;
                log('Token 账本读取失败，禁止写入与压缩，请检查存储后重启');
            }
            return;
        }
        progress.needsNewline = raw.length > 0 && !raw.endsWith('\n');
        const lines = raw.split('\n');
        for (const line of lines) {
            if (!line)
                continue;
            progress.journalLines += 1;
            let record;
            try {
                record = JSON.parse(line);
            }
            catch {
                progress.droppedLines += 1; // 进程中断留下的半行：跳过
                continue;
            }
            try {
                if (record?.k === 'bill')
                    restoreBill(record);
                else
                    applyRecord(record);
            }
            catch (error) {
                progress.droppedLines += 1;
                log('token 账本：丢弃无法应用的行', error.code);
            }
        }
        if (progress.droppedLines)
            log('Token 账本有损坏行，请先备份并核对用量');
    }
    load();
}
function createJournal({ projection, file, log, progress, baselines, samples, evicted, sessionSeen, now }) {
    // ── 落盘 ────────────────────────────────────────────────────────────────
    function appendLine(record) {
        if (progress.readBlocked)
            return false;
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.appendFileSync(file, `${progress.needsNewline ? '\n' : ''}${JSON.stringify(record)}\n`, 'utf8');
            progress.needsNewline = false;
            progress.journalLines += 1;
            return true;
        }
        catch (error) {
            progress.needsNewline = true;
            log('token 账本：写入失败，未计入日汇总', error.code);
            return false;
        }
    }
    /**
     * 把内存态整体重写回磁盘：顺带丢掉被覆盖的旧采样，控制文件体积。
     */
    function compact() {
        if (progress.readBlocked || progress.droppedLines)
            return false;
        const out = [];
        for (const [id, row] of projection.unindexed)
            out.push({ k: 'bill', id, row });
        for (const base of baselines.values()) {
            out.push({
                k: 'base',
                t: base.t,
                sid: base.sessionId,
                key: base.key,
                seq: base.seq,
                model: base.model,
                provider: base.provider,
                b: base.buckets,
            });
        }
        for (const s of samples.values()) {
            out.push({
                k: 'turn',
                t: s.t,
                sid: s.sessionId,
                key: s.key,
                seq: s.seq,
                turn: s.turn,
                step: s.step,
                retry: s.retry,
                model: s.model,
                provider: s.provider,
                billCost: s.billCost,
                b: s.buckets,
            });
        }
        for (const e of evicted.values()) {
            out.push({
                k: 'evict',
                t: sessionSeen.get(e.sessionId) ?? 0,
                sid: e.sessionId,
                key: e.key,
                b: e.buckets,
                cost: e.cost,
                peak: e.byTier.peak,
                off: e.byTier.off,
                estimated: e.estimated,
                dropped: e.dropped,
                maxSeq: Number(e.maxSeq) >= 0 ? Number(e.maxSeq) : -1,
            });
        }
        const tmp = `${file}.${process.pid}.${Math.random().toString(16).slice(2, 10)}.tmp`;
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(tmp, out.map((r) => `${JSON.stringify(r)}\n`).join(''), {
                encoding: 'utf8',
                mode: 0o600,
            });
            fs.renameSync(tmp, file);
            progress.needsNewline = false;
            progress.journalLines = out.length;
            progress.evictedDirty = false;
            progress.lastCompactedAt = now();
            return true;
        }
        catch (error) {
            log('token 账本：压缩失败', error.code);
            try {
                fs.unlinkSync(tmp);
            }
            catch (cause) {
                if (cause.code !== 'ENOENT') {
                    fallbackChannel.publish('token-ledger:cleanup:compact.unlinkSync', cause);
                }
            }
            return false;
        }
    }
    return { appendLine, compact };
}
function createCompactionPolicy({ samples, maxLines, evicted, now, priceTable, progress, log, projection }, compact) {
    /**
     * 淘汰最旧的逐轮采样，把内存与磁盘都压在 maxLines 条以内。
     *
     * 为什么必须有淘汰：`compact()` 只是把内存态「重写」一遍 —— 如果内存本身无限增长，
     * 那么一旦条数越过上限，**之后每一条采样**都会触发一次整文件同步重写（多 MB 的
     * JSONL 写在 QQ 事件路径上），而且内存会一直涨。所以压缩必须真的丢东西。
     *
     * 关键：**丢明细不能丢总量**。被淘汰的采样先把桶累加进 `evicted`（连同它自己那一次的
     * 计价结果），读取时照样算进权威累计；只是这些旧回合不再能拆到具体某一轮，控制台会
     * 把它归进「未逐轮归属」。这样即使某个会话还没有投影基线，总量也依然精确。
     */
    function evictOldestSamples() {
        if (samples.size <= maxLines)
            return 0;
        const targetSize = Math.max(1, Math.floor(maxLines * 0.85));
        const dropCount = Math.max(0, samples.size - targetSize);
        if (dropCount <= 0)
            return 0;
        const ordered = [...samples.entries()].filter(([id]) => !projection.pending.has(id)).sort((a, b) => a[1].t - b[1].t);
        const actual = Math.min(dropCount, ordered.length);
        for (let i = 0; i < actual; i += 1) {
            const [sampleId, sample] = ordered[i];
            samples.delete(sampleId);
            const acc = evicted.get(sample.sessionId) ?? {
                sessionId: sample.sessionId,
                key: sample.key,
                buckets: { ...ZERO_BUCKETS },
                cost: 0,
                byTier: { peak: 0, off: 0 },
                estimated: false,
                dropped: 0,
                // 被淘汰采样里最大的 seq：一旦更新的投影基线覆盖到它，这些桶就已经包含在
                // 基线里了，再相加就是重复计费（见 evictionCovered()）。
                maxSeq: -1,
            };
            acc.buckets = addBuckets(acc.buckets, sample.buckets);
            const sampleSeq = Number(sample.seq);
            if (Number.isFinite(sampleSeq) && sampleSeq >= 0) {
                acc.maxSeq = Math.max(Number(acc.maxSeq) >= 0 ? Number(acc.maxSeq) : -1, sampleSeq);
            }
            const p = priceUsage(sample.buckets, {
                model: sample.model,
                at: sample.t || now(),
                table: priceTable,
            });
            acc.cost += p.cost.total;
            acc.byTier[p.rates.tier] += p.cost.total;
            acc.estimated ||= p.rates.estimated;
            acc.dropped += 1;
            if (sample.key)
                acc.key = sample.key;
            evicted.set(sample.sessionId, acc);
            progress.evictedDirty = true;
        }
        return actual;
    }
    function maybeCompact() {
        if (progress.journalLines <= maxLines && samples.size <= maxLines && !progress.evictedDirty)
            return;
        const dropped = evictOldestSamples();
        if (dropped > 0)
            log(`token 账本：逐轮明细超过 ${maxLines} 条，已淘汰最旧的 ${dropped} 条（累计总量不受影响）`);
        compact();
    }
    return maybeCompact;
}
function usageBuckets(raw) {
    // Prefer explicit zeroes in modern fields over the old wire aliases.
    return normalizeUsage({
        ...raw,
        inputTokens: raw.inputTokens ?? raw.input_tokens,
        cacheReadTokens: raw.cacheReadTokens ?? raw.cache_read_tokens,
        cacheWriteTokens: raw.cacheWriteTokens ?? raw.cache_write_tokens,
        outputTokens: raw.outputTokens ?? raw.output_tokens,
        reasoningTokens: raw.reasoningTokens ?? raw.thinking_tokens,
    });
}
function rememberRetry(event, seq, sessionId, retryAxis) {
    const turn = Number(event.data?.turn);
    const step = Number(event.data?.step);
    if (!Number.isFinite(turn) || !Number.isFinite(step))
        return;
    const retry = Number.isFinite(Number(event.data?.retry)) ? Number(event.data?.retry) : 1;
    const axis = retryAxis.get(sessionId);
    if (!axis || axis.seq <= seq)
        retryAxis.set(sessionId, { turn, step, retry, seq });
}
function createEventWriter({ now, retryAxis, keyOf, samples, sessionSeen, progress, projection, maxLines, priceTable, log }, { appendLine, maybeCompact }) {
    // ── 摄入 ────────────────────────────────────────────────────────────────
    /**
     * 摄入一条会话事件。
     * @param {object} args
     * @param {string} args.sessionId
     * @param {object} args.event       SessionEvent（含 seq/type/data）
     * @param {'live'|'snapshot'} [args.origin] 事件来源；仅用于统计，两路都走同一套幂等折叠
     * @param {number} [args.at]        事件时间（缺省用事件自带的 time）
     * @param {string} [args.model]     实际模型（调用方按会话跟踪；缺省尝试从事件里取）
     * @param {string} [args.provider]
     * @returns {boolean} 是否产生了新的账本记录
     */
    function ingestEvent({ sessionId, event, origin: _origin = 'live', at, model, provider, } = {}) {
        if (typeof sessionId !== 'string' || !sessionId || !event || typeof event !== 'object')
            return false;
        // 时间优先取事件自带的 `time`（Unix 毫秒，由 DSH 写入），它决定峰谷档位；
        // 取不到才回落到「收到时间」，避免机器时钟/重放顺序影响计价。
        const t = Number.isFinite(Number(at))
            ? Number(at)
            : Number.isFinite(Number(event.time))
                ? Number(event.time)
                : now();
        const seq = Number.isFinite(Number(event.seq)) ? Number(event.seq) : -1;
        const eventModel = model ?? event.data?.model ?? event.data?.usage?.model;
        const eventProvider = provider ?? event.data?.provider;
        if (event.type === 'llm/retry-started') {
            rememberRetry(event, seq, sessionId, retryAxis);
            return false; // 轴本身不入账
        }
        if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt')
            return false;
        const raw = usageOfEvent(event);
        if (!raw)
            return false;
        const turn = Number(event.data?.turn);
        const step = Number(event.data?.step);
        if (!Number.isFinite(turn) || !Number.isFinite(step))
            return false;
        const axis = retryAxis.get(sessionId);
        const retry = axis && axis.turn === turn && axis.step === step ? axis.retry : 0;
        const buckets = usageBuckets(raw);
        if (totalTokensOf(buckets) === 0)
            return false;
        const key = keyOf(sessionId);
        const sk = sampleKeyOf(sessionId, turn, step, retry);
        const prev = samples.get(sk);
        if (prev && seq >= 0 && prev.seq >= seq)
            return false;
        if (!prev && projection.pending.size >= maxLines) {
            log('Token 日汇总待写已达上限，本次未受理，请检查数据库');
            return false;
        }
        const billedModel = eventModel ?? prev?.model;
        const record = {
            k: 'turn',
            t,
            sid: sessionId,
            key,
            seq,
            turn,
            step,
            retry,
            model: billedModel,
            provider: eventProvider ?? prev?.provider,
            b: buckets,
            billCost: projection.enabled ? priceUsage(buckets, { model: billedModel, at: t, table: priceTable }).cost.total : undefined,
        };
        if (!appendLine(record))
            return false;
        samples.set(sk, {
            sessionId,
            key,
            seq,
            t,
            turn,
            step,
            retry,
            model: record.model,
            provider: record.provider,
            billCost: record.billCost,
            buckets,
        });
        if (t > (sessionSeen.get(sessionId) ?? 0))
            sessionSeen.set(sessionId, t);
        progress.lastIngestAt = now();
        projection.enqueue(sk);
        maybeCompact();
        return true;
    }
    /** 摄入 snapshot 的全部历史记录（逐轮明细回填）。 */
    function ingestSnapshotRecords({ sessionId, records, at, } = {}) {
        if (!Array.isArray(records))
            return 0;
        let n = 0;
        for (const entry of records) {
            const event = entry?.type === 'event' ? ('event' in entry ? entry.event : undefined) : entry;
            if (!event || typeof event !== 'object')
                continue;
            if (ingestEvent({ sessionId, event, origin: 'snapshot', at }))
                n += 1;
        }
        return n;
    }
    return { ingestEvent, ingestSnapshotRecords };
}
function createBaselineWriter({ now, baselines, keyOf, sessionSeen, progress }, { appendLine, maybeCompact }) {
    /**
     * 摄入 `session/follow` snapshot 帧的投影基线（整条会话日志的权威累计桶）。
     * 语义：基线与「seq 大于 baseline.seq 的采样」相加才是会话总量。
     */
    function ingestBaseline({ sessionId, projection, at, model, provider, } = {}) {
        if (typeof sessionId !== 'string' || !sessionId || !projection)
            return false;
        const values = projection.values ?? projection;
        const tokenUsage = values?.tokenUsage;
        if (!tokenUsage)
            return false;
        const seq = Number.isFinite(Number(projection.asOfSeq)) ? Number(projection.asOfSeq) : -1;
        const t = Number.isFinite(Number(at)) ? Number(at) : now();
        const buckets = normalizeUsage(tokenUsage);
        const prev = baselines.get(sessionId);
        if (prev && prev.seq > seq)
            return false;
        const key = keyOf(sessionId);
        const same = prev &&
            prev.seq === seq &&
            prev.buckets.cacheMiss === buckets.cacheMiss &&
            prev.buckets.cacheHit === buckets.cacheHit &&
            prev.buckets.cacheWrite === buckets.cacheWrite &&
            prev.buckets.reasoning === buckets.reasoning &&
            prev.buckets.output === buckets.output;
        // 内容与 seq 都没变的重复基线（重连重发）不再落盘：否则每重连一次就多一行，
        // 而 follow 集合只会增长，日志会被无意义地推大。
        if (same)
            return false;
        if (!appendLine({
            k: 'base',
            t,
            sid: sessionId,
            key,
            seq,
            model,
            provider,
            b: buckets,
        }))
            return false;
        baselines.set(sessionId, { sessionId, key, seq, t, model, provider, buckets });
        if (t > (sessionSeen.get(sessionId) ?? 0))
            sessionSeen.set(sessionId, t);
        progress.lastIngestAt = now();
        // 基线也要参与压缩判断：重连风暴会在每个会话上各追加一行基线，
        // 只靠 ingestEvent 触发压缩的话，这些行可能永远等不到一次压缩。
        maybeCompact();
        return true;
    }
    return ingestBaseline;
}
/**
 * 建立一个 token 账本。
 * @param {object} options
 * @param {string} options.file           JSONL 落盘路径
 * @param {(msg: string, err?: unknown) => void} [options.log]
 * @param {object} [options.priceTable]   价目表（`resolvePriceTable()` 的结果）
 * @param {(sessionId: string) => (string|undefined)} [options.resolveKey] 运行期 sessionId → 会话 key 解析
 * @param {number} [options.maxLines]     日志行数上限，超出即压缩重写
 * @param {() => number} [options.now]
 */
export function createTokenLedger(options = {}) {
    const state = createLedgerState(options);
    const { file, log, priceTable, maxLines, now, baselines, samples, retryAxis, sessionKeys, evicted, sessionSeen, progress, keyOf, evictionCovered, } = state;
    const { appendLine, compact } = createJournal(state);
    const writer = { appendLine, maybeCompact: createCompactionPolicy(state, compact) };
    const { ingestEvent, ingestSnapshotRecords } = createEventWriter(state, writer);
    const ingestBaseline = createBaselineWriter(state, writer);
    // A local acceptance ID survives journal replay. It is not a turn axis and
    // must never enter session totals or be generated during snapshot playback.
    function recordLiveBill(row) {
        const { projection } = state;
        if (!projection.enabled)
            return false;
        if (projection.pending.size >= maxLines) {
            log('Token 日汇总待写已达上限，本次未受理，请检查数据库');
            return false;
        }
        const id = 'bill:' + randomUUID();
        if (!appendLine({ k: 'bill', id, row }))
            return false;
        projection.unindexed.set(id, row);
        projection.enqueue(id);
        writer.maybeCompact();
        return true;
    }
    function stats() {
        return {
            file,
            journalLines: progress.journalLines,
            maxLines,
            droppedLines: progress.droppedLines,
            sessions: new Set([...baselines.keys(), ...sessionSeen.keys()]).size,
            baselines: baselines.size,
            samples: samples.size,
            pendingBills: state.projection.pending.size,
            readBlocked: progress.readBlocked,
            lastIngestAt: progress.lastIngestAt,
            lastCompactedAt: progress.lastCompactedAt,
            priceVersion: priceTable.version,
        };
    }
    /** 清空账本（控制台手动重置）。 */
    function reset() {
        if (progress.readBlocked)
            throw Error('Token 账本不可读取，不能重置');
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, '', { encoding: 'utf8', mode: 0o600 });
        }
        catch (error) {
            log('token 账本：重置失败', error.code);
            throw Error('Token 账本重置失败');
        }
        state.projection.clear();
        baselines.clear();
        samples.clear();
        retryAxis.clear();
        sessionKeys.clear();
        sessionSeen.clear();
        // 被淘汰采样汇总是「权威累计」的一部分：漏清它，控制台点完重置仍会报出旧花费，
        // 用户以为没清掉。更隐蔽的是 evictedDirty 若保持 true，下一次 maybeCompact() 会走
        // compact()，把内存里这份 **已经被删掉** 的 evicted 重新序列化回磁盘 ——
        // 「删除」的总额在下一个采样到来时原地复活，而且文件被写坏成"重置前的量"。
        evicted.clear();
        progress.evictedDirty = false;
        progress.droppedLines = 0;
        progress.lastCompactedAt = 0;
        progress.journalLines = 0;
        progress.lastIngestAt = 0;
        progress.needsNewline = false;
    }
    loadLedger(state);
    state.projection.replay();
    return {
        ingestEvent,
        recordLiveBill,
        ingestBaseline,
        ingestSnapshotRecords,
        ...createReports({
            baselines,
            samples,
            evicted,
            sessionSeen,
            now,
            priceTable,
            evictionCovered,
            keyOf,
        }),
        stats,
        reset,
        compact,
        hasSession: (sid) => baselines.has(sid) || sessionSeen.has(sid),
        file,
    };
}
