import { filterStickerEntries, formatStickerList } from '../sticker-lib.js';
export async function handleStickerAdmin(ctx, req, url, { readBody, sendJson }) {
    if (req.method === 'GET' && url.pathname === '/api/stickers') {
        const query = String(url.searchParams.get('query') ?? '').trim();
        const pack = String(url.searchParams.get('pack') ?? '').trim();
        const maxCount = Math.max(1, Number(ctx.cfg.socialV2?.sticker?.maxListCount) || 250);
        const rawCount = url.searchParams.get('count') ?? url.searchParams.get('limit');
        const count = Math.min(500, Math.max(1, Math.min(Number(rawCount) || 30, maxCount)));
        try {
            const synced = await ctx.syncStickerLibrary(false);
            const visible = typeof ctx.getVisibleStickerEntries === 'function'
                ? ctx.getVisibleStickerEntries(synced?.entries ?? ctx.stickerEntries)
                : filterStickerEntries(synced?.entries ?? ctx.stickerEntries, {
                    includeBuiltin: ctx.cfg.socialV2?.sticker?.includeBuiltinStickers !== false,
                });
            const list = formatStickerList(visible, query, count, '', { pack });
            sendJson({
                ok: true,
                ...list,
                syncedAt: synced?.syncedAt ?? ctx.stickerSyncedAt,
                fromCache: synced?.fromCache ?? false,
                writable: ctx.stickerStoreWritable,
            });
        }
        catch (errorValue) {
            const error = errorValue;
            sendJson({ ok: false, error: `获取表情失败：${error?.message ?? error}` }, 500);
        }
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/stickers/sync') {
        try {
            const synced = await ctx.syncStickerLibrary(true);
            sendJson({
                ok: true,
                total: synced?.entries?.length ?? ctx.stickerEntries.length,
                syncedAt: synced?.syncedAt ?? ctx.stickerSyncedAt,
            });
        }
        catch (errorValue) {
            const error = errorValue;
            sendJson({ ok: false, error: `同步表情失败：${error?.message ?? error}` }, 500);
        }
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/stickers/note') {
        const body = await readBody();
        const stickerId = String(body.stickerId ?? '').trim();
        const note = body.note !== undefined && body.note !== null ? String(body.note).trim().slice(0, 200) : undefined;
        const tags = body.tags !== undefined && body.tags !== null
            ? Array.isArray(body.tags)
                ? body.tags
                    .map(String)
                    .map((s) => s.trim())
                    .filter(Boolean)
                    .slice(0, 20)
                : []
            : undefined;
        const usage = body.usage !== undefined && body.usage !== null
            ? String(body.usage).trim().slice(0, 200)
            : undefined;
        if (!stickerId) {
            sendJson({ ok: false, error: 'stickerId 不能为空' }, 400);
            return true;
        }
        const entry = ctx.applyStickerNoteV2(stickerId, note, tags, usage);
        if (!entry) {
            sendJson({ ok: false, error: `找不到表情 ${stickerId}` }, 404);
            return true;
        }
        sendJson({ ok: true, sticker: entry });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/stickers/remark') {
        const body = await readBody();
        const stickerId = String(body.stickerId ?? '').trim();
        if (!stickerId) {
            sendJson({ ok: false, error: 'stickerId 不能为空' }, 400);
            return true;
        }
        try {
            const entry = await ctx.setStickerRemarkV2(stickerId, String(body.remark ?? ''));
            sendJson({ ok: true, sticker: entry });
        }
        catch (errorValue) {
            const error = errorValue;
            sendJson({ ok: false, error: `修改备注失败：${error?.message ?? error}` }, 500);
        }
        return true;
    }
    return false;
}
