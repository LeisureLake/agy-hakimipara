import { fallbackChannel } from '../runtime-error-telemetry.js';
import { createHmac, randomBytes } from 'node:crypto';
import { normalizeSilenceJudgeConfig } from '../silence-judge.js';
import { hasInsecureFallbackKey, protectSemanticAuxKeys } from '../semantic-backend.js';
import { memoryChannelError } from './semantic-memory-channel.js';
import path from 'node:path';
export function createModelEdits(normFn, maskFn) {
    // 列表版本随顺序、启停或密钥变动而改变。进程密钥仅驻留内存，重启后旧表单需刷新。
    const revisionKey = randomBytes(32);
    const fallbackRevision = (sem) => createHmac('sha256', revisionKey)
        .update(JSON.stringify(sem?.openaiFallbacks ?? []))
        .digest('hex');
    const maskedConfig = (sem) => ({
        ...maskFn(sem),
        openaiFallbacksRevision: fallbackRevision(sem),
    });
    function rejectStaleList(sendJson) {
        sendJson({ ok: false, error: '备用列表已变更，草稿已保留。请点击“重载备用列表”后重试' }, 409);
        return true;
    }
    function acceptFallbackEdit(patch, previous, sendJson) {
        if (patch) {
            const error = memoryChannelError(normFn(patch, previous), patch);
            if (error) {
                sendJson({ ok: false, error }, 400);
                return false;
            }
        }
        if (!patch || !Object.hasOwn(patch, 'openaiFallbacks'))
            return true;
        if (patch.openaiFallbacksRevision !== fallbackRevision(previous)) {
            rejectStaleList(sendJson);
            return false;
        }
        const rows = patch.openaiFallbacks;
        const normalized = Array.isArray(rows)
            ? normFn({ openaiFallbacks: rows }, previous).openaiFallbacks
            : null;
        if (!Array.isArray(rows) || !normalized || normalized.length !== rows.length) {
            sendJson({ ok: false, error: '请检查备用模型配置，最多可添加 5 个有效通道' }, 400);
            return false;
        }
        const unsafe = normalized.findIndex(hasInsecureFallbackKey);
        if (unsafe !== -1) {
            sendJson({
                ok: false,
                error: `备用模型 ${unsafe + 1} 不能通过非回环 HTTP 地址发送密钥，请改用 HTTPS 或清除密钥`,
            }, 400);
            return false;
        }
        return true;
    }
    return { fallbackRevision, maskedConfig, rejectStaleList, acceptFallbackEdit };
}
export async function handleSettings({ url, req, sendJson, botPermissions, cfg, readBody, log, ctx, silenceJudge, ROOT, readConfigObject, atomicWriteJson, }) {
    if (url.pathname === '/api/permissions') {
        if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
            sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
            return true;
        }
        if (req.method === 'GET') {
            sendJson({ ok: true, config: botPermissions.getConfig(), allowGroups: cfg.allow?.groups || [] });
            return true;
        }
        if (req.method === 'POST') {
            const body = await readBody();
            const next = await (botPermissions.updateConfig.async ?? botPermissions.updateConfig)(body && typeof body === 'object' ? body : {});
            log('控制台：三维 QQ 动作权限矩阵已更新并热生效');
            import('../client-ls-runner.js')
                .then((m) => m.refreshClientLsOnebotMcp?.({ fetchImpl: ctx.fetchImpl || fetch, log }))
                .catch((cause) => fallbackChannel.publish('v5.memory-model-routes:fallback:handleSettings.then', cause));
            sendJson({ ok: true, config: next });
            return true;
        }
    }
    if (url.pathname === '/api/silence-judge') {
        if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
            sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
            return true;
        }
        if (req.method === 'GET') {
            sendJson({ ok: true, stats: silenceJudge.getStats(), config: silenceJudge.getConfig() });
            return true;
        }
        if (req.method === 'POST') {
            const body = await readBody();
            if (body?.resetStats === true)
                silenceJudge.resetStats();
            const next = silenceJudge.updateConfig(body && typeof body === 'object' ? body : {});
            const configFile = path.join(ROOT, 'config.json');
            const file = readConfigObject(configFile);
            file.socialV2 = { ...(file.socialV2 ?? {}), silenceJudge: next };
            atomicWriteJson(configFile, file);
            if (!cfg.socialV2 || typeof cfg.socialV2 !== 'object')
                cfg.socialV2 = {};
            cfg.socialV2.silenceJudge = next;
            log(`控制台：沉默轮旁路判官已更新 (mode=${next.mode}, threshold=${next.threshold}, driver=${next.judgeDriver})`);
            sendJson({ ok: true, config: next, stats: silenceJudge.getStats() });
            return true;
        }
    }
    return false;
}
export async function handleModelHub({ req, sendJson, cfg, maskedConfig, silenceJudge, readBody, getCfg, acceptFallbackEdit, ROOT, readConfigObject, normFn, atomicWriteJson, ctx, sqliteMemory, log, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const buildSnapshot = () => {
        const cg = cfg.socialV2?.contextGovernance || {};
        const aff = cfg.socialV2?.affection || {};
        return {
            ok: true,
            semanticAux: maskedConfig(cfg.semanticAux),
            silenceJudge: silenceJudge.getConfig(),
            silenceStats: silenceJudge.getStats(),
            tasks: {
                sleepLlmEnabled: Boolean(cfg.semanticAux?.sleepLlmEnabled),
                rolloverAutoSummary: cg.compressMode !== 'zero_token',
                affectionAutoBg: Boolean(aff.autoBackgroundEval),
            },
        };
    };
    if (req.method === 'GET') {
        sendJson(buildSnapshot());
        return true;
    }
    if (req.method === 'POST') {
        const body = (await readBody()) || {};
        cfg = getCfg();
        if (!acceptFallbackEdit(body.semanticAux, cfg.semanticAux, sendJson))
            return true;
        const configFile = path.join(ROOT, 'config.json');
        const file = { ...readConfigObject(configFile) };
        const social = {};
        const stageSocial = (key, patch) => {
            social[key] = { ...cfg.socialV2?.[key], ...patch };
            file.socialV2 = { ...file.socialV2, [key]: { ...file.socialV2?.[key], ...patch } };
        };
        if (body.silenceJudge && typeof body.silenceJudge === 'object' && !Array.isArray(body.silenceJudge)) {
            stageSocial('silenceJudge', normalizeSilenceJudgeConfig({ ...silenceJudge.getConfig(), ...body.silenceJudge }));
        }
        // 交给同一规范化器合并部分更新，保留旧表单未提交的向量、密钥和备用字段。
        const patchSem = body.semanticAux && typeof body.semanticAux === 'object' && !Array.isArray(body.semanticAux)
            ? { ...body.semanticAux }
            : {};
        if (body.tasks && typeof body.tasks === 'object' && !Array.isArray(body.tasks)) {
            if (typeof body.tasks.sleepLlmEnabled === 'boolean') {
                patchSem.sleepLlmEnabled = body.tasks.sleepLlmEnabled;
            }
            if (typeof body.tasks.rolloverAutoSummary === 'boolean') {
                const modeVal = body.tasks.rolloverAutoSummary ? 'auto' : 'zero_token';
                stageSocial('contextGovernance', { compressMode: modeVal, privateCompressMode: modeVal });
            }
            if (typeof body.tasks.affectionAutoBg === 'boolean') {
                stageSocial('affection', { autoBackgroundEval: body.tasks.affectionAutoBg });
            }
        }
        const nextSem = Object.keys(patchSem).length ? normFn(patchSem, cfg.semanticAux) : null;
        if (nextSem)
            file.semanticAux = nextSem;
        atomicWriteJson(configFile, file, { allowInPlace: false });
        if (nextSem) {
            protectSemanticAuxKeys(nextSem, ctx.rememberProtectedCredential);
            cfg.semanticAux = nextSem;
        }
        if (Object.keys(social).length)
            Object.assign((cfg.socialV2 ??= {}), social);
        if (social.silenceJudge)
            silenceJudge.updateConfig(social.silenceJudge);
        if (social.affection)
            sqliteMemory?.setAffectionConfig?.(social.affection);
        if (body.resetStats === true)
            silenceJudge.resetStats();
        log(`控制台：小模型与唤醒预判中枢已更新 (aux=${Boolean(cfg.semanticAux?.enabled)}, sj=${cfg.socialV2?.silenceJudge?.mode}/${cfg.socialV2?.silenceJudge?.judgeDriver})`);
        sendJson(buildSnapshot());
        return true;
    }
    return false;
}
export async function handleSemanticAux({ req, sendJson, currentEmbeddingModelLabel, url, maskedConfig, cfg, sqliteMemory, silenceJudge, readBody, getCfg, acceptFallbackEdit, normFn, ROOT, readConfigObject, atomicWriteJson, ctx, semanticAux, log, fallbackRevision, rejectStaleList, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const resolveActiveEmbedModel = () => {
        const lbl = typeof currentEmbeddingModelLabel === 'function'
            ? String(currentEmbeddingModelLabel() || '').trim()
            : '';
        return lbl && lbl !== 'none' ? lbl : '';
    };
    const embeddingStats = (model) => sqliteMemory?.getEmbeddingStats?.(model) || {
        totalFacts: 0,
        embeddedFacts: 0,
        missingFacts: 0,
        mismatchedFacts: 0,
        models: [],
    };
    if (req.method === 'GET' && url.pathname === '/api/semantic-aux') {
        const activeModel = resolveActiveEmbedModel();
        sendJson({
            ok: true,
            config: maskedConfig(cfg.semanticAux),
            embeddingStats: embeddingStats(activeModel),
            silenceStats: silenceJudge?.getStats?.() || {},
        });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/semantic-aux') {
        const body = await readBody();
        cfg = getCfg();
        if (!acceptFallbackEdit(body, cfg.semanticAux, sendJson))
            return true;
        const next = normFn(body && typeof body === 'object' ? body : {}, cfg.semanticAux);
        const configFile = path.join(ROOT, 'config.json');
        const file = { ...readConfigObject(configFile) };
        file.semanticAux = next;
        atomicWriteJson(configFile, file, { allowInPlace: false });
        protectSemanticAuxKeys(next, ctx.rememberProtectedCredential);
        cfg.semanticAux = next;
        const activeModel = resolveActiveEmbedModel();
        let autoSynced = null;
        if (next.enabled &&
            next.embeddingEnabled &&
            next.embeddingBackend === 'local-hash' &&
            semanticAux &&
            typeof sqliteMemory?.syncMissingEmbeddings === 'function') {
            try {
                const modelLabel = activeModel || 'local-hash-256d';
                autoSynced = await sqliteMemory.syncMissingEmbeddings({
                    embedFn: (txt) => semanticAux.embedText(txt),
                    modelName: modelLabel,
                    limit: 500,
                });
            }
            catch (cause) {
                fallbackChannel.publish('routes.memory-v2:fallback:handleMemoryV2Routes.syncMissingEmbeddings', cause);
            }
        }
        log(`控制台：可选语义增强配置已更新 (enabled=${next.enabled}, backend=${next.backend}, embed=${next.embeddingEnabled ? next.embeddingBackend : 'off'})`);
        sendJson({
            ok: true,
            config: maskedConfig(next),
            autoSynced,
            embeddingStats: embeddingStats(activeModel),
        });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/semantic-aux/test') {
        if (!semanticAux) {
            sendJson({ ok: false, error: '语义辅助客户端未初始化' }, 503);
            return true;
        }
        let body = {};
        try {
            body = await readBody();
        }
        catch {
            body = {};
        }
        const { openaiFallbacksRevision: revision, ...overrides } = body || {};
        const stale = () => revision !== undefined && revision !== fallbackRevision(getCfg().semanticAux);
        if (stale())
            return rejectStaleList(sendJson);
        // 旧版主通道表单不应悄悄使用已保存的备用列表。空请求仍测试已保存的完整顺序。
        const overrideCfg = Object.keys(overrides).length ? { openaiFallbacks: [], ...overrides } : null;
        const testRes = await semanticAux.testConnectivity(overrideCfg);
        if (stale())
            return rejectStaleList(sendJson);
        sendJson(testRes, 200);
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/semantic-aux/sync-embeddings') {
        if (!semanticAux || !sqliteMemory?.syncMissingEmbeddings) {
            sendJson({ ok: false, error: '向量索引模块未就绪' }, 503);
            return true;
        }
        const body = await readBody();
        const forceAll = body?.rebuild === true || body?.forceAll === true;
        const limit = Math.min(2000, Math.max(1, Number(body?.limit) || (forceAll ? 500 : 200)));
        const modelLabel = resolveActiveEmbedModel();
        const syncRes = await sqliteMemory.syncMissingEmbeddings({
            embedFn: (txt) => semanticAux.embedText(txt),
            modelName: modelLabel,
            limit,
            includeMismatched: body?.includeMismatched !== false,
            forceAll,
        });
        sendJson({ ok: true, ...syncRes, embeddingStats: sqliteMemory.getEmbeddingStats(modelLabel) });
        return true;
    }
    sendJson({ ok: false, error: 'not found' }, 404);
    return true;
}
