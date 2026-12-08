/**
 * 持久化每日闹钟与定时提醒调度引擎 (src/reminders.js)
 *
 * - 全量落盘保存至独立数据目录 `state/reminders.json`（跨会话瘦身 / 重置 / 重启均不丢失）；
 * - 按北京时间 (UTC+8) 校验触发窗口，本地 0-Token 定时器每 30 秒检查一次；
 * - 支持 daily（每天）、weekdays（周一至周五工作日）与 once（单次，触发后自动停用）。
 */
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
  const m = /^(group|private):(\d+)$/.exec(String(raw ?? '').trim());
  if (!m) return null;
  const id = Number(m[2]);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return `${m[1]}:${id}`;
}

export function normalizeReminderTime(raw) {
  const m = /^(\d{1,2})\s*[:：]\s*(\d{2})$/.exec(String(raw ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || h < 0 || h > 23 || !Number.isInteger(min) || min < 0 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export function normalizeReminderDate(raw) {
  const s = String(raw ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, mo, d] = s.split('-').map(Number);
  const chk = new Date(Date.UTC(y, mo - 1, d));
  if (chk.getUTCFullYear() !== y || chk.getUTCMonth() + 1 !== mo || chk.getUTCDate() !== d) return null;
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
  if (!parts) return -1;
  return Number(parts[1]) * 60 + Number(parts[2]);
}

function sanitizeReminderItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  const key = normalizeReminderKey(raw.key);
  const scheduleType = SCHEDULE_TYPES.has(String(raw.scheduleType || '').trim())
    ? String(raw.scheduleType).trim()
    : 'daily';
  const time = normalizeReminderTime(raw.time);
  const message = String(raw.message || '').trim().slice(0, 200);
  if (!id || !key || !time || !message) return null;
  const date = scheduleType === 'once' ? normalizeReminderDate(raw.date) : null;
  if (scheduleType === 'once' && !date) return null;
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

/**
 * 纯函数：按北京时间判定当前时刻应触发的提醒列表，返回 `{ dueItems, nextItems }`。
 */
export function evaluateDueReminders(items = [], nowMs = Date.now()) {
  const bj = getBeijingDateTimeParts(nowMs);
  const dueItems = [];
  const nextItems = [];

  for (const item of items) {
    if (!item || item.enabled !== true) {
      if (item) nextItems.push(item);
      continue;
    }
    if (item.lastTriggeredDate === bj.dateStr) {
      nextItems.push(item);
      continue;
    }
    if (item.scheduleType === 'weekdays' && (bj.weekday === 0 || bj.weekday === 6)) {
      nextItems.push(item);
      continue;
    }
    if (item.scheduleType === 'once' && item.date !== bj.dateStr) {
      nextItems.push(item);
      continue;
    }
    const targetMinutes = timeToMinutes(item.time);
    const delta = bj.minutesOfDay - targetMinutes;
    if (targetMinutes >= 0 && delta >= 0 && delta <= TRIGGER_GRACE_MINUTES) {
      const updated = {
        ...item,
        lastTriggeredDate: bj.dateStr,
        lastTriggeredAt: Number(nowMs) || Date.now(),
        triggerCount: (Number(item.triggerCount) || 0) + 1,
        enabled: item.scheduleType === 'once' ? false : true,
      };
      dueItems.push({ ...updated });
      nextItems.push(updated);
    } else {
      nextItems.push(item);
    }
  }
  return { dueItems, nextItems };
}

/**
 * 创建持久化定时提醒存储引擎。
 * @param {{ filePath: string, log?: Function }} opts
 */
export function createReminderStore({ filePath, log = () => {} } = {}) {
  let items = [];
  let loaded = false;
  let writable = true;

  function load() {
    if (loaded) return;
    loaded = true;
    if (!filePath) return;
    try {
      if (!fs.existsSync(filePath)) {
        items = [];
        return;
      }
      const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
      if (!raw.trim()) {
        items = [];
        return;
      }
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed?.items) ? parsed.items : (Array.isArray(parsed) ? parsed : []);
      items = list.map(sanitizeReminderItem).filter(Boolean);
    } catch (err) {
      writable = false;
      items = [];
      log(`⚠️ 定时提醒文件读取失败（已降级为只读不覆盖）：${err?.message ?? err}`);
    }
  }

  function save() {
    if (!filePath || !writable) return false;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ items }, null, 2), 'utf8');
      fs.renameSync(tmp, filePath);
      return true;
    } catch (err) {
      log(`⚠️ 定时提醒文件保存失败：${err?.message ?? err}`);
      return false;
    }
  }

  function list({ key = '' } = {}) {
    load();
    const filterKey = key ? normalizeReminderKey(key) : '';
    const out = filterKey ? items.filter((x) => x.key === filterKey) : [...items];
    return out
      .map((x) => ({ ...x }))
      .sort((a, b) => a.time.localeCompare(b.time) || (a.createdAt - b.createdAt));
  }

  function add({
    key = '',
    scheduleType = 'daily',
    time = '',
    date = '',
    message = '',
    speakVoice = false,
    createdBy = 'console',
    nowMs = Date.now(),
  } = {}) {
    load();
    const canonicalKey = normalizeReminderKey(key);
    if (!canonicalKey) return { ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' };
    const cleanType = String(scheduleType || 'daily').trim();
    if (!SCHEDULE_TYPES.has(cleanType)) {
      return { ok: false, error: 'scheduleType 仅支持 daily（每天）/ weekdays（工作日）/ once（单次）' };
    }
    const cleanTime = normalizeReminderTime(time);
    if (!cleanTime) {
      return { ok: false, error: 'time 格式应为 HH:MM（如 07:30 或 21:00）' };
    }
    const cleanMsg = String(message ?? '').trim();
    if (!cleanMsg) return { ok: false, error: '提醒内容不能为空' };
    if (cleanMsg.length > 200) return { ok: false, error: '提醒内容不能超过 200 字' };
    if (SENSITIVE_RE.test(cleanMsg)) {
      return { ok: false, error: '安全拦截：提醒内容包含疑似敏感凭据' };
    }

    let cleanDate = null;
    if (cleanType === 'once') {
      if (String(date || '').trim()) {
        cleanDate = normalizeReminderDate(date);
        if (!cleanDate) return { ok: false, error: '单次日期格式应为 YYYY-MM-DD' };
      } else {
        const bj = getBeijingDateTimeParts(nowMs);
        const targetMin = timeToMinutes(cleanTime);
        cleanDate = targetMin > bj.minutesOfDay
          ? bj.dateStr
          : getBeijingDateTimeParts(Number(nowMs) + 24 * 60 * 60 * 1000).dateStr;
      }
    }

    if (items.length >= MAX_GLOBAL) {
      return { ok: false, error: `全站定时提醒数量已达上限 (${MAX_GLOBAL})，请先清理闲置闹钟` };
    }
    const perSessCount = items.filter((x) => x.key === canonicalKey).length;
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
    items.push(entry);
    save();
    return { ok: true, reminder: { ...entry } };
  }

  function get(id) {
    load();
    const hit = items.find((x) => x.id === String(id || '').trim());
    return hit ? { ...hit } : null;
  }

  function toggle(id, enabled) {
    load();
    const targetId = String(id || '').trim();
    const idx = items.findIndex((x) => x.id === targetId);
    if (idx < 0) return { ok: false, error: '未找到该定时提醒' };
    const nextEnabled = typeof enabled === 'boolean' ? enabled : !items[idx].enabled;
    items[idx] = { ...items[idx], enabled: nextEnabled };
    save();
    return { ok: true, reminder: { ...items[idx] } };
  }

  function remove(id, { key = '' } = {}) {
    load();
    const targetId = String(id || '').trim();
    const idx = items.findIndex((x) => x.id === targetId);
    if (idx < 0) return { ok: false, error: '未找到该定时提醒' };
    if (key) {
      const canonical = normalizeReminderKey(key);
      if (!canonical || items[idx].key !== canonical) {
        return { ok: false, error: '无权删除其他会话的定时提醒' };
      }
    }
    const [removed] = items.splice(idx, 1);
    save();
    return { ok: true, removed };
  }

  function pollDue(nowMs = Date.now()) {
    load();
    if (!items.length) return [];
    const { dueItems, nextItems } = evaluateDueReminders(items, nowMs);
    if (dueItems.length > 0) {
      items = nextItems;
      save();
    }
    return dueItems;
  }

  return {
    list,
    add,
    get,
    toggle,
    remove,
    pollDue,
    get writable() {
      load();
      return writable;
    },
  };
}
