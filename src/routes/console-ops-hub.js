import { upgradeSummary } from '../v5/upgrade-assistant.js';
import { archiveJob } from '../v5/backup-archive.js';
import { mentionSettings } from '../v5/mention-guard.js';
import { ownerSettings } from '../v5/owner-control.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
const host = globalThis;
/**
 * 控制台运维中心聚合 HTTP 路由 (src/routes/console-ops-hub.js)
 *
 * 集中提供（全部写接口拒绝 x-agent-token，仅控制台管理员可用）：
 * - GET  /api/ops/decisions & POST /api/ops/decisions/clear（为什么没回 / 没画图 / 没发语音决策追踪）
 * - GET  /api/ops/active-turns-and-quotas & POST /api/ops/quotas/reset（活跃长任务与限流配额透明化）
 * - GET  /api/ops/config-snapshots & POST /api/ops/config-snapshots/restore（最近 5 次自动快照与一键回滚）
 * - POST /api/ops/migration/export & POST /api/ops/migration/import（脱敏换机迁移包）
 * - GET  /api/ops/session-workspace?key=...（单群/单好友一页式工作台聚合接口）
 * - GET  /api/console/asset?name=feedback-qr-light|feedback-qr-dark（MCP 单文件瘦身二维码按需拉取）
 */
