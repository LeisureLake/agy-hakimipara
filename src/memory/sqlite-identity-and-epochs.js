// @ts-check
/**
 * SQLite 长期记忆身份互联解析与删除代际追踪器 (src/memory/sqlite-identity-and-epochs.js)
 * 自 src/memory-sqlite.js 拆出，降低核心引擎文件行数并保持行为 100% 等价。
 */
import { canonicalPlatformSessionKey } from '../platform-key.js';
import { normalizeProfileGroupId, normalizeProfileUserId } from './text-and-member-heuristics.js';

export function isNumericUserUid(uid) {
  const s = String(uid || '').trim();
  return /^\d+$/.test(s) && s !== '0';
}

export function isWechatGroupId(gid) {
  return String(gid || '').trim().toLowerCase().startsWith('wechat:');
}

export function isPrivateProfileGroupId(gid) {
  return gid === 'private' || gid === 'wechat:private';
}

export function formatProfileScope(gid, uid) {
  if (gid === 'wechat:private') return `wechat:private:${uid}`;
  if (gid === 'private') return `private:${uid}`;
  if (isWechatGroupId(gid)) return `wechat:group:${String(gid).slice('wechat:'.length)}`;
  return `group:${gid}`;
}

// 画像存储沿用旧 QQ 范围，角色覆盖则按平台完整会话键匹配。
export function profileSessionKey({ groupId, userId } = {}) {
  const gid = normalizeProfileGroupId(groupId);
  const scope = formatProfileScope(gid, normalizeProfileUserId(userId));
  return canonicalPlatformSessionKey(isWechatGroupId(gid) ? scope : `qq:${scope}`) || '';
}

export function buildClusterWhereSql(members, uidCol = 'user_id', gidCol = 'group_id') {
  if (!Array.isArray(members) || !members.length) return { sql: '1 = 0', args: [] };
  const clauses = [];
  const args = [];
  for (const m of members) {
    clauses.push(
      m.wcFlag === 1
        ? `(${uidCol} = ? AND LOWER(${gidCol}) LIKE 'wechat:%')`
        : `(${uidCol} = ? AND LOWER(${gidCol}) NOT LIKE 'wechat:%')`,
    );
    args.push(m.uid);
  }
  return { sql: clauses.length === 1 ? clauses[0] : `(${clauses.join(' OR ')})`, args };
}

export function createIdentityLinkHelpers({
  resolveOwnerQq,
  resolveOwnerWechatId,
  getIdentityLinks,
  sanitizeDisplayName,
  getAffCfg,
}) {
  function resolveActiveIdentityLinks() {
    const ownerQq = resolveOwnerQq();
    const ownerWx = resolveOwnerWechatId();
    const out = [];
    const usedQq = new Set();
    const usedWx = new Set();
    if (ownerQq && ownerWx) {
      out.push({ id: '__owner__', label: '主人', qq: ownerQq, wechat: ownerWx, isOwner: true });
      usedQq.add(ownerQq);
      usedWx.add(ownerWx);
    }
    let rawList = [];
    try {
      const v = typeof getIdentityLinks === 'function' ? getIdentityLinks() : getIdentityLinks;
      if (Array.isArray(v)) rawList = v;
    } catch {}
    for (const item of rawList) {
      if (!item || typeof item !== 'object' || item.enabled === false) continue;
      const qq = String(item.qq ?? '').trim().replace(/^qq:(?:private:)?/i, '').replace(/\D/g, '');
      const wx = String(item.wechatResolved ?? item.wechat ?? '').trim().replace(/^wechat:(?:private:)?/i, '').replace(/\D/g, '');
      if (!isNumericUserUid(qq) || !isNumericUserUid(wx)) continue;
      if (!item.isOwner && ((ownerQq && qq === ownerQq) || (ownerWx && wx === ownerWx))) continue;
      if (usedQq.has(qq) || usedWx.has(wx)) continue;
      usedQq.add(qq);
      usedWx.add(wx);
      out.push({
        id: String(item.id || `link_${qq}_${wx}`).slice(0, 64),
        label: sanitizeDisplayName(String(item.label || ''), 32),
        qq,
        wechat: wx,
        isOwner: Boolean(item.isOwner),
      });
    }
    return out;
  }

  function findIdentityLink(uid, isWechat = false) {
    const clean = String(uid || '').trim();
    if (!isNumericUserUid(clean)) return null;
    const links = resolveActiveIdentityLinks();
    return links.find((l) => (isWechat ? l.wechat === clean : l.qq === clean)) || null;
  }

  function getIdentityCluster(uid, isWechat = false) {
    const clean = String(uid || '').trim();
    const wcFlag = isWechat ? 1 : 0;
    if (!clean) return { members: [], link: null };
    const link = findIdentityLink(clean, isWechat);
    const members = [{ uid: clean, wcFlag }];
    if (link) {
      const peerUid = isWechat ? link.qq : link.wechat;
      const peerWcFlag = isWechat ? 0 : 1;
      if (peerUid && !(peerUid === clean && peerWcFlag === wcFlag)) {
        members.push({ uid: peerUid, wcFlag: peerWcFlag });
      }
    }
    return { members, link };
  }

  function isMergedOwner(uid, isWechat = false) {
    if (getAffCfg().mergeOwnerAffection === false) return false;
    const clean = String(uid || '').trim();
    if (!clean) return false;
    if (isWechat) {
      const ownerWx = resolveOwnerWechatId();
      return Boolean(ownerWx && clean === ownerWx);
    }
    const ownerQq = resolveOwnerQq();
    return Boolean(ownerQq && clean === ownerQq);
  }

  function isMergedUser(uid, isWechat = false) {
    const clean = String(uid || '').trim();
    if (!isNumericUserUid(clean)) return false;
    if (getAffCfg().mergeAllUserAffection !== false) return true;
    if (isMergedOwner(clean, isWechat)) return true;
    return Boolean(findIdentityLink(clean, isWechat));
  }

  return {
    resolveActiveIdentityLinks,
    findIdentityLink,
    getIdentityCluster,
    isMergedOwner,
    isMergedUser,
  };
}

