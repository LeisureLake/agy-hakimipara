// @ts-check
/**
 * 额度自动刹车保护模块 (src/bridge/quota-brake.js)
 *
 * 复用本机 Antigravity Language Server 已同步的 `<stateDir>/quota-sense/snapshot.json`（免 agy CLI）：
 * - 当 5 小时或周额度低于安全阈值时自动进入降档刹车态；
 * - 仅抑制非定向群聊闲逛插话（probability / anyMessage），绝不阻断主人私聊、@提及、点名、追问与指令；
 * - 无快照或快照过期时静默放行，零外部进程开销。
 */
import fs from 'node:fs';
import path from 'node:path';
export const DEFAULT_QUOTA_BRAKE_CONFIG = Object.freeze({
    enabled: true,
    fiveHourMinPct: 15,
    weeklyMinPct: 10,
    maxSnapshotAgeMs: 15 * 60_000,
});
const snapshotCache = new Map(); // filePath -> { sig, data }
export function normalizeQuotaBrakeConfig(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const clampPct = (v, def) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(80, Math.max(0, Math.round(n))) : def;
    };
    return {
        enabled: src.enabled !== false,
        fiveHourMinPct: clampPct(src.fiveHourMinPct, DEFAULT_QUOTA_BRAKE_CONFIG.fiveHourMinPct),
        weeklyMinPct: clampPct(src.weeklyMinPct, DEFAULT_QUOTA_BRAKE_CONFIG.weeklyMinPct),
        maxSnapshotAgeMs: Math.max(60_000, Math.min(24 * 3600_000, Number(src.maxSnapshotAgeMs) || DEFAULT_QUOTA_BRAKE_CONFIG.maxSnapshotAgeMs)),
    };
}
function readCachedQuotaSnapshot(filePath) {
    if (!filePath)
        return null;
    try {
        if (!fs.existsSync(filePath)) {
            snapshotCache.delete(filePath);
            return null;
        }
        const raw = fs.readFileSync(filePath, 'utf8');
        const hit = snapshotCache.get(filePath);
        if (hit && hit.raw === raw)
            return hit.data;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object')
            return null;
        const st = fs.statSync(filePath);
        const data = {
            fiveHourPct: Number(parsed.fiveHourPct),
            weeklyPct: Number(parsed.weeklyPct),
            fetchedAt: Number(parsed.fetchedAt || parsed.updatedAt || st.mtimeMs) || 0,
        };
        snapshotCache.set(filePath, { raw, data });
        if (snapshotCache.size > 16) {
            const oldest = snapshotCache.keys().next().value;
            if (oldest !== undefined)
                snapshotCache.delete(oldest);
        }
        return data;
    }
    catch {
        return null;
    }
}
export function evaluateQuotaBrake({ stateDir = '', snapshotFile = '', config = null, nowMs = Date.now(), } = {}) {
    const cfg = normalizeQuotaBrakeConfig(config);
    if (!cfg.enabled)
        return { active: false, reason: '' };
    const filePath = snapshotFile
        ? path.resolve(String(snapshotFile))
        : stateDir
            ? path.join(path.resolve(String(stateDir)), 'quota-sense', 'snapshot.json')
            : '';
    const snap = readCachedQuotaSnapshot(filePath);
    if (!snap)
        return { active: false, reason: '' };
    if (!Number.isFinite(snap.fiveHourPct) || !Number.isFinite(snap.weeklyPct)) {
        return { active: false, reason: '' };
    }
    if (snap.fetchedAt > 0 && nowMs - snap.fetchedAt > cfg.maxSnapshotAgeMs) {
        return { active: false, reason: '' };
    }
    if (cfg.fiveHourMinPct > 0 && snap.fiveHourPct <= cfg.fiveHourMinPct) {
        return {
            active: true,
            reason: `5小时额度偏低 (${snap.fiveHourPct}% <= ${cfg.fiveHourMinPct}%)`,
            fiveHourPct: snap.fiveHourPct,
            weeklyPct: snap.weeklyPct,
        };
    }
    if (cfg.weeklyMinPct > 0 && snap.weeklyPct <= cfg.weeklyMinPct) {
        return {
            active: true,
            reason: `周额度偏低 (${snap.weeklyPct}% <= ${cfg.weeklyMinPct}%)`,
            fiveHourPct: snap.fiveHourPct,
            weeklyPct: snap.weeklyPct,
        };
    }
    return {
        active: false,
        reason: '',
        fiveHourPct: snap.fiveHourPct,
        weeklyPct: snap.weeklyPct,
    };
}