import fs from 'node:fs';
import path from 'node:path';
import { CODE_ROOT } from '../runtime-paths.js';
import { parsePlatformKey } from '../platform-key.js';
import { maxBundleBytes, runMigrationRequest } from '../v5/migration-files.js';
import { createConfigSnapshotManager } from '../config-snapshots.js';
import { createDecisionTraceStore } from '../decision-trace.js';
const LAZY_ASSET_FILES = Object.freeze({
    'feedback-qr-light': { file: 'feedback-qq-group-qr-light.jpg', mime: 'image/jpeg' },
    'feedback-qr-dark': { file: 'feedback-qq-group-qr.jpg', mime: 'image/jpeg' },
});
const lazyAssetCache = new Map();
function isAdminRequest(req) {
    return !req.headers['x-agent-token'] && req.headers['x-agent-call'] === undefined;
}
function getDecisionStore(ctx) {
    if (ctx?.decisionTrace && typeof ctx.decisionTrace.list === 'function')
        return ctx.decisionTrace;
    if (!host.__hakimiDecisionTrace) {
        host.__hakimiDecisionTrace = createDecisionTraceStore({ maxEntries: 120 });
    }
    return host.__hakimiDecisionTrace;
}
const localManagers = new WeakMap();
function getSnapshotManager(ctx, request) {
    if (ctx?.configSnapshots && typeof ctx.configSnapshots.listSnapshots === 'function')
        return ctx.configSnapshots;
    const shared = host.__hakimiConfigSnapshots;
    if (!ctx?.ROOT)
        return shared || null;
    const stateDir = ctx.STATE_DIR || path.join(ctx.ROOT, 'state');
    const snapDir = path.resolve(stateDir, 'config-snapshots');
    const target = path.resolve(ctx.ROOT, 'config.json');
    for (const manager of [localManagers.get(ctx), shared]) {
        if (manager?.snapDir === snapDir && manager.configPath === target)
            return manager;
    }
    const manager = createConfigSnapshotManager({
        dataDir: ctx.ROOT, stateDir, maxSnapshots: 5, log: ctx.log || (() => { }),
    }, request);
    localManagers.set(ctx, manager);
    return manager;
}
function readJsonSafely(filePath) {
    try {
        if (!filePath)
            return null;
        return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    }
    catch {
        return null;
    }
}
// Legacy non-platform labels are display-only. Never use this fallback for permissions.
function displaySessionKind(key, parsed = parsePlatformKey(key)) {
    return parsed?.kind ?? (key.includes('group') ? 'group' : 'private');
}
function collectActiveTurns(ctx) {
    const now = Date.now();
    const byKey = new Map();
    const liveStatus = ctx?.isAgyBackend && typeof ctx?.api?.getLiveStatus === 'function' ? ctx.api.getLiveStatus() : null;
    const sessions = Array.isArray(liveStatus?.sessions) ? liveStatus.sessions : [];
    for (const s of sessions) {
        if (!s?.key)
            continue;
        const isActive = Boolean(s.active || s.busy || s.state === 'running' || s.status === 'running');
        if (!isActive)
            continue;
        const startedAt = Number(s.turnStartedAt || s.startedAt || 0) || now;
        byKey.set(s.key, {
            key: String(s.key),
            label: String(s.label || s.displayName || s.key),
            kind: displaySessionKind(s.key),
            taskType: ctx?.pendingFactCheckByKey?.has?.(s.key) ? 'fact_check' : 'chat',
            elapsedSec: Math.max(0, Math.round((now - startedAt) / 1000)),
            sessionId: String(s.sessionId || ''),
            canAbort: true,
        });
    }
    if (ctx?.v2TurnStartAt instanceof Map && ctx.v2TurnStartAt.size > 0) {
        const sessMap = ctx?.state?.sessions || {};
        const keysBySession = new Map(Object.entries(sessMap).reverse().map(([key, sid]) => [sid, key]));
        for (const [sid, startedAt] of ctx.v2TurnStartAt.entries()) {
            const matchedKey = keysBySession.get(sid);
            if (!matchedKey || byKey.has(matchedKey))
                continue;
            const elapsedSec = Math.max(0, Math.round((now - (Number(startedAt) || now)) / 1000));
            byKey.set(matchedKey, {
                key: matchedKey,
                label: matchedKey,
                kind: displaySessionKind(matchedKey),
                taskType: ctx?.pendingFactCheckByKey?.has?.(matchedKey) ? 'fact_check' : 'chat',
                elapsedSec,
                sessionId: String(sid || ''),
                canAbort: true,
            });
        }
    }
    try {
        const rtList = typeof ctx?.remoteTaskRunner?.listActive === 'function' ? ctx.remoteTaskRunner.listActive() : [];
        for (const t of Array.isArray(rtList) ? rtList : []) {
            const tk = String(t?.sessionKey || t?.key || t?.id || '');
            if (!tk)
                continue;
            byKey.set(`remote:${tk}`, {
                key: tk,
                label: String(t?.title || t?.summary || tk).slice(0, 40),
                kind: 'remote_task',
                taskType: 'remote_task',
                elapsedSec: Math.max(0, Math.round((now - (Number(t?.startedAt || t?.createdAt) || now)) / 1000)),
                sessionId: String(t?.conversationId || ''),
                canAbort: true,
            });
        }
    }
    catch (cause) {
        fallbackChannel.publish('routes.console-ops-hub:fallback:collectActiveTurns.listActive', cause);
    }
    return [...byKey.values()].sort((a, b) => b.elapsedSec - a.elapsedSec);
}
function reloadCfgInPlace(ctx, nextCfgObj) {
    if (!ctx?.cfg || !nextCfgObj || typeof nextCfgObj !== 'object')
        return;
    if (typeof ctx.loadConfig === 'function') {
        try {
            const reloaded = ctx.loadConfig();
            if (reloaded && typeof reloaded === 'object') {
                Object.assign(ctx.cfg, reloaded);
                return;
            }
        }
        catch (cause) {
            fallbackChannel.publish('routes.console-ops-hub:lookup:reloadCfgInPlace.loadConfig', cause);
        }
    }
    Object.assign(ctx.cfg, nextCfgObj);
}
export { precheckImageBudgetOrReject } from '../v5/image-quota-policy.js';
async function serveConsoleAsset(url, sendJson) {
    const name = String(url.searchParams.get('name') || '').trim();
    const spec = Object.hasOwn(LAZY_ASSET_FILES, name) ? LAZY_ASSET_FILES[name] : undefined;
    if (!spec) {
        sendJson({ ok: false, error: '未知资源名' }, 404);
        return true;
    }
    let uri = lazyAssetCache.get(name);
    if (!uri) {
        const assetPath = path.join(CODE_ROOT, 'assets', spec.file);
        const buf = await fs.promises.readFile(assetPath).catch((err) => {
            if (err.code === 'ENOENT')
                return null;
            throw err;
        });
        if (!buf) {
            sendJson({ ok: false, error: '资源文件缺失' }, 404);
            return true;
        }
        uri = `data:${spec.mime};base64,${buf.toString('base64')}`;
        lazyAssetCache.set(name, uri);
    }
    sendJson({ ok: true, name, dataUri: uri });
    return true;
}
export function createConsoleOpsHubRoutes(ctx) {
    return async function handleConsoleOpsHubRoute(req, _res, url, { readBody, sendJson }) {
        const p = url.pathname;
        // 1. 按需静态资源（MCP 单文件控制台二维码懒加载）
        if (req.method === 'GET' && p === '/api/console/asset') {
            return serveConsoleAsset(url, sendJson);
        }
        if (!p.startsWith('/api/ops/'))
            return handleOwnerControl(ctx, req, { readBody, sendJson }, p);
        if (!isAdminRequest(req)) {
            sendJson({ ok: false, error: '该运维接口仅控制台管理员可用' }, 403);
            return true;
        }
        const input = { ctx, req, url, p, readBody, sendJson };
        switch (p) {
            case '/api/ops/upgrade-check':
                return handleUpgradeCheck(input);
            case '/api/ops/local-archive':
                return handleLocalArchive(input);
            case '/api/ops/config-snapshots':
            case '/api/ops/config-snapshots/restore':
            case '/api/ops/migration/export':
            case '/api/ops/migration/import':
                return handleConfigOperations(input);
            case '/api/ops/session-workspace':
                return handleSessionWorkspace(input);
            default:
                return handleDecisionsAndQuotas(input);
        }
    };
}
async function handleDecisionsAndQuotas({ req, p, ctx, url, sendJson, readBody }) {
    // 2. 决策追踪（为什么没回 / 没画图 / 没发语音）
    if (req.method === 'GET' && p === '/api/ops/decisions') {
        const store = getDecisionStore(ctx);
        const data = store.list({
            key: url.searchParams.get('key') || '',
            category: url.searchParams.get('category') || '',
            outcome: url.searchParams.get('outcome') || '',
            limit: Number(url.searchParams.get('limit')) || 40,
        });
        sendJson({ ok: true, ...data });
        return true;
    }
    if (req.method === 'POST' && p === '/api/ops/decisions/clear') {
        sendJson(getDecisionStore(ctx).clear());
        return true;
    }
    // 3. 活跃长任务与限流配额透明化 + 一键清零冷却
    if (req.method === 'GET' && p === '/api/ops/active-turns-and-quotas') {
        const budget = ctx?.mediaBudget || host.__hakimiMediaBudget;
        const quotas = typeof budget?.getRateLimitStatus === 'function'
            ? budget.getRateLimitStatus()
            : {
                image: {
                    usedMinute: 0,
                    usedHour: 0,
                    limitMinutePerSession: 2,
                    limitHourPerSession: 10,
                    sessions: [],
                },
                voice: { limitMinute: 0, limitHour: 0 },
                imagegenGuard: null,
            };
        sendJson({
            ok: true,
            activeTurns: collectActiveTurns(ctx),
            quotas,
        });
        return true;
    }
    if (req.method === 'POST' && p === '/api/ops/quotas/reset') {
        const body = await readBody();
        const budget = ctx?.mediaBudget || host.__hakimiMediaBudget;
        if (typeof budget?.resetRateLimits !== 'function') {
            sendJson({ ok: true, clearedImage: 0, note: '当前无内存限流桶需要清零' });
            return true;
        }
        const res = budget.resetRateLimits({
            scope: String(body?.scope || 'all'),
            key: String(body?.key || ''),
        });
        ctx?.appendActivity?.(`[ops] 管理员已清零内存发送限流冷却 (scope=${res.scope}, key=${res.key || '全部'})`);
        sendJson(res);
        return true;
    }
    return false;
}
async function handleConfigOperations({ req, p, ctx, sendJson, readBody }) {
    // 4. 配置自动快照与一键回滚
    if (req.method === 'GET' && p === '/api/ops/config-snapshots') {
        const mgr = await runMigrationRequest(request => getSnapshotManager(ctx, request));
        sendJson({ ok: true, snapshots: mgr ? await (mgr.listSnapshots.forConsole?.() ?? mgr.listSnapshots()) : [] });
        return true;
    }
    if (req.method === 'POST' && p === '/api/ops/config-snapshots/restore') {
        const mgr = await runMigrationRequest(request => getSnapshotManager(ctx, request));
        if (!mgr) {
            sendJson({ ok: false, error: '配置快照管理器未初始化' }, 500);
            return true;
        }
        const body = await readBody();
        const id = String(body?.id || '').trim();
        try {
            const out = await runMigrationRequest(request => mgr.restoreSnapshot(id, mgr.configPath || path.join(ctx.ROOT, 'config.json'), request), restored => reloadCfgInPlace(ctx, restored.config));
            ctx?.appendActivity?.(`[ops] 已回滚配置至快照 ${id}`);
            sendJson({ ok: true, id: out.id, summary: out.summary, damagedConfigBackup: out.damagedConfigBackup });
        }
        catch (caught) {
            const err = caught;
            sendJson({ ok: false, error: String(err?.message ?? err) }, 400);
        }
        return true;
    }
    // 5. 脱敏换机迁移包导出与导入
    if (req.method === 'POST' && p === '/api/ops/migration/export') {
        const mgr = await runMigrationRequest(request => getSnapshotManager(ctx, request));
        if (!mgr) {
            sendJson({ ok: false, error: '配置快照管理器未初始化' }, 500);
            return true;
        }
        const body = await readBody();
        const pkg = readJsonSafely(path.join(CODE_ROOT, 'package.json'));
        try {
            const bundle = await runMigrationRequest(request => mgr.exportMigrationBundle({
                configPath: mgr.configPath || path.join(ctx.ROOT, 'config.json'),
                includeSecrets: body?.includeSecrets === true,
                includeRoles: body?.includeRoles !== false,
                includeSlang: body?.includeSlang !== false,
            }, request));
            if (!bundle.appVersion && pkg?.version)
                bundle.appVersion = String(pkg.version);
            sendJson({ ok: true, bundle });
        }
        catch (err) {
            sendJson({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
        }
        return true;
    }
    if (req.method === 'POST' && p === '/api/ops/migration/import') {
        const mgr = await runMigrationRequest(request => getSnapshotManager(ctx, request));
        if (!mgr) {
            sendJson({ ok: false, error: '配置快照管理器未初始化' }, 500);
            return true;
        }
        const body = await readBody({ maxBytes: maxBundleBytes + 1024 * 1024 });
        try {
            const configPath = mgr.configPath || path.join(ctx.ROOT, 'config.json');
            const res = await runMigrationRequest(request => {
                request.cancelled = () => req.aborted || req.socket?.destroyed === true;
                return mgr.importMigrationBundle(body?.bundle, {
                    configPath,
                    applyConfig: body?.applyConfig !== false,
                    applyRoles: body?.applyRoles !== false,
                    applySlang: body?.applySlang !== false,
                    mergeSecretsFromCurrent: body?.mergeSecretsFromCurrent !== false,
                    recoverDamagedConfig: body?.recoverDamagedConfig === true,
                }, request);
            }, result => {
                // Refresh before the first yield after publication, even if retired
                // directory cleanup overlaps a later import.
                if (result.appliedRoles)
                    ctx.invalidateRolePresetCache?.();
                if (result.appliedConfig) {
                    const nextCfg = readJsonSafely(configPath);
                    if (nextCfg)
                        reloadCfgInPlace(ctx, nextCfg);
                }
            });
            ctx?.appendActivity?.(`[ops] 已导入换机迁移包（角色卡 ${res.appliedRoles} 份，黑话=${res.appliedSlang ? '已导入' : '跳过'}）`);
            sendJson(res);
        }
        catch (caught) {
            const err = caught;
            sendJson({ ok: false, error: String(err?.message ?? err), damagedConfig: err?.code === 'DAMAGED_CONFIG' }, 400);
        }
        return true;
    }
    return false;
}
async function handleSessionWorkspace({ req, p, url, sendJson, ctx }) {
    // 6. 单群 / 单好友一页式工作台聚合读取
    if (req.method === 'GET' && p === '/api/ops/session-workspace') {
        const rawKey = String(url.searchParams.get('key') || '').trim();
        if (!rawKey) {
            sendJson({ ok: false, error: 'key 不能为空' }, 400);
            return true;
        }
        const parsed = parsePlatformKey(rawKey);
        const platform = parsed?.platform || (rawKey.startsWith('wechat:') ? 'wechat' : 'qq');
        const kind = displaySessionKind(rawKey, parsed);
        const cfg = ctx?.cfg || {};
        const modelOv = cfg.agy?.sessionModelOverrides?.[rawKey] ||
            cfg.agy?.sessionModelOverrides?.[parsed?.bareKey || ''] ||
            null;
        const roleState = typeof ctx?.readRoleState === 'function' ? ctx.readRoleState() : {};
        const roleOverride = roleState?.overrides?.[rawKey] || roleState?.overrides?.[parsed?.bareKey || ''] || '';
        const wakeOv = cfg.socialV2?.wake?.sessionWakeOverrides?.[rawKey] ||
            cfg.socialV2?.wake?.sessionWakeOverrides?.[parsed?.bareKey || ''] ||
            null;
        let groupStyleSummary = { count: 0, sampleRules: [] };
        if (kind === 'group' && ctx?.groupStyleManager) {
            try {
                const gid = String(parsed?.id || '');
                const list = typeof ctx.groupStyleManager.listEntries === 'function'
                    ? ctx.groupStyleManager.listEntries({ groupId: gid, status: 'active' })
                    : [];
                groupStyleSummary = {
                    count: list.length,
                    sampleRules: list
                        .slice(0, 3)
                        .map((x) => String(x?.pattern || x?.text || x?.rule || '').slice(0, 50))
                        .filter(Boolean),
                };
            }
            catch (cause) {
                fallbackChannel.publish('routes.console-ops-hub:fallback:handleConsoleOpsHubRoute.listEntries', cause);
            }
        }
        let memorySummary = { factsCount: 0, recentFacts: [] };
        if (ctx?.sqliteMemory && typeof ctx.sqliteMemory.listFacts === 'function') {
            try {
                const facts = ctx.sqliteMemory.listFacts({ scope: rawKey, limit: 5 });
                const arr = Array.isArray(facts) ? facts : Array.isArray(facts?.items) ? facts.items : [];
                memorySummary = {
                    factsCount: Number(!Array.isArray(facts) && facts?.total) || arr.length,
                    recentFacts: arr
                        .slice(0, 5)
                        .map((f) => String(f?.content || f?.fact || '').slice(0, 80))
                        .filter(Boolean),
                };
            }
            catch (cause) {
                fallbackChannel.publish('routes.console-ops-hub:fallback:handleConsoleOpsHubRoute.listFacts', cause);
            }
        }
        const featureFlags = {
            ttsEnabled: cfg.socialV2?.voice?.tts?.enabled === true,
            repeatChainEnabled: cfg.socialV2?.repeatChain?.enabled !== false,
            repeatChainAllowInAtOnly: cfg.socialV2?.repeatChain?.allowInAtOnly === true,
            tabletopEnabled: cfg.socialV2?.tabletop?.enabled !== false,
            imageToolEnabled: cfg.socialV2?.tools?.sendGeneratedImage !== false,
        };
        const recentDecisions = getDecisionStore(ctx).list({ key: rawKey, limit: 6 }).entries;
        sendJson({
            ok: true,
            key: rawKey,
            platform,
            kind,
            modelOverride: modelOv,
            globalModel: String(cfg.agy?.model || cfg.dsh?.model || ''),
            roleOverride,
            wakePreset: wakeOv?.preset || 'inherit',
            groupStyleSummary,
            memorySummary,
            featureFlags,
            recentDecisions,
        });
        return true;
    }
    return false;
}
async function handleOwnerControl(ctx, req, { readBody, sendJson }, p) {
    if (p !== '/api/owner-control' && p !== '/api/mention-guard')
        return false;
    if (!isAdminRequest(req) || !['GET', 'POST'].includes(req.method ?? '')) {
        sendJson({ ok: false, error: '仅管理员可用' }, 403);
        return true;
    }
    try {
        const input = req.method === 'POST' ? await readBody({ maxBytes: 128 * 1024 }) : undefined;
        if (p === '/api/mention-guard') {
            sendJson({ ok: true, ...await mentionSettings(ctx.STATE_DIR || path.join(ctx.ROOT, 'state'), input) });
            return true;
        }
        sendJson({ ok: true, ...await ownerSettings(ctx.STATE_DIR || path.join(ctx.ROOT, 'state'), input) });
    }
    catch {
        sendJson({ ok: false, error: '设置未确认，请检查身份、授权版本与存档后刷新' }, 409);
    }
    return true;
}
function standardArchiveRoot(ctx) {
    return ctx.ROOT && (!ctx.STATE_DIR || path.resolve(ctx.STATE_DIR) === path.resolve(ctx.ROOT, 'state'));
}
async function handleUpgradeCheck({ req, ctx, sendJson }) {
    if (req.method !== 'POST')
        return false;
    if (!standardArchiveRoot(ctx)) {
        sendJson({ ok: false, error: '自定义状态目录需要停桥后单独核对。' }, 409);
        return true;
    }
    sendJson({ ok: true, archiveResult: await upgradeSummary(ctx.ROOT) });
    return true;
}
async function handleLocalArchive({ req, ctx, readBody, sendJson }) {
    if (req.method !== 'POST')
        return false;
    const body = await readBody({ maxBytes: 1024 });
    const mode = body?.mode;
    if (!ctx.ROOT || body?.confirm !== true || (mode !== 'create' && mode !== 'restore' && mode !== 'preview')) {
        sendJson({ ok: false, error: '请选择并确认本机操作' }, 400);
        return true;
    }
    if (!standardArchiveRoot(ctx)) {
        sendJson({ ok: false, error: '自定义状态目录请单独停机备份' }, 409);
        return true;
    }
    try {
        const archiveResult = await archiveJob(ctx.ROOT, mode, String(body?.receipt ?? ''), body?.categories);
        sendJson({ ok: true, archiveResult });
    }
    catch {
        sendJson({ ok: false, error: '未写入当前目录。请选择存在的类别，检查存档完整性、格式、校验凭据、空间及权限。' }, 409);
    }
    return true;
}
