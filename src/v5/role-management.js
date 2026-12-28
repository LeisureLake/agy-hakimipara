import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { maxRoleFileBytes, listRoleSnapshots, readRoleSnapshot, extractRoleMetadata, mergeSnapshotKeepingCurrentAvatar, roleCharStats, roleSectionReport, saveRoleSnapshot, } from '../role-card.js';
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
        if (!fs.existsSync(ctx.roleFilePath(name))) {
            sendJson({ ok: false, error: `角色「${name}」不存在（roles/${name}.md）` }, 400);
            return true;
        }
        ctx.writeRoleState(name, rs.mode);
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
    const rs = ctx.readRoleState();
    const summaries = ctx.roleSummaries();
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
    if (!fs.existsSync(ctx.roleFilePath(name))) {
        sendJson({ ok: false, error: `人格「${name}」不存在` }, 404);
        return true;
    }
    const content = ctx.readRoleContent(name);
    const meta = extractRoleMetadata(content, name);
    const stateDir = ctx.STATE_DIR || (ctx.ROLE_SNAPSHOTS_DIR ? path.dirname(ctx.ROLE_SNAPSHOTS_DIR) : '');
    const hasAvatar = Boolean(meta.avatar && stateDir && fs.existsSync(path.join(stateDir, 'role-avatars', meta.avatar)));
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
    if (fs.existsSync(ctx.roleFilePath(name))) {
        sendJson({ ok: false, error: `人格「${name}」已存在` }, 400);
        return true;
    }
    ctx.writeRoleContent(name, content);
    log(`控制台：创建人格「${name}」（${content.length} 字符）`);
    sendJson({
        ok: true,
        role: name,
        sha256: computeRoleContentSha256(content),
        warnings: ctx.roleWarnings(content),
    });
    return true;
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
    const existsOnDisk = fs.existsSync(ctx.roleFilePath(name));
    if (!existsOnDisk && url.pathname === '/api/roles/update') {
        sendJson({ ok: false, error: `人格「${name}」不存在` }, 404);
        return true;
    }
    if (existsOnDisk) {
        const prevContent = ctx.readRoleContent(name);
        const currentSha256 = computeRoleContentSha256(prevContent);
        const expectedSha256 = String(body.expectedSha256 || '')
            .trim()
            .toLowerCase();
        if (expectedSha256 && expectedSha256 !== currentSha256 && body.forceOverwrite !== true) {
            sendJson({
                ok: false,
                conflict: true,
                code: 'ERR_ROLE_SHA256_MISMATCH',
                currentSha256,
                error: '该角色卡已在外部（CLI 或其他窗口）被修改，请先重新载入最新版，或选择备份磁盘版并强制保存',
            }, 409);
            return true;
        }
        try {
            if (prevContent !== content) {
                const snapReason = expectedSha256 && expectedSha256 !== currentSha256
                    ? 'before_force_overwrite'
                    : String(body.reason || 'before_update');
                saveRoleSnapshot(ctx.ROLE_SNAPSHOTS_DIR, name, prevContent, { reason: snapReason });
            }
        }
        catch (cause) {
            fallbackChannel.publish('routes.console-admin-transports-and-roles:write:handleConsoleAdminTransportsAndRoles.saveRoleSnapshot', cause);
        }
    }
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
    fs.renameSync(ctx.roleFilePath(from), ctx.roleFilePath(to));
    const rs = ctx.readRoleState();
    const switched = rs.role === from;
    const nextOverrides = { ...(rs.overrides || {}) };
    let ovChanged = false;
    for (const [sk, rn] of Object.entries(nextOverrides)) {
        if (rn === from) {
            nextOverrides[sk] = to;
            ovChanged = true;
        }
    }
    if (switched || ovChanged)
        ctx.writeRoleState(switched ? to : rs.role, rs.mode, nextOverrides);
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
    if (!fs.existsSync(ctx.roleFilePath(name))) {
        sendJson({ ok: false, error: `人格「${name}」不存在` }, 404);
        return true;
    }
    try {
        saveRoleSnapshot(ctx.ROLE_SNAPSHOTS_DIR, name, ctx.readRoleContent(name), {
            reason: 'before_delete',
        });
    }
    catch (cause) {
        fallbackChannel.publish('routes.console-admin-transports-and-roles:write:handleConsoleAdminTransportsAndRoles.saveRoleSnapshot', cause);
    }
    fs.rmSync(ctx.roleFilePath(name));
    const rs = ctx.readRoleState();
    const cleared = rs.role === name;
    const nextOverrides = { ...(rs.overrides || {}) };
    let ovChanged = false;
    for (const [sk, rn] of Object.entries(nextOverrides)) {
        if (rn === name) {
            delete nextOverrides[sk];
            ovChanged = true;
        }
    }
    if (cleared || ovChanged)
        ctx.writeRoleState(cleared ? null : rs.role, rs.mode, nextOverrides);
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
    sendJson({ ok: true, name, snapshots: listRoleSnapshots(ctx.ROLE_SNAPSHOTS_DIR, name) });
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
    const snap = readRoleSnapshot(ctx.ROLE_SNAPSHOTS_DIR, name, snapshotId);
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
    const snap = readRoleSnapshot(ctx.ROLE_SNAPSHOTS_DIR, name, snapshotId);
    if (!snap) {
        sendJson({ ok: false, error: '找不到指定的人设历史快照' }, 404);
        return true;
    }
    let curr = '';
    if (fs.existsSync(ctx.roleFilePath(name))) {
        try {
            curr = ctx.readRoleContent(name);
            if (curr !== snap.content) {
                saveRoleSnapshot(ctx.ROLE_SNAPSHOTS_DIR, name, curr, { reason: 'before_rollback' });
            }
        }
        catch (cause) {
            fallbackChannel.publish('routes.console-admin-transports-and-roles:write:handleConsoleAdminTransportsAndRoles.saveRoleSnapshot', cause);
        }
    }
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
        snapshots: listRoleSnapshots(ctx.ROLE_SNAPSHOTS_DIR, name),
    });
    return true;
}
