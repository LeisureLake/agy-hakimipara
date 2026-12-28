import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { classifyDouyinConversationId, extractDouyinSecUid } from '../douyin-cdp.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { DEFAULT_DOUYIN_CONFIG, normalizeDouyinConfig, getBeijingDateParts, isWithinBeijingWindow, cleanShortText, } from './douyin-policy.js';
function createEmptyLedger(dateStr = getBeijingDateParts().dateStr) {
    return {
        dateStr,
        forwards: 0,
        sparks: 0,
        sparkedFriends: [],
        replies: 0,
        comments: 0,
        commentedVideoIds: [],
        pausedReason: '',
        records: [],
    };
}
function normalizeFriendBindings(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return {};
    const out = {};
    for (const [k, v] of Object.entries(raw).slice(0, 40)) {
        const key = cleanShortText(k, 60);
        if (!key || !v || typeof v !== 'object')
            continue;
        out[key] = {
            secUid: extractDouyinSecUid(v.secUid),
            currentName: cleanShortText(v.currentName, 40),
            conversationId: cleanShortText(v.conversationId, 80),
            convType: classifyDouyinConversationId(v.conversationId) || (v.convType === 'group' ? 'group' : v.convType === 'private' ? 'private' : ''),
            updatedAt: Number(v.updatedAt) || 0,
        };
    }
    return out;
}
function normalizeLedger(rawLedger) {
    const def = createEmptyLedger();
    if (!rawLedger || typeof rawLedger !== 'object')
        return def;
    return {
        dateStr: String(rawLedger.dateStr || def.dateStr),
        forwards: Math.max(0, Math.round(Number(rawLedger.forwards) || 0)),
        sparks: Math.max(0, Math.round(Number(rawLedger.sparks) || 0)),
        sparkedFriends: Array.isArray(rawLedger.sparkedFriends)
            ? rawLedger.sparkedFriends
                .map((x) => cleanShortText(x, 40))
                .filter(Boolean)
                .slice(0, 50)
            : [],
        replies: Math.max(0, Math.round(Number(rawLedger.replies) || 0)),
        comments: Math.max(0, Math.round(Number(rawLedger.comments) || 0)),
        commentedVideoIds: Array.isArray(rawLedger.commentedVideoIds)
            ? rawLedger.commentedVideoIds
                .map((x) => String(x || '').trim())
                .filter(Boolean)
                .slice(-500)
            : [],
        pausedReason: cleanShortText(rawLedger.pausedReason, 200),
        records: Array.isArray(rawLedger.records) ? rawLedger.records.slice(0, 60) : [],
    };
}
function openWatchState(stateDir) {
    const storePath = path.join(stateDir, 'douyin-state.json');
    const reportsDir = path.join(stateDir, 'douyin-reports');
    let state = {
        history: [], // { id, ts, dateStr, url, title, author, topic, signal, comment, danmaku }
        interests: [], // { topic, score, count, lastSeenAt }
        lastReportDate: '',
        lastReportPath: '',
        repliedFingerprints: [],
        friendBindings: {}, // { [whitelistKey]: { secUid, currentName, conversationId, convType, updatedAt } }
        imMouseDownFixMigrated: true,
        ledger: createEmptyLedger(),
    };
    function loadState() {
        try {
            if (fs.existsSync(storePath)) {
                const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
                if (parsed && typeof parsed === 'object') {
                    const hadMouseDownMigration = Boolean(parsed.imMouseDownFixMigrated);
                    state = {
                        history: Array.isArray(parsed.history) ? parsed.history.slice(0, 300) : [],
                        interests: Array.isArray(parsed.interests) ? parsed.interests.slice(0, 80) : [],
                        lastReportDate: String(parsed.lastReportDate || ''),
                        lastReportPath: String(parsed.lastReportPath || ''),
                        repliedFingerprints: Array.isArray(parsed.repliedFingerprints)
                            ? parsed.repliedFingerprints
                                .map((x) => String(x || '').trim())
                                .filter(Boolean)
                                .slice(-300)
                            : [],
                        friendBindings: normalizeFriendBindings(parsed.friendBindings),
                        imMouseDownFixMigrated: true,
                        ledger: normalizeLedger(parsed.ledger),
                    };
                    if (!hadMouseDownMigration && /^打开后会话标题核验不一致/.test(state.ledger.pausedReason || '')) {
                        state.ledger.pausedReason = '';
                        saveState();
                    }
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('douyin-watch:write:loadState.saveState', cause);
        }
    }
    function ensureLedgerToday(nowMs = Date.now()) {
        const { dateStr } = getBeijingDateParts(nowMs);
        if (!state.ledger || typeof state.ledger !== 'object') {
            state.ledger = createEmptyLedger(dateStr);
        }
        if (state.ledger.dateStr !== dateStr) {
            const keepVideoIds = Array.isArray(state.ledger.commentedVideoIds) ? state.ledger.commentedVideoIds.slice(-500) : [];
            const keepPaused = cleanShortText(state.ledger.pausedReason, 200);
            const keepRecords = Array.isArray(state.ledger.records) ? state.ledger.records.slice(0, 60) : [];
            state.ledger = {
                ...createEmptyLedger(dateStr),
                commentedVideoIds: keepVideoIds,
                pausedReason: keepPaused,
                records: keepRecords,
            };
            saveState();
        }
        return state.ledger;
    }
    function pushLedgerRecord(entry) {
        state.ledger.records.unshift({ ts: Date.now(), ...entry });
        if (state.ledger.records.length > 60) {
            state.ledger.records = state.ledger.records.slice(0, 60);
        }
    }
    function getLedgerSummary(nowMs = Date.now()) {
        const l = ensureLedgerToday(nowMs);
        return {
            dateStr: l.dateStr,
            forwards: l.forwards,
            sparks: l.sparks,
            sparkedFriends: [...l.sparkedFriends],
            replies: l.replies,
            comments: l.comments,
            commentedCount: l.commentedVideoIds.length,
            pausedReason: l.pausedReason,
            records: l.records.slice(0, 20),
        };
    }
    function saveState() {
        const tmp = `${storePath}.${process.pid}.tmp`;
        try {
            fs.mkdirSync(path.dirname(storePath), { recursive: true });
            fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
            fs.renameSync(tmp, storePath);
        }
        catch (cause) {
            // 保留上次成功持久化文件，不向上抛出
            fallbackChannel.publish('douyin-watch:write:saveState.mkdirSync', cause);
        }
        finally {
            try {
                if (fs.existsSync(tmp))
                    fs.unlinkSync(tmp);
            }
            catch (cause) {
                fallbackChannel.publish('douyin-watch:cleanup:saveState.unlinkSync', cause);
            }
        }
    }
    loadState();
    return { state, reportsDir, ensureLedgerToday, pushLedgerRecord, getLedgerSummary, saveState };
}
function createObservationHistory({ state, saveState, reportsDir }, getRoleName) {
    function recordObservation({ url = '', title = '', author = '', danmaku = [], topic = '', signal = 'neutral', comment = '', nowMs = Date.now(), } = {}) {
        const cleanUrl = cleanShortText(url, 300);
        const cleanTitle = cleanShortText(title, 160);
        const cleanAuthor = cleanShortText(author, 60);
        const cleanTopic = cleanShortText(topic, 40);
        const cleanComment = cleanShortText(comment, 180);
        const validSignal = ['like', 'dislike', 'neutral'].includes(signal) ? signal : 'neutral';
        if (!cleanUrl && !cleanTitle)
            return null;
        const { dateStr } = getBeijingDateParts(nowMs);
        const entry = {
            id: `dy_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
            ts: nowMs,
            dateStr,
            url: cleanUrl,
            title: cleanTitle || '(无标题视频)',
            author: cleanAuthor,
            topic: cleanTopic,
            signal: validSignal,
            comment: cleanComment,
            danmaku: Array.isArray(danmaku)
                ? danmaku
                    .slice(0, 6)
                    .map((d) => cleanShortText(d, 50))
                    .filter(Boolean)
                : [],
        };
        state.history.unshift(entry);
        if (state.history.length > 300)
            state.history = state.history.slice(0, 300);
        if (cleanTopic && !SENSITIVE_RE.test(cleanTopic)) {
            const idx = state.interests.findIndex((it) => it.topic.toLowerCase() === cleanTopic.toLowerCase());
            const delta = validSignal === 'like' ? 2 : validSignal === 'dislike' ? -1 : 1;
            if (idx >= 0) {
                state.interests[idx] = {
                    ...state.interests[idx],
                    score: Math.max(-5, Math.min(50, (Number(state.interests[idx].score) || 0) + delta)),
                    count: (Number(state.interests[idx].count) || 0) + 1,
                    lastSeenAt: nowMs,
                };
            }
            else {
                state.interests.push({
                    topic: cleanTopic,
                    score: Math.max(0, delta),
                    count: 1,
                    lastSeenAt: nowMs,
                });
            }
            state.interests.sort((a, b) => b.score - a.score || b.lastSeenAt - a.lastSeenAt);
            if (state.interests.length > 60)
                state.interests = state.interests.slice(0, 60);
        }
        saveState();
        return entry;
    }
    function generateDailyReport(targetDate = '', nowMs = Date.now(), options = {}) {
        const rawDate = String(targetDate || '').trim();
        if (rawDate && !/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
            const err = new Error('日期格式无效，必须为 YYYY-MM-DD');
            err.statusCode = 400;
            throw err;
        }
        const dateStr = rawDate || getBeijingDateParts(nowMs).dateStr;
        const rows = state.history.filter((h) => h.dateStr === dateStr).reverse();
        const lines = [
            `# ${getRoleName()} 刷抖音观看日报 (${dateStr})`,
            '',
            `- 实际记录观看：${rows.length} 条`,
            `- 当前累计兴趣标签：${state.interests
                .slice(0, 10)
                .map((i) => `${i.topic}(${i.score})`)
                .join('、') || '暂无'}`,
            '',
            '## 今日观看清单',
            '',
        ];
        if (!rows.length) {
            lines.push('今天还没有在专用浏览器里看过完整的抖音视频记录。');
        }
        else {
            rows.forEach((r, idx) => {
                const sigLabel = r.signal === 'like' ? '喜欢' : r.signal === 'dislike' ? '划走' : '路过';
                const tStr = new Date(r.ts).toLocaleTimeString('zh-CN', { hour12: false });
                lines.push(`${idx + 1}. **[${sigLabel}] ${r.title}**${r.author ? ` · 作者：${r.author}` : ''} (${tStr})`);
                if (r.url)
                    lines.push(`   - 链接：${r.url}`);
                if (r.comment)
                    lines.push(`   - 感想：${r.comment}`);
                if (r.danmaku?.length)
                    lines.push(`   - 热评/弹幕：${r.danmaku.slice(0, 3).join(' / ')}`);
            });
        }
        const markdown = lines.join('\n');
        const persist = options?.persist !== false;
        let filePath = '';
        if (persist) {
            const baseReportsDir = path.resolve(reportsDir);
            filePath = path.resolve(baseReportsDir, `${path.basename(dateStr)}.md`);
            if (!filePath.startsWith(baseReportsDir + path.sep)) {
                const err = new Error('日报保存路径非法');
                err.statusCode = 400;
                throw err;
            }
            fs.mkdirSync(baseReportsDir, { recursive: true });
            fs.writeFileSync(filePath, markdown, 'utf8');
            state.lastReportDate = dateStr;
            state.lastReportPath = filePath;
            saveState();
        }
        return {
            ok: true,
            date: dateStr,
            count: rows.length,
            path: filePath,
            markdown,
        };
    }
    return { recordObservation, generateDailyReport };
}
export function createWatchSession({ stateDir = '', cdp, getConfig = () => DEFAULT_DOUYIN_CONFIG, getRoleName = () => '哈基米', decideFn = null, onShareToMemory = null, onIncomingChat = null, hasKnownTokenFragment = null, log = () => { }, } = {}) {
    const store = openWatchState(stateDir);
    const { state, getLedgerSummary } = store;
    const history = createObservationHistory(store, getRoleName);
    const runtime = {
        running: false,
        startedAt: 0,
        expiresAt: 0,
        lastStepAt: 0,
        stepsDone: 0,
        stopReason: '',
        pauseStatus: 'not_requested',
        lastError: '',
        lastDecision: null,
        lastStoryboardBase64: '',
        lastAudio: null,
        lastState: null,
    };
    const chatPoller = {
        running: false,
        busy: false,
        lastPollAt: 0,
        lastReplyAt: 0,
        lastReplyTo: '',
        lastError: '',
        unreadHits: 0,
        handledCount: 0,
    };
    const clock = { watchStartEpoch: 0, watchRevision: 0 };
    function getWatchStatus(nowMs = Date.now()) {
        const remainSec = runtime.running ? Math.max(0, Math.round((runtime.expiresAt - nowMs) / 1000)) : 0;
        return { running: runtime.running, remainSec, epoch: clock.watchRevision };
    }
    function getWatchSnapshot(nowMs = Date.now()) {
        const cfg = normalizeDouyinConfig(getConfig());
        const { remainSec } = getWatchStatus(nowMs);
        return {
            running: runtime.running,
            startedAt: runtime.startedAt,
            expiresAt: runtime.expiresAt,
            remainSec,
            stepsDone: runtime.stepsDone,
            stopReason: runtime.stopReason,
            pauseStatus: runtime.pauseStatus,
            lastError: runtime.lastError,
            lastStepAt: runtime.lastStepAt,
            lastDecision: runtime.lastDecision,
            lastStoryboardBase64: runtime.lastStoryboardBase64,
            lastAudio: runtime.lastAudio,
            lastState: runtime.lastState,
            withinBeijingWindow: isWithinBeijingWindow(cfg, nowMs),
            beijingTime: getBeijingDateParts(nowMs),
            interests: state.interests.slice(0, 20),
            history: state.history.slice(0, 30),
            friendBindings: { ...(state.friendBindings || {}) },
            ledger: getLedgerSummary(nowMs),
            chatPoller: { ...chatPoller },
            lastReportDate: state.lastReportDate,
            lastReportPath: state.lastReportPath,
        };
    }
    return {
        ...store,
        ...history,
        cdp,
        getConfig,
        getRoleName,
        decideFn,
        onShareToMemory,
        onIncomingChat,
        hasKnownTokenFragment,
        log,
        runtime,
        clock,
        chatPoller,
        getWatchStatus,
        getWatchSnapshot,
    };
}
