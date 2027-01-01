import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJson } from './bridge/bootstrap-fs-and-lock.js';

function localDay(now) {
  if (!(now instanceof Date) && !Number.isFinite(now)) throw new Error('Invalid clock');
  const value = new Date(now);
  const year = value.getFullYear();
  if (!(year >= 1000 && year <= 9999)) throw new Error('Invalid date');
  const two = n => String(n).padStart(2, '0');
  return year + '-' + two(value.getMonth() + 1) + '-' + two(value.getDate());
}

function counters(dir, now) {
  if (typeof dir !== 'string' || !dir.trim()) throw new Error('Missing state directory');
  const file = path.join(dir, 'reverse-image-serp-usage.json');
  const date = localDay(now);
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return { file, date, daily: 0, monthly: 0 };
  if (!info.isFile() || info.size > 1024) throw new Error('Invalid usage file');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!saved || Object.keys(saved).length !== 3 || typeof saved.date !== 'string'
      || !/^\d{4}-\d{2}-\d{2}$/.test(saved.date) || localDay(new Date(saved.date + 'T12:00:00')) !== saved.date
      || saved.date > date || !Number.isSafeInteger(saved.daily) || saved.daily < 1
      || !Number.isSafeInteger(saved.monthly) || saved.monthly < saved.daily) {
    throw new Error('Invalid usage counters or clock rollback');
  }
  return {
    file, date, daily: saved.date === date ? saved.daily : 0,
    monthly: saved.date.slice(0, 7) === date.slice(0, 7) ? saved.monthly : 0,
  };
}

// Reads never roll a counter forward on disk or repair malformed records.
export function serpUsage(dir, now = Date.now()) {
  try {
    const { daily, monthly } = counters(dir, now);
    return { serpDailyUsed: daily, serpMonthlyUsed: monthly };
  } catch {
    return { serpDailyUsed: null, serpMonthlyUsed: null };
  }
}

// The single bridge reserves synchronously, before upload. Every group and API
// key shares the same ledger, including after a settings change or restart.
export function reserveSerpUpload(dir, settings, now = Date.now()) {
  if (settings?.enabled !== true || settings.allowPublicUpload !== true || settings.engine !== 'lens'
      || settings.serpApiFallback !== true || typeof settings.serpApiKey !== 'string' || !settings.serpApiKey.trim()) return false;
  const { serpDailyLimit = 8, serpMonthlyLimit = 240 } = settings;
  if (!Number.isSafeInteger(serpDailyLimit) || serpDailyLimit <= 0
      || !Number.isSafeInteger(serpMonthlyLimit) || serpMonthlyLimit <= 0) return false;
  try {
    const { file, date, daily, monthly } = counters(dir, now);
    if (daily >= serpDailyLimit || monthly >= serpMonthlyLimit) return false;
    atomicWriteJson(file, { date, daily: daily + 1, monthly: monthly + 1 }, { allowInPlace: false });
    return true;
  } catch {
    return false;
  }
}
