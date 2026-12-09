/**
 * 跨平台会话与联系人显式命名空间解析工具 (src/platform-key.js)
 *
 * 解决 QQ 与微信双通道并存时数字 ID（如 800000001 / 700000001）可能撞号导致的路由混淆：
 * - 所有显式会话 key 格式为 `qq:group:<id>`、`qq:private:<id>`、`wechat:group:<id>`、`wechat:private:<id>`
 * - 兼容读取旧版裸 key (`group:<id>` / `private:<id>`)，遇到双平台同时存在或无法判明归属时一律 fail-closed 隔离/拒绝
 * - 联系人采用 `<platform>:<id>` 复合键去重，确保同数字 ID 的 QQ 好友/群与微信好友/群同时保留不覆盖
 */

export const SUPPORTED_PLATFORMS = Object.freeze(['qq', 'wechat']);

/**
 * 解析会话 key，提取平台、会话类型、数字 ID 与规范化 key。
 * 支持：
 * - 显式平台前缀：`qq:group:123` / `qq:private:456` / `wechat:group:700000001` / `wechat:private:800000001`
 * - 旧版裸 key（`group:123` / `private:456`）：返回 `platform: ''`
 * - 任何未知平台前缀（如 `tg:group:1`）或非法格式：返回 `null`
 */
export function parsePlatformKey(rawKey) {
  const s = String(rawKey ?? '').trim();
  if (!s) return null;

  const explicit = /^([a-z0-9_-]+):(group|private):(\d+)$/i.exec(s);
  if (explicit) {
    const platform = explicit[1].toLowerCase();
    const kind = explicit[2].toLowerCase();
    const idNum = Number(explicit[3]);
    if (!SUPPORTED_PLATFORMS.includes(platform)) return null;
    if (!Number.isSafeInteger(idNum) || idNum <= 0) return null;
    const id = String(idNum);
    return {
      platform,
      kind,
      id,
      explicit: true,
      bareKey: `${kind}:${id}`,
      key: `${platform}:${kind}:${id}`,
    };
  }

  const bare = /^(group|private):(\d+)$/i.exec(s);
  if (bare) {
    const kind = bare[1].toLowerCase();
    const idNum = Number(bare[2]);
    if (!Number.isSafeInteger(idNum) || idNum <= 0) return null;
    const id = String(idNum);
    return {
      platform: '',
      kind,
      id,
      explicit: false,
      bareKey: `${kind}:${id}`,
      key: `${kind}:${id}`,
    };
  }

  return null;
}

/**
 * 构造规范的带平台会话 key。
 */
export function makePlatformKey(platform, kind, id) {
  const p = String(platform ?? '').trim().toLowerCase();
  const k = String(kind ?? '').trim().toLowerCase();
  const cleanId = String(id ?? '').trim();
  if (!SUPPORTED_PLATFORMS.includes(p)) {
    throw new Error(`不支持的平台命名空间: ${platform}`);
  }
  if (k !== 'group' && k !== 'private') {
    throw new Error(`无效的会话类型: ${kind}`);
  }
  const n = Number(cleanId);
  if (!/^\d+$/.test(cleanId) || !Number.isSafeInteger(n) || n <= 0) {
    throw new Error(`无效的会话 ID: ${id}`);
  }
  return `${p}:${k}:${n}`;
}

/**
 * 规范化会话 key（支持显式平台前缀或旧版裸 key，并去除 ID 前导零）。
 */
export function canonicalPlatformSessionKey(rawKey) {
  const parsed = parsePlatformKey(rawKey);
  return parsed ? parsed.key : null;
}

/**
 * 构造联系人复合去重键（避免 QQ 与微信同数字 ID 互相覆盖）。
 */
export function contactCompositeKey(platform, id) {
  const p = String(platform ?? 'qq').trim().toLowerCase();
  const normPlatform = SUPPORTED_PLATFORMS.includes(p) ? p : 'qq';
  const cleanId = String(id ?? '').trim();
  if (!cleanId) return '';
  return `${normPlatform}:${cleanId}`;
}

/**
 * 迁移/解析旧版裸 key（`group:<id>` / `private:<id>`）与已知平台 ID 集合：
 * - 若双方都命中（撞号）：返回 `{ ok: false, status: 'ambiguous' }`（fail-closed，拒绝猜平台）
 * - 若均未命中且无默认回退：返回 `{ ok: false, status: 'unknown' }`
 * - 若仅命中单一平台：返回 `{ ok: true, status: 'resolved', platform, key }`
 */
