import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { sniffImage } from './image-plan.js';
import { parsePlatformKey } from '../platform-key.js';
import { inOrder, publishAtomicText } from './atomic-json-writer.js';
const rights = ['storage', 'model', 'media', 'policy'];
const deny = '插件未获授权或当前会话不可用';
const hash = (value) => createHash('sha256').update(value).digest('hex');
export function requestedAccess(raw, fallback) {
    if (raw === undefined)
        raw = fallback;
    return Array.isArray(raw) ? rights.filter(key => raw.includes(key)) : [];
}
function record(data) {
    return !!data && typeof data === 'object' && !Array.isArray(data);
}
async function read(file) {
    try {
        const data = JSON.parse(await fs.readFile(file, 'utf8'));
        if (!record(data))
            throw Error('invalid plugin state');
        return data;
    }
    catch (err) {
        if (err.code === 'ENOENT')
            return {};
        throw err;
    }
}
function validKey(value) {
    return typeof value === 'string' && /^[a-zA-Z][\w.-]{0,47}$/.test(value) && !Object.hasOwn(Object.prototype, value);
}
function updateValue(data, key, req) {
    if (req.kind === 'increment') {
        const next = Number(data[key] ?? 0) + 1;
        if (!Number.isSafeInteger(next))
            throw Error('invalid counter');
        data[key] = next;
    }
    else if (req.kind === 'set' && typeof req.value === 'string' && req.value.length <= 1000)
        data[key] = req.value;
    else if (req.kind === 'remove')
        delete data[key];
    else
        throw Error('invalid storage operation');
}
async function storage(file, req, current) {
    return inOrder(file, async () => {
        const data = await read(file);
        const key = req.key;
        if (!validKey(key) || !current())
            throw Error('invalid key');
        // Renames are additive so an older version can still read its original keys.
        if (!Object.hasOwn(data, key) && validKey(req.previousKey) && Object.hasOwn(data, req.previousKey))
            data[key] = data[req.previousKey];
        if (req.kind === 'get')
            return String(data[key] ?? '暂无记录');
        updateValue(data, key, req);
        const text = JSON.stringify(data);
        if (Object.keys(data).length > 64 || Buffer.byteLength(text) > 16384)
            throw Error('storage quota');
        await publishAtomicText(file, text, current);
        return String(data[key] ?? '已删除');
    });
}
const policies = new WeakMap();
// undefined means the installation has never opted into delegation. null is a revoked lease.
export function openPolicy(manager, id) {
    return manager ? policies.get(manager)?.(id) : undefined;
}
const policyIds = new Set(['idiom-analyzer', 'video-extractor', 'repeat-chain', 'search-ranking', 'music-policy', 'fact-check-policy', 'sticker-learning', 'trpg-dice-policy', 'tabletop-policy', 'image-search-policy']);
const learning = new WeakMap();
export function stickerLearningRules(manager) {
    return manager ? learning.get(manager)?.() : undefined;
}
function image(value) {
    if (typeof value !== 'string' || value.length > 262144 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(value))
        return;
    const bytes = Buffer.from(value, 'base64');
    if (bytes.toString('base64') !== value)
        return;
    const info = sniffImage(bytes);
    if (!info || !['png', 'jpeg'].includes(info.format) || info.animated ||
        info.width < 1 || info.height < 1 || info.width > 2048 || info.height > 2048)
        return;
    return 'base64://' + value;
}
function mediaReply(raw, platform, current) {
    if (platform === 'wechat')
        return { reply: deny };
    if (raw.kind === 'image') {
        const file = image(raw.base64);
        if (!file)
            return { reply: deny };
        return { reply: '', image: file, checkCurrentTarget: current };
    }
    if (typeof raw.id !== 'number' || !Number.isInteger(raw.id) || raw.id < 0 || raw.id > 399)
        return { reply: deny };
    return { reply: '', face: raw.id, checkCurrentTarget: current };
}
function bindCommandPolicies(manager, run, adoptedPolicy, entries, active) {
    policies.set(manager, async (id) => {
        if (!await adoptedPolicy(id))
            return undefined;
        const entry = entries.get(id);
        if (!entry)
            return null;
        const signal = entry.generation.signal;
        const current = () => !signal.aborted && entries.get(id) === entry && active(entry.plugin) && entry.granted.includes('policy');
        if (!current())
            return null;
        return { current, async call(action, payload) {
                if (!current())
                    return null;
                const res = await run(id, action, payload, current);
                return current() && res.ok && record(res.result) ? res.result : null;
            } };
    });
}
export function createPluginServices(stateDir, active) {
    const entries = new Map();
    const busy = new Set();
    const cooldown = new Map();
    let model;
    const folder = (id) => path.join(stateDir, 'plugin-services', hash(id));
    const permissionFile = (id) => path.join(folder(id), 'access.json');
    const adopted = new Map();
    async function adoptedPolicy(id) {
        if (!stateDir || !policyIds.has(id))
            return false;
        if (!adopted.has(id)) {
            try {
                const state = await read(permissionFile(id));
                if (!adopted.has(id))
                    adopted.set(id, state.adopted === true);
            }
            catch {
                return true;
            }
        }
        return adopted.get(id) === true;
    }
    function invalidate(id) {
        const entry = entries.get(id);
        if (!entry)
            return;
        entry.generation.abort();
        entry.generation = new AbortController();
    }
    function forget(id) {
        invalidate(id);
        entries.delete(id);
        cooldown.delete(id);
    }
    const absent = new Set();
    async function revokeAbsentPolicies(registry) {
        // Disabled packages may have no live entry after a cold start. Revoke by registry presence.
        for (const id of policyIds) {
            if (registry.has(id)) {
                absent.delete(id);
                // Synchronous group handling must know about an earlier opt-in even when disabled.
                if ((id === 'repeat-chain' || id === 'sticker-learning') && await adoptedPolicy(id))
                    adopted.set(id, true);
            }
            else if (!absent.has(id)) {
                if (await adoptedPolicy(id)) {
                    // An unreadable grant must neither restore automatic learning nor be overwritten.
                    if (adopted.has(id))
                        await revokeRemoved(id);
                    else
                        adopted.set(id, true);
                }
                absent.add(id);
            }
        }
    }
    async function refresh(registry) {
        await revokeAbsentPolicies(registry);
        for (const [id, entry] of entries) {
            if (registry.get(id) === entry.plugin)
                continue;
            forget(id);
            if (!registry.has(id) && !policyIds.has(id))
                await revokeRemoved(id);
        }
        for (const plugin of registry.values()) {
            const { id, filePath } = plugin;
            if (!stateDir || !filePath || plugin.loadFailed || !plugin.hostAccess?.length || entries.has(id))
                continue;
            try {
                const fingerprint = hash(JSON.stringify([id, plugin.version, plugin.fileName, plugin.hostAccess, hash(await fs.readFile(filePath))]));
                const stored = await inOrder(permissionFile(id), () => read(permissionFile(id)));
                if (registry.get(id) !== plugin)
                    continue;
                const granted = stored.fingerprint === fingerprint ? requestedAccess(stored.granted) : [];
                entries.set(id, { plugin, fingerprint, granted, generation: new AbortController() });
            }
            catch {
                // Bad state must not grant access or prevent unrelated extensions from loading.
                plugin.lastError = '无法核验插件授权，请检查插件入口及授权文件';
            }
        }
    }
    async function revokeRemoved(id) {
        const file = permissionFile(id);
        await inOrder(file, async () => {
            if (await adoptedPolicy(id)) {
                const stored = await read(file);
                if (stored.fingerprint)
                    await publishAtomicText(file, '{"adopted":true}', () => true);
            }
            else
                await fs.rm(file, { force: true });
        });
    }
    async function setHostAccess(id, raw, expected) {
        const entry = entries.get(id);
        const granted = requestedAccess(raw);
        if (granted.includes('policy') && !policyIds.has(id))
            return { ok: false, error: '此插件没有可接管的功能' };
        if (!entry || !Array.isArray(raw) || raw.length !== granted.length ||
            (expected !== undefined && expected !== entry.fingerprint) ||
            granted.some(key => !entry.plugin.hostAccess?.includes(key)))
            return { ok: false, error: '无效授权或插件版本已变化' };
        const file = permissionFile(id);
        try {
            return await inOrder(file, async () => {
                const current = () => entries.get(id) === entry;
                if (!current())
                    throw Error('stale');
                const delegated = granted.includes('policy') || await adoptedPolicy(id);
                invalidate(id);
                entry.granted = [];
                await publishAtomicText(file, JSON.stringify({ fingerprint: entry.fingerprint, granted, ...(delegated ? { adopted: true } : {}) }), current);
                if (!current())
                    throw Error('stale');
                if (delegated)
                    adopted.set(id, true);
                entry.granted = granted;
                return { ok: true };
            });
        }
        catch {
            return { ok: false, error: '授权保存失败，请重试' };
        }
    }
    function describe(id) {
        const entry = entries.get(id);
        return entry ? { hostAccess: entry.plugin.hostAccess?.slice(), granted: entry.granted.slice(), fingerprint: entry.fingerprint } : {};
    }
    async function generate(id, prompt, signal) {
        if (!model || typeof prompt !== 'string' || !prompt.trim() || prompt.length > 1000)
            return '模型不可用或请求不符合限制';
        if (busy.has(id) || busy.size >= 3 || (cooldown.get(id) ?? 0) > Date.now())
            return '模型请求过于频繁';
        busy.add(id);
        cooldown.set(id, Date.now() + 10000);
        try {
            const bound = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
            const result = await model(id, prompt, bound);
            bound.throwIfAborted();
            return result;
        }
        finally {
            busy.delete(id);
        }
    }
    function capture() {
        return new Map([...entries].map(([id, e]) => [id, e.generation.signal]));
    }
    async function execute(id, raw, scope, snapshot) {
        const entry = entries.get(id);
        const signal = snapshot.get(id);
        if (!record(raw))
            return { reply: deny };
        const parsed = parsePlatformKey(scope);
        const kind = raw.kind;
        const right = kind === 'model' ? 'model' : (kind === 'face' || kind === 'image') ? 'media' : 'storage';
        const current = () => !!entry && !!signal && !signal.aborted && active(entry.plugin) &&
            entry.granted.includes(right) && entries.get(id) === entry;
        if (!parsed || !current() || !signal)
            return { reply: deny };
        const session = (parsed.platform || 'qq') + ':' + parsed.bareKey;
        try {
            if (right === 'media')
                return mediaReply(raw, parsed.platform, current);
            const reply = kind === 'model'
                ? await generate(id, raw.prompt, signal)
                : await storage(path.join(folder(id), hash(session) + '.json'), raw, current);
            return current() ? { reply: reply.slice(0, 1500), checkCurrentTarget: current } : { reply: '' };
        }
        catch {
            return { reply: current() ? '插件服务暂不可用' : '' };
        }
    }
    function close() { for (const id of entries.keys())
        forget(id); }
    const rules = declarativeRules(adopted, entries, active);
    function bindPolicies(manager, run, settings) {
        bindCommandPolicies(manager, run, adoptedPolicy, entries, active);
        learning.set(manager, () => rules.sticker(settings));
    }
    return { repeatRules: rules.repeat, bindPolicies, describe, refresh, invalidate, close, execute, capture, setHostAccess, bindModel(fn) { model = fn; } };
}
function declarativeRules(adopted, entries, active) {
    function reader(id, parse) {
        return (settings) => {
            if (!adopted.get(id))
                return undefined;
            const entry = entries.get(id);
            if (!entry || !active(entry.plugin) || !entry.granted.includes('policy'))
                return null;
            return { epoch: entry.generation.signal, ...parse(settings.get(id)) };
        };
    }
    return {
        repeat: reader('repeat-chain', cfg => ({ textOnly: cfg?.textOnly === true, threePeople: cfg?.threePeople === true })),
        sticker: reader('sticker-learning', cfg => ({
            groupsOnly: cfg?.groupsOnly === true, messageOnly: cfg?.messageOnly === true, requireRemark: cfg?.requireRemark === true,
        })),
    };
}
