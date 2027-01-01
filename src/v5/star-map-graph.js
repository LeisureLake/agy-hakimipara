export function prepareFor(db) {
    return (db.prepareCached ?? db.prepare).bind(db);
}
import { computeMemoryClarity, tokenizeMultilingual } from '../bm25-search.js';
import { STOP_TAGS, normalizeProfileGroupId } from '../memory/text-and-member-heuristics.js';
import { publicKnowledgeFilter } from './sleep-knowledge.js';
function resolveMapTarget({ isPrivateProfileGroupId, findIdentityLink, expandQqCompatibleScopes }, groupId, scope, limitNodes) {
    const rawTarget = String(scope || groupId || '').trim();
    const privM = /^(?:(qq|wechat):)?private:([^:\s]+)$/i.exec(rawTarget);
    const privPlatform = privM?.[1] ? privM[1].toLowerCase() : '';
    const privUid = privM?.[2] ? String(privM[2]).trim() : '';
    const cleanGid = normalizeProfileGroupId(groupId || scope);
    const isPriv = Boolean(privM) ||
        isPrivateProfileGroupId(cleanGid) ||
        /^(?:(?:qq|wechat):)?private:/i.test(String(scope || ''));
    const privIsWc = privPlatform === 'wechat' || cleanGid === 'wechat:private';
    const privLink = privUid ? findIdentityLink(privUid, privIsWc) : null;
    const privPeerUid = privLink ? (privIsWc ? privLink.qq : privLink.wechat) : '';
    const privCompatScopes = privM
        ? [
            ...new Set([
                ...expandQqCompatibleScopes(`${privPlatform ? `${privPlatform}:` : ''}private:${privUid}`),
                ...(privPeerUid
                    ? privIsWc
                        ? [`private:${privPeerUid}`, `qq:private:${privPeerUid}`]
                        : [`wechat:private:${privPeerUid}`]
                    : []),
                ...(privLink?.isOwner ? ['desktop:pet'] : []),
            ]),
        ]
        : [];
    const maxTotalNodes = Math.min(240, Math.max(30, Math.round(Number(limitNodes) || 140)));
    return { maxTotalNodes, privPeerUid, cleanGid, privIsWc, isPriv, privUid, privCompatScopes };
}
function createGraph(maxTotalNodes) {
    const nodes = [];
    const nodeMap = new Map();
    const edges = [];
    const edgeSet = new Set();
    const relationEdgeByPair = new Map();
    const addNode = (node) => {
        if (!node?.id || nodeMap.has(node.id) || nodes.length >= maxTotalNodes)
            return false;
        nodeMap.set(node.id, node);
        nodes.push(node);
        return true;
    };
    const addEdge = (source, target, kind, label = '', weight = 1) => {
        if (!source || !target || source === target)
            return;
        if (!nodeMap.has(source) || !nodeMap.has(target))
            return;
        if (kind === 'relation') {
            const relPairKey = [source, target].sort().join('<->');
            const cleanLabel = String(label || '')
                .trim()
                .slice(0, 32);
            const existing = relationEdgeByPair.get(relPairKey);
            if (existing) {
                const parts = existing.label ? existing.label.split(' / ').filter(Boolean) : [];
                if (cleanLabel && !parts.includes(cleanLabel) && parts.length < 2) {
                    existing.label = [...parts, cleanLabel].join(' / ').slice(0, 32);
                }
                existing.bidirectional = true;
                existing.weight = Math.min(1.5, Math.round(((Number(existing.weight) || 1) + 0.25) * 100) / 100);
                return;
            }
            const edge = { source, target, kind, label: cleanLabel, weight };
            relationEdgeByPair.set(relPairKey, edge);
            edges.push(edge);
            return;
        }
        const pairKey = `${kind}:${[source, target].sort().join('<->')}:${label}`;
        if (edgeSet.has(pairKey))
            return;
        edgeSet.add(pairKey);
        edges.push({ source, target, kind, label: String(label || '').slice(0, 32), weight });
    };
    return { addNode, nodes, nodeMap, addEdge, edges };
}
function addGroupCenters({ listProfiles, isPrivateProfileGroupId, isWechatGroupId, formatProfileScope, getGroupMemory }, { privPeerUid, cleanGid, privIsWc, isPriv, privUid, privCompatScopes, addNode, nowMs }) {
    // 1. 群组中心恒星节点
    const rawProfPool = privPeerUid
        ? [
            ...listProfiles({ groupId: cleanGid, limit: 60 }),
            ...listProfiles({ groupId: privIsWc ? 'private' : 'wechat:private', limit: 60 }),
        ]
        : listProfiles({ groupId: cleanGid, limit: cleanGid ? 60 : 45 });
    const seenProfKeys = new Set();
    const groupProfList = rawProfPool.filter((p) => {
        const pk = `${p.groupId}:${p.userId}`;
        if (seenProfKeys.has(pk))
            return false;
        seenProfKeys.add(pk);
        if (!isPriv && isPrivateProfileGroupId(p.groupId))
            return false;
        if (!privUid)
            return true;
        const pIsWc = isWechatGroupId(p.groupId);
        if (pIsWc === privIsWc && String(p.userId) === privUid)
            return true;
        if (privPeerUid && pIsWc !== privIsWc && String(p.userId) === privPeerUid)
            return true;
        return false;
    });
    const groupIdsInView = [...new Set(groupProfList.map((p) => p.groupId).filter(Boolean))];
    if (cleanGid && !groupIdsInView.includes(cleanGid))
        groupIdsInView.unshift(cleanGid);
    for (const gid of groupIdsInView.slice(0, 10)) {
        const gScope = privCompatScopes[0] || formatProfileScope(gid, '');
        const gm = getGroupMemory(gScope);
        addNode({
            id: `group:${gid}`,
            type: 'group',
            label: isPrivateProfileGroupId(gid) ? (privUid ? `私聊猫窝 (${privUid})` : '私聊猫窝') : `群 ${gid}`,
            groupId: gid,
            scope: gScope,
            brightness: 1,
            radius: 16,
            summary: gm.summary || '',
            updatedAt: gm.updatedAt || nowMs,
        });
    }
    return { groupProfList, groupIdsInView };
}
function addMembers({ isWechatGroupId, listMemberEvents }, { nodes, maxTotalNodes, nodeMap, nowMs, addNode, addEdge }, { groupProfList, groupIdsInView }) {
    // 2. 成员星辰节点（近期活跃度 + 好感度映射星光亮度与星体半径）
    const memberByUid = new Map();
    const memberByName = new Map();
    const tagToMembers = new Map();
    const linkedNodeIdsByCluster = new Map();
    const memberLimit = Math.floor(maxTotalNodes * 0.55);
    for (const p of groupProfList) {
        if (nodes.length >= memberLimit)
            break;
        const hasGroup = nodeMap.has(`group:${p.groupId}`);
        if (groupIdsInView.length > 0 && !hasGroup)
            continue;
        const nid = `member:${p.groupId}:${p.userId}`;
        const pIsWc = isWechatGroupId(p.groupId);
        const ageHours = p.lastSeenAt > 0 ? Math.max(0, (nowMs - Number(p.lastSeenAt)) / 3_600_000) : 720;
        const recencyGlow = Math.max(0.28, Math.pow(0.5, ageHours / (14 * 24)));
        const affGlow = Math.min(1, Math.max(0, (Number(p.affinity) + 20) / 110));
        const brightness = Math.round(Math.min(1, 0.35 + recencyGlow * 0.4 + affGlow * 0.25) * 100) / 100;
        const radius = Math.round(Math.min(14.5, Math.max(7.8, 7.2 +
            Math.log2(1 + (Number(p.msgCount) || 0)) * 0.9 +
            Math.max(0, Number(p.affinity) || 0) * 0.035)) * 10) / 10;
        const recentQuotes = listMemberEvents({ groupId: p.groupId, userId: p.userId, limit: 3 })
            .filter((e) => !e.isSelf)
            .map((e) => ({ id: e.id, text: String(e.text || '').slice(0, 100), createdAt: e.createdAt }));
        if (addNode({
            id: nid,
            type: 'member',
            label: p.nickname || p.userId,
            userId: p.userId,
            groupId: p.groupId,
            linkedIdentity: p.linkedIdentity || null,
            affinity: p.affinity,
            trust: p.trust,
            intimacy: p.intimacy,
            stageKey: p.affinityStage?.key || '',
            stageLabel: p.affinityStage?.label || '',
            relation: p.relation || '',
            tags: Array.isArray(p.tags) ? p.tags : [],
            aliases: Array.isArray(p.aliases) ? p.aliases : [],
            summary: p.summary || '',
            msgCount: p.msgCount || 0,
            brightness,
            radius,
            recentQuotes,
            updatedAt: p.lastSeenAt || p.updatedAt || 0,
        })) {
            memberByUid.set(`${p.groupId}:${p.userId}`, nid);
            memberByUid.set(`${pIsWc ? 'wc' : 'qq'}:${p.userId}`, nid);
            if (!memberByUid.has(p.userId))
                memberByUid.set(p.userId, nid);
            if (p.linkedIdentity) {
                const ck = `link:${p.linkedIdentity.qq}:${p.linkedIdentity.wechat}`;
                if (!memberByUid.has(`qq:${p.linkedIdentity.qq}`))
                    memberByUid.set(`qq:${p.linkedIdentity.qq}`, nid);
                if (!memberByUid.has(`wc:${p.linkedIdentity.wechat}`))
                    memberByUid.set(`wc:${p.linkedIdentity.wechat}`, nid);
                if (!linkedNodeIdsByCluster.has(ck))
                    linkedNodeIdsByCluster.set(ck, []);
                linkedNodeIdsByCluster.get(ck).push(nid);
            }
            if (p.nickname)
                memberByName.set(`${p.groupId}:${p.nickname}`, nid);
            if (hasGroup) {
                addEdge(`group:${p.groupId}`, nid, 'hub', '', 0.4);
            }
            for (const rawTag of Array.isArray(p.tags) ? p.tags : []) {
                const t = String(rawTag || '')
                    .trim()
                    .toLowerCase();
                if (!t)
                    continue;
                const tagKey = `${p.groupId || ''}\u0000${t}`;
                if (!tagToMembers.has(tagKey))
                    tagToMembers.set(tagKey, []);
                tagToMembers.get(tagKey).push({ nid, rawTag });
            }
        }
    }
    for (const nids of linkedNodeIdsByCluster.values()) {
        if (nids.length >= 2) {
            for (let i = 1; i < nids.length; i += 1) {
                addEdge(nids[0], nids[i], 'relation', '双端同人', 1.2);
            }
        }
    }
    return { memberByUid, memberByName, tagToMembers };
}
function addRelations(db, { isPriv, privCompatScopes, cleanGid, addEdge }, { memberByUid, memberByName }) {
    // 3. 人物显式关系实线星座边（member_relations）
    const relRows = isPriv
        ? privCompatScopes.length > 0
            ? prepareFor(db)(`
              SELECT * FROM member_relations
              WHERE scope IN (${privCompatScopes.map(() => '?').join(', ')})
              ORDER BY updated_at DESC LIMIT 80
            `).all(...privCompatScopes)
            : prepareFor(db)(`SELECT * FROM member_relations ORDER BY updated_at DESC LIMIT 80`).all()
        : prepareFor(db)(`
          SELECT * FROM member_relations
          WHERE scope NOT LIKE 'private:%' AND scope NOT LIKE '%:private:%'
          ORDER BY updated_at DESC LIMIT 100
        `).all();
    for (const r of relRows) {
        const gm = /^(?:(?:qq|wechat):)?group:(\d+)/i.exec(String(r.scope || ''));
        const rGid = gm
            ? String(r.scope).toLowerCase().startsWith('wechat:')
                ? `wechat:${gm[1]}`
                : gm[1]
            : cleanGid;
        if (cleanGid && rGid && rGid !== cleanGid)
            continue;
        const srcNid = memberByUid.get(`${rGid}:${r.owner_uid}`) || memberByUid.get(r.owner_uid);
        const dstNid = (r.target_uid && (memberByUid.get(`${rGid}:${r.target_uid}`) || memberByUid.get(r.target_uid))) ||
            (r.target_name && memberByName.get(`${rGid}:${r.target_name}`));
        if (srcNid && dstNid) {
            addEdge(srcNid, dstNid, 'relation', r.relation || '关联', 1.0);
        }
    }
}
const graphVisible = "archived=0 AND COALESCE(visibility,'public') <> 'dm'";
// Seek past each physical scope, then seek the two ranked prefixes. Even when
// aliases merge, row 66 in one prefix already has 65 predecessors in its class.
function publicCandidates(scopes, depth) {
    const scopeList = scopes.length
        ? 'VALUES ' + scopes.map(() => '(?)').join(',')
        : `SELECT MIN(scope) FROM memory_facts WHERE ${graphVisible}
       UNION ALL
       SELECT (SELECT MIN(scope) FROM memory_facts WHERE ${graphVisible} AND scope > s.key)
       FROM graph_scopes s WHERE s.key IS NOT NULL`;
    const visible = scopes.length ? 's.key IS NOT NULL' : `s.key <> 'global' AND s.key NOT LIKE 'private:%'
    AND s.key NOT LIKE '%:private:%' AND LOWER(s.key) <> 'desktop:pet'`;
    return `graph_scopes(key) AS (${scopeList}), types(p) AS (VALUES (0),(1)),
    candidates AS (
      SELECT f.id,f.scope,f.category,f.importance,f.hits,f.updated_at
      FROM graph_scopes s CROSS JOIN types t CROSS JOIN memory_facts f
      WHERE ${visible} AND f.id IN (
        SELECT id FROM memory_facts WHERE ${graphVisible}
          AND scope=s.key AND (category='群友画像')=t.p
        ORDER BY importance DESC,hits DESC,updated_at DESC,id DESC LIMIT ${depth}
      )
    )`;
}
function sampledFacts(db, candidates, args) {
    return prepareFor(db)(`
    WITH RECURSIVE ${candidates}, ordered AS (
      SELECT id, category='群友画像' AS portrait,
        ROW_NUMBER() OVER (
          PARTITION BY CASE WHEN scope LIKE 'group:%' THEN 'qq:'||scope ELSE scope END,
                       category='群友画像'
          ORDER BY importance DESC, hits DESC, updated_at DESC, id DESC
        ) AS turn
      FROM candidates
    ), ranked AS MATERIALIZED (
      SELECT id,turn,portrait FROM ordered WHERE turn<=65
    ), ordinary AS (
      SELECT id,turn,portrait FROM ranked WHERE NOT portrait ORDER BY turn,id DESC LIMIT 65
    ), portraits AS (
      SELECT id,turn,portrait FROM ranked WHERE portrait ORDER BY turn,id DESC LIMIT 65
    ), chosen AS (
      SELECT * FROM ordinary UNION ALL SELECT * FROM portraits
    )
    SELECT f.*, c.turn AS graph_turn FROM chosen c JOIN memory_facts f ON f.id=c.id
    ORDER BY c.portrait,c.turn,f.id DESC
  `).all(...args);
}
function publicFacts(db, scopes) {
    if (!scopes.length) {
        // An omitted row can only be turn 5 or later. Accept the small sample
        // only if both classes are full before then, or provably exhausted.
        const sample = sampledFacts(db, publicCandidates(scopes, 4), scopes);
        const complete = [true, false].every(portrait => {
            const rows = sample.filter(f => (f.category === '群友画像') === portrait);
            const tail = rows.at(-1);
            return !tail || ('graph_turn' in tail && Number(tail.graph_turn) <= (rows.length === 65 ? 4 : 3));
        });
        if (complete)
            return sample;
    }
    return sampledFacts(db, publicCandidates(scopes, 65), scopes);
}
function globalMix(db, cap) {
    const base = `SELECT * FROM memory_facts WHERE scope='global' AND ${graphVisible} AND ${publicKnowledgeFilter()} `;
    const hot = prepareFor(db)(base + 'ORDER BY importance DESC,hits DESC,updated_at DESC,id DESC LIMIT 25').all();
    const fresh = prepareFor(db)(base + 'ORDER BY updated_at DESC,id DESC LIMIT 15').all();
    const split = Math.floor(cap * .7);
    const mixed = [...hot.slice(0, split), ...fresh, ...hot.slice(split)];
    return [...new Map(mixed.map(f => [f.id, f])).values()];
}
function balanceFacts(rows, globals, limit, overview) {
    const quota = Math.max(1, Math.floor(limit * .25));
    const portraits = rows.filter(f => f.category === '群友画像');
    const other = rows.filter(f => f.category !== '群友画像');
    const reserved = globals.slice(0, quota);
    const portraitCap = Math.floor(limit * (overview ? .25 : .35));
    const count = Math.min(portraitCap, portraits.length);
    const selected = other.slice(0, Math.max(0, limit - reserved.length - count));
    return [...reserved, ...selected, ...portraits.slice(0, count), ...globals.slice(quota), ...portraits.slice(count)].slice(0, limit);
}
function visibleFacts({ ensureOwnerFirstEraSynced, isPrivateProfileGroupId, expandQqCompatibleScopes, formatProfileScope, buildClusterWhereSql, getIdentityCluster, db, }, { cleanGid, privUid, privIsWc, privCompatScopes, isPriv }) {
    // 4. L1 事实星点 + 归属连线 + 共享属性键/罕见词橙色弱共振边
    ensureOwnerFirstEraSynced();
    const factScopeFilter = cleanGid && !isPrivateProfileGroupId(cleanGid)
        ? expandQqCompatibleScopes(formatProfileScope(cleanGid, ''))
        : [];
    const privFactOwnerWhere = privUid
        ? buildClusterWhereSql(getIdentityCluster(privUid, privIsWc).members, 'owner_uid', 'scope')
        : { sql: '1 = 0', args: [] };
    const visible = "COALESCE(visibility,'public') <> 'dm'";
    const slots = (values) => values.map(() => '?').join(',');
    if (!isPriv)
        return publicFacts(db, factScopeFilter);
    if (!privCompatScopes.length)
        return [];
    return sampledFacts(db, `candidates AS (
    SELECT id,scope,category,importance,hits,updated_at FROM memory_facts WHERE archived=0 AND ${publicKnowledgeFilter()} AND
      (scope IN (${slots(privCompatScopes)}) OR (${visible} AND ${privFactOwnerWhere.sql}))
    )`, [...privCompatScopes, ...privFactOwnerWhere.args]);
}
function readMapFacts(ports, ctx) {
    const { db, getGroupMemory } = ports;
    const { cleanGid, isPriv, nodeMap, addNode, nowMs, nodes, maxTotalNodes } = ctx;
    const overview = !cleanGid && !isPriv;
    const initialCap = Math.min(65, Math.max(0, maxTotalNodes - nodes.length - 10));
    if (!initialCap)
        return [];
    const rows = visibleFacts(ports, ctx);
    const globalRows = overview ? globalMix(db, Math.max(1, Math.floor(initialCap * .25))) : [];
    const extra = globalRows.length && !nodeMap.has('group:global') ? 1 : 0;
    const factRows = balanceFacts(rows, globalRows, Math.min(65, maxTotalNodes - nodes.length - 10 - extra), overview);
    if (!cleanGid && factRows.some((f) => f.scope === 'global') && !nodeMap.has('group:global')) {
        const gmGlobal = getGroupMemory('global');
        addNode({
            id: 'group:global',
            type: 'group',
            label: '🌐 全局共识',
            groupId: 'global',
            scope: 'global',
            brightness: 0.95,
            radius: 14,
            summary: gmGlobal.summary || '',
            updatedAt: gmGlobal.updatedAt || nowMs,
        });
    }
    return factRows;
}
function addFactNodes({ nodes, maxTotalNodes, nowMs, cleanGid, addNode, addEdge, nodeMap }, { memberByUid }, factRows) {
    const keywordToFactNodes = new Map();
    for (const f of factRows) {
        if (nodes.length >= maxTotalNodes - 10)
            break;
        const fnid = `fact:${f.id}`;
        const clarity = computeMemoryClarity(f, nowMs);
        const brightness = Math.round(Math.min(1, Math.max(0.22, clarity.retentionScore * (0.58 + (Number(f.importance) || 3) * 0.085))) *
            100) / 100;
        const radius = Math.round((3.4 + (Number(f.importance) || 3) * 0.65 + (Number(f.no_inject) ? 0.8 : 0)) * 10) / 10;
        const fgm = /^(?:(?:qq|wechat):)?group:(\d+)/i.exec(String(f.scope || ''));
        const fIsWc = String(f.scope || '')
            .toLowerCase()
            .startsWith('wechat:');
        const fGid = f.scope === 'global' ? 'global' : fgm ? (fIsWc ? `wechat:${fgm[1]}` : fgm[1]) : cleanGid;
        if (addNode({
            id: fnid,
            type: 'fact',
            factId: f.id,
            label: String(f.content || '').slice(0, 26),
            content: f.content,
            category: f.category || '其他',
            factKey: f.fact_key || '',
            ownerUid: f.owner_uid || '',
            scope: f.scope || '',
            importance: Number(f.importance) || 3,
            hits: Number(f.hits) || 1,
            firstEraProtected: Boolean(f.first_era),
            clarityTier: clarity.tier,
            clarityLabel: clarity.label,
            retentionScore: clarity.retentionScore,
            noInject: Boolean(f.no_inject),
            brightness,
            radius,
            updatedAt: Number(f.updated_at) || Number(f.created_at) || 0,
        })) {
            const ownerNid = f.owner_uid
                ? memberByUid.get(`${fGid}:${f.owner_uid}`) ||
                    memberByUid.get(`${fIsWc ? 'wc' : 'qq'}:${f.owner_uid}`) ||
                    memberByUid.get(f.owner_uid)
                : null;
            if (ownerNid) {
                addEdge(ownerNid, fnid, 'ownership', f.fact_key || f.category || '', 0.7);
            }
            else if (fGid && nodeMap.has(`group:${fGid}`)) {
                addEdge(`group:${fGid}`, fnid, 'ownership', f.category || '', 0.5);
            }
            const keyPrefix = f.fact_key ? String(f.fact_key).split('.')[0].trim() : '';
            const terms = new Set([
                ...(keyPrefix.length >= 2 ? [keyPrefix] : []),
                ...tokenizeMultilingual(f.content)
                    .filter((t) => t.length >= 2 && !STOP_TAGS.has(t))
                    .slice(0, 6),
            ]);
            for (const t of terms) {
                const kwKey = `${fGid || ''}\u0000${t}`;
                if (!keywordToFactNodes.has(kwKey))
                    keywordToFactNodes.set(kwKey, { kw: t, fnids: [] });
                keywordToFactNodes.get(kwKey).fnids.push(fnid);
            }
        }
    }
    return keywordToFactNodes;
}
function addWikiNodes({ listWikiPages, formatProfileScope }, { privCompatScopes, cleanGid, isPriv, nodes, maxTotalNodes, addNode, nodeMap, addEdge }) {
    // 5. 日记与知识页星云节点
    const diaryPages = listWikiPages({
        scope: privCompatScopes[0] || (cleanGid ? formatProfileScope(cleanGid, '') : ''),
        kind: 'diary',
        includeDm: isPriv,
        limit: 10,
    });
    for (const d of diaryPages) {
        if (nodes.length >= maxTotalNodes)
            break;
        const wnid = `wiki:${d.wikiKey}`;
        const dgm = /^(?:(?:qq|wechat):)?group:(\d+)/i.exec(String(d.scope || ''));
        const dGid = dgm
            ? String(d.scope).toLowerCase().startsWith('wechat:')
                ? `wechat:${dgm[1]}`
                : dgm[1]
            : cleanGid;
        if (addNode({
            id: wnid,
            type: 'wiki',
            wikiKey: d.wikiKey,
            label: d.title,
            scope: d.scope,
            summary: String(d.markdown || '').slice(0, 220),
            brightness: 0.78,
            radius: 5.2,
            updatedAt: d.updatedAt,
        }) &&
            dGid &&
            nodeMap.has(`group:${dGid}`)) {
            addEdge(`group:${dGid}`, wnid, 'diary', '日记', 0.45);
        }
    }
}
function addSharedTopicEdges({ tagToMembers }, { addEdge }, keywordToFactNodes) {
    // 6. 猫的记忆「共享兴趣标签 / 罕见词」橙色弱连线（控制稀疏度，仅连接 2~4 个节点共有的高辨识度特征）
    let weakEdgeCount = 0;
    for (const [, list] of tagToMembers.entries()) {
        if (weakEdgeCount >= 28)
            break;
        if (list.length < 2 || list.length > 5)
            continue;
        for (let i = 0; i < list.length; i += 1) {
            for (let j = i + 1; j < list.length; j += 1) {
                if (weakEdgeCount >= 28)
                    break;
                addEdge(list[i].nid, list[j].nid, 'shared_topic', `#${list[i].rawTag}`, 0.55);
                weakEdgeCount += 1;
            }
        }
    }
    for (const { kw, fnids } of keywordToFactNodes.values()) {
        if (weakEdgeCount >= 48)
            break;
        const uniq = [...new Set(fnids)];
        if (uniq.length < 2 || uniq.length > 3)
            continue;
        addEdge(uniq[0], uniq[1], 'shared_topic', kw, 0.38);
        weakEdgeCount += 1;
    }
}
export function buildMemoryStarMapGraph(ctx, { groupId = '', scope = '', limitNodes = 140, nowMs = Date.now() } = {}) {
    const { isClosed, db, isPrivateProfileGroupId, isWechatGroupId, findIdentityLink, expandQqCompatibleScopes, listProfiles, formatProfileScope, getGroupMemory, listMemberEvents, ensureOwnerFirstEraSynced, buildClusterWhereSql, getIdentityCluster, listWikiPages, } = ctx;
    if (isClosed())
        return { ok: false, nodes: [], edges: [], stats: {} };
    const ports = {
        isClosed,
        db,
        isPrivateProfileGroupId,
        isWechatGroupId,
        findIdentityLink,
        expandQqCompatibleScopes,
        listProfiles,
        formatProfileScope,
        getGroupMemory,
        listMemberEvents,
        ensureOwnerFirstEraSynced,
        buildClusterWhereSql,
        getIdentityCluster,
        listWikiPages,
    };
    const target = resolveMapTarget(ports, groupId, scope, limitNodes);
    const graph = { ...target, ...createGraph(target.maxTotalNodes), nowMs };
    const groups = addGroupCenters(ports, graph);
    const members = addMembers(ports, graph, groups);
    addRelations(db, graph, members);
    const keywords = addFactNodes(graph, members, readMapFacts(ports, graph));
    addWikiNodes(ports, graph);
    addSharedTopicEdges(members, graph, keywords);
    const { cleanGid, nodes, edges } = graph;
    return {
        ok: true,
        groupId: cleanGid,
        nodes,
        edges,
        stats: {
            totalNodes: nodes.length,
            totalEdges: edges.length,
            members: nodes.filter((n) => n.type === 'member').length,
            facts: nodes.filter((n) => n.type === 'fact').length,
            wikis: nodes.filter((n) => n.type === 'wiki').length,
            relationEdges: edges.filter((e) => e.kind === 'relation').length,
            sharedTopicEdges: edges.filter((e) => e.kind === 'shared_topic').length,
        },
    };
}