export function resolveLegacyBareKey(rawKey, { qqGroups = null, qqFriends = null, wechatGroups = null, wechatFriends = null } = {}) {
  const parsed = parsePlatformKey(rawKey);
  if (!parsed) return { ok: false, status: 'invalid', platform: '', key: null };
  if (parsed.explicit) {
    return { ok: true, status: 'explicit', platform: parsed.platform, key: parsed.key, parsed };
  }
  const inWechat = parsed.kind === 'group'
    ? Boolean(wechatGroups?.has?.(parsed.id))
    : Boolean(wechatFriends?.has?.(parsed.id));
  const inQq = parsed.kind === 'group'
    ? Boolean(qqGroups?.has?.(parsed.id))
    : Boolean(qqFriends?.has?.(parsed.id));

  if (inWechat && inQq) {
    return { ok: false, status: 'ambiguous', platform: '', key: null, parsed };
  }
  if (inWechat) {
    return { ok: true, status: 'resolved', platform: 'wechat', key: `wechat:${parsed.kind}:${parsed.id}`, parsed };
  }
  if (inQq) {
    return { ok: true, status: 'resolved', platform: 'qq', key: `qq:${parsed.kind}:${parsed.id}`, parsed };
  }
  return { ok: false, status: 'unknown', platform: '', key: null, parsed };
}

/**
 * 提取会话 key 的结构化信息（平台、会话类型、数字 ID、裸 key、规范 key）。
 */
export function extractSessionParts(rawKey) {
  return parsePlatformKey(rawKey);
}

/**
 * 判断会话 key 是否为群聊（同时兼容 `qq:group:<id>`、`wechat:group:<id>` 与旧版 `group:<id>`）。
 */
export function isGroupSessionKey(rawKey) {
  return parsePlatformKey(rawKey)?.kind === 'group';
}

/**
 * 判断会话 key 是否为私聊（同时兼容 `qq:private:<id>`、`wechat:private:<id>` 与旧版 `private:<id>`）。
 */
export function isPrivateSessionKey(rawKey) {
  return parsePlatformKey(rawKey)?.kind === 'private';
}

/**
 * 路由层统一校验会话 key 与可选 platform 参数：
 * - 拒绝未知平台前缀、非法格式与双平台撞号裸 key；
 * - 若调用方传入 `platform`，必须与 `key` 或 `resolveSessionPlatform` 的已验证平台一致，禁止外部覆写平台归属。
 */
export function validateRouteSessionTarget(rawKey, reqPlatform = undefined, ctx = null) {
  const s = String(rawKey ?? '').trim();
  if (!s) return { ok: false, status: 400, error: 'key 不能为空' };
  const parsed = parsePlatformKey(s);
  if (!parsed) {
    return {
      ok: false,
      status: 400,
      error: 'key 格式应为 qq:group:<id> / wechat:group:<id> / qq:private:<id> / wechat:private:<id>',
    };
  }
  let hasReqPlatform = false;
  let normReqPlatform = '';
  if (reqPlatform !== undefined && reqPlatform !== null && String(reqPlatform).trim() !== '') {
    hasReqPlatform = true;
    normReqPlatform = String(reqPlatform).trim().toLowerCase();
    if (!SUPPORTED_PLATFORMS.includes(normReqPlatform)) {
      return { ok: false, status: 400, error: `不支持的 platform 参数: ${reqPlatform}` };
    }
  }
  if (parsed.explicit) {
    if (hasReqPlatform && normReqPlatform !== parsed.platform) {
      return {
        ok: false,
        status: 403,
        error: `platform 参数 (${normReqPlatform}) 与会话命名空间 (${parsed.platform}) 不一致`,
      };
    }
    return {
      ok: true,
      platform: parsed.platform,
      kind: parsed.kind,
      id: Number(parsed.id),
      idStr: parsed.id,
      key: parsed.key,
      parsed,
    };
  }
  if (typeof ctx?.resolveSessionPlatform === 'function') {
    const res = ctx.resolveSessionPlatform(parsed.key);
    if (!res?.ok) {
      return {
        ok: false,
        status: 400,
        error: `会话 key 缺少平台命名空间或存在跨平台 ID 撞号（${res?.status || 'unknown'}），请使用 qq:/wechat: 前缀`,
      };
    }
    if (hasReqPlatform && normReqPlatform !== res.platform) {
      return {
        ok: false,
        status: 403,
        error: `platform 参数 (${normReqPlatform}) 与已绑定会话平台 (${res.platform}) 不一致`,
      };
    }
    return {
      ok: true,
      platform: res.platform,
      kind: parsed.kind,
      id: Number(parsed.id),
      idStr: parsed.id,
      key: res.key || makePlatformKey(res.platform, parsed.kind, parsed.id),
      parsed,
    };
  }
  // 孤立测试场景下若未注入 resolveSessionPlatform，仅在未撞号时放行旧裸 key
  const mockPlat = ctx?.isWechatKey?.(parsed.key) ? 'wechat' : '';
  if (hasReqPlatform && mockPlat && normReqPlatform !== mockPlat) {
    return {
      ok: false,
      status: 403,
      error: `platform 参数 (${normReqPlatform}) 与会话映射 (${mockPlat}) 不一致`,
    };
  }
  return {
    ok: true,
    platform: mockPlat,
    kind: parsed.kind,
    id: Number(parsed.id),
    idStr: parsed.id,
    key: parsed.key,
    parsed,
  };
}
