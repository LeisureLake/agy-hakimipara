import { inOrder, writeJsonAsync } from '../v5/atomic-json-writer.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { manualDirCommand } from '../state-acl.mjs';
export async function handleAccess(input, action) {
    if (input.req.method !== 'POST')
        return action(input);
    const body = await input.readBody();
    return inOrder(path.join(input.ROOT, 'config.json'), () => action({
        ...input, readBody: async () => body,
        atomicWriteJson: (file, value) => writeJsonAsync(input.atomicWriteJson, file, value),
    }));
}
export async function getWhitelist({ cfg, sendJson }) {
    const baseMode = cfg.accessMode === 'blacklist' ? 'blacklist' : 'whitelist';
    sendJson({
        allow: cfg.allow ?? { private: [], groups: [] },
        deny: cfg.deny ?? { private: [], groups: [] },
        ownerQQ: cfg.ownerQQ ?? null,
        adminQQs: Array.isArray(cfg.adminQQs) ? cfg.adminQQs : [],
        accessMode: baseMode,
        groupAccessMode: (cfg.groupAccessMode ?? baseMode) === 'blacklist' ? 'blacklist' : 'whitelist',
        privateAccessMode: (cfg.privateAccessMode ?? baseMode) === 'blacklist' ? 'blacklist' : 'whitelist',
    });
    return true;
}
export async function getSecurity({ cfg, sendJson, ctx, STATE_DIR, }) {
    const sec = cfg.security ?? {};
    sendJson({
        security: {
            interceptNotify: sec.interceptNotify !== false,
            interceptNotifyOwner: sec.interceptNotifyOwner !== false,
            normalSessionPolicy: sec.normalSessionPolicy === 'conservative' ? 'conservative' : 'permissive',
        },
        stateDir: {
            hardened: ctx.stateDirHardened,
            path: STATE_DIR,
            manualCommand: process.platform === 'win32' ? manualDirCommand(STATE_DIR) : `chmod 700 "${STATE_DIR}"`,
        },
    });
    return true;
}
export async function postSecurity({ readBody, ctx, sendJson, STATE_DIR, ROOT, readConfigObject, atomicWriteJson, cfg, log, }) {
    const body = await readBody();
    if (body.rehardenStateDir === true) {
        ctx.stateDirHardened = null;
        ctx.hardenStateDirAcl();
        sendJson({ ok: ctx.stateDirHardened === true, hardened: ctx.stateDirHardened, path: STATE_DIR });
        return true;
    }
    const configFile = path.join(ROOT, 'config.json');
    return inOrder(configFile, async () => {
        const file = readConfigObject(configFile);
        const next = { ...(file.security ?? {}) };
        if (body.interceptNotify !== undefined) {
            next.interceptNotify = Boolean(body.interceptNotify);
        }
        else if (next.interceptNotify === undefined) {
            next.interceptNotify = true;
        }
        if (body.interceptNotifyOwner !== undefined) {
            next.interceptNotifyOwner = Boolean(body.interceptNotifyOwner);
        }
        else if (next.interceptNotifyOwner === undefined) {
            next.interceptNotifyOwner = true;
        }
        if (body.normalSessionPolicy !== undefined) {
            next.normalSessionPolicy = body.normalSessionPolicy === 'conservative' ? 'conservative' : 'permissive';
        }
        else {
            next.normalSessionPolicy = next.normalSessionPolicy === 'conservative' ? 'conservative' : 'permissive';
        }
        file.security = next;
        await writeJsonAsync(atomicWriteJson, configFile, file);
        cfg.security = { ...(cfg.security ?? {}), ...next };
        log(`控制台：安全与权限策略已更新（interceptNotify=${cfg.security.interceptNotify}, interceptNotifyOwner=${cfg.security.interceptNotifyOwner}, normalSessionPolicy=${cfg.security.normalSessionPolicy}）`);
        sendJson({ ok: true, security: cfg.security });
        return true;
    });
}
export async function postConsoleToken({ readBody, sendJson, ROOT, readConfigObject, atomicWriteJson, cfg, atomicWriteText, STATE_DIR, ctx, log, }) {
    const body = await readBody();
    let newToken = String(body.token ?? '').trim();
    const generated = !newToken;
    if (generated) {
        newToken = crypto.randomBytes(24).toString('hex');
    }
    if (newToken.length < 16) {
        sendJson({ ok: false, error: '控制台访问令牌至少需要 16 位；留空可生成随机令牌' }, 400);
        return true;
    }
    if (newToken.length > 128) {
        sendJson({ ok: false, error: '控制台访问令牌不能超过 128 位' }, 400);
        return true;
    }
    if (!/^[A-Za-z0-9_-]+$/.test(newToken)) {
        sendJson({ ok: false, error: '控制台访问令牌只能包含字母、数字、下划线或短横线' }, 400);
        return true;
    }
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    file.consoleToken = generated ? '' : newToken;
    atomicWriteJson(configFile, file);
    cfg.consoleToken = generated ? '' : newToken;
    atomicWriteText(path.join(STATE_DIR, 'console-token'), newToken);
    ctx.consoleToken = newToken;
    log(`控制台：访问令牌已${generated ? '重新生成' : '手动修改'}（不记录完整值）`);
    sendJson({ ok: true, token: newToken, generated });
    return true;
}
