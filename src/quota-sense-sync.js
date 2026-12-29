import { fallbackChannel } from './runtime-error-telemetry.js';
function isStored(value) {
    return (typeof value === 'object' &&
        value !== null &&
        'fiveHourPct' in value &&
        'weeklyPct' in value &&
        Number.isFinite(value.fiveHourPct) &&
        Number.isFinite(value.weeklyPct));
}
/**
 * 基米 · 额度自知 (`quota-sense`) 宿主侧跨平台实时额度快照桥接器 (src/quota-sense-sync.js)
 *
 * 直接复用宿主已连接的本机 Antigravity Language Server (`RetrieveUserQuotaSummary`)，
 * 提取 `gemini-5h` 与 `gemini-weekly` 实时剩余比例及北京时间/英国时间重置时刻，
 * 原子同步至宿主 `<stateDir>/quota-sense/snapshot.json` 与插件沙箱
 * `<sandboxHomeDir>/.gemini/agy-hakimipara/state/quota-sense/snapshot.json`。
 * 让 `quota-sense` 在 Windows / macOS / Linux 免 `systemd`、免安装 `agy` CLI 开箱即用。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { callClientLsRpc as defaultCallClientLsRpc, discoverClientLanguageServer as defaultDiscoverClientLs, } from './client-ls-runner.js';
const fmtUk = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Europe/London',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
});
const fmtCn = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
});
export function formatQuotaSensePercent(frac) {
    const p = Number(frac) * 100;
    if (!Number.isFinite(p) || p <= 0)
        return { pct: 0, text: '0' };
    if (p < 0.001)
        return { pct: p, text: '不到 0.001' };
    return { pct: Number(p.toFixed(3)), text: p.toFixed(p < 1 ? 3 : 2) };
}
function clampFraction(val) {
    const n = Number(val);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
}
function formatResetPair(isoStr) {
    const ts = Date.parse(String(isoStr || '').trim());
    if (!Number.isFinite(ts))
        return { iso: '', uk: '待定', cn: '待定' };
    const d = new Date(ts);
    return {
        iso: d.toISOString(),
        uk: fmtUk.format(d),
        cn: fmtCn.format(d),
    };
}
async function atomicWriteSnapshotJson(filePath, payload) {
    const dir = path.dirname(filePath);
    await fs.promises.mkdir(dir, { recursive: true });
    const previous = await fs.promises.lstat(filePath).catch((cause) => {
        if (cause.code !== 'ENOENT')
            throw cause;
        return null;
    });
    if (previous?.isSymbolicLink())
        return false;
    const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
        await fs.promises.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
        await fs.promises.rename(tmp, filePath);
        return true;
    }
    catch (error) {
        await fs.promises.rm(tmp, { force: true }).catch((cause) => fallbackChannel.publish('quota-sense-sync:cleanup:atomicWriteSnapshotJson.rm', cause));
        throw error;
    }
}
async function readExistingSnapshotSafe(filePath) {
    try {
        const parsed = JSON.parse(await fs.promises.readFile(filePath, 'utf8'));
        return isStored(parsed) ? parsed : null;
    }
    catch {
        return null;
    }
}
async function readRefreshReqTimestamp(quotaDirs) {
    let latest = 0;
    for (const dir of quotaDirs) {
        const reqFile = path.join(dir, 'refresh.req');
        try {
            const raw = Number((await fs.promises.readFile(reqFile, 'utf8')).trim());
            const ts = Number.isFinite(raw) && raw > 0 ? raw : (await fs.promises.stat(reqFile)).mtimeMs;
            if (ts > latest)
                latest = ts;
        }
        catch (cause) {
            if (cause?.code !== 'ENOENT') {
                fallbackChannel.publish('quota-sense-sync:lookup:readRefreshReqTimestamp.readFile', cause);
            }
        }
    }
    return latest;
}
export function resolveQuotaSenseDirs({ stateDir = '', sandboxHomeDir = '' } = {}) {
    const dirs = [];
    if (stateDir) {
        dirs.push(path.join(path.resolve(String(stateDir)), 'quota-sense'));
    }
    const sbHome = sandboxHomeDir
        ? path.resolve(String(sandboxHomeDir))
        : stateDir
            ? path.join(path.resolve(String(stateDir)), 'plugin-sandbox-home')
            : '';
    if (sbHome) {
        dirs.push(path.join(sbHome, '.gemini', 'agy-hakimipara', 'state', 'quota-sense'));
    }
    return [...new Set(dirs)];
}
export function buildQuotaSenseSnapshotFromRpc(rawResp, nowMs = Date.now()) {
    const root = rawResp?.response || rawResp || {};
    const buckets = [];
    for (const group of Array.isArray(root.groups) ? root.groups : []) {
        const gName = String(group?.displayName || '');
        for (const b of Array.isArray(group?.buckets) ? group.buckets : []) {
            const remaining = clampFraction(b?.remainingFraction ?? b?.remaining_fraction);
            if (remaining == null)
                continue;
            const id = String(b?.bucketId || b?.id || '').trim();
            const resetTime = String(b?.resetTime || b?.reset_time || '').trim();
            const window = String(b?.window || (/-(5h|weekly)$/i.exec(id)?.[1] ?? '')).toLowerCase();
            buckets.push({ id, group: gName, window, remaining, resetTime });
        }
    }
    const geminiBuckets = buckets.filter((b) => {
        const id = b.id.toLowerCase();
        const grp = b.group.toLowerCase();
        return (/gemini/.test(id) || /gemini/.test(grp)) && !/argon/.test(id) && !/argon/.test(grp);
    });
    const pool = geminiBuckets.length > 0 ? geminiBuckets : buckets;
    if (pool.length === 0)
        return null;
    const b5 = pool.find((b) => b.id.toLowerCase() === 'gemini-5h') ||
        pool.find((b) => b.window === '5h' || /5h|five/i.test(b.id)) ||
        pool[0];
    const bw = pool.find((b) => b.id.toLowerCase() === 'gemini-weekly') ||
        pool.find((b) => b.window === 'weekly' || /week/i.test(b.id)) ||
        b5;
    const f5 = formatQuotaSensePercent(b5.remaining);
    const fw = formatQuotaSensePercent(bw.remaining);
    const r5 = formatResetPair(b5.resetTime);
    const rw = formatResetPair(bw.resetTime);
    return {
        fiveHourPct: f5.pct,
        fiveHourText: f5.text,
        fiveHourResetIso: r5.iso || b5.resetTime || '',
        fiveHourUk: r5.uk,
        fiveHourCn: r5.cn,
        weeklyPct: fw.pct,
        weeklyText: fw.text,
        weeklyResetIso: rw.iso || bw.resetTime || '',
        weeklyUk: rw.uk,
        weeklyCn: rw.cn,
        updatedAt: nowMs,
        source: 'RetrieveUserQuotaSummary',
    };
}
async function publishQuotaSnapshots(quotaDirs, snap) {
    const writtenPaths = [];
    for (const dir of quotaDirs) {
        const fp = path.join(dir, 'snapshot.json');
        if (!await atomicWriteSnapshotJson(fp, snap))
            continue;
        writtenPaths.push(fp);
        const reqFp = path.join(dir, 'refresh.req');
        try {
            await fs.promises.rm(reqFp, { force: true });
        }
        catch (cause) {
            fallbackChannel.publish('quota-sense-sync:cleanup:publishQuotaSnapshots.rm', cause);
        }
    }
    return writtenPaths;
}
const inflightByStateDir = new Map();
export async function syncQuotaSenseSnapshots({ stateDir = '', sandboxHomeDir = '', homeDir = undefined, endpoint = null, discoverClientLanguageServer = defaultDiscoverClientLs, callClientLsRpc = defaultCallClientLsRpc, fetchImpl = fetch, force = false, maxAgeMs = 60_000, nowFn = () => Date.now(), } = {}) {
    const quotaDirs = resolveQuotaSenseDirs({ stateDir, sandboxHomeDir });
    if (quotaDirs.length === 0)
        return { ok: false, reason: 'no_state_dir', snapshot: null };
    const lockKey = quotaDirs.join('|');
    const pending = inflightByStateDir.get(lockKey);
    if (pending && !force)
        return pending;
    const task = (async () => {
        // Serialize forced refreshes too, so the two snapshot destinations cannot interleave.
        if (pending)
            await pending;
        const nowMs = nowFn();
        const refreshReqAt = await readRefreshReqTimestamp(quotaDirs);
        const existingSnapshots = await Promise.all(quotaDirs.map((d) => readExistingSnapshotSafe(path.join(d, 'snapshot.json'))));
        const fresh = (updatedAt) => updatedAt > 0 && nowMs - updatedAt < maxAgeMs && updatedAt >= refreshReqAt;
        if (!force && existingSnapshots.every((s) => s && fresh(Number(s.updatedAt)))) {
            return {
                ok: true,
                cached: true,
                snapshot: existingSnapshots[0],
                paths: quotaDirs.map((d) => path.join(d, 'snapshot.json')),
            };
        }
        try {
            const ep = endpoint ||
                (await discoverClientLanguageServer?.({
                    force: false,
                    fetchImpl,
                    ...(homeDir ? { homeDir } : {}),
                }));
            if (!ep?.address)
                return { ok: false, reason: 'ls_unavailable', snapshot: existingSnapshots.find(Boolean) || null };
            const resp = await callClientLsRpc(ep, 'exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary', {}, 3000, fetchImpl);
            const snap = buildQuotaSenseSnapshotFromRpc(resp, nowFn());
            if (!snap)
                return { ok: false, reason: 'empty_buckets', snapshot: existingSnapshots.find(Boolean) || null };
            const writtenPaths = await publishQuotaSnapshots(quotaDirs, snap);
            return { ok: true, cached: false, snapshot: snap, paths: writtenPaths };
        }
        catch (err) {
            return {
                ok: false,
                reason: 'rpc_error',
                error: String(err instanceof Error ? err.message || err : err).slice(0, 160),
                snapshot: existingSnapshots.find(Boolean) || null,
            };
        }
    })().finally(() => {
        if (inflightByStateDir.get(lockKey) === task)
            inflightByStateDir.delete(lockKey);
    });
    inflightByStateDir.set(lockKey, task);
    return task;
}
