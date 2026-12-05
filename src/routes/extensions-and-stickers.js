/**
 * 热插拔扩展与表情包批量运维 HTTP 路由模块 (src/routes/extensions-and-stickers.js)
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  computeImageDHash,
  findDuplicateStickers,
  importStickerBatch,
  runStickerBatchAutoTag,
} from '../sticker-ops.js';

function readJsonBodyWithLimit(req, maxBytes = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const finishErr = (msg) => {
      if (settled) return;
      settled = true;
      reject(new Error(msg));
    };
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        finishErr(`请求体过大（上限 ${Math.round(maxBytes / (1024 * 1024))}MB）`);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('JSON 请求体格式无效'));
      }
    });
    req.on('error', (err) => finishErr(err?.message || '读取请求失败'));
  });
}

function isInsideDir(baseDir, targetPath) {
  const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * 创建热插拔扩展与表情包运维路由处理器。
 * @param {object} ctx
 */
export function createExtensionsAndStickersRoutes(ctx) {
  const {
    extensionManager,
    getStickerEntries,
    setStickerEntries,
    syncStickerLibrary,
    saveStickerStoreSafe,
    readStickerImageBuffer,
    USER_STICKERS_DIR,
    log = () => {},
  } = ctx;

  return async function handleExtensionsAndStickersRoutes(req, _res, url, { readBody, sendJson }) {
    const isExtRoute = url.pathname === '/api/extensions' || url.pathname.startsWith('/api/extensions/');
    const isStickerOpsRoute = url.pathname === '/api/stickers/batch-import'
      || url.pathname === '/api/stickers/dedup-scan'
      || url.pathname === '/api/stickers/auto-tag';

    if (!isExtRoute && !isStickerOpsRoute) return false;

    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
      sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
      return true;
    }

    if (isExtRoute) {
      if (!extensionManager) {
        sendJson({ ok: false, error: '扩展加载器未启用' }, 503);
        return true;
      }
      if (req.method === 'GET' && url.pathname === '/api/extensions') {
        sendJson({
          ok: true,
          extensions: extensionManager.list(),
          stats: extensionManager.getStats(),
        });
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/extensions/reload') {
        const list = await extensionManager.reload();
        log(`控制台：已热重载扩展目录 (${list.length} 个插件)`);
        sendJson({ ok: true, extensions: list, stats: extensionManager.getStats() });
        return true;
      }
      if (req.method === 'POST' && url.pathname === '/api/extensions/toggle') {
        const body = await readBody();
        const id = String(body?.id ?? '').trim();
        const enabled = body?.enabled === true;
        const res = extensionManager.setEnabled(id, enabled);
        if (!res.ok) {
          sendJson(res, 404);
          return true;
        }
        log(`控制台：扩展 ${id} 已${enabled ? '启用' : '停用'}`);
        sendJson({ ok: true, ...res, extensions: extensionManager.list(), stats: extensionManager.getStats() });
        return true;
      }
      sendJson({ ok: false, error: 'not found' }, 404);
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/stickers/batch-import') {
      try {
        const body = await readJsonBodyWithLimit(req, 20 * 1024 * 1024);
        const files = Array.isArray(body?.files) ? body.files : [];
        const pack = String(body?.pack || 'custom').trim();
        const maxDistance = body?.maxDistance !== undefined ? Number(body.maxDistance) : 6;
        if (typeof syncStickerLibrary === 'function') {
          await syncStickerLibrary(false).catch(() => null);
        }
        const curEntries = typeof getStickerEntries === 'function' ? getStickerEntries() : [];
        const res = importStickerBatch({
          files,
          pack,
          userStickersDir: USER_STICKERS_DIR,
          existingEntries: curEntries,
          maxDistance,
        });
        if (res.imported.length > 0) {
          const nextEntries = [...curEntries];
          const seen = new Set(nextEntries.map((e) => e.id));
          for (const entry of res.imported) {
            if (!seen.has(entry.id)) {
              nextEntries.push(entry);
              seen.add(entry.id);
            }
          }
          setStickerEntries?.(nextEntries);
          if (typeof syncStickerLibrary === 'function') {
            await syncStickerLibrary(true).catch(() => null);
          }
          saveStickerStoreSafe?.();
        }
        log(`控制台：批量导入表情包 pack=${res.pack}，成功 ${res.importedCount} 张，跳过 ${res.skippedCount} 张`);
        sendJson({ ok: true, ...res, total: typeof getStickerEntries === 'function' ? getStickerEntries().length : 0 });
      } catch (err) {
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400);
      }
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/stickers/dedup-scan') {
      try {
        const body = await readBody();
        const dryRun = body?.dryRun !== false;
        const maxDistance = body?.maxDistance !== undefined ? Number(body.maxDistance) : 6;
        if (typeof syncStickerLibrary === 'function') {
          await syncStickerLibrary(false).catch(() => null);
        }
        const entries = typeof getStickerEntries === 'function' ? [...getStickerEntries()] : [];
        let hashedCount = 0;
        if (typeof readStickerImageBuffer === 'function') {
          for (const e of entries) {
            if (e.dhash && e.md5) continue;
            if (hashedCount >= 120) break;
            try {
              const media = await readStickerImageBuffer(e);
              if (media?.buffer && Buffer.isBuffer(media.buffer)) {
                if (!e.md5) e.md5 = crypto.createHash('md5').update(media.buffer).digest('hex').toUpperCase();
                if (!e.dhash) e.dhash = computeImageDHash(media.buffer);
                hashedCount += 1;
              }
            } catch {}
          }
        }
        const report = findDuplicateStickers(entries, { maxDistance });
        let removedCount = 0;
        let removedFiles = 0;
        if (!dryRun && report.totalDuplicates > 0) {
          const dupIds = new Set();
          for (const g of report.groups) {
            for (const d of g.duplicates) dupIds.add(d.id);
          }
          const filtered = entries.filter((e) => !dupIds.has(e.id));
          removedCount = entries.length - filtered.length;
          if (USER_STICKERS_DIR) {
            for (const id of dupIds) {
              if (!String(id).startsWith('local:')) continue;
              const rel = String(id).slice('local:'.length);
              const abs = path.resolve(USER_STICKERS_DIR, rel);
              if (isInsideDir(USER_STICKERS_DIR, abs) && fs.existsSync(abs)) {
                try {
                  fs.unlinkSync(abs);
                  removedFiles += 1;
                } catch {}
              }
            }
          }
          setStickerEntries?.(filtered);
          saveStickerStoreSafe?.();
        } else if (hashedCount > 0) {
          saveStickerStoreSafe?.();
        }
        log(`控制台：表情包 dHash 去重扫描完成 (dryRun=${dryRun}, 重复=${report.totalDuplicates}, 清理=${removedCount})`);
        sendJson({ ok: true, dryRun, hashedCount, removedCount, removedFiles, ...report });
      } catch (err) {
        sendJson({ ok: false, error: err?.message ?? String(err) }, 500);
      }
      return true;
    }

    if (req.method === 'POST' && url.pathname === '/api/stickers/auto-tag') {
      try {
        const body = await readBody();
        const limit = Math.min(100, Math.max(1, Number(body?.limit) || 30));
        if (typeof syncStickerLibrary === 'function') {
          await syncStickerLibrary(false).catch(() => null);
        }
        const entries = typeof getStickerEntries === 'function' ? getStickerEntries() : [];
        const result = await runStickerBatchAutoTag({
          entries,
          readImageBuffer: readStickerImageBuffer,
          limit,
        });
        if (result.updatedCount > 0) {
          saveStickerStoreSafe?.();
        }
        log(`控制台：表情包批量自动打标完成，补标 ${result.updatedCount}/${result.candidates} 条`);
        sendJson({ ok: true, ...result });
      } catch (err) {
        sendJson({ ok: false, error: err?.message ?? String(err) }, 500);
      }
      return true;
    }

    return false;
  };
}
