import { fallbackChannel } from '../runtime-error-telemetry.js';
import { createSoulMarketManager } from '../soul-market.js';
import { parseRoleFrontmatter, ROLE_FRONTMATTER_FIELD_ORDER, serializeRoleFrontmatter } from '../role-card.js';
import fs from 'node:fs';
import path from 'node:path';
import { saveRoleSnapshot } from '../role-card.js';
import { convertCardToRoleMarkdown, createLorebookManager, inspectImportedCardWarnings, readSillyTavernCard, } from '../lorebook.js';
export async function postRolesImportCard({ req, sendJson, readBody, ctx, STATE_DIR, ROOT, atomicWriteJson, log, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const body = await readBody({ maxBytes: 14_000_000 });
    const parsed = readSillyTavernCard(body?.data ?? body?.card ?? body);
    if (!parsed || (!parsed.card && (!Array.isArray(parsed.loreEntries) || !parsed.loreEntries.length))) {
        sendJson({ ok: false, error: '无法解析为有效的 SillyTavern 角色卡 (PNG/JSON) 或世界书' }, 400);
        return true;
    }
    let roleName;
    try {
        roleName = ctx.validateRoleName(body?.name || parsed.card?.name || '导入角色');
    }
    catch (failure) {
        const error = failure;
        sendJson({ ok: false, error: error.message }, 400);
        return true;
    }
    let content = '';
    if (parsed.card) {
        try {
            const md = convertCardToRoleMarkdown(parsed.card, {
                userLabel: String(body?.userLabel || '你').trim() || '你',
            });
            content = ctx.validateRoleContent(md);
        }
        catch (failure) {
            const error = failure;
            sendJson({ ok: false, error: error.message }, 400);
            return true;
        }
        const exists = fs.existsSync(ctx.roleFilePath(roleName));
        if (exists && body?.overwrite !== true) {
            sendJson({ ok: false, exists: true, error: `人格「${roleName}」已存在，如需覆盖请传 overwrite=true` }, 409);
            return true;
        }
        if (exists) {
            try {
                saveRoleSnapshot(ctx.ROLE_SNAPSHOTS_DIR, roleName, ctx.readRoleContent(roleName), {
                    reason: 'before_import_card',
                });
            }
            catch (cause) {
                fallbackChannel.publish('routes.console-admin:write:handleConsoleAdminRoutes.saveRoleSnapshot', cause);
            }
        }
        // 若导入源为 SillyTavern PNG 图片角色卡，自动提取 PNG 原图存入角色头像库，并支持一键同步至 ⭐本人参考图
        let importedAvatarFile = '';
        let selfRefSynced = null;
        const rawInput = body?.data ?? body?.card;
        if (typeof rawInput === 'string') {
            const b64Match = /^data:image\/(?:png|webp|jpeg);base64,([A-Za-z0-9+/=\s]+)$/i.exec(rawInput.trim());
            if (b64Match) {
                try {
                    const imgBuf = Buffer.from(b64Match[1], 'base64');
                    const effStateDir = STATE_DIR ||
                        (ctx.ROLE_SNAPSHOTS_DIR ? path.dirname(ctx.ROLE_SNAPSHOTS_DIR) : path.join(ROOT, 'state'));
                    const sm = createSoulMarketManager({
                        stateDir: effStateDir,
                        rolesDir: path.dirname(ctx.roleFilePath(roleName)),
                        snapshotsDir: ctx.ROLE_SNAPSHOTS_DIR,
                        refImageStore: ctx.refImageStore || null,
                        validateRoleName: ctx.validateRoleName,
                        validateRoleContent: ctx.validateRoleContent,
                        readRoleContent: ctx.readRoleContent,
                        writeRoleContent: ctx.writeRoleContent,
                        atomicWriteJson,
                        listRoles: ctx.listRoles,
                    });
                    const stored = sm.storeAvatarBytes(imgBuf, 'st-card.png');
                    importedAvatarFile = stored.fileName;
                    const fmParsed = parseRoleFrontmatter(content);
                    content = ctx.validateRoleContent(serializeRoleFrontmatter({
                        schemaVersion: 1,
                        kind: 'character',
                        name: parsed.card?.name || roleName,
                        avatar: stored.fileName,
                        ...(fmParsed.hasFrontmatter ? fmParsed.meta : {}),
                        updatedAt: new Date().toISOString(),
                    }, fmParsed.body, ROLE_FRONTMATTER_FIELD_ORDER));
                    if (body?.syncSelfRef === true && ctx.refImageStore) {
                        const sr = sm.syncRoleAvatarToSelfRef({
                            roleName,
                            avatarBuffer: imgBuf,
                            avatarFileName: stored.fileName,
                        });
                        ctx.clearSelfRefShownSessions?.();
                        selfRefSynced = { synced: true, refId: sr.entry?.id || '' };
                    }
                }
                catch (cause) {
                    fallbackChannel.publish('routes.console-admin:write:handleConsoleAdminRoutes.storeAvatarBytes', cause);
                }
            }
        }
        ctx.writeRoleContent(roleName, content);
        body.__importedAvatarFile = importedAvatarFile;
        body.__selfRefSynced = selfRefSynced;
    }
    const loreMgr = createLorebookManager({
        stateDir: STATE_DIR || path.dirname(ctx.ROLE_SNAPSHOTS_DIR),
    });
    let loreSave = { count: 0, added: 0 };
    if (Array.isArray(parsed.loreEntries) && parsed.loreEntries.length > 0) {
        loreSave = loreMgr.saveEntriesForRole(roleName, parsed.loreEntries, {
            merge: body?.mergeLore !== false,
        });
    }
    const warnings = [...inspectImportedCardWarnings(parsed.card), ...(content ? ctx.roleWarnings(content) : [])];
    log(`控制台：导入 SillyTavern 角色卡「${roleName}」（spec=${parsed.card?.spec || 'lore_only'}, 世界书新增 ${loreSave.added || 0} 条）`);
    sendJson({
        ok: true,
        role: roleName,
        hasCard: Boolean(parsed.card),
        spec: parsed.card?.spec || 'lore_only',
        chars: content.length,
        hasAvatar: Boolean(body?.__importedAvatarFile),
        avatarFile: body?.__importedAvatarFile || '',
        selfRefSync: body?.__selfRefSynced || null,
        loreImportedCount: loreSave.added || 0,
        loreTotalCount: loreSave.count || 0,
        warnings,
    });
    return true;
}
export async function getRolesLorebook({ req, sendJson, url, ctx, STATE_DIR, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const rawRole = String(url.searchParams.get('role') || 'global').trim() || 'global';
    let roleName = 'global';
    if (rawRole !== 'global') {
        try {
            roleName = ctx.validateRoleName(rawRole);
        }
        catch (failure) {
            const error = failure;
            sendJson({ ok: false, error: error.message }, 400);
            return true;
        }
    }
    const loreMgr = createLorebookManager({
        stateDir: STATE_DIR || path.dirname(ctx.ROLE_SNAPSHOTS_DIR),
    });
    const entries = loreMgr.loadEntriesForRole(roleName);
    sendJson({ ok: true, role: roleName, count: entries.length, entries });
    return true;
}
export async function postRolesLorebook({ req, sendJson, readBody, ctx, STATE_DIR, log, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const body = await readBody({ maxBytes: 4_000_000 });
    const rawRole = String(body?.role || 'global').trim() || 'global';
    let roleName = 'global';
    if (rawRole !== 'global') {
        try {
            roleName = ctx.validateRoleName(rawRole);
        }
        catch (failure) {
            const error = failure;
            sendJson({ ok: false, error: error.message }, 400);
            return true;
        }
    }
    const loreMgr = createLorebookManager({
        stateDir: STATE_DIR || path.dirname(ctx.ROLE_SNAPSHOTS_DIR),
    });
    const rawEntries = Array.isArray(body?.entries) ? body.entries : (body?.data ?? body);
    const saved = loreMgr.saveEntriesForRole(roleName, rawEntries, { merge: body?.merge === true });
    log(`控制台：保存角色「${roleName}」世界书（共 ${saved.count} 条，新增 ${saved.added} 条）`);
    sendJson({ ok: true, role: roleName, count: saved.count, added: saved.added });
    return true;
}
export async function getPresetSimPrompt({ ctx, url, sendJson, }) {
    const preset = ctx.knownPresetName(url.searchParams.get('preset'));
    if (!preset) {
        sendJson({ ok: false, error: `未知预设（只支持 ${Object.values(ctx.PRESET_NAMES).join(' / ')}）` }, 400);
        return true;
    }
    try {
        const { prefix } = ctx.readPresetPromptText(preset);
        sendJson({
            ok: true,
            content: prefix,
            chars: prefix.length,
            bytes: Buffer.byteLength(prefix, 'utf8'),
            warnings: ctx.presetPromptWarnings(prefix),
            status: ctx.presetStatus(preset),
            presets: Object.values(ctx.PRESET_NAMES).map((n) => ctx.presetStatus(n)),
        });
    }
    catch (failure) {
        const error = failure;
        sendJson({ ok: false, error: error?.message ?? '读取预设失败', status: ctx.presetStatus(preset) }, 500);
    }
    return true;
}
export async function postPresetSimPrompt({ readBody, ctx, sendJson, atomicWriteText, log, }) {
    const body = await readBody();
    const preset = ctx.knownPresetName(body.preset);
    if (!preset) {
        sendJson({ ok: false, error: `未知预设（只支持 ${Object.values(ctx.PRESET_NAMES).join(' / ')}）` }, 400);
        return true;
    }
    const normalized = String(body.content ?? '')
        .replace(/\r\n/g, '\n')
        .trim();
    if (!normalized || normalized.length < 50) {
        sendJson({ ok: false, error: '沙箱仿真提示词不能为空或过短' }, 400);
        return true;
    }
    try {
        const { prefix } = ctx.readPresetPromptText(preset);
        if (normalized === prefix.trim()) {
            sendJson({
                ok: true,
                unchanged: true,
                chars: prefix.length,
                warnings: [],
                synced: true,
                requiresRestart: false,
                status: ctx.presetStatus(preset),
            });
            return true;
        }
        ctx.backupPresetFile(preset);
        atomicWriteText(ctx.catAgentsMdPath(), `${normalized}\n`);
        ctx.invalidateRolePresetCache?.();
        log(`控制台：已更新猫猫沙箱仿真提示词 cat-workspace/AGENTS.md（${normalized.length} 字符，下一轮生效）`);
        sendJson({
            ok: true,
            chars: normalized.length,
            warnings: [],
            synced: true,
            requiresRestart: false,
            status: ctx.presetStatus(preset),
        });
    }
    catch (failure) {
        const error = failure;
        sendJson({ ok: false, error: `保存失败：${error?.message ?? error}` }, 500);
    }
    return true;
}
export async function getPresetSimPromptBackups({ ctx, url, sendJson, }) {
    const preset = ctx.knownPresetName(url.searchParams.get('preset'));
    if (!preset) {
        sendJson({ ok: false, error: '未知预设' }, 400);
        return true;
    }
    sendJson({ ok: true, backups: ctx.listPresetBackups(preset) });
    return true;
}
export async function postPresetSimPromptRestore({ readBody, ctx, sendJson, atomicWriteText, log, }) {
    const body = await readBody();
    const preset = ctx.knownPresetName(body.preset);
    if (!preset) {
        sendJson({ ok: false, error: '未知预设' }, 400);
        return true;
    }
    try {
        const requested = String(body.file ?? '').trim();
        const candidates = ctx.listPresetBackups(preset).map((x) => x.file);
        const target = requested || candidates[0];
        if (!target || !candidates.includes(target)) {
            sendJson({ ok: false, error: '没有可用的备份' }, 400);
            return true;
        }
        const restored = fs.readFileSync(path.join(ctx.PRESET_BACKUP_DIR, target), 'utf8');
        ctx.backupPresetFile(preset);
        atomicWriteText(ctx.catAgentsMdPath(), restored);
        ctx.invalidateRolePresetCache?.();
        log(`控制台：猫猫沙箱仿真提示词已还原自备份 ${target}`);
        sendJson({ ok: true, restoredFrom: target, requiresRestart: false });
    }
    catch (failure) {
        const error = failure;
        sendJson({ ok: false, error: error?.message ?? '还原失败' }, 500);
    }
    return true;
}
