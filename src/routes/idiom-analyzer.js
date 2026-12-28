/**
 * 内置「扩展与玩法 · 成语解析」管理路由 (src/routes/idiom-analyzer.js)
 */
import path from 'node:path';
import { DEFAULT_IDIOM_ANALYZER_CONFIG, clearCustomIdiomDict, detectIdiomTrigger, formatIdiomNotFoundReply, formatLocalIdiomReply, getIdiomDictMeta, initCustomIdiomDict, normalizeIdiomAnalyzerConfig, resolveIdiomEntry, saveCustomIdiomDict, } from '../idiom-analyzer.js';
export function createIdiomAnalyzerRoutes(ctx) {
    const getCfg = () => normalizeIdiomAnalyzerConfig(ctx.cfg?.socialV2?.idiomAnalyzer ?? DEFAULT_IDIOM_ANALYZER_CONFIG);
    const customDictFile = path.join(ctx.STATE_DIR || path.join(ctx.ROOT, 'state'), 'idiom-custom-dict.json');
    initCustomIdiomDict(customDictFile);
    const requireAdmin = (req, sendJson) => {
        if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
            sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
            return false;
        }
        return true;
    };
    return async function handleIdiomAnalyzerRoutes(req, _res, url, { readBody, sendJson }) {
        if (req.method === 'GET' && url.pathname === '/api/idiom-analyzer/config') {
            if (!requireAdmin(req, sendJson))
                return true;
            const dictMeta = getIdiomDictMeta();
            sendJson({ ok: true, config: getCfg(), dictCount: dictMeta.totalCount, dictMeta });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/idiom-analyzer/config') {
            if (!requireAdmin(req, sendJson))
                return true;
            const body = await readBody();
            const incoming = body && typeof body.config === 'object' && body.config ? body.config : body;
            const next = normalizeIdiomAnalyzerConfig(incoming, getCfg());
            const configFile = path.join(ctx.ROOT, 'config.json');
            const file = ctx.readConfigObject(configFile);
            file.socialV2 = file.socialV2 && typeof file.socialV2 === 'object' ? file.socialV2 : {};
            file.socialV2.idiomAnalyzer = next;
            ctx.atomicWriteJson(configFile, file);
            ctx.cfg.socialV2 = ctx.cfg.socialV2 && typeof ctx.cfg.socialV2 === 'object' ? ctx.cfg.socialV2 : {};
            ctx.cfg.socialV2.idiomAnalyzer = next;
            ctx.log?.(`控制台：已保存成语解析配置 (enabled=${next.enabled}, keywords=${next.triggerKeywords.length}, whitelist=${next.llmWhitelist.length})`);
            const dictMeta = getIdiomDictMeta();
            sendJson({ ok: true, config: next, dictCount: dictMeta.totalCount, dictMeta });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/idiom-analyzer/dict/upload') {
            if (!requireAdmin(req, sendJson))
                return true;
            return importDictionary(ctx, customDictFile, readBody, sendJson);
        }
        if (req.method === 'POST' && url.pathname === '/api/idiom-analyzer/dict/reset') {
            if (!requireAdmin(req, sendJson))
                return true;
            const res = clearCustomIdiomDict(customDictFile);
            ctx.log?.('控制台：已清除自定义成语数据源，恢复仅用内置词典');
            sendJson({ ok: true, dictMeta: res.meta });
            return true;
        }
        if (req.method === 'GET' && url.pathname === '/api/idiom-analyzer/records') {
            if (!requireAdmin(req, sendJson))
                return true;
            const items = ctx.idiomHistoryStore ? ctx.idiomHistoryStore.listRecords(30) : [];
            sendJson({ ok: true, items });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/idiom-analyzer/records/clear') {
            if (!requireAdmin(req, sendJson))
                return true;
            if (ctx.idiomHistoryStore)
                ctx.idiomHistoryStore.clearRecords();
            sendJson({ ok: true });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/idiom-analyzer/test') {
            if (!requireAdmin(req, sendJson))
                return true;
            const body = await readBody();
            const text = String(body?.text || '').trim();
            if (!text) {
                sendJson({ ok: false, error: '请输入要试测的成语或消息文案' }, 400);
                return true;
            }
            const cfg = getCfg();
            const isOwner = body?.isOwner === true;
            const userId = String(body?.userId || '').trim();
            const trig = detectIdiomTrigger({
                plainContent: text,
                textContent: text,
                config: cfg,
                isOwner,
                userId,
                ignoreGate: true,
            });
            if (!trig.triggered || !trig.word) {
                // 控制台直接输入成语本身时，也允许直接查词预览
                const directWord = text.replace(/^\/成语\s*/u, '').trim();
                const directEntry = directWord && /^[\u4e00-\u9fff·]{2,12}$/.test(directWord)
                    ? await resolveIdiomEntry(directWord, { enableOnline: cfg.enableOnlineLookup })
                    : null;
                if (directEntry) {
                    sendJson({
                        ok: true,
                        triggered: true,
                        mode: 'direct-preview',
                        word: directEntry.word,
                        useLlm: false,
                        source: directEntry.source,
                        preview: formatLocalIdiomReply(directEntry, {
                            showDerivation: cfg.showDerivation,
                            prefix: cfg.replyPrefix,
                        }),
                    });
                    return true;
                }
                sendJson({
                    ok: true,
                    ...trig,
                    source: '',
                    preview: '',
                });
                return true;
            }
            const entry = await resolveIdiomEntry(trig.word, { enableOnline: cfg.enableOnlineLookup });
            sendJson({
                ok: true,
                ...trig,
                source: entry?.source || 'not_found',
                preview: entry
                    ? formatLocalIdiomReply(entry, { showDerivation: cfg.showDerivation, prefix: cfg.replyPrefix })
                    : formatIdiomNotFoundReply(trig.word, { prefix: cfg.replyPrefix }),
            });
            return true;
        }
        return false;
    };
}
async function importDictionary(ctx, customDictFile, readBody, sendJson) {
    let body;
    try {
        body = await readBody({ maxBytes: 25_000_000 });
    }
    catch (error) {
        const err = error;
        sendJson({ ok: false, error: err?.message || '上传数据过大或格式错误' }, err?.statusCode || 400);
        return true;
    }
    const res = saveCustomIdiomDict({
        filePath: customDictFile,
        rawData: body?.data,
        fileName: body?.fileName,
        mode: body?.mode,
    });
    if (!res.ok) {
        sendJson({ ok: false, error: res.error || '导入失败', skipped: res.skipped || 0 }, 400);
        return true;
    }
    ctx.log?.(`控制台：已导入自定义成语数据源 (${res.meta.customFileName}, mode=${res.meta.customMode}, count=${res.count}, skipped=${res.skipped})`);
    sendJson({ ok: true, count: res.count, skipped: res.skipped, dictMeta: res.meta });
    return true;
}
