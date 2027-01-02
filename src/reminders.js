function isRecord(raw) {
    return raw !== null && typeof raw === 'object';
}
/**
 * 持久化每日闹钟与定时提醒调度引擎 (src/reminders.js)
 *
 * - 全量落盘保存至独立数据目录 `state/reminders.json`（跨会话瘦身 / 重置 / 重启均不丢失）；
 * - 按北京时间 (UTC+8) 校验触发窗口，本地 0-Token 定时器每 30 秒检查一次；
 * - 支持 daily（每天）、weekdays（周一至周五工作日）与 once（单次，触发后自动停用）。
 */
import { fallbackChannel } from './runtime-error-telemetry.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SENSITIVE_RE } from './sensitive.js';
const BJ_OFFSET_MS = 8 * 60 * 60 * 1000;
const SCHEDULE_TYPES = new Set(['daily', 'weekdays', 'once']);
const MAX_PER_SESSION = 20;
const MAX_GLOBAL = 100;
const TRIGGER_GRACE_MINUTES = 5;
export function normalizeReminderKey(raw) {
    const s = String(raw ?? '').trim();
    const qqMatch = /^(?:qq:)?(group|private):(\d{1,20})$/i.exec(s);
    if (qqMatch) {
        const id = Number(qqMatch[2]);
        if (!Number.isSafeInteger(id) || id <= 0)
            return null;
        return `${qqMatch[1].toLowerCase()}:${id}`;
    }
    const wxMatch = /^wechat:(group|private):(\d{1,20})$/i.exec(s);
    if (wxMatch) {
        const id = Number(wxMatch[2]);
        if (!Number.isSafeInteger(id) || id <= 0)
            return null;
        return `wechat:${wxMatch[1].toLowerCase()}:${id}`;
    }
    return null;
}
export function normalizeReminderTime(raw) {
    const m = /^(\d{1,2})\s*[:：]\s*(\d{2})$/.exec(String(raw ?? '').trim());
    if (!m)
        return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (!Number.isInteger(h) || h < 0 || h > 23 || !Number.isInteger(min) || min < 0 || min > 59)
        return null;
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}
export function normalizeReminderDate(raw) {
    const s = String(raw ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s))
        return null;
    const [y = NaN, mo = NaN, d = NaN] = s.split('-').map(Number);
    const chk = new Date(Date.UTC(y, mo - 1, d));
    if (chk.getUTCFullYear() !== y || chk.getUTCMonth() + 1 !== mo || chk.getUTCDate() !== d)
        return null;
    return s;
}
export function getBeijingDateTimeParts(nowMs = Date.now()) {
    const ms = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    const d = new Date(ms + BJ_OFFSET_MS);
    const year = d.getUTCFullYear();
    const month = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    const hour = d.getUTCHours();
    const minute = d.getUTCMinutes();
    return {
        dateStr: `${year}-${month}-${day}`,
        hhmm: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
        minutesOfDay: hour * 60 + minute,
        weekday: d.getUTCDay(),
    };
}
function timeToMinutes(hhmm) {
    const parts = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ''));
    if (!parts)
        return -1;
    return Number(parts[1]) * 60 + Number(parts[2]);
}
function sanitizeReminderItem(raw) {
    if (!isRecord(raw))
        return null;
    const id = String(raw.id || '').trim();
    const key = normalizeReminderKey(raw.key);
    const scheduleType = SCHEDULE_TYPES.has(String(raw.scheduleType || '').trim())
        ? String(raw.scheduleType).trim()
        : 'daily';
    const time = normalizeReminderTime(raw.time);
    const message = String(raw.message || '')
        .trim()
        .slice(0, 200);
    if (!id || !key || !time || !message)
        return null;
    const date = scheduleType === 'once' ? normalizeReminderDate(raw.date) : null;
    if (scheduleType === 'once' && !date)
        return null;
    return {
        id,
        key,
        scheduleType,
        time,
        date,
        message,
        speakVoice: Boolean(raw.speakVoice),
        enabled: raw.enabled !== false,
        createdBy: String(raw.createdBy || 'console').slice(0, 24),
        createdAt: Number(raw.createdAt) || Date.now(),
        lastTriggeredDate: raw.lastTriggeredDate ? String(raw.lastTriggeredDate) : '',
        lastTriggeredAt: Number(raw.lastTriggeredAt) || 0,
        triggerCount: Math.max(0, Number(raw.triggerCount) || 0),
    };
}
function dateStrToBeijingMinuteEndMs(dateStr, targetMinutes) {
    const [y, mo, d] = String(dateStr || '')
        .split('-')
        .map(Number);
    if (!y || !mo || !d || targetMinutes < 0)
        return -1;
    return Date.UTC(y, mo - 1, d, 0, targetMinutes, 0, 0) - BJ_OFFSET_MS + 59_999;
}
/**
 * 纯函数：按北京时间判定当前时刻应触发的提醒列表，返回 `{ dueItems, nextItems }`。
 */
