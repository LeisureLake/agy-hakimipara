import { postRolesImportCard, getRolesLorebook, postRolesLorebook, getPresetSimPrompt, postPresetSimPrompt, getPresetSimPromptBackups, postPresetSimPromptRestore, } from '../v5/role-import-and-prompts.js';
import { handleAccess, getWhitelist, getSecurity, postSecurity, postConsoleToken } from '../v5/whitelist-settings.js';
import { postSocialState, getSocial, postSocial, postWorkspaceReset, postCompanionConfig, postCompanionMood, postCompanionScheduleRegenerate, handleAgySchedule, getGroupStyles, postGroupStylesConfig, postGroupStylesLearn, postGroupStylesAdd, postGroupStylesReview, } from '../v5/workspace-settings.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { createConsoleAdminTransportsAndRolesRoutes } from './console-admin-transports-and-roles.js';
import { createSoulMarketRoutes } from './soul-market-routes.js';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn as spawnDetached } from 'node:child_process';
import { text } from '../onebot-client.js';
import { validateRouteSessionTarget } from '../platform-key.js';
import { createWallpaperRoutes } from './wallpaper-routes.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { evaluateReplyGuard } from '../v5/reply-output-guard.js';
import { createSlangAdminRoutes } from './slang-admin-routes.js';
import { DEFAULT_UI_SIDEBAR, normalizeUiSidebar } from './console-admin-ui-prefs.js';
import { handleRuntimeRequest } from '../v5/admin-restart.js';
import { handleUiPrefs } from '../v5/admin-appearance.js';
const DEFAULT_UI_OPTICS = Object.freeze({
    refract: 1.2,
    disp: 0.32,
    rim: 0.82,
    svgScale: 22,
    curvature: 1.0,
    vibrancy: 1.35,
    frost: 8,
    cardOpacity: 64,
});
export { DEFAULT_UI_OPTICS, DEFAULT_UI_SIDEBAR, normalizeUiSidebar };
/**
 * 创建控制台管理与 OneBot 配置路由处理器。
 * @param {object} ctx - 共享桥接上下文（可变状态实时读取 ctx 属性）
 */
