import { publicKnowledgeFilter, supportsKnowledgeChecks } from '../v5/sleep-knowledge.js';
const groupKnowledge = Object.freeze({ plain: publicKnowledgeFilter(), fts: publicKnowledgeFilter('f') });
const privateKnowledge = Object.freeze({ plain: publicKnowledgeFilter('', false), fts: publicKnowledgeFilter('f', false) });
// Shared by lexical search, hybrid search and the final visibility check.
export function createRecallScope({ db, expandQqCompatibleScopes, findIdentityLink, buildClusterWhereSql, resolveOwnerQq, resolveOwnerWechatId, }) {
    const allowed = db && supportsKnowledgeChecks(db) ? groupKnowledge : privateKnowledge;
    function isPrivateMemoryScope(rawScope = '') {
        const s = String(rawScope || '').trim();
        return /^desktop:pet$/i.test(s) || /^(?:(?:qq|wechat):)?private:/i.test(s);
    }
    function buildOwnerInteropPlan(rawScope = '', isPrivate = false, cleanOwner = '', isWechatScope = false, ownerInterop = null) {
        const sc = String(rawScope || '').trim();
        const knowledge = isPrivate ? privateKnowledge : allowed;
        const baseScopes = sc && sc !== 'global'
            ? [...expandQqCompatibleScopes(/^desktop:pet$/i.test(sc) ? 'desktop:pet' : sc), 'global']
            : ['global'];
        if (!isPrivate || !ownerInterop || typeof ownerInterop !== 'object') {
            const link = cleanOwner ? findIdentityLink(cleanOwner, isWechatScope) : null;
            const peerUid = link ? (isWechatScope ? link.qq : link.wechat) : '';
            const scopes = new Set(baseScopes);
            if (isPrivate && peerUid) {
                if (isWechatScope) {
                    scopes.add(`private:${peerUid}`);
                    scopes.add(`qq:private:${peerUid}`);
                }
                else
                    scopes.add(`wechat:private:${peerUid}`);
                if (link?.isOwner)
                    scopes.add('desktop:pet');
            }
            const uniqScopes = [...scopes];
            const clusterMembers = cleanOwner
                ? [
                    { uid: cleanOwner, wcFlag: isWechatScope ? 1 : 0 },
                    ...(peerUid ? [{ uid: peerUid, wcFlag: isWechatScope ? 0 : 1 }] : []),
                ]
                : [];
            const shouldCrossOwner = Boolean(cleanOwner && (isPrivate || peerUid));
            const cwFts = shouldCrossOwner
                ? buildClusterWhereSql(clusterMembers, 'f.owner_uid', 'f.scope')
                : null;
            const cwPlain = shouldCrossOwner
                ? buildClusterWhereSql(clusterMembers, 'owner_uid', 'scope')
                : null;
            // 非本人私聊作用域仅允许跨取非私聊公开事实（本人双端私聊作用域已包含在 uniqScopes 内，杜绝跨他人私聊串味）
            const nonPrivGuardF = "(f.scope NOT LIKE 'private:%' AND f.scope NOT LIKE '%:private:%' AND LOWER(f.scope) <> 'desktop:pet')";
            const nonPrivGuardP = "(scope NOT LIKE 'private:%' AND scope NOT LIKE '%:private:%' AND LOWER(scope) <> 'desktop:pet')";
            return {
                scopes: uniqScopes, knowledge,
                crossScopeOwnerFts: cwFts ? ` OR (${cwFts.sql} AND ${nonPrivGuardF})` : '',
                crossScopeOwnerPlain: cwPlain ? ` OR (${cwPlain.sql} AND ${nonPrivGuardP})` : '',
                crossOwnerArgs: cwFts ? cwFts.args : [],
                ownerClusterUids: [cleanOwner, peerUid].filter(Boolean),
            };
        }
        const iQq = String(ownerInterop.ownerQq ?? ownerInterop.ownerQQ ?? resolveOwnerQq()).trim();
        const iWx = String(ownerInterop.ownerWechatId ?? resolveOwnerWechatId())
            .trim()
            .replace(/^wechat:private:/i, '');
        const extraScopes = ['desktop:pet'];
        if (/^\d{1,24}$/.test(iQq))
            extraScopes.push(`private:${iQq}`, `qq:private:${iQq}`);
        if (/^\d{1,24}$/.test(iWx))
            extraScopes.push(`wechat:private:${iWx}`);
        const uniqScopes = [...new Set([...baseScopes, ...extraScopes])];
        const ftsParts = [];
        const plainParts = [];
        const args = [];
        const nonPrivOrOwnerF = (ownPrivCond) => `(${ownPrivCond} OR (f.scope NOT LIKE 'private:%' AND f.scope NOT LIKE '%:private:%'))`;
        const nonPrivOrOwnerP = (ownPrivCond) => `(${ownPrivCond} OR (scope NOT LIKE 'private:%' AND scope NOT LIKE '%:private:%'))`;
        if (iQq) {
            ftsParts.push(`(f.owner_uid = ? AND LOWER(f.scope) NOT LIKE 'wechat:%' AND ${nonPrivOrOwnerF("f.scope = 'private:' || ? OR LOWER(f.scope) = 'qq:private:' || ? OR LOWER(f.scope) = 'desktop:pet'")})`);
            plainParts.push(`(owner_uid = ? AND LOWER(scope) NOT LIKE 'wechat:%' AND ${nonPrivOrOwnerP("scope = 'private:' || ? OR LOWER(scope) = 'qq:private:' || ? OR LOWER(scope) = 'desktop:pet'")})`);
            args.push(iQq, iQq, iQq);
        }
        if (iWx) {
            ftsParts.push(`(f.owner_uid = ? AND (LOWER(f.scope) LIKE 'wechat:%' OR LOWER(f.scope) = 'desktop:pet') AND ${nonPrivOrOwnerF("LOWER(f.scope) = 'wechat:private:' || ? OR LOWER(f.scope) = 'desktop:pet'")})`);
            plainParts.push(`(owner_uid = ? AND (LOWER(scope) LIKE 'wechat:%' OR LOWER(scope) = 'desktop:pet') AND ${nonPrivOrOwnerP("LOWER(scope) = 'wechat:private:' || ? OR LOWER(scope) = 'desktop:pet'")})`);
            args.push(iWx, iWx);
        }
        if (!iQq && !iWx && cleanOwner) {
            const wcFlag = isWechatScope ? 1 : 0;
            ftsParts.push("(f.owner_uid = ? AND ((? = 1 AND LOWER(f.scope) LIKE 'wechat:%') OR (? = 0 AND LOWER(f.scope) NOT LIKE 'wechat:%')))");
            plainParts.push("(owner_uid = ? AND ((? = 1 AND LOWER(scope) LIKE 'wechat:%') OR (? = 0 AND LOWER(scope) NOT LIKE 'wechat:%')))");
            args.push(cleanOwner, wcFlag, wcFlag);
        }
        return {
            scopes: uniqScopes, knowledge,
            crossScopeOwnerFts: ftsParts.length ? ` OR ${ftsParts.join(' OR ')}` : '',
            crossScopeOwnerPlain: plainParts.length ? ` OR ${plainParts.join(' OR ')}` : '',
            crossOwnerArgs: args,
            ownerClusterUids: [iQq, iWx, cleanOwner].filter(Boolean),
        };
    }
    return { isPrivateMemoryScope, buildOwnerInteropPlan };
}
