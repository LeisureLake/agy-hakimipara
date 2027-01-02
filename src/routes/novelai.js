import { createNovelStore, NovelError, novelUsage } from '../v5/novelai-settings.js';

export function createNovelRoutes(ctx) {
    return async (req, res, url, { readBody, sendJson, isLoopback, consoleAuthenticated }) => {
        if (url.pathname !== '/api/novelai/config') return false;
        res.setHeader?.('Cache-Control', 'no-store');
        const fail = (error, status) => {
            sendJson({ ok: false, error }, status);
            return true;
        };
        if (!isLoopback || consoleAuthenticated !== true || req.headers['x-agent-token'] !== undefined ||
            req.headers['x-agent-call'] !== undefined)
            return fail('仅本机已登录的管理员控制台可设置 NovelAI。', 403);
        if (!['GET', 'POST'].includes(req.method)) return fail('请求方法不支持。', 405);
        try {
            const store = createNovelStore(ctx.STATE_DIR);
            let data;
            if (req.method === 'POST') {
                const body = await readBody({ maxBytes: 16384 });
                if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('设置格式错误。', 400);
                data = store.save(body);
            } else {
                data = store.read();
            }
            // A damaged usage file blocks generation, never disabling or forgetting a credential.
            let used = null;
            try { used = novelUsage(ctx.STATE_DIR, Date.now()).used; } catch { /* reported as unavailable */ }
            sendJson({ ok: true, ...data, used });
            return true;
        } catch (err) {
            if (err instanceof NovelError) return fail(err.message, 400);
            return fail('无法读写 NovelAI 设置，请检查文件权限和输入长度。', 500);
        }
    };
}
