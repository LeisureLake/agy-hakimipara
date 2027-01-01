/**
 * 机器人自发生成图片本地归档与按天过期清理模块 (src/generated-image-archive.js)
 *
 * 作用：
 * 1. 当机器人通过 sendGeneratedImageV2 发出生成图并拿到 OneBot message_id 时，
 *    将原图无损归档到 STATE_DIR/generated-images/ 并持久化索引 index.json。
 * 2. 支持 findMessageMedia / incoming-preprocess 在保留期内（默认 30 天）跨重启、跨最近消息上限精准回查，
 *    解决用户引用回复机器人自己画的图时无法捕获原图的问题。
 * 3. 支持进程内每日检查 + 独立 CLI（供 systemd daily timer 调用），自动清理超过保留期的图片与孤儿文件。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const GENERATED_IMAGE_ARCHIVE_SOURCE = 'generated-image-archive';
export const DEFAULT_RETENTION_DAYS = 30;
export const DEFAULT_CLEANUP_INTERVAL_HOURS = 24;
export const MAX_ARCHIVE_IMAGE_BYTES = 25 * 1024 * 1024;
const STALE_TMP_AGE_MS = 60 * 60 * 1000;
const LOCK_STALE_MS = 30 * 1000;
const LOCK_TIMEOUT_MS = 5 * 1000;
const LOCK_RETRY_MS = 15;
const SLEEP_SAB = new Int32Array(new SharedArrayBuffer(4));
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const SAFE_ARCHIVE_FILE_RE = /^gen_[0-9]{8}_[0-9]{10,16}_[A-Za-z0-9_-]{1,64}_[0-9a-f]{8}\.(?:png|jpe?g|webp|gif)$/i;

const MIME_TO_EXT = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/jpg', 'jpg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
]);

const EXT_TO_MIME = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
]);

export function canonicalArchiveKey(key) {
  const s = String(key ?? '').trim();
  if (!s) return '';
  if (/^(?:private|group):\d+$/.test(s)) return `qq:${s}`;
  return s;
}

export function resolveGeneratedImageArchiveConfig(cfg) {
  const raw = cfg?.socialV2?.media?.generatedImageArchive;
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const enabled = obj.enabled !== false;
  const rawDays = Number(obj.retentionDays);
  const retentionDays = Number.isFinite(rawDays) && rawDays > 0
    ? Math.min(365, Math.max(1, Math.round(rawDays)))
    : DEFAULT_RETENTION_DAYS;
  const rawHours = Number(obj.cleanupIntervalHours);
  const cleanupIntervalHours = Number.isFinite(rawHours) && rawHours > 0
    ? Math.min(168, Math.max(1, Math.round(rawHours)))
    : DEFAULT_CLEANUP_INTERVAL_HOURS;
  return {
    enabled,
    retentionDays,
    retentionMs: retentionDays * DAY_MS,
    cleanupIntervalHours,
    cleanupIntervalMs: cleanupIntervalHours * HOUR_MS,
  };
}

function formatDateYmd(tsMs) {
  const d = new Date(tsMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

function atomicWriteFileSync(targetPath, data, mode = 0o600) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, data, { mode });
  try { fs.chmodSync(tmpPath, mode); } catch {}
  fs.renameSync(tmpPath, targetPath);
}

function isInsideDir(baseReal, targetReal) {
  const rel = path.relative(baseReal, targetReal);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function createGeneratedImageArchive({
  stateDir,
  getCfg = () => ({}),
  log = () => {},
  lockTimeoutMs = LOCK_TIMEOUT_MS,
} = {}) {
  const baseStateDir = path.resolve(String(stateDir || ''));
  const archiveDir = path.join(baseStateDir, 'generated-images');
  const indexPath = path.join(archiveDir, 'index.json');
  const lockPath = path.join(archiveDir, '.index.lock');
  const effectiveLockTimeoutMs = Number.isFinite(Number(lockTimeoutMs)) && Number(lockTimeoutMs) > 0
    ? Number(lockTimeoutMs)
    : LOCK_TIMEOUT_MS;

  function withIndexLock(fn) {
    fs.mkdirSync(archiveDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(archiveDir, 0o700); } catch {}
    const deadline = Date.now() + effectiveLockTimeoutMs;
    let acquired = false;
    let immediateRetries = 0;
    while (!acquired) {
      try {
        const fd = fs.openSync(lockPath, 'wx', 0o600);
        try {
          fs.writeSync(fd, `${process.pid}:${Date.now()}\n`);
        } finally {
          fs.closeSync(fd);
        }
        acquired = true;
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err;
        let clearedLock = false;
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs >= LOCK_STALE_MS) {
            try {
              fs.unlinkSync(lockPath);
              clearedLock = true;
            } catch (unlinkErr) {
              if (unlinkErr?.code !== 'ENOENT') throw unlinkErr;
              clearedLock = true;
            }
          }
        } catch (statErr) {
          if (statErr?.code !== 'ENOENT') throw statErr;
          clearedLock = true;
        }
        if (Date.now() >= deadline) {
          throw new Error(`获取归档索引锁超时 (${effectiveLockTimeoutMs}ms)`);
        }
        if (clearedLock && immediateRetries < 2) {
          immediateRetries += 1;
        } else {
          try { Atomics.wait(SLEEP_SAB, 0, 0, LOCK_RETRY_MS); } catch {}
        }
      }
    }
    try {
      return fn();
    } finally {
      try { fs.unlinkSync(lockPath); } catch {}
    }
  }

  let entries = [];
  let lastCleanupAt = 0;
  let lastDiskSig = '';
  let byKey = new Map();
  let byFileName = new Map();
  let cleanupTimer = null;

  const getConfig = () => resolveGeneratedImageArchiveConfig(typeof getCfg === 'function' ? getCfg() : {});

  function rebuildMaps() {
    byKey = new Map();
    byFileName = new Map();
    for (const item of entries) {
      if (!item || typeof item !== 'object') continue;
      const ck = canonicalArchiveKey(item.key);
      const mid = String(item.messageId ?? '').trim();
      const fn = String(item.fileName ?? '').trim();
      if (!ck || !mid || !SAFE_ARCHIVE_FILE_RE.test(fn)) continue;
      let m = byKey.get(ck);
      if (!m) {
        m = new Map();
        byKey.set(ck, m);
      }
      m.set(mid, item);
      byFileName.set(fn, item);
    }
  }

  function diskSignature({ strict = false } = {}) {
    try {
      const st = fs.statSync(indexPath);
      return `${st.ino}:${st.size}:${st.mtimeMs}`;
    } catch (error) {
      if (error?.code === 'ENOENT') return '';
      if (strict) throw error;
      return null;
    }
  }

  function syncFromDiskIfChanged({ force = false, strict = false } = {}) {
    const sig = diskSignature({ strict });
    if (sig === null) return false;
    if (!force && sig === lastDiskSig) return true;
    if (!sig) {
      entries = [];
      lastCleanupAt = 0;
      lastDiskSig = '';
      rebuildMaps();
      return true;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('归档索引格式无效');
      }
      const rawEntries = Array.isArray(parsed.entries) ? parsed.entries : [];
      entries = rawEntries
        .filter((it) => it && typeof it === 'object'
          && canonicalArchiveKey(it.key)
          && String(it.messageId ?? '').trim()
          && SAFE_ARCHIVE_FILE_RE.test(String(it.fileName ?? '').trim())
          && Number.isFinite(Number(it.createdAt)))
        .map((it) => ({
          key: canonicalArchiveKey(it.key),
          messageId: String(it.messageId).trim(),
          fileName: String(it.fileName).trim(),
          mimeType: String(it.mimeType || EXT_TO_MIME.get(path.extname(String(it.fileName)).toLowerCase()) || 'image/png'),
          bytes: Math.max(0, Math.round(Number(it.bytes) || 0)),
          createdAt: Math.round(Number(it.createdAt)),
        }));
      lastCleanupAt = Number.isFinite(Number(parsed.lastCleanupAt)) ? Math.round(Number(parsed.lastCleanupAt)) : 0;
      lastDiskSig = sig;
      rebuildMaps();
      return true;
    } catch (error) {
      if (error?.code === 'ENOENT') {
        entries = [];
        lastCleanupAt = 0;
        lastDiskSig = '';
        rebuildMaps();
        return true;
      }
      log(`[gen-image-archive] 读取索引失败，保留当前内存状态: ${error?.message ?? error}`);
      if (strict) throw error;
      return false;
    }
  }

  function saveIndex(retentionDays) {
    const payload = {
      version: 1,
      retentionDays,
      lastCleanupAt,
      entries,
    };
    atomicWriteFileSync(indexPath, JSON.stringify(payload, null, 2) + '\n', 0o600);
    lastDiskSig = diskSignature() ?? '';
  }

  function resolveSafeFilePath(fileName) {
    const clean = String(fileName ?? '').trim();
    if (!clean || clean !== path.basename(clean) || !SAFE_ARCHIVE_FILE_RE.test(clean)) return '';
    if (!fs.existsSync(archiveDir)) return '';
    let baseReal;
    try {
      baseReal = fs.realpathSync(archiveDir);
    } catch {
      return '';
    }
    const candidate = path.join(baseReal, clean);
    let lst;
    try {
      lst = fs.lstatSync(candidate);
    } catch {
      return '';
    }
    if (!lst.isFile() || lst.isSymbolicLink()) return '';
    let targetReal;
    try {
      targetReal = fs.realpathSync(candidate);
    } catch {
      return '';
    }
    if (!isInsideDir(baseReal, targetReal)) return '';
    return targetReal;
  }

  function buildMediaDescriptor(entry) {
    return {
      kind: 'image',
      mimeType: entry.mimeType || 'image/png',
      archiveFile: entry.fileName,
      source: GENERATED_IMAGE_ARCHIVE_SOURCE,
    };
  }

  function record({ key, messageId, buffer, mimeType = 'image/png', nowMs = Date.now() } = {}) {
    const cfg = getConfig();
    if (!cfg.enabled) return null;
    const ck = canonicalArchiveKey(key);
    const mid = String(messageId ?? '').trim();
    if (!ck || !mid || !Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_ARCHIVE_IMAGE_BYTES) {
      return null;
    }
    const normMime = String(mimeType || '').toLowerCase().trim();
    const ext = MIME_TO_EXT.get(normMime);
    if (!ext) return null;

    return withIndexLock(() => {
      syncFromDiskIfChanged({ force: true, strict: true });
      const ts = Math.round(Number(nowMs) || Date.now());
      const safeMid = mid.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) || 'msg';
      const sha8 = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 8);
      const fileName = `gen_${formatDateYmd(ts)}_${ts}_${safeMid}_${sha8}.${ext}`;
      const filePath = path.join(archiveDir, fileName);

      atomicWriteFileSync(filePath, buffer, 0o600);

      const oldEntry = byKey.get(ck)?.get(mid);
      if (oldEntry && oldEntry.fileName !== fileName) {
        const oldPath = resolveSafeFilePath(oldEntry.fileName);
        if (oldPath) {
          try { fs.unlinkSync(oldPath); } catch {}
        }
      }
      if (oldEntry) {
        entries = entries.filter((it) => !(it.key === ck && it.messageId === mid));
      }

      const entry = {
        key: ck,
        messageId: mid,
        fileName,
        mimeType: normMime === 'image/jpg' ? 'image/jpeg' : normMime,
        bytes: buffer.length,
        createdAt: ts,
      };
      entries.push(entry);
      rebuildMaps();
      saveIndex(cfg.retentionDays);
      return buildMediaDescriptor(entry);
    });
  }

  function findMedia(key, messageId, { nowMs = Date.now() } = {}) {
    const ck = canonicalArchiveKey(key);
    const mid = String(messageId ?? '').trim();
    if (!ck || !mid) return [];
    syncFromDiskIfChanged();
    const entry = byKey.get(ck)?.get(mid);
    if (!entry) return [];
    const cfg = getConfig();
    if ((Number(nowMs) || Date.now()) - entry.createdAt >= cfg.retentionMs) {
      return [];
    }
    if (!resolveSafeFilePath(entry.fileName)) {
      return [];
    }
    return [buildMediaDescriptor(entry)];
  }

  function isMediaAvailable(media, { nowMs = Date.now() } = {}) {
    if (!media || typeof media !== 'object') return false;
    if (media.source !== GENERATED_IMAGE_ARCHIVE_SOURCE) return true;
    const fn = String(media.archiveFile ?? '').trim();
    if (!fn) return false;
    syncFromDiskIfChanged();
    const cfg = getConfig();
    const entry = byFileName.get(fn);
    if (entry && (Number(nowMs) || Date.now()) - entry.createdAt >= cfg.retentionMs) {
      return false;
    }
    const fp = resolveSafeFilePath(fn);
    if (!fp) return false;
    if (!entry) {
      try {
        const st = fs.statSync(fp);
        if ((Number(nowMs) || Date.now()) - st.mtimeMs >= cfg.retentionMs) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  function readImageBuffer(archiveFile, maxBytes = MAX_ARCHIVE_IMAGE_BYTES, { nowMs = Date.now() } = {}) {
    const fn = String(archiveFile ?? '').trim();
    if (!fn) return null;
    syncFromDiskIfChanged();
    const cfg = getConfig();
    const entry = byFileName.get(fn);
    if (entry && (Number(nowMs) || Date.now()) - entry.createdAt >= cfg.retentionMs) {
      return null;
    }
    const fp = resolveSafeFilePath(fn);
    if (!fp) return null;
    const stat = fs.statSync(fp);
    if (!entry && (Number(nowMs) || Date.now()) - stat.mtimeMs >= cfg.retentionMs) {
      return null;
    }
    const cap = Math.min(MAX_ARCHIVE_IMAGE_BYTES, Math.max(1024, Number(maxBytes) || MAX_ARCHIVE_IMAGE_BYTES));
    if (stat.size <= 0 || stat.size > cap) return null;
    const buffer = fs.readFileSync(fp);
    const mimeType = entry?.mimeType || EXT_TO_MIME.get(path.extname(fp).toLowerCase()) || 'image/png';
    return { buffer, mimeType };
  }

  function pruneExpired({ nowMs = Date.now(), retentionDays = null, force = false } = {}) {
    const cfg = getConfig();
    const now = Math.round(Number(nowMs) || Date.now());
    const effDays = Number.isFinite(Number(retentionDays)) && Number(retentionDays) > 0
      ? Math.min(365, Math.max(1, Math.round(Number(retentionDays))))
      : cfg.retentionDays;
    const retentionMs = effDays * DAY_MS;
    const cutoffMs = now - retentionMs;

    const result = withIndexLock(() => {
      syncFromDiskIfChanged({ force: true, strict: true });
      if (!force && lastCleanupAt > 0 && now - lastCleanupAt < cfg.cleanupIntervalMs) {
        return {
          skipped: true,
          scanned: entries.length,
          removed: 0,
          removedOrphans: 0,
          removedMissing: 0,
          freedBytes: 0,
          remaining: entries.length,
          retentionDays: effDays,
          cutoffIso: new Date(cutoffMs).toISOString(),
        };
      }

      const scanned = entries.length;
      const kept = [];
      const referencedFiles = new Set();
      let removed = 0;
      let removedMissing = 0;
      let removedOrphans = 0;
      let freedBytes = 0;

      for (const entry of entries) {
        const fp = resolveSafeFilePath(entry.fileName);
        if (entry.createdAt <= cutoffMs) {
          if (fp) {
            try {
              const st = fs.statSync(fp);
              fs.unlinkSync(fp);
              freedBytes += st.size;
            } catch {}
          }
          removed += 1;
          continue;
        }
        if (!fp) {
          removedMissing += 1;
          continue;
        }
        kept.push(entry);
        referencedFiles.add(entry.fileName);
      }

      if (fs.existsSync(archiveDir)) {
        let names = [];
        try {
          names = fs.readdirSync(archiveDir);
        } catch {}
        for (const name of names) {
          if (name === 'index.json' || name === '.index.lock') continue;
          const candidate = path.join(archiveDir, name);
          let lst;
          try {
            lst = fs.lstatSync(candidate);
          } catch {
            continue;
          }
          if (!lst.isFile() || lst.isSymbolicLink()) continue;
          if (name.endsWith('.tmp')) {
            if (now - lst.mtimeMs >= STALE_TMP_AGE_MS) {
              try { fs.unlinkSync(candidate); } catch {}
            }
            continue;
          }
          if (!SAFE_ARCHIVE_FILE_RE.test(name)) continue;
          if (!referencedFiles.has(name) && lst.mtimeMs <= cutoffMs) {
            try {
              fs.unlinkSync(candidate);
              freedBytes += lst.size;
              removedOrphans += 1;
            } catch {}
          }
        }
      }

      entries = kept;
      lastCleanupAt = now;
      rebuildMaps();
      if (fs.existsSync(archiveDir) || kept.length > 0 || scanned > 0) {
        saveIndex(effDays);
      }

      return {
        skipped: false,
        scanned,
        removed,
        removedOrphans,
        removedMissing,
        freedBytes,
        remaining: kept.length,
        retentionDays: effDays,
        cutoffIso: new Date(cutoffMs).toISOString(),
      };
    });
    if (!result.skipped && (result.removed > 0 || result.removedOrphans > 0 || result.removedMissing > 0)) {
      log(`[gen-image-archive] 每日清理完成: 扫描 ${result.scanned} 条，删除超期(>${result.retentionDays}天) ${result.removed} 张、孤儿文件 ${result.removedOrphans} 个、缺失索引 ${result.removedMissing} 条，释放 ${Math.round(result.freedBytes / 1024)} KB，当前保留 ${result.remaining} 张`);
    }
    return result;
  }

  function startDailyCleanupTimer() {
    if (cleanupTimer) return cleanupTimer;
    try {
      pruneExpired({ force: false });
    } catch (error) {
      log(`[gen-image-archive] 启动巡检失败: ${error?.message ?? error}`);
    }
    const pollMs = HOUR_MS;
    cleanupTimer = setInterval(() => {
      try {
        pruneExpired({ force: false });
      } catch (error) {
        log(`[gen-image-archive] 定时清理失败: ${error?.message ?? error}`);
      }
    }, pollMs);
    cleanupTimer.unref?.();
    return cleanupTimer;
  }

  function stopDailyCleanupTimer() {
    if (cleanupTimer) {
      clearInterval(cleanupTimer);
      cleanupTimer = null;
    }
  }

  function getStats({ nowMs = Date.now() } = {}) {
    syncFromDiskIfChanged();
    const cfg = getConfig();
    const now = Math.round(Number(nowMs) || Date.now());
    let activeCount = 0;
    let totalBytes = 0;
    for (const entry of entries) {
      if (now - entry.createdAt >= cfg.retentionMs) continue;
      const fp = resolveSafeFilePath(entry.fileName);
      if (!fp) continue;
      activeCount += 1;
      try {
        totalBytes += fs.statSync(fp).size;
      } catch {
        totalBytes += Number(entry.bytes) || 0;
      }
    }
    return {
      enabled: cfg.enabled,
      retentionDays: cfg.retentionDays,
      cleanupIntervalHours: cfg.cleanupIntervalHours,
      count: activeCount,
      totalBytes,
      lastCleanupAt,
    };
  }

  return {
    archiveDir,
    indexPath,
    getConfig,
    getStats,
    record,
    findMedia,
    isMediaAvailable,
    readImageBuffer,
    pruneExpired,
    startDailyCleanupTimer,
    stopDailyCleanupTimer,
  };
}


export function handleGeneratedImageArchiveAdminRoute(req, url, ctx, sendJson) {
  if (req.method === 'GET' && url.pathname === '/api/socialV2/generated-image-archive/status') {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
      sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
      return true;
    }
    const archCfg = ctx.cfg?.socialV2?.media?.generatedImageArchive || {};
    const stats = ctx.generatedImageArchive?.getStats?.() || {
      enabled: archCfg.enabled !== false,
      retentionDays: Number(archCfg.retentionDays) || DEFAULT_RETENTION_DAYS,
      cleanupIntervalHours: Number(archCfg.cleanupIntervalHours) || DEFAULT_CLEANUP_INTERVAL_HOURS,
      count: 0,
      totalBytes: 0,
      lastCleanupAt: 0,
    };
    sendJson({ ok: true, ...stats });
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/socialV2/generated-image-archive/prune') {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
      sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
      return true;
    }
    if (typeof ctx.generatedImageArchive?.pruneExpired !== 'function') {
      sendJson({ ok: false, error: '生成图归档模块未初始化' }, 503);
      return true;
    }
    try {
      const resPrune = ctx.generatedImageArchive.pruneExpired({ force: true });
      const stats = ctx.generatedImageArchive.getStats();
      sendJson({ ok: true, ...resPrune, stats });
    } catch (error) {
      sendJson({ ok: false, error: `归档清理失败：${error?.message ?? error}` }, 500);
    }
    return true;
  }
  return false;
}

export async function resolveCodexReferenceBuffers(ctx, { key, kind, id, platform, refIds }) {
  const refBuffers = [];
  for (const refId of refIds) {
    let mediaItems = ctx.findMessageMedia(key, refId);
    if (!mediaItems.length && typeof ctx.resolveReplyInfo === 'function' && /^-?[1-9]\d*$/.test(refId)) {
      try {
        const remoteReply = await ctx.resolveReplyInfo(kind, id, refId, null, platform);
        if (Array.isArray(remoteReply?.media) && remoteReply.media.length > 0) {
          mediaItems = remoteReply.media;
        }
      } catch {}
    }
    if (mediaItems.length > 0) {
      const fetchedList = await ctx.fetchMediaData(mediaItems.slice(0, 2));
      for (const img of fetchedList) {
        if (img?.data) {
          refBuffers.push({
            buffer: Buffer.from(img.data, 'base64'),
            mimeType: img.mimeType || 'image/jpeg',
          });
        }
        if (refBuffers.length >= 3) break;
      }
    }
    if (refBuffers.length >= 3) break;
  }
  return refBuffers;
}

function runCli(argv) {
  const args = argv.slice(2);
  if (!args.includes('--prune')) {
    console.error('Usage: node src/generated-image-archive.js --prune --state-dir <path> [--config <config.json>] [--retention-days <N>] [--json]');
    process.exitCode = 2;
    return;
  }
  const parseOpt = (flag) => {
    const prefix = `${flag}=`;
    for (let i = 0; i < args.length; i += 1) {
      const arg = String(args[i] ?? '');
      if (arg === flag) {
        const next = i + 1 < args.length ? String(args[i + 1] ?? '') : '';
        if (!next || next.startsWith('--')) {
          return { present: true, missing: true, value: '' };
        }
        return { present: true, missing: false, value: next };
      }
      if (arg.startsWith(prefix)) {
        const val = arg.slice(prefix.length);
        if (!val) return { present: true, missing: true, value: '' };
        return { present: true, missing: false, value: val };
      }
    }
    return { present: false, missing: false, value: '' };
  };
  const stateDirOpt = parseOpt('--state-dir');
  const configOpt = parseOpt('--config');
  const daysOpt = parseOpt('--retention-days');
  for (const [flag, parsed] of [
    ['--state-dir', stateDirOpt],
    ['--config', configOpt],
    ['--retention-days', daysOpt],
  ]) {
    if (parsed.missing) {
      console.error(`[gen-image-archive] 参数 ${flag} 缺少值，为防误删已中止清理`);
      process.exitCode = 2;
      return;
    }
  }
  const stateDir = stateDirOpt.value
    || (process.env.QQ_CAT_DATA_DIR ? path.join(process.env.QQ_CAT_DATA_DIR, 'state') : path.resolve(process.cwd(), 'state'));
  const explicitConfigArg = configOpt.value;
  const rawConfigPath = explicitConfigArg
    || (process.env.QQ_CAT_DATA_DIR ? path.join(process.env.QQ_CAT_DATA_DIR, 'config.json') : '');
  const configPath = rawConfigPath ? path.resolve(rawConfigPath) : '';
  const hasRetentionOverride = daysOpt.present;
  let overrideDays = null;
  if (hasRetentionOverride) {
    const parsedDays = Number(daysOpt.value);
    if (!Number.isFinite(parsedDays) || parsedDays <= 0) {
      console.error(`[gen-image-archive] 无效的 --retention-days 参数: ${daysOpt.value}`);
      process.exitCode = 2;
      return;
    }
    overrideDays = parsedDays;
  }
  let cfg = {};
  if (!hasRetentionOverride && configPath) {
    if (!fs.existsSync(configPath)) {
      if (explicitConfigArg) {
        console.error(`[gen-image-archive] 配置文件不存在，为防误删已中止清理: ${configPath}`);
        process.exitCode = 1;
        return;
      }
    } else {
      try {
        const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('根配置必须是 JSON 对象');
        }
        cfg = parsed;
      } catch (error) {
        console.error(`[gen-image-archive] 配置文件解析失败，为防误删已中止清理 (${configPath}): ${error?.message ?? error}`);
        process.exitCode = 1;
        return;
      }
    }
  }
  const jsonMode = args.includes('--json');
  const archive = createGeneratedImageArchive({
    stateDir,
    getCfg: () => cfg,
    log: (msg) => { if (!jsonMode) console.log(msg); },
  });
  let res;
  try {
    res = archive.pruneExpired({
      force: true,
      ...(overrideDays !== null ? { retentionDays: overrideDays } : {}),
    });
  } catch (error) {
    console.error(`[gen-image-archive] 清理中止：${error?.message ?? error}`);
    process.exitCode = 1;
    return;
  }
  if (args.includes('--json')) {
    console.log(JSON.stringify(res));
  } else {
    console.log(`[gen-image-archive] prune ok: scanned=${res.scanned} removed=${res.removed} orphans=${res.removedOrphans} missing=${res.removedMissing} freedKB=${Math.round(res.freedBytes / 1024)} remaining=${res.remaining} retentionDays=${res.retentionDays} cutoff=${res.cutoffIso}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli(process.argv);
}