function queryRegistry(args) {
    return new Promise((resolve, reject) => {
        execFile('reg.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 1500, maxBuffer: 65536 }, (error, stdout) => error ? reject(error) : resolve(stdout));
    });
}
async function resolveWindowsDefaultBrowserExe() {
    if (process.platform !== 'win32')
        return '';
    const expandWinEnv = (s) => String(s || '').replace(/%([^%]+)%/g, (_m, k) => process.env[k] || '');
    const regKeys = [
        'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoiceLatest\\ProgId',
        'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoiceLatest\\ProgId',
        'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice',
        'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice',
    ];
    for (const regKey of regKeys) {
        try {
            const q1 = await queryRegistry(['query', regKey, '/v', 'ProgId']);
            const m1 = /\bProgId\s+REG_(?:SZ|EXPAND_SZ)\s+([^\r\n]+)/i.exec(q1);
            const progId = String(m1?.[1] || '').trim();
            if (progId && !/[\s\\/]/.test(progId)) {
                const q2 = await queryRegistry(['query', `HKCR\\${progId}\\shell\\open\\command`, '/ve']);
                const m2 = /REG_(?:SZ|EXPAND_SZ)\s+([^\r\n]+)/i.exec(q2);
                const cmdRaw = String(m2?.[1] || '').trim();
                const exeMatch = /"([^"]+?\.exe)"/i.exec(cmdRaw) || /^([^\s"]+?\.exe)\b/i.exec(cmdRaw);
                const exePath = expandWinEnv(exeMatch?.[1] || '').trim();
                if (exePath && (await fs.promises.stat(exePath)).isFile())
                    return exePath;
            }
        }
        catch (cause) {
            fallbackChannel.publish('routes.console-admin:fallback:resolveWindowsDefaultBrowserExe.queryRegistry', cause);
        }
    }
    const fallbacks = [
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    ].filter(Boolean);
    for (const p of fallbacks) {
        try {
            if ((await fs.promises.stat(p)).isFile())
                return p;
        }
        catch (cause) {
            fallbackChannel.publish('routes.console-admin:fallback:resolveWindowsDefaultBrowserExe.access', cause);
        }
    }
    return '';
}
export function resolveAllowedLocalOpenUrl(raw) {
    const txt = String(raw || '').trim();
    if (!txt || txt.length > 512 || /[\r\n]/.test(txt))
        return '';
    try {
        const parsed = new URL(txt);
        const host = parsed.hostname.toLowerCase();
        if (parsed.protocol !== 'http:')
            return '';
        if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host))
            return '';
        return parsed.href;
    }
    catch {
        return '';
    }
}
export function createConsoleAdminRoutes(ctx) {
    let wallpaperHandler = null;
    const getWallpaperHandler = () => {
        if (!wallpaperHandler)
            wallpaperHandler = createWallpaperRoutes(ctx);
        return wallpaperHandler;
    };
    return async function handleConsoleAdminRoutes(req, _res, url, { readBody, sendJson }) {
        const cfg = ctx.cfg;
        const ROOT = ctx.ROOT;
        const STATE_DIR = ctx.STATE_DIR;
        const api = ctx.api;
        const bot = ctx.bot;
        const readConfigObject = ctx.readConfigObject;
        const readJsonSafe = ctx.readJsonSafe;
        const atomicWriteJson = ctx.atomicWriteJson;
        const atomicWriteText = ctx.atomicWriteText;
        const unwrap = ctx.unwrap;
        const withTimeout = ctx.withTimeout;
        const DSH_CONTROL_TIMEOUT_MS = ctx.DSH_CONTROL_TIMEOUT_MS;
        const log = ctx.log;
        if (!ctx._soulMarketHandler) {
            ctx._soulMarketHandler = createSoulMarketRoutes(ctx);
        }
        if (await ctx._soulMarketHandler(req, _res, url, { readBody, sendJson }))
            return true;
        if (!ctx._transportsAndRolesHandler) {
            ctx._transportsAndRolesHandler = createConsoleAdminTransportsAndRolesRoutes(ctx);
        }
        if (await ctx._transportsAndRolesHandler(req, _res, url, { readBody, sendJson }))
            return true;
        if (req.method === 'POST' && url.pathname === '/api/roles/import-card')
            return postRolesImportCard({ req, sendJson, readBody, ctx, STATE_DIR, ROOT, atomicWriteJson, log });
        if (req.method === 'GET' && url.pathname === '/api/roles/lorebook')
            return getRolesLorebook({ req, sendJson, url, ctx, STATE_DIR });
        if (req.method === 'POST' && url.pathname === '/api/roles/lorebook')
            return postRolesLorebook({ req, sendJson, readBody, ctx, STATE_DIR, log });
        // ── 仿真提示词 ────────────────────────────────────────────────────────
        if (req.method === 'GET' && url.pathname === '/api/preset/sim-prompt')
            return getPresetSimPrompt({ ctx, url, sendJson });
        if (req.method === 'POST' && url.pathname === '/api/preset/sim-prompt')
            return postPresetSimPrompt({ readBody, ctx, sendJson, atomicWriteText, log });
        if (req.method === 'GET' && url.pathname === '/api/preset/sim-prompt/backups')
            return getPresetSimPromptBackups({ ctx, url, sendJson });
        if (req.method === 'POST' && url.pathname === '/api/preset/sim-prompt/restore')
            return postPresetSimPromptRestore({ readBody, ctx, sendJson, atomicWriteText, log });
        // ── 黑话库管理（委托至独立子模块 src/routes/slang-admin-routes.js） ────
        if (!ctx._slangAdminHandler) {
            ctx._slangAdminHandler = createSlangAdminRoutes(ctx);
        }
        if (await ctx._slangAdminHandler(req, _res, url, { readBody, sendJson }))
            return true;
        const input = {
            ctx,
            req,
            _res,
            url,
            readBody,
            sendJson,
            cfg,
            ROOT,
            STATE_DIR,
            api,
            bot,
            readConfigObject,
            readJsonSafe,
            atomicWriteJson,
            atomicWriteText,
            unwrap,
            withTimeout,
            DSH_CONTROL_TIMEOUT_MS,
            log,
            getWallpaperHandler,
        };
        if (url.pathname === '/api/whitelist/proactive-groups')
            return handleAccess(input, proactiveGroups);
        if (req.method === 'GET' && url.pathname === '/api/whitelist')
            return getWhitelist({ cfg, sendJson });
        if (req.method === 'POST' && url.pathname === '/api/whitelist')
            return handleAccess(input, updateAccess);
        return handleSocialAndSecurity(input);
    };
}
const normalizeWlList = (arr, expectedKind) => {
    if (!Array.isArray(arr))
        return undefined;
    const out = [];
    const seen = new Set();
    for (const x of arr) {
        const s = String(x ?? '').trim();
        if (!s)
            continue;
        if (/^\d+$/.test(s)) {
            const n = Number(s);
            if (!Number.isSafeInteger(n) || n <= 0)
                continue;
            const key = String(n);
            if (!seen.has(key)) {
                seen.add(key);
                out.push(n);
            }
            continue;
        }
        const m = /^(qq|wechat):(?:(group|private):)?(\d+)$/i.exec(s);
        if (m) {
            const plat = m[1].toLowerCase();
            const kind = m[2] ? m[2].toLowerCase() : '';
            const n = Number(m[3]);
            if (!Number.isSafeInteger(n) || n <= 0)
                continue;
            if (kind && expectedKind && kind !== expectedKind)
                continue;
            const val = kind ? `${plat}:${kind}:${n}` : `${plat}:${n}`;
            if (!seen.has(val)) {
                seen.add(val);
                out.push(val);
            }
        }
    }
    return out;
};
async function proactiveGroups({ url, req, ctx, cfg, sendJson, readBody, ROOT, readConfigObject, atomicWriteJson, }) {
    // ── 白名单可视化编辑 ──────────────────────────────────────────────────
    if (url.pathname === '/api/whitelist/proactive-groups' && req.method === 'GET') {
        ctx.seedContactsCacheFromDisk();
        const rawGroups = Array.isArray(cfg.allow?.groups) ? cfg.allow.groups.map(String) : [];
        const curSelected = Array.isArray(cfg.proactiveGroupIds) ? cfg.proactiveGroupIds.map(String) : [];
        const groups = [...new Set(rawGroups)].map((id) => {
            const lookupKey = /^(?:qq|wechat):group:/i.test(id) ? id : `qq:group:${id}`;
            const meta = ctx.resolveSessionDisplayMeta(lookupKey) || ctx.resolveSessionDisplayMeta(`group:${id}`);
            const enabled = curSelected.includes(id) ||
                (/^\d+$/.test(id) && curSelected.includes(`qq:group:${id}`)) ||
                (/^qq:group:(\d+)$/i.test(id) && curSelected.includes(id.slice(9)));
            return {
                id,
                name: meta?.groupName || '',
                enabled,
            };
        });
        sendJson({ ok: true, masterEnabled: cfg.socialV2?.proactive?.enabled === true, groups });
        return true;
    }
    if (url.pathname === '/api/whitelist/proactive-groups' && req.method === 'POST') {
        const body = await readBody();
        const id = String(body?.groupId ?? '').trim();
        const allowGroups = Array.isArray(cfg.allow?.groups) ? cfg.allow.groups.map(String) : [];
        const bareGid = id.replace(/^(?:qq|wechat):(?:group:)?/i, '');
        const gPlat = /^wechat:/i.test(id) ? 'wechat' : 'qq';
        const groupPermitted = allowGroups.includes(id) || (bareGid && typeof ctx.allowed === 'function' && ctx.allowed('group', bareGid, cfg, gPlat));
        if (!id || !groupPermitted || typeof body?.enabled !== 'boolean') {
            sendJson({ ok: false, error: '请选择当前准入列表中的群并指定开关状态' }, 400);
            return true;
        }
        const selected = new Set(Array.isArray(cfg.proactiveGroupIds) ? cfg.proactiveGroupIds.map(String) : []);
        if (body.enabled)
            selected.add(id);
        else {
            selected.delete(id);
            if (/^\d+$/.test(id))
                selected.delete(`qq:group:${id}`);
            if (/^qq:group:(\d+)$/i.test(id))
                selected.delete(id.slice(9));
        }
        const configFile = path.join(ROOT, 'config.json');
        const file = readConfigObject(configFile);
        file.proactiveGroupIds = [...selected];
        await atomicWriteJson(configFile, file);
        cfg.proactiveGroupIds = file.proactiveGroupIds;
        const targetKeys = /^(?:qq|wechat):group:/i.test(id)
            ? [id, ...(id.toLowerCase().startsWith('qq:group:') ? [`group:${id.slice(9)}`] : [])]
            : [`qq:group:${id}`, `group:${id}`];
        if (!body.enabled) {
            for (const k of targetKeys)
                ctx.cancelProactiveCheckV2(k);
        }
        else {
            ctx.scheduleProactiveCheckV2(targetKeys[0]);
        }
        sendJson({ ok: true, enabled: body.enabled });
        return true;
    }
    return false;
}
async function updateAccess({ readBody, ROOT, readConfigObject, cfg, ctx, sendJson, atomicWriteJson, log }) {
    const body = await readBody();
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    const allow = {
        private: normalizeWlList(body.allow?.private, 'private') ?? file.allow?.private ?? [],
        groups: normalizeWlList(body.allow?.groups, 'group') ?? file.allow?.groups ?? [],
    };
    const deny = {
        private: normalizeWlList(body.deny?.private, 'private') ?? file.deny?.private ?? [],
        groups: normalizeWlList(body.deny?.groups, 'group') ?? file.deny?.groups ?? [],
    };
    let ownerQQ = cfg.ownerQQ ?? null;
    if (body.ownerQQ !== undefined) {
        try {
            ownerQQ = ctx.normalizeOwnerQQ(body.ownerQQ);
        }
        catch (failure) {
            const error = failure;
            sendJson({ ok: false, error: error?.message ?? 'ownerQQ 无效' }, 400);
            return true;
        }
    }
    let adminQQs = Array.isArray(cfg.adminQQs) ? cfg.adminQQs : [];
    if (body.adminQQs !== undefined) {
        try {
            adminQQs = typeof ctx.normalizeAdminQQs === 'function' ? ctx.normalizeAdminQQs(body.adminQQs, ownerQQ, { strict: true }) : [];
        }
        catch (failure) {
            const error = failure;
            sendJson({ ok: false, error: error?.message ?? 'adminQQs 无效' }, 400);
            return true;
        }
    }
    else if (ownerQQ != null) {
        adminQQs = adminQQs.filter((x) => String(x) !== String(ownerQQ));
    }
    const normMode = (v, fb) => v !== undefined ? (String(v).trim().toLowerCase() === 'blacklist' ? 'blacklist' : 'whitelist') : fb;
    const prevBase = cfg.accessMode === 'blacklist' ? 'blacklist' : 'whitelist';
    const baseFallback = normMode(body.accessMode, prevBase);
    const groupAccessMode = normMode(body.groupAccessMode, body.accessMode !== undefined ? baseFallback : normMode(cfg.groupAccessMode, prevBase));
    const privateAccessMode = normMode(body.privateAccessMode, body.accessMode !== undefined ? baseFallback : normMode(cfg.privateAccessMode, prevBase));
    const accessMode = body.accessMode !== undefined ? baseFallback : groupAccessMode === privateAccessMode ? groupAccessMode : prevBase;
    const nextAccessCfg = {
        ...cfg,
        allow,
        deny,
        ownerQQ,
        adminQQs,
        accessMode,
        groupAccessMode,
        privateAccessMode,
    };
    file.allow = allow;
    file.deny = deny;
    file.ownerQQ = ownerQQ;
    file.adminQQs = adminQQs;
    file.accessMode = accessMode;
    file.groupAccessMode = groupAccessMode;
    file.privateAccessMode = privateAccessMode;
    const allowedGroups = new Set(allow.groups.map(String));
    const isProactiveGroupAllowed = (id) => {
        if (groupAccessMode === 'blacklist' && typeof ctx.allowed === 'function') {
            const bare = String(id || '').replace(/^(?:qq|wechat):(?:group:)?/i, '');
            const plat = /^wechat:/i.test(String(id || '')) ? 'wechat' : 'qq';
            return Boolean(bare && ctx.allowed('group', bare, nextAccessCfg, plat));
        }
        if (allowedGroups.has(id))
            return true;
        if (/^\d+$/.test(id))
            return allowedGroups.has(`qq:group:${id}`) || allowedGroups.has(`qq:${id}`);
        const mq = /^qq:(?:group:)?(\d+)$/i.exec(id);
        if (mq)
            return allowedGroups.has(mq[1]) || allowedGroups.has(`qq:group:${mq[1]}`) || allowedGroups.has(`qq:${mq[1]}`);
        const mw = /^wechat:(?:group:)?(\d+)$/i.exec(id);
        if (mw)
            return allowedGroups.has(`wechat:group:${mw[1]}`) || allowedGroups.has(`wechat:${mw[1]}`);
        return false;
    };
    const curProactive = Array.isArray(cfg.proactiveGroupIds) ? cfg.proactiveGroupIds.map(String) : [];
    const { allowed = [], denied: removed = [] } = Object.groupBy(curProactive, (id) => isProactiveGroupAllowed(id) ? 'allowed' : 'denied');
    if (removed.length)
        file.proactiveGroupIds = allowed;
    await atomicWriteJson(configFile, file);
    if (removed.length) {
        cfg.proactiveGroupIds = file.proactiveGroupIds;
        for (const id of removed) {
            if (/^(?:qq|wechat):group:/i.test(id)) {
                ctx.cancelProactiveCheckV2(id);
                if (id.toLowerCase().startsWith('qq:group:'))
                    ctx.cancelProactiveCheckV2(`group:${id.slice(9)}`);
            }
            else {
                ctx.cancelProactiveCheckV2(`qq:group:${id}`);
                ctx.cancelProactiveCheckV2(`group:${id}`);
            }
        }
    }
    cfg.allow = { private: allow.private, groups: allow.groups };
    cfg.deny = { private: deny.private, groups: deny.groups };
    cfg.ownerQQ = ownerQQ;
    cfg.adminQQs = adminQQs;
    cfg.accessMode = accessMode;
    cfg.groupAccessMode = groupAccessMode;
    cfg.privateAccessMode = privateAccessMode;
    ctx.reconcileSessionPolicies();
    try {
        ctx.sqliteMemory?.mergeOwnerAffectionNow?.();
    }
    catch (cause) {
        fallbackChannel.publish('routes.console-admin:fallback:handleConsoleAdminRoutes.mergeOwnerAffectionNow', cause);
    }
    log(`控制台：准入设置已更新（群模式: ${groupAccessMode}，私聊模式: ${privateAccessMode}，群白: ${allow.groups.join(',') || '无'}，群黑: ${deny.groups.join(',') || '无'}，主管理员: ${ownerQQ ?? '未设置'}，副管理员: ${adminQQs.join(',') || '无'}）`);
    sendJson({
        ok: true,
        allow,
        deny,
        ownerQQ,
        adminQQs,
        accessMode,
        groupAccessMode,
        privateAccessMode,
    });
    return true;
}
async function handleSocialAndSecurity(input) {
    const { req, url, cfg, sendJson, ctx, STATE_DIR, readBody, ROOT, readConfigObject, atomicWriteJson, log, atomicWriteText } = input; // ── 安全与客户端钩子策略设置 ────────────────────────────────────────────
    if (req.method === 'GET' && url.pathname === '/api/security')
        return getSecurity({ cfg, sendJson, ctx, STATE_DIR });
    if (req.method === 'POST' && url.pathname === '/api/security')
        return postSecurity({
            readBody,
            ctx,
            sendJson,
            STATE_DIR,
            ROOT,
            readConfigObject,
            atomicWriteJson,
            cfg,
            log,
        });
    // ── 控制台访问令牌 ────────────────────────────────────────────────────
    if (req.method === 'POST' && url.pathname === '/api/console/token')
        return postConsoleToken({
            readBody,
            sendJson,
            ROOT,
            readConfigObject,
            atomicWriteJson,
            cfg,
            atomicWriteText,
            STATE_DIR,
            ctx,
            log,
        });
    // ── 测试发送消息（强制走白名单校验） ──────────────────────────────────
    if (req.method === 'POST' && url.pathname === '/api/test-send') {
        return sendTestMessage(input);
    }
    if (req.method === 'POST' && url.pathname === '/api/social/state')
        return postSocialState({ readBody, sendJson, ctx, log });
    // ── 一代仿真群友配置 ──────────────────────────────────────────────────
    if (req.method === 'GET' && url.pathname === '/api/social')
        return getSocial({ ctx, sendJson, cfg });
    if (req.method === 'POST' && url.pathname === '/api/social')
        return postSocial({ readBody, ROOT, readConfigObject, atomicWriteJson, cfg, log, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/social/flush') {
        const body = await readBody();
        await ctx.flushSummaries(body.key || null);
        sendJson({ ok: true });
        return true;
    }
    return handleWorkspace(input);
}
async function sendTestMessage({ readBody, sendJson, ctx, cfg, bot, log }) {
    const body = await readBody();
    const rawKind = body.kind === 'private' ? 'private' : 'group';
    const rawId = String(body.id ?? '').trim();
    const rawKey = String(body.key ?? '').trim() || (rawId ? `${rawKind}:${rawId}` : '');
    const message = String(body.message ?? '').trim();
    if (!message) {
        sendJson({ ok: false, error: '消息不能为空' }, 400);
        return true;
    }
    const target = validateRouteSessionTarget(rawKey, body.platform ?? body.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    const { kind, id, key, platform } = target;
    const testGuard = evaluateReplyGuard(message, {
        shouldAudit: ctx.shouldAuditKey ? ctx.shouldAuditKey(key) : true,
        hasKnownTokenFragment: ctx.hasKnownTokenFragment,
    });
    if (!testGuard.allowed || SENSITIVE_RE.test(message)) {
        sendJson({ ok: false, error: '消息含敏感信息或内部协议泄露，已阻止发送' }, 403);
        return true;
    }
    if (!ctx.allowed(kind, id, cfg, platform)) {
        sendJson({ ok: false, error: `目标不在白名单内（${key}），请先加入白名单` }, 403);
        return true;
    }
    if (!ctx.modeAllowed(key, kind, id, cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: `当前模式（${ctx.currentMode}）不允许向 ${key} 发送测试消息` }, 403);
        return true;
    }
    try {
        const safeMessage = ctx.escapeCqText(ctx.redactKnownTokensOnly(message));
        const targetBot = ctx.getBotForKey ? ctx.getBotForKey(key) : bot;
        const result = kind === 'private'
            ? await targetBot.sendPrivateMessage(id, text(safeMessage))
            : await targetBot.sendGroupMessage(id, text(safeMessage));
        log(`控制台：测试发送 ${key} 成功`);
        sendJson({
            ok: true,
            key,
            platform,
            kind,
            id,
            message_id: result?.message_id ?? result,
        });
    }
    catch (failure) {
        const error = failure;
        sendJson({ ok: false, error: `发送失败: ${error?.message ?? error}` }, 500);
    }
    return true;
}
async function handleWorkspace(input) {
    const { req, url, ctx, unwrap, withTimeout, api, DSH_CONTROL_TIMEOUT_MS, STATE_DIR, log, sendJson, readBody } = input; // ── 工作区全局重置 / 打开浏览器 / 重启热重载 ─────────────────────────
    if (req.method === 'POST' && url.pathname === '/api/workspace/reset')
        return postWorkspaceReset({
            ctx,
            unwrap,
            withTimeout,
            api,
            DSH_CONTROL_TIMEOUT_MS,
            STATE_DIR,
            log,
            sendJson,
        });
    if (req.method === 'POST' && url.pathname === '/api/open-browser') {
        const body = await readBody().catch(() => ({}));
        const defaultUrl = ctx.consoleToken
            ? `http://127.0.0.1:${ctx.boundBridgePort}/?token=${encodeURIComponent(ctx.consoleToken)}`
            : `http://127.0.0.1:${ctx.boundBridgePort}/`;
        const targetUrl = resolveAllowedLocalOpenUrl(body?.url) || defaultUrl;
        if (process.platform === 'win32') {
            const browserExe = await resolveWindowsDefaultBrowserExe();
            const launchPsFallback = () => {
                try {
                    spawnDetached('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', 'Start-Process -FilePath $env:HAKIMI_OPEN_URL'], {
                        detached: true,
                        stdio: 'ignore',
                        windowsHide: true,
                        env: { ...process.env, HAKIMI_OPEN_URL: targetUrl },
                    }).unref();
                }
                catch (cause) {
                    fallbackChannel.publish('routes.console-admin:cleanup:launchPsFallback.unref', cause);
                }
            };
            if (browserExe) {
                try {
                    const bChild = spawnDetached(browserExe, [targetUrl], {
                        detached: true,
                        stdio: 'ignore',
                    });
                    bChild.on('error', launchPsFallback);
                    bChild.unref();
                }
                catch {
                    launchPsFallback();
                }
            }
            else {
                launchPsFallback();
            }
        }
        else if (process.platform === 'darwin') {
            spawnDetached('open', [targetUrl], { detached: true, stdio: 'ignore' }).unref();
        }
        else {
            spawnDetached('xdg-open', [targetUrl], { detached: true, stdio: 'ignore' }).unref();
        }
        log(`[open-browser] 已尝试在系统默认浏览器打开控制台 (127.0.0.1:${ctx.boundBridgePort})`);
        sendJson({ ok: true, port: ctx.boundBridgePort, url: targetUrl });
        return true;
    }
    return handleCompanionAndStyles(input);
}
function handleCompanionAndStyles(input) {
    const { req, url, sendJson, ctx, readConfigObject, ROOT, cfg, log, readBody, atomicWriteJson } = input;
    if (['/api/restart', '/api/system/lite-runtime'].includes(url.pathname))
        return handleRuntimeRequest(input);
    if (req.method === 'GET' && url.pathname === '/api/companion/status') {
        const cs = ctx.companionState;
        if (!cs) {
            sendJson({ ok: false, error: '心情与日程引擎尚未初始化' }, 503);
            return true;
        }
        sendJson({ ok: true, ...cs.getSnapshot() });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/companion/config')
        return postCompanionConfig({ readBody, cfg, ROOT, readConfigObject, atomicWriteJson, log, ctx, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/companion/mood')
        return postCompanionMood({ ctx, sendJson, readBody });
    if (req.method === 'POST' && url.pathname === '/api/companion/schedule/regenerate')
        return postCompanionScheduleRegenerate({ ctx, sendJson, log });
    // ── AGY 每日日程管理接口（仅控制台管理员） ──────────────────────────────
    if (url.pathname.startsWith('/api/agy-schedule/'))
        return handleAgySchedule({ req, sendJson, ctx, url, readBody, log });
    if (req.method === 'GET' && url.pathname === '/api/group-styles')
        return getGroupStyles({ ctx, sendJson, url, cfg });
    if (req.method === 'POST' && url.pathname === '/api/group-styles/config')
        return postGroupStylesConfig({ readBody, cfg, ROOT, readConfigObject, atomicWriteJson, log, sendJson, ctx });
    if (req.method === 'POST' && url.pathname === '/api/group-styles/learn')
        return postGroupStylesLearn({ ctx, sendJson, readBody });
    if (req.method === 'POST' && url.pathname === '/api/group-styles/add')
        return postGroupStylesAdd({ ctx, sendJson, readBody });
    if (req.method === 'POST' && url.pathname === '/api/group-styles/review')
        return postGroupStylesReview({ ctx, sendJson, readBody });
    // ── 控制台外观偏好与自定义背景图后端持久化（仅控制台管理员） ────────────
    if (url.pathname === '/api/ui-prefs' || url.pathname.startsWith('/api/ui-prefs/'))
        return handleUiPrefs({ ...input, DEFAULT_UI_OPTICS });
    return false;
}