export function evaluateDueReminders(items = [], nowMs = Date.now()) {
    const ts = Number(nowMs) || Date.now();
    const bj = getBeijingDateTimeParts(ts);
    const crossMidnight = bj.minutesOfDay < TRIGGER_GRACE_MINUTES;
    const prevBj = crossMidnight ? getBeijingDateTimeParts(ts - 86_400_000) : null;
    const dueItems = [];
    const nextItems = [];
    for (const item of items) {
        if (!item || item.enabled !== true) {
            if (item)
                nextItems.push(item);
            continue;
        }
        const targetMinutes = timeToMinutes(item.time);
        const createdAt = Number(item.createdAt) || 0;
        let hitDateStr = '';
        // 1) 当天窗口检查（若闹钟是在当天设定分钟结束之后才新建的，如 08:03 新建每天 08:00，跳过当天等待下一周期）
        if (item.lastTriggeredDate !== bj.dateStr &&
            !(item.scheduleType === 'weekdays' && (bj.weekday === 0 || bj.weekday === 6)) &&
            !(item.scheduleType === 'once' && item.date !== bj.dateStr)) {
            const deltaToday = bj.minutesOfDay - targetMinutes;
            const todayEndMs = dateStrToBeijingMinuteEndMs(bj.dateStr, targetMinutes);
            if (targetMinutes >= 0 &&
                deltaToday >= 0 &&
                deltaToday <= TRIGGER_GRACE_MINUTES &&
                !(createdAt > 0 && todayEndMs > 0 && createdAt > todayEndMs)) {
                hitDateStr = bj.dateStr;
            }
        }
        // 2) 跨零点（23:55~23:59 -> 00:00~00:04）容错窗口补检：按昨天日期与星期判定
        if (!hitDateStr &&
            prevBj &&
            item.lastTriggeredDate !== prevBj.dateStr &&
            !(item.scheduleType === 'weekdays' && (prevBj.weekday === 0 || prevBj.weekday === 6)) &&
            !(item.scheduleType === 'once' && item.date !== prevBj.dateStr)) {
            const deltaPrev = bj.minutesOfDay + 1440 - targetMinutes;
            const prevEndMs = dateStrToBeijingMinuteEndMs(prevBj.dateStr, targetMinutes);
            if (targetMinutes >= 0 &&
                deltaPrev >= 0 &&
                deltaPrev <= TRIGGER_GRACE_MINUTES &&
                !(createdAt > 0 && prevEndMs > 0 && createdAt > prevEndMs)) {
                hitDateStr = prevBj.dateStr;
            }
        }
        if (hitDateStr) {
            const updated = {
                ...item,
                lastTriggeredDate: hitDateStr,
                lastTriggeredAt: ts,
                triggerCount: (Number(item.triggerCount) || 0) + 1,
                enabled: item.scheduleType === 'once' ? false : true,
            };
            dueItems.push({ ...updated });
            nextItems.push(updated);
        }
        else {
            nextItems.push(item);
        }
    }
    return { dueItems, nextItems };
}
function createReminderStorage({ filePath, log = () => { }, } = {}) {
    let items = [];
    let loaded = false;
    let writable = true;
    let pendingFlush = false;
    const inFlight = new Set();
    const pendingFlushKeys = new Set();
    function load() {
        if (loaded)
            return;
        loaded = true;
        if (!filePath)
            return;
        try {
            const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
            if (!raw.trim()) {
                items = [];
                return;
            }
            const parsed = JSON.parse(raw);
            const list = Array.isArray(parsed?.items)
                ? parsed.items
                : Array.isArray(parsed)
                    ? parsed
                    : [];
            items = list.map(sanitizeReminderItem).filter((item) => item !== null);
        }
        catch (err) {
            items = [];
            if (err.code === 'ENOENT')
                return;
            writable = false;
            log(`⚠️ 定时提醒文件读取失败（已降级为只读不覆盖）：${err instanceof Error ? err.message : String(err)}`);
        }
    }
    function saveItems(nextItems, deferBusy = false) {
        if (!filePath)
            return { ok: true };
        if (!writable)
            return { ok: false, error: '定时提醒存储处于只读保护状态，无法持久化写入' };
        const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
        try {
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            fs.writeFileSync(tmp, JSON.stringify({ items: nextItems }, null, 2), 'utf8');
            for (let attempt = 0; attempt < 3; attempt++) {
                try {
                    fs.renameSync(tmp, filePath);
                    return { ok: true };
                }
                catch (renameErr) {
                    const code = String(isRecord(renameErr) ? renameErr.code || '' : '');
                    if (attempt < 2 && (code === 'EPERM' || code === 'EBUSY')) {
                        if (deferBusy)
                            return { ok: false, busy: true, error: '定时提醒文件被占用' };
                        const end = Date.now() + 25 * (attempt + 1);
                        while (Date.now() < end) { }
                        continue;
                    }
                    throw renameErr;
                }
            }
            return { ok: true };
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            log(`⚠️ 定时提醒文件保存失败：${msg}`);
            return { ok: false, error: `定时提醒写入磁盘失败：${msg}` };
        }
        finally {
            try {
                if (fs.existsSync(tmp))
                    fs.unlinkSync(tmp);
            }
            catch (cause) {
                fallbackChannel.publish('reminders:cleanup:saveItems.unlinkSync', cause);
            }
        }
    }
    function clearPendingFlushState() {
        pendingFlush = false;
        for (const k of pendingFlushKeys)
            inFlight.delete(k);
        pendingFlushKeys.clear();
    }
    function flushPending() {
        load();
        if (!pendingFlush)
            return { ok: true, flushed: false };
        if (!writable)
            return { ok: false, error: '定时提醒存储处于只读保护状态，暂无法补偿刷盘' };
        const saveRes = saveItems(items);
        if (!saveRes.ok)
            return saveRes;
        clearPendingFlushState();
        return { ok: true, flushed: true };
    }
    return {
        load,
        get pendingFlush() {
            return pendingFlush;
        },
        set pendingFlush(value) {
            pendingFlush = value;
        },
        flushPending,
        get items() {
            return items;
        },
        set items(value) {
            items = value;
        },
        saveItems,
        clearPendingFlushState,
        inFlight,
        pendingFlushKeys,
        get writable() {
            return writable;
        },
        set writable(value) {
            writable = value;
        },
    };
}
function createReminderEditor(store) {
    const { load, flushPending, saveItems, clearPendingFlushState } = store;
    function list({ key = '' } = {}) {
        load();
        if (store.pendingFlush)
            flushPending();
        const rawKey = String(key ?? '').trim();
        if (!rawKey) {
            return [...store.items]
                .map((x) => ({ ...x }))
                .sort((a, b) => a.time.localeCompare(b.time) || a.createdAt - b.createdAt);
        }
        const filterKey = normalizeReminderKey(rawKey);
        if (!filterKey)
            return [];
        return store.items
            .filter((x) => x.key === filterKey)
            .map((x) => ({ ...x }))
            .sort((a, b) => a.time.localeCompare(b.time) || a.createdAt - b.createdAt);
    }
    function add({ key = '', scheduleType = 'daily', time = '', date = '', message = '', speakVoice = false, createdBy = 'console', nowMs = Date.now(), } = {}, deferBusy = false) {
        load();
        const canonicalKey = normalizeReminderKey(key);
        if (!canonicalKey)
            return { ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' };
        const cleanType = String(scheduleType || 'daily').trim();
        if (!SCHEDULE_TYPES.has(cleanType)) {
            return { ok: false, error: 'scheduleType 仅支持 daily（每天）/ weekdays（工作日）/ once（单次）' };
        }
        const cleanTime = normalizeReminderTime(time);
        if (!cleanTime) {
            return { ok: false, error: 'time 格式应为 HH:MM（如 07:30 或 21:00）' };
        }
        const cleanMsg = String(message ?? '').trim();
        if (!cleanMsg)
            return { ok: false, error: '提醒内容不能为空' };
        if (cleanMsg.length > 200)
            return { ok: false, error: '提醒内容不能超过 200 字' };
        if (SENSITIVE_RE.test(cleanMsg)) {
            return { ok: false, error: '安全拦截：提醒内容包含疑似敏感凭据' };
        }
        let cleanDate = null;
        if (cleanType === 'once') {
            if (String(date || '').trim()) {
                cleanDate = normalizeReminderDate(date);
                if (!cleanDate)
                    return { ok: false, error: '单次日期格式应为 YYYY-MM-DD' };
            }
            else {
                const bj = getBeijingDateTimeParts(nowMs);
                const targetMin = timeToMinutes(cleanTime);
                cleanDate =
                    targetMin > bj.minutesOfDay
                        ? bj.dateStr
                        : getBeijingDateTimeParts(Number(nowMs) + 24 * 60 * 60 * 1000).dateStr;
            }
        }
        if (store.items.length >= MAX_GLOBAL) {
            return { ok: false, error: `全站定时提醒数量已达上限 (${MAX_GLOBAL})，请先清理闲置闹钟` };
        }
        const perSessCount = store.items.filter((x) => x.key === canonicalKey).length;
        if (perSessCount >= MAX_PER_SESSION) {
            return { ok: false, error: `当前会话定时提醒已达上限 (${MAX_PER_SESSION} 条)` };
        }
        const entry = {
            id: `rem_${crypto.randomBytes(4).toString('hex')}`,
            key: canonicalKey,
            scheduleType: cleanType,
            time: cleanTime,
            date: cleanDate,
            message: cleanMsg,
            speakVoice: Boolean(speakVoice),
            enabled: true,
            createdBy: String(createdBy || 'console').slice(0, 24),
            createdAt: Number(nowMs) || Date.now(),
            lastTriggeredDate: '',
            lastTriggeredAt: 0,
            triggerCount: 0,
        };
        const nextItems = [...store.items, entry];
        const saveRes = saveItems(nextItems, deferBusy);
        if (!saveRes.ok) {
            return { ...saveRes, status: 500 };
        }
        store.items = nextItems;
        clearPendingFlushState();
        return { ok: true, reminder: { ...entry } };
    }
    return { list, add };
}
// Recover at most the latest elapsed Beijing occurrence. Never backfill a
// reminder created after its scheduled minute, or a previously acknowledged day.
function latestOccurrence(item, now) {
    const minutes = timeToMinutes(item.time);
    const today = getBeijingDateTimeParts(now);
    let date = item.date;
    if (item.scheduleType !== 'once') {
        let day = now - (today.minutesOfDay < minutes ? 86400_000 : 0);
        let parts = getBeijingDateTimeParts(day);
        if (item.scheduleType === 'weekdays') {
            if (parts.weekday === 0)
                day -= 2 * 86400_000;
            if (parts.weekday === 6)
                day -= 86400_000;
            parts = getBeijingDateTimeParts(day);
        }
        date = parts.dateStr;
    }
    if (!date || date <= item.lastTriggeredDate || !item.enabled)
        return 0;
    const end = dateStrToBeijingMinuteEndMs(date, minutes);
    return item.createdAt <= end ? end - 59_999 : 0;
}
function createReminderActions(store) {
    const { load, saveItems, clearPendingFlushState, flushPending, inFlight } = store;
    const missed = new Map();
    function recoverOccurrence(id, nowMs, graceMs) {
        // The startup audit calls list() once before registering missed occurrences.
        const item = store.items.find(r => r.id === id);
        const at = item ? latestOccurrence(item, nowMs) : 0;
        missed.delete(id);
        if (at > 0 && at <= nowMs && nowMs - at <= graceMs)
            missed.set(id, { at, expires: at + graceMs });
        return at;
    }
    function appendMissed(due, now) {
        for (const [id, entry] of missed) {
            const item = store.items.find(r => r.id === id);
            if (!item || now > entry.expires || latestOccurrence(item, now) !== entry.at) {
                missed.delete(id);
                continue;
            }
            if (!due.some(r => r.id === id)) {
                due.push({ ...item, lastTriggeredDate: getBeijingDateTimeParts(entry.at).dateStr });
            }
        }
    }
    function get(id) {
        load();
        const hit = store.items.find((x) => x.id === String(id || '').trim());
        return hit ? { ...hit } : null;
    }
    function toggle(id, enabled, deferBusy = false) {
        load();
        const targetId = String(id || '').trim();
        const idx = store.items.findIndex((x) => x.id === targetId);
        if (idx < 0)
            return { ok: false, status: 404, error: '未找到该定时提醒' };
        const nextEnabled = typeof enabled === 'boolean' ? enabled : !store.items[idx].enabled;
        const updated = { ...store.items[idx], enabled: nextEnabled };
        const nextItems = store.items.map((x, i) => (i === idx ? updated : x));
        const saveRes = saveItems(nextItems, deferBusy);
        if (!saveRes.ok) {
            return { ...saveRes, status: 500 };
        }
        store.items = nextItems;
        clearPendingFlushState();
        missed.delete(targetId);
        return { ok: true, reminder: { ...updated } };
    }
    function remove(id, { key = '' } = {}, deferBusy = false) {
        load();
        const targetId = String(id || '').trim();
        const idx = store.items.findIndex((x) => x.id === targetId);
        if (idx < 0)
            return { ok: false, status: 404, error: '未找到该定时提醒' };
        if (key) {
            const canonical = normalizeReminderKey(key);
            if (!canonical || store.items[idx].key !== canonical) {
                return { ok: false, status: 404, error: '无权删除其他会话的定时提醒' };
            }
        }
        const removed = { ...store.items[idx] };
        const nextItems = store.items.filter((_, i) => i !== idx);
        const saveRes = saveItems(nextItems, deferBusy);
        if (!saveRes.ok) {
            return { ...saveRes, status: 500 };
        }
        store.items = nextItems;
        clearPendingFlushState();
        return { ok: true, removed };
    }
    /**
     * 第一阶段领取：筛出到点且尚未被并发占用的提醒，但不提前写触发记录或停用单次提醒。
     */
    function claimDue(nowMs = Date.now()) {
        load();
        if (store.pendingFlush)
            flushPending();
        if (!store.items.length)
            return [];
        const { dueItems } = evaluateDueReminders(store.items, nowMs);
        appendMissed(dueItems, nowMs);
        const claimed = [];
        for (const due of dueItems) {
            const scheduledDate = String(due.lastTriggeredDate || getBeijingDateTimeParts(nowMs).dateStr);
            const occurrenceKey = `${due.id}@${scheduledDate} ${due.time}`;
            if (inFlight.has(occurrenceKey))
                continue;
            inFlight.add(occurrenceKey);
            const raw = store.items.find((x) => x.id === due.id);
            if (!raw) {
                inFlight.delete(occurrenceKey);
                continue;
            }
            claimed.push({
                ...raw,
                _claim: { id: raw.id, scheduledDate, occurrenceKey },
            });
        }
        return claimed;
    }
    return { get, toggle, remove, claimDue, recoverOccurrence };
}
/**
 * 创建持久化定时提醒存储引擎。
 * @param {{ filePath: string, log?: Function }} opts
 */
export function createReminderStore(options = {}) {
    const store = createReminderStorage(options);
    const reminderEditor = createReminderEditor(store);
    const reminderActions = createReminderActions(store);
    const { load, inFlight, saveItems, pendingFlushKeys, flushPending } = store;
    const { list, add } = reminderEditor;
    const { get, toggle, remove, claimDue } = reminderActions;
    /**
     * 第二阶段确认：投递已被接收后再写触发次数、当日已触发标记并停用单次提醒。
     * 注意：若磁盘保存失败，仍必须更新内存态并保留 inFlight 防重入锁，避免 5 分钟内每 30 秒连发轰炸 10 次！
     */
    function ackDue(claimOrId, nowMs = Date.now()) {
        load();
        const isObj = claimOrId && typeof claimOrId === 'object';
        const id = String(isObj ? claimOrId.id : claimOrId || '').trim();
        const bj = getBeijingDateTimeParts(nowMs);
        const scheduledDate = String(isObj && claimOrId.scheduledDate ? claimOrId.scheduledDate : bj.dateStr);
        const occurrenceKey = isObj && claimOrId.occurrenceKey ? String(claimOrId.occurrenceKey) : '';
        const idx = store.items.findIndex((x) => x.id === id);
        if (idx < 0) {
            if (occurrenceKey)
                inFlight.delete(occurrenceKey);
            return { ok: false, error: '提醒已不存在' };
        }
        const cur = store.items[idx];
        if (cur.lastTriggeredDate === scheduledDate) {
            if (occurrenceKey)
                inFlight.delete(occurrenceKey);
            return { ok: true, duplicate: true, reminder: { ...cur } };
        }
        const updated = {
            ...cur,
            lastTriggeredDate: scheduledDate,
            lastTriggeredAt: Number(nowMs) || Date.now(),
            triggerCount: (Number(cur.triggerCount) || 0) + 1,
            enabled: cur.scheduleType === 'once' ? false : cur.enabled,
        };
        const nextItems = store.items.map((x, i) => (i === idx ? updated : x));
        store.items = nextItems;
        const saveRes = saveItems(nextItems);
        if (!saveRes.ok) {
            store.pendingFlush = true;
            if (occurrenceKey)
                pendingFlushKeys.add(occurrenceKey);
            return {
                ok: false,
                status: 500,
                error: saveRes.error || '确认定时提醒持久化失败',
                reminder: { ...updated },
            };
        }
        if (store.pendingFlush) {
            store.pendingFlush = false;
            for (const k of pendingFlushKeys)
                inFlight.delete(k);
            pendingFlushKeys.clear();
        }
        if (occurrenceKey)
            inFlight.delete(occurrenceKey);
        return { ok: true, reminder: { ...updated } };
    }
    /**
     * 释放未成功投递的领取锁，使该提醒可在下次轮询（容错窗口内）继续重试。
     */
    function releaseDue(claimOrKey) {
        const occurrenceKey = claimOrKey && typeof claimOrKey === 'object'
            ? String(claimOrKey.occurrenceKey || '')
            : String(claimOrKey || '');
        if (occurrenceKey)
            inFlight.delete(occurrenceKey);
    }
    function pollDue(nowMs = Date.now()) {
        load();
        if (store.pendingFlush)
            flushPending();
        if (!store.items.length)
            return [];
        const { dueItems, nextItems } = evaluateDueReminders(store.items, nowMs);
        if (dueItems.length > 0) {
            const saveRes = saveItems(nextItems);
            if (!saveRes.ok)
                return [];
            store.items = nextItems;
        }
        return dueItems;
    }
    return {
        list,
        add,
        get,
        toggle,
        remove,
        claimDue,
        recoverOccurrence: reminderActions.recoverOccurrence,
        ackDue,
        releaseDue,
        pollDue,
        flushPending,
        get hasPendingFlush() {
            return store.pendingFlush;
        },
        get writable() {
            load();
            return store.writable;
        },
    };
}
/**
 * 协调一轮到点闹钟的领取、投递确认与释放，明确区分：
 * - queued_in_bridge（仅桥接暂存，不 ackDue）
 * - accepted_by_engine / sent_to_qq（确已交办或送达，执行 ackDue 并持久化）
 */
export async function dispatchDueReminders({ store, deliverFn, nowMs = Date.now(), log = () => { }, }) {
    const dueList = store.claimDue(nowMs);
    const outcomes = [];
    for (const rem of dueList) {
        let acked = false;
        let deliveryState = 'deferred_retry';
        try {
            const fresh = store.get(rem.id);
            if (!fresh || !fresh.enabled) {
                outcomes.push({ id: rem.id, acked: false, deliveryState: 'skipped' });
                continue;
            }
            const res = await deliverFn(fresh);
            if (res?.queued || res?.retried || res?.deliveryState === 'queued_in_bridge') {
                deliveryState = 'queued_in_bridge';
            }
            else if (res?.skipped) {
                deliveryState = 'skipped';
            }
            else if (res?.ok === true && !res.queued && !res.skipped && !res.retried) {
                deliveryState = res.deliveryState || 'accepted_by_engine';
                const ackRes = store.ackDue(rem._claim, nowMs);
                acked = true;
                outcomes.push({
                    id: rem.id,
                    acked: ackRes?.ok === true,
                    pendingFlush: !ackRes?.ok,
                    deliveryState,
                });
                continue;
            }
            outcomes.push({ id: rem.id, acked: false, deliveryState });
        }
        catch (err) {
            log(`[reminder] 调度异常 (${rem.key} ${rem.time}): ${err instanceof Error ? err.message : String(err)}`);
            outcomes.push({
                id: rem.id,
                acked: false,
                deliveryState: 'error',
                error: err instanceof Error ? err.message : String(err),
            });
        }
        finally {
            if (!acked)
                store.releaseDue(rem._claim);
        }
    }
    return outcomes;
}