export function createDeleteEpochTracker(normalizeProfileGroupId, maxSize = 1000) {
  let profileDeleteSeq = 0;
  const profileDeleteEpoch = new Map();
  const profileDeleteEpochPins = new Map();

  function normalizeDeleteEpochKey(groupId = '', userId = '') {
    const gid = normalizeProfileGroupId(groupId);
    const rawUid = String(userId || '').trim();
    const digitUid = rawUid.replace(/\D/g, '');
    const uid = rawUid.startsWith('name:') ? rawUid : (digitUid || rawUid);
    return (gid && uid) ? `${gid}:${uid}` : '';
  }

  function evictUnpinnedDeleteEpochs() {
    if (profileDeleteEpoch.size <= maxSize) return;
    for (const k of profileDeleteEpoch.keys()) {
      if (profileDeleteEpoch.size <= maxSize) break;
      if ((profileDeleteEpochPins.get(k) || 0) > 0) continue;
      profileDeleteEpoch.delete(k);
    }
  }

  function pinProfileDeleteEpoch(groupId = '', userId = '') {
    const key = normalizeDeleteEpochKey(groupId, userId);
    if (!key) return 0;
    profileDeleteEpochPins.set(key, (profileDeleteEpochPins.get(key) || 0) + 1);
    if (!profileDeleteEpoch.has(key)) profileDeleteEpoch.set(key, 0);
    return profileDeleteEpoch.get(key) || 0;
  }

  function unpinProfileDeleteEpoch(groupId = '', userId = '') {
    const key = normalizeDeleteEpochKey(groupId, userId);
    if (!key) return;
    const next = (profileDeleteEpochPins.get(key) || 0) - 1;
    if (next > 0) profileDeleteEpochPins.set(key, next);
    else profileDeleteEpochPins.delete(key);
    evictUnpinnedDeleteEpochs();
  }

  function markProfileDeleted(groupId = '', userId = '') {
    const key = normalizeDeleteEpochKey(groupId, userId);
    if (!key) return 0;
    profileDeleteSeq += 1;
    profileDeleteEpoch.delete(key);
    profileDeleteEpoch.set(key, profileDeleteSeq);
    evictUnpinnedDeleteEpochs();
    return profileDeleteSeq;
  }

  function getProfileDeleteEpoch(groupId = '', userId = '') {
    const key = normalizeDeleteEpochKey(groupId, userId);
    return key ? (profileDeleteEpoch.get(key) || 0) : 0;
  }

  return {
    pinProfileDeleteEpoch,
    unpinProfileDeleteEpoch,
    markProfileDeleted,
    getProfileDeleteEpoch,
  };
}
