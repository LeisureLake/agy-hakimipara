/**
 * 基米求真 · 辟谣检测管理路由 (src/routes/fact-check.js)
 */
import path from 'node:path';
import { DEFAULT_FACT_CHECK_CONFIG, detectFactCheckTrigger, normalizeFactCheckConfig, } from '../fact-check.js';
export function createFactCheckRoutes(ctx) {
    const getFcCfg = () => normalizeFactCheckConfig(ctx.cfg?.socialV2?.factCheck ?? DEFAULT_FACT_CHECK_CONFIG);
    const requireAdmin = (req, sendJson) => {
        if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
            sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
            return false;
        }
        return true;
    };
    return async function handleFactCheckRoutes(req, _res, url, { readBody, sendJson }) {
        if (req.method === 'GET' && url.pathname === '/api/fact-check/config') {
            if (!requireAdmin(req, sendJson))
                return true;
            sendJson({ ok: true, config: getFcCfg() });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/fact-check/config') {
            if (!requireAdmin(req, sendJson))
                return true;
            const body = await readBody();
            const incoming = body && typeof body.config === 'object' && body.config ? body.config : body;
            const next = normalizeFactCheckConfig(incoming, getFcCfg());
            const configFile = path.join(ctx.ROOT, 'config.json');
            const file = ctx.readConfigObject(configFile);
            file.socialV2 = file.socialV2 && typeof file.socialV2 === 'object' ? file.socialV2 : {};
            file.socialV2.factCheck = next;
            ctx.atomicWriteJson(configFile, file);
            ctx.cfg.socialV2 = ctx.cfg.socialV2 && typeof ctx.cfg.socialV2 === 'object' ? ctx.cfg.socialV2 : {};
            ctx.cfg.socialV2.factCheck = next;
            ctx.log?.(`控制台：已保存基米求真配置 (enabled=${next.enabled}, autoSniff=${next.autoSniff})`);
            sendJson({ ok: true, config: next });
            return true;
        }
        if (req.method === 'GET' && url.pathname === '/api/fact-check/records') {
            if (!requireAdmin(req, sendJson))
                return true;
            const items = ctx.factCheckStore ? ctx.factCheckStore.listRecords(30) : [];
            sendJson({ ok: true, items });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/fact-check/records/clear') {
            if (!requireAdmin(req, sendJson))
                return true;
            if (ctx.factCheckStore)
                ctx.factCheckStore.clearRecords();
            sendJson({ ok: true });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/fact-check/test-detect') {
            if (!requireAdmin(req, sendJson))
                return true;
            const body = await readBody();
            const text = String(body?.text || '').trim();
            if (!text) {
                sendJson({ ok: false, error: '请输入要模拟检测的消息内容' }, 400);
                return true;
            }
            const res = detectFactCheckTrigger({
                plainContent: text,
                textContent: text,
                hasForward: Boolean(body?.hasForward),
                hasMedia: Boolean(body?.hasMedia),
                config: getFcCfg(),
                ignoreGate: true,
            });
            const cached = res.fingerprint && ctx.factCheckStore
                ? ctx.factCheckStore.lookupCache(res.fingerprint, getFcCfg().cacheHours)
                : null;
            sendJson({ ok: true, ...res, cached });
            return true;
        }
        return false;
    };
}
