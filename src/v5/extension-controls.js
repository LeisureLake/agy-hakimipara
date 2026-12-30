import { EXT_SCHEDULER_ID_RE, MAX_SCHEDULED_EXTENSIONS, normalizeSchedulerSettings, } from '../extensions/scheduled-text-policy.js';
export async function postExtensionsScheduler({ readBody, cfg, sendJson, extensionManager, persistSchedulerSettings, log, }) {
    const body = await readBody();
    const cur = normalizeSchedulerSettings(cfg?.extensions?.scheduler);
    if (typeof body?.id === 'string' && body.id.trim() !== '') {
        const id = body.id.trim();
        if (!EXT_SCHEDULER_ID_RE.test(id)) {
            sendJson({ ok: false, error: '扩展 id 格式无效' }, 400);
            return true;
        }
        const allowed = body?.allowed === true;
        let nextAllowed = cur.allowedExtensions;
        let nextEnabled = cur.enabled;
        if (allowed) {
            const installed = extensionManager.list().some((e) => e && e.id === id);
            if (!installed) {
                sendJson({ ok: false, error: '扩展不存在或未安装' }, 404);
                return true;
            }
            if (!cur.allowedExtensions.includes(id) && cur.allowedExtensions.length >= MAX_SCHEDULED_EXTENSIONS) {
                sendJson({ ok: false, error: `定时调度白名单最多允许 ${MAX_SCHEDULED_EXTENSIONS} 个扩展` }, 400);
                return true;
            }
            nextAllowed = [...new Set([...cur.allowedExtensions, id])];
            nextEnabled = body?.enabled === false ? false : true;
        }
        else {
            nextAllowed = cur.allowedExtensions.filter((x) => x !== id);
            nextEnabled = typeof body?.enabled === 'boolean' ? body.enabled : cur.enabled;
        }
        const scheduler = await persistSchedulerSettings({
            enabled: nextEnabled,
            allowedExtensions: nextAllowed,
        });
        log(`控制台：已${allowed ? '授权' : '取消'}扩展 ${id} 后台定时调度 (总开关=${scheduler.enabled ? '开' : '关'})`);
        sendJson({
            ok: true,
            scheduler,
            extensions: extensionManager.list(),
            stats: extensionManager.getStats(),
        });
        return true;
    }
    const hasEnabled = typeof body?.enabled === 'boolean';
    const hasList = Array.isArray(body?.allowedExtensions);
    if (!hasEnabled && !hasList) {
        sendJson({ ok: false, error: '请提供 enabled 或 allowedExtensions 参数' }, 400);
        return true;
    }
    let nextAllowed = cur.allowedExtensions;
    if (Array.isArray(body?.allowedExtensions)) {
        const seen = new Set();
        for (const rawId of body.allowedExtensions) {
            if (typeof rawId !== 'string' || !EXT_SCHEDULER_ID_RE.test(rawId.trim())) {
                sendJson({ ok: false, error: `无效的扩展 id：${String(rawId)}` }, 400);
                return true;
            }
            seen.add(rawId.trim());
        }
        if (seen.size > MAX_SCHEDULED_EXTENSIONS) {
            sendJson({ ok: false, error: `定时调度白名单最多允许 ${MAX_SCHEDULED_EXTENSIONS} 个扩展` }, 400);
            return true;
        }
        nextAllowed = [...seen];
    }
    const nextEnabled = hasEnabled ? body.enabled : cur.enabled;
    const scheduler = await persistSchedulerSettings({
        enabled: nextEnabled,
        allowedExtensions: nextAllowed,
    });
    log(`控制台：已更新扩展定时调度设置 (总开关=${scheduler.enabled ? '开' : '关'}，白名单 ${scheduler.allowedExtensions.length} 个)`);
    sendJson({
        ok: true,
        scheduler,
        extensions: extensionManager.list(),
        stats: extensionManager.getStats(),
    });
    return true;
}
export async function postExtensionsReload({ extensionManager, maybeSyncQqFileBridgeMcp, log, sendJson, }) {
    const list = await extensionManager.reload();
    maybeSyncQqFileBridgeMcp();
    log(`控制台：已热重载扩展目录 (${list.length} 个插件)`);
    sendJson({ ok: true, extensions: list, stats: extensionManager.getStats() });
    return true;
}
export async function postExtensionsToggle({ readBody, extensionManager, sendJson, maybeSyncQqFileBridgeMcp, log, }) {
    const body = await readBody();
    const id = String(body?.id ?? '').trim();
    const enabled = body?.enabled === true;
    const res = extensionManager.setEnabled(id, enabled);
    if (!res.ok) {
        sendJson(res, 404);
        return true;
    }
    maybeSyncQqFileBridgeMcp(id);
    log(`控制台：扩展 ${id} 已${enabled ? '启用' : '停用'}`);
    sendJson({ ...res, extensions: extensionManager.list(), stats: extensionManager.getStats() });
    return true;
}
export async function postExtensionsConfig({ readBody, sendJson, extensionManager, log, }) {
    const body = await readBody();
    const id = String(body?.id ?? '').trim();
    if (!id) {
        sendJson({ ok: false, error: '扩展 id 不能为空' }, 400);
        return true;
    }
    const res = await extensionManager.updateConfig(id, body?.config ?? {}, {
        clearSecrets: Array.isArray(body?.clearSecrets) ? body.clearSecrets : [],
        replaceAll: body?.replaceAll === true,
    });
    if (!res.ok) {
        sendJson(res, res.status || 400);
        return true;
    }
    log(`控制台：已保存扩展 ${id} 配置`);
    sendJson({ ...res, extensions: extensionManager.list(), stats: extensionManager.getStats() });
    return true;
}
export async function postExtensionsAction({ readBody, sendJson, extensionManager, }) {
    const body = await readBody();
    const id = String(body?.id ?? '').trim();
    const action = String(body?.action ?? '').trim();
    if (!id || !action) {
        sendJson({ ok: false, error: '扩展 id 与 action 不能为空' }, 400);
        return true;
    }
    const res = await extensionManager.runAction(id, action, body?.payload ?? {});
    sendJson({ ...res, extensions: extensionManager.list(), stats: extensionManager.getStats() }, res.ok ? 200 : res.status || 400);
    return true;
}
export async function getExtensionsSetupGuide({ url, sendJson, extensionManager, }) {
    const id = String(url.searchParams.get('id') || '').trim();
    if (!id) {
        sendJson({ ok: false, error: '扩展 id 不能为空' }, 400);
        return true;
    }
    const res = await extensionManager.getSetupGuide(id);
    sendJson(res, res.ok ? 200 : res.status || 400);
    return true;
}
export async function postExtensionsTestCommand({ readBody, sendJson, extensionManager, }) {
    const body = await readBody();
    const id = String(body?.id ?? '').trim();
    const text = String(body?.text ?? '').trim();
    if (!id || !text) {
        sendJson({ ok: false, error: '扩展 id 与测试命令不能为空' }, 400);
        return true;
    }
    const res = await extensionManager.testCommand(id, text, {
        sessionKey: String(body?.sessionKey || 'console:test').trim() || 'console:test',
        userId: '0',
        senderName: '控制台测试',
        senderCard: '',
        senderNickname: '控制台测试',
        mentions: [],
    });
    sendJson({ ...res, extensions: extensionManager.list(), stats: extensionManager.getStats() }, res.ok ? 200 : res.status || 400);
    return true;
}
export async function postExtensionsScaffold({ readBody, extensionManager, sendJson, log, }) {
    const body = await readBody();
    if (typeof extensionManager.createScaffold !== 'function') {
        sendJson({ ok: false, error: '当前加载器不支持脚手架创建' }, 501);
        return true;
    }
    const res = await extensionManager.createScaffold({
        id: body?.id,
        name: body?.name,
        description: body?.description,
        module: body?.module,
        author: body?.author,
    });
    if (res.ok) {
        log(`控制台：已新建扩展模板 ${res.id}（所属模块：${res.moduleLabel}）`);
    }
    sendJson(res, res.ok ? 200 : res.status || 400);
    return true;
}
