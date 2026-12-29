export const SUPPORTED_PLATFORMS = Object.freeze(['qq', 'wechat']);
const clean = (x) => String(x ?? '').trim();
function platformOf(raw) {
    const value = clean(raw).toLowerCase();
    return SUPPORTED_PLATFORMS.find((p) => p === value);
}
function numericId(value) {
    const n = Number(value);
    return /^\d+$/.test(value) && Number.isSafeInteger(n) && n > 0 ? String(n) : null;
}
export function parsePlatformKey(raw) {
    const match = /^(?:(qq|wechat):)?(group|private):(\d+)$/.exec(clean(raw).toLowerCase());
    if (!match)
        return null;
    const platform = platformOf(match[1]) ?? '';
    const kind = match[2];
    const id = numericId(match[3]);
    if (!id)
        return null;
    const bareKey = kind + ':' + id;
    return {
        platform,
        kind,
        id,
        explicit: !!platform,
        bareKey,
        key: platform ? platform + ':' + bareKey : bareKey,
    };
}
export function makePlatformKey(platform, kind, id) {
    const p = platformOf(platform);
    const k = clean(kind).toLowerCase();
    const n = numericId(clean(id));
    if (!p)
        throw Error('不支持的平台命名空间: ' + platform);
    if (k !== 'group' && k !== 'private')
        throw Error('无效的会话类型: ' + kind);
    if (!n)
        throw Error('无效的会话 ID: ' + id);
    return p + ':' + k + ':' + n;
}
export function canonicalPlatformSessionKey(raw) {
    return parsePlatformKey(raw)?.key ?? null;
}
export function contactCompositeKey(platform, id) {
    return clean(id) ? (platformOf(platform) ?? 'qq') + ':' + clean(id) : '';
}
export function resolveLegacyBareKey(raw, contacts = {}) {
    const parsed = parsePlatformKey(raw);
    if (!parsed)
        return { ok: false, status: 'invalid', platform: '', key: null };
    if (parsed.explicit)
        return { ok: true, status: 'explicit', platform: parsed.platform, key: parsed.key, parsed };
    const group = parsed.kind === 'group';
    const qq = !!(group ? contacts.qqGroups : contacts.qqFriends)?.has?.(parsed.id);
    const wx = !!(group ? contacts.wechatGroups : contacts.wechatFriends)?.has?.(parsed.id);
    if (qq === wx)
        return { ok: false, status: qq ? 'ambiguous' : 'unknown', platform: '', key: null, parsed };
    const platform = qq ? 'qq' : 'wechat';
    return { ok: true, status: 'resolved', platform, key: platform + ':' + parsed.key, parsed };
}
export const extractSessionParts = parsePlatformKey;
export const isGroupSessionKey = (key) => parsePlatformKey(key)?.kind === 'group';
export const isPrivateSessionKey = (key) => parsePlatformKey(key)?.kind === 'private';
export function validateRouteSessionTarget(raw, request, ctx) {
    const fail = (status, error) => ({ ok: false, status, error });
    const parsed = parsePlatformKey(raw);
    if (!parsed)
        return fail(400, clean(raw)
            ? 'key 格式应为 qq:group:<id> / wechat:group:<id> / qq:private:<id> / wechat:private:<id>'
            : 'key 不能为空');
    const requested = platformOf(request);
    if (clean(request) && !requested)
        return fail(400, '不支持的 platform 参数: ' + request);
    let { platform, key } = parsed;
    let source = '会话命名空间';
    if (!parsed.explicit && ctx?.resolveSessionPlatform) {
        const res = ctx.resolveSessionPlatform(key);
        if (!res?.ok || !res.platform)
            return fail(400, '会话 key 缺少平台命名空间或存在跨平台 ID 撞号（' +
                (res?.status || 'unknown') +
                '），请使用 qq:/wechat: 前缀');
        platform = res.platform;
        key = res.key || makePlatformKey(platform, parsed.kind, parsed.id);
        source = '已绑定会话平台';
    }
    else if (!parsed.explicit && ctx?.isWechatKey?.(key)) {
        platform = 'wechat';
        source = '会话映射';
    }
    if (platform && requested && platform !== requested)
        return fail(403, 'platform 参数 (' + requested + ') 与' + source + ' (' + platform + ') 不一致');
    return {
        ok: true,
        platform,
        kind: parsed.kind,
        id: Number(parsed.id),
        idStr: parsed.id,
        key,
        parsed,
    };
}
// An invalid non-empty allowlist must not silently become unrestricted.
export function parseAllowedGroupIds(val) {
    const arr = Array.isArray(val)
        ? val
        : typeof val === 'string'
            ? val.split(/[\s,，、;；]+/).filter(Boolean)
            : [];
    const parsed = [
        ...new Set(arr
            .map((x) => String(x || '')
            .trim()
            .replace(/^(?:(?:qq|wechat):)?group:/i, ''))
            .filter((x) => /^\d{4,20}$/.test(x))),
    ].slice(0, 100);
    if (arr.length > 0 && parsed.length === 0)
        return ['__invalid_none__'];
    return parsed;
}
/**
 * 解析合法的存档会话归属：
 * - `group:<id>` / `qq:group:<id>` / `private:<id>` / `qq:private:<id>` -> `group:<id>` / `private:<id>`
 * - `wechat:group:<id>` / `wechat:private:<id>` -> `wechat:<kind>:<id>`（与 QQ 数字 ID 严格隔离）
 */
export function parseStoredSessionScope(raw) {
    const s = String(raw ?? '').trim();
    const qqMatch = /^(?:qq:)?(group|private):(\d{1,20})$/.exec(s);
    if (qqMatch) {
        const id = Number(qqMatch[2]);
        if (Number.isSafeInteger(id) && id > 0)
            return `${qqMatch[1]}:${id}`;
        return '';
    }
    const wxMatch = /^wechat:(group|private):(\d{1,20})$/.exec(s);
    if (wxMatch) {
        const id = Number(wxMatch[2]);
        if (Number.isSafeInteger(id) && id > 0)
            return `wechat:${wxMatch[1]}:${id}`;
    }
    return '';
}
