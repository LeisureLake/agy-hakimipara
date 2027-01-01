import { lstat, mkdir, open, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { publishAtomicText } from './v5/atomic-json-writer.js';
// One asynchronous lane per search file. Start even the first operation on a
// promise turn, and keep failures local to the caller that issued that operation.
const tasks = new Map();
export async function serializeSearchState(file, work) {
    const absolute = path.resolve(file);
    const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute;
    const prior = tasks.get(key) ?? Promise.resolve();
    const next = prior.then(work, work);
    tasks.set(key, next);
    try {
        return await next;
    }
    finally {
        if (tasks.get(key) === next)
            tasks.delete(key);
    }
}
function localDay(now) {
    const value = new Date(now);
    const year = value.getFullYear();
    if (!(year >= 1000 && year <= 9999))
        throw Error('Invalid date');
    const two = (n) => String(n).padStart(2, '0');
    return year + '-' + two(value.getMonth() + 1) + '-' + two(value.getDate());
}
function parseCounter(raw, today) {
    const row = JSON.parse(raw);
    if (!row || Object.keys(row).length !== 3 || typeof row.date !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(row.date) || localDay(Date.parse(row.date + 'T12:00:00')) !== row.date
        || row.date > today)
        throw Error('Invalid usage date');
    if (!Number.isSafeInteger(row.daily) || row.daily < 1 || !Number.isSafeInteger(row.monthly)
        || row.monthly < row.daily)
        throw Error('Invalid usage counters');
    return { date: today, daily: row.date === today ? row.daily : 0,
        monthly: row.date.slice(0, 7) === today.slice(0, 7) ? row.monthly : 0 };
}
async function counters(file, now) {
    const date = localDay(now);
    try {
        const info = await lstat(file);
        if (!info.isFile() || info.nlink !== 1 || info.size > 1024)
            throw Error('Invalid usage file');
        return parseCounter(await readFile(file, 'utf8'), date);
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return { date, daily: 0, monthly: 0 };
        throw error;
    }
}
function ledger(dir) {
    if (!dir?.trim())
        throw Error('Missing state directory');
    return path.resolve(dir, 'reverse-image-serp-usage.json');
}
export async function serpUsage(dir, now = Date.now()) {
    try {
        const file = ledger(dir);
        const row = await serializeSearchState(file, () => counters(file, now));
        return { serpDailyUsed: row.daily, serpMonthlyUsed: row.monthly };
    }
    catch {
        return { serpDailyUsed: null, serpMonthlyUsed: null };
    }
}
function allowed(settings) {
    return settings?.enabled === true && settings.allowPublicUpload === true && settings.engine === 'lens'
        && settings.serpApiFallback === true && !!settings.serpApiKey?.trim()
        && Number.isSafeInteger(settings.serpDailyLimit) && settings.serpDailyLimit > 0 && settings.serpDailyLimit <= 10000
        && Number.isSafeInteger(settings.serpMonthlyLimit) && settings.serpMonthlyLimit > 0 && settings.serpMonthlyLimit <= 100000;
}
// One shared state directory across groups and API keys. An ambiguous upload is never refunded.
export async function reserveSerpUpload(dir, settings, now = Date.now(), current = () => true) {
    if (!allowed(settings) || !current())
        return false;
    try {
        const file = ledger(dir);
        return await serializeSearchState(file, async () => {
            await mkdir(path.dirname(file), { recursive: true });
            // Exclusive ownership also fails closed if a second process bypasses the bridge lock.
            const lock = file + '.lock';
            const handle = await open(lock, 'wx', 0o600);
            try {
                const row = await counters(file, now);
                if (!current() || row.daily >= settings.serpDailyLimit || row.monthly >= settings.serpMonthlyLimit)
                    return false;
                row.daily++;
                row.monthly++;
                await publishAtomicText(file, JSON.stringify(row) + '\n');
                return current();
            }
            finally {
                await handle.close();
                await unlink(lock);
            }
        });
    }
    catch {
        return false;
    }
}
