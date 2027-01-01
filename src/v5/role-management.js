import { fallbackChannel } from '../runtime-error-telemetry.js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { maxRoleFileBytes, listRoleSnapshotsAsync, readRoleSnapshotAsync, extractRoleMetadata, mergeSnapshotKeepingCurrentAvatar, roleCharStats, roleSectionReport, saveRoleSnapshotAsync, } from '../role-card.js';
import { computeRoleContentSha256 } from '../role-cocreate-and-share.js';
export async function postRole({ readBody, ctx, sendJson, log, }) {
    const body = await readBody();
    const rs = ctx.readRoleState();
    if (body.role && typeof body.role === 'string') {
        const name = ctx.sanitizeRoleName(body.role);
        if (!name || name !== body.role) {
            sendJson({ ok: false, error: '角色名无效' }, 400);
            return true;
        }
        if (await readRoleRevision(ctx, name) === null) {
            sendJson({ ok: false, error: `角色「${name}」不存在（roles/${name}.md）` }, 400);
            return true;
        }
        ctx.writeRoleState(name, ctx.readRoleState().mode);
        log(`控制台：角色已设置为 ${name}`);
        sendJson({ ok: true, role: name });
    }
    else {
        ctx.writeRoleState(null, rs.mode);
        log('控制台：角色已清除');
        sendJson({ ok: true, role: null });
    }
    return true;
}
export async function postRoleMode({ readBody, ctx, log, sendJson, }) {
    const body = await readBody();
    const rs = ctx.readRoleState();
    const mode = body.mode === 'silent' ? 'silent' : 'active';
    ctx.writeRoleState(rs.role, mode);
    log(`控制台：静默模式 ${mode === 'silent' ? '开启' : '关闭'}`);
    sendJson({ ok: true, roleMode: mode });
    return true;
}
export async function getRoles({ ctx, sendJson, }) {
    const summaries = await (ctx.roleSummaries.forConsole?.() ?? ctx.roleSummaries());
    const rs = ctx.readRoleState();
    sendJson({
        roles: summaries.map((role) => role.name),
        summaries,
        current: rs.role ?? null,
        overrides: rs.overrides || {},
        limits: {
            nameMax: ctx.ROLE_NAME_MAX,
            contentMaxBytes: ctx.ROLE_CONTENT_MAX_BYTES,
            injectMaxChars: ctx.roleInjectMaxChars,
        },
    });
    return true;
}
export async function postRolesSession({ req, sendJson, readBody, ctx, log, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const body = await readBody();
    const key = String(body?.key || '').trim();
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    try {
        const res = ctx.setSessionRoleOverride(key, body?.role);
        log(`控制台：会话 ${res.key} 专属角色卡${res.role ? `设为「${res.role}」` : '已恢复跟随全局默认'}`);
        sendJson({ ok: true, ...res });
    }
    catch (failure) {
        const error = failure;
        sendJson({ ok: false, error: error?.message ?? String(error) }, 400);
    }
    return true;
}
export async function getRolesContent({ ctx, url, sendJson, }) {
    let name;
    try {
        name = ctx.validateRoleName(url.searchParams.get('name'));
    }
    catch (failure) {
        const error = failure;
        sendJson({ ok: false, error: error.message }, 400);
        return true;
    }
    const content = await readRoleRevision(ctx, name);
    if (content === null) {
        sendJson({ ok: false, error: `人格「${name}」不存在` }, 404);
        return true;
    }
    const meta = extractRoleMetadata(content, name);
    const stateDir = ctx.STATE_DIR || (ctx.ROLE_SNAPSHOTS_DIR ? path.dirname(ctx.ROLE_SNAPSHOTS_DIR) : '');
    const hasAvatar = Boolean(meta.avatar && stateDir && await fs.promises.access(path.join(stateDir, 'role-avatars', meta.avatar)).then(() => true, () => false));
    sendJson({
        ok: true,
        name,
        content,
        sha256: computeRoleContentSha256(content),
        meta: { ...meta, body: undefined, hasAvatar },
        chars: meta.body.length,
        rawChars: content.length,
        bytes: Buffer.byteLength(content, 'utf8'),
        warnings: ctx.roleWarnings(content),
        limits: { injectMaxChars: ctx.roleInjectMaxChars },
        stats: roleCharStats(content),
        sections: { v1: roleSectionReport(content, 'v1'), v2: roleSectionReport(content, 'v2') },
    });
    return true;
}
export async function postRolesLimit({ readBody, ctx, ROOT, readConfigObject, atomicWriteJson, cfg, log, sendJson, }) {
    const body = await readBody();
    const next = ctx.applyRoleInjectLimit(body.maxInjectChars);
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    file.role = { ...(file.role ?? {}), maxInjectChars: next };
    atomicWriteJson(configFile, file);
    cfg.role = { ...(cfg.role ?? {}), maxInjectChars: next };
    ctx.roleInjectMaxChars = next;
    log(`控制台：人格注入上限已设为 ${next} 字符（下一条消息生效）`);
    sendJson({ ok: true, maxInjectChars: next, limits: { injectMaxChars: next } });
    return true;
}
export async function postRolesCreate({ req, sendJson, readBody, ctx, log, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const body = await readBody();
    let name;
    let content;
    try {
        name = ctx.validateRoleName(body.name);
        content = ctx.validateRoleContent(body.content);
    }
    catch (failure) {
        const error = failure;
        sendJson({ ok: false, error: error.message }, 400);
        return true;
    }
    if (!await createRoleFile(ctx, name, content)) {
        sendJson({ ok: false, error: `人格「${name}」已存在` }, 400);
        return true;
    }
    log(`控制台：创建人格「${name}」（${content.length} 字符）`);
    sendJson({
        ok: true,
        role: name,
        sha256: computeRoleContentSha256(content),
        warnings: ctx.roleWarnings(content),
    });
    return true;
}
// Publish a fully written file without clobbering another concurrent creator.
async function createRoleFile(ctx, name, content) {
    const target = ctx.roleFilePath(name);
    const stage = path.join(path.dirname(target), '.role-' + randomUUID() + '.tmp');
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    const file = await fs.promises.open(stage, 'wx', 0o600);
    try {
        try {
            const normalized = content.endsWith('\n') || Buffer.byteLength(content) >= maxRoleFileBytes ? content : content + '\n';
            await file.writeFile(normalized);
        }
        finally {
            await file.close();
        }
        try {
            await fs.promises.link(stage, target);
        }
        catch (error) {
            if (error.code === 'EEXIST')
                return false;
            throw error;
        }
        ctx.invalidateRolePresetCache?.(name);
        return true;
    }
    finally {
        await fs.promises.unlink(stage).catch(error => fallbackChannel.publish('roles:create:cleanup', error));
    }
}
function rejectConflict(sendJson, currentSha256) {
    sendJson({
        ok: false, conflict: true, code: 'ERR_ROLE_SHA256_MISMATCH', currentSha256,
        error: '该角色卡已在外部（CLI 或其他窗口）被修改，请先重新载入最新版，或选择备份磁盘版并强制保存',
    }, 409);
}
export async function readRoleRevision(ctx, name) {
    try {
        return await ctx.readRoleContent(name, { fresh: true, async: true });
    }
    catch (cause) {
        if (cause.code === 'ENOENT')
            return null;
        throw cause;
    }
}
export async function backupRole(ctx, sendJson, name, content, reason) {
    try {
        await saveRoleSnapshotAsync(ctx.ROLE_SNAPSHOTS_DIR, name, content, reason);
        return true;
    }
    catch (cause) {
        fallbackChannel.publish('routes.console-admin-transports-and-roles:write:handleConsoleAdminTransportsAndRoles.saveRoleSnapshot', cause);
        sendJson({ ok: false, error: '无法保存人设历史快照，原文件已保留' }, 500);
        return false;
    }
}
// Check exact bytes after every awaited backup, immediately before the synchronous
// commit. A force request may only replace the revision that it actually backed up.
export function roleUnchanged(ctx, sendJson, name, previous) {
    let latest;
    try {
        latest = ctx.readRoleContent(name, { fresh: true });
    }
    catch (cause) {
        if (cause.code !== 'ENOENT')
            throw cause;
        latest = null;
    }
    if (latest === previous)
        return true;
    rejectConflict(sendJson, latest === null ? '' : computeRoleContentSha256(latest));
    return false;
}
export async function postRolesUpdate({ req, sendJson, readBody, ctx, url, log, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    // Allow JSON escaping for a full card on this admin-only endpoint.
    // The decoded content is checked independently before a file is touched.
    const body = await readBody({ maxBytes: maxRoleFileBytes * 2 + 64 * 1024 });
    let name;
    let content;
    try {
        name = ctx.validateRoleName(body.name);
        content = ctx.validateRoleContent(body.content);
    }
    catch (failure) {
        const error = failure;
        sendJson({ ok: false, error: error.message }, 400);
        return true;
    }
    const prevContent = await readRoleRevision(ctx, name);
    const existsOnDisk = prevContent !== null;
    if (!existsOnDisk && url.pathname === '/api/roles/update') {
        sendJson({ ok: false, error: `人格「${name}」不存在` }, 404);
        return true;
    }
    if (existsOnDisk) {
        const currentSha256 = computeRoleContentSha256(prevContent);
        const expectedSha256 = String(body.expectedSha256 || '')
            .trim()
            .toLowerCase();
        const conflict = expectedSha256 && expectedSha256 !== currentSha256;
        if (conflict && body.forceOverwrite !== true) {
            rejectConflict(sendJson, currentSha256);
            return true;
        }
        if (prevContent !== content) {
            const reason = conflict ? 'before_force_overwrite' : String(body.reason || 'before_update');
            if (!await backupRole(ctx, sendJson, name, prevContent, reason))
                return true;
        }
    }
    if (!roleUnchanged(ctx, sendJson, name, prevContent))
        return true;
    ctx.writeRoleContent(name, content);
    const nextSha256 = computeRoleContentSha256(content);
    log(`控制台：${existsOnDisk ? '更新' : '导入创建'}人格「${name}」（${content.length} 字符）`);
    sendJson({
        ok: true,
        role: name,
        created: !existsOnDisk,
        chars: content.length,
        sha256: nextSha256,
        warnings: ctx.roleWarnings(content),
    });
    return true;
}
// No await between the revision check, state publication and file commit.
// The persisted intent is resolved under the bridge lock before serving requests.
function prepareRoleChange(ctx, from, to) {
    const before = ctx.readRoleState();
    const active = before.role === from;
    const next = { ...before.overrides };
    const keys = Object.keys(next).filter(key => next[key] === from);
    if (!active && !keys.length)
        return null;
    for (const key of keys) {
        if (to === null)
            delete next[key];
        else
            next[key] = to;
    }
    const role = active ? to : before.role;
    ctx.writeRoleState(role, before.mode, next, { from, to, active, keys });
    return {
        active,
        rollback(failure) {
            try {
                ctx.writeRoleState(before.role, before.mode, before.overrides);
            }
            catch (rollback) {
                throw new AggregateError([failure, rollback], '人格操作回滚失败，请重启恢复');
            }
        },
        finish() {
            try {
                ctx.writeRoleState(role, before.mode, next);
            }
            catch (failure) {
                // State and file are committed. Retain the recovery marker for startup.
                fallbackChannel.publish('role-management:pending-cleanup', failure);
            }
        },
    };
}
export async function postRolesRename({ readBody, ctx, sendJson, log, }) {
    const body = await readBody();
    let from;
    let to;
    try {
        from = ctx.validateRoleName(body.from);
        to = ctx.validateRoleName(body.to);
    }
    catch (failure) {
        const error = failure;
        sendJson({ ok: false, error: error.message }, 400);
        return true;
    }
    if (from === to) {
        sendJson({ ok: true, role: to, renamed: false });
        return true;
    }
    if (!fs.existsSync(ctx.roleFilePath(from))) {
        sendJson({ ok: false, error: `人格「${from}」不存在` }, 404);
        return true;
    }
    if (fs.existsSync(ctx.roleFilePath(to))) {
        sendJson({ ok: false, error: `人格「${to}」已存在` }, 400);
        return true;
    }
    const change = prepareRoleChange(ctx, from, to);
    try {
        fs.renameSync(ctx.roleFilePath(from), ctx.roleFilePath(to));
    }
    catch (error) {
        change?.rollback(error);
        throw error;
    }
    change?.finish();
    const switched = change?.active ?? false;
    ctx.invalidateRolePresetCache?.(from);
    ctx.invalidateRolePresetCache?.(to);
    log(`控制台：人格重命名「${from}」→「${to}」${switched ? '（当前启用中，已跟随切换）' : ''}`);
    sendJson({ ok: true, role: to, renamed: true, currentFollowed: switched });
    return true;
}
export async function postRolesDelete({ readBody, ctx, sendJson, log, }) {
    const body = await readBody();
    let name;
    try {
        name = ctx.validateRoleName(body.name);
    }
    catch (failure) {
        const error = failure;
        sendJson({ ok: false, error: error.message }, 400);
        return true;
    }
    const previous = await readRoleRevision(ctx, name);
    if (previous === null) {
        sendJson({ ok: false, error: `人格「${name}」不存在` }, 404);
        return true;
    }
    if (!await backupRole(ctx, sendJson, name, previous, 'before_delete'))
        return true;
    if (!roleUnchanged(ctx, sendJson, name, previous))
        return true;
    const change = prepareRoleChange(ctx, name, null);
    try {
        fs.rmSync(ctx.roleFilePath(name));
    }
    catch (error) {
        change?.rollback(error);
        throw error;
    }
    change?.finish();
    const cleared = change?.active ?? false;
    ctx.invalidateRolePresetCache?.(name);
    log(`控制台：删除人格「${name}」${cleared ? '（该人格正在启用，已同时清除当前人格）' : ''}`);
    sendJson({ ok: true, deleted: name, clearedCurrent: cleared });
    return true;
}
export async function getRolesSnapshots({ ctx, url, sendJson, }) {
    let name;
    try {
        name = ctx.validateRoleName(url.searchParams.get('name'));
    }
    catch (failure) {
        const error = failure;
        sendJson({ ok: false, error: error.message }, 400);
        return true;
    }
    sendJson({ ok: true, name, snapshots: await listRoleSnapshotsAsync(ctx.ROLE_SNAPSHOTS_DIR, name) });
    return true;
}
export async function getRolesSnapshotContent({ req, sendJson, ctx, url, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    let name;
    try {
        name = ctx.validateRoleName(url.searchParams.get('name'));
    }
    catch (failure) {
        const error = failure;
        sendJson({ ok: false, error: error.message }, 400);
        return true;
    }
    const snapshotId = String(url.searchParams.get('snapshotId') || url.searchParams.get('id') || '').trim();
    const snap = await readRoleSnapshotAsync(ctx.ROLE_SNAPSHOTS_DIR, name, snapshotId);
    if (!snap) {
        sendJson({ ok: false, error: '找不到指定的人设历史快照' }, 404);
        return true;
    }
    sendJson({
        ok: true,
        name,
        snapshot: snap,
        sha256: computeRoleContentSha256(snap.content),
    });
    return true;
}
export async function postRolesRollback({ readBody, ctx, sendJson, log, }) {
    const body = await readBody();
    let name;
    try {
        name = ctx.validateRoleName(body.name);
    }
    catch (failure) {
        const error = failure;
        sendJson({ ok: false, error: error.message }, 400);
        return true;
    }
    const snapshotId = String(body.snapshotId ?? '').trim();
    const curr = await readRoleRevision(ctx, name);
    const snap = await readRoleSnapshotAsync(ctx.ROLE_SNAPSHOTS_DIR, name, snapshotId);
    if (!snap) {
        sendJson({ ok: false, error: '找不到指定的人设历史快照' }, 404);
        return true;
    }
    if (curr !== null && curr !== snap.content) {
        if (!await backupRole(ctx, sendJson, name, curr, 'before_rollback'))
            return true;
    }
    if (!roleUnchanged(ctx, sendJson, name, curr))
        return true;
    const restoredDoc = curr && body?.keepAvatar !== false ? mergeSnapshotKeepingCurrentAvatar(snap.content, curr) : snap.content;
    ctx.writeRoleContent(name, restoredDoc);
    log(`控制台：人设「${name}」已回滚至快照 ${snapshotId}`);
    sendJson({
        ok: true,
        name,
        content: restoredDoc,
        sha256: computeRoleContentSha256(restoredDoc),
        chars: restoredDoc.length,
        warnings: ctx.roleWarnings(restoredDoc),
        snapshots: await listRoleSnapshotsAsync(ctx.ROLE_SNAPSHOTS_DIR, name),
    });
    return true;
}
