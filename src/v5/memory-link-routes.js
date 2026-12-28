import { fallbackChannel } from '../runtime-error-telemetry.js';
import path from 'node:path';
import { cleanQqAccountRef, cleanWechatAccountRef, normalizeIdentityLinkItem, normalizeIdentityLinks, } from '../identity-links.js';
import { inspectLinkedGroupDiagnostics, normalizeLinkedGroupConfigItem, normalizeLinkedGroupsConfigList, normalizeLinkedGroupScopeRef, } from '../memory/linked-groups.js';
function createExclusions({ cfg, ctx }) {
    const collectSelfAndOwnerExclusions = () => {
        const excludeQqIds = new Set([
            cfg.ownerQq,
            cfg.ownerQQ,
            cfg.allow?.owner,
            ...(Array.isArray(cfg.allow?.owners) ? cfg.allow.owners : []),
            ctx.bot?.selfInfo?.user_id,
            ctx.selfUserId,
        ]
            .flatMap((v) => String(v ?? '').split(/[,\s]+/))
            .map((s) => cleanQqAccountRef(s))
            .filter(Boolean));
        const excludeWechatIds = new Set();
        const rawOwnerWx = String(cfg.wechat?.ownerWechatId || '').trim();
        if (rawOwnerWx)
            excludeWechatIds.add(rawOwnerWx);
        const resolvedOwnerWx = (typeof ctx.resolveOwnerWechatUid === 'function'
            ? String(ctx.resolveOwnerWechatUid() || '').trim()
            : '') || cleanWechatAccountRef(rawOwnerWx);
        if (resolvedOwnerWx)
            excludeWechatIds.add(resolvedOwnerWx);
        const wxSelf = ctx.wechatBot?.selfInfo || null;
        for (const v of [wxSelf?.user_id, wxSelf?.id, wxSelf?.wxid, wxSelf?.rawId]) {
            const s = String(v ?? '').trim();
            if (s)
                excludeWechatIds.add(s);
        }
        return {
            excludeQqIds: [...excludeQqIds],
            excludeWechatIds: [...excludeWechatIds],
        };
    };
    return collectSelfAndOwnerExclusions;
}
export async function handleMemoryLinks(input) {
    const { url, cfg, ctx, req, getMemContactsCached, sendJson, readBody, ROOT, readConfigObject, atomicWriteJson, sqliteMemory, log, } = input;
    const collectSelfAndOwnerExclusions = createExclusions(input);
    if (url.pathname === '/api/memory-v2/identity-links') {
        const ownerQqSet = new Set([
            cfg.ownerQq,
            cfg.ownerQQ,
            cfg.allow?.owner,
            ...(Array.isArray(cfg.allow?.owners) ? cfg.allow.owners : []),
        ]
            .flatMap((v) => String(v ?? '').split(/[,\s]+/))
            .map((s) => cleanQqAccountRef(s))
            .filter(Boolean));
        const ownerQQ = [...ownerQqSet][0] || '';
        const rawOwnerWechat = String(cfg.wechat?.ownerWechatId || '').trim();
        const resolvedOwnerWechatUid = (typeof ctx.resolveOwnerWechatUid === 'function'
            ? String(ctx.resolveOwnerWechatUid() || '').trim()
            : '') || cleanWechatAccountRef(rawOwnerWechat);
        const ownerPair = {
            ownerQQ,
            ownerWechatId: rawOwnerWechat,
            resolvedOwnerWechatUid,
            dualConfigured: Boolean(ownerQQ && rawOwnerWechat),
        };
        if (req.method === 'GET') {
            const links = normalizeIdentityLinks(cfg.socialV2?.identityLinks);
            let cached = null;
            try {
                cached = typeof getMemContactsCached === 'function' ? await getMemContactsCached() : null;
            }
            catch (cause) {
                fallbackChannel.publish('routes.memory-v2:fallback:handleMemoryV2Routes.getMemContactsCached', cause);
            }
            const resolvedLinks = typeof ctx.getResolvedIdentityLinks === 'function' ? ctx.getResolvedIdentityLinks() : [];
            const refreshedOwnerWxUid = (typeof ctx.resolveOwnerWechatUid === 'function'
                ? String(ctx.resolveOwnerWechatUid() || '').trim()
                : '') || ownerPair.resolvedOwnerWechatUid;
            if (refreshedOwnerWxUid)
                ownerPair.resolvedOwnerWechatUid = refreshedOwnerWxUid;
            const { excludeQqIds, excludeWechatIds } = collectSelfAndOwnerExclusions();
            const exQqSet = new Set(excludeQqIds);
            const exWxSet = new Set(excludeWechatIds.map((x) => x.toLowerCase()));
            const availableContacts = { qq: [], wechat: [] };
            for (const f of Array.isArray(cached?.friends) ? cached.friends : []) {
                if (!f)
                    continue;
                const uid = String(f.user_id ?? f.id ?? '').trim();
                if (!uid)
                    continue;
                const plat = f.platform === 'wechat' ? 'wechat' : 'qq';
                const nick = String(f.nickname || f.name || '')
                    .replace(/^\[微信\]\s*/i, '')
                    .trim();
                const remark = String(f.remark || '')
                    .replace(/^\[微信\]\s*/i, '')
                    .trim();
                const display = remark && nick && remark !== nick ? `${remark} (${nick})` : remark || nick || uid;
                if (plat === 'qq') {
                    if (!/^\d{4,20}$/.test(uid) || exQqSet.has(uid))
                        continue;
                    availableContacts.qq.push({ id: uid, name: display, nick, remark });
                }
                else {
                    const rawRef = String(f.wechatId || f.alias || f.wxid || f.rawId || '').trim();
                    if (exWxSet.has(uid.toLowerCase()) || (rawRef && exWxSet.has(rawRef.toLowerCase())))
                        continue;
                    availableContacts.wechat.push({ id: uid, rawId: rawRef, name: display, nick, remark });
                }
            }
            sendJson({ ok: true, ownerPair, links, resolvedLinks, availableContacts });
            return true;
        }
        if (req.method === 'POST') {
            return saveIdentityLinks({
                readBody,
                cfg,
                ownerQqSet,
                rawOwnerWechat,
                resolvedOwnerWechatUid,
                sendJson,
                ROOT,
                readConfigObject,
                atomicWriteJson,
                sqliteMemory,
                ctx,
                log,
                ownerPair,
            });
        }
    }
    if (url.pathname === '/api/memory-v2/linked-groups') {
        if (await handleLinkedGroups({
            getMemContactsCached,
            cfg,
            ctx,
            collectSelfAndOwnerExclusions,
            req,
            sendJson,
            readBody,
            ROOT,
            readConfigObject,
            atomicWriteJson,
            log,
        }))
            return true;
    }
    return false;
}
function createDiagnostics({ getMemContactsCached, cfg, ctx, collectSelfAndOwnerExclusions, }) {
    const collectGroupsAndDiagnostics = async (rules) => {
        const map = new Map();
        let cachedFriends = [];
        try {
            const cached = typeof getMemContactsCached === 'function' ? await getMemContactsCached() : null;
            cachedFriends = Array.isArray(cached?.friends) ? cached.friends : [];
            for (const g of Array.isArray(cached?.groups) ? cached.groups : []) {
                const gid = String(g?.group_id ?? g?.id ?? '').trim();
                if (!gid)
                    continue;
                const plat = g?.platform === 'wechat' ? 'wechat' : 'qq';
                const scope = `${plat}:group:${gid}`;
                const name = String(g?.group_name || g?.name || '').trim();
                map.set(scope, {
                    scope,
                    platform: plat,
                    name,
                    label: `[${plat === 'wechat' ? '微信' : 'QQ'}] ${name ? `${name} (${gid})` : gid}`,
                });
            }
            if (cached?.groupMap instanceof Map) {
                for (const [k, name] of cached.groupMap.entries()) {
                    const ks = String(k || '').trim();
                    if (!ks)
                        continue;
                    const isWx = ks.toLowerCase().startsWith('wechat:');
                    const bare = isWx ? ks.slice('wechat:'.length) : ks;
                    const scope = `${isWx ? 'wechat' : 'qq'}:group:${bare}`;
                    if (!map.has(scope)) {
                        map.set(scope, {
                            scope,
                            platform: isWx ? 'wechat' : 'qq',
                            name: String(name || ''),
                            label: `[${isWx ? '微信' : 'QQ'}] ${name ? `${name} (${bare})` : bare}`,
                        });
                    }
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('routes.memory-v2:fallback:collectGroupsAndDiagnostics.getMemContactsCached', cause);
        }
        for (const rawG of Array.isArray(cfg.allow?.groups) ? cfg.allow.groups : []) {
            const scope = normalizeLinkedGroupScopeRef(rawG);
            if (scope && !map.has(scope)) {
                const isWx = scope.startsWith('wechat:');
                const bare = scope.split(':')[2] || scope;
                map.set(scope, {
                    scope,
                    platform: isWx ? 'wechat' : 'qq',
                    name: '',
                    label: `[${isWx ? '微信' : 'QQ'}] 群 ${bare}`,
                });
            }
        }
        const identityLinks = typeof ctx.getResolvedIdentityLinks === 'function'
            ? ctx.getResolvedIdentityLinks({ includeUnresolved: true })
            : normalizeIdentityLinks(cfg.socialV2?.identityLinks);
        const { excludeQqIds, excludeWechatIds } = collectSelfAndOwnerExclusions();
        const diag = inspectLinkedGroupDiagnostics({
            linkedGroups: rules,
            identityLinks,
            friends: cachedFriends,
            resolveWechatUid: typeof ctx.resolveWechatUid === 'function' ? ctx.resolveWechatUid : null,
            excludeQqIds,
            excludeWechatIds,
        });
        return {
            availableGroups: [...map.values()],
            unresolved: diag.unresolved,
            candidateMatches: diag.candidateMatches,
        };
    };
    return collectGroupsAndDiagnostics;
}
async function handleLinkedGroups({ getMemContactsCached, cfg, ctx, collectSelfAndOwnerExclusions, req, sendJson, readBody, ROOT, readConfigObject, atomicWriteJson, log, }) {
    const collectGroupsAndDiagnostics = createDiagnostics({
        getMemContactsCached,
        cfg,
        ctx,
        collectSelfAndOwnerExclusions,
    });
    if (req.method === 'GET') {
        const linkedGroups = normalizeLinkedGroupsConfigList(cfg.socialV2?.memoryV2?.linkedGroups);
        const extra = await collectGroupsAndDiagnostics(linkedGroups);
        sendJson({ ok: true, linkedGroups, ...extra });
        return true;
    }
    if (req.method === 'POST') {
        const body = (await readBody()) || {};
        const action = String(body.action || '')
            .trim()
            .toLowerCase();
        const curList = normalizeLinkedGroupsConfigList(cfg.socialV2?.memoryV2?.linkedGroups);
        let nextList = curList;
        if (action === 'delete') {
            const targetId = String(body.id || '').trim();
            if (!targetId) {
                sendJson({ ok: false, error: '请指定待删除的联动群规则 ID' }, 400);
                return true;
            }
            nextList = curList.filter((x) => x.id !== targetId);
        }
        else if (action === 'toggle') {
            const targetId = String(body.id || '').trim();
            const hit = curList.find((x) => x.id === targetId);
            if (!hit) {
                sendJson({ ok: false, error: '未找到对应的联动群规则' }, 404);
                return true;
            }
            const nextEnabled = typeof body.enabled === 'boolean' ? body.enabled : !hit.enabled;
            nextList = curList.map((x) => (x.id === targetId ? { ...x, enabled: nextEnabled } : x));
        }
        else if (action === 'upsert') {
            const normItem = normalizeLinkedGroupConfigItem((typeof body.item === 'object' && body.item) || body, curList.length);
            if (!normItem) {
                sendJson({
                    ok: false,
                    error: '请填写两个不同且有效的群作用域（例如 qq:group:123456 与 wechat:group:800001）',
                }, 400);
                return true;
            }
            const idxById = curList.findIndex((x) => x.id === normItem.id);
            if (idxById >= 0) {
                nextList = curList.map((x, idx) => (idx === idxById ? normItem : x));
            }
            else {
                const filtered = curList.filter((x) => !(x.sourceScope === normItem.sourceScope && x.targetScope === normItem.targetScope));
                nextList = [...filtered, normItem];
            }
            nextList = normalizeLinkedGroupsConfigList(nextList);
        }
        else if (Array.isArray(body.linkedGroups)) {
            nextList = normalizeLinkedGroupsConfigList(body.linkedGroups);
        }
        else {
            sendJson({ ok: false, error: '无效的联动群请求参数' }, 400);
            return true;
        }
        const configFile = path.join(ROOT, 'config.json');
        const file = readConfigObject(configFile);
        file.socialV2 = {
            ...(file.socialV2 ?? {}),
            memoryV2: {
                ...(file.socialV2?.memoryV2 ?? {}),
                linkedGroups: nextList,
            },
        };
        atomicWriteJson(configFile, file);
        if (!cfg.socialV2 || typeof cfg.socialV2 !== 'object')
            cfg.socialV2 = {};
        if (!cfg.socialV2.memoryV2 || typeof cfg.socialV2.memoryV2 !== 'object')
            cfg.socialV2.memoryV2 = {};
        cfg.socialV2.memoryV2.linkedGroups = nextList;
        const extra = await collectGroupsAndDiagnostics(nextList);
        log(`控制台：跨平台联动群记忆规则已更新（共 ${nextList.length} 组）`);
        sendJson({ ok: true, linkedGroups: nextList, ...extra });
        return true;
    }
    return false;
}
async function saveIdentityLinks({ readBody, cfg, ownerQqSet, rawOwnerWechat, resolvedOwnerWechatUid, sendJson, ROOT, readConfigObject, atomicWriteJson, sqliteMemory, ctx, log, ownerPair, }) {
    const body = await readBody();
    const action = String(body?.action || '')
        .trim()
        .toLowerCase();
    const curLinks = normalizeIdentityLinks(cfg.socialV2?.identityLinks);
    let candidateLinks = curLinks;
    const checkOwnerCollision = (item) => {
        if (!item)
            return '';
        const qqClean = cleanQqAccountRef(item.qq);
        const wxClean = cleanWechatAccountRef(item.wechat);
        if (qqClean && ownerQqSet.has(qqClean)) {
            return '主人双端身份已通过「管理员 QQ + 主人微信 ID」自动互通，普通绑定不可占用主人 QQ';
        }
        const lowerWx = wxClean.toLowerCase();
        if (wxClean &&
            ((rawOwnerWechat && lowerWx === cleanWechatAccountRef(rawOwnerWechat).toLowerCase()) ||
                (resolvedOwnerWechatUid && wxClean === resolvedOwnerWechatUid))) {
            return '主人双端身份已通过「管理员 QQ + 主人微信 ID」自动互通，普通绑定不可占用主人微信 ID';
        }
        return '';
    };
    if (action === 'delete') {
        const targetId = String(body?.id || '').trim();
        if (!targetId) {
            sendJson({ ok: false, error: '请指定待删除的绑定 ID' }, 400);
            return true;
        }
        candidateLinks = curLinks.filter((x) => x.id !== targetId);
    }
    else if (action === 'upsert') {
        const normItem = normalizeIdentityLinkItem(body?.item || body, curLinks.length);
        if (!normItem) {
            sendJson({ ok: false, error: '请填写有效的数字 QQ 号与微信会话 ID / wxid / 备注' }, 400);
            return true;
        }
        const errMsg = checkOwnerCollision(normItem);
        if (errMsg) {
            sendJson({ ok: false, error: errMsg }, 400);
            return true;
        }
        const filtered = curLinks.filter((x) => x.id !== normItem.id &&
            x.qq !== normItem.qq &&
            x.wechat.toLowerCase() !== normItem.wechat.toLowerCase());
        candidateLinks = [...filtered, normItem];
    }
    else if (Array.isArray(body?.links)) {
        for (const raw of body.links) {
            const errMsg = checkOwnerCollision(raw);
            if (errMsg) {
                sendJson({ ok: false, error: errMsg }, 400);
                return true;
            }
        }
        candidateLinks = normalizeIdentityLinks(body.links);
    }
    else {
        sendJson({ ok: false, error: '无效的身份绑定请求参数' }, 400);
        return true;
    }
    const nextLinks = normalizeIdentityLinks(candidateLinks.filter((x) => !checkOwnerCollision(x)));
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    file.socialV2 = { ...(file.socialV2 ?? {}), identityLinks: nextLinks };
    atomicWriteJson(configFile, file);
    if (!cfg.socialV2 || typeof cfg.socialV2 !== 'object')
        cfg.socialV2 = {};
    cfg.socialV2.identityLinks = nextLinks;
    let merged = null;
    try {
        merged = sqliteMemory?.mergeAllUsersAffectionNow?.() || null;
    }
    catch (cause) {
        fallbackChannel.publish('routes.memory-v2:fallback:handleMemoryV2Routes.mergeAllUsersAffectionNow', cause);
    }
    const resolvedLinks = typeof ctx.getResolvedIdentityLinks === 'function' ? ctx.getResolvedIdentityLinks() : [];
    log(`控制台：跨平台同人身份绑定已更新（共 ${nextLinks.length} 组）`);
    sendJson({ ok: true, ownerPair, links: nextLinks, resolvedLinks, merged });
    return true;
}
